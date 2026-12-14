//! The screen supervisor (voice/RECORDING.md, "The screen folder"): runs `rukoo-voice-screen` detached like the
//! recorder, so a crash never costs audio; restarts it, reattaches after an app restart and never stops it on quit.

use super::{launch_detached, log_stdio, Launch, EXIT_BUSY, EXIT_CONFLICT};
use crate::engine::lock;
use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use voice_bridge::{ControlError, EventLog};
use voice_meetings::Library;
use voice_protocol::{events, ScreenMode, StartedBy};
use voice_screen_files::caps::Capabilities;
use voice_screen_files::journal::{self, JournalReader, Line};
use voice_screen_files::monitors::{self, MonitorInfo};
use voice_screen_files::policy::{Part, Reason};
use voice_screen_files::screenfile::{self, ScreenFile};
use voice_screen_files::{control, paths};

#[cfg(windows)]
pub const SCREEN_EXE: &str = "rukoo-voice-screen.exe";
#[cfg(not(windows))]
pub const SCREEN_EXE: &str = "rukoo-voice-screen";

/// macOS' Screen Recording is off.
const EXIT_NO_PERMISSION: i32 = 5;
const REQUEST_WAIT: Duration = Duration::from_secs(1);
/// `stop` finalizes the video and drains OCR.
const STOP_WAIT: Duration = Duration::from_secs(5);
/// How long `probe` and `finalize` may run.
const TOOL_WAIT: Duration = Duration::from_secs(30);
/// How long a command waits for a starting screen process: one from Rukoo has 4 s after Voice read it.
const STARTING_PATIENCE: Duration = Duration::from_secs(3);

/// How the supervisor waits and retries; tests shorten it. Voice's meetings wait `handshake` for every Rukoo to hide
/// its windows and `reconnect` for one seen earlier to come back.
#[derive(Clone, Debug)]
pub struct ScreenTiming {
    pub poll: Duration,
    pub start_timeout: Duration,
    pub backoff: Vec<Duration>,
    pub stable_after: Duration,
    pub ping_failures: u32,
    pub handshake: Duration,
    pub end_wait: Duration,
    pub reconnect: Duration,
}

impl Default for ScreenTiming {
    fn default() -> ScreenTiming {
        ScreenTiming {
            poll: Duration::from_millis(500),
            start_timeout: Duration::from_secs(10),
            backoff: [500, 1000, 2000, 4000, 8000].into_iter().map(Duration::from_millis).collect(),
            stable_after: Duration::from_secs(60),
            ping_failures: 3,
            handshake: voice_protocol::STARTING_WAIT,
            end_wait: Duration::from_secs(10),
            reconnect: Duration::from_secs(5),
        }
    }
}

pub type FreeBytes = Arc<dyn Fn(&Path) -> Option<u64> + Send + Sync>;
/// How many Rukoo clients are connected now, and whether one completed `hello` earlier in this app run.
pub type RukooClients = Box<dyn Fn() -> (usize, bool) + Send + Sync>;
pub type ProtectionClients = Box<dyn Fn() -> Vec<u64> + Send + Sync>;
pub type ExcludePids = Box<dyn Fn() -> Vec<u32> + Send + Sync>;
type Reply<T> = Result<T, ControlError>;

pub struct ScreenOptions {
    pub data_dir: PathBuf,
    pub exe: PathBuf,
    /// Development only: `RUKOO_VOICE_TEST_SCREEN` and `RUKOO_VOICE_TEST_MONITOR`, as `--test` and `--monitor`.
    pub test: Option<String>,
    pub test_monitor: Option<String>,
    pub timing: ScreenTiming,
    pub free_bytes: Option<FreeBytes>,
}

/// What the supervisor tells the engine. `NoPermission`: macOS' Screen Recording is off, `refused` at the start.
#[derive(Clone, Debug, PartialEq)]
pub enum ScreenChange {
    Mode { id: String },
    Dropped { id: String, what: Part, reason: Reason },
    Moved { id: String, name: String },
    NoPermission { id: String, refused: bool, was_recording: bool },
    StoppedByUser { id: String },
    GaveUp { id: String },
    Monitors { count: usize },
}

/// `Starting` runs the start handshake before any launch; `Stopped` is over for this meeting.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Starting,
    Running,
    Restarting,
    Ending,
    Stopped,
}

type Slot<'a> = MutexGuard<'a, Option<ScreenLive>>;

struct ScreenLive {
    id: String,
    dir: PathBuf,
    mode: ScreenMode,
    phase: Phase,
    child: Option<Child>,
    file: Option<ScreenFile>,
    restarts: u32,
    alive_since: Instant,
    failed_pings: u32,
    status: Option<Value>,
    journal: JournalReader,
    dropped_video: Option<Reason>,
    dropped_frames: Option<Reason>,
    stopped: Option<String>,
    gave_up: bool,
    /// The grant is gone or the user stopped the capture: retrying can't help, and later drops have their own notice.
    no_permission: bool,
    monitors: Option<usize>,
    /// The pid last told which pids to leave out, and those pids.
    #[cfg(target_os = "macos")]
    excluded: Option<(u32, Vec<u32>)>,
}

impl ScreenLive {
    fn new(id: &str, dir: &Path, mode: ScreenMode, phase: Phase) -> ScreenLive {
        ScreenLive {
            id: id.to_string(),
            dir: dir.to_path_buf(),
            mode,
            phase,
            child: None,
            file: None,
            restarts: 0,
            alive_since: Instant::now(),
            failed_pings: 0,
            status: None,
            journal: JournalReader::new(dir),
            dropped_video: None,
            dropped_frames: None,
            stopped: None,
            gave_up: false,
            no_permission: false,
            monitors: None,
            #[cfg(target_os = "macos")]
            excluded: None,
        }
    }

