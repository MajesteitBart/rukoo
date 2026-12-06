//! The pyannoteAI follower: one thread per meeting whose call pyannoteAI's live service labels.
//!
//! It reads the recorded call by meeting time, as the Nemotron follower does, and streams it to a
//! live session in 100 ms pieces: at real time and at most 2 s ahead of it, so the 5 s of audio
//! pyannoteAI buffers never fills, also while a new session catches up on what was recorded
//! before it. Audio goes out only while the meeting's consent check allows it; a consent taken
//! back drops the session at once and stops labels for the meeting.
//!
//! What comes back are speaker starts and ends in seconds of the session, and heartbeats that say
//! how far pyannoteAI predicted. The session's stream clock maps them to meeting time, and they go
//! into `transcript.db` as turns and as the settled position, which the pipeline cuts call windows
//! up to. A heartbeat moves the settled position through silence too, so the windows never wait
//! for someone to speak.
//!
//! A session ends at a pause, at a gap in the call and when no audio came for a second: it sends
//! `end_of_stream`, takes its last events and closes its open turns where its audio ended. The
//! next audio opens a new session, a new epoch. pyannoteAI names the voices of each session
//! anew, so a new session's voices get new `call-N` ids after every id the meeting gave out, and
//! an id never goes to another voice. A session that fails is replaced, as a Nemotron stream is,
//! and hears the audio after the settled position again; three failures in ten minutes, a key
//! pyannoteAI refuses, settings it can't use or a consent taken back stop labels for the meeting,
//! and recording and transcription go on as after a failed Nemotron follower.

use std::collections::{HashMap, HashSet};
use std::io;
use std::sync::Arc;
use std::time::{Duration, Instant};

use voice_core::speakers::pyannote::{
    LiveCloudDiarizer, LiveCloudStream, LiveDiarEvent, LIVE_CHUNK_SAMPLES,
};
use voice_core::{ErrorKind, ProviderError};
use voice_protocol::{MeetingState, Track};

use crate::library::MeetingDir;
use crate::pipeline::{has_open_segment, read_track, track_horizon, ConsentCheck, DRIFT_GAP};
use crate::reader::{TrackReader, PER_MS};
use crate::speakers::clock::StreamClock;
use crate::speakers::follower::{FollowerHandle, FollowerShared, FollowerTiming};
use crate::speakers::stream::open;
use crate::speakers::LabelState;
use crate::transcript::{LabelBatch, MapRow, Transcript, TurnRow, SETTLED_KEY};
use crate::watcher::TimelineWatcher;

/// The engine of a pyannoteAI epoch in `speaker_epochs`, and the label mode of its meetings.
pub(crate) const ENGINE: &str = "pyannote";
/// The Settings reasons of labels that stopped: sessions that kept failing, a consent taken back,
/// a key pyannoteAI refused and settings it can't use.
pub(crate) const STREAM_FAILED: &str = "stream";
pub(crate) const CONSENT: &str = "consent";
pub(crate) const KEY: &str = "key";
pub(crate) const CONFIG: &str = "config";
/// How long a step waits for events while it has nothing to send.
const LISTEN: Duration = Duration::from_millis(20);
/// The longest a step waits for the pace to allow the next piece, so events come in meanwhile.
const PACE_WAIT: Duration = Duration::from_millis(100);
/// The longest one look for events of an ending session waits.
const DRAIN_STEP: Duration = Duration::from_millis(200);

/// Starts pyannoteAI followers.
pub(crate) struct PyannoteFollower;

