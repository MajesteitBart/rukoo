//! The dotted keys of voice/ui/API.md and Ownkey's flat keys in `config.json`.

use serde_json::{json, Map, Value};
use voice_core::cleanup::{self, FILLER_LANGUAGES};
use voice_core::config::{offered_hotkeys, Config, PillEdge, Retention, RewriteTone, ScreenMode, Theme, UiLanguage};
use voice_core::providers::{Purpose, SHARED_KEY_PROVIDER_IDS};

use crate::api::ApiError;

fn invalid(key: &str) -> ApiError {
    ApiError::new("invalid_value", format!("That isn't a value {key} takes."))
}

/// `state.config` under `settings_set`'s keys. API keys and the bucket secret never appear, only whether one is saved.
/// `apiKeys` says which providers have a key in Settings > API keys, and a feature's `ownKey` that it sends
/// another key it kept from before keys were shared.
pub fn view(cfg: &Config, start_at_login: bool, secret_saved: bool) -> Value {
    let saved = |key: &str| !key.trim().is_empty();
    let sync_value = crate::sync::sync_value(cfg);
    let tested = crate::sync::is_tested(&sync_value);
    let sync = sync_value.as_object().cloned().unwrap_or_default();
    let sync_text = |name: &str| sync.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
    json!({
        "rolling": { "onLaunch": cfg.screen_history_on_launch, "keep": cfg.rolling_keep },
        "dictation": {
            "hotkey": cfg.hotkey, "rewriteHotkey": cfg.rewrite_hotkey, "pasteMode": cfg.paste_mode,
            "readyChime": cfg.ready_chime, "startAtLogin": start_at_login,
        },
        "transcription": {
            "provider": cfg.audio_provider, "endpoint": cfg.audio_endpoint, "model": cfg.audio_model,
            "language": cfg.language, "keySaved": saved(&cfg.audio_api_key),
            "ownKey": cfg.has_own_key(Purpose::Dictation),
        },
        "local": {
            "modelFolder": cfg.local_model_directory,
            "idleMinutes": cfg.local_model_idle_timeout_minutes.round() as u64,
        },
        "dictionary": { "vocabulary": cfg.vocabulary, "corrections": cfg.corrections },
        "fillers": { "enabled": cfg.remove_fillers, "languages": cfg.filler_languages, "custom": cfg.custom_fillers },
        "rewriting": {
            "provider": cfg.rewrite_provider, "endpoint": cfg.rewrite_endpoint, "model": cfg.rewrite_model,
            "keySaved": saved(&cfg.rewrite_api_key), "ownKey": cfg.has_own_key(Purpose::Rewrite),
            "auto": cfg.auto_rewrite, "tone": cfg.rewrite_tone,
            "formatting": cfg.rewrite_formatting, "instructions": cfg.rewrite_custom_instructions,
        },
        "meetings": {
            "provider": cfg.meetings_audio_provider, "endpoint": cfg.meetings_audio_endpoint,
            "model": cfg.meetings_audio_model, "keySaved": saved(&cfg.meetings_audio_api_key),
            "ownKey": cfg.has_own_key(Purpose::Meetings),
            "consent": super::consent_view(cfg.meetings_transcription_consent.as_ref()),
            "retention": cfg.meetings_retention, "stopKey": cfg.meetings_stop_key, "screen": cfg.meetings_screen,
            "liveSpeakers": cfg.meetings_live_speakers, "speakersGpu": cfg.meetings_speakers_gpu,
            // Saved as a whole with settings_save_provider (`target: "diarization"`).
            "diarizationProvider": cfg.meetings_diarization_provider,
            "diarizationEndpoint": cfg.meetings_diarization_endpoint,
            "diarizationModel": cfg.meetings_diarization_model,
            "diarizationKeySaved": saved(&cfg.meetings_diarization_api_key),
            "diarizationConsent": super::consent_view(cfg.meetings_diarization_consent.as_ref()),
        },
        "ui": {
            "language": cfg.ui_language, "theme": cfg.ui_theme, "pillEdge": cfg.pill_edge,
            "hidePillFromCapture": cfg.pill_hide_from_capture,
        },
        "updates": { "check": cfg.updates_check },
        "apiKeys": SHARED_KEY_PROVIDER_IDS.map(|id| (id.to_string(), json!({ "saved": saved(cfg.shared_key(id)) })))
            .into_iter().collect::<Map<_, _>>(),
        "storage": {
            "sync": {
                "enabled": sync.get("enabled").and_then(Value::as_bool).unwrap_or(false),
                "service": sync.get("service").and_then(Value::as_str).unwrap_or("upcloud"),
                "endpoint": sync_text("endpoint"), "region": sync_text("region"), "bucket": sync_text("bucket"),
                "prefix": sync_text("prefix"), "accessKeyId": sync_text("accessKeyId"),
                "retention": sync.get("retention").and_then(Value::as_str).unwrap_or("keep"),
                "cache": crate::sync::cache_choice(cfg), "secretSaved": secret_saved, "tested": tested,
                // The secret never reaches the page.
                "secret": "",
            }
        },
    })
}

