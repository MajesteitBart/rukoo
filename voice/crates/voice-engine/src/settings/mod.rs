//! Settings as voice/ui/API.md defines it: the `SettingsState` JSON and every `settings_*` command on `Config`.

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
    provider_form_problem, Config, Consent, ConsentMode, DEFAULT_AUDIO_MODEL, DEFAULT_REWRITE_MODEL,
    DIARIZATION_PROVIDERS, LANGUAGES,
};
use voice_core::consent::ConsentState;
use voice_core::local::{self, LocalState, Location, ModelErrorKind, ModelSpec, Stage};
use voice_core::providers::stream::{has_built_in_diarization, REALTIME_MODEL_PREFIX};
use voice_core::providers::{
    endpoint_host, endpoint_origin, key_hosts, normalize_provider, provider_endpoints, provider_requires_key,
    shared_key_applies, shares_key, Activity, ProviderConfig, Purpose, AUDIO_PROVIDER_IDS, MODELS_TIMEOUT,
    ORUKEET_MODEL_ID, REWRITE_PROVIDER_IDS, SHARED_KEY_PROVIDER_IDS,
};
use voice_core::speakers::pyannote::{
    normalize_endpoint, PyannoteConfig, DEFAULT_PYANNOTE_ENDPOINT, DEFAULT_PYANNOTE_MODEL, PYANNOTE_LIVE_MODEL,
    PYANNOTE_MODELS,
};
use voice_core::speakers::{cpu_features, Unavailable};
use voice_core::{ErrorKind, ProviderError};
use voice_meetings::{LabelState, LabelStatus};
use voice_sync::{BucketSync, SyncConfig, SyncError, SyncErrorKind, Zeroizing};

use crate::api::{ApiError, Folder, Locale, Theme};
use crate::engine::{lock, Core};
use crate::meetings::diarization;

/// Download progress goes out at most ten times a second (API.md).
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
/// Folder sizes and Ownkey's files and process are read this often.
const SLOW_REFRESH: Duration = Duration::from_secs(10);
const SECRET_MAX_CHARS: usize = 1024;
/// The recovery code leaves the clipboard after this long, unless the user copied something else.
const KEY_COPY_CLEAR: Duration = Duration::from_secs(60);
/// How often the scheduler asks whether the daily check is due.
const UPDATE_SCHEDULE: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Model {
    Orukeet,
    Nemotron,
}

impl Model {
    fn id(self) -> &'static str {
        ["orukeet", "nemotron"][self as usize]
    }

    fn spec(self) -> ModelSpec {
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
        let updates = Mutex::new(("idle".into(), None));
        SettingsRuntime { updates, start_page: Mutex::new(start_page), ..SettingsRuntime::default() }
    }

    /// The page Settings opens at, once: the import after the first start, or API keys after a dictation
    /// that had no key.
    pub fn take_start_page(&self) -> Option<String> {
        lock(&self.start_page).take()
    }

    /// Settings opens at `page` the next time it opens without one of its own, unless a page already
    /// waits, such as the import after the first start.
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

fn ensure(ok: bool, error: impl FnOnce() -> ApiError) -> Result<(), ApiError> {
    ok.then_some(()).ok_or_else(error)
}

/// [`Core::commit`] for a change that can't fail.
fn commit(core: &Core, change: impl FnOnce(&mut Config)) -> Result<(), ApiError> {
    core.commit(|cfg| {
        change(cfg);
        Ok(())
    })
}

fn locked<T>(mutex: &Mutex<()>, f: impl FnOnce() -> T) -> T {
    let _guard = lock(mutex);
    f()
}

