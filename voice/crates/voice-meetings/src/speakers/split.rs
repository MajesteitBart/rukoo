//! Diarizes a stopped microphone or call track with a local Nemotron stream or a pyannoteAI batch
//! WAV, both mapped back to meeting time. On the microphone the bleed gate first mutes the call's
//! speech plus BLEED_MARGIN_MS on either side. The microphone voice heard most while dictating, or
//! most overall, keeps `mic`; the others are numbered in first-turn order. Passages are cut where
//! the voice changes (dictated ones stay whole) and everything is committed in one transaction,
//! then the event log is reconciled, and again on restart before `done`.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use voice_bridge::{EventLog, LogError};
use voice_core::speakers::pyannote::BatchDiarizer;
use voice_core::speakers::{DiarError, DiarErrorKind, DiarStream, Diarizer};
use voice_core::ProviderError;
use voice_protocol::{SplitStage, Track};

use crate::library::MeetingDir;
use crate::pipeline::{speaker_of, DRIFT_GAP};
use crate::reader::{TrackReader, PER_MS};
use crate::segmentation::{draft, frame_energy, quiet_frame, seconds_to_ms, words, Draft, Token, FRAME};
use crate::speakers::follower::{pad_with, FollowerTiming, Labeller};
use crate::speakers::matching::normalize;
use crate::speakers::turns::{longest_speaker, passage_speaker, word_speakers, Turn};
use crate::speakers::{batch, reconcile};
use crate::transcript::{
    LabelBatch, SplitWrite, StoredPassage, TrackDiarized, TrackWrite, Transcript, DIARIZE_REASON, LABELLED_KEY,
    SETTLED_KEY, SPLIT_REASON,
};
use crate::watcher::{Stretch, TimelineWatcher};

/// How far the bleed gate reaches past each stretch of call speech, in ms: turns and passages
/// start and end a little off the sound, and the room's echo trails it.
pub(crate) const BLEED_MARGIN_MS: u64 = 200;
/// Turns this far around a passage still decide its words and cuts.
const NEAR_MS: u64 = 5_000;

/// Why a diarization didn't finish. `Cloud`'s message names no key or upload address.
#[derive(Debug)]
pub enum SplitError {
    /// Asked to stop, or the meeting went.
    Stopped,
    /// The timeline has no `stop` yet.
    Recording,
    /// The track's audio isn't on this computer, or the meeting never recorded any.
    NoAudio,
    Worker(DiarError),
    Cloud(ProviderError),
    /// The meeting folder, `transcript.db` or the event log failed.
    Store(String),
}

impl fmt::Display for SplitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SplitError::Stopped => f.write_str("The split was stopped."),
            SplitError::Recording => f.write_str("The meeting is still recording."),
            SplitError::NoAudio => f.write_str("The track's audio of this meeting is no longer on this computer."),
            SplitError::Worker(e) => write!(f, "The speaker worker failed: {}", e.message),
            SplitError::Cloud(e) => write!(f, "The diarization failed: {}", e.message),
            SplitError::Store(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for SplitError {}

impl From<DiarError> for SplitError {
    fn from(e: DiarError) -> SplitError {
        SplitError::Worker(e)
    }
}

macro_rules! store_error {
    ($($from:ty => $what:literal),*) => {$(
        impl From<$from> for SplitError {
            fn from(e: $from) -> SplitError {
                SplitError::Store(format!(concat!($what, ": {}"), e))
            }
        }
    )*};
}

store_error!(
    rusqlite::Error => "The transcript store failed",
    io::Error => "The meeting folder can't be read",
    LogError => "The event log failed"
);

/// Who diarizes a stopped meeting's track: Nemotron on this computer, or pyannoteAI's jobs.
#[derive(Clone)]
pub enum PostDiarizer {
    Local(Arc<dyn Diarizer>),
    Cloud(Arc<dyn BatchDiarizer>),
}

impl PostDiarizer {
    /// `nemotron` or `pyannote`, as `speakers.diarize`'s `done` names it.
    pub fn engine_name(&self) -> &'static str {
        self.backend().engine()
    }

    /// pyannoteAI's model, such as `precision-3`; Nemotron has none to name.
    pub fn model_name(&self) -> Option<String> {
        self.backend().model()
    }

    fn backend(&self) -> Backend<'_> {
        match self {
            PostDiarizer::Local(d) => Backend::Local(d.as_ref()),
            PostDiarizer::Cloud(d) => Backend::Cloud(d.as_ref()),
        }
    }
}

