//! Speech-to-text and rewrite providers, ported from Ownkey's `providers.py`. Request shapes, headers and
//! response rules follow Ownkey; where Voice deliberately differs, a comment says so.

mod cloud;
pub(crate) mod http;
mod models;
mod multipart;
pub(crate) mod realtime;
mod rewrite;
pub mod stream;
pub(crate) mod urls;
mod wav;

use std::fmt;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::local::LocalEngine;

pub use models::list_models;
pub use realtime::MistralRealtime;
use stream::StreamingSpeech;
pub use urls::{endpoint_host, is_local_host};
pub use wav::wav_bytes;

/// The model id Ownkey and Voice store for the local Orukeet model.
pub const ORUKEET_MODEL_ID: &str = "orukeet-onnx-int8";
/// Dictation and spoken rewrite instructions (`ownkey.py`, `timeout=30`).
pub const DICTATION_TIMEOUT: Duration = Duration::from_secs(30);
/// Meeting windows of up to 28 seconds (`meetings/service.py:210-211`).
pub const MEETING_TIMEOUT: Duration = Duration::from_secs(180);
/// Model lists in Settings (`list_available_models(..., timeout=15)`).
pub const MODELS_TIMEOUT: Duration = Duration::from_secs(15);
/// Providers with an audio endpoint or a local model, in the order of Settings' lists.
pub const AUDIO_PROVIDER_IDS: [&str; 5] = ["openai", "google", "mistral", "custom", "orukeet"];
/// Providers with a rewrite endpoint, in the order of Settings' lists.
pub const REWRITE_PROVIDER_IDS: [&str; 7] =
    ["openai", "anthropic", "google", "mistral", "ollama", "openrouter", "custom"];
/// Providers whose key is entered once, in Settings > API keys, and sent by every feature using them.
/// A custom server isn't one provider, so each feature keeps its own key for it; Orukeet needs none.
pub const SHARED_KEY_PROVIDER_IDS: [&str; 6] = ["openai", "anthropic", "google", "mistral", "ollama", "openrouter"];

/// Mistral's realtime stream; every other choice is refused, so a batch provider never streams by accident.
pub fn streaming_speech(cfg: &ProviderConfig) -> Result<Box<dyn StreamingSpeech>, ProviderError> {
    if !stream::streams(cfg) {
        return Err(ProviderError::config("Only Mistral's realtime model streams meeting audio."));
    }
    Ok(Box::new(MistralRealtime::new(cfg)?))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProviderId {
    OpenAi,
    Anthropic,
    Google,
    Mistral,
    Ollama,
    OpenRouter,
    Custom,
    Orukeet,
}

const PROVIDERS: [(ProviderId, &str, &str); 8] = [
    (ProviderId::OpenAi, "openai", "OpenAI"),
    (ProviderId::Anthropic, "anthropic", "Anthropic"),
    (ProviderId::Google, "google", "Google"),
    (ProviderId::Mistral, "mistral", "Mistral"),
    (ProviderId::Ollama, "ollama", "Ollama"),
    (ProviderId::OpenRouter, "openrouter", "OpenRouter"),
    (ProviderId::Custom, "custom", "Custom (OpenAI-compatible)"),
    (ProviderId::Orukeet, "orukeet", "Local (Orukeet)"),
];

impl ProviderId {
    pub fn parse(id: &str) -> Option<ProviderId> {
        PROVIDERS.iter().find(|(_, key, _)| *key == id).map(|(id, _, _)| *id)
    }

    fn entry(self) -> &'static (ProviderId, &'static str, &'static str) {
        PROVIDERS.iter().find(|(id, _, _)| *id == self).expect("every id has an entry")
    }

    pub fn as_str(self) -> &'static str {
        self.entry().1
    }

    pub fn label(self) -> &'static str {
        self.entry().2
    }

    pub fn supports_audio(self) -> bool {
        AUDIO_PROVIDER_IDS.contains(&self.as_str())
    }

    pub fn supports_rewrite(self) -> bool {
        REWRITE_PROVIDER_IDS.contains(&self.as_str())
    }

    /// The preset endpoints for an activity; the first one is the default.
    fn endpoints(self, activity: Activity) -> &'static [&'static str] {
        use {Activity::*, ProviderId::*};
        match (self, activity) {
            (OpenAi, Audio) => &["https://api.openai.com/v1/audio/transcriptions"],
            // GPT 5.5 and later only speak the Responses API (Ownkey issue #1), so it comes first.
            (OpenAi, Rewrite) => &["https://api.openai.com/v1/responses", "https://api.openai.com/v1/chat/completions"],
            (Anthropic, Rewrite) => &["https://api.anthropic.com/v1/messages"],
            (Google, _) => &["https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"],
            (Mistral, Audio) => &["https://api.mistral.ai/v1/audio/transcriptions"],
            (Mistral, Rewrite) => &["https://api.mistral.ai/v1/chat/completions"],
            (Ollama, Rewrite) => &["http://localhost:11434/api/chat", "https://ollama.com/api/chat"],
            (OpenRouter, Rewrite) => &["https://openrouter.ai/api/v1/chat/completions"],
            (Custom, Audio) => &["http://localhost:1234/v1/audio/transcriptions"],
            (Custom, Rewrite) => &["http://localhost:1234/v1/chat/completions"],
            _ => &[],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Activity {
    Audio,
    Rewrite,
}

/// A provider id from an id or a display label, case-insensitive and trimmed; `fallback` otherwise.
pub fn normalize_provider(value: &str, fallback: &str) -> String {
    let value = value.trim().to_lowercase();
    let by_label = || PROVIDERS.iter().find(|(_, _, label)| label.to_lowercase() == value);
    let found = PROVIDERS.iter().find(|(_, key, _)| *key == value).or_else(by_label);
    found.map_or(fallback, |(_, key, _)| key).to_string()
}

/// The label of a provider id or label; unknown values read as Mistral, as in Ownkey.
pub fn provider_label(provider: &str) -> &'static str {
    ProviderId::parse(&normalize_provider(provider, "mistral")).map_or("Mistral", ProviderId::label)
}

pub fn provider_endpoints(provider: &str, activity: Activity) -> &'static [&'static str] {
    ProviderId::parse(&normalize_provider(provider, "mistral")).map_or(&[], |id| id.endpoints(activity))
}