fn text(form: &Value, name: &str) -> String {
    form[name].as_str().unwrap_or_default().trim().to_string()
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

/// The whole `SettingsState`. TCC is read only when `read_permissions`: on macOS 27 a preflight alone lists the app.
pub fn state(core: &Core, read_permissions: bool) -> Value {
    let cfg = core.config();
    let looks = core.looks();
    let start_at_login = !core.opts.dev_mode && core.svc.autostart.is_on();
    let slow = slow(core);
    let (update_state, update_version) = lock(&core.settings.updates).clone();
    let sync = crate::sync::sync_view(core);
    let secret_saved = core.sync.as_ref().is_some_and(|s| s.secret_saved());
    let screen = &core.meetings.screen;
    let clips = clip_folder(core, &cfg);
    #[cfg(not(target_os = "macos"))]
    let _ = read_permissions;
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut state = json!({
        "seq": core.settings_seq.load(Ordering::SeqCst), "version": core.opts.version, "devMode": core.opts.dev_mode,
        "platform": if cfg!(windows) { "windows" } else if cfg!(target_os = "macos") { "macos" } else { "linux" },
        // Bucket sync's Settings show where its store opened on a platform that keeps the secret safe.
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
            "usedBytes": slow.used_bytes, "cacheBytes": slow.cache_bytes,
            "freeBytes": core.svc.system.free_bytes(core.meetings.library().root()).unwrap_or(0),
        },
        // What `rukoo-voice-screen probe` found: `null` until it answered.
        "screen": screen.capabilities().map_or(Value::Null, |caps| json!({
            "available": screen.available(), "hardwareEncoder": caps.hardware_encoder.map(|e| e.name),
            "ocr": caps.ocr, "monitors": caps.monitors.len(),
        })),
        "rolling": rolling_view(core, clips),
        "updates": { "state": update_state, "version": update_version },
        "ownkey": ownkey::state(core, &cfg, &slow.ownkey_keys, slow.ownkey_found, slow.ownkey_running),
        "sync": sync,
    });
    #[cfg(target_os = "macos")]
    {
        state["permissions"] = read_permissions
            .then(|| crate::permissions::view_learning(&*core.svc.permissions, core.system_audio_learned()))
            .flatten()
            .unwrap_or(Value::Null);
        // The last meeting's call track, in every state, also one built while Settings is closed (voice/ui/API.md).
        state["callSound"] = core.call_sound_view();
    }
    state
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

/// voice-core's registry in Ownkey's order (ownkey-providers.md 2), then the diarization providers, Nemotron first.
/// `defaultModel` is the model a form fills in for the provider where Voice ships one (Mistral's, Voice's own
/// defaults); `keys` lists the providers whose key is entered once, in Settings > API keys, and `keyHosts` the
/// HTTPS hosts each such key may go to.
pub fn providers() -> Value {
    let audio = AUDIO_PROVIDER_IDS.map(|id| {
        // A realtime model streams meetings.
        let prefix = (id == "mistral").then_some(REALTIME_MODEL_PREFIX);
        let model = (id == "mistral").then_some(DEFAULT_AUDIO_MODEL);
        let endpoints = provider_endpoints(id, Activity::Audio);
        json!({ "id": id, "endpoints": endpoints, "streamingPrefix": prefix, "defaultModel": model })
    });
    let rewrite = REWRITE_PROVIDER_IDS.map(|id| {
        let model = (id == "mistral").then_some(DEFAULT_REWRITE_MODEL);
        json!({ "id": id, "endpoints": provider_endpoints(id, Activity::Rewrite), "defaultModel": model })
    });
    let diarization = json!([
        { "id": diarization::NEMOTRON, "local": true, "endpoint": "", "models": [], "defaultModel": "", "liveModel": null },
        {
            "id": diarization::PYANNOTE, "local": false, "endpoint": DEFAULT_PYANNOTE_ENDPOINT,
            "models": PYANNOTE_MODELS, "defaultModel": DEFAULT_PYANNOTE_MODEL, "liveModel": PYANNOTE_LIVE_MODEL,
        },
    ]);
    let hosts = SHARED_KEY_PROVIDER_IDS.map(|id| (id.to_string(), json!(key_hosts(id))));
    let hosts: serde_json::Map<String, Value> = hosts.into_iter().collect();
    json!({ "audio": audio, "rewrite": rewrite, "diarization": diarization, "keys": SHARED_KEY_PROVIDER_IDS, "keyHosts": hosts })
}

/// Settings > Speaker labels (voice/ui/API.md, `SpeakersState`).
fn speakers_state(core: &Core, cfg: &Config) -> Value {
    let audio = cfg.meeting_audio();
    let built_in = has_built_in_diarization(&audio);
    let cloud = cfg.diarization_config().is_cloud();
    let availability = core.svc.speech.speaker_availability();
    let post = diarization::post_meeting(cfg, &availability);
    let local_supported =
        !matches!(availability, Err(Unavailable::Platform | Unavailable::Cpu { .. } | Unavailable::NotPublished));
    // What Error details shows of Nemotron, wherever it diarizes: live or after the meeting.
    let (detail, missing) = match (&availability, cloud) {
        (Err(Unavailable::Cpu { missing }), false) => (None, missing.clone()),
        (Err(Unavailable::RuntimeFailed { detail } | Unavailable::ModelDamaged { detail }), false) => {
            (Some(detail.clone()), Vec::new())
        }
        _ => (None, Vec::new()),
    };
    // A built-in stream labels the call whatever the diarization provider; it needs a key and a `stream` agreement.
    let reason: Option<&str> = if !cfg.meetings_live_speakers {
        Some("off")
    } else if built_in && audio.api_key.trim().is_empty() {
        Some("key")
    } else if built_in {
        matches!(cfg.meeting_consent(), ConsentState::Required { .. }).then_some("consent")
    } else if cloud {
        diarization::pyannote_setup(cfg, ConsentMode::Stream).err().map(|refusal| refusal.reason)
    } else {
        availability.as_ref().err().map(Unavailable::code)
    };
    let dev = core.opts.dev_mode;
    let mut live = Vec::new();
    for (meeting, s) in core.meetings.labels() {
        live.push(json!({
            "meeting": meeting, "mode": s.mode, "state": s.state, "speakers": s.speakers, "reason": s.reason,
            // For the live run, which kills the worker on purpose.
            "workerPid": s.worker_pid.filter(|_| dev),
        }));
    }
    json!({
        "engine": if built_in { "mistral" } else if cloud { diarization::PYANNOTE } else { diarization::NEMOTRON },
        "builtIn": built_in, "ready": reason.is_none(), "localSupported": local_supported,
        "reason": reason, "detail": detail, "missing": missing, "cpu": cpu_features(),
        "runtime": availability.ok().map(|info| json!({
            "location": info.location,
            "commit": info.commit.chars().take(7).collect::<String>(),
            "gpu": info.has_gpu_backend(),
        })),
        "live": live,
        "postMeetingEngine": post.engine, "postMeetingReady": post.ready(), "postMeetingReason": post.reason,
        "consent": diarization::consent_view(cfg, diarization::live_mode(cfg)),
        "batchConsent": diarization::consent_view(cfg, ConsentMode::Batch),
    })
}

/// Whether a meeting labels speakers with Nemotron now, or again after a worker restart (Mistral and pyannoteAI don't).
fn labelling_with_nemotron(live: &[(String, LabelStatus)]) -> bool {
    live.iter().any(|(_, s)| {
        s.mode != "mistral"
            && s.mode != diarization::PYANNOTE
            && !matches!(s.state, LabelState::Finished | LabelState::Failed | LabelState::Off)
    })
}

fn dictation_status(core: &Core, cfg: &Config) -> &'static str {
    let audio = cfg.dictation_audio();
    let local = audio.provider == "orukeet";
    if local && core.registry(cfg).locate(&ModelSpec::orukeet()).is_none() {
        "modelMissing"
    } else if local && core.svc.speech.local_status().state == LocalState::Loading {
        "loadingModel"
    } else if !local && provider_requires_key(&audio.provider, &audio.endpoint) && audio.api_key.trim().is_empty() {
        "noKey"
    } else if core.dictation.mic_error().is_some() {
        "noMic"
    } else {
        "ready"
    }
}

fn rukoo(core: &Core) -> Value {
    let bridge = core.meetings.bridge.as_ref();
    let info = bridge.map(|b| b.rukoo()).unwrap_or_default();
    json!({
        "state": if info.state.is_empty() { "notRunning" } else { info.state },
        "clientVersion": info.client_version, "protocol": info.protocol, "port": bridge.and_then(|b| b.port()),
        "discoveryPath": bridge.map(|b| b.discovery_path().display().to_string()),
        "behind": info.behind,
    })
}

fn model_state(core: &Core, cfg: &Config, model: Model) -> Value {
    let spec = model.spec();
    let located = core.registry(cfg).locate(&spec);
    let downloads = lock(&core.settings.downloads);
    let download = downloads.get(&model);
    let active_status =
        (model == Model::Orukeet && cfg.audio_provider == "orukeet").then(|| core.svc.speech.local_status());
    let stage = match download.and_then(|d| d.stage) {
        Some(stage) => stage,
        None if located.is_some() => "installed",
        None if download.is_some_and(|d| d.error.is_some()) => "failed",
        None => "missing",
    };
    let error = download.and_then(|d| d.error.clone()).or_else(|| active_status.as_ref().and_then(|s| s.error.clone()));
    json!({
        "id": model.id(),
        "name": if model == Model::Orukeet { "Orukeet" } else { spec.label.as_str() },
        "sizeBytes": spec.archive.as_ref().map_or_else(|| spec.extracted_size(), |a| a.size),
        "stage": stage, "percent": download.and_then(|d| d.percent),
        "location": located.as_ref().map(|l| match l.location {
            Location::Custom => "folder", Location::Ownkey => "ownkey", Location::Voice => "voice",
        }),
        "path": located.as_ref().map(|l| l.dir.display().to_string()),
        "removable": located.as_ref().is_some_and(local::Located::removable),
        "active": active_status.map(|s| match s.state {
            LocalState::Unloaded => "unloaded", LocalState::Loading => "loading",
            LocalState::Loaded => "loaded", LocalState::Error => "error",
        }),
        "error": error,
    })
}

