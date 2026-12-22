//! The meeting controller: runs `rukoo-voice-recorder`, a detached process the app can crash, quit or update under;
//! restarts it with `--resume`, reattaches after an app restart, finishes cut-off meetings, never stops it on quit.

use super::{launch_detached, log_stdio, Launch, EXIT_BUSY};
use crate::engine::lock;
use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, ThreadId};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use voice_bridge::ControlError;
use voice_meetings::{CreateMeeting, Library, MeetingDir, MeetingFile};
use voice_protocol::{ScreenMode, StartArgs, StartedBy, Track};
use voice_recorder::control::Client;
use voice_recorder::meeting::{self, RecorderFile};
use voice_recorder::timeline::{self, History, Line};

/// How long Stop keeps asking a recorder that holds the meeting but doesn't answer.
const STOP_PATIENCE: Duration = Duration::from_secs(20);
const STILL_RECORDS: &str = "The recorder still records but doesn't answer, so the meeting goes on.";

pub const NOTIFY_MEETING: &str = "app.notify.meeting";

/// How the controller waits and retries; tests shorten it. `backoff` has a wait per restart in a row, a recorder
/// healthy for `stable_after` resets the count, and one without a handle is dead after `ping_failures` failed checks.
#[derive(Clone, Debug)]
pub struct ControllerTiming {
    pub poll: Duration,
    pub start_timeout: Duration,
    pub backoff: Vec<Duration>,
    pub stable_after: Duration,
    pub ping_failures: u32,
    /// Extra recorder arguments, for tests (`--segment-ms`).
    pub recorder_args: Vec<String>,
}

impl Default for ControllerTiming {
    fn default() -> ControllerTiming {
        ControllerTiming {
            poll: Duration::from_millis(500),
            start_timeout: Duration::from_secs(20),
            backoff: [500, 1000, 2000, 4000, 8000].into_iter().map(Duration::from_millis).collect(),
            stable_after: Duration::from_secs(60),
            ping_failures: 3,
            recorder_args: Vec::new(),
        }
    }
}

/// What the controller tells the engine. `Clock` comes about once a second; `Finalized` is a meeting cut off while the
/// app wasn't running, finished at start.
#[derive(Clone, Debug, PartialEq)]
pub enum Change {
    Started { id: String, at_ms: u64 },
    Reattached { id: String, paused: bool, at_ms: u64 },
    Paused { id: String, at_ms: u64 },
    Resumed { id: String, at_ms: u64 },
    Clock { id: String, at_ms: u64, mic_ok: bool, call: CallSound },
    Restarted { id: String, attempt: u32 },
    Ended { id: String, reason: String, at_ms: u64 },
    Finalized { id: String },
    Notify { title_key: &'static str, body: String },
}

/// The meeting recording now, for the tray and the pill.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recording {
    pub id: String,
    pub paused: bool,
    pub at_ms: u64,
}

/// `RUKOO_VOICE_TEST_SOURCES`: `mic=file:a.wav,call=synthetic:tone:440`. Options of a source
/// (`synthetic:tone:440,fail-at=2000`) stay with it: a new track starts only at `mic=` or `call=`.
pub fn parse_sources(text: &str) -> Result<Vec<(String, String)>, String> {
    let mut tracks: Vec<(String, String)> = Vec::new();
    for part in text.split(',').map(str::trim).filter(|part| !part.is_empty()) {
        match part.split_once('=') {
            Some((track @ ("mic" | "call"), source)) => {
                if tracks.iter().any(|(t, _)| t == track) {
                    return Err(format!("track {track} is given twice"));
                }
                tracks.push((track.to_string(), source.to_string()));
            }
            _ => match tracks.last_mut() {
                Some((_, source)) => *source = format!("{source},{part}"),
                None => return Err(format!("expected mic=<source> or call=<source>, got {part:?}")),
            },
        }
    }
    if tracks.is_empty() {
        return Err("no tracks".into());
    }
    Ok(tracks)
}

pub struct ControllerOptions {
    pub data_dir: PathBuf,
    pub recorder_exe: PathBuf,
    /// Track name to source; the defaults are `default-input` and `default-output`.
    pub sources: Vec<(String, String)>,
    pub timing: ControllerTiming,
}

pub fn default_sources() -> Vec<(String, String)> {
    vec![("mic".into(), "default-input".into()), ("call".into(), "default-output".into())]
}

