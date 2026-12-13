//! Settings through the engine API (voice/ui/API.md), on fakes and temp folders.

mod support;

use std::sync::atomic::Ordering;

use serde_json::{json, Value};
use support::{lock, sync_state, wait_for, Harness, BUCKET, BUCKET_SECRET};
use voice_core::config::{Consent, ConsentMode};

const SECRET: &str = "sk-test-0123456789";

fn code(result: Result<impl std::fmt::Debug, voice_engine::ApiError>) -> String {
    result.unwrap_err().code
}

#[test]
fn a_setting_is_saved_applied_and_sent() {
    let h = Harness::new("set");
    h.config(json!({}));
    let engine = h.start();
    let before = h.sink.last_settings()["seq"].as_u64().unwrap();
    engine.settings_set("dictation.pasteMode", json!(false)).unwrap();
    engine.settings_set("dictionary.vocabulary", json!(["Rukoo", " rukoo ", "Hermes"])).unwrap();
    engine.settings_set("fillers.languages", json!([])).unwrap();
    engine.settings_set("ui.theme", json!("light")).unwrap();
    engine.settings_set("ui.language", json!("nl")).unwrap();
    let state = h.sink.last_settings();
    assert!(state["seq"].as_u64().unwrap() > before);
    assert_eq!(state["config"]["dictation"]["pasteMode"], false);
    assert_eq!(state["config"]["dictionary"]["vocabulary"], json!(["Rukoo", "Hermes"]));
    assert_eq!(state["config"]["fillers"]["languages"], json!([]));
    assert_eq!((state["theme"].as_str(), state["locale"].as_str()), (Some("light"), Some("nl")));
    let ui = engine.ui();
    assert_eq!((ui.theme, ui.locale), (voice_engine::Theme::Light, voice_engine::Locale::Nl));
    assert!(h.sink.ui_changes.load(Ordering::SeqCst) >= 1);
    // The pill follows at once.
    wait_for("a light pill", || engine.pill_snapshot().theme == voice_engine::Theme::Light);
    let saved = h.saved_config();
    assert!(!saved.paste_mode);
    assert_eq!(saved.vocabulary, ["Rukoo", "Hermes"]);
    assert!(saved.filler_languages.is_empty());
    engine.shutdown();
}

fn save(engine: &voice_engine::Engine, save: Value) -> Result<(), voice_engine::ApiError> {
    engine.settings_save_provider(save)
}

#[test]
fn meeting_consent_names_the_provider_and_host() {
    let h = Harness::new("consent");
    h.config(json!({}));
    let engine = h.start();
    let mistral = |consent: bool, endpoint: &str| json!({"target": "meetings", "provider": "mistral", "endpoint": endpoint, "model": "voxtral-mini-latest", "apiKey": SECRET, "consent": consent});
    save(&engine, mistral(false, "https://api.mistral.ai/v1/audio/transcriptions")).unwrap();
    assert_eq!(engine.settings_state()["config"]["meetings"]["consent"], Value::Null);
    save(&engine, mistral(true, "https://api.mistral.ai/v1/audio/transcriptions")).unwrap();
    // The batch model sends recorded windows; that agreement doesn't cover a stream.
    assert_eq!(
        engine.settings_state()["config"]["meetings"]["consent"],
        json!({"provider": "mistral", "host": "api.mistral.ai", "mode": "windows"})
    );
    assert_eq!(
        h.saved_config().meetings_transcription_consent,
        Some(Consent { provider: "mistral".into(), host: "api.mistral.ai".into(), mode: ConsentMode::Windows })
    );
    // Another host needs consent again; the form carries it only when the box is ticked.
    save(&engine, mistral(false, "https://eu.example.com/v1/audio/transcriptions")).unwrap();
    assert_eq!(h.saved_config().meetings_transcription_consent, None);
    // A server on this computer needs none, even with the box ticked.
    save(&engine, json!({"target": "meetings", "provider": "custom", "endpoint": "http://localhost:1234/v1/audio/transcriptions", "model": "whisper", "apiKey": "", "consent": true})).unwrap();
    assert_eq!(h.saved_config().meetings_transcription_consent, None);
    engine.shutdown();
}