pub fn default_endpoint(provider: &str, activity: Activity) -> &'static str {
    provider_endpoints(provider, activity).first().copied().unwrap_or("")
}

pub fn provider_from_endpoint(endpoint: &str, fallback: &str) -> String {
    let parts = urls::split(endpoint.trim());
    let host = parts.hostname();
    let path = parts.path.trim_end_matches('/').to_lowercase();
    let api_path = ["/chat/completions", "/responses", "/audio/transcriptions"].iter().any(|s| path.ends_with(s));
    let rules = [
        (host.contains("anthropic"), "anthropic"),
        (host.contains("generativelanguage.googleapis"), "google"),
        (host.contains("mistral"), "mistral"),
        (host == "openrouter.ai", "openrouter"),
        (host.contains("openai"), "openai"),
        (!host.is_empty() && api_path, "custom"),
        (["localhost", "127.0.0.1", "::1", "ollama.com"].contains(&host.as_str()) || host.contains("ollama"), "ollama"),
    ];
    rules.iter().find(|(hit, _)| *hit).map_or(fallback, |(_, id)| id).to_string()
}

/// Whether Voice refuses a request when no API key is set.
pub fn provider_requires_key(provider: &str, endpoint: &str) -> bool {
    match normalize_provider(provider, "mistral").as_str() {
        "custom" | "orukeet" => false,
        "ollama" => endpoint_host(endpoint) == "ollama.com",
        _ => true,
    }
}

/// Whether a provider's key is the one in Settings > API keys.
pub fn shares_key(provider: &str) -> bool {
    SHARED_KEY_PROVIDER_IDS.contains(&provider)
}

/// The hosts a provider's key from Settings > API keys may go to: the HTTPS hosts of its preset
/// endpoints, such as `api.mistral.ai`. Empty for a provider without a shared key.
pub fn key_hosts(provider: &str) -> Vec<String> {
    let Some(id) = ProviderId::parse(provider).filter(|_| shares_key(provider)) else {
        return Vec::new();
    };
    let mut hosts: Vec<String> = Vec::new();
    for url in id.endpoints(Activity::Audio).iter().chain(id.endpoints(Activity::Rewrite)) {
        let parts = urls::split(url);
        let host = parts.hostname();
        if parts.scheme.eq_ignore_ascii_case("https") && !host.is_empty() && !hosts.contains(&host) {
            hosts.push(host);
        }
    }
    hosts
}

