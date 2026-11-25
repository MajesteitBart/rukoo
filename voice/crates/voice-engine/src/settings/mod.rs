//! Settings as voice/ui/API.md defines it: the `SettingsState` JSON, and every `settings_*`
//! command on top of voice-core's `Config`.
//!
//! The page uses dotted keys (`dictation.hotkey`); `config.json` keeps Ownkey's flat keys
//! (`hotkey`). [`keys`] maps between them and checks every value.

pub mod keys;
pub mod ownkey;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use voice_core::cleanup::{self, CleanupConfig};
use voice_core::config::{
    provider_form_problem, Config, Consent, ConsentMode, DEFAULT_AUDIO_MODEL,
    DEFAULT_REWRITE_MODEL, DIARIZATION_PROVIDERS, LANGUAGES,
};
use voice_core::consent::ConsentState;
use voice_core::local::{self, LocalState, Location, ModelErrorKind, ModelSpec, Stage};
use voice_core::providers::stream::{has_built_in_diarization, REALTIME_MODEL_PREFIX};
use voice_core::providers::{
    endpoint_host, endpoint_origin, key_hosts, normalize_provider, provider_endpoints,
    shared_key_applies, shares_key, Activity, ProviderConfig, Purpose, AUDIO_PROVIDER_IDS,
    MODELS_TIMEOUT, ORUKEET_MODEL_ID, REWRITE_PROVIDER_IDS, SHARED_KEY_PROVIDER_IDS,
};
use voice_core::speakers::pyannote::{
    normalize_endpoint, PyannoteConfig, DEFAULT_PYANNOTE_ENDPOINT, DEFAULT_PYANNOTE_MODEL,
    PYANNOTE_LIVE_MODEL, PYANNOTE_MODELS,
};
use voice_core::speakers::{cpu_features, Unavailable};
use voice_core::{ErrorKind, ProviderError};
use voice_meetings::{LabelState, LabelStatus};

use crate::api::{ApiError, Folder, Locale, Theme};
use crate::engine::{lock, Core};
use crate::meetings::diarization;

/// Download progress goes out at most ten times a second (API.md).
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
/// Slow parts of the state (folder sizes, Ownkey's files and process) are read this often.
const SLOW_REFRESH: Duration = Duration::from_secs(10);

/// The models Settings shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Model {
    Orukeet,
    Nemotron,
}

impl Model {
    pub fn parse(id: &str) -> Option<Model> {
        match id {
            "orukeet" => Some(Model::Orukeet),
            "nemotron" => Some(Model::Nemotron),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Model::Orukeet => "orukeet",
            Model::Nemotron => "nemotron",
        }
    }

    pub fn spec(self) -> ModelSpec {
        match self {
            Model::Orukeet => ModelSpec::orukeet(),
            Model::Nemotron => ModelSpec::nemotron(),
        }
    }
}

#[derive(Default)]
struct Download {
    stage: Option<&'static str>,
    percent: Option<u64>,
    error: Option<String>,
    cancel: Arc<AtomicBool>,
    running: bool,
}

#[derive(Clone)]
struct Slow {
    at: Instant,
    used_bytes: u64,
    /// Media fetched back from the bucket that the cache limit counts.
    cache_bytes: u64,
    ownkey_running: bool,
    ownkey_keys: Vec<String>,
    ownkey_found: bool,
}

/// Settings' state that isn't in `config.json`.
#[derive(Default)]
pub struct SettingsRuntime {
    downloads: Mutex<HashMap<Model, Download>>,
    updates: Mutex<(String, Option<String>)>,
    slow: Mutex<Option<Slow>>,
    start_page: Mutex<Option<String>>,
    last_progress: Mutex<Option<Instant>>,
}

impl SettingsRuntime {
    pub fn new(start_page: Option<String>) -> SettingsRuntime {
        SettingsRuntime {
            updates: Mutex::new(("idle".into(), None)),
            start_page: Mutex::new(start_page),
            ..SettingsRuntime::default()
        }
    }

    /// The page Settings opens at, once: the import after the first start, or API keys after a
    /// dictation that had no key.
    pub fn take_start_page(&self) -> Option<String> {
        lock(&self.start_page).take()
    }

    /// Settings opens at `page` the next time it opens without one of its own, unless a page is
    /// already waiting, such as the import after the first start.
    pub fn open_next_at(&self, page: &str) {
        lock(&self.start_page).get_or_insert_with(|| page.to_string());
    }

    /// The next state reads folder sizes and Ownkey's files again.
    pub fn forget_storage(&self) {
        lock(&self.slow).take();
    }
}

fn invalid(message: impl Into<String>) -> ApiError {
    ApiError::new("invalid_value", message)
}

pub fn provider_error(error: &ProviderError) -> ApiError {
    let code = match error.kind {
        ErrorKind::Auth => "auth",
        ErrorKind::Network => "network",
        ErrorKind::Timeout => "timeout",
        ErrorKind::Provider => "provider",
        ErrorKind::Config => "config",
        ErrorKind::LocalMissingModel => "failed",
    };
    ApiError::new(code, error.message.clone())
}

// The state --------------------------------------------------------------------------------

/// The whole `SettingsState`. On macOS it also holds `permissions` and `callSound`; Windows and
/// Linux states keep main's shape. `permissions` is read only when Settings needs it: a state the
/// page asks for, or a pushed state while its window exists. Starting Voice and changing a setting
/// with Settings closed must not call TCC, because on macOS 27 a preflight read alone can list the
/// app.
pub fn state(core: &Core, read_permissions: bool) -> Value {
    let cfg = core.config();
    let looks = core.looks();
    let start_at_login = !core.opts.dev_mode && core.svc.autostart.is_on();
    let slow = slow(core);
    let (update_state, update_version) = lock(&core.settings.updates).clone();
    let sync = crate::sync::sync_view(core);
    let secret_saved = core.sync.as_ref().is_some_and(|s| s.secret_saved());
    #[cfg(not(target_os = "macos"))]
    let _ = read_permissions;
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut state = json!({
        "seq": core.settings_seq.load(Ordering::SeqCst),
        "version": core.opts.version,
        "devMode": core.opts.dev_mode,
        "platform": platform(),
        // Which features' Settings this Voice shows (voice/ui/API.md). Bucket sync's shows where
        // its store opened on a platform that keeps the secret safe (`sync.available`).
        "features": { "screen": true, "speakers": true, "sync": sync["available"] },
        "theme": match looks.theme { Theme::Light => "light", Theme::Dark => "dark" },
        "locale": match looks.locale { Locale::En => "en", Locale::Nl => "nl" },
        "config": keys::view(&cfg, start_at_login, secret_saved),
        "providers": providers(),
        "dictation": { "status": dictation_status(core, &cfg), "firstSetup": cfg.first_setup() },
        "rukoo": rukoo(core),
        "models": {
            "orukeet": model_state(core, &cfg, Model::Orukeet),
            "nemotron": model_state(core, &cfg, Model::Nemotron),
        },
        "speakers": speakers_state(core, &cfg),
        "storage": {
            "folder": core.meetings.library().root().display().to_string(),
            "usedBytes": slow.used_bytes,
            "cacheBytes": slow.cache_bytes,
            "freeBytes": core.svc.system.free_bytes(core.meetings.library().root()).unwrap_or(0),
        },
        "screen": screen(core),
        "updates": { "state": update_state, "version": update_version },
        "ownkey": ownkey::state(core, &cfg, &slow.ownkey_keys, slow.ownkey_found, slow.ownkey_running),
        "sync": sync,
    });
    #[cfg(target_os = "macos")]
    {
        state["permissions"] = read_permissions
            .then(|| {
                crate::permissions::view_learning(
                    &*core.svc.permissions,
                    core.system_audio_learned(),
                )
            })
            .flatten()
            .unwrap_or(Value::Null);
        // What the last meeting's call track showed while Voice runs, in every state, also one
        // built while Settings is closed (voice/ui/API.md).
        state["callSound"] = core.call_sound_view();
    }
    state
}

/// What this computer can record of the screen, from `rukoo-voice-screen probe`: `null` until
/// the probe answered.
fn screen(core: &Core) -> Value {
    let supervisor = &core.meetings.screen;
    match supervisor.capabilities() {
        Some(caps) => json!({
            "available": supervisor.available(),
            "hardwareEncoder": caps.hardware_encoder.map(|e| e.name),
            "ocr": caps.ocr,
            "monitors": caps.monitors.len(),
        }),
        None => Value::Null,
    }
}

fn platform() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

fn slow(core: &Core) -> Slow {
    let mut cached = lock(&core.settings.slow);
    if let Some(slow) = cached.as_ref().filter(|s| s.at.elapsed() < SLOW_REFRESH) {
        return slow.clone();
    }
    let (ownkey_found, ownkey_keys) = ownkey::keys(core);
    let slow = Slow {
        at: Instant::now(),
        used_bytes: core.meetings.library().usage_bytes(),
        cache_bytes: core.media.cache().bytes(),
        ownkey_running: core.svc.system.ownkey_running(),
        ownkey_keys,
        ownkey_found,
    };
    *cached = Some(slow.clone());
    slow
}

