//! Checks every vector in `voice/fixtures/protocol-vectors.json`, which Rukoo's tests read too.
//! The file is read where it is, not from a copy, so both sides always test the same examples.

use std::collections::HashMap;
use std::fs;

use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use voice_protocol::{
    negotiate, paths, replay_plan, split_reasons, validate_discovery, validate_incoming,
    validate_media_open_result, validate_split_result, validate_sync_settings_result, Discovery,
    EventBody, MediaOpenResult, Message, Platform, Replay, Reply, Side, SplitResult, SplitStage,
    PROTOCOL,
};

fn vectors() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/protocol-vectors.json"
    );
    let text = fs::read_to_string(path).unwrap_or_else(|e| panic!("reading {path}: {e}"));
    serde_json::from_str(&text).expect("the vectors are JSON")
}

fn section<'a>(vectors: &'a Value, path: &[&str]) -> &'a [Value] {
    let mut value = vectors;
    for key in path {
        value = &value[*key];
    }
    let list = value
        .as_array()
        .unwrap_or_else(|| panic!("section {path:?} is missing"));
    assert!(!list.is_empty(), "section {path:?} is empty");
    list
}

fn text<'a>(vector: &'a Value, key: &str) -> &'a str {
    vector[key]
        .as_str()
        .unwrap_or_else(|| panic!("vector {vector} has no {key}"))
}

fn side(vector: &Value) -> Side {
    Side::parse(text(vector, "from")).expect("from is voice or rukoo")
}

#[test]
fn the_vectors_describe_this_version() {
    assert_eq!(vectors()["protocol"], json!(PROTOCOL));
}

#[test]
fn every_valid_message_is_accepted_and_serializes_back() {
    let vectors = vectors();
    for vector in section(&vectors, &["valid"]) {
        let name = text(vector, "name");
        let input = &vector["message"];
        let message = validate_incoming(side(vector), input)
            .unwrap_or_else(|e| panic!("{name}: rejected with reason {:?}", e.reason));

        let output = message.to_value();
        assert_eq!(output, expected_output(name, input), "{name}: serialized");
        let again = validate_incoming(side(vector), &output)
            .unwrap_or_else(|e| panic!("{name}: own output rejected: {e}"));
        assert_eq!(again, message, "{name}: round trip");
        assert_data_deserializes_alike(name, &message, input);
    }
}

/// What serializing the typed message gives: the input without the fields this version doesn't
/// know, and with the defaults filled in.
fn expected_output(name: &str, input: &Value) -> Value {
    let mut expected = input.clone();
    let object = expected.as_object_mut().unwrap();
    match name {
        "hello with a cursor and an unknown field" => {
            object.remove("future");
        }
        "start a meeting with the defaults"
        | "start a meeting with null arguments, which count as left out"
        | "status request with null args, which count as {}" => {
            object.insert("args".into(), json!({}));
        }
        "hello with a null clientVersion, which counts as left out" => {
            object.remove("clientVersion");
        }
        "list with a null limit, which counts as left out" => {
            object.insert("args".into(), json!({ "limit": 50 }));
        }
        "status event with a null meeting, which counts as left out" => {
            object.remove("meeting");
        }
        "open media with a null end, which counts as left out" => {
            object["args"].as_object_mut().unwrap().remove("end");
        }
        // `args` holds `force` only when it is true.
        "diarize with force false, which counts as left out"
        | "diarize with a null force, which counts as left out" => {
            object["args"].as_object_mut().unwrap().remove("force");
        }
        "status event with a null diarization, which counts as left out" => {
            object["data"]
                .as_object_mut()
                .unwrap()
                .remove("diarization");
        }
        "welcome with a null diarization, which counts as left out" => {
            object["status"]
                .as_object_mut()
                .unwrap()
                .remove("diarization");
        }
        _ => {}
    }
    expected
}

