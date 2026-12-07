//! Record into a local encrypted bucket and serve media only from the meeting directory.
#[rustfmt::skip]
#[path = "../../../test-support/runner.rs"]
mod runner;
mod support;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use support::{bucket_kinds, connect_bucket, decrypt_all, fake_s3, fast_sync, sync_state, wait_for, Harness};
use voice_bridge::{ControlError, EventLog, MediaKind, MediaOpenArgs};
use voice_engine::meetings::controller::ControllerTiming;
use voice_engine::{Engine, StopReason};
use voice_protocol::{ErrorCode, MeetingId};
use voice_recorder::timeline::{self, History, Line};

const ROLE: &str = "VOICE_ENGINE_TEST_ROLE";

fn main() {
    struct Warnings;
    impl log::Log for Warnings {
        fn enabled(&self, metadata: &log::Metadata) -> bool {
            metadata.level() <= log::Level::Warn
        }
        fn log(&self, record: &log::Record) {
            if self.enabled(record.metadata()) {
                eprintln!("{}: {}", record.target(), record.args());
            }
        }
        fn flush(&self) {}
    }
    static WARNINGS: Warnings = Warnings;
    let _ = log::set_logger(&WARNINGS);
    log::set_max_level(log::LevelFilter::Warn);
    if std::env::var(ROLE).as_deref() == Ok("recorder") {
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
    // Single-threaded here, so setting the variables is safe; every recorder and screen process
    // started from now on inherits them. The screen process takes `--test` only in a development
    // copy.
    std::env::set_var(ROLE, "recorder");
    let scratch = std::env::temp_dir().join(format!("voice-engine-sync-{}", std::process::id()));
    std::env::set_var(voice_core::paths::DATA_DIR_ENV, &scratch);
    let passed =
        runner::run_cases!(a_meeting_uploads_while_it_records, a_timeline_cant_point_a_link_outside_the_meeting,);
    if !passed {
        std::process::exit(101);
    }
}

/// An engine on fakes that records with the real recorder: 1-second segments, a tone on each
/// track, and bucket sync's clocks shortened.
fn harness(name: &str, config: Value) -> Harness {
    let mut h = Harness::new(name);
    h.recorder_exe = std::env::current_exe().unwrap();
    h.timing = ControllerTiming {
        poll: Duration::from_millis(100),
        start_timeout: Duration::from_secs(20),
        backoff: vec![
            Duration::from_millis(100),
            Duration::from_millis(100),
            Duration::from_millis(200),
            Duration::from_millis(300),
        ],
        stable_after: Duration::from_secs(60),
        ping_failures: 3,
        recorder_args: vec!["--segment-ms".into(), "1000".into()],
    };
    h.test_sources = Some("mic=synthetic:tone:440,call=synthetic:tone:600".into());
    h.sync_timing = fast_sync();
    h.config(config);
    h
}

fn wait_long(what: &str, limit: Duration, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + limit;
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn meeting_dir(data: &Path, id: &str) -> PathBuf {
    data.join("meetings").join(id)
}

fn lines(data: &Path, id: &str) -> Vec<Line> {
    timeline::read(&meeting_dir(data, id).join("timeline.jsonl")).unwrap_or_default()
}

fn wait_recorded(data: &Path, id: &str, at_least: u64) {
    wait_long(&format!("{at_least} ms of audio"), Duration::from_millis(at_least) + Duration::from_secs(30), || {
        lines(data, id).iter().any(|l| matches!(l, Line::Heartbeat { t, .. } if *t >= at_least))
    });
}

fn wait_done(data: &Path, id: &str) {
    wait_long("meeting.state done", Duration::from_secs(60), || {
        EventLog::open(data)
            .unwrap()
            .after(0)
            .unwrap()
            .iter()
            .any(|s| s.meeting.as_deref() == Some(id) && s.event == "meeting.state" && s.data["state"] == "done")
    });
}

fn recovery_code(engine: &Engine) -> String {
    engine.settings_sync_key("show", None).unwrap()["code"].as_str().unwrap().to_string()
}

fn wait_uploaded(engine: &Engine) {
    wait_long("every file in the bucket", Duration::from_secs(60), || {
        let state = sync_state(engine);
        state["waiting"] == 0 && state["state"] == "idle"
    });
}

fn audio(meeting: &str, start: u64, end: Option<u64>) -> MediaOpenArgs {
    MediaOpenArgs { meeting: MeetingId::parse(meeting).unwrap(), kind: MediaKind::Audio, start, end, piece: false }
}

fn code_of<T: std::fmt::Debug>(result: Result<T, ControlError>) -> ErrorCode {
    result.unwrap_err().code
}

fn wall_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64
}

fn a_meeting_uploads_while_it_records() {
    let h = harness("sync-live", json!({"meetings_retention": "keep"}));
    let fake = fake_s3();
    let engine = h.start();
    connect_bucket(&engine, &fake.endpoint());
    let code = recovery_code(&engine);
    let id = engine.start_meeting().unwrap();
    wait_for("sync to say a meeting records", || sync_state(&engine)["state"] == "live");
    wait_recorded(&h.data(), &id, 4000);
    wait_for("audio in the bucket while the meeting records", || bucket_kinds(&fake, &code).contains(&"audio"));
    let live = bucket_kinds(&fake, &code);
    assert!(live.contains(&"meeting"), "{live:?}");
    assert!(!live.contains(&"timeline") && !live.contains(&"transcript"), "the text waits for the stop: {live:?}");
    assert!(!lines(&h.data(), &id).iter().any(|l| matches!(l, Line::Stop { .. })));

    engine.stop_meeting(StopReason::User).unwrap();
    wait_done(&h.data(), &id);
    wait_long("the transcript, the timeline, the manifest and the index", Duration::from_secs(60), || {
        let kinds = bucket_kinds(&fake, &code);
        ["timeline", "transcript", "manifest", "index"].iter().all(|k| kinds.contains(k))
    });
    wait_uploaded(&engine);
    assert!(sync_state(&engine)["lastUpload"].is_u64());

    // Every closed segment is in the bucket byte for byte, and so is meeting.json.
    let dir = meeting_dir(&h.data(), &id);
    let objects = decrypt_all(&fake, &code);
    let history = History::from_lines(&lines(&h.data(), &id));
    assert!(history.segments.len() >= 8, "{} segments", history.segments.len());
    for segment in &history.segments {
        let bytes = std::fs::read(dir.join(&segment.file)).unwrap();
        assert!(objects.iter().any(|(_, plain)| *plain == bytes), "{} isn't in the bucket", segment.file);
    }
    let meeting_json = std::fs::read(dir.join("meeting.json")).unwrap();
    assert!(objects.iter().any(|(_, plain)| *plain == meeting_json));
    // No object name shows the meeting or what it holds.
    for (name, _) in &objects {
        assert!(!name.contains("m-20") && !name.contains(".wav"), "{name}");
    }
    engine.shutdown();
    fake.stop();
}

fn a_timeline_cant_point_a_link_outside_the_meeting() {
    let h = harness("media-outside", json!({"meetings_retention": "keep"}));
    // A file elsewhere on this computer, and a meeting whose timeline names it twice, as one from
    // the bucket could: by its absolute path and through `..`.
    let outside = h.data().join("outside.pdf");
    let bytes: Vec<u8> = b"NOT-A-MEETING-FILE-".iter().cycle().take(200_044).copied().collect();
    std::fs::create_dir_all(h.data()).unwrap();
    std::fs::write(&outside, &bytes).unwrap();
    let created_at = wall_ms() - 60_000;
    let id = MeetingId::with_suffix(created_at, 0x0abc).into_string();
    let dir = meeting_dir(&h.data(), &id);
    std::fs::create_dir_all(&dir).unwrap();
    let meeting = json!({
        "id": id, "title": "Outside", "createdAt": created_at, "tracks": ["mic"],
        "sources": { "mic": "default-input" }, "screen": "off", "startedBy": "voice",
        "context": null, "retention": "keep", "version": 1
    });
    std::fs::write(dir.join("meeting.json"), serde_json::to_vec(&meeting).unwrap()).unwrap();
    let timeline = [
        json!({"kind":"session","t":0,"wall":created_at,"session":1,"pid":1,"resumed":false,
            "version":1,"recorder":"0.1.0"}),
        json!({"kind":"segment","t":0,"track":"mic","seq":1,"file":outside.to_string_lossy()}),
        json!({"kind":"segment_end","t":6000,"track":"mic","seq":1,"samples":96_000}),
        json!({"kind":"segment","t":6000,"track":"mic","seq":2,"file":"../../outside.pdf"}),
        json!({"kind":"segment_end","t":12000,"track":"mic","seq":2,"samples":96_000}),
        json!({"kind":"stop","t":12000,"wall":created_at + 12_000,"reason":"user"}),
    ];
    let text: String = timeline.iter().map(|l| format!("{l}\n")).collect();
    std::fs::write(dir.join("timeline.jsonl"), text).unwrap();

    let engine = h.start();
    let control = engine.meeting_control().unwrap();
    // Neither segment names its own file, so nothing was recorded as far as a link goes.
    assert_eq!(code_of(control.media_open(&audio(&id, 0, Some(12_000)))), ErrorCode::NotFound);
    engine.shutdown();
}