impl PyannoteFollower {
    /// Labels the call track of `dir` with live sessions from `diarizer` until the recording
    /// stopped and pyannoteAI heard every call sample. `shared` comes from
    /// [`FollowerShared::new`], so the pipeline can hold on to it before the thread runs.
    pub(crate) fn start(
        dir: MeetingDir,
        diarizer: Arc<dyn LiveCloudDiarizer>,
        allowed: ConsentCheck,
        timing: FollowerTiming,
        shared: Arc<FollowerShared>,
    ) -> FollowerHandle {
        let name = format!("pyannote-{}", dir.id());
        FollowerHandle::spawn(name, shared, move |shared| {
            let Some(transcript) = open(&dir, &shared, &timing) else {
                return;
            };
            let mut ctx = Ctx {
                watcher: TimelineWatcher::new(dir.path()),
                dir,
                diarizer,
                allowed,
                timing,
                shared,
                transcript,
                lengths: HashMap::new(),
                fed: 0,
                session: None,
                sessions: 0,
                reason: None,
                known: HashSet::new(),
            };
            ctx.run();
        })
    }
}

/// Why a step failed.
enum Fail {
    Provider(ProviderError),
    Store(String),
}

impl From<ProviderError> for Fail {
    fn from(e: ProviderError) -> Fail {
        Fail::Provider(e)
    }
}

impl From<rusqlite::Error> for Fail {
    fn from(e: rusqlite::Error) -> Fail {
        Fail::Store(format!("the transcript store failed: {e}"))
    }
}

impl From<io::Error> for Fail {
    fn from(e: io::Error) -> Fail {
        Fail::Store(format!("the meeting folder can't be read: {e}"))
    }
}

impl Fail {
    fn message(&self) -> String {
        match self {
            Fail::Provider(e) if e.message.trim().is_empty() => {
                "pyannoteAI's live speaker labels failed.".to_owned()
            }
            Fail::Provider(e) => e.message.clone(),
            Fail::Store(m) => m.clone(),
        }
    }

    /// The Settings reason when another session would fail the same way: a key pyannoteAI
    /// refused, or settings it can't use.
    fn lasting(&self) -> Option<&'static str> {
        match self {
            Fail::Provider(e) if e.kind == ErrorKind::Auth => Some(KEY),
            Fail::Provider(e) if e.kind == ErrorKind::Config => Some(CONFIG),
            _ => None,
        }
    }
}

enum Flow {
    /// Sent or stored something; look again at once.
    Busy,
    /// Nothing to do now.
    Idle,
    /// pyannoteAI labelled the whole call of the stopped meeting.
    Finished,
}

// pyannoteAI buffers 5 s of audio: the headroom and one more piece stay below that.
const _: () = assert!(
    crate::speakers::follower::CLOUD_HEADROOM.as_millis() + 2 * (LIVE_CHUNK_SAMPLES as u128) / 16
        < 5_000
);

/// How long a session that has been open for `open_for` waits before its audio may reach
/// `samples`: it stays within `headroom` of real time at `speed`.
fn pace(samples: u64, open_for: Duration, speed: f64, headroom: Duration) -> Duration {
    let audio = samples as f64 / 16_000.0;
    let due = (audio - headroom.as_secs_f64()) / speed.max(0.01);
    let open_for = open_for.as_secs_f64();
    if due <= open_for {
        Duration::ZERO
    } else {
        Duration::from_secs_f64(due - open_for)
    }
}

/// Samples at 16 kHz of `seconds` of a session, never past what it was sent.
fn samples_of(seconds: f64, sent: u64) -> u64 {
    if !seconds.is_finite() || seconds <= 0.0 {
        return 0;
    }
    ((seconds * 16_000.0).round() as u64).min(sent)
}

/// One live session, from `connect` to its close.
struct Session {
    stream: Box<dyn LiveCloudStream>,
    epoch: u64,
    clock: StreamClock,
    started: Instant,
    /// When audio last went out, or the session opened.
    heard: Instant,
    /// pyannoteAI's label of each voice in this session and the id it got.
    ids: HashMap<String, String>,
    /// The number of the next new id.
    next: u64,
    /// The turns that started and haven't ended, by label: their id and start in meeting ms.
    open: HashMap<String, (String, u64)>,
    settled_ms: u64,
    /// `end_of_stream` went out.
    ended: bool,
    /// pyannoteAI closed the session.
    closed: bool,
}

