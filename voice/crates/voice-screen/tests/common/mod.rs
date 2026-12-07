//! Launch this test executable as the recorder or screen worker so crash scenarios can kill the real processes.
#![allow(dead_code)]

use std::cell::Cell;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::panic::{self, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
#[cfg(any(windows, target_os = "macos"))]
use voice_screen_files::mp4;

pub const ROLE: &str = "VOICE_SCREEN_TEST_ROLE";
pub const MEETING_ID: &str = "m-20261102-120000-abcd";

/// CI machines are slow and the software encoder is busy, so every wait is generous; the
/// tolerances on recorded times are in the tests that use them.
pub const START_TIMEOUT: Duration = Duration::from_secs(30);
pub const WAIT_TIMEOUT: Duration = Duration::from_secs(45);

/// Call first in `main`: when this process was started for a role, play it and exit.
pub fn play_role() {
    let Ok(role) = std::env::var(ROLE) else {
        return;
    };
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match role.as_str() {
        "recorder" => voice_recorder::run(&args).map_err(|e| (e.code, e.message)),
        "screen" => voice_screen::run(&args).map_err(|e| (e.code, e.message)),
        other => Err((2, format!("unknown role {other}"))),
    };
    match result {
        Ok(()) => std::process::exit(0),
        Err((code, message)) => {
            let _ = writeln!(std::io::stderr(), "{role}: {message}");
            std::process::exit(code)
        }
    }
}

/// Reads one slide as this binary's screen process before the tests, on a Mac. The first text a
/// program reads makes Vision compile its model for the Neural Engine, 20 to 40 s, and the Mac
/// keeps the result for that build of that program only, while the tests stop the screen process
/// sooner: on a fresh Mac their frames would never get read.
#[cfg(target_os = "macos")]
pub fn warm_vision() {
    let m = TempMeeting::new("vision", "frames");
    let wall = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64;
    let session = json!({
        "kind": "session", "t": 0, "wall": wall, "session": 1, "pid": std::process::id(),
        "resumed": false, "version": 1, "recorder": "0.1.0",
    });
    fs::write(m.dir.join("timeline.jsonl"), format!("{session}\n")).unwrap();
    let mut screen = m.screen("frames", Some("synthetic:1280x720,change-every=1000,text=Slide"), &[]);
    let deadline = Instant::now() + Duration::from_secs(120);
    while Instant::now() < deadline && !m.journal().iter().any(|l| l["ocr"] == "ok") {
        std::thread::sleep(Duration::from_millis(200));
    }
    screen.hard_kill();
}

/// One test of a `harness = false` binary.
pub struct Test {
    pub name: &'static str,
    /// Runs only with `--ignored` or `--include-ignored`, as `#[ignore]` would.
    pub ignored: bool,
    pub run: fn(),
}

/// Runs the tests the command line selects, one after the other, like libtest: names filter by
/// substring (or exactly with `--exact`), `--skip <name>`, `--ignored`, `--include-ignored`,
/// `--list`. Exits 101 when one failed.
pub fn run_tests(tests: &[Test]) -> ! {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut filters = Vec::new();
    let mut skips = Vec::new();
    let (mut ignored_only, mut include_ignored, mut exact, mut list) = (false, false, false, false);
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--ignored" => ignored_only = true,
            "--include-ignored" => include_ignored = true,
            "--exact" => exact = true,
            "--list" => list = true,
            "--skip" => skips.extend(it.next().cloned()),
            "--test-threads" | "--format" | "--color" | "-Z" | "--logfile" => {
                it.next();
            }
            a if a.starts_with('-') => {}
            name => filters.push(name.to_string()),
        }
    }
    let selected: Vec<&Test> = tests
        .iter()
        .filter(|t| {
            filters.is_empty() || filters.iter().any(|f| if exact { t.name == f } else { t.name.contains(f.as_str()) })
        })
        .filter(|t| !skips.iter().any(|s| t.name.contains(s.as_str())))
        .collect();
    if list {
        for t in &selected {
            println!("{}: test", t.name);
        }
        std::process::exit(0);
    }
    println!("\nrunning {} tests", selected.len());
    let (mut passed, mut failed, mut ignored) = (0, Vec::new(), 0);
    for t in selected {
        let runs = if ignored_only { t.ignored } else { include_ignored || !t.ignored };
        if !runs {
            println!("test {} ... ignored", t.name);
            ignored += 1;
            continue;
        }
        let started = Instant::now();
        println!("test {} ...", t.name);
        match panic::catch_unwind(AssertUnwindSafe(t.run)) {
            Ok(()) => {
                println!("test {} ... ok ({:.1} s)", t.name, started.elapsed().as_secs_f64());
                passed += 1;
            }
            Err(_) => {
                println!("test {} ... FAILED", t.name);
                failed.push(t.name);
            }
        }
    }
    let result = if failed.is_empty() { "ok" } else { "FAILED" };
    if !failed.is_empty() {
        println!("\nfailures:");
        for name in &failed {
            println!("    {name}");
        }
    }
    println!("\ntest result: {result}. {passed} passed; {} failed; {ignored} ignored\n", failed.len());
    std::process::exit(if failed.is_empty() { 0 } else { 101 })
}

