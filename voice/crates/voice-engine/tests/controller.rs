//! Exercise the meeting controller with a real synthetic recorder subprocess.
#[rustfmt::skip]
#[path = "../../../test-support/runner.rs"]
mod runner;
mod support;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use support::{kill_child, lock, wait_for, Harness, TempDir};
use voice_bridge::{ControlError, EventLog, MeetingControl};
use voice_engine::media::{MediaService, RecordedScreen};
use voice_engine::meetings::bridge::Control;
use voice_engine::meetings::controller::{Change, Controller, ControllerOptions, ControllerTiming};
use voice_engine::meetings::screen::{ScreenOptions, ScreenSupervisor};
use voice_engine::meetings::split::SplitService;
use voice_engine::{PillPhase, StopReason};
use voice_meetings::transcript::Outcome;
use voice_protocol::{ErrorCode, MeetingState, StartArgs, StartedBy, Track};
use voice_recorder::meeting::read_recorder_file;
use voice_recorder::timeline::{self, Line};

const ROLE: &str = "VOICE_ENGINE_TEST_ROLE";
const REAL_RECORDER: &str = "VOICE_ENGINE_TEST_RECORDER";

fn main() {
    if std::env::var(ROLE).as_deref() == Ok("recorder") {
        let args: Vec<String> = std::env::args().skip(1).collect();
        if let Err(e) = voice_recorder::run(&args) {
            eprintln!("rukoo-voice-recorder: {e}");
            std::process::exit(e.code);
        }
        return;
    }
    // Single-threaded here, so setting the variable is safe; every recorder the controller
    // starts from now on inherits it.
    std::env::set_var(ROLE, "recorder");
    let passed = runner::run_cases!(
        the_watchdog_resumes_a_killed_recorder,
        a_restarted_engine_reattaches_and_stops_the_meeting,
        transcription_waits_for_consent_and_starts_when_it_is_given,
        meeting_retry_answers_by_state_audio_and_settings,
    );
    if !passed {
        std::process::exit(101);
    }
}

fn recorder_exe() -> PathBuf {
    std::env::var_os(REAL_RECORDER).map(PathBuf::from).unwrap_or_else(|| std::env::current_exe().unwrap())
}

fn timing() -> ControllerTiming {
    ControllerTiming {
        poll: Duration::from_millis(100),
        start_timeout: Duration::from_secs(20),
        backoff: vec![Duration::from_millis(100), Duration::from_millis(200), Duration::from_millis(300)],
        stable_after: Duration::from_secs(60),
        ping_failures: 3,
        recorder_args: vec!["--segment-ms".into(), "1000".into()],
    }
}

fn sources() -> Vec<(String, String)> {
    vec![("mic".into(), "synthetic:tone:440".into()), ("call".into(), "synthetic:idle".into())]
}

type Changes = Arc<Mutex<Vec<Change>>>;

fn controller(data: &Path, timing: ControllerTiming) -> (Arc<Controller>, Changes) {
    let changes: Changes = Arc::default();
    let controller = Controller::new(
        ControllerOptions { data_dir: data.to_path_buf(), recorder_exe: recorder_exe(), sources: sources(), timing },
        {
            let changes = Arc::clone(&changes);
            move |change| lock(&changes).push(change)
        },
    )
    .unwrap();
    (controller, changes)
}

fn wait_change(changes: &Changes, what: &str, mut matches: impl FnMut(&Change) -> bool) -> Change {
    let mut found = None;
    wait_for(what, || {
        found = lock(changes).iter().find(|c| matches(c)).cloned();
        found.is_some()
    });
    found.unwrap()
}

fn meeting_dir(data: &Path, id: &str) -> PathBuf {
    data.join("meetings").join(id)
}

fn lines(data: &Path, id: &str) -> Vec<Line> {
    timeline::read(&meeting_dir(data, id).join("timeline.jsonl")).unwrap()
}

