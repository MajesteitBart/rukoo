//! The speaker follower: one thread per meeting labelled by Nemotron on this computer. It feeds the
//! recorded call to a diarizer stream in pieces of at most 1 s and stores the binarized turns, in
//! meeting time, with the settled position before which every turn is final; the pipeline cuts
//! call windows only up to it. A failed stream is replaced by a new epoch that first hears a reel
//! of the known voices (`matching.rs`), so ids stay put. Three failures in ten minutes, or a
//! runtime that can't run here, stop labelling; recording and transcription go on.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use voice_core::speakers::{
    DiarError, DiarErrorKind, DiarStream, Diarizer, Probs, StreamGeometry, CHUNK_FRAMES, MODEL_FRAME_SAMPLES,
    RIGHT_CONTEXT_FRAMES,
};
use voice_protocol::{MeetingState, Track};

use crate::library::MeetingDir;
use crate::pipeline::{dictating, has_open_segment, read_track, track_horizon, DRIFT_GAP};
use crate::reader::PER_MS;
use crate::speakers::binarizer::{BinarizerParams, LiveBinarizer, TurnEvent};
use crate::speakers::clock::StreamClock;
use crate::speakers::matching::{build_reel, match_labels};
use crate::speakers::turns::Turn;
use crate::speakers::{LabelState, LabelStatus, StreamError};
use crate::transcript::{LabelBatch, MapRow, Transcript, TurnRow, SETTLED_KEY};
use crate::watcher::TimelineWatcher;

/// Zeros pushed once at a settled gap so the stream commits and settles the audio before it: a
/// chunk, the frame of right context, and the binarizer's 0.525 s settle lag as 7 frames of 80 ms.
/// At 124 frames per chunk this takes 10.56 s, within the 20 s stall guard.
const PAD: u64 = (CHUNK_FRAMES as u64 + RIGHT_CONTEXT_FRAMES as u64 + 7) * MODEL_FRAME_SAMPLES;
/// pyannoteAI's live stream stays at most this far ahead of real time, so its 5 s buffer never fills.
pub(crate) const CLOUD_HEADROOM: Duration = Duration::from_secs(2);
/// A development copy logs worker calls slower than this, a failed one with the calls before it,
/// and a summary once a minute.
const SLOW_CALL: Duration = Duration::from_secs(1);
const CALLS_BEFORE_A_FAILURE: usize = 20;
const CALL_SUMMARY: Duration = Duration::from_secs(60);

/// The followers' timings, so tests can shrink them.
#[derive(Clone, Debug, PartialEq)]
pub struct FollowerTiming {
    pub push_max: u64,
    pub push_min: u64,
    pub poll: Duration,
    pub pad: u64,
    pub stall: Duration,
    pub backoff: Vec<Duration>,
    pub max_failures: u32,
    pub failure_window: Duration,
    pub dictation_yield_ms: u64,
    pub stream_chunk: u64,
    pub stream_speed: f64,
    pub stream_drain: Duration,
    pub stream_retry_first: Duration,
    pub stream_retry_max: Duration,
    pub cloud_speed: f64,
    pub cloud_headroom: Duration,
    pub cloud_idle: Duration,
    pub cloud_drain: Duration,
    /// Logs how long the worker's calls take, in a development copy.
    pub log_calls: bool,
}

impl Default for FollowerTiming {
    fn default() -> FollowerTiming {
        FollowerTiming {
            // Pushes of 0.1 s to 1 s, less only where the audio ends.
            push_max: 16_000,
            push_min: 1_600,
            poll: Duration::from_millis(100),
            pad: PAD,
            // The pipeline stops waiting for labels when the settled position stalls this long.
            stall: Duration::from_secs(20),
            backoff: vec![Duration::from_secs(1), Duration::from_secs(2), Duration::from_secs(4)],
            max_failures: 3,
            failure_window: Duration::from_secs(600),
            // Labels wait while the user dictates, up to two minutes, as recognition does.
            dictation_yield_ms: 120_000,
            // Mistral: 100 ms pieces at most twice real time, 30 s for its last answers, and
            // reconnects after 2 s doubling up to 60 s.
            stream_chunk: 1_600,
            stream_speed: 2.0,
            stream_drain: Duration::from_secs(30),
            stream_retry_first: Duration::from_secs(2),
            stream_retry_max: Duration::from_secs(60),
            // pyannoteAI: real time; a session without audio for 1 s ends, below its 5 s idle
            // limit and unpaid, and gets 10 s for its last events.
            cloud_speed: 1.0,
            cloud_headroom: CLOUD_HEADROOM,
            cloud_idle: Duration::from_secs(1),
            cloud_drain: Duration::from_secs(10),
            log_calls: false,
        }
    }
}

