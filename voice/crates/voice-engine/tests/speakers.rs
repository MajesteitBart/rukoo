//! When the local diarizer cannot run, a recovered meeting stays on its configured provider.
mod support;
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::Ordering;
use support::{lock, wait_for, Harness};
use voice_audio::SegmentWriter;
use voice_bridge::{EventLog, Stored};
use voice_core::speakers::Unavailable;
use voice_meetings::{CreateMeeting, Library};
use voice_protocol::{ScreenMode, StartedBy, Track};

fn tone(seconds: usize) -> Vec<i16> {
    (0..seconds * 16_000).map(|i| if (i / 27) % 2 == 0 { 4000 } else { -4000 }).collect()
}

fn record_meeting(data: &Path) -> String {
    let library = Library::open(data).unwrap();
    let dir = library
        .create(&CreateMeeting {
            title: "Planning".into(),
            tracks: vec![Track::Mic, Track::Call],
            sources: Default::default(),
            screen: ScreenMode::Off,
            started_by: StartedBy::Voice,
            context: None,
        })
        .unwrap();
    let mut timeline = OpenOptions::new().create(true).append(true).open(dir.path().join("timeline.jsonl")).unwrap();
    let mut line = |value: Value| {
        timeline.write_all(format!("{value}\n").as_bytes()).unwrap();
    };
    line(
        json!({"kind": "session", "t": 0, "wall": 1_793_000_000_000u64, "session": 1, "pid": 1, "resumed": false, "version": 1}),
    );
    for track in ["mic", "call"] {
        let file = format!("audio/{track}/000001.wav");
        let path = dir.path().join(&file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut writer = SegmentWriter::create(&path).unwrap();
        line(json!({"kind": "segment", "t": 0, "track": track, "seq": 1, "file": file}));
        writer.append(&tone(3)).unwrap();
        let samples = writer.close().unwrap();
        line(json!({"kind": "segment_end", "t": samples / 16, "track": track, "seq": 1, "samples": samples}));
    }
    line(json!({"kind": "stop", "t": 3000, "wall": 1_793_000_003_000u64, "reason": "user"}));
    dir.id().to_string()
}

fn events(data: &Path, id: &str) -> Vec<Stored> {
    EventLog::open(data).unwrap().meeting_events(id).unwrap().1
}

fn wait_done(data: &Path, id: &str) -> Vec<Stored> {
    wait_for("meeting.state done", || {
        events(data, id).iter().any(|e| e.event == "meeting.state" && e.data["state"] == "done")
    });
    events(data, id)
}

fn assert_one_call_speaker(events: &[Stored]) {
    let speakers: Vec<&Value> = events.iter().filter(|e| e.event == "speaker").map(|e| &e.data).collect();
    assert_eq!(
        speakers,
        [
            &json!({"id": "mic", "track": "mic", "label": "You"}),
            &json!({"id": "call-1", "track": "call", "label": "Speaker 1"}),
        ]
    );
    let calls: Vec<&Value> =
        events.iter().filter(|e| e.event == "passage" && e.data["track"] == "call").map(|e| &e.data).collect();
    assert!(!calls.is_empty(), "the call was transcribed");
    for passage in calls {
        assert_eq!(passage["speaker"], "call-1", "{passage}");
    }
}

#[test]
fn nemotron_that_can_t_run_never_falls_back_to_mistral() {
    let h = Harness::new("speakers-no-fallback");
    // Mistral is set up for dictation, with a key; meetings stay on this computer.
    h.config(json!({
        "audio_provider": "mistral",
        "audio_api_key": "test-provider-key",
        "audio_endpoint": "https://api.mistral.ai/v1/audio/transcriptions",
        "audio_model": "voxtral-mini-latest",
        "meetings_audio_provider": "orukeet",
    }));
    *lock(&h.speech.diarizer_error) = Some(Unavailable::Runtime);
    let id = record_meeting(&h.data());
    let engine = h.start();
    assert_eq!(engine.settings_state()["speakers"]["reason"], "runtime");
    let events = wait_done(&h.data(), &id);
    assert_one_call_speaker(&events);
    assert!(h.speech.diarizers.load(Ordering::SeqCst) >= 1);
    assert_eq!(h.speech.streams.load(Ordering::SeqCst), 0, "no stream was built");
    let providers = lock(&h.speech.meeting_providers).clone();
    assert!(!providers.is_empty() && providers.iter().all(|p| p == "orukeet"), "{providers:?}");
    engine.shutdown();
}
