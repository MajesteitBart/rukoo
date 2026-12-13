//! The recorder thread: the only writer of the timeline and the segments; others send it events.

use std::collections::BTreeMap;
use std::fmt::Display;
use std::fs;
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use voice_audio::{Resampler, SegmentWriter, SAMPLE_RATE};

use crate::clock::{self, wall_ms, MeetingClock, Stamp, HEARTBEAT};
use crate::control::{self, Command, Reply};
use crate::disk;
use crate::meeting::{self, RecorderFile};
use crate::opener::{self, Opener, Prepared};
use crate::silence::{self, SilenceCheck, Verdict};
use crate::source::{Backend, Failure, Opened, Sink, SourceSpec, StreamFlags};
use crate::syncer::Syncer;
use crate::timeline::{self, samples_to_ms, History, Line, TimelineWriter};
use crate::{token, ExitError, VERSION};

pub const DEFAULT_LIMIT_MS: u64 = 8 * 60 * 60 * 1000;
pub const DEFAULT_SEGMENT_MS: u64 = 30_000;
const SAMPLES_PER_MS: u64 = SAMPLE_RATE as u64 / 1000;
/// Pending audio goes to disk every tick, or sooner at this much, so an append is 100 to 200 ms.
const TICK: Duration = Duration::from_millis(100);
const APPEND_SAMPLES: usize = 2 * 1_600;
/// A healthy loopback track is padded once it trails the clock this much (Ownkey's PAD_THRESHOLD_SECONDS).
const PAD_THRESHOLD_MS: u64 = 500;
const RETRY: Duration = Duration::from_secs(1);
/// macOS tap retries back off to this: each try creates and destroys a tap and an aggregate device.
const TAP_RETRY_MAX: Duration = Duration::from_secs(30);
const DEFAULT_POLL: Duration = Duration::from_secs(2);
const SYNC: Duration = Duration::from_secs(5);
/// A microphone delivers blocks continuously, even of silence; one that stops is gone.
const STALL: Duration = Duration::from_secs(5);
/// A stream's next segment starts where the last ended, unless the device clock drifted this far.
const RESYNC_MS: u64 = 100;
/// About 20 s of 10 ms blocks from two tracks.
const EVENT_QUEUE: usize = 4_096;
/// An open slower than this marks the track lost until it opens, so the gap shows; the open goes on.
#[cfg(target_os = "macos")]
const OPEN_SLOW: Duration = Duration::from_secs(5);
pub const WAITING_FOR_TAP: &str = "Waiting for macOS to start recording system audio. It may be \
     asking whether Rukoo Voice may record it.";
#[cfg(target_os = "macos")]
const WAITING: &str = "The device is taking long to open.";
/// At most this many blocks that arrive before the recorder hears that their stream opened are kept.
#[cfg(target_os = "macos")]
const EARLY_BLOCKS: usize = 512;
const PLAYING_POLL: Duration = Duration::from_secs(1);
/// Heartbeats come every second, a tick later at most, so a longer gap means the thread was held up.
const LATE_HEARTBEAT_MS: u64 = 1_200;
/// A create, append or timeline write this slow holds up the heartbeats and is logged.
const SLOW_CALL: Duration = Duration::from_millis(100);
/// A tick this late without a slow call logged next to it means the thread didn't get the CPU.
const LATE_TICK: Duration = Duration::from_millis(300);

#[derive(Debug)]
pub struct RecordOptions {
    pub meeting: PathBuf,
    pub resume: bool,
    pub tracks: Vec<(String, SourceSpec)>,
    pub limit_ms: u64,
    /// Only tests change the segment length, the silence check's wait and the disk delays.
    pub segment_ms: u64,
    pub silence_ms: u64,
    pub sync_delay_ms: u64,
    pub create_delay_ms: u64,
}

pub(crate) enum Event {
    Audio {
        track: usize,
        generation: u64,
        at: Instant,
        data: Vec<f32>,
    },
    Failed {
        track: usize,
        generation: u64,
    },
    Command {
        command: Command,
        reply: Sender<Reply>,
        at: Instant,
    },
    #[cfg(target_os = "macos")]
    Opened {
        track: usize,
        generation: u64,
        result: Result<Opened, String>,
    },
}

/// A second between tries, except for a macOS process tap, which doubles it up to `TAP_RETRY_MAX`.
fn retry_after(tap: bool, failures: u32) -> Duration {
    if !tap {
        return RETRY;
    }
    RETRY.saturating_mul(1 << failures.saturating_sub(1).min(5)).min(TAP_RETRY_MAX)
}

fn failed<E: Display>(what: &'static str) -> impl FnOnce(E) -> ExitError {
    move |e| ExitError::failed(format!("{what}: {e}"))
}