impl FollowerTiming {
    /// Counts a failure at `now`: the wait before the next try, or `None` at `max_failures`.
    pub(crate) fn retry_after(&self, failures: &mut Vec<Instant>, now: Instant) -> Option<Duration> {
        failures.push(now);
        failures.retain(|t| now.duration_since(*t) < self.failure_window);
        if failures.len() as u32 >= self.max_failures {
            return None;
        }
        Some(self.backoff.get(failures.len() - 1).or(self.backoff.last()).copied().unwrap_or_default())
    }
}

/// How long the worker's calls took: those since `since` with their audio, and the last ones.
struct CallLog {
    since: Instant,
    took: Vec<Duration>,
    samples: u64,
    recent: VecDeque<Duration>,
}

impl CallLog {
    fn note(&mut self, dir: &MeetingDir, call: &str, samples: usize, started: Instant, failed: Option<&DiarError>) {
        let now = Instant::now();
        let took = now - started;
        let say = |line: String| eprintln!("voice-meetings: {}: {line}", dir.id());
        let ms = took.as_millis();
        if let Some(error) = failed {
            let before: Vec<String> = self.recent.iter().map(|d| d.as_millis().to_string()).collect();
            let (kind, count, list) = (error.kind, before.len(), before.join(", "));
            say(format!(
                "speaker worker {call} of {samples} samples failed after {ms} ms ({kind:?}); the {count} calls before it took {list} ms"
            ));
        } else if took >= SLOW_CALL {
            say(format!("speaker worker {call} of {samples} samples took {ms} ms"));
        }
        self.took.push(took);
        self.samples += samples as u64;
        self.recent.push_back(took);
        if self.recent.len() > CALLS_BEFORE_A_FAILURE {
            self.recent.pop_front();
        }
        let span = now.duration_since(self.since);
        if span >= CALL_SUMMARY {
            self.took.sort();
            let busy: Duration = self.took.iter().sum();
            let (secs, calls, audio) = (span.as_secs(), self.took.len(), self.samples as f64 / 16_000.0);
            let (busy, median, slowest) =
                (busy.as_secs_f64(), self.took[calls / 2].as_millis(), self.took[calls - 1].as_millis());
            say(format!(
                "speaker worker in the last {secs} s: {calls} calls, {audio:.1} s of audio in {busy:.1} s, median {median} ms, slowest {slowest} ms"
            ));
            self.since = now;
            self.took.clear();
            self.samples = 0;
        }
    }
}

/// What a follower thread tells the pipeline and Settings.
pub(crate) struct FollowerShared {
    inner: Mutex<SharedInner>,
    stop: AtomicBool,
    /// Held while the follower writes to `transcript.db`, and by a stop, so once
    /// [`FollowerShared::request_stop`] returns the follower writes nothing more.
    writing: Mutex<()>,
}

/// The status, when the settled position or the state last changed, and the last failure.
struct SharedInner {
    status: LabelStatus,
    progress: Instant,
    error: Option<String>,
}

/// A copy of a follower's status at one moment.
#[derive(Clone, Debug)]
pub(crate) struct Snapshot {
    pub state: LabelState,
    pub settled_ms: Option<u64>,
    pub progress: Instant,
    pub error: Option<String>,
}

impl FollowerShared {
    pub(crate) fn new(mode: &str) -> Arc<FollowerShared> {
        let (state, mode) = (LabelState::Starting, mode.to_owned());
        let status =
            LabelStatus { mode, state, reason: None, epoch: 0, speakers: 0, settled_ms: None, worker_pid: None };
        Arc::new(FollowerShared {
            inner: Mutex::new(SharedInner { status, progress: Instant::now(), error: None }),
            stop: AtomicBool::new(false),
            writing: Mutex::new(()),
        })
    }