/// A diarizer, borrowed for one run.
#[derive(Clone, Copy)]
enum Backend<'a> {
    Local(&'a dyn Diarizer),
    Cloud(&'a dyn BatchDiarizer),
}

impl Backend<'_> {
    fn engine(self) -> &'static str {
        match self {
            Backend::Local(_) => "nemotron",
            Backend::Cloud(_) => crate::speakers::pyannote_follower::ENGINE,
        }
    }

    fn model(self) -> Option<String> {
        match self {
            Backend::Local(_) => None,
            Backend::Cloud(d) => Some(d.model()),
        }
    }
}

/// A track's stored diarization, as `speakers.diarize` answers it: its voices (at least 1), the
/// engine and model, and the generation (1 for the first run); `None` for a split stored before
/// Voice named engines or counted generations.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackDiarization {
    pub voices: u64,
    pub engine: Option<String>,
    pub model: Option<String>,
    pub generation: Option<u64>,
}

impl From<TrackDiarized> for TrackDiarization {
    fn from(stored: TrackDiarized) -> TrackDiarization {
        // 0 is a split from before generations: the protocol's generation is 1 or more.
        let generation = (stored.generation >= 1).then_some(stored.generation);
        TrackDiarization { voices: stored.voices, engine: stored.engine, model: stored.model, generation }
    }
}

/// The voice of a whole microphone passage: the one with a clear majority of its time, else
/// `mic`, which also keeps a dictated passage.
pub(crate) fn mic_voice(turns: &[Turn], start_ms: u64, end_ms: u64, dictation: bool) -> String {
    let user = || speaker_of(Track::Mic).id;
    if dictation {
        return user();
    }
    passage_speaker(turns, start_ms, end_ms).unwrap_or_else(user)
}

/// A piece of a passage while [`cut_by_voice`] builds it.
struct Piece {
    start: u64,
    end: u64,
    tokens: Vec<Token>,
    voice: String,
}

fn whole_as(whole: &Draft, voice: String) -> Vec<Draft> {
    vec![Draft { speaker: Some(voice), ..whole.clone() }]
}

/// A microphone passage cut where the voice changes, each piece with its voice; the split and the
/// pipeline cut alike. Each word takes the voice of a labelled call's rules ([`word_speakers`]),
/// else `mic`. A dictated passage, or one whose word timings don't spell its text, takes
/// [`mic_voice`] whole.
pub(crate) fn mic_pieces(turns: &[Turn], whole: &Draft, dictation: bool, taken: &dyn Fn(u64) -> bool) -> Vec<Draft> {
    let user = speaker_of(Track::Mic).id;
    if dictation {
        return whole_as(whole, user);
    }
    let majority = |start: u64, end: u64| mic_voice(turns, start, end, false);
    if !spells(&whole.tokens, &whole.text) {
        return whole_as(whole, majority(whole.start, whole.end));
    }
    let voices = word_speakers(&whole.tokens, turns).into_iter().map(|s| s.unwrap_or_else(|| user.clone())).collect();
    cut_by_voice(whole, voices, taken, &majority)
}

/// A call passage cut as [`mic_pieces`] cuts one. A word without a clear speaker belongs to the
/// voice before it, or at the start to the one after it. Without usable word timings or any clear
/// speaker it takes the majority voice, else the longest, else `call-1`. Its own speaker plays no
/// part: a diarization numbers the call's voices anew.
pub(crate) fn call_pieces(turns: &[Turn], whole: &Draft, taken: &dyn Fn(u64) -> bool) -> Vec<Draft> {
    let majority = |start: u64, end: u64| {
        passage_speaker(turns, start, end)
            .or_else(|| longest_speaker(turns, start, end))
            .unwrap_or_else(|| speaker_of(Track::Call).id)
    };
    if !spells(&whole.tokens, &whole.text) {
        return whole_as(whole, majority(whole.start, whole.end));
    }
    let speakers = word_speakers(&whole.tokens, turns);
    let Some(mut last) = speakers.iter().flatten().next().cloned() else {
        return whole_as(whole, majority(whole.start, whole.end));
    };
    let voices = speakers
        .into_iter()
        .map(|speaker| {
            last = speaker.unwrap_or_else(|| last.clone());
            last.clone()
        })
        .collect();
    cut_by_voice(whole, voices, taken, &majority)
}