struct Live {
    id: String,
    dir: PathBuf,
    tracks: Vec<(String, String)>,
    child: Option<Child>,
    file: RecorderFile,
    paused: bool,
    at_ms: u64,
    at_when: Instant,
    restarting: bool,
    stopping: bool,
    restarts: u32,
    alive_since: Instant,
    failed_pings: u32,
}

impl Live {
    fn new(id: String, dir: PathBuf, tracks: Vec<(String, String)>, child: Option<Child>, file: RecorderFile) -> Live {
        let now = Instant::now();
        Live {
            id,
            dir,
            tracks,
            child,
            file,
            paused: false,
            at_ms: 0,
            at_when: now,
            restarting: false,
            stopping: false,
            restarts: 0,
            alive_since: now,
            failed_pings: 0,
        }
    }

    fn clock(&self) -> u64 {
        self.at_ms + self.at_when.elapsed().as_millis() as u64
    }
}

/// What the recorder's silence check says about the call: `Silent` is only exact zeros while another app played sound
/// (on a Mac, System Audio Recording is probably off for Voice or went stale).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum CallSound {
    #[default]
    Unknown,
    Heard,
    Silent,
}

impl CallSound {
    /// From a track in the recorder's `status` reply.
    pub fn of(track: &Value) -> CallSound {
        if track["silent"] == true {
            CallSound::Silent
        } else if track["heard"] == true {
            CallSound::Heard
        } else {
            CallSound::Unknown
        }
    }
}

type Inner<'a> = MutexGuard<'a, Option<Live>>;

pub struct Controller {
    #[cfg(windows)]
    /// Whether the screen history is on: it records between meetings, which end its session.
    pub(crate) rolling_on: std::sync::atomic::AtomicBool,
    #[cfg(windows)]
    pub(crate) rolling_bytes: std::sync::atomic::AtomicU64,
    #[cfg(windows)]
    pub(crate) rolling: Mutex<Option<crate::rolling::Session>>,
    lib: Library,
    exe: PathBuf,
    logs: PathBuf,
    sources: Vec<(String, String)>,
    timing: ControllerTiming,
    watch: Arc<super::WatchSlot<Live>>,
    on_change: Box<dyn Fn(Change) + Send + Sync>,
    /// Changes for `on_change`, queued with the meeting locked, so in the order the meeting changed.
    pending: Mutex<VecDeque<Change>>,
    /// Held by the thread that hands them on, whose id `deliverer` keeps for changes `on_change` itself causes.
    delivering: Mutex<()>,
    deliverer: Mutex<Option<ThreadId>>,
    /// Settings' screen mode for a meeting that doesn't say, and whether this computer can record the screen.
    screen: Mutex<(ScreenMode, bool)>,
}

impl Controller {
    /// `on_change` hears each change in order, one at a time, on the thread that made it or one handing changes on.
    pub fn new(
        options: ControllerOptions,
        on_change: impl Fn(Change) + Send + Sync + 'static,
    ) -> io::Result<Arc<Controller>> {
        let controller = Arc::new(Controller {
            #[cfg(windows)]
            rolling_on: std::sync::atomic::AtomicBool::new(false),
            #[cfg(windows)]
            rolling_bytes: std::sync::atomic::AtomicU64::new(0),
            #[cfg(windows)]
            rolling: Mutex::new(None),
            lib: Library::open(&options.data_dir)?,
            exe: options.recorder_exe,
            logs: voice_core::paths::logs_dir(&options.data_dir),
            sources: options.sources,
            timing: options.timing,
            watch: super::WatchSlot::new(),
            on_change: Box::new(on_change),
            pending: Mutex::new(VecDeque::new()),
            delivering: Mutex::new(()),
            deliverer: Mutex::new(None),
            screen: Mutex::new((ScreenMode::Off, false)),
        });
        controller.watch.spawn("recorder-watchdog", &controller, controller.timing.poll, Self::check)?;
        Ok(controller)
    }

    pub fn library(&self) -> &Library {
        &self.lib
    }

    /// Settings > Meetings > Screen, and whether the screen process can record here.
    pub fn set_screen(&self, default: ScreenMode, available: bool) {
        *lock(&self.screen) = (default, available);
    }