impl Session {
    /// Meeting ms of stream sample `at`: a start maps forward and an end back, as the Nemotron
    /// labeller maps them.
    fn meeting_ms(&self, at: u64, ending: bool) -> Option<u64> {
        let meeting = self
            .clock
            .at(at, ending)
            .or_else(|| self.clock.at(at, !ending))?;
        Some(if ending {
            meeting.div_ceil(PER_MS)
        } else {
            meeting / PER_MS
        })
    }

    /// Moves the settled position to stream sample `at`, never back.
    fn settle(&mut self, at: u64, batch: &mut LabelBatch) {
        if let Some(meeting) = self.clock.at(at, true) {
            let ms = meeting / PER_MS;
            if ms > self.settled_ms {
                self.settled_ms = ms;
                batch.settled = Some(ms);
            }
        }
    }

    fn id_for(&mut self, label: &str, batch: &mut LabelBatch) -> String {
        if let Some(id) = self.ids.get(label) {
            return id.clone();
        }
        let id = format!("call-{}", self.next);
        self.next += 1;
        batch.map.push(MapRow {
            epoch: self.epoch,
            label: label.to_owned(),
            speaker: id.clone(),
            how: "new".into(),
        });
        self.ids.insert(label.to_owned(), id.clone());
        id
    }

    /// Takes one event into `batch`.
    fn apply(&mut self, event: LiveDiarEvent, batch: &mut LabelBatch) {
        let sent = self.clock.sent();
        match event {
            LiveDiarEvent::SpeakerStart {
                timestamp_s,
                speaker,
            } => {
                if self.open.contains_key(&speaker) {
                    return;
                }
                let Some(start) = self.meeting_ms(samples_of(timestamp_s, sent), false) else {
                    return;
                };
                let id = self.id_for(&speaker, batch);
                batch.turns.push(TurnRow {
                    speaker: id.clone(),
                    start,
                    end: None,
                    epoch: self.epoch,
                });
                self.open.insert(speaker, (id, start));
            }
            LiveDiarEvent::SpeakerEnd {
                timestamp_s,
                speaker,
            } => {
                let at = samples_of(timestamp_s, sent);
                if let Some((id, start)) = self.open.remove(&speaker) {
                    let end = self.meeting_ms(at, true).unwrap_or(start);
                    batch.turns.push(TurnRow {
                        speaker: id,
                        start,
                        end: Some(end.max(start)),
                        epoch: self.epoch,
                    });
                }
                self.settle(at, batch);
            }
            LiveDiarEvent::Heartbeat {
                last_predicted_s, ..
            } => self.settle(samples_of(last_predicted_s, sent), batch),
            LiveDiarEvent::Closed => self.closed = true,
        }
    }

    /// Ends every open turn at `at_ms`, which becomes the settled position: the session heard
    /// nothing after it.
    fn close(&mut self, at_ms: u64, batch: &mut LabelBatch) {
        let mut open: Vec<(String, u64)> = self.open.drain().map(|(_, turn)| turn).collect();
        open.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        for (id, start) in open {
            batch.turns.push(TurnRow {
                speaker: id,
                start,
                end: Some(at_ms.max(start)),
                epoch: self.epoch,
            });
        }
        if at_ms > self.settled_ms {
            self.settled_ms = at_ms;
            batch.settled = Some(at_ms);
        }
    }

    /// Meeting ms where the audio sent so far ends.
    fn end_ms(&self) -> Option<u64> {
        self.clock
            .at(self.clock.sent(), true)
            .map(|m| m.div_ceil(PER_MS))
    }
}

struct Ctx {
    dir: MeetingDir,
    diarizer: Arc<dyn LiveCloudDiarizer>,
    allowed: ConsentCheck,
    timing: FollowerTiming,
    shared: Arc<FollowerShared>,
    transcript: Transcript,
    watcher: TimelineWatcher,
    lengths: HashMap<(String, u64), u64>,
    /// Meeting samples sent so far, or skipped as a gap.
    fed: u64,
    session: Option<Session>,
    /// Sessions this follower opened.
    sessions: u32,
    /// The reason of the next epoch when it isn't the usual one: `crash` after a failure.
    reason: Option<&'static str>,
    /// The ids the meeting's call has, for the status.
    known: HashSet<String>,
}