fn wait_clock(controller: &Controller, at_least: u64) {
    wait_for(&format!("meeting time {at_least} ms"), || controller.current().is_some_and(|r| r.at_ms >= at_least));
}

fn alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        let out =
            std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH"]).output().unwrap();
        String::from_utf8_lossy(&out.stdout).contains(&pid.to_string())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Path::new(&format!("/proc/{pid}")).exists()
    }
    #[cfg(target_os = "macos")]
    {
        // macOS has no /proc, so it asks `ps` for the process state. It prints nothing for a
        // process that is gone and "Z" for one that exited but hasn't been reaped, which counts as
        // gone here: a controller that reattached never reaps a recorder the last one started, so
        // that recorder waits to be reaped until this test process ends.
        let out = std::process::Command::new("ps").args(["-o", "stat=", "-p", &pid.to_string()]).output();
        out.is_ok_and(|out| {
            let stat = String::from_utf8_lossy(&out.stdout);
            let stat = stat.trim();
            !stat.is_empty() && !stat.starts_with('Z')
        })
    }
}

fn recorder_pid(data: &Path, id: &str) -> u32 {
    read_recorder_file(&meeting_dir(data, id)).expect("recorder.json").pid
}

fn the_watchdog_resumes_a_killed_recorder() {
    let dir = TempDir::new("watchdog");
    let data = dir.join("data");
    let (c, changes) = controller(&data, timing());
    let id = c.start(StartArgs::default(), StartedBy::Voice).unwrap();
    wait_clock(&c, 1500);
    let first = recorder_pid(&data, &id);
    assert!(kill_child(first).unwrap().success(), "kill {first}");
    wait_change(&changes, "the restart", |c| matches!(c, Change::Restarted { attempt: 1, .. }));
    let second = recorder_pid(&data, &id);
    assert_ne!(first, second);
    let restarted_at = c.current().unwrap().at_ms;
    wait_clock(&c, restarted_at + 1000);
    c.stop(None, "user").unwrap();
    let lines = lines(&data, &id);
    let sessions: Vec<bool> = lines
        .iter()
        .filter_map(|l| match l {
            Line::Session { resumed, .. } => Some(*resumed),
            _ => None,
        })
        .collect();
    assert_eq!(sessions, [false, true]);
    assert!(lines.iter().any(|l| matches!(l, Line::Crash { .. })), "the gap is marked");
    assert!(matches!(lines.last(), Some(Line::Stop { reason, .. }) if reason == "user"));
    assert!(
        !alive(second) || {
            std::thread::sleep(Duration::from_secs(2));
            !alive(second)
        }
    );
    c.shutdown();
}

fn engine_harness(name: &str) -> Harness {
    let mut h = Harness::new(name);
    h.recorder_exe = recorder_exe();
    h.timing = timing();
    h.test_sources = Some("mic=synthetic:tone:440,call=synthetic:idle".into());
    h.config(json!({}));
    h
}

fn stored(data: &Path) -> Vec<voice_bridge::Stored> {
    EventLog::open(data).unwrap().after(0).unwrap()
}

fn a_restarted_engine_reattaches_and_stops_the_meeting() {
    let h = engine_harness("engine-reattach");
    let engine = h.start();
    let id = engine.start_meeting().unwrap();
    wait_for("a recording", || h.sink.last_pill().is_some_and(|p| p.phase == PillPhase::Meeting));
    let pid = recorder_pid(&h.data(), &id);
    // Quitting Voice never stops a recorder that records.
    engine.shutdown();
    drop(engine);
    std::thread::sleep(Duration::from_millis(500));
    assert!(alive(pid));
    assert!(read_recorder_file(&meeting_dir(&h.data(), &id)).is_some());

    let again = h.start();
    wait_for("the reattached meeting", || again.tray_state().meeting.as_deref() == Some("recording"));
    again.stop_meeting(StopReason::User).unwrap();
    assert_eq!(again.tray_state().meeting, None);
    assert!(matches!(lines(&h.data(), &id).last(), Some(Line::Stop { reason, .. }) if reason == "user"));
    wait_for("the recorder to exit", || !alive(pid));
    // Two engines followed the meeting; Rukoo got each event once.
    wait_done(&h.data(), &id);
    assert_once(&h.data(), &id);
    again.shutdown();
}