#[path = "../../../voice-recorder/tests/common/process.rs"]
mod process;
pub use process::{of_kind, t, wait_until, Proc};

/// A data folder with one meeting folder in it. It's removed after a passing test and kept
/// after a failing one, unless it holds captures of the real screen: those always go.
pub struct TempMeeting {
    pub root: PathBuf,
    pub dir: PathBuf,
    spawned: Cell<u32>,
    always_remove: bool,
}

impl TempMeeting {
    pub fn new(name: &str, screen: &str) -> TempMeeting {
        TempMeeting::new_in(&std::env::temp_dir(), name, screen, false)
    }

    #[cfg(windows)]
    pub fn real_screen(base: &Path, name: &str, screen: &str) -> TempMeeting {
        TempMeeting::new_in(base, name, screen, true)
    }

    fn new_in(base: &Path, name: &str, screen: &str, always_remove: bool) -> TempMeeting {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = base.join(format!("voice-screen-test-{name}-{}-{nanos}", std::process::id()));
        let dir = root.join("meetings").join(MEETING_ID);
        fs::create_dir_all(&dir).unwrap();
        fs::create_dir_all(root.join("logs")).unwrap();
        // The app writes meeting.json before it starts the recorder.
        let meeting = json!({
            "id": MEETING_ID,
            "title": "Test meeting",
            "createdAt": 1_793_000_000_000u64,
            "tracks": ["mic"],
            "sources": {},
            "screen": screen,
            "startedBy": "rukoo",
            "context": null,
            "version": 1,
        });
        fs::write(dir.join("meeting.json"), meeting.to_string()).unwrap();
        TempMeeting { root, dir, spawned: Cell::new(0), always_remove }
    }

    pub fn arg(&self) -> String {
        self.dir.to_string_lossy().into_owned()
    }

    pub fn screen_log(&self) -> PathBuf {
        self.root.join("logs").join(format!("screen-{MEETING_ID}.log"))
    }

