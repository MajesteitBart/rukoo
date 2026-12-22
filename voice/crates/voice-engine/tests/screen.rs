//! Screen protection and crash recovery with real recorder and screen subprocesses.
#[rustfmt::skip]
#[path = "../../../test-support/runner.rs"]
mod runner;
mod support;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
#[cfg(target_os = "macos")]
use std::time::Instant;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::json;
use support::{kill_child, lock, wait_for, TempDir};
use voice_bridge::EventLog;
use voice_engine::meetings::controller::{Change, Controller, ControllerOptions, ControllerTiming};
use voice_engine::meetings::screen::{ScreenChange, ScreenOptions, ScreenSupervisor, ScreenTiming};
use voice_protocol::{ScreenMode, StartArgs, StartedBy, Track};
use voice_screen_files::journal::{self, Line};
use voice_screen_files::screenfile;

const ROLE: &str = "VOICE_ENGINE_TEST_ROLE";
/// What the screen process records here: a synthetic screen whose text changes every second.
const SCREEN: &str = "synthetic:1280x720,change-every=1000,text=Slide";
/// How soon after the start a screen process that waits for nobody is launched (RUK-108 4.3:
/// under 100 ms). It takes a thread, a read of meeting.json and a file open.
const LAUNCH_SLACK: u64 = 100;

fn main() {
    if std::env::var(ROLE).as_deref() == Ok("child") {
        let args: Vec<String> = std::env::args().skip(1).collect();
        // Only the recorder takes `--track`; the screen process never does.
        if args.iter().any(|a| a == "--track") {
            if let Err(e) = voice_recorder::run(&args) {
                eprintln!("rukoo-voice-recorder: {e}");
                std::process::exit(e.code);
            }
        } else if let Err(e) = voice_screen::run(&args) {
            eprintln!("rukoo-voice-screen: {e}");
            std::process::exit(e.code);
        }
        return;
    }
    // Single-threaded here, so setting the variables is safe. Every child inherits them, and the
    // screen process takes `--test` only in a development copy.
    std::env::set_var(ROLE, "child");
    let scratch = std::env::temp_dir().join(format!("voice-engine-screen-{}", std::process::id()));
    std::env::set_var(voice_core::paths::DATA_DIR_ENV, &scratch);
    #[cfg(target_os = "macos")]
    warm_vision();
    let passed = runner::run_cases!(
        the_screen_history_records_between_meetings_and_saves_ranges,
        voice_started_meeting_waits_for_rukoo_then_captures,
        the_watchdog_restarts_a_killed_screen_process,
    );
    let _ = std::fs::remove_dir_all(&scratch);
    if !passed {
        std::process::exit(101);
    }
}

/// Reads one slide as this binary's screen process before the tests, on a Mac. The first text a
/// program reads makes Vision compile its model for the Neural Engine, 20 to 40 s, and the Mac
/// keeps the result for that build of that program only, while the tests wait 20 s for a frame.
/// It records into a data folder of its own, so no test sees its meeting.
#[cfg(target_os = "macos")]
fn warm_vision() {
    let root = std::env::temp_dir().join(format!("voice-engine-vision-{}", std::process::id()));
    let dir = root.join("meetings").join("m-20260101-000000-0000");
    std::fs::create_dir_all(&dir).unwrap();
    let session = json!({
        "kind": "session", "t": 0, "wall": now_ms(), "session": 1, "pid": std::process::id(),
        "resumed": false, "version": 1, "recorder": "0.1.0",
    });
    std::fs::write(dir.join("timeline.jsonl"), format!("{session}\n")).unwrap();
    let mut screen = std::process::Command::new(exe())
        .args(["record", "--meeting"])
        .arg(&dir)
        .args(["--mode", "frames", "--test", SCREEN])
        .env(voice_core::paths::DATA_DIR_ENV, &root)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let journal = dir.join("screen").join("journal.jsonl");
    let deadline = Instant::now() + Duration::from_secs(120);
    while Instant::now() < deadline && !std::fs::read_to_string(&journal).unwrap_or_default().contains("\"ocr\":\"ok\"")
    {
        thread::sleep(Duration::from_millis(200));
    }
    let _ = screen.kill();
    let _ = screen.wait();
    let _ = std::fs::remove_dir_all(&root);
}

