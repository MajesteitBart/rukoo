//! Telling apart the voices on one track of a stopped meeting: `speakers.split` for the
//! microphone and `speakers.diarize` for either track (voice/PROTOCOL.md), a batch run of what the
//! followers do live for the call.
//!
//! Nemotron hears the track as one diarizer stream, as fast as the stream takes it, read by
//! meeting time the way the follower reads the call, with the follower's padding at gaps and at
//! the end, its labeller and its stream clock. pyannoteAI gets the track as one WAV file with a
//! short silence for each gap, and its turns come back through a stream clock too
//! ([`crate::speakers::batch`]).
//!
//! On the microphone, the voice that is the user keeps `mic`: the one heard most while the user
//! dictated, else the one heard most. Every other voice gets `mic-2`, `mic-3` and so on, in the
//! order of its first turn. On the call the voices are `call-1`, `call-2` and so on, in the order
//! of their first turn.
//!
//! Without headphones the microphone hears the call too. Before the diarizer hears the
//! microphone, the bleed gate silences it wherever the call has speech, [`BLEED_MARGIN_MS`]
//! wider on each side: the call's turns where they are final, its passages elsewhere, and where
//! the call has no word timings or no passages at all, the stretches where its recorded audio
//! sounds ([`call_speech`]). A call voice heard through the speakers then never becomes a voice
//! at the microphone. Room speech under call speech is silenced with it, so words there get no
//! clear voice and stay the user's. The call itself is never gated.
//!
//! A passage with word timings is cut where the voice changes, as the pipeline cuts a labelled
//! call window ([`mic_pieces`], [`call_pieces`]): its first piece keeps the passage's id at a new
//! revision, and each later piece is a new passage. A passage without word timings takes the
//! voice with a clear majority of its time, the rule the call's passages follow; without a clear
//! majority a microphone passage keeps `mic`, and a call passage takes the voice heard longest
//! in it, or `call-1`, never an id from before the run. A passage the user dictated is never cut
//! and keeps `mic`.
//!
//! Nothing is written until the diarizer heard the whole track. Then the track's turns, the
//! passages it changed or made, its speakers and the number of voices go into `transcript.db` in
//! one transaction, and the events follow through the event log the way the pipeline sends them
//! ([`crate::speakers::reconcile`]): a `speaker` for each voice Rukoo doesn't have, the passages
//! that changed, and a `speaker.removed` for each voice the run left without passages. A run
//! that fails or is stopped before that transaction leaves the meeting as it was, and the next
//! one starts over; one that stopped after it sends the events it still owes at Voice's next
//! start ([`catch_up_diarization`]) and before the next `done` ([`send_track_diarization`]).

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
use crate::segmentation::{
    draft, frame_energy, quiet_frame, seconds_to_ms, words, Draft, Token, FRAME,
};
use crate::speakers::batch;
use crate::speakers::follower::{pad_with, FollowerTiming, Labeller};
use crate::speakers::reconcile;
use crate::speakers::turns::{longest_speaker, passage_speaker, word_speakers, Turn};
use crate::transcript::{
    LabelBatch, SplitWrite, StoredPassage, TrackDiarized, TrackWrite, Transcript, DIARIZE_REASON,
    LABELLED_KEY, SETTLED_KEY, SPLIT_REASON,
};
use crate::watcher::{Stretch, TimelineWatcher};

/// The labeller's own ids for the voices it hears, before they get theirs.
const LABEL_PREFIX: &str = "voice-";

/// How far the bleed gate reaches past each stretch of call speech, in ms: the call's turns and
/// passages start and end a little off the sound, and the room's echo trails it.
pub(crate) const BLEED_MARGIN_MS: u64 = 200;

/// Turns this far around a passage still decide its words and cuts.
const NEAR_MS: u64 = 5_000;

/// Why a diarization didn't finish.
#[derive(Debug)]
pub enum SplitError {
    /// Asked to stop, or the meeting went.
    Stopped,
    /// The timeline has no `stop` yet: the meeting still records.
    Recording,
    /// The track's audio isn't on this computer, or the meeting never recorded any.
    NoAudio,
    /// The speaker worker failed.
    Worker(DiarError),
    /// pyannoteAI failed. Its message names no key or upload address.
    Cloud(ProviderError),
    /// The meeting folder, `transcript.db` or the event log failed.
    Store(String),
}

impl fmt::Display for SplitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SplitError::Stopped => f.write_str("The split was stopped."),
            SplitError::Recording => f.write_str("The meeting is still recording."),
            SplitError::NoAudio => {
                f.write_str("The track's audio of this meeting is no longer on this computer.")
            }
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

impl From<rusqlite::Error> for SplitError {
    fn from(e: rusqlite::Error) -> SplitError {
        SplitError::Store(format!("The transcript store failed: {e}"))
    }
}

impl From<io::Error> for SplitError {
    fn from(e: io::Error) -> SplitError {
        SplitError::Store(format!("The meeting folder can't be read: {e}"))
    }
}

impl From<LogError> for SplitError {
    fn from(e: LogError) -> SplitError {
        SplitError::Store(format!("The event log failed: {e}"))
    }
}

/// Who diarizes a stopped meeting's track: Nemotron on this computer, or pyannoteAI's
/// post-meeting jobs.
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

/// A track's stored diarization, as `speakers.diarize` answers it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackDiarization {
    /// The voices on the track, at least 1.
    pub voices: u64,
    /// `nemotron` or `pyannote`; `None` for a split stored before Voice named engines.
    pub engine: Option<String>,
    pub model: Option<String>,
    /// The track's stored diarizations, 1 for the first and one more for each run after, also
    /// one that changed nothing; `None` for a split stored before Voice counted them.
    pub generation: Option<u64>,
}

impl From<TrackDiarized> for TrackDiarization {
    fn from(stored: TrackDiarized) -> TrackDiarization {
        TrackDiarization {
            voices: stored.voices,
            engine: stored.engine,
            model: stored.model,
            // 0 is a split from before generations: the protocol's generation is 1 or more.
            generation: (stored.generation >= 1).then_some(stored.generation),
        }
    }
}

/// The voice of a microphone passage in a split meeting taken whole: the voice with a clear
/// majority of its time ([`passage_speaker`]), or the user, `mic`, when none has one or the user
/// dictated it. A passage without word timings follows this rule ([`mic_pieces`]).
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