/// voice-core's registry in Ownkey's order (ownkey-providers.md 2). An audio provider with a
/// realtime model names its prefix in `streamingPrefix`: such a model streams meetings.
/// `defaultModel` is the model a form fills in when the user picks the provider, where Voice
/// ships one: Mistral's, which are Voice's own defaults. The speaker diarization providers follow,
/// Nemotron first. `keys` lists the providers whose key is entered once, in Settings > API keys,
/// and `keyHosts` the HTTPS hosts each such key may go to.
pub fn providers() -> Value {
    let audio: Vec<Value> = AUDIO_PROVIDER_IDS
        .iter()
        .map(|id| {
            json!({
                "id": id,
                "endpoints": provider_endpoints(id, Activity::Audio),
                "streamingPrefix": (*id == "mistral").then_some(REALTIME_MODEL_PREFIX),
                "defaultModel": (*id == "mistral").then_some(DEFAULT_AUDIO_MODEL),
            })
        })
        .collect();
    let rewrite: Vec<Value> = REWRITE_PROVIDER_IDS
        .iter()
        .map(|id| {
            json!({
                "id": id,
                "endpoints": provider_endpoints(id, Activity::Rewrite),
                "defaultModel": (*id == "mistral").then_some(DEFAULT_REWRITE_MODEL),
            })
        })
        .collect();
    let diarization = json!([
        { "id": diarization::NEMOTRON, "local": true, "endpoint": "", "models": [], "defaultModel": "", "liveModel": null },
        {
            "id": diarization::PYANNOTE, "local": false, "endpoint": DEFAULT_PYANNOTE_ENDPOINT,
            "models": PYANNOTE_MODELS, "defaultModel": DEFAULT_PYANNOTE_MODEL, "liveModel": PYANNOTE_LIVE_MODEL,
        },
    ]);
    let key_hosts: serde_json::Map<String, Value> = SHARED_KEY_PROVIDER_IDS
        .iter()
        .map(|id| (id.to_string(), json!(key_hosts(id))))
        .collect();
    json!({
        "audio": audio,
        "rewrite": rewrite,
        "diarization": diarization,
        "keys": SHARED_KEY_PROVIDER_IDS,
        "keyHosts": key_hosts,
    })
}

/// Settings > Speaker labels: who labels new meetings, whether they can, what each meeting that
/// transcribes now is doing, and which diarizer a finished meeting gets when the user starts it
/// in Rukoo (voice/ui/API.md, `SpeakersState`).
fn speakers_state(core: &Core, cfg: &Config) -> Value {
    let audio = cfg.meeting_audio();
    let built_in = has_built_in_diarization(&audio);
    let cloud = cfg.diarization_config().is_cloud();
    let availability = core.svc.speech.speaker_availability();
    let post = diarization::post_meeting(cfg, &availability);
    let local_supported = !matches!(
        availability,
        Err(Unavailable::Platform | Unavailable::Cpu { .. } | Unavailable::NotPublished)
    );
    // What Error details shows of Nemotron, wherever it diarizes: live or after the meeting.
    let mut detail = None;
    let mut missing: Vec<String> = Vec::new();
    if let (false, Err(why)) = (cloud, &availability) {
        match why {
            Unavailable::Cpu { missing: names } => missing.clone_from(names),
            Unavailable::RuntimeFailed { detail: text }
            | Unavailable::ModelDamaged { detail: text } => detail = Some(text.clone()),
            _ => {}
        }
    }
    let reason: Option<&str> = if !cfg.meetings_live_speakers {
        Some("off")
    } else if built_in {
        // The stream labels the call; the diarization provider doesn't matter for these
        // meetings. The stream needs a key (MistralRealtime::new) and a `stream` agreement
        // before it starts.
        if audio.api_key.trim().is_empty() {
            Some("key")
        } else {
            matches!(cfg.meeting_consent(), ConsentState::Required { .. }).then_some("consent")
        }
    } else if cloud {
        diarization::pyannote_setup(cfg, ConsentMode::Stream)
            .err()
            .map(|refusal| refusal.reason)
    } else {
        availability.as_ref().err().map(Unavailable::code)
    };
    let engine = if built_in {
        "mistral"
    } else if cloud {
        diarization::PYANNOTE
    } else {
        diarization::NEMOTRON
    };
    let dev = core.opts.dev_mode;
    let live: Vec<Value> = core
        .meetings
        .labels()
        .into_iter()
        .map(|(meeting, s)| {
            json!({
                "meeting": meeting,
                "mode": s.mode,
                "state": s.state,
                "speakers": s.speakers,
                "reason": s.reason,
                // For the live run, which kills the worker on purpose.
                "workerPid": s.worker_pid.filter(|_| dev),
            })
        })
        .collect();
    json!({
        "engine": engine,
        "builtIn": built_in,
        "ready": reason.is_none(),
        "localSupported": local_supported,
        "reason": reason,
        "detail": detail,
        "missing": missing,
        "cpu": cpu_features(),
        "runtime": availability.ok().map(|info| json!({
            "location": info.location,
            "commit": info.commit.chars().take(7).collect::<String>(),
            "gpu": info.has_gpu_backend(),
        })),
        "live": live,
        "postMeetingEngine": post.engine,
        "postMeetingReady": post.ready(),
        "postMeetingReason": post.reason,
        "consent": diarization::consent_view(cfg, diarization::live_mode(cfg)),
        "batchConsent": diarization::consent_view(cfg, ConsentMode::Batch),
    })
}

/// Whether a meeting labels speakers with Nemotron now, or soon again after a restart of its
/// worker: removing the model would stop it. Mistral's stream and pyannoteAI's use no model here.
fn labelling_with_nemotron(live: &[(String, LabelStatus)]) -> bool {
    live.iter().any(|(_, s)| {
        s.mode != "mistral"
            && s.mode != diarization::PYANNOTE
            && !matches!(
                s.state,
                LabelState::Finished | LabelState::Failed | LabelState::Off
            )
    })
}

fn dictation_status(core: &Core, cfg: &Config) -> &'static str {
    let audio = cfg.dictation_audio();
    if audio.provider == "orukeet" {
        if core.registry(cfg).locate(&ModelSpec::orukeet()).is_none() {
            return "modelMissing";
        }
        if core.svc.speech.local_status().state == LocalState::Loading {
            return "loadingModel";
        }
    } else if voice_core::providers::provider_requires_key(&audio.provider, &audio.endpoint)
        && audio.api_key.trim().is_empty()
    {
        return "noKey";
    }
    if core.dictation.mic_error().is_some() {
        return "noMic";
    }
    "ready"
}

fn rukoo(core: &Core) -> Value {
    let bridge = core.meetings.bridge.as_ref();
    let info = bridge.map(|b| b.rukoo()).unwrap_or_default();
    json!({
        "state": if info.state.is_empty() { "notRunning" } else { info.state },
        "clientVersion": info.client_version,
        "protocol": info.protocol,
        "port": bridge.and_then(|b| b.port()),
        "discoveryPath": bridge.map(|b| b.discovery_path().display().to_string()),
        "behind": info.behind,
    })
}

fn model_state(core: &Core, cfg: &Config, model: Model) -> Value {
    let spec = model.spec();
    let located = core.registry(cfg).locate(&spec);
    let downloads = lock(&core.settings.downloads);
    let download = downloads.get(&model);
    let active_status = (model == Model::Orukeet && cfg.audio_provider == "orukeet")
        .then(|| core.svc.speech.local_status());
    let stage = match download.and_then(|d| d.stage) {
        Some(stage) => stage,
        None if located.is_some() => "installed",
        None if download.is_some_and(|d| d.error.is_some()) => "failed",
        None => "missing",
    };
    let error = download
        .and_then(|d| d.error.clone())
        .or_else(|| active_status.as_ref().and_then(|s| s.error.clone()));
    json!({
        "id": model.id(),
        "name": if model == Model::Orukeet { "Orukeet" } else { spec.label.as_str() },
        "sizeBytes": spec.archive.as_ref().map_or_else(|| spec.extracted_size(), |a| a.size),
        "stage": stage,
        "percent": download.and_then(|d| d.percent),
        "location": located.as_ref().map(|l| match l.location {
            Location::Custom => "folder",
            Location::Ownkey => "ownkey",
            Location::Voice => "voice",
        }),
        "path": located.as_ref().map(|l| l.dir.display().to_string()),
        "removable": located.as_ref().is_some_and(local::Located::removable),
        "active": active_status.map(|s| match s.state {
            LocalState::Unloaded => "unloaded",
            LocalState::Loading => "loading",
            LocalState::Loaded => "loaded",
            LocalState::Error => "error",
        }),
        "error": error,
    })
}

// Commands ---------------------------------------------------------------------------------