    fn lock(&self) -> MutexGuard<'_, SharedInner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn status(&self) -> LabelStatus {
        self.lock().status.clone()
    }

    pub(crate) fn snapshot(&self) -> Snapshot {
        let inner = self.lock();
        let (state, settled_ms) = (inner.status.state, inner.status.settled_ms);
        Snapshot { state, settled_ms, progress: inner.progress, error: inner.error.clone() }
    }

    pub(crate) fn set_state(&self, state: LabelState) {
        let mut inner = self.lock();
        if inner.status.state != state {
            inner.status.state = state;
            inner.progress = Instant::now();
        }
    }

    pub(crate) fn fail(&self, reason: &str, error: String) {
        let mut inner = self.lock();
        inner.status.state = LabelState::Failed;
        inner.status.reason = Some(reason.to_owned());
        inner.status.worker_pid = None;
        inner.error = Some(error);
        inner.progress = Instant::now();
    }

    pub(crate) fn note_error(&self, error: String) {
        self.lock().error = Some(error);
    }

    pub(crate) fn set_settled(&self, settled_ms: u64) {
        let mut inner = self.lock();
        if inner.status.settled_ms != Some(settled_ms) {
            inner.status.settled_ms = Some(settled_ms);
            inner.progress = Instant::now();
        }
    }

    /// Counts as progress without a change: the follower waits on purpose.
    pub(crate) fn touch(&self) {
        self.lock().progress = Instant::now();
    }

    pub(crate) fn update(&self, f: impl FnOnce(&mut LabelStatus)) {
        f(&mut self.lock().status);
    }

    pub(crate) fn stopping(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    /// Waits for a write under way, so after this returns the follower never writes again, even
    /// when a worker call keeps its thread busy for a while.
    pub(crate) fn request_stop(&self) {
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        self.stop.store(true, Ordering::SeqCst);
    }

    /// Leave to write to `transcript.db` until the guard drops; `None` once asked to stop. Never
    /// taken twice on one thread.
    pub(crate) fn writing(&self) -> Option<MutexGuard<'_, ()>> {
        let guard = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        (!self.stopping()).then_some(guard)
    }

    /// Sleeps for `wait`, waking early when asked to stop. False when stopping.
    pub(crate) fn sleep(&self, wait: Duration) -> bool {
        let until = Instant::now() + wait;
        while !self.stopping() {
            let now = Instant::now();
            if now >= until {
                return true;
            }
            thread::sleep((until - now).min(Duration::from_millis(10)));
        }
        false
    }
}

/// Opens `transcript.db` for a follower, trying again while it fails. `None` once the follower is
/// asked to stop or the meeting is gone.
pub(crate) fn open(dir: &MeetingDir, shared: &FollowerShared, timing: &FollowerTiming) -> Option<Transcript> {
    loop {
        if shared.stopping() || !dir.path().is_dir() {
            return None;
        }
        match Transcript::open(dir.path()) {
            Ok(t) => return Some(t),
            Err(e) => {
                shared.note_error(format!("the transcript store failed: {e}"));
                shared.sleep(timing.poll * 10);
            }
        }
    }
}

/// A running follower. Dropping it asks the thread to stop without waiting.
pub(crate) struct FollowerHandle {
    shared: Arc<FollowerShared>,
    thread: Option<JoinHandle<()>>,
}

impl FollowerHandle {
    pub(crate) fn spawn(
        name: String,
        shared: Arc<FollowerShared>,
        body: impl FnOnce(Arc<FollowerShared>) + Send + 'static,
    ) -> FollowerHandle {
        let inner = shared.clone();
        let thread = match thread::Builder::new().name(name).spawn(move || body(inner)) {
            Ok(thread) => Some(thread),
            Err(e) => {
                shared.fail("runtimeFailed", format!("Voice couldn't start speaker labels: {e}"));
                None
            }
        };
        FollowerHandle { shared, thread }
    }

    pub(crate) fn shared(&self) -> &Arc<FollowerShared> {
        &self.shared
    }

    /// Stops the thread and waits up to 2 s for it; a diarizer call that hangs is left to its own
    /// timeout, and the stream it holds ends its worker when the thread ends.
    pub(crate) fn stop(mut self) {
        self.shared.request_stop();
        if let Some(thread) = self.thread.take() {
            let until = Instant::now() + Duration::from_secs(2);
            while !thread.is_finished() && Instant::now() < until {
                thread::sleep(Duration::from_millis(5));
            }
            if thread.is_finished() {
                let _ = thread.join();
            }
        }
    }
}

impl Drop for FollowerHandle {
    fn drop(&mut self) {
        self.shared.request_stop();
    }
}

/// Starts followers.
pub(crate) struct Follower;

impl Follower {
    /// Labels the call of `dir` until the recording stopped and every call sample was heard.
    /// `shared` comes from [`FollowerShared::new`], so the pipeline holds it before the thread runs.
    pub(crate) fn start(
        dir: MeetingDir,
        diarizer: Arc<dyn Diarizer>,
        timing: FollowerTiming,
        shared: Arc<FollowerShared>,
    ) -> FollowerHandle {
        FollowerHandle::spawn(format!("speakers-{}", dir.id()), shared, move |shared| {
            run(dir, diarizer, timing, shared)
        })
    }
}

