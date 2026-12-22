//! The rolling screen history on Windows (`voice/RECORDING.md`, "Screen history"): screenshots with their text, saved
//! as a meeting saves its frames, at most one a second, of the monitor with the window in front. Everything is on disk
//! as soon as it is read, so a lock, a lost display or a crash costs nothing recorded before it, and capture goes on by
//! itself afterwards. The owner holds stdin open: losing Voice ends the process at once.
mod pins;
mod timeline;

use std::fs;
use std::io::{self, BufRead};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, SyncSender};
use std::time::{Duration, Instant};

use voice_screen_files::frames::{own_thumb, Decision, Pace, Saver, Thumb, CHANGE};
use voice_screen_files::history::{self, Shot, HISTORY_DIR};
use voice_screen_files::journal::Line;
use voice_screen_files::monitors::MonitorInfo;
use voice_screen_files::policy::FRAMES_MIN_FREE;

use self::pins::{Pins, WINDOW_MS};
use self::timeline::{Change, Timeline};
use crate::args::TestSpec;
use crate::capture::{d3d::D3D, CapturedFrame, Texture};
use crate::clockwin::{boot_100ns, local, wall_ms};
use crate::frames::thumb::Thumbnailer;
use crate::frames::worker::{FrameDone, FrameJob, FrameWorker};
use crate::platform::{windows::WindowsPlatform, Platform, PlatformError, Source, SourceOptions, Thumbs};
use crate::record::{choose_monitor, Ev};
use crate::{log, print_line, ExitError};

const TICK: Duration = Duration::from_millis(100);
const CHECK: Duration = Duration::from_millis(500);
/// A check this late means the computer slept.
const SLEPT_MS: u64 = 5_000;
/// How often the monitor in front is looked up; it is followed once two looks in a row agree.
const FOLLOW: Duration = Duration::from_secs(1);
const DISK_CHECK: Duration = Duration::from_secs(5);
/// How often a shot that stays on screen gets its `until` written.
const SEEN: Duration = Duration::from_secs(10);
const RETRY: Duration = Duration::from_secs(2);
const FIRST_FRAME: Duration = Duration::from_secs(5);
/// As a meeting's frames: at most five thumbnails a second, one for small changes.
const THUMB_GAP: Duration = Duration::from_millis(200);
const SMALL_GAP: Duration = Duration::from_secs(1);
const REOFFER_MS: u64 = 250;

struct Last {
    frame: CapturedFrame,
    thumb: Option<Thumb>,
    offered: u64,
}

/// One stretch of capturing one monitor.
struct Capture {
    monitor: MonitorInfo,
    source: Box<dyn Source>,
    thumbs: Option<Thumbnailer>,
    thumb_at: Option<Instant>,
    last: Option<Last>,
    started: Instant,
}

struct Rolling {
    platform: WindowsPlatform,
    test: Option<TestSpec>,
    history: PathBuf,
    events: SyncSender<Ev<Texture>>,
    worker: FrameWorker,
    saver: Saver,
    /// When the last screenshot was taken, in ms since boot: a new stretch saves its first frame without delay.
    saved_at: Option<u64>,
    device: Option<D3D>,
    capture: Option<Capture>,
    generation: u64,
    retry_at: Instant,
    /// The other monitor seen in front at the last look.
    front: Option<String>,
    locked: bool,
    low_disk: bool,
    timeline: Timeline,
    pins: Pins,
    state: &'static str,
}

