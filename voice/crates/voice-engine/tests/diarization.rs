//! Speaker diarization's Settings through the engine API (voice/ui/API.md): the provider form and
//! its key, Test connection against a stand-in for pyannoteAI on this computer, `SpeakersState`,
//! and the bridge's `status.diarization`. Nothing here reaches pyannoteAI.

mod support;

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::{json, Value};
use support::{lock, Harness};
use voice_core::config::ConsentMode;
use voice_protocol::StatusDiarization;

const KEY: &str = "pk-test-0123456789";
const PYANNOTE: &str = "https://api.pyannote.ai/v1";

fn code<T: std::fmt::Debug>(result: Result<T, voice_engine::ApiError>) -> String {
    result.unwrap_err().code
}

/// The pyannoteAI form as the page sends it.
fn pyannote(key: Value, endpoint: &str, model: &str, consent: bool) -> Value {
    json!({
        "target": "diarization", "provider": "pyannote", "endpoint": endpoint,
        "model": model, "apiKey": key, "consent": consent
    })
}

/// The Nemotron form as the page sends it.
fn nemotron() -> Value {
    json!({
        "target": "diarization", "provider": "nemotron", "endpoint": "", "model": "",
        "apiKey": "", "consent": false
    })
}

/// The newest `status` event's data.
fn last_status(h: &Harness) -> Value {
    voice_bridge::EventLog::open(&h.data())
        .unwrap()
        .after(0)
        .unwrap()
        .into_iter()
        .rev()
        .find(|e| e.event == "status")
        .expect("a status event")
        .data
}

#[test]
fn the_form_saves_pyannote_and_nemotron_by_api_md_s_rules() {
    let h = Harness::new("diarization-form");
    h.config(json!({}));
    let engine = h.start();
    let before = h.saved_config();
    for refused in [
        json!({"target": "diarization", "provider": "openai", "endpoint": "", "model": "", "apiKey": KEY, "consent": false}),
        pyannote(json!(KEY), "http://api.pyannote.ai/v1", "", false),
        pyannote(json!(KEY), "ftp://api.pyannote.ai/v1", "", false),
        pyannote(json!(KEY), PYANNOTE, "precision-9", false),
        pyannote(json!(7), PYANNOTE, "", false),
    ] {
        assert_eq!(
            code(engine.settings_save_provider(refused.clone())),
            "invalid_value",
            "{refused}"
        );
    }
    assert_eq!(h.saved_config(), before, "nothing was saved");

    // An empty endpoint and model mean pyannoteAI's own.
    engine
        .settings_save_provider(pyannote(json!(KEY), "", "", false))
        .unwrap();
    let saved = h.saved_config();
    assert_eq!(saved.meetings_diarization_provider, "pyannote");
    assert_eq!(saved.meetings_diarization_endpoint, PYANNOTE);
    assert_eq!(saved.meetings_diarization_model, "precision-3");
    assert_eq!(saved.meetings_diarization_api_key, KEY);
    assert_eq!(saved.meetings_diarization_consent, None);
    let state = engine.settings_state();
    assert_eq!(state["config"]["meetings"]["diarizationKeySaved"], true);
    assert!(
        !state.to_string().contains(KEY),
        "the key never reaches the page"
    );

    // `null` keeps the key for the same host, never for another.
    engine
        .settings_save_provider(pyannote(
            Value::Null,
            "https://api.pyannote.ai/v1/",
            "Precision-2",
            false,
        ))
        .unwrap();
    let saved = h.saved_config();
    assert_eq!(saved.meetings_diarization_api_key, KEY);
    assert_eq!(
        saved.meetings_diarization_endpoint, PYANNOTE,
        "no trailing /"
    );
    assert_eq!(saved.meetings_diarization_model, "precision-2");
    engine
        .settings_save_provider(pyannote(
            Value::Null,
            "https://eu.pyannote.example/v1",
            "",
            false,
        ))
        .unwrap();
    assert_eq!(h.saved_config().meetings_diarization_api_key, "");

    // Agreeing with live labels on stores a stream agreement for the endpoint's host.
    engine
        .settings_save_provider(pyannote(json!(KEY), PYANNOTE, "", true))
        .unwrap();
    let consent = h.saved_config().meetings_diarization_consent.unwrap();
    assert_eq!(
        (
            consent.provider.as_str(),
            consent.host.as_str(),
            consent.mode
        ),
        ("pyannote", "api.pyannote.ai", ConsentMode::Stream)
    );
    // Live labels off: agreeing again keeps the stream agreement, which covers uploads.
    engine
        .settings_set("meetings.liveSpeakers", json!(false))
        .unwrap();
    engine
        .settings_save_provider(pyannote(Value::Null, PYANNOTE, "", true))
        .unwrap();
    assert_eq!(
        h.saved_config().meetings_diarization_consent.unwrap().mode,
        ConsentMode::Stream
    );
    // Taken back, then agreed with live labels off: uploads only.
    engine
        .settings_save_provider(pyannote(Value::Null, PYANNOTE, "", false))
        .unwrap();
    assert_eq!(h.saved_config().meetings_diarization_consent, None);
    engine
        .settings_save_provider(pyannote(Value::Null, PYANNOTE, "", true))
        .unwrap();
    assert_eq!(
        h.saved_config().meetings_diarization_consent.unwrap().mode,
        ConsentMode::Batch
    );
    assert_eq!(
        engine.settings_state()["speakers"]["postMeetingReady"],
        true
    );
    // Live labels on again: an agreement for uploads doesn't cover the stream, so the page asks.
    engine
        .settings_set("meetings.liveSpeakers", json!(true))
        .unwrap();
    let speakers = engine.settings_state()["speakers"].clone();
    assert_eq!(speakers["reason"], "consent");
    assert_eq!(
        speakers["consent"],
        json!({"state": "required", "mode": "stream", "host": "api.pyannote.ai"})
    );
    assert_eq!(
        speakers["batchConsent"],
        json!({"state": "granted", "mode": "batch", "host": "api.pyannote.ai"})
    );

    engine.settings_remove_key("diarization").unwrap();
    assert_eq!(h.saved_config().meetings_diarization_api_key, "");
    let speakers = engine.settings_state()["speakers"].clone();
    assert_eq!(
        (&speakers["reason"], &speakers["postMeetingReason"]),
        (&json!("key"), &json!("key"))
    );
    assert_eq!(
        code(engine.settings_remove_key("nonsense")),
        "invalid_value"
    );

    // Nemotron keeps nothing of pyannoteAI's.
    engine
        .settings_save_provider(pyannote(json!(KEY), PYANNOTE, "community-1", true))
        .unwrap();
    engine.settings_save_provider(nemotron()).unwrap();
    let saved = h.saved_config();
    assert_eq!(saved.meetings_diarization_provider, "nemotron");
    assert_eq!(saved.meetings_diarization_endpoint, "");
    assert_eq!(saved.meetings_diarization_model, "");
    assert_eq!(saved.meetings_diarization_api_key, "");
    assert_eq!(saved.meetings_diarization_consent, None);
    engine.shutdown();
}

