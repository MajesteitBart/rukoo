//! Providers against local HTTP servers: a Google transcription, redirects that are never followed, and
//! where a missing key is added. No test talks to a real provider or uses a real key.

mod support;

use std::net::TcpListener;
use std::thread;
use std::time::Duration;

use base64::Engine as _;
use serde_json::json;
use support::{FakeServer, Reply, TempDir};
use voice_core::local::{LocalEngine, LocalOptions};
use voice_core::providers::stream::StreamSession;
use voice_core::providers::{
    list_models, rewriter, speech_to_text, wav_bytes, Activity, ErrorKind, Hints, MistralRealtime, ProviderConfig,
    Purpose, RewriteRequest,
};
use voice_core::ModelRegistry;

#[test]
fn google_transcription_uses_inline_wav_and_the_model_url() {
    let server = FakeServer::always(Reply::json(
        200,
        json!({"candidates": [{"content": {"parts": [{"text": "hello "}, "skip me", {"text": "world"}]}}]}),
    ));
    let audio = vec![120i16; 1600];
    let dir = TempDir::new("google-stt");
    let local = local_engine(&dir);
    let endpoint = server.url("/v1beta/models/{model}:generateContent");
    let config = provider("google", "gemini-key", &endpoint, "gemini-test", Purpose::Dictation);
    let hints = Hints { vocabulary: vec!["Ownkey".into(), "Bart".into()], language: Some("en".into()) };
    let result = speech_to_text(&config, &local).unwrap().transcribe(&audio, &hints).unwrap();
    assert_eq!(result.text, "hello world");
    let request = server.only_request();
    assert_eq!(request.path(), "/v1beta/models/gemini-test:generateContent");
    assert_eq!(request.header("x-goog-api-key"), Some("gemini-key"));
    assert!(request.header("authorization").is_none());
    let body = request.json();
    assert_eq!(body["contents"][0]["role"], "user");
    assert_eq!(
        body["contents"][0]["parts"][0]["text"],
        "Transcribe the speech in this audio exactly. Return only the transcript, without timestamps, labels, or commentary. The expected language is en. Expected names and terms: Ownkey, Bart."
    );
    let inline = &body["contents"][0]["parts"][1]["inline_data"];
    assert_eq!(inline["mime_type"], "audio/wav");
    assert_eq!(
        inline["data"].as_str().unwrap(),
        base64::engine::general_purpose::STANDARD.encode(wav_bytes(&audio, 16_000))
    );
    assert_eq!(body["generationConfig"], json!({"temperature": 0}));
}

fn provider(id: &str, key: &str, endpoint: &str, model: &str, purpose: Purpose) -> ProviderConfig {
    ProviderConfig {
        provider: id.into(),
        api_key: key.into(),
        endpoint: endpoint.into(),
        model: model.into(),
        timeout: Duration::from_secs(5),
        purpose,
    }
}

fn local_engine(dir: &TempDir) -> LocalEngine {
    LocalEngine::new(LocalOptions::new(ModelRegistry::new(dir.path()).with_ownkey_models(None)))
}

#[test]
fn a_redirect_is_never_followed_with_the_key() {
    // The second server stands for another host: nothing may reach it. ureq keeps Google's and Anthropic's
    // key headers on a redirect, so following one would hand them the key.
    let elsewhere = FakeServer::always(Reply::json(200, json!({})));
    let target = elsewhere.url("/collect");
    let redirecting = FakeServer::start(move |request| {
        let status = match request.path() {
            path if path.contains("generateContent") => 301,
            path if path.ends_with("/messages") => 308,
            path if path.ends_with("/models") => 302,
            _ => 307,
        };
        Reply::redirect(status, &target)
    });
    let key = "sk-redirect-test-0123";
    let dir = TempDir::new("redirects");
    let local = local_engine(&dir);
    let at = |id: &str, path: &str, model: &str| provider(id, key, &redirecting.url(path), model, Purpose::Dictation);
    let stt = |cfg: ProviderConfig| speech_to_text(&cfg, &local).unwrap().transcribe(&[0; 1600], &Hints::default());
    let request = RewriteRequest { system: "s".into(), user: "u".into(), max_tokens: None };
    let errors = [
        stt(at("openai", "/v1/audio/transcriptions", "whisper-1")).unwrap_err(),
        stt(at("google", "/v1beta/models/{model}:generateContent", "gemini-test")).unwrap_err(),
        rewriter(&at("anthropic", "/v1/messages", "claude-test")).unwrap().rewrite(&request).unwrap_err(),
        list_models(Activity::Rewrite, &at("mistral", "/v1/chat/completions", "")).unwrap_err(),
    ];
    for error in &errors {
        assert_eq!(error.kind, ErrorKind::Provider, "{error}");
        assert!(error.message.contains(") to 127.0.0.1. Voice doesn't follow redirects"), "{error}");
        assert!(!error.message.contains(key), "{error}");
    }
    assert!(elsewhere.requests().is_empty(), "a redirect reached the other host");
    // The first server did get each request, with its own key header.
    let seen = redirecting.requests();
    assert_eq!(seen.len(), 4);
    assert_eq!(seen[0].header("authorization"), Some(format!("Bearer {key}").as_str()));
    assert_eq!(seen[1].header("x-goog-api-key"), Some(key));
    assert_eq!(seen[2].header("x-api-key"), Some(key));

    // Nor is a redirect of Mistral's realtime handshake.
    let elsewhere = TcpListener::bind("127.0.0.1:0").unwrap();
    elsewhere.set_nonblocking(true).unwrap();
    let port = elsewhere.local_addr().unwrap().port();
    let realtime = FakeServer::always(Reply::redirect(307, &format!("wss://127.0.0.1:{port}/v1/realtime")));
    let endpoint = realtime.url("/v1/audio/transcriptions");
    let cfg = provider("mistral", key, &endpoint, "voxtral-mini-transcribe-realtime-2507", Purpose::Meetings);
    let error = MistralRealtime::new(&cfg).unwrap().open(&StreamSession::default()).err().unwrap();
    assert_eq!(error.kind, ErrorKind::Provider);
    assert!(error.message.contains("redirect (HTTP 307) to 127.0.0.1.") && !error.message.contains(key), "{error}");
    thread::sleep(Duration::from_millis(200));
    assert!(elsewhere.accept().is_err(), "the client followed the redirect");
}

