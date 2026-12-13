//! One API key per provider: the migration from per-feature keys, what each feature then sends, which hosts
//! a key may go to, the Ownkey import, and config files a Voice from before `api_keys` reads or wrote.

mod support;

use serde_json::{json, Value};
use support::TempDir;
use voice_core::config::Config;
use voice_core::ownkey::import;
use voice_core::providers::{endpoint_origin, key_hosts, shared_key_applies, Purpose};

const MISTRAL_AUDIO: &str = "https://api.mistral.ai/v1/audio/transcriptions";
const MISTRAL_CHAT: &str = "https://api.mistral.ai/v1/chat/completions";
const FEATURES: [Purpose; 3] = [Purpose::Dictation, Purpose::Rewrite, Purpose::Meetings];

fn load(value: Value) -> Config {
    Config::from_value(&value, false)
}

/// All three features on Mistral, with the keys given (dictation, rewriting, meetings).
fn on_mistral(dictation: &str, rewriting: &str, meetings: &str) -> Value {
    json!({
        "audio_provider": "mistral", "audio_api_key": dictation, "audio_endpoint": MISTRAL_AUDIO,
        "audio_model": "voxtral-mini-latest",
        "rewrite_provider": "mistral", "rewrite_api_key": rewriting, "rewrite_endpoint": MISTRAL_CHAT,
        "rewrite_model": "mistral-small-latest",
        "meetings_audio_provider": "mistral", "meetings_audio_api_key": meetings,
        "meetings_audio_endpoint": MISTRAL_AUDIO, "meetings_audio_model": "voxtral-mini-latest"
    })
}

/// The key each feature sends (dictation, rewriting, meetings), as the providers get it.
fn sent(cfg: &Config) -> [String; 3] {
    [cfg.dictation_audio().api_key, cfg.rewrite().api_key, cfg.meeting_audio().api_key]
}

fn keys(dictation: &str, rewriting: &str, meetings: &str) -> [String; 3] {
    [dictation.into(), rewriting.into(), meetings.into()]
}

fn saved(cfg: &Config, name: &str) -> (TempDir, Value) {
    let dir = TempDir::new(name);
    cfg.save(dir.path()).unwrap();
    let raw = serde_json::from_slice(&std::fs::read(dir.join("config.json")).unwrap()).unwrap();
    (dir, raw)
}

#[test]
fn the_migration_makes_one_key_per_provider_and_loses_none() {
    let cfg = load(on_mistral("sk-same", "sk-same", "sk-same"));
    assert_eq!(cfg.api_keys.len(), 1);
    assert_eq!(cfg.shared_key("mistral"), "sk-same");
    assert_eq!(sent(&cfg), keys("sk-same", "sk-same", "sk-same"));
    assert!(FEATURES.iter().all(|feature| !cfg.has_own_key(*feature)));

    // One feature's key serves the others on that provider.
    assert_eq!(sent(&load(on_mistral("", "", "sk-meetings"))), keys("sk-meetings", "sk-meetings", "sk-meetings"));
    // Without keys there is nothing to share.
    assert!(load(on_mistral("", "", "")).api_keys.is_empty());
    assert_eq!(load(json!({})), Config::defaults(false));

    // A key never goes to another provider, and a custom server isn't one provider.
    let cfg = load(json!({
        "audio_provider": "openai", "audio_api_key": "sk-openai", "audio_model": "whisper-1",
        "audio_endpoint": "https://api.openai.com/v1/audio/transcriptions",
        "rewrite_provider": "custom", "rewrite_api_key": "server-b", "rewrite_model": "llama",
        "rewrite_endpoint": "http://example.test/v1/chat/completions", "meetings_audio_provider": "mistral",
        "meetings_audio_endpoint": MISTRAL_AUDIO, "meetings_audio_model": "voxtral-mini-latest"
    }));
    assert_eq!(cfg.api_keys.keys().collect::<Vec<_>>(), ["openai"]);
    assert_eq!(sent(&cfg), keys("sk-openai", "server-b", ""));
}