    /// Reads the journal's new lines; only notes them unless `report` (lines from before an app restart aren't news).
    fn read_journal(&mut self, report: bool) -> Vec<ScreenChange> {
        let mut changes = Vec::new();
        for line in self.journal.poll().unwrap_or_default() {
            match line {
                Line::Mode { mode, .. } => {
                    if let Some(mode) = ScreenMode::parse(&mode) {
                        self.mode = mode;
                        if report {
                            changes.push(ScreenChange::Mode { id: self.id.clone() });
                        }
                    }
                }
                // Voice's own refusal at the launch, which only a Mac journals.
                #[cfg(target_os = "macos")]
                Line::Dropped { reason, .. } if reason == "permission" => self.no_permission = true,
                Line::Dropped { what, reason, .. } => {
                    let (Some(part), Some(reason)) = (Part::parse(&what), Reason::parse(&reason)) else { continue };
                    let slot = if part == Part::Video { &mut self.dropped_video } else { &mut self.dropped_frames };
                    if slot.is_none() {
                        *slot = Some(reason);
                        if report && !self.no_permission {
                            changes.push(ScreenChange::Dropped { id: self.id.clone(), what: part, reason });
                        }
                    }
                }
                Line::Monitor { name, reason, .. } if reason == "user" || reason == "lost" => {
                    if report {
                        changes.push(ScreenChange::Moved { id: self.id.clone(), name });
                    }
                }
                Line::StoppedByUser { .. } if !self.no_permission => {
                    self.no_permission = true;
                    if report {
                        changes.push(ScreenChange::StoppedByUser { id: self.id.clone() });
                    }
                }
                // Only a screen process that ran writes this line.
                Line::NoPermission { .. } if !self.no_permission => {
                    self.no_permission = true;
                    if report {
                        changes.push(ScreenChange::NoPermission {
                            id: self.id.clone(),
                            refused: false,
                            was_recording: true,
                        });
                    }
                }
                Line::Stop { reason, .. } => self.stopped = Some(reason),
                _ => {}
            }
        }
        // Both parts dropped: the frames' notice says the whole recording stopped, which a video notice contradicts.
        if changes.iter().any(|c| matches!(c, ScreenChange::Dropped { what: Part::Frames, .. })) {
            changes.retain(|c| !matches!(c, ScreenChange::Dropped { what: Part::Video, .. }));
        }
        changes
    }

    fn exited(&mut self) -> bool {
        self.child.as_mut().is_some_and(|child| !matches!(child.try_wait(), Ok(None)))
    }

    fn usable(&self) -> bool {
        !self.gave_up && self.dropped_frames.is_none() && self.stopped.is_none() && self.phase != Phase::Stopped
    }

    fn recording(&self) -> bool {
        self.mode != ScreenMode::Off && self.usable()
    }

    fn shown_mode(&self) -> ScreenMode {
        if !self.recording() {
            ScreenMode::Off
        } else if self.mode == ScreenMode::Video && self.dropped_video.is_some() {
            ScreenMode::Frames
        } else {
            self.mode
        }
    }
}

struct LiveView {
    mode: ScreenMode,
    phase: Phase,
    #[cfg(target_os = "macos")]
    no_permission: bool,
    file: Option<ScreenFile>,
    status: Option<Value>,
    video: bool,
    frames: bool,
}

pub struct ScreenSupervisor {
    lib: Library,
    logs: PathBuf,
    exe: PathBuf,
    test: Option<String>,
    test_monitor: Option<String>,
    timing: ScreenTiming,
    free_bytes: Option<FreeBytes>,
    log: Option<EventLog>,
    watch: Arc<super::WatchSlot<ScreenLive>>,
    acks: Mutex<HashMap<String, u32>>,
    acked: Condvar,
    clients: Mutex<Option<RukooClients>>,
    protection_clients: Mutex<Option<ProtectionClients>>,
    exclude_pids: Mutex<Option<ExcludePids>>,
    mode_change: Mutex<()>,
    mode_acks: Mutex<Option<ModeProtection>>,
    mode_acked: Condvar,
    caps: OnceLock<Capabilities>,
    on_change: Box<dyn Fn(ScreenChange) + Send + Sync>,
}

struct ModeProtection {
    meeting: String,
    request: String,
    pending: HashSet<u64>,
    acked: HashSet<u64>,
}

impl ScreenSupervisor {
    pub fn new(
        opts: ScreenOptions,
        log: Option<EventLog>,
        on_change: impl Fn(ScreenChange) + Send + Sync + 'static,
    ) -> io::Result<Arc<ScreenSupervisor>> {
        let supervisor = Arc::new(ScreenSupervisor {
            lib: Library::open(&opts.data_dir)?,
            logs: voice_core::paths::logs_dir(&opts.data_dir),
            exe: opts.exe,
            test: opts.test,
            test_monitor: opts.test_monitor,
            timing: opts.timing,
            free_bytes: opts.free_bytes,
            log,
            watch: super::WatchSlot::new(),
            acks: Mutex::new(HashMap::new()),
            acked: Condvar::new(),
            clients: Mutex::new(None),
            protection_clients: Mutex::new(None),
            exclude_pids: Mutex::new(None),
            mode_change: Mutex::new(()),
            mode_acks: Mutex::new(None),
            mode_acked: Condvar::new(),
            caps: OnceLock::new(),
            on_change: Box::new(on_change),
        });
        supervisor.watch.spawn("screen-watchdog", &supervisor, supervisor.timing.poll, Self::check)?;
        Ok(supervisor)
    }

    /// Without it, the start handshake never waits.
    pub fn set_rukoo_clients(&self, clients: RukooClients) {
        *lock(&self.clients) = Some(clients);
    }

    pub fn set_protection_clients(&self, clients: ProtectionClients) {
        *lock(&self.protection_clients) = Some(clients);
    }

    /// macOS: launches pass them as `--exclude-pid`, and the watchdog sends `exclude` when they change.
    pub fn set_exclude_pids(&self, pids: ExcludePids) {
        *lock(&self.exclude_pids) = Some(pids);
    }

