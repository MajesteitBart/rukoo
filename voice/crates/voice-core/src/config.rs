//! Voice's settings: Ownkey's flat snake_case config schema with its load-time migrations, plus Voice's
//! own keys. Loading never writes; migrations persist on the next save. Unknown keys survive a round trip.
//!
//! API keys: `api_keys` holds one key per provider, entered once in Settings > API keys, which goes only to
//! that provider's own HTTPS hosts (`providers::shared_key_applies`). `audio_api_key`, `rewrite_api_key`
//! and `meetings_audio_api_key` keep the key each feature sends, so a Voice from before `api_keys` reads a
//! working config: its provider's shared key, a different key the feature kept from before (its own key),
//! or the key of the other server it points at. [`Config::share_keys`] migrates an older config once.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::{fmt, fs, io};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::cleanup::{self, CleanupConfig, Correction};
use crate::consent::{self, ConsentState};
use crate::providers::stream::has_built_in_diarization;
use crate::providers::{
    default_endpoint, normalize_provider, provider_from_endpoint, redacted, shared_key_applies, shares_key, Activity,
    Hints, ProviderConfig, ProviderError, Purpose, AUDIO_PROVIDER_IDS, DICTATION_TIMEOUT, MEETING_TIMEOUT,
    ORUKEET_MODEL_ID, REWRITE_PROVIDER_IDS,
};
use crate::speakers::pyannote::{PyannoteConfig, DEFAULT_PYANNOTE_ENDPOINT, DEFAULT_PYANNOTE_MODEL, PYANNOTE_MODELS};
use crate::{fsutil, paths};

pub const CONFIG_VERSION: u64 = 1;
/// The keys Voice offers for dictation, the rewrite key and the meeting stop key, as stored.
#[cfg(not(target_os = "macos"))]
pub const HOTKEYS: [&str; 8] = ["right alt", "right ctrl", "right shift", "f13", "f14", "f15", "pause", "scroll lock"];
/// A Mac loads Ownkey's keys and Right Command, so a config copied from Windows keeps its key.
#[cfg(target_os = "macos")]
pub const HOTKEYS: [&str; 9] =
    ["right alt", "right command", "right ctrl", "right shift", "f13", "f14", "f15", "pause", "scroll lock"];
/// The keys every Mac keyboard has (MacBook, compact Magic Keyboard), which Settings offers there.
pub const MACOS_HOTKEYS: [&str; 3] = ["right alt", "right command", "right shift"];
pub const LANGUAGES: [&str; 11] = ["auto", "en", "nl", "de", "fr", "es", "it", "pt", "pl", "ja", "zh"];
pub const DEFAULT_IDLE_MINUTES: f64 = 20.0;
pub const DEFAULT_AUDIO_ENDPOINT: &str = "https://api.mistral.ai/v1/audio/transcriptions";
pub const DEFAULT_AUDIO_MODEL: &str = "voxtral-mini-latest";
pub const DEFAULT_REWRITE_ENDPOINT: &str = "https://api.mistral.ai/v1/chat/completions";
pub const DEFAULT_REWRITE_MODEL: &str = "mistral-small-latest";
/// `meetings_audio_provider` value that follows the dictation provider.
pub const SAME_AS_DICTATION: &str = "same";
/// Keys that hold API keys. They never appear in Debug output or import reports, nor do `api_keys`' values.
pub const SECRET_KEYS: [&str; 4] =
    ["audio_api_key", "rewrite_api_key", "meetings_audio_api_key", "meetings_diarization_api_key"];
/// Who labels speakers when the meeting provider doesn't: Nemotron here, or pyannoteAI in the cloud.
pub const DIARIZATION_PROVIDERS: [&str; 2] = ["nemotron", "pyannote"];
pub const DEFAULT_DIARIZATION_PROVIDER: &str = "nemotron";
/// The features that send a provider key, in the order the migration reads them: when two hold different
/// keys for one provider, the first one's becomes the shared key.
pub const KEY_FEATURES: [Purpose; 3] = [Purpose::Dictation, Purpose::Rewrite, Purpose::Meetings];
/// Keys of Ownkey's old shared provider (read for migration), keys Ownkey retired and keys Voice doesn't use.
const DROPPED_KEYS: [&str; 14] = [
    "api_key",
    "endpoint",
    "model",
    "chat_endpoint",
    "local_rewrite_directory",
    "local_rewrite_idle_timeout_minutes",
    "pyannote_api_key",
    "meetings_upload_policy",
    "meetings_live_speakers_policy",
    "sample_rate",
    "meetings_remote_policy",
    "meetings_transcription_policy",
    "meetings_live_transcription_policy",
    "meetings_auto_summary",
];

/// The keys this platform can offer in Settings, so a key the keyboard lacks can't be chosen.
pub fn offered_hotkeys() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        &MACOS_HOTKEYS
    } else {
        &HOTKEYS
    }
}

