//! Speaker label helpers: calls whose voices are told apart by their loudness, a diarizer that
//! needs no model, Mistral's realtime stream without a network, and pyannoteAI's live and
//! post-meeting diarization without a network.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use voice_core::providers::stream::{SpeechStream, StreamEvent, StreamSession, StreamingSpeech};
use voice_core::speakers::pyannote::{
    BatchDiarizer, BatchStage, LiveCloudDiarizer, LiveCloudStream, LiveDiarEvent, RawTurn,
    STOPPED_MESSAGE,
};
use voice_core::speakers::{DiarError, DiarErrorKind, DiarStream, Diarizer, Probs, StreamGeometry};
use voice_core::{ErrorKind, ProviderError};

use super::RATE;

/// Samples per diarizer frame: 10 ms.
pub const FRAME: usize = 160;
/// Below this a frame holds no voice. Recorded quiet is ±50, so pushed padding (exact zeros) can
/// be told from recorded silence.
pub const VOICE_FLOOR: u16 = 1000;
pub const QUIET: i16 = 50;
pub const SCRIPTED_SPEAKERS: usize = 8;

/// The amplitude of hidden speaker `k`'s voice: 2000, 3000, 4000, ...
pub fn amplitude(k: usize) -> i16 {
    2000 + 1000 * k as i16
}

/// The hidden speaker in a stretch of audio: the loudest sample tells the amplitude.
pub fn hidden_speaker(pcm: &[i16]) -> Option<usize> {
    let loudest = pcm.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0);
    (loudest >= VOICE_FLOOR).then(|| (loudest as usize).saturating_sub(1500) / 1000)
}

/// A call made of `(seconds, speaker)` pieces: speaker `k` is a 296 Hz square wave of
/// [`amplitude`]`(k)`, `None` is quiet at ±50.
pub fn voices(pieces: &[(f64, Option<usize>)]) -> Vec<i16> {
    let mut out = Vec::new();
    for &(seconds, speaker) in pieces {
        let n = (seconds * RATE as f64).round() as usize;
        let level = speaker.map_or(QUIET, amplitude);
        out.extend((0..n).map(|i| if (i / 27) % 2 == 0 { level } else { -level }));
    }
    out
}

/// Who speaks when in a call made by [`voices`]: `(start ms, end ms, speaker)`, `offset` ms on.
pub fn timeline_of(pieces: &[(f64, Option<usize>)], offset: u64) -> Vec<(u64, u64, usize)> {
    let mut out = Vec::new();
    let mut at = offset as f64;
    for &(seconds, speaker) in pieces {
        let end = at + seconds * 1000.0;
        if let Some(k) = speaker {
            out.push((at.round() as u64, end.round() as u64, k));
        }
        at = end;
    }
    out
}

/// The hidden speaker who talks most inside `[start, end)` ms.
pub fn who(timeline: &[(u64, u64, usize)], start: u64, end: u64) -> Option<usize> {
    let mut best: Option<(u64, usize)> = None;
    for &(a, b, k) in timeline {
        let shared = b.min(end).saturating_sub(a.max(start));
        if shared > 0 && best.is_none_or(|(s, _)| shared > s) {
            best = Some((shared, k));
        }
    }
    best.map(|(_, k)| k)
}

/// What a [`ScriptedDiarizer`] does and saw. Push numbers count from 1 over every stream.
#[derive(Default)]
pub struct Script {
    pub opens: usize,
    pub pushes: usize,
    pub pushed_samples: u64,
    /// Samples pushed that were exact zeros: the follower's padding.
    pub zero_samples: u64,
    pub finishes: usize,
    /// Pushes that crash the worker.
    pub crash_on: Vec<usize>,
    /// Every push crashes from now on.
    pub crash_all: bool,
    /// Pushes that hang for `hang`, then time out.
    pub hang_on: Vec<usize>,
    pub hang: Duration,
    /// Pushes after this number take `slow` each, as a starved worker's do. 0 never.
    pub slow_after: usize,
    pub slow: Duration,
    /// `open` refuses with this kind.
    pub refuse: Option<DiarErrorKind>,
    /// Frames are committed this many frames after they were pushed, as model chunks are.
    pub lag_frames: usize,
    /// Frames are committed as the runtime commits them instead: in whole chunks of this many
    /// frames, once `right_frames` more came in. 0 commits every frame at once.
    pub chunk_frames: usize,
    pub right_frames: usize,
    /// `finish` reports this many frames past the audio, each with the last frame's label, as
    /// the runtime does: its frame count at the end is one more than the whole frames pushed.
    pub finish_extra: usize,
}

