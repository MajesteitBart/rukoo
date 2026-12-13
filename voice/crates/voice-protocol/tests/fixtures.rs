//! Checks every vector in `voice/fixtures/protocol-vectors.json`, which Rukoo's tests read too.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde_json::{json, Value};
use voice_protocol::{
    negotiate, paths, replay_plan, validate_discovery, validate_incoming, validate_media_open_result,
    validate_split_result, validate_sync_settings_result, Discovery, MediaOpenResult, Message, Platform, Replay, Reply,
    Side, PROTOCOL,
};

fn vectors() -> &'static Value {
    static VECTORS: OnceLock<Value> = OnceLock::new();
    VECTORS.get_or_init(|| {
        serde_json::from_str(include_str!("../../../fixtures/protocol-vectors.json"))
            .expect("the shared protocol vectors are JSON")
    })
}

fn cases(path: &str) -> &'static [Value] {
    vectors()
        .pointer(path)
        .and_then(Value::as_array)
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| panic!("missing vectors at {path}"))
}

fn text<'a>(vector: &'a Value, key: &str) -> &'a str {
    vector[key].as_str().unwrap_or_else(|| panic!("vector {vector} has no {key}"))
}

fn side(vector: &Value) -> Side {
    Side::parse(text(vector, "from")).expect("from is voice or rukoo")
}

fn rejected(path: &str, check: impl Fn(&Value) -> voice_protocol::Invalid) {
    for v in cases(path) {
        assert_eq!(check(v).reason, text(v, "reason"), "{}", v["name"]);
    }
}

#[test]
fn every_valid_message_is_accepted_and_serializes_back() {
    use voice_protocol::MarkKind;
    for name in ["user", "device", "future.mark"] {
        let wire = serde_json::json!(name);
        let kind: MarkKind = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(kind.as_str(), name);
        assert_eq!(serde_json::to_value(kind).unwrap(), wire);
    }
    assert!(serde_json::from_value::<MarkKind>(serde_json::json!({"user": null})).is_err());

    assert_eq!(vectors()["protocol"], json!(PROTOCOL));
    for vector in cases("/valid") {
        let name = text(vector, "name");
        let input = &vector["message"];
        let message = validate_incoming(side(vector), input)
            .unwrap_or_else(|e| panic!("{name}: rejected with reason {:?}", e.reason));

        let output = message.to_value();
        assert_eq!(output, expected_output(name, input), "{name}: serialized");
        let again =
            validate_incoming(side(vector), &output).unwrap_or_else(|e| panic!("{name}: own output rejected: {e}"));
        assert_eq!(again, message, "{name}: round trip");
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
            object["data"].as_object_mut().unwrap().remove("diarization");
        }
        "welcome with a null diarization, which counts as left out" => {
            object["status"].as_object_mut().unwrap().remove("diarization");
        }
        _ => {}
    }
    expected
}

/// Reply envelopes carry an id but no command. Join them to their request before
/// running each command's result validator, just as a Rukoo client does.
fn replies(command: &str) -> Vec<(&'static str, Reply)> {
    let valid = cases("/valid");
    let ids: HashSet<_> =
        valid.iter().filter(|v| v["message"]["command"] == command).map(|v| text(&v["message"], "id")).collect();
    assert!(!ids.is_empty(), "no {command} request in the vectors");
    let mut replies = Vec::new();
    for vector in valid {
        let wire = &vector["message"];
        if wire["type"] == "reply" && ids.contains(text(wire, "id")) {
            let name = text(vector, "name");
            let Message::Reply(reply) = validate_incoming(Side::Voice, wire).unwrap() else {
                panic!("{name}: expected a reply");
            };
            replies.push((name, reply));
        }
    }
    assert!(!replies.is_empty(), "no {command} replies in the vectors");
    replies
}

#[test]
fn every_valid_split_result_is_accepted_and_serializes_back() {
    for vector in cases("/splitResults/valid") {
        let name = text(vector, "name");
        let input = vector["result"].as_object().expect("a result object");
        let result =
            validate_split_result(input).unwrap_or_else(|e| panic!("{name}: rejected with reason {:?}", e.reason));
        let mut expected = input.clone();
        expected.retain(|_, value| !value.is_null());
        assert_eq!(result.to_value(), Value::Object(expected), "{name}");
    }
}

#[test]
fn every_invalid_split_result_is_rejected_for_its_reason() {
    rejected("/splitResults/invalid", |v| validate_split_result(v["result"].as_object().unwrap()).unwrap_err());
}

#[test]
fn the_replies_to_a_media_open_hold_media_open_results() {
    let states: HashSet<_> = replies("media.open")
        .into_iter()
        .filter_map(|(name, reply)| {
            let result = reply.outcome.ok()?;
            Some(match validate_media_open_result(&result).unwrap_or_else(|e| panic!("{name}: {e}")) {
                MediaOpenResult::Preparing { .. } => None,
                MediaOpenResult::Ready { more, .. } => Some(more),
            })
        })
        .collect();
    assert_eq!(states, HashSet::from([None, Some(false), Some(true)]));
}

#[test]
fn every_invalid_message_is_rejected_for_its_reason() {
    rejected("/invalid", |v| validate_incoming(side(v), &v["message"]).unwrap_err());
}

#[test]
fn every_valid_discovery_file_is_accepted() {
    for vector in cases("/discovery/valid") {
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
    rejected("/discovery/invalid", |v| validate_discovery(&v["file"]).unwrap_err());
}

#[test]
fn every_path_is_computed_with_its_platform_separators() {
    for vector in cases("/paths") {
        let name = text(vector, "name");
        let side = Side::parse(text(vector, "side")).expect("side");
        let platform = Platform::parse(text(vector, "platform")).expect("platform");
        let env: HashMap<String, String> = serde_json::from_value(vector["env"].clone()).expect("environment");
        let path = paths::bridge_path(side, platform, &|key| env.get(key).cloned());
        assert_eq!(path.as_deref(), Some(text(vector, "expected")), "{name}");
    }
}

#[test]
fn every_negotiation_agrees() {
    for vector in cases("/negotiation") {
        let name = text(vector, "name");
        let range = |key: &str| serde_json::from_value(vector[key].clone()).unwrap();
        let expected = serde_json::from_value::<Option<u32>>(vector["expected"].clone()).unwrap();
        assert_eq!(negotiate(range("rukoo"), range("voice")), expected, "{name}");
    }
}

#[test]
fn every_replay_plan_agrees() {
    for vector in cases("/replay") {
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
        assert_eq!(Some(replay), Replay::parse(expected["replay"].as_str().unwrap()), "{name}");
        assert_eq!(from, expected["from"].as_u64().unwrap(), "{name}: from");
    }
}

#[test]
fn the_replies_to_a_sync_settings_get_hold_settings() {
    let mut found = Vec::new();
    for (name, reply) in replies("sync.settings.get") {
        match reply.outcome {
            Ok(result) => found.push(validate_sync_settings_result(&result).unwrap_or_else(|e| panic!("{name}: {e}"))),
            Err(error) => assert!(error.reason.is_some(), "{name}: no reason"),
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