/// Persisted settings use snake_case, and an absent value selects the first variant.
macro_rules! config_choices {
    ($($name:ident { $(#[$attr:meta])* $default:ident, $($other:ident),+ })+) => {
        $(#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "snake_case")]
        pub enum $name { #[default] $(#[$attr])* $default, $($other),+ })+
    };
}
config_choices! {
    RewriteTone { Auto, Professional, Casual, Friendly, Concise }
    Retention { #[serde(rename = "days7")] Days7, Keep, AfterTranscription }
    ScreenMode { Off, Frames, Video }
    RollingKeep { Hours24, Hour1, Hours8, Days7 }
    UiLanguage { System, En, Nl }
    Theme { System, Light, Dark }
    PillEdge { Bottom, Top }
    // How meeting audio goes: recorded windows of up to 28 s, a realtime stream (for diarization it
    // covers uploads after the meeting too), or a finished track uploaded for diarization only.
    ConsentMode { Windows, Stream, Batch }
}

impl RollingKeep {
    /// How long the screen history keeps a screenshot after it was last on screen.
    pub fn ms(self) -> u64 {
        3_600_000
            * match self {
                RollingKeep::Hour1 => 1,
                RollingKeep::Hours8 => 8,
                RollingKeep::Hours24 => 24,
                RollingKeep::Days7 => 7 * 24,
            }
    }
}

impl Retention {
    pub fn label(self) -> &'static str {
        match self {
            Retention::Days7 => "7 days after transcription",
            Retention::Keep => "Until I delete the meeting",
            Retention::AfterTranscription => "Remove after transcription",
        }
    }
}

/// The agreement to send meeting audio to one cloud provider at one host, in one mode.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Consent {
    pub provider: String,
    pub host: String,
    /// An agreement stored before streaming existed reads as `windows`.
    #[serde(default)]
    pub mode: ConsentMode,
}

/// The diarization provider, its key, endpoint and post-meeting model. Nemotron has neither of the last two.
#[derive(Clone, PartialEq)]
pub struct DiarizationConfig {
    pub provider: String,
    pub api_key: String,
    pub endpoint: String,
    pub model: String,
}

impl fmt::Debug for DiarizationConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DiarizationConfig")
            .field("provider", &self.provider)
            .field("api_key", &redacted(&self.api_key))
            .field("endpoint", &self.endpoint)
            .field("model", &self.model)
            .finish()
    }
}

impl DiarizationConfig {
    pub fn is_cloud(&self) -> bool {
        self.provider == "pyannote"
    }

    /// The checked pyannoteAI setup; a config error for Nemotron or a setup that doesn't check.
    pub fn pyannote(&self) -> Result<PyannoteConfig, ProviderError> {
        if !self.is_cloud() {
            return Err(ProviderError::config(
                "Choose pyannoteAI for speaker diarization in Settings > Meetings > Transcription first.",
            ));
        }
        PyannoteConfig::new(&self.api_key, &self.endpoint, &self.model)
    }
}

// Keep persisted field names, types, new-profile defaults and the load-time check of each field that is
// checked on its own (`=> check`, run on the stored value after the cross-field migrations) in one schema.
macro_rules! configuration {
    ($mode:ident; $($(#[$attr:meta])* $field:ident: $ty:ty = $initial:expr $(=> $check:expr)?),* $(,)?) => {
        #[derive(Clone, PartialEq, Serialize, Deserialize)]
        pub struct Config { $($(#[$attr])* pub $field: $ty,)* }

        impl Config {
            /// Defaults for a new profile. Development hotkeys avoid the installed Windows client.
            pub fn defaults($mode: bool) -> Self {
                Self { $($field: $initial,)* }
            }
        }

        const FIELD_CHECKS: &[(&str, fn(Option<&Value>) -> Value)] = &[$($((stringify!($field), $check),)?)*];
    };
}

configuration! { dev_mode;
    // A newer Voice may have written a higher version; never lower it.
    version: u64 = CONFIG_VERSION => |v| v.and_then(Value::as_u64).unwrap_or(CONFIG_VERSION).max(CONFIG_VERSION).into(),
    hotkey: String = default_hotkeys(dev_mode).0.into(),
    rewrite_hotkey: String = default_hotkeys(dev_mode).1.into(), // "off" or a HOTKEY other than `hotkey`
    paste_mode: bool = true => flag,
    ready_chime: bool = false => flag,
    pill_edge: PillEdge = PillEdge::Bottom => sanitized_enum::<PillEdge>,
    pill_hide_from_capture: bool = true => flag,
    audio_provider: String = "mistral".into(),
    // Whether the user chose dictation's provider (saved its form or imported Ownkey's). Until then Settings
    // may offer a first API key's provider for dictation (voice/ui/API.md, `dictation.firstSetup`).
    audio_provider_chosen: bool = false => flag,
    audio_api_key: String = String::new() => plain,
    audio_endpoint: String = DEFAULT_AUDIO_ENDPOINT.into(),
    audio_model: String = DEFAULT_AUDIO_MODEL.into() => plain,
    language: String = "auto".into() => |v| json!(sanitized_choice(v, &LANGUAGES, "auto")),
    // Not `rolling_on_launch`, which agreed to five minutes in memory and not to screenshots on disk.
    screen_history_on_launch: bool = false => |v| json!(v == Some(&Value::Bool(true))),
    rolling_keep: RollingKeep = RollingKeep::Hours24 => sanitized_enum::<RollingKeep>,
    clip_directory: String = String::new() => plain, // empty uses Clips under the Voice data folder
    rolling_old_folders: Vec<String> = Vec::new() // chosen before, until the history left in them expired
        => |v| json!(v.and_then(Value::as_array).map_or(Vec::new(), |f| f.iter().filter_map(Value::as_str).collect())),
    local_model_directory: String = String::new() => plain, // extracted Orukeet files; "" uses Ownkey's or ours
    local_model_idle_timeout_minutes: f64 = DEFAULT_IDLE_MINUTES => idle_minutes, // 0 keeps the model loaded
    vocabulary: Vec<String> = Vec::new() => |v| json!(cleanup::normalize_vocabulary(or_null(v))),
    corrections: Vec<Correction> = Vec::new() => |v| json!(cleanup::normalize_corrections(or_null(v))),
    remove_fillers: bool = true => flag,
    filler_languages: Vec<String> = cleanup::DEFAULT_FILLER_LANGUAGES.iter().map(|c| c.to_string()).collect()
        => |v| json!(cleanup::normalize_filler_languages(or_null(v))),
    custom_fillers: String = String::new() => |v| json!(cleanup::normalize_vocabulary(or_null(v)).join(", ")),
    rewrite_provider: String = "mistral".into(),
    rewrite_api_key: String = String::new() => plain,
    rewrite_endpoint: String = DEFAULT_REWRITE_ENDPOINT.into(),
    rewrite_model: String = DEFAULT_REWRITE_MODEL.into() => plain,
    auto_rewrite: bool = false => flag,
    rewrite_tone: RewriteTone = RewriteTone::Auto => sanitized_enum::<RewriteTone>,
    rewrite_formatting: bool = true => flag,
    rewrite_custom_instructions: String = String::new() => plain,
    meetings_audio_provider: String = "orukeet".into(), // "same" (follow dictation), "orukeet" or a cloud provider
    meetings_audio_api_key: String = String::new() => trimmed,
    meetings_audio_endpoint: String = String::new() => trimmed,
    meetings_audio_model: String = ORUKEET_MODEL_ID.into() => trimmed,
    meetings_transcription_consent: Option<Consent> = None => consent_value,
    meetings_retention: Retention = Retention::Days7 => sanitized_enum::<Retention>,
    meetings_screen: ScreenMode = ScreenMode::Off => sanitized_enum::<ScreenMode>,
    meetings_stop_key: String = "off".into(), // "off" or a HOTKEY other than the dictation and rewrite keys
    meetings_auto_speakers: bool = false => flag, // Ownkey's "label after Stop": imported, read by nothing
    meetings_live_speakers: bool = true => flag, // speaker labels while a meeting records
    #[serde(default)] meetings_speakers_gpu: bool = false => flag,
    #[serde(default)] meetings_diarization_provider: String = DEFAULT_DIARIZATION_PROVIDER.into(),
    #[serde(default)] meetings_diarization_api_key: String = String::new() => trimmed,
    #[serde(default)] meetings_diarization_endpoint: String = String::new() => trimmed, // "" for Nemotron
    #[serde(default)] meetings_diarization_model: String = String::new() => trimmed, // "" for Nemotron
    // Mode `stream` or `batch`.
    #[serde(default)] meetings_diarization_consent: Option<Consent> = None => diarization_consent_value,
    // One key per provider in `SHARED_KEY_PROVIDER_IDS`, entered once in Settings > API keys; ids this Voice
    // doesn't know are kept. Its presence in `config.json` says the migration to shared keys ran.
    api_keys: BTreeMap<String, String> = BTreeMap::new() => api_keys_value,
    ui_language: UiLanguage = UiLanguage::System => sanitized_enum::<UiLanguage>,
    ui_theme: Theme = Theme::System => sanitized_enum::<Theme>,
    updates_check: bool = false => flag, // the daily update check, off unless the user turns it on
    // When Ownkey's settings were last imported, in ms since the Unix epoch.
    ownkey_imported_at: Option<u64> = None => |v| v.and_then(Value::as_u64).map_or(Value::Null, |ms| json!(ms)),
    #[serde(flatten)] extra: Map<String, Value> = Map::new(), // unknown keys, kept so they survive a save
}

#[derive(Debug)]
pub enum ConfigError {
    Io(io::Error),
    // config.json wasn't valid JSON. It was moved to `kept_at` so a save can't overwrite the user's
    // keys and dictionary; Voice continues with defaults.
    Damaged { kept_at: PathBuf },
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConfigError::Io(error) => write!(f, "Couldn't read Voice's settings: {error}"),
            ConfigError::Damaged { kept_at } => write!(
                f,
                "Voice's settings file was damaged. Voice started with default settings and kept the old file at {}.",
                kept_at.display()
            ),
        }
    }
}

impl std::error::Error for ConfigError {}

impl From<io::Error> for ConfigError {
    fn from(error: io::Error) -> Self {
        ConfigError::Io(error)
    }
}

impl Config {
    /// Loads `config.json` from the data folder; defaults when there is none.
    pub fn load(data_dir: &Path) -> Result<Config, ConfigError> {
        Config::load_as(data_dir, paths::dev_mode())
    }

    pub fn load_as(data_dir: &Path, dev_mode: bool) -> Result<Config, ConfigError> {
        let path = paths::config_file(data_dir);
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Config::defaults(dev_mode)),
            Err(error) => return Err(error.into()),
        };
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(value @ Value::Object(_)) => Ok(Config::from_value(&value, dev_mode)),
            // Differs from Ownkey on purpose: Ownkey silently started over with defaults and
            // overwrote the file, keys and dictionary included, on the next save.
            _ => {
                let kept_at = data_dir.join(format!("config.damaged-{}.json", fsutil::now_ms()));
                fs::rename(&path, &kept_at)?;
                Err(ConfigError::Damaged { kept_at })
            }
        }
    }

    /// Whether this data folder has no settings yet: Voice's first start there.
    pub fn is_first_run(data_dir: &Path) -> bool {
        !paths::config_file(data_dir).exists()
    }

    /// A config from any JSON value, with every migration and check applied. The migration to shared keys
    /// runs only without a (readable) `api_keys`, so once: after that a feature's empty key stays empty,
    /// also when an older Voice cleared it on purpose.
    pub fn from_value(value: &Value, dev_mode: bool) -> Config {
        let before_shared_keys = !value.get("api_keys").is_some_and(Value::is_object);
        let mut cfg: Config =
            serde_json::from_value(normalize(value, dev_mode)).unwrap_or_else(|_| Config::defaults(dev_mode));
        if before_shared_keys {
            cfg.share_keys();
        }
        cfg
    }

    /// Writes `config.json` atomically (temp file, fsync, rename); on Unix readable by its owner only.
    pub fn save(&self, data_dir: &Path) -> io::Result<()> {
        fs::create_dir_all(data_dir)?;
        let mut bytes = serde_json::to_vec_pretty(self).map_err(io::Error::other)?;
        bytes.push(b'\n');
        fsutil::write_atomic(&paths::config_file(data_dir), &bytes)
    }

    pub fn cleanup(&self) -> CleanupConfig {
        CleanupConfig {
            remove_fillers: self.remove_fillers,
            filler_languages: self.filler_languages.clone(),
            custom_fillers: self.custom_fillers.clone(),
            corrections: self.corrections.clone(),
        }
    }

    pub fn dictation_audio(&self) -> ProviderConfig {
        ProviderConfig {
            provider: self.audio_provider.clone(),
            api_key: self.audio_api_key.clone(),
            endpoint: self.audio_endpoint.clone(),
            model: self.audio_model.clone(),
            timeout: DICTATION_TIMEOUT,
            purpose: Purpose::Dictation,
        }
    }

    /// The meeting transcription provider, with "same" resolved to the dictation provider.
    pub fn meeting_audio(&self) -> ProviderConfig {
        if self.meetings_audio_provider == SAME_AS_DICTATION {
            return ProviderConfig { timeout: MEETING_TIMEOUT, ..self.dictation_audio() };
        }
        ProviderConfig {
            provider: self.meetings_audio_provider.clone(),
            api_key: self.meetings_audio_api_key.clone(),
            endpoint: self.meetings_audio_endpoint.clone(),
            model: self.meetings_audio_model.clone(),
            timeout: MEETING_TIMEOUT,
            purpose: Purpose::Meetings,
        }
    }

    pub fn rewrite(&self) -> ProviderConfig {
        ProviderConfig {
            provider: self.rewrite_provider.clone(),
            api_key: self.rewrite_api_key.clone(),
            endpoint: self.rewrite_endpoint.clone(),
            model: self.rewrite_model.clone(),
            timeout: DICTATION_TIMEOUT,
            purpose: Purpose::Rewrite,
        }
    }

    /// Dictionary words and language for a dictation recording. Orukeet ignores the language.
    pub fn dictation_hints(&self) -> Hints {
        self.hints_for(&self.audio_provider)
    }

    pub fn meeting_hints(&self) -> Hints {
        self.hints_for(&self.meeting_audio().provider)
    }

    fn hints_for(&self, provider: &str) -> Hints {
        let language =
            if provider == "orukeet" || self.language == "auto" { None } else { Some(self.language.clone()) };
        Hints { vocabulary: self.vocabulary.clone(), language }
    }

    /// How long the local model stays loaded without use; zero keeps it loaded.
    pub fn idle_timeout(&self) -> Duration {
        Duration::from_secs_f64(self.local_model_idle_timeout_minutes.max(0.0) * 60.0)
    }

    /// Replaces "same as dictation" with the provider it follows, its key, endpoint and model. Voice
    /// has no "same" choice (decision 10); consent stays valid. Returns whether anything changed.
    pub fn resolve_same_meeting_provider(&mut self) -> bool {
        if self.meetings_audio_provider != SAME_AS_DICTATION {
            return false;
        }
        self.meetings_audio_provider = self.audio_provider.clone();
        self.meetings_audio_api_key = self.audio_api_key.clone();
        if self.audio_provider == "orukeet" {
            self.meetings_audio_endpoint.clear();
            self.meetings_audio_model = ORUKEET_MODEL_ID.into();
        } else {
            self.meetings_audio_endpoint = self.audio_endpoint.clone();
            self.meetings_audio_model = self.audio_model.clone();
        }
        true
    }

    /// Whether meeting audio may go to the meeting provider.
    pub fn meeting_consent(&self) -> ConsentState {
        consent::state(&self.meeting_audio(), self.meetings_transcription_consent.as_ref())
    }

    /// Records the agreement for the current meeting provider and host; false when it needs none.
    pub fn grant_meeting_consent(&mut self) -> bool {
        grant(self.meeting_consent(), &mut self.meetings_transcription_consent)
    }

    pub fn diarization_config(&self) -> DiarizationConfig {
        DiarizationConfig {
            provider: self.meetings_diarization_provider.clone(),
            api_key: self.meetings_diarization_api_key.clone(),
            endpoint: self.meetings_diarization_endpoint.clone(),
            model: self.meetings_diarization_model.clone(),
        }
    }

    fn diarization_state(&self, mode: ConsentMode) -> ConsentState {
        consent::diarization_state(&self.diarization_config(), mode, self.meetings_diarization_consent.as_ref())
    }

    /// Whether meeting audio may go to the diarization provider the way Settings send it now: a
    /// stream when live labels are on and the meeting provider doesn't label speakers, else uploads.
    pub fn diarization_consent(&self) -> ConsentState {
        let live = self.meetings_live_speakers && !has_built_in_diarization(&self.meeting_audio());
        self.diarization_state(if live { ConsentMode::Stream } else { ConsentMode::Batch })
    }

    /// Whether a finished track may be uploaded to the diarization provider; a stream agreement covers it.
    pub fn diarization_batch_consent(&self) -> ConsentState {
        self.diarization_state(ConsentMode::Batch)
    }

    /// Records the agreement [`Config::diarization_consent`] asks for; false when audio stays here.
    pub fn grant_diarization_consent(&mut self) -> bool {
        grant(self.diarization_consent(), &mut self.meetings_diarization_consent)
    }

    /// Selects another diarization provider with its defaults. The key is cleared so it can't go
    /// to the new provider; the agreement stays, as it names its own provider and host.
    pub fn switch_diarization_provider(&mut self, provider: &str) {
        let id = sanitized_choice(Some(&json!(provider)), &DIARIZATION_PROVIDERS, DEFAULT_DIARIZATION_PROVIDER);
        self.meetings_diarization_api_key.clear();
        if id == "pyannote" {
            self.meetings_diarization_endpoint = DEFAULT_PYANNOTE_ENDPOINT.into();
            self.meetings_diarization_model = DEFAULT_PYANNOTE_MODEL.into();
        } else {
            self.meetings_diarization_endpoint.clear();
            self.meetings_diarization_model.clear();
        }
        self.meetings_diarization_provider = id;
    }

    /// Selects another dictation provider. The old key never goes to the new provider, which gets its own
    /// key from Settings > API keys, or none.
    pub fn switch_audio_provider(&mut self, provider: &str) {
        let id = normalize_provider(provider, "mistral");
        if id == "orukeet" {
            self.audio_endpoint.clear();
            self.audio_model = ORUKEET_MODEL_ID.into();
        } else {
            self.audio_endpoint = default_endpoint(&id, Activity::Audio).into();
            self.audio_model.clear();
        }
        self.audio_api_key = self.key_for(&id, &self.audio_endpoint);
        self.audio_provider = id;
    }

    /// The provider a feature uses. Meetings may still say "same" before the import resolved it.
    pub fn provider_of(&self, feature: Purpose) -> &str {
        match feature {
            Purpose::Dictation => &self.audio_provider,
            Purpose::Rewrite => &self.rewrite_provider,
            Purpose::Meetings => &self.meetings_audio_provider,
        }
    }

    pub fn endpoint_of(&self, feature: Purpose) -> &str {
        match feature {
            Purpose::Dictation => &self.audio_endpoint,
            Purpose::Rewrite => &self.rewrite_endpoint,
            Purpose::Meetings => &self.meetings_audio_endpoint,
        }
    }

    /// The key a feature sends.
    pub fn key_of(&self, feature: Purpose) -> &str {
        match feature {
            Purpose::Dictation => &self.audio_api_key,
            Purpose::Rewrite => &self.rewrite_api_key,
            Purpose::Meetings => &self.meetings_audio_api_key,
        }
    }

    fn key_mut(&mut self, feature: Purpose) -> &mut String {
        match feature {
            Purpose::Dictation => &mut self.audio_api_key,
            Purpose::Rewrite => &mut self.rewrite_api_key,
            Purpose::Meetings => &mut self.meetings_audio_api_key,
        }
    }

    /// Whether a feature's requests may carry its provider's key from Settings > API keys: its endpoint is
    /// one of that provider's own HTTPS hosts.
    pub fn uses_shared_key(&self, feature: Purpose) -> bool {
        shared_key_applies(self.provider_of(feature), self.endpoint_of(feature))
    }

    /// The key saved for a provider in Settings > API keys, or "".
    pub fn shared_key(&self, provider: &str) -> &str {
        self.api_keys.get(provider).map_or("", String::as_str)
    }

    /// The key a feature gets at `provider`'s `endpoint`: the provider's key from Settings > API keys at one
    /// of its own hosts, otherwise none, so a key is never carried to another provider or another server.
    pub fn key_for(&self, provider: &str, endpoint: &str) -> String {
        let shared = if shared_key_applies(provider, endpoint) { self.shared_key(provider) } else { "" };
        shared.to_string()
    }

    /// Whether a feature that may use its provider's shared key sends a different one: a key it had before
    /// keys were shared, or one an older Voice changed later. It keeps that key until
    /// [`Config::drop_own_key`] switches it to the shared one.
    pub fn has_own_key(&self, feature: Purpose) -> bool {
        let key = self.key_of(feature).trim();
        self.uses_shared_key(feature) && !key.is_empty() && key != self.shared_key(self.provider_of(feature)).trim()
    }

    /// The migration to one key per provider, for a config from before `api_keys`. A provider without a
    /// shared key takes the first feature's key for it, in [`KEY_FEATURES`] order; then every feature
    /// without a key gets its provider's. Only features at the provider's own hosts take part: a key for a
    /// local server or a proxy stays that feature's own, and a feature that held a different key for the
    /// same provider keeps it, so no key is lost. The Ownkey import runs it too.
    pub fn share_keys(&mut self) {
        for feature in KEY_FEATURES {
            let (provider, key) = (self.provider_of(feature).to_string(), self.key_of(feature).trim().to_string());
            if self.uses_shared_key(feature) && !key.is_empty() && self.shared_key(&provider).is_empty() {
                self.api_keys.insert(provider, key);
            }
        }
        for feature in KEY_FEATURES {
            let shared = self.shared_key(self.provider_of(feature)).to_string();
            if self.uses_shared_key(feature) && self.key_of(feature).trim().is_empty() && !shared.is_empty() {
                *self.key_mut(feature) = shared;
            }
        }
    }

    /// Saves the key for a provider in Settings > API keys, or removes it with an empty `key`. The features
    /// that send the provider's key, or would once there is one, follow; a feature with its own key, without
    /// one while the provider has one (an older Voice removed it), or at another server keeps what it sends.
    /// Returns false for a provider that has no shared key.
    pub fn set_shared_key(&mut self, provider: &str, key: &str) -> bool {
        if !shares_key(provider) {
            return false;
        }
        let key = key.trim();
        let following: Vec<Purpose> = KEY_FEATURES
            .into_iter()
            .filter(|f| self.provider_of(*f) == provider && self.uses_shared_key(*f))
            .filter(|f| self.key_of(*f).trim() == self.shared_key(provider).trim())
            .collect();
        if key.is_empty() {
            self.api_keys.remove(provider);
        } else {
            self.api_keys.insert(provider.to_string(), key.to_string());
        }
        for feature in following {
            *self.key_mut(feature) = key.to_string();
        }
        true
    }

    /// A first setup: dictation still on its first-run default, Orukeet, and no API key saved for any
    /// provider or feature. Only then may saving a first key switch dictation to that provider too.
    pub fn first_setup(&self) -> bool {
        !self.audio_provider_chosen
            && self.audio_provider == "orukeet"
            && self.api_keys.values().all(|key| key.trim().is_empty())
            && KEY_FEATURES.iter().all(|feature| self.key_of(*feature).trim().is_empty())
            && self.meetings_diarization_api_key.trim().is_empty()
    }

    /// Switches a feature to its provider's shared key, dropping a key of its own: it sends the key in
    /// Settings > API keys from now on, or none at a server that isn't the provider's own.
    pub fn drop_own_key(&mut self, feature: Purpose) {
        *self.key_mut(feature) = self.key_for(self.provider_of(feature), self.endpoint_of(feature));
    }
}

fn grant(state: ConsentState, slot: &mut Option<Consent>) -> bool {
    match state {
        ConsentState::NotNeeded => false,
        ConsentState::Granted => true,
        ConsentState::Required { provider, host, mode, .. } => {
            *slot = Some(Consent { provider, host, mode });
            true
        }
    }
}

impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut value = serde_json::to_value(self).unwrap_or(Value::Null);
        // A bucket secret from before Voice kept it with DPAPI, until the engine moves it there.
        let secrets = SECRET_KEYS.map(|key| format!("/{key}")).into_iter().chain(["/storage_sync/secret".into()]);
        for pointer in secrets {
            if let Some(secret) = value.pointer_mut(&pointer).filter(|s| s.as_str().is_some_and(|s| !s.is_empty())) {
                *secret = json!("<redacted>");
            }
        }
        if let Some(Value::Object(keys)) = value.get_mut("api_keys") {
            keys.values_mut().for_each(|key| *key = json!("<redacted>"));
        }
        write!(f, "Config {value}")
    }
}