/// Cuts `whole` into runs of words of one voice, one voice per word in `voices`. The first piece
/// starts where the passage starts and the last ends where it ends; the times between come from the
/// words. A piece that would start where `taken` says a passage starts already, or not after the
/// piece before it, stays part of that piece, which then takes the `majority` voice of its time.
fn cut_by_voice(
    whole: &Draft,
    voices: Vec<String>,
    taken: &dyn Fn(u64) -> bool,
    majority: &dyn Fn(u64, u64) -> String,
) -> Vec<Draft> {
    let list = words(&whole.tokens);
    // Runs of words of one voice: (voice, first word, past the last word).
    let mut runs: Vec<(String, usize, usize)> = Vec::new();
    for (i, voice) in voices.into_iter().enumerate() {
        match runs.last_mut() {
            Some(run) if run.0 == voice => run.2 = i + 1,
            _ => runs.push((voice, i, i + 1)),
        }
    }
    let inside = |ms: u64| ms.clamp(whole.start, whole.end.max(whole.start));
    let mut pieces: Vec<Piece> = Vec::new();
    for (voice, from, to) in runs {
        let (first, last) = (list[from], list[to - 1]);
        let at = inside(seconds_to_ms(first[0].start));
        let until = inside(seconds_to_ms(last[last.len() - 1].end));
        let tokens: Vec<Token> = list[from..to].iter().flat_map(|w| w.to_vec()).collect();
        let Some(before) = pieces.last_mut() else {
            pieces.push(Piece { start: whole.start, end: until, tokens, voice });
            continue;
        };
        let start = at.max(before.end);
        if before.voice != voice && start > before.start && !taken(start) {
            pieces.push(Piece { start, end: until.max(start), tokens, voice });
            continue;
        }
        before.end = before.end.max(until);
        before.tokens.extend(tokens);
        if before.voice != voice {
            before.voice = majority(before.start, before.end);
        }
    }
    if pieces.len() < 2 {
        let voice = pieces.pop().map_or_else(|| majority(whole.start, whole.end), |p| p.voice);
        return whole_as(whole, voice);
    }
    if let Some(last) = pieces.last_mut() {
        last.end = whole.end.max(last.start);
    }
    let cut: Option<Vec<Draft>> = pieces
        .into_iter()
        .map(|p| {
            let text: String = p.tokens.iter().map(|t| t.text.as_str()).collect();
            Some(Draft { speaker: Some(p.voice), ..draft(p.start, p.end, &text, p.tokens)? })
        })
        .collect();
    // A piece of nothing but spaces: no cut rather than an empty passage.
    cut.unwrap_or_else(|| whole_as(whole, majority(whole.start, whole.end)))
}

/// Whether `tokens` spell `text`, as a passage's do when the recognizer timed its words.
fn spells(tokens: &[Token], text: &str) -> bool {
    let joined: String = tokens.iter().map(|t| t.text.as_str()).collect();
    !tokens.is_empty() && joined.split_whitespace().collect::<Vec<_>>().join(" ") == text
}

fn whole_of(stored: &StoredPassage) -> Draft {
    let p = &stored.passage;
    Draft {
        start: p.start,
        end: p.end,
        text: p.text.clone(),
        tokens: stored.tokens.clone(),
        speaker: p.speaker.clone(),
    }
}

/// The open `transcript.db` of a meeting that is still there.
fn transcript(dir: &MeetingDir) -> Result<Transcript, SplitError> {
    if !dir.path().is_dir() {
        return Err(SplitError::Stopped);
    }
    Ok(Transcript::open(dir.path())?)
}

/// The voices a split left on the meeting's microphone, `mic` included, once it was split.
pub fn split_voices(dir: &MeetingDir) -> Result<Option<u64>, SplitError> {
    Ok(transcript(dir)?.split_voices()?)
}

/// Stored result of the last diarization of `track` (split counts for mic), or None.
pub fn diarized_track(dir: &MeetingDir, track: Track) -> Result<Option<TrackDiarization>, SplitError> {
    Ok(transcript(dir)?.diarized(track)?.map(TrackDiarization::from))
}

/// The end of the microphone audio on this computer in meeting ms; 0 when there is none.
pub fn microphone_end(dir: &MeetingDir) -> Result<u64, SplitError> {
    track_end(dir, Track::Mic)
}

/// End of the track's audio on this computer in meeting ms; 0 when there is none, as after
/// retention removed it.
pub fn track_end(dir: &MeetingDir, track: Track) -> Result<u64, SplitError> {
    let mut watcher = TimelineWatcher::new(dir.path());
    watcher.poll()?;
    let reader = TrackReader::new(dir.path(), track.as_str(), watcher.mapper().segments());
    Ok(reader.end().div_ceil(PER_MS))
}

