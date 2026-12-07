//! Exercise dictation through the engine with an injected keyboard, microphone, speech service and desktop.

mod support;

use std::sync::atomic::Ordering;
#[cfg(target_os = "macos")]
use std::time::Duration;

use serde_json::json;
#[cfg(target_os = "macos")]
use support::MicPlan;
use support::{lock, tone, wait_for, Harness};
use voice_core::{ErrorKind, ProviderError};
#[cfg(target_os = "macos")]
use voice_engine::permissions::{Permission, PermissionState};
use voice_engine::PillPhase;
use voice_input::{InsertMode, Key};

#[test]
fn a_dictation_is_transcribed_cleaned_and_inserted() {
    let h = Harness::new("dictate");
    h.config(json!({"ready_chime": true}));
    let engine = h.start();
    h.speech.say("Um, hello uh world.");
    h.hold(Key::F13);
    let inserted = h.sink.wait_phase(PillPhase::Inserted);
    assert_eq!(inserted.words, Some(2));
    assert_eq!(h.input.texts(), ["Hello world."]);
    assert_eq!(lock(&h.input.inserted)[0].mode, InsertMode::Paste);
    let phases = h.sink.phases();
    let expected = [PillPhase::Arming, PillPhase::Listening, PillPhase::Transcribing, PillPhase::Inserted];
    let mut at = 0;
    for phase in &phases {
        if at < expected.len() && *phase == expected[at] {
            at += 1;
        }
    }
    assert_eq!(at, expected.len(), "phases in order: {phases:?}");
    assert!(h.sink.levels.load(Ordering::SeqCst) > 0, "the level meter ran");
    assert_eq!(h.chime.0.load(Ordering::SeqCst), 1, "one chime at the first buffer");
    assert!(h.speech.heard()[0] >= 3200, "the whole recording was sent");
    assert!(engine.pill_snapshot().dev, "a development pill says so");
    // The check stays for 700 ms, then the pill hides.
    h.sink.wait_hidden_after(PillPhase::Inserted);
    engine.shutdown();
}

#[test]
fn a_spoken_edit_rewrites_the_selection() {
    let h = Harness::new("rewrite");
    h.config(json!({"rewrite_api_key": "k"}));
    *lock(&h.input.selection) = Some("teh draft".into());
    lock(&h.speech.rewrites).push_back(Ok("The draft.".into()));
    let engine = h.start();
    h.speech.say("fix the spelling");
    h.hold(Key::F14);
    h.sink.wait_phase(PillPhase::Rewrote);
    assert_eq!(h.input.texts(), ["The draft."]);
    let requests = lock(&h.speech.rewrite_requests).clone();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].user, "Instruction: fix the spelling\n\nText:\nteh draft");
    assert!(requests[0].system.starts_with("You edit text according to a spoken instruction."));
    // F14 can be held while Ctrl+C is sent, so the selection was copied at the press.
    assert_eq!(h.input.captures.load(Ordering::SeqCst), 1);
    assert!(h.sink.phases().iter().all(|p| *p != PillPhase::Transcribing));
    engine.shutdown();
}

#[test]
fn auto_rewrite_polishes_and_falls_back_to_the_transcript() {
    let h = Harness::new("auto-rewrite");
    h.config(json!({"auto_rewrite": true, "rewrite_api_key": "k"}));
    lock(&h.speech.rewrites).push_back(Ok("Hello there, Anna.".into()));
    lock(&h.speech.rewrites).push_back(Err(ProviderError::new(
        ErrorKind::Network,
        "Couldn't reach api.mistral.ai. Check your internet connection.",
    )));
    let engine = h.start();
    h.speech.say("hello there anna");
    h.hold(Key::F13);
    wait_for("the polished text", || h.input.texts().len() == 1);
    assert!(h.sink.phases().contains(&PillPhase::Rewriting));
    h.speech.say("second try");
    h.hold(Key::F13);
    wait_for("the raw text", || h.input.texts().len() == 2);
    assert_eq!(h.input.texts(), ["Hello there, Anna.", "second try"]);
    let note = h.sink.wait_note("app.notify.rewriteFailed");
    assert_eq!(note.body, "Rewrite failed. Inserted the raw transcript instead.");
    // The rewrite asked for Ownkey's dictation prompt with the cleaned transcript.
    let requests = lock(&h.speech.rewrite_requests).clone();
    assert!(requests[0].system.starts_with("Turn raw dictation into clear, natural written text."));
    assert_eq!(requests[0].user, "hello there anna");
    engine.shutdown();
}