/// The problem with a provider form in Settings, as Ownkey's Save reported it, or None.
pub fn provider_form_problem(purpose: Purpose, provider: &str, endpoint: &str, model: &str) -> Option<&'static str> {
    let missing = endpoint.trim().is_empty() || model.trim().is_empty();
    match purpose {
        _ if !missing => None,
        Purpose::Dictation if provider != "orukeet" => Some("Choose an audio endpoint and model before saving."),
        Purpose::Rewrite => Some("Choose a rewrite endpoint and model before saving."),
        Purpose::Meetings if provider != "orukeet" && provider != SAME_AS_DICTATION => {
            Some("Choose an endpoint and model for meeting transcription before saving.")
        }
        _ => None,
    }
}

/// The keys a fresh config gets. A dev copy off macOS uses F13 and F14, so it never answers the installed
/// Ownkey's keys. A Mac uses Right Option and Right Command: no Ownkey there, and most Mac keyboards lack
/// F13, F14 and Right Control.
fn default_hotkeys(dev_mode: bool) -> (&'static str, &'static str) {
    match (cfg!(target_os = "macos"), dev_mode) {
        (true, _) => ("right alt", "right command"),
        (false, true) => ("f13", "f14"),
        (false, false) => ("right alt", "right ctrl"),
    }
}