/// `storage_sync` in `config.json`, made an object when it isn't one.
fn sync_object(cfg: &mut Config) -> &mut Map<String, Value> {
    let sync = cfg.extra.entry(crate::sync::SYNC_KEY).or_insert_with(|| json!({}));
    if !sync.is_object() {
        *sync = json!({});
    }
    sync.as_object_mut().expect("made an object above")
}

/// A new or removed secret clears the passed test; the switch stays, so uploads pause and retention holds (D6, D8).
pub fn untest_sync(cfg: &mut Config) {
    sync_object(cfg).remove("tested");
}

/// One `storage.sync.*` key. The switch turns on only for tested fields; a changed field pauses uploads until retested.
fn set_sync(cfg: &mut Config, key: &str, value: Value) -> Result<(), ApiError> {
    let field = &key["storage.sync.".len()..];
    let text = value.as_str().map(|s| s.trim().to_string());
    let next = match field {
        "secret" => return Err(ApiError::new("invalid_value", "Save the secret with settings_sync_save_secret.")),
        "enabled" => {
            let on = boolean(key, &value)?;
            if on && !crate::sync::is_tested(&Value::Object(sync_object(cfg).clone())) {
                return Err(ApiError::new("needs_test", "Test the connection before you turn sync on."));
            }
            json!(on)
        }
        "retention" => {
            json!(text.filter(|n| voice_sync::BucketRetention::parse(n).is_some()).ok_or_else(|| invalid(key))?)
        }
        "cache" => {
            let listed = |n: &String| crate::sync::CACHE_LIMITS.iter().any(|(known, _)| known == n);
            json!(text.filter(listed).ok_or_else(|| invalid(key))?)
        }
        "service" => json!(text.filter(|n| voice_sync::Service::parse(n).is_some()).ok_or_else(|| invalid(key))?),
        "endpoint" => {
            let endpoint = text.ok_or_else(|| invalid(key))?;
            if !endpoint.is_empty() {
                let checked = voice_sync::SyncConfig::check_endpoint(&endpoint);
                checked.map_err(|e| ApiError::new("invalid_value", e.message))?;
            }
            json!(endpoint)
        }
        "region" | "bucket" | "prefix" | "accessKeyId" => json!(text.ok_or_else(|| invalid(key))?),
        _ => return Err(invalid(key)),
    };
    sync_object(cfg).insert(field.into(), next);
    Ok(())
}

fn boolean(key: &str, value: &Value) -> Result<bool, ApiError> {
    value.as_bool().ok_or_else(|| invalid(key))
}

fn string(key: &str, value: &Value) -> Result<String, ApiError> {
    value.as_str().map(str::to_string).ok_or_else(|| invalid(key))
}

fn choice<T: serde::de::DeserializeOwned>(key: &str, value: &Value) -> Result<T, ApiError> {
    serde_json::from_value(value.clone()).map_err(|_| invalid(key))
}

/// A key name, or `off` where `allow_off`.
fn hotkey(key: &str, value: &Value, allow_off: bool) -> Result<String, ApiError> {
    let name = value.as_str().map(|s| s.trim().to_lowercase()).ok_or_else(|| invalid(key))?;
    let offered = (allow_off && name == "off") || offered_hotkeys().contains(&name.as_str());
    offered.then_some(name).ok_or_else(|| invalid(key))
}

/// `fillers.languages`: a subset of Ownkey's five; an empty list stays empty.
pub fn filler_languages(value: &Value) -> Result<Vec<String>, ApiError> {
    let list = value.as_array().ok_or_else(|| invalid("fillers.languages"))?;
    let mut languages: Vec<String> = Vec::new();
    for item in list {
        let code = item.as_str().map(|s| s.trim().to_lowercase());
        let listed = |code: &String| FILLER_LANGUAGES.iter().any(|(known, _, _)| *known == code);
        let code = code.filter(listed).ok_or_else(|| invalid("fillers.languages"))?;
        if !languages.contains(&code) {
            languages.push(code);
        }
    }
    Ok(languages)
}