pub fn set(core: &Arc<Core>, key: &str, value: Value) -> Result<(), ApiError> {
    if key != "dictation.startAtLogin" {
        return core.commit(|cfg| keys::set(cfg, key, value));
    }
    ensure(!core.opts.dev_mode, || ApiError::new("dev_mode", "A development copy never starts at login."))?;
    let on = value.as_bool().ok_or_else(|| invalid("Start at login takes true or false."))?;
    core.svc.autostart.set(on).map_err(|e| ApiError::new("failed", e))?;
    core.settings_changed();
    Ok(())
}

/// Parse and apply a provider form independently of the host's persistence and model loader.
pub fn apply_provider_form(cfg: &mut Config, save: &Value) -> Result<(), ApiError> {
    let (_, apply) = provider_form(save)?;
    apply(cfg);
    Ok(())
}

/// A local dictation model must load before its settings can become active.
pub fn save_provider(core: &Arc<Core>, save: Value) -> Result<(), ApiError> {
    let (load_local, apply) = provider_form(&save)?;
    if load_local {
        let mut next = (*core.config()).clone();
        apply(&mut next);
        core.svc.speech.local_load(core.registry(&next)).map_err(|e| provider_error(&e))?;
    }
    commit(core, apply)
}

type ApplyForm = Box<dyn Fn(&mut Config)>;

/// A checked form: whether a local model loads first, and only its fields, so a change saved meanwhile stays.
fn provider_form(save: &Value) -> Result<(bool, ApplyForm), ApiError> {
    let target = text(save, "target");
    let (purpose, allowed): (Purpose, &[&str]) = match target.as_str() {
        "diarization" => return Ok((false, diarization_form(save)?)),
        "transcription" => (Purpose::Dictation, &AUDIO_PROVIDER_IDS),
        "meetings" => (Purpose::Meetings, &AUDIO_PROVIDER_IDS),
        "rewriting" => (Purpose::Rewrite, &REWRITE_PROVIDER_IDS),
        _ => return Err(invalid("target is transcription, rewriting, meetings or diarization.")),
    };
    let provider = normalize_provider(&text(save, "provider"), "");
    ensure(allowed.contains(&provider.as_str()), || invalid(format!("{provider:?} isn't offered here.")))?;
    let local = provider == "orukeet";
    let (endpoint, model) = if local {
        (String::new(), ORUKEET_MODEL_ID.to_string())
    } else {
        (text(save, "endpoint"), text(save, "model"))
    };
    if let Some(problem) = provider_form_problem(purpose, &provider, &endpoint, &model) {
        return Err(ApiError::new("need_endpoint_model", problem));
    }
    // A realtime model only streams, and only meetings stream.
    ensure(purpose == Purpose::Meetings || !model.starts_with(REALTIME_MODEL_PREFIX), || {
        invalid("Realtime models work for meeting transcription only.")
    })?;
    let api_key = api_key(save)?;
    let language = match save.get("language") {
        Some(Value::String(language)) if purpose == Purpose::Dictation => Some(language.trim().to_lowercase()),
        _ => None,
    };
    if let Some(language) = language.as_ref().filter(|language| !LANGUAGES.contains(&language.as_str())) {
        return Err(invalid(format!("{language:?} isn't a language Voice offers.")));
    }
    let consent = save["consent"].as_bool().unwrap_or(false);
    // A provider's key from Settings > API keys goes only to that provider's own hosts.
    let shared = !local && shared_key_applies(&provider, &endpoint);
    let apply = move |cfg: &mut Config| {
        // A key is never carried to another provider, another server, or across shared-key eligibility.
        let same = cfg.provider_of(purpose) == provider
            && endpoint_origin(cfg.endpoint_of(purpose)) == endpoint_origin(&endpoint)
            && shared_key_applies(&provider, cfg.endpoint_of(purpose)) == shared;
        let key = match &api_key {
            _ if local => String::new(),
            // A key typed for a provider's own host is its key in Settings > API keys, as settings_save_key
            // saves it, and this form sends it.
            Some(typed) if shared && !typed.is_empty() => {
                cfg.set_shared_key(&provider, typed);
                typed.clone()
            }
            // At its own host the form brings the provider's key; a feature that stays there keeps the key it
            // sends, an own key from before included.
            _ if shared && same => cfg.key_of(purpose).to_string(),
            _ if shared => cfg.key_for(&provider, &endpoint),
            // Any other server's key belongs to the form: `null` keeps it for the same provider and server.
            None if same => cfg.key_of(purpose).to_string(),
            None => String::new(),
            Some(key) => key.clone(),
        };
        match purpose {
            Purpose::Dictation => {
                cfg.audio_api_key = key;
                cfg.audio_provider_chosen = true;
                (cfg.audio_provider, cfg.audio_endpoint) = (provider.clone(), endpoint.clone());
                cfg.audio_model = model.clone();
                // Orukeet ignores the language; Ownkey saved it only for a cloud provider.
                if let Some(language) = language.clone().filter(|_| !local) {
                    cfg.language = language;
                }
            }
            Purpose::Rewrite => {
                cfg.rewrite_api_key = key;
                (cfg.rewrite_provider, cfg.rewrite_endpoint) = (provider.clone(), endpoint.clone());
                cfg.rewrite_model = model.clone();
            }
            Purpose::Meetings => {
                cfg.meetings_audio_api_key = key;
                (cfg.meetings_audio_provider, cfg.meetings_audio_endpoint) = (provider.clone(), endpoint.clone());
                cfg.meetings_audio_model = model.clone();
                cfg.meetings_transcription_consent = None;
                if consent {
                    // Stored only where Ownkey's rule asks for it: a cloud provider on another host.
                    cfg.grant_meeting_consent();
                }
            }
        }
    };
    Ok((purpose == Purpose::Dictation && local, Box::new(apply)))
}

