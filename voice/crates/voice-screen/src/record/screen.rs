//! The running screen session on the main thread: journal, clock, drop rules, capture and video files.
//! Everything else talks to it through one queue of `Ev`. It follows the recorder's timeline every 250 ms
//! and stops after a minute of awake time without the recorder: the screen never records without audio.

use std::fs;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, SyncSender};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use voice_screen_files::clock::{Fed, ScreenClock, REANCHOR_SPLIT_MS};
#[cfg(target_os = "macos")]
use voice_screen_files::control;
use voice_screen_files::control::Request;
use voice_screen_files::frames::{own_thumb, Decision, Saver, Thumb, CHANGE};
use voice_screen_files::gate::{Gate, VideoGate};
use voice_screen_files::journal::{JournalWriter, Line};
use voice_screen_files::monitors::{self, MonitorInfo};
use voice_screen_files::policy::{DropState, EncoderStep, Part, Reason, DISK_CHECK_MS, ENCODER_RETRY_MS};
use voice_screen_files::timeline::{TimelineFollower, TimelineLine};
use voice_screen_files::{paths, screenfile};

use crate::args::{Mode, TestSpec};
use crate::frames::worker::{FrameDone, FrameJob, FrameWorker};
use crate::platform::{Frame, Platform, PlatformError, Source, SourceOptions, Thumbs, VideoError, WriterOptions};
use crate::video::thread::{self as video_thread, VideoStart, VideoThread};
use crate::video::FPS;
use crate::{finalize, log};

/// What reaches the main thread. `F` is the platform's own frame type.
pub enum Ev<F> {
    Frame(Frame<F>),
    FrameDone(FrameDone),
    /// A control port request with a good token.
    Control(Request),
    VideoError {
        seq: u64,
        error: VideoError,
    },
    /// The capture of this generation lost its graphics device, lost its monitor, or stopped itself.
    DeviceLost(u64),
    CaptureClosed(u64),
    CaptureStopped(u64, CaptureStop),
}

/// Why a platform's capture stopped itself: the log's words, a lost grant, or the system's stop control.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CaptureStop {
    pub why: String,
    pub permission_lost: bool,
    pub by_user: bool,
}

const TICK: Duration = Duration::from_millis(250);
pub(crate) const HEARTBEAT: Duration = Duration::from_secs(2);
const LOCK_CHECK: Duration = Duration::from_secs(1);
/// At most five thumbnails a second, for the saver and the video gate together.
const THUMB_GAP: Duration = Duration::from_millis(200);
const REOFFER_MS: u64 = 250;
const FINISH_WAIT: Duration = Duration::from_secs(5);
const DRAIN_WAIT: Duration = Duration::from_secs(5);
const DRAIN_EXTRA: Duration = Duration::from_secs(2);
const WORKER_JOIN: Duration = Duration::from_secs(5);
pub(crate) const MEMORY_LOG: Duration = Duration::from_secs(60);
/// The first wait before a failed capture starts again, doubled per failure in a row up to 30 s.
pub(crate) const CAPTURE_RETRY: Duration = Duration::from_secs(1);
const CAPTURE_RETRY_MAX: u32 = 30;
const CAPTURE_FAILURES: u32 = 10;
#[cfg(target_os = "macos")]
const CAPTURE_STABLE: Duration = Duration::from_secs(60);
const DEVICE_RETRY_PAUSE: Duration = Duration::from_millis(500);
pub(crate) const EVENT_QUEUE: usize = 64;
const MONITOR_CACHE: Duration = Duration::from_secs(2);
const TEST_DISK_CHECK: Duration = Duration::from_millis(500);

enum StartFail {
    /// The new graphics device lacks the video support the video needs.
    NoVideo,
    Platform(PlatformError),
}

impl From<PlatformError> for StartFail {
    fn from(e: PlatformError) -> StartFail {
        StartFail::Platform(e)
    }
}

pub(crate) struct Stopping {
    t: u64,
    reason: String,
    replies: Vec<Sender<Value>>,
}

pub(crate) struct Last<F> {
    frame: Frame<F>,
    thumb: Option<Thumb>,
    offered_t: u64,
}

pub(crate) struct Screen<P: Platform> {
    pub(crate) platform: P,
    pub(crate) dir: PathBuf,
    pub(crate) mode: Mode,
    pub(crate) test: Option<TestSpec>,
    pub(crate) journal: JournalWriter,
    pub(crate) clock: ScreenClock,
    pub(crate) follower: TimelineFollower,
    pub(crate) drops: DropState,
    pub(crate) events: SyncSender<Ev<P::Picture>>,
    pub(crate) device: Option<P::Device>,
    pub(crate) source: Option<Box<dyn Source>>,
    pub(crate) thumbs: Option<P::Thumbs>,
    pub(crate) saver: Saver,
    pub(crate) worker: FrameWorker,
    /// Names the running capture session; frames of older ones are dropped.
    pub(crate) generation: u64,
    pub(crate) capturing: bool,
    pub(crate) awaiting_capture: bool,
    pub(crate) captured: bool,
    pub(crate) monitor_cache: (Instant, Vec<MonitorInfo>),
    pub(crate) monitor: MonitorInfo,
    /// `--monitor`: the only monitor this process may record (spec 2.7).
    pub(crate) pinned: Option<String>,
    pub(crate) exclude_pids: Vec<u32>,
    pub(crate) video: Option<VideoThread<P::Video>>,
    pub(crate) gate: VideoGate,
    pub(crate) video_seq: u64,
    pub(crate) video_bytes_closed: u64,
    pub(crate) encoder: Option<(String, bool)>,
    pub(crate) rebuild_at: Option<Instant>,
    pub(crate) capture_retry_at: Option<Instant>,
    pub(crate) capture_failures: u32,
    pub(crate) capture_retry: Duration,
    pub(crate) capture_since: Option<Instant>,
    pub(crate) no_monitor: bool,
    pub(crate) paused: bool,
    /// What the recorder did: a control `resume` that arrives after a newer timeline pause doesn't resume.
    pub(crate) timeline_paused: bool,
    pub(crate) pause_from: Option<u64>,
    pub(crate) locked: bool,
    pub(crate) frames_saved: u64,
    pub(crate) last_frame_id: Option<String>,
    pub(crate) last: Option<Last<P::Picture>>,
    pub(crate) last_thumb_at: Option<Instant>,
    pub(crate) device_fault_at: Option<u64>,
    pub(crate) create_failures: u32,
    pub(crate) no_video_devices: u32,
    pub(crate) had_video_device: bool,
    pub(crate) recovering: bool,
    pub(crate) stop: Option<Stopping>,
    pub(crate) stop_t: Option<u64>,
    pub(crate) last_activity: u64,
    pub(crate) last_status: u64,
    pub(crate) orphan_100ns: u64,
    pub(crate) next_heartbeat: Instant,
    pub(crate) next_disk_check: Instant,
    pub(crate) next_lock_check: Instant,
    pub(crate) next_memory_log: Instant,
    pub(crate) session: u64,
    pub(crate) mode_changes: u64,
}