/// `rolling <folder> [--test <spec>]`: records into `<folder>/history` from `start` on stdin until it closes. Prints
/// `ready`, `state recording|waiting|disk` when that changes, and one JSON line for each request.
pub fn run(args: &[String]) -> Result<(), ExitError> {
    let (folder, test) = match args {
        [folder] => (folder, None),
        [folder, flag, spec] if flag == "--test" && crate::dev_mode() => {
            (folder, Some(TestSpec::parse(spec).map_err(ExitError::usage)?))
        }
        _ => return Err(ExitError::usage("rolling needs a folder")),
    };
    let history = Path::new(folder).join(HISTORY_DIR);
    let (tx, commands) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send((line, wall_ms())).is_err() {
                return;
            }
        }
        // Even a blocked display driver must not keep recording after Voice dies.
        std::process::exit(0);
    });
    if !matches!(commands.recv(), Ok((cmd, _)) if cmd == "start") {
        return Err(ExitError::failed("missing owner"));
    }
    let platform = WindowsPlatform;
    platform.init();
    if test.is_none() && !platform.displays().can_capture() {
        return Err(ExitError::failed("this Windows can't capture the screen"));
    }
    let failed = |e: io::Error| ExitError::failed(format!("can't use the history folder: {e}"));
    history::claim(&history).map_err(failed)?;
    write_readme(Path::new(folder), &history).map_err(failed)?;
    let now = wall_ms();
    let day = |t| local(t).map(|l| l.date()).unwrap_or_default();
    let from = now.saturating_sub(WINDOW_MS);
    let recent = history::range(&history, from, now, &day(from), &day(now)).map_err(failed)?;
    let (events, rx) = mpsc::sync_channel(16);
    let mut rolling = Rolling {
        worker: FrameWorker::start(history.clone(), events.clone(), None, platform.frame_io()),
        pins: Pins::new(history.clone(), recent.into_iter().map(|(_, shot)| shot)),
        platform,
        test,
        history,
        events,
        saver: Saver::with_pace(Pace::HISTORY),
        saved_at: None,
        device: None,
        capture: None,
        generation: 0,
        retry_at: Instant::now(),
        front: None,
        locked: false,
        low_disk: false,
        timeline: Timeline::default(),
        state: "",
    };
    print_line("ready");
    let mut checked: Option<(Instant, u64, u64)> = None;
    let (mut disk_at, mut follow_at, mut seen_at) = (None, None, Instant::now());
    let due = |at: &mut Option<Instant>, every: Duration| {
        let due = at.is_none_or(|at| at.elapsed() >= every);
        if due {
            *at = Some(Instant::now());
        }
        due
    };
    loop {
        match rx.recv_timeout(TICK) {
            Ok(event) => rolling.on_event(event),
            Err(mpsc::RecvTimeoutError::Timeout) => (),
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(ExitError::failed("the capture ended")),
        }
        rolling.reoffer();
        if checked.is_none_or(|(at, ..)| at.elapsed() >= CHECK) {
            let (boot, wall) = (boot_100ns() / 10_000, wall_ms());
            if let Some((_, _, before)) = checked.filter(|(_, at, _)| boot - at > SLEPT_MS) {
                log("rolling: starting again after a pause of this computer");
                rolling.end_capture(before);
            }
            checked = Some((Instant::now(), boot, wall));
            if due(&mut disk_at, DISK_CHECK) {
                rolling.check_disk();
            }
            rolling.check(due(&mut follow_at, FOLLOW));
            if seen_at.elapsed() >= SEEN {
                seen_at = Instant::now();
                rolling.seen(wall);
            }
            rolling.pins.expire(wall, boot);
        }
        match commands.try_recv() {
            Ok((cmd, received)) if cmd.starts_with('{') => {
                rolling.seen(received);
                print_line(&rolling.pins.request(&cmd, received, boot_100ns() / 10_000).to_string());
            }
            Err(mpsc::TryRecvError::Empty) => (),
            _ => return Ok(()),
        }
    }
}