impl Ctx {
    fn run(&mut self) {
        let settled = self
            .transcript
            .meta_u64(SETTLED_KEY)
            .ok()
            .flatten()
            .unwrap_or(0);
        if settled > 0 {
            self.shared.set_settled(settled);
        }
        // A session of an earlier run ends at the settled position, and this one hears the
        // audio after it again. The first connect closes the turns again if this write fails.
        {
            let Some(_writing) = self.shared.writing() else {
                return;
            };
            if let Err(e) = self.transcript.close_open_turns(settled) {
                self.shared
                    .note_error(format!("the transcript store failed: {e}"));
            }
        }
        self.fed = settled * PER_MS;
        if let Ok(turns) = self.transcript.turns(Track::Call, 0, u64::MAX) {
            self.known = turns.into_iter().map(|t| t.speaker).collect();
        }
        let speakers = self.known.len() as u32;
        self.shared.update(|s| s.speakers = speakers);

        let mut failures: Vec<Instant> = Vec::new();
        let mut retry_at: Option<Instant> = None;
        loop {
            if self.shared.stopping() || !self.dir.path().is_dir() {
                return;
            }
            if let Err(e) = self.watcher.poll() {
                self.shared
                    .note_error(format!("the timeline can't be read: {e}"));
                self.shared.sleep(self.timing.poll);
                continue;
            }
            if let Err(why) = (self.allowed)() {
                // No audio leaves after the user took the agreement back, not even the rest of
                // a piece: the session goes before anything else is sent.
                self.session = None;
                eprintln!(
                    "voice-meetings: {}: pyannoteAI's speaker labels stopped: {why}",
                    self.dir.id()
                );
                if self.resume() {
                    self.shared.fail(CONSENT, why);
                }
                return;
            }
            if retry_at.is_some_and(|t| Instant::now() < t) {
                self.shared.sleep(self.timing.poll);
                continue;
            }
            retry_at = None;
            match self.step() {
                Ok(Flow::Finished) => {
                    self.shared.set_state(LabelState::Finished);
                    return;
                }
                Ok(Flow::Busy) => {}
                Ok(Flow::Idle) => {
                    self.shared.sleep(self.timing.poll);
                }
                // A follower that was replaced leaves the store to the new one.
                Err(_) if self.shared.stopping() => return,
                Err(fail) => {
                    let message = fail.message();
                    eprintln!(
                        "voice-meetings: {}: pyannoteAI's speaker labels stopped: {message}",
                        self.dir.id()
                    );
                    if !self.resume() {
                        return;
                    }
                    if let Some(reason) = fail.lasting() {
                        self.shared.fail(reason, message);
                        return;
                    }
                    let now = Instant::now();
                    failures.push(now);
                    failures.retain(|t| now.duration_since(*t) < self.timing.failure_window);
                    if failures.len() as u32 >= self.timing.max_failures {
                        self.shared.fail(STREAM_FAILED, message);
                        return;
                    }
                    self.shared.note_error(message);
                    self.shared.set_state(LabelState::Restarting);
                    let backoff = &self.timing.backoff;
                    let wait = backoff
                        .get(failures.len() - 1)
                        .or(backoff.last())
                        .copied()
                        .unwrap_or_default();
                    retry_at = Some(now + wait);
                    self.reason = Some("crash");
                }
            }
        }
    }

    /// Drops the session. The next one hears everything after the settled position again, so
    /// the turns past it go and the open ones end there. False when the follower was asked to
    /// stop.
    fn resume(&mut self) -> bool {
        self.session = None;
        let Some(_writing) = self.shared.writing() else {
            return false;
        };
        let settled = self
            .transcript
            .meta_u64(SETTLED_KEY)
            .ok()
            .flatten()
            .unwrap_or(0);
        // The next connect closes them again when this write fails.
        let _ = self.transcript.close_open_turns(settled);
        self.fed = settled * PER_MS;
        true
    }