    fn spawn(&self, role: &str, args: &[String], envs: &[(&str, &str)], log: File) -> Proc {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args(args)
            .env(ROLE, role)
            .env("RUKOO_VOICE_DATA_DIR", &self.root)
            .env_remove("RUST_TEST_THREADS")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log);
        for (key, value) in envs {
            command.env(key, value);
        }
        Proc(command.spawn().unwrap_or_else(|e| panic!("start the {role}: {e}")))
    }

    pub fn recorder(&self, extra: &[&str]) -> Proc {
        let n = self.spawned.get();
        self.spawned.set(n + 1);
        let log = File::create(self.root.join("logs").join(format!("recorder-{n}.log"))).unwrap();
        let mut args = vec![
            "record".to_string(),
            "--meeting".into(),
            self.arg(),
            "--track".into(),
            "mic=synthetic:tone:440".into(),
        ];
        args.extend(extra.iter().map(|s| s.to_string()));
        self.spawn("recorder", &args, &[], log)
    }

    pub fn screen(&self, mode: &str, test: Option<&str>, extra: &[&str]) -> Proc {
        self.screen_with(mode, test, extra, &[])
    }

    pub fn screen_with(&self, mode: &str, test: Option<&str>, extra: &[&str], envs: &[(&str, &str)]) -> Proc {
        let mut args = vec!["record".to_string(), "--meeting".into(), self.arg(), "--mode".into(), mode.into()];
        if let Some(spec) = test {
            args.push("--test".into());
            args.push(spec.into());
        }
        args.extend(extra.iter().map(|s| s.to_string()));
        let log = OpenOptions::new().create(true).append(true).open(self.screen_log()).unwrap();
        self.spawn("screen", &args, envs, log)
    }

    pub fn run_screen(&self, args: &[&str]) -> (ExitStatus, String) {
        let out = Command::new(std::env::current_exe().unwrap())
            .args(args)
            .env(ROLE, "screen")
            .env("RUKOO_VOICE_DATA_DIR", &self.root)
            .stdin(Stdio::null())
            .output()
            .unwrap();
        (out.status, String::from_utf8_lossy(&out.stdout).into_owned())
    }

    fn read_lines(path: &Path) -> Vec<Value> {
        let text = fs::read_to_string(path).unwrap_or_default();
        let complete = match text.rfind('\n') {
            Some(end) => &text[..end],
            None => "",
        };
        complete
            .lines()
            .map(|line| serde_json::from_str(line).unwrap_or_else(|e| panic!("bad line {line:?}: {e}")))
            .collect()
    }

    pub fn journal(&self) -> Vec<Value> {
        Self::read_lines(&self.dir.join("screen").join("journal.jsonl"))
    }

    pub fn timeline(&self) -> Vec<Value> {
        Self::read_lines(&self.dir.join("timeline.jsonl"))
    }

    pub fn wait_journal(&self, what: &str, done: impl Fn(&[Value]) -> bool) -> Vec<Value> {
        let deadline = Instant::now() + WAIT_TIMEOUT;
        loop {
            let lines = self.journal();
            if done(&lines) {
                return lines;
            }
            if Instant::now() >= deadline {
                panic!("timed out waiting for {what}; journal:\n{}", show(&lines));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    pub fn wait_recorder(&self, session: u64) {
        wait_until(START_TIMEOUT, || {
            self.timeline().iter().any(|l| l["kind"] == "session" && l["session"] == session).then_some(())
        });
    }

    pub fn screen_file(&self) -> Option<Value> {
        let bytes = fs::read(self.dir.join("screen").join("screen.json")).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    pub fn screen_request(&self, session: u64, body: Value) -> Value {
        wait_until(START_TIMEOUT, || {
            let file = self.screen_file().filter(|f| f["session"] == session)?;
            let port = file["port"].as_u64().unwrap() as u16;
            let token = file["token"].as_str().unwrap();
            voice_screen_files::control::request(port, token, body.clone(), Duration::from_secs(15)).ok()
        })
    }

    pub fn screen_t(&self, session: u64) -> u64 {
        let status = self.screen_request(session, json!({ "cmd": "status" }));
        assert_eq!(status["ok"], true, "{status}");
        status["t"].as_u64().unwrap()
    }

    pub fn wait_screen_t(&self, session: u64, t: u64) -> u64 {
        wait_until(WAIT_TIMEOUT, || {
            let at = self.screen_t(session);
            (at >= t).then_some(at)
        })
    }

    pub fn recorder_request(&self, body: Value) -> Value {
        let file: Value = serde_json::from_slice(&fs::read(self.dir.join("recorder.json")).unwrap()).unwrap();
        let port = file["port"].as_u64().unwrap() as u16;
        let mut client = voice_recorder::control::Client::connect(port, Duration::from_secs(5)).unwrap();
        let mut request = body;
        request["token"] = file["token"].clone();
        client.request(&request).unwrap()
    }
}

impl Drop for TempMeeting {
    fn drop(&mut self) {
        if std::thread::panicking() && !self.always_remove {
            eprintln!("kept the test folder {}", self.root.display());
        } else {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
}

pub fn first<'a>(lines: &'a [Value], kind: &str) -> Option<&'a Value> {
    lines.iter().find(|l| l["kind"] == kind)
}

/// A journal or timeline for a failure message, frame text left out.
pub fn show(lines: &[Value]) -> String {
    lines
        .iter()
        .map(|l| {
            let mut l = l.clone();
            if l["kind"] == "frame" {
                l["text"] = json!(format!("<{} chars>", l["text"].as_str().map_or(0, |s| s.chars().count())));
            }
            l.to_string()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn position(lines: &[Value], kind: &str, pred: impl Fn(&Value) -> bool) -> Option<usize> {
    lines.iter().position(|l| l["kind"] == kind && pred(l))
}

/// The recorder's timeline stayed whole while the screen process did whatever it did: no crash,
/// no lost device, no suspend, and the microphone's segments meet end to start.
pub fn assert_timeline_continuous(m: &TempMeeting) {
    let lines = m.timeline();
    for kind in ["crash", "device_lost", "suspend"] {
        assert!(of_kind(&lines, kind).is_empty(), "the timeline has {kind}:\n{}", show(&lines));
    }
    // By `t`, track by track: the recorder writes a `segment_end` once its segment is on disk,
    // which can be after the track's next `segment` line or a pause.
    let pauses: Vec<u64> = of_kind(&lines, "pause").iter().map(|l| t(l)).collect();
    let mut tracks: Vec<&str> = of_kind(&lines, "segment").iter().filter_map(|l| l["track"].as_str()).collect();
    tracks.sort_unstable();
    tracks.dedup();
    for track in tracks {
        let segments: Vec<&Value> = of_kind(&lines, "segment").into_iter().filter(|l| l["track"] == track).collect();
        for pair in segments.windows(2) {
            let Some(end) = of_kind(&lines, "segment_end")
                .into_iter()
                .find(|l| l["track"] == track && l["seq"] == pair[0]["seq"])
                .map(t)
            else {
                continue;
            };
            // A pause leaves a gap on purpose.
            if pauses.iter().any(|&p| p + 30 >= end && p <= t(pair[1])) {
                continue;
            }
            let gap = t(pair[1]).abs_diff(end);
            assert!(gap <= 30, "a {gap} ms gap in the audio:\n{}", show(&lines));
        }
    }
    assert!(!of_kind(&lines, "segment").is_empty(), "the timeline has no audio:\n{}", show(&lines));
}

#[cfg(any(windows, target_os = "macos"))]
pub fn spec(extra: &str) -> String {
    with_extra(&format!("{SLIDES},software-encoder"), extra)
}

#[cfg(any(windows, target_os = "macos"))]
pub fn with_extra(base: &str, extra: &str) -> String {
    let mut spec = base.to_string();
    for more in [extra.to_string(), std::env::var("VOICE_SCREEN_TEST_SPEC_EXTRA").unwrap_or_default()] {
        if !more.is_empty() {
            spec.push(',');
            spec.push_str(&more);
        }
    }
    spec
}

#[cfg(any(windows, target_os = "macos"))]
pub fn start(m: &TempMeeting, mode: &str, test: &str, extra: &[&str]) -> (Proc, Proc) {
    let recorder = m.recorder(&[]);
    m.wait_recorder(1);
    let screen = m.screen(mode, Some(test), extra);
    m.wait_journal("the first capture", |l| first(l, "capture").is_some());
    (recorder, screen)
}

#[cfg(any(windows, target_os = "macos"))]
pub fn stop(m: &TempMeeting, recorder: &mut Proc, screen: &mut Proc) -> Vec<Value> {
    let reply = m.recorder_request(json!({ "cmd": "stop" }));
    assert_eq!(reply["ok"], true, "{reply}");
    assert!(recorder.wait_exit(WAIT_TIMEOUT).success());
    let status = screen.wait_exit(WAIT_TIMEOUT);
    assert!(status.success(), "the screen process exited with {status}");
    m.journal()
}

#[cfg(any(windows, target_os = "macos"))]
/// Slides change every 1.5 s, so frames keep coming; 1280 x 720 keeps a CI runner's
/// software encoder light.
pub const SLIDES: &str = "synthetic:1280x720,change-every=1500,text=Slide";

#[cfg(any(windows, target_os = "macos"))]
pub fn video_path(m: &TempMeeting, video: &Value) -> std::path::PathBuf {
    m.dir.join(video["file"].as_str().unwrap())
}

#[cfg(any(windows, target_os = "macos"))]
pub fn media_ms(index: &mp4::Index) -> u64 {
    index.fragments.last().map_or(0, |f| (f.start + f.duration) * 1000 / u64::from(index.timescale))
}

#[cfg(any(windows, target_os = "macos"))]
/// A finished video file's `video_end` is where the media in it ends, to the millisecond, so a
/// clip request for the file's last moments finds the file and meeting time maps to media time
/// with the `video` line's `t` alone. The writer keeps each frame's capture time in the file
/// on every encoder path (`video::writer`); before, Microsoft's video processor laid the
/// software path's frames on a 15 fps grid, up to a frame off. Files ended by an error or a
/// full disk are abandoned and hold no more than their journal says.
pub fn assert_video_ends_cover(m: &TempMeeting, lines: &[Value]) {
    for video in of_kind(lines, "video") {
        let Some(end) = lines.iter().find(|l| l["kind"] == "video_end" && l["seq"] == video["seq"]) else {
            continue;
        };
        if ["error", "disk", "crash"].contains(&end["reason"].as_str().unwrap_or("")) {
            continue;
        }
        let index = mp4::index_path(&video_path(m, video)).unwrap();
        let reached = t(video) + media_ms(&index);
        assert_eq!(
            t(end),
            reached,
            "video {} holds media to {reached} ms; its video_end says {}:\n{}",
            video["seq"],
            t(end),
            show(lines)
        );
    }
}

#[cfg(any(windows, target_os = "macos"))]
pub fn assert_frames_open(m: &TempMeeting, lines: &[Value]) {
    let frames = of_kind(lines, "frame");
    assert!(!frames.is_empty(), "no frames:\n{}", show(lines));
    for frame in frames {
        let file = frame["file"].as_str().unwrap();
        let bytes = fs::read(m.dir.join(file)).unwrap_or_else(|e| panic!("{file}: {e}"));
        let size =
            voice_screen::frames::jpeg::decode_size(&bytes).unwrap_or_else(|e| panic!("{file} doesn't open: {e}"));
        assert_eq!(
            (u64::from(size.0), u64::from(size.1)),
            (frame["width"].as_u64().unwrap(), frame["height"].as_u64().unwrap()),
            "{file}"
        );
    }
}