/// Says in the folder itself what is in it and how to use it, for the person or agent who opens it.
fn write_readme(folder: &Path, history: &Path) -> io::Result<()> {
    let exe = std::env::current_exe()?;
    let (exe, folder) = (exe.display(), folder.display());
    let text = format!(
        "Rukoo Voice's screen history. Voice removes old screenshots by itself; copy what you want to keep.\r\n\r\n\
         Each day has a folder. Each screenshot (.jpg) has a .json next to it with the text on it, when it appeared (t)\r\n\
         and until when it stayed on screen (until), in Unix milliseconds. Search the .json files to find something.\r\n\r\n\
         In PowerShell, save a time range to a folder of its own, with a video when you add --video:\r\n\r\n  \
         & \"{exe}\" history save --folder \"{folder}\" --from 10:15 --to 10:30\r\n  \
         & \"{exe}\" history save --folder \"{folder}\" --last 5m --video\r\n\r\n\
         Make a video of the screenshots in a saved folder, after removing any you don't want in it:\r\n\r\n  \
         & \"{exe}\" history video \"<saved folder>\"\r\n"
    );
    fs::write(history.join("README.txt"), text)
}

impl Rolling {
    fn set_state(&mut self, state: &'static str) {
        if self.state != state {
            self.state = state;
            print_line(&format!("state {state}"));
        }
    }

    fn on_event(&mut self, event: Ev<Texture>) {
        let stopped = |generation: u64, why: &str| (generation == self.generation).then(|| why.to_string());
        let why = match event {
            Ev::Frame(frame) => return self.on_frame(frame),
            Ev::FrameDone(done) => return self.on_done(done),
            Ev::DeviceLost(generation) => stopped(generation, "the graphics device was lost"),
            Ev::CaptureClosed(generation) => stopped(generation, "the monitor went away"),
            Ev::CaptureStopped(generation, stop) => stopped(generation, &stop.why),
            Ev::Control(_) | Ev::VideoError { .. } => None,
        };
        if let Some(why) = why.filter(|_| self.capture.is_some()) {
            self.failed(&why);
        }
    }

    /// Ends the stretch after a failure; a new one starts with a new device.
    fn failed(&mut self, why: &str) {
        log(format_args!("rolling: {why}; starting again"));
        self.end_capture(wall_ms());
        self.device = None;
        self.retry_at = Instant::now() + RETRY;
    }

    fn end_capture(&mut self, at: u64) {
        let Some(mut capture) = self.capture.take() else { return };
        capture.source.stop();
        let last = self.timeline.end(at);
        self.write(last);
        self.saver.reset();
        self.front = None;
    }

    /// What is on screen still is at `at`.
    fn seen(&mut self, at: u64) {
        let shot = self.timeline.seen(at);
        self.write(shot);
    }

    /// Writes the shots' `.json`. Chat apps get a shot once its text is read.
    fn write(&mut self, changes: impl IntoIterator<Item = Change>) {
        for (shot, read) in changes {
            if let Err(e) = shot.write(&self.history.join(&shot.file[..10])) {
                log(format_args!("rolling: a screenshot's text wasn't saved: {e}"));
            }
            if read {
                self.pins.put(&shot);
            }
        }
    }

    fn check_disk(&mut self) {
        let file = self.test.as_ref().and_then(|t| t.free_bytes_file.as_deref());
        let free = self.platform.disk().free_bytes(&self.history, file);
        self.low_disk = free.is_some_and(|free| free < FRAMES_MIN_FREE);
    }

    fn check(&mut self, follow: bool) {
        self.locked = self.test.is_none() && self.platform.locked();
        if self.locked || self.low_disk {
            self.end_capture(wall_ms());
            // A capture bound across a lock can stay blank; a new one doesn't.
            self.retry_at = Instant::now();
            return self.set_state(if self.low_disk { "disk" } else { "waiting" });
        }
        if let Some(capture) = &mut self.capture {
            let health = capture.source.health().map(|stop| stop.why);
            let silent = capture.last.is_none() && capture.started.elapsed() >= FIRST_FRAME;
            let removed = self.device.as_ref().is_some_and(|d| self.platform.device_removed(d));
            if let Some(why) = health
                .or_else(|| silent.then(|| "no frame arrived".into()))
                .or_else(|| removed.then(|| "the graphics device was removed".into()))
            {
                self.failed(&why);
            } else if follow {
                self.follow();
            }
        }
        if self.capture.is_none() && Instant::now() >= self.retry_at {
            if let Err(e) = self.start_capture() {
                self.failed(&format!("capture didn't start: {e}"));
                self.retry_at = Instant::now() + RETRY;
            }
        }
        let recording = self.capture.as_ref().is_some_and(|c| c.last.is_some());
        self.set_state(if recording { "recording" } else { "waiting" });
    }