/// Whether a request for `provider` to `endpoint` may carry the provider's key from Settings > API keys:
/// only over HTTPS to one of its own hosts ([`key_hosts`]), on the default port and without user info. A
/// feature pointed at any other server, such as a local Ollama or a proxy, sends a key of its own.
pub fn shared_key_applies(provider: &str, endpoint: &str) -> bool {
    let parts = urls::split(endpoint.trim());
    parts.scheme.eq_ignore_ascii_case("https")
        && !parts.netloc.contains('@')
        && parts.port().is_none_or(|port| port == "443")
        && key_hosts(provider).contains(&parts.hostname())
}

/// Scheme, host and port of an endpoint, lowercased, with the scheme's default port filled in: the
/// server a key a form keeps for itself belongs to. "" without a host.
pub fn endpoint_origin(endpoint: &str) -> String {
    let parts = urls::split(endpoint.trim());
    let host = parts.hostname();
    if host.is_empty() {
        return String::new();
    }
    let scheme = parts.scheme.to_lowercase();
    let port = parts.port().unwrap_or(if scheme == "https" { "443" } else { "80" });
    format!("{scheme}://{host}:{port}")
}

/// Auth headers for a provider. An empty or blank key sends none; keys never go into URLs.
pub fn auth_headers(provider: &str, api_key: &str) -> Vec<(&'static str, String)> {
    let key = api_key.trim();
    let provider = normalize_provider(provider, "mistral");
    let mut headers = Vec::new();
    if provider == "anthropic" {
        headers.push(("anthropic-version", "2023-06-01".to_string()));
    }
    if !key.is_empty() {
        headers.push(match provider.as_str() {
            "anthropic" => ("x-api-key", key.to_string()),
            "google" => ("x-goog-api-key", key.to_string()),
            _ => ("Authorization", format!("Bearer {key}")),
        });
    }
    headers
}

pub fn model_url(endpoint: &str, model: &str) -> String {
    let model = model.trim();
    let encoded = urls::quote(model.strip_prefix("models/").unwrap_or(model), "-._:");
    if endpoint.contains("{model}") {
        return endpoint.replace("{model}", &encoded);
    }
    format!("{}/models/{encoded}:generateContent", endpoint.trim_end_matches('/'))
}

/// The model-list URL for an activity endpoint, including custom and self-hosted base URLs. Without
/// one, the provider's own list, which sits next to its default rewrite endpoint (none for Orukeet).
pub fn models_endpoint(provider: &str, activity_endpoint: &str) -> String {
    let id = normalize_provider(provider, "mistral");
    let endpoint = match activity_endpoint.trim() {
        "" => default_endpoint(&id, Activity::Rewrite),
        endpoint => endpoint,
    };
    let replace = |suffixes: &[&str], replacement| urls::replace_path_suffix(endpoint, suffixes, replacement);
    match id.as_str() {
        _ if endpoint.is_empty() => String::new(),
        "openai" | "custom" => replace(&["/audio/transcriptions", "/chat/completions", "/responses"], "/models"),
        "mistral" | "openrouter" => replace(&["/audio/transcriptions", "/chat/completions"], "/models"),
        "anthropic" => replace(&["/messages"], "/models"),
        "google" => {
            let parts = urls::split(endpoint);
            let base = parts.path.find("/models").map_or(parts.path.trim_end_matches('/'), |at| &parts.path[..at]);
            parts.with_path(&format!("{base}/models"))
        }
        _ => replace(&["/api/chat"], "/api/tags"),
    }
}

/// `text` with every non-empty secret replaced by `<redacted>`, the longest first so a whole goes first.
pub(crate) fn scrub_secrets(text: &str, secrets: &[String]) -> String {
    let mut ordered: Vec<&String> = secrets.iter().filter(|s| !s.is_empty()).collect();
    ordered.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
    ordered.into_iter().fold(text.to_string(), |text, secret| text.replace(secret.as_str(), "<redacted>"))
}