    /// The `screen` a meeting gets when its start leaves it out (`status.screenDefault`): `off` when this computer
    /// can't record the screen, so Rukoo never labels a default that Voice wouldn't record.
    pub fn screen_default(&self) -> ScreenMode {
        let (default, available) = *lock(&self.screen);
        if available {
            default
        } else {
            ScreenMode::Off
        }
    }

    #[cfg(windows)]
    pub(crate) fn while_idle<T>(
        &self,
        work: impl FnOnce() -> Result<T, crate::ApiError>,
    ) -> Result<T, crate::ApiError> {
        let live = self.lock();
        if live.is_some() {
            return Err(crate::ApiError::new("busy", "A meeting is in progress."));
        }
        work()
    }

    pub(crate) fn rolling_active(&self) -> bool {
        #[cfg(windows)]
        return lock(&self.rolling).is_some();
        #[cfg(not(windows))]
        false
    }

    fn stop_rolling(&self) {
        #[cfg(windows)]
        {
            *lock(&self.rolling) = None;
        }
    }

    fn lock(&self) -> Inner<'_> {
        lock(&self.watch.live)
    }

    /// Reports a change that no lock orders, such as a meeting finished at start.
    fn emit(&self, change: Change) {
        self.queue(change);
        self.deliver();
    }

    /// Queues a change with the meeting locked, handed on once it is released: the watchdog's clock comes after
    /// `Started`, and nothing comes after `Ended`.
    fn queue(&self, change: Change) {
        lock(&self.pending).push_back(change);
    }

    /// Queues `change`, releases the meeting and hands the change on.
    fn send(&self, inner: Inner<'_>, change: Change) {
        self.queue(change);
        drop(inner);
        self.deliver();
    }

    /// Ends the live meeting with `changes`: nothing comes after them.
    fn end_live(&self, mut inner: Inner<'_>, changes: impl IntoIterator<Item = Change>) {
        *inner = None;
        changes.into_iter().for_each(|change| self.queue(change));
        drop(inner);
        self.watch.changed.notify_all();
        self.deliver();
    }

    /// Hands the queued changes to `on_change` and returns once those queued before are handed on, by this thread or
    /// another. Call it with the meeting unlocked: `on_change` reads the controller.
    fn deliver(&self) {
        let me = thread::current().id();
        if *lock(&self.deliverer) == Some(me) {
            return;
        }
        let _turn = lock(&self.delivering);
        *lock(&self.deliverer) = Some(me);
        // Dropped before the turn, also when `on_change` panics.
        let _done = Delivered(&self.deliverer);
        loop {
            let next = lock(&self.pending).pop_front();
            let Some(change) = next else { return };
            (self.on_change)(change);
        }
    }

    /// At start: reattaches a recorder that still records and finishes meetings whose recorder died meanwhile.
    pub fn recover(&self) {
        for dir in self.lib.dirs() {
            let id = dir.id().to_string();
            let read = timeline::read(&meeting::timeline_path(dir.path()));
            let Some(lines) = read.ok().filter(|lines| !lines.is_empty()) else { continue };
            if let Some(file) = meeting::live_recorder(dir.path()) {
                self.reattach(&dir, &lines, file, true);
                continue;
            }
            if History::from_lines(&lines).stopped {
                continue;
            }
            let failed = |e: &dyn std::fmt::Display| Change::Notify {
                title_key: NOTIFY_MEETING,
                body: format!("Voice couldn't finish a meeting that was cut off: {e}"),
            };
            match meeting::finalize(dir.path(), "interrupted") {
                Ok(_) => self.emit(Change::Finalized { id }),
                // macOS: a recorder that holds the meeting lives but didn't answer in time; the watchdog keeps asking.
                Err(e) if cfg!(target_os = "macos") && e.code == EXIT_BUSY => {
                    match meeting::read_recorder_file(dir.path()) {
                        Some(file) => self.reattach(&dir, &lines, file, false),
                        None => self.emit(failed(&e)),
                    }
                }
                Err(e) => self.emit(failed(&e)),
            }
        }
    }

    /// Takes the meeting `file`'s recorder records as the live one. Without an answer, the timeline says how far it
    /// got on macOS; elsewhere it counts as running from 0.
    fn reattach(&self, dir: &MeetingDir, lines: &[Line], file: RecorderFile, answers: bool) {
        let mut inner = self.lock();
        if inner.is_some() {
            return;
        }
        self.stop_rolling();
        let history = History::from_lines(lines);
        let status = answers.then(|| request(&file, json!({"cmd": "status"}), Duration::from_secs(2)).ok()).flatten();
        let (paused, at_ms) = match &status {
            Some(status) => (status["state"] == "paused", status["t"].as_u64().unwrap_or(0)),
            None if cfg!(target_os = "macos") => (history.paused, history.latest_t),
            None => (false, 0),
        };
        // A dictation the previous app started can't end any more; the recorder ends one with a tap itself.
        if history.dictating.is_some() {
            let _ = request(&file, json!({"cmd": "dictation", "state": "end"}), Duration::from_secs(2));
        }
        let id = dir.id().to_string();
        let tracks = tracks_of(dir.meeting().ok().as_ref(), lines, &self.sources);
        *inner = Some(Live { paused, at_ms, ..Live::new(id.clone(), dir.path().to_path_buf(), tracks, None, file) });
        self.watch.changed.notify_all();
        self.send(inner, Change::Reattached { id, paused, at_ms });
    }

    /// Starts recording a new meeting.
    pub fn start(&self, args: StartArgs, by: StartedBy) -> Result<String, ControlError> {
        let mut inner = self.lock();
        if let Some(live) = inner.as_ref() {
            return Err(ControlError::busy(live.id.clone(), "A meeting is already recording."));
        }
        let wanted = args.tracks.unwrap_or_else(|| vec![Track::Mic, Track::Call]);
        let tracks: Vec<(String, String)> =
            self.sources.iter().filter(|(name, _)| wanted.iter().any(|t| t.as_str() == name)).cloned().collect();
        if tracks.is_empty() {
            return Err(ControlError::failed("No source is set for those tracks."));
        }
        let create = CreateMeeting {
            title: args.title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "Meeting".to_string()),
            tracks: tracks.iter().filter_map(|(name, _)| Track::parse(name)).collect(),
            sources: tracks.iter().cloned().collect::<BTreeMap<_, _>>(),
            // A Voice that can't record the screen here starts the meeting with `off`.
            screen: if lock(&self.screen).1 { args.screen.unwrap_or(self.screen_default()) } else { ScreenMode::Off },
            started_by: by,
            context: args.context,
        };
        let made = self.lib.create(&create);
        let dir = made.map_err(|e| ControlError::failed(format!("Couldn't make the meeting folder: {e}")))?;
        let id = dir.id().to_string();
        self.stop_rolling();
        match self.launch(&id, dir.path(), &tracks, false) {
            Ok((child, file)) => {
                *inner = Some(Live::new(id.clone(), dir.path().to_path_buf(), tracks, Some(child), file));
                self.watch.changed.notify_all();
                // Queued before the watchdog can see the meeting, so its first clock follows.
                self.send(inner, Change::Started { id: id.clone(), at_ms: 0 });
                Ok(id)
            }
            Err(e) => {
                // A folder without a timeline holds nothing worth keeping.
                if !meeting::timeline_path(dir.path()).exists() {
                    let _ = fs::remove_dir_all(dir.path());
                }
                Err(ControlError::failed(format!("The recorder didn't start: {}", e.message)))
            }
        }
    }

    /// The live meeting with `id` (or any, for `None`), waiting out a restart.
    fn live_for<'a>(&'a self, mut inner: Inner<'a>, id: Option<&str>) -> Result<Inner<'a>, ControlError> {
        let deadline = Instant::now() + self.timing.start_timeout + Duration::from_secs(10);
        while inner.as_ref().is_some_and(|l| l.restarting) && Instant::now() < deadline {
            inner = self.watch.wait(inner, Duration::from_millis(200));
        }
        match inner.as_ref() {
            Some(live) if id.is_none_or(|id| id == live.id) && !live.stopping => {
                if live.restarting {
                    return Err(ControlError::failed("The recorder is restarting."));
                }
                Ok(inner)
            }
            _ => Err(match id {
                Some(id) if self.lib.dir(id).is_some() => ControlError::not_recording("The meeting isn't recording."),
                Some(_) => ControlError::not_found("There is no meeting with that id."),
                None => ControlError::not_recording("No meeting is recording."),
            }),
        }
    }

    /// Stops the meeting. `reason` is `user` or `rukoo`.
    pub fn stop(&self, id: Option<&str>, reason: &str) -> Result<(), ControlError> {
        let (file, dir) = {
            let mut inner = self.live_for(self.lock(), id)?;
            let live = inner.as_mut().expect("live_for checked it");
            // Keeps the watchdog and other commands off while it stops, so the lock needn't be held.
            live.stopping = true;
            (live.file.clone(), live.dir.clone())
        };
        let stopped = stop_recorder(&file, &dir, reason);
        let mut inner = self.lock();
        // Nothing else ends a meeting that is stopping; this is only defensive.
        let Some(live) = inner.as_mut() else { return stopped.map(|_| ()) };
        let at_ms = match stopped {
            Ok(at_ms) => at_ms.unwrap_or(live.clock()),
            Err(e) => {
                live.stopping = false;
                return Err(e);
            }
        };
        if let Some(child) = live.child.as_mut() {
            let deadline = Instant::now() + Duration::from_secs(5);
            while matches!(child.try_wait(), Ok(None)) && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(20));
            }
            // It answered `stop` after syncing its last line: on macOS one still running holds only a stuck device.
            #[cfg(target_os = "macos")]
            if matches!(child.try_wait(), Ok(None)) {
                log::warn!("meeting {}: the recorder didn't exit after its stop; ending it", live.id);
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        let id = live.id.clone();
        self.end_live(inner, [Change::Ended { id, reason: reason.to_string(), at_ms }]);
        Ok(())
    }

    pub fn pause(&self, id: Option<&str>) -> Result<(), ControlError> {
        self.pause_or_resume(id, true)
    }

    pub fn resume(&self, id: Option<&str>) -> Result<(), ControlError> {
        self.pause_or_resume(id, false)
    }

    fn pause_or_resume(&self, id: Option<&str>, pause: bool) -> Result<(), ControlError> {
        let mut inner = self.live_for(self.lock(), id)?;
        let live = inner.as_mut().expect("live_for checked it");
        let cmd = if pause { "pause" } else { "resume" };
        let reply = command(&live.file, json!({ "cmd": cmd }))?;
        live.paused = pause;
        live.at_ms = reply["t"].as_u64().unwrap_or(live.clock());
        live.at_when = Instant::now();
        let (id, at_ms) = (live.id.clone(), live.at_ms);
        self.send(inner, if pause { Change::Paused { id, at_ms } } else { Change::Resumed { id, at_ms } });
        Ok(())
    }

    /// A user mark. Returns its id and meeting time.
    pub fn mark(&self, id: Option<&str>, label: Option<&str>) -> Result<(String, u64), ControlError> {
        let inner = self.live_for(self.lock(), id)?;
        let live = inner.as_ref().expect("live_for checked it");
        let mut request = json!({"cmd": "mark"});
        if let Some(label) = label {
            // The mark event Rukoo gets allows 200 characters (PROTOCOL.md, Checking messages).
            request["label"] = label.chars().take(voice_protocol::MAX_LABEL_CHARS).collect::<String>().into();
        }
        let reply = command(&live.file, request)?;
        Ok((reply["id"].as_str().unwrap_or_default().to_string(), reply["t"].as_u64().unwrap_or(0)))
    }

    /// How to reach the recorder's microphone tap, while a meeting records.
    pub fn tap(&self) -> Option<RecorderFile> {
        let inner = self.lock();
        let live = inner.as_ref().filter(|l| !l.restarting && !l.stopping && l.tracks.iter().any(|(t, _)| t == "mic"));
        live.map(|l| l.file.clone())
    }

    pub fn current(&self) -> Option<Recording> {
        self.lock().as_ref().map(|live| Recording { id: live.id.clone(), paused: live.paused, at_ms: live.clock() })
    }

    /// Stops watching. The recorder keeps recording; the next start reattaches to it.
    pub fn shutdown(&self) {
        self.stop_rolling();
        self.watch.stop();
        self.watch.join();
    }

    fn launch(&self, id: &str, dir: &Path, tracks: &[(String, String)], resume: bool) -> Launch<RecorderFile> {
        let mut command = Command::new(&self.exe);
        command.arg("record").arg("--meeting").arg(dir);
        if resume {
            command.arg("--resume");
        }
        for (track, source) in tracks {
            command.arg("--track").arg(format!("{track}={source}"));
        }
        command.args(&self.timing.recorder_args);
        let log = format!("recorder-{id}.log");
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(log_stdio(&self.logs, &log));
        let answers = |file: &RecorderFile| {
            request(file, json!({"cmd": "status"}), Duration::from_secs(1)).is_ok_and(|r| r["ok"] == true)
        };
        let ready = |pid| meeting::read_recorder_file(dir).filter(|file| file.pid == pid && answers(file));
        launch_detached(&mut command, &self.logs.join(&log), self.timing.start_timeout, || false, ready)
    }

    /// One watchdog round.
    fn check(&self) {
        let mut inner = self.lock();
        let Some(live) = inner.as_mut().filter(|live| !live.restarting && !live.stopping) else { return };
        let exited = live.child.as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(Some(_))));
        let status = if exited {
            None
        } else {
            request(&live.file, json!({"cmd": "status"}), Duration::from_secs(1)).ok().filter(|r| r["ok"] == true)
        };
        if let Some(status) = status {
            live.failed_pings = 0;
            if let Some(t) = status["t"].as_u64() {
                live.at_ms = t;
                live.at_when = Instant::now();
            }
            live.paused = status["state"] == "paused";
            let (mic_ok, call) = (status["tracks"]["mic"]["ok"] != false, CallSound::of(&status["tracks"]["call"]));
            if live.restarts > 0 && live.alive_since.elapsed() >= self.timing.stable_after {
                live.restarts = 0;
            }
            let clock = Change::Clock { id: live.id.clone(), at_ms: live.at_ms, mic_ok, call };
            return self.send(inner, clock);
        }
        if !exited {
            live.failed_pings += 1;
            // Without a process handle (reattached), a few missed checks mean it's gone.
            if live.child.is_some() || live.failed_pings < self.timing.ping_failures {
                return;
            }
        }
        self.recorder_died(inner);
    }

    fn recorder_died(&self, mut inner: Inner<'_>) {
        let live = inner.as_mut().expect("called with a live meeting");
        let lines = timeline::read(&meeting::timeline_path(&live.dir)).unwrap_or_default();
        let stop = lines.iter().rev().find_map(|line| match line {
            Line::Stop { t, reason, .. } => Some((reason.clone(), *t)),
            _ => None,
        });
        if let Some((reason, t)) = stop {
            // It stopped on its own: the length limit.
            let id = live.id.clone();
            return self.end_live(inner, [Change::Ended { id, reason, at_ms: t }]);
        }
        let max = self.timing.backoff.len() as u32;
        if live.restarts >= max {
            let finished = meeting::finalize(&live.dir, "interrupted");
            if finished.as_ref().is_err_and(|e| e.code == EXIT_BUSY) {
                // A recorder still holds the meeting: it lives, the meeting goes on and the watchdog keeps asking.
                live.failed_pings = 0;
                return;
            }
            let id = live.id.clone();
            let at_ms = finished.ok().and_then(|done| done.stopped_at).unwrap_or(0);
            let body = format!(
                "The recorder stopped {max} times in a row, so Voice ended the meeting. Everything recorded until then is saved."
            );
            let notify = Change::Notify { title_key: NOTIFY_MEETING, body };
            return self.end_live(inner, [notify, Change::Ended { id, reason: "interrupted".into(), at_ms }]);
        }
        live.restarts += 1;
        live.restarting = true;
        let attempt = live.restarts;
        let delay = self.timing.backoff[(attempt - 1) as usize];
        let (id, dir, tracks) = (live.id.clone(), live.dir.clone(), live.tracks.clone());
        drop(inner);
        let result = self.watch.backoff(delay).and_then(|()| self.launch(&id, &dir, &tracks, true));
        let mut inner = self.lock();
        let Some(live) = inner.as_mut() else { return };
        live.restarting = false;
        match result {
            Ok((child, file)) => {
                live.child = Some(child);
                live.file = file;
                live.alive_since = Instant::now();
                live.failed_pings = 0;
                self.queue(Change::Restarted { id, attempt });
                drop(inner);
                self.watch.changed.notify_all();
                return self.deliver();
            }
            // A recorder holds the meeting after all, alive even if it doesn't answer: watch it, and don't count this.
            Err(e) if e.code == Some(EXIT_BUSY) => {
                live.restarts = live.restarts.saturating_sub(1);
                live.child = None;
                live.failed_pings = 0;
                if let Some(file) = meeting::live_recorder(&dir) {
                    live.file = file;
                }
            }
            // On `EXIT_CONFLICT` the next check finds `stop`; on anything else it tries again.
            Err(_) => {}
        }
        drop(inner);
        self.watch.changed.notify_all();
    }
}