pub fn record(opts: RecordOptions) -> Result<(), ExitError> {
    let dir = opts.meeting;
    if !dir.is_dir() {
        return Err(ExitError::usage(format!("meeting folder {} doesn't exist", dir.display())));
    }
    if meeting::live_recorder(&dir).is_some() {
        return Err(ExitError::busy());
    }
    raise_priority();
    disk::set_test_delay(opts.sync_delay_ms);
    disk::set_test_create_delay(opts.create_delay_ms);
    let lines = timeline::read(&meeting::timeline_path(&dir)).map_err(failed("can't read the timeline"))?;
    let history = History::from_lines(&lines);
    if !history.is_empty() && !opts.resume {
        return Err(ExitError::conflict("the meeting already has a recording; continue it with --resume"));
    }
    if history.stopped {
        return Err(ExitError::conflict("the meeting's recording has stopped; nothing can follow its stop line"));
    }
    let mut journal = Journal { writer: meeting::open_timeline(&dir)?, latest: 0 };
    for (name, _) in &opts.tracks {
        fs::create_dir_all(dir.join("audio").join(name)).map_err(failed("can't create the audio folder"))?;
    }
    // A resumed session first ends what the dead one left open and removes the empty file it made ahead.
    let resumed = !history.is_empty();
    let mut problems = Vec::new();
    let repaired = meeting::repair_segments(&dir, history.open_segments(), &mut problems);
    meeting::remove_unnamed_empty_segments(&dir, &history, &mut problems);
    for problem in problems {
        log(format_args!("previous session: {problem}"));
    }
    for s in history.open_segments() {
        let samples = repaired[&(s.track.clone(), s.seq)];
        let t = s.t + samples_to_ms(samples);
        journal.write(Line::SegmentEnd { t, track: s.track.clone(), seq: s.seq, samples });
    }
    let last_seen = history.last_seen(|s| repaired.get(&(s.track.clone(), s.seq)).copied().or(s.ended).unwrap_or(0));
    // The app that dictated read the microphone through a tap of the dead session.
    if let Some(since) = history.dictating {
        journal.write(Line::Dictation { t: last_seen.max(since), state: "end".into() });
    }
    let listener = control::bind().map_err(failed("can't open the control port"))?;
    let port = listener.local_addr().map_err(|e| ExitError::failed(e.to_string()))?.port();
    let token = token::new_token().map_err(|e| ExitError::failed(e.to_string()))?;
    let session = history.sessions + 1;
    // Slow disk work comes before the session starts; recorder.json waits under a temporary name.
    journal.sync();
    let file = RecorderFile { pid: std::process::id(), port, token: token.clone(), session, started_at: wall_ms() };
    let recorder_file = meeting::prepare_recorder_file(&dir, &file).map_err(failed("can't write recorder.json"))?;
    let (events, rx) = mpsc::sync_channel(EVENT_QUEUE);
    control::spawn(listener, token, events.clone()).map_err(failed("can't start the control thread"))?;
    let syncer = Syncer::start().map_err(failed("can't start the sync thread"))?;
    // Each track's first segment file is created on its own thread while the devices open.
    let mut openers = Vec::with_capacity(opts.tracks.len());
    for (name, _) in &opts.tracks {
        let seq = history.last_seq(name).max(meeting::highest_seq_on_disk(&dir, name));
        let mut opener = Opener::start(dir.clone(), name.clone()).map_err(failed("can't start the file thread"))?;
        opener.ask(seq + 1);
        openers.push((seq, opener));
    }
    let started = Stamp::now();
    let wall = started.wall;
    let start_t = if resumed {
        clock::resumed_start(history.first_wall.unwrap_or(wall), wall, history.latest_t.max(last_seen))
    } else {
        0
    };
    // Set up before the clock starts, so the devices open close to the start; synthetic faults count from here.
    let backend = Arc::new(Backend::prepare());
    let clock = MeetingClock::starting_at(start_t);
    // Read next to the clock's start, so another process can map its own moments onto `t`.
    let boot = clock::boot_100ns();
    let (t, pid, version, recorder) = (start_t, std::process::id(), timeline::FORMAT_VERSION, VERSION.into());
    journal.write(Line::Session { t, wall, boot, session, pid, resumed, version, recorder });
    if resumed {
        journal.write(Line::Crash { t: start_t, last_seen });
    }
    // The user paused before the previous recorder died; a restart must not record them.
    if history.paused {
        journal.write(Line::Pause { t: start_t });
    }
    // A client finds the recorder from here on, and the session line is there to read.
    recorder_file.publish().map_err(failed("can't write recorder.json"))?;
    let tracks = opts.tracks.into_iter().zip(openers).map(|((name, spec), (seq, opener))| Track {
        seq,
        opener,
        name,
        spec,
        generation: 0,
        state: State::Lost { error: String::new(), next_try: Instant::now() },
        device_id: None,
        segment: None,
        pending: Vec::new(),
        pending_end: start_t,
        covered_until: start_t,
        cover_from: None,
        taps: Vec::new(),
        silence: SilenceCheck::new(opts.silence_ms),
        playing: None,
        failures: 0,
        silence_us: 0,
    });
    let mut recorder = Recorder {
        dir,
        journal,
        syncer,
        clock,
        backend,
        events,
        tracks: tracks.collect(),
        paused: history.paused,
        dictating: false,
        last_mark: history.last_mark,
        limit_ms: opts.limit_ms,
        segment_samples: opts.segment_ms.max(1) * SAMPLES_PER_MS,
        heartbeat: (start_t, started),
        stop: None,
    };
    // On macOS devices open on their own threads, so the port answers even while a tap waits for its prompt.
    for i in 0..recorder.tracks.len() {
        #[cfg(target_os = "macos")]
        recorder.begin_open(i, false, recorder.clock.now());
        #[cfg(not(target_os = "macos"))]
        if let Err(error) = recorder.try_open(i, false) {
            recorder.mark_lost(i, error, recorder.clock.now());
        }
    }
    // The new session's lines go to disk now, without waiting for the first periodic sync.
    recorder.sync();
    recorder.run(rx);
    Ok(())
}

/// Above normal CPU priority on Windows, so a busy computer never delays a heartbeat or an append (#209).
#[cfg(windows)]
fn raise_priority() {
    use windows::Win32::System::Threading::{GetCurrentProcess, SetPriorityClass, ABOVE_NORMAL_PRIORITY_CLASS};
    // SAFETY: the pseudo-handle of the current process is always valid and needs no closing.
    if let Err(e) = unsafe { SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS) } {
        log(format_args!("can't raise the recorder's priority: {e}"));
    }
}

#[cfg(not(windows))]
fn raise_priority() {}

/// A panic inside an open (cpal, Core Audio) is a failed open, so the track retries.
#[cfg(target_os = "macos")]
fn catching(open: impl FnOnce() -> Result<Opened, String>) -> Result<Opened, String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(open)).unwrap_or_else(|panic| {
        let why = panic
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| panic.downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "no message".into());
        Err(format!("Opening the device failed: {why}"))
    })
}

/// A macOS process tap: opening one creates objects in the audio server.
fn is_tap(spec: &SourceSpec) -> bool {
    cfg!(target_os = "macos") && matches!(spec, SourceSpec::DefaultOutput | SourceSpec::Output(_))
}