/// `whole` as one passage of `voice`.
fn whole_as(whole: &Draft, voice: String) -> Vec<Draft> {
    vec![Draft {
        speaker: Some(voice),
        ..whole.clone()
    }]
}

/// A microphone passage of a split meeting cut where the voice changes, each piece with its
/// voice in `speaker`. The split cuts stored passages this way, and the pipeline the passages
/// it writes afterwards, so both give the same pieces.
///
/// Each word takes a voice from `turns` by the rules of a labelled call ([`word_speakers`]); a
/// word without a clear speaker is the user's, `mic`. Each run of words of one voice is a piece.
/// The first piece starts where the passage starts and the last ends where it ends; the times
/// between come from the words. A piece that would start where `taken` says a passage starts
/// already, or not after the piece before it, stays part of the piece before it, which then
/// takes the voice with a clear majority of its time.
///
/// A passage the user dictated isn't cut and keeps `mic`. Neither is one whose word timings are
/// missing or don't spell its text, as when they couldn't be read: it takes [`mic_voice`].
pub(crate) fn mic_pieces(
    turns: &[Turn],
    whole: &Draft,
    dictation: bool,
    taken: &dyn Fn(u64) -> bool,
) -> Vec<Draft> {
    let user = speaker_of(Track::Mic).id;
    if dictation {
        return whole_as(whole, user);
    }
    let majority = |start: u64, end: u64| mic_voice(turns, start, end, false);
    if !spells(&whole.tokens, &whole.text) {
        return whole_as(whole, majority(whole.start, whole.end));
    }
    let voices = word_speakers(&whole.tokens, turns)
        .into_iter()
        .map(|speaker| speaker.unwrap_or_else(|| user.clone()))
        .collect();
    cut_by_voice(whole, voices, taken, &majority)
}

/// A call passage cut where the voice changes, as [`mic_pieces`] cuts a microphone passage. A
/// word without a clear speaker belongs to the voice before it, or at the start to the one after
/// it. A passage without usable word timings, or whose words have no clear speaker at all, takes
/// the voice with a clear majority of its time, else the voice heard longest in it, else
/// `call-1`.
///
/// The passage's own speaker plays no part: a diarization numbers the call's voices anew, so an
/// id from before it may name another voice now, or none.
pub(crate) fn call_pieces(
    turns: &[Turn],
    whole: &Draft,
    taken: &dyn Fn(u64) -> bool,
) -> Vec<Draft> {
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
            if let Some(speaker) = speaker {
                last = speaker;
            }
            last.clone()
        })
        .collect();
    cut_by_voice(whole, voices, taken, &majority)
}

