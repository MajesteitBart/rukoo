//! Recording fixtures, deterministic speech providers and speaker accuracy scoring.
#![allow(dead_code)]

mod labels;
pub mod score;

// Only the speaker tests use them.
#[allow(unused_imports)]
pub use labels::*;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use voice_audio::SegmentWriter;
use voice_bridge::{EventLog, Stored};
use voice_core::{Hints, ProviderError, Recognized, SpeechToText};
use voice_meetings::{CreateMeeting, Library, MeetingDir, PipelineHandle, PipelineState, TimedSpeechToText, TimedText};
use voice_protocol::{ScreenMode, StartedBy, Track};

pub const RATE: usize = 16_000;

#[cfg(target_os = "macos")]
#[rustfmt::skip]
#[path = "../../../../test-support/host.rs"]
mod host;

#[cfg(target_os = "macos")]
pub fn too_slow_for_live_labels(test: &str, factor: f64) -> bool {
    let Some(reason) = host::live_label_skip_reason(factor) else {
        return false;
    };
    eprintln!("skipped {test}: {reason}");
    host::log_skip(test, &reason);
    true
}
#[rustfmt::skip]
#[path = "../../../../test-support/tempdir.rs"]
mod testdir;
pub use testdir::TempDir;

impl TempDir {
    pub fn stores(&self) -> (Library, EventLog) {
        (Library::open(self.path()).unwrap(), EventLog::open(self.path()).unwrap())
    }
}

/// Audio made of (seconds, loud) pieces: loud is a 296 Hz square wave of amplitude 4000, quiet
/// is digital silence.
pub fn speech(pieces: &[(f64, bool)]) -> Vec<i16> {
    let mut out = Vec::new();
    for &(seconds, loud) in pieces {
        let n = (seconds * RATE as f64).round() as usize;
        out.extend((0..n).map(|i| match (loud, (i / 27) % 2) {
            (false, _) => 0,
            (true, 0) => 4000,
            (true, _) => -4000,
        }));
    }
    out
}

/// Text recognizer: "heard <ms> ms", so a passage tells how much audio it came from.
#[derive(Default)]
pub struct Echo {
    pub calls: AtomicUsize,
}

impl SpeechToText for Echo {
    fn transcribe(&self, pcm: &[i16], _hints: &Hints) -> Result<Recognized, ProviderError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        Ok(Recognized { text: format!("heard {} ms", pcm.len() / 16), language: Some("en".into()) })
    }
}

/// A recognizer that is never reachable.
pub struct Offline;

impl SpeechToText for Offline {
    fn transcribe(&self, _pcm: &[i16], _hints: &Hints) -> Result<Recognized, ProviderError> {
        Err(ProviderError::new(voice_core::ErrorKind::Network, "Network error. Check your connection."))
    }
}

/// A timed recognizer: one word per burst of sound, " w<start in ms of the audio passed in>",
/// timed to the burst. It hears exactly what the window holds, context included.
pub struct Bursts;

impl TimedSpeechToText for Bursts {
    fn transcribe_timed(&self, pcm: &[i16], _hints: &Hints) -> Result<TimedText, ProviderError> {
        let mut out = TimedText::default();
        let frame = 160;
        let mut start: Option<usize> = None;
        for (i, chunk) in pcm.chunks(frame).enumerate() {
            let loud = chunk.iter().any(|s| s.unsigned_abs() > 1000);
            match (loud, start) {
                (true, None) => start = Some(i * frame),
                (false, Some(s)) => {
                    push_word(&mut out, s, i * frame);
                    start = None;
                }
                _ => {}
            }
        }
        if let Some(s) = start {
            push_word(&mut out, s, pcm.len());
        }
        out.text = out.tokens.concat().trim().to_owned();
        Ok(out)
    }
}

fn push_word(out: &mut TimedText, from: usize, to: usize) {
    out.tokens.push(format!(" w{}", from / 16));
    out.timestamps.push(from as f64 / RATE as f64);
    out.durations.push((to - from) as f64 / RATE as f64);
}

/// A meeting folder written as the recorder would: segments through the real segment writer,
/// timeline lines one by one.
pub struct Recording {
    pub dir: MeetingDir,
}

impl Recording {
    pub fn new(lib: &Library, tracks: &[Track]) -> Recording {
        Recording::with_screen(lib, tracks, ScreenMode::Off)
    }

    /// A meeting that records the screen as `screen`; the test writes its journal with
    /// [`Recording::journal`], as the screen process would.
    pub fn with_screen(lib: &Library, tracks: &[Track], screen: ScreenMode) -> Recording {
        let dir = lib
            .create(&CreateMeeting {
                title: "Planning".into(),
                tracks: tracks.to_vec(),
                sources: Default::default(),
                screen,
                started_by: StartedBy::Voice,
                context: None,
            })
            .unwrap();
        Recording { dir }
    }

