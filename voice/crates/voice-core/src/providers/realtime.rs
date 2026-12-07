//! Mistral's realtime transcription (`voxtral-mini-transcribe-realtime-*`) over a blocking WebSocket, one
//! session per track: `session.update`, `input_audio.append` (base64 s16le PCM at 16 kHz), `input_audio.end`;
//! Mistral answers with `transcription.text.delta` or `transcription.segment` (with `speaker_id` when
//! diarizing) and ends with `transcription.done`. `poll` waits with a read timeout, so no async runtime.

use std::fmt;
use std::io;
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{json, Map, Value};
use tungstenite::client::IntoClientRequest;
use tungstenite::error::ProtocolError;
use tungstenite::http::header::{HeaderValue, AUTHORIZATION, TRANSFER_ENCODING, USER_AGENT};
use tungstenite::http::Response;
use tungstenite::protocol::CloseFrame;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Error as WsError, HandshakeError, Message, WebSocket};

use super::http::{invalid_endpoint, network_error, redirect_error, status_kind, timeout_error};
use super::stream::{SpeechStream, StreamEvent, StreamSession, StreamingSpeech};
use super::urls::{quote, split};
use super::{
    audio_settings_page, describe_api_error_scrubbed, redacted, scrub_secrets, ErrorKind, ProviderConfig,
    ProviderError, Purpose,
};

const LABEL: &str = "Mistral";
/// How long Voice waits for the connection, the handshake, `session.updated` and each write.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Mistral accepts at most eight `speaker_references`.
const MAX_REFERENCES: usize = 8;
/// The read timeout while collecting messages that already arrived after the first.
pub(crate) const DRAIN: Duration = Duration::from_millis(1);
/// How long a failed write looks for an `error` event that explains it.
pub(crate) const WRITE_FAILURE_READ: Duration = Duration::from_millis(200);
/// The longest single wait, so adding a `poll` wait or connect timeout to the clock can't overflow.
pub(crate) const MAX_WAIT: Duration = Duration::from_secs(24 * 60 * 60);

pub(crate) fn deadline_after(wait: Duration) -> Instant {
    Instant::now() + wait.min(MAX_WAIT)
}

/// The `target_streaming_delay_ms` for a requested delay. Mistral only takes 80 to 1200 ms or 2400 ms
/// and refuses others with an error event, so Voice rounds to a multiple of 80 ms; 0 means 480 ms.
fn streaming_delay_ms(requested: u32) -> u32 {
    match requested {
        0 => 480,
        1800.. => 2400,
        ms => (ms.saturating_add(40) / 80 * 80).clamp(80, 1200),
    }
}

/// The socket URL for a meeting endpoint: `https` becomes `wss`, the path gets `/realtime` and the
/// query `model=<model>`. `ws://` only for a loopback host.
fn realtime_url(endpoint: &str, model: &str) -> Result<String, ProviderError> {
    let (endpoint, model) = (endpoint.trim(), model.trim());
    let page = audio_settings_page(Purpose::Meetings);
    if endpoint.is_empty() {
        return Err(ProviderError::config(format!("Choose an audio endpoint in {page}.")));
    }
    if model.is_empty() {
        return Err(ProviderError::config("Select an audio model in Settings."));
    }
    let parts = split(endpoint);
    let host = parts.hostname();
    if host.is_empty() || host.contains(['/', '\\', ' ']) {
        return Err(invalid_endpoint(endpoint));
    }
    let port = parts.port().map(|port| port.parse::<u16>().map_err(|_| invalid_endpoint(endpoint))).transpose()?;
    let scheme = match parts.scheme.to_ascii_lowercase().as_str() {
        "https" | "wss" => "wss",
        "http" | "ws" if is_loopback(&host) => "ws",
        "http" | "ws" => {
            return Err(ProviderError::config(format!(
                "Mistral's realtime stream needs a secure connection. Use an https:// address for {host} in {page}."
            )))
        }
        _ => return Err(invalid_endpoint(endpoint)),
    };
    let mut path = parts.path.trim_end_matches('/').to_string();
    if !path.ends_with("/realtime") {
        path.push_str("/realtime");
    }
    let host = if host.contains(':') { format!("[{host}]") } else { host };
    let netloc = if let Some(port) = port { format!("{host}:{port}") } else { host };
    Ok(format!("{scheme}://{netloc}{path}?model={}", quote(model, "")))
}

/// Hosts that never leave this computer: the only ones allowed an unencrypted socket.
pub(crate) fn is_loopback(host: &str) -> bool {
    host == "localhost" || host == "::1" || host.parse::<Ipv4Addr>().is_ok_and(|address| address.is_loopback())
}