fn wait_done(data: &Path, id: &str) {
    wait_for("meeting.state done", || {
        stored(data)
            .iter()
            .any(|s| s.meeting.as_deref() == Some(id) && s.event == "meeting.state" && s.data["state"] == "done")
    });
}

fn assert_once(data: &Path, id: &str) {
    let mut seen = std::collections::HashSet::new();
    for s in stored(data).iter().filter(|s| s.meeting.as_deref() == Some(id)) {
        let key = match s.event.as_str() {
            "passage" => format!("passage {} {}", s.data["id"], s.data["revision"]),
            "mark" | "speaker" => format!("{} {}", s.event, s.data["id"]),
            "meeting.state" => format!("state {} {}", s.data["state"], s.data["at"]),
            other => other.to_string(),
        };
        assert!(seen.insert(key.clone()), "{key} reached Rukoo twice");
    }
}

fn transcription_waits_for_consent_and_starts_when_it_is_given() {
    let h = engine_harness("engine-consent");
    let engine = h.start();
    let mistral = |consent: bool| json!({"target": "meetings", "provider": "mistral", "endpoint": "https://api.mistral.ai/v1/audio/transcriptions", "model": "voxtral-mini-latest", "apiKey": "sk-test-not-a-real-key", "consent": consent});
    engine.settings_save_provider(mistral(false)).unwrap();
    let id = engine.start_meeting().unwrap();
    wait_for("1 s of audio", || {
        lines(&h.data(), &id).iter().any(|l| matches!(l, Line::Heartbeat { t, .. } if *t >= 1000))
    });
    engine.stop_meeting(StopReason::User).unwrap();
    wait_for("meeting.state processing", || {
        stored(&h.data()).iter().any(|s| s.event == "meeting.state" && s.data["state"] == "processing")
    });
    // Decision 10: the meeting recorded, and no audio went to Mistral without consent.
    std::thread::sleep(Duration::from_millis(1500));
    let events = stored(&h.data());
    assert!(!events.iter().any(|s| s.event == "passage"));
    assert!(!events.iter().any(|s| s.event == "meeting.state" && s.data["state"] == "done"));
    assert!(lock(&h.speech.meeting_heard).is_empty());

    engine.settings_save_provider(mistral(true)).unwrap();
    wait_done(&h.data(), &id);
    assert!(stored(&h.data()).iter().any(|s| s.event == "passage"));
    assert_eq!(lock(&h.speech.meeting_providers).last().map(String::as_str), Some("mistral"));
    engine.shutdown();
}

/// Rukoo's commands over the controller, without a screen process, a bucket or a diarizer.
fn control(c: &Arc<Controller>, data: &Path) -> Control {
    let log = EventLog::open(data).unwrap();
    let screen = ScreenOptions {
        data_dir: data.to_path_buf(),
        exe: data.join("no-screen.exe"),
        test: None,
        test_monitor: None,
        timing: Default::default(),
        free_bytes: None,
    };
    let screen = ScreenSupervisor::new(screen, None, |_| {}).unwrap();
    let media = MediaService::new(data, Arc::clone(c), None, Arc::new(RecordedScreen::default()), Arc::new(|_| None));
    let split = SplitService::new(Arc::clone(c), log.clone(), Arc::new(|| Err(ControlError::not_available("none"))));
    Control::new(Arc::clone(c), screen, log, Arc::default(), media, split)
}

