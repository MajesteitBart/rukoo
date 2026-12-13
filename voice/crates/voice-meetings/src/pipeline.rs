//! Follows one meeting while it records and afterwards, until every recorded second is
//! transcribed, and sends every meeting event to the event log.
//!
//! The pipeline only reads the recorder's files and keeps its progress in `transcript.db`, so it
//! can stop, crash or wait for consent at any moment without costing audio. Each event's key is
//! kept there once the event is in the log, and checked against the log at start, so nothing is
//! sent twice. With speaker labels a follower thread stores who spoke when (`speakers/`): call
//! windows are cut up to its settled position, and passages committed without a speaker are
//! named later.

use crate::wall_ms as now_ms;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::Value;
use voice_bridge::{EventLog, LogError, Stored};
use voice_core::{Hints, LocalEngine, ProviderError, SpeechToText};
use voice_protocol::{events, passage_id, MeetingState, MeetingStateChange, Passage, Speaker, Track};

use crate::library::{MeetingDir, MeetingFile};
use crate::reader::{audio_missing, segment_samples, TrackReader, PER_MS};
use crate::screen::{derived_key, ScreenDerived, ScreenFollower};
use crate::segmentation::{
    draft, next_boundary_with, owned_tokens, timed_passages, within, worth_recognizing, Draft, CORE_LIMIT,
    LEFT_CONTEXT, RATE, RIGHT_CONTEXT,
};
use crate::speakers::follower::{Follower, FollowerHandle, FollowerShared, FollowerTiming, Snapshot};
use crate::speakers::pyannote_follower::{self, PyannoteFollower};
use crate::speakers::split::{call_pieces, mic_pieces, mic_voice};
use crate::speakers::stream::StreamFollower;
use crate::speakers::turns::{passage_speaker, segment_passages, speaker_passages, turn_cuts, window_speaker, Turn};
use crate::speakers::{LabelState, LabelStatus, Labels, StreamOptions};
use crate::stt::{Heard, Recognizer, TimedSpeechToText};
use crate::transcript::{
    call_number, mic_number, stored_cursor, taken_key, Outcome, StoredPassage, StoredSegment, Transcript, BACKFILL_KEY,
    DIARIZE_KEY, LABELLED_KEY, MODE_KEY, REASON_KEY, RETRIES_KEY, RETRY_REASON, SETTLED_KEY,
};
use crate::watcher::{mark_key, state_key, tracks_of, Derived, Mapper, Stop, Stretch, TimelineWatcher};

/// How late a track's next segment may still start: a padded loopback logs it up to 0.5 s late.
const SETTLE_MS: u64 = 1_000;
/// While a track has no audio, the pipeline moves past the silence in steps of at least 5 s.
const GAP_STEP: u64 = 5 * RATE as u64;
/// Segments this close are one stretch: drift correction leaves gaps of about 0.1 s
/// (voice/RECORDING.md), and a lost device is retried every second, so a real gap is longer.
pub(crate) const DRIFT_GAP: u64 = 300 * PER_MS;
/// Recognition waits while the user dictates, up to two minutes (Ownkey `service.py:973-986`).
const DICTATION_YIELD_MS: u64 = 120_000;
const SHUTDOWN_WAIT: Duration = Duration::from_secs(5);
/// Turns this far around a window still decide its words and cuts.
const TURN_MARGIN_MS: u64 = 2_000;
/// The [`Labels::Off`] reason of a provider that streams, while its stream can't be set up yet.
pub const STREAM_REASON: &str = "stream";
/// Why a meeting labelled by one diarizer has no labels in a pipeline given the other (Settings
/// switched while it recorded): it keeps its mode and goes on as after a lost follower.
const SWITCHED_REASON: &str = "config";

/// The reader for one track; `lengths` keeps the samples of ended segments, which can't change, once their file
/// holds all of them. A file the cache limit removed, or a short one, is looked at again each time, so audio fetched
/// back is read and the pipeline can tell what is gone (`Worker::track_audio_gone`).
pub(crate) fn read_track(
    dir: &Path,
    track: Track,
    mapper: &Mapper,
    lengths: &mut HashMap<(String, u64), u64>,
) -> TrackReader {
    TrackReader::with_lengths(dir, track.as_str(), mapper.segments(), |s| match s.ended {
        Some(ended) => {
            let key = (s.track.clone(), s.seq);
            if let Some(&samples) = lengths.get(&key) {
                return samples;
            }
            let samples = segment_samples(&dir.join(&s.file), Some(ended));
            if samples == ended {
                lengths.insert(key, samples);
            }
            samples
        }
        None => segment_samples(&dir.join(&s.file), None),
    })
}

/// Whether the track has a segment the recorder still writes.
pub(crate) fn has_open_segment(mapper: &Mapper, track: Track) -> bool {
    mapper.segments().iter().any(|s| s.track == track.as_str() && s.ended.is_none())
}

/// The meeting sample up to which the track is settled: recorded, or a gap nothing can fill.
pub(crate) fn track_horizon(mapper: &Mapper, track: Track, reader: &TrackReader, stopped: bool) -> u64 {
    let end = reader.end();
    if stopped || has_open_segment(mapper, track) {
        end
    } else {
        end.max(mapper.latest_t().saturating_sub(SETTLE_MS) * PER_MS)
    }
}

/// Whether the user dictates now, and recognition should wait.
pub(crate) fn dictating(mapper: &Mapper, yield_ms: u64) -> bool {
    mapper.dictating_since().is_some_and(|since| mapper.latest_t().saturating_sub(since) < yield_ms)
}

/// `meta` keys a window sets in the transaction that stores it.
type MetaUpdates = Vec<(String, String)>;

/// The decision 10 consent check: `Err(reason)` keeps transcription waiting.
pub type ConsentCheck = Arc<dyn Fn() -> Result<(), String> + Send + Sync>;

/// What holds a meeting's transcript for a pipeline that transcribes it again after it failed: nothing else writes
/// it until the last clone is dropped.
pub type Held = Arc<dyn std::any::Any + Send + Sync>;

/// Takes the hold a pipeline needs before it transcribes a failed meeting again, by meeting id, or `None` while
/// something else writes the meeting's transcript, such as a diarization: the pipeline looks again later.
pub type RetryHold = Arc<dyn Fn(&str) -> Option<Held> + Send + Sync>;

/// The reason a pipeline gives when the audio a failed meeting still needs is gone.
pub const AUDIO_MISSING: &str = "The meeting's audio is no longer on this computer.";

/// How a pipeline transcribes.
#[derive(Clone)]
pub struct PipelineOptions {
    pub stt: Arc<dyn SpeechToText>,
    /// `stt` with word timings, as Orukeet has: windows get context and passages split at pauses.
    pub timed: Option<Arc<dyn TimedSpeechToText>>,
    pub hints: Hints,
    /// Decision 10: `Err(reason)` while audio may not go to the provider; recording goes on.
    pub transcription_allowed: ConsentCheck,
    pub timing: Timing,
    /// Who labels the call's speakers. [`Labels::Off`] makes the whole call `call-1`.
    pub labels: Labels,
    /// The Settings switch for a meeting that chooses its label mode now; one that has its mode
    /// keeps it, so `labels` still carries Nemotron when this is off.
    pub live_speakers: bool,
    /// Mistral's realtime stream, which then transcribes both tracks and labels the call.
    pub stream: Option<StreamOptions>,
    /// How the speaker and stream followers poll, push and retry.
    pub speakers: FollowerTiming,
    /// Takes the hold on a failed meeting before the pipeline transcribes it again.
    pub retry_hold: RetryHold,
    /// A hold the caller took already, as `meeting.retry` does before it answers. The pipeline keeps it until it
    /// ends, so it never has to take its own.
    pub held: Option<Held>,
}

impl PipelineOptions {
    /// Transcribes with `stt`, always allowed, without hints or speaker labels.
    pub fn new(stt: Arc<dyn SpeechToText>) -> PipelineOptions {
        PipelineOptions {
            stt,
            timed: None,
            hints: Hints::default(),
            transcription_allowed: Arc::new(|| Ok(())),
            timing: Timing::default(),
            labels: Labels::Off { reason: "off".into() },
            live_speakers: true,
            stream: None,
            speakers: FollowerTiming::default(),
            retry_hold: Arc::new(|_| Some(Arc::new(()))),
            held: None,
        }
    }

    /// Transcribes on this computer with Orukeet, using its word timings.
    pub fn local(engine: LocalEngine) -> PipelineOptions {
        PipelineOptions { timed: Some(Arc::new(engine.clone())), ..PipelineOptions::new(Arc::new(engine)) }
    }
}

/// How often the pipeline looks and how it retries. The defaults are Ownkey's.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Timing {
    /// Between looks when nothing was ready.
    pub poll: Duration,
    /// Between looks right after a window.
    pub busy_poll: Duration,
    /// The first wait after a failed recognition; it doubles up to `retry_max`.
    pub retry_first: Duration,
    pub retry_max: Duration,
    /// Failed recognitions in a row after the stop that make it `failed`; never while recording.
    pub attempts_after_stop: u32,
}

impl Default for Timing {
    fn default() -> Timing {
        Timing {
            poll: Duration::from_millis(150),
            busy_poll: Duration::from_millis(30),
            retry_first: Duration::from_secs(2),
            retry_max: Duration::from_secs(60),
            attempts_after_stop: 5,
        }
    }
}

/// What a pipeline is doing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PipelineState {
    Starting,
    /// Up to date with the recording, waiting for more audio.
    Listening,
    /// A recognition call is running.
    Transcribing,
    /// Transcription waits for consent (decision 10), or a failed meeting for its hold ([`RetryHold`]); recording
    /// goes on.
    Waiting {
        reason: String,
    },
    /// Recognition or the disk failed; the pipeline tries again.
    Retrying {
        error: String,
    },
    /// Every recorded second is transcribed.
    Done,
    /// Recognition kept failing after the stop; the audio stays for a later pipeline.
    Failed {
        reason: String,
    },
    /// Shut down, or the meeting is gone.
    Stopped,
}