const MISTRAL_AUDIO: &str = "https://api.mistral.ai/v1/audio/transcriptions";

fn form(target: &str, provider: &str, endpoint: &str, model: &str, api_key: Value) -> Value {
    json!({"target": target, "provider": provider, "endpoint": endpoint, "model": model, "apiKey": api_key})
}

/// The keys dictation, rewriting and meetings send.
fn sent(h: &Harness) -> [String; 3] {
    let cfg = h.saved_config();
    [cfg.dictation_audio().api_key, cfg.rewrite().api_key, cfg.meeting_audio().api_key]
}

#[test]
fn one_key_per_provider_serves_every_feature() {
    let h = Harness::new("api-keys");
    h.config(json!({}));
    let engine = h.start();
    let state = engine.settings_state();
    assert_eq!(state["providers"]["keys"], json!(["openai", "anthropic", "google", "mistral", "ollama", "openrouter"]));
    assert_eq!(state["providers"]["keyHosts"]["ollama"], json!(["ollama.com"]), "never the local server");
    assert_eq!(state["providers"]["audio"][2]["defaultModel"], "voxtral-mini-latest");
    assert_eq!(state["providers"]["rewrite"][3]["defaultModel"], "mistral-small-latest");
    assert_eq!(state["config"]["apiKeys"]["mistral"], json!({"saved": false}));
    // Refused: a provider without a key here, no key, a key too long or with a line break.
    for (provider, key) in [
        ("custom", SECRET.to_string()),
        ("orukeet", SECRET.into()),
        ("nonsense", SECRET.into()),
        ("mistral", "  ".into()),
        ("mistral", "k".repeat(1025)),
        ("mistral", "sk-a\nsk-b".into()),
    ] {
        assert_eq!(code(engine.settings_save_key(provider, key)), "invalid_value", "{provider}");
    }
    engine.settings_save_key("Mistral", format!(" {SECRET} ")).unwrap();
    let state = h.sink.last_settings();
    assert_eq!(state["config"]["apiKeys"]["mistral"], json!({"saved": true}));
    assert_eq!(state["config"]["rewriting"]["keySaved"], true, "rewriting is on Mistral");
    assert!(!state.to_string().contains(SECRET), "the key never reaches the page");

    // Dictation and meetings that pick Mistral send its key without being given one; meeting consent still
    // comes from the form alone (decision 10).
    save(&engine, form("transcription", "mistral", MISTRAL_AUDIO, "voxtral-mini-latest", Value::Null)).unwrap();
    let mut meetings = form("meetings", "mistral", MISTRAL_AUDIO, "voxtral-mini-latest", Value::Null);
    meetings["consent"] = json!(true);
    save(&engine, meetings).unwrap();
    assert_eq!(sent(&h), [SECRET; 3]);
    assert!(h.saved_config().meetings_transcription_consent.is_some());
    assert_eq!(engine.settings_state()["dictation"]["status"], "ready");

    // A key typed in a form for Mistral's host is Mistral's one key; removing dictation's key only drops a key
    // of its own, and removing Mistral's removes it everywhere.
    save(&engine, form("transcription", "mistral", MISTRAL_AUDIO, "voxtral-mini-latest", json!("sk-typed"))).unwrap();
    assert_eq!(sent(&h), ["sk-typed"; 3]);
    engine.settings_remove_key("transcription").unwrap();
    assert_eq!(sent(&h), ["sk-typed"; 3]);
    engine.settings_remove_key("mistral").unwrap();
    assert!(h.saved_config().api_keys.is_empty());
    assert_eq!(sent(&h), [""; 3]);
    assert_eq!(engine.settings_state()["dictation"]["status"], "noKey");
    engine.shutdown();
}