/// What is written about a screenshot.
#[cfg(windows)]
fn sidecar(path: &Path) -> serde_json::Value {
    std::fs::read(path.with_extension("json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// The screenshots in a folder's history whose text is read, oldest first.
#[cfg(windows)]
fn screenshots(folder: &Path) -> Vec<PathBuf> {
    let list =
        |dir: &Path| std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
    let mut shots: Vec<_> = list(&folder.join("history")).iter().flat_map(|day| list(day)).collect();
    shots.retain(|path| path.extension().is_some_and(|e| e == "jpg"));
    shots.retain(|path| sidecar(path)["ocr"].as_str().is_some_and(|ocr| ocr != "skipped"));
    shots.sort();
    shots
}

fn the_screen_history_records_between_meetings_and_saves_ranges() {
    #[cfg(windows)]
    {
        let mut h = support::Harness::new("rolling");
        h.recorder_exe = exe();
        h.test_sources = Some("mic=synthetic:tone:440,call=synthetic:idle".into());
        // Recording in memory was agreed to before; screenshots on disk start off.
        h.config(json!({"meetingsScreen": "off", "rolling_on_launch": true}));
        let (free, front) = (h.data().join("free"), h.data().join("front"));
        std::fs::write(&free, "9000000000").unwrap();
        let start = || {
            let mut options = h.options();
            let (free, front) = (free.display(), front.display());
            options.test_screen = Some(format!("{SCREEN},warp,monitors=2,free-bytes-file={free},front-file={front}"));
            let mut services = h.services();
            services.screen_exe = exe();
            voice_engine::start_with(options, h.sink.clone(), services).unwrap()
        };
        let engine = start();
        let rolling = || engine.settings_state()["rolling"].clone();
        assert_eq!(engine.settings_state()["config"]["rolling"], json!({"onLaunch": false, "keep": "hours24"}));
        engine.settings_set("rolling.onLaunch", json!(true)).unwrap();
        engine.settings_set("rolling.keep", json!("hour1")).unwrap();
        assert!(engine.settings_set("rolling.keep", json!("forever")).is_err());
        let control = engine.meeting_control().unwrap();
        let freeze = || control.replay(json!({"op":"freeze","seconds":60}));
        assert!(freeze().is_err());
        assert_eq!(rolling()["on"], false);
        assert_eq!(engine.settings_rolling("save").unwrap_err().code, "nothing_recorded");

        engine.settings_rolling("start").unwrap();
        assert!(engine.tray_state().rolling);
        assert!(engine.settings_rolling("start").is_err());
        assert_eq!(engine.settings_state()["sync"]["screenRecording"], true);
        let clips = h.data().join("Clips");
        wait_for("screenshots on disk", || screenshots(&clips).len() >= 2);
        wait_for("the recording state", || rolling()["state"] == "recording");
        let pin = freeze().unwrap();
        assert!(pin["count"].as_u64().unwrap() >= 2);
        assert_eq!(pin["pin"].as_str().unwrap().len(), 64);
        let frame = || control.replay(json!({"op":"frame","id":pin["pin"],"index":0}));
        let first = frame().unwrap();
        assert!(first["jpeg"].as_str().unwrap().starts_with("/9j/"));

        let saved = clips.join("saved").join(engine.settings_rolling("save").unwrap());
        assert!(voice_screen_files::history::read_folder(&saved).unwrap().len() >= 2);
        let video = voice_screen_files::mp4::index_path(&saved.join("video.mp4")).unwrap();
        assert!(video.to_ms(video.fragments.last().unwrap().end()) >= 1500);
        assert!(saved.join("text.md").is_file());
        assert_eq!(frame().unwrap(), first);
        control.replay(json!({"op":"release","id":pin["pin"]})).unwrap();
        assert!(frame().is_err());

        // It follows the window in front to the other monitor.
        let monitor = |path: &PathBuf| sidecar(path)["monitor"].clone();
        assert!(screenshots(&clips).iter().all(|path| monitor(path) == r"\\.\SYNTHETIC1"));
        std::fs::write(&front, r"\\.\SYNTHETIC2").unwrap();
        wait_for("the monitor in front", || {
            screenshots(&clips).last().is_some_and(|path| monitor(path) == r"\\.\SYNTHETIC2")
        });

        // A nearly full disk pauses it, and it goes on by itself.
        std::fs::write(&free, "1000").unwrap();
        wait_for("the pause", || rolling()["state"] == "disk");
        thread::sleep(Duration::from_millis(1500)); // for the text of the last ones
        let full = screenshots(&clips).len();
        thread::sleep(Duration::from_millis(2000));
        assert_eq!(screenshots(&clips).len(), full);
        std::fs::write(&free, "9000000000").unwrap();
        wait_for("space again", || screenshots(&clips).len() > full);

        // Another folder takes over by itself; what is left in the first one stays until it expires.
        let chosen = h.data().join("Screen \u{00e9}");
        assert!(engine.settings_set_folder("clips", chosen.clone()).is_err());
        std::fs::create_dir(&chosen).unwrap();
        engine.settings_set_folder("clips", chosen.clone()).unwrap();
        assert_eq!(rolling()["folder"], json!(chosen));
        wait_for("screenshots in the chosen folder", || !screenshots(&chosen).is_empty());
        assert!(!screenshots(&clips).is_empty());

        // The same folder under another name is not an earlier one.
        let again = chosen.join("..").join(chosen.file_name().unwrap());
        engine.settings_set_folder("clips", again).unwrap();
        let config = std::fs::read_to_string(h.data().join("config.json")).unwrap();
        let config: serde_json::Value = serde_json::from_str(&config).unwrap();
        assert_eq!(config["rolling_old_folders"], json!([clips]));
        engine.settings_set_folder("clips", chosen.clone()).unwrap();
        wait_for("recording again", || rolling()["state"] == "recording");
        wait_for("a new frame", || freeze().is_ok());

        let other = freeze().unwrap();
        let id = engine.start_meeting().unwrap();
        assert!(control.replay(json!({"op":"frame","id":other["pin"],"index":0})).is_err());
        assert!(!engine.tray_state().rolling);
        assert!(engine.settings_rolling("start").is_err());
        assert_eq!(rolling()["on"], true, "it goes on after the meeting");
        engine.settings_rolling("save").unwrap();
        let during = screenshots(&chosen).len();
        engine.pause_meeting().unwrap();
        thread::sleep(Duration::from_millis(1500));
        assert_eq!(screenshots(&chosen).len(), during, "nothing is recorded during a meeting");
        assert!(!h.data().join("meetings").join(&id).join("screen").exists());
        engine.stop_meeting(voice_engine::StopReason::User).unwrap();
        wait_for("recording after the meeting", || screenshots(&chosen).len() > during);

        engine.settings_rolling("stop").unwrap();
        assert_eq!(rolling()["on"], false);
        let mine = chosen.join("history").join("notes.txt");
        std::fs::write(&mine, b"mine").unwrap();
        // An earlier folder on a drive that isn't there now stays on the list, and is cleaned up once it is back.
        let earlier = || {
            let config = std::fs::read_to_string(h.data().join("config.json")).unwrap();
            serde_json::from_str::<serde_json::Value>(&config).unwrap()["rolling_old_folders"].clone()
        };
        let away = h.data().join("unplugged");
        std::fs::rename(&clips, &away).unwrap();
        engine.settings_rolling("clear").unwrap();
        assert_eq!(earlier(), json!([clips]));
        assert!(screenshots(&chosen).is_empty() && !screenshots(&away).is_empty());
        std::fs::rename(&away, &clips).unwrap();
        engine.settings_rolling("clear").unwrap();
        assert_eq!(earlier(), json!([]));
        assert!(screenshots(&chosen).is_empty() && screenshots(&clips).is_empty());
        assert_eq!(rolling()["bytes"], 0);
        assert!(mine.is_file() && saved.join("video.mp4").is_file());
        thread::sleep(Duration::from_millis(1500));
        assert!(!engine.tray_state().rolling, "it stays off");
        drop(control);
        engine.shutdown();
        drop(engine);

        let again = start();
        wait_for("recording when Voice opens", || !screenshots(&chosen).is_empty());
        again.settings_set("rolling.onLaunch", json!(false)).unwrap();
        assert!(again.tray_state().rolling);
        again.shutdown();
        drop(again);
        let off = start();
        assert_eq!(off.settings_state()["rolling"]["on"], false);
        off.shutdown();
    }
}

fn exe() -> PathBuf {
    std::env::current_exe().unwrap()
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64
}

fn controller_timing() -> ControllerTiming {
    ControllerTiming {
        poll: Duration::from_millis(100),
        start_timeout: Duration::from_secs(20),
        backoff: vec![Duration::from_millis(100), Duration::from_millis(200)],
        stable_after: Duration::from_secs(60),
        ping_failures: 3,
        recorder_args: vec!["--segment-ms".into(), "1000".into()],
    }
}

fn screen_timing() -> ScreenTiming {
    ScreenTiming {
        poll: Duration::from_millis(100),
        start_timeout: Duration::from_secs(20),
        backoff: vec![Duration::from_millis(100), Duration::from_millis(200)],
        stable_after: Duration::from_secs(60),
        ping_failures: 3,
        handshake: Duration::from_millis(500),
        end_wait: Duration::from_secs(10),
        reconnect: Duration::from_secs(5),
    }
}

/// A controller and a screen supervisor wired as the engine wires them, on a temp folder.
struct Rig {
    _dir: TempDir,
    data: PathBuf,
    controller: Arc<Controller>,
    screen: Arc<ScreenSupervisor>,
    log: EventLog,
    changes: Arc<Mutex<Vec<ScreenChange>>>,
    rukoo: Arc<(AtomicUsize, AtomicBool)>,
    started_at: Arc<AtomicU64>,
}

impl Rig {
    fn new(name: &str, test: &str) -> Rig {
        let dir = TempDir::new(name);
        let data = dir.join("data");
        let log = EventLog::open(&data).unwrap();
        let changes: Arc<Mutex<Vec<ScreenChange>>> = Arc::default();
        let rukoo: Arc<(AtomicUsize, AtomicBool)> = Arc::default();
        let screen = supervisor(&data, &log, test, &changes, &rukoo);
        let started_at = Arc::new(AtomicU64::new(0));
        let controller = Controller::new(
            ControllerOptions {
                data_dir: data.clone(),
                recorder_exe: exe(),
                sources: vec![("mic".into(), "synthetic:tone:440".into())],
                timing: controller_timing(),
            },
            {
                let screen = Arc::clone(&screen);
                let started_at = Arc::clone(&started_at);
                move |change| match change {
                    Change::Started { id, .. } => {
                        started_at.store(now_ms(), Ordering::SeqCst);
                        screen.begin(&id);
                    }
                    Change::Reattached { id, .. } => screen.reattach(&id),
                    Change::Paused { id, .. } => screen.pause(&id, true),
                    Change::Resumed { id, .. } => screen.pause(&id, false),
                    Change::Ended { id, .. } => {
                        let screen = Arc::clone(&screen);
                        thread::spawn(move || screen.end(&id));
                    }
                    _ => {}
                }
            },
        )
        .unwrap();
        controller.set_screen(ScreenMode::Frames, screen.available());
        Rig { _dir: dir, data, controller, screen, log, changes, rukoo, started_at }
    }

    fn rukoo(&self, connected: usize, seen: bool) {
        self.rukoo.0.store(connected, Ordering::SeqCst);
        self.rukoo.1.store(seen, Ordering::SeqCst);
    }

    fn start(&self, by: StartedBy, screen: Option<ScreenMode>) -> String {
        let args = StartArgs { tracks: Some(vec![Track::Mic]), screen, ..StartArgs::default() };
        self.controller.start(args, by).unwrap()
    }

    fn dir(&self, id: &str) -> PathBuf {
        self.data.join("meetings").join(id)
    }

    fn journal(&self, id: &str) -> Vec<Line> {
        journal::read_all(&self.dir(id)).unwrap_or_default()
    }

    fn wait_line(&self, id: &str, what: &str, pick: impl Fn(&Line) -> bool) -> Line {
        let mut found = None;
        wait_for(what, || {
            found = self.journal(id).into_iter().find(|l| pick(l));
            found.is_some()
        });
        found.unwrap()
    }

    fn session(&self, id: &str) -> (u64, u64) {
        match self.wait_line(id, "the screen session", |l| matches!(l, Line::Session { .. })) {
            Line::Session { t, wall, .. } => (t, wall),
            _ => unreachable!(),
        }
    }

    fn starting_events(&self, id: &str) -> Vec<voice_bridge::Stored> {
        self.log
            .meeting_events(id)
            .unwrap()
            .1
            .into_iter()
            .filter(|e| e.event == voice_protocol::events::MEETING_STARTING)
            .collect()
    }

    fn screen_pid(&self, id: &str) -> u32 {
        let mut pid = 0;
        wait_for("screen.json", || {
            pid = screenfile::live(&self.dir(id)).map_or(0, |f| f.pid);
            pid != 0
        });
        pid
    }

    fn stop(&self, id: &str) {
        self.controller.stop(Some(id), "user").unwrap();
        self.wait_line(id, "the screen journal's stop", |l| matches!(l, Line::Stop { .. }));
    }

    /// When the supervisor launched the meeting's first screen process: it makes the process's
    /// log right before.
    fn launched_at(&self, id: &str) -> u64 {
        let log = self.data.join("logs").join(format!("screen-{id}.log"));
        std::fs::metadata(log)
            .and_then(|m| m.created())
            .map(|at| at.duration_since(UNIX_EPOCH).unwrap().as_millis() as u64)
            .expect("the screen process's log")
    }

    fn changes(&self) -> Vec<ScreenChange> {
        lock(&self.changes).clone()
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.screen.shutdown();
        self.controller.shutdown();
        // A failed test leaves a screen process: stop it by its pid, never by name.
        if let Ok(entries) = std::fs::read_dir(self.data.join("meetings")) {
            for entry in entries.flatten() {
                if let Some(file) = screenfile::read(&entry.path()) {
                    if file.pid != std::process::id() {
                        let _ = kill_child(file.pid);
                    }
                }
            }
        }
    }
}

fn supervisor(
    data: &Path,
    log: &EventLog,
    test: &str,
    changes: &Arc<Mutex<Vec<ScreenChange>>>,
    rukoo: &Arc<(AtomicUsize, AtomicBool)>,
) -> Arc<ScreenSupervisor> {
    let screen = ScreenSupervisor::new(
        ScreenOptions {
            data_dir: data.to_path_buf(),
            exe: exe(),
            test: Some(test.to_string()),
            test_monitor: None,
            timing: screen_timing(),
            free_bytes: None,
        },
        Some(log.clone()),
        {
            let changes = Arc::clone(changes);
            move |change| lock(&changes).push(change)
        },
    )
    .unwrap();
    let rukoo = Arc::clone(rukoo);
    screen.set_rukoo_clients(Box::new(move || (rukoo.0.load(Ordering::SeqCst), rukoo.1.load(Ordering::SeqCst))));
    screen
}

fn ack_later(rig: &Rig, id: &str, after: Duration) -> thread::JoinHandle<u64> {
    let log = rig.log.clone();
    let screen = Arc::clone(&rig.screen);
    let id = id.to_string();
    thread::spawn(move || {
        wait_for("meeting.starting", || {
            log.meeting_events(&id).unwrap().1.iter().any(|e| e.event == voice_protocol::events::MEETING_STARTING)
        });
        thread::sleep(after);
        let at = now_ms();
        screen.ack(&id);
        at
    })
}

fn voice_started_meeting_waits_for_rukoo_then_captures() {
    let rig = Rig::new("handshake", SCREEN);
    rig.rukoo(1, true);
    // One Rukoo, which hides its windows and confirms 200 ms later.
    let id = rig.start(StartedBy::Voice, None);
    let acked = ack_later(&rig, &id, Duration::from_millis(200)).join().unwrap();
    let (_, wall) = rig.session(&id);
    assert!(wall >= acked, "capture began at {wall}, before the ack at {acked}");
    let starting = rig.starting_events(&id);
    assert_eq!(starting.len(), 1);
    assert_eq!(starting[0].data, json!({"screen": "frames"}));
    rig.stop(&id);

    // A Rukoo that never confirms: capture waits the 500 ms, then begins.
    let id = rig.start(StartedBy::Voice, None);
    let (_, wall) = rig.session(&id);
    let sent = rig.starting_events(&id)[0].created_at;
    assert!(wall >= sent + 450, "capture began {} ms after meeting.starting", wall - sent);
    rig.stop(&id);

    // No Rukoo now and none in this run: no event, no wait.
    rig.rukoo(0, false);
    let id = rig.start(StartedBy::Voice, None);
    rig.session(&id);
    let started = rig.started_at.load(Ordering::SeqCst);
    assert!(rig.starting_events(&id).is_empty());
    let launched = rig.launched_at(&id);
    assert!(
        launched < started + LAUNCH_SLACK,
        "the screen process launched {} ms after the start",
        launched.saturating_sub(started)
    );
    rig.stop(&id);
}

fn the_watchdog_restarts_a_killed_screen_process() {
    let rig = Rig::new("restart", SCREEN);
    let id = rig.start(StartedBy::Rukoo, Some(ScreenMode::Frames));
    let first = rig.screen_pid(&id);
    rig.wait_line(&id, "a frame", |l| matches!(l, Line::Frame { .. }));
    assert!(kill_child(first).unwrap().success(), "kill {first}");
    let mut second = first;
    wait_for("a new screen process", || {
        second = screenfile::live(&rig.dir(&id)).map_or(first, |f| f.pid);
        second != first
    });
    let crash = rig.wait_line(&id, "the resumed session's crash line", |l| matches!(l, Line::Crash { .. }));
    let sessions = rig.journal(&id).iter().filter(|l| matches!(l, Line::Session { resumed: true, .. })).count();
    assert_eq!(sessions, 1, "one resumed session");
    assert!(matches!(crash, Line::Crash { t, last_seen } if t >= last_seen));
    // The recorder never noticed.
    let timeline = voice_recorder::timeline::read(&rig.dir(&id).join("timeline.jsonl")).unwrap();
    assert!(!timeline.iter().any(|l| matches!(l, voice_recorder::timeline::Line::Crash { .. })));
    assert!(rig.controller.current().is_some());
    assert_eq!(rig.screen.mode_of(&id), ScreenMode::Frames);
    rig.stop(&id);
    assert!(!rig.changes().iter().any(|c| matches!(c, ScreenChange::GaveUp { .. })));
}