/// `speakers.split`: [`diarize_track`] of the microphone with Nemotron, without `force`. Returns the
/// voices left on the track; `progress` hears the meeting ms heard so far and the track's end.
pub fn split_microphone(
    dir: &MeetingDir,
    log: &EventLog,
    diarizer: &dyn Diarizer,
    timing: &FollowerTiming,
    stop: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<u64, SplitError> {
    let run =
        Run { dir, log, track: Track::Mic, backend: Backend::Local(diarizer), force: false, reason: SPLIT_REASON };
    // Nemotron always measures how far it got; it has no stage.
    Ok(run.go(timing, stop, &|at, end, _| progress(at, end))?.voices)
}

/// [`split_microphone`] with the diarizer Settings chose; the epoch it stores is a split's.
pub fn split_microphone_with(
    dir: &MeetingDir,
    log: &EventLog,
    diarizer: &PostDiarizer,
    timing: &FollowerTiming,
    stop: &AtomicBool,
    progress: &dyn Fn(u64, u64, Option<SplitStage>),
) -> Result<TrackDiarization, SplitError> {
    let run = Run { dir, log, track: Track::Mic, backend: diarizer.backend(), force: false, reason: SPLIT_REASON };
    run.go(timing, stop, progress)
}

/// Runs the diarizer over the stopped meeting's track and stores and sends the result; without
/// `force` a track diarized before only gets its owed events. `progress(at_ms, end_ms, stage)`:
/// Nemotron reports how far it heard, without a stage; pyannoteAI reports `(0, 0)` with its stage.
/// `stop` ends the run at its next step without writing anything.
#[allow(clippy::too_many_arguments)]
pub fn diarize_track(
    dir: &MeetingDir,
    log: &EventLog,
    track: Track,
    diarizer: &PostDiarizer,
    force: bool,
    timing: &FollowerTiming,
    stop: &AtomicBool,
    progress: &dyn Fn(u64, u64, Option<SplitStage>),
) -> Result<TrackDiarization, SplitError> {
    let run = Run { dir, log, track, backend: diarizer.backend(), force, reason: DIARIZE_REASON };
    run.go(timing, stop, progress)
}

/// One diarization of one track; `reason` is the epoch's, `split` or `diarize`.
struct Run<'a> {
    dir: &'a MeetingDir,
    log: &'a EventLog,
    track: Track,
    backend: Backend<'a>,
    force: bool,
    reason: &'static str,
}

impl Run<'_> {
    fn go(
        &self,
        timing: &FollowerTiming,
        stop: &AtomicBool,
        progress: &dyn Fn(u64, u64, Option<SplitStage>),
    ) -> Result<TrackDiarization, SplitError> {
        let (dir, track) = (self.dir, self.track);
        if !self.force && diarized_track(dir, track)?.is_some() {
            return send_track_diarization(dir, self.log, track);
        }
        let mut watcher = TimelineWatcher::new(dir.path());
        watcher.poll()?;
        let mapper = watcher.mapper();
        if mapper.stop().is_none() {
            return Err(SplitError::Recording);
        }
        let reader = TrackReader::new(dir.path(), track.as_str(), mapper.segments());
        if reader.end() == 0 {
            return Err(SplitError::NoAudio);
        }
        let stretches = mapper.stretches();
        let mut transcript = Transcript::open(dir.path())?;
        // Only the microphone hears the call through the speakers.
        let gate = match track {
            Track::Mic => {
                let call = TrackReader::new(dir.path(), Track::Call.as_str(), mapper.segments());
                call_speech(&transcript, &call)?
            }
            Track::Call => Vec::new(),
        };
        let heard = match self.backend {
            Backend::Local(d) => listen(dir, &reader, &gate, d, timing, stop, &|at, end| progress(at, end, None))?,
            Backend::Cloud(d) => batch::diarize(dir, track, &reader, &gate, d, stop, &|s| progress(0, 0, Some(s)))?,
        };
        if heard.gated > 0 {
            let (gated, end) = (heard.gated / PER_MS, reader.end().div_ceil(PER_MS));
            eprintln!("voice-meetings: {}: the bleed gate silenced {gated} ms of the microphone's {end} ms", dir.id());
        }
        let ids = match track {
            Track::Mic => assign(&heard, &stretches),
            Track::Call => assign_call(&heard),
        };
        if stop.load(Ordering::SeqCst) || !dir.path().is_dir() {
            return Err(SplitError::Stopped);
        }
        let (engine, model, reason) = (self.backend.engine().to_owned(), self.backend.model(), self.reason.to_owned());
        let write = TrackWrite { map: ids.map, turns: ids.turns, engine, model, reason, force: self.force };
        transcript.record_track_diarization(track, &write, |stored, taken| {
            let p = &stored.passage;
            // Turns within NEAR_MS of the passage decide its words and cuts.
            let turns: Vec<Turn> = write
                .turns
                .iter()
                .filter(|t| t.start < p.end + NEAR_MS && t.end + NEAR_MS > p.start)
                .cloned()
                .collect();
            match track {
                Track::Mic => mic_pieces(&turns, &whole_of(stored), p.dictation, taken),
                Track::Call => call_pieces(&turns, &whole_of(stored), taken),
            }
        })?;
        drop(transcript);
        send_track_diarization(dir, self.log, track)
    }
}