impl Script {
    /// The runtime's commits: 9.92 s chunks with 80 ms of right context, in 10 ms frames.
    pub fn like_the_runtime(&mut self) {
        self.chunk_frames = voice_core::speakers::CHUNK_FRAMES as usize * 8;
        self.right_frames = 8;
    }
}

/// A diarizer that needs no model: it hears each frame's hidden speaker from its loudness,
/// numbers the voices of each stream in the order it hears them, and shifts those numbers by
/// three per stream, so every new stream calls the same voices something else.
#[derive(Clone, Default)]
pub struct ScriptedDiarizer {
    pub script: Arc<Mutex<Script>>,
}

impl ScriptedDiarizer {
    pub fn new() -> ScriptedDiarizer {
        ScriptedDiarizer::default()
    }

    pub fn with(f: impl FnOnce(&mut Script)) -> ScriptedDiarizer {
        let d = ScriptedDiarizer::default();
        f(&mut d.script());
        d
    }

    pub fn script(&self) -> MutexGuard<'_, Script> {
        self.script.lock().unwrap()
    }
}

impl Diarizer for ScriptedDiarizer {
    fn open(&self) -> Result<Box<dyn DiarStream>, DiarError> {
        let mut script = self.script();
        if let Some(kind) = script.refuse {
            return Err(DiarError::new(kind, "The scripted runtime refused."));
        }
        let number = script.opens;
        script.opens += 1;
        Ok(Box::new(ScriptedStream {
            script: self.script.clone(),
            number,
            labels: HashMap::new(),
            buffer: Vec::new(),
            frames: Vec::new(),
            committed: 0,
            finished: false,
        }))
    }
}

struct ScriptedStream {
    script: Arc<Mutex<Script>>,
    number: usize,
    labels: HashMap<usize, usize>,
    buffer: Vec<i16>,
    /// The label of every frame so far, `None` for silence.
    frames: Vec<Option<usize>>,
    committed: usize,
    finished: bool,
}

impl ScriptedStream {
    fn label(&mut self, hidden: usize) -> usize {
        let next = self.labels.len();
        let shift = self.number * 3;
        *self
            .labels
            .entry(hidden)
            .or_insert((next + shift) % SCRIPTED_SPEAKERS)
    }

    fn take_frames(&mut self) {
        while self.buffer.len() >= FRAME {
            let frame: Vec<i16> = self.buffer.drain(..FRAME).collect();
            let label = hidden_speaker(&frame).map(|k| self.label(k));
            self.frames.push(label);
        }
    }

    fn commit(&mut self, upto: usize) -> Probs {
        let first = self.committed;
        let upto = upto.max(first);
        let mut values = Vec::with_capacity((upto - first) * SCRIPTED_SPEAKERS);
        for frame in &self.frames[first..upto] {
            for s in 0..SCRIPTED_SPEAKERS {
                values.push(if *frame == Some(s) { 0.95 } else { 0.02 });
            }
        }
        self.committed = upto;
        Probs {
            first_frame: first as u64,
            frames: upto - first,
            speakers: SCRIPTED_SPEAKERS,
            values,
        }
    }
}

impl DiarStream for ScriptedStream {
    fn geometry(&self) -> StreamGeometry {
        StreamGeometry {
            speakers: SCRIPTED_SPEAKERS,
            seconds_per_frame: 0.01,
        }
    }