#[test]
fn a_feature_s_own_key_from_before_stays_until_it_is_switched() {
    let h = Harness::new("api-keys-own");
    // A config from before api_keys, which the harness would otherwise write from today's defaults.
    h.config(json!({
        "api_keys": null, "audio_provider": "mistral", "audio_api_key": "sk-dictation", "audio_endpoint": MISTRAL_AUDIO,
        "audio_model": "voxtral-mini-latest", "meetings_audio_provider": "mistral", "meetings_audio_api_key": "sk-meetings",
        "meetings_audio_endpoint": MISTRAL_AUDIO, "meetings_audio_model": "voxtral-mini-latest"
    }));
    let engine = h.start();
    let state = engine.settings_state();
    let config = &state["config"];
    assert_eq!(config["apiKeys"]["mistral"]["saved"], true);
    assert_eq!([&config["transcription"]["ownKey"], &config["meetings"]["ownKey"]], [false, true]);
    assert_eq!(sent(&h), ["sk-dictation", "sk-dictation", "sk-meetings"], "rewriting had no key, now dictation's");
    // Saving its form at the same server, a new key in API keys and removing that key leave it alone.
    save(&engine, form("meetings", "mistral", MISTRAL_AUDIO, "voxtral-small-latest", Value::Null)).unwrap();
    engine.settings_save_key("mistral", "sk-new".into()).unwrap();
    assert_eq!(sent(&h), ["sk-new", "sk-new", "sk-meetings"]);
    engine.settings_remove_key("mistral").unwrap();
    assert_eq!(sent(&h), ["", "", "sk-meetings"]);
    assert_eq!(engine.settings_state()["config"]["meetings"]["keySaved"], true);
    // "Use the key above": meetings drop their own key for Mistral's.
    engine.settings_save_key("mistral", SECRET.into()).unwrap();
    engine.settings_remove_key("meetings").unwrap();
    assert_eq!(sent(&h), [SECRET; 3]);
    assert_eq!(engine.settings_state()["config"]["meetings"]["ownKey"], false);
    engine.shutdown();
}

#[test]
fn a_provider_s_key_never_reaches_another_server() {
    let h = Harness::new("api-keys-hosts");
    h.config(json!({}));
    let engine = h.start();
    engine.settings_save_key("mistral", SECRET.into()).unwrap();
    engine.settings_save_key("ollama", "sk-ollama-cloud".into()).unwrap();
    // Rewriting on Ollama at this computer: no key from API keys.
    save(&engine, form("rewriting", "ollama", "http://localhost:11434/api/chat", "llama3.2:3b", Value::Null)).unwrap();
    assert_eq!(h.saved_config().rewrite().api_key, "");
    // Mistral through a proxy: Mistral's key stays home, and a typed key belongs to the proxy.
    let proxy = "https://proxy.example.com/v1/audio/transcriptions";
    let other = "https://other.example.com/v1/audio/transcriptions";
    save(&engine, form("transcription", "mistral", proxy, "voxtral-mini-latest", Value::Null)).unwrap();
    assert_eq!(h.saved_config().dictation_audio().api_key, "");
    save(&engine, form("transcription", "mistral", proxy, "voxtral-mini-latest", json!("proxy-key"))).unwrap();
    let cfg = h.saved_config();
    assert_eq!((cfg.dictation_audio().api_key.as_str(), cfg.shared_key("mistral")), ("proxy-key", SECRET));
    // A model list uses the key of the saved server, else a provider's key only at its own host: the proxy's key
    // never goes to another server of the same provider.
    lock(&h.speech.model_list_keys).clear();
    for (target, provider, endpoint) in [
        ("transcription", "mistral", proxy),
        ("transcription", "mistral", other),
        ("rewriting", "ollama", "https://ollama.com/api/chat"),
        ("meetings", "mistral", MISTRAL_AUDIO),
        ("meetings", "mistral", "http://api.mistral.ai/v1/audio/transcriptions"),
    ] {
        let request = json!({"target": target, "provider": provider, "endpoint": endpoint, "apiKey": null});
        engine.settings_list_models(request).unwrap();
    }
    assert_eq!(*lock(&h.speech.model_list_keys), ["proxy-key", "", "sk-ollama-cloud", SECRET, ""]);
    // Back at Mistral's host the form brings Mistral's key, and leaving for another server takes none along.
    save(&engine, form("transcription", "mistral", MISTRAL_AUDIO, "voxtral-mini-latest", Value::Null)).unwrap();
    assert_eq!(h.saved_config().dictation_audio().api_key, SECRET);
    // Adding user info leaves Mistral's shared-key eligibility, so neither Refresh nor Save reuses the shared key.
    let userinfo = "https://user@api.mistral.ai/v1/audio/transcriptions";
    lock(&h.speech.model_list_keys).clear();
    engine
        .settings_list_models(
            json!({"target": "transcription", "provider": "mistral", "endpoint": userinfo, "apiKey": null}),
        )
        .unwrap();
    assert_eq!(*lock(&h.speech.model_list_keys), [""]);
    save(&engine, form("transcription", "mistral", userinfo, "voxtral-mini-latest", Value::Null)).unwrap();
    assert_eq!(h.saved_config().dictation_audio().api_key, "");
    save(&engine, form("transcription", "mistral", userinfo, "voxtral-mini-latest", json!("userinfo-key"))).unwrap();
    assert_eq!(h.saved_config().dictation_audio().api_key, "userinfo-key");
    // Moving back to the clean official host drops the userinfo form key and picks up Mistral's shared key.
    save(&engine, form("transcription", "mistral", MISTRAL_AUDIO, "voxtral-mini-latest", Value::Null)).unwrap();
    assert_eq!(h.saved_config().dictation_audio().api_key, SECRET);
    save(&engine, form("transcription", "mistral", other, "voxtral-mini-latest", Value::Null)).unwrap();
    assert_eq!(h.saved_config().dictation_audio().api_key, "");
    engine.shutdown();
}