/// The serde `Deserialize` impls must read a checked event's data as the checks do.
fn assert_data_deserializes_alike(name: &str, message: &Message, input: &Value) {
    fn same<T: DeserializeOwned + PartialEq + std::fmt::Debug>(
        name: &str,
        checked: &T,
        data: &Value,
    ) {
        let read: T = serde_json::from_value(data.clone())
            .unwrap_or_else(|e| panic!("{name}: data doesn't deserialize: {e}"));
        assert_eq!(&read, checked, "{name}: deserialized data");
    }
    let Message::Event(event) = message else {
        return;
    };
    let data = &input["data"];
    match &event.body {
        EventBody::Status(v) => same(name, v, data),
        EventBody::MeetingStarted(v) => same(name, v, data),
        EventBody::MeetingStarting(v) => same(name, v, data),
        EventBody::MeetingState(v) => same(name, v, data),
        EventBody::Speaker(v) => same(name, v, data),
        EventBody::SpeakerRemoved(v) => same(name, v, data),
        EventBody::Passage(v) => same(name, v, data),
        EventBody::PassageRemoved(v) => same(name, v, data),
        EventBody::Mark(v) => same(name, v, data),
        EventBody::Frame(v) => same(name, v, data),
        EventBody::MeetingRemoved { .. }
        | EventBody::MeetingData { .. }
        | EventBody::Unknown { .. } => {}
    }
}

/// The results and the `not_available` reasons of the replies with the id of a `command`
/// command, which must hold split results, as Rukoo checks them.
fn split_replies(command: &str) -> (Vec<SplitResult>, Vec<String>) {
    let vectors = vectors();
    let valid = section(&vectors, &["valid"]);
    let ids: Vec<&Value> = valid
        .iter()
        .filter(|v| v["message"]["command"] == command)
        .map(|v| &v["message"]["id"])
        .collect();
    assert!(!ids.is_empty(), "no {command} command in the vectors");
    let (mut results, mut reasons) = (Vec::new(), Vec::new());
    for vector in valid {
        let message = &vector["message"];
        if message["type"] != "reply" || !ids.contains(&&message["id"]) {
            continue;
        }
        let name = text(vector, "name");
        match validate_incoming(Side::Voice, message).unwrap() {
            Message::Reply(Reply {
                outcome: Ok(result),
                ..
            }) => results.push(
                validate_split_result(&result)
                    .unwrap_or_else(|e| panic!("{name}: rejected with reason {:?}", e.reason)),
            ),
            Message::Reply(Reply {
                outcome: Err(error),
                ..
            }) => {
                if error.code == "not_available" {
                    reasons.push(error.reason.unwrap_or_else(|| panic!("{name}: no reason")));
                }
            }
            other => panic!("{name}: not a reply: {other:?}"),
        }
    }
    (results, reasons)
}

/// A reply doesn't say which command it answers: the replies with the id of a `speakers.split`
/// command must hold split results, as Rukoo checks them.
#[test]
fn the_replies_to_a_split_hold_split_results() {
    let (results, _) = split_replies("speakers.split");
    assert!(results.contains(&SplitResult::running(412_000, 3_605_120)));
    assert!(results.contains(&SplitResult::done(3)));
    // `speakers.split` never names an engine or a generation, so an older Rukoo reads what it
    // always did, and it never answers `none`.
    assert!(results.iter().all(|r| matches!(
        r,
        SplitResult::Running { .. }
            | SplitResult::Done {
                engine: None,
                model: None,
                generation: None,
                ..
            }
    )));
}