/// Cuts `whole` into runs of words of one voice; `voices` has one voice per word. See
/// [`mic_pieces`] for the rules. `majority` gives the voice of a stretch taken whole.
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
            pieces.push(Piece {
                start: whole.start,
                end: until,
                tokens,
                voice,
            });
            continue;
        };
        let start = at.max(before.end);
        if before.voice != voice && start > before.start && !taken(start) {
            pieces.push(Piece {
                start,
                end: until.max(start),
                tokens,
                voice,
            });
            continue;
        }
        before.end = before.end.max(until);
        before.tokens.extend(tokens);
        if before.voice != voice {
            before.voice = majority(before.start, before.end);
        }
    }
    if pieces.len() < 2 {
        let voice = pieces
            .pop()
            .map_or_else(|| majority(whole.start, whole.end), |p| p.voice);
        return whole_as(whole, voice);
    }
    if let Some(last) = pieces.last_mut() {
        last.end = whole.end.max(last.start);
    }
    let cut: Option<Vec<Draft>> = pieces
        .into_iter()
        .map(|p| {
            let text: String = p.tokens.iter().map(|t| t.text.as_str()).collect();
            let mut d = draft(p.start, p.end, &text, p.tokens)?;
            d.speaker = Some(p.voice);
            Some(d)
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

/// A stored passage as [`mic_pieces`] and [`call_pieces`] take it.
fn whole_of(stored: &StoredPassage) -> Draft {
    Draft {
        start: stored.passage.start,
        end: stored.passage.end,
        text: stored.passage.text.clone(),
        tokens: stored.tokens.clone(),
        speaker: stored.passage.speaker.clone(),
    }
}

/// The turns that can decide a passage's words and cuts: those within [`NEAR_MS`] of it.
fn near(turns: &[Turn], start_ms: u64, end_ms: u64) -> Vec<Turn> {
    turns
        .iter()
        .filter(|t| t.start < end_ms + NEAR_MS && t.end + NEAR_MS > start_ms)
        .cloned()
        .collect()
}

/// The voices a split left on the meeting's microphone, `mic` included, once it was split.
pub fn split_voices(dir: &MeetingDir) -> Result<Option<u64>, SplitError> {
    if !dir.path().is_dir() {
        return Err(SplitError::Stopped);
    }
    Ok(Transcript::open(dir.path())?.split_voices()?)
}

/// Stored result of the last diarization of `track` (split counts for mic), or None.
pub fn diarized_track(
    dir: &MeetingDir,
    track: Track,
) -> Result<Option<TrackDiarization>, SplitError> {
    if !dir.path().is_dir() {
        return Err(SplitError::Stopped);
    }
    Ok(Transcript::open(dir.path())?
        .diarized(track)?
        .map(TrackDiarization::from))
}

/// The end of the microphone audio on this computer, in meeting ms; 0 when there is none, as
/// after retention removed it.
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

/// Tells apart the voices at the meeting's microphone with Nemotron and stores and sends the
/// result; returns the voices left on the track. A meeting split already only gets the events
/// it still owes. This is `speakers.split`: [`diarize_track`] of the microphone, without
/// `force`.
///
/// `progress` hears how far the stream got: meeting ms of the microphone heard so far, and the
/// end of the track. `stop` ends the split at its next push, without writing anything.
pub fn split_microphone(
    dir: &MeetingDir,
    log: &EventLog,
    diarizer: &dyn Diarizer,
    timing: &FollowerTiming,
    stop: &AtomicBool,
    progress: &dyn Fn(u64, u64),
) -> Result<u64, SplitError> {
    let run = Run {
        dir,
        log,
        track: Track::Mic,
        backend: Backend::Local(diarizer),
        force: false,
        reason: SPLIT_REASON,
    };
    // Nemotron always measures how far it got; it has no stage.
    Ok(run
        .go(timing, stop, &|at, end, _| progress(at, end))?
        .voices)
}

/// [`split_microphone`] with the diarizer Settings chose, Nemotron or pyannoteAI: `speakers.split`
/// as Voice answers it once it knows `speakers.diarize`. The same as [`diarize_track`] of the
/// microphone without `force`, but the epoch it stores is a split's. `progress` as for
/// [`diarize_track`].
pub fn split_microphone_with(
    dir: &MeetingDir,
    log: &EventLog,
    diarizer: &PostDiarizer,
    timing: &FollowerTiming,
    stop: &AtomicBool,
    progress: &dyn Fn(u64, u64, Option<SplitStage>),
) -> Result<TrackDiarization, SplitError> {
    let run = Run {
        dir,
        log,
        track: Track::Mic,
        backend: diarizer.backend(),
        force: false,
        reason: SPLIT_REASON,
    };
    run.go(timing, stop, progress)
}

/// Runs the diarizer over the stopped meeting's track and stores and sends the result. Without
/// `force`, a track diarized before only gets its owed events. `progress(at_ms, end_ms, stage)`.
///
/// Nemotron reports how far its stream heard the track, without a stage. pyannoteAI can't say how
/// far it got, so it reports `(0, 0)` with its stage: uploading until its job has the audio, then
/// queued or running as the job goes. `stop` ends the run at its next step without writing
/// anything.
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
    let run = Run {
        dir,
        log,
        track,
        backend: diarizer.backend(),
        force,
        reason: DIARIZE_REASON,
    };
    run.go(timing, stop, progress)
}

/// One diarization of one track.
struct Run<'a> {
    dir: &'a MeetingDir,
    log: &'a EventLog,
    track: Track,
    backend: Backend<'a>,
    force: bool,
    /// The epoch's reason: `split` for `speakers.split`, `diarize` for `speakers.diarize`.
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
            Backend::Local(diarizer) => {
                listen(dir, &reader, &gate, diarizer, timing, stop, &|at, end| {
                    progress(at, end, None)
                })?
            }
            Backend::Cloud(diarizer) => {
                let uploaded =
                    batch::diarize(dir, track, &reader, &gate, diarizer, stop, &|stage| {
                        progress(0, 0, Some(stage))
                    })?;
                Heard {
                    turns: uploaded.turns,
                    labels: HashMap::new(),
                    gated: uploaded.gated,
                }
            }
        };
        if heard.gated > 0 {
            eprintln!(
                "voice-meetings: {}: the bleed gate silenced {} ms of the microphone's {} ms",
                dir.id(),
                heard.gated / PER_MS,
                reader.end().div_ceil(PER_MS)
            );
        }
        let ids = match track {
            Track::Mic => assign(&heard, &stretches),
            Track::Call => assign_call(&heard),
        };
        if stop.load(Ordering::SeqCst) || !dir.path().is_dir() {
            return Err(SplitError::Stopped);
        }
        let write = TrackWrite {
            map: ids.map,
            turns: ids.turns,
            engine: self.backend.engine().to_owned(),
            model: self.backend.model(),
            reason: self.reason.to_owned(),
            force: self.force,
        };
        let turns = write.turns.clone();
        transcript.record_track_diarization(track, &write, |stored, taken| {
            let p = &stored.passage;
            let turns = near(&turns, p.start, p.end);
            match track {
                Track::Mic => mic_pieces(&turns, &whole_of(stored), p.dictation, taken),
                Track::Call => call_pieces(&turns, &whole_of(stored), taken),
            }
        })?;
        drop(transcript);
        send_track_diarization(dir, self.log, track)
    }
}

/// Sends what a stored split owes Rukoo: a `speaker` for each other voice at the microphone that
/// has passages, then each microphone passage Rukoo lacks at its revision: the passages the split
/// gave another voice or cut, and the pieces it made. Returns the voices on the track. Run after
/// the split and again whenever a split meeting is asked about, so a Voice that quit between the
/// two still sends everything before it answers `done`.
pub fn send_split(dir: &MeetingDir, log: &EventLog) -> Result<u64, SplitError> {
    Ok(send_track_diarization(dir, log, Track::Mic)?.voices)
}

/// Reconciles the log with transcript.db for `track` (speaker, passage, speaker.removed).
/// Returns the stored result.
pub fn send_track_diarization(
    dir: &MeetingDir,
    log: &EventLog,
    track: Track,
) -> Result<TrackDiarization, SplitError> {
    match reconcile::send_owed(dir, log, track, false)? {
        Some((diarized, _)) => Ok(diarized.into()),
        None => Err(SplitError::Stopped),
    }
}

/// At Voice's start, before the bridge serves: sends what a split stored by an earlier run still
/// owes Rukoo ([`send_split`]), as when Voice quit between storing the split and sending its
/// events. Returns how many events went out. A meeting that wasn't split costs one read of its
/// `transcript.db`, and none is created; one whose split's events the log noted as all sent
/// costs one more read of the log; only a split without that note is read again in full. A
/// meeting the log has no events of is left alone, since Rukoo doesn't know it from this log. No
/// diarizer runs.
pub fn catch_up_split(dir: &MeetingDir, log: &EventLog) -> Result<usize, SplitError> {
    reconcile::catch_up(dir, log, &[Track::Mic])
}

/// At start: both tracks, skipping meetings whose generation note is in the log. Returns events
/// sent. [`catch_up_split`] for the microphone and the call alike.
pub fn catch_up_diarization(dir: &MeetingDir, log: &EventLog) -> Result<usize, SplitError> {
    reconcile::catch_up(dir, log, &[Track::Mic, Track::Call])
}