#[test]
fn mistral_labels_are_not_ready_without_a_meeting_key() {
    let h = Harness::new("realtime-no-key");
    h.config(json!({}));
    let engine = h.start();
    let stream_builds = || voice_core::providers::streaming_speech(&h.saved_config().meeting_audio()).is_ok();
    let mut meetings = form("meetings", "mistral", MISTRAL_AUDIO, "voxtral-mini-transcribe-realtime-3", json!(SECRET));
    meetings["consent"] = json!(true);
    save(&engine, meetings).unwrap();
    let state = engine.settings_state();
    assert_eq!((&state["speakers"]["engine"], &state["speakers"]["ready"]), (&json!("mistral"), &json!(true)));
    assert!(stream_builds());
    // Removing Mistral's shared key preserves consent, blocks realtime stream construction, and reports key before consent.
    engine.settings_remove_key("mistral").unwrap();
    let cfg = h.saved_config();
    assert_eq!(cfg.meetings_audio_api_key, "");
    assert!(cfg.meetings_transcription_consent.is_some());
    assert!(!stream_builds());
    let state = h.sink.last_settings();
    assert_eq!(state["config"]["meetings"]["keySaved"], false);
    assert_eq!(
        (&state["speakers"]["engine"], &state["speakers"]["ready"], &state["speakers"]["reason"]),
        (&json!("mistral"), &json!(false), &json!("key"))
    );
    engine.shutdown();
}

#[test]
fn only_a_first_setup_is_offered_the_key_s_provider_for_dictation() {
    let h = Harness::new("first-setup");
    // As the first start leaves it: Orukeet for dictation, no key anywhere.
    h.config(json!({}));
    let engine = h.start();
    let first_setup = || engine.settings_state()["dictation"]["firstSetup"].clone();
    assert_eq!(first_setup(), true);
    engine.settings_save_key("mistral", SECRET.into()).unwrap();
    assert_eq!(first_setup(), false, "a key is saved");
    engine.settings_remove_key("mistral").unwrap();
    assert_eq!(first_setup(), true);
    // Saving the Transcription form is a choice, Orukeet included.
    save(&engine, form("transcription", "orukeet", "", "orukeet-onnx-int8", Value::Null)).unwrap();
    assert!(h.saved_config().audio_provider_chosen);
    assert_eq!(first_setup(), false);
    engine.shutdown();
}