pub fn set(core: &Arc<Core>, key: &str, value: Value) -> Result<(), ApiError> {
    if key == "dictation.startAtLogin" {
        if core.opts.dev_mode {
            return Err(ApiError::new(
                "dev_mode",
                "A development copy never starts at login.",
            ));
        }
        let on = value
            .as_bool()
            .ok_or_else(|| invalid("Start at login takes true or false."))?;
        core.svc
            .autostart
            .set(on)
            .map_err(|e| ApiError::new("failed", e))?;
        core.settings_changed();
        return Ok(());
    }
    core.commit(|cfg| keys::set(cfg, key, value))
}

/// One provider form, checked and saved as a whole (ownkey-dictation.md 13.8).
pub fn save_provider(core: &Arc<Core>, save: Value) -> Result<(), ApiError> {
    let text = |name: &str| save[name].as_str().unwrap_or_default().trim().to_string();
    let target = text("target");
    let (purpose, allowed): (Purpose, &[&str]) = match target.as_str() {
        "transcription" => (Purpose::Dictation, &AUDIO_PROVIDER_IDS),
        "meetings" => (Purpose::Meetings, &AUDIO_PROVIDER_IDS),
        "rewriting" => (Purpose::Rewrite, &REWRITE_PROVIDER_IDS),
        "diarization" => return save_diarization(core, &save),
        _ => {
            return Err(invalid(
                "target is transcription, rewriting, meetings or diarization.",
            ))
        }
    };
    let provider = normalize_provider(&text("provider"), "");
    if !allowed.contains(&provider.as_str()) {
        return Err(invalid(format!("{provider:?} isn't offered here.")));
    }
    let local = provider == "orukeet";
    let (endpoint, model) = if local {
        (String::new(), ORUKEET_MODEL_ID.to_string())
    } else {
        (text("endpoint"), text("model"))
    };
    if let Some(problem) = provider_form_problem(purpose, &provider, &endpoint, &model) {
        return Err(ApiError::new("need_endpoint_model", problem));
    }
    // A realtime model only streams, and only meetings stream.
    if purpose != Purpose::Meetings && model.starts_with(REALTIME_MODEL_PREFIX) {
        return Err(invalid(
            "Realtime models work for meeting transcription only.",
        ));
    }
    let api_key = match &save["apiKey"] {
        Value::Null => None,
        Value::String(key) => Some(key.trim().to_string()),
        _ => return Err(invalid("apiKey is null or a string.")),
    };
    let language = match save.get("language") {
        Some(Value::String(language)) if purpose == Purpose::Dictation => {
            let language = language.trim().to_lowercase();
            if !LANGUAGES.contains(&language.as_str()) {
                return Err(invalid(format!(
                    "{language:?} isn't a language Voice offers."
                )));
            }
            Some(language)
        }
        _ => None,
    };
    let consent = save["consent"].as_bool().unwrap_or(false);

    // The form's fields only, so they go onto whatever Settings hold when it is saved: a change
    // saved meanwhile, for instance while Orukeet loads, stays.
    // A provider's key from Settings > API keys goes only to that provider's own hosts.
    let shared = !local && shared_key_applies(&provider, &endpoint);
    let apply = |cfg: &mut Config| {
        // The same provider at the same server: a key the form keeps belongs to that server.
        let same = cfg.provider_of(purpose) == provider
            && endpoint_origin(cfg.endpoint_of(purpose)) == endpoint_origin(&endpoint);
        // A key is never carried to another provider or another server. At the provider's own
        // host the form brings the provider's key, and a feature that stays there keeps the key it
        // sends, an own key from before included. Any other server's key belongs to the form:
        // `null` keeps it only for the same provider at the same server.
        let key = if local {
            String::new()
        } else if shared {
            if same {
                cfg.key_of(purpose).to_string()
            } else {
                cfg.key_for(&provider, &endpoint)
            }
        } else {
            match &api_key {
                None if same => cfg.key_of(purpose).to_string(),
                None => String::new(),
                Some(key) => key.clone(),
            }
        };
        match purpose {
            Purpose::Dictation => {
                cfg.audio_api_key = key;
                cfg.audio_provider = provider.clone();
                cfg.audio_provider_chosen = true;
                cfg.audio_endpoint = endpoint.clone();
                cfg.audio_model = model.clone();
                // Orukeet ignores the language; Ownkey saved it only for a cloud provider.
                if let Some(language) = language.clone().filter(|_| !local) {
                    cfg.language = language;
                }
            }
            Purpose::Rewrite => {
                cfg.rewrite_api_key = key;
                cfg.rewrite_provider = provider.clone();
                cfg.rewrite_endpoint = endpoint.clone();
                cfg.rewrite_model = model.clone();
            }
            Purpose::Meetings => {
                cfg.meetings_audio_api_key = key;
                cfg.meetings_audio_provider = provider.clone();
                cfg.meetings_audio_endpoint = endpoint.clone();
                cfg.meetings_audio_model = model.clone();
                cfg.meetings_transcription_consent = None;
                if consent {
                    // Stored only where Ownkey's rule asks for it: a cloud provider on another host.
                    cfg.grant_meeting_consent();
                }
            }
        }
        // A key typed for a provider's own host is that provider's key in Settings > API keys, as
        // settings_save_key saves it, and this form sends it.
        if let Some(typed) = api_key.as_deref().filter(|key| !key.is_empty() && shared) {
            cfg.set_shared_key(&provider, typed);
            let typed = typed.to_string();
            match purpose {
                Purpose::Dictation => cfg.audio_api_key = typed,
                Purpose::Rewrite => cfg.rewrite_api_key = typed,
                Purpose::Meetings => cfg.meetings_audio_api_key = typed,
            }
        }
    };
    // A broken model never becomes active: Orukeet loads and is checked before the save. That can
    // take seconds, so it runs outside Settings' lock, with the model folder the form would save.
    if purpose == Purpose::Dictation && local {
        let mut next = (*core.config()).clone();
        apply(&mut next);
        core.svc
            .speech
            .local_load(core.registry(&next))
            .map_err(|e| provider_error(&e))?;
    }
    core.commit(|cfg| {
        apply(cfg);
        Ok(())
    })
}

/// The speaker diarization form (voice/ui/API.md, `target: "diarization"`). Nemotron saves no
/// endpoint, model or key. pyannoteAI's endpoint and model are checked before anything is
/// saved; a key is kept only while the provider and the endpoint's host stay, and `consent`
/// stores the agreement the saved settings need, or clears it. `liveSpeakers`, when the form
/// sends it, is saved in the same change, so the agreement fits the live switch saved with it.
fn save_diarization(core: &Arc<Core>, save: &Value) -> Result<(), ApiError> {
    let save = DiarizationSave::parse(save)?;
    core.commit(|cfg| {
        save.apply(cfg);
        Ok(())
    })
}

/// A checked Save of the speaker diarization form. `Debug` leaves out the API key.
struct DiarizationSave {
    provider: String,
    /// `None` keeps the stored key, for the same provider and host only.
    api_key: Option<String>,
    /// `None` keeps the stored agreement, for the same provider and host only.
    consent: Option<bool>,
    /// `None` keeps the live switch.
    live_speakers: Option<bool>,
    endpoint: String,
    model: String,
}

impl std::fmt::Debug for DiarizationSave {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DiarizationSave")
            .field("provider", &self.provider)
            .field(
                "api_key",
                &self.api_key.as_deref().map(voice_core::providers::redacted),
            )
            .field("consent", &self.consent)
            .field("live_speakers", &self.live_speakers)
            .field("endpoint", &self.endpoint)
            .field("model", &self.model)
            .finish()
    }
}

impl DiarizationSave {
    fn parse(save: &Value) -> Result<DiarizationSave, ApiError> {
        let text = |name: &str| save[name].as_str().unwrap_or_default().trim().to_string();
        let provider = text("provider").to_lowercase();
        if !DIARIZATION_PROVIDERS.contains(&provider.as_str()) {
            return Err(invalid(format!(
                "{provider:?} isn't a speaker diarization provider Voice offers."
            )));
        }
        let api_key = match &save["apiKey"] {
            Value::Null => None,
            Value::String(key) => Some(key.trim().to_string()),
            _ => return Err(invalid("apiKey is null or a string.")),
        };
        // `null` (or left out) keeps the stored agreement: the page sends it when the user didn't
        // touch the checkbox, so a Save of other fields never takes an agreement back.
        let consent = match &save["consent"] {
            Value::Null => None,
            Value::Bool(agreed) => Some(*agreed),
            _ => return Err(invalid("consent is true, false or null.")),
        };
        // `null` (or left out) keeps the live switch as it is.
        let live_speakers = match &save["liveSpeakers"] {
            Value::Null => None,
            Value::Bool(enabled) => Some(*enabled),
            _ => return Err(invalid("liveSpeakers is true, false or null.")),
        };
        let (endpoint, model) = if provider == diarization::PYANNOTE {
            let endpoint = normalize_endpoint(&text("endpoint")).map_err(|e| invalid(e.message))?;
            let model = match text("model").to_lowercase() {
                model if model.is_empty() => DEFAULT_PYANNOTE_MODEL.to_string(),
                model if PYANNOTE_MODELS.contains(&model.as_str()) => model,
                model => {
                    return Err(invalid(format!(
                        "{model:?} isn't a post-meeting model pyannoteAI offers."
                    )))
                }
            };
            (endpoint, model)
        } else {
            (String::new(), String::new())
        };
        Ok(DiarizationSave {
            provider,
            api_key,
            consent,
            live_speakers,
            endpoint,
            model,
        })
    }