/// Python truthiness for a JSON value.
pub(crate) fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|n| n != 0.0),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(o)) => !o.is_empty(),
    }
}

fn text(value: Option<&Value>) -> String {
    value.and_then(Value::as_str).unwrap_or_default().to_string()
}

fn or_null(value: Option<&Value>) -> &Value {
    value.unwrap_or(&Value::Null)
}

fn flag(value: Option<&Value>) -> Value {
    truthy(value).into()
}

fn plain(value: Option<&Value>) -> Value {
    text(value).into()
}

fn trimmed(value: Option<&Value>) -> Value {
    text(value).trim().into()
}

/// The first of `keys` that holds a non-empty string, like Python's `a or b or default`.
fn first_text(map: &Map<String, Value>, keys: &[&str], default: &str) -> String {
    let found = keys.iter().filter_map(|key| map.get(*key).and_then(Value::as_str)).find(|value| !value.is_empty());
    found.unwrap_or(default).to_string()
}

fn sanitized_choice(value: Option<&Value>, allowed: &[&str], default: &str) -> String {
    let choice = text(value).trim().to_lowercase();
    Some(choice).filter(|choice| allowed.contains(&choice.as_str())).unwrap_or_else(|| default.to_string())
}

/// An enum value from its stored name, or its default.
fn sanitized_enum<T: DeserializeOwned + Serialize + Default>(value: Option<&Value>) -> Value {
    let parsed: T = serde_json::from_value(Value::String(text(value).trim().to_lowercase())).unwrap_or_default();
    serde_json::to_value(parsed).unwrap_or(Value::Null)
}