impl PipelineState {
    /// Whether the pipeline's thread has nothing more to do.
    pub fn is_final(&self) -> bool {
        matches!(self, PipelineState::Done | PipelineState::Failed { .. } | PipelineState::Stopped)
    }
}

/// Starts pipelines.
pub struct Pipeline;

impl Pipeline {
    /// Follows `dir` on its own thread until its timeline has `stop` and every recorded second is
    /// transcribed, sending `meeting.started`, the speakers, `meeting.state`, `mark`, `passage` and
    /// finally `done` (or `failed`) to `log`. Without labels the speakers are `mic` and `call-1`
    /// from the start; with them, each `call-N` comes right before the first passage naming it.
    pub fn start(dir: MeetingDir, log: EventLog, opts: PipelineOptions) -> PipelineHandle {
        let shared = Arc::new(Shared::default());
        let meeting = dir.id().to_string();
        let thread = {
            let shared = shared.clone();
            thread::Builder::new().name(format!("meeting-{meeting}")).spawn(move || {
                run(dir, log, opts, &shared);
                shared.finish();
            })
        };
        let thread = match thread {
            Ok(thread) => Some(thread),
            Err(e) => {
                shared.set(PipelineState::Failed { reason: format!("Voice couldn't start transcribing: {e}") });
                shared.finish();
                None
            }
        };
        PipelineHandle { meeting, shared, thread }
    }
}

/// A running pipeline. Dropping it asks the pipeline to stop without waiting.
pub struct PipelineHandle {
    meeting: String,
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

impl PipelineHandle {
    pub fn meeting(&self) -> &str {
        &self.meeting
    }

    pub fn state(&self) -> PipelineState {
        self.shared.state()
    }

    /// What speaker labels are doing for this meeting, for Settings.
    pub fn labels(&self) -> LabelStatus {
        match &*lock(&self.shared.labels) {
            LabelView::Fixed(status) => status.clone(),
            LabelView::Live(follower) => follower.status(),
        }
    }

    /// Looks again now instead of at the next poll, for instance after the user gave consent.
    pub fn wake(&self) {
        self.shared.wake();
    }

    /// Stops following the meeting; the recorder isn't touched. The followers write nothing more
    /// once this returns, even while a recognition call keeps the thread busy; it waits up to 5 s
    /// for such a call, whose result is still stored.
    pub fn shutdown(mut self) {
        self.shared.request_stop();
        if self.shared.wait_finished(SHUTDOWN_WAIT) {
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }
}

impl Drop for PipelineHandle {
    fn drop(&mut self) {
        self.shared.request_stop();
    }
}

/// Where [`PipelineHandle::labels`] reads from.
enum LabelView {
    Fixed(LabelStatus),
    Live(Arc<FollowerShared>),
}

impl Default for LabelView {
    fn default() -> LabelView {
        LabelView::Fixed(fixed_status("off", LabelState::Off, None))
    }
}

fn fixed_status(mode: &str, state: LabelState, reason: Option<String>) -> LabelStatus {
    LabelStatus { mode: mode.to_owned(), state, reason, epoch: 0, speakers: 0, settled_ms: None, worker_pid: None }
}

#[derive(Default)]
struct Shared {
    state: Mutex<Option<PipelineState>>,
    stop: AtomicBool,
    flags: Mutex<Flags>,
    signal: Condvar,
    labels: Mutex<LabelView>,
    /// Every follower started, so a stop reaches them while a recognition call blocks the thread.
    followers: Mutex<Vec<Arc<FollowerShared>>>,
}

#[derive(Default)]
struct Flags {
    woken: bool,
    finished: bool,
}

impl Shared {
    fn state(&self) -> PipelineState {
        lock(&self.state).clone().unwrap_or(PipelineState::Starting)
    }

    fn set(&self, state: PipelineState) {
        *lock(&self.state) = Some(state);
    }

    fn set_labels(&self, view: LabelView) {
        *lock(&self.labels) = view;
    }

    fn stopping(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    /// Asks the pipeline and its followers to stop. When this returns, no follower writes again.
    fn request_stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        for follower in lock(&self.followers).iter() {
            follower.request_stop();
        }
        self.wake();
    }

    /// A starting follower's status, kept so a stop reaches it even before its thread writes.
    fn follower(&self, mode: &str) -> Arc<FollowerShared> {
        let follower = FollowerShared::new(mode);
        let mut followers = lock(&self.followers);
        if self.stopping() {
            follower.request_stop();
        }
        followers.push(follower.clone());
        follower
    }

    fn wake(&self) {
        lock(&self.flags).woken = true;
        self.signal.notify_all();
    }

    /// Sleeps for `wait`, or until woken or asked to stop.
    fn sleep(&self, wait: Duration) {
        let flags = lock(&self.flags);
        let (mut flags, _) = self
            .signal
            .wait_timeout_while(flags, wait, |f| !f.woken && !self.stopping())
            .unwrap_or_else(PoisonError::into_inner);
        flags.woken = false;
    }

    fn finish(&self) {
        {
            let mut state = lock(&self.state);
            if !state.as_ref().is_some_and(PipelineState::is_final) {
                *state = Some(PipelineState::Stopped);
            }
        }
        lock(&self.flags).finished = true;
        self.signal.notify_all();
    }

