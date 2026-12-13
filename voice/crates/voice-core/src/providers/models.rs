//! Model lists for the Refresh button in Settings (`list_available_models`, `providers.py:464-526`).

use serde_json::Value;

use super::http::Http;
use super::{
    auth_headers, models_endpoint, normalize_provider, Activity, ProviderConfig, ProviderError, ProviderId,
    MODELS_TIMEOUT, ORUKEET_MODEL_ID,
};

/// The models a provider offers, deduplicated and sorted case-insensitively. Only `provider`,
/// `api_key` and `endpoint` of `cfg` are used; the call waits at most 15 seconds.
pub fn list_models(activity: Activity, cfg: &ProviderConfig) -> Result<Vec<String>, ProviderError> {
    // Differs from Ownkey on purpose: an unknown provider is an error, not silently Mistral.
    let id = ProviderId::parse(&normalize_provider(&cfg.provider, ""))
        .ok_or_else(|| ProviderError::config("Choose a provider in Settings first."))?;
    match activity {
        Activity::Audio if id == ProviderId::Orukeet => return Ok(vec![ORUKEET_MODEL_ID.to_string()]),
        Activity::Rewrite if id == ProviderId::Orukeet => {
            return Err(ProviderError::config("Orukeet does not support rewriting."))
        }
        Activity::Audio if !id.supports_audio() => {
            let message = format!("{} does not provide a supported audio transcription API.", id.label());
            return Err(ProviderError::config(message));
        }
        Activity::Rewrite if !id.supports_rewrite() => {
            return Err(ProviderError::config("This provider does not support rewriting."))
        }
        _ => {}
    }
    let query: &[(&str, &str)] = match id {
        ProviderId::Anthropic => &[("limit", "1000")],
        ProviderId::Google => &[("pageSize", "1000")],
        _ => &[],
    };
    let http = Http::new(cfg.timeout.min(MODELS_TIMEOUT), id.label()).with_secrets(&[cfg.api_key.trim().to_string()]);
    let url = models_endpoint(id.as_str(), &cfg.endpoint);
    let payload = http.get(&url, &auth_headers(id.as_str(), &cfg.api_key), query)?.json(id.label())?;
    // Stripped, without empties or exact duplicates, sorted by lowercase and then by the original
    // text so ties have a fixed order.
    let mut models: Vec<String> =
        parse_models(id, &payload).iter().map(|model| model.trim().to_string()).filter(|m| !m.is_empty()).collect();
    models.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| a.cmp(b)));
    models.dedup();
    Ok(models)
}

fn parse_models(id: ProviderId, payload: &Value) -> Vec<String> {
    let items = |key: &str| payload.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    fn text(value: Option<&Value>) -> Option<&str> {
        value.and_then(Value::as_str).filter(|text| !text.is_empty())
    }
    match id {
        ProviderId::Google => items("models")
            .iter()
            .filter(|item| {
                let supported = item.get("supportedGenerationMethods").or_else(|| item.get("supportedActions"));
                supported.and_then(Value::as_array).is_none_or(|methods| {
                    methods.is_empty() || methods.iter().any(|m| m.as_str() == Some("generateContent"))
                })
            })
            .filter_map(|item| {
                let id = text(item.get("baseModelId")).or_else(|| text(item.get("name")))?;
                Some(id.strip_prefix("models/").unwrap_or(id).to_string())
            })
            .collect(),
        ProviderId::Ollama => items("models")
            .iter()
            .filter_map(|item| text(item.get("name")).or_else(|| text(item.get("model"))).map(str::to_string))
            .collect(),
        _ => {
            let list = if let Value::Array(list) = payload { list.clone() } else { items("data") };
            list.iter()
                .filter_map(|item| match item.as_object()?.get("id")? {
                    Value::String(id) => Some(id.clone()),
                    Value::Null => None,
                    other => Some(other.to_string()),
                })
                .collect()
        }
    }
}