    fn reader(&mut self) -> TrackReader {
        read_track(
            self.dir.path(),
            Track::Call,
            self.watcher.mapper(),
            &mut self.lengths,
        )
    }

    fn step(&mut self) -> Result<Flow, Fail> {
        let reader = self.reader();
        let mapper = self.watcher.mapper();
        let stopped = mapper.stop().is_some();
        let paused = mapper.state() == Some(MeetingState::Paused);
        let open = has_open_segment(mapper, Track::Call);
        let horizon = track_horizon(mapper, Track::Call, &reader, stopped);

        if reader.covered(self.fed) {
            let chunk = LIVE_CHUNK_SAMPLES as u64;
            let span_end = reader.span_end(self.fed, 0).unwrap_or(self.fed);
            let len = (span_end - self.fed).min(chunk);
            let span_closed = stopped || !open || reader.next_audio(span_end).is_some();
            if len < chunk && !(span_closed && self.fed + len == span_end) {
                // The recorder appends every 100 to 200 ms.
                return self.wait_for_audio();
            }
            if self.session.is_none() {
                self.connect()?;
                return Ok(Flow::Busy);
            }
            let wait = self.pace(len).min(PACE_WAIT);
            if !wait.is_zero() {
                // Events that come meanwhile are taken; the rest of the wait is slept.
                let until = Instant::now() + wait;
                self.answers(wait)?;
                self.shared
                    .sleep(until.saturating_duration_since(Instant::now()));
                return Ok(Flow::Busy);
            }
            let pcm = reader.read(self.fed, self.fed + len)?;
            let session = self.session.as_mut().expect("connected");
            session.clock.append(self.fed, len);
            session.stream.push(&pcm)?;
            session.heard = Instant::now();
            self.fed += len;
            self.answers(Duration::ZERO)?;
            return Ok(Flow::Busy);
        }

        match reader.next_audio(self.fed) {
            Some(next) => {
                // A real gap ends the session; the audio after it opens the next.
                if next - self.fed >= DRIFT_GAP {
                    self.end_session(None)?;
                }
                self.fed = next;
                Ok(Flow::Busy)
            }
            None if stopped && self.fed >= reader.end() => {
                self.finish(reader.end().div_ceil(PER_MS))?;
                Ok(Flow::Finished)
            }
            None => {
                let settled_gap = (paused && !open) || self.fed + DRIFT_GAP <= horizon;
                if settled_gap && self.session.is_some() {
                    self.end_session(None)?;
                    return Ok(Flow::Busy);
                }
                self.wait_for_audio()
            }
        }
    }

    /// Everything recorded went out. A session that got no audio for `cloud_idle` ends; one that
    /// still waits takes its events.
    fn wait_for_audio(&mut self) -> Result<Flow, Fail> {
        let Some(session) = &self.session else {
            // Without a session the labels wait for audio, not for pyannoteAI. With one, only its
            // answers count as progress, so a session that stops answering lets the pipeline's
            // stall guard go on without it.
            self.shared.touch();
            return Ok(Flow::Idle);
        };
        if session.heard.elapsed() > self.timing.cloud_idle {
            self.end_session(None)?;
            return Ok(Flow::Busy);
        }
        self.answers(LISTEN)?;
        Ok(Flow::Idle)
    }

    /// How long until `len` more samples may go.
    fn pace(&self, len: u64) -> Duration {
        self.session.as_ref().map_or(Duration::ZERO, |session| {
            pace(
                session.clock.sent() + len,
                session.started.elapsed(),
                self.timing.cloud_speed,
                self.timing.cloud_headroom,
            )
        })
    }