/// Where the call has speech, in meeting ms: the stretches the bleed gate silences at the
/// microphone. The call's turns count where they are final: everywhere once Nemotron heard the
/// whole call, up to the settled position while it hadn't. Its passages count past that, so a
/// meeting without labels, or whose labels stopped, is gated by its passages. A passage with word
/// timings counts whole. One without them can hold a whole recognition window, as a cloud
/// provider's do, so it counts only where the call's recorded audio sounds inside it. So does
/// the call past what was transcribed of it, as when its transcription failed, and all of a call
/// without turns or passages.
fn call_speech(transcript: &Transcript, call: &TrackReader) -> Result<Vec<(u64, u64)>, SplitError> {
    let turns = transcript.turns(Track::Call, 0, u64::MAX)?;
    let passages: Vec<(u64, u64, bool)> = transcript
        .passages()?
        .into_iter()
        .filter(|p| p.passage.track == Track::Call)
        .map(|p| (p.passage.start, p.passage.end, !p.tokens.is_empty()))
        .collect();
    // A call with neither turns nor passages says nothing about where it spoke, also when its
    // labels or its transcription ran to the end without finding any: its sound counts from the
    // start.
    let silent = turns.is_empty() && passages.is_empty();
    let until = if silent {
        0
    } else if transcript.meta_get(LABELLED_KEY)?.as_deref() == Some("1") {
        u64::MAX
    } else if turns.is_empty() {
        0
    } else {
        transcript.meta_u64(SETTLED_KEY)?.unwrap_or(0)
    };
    // In meeting samples, as the call's audio.
    let transcribed = if silent {
        0
    } else {
        transcript.cursor(Track::Call)?
    };
    // The audio is read only when the gate goes by it somewhere.
    let by_sound = until < call.end().div_ceil(PER_MS)
        && (transcribed < call.end()
            || passages
                .iter()
                .any(|&(_, stop, timed)| !timed && stop > until));
    let sound = if by_sound {
        call_sound(call)?
    } else {
        Vec::new()
    };
    Ok(gate_spans(
        &turns,
        &passages,
        transcribed / PER_MS,
        &sound,
        until,
        BLEED_MARGIN_MS,
    ))
}

/// Where the call's recorded audio sounds, in meeting ms, by start: the 50 ms frames the rule
/// that cuts recognition windows doesn't call quiet ([`quiet_frame`]).
fn call_sound(call: &TrackReader) -> io::Result<Vec<(u64, u64)>> {
    // A minute at a time, a whole number of frames.
    const CHUNK: u64 = 60_000 * PER_MS;
    let mut energy = Vec::new();
    let mut at = 0;
    while at < call.end() {
        energy.extend(frame_energy(&call.read(at, (at + CHUNK).min(call.end()))?));
        at += CHUNK;
    }
    let frame_ms = FRAME as u64 / PER_MS;
    let mut sound: Vec<(u64, u64)> = Vec::new();
    let mut scratch = Vec::new();
    for i in (0..energy.len()).filter(|&i| !quiet_frame(&energy, i, &mut scratch)) {
        let start = i as u64 * frame_ms;
        match sound.last_mut() {
            Some(last) if last.1 == start => last.1 = start + frame_ms,
            _ => sound.push((start, start + frame_ms)),
        }
    }
    Ok(sound)
}

/// The gate's stretches, `margin` wider on both sides, merged where they touch, by start: each
/// turn, and past `until` each passage `(start, end, timed)` with word timings whole, and the
/// call's `sound` inside each passage without them and from `transcribed` on.
fn gate_spans(
    turns: &[Turn],
    passages: &[(u64, u64, bool)],
    transcribed: u64,
    sound: &[(u64, u64)],
    until: u64,
    margin: u64,
) -> Vec<(u64, u64)> {
    let past = |start: u64, end: u64| (start.max(until), end);
    let untimed: Vec<(u64, u64)> = passages
        .iter()
        .filter(|p| !p.2)
        .map(|p| past(p.0, p.1))
        .chain([past(transcribed, u64::MAX)])
        .collect();
    let heard = sound.iter().flat_map(|&(a, b)| {
        untimed
            .iter()
            .map(move |&(start, end)| (a.max(start), b.min(end)))
    });
    let mut spans: Vec<(u64, u64)> = turns
        .iter()
        .map(|t| (t.start, t.end))
        .chain(passages.iter().filter(|p| p.2).map(|p| past(p.0, p.1)))
        .chain(heard)
        .filter(|&(start, end)| end > start)
        .map(|(start, end)| (start.saturating_sub(margin), end.saturating_add(margin)))
        .collect();
    spans.sort_unstable();
    let mut merged: Vec<(u64, u64)> = Vec::with_capacity(spans.len());
    for (start, end) in spans {
        match merged.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => merged.push((start, end)),
        }
    }
    merged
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

/// What the diarizer heard: each turn under the labeller's id, and the stream's label for each
/// id. pyannoteAI's turns carry its own labels, which need no map.
#[derive(Debug, Default, PartialEq)]
struct Heard {
    turns: Vec<Turn>,
    labels: HashMap<String, String>,
    /// Samples of recorded microphone the bleed gate silenced.
    gated: u64,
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
                    self.turns.push(Turn {
                        speaker: row.speaker,
                        start: row.start,
                        end,
                    });
                }
            }
        }
    }
}

/// Feeds the whole recorded track to one diarizer stream, as fast as it takes it, silent inside
/// the bleed gate's stretches. If a GPU stream fails during inference, retries once so the
/// diarizer can complete the pass on CPU.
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
            Ok(heard) => return Ok(heard),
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
                eprintln!(
                    "voice-meetings: {}: GPU diarization failed ({}), retrying on CPU",
                    dir.id(),
                    err.message
                );
            }
            Err(err) => return Err(err),
        }
    }
}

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
    let mut labeller = Labeller::fresh(LABEL_PREFIX, stream.geometry());
    let mut heard = Heard::default();
    let mut open = HashSet::new();
    let push_max = timing.push_max.max(1);
    let mut push = |stream: &mut dyn DiarStream,
                    labeller: &mut Labeller,
                    pcm: &[i16]|
     -> Result<(), SplitError> {
        if stopped() {
            return Err(SplitError::Stopped);
        }
        let probs = stream.push(pcm)?;
        heard.take(labeller.take(probs)?, &mut open);
        Ok(())
    };
    progress(0, end_ms);
    let mut fed = 0;
    let mut gated = 0;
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
        match reader.next_audio(fed) {
            Some(next) => {
                // A gap, as the follower pads one, so the stream commits the audio before it.
                if next - fed >= DRIFT_GAP && labeller.clock.last_is_real() {
                    pad_with(&mut labeller, timing.pad, push_max, |labeller, zeros| {
                        push(stream, labeller, zeros)
                    })?;
                }
                fed = next;
            }
            None => break,
        }
    }
    // The end of the track, padded as the follower pads the end of what was recorded.
    if labeller.clock.last_is_real() {
        pad_with(&mut labeller, timing.pad, push_max, |labeller, zeros| {
            push(stream, labeller, zeros)
        })?;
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
        heard.turns.push(Turn {
            speaker,
            start,
            end: end_ms.max(start),
        });
    }
    heard.turns.sort_by(|a, b| {
        a.start
            .cmp(&b.start)
            .then_with(|| a.speaker.cmp(&b.speaker))
    });
    progress(end_ms, end_ms);
    Ok(heard)
}