    fn protection_clients(&self) -> HashSet<u64> {
        lock(&self.protection_clients).as_ref().map_or_else(HashSet::new, |clients| clients().into_iter().collect())
    }

    fn exclude_pids(&self) -> Vec<u32> {
        let mut pids = lock(&self.exclude_pids).as_ref().map_or_else(Vec::new, |pids| pids());
        pids.sort_unstable();
        pids.dedup();
        pids
    }

    /// A process from an older Voice keeps its command line's pids; only a request that didn't arrive is retried.
    #[cfg(target_os = "macos")]
    fn send_exclude(&self, id: &str, file: &ScreenFile, pids: Vec<u32>) {
        let reply = match request(file, json!({ "cmd": "exclude", "pids": pids }), REQUEST_WAIT) {
            Ok(reply) => reply,
            Err(e) => {
                log::warn!("screen: {id}: couldn't send the pids to leave out: {e}");
                return;
            }
        };
        if reply["ok"] != true {
            log::warn!("screen: {id}: the screen process refused the pids to leave out: {reply}");
        }
        if let Some(live) = self.lock().as_mut().filter(|l| l.id == id && l.file.as_ref() == Some(file)) {
            live.excluded = Some((file.pid, pids));
        }
    }

    pub fn ack_mode(&self, id: &str, request: &str, connection: u64) {
        let mut round = lock(&self.mode_acks);
        if let Some(round) = round.as_mut().filter(|round| round.meeting == id && round.request == request) {
            if round.pending.remove(&connection) {
                round.acked.insert(connection);
            }
        }
        self.mode_acked.notify_all();
    }

    fn protect_mode(&self, id: &str, mode: ScreenMode, deadline: Instant) -> Reply<()> {
        let clients = self.protection_clients();
        if clients.is_empty() {
            return Ok(());
        }
        let log = self.log.as_ref().ok_or_else(|| ControlError::failed("Voice cannot request window protection."))?;
        let request = voice_protocol::new_instance().map_err(failed)?;
        let round =
            ModeProtection { meeting: id.into(), request: request.clone(), pending: clients, acked: HashSet::new() };
        *lock(&self.mode_acks) = Some(round);
        let until = deadline.min(Instant::now() + self.timing.handshake.max(Duration::from_secs(2)));
        let starting = json!({ "screen": mode, "request": request });
        let announce = || log.append(events::MEETING_STARTING, Some(id), starting.clone()).map_err(failed);
        let result = (|| {
            announce()?;
            loop {
                let connected = self.protection_clients();
                let mut locked = lock(&self.mode_acks);
                let round = locked.as_mut().expect("mode changes are serialized");
                round.pending.retain(|connection| connected.contains(connection));
                let joined: Vec<u64> =
                    connected.difference(&round.acked).filter(|c| !round.pending.contains(c)).copied().collect();
                if !joined.is_empty() {
                    round.pending.extend(joined);
                    drop(locked);
                    // A client's welcome may include the previous announcement as history.
                    announce()?;
                    continue;
                }
                if round.pending.is_empty() {
                    return Ok(());
                }
                ensure(Instant::now() < until, || {
                    ControlError::failed(
                        "Rukoo could not protect all its windows. The screen recording was not changed.",
                    )
                })?;
                let _ = self.mode_acked.wait_timeout(locked, Duration::from_millis(25));
            }
        })();
        *lock(&self.mode_acks) = None;
        result
    }

    pub fn set_mode(&self, id: &str, mode: ScreenMode, monitor: Option<&str>, deadline: Instant) -> Reply<Value> {
        let _change = loop {
            if let Ok(change) = self.mode_change.try_lock() {
                break change;
            }
            ensure(Instant::now() < deadline, || ControlError::failed("Another screen change is still in progress."))?;
            thread::sleep(Duration::from_millis(10));
        };
        ensure(Instant::now() < deadline, || ControlError::failed("The screen change deadline elapsed."))?;
        let dir = self.lib.dir(id).ok_or_else(no_meeting)?;
        ensure(self.recording_now(dir.path()), || ControlError::not_recording("The meeting does not record now."))?;
        ensure(self.available(), || ControlError::not_available("This computer cannot record the screen."))?;
        if self.lock().as_ref().is_none_or(|live| live.id != id) {
            if mode == ScreenMode::Off && monitor.is_none() {
                return Ok(json!({ "screen": mode }));
            }
            *self.lock() = Some(ScreenLive::new(id, dir.path(), ScreenMode::Off, Phase::Starting));
            self.watch.changed.notify_all();
            // Start inert, so a requested monitor is selected before the first capture.
            self.first_launch(id, dir.path(), ScreenMode::Off, journal_has_content(dir.path()));
        }
        let view = self.live_of(id, deadline)?;
        let unavailable = || ControlError::not_available("The screen recorder is not available.");
        let file = view.file.filter(|_| view.phase == Phase::Running).ok_or_else(unavailable)?;
        ensure(self.recording_now(dir.path()), || {
            ControlError::not_recording("The meeting stopped while the screen recorder was starting.")
        })?;
        // Clients that connected while the inert process started count too, right before capture is enabled.
        if mode != ScreenMode::Off {
            self.protect_mode(id, mode, deadline)?;
        }
        let body = json!({ "cmd": "mode", "mode": mode, "monitor": monitor });
        let reply = request_until(&file, body, deadline).map_err(failed)?;
        ensure(reply["ok"] == true, || ControlError::not_available("The screen recording could not be changed."))?;
        let (changes, actual) = {
            let mut slot = self.lock();
            let stopped = || ControlError::not_recording("The meeting stopped.");
            let live = slot.as_mut().filter(|live| live.id == id).ok_or_else(stopped)?;
            let changes = live.read_journal(true);
            live.mode = mode;
            live.status = None;
            (changes, live.shown_mode())
        };
        self.emit(changes);
        Ok(json!({ "screen": actual }))
    }