fn meeting_retry_answers_by_state_audio_and_settings() {
    let dir = TempDir::new("retry");
    let data = dir.join("data");
    let (c, changes) = controller(&data, timing());
    let control = control(&c, &data);
    let id =
        MeetingControl::start(&control, StartArgs { tracks: Some(vec![Track::Mic]), ..StartArgs::default() }).unwrap();
    wait_clock(&c, 300);
    let refused = |what: &str| control.retry(&id).expect_err(what);
    assert_eq!(refused("recording").code, ErrorCode::Busy);
    control.stop(&id).unwrap();
    wait_change(&changes, "the end", |c| matches!(c, Change::Ended { .. }));
    // A meeting that still processes answers at once and goes on.
    control.retry(&id).unwrap();
    let state = |state: &str, reason: &str| {
        let data = json!({"state": state, "at": 1000, "endedAt": 1793003605120_u64, "reason": reason});
        control.log.append("meeting.state", Some(&id), data).unwrap();
    };
    state("failed", "API error 400");
    // A failed one starts the engine's pipeline once the engine set its hook, handing it the hold on the meeting;
    // the Settings and the audio can refuse it.
    assert_eq!(refused("no hook yet").code, ErrorCode::Failed);
    let followed = Arc::new(Mutex::new(Vec::<String>::new()));
    let allowed = Arc::new(AtomicBool::new(true));
    control.set_retry({
        let (followed, allowed) = (Arc::clone(&followed), Arc::clone(&allowed));
        Box::new(move |id, _held| {
            if !allowed.load(Ordering::SeqCst) {
                return Err("Allow sending meeting audio first.".into());
            }
            lock(&followed).push(id.to_owned());
            Ok(())
        })
    });
    control.retry(&id).unwrap();
    assert_eq!(*lock(&followed), [id.as_str()]);
    // Taken up again: a repeated meeting.retry answers `{}` without looking at the Settings.
    state("processing", "retry");
    allowed.store(false, Ordering::SeqCst);
    control.retry(&id).unwrap();
    assert_eq!(lock(&followed).len(), 1);
    // A log that still says `processing` while the store saved the failure, as a restored meeting's log can after
    // Voice quit before sending it, is taken up as failed: here the Settings refuse it.
    let failed = Outcome {
        state: MeetingState::Failed,
        at: 1000,
        ended_at: 1793003605120,
        reason: Some("API error 400".into()),
        done_at: None,
    };
    voice_meetings::Transcript::open(&meeting_dir(&data, &id)).unwrap().set_outcome(&failed).unwrap();
    let settings = refused("settings");
    assert_eq!((settings.code, settings.reason.as_deref()), (ErrorCode::NotAvailable, Some("settings")));
    state("failed", "API error 400");
    let settings = refused("settings");
    assert_eq!(
        (settings.code, settings.reason.as_deref(), settings.message.as_str()),
        (ErrorCode::NotAvailable, Some("settings"), "Allow sending meeting audio first.")
    );
    assert_eq!(lock(&followed).len(), 1);
    allowed.store(true, Ordering::SeqCst);
    // The cache limit removed a segment file the transcript still needs and left `audio/`, then the whole folder.
    let audio = meeting_dir(&data, &id).join("audio");
    let segment = std::fs::read_dir(audio.join("mic"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.extension().is_some_and(|e| e == "wav"))
        .expect("a recorded segment");
    for (from, away) in [(&segment, segment.with_extension("away")), (&audio, audio.with_extension("away"))] {
        std::fs::rename(from, &away).unwrap();
        let gone = refused("audio");
        assert_eq!((gone.code, gone.reason.as_deref()), (ErrorCode::NotAvailable, Some("audio")));
        std::fs::rename(&away, from).unwrap();
    }
    assert_eq!(control.retry("m-20000101-000000-0000").unwrap_err().code, ErrorCode::NotFound);
    assert_eq!(lock(&followed).len(), 1);
    control.retry(&id).unwrap();
    assert_eq!(lock(&followed).len(), 2);
    let done = json!({"state": "done", "at": 1000, "endedAt": 1793003605120_u64});
    control.log.append("meeting.state", Some(&id), done).unwrap();
    let complete = refused("done");
    assert_eq!((complete.code, complete.reason), (ErrorCode::NotAvailable, None));
    c.shutdown();
}