impl Drop for Controller {
    fn drop(&mut self) {
        self.watch.stop();
    }
}

/// The tracks a meeting records, with sources. `meeting.json` wins: the timeline's `track` lines name only devices
/// that opened. The timeline and then the configured sources only fill in a source it doesn't name.
fn tracks_of(meeting: Option<&MeetingFile>, lines: &[Line], fallback: &[(String, String)]) -> Vec<(String, String)> {
    let mut opened: Vec<(String, String)> = Vec::new();
    for line in lines {
        if let Line::Track { track, source, .. } = line {
            if !opened.iter().any(|(t, _)| t == track) {
                opened.push((track.clone(), source.clone()));
            }
        }
    }
    let find = |list: &[(String, String)], name: &str| list.iter().find(|(t, _)| t == name).map(|(_, s)| s.clone());
    if let Some(meeting) = meeting {
        let source_of = |name: &str| {
            meeting.sources.get(name).cloned().or_else(|| find(&opened, name)).or_else(|| find(fallback, name))
        };
        let chosen: Vec<(String, String)> = meeting
            .tracks
            .iter()
            .filter_map(|track| source_of(track.as_str()).map(|source| (track.as_str().to_string(), source)))
            .collect();
        if !chosen.is_empty() {
            return chosen;
        }
    }
    if opened.is_empty() {
        fallback.to_vec()
    } else {
        opened
    }
}