    /// Applies the Save to `cfg` in one change: the provider, its key, endpoint and model, the
    /// live switch, and then the agreement, which asks for streaming or uploads by the live
    /// switch this Save leaves.
    fn apply(&self, cfg: &mut Config) {
        let cloud = self.provider == diarization::PYANNOTE;
        // A key is never carried to another provider or host: `null` keeps it only for the same.
        let same = cfg.diarization_config().is_cloud()
            && diarization::pyannote_host(&cfg.diarization_config())
                == endpoint_host(&self.endpoint);
        let key = match &self.api_key {
            _ if !cloud => String::new(),
            None if same => cfg.meetings_diarization_api_key.clone(),
            None => String::new(),
            Some(key) => key.clone(),
        };
        cfg.switch_diarization_provider(&self.provider);
        cfg.meetings_diarization_api_key = key;
        cfg.meetings_diarization_endpoint = self.endpoint.clone();
        cfg.meetings_diarization_model = self.model.clone();
        if let Some(enabled) = self.live_speakers {
            cfg.meetings_live_speakers = enabled;
        }
        match self.consent {
            Some(false) => cfg.meetings_diarization_consent = None,
            // What the saved settings need now; a stream agreement that covers it stays.
            Some(true) if cloud => {
                cfg.grant_diarization_consent();
            }
            Some(true) => {}
            // Kept only for the same provider and host, as the key is.
            None if cloud && same => {}
            None => cfg.meetings_diarization_consent = None,
        }
    }
}

/// The longest API key Voice keeps.
const KEY_MAX_CHARS: usize = 1024;

/// Saves a provider's key in Settings > API keys: every feature that uses the provider sends it
/// from now on (API.md, `settings_save_key`).
pub fn save_key(core: &Arc<Core>, provider: &str, key: String) -> Result<(), ApiError> {
    let provider = normalize_provider(provider, "");
    if !shares_key(&provider) {
        return Err(invalid(format!(
            "{provider:?} has no key in API keys; a custom server's key is saved with its form."
        )));
    }
    let key = key.trim();
    if key.is_empty() || key.chars().count() > KEY_MAX_CHARS {
        return Err(invalid(format!(
            "The key is 1 to {KEY_MAX_CHARS} characters."
        )));
    }
    // It goes into an HTTP header, which can't hold a line break.
    if key.chars().any(char::is_control) {
        return Err(invalid("The key is one line of text."));
    }
    core.commit(|cfg| {
        cfg.set_shared_key(&provider, key);
        Ok(())
    })
}

/// `sync` removes the bucket's secret, and `diarization` pyannoteAI's key, which the speaker
/// diarization form keeps for itself. A provider id in `providers.keys` removes that provider's
/// key for every feature. A feature (`transcription`, `rewriting`, `meetings`) drops the key it
/// sends: a custom server's key goes, and a feature that kept its own key from before sends the
/// key in Settings > API keys from now on.
pub fn remove_key(core: &Arc<Core>, target: &str) -> Result<(), ApiError> {
    if target == "sync" {
        return change_secret(core, |sync| {
            sync.remove_secret().map_err(|e| sync_error(&e))
        });
    }
    core.commit(|cfg| {
        match target {
            "transcription" => cfg.drop_own_key(Purpose::Dictation),
            "rewriting" => cfg.drop_own_key(Purpose::Rewrite),
            "meetings" => cfg.drop_own_key(Purpose::Meetings),
            "diarization" => cfg.meetings_diarization_api_key.clear(),
            provider if shares_key(provider) => {
                cfg.set_shared_key(provider, "");
            }
            _ => {
                return Err(invalid(
                    "target is transcription, rewriting, meetings, diarization, sync or a provider in providers.keys.",
                ))
            }
        }
        Ok(())
    })
}

/// Test connection for pyannoteAI (voice/ui/API.md, `settings_test_diarization`): checks the key
/// with `GET {endpoint}/test` and saves nothing. Without a typed key it uses the saved one, but
/// only for the saved provider and host, so a key never goes to a host it wasn't saved for.
pub fn test_diarization(
    core: &Arc<Core>,
    endpoint: &str,
    api_key: Option<String>,
) -> Result<Value, ApiError> {
    let endpoint = normalize_endpoint(endpoint).map_err(|e| provider_error(&e))?;
    let cfg = core.config();
    let saved = cfg.diarization_config();
    let enter = || ApiError::new("config", "Enter the API key to test.");
    let key = match api_key.map(|key| key.trim().to_string()) {
        Some(key) if key.is_empty() => return Err(enter()),
        Some(key) => key,
        None if saved.is_cloud()
            && !saved.api_key.trim().is_empty()
            && diarization::pyannote_host(&saved) == endpoint_host(&endpoint) =>
        {
            saved.api_key.clone()
        }
        None => return Err(enter()),
    };
    PyannoteConfig::new(&key, &endpoint, "")
        .and_then(|setup| setup.test_connection())
        .map_err(|e| provider_error(&e))?;
    Ok(json!({ "ok": true }))
}

// Bucket sync (voice/ui/API.md, settings_sync_*) ------------------------------------------------

/// The longest bucket secret Voice keeps.
const SECRET_MAX_CHARS: usize = 1024;
/// The recovery code leaves the clipboard after this long, unless the user copied something else.
const KEY_COPY_CLEAR: Duration = Duration::from_secs(60);

fn bucket_sync(core: &Core) -> Result<&Arc<voice_sync::BucketSync>, ApiError> {
    core.sync.as_ref().ok_or_else(|| {
        ApiError::new(
            "failed",
            "Bucket sync isn't available: Voice couldn't open its sync store.",
        )
    })
}

fn sync_error(error: &voice_sync::SyncError) -> ApiError {
    crate::sync::api_error(error)
}

/// The key dialogs never open while a meeting records the screen, which could capture the code.
fn refuse_while_screen_records(core: &Core) -> Result<(), ApiError> {
    if core.screen_recording() {
        return Err(ApiError::new(
            "recording_screen",
            "Stop the meeting's screen recording before you show or enter a key.",
        ));
    }
    Ok(())
}

/// The recovery code and the key's id, making the key when there is none. Under the engine's key
/// lock, so the code shown is the key that stays.
fn show_key(
    core: &Core,
    sync: &voice_sync::BucketSync,
) -> Result<(voice_sync::Zeroizing<String>, String), ApiError> {
    let shown = {
        let _key = lock(&core.sync_rt.key);
        sync.show_key()
    };
    let (code, id) = shown.map_err(|e| sync_error(&e))?;
    Ok((voice_sync::Zeroizing::new(code), id))
}

/// Test connection for the fields in Settings with the saved secret. A pass stores the URL style
/// that worked and the fields' fingerprint in one commit, which lets the switch turn on.
pub fn sync_test(core: &Arc<Core>) -> Result<Value, ApiError> {
    let sync = bucket_sync(core)?;
    let cfg = core.config();
    let fields = crate::sync::sync_value(&cfg);
    let bucket = voice_sync::SyncConfig::from_json(&fields).map_err(|e| sync_error(&e))?;
    let report = sync.test(&bucket).map_err(|e| sync_error(&e))?;
    let tested = voice_sync::SyncConfig {
        url_style: report.url_style,
        ..bucket.clone()
    };
    // A change of the secret clears the pass before it replaces the secret, under this lock: the
    // pass of a test that read the old secret never lands after that clear.
    let _secret = lock(&core.sync_rt.secret);
    core.commit(|cfg| {
        // The fields or the secret may have changed while the test ran: then it tested something
        // else.
        let mut now = crate::sync::sync_value(cfg);
        let same = voice_sync::SyncConfig::from_json(&now).is_ok_and(|current| {
            voice_sync::SyncConfig {
                url_style: report.url_style,
                ..current
            } == tested
        }) && sync.secret_generation() == report.secret_generation;
        if !same {
            return Err(ApiError::new(
                "failed",
                "The settings changed during the test. Test again.",
            ));
        }
        now["urlStyle"] = json!(report.url_style.as_str());
        now["tested"] = json!(tested.fingerprint());
        cfg.extra.insert(crate::sync::SYNC_KEY.into(), now);
        Ok(())
    })?;
    Ok(json!({ "otherKeys": report.other_keys }))
}