/// Sends what a stored microphone split owes Rukoo and returns the voices on the track; see
/// [`send_track_diarization`].
pub fn send_split(dir: &MeetingDir, log: &EventLog) -> Result<u64, SplitError> {
    Ok(send_track_diarization(dir, log, Track::Mic)?.voices)
}

/// Reconciles the log with transcript.db for `track` (speaker, passage, speaker.removed), after
/// the diarization and whenever a diarized meeting is asked about. Returns the stored result.
pub fn send_track_diarization(dir: &MeetingDir, log: &EventLog, track: Track) -> Result<TrackDiarization, SplitError> {
    match reconcile::send_owed(dir, log, track, false)? {
        Some((diarized, _)) => Ok(diarized.into()),
        None => Err(SplitError::Stopped),
    }
}

/// At Voice's start, before the bridge serves: sends what a microphone split stored by an earlier
/// run still owes Rukoo. Returns how many events went out. No diarizer runs.
pub fn catch_up_split(dir: &MeetingDir, log: &EventLog) -> Result<usize, SplitError> {
    reconcile::catch_up(dir, log, &[Track::Mic])
}

/// [`catch_up_split`] for the microphone and the call alike.
pub fn catch_up_diarization(dir: &MeetingDir, log: &EventLog) -> Result<usize, SplitError> {
    reconcile::catch_up(dir, log, &[Track::Mic, Track::Call])
}

/// Where the call has speech, in meeting ms: the stretches the bleed gate silences at the
/// microphone, `BLEED_MARGIN_MS` wider on both sides, merged and by start. The call's turns count
/// where final: everywhere once Nemotron heard the whole call, else up to the settled position.
/// Past that its passages count: whole with word timings, else only where the call's recorded
/// audio sounds inside them, as does the call past what was transcribed, and a call without turns
/// or passages throughout.
fn call_speech(transcript: &Transcript, call: &TrackReader) -> Result<Vec<(u64, u64)>, SplitError> {
    let turns = transcript.turns(Track::Call, 0, u64::MAX)?;
    let passages: Vec<(u64, u64, bool)> = transcript
        .passages()?
        .into_iter()
        .filter(|p| p.passage.track == Track::Call)
        .map(|p| (p.passage.start, p.passage.end, !p.tokens.is_empty()))
        .collect();
    let silent = turns.is_empty() && passages.is_empty();
    let labelled = !silent && transcript.meta_get(LABELLED_KEY)?.as_deref() == Some("1");
    let until = if labelled {
        u64::MAX
    } else if turns.is_empty() {
        0
    } else {
        transcript.meta_u64(SETTLED_KEY)?.unwrap_or(0)
    };
    // In meeting samples, as the call's audio.
    let transcribed = if silent { 0 } else { transcript.cursor(Track::Call)? };
    // The audio is read only when the gate goes by it somewhere.
    let by_sound = until < call.end().div_ceil(PER_MS)
        && (transcribed < call.end() || passages.iter().any(|&(_, stop, timed)| !timed && stop > until));
    let sound = if by_sound { call_sound(call)? } else { Vec::new() };
    let past = |start: u64, end: u64| (start.max(until), end);
    let untimed: Vec<(u64, u64)> = passages
        .iter()
        .filter(|p| !p.2)
        .map(|p| past(p.0, p.1))
        .chain([past(transcribed / PER_MS, u64::MAX)])
        .collect();
    let heard = sound.iter().flat_map(|&(a, b)| untimed.iter().map(move |&(start, end)| (a.max(start), b.min(end))));
    let spans = turns
        .iter()
        .map(|t| (t.start, t.end))
        .chain(passages.iter().filter(|p| p.2).map(|p| past(p.0, p.1)))
        .chain(heard)
        .filter(|&(start, end)| end > start)
        .map(|(start, end)| (start.saturating_sub(BLEED_MARGIN_MS), end.saturating_add(BLEED_MARGIN_MS)));
    Ok(normalize(spans.collect()))
}