    fn push(&mut self, pcm: &[i16]) -> Result<Probs, DiarError> {
        assert!(!self.finished, "a push after finish");
        let (crash, hang, slow, lag, chunk, right) = {
            let mut s = self.script.lock().unwrap();
            s.pushes += 1;
            s.pushed_samples += pcm.len() as u64;
            if pcm.iter().all(|&x| x == 0) {
                s.zero_samples += pcm.len() as u64;
            }
            let n = s.pushes;
            let hang = s.hang_on.contains(&n).then_some(s.hang);
            let slow = (s.slow_after > 0 && n > s.slow_after).then_some(s.slow);
            (
                s.crash_all || s.crash_on.contains(&n),
                hang,
                slow,
                s.lag_frames,
                s.chunk_frames,
                s.right_frames,
            )
        };
        if crash {
            return Err(DiarError::new(
                DiarErrorKind::Crashed,
                "The scripted worker crashed.",
            ));
        }
        if let Some(hang) = hang {
            std::thread::sleep(hang);
            return Err(DiarError::new(
                DiarErrorKind::Timeout,
                "The scripted worker stopped answering.",
            ));
        }
        if let Some(slow) = slow {
            std::thread::sleep(slow);
        }
        self.buffer.extend_from_slice(pcm);
        self.take_frames();
        let upto = match self.frames.len().saturating_sub(right).checked_div(chunk) {
            Some(chunks) => chunks * chunk,
            None => self.frames.len().saturating_sub(lag),
        };
        Ok(self.commit(upto))
    }

    fn finish(&mut self) -> Result<Probs, DiarError> {
        self.finished = true;
        let extra = {
            let mut s = self.script.lock().unwrap();
            s.finishes += 1;
            s.finish_extra
        };
        if !self.buffer.is_empty() {
            let rest = std::mem::take(&mut self.buffer);
            let label = hidden_speaker(&rest).map(|k| self.label(k));
            self.frames.push(label);
        }
        let last = self.frames.last().copied().flatten();
        self.frames.extend(std::iter::repeat_n(last, extra));
        Ok(self.commit(self.frames.len()))
    }

    fn worker_pid(&self) -> Option<u32> {
        Some(40_000 + self.number as u32)
    }
}

/// What a [`FakeStreaming`] did and saw.
#[derive(Default)]
pub struct FakeStreamState {
    pub sessions: Vec<StreamSession>,
    pub pushes: usize,
    /// Pushes of sessions that label voices, counted from 1 over those sessions.
    pub labelled_pushes: usize,
    /// Those pushes that drop the connection.
    pub fail_on: Vec<usize>,
    /// This many `end` calls of sessions that label voices drop the connection first.
    pub fail_ends: usize,
    /// Segments carry `start` and `end`.
    pub timed: bool,
    /// The first session that labels voices never answers, as a provider that fell behind.
    pub mute_first: bool,
    /// No session that labels voices ever answers, nor finishes.
    pub mute_all: bool,
    /// Every push of a session that labels voices drops the connection.
    pub fail_all: bool,
    /// Sessions that label voices answer one event at a time, at most one per this long, as a
    /// provider that fell behind and catches up.
    pub slow_answers: Option<Duration>,
    /// Sessions that don't label voices send each word and each space before it as a delta of
    /// its own, as Mistral's realtime model can.
    pub spaced_deltas: bool,
    /// Sessions that label voices answer, also for the words they hear last, but never finish.
    pub never_done: bool,
    /// Each session that labels voices sends at most this many events; one that has more to say
    /// stops answering and never finishes, as a provider that drops partway through.
    pub answers_per_session: Option<usize>,
    /// Sessions that label voices answer nothing until the audio ended, so every answer comes
    /// while Voice waits for the session to finish.
    pub answers_after_end: bool,
}

/// Mistral's realtime stream without a network: one segment per burst of a hidden speaker, sent
/// when the burst ends. With `diarize`, a segment names its voice `s<session>-<n>`, or after a
/// reference that holds that voice; without, segments are text deltas with their own spacing.
#[derive(Clone, Default)]
pub struct FakeStreaming {
    pub state: Arc<Mutex<FakeStreamState>>,
}

impl FakeStreaming {
    pub fn state(&self) -> MutexGuard<'_, FakeStreamState> {
        self.state.lock().unwrap()
    }
}

