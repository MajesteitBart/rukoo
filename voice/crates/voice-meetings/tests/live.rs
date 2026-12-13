//! A real recorder and pipeline restart mid-meeting. Replayed passages and the gap remain in the durable event log.

mod common;

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use common::*;
use serde_json::{json, Value};
use voice_bridge::EventLog;
use voice_meetings::{CreateMeeting, Library, MeetingDir, Pipeline, PipelineOptions, Timing};
use voice_protocol::{ScreenMode, StartedBy, Track};
use voice_recorder::control::Client as RecorderClient;
use voice_recorder::meeting::read_recorder_file;

/// CI machines are slow and run several recorders at once.
const WAIT: Duration = Duration::from_secs(60);

fn write_wav(path: &Path, pcm: &[i16]) {
    let mut bytes = voice_audio::segment_header(pcm.len() as u64).to_vec();
    for s in pcm {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    fs::write(path, bytes).unwrap();
}

fn data_of<'a>(events: &'a [Value], name: &str) -> Vec<&'a Value> {
    events.iter().filter(|e| e["event"] == name).map(|e| &e["data"]).collect()
}

struct Meeting {
    _tmp: TempDir,
    dir: MeetingDir,
    log: EventLog,
    sources: Vec<String>,
    logs: PathBuf,
}

impl Meeting {
    fn new(name: &str) -> Meeting {
        let tmp = TempDir::new(name);
        let data = tmp.path().join("data");
        let library = Library::open(&data).unwrap();
        let log = EventLog::open(&data).unwrap();
        // Speech-like bursts: 1.2 s of sound, 1.3 s of silence, over and over.
        let wav = tmp.path().join("speech.wav");
        write_wav(&wav, &speech(&[(1.2, true), (1.3, false)]));
        let sources = vec![format!("mic=file:{},loop", wav.display()), "call=synthetic:tone:660".to_owned()];
        let dir = library
            .create(&CreateMeeting {
                title: "End to end".into(),
                tracks: vec![Track::Mic, Track::Call],
                sources: BTreeMap::from([
                    ("mic".to_owned(), sources[0][4..].to_owned()),
                    ("call".to_owned(), sources[1][5..].to_owned()),
                ]),
                screen: ScreenMode::Off,
                started_by: StartedBy::Voice,
                context: None,
            })
            .unwrap();
        let logs = tmp.path().join("logs");
        fs::create_dir_all(&logs).unwrap();
        Meeting { dir, log, sources, logs, _tmp: tmp }
    }

    fn wait_events(&self, what: &str, check: impl Fn(&[Value]) -> bool) -> Vec<Value> {
        wait_until(what, WAIT, || {
            let events: Vec<_> = self
                .log
                .after(0)
                .unwrap()
                .into_iter()
                .map(|stored| json!({"event": stored.event, "data": stored.data}))
                .collect();
            check(&events).then_some(events)
        })
    }

    fn record(&self, resume: bool) -> Child {
        let n = fs::read_dir(&self.logs).unwrap().count();
        let stderr = fs::File::create(self.logs.join(format!("recorder-{n}.log"))).unwrap();
        let mut command = Command::new(recorder_exe());
        command.arg("record").arg("--meeting").arg(self.dir.path()).args(["--segment-ms", "2000"]);
        for source in &self.sources {
            command.args(["--track", source]);
        }
        if resume {
            command.arg("--resume");
        }
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(stderr).spawn().expect("start rukoo-voice-recorder")
    }

    fn pipeline(&self) -> voice_meetings::PipelineHandle {
        let options = PipelineOptions {
            timing: Timing { poll: Duration::from_millis(50), ..Timing::default() },
            ..PipelineOptions::new(Arc::new(Echo::default()))
        };
        Pipeline::start(self.dir.clone(), self.log.clone(), options)
    }