/// Keeps the bucket's secret with DPAPI. Uploads pause until Test connection passes with it; the
/// switch stays on, so retention keeps holding what hasn't reached the bucket.
pub fn sync_save_secret(core: &Arc<Core>, secret: String) -> Result<(), ApiError> {
    let secret = voice_sync::Zeroizing::new(secret);
    if secret.trim().is_empty() || secret.chars().count() > SECRET_MAX_CHARS {
        return Err(invalid(format!(
            "The secret is 1 to {SECRET_MAX_CHARS} characters."
        )));
    }
    change_secret(core, |sync| {
        sync.save_secret(secret.trim()).map_err(|e| {
            ApiError::new(
                "failed",
                format!("Windows couldn't protect the secret: {}", e.message),
            )
        })
    })
}

/// Saves or removes the bucket secret (spec D6: a test counts only for the current fields and
/// secret). The passed Test connection leaves `config.json` first, which pauses uploads, and only
/// then does the secret change. When `config.json` can't be saved, the tested secret stays and the
/// error comes back; a failed `change` leaves the test cleared for a secret that stayed.
fn change_secret(
    core: &Arc<Core>,
    change: impl FnOnce(&voice_sync::BucketSync) -> Result<(), ApiError>,
) -> Result<(), ApiError> {
    let sync = bucket_sync(core)?;
    let result = {
        // After an apply of another computer's settings, never in the middle of one: its commit
        // would turn sync on with this secret and the test it ran for its own.
        let _apply = lock(&core.sync_rt.apply);
        let _secret = lock(&core.sync_rt.secret);
        core.commit(|cfg| {
            keys::untest_sync(cfg);
            Ok(())
        })?;
        change(sync)
    };
    // The secret changed even when nothing in config.json did.
    core.settings_changed();
    result
}

/// `show` gives the recovery code (making the key when there is none), `saved` records that the
/// user kept it, `import` switches to a key from another computer, and on macOS `retry` reads the
/// key again after the keychain refused Voice.
pub fn sync_key(core: &Arc<Core>, action: &str, code: Option<String>) -> Result<Value, ApiError> {
    let code = code.map(voice_sync::Zeroizing::new);
    let result = match action {
        "show" => {
            refuse_while_screen_records(core)?;
            let sync = bucket_sync(core)?;
            let (code, id) = show_key(core, sync)?;
            json!({ "code": code.as_str(), "id": crate::sync::short_id(&id) })
        }
        "saved" => {
            bucket_sync(core)?
                .mark_key_saved()
                .map_err(|e| sync_error(&e))?;
            Value::Null
        }
        // Try again after the keychain refused Voice: the worker reads the key again on its own
        // thread, so this returns at once and `sync.state` shows `unlocking` meanwhile.
        #[cfg(target_os = "macos")]
        "retry" => {
            bucket_sync(core)?.retry();
            Value::Null
        }
        "import" => {
            refuse_while_screen_records(core)?;
            let code = code
                .as_deref()
                .map(|c| c.trim())
                .filter(|c| !c.is_empty())
                .ok_or_else(|| invalid("Paste the key."))?;
            if voice_sync::recovery::decode(code).is_err() {
                return Err(invalid("That isn't a Rukoo Voice key."));
            }
            let sync = bucket_sync(core)?;
            let imported = {
                // After an apply of another computer's settings, as for the secret.
                let _apply = lock(&core.sync_rt.apply);
                let _key = lock(&core.sync_rt.key);
                sync.import_key(code)
            };
            let id = imported.map_err(|e| match e.kind {
                voice_sync::SyncErrorKind::KeyInUse => ApiError::new("key_in_use", e.message),
                voice_sync::SyncErrorKind::Crypto => invalid(e.message),
                _ => sync_error(&e),
            })?;
            json!({ "id": crate::sync::short_id(&id) })
        }
        #[cfg(target_os = "macos")]
        _ => return Err(invalid("action is show, saved, import or retry.")),
        #[cfg(not(target_os = "macos"))]
        _ => return Err(invalid("action is show, saved or import.")),
    };
    core.settings_changed();
    Ok(result)
}

/// Puts the recovery code on the clipboard hidden from clipboard history and cloud clipboard, and
/// empties the clipboard after 60 s while it still holds the code.
pub fn sync_key_copy(core: &Arc<Core>) -> Result<(), ApiError> {
    let sync = bucket_sync(core)?;
    let (code, _) = show_key(core, sync)?;
    core.svc
        .input
        .copy_hidden(&code)
        .map_err(|e| ApiError::new("failed", format!("Voice couldn't copy the key: {e}")))?;
    let input = Arc::clone(&core.svc.input);
    let _ = thread::Builder::new()
        .name("key-clipboard".into())
        .spawn(move || {
            thread::sleep(KEY_COPY_CLEAR);
            let _ = input.clear_if(&code);
        });
    Ok(())
}

/// `list` the meetings in the bucket that aren't on this computer, or `start` restoring them.
pub fn sync_restore(core: &Arc<Core>, action: &str) -> Result<Value, ApiError> {
    let sync = bucket_sync(core)?;
    match action {
        "list" => {
            let meetings = sync.remote_meetings().map_err(|e| sync_error(&e))?;
            let meetings: Vec<Value> = meetings
                .into_iter()
                .map(|m| {
                    json!({
                        "id": m.id,
                        "title": m.title,
                        "startedAt": m.started_at,
                        "duration": m.duration_ms,
                    })
                })
                .collect();
            core.settings_changed();
            Ok(json!({ "meetings": meetings }))
        }
        "start" => {
            let ids: Vec<String> = sync
                .remote_meetings()
                .map_err(|e| sync_error(&e))?
                .into_iter()
                .map(|m| m.id)
                .collect();
            let weak = Arc::downgrade(core);
            sync.restore(
                ids,
                Box::new(move |id: &str| {
                    // Its pipeline sends the meeting to Rukoo: the new bridge.db has none of it.
                    if let Some(core) = weak.upgrade() {
                        core.follow(id);
                        core.settings.forget_storage();
                        core.settings_changed();
                    }
                }),
            )
            .map_err(|e| sync_error(&e))?;
            core.settings_changed();
            Ok(Value::Null)
        }
        _ => Err(invalid("action is list or start.")),
    }
}

// The user's other computers (voice/PROTOCOL.md, `sync.settings.*`) ---------------------------

/// The `storage.sync.*` keys `sync.settings.set` sets, with the settings' value for each.
fn shared_fields(settings: &voice_protocol::SyncSettings) -> [(&'static str, &str); 7] {
    [
        ("storage.sync.service", &settings.service),
        ("storage.sync.endpoint", &settings.endpoint),
        ("storage.sync.region", &settings.region),
        ("storage.sync.bucket", &settings.bucket),
        ("storage.sync.prefix", &settings.prefix),
        ("storage.sync.accessKeyId", &settings.access_key_id),
        ("storage.sync.retention", &settings.retention),
    ]
}

/// The bucket's settings with the saved secret and the recovery code, for Rukoo to keep in the
/// user's account; `None` while the switch is off or the connection didn't pass Test connection.
/// Refused while a meeting records the screen, as the key dialogs are. Never makes a key.
///
/// The fields, the secret and the key are read together under the apply lock, so they never mix
/// the settings before and after [`sync_settings_set`]. While an apply or its rollback runs, or
/// its journal is still there, the answer is `applying`, which Rukoo takes as "ask again later":
/// the bridge runs this beside a `sync.settings.set` and must not wait for it.
pub fn sync_settings_get(
    core: &Arc<Core>,
) -> Result<Option<voice_protocol::SyncSettings>, ApiError> {
    let sync = bucket_sync(core)?;
    let applying = || {
        ApiError::new(
            "applying",
            "Voice is changing its bucket settings; ask again later.",
        )
    };
    let _one = match core.sync_rt.apply.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => return Err(applying()),
    };
    if sync
        .unfinished_apply()
        .map_err(|e| sync_error(&e))?
        .is_some()
    {
        return Err(applying());
    }
    let Some(bucket) = crate::sync::sync_config(&core.config()) else {
        return Ok(None);
    };
    refuse_while_screen_records(core)?;
    let secret = sync
        .saved_secret()
        .map_err(|e| sync_error(&e))?
        .ok_or_else(|| ApiError::new("failed", "Voice has no bucket secret saved."))?;
    let key = {
        let _key = lock(&core.sync_rt.key);
        sync.current_key()
    };
    let (code, _) = key
        .map_err(|e| sync_error(&e))?
        .ok_or_else(|| ApiError::new("failed", "Voice has no encryption key yet."))?;
    Ok(Some(voice_protocol::SyncSettings {
        service: bucket.service.as_str().into(),
        endpoint: bucket.endpoint,
        region: bucket.region,
        bucket: bucket.bucket,
        prefix: bucket.prefix,
        access_key_id: bucket.access_key_id,
        url_style: bucket.url_style.as_str().into(),
        retention: bucket.retention.as_str().into(),
        secret: secret.to_string(),
        key: code.to_string(),
    }))
}