type Fail = StreamError<DiarError>;

/// How an epoch ended without a failure: every call sample of the stopped meeting was heard, or
/// the follower was asked to stop or the meeting is gone.
enum End {
    Finished,
    Stopped,
}

struct Ctx {
    dir: MeetingDir,
    diarizer: Arc<dyn Diarizer>,
    timing: FollowerTiming,
    shared: Arc<FollowerShared>,
    transcript: Transcript,
    watcher: TimelineWatcher,
    lengths: HashMap<(String, u64), u64>,
    /// In a development copy only.
    calls: Option<CallLog>,
}

fn run(dir: MeetingDir, diarizer: Arc<dyn Diarizer>, timing: FollowerTiming, shared: Arc<FollowerShared>) {
    let Some(transcript) = open(&dir, &shared, &timing) else {
        return;
    };
    if let Ok(Some(settled)) = transcript.meta_u64(SETTLED_KEY) {
        shared.set_settled(settled);
    }
    let calls = timing.log_calls.then(|| CallLog {
        since: Instant::now(),
        took: Vec::new(),
        samples: 0,
        recent: VecDeque::new(),
    });
    let watcher = TimelineWatcher::new(dir.path());
    let mut ctx = Ctx { dir, diarizer, timing, shared, transcript, watcher, lengths: HashMap::new(), calls };
    let mut failures: Vec<Instant> = Vec::new();
    let mut reason = None;
    loop {
        if ctx.shared.stopping() || !ctx.dir.path().is_dir() {
            return;
        }
        match ctx.epoch(&mut reason) {
            Ok(End::Finished) => {
                ctx.shared.update(|s| s.worker_pid = None);
                ctx.shared.set_state(LabelState::Finished);
                return;
            }
            Ok(End::Stopped) => return,
            // A follower replaced while a worker call ran leaves the store to the new one:
            // closing turns now would cut the new follower's open turns.
            Err(_) if ctx.shared.stopping() => return,
            // The runtime can't run here; another stream wouldn't either.
            Err(Fail::Provider(e))
                if matches!(e.kind, DiarErrorKind::Cpu | DiarErrorKind::Runtime | DiarErrorKind::Model) =>
            {
                eprintln!("voice-meetings: {}: speaker labels can't run: {}", ctx.dir.id(), e.message);
                ctx.shared.fail("runtimeFailed", e.message);
                return;
            }
            Err(fail) => {
                let message = match fail {
                    Fail::Provider(e) => e.message,
                    Fail::Store(m) => m,
                };
                eprintln!("voice-meetings: {}: speaker labels stopped: {message}", ctx.dir.id());
                // The next stream hears everything after the settled position again.
                {
                    let Some(_writing) = ctx.shared.writing() else {
                        return;
                    };
                    if let Ok(settled) = ctx.transcript.meta_u64(SETTLED_KEY) {
                        let _ = ctx.transcript.close_open_turns(settled.unwrap_or(0));
                    }
                }
                let Some(wait) = ctx.timing.retry_after(&mut failures, Instant::now()) else {
                    ctx.shared.fail("runtimeFailed", message);
                    return;
                };
                ctx.shared.note_error(message);
                ctx.shared.update(|s| s.worker_pid = None);
                ctx.shared.set_state(LabelState::Restarting);
                if !ctx.shared.sleep(wait) {
                    return;
                }
                reason = Some("crash");
            }
        }
    }
}

impl Ctx {
    fn record(&mut self, batch: LabelBatch, labeller: &Labeller) -> Result<(), Fail> {
        // A worker call can outlast the stop of a replaced follower; what it returns then
        // belongs to no follower, and the loop ends at its next look.
        let Some(_writing) = self.shared.writing() else {
            return Ok(());
        };
        if !batch.is_empty() {
            self.transcript.record_labels(&batch)?;
        }
        if let Some(settled) = batch.settled {
            self.shared.set_settled(settled);
        }
        let speakers = labeller.known.len() as u32;
        self.shared.update(|s| s.speakers = speakers);
        Ok(())
    }

    /// Stores the settled position up to meeting sample `fed`, as far as the stream settled it.
    fn settle(&mut self, labeller: &mut Labeller, fed: u64) -> Result<(), Fail> {
        let mut batch = LabelBatch::default();
        labeller.settle_through(fed / PER_MS, &mut batch);
        self.record(batch, labeller)
    }