    /// The monitor with the window in front, of at least one.
    fn in_front(&self, monitors: &[MonitorInfo]) -> MonitorInfo {
        let named = self.test.as_ref().and_then(|t| fs::read_to_string(t.front_file.as_ref()?).ok());
        let named = named.and_then(|id| monitors.iter().find(|m| m.id == id.trim()).cloned());
        named.unwrap_or_else(|| choose_monitor(&self.platform, self.test.as_ref(), monitors, &[]))
    }

    /// Moves to the monitor with the window in front once it has been in front for two looks, and starts again when the
    /// recorded one changed or left.
    fn follow(&mut self) {
        let Some(capture) = &self.capture else { return };
        let monitors = self.platform.displays().list(self.test.as_ref());
        if monitors.is_empty() {
            return self.failed("there is no monitor");
        }
        let current = &capture.monitor;
        let same = |m: &MonitorInfo| m.id == current.id && (m.width, m.height) == (current.width, current.height);
        let front = self.in_front(&monitors).id;
        let moved = front != current.id && self.front.as_ref() == Some(&front);
        if moved || !monitors.iter().any(same) {
            self.end_capture(wall_ms());
            self.retry_at = Instant::now();
        } else {
            self.front = Some(front);
        }
    }

    fn start_capture(&mut self) -> Result<(), PlatformError> {
        let monitors = self.platform.displays().list(self.test.as_ref());
        if monitors.is_empty() {
            return Err(PlatformError::new("there is no monitor"));
        }
        let monitor = self.in_front(&monitors);
        let device = match &self.device {
            Some(device) => device.clone(),
            None => {
                let warp = self.test.as_ref().is_some_and(|t| t.warp);
                self.device.insert(self.platform.create_device(false, warp)?).clone()
            }
        };
        let options = SourceOptions { test: self.test.clone(), prefer_borderless: true, ..Default::default() };
        let mut source = self.platform.source(device, &options, self.events.clone());
        self.generation += 1;
        source.start(&monitor, self.generation)?;
        let started = Instant::now();
        self.capture = Some(Capture { monitor, source, thumbs: None, thumb_at: None, last: None, started });
        Ok(())
    }

    fn on_frame(&mut self, frame: CapturedFrame) {
        if frame.generation != self.generation {
            return;
        }
        let Some(capture) = &mut self.capture else { return };
        let gap = if frame.dirty.is_some_and(|d| d < CHANGE) { SMALL_GAP } else { THUMB_GAP };
        let read = self.saver.needs_thumb(frame.dirty) && capture.thumb_at.is_none_or(|at| at.elapsed() >= gap);
        let thumb = match read.then(|| capture.thumb(&self.platform, self.device.as_ref(), &frame)).transpose() {
            Ok(thumb) => thumb,
            Err(e) => return self.failed(&format!("thumbnail: {e}")),
        };
        let t = frame.boot / 10_000;
        let own = own_thumb(thumb.as_ref(), frame.dirty, capture.last.as_ref().and_then(|l| l.thumb.as_ref()));
        let decision = self.saver.offer(t, thumb.as_ref(), frame.dirty);
        capture.last = Some(Last { frame, thumb: own, offered: t });
        self.save(decision, t);
    }

    /// Offers the last frame again while the screen is still, so a change that settled is saved.
    fn reoffer(&mut self) {
        let t = boot_100ns() / 10_000;
        let Some(capture) = &mut self.capture else { return };
        let Some(last) = capture.last.as_ref().filter(|last| t >= last.offered + REOFFER_MS) else { return };
        let (frame, own) = (last.frame.clone(), last.thumb.clone());
        let thumb = match own.map_or_else(|| capture.thumb(&self.platform, self.device.as_ref(), &frame), Ok) {
            Ok(thumb) => thumb,
            Err(e) => return self.failed(&format!("thumbnail: {e}")),
        };
        let decision = self.saver.offer(t, Some(&thumb), None);
        capture.last = Some(Last { frame, thumb: Some(thumb), offered: t });
        self.save(decision, t);
    }