    fn rukoo_clients(&self) -> (usize, bool) {
        lock(&self.clients).as_ref().map_or((0, false), |f| f())
    }

    fn emit(&self, changes: impl IntoIterator<Item = ScreenChange>) {
        changes.into_iter().for_each(&self.on_change);
    }

    fn release(&self, slot: Slot<'_>, changes: Vec<ScreenChange>) {
        drop(slot);
        self.watch.changed.notify_all();
        self.emit(changes);
    }

    fn lock(&self) -> Slot<'_> {
        lock(&self.watch.live)
    }

    /// Runs `rukoo-voice-screen probe` once on a thread of its own, keeps its answer and reports the monitors.
    pub fn probe_async(self: &Arc<Self>) {
        if !self.exe.is_file() || self.caps.get().is_some() {
            return;
        }
        let weak = Arc::downgrade(self);
        let _ = thread::Builder::new().name("screen-probe".into()).spawn(move || {
            let Some(this) = weak.upgrade() else { return };
            match this.run_probe() {
                Ok(caps) => {
                    let count = caps.monitors.len();
                    let _ = this.caps.set(caps);
                    this.emit([ScreenChange::Monitors { count }]);
                }
                Err(e) => log::warn!("screen: probe failed: {e}"),
            }
        });
    }

    fn run_probe(&self) -> Result<Capabilities, String> {
        let mut child = self.spawn_tool(&[&"probe"], Stdio::piped(), "screen-probe.log")?;
        let mut stdout = child.stdout.take().ok_or("no stdout")?;
        let reader = thread::spawn(move || {
            let mut out = Vec::new();
            let _ = stdout.read_to_end(&mut out);
            out
        });
        let status = wait_child(&mut child, TOOL_WAIT).ok_or("it didn't answer in time")?;
        let out = reader.join().unwrap_or_default();
        if !status.success() {
            return Err(format!("it exited with {status}"));
        }
        serde_json::from_slice(&out).map_err(|e| format!("its answer didn't parse: {e}"))
    }

    pub fn capabilities(&self) -> Option<Capabilities> {
        self.caps.get().cloned()
    }

    #[cfg(windows)]
    pub(crate) fn occupied(&self) -> bool {
        self.lock().is_some()
    }

    pub fn available(&self) -> bool {
        self.exe.is_file() && self.caps.get().is_none_or(|caps| caps.capture)
    }

    /// At start, after the controller's: finishes or stops the screen part of every meeting that stopped recording.
    pub fn recover(&self, live: Option<&str>) {
        for dir in self.lib.dirs() {
            let id = dir.id().as_str();
            if Some(id) == live || journal_history(dir.path()).is_none_or(|history| history.stopped.is_some()) {
                continue;
            }
            if let Some(file) = screenfile::live(dir.path()) {
                // It stops at the timeline's stop on its own; this makes sure.
                let _ = request(&file, json!({"cmd": "stop"}), STOP_WAIT);
            } else {
                self.finalize(id, dir.path(), "interrupted");
            }
        }
    }

    /// A meeting started: launches on its own thread, after the start handshake for one Voice started.
    pub fn begin(self: &Arc<Self>, id: &str) {
        let Some(dir) = self.lib.dir(id) else { return };
        let Ok(meeting) = dir.meeting() else { return };
        if meeting.screen == ScreenMode::Off || !self.exe.is_file() {
            return;
        }
        {
            let mut slot = self.lock();
            if slot.as_ref().is_some_and(|l| l.id == id) {
                return;
            }
            *slot = Some(ScreenLive::new(id, dir.path(), meeting.screen, Phase::Starting));
            self.watch.changed.notify_all();
        }
        let (this, id, path) = (Arc::clone(self), id.to_string(), dir.path().to_path_buf());
        let _ = thread::Builder::new().name("screen-begin".into()).spawn(move || {
            if meeting.started_by == StartedBy::Voice {
                this.handshake(&id, meeting.screen);
            }
            this.first_launch(&id, &path, meeting.screen, false);
        });
    }

    /// After an app restart: reattaches the screen process, or relaunches it with `--resume` when it died meanwhile.
    pub fn reattach(self: &Arc<Self>, id: &str) {
        let Some(dir) = self.lib.dir(id) else { return };
        let Ok(meeting) = dir.meeting() else { return };
        if meeting.screen == ScreenMode::Off && !paths::journal_path(dir.path()).is_file() {
            return;
        }
        let mut live = ScreenLive::new(id, dir.path(), meeting.screen, Phase::Running);
        live.read_journal(false);
        let running = screenfile::live(dir.path());
        {
            let mut slot = self.lock();
            if slot.as_ref().is_some_and(|l| l.id == id) {
                return;
            }
            if live.stopped.is_some() {
                live.phase = Phase::Stopped;
                *slot = Some(live);
                return;
            }
            if let Some(file) = running {
                live.file = Some(file);
                *slot = Some(live);
                // Waiters wake after the slot is released.
                drop(slot);
                self.watch.changed.notify_all();
                return;
            }
            if !self.exe.is_file() {
                return;
            }
            live.phase = Phase::Starting;
            *slot = Some(live);
            self.watch.changed.notify_all();
        }
        let (this, id, path) = (Arc::clone(self), id.to_string(), dir.path().to_path_buf());
        let resume = journal_has_content(&path);
        let _ = thread::Builder::new().name("screen-begin".into()).spawn(move || {
            let journaled = journal_history(&path).and_then(|h| h.mode).and_then(|m| ScreenMode::parse(&m));
            let mode = journaled.unwrap_or(meeting.screen);
            if mode != ScreenMode::Off {
                this.handshake(&id, mode);
            }
            this.first_launch(&id, &path, mode, resume);
        });
    }

    fn first_launch(&self, id: &str, dir: &Path, mode: ScreenMode, resume: bool) {
        match self.lock().as_mut() {
            // The end of the meeting waits for a launch under way, as for a restart.
            Some(live) if live.id == id && live.phase == Phase::Starting => live.phase = Phase::Restarting,
            _ => return,
        }
        let result = self.launch(id, dir, mode, resume);
        self.launched(id, dir, result, "the screen process didn't start");
    }

    /// Takes a launch's process, unless the meeting ended meanwhile; the watchdog's next round handles a failure.
    fn launched(&self, id: &str, dir: &Path, result: Launch<ScreenFile>, failure: &str) {
        let mut slot = self.lock();
        let Some(live) = slot.as_mut().filter(|l| l.id == id && l.phase == Phase::Restarting) else { return };
        live.phase = Phase::Running;
        live.failed_pings = 0;
        match result {
            Ok((child, file)) => {
                live.child = Some(child);
                live.file = Some(file);
                live.alive_since = Instant::now();
            }
            Err(e) if cfg!(target_os = "macos") && e.code == Some(EXIT_NO_PERMISSION) => {
                return self.refused_without_permission(slot, id, dir, &e.message);
            }
            // Another screen process records into it after all and is alive, so this restart doesn't count.
            Err(e) if e.code == Some(EXIT_BUSY) => {
                live.restarts = live.restarts.saturating_sub(1);
                live.file = screenfile::live(dir);
            }
            Err(e) => log::warn!("screen: {id}: {failure}: {}", e.message),
        }
        self.release(slot, Vec::new());
    }

    /// Without the grant no retry can work: the screen part ends now and the notice names the setting.
    fn refused_without_permission(&self, mut slot: Slot<'_>, id: &str, dir: &Path, message: &str) {
        if let Some(live) = slot.as_mut().filter(|l| l.id == id) {
            live.phase = Phase::Stopped;
            live.gave_up = true;
            live.no_permission = true;
        }
        self.release(slot, Vec::new());
        log::warn!("screen: {id}: the screen process won't start without permission: {message}");
        let was_recording = journal_has_content(dir);
        if was_recording {
            self.finalize(id, dir, "failed");
        } else {
            // Else nothing tells Rukoo the screen doesn't record, and it holds back notifications until the end.
            #[cfg(target_os = "macos")]
            journal_refusal(dir).unwrap_or_else(|e| log::warn!("screen: {id}: couldn't journal the refusal: {e}"));
        }
        self.emit([ScreenChange::NoPermission { id: id.to_string(), refused: true, was_recording }]);
    }

    /// `meeting.starting`, then up to `handshake` for every connected Rukoo's `meeting.protected`.
    fn handshake(&self, id: &str, mode: ScreenMode) {
        let Some(log) = &self.log else { return };
        let (connected, seen) = self.rukoo_clients();
        if (connected == 0 && !seen) || !self.announce(log, id, mode) {
            return;
        }
        if connected > 0 {
            return self.wait_acks(id, connected);
        }
        let deadline = Instant::now() + self.timing.reconnect;
        let back = loop {
            if !self.lock().as_ref().is_some_and(|l| l.id == id && l.phase == Phase::Starting) {
                return;
            }
            let (connected, _) = self.rukoo_clients();
            if connected > 0 {
                break connected;
            }
            if Instant::now() >= deadline {
                lock(&self.acks).remove(id);
                return;
            }
            thread::sleep(Duration::from_millis(25));
        };
        // Its replay holds the first announcement, which Rukoo treats as history.
        if self.announce(log, id, mode) {
            self.wait_acks(id, back);
        }
    }

    fn announce(&self, log: &EventLog, id: &str, mode: ScreenMode) -> bool {
        lock(&self.acks).insert(id.to_string(), 0);
        let Err(e) = log.append(events::MEETING_STARTING, Some(id), json!({ "screen": mode })) else { return true };
        log::warn!("screen: {id}: meeting.starting wasn't logged: {e}");
        lock(&self.acks).remove(id);
        false
    }

    fn wait_acks(&self, id: &str, wanted: usize) {
        let deadline = Instant::now() + self.timing.handshake;
        let mut acks = lock(&self.acks);
        loop {
            let got = acks.get(id).copied().unwrap_or(0) as usize;
            let now = Instant::now();
            if got >= wanted || now >= deadline {
                break;
            }
            acks = self.acked.wait_timeout(acks, deadline - now).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
        acks.remove(id);
    }

    pub fn ack(&self, id: &str) {
        if let Some(count) = lock(&self.acks).get_mut(id) {
            *count += 1;
        }
        self.acked.notify_all();
    }

    /// Forwards a pause or resume at once; the timeline says the same a moment later, for a restarted process too.
    pub fn pause(&self, id: &str, paused: bool) {
        let file =
            self.lock().as_ref().filter(|l| l.id == id && l.phase == Phase::Running).and_then(|l| l.file.clone());
        let cmd = if paused { "pause" } else { "resume" };
        if let Some(Err(e)) = file.map(|file| request(&file, json!({ "cmd": cmd }), REQUEST_WAIT)) {
            log::warn!("screen: {id}: {cmd} didn't reach the screen process: {e}");
        }
    }

    /// The meeting ended. Blocks up to `end_wait` plus 10 s: call it off the event thread.
    pub fn end(&self, id: &str) {
        let deadline = Instant::now() + self.timing.end_wait;
        {
            let mut slot = self.lock();
            // A restart in progress finishes first, so its process isn't lost.
            while slot.as_ref().is_some_and(|l| l.id == id && l.phase == Phase::Restarting) && Instant::now() < deadline
            {
                slot = self.watch.wait(slot, Duration::from_millis(100));
            }
            match slot.as_mut() {
                Some(live) if live.id == id => match live.phase {
                    // Nothing will write `stop` but this, or the meeting waits `SCREEN_STOP_WAIT`.
                    Phase::Starting => {
                        let taken = slot.take();
                        drop(slot);
                        self.watch.changed.notify_all();
                        self.acked.notify_all();
                        if let Some(mut live) = taken {
                            if self.finalize(id, &live.dir, "interrupted") {
                                self.emit(live.read_journal(true));
                            }
                        }
                        return;
                    }
                    Phase::Stopped => {
                        *slot = None;
                        return;
                    }
                    _ => live.phase = Phase::Ending,
                },
                _ => return,
            }
        }
        if !self.wait_gone(id, deadline) {
            let file = self.lock().as_ref().and_then(|l| l.file.clone());
            if let Some(file) = file {
                let _ = request(&file, json!({"cmd": "stop"}), STOP_WAIT);
            }
            self.wait_gone(id, Instant::now() + STOP_WAIT);
        }
        let taken = self.lock().take_if(|live| live.id == id);
        self.watch.changed.notify_all();
        let Some(mut live) = taken else { return };
        self.emit(live.read_journal(true));
        if live.stopped.is_none()
            && screenfile::live(&live.dir).is_none()
            && self.finalize(id, &live.dir, "interrupted")
        {
            self.emit(live.read_journal(true));
        }
    }

    fn wait_gone(&self, id: &str, deadline: Instant) -> bool {
        let mut last_live_check = None::<Instant>;
        loop {
            let mut slot = self.lock();
            let Some(live) = slot.as_mut().filter(|l| l.id == id) else { return true };
            let changes = live.read_journal(true);
            let exited = live.exited();
            let done = live.stopped.is_some() || exited;
            let check_file =
                live.child.is_none() && last_live_check.is_none_or(|at| at.elapsed() >= Duration::from_millis(500));
            let dir = live.dir.clone();
            drop(slot);
            self.emit(changes);
            if done {
                return true;
            }
            if check_file {
                last_live_check = Some(Instant::now());
                if screenfile::live(&dir).is_none() {
                    return true;
                }
            }
            if Instant::now() >= deadline {
                return false;
            }
            thread::sleep(Duration::from_millis(50));
        }
    }

    /// `screen.get`, by `deadline`: without time left to ask the screen process, from the watchdog's last status.
    pub fn describe(&self, id: &str, deadline: Instant) -> Reply<Value> {
        let other = self.lock().as_ref().is_none_or(|live| live.id != id);
        if other && self.lib.dir(id).is_some_and(|dir| self.recording_now(dir.path())) && self.available() {
            let monitors = self.monitor_list(&Value::Null);
            let off = json!({ "screen": "off", "state": "off", "video": false, "frames": false, "monitor": null,
                "monitors": monitors });
            return Ok(off);
        }
        let view = self.live_of(id, deadline)?;
        let until = || deadline.min(Instant::now() + REQUEST_WAIT);
        let running = view.file.as_ref().filter(|_| view.phase == Phase::Running);
        let fresh = running.and_then(|file| request_until(file, json!({"cmd": "status"}), until()).ok());
        let status = fresh.filter(|s| s["ok"] == true).or(view.status).unwrap_or(Value::Null);
        let state = match view.phase {
            Phase::Running if view.mode == ScreenMode::Off => "off",
            Phase::Starting | Phase::Restarting => "starting",
            Phase::Running if view.frames => match status["state"].as_str() {
                Some(state @ ("starting" | "recording" | "paused" | "locked")) => state,
                Some("stopped" | "stopping") => "stopped",
                _ => "recording",
            },
            Phase::Running | Phase::Stopped | Phase::Ending => "stopped",
        };
        let live = state != "stopped";
        // The journal knows of every drop; the status says so a moment sooner.
        let on = |part: &str, known: bool| live && known && status[part].as_bool() != Some(false);
        let monitor = |m: &MonitorInfo| {
            json!({ "id": m.id, "name": m.name, "width": m.width, "height": m.height,
            "primary": m.primary })
        };
        let monitors: Vec<Value> = self.monitor_list(&status).iter().map(monitor).collect();
        // macOS: without the grant, or stopped by the user, nothing records again; Rukoo hears `off`.
        #[cfg(target_os = "macos")]
        let screen = if view.no_permission { ScreenMode::Off } else { view.mode };
        #[cfg(not(target_os = "macos"))]
        let screen = view.mode;
        Ok(json!({ "screen": screen, "state": state, "video": on("video", view.video),
            "frames": on("frames", view.frames), "monitor": status["monitor"].as_str().filter(|_| live),
            "monitors": monitors }))
    }

    fn monitor_list(&self, status: &Value) -> Vec<MonitorInfo> {
        let listed: Option<Vec<MonitorInfo>> =
            status.get("monitors").and_then(|m| serde_json::from_value(m.clone()).ok());
        let list = listed.unwrap_or_else(|| self.caps.get().map(|caps| caps.monitors.clone()).unwrap_or_default());
        monitors::ordered(&list)
    }

    /// The live meeting for `screen.get` and `screen.select`, waiting for a starting process.
    fn live_of(&self, id: &str, deadline: Instant) -> Reply<LiveView> {
        let dir = self.lib.dir(id).ok_or_else(no_meeting)?;
        let until = deadline.min(Instant::now() + STARTING_PATIENCE);
        let mut slot = self.lock();
        while slot.as_ref().is_some_and(|l| l.id == id && matches!(l.phase, Phase::Starting | Phase::Restarting)) {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            slot = self.watch.wait(slot, left.min(Duration::from_millis(100)));
        }
        let not_recording = || ControlError::not_recording("The meeting doesn't record now.");
        match slot.as_ref().filter(|live| live.id == id) {
            Some(live) if live.phase == Phase::Ending => Err(not_recording()),
            Some(live) => Ok(LiveView {
                mode: live.mode,
                phase: live.phase,
                #[cfg(target_os = "macos")]
                no_permission: live.no_permission,
                file: live.file.clone(),
                status: live.status.clone(),
                video: live.recording() && live.mode == ScreenMode::Video && live.dropped_video.is_none(),
                frames: live.recording(),
            }),
            None => {
                drop(slot);
                let screenless = || ControlError::not_available("The meeting doesn't record the screen.");
                Err(if self.recording_now(dir.path()) { screenless() } else { not_recording() })
            }
        }
    }

    fn recording_now(&self, dir: &Path) -> bool {
        voice_meetings::MeetingDir::at(dir).is_some_and(|d| !d.stopped())
    }

    /// `screen.select`: records that monitor by `deadline` and returns its id.
    pub fn select(&self, id: &str, monitor: &str, deadline: Instant) -> Reply<String> {
        let view = self.live_of(id, deadline)?;
        let stopped = || ControlError::not_available("The screen recording stopped.");
        ensure(view.frames && view.phase != Phase::Stopped, stopped)?;
        let starting = || ControlError::failed("The screen recorder is starting.");
        let file = view.file.filter(|_| view.phase == Phase::Running).ok_or_else(starting)?;
        let reply = request_until(&file, json!({"cmd": "monitor", "id": monitor}), deadline)
            .map_err(|e| ControlError::failed(format!("The screen recorder didn't answer: {e}")))?;
        if reply["ok"] == true {
            return Ok(reply["monitor"].as_str().unwrap_or(monitor).to_string());
        }
        match reply["error"].as_str().unwrap_or_default() {
            "unknown_monitor" => Err(ControlError::not_found("There is no monitor with that id.")),
            "stopped" => Err(stopped()),
            other => Err(ControlError::failed(format!("The screen recorder refused: {other}"))),
        }
    }

    /// The mode a meeting records with: its journal's or `meeting.json`'s, `off` once it stopped for good.
    pub fn mode_of(&self, id: &str) -> ScreenMode {
        if let Some(live) = self.lock().as_ref().filter(|l| l.id == id) {
            return if live.recording() { live.mode } else { ScreenMode::Off };
        }
        self.lib.dir(id).map_or_else(ScreenMode::default, |dir| {
            let history = journal_history(dir.path());
            let journaled = history.as_ref().and_then(|h| h.mode.as_deref()).and_then(ScreenMode::parse);
            let mode = journaled.or_else(|| dir.meeting().ok().map(|m| m.screen)).unwrap_or_default();
            match history {
                Some(history) if history.dropped_frames.is_some() => ScreenMode::Off,
                Some(history) if mode == ScreenMode::Video && history.dropped_video.is_some() => ScreenMode::Frames,
                _ => mode,
            }
        })
    }

    /// The pill: the mode it records now, and whether the screen button can move it to another monitor.
    pub fn pill_state(&self, id: &str) -> (ScreenMode, bool) {
        let known = self.lock().as_ref().filter(|l| l.id == id).map(|live| (live.shown_mode(), live.usable()));
        let (mode, usable) = known.unwrap_or_else(|| (self.mode_of(id), true));
        (mode, usable && self.available())
    }

    pub fn free_bytes(&self) -> Option<u64> {
        self.free_bytes.as_ref().and_then(|f| f(self.lib.root()))
    }

    pub fn shutdown(&self) {
        self.watch.stop();
        self.acked.notify_all();
        self.watch.join();
    }

    fn launch(&self, id: &str, dir: &Path, mode: ScreenMode, resume: bool) -> Launch<ScreenFile> {
        let mut command = Command::new(&self.exe);
        command.arg("record").arg("--meeting").arg(dir).arg("--mode").arg(mode.as_str());
        command.args(resume.then_some("--resume"));
        command.args(self.test_monitor.iter().flat_map(|monitor| ["--monitor", monitor.as_str()]));
        command.args(self.test.iter().flat_map(|test| ["--test", test.as_str()]));
        // Every connected Rukoo's pid, so its windows stay out of the recording.
        command.args(self.exclude_pids().into_iter().flat_map(|pid| ["--exclude-pid".to_string(), pid.to_string()]));
        let log = format!("screen-{id}.log");
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(log_stdio(&self.logs, &log));
        let answers =
            |file: &ScreenFile| request(file, json!({"cmd": "status"}), REQUEST_WAIT).is_ok_and(|r| r["ok"] == true);
        let ready = |pid| screenfile::read(dir).filter(|file| file.pid == pid && answers(file));
        let quitting = || self.watch.stopped.load(Ordering::SeqCst);
        launch_detached(&mut command, &self.logs.join(&log), self.timing.start_timeout, quitting, ready)
    }

    fn spawn_tool(&self, args: &[&dyn AsRef<OsStr>], stdout: Stdio, log: &str) -> Result<Child, String> {
        let mut command = Command::new(&self.exe);
        command
            .args(args.iter().map(|arg| arg.as_ref()))
            .stdin(Stdio::null())
            .stdout(stdout)
            .stderr(log_stdio(&self.logs, log));
        no_window(&mut command);
        command.spawn().map_err(|e| format!("{} couldn't run: {e}", self.exe.display()))
    }

    /// `rukoo-voice-screen finalize`: repairs the last video file and ends the journal with `stop`. Logs a failure.
    fn finalize(&self, id: &str, dir: &Path, reason: &str) -> bool {
        let finished = (|| {
            if !self.exe.is_file() {
                return Err(format!("{} is missing", self.exe.display()));
            }
            let log = format!("screen-{id}.log");
            let mut child =
                self.spawn_tool(&[&"finalize", &"--meeting", &dir, &"--reason", &reason], Stdio::null(), &log)?;
            match wait_child(&mut child, TOOL_WAIT) {
                Some(status) if status.success() || status.code() == Some(EXIT_CONFLICT) => Ok(()),
                Some(status) => Err(format!("finalize exited with {status}")),
                None => Err("finalize didn't finish in time".into()),
            }
        })();
        if let Err(e) = &finished {
            log::warn!("screen: {id}: couldn't finish the screen journal: {e}");
        }
        finished.is_ok()
    }

    /// One watchdog round. The status request runs without the slot's lock, so a slow process holds nothing up.
    fn check(&self) {
        // Read before the slot's lock: the bridge answers it under a lock of its own.
        #[cfg(target_os = "macos")]
        let wanted = self.exclude_pids();
        let (id, file, exited, mut changes) = {
            let mut slot = self.lock();
            let Some(live) = slot.as_mut().filter(|live| live.phase == Phase::Running) else { return };
            let changes = live.read_journal(true);
            (live.id.clone(), live.file.clone(), live.exited(), changes)
        };
        let alive = file.as_ref().filter(|_| !exited);
        let status = alive.and_then(|file| request(file, json!({"cmd": "status"}), REQUEST_WAIT).ok());
        let mut slot = self.lock();
        let Some(live) = slot.as_mut().filter(|l| l.id == id && l.phase == Phase::Running && l.file == file) else {
            // The meeting ended or its process changed meanwhile; the next round looks again.
            drop(slot);
            return self.emit(changes);
        };
        if let Some(status) = status.filter(|r| r["ok"] == true) {
            live.failed_pings = 0;
            if live.restarts > 0 && live.alive_since.elapsed() >= self.timing.stable_after {
                live.restarts = 0;
            }
            if let Some(count) = status["monitors"].as_array().map(Vec::len).filter(|&c| Some(c) != live.monitors) {
                live.monitors = Some(count);
                changes.push(ScreenChange::Monitors { count });
            }
            live.status = Some(status);
            #[cfg(target_os = "macos")]
            let exclude = file.clone().filter(|file| live.excluded.as_ref() != Some(&(file.pid, wanted.clone())));
            drop(slot);
            #[cfg(target_os = "macos")]
            if let Some(file) = exclude {
                self.send_exclude(&id, &file, wanted);
            }
            return self.emit(changes);
        }
        if !exited && live.file.is_some() && live.stopped.is_none() {
            live.failed_pings += 1;
            // Without a process handle (reattached), a few missed checks mean it's gone.
            if live.child.is_some() || live.failed_pings < self.timing.ping_failures {
                drop(slot);
                return self.emit(changes);
            }
        }
        self.died(slot, changes);
    }

    /// The process is gone: ends the screen part, or restarts it with `--resume` after the backoff.
    fn died(&self, mut slot: Slot<'_>, mut changes: Vec<ScreenChange>) {
        let live = slot.as_mut().expect("called with a live screen");
        changes.extend(live.read_journal(true));
        live.child = None;
        live.file = None;
        if live.stopped.is_some() {
            live.phase = Phase::Stopped;
            return self.release(slot, changes);
        }
        let (id, dir, mode) = (live.id.clone(), live.dir.clone(), live.mode);
        if !self.recording_now(&dir) {
            live.phase = Phase::Stopped;
            self.release(slot, changes);
            self.finalize(&id, &dir, "interrupted");
            return;
        }
        let max = self.timing.backoff.len() as u32;
        if live.restarts >= max {
            live.phase = Phase::Stopped;
            live.gave_up = true;
            self.release(slot, changes);
            self.finalize(&id, &dir, "failed");
            if let Some(live) = self.lock().as_mut().filter(|l| l.id == id) {
                live.read_journal(false);
            }
            log::warn!("screen: {id}: the screen process stopped {max} times in a row; gave up");
            return self.emit([ScreenChange::GaveUp { id }]);
        }
        live.restarts += 1;
        live.phase = Phase::Restarting;
        let attempt = live.restarts;
        let delay = self.timing.backoff[(attempt - 1) as usize];
        drop(slot);
        self.emit(changes);
        let result = self.watch.backoff(delay).and_then(|()| {
            log::warn!("screen: {id}: restarting the screen process (attempt {attempt})");
            self.launch(&id, &dir, mode, journal_has_content(&dir))
        });
        self.launched(&id, &dir, result, "restart failed");
    }
}