/// Where the call's recorded audio sounds, in meeting ms, by start: the 50 ms frames the rule
/// that cuts recognition windows doesn't call quiet ([`quiet_frame`]).
fn call_sound(call: &TrackReader) -> io::Result<Vec<(u64, u64)>> {
    // A minute at a time, a whole number of frames.
    const CHUNK: u64 = 60_000 * PER_MS;
    let mut energy = Vec::new();
    for at in (0..call.end()).step_by(CHUNK as usize) {
        energy.extend(frame_energy(&call.read(at, (at + CHUNK).min(call.end()))?));
    }
    let frame_ms = FRAME as u64 / PER_MS;
    let mut scratch = Vec::new();
    let frames = (0..energy.len()).filter(|&i| !quiet_frame(&energy, i, &mut scratch));
    Ok(normalize(frames.map(|i| (i as u64 * frame_ms, (i as u64 + 1) * frame_ms)).collect()))
}

/// Silences the samples of `pcm`, which starts at meeting sample `at`, inside the gate's
/// stretches (meeting ms, by start, apart). Returns how many samples it silenced.
pub(crate) fn mute(pcm: &mut [i16], at: u64, gate: &[(u64, u64)]) -> u64 {
    let end = at + pcm.len() as u64;
    let first = gate.partition_point(|&(_, stop)| stop.saturating_mul(PER_MS) <= at);
    let mut muted = 0;
    for &(start, stop) in &gate[first..] {
        let from = start.saturating_mul(PER_MS).max(at);
        if from >= end {
            break;
        }
        let to = stop.saturating_mul(PER_MS).min(end);
        pcm[(from - at) as usize..(to - at) as usize].fill(0);
        muted += to - from;
    }
    muted
}

/// What the diarizer heard: each turn under the labeller's id (pyannoteAI's own labels, which
/// need no map), the stream's label for each id, and the samples the bleed gate silenced.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Heard {
    pub turns: Vec<Turn>,
    pub labels: HashMap<String, String>,
    pub gated: u64,
}

impl Heard {
    /// Takes in one step of the labeller. An open turn waits for the row that ends it.
    fn take(&mut self, batch: LabelBatch, open: &mut HashSet<(String, u64)>) {
        for row in batch.map {
            self.labels.insert(row.speaker, row.label);
        }
        for row in batch.turns {
            let key = (row.speaker.clone(), row.start);
            match row.end {
                None => {
                    open.insert(key);
                }
                Some(end) => {
                    open.remove(&key);
                    self.turns.push(Turn { speaker: row.speaker, start: row.start, end });
                }
            }
        }
    }
}