impl StreamingSpeech for FakeStreaming {
    fn connect(&self, session: &StreamSession) -> Result<Box<dyn SpeechStream>, ProviderError> {
        let mut state = self.state();
        state.sessions.push(session.clone());
        let mut names = HashMap::new();
        for (name, wav) in &session.references {
            assert_eq!(&wav[..4], b"RIFF", "a reference is a WAV");
            let pcm: Vec<i16> = wav[44..]
                .chunks_exact(2)
                .map(|b| i16::from_le_bytes([b[0], b[1]]))
                .collect();
            if let Some(k) = hidden_speaker(&pcm) {
                names.insert(k, name.clone());
            }
        }
        let labelling = state.sessions.iter().filter(|s| s.diarize).count();
        Ok(Box::new(FakeStream {
            state: self.state.clone(),
            number: state.sessions.len(),
            diarize: session.diarize,
            timed: state.timed,
            mute: session.diarize && (state.mute_all || (state.mute_first && labelling == 1)),
            slow: state.slow_answers.filter(|_| session.diarize),
            spaced: state.spaced_deltas && !session.diarize,
            never_done: state.never_done && session.diarize,
            limit: state.answers_per_session.filter(|_| session.diarize),
            sent: 0,
            hold: state.answers_after_end && session.diarize,
            ended: false,
            released: Instant::now(),
            names,
            heard: 0,
            position: 0,
            burst: None,
            events: Vec::new(),
        }))
    }
}

struct FakeStream {
    state: Arc<Mutex<FakeStreamState>>,
    number: usize,
    diarize: bool,
    timed: bool,
    /// Never answers.
    mute: bool,
    /// One answer per this long.
    slow: Option<Duration>,
    /// Words and the spaces before them as deltas of their own.
    spaced: bool,
    /// `end` answers but sends no `Done`.
    never_done: bool,
    /// At most this many events in this session.
    limit: Option<usize>,
    /// Events sent so far.
    sent: usize,
    /// Answers nothing until `end`.
    hold: bool,
    ended: bool,
    released: Instant,
    names: HashMap<usize, String>,
    heard: usize,
    /// Stream samples so far.
    position: u64,
    /// The burst going on: hidden speaker and its first stream sample.
    burst: Option<(usize, u64)>,
    events: Vec<StreamEvent>,
}

impl FakeStream {
    fn end_burst(&mut self) {
        let Some((k, start)) = self.burst.take() else {
            return;
        };
        let speaker = if self.diarize {
            if !self.names.contains_key(&k) {
                self.heard += 1;
                let name = format!("s{}-{}", self.number, self.heard);
                self.names.insert(k, name);
            }
            Some(self.names[&k].clone())
        } else {
            None
        };
        let seconds = |s: u64| s as f64 / RATE as f64;
        // A word per 350 ms, so a segment without times gets about the burst's length.
        let words = ((self.position - start) / (RATE as u64 * 350 / 1000)).max(1);
        let word = format!("w{}", start / 16);
        if self.spaced {
            for _ in 0..words {
                for text in [" ".to_owned(), word.clone()] {
                    self.events.push(StreamEvent::Segment {
                        text,
                        speaker: None,
                        start: self.timed.then(|| seconds(start)),
                        end: self.timed.then(|| seconds(self.position)),
                    });
                }
            }
            return;
        }
        let text = vec![word; words as usize].join(" ");
        self.events.push(StreamEvent::Segment {
            text: if self.diarize {
                text
            } else {
                format!(" {text}")
            },
            speaker,
            start: self.timed.then(|| seconds(start)),
            end: self.timed.then(|| seconds(self.position)),
        });
    }
}

impl SpeechStream for FakeStream {
    fn push(&mut self, pcm: &[i16]) -> Result<(), ProviderError> {
        {
            let mut state = self.state.lock().unwrap();
            state.pushes += 1;
            if self.diarize {
                state.labelled_pushes += 1;
            }
            if self.diarize && (state.fail_all || state.fail_on.contains(&state.labelled_pushes)) {
                return Err(ProviderError::new(
                    ErrorKind::Network,
                    "The fake stream dropped the connection.",
                ));
            }
        }
        for frame in pcm.chunks(FRAME) {
            match (self.burst, hidden_speaker(frame)) {
                (Some((now, _)), Some(k)) if now == k => {}
                (_, Some(k)) => {
                    self.end_burst();
                    self.burst = Some((k, self.position));
                }
                (Some(_), None) => self.end_burst(),
                (None, None) => {}
            }
            self.position += frame.len() as u64;
        }
        Ok(())
    }