/// A meeting provider config for Mistral's realtime model. The key never appears in `Debug` or errors.
pub struct MistralRealtime {
    endpoint: String,
    model: String,
    api_key: String,
}

impl fmt::Debug for MistralRealtime {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MistralRealtime")
            .field("endpoint", &self.endpoint)
            .field("model", &self.model)
            .field("api_key", &redacted(&self.api_key))
            .field("connect_timeout", &CONNECT_TIMEOUT)
            .finish()
    }
}

impl MistralRealtime {
    pub fn new(cfg: &ProviderConfig) -> Result<MistralRealtime, ProviderError> {
        realtime_url(&cfg.endpoint, &cfg.model)?;
        if cfg.api_key.trim().is_empty() {
            return Err(ProviderError::config(super::missing_key_message(
                &cfg.provider,
                &cfg.endpoint,
                Purpose::Meetings,
            )));
        }
        let [endpoint, model, api_key] = [&cfg.endpoint, &cfg.model, &cfg.api_key].map(|text| text.trim().to_string());
        Ok(MistralRealtime { endpoint, model, api_key })
    }

    /// Opens a session: connects, sends `session.update` and waits for `session.updated`.
    pub fn open(&self, session: &StreamSession) -> Result<MistralStream, ProviderError> {
        self.open_inner(session).map_err(|error| scrub(&self.api_key, error))
    }

    fn open_inner(&self, session: &StreamSession) -> Result<MistralStream, ProviderError> {
        let url = realtime_url(&self.endpoint, &self.model)?;
        let page = audio_settings_page(Purpose::Meetings);
        let mut request = url.as_str().into_client_request().map_err(|_| invalid_endpoint(&self.endpoint))?;
        let mut auth = HeaderValue::from_str(&format!("Bearer {}", self.api_key)).map_err(|_| {
            ProviderError::config(format!(
                "The API key for meeting transcription has characters that can't be sent. Check it in {page}."
            ))
        })?;
        auth.set_sensitive(true);
        request.headers_mut().insert(AUTHORIZATION, auth);
        let agent = HeaderValue::from_static(concat!("rukoo-voice/", env!("CARGO_PKG_VERSION")));
        request.headers_mut().insert(USER_AGENT, agent);
        let tcp = connect_tcp(&url, CONNECT_TIMEOUT, LABEL)?;
        let _ = tcp.set_nodelay(true);
        // Set on this handle: on Windows a timeout set through a `try_clone` handle doesn't
        // reach reads on the original.
        tcp.set_read_timeout(Some(CONNECT_TIMEOUT))
            .and_then(|()| tcp.set_write_timeout(Some(CONNECT_TIMEOUT)))
            .map_err(|_| network_error(&url))?;
        let ws = match tungstenite::client_tls_with_config(request, tcp, None, None) {
            Ok((ws, _response)) => ws,
            // tungstenite's handshake on Voice's own stream never follows a redirect: say so, as for
            // the other provider requests.
            Err(HandshakeError::Failure(WsError::Http(response))) if response.status().is_redirection() => {
                let location = response.headers().get("location").and_then(|value| value.to_str().ok());
                return Err(redirect_error(LABEL, response.status().as_u16(), location.unwrap_or_default()));
            }
            Err(HandshakeError::Failure(WsError::Http(response))) => {
                let status = response.status();
                let body = handshake_body(&response);
                let message = describe_api_error_scrubbed(Some(status.as_u16()), status.canonical_reason(), &body, &[]);
                return Err(ProviderError::new(status_kind(status.as_u16()), message));
            }
            Err(HandshakeError::Failure(WsError::Url(_) | WsError::HttpFormat(_))) => {
                return Err(invalid_endpoint(&self.endpoint))
            }
            Err(HandshakeError::Failure(other)) => return Err(transport_error(other, &url)),
            // A read timeout during the handshake shows up as an interrupted handshake on Unix.
            Err(HandshakeError::Interrupted(_)) => return Err(timeout_error(LABEL, CONNECT_TIMEOUT)),
        };
        let secret = self.api_key.clone();
        let mut stream = MistralStream {
            ws,
            url,
            secret,
            queued: Vec::new(),
            failed: None,
            ended: false,
            done: false,
            closed: false,
        };
        stream.send(session_update(session))?;
        let deadline = deadline_after(CONNECT_TIMEOUT);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(timeout_error(LABEL, CONNECT_TIMEOUT));
            }
            let mut received = Vec::new();
            stream.read_into(&mut received, left);
            if let Some(error) = received.iter().find(|message| event_type(message) == "error") {
                return Err(event_error(error));
            }
            let updated = received.iter().any(|message| event_type(message) == "session.updated");
            stream.queued.extend(received);
            if updated {
                return Ok(stream);
            }
            if let Some(error) = &stream.failed {
                return Err(error.clone());
            }
        }
    }
}

