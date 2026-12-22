//! The bridge server against a synchronous client playing Rukoo.

mod common;

use std::sync::{Arc, Barrier};
use std::thread;
use std::time::Duration;

use common::{passage, Bridge, Client, DONE_MEETING, NEW_MEETING};
use serde_json::{json, Value};
use voice_bridge::EventLog;
use voice_protocol::{validate_discovery, SplitResult, SplitStage};

const A: &str = "m-20261030-171203-4f2a";
const B: &str = "m-20261030-180000-0b0b";

fn replay_client(bridge: &Bridge, name: &str) -> Client {
    let mut client = Client::connect(bridge.port());
    client.send(json!({"type":"hello","protocol":voice_protocol::PROTOCOL,"token":bridge.token(),
        "client":name,"protectReplay":true,"instance":null,"after":0}));
    assert_eq!(client.read()["type"], "welcome");
    client
}

#[test]
fn standalone_rolling_works_with_no_clients_and_legacy_mail() {
    let bridge = Bridge::start("standalone-replay");
    let handle = bridge.handle.as_ref().unwrap();
    let hold = handle.protect_rolling();
    assert!(hold.ready());
    let (mut legacy, _) = bridge.client(None, 0);
    assert!(hold.ready());
    legacy.command("heartbeat", "status.get", json!({}));
    assert_eq!(legacy.read()["id"], "heartbeat");
    let mut desktop = replay_client(&bridge, "revenueos");
    assert_eq!(desktop.read()["type"], "rolling");
    assert!(!hold.ready());
}