    fn push(&mut self, stream: &mut dyn DiarStream, labeller: &mut Labeller, pcm: &[i16]) -> Result<(), Fail> {
        let probs = self.timed("push", pcm.len(), || stream.push(pcm))?;
        let batch = labeller.take(probs)?;
        self.record(batch, labeller)?;
        if labeller.matched {
            self.shared.set_state(LabelState::Listening);
        }
        Ok(())
    }

    /// A worker call, and in a development copy a note of how long it took.
    fn timed<T>(
        &mut self,
        call: &str,
        samples: usize,
        f: impl FnOnce() -> Result<T, DiarError>,
    ) -> Result<T, DiarError> {
        let started = Instant::now();
        let result = f();
        if let Some(log) = &mut self.calls {
            log.note(&self.dir, call, samples, started, result.as_ref().err());
        }
        result
    }

    /// Pushes the padding at a gap: zeros that belong to no meeting time.
    fn flush_gap(
        &mut self,
        stream: &mut dyn DiarStream,
        labeller: &mut Labeller,
        quiet: &mut SilenceGate,
        fed: u64,
    ) -> Result<(), Fail> {
        pad_with(labeller, quiet.padding as u64, self.timing.push_max, |labeller, zeros| {
            self.push(stream, labeller, zeros)
        })?;
        self.settle(labeller, fed)?;
        *quiet = SilenceGate::default();
        Ok(())
    }

    /// One stream, from opening it to the end of the recording or a failure.
    fn epoch(&mut self, reason: &mut Option<&'static str>) -> Result<End, Fail> {
        self.shared.set_state(if reason.is_none() { LabelState::Starting } else { LabelState::Restarting });
        let mut stream = self.diarizer.open()?;
        let (geometry, pid) = (stream.geometry(), stream.worker_pid());
        // Opening loads the model and can outlast the stop of a replaced follower.
        if self.shared.stopping() || !self.dir.path().is_dir() {
            return Ok(End::Stopped);
        }
        self.watcher.poll()?;
        let reader = read_track(self.dir.path(), Track::Call, self.watcher.mapper(), &mut self.lengths);
        let (settled_ms, stored, reel, number) = {
            let Some(_writing) = self.shared.writing() else {
                return Ok(End::Stopped);
            };
            let epoch_reason = match reason {
                Some(r) => *r,
                None if self.transcript.next_epoch()? == 1 => "start",
                None => "restart",
            };
            // The stream before this one, in this or an earlier run, ends at the settled position.
            let settled_ms = self.transcript.meta_u64(SETTLED_KEY)?.unwrap_or(0);
            self.transcript.close_open_turns(settled_ms)?;
            let stored = self.transcript.turns(Track::Call, 0, u64::MAX)?;
            let reel = build_reel(&stored, settled_ms, &reader);
            let number = self.transcript.open_epoch(Track::Call, "nemotron", settled_ms, epoch_reason)?;
            (settled_ms, stored, reel, number)
        };
        *reason = Some("crash");
        let next = self.transcript.highest_speaker_number()? + 1;
        let mut labeller = Labeller::new(number, settled_ms, next, stored, &reel, geometry);
        self.shared.update(|s| {
            s.epoch = number;
            s.worker_pid = pid;
            s.speakers = labeller.known.len() as u32;
        });
        self.shared.set_settled(settled_ms);
        self.shared.set_state(if labeller.matched { LabelState::Listening } else { LabelState::Matching });
        let push_max = self.timing.push_max.max(1);
        for (a, b) in reel {
            for at in (a..b).step_by(push_max as usize) {
                if self.shared.stopping() {
                    return Ok(End::Stopped);
                }
                let len = (b - at).min(push_max);
                let pcm = reader.read(at, at + len)?;
                labeller.clock.append(at, len);
                self.push(stream.as_mut(), &mut labeller, &pcm)?;
                // The settled position can't move while the reel plays: each push that returns is
                // progress, so a slow re-feed doesn't release the gate; a call that hangs still does.
                self.shared.touch();
            }
        }
        let mut fed = settled_ms * PER_MS;
        let mut quiet = SilenceGate::default();
        if labeller.clock.last_is_real() {
            quiet.heard(self.timing.pad); // The matching reel must also settle.
        }
        loop {
            if self.shared.stopping() || !self.dir.path().is_dir() {
                return Ok(End::Stopped);
            }
            self.watcher.poll()?;
            let reader = read_track(self.dir.path(), Track::Call, self.watcher.mapper(), &mut self.lengths);
            let mapper = self.watcher.mapper();
            let stopped = mapper.stop().is_some();
            if !stopped && dictating(mapper, self.timing.dictation_yield_ms) {
                // Dictation comes first; the recorded audio waits on disk meanwhile.
                self.shared.touch();
                self.shared.sleep(Duration::from_millis(50));
                continue;
            }
            let paused = mapper.state() == Some(MeetingState::Paused);
            let open = has_open_segment(mapper, Track::Call);
            let horizon = track_horizon(mapper, Track::Call, &reader, stopped);
            if reader.covered(fed) {
                let span_end = reader.span_end(fed, 0).unwrap_or(fed);
                let len = (span_end - fed).min(push_max);
                let span_closed = stopped || !open || reader.next_audio(span_end).is_some();
                if len < self.timing.push_min && !(span_closed && fed + len == span_end) {
                    self.shared.sleep(self.timing.poll);
                    continue;
                }
                let pcm = reader.read(fed, fed + len)?;
                let (real, padding) = quiet.parts(&pcm, self.timing.pad);
                if real > 0 {
                    labeller.clock.append(fed, real as u64);
                    self.push(stream.as_mut(), &mut labeller, &pcm[..real])?;
                }
                if padding > 0 {
                    labeller.clock.pad(padding as u64);
                    self.push(stream.as_mut(), &mut labeller, &vec![0; padding])?;
                }
                fed += len;
                if quiet.settled() {
                    self.settle(&mut labeller, fed)?;
                }
                continue;
            }
            // `fed` is at a gap or at the end of what was recorded so far.
            match reader.next_audio(fed) {
                Some(next) => {
                    if next - fed >= DRIFT_GAP && !quiet.settled() {
                        self.flush_gap(stream.as_mut(), &mut labeller, &mut quiet, fed)?;
                    }
                    fed = next;
                }
                None if stopped && fed >= reader.end() => {
                    self.shared.set_state(LabelState::CatchingUp);
                    let probs = self.timed("finish", 0, || stream.finish())?;
                    let mut batch = labeller.take(probs)?;
                    labeller.close(&mut batch);
                    labeller.settle_through(fed / PER_MS, &mut batch);
                    // With the last turns, so a later pipeline knows the labels are done.
                    batch.finished = true;
                    self.record(batch, &labeller)?;
                    return Ok(End::Finished);
                }
                None if ((paused && !open) || fed + DRIFT_GAP <= horizon) && !quiet.settled() => {
                    self.flush_gap(stream.as_mut(), &mut labeller, &mut quiet, fed)?;
                }
                None => {
                    // Everything recorded was pushed and padded: the labels wait for audio, not
                    // the worker, however long a pause lasts. A stall is a call that never returns.
                    self.shared.touch();
                    self.shared.sleep(self.timing.poll);
                }
            }
        }
    }
}