#[test]
fn different_keys_for_one_provider_all_keep_working() {
    let mut cfg = load(on_mistral("sk-dictation", "sk-rewriting", "sk-meetings"));
    // Dictation's key becomes Mistral's; the others keep their own, so nothing stops working.
    assert_eq!(cfg.shared_key("mistral"), "sk-dictation");
    assert_eq!(sent(&cfg), keys("sk-dictation", "sk-rewriting", "sk-meetings"));
    assert_eq!(FEATURES.map(|feature| cfg.has_own_key(feature)), [false, true, true]);
    cfg.drop_own_key(Purpose::Meetings);
    assert_eq!(sent(&cfg), keys("sk-dictation", "sk-rewriting", "sk-dictation"));
    // A key saved in API keys reaches the features that send Mistral's key; rewriting keeps its own until
    // it is switched over, so it never loses a key that works.
    assert!(cfg.set_shared_key("mistral", " sk-new "));
    assert_eq!(cfg.shared_key("mistral"), "sk-new");
    assert_eq!(sent(&cfg), keys("sk-new", "sk-rewriting", "sk-new"));
    cfg.drop_own_key(Purpose::Rewrite);
    assert_eq!(sent(&cfg), keys("sk-new", "sk-new", "sk-new"));
    // Custom and Orukeet have no key in API keys.
    assert!(!cfg.set_shared_key("custom", "x") && !cfg.set_shared_key("orukeet", "x"));
    assert_eq!(cfg.api_keys.len(), 1);
}

#[test]
fn switching_a_feature_brings_that_provider_s_key_and_no_other() {
    let mut cfg = Config::defaults(false);
    cfg.set_shared_key("openai", "sk-openai");
    cfg.set_shared_key("mistral", "sk-mistral");
    assert_eq!(cfg.dictation_audio().api_key, "sk-mistral");
    cfg.switch_audio_provider("openai");
    assert_eq!(cfg.dictation_audio().api_key, "sk-openai");
    cfg.switch_audio_provider("custom");
    assert_eq!(cfg.dictation_audio().api_key, "", "never carried to a custom server");
    cfg.switch_audio_provider("orukeet");
    assert_eq!(cfg.dictation_audio().api_key, "");
}

#[test]
fn a_local_ollama_and_a_proxy_keep_keys_of_their_own() {
    // A config from before api_keys: rewriting on Ollama at this computer, dictation on OpenAI through a
    // proxy, each with the key of that server.
    let mut cfg = load(json!({
        "audio_provider": "openai", "audio_api_key": "proxy-key", "audio_model": "whisper-1",
        "audio_endpoint": "https://proxy.example.com/v1/audio/transcriptions",
        "rewrite_provider": "ollama", "rewrite_api_key": "", "rewrite_model": "llama3.2:3b",
        "rewrite_endpoint": "http://localhost:11434/api/chat"
    }));
    assert!(cfg.api_keys.is_empty(), "keys for other servers never become a provider's key");
    assert!(!cfg.has_own_key(Purpose::Dictation));
    // Keys for the providers' own hosts reach neither.
    cfg.set_shared_key("openai", "sk-openai");
    cfg.set_shared_key("ollama", "sk-ollama-cloud");
    assert_eq!(cfg.dictation_audio().api_key, "proxy-key");
    cfg.drop_own_key(Purpose::Rewrite);
    assert_eq!(cfg.rewrite().api_key, "", "the cloud key never goes to localhost");
    // At ollama.com the cloud key applies.
    cfg.rewrite_endpoint = "https://ollama.com/api/chat".into();
    cfg.drop_own_key(Purpose::Rewrite);
    assert_eq!(cfg.rewrite().api_key, "sk-ollama-cloud");
}

#[test]
fn a_provider_s_key_goes_only_to_its_own_hosts() {
    assert_eq!(key_hosts("mistral"), ["api.mistral.ai"]);
    assert_eq!(key_hosts("ollama"), ["ollama.com"], "not the local server");
    assert!(key_hosts("custom").is_empty());
    for (provider, endpoint, applies) in [
        ("mistral", MISTRAL_AUDIO, true),
        ("mistral", " HTTPS://API.MISTRAL.AI/v1/chat/completions ", true),
        ("mistral", "https://api.mistral.ai:443/v1/models", true),
        ("mistral", "http://api.mistral.ai/v1/audio/transcriptions", false),
        ("mistral", "https://api.mistral.ai:8443/v1/audio/transcriptions", false),
        ("mistral", "https://user@api.mistral.ai/v1/audio/transcriptions", false),
        ("mistral", "https://eu.api.mistral.ai/v1/audio/transcriptions", false),
        ("mistral", "https://api.mistral.ai.example.com/v1", false),
        ("mistral", "https://api.openai.com/v1/audio/transcriptions", false),
        ("openai", "https://proxy.example.com/v1/audio/transcriptions", false),
        ("ollama", "http://localhost:11434/api/chat", false),
        ("ollama", "https://ollama.com/api/chat", true),
        ("google", "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent", true),
        ("custom", "http://localhost:1234/v1/chat/completions", false),
        ("mistral", "", false),
    ] {
        assert_eq!(shared_key_applies(provider, endpoint), applies, "{provider} {endpoint}");
    }
    assert_eq!(endpoint_origin("HTTPS://Api.Mistral.ai/v1/x"), "https://api.mistral.ai:443");
    assert_eq!(endpoint_origin("http://localhost:1234/v1"), "http://localhost:1234");
    assert_eq!(endpoint_origin("not a url"), "");
}