/// Asks the recorder to stop, or finishes the folder when none records into it, and returns the `stop` line's time
/// when one was written now. While a recorder holds the meeting without answering, Stop asks again for a while and
/// then says the meeting goes on.
fn stop_recorder(file: &RecorderFile, dir: &Path, reason: &str) -> Result<Option<u64>, ControlError> {
    let deadline = Instant::now() + STOP_PATIENCE;
    loop {
        let reply = request(file, json!({"cmd": "stop", "reason": reason}), Duration::from_secs(15));
        if let Some(reply) = reply.ok().filter(|reply| reply["ok"] == true) {
            return Ok(reply["t"].as_u64());
        }
        match meeting::finalize(dir, reason) {
            Ok(done) => return Ok(done.stopped_at),
            Err(e) if e.code == EXIT_BUSY && Instant::now() < deadline => thread::sleep(Duration::from_millis(250)),
            Err(e) if e.code == EXIT_BUSY => return Err(ControlError::failed(STILL_RECORDS)),
            Err(e) => return Err(ControlError::failed(format!("The meeting couldn't be stopped: {e}"))),
        }
    }
}

pub fn request(file: &RecorderFile, mut body: Value, timeout: Duration) -> io::Result<Value> {
    let mut client = Client::connect(file.port, timeout.min(Duration::from_secs(2)))?;
    client.set_read_timeout(Some(timeout))?;
    body["token"] = file.token.clone().into();
    client.request(&body)
}