/// Uses the bucket of the user's other computer, as the user would in Settings > Storage: the
/// key, the fields, the secret, Test connection and the switch. Test connection runs once, with
/// the given secret, before anything here changes. Only then does Voice write anything, under a
/// journal ([`voice_sync::BucketSync::begin_apply`]) that a failure, or the next start after Voice
/// stopped halfway ([`recover_sync_apply`]), rolls back: the key, the secret and the fields it
/// found, so a failure never leaves a half-changed bucket that pauses sync here. Nothing uploads
/// while the journal is there. An earlier apply that isn't rolled back yet is rolled back first;
/// until that works, nothing new is applied. Errors carry the reason as their code: `settings`
/// for settings Voice refuses, `test`, `key_in_use` or `secret`; `failed` for anything that may
/// work when tried again.
pub fn sync_settings_set(
    core: &Arc<Core>,
    settings: &voice_protocol::SyncSettings,
) -> Result<(), ApiError> {
    let sync = bucket_sync(core)?;
    let _one = lock(&core.sync_rt.apply);
    let failed = |e: voice_sync::SyncError| ApiError::new("failed", e.message);
    if sync.unfinished_apply().map_err(failed)?.is_some() {
        put_back(core, sync).map_err(|e| {
            ApiError::new(
                "failed",
                format!(
                    "An earlier change of the bucket settings isn't put back yet: {}",
                    e.message
                ),
            )
        })?;
    }
    let refused = |e: ApiError| ApiError::new("settings", e.message);
    // The same checks as Settings, on a copy.
    let mut checked = (*core.config()).clone();
    for (key, value) in shared_fields(settings) {
        keys::set(&mut checked, key, json!(value)).map_err(refused)?;
    }
    let mut fields = crate::sync::sync_value(&checked);
    fields["urlStyle"] = json!(settings.url_style.trim());
    let wanted = voice_sync::SyncConfig::from_json(&fields)
        .map_err(|e| ApiError::new("settings", e.message))?;
    let code = settings.key.trim();
    let key = voice_sync::recovery::decode(code)
        .map_err(|_| ApiError::new("settings", "That isn't a Rukoo Voice key."))?;
    let secret = settings.secret.trim();
    if secret.is_empty() || secret.chars().count() > SECRET_MAX_CHARS {
        return Err(ApiError::new(
            "settings",
            format!("The secret is 1 to {SECRET_MAX_CHARS} characters."),
        ));
    }

    let old_secret = sync.saved_secret().map_err(|e| sync_error(&e))?;
    let old_key = {
        let _key = lock(&core.sync_rt.key);
        sync.current_key()
    }
    .map_err(|e| sync_error(&e))?;
    let same_key = old_key
        .as_ref()
        .and_then(|(code, _)| voice_sync::recovery::decode(code).ok())
        .is_some_and(|old| old.kid() == key.kid());
    let current = crate::sync::sync_config(&core.config());
    let same_bucket = current.as_ref().is_some_and(|current| {
        voice_sync::SyncConfig {
            url_style: current.url_style,
            ..wanted.clone()
        } == *current
    });
    if same_key && same_bucket && old_secret.as_deref().map(String::as_str) == Some(secret) {
        return Ok(());
    }
    // A computer that uploaded with its own key keeps it (D5): refused before anything changes.
    if !same_key && sync.key_in_use().map_err(|e| sync_error(&e))? {
        return Err(ApiError::new(
            "key_in_use",
            "This computer already uploaded meetings with its own key, so it keeps that key.",
        ));
    }

    // Test connection, once, before anything here changes.
    let url_style = sync
        .test_secret(&wanted, secret)
        .map_err(|e| ApiError::new("test", e.message))?;
    let tested = voice_sync::SyncConfig {
        url_style,
        ..wanted
    };
    // `storage_sync` as it will be: the fields, the URL style that worked, the passed test and
    // the switch.
    let mut next = fields;
    next["urlStyle"] = json!(url_style.as_str());
    next["tested"] = json!(tested.fingerprint());
    next["enabled"] = json!(true);

    let before = core.config().extra.get(crate::sync::SYNC_KEY).cloned();
    sync.begin_apply(&json!({ "storageSync": before, "next": next }))
        .map_err(failed)?;
    let step = |name: &str| voice_sync::stops::reached(name).map_err(failed);
    let applied = (|| {
        step("apply:journal")?;
        // The secret before the key: a key that came in always has its secret with it.
        {
            let _secret = lock(&core.sync_rt.secret);
            sync.save_secret(secret)
                .map_err(|e| ApiError::new("secret", e.message))?;
        }
        step("apply:secret")?;
        if !same_key {
            let imported = {
                let _key = lock(&core.sync_rt.key);
                sync.import_key(code)
            };
            imported.map_err(|e| match e.kind {
                voice_sync::SyncErrorKind::KeyInUse => ApiError::new("key_in_use", e.message),
                _ => ApiError::new("failed", e.message),
            })?;
        }
        step("apply:key")?;
        {
            let _secret = lock(&core.sync_rt.secret);
            core.commit(|cfg| {
                cfg.extra.insert(crate::sync::SYNC_KEY.into(), next.clone());
                Ok(())
            })
            .map_err(|e| ApiError::new("failed", e.message))?;
        }
        step("apply:config")?;
        // Uploads start only now, with the key, the secret and the bucket together.
        sync.finish_apply().map_err(failed)
    })();
    match applied {
        Ok(()) => {
            log::info!("sync: uses the bucket of another computer now");
            core.settings_changed();
            Ok(())
        }
        Err(error) => {
            log::warn!(
                "sync: the bucket of another computer wasn't used: {}",
                error.message
            );
            if let Err(e) = put_back(core, sync) {
                log::warn!(
                    "sync: what was there isn't put back yet, the next try or start does: {}",
                    e.message
                );
            }
            Err(error)
        }
    }
}

/// Puts back what [`sync_settings_set`] found, from its journal: the key and the secret, then
/// `storage_sync`, and only then does the journal go and sync start again. A step that fails
/// leaves the journal, and uploads off, for the next try or start.
fn put_back(core: &Arc<Core>, sync: &voice_sync::BucketSync) -> Result<(), ApiError> {
    let failed = |e: voice_sync::SyncError| ApiError::new("failed", e.message);
    let Some(note) = sync.unfinished_apply().map_err(failed)? else {
        return sync.finish_apply().map_err(failed);
    };
    let kept = {
        // The secret before the key, as everywhere: a passed test commits under the secret and
        // then takes the key to configure sync.
        let _secret = lock(&core.sync_rt.secret);
        let _key = lock(&core.sync_rt.key);
        sync.roll_back_apply()
    }
    .map_err(failed)?;
    let _secret = lock(&core.sync_rt.secret);
    let committed = core.commit(|cfg| {
        restore_sync_value(cfg, &note, kept);
        Ok(())
    });
    core.settings_changed();
    committed?;
    voice_sync::stops::reached("rollback:config").map_err(failed)?;
    sync.finish_apply().map_err(failed)
}

/// `storage_sync` as the journal's note has it: as it was, or as the apply made it when its key
/// stays.
fn restore_sync_value(cfg: &mut Config, note: &Value, kept: bool) {
    let value = &note[if kept { "next" } else { "storageSync" }];
    if value.is_null() {
        cfg.extra.remove(crate::sync::SYNC_KEY);
    } else {
        cfg.extra
            .insert(crate::sync::SYNC_KEY.into(), value.clone());
    }
}

/// At start, before sync runs: an apply of another computer's settings that Voice stopped in the
/// middle of is rolled back as [`put_back`] does. Until that works, uploads stay off.
pub(crate) fn recover_sync_apply(
    cfg: &mut Config,
    sync: &voice_sync::BucketSync,
    data_dir: &std::path::Path,
) {
    let note = match sync.unfinished_apply() {
        Ok(Some(note)) => note,
        Ok(None) => {
            if let Err(e) = sync.finish_apply() {
                log::warn!("sync: {}", e.message);
            }
            return;
        }
        Err(e) => {
            log::error!("sync: {}; uploads stay off", e.message);
            return;
        }
    };
    log::warn!(
        "sync: Voice stopped while it took another computer's bucket; putting back what was there"
    );
    let kept = match sync.roll_back_apply() {
        Ok(kept) => kept,
        Err(e) => {
            log::error!(
                "sync: the earlier key and secret weren't put back, uploads stay off: {}",
                e.message
            );
            return;
        }
    };
    let mut restored = cfg.clone();
    restore_sync_value(&mut restored, &note, kept);
    if let Err(e) = restored.save(data_dir) {
        log::error!("sync: config.json wasn't saved while rolling back, uploads stay off: {e}");
        return;
    }
    *cfg = restored;
    if let Err(e) = sync.finish_apply() {
        log::error!("sync: {}; uploads stay off", e.message);
    }
}