/// The replies to `speakers.diarize` hold split results too: `done` with and without an engine and
/// its model, and every reason a diarizer can't run for.
#[test]
fn the_replies_to_a_diarize_hold_split_results() {
    let (results, reasons) = split_replies("speakers.diarize");
    assert!(results.contains(&SplitResult::running(412_000, 3_605_120)));
    // pyannoteAI can't say how far its job got: it names the job's stage.
    assert!(results.contains(&SplitResult::staged(SplitStage::Queued)));
    assert!(results.contains(&SplitResult::Done {
        voices: 4,
        engine: Some("pyannote".into()),
        model: Some("precision-3".into()),
        generation: None,
    }));
    assert!(results.contains(&SplitResult::Done {
        voices: 2,
        engine: Some("nemotron".into()),
        model: None,
        generation: None,
    }));
    // A rerun names its generation, so Rukoo sees it finished even when nothing changed.
    assert!(results.contains(&SplitResult::Done {
        voices: 4,
        engine: Some("pyannote".into()),
        model: Some("precision-3".into()),
        generation: Some(2),
    }));
    assert!(results.contains(&SplitResult::done(1)));
    // Only `speakers.status` answers `none`.
    assert!(!results.contains(&SplitResult::None));
    for reason in [
        split_reasons::KEY,
        split_reasons::CONSENT,
        split_reasons::CONFIG,
        split_reasons::AUDIO,
    ] {
        assert!(reasons.iter().any(|r| r == reason), "no {reason} refusal");
    }
    let known = [
        split_reasons::CPU,
        split_reasons::RUNTIME,
        split_reasons::MODEL,
        split_reasons::AUDIO,
        split_reasons::KEY,
        split_reasons::CONSENT,
        split_reasons::CONFIG,
    ];
    assert!(
        reasons.iter().all(|r| known.contains(&r.as_str())),
        "{reasons:?}"
    );
}

/// The replies to `speakers.status` hold split results: `running`, `done` with its generation, and
/// `none` for a track that has neither a run nor a stored result.
#[test]
fn the_replies_to_a_status_hold_split_results() {
    let (results, reasons) = split_replies("speakers.status");
    assert!(results.contains(&SplitResult::None));
    assert!(results.contains(&SplitResult::staged(SplitStage::Running)));
    assert!(results.contains(&SplitResult::Done {
        voices: 3,
        engine: Some("pyannote".into()),
        model: Some("precision-3".into()),
        generation: Some(1),
    }));
    // It never starts a run, so it has no refusal reason of a diarizer.
    assert!(reasons.is_empty(), "{reasons:?}");
}

#[test]
fn every_valid_split_result_is_accepted_and_serializes_back() {
    let vectors = vectors();
    for vector in section(&vectors, &["splitResults", "valid"]) {
        let name = text(vector, "name");
        let input = vector["result"].as_object().expect("a result object");
        let result = validate_split_result(input)
            .unwrap_or_else(|e| panic!("{name}: rejected with reason {:?}", e.reason));
        let mut expected = input.clone();
        expected.retain(|_, value| !value.is_null());
        assert_eq!(result.to_value(), Value::Object(expected), "{name}");
    }
}

#[test]
fn every_invalid_split_result_is_rejected_for_its_reason() {
    let vectors = vectors();
    for vector in section(&vectors, &["splitResults", "invalid"]) {
        let name = text(vector, "name");
        let input = vector["result"].as_object().expect("a result object");
        match validate_split_result(input) {
            Ok(result) => panic!("{name}: accepted as {result:?}"),
            Err(invalid) => assert_eq!(invalid.reason, text(vector, "reason"), "{name}"),
        }
    }
}

/// Every event and command this change added has valid and invalid vectors, so Rukoo's tests,
/// which read the same file, check them too.
#[test]
fn the_vectors_cover_diarization() {
    let vectors = vectors();
    let has = |list: &str, test: &dyn Fn(&Value) -> bool| {
        section(&vectors, &[list])
            .iter()
            .any(|v| test(&v["message"]))
    };
    let diarize = |m: &Value| m["command"] == "speakers.diarize";
    let status = |m: &Value| m["command"] == "speakers.status";
    let removed = |m: &Value| m["event"] == "speaker.removed";
    let diarization = |m: &Value| {
        m["data"].get("diarization").is_some() || m["status"].get("diarization").is_some()
    };
    for (list, what, test) in [
        (
            "valid",
            "speakers.diarize",
            &diarize as &dyn Fn(&Value) -> bool,
        ),
        ("invalid", "speakers.diarize", &diarize),
        ("valid", "speakers.status", &status),
        ("invalid", "speakers.status", &status),
        ("valid", "speaker.removed", &removed),
        ("invalid", "speaker.removed", &removed),
        ("valid", "status diarization", &diarization),
        ("invalid", "status diarization", &diarization),
    ] {
        assert!(has(list, test), "no {list} {what} vector");
    }
    let welcome_diarization = |m: &Value| m["type"] == "welcome" && diarization(m);
    assert!(has("valid", &welcome_diarization));
    assert!(has("invalid", &welcome_diarization));
    // The split results cover `generation` and `none` both ways.
    let results = |list: &str| section(&vectors, &["splitResults", list]).to_vec();
    let generation = |v: &Value| v["result"].get("generation").is_some();
    assert!(results("valid").iter().any(generation));
    assert!(results("invalid").iter().any(generation));
    assert!(results("valid")
        .iter()
        .any(|v| v["result"]["state"] == "none"));
}