fn sync_config(engine: &voice_engine::Engine) -> Value {
    engine.settings_state()["config"]["storage"]["sync"].clone()
}

fn saved_sync(h: &Harness) -> Value {
    h.saved_config().extra.get("storage_sync").cloned().unwrap_or(Value::Null)
}

#[test]
fn bucket_sync_turns_on_only_for_a_bucket_that_passed_its_test() {
    let h = Harness::new("sync-settings");
    h.config(json!({}));
    let fake = support::fake_s3();
    let engine = h.start();
    assert_eq!(sync_config(&engine)["enabled"], false, "off by default");
    assert_eq!(sync_state(&engine)["state"], "off");
    assert_eq!(code(engine.settings_set("storage.sync.enabled", json!(true))), "needs_test");
    for (key, value) in [
        ("storage.sync.service", "other"),
        ("storage.sync.endpoint", fake.endpoint().as_str()),
        ("storage.sync.region", "us-east-1"),
        ("storage.sync.bucket", BUCKET),
        ("storage.sync.accessKeyId", support::ACCESS_KEY),
    ] {
        engine.settings_set(key, json!(value)).unwrap();
    }
    assert_eq!(code(engine.settings_sync_test()), "no_secret");
    assert_eq!(code(engine.settings_set("storage.sync.secret", json!(BUCKET_SECRET))), "invalid_value");
    assert_eq!(code(engine.settings_sync_save_secret(String::new())), "invalid_value");
    assert_eq!(code(engine.settings_sync_save_secret("x".repeat(1025))), "invalid_value");

    engine.settings_sync_save_secret(BUCKET_SECRET.into()).unwrap();
    assert_eq!(sync_config(&engine)["secretSaved"], true);
    assert_eq!(sync_config(&engine)["secret"], "");
    let config_json = std::fs::read_to_string(h.data().join("config.json")).unwrap();
    assert!(!config_json.contains(BUCKET_SECRET), "no secret in config.json");
    assert!(h.data().join("sync").join("bucket-secret.bin").is_file());
    assert!(!engine.settings_state().to_string().contains(BUCKET_SECRET));

    // Test connection against the fake bucket marks exactly these fields as tested.
    assert_eq!(engine.settings_sync_test().unwrap(), json!({"otherKeys": 0}));
    let saved = saved_sync(&h);
    assert_eq!(saved["tested"].as_str().map(str::len), Some(64), "{saved}");
    assert_eq!(saved["urlStyle"], "path");
    assert_eq!(sync_config(&engine)["tested"], true);
    engine.settings_set("storage.sync.enabled", json!(true)).unwrap();
    assert_eq!(saved_sync(&h)["enabled"], true);

    // Another bucket hasn't passed a test: uploads pause until it does. The switch stays on, so
    // retention keeps holding what hasn't reached the bucket.
    engine.settings_set("storage.sync.bucket", json!("elsewhere")).unwrap();
    assert_eq!(sync_config(&engine)["enabled"], true);
    assert_eq!(sync_config(&engine)["tested"], false);
    assert_eq!(sync_state(&engine)["state"], "paused");
    // Off, it turns on again only after a test.
    engine.settings_set("storage.sync.enabled", json!(false)).unwrap();
    assert_eq!(sync_state(&engine)["state"], "off");
    assert_eq!(code(engine.settings_set("storage.sync.enabled", json!(true))), "needs_test");
    engine.settings_set("storage.sync.bucket", json!(BUCKET)).unwrap();
    engine.settings_set("storage.sync.enabled", json!(true)).unwrap();
    assert_ne!(sync_state(&engine)["state"], "paused");

    // A new secret needs a new test; uploads go on once it passes.
    engine.settings_sync_save_secret("another-secret".into()).unwrap();
    assert_eq!(sync_config(&engine)["enabled"], true);
    assert_eq!(sync_state(&engine)["state"], "paused");
    assert_eq!(saved_sync(&h).get("tested"), None);
    engine.settings_sync_test().unwrap();
    assert_ne!(sync_state(&engine)["state"], "paused");

    // Removing the secret pauses sync too, and the test needs a secret again.
    engine.settings_remove_key("sync").unwrap();
    let after = sync_config(&engine);
    assert_eq!(
        (&after["enabled"], &after["secretSaved"], &after["tested"]),
        (&json!(true), &json!(false), &json!(false))
    );
    assert_eq!(sync_state(&engine)["state"], "paused");
    assert!(!h.data().join("sync").join("bucket-secret.bin").exists());
    assert_eq!(code(engine.settings_sync_test()), "no_secret");
    engine.shutdown();
    fake.stop();
}