/// Ownkey's `describe_api_error`: keeps the provider's own explanation of a failed request (unlike
/// Ownkey's, also a FastAPI-style `detail` string); `status` is None when no response arrived. `secrets`
/// go from the explanation before it is cut to 220 characters, so one across the cut leaves no prefix.
pub(crate) fn describe_api_error_scrubbed(
    status: Option<u16>,
    reason: Option<&str>,
    body: &str,
    secrets: &[String],
) -> String {
    let Some(status) = status else {
        return "API request failed. No response was received.".to_string();
    };
    let detail = match serde_json::from_str::<Value>(body) {
        Ok(Value::Object(payload)) => payload.get("error").cloned().unwrap_or(Value::Object(payload)),
        _ => Value::Null,
    };
    let mut message = match detail {
        Value::Object(detail) => {
            let message = match detail.get("message") {
                Some(Value::String(text)) => text.clone(),
                Some(Value::Null | Value::Bool(false)) | None => String::new(),
                Some(other) => other.to_string(),
            };
            // Mistral, like other FastAPI servers, says why in `detail`: {"detail":"Invalid API Key"}.
            match detail.get("detail") {
                Some(Value::String(text)) if message.is_empty() => text.clone(),
                _ => message,
            }
        }
        Value::String(text) => text,
        _ => String::new(),
    };
    if message.is_empty() {
        message = body.trim().to_string();
    }
    if message.is_empty() {
        message = reason.filter(|r| !r.is_empty()).unwrap_or("Request rejected").to_string();
    }
    // Scrubbed as read, which can quote a secret the body escaped, and again once its whitespace
    // is collapsed, both before the cut.
    let message = scrub_secrets(&message, secrets);
    let collapsed = scrub_secrets(&crate::cleanup::collapse_whitespace(&message), secrets);
    format!("API error {status}: {}", collapsed.chars().take(220).collect::<String>())
}

/// What kind of failure a provider call had, so the app can tell them apart without reading the message.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    Auth,
    Network,
    Timeout,
    Provider,
    Config,
    LocalMissingModel,
}

/// A failed provider call. `message` is English and fit to show the user as is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderError {
    pub kind: ErrorKind,
    pub message: String,
}

impl ProviderError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> ProviderError {
        ProviderError { kind, message: message.into() }
    }

    pub fn config(message: impl Into<String>) -> ProviderError {
        ProviderError::new(ErrorKind::Config, message)
    }

    pub fn provider(message: impl Into<String>) -> ProviderError {
        ProviderError::new(ErrorKind::Provider, message)
    }
}

impl fmt::Display for ProviderError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ProviderError {}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Hints {
    pub vocabulary: Vec<String>,  // dictionary words the recognizer should prefer
    pub language: Option<String>, // an ISO 639-1 code; None or "auto" lets the provider detect it
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Recognized {
    pub text: String,
    pub language: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RewriteRequest {
    pub system: String,
    pub user: String,
    pub max_tokens: Option<u32>, // an output budget for long jobs; None keeps the short-rewrite defaults
}

pub trait SpeechToText: Send + Sync {
    /// pcm: 16 kHz mono i16. Returns plain text (may be empty) and an optional language.
    fn transcribe(&self, pcm: &[i16], hints: &Hints) -> Result<Recognized, ProviderError>;
}

pub trait Rewriter: Send + Sync {
    /// The rewritten text; empty when the model returned nothing.
    fn rewrite(&self, req: &RewriteRequest) -> Result<String, ProviderError>;
}

/// Which part of Voice the settings belong to, so errors point at the right Settings page.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Purpose {
    #[default]
    Dictation,
    Meetings,
    Rewrite,
}

#[derive(Clone, PartialEq)]
pub struct ProviderConfig {
    pub provider: String,
    pub api_key: String,
    pub endpoint: String,
    pub model: String,
    pub timeout: Duration,
    pub purpose: Purpose,
}

impl Default for ProviderConfig {
    fn default() -> Self {
        let (provider, api_key, endpoint, model) = Default::default();
        ProviderConfig { provider, api_key, endpoint, model, timeout: DICTATION_TIMEOUT, purpose: Purpose::Dictation }
    }
}

impl fmt::Debug for ProviderConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProviderConfig")
            .field("provider", &self.provider)
            .field("api_key", &redacted(&self.api_key))
            .field("endpoint", &self.endpoint)
            .field("model", &self.model)
            .field("timeout", &self.timeout)
            .field("purpose", &self.purpose)
            .finish()
    }
}