/// Feeds a second of real trailing audio, then lets natural silence supply the runtime's flush
/// padding, so short pauses never add an extra chunk of inference. Padding has no meeting time.
#[derive(Default)]
struct SilenceGate {
    hangover: usize,
    padding: usize,
}

impl SilenceGate {
    fn heard(&mut self, pad: u64) {
        self.hangover = 16_000;
        self.padding = pad as usize;
    }

    fn settled(&self) -> bool {
        self.hangover == 0 && self.padding == 0
    }

    fn parts(&mut self, pcm: &[i16], pad: u64) -> (usize, usize) {
        // Check 10 ms at a time so a brief onset isn't averaged over a whole push.
        if pcm.chunks(160).any(|frame| crate::segmentation::rms_db(frame) > crate::segmentation::SILENT_DB) {
            self.heard(pad);
            return (pcm.len(), 0);
        }
        let real = pcm.len().min(self.hangover);
        self.hangover -= real;
        let padding = (pcm.len() - real).min(self.padding);
        self.padding -= padding;
        (real, padding)
    }
}

/// Pushes `pad` zeros of no meeting time in pieces of at most `push_max` through `push`, so the
/// stream commits the audio before a gap or the end (see [`PAD`]). The microphone split pads alike.
pub(crate) fn pad_with<E>(
    labeller: &mut Labeller,
    pad: u64,
    push_max: u64,
    mut push: impl FnMut(&mut Labeller, &[i16]) -> Result<(), E>,
) -> Result<(), E> {
    let mut left = pad;
    while left > 0 {
        let len = left.min(push_max.max(1));
        labeller.clock.pad(len);
        push(labeller, &vec![0i16; len as usize])?;
        left -= len;
    }
    Ok(())
}

/// A turn the stream started and didn't end: its stream sample, and the stored row's speaker and
/// meeting ms start, `None` while it started inside the reel.
struct OpenTurn {
    start: u64,
    row: Option<(String, u64)>,
}