/// One voice the stream heard, under the labeller's id.
struct Voice {
    id: String,
    first: u64,
    total: u64,
    dictating: u64,
}

/// The voices the diarizer heard, in the order of their first turn, with how long each spoke and
/// spoke while the user dictated in `stretches`.
fn voices_of(heard: &Heard, stretches: &[Stretch]) -> Vec<Voice> {
    let mut voices: Vec<Voice> = Vec::new();
    for turn in &heard.turns {
        let length = turn.end.saturating_sub(turn.start);
        let dictating: u64 = stretches
            .iter()
            .map(|s| {
                let until = s.end.unwrap_or(u64::MAX).min(turn.end);
                until.saturating_sub(s.start.max(turn.start))
            })
            .sum();
        match voices.iter_mut().find(|v| v.id == turn.speaker) {
            Some(voice) => {
                voice.first = voice.first.min(turn.start);
                voice.total += length;
                voice.dictating += dictating;
            }
            None => voices.push(Voice {
                id: turn.speaker.clone(),
                first: turn.start,
                total: length,
                dictating,
            }),
        }
    }
    voices.sort_by(|a, b| a.first.cmp(&b.first).then_with(|| a.id.cmp(&b.id)));
    voices
}

/// Gives each voice its id: the user's is `mic`, the others `mic-2` on in the order of their
/// first turn.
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
    let mut ids: HashMap<&str, String> = HashMap::new();
    let mut next = 2;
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
    let ids: HashMap<&str, String> = voices
        .iter()
        .enumerate()
        .map(|(i, voice)| (voice.id.as_str(), format!("call-{}", i + 1)))
        .collect();
    with_ids(heard, &voices, &ids)
}