/// What a `Debug` shows in place of an API key: `<redacted>`, or nothing for an empty key.
pub fn redacted(key: &str) -> &'static str {
    if key.is_empty() {
        ""
    } else {
        "<redacted>"
    }
}

/// What a feature without its provider's key says, in the tray and in Settings, naming the one place
/// to add it: Settings > API keys at the provider's own hosts, else the feature's own form, which names
/// that other server. The pill reads "Add an API key" for it: it starts "No " and holds "API key set".
pub fn missing_key_message(provider: &str, endpoint: &str, purpose: Purpose) -> String {
    if !shared_key_applies(provider, endpoint) {
        let host = endpoint_host(endpoint);
        let server = if host.is_empty() { "this server".to_string() } else { host };
        let page = if purpose == Purpose::Rewrite { "Settings > Rewriting" } else { audio_settings_page(purpose) };
        return format!("No API key set for {server}. Add it in {page}.");
    }
    let label = provider_label(provider);
    let feature = match purpose {
        Purpose::Dictation => "",
        Purpose::Rewrite => " for rewriting",
        Purpose::Meetings => " for meeting transcription",
    };
    format!("No {label} API key set{feature}. Add it in Settings > API keys.")
}

fn audio_settings_page(purpose: Purpose) -> &'static str {
    match purpose {
        Purpose::Meetings => "Settings > Meetings > Transcription",
        _ => "Settings > Transcription",
    }
}

/// The recognizer for a provider choice. Orukeet runs on `local` and never falls back to a
/// cloud provider; every other choice is checked here, before any audio is recorded or sent.
pub fn speech_to_text(cfg: &ProviderConfig, local: &LocalEngine) -> Result<Box<dyn SpeechToText>, ProviderError> {
    let page = audio_settings_page(cfg.purpose);
    // Differs from Ownkey on purpose: an unknown provider is an error, not silently Mistral.
    let id = ProviderId::parse(&normalize_provider(&cfg.provider, ""))
        .ok_or_else(|| ProviderError::config(format!("Choose a transcription provider in {page}.")))?;
    if id == ProviderId::Orukeet {
        return Ok(Box::new(local.clone()));
    }
    if !id.supports_audio() {
        let message = format!("{} does not provide a supported audio transcription API.", id.label());
        return Err(ProviderError::config(message));
    }
    if cfg.model.trim().is_empty() {
        return Err(ProviderError::config("Select an audio model in Settings."));
    }
    if cfg.endpoint.trim().is_empty() {
        return Err(ProviderError::config(format!("Choose an audio endpoint in {page}.")));
    }
    if provider_requires_key(id.as_str(), &cfg.endpoint) && cfg.api_key.trim().is_empty() {
        return Err(ProviderError::new(ErrorKind::Auth, missing_key_message(id.as_str(), &cfg.endpoint, cfg.purpose)));
    }
    Ok(Box::new(cloud::CloudSpeech::new(id, cfg)))
}

pub fn rewriter(cfg: &ProviderConfig) -> Result<Box<dyn Rewriter>, ProviderError> {
    // An unknown or retired provider (such as Ownkey's local_rewrite) is refused, never guessed.
    let id = ProviderId::parse(&normalize_provider(&cfg.provider, "")).filter(|id| id.supports_rewrite());
    let id = id.ok_or_else(|| ProviderError::config("This provider does not support rewriting."))?;
    if cfg.model.trim().is_empty() {
        return Err(ProviderError::config("Select a rewrite model in Settings."));
    }
    if cfg.endpoint.trim().is_empty() {
        return Err(ProviderError::config("Choose a rewrite endpoint in Settings > Rewriting."));
    }
    // Differs from Ownkey on purpose: auto-rewrite now gets the same key check as a voice edit,
    // instead of sending an unauthenticated request and failing with a 401.
    if provider_requires_key(id.as_str(), &cfg.endpoint) && cfg.api_key.trim().is_empty() {
        let message = missing_key_message(id.as_str(), &cfg.endpoint, Purpose::Rewrite);
        return Err(ProviderError::new(ErrorKind::Auth, message));
    }
    Ok(Box::new(rewrite::CloudRewriter::new(id, cfg)))
}