#[test]
fn a_missing_key_fails_before_anything_is_sent_and_says_where_to_add_it() {
    for (endpoint, body, page) in [
        (
            "https://api.mistral.ai/v1/audio/transcriptions",
            "No Mistral API key set. Add it in Settings > API keys.",
            "keys",
        ),
        // A key on API keys can't reach a proxy, so Settings opens at the dictation form.
        (
            "https://proxy.example.com/v1/audio/transcriptions",
            "No API key set for proxy.example.com. Add it in Settings > Transcription.",
            "transcription",
        ),
    ] {
        let h = Harness::new(&format!("no-key-{page}"));
        let model = "voxtral-mini-latest";
        h.config(
            json!({"audio_provider": "mistral", "audio_endpoint": endpoint, "audio_model": model, "audio_api_key": ""}),
        );
        let engine = h.start();
        assert_eq!(engine.settings_state()["dictation"]["status"], "noKey");
        h.hold(Key::F13);
        assert_eq!(h.sink.wait_note("app.notify.dictationFailed").body, body);
        assert_eq!(h.sink.wait_phase(PillPhase::Error).notice.unwrap().key, "pill.error.noKey");
        assert!(h.speech.heard().is_empty(), "no audio left the computer");
        // The next Settings window opens there, once.
        assert_eq!(engine.settings_start_page().as_deref(), Some(page));
        assert_eq!(engine.settings_start_page(), None);
        engine.shutdown();
    }
}

#[test]
fn an_empty_capture_shows_nothing_heard_and_calls_no_provider() {
    let h = Harness::new("empty");
    h.config(json!({}));
    // Silence: never heard, and well under 0.10 s.
    lock(&h.mic.plans).push_back(tone(5, 0.0));
    let engine = h.start();
    h.keys.down(Key::F13);
    wait_for("the silence", || h.mic.delivered.load(Ordering::SeqCst) >= 800);
    h.keys.up(Key::F13);
    h.sink.wait_phase(PillPhase::NothingHeard);
    assert!(h.speech.heard().is_empty());
    assert!(h.input.texts().is_empty());
    h.sink.wait_hidden_after(PillPhase::NothingHeard);
    engine.shutdown();
}

/// macOS with the Accessibility grant off: a dictation or a rewrite is refused before the
/// microphone opens, the pill says what to switch on, and macOS is asked once in the run. The
/// grant is read again at the next press, so switching it on needs no restart.
#[cfg(target_os = "macos")]
#[test]
fn a_press_without_the_accessibility_grant_records_nothing_and_asks_once() {
    let h = Harness::new("accessibility-refused");
    h.config(json!({}));
    // The fake reports macOS's permission states on every platform.
    h.permissions.supported.store(true, Ordering::SeqCst);
    h.permissions.set(Permission::Accessibility, PermissionState::Denied);
    *lock(&h.input.selection) = Some("selected words".into());
    let engine = h.start();

    // Each press ends at once with the pill's message, and no audio is asked for. The pill hides
    // after its hold, so the next refusal shows the same view again instead of being coalesced.
    let refused = |key: Key| {
        lock(&h.sink.pills).clear();
        h.keys.down(key);
        let pill = h.sink.wait_phase(PillPhase::Error);
        h.keys.up(key);
        h.sink.wait_hidden_after(PillPhase::Error);
        pill
    };

    let first = refused(Key::F13);
    assert_eq!(first.notice.unwrap().key, "pill.error.accessibility");
    assert_eq!(h.mic.opens.load(Ordering::SeqCst), 0, "nothing recorded");
    assert_eq!(h.permissions.requests(), 1, "macOS was asked once");
    assert!(h.input.texts().is_empty());
    assert!(h.speech.heard().is_empty());

    // A second press shows the same message without a second dialog.
    let second = refused(Key::F13);
    assert_eq!(second.notice.unwrap().key, "pill.error.accessibility");
    assert_eq!(h.mic.opens.load(Ordering::SeqCst), 0, "nothing recorded");
    assert_eq!(h.permissions.requests(), 1, "the dialog is asked once per run");

    // A rewrite is refused the same way, before the selection is read.
    let rewrite = refused(Key::F14);
    assert_eq!(rewrite.notice.unwrap().key, "pill.error.accessibility");
    assert_eq!(h.input.captures.load(Ordering::SeqCst), 0, "the selection was never read");
    assert_eq!(h.permissions.requests(), 1);

    // Switching the grant on in System Settings is enough: the next press records and inserts.
    h.permissions.set(Permission::Accessibility, PermissionState::Granted);
    h.speech.say("hello again");
    h.hold(Key::F13);
    wait_for("the insertion", || h.input.texts().len() == 1);
    assert_eq!(h.input.texts(), ["hello again"]);
    assert!(h.mic.opens.load(Ordering::SeqCst) > 0, "the microphone opened");
    assert_eq!(h.permissions.requests(), 1, "no dialog once it is on");
    engine.shutdown();
}