/// The pyannoteAI form with the agreement's checkbox untouched: `consent` is `null`.
fn untouched(key: Value, endpoint: &str, model: &str) -> Value {
    let mut form = pyannote(key, endpoint, model, false);
    form["consent"] = Value::Null;
    form
}

#[test]
fn a_save_that_leaves_the_agreement_alone_keeps_it_for_the_same_host() {
    let h = Harness::new("diarization-keep");
    h.config(json!({}));
    let engine = h.start();
    // Agreed with live labels off: uploads only.
    engine
        .settings_set("meetings.liveSpeakers", json!(false))
        .unwrap();
    engine
        .settings_save_provider(pyannote(json!(KEY), PYANNOTE, "", true))
        .unwrap();
    assert_eq!(
        h.saved_config().meetings_diarization_consent.unwrap().mode,
        ConsentMode::Batch
    );
    // Live labels on: the page asks to stream. Saving another model without touching the box
    // keeps the upload agreement, so finished meetings still diarize.
    engine
        .settings_set("meetings.liveSpeakers", json!(true))
        .unwrap();
    engine
        .settings_save_provider(untouched(Value::Null, PYANNOTE, "precision-2"))
        .unwrap();
    let saved = h.saved_config();
    assert_eq!(saved.meetings_diarization_model, "precision-2");
    assert_eq!(
        saved.meetings_diarization_consent.unwrap().mode,
        ConsentMode::Batch
    );
    let speakers = engine.settings_state()["speakers"].clone();
    assert_eq!(speakers["postMeetingReady"], true);
    assert_eq!(speakers["reason"], "consent");
    // Left out counts as untouched too.
    let mut form = untouched(Value::Null, PYANNOTE, "precision-2");
    form.as_object_mut().unwrap().remove("consent");
    engine.settings_save_provider(form).unwrap();
    assert!(h.saved_config().meetings_diarization_consent.is_some());
    // Another host: the agreement named the old one, so it goes, as the key does.
    engine
        .settings_save_provider(untouched(json!(KEY), "https://eu.pyannote.example/v1", ""))
        .unwrap();
    assert_eq!(h.saved_config().meetings_diarization_consent, None);
    // Anything but true, false or null is refused.
    assert_eq!(
        code(engine.settings_save_provider(json!({
            "target": "diarization", "provider": "pyannote", "endpoint": PYANNOTE,
            "model": "", "apiKey": null, "consent": "yes"
        }))),
        "invalid_value"
    );
    engine.shutdown();
}