/// Each of the URL's host addresses in turn, each given `timeout`; errors name the host only.
pub(crate) fn connect_tcp(url: &str, timeout: Duration, label: &str) -> Result<TcpStream, ProviderError> {
    let parts = split(url);
    let host = parts.hostname();
    let default_port = if parts.scheme == "wss" { 443 } else { 80 };
    let port = parts.port().and_then(|port| port.parse::<u16>().ok()).unwrap_or(default_port);
    let addresses: Vec<SocketAddr> = (host.as_str(), port).to_socket_addrs().map_err(|_| network_error(url))?.collect();
    let mut timed_out = false;
    for address in &addresses {
        match TcpStream::connect_timeout(address, timeout) {
            Ok(stream) => return Ok(stream),
            Err(error) => timed_out |= is_timeout(&error),
        }
    }
    Err(if timed_out { timeout_error(label, timeout) } else { network_error(url) })
}

pub(crate) fn socket_of(ws: &WebSocket<MaybeTlsStream<TcpStream>>) -> Option<&TcpStream> {
    match ws.get_ref() {
        MaybeTlsStream::Plain(socket) => Some(socket),
        MaybeTlsStream::Rustls(tls) => Some(&tls.sock),
        _ => None,
    }
}

/// The body of a refused handshake as text. tungstenite hands over the bytes after the headers as they
/// are, so a chunked body, which is how Mistral sends its 401, still holds the chunk sizes: taken out here.
pub(crate) fn handshake_body(response: &Response<Option<Vec<u8>>>) -> String {
    let raw = response.body().as_deref().unwrap_or_default();
    let chunked = response
        .headers()
        .get_all(TRANSFER_ENCODING)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .any(|value| value.to_ascii_lowercase().contains("chunked"));
    let body = if chunked { dechunk(raw).unwrap_or_else(|| raw.to_vec()) } else { raw.to_vec() };
    String::from_utf8_lossy(&body).into_owned()
}

/// The data of a chunked body, as far as it arrived. `None` when it doesn't start with a chunk.
fn dechunk(mut raw: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut first = true;
    loop {
        let size = raw.windows(2).position(|pair| pair == b"\r\n").and_then(|end| {
            let line = std::str::from_utf8(&raw[..end]).ok()?;
            let size = usize::from_str_radix(line.split(';').next()?.trim(), 16).ok()?;
            raw = &raw[end + 2..];
            Some(size)
        });
        let Some(size) = size else {
            return (!first).then_some(out);
        };
        first = false;
        if size == 0 {
            return Some(out);
        }
        let take = size.min(raw.len());
        out.extend_from_slice(&raw[..take]);
        raw = &raw[take..];
        if take < size {
            return Some(out);
        }
        raw = raw.strip_prefix(b"\r\n").unwrap_or(raw);
    }
}

/// Belt and braces: a server could echo the key in a refusal, an `error` event or a close reason.
pub(crate) fn scrub(secret: &str, mut error: ProviderError) -> ProviderError {
    error.message = scrub_secrets(&error.message, &[secret.to_string()]);
    error
}

impl StreamingSpeech for MistralRealtime {
    fn connect(&self, session: &StreamSession) -> Result<Box<dyn SpeechStream>, ProviderError> {
        Ok(Box::new(self.open(session)?))
    }
}

/// The `session.update` message. Reference clips need `diarize`, so they go only with it.
fn session_update(session: &StreamSession) -> Value {
    let mut fields = Map::new();
    fields.insert("audio_format".into(), json!({"encoding": "pcm_s16le", "sample_rate": 16_000}));
    fields.insert("target_streaming_delay_ms".into(), json!(streaming_delay_ms(session.delay_ms)));
    fields.insert("diarize".into(), json!(session.diarize));
    let language = session.language.as_deref().map(str::trim);
    if let Some(language) = language.filter(|code| !code.is_empty() && !code.eq_ignore_ascii_case("auto")) {
        fields.insert("language".into(), json!(language));
    }
    let bias: Vec<&str> = session.context_bias.iter().map(|term| term.trim()).filter(|term| !term.is_empty()).collect();
    if !bias.is_empty() {
        fields.insert("context_bias".into(), json!(bias));
    }
    if session.diarize && !session.references.is_empty() {
        let references = session.references.iter().take(MAX_REFERENCES);
        let references = references.map(|(name, wav)| (name.clone(), Value::String(base64_text(wav)))).collect();
        fields.insert("speaker_references".into(), Value::Object(references));
    }
    json!({"type": "session.update", "session": fields})
}