/// The label map and the turns of `heard` under the ids `ids` gave its voices.
fn with_ids(heard: &Heard, voices: &[Voice], ids: &HashMap<&str, String>) -> SplitWrite {
    let mut map: Vec<(String, String)> = voices
        .iter()
        .map(|v| {
            let label = heard
                .labels
                .get(&v.id)
                .cloned()
                .unwrap_or_else(|| v.id.clone());
            (label, ids[v.id.as_str()].clone())
        })
        .collect();
    map.sort();
    SplitWrite {
        map,
        turns: heard
            .turns
            .iter()
            .map(|t| Turn {
                speaker: ids[t.speaker.as_str()].clone(),
                start: t.start,
                end: t.end,
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(speaker: &str, start: u64, end: u64) -> Turn {
        Turn {
            speaker: speaker.into(),
            start,
            end,
        }
    }

    fn heard(turns: Vec<Turn>) -> Heard {
        let labels = turns
            .iter()
            .map(|t| {
                (
                    t.speaker.clone(),
                    t.speaker.trim_start_matches(LABEL_PREFIX).into(),
                )
            })
            .collect();
        Heard {
            turns,
            labels,
            gated: 0,
        }
    }

    fn ids(write: &SplitWrite) -> Vec<(String, String)> {
        write.map.clone()
    }

    #[test]
    fn the_voice_heard_longest_is_the_user_and_the_rest_count_from_two_by_first_turn() {
        let write = assign(
            &heard(vec![
                turn("voice-1", 0, 1_000),
                turn("voice-2", 1_000, 9_000),
                turn("voice-3", 9_000, 10_000),
                turn("voice-1", 10_000, 11_000),
            ]),
            &[],
        );
        assert_eq!(
            ids(&write),
            [
                ("1".into(), "mic-2".into()),
                ("2".into(), "mic".into()),
                ("3".into(), "mic-3".into())
            ]
        );
        let speakers: Vec<&str> = write.turns.iter().map(|t| t.speaker.as_str()).collect();
        assert_eq!(speakers, ["mic-2", "mic", "mic-3", "mic-2"]);
    }

    #[test]
    fn the_voice_heard_most_while_the_user_dictated_is_the_user() {
        let turns = vec![
            turn("voice-1", 0, 8_000),
            turn("voice-2", 8_000, 10_000),
            turn("voice-2", 20_000, 21_000),
        ];
        let dictation = [Stretch {
            start: 19_500,
            end: Some(22_000),
        }];
        let write = assign(&heard(turns.clone()), &dictation);
        assert_eq!(
            ids(&write),
            [("1".into(), "mic-2".into()), ("2".into(), "mic".into())]
        );
        // Dictation that nobody spoke in leaves the rule to the longest voice.
        let silent = [Stretch {
            start: 30_000,
            end: Some(31_000),
        }];
        let write = assign(&heard(turns), &silent);
        assert_eq!(write.map[0], ("1".into(), "mic".into()));
    }

    #[test]
    fn a_tie_goes_to_the_voice_heard_first() {
        let write = assign(
            &heard(vec![
                turn("voice-2", 0, 1_000),
                turn("voice-1", 1_000, 2_000),
            ]),
            &[],
        );
        assert_eq!(
            ids(&write),
            [("1".into(), "mic-2".into()), ("2".into(), "mic".into())]
        );
    }

    #[test]
    fn nothing_heard_is_nobody() {
        let write = assign(&Heard::default(), &[]);
        assert!(write.map.is_empty() && write.turns.is_empty());
        assert_eq!(assign_call(&Heard::default()), SplitWrite::default());
    }

    #[test]
    fn call_voices_are_numbered_by_their_first_turn() {
        let write = assign_call(&heard(vec![
            turn("voice-2", 0, 1_000),
            turn("voice-1", 1_000, 9_000),
            turn("voice-3", 9_000, 9_500),
            turn("voice-2", 9_500, 10_000),
        ]));
        assert_eq!(
            ids(&write),
            [
                ("1".into(), "call-2".into()),
                ("2".into(), "call-1".into()),
                ("3".into(), "call-3".into())
            ]
        );
        let speakers: Vec<&str> = write.turns.iter().map(|t| t.speaker.as_str()).collect();
        assert_eq!(speakers, ["call-1", "call-2", "call-3", "call-1"]);
    }

    fn call_cut(turns: &[Turn], whole: &Draft) -> Vec<(u64, u64, String, String)> {
        call_pieces(turns, whole, &|_| false)
            .into_iter()
            .map(|d| (d.start, d.end, d.text, d.speaker.unwrap()))
            .collect()
    }

    #[test]
    fn a_call_passage_is_cut_where_the_voice_changes_and_unclear_words_stay_with_a_neighbour() {
        let turns = vec![turn("call-1", 0, 2_000), turn("call-2", 2_200, 5_000)];
        // "um" falls between the two turns: it stays with the voice before it.
        let whole = passage(
            100,
            4_000,
            &[
                (" So", 0.1, 0.5),
                (" um", 2.05, 2.15),
                (" Yes,", 2.3, 2.7),
                (" right.", 2.8, 4.2),
            ],
        );
        assert_eq!(
            call_cut(&turns, &whole),
            [
                (100, 2_150, "So um".into(), "call-1".into()),
                (2_300, 4_000, "Yes, right.".into(), "call-2".into())
            ]
        );
        // Unclear words at the start go with the voice after them.
        let leading = passage(2_050, 3_000, &[(" Uh", 2.05, 2.15), (" yes", 2.3, 2.9)]);
        assert_eq!(
            call_cut(&turns, &leading),
            [(2_050, 3_000, "Uh yes".into(), "call-2".into())]
        );
    }

    #[test]
    fn a_call_passage_without_a_clear_voice_never_keeps_an_id_from_before() {
        let turns = vec![turn("call-2", 10_000, 12_000)];
        let lonely = passage(100, 900, &[(" Hm", 0.1, 0.9)]);
        assert_eq!(
            call_cut(&turns, &lonely),
            [(100, 900, "Hm".into(), "call-1".into())]
        );
        // An id an earlier run or a live session gave means nothing to this run.
        let named = Draft {
            speaker: Some("call-5".into()),
            ..lonely.clone()
        };
        assert_eq!(call_cut(&turns, &named)[0].3, "call-1");
        // Without word timings, the voice with a clear majority of its time.
        let untimed = Draft {
            start: 9_000,
            end: 12_500,
            tokens: Vec::new(),
            ..named.clone()
        };
        assert_eq!(call_cut(&turns, &untimed)[0].3, "call-2");
        // Without a clear majority, the voice heard longest in it, never the old id.
        let both = vec![turn("call-1", 0, 9_000), turn("call-2", 9_000, 17_000)];
        let shared = Draft {
            start: 0,
            end: 17_000,
            tokens: Vec::new(),
            speaker: Some("call-1".into()),
            ..named.clone()
        };
        let shorter_first = vec![turn("call-2", 0, 8_000), turn("call-1", 8_000, 17_000)];
        assert_eq!(call_cut(&both, &shared)[0].3, "call-1");
        assert_eq!(call_cut(&shorter_first, &shared)[0].3, "call-1");
        let swapped = vec![turn("call-1", 0, 8_000), turn("call-2", 8_000, 17_000)];
        assert_eq!(call_cut(&swapped, &shared)[0].3, "call-2");
        assert!(near(&turns, 0, 1_000).is_empty());
        assert_eq!(near(&turns, 0, 5_500).len(), 1);
    }

    /// A passage of `(text, start s, end s)` words from `start` to `end` ms.
    fn passage(start: u64, end: u64, list: &[(&str, f64, f64)]) -> Draft {
        let tokens: Vec<Token> = list
            .iter()
            .map(|&(text, start, end)| Token {
                text: text.into(),
                start,
                end,
            })
            .collect();
        let text: String = tokens.iter().map(|t| t.text.as_str()).collect();
        draft(start, end, &text, tokens).unwrap()
    }

    fn pieces(
        turns: &[Turn],
        whole: &Draft,
        taken: &dyn Fn(u64) -> bool,
    ) -> Vec<(u64, u64, String, String)> {
        mic_pieces(turns, whole, false, taken)
            .into_iter()
            .map(|d| (d.start, d.end, d.text, d.speaker.unwrap()))
            .collect()
    }

    #[test]
    fn a_passage_is_cut_where_the_voice_changes() {
        let turns = vec![turn("mic", 0, 2_000), turn("mic-2", 2_200, 5_000)];
        let whole = passage(
            100,
            4_000,
            &[
                (" So", 0.1, 0.5),
                (" we", 0.6, 1.0),
                (" Yes,", 2.3, 2.7),
                (" right.", 2.8, 4.2),
            ],
        );
        let cut = mic_pieces(&turns, &whole, false, &|_| false);
        // The first piece starts with the passage and the last ends with it, though its last
        // word's timing runs past it.
        assert_eq!(
            pieces(&turns, &whole, &|_| false),
            [
                (100, 1_000, "So we".into(), "mic".into()),
                (2_300, 4_000, "Yes, right.".into(), "mic-2".into())
            ]
        );
        assert_eq!(cut[1].tokens.len(), 2);
        assert_eq!(cut[1].tokens[0].text, " Yes,");
        // The whole passage has no clear majority, so taken whole it would stay the user's.
        assert_eq!(mic_voice(&turns, 100, 4_000, false), "mic");
    }

    #[test]
    fn words_without_a_clear_voice_are_the_user_s() {
        // Nobody's turn covers "well", and it is too long to join the voice on both sides.
        let turns = vec![turn("mic-2", 0, 1_000), turn("mic-2", 3_000, 4_000)];
        let whole = passage(
            100,
            3_500,
            &[(" Hi", 0.1, 0.5), (" well", 1.5, 2.5), (" okay", 3.1, 3.5)],
        );
        assert_eq!(
            pieces(&turns, &whole, &|_| false),
            [
                (100, 500, "Hi".into(), "mic-2".into()),
                (1_500, 2_500, "well".into(), "mic".into()),
                (3_100, 3_500, "okay".into(), "mic-2".into())
            ]
        );
    }

    #[test]
    fn a_piece_on_a_taken_start_stays_with_the_piece_before_it() {
        let turns = vec![
            turn("mic", 0, 1_000),
            turn("mic-2", 1_200, 4_000),
            turn("mic-3", 4_200, 5_000),
        ];
        let whole = passage(
            0,
            5_000,
            &[(" One", 0.1, 0.9), (" two", 1.3, 3.9), (" three", 4.3, 4.9)],
        );
        // "two" can't start a passage at 1.3 s: it joins "One", and that piece takes the
        // majority of its time, mic-2's.
        assert_eq!(
            pieces(&turns, &whole, &|start| start == 1_300),
            [
                (0, 3_900, "One two".into(), "mic-2".into()),
                (4_300, 5_000, "three".into(), "mic-3".into())
            ]
        );
        // Every start taken: nothing is cut, and the passage takes the whole-passage rule.
        let all = mic_pieces(&turns, &whole, false, &|_| true);
        assert_eq!(all.len(), 1);
        assert_eq!(
            (all[0].text.as_str(), all[0].end, all[0].tokens.len()),
            ("One two three", 5_000, 3)
        );
        assert_eq!(all[0].speaker, Some(mic_voice(&turns, 0, 5_000, false)));
    }

    #[test]
    fn dictation_and_passages_without_usable_timings_are_never_cut() {
        let turns = vec![turn("mic", 0, 1_000), turn("mic-2", 1_200, 6_000)];
        let whole = passage(100, 5_000, &[(" Hi", 0.1, 0.9), (" there", 1.3, 5.0)]);
        let dictated = mic_pieces(&turns, &whole, true, &|_| false);
        assert_eq!(dictated.len(), 1);
        assert_eq!(
            (dictated[0].speaker.as_deref(), dictated[0].end),
            (Some("mic"), 5_000)
        );
        assert_eq!(dictated[0].tokens, whole.tokens);
        // Without timings, or with timings that spell other words, the whole passage takes the
        // voice with a clear majority.
        for tokens in [
            Vec::new(),
            passage(100, 5_000, &[(" Hey", 0.1, 5.0)]).tokens,
        ] {
            let untimed = Draft {
                tokens: tokens.clone(),
                ..whole.clone()
            };
            let found = mic_pieces(&turns, &untimed, false, &|_| false);
            assert_eq!(found.len(), 1, "{tokens:?}");
            assert_eq!(
                (found[0].speaker.as_deref(), found[0].text.as_str()),
                (Some("mic-2"), "Hi there")
            );
        }
        // A passage of one voice comes back whole, word timings and all.
        let one = passage(1_300, 5_000, &[(" there", 1.3, 5.0)]);
        assert_eq!(
            mic_pieces(&turns, &one, false, &|_| false),
            [Draft {
                speaker: Some("mic-2".into()),
                ..one.clone()
            }]
        );
    }

    #[test]
    fn dictation_and_unclear_passages_stay_the_user_s() {
        let turns = vec![turn("mic", 0, 5_000), turn("mic-2", 5_000, 10_000)];
        assert_eq!(mic_voice(&turns, 5_500, 9_000, false), "mic-2");
        assert_eq!(mic_voice(&turns, 5_500, 9_000, true), "mic");
        assert_eq!(
            mic_voice(&turns, 2_500, 7_500, false),
            "mic",
            "half and half"
        );
        assert_eq!(mic_voice(&turns, 20_000, 21_000, false), "mic", "nobody");
    }

    #[test]
    fn the_gate_takes_the_final_call_turns_and_the_passages_past_them() {
        let turns = vec![turn("call-1", 1_000, 2_000), turn("call-2", 2_300, 3_000)];
        let passages = [
            (500, 2_900, true),
            (2_500, 4_000, true),
            (6_000, 7_000, true),
            (8_000, 8_000, true),
        ];
        // The call sounds at 9 s too, but up to 10 s it was transcribed with word timings: the
        // audio doesn't count there.
        let sound = [(9_000, 9_500)];
        let gate = |turns: &[Turn], until| gate_spans(turns, &passages, 10_000, &sound, until, 200);
        // Turns final up to 3 s: a passage counts only past that, and an empty one not at all.
        assert_eq!(gate(&turns, 3_000), [(800, 4_200), (5_800, 7_200)]);
        // Nemotron heard the whole call: its turns alone.
        assert_eq!(gate(&turns, u64::MAX), [(800, 3_200)]);
        // Without turns, every passage; the margin stops at the meeting's start.
        assert_eq!(
            gate_spans(
                &[],
                &[(100, 900, true), (1_000, 1_500, true)],
                1_500,
                &[],
                0,
                200
            ),
            [(0, 1_700)]
        );
        assert!(gate_spans(&[], &[], 0, &[], 0, 200).is_empty());
    }

    #[test]
    fn without_word_timings_the_gate_follows_the_call_s_audio() {
        // The call sounds at 1-2 s, 5-6 s and 12-13 s.
        let sound = [(1_000, 2_000), (5_000, 6_000), (12_000, 13_000)];
        // A cloud provider's passage is its whole window, 0-8 s: only where the call sounds in
        // it counts.
        assert_eq!(
            gate_spans(&[], &[(0, 8_000, false)], 20_000, &sound, 0, 200),
            [(800, 2_200), (4_800, 6_200)]
        );
        // With word timings the passage counts whole, as before.
        assert_eq!(
            gate_spans(&[], &[(0, 8_000, true)], 20_000, &sound, 0, 200),
            [(0, 8_200)]
        );
        // Past what was transcribed, as after a failed transcription, the audio alone.
        assert_eq!(
            gate_spans(&[], &[], 0, &sound, 0, 200),
            [(800, 2_200), (4_800, 6_200), (11_800, 13_200)]
        );
        assert_eq!(
            gate_spans(&[], &[(0, 8_000, true)], 10_000, &sound, 0, 200),
            [(0, 8_200), (11_800, 13_200)]
        );
        // Turns final up to 5.5 s stay as they are; the audio counts only past them.
        let turns = [turn("call-1", 1_000, 2_000)];
        assert_eq!(
            gate_spans(&turns, &[(0, 8_000, false)], 13_000, &sound, 5_500, 200),
            [(800, 2_200), (5_300, 6_200)]
        );
    }

    #[test]
    fn the_call_sounds_where_its_frames_are_louder_than_the_window_threshold() {
        let tmp = crate::test_support::TempDir::new("split-call-sound");
        let dir = tmp.path();
        // 2 s of quiet at ±50, 1 s of a square wave at 4000, 1 s of quiet; a second segment of
        // speech from 70 s, past the first minute's read.
        let wave = |level: i16, ms: usize| -> Vec<i16> {
            (0..ms * 16)
                .map(|i| if (i / 27) % 2 == 0 { level } else { -level })
                .collect()
        };
        let first = [wave(50, 2_000), wave(4_000, 1_000), wave(50, 1_000)].concat();
        let segments = [(1, 0, first), (2, 70_000, wave(4_000, 500))].map(|(seq, t, pcm)| {
            let file = voice_recorder::meeting::segment_file("call", seq);
            let path = dir.join(&file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            let mut w = voice_audio::SegmentWriter::create(&path).unwrap();
            w.append(&pcm).unwrap();
            voice_recorder::timeline::SegmentRecord {
                track: "call".into(),
                seq,
                t,
                file,
                ended: Some(w.close().unwrap()),
            }
        });
        let call = TrackReader::new(dir, "call", &segments);
        assert_eq!(
            call_sound(&call).unwrap(),
            [(2_000, 3_000), (70_000, 70_500)]
        );
        assert!(call_sound(&TrackReader::default()).unwrap().is_empty());
    }

    #[test]
    fn the_gate_silences_the_samples_inside_its_stretches() {
        // 10 ms from meeting ms 5: samples 80 to 240.
        let mut pcm = vec![7i16; 160];
        let gate = [(0, 2), (6, 8), (14, 20)];
        assert_eq!(mute(&mut pcm, 80, &gate), 32 + 16);
        let silent: Vec<usize> = (0..pcm.len()).filter(|&i| pcm[i] == 0).collect();
        // 6-8 ms are samples 96 to 128, and 14-15 ms samples 224 to 240.
        assert_eq!(silent, (16..48).chain(144..160).collect::<Vec<_>>());
        let mut open = vec![7i16; 16];
        assert_eq!(mute(&mut open, 0, &[]), 0);
        assert_eq!(open, [7; 16]);
    }

    #[test]
    fn gpu_inference_failure_retries_batch_diarization_once_on_cpu() {
        use std::sync::atomic::AtomicUsize;
        use voice_core::speakers::{Probs, StreamGeometry};

        struct FakeStream {
            gpu: bool,
            fail_push: bool,
            fail_finish: bool,
            frames: u64,
        }
        impl DiarStream for FakeStream {
            fn geometry(&self) -> StreamGeometry {
                StreamGeometry {
                    speakers: 2,
                    seconds_per_frame: 0.08,
                }
            }
            fn push(&mut self, pcm: &[i16]) -> Result<Probs, DiarError> {
                if self.fail_push {
                    return Err(DiarError::new(
                        DiarErrorKind::Failed,
                        "Vulkan dispatch failed",
                    ));
                }
                let frames = pcm.len() / 1280;
                let first_frame = self.frames;
                self.frames += frames as u64;
                let mut values = Vec::with_capacity(frames * 2);
                for _ in 0..frames {
                    values.extend_from_slice(&[0.95, 0.05]);
                }
                Ok(Probs {
                    first_frame,
                    frames,
                    speakers: 2,
                    values,
                })
            }
            fn finish(&mut self) -> Result<Probs, DiarError> {
                if self.fail_finish {
                    return Err(DiarError::new(
                        DiarErrorKind::Crashed,
                        "Vulkan worker crashed",
                    ));
                }
                Ok(Probs {
                    first_frame: self.frames,
                    frames: 0,
                    speakers: 2,
                    values: Vec::new(),
                })
            }
            fn using_gpu(&self) -> bool {
                self.gpu
            }
        }
        struct FakeDiarizer {
            opens: AtomicUsize,
            fail_on_finish: bool,
        }
        impl Diarizer for FakeDiarizer {
            fn open(&self) -> Result<Box<dyn DiarStream>, DiarError> {
                let first = self.opens.fetch_add(1, Ordering::SeqCst) == 0;
                Ok(Box::new(FakeStream {
                    gpu: first,
                    fail_push: first && !self.fail_on_finish,
                    fail_finish: first && self.fail_on_finish,
                    frames: 0,
                }))
            }
        }

        let tmp = crate::test_support::TempDir::new("split-gpu-retry");
        let dir = tmp.path().join("m-20261207-120000-4f2a");
        std::fs::create_dir_all(&dir).unwrap();
        let meeting = MeetingDir::at(&dir).unwrap();
        let file = voice_recorder::meeting::segment_file("call", 1);
        let path = meeting.path().join(&file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut w = voice_audio::SegmentWriter::create(&path).unwrap();
        w.append(&vec![100i16; 16_000]).unwrap();
        let seg = voice_recorder::timeline::SegmentRecord {
            track: "call".into(),
            seq: 1,
            t: 0,
            file,
            ended: Some(w.close().unwrap()),
        };
        let reader = TrackReader::new(meeting.path(), "call", &[seg]);
        let stop = AtomicBool::new(false);
        let timing = FollowerTiming::default();

        for fail_on_finish in [false, true] {
            let diarizer = FakeDiarizer {
                opens: AtomicUsize::new(0),
                fail_on_finish,
            };
            let heard = listen(
                &meeting,
                &reader,
                &[],
                &diarizer,
                &timing,
                &stop,
                &|_, _| {},
            )
            .expect("CPU retry should complete batch diarization");
            assert_eq!(diarizer.opens.load(Ordering::SeqCst), 2);
            assert!(!heard.turns.is_empty());
        }

        // A CPU stream failure is not retried.
        struct CpuFailingDiarizer(AtomicUsize);
        impl Diarizer for CpuFailingDiarizer {
            fn open(&self) -> Result<Box<dyn DiarStream>, DiarError> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Ok(Box::new(FakeStream {
                    gpu: false,
                    fail_push: true,
                    fail_finish: false,
                    frames: 0,
                }))
            }
        }
        let cpu_only = CpuFailingDiarizer(AtomicUsize::new(0));
        assert!(matches!(
            listen(
                &meeting,
                &reader,
                &[],
                &cpu_only,
                &timing,
                &stop,
                &|_, _| {},
            ),
            Err(SplitError::Worker(_))
        ));
        assert_eq!(cpu_only.0.load(Ordering::SeqCst), 1);
    }
}