    /// Opens a session where the audio waits, as a new epoch whose voices get new ids.
    fn connect(&mut self) -> Result<(), Fail> {
        let stream = self.diarizer.connect()?;
        // A follower that was replaced while it connected leaves the store to the new one.
        let Some(_writing) = self.shared.writing() else {
            return Ok(());
        };
        let settled = self.transcript.meta_u64(SETTLED_KEY)?.unwrap_or(0);
        self.transcript.close_open_turns(settled)?;
        let reason = match self.reason.take() {
            Some(reason) => reason,
            None if self.sessions > 0 => "reconnect",
            None if self
                .transcript
                .epochs()?
                .iter()
                .any(|e| e.track == Track::Call) =>
            {
                "restart"
            }
            None => "start",
        };
        let epoch = self
            .transcript
            .open_epoch(Track::Call, ENGINE, self.fed / PER_MS, reason)?;
        let next = self.transcript.highest_speaker_number()? + 1;
        self.sessions += 1;
        let now = Instant::now();
        self.session = Some(Session {
            stream,
            epoch,
            clock: StreamClock::new(),
            started: now,
            heard: now,
            ids: HashMap::new(),
            next,
            open: HashMap::new(),
            settled_ms: settled,
            ended: false,
            closed: false,
        });
        self.shared.update(|s| s.epoch = epoch);
        self.shared.set_state(LabelState::Listening);
        Ok(())
    }

    /// Stores what the session said so far, waiting at most `wait` for the first event.
    fn answers(&mut self, wait: Duration) -> Result<(), Fail> {
        let Some(session) = self.session.as_mut() else {
            return Ok(());
        };
        let events = session.stream.poll(wait)?;
        if events.is_empty() {
            return Ok(());
        }
        let mut batch = LabelBatch::default();
        for event in events {
            session.apply(event, &mut batch);
        }
        let dropped = session.closed && !session.ended;
        self.record(batch)?;
        if dropped {
            return Err(Fail::Provider(ProviderError::new(
                ErrorKind::Network,
                "pyannoteAI closed the live stream before it finished.",
            )));
        }
        Ok(())
    }

    fn record(&mut self, batch: LabelBatch) -> Result<(), Fail> {
        // A follower that was replaced while it waited leaves the store to the new one.
        let Some(_writing) = self.shared.writing() else {
            return Ok(());
        };
        if !batch.is_empty() {
            self.transcript.record_labels(&batch)?;
        }
        if let Some(settled) = batch.settled {
            self.shared.set_settled(settled);
        }
        self.known
            .extend(batch.map.iter().map(|row| row.speaker.clone()));
        let speakers = self.known.len() as u32;
        self.shared.update(|s| s.speakers = speakers);
        Ok(())
    }

    /// Ends the session: `end_of_stream`, its last events until pyannoteAI closes it or
    /// `cloud_drain` passes, and its open turns closed where its audio ended, or at `finish` for
    /// the end of the stopped meeting, which also marks the call labelled.
    fn end_session(&mut self, finish: Option<u64>) -> Result<(), Fail> {
        let Some(session) = self.session.as_mut() else {
            return Ok(());
        };
        if !session.closed && !session.ended {
            session.stream.end()?;
        }
        session.ended = true;
        let until = Instant::now() + self.timing.cloud_drain;
        while !self.session.as_ref().is_some_and(|s| s.closed) {
            if self.shared.stopping() {
                return Ok(());
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                eprintln!(
                    "voice-meetings: {}: pyannoteAI didn't close a live session within {} s; its last labels may be missing",
                    self.dir.id(),
                    self.timing.cloud_drain.as_secs()
                );
                break;
            }
            self.answers(left.min(DRAIN_STEP))?;
        }
        let Some(mut session) = self.session.take() else {
            return Ok(());
        };
        let end = finish
            .or_else(|| session.end_ms())
            .unwrap_or(session.settled_ms);
        let mut batch = LabelBatch::default();
        session.close(end, &mut batch);
        batch.finished = finish.is_some();
        self.record(batch)
    }