    fn stop(&self, child: &mut Child) {
        let file =
            wait_until("recorder.json", WAIT, || read_recorder_file(self.dir.path()).filter(|f| f.pid == child.id()));
        let mut client = RecorderClient::connect(file.port, Duration::from_secs(5)).unwrap();
        let reply = client.request(&json!({"token": file.token, "cmd": "stop"})).unwrap();
        assert_eq!(reply["ok"], true, "{reply}");
        wait_until("the recorder to exit", WAIT, || child.try_wait().unwrap());
    }

    fn timeline(&self) -> Vec<Value> {
        fs::read_to_string(self.dir.path().join("timeline.jsonl"))
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect()
    }

    fn wait_for_heartbeat(&self, t: u64) {
        wait_until("a heartbeat", WAIT, || {
            self.timeline().iter().any(|l| l["kind"] == "heartbeat" && l["t"].as_u64() >= Some(t)).then_some(())
        });
    }
}

/// Kills a recorder that is still running when a test fails, so it doesn't outlive the test.
struct Running(Option<Child>);

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            if child.try_wait().ok().flatten().is_none() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

#[test]
fn a_recorder_crash_leaves_a_gap_mark_and_no_passage_twice() {
    let m = Meeting::new("crash");
    let mut recorder = Running(Some(m.record(false)));
    let pipeline = m.pipeline();
    m.wait_events("a passage before the crash", |events| !data_of(events, "passage").is_empty());

    // A hard kill, the way a crash ends the recorder.
    let mut child = recorder.0.take().unwrap();
    child.kill().unwrap();
    child.wait().unwrap();
    // The app restarts too: a new pipeline takes over from transcript.db.
    pipeline.shutdown();
    std::thread::sleep(Duration::from_millis(1500));
    let pipeline = m.pipeline();
    recorder.0 = Some(m.record(true));
    let resumed_at = wait_until("the resumed session", WAIT, || {
        m.timeline().iter().find(|l| l["kind"] == "crash").and_then(|l| l["t"].as_u64())
    });
    m.wait_for_heartbeat(resumed_at + 3000);
    m.wait_events("a passage after the resume", |events| {
        data_of(events, "passage").iter().any(|p| p["start"].as_u64() > Some(resumed_at))
    });
    m.stop(recorder.0.as_mut().unwrap());
    let events = m.wait_events("done", |events| data_of(events, "meeting.state").iter().any(|e| e["state"] == "done"));
    pipeline.shutdown();

    let events = &events;
    let crash = m.timeline().into_iter().find(|l| l["kind"] == "crash").unwrap();
    let gaps: Vec<&Value> = data_of(events, "mark").into_iter().filter(|k| k["kind"] == "gap").collect();
    assert_eq!(gaps.len(), 1, "{gaps:?}");
    assert_eq!(
        gaps[0],
        &json!({
            "id": format!("gap-all-{}", crash["lastSeen"]),
            "kind": "gap",
            "at": crash["lastSeen"],
            "until": crash["t"],
            "track": null,
            "detail": "crash",
            "label": null,
        })
    );
    let passages = data_of(events, "passage");
    let mut seen = HashSet::new();
    for p in &passages {
        assert!(seen.insert((p["id"].as_str().unwrap(), p["revision"].as_u64().unwrap())), "sent twice: {p}");
        // No passage claims the time the recorder was down.
        let (start, end) = (p["start"].as_u64().unwrap(), p["end"].as_u64().unwrap());
        let (lost, back) = (crash["lastSeen"].as_u64().unwrap(), crash["t"].as_u64().unwrap());
        assert!(end <= lost + 1000 || start >= back, "{p} overlaps {lost}..{back}");
    }
    assert_eq!(seen.len(), passages.len());
    assert!(passages.iter().any(|p| p["start"].as_u64() < Some(resumed_at)));
    assert!(passages.iter().any(|p| p["start"].as_u64() > Some(resumed_at)));
    assert_eq!(
        data_of(events, "meeting.state").iter().map(|s| s["state"].as_str().unwrap()).collect::<Vec<_>>(),
        ["recording", "processing", "done"]
    );
}
