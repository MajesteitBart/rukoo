//! Streams recorded call audio to pyannoteAI in 100 ms pieces, at most two seconds ahead of real
//! time; revoking consent closes the session at once. Turns and heartbeat positions map to meeting
//! time; heartbeats let the pipeline advance through silence. Pauses, gaps and one second without
//! audio close the session and its open turns; each new epoch gets fresh `call-N` ids. A failed
//! session retries from the settled position. Three failures in ten minutes, a refused key,
//! unusable settings or revoked consent stop live labels while recording continues.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use voice_core::speakers::pyannote::{LiveCloudDiarizer, LiveCloudStream, LiveDiarEvent, LIVE_CHUNK_SAMPLES};
use voice_core::{ErrorKind, ProviderError};
use voice_protocol::{MeetingState, Track};

use crate::library::MeetingDir;
use crate::pipeline::{has_open_segment, read_track, track_horizon, ConsentCheck, DRIFT_GAP};
use crate::reader::PER_MS;
use crate::speakers::clock::StreamClock;
use crate::speakers::follower::{open, FollowerHandle, FollowerShared, FollowerTiming, CLOUD_HEADROOM};
use crate::speakers::{Flow, LabelState, StreamError as Fail};
use crate::transcript::{LabelBatch, MapRow, Transcript, TurnRow, SETTLED_KEY};
use crate::watcher::TimelineWatcher;

/// The engine of a pyannoteAI epoch in `speaker_epochs`, and the label mode of its meetings.
pub(crate) const ENGINE: &str = "pyannote";
/// The Settings reason of labels whose sessions kept failing.
pub(crate) const STREAM_FAILED: &str = "stream";
/// How long a step waits for events while it has nothing to send.
const LISTEN: Duration = Duration::from_millis(20);
/// The longest a step waits for the pace to allow the next piece, so events come in meanwhile.
const PACE_WAIT: Duration = Duration::from_millis(100);
/// The longest one look for events of an ending session waits.
const DRAIN_STEP: Duration = Duration::from_millis(200);

// pyannoteAI buffers 5 s of audio: the headroom and one more piece stay below that.
const _: () = assert!(CLOUD_HEADROOM.as_millis() + 2 * (LIVE_CHUNK_SAMPLES as u128) / 16 < 5_000);

/// Starts pyannoteAI followers.
pub(crate) struct PyannoteFollower;