#[test]
fn a_removed_key_stays_removed_and_the_migration_runs_once() {
    let mut cfg = load(on_mistral("sk-dictation", "sk-rewriting", ""));
    cfg.set_shared_key("mistral", "");
    assert!(cfg.api_keys.is_empty());
    // Dictation and meetings sent Mistral's key and lose it; rewriting keeps the key it had.
    assert_eq!(sent(&cfg), keys("", "sk-rewriting", ""));
    let (dir, _) = saved(&cfg, "api-keys-remove");
    // The migration ran, so rewriting's key doesn't become Mistral's key on the next load.
    let mut loaded = Config::load_as(dir.path(), false).unwrap();
    assert_eq!(loaded, cfg);
    loaded.set_shared_key("mistral", "sk-new");
    assert_eq!(sent(&loaded), keys("sk-new", "sk-rewriting", "sk-new"));
}

#[test]
fn an_older_voice_reads_a_working_key_and_what_it_changes_sticks() {
    let mut cfg = load(on_mistral("", "", ""));
    cfg.set_shared_key("mistral", "sk-mistral");
    let (dir, mut raw) = saved(&cfg, "api-keys-older-voice");
    // A Voice from before api_keys reads only the per-feature keys, and finds a working key in each.
    for key in ["audio_api_key", "rewrite_api_key", "meetings_audio_api_key"] {
        assert_eq!(raw[key], "sk-mistral", "{key}");
    }
    assert_eq!(raw["api_keys"], json!({ "mistral": "sk-mistral" }));
    assert_eq!(raw["version"], 1, "the file stays readable by every Voice");
    assert_eq!(Config::load_as(dir.path(), false).unwrap(), cfg);

    // It keeps api_keys as a key it doesn't know, clears rewriting's key, changes dictation's and writes
    // the whole file back. A provider this Voice doesn't know keeps its key too.
    raw["rewrite_api_key"] = json!("");
    raw["audio_api_key"] = json!("sk-changed");
    raw["api_keys"]["newcloud"] = json!("sk-from-a-newer-voice");
    std::fs::write(dir.join("config.json"), serde_json::to_vec_pretty(&raw).unwrap()).unwrap();
    let mut cfg = Config::load_as(dir.path(), false).unwrap();
    assert_eq!(sent(&cfg), keys("sk-changed", "", "sk-mistral"), "the removed key doesn't come back");
    assert!(cfg.has_own_key(Purpose::Dictation) && !cfg.has_own_key(Purpose::Rewrite));
    assert_eq!(cfg.shared_key("newcloud"), "sk-from-a-newer-voice");
    // A later key in API keys leaves rewriting out too, until the user puts it back on purpose.
    cfg.set_shared_key("mistral", "sk-next");
    assert_eq!(sent(&cfg), keys("sk-changed", "", "sk-next"));
    cfg.drop_own_key(Purpose::Rewrite);
    assert_eq!(cfg.rewrite().api_key, "sk-next");
}

#[test]
fn a_damaged_api_keys_entry_never_costs_the_other_settings() {
    for broken in [json!("oops"), json!(42), json!(["sk"]), json!(null)] {
        let mut raw = on_mistral("sk-dictation", "", "");
        raw["hotkey"] = json!("f15");
        raw["api_keys"] = broken.clone();
        let cfg = load(raw);
        assert_eq!(cfg.hotkey, "f15", "{broken}");
        assert_eq!(sent(&cfg), keys("sk-dictation", "sk-dictation", "sk-dictation"), "{broken}");
    }
    let cfg =
        load(json!({"api_keys": { "Mistral": 5, "OpenAI": "  sk-openai  ", "google": "", "anthropic": {"k": 1} }}));
    assert_eq!(cfg.api_keys.iter().collect::<Vec<_>>(), [(&"openai".to_string(), &"sk-openai".to_string())]);
}