/// Feeds the whole recorded track to one diarizer stream as fast as it takes it, silent inside the
/// bleed gate's stretches. A GPU stream that fails is retried once, which the diarizer opens on CPU.
fn listen(
    dir: &MeetingDir,
    reader: &TrackReader,
    gate: &[(u64, u64)],
    diarizer: &dyn Diarizer,
    timing: &FollowerTiming,
    stop: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<Heard, SplitError> {
    let mut retried = false;
    loop {
        let mut stream = diarizer.open()?;
        let using_gpu = stream.using_gpu();
        match listen_stream(dir, reader, gate, stream.as_mut(), timing, stop, progress) {
            Err(SplitError::Worker(err))
                if !retried
                    && using_gpu
                    && !stop.load(Ordering::SeqCst)
                    && dir.path().is_dir()
                    && matches!(
                        err.kind,
                        DiarErrorKind::Crashed
                            | DiarErrorKind::Timeout
                            | DiarErrorKind::Runtime
                            | DiarErrorKind::Failed
                    ) =>
            {
                retried = true;
                eprintln!("voice-meetings: {}: GPU diarization failed ({}), retrying on CPU", dir.id(), err.message);
            }
            result => return result,
        }
    }
}

/// One pass of [`listen`] over one stream.
fn listen_stream(
    dir: &MeetingDir,
    reader: &TrackReader,
    gate: &[(u64, u64)],
    stream: &mut dyn DiarStream,
    timing: &FollowerTiming,
    stop: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<Heard, SplitError> {
    let stopped = || stop.load(Ordering::SeqCst) || !dir.path().is_dir();
    let end_ms = reader.end().div_ceil(PER_MS);
    let mut labeller = Labeller::fresh("voice-", stream.geometry());
    let mut heard = Heard::default();
    let mut open = HashSet::new();
    let push_max = timing.push_max.max(1);
    let mut push = |stream: &mut dyn DiarStream, labeller: &mut Labeller, pcm: &[i16]| -> Result<(), SplitError> {
        if stopped() {
            return Err(SplitError::Stopped);
        }
        let probs = stream.push(pcm)?;
        heard.take(labeller.take(probs)?, &mut open);
        Ok(())
    };
    progress(0, end_ms);
    let (mut fed, mut gated) = (0, 0);
    loop {
        if reader.covered(fed) {
            let span_end = reader.span_end(fed, 0).unwrap_or(fed);
            let len = (span_end - fed).min(push_max);
            let mut pcm = reader.read(fed, fed + len)?;
            gated += mute(&mut pcm, fed, gate);
            labeller.clock.append(fed, len);
            push(stream, &mut labeller, &pcm)?;
            fed += len;
            progress(fed / PER_MS, end_ms);
            continue;
        }
        let Some(next) = reader.next_audio(fed) else {
            break;
        };
        // A gap, as the follower pads one, so the stream commits the audio before it.
        if next - fed >= DRIFT_GAP && labeller.clock.last_is_real() {
            pad_with(&mut labeller, timing.pad, push_max, |labeller, zeros| push(stream, labeller, zeros))?;
        }
        fed = next;
    }
    // The end of the track, padded as the follower pads the end of what was recorded.
    if labeller.clock.last_is_real() {
        pad_with(&mut labeller, timing.pad, push_max, |labeller, zeros| push(stream, labeller, zeros))?;
    }
    if stopped() {
        return Err(SplitError::Stopped);
    }
    let probs = stream.finish()?;
    let mut batch = labeller.take(probs)?;
    labeller.close(&mut batch);
    heard.take(batch, &mut open);
    heard.gated = gated;
    // The labeller closes every turn; one it somehow didn't ends with the track.
    for (speaker, start) in open {
        heard.turns.push(Turn { speaker, start, end: end_ms.max(start) });
    }
    heard.turns.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.speaker.cmp(&b.speaker)));
    progress(end_ms, end_ms);
    Ok(heard)
}

/// One voice the stream heard, under the labeller's id: its first turn, and how long it spoke in
/// all and while the user dictated.
struct Voice {
    id: String,
    first: u64,
    total: u64,
    dictating: u64,
}

/// The voices the diarizer heard, in the order of their first turn.
fn voices_of(heard: &Heard, stretches: &[Stretch]) -> Vec<Voice> {
    let mut voices: Vec<Voice> = Vec::new();
    for turn in &heard.turns {
        let length = turn.end.saturating_sub(turn.start);
        let dictating: u64 = stretches
            .iter()
            .map(|s| s.end.unwrap_or(u64::MAX).min(turn.end).saturating_sub(s.start.max(turn.start)))
            .sum();
        match voices.iter_mut().find(|v| v.id == turn.speaker) {
            Some(voice) => {
                voice.first = voice.first.min(turn.start);
                voice.total += length;
                voice.dictating += dictating;
            }
            None => voices.push(Voice { id: turn.speaker.clone(), first: turn.start, total: length, dictating }),
        }
    }
    voices.sort_by(|a, b| a.first.cmp(&b.first).then_with(|| a.id.cmp(&b.id)));
    voices
}

/// Gives each microphone voice its id: the user's is `mic`, the others `mic-2` on in the order of
/// their first turn.
fn assign(heard: &Heard, stretches: &[Stretch]) -> SplitWrite {
    let voices = voices_of(heard, stretches);
    // The most of `time`; a tie goes to the voice heard first.
    let most = |time: fn(&Voice) -> u64| {
        voices
            .iter()
            .filter(|v| time(v) > 0)
            .max_by(|a, b| time(a).cmp(&time(b)).then(b.first.cmp(&a.first)))
            .map(|v| v.id.clone())
    };
    let user = most(|v| v.dictating).or_else(|| most(|v| v.total));
    let (mut ids, mut next) = (HashMap::new(), 2);
    for voice in &voices {
        let id = if user.as_deref() == Some(voice.id.as_str()) {
            speaker_of(Track::Mic).id
        } else {
            let id = format!("mic-{next}");
            next += 1;
            id
        };
        ids.insert(voice.id.as_str(), id);
    }
    with_ids(heard, &voices, &ids)
}