/// Turns one stream's probabilities into stored turns with stable ids: `call-N` for the follower,
/// another prefix for the microphone split, which gives its voices their ids once it heard all.
pub(crate) struct Labeller {
    epoch: u64,
    /// Meeting ms where this stream's stored turns start: the settled position it began at.
    feed_from: u64,
    /// Stream samples of the reel; turns inside it aren't stored, only matched.
    reel_end: u64,
    /// Whether the stream's labels have their ids, true at once without a reel; until then the
    /// events wait in `pending` and each label's reel speech gathers in `reel_turns`.
    matched: bool,
    pub(crate) clock: StreamClock,
    binarizer: LiveBinarizer,
    speakers: usize,
    frames: u64,
    stored: Vec<Turn>,
    pending: Vec<TurnEvent>,
    reel_turns: HashMap<usize, Vec<(u64, u64)>>,
    reel_open: HashMap<usize, u64>,
    map: HashMap<usize, String>,
    next: u64,
    prefix: &'static str,
    open: HashMap<usize, OpenTurn>,
    settled_ms: u64,
    /// The ids the meeting has, for the status.
    known: HashSet<String>,
}

fn stream_samples(seconds: f64) -> u64 {
    (seconds.max(0.0) * 16_000.0).round() as u64
}

impl Labeller {
    fn new(
        epoch: u64,
        feed_from: u64,
        next: u64,
        stored: Vec<Turn>,
        reel: &[(u64, u64)],
        geometry: StreamGeometry,
    ) -> Labeller {
        let reel_end: u64 = reel.iter().map(|(a, b)| b - a).sum();
        Labeller {
            epoch,
            feed_from,
            reel_end,
            matched: reel_end == 0,
            clock: StreamClock::new(),
            binarizer: LiveBinarizer::new(geometry.speakers, geometry.seconds_per_frame, BinarizerParams::default()),
            speakers: geometry.speakers,
            frames: 0,
            known: stored.iter().map(|t| t.speaker.clone()).collect(),
            stored,
            pending: Vec::new(),
            reel_turns: HashMap::new(),
            reel_open: HashMap::new(),
            map: HashMap::new(),
            next,
            prefix: "call-",
            open: HashMap::new(),
            settled_ms: feed_from,
        }
    }

    /// A labeller for a stream that hears a whole track from its start, without a reel, whose
    /// voices are `<prefix>1`, `<prefix>2` and so on in the order their turns were confirmed.
    pub(crate) fn fresh(prefix: &'static str, geometry: StreamGeometry) -> Labeller {
        Labeller { prefix, ..Labeller::new(0, 0, 1, Vec::new(), &[], geometry) }
    }

    /// Feeds newly committed frames and returns what to store.
    pub(crate) fn take(&mut self, probs: Probs) -> Result<LabelBatch, DiarError> {
        let mut batch = LabelBatch::default();
        if probs.frames == 0 {
            self.settle(&mut batch);
            return Ok(batch);
        }
        if probs.speakers != self.speakers || probs.values.len() != probs.frames * probs.speakers {
            let message = "The speaker label worker sent probabilities of the wrong shape.";
            return Err(DiarError::new(DiarErrorKind::Failed, message));
        }
        if probs.first_frame > self.frames {
            return Err(DiarError::new(
                DiarErrorKind::Behind,
                "Speaker labels fell behind the runtime's retained frames.",
            ));
        }
        // Frames taken already are skipped: the runtime never revises a committed frame.
        let skip = ((self.frames - probs.first_frame) as usize).min(probs.frames);
        self.frames += (probs.frames - skip) as u64;
        for event in self.binarizer.feed(&probs.values[skip * self.speakers..]) {
            self.event(event, &mut batch);
        }
        self.settle(&mut batch);
        Ok(batch)
    }

    fn settle_through(&mut self, ms: u64, batch: &mut LabelBatch) {
        if ms > self.settled_ms {
            self.settled_ms = ms;
            batch.settled = Some(ms);
        }
    }

    /// The stream finished: closes every turn, matches if the reel never settled, and settles
    /// everything that was pushed.
    pub(crate) fn close(&mut self, batch: &mut LabelBatch) {
        for event in self.binarizer.close() {
            self.event(event, batch);
        }
        if !self.matched {
            self.do_match(batch);
        }
        if let Some(end) = self.clock.at(self.clock.sent(), true) {
            self.settle_through(end.div_ceil(PER_MS), batch);
        }
    }

    /// The stream position of a turn event. The runtime's last frames at `finish` reach up to a
    /// frame past the audio pushed; such an event belongs at the end of what was sent.
    fn position(&self, event: &TurnEvent) -> u64 {
        stream_samples(event.seconds).min(self.clock.sent())
    }