    /// Hands the last frame to the JPEG and OCR threads. When it can't go now, a later offer asks again.
    fn save(&mut self, decision: Decision, t: u64) {
        let early = self.saved_at.is_some_and(|at| t.saturating_sub(at) < Pace::HISTORY.min_gap);
        if decision == Decision::Skip || early || !self.worker.accepts() {
            return;
        }
        let Some(capture) = &mut self.capture else { return };
        let Some(Last { frame, thumb, .. }) = &capture.last else { return };
        let (frame, own) = (frame.clone(), thumb.clone());
        let Some(device) = &self.device else { return };
        let ready = own
            .map_or_else(|| capture.thumb(&self.platform, Some(device), &frame), Ok)
            .and_then(|thumb| Ok((thumb, self.platform.pixels(device, &frame)?)));
        let (thumb, pixels) = match ready {
            Ok(ready) => ready,
            Err(e) => return self.failed(&format!("reading a frame: {e}")),
        };
        let mut wall = self.platform.clocks().at_boot(frame.boot.max(t * 10_000)).wall;
        // The clock can have been set back: never write over an earlier screenshot.
        let (at, file) = loop {
            let Some(at) = local(wall) else { return };
            let file = history::shot_file(&at, wall);
            // The `.json` is there first.
            if !self.history.join(&file).with_extension("json").exists() {
                break (at, file);
            }
            wall += 1;
        };
        if let Err(e) = history::make_day(&self.history, &file[..10]) {
            return self.failed(&format!("can't make the day's folder: {e}"));
        }
        let shot = Shot {
            t: wall,
            until: wall,
            time: at.time(),
            file: file[11..].into(),
            monitor: capture.monitor.id.clone(),
            width: pixels.width,
            height: pixels.height,
            // Until its text is read; it stays so when a meeting ends this process first.
            ocr: "skipped".into(),
            language: None,
            text: String::new(),
        };
        if self.worker.send(FrameJob { id: shot.file.clone(), t: wall, file, pixels }) {
            let changes = self.timeline.take(shot);
            self.write(changes);
            self.saver.saved(t, thumb);
            self.saved_at = Some(t);
        }
    }

    fn on_done(&mut self, done: FrameDone) {
        match done {
            FrameDone::Saved(Line::Frame { id, width, height, text, ocr, language, .. }) => {
                let read = self.timeline.read(&id, |shot| {
                    (shot.width, shot.height, shot.ocr, shot.language, shot.text) =
                        (width, height, ocr, language, text);
                });
                self.write(read.map(|shot| (shot, true)));
            }
            FrameDone::Saved(_) => (),
            FrameDone::Failed { id, disk_full, error, .. } => {
                log(format_args!("rolling: a screenshot wasn't saved: {error}"));
                self.timeline.lost(&id);
                self.low_disk |= disk_full;
                let _ = fs::remove_file(self.history.join(&id[..10]).join(&id).with_extension("json"));
            }
        }
    }
}

impl Capture {
    fn thumb(
        &mut self,
        platform: &WindowsPlatform,
        device: Option<&D3D>,
        frame: &CapturedFrame,
    ) -> Result<Thumb, PlatformError> {
        self.thumb_at = Some(Instant::now());
        let size = (frame.width, frame.height);
        if self.thumbs.as_ref().is_none_or(|t| t.size() != size) {
            let device = device.ok_or_else(|| PlatformError::new("no graphics device"))?;
            self.thumbs = Some(platform.thumbs(device, size.0, size.1)?);
        }
        self.thumbs.as_mut().unwrap().thumb(&frame.picture)
    }
}