/// The replies with the id of a `media.open` command hold `media.open` results, as Rukoo checks
/// them; a piece that ends early says `more`.
#[test]
fn the_replies_to_a_media_open_hold_media_open_results() {
    let vectors = vectors();
    let valid = section(&vectors, &["valid"]);
    let opens: Vec<&Value> = valid
        .iter()
        .filter(|v| v["message"]["command"] == "media.open")
        .map(|v| &v["message"]["id"])
        .collect();
    let mut results = Vec::new();
    for vector in valid {
        let message = &vector["message"];
        if message["type"] != "reply" || !opens.contains(&&message["id"]) {
            continue;
        }
        let name = text(vector, "name");
        if let Message::Reply(Reply {
            outcome: Ok(result),
            ..
        }) = validate_incoming(Side::Voice, message).unwrap()
        {
            results.push(
                validate_media_open_result(&result)
                    .unwrap_or_else(|e| panic!("{name}: rejected with reason {:?}", e.reason)),
            );
        }
    }
    let more: Vec<bool> = results
        .iter()
        .filter_map(|r| match r {
            MediaOpenResult::Ready { more, .. } => Some(*more),
            MediaOpenResult::Preparing { .. } => None,
        })
        .collect();
    assert!(more.contains(&true), "no piece with more to come");
    assert!(more.contains(&false), "no whole file");
    assert!(results
        .iter()
        .any(|r| matches!(r, MediaOpenResult::Preparing { .. })));
}

#[test]
fn every_invalid_message_is_rejected_for_its_reason() {
    let vectors = vectors();
    for vector in section(&vectors, &["invalid"]) {
        let name = text(vector, "name");
        match validate_incoming(side(vector), &vector["message"]) {
            Ok(message) => panic!("{name}: accepted as {message:?}"),
            Err(invalid) => assert_eq!(invalid.reason, text(vector, "reason"), "{name}"),
        }
    }
}

#[test]
fn every_valid_discovery_file_is_accepted() {
    let vectors = vectors();
    for vector in section(&vectors, &["discovery", "valid"]) {
        let name = text(vector, "name");
        let file = &vector["file"];
        let discovery = validate_discovery(file).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(serde_json::to_value(&discovery).unwrap(), *file, "{name}");
        let read: Discovery = serde_json::from_value(file.clone()).unwrap();
        assert_eq!(read, discovery, "{name}: deserialized");
    }
}

#[test]
fn every_invalid_discovery_file_is_rejected_for_its_reason() {
    let vectors = vectors();
    for vector in section(&vectors, &["discovery", "invalid"]) {
        let name = text(vector, "name");
        match validate_discovery(&vector["file"]) {
            Ok(file) => panic!("{name}: accepted as {file:?}"),
            Err(invalid) => assert_eq!(invalid.reason, text(vector, "reason"), "{name}"),
        }
    }
}