fn api_key(save: &Value) -> Result<Option<String>, ApiError> {
    match &save["apiKey"] {
        Value::Null => Ok(None),
        Value::String(key) => Ok(Some(key.trim().to_string())),
        _ => Err(invalid("apiKey is null or a string.")),
    }
}

/// `null` (or left out) keeps what is stored: the page sends it for a checkbox the user didn't touch.
fn optional_bool(save: &Value, name: &str) -> Result<Option<bool>, ApiError> {
    match &save[name] {
        Value::Null => Ok(None),
        Value::Bool(value) => Ok(Some(*value)),
        _ => Err(invalid(format!("{name} is true, false or null."))),
    }
}

/// The diarization form; `liveSpeakers` saves in the same change, so the agreement fits the live switch saved with it.
fn diarization_form(save: &Value) -> Result<ApplyForm, ApiError> {
    let provider = text(save, "provider").to_lowercase();
    ensure(DIARIZATION_PROVIDERS.contains(&provider.as_str()), || {
        invalid(format!("{provider:?} isn't a speaker diarization provider Voice offers."))
    })?;
    let api_key = api_key(save)?;
    let consent = optional_bool(save, "consent")?;
    let live_speakers = optional_bool(save, "liveSpeakers")?;
    let cloud = provider == diarization::PYANNOTE;
    let (endpoint, model) = if cloud {
        let endpoint = normalize_endpoint(&text(save, "endpoint")).map_err(|e| invalid(e.message))?;
        let model = match text(save, "model").to_lowercase() {
            model if model.is_empty() => DEFAULT_PYANNOTE_MODEL.to_string(),
            model if PYANNOTE_MODELS.contains(&model.as_str()) => model,
            model => return Err(invalid(format!("{model:?} isn't a post-meeting model pyannoteAI offers."))),
        };
        (endpoint, model)
    } else {
        (String::new(), String::new())
    };
    Ok(Box::new(move |cfg: &mut Config| {
        // A key or an agreement sent as `null` stays only for the same provider and host.
        let same = cfg.diarization_config().is_cloud()
            && diarization::pyannote_host(&cfg.diarization_config()) == endpoint_host(&endpoint);
        let key = match &api_key {
            _ if !cloud => String::new(),
            None if same => cfg.meetings_diarization_api_key.clone(),
            None => String::new(),
            Some(key) => key.clone(),
        };
        cfg.switch_diarization_provider(&provider);
        cfg.meetings_diarization_api_key = key;
        (cfg.meetings_diarization_endpoint, cfg.meetings_diarization_model) = (endpoint.clone(), model.clone());
        if let Some(enabled) = live_speakers {
            cfg.meetings_live_speakers = enabled;
        }
        // Last: the agreement asks for streaming or uploads by the live switch this Save leaves.
        if consent == Some(true) && cloud {
            cfg.grant_diarization_consent();
        } else if consent == Some(false) || (consent.is_none() && !(cloud && same)) {
            cfg.meetings_diarization_consent = None;
        }
    }))
}

/// The longest API key Voice keeps.
const KEY_MAX_CHARS: usize = 1024;

/// The provider and key `settings_save_key` saves: a provider in `providers.keys`, and one line (it goes into
/// an HTTP header) of 1 to 1,024 characters.
pub fn checked_shared_key(provider: &str, key: &str) -> Result<(String, String), ApiError> {
    let provider = normalize_provider(provider, "");
    ensure(shares_key(&provider), || {
        invalid(format!("{provider:?} has no key in API keys; a custom server's key is saved with its form."))
    })?;
    let key = key.trim();
    let length = key.chars().count();
    ensure((1..=KEY_MAX_CHARS).contains(&length), || invalid(format!("The key is 1 to {KEY_MAX_CHARS} characters.")))?;
    ensure(!key.chars().any(char::is_control), || invalid("The key is one line of text."))?;
    Ok((provider, key.to_string()))
}

/// Saves a provider's key in Settings > API keys: every feature that sends the provider's key sends this one
/// from now on (API.md, `settings_save_key`).
pub fn save_key(core: &Arc<Core>, provider: &str, key: String) -> Result<(), ApiError> {
    let (provider, key) = checked_shared_key(provider, &key)?;
    commit(core, |cfg| {
        cfg.set_shared_key(&provider, &key);
    })
}

pub fn remove_key(core: &Arc<Core>, target: &str) -> Result<(), ApiError> {
    if target == "sync" {
        return change_secret(core, |sync| sync.remove_secret().map_err(sync_error));
    }
    core.commit(|cfg| clear_provider_key(cfg, target))
}

/// `diarization` removes pyannoteAI's key, which its form keeps for itself, and a provider in `providers.keys`
/// that provider's key for every feature. A feature (`transcription`, `rewriting`, `meetings`) drops the key it
/// sends: a custom server's key goes, and an own key from before gives way to the key in Settings > API keys.
pub fn clear_provider_key(cfg: &mut Config, target: &str) -> Result<(), ApiError> {
    match target {
        "transcription" => cfg.drop_own_key(Purpose::Dictation),
        "rewriting" => cfg.drop_own_key(Purpose::Rewrite),
        "meetings" => cfg.drop_own_key(Purpose::Meetings),
        "diarization" => cfg.meetings_diarization_api_key.clear(),
        provider if shares_key(provider) => _ = cfg.set_shared_key(provider, ""),
        _ => {
            return Err(invalid(
                "target is transcription, rewriting, meetings, diarization, sync or a provider in providers.keys.",
            ))
        }
    }
    Ok(())
}

/// `GET {endpoint}/test` for pyannoteAI, saving nothing; the saved key goes only to the saved provider's host.
pub fn test_diarization(core: &Arc<Core>, endpoint: &str, api_key: Option<String>) -> Result<Value, ApiError> {
    let endpoint = normalize_endpoint(endpoint).map_err(|e| provider_error(&e))?;
    let saved = core.config().diarization_config();
    let key = match api_key.map(|key| key.trim().to_string()) {
        Some(key) => key,
        None if saved.is_cloud() && diarization::pyannote_host(&saved) == endpoint_host(&endpoint) => saved.api_key,
        None => String::new(),
    };
    ensure(!key.trim().is_empty(), || ApiError::new("config", "Enter the API key to test."))?;
    PyannoteConfig::new(&key, &endpoint, "")
        .and_then(|setup| setup.test_connection())
        .map_err(|e| provider_error(&e))?;
    Ok(json!({ "ok": true }))
}

