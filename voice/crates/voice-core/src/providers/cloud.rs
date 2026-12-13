//! Cloud transcription (`transcribe_audio`, `providers.py:242-321`).

use base64::Engine as _;
use serde_json::{json, Value};

use super::http::Http;
use super::multipart::Multipart;
use super::{
    auth_headers, model_url, wav_bytes, Hints, ProviderConfig, ProviderError, ProviderId, Recognized, SpeechToText,
};

const GEMINI_INSTRUCTION: &str =
    "Transcribe the speech in this audio exactly. Return only the transcript, without timestamps, labels, or commentary.";

pub(crate) struct CloudSpeech {
    id: ProviderId,
    api_key: String,
    endpoint: String,
    model: String,
    http: Http,
}

impl CloudSpeech {
    pub fn new(id: ProviderId, cfg: &ProviderConfig) -> CloudSpeech {
        let (api_key, endpoint, model) = (cfg.api_key.clone(), cfg.endpoint.trim().to_string(), cfg.model.clone());
        CloudSpeech { id, api_key, endpoint, model, http: Http::new(cfg.timeout, id.label()) }
    }

    fn multipart(
        &self,
        wav: &[u8],
        language: Option<&str>,
        vocabulary: &[String],
    ) -> Result<Recognized, ProviderError> {
        let mut form = Multipart::new();
        // The model goes out as typed, as Ownkey sent it.
        form.text("model", &self.model);
        if let Some(language) = language {
            form.text("language", language);
        }
        if self.id == ProviderId::Mistral {
            // Mistral takes the dictionary as one repeated field per term.
            vocabulary.iter().for_each(|term| form.text("context_bias", term));
        } else if !vocabulary.is_empty() {
            form.text("prompt", &vocabulary.join(", "));
        }
        form.file("file", "audio.wav", "audio/wav", wav);
        let (content_type, body) = form.finish();
        let headers = auth_headers(self.id.as_str(), &self.api_key);
        let payload = self.http.post(&self.endpoint, &headers, &content_type, &body)?.json(self.id.label())?;
        let language = payload.get("language").and_then(Value::as_str).filter(|code| !code.is_empty());
        Ok(Recognized { text: text_field(payload.get("text")), language: language.map(str::to_string) })
    }

    fn gemini(&self, wav: &[u8], language: Option<&str>, vocabulary: &[String]) -> Result<Recognized, ProviderError> {
        let language = match language {
            Some(code) => format!(" The expected language is {code}."),
            None => " Detect the language automatically.".to_string(),
        };
        let terms = match vocabulary {
            [] => String::new(),
            terms => format!(" Expected names and terms: {}.", terms.join(", ")),
        };
        let audio = base64::engine::general_purpose::STANDARD.encode(wav);
        let body = json!({
            "contents": [{
                "role": "user",
                "parts": [
                    {"text": format!("{GEMINI_INSTRUCTION}{language}{terms}")},
                    {"inline_data": {"mime_type": "audio/wav", "data": audio}},
                ],
            }],
            "generationConfig": {"temperature": 0},
        });
        let headers = auth_headers(self.id.as_str(), &self.api_key);
        let url = model_url(&self.endpoint, &self.model);
        let body = serde_json::to_vec(&body).unwrap_or_default();
        let payload = self.http.post(&url, &headers, "application/json", &body)?.json(self.id.label())?;
        Ok(Recognized { text: gemini_text(&payload)?, language: None })
    }
}

impl SpeechToText for CloudSpeech {
    fn transcribe(&self, pcm: &[i16], hints: &Hints) -> Result<Recognized, ProviderError> {
        let vocabulary: Vec<String> =
            hints.vocabulary.iter().map(|term| term.trim().to_string()).filter(|term| !term.is_empty()).collect();
        let language = hints.language.as_deref().map(str::trim);
        let language = language.filter(|code| !code.is_empty() && !code.eq_ignore_ascii_case("auto"));
        let wav = wav_bytes(pcm, 16_000);
        match self.id {
            ProviderId::Google => self.gemini(&wav, language, &vocabulary),
            _ => self.multipart(&wav, language, &vocabulary),
        }
    }
}

/// Text of `candidates[0].content.parts`, refusing a reply cut off at the output limit.
pub(crate) fn gemini_text(payload: &Value) -> Result<String, ProviderError> {
    let candidate = payload.get("candidates").and_then(|c| c.get(0));
    // Differs from Ownkey on purpose: Ownkey returned whatever Gemini wrote before its limit.
    if candidate.and_then(|c| c.get("finishReason")).and_then(Value::as_str) == Some("MAX_TOKENS") {
        return Err(super::rewrite::output_limit_error());
    }
    let parts = candidate.and_then(|c| c.get("content")).and_then(|c| c.get("parts")).and_then(Value::as_array);
    let text: String =
        parts.into_iter().flatten().filter_map(|part| part.get("text").and_then(Value::as_str)).collect();
    Ok(text.trim().to_string())
}

fn text_field(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.trim().to_string(),
        // Differs from Ownkey on purpose: Python turned `"text": null` into the word "None".
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}