    fn event(&mut self, event: TurnEvent, batch: &mut LabelBatch) {
        if self.matched {
            self.apply(event, batch);
            return;
        }
        let at = self.position(&event);
        if event.starting {
            if at < self.reel_end {
                self.reel_open.insert(event.speaker, at);
            }
        } else if let Some(start) = self.reel_open.remove(&event.speaker) {
            self.reel_turns.entry(event.speaker).or_default().push((start, at.min(self.reel_end)));
        }
        self.pending.push(event);
    }

    fn settle(&mut self, batch: &mut LabelBatch) {
        let settled = stream_samples(self.binarizer.settled_seconds()).min(self.clock.sent());
        if !self.matched && settled >= self.reel_end {
            self.do_match(batch);
        }
        if !self.matched {
            return;
        }
        if let Some(meeting) = self.clock.at(settled, true) {
            self.settle_through(meeting / PER_MS, batch);
        }
    }

    /// Gives the reel's labels the stored ids they overlap, then stores the held events.
    fn do_match(&mut self, batch: &mut LabelBatch) {
        let mut reel: HashMap<usize, Vec<(u64, u64)>> = HashMap::new();
        let reel_end = self.reel_end;
        let ranges = self
            .reel_turns
            .iter()
            .flat_map(|(&label, list)| list.iter().map(move |&r| (label, r)))
            .chain(self.reel_open.iter().map(|(&label, &start)| (label, (start, reel_end))));
        for (label, (a, b)) in ranges {
            reel.entry(label).or_default().extend(self.clock.split(a, b));
        }
        let mut matched: Vec<(usize, String)> = match_labels(&reel, &self.stored).into_iter().collect();
        matched.sort();
        for (label, id) in matched {
            batch.map.push(MapRow {
                epoch: self.epoch,
                label: label.to_string(),
                speaker: id.clone(),
                how: "matched".into(),
            });
            self.map.insert(label, id);
        }
        self.matched = true;
        for event in std::mem::take(&mut self.pending) {
            self.apply(event, batch);
        }
        // Turns that began in the reel and go on are stored from where the live audio starts.
        let mut started: Vec<usize> = self.open.iter().filter(|(_, o)| o.row.is_none()).map(|(&l, _)| l).collect();
        started.sort();
        for label in started {
            let id = self.id_for(label, batch);
            batch.turns.push(TurnRow { speaker: id.clone(), start: self.feed_from, end: None, epoch: self.epoch });
            if let Some(open) = self.open.get_mut(&label) {
                open.row = Some((id, self.feed_from));
            }
        }
    }

    fn id_for(&mut self, label: usize, batch: &mut LabelBatch) -> String {
        if let Some(id) = self.map.get(&label) {
            return id.clone();
        }
        let id = format!("{}{}", self.prefix, self.next);
        self.next += 1;
        batch.map.push(MapRow { epoch: self.epoch, label: label.to_string(), speaker: id.clone(), how: "new".into() });
        self.map.insert(label, id.clone());
        self.known.insert(id.clone());
        id
    }

    fn meeting_ms(&self, at: u64, ending: bool) -> u64 {
        let meeting =
            self.clock.at(at, ending).or_else(|| self.clock.at(at, !ending)).unwrap_or(self.feed_from * PER_MS);
        if ending {
            meeting.div_ceil(PER_MS)
        } else {
            meeting / PER_MS
        }
    }

    fn apply(&mut self, event: TurnEvent, batch: &mut LabelBatch) {
        let label = event.speaker;
        let at = self.position(&event);
        if event.starting {
            if at < self.reel_end {
                self.open.insert(label, OpenTurn { start: at, row: None });
                return;
            }
            let start = self.meeting_ms(at, false).max(self.feed_from);
            let id = self.id_for(label, batch);
            batch.turns.push(TurnRow { speaker: id.clone(), start, end: None, epoch: self.epoch });
            self.open.insert(label, OpenTurn { start: at, row: Some((id, start)) });
            return;
        }
        let Some(open) = self.open.remove(&label) else {
            return;
        };
        let end = self.meeting_ms(at, true);
        let (id, start) = match open.row {
            Some(row) => row,
            None if at > self.reel_end && open.start < self.reel_end => (self.id_for(label, batch), self.feed_from),
            // Wholly inside the reel: only for matching.
            None => return,
        };
        batch.turns.push(TurnRow { speaker: id, start, end: Some(end.max(start)), epoch: self.epoch });
    }
}