pub fn list_models(core: &Arc<Core>, request: Value) -> Result<Vec<String>, ApiError> {
    let text = |name: &str| {
        request[name]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_string()
    };
    let target = text("target");
    let cfg = core.config();
    let (activity, purpose) = match target.as_str() {
        "transcription" => (Activity::Audio, Purpose::Dictation),
        "meetings" => (Activity::Audio, Purpose::Meetings),
        "rewriting" => (Activity::Rewrite, Purpose::Rewrite),
        _ => return Err(invalid("target is transcription, rewriting or meetings.")),
    };
    let provider = normalize_provider(&text("provider"), "");
    if provider == "orukeet" {
        return Ok(vec![ORUKEET_MODEL_ID.to_string()]);
    }
    let endpoint = text("endpoint");
    if endpoint.is_empty() {
        return Err(ApiError::new("config", "Choose an endpoint first."));
    }
    // `null`: the key the form's feature sends, for its saved provider at its saved server, else
    // the provider's key from Settings > API keys when the endpoint is one of its own hosts, else
    // none. A model list never takes a key to an unsaved endpoint it doesn't belong to.
    let api_key = match &request["apiKey"] {
        Value::String(key) => key.trim().to_string(),
        _ if cfg.provider_of(purpose) == provider
            && endpoint_origin(cfg.endpoint_of(purpose)) == endpoint_origin(&endpoint) =>
        {
            cfg.key_of(purpose).to_string()
        }
        _ => cfg.key_for(&provider, &endpoint),
    };
    let provider_cfg = ProviderConfig {
        provider,
        api_key,
        endpoint,
        model: String::new(),
        timeout: MODELS_TIMEOUT,
        purpose,
    };
    let mut models = core
        .svc
        .speech
        .list_models(activity, &provider_cfg)
        .map_err(|e| provider_error(&e))?;
    models.sort_by_key(|m| m.to_lowercase());
    models.dedup();
    Ok(models)
}

pub fn model(core: &Arc<Core>, id: &str, action: &str) -> Result<(), ApiError> {
    let model =
        Model::parse(id).ok_or_else(|| ApiError::new("not_found", format!("No model {id:?}.")))?;
    match action {
        "download" => download(core, model),
        "cancel" => {
            if let Some(download) = lock(&core.settings.downloads).get(&model) {
                download.cancel.store(true, Ordering::SeqCst);
            }
            Ok(())
        }
        "remove" => remove(core, model),
        _ => Err(invalid("action is download, cancel or remove.")),
    }
}

fn download(core: &Arc<Core>, model: Model) -> Result<(), ApiError> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut downloads = lock(&core.settings.downloads);
        let entry = downloads.entry(model).or_default();
        if entry.running {
            return Ok(());
        }
        *entry = Download {
            stage: Some("downloading"),
            percent: Some(0),
            error: None,
            cancel: Arc::clone(&cancel),
            running: true,
        };
    }
    core.settings_changed();
    let core = Arc::clone(core);
    thread::Builder::new()
        .name("model-download".into())
        .spawn(move || {
            let cfg = core.config();
            let registry = core.registry(&cfg);
            let spec = model.spec();
            let mut progress = |p: local::Progress| {
                let stage = match p.stage {
                    Stage::Downloading => "downloading",
                    Stage::Verifying => "verifying",
                    Stage::Extracting => "extracting",
                    Stage::Installed => "installed",
                };
                let percent = p
                    .total
                    .filter(|t| *t > 0)
                    .map(|t| (p.done.min(t) * 100) / t);
                let changed = {
                    let mut downloads = lock(&core.settings.downloads);
                    let entry = downloads.entry(model).or_default();
                    let changed = entry.stage != Some(stage);
                    entry.stage = Some(stage);
                    entry.percent = percent;
                    changed
                };
                let mut last = lock(&core.settings.last_progress);
                if changed || last.is_none_or(|at| at.elapsed() >= PROGRESS_INTERVAL) {
                    *last = Some(Instant::now());
                    drop(last);
                    core.settings_changed();
                }
            };
            let result = core
                .svc
                .speech
                .download(&registry, &spec, &mut progress, &cancel);
            {
                let mut downloads = lock(&core.settings.downloads);
                let entry = downloads.entry(model).or_default();
                entry.running = false;
                entry.stage = None;
                entry.percent = None;
                entry.error = match result {
                    Ok(_) => None,
                    Err(e) if e.kind == ModelErrorKind::Cancelled => None,
                    Err(e) => Some(e.message),
                };
            }
            let cfg = core.config();
            core.svc
                .speech
                .local_configure(core.registry(&cfg), cfg.idle_timeout());
            core.settings_changed();
        })
        .map_err(|e| ApiError::new("failed", e.to_string()))?;
    Ok(())
}

fn remove(core: &Arc<Core>, model: Model) -> Result<(), ApiError> {
    let cfg = core.config();
    let registry = core.registry(&cfg);
    let spec = model.spec();
    let Some(located) = registry.locate(&spec) else {
        return Err(ApiError::new(
            "not_removable",
            "There is no download to remove.",
        ));
    };
    if !located.removable() {
        // Decision 13: Voice never removes anything in Ownkey's folder or a folder the user chose.
        let message = match located.location {
            Location::Ownkey => "This model belongs to Ownkey. Remove it in Ownkey.",
            _ => "This model is in the folder you chose. Voice doesn't remove it.",
        };
        return Err(ApiError::new("not_removable", message));
    }
    let splitting = core
        .meetings
        .control()
        .is_some_and(|control| control.split.running());
    if model == Model::Nemotron && (labelling_with_nemotron(&core.meetings.labels()) || splitting) {
        return Err(ApiError::new(
            "busy",
            "A meeting is labelling speakers with this model.",
        ));
    }
    if model == Model::Orukeet {
        core.svc.speech.local_unload();
    }
    registry
        .remove(&spec)
        .map_err(|e| ApiError::new("failed", e.message))?;
    core.settings_changed();
    Ok(())
}

pub fn set_folder(core: &Arc<Core>, purpose: &str, path: PathBuf) -> Result<(), ApiError> {
    match purpose {
        "models" => core.commit(|cfg| {
            cfg.local_model_directory = path.display().to_string();
            Ok(())
        }),
        // Meetings live in the data folder (voice/RECORDING.md); voice-meetings opens them there.
        "recordings" => Err(invalid(
            "Meetings are kept in Voice's data folder in this version.",
        )),
        _ => Err(invalid("purpose is models or recordings.")),
    }
}

pub fn clean_preview(core: &Arc<Core>, preview: Value) -> Result<String, ApiError> {
    let text = preview["text"]
        .as_str()
        .ok_or_else(|| invalid("text is a string."))?;
    let languages = keys::filler_languages(&preview["languages"])?;
    let cfg = core.config();
    Ok(cleanup::clean(
        text,
        &CleanupConfig {
            remove_fillers: preview["enabled"].as_bool().unwrap_or(true),
            filler_languages: languages,
            custom_fillers: preview["custom"].as_str().unwrap_or_default().to_string(),
            corrections: cfg.corrections.clone(),
        },
    ))
}

/// Checks now, also when the daily check is off, because the user asked.
pub fn check_updates(core: &Arc<Core>) -> Value {
    *lock(&core.settings.updates) = ("checking".into(), None);
    core.settings_changed();
    let result = core.svc.updates.check(&core.opts.version);
    let next = match result {
        Ok(Some(version)) => ("available".to_string(), Some(version)),
        Ok(None) => ("upToDate".to_string(), None),
        Err(_) => ("failed".to_string(), None),
    };
    *lock(&core.settings.updates) = next.clone();
    core.settings_changed();
    json!({ "state": next.0, "version": next.1 })
}

/// How often the scheduler asks whether the daily check is due.
const UPDATE_SCHEDULE: Duration = Duration::from_secs(60);

/// The opt-in daily check: nothing touches the network unless `updates.check` is on. The last
/// check is kept in memory, so a new start checks once and then daily.
pub fn schedule_updates(core: std::sync::Weak<Core>) {
    let mut last: Option<u64> = None;
    loop {
        let deadline = Instant::now() + UPDATE_SCHEDULE;
        while Instant::now() < deadline {
            thread::sleep(Duration::from_millis(250));
            match core.upgrade() {
                Some(core) if !core.shutting_down() => {}
                _ => return,
            }
        }
        let Some(core) = core.upgrade() else {
            return;
        };
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        if voice_core::update::is_due(&core.config(), last, now) {
            last = Some(now);
            check_updates(&core);
        }
    }
}

pub fn new_token(core: &Arc<Core>) -> Result<(), ApiError> {
    let bridge = core
        .meetings
        .bridge
        .as_ref()
        .ok_or_else(|| ApiError::new("failed", "The bridge for Rukoo isn't running."))?;
    bridge
        .new_token()
        .map_err(|e| ApiError::new("failed", format!("The bridge couldn't restart: {e}")))?;
    core.settings_changed();
    Ok(())
}

pub fn import_ownkey(core: &Arc<Core>) -> Result<Value, ApiError> {
    if core.opts.dev_mode {
        return Err(ApiError::new(
            "dev_mode",
            "A development copy imports Ownkey's settings only with --import-ownkey <copy>.",
        ));
    }
    let path = core
        .svc
        .ownkey_config
        .clone()
        .ok_or_else(|| ApiError::new("not_found", "Ownkey's settings weren't found."))?;
    ownkey::import_into(core, &path)
}