fn shown_code(engine: &voice_engine::Engine) -> String {
    engine.settings_sync_key("show", None).unwrap()["code"].as_str().unwrap().to_string()
}

/// The keystore as the test sets it: it keeps everything, refuses the bucket secret (1), Voice
/// stops while it writes the secret (2), or it refuses the encryption key (3), after Test
/// connection passed.
struct FlakySecret(std::sync::atomic::AtomicU8);

impl voice_sync::protect::Protector for FlakySecret {
    fn protect(&self, plain: &[u8], label: &str) -> Result<Vec<u8>, voice_sync::SyncError> {
        if label == voice_sync::protect::MASTER_KEY_LABEL && self.0.load(Ordering::SeqCst) == 3 {
            return Err(voice_sync::SyncError::new(voice_sync::SyncErrorKind::Local, "The keystore is busy."));
        }
        if label == voice_sync::protect::SECRET_LABEL {
            match self.0.load(Ordering::SeqCst) {
                1 => {
                    return Err(voice_sync::SyncError::new(
                        voice_sync::SyncErrorKind::Local,
                        "The keystore refused the secret.",
                    ))
                }
                2 => panic!("Voice stops while it saves the secret"),
                _ => {}
            }
        }
        voice_sync::protect::TestProtector.protect(plain, label)
    }

    fn unprotect(&self, blob: &[u8], label: &str) -> Result<voice_sync::Zeroizing<Vec<u8>>, voice_sync::SyncError> {
        voice_sync::protect::TestProtector.unprotect(blob, label)
    }
}

fn flaky_harness(name: &str) -> (Harness, std::sync::Arc<FlakySecret>) {
    let mut h = Harness::new(name);
    let flaky = std::sync::Arc::new(FlakySecret(std::sync::atomic::AtomicU8::new(0)));
    h.protector = flaky.clone();
    h.config(json!({}));
    (h, flaky)
}

/// The settings a first computer shares, from a bucket on `fake`.
fn shared_settings(fake: &voice_s3_fake::FakeS3) -> (voice_engine::Engine, Harness, voice_protocol::SyncSettings) {
    let first = Harness::new("sync-share-source");
    first.config(json!({}));
    let a = first.start();
    support::connect_bucket(&a, &fake.endpoint());
    let shared = support::shared_sync_settings(&a);
    (a, first, shared)
}

fn sync_files(h: &Harness) -> Vec<Option<Vec<u8>>> {
    ["master-key.bin", "key.json", "bucket-secret.bin"]
        .iter()
        .map(|name| std::fs::read(h.data().join("sync").join(name)).ok())
        .collect()
}

/// A second computer with a key and a bucket folder of its own, which uploaded nothing yet: what
/// an apply has to put back.
fn own_bucket(engine: &voice_engine::Engine, fake: &voice_s3_fake::FakeS3) {
    support::connect_bucket(engine, &fake.endpoint());
    engine.settings_set("storage.sync.prefix", json!("own")).unwrap();
    engine.settings_sync_save_secret("own-secret".into()).unwrap();
    engine.settings_sync_test().unwrap();
    assert_ne!(sync_state(engine)["state"], "paused");
}