#[test]
fn every_path_is_computed_with_its_platform_separators() {
    let vectors = vectors();
    for vector in section(&vectors, &["paths"]) {
        let name = text(vector, "name");
        let side = Side::parse(text(vector, "side")).expect("side");
        let platform = Platform::parse(text(vector, "platform")).expect("platform");
        let env: HashMap<String, String> = vector["env"]
            .as_object()
            .expect("env")
            .iter()
            .map(|(k, v)| {
                (
                    k.clone(),
                    v.as_str().expect("env values are text").to_owned(),
                )
            })
            .collect();
        let path = paths::bridge_path(side, platform, &|key| env.get(key).cloned());
        assert_eq!(path.as_deref(), Some(text(vector, "expected")), "{name}");
    }
}

#[test]
fn every_negotiation_agrees() {
    let vectors = vectors();
    for vector in section(&vectors, &["negotiation"]) {
        let name = text(vector, "name");
        let range = |key: &str| {
            let pair = vector[key].as_array().expect("a [min, max] pair");
            let version = |i: usize| u32::try_from(pair[i].as_u64().unwrap()).unwrap();
            (version(0), version(1))
        };
        let expected = vector["expected"]
            .as_u64()
            .map(|v| u32::try_from(v).unwrap());
        assert_eq!(
            negotiate(range("rukoo"), range("voice")),
            expected,
            "{name}"
        );
    }
}

#[test]
fn every_replay_plan_agrees() {
    let vectors = vectors();
    for vector in section(&vectors, &["replay"]) {
        let name = text(vector, "name");
        let hello = &vector["hello"];
        let voice = &vector["voice"];
        let (replay, from) = replay_plan(
            hello["instance"].as_str(),
            hello["after"].as_u64().unwrap(),
            voice["instance"].as_str().unwrap(),
            voice["head"].as_u64().unwrap(),
            voice["oldest"].as_u64().unwrap(),
        );
        let expected = &vector["expected"];
        assert_eq!(
            Some(replay),
            Replay::parse(expected["replay"].as_str().unwrap()),
            "{name}"
        );
        assert_eq!(from, expected["from"].as_u64().unwrap(), "{name}: from");
    }
}

/// The replies with the id of a `sync.settings.get` command hold settings or `null`, as Rukoo
/// checks them, and a refusal says why.
#[test]
fn the_replies_to_a_sync_settings_get_hold_settings() {
    let vectors = vectors();
    let valid = section(&vectors, &["valid"]);
    let gets: Vec<&Value> = valid
        .iter()
        .filter(|v| v["message"]["command"] == "sync.settings.get")
        .map(|v| &v["message"]["id"])
        .collect();
    assert!(
        !gets.is_empty(),
        "no sync.settings.get command in the vectors"
    );
    let mut found = Vec::new();
    for vector in valid {
        let message = &vector["message"];
        if message["type"] != "reply" || !gets.contains(&&message["id"]) {
            continue;
        }
        let name = text(vector, "name");
        match validate_incoming(Side::Voice, message).unwrap() {
            Message::Reply(Reply {
                outcome: Ok(result),
                ..
            }) => found.push(
                validate_sync_settings_result(&result)
                    .unwrap_or_else(|e| panic!("{name}: rejected with reason {:?}", e.reason)),
            ),
            Message::Reply(Reply {
                outcome: Err(error),
                ..
            }) => assert!(error.reason.is_some(), "{name}: no reason"),
            other => panic!("{name}: not a reply: {other:?}"),
        }
    }
    assert!(found.contains(&None));
    let settings = found.into_iter().flatten().next().expect("settings");
    assert_eq!(settings.bucket, "meetings");
    assert!(settings.key.starts_with("RKV1-"));
    // A log of the command never holds the secret or the code.
    let logged = format!("{settings:?}");
    assert!(!logged.contains(&settings.secret) && !logged.contains(&settings.key));
}

#[test]
fn a_sync_settings_result_is_checked_like_the_command() {
    let check = |result: Value| {
        validate_sync_settings_result(result.as_object().unwrap()).map_err(|e| e.reason)
    };
    assert_eq!(check(json!({ "settings": null })), Ok(None));
    assert_eq!(check(json!({})), Err("settings".to_string()));
    assert_eq!(
        check(json!({ "settings": { "bucket": "b" } })),
        Err("service".to_string())
    );
}