fn bucket_sync(core: &Core) -> Result<&Arc<BucketSync>, ApiError> {
    let missing = || ApiError::new("failed", "Bucket sync isn't available: Voice couldn't open its sync store.");
    core.sync.as_ref().ok_or_else(missing)
}

fn sync_error(error: SyncError) -> ApiError {
    crate::sync::api_error(&error)
}

fn sync_failed(error: SyncError) -> ApiError {
    ApiError::new("failed", error.message)
}

fn secret_fits(secret: &str) -> bool {
    !secret.trim().is_empty() && secret.chars().count() <= SECRET_MAX_CHARS
}

/// The key dialogs never open while a meeting records the screen, which could capture the code.
fn refuse_while_screen_records(core: &Core) -> Result<(), ApiError> {
    ensure(!core.screen_recording(), || {
        ApiError::new("recording_screen", "Stop the meeting's screen recording before you show or enter a key.")
    })
}

/// The recovery code and key id, making the key when there is none; under the key lock, so the shown key stays.
fn show_key(core: &Core, sync: &BucketSync) -> Result<(Zeroizing<String>, String), ApiError> {
    let (code, id) = locked(&core.sync_rt.key, || sync.show_key()).map_err(sync_error)?;
    Ok((Zeroizing::new(code), id))
}

/// Test connection with the saved secret; a pass stores the URL style and the fields' fingerprint in one commit.
pub fn sync_test(core: &Arc<Core>) -> Result<Value, ApiError> {
    let sync = bucket_sync(core)?;
    let bucket = SyncConfig::from_json(&crate::sync::sync_value(&core.config())).map_err(sync_error)?;
    let report = sync.test(&bucket).map_err(sync_error)?;
    let tested = SyncConfig { url_style: report.url_style, ..bucket };
    // A secret change clears the pass under this lock first, so a test of the old secret never lands after that.
    let _secret = lock(&core.sync_rt.secret);
    core.commit(|cfg| {
        // The fields or the secret may have changed while the test ran: then it tested something else.
        let mut now = crate::sync::sync_value(cfg);
        let same = SyncConfig::from_json(&now)
            .is_ok_and(|current| SyncConfig { url_style: report.url_style, ..current } == tested)
            && sync.secret_generation() == report.secret_generation;
        ensure(same, || ApiError::new("failed", "The settings changed during the test. Test again."))?;
        now["urlStyle"] = json!(report.url_style.as_str());
        now["tested"] = json!(tested.fingerprint());
        cfg.extra.insert(crate::sync::SYNC_KEY.into(), now);
        Ok(())
    })?;
    Ok(json!({ "otherKeys": report.other_keys }))
}

/// Keeps the secret with DPAPI. Uploads pause until a test passes; the switch stays on, so retention keeps media.
pub fn sync_save_secret(core: &Arc<Core>, secret: String) -> Result<(), ApiError> {
    let secret = Zeroizing::new(secret);
    ensure(secret_fits(&secret), || invalid(format!("The secret is 1 to {SECRET_MAX_CHARS} characters.")))?;
    change_secret(core, |sync| {
        sync.save_secret(secret.trim())
            .map_err(|e| ApiError::new("failed", format!("Windows couldn't protect the secret: {}", e.message)))
    })
}

/// Spec D6: the passed test leaves `config.json` first, pausing uploads, and only then does the secret change.
fn change_secret(core: &Arc<Core>, change: impl FnOnce(&BucketSync) -> Result<(), ApiError>) -> Result<(), ApiError> {
    let sync = bucket_sync(core)?;
    let result = {
        // Never in the middle of an apply of another computer's settings, whose commit would turn sync on.
        let _apply = lock(&core.sync_rt.apply);
        let _secret = lock(&core.sync_rt.secret);
        commit(core, keys::untest_sync)?;
        change(sync)
    };
    // The secret changed even when nothing in config.json did.
    core.settings_changed();
    result
}