/// Applies one `settings_set` to the config, or refuses it.
pub fn set(cfg: &mut Config, key: &str, value: Value) -> Result<(), ApiError> {
    match key {
        "dictation.hotkey" | "dictation.rewriteHotkey" | "meetings.stopKey" => {
            let name = hotkey(key, &value, key != "dictation.hotkey")?;
            let bindings = [
                ("dictation.hotkey", &mut cfg.hotkey),
                ("dictation.rewriteHotkey", &mut cfg.rewrite_hotkey),
                ("meetings.stopKey", &mut cfg.meetings_stop_key),
            ];
            if name != "off" && bindings.iter().any(|(other, assigned)| *other != key && **assigned == name) {
                return Err(ApiError::new(
                    "same_key",
                    format!("{name} is already the dictation, rewrite or stop key."),
                ));
            }
            if let Some((_, assigned)) = bindings.into_iter().find(|(other, _)| *other == key) {
                *assigned = name;
            }
        }
        "dictation.pasteMode" => cfg.paste_mode = boolean(key, &value)?,
        #[cfg(windows)]
        "rolling.onLaunch" => cfg.screen_history_on_launch = boolean(key, &value)?,
        #[cfg(windows)]
        "rolling.keep" => cfg.rolling_keep = choice::<voice_core::config::RollingKeep>(key, &value)?,
        "dictation.readyChime" => cfg.ready_chime = boolean(key, &value)?,
        "ui.pillEdge" => cfg.pill_edge = choice::<PillEdge>(key, &value)?,
        "ui.hidePillFromCapture" => cfg.pill_hide_from_capture = boolean(key, &value)?,
        "local.modelFolder" => cfg.local_model_directory = string(key, &value)?.trim().to_string(),
        "local.idleMinutes" => {
            let minutes = value.as_u64().filter(|m| *m <= 1440).ok_or_else(|| invalid(key))?;
            cfg.local_model_idle_timeout_minutes = minutes as f64;
        }
        "dictionary.vocabulary" => {
            let list = value.as_array().ok_or_else(|| invalid(key))?;
            let words = list.iter().map(|word| string(key, word)).collect::<Result<Vec<_>, _>>()?;
            cfg.vocabulary = cleanup::normalize_vocabulary_list(&words);
        }
        "dictionary.corrections" => {
            let list = value.as_array().ok_or_else(|| invalid(key))?;
            if !list.iter().all(|c| c["from"].is_string() && c["to"].is_string()) {
                return Err(invalid(key));
            }
            cfg.corrections = cleanup::normalize_corrections(&value);
        }
        "fillers.enabled" => cfg.remove_fillers = boolean(key, &value)?,
        "fillers.languages" => cfg.filler_languages = filler_languages(&value)?,
        "fillers.custom" => cfg.custom_fillers = cleanup::normalize_vocabulary_str(&string(key, &value)?).join(", "),
        "rewriting.auto" => cfg.auto_rewrite = boolean(key, &value)?,
        "rewriting.tone" => cfg.rewrite_tone = choice::<RewriteTone>(key, &value)?,
        "rewriting.formatting" => cfg.rewrite_formatting = boolean(key, &value)?,
        "rewriting.instructions" => cfg.rewrite_custom_instructions = string(key, &value)?,
        "meetings.retention" => cfg.meetings_retention = choice::<Retention>(key, &value)?,
        "meetings.screen" => cfg.meetings_screen = choice::<ScreenMode>(key, &value)?,
        // Ownkey's `meetings_auto_speakers` meant "label after Stop"; Voice labels live, under its own key.
        "meetings.speakersGpu" => cfg.meetings_speakers_gpu = boolean(key, &value)?,
        "meetings.liveSpeakers" => cfg.meetings_live_speakers = boolean(key, &value)?,
        "ui.language" => cfg.ui_language = choice::<UiLanguage>(key, &value)?,
        "ui.theme" => cfg.ui_theme = choice::<Theme>(key, &value)?,
        "updates.check" => cfg.updates_check = boolean(key, &value)?,
        _ if key.starts_with("storage.sync.") => set_sync(cfg, key, value)?,
        // transcription.*, rewriting.provider and other provider fields are saved whole with settings_save_provider.
        _ => return Err(ApiError::new("invalid_value", format!("{key} can't be set on its own."))),
    }
    Ok(())
}