fn syncs(engine: &voice_engine::Engine) -> bool {
    !["off", "paused"].contains(&sync_state(engine)["state"].as_str().unwrap_or("off"))
}

fn stopped(engine: &voice_engine::Engine, shared: &voice_protocol::SyncSettings) {
    let control = engine.meeting_control().unwrap();
    let ended = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| control.use_sync_settings(shared)));
    assert!(ended.is_err(), "Voice stopped");
}

#[test]
fn voice_stopping_at_any_step_of_an_apply_rolls_back_at_the_next_start() {
    let fake = support::fake_s3();
    let (a, _first, shared) = shared_settings(&fake);
    let (second, _flaky) = flaky_harness("sync-share-halfway");
    let journal = second.data().join("sync").join("apply");
    let mut b = second.start();
    own_bucket(&b, &fake);
    let own = shown_code(&b);
    let before = (saved_sync(&second), sync_files(&second));

    for step in ["apply:journal", "apply:secret", "apply:key", "apply:config"] {
        voice_sync::stops::stop_after(step);
        stopped(&b, &shared);
        assert!(journal.join("journal.json").exists(), "{step}");
        // Nothing went up with half the settings.
        assert_eq!(sync_state(&b)["state"], "paused", "{step}");
        b.shutdown();

        // The next start puts back what was there before sync runs.
        b = second.start();
        assert!(!journal.exists(), "{step}");
        assert_eq!((saved_sync(&second), sync_files(&second)), before, "{step}: as it was");
        assert_eq!(shown_code(&b), own, "{step}");
        assert!(syncs(&b), "{step}: its own bucket again");
    }

    // Rukoo tries again and it works.
    let control = b.meeting_control().unwrap();
    control.use_sync_settings(&shared).unwrap();
    assert_eq!(control.sync_settings().unwrap().as_ref(), Some(&shared));
    assert!(syncs(&b));
    a.shutdown();
    b.shutdown();
    fake.stop();
}

#[test]
fn the_key_is_shown_marked_saved_copied_hidden_and_imported() {
    let h = Harness::new("sync-key");
    h.config(json!({}));
    let engine = h.start();
    assert_eq!(sync_state(&engine)["key"]["exists"], false);
    let shown = engine.settings_sync_key("show", None).unwrap();
    let code_text = shown["code"].as_str().unwrap().to_string();
    assert!(code_text.starts_with("RKV1-"), "{code_text}");
    let id = shown["id"].as_str().unwrap().to_string();
    assert_eq!(id.len(), 8);
    let key = sync_state(&engine)["key"].clone();
    assert_eq!((&key["exists"], &key["id"], &key["exported"]), (&json!(true), &json!(id), &json!(false)));
    // The same key every time, and never in Settings' state.
    assert_eq!(engine.settings_sync_key("show", None).unwrap()["code"], code_text.as_str());
    assert!(!engine.settings_state().to_string().contains(&code_text));
    engine.settings_sync_key("saved", None).unwrap();
    assert_eq!(sync_state(&engine)["key"]["exported"], true);

    // Copy goes through the hidden clipboard path and never to the page.
    engine.settings_sync_key_copy().unwrap();
    assert_eq!(*lock(&h.input.hidden_copies), vec![code_text.clone()]);

    assert_eq!(code(engine.settings_sync_key("import", Some("RKV1-not-a-key".into()))), "invalid_value");
    assert_eq!(code(engine.settings_sync_key("import", None)), "invalid_value");
    assert_eq!(code(engine.settings_sync_key("forget", None)), "invalid_value");
    // Nothing was uploaded yet, so this computer may take a key, in any case and spacing.
    let messy = code_text.to_lowercase().replace('-', " ");
    let imported = engine.settings_sync_key("import", Some(messy)).unwrap();
    assert_eq!(imported["id"], id.as_str());
    engine.shutdown();
}