/// `show` the recovery code (making the key), mark it `saved`, `import` another computer's key, or (macOS) `retry`.
pub fn sync_key(core: &Arc<Core>, action: &str, code: Option<String>) -> Result<Value, ApiError> {
    let code = code.map(Zeroizing::new);
    let result = match action {
        "show" => {
            refuse_while_screen_records(core)?;
            let (code, id) = show_key(core, bucket_sync(core)?)?;
            json!({ "code": code.as_str(), "id": crate::sync::short_id(&id) })
        }
        "saved" => {
            bucket_sync(core)?.mark_key_saved().map_err(sync_error)?;
            Value::Null
        }
        // After the keychain refused Voice: the worker reads the key again on its own thread (`unlocking`).
        #[cfg(target_os = "macos")]
        "retry" => {
            bucket_sync(core)?.retry();
            Value::Null
        }
        "import" => {
            refuse_while_screen_records(core)?;
            let code =
                code.as_deref().map(|c| c.trim()).filter(|c| !c.is_empty()).ok_or_else(|| invalid("Paste the key."))?;
            ensure(voice_sync::recovery::decode(code).is_ok(), || invalid("That isn't a Rukoo Voice key."))?;
            let sync = bucket_sync(core)?;
            let imported = locked(&core.sync_rt.apply, || locked(&core.sync_rt.key, || sync.import_key(code)));
            let id = imported.map_err(|e| match e.kind {
                SyncErrorKind::KeyInUse => ApiError::new("key_in_use", e.message),
                SyncErrorKind::Crypto => invalid(e.message),
                _ => sync_error(e),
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

/// The recovery code on the clipboard, hidden from history and cloud clipboard, cleared after 60 s if still there.
pub fn sync_key_copy(core: &Arc<Core>) -> Result<(), ApiError> {
    let (code, _) = show_key(core, bucket_sync(core)?)?;
    let copied = core.svc.input.copy_hidden(&code);
    copied.map_err(|e| ApiError::new("failed", format!("Voice couldn't copy the key: {e}")))?;
    let input = Arc::clone(&core.svc.input);
    let _ = thread::Builder::new().name("key-clipboard".into()).spawn(move || {
        thread::sleep(KEY_COPY_CLEAR);
        let _ = input.clear_if(&code);
    });
    Ok(())
}

/// `list` the bucket's meetings that aren't on this computer, or `start` restoring them.
pub fn sync_restore(core: &Arc<Core>, action: &str) -> Result<Value, ApiError> {
    let sync = bucket_sync(core)?;
    let result = match action {
        "list" => {
            let meetings = sync.remote_meetings().map_err(sync_error)?.into_iter();
            let meetings: Vec<Value> = meetings
                .map(|m| json!({ "id": m.id, "title": m.title, "startedAt": m.started_at, "duration": m.duration_ms }))
                .collect();
            json!({ "meetings": meetings })
        }
        "start" => {
            let ids = sync.remote_meetings().map_err(sync_error)?.into_iter().map(|m| m.id).collect();
            let weak = Arc::downgrade(core);
            let on_restored = Box::new(move |id: &str| {
                // Its pipeline sends the meeting to Rukoo: the new bridge.db has none of it.
                if let Some(core) = weak.upgrade() {
                    core.follow(id);
                    core.settings.forget_storage();
                    core.settings_changed();
                }
            });
            sync.restore(ids, on_restored).map_err(sync_error)?;
            Value::Null
        }
        _ => return Err(invalid("action is list or start.")),
    };
    core.settings_changed();
    Ok(result)
}

/// `sync.settings.get` (voice/PROTOCOL.md), under the apply lock; mid-apply it answers `applying` without waiting.
pub fn sync_settings_get(core: &Arc<Core>) -> Result<Option<voice_protocol::SyncSettings>, ApiError> {
    let sync = bucket_sync(core)?;
    let applying = || ApiError::new("applying", "Voice is changing its bucket settings; ask again later.");
    let _one = match core.sync_rt.apply.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => return Err(applying()),
    };
    ensure(sync.unfinished_apply().map_err(sync_error)?.is_none(), applying)?;
    let Some(bucket) = crate::sync::sync_config(&core.config()) else { return Ok(None) };
    refuse_while_screen_records(core)?;
    let secret = sync.saved_secret().map_err(sync_error)?;
    let secret = secret.ok_or_else(|| ApiError::new("failed", "Voice has no bucket secret saved."))?;
    let key = locked(&core.sync_rt.key, || sync.current_key()).map_err(sync_error)?;
    let (code, _) = key.ok_or_else(|| ApiError::new("failed", "Voice has no encryption key yet."))?;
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

/// `sync.settings.set`: another computer's bucket, under a journal a failure or [`recover_sync_apply`] rolls back.
pub fn sync_settings_set(core: &Arc<Core>, settings: &voice_protocol::SyncSettings) -> Result<(), ApiError> {
    let sync = bucket_sync(core)?;
    let _one = lock(&core.sync_rt.apply);
    if sync.unfinished_apply().map_err(sync_failed)?.is_some() {
        let earlier = "An earlier change of the bucket settings isn't put back yet";
        put_back(core, sync).map_err(|e| ApiError::new("failed", format!("{earlier}: {}", e.message)))?;
    }
    let refused = |message: String| ApiError::new("settings", message);
    // The same checks as Settings, on a copy.
    let mut checked = (*core.config()).clone();
    for (key, value) in [
        ("storage.sync.service", &settings.service),
        ("storage.sync.endpoint", &settings.endpoint),
        ("storage.sync.region", &settings.region),
        ("storage.sync.bucket", &settings.bucket),
        ("storage.sync.prefix", &settings.prefix),
        ("storage.sync.accessKeyId", &settings.access_key_id),
        ("storage.sync.retention", &settings.retention),
    ] {
        keys::set(&mut checked, key, json!(value)).map_err(|e| refused(e.message))?;
    }
    let mut fields = crate::sync::sync_value(&checked);
    fields["urlStyle"] = json!(settings.url_style.trim());
    let wanted = SyncConfig::from_json(&fields).map_err(|e| refused(e.message))?;
    let code = settings.key.trim();
    let key = voice_sync::recovery::decode(code).map_err(|_| refused("That isn't a Rukoo Voice key.".into()))?;
    let secret = settings.secret.trim();
    ensure(secret_fits(secret), || refused(format!("The secret is 1 to {SECRET_MAX_CHARS} characters.")))?;
    let old_secret = sync.saved_secret().map_err(sync_error)?;
    let old_key = locked(&core.sync_rt.key, || sync.current_key()).map_err(sync_error)?;
    let same_key = old_key
        .as_ref()
        .and_then(|(code, _)| voice_sync::recovery::decode(code).ok())
        .is_some_and(|old| old.kid() == key.kid());
    let same_bucket = crate::sync::sync_config(&core.config())
        .is_some_and(|current| SyncConfig { url_style: current.url_style, ..wanted.clone() } == current);
    if same_key && same_bucket && old_secret.as_deref().map(String::as_str) == Some(secret) {
        return Ok(());
    }
    // A computer that uploaded with its own key keeps it (D5): refused before anything changes.
    ensure(same_key || !sync.key_in_use().map_err(sync_error)?, || {
        ApiError::new("key_in_use", "This computer already uploaded meetings with its own key, so it keeps that key.")
    })?;
    let url_style = sync.test_secret(&wanted, secret).map_err(|e| ApiError::new("test", e.message))?;
    let tested = SyncConfig { url_style, ..wanted };
    let mut next = fields;
    next["urlStyle"] = json!(url_style.as_str());
    next["tested"] = json!(tested.fingerprint());
    next["enabled"] = json!(true);
    let before = core.config().extra.get(crate::sync::SYNC_KEY).cloned();
    sync.begin_apply(&json!({ "storageSync": before, "next": next })).map_err(sync_failed)?;
    let step = |name: &str| voice_sync::stops::reached(name).map_err(sync_failed);
    let applied = (|| {
        step("apply:journal")?;
        // The secret before the key: a key that came in always has its secret with it.
        let saved = locked(&core.sync_rt.secret, || sync.save_secret(secret));
        saved.map_err(|e| ApiError::new("secret", e.message))?;
        step("apply:secret")?;
        if !same_key {
            locked(&core.sync_rt.key, || sync.import_key(code)).map_err(|e| match e.kind {
                SyncErrorKind::KeyInUse => ApiError::new("key_in_use", e.message),
                _ => ApiError::new("failed", e.message),
            })?;
        }
        step("apply:key")?;
        let committed = locked(&core.sync_rt.secret, || {
            commit(core, |cfg| {
                cfg.extra.insert(crate::sync::SYNC_KEY.into(), next.clone());
            })
        });
        committed.map_err(|e| ApiError::new("failed", e.message))?;
        step("apply:config")?;
        // Uploads start only now, with the key, the secret and the bucket together.
        sync.finish_apply().map_err(sync_failed)
    })();
    if let Err(error) = &applied {
        log::warn!("sync: the bucket of another computer wasn't used: {}", error.message);
        if let Err(e) = put_back(core, sync) {
            log::warn!("sync: what was there isn't put back yet, the next try or start does: {}", e.message);
        }
    } else {
        log::info!("sync: uses the bucket of another computer now");
        core.settings_changed();
    }
    applied
}

/// Rolls back [`sync_settings_set`] from its journal: key and secret, then `storage_sync`, then the journal goes.
fn put_back(core: &Arc<Core>, sync: &BucketSync) -> Result<(), ApiError> {
    let Some(note) = sync.unfinished_apply().map_err(sync_failed)? else {
        return sync.finish_apply().map_err(sync_failed);
    };
    // The secret before the key, as everywhere: a passed test commits under the secret and then takes the key.
    let kept = locked(&core.sync_rt.secret, || locked(&core.sync_rt.key, || sync.roll_back_apply()));
    let kept = kept.map_err(sync_failed)?;
    let _secret = lock(&core.sync_rt.secret);
    let committed = commit(core, |cfg| restore_sync_value(cfg, &note, kept));
    core.settings_changed();
    committed?;
    voice_sync::stops::reached("rollback:config").map_err(sync_failed)?;
    sync.finish_apply().map_err(sync_failed)
}

/// `storage_sync` as the journal's note has it: as it was, or as the apply made it when its key stays.
fn restore_sync_value(cfg: &mut Config, note: &Value, kept: bool) {
    let value = &note[if kept { "next" } else { "storageSync" }];
    if value.is_null() {
        cfg.extra.remove(crate::sync::SYNC_KEY);
    } else {
        cfg.extra.insert(crate::sync::SYNC_KEY.into(), value.clone());
    }
}

/// At start, before sync runs: rolls back an apply Voice stopped in the middle of; until that works, no uploads.
pub(crate) fn recover_sync_apply(cfg: &mut Config, sync: &BucketSync, data_dir: &std::path::Path) {
    let note = match sync.unfinished_apply() {
        Ok(Some(note)) => note,
        Ok(None) => return sync.finish_apply().unwrap_or_else(|e| log::warn!("sync: {}", e.message)),
        Err(e) => return log::error!("sync: {}; uploads stay off", e.message),
    };
    log::warn!("sync: Voice stopped while it took another computer's bucket; putting back what was there");
    let kept = match sync.roll_back_apply() {
        Ok(kept) => kept,
        Err(e) => {
            log::error!("sync: the earlier key and secret weren't put back, uploads stay off: {}", e.message);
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
    sync.finish_apply().unwrap_or_else(|e| log::error!("sync: {}; uploads stay off", e.message));
}

pub fn list_models(core: &Arc<Core>, request: Value) -> Result<Vec<String>, ApiError> {
    let target = text(&request, "target");
    let cfg = core.config();
    let (activity, purpose) = match target.as_str() {
        "transcription" => (Activity::Audio, Purpose::Dictation),
        "meetings" => (Activity::Audio, Purpose::Meetings),
        "rewriting" => (Activity::Rewrite, Purpose::Rewrite),
        _ => return Err(invalid("target is transcription, rewriting or meetings.")),
    };
    let provider = normalize_provider(&text(&request, "provider"), "");
    if provider == "orukeet" {
        return Ok(vec![ORUKEET_MODEL_ID.to_string()]);
    }
    let endpoint = text(&request, "endpoint");
    ensure(!endpoint.is_empty(), || ApiError::new("config", "Choose an endpoint first."))?;
    // `null`: the key the form's feature sends at its saved provider and server, else the provider's key from
    // Settings > API keys at one of its own hosts, else none. A model list never takes a key to an unsaved
    // endpoint it doesn't belong to.
    let api_key = match &request["apiKey"] {
        Value::String(key) => key.trim().to_string(),
        _ if cfg.provider_of(purpose) == provider
            && endpoint_origin(cfg.endpoint_of(purpose)) == endpoint_origin(&endpoint)
            && shared_key_applies(&provider, cfg.endpoint_of(purpose)) == shared_key_applies(&provider, &endpoint) =>
        {
            cfg.key_of(purpose).to_string()
        }
        _ => cfg.key_for(&provider, &endpoint),
    };
    let provider_cfg =
        ProviderConfig { provider, api_key, endpoint, model: String::new(), timeout: MODELS_TIMEOUT, purpose };
    let mut models = core.svc.speech.list_models(activity, &provider_cfg).map_err(|e| provider_error(&e))?;
    models.sort_by_key(|m| m.to_lowercase());
    models.dedup();
    Ok(models)
}

pub fn model(core: &Arc<Core>, id: &str, action: &str) -> Result<(), ApiError> {
    let model = [Model::Orukeet, Model::Nemotron].into_iter().find(|m| m.id() == id);
    let model = model.ok_or_else(|| ApiError::new("not_found", format!("No model {id:?}.")))?;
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
        let cancel = Arc::clone(&cancel);
        *entry = Download { stage: Some("downloading"), percent: Some(0), error: None, cancel, running: true };
    }
    core.settings_changed();
    let core = Arc::clone(core);
    let spawned = thread::Builder::new().name("model-download".into()).spawn(move || {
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
            let percent = p.total.filter(|t| *t > 0).map(|t| (p.done.min(t) * 100) / t);
            let changed = {
                let mut downloads = lock(&core.settings.downloads);
                let entry = downloads.entry(model).or_default();
                let changed = entry.stage != Some(stage);
                (entry.stage, entry.percent) = (Some(stage), percent);
                changed
            };
            let mut last = lock(&core.settings.last_progress);
            if changed || last.is_none_or(|at| at.elapsed() >= PROGRESS_INTERVAL) {
                *last = Some(Instant::now());
                drop(last);
                core.settings_changed();
            }
        };
        let result = core.svc.speech.download(&registry, &spec, &mut progress, &cancel);
        {
            let mut downloads = lock(&core.settings.downloads);
            let entry = downloads.entry(model).or_default();
            let error = result.err().filter(|e| e.kind != ModelErrorKind::Cancelled).map(|e| e.message);
            (entry.running, entry.stage, entry.percent, entry.error) = (false, None, None, error);
        }
        let cfg = core.config();
        core.svc.speech.local_configure(core.registry(&cfg), cfg.idle_timeout());
        core.settings_changed();
    });
    spawned.map(|_| ()).map_err(|e| ApiError::new("failed", e.to_string()))
}

fn remove(core: &Arc<Core>, model: Model) -> Result<(), ApiError> {
    let cfg = core.config();
    let registry = core.registry(&cfg);
    let spec = model.spec();
    let located =
        registry.locate(&spec).ok_or_else(|| ApiError::new("not_removable", "There is no download to remove."))?;
    if !located.removable() {
        // Decision 13: Voice never removes anything in Ownkey's folder or a folder the user chose.
        let message = match located.location {
            Location::Ownkey => "This model belongs to Ownkey. Remove it in Ownkey.",
            _ => "This model is in the folder you chose. Voice doesn't remove it.",
        };
        return Err(ApiError::new("not_removable", message));
    }
    let splitting = core.meetings.control().is_some_and(|control| control.split.running());
    if model == Model::Nemotron && (labelling_with_nemotron(&core.meetings.labels()) || splitting) {
        return Err(ApiError::new("busy", "A meeting is labelling speakers with this model."));
    }
    if model == Model::Orukeet {
        core.svc.speech.local_unload();
    }
    registry.remove(&spec).map_err(|e| ApiError::new("failed", e.message))?;
    core.settings_changed();
    Ok(())
}

pub fn set_folder(core: &Arc<Core>, purpose: &str, path: PathBuf) -> Result<(), ApiError> {
    match purpose {
        "clips" => {
            if !path.is_absolute() || !path.is_dir() {
                return Err(invalid("Choose an existing folder for clips."));
            }
            let old = clip_folder(core, &core.config());
            if old == path {
                return Ok(());
            }
            commit(core, |cfg| {
                let (old, new) = (old.display().to_string(), path.display().to_string());
                // What is left in the old folder expires there. The same folder under another name, such as a mapped
                // drive, is still the current one.
                let real = |f: &str| std::fs::canonicalize(f).unwrap_or_else(|_| PathBuf::from(f));
                let now = real(&new);
                cfg.rolling_old_folders.retain(|f| *f != old && real(f) != now);
                if real(&old) != now {
                    cfg.rolling_old_folders.push(old);
                }
                cfg.clip_directory = new;
            })?;
            #[cfg(windows)]
            core.rolling_folder_changed();
            Ok(())
        }
        "models" => commit(core, |cfg| cfg.local_model_directory = path.display().to_string()),
        // Meetings live in the data folder (voice/RECORDING.md); voice-meetings opens them there.
        "recordings" => Err(invalid("Meetings are kept in Voice's data folder in this version.")),
        _ => Err(invalid("purpose is clips, models or recordings.")),
    }
}

pub fn clean_preview(core: &Arc<Core>, preview: Value) -> Result<String, ApiError> {
    let text = preview["text"].as_str().ok_or_else(|| invalid("text is a string."))?;
    let filler_languages = keys::filler_languages(&preview["languages"])?;
    let cleanup = CleanupConfig {
        remove_fillers: preview["enabled"].as_bool().unwrap_or(true),
        filler_languages,
        custom_fillers: preview["custom"].as_str().unwrap_or_default().to_string(),
        corrections: core.config().corrections.clone(),
    };
    Ok(cleanup::clean(text, &cleanup))
}

/// Checks now, also when the daily check is off, because the user asked.
pub fn check_updates(core: &Arc<Core>) -> Value {
    *lock(&core.settings.updates) = ("checking".into(), None);
    core.settings_changed();
    let next = match core.svc.updates.check(&core.opts.version) {
        Ok(Some(version)) => ("available".to_string(), Some(version)),
        Ok(None) => ("upToDate".to_string(), None),
        Err(_) => ("failed".to_string(), None),
    };
    *lock(&core.settings.updates) = next.clone();
    core.settings_changed();
    json!({ "state": next.0, "version": next.1 })
}

/// The opt-in daily check; the last check is kept in memory, so a new start checks once and then daily.
pub fn schedule_updates(core: std::sync::Weak<Core>) {
    let mut last: Option<u64> = None;
    loop {
        let deadline = Instant::now() + UPDATE_SCHEDULE;
        while Instant::now() < deadline {
            thread::sleep(Duration::from_millis(250));
            if core.upgrade().is_none_or(|core| core.shutting_down()) {
                return;
            }
        }
        let Some(core) = core.upgrade() else { return };
        let now =
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        if voice_core::update::is_due(&core.config(), last, now) {
            last = Some(now);
            check_updates(&core);
        }
    }
}

pub fn new_token(core: &Arc<Core>) -> Result<(), ApiError> {
    let bridge =
        core.meetings.bridge.as_ref().ok_or_else(|| ApiError::new("failed", "The bridge for Rukoo isn't running."))?;
    bridge.new_token().map_err(|e| ApiError::new("failed", format!("The bridge couldn't restart: {e}")))?;
    core.settings_changed();
    Ok(())
}

pub fn import_ownkey(core: &Arc<Core>) -> Result<Value, ApiError> {
    ensure(!core.opts.dev_mode, || {
        ApiError::new("dev_mode", "A development copy imports Ownkey's settings only with --import-ownkey <copy>.")
    })?;
    let path =
        core.svc.ownkey_config.clone().ok_or_else(|| ApiError::new("not_found", "Ownkey's settings weren't found."))?;
    ownkey::import_into(core, &path)
}

/// `on` is the switch, `state` what happens now; `clips` whether the folder is there to open.
fn rolling_view(core: &Core, folder: PathBuf) -> Value {
    let meeting = core.meetings.controller.current().is_some();
    #[cfg(windows)]
    let (state, bytes) = (core.rolling_state(), core.meetings.controller.rolling_bytes.load(Ordering::Acquire));
    #[cfg(not(windows))]
    let (state, bytes) = ("off", 0);
    let on = state != "off";
    json!({ "on": on, "state": state, "bytes": bytes, "meeting": meeting, "clips": folder.is_dir(), "folder": folder })
}

/// Holds the screen history and what is saved from it.
pub(crate) fn clip_folder(core: &Core, cfg: &Config) -> PathBuf {
    let path = PathBuf::from(&cfg.clip_directory);
    if path.is_absolute() {
        path
    } else {
        core.opts.data_dir.join("Clips")
    }
}

pub fn folder_path(core: &Core, folder: Folder) -> Option<PathBuf> {
    let data = &core.opts.data_dir;
    Some(match folder {
        Folder::Clips => clip_folder(core, &core.config()),
        Folder::Logs => voice_core::paths::logs_dir(data),
        Folder::Recordings => core.meetings.library().root().to_path_buf(),
        Folder::Bridge => core.meetings.bridge.as_ref()?.discovery_path().parent()?.to_path_buf(),
        Folder::Models => match core.config().local_model_directory.trim() {
            "" => voice_core::paths::models_dir(data),
            chosen => PathBuf::from(chosen),
        },
    })
}

/// The consent object for the page; `mode` says whether it covers recorded windows or a stream, never both.
pub fn consent_view(consent: Option<&Consent>) -> Value {
    consent.map_or(Value::Null, |c| json!({"provider": c.provider, "host": c.host, "mode": c.mode}))
}