impl PyannoteFollower {
    /// Labels the call of `dir` with live sessions until the recording stopped and pyannoteAI heard
    /// every call sample. `shared` comes from [`FollowerShared::new`].
    pub(crate) fn start(
        dir: MeetingDir,
        diarizer: Arc<dyn LiveCloudDiarizer>,
        allowed: ConsentCheck,
        timing: FollowerTiming,
        shared: Arc<FollowerShared>,
    ) -> FollowerHandle {
        FollowerHandle::spawn(format!("pyannote-{}", dir.id()), shared, move |shared| {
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

impl Fail {
    /// The Settings reason when another session would fail the same way: a key pyannoteAI
    /// refused, or settings it can't use.
    fn lasting(&self) -> Option<&'static str> {
        match self {
            Fail::Provider(e) if e.kind == ErrorKind::Auth => Some("key"),
            Fail::Provider(e) if e.kind == ErrorKind::Config => Some("config"),
            _ => None,
        }
    }
}

/// How long a session open for `open_for` waits before its audio may reach `samples`: it stays
/// within `headroom` of real time at `speed`.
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

/// One live session, from `connect` to its close: when audio last went out (or it opened), the id
/// of each of pyannoteAI's labels and the next id's number, the open turns by label with their id
/// and meeting ms start, and whether `end_of_stream` went out and pyannoteAI closed it.
struct Session {
    stream: Box<dyn LiveCloudStream>,
    epoch: u64,
    clock: StreamClock,
    started: Instant,
    heard: Instant,
    ids: HashMap<String, String>,
    next: u64,
    open: HashMap<String, (String, u64)>,
    settled_ms: u64,
    ended: bool,
    closed: bool,
}

impl Session {
    /// Meeting ms of stream sample `at`: a start maps forward and an end back, as the Nemotron
    /// labeller maps them.
    fn meeting_ms(&self, at: u64, ending: bool) -> Option<u64> {
        let meeting = self.clock.at(at, ending).or_else(|| self.clock.at(at, !ending))?;
        Some(if ending { meeting.div_ceil(PER_MS) } else { meeting / PER_MS })
    }

    /// Moves the settled position to meeting ms `ms`, never back.
    fn settle_ms(&mut self, ms: u64, batch: &mut LabelBatch) {
        if ms > self.settled_ms {
            self.settled_ms = ms;
            batch.settled = Some(ms);
        }
    }

    fn settle(&mut self, at: u64, batch: &mut LabelBatch) {
        if let Some(meeting) = self.clock.at(at, true) {
            self.settle_ms(meeting / PER_MS, batch);
        }
    }

    fn id_for(&mut self, label: &str, batch: &mut LabelBatch) -> String {
        if let Some(id) = self.ids.get(label) {
            return id.clone();
        }
        let id = format!("call-{}", self.next);
        self.next += 1;
        batch.map.push(MapRow { epoch: self.epoch, label: label.to_owned(), speaker: id.clone(), how: "new".into() });
        self.ids.insert(label.to_owned(), id.clone());
        id
    }

    fn apply(&mut self, event: LiveDiarEvent, batch: &mut LabelBatch) {
        let sent = self.clock.sent();
        match event {
            LiveDiarEvent::SpeakerStart { timestamp_s, speaker } => {
                if self.open.contains_key(&speaker) {
                    return;
                }
                let Some(start) = self.meeting_ms(samples_of(timestamp_s, sent), false) else {
                    return;
                };
                let id = self.id_for(&speaker, batch);
                batch.turns.push(TurnRow { speaker: id.clone(), start, end: None, epoch: self.epoch });
                self.open.insert(speaker, (id, start));
            }
            LiveDiarEvent::SpeakerEnd { timestamp_s, speaker } => {
                let at = samples_of(timestamp_s, sent);
                if let Some((id, start)) = self.open.remove(&speaker) {
                    let end = self.meeting_ms(at, true).unwrap_or(start);
                    batch.turns.push(TurnRow { speaker: id, start, end: Some(end.max(start)), epoch: self.epoch });
                }
                self.settle(at, batch);
            }
            LiveDiarEvent::Heartbeat { last_predicted_s, .. } => self.settle(samples_of(last_predicted_s, sent), batch),
            LiveDiarEvent::Closed => self.closed = true,
        }
    }

    /// Ends every open turn at `at_ms`, which becomes the settled position: the session heard
    /// nothing after it.
    fn close(&mut self, at_ms: u64, batch: &mut LabelBatch) {
        let mut open: Vec<(String, u64)> = self.open.drain().map(|(_, turn)| turn).collect();
        open.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        for (id, start) in open {
            batch.turns.push(TurnRow { speaker: id, start, end: Some(at_ms.max(start)), epoch: self.epoch });
        }
        self.settle_ms(at_ms, batch);
    }
}

/// A follower's state: meeting samples sent so far or skipped as a gap, the sessions it opened, the
/// next epoch's reason when it isn't the usual one (`crash` after a failure), and the call's ids.
struct Ctx {
    dir: MeetingDir,
    diarizer: Arc<dyn LiveCloudDiarizer>,
    allowed: ConsentCheck,
    timing: FollowerTiming,
    shared: Arc<FollowerShared>,
    transcript: Transcript,
    watcher: TimelineWatcher,
    lengths: HashMap<(String, u64), u64>,
    fed: u64,
    session: Option<Session>,
    sessions: u32,
    reason: Option<&'static str>,
    known: HashSet<String>,
}

impl Ctx {
    fn run(&mut self) {
        let settled = self.transcript.meta_u64(SETTLED_KEY).ok().flatten().unwrap_or(0);
        if settled > 0 {
            self.shared.set_settled(settled);
        }
        // A session of an earlier run ends at the settled position, and this one hears the audio
        // after it again. The first connect closes the turns again if this write fails.
        {
            let Some(_writing) = self.shared.writing() else {
                return;
            };
            if let Err(e) = self.transcript.close_open_turns(settled) {
                self.shared.note_error(format!("the transcript store failed: {e}"));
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
                self.shared.note_error(format!("the timeline can't be read: {e}"));
                self.shared.sleep(self.timing.poll);
                continue;
            }
            if let Err(why) = (self.allowed)() {
                // No audio leaves after the user took the agreement back, not even the rest of a
                // piece: the session goes before anything else is sent.
                self.session = None;
                eprintln!("voice-meetings: {}: pyannoteAI's speaker labels stopped: {why}", self.dir.id());
                if self.resume() {
                    self.shared.fail("consent", why);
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
                    let lasting = fail.lasting();
                    let message = fail.into_message("pyannoteAI's live speaker labels failed.");
                    eprintln!("voice-meetings: {}: pyannoteAI's speaker labels stopped: {message}", self.dir.id());
                    if !self.resume() {
                        return;
                    }
                    if let Some(reason) = lasting {
                        self.shared.fail(reason, message);
                        return;
                    }
                    let now = Instant::now();
                    let Some(wait) = self.timing.retry_after(&mut failures, now) else {
                        self.shared.fail(STREAM_FAILED, message);
                        return;
                    };
                    self.shared.note_error(message);
                    self.shared.set_state(LabelState::Restarting);
                    retry_at = Some(now + wait);
                    self.reason = Some("crash");
                }
            }
        }
    }

    /// Drops the session. The next one hears everything after the settled position again, so the
    /// open turns end there. False when the follower was asked to stop.
    fn resume(&mut self) -> bool {
        self.session = None;
        let Some(_writing) = self.shared.writing() else {
            return false;
        };
        let settled = self.transcript.meta_u64(SETTLED_KEY).ok().flatten().unwrap_or(0);
        // The next connect closes them again when this write fails.
        let _ = self.transcript.close_open_turns(settled);
        self.fed = settled * PER_MS;
        true
    }

    fn step(&mut self) -> Result<Flow, Fail> {
        let reader = read_track(self.dir.path(), Track::Call, self.watcher.mapper(), &mut self.lengths);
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
                self.shared.sleep(until.saturating_duration_since(Instant::now()));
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
            None if ((paused && !open) || self.fed + DRIFT_GAP <= horizon) && self.session.is_some() => {
                self.end_session(None)?;
                Ok(Flow::Busy)
            }
            None => self.wait_for_audio(),
        }
    }

    /// Everything recorded went out. A session that got no audio for `cloud_idle` ends; one that
    /// still waits takes its events.
    fn wait_for_audio(&mut self) -> Result<Flow, Fail> {
        let Some(session) = &self.session else {
            // Without a session the labels wait for audio, not for pyannoteAI. With one, only its
            // answers count as progress, so one that stops answering lets the stall guard go on.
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
        let Some(session) = &self.session else {
            return Duration::ZERO;
        };
        let timing = &self.timing;
        pace(session.clock.sent() + len, session.started.elapsed(), timing.cloud_speed, timing.cloud_headroom)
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
            None if self.transcript.epochs()?.iter().any(|e| e.track == Track::Call) => "restart",
            None => "start",
        };
        let epoch = self.transcript.open_epoch(Track::Call, ENGINE, self.fed / PER_MS, reason)?;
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
            let message = "pyannoteAI closed the live stream before it finished.";
            return Err(Fail::Provider(ProviderError::new(ErrorKind::Network, message)));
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
        self.known.extend(batch.map.iter().map(|row| row.speaker.clone()));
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
        let audio_end = session.clock.at(session.clock.sent(), true).map(|m| m.div_ceil(PER_MS));
        let end = finish.or(audio_end).unwrap_or(session.settled_ms);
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
        self.record(LabelBatch { settled: Some(end_ms), finished: true, ..LabelBatch::default() })
    }
}