#[test]
fn speakers_say_who_diarizes_live_and_after_the_meeting_and_why_not() {
    // The harness' speech can't run Nemotron on this computer.
    let h = Harness::new("diarization-speakers");
    h.config(json!({}));
    let engine = h.start();
    let speakers = engine.settings_state()["speakers"].clone();
    assert_eq!(speakers["engine"], "nemotron");
    assert_eq!(speakers["builtIn"], false);
    assert_eq!(speakers["reason"], "platform");
    assert_eq!(speakers["postMeetingEngine"], "nemotron");
    assert_eq!(speakers["postMeetingReady"], false);
    assert_eq!(speakers["postMeetingReason"], "platform");
    let none = json!({"state": "not_needed", "mode": null, "host": null});
    assert_eq!(speakers["consent"], none);
    assert_eq!(speakers["batchConsent"], none);
    // The live switch never stops diarization the user starts.
    engine
        .settings_set("meetings.liveSpeakers", json!(false))
        .unwrap();
    let speakers = engine.settings_state()["speakers"].clone();
    assert_eq!(speakers["reason"], "off");
    assert_eq!(speakers["postMeetingReason"], "platform");
    engine.shutdown();

    let state = |patch: Value| {
        let h = Harness::new("diarization-speakers-cloud");
        let mut config = json!({
            "meetings_diarization_provider": "pyannote",
            "meetings_diarization_api_key": KEY,
            "meetings_diarization_endpoint": PYANNOTE,
            "meetings_diarization_model": "precision-3",
        });
        for (key, value) in patch.as_object().unwrap() {
            config[key] = value.clone();
        }
        h.config(config);
        let engine = h.start();
        let speakers = engine.settings_state()["speakers"].clone();
        engine.shutdown();
        speakers
    };
    let unagreed = state(json!({}));
    assert_eq!(unagreed["engine"], "pyannote");
    assert_eq!(unagreed["reason"], "consent");
    assert_eq!(unagreed["postMeetingEngine"], "pyannote");
    assert_eq!(unagreed["postMeetingReason"], "consent");
    assert_eq!(
        unagreed["consent"],
        json!({"state": "required", "mode": "stream", "host": "api.pyannote.ai"})
    );
    let keyless = state(json!({"meetings_diarization_api_key": ""}));
    assert_eq!(
        (&keyless["reason"], &keyless["postMeetingReason"]),
        (&json!("key"), &json!("key"))
    );
    // An endpoint Voice can't use, as one edited by hand: plain http to another computer.
    let broken = state(json!({"meetings_diarization_endpoint": "http://api.pyannote.ai/v1"}));
    assert_eq!(
        (&broken["reason"], &broken["postMeetingReason"]),
        (&json!("config"), &json!("config"))
    );
    let agreed = state(json!({
        "meetings_diarization_consent": {"provider": "pyannote", "host": "api.pyannote.ai", "mode": "stream"}
    }));
    assert_eq!(agreed["ready"], true);
    assert_eq!(agreed["reason"], Value::Null);
    assert_eq!(agreed["postMeetingReady"], true);
    assert_eq!(agreed["consent"]["state"], "granted");
    assert_eq!(agreed["batchConsent"]["state"], "granted");
    // A server on this computer needs no agreement.
    let local = state(json!({"meetings_diarization_endpoint": "http://127.0.0.1:9/v1"}));
    assert_eq!(local["ready"], true);
    assert_eq!(local["consent"], none);
    // Mistral's realtime model labels live; pyannoteAI only diarizes finished meetings.
    let built_in = state(json!({
        "meetings_audio_provider": "mistral",
        "meetings_audio_api_key": "sk-test",
        "meetings_audio_endpoint": "https://api.mistral.ai/v1/audio/transcriptions",
        "meetings_audio_model": "voxtral-mini-transcribe-realtime-3",
    }));
    assert_eq!(built_in["engine"], "mistral");
    assert_eq!(built_in["builtIn"], true);
    assert_eq!(built_in["postMeetingEngine"], "pyannote");
    assert_eq!(built_in["consent"]["mode"], "batch");
}