/// The key-up never reaches the poller, so no release stops the recording. The watchdog reads the
/// key up twice in a row and stops it as a release would, once.
#[cfg(target_os = "macos")]
#[test]
fn the_watchdog_stops_a_recording_whose_release_was_lost() {
    let mut h = Harness::new("watchdog");
    h.dictation_timing.watchdog = Duration::from_millis(50);
    h.config(json!({}));
    let engine = h.start();
    h.speech.say("kept");
    h.keys.down(Key::F13);
    wait_for("audio", || h.mic.delivered.load(Ordering::SeqCst) >= 3200);
    h.keys.lose_release(Key::F13);
    wait_for("the insertion", || h.input.texts() == ["kept"]);
    assert_eq!(h.mic.streams.load(Ordering::SeqCst), 0, "the microphone closed");
    // The poller sees the key-up after all: it stops nothing a second time, and the next hold
    // dictates.
    h.keys.find_release(Key::F13);
    h.speech.say("next");
    h.hold(Key::F13);
    wait_for("the next insertion", || h.input.texts() == ["kept", "next"]);
    assert_eq!(h.speech.heard().len(), 2);
    engine.shutdown();
}

/// The microphone goes away halfway through a dictation, or changes its format. Voice opens the
/// default one again into the same recording, so what was said after it is transcribed too.
#[cfg(target_os = "macos")]
#[test]
fn a_microphone_that_stops_mid_dictation_is_opened_again() {
    let h = Harness::new("mic-lost");
    h.config(json!({}));
    {
        let mut plans = lock(&h.mic.plans);
        let MicPlan::Blocks(first) = tone(20, 8000.0) else { unreachable!() };
        plans.push_back(MicPlan::Lost(first));
        plans.push_back(tone(40, 8000.0));
    }
    let engine = h.start();
    h.speech.say("both halves");
    h.keys.down(Key::F13);
    wait_for("the second microphone", || h.mic.opened.load(Ordering::SeqCst) == 2);
    wait_for("its audio", || h.mic.delivered.load(Ordering::SeqCst) >= 60 * 160);
    h.keys.up(Key::F13);
    wait_for("the insertion", || h.input.texts() == ["both halves"]);
    assert!(h.speech.heard()[0] >= 60 * 160, "both microphones fed one recording: {:?}", h.speech.heard());
    assert_eq!(h.mic.streams.load(Ordering::SeqCst), 0);
    engine.shutdown();
}

#[test]
fn a_quick_tap_while_the_microphone_opens_still_stops_the_stream() {
    let h = Harness::new("tap-while-opening");
    h.config(json!({}));
    *lock(&h.mic.open_delay) = std::time::Duration::from_millis(300);
    let engine = h.start();
    h.keys.down(Key::F13);
    wait_for("the microphone to start opening", || h.mic.opens.load(Ordering::SeqCst) == 1);
    h.keys.up(Key::F13);
    wait_for("the microphone to finish opening", || h.mic.opened.load(Ordering::SeqCst) == 1);
    wait_for("the microphone to close after release", || h.mic.streams.load(Ordering::SeqCst) == 0);
    engine.shutdown();
}