fn idle_minutes(value: Option<&Value>) -> Value {
    let minutes = match value {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    };
    json!(minutes.filter(|m| m.is_finite() && *m >= 0.0).unwrap_or(DEFAULT_IDLE_MINUTES))
}

fn stored_consent(value: Option<&Value>, fallback: ConsentMode, provider: fn(&str) -> Option<String>) -> Value {
    let Some(map) = value.and_then(Value::as_object) else {
        return Value::Null;
    };
    let host = text(map.get("host")).trim().to_lowercase();
    let Some(provider) = provider(&text(map.get("provider"))).filter(|_| !host.is_empty()) else {
        return Value::Null;
    };
    // A stored agreement predating streaming only covered the original operation.
    let mode = if text(map.get("mode")).trim().eq_ignore_ascii_case("stream") { ConsentMode::Stream } else { fallback };
    json!({ "provider": provider, "host": host, "mode": mode })
}

fn consent_value(value: Option<&Value>) -> Value {
    stored_consent(value, ConsentMode::Windows, |raw| {
        let id = normalize_provider(raw, "");
        (id != "orukeet" && AUDIO_PROVIDER_IDS.contains(&id.as_str())).then_some(id)
    })
}

/// `api_keys` with text values only, provider ids lowercased: a malformed entry must never fail the whole
/// config, which would fall back to defaults and lose every key on the next save.
fn api_keys_value(value: Option<&Value>) -> Value {
    let keys = value.and_then(Value::as_object).into_iter().flatten().filter_map(|(provider, key)| {
        let (provider, key) = (provider.trim().to_lowercase(), key.as_str()?.trim());
        (!provider.is_empty() && !key.is_empty()).then(|| (provider, json!(key)))
    });
    Value::Object(keys.collect())
}