impl Drop for ScreenSupervisor {
    fn drop(&mut self) {
        self.watch.stop();
    }
}

fn ensure(ok: bool, error: impl FnOnce() -> ControlError) -> Reply<()> {
    if ok {
        Ok(())
    } else {
        Err(error())
    }
}

fn failed(e: impl ToString) -> ControlError {
    ControlError::failed(e.to_string())
}

fn no_meeting() -> ControlError {
    ControlError::not_found("There is no meeting with that id.")
}

fn request(file: &ScreenFile, body: Value, timeout: Duration) -> io::Result<Value> {
    control::request(file.port, &file.token, body, timeout)
}

fn request_until(file: &ScreenFile, body: Value, deadline: Instant) -> io::Result<Value> {
    control::request_until(file.port, &file.token, body, deadline)
}

fn journal_history(dir: &Path) -> Option<journal::History> {
    let lines = paths::journal_path(dir).is_file().then(|| journal::read_all(dir).ok())??;
    Some(journal::History::from_lines(&lines))
}

fn journal_has_content(dir: &Path) -> bool {
    fs::metadata(paths::journal_path(dir)).is_ok_and(|m| m.len() > 0)
}

/// Frames dropped for `permission` and `stop` at the recorder's latest time, for the `dropped` mark Rukoo hears.
#[cfg(target_os = "macos")]
fn journal_refusal(dir: &Path) -> io::Result<()> {
    let timeline = voice_meetings::MeetingDir::at(dir).map(|meeting| meeting.timeline());
    let t = timeline.and_then(|lines| lines.iter().filter_map(|line| line.t()).max()).unwrap_or(0);
    let mut journal = journal::JournalWriter::open(dir).map_err(|e| match e {
        journal::OpenError::Busy => io::Error::other("another process writes the screen journal"),
        journal::OpenError::Io(e) => e,
    })?;
    journal.write(&Line::Dropped { t, what: "frames".into(), reason: "permission".into() })?;
    journal.write(&Line::Stop { t, reason: "dropped".into() })?;
    journal.sync();
    Ok(())
}

fn wait_child(child: &mut Child, timeout: Duration) -> Option<std::process::ExitStatus> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// A console program run from a windowed app: no console window flashes up.
fn no_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}