/// Gives each call voice its id: `call-1`, `call-2` and so on in the order of their first turn.
fn assign_call(heard: &Heard) -> SplitWrite {
    let voices = voices_of(heard, &[]);
    let ids = voices.iter().enumerate().map(|(i, voice)| (voice.id.as_str(), format!("call-{}", i + 1))).collect();
    with_ids(heard, &voices, &ids)
}

/// The label map and the turns of `heard` under the ids `ids` gave its voices.
fn with_ids(heard: &Heard, voices: &[Voice], ids: &HashMap<&str, String>) -> SplitWrite {
    let label = |v: &Voice| heard.labels.get(&v.id).cloned().unwrap_or_else(|| v.id.clone());
    let mut map: Vec<(String, String)> = voices.iter().map(|v| (label(v), ids[v.id.as_str()].clone())).collect();
    map.sort();
    let turns = heard
        .turns
        .iter()
        .map(|t| Turn { speaker: ids[t.speaker.as_str()].clone(), start: t.start, end: t.end })
        .collect();
    SplitWrite { map, turns }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;

    use voice_core::speakers::{Probs, StreamGeometry};

    use super::*;

    /// A stream that hears one of two speakers in every frame, or fails its push or its finish.
    #[derive(Default)]
    struct FakeStream {
        gpu: bool,
        fail_push: bool,
        fail_finish: bool,
        frames: u64,
    }

    impl DiarStream for FakeStream {
        fn geometry(&self) -> StreamGeometry {
            StreamGeometry { speakers: 2, seconds_per_frame: 0.08 }
        }

        fn push(&mut self, pcm: &[i16]) -> Result<Probs, DiarError> {
            if self.fail_push {
                return Err(DiarError::new(DiarErrorKind::Failed, "Vulkan dispatch failed"));
            }
            let (first_frame, frames) = (self.frames, pcm.len() / 1280);
            self.frames += frames as u64;
            Ok(Probs { first_frame, frames, speakers: 2, values: [0.95, 0.05].repeat(frames) })
        }

        fn finish(&mut self) -> Result<Probs, DiarError> {
            if self.fail_finish {
                return Err(DiarError::new(DiarErrorKind::Crashed, "Vulkan worker crashed"));
            }
            Ok(Probs { first_frame: self.frames, frames: 0, speakers: 2, values: Vec::new() })
        }

        fn using_gpu(&self) -> bool {
            self.gpu
        }
    }

    /// The stream a [`FakeDiarizer`] opens the nth time, counting from 0.
    type Streams = fn(usize) -> FakeStream;

    struct FakeDiarizer {
        opens: AtomicUsize,
        stream: Streams,
    }

    impl Diarizer for FakeDiarizer {
        fn open(&self) -> Result<Box<dyn DiarStream>, DiarError> {
            Ok(Box::new((self.stream)(self.opens.fetch_add(1, Ordering::SeqCst))))
        }
    }

    #[test]
    fn gpu_inference_failure_retries_batch_diarization_once_on_cpu() {
        let tmp = crate::test_support::TempDir::new("split-gpu-retry");
        let dir = tmp.path().join("m-20261207-120000-4f2a");
        let file = voice_recorder::meeting::segment_file("call", 1);
        let path = dir.join(&file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let meeting = MeetingDir::at(&dir).unwrap();
        let mut writer = voice_audio::SegmentWriter::create(&path).unwrap();
        writer.append(&[100; 16_000]).unwrap();
        let ended = Some(writer.close().unwrap());
        let segment = voice_recorder::timeline::SegmentRecord { track: "call".into(), seq: 1, t: 0, file, ended };
        let reader = TrackReader::new(meeting.path(), "call", &[segment]);
        let cases: [(Streams, usize); 3] = [
            (|n| FakeStream { gpu: n == 0, fail_push: n == 0, ..FakeStream::default() }, 2),
            (|n| FakeStream { gpu: n == 0, fail_finish: n == 0, ..FakeStream::default() }, 2),
            // A CPU stream's failure isn't retried.
            (|_| FakeStream { fail_push: true, ..FakeStream::default() }, 1),
        ];
        for (stream, opens) in cases {
            let diarizer = FakeDiarizer { opens: AtomicUsize::new(0), stream };
            let stop = AtomicBool::new(false);
            let heard = listen(&meeting, &reader, &[], &diarizer, &FollowerTiming::default(), &stop, &|_, _| {});
            assert_eq!(diarizer.opens.load(Ordering::SeqCst), opens);
            if opens == 2 {
                assert!(!heard.expect("the CPU retry completes the pass").turns.is_empty());
            } else {
                assert!(matches!(heard, Err(SplitError::Worker(_))));
            }
        }
    }
}