#[test]
fn every_status_tells_rukoo_which_diarizer_runs() {
    let h = Harness::new("diarization-status");
    h.config(json!({}));
    let engine = h.start();
    let control = engine.meeting_control().unwrap();
    let nemotron = StatusDiarization {
        provider: "nemotron".into(),
        model: String::new(),
        ready: false,
    };
    assert_eq!(control.status().diarization, Some(nemotron));
    assert_eq!(
        last_status(&h)["diarization"],
        json!({"provider": "nemotron", "model": "", "ready": false})
    );
    engine
        .settings_save_provider(pyannote(json!(KEY), PYANNOTE, "precision-2", true))
        .unwrap();
    let pyannote_ready = json!({"provider": "pyannote", "model": "precision-2", "ready": true});
    assert_eq!(last_status(&h)["diarization"], pyannote_ready);
    assert_eq!(
        control.status().diarization,
        Some(StatusDiarization {
            provider: "pyannote".into(),
            model: "precision-2".into(),
            ready: true,
        })
    );
    // The rest of the status is as before.
    let status = last_status(&h);
    assert_eq!(status["dictating"], false);
    assert_eq!(status["recording"], Value::Null);
    // Without its key pyannoteAI can't run, and Rukoo hears so.
    engine.settings_remove_key("diarization").unwrap();
    assert_eq!(last_status(&h)["diarization"]["ready"], false);
    // A change that doesn't touch diarization sends no new status.
    let head = voice_bridge::EventLog::open(&h.data()).unwrap().head();
    engine.settings_set("ui.theme", json!("light")).unwrap();
    assert_eq!(
        voice_bridge::EventLog::open(&h.data()).unwrap().head(),
        head
    );
    engine.shutdown();
}

/// The requests the stand-in heard: each request line with its Authorization.
type Heard = Arc<Mutex<Vec<(String, String)>>>;

/// A stand-in for pyannoteAI on this computer: `GET /v1/test` answers 200 for `pk-good`, 402 for
/// `pk-broke` and 401 for any other key. Returns its endpoint and what it heard.
fn fake_pyannote() -> (String, Heard) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let heard = Arc::clone(&seen);
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else {
                continue;
            };
            let Ok(clone) = stream.try_clone() else {
                continue;
            };
            let mut reader = BufReader::new(clone);
            let mut line = String::new();
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            let mut auth = String::new();
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).unwrap_or(0) == 0 || header == "\r\n" {
                    break;
                }
                if let Some((name, value)) = header.split_once(':') {
                    if name.eq_ignore_ascii_case("authorization") {
                        auth = value.trim().to_string();
                    }
                }
            }
            lock(&heard).push((line.trim().to_string(), auth.clone()));
            let status = match auth.as_str() {
                "Bearer pk-good" => "200 OK",
                "Bearer pk-broke" => "402 Payment Required",
                _ => "401 Unauthorized",
            };
            let body = "{}";
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (format!("http://127.0.0.1:{port}/v1"), seen)
}

#[test]
fn test_connection_checks_the_key_and_sends_a_saved_one_only_to_its_host() {
    let (endpoint, seen) = fake_pyannote();
    let h = Harness::new("diarization-test");
    h.config(json!({}));
    let engine = h.start();
    assert_eq!(
        engine
            .settings_test_diarization(&endpoint, Some("pk-good".into()))
            .unwrap(),
        json!({"ok": true})
    );
    assert_eq!(
        lock(&seen).last().cloned(),
        Some((
            "GET /v1/test HTTP/1.1".to_string(),
            "Bearer pk-good".to_string()
        ))
    );
    let refused = engine
        .settings_test_diarization(&endpoint, Some("pk-bad".into()))
        .unwrap_err();
    assert_eq!(refused.code, "auth");
    assert!(!refused.message.contains("pk-bad"), "{refused:?}");
    assert_eq!(
        code(engine.settings_test_diarization(&endpoint, Some("pk-broke".into()))),
        "provider"
    );
    let asked = lock(&seen).len();
    // No key to test: nothing goes out.
    assert_eq!(
        code(engine.settings_test_diarization(&endpoint, Some("  ".into()))),
        "config"
    );
    let none = engine
        .settings_test_diarization(&endpoint, None)
        .unwrap_err();
    assert_eq!(
        (none.code.as_str(), none.message.as_str()),
        ("config", "Enter the API key to test.")
    );
    assert_eq!(
        code(engine.settings_test_diarization("http://example.com/v1", Some("pk-good".into()))),
        "config"
    );
    assert_eq!(lock(&seen).len(), asked);

    // A saved key is tested at its own host, and never sent to another.
    engine
        .settings_save_provider(pyannote(json!("pk-good"), &endpoint, "", false))
        .unwrap();
    assert_eq!(
        engine.settings_test_diarization(&endpoint, None).unwrap(),
        json!({"ok": true})
    );
    assert_eq!(lock(&seen).len(), asked + 1);
    assert_eq!(
        code(engine.settings_test_diarization(PYANNOTE, None)),
        "config"
    );
    assert_eq!(lock(&seen).len(), asked + 1);
    // Nothing was saved by testing.
    assert_eq!(h.saved_config().meetings_diarization_api_key, "pk-good");
    engine.shutdown();
}