fn base64_text(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// One open realtime session. Owned by one thread.
pub struct MistralStream {
    ws: WebSocket<MaybeTlsStream<TcpStream>>,
    url: String,
    secret: String,                // the API key, kept only to scrub it from errors; never in `Debug`
    queued: Vec<Value>,            // read but not handed out yet, such as `session.created` during `open`
    failed: Option<ProviderError>, // sticky: once the session failed, every later call returns this
    ended: bool,                   // `input_audio.end` was sent
    done: bool,                    // `transcription.done` arrived
    closed: bool,                  // the socket closed after `transcription.done`
}

impl fmt::Debug for MistralStream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MistralStream")
            .field("url", &self.url)
            .field("ended", &self.ended)
            .field("done", &self.done)
            .field("closed", &self.closed)
            .field("failed", &self.failed)
            .finish()
    }
}

impl MistralStream {
    /// Reads whole messages into `out` until `wait` passes without one, or, once one arrived,
    /// until no more are waiting. A failure is stored in `failed`.
    fn read_into(&mut self, out: &mut Vec<Value>, wait: Duration) {
        if self.failed.is_some() || self.closed {
            return;
        }
        let deadline = deadline_after(wait);
        loop {
            let left = if out.is_empty() { deadline.saturating_duration_since(Instant::now()) } else { Duration::ZERO };
            let timeout_set = socket_of(&self.ws).map(|socket| socket.set_read_timeout(Some(left.max(DRAIN))));
            if !matches!(timeout_set, Some(Ok(()))) {
                self.fail(network_error(&self.url));
                return;
            }
            match self.ws.read() {
                Ok(Message::Text(text)) => {
                    // Anything that isn't JSON isn't one of Mistral's events.
                    if let Ok(message) = serde_json::from_str::<Value>(text.as_str()) {
                        self.done |= event_type(&message) == "transcription.done";
                        out.push(message);
                    }
                }
                Ok(Message::Close(frame)) => return self.closed_by_server(frame),
                Ok(_) => {}
                Err(WsError::Io(error)) if is_timeout(&error) => {
                    if !out.is_empty() || Instant::now() >= deadline {
                        return;
                    }
                }
                Err(error) if is_closed(&error) => return self.closed_by_server(None),
                Err(error) => {
                    self.fail(transport_error(error, &self.url));
                    return;
                }
            }
        }
    }

    fn closed_by_server(&mut self, frame: Option<CloseFrame>) {
        if self.done {
            self.closed = true;
            return;
        }
        let reason = frame.map(|frame| crate::cleanup::collapse_whitespace(frame.reason.as_str()));
        self.fail(match reason.filter(|reason| !reason.is_empty()) {
            Some(reason) => ProviderError::provider(format!("Mistral closed the stream: {}", shorten(&reason))),
            None => closed_early(),
        });
    }

    fn fail(&mut self, error: ProviderError) -> ProviderError {
        let error = scrub(&self.secret, error);
        self.failed = Some(error.clone());
        error
    }

    fn send(&mut self, message: Value) -> Result<(), ProviderError> {
        if let Some(error) = &self.failed {
            return Err(error.clone());
        }
        let Err(error) = self.ws.send(Message::text(message.to_string())) else {
            return Ok(());
        };
        let mut error = transport_error(error, &self.url);
        // Mistral sends an `error` event before it drops a session; that says more than the socket.
        let mut received = Vec::new();
        self.read_into(&mut received, WRITE_FAILURE_READ);
        if let Some(reason) = received.iter().find(|message| event_type(message) == "error") {
            error = event_error(reason);
        }
        self.queued.extend(received);
        Err(self.fail(error))
    }
}

impl SpeechStream for MistralStream {
    fn push(&mut self, pcm: &[i16]) -> Result<(), ProviderError> {
        if let Some(error) = &self.failed {
            return Err(error.clone());
        }
        if self.ended {
            return Err(ProviderError::provider("The realtime stream already ended."));
        }
        if pcm.is_empty() {
            return Ok(());
        }
        let bytes: Vec<u8> = pcm.iter().flat_map(|sample| sample.to_le_bytes()).collect();
        self.send(json!({"type": "input_audio.append", "audio": base64_text(&bytes)}))
    }