fn diarization_consent_value(value: Option<&Value>) -> Value {
    stored_consent(value, ConsentMode::Batch, |raw| {
        raw.trim().eq_ignore_ascii_case("pyannote").then(|| "pyannote".into())
    })
}

fn normalize(value: &Value, dev_mode: bool) -> Value {
    let mut cfg = json!(Config::defaults(dev_mode));
    let fields = cfg.as_object_mut().expect("a Config serializes to an object");
    let empty = Map::new();
    let disk = value.as_object().unwrap_or(&empty);
    fields.extend(disk.clone());
    for key in DROPPED_KEYS {
        fields.remove(key);
    }
    // Migrate old shared settings. Explicit activity-specific values win.
    for (provider_key, endpoint_key, old_endpoint, default) in [
        ("audio_provider", "audio_endpoint", "endpoint", DEFAULT_AUDIO_ENDPOINT),
        ("rewrite_provider", "rewrite_endpoint", "chat_endpoint", DEFAULT_REWRITE_ENDPOINT),
    ] {
        let endpoint = first_text(disk, &[endpoint_key, old_endpoint], default);
        let provider = first_text(disk, &[provider_key], "");
        let provider = if provider.is_empty() { provider_from_endpoint(&endpoint, "mistral") } else { provider };
        cfg[endpoint_key] = endpoint.into();
        cfg[provider_key] = provider.into();
    }
    for key in ["audio_api_key", "rewrite_api_key"] {
        cfg[key] = first_text(disk, &[key, "api_key"], "").into();
    }
    cfg["audio_model"] = first_text(disk, &["audio_model", "model"], DEFAULT_AUDIO_MODEL).into();
    // Retired local rewriting must never silently switch existing users to cloud edits.
    let rewrite_raw = text(cfg.get("rewrite_provider")).trim().to_lowercase();
    if rewrite_raw == "local_rewrite" || rewrite_raw == "local (small llm)" {
        cfg["rewrite_provider"] = "mistral".into();
        cfg["rewrite_api_key"] = "".into();
        cfg["rewrite_endpoint"] = DEFAULT_REWRITE_ENDPOINT.into();
        cfg["rewrite_model"] = DEFAULT_REWRITE_MODEL.into();
        cfg["auto_rewrite"] = false.into();
        cfg["rewrite_hotkey"] = "off".into();
    }
    // An unknown provider becomes Mistral with its default endpoint and model.
    for (activity, ids, endpoint, model) in [
        ("audio", &AUDIO_PROVIDER_IDS[..], DEFAULT_AUDIO_ENDPOINT, DEFAULT_AUDIO_MODEL),
        ("rewrite", &REWRITE_PROVIDER_IDS[..], DEFAULT_REWRITE_ENDPOINT, DEFAULT_REWRITE_MODEL),
    ] {
        let id = normalize_provider(&text(cfg.get(format!("{activity}_provider").as_str())), "mistral");
        if ids.contains(&id.as_str()) {
            cfg[format!("{activity}_provider")] = id.into();
        } else {
            cfg[format!("{activity}_endpoint")] = endpoint.into();
            cfg[format!("{activity}_model")] = model.into();
            cfg[format!("{activity}_provider")] = "mistral".into();
        }
    }
    if cfg["audio_provider"] == "orukeet" {
        // The local model has no endpoint and one model id; Ownkey refilled the Mistral URL here.
        cfg["audio_endpoint"] = "".into();
        cfg["audio_model"] = ORUKEET_MODEL_ID.into();
    }
    let (default_hotkey, default_rewrite_hotkey) = default_hotkeys(dev_mode);
    let hotkey = sanitized_choice(cfg.get("hotkey"), &HOTKEYS, default_hotkey);
    let rewrite_keys: Vec<&str> = std::iter::once("off").chain(HOTKEYS).collect();
    let rewrite_hotkey = sanitized_choice(cfg.get("rewrite_hotkey"), &rewrite_keys, default_rewrite_hotkey);
    let rewrite_hotkey = if rewrite_hotkey == hotkey { "off".into() } else { rewrite_hotkey };
    let stop_key = sanitized_choice(cfg.get("meetings_stop_key"), &rewrite_keys, "off");
    let stop_key = if stop_key == hotkey || stop_key == rewrite_hotkey { "off".into() } else { stop_key };
    cfg["hotkey"] = hotkey.into();
    cfg["rewrite_hotkey"] = rewrite_hotkey.into();
    cfg["meetings_stop_key"] = stop_key.into();
    let meeting = normalize_provider(&text(cfg.get("meetings_audio_provider")), SAME_AS_DICTATION);
    let meeting = if AUDIO_PROVIDER_IDS.contains(&meeting.as_str()) { meeting } else { SAME_AS_DICTATION.into() };
    if meeting == "orukeet" {
        cfg["meetings_audio_endpoint"] = "".into();
        cfg["meetings_audio_model"] = ORUKEET_MODEL_ID.into();
    }
    cfg["meetings_audio_provider"] = meeting.into();
    let diarization = cfg.get("meetings_diarization_provider");
    let diarization = sanitized_choice(diarization, &DIARIZATION_PROVIDERS, DEFAULT_DIARIZATION_PROVIDER);
    if diarization == "pyannote" {
        if text(cfg.get("meetings_diarization_endpoint")).trim().is_empty() {
            cfg["meetings_diarization_endpoint"] = DEFAULT_PYANNOTE_ENDPOINT.into();
        }
        let model = sanitized_choice(cfg.get("meetings_diarization_model"), &PYANNOTE_MODELS, DEFAULT_PYANNOTE_MODEL);
        cfg["meetings_diarization_model"] = model.into();
    } else {
        // Nemotron runs here with its one model: there is no endpoint and nothing to choose.
        cfg["meetings_diarization_endpoint"] = "".into();
        cfg["meetings_diarization_model"] = "".into();
    }
    cfg["meetings_diarization_provider"] = diarization.into();
    for (key, check) in FIELD_CHECKS {
        cfg[*key] = check(cfg.get(*key));
    }
    cfg
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agreement(provider: &str, host: &str, mode: ConsentMode) -> Consent {
        Consent { provider: provider.into(), host: host.into(), mode }
    }

    fn required(host: &str, mode: ConsentMode) -> ConsentState {
        ConsentState::Required { provider: "pyannote".into(), label: "pyannoteAI".into(), host: host.into(), mode }
    }

    #[test]
    fn old_shared_mistral_config_migrates_to_both_activities() {
        // test_providers.py:374-393
        let old = json!({"api_key": "legacy-key", "endpoint": "https://api.mistral.ai/v1/audio/transcriptions",
            "model": "voxtral-old", "chat_endpoint": "https://api.mistral.ai/v1/chat/completions",
            "rewrite_model": "mistral-old"});
        let cfg = Config::from_value(&old, false);
        assert_eq!(cfg.audio_provider, "mistral");
        assert_eq!(cfg.audio_api_key, "legacy-key");
        assert_eq!(cfg.audio_model, "voxtral-old");
        assert_eq!(cfg.rewrite_provider, "mistral");
        assert_eq!(cfg.rewrite_api_key, "legacy-key");
        assert_eq!(cfg.rewrite_model, "mistral-old");
        // The legacy keys are gone once migrated.
        for key in ["api_key", "endpoint", "model", "chat_endpoint"] {
            assert!(!cfg.extra.contains_key(key), "{key}");
        }
    }

    #[test]
    fn an_agreement_for_another_provider_or_host_doesnt_count() {
        let mut cfg = Config::defaults(false);
        cfg.switch_diarization_provider("pyannote");
        cfg.meetings_diarization_api_key = "pa-key".into();
        cfg.meetings_diarization_endpoint = "https://api.pyannote.ai/v1".into();
        cfg.meetings_live_speakers = true;
        for (provider, host) in [("mistral", "api.pyannote.ai"), ("pyannote", "api.mistral.ai"), ("pyannote", "")] {
            cfg.meetings_diarization_consent = Some(agreement(provider, host, ConsentMode::Stream));
            let state = cfg.diarization_consent();
            assert_eq!(state, required("api.pyannote.ai", ConsentMode::Stream), "{provider} {host}");
        }
        // Neither does one for recorded windows.
        cfg.meetings_diarization_consent = Some(agreement("pyannote", "api.pyannote.ai", ConsentMode::Windows));
        assert_eq!(cfg.diarization_batch_consent(), required("api.pyannote.ai", ConsentMode::Batch));
    }
}