/// A request whose failure is a command error for the bridge.
fn command(file: &RecorderFile, body: Value) -> Result<Value, ControlError> {
    let reply = request(file, body, Duration::from_secs(5))
        .map_err(|e| ControlError::failed(format!("The recorder didn't answer: {e}")))?;
    if reply["ok"] == true {
        return Ok(reply);
    }
    match reply["error"].as_str().unwrap_or_default() {
        "not_recording" => Err(ControlError::not_recording("The meeting is already in that state.")),
        other => Err(ControlError::failed(format!("The recorder refused: {other}"))),
    }
}

/// Starts the recorder or screen process outside the app's console, process group and kill-on-close job, so it
/// outlives the app (voice/RECORDING.md): a meeting can't be repeated.
pub(crate) fn spawn_detached(command: &mut Command) -> io::Result<Child> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        const ERROR_ACCESS_DENIED: i32 = 5;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB);
        match command.spawn() {
            // A job without breakaway refuses the flag; detached, it outlives the app unless that job closes with it.
            Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED) => {
                command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
                command.spawn()
            }
            other => other,
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
        command.spawn()
    }
    #[cfg(not(any(windows, unix)))]
    {
        command.spawn()
    }
}

/// Clears [`Controller::deliverer`] when the thread handing changes on is done.
struct Delivered<'a>(&'a Mutex<Option<ThreadId>>);

impl Drop for Delivered<'_> {
    fn drop(&mut self) {
        *lock(self.0) = None;
    }
}