impl<P: Platform> Screen<P> {
    pub(crate) fn run(mut self, rx: Receiver<Ev<P::Picture>>) {
        let mut next_tick = Instant::now();
        while self.stop.is_none() {
            match rx.recv_timeout(next_tick.saturating_duration_since(Instant::now())) {
                Ok(event) => {
                    self.handle(event);
                    // An event queued behind a stop stays for `finish`, which answers or journals it.
                    for _ in 0..EVENT_QUEUE {
                        if self.stop.is_some() {
                            break;
                        }
                        let Ok(event) = rx.try_recv() else { break };
                        self.handle(event);
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            if self.stop.is_none() && Instant::now() >= next_tick {
                self.tick();
                next_tick = Instant::now() + TICK;
            }
        }
        self.finish(&rx);
    }

    fn handle(&mut self, event: Ev<P::Picture>) {
        let live = |generation| generation == self.generation && self.capturing;
        match event {
            Ev::Frame(frame) => self.on_frame(frame),
            Ev::FrameDone(done) => self.on_frame_done(done),
            Ev::Control(request) => self.on_control(request),
            Ev::VideoError { seq, error } => self.on_video_error(seq, error),
            Ev::DeviceLost(generation) if live(generation) => self.on_device_lost(),
            Ev::CaptureClosed(generation) if live(generation) => self.on_monitor_lost(),
            Ev::CaptureStopped(generation, stop) if live(generation) => self.on_capture_stopped(&stop),
            Ev::DeviceLost(_) | Ev::CaptureClosed(_) | Ev::CaptureStopped(..) => {}
        }
    }

    fn write(&mut self, line: &Line) {
        if let Err(e) = self.journal.write(line) {
            log(format_args!("can't write the screen journal: {e}"));
        }
    }

    /// Meeting time now, never backward.
    fn now_t(&mut self) -> u64 {
        let now = self.platform.clocks().now();
        self.clock.at(now).unwrap_or(0)
    }

    fn held(&self) -> bool {
        self.paused || self.locked || self.stop.is_some()
    }

    fn halt(&mut self, reason: &str) {
        self.end_video(reason);
        self.stop_capture();
    }

    fn make_device(&mut self) -> Result<P::Device, PlatformError> {
        if self.create_failures > 0 {
            self.create_failures -= 1;
            // `DXGI_ERROR_DEVICE_REMOVED`, as a removed device reports it.
            let message = "device-lost-at test switch".into();
            return Err(PlatformError { device_lost: true, code: "0x887a0005".into(), message, permission: false });
        }
        let warp = self.test.as_ref().is_some_and(|t| t.warp);
        if self.no_video_devices > 0 {
            self.no_video_devices -= 1;
            log("no-video-device test switch: a graphics device without video support");
            return self.platform.create_device(false, warp);
        }
        self.platform.create_device(self.mode == Mode::Video && self.drops.video.is_none(), warp)
    }

    fn try_start(&mut self) -> Result<(), StartFail> {
        if self.device.is_none() {
            let device = self.make_device()?;
            let info = self.platform.device_info(&device);
            let kind = match (info.warp, info.video) {
                (true, _) => "WARP",
                (false, true) => "GPU with video support",
                (false, false) => "GPU",
            };
            // After a lost device a fallback without video support isn't a recovery for the video (spec 2.5).
            if self.mode == Mode::Video && self.drops.video.is_none() && self.had_video_device && !info.video {
                log(format_args!("graphics device: {kind}, without the video support the video needs"));
                return Err(StartFail::NoVideo);
            }
            log(format_args!("graphics device: {kind}"));
            self.had_video_device |= info.video;
            self.device = Some(device);
            self.source = None;
            self.thumbs = None;
        }
        let device = self.device.clone().ok_or_else(|| PlatformError::new("no graphics device"))?;
        if self.source.is_none() {
            let options = SourceOptions {
                test: self.test.clone(),
                exclude_pids: self.exclude_pids.clone(),
                ..Default::default()
            };
            self.source = Some(self.platform.source(device, &options, self.events.clone()));
        }
        self.generation += 1;
        self.source.as_mut().map_or(Ok(()), |source| source.start(&self.monitor, self.generation))?;
        self.capturing = true;
        self.awaiting_capture = true;
        self.saver.reset();
        self.last = None;
        Ok(())
    }

    pub(crate) fn start_capture(&mut self) {
        if self.mode == Mode::Off || self.capturing || self.held() || self.drops.all_dropped() {
            return;
        }
        match self.try_start() {
            Ok(()) => {}
            // Only a device without video support came: recover as from a lost device.
            Err(StartFail::NoVideo) => self.on_device_lost(),
            Err(StartFail::Platform(e)) if e.device_lost && self.device.is_some() => self.on_device_lost(),
            Err(StartFail::Platform(e)) => {
                log(format_args!("can't capture {}: {e}", self.monitor.id));
                // On macOS a grant that went away never comes back by itself; failing starts back off.
                #[cfg(target_os = "macos")]
                if e.permission || self.permission_gone() {
                    self.drop_for_permission();
                } else {
                    self.capture_failed();
                }
                #[cfg(not(target_os = "macos"))]
                {
                    self.capture_retry_at = Some(Instant::now() + CAPTURE_RETRY);
                }
            }
        }
    }

    fn stop_capture(&mut self) {
        if let Some(source) = self.source.as_mut() {
            source.stop();
        }
        self.capturing = false;
        self.capture_since = None;
        self.generation += 1;
        self.last = None;
    }

    fn release_device(&mut self) {
        self.stop_capture();
        self.source = None;
        self.thumbs = None;
        self.device = None;
    }

    fn change_mode(&mut self, mode: Mode, monitor: Option<&str>) -> Result<(), &'static str> {
        let next = monitor.map(|id| self.monitors(true).into_iter().find(|m| m.id == id).ok_or("unknown_monitor"));
        let next = next.transpose()?;
        let moved = next.as_ref().is_some_and(|m| m.id != self.monitor.id);
        let mode_changed = self.mode != mode;
        if !mode_changed && !moved {
            return Ok(());
        }
        if mode != Mode::Off && self.drops.frames.is_some() {
            return Err("not_available");
        }
        self.stop_capture();
        self.end_video(if mode_changed { "mode" } else { "monitor" });
        self.release_device();
        // A failed journal write must never restart the old capture mode through a retry.
        self.mode = Mode::Off;
        self.rebuild_at = None;
        self.capture_retry_at = None;
        if let Some(monitor) = next.filter(|_| moved) {
            self.monitor = monitor;
            let line = self.monitor_line("user");
            self.journal.write(&line).map_err(|_| "journal")?;
        }
        if mode_changed {
            let t = self.now_t();
            self.mode_changes += 1;
            let id = format!("screen-mode-{}-{}", self.session, self.mode_changes);
            let line = Line::Mode { t, id, mode: mode.as_str().into(), reason: "user".into() };
            self.journal.write(&line).map_err(|_| "journal")?;
        }
        self.journal.sync();
        self.mode = mode;
        self.drops.set_video(mode == Mode::Video);
        self.rebuild_at = None;
        self.capture_retry_at = None;
        if mode != Mode::Off {
            self.check_disk();
        }
        self.start_capture();
        Ok(())
    }

    pub(crate) fn write_monitor(&mut self, reason: &str) {
        let line = self.monitor_line(reason);
        self.write(&line);
    }

    fn monitor_line(&mut self, reason: &str) -> Line {
        let t = self.now_t();
        let MonitorInfo { id, name, width, height, primary, .. } = self.monitor.clone();
        Line::Monitor { t, id, name, width, height, primary, reason: reason.into() }
    }

    /// The monitors this process may record: with `--monitor` only that one, even when it goes (spec 2.7).
    fn monitors(&mut self, fresh: bool) -> Vec<MonitorInfo> {
        if fresh || self.monitor_cache.0.elapsed() >= MONITOR_CACHE {
            let list = self.platform.displays().list(self.test.as_ref());
            self.monitor_cache = (Instant::now(), list);
        }
        let mut list = self.monitor_cache.1.clone();
        let gone = self.test.as_ref().and_then(|t| t.monitor_gone_at_ms).is_some_and(|at| self.now_t() >= at);
        if gone && !list.is_empty() {
            list.remove(0);
        }
        list.retain(|m| self.pinned.as_ref().is_none_or(|id| &m.id == id));
        list
    }

    fn switch_monitor(&mut self, id: &str, reason: &str) -> Result<String, &'static str> {
        if self.stop.is_some() || self.drops.all_dropped() {
            return Err("stopped");
        }
        let next = self.monitors(true).into_iter().find(|m| m.id == id).ok_or("unknown_monitor")?;
        if next.id == self.monitor.id && reason == "user" {
            return Ok(next.id);
        }
        self.halt("monitor");
        self.monitor = next;
        log(format_args!("moved to {} ({reason})", self.monitor.id));
        self.write_monitor(reason);
        self.start_capture();
        Ok(self.monitor.id.clone())
    }

    /// Without the permission the whole screen part goes at once; otherwise the monitor rules take over.
    fn on_capture_stopped(&mut self, stop: &CaptureStop) {
        log(format_args!("the screen capture stopped: {}", stop.why));
        self.halt("error");
        if stop.by_user {
            log("the user stopped the screen capture from the system's control");
            self.end_screen_after(|t| Line::StoppedByUser { t });
        } else if stop.permission_lost || self.permission_gone() {
            self.drop_for_permission();
        } else if self.monitors(true).iter().any(|m| m.id == self.monitor.id) {
            self.capture_failed();
        } else {
            self.on_monitor_lost();
        }
    }

    /// Retries after a doubling wait; a stream that keeps stopping mustn't open a video file a second.
    fn capture_failed(&mut self) {
        self.capture_failures += 1;
        let failures = self.capture_failures;
        if failures >= CAPTURE_FAILURES {
            log(format_args!(
                "the screen capture failed {failures} times in a row; the screen isn't recorded any more"
            ));
            self.end_screen(Reason::Capture);
            return;
        }
        let wait = self.capture_retry * (1u32 << failures.saturating_sub(1).min(16)).min(CAPTURE_RETRY_MAX);
        log(format_args!("trying the capture again in {} ms (failure {failures} in a row)", wait.as_millis()));
        self.capture_retry_at = Some(Instant::now() + wait);
    }

    /// Drops what still records, the video first; `apply_drop` stops the session once both parts are gone.
    fn end_screen(&mut self, reason: Reason) {
        self.capture_retry_at = None;
        if self.mode == Mode::Video && self.drops.video.is_none() {
            self.drops.video = Some(reason);
            self.apply_drop(Part::Video, reason);
        }
        if self.drops.frames.is_none() {
            self.drops.frames = Some(reason);
            self.apply_drop(Part::Frames, reason);
        }
    }

    /// Ends the screen part with `line` first, so the drops that follow don't read as a lost device.
    fn end_screen_after(&mut self, line: fn(u64) -> Line) {
        if (self.mode == Mode::Video && self.drops.video.is_none()) || self.drops.frames.is_none() {
            let t = self.now_t();
            self.write(&line(t));
        }
        self.end_screen(Reason::Device);
    }

    /// Whether a real screen can't be captured any more; the synthetic one needs no grant.
    fn permission_gone(&self) -> bool {
        self.test.is_none() && self.platform.displays().missing_permission().is_some()
    }

    fn drop_for_permission(&mut self) {
        let why =
            self.platform.displays().missing_permission().unwrap_or_else(|| "the system stopped the capture".into());
        log(format_args!("the screen can't be captured any more: {why}"));
        self.end_screen_after(|t| Line::NoPermission { t });
    }

    fn on_monitor_lost(&mut self) {
        let list = self.monitors(true);
        if list.iter().any(|m| m.id == self.monitor.id) {
            // Still there, as after a mode change: capture it again.
            self.halt("resize");
            self.start_capture();
            return;
        }
        let displays = self.platform.displays();
        let next = match &self.test {
            Some(_) => list.first().map(|m| m.id.clone()),
            None => {
                monitors::choose(&displays.z_order(&self.exclude_pids), displays.cursor_monitor().as_deref(), &list)
            }
        };
        if let Some(id) = next {
            let _ = self.switch_monitor(&id, "lost");
            return;
        }
        // Wait until a monitor is back, saying so once, so Rukoo can tell the wait from a still screen.
        if self.capturing {
            log(format_args!("{} is gone; waiting for it", self.monitor.id));
        }
        self.halt("monitor");
        if !self.no_monitor {
            self.no_monitor = true;
            let t = self.now_t();
            self.write(&Line::NoMonitor { t });
        }
        self.capture_retry_at = Some(Instant::now() + CAPTURE_RETRY);
    }

    /// A ScreenCaptureKit capture keeps its start size, so a resized monitor gets a new capture and file.
    #[cfg(target_os = "macos")]
    fn check_monitor_size(&mut self) {
        let Some(listed) = self.monitors(false).into_iter().find(|m| m.id == self.monitor.id) else { return };
        let (width, height) = (self.monitor.width, self.monitor.height);
        if (listed.width, listed.height) == (width, height) {
            return;
        }
        log(format_args!("{} is {}x{} now, was {width}x{height}", listed.id, listed.width, listed.height));
        self.halt("resize");
        self.monitor = listed;
        self.write_monitor("resize");
        self.start_capture();
    }

    fn on_device_lost(&mut self) {
        if self.recovering {
            return;
        }
        self.recovering = true;
        let t = self.now_t();
        log("the graphics device was lost");
        self.end_video("error");
        self.write(&Line::DeviceLost { t });
        self.release_device();
        // Each loss counts its own failed recreations from the drops so far; the policy drops the video,
        // then the frames (spec 2.6). A device without video support fails a recreation for the video only.
        let mut episode = DropState::new(self.mode == Mode::Video);
        episode.video = self.drops.video;
        episode.frames = self.drops.frames;
        let mut step = episode.on_device_lost();
        let mut without_video = false;
        for _ in 0..16 {
            match step {
                // `resume`, `unlock` or the stop take it from here.
                EncoderStep::Retry if self.held() => break,
                EncoderStep::Retry => {
                    let Err(fail) = self.try_start() else { break };
                    let no_video = matches!(fail, StartFail::NoVideo);
                    if let StartFail::Platform(e) = fail {
                        log(format_args!("recreating the graphics device failed: {}", e.code));
                    }
                    without_video |= no_video;
                    self.release_device();
                    std::thread::sleep(DEVICE_RETRY_PAUSE);
                    step = if no_video { episode.on_device_without_video() } else { episode.on_device_lost() };
                }
                EncoderStep::Drop(part, reason) => {
                    match part {
                        Part::Video => self.drops.video = Some(reason),
                        Part::Frames => self.drops.frames = Some(reason),
                    }
                    self.apply_drop(part, reason);
                    step = if without_video { episode.on_device_without_video() } else { episode.on_device_lost() };
                }
                EncoderStep::Ignore => break,
            }
        }
        self.recovering = false;
    }

    fn on_frame(&mut self, frame: Frame<P::Picture>) {
        if frame.generation != self.generation || !self.capturing || self.held() {
            return;
        }
        let now = self.platform.clocks().at_boot(frame.boot);
        let Some(t) = self.clock.at(now) else { return };
        if self.awaiting_capture {
            self.awaiting_capture = false;
            self.captured = true;
            self.capture_since = Some(Instant::now());
            self.no_monitor = false;
            let monitor = self.monitor.id.clone();
            self.write(&Line::Capture { t, wall: now.wall, monitor, width: frame.width, height: frame.height });
        }
        if self.device_fault_at.is_some_and(|at| t >= at) {
            self.device_fault_at = None;
            self.create_failures = self.test.as_ref().map_or(0, |spec| spec.device_create_failures);
            self.no_video_devices = self.test.as_ref().map_or(0, |spec| spec.no_video_devices);
            log("device-lost-at test switch: the graphics device is gone");
            self.on_device_lost();
            return;
        }
        let video = self.open_video(&frame, t);
        let frames = self.drops.frames.is_none();
        // One thumbnail serves the video gate and the saver; frames-only capture samples small changes slower.
        let wanted = (video && self.gate.wants_thumb(frame.dirty)) || (frames && self.saver.needs_thumb(frame.dirty));
        let now = Instant::now();
        let small = !video && frame.dirty.is_some_and(|d| d < CHANGE);
        let gap = if small { Duration::from_secs(1) } else { THUMB_GAP };
        let thumb = if wanted && self.last_thumb_at.is_none_or(|at| now - at >= gap) {
            self.last_thumb_at = Some(now);
            self.thumb(&frame)
        } else {
            None
        };
        // Reading it lost the graphics device: the capture starts over without this frame.
        if frame.generation != self.generation {
            return;
        }
        if video {
            let gate = self.gate.frame(frame.dirty, thumb.as_ref());
            match (&self.video, gate) {
                (Some(video), Gate::Send) => video.send(frame.picture.clone(), frame.boot),
                (Some(video), Gate::Hold) => video.hold(frame.picture.clone(), frame.boot),
                (None, _) => {}
            }
        }
        if frames {
            // A small change has no thumbnail of its own; a re-offer reads it, never an older picture.
            let own = own_thumb(thumb.as_ref(), frame.dirty, self.last.as_ref().and_then(|l| l.thumb.as_ref()));
            self.last = Some(Last { frame: frame.clone(), thumb: own.clone(), offered_t: t });
            if self.saver.offer(t, thumb.as_ref(), frame.dirty) == Decision::Save {
                if let Some(own) = own.or_else(|| self.thumb(&frame)) {
                    self.save(&frame, t, own);
                }
            }
        }
    }

    fn thumb(&mut self, frame: &Frame<P::Picture>) -> Option<Thumb> {
        let device = self.device.clone()?;
        let (width, height) = (frame.width, frame.height);
        let result = match self.thumbs.as_mut().filter(|t| t.size() == (width, height)) {
            Some(thumbs) => thumbs.thumb(&frame.picture),
            None => {
                self.platform.thumbs(&device, width, height).and_then(|t| self.thumbs.insert(t).thumb(&frame.picture))
            }
        };
        result.map_err(|e| self.graphics_failed(&e, "thumbnail")).ok()
    }

    fn graphics_failed(&mut self, e: &PlatformError, what: &str) {
        if e.device_lost || self.device.as_ref().is_some_and(|d| self.platform.device_removed(d)) {
            self.on_device_lost();
        } else {
            log(format_args!("{what} failed: {}", e.code));
        }
    }

    /// Offers the last frame again while the screen is still, so a change that settled saves.
    fn reoffer(&mut self) {
        if !self.capturing || self.paused || self.locked || self.drops.frames.is_some() {
            return;
        }
        let t = self.now_t();
        let Some(last) = self.last.as_ref().filter(|last| t >= last.offered_t + REOFFER_MS) else { return };
        let frame = last.frame.clone();
        let Some(thumb) = last.thumb.clone().or_else(|| self.thumb(&frame)) else { return };
        if let Some(last) = self.last.as_mut() {
            last.thumb = Some(thumb.clone());
            last.offered_t = t;
        }
        if self.saver.offer(t, Some(&thumb), None) == Decision::Save {
            self.save(&frame, t, thumb);
        }
    }

    fn save(&mut self, frame: &Frame<P::Picture>, t: u64, thumb: Thumb) {
        if self.drops.frames.is_some() {
            return;
        }
        let id = paths::frame_id(t);
        if self.last_frame_id.as_deref() == Some(id.as_str()) {
            return;
        }
        let Some(device) = self.device.clone() else { return };
        // A JPEG thread that is behind gets the change on a later offer, so frames never pile up in memory.
        if !self.worker.accepts() {
            return;
        }
        match self.platform.pixels(&device, frame) {
            Ok(pixels) => {
                if self.worker.send(FrameJob { id: id.clone(), t, file: paths::frame_file(&id), pixels }) {
                    self.saver.saved(t, thumb);
                    self.last_frame_id = Some(id);
                }
            }
            Err(e) => self.graphics_failed(&e, "reading a frame"),
        }
    }

    fn on_frame_done(&mut self, done: FrameDone) {
        match done {
            FrameDone::Saved(line) => {
                let Line::Frame { t, file, .. } = &line else { return };
                let after_pause = self.paused && self.pause_from.is_some_and(|p| *t >= p);
                if self.drops.frames.is_some() || after_pause || self.stop_t.is_some_and(|s| *t > s) {
                    let _ = fs::remove_file(self.dir.join(file));
                    return;
                }
                self.write(&line);
                self.frames_saved += 1;
            }
            FrameDone::Failed { id, disk_full, error, .. } => {
                log(format_args!("frame {id} wasn't saved: {error}"));
                if disk_full {
                    self.disk_full(Part::Frames);
                }
            }
        }
    }

    fn open_video(&mut self, frame: &Frame<P::Picture>, t: u64) -> bool {
        if self.mode != Mode::Video || self.drops.video.is_some() || self.rebuild_at.is_some() || self.held() {
            return false;
        }
        if self.video.as_ref().is_some_and(|video| (video.width, video.height) != (frame.width, frame.height)) {
            self.end_video("resize");
        }
        if self.video.is_none() {
            self.start_video(frame, t);
        }
        self.video.is_some()
    }

    fn start_video(&mut self, frame: &Frame<P::Picture>, t: u64) {
        #[cfg(windows)]
        if crate::video::mf::shared().is_none() {
            return self.drop_video_encoder("Media Foundation isn't available");
        }
        let Some(device) = self.device.clone() else { return };
        let Some(maker) = self.platform.video_maker(&device, &frame.picture) else {
            return self.drop_video_encoder("this computer has no video encoder");
        };
        let seq = self.video_seq.max(finalize::highest_video_seq(&self.dir)) + 1;
        let file = paths::video_file(seq);
        let test = self.test.clone().unwrap_or_default();
        let options = WriterOptions {
            allow_software: test.software_encoder,
            no_hardware: test.no_hardware,
            start_t: t,
            encoder_fail_at: test.encoder_fail_at_ms,
            disk_fail_at: if let Some((Part::Video, at)) = test.write_fail { Some(at) } else { None },
            from_files: false,
        };
        let (width, height) = (frame.width, frame.height);
        let start = VideoStart { path: self.dir.join(&file), file: file.clone(), seq, width, height, options };
        match video_thread::start(start, self.platform.thread_init(), maker, self.events.clone()) {
            Ok(video) => {
                self.video_seq = seq;
                let (width, height, hardware) = (video.video_width, video.video_height, video.hardware);
                let kind = if hardware { "hardware" } else { "software" };
                log(format_args!("video {seq}: {} ({kind}), {width}x{height}", video.encoder));
                let encoder = video.encoder.clone();
                self.write(&Line::Video { t, seq, file, width, height, fps: FPS, encoder, hardware });
                self.encoder = Some((video.encoder.clone(), hardware));
                self.video = Some(video);
                self.gate = VideoGate::new();
            }
            Err(VideoError::Software) => self.drop_video_encoder("no hardware H.264 encoder runs"),
            Err(VideoError::Disk(e)) => {
                log(format_args!("can't start video {seq}: the disk is full ({e})"));
                self.disk_full(Part::Video);
            }
            Err(VideoError::DeviceLost) => self.on_device_lost(),
            Err(VideoError::Encoder(e)) => {
                log(format_args!("can't start video {seq}: {e}"));
                self.encoder_failed();
            }
        }
    }

    /// A file that couldn't be finished on a full disk drops the video, unless the disk is why it ended.
    fn end_video(&mut self, reason: &str) {
        let Some(video) = self.video.take() else { return };
        let (seq, start, path) = (video.seq, video.t, video.path.clone());
        // Read after the thread wrote the frames still queued, so `video_end` covers them.
        let (result, end) = video.end(FINISH_WAIT);
        let bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        self.write(&Line::VideoEnd { t: end.max(start), seq, reason: reason.into(), bytes });
        self.video_bytes_closed += bytes;
        match result {
            Ok(_) => {}
            Err(VideoError::Disk(e)) if reason != "disk" && self.stop.is_none() => {
                log(format_args!("video {seq} ended on a full disk: {e}"));
                self.disk_full(Part::Video);
            }
            Err(e) => log(format_args!("video {seq} ended badly: {e}")),
        }
    }

    fn on_video_error(&mut self, seq: u64, error: VideoError) {
        if self.video.as_ref().is_none_or(|v| v.seq != seq) {
            return;
        }
        log(format_args!("video {seq}: {error}"));
        if error == VideoError::DeviceLost {
            return self.on_device_lost();
        }
        self.end_video(if matches!(error, VideoError::Disk(_)) { "disk" } else { "error" });
        match error {
            VideoError::Disk(_) => self.disk_full(Part::Video),
            VideoError::Encoder(_) => self.encoder_failed(),
            VideoError::Software => self.drop_video_encoder("only a software encoder runs"),
            VideoError::DeviceLost => {}
        }
    }

    fn encoder_failed(&mut self) {
        match self.drops.on_encoder_error() {
            EncoderStep::Retry => self.rebuild_at = Some(Instant::now() + Duration::from_millis(ENCODER_RETRY_MS)),
            EncoderStep::Drop(part, reason) => self.apply_drop(part, reason),
            EncoderStep::Ignore => {}
        }
    }

    /// No encoder at all: frames go on, as the policy drops the video at its second encoder error.
    fn drop_video_encoder(&mut self, why: &str) {
        let step = match self.drops.on_encoder_error() {
            EncoderStep::Retry => self.drops.on_encoder_error(),
            step => step,
        };
        if let EncoderStep::Drop(part, reason) = step {
            log(format_args!("recording frames only: {why}"));
            self.apply_drop(part, reason);
        }
    }

    fn disk_full(&mut self, part: Part) {
        for (part, reason) in self.drops.on_disk_full(part) {
            self.apply_drop(part, reason);
        }
    }

    pub(crate) fn check_disk(&mut self) {
        let test_file = self.test.as_ref().and_then(|t| t.free_bytes_file.clone());
        let every = if test_file.is_some() { TEST_DISK_CHECK } else { Duration::from_millis(DISK_CHECK_MS) };
        self.next_disk_check = Instant::now() + every;
        let Some(free) = self.platform.disk().free_bytes(&self.dir, test_file.as_deref()) else { return };
        for (part, reason) in self.drops.on_free_bytes(free) {
            self.apply_drop(part, reason);
        }
    }

    /// Journals a drop the policy decided: video first, its file ended before the line.
    fn apply_drop(&mut self, part: Part, reason: Reason) {
        match part {
            Part::Video => self.end_video(if reason == Reason::Disk { "disk" } else { "error" }),
            Part::Frames => self.worker.clear(),
        }
        let t = self.now_t();
        log(format_args!("dropped {}: {}", part.as_str(), reason.as_str()));
        self.write(&Line::Dropped { t, what: part.as_str().into(), reason: reason.as_str().into() });
        if self.drops.all_dropped() {
            self.request_stop(t, "dropped", None);
        }
    }

    fn follow_timeline(&mut self) {
        let lines = match self.follower.poll() {
            Ok(lines) => lines,
            Err(e) => return log(format_args!("can't read the timeline: {e}")),
        };
        if !lines.is_empty() {
            self.last_activity = self.platform.clocks().awake_100ns();
        }
        for line in lines {
            match &line {
                TimelineLine::Session { .. } | TimelineLine::Heartbeat { .. } => {
                    let now = self.platform.clocks().now();
                    if let Fed::Reanchored { jump_ms } = self.clock.feed(&line, now) {
                        if jump_ms.abs() > REANCHOR_SPLIT_MS {
                            log(format_args!("the recorder's clock moved {jump_ms} ms"));
                            self.end_video("clock");
                        }
                    }
                }
                TimelineLine::Pause { t } => {
                    self.timeline_paused = true;
                    self.pause(Some(*t));
                }
                TimelineLine::Resume { .. } => {
                    self.timeline_paused = false;
                    self.resume();
                }
                TimelineLine::Suspend { .. } => self.saver.reset(),
                TimelineLine::Stop { t, .. } => self.request_stop(*t, "meeting", None),
                _ => {}
            }
        }
    }

    fn pause(&mut self, t: Option<u64>) {
        let t = t.unwrap_or_else(|| self.now_t());
        self.pause_from = Some(self.pause_from.map_or(t, |p| p.min(t)));
        self.worker.cancel_from(t);
        if !self.paused {
            self.paused = true;
            self.halt("pause");
        }
    }

    fn resume(&mut self) {
        if self.paused {
            self.paused = false;
            self.pause_from = None;
            self.start_capture();
        }
    }

    fn tick(&mut self) {
        self.follow_timeline();
        if self.stop.is_some() {
            return;
        }
        let now = Instant::now();
        if now >= self.next_heartbeat {
            self.next_heartbeat = now + HEARTBEAT;
            let clocks = self.platform.clocks().now();
            let t = self.clock.at(clocks).unwrap_or(0);
            let open = self.video.as_ref().and_then(|v| fs::metadata(&v.path).ok()).map_or(0, |m| m.len());
            let (frames, video_bytes) = (self.frames_saved, self.video_bytes_closed + open);
            self.write(&Line::Heartbeat { t, wall: clocks.wall, boot: clocks.boot, frames, video_bytes });
            self.journal.sync();
        }
        if self.mode != Mode::Off && now >= self.next_disk_check {
            self.check_disk();
        }
        if self.test.is_none() && now >= self.next_lock_check {
            self.next_lock_check = Instant::now() + LOCK_CHECK;
            let locked = self.platform.locked();
            if locked != self.locked {
                let t = self.now_t();
                if locked {
                    log("the session locked");
                    self.halt("lock");
                    self.locked = true;
                    self.write(&Line::Lock { t });
                } else {
                    log("the session unlocked");
                    self.locked = false;
                    self.write(&Line::Unlock { t });
                    // A capture bound across a lock can stay blank; a new session doesn't.
                    self.source = None;
                    self.start_capture();
                }
            }
            // macOS keeps a running stream when Screen Recording is switched off (seen at the Mac).
            if self.capturing && self.permission_gone() {
                log("Screen Recording was switched off while capturing");
                self.halt("error");
                self.drop_for_permission();
            }
        }
        if self.rebuild_at.is_some_and(|at| now >= at) {
            self.rebuild_at = None;
            log("starting over with a new graphics device");
            self.release_device();
            self.start_capture();
        }
        if self.capture_retry_at.is_some_and(|at| now >= at) {
            self.capture_retry_at = None;
            match self.monitors(true).into_iter().find(|m| m.id == self.monitor.id) {
                None => self.on_monitor_lost(),
                #[cfg(target_os = "macos")]
                Some(listed) if (listed.width, listed.height) != (self.monitor.width, self.monitor.height) => {
                    self.monitor = listed;
                    self.write_monitor("resize");
                    self.start_capture();
                }
                Some(_) => self.start_capture(),
            }
        }
        // Only macOS counts failed captures; a capture that has delivered frames for a minute works.
        #[cfg(target_os = "macos")]
        if self.capture_since.is_some_and(|since| since.elapsed() >= CAPTURE_STABLE) {
            self.capture_failures = 0;
        }
        if self.capturing && self.device.as_ref().is_some_and(|d| self.platform.device_removed(d)) {
            self.on_device_lost();
        }
        // The capture's own notices share a queue that drops them when full, and a stream can go quiet.
        if self.capturing && !self.monitors(false).iter().any(|m| m.id == self.monitor.id) {
            log(format_args!("{} left the monitor list", self.monitor.id));
            self.on_monitor_lost();
        }
        #[cfg(target_os = "macos")]
        if self.capturing {
            self.check_monitor_size();
        }
        let stop = if self.capturing { self.source.as_mut().and_then(|source| source.health()) } else { None };
        if let Some(stop) = stop {
            self.on_capture_stopped(&stop);
        }
        if let Some(video) = &self.video {
            video.tick(self.platform.clocks().boot_100ns());
        }
        self.reoffer();
        if now >= self.next_memory_log {
            self.next_memory_log = now + MEMORY_LOG;
            let memory = crate::dev_mode().then(|| self.device.as_ref().and_then(|d| self.platform.device_memory(d)));
            if let Some(bytes) = memory.flatten() {
                let (mb, saved) = (bytes >> 20, self.frames_saved);
                let dropped = self.video.as_ref().map_or(0, VideoThread::dropped);
                log(format_args!(
                    "gpu memory in use: {mb} MB; frames saved: {saved}; video frames the encoder dropped: {dropped}"
                ));
            }
        }
        // The 60 s orphan rule, in awake time: no timeline line and no status request.
        let awake = self.platform.clocks().awake_100ns();
        if awake.saturating_sub(self.last_activity.max(self.last_status)) >= self.orphan_100ns {
            log("the recorder has been silent too long; stopping");
            let t = self.now_t();
            self.request_stop(t, "interrupted", None);
        }
    }

    pub(crate) fn request_stop(&mut self, t: u64, reason: &str, reply: Option<Sender<Value>>) {
        match &mut self.stop {
            Some(stopping) => stopping.replies.extend(reply),
            None => self.stop = Some(Stopping { t, reason: reason.into(), replies: reply.into_iter().collect() }),
        }
    }

    /// Stops capturing, ends the video, lets OCR finish, writes `stop`, removes `screen.json` and only then
    /// answers a `stop` request.
    fn finish(&mut self, rx: &Receiver<Ev<P::Picture>>) {
        let stopping = self.stop.take().unwrap_or(Stopping { t: 0, reason: "interrupted".into(), replies: Vec::new() });
        let Stopping { t, reason, mut replies } = stopping;
        self.stop_t = Some(t);
        // Stopping: new frames and requests are refused from here on.
        self.stop = Some(Stopping { t, reason: reason.clone(), replies: Vec::new() });
        self.release_device();
        self.end_video("stop");
        if self.drops.frames.is_none() {
            let started = Instant::now();
            while self.worker.pending() > 0 {
                let waited = started.elapsed();
                if waited >= DRAIN_WAIT {
                    // The frames OCR still holds come back with their JPEG, without text.
                    for done in self.worker.skip_ocr() {
                        self.on_frame_done(done);
                    }
                }
                if waited >= DRAIN_WAIT + DRAIN_EXTRA {
                    log("frames still waiting at the stop are left out");
                    break;
                }
                if let Ok(event) = rx.recv_timeout(Duration::from_millis(50)) {
                    self.handle_stopping(event, &mut replies);
                }
            }
            for event in rx.try_iter().collect::<Vec<_>>() {
                self.handle_stopping(event, &mut replies);
            }
        } else {
            self.worker.clear();
        }
        self.write(&Line::Stop { t, reason: reason.clone() });
        self.journal.sync();
        screenfile::remove(&self.dir);
        log(format_args!("session {}: stopped at {t} ({reason}), {} frames", self.session, self.frames_saved));
        for reply in replies {
            let _ = reply.send(json!({ "ok": true, "t": t }));
        }
        // A JPEG finished after the stop line has no line, and `finalize` skips a stopped journal: remove it.
        self.worker.clear();
        self.worker.join(WORKER_JOIN);
        for event in rx.try_iter() {
            if let Ev::FrameDone(FrameDone::Saved(Line::Frame { file, .. })) = event {
                let _ = fs::remove_file(self.dir.join(file));
            }
        }
    }

    fn handle_stopping(&mut self, event: Ev<P::Picture>, replies: &mut Vec<Sender<Value>>) {
        match event {
            Ev::FrameDone(done) => self.on_frame_done(done),
            Ev::Control(request) => {
                let reply = match request.body["cmd"].as_str() {
                    Some("stop") => return replies.push(request.reply),
                    Some("status") => self.status(),
                    _ => error("stopped"),
                };
                let _ = request.reply.send(reply);
            }
            _ => {}
        }
    }

    fn on_control(&mut self, request: Request) {
        let body = &request.body;
        let reply = match body["cmd"].as_str() {
            Some("status") => {
                self.last_status = self.platform.clocks().awake_100ns();
                self.status()
            }
            Some("monitors") => json!({ "ok": true, "monitors": monitors::ordered(&self.monitors(true)) }),
            Some("mode") => match body["mode"].as_str().and_then(Mode::parse) {
                Some(mode) => match self.change_mode(mode, body["monitor"].as_str()) {
                    Ok(()) => json!({ "ok": true, "mode": mode.as_str(), "t": self.now_t() }),
                    Err(code) => error(code),
                },
                None => error("bad_request"),
            },
            Some("monitor") => match body["id"].as_str().map(|id| self.switch_monitor(id, "user")) {
                Some(Ok(id)) => json!({ "ok": true, "monitor": id }),
                Some(Err(code)) => error(code),
                None => error("bad_request"),
            },
            // The fast path, ahead of the timeline poll. It counts only when the timeline agrees, as requests
            // on separate connections can arrive out of order; the recorder writes its line before it answers.
            Some(cmd @ ("pause" | "resume")) => {
                self.follow_timeline();
                match (cmd, self.timeline_paused) {
                    ("pause", true) => self.pause(None),
                    ("resume", false) => self.resume(),
                    _ => {}
                }
                json!({ "ok": true })
            }
            Some("stop") => {
                let t = self.now_t();
                return self.request_stop(t, "meeting", Some(request.reply));
            }
            // Voice's connected Rukoo clients changed: their windows stay out from now on.
            #[cfg(target_os = "macos")]
            Some("exclude") => match control::excluded_pids(body) {
                Some(pids) => {
                    if pids != self.exclude_pids {
                        log(format_args!("leaving out the windows of pids {pids:?}"));
                    }
                    if let Some(source) = self.source.as_mut() {
                        source.exclude(&pids);
                    }
                    self.exclude_pids = pids;
                    json!({ "ok": true })
                }
                None => error("bad_request"),
            },
            Some(_) => error("unknown_command"),
            None => error("bad_request"),
        };
        let _ = request.reply.send(reply);
    }

    /// The `status` reply as `voice/RECORDING.md` "The screen control port" describes it.
    fn status(&mut self) -> Value {
        let t = self.now_t();
        let states = [
            (self.stop.is_some(), "stopped"),
            (self.mode == Mode::Off, "off"),
            (self.paused, "paused"),
            (self.locked, "locked"),
            (!self.captured, "starting"),
        ];
        let state = states.iter().find(|(on, _)| *on).map_or("recording", |(_, state)| *state);
        let monitors = monitors::ordered(&self.monitors(false));
        #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
        let mut status = json!({
            "ok": true, "state": state, "t": t, "mode": self.mode.as_str(),
            "video": self.mode == Mode::Video && self.drops.video.is_none(),
            "frames": self.mode != Mode::Off && self.drops.frames.is_none(),
            "monitor": self.monitor.id, "monitors": monitors,
            "dropped": {
                "video": self.drops.video.map(Reason::as_str), "frames": self.drops.frames.map(Reason::as_str),
            },
            "encoder": self.encoder.as_ref().map(|(name, _)| name.as_str()),
            "hardware": self.encoder.as_ref().map(|(_, hardware)| *hardware), "saved": self.frames_saved,
        });
        #[cfg(target_os = "macos")]
        {
            status["pending"] = json!(self.worker.pending());
        }
        status
    }
}

fn error(code: &str) -> Value {
    json!({ "ok": false, "error": code })
}
