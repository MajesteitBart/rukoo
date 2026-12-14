//! `rukoo-voice-screen record`: one process per meeting, next to the recorder. Startup order (spec 4.2):
//! refuse a live `screen.json` (4), a journal with `stop` (3) or one without `--resume` (3); open the
//! journal; on `--resume` repair the open video file and journal orphan JPEGs; wait up to 5 s for the
//! timeline's `session` line (else 1); bind the control port; write `session` (and `crash`) and
//! `screen.json`; choose the monitor and write `monitor`; start capturing. `screen::Screen` runs the rest.

use std::fs;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::Value;
use voice_screen_files::clock::ScreenClock;
use voice_screen_files::control::{self, Request};
use voice_screen_files::frames::Saver;
use voice_screen_files::gate::VideoGate;
use voice_screen_files::journal::{Line, FORMAT_VERSION};
use voice_screen_files::monitors::{self, MonitorInfo};
use voice_screen_files::paths;
use voice_screen_files::policy::{DropState, Part};
use voice_screen_files::screenfile::{self, ScreenFile};
use voice_screen_files::timeline::{TimelineFollower, TimelineLine};

use crate::args::{Mode, RecordOptions, TestSpec};
use crate::finalize;
use crate::frames::worker::FrameWorker;
use crate::platform::Platform;
use crate::{log, ExitError, VERSION};

mod screen;

pub use self::screen::{CaptureStop, Ev};
use self::screen::{Screen, EVENT_QUEUE, HEARTBEAT, MEMORY_LOG};

const SESSION_WAIT: Duration = Duration::from_secs(5);
/// No new timeline line and no status request for this long, awake: the recorder is gone.
const ORPHAN: Duration = Duration::from_secs(60);