pub fn folder_path(core: &Core, folder: Folder) -> Option<PathBuf> {
    let data = &core.opts.data_dir;
    Some(match folder {
        Folder::Logs => voice_core::paths::logs_dir(data),
        Folder::Recordings => core.meetings.library().root().to_path_buf(),
        Folder::Bridge => core
            .meetings
            .bridge
            .as_ref()?
            .discovery_path()
            .parent()?
            .to_path_buf(),
        Folder::Models => {
            let cfg = core.config();
            let chosen = cfg.local_model_directory.trim();
            if chosen.is_empty() {
                voice_core::paths::models_dir(data)
            } else {
                PathBuf::from(chosen)
            }
        }
    })
}

/// The consent object for the page. `mode` says whether the agreement covers recorded windows
/// or a stream; one doesn't cover the other.
pub fn consent_view(consent: Option<&Consent>) -> Value {
    consent.map_or(
        Value::Null,
        |c| json!({"provider": c.provider, "host": c.host, "mode": c.mode}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(mode: &str, state: LabelState) -> (String, LabelStatus) {
        (
            "m-20261102-101500-1a2b".into(),
            LabelStatus {
                mode: mode.into(),
                state,
                reason: None,
                epoch: 1,
                speakers: 2,
                settled_ms: Some(1000),
                worker_pid: None,
            },
        )
    }

    #[test]
    fn nemotron_can_be_removed_only_while_no_meeting_labels_with_it() {
        assert!(!labelling_with_nemotron(&[]));
        for state in [
            LabelState::Starting,
            LabelState::Matching,
            LabelState::Listening,
            LabelState::CatchingUp,
            LabelState::Restarting,
        ] {
            assert!(
                labelling_with_nemotron(&[status("nemotron", state)]),
                "{state:?}"
            );
        }
        for state in [LabelState::Finished, LabelState::Failed, LabelState::Off] {
            assert!(
                !labelling_with_nemotron(&[status("nemotron", state)]),
                "{state:?}"
            );
        }
        // Mistral's stream and pyannoteAI's don't use the model.
        assert!(!labelling_with_nemotron(&[status(
            "mistral",
            LabelState::Listening
        )]));
        assert!(!labelling_with_nemotron(&[status(
            "pyannote",
            LabelState::Listening
        )]));
        assert!(labelling_with_nemotron(&[
            status("nemotron", LabelState::Finished),
            status("nemotron", LabelState::Restarting),
        ]));
    }

    const PYANNOTE_KEY: &str = "pk-test-0123456789";

    /// Saved settings with pyannoteAI chosen, a key and live labels as `live`, no agreement.
    fn with_pyannote(live: bool) -> Config {
        let mut cfg = Config::defaults(true);
        cfg.switch_diarization_provider(diarization::PYANNOTE);
        cfg.meetings_diarization_api_key = PYANNOTE_KEY.into();
        cfg.meetings_live_speakers = live;
        cfg
    }

    /// Saved settings with Nemotron chosen and live labels as `live`.
    fn with_nemotron(live: bool) -> Config {
        let mut cfg = Config::defaults(true);
        cfg.switch_diarization_provider(diarization::NEMOTRON);
        cfg.meetings_live_speakers = live;
        cfg
    }

    /// `form` saved over `cfg` as one change, as `core.commit` applies it.
    fn saved(mut cfg: Config, form: Value) -> Config {
        DiarizationSave::parse(&form).unwrap().apply(&mut cfg);
        cfg
    }

    fn pyannote_form(live: Value, consent: Value) -> Value {
        json!({
            "target": "diarization", "provider": "pyannote", "endpoint": "", "model": "",
            "apiKey": PYANNOTE_KEY, "consent": consent, "liveSpeakers": live
        })
    }

    fn agreement(cfg: &Config) -> Option<ConsentMode> {
        cfg.meetings_diarization_consent.as_ref().map(|c| c.mode)
    }

    #[test]
    fn live_labels_switched_on_with_nemotron_save_with_the_provider() {
        let cfg = saved(
            with_pyannote(false),
            json!({"target": "diarization", "provider": "nemotron", "apiKey": null,
                   "consent": null, "liveSpeakers": true}),
        );
        assert_eq!(cfg.meetings_diarization_provider, diarization::NEMOTRON);
        assert!(cfg.meetings_live_speakers);
        assert!(cfg.meetings_diarization_api_key.is_empty());
        assert_eq!(cfg.meetings_diarization_consent, None);
    }

    #[test]
    fn an_agreement_saved_with_the_live_switch_asks_for_what_that_switch_needs() {
        // Live labels off in the same Save: uploads only, never the stream.
        let cfg = saved(
            with_nemotron(true),
            pyannote_form(json!(false), json!(true)),
        );
        assert_eq!(cfg.meetings_diarization_provider, diarization::PYANNOTE);
        assert!(!cfg.meetings_live_speakers);
        assert_eq!(agreement(&cfg), Some(ConsentMode::Batch));
        assert_eq!(
            cfg.meetings_diarization_consent.as_ref().unwrap().host,
            "api.pyannote.ai"
        );

        // Live labels on in the same Save: streaming the call while meetings record.
        let cfg = saved(
            with_nemotron(false),
            pyannote_form(json!(true), json!(true)),
        );
        assert!(cfg.meetings_live_speakers);
        assert_eq!(agreement(&cfg), Some(ConsentMode::Stream));
    }

    #[test]
    fn a_save_without_the_live_switch_keeps_it() {
        for live in [false, true] {
            for form in [
                pyannote_form(Value::Null, json!(true)),
                json!({"target": "diarization", "provider": "pyannote", "endpoint": "",
                       "model": "", "apiKey": PYANNOTE_KEY, "consent": true}),
            ] {
                let cfg = saved(with_nemotron(live), form);
                assert_eq!(cfg.meetings_live_speakers, live);
                // The agreement follows the switch as it stays.
                let mode = if live {
                    ConsentMode::Stream
                } else {
                    ConsentMode::Batch
                };
                assert_eq!(agreement(&cfg), Some(mode));
            }
            let cfg = saved(
                with_pyannote(live),
                json!({"target": "diarization", "provider": "nemotron", "apiKey": null,
                       "consent": null}),
            );
            assert_eq!(cfg.meetings_live_speakers, live);
        }
    }

    /// A parsed Save never prints its API key, so a log line or a failed assertion can't leak it.
    #[test]
    fn a_diarization_save_s_debug_hides_the_key() {
        let save = DiarizationSave::parse(&pyannote_form(json!(false), json!(true))).unwrap();
        let text = format!("{save:?}");
        assert!(!text.contains(PYANNOTE_KEY), "{text}");
        assert!(text.contains("<redacted>"), "{text}");
        assert!(text.contains("pyannote"), "{text}");
        let pretty = format!("{save:#?}");
        assert!(!pretty.contains(PYANNOTE_KEY), "{pretty}");

        // `null` keeps the stored key, and an empty key shows as empty.
        let kept = DiarizationSave::parse(&json!({"target": "diarization", "provider": "nemotron",
            "apiKey": null, "consent": null}))
        .unwrap();
        assert!(format!("{kept:?}").contains("api_key: None"));
        let empty =
            DiarizationSave::parse(&json!({"target": "diarization", "provider": "nemotron",
            "apiKey": "  ", "consent": null}))
            .unwrap();
        assert!(format!("{empty:?}").contains("api_key: Some(\"\")"));
    }

    #[test]
    fn the_live_switch_is_true_false_or_null() {
        for live in [json!("true"), json!(1), json!([]), json!({})] {
            let error = DiarizationSave::parse(&pyannote_form(live.clone(), json!(true)))
                .expect_err("refused");
            assert_eq!(error.code, "invalid_value", "{live}");
            assert_eq!(error.message, "liveSpeakers is true, false or null.");
        }
    }

    #[test]
    fn the_diarization_providers_are_nemotron_then_pyannote() {
        let providers = providers();
        assert_eq!(
            providers["diarization"],
            json!([
                { "id": "nemotron", "local": true, "endpoint": "", "models": [], "defaultModel": "", "liveModel": null },
                {
                    "id": "pyannote", "local": false, "endpoint": "https://api.pyannote.ai/v1",
                    "models": ["precision-3", "precision-2", "community-1"],
                    "defaultModel": "precision-3", "liveModel": "live-1"
                }
            ])
        );
    }

    #[test]
    fn consent_shows_its_mode() {
        let consent = Consent {
            provider: "mistral".into(),
            host: "api.mistral.ai".into(),
            mode: voice_core::config::ConsentMode::Stream,
        };
        assert_eq!(
            consent_view(Some(&consent)),
            json!({"provider": "mistral", "host": "api.mistral.ai", "mode": "stream"})
        );
        assert_eq!(consent_view(None), Value::Null);
    }
}