#[test]
fn debug_output_never_shows_a_provider_s_key() {
    let mut cfg = Config::defaults(false);
    cfg.set_shared_key("openai", "sk-openai-secret");
    cfg.set_shared_key("mistral", "sk-mistral-secret");
    let text = format!("{cfg:?}");
    assert!(!text.contains("secret") && text.contains("\"openai\":\"<redacted>\""), "{text}");
}

#[test]
fn a_first_setup_is_orukeet_by_default_and_no_key_anywhere() {
    // As the first start leaves it.
    let mut cfg = Config::defaults(false);
    cfg.switch_audio_provider("orukeet");
    assert!(cfg.first_setup());
    // A saved key of any form ends it: an established profile never gets the dictation offer.
    let mut keyed = [cfg.clone(), cfg.clone(), cfg.clone()];
    keyed[0].set_shared_key("openai", "sk-openai");
    keyed[1].rewrite_api_key = "server-key".into();
    keyed[2].meetings_diarization_api_key = "pk-pyannote".into();
    assert!(keyed.iter().all(|cfg| !cfg.first_setup()));
    // So does choosing dictation's provider, Orukeet included. The choice survives a round trip, and an
    // old config without it reads as not chosen.
    cfg.audio_provider_chosen = true;
    assert!(!cfg.first_setup());
    let (dir, _) = saved(&cfg, "api-keys-chosen");
    assert!(Config::load_as(dir.path(), false).unwrap().audio_provider_chosen);
    assert!(load(json!({"audio_provider": "orukeet"})).first_setup());
}

#[test]
fn ownkey_s_keys_become_one_key_per_provider() {
    let dir = TempDir::new("ownkey-keys");
    let path = dir.join("ownkey.json");
    // Three different Mistral keys, as Ownkey's three forms allowed.
    let ownkey = serde_json::to_vec(&on_mistral("sk-audio", "sk-rewrite", "sk-meeting")).unwrap();
    std::fs::write(&path, &ownkey).unwrap();
    let mut cfg = Config::defaults(false);
    import(&path).unwrap().apply(&mut cfg, false);
    assert_eq!(std::fs::read(&path).unwrap(), ownkey, "Ownkey's file is never written");
    // Every feature keeps the key it had in Ownkey, so each keeps working.
    assert_eq!(cfg.shared_key("mistral"), "sk-audio");
    assert_eq!(sent(&cfg), keys("sk-audio", "sk-rewrite", "sk-meeting"));
    assert!(cfg.has_own_key(Purpose::Rewrite) && cfg.has_own_key(Purpose::Meetings));

    // Ownkey's Mistral key replaces Voice's, as the import replaces the other settings; a key entered in
    // Voice for a provider Ownkey has none for stays, and reaches the feature on that provider.
    std::fs::write(
        &path,
        json!({
            "audio_provider": "mistral", "audio_api_key": "sk-audio", "audio_endpoint": MISTRAL_AUDIO,
            "audio_model": "voxtral-mini-latest", "rewrite_provider": "openai", "rewrite_api_key": "",
            "rewrite_endpoint": "https://api.openai.com/v1/responses", "rewrite_model": "gpt-test"
        })
        .to_string(),
    )
    .unwrap();
    let mut cfg = Config::defaults(false);
    cfg.set_shared_key("openai", "sk-entered-in-voice");
    cfg.set_shared_key("mistral", "sk-old-voice-mistral");
    import(&path).unwrap().apply(&mut cfg, false);
    assert_eq!(cfg.shared_key("mistral"), "sk-audio");
    assert_eq!(cfg.shared_key("openai"), "sk-entered-in-voice");
    // Ownkey's meetings followed dictation: Mistral, with Mistral's one key.
    assert_eq!(cfg.meetings_audio_provider, "mistral");
    assert_eq!(sent(&cfg), keys("sk-audio", "sk-entered-in-voice", "sk-audio"));
    assert!(!cfg.has_own_key(Purpose::Meetings));
    // Ownkey's dictation provider was a choice, so Settings never offers to replace it.
    assert!(cfg.audio_provider_chosen && !cfg.first_setup());
}