    fn poll(&mut self, wait: Duration) -> Result<Vec<StreamEvent>, ProviderError> {
        let mut messages = std::mem::take(&mut self.queued);
        let wait = if messages.is_empty() { wait } else { Duration::ZERO };
        self.read_into(&mut messages, wait);
        let mut events = Vec::new();
        for message in &messages {
            match parse_realtime_event(message) {
                Ok(event) => events.extend(event),
                // The events before it still count; the error comes with the next call.
                Err(error) => {
                    self.fail(error);
                    break;
                }
            }
        }
        match &self.failed {
            Some(error) if events.is_empty() => Err(error.clone()),
            _ => Ok(events),
        }
    }

    fn end(&mut self) -> Result<(), ProviderError> {
        if let Some(error) = &self.failed {
            return Err(error.clone());
        }
        if !self.ended {
            self.send(json!({"type": "input_audio.end"}))?;
            self.ended = true;
        }
        Ok(())
    }
}

impl Drop for MistralStream {
    fn drop(&mut self) {
        if self.failed.is_none() && !self.closed {
            if let Some(socket) = socket_of(&self.ws) {
                let _ = socket.set_write_timeout(Some(Duration::from_millis(500)));
            }
            let _ = self.ws.close(None);
            let _ = self.ws.flush();
        }
        if let Some(socket) = socket_of(&self.ws) {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }
}

fn parse_realtime_event(message: &Value) -> Result<Option<StreamEvent>, ProviderError> {
    let text = message.get("text").and_then(Value::as_str).unwrap_or("").to_string();
    let field = |key: &str| message.get(key).and_then(Value::as_f64);
    match event_type(message) {
        "transcription.segment" if !text.is_empty() => {
            let speaker = match message.get("speaker_id") {
                Some(Value::String(id)) => Some(id.trim().to_string()).filter(|id| !id.is_empty()),
                Some(Value::Number(id)) => Some(id.to_string()),
                _ => None,
            };
            Ok(Some(StreamEvent::Segment { text, speaker, start: field("start"), end: field("end") }))
        }
        "transcription.text.delta" if !text.is_empty() => {
            Ok(Some(StreamEvent::Segment { text, speaker: None, start: None, end: None }))
        }
        "transcription.done" => Ok(Some(StreamEvent::Done)),
        "error" => Err(event_error(message)),
        _ => Ok(None),
    }
}

fn event_type(message: &Value) -> &str {
    message.get("type").and_then(Value::as_str).unwrap_or("")
}

fn event_error(message: &Value) -> ProviderError {
    let (text, code) = match message.get("error") {
        Some(Value::Object(detail)) => (message_text(detail.get("message")), detail.get("code")),
        Some(Value::String(text)) => (text.clone(), message.get("code")),
        _ => (message_text(message.get("message")), message.get("code")),
    };
    let text = crate::cleanup::collapse_whitespace(&text);
    let text = if text.is_empty() { "no reason given".to_string() } else { shorten(&text) };
    let code = code.and_then(|code| match code {
        Value::Number(number) => number.as_u64(),
        Value::String(text) => text.trim().parse().ok(),
        _ => None,
    });
    match code {
        Some(status @ 100..=599) => {
            ProviderError::new(status_kind(status as u16), format!("API error {status}: {text}"))
        }
        _ => ProviderError::provider(format!("Mistral's realtime transcription failed: {text}")),
    }
}

fn message_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        None | Some(Value::Null) => String::new(),
        Some(other) => other.to_string(),
    }
}

/// At most 220 characters, as `describe_api_error` keeps.
pub(crate) fn shorten(text: &str) -> String {
    text.chars().take(220).collect()
}

pub(crate) fn is_timeout(error: &io::Error) -> bool {
    matches!(error.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock)
}

fn is_closed(error: &WsError) -> bool {
    matches!(
        error,
        WsError::ConnectionClosed
            | WsError::AlreadyClosed
            | WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake)
    )
}

fn closed_early() -> ProviderError {
    ProviderError::new(ErrorKind::Network, "Mistral closed the stream before it finished.")
}

fn transport_error(error: WsError, url: &str) -> ProviderError {
    match error {
        WsError::Io(error) if is_timeout(&error) => timeout_error(LABEL, CONNECT_TIMEOUT),
        WsError::Io(_) | WsError::Tls(_) => network_error(url),
        error if is_closed(&error) => closed_early(),
        other => ProviderError::provider(format!("The stream to {LABEL} failed: {other}")),
    }
}