    fn poll(&mut self, _wait: Duration) -> Result<Vec<StreamEvent>, ProviderError> {
        if self.mute || (self.hold && !self.ended) {
            return Ok(Vec::new());
        }
        if let Some(gap) = self.slow {
            if self.events.is_empty() || self.released.elapsed() < gap {
                return Ok(Vec::new());
            }
            self.released = Instant::now();
            return Ok(vec![self.events.remove(0)]);
        }
        if let Some(limit) = self.limit {
            let n = self.events.len().min(limit.saturating_sub(self.sent));
            self.sent += n;
            return Ok(self.events.drain(..n).collect());
        }
        Ok(std::mem::take(&mut self.events))
    }

    fn end(&mut self) -> Result<(), ProviderError> {
        {
            let mut state = self.state.lock().unwrap();
            if self.diarize && state.fail_ends > 0 {
                state.fail_ends -= 1;
                return Err(ProviderError::new(
                    ErrorKind::Network,
                    "The fake stream dropped the connection while it finished.",
                ));
            }
        }
        self.end_burst();
        self.ended = true;
        if !self.never_done {
            self.events.push(StreamEvent::Done);
        }
        Ok(())
    }
}

fn seconds_of(samples: u64) -> f64 {
    samples as f64 / RATE as f64
}

/// One live session a [`FakeLive`] opened.
#[derive(Debug, Default)]
pub struct LiveSession {
    /// Each push: when it came, counted from the connect, and the samples of the session up to
    /// and with it.
    pub pushes: Vec<(Duration, u64)>,
    pub samples: u64,
    /// `end_of_stream` came.
    pub ended: bool,
    /// Pushes after `end_of_stream`, which pyannoteAI refuses.
    pub after_end: usize,
}

/// What a [`FakeLive`] does and saw.
#[derive(Default)]
pub struct LiveScript {
    pub sessions: Vec<LiveSession>,
    /// `connect` refuses with this kind.
    pub refuse: Option<ErrorKind>,
    /// Every push drops the connection from now on.
    pub fail_all: bool,
    /// A heartbeat comes every this many samples; 0 means every second.
    pub heartbeat_every: u64,
    /// Sessions send no speaker events, only heartbeats.
    pub mute: bool,
    /// The first session drops once it heard this many samples: pyannoteAI closes it without
    /// `end_of_stream`, or with `drop_with_error` sends an `error` event.
    pub drop_after: Option<u64>,
    pub drop_with_error: bool,
}

/// pyannoteAI's live service without a network: each session hears the hidden speakers of
/// [`voices`] by their loudness, names them `SPEAKER_00`, `SPEAKER_01` and so on in the order it
/// hears them, so every session names the same voices anew, and sends a start and an end for
/// each burst and a heartbeat every second of audio. After `end_of_stream` it closes.
#[derive(Clone, Default)]
pub struct FakeLive {
    pub script: Arc<Mutex<LiveScript>>,
}

impl FakeLive {
    pub fn with(f: impl FnOnce(&mut LiveScript)) -> FakeLive {
        let fake = FakeLive::default();
        f(&mut fake.script());
        fake
    }

    pub fn script(&self) -> MutexGuard<'_, LiveScript> {
        self.script.lock().unwrap()
    }

    pub fn connects(&self) -> usize {
        self.script().sessions.len()
    }

    /// Samples pushed over every session.
    pub fn pushed(&self) -> u64 {
        self.script().sessions.iter().map(|s| s.samples).sum()
    }
}

impl LiveCloudDiarizer for FakeLive {
    fn connect(&self) -> Result<Box<dyn LiveCloudStream>, ProviderError> {
        let mut script = self.script();
        if let Some(kind) = script.refuse {
            return Err(ProviderError::new(kind, "The fake pyannoteAI refused."));
        }
        script.sessions.push(LiveSession::default());
        let every = match script.heartbeat_every {
            0 => RATE as u64,
            n => n,
        };
        let first = script.sessions.len() == 1;
        Ok(Box::new(FakeLiveStream {
            script: self.script.clone(),
            index: script.sessions.len() - 1,
            started: Instant::now(),
            every,
            next_beat: every,
            mute: script.mute,
            position: 0,
            burst: None,
            labels: HashMap::new(),
            events: Vec::new(),
            ended: false,
            closed: false,
            drop_after: script.drop_after.filter(|_| first),
            drop_with_error: script.drop_with_error,
            dropped: false,
        }))
    }
}