pub(crate) fn log(message: impl Display) {
    let _ = writeln!(io::stderr(), "rukoo-voice-recorder: {message}");
}

/// The timeline. Write errors are logged and never stop the recording; `finalize` can complete it.
struct Journal {
    writer: TimelineWriter,
    /// The highest `t` written so far.
    latest: u64,
}

impl Journal {
    fn write(&mut self, line: Line) {
        if let Some(t) = line.t() {
            self.latest = self.latest.max(t);
        }
        let started = Instant::now();
        if let Err(e) = self.writer.write(&line) {
            log(format_args!("can't write the timeline: {e}"));
        }
        let took = started.elapsed();
        if took > SLOW_CALL {
            log(format_args!("t={}: writing the timeline took {} ms", self.latest, took.as_millis()));
        }
    }

    fn sync(&self) {
        if let Err(e) = self.writer.sync() {
            log(format_args!("can't sync the timeline: {e}"));
        }
    }
}

struct Track {
    name: String,
    spec: SourceSpec,
    /// Counts opened streams; events from an earlier stream are ignored.
    generation: u64,
    state: State,
    device_id: Option<String>,
    seq: u64,
    opener: Opener,
    segment: Option<Segment>,
    pending: Vec<i16>,
    /// Meeting time, by the clock, at which the last pending sample arrived.
    pending_end: u64,
    /// Where the track's last segment ended; a new one never starts before it.
    covered_until: u64,
    /// With no segment open, a healthy loopback track is padded from here.
    cover_from: Option<u64>,
    taps: Vec<SyncSender<Vec<u8>>>,
    silence: SilenceCheck,
    /// Whether another app played sound at the last poll, for the silence check.
    playing: Option<bool>,
    /// Failed opens in a row, for `retry_after`.
    failures: u32,
    /// Microseconds of audio the silence check hasn't counted yet.
    silence_us: u64,
}

enum State {
    Open(Box<Live>),
    /// Opening on a thread of its own until `Event::Opened`; macOS only.
    #[cfg(target_os = "macos")]
    Opening(Opening),
    Lost {
        error: String,
        next_try: Instant,
    },
}

#[cfg(target_os = "macos")]
struct Opening {
    /// When the open started, and its meeting time.
    since: Instant,
    at: u64,
    /// The track was without a device before; an open device is `reconnected` then.
    after_loss: bool,
    /// The open took longer than `OPEN_SLOW` and the timeline says the track has no device.
    waiting: Option<String>,
    flags: Arc<StreamFlags>,
    /// Blocks delivered before the recorder heard that the stream opened, for the track once open.
    early: Vec<(Instant, Vec<f32>)>,
}

struct Live {
    /// Dropped first, which stops the stream.
    opened: Opened,
    resampler: Resampler,
    flags: Arc<StreamFlags>,
    last_packet: Instant,
}

struct Segment {
    writer: SegmentWriter,
    seq: u64,
    t: u64,
}

impl Track {
    /// Where the track's audio ends, in samples since meeting time 0.
    fn covered_end(&self) -> Option<u64> {
        match (&self.segment, self.cover_from) {
            (Some(s), _) => Some(s.t * SAMPLES_PER_MS + s.writer.samples() + self.pending.len() as u64),
            (None, Some(from)) => Some(from * SAMPLES_PER_MS),
            (None, None) => None,
        }
    }

    /// Sends audio to every tap. One that can't keep up goes, as dropped blocks would break dictation
    /// silently, and so does one whose client closed it. Returns whether the track's last tap went.
    fn send_taps(&mut self, pcm: &[i16]) -> bool {
        if self.taps.is_empty() {
            return false;
        }
        let bytes: Vec<u8> = pcm.iter().flat_map(|sample| sample.to_le_bytes()).collect();
        self.taps.retain(|tap| tap.try_send(bytes.clone()).is_ok());
        self.taps.is_empty()
    }
}

struct Stopping {
    reason: String,
    reply: Option<Sender<Reply>>,
    /// When the stop command arrived; none for a stop the recorder decides on itself.
    arrived: Option<Instant>,
}

struct Schedule {
    tick: Instant,
    heartbeat: Instant,
    poll: Instant,
    sync: Instant,
    playing: Instant,
}

/// The next time of a periodic task; a schedule that fell behind restarts from now.
fn later(previous: Instant, period: Duration, now: Instant) -> Instant {
    Some(previous + period).filter(|next| *next > now).unwrap_or_else(|| now + period)
}

struct Recorder {
    dir: PathBuf,
    journal: Journal,
    /// Puts segments and the timeline on disk; this thread never waits for the disk while it records.
    syncer: Syncer,
    clock: MeetingClock,
    backend: Arc<Backend>,
    events: SyncSender<Event>,
    tracks: Vec<Track>,
    paused: bool,
    /// A dictation stretch is open: the last `dictation` line says `start`.
    dictating: bool,
    last_mark: u64,
    limit_ms: u64,
    segment_samples: u64,
    /// Meeting time and clock readings of the last heartbeat.
    heartbeat: (u64, Stamp),
    stop: Option<Stopping>,
}