    /// The stopped meeting's call went out whole: the last session ends and the call is labelled
    /// up to `end_ms`, its end.
    fn finish(&mut self, end_ms: u64) -> Result<(), Fail> {
        self.shared.set_state(LabelState::CatchingUp);
        if self.session.is_some() {
            return self.end_session(Some(end_ms));
        }
        // The last session ended at a gap, or the call had no audio after the settled position.
        self.record(LabelBatch {
            settled: Some(end_ms),
            finished: true,
            ..LabelBatch::default()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Silent;

    impl LiveCloudStream for Silent {
        fn push(&mut self, _pcm: &[i16]) -> Result<(), ProviderError> {
            Ok(())
        }
        fn poll(&mut self, _wait: Duration) -> Result<Vec<LiveDiarEvent>, ProviderError> {
            Ok(Vec::new())
        }
        fn end(&mut self) -> Result<(), ProviderError> {
            Ok(())
        }
    }

    fn session(epoch: u64, next: u64, settled_ms: u64) -> Session {
        Session {
            stream: Box::new(Silent),
            epoch,
            clock: StreamClock::new(),
            started: Instant::now(),
            heard: Instant::now(),
            ids: HashMap::new(),
            next,
            open: HashMap::new(),
            settled_ms,
            ended: false,
            closed: false,
        }
    }

    fn start(t: f64, speaker: &str) -> LiveDiarEvent {
        LiveDiarEvent::SpeakerStart {
            timestamp_s: t,
            speaker: speaker.into(),
        }
    }

    fn end(t: f64, speaker: &str) -> LiveDiarEvent {
        LiveDiarEvent::SpeakerEnd {
            timestamp_s: t,
            speaker: speaker.into(),
        }
    }

    fn row(speaker: &str, start: u64, end: Option<u64>, epoch: u64) -> TurnRow {
        TurnRow {
            speaker: speaker.into(),
            start,
            end,
            epoch,
        }
    }

    #[test]
    fn events_map_through_the_clock_to_meeting_time_with_new_ids() {
        // 2 s of the call from 10 s, then 2 s from 30 s after a short jump: the session hears
        // 4 s.
        let mut s = session(3, 5, 10_000);
        s.clock.append(160_000, 32_000);
        s.clock.append(480_000, 32_000);
        let mut batch = LabelBatch::default();
        for event in [
            start(0.5, "SPEAKER_00"),
            start(1.0, "SPEAKER_01"),
            end(1.5, "SPEAKER_00"),
            // A start that is open already counts once.
            start(1.6, "SPEAKER_01"),
            end(2.5, "SPEAKER_01"),
            start(3.0, "SPEAKER_00"),
        ] {
            s.apply(event, &mut batch);
        }
        assert_eq!(
            batch.map,
            vec![
                MapRow {
                    epoch: 3,
                    label: "SPEAKER_00".into(),
                    speaker: "call-5".into(),
                    how: "new".into()
                },
                MapRow {
                    epoch: 3,
                    label: "SPEAKER_01".into(),
                    speaker: "call-6".into(),
                    how: "new".into()
                },
            ]
        );
        assert_eq!(
            batch.turns,
            vec![
                row("call-5", 10_500, None, 3),
                row("call-6", 11_000, None, 3),
                row("call-5", 10_500, Some(11_500), 3),
                // The end, 0.5 s into the second piece, is 30.5 s of the meeting.
                row("call-6", 11_000, Some(30_500), 3),
                row("call-5", 31_000, None, 3),
            ]
        );
        // The ends settle the meeting up to where they are.
        assert_eq!(batch.settled, Some(30_500));
        assert_eq!(s.next, 7);
    }

    #[test]
    fn heartbeats_settle_silence_and_never_move_back() {
        let mut s = session(1, 1, 0);
        s.clock.append(0, 64_000);
        let mut batch = LabelBatch::default();
        s.apply(
            LiveDiarEvent::Heartbeat {
                stream_duration_s: 2.0,
                last_predicted_s: 1.8,
            },
            &mut batch,
        );
        assert_eq!(batch.settled, Some(1_800));
        assert!(batch.turns.is_empty() && batch.map.is_empty());
        // An older prediction, and one past what was sent, which counts up to the audio's end.
        let mut later = LabelBatch::default();
        s.apply(
            LiveDiarEvent::Heartbeat {
                stream_duration_s: 2.0,
                last_predicted_s: 1.0,
            },
            &mut later,
        );
        assert_eq!(later.settled, None);
        s.apply(
            LiveDiarEvent::Heartbeat {
                stream_duration_s: 9.0,
                last_predicted_s: 9.0,
            },
            &mut later,
        );
        assert_eq!(later.settled, Some(4_000));
        assert!(!s.closed);
        s.apply(LiveDiarEvent::Closed, &mut later);
        assert!(s.closed);
    }

    #[test]
    fn a_session_that_ends_closes_its_open_turns_where_its_audio_ends() {
        let mut s = session(2, 1, 0);
        s.clock.append(16_000, 32_000);
        let mut batch = LabelBatch::default();
        s.apply(start(0.25, "A"), &mut batch);
        s.apply(start(1.0, "B"), &mut batch);
        assert_eq!(s.end_ms(), Some(3_000));
        let mut closing = LabelBatch::default();
        s.close(s.end_ms().unwrap(), &mut closing);
        assert_eq!(
            closing.turns,
            vec![
                row("call-1", 1_250, Some(3_000), 2),
                row("call-2", 2_000, Some(3_000), 2)
            ]
        );
        assert_eq!(closing.settled, Some(3_000));
        assert!(s.open.is_empty());
        // An end for a turn that was closed only settles.
        let mut late = LabelBatch::default();
        s.apply(end(1.9, "A"), &mut late);
        assert!(late.turns.is_empty());
    }

    #[test]
    fn the_pace_stays_within_the_headroom_of_real_time() {
        let second = Duration::from_secs(1);
        let two = Duration::from_secs(2);
        // The first 2 s may go at once.
        assert_eq!(pace(32_000, Duration::ZERO, 1.0, two), Duration::ZERO);
        // The next 100 ms waits 100 ms at real time, and a fifth of that at five times it.
        let wait = pace(33_600, Duration::ZERO, 1.0, two);
        assert!((wait.as_secs_f64() - 0.1).abs() < 1e-9, "{wait:?}");
        let fast = pace(33_600, Duration::ZERO, 5.0, two);
        assert!((fast.as_secs_f64() - 0.02).abs() < 1e-9, "{fast:?}");
        // After 10 s open, 12 s of audio may have gone, and not a piece more.
        assert_eq!(pace(192_000, 10 * second, 1.0, two), Duration::ZERO);
        assert!(pace(193_600, 10 * second, 1.0, two) > Duration::ZERO);
        // Audio far ahead of real time waits until real time reaches it.
        let caught_up = pace(16_000 * 60, 20 * second, 1.0, two);
        assert!(
            (caught_up.as_secs_f64() - 38.0).abs() < 1e-9,
            "{caught_up:?}"
        );
    }

    #[test]
    fn failures_that_would_repeat_name_their_reason() {
        let auth = Fail::Provider(ProviderError::new(ErrorKind::Auth, "no"));
        let config = Fail::Provider(ProviderError::config("bad"));
        let network = Fail::Provider(ProviderError::new(ErrorKind::Network, "down"));
        assert_eq!(auth.lasting(), Some(KEY));
        assert_eq!(config.lasting(), Some(CONFIG));
        assert_eq!(network.lasting(), None);
        assert_eq!(Fail::Store("disk".into()).lasting(), None);
        assert_eq!(
            Fail::Provider(ProviderError::provider(" ")).message(),
            "pyannoteAI's live speaker labels failed."
        );
        assert_eq!(samples_of(f64::NAN, 100), 0);
        assert_eq!(samples_of(-1.0, 100), 0);
        assert_eq!(samples_of(1.0, 100), 100);
    }
}