    fn wait_finished(&self, wait: Duration) -> bool {
        let flags = lock(&self.flags);
        let (flags, _) =
            self.signal.wait_timeout_while(flags, wait, |f| !f.finished).unwrap_or_else(PoisonError::into_inner);
        flags.finished
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn run(dir: MeetingDir, log: EventLog, opts: PipelineOptions, shared: &Shared) {
    let timing = &opts.timing;
    let mut errors = 0u32;
    let mut worker = loop {
        if shared.stopping() {
            return;
        }
        match Worker::open(dir.clone(), log.clone(), &opts) {
            Ok(Some(worker)) => break worker,
            Ok(None) => return,
            Err(e) => retry(shared, timing, &mut errors, e),
        }
    };
    errors = 0;
    while !shared.stopping() {
        let wait = match worker.step(shared) {
            Ok(Step::Progress) => timing.busy_poll,
            Ok(Step::Idle) => timing.poll,
            Ok(Step::Finished) => break,
            // A full disk or a locked file: the recording is safe, so try again later.
            Err(e) => {
                retry(shared, timing, &mut errors, e);
                continue;
            }
        };
        errors = 0;
        shared.sleep(wait);
    }
    worker.stop_followers();
}

fn retry(shared: &Shared, timing: &Timing, errors: &mut u32, e: Error) {
    *errors += 1;
    shared.set(PipelineState::Retrying { error: e.0 });
    shared.sleep(backoff(timing, *errors));
}

fn backoff(timing: &Timing, attempts: u32) -> Duration {
    let doublings = attempts.saturating_sub(1).min(16);
    timing.retry_first.saturating_mul(1 << doublings).min(timing.retry_max)
}

/// A failed step, as [`PipelineState::Retrying`] shows it.
struct Error(String);

macro_rules! error_from {
    ($($source:ty => $prefix:literal),*) => {
        $(impl From<$source> for Error {
            fn from(e: $source) -> Error {
                Error(format!(concat!($prefix, "{}"), e))
            }
        })*
    };
}

error_from!(
    rusqlite::Error => "the transcript store failed: ",
    LogError => "",
    io::Error => "the meeting folder can't be read: "
);

enum Step {
    Progress,
    Idle,
    /// Done, failed, or the meeting is gone.
    Finished,
}

enum Advance {
    /// A window or a gap was stored.
    Moved,
    /// The track needs more audio first.
    Waiting,
    /// The recording ended and every second of the track is transcribed.
    Complete,
    /// Recognition failed; wait before the next try.
    Backoff,
    /// Recognition failed too often after the recording ended.
    GiveUp(String),
}

/// What a pipeline does about a meeting that failed before ([`Worker::retry_if_failed`]).
enum Retry {
    /// Transcribe: the meeting didn't fail, or this pipeline took it up again.
    Go,
    /// Something else writes the meeting's transcript now: wait, with this reason, and look again.
    Held(String),
    /// The audio its transcript still needs is gone: the meeting stays, or ends, `failed`.
    NoAudio,
}

/// Why a failed meeting waits for its hold: a diarization of it runs.
const RETRY_HELD: &str = "Voice is telling the meeting's voices apart.";

/// A `failed` a try decided on: its meeting time, wall time and reason.
#[derive(Clone)]
struct Failing {
    at: u64,
    wall: u64,
    reason: String,
}

/// Failed recognitions in a row.
struct Failure {
    attempts: u32,
    after_stop: u32,
    until: Instant,
}

/// Who labels the call's speakers in this pipeline.
enum Run {
    /// `begin` hasn't decided yet.
    Undecided,
    /// The whole call is `call-1`, as in Voice 0.1.
    Off,
    /// Stored turns from Nemotron, or with `pyannote` from pyannoteAI's live service. `follower`
    /// is `None` when the meeting finished, or (`lost`) when no diarizer can run now, which
    /// counts as a failed follower.
    Turns { follower: Option<FollowerHandle>, lost: bool, pyannote: bool },
    /// Mistral's stream, one follower per track. `lost` without a stream in this pipeline: the
    /// windows wait for one that has it.
    Mistral { followers: Vec<(Track, FollowerHandle)>, diarize: bool, lost: bool },
}

/// A track's gate: how far its windows may go.
enum Gate {
    /// As far as the audio goes.
    Open,
    /// Up to this meeting sample.
    At(u64),
    /// As far as the audio goes while the follower stalls; not complete until it ends or fails.
    Stalled,
    /// The stream failed after the recording ended.
    Failed(String),
}

/// The speaker of a track without labels: `mic` "You", and the whole call as `call-1` "Speaker 1".
pub fn speaker_of(track: Track) -> Speaker {
    let (id, label) = match track {
        Track::Mic => ("mic", "You"),
        Track::Call => ("call-1", "Speaker 1"),
    };
    Speaker { id: id.to_owned(), track, label: label.to_owned() }
}

/// A labelled call speaker: `call-N` is "Speaker N".
pub(crate) fn call_speaker(id: &str) -> Speaker {
    Speaker { id: id.to_owned(), track: Track::Call, label: format!("Speaker {}", call_number(id).unwrap_or(1)) }
}

/// Another voice at the user's microphone after a split: `mic-N` is "Microphone N".
pub(crate) fn mic_speaker(id: &str) -> Speaker {
    Speaker { id: id.to_owned(), track: Track::Mic, label: format!("Microphone {}", mic_number(id).unwrap_or(2)) }
}

pub(crate) fn passage_key(id: &str, revision: u64) -> String {
    format!("passage:{id}:{revision}")
}

/// The keys of a meeting's logged events, oldest first, with their sequence numbers; `None` when
/// the meeting was removed. A speaker a later `speaker.removed` took away counts as never sent.
pub(crate) fn event_keys(stored: &[Stored]) -> Option<HashMap<String, u64>> {
    if stored.iter().any(|e| e.event == events::MEETING_REMOVED) {
        return None;
    }
    let mut keys = HashMap::new();
    // Each `processing` with the reason `retry` starts the next try, whose `processing` and `failed` have keys of
    // their own (`retry_key`).
    let mut tries = 0;
    for e in stored {
        if e.event == events::SPEAKER_REMOVED {
            if let Some(id) = e.data["id"].as_str() {
                keys.remove(&format!("speaker:{id}"));
            }
            continue;
        }
        tries += u64::from(starts_try(e));
        if let Some(key) = event_key(&e.event, &e.data, tries) {
            keys.insert(key, e.seq);
        }
    }
    Some(keys)
}

/// Whether a logged event starts a try of a failed meeting: `processing` with the reason `retry`.
fn starts_try(e: &Stored) -> bool {
    e.event == events::MEETING_STATE
        && e.data["state"] == MeetingState::Processing.as_str()
        && e.data["reason"] == RETRY_REASON
}

/// A meeting that failed, or that a pipeline took up again after it failed.
fn was_failed(outcome: &Outcome) -> bool {
    outcome.state == MeetingState::Failed
        || (outcome.state == MeetingState::Processing && outcome.reason.as_deref() == Some(RETRY_REASON))
}

/// The key of a `meeting.state` event: the first try keeps [`state_key`], and each later try of a failed meeting
/// has its own, so Rukoo sees its `processing` and its `failed`.
fn retry_key(state: MeetingState, at: u64, tries: u64) -> String {
    match tries {
        0 => state_key(state, at),
        n => format!("{}:retry:{n}", state_key(state, at)),
    }
}

/// How many times a pipeline took up the meeting again after it failed ([`RETRIES_KEY`]).
fn stored_tries(transcript: &Transcript) -> Result<u64, Error> {
    Ok(transcript.meta_get(RETRIES_KEY)?.and_then(|n| n.parse().ok()).unwrap_or(0))
}

/// A try whose `failed` reached the log, by `keys`, before its outcome was saved, as when Voice quit between the
/// two, failed: its outcome says so now, with the log's reason. The meeting is then taken up as the next try, and
/// this try's `failed` never goes out twice.
fn settle_failed_try(
    transcript: &mut Transcript,
    log: &EventLog,
    id: &str,
    keys: &HashMap<String, u64>,
) -> Result<(), Error> {
    let Some(outcome) = transcript.outcome()? else { return Ok(()) };
    let tries = stored_tries(transcript)?;
    if outcome.state != MeetingState::Processing
        || !keys.contains_key(&retry_key(MeetingState::Failed, outcome.at, tries))
    {
        return Ok(());
    }
    let reason = log
        .latest(id, events::MEETING_STATE)?
        .filter(|e| e.data["state"] == MeetingState::Failed.as_str())
        .and_then(|e| e.data["reason"].as_str().map(str::to_owned));
    transcript.set_outcome(&Outcome { state: MeetingState::Failed, reason, done_at: None, ..outcome })?;
    Ok(())
}

/// Whether audio a transcription of the meeting still needs is gone from this computer: a recorded segment past
/// what `transcript.db` covers of its track ([`audio_missing`]), as after the cache limit removed it. Reads without
/// creating `transcript.db`.
pub fn needed_audio_missing(dir: &MeetingDir) -> io::Result<bool> {
    let mut watcher = TimelineWatcher::new(dir.path());
    watcher.poll()?;
    let cursors = (stored_cursor(dir.path(), Track::Mic), stored_cursor(dir.path(), Track::Call));
    Ok(audio_missing(dir.path(), watcher.mapper().segments(), |track| track_cursor(track, cursors)))
}

/// The cursor of a segment's `track` from the microphone's and the call's, 0 for a track Voice doesn't know.
fn track_cursor(track: &str, (mic, call): (u64, u64)) -> u64 {
    match Track::parse(track) {
        Some(Track::Mic) => mic,
        Some(Track::Call) => call,
        None => 0,
    }
}

/// Sends a meeting event unless `emitted` says the log has it, and notes its key in
/// `transcript.db`. The pipeline and the microphone split both send this way.
pub(crate) fn emit_once<E: From<LogError> + From<rusqlite::Error>>(
    log: &EventLog,
    transcript: &Transcript,
    emitted: &mut HashSet<String>,
    meeting: &str,
    key: String,
    event: &str,
    data: Value,
) -> Result<(), E> {
    if emitted.contains(&key) {
        return Ok(());
    }
    match log.append(event, Some(meeting), data) {
        // The log has it now, which is what counts (see `Worker::open`): when the store's note
        // fails, the step that tries again mustn't send it a second time.
        Ok(seq) => {
            emitted.insert(key.clone());
            transcript.record_emitted(&key, seq)?;
        }
        // A bug built an event Rukoo would drop; sending it again can't help.
        Err(e @ (LogError::Invalid(_) | LogError::TooLarge { .. })) => {
            eprintln!("voice-meetings: {meeting}: dropped a {event} event: {e}");
            emitted.insert(key);
        }
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

/// The key of an event already in the log, as the pipeline would have made it; `tries` is the try of a failed
/// meeting it came in.
fn event_key(event: &str, data: &Value, tries: u64) -> Option<String> {
    let text = |key: &str| data[key].as_str();
    Some(match event {
        events::MEETING_STARTED => "started".to_owned(),
        events::MEETING_STATE => match (MeetingState::parse(text("state")?)?, data["at"].as_u64()?) {
            (state @ (MeetingState::Processing | MeetingState::Failed), at) => retry_key(state, at, tries),
            (state, at) => state_key(state, at),
        },
        events::SPEAKER => format!("speaker:{}", text("id")?),
        events::PASSAGE => passage_key(text("id")?, data["revision"].as_u64()?),
        events::MARK => mark_key(text("id")?, text("kind").unwrap_or_default(), data["until"].as_u64()),
        events::FRAME => format!("frame:{}", text("id")?),
        _ => return None,
    })
}

fn to_data(value: &impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("protocol types serialize")
}

#[derive(PartialEq)]
struct PendingWindow {
    cursor: u64,
    read_end: u64,
    owned_end: u64,
    last: bool,
    cuts: Vec<usize>,
}

struct Worker {
    pending_windows: HashMap<Track, PendingWindow>,
    dir: MeetingDir,
    id: String,
    file: MeetingFile,
    log: EventLog,
    transcript: Transcript,
    emitted: HashSet<String>,
    watcher: TimelineWatcher,
    recognizer: Recognizer,
    opts: PipelineOptions,
    tracks: Vec<Track>,
    /// Samples of segments that ended, which can't change any more.
    lengths: HashMap<(String, u64), u64>,
    /// The dictation stretches the passages were last flagged with.
    stretches: Vec<Stretch>,
    failure: Option<Failure>,
    next_track: usize,
    begun: bool,
    /// Whether this pipeline looked for a `failed` outcome to take up again.
    retried: bool,
    /// Whether this pipeline transcribes a meeting again after it failed: every window then needs its audio, which
    /// the cache limit may remove while the try runs.
    retrying: bool,
    /// The hold on the meeting while this pipeline transcribes it again after it failed.
    hold: Option<Held>,
    /// The `failed` of this try once it is decided: the log may have it, so the worker only finishes saving it and
    /// never transcribes again.
    failing: Option<Failing>,
    run: Run,
    /// The turn follower's status at the start of this step, so one step sees one state.
    snapshot: Option<Snapshot>,
    /// The screen journal's follower; the screen folder may first appear mid-meeting.
    screen: ScreenFollower,
    /// Screen events not in the log yet, oldest first. The follower never gives one twice, so
    /// one whose save failed waits here, and the meeting isn't done while any wait.
    screen_pending: VecDeque<ScreenDerived>,
}

impl Worker {
    /// `None` when the meeting is gone.
    fn open(dir: MeetingDir, log: EventLog, opts: &PipelineOptions) -> Result<Option<Worker>, Error> {
        if !dir.path().is_dir() {
            return Ok(None);
        }
        let file = dir.meeting()?;
        let mut transcript = Transcript::open(dir.path())?;
        let id = dir.id().to_string();
        // The log is the record of what Rukoo can get. A key the store remembers but the log
        // lacks (a power cut lost it) is sent again; one the log has but the store doesn't (Voice
        // died between the two writes) isn't.
        let (_, stored) = log.meeting_events(&id)?;
        let Some(keys) = event_keys(&stored) else {
            return Ok(None);
        };
        if transcript.emitted()? != keys {
            transcript.set_emitted(&keys)?;
        }
        let recognizer = match &opts.timed {
            Some(timed) => Recognizer::Timed(timed.clone()),
            None => Recognizer::Text(opts.stt.clone()),
        };
        settle_failed_try(&mut transcript, &log, &id, &keys)?;
        Ok(Some(Worker {
            watcher: TimelineWatcher::new(dir.path()),
            tracks: tracks_of(&file.tracks),
            screen: ScreenFollower::new(dir.path()),
            dir,
            id,
            file,
            log,
            transcript,
            emitted: keys.into_keys().collect(),
            recognizer,
            opts: opts.clone(),
            pending_windows: HashMap::new(),
            lengths: HashMap::new(),
            stretches: Vec::new(),
            failure: None,
            next_track: 0,
            begun: false,
            retried: false,
            retrying: false,
            hold: opts.held.clone(),
            failing: None,
            run: Run::Undecided,
            snapshot: None,
            screen_pending: VecDeque::new(),
        }))
    }

    /// Sends an event unless the log has it already.
    fn emit(&mut self, key: String, event: &str, data: Value) -> Result<(), Error> {
        emit_once(&self.log, &self.transcript, &mut self.emitted, &self.id, key, event, data)
    }

    /// Sends a passage, after the speaker it names when that speaker is new to Rukoo.
    fn emit_passage(&mut self, passage: &Passage) -> Result<(), Error> {
        if let Some(id) = passage.speaker.as_deref() {
            match passage.track {
                Track::Call if call_number(id).is_some() => self.send_new_speaker(call_speaker(id))?,
                // Another voice at the microphone, from a split.
                Track::Mic if mic_number(id).is_some() => self.send_new_speaker(mic_speaker(id))?,
                _ => {}
            }
        }
        self.emit(passage_key(&passage.id, passage.revision), events::PASSAGE, to_data(passage))
    }

    fn send_speaker(&mut self, speaker: Speaker) -> Result<(), Error> {
        self.transcript.save_speaker(&speaker)?;
        self.emit(format!("speaker:{}", speaker.id), events::SPEAKER, to_data(&speaker))
    }

    /// Stores and sends a speaker unless Rukoo has it.
    fn send_new_speaker(&mut self, speaker: Speaker) -> Result<(), Error> {
        if self.emitted.contains(&format!("speaker:{}", speaker.id)) {
            return Ok(());
        }
        self.send_speaker(speaker)
    }

    /// Stores a passage's next revision and sends it.
    fn revise(&mut self, mut passage: Passage) -> Result<(), Error> {
        passage.revision += 1;
        self.transcript.update_passage(&passage)?;
        self.emit_passage(&passage)
    }

    /// Whether the whole call is one speaker, `call-1`.
    fn call_is_one_speaker(&self) -> bool {
        match &self.run {
            Run::Off | Run::Undecided => true,
            Run::Mistral { diarize, .. } => !diarize,
            Run::Turns { .. } => false,
        }
    }

    /// Decides how the call's speakers are labelled, once per meeting: the first pipeline stores
    /// the mode, and every later one keeps it whatever the current options say.
    fn decide(&mut self, shared: &Shared) -> Result<(), Error> {
        // `begin` runs again after an error; the followers it started keep running.
        if !matches!(self.run, Run::Undecided) {
            return Ok(());
        }
        let mode = match self.transcript.meta_get(MODE_KEY)? {
            Some(mode) => mode,
            None => {
                let upgrade = self.transcript.has_passage_on(Track::Call)?;
                let stream_missing = self.opts.stream.is_none()
                    && matches!(&self.opts.labels, Labels::Off { reason } if reason == STREAM_REASON);
                if !upgrade && stream_missing {
                    // The provider streams but its stream can't be set up yet, as without an API
                    // key: a pipeline that has the stream chooses, so adding the key still streams.
                    return Ok(());
                }
                let (mode, reason) = if upgrade {
                    // Voice 0.1 transcribed part of it with the whole call as `call-1`; it
                    // finishes that way, so a name given to `call-1` keeps its meaning.
                    ("off", Some("upgrade".to_owned()))
                } else if self.opts.stream.is_some() {
                    ("mistral", None)
                } else if !self.opts.live_speakers {
                    ("off", Some("off".to_owned()))
                } else {
                    match &self.opts.labels {
                        Labels::Off { reason } => ("off", Some(reason.clone())),
                        Labels::Local { .. } | Labels::Cloud { .. } if !self.tracks.contains(&Track::Call) => {
                            ("off", Some("noCall".to_owned()))
                        }
                        Labels::Local { .. } => ("nemotron", None),
                        Labels::Cloud { .. } => (pyannote_follower::ENGINE, None),
                    }
                };
                if let Some(reason) = &reason {
                    self.transcript.meta_set(REASON_KEY, reason)?;
                }
                if mode == "mistral" {
                    let diarize = self.opts.stream.as_ref().is_some_and(|s| s.diarize);
                    self.transcript.meta_set(DIARIZE_KEY, if diarize { "1" } else { "0" })?;
                }
                self.transcript.meta_set(MODE_KEY, mode)?;
                mode.to_owned()
            }
        };
        let reason = self.transcript.meta_get(REASON_KEY)?;
        let ended = self.transcript.outcome()?;
        let finished = ended.as_ref().is_some_and(|o| o.state == MeetingState::Done);
        let failed = ended.as_ref().is_some_and(was_failed);
        // The whole call was labelled after the stop, while the meeting may still wait for its
        // transcription, as for consent, through many Voice starts.
        let labelled = self.transcript.meta_get(LABELLED_KEY)?.as_deref() == Some("1");
        // Labels that can't go on in this pipeline: lost while the call still needs them.
        let without = |mode: &str, reason: &str| {
            let lost = !finished && !failed && !labelled;
            let state = if lost { LabelState::Failed } else { LabelState::Finished };
            shared.set_labels(LabelView::Fixed(fixed_status(mode, state, lost.then(|| reason.to_owned()))));
            lost
        };
        self.run = match mode.as_str() {
            "nemotron" | pyannote_follower::ENGINE => {
                let pyannote = mode == pyannote_follower::ENGINE;
                let timing = self.opts.speakers.clone();
                let (follower, lost) = match (&self.opts.labels, pyannote) {
                    // No follower for a meeting that ended `done` or `failed`, such as one restored
                    // from the bucket, or whose labels are done: its speaker ids stay as stored.
                    (Labels::Local { .. }, false) | (Labels::Cloud { .. }, true) if finished || failed || labelled => {
                        shared.set_labels(LabelView::Fixed(fixed_status(&mode, LabelState::Finished, None)));
                        (None, false)
                    }
                    (Labels::Local { diarizer }, false) => {
                        let status = shared.follower("nemotron");
                        (Some(Follower::start(self.dir.clone(), diarizer.clone(), timing, status)), false)
                    }
                    (Labels::Cloud { diarizer, allowed }, true) => {
                        let status = shared.follower(pyannote_follower::ENGINE);
                        let (dir, diarizer, allowed) = (self.dir.clone(), diarizer.clone(), allowed.clone());
                        (Some(PyannoteFollower::start(dir, diarizer, allowed, timing, status)), false)
                    }
                    (Labels::Off { reason }, _) => (None, without(&mode, reason)),
                    _ => (None, without(&mode, SWITCHED_REASON)),
                };
                if let Some(follower) = &follower {
                    shared.set_labels(LabelView::Live(follower.shared().clone()));
                }
                Run::Turns { follower, lost, pyannote }
            }
            "mistral" => {
                let diarize = self.transcript.meta_get(DIARIZE_KEY)?.as_deref() == Some("1");
                match self.opts.stream.clone() {
                    // The stream transcribes as well as labels, so a meeting that failed gets it
                    // again; a reconnect keeps the ids.
                    Some(mut opts) if !finished => {
                        // Whether the call is labelled was stored with the mode.
                        opts.diarize = diarize;
                        let followers: Vec<(Track, FollowerHandle)> =
                            self.tracks.iter().map(|&track| (track, self.start_stream(shared, track, &opts))).collect();
                        let shown = followers
                            .iter()
                            .find(|(t, _)| *t == Track::Call)
                            .or(followers.first())
                            .map(|(_, f)| f.shared().clone());
                        if let Some(shown) = shown {
                            shared.set_labels(LabelView::Live(shown));
                        }
                        self.recognizer = Recognizer::Stream;
                        Run::Mistral { followers, diarize, lost: false }
                    }
                    Some(_) => {
                        self.recognizer = Recognizer::Stream;
                        shared.set_labels(LabelView::Fixed(fixed_status("mistral", LabelState::Finished, None)));
                        Run::Mistral { followers: Vec::new(), diarize, lost: false }
                    }
                    None => {
                        let status = fixed_status("mistral", LabelState::Failed, Some("stream".into()));
                        shared.set_labels(LabelView::Fixed(status));
                        Run::Mistral { followers: Vec::new(), diarize, lost: true }
                    }
                }
            }
            _ => {
                shared.set_labels(LabelView::Fixed(fixed_status("off", LabelState::Off, reason)));
                Run::Off
            }
        };
        Ok(())
    }

    /// A stream follower for one track of a Mistral meeting.
    fn start_stream(&self, shared: &Shared, track: Track, opts: &StreamOptions) -> FollowerHandle {
        StreamFollower::start(
            self.dir.clone(),
            track,
            opts.clone(),
            self.opts.transcription_allowed.clone(),
            self.opts.speakers.clone(),
            self.opts.timing.attempts_after_stop,
            shared.follower("mistral"),
        )
    }

    /// The events before anything recorded, and passages an earlier pipeline stored but didn't send.
    fn begin(&mut self, shared: &Shared) -> Result<(), Error> {
        self.emit("started".into(), events::MEETING_STARTED, self.file.started())?;
        self.decide(shared)?;
        // Still undecided: a stream that can't be set up yet. Its call speakers come once it can.
        let decided = !matches!(self.run, Run::Undecided);
        for track in self.tracks.clone() {
            if track == Track::Mic || (decided && self.call_is_one_speaker()) {
                self.send_speaker(speaker_of(track))?;
            }
        }
        // A restarted or restored pipeline sends its call speakers again, before their passages.
        if !self.call_is_one_speaker() {
            for id in self.transcript.speaker_ids()? {
                self.send_new_speaker(call_speaker(&id))?;
            }
        }
        if matches!(self.run, Run::Off) && self.tracks.contains(&Track::Call) {
            self.unlabelled_to_call_1()?;
        }
        for stored in self.transcript.passages()? {
            self.emit_passage(&stored.passage)?;
        }
        self.begun = true;
        Ok(())
    }

    /// Stops the speaker and stream followers, waiting a little for each.
    fn stop_followers(&mut self) {
        match std::mem::replace(&mut self.run, Run::Undecided) {
            Run::Turns { follower: Some(f), .. } => f.stop(),
            Run::Mistral { followers, .. } => followers.into_iter().for_each(|(_, f)| f.stop()),
            _ => {}
        }
    }

    fn step(&mut self, shared: &Shared) -> Result<Step, Error> {
        if !self.dir.path().is_dir() {
            return Ok(Step::Finished);
        }
        // A try whose `failed` went out, or was about to, ends with it, also when saving it failed: a recognizer that
        // works again can't add `done` after it in the same try.
        if let Some(Failing { at, wall, reason }) = self.failing.clone() {
            self.fail_at(at, wall, reason.clone())?;
            shared.set(PipelineState::Failed { reason });
            return Ok(Step::Finished);
        }
        if !self.begun {
            // A meeting that failed before is written by nothing else while this pipeline holds it. Until then it
            // starts no follower and writes nothing, not even what the log lacks.
            if let Some(reason) = self.hold_failed()? {
                shared.set(PipelineState::Waiting { reason });
                return Ok(Step::Idle);
            }
            self.begin(shared)?;
        }
        for derived in self.watcher.poll()? {
            self.apply(derived)?;
        }
        self.poll_screen()?;
        self.follow_new_tracks(shared)?;
        self.flag_dictation()?;
        self.snapshot = match &self.run {
            Run::Turns { follower: Some(f), .. } => Some(f.shared().snapshot()),
            _ => None,
        };
        self.switch_to_off_if_failed(shared)?;
        self.backfill_speakers()?;
        let stop = self.watcher.mapper().stop().cloned();
        // A meeting transcribed already, such as one from another computer, sends nothing to a
        // provider, so it doesn't wait for consent.
        let transcribed = self.transcript.outcome()?.is_some_and(|o| o.state == MeetingState::Done);
        if !transcribed {
            if let Err(reason) = (self.opts.transcription_allowed)() {
                shared.set(PipelineState::Waiting { reason });
                return Ok(Step::Idle);
            }
        }
        if !self.retried {
            match self.retry_if_failed()? {
                Retry::Go => self.retried = true,
                Retry::Held(reason) => {
                    shared.set(PipelineState::Waiting { reason });
                    return Ok(Step::Idle);
                }
                Retry::NoAudio => {
                    shared.set(PipelineState::Failed { reason: AUDIO_MISSING.into() });
                    return Ok(Step::Finished);
                }
            }
        }
        if self.failure.as_ref().is_some_and(|f| Instant::now() < f.until) {
            return Ok(Step::Idle);
        }
        if stop.is_none() && dictating(self.watcher.mapper(), DICTATION_YIELD_MS) {
            shared.set(PipelineState::Listening);
            return Ok(Step::Idle);
        }
        let count = self.tracks.len();
        let mut complete = true;
        // A transcribed meeting only sends what it has: audio past its transcript stays here.
        let tracks = if transcribed { 0 } else { count };
        for k in 0..tracks {
            let i = (self.next_track + k) % count;
            match self.advance(self.tracks[i], stop.is_some(), shared)? {
                Advance::Moved => {
                    self.next_track = (i + 1) % count;
                    if self.failure.is_none() {
                        shared.set(PipelineState::Listening);
                    }
                    return Ok(Step::Progress);
                }
                Advance::Waiting => complete = false,
                Advance::Complete => {}
                Advance::Backoff => return Ok(Step::Idle),
                Advance::GiveUp(reason) => {
                    if let Some(stop) = &stop {
                        if !self.screen_settled(stop)? {
                            return Ok(Step::Idle);
                        }
                        self.end(stop, Some(reason.clone()))?;
                    }
                    shared.set(PipelineState::Failed { reason });
                    return Ok(Step::Finished);
                }
            }
        }
        match stop {
            Some(stop) if complete && self.screen_settled(&stop)? => {
                // The follower finished: name what the last turns settle before `done`.
                self.backfill_speakers()?;
                self.end(&stop, None)?;
                shared.set(PipelineState::Done);
                Ok(Step::Finished)
            }
            _ => {
                if self.failure.is_none() {
                    shared.set(PipelineState::Listening);
                }
                Ok(Step::Idle)
            }
        }
    }

    fn apply(&mut self, derived: Derived) -> Result<(), Error> {
        let key = derived.key();
        match derived {
            Derived::Mark(mark) => {
                self.transcript.save_mark(&mark)?;
                self.emit(key, events::MARK, to_data(&mark))
            }
            Derived::State(change) => {
                if change.state == MeetingState::Processing && self.transcript.outcome()?.is_none() {
                    self.transcript.set_outcome(&Outcome {
                        state: MeetingState::Processing,
                        at: change.at,
                        ended_at: change.ended_at.unwrap_or_else(now_ms),
                        reason: change.reason.clone(),
                        done_at: None,
                    })?;
                }
                self.emit(key, events::MEETING_STATE, to_data(&change))
            }
        }
    }

    /// A track the recorder records that meeting.json didn't name gets followed too, and in a
    /// Mistral meeting streamed, since its windows read only what a stream stored.
    fn follow_new_tracks(&mut self, shared: &Shared) -> Result<(), Error> {
        for track in tracks_of(self.watcher.mapper().segments().iter().map(|s| s.track.as_str())) {
            if self.tracks.contains(&track) {
                continue;
            }
            self.tracks.push(track);
            self.tracks.sort();
            if track == Track::Mic || self.call_is_one_speaker() {
                self.send_speaker(speaker_of(track))?;
            }
            // A finished meeting runs no followers and starts none.
            let follower = match (&self.run, &self.opts.stream) {
                (Run::Mistral { followers, diarize, lost: false }, Some(opts)) if !followers.is_empty() => {
                    let mut opts = opts.clone();
                    opts.diarize = *diarize;
                    Some(self.start_stream(shared, track, &opts))
                }
                _ => None,
            };
            if let (Some(follower), Run::Mistral { followers, .. }) = (follower, &mut self.run) {
                if track == Track::Call {
                    shared.set_labels(LabelView::Live(follower.shared().clone()));
                }
                followers.push((track, follower));
            }
        }
        Ok(())
    }

    /// Marks the microphone's passages that overlap a dictation stretch, and unmarks them when a
    /// stretch turns out shorter. A changed flag is a new revision.
    fn flag_dictation(&mut self) -> Result<(), Error> {
        let stretches = self.watcher.mapper().stretches();
        if stretches == self.stretches {
            return Ok(());
        }
        self.stretches = stretches;
        for stored in self.transcript.passages()? {
            let mut passage = stored.passage;
            let dictation = self.in_dictation(passage.track, passage.start, passage.end);
            if dictation != passage.dictation {
                passage.dictation = dictation;
                // In a split microphone, dictation is the user's and the rest goes by the turns.
                if let Some(turns) = self.mic_voices(passage.track, passage.start, passage.end)? {
                    passage.speaker = Some(mic_voice(&turns, passage.start, passage.end, dictation));
                }
                self.revise(passage)?;
            }
        }
        Ok(())
    }

    /// The stored turns of `track` around `[start_ms, end_ms]`.
    fn turns_around(&self, track: Track, start_ms: u64, end_ms: u64) -> Result<Vec<Turn>, Error> {
        Ok(self.transcript.turns(track, start_ms.saturating_sub(TURN_MARGIN_MS), end_ms + TURN_MARGIN_MS)?)
    }

    /// The microphone's turns around `[start_ms, end_ms]` once a split told its voices apart, so
    /// later passages are cut and voiced as the split's were; `None` otherwise.
    fn mic_voices(&self, track: Track, start_ms: u64, end_ms: u64) -> Result<Option<Vec<Turn>>, Error> {
        if track != Track::Mic || self.transcript.split_voices()?.is_none() {
            return Ok(None);
        }
        Ok(Some(self.turns_around(Track::Mic, start_ms, end_ms)?))
    }

    /// A Nemotron or pyannoteAI meeting whose labeller failed before any call speaker reached
    /// Rukoo goes on without labels; passages a stalled labeller let through get `call-1` too. A
    /// Mistral meeting never switches: recorded windows can't go to a realtime model.
    fn switch_to_off_if_failed(&mut self, shared: &Shared) -> Result<(), Error> {
        let failed = match &self.run {
            Run::Turns { follower: Some(_), .. } => {
                self.snapshot.as_ref().is_some_and(|s| s.state == LabelState::Failed)
            }
            Run::Turns { lost, .. } => *lost,
            _ => false,
        };
        if !failed || self.emitted.iter().any(|k| k.starts_with("speaker:call-")) {
            return Ok(());
        }
        let reason = match (&self.run, &self.opts.labels) {
            (Run::Turns { lost: true, .. }, Labels::Off { reason }) => reason.clone(),
            (Run::Turns { lost: true, pyannote: false, .. }, Labels::Cloud { .. })
            | (Run::Turns { lost: true, pyannote: true, .. }, Labels::Local { .. }) => SWITCHED_REASON.to_owned(),
            // pyannoteAI's follower says why: failing sessions, a refused key, settings or consent.
            (Run::Turns { follower: Some(f), pyannote: true, .. }, _) => {
                f.shared().status().reason.unwrap_or_else(|| pyannote_follower::STREAM_FAILED.to_owned())
            }
            _ => "runtimeFailed".to_owned(),
        };
        if let Some(error) = self.snapshot.as_ref().and_then(|s| s.error.clone()) {
            eprintln!("voice-meetings: {}: speaker labels are off for this meeting: {error}", self.id);
        }
        self.transcript.meta_set(MODE_KEY, "off")?;
        self.transcript.meta_set(REASON_KEY, &reason)?;
        self.stop_followers();
        self.run = Run::Off;
        self.snapshot = None;
        shared.set_labels(LabelView::Fixed(fixed_status("off", LabelState::Failed, Some(reason))));
        if self.tracks.contains(&Track::Call) {
            self.send_speaker(speaker_of(Track::Call))?;
        }
        self.unlabelled_to_call_1()
    }

    /// Without labels the whole call is `call-1`, also what a stalled labeller let through.
    fn unlabelled_to_call_1(&mut self) -> Result<(), Error> {
        for stored in self.transcript.null_call_passages(0, u64::MAX)? {
            let mut passage = stored.passage;
            passage.speaker = Some(speaker_of(Track::Call).id);
            self.revise(passage)?;
        }
        Ok(())
    }

    /// Names call passages committed without a speaker once the turns over them are settled and
    /// exactly one speaker overlaps them. A named passage never changes its speaker.
    fn backfill_speakers(&mut self) -> Result<(), Error> {
        if !matches!(self.run, Run::Turns { .. }) {
            return Ok(());
        }
        let settled = self.transcript.meta_u64(SETTLED_KEY)?.unwrap_or(0);
        let mark = self.transcript.meta_u64(BACKFILL_KEY)?.unwrap_or(0);
        let waiting = self.transcript.null_call_passages(mark, settled)?;
        let (Some(first), Some(last)) = (waiting.first(), waiting.last()) else {
            return Ok(());
        };
        let turns = self.turns_around(Track::Call, first.passage.start, last.passage.end)?;
        let mut checked = mark;
        for stored in waiting {
            let mut passage = stored.passage;
            checked = checked.max(passage.end);
            if let Some(id) = passage_speaker(&turns, passage.start, passage.end) {
                passage.speaker = Some(id);
                self.revise(passage)?;
            }
        }
        self.transcript.meta_set(BACKFILL_KEY, &checked.to_string())?;
        Ok(())
    }

    /// Dictation goes into the microphone; the call track carries the other people.
    fn in_dictation(&self, track: Track, start: u64, end: u64) -> bool {
        track == Track::Mic && self.watcher.mapper().stretches().iter().any(|s| s.overlaps(start, end))
    }

    /// How far the track's windows may go now.
    fn gate(&self, track: Track, reader: &TrackReader, stopped: bool) -> Gate {
        match &self.run {
            Run::Turns { follower: Some(_), .. } if track == Track::Call => {
                let Some(snapshot) = &self.snapshot else {
                    return Gate::Open;
                };
                if matches!(snapshot.state, LabelState::Finished | LabelState::Failed) {
                    return Gate::Open;
                }
                let settled = snapshot.settled_ms.unwrap_or(0) * PER_MS;
                // A stalled follower lets transcription go on; those passages get their speaker later.
                if snapshot.progress.elapsed() >= self.opts.speakers.stall && reader.end() > settled {
                    Gate::Stalled
                } else {
                    Gate::At(settled)
                }
            }
            Run::Mistral { followers, .. } => {
                let Some((_, follower)) = followers.iter().find(|(t, _)| *t == track) else {
                    return Gate::Open;
                };
                let snapshot = follower.shared().snapshot();
                match snapshot.state {
                    LabelState::Finished => Gate::Open,
                    LabelState::Failed if stopped => {
                        Gate::Failed(snapshot.error.unwrap_or_else(|| "The streaming transcription failed.".into()))
                    }
                    _ => Gate::At(snapshot.settled_ms.unwrap_or(0) * PER_MS),
                }
            }
            _ => Gate::Open,
        }
    }

    /// Whether the call's words get their speakers from Nemotron's or pyannoteAI's turns.
    fn labels_by_turns(&self, track: Track) -> bool {
        track == Track::Call && matches!(self.run, Run::Turns { .. })
    }

    /// Transcribes the track's next window, or moves past a gap.
    fn advance(&mut self, track: Track, stopped: bool, shared: &Shared) -> Result<Advance, Error> {
        let reader = read_track(self.dir.path(), track, self.watcher.mapper(), &mut self.lengths);
        let horizon = track_horizon(self.watcher.mapper(), track, &reader, stopped);
        let cursor = self.transcript.cursor(track)?;
        // A try of a failed meeting needs every second it hasn't transcribed. The cache limit can remove a segment
        // while the try runs, and the reader would take it for a gap or a shorter track: the try fails before the
        // cursor moves over it.
        if self.retrying && self.track_audio_gone(track, cursor) {
            return Ok(if stopped { Advance::GiveUp(AUDIO_MISSING.into()) } else { Advance::Waiting });
        }
        let (gate, released) = match self.gate(track, &reader, stopped) {
            Gate::Failed(reason) => return Ok(Advance::GiveUp(reason)),
            Gate::At(g) => (Some(g), false),
            Gate::Stalled => (None, false),
            Gate::Open => (None, true),
        };
        if cursor >= horizon {
            // With labels, `done` also waits for the follower to finish or fail.
            if !(stopped && released) {
                return Ok(Advance::Waiting);
            }
            // Stream answers that came after their window had gone, as when the follower padded a
            // pause and counted that audio as answered, become passages at their own times.
            if self.recognizer.is_stream() {
                let (drafts, meta) = self.stream_drafts(track, 0, horizon / PER_MS, true)?;
                if !meta.is_empty() {
                    let voices = self.voices(track, 0, horizon / PER_MS)?;
                    let passages = self.passages(track, drafts, None, voices.as_deref());
                    return self.commit(track, cursor, cursor, "end", passages, &meta);
                }
            }
            return Ok(Advance::Complete);
        }
        if !reader.covered(cursor) {
            let target = match reader.next_audio(cursor) {
                Some(next) => next.min(horizon),
                None if horizon - cursor >= GAP_STEP => horizon,
                None => return Ok(Advance::Waiting),
            };
            return self.commit(track, cursor, target, "gap", Vec::new(), &[]);
        }
        if gate.is_some_and(|g| cursor >= g) {
            return Ok(Advance::Waiting);
        }
        // A window never runs into a gap (a crash, a lost device, a pause): once the gap is
        // settled, the audio before it ends as if the recording ended there.
        let span_end = reader.span_end(cursor, DRIFT_GAP).unwrap_or(horizon);
        let gap_ahead = span_end + DRIFT_GAP <= horizon;
        let limit = if gap_ahead { span_end } else { horizon };
        let timed = self.recognizer.is_timed();
        let left = if timed { cursor.saturating_sub(LEFT_CONTEXT as u64) } else { cursor };
        let read_end = (cursor + (CORE_LIMIT + RIGHT_CONTEXT) as u64).min(limit);
        // The window ends by the gate; the audio after it still gives recognition its context.
        let owned_end = gate.map_or(read_end, |g| g.min(read_end));
        let from = (cursor - left) as usize;
        let last = read_end == limit && owned_end == read_end && (stopped || gap_ahead);
        let cuts = self.speaker_cuts(track, cursor, owned_end)?;
        let window = PendingWindow { cursor, read_end, owned_end, last, cuts };
        if self.pending_windows.get(&track) == Some(&window) {
            return Ok(Advance::Waiting);
        }
        let data = reader.read(left, read_end)?;
        let Some(boundary) = next_boundary_with(&data[from..(owned_end - left) as usize], last, &window.cuts) else {
            self.pending_windows.insert(track, window);
            return Ok(Advance::Waiting);
        };
        let until = from + boundary.end;
        let end = cursor + boundary.end as u64;
        let (start_ms, end_ms) = (cursor / PER_MS, end / PER_MS);
        let (mut drafts, mut language, mut meta) = (Vec::new(), None, Vec::new());
        if self.recognizer.is_stream() {
            (drafts, meta) = self.stream_drafts(track, start_ms, end_ms, false)?;
        } else if worth_recognizing(&data[from..until]) {
            shared.set(PipelineState::Transcribing);
            let right = if timed { until + RIGHT_CONTEXT } else { until }.min(data.len());
            match self.recognizer.recognize(&data[..right], &self.opts.hints) {
                Ok(Heard::Timed(t)) => {
                    let seconds = |samples: u64| samples as f64 / RATE as f64;
                    let (offset, owned_from, owned_to) = (seconds(left), seconds(cursor), seconds(end));
                    let owned = owned_tokens(&t.tokens, &t.timestamps, &t.durations, offset, owned_from, owned_to);
                    drafts = if self.labels_by_turns(track) {
                        speaker_passages(&owned, &self.turns_around(Track::Call, start_ms, end_ms)?)
                    } else {
                        timed_passages(&owned)
                    };
                    within(&mut drafts, start_ms, end_ms);
                    language = t.language;
                }
                Ok(Heard::Text(text, lang)) => {
                    drafts.extend(draft(start_ms, end_ms, &text, Vec::new()));
                    if self.labels_by_turns(track) {
                        let turns = self.turns_around(Track::Call, start_ms, end_ms)?;
                        if let Some(first) = drafts.first_mut() {
                            first.speaker = window_speaker(&turns, start_ms, end_ms);
                        }
                    }
                    language = lang;
                }
                Err(e) => return Ok(self.recognition_failed(e, stopped, shared)),
            }
            self.failure = None;
        }
        // Read after recognition, right before the commit, so a split finished meanwhile counts.
        let voices = self.voices(track, start_ms, end_ms)?;
        let passages = self.passages(track, drafts, language, voices.as_deref());
        self.commit(track, cursor, end, boundary.reason.as_str(), passages, &meta)
    }

    /// Where one voice hands over to another in the window from `cursor`, in samples from it.
    fn speaker_cuts(&self, track: Track, cursor: u64, owned_end: u64) -> Result<Vec<usize>, Error> {
        let (start_ms, end_ms) = (cursor / PER_MS, owned_end / PER_MS);
        if self.labels_by_turns(track) {
            return Ok(turn_cuts(&self.turns_around(Track::Call, start_ms, end_ms)?, cursor));
        }
        if track != Track::Call || !matches!(self.run, Run::Mistral { diarize: true, lost: false, .. }) {
            return Ok(Vec::new());
        }
        let map = self.transcript.speaker_map()?;
        let turns: Vec<Turn> = self
            .transcript
            .segments(track, start_ms.saturating_sub(TURN_MARGIN_MS), end_ms + TURN_MARGIN_MS)?
            .into_iter()
            .filter_map(|s| {
                let speaker = map.get(&(s.epoch, s.label.clone()?))?.clone();
                Some(Turn { speaker, start: s.start, end: s.end })
            })
            .collect();
        Ok(turn_cuts(&turns, cursor))
    }

    /// A streamed window's passages and the `meta` keys its commit sets: the segments after the
    /// last one a window took, up to the first whose middle lies past the window, clamped to it,
    /// so one that came late joins this one. With `rest`, every segment left.
    fn stream_drafts(
        &self,
        track: Track,
        start_ms: u64,
        end_ms: u64,
        rest: bool,
    ) -> Result<(Vec<Draft>, MetaUpdates), Error> {
        // `epoch:n` of the last segment a window took.
        let (epoch, n) = self
            .transcript
            .meta_get(&taken_key(track))?
            .and_then(|v| {
                let (e, n) = v.split_once(':')?;
                Some((e.parse().ok()?, n.parse().ok()?))
            })
            .unwrap_or((0, 0));
        let mut taken: Vec<StoredSegment> = Vec::new();
        for s in self.transcript.segments_after(track, epoch, n)? {
            if !rest && (s.start + s.end) / 2 >= end_ms {
                break;
            }
            taken.push(s);
        }
        let Some(last) = taken.last() else {
            return Ok((Vec::new(), Vec::new()));
        };
        let meta = vec![(taken_key(track), format!("{}:{}", last.epoch, last.n))];
        let diarize = matches!(self.run, Run::Mistral { diarize: true, .. });
        let map = if track == Track::Call && diarize { self.transcript.speaker_map()? } else { HashMap::new() };
        let drafts = segment_passages(&taken, start_ms, end_ms, |s| map.get(&(s.epoch, s.label.clone()?)).cloned());
        Ok((drafts, meta))
    }

    /// The track's stored turns around `[start_ms, end_ms]` once a diarization after the meeting told its voices
    /// apart, so passages written afterwards are cut and voiced as that diarization's were: the microphone after a
    /// split ([`Worker::mic_voices`]), and a call this pipeline doesn't label by its own turns, such as one
    /// transcribed without labels. `None` otherwise.
    fn voices(&self, track: Track, start_ms: u64, end_ms: u64) -> Result<Option<Vec<Turn>>, Error> {
        if track == Track::Mic {
            return self.mic_voices(track, start_ms, end_ms);
        }
        if self.labels_by_turns(track) || self.transcript.diarized(Track::Call)?.is_none() {
            return Ok(None);
        }
        Ok(Some(self.turns_around(Track::Call, start_ms, end_ms)?))
    }

    /// A window's passages as stored; with `turns` ([`Worker::voices`]) each passage is cut where the voice changes,
    /// as the diarization cuts the passages it finds, and keeps the voice it gives the piece.
    fn passages(
        &self,
        track: Track,
        drafts: Vec<Draft>,
        language: Option<String>,
        turns: Option<&[Turn]>,
    ) -> Vec<StoredPassage> {
        let Some(turns) = turns else {
            return drafts.into_iter().map(|draft| self.passage(track, draft, language.clone())).collect();
        };
        // An error reads as taken: no cut there. The commit moves a start that is taken anyway.
        let taken = |start: u64| self.transcript.has_passage(&passage_id(track, start)).unwrap_or(true);
        drafts
            .into_iter()
            .flat_map(|draft| match track {
                Track::Mic => mic_pieces(turns, &draft, self.in_dictation(track, draft.start, draft.end), &taken),
                Track::Call => call_pieces(turns, &draft, &taken),
            })
            .map(|piece| {
                let speaker = piece.speaker.clone();
                let mut stored = self.passage(track, piece, language.clone());
                stored.passage.speaker = speaker;
                stored
            })
            .collect()
    }

    /// A window's passage as stored. A microphone passage has the voice a split gave it, else `mic`.
    fn passage(&self, track: Track, draft: Draft, language: Option<String>) -> StoredPassage {
        let dictation = self.in_dictation(track, draft.start, draft.end);
        let speaker = match track {
            Track::Mic => draft.speaker.clone().or_else(|| Some(speaker_of(Track::Mic).id)),
            Track::Call if self.call_is_one_speaker() => Some(speaker_of(Track::Call).id),
            Track::Call => draft.speaker.clone(),
        };
        let passage = Passage {
            // The store gives it the id that goes with its start.
            id: String::new(),
            track,
            speaker,
            start: draft.start,
            end: draft.end,
            dictation,
            text: draft.text,
            revision: 1,
            language,
        };
        StoredPassage { passage, tokens: draft.tokens }
    }

    fn commit(
        &mut self,
        track: Track,
        start: u64,
        end: u64,
        reason: &str,
        passages: Vec<StoredPassage>,
        meta: &[(String, String)],
    ) -> Result<Advance, Error> {
        // `None`: another pipeline moved the cursor first; the next look reads it again.
        if let Some(stored) = self.transcript.commit_window_with(track, start, end, reason, passages, meta)? {
            for p in stored {
                self.emit_passage(&p.passage)?;
            }
        }
        Ok(Advance::Moved)
    }

    fn recognition_failed(&mut self, e: ProviderError, stopped: bool, shared: &Shared) -> Advance {
        let failure = self.failure.get_or_insert(Failure { attempts: 0, after_stop: 0, until: Instant::now() });
        failure.attempts += 1;
        if stopped {
            failure.after_stop += 1;
        }
        failure.until = Instant::now() + backoff(&self.opts.timing, failure.attempts);
        let message = if e.message.trim().is_empty() { "The speech recognizer failed.".to_owned() } else { e.message };
        if stopped && failure.after_stop >= self.opts.timing.attempts_after_stop {
            return Advance::GiveUp(message);
        }
        shared.set(PipelineState::Retrying { error: message });
        Advance::Backoff
    }

    /// Sends and stores `done`, or `failed` with its reason ([`Worker::fail_at`]).
    fn end(&mut self, stop: &Stop, failed: Option<String>) -> Result<(), Error> {
        if let Some(reason) = failed {
            return self.fail_at(stop.t, stop.wall, reason);
        }
        let state = MeetingState::Done;
        let change = MeetingStateChange { state, at: stop.t, ended_at: Some(stop.wall), reason: None };
        self.emit(state_key(state, stop.t), events::MEETING_STATE, to_data(&change))?;
        // A pipeline that runs again over a finished meeting keeps the first time it was done,
        // which the retention clock counts from.
        if self.transcript.outcome()?.is_none_or(|o| o.state != state) {
            let (reason, done_at) = (Some(stop.reason.clone()), Some(now_ms()));
            self.transcript.set_outcome(&Outcome { state, at: stop.t, ended_at: stop.wall, reason, done_at })?;
        }
        Ok(())
    }

    /// Sends `failed` for this try at meeting time `at`, `wall` as its wall time, and saves it. From here on the
    /// worker only finishes this ([`Worker::step`]).
    fn fail_at(&mut self, at: u64, wall: u64, reason: String) -> Result<(), Error> {
        self.failing = Some(Failing { at, wall, reason: reason.clone() });
        let state = MeetingState::Failed;
        let change = MeetingStateChange { state, at, ended_at: Some(wall), reason: Some(reason.clone()) };
        let tries = stored_tries(&self.transcript)?;
        self.emit(retry_key(state, at, tries), events::MEETING_STATE, to_data(&change))?;
        self.transcript.set_outcome(&Outcome { state, at, ended_at: wall, reason: Some(reason), done_at: None })?;
        Ok(())
    }

    /// Takes up a meeting that `failed` before, once the Settings let it transcribe: Rukoo sees `processing` with the
    /// reason `retry`, and a try that fails again sends `failed` again. Until then the meeting stays `failed`, so a
    /// missing key doesn't hide why it failed.
    ///
    /// The try's number is saved with its outcome, and its `processing` goes out after them, so a step after a
    /// failed send, or a pipeline after a restart, goes on with the same try and sends what the log lacks of it.
    /// Both hold the meeting ([`RetryHold`]) before `begin`, and both need the audio the transcript still lacks:
    /// without it a failed meeting stays `failed`, and a try taken up again fails, also when the audio goes while it
    /// runs.
    fn retry_if_failed(&mut self) -> Result<Retry, Error> {
        let Some(outcome) = self.transcript.outcome()?.filter(was_failed) else { return Ok(Retry::Go) };
        if let Some(reason) = self.hold_failed()? {
            return Ok(Retry::Held(reason));
        }
        let missing = self.audio_missing()?;
        if outcome.state == MeetingState::Failed {
            self.publish_failure(&outcome)?;
            if missing {
                return Ok(Retry::NoAudio);
            }
            let tries = stored_tries(&self.transcript)? + 1;
            let retry = Outcome {
                state: MeetingState::Processing,
                reason: Some(RETRY_REASON.to_owned()),
                done_at: None,
                ..outcome.clone()
            };
            self.transcript.set_retry_outcome(&retry, tries)?;
        }
        let tries = stored_tries(&self.transcript)?;
        let change = MeetingStateChange {
            state: MeetingState::Processing,
            at: outcome.at,
            ended_at: Some(outcome.ended_at),
            reason: Some(RETRY_REASON.to_owned()),
        };
        self.emit(retry_key(MeetingState::Processing, outcome.at, tries), events::MEETING_STATE, to_data(&change))?;
        if missing {
            self.fail_at(outcome.at, outcome.ended_at, AUDIO_MISSING.to_owned())?;
            return Ok(Retry::NoAudio);
        }
        self.retrying = true;
        Ok(Retry::Go)
    }

    /// `Some(reason)` while this pipeline may not write to a meeting that failed before: until the Settings let it
    /// transcribe, so a missing key doesn't hide why it failed, and while something else writes its transcript, such
    /// as a diarization ([`RetryHold`]). Otherwise the pipeline holds the meeting from now on.
    fn hold_failed(&mut self) -> Result<Option<String>, Error> {
        if self.hold.is_some() || !self.transcript.outcome()?.is_some_and(|o| was_failed(&o)) {
            return Ok(None);
        }
        if let Err(reason) = (self.opts.transcription_allowed)() {
            return Ok(Some(reason));
        }
        self.hold = (self.opts.retry_hold)(&self.id);
        Ok(self.hold.is_none().then(|| RETRY_HELD.into()))
    }

    /// Sends the saved `failed` again when the log's latest state of the meeting is another, as for a meeting
    /// restored from the bucket into a log without its events: the timeline sent `processing` to it again. Rukoo's
    /// snapshot and `meeting.retry` read the log, and would see a meeting that processes while nothing transcribes
    /// it. The event's key, and the number of the next try, count the tries this log has, which a restored store
    /// may not.
    fn publish_failure(&mut self, outcome: &Outcome) -> Result<(), Error> {
        let (_, stored) = self.log.meeting_events(&self.id)?;
        let latest = stored.iter().rev().find(|e| e.event == events::MEETING_STATE);
        if latest.is_some_and(|e| e.data["state"] == MeetingState::Failed.as_str()) {
            return Ok(());
        }
        let tries = stored.iter().filter(|e| starts_try(e)).count() as u64;
        if stored_tries(&self.transcript)? != tries {
            self.transcript.set_retry_outcome(outcome, tries)?;
        }
        let state = MeetingState::Failed;
        let change = MeetingStateChange {
            state,
            at: outcome.at,
            ended_at: Some(outcome.ended_at),
            reason: outcome.reason.clone(),
        };
        self.emit(retry_key(state, outcome.at, tries), events::MEETING_STATE, to_data(&change))
    }

    /// Whether audio of `track` past `cursor` is gone: a closed segment the last reader couldn't read whole, whose
    /// length `read_track` therefore didn't keep, or whose file is missing or short now ([`audio_missing`]), as one
    /// removed after that reader was made.
    fn track_audio_gone(&self, track: Track, cursor: u64) -> bool {
        let segments = self.watcher.mapper().segments();
        let unread = segments.iter().any(|s| {
            s.track == track.as_str()
                && s.ended.is_some_and(|samples| {
                    samples > 0
                        && s.t * PER_MS + samples > cursor
                        && self.lengths.get(&(s.track.clone(), s.seq)) != Some(&samples)
                })
        });
        unread || audio_missing(self.dir.path(), segments, |t| if t == track.as_str() { cursor } else { u64::MAX })
    }

    /// Whether a recorded segment the transcript still needs is gone ([`audio_missing`]).
    fn audio_missing(&self) -> Result<bool, Error> {
        let cursors = (self.transcript.cursor(Track::Mic)?, self.transcript.cursor(Track::Call)?);
        Ok(audio_missing(self.dir.path(), self.watcher.mapper().segments(), |track| track_cursor(track, cursors)))
    }

    // The screen journal (RUK-108): frames and screen marks flow while the meeting records and
    // while transcription waits, and a meeting ends only once its screen part is settled.

    /// Sends what the screen journal says since the last look, after what earlier steps couldn't.
    fn poll_screen(&mut self) -> Result<(), Error> {
        self.flush_screen()?;
        let read = self.screen.poll()?;
        self.screen_pending.extend(read);
        self.flush_screen()
    }

    /// Sends the waiting screen events in order; one that fails stays first in line.
    fn flush_screen(&mut self) -> Result<(), Error> {
        while let Some(next) = self.screen_pending.front().cloned() {
            let key = derived_key(&next);
            match next {
                ScreenDerived::Frame(frame) => self.emit(key, events::FRAME, to_data(&frame))?,
                ScreenDerived::Mark(mark) => {
                    self.transcript.save_mark(&mark)?;
                    self.emit(key, events::MARK, to_data(&mark))?
                }
            }
            self.screen_pending.pop_front();
        }
        Ok(())
    }

    /// Whether the screen part of a stopped meeting is over ([`ScreenFollower::settle`]) and every
    /// screen event is in the log. The closing marks come once, so they wait in line too.
    fn screen_settled(&mut self, stop: &Stop) -> Result<bool, Error> {
        let Some(closing) = self.screen.settle(stop.t) else {
            return Ok(false);
        };
        self.screen_pending.extend(closing);
        self.flush_screen()?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;
    use serde_json::json;
    use voice_audio::SegmentWriter;
    use voice_core::{ErrorKind, Recognized};
    use voice_protocol::{ScreenMode, StartedBy};

    use super::*;
    use crate::library::{CreateMeeting, Library};
    use crate::test_support::TempDir;

    /// Each try of a failed meeting has its own `processing` and `failed`; other states don't.
    #[test]
    fn each_try_of_a_failed_meeting_has_its_own_state_keys() {
        let key = |data: Value, tries| event_key("meeting.state", &data, tries);
        let failed = json!({"state":"failed","at":4000,"reason":"x"});
        assert_eq!(key(failed.clone(), 2).as_deref(), Some("state:failed:4000:retry:2"));
        assert_eq!(key(failed, 0).as_deref(), Some("state:failed:4000"));
        let processing = json!({"state":"processing","at":4000,"reason":"retry"});
        assert_eq!(key(processing, 1).as_deref(), Some("state:processing:4000:retry:1"));
        assert_eq!(key(json!({"state":"done","at":4000}), 2).as_deref(), Some("state:done:4000"));
    }

    /// Fails while `offline` says so, and hears words otherwise.
    struct Flaky {
        offline: AtomicBool,
    }

    impl SpeechToText for Flaky {
        fn transcribe(&self, _pcm: &[i16], _hints: &Hints) -> Result<Recognized, ProviderError> {
            if self.offline.load(Ordering::SeqCst) {
                return Err(ProviderError::new(ErrorKind::Network, "Network error. Check your connection."));
            }
            Ok(Recognized { text: "words".into(), language: None })
        }
    }

    /// Renames a table of transcript.db, as a failing disk would take it away: every write to it fails.
    fn rename(meeting: &Path, from: &str, to: &str) {
        let conn = Connection::open(meeting.join("transcript.db")).unwrap();
        conn.execute_batch(&format!("ALTER TABLE {from} RENAME TO {to}")).unwrap();
    }

    fn states(log: &EventLog, meeting: &str) -> Vec<String> {
        let (_, stored) = log.meeting_events(meeting).unwrap();
        stored.iter().filter(|e| e.event == events::MEETING_STATE).map(|e| e.data["state"].to_string()).collect()
    }

    /// A try whose `failed` reached the log ends with it, also when saving it fails.
    #[test]
    fn a_try_whose_failed_went_out_never_transcribes_again() {
        let tmp = TempDir::new("pipeline-failing");
        let (lib, log) = (Library::open(tmp.path()).unwrap(), EventLog::open(tmp.path()).unwrap());
        let dir = lib
            .create(&CreateMeeting {
                title: "Failing".into(),
                tracks: vec![Track::Mic],
                sources: Default::default(),
                screen: ScreenMode::Off,
                started_by: StartedBy::Voice,
                context: None,
            })
            .unwrap();
        let (id, meeting) = (dir.id().to_string(), dir.path().to_path_buf());
        // Two seconds of sound on the microphone, then the stop.
        let file = "audio/mic/000001.wav";
        std::fs::create_dir_all(meeting.join("audio/mic")).unwrap();
        let mut writer = SegmentWriter::create(&meeting.join(file)).unwrap();
        writer
            .append(&(0..32_000).map(|i| if (i / 27) % 2 == 0 { 4000 } else { -4000 }).collect::<Vec<i16>>())
            .unwrap();
        let samples = writer.close().unwrap();
        let lines = [
            json!({"kind":"session","t":0,"wall":1_793_000_000_000u64,"session":1,"pid":1,"resumed":false,"version":1}),
            json!({"kind":"segment","t":0,"track":"mic","seq":1,"file":file}),
            json!({"kind":"segment_end","t":samples / 16,"track":"mic","seq":1,"samples":samples}),
            json!({"kind":"stop","t":2000,"wall":1_793_000_002_000u64,"reason":"user"}),
        ];
        std::fs::write(meeting.join("timeline.jsonl"), lines.map(|l| format!("{l}\n")).concat()).unwrap();

        let stt = Arc::new(Flaky { offline: AtomicBool::new(true) });
        let allowed = Arc::new(AtomicBool::new(false));
        let opts = PipelineOptions {
            // The first failed recognition after the stop gives up, at once.
            timing: Timing { retry_first: Duration::ZERO, attempts_after_stop: 1, ..Timing::default() },
            transcription_allowed: {
                let allowed = allowed.clone();
                Arc::new(move || if allowed.load(Ordering::SeqCst) { Ok(()) } else { Err("waiting".into()) })
            },
            ..PipelineOptions::new(stt.clone())
        };
        let Ok(Some(mut worker)) = Worker::open(dir, log.clone(), &opts) else { panic!("the worker opens") };
        let shared = Shared::default();
        // The first step sends what the timeline says and waits for consent.
        assert!(matches!(worker.step(&shared), Ok(Step::Idle)));
        assert_eq!(states(&log, &id), [r#""recording""#, r#""processing""#]);

        // The recognizer fails and the try gives up: the log takes its `failed`, and noting that in transcript.db
        // fails, so the failure isn't saved either.
        rename(&meeting, "emitted", "emitted_away");
        allowed.store(true, Ordering::SeqCst);
        assert!(worker.step(&shared).is_err());
        rename(&meeting, "emitted_away", "emitted");
        assert_eq!(states(&log, &id).len(), 3);
        assert_eq!(worker.transcript.outcome().unwrap().unwrap().state, MeetingState::Processing);

        // The recognizer works again, but the try is over: the worker saves its failure and transcribes nothing, so
        // no `done` follows the `failed`.
        stt.offline.store(false, Ordering::SeqCst);
        assert!(matches!(worker.step(&shared), Ok(Step::Finished)));
        assert_eq!(shared.state(), PipelineState::Failed { reason: "Network error. Check your connection.".into() });
        assert_eq!(states(&log, &id), [r#""recording""#, r#""processing""#, r#""failed""#]);
        assert_eq!(worker.transcript.outcome().unwrap().unwrap().state, MeetingState::Failed);
        assert!(worker.transcript.passages().unwrap().is_empty());
    }
}
