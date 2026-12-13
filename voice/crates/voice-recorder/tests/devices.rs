//! macOS device simulations cover a delayed tap and system audio that continuously returns zeros.

#![cfg(target_os = "macos")]

mod common;

use std::time::{Duration, Instant};

use common::*;
use serde_json::json;

/// Times the recorder reports may trail the moment a test acted by a tick or two, more on CI.
const SLACK_MS: u64 = 300;

fn track_status(client: &mut voice_recorder::control::Client, token: &str, track: &str) -> serde_json::Value {
    let status = command(client, token, json!({ "cmd": "status" }));
    status["tracks"][track].clone()
}

#[test]
fn a_slow_open_holds_up_only_its_own_track() {
    if host::skip_on_slow_host("a_slow_open_holds_up_only_its_own_track") {
        return;
    }
    let m = TempMeeting::new("slow-tap");
    // The call's open blocks for 7 s, as macOS holds the first process tap until the user
    // answers the System Audio Recording prompt. Voice gives a recorder 20 s to answer.
    let begun = Instant::now();
    let mut child = m.record(&["mic=synthetic:tone:440", "call=synthetic:tap,sound-at=0,open-ms=7000"], &[]);
    let (mut client, token) = m.connect(1);
    assert!(begun.elapsed() < Duration::from_secs(3), "the recorder answered after {:?}", begun.elapsed());
    let call = track_status(&mut client, &token, "call");
    assert_eq!(call["opening"], true, "{call}");
    assert_eq!(call["ok"], true, "a short open is no problem yet: {call}");
    assert_eq!(track_status(&mut client, &token, "mic")["ok"], true);

    m.wait_for_heartbeat(6_000);
    let call = track_status(&mut client, &token, "call");
    assert_eq!(call["ok"], false, "{call}");
    assert_eq!(call["error"], "The device is taking long to open.");

    m.wait_for_heartbeat(9_500);
    let call = track_status(&mut client, &token, "call");
    assert_eq!(call["ok"], true, "{call}");
    assert!(call.get("opening").is_none(), "{call}");
    command(&mut client, &token, json!({ "cmd": "stop" }));
    assert!(wait_exit(&mut child).success());

    let lines = m.lines();
    // The microphone recorded from the start, while the call waited.
    let mic = segments(&m, &lines, "mic");
    assert!(mic[0].t <= 1_000, "mic starts at {}", mic[0].t);
    for seg in &mic {
        if seg.pcm.len() > 2_000 {
            assert_tone(&seg.pcm, 440.0, &format!("mic segment {}", seg.seq));
        }
    }
    // The call is lost from the start of its open until it opened, so the gap is marked.
    let lost = of_kind(&lines, "device_lost");
    assert_eq!(lost.len(), 1, "{lost:?}");
    assert_eq!(lost[0]["track"], "call");
    assert!(t(lost[0]) <= SLACK_MS, "lost at {}", t(lost[0]));
    let back = of_kind(&lines, "device");
    assert_eq!(back.len(), 1, "{back:?}");
    assert_eq!(back[0]["reason"], "reconnected");
    let back = t(back[0]);
    assert!((7_000..=7_000 + 1_000).contains(&back), "back at {back}");
    let call = segments(&m, &lines, "call");
    assert!(call[0].t >= back, "the call starts at {}", call[0].t);
    assert_eq!(of_kind(&lines, "track").len(), 2);
    assert!(of_kind(&lines, "suspend").is_empty());
}

#[test]
fn a_call_of_exact_zeros_is_reported_while_another_app_plays() {
    if host::skip_on_slow_host("a_call_of_exact_zeros_is_reported_while_another_app_plays") {
        return;
    }
    // Zeros from the start, as a denied tap gives them.
    let denied = TempMeeting::new("zeros-denied");
    // Zeros, then sound: the call was quiet at first.
    let late = TempMeeting::new("zeros-then-sound");
    // Sound, then zeros: the grant works and the call went quiet.
    let quiet = TempMeeting::new("sound-then-zeros");
    let extra = ["--silence-ms", "1500"];
    let mut a = denied.record(&["call=synthetic:tap,zeros,playing"], &extra);
    let mut b = late.record(&["call=synthetic:tap,sound-at=3000,zeros,playing"], &extra);
    let mut c = quiet.record(&["call=synthetic:tap,sound-at=0,sound-until=500,playing"], &extra);
    let (mut ca, ta) = denied.connect(1);
    let (mut cb, tb) = late.connect(1);
    let (mut cc, tc) = quiet.connect(1);

    denied.wait_for_heartbeat(2_500);
    let status = track_status(&mut ca, &ta, "call");
    assert_eq!(status["silent"], true, "{status}");
    assert_eq!(status["ok"], true, "the recording goes on: {status}");
    late.wait_for_heartbeat(4_500);
    quiet.wait_for_heartbeat(4_500);
    let status = track_status(&mut cb, &tb, "call");
    assert!(status.get("silent").is_none(), "{status}");
    assert_eq!(status["heard"], true, "{status}");
    let status = track_status(&mut cc, &tc, "call");
    assert!(status.get("silent").is_none(), "{status}");
    assert_eq!(status["heard"], true, "{status}");
    for (client, token, child) in [(&mut ca, &ta, &mut a), (&mut cb, &tb, &mut b), (&mut cc, &tc, &mut c)] {
        command(client, token, json!({ "cmd": "stop" }));
        assert!(wait_exit(child).success());
    }

    let lines = denied.lines();
    let silent = of_kind(&lines, "silent");
    assert_eq!(silent.len(), 1, "{silent:?}");
    assert_eq!(silent[0]["track"], "call");
    assert!(silent[0]["since"].as_u64().unwrap() <= SLACK_MS, "{}", silent[0]);
    assert!((1_500..=1_500 + 2 * SLACK_MS).contains(&t(silent[0])), "{}", silent[0]);
    assert!(of_kind(&lines, "sound").is_empty());
    // The zeros are recorded all the same.
    let call = segments(&denied, &lines, "call");
    assert!(call.iter().map(|s| s.pcm.len()).sum::<usize>() > 16_000 * 2);
    assert!(call.iter().all(|s| s.pcm.iter().all(|&v| v == 0)));

    let lines = late.lines();
    assert_eq!(of_kind(&lines, "silent").len(), 1);
    let sound = of_kind(&lines, "sound");
    assert_eq!(sound.len(), 1, "{sound:?}");
    assert!((3_000..=3_000 + SLACK_MS).contains(&t(sound[0])), "{}", sound[0]);

    let lines = quiet.lines();
    assert!(of_kind(&lines, "silent").is_empty());
    assert!(of_kind(&lines, "sound").is_empty());
}