#[test]
fn rolling_requires_each_window_protection_ack_and_leaves_no_history() {
    let bridge = Bridge::start("rolling");
    let mut client = replay_client(&bridge, "rukoo");
    let hold = bridge.handle.as_ref().unwrap().protect_rolling();
    let msg = client.read();
    assert_eq!(msg["type"], "rolling");
    assert_ne!(msg["request"], 0);
    assert!(!hold.ready());
    client.send(msg.clone());
    let mut other = replay_client(&bridge, "revenueos");
    assert_eq!(other.read(), msg);
    other.send(json!({"type":"rolling","request":0}));
    assert!(!hold.ready());
    other.send(msg);
    for _ in 0..100 {
        if hold.ready() {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert!(hold.ready());
    drop(other);
    for _ in 0..100 {
        if !hold.ready() {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert!(!hold.ready());
    drop(hold);
    assert_eq!(client.read(), json!({"type":"rolling","request":0}));
    assert_eq!(bridge.log.head(), 0);
}

fn fill(log: &EventLog, meeting: &str, count: u64) {
    for i in 0..count {
        log.append("passage", Some(meeting), passage(i * 1000)).unwrap();
    }
}

#[test]
fn replay_commands_are_isolated_from_meeting_events_and_commands() {
    let bridge = Bridge::start("replay-only");
    let (mut mail, _) = bridge.client(None, 0);
    mail.command("start", "meeting.start", json!({}));
    assert_eq!(mail.read_reply("start")["result"]["meeting"], NEW_MEETING);
    mail.command("freeze", "replay.freeze", json!({"seconds": 1}));
    assert_eq!(mail.read_reply("freeze")["error"]["code"], "not_available");
    let pin = "a".repeat(64);
    mail.command("text", "replay.text", json!({"pin":pin,"start":0}));
    assert_eq!(mail.read_reply("text")["error"]["code"], "not_available");
    fill(&bridge.log, A, 3);

    let mut client = Client::connect(bridge.port());
    client.send(json!({"type":"hello","protocol":voice_protocol::PROTOCOL,"token":bridge.token(),
        "client":"dudan","commandsOnly":true,"protectReplay":true,"instance":null,"after":0}));
    let welcome = client.read();
    assert_eq!(welcome["commandsOnly"], true);
    assert_eq!(welcome["status"], json!({"recording": null, "dictating": false}));
    assert_eq!(welcome["head"], 0);
    let hold = bridge.handle.as_ref().unwrap().protect_rolling();
    assert!(hold.ready());
    fill(&bridge.log, B, 1);
    for (name, args) in [
        ("status.get", json!({})),
        ("meeting.protected", json!({"meeting": NEW_MEETING})),
        ("sync.settings.get", json!({})),
        ("meeting.stop", json!({"meeting": NEW_MEETING})),
    ] {
        client.command(name, name, args);
        assert_eq!(client.read_reply(name)["error"]["code"], "not_available");
    }
    client.command("bad", "replay.freeze", json!({"seconds":301}));
    assert_eq!(client.read_reply("bad")["error"]["code"], "bad_request");
    client.command("f", "replay.freeze", json!({"seconds":300}));
    assert_eq!(client.read_reply("f")["result"], json!({"pin":pin,"count":1,"offsetsMs":[0]}));
    client.command("r", "replay.frame", json!({"pin":pin,"index":0}));
    assert_eq!(client.read_reply("r")["result"], json!({"jpeg":"/9j/2Q=="}));
    client.command("t", "replay.text", json!({"pin":pin,"start":0}));
    assert_eq!(client.read_reply("t")["result"], json!({"frames":[{"text":"Demo","ocr":"ok"}]}));
    client.command("d", "replay.release", json!({"pin":pin}));
    assert_eq!(client.read_reply("d")["result"], json!({"released":true}));
    assert_eq!(
        *bridge.control.calls.lock().unwrap(),
        [
            json!({"op":"freeze","seconds":300}).to_string(),
            json!({"op":"frame","id":pin,"index":0}).to_string(),
            json!({"op":"text","id":pin,"start":0}).to_string(),
            json!({"op":"release","id":pin}).to_string(),
        ]
    );
    assert_eq!(bridge.log.head(), 4);
    assert_eq!(seqs(&mut mail, 4), [1, 2, 3, 4]);
    mail.command("status", "status.get", json!({}));
    assert_eq!(mail.read_reply("status")["result"]["recording"], NEW_MEETING);
}

fn seqs(client: &mut Client, count: usize) -> Vec<u64> {
    (0..count)
        .map(|_| {
            let event = client.read();
            assert_eq!(event["type"], "event", "{event}");
            event["seq"].as_u64().unwrap()
        })
        .collect()
}

fn read_until_status_reply(client: &mut Client, id: &str) -> Vec<Value> {
    client.command(id, "status.get", json!({}));
    let mut before = Vec::new();
    loop {
        let message = client.read();
        if message["type"] == "reply" && message["id"] == id {
            return before;
        }
        before.push(message);
    }
}

#[test]
fn the_discovery_file_describes_the_server_and_goes_on_shutdown() {
    let mut bridge = Bridge::start("server-discovery");
    let text = std::fs::read_to_string(&bridge.discovery_path).unwrap();
    let file = validate_discovery(&serde_json::from_str(&text).unwrap()).unwrap();
    assert_eq!(file.port, bridge.handle.as_ref().unwrap().port());
    assert_eq!(file.instance, bridge.log.instance());
    assert_eq!(file.pid, std::process::id());
    assert_eq!((file.protocol, file.min_protocol), (voice_protocol::PROTOCOL, voice_protocol::MIN_PROTOCOL));
    assert_eq!(bridge.handle.as_ref().unwrap().discovery_path(), bridge.discovery_path);

    bridge.shutdown();
    assert!(!bridge.discovery_path.exists());
    assert!(Client::try_connect(bridge.port(), "/bridge", &[]).is_err());
}

#[test]
fn a_known_cursor_gets_the_events_after_it() {
    let bridge = Bridge::start("server-partial");
    fill(&bridge.log, A, 5);
    let instance = bridge.log.instance().to_owned();
    let (mut client, welcome) = bridge.client(Some(&instance), 2);
    assert_eq!(welcome["replay"], "partial");
    assert_eq!(seqs(&mut client, 3), [3, 4, 5]);
    assert!(read_until_status_reply(&mut client, "c-1").is_empty());
}

#[test]
fn a_cursor_below_removed_events_gets_a_gap() {
    let bridge = Bridge::start("server-gap");
    fill(&bridge.log, A, 3); // 1..3
    bridge.log.append("passage", Some(B), passage(0)).unwrap(); // 4
    bridge.log.remove_meeting(A).unwrap(); // 5; 1..3 go
    let instance = bridge.log.instance().to_owned();
    let (mut client, welcome) = bridge.client(Some(&instance), 1);
    assert_eq!(welcome["replay"], "gap");
    assert_eq!(welcome["oldest"], 4);
    assert_eq!(welcome["head"], 5);
    let events: Vec<Value> = (0..2).map(|_| client.read()).collect();
    assert_eq!(events[0]["seq"], 4);
    assert_eq!(events[1]["seq"], 5);
    assert_eq!(events[1]["event"], "meeting.removed");
    assert_eq!(events[1]["meeting"], A);

    // Just below the oldest stored event is still a partial replay.
    let (mut client, welcome) = bridge.client(Some(&instance), 3);
    assert_eq!(welcome["replay"], "partial");
    assert_eq!(seqs(&mut client, 2), [4, 5]);
}

/// Appends run on another thread while the client replays, so events land before, during and
/// after the replay. Every number must arrive once, in order.
fn replay_while_appending(bridge: &Bridge, stored: u64, appended: u64) {
    fill(&bridge.log, A, stored);
    let start = Arc::new(Barrier::new(2));
    let writer = {
        let log = bridge.log.clone();
        let start = start.clone();
        thread::spawn(move || {
            start.wait();
            for i in 0..appended {
                log.append("passage", Some(B), passage(i * 1000)).unwrap();
                if i % 50 == 0 {
                    thread::sleep(Duration::from_millis(1));
                }
            }
        })
    };
    let mut client = Client::connect(bridge.port());
    start.wait();
    client.hello(bridge.token(), None, 0);
    let welcome = client.read();
    assert_eq!(welcome["replay"], "full");
    let total = stored + appended;
    let received = client.read_events_until(total);
    writer.join().unwrap();
    assert_eq!(received, (1..=total).collect::<Vec<_>>());
    assert!(
        welcome["head"].as_u64().unwrap() < total,
        "the writer finished before the hello, so nothing ran concurrently: {welcome}"
    );
    assert!(read_until_status_reply(&mut client, "c-end").is_empty());
}

#[test]
fn events_appended_during_the_replay_arrive_once_in_order() {
    let bridge = Bridge::start("server-concurrent");
    replay_while_appending(&bridge, 2_000, 1_500);
}

#[test]
fn a_wrong_token_is_refused_with_4001() {
    let bridge = Bridge::start("server-token");
    let mut client = Client::connect(bridge.port());
    client.hello("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", None, 0);
    assert_eq!(client.read_refusal(), ("bad_token".into(), Some(4001)));

    // A token of the wrong shape is a wrong token too.
    let mut client = Client::connect(bridge.port());
    client.hello("abc", None, 0);
    assert_eq!(client.read_refusal(), ("bad_token".into(), Some(4001)));
}

#[test]
fn an_unsupported_protocol_is_refused_with_4002() {
    let bridge = Bridge::start("server-protocol");
    let mut client = Client::connect(bridge.port());
    client.send(json!({ "type": "hello", "protocol": 1, "token": bridge.token(), "client": "rukoo", "instance": null, "after": 0 }));
    assert_eq!(client.read_refusal(), ("unsupported_protocol".into(), Some(4002)));
}

#[test]
fn every_origin_is_refused_with_403() {
    let bridge = Bridge::start("server-origin");
    // Browsers send `null` from sandboxed frames, data: frames and files, and Chrome sends
    // `file://` for a local file. Rukoo sends no Origin at all.
    for origin in
        ["https://evil.example", "http://localhost:3000", "null", "file://", "chrome-extension://abcdefghijklmnop", ""]
    {
        match Client::try_connect(bridge.port(), "/bridge", &[("origin", origin)]) {
            Err(tungstenite::Error::Http(response)) => assert_eq!(response.status(), 403),
            Err(e) => panic!("{origin}: expected HTTP 403, got {e}"),
            Ok(_) => panic!("{origin}: the upgrade succeeded"),
        }
    }
    match Client::try_connect(bridge.port(), "/v1", &[]) {
        Err(tungstenite::Error::Http(response)) => assert_eq!(response.status(), 404),
        Err(e) => panic!("expected HTTP 404, got {e}"),
        Ok(_) => panic!("the upgrade on another path succeeded"),
    }
    // Rukoo's main process sends no Origin; that and the default client both connect.
    bridge.client(None, 0);
}

#[test]
fn commands_reach_the_meeting_control() {
    let bridge = Bridge::start("server-commands");
    let (mut client, _) = bridge.client(None, 0);

    client.command(
        "c-1",
        "meeting.start",
        json!({ "title": "Weekly with Anna", "tracks": ["mic"], "context": { "calendarEvent": "abc" } }),
    );
    let reply = client.read_reply("c-1");
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["result"], json!({ "meeting": NEW_MEETING }));
    let started = bridge.control.started.lock().unwrap()[0].clone();
    assert_eq!(started.title.as_deref(), Some("Weekly with Anna"));
    assert_eq!(started.tracks, Some(vec![voice_protocol::Track::Mic]));
    assert_eq!(started.context.unwrap()["calendarEvent"], "abc");
    client.command("c-2", "meeting.start", json!({}));
    let refused = client.read_reply("c-2");
    assert_eq!(refused["error"]["code"], "busy");
    assert_eq!(refused["error"]["meeting"], NEW_MEETING);
}

#[test]
fn speakers_status_uses_the_meeting_control() {
    let bridge = Bridge::start("speakers-status");
    let (mut client, _) = bridge.client(None, 0);
    client.command("start", "meeting.start", json!({}));
    let meeting = client.read_reply("start")["result"]["meeting"].clone();
    let running = SplitResult::staged(SplitStage::Running);
    *bridge.control.speakers_status.lock().unwrap() = Some(running.clone());
    client.command("status", "speakers.status", json!({ "meeting": meeting, "track": "call" }));
    assert_eq!(client.read_reply("status")["result"], running.to_value());
    client.command("invalid", "speakers.status", json!({ "meeting": meeting, "track": "room" }));
    assert_eq!(client.read_reply("invalid")["error"]["code"], "bad_request");
}

#[test]
fn events_keep_flowing_while_a_command_runs() {
    let bridge = Bridge::start("server-command-events");
    let (open, gate) = std::sync::mpsc::channel();
    *bridge.control.gate.lock().unwrap() = Some(gate);
    let (mut client, _) = bridge.client(None, 0);
    // The command blocks until the event has arrived; if events waited behind commands, this
    // read would time out.
    client.command("c-1", "meeting.mark", json!({ "meeting": DONE_MEETING, "label": "wait" }));
    bridge.log.append("passage", Some(A), passage(0)).unwrap();
    let first = client.read();
    assert_eq!(first["type"], "event", "{first}");
    client.command("c-2", "status.get", json!({}));
    open.send(()).unwrap();
    client.read_reply("c-1");
    client.read_reply("c-2");
}