#[test]
fn a_missing_key_points_to_api_keys_or_to_the_form_of_another_server() {
    let dir = TempDir::new("missing-keys");
    let local = local_engine(&dir);
    let proxy = "https://proxy.example.com/v1/audio/transcriptions";
    let audio = "https://api.openai.com/v1/audio/transcriptions";
    for (id, endpoint, purpose, message) in [
        ("openai", audio, Purpose::Dictation, "No OpenAI API key set. Add it in Settings > API keys."),
        (
            "mistral",
            "https://api.mistral.ai/v1/audio/transcriptions",
            Purpose::Meetings,
            "No Mistral API key set for meeting transcription. Add it in Settings > API keys.",
        ),
        // Through a proxy API keys can't help; the form's key field can.
        (
            "mistral",
            proxy,
            Purpose::Dictation,
            "No API key set for proxy.example.com. Add it in Settings > Transcription.",
        ),
        (
            "mistral",
            proxy,
            Purpose::Meetings,
            "No API key set for proxy.example.com. Add it in Settings > Meetings > Transcription.",
        ),
    ] {
        let error = speech_to_text(&provider(id, " ", endpoint, "m", purpose), &local).err().unwrap();
        assert_eq!((error.kind, error.message.as_str()), (ErrorKind::Auth, message));
    }
    for (endpoint, message) in [
        ("https://api.openai.com/v1/responses", "No OpenAI API key set for rewriting. Add it in Settings > API keys."),
        (
            "https://proxy.example.com/v1/responses",
            "No API key set for proxy.example.com. Add it in Settings > Rewriting.",
        ),
    ] {
        let error = rewriter(&provider("openai", "", endpoint, "gpt", Purpose::Rewrite)).err().unwrap();
        assert_eq!((error.kind, error.message.as_str()), (ErrorKind::Auth, message));
    }
    let realtime = provider("mistral", "", "https://api.mistral.ai/v1/audio/transcriptions", "v", Purpose::Meetings);
    let error = MistralRealtime::new(&realtime).err().unwrap();
    assert_eq!(error.message, "No Mistral API key set for meeting transcription. Add it in Settings > API keys.");
}

#[test]
fn list_models_scrubs_its_api_key_from_provider_errors() {
    let key = "sk-models-echo-secret-98765";
    let server =
        FakeServer::always(Reply::json(401, json!({ "error": { "message": format!("Invalid API key: {key}") } })));
    let cfg = provider("mistral", key, &server.url("/v1/chat/completions"), "", Purpose::Rewrite);
    let error = list_models(Activity::Rewrite, &cfg).unwrap_err();
    assert_eq!(error.kind, ErrorKind::Auth);
    assert!(error.message.contains("<redacted>"), "{error}");
    assert!(!error.message.contains(key), "{error}");
    let redirect = FakeServer::always(Reply::redirect(302, &format!("https://{key}.example.com/v1/models")));
    let cfg = provider("mistral", key, &redirect.url("/v1/chat/completions"), "", Purpose::Rewrite);
    let error = list_models(Activity::Rewrite, &cfg).unwrap_err();
    assert_eq!(error.kind, ErrorKind::Provider);
    assert!(error.message.contains("<redacted>"), "{error}");
    assert!(!error.message.contains(key), "{error}");
}