impl Recorder {
    fn run(&mut self, rx: Receiver<Event>) {
        let now = Instant::now();
        let (tick, heartbeat, poll, sync) = (now + TICK, now + HEARTBEAT, now + DEFAULT_POLL, now + SYNC);
        let mut schedule = Schedule { tick, heartbeat, poll, sync, playing: now };
        while self.stop.is_none() {
            match rx.recv_timeout(schedule.tick.saturating_duration_since(Instant::now())) {
                Ok(event) => {
                    self.handle(event);
                    // Catch up first: audio queued in a stall is written before a suspend check ends it.
                    for event in rx.try_iter().take(EVENT_QUEUE) {
                        if self.stop.is_some() {
                            break;
                        }
                        self.handle(event);
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            let now = Instant::now();
            if self.stop.is_none() && now >= schedule.tick {
                let late = now - schedule.tick;
                if late > LATE_TICK {
                    log(format_args!("t={}: a tick started {} ms late", self.clock.now(), late.as_millis()));
                }
                self.tick(now, &mut schedule);
            }
        }
        self.finish();
    }

    fn handle(&mut self, event: Event) {
        match event {
            Event::Audio { track, generation, at, data } => self.on_audio(track, generation, at, &data),
            Event::Failed { track, generation } => {
                if self.tracks[track].generation == generation {
                    self.check_failure(track);
                }
            }
            Event::Command { command, reply, at } => self.on_command(command, reply, at),
            #[cfg(target_os = "macos")]
            Event::Opened { track, generation, result } => self.on_opened(track, generation, result),
        }
    }

    fn tick(&mut self, now: Instant, schedule: &mut Schedule) {
        schedule.tick = now + TICK;
        let stamp = Stamp::now();
        if clock::slept(&self.heartbeat.1, &stamp).is_some() {
            self.suspend(&stamp);
            schedule.heartbeat = Instant::now() + HEARTBEAT;
        }
        if now >= schedule.playing {
            schedule.playing = now + PLAYING_POLL;
            self.poll_playing();
        }
        for i in 0..self.tracks.len() {
            self.check_failure(i);
            self.check_stall(i, now);
            #[cfg(target_os = "macos")]
            self.check_opening(i, now);
            self.retry(i, now);
            self.pad_until(i, self.clock.now(), PAD_THRESHOLD_MS);
            self.flush_pending(i);
        }
        // The `segment_end` lines of the segments the syncer has put on disk.
        for line in self.syncer.synced() {
            self.journal.write(line);
        }
        if now >= schedule.heartbeat {
            schedule.heartbeat = later(schedule.heartbeat, HEARTBEAT, now);
            self.write_heartbeat();
        }
        if now >= schedule.poll {
            schedule.poll = now + DEFAULT_POLL;
            for i in 0..self.tracks.len() {
                self.follow_default(i);
            }
        }
        if now >= schedule.sync {
            schedule.sync = now + SYNC;
            self.sync();
        }
        if self.clock.now() >= self.limit_ms {
            self.stop = Some(Stopping { reason: "limit".into(), reply: None, arrived: None });
        }
    }

    fn on_audio(&mut self, i: usize, generation: u64, at: Instant, data: &[f32]) {
        let paused = self.paused;
        let arrived = self.clock.at(at);
        let track = &mut self.tracks[i];
        if track.generation != generation {
            return;
        }
        let live = match &mut track.state {
            State::Open(live) => live,
            // The stream started before the recorder heard that it opened: keep the block.
            #[cfg(target_os = "macos")]
            State::Opening(opening) => {
                if opening.early.len() < EARLY_BLOCKS {
                    opening.early.push((at, data.to_vec()));
                }
                return;
            }
            State::Lost { .. } => return,
        };
        live.last_packet = Instant::now();
        if live.opened.silent_when_denied {
            let frames = data.len() as u64 / live.opened.channels.max(1) as u64;
            let us = frames * 1_000_000 / live.opened.rate.max(1) as u64;
            self.check_silence(i, silence::all_zero(data), us, arrived);
        }
        let track = &mut self.tracks[i];
        let State::Open(live) = &mut track.state else { return };
        if live.flags.overrun.swap(false, Ordering::Relaxed) && !paused && track.segment.is_some() {
            // Blocks were dropped: end the segment, so the gap shows between segments, not inside one.
            log(format_args!("{}: the recorder fell behind; audio was lost", track.name));
            self.close_segment(i, None);
            self.tracks[i].cover_from = Some(self.clock.now());
        }
        let track = &mut self.tracks[i];
        let State::Open(live) = &mut track.state else { return };
        let pcm = live.resampler.process(data);
        if pcm.is_empty() {
            return;
        }
        if track.send_taps(&pcm) {
            self.last_tap_gone(i);
        }
        let start = arrived.saturating_sub(samples_to_ms(pcm.len() as u64)).max(self.tracks[i].covered_until);
        if paused || (self.tracks[i].segment.is_none() && !self.start_segment(i, start)) {
            return;
        }
        let track = &mut self.tracks[i];
        track.pending.extend_from_slice(&pcm);
        track.pending_end = arrived;
        if track.pending.len() >= APPEND_SAMPLES {
            self.flush_pending(i);
        }
    }

    /// Marks, dictation and stop keep the time the request arrived; pause and resume act when they run.
    fn on_command(&mut self, command: Command, reply: Sender<Reply>, at: Instant) {
        let answer = match command {
            Command::Status => Reply::ok(self.status()),
            Command::Stop { reason } => {
                self.stop = Some(Stopping { reason, reply: Some(reply), arrived: Some(at) });
                return;
            }
            Command::Pause if self.paused => Reply::error("not_recording"),
            Command::Pause => Reply::ok(json!({ "ok": true, "t": self.pause() })),
            Command::Resume if !self.paused => Reply::error("not_recording"),
            Command::Resume => Reply::ok(json!({ "ok": true, "t": self.resume() })),
            Command::Mark { label } => {
                self.last_mark += 1;
                let id = format!("k-{}", self.last_mark);
                let t = self.clock.at(at);
                self.journal.write(Line::Mark { t, id: id.clone(), label });
                Reply::ok(json!({ "ok": true, "id": id, "t": t }))
            }
            Command::Dictation { state } => {
                let t = self.clock.at(at);
                // Only a change is written: the app's tap closing may have ended it before its `end`.
                let starting = state == "start";
                if starting != self.dictating {
                    self.dictating = starting;
                    self.journal.write(Line::Dictation { t, state });
                }
                Reply::ok(json!({ "ok": true, "t": t }))
            }
            Command::Tap { track, pcm } => match self.tracks.iter_mut().find(|t| t.name == track) {
                Some(track) if matches!(track.state, State::Open(_)) => {
                    track.taps.push(pcm);
                    Reply::ok(json!({ "ok": true, "rate": SAMPLE_RATE }))
                }
                // A tap waiting for the device would hold a connection while sending nothing.
                Some(_) => Reply::error("no_device"),
                None => Reply::error("unknown_track"),
            },
        };
        let _ = reply.send(answer);
    }

    fn status(&self) -> Value {
        let mut tracks = serde_json::Map::new();
        for track in &self.tracks {
            let mut value = match &track.state {
                State::Open(live) => json!({ "device": live.opened.device.name, "ok": true }),
                // A short open isn't a problem to report; a long one is marked lost.
                #[cfg(target_os = "macos")]
                State::Opening(Opening { waiting: None, .. }) => json!({ "device": null, "ok": true, "opening": true }),
                #[cfg(target_os = "macos")]
                State::Opening(Opening { waiting: Some(error), .. }) => {
                    json!({ "device": null, "ok": false, "opening": true, "error": error })
                }
                State::Lost { error, .. } => json!({ "device": null, "ok": false, "error": error }),
            };
            if track.silence.silent() {
                value["silent"] = json!(true);
            }
            if track.silence.heard() {
                value["heard"] = json!(true);
            }
            tracks.insert(track.name.clone(), value);
        }
        let state = if self.paused { "paused" } else { "recording" };
        json!({ "ok": true, "state": state, "t": self.clock.now(), "tracks": tracks })
    }

    fn pause(&mut self) -> u64 {
        // Every track closes at this moment, so a padded call track meets the pause line.
        let at = self.clock.now();
        let mut t = at;
        for i in 0..self.tracks.len() {
            if let Some(end) = self.close_segment(i, Some(at)) {
                t = t.max(end);
            }
            self.tracks[i].cover_from = None;
        }
        self.paused = true;
        self.journal.write(Line::Pause { t });
        t
    }

    fn resume(&mut self) -> u64 {
        let t = self.clock.now();
        self.paused = false;
        for track in &mut self.tracks {
            track.cover_from = Some(t);
            track.covered_until = track.covered_until.max(t);
        }
        self.journal.write(Line::Resume { t });
        t
    }

    /// Opens on the recorder thread, as Windows and Linux do; macOS opens on its own thread.
    #[cfg(not(target_os = "macos"))]
    fn try_open(&mut self, i: usize, after_loss: bool) -> Result<(), String> {
        let track = &mut self.tracks[i];
        track.generation += 1;
        let flags = Arc::new(StreamFlags::default());
        let sink = Sink::new(self.events.clone(), i, track.generation, flags.clone());
        let opened = self.backend.open(&track.spec, sink)?;
        self.finish_open(i, opened, flags, after_loss)
    }

    /// Opens on a thread of its own; `Event::Opened` brings the result. A failure counts from `at`.
    #[cfg(target_os = "macos")]
    fn begin_open(&mut self, i: usize, after_loss: bool, at: u64) {
        let track = &mut self.tracks[i];
        track.generation += 1;
        let generation = track.generation;
        let flags = Arc::new(StreamFlags::default());
        let sink = Sink::new(self.events.clone(), i, generation, flags.clone());
        track.state =
            State::Opening(Opening { since: Instant::now(), at, after_loss, waiting: None, flags, early: Vec::new() });
        let (backend, spec, events) = (self.backend.clone(), track.spec.clone(), self.events.clone());
        let spawned = std::thread::Builder::new().name(format!("open-{}", track.name)).spawn(move || {
            let result = catching(|| backend.open(&spec, sink));
            // Blocks on a full queue so the result isn't lost; after a stop the send fails and drops the stream.
            let _ = events.send(Event::Opened { track: i, generation, result });
        });
        if let Err(e) = spawned {
            self.open_failed(i, format!("can't start opening the device: {e}"));
        }
    }

    /// An open that a later open, a suspend or the stop replaced is dropped, which stops its stream.
    #[cfg(target_os = "macos")]
    fn on_opened(&mut self, i: usize, generation: u64, result: Result<Opened, String>) {
        let track = &mut self.tracks[i];
        if track.generation != generation {
            return;
        }
        let State::Opening(opening) = &mut track.state else { return };
        let early = std::mem::take(&mut opening.early);
        let after_loss = opening.after_loss || opening.waiting.is_some();
        let flags = opening.flags.clone();
        match result.and_then(|opened| self.finish_open(i, opened, flags, after_loss)) {
            Ok(()) => {
                for (at, data) in early {
                    self.on_audio(i, generation, at, &data);
                }
            }
            Err(error) => self.open_failed(i, error),
        }
    }

    /// A first failure writes `device_lost`; a failed retry only waits for the next one.
    #[cfg(target_os = "macos")]
    fn open_failed(&mut self, i: usize, error: String) {
        let State::Opening(opening) = &self.tracks[i].state else { return };
        if opening.after_loss || opening.waiting.is_some() {
            let track = &mut self.tracks[i];
            track.failures += 1;
            let next_try = Instant::now() + retry_after(is_tap(&track.spec), track.failures);
            track.state = State::Lost { error, next_try };
        } else {
            let at = opening.at;
            self.mark_lost(i, error, at);
        }
    }

    /// Writes `track`, preceded by `device` when the track got its device back (`lost`) or moved.
    fn finish_open(&mut self, i: usize, opened: Opened, flags: Arc<StreamFlags>, lost: bool) -> Result<(), String> {
        let resampler = Resampler::new(opened.rate, opened.channels)
            .ok_or_else(|| "The device reports no sample rate or channels.".to_string())?;
        let t = self.clock.now();
        let track = &mut self.tracks[i];
        let moved = track.device_id.as_ref().is_some_and(|id| *id != opened.device.id);
        if let Some(reason) = if moved { Some("default") } else { lost.then_some("reconnected") } {
            let (track, device, reason) = (track.name.clone(), opened.device.name.clone(), reason.into());
            self.journal.write(Line::Device { t, track, device, reason });
        }
        self.journal.write(Line::Track {
            t,
            track: track.name.clone(),
            source: track.spec.to_string(),
            device: opened.device.name.clone(),
            device_id: opened.device.id.clone(),
            native_rate: opened.rate,
            native_channels: opened.channels,
        });
        track.device_id = Some(opened.device.id.clone());
        track.cover_from = (!self.paused).then_some(t);
        track.covered_until = track.covered_until.max(t);
        #[cfg(target_os = "macos")]
        {
            track.failures = 0;
        }
        track.state = State::Open(Box::new(Live { opened, resampler, flags, last_packet: Instant::now() }));
        Ok(())
    }

    /// A slow open goes on, but the track counts as lost from its start, so the timeline shows the gap.
    #[cfg(target_os = "macos")]
    fn check_opening(&mut self, i: usize, now: Instant) {
        let track = &self.tracks[i];
        let State::Opening(opening) = &track.state else { return };
        if opening.waiting.is_some() || now.duration_since(opening.since) < OPEN_SLOW {
            return;
        }
        // A process tap waits for the System Audio Recording prompt.
        let error = if is_tap(&track.spec) { WAITING_FOR_TAP } else { WAITING };
        let (t, already_lost) = (opening.at.max(track.covered_until), opening.after_loss);
        if let State::Opening(opening) = &mut self.tracks[i].state {
            opening.waiting = Some(error.into());
        }
        // A track that was lost already has its `device_lost` line.
        if !already_lost {
            self.journal.write(Line::DeviceLost { t, track: self.tracks[i].name.clone(), error: error.into() });
        }
        self.drop_taps(i);
    }

    /// Asks whether another app plays sound, for the tracks the silence check still watches.
    fn poll_playing(&mut self) {
        for track in &mut self.tracks {
            let watched = matches!(&track.state, State::Open(live) if live.opened.silent_when_denied);
            // Once it heard sound or said the call is silent, only a first sound can change it.
            if watched && !track.silence.heard() && !track.silence.silent() {
                track.playing = crate::source::others_playing(&track.spec);
            }
        }
    }

    /// No device from meeting time `at`, or from where the audio ends if later; schedules a retry.
    fn mark_lost(&mut self, i: usize, error: String, at: u64) {
        let track = &mut self.tracks[i];
        let t = at.max(track.covered_until);
        track.failures += 1;
        let next_try = Instant::now() + retry_after(is_tap(&track.spec), track.failures);
        track.state = State::Lost { error: error.clone(), next_try };
        track.cover_from = None;
        self.journal.write(Line::DeviceLost { t, track: track.name.clone(), error });
        self.drop_taps(i);
    }

    /// Without a device there is nothing to send, and a waiting tap would hold a connection.
    fn drop_taps(&mut self, i: usize) {
        if !self.tracks[i].taps.is_empty() {
            self.tracks[i].taps.clear();
            self.last_tap_gone(i);
        }
    }

    /// An open dictation ends with the mic's last tap: the app closes it when it ends, quits or crashes.
    fn last_tap_gone(&mut self, i: usize) {
        if self.dictating && self.tracks[i].name == "mic" {
            self.dictating = false;
            let t = self.clock.now();
            self.journal.write(Line::Dictation { t, state: "end".into() });
        }
    }

    /// The device failed at meeting time `at`, however late this thread got to it.
    fn lose(&mut self, i: usize, error: String, at: u64) {
        self.close_segment(i, None);
        self.mark_lost(i, error, at);
    }

    /// Rebuilds the stream at `at`, usually on a new default device, without waiting for the disk, so
    /// the old stream's queued audio isn't dropped and the new device isn't stamped late.
    fn rebuild(&mut self, i: usize, reason: String, at: u64) {
        self.close_segment(i, None);
        // Drop the old stream before opening the new one.
        self.tracks[i].state = State::Lost { error: reason, next_try: Instant::now() };
        #[cfg(target_os = "macos")]
        self.begin_open(i, false, at);
        #[cfg(not(target_os = "macos"))]
        if let Err(error) = self.try_open(i, false) {
            self.mark_lost(i, error, at);
        }
    }

    fn check_failure(&mut self, i: usize) {
        let State::Open(live) = &self.tracks[i].state else { return };
        match live.flags.take_failure() {
            Some((Failure::Lost(error), at)) => self.lose(i, error, self.clock.at(at)),
            Some((Failure::Rebuild(reason), at)) => self.rebuild(i, reason, self.clock.at(at)),
            None => {}
        }
    }

    fn check_stall(&mut self, i: usize, now: Instant) {
        let track = &self.tracks[i];
        let State::Open(live) = &track.state else { return };
        if !track.spec.is_loopback() && now.duration_since(live.last_packet) > STALL {
            self.lose(i, "The device stopped delivering audio.".into(), self.clock.at(now));
        }
    }

    fn retry(&mut self, i: usize, now: Instant) {
        let State::Lost { next_try, .. } = self.tracks[i].state else { return };
        if now < next_try {
            return;
        }
        #[cfg(target_os = "macos")]
        self.begin_open(i, true, self.clock.now());
        #[cfg(not(target_os = "macos"))]
        if let Err(error) = self.try_open(i, true) {
            self.tracks[i].state = State::Lost { error, next_try: later(next_try, RETRY, now) };
        }
    }

    fn follow_default(&mut self, i: usize) {
        let track = &self.tracks[i];
        if !track.spec.follows_default() {
            return;
        }
        let State::Open(live) = &track.state else { return };
        let Some(id) = self.backend.default_device_id(&track.spec) else { return };
        if id != live.opened.device.id {
            self.rebuild(i, "The default device changed.".into(), self.clock.now());
        }
    }

    /// The computer slept: end every segment, move the clock ahead by the sleep and reopen the devices.
    fn suspend(&mut self, woke: &Stamp) {
        let (from, before) = self.heartbeat;
        let mut was_lost = Vec::with_capacity(self.tracks.len());
        for i in 0..self.tracks.len() {
            self.close_segment(i, None);
            // A track that was opening counts as lost when the timeline already says so.
            was_lost.push(match &self.tracks[i].state {
                State::Lost { .. } => true,
                #[cfg(target_os = "macos")]
                State::Opening(o) => o.after_loss || o.waiting.is_some(),
                State::Open(_) => false,
            });
            self.tracks[i].state = State::Lost { error: "The computer was asleep.".into(), next_try: Instant::now() };
            self.drop_taps(i);
        }
        let current = self.clock.now();
        self.clock.advance_to(clock::after_sleep(from, current, &before, woke));
        let until = self.clock.now();
        self.journal.write(Line::Suspend { t: from, until });
        for (i, lost) in was_lost.into_iter().enumerate() {
            #[cfg(target_os = "macos")]
            self.begin_open(i, lost, until);
            #[cfg(not(target_os = "macos"))]
            if let Err(error) = self.try_open(i, lost) {
                self.mark_lost(i, error, self.clock.now());
            }
        }
        // Opening the devices can take seconds; the next check counts from here.
        self.heartbeat = (self.clock.now(), Stamp::now());
    }

    /// Feeds the silence check `us` of audio up to meeting time `at` and writes what it found.
    fn check_silence(&mut self, i: usize, zero: bool, us: u64, at: u64) {
        let track = &mut self.tracks[i];
        // Whole milliseconds go to the check and the rest waits, so 10.67 ms blocks and tiny ones add up.
        track.silence_us += us;
        let ms = track.silence_us / 1000;
        track.silence_us %= 1000;
        let verdict = track.silence.feed(zero, ms, at, track.playing);
        let name = track.name.clone();
        match verdict {
            Some(Verdict::Silent { since }) => {
                log(format_args!("{name}: only exact zeros since {since} ms while another app plays sound"));
                self.journal.write(Line::Silent { t: at, track: name, since });
            }
            Some(Verdict::Sound) => self.journal.write(Line::Sound { t: at, track: name }),
            None => {}
        }
    }

    /// Pads a healthy loopback track, which delivers nothing while nothing plays, with silence up to
    /// `now` once it trails by over `threshold_ms` (Ownkey `capture.py:414-418`). A pause records nothing.
    fn pad_until(&mut self, i: usize, now: u64, threshold_ms: u64) {
        let track = &self.tracks[i];
        let Some(covered) = track.covered_end() else { return };
        let healthy = matches!(track.state, State::Open(_));
        let deficit = (now * SAMPLES_PER_MS).saturating_sub(covered);
        if !track.spec.is_loopback() || !healthy || self.paused || deficit <= threshold_ms * SAMPLES_PER_MS {
            return;
        }
        if track.segment.is_none() && !self.start_segment(i, covered / SAMPLES_PER_MS) {
            return;
        }
        // At most a segment's worth per call; the padding ends where it ends, and the next one continues it.
        let needed = deficit.min(self.segment_samples);
        // A denied process tap may never deliver: the padding is the silence the check must hear.
        if matches!(&self.tracks[i].state, State::Open(live) if live.opened.silent_when_denied) {
            self.check_silence(i, true, needed * 1000 / SAMPLES_PER_MS, now);
        }
        let track = &mut self.tracks[i];
        track.pending.resize(track.pending.len() + needed as usize, 0);
        track.pending_end = (covered + needed) / SAMPLES_PER_MS;
        self.flush_pending(i);
    }

    /// Starts the next segment at `t` in the file the opener made ahead, and asks for the one after it.
    fn start_segment(&mut self, i: usize, t: u64) -> bool {
        let prepared = match self.take_prepared(i) {
            Some(prepared) if prepared.created.is_ok() => prepared,
            // The opener couldn't create it; this thread tries once more, from that number.
            Some(failed) => {
                if let Err(e) = &failed.created {
                    log(format_args!("t={}: can't create {} ahead: {e}", self.clock.now(), failed.file));
                }
                self.create_here(i, failed.seq)
            }
            None => self.create_here(i, self.tracks[i].seq + 1),
        };
        let Prepared { seq, file, created, .. } = prepared;
        let track = &mut self.tracks[i];
        track.seq = track.seq.max(seq);
        match created {
            Ok(writer) => {
                track.segment = Some(Segment { writer, seq, t });
                track.cover_from = None;
                self.journal.write(Line::Segment { t, track: track.name.clone(), seq, file });
                track.opener.ask(seq + 1);
                true
            }
            Err(e) => {
                self.write_failed(i, &e);
                false
            }
        }
    }

    /// Waits for a create the opener is still running: it started earlier than one here would.
    fn take_prepared(&mut self, i: usize) -> Option<Prepared> {
        let started = Instant::now();
        let prepared = self.tracks[i].opener.take()?;
        let waited = started.elapsed();
        let t = self.clock.now();
        if prepared.took > SLOW_CALL {
            log(format_args!("t={t}: creating {} ahead took {} ms", prepared.file, prepared.took.as_millis()));
        }
        if waited > SLOW_CALL {
            log(format_args!("t={t}: waited {} ms for {}", waited.as_millis(), prepared.file));
        }
        Some(prepared)
    }

    fn create_here(&self, i: usize, from: u64) -> Prepared {
        let prepared = opener::create(&self.dir, &self.tracks[i].name, from);
        if prepared.took > SLOW_CALL {
            let (t, took) = (self.clock.now(), prepared.took.as_millis());
            log(format_args!("t={t}: creating {} took {took} ms", prepared.file));
        }
        prepared
    }

    fn flush_pending(&mut self, i: usize) {
        let segment_samples = self.segment_samples;
        loop {
            let track = &mut self.tracks[i];
            let Some(segment) = track.segment.as_mut() else {
                track.pending.clear();
                return;
            };
            if track.pending.is_empty() && segment.writer.samples() < segment_samples {
                return;
            }
            let n = ((segment_samples - segment.writer.samples()) as usize).min(track.pending.len());
            let started = Instant::now();
            let appended = segment.writer.append(&track.pending[..n]);
            let took = started.elapsed();
            if took > SLOW_CALL {
                let (t, name, seq, ms) = (self.clock.now(), &track.name, segment.seq, took.as_millis());
                log(format_args!("t={t}: appending to {name} segment {seq} took {ms} ms"));
            }
            if let Err(e) = appended {
                self.write_failed(i, &e);
                return;
            }
            track.pending.drain(..n);
            if segment.writer.samples() < segment_samples {
                return;
            }
            // The next segment follows this one unless the device clock drifted over `RESYNC_MS`.
            let contiguous = segment.t + samples_to_ms(segment_samples);
            let estimate = track.pending_end.saturating_sub(samples_to_ms(track.pending.len() as u64));
            let next = if contiguous.abs_diff(estimate) > RESYNC_MS { estimate } else { contiguous };
            self.end_segment(i);
            if !self.start_segment(i, next) {
                return;
            }
        }
    }

    /// Hands the segment to the syncer, which syncs and closes it. Its `segment_end` comes back once on
    /// disk: written now, a pending timeline sync could put it there before the audio. Returns its end.
    fn end_segment(&mut self, i: usize) -> Option<u64> {
        let track = &mut self.tracks[i];
        let segment = track.segment.take()?;
        let samples = segment.writer.samples();
        let t = segment.t + samples_to_ms(samples);
        // A new segment of the track never starts before this one's end.
        track.covered_until = track.covered_until.max(t);
        let end = Line::SegmentEnd { t, track: track.name.clone(), seq: segment.seq, samples };
        self.syncer.close(format!("{} segment {}", track.name, segment.seq), segment.writer.into_file(), end);
        Some((segment.t * SAMPLES_PER_MS + samples).div_ceil(SAMPLES_PER_MS))
    }

    /// Pads a healthy loopback track up to `pad_to`, writes what's pending and ends the segment.
    fn close_segment(&mut self, i: usize, pad_to: Option<u64>) -> Option<u64> {
        // The resampler holds back about a millisecond; it belongs to this segment.
        if let State::Open(live) = &mut self.tracks[i].state {
            let tail = live.resampler.flush();
            if self.tracks[i].segment.is_some() {
                self.tracks[i].pending.extend_from_slice(&tail);
            }
        }
        if let Some(t) = pad_to {
            self.pad_until(i, t, 0);
        }
        self.flush_pending(i);
        self.tracks[i].pending.clear();
        self.end_segment(i)
    }

    /// The disk refused audio: end the segment and treat the track like a lost device, so the gap shows.
    fn write_failed(&mut self, i: usize, e: &io::Error) {
        let at = self.clock.now();
        self.tracks[i].pending.clear();
        self.end_segment(i);
        self.lose(i, format!("Writing the audio failed: {e}"), at);
    }

    fn write_heartbeat(&mut self) {
        let samples: BTreeMap<String, u64> =
            self.tracks.iter().filter_map(|t| Some((t.name.clone(), t.segment.as_ref()?.writer.samples()))).collect();
        let stamp = Stamp::now();
        let t = self.clock.now();
        let boot = clock::boot_100ns();
        self.journal.write(Line::Heartbeat { t, wall: stamp.wall, boot, samples });
        // Something held up this thread; the slow-call lines around this one say what.
        let since = t.saturating_sub(self.heartbeat.0);
        if since > LATE_HEARTBEAT_MS {
            log(format_args!("t={t}: heartbeat {since} ms after the one before"));
        }
        self.heartbeat = (t, stamp);
    }

    /// Hands the open files to the syncer, unless the previous periodic sync still waits or runs.
    fn sync(&mut self) {
        if !self.syncer.periodic_due() {
            return;
        }
        let mut files = Vec::with_capacity(self.tracks.len() + 1);
        let open = self.tracks.iter().filter_map(|track| {
            let segment = track.segment.as_ref()?;
            Some((format!("{} segment {}", track.name, segment.seq), segment.writer.file()))
        });
        for (what, file) in open.chain([("the timeline".to_string(), self.journal.writer.file())]) {
            match file.try_clone() {
                Ok(file) => files.push((what, file)),
                Err(e) => log(format_args!("can't sync {what}: {e}")),
            }
        }
        self.syncer.periodic(files);
    }

    fn finish(&mut self) {
        let stopping =
            self.stop.take().unwrap_or(Stopping { reason: "interrupted".into(), reply: None, arrived: None });
        // Every track ends when the stop arrived, never before a line already written.
        let (now, wall_now) = (self.clock.now(), wall_ms());
        let at = stopping.arrived.map_or(now, |arrived| self.clock.at(arrived)).max(self.journal.latest).min(now);
        let wall = wall_now.saturating_sub(now - at);
        let mut t = at;
        for i in 0..self.tracks.len() {
            if let Some(end) = self.close_segment(i, Some(at)) {
                t = t.max(end);
            }
        }
        for track in &mut self.tracks {
            track.state = State::Lost { error: "Stopped.".into(), next_try: Instant::now() };
            track.taps.clear();
        }
        // A stop means the recording is on disk: the syncer's segments, their lines, then `stop` and a sync.
        for line in self.syncer.finish() {
            self.journal.write(line);
        }
        // Files made ahead that no segment used go, so no file the timeline doesn't name stays.
        for track in &mut self.tracks {
            let Some(Prepared { created: Ok(writer), file, .. }) = track.opener.finish() else { continue };
            drop(writer);
            if let Err(e) = fs::remove_file(self.dir.join(&file)) {
                log(format_args!("can't remove {file}: {e}"));
            }
        }
        let t = t.max(self.journal.latest);
        self.journal.write(Line::Stop { t, wall, reason: stopping.reason });
        self.journal.sync();
        meeting::remove_recorder_file(&self.dir);
        if let Some(reply) = stopping.reply {
            let (written, done) = mpsc::channel();
            let _ = reply.send(Reply { value: json!({ "ok": true, "t": t }), written: Some(written) });
            let _ = done.recv_timeout(Duration::from_secs(2));
        }
    }
}