struct FakeLiveStream {
    script: Arc<Mutex<LiveScript>>,
    index: usize,
    started: Instant,
    every: u64,
    next_beat: u64,
    mute: bool,
    /// Samples heard so far.
    position: u64,
    /// The hidden speaker talking now.
    burst: Option<usize>,
    labels: HashMap<usize, String>,
    events: Vec<LiveDiarEvent>,
    ended: bool,
    closed: bool,
    drop_after: Option<u64>,
    drop_with_error: bool,
    /// The session dropped: pushes fail, and polls give its last events, then the drop.
    dropped: bool,
}

impl FakeLiveStream {
    fn label(&mut self, hidden: usize) -> String {
        let n = self.labels.len();
        self.labels
            .entry(hidden)
            .or_insert_with(|| format!("SPEAKER_{n:02}"))
            .clone()
    }

    fn end_burst(&mut self) {
        let Some(k) = self.burst.take() else {
            return;
        };
        let speaker = self.label(k);
        if !self.mute {
            self.events.push(LiveDiarEvent::SpeakerEnd {
                timestamp_s: seconds_of(self.position),
                speaker,
            });
        }
    }

    fn beat(&mut self) {
        self.events.push(LiveDiarEvent::Heartbeat {
            stream_duration_s: seconds_of(self.position),
            last_predicted_s: seconds_of(self.position),
        });
    }
}

impl LiveCloudStream for FakeLiveStream {
    fn push(&mut self, pcm: &[i16]) -> Result<(), ProviderError> {
        if self.dropped {
            return Err(ProviderError::new(
                ErrorKind::Network,
                "The fake pyannoteAI dropped the session.",
            ));
        }
        {
            let mut script = self.script.lock().unwrap();
            let fail = script.fail_all;
            let session = &mut script.sessions[self.index];
            if session.ended {
                session.after_end += 1;
                return Err(ProviderError::provider(
                    "The live stream to the fake pyannoteAI already ended.",
                ));
            }
            session.samples += pcm.len() as u64;
            let samples = session.samples;
            session.pushes.push((self.started.elapsed(), samples));
            if fail {
                return Err(ProviderError::new(
                    ErrorKind::Network,
                    "The fake live stream dropped the connection.",
                ));
            }
        }
        for frame in pcm.chunks(FRAME) {
            match (self.burst, hidden_speaker(frame)) {
                (Some(now), Some(k)) if now == k => {}
                (_, Some(k)) => {
                    self.end_burst();
                    let speaker = self.label(k);
                    if !self.mute {
                        self.events.push(LiveDiarEvent::SpeakerStart {
                            timestamp_s: seconds_of(self.position),
                            speaker,
                        });
                    }
                    self.burst = Some(k);
                }
                (Some(_), None) => self.end_burst(),
                (None, None) => {}
            }
            self.position += frame.len() as u64;
            if self.position >= self.next_beat {
                self.beat();
                self.next_beat += self.every;
            }
        }
        if self.drop_after.is_some_and(|n| self.position >= n) {
            self.dropped = true;
        }
        Ok(())
    }

    fn poll(&mut self, _wait: Duration) -> Result<Vec<LiveDiarEvent>, ProviderError> {
        let mut events = std::mem::take(&mut self.events);
        if self.dropped {
            // The events before the drop come first, as from the real service.
            if self.drop_with_error && events.is_empty() {
                return Err(ProviderError::provider(
                    "pyannoteAI's live diarization failed: the fake dropped the session.",
                ));
            }
            if !self.drop_with_error && !self.closed {
                events.push(LiveDiarEvent::Closed);
                self.closed = true;
            }
            return Ok(events);
        }
        if self.ended && !self.closed {
            events.push(LiveDiarEvent::Closed);
            self.closed = true;
        }
        Ok(events)
    }

    fn end(&mut self) -> Result<(), ProviderError> {
        self.end_burst();
        self.beat();
        self.ended = true;
        self.script.lock().unwrap().sessions[self.index].ended = true;
        Ok(())
    }
}