/// Records one monitor into the meeting, on `platform`'s graphics device and encoders.
pub fn record<P: Platform>(platform: P, opts: RecordOptions) -> Result<(), ExitError> {
    platform.init();
    let dir = opts.meeting.clone();
    let (lines, history) = finalize::read_journal(&dir)?;
    let failed = |what: &'static str| move |e: std::io::Error| ExitError::failed(format!("{what}: {e}"));
    if history.stopped.is_some() {
        return Err(ExitError::conflict(
            "the meeting's screen recording has stopped; nothing can follow its stop line",
        ));
    }
    if (!lines.is_empty() || finalize::has_media(&dir)) && !opts.resume {
        return Err(ExitError::conflict("the meeting already has a screen recording; continue it with --resume"));
    }
    let monitor_list = platform.displays().list(opts.test.as_ref());
    let pinned = opts
        .monitor
        .as_ref()
        .map(|id| {
            let found = monitor_list.iter().find(|m| &m.id == id).cloned();
            found.ok_or_else(|| ExitError::failed(format!("monitor {id} isn't there")))
        })
        .transpose()?;
    if monitor_list.is_empty() {
        return Err(ExitError::failed("there is no monitor to record"));
    }
    if opts.test.is_none() {
        // The grant comes first, so Voice names the setting instead of retrying a start that can't work.
        if let Some(why) = platform.displays().missing_permission() {
            return Err(ExitError::no_permission(why));
        }
        if !platform.displays().can_capture() {
            return Err(ExitError::failed("this Windows can't capture the screen"));
        }
    }
    fs::create_dir_all(paths::screen_dir(&dir).join("frames")).map_err(failed("can't create the screen folder"))?;
    let mut journal = finalize::open_journal(&dir)?;
    // A resumed session first closes what the dead one left open.
    let resumed = history.sessions > 0;
    let mut last_seen = history.last_seen;
    if resumed {
        let (_, video_end) = finalize::close_open_video(&dir, &mut journal, &lines, &history);
        last_seen = last_seen.max(video_end);
        let reader = platform.reader();
        last_seen = last_seen.max(finalize::journal_orphans(&dir, &mut journal, &history, reader.as_ref()));
    }
    finalize::remove_temp_files(&dir);
    // The recorder's `session` and `heartbeat` lines anchor the meeting clock.
    let mut follower = TimelineFollower::new(&dir);
    let mut clock = ScreenClock::new();
    let (mut sessions, mut paused, mut stop) = (0u64, false, None);
    let deadline = Instant::now() + SESSION_WAIT;
    loop {
        for line in follower.poll().unwrap_or_default() {
            match line {
                TimelineLine::Session { .. } => sessions += 1,
                TimelineLine::Pause { .. } => paused = true,
                TimelineLine::Resume { .. } => paused = false,
                TimelineLine::Stop { t, .. } => stop = Some(t),
                _ => {}
            }
            clock.feed(&line, platform.clocks().now());
        }
        if sessions > 0 && clock.at(platform.clocks().now()).is_some() {
            break;
        }
        if Instant::now() >= deadline {
            return Err(ExitError::failed(
                "the recorder's timeline has no session line to take the meeting clock from",
            ));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let listener = control::bind().map_err(failed("can't open the control port"))?;
    let port = listener.local_addr().map_err(|e| ExitError::failed(e.to_string()))?.port();
    let token = control::new_token().map_err(|e| ExitError::failed(e.to_string()))?;
    let now = platform.clocks().now();
    let t0 = clock.at(now).unwrap_or(0);
    let session = history.sessions + 1;
    let line = Line::Session {
        t: t0,
        wall: now.wall,
        boot: now.boot,
        session,
        pid: std::process::id(),
        resumed,
        version: FORMAT_VERSION,
        mode: opts.mode.as_str().into(),
        anchor: if clock.uses_boot() { "boot" } else { "wall" }.into(),
        screen: VERSION.into(),
    };
    journal.write(&line).map_err(failed("can't write the screen journal"))?;
    let screen_was_off = || {
        let meeting = fs::read(dir.join("meeting.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
        meeting.is_some_and(|meeting| meeting["screen"] == "off")
    };
    if !resumed && opts.mode != Mode::Off && screen_was_off() {
        let (id, mode) = (format!("screen-mode-{session}-0"), opts.mode.as_str().into());
        journal
            .write(&Line::Mode { t: t0, id, mode, reason: "user".into() })
            .map_err(failed("can't write the screen mode"))?;
    }
    if resumed {
        let _ = journal.write(&Line::Crash { t: t0, last_seen: last_seen.min(t0) });
    }
    journal.sync();
    let drops = DropState::from_history(&history, opts.mode == Mode::Video);
    let (events, rx) = mpsc::sync_channel::<Ev<P::Picture>>(EVENT_QUEUE);
    let (requests, request_rx) = mpsc::sync_channel::<Request>(16);
    control::serve(listener, token.clone(), requests).map_err(failed("can't start the control port"))?;
    let forward = events.clone();
    std::thread::Builder::new()
        .name("control-forward".into())
        .spawn(move || {
            for request in request_rx {
                if forward.send(Ev::Control(request)).is_err() {
                    return;
                }
            }
        })
        .map_err(failed("can't start the control thread"))?;
    screenfile::write(&dir, &ScreenFile { pid: std::process::id(), port, token, session, started_at: now.wall })
        .map_err(failed("can't write screen.json"))?;
    let previous_monitor = lines.iter().rev().find_map(|line| match line {
        Line::Monitor { id, .. } => monitor_list.iter().find(|m| m.id == *id).cloned(),
        _ => None,
    });
    let monitor = pinned
        .or(previous_monitor)
        .unwrap_or_else(|| choose_monitor(&platform, opts.test.as_ref(), &monitor_list, &opts.exclude_pids));
    let video_seq = history.last_video_seq.max(finalize::highest_video_seq(&dir));
    let write_fail_frames = match opts.test.as_ref().and_then(|t| t.write_fail) {
        Some((Part::Frames, at)) => Some(at),
        _ => None,
    };
    let worker = FrameWorker::start(dir.clone(), events.clone(), write_fail_frames, platform.frame_io());
    let awake = platform.clocks().awake_100ns();
    let orphan = test_wait("VOICE_SCREEN_TEST_ORPHAN_MS", 500, ORPHAN);
    let mut screen = Screen {
        platform,
        dir,
        mode: opts.mode,
        device_fault_at: opts.test.as_ref().and_then(|t| t.device_lost_at_ms),
        test: opts.test,
        journal,
        clock,
        follower,
        drops,
        events,
        device: None,
        source: None,
        thumbs: None,
        saver: Saver::new(),
        worker,
        generation: 0,
        capturing: false,
        awaiting_capture: false,
        captured: false,
        monitor_cache: (Instant::now(), monitor_list),
        monitor,
        pinned: opts.monitor,
        exclude_pids: opts.exclude_pids,
        video: None,
        gate: VideoGate::new(),
        video_seq,
        video_bytes_closed: 0,
        encoder: None,
        rebuild_at: None,
        capture_retry_at: None,
        capture_failures: 0,
        capture_retry: test_wait("VOICE_SCREEN_TEST_CAPTURE_RETRY_MS", 1, screen::CAPTURE_RETRY),
        capture_since: None,
        no_monitor: false,
        paused,
        timeline_paused: paused,
        pause_from: None,
        locked: false,
        frames_saved: 0,
        last_frame_id: None,
        last: None,
        last_thumb_at: None,
        create_failures: 0,
        no_video_devices: 0,
        had_video_device: false,
        recovering: false,
        stop: None,
        stop_t: None,
        last_activity: awake,
        last_status: awake,
        orphan_100ns: orphan.as_millis() as u64 * 10_000,
        next_heartbeat: Instant::now() + HEARTBEAT,
        next_disk_check: Instant::now(),
        next_lock_check: Instant::now(),
        next_memory_log: Instant::now() + MEMORY_LOG,
        session,
        mode_changes: 0,
    };
    let (mode, m) = (screen.mode.as_str(), &screen.monitor);
    let resumed_note = if resumed { ", resumed" } else { "" };
    log(format_args!("session {session}: recording {mode} of {} ({}x{}){resumed_note}", m.id, m.width, m.height));
    screen.write_monitor(if resumed { "resume" } else { "start" });
    // At capture start in video mode, a disk already under the floor drops the video at once.
    screen.check_disk();
    if let Some(t) = stop {
        screen.request_stop(t, "meeting", None);
    }
    screen.start_capture();
    screen.run(rx);
    Ok(())
}

/// `default`, or in a development copy the ms in `var` (at least `min`), so tests shorten the 60 s orphan
/// rule (`VOICE_SCREEN_TEST_ORPHAN_MS`) and the capture retry.
fn test_wait(var: &str, min: u64, default: Duration) -> Duration {
    let ms = crate::dev_mode().then(|| std::env::var(var).ok()?.parse::<u64>().ok()).flatten();
    ms.map_or(default, |ms| Duration::from_millis(ms.max(min)))
}

/// The monitor that shows the call (spec 2.7): the topmost real window's, else the cursor's, else the
/// primary.
pub(crate) fn choose_monitor<P: Platform>(
    platform: &P,
    test: Option<&TestSpec>,
    list: &[MonitorInfo],
    exclude_pids: &[u32],
) -> MonitorInfo {
    let displays = platform.displays();
    let id = match test {
        Some(_) => monitors::choose(&[], None, list),
        None => monitors::choose(&displays.z_order(exclude_pids), displays.cursor_monitor().as_deref(), list),
    };
    id.and_then(|id| list.iter().find(|m| m.id == id).cloned())
        .or_else(|| list.iter().find(|m| m.primary).cloned())
        .unwrap_or_else(|| list[0].clone())
}