    pub fn id(&self) -> String {
        self.dir.id().to_string()
    }

    pub fn line(&self, line: Value) {
        let mut file =
            OpenOptions::new().create(true).append(true).open(self.dir.path().join("timeline.jsonl")).unwrap();
        file.write_all(format!("{line}\n").as_bytes()).unwrap();
    }

    pub fn session(&self, t: u64, session: u64) {
        self.line(json!({"kind":"session","t":t,"wall":1_793_000_000_000u64 + t,"session":session,"pid":1,"resumed":session > 1,"version":1}));
    }

    pub fn open_segment(&self, track: &str, seq: u64, t: u64) -> SegmentWriter {
        let file = format!("audio/{track}/{seq:06}.wav");
        let path = self.dir.path().join(&file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let writer = SegmentWriter::create(&path).unwrap();
        self.line(json!({"kind":"segment","t":t,"track":track,"seq":seq,"file":file}));
        writer
    }

    pub fn close_segment(&self, writer: SegmentWriter, track: &str, seq: u64, t: u64) {
        let samples = writer.close().unwrap();
        self.line(json!({"kind":"segment_end","t":t + samples / 16,"track":track,"seq":seq,"samples":samples}));
    }

    pub fn segment(&self, track: &str, seq: u64, t: u64, pcm: &[i16]) {
        let mut writer = self.open_segment(track, seq, t);
        writer.append(pcm).unwrap();
        self.close_segment(writer, track, seq, t);
    }

    pub fn stop(&self, t: u64) {
        self.line(json!({"kind":"stop","t":t,"wall":1_793_000_000_000u64 + t,"reason":"user"}));
    }
}

pub fn wait_until<T>(what: &str, timeout: Duration, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(value) = check() {
            return value;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub fn wait_for_state(handle: &PipelineHandle, what: impl Fn(&PipelineState) -> bool) -> PipelineState {
    wait_until("the pipeline state", Duration::from_secs(30), || {
        let state = handle.state();
        what(&state).then_some(state)
    })
}

pub fn events(log: &EventLog, meeting: &str) -> Vec<Stored> {
    log.meeting_events(meeting).unwrap().1
}

pub fn of<'a>(events: &'a [Stored], name: &str) -> Vec<&'a Value> {
    events.iter().filter(|e| e.event == name).map(|e| &e.data).collect()
}

/// Every (event, key) pair is unique: nothing was sent twice. Each try of a failed meeting sends its own
/// `processing` (reason `retry`) and then `done` or `failed`.
pub fn assert_no_repeats(events: &[Stored]) {
    let mut seen = std::collections::HashSet::new();
    let mut tries = 0;
    for e in events {
        let retry = e.event == "meeting.state" && e.data["state"] == "processing" && e.data["reason"] == "retry";
        tries += usize::from(retry);
        let key = match e.event.as_str() {
            "passage" => format!("passage {} {}", e.data["id"], e.data["revision"]),
            "meeting.state" => format!("state {} {} try {tries}", e.data["state"], e.data["at"]),
            "mark" | "speaker" | "frame" => format!("{} {}", e.event, e.data["id"]),
            other => other.to_owned(),
        };
        assert!(seen.insert(key.clone()), "sent twice: {key}");
    }
}

pub fn workspace_exe(package: &str, bin: &str) -> PathBuf {
    let name = format!("{bin}{}", std::env::consts::EXE_SUFFIX);
    let profile = std::env::current_exe()
        .unwrap()
        .ancestors()
        .find(|dir| dir.file_name().is_some_and(|n| n == "deps" || n == "build"))
        .and_then(Path::parent)
        .expect("the test runs from cargo's target folder")
        .to_owned();
    let exe = profile.join(&name);
    if exe.is_file() {
        return exe;
    }
    let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
    let mut build = Command::new(cargo);
    build
        .current_dir(&workspace)
        .args(["build", "-p", package, "--bin", bin])
        .arg("--target-dir")
        .arg(profile.parent().unwrap());
    if profile.file_name().is_some_and(|n| n == "release") {
        build.arg("--release");
    }
    let status = build.status().expect("run cargo build");
    assert!(status.success(), "building {bin} failed");
    assert!(exe.is_file(), "no {bin} at {}", exe.display());
    exe
}

pub fn recorder_exe() -> &'static Path {
    static EXE: OnceLock<PathBuf> = OnceLock::new();
    EXE.get_or_init(|| workspace_exe("voice-recorder", "rukoo-voice-recorder"))
}

pub fn fast() -> voice_meetings::Timing {
    voice_meetings::Timing {
        poll: Duration::from_millis(10),
        busy_poll: Duration::from_millis(1),
        retry_first: Duration::from_millis(10),
        retry_max: Duration::from_millis(40),
        attempts_after_stop: 3,
    }
}