/// What a [`FakeBatch`] does and saw.
#[derive(Default)]
pub struct BatchScript {
    /// The samples of each WAV file it got, and where the file was.
    pub files: Vec<(PathBuf, Vec<i16>)>,
    /// Hidden speakers it hears as another: `(a, b)` hears `a` as `b`, as a model that takes two
    /// voices for one.
    pub merge: Vec<(usize, usize)>,
    /// Hidden speakers it doesn't hear at all, as a model that takes a quiet voice for silence.
    pub silent: Vec<usize>,
    /// Every job fails with this.
    pub fail: Option<ProviderError>,
    /// Set while the job runs, as a quit would set the stop flag.
    pub stop_during_job: Option<Arc<AtomicBool>>,
    pub stages: Vec<BatchStage>,
}

/// pyannoteAI's post-meeting jobs without a network: it reads the WAV file it gets, hears the
/// hidden speakers of [`voices`] in it by their loudness and returns one turn per burst, in
/// seconds of the file, under `SPEAKER_00`, `SPEAKER_01` and so on in the order it hears them.
#[derive(Clone, Default)]
pub struct FakeBatch {
    pub script: Arc<Mutex<BatchScript>>,
}

impl FakeBatch {
    pub fn with(f: impl FnOnce(&mut BatchScript)) -> FakeBatch {
        let fake = FakeBatch::default();
        f(&mut fake.script());
        fake
    }

    pub fn script(&self) -> MutexGuard<'_, BatchScript> {
        self.script.lock().unwrap()
    }

    pub fn calls(&self) -> usize {
        self.script().files.len()
    }
}

/// The bursts of hidden speakers in `pcm`: `(hidden speaker, first sample, past the last)`.
pub fn bursts(pcm: &[i16]) -> Vec<(usize, u64, u64)> {
    let mut out: Vec<(usize, u64, u64)> = Vec::new();
    let mut burst: Option<(usize, u64)> = None;
    let mut at = 0u64;
    for frame in pcm.chunks(FRAME) {
        let heard = hidden_speaker(frame);
        match (burst, heard) {
            (Some((now, _)), Some(k)) if now == k => {}
            (current, heard) => {
                if let Some((k, start)) = current {
                    out.push((k, start, at));
                }
                burst = heard.map(|k| (k, at));
            }
        }
        at += frame.len() as u64;
    }
    if let Some((k, start)) = burst {
        out.push((k, start, at));
    }
    out
}

impl BatchDiarizer for FakeBatch {
    fn model(&self) -> String {
        "precision-3".into()
    }

    fn diarize_wav(
        &self,
        wav: &Path,
        stop: &AtomicBool,
        progress: &mut dyn FnMut(BatchStage),
    ) -> Result<Vec<RawTurn>, ProviderError> {
        progress(BatchStage::Uploading);
        let (pcm, rate) = voice_audio::read_wav_i16(wav).expect("the WAV file reads");
        assert_eq!(rate, RATE as u32);
        let (merge, silent, fail, stopper) = {
            let mut script = self.script();
            script.files.push((wav.to_path_buf(), pcm.clone()));
            script.stages.push(BatchStage::Uploading);
            (
                script.merge.clone(),
                script.silent.clone(),
                script.fail.clone(),
                script.stop_during_job.clone(),
            )
        };
        progress(BatchStage::Running);
        self.script().stages.push(BatchStage::Running);
        if let Some(stopper) = stopper {
            stopper.store(true, Ordering::SeqCst);
        }
        if stop.load(Ordering::SeqCst) {
            return Err(ProviderError::provider(STOPPED_MESSAGE));
        }
        if let Some(error) = fail {
            return Err(error);
        }
        let mut labels: HashMap<usize, String> = HashMap::new();
        Ok(bursts(&pcm)
            .into_iter()
            .filter(|(k, _, _)| !silent.contains(k))
            .map(|(k, start, end)| {
                let k = merge.iter().find(|(a, _)| *a == k).map_or(k, |(_, b)| *b);
                let n = labels.len();
                let speaker = labels
                    .entry(k)
                    .or_insert_with(|| format!("SPEAKER_{n:02}"))
                    .clone();
                RawTurn {
                    speaker,
                    start_s: seconds_of(start),
                    end_s: seconds_of(end),
                }
            })
            .collect())
    }
}
