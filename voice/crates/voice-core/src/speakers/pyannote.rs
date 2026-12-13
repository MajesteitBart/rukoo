//! pyannoteAI, the cloud speaker diarization a user can pick instead of Nemotron. [`PyannoteBatch`]
//! uploads a finished track to a presigned URL, starts a job and polls it; [`PyannoteLive`] streams
//! `pcm_f32le` at 16 kHz in 100 ms frames to a session's WebSocket and reads speaker events back.
//! The key goes only to the configured endpoint, and neither it nor the signed upload and live
//! addresses ever show up in an error: each is scrubbed before anything cuts a message short.

use std::net::{Shutdown, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tungstenite::client::IntoClientRequest;
use tungstenite::error::ProtocolError;
use tungstenite::http::header::{HeaderValue, USER_AGENT};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Error as WsError, HandshakeError, Message, WebSocket};

use crate::providers::http::{network_error, seconds_text, timeout_error, Http};
use crate::providers::realtime::{
    connect_tcp, deadline_after, handshake_body, is_loopback, is_timeout, shorten, socket_of, CONNECT_TIMEOUT, DRAIN,
    MAX_WAIT, WRITE_FAILURE_READ,
};
use crate::providers::urls::{quote, split};
use crate::providers::{
    describe_api_error_scrubbed, endpoint_host, scrub_secrets, ErrorKind, ProviderError, MODELS_TIMEOUT,
};

pub const DEFAULT_PYANNOTE_ENDPOINT: &str = "https://api.pyannote.ai/v1";
pub const DEFAULT_PYANNOTE_MODEL: &str = "precision-3";
/// The models a post-meeting job can ask for, the recommended one first.
pub const PYANNOTE_MODELS: [&str; 3] = ["precision-3", "precision-2", "community-1"];
/// The model pyannoteAI's live endpoint runs; shown in Settings only.
pub const PYANNOTE_LIVE_MODEL: &str = "live-1";
/// One live frame: 100 ms at 16 kHz mono, 6400 bytes of `pcm_f32le`.
pub const LIVE_CHUNK_SAMPLES: usize = 1600;
pub const LABEL: &str = "pyannoteAI";
/// The error a diarization returns once its `stop` flag is set.
pub const STOPPED_MESSAGE: &str = "Diarization was stopped.";

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(60);
const POLL_INTERVAL: Duration = Duration::from_millis(1500);
const MAX_JOB_WAIT: Duration = Duration::from_secs(30 * 60);
/// Failed polls in a row a job rides out: a dropped connection, a timeout, a rate limit or a busy gateway.
const MAX_POLL_FAILURES: u32 = 5;
/// The longest wait between two polls after failures, which double the wait each time.
const MAX_POLL_BACKOFF: Duration = Duration::from_secs(30);
const LIVE_HEARTBEAT_MS: u64 = 2000;
/// The longest a stop request waits while Voice sleeps between polls.
const STOP_CHECK: Duration = Duration::from_millis(50);
/// Pieces of a URL shorter than this are too common to scrub from a message without mangling it.
const MIN_SECRET_LEN: usize = 8;
const SETTINGS_PAGE: &str = "Settings > Meetings > Transcription";
const RATE_LIMITED: &str = "pyannoteAI is limiting requests right now. Wait a minute and try again.";

/// A checked pyannoteAI setup: the key, the API endpoint and the post-meeting model.
#[derive(Clone)]
pub struct PyannoteConfig {
    pub api_key: String,
    pub endpoint: String,
    pub model: String,
    pub timeout: Duration,
}

impl PyannoteConfig {
    /// Checks and normalizes a setup; every problem is a config error. Requests wait 60 s.
    pub fn new(api_key: &str, endpoint: &str, model: &str) -> Result<PyannoteConfig, ProviderError> {
        let api_key = api_key.trim();
        if api_key.is_empty() {
            return Err(ProviderError::config(format!("Add a pyannoteAI API key in {SETTINGS_PAGE}.")));
        }
        // The key goes into a header, which takes visible ASCII only.
        if !api_key.bytes().all(|byte| byte.is_ascii_graphic()) {
            return Err(ProviderError::config(format!(
                "The pyannoteAI API key has characters that can't be sent. Check it in {SETTINGS_PAGE}."
            )));
        }
        let endpoint = normalize_endpoint(endpoint)?;
        let model = match model.trim().to_ascii_lowercase() {
            model if model.is_empty() => DEFAULT_PYANNOTE_MODEL.to_string(),
            model if PYANNOTE_MODELS.contains(&model.as_str()) => model,
            model => {
                return Err(ProviderError::config(format!(
                    "pyannoteAI has no model called {model}. Choose Precision-3, Precision-2 or Community-1 in {SETTINGS_PAGE}."
                )))
            }
        };
        Ok(PyannoteConfig { api_key: api_key.to_string(), endpoint, model, timeout: DEFAULT_TIMEOUT })
    }

    /// Checks the key with `GET /test`.
    pub fn test_connection(&self) -> Result<(), ProviderError> {
        let secrets = [self.api_key.trim().to_string()];
        self.http(self.timeout.min(MODELS_TIMEOUT), &secrets)
            .get(&self.api_url("test"), &self.auth(), &[])
            .map(|_| ())
            .map_err(|error| scrub_all(&secrets, error))
    }

    fn api_url(&self, path: &str) -> String {
        format!("{}/{path}", self.endpoint.trim().trim_end_matches('/'))
    }

    fn auth(&self) -> Vec<(&'static str, String)> {
        vec![("Authorization", format!("Bearer {}", self.api_key.trim()))]
    }

    /// The API's client: pyannoteAI's 402 and 429, no redirects, `secrets` scrubbed from answers.
    fn http(&self, timeout: Duration, secrets: &[String]) -> Http {
        Http::new(timeout, LABEL).with_status_errors(api_status_error).with_secrets(secrets)
    }

    fn post(&self, path: &str, body: &Value, timeout: Duration, secrets: &[String]) -> Result<Value, ProviderError> {
        let reply = self.http(timeout, secrets).post(
            &self.api_url(path),
            &self.auth(),
            "application/json",
            body.to_string().as_bytes(),
        )?;
        reply.json(LABEL)
    }

    /// Checks an address pyannoteAI handed out: `secure`, or `plain` only when the endpoint is on
    /// this computer, whose audio needs no agreement and so must stay here. The error never shows
    /// the address, which carries a signature or a token.
    fn check_returned_url(&self, url: &str, secure: &str, plain: &str, refused: &str) -> Result<(), ProviderError> {
        let parts = split(url);
        let scheme = parts.scheme.to_ascii_lowercase();
        let host = parts.hostname();
        let local = is_loopback(&endpoint_host(&self.endpoint));
        if host.is_empty()
            || url.chars().any(|c| c.is_whitespace() || c.is_control())
            || !(scheme == secure || (scheme == plain && local))
        {
            return Err(ProviderError::config(refused));
        }
        if local && !is_loopback(&host) {
            return Err(ProviderError::config(format!(
                "{LABEL} on this computer handed out an address on another computer, so Voice sent nothing there. Audio for a server on this computer stays on this computer."
            )));
        }
        Ok(())
    }
}

/// The endpoint as Voice stores and calls it: trimmed, without a trailing `/`, the default when
/// empty. It must be `https`, or `http` on a loopback host, without a query, fragment or credentials.
pub fn normalize_endpoint(endpoint: &str) -> Result<String, ProviderError> {
    let endpoint = endpoint.trim();
    if endpoint.is_empty() {
        return Ok(DEFAULT_PYANNOTE_ENDPOINT.to_string());
    }
    let invalid = || ProviderError::config(format!("This endpoint isn't a valid web address: {endpoint}"));
    if endpoint.contains(['?', '#', '@', '\\']) || endpoint.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(invalid());
    }
    let parts = split(endpoint);
    let host = parts.hostname();
    if host.is_empty() || host.contains('/') {
        return Err(invalid());
    }
    if let Some(port) = parts.port() {
        port.parse::<u16>().map_err(|_| invalid())?;
    }
    let scheme = parts.scheme.to_ascii_lowercase();
    match scheme.as_str() {
        "https" => {}
        "http" if is_loopback(&host) => {}
        "http" => {
            return Err(ProviderError::config(format!(
                "pyannoteAI needs a secure connection. Use an https:// address for {host} in {SETTINGS_PAGE}."
            )))
        }
        _ => return Err(invalid()),
    }
    Ok(format!("{scheme}://{}{}", parts.netloc.to_ascii_lowercase(), parts.path.trim_end_matches('/')))
}

/// pyannoteAI's own meaning of a refused API request; other statuses are described as usual.
fn api_status_error(status: u16, _body: &str) -> Option<ProviderError> {
    match status {
        402 => Some(ProviderError::provider("pyannoteAI subscription or credits required.")),
        429 => Some(ProviderError::provider(RATE_LIMITED)),
        _ => None,
    }
}

/// A job poll's "ask again later": a rate limit or a gateway that couldn't reach the API comes back
/// as a network error, which polling rides out. A gateway's answer is often HTML quoting the request.
fn poll_status_error(status: u16, body: &str) -> Option<ProviderError> {
    match status {
        429 => Some(ProviderError::new(ErrorKind::Network, RATE_LIMITED)),
        500..=599 => Some(ProviderError::new(
            ErrorKind::Network,
            format!("pyannoteAI couldn't answer for a moment (HTTP {status}). Try again."),
        )),
        _ => api_status_error(status, body),
    }
}

/// A refused upload. The storage's answer is left out: it can quote the signed request.
fn upload_status_error(status: u16, _body: &str) -> Option<ProviderError> {
    Some(ProviderError::provider(format!("pyannoteAI's storage refused the audio upload (HTTP {status}). Try again.")))
}

/// The pieces of a handed-out address worth scrubbing: all of it, everything after the host,
/// the query and each query value, longest first so the whole goes before its parts.
fn url_secrets(url: &str) -> Vec<String> {
    let mut secrets = vec![url.to_string()];
    if let Some(path) = url.split_once("://").and_then(|(_, rest)| rest.find(['/', '?']).map(|at| &rest[at..])) {
        secrets.push(path.to_string());
    }
    if let Some((_, query)) = url.split_once('?') {
        secrets.push(query.to_string());
        secrets.extend(query.split('&').map(|pair| pair.split_once('=').map_or(pair, |(_, value)| value).to_string()));
    }
    secrets.retain(|secret| secret.len() >= MIN_SECRET_LEN);
    secrets
}

fn scrub_all(secrets: &[String], error: ProviderError) -> ProviderError {
    ProviderError { kind: error.kind, message: scrub_secrets(&error.message, secrets) }
}

fn unreadable() -> ProviderError {
    ProviderError::provider(format!("{LABEL} sent a response Voice couldn't read."))
}

/// A non-empty string field of a response.
fn string_field(value: &Value, name: &str) -> Result<String, ProviderError> {
    let text = value.get(name).and_then(Value::as_str).map(str::trim);
    text.filter(|text| !text.is_empty()).map(str::to_string).ok_or_else(unreadable)
}

fn check_stop(stop: &AtomicBool) -> Result<(), ProviderError> {
    if stop.load(Ordering::SeqCst) {
        return Err(ProviderError::provider(STOPPED_MESSAGE));
    }
    Ok(())
}

/// Sleeps `total`, looking at `stop` every [`STOP_CHECK`].
fn sleep_unless_stopped(stop: &AtomicBool, total: Duration) -> Result<(), ProviderError> {
    let deadline = deadline_after(total);
    loop {
        check_stop(stop)?;
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(());
        }
        thread::sleep(left.min(STOP_CHECK));
    }
}

/// "30 minutes", or seconds below a minute.
fn wait_text(wait: Duration) -> String {
    match wait.as_secs() {
        60 => "1 minute".to_string(),
        seconds if seconds >= 60 && seconds % 60 == 0 => format!("{} minutes", seconds / 60),
        _ => seconds_text(wait),
    }
}

/// One speaker turn of a post-meeting job, in seconds of the uploaded file.
#[derive(Clone, Debug, PartialEq)]
pub struct RawTurn {
    pub speaker: String,
    pub start_s: f64,
    pub end_s: f64,
}

/// Where a post-meeting job is, for the progress Voice shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BatchStage {
    Uploading,
    Queued,
    Running,
}

/// Asked before a job asks for an upload address and again right before the audio goes there,
/// since Settings can change meanwhile. An error ends the job with it and nothing more goes out.
pub type BeforeUpload = Arc<dyn Fn() -> Result<(), ProviderError> + Send + Sync>;

/// Diarizes a finished recording. A trait so the meeting code can be tested without a provider.
pub trait BatchDiarizer: Send + Sync {
    /// The model this diarizer asks for, such as "precision-3".
    fn model(&self) -> String;
    /// Diarizes the 16 kHz mono 16-bit WAV at `wav` into turns in seconds of that file. A set
    /// `stop` returns `Err(ProviderError { kind: ErrorKind::Provider, message: STOPPED_MESSAGE })`.
    fn diarize_wav(
        &self,
        wav: &Path,
        stop: &AtomicBool,
        progress: &mut dyn FnMut(BatchStage),
    ) -> Result<Vec<RawTurn>, ProviderError>;
}

/// pyannoteAI's post-meeting diarization: upload, job, poll.
pub struct PyannoteBatch {
    cfg: PyannoteConfig,
    poll_interval: Duration,
    max_wait: Duration,
    before_upload: Option<BeforeUpload>,
}

impl PyannoteBatch {
    /// Polls every 1.5 s and waits at most 30 minutes for a job.
    pub fn new(cfg: PyannoteConfig) -> PyannoteBatch {
        PyannoteBatch { cfg, poll_interval: POLL_INTERVAL, max_wait: MAX_JOB_WAIT, before_upload: None }
    }

    pub fn with_before_upload(mut self, check: BeforeUpload) -> PyannoteBatch {
        self.before_upload = Some(check);
        self
    }

    /// Replaces the 1.5 s between polls, for tests.
    pub fn with_poll_interval(mut self, every: Duration) -> PyannoteBatch {
        self.poll_interval = every.clamp(Duration::from_millis(1), MAX_WAIT);
        self
    }

    pub fn with_max_wait(mut self, max: Duration) -> PyannoteBatch {
        self.max_wait = max.min(MAX_WAIT);
        self
    }

    fn may_upload(&self) -> Result<(), ProviderError> {
        self.before_upload.as_ref().map_or(Ok(()), |check| check())
    }

    fn run(
        &self,
        wav: &Path,
        stop: &AtomicBool,
        progress: &mut dyn FnMut(BatchStage),
        secrets: &mut Vec<String>,
    ) -> Result<Vec<RawTurn>, ProviderError> {
        let cfg = &self.cfg;
        check_stop(stop)?;
        self.may_upload()?;
        progress(BatchStage::Uploading);
        let media = media_url(wav);
        let upload = string_field(&cfg.post("media/input", &json!({ "url": media }), cfg.timeout, secrets)?, "url")?;
        secrets.extend(url_secrets(&upload));
        let refused = "pyannoteAI handed out an upload address that isn't secure, so Voice didn't send the audio.";
        cfg.check_returned_url(&upload, "https", "http", refused)?;
        check_stop(stop)?;
        // Asking for the address took a while: what the user allowed then may not hold now.
        self.may_upload()?;
        // The presigned URL is its own permission: the key never goes to the storage.
        Http::new(cfg.timeout, LABEL).with_status_errors(upload_status_error).with_secrets(secrets).put_file(
            &upload,
            &[],
            "application/octet-stream",
            wav,
        )?;
        check_stop(stop)?;
        let mut job = json!({ "url": media, "model": cfg.model });
        // Exclusive diarization (one speaker at a time, as passages need) is for precision models only.
        if matches!(cfg.model.as_str(), "precision-3" | "precision-2") {
            job["exclusive"] = json!(true);
        }
        let id = string_field(&cfg.post("diarize", &job, cfg.timeout, secrets)?, "jobId")?;
        // Poll until the job ends. It runs and is billed whatever happens to a poll, and trying
        // again means uploading again, so a poll that fails for a moment is asked again.
        let api = Http::new(cfg.timeout, LABEL).with_status_errors(poll_status_error).with_secrets(secrets);
        let auth = cfg.auth();
        let url = cfg.api_url(&format!("jobs/{}", quote(&id, "")));
        let deadline = deadline_after(self.max_wait);
        let mut stage = None;
        let mut failures = 0;
        loop {
            check_stop(stop)?;
            match api.get(&url, &auth, &[]) {
                Ok(reply) => {
                    failures = 0;
                    match job_state(&reply.json(LABEL)?, secrets)? {
                        JobState::Waiting(next) if stage != Some(next) => {
                            stage = Some(next);
                            progress(next);
                        }
                        JobState::Waiting(_) => {}
                        JobState::Done(turns) => return Ok(turns),
                    }
                }
                // A dropped connection, a rate limit or a busy gateway isn't the job failing.
                Err(error)
                    if matches!(error.kind, ErrorKind::Network | ErrorKind::Timeout)
                        && failures < MAX_POLL_FAILURES =>
                {
                    failures += 1;
                }
                Err(error) => return Err(error),
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(ProviderError::new(
                    ErrorKind::Timeout,
                    format!("pyannoteAI didn't finish diarizing within {}. Try again.", wait_text(self.max_wait)),
                ));
            }
            sleep_unless_stopped(stop, poll_wait(self.poll_interval, failures).min(left))?;
        }
    }
}

impl BatchDiarizer for PyannoteBatch {
    fn model(&self) -> String {
        self.cfg.model.clone()
    }

    fn diarize_wav(
        &self,
        wav: &Path,
        stop: &AtomicBool,
        progress: &mut dyn FnMut(BatchStage),
    ) -> Result<Vec<RawTurn>, ProviderError> {
        let mut secrets = vec![self.cfg.api_key.trim().to_string()];
        self.run(wav, stop, progress, &mut secrets).map_err(|error| scrub_all(&secrets, error))
    }
}

/// `every`, doubled for each failed poll in a row, at most [`MAX_POLL_BACKOFF`] once it has failed.
fn poll_wait(every: Duration, failures: u32) -> Duration {
    if failures == 0 {
        return every;
    }
    every.saturating_mul(1u32 << failures.min(16)).min(MAX_POLL_BACKOFF.max(every))
}

/// A fresh `media://` address for one upload: `rukoo-`, the file's name in `[a-z0-9-]`, and the
/// time and a counter, so two uploads never share an object.
fn media_url(wav: &Path) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let stem = wav.file_stem().map(|stem| stem.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mut name = String::new();
    for c in stem.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            name.push(c);
        } else if !name.is_empty() && !name.ends_with('-') {
            name.push('-');
        }
        if name.len() >= 40 {
            break;
        }
    }
    let name = name.trim_end_matches('-');
    let name = if name.is_empty() { "audio" } else { name };
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_nanos());
    let count = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("media://rukoo-{name}-{nanos:x}-{count:x}.wav")
}

enum JobState {
    Waiting(BatchStage),
    Done(Vec<RawTurn>),
}

/// A job poll's answer: still waiting, the turns, or the job's own error without `secrets`.
fn job_state(job: &Value, secrets: &[String]) -> Result<JobState, ProviderError> {
    let status = job.get("status").and_then(Value::as_str).ok_or_else(unreadable)?;
    match status.trim().to_ascii_lowercase().as_str() {
        "pending" | "created" => Ok(JobState::Waiting(BatchStage::Queued)),
        "succeeded" => turns(job.get("output")).map(JobState::Done),
        "failed" => Err(job_error(job, "pyannoteAI couldn't diarize the audio", secrets)),
        "canceled" | "cancelled" => Err(job_error(job, "pyannoteAI canceled the diarization", secrets)),
        // "running", or a status this Voice doesn't know yet: the job hasn't ended, as far as it can tell.
        _ => Ok(JobState::Waiting(BatchStage::Running)),
    }
}

/// The turns of a finished job: `exclusiveDiarization` when it has any, else `diarization`. A
/// turn without a speaker or with times that aren't a span is left out.
fn turns(output: Option<&Value>) -> Result<Vec<RawTurn>, ProviderError> {
    let output = output.filter(|output| output.is_object()).ok_or_else(unreadable)?;
    let list = output
        .get("exclusiveDiarization")
        .and_then(Value::as_array)
        .filter(|turns| !turns.is_empty())
        .or_else(|| output.get("diarization").and_then(Value::as_array))
        .ok_or_else(unreadable)?;
    let mut turns: Vec<RawTurn> = list
        .iter()
        .filter_map(|turn| {
            let speaker = speaker_text(turn.get("speaker")?)?;
            let start_s = turn.get("start")?.as_f64().filter(|s| s.is_finite())?;
            let end_s = turn.get("end")?.as_f64().filter(|s| s.is_finite())?;
            (start_s >= 0.0 && end_s >= start_s).then_some(RawTurn { speaker, start_s, end_s })
        })
        .collect();
    turns.sort_by(|a, b| a.start_s.total_cmp(&b.start_s));
    Ok(turns)
}

fn speaker_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.trim().to_string()).filter(|text| !text.is_empty()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

/// A failed or canceled job, with `output.error` when pyannoteAI says why, without `secrets`.
fn job_error(job: &Value, what: &str, secrets: &[String]) -> ProviderError {
    let reason = job.get("output").and_then(|output| output.get("error")).map(|reason| reason_text(reason, secrets));
    match reason.unwrap_or_default() {
        reason if reason.is_empty() => ProviderError::provider(format!("{what}.")),
        reason => ProviderError::provider(format!("{what}: {reason}")),
    }
}

/// A reason as one short line: a string, an object's `message`, or the JSON itself. `secrets`
/// go before it is cut short, so none leaves a prefix behind.
fn reason_text(value: &Value, secrets: &[String]) -> String {
    let text = match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Object(map) => match map.get("message") {
            Some(Value::String(text)) => text.clone(),
            _ => value.to_string(),
        },
        other => other.to_string(),
    };
    let text = scrub_secrets(&text, secrets);
    shorten(&scrub_secrets(&crate::cleanup::collapse_whitespace(&text), secrets))
}

/// What the live endpoint says while audio streams.
#[derive(Clone, Debug, PartialEq)]
pub enum LiveDiarEvent {
    /// `speaker` started talking at `timestamp_s` seconds of the stream.
    SpeakerStart { timestamp_s: f64, speaker: String },
    /// `speaker` stopped talking at `timestamp_s` seconds of the stream.
    SpeakerEnd { timestamp_s: f64, speaker: String },
    /// The stream is `stream_duration_s` long and labelled up to `last_predicted_s`.
    Heartbeat { stream_duration_s: f64, last_predicted_s: f64 },
    /// The endpoint closed the socket, after `end_of_stream` or on its own. It comes once.
    Closed,
}

/// One open live session. Owned by one thread.
pub trait LiveCloudStream: Send {
    /// Sends 16 kHz mono audio; samples short of a whole 100 ms frame wait for the next push.
    fn push(&mut self, pcm: &[i16]) -> Result<(), ProviderError>;
    /// Events received so far; waits at most `wait` for the first.
    fn poll(&mut self, wait: Duration) -> Result<Vec<LiveDiarEvent>, ProviderError>;
    /// Sends the rest of the last frame and `end_of_stream`; the endpoint then sends its last events.
    fn end(&mut self) -> Result<(), ProviderError>;
}

/// Opens live sessions. A trait so the meeting code can be tested without a provider.
pub trait LiveCloudDiarizer: Send + Sync {
    fn connect(&self) -> Result<Box<dyn LiveCloudStream>, ProviderError>;
}

/// pyannoteAI's live diarization.
pub struct PyannoteLive {
    cfg: PyannoteConfig,
}

impl PyannoteLive {
    /// Each `connect` asks for a session and opens its socket within the config's timeout, at most 10 s.
    pub fn new(cfg: PyannoteConfig) -> PyannoteLive {
        PyannoteLive { cfg }
    }

    fn open(&self, secrets: &mut Vec<String>) -> Result<LiveStream, ProviderError> {
        // For the session request, the connection and each write.
        let timeout = self.cfg.timeout.min(CONNECT_TIMEOUT).max(Duration::from_millis(1));
        let session = json!({ "heartbeat": { "enabled": true, "interval": LIVE_HEARTBEAT_MS } });
        let url = string_field(&self.cfg.post("live", &session, timeout, secrets)?, "url")?;
        secrets.extend(url_secrets(&url));
        let refused = "pyannoteAI handed out a live stream address that isn't secure, so Voice didn't connect.";
        self.cfg.check_returned_url(&url, "wss", "ws", refused)?;
        let unusable = || ProviderError::config("pyannoteAI handed out a live stream address Voice can't use.");
        let mut request = url.as_str().into_client_request().map_err(|_| unusable())?;
        // The token in the address is the permission: no Authorization header goes along.
        request
            .headers_mut()
            .insert(USER_AGENT, HeaderValue::from_static(concat!("rukoo-voice/", env!("CARGO_PKG_VERSION"))));
        let tcp = connect_tcp(&url, timeout, LABEL)?;
        let _ = tcp.set_nodelay(true);
        // Set on this handle: on Windows a timeout set through a `try_clone` handle doesn't
        // reach reads on the original.
        tcp.set_read_timeout(Some(timeout))
            .and_then(|()| tcp.set_write_timeout(Some(timeout)))
            .map_err(|_| network_error(&url))?;
        let ws = match tungstenite::client_tls_with_config(request, tcp, None, None) {
            Ok((ws, _response)) => ws,
            // A refused handshake: `secrets` go from the answer's body before anything reads or cuts it.
            Err(HandshakeError::Failure(WsError::Http(response))) => {
                let status = response.status();
                let body = scrub_secrets(&handshake_body(&response), secrets);
                return Err(api_status_error(status.as_u16(), &body).unwrap_or_else(|| {
                    let kind = if matches!(status.as_u16(), 401 | 403) { ErrorKind::Auth } else { ErrorKind::Provider };
                    let message =
                        describe_api_error_scrubbed(Some(status.as_u16()), status.canonical_reason(), &body, secrets);
                    ProviderError::new(kind, message)
                }));
            }
            Err(HandshakeError::Failure(WsError::Url(_) | WsError::HttpFormat(_))) => return Err(unusable()),
            Err(HandshakeError::Failure(error)) => return Err(transport_error(error, &url, timeout)),
            // A read timeout during the handshake shows up as an interrupted handshake on Unix.
            Err(HandshakeError::Interrupted(_)) => return Err(timeout_error(LABEL, timeout)),
        };
        let partial = Vec::with_capacity(LIVE_CHUNK_SAMPLES);
        let secrets = secrets.clone();
        Ok(LiveStream { ws, url, timeout, secrets, partial, failed: None, ended: false, closed: false })
    }
}

impl LiveCloudDiarizer for PyannoteLive {
    fn connect(&self) -> Result<Box<dyn LiveCloudStream>, ProviderError> {
        let mut secrets = vec![self.cfg.api_key.trim().to_string()];
        let stream = self.open(&mut secrets).map_err(|error| scrub_all(&secrets, error))?;
        Ok(Box::new(stream))
    }
}

fn transport_error(error: WsError, url: &str, timeout: Duration) -> ProviderError {
    match error {
        WsError::Io(error) if is_timeout(&error) => timeout_error(LABEL, timeout),
        WsError::Io(_) | WsError::Tls(_) => network_error(url),
        WsError::ConnectionClosed
        | WsError::AlreadyClosed
        | WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake) => {
            ProviderError::new(ErrorKind::Network, "pyannoteAI closed the live stream before it finished.")
        }
        other => ProviderError::provider(format!("The live stream to {LABEL} failed: {other}")),
    }
}

/// Samples as little-endian 32-bit floats in [-1, 1), the `pcm_f32le` pyannoteAI reads.
fn f32_frame(samples: &[i16]) -> Vec<u8> {
    samples.iter().flat_map(|sample| (*sample as f32 / 32768.0).to_le_bytes()).collect()
}

/// One live session's socket.
struct LiveStream {
    ws: WebSocket<MaybeTlsStream<TcpStream>>,
    /// The socket address. It carries the session's token, so it is never shown.
    url: String,
    timeout: Duration,
    /// The key and the pieces of `url`, scrubbed from every error.
    secrets: Vec<String>,
    /// Samples short of a whole frame, sent with the next push or by `end`.
    partial: Vec<i16>,
    /// Sticky: once the session failed, every later call returns this.
    failed: Option<ProviderError>,
    /// `end_of_stream` was sent; the socket closed and `Closed` went out.
    ended: bool,
    closed: bool,
}

impl LiveStream {
    fn check_failed(&self) -> Result<(), ProviderError> {
        self.failed.clone().map_or(Ok(()), Err)
    }

    /// Stores the failure every later call returns, without any secret, and returns it.
    fn fail(&mut self, error: ProviderError) -> ProviderError {
        let error = scrub_all(&self.secrets, error);
        self.failed = Some(error.clone());
        error
    }

    /// The stream ended from the far side: a close frame, or a socket that closed after one.
    fn close(&mut self, out: &mut Vec<LiveDiarEvent>) {
        self.closed = true;
        out.push(LiveDiarEvent::Closed);
        // Sends tungstenite's answer to the close frame.
        let _ = self.ws.flush();
    }

    /// Reads events into `out` until `wait` passes without one, or, once one arrived, until no
    /// more are waiting. A failure, an `error` event included, is stored in `failed`.
    fn read_into(&mut self, out: &mut Vec<LiveDiarEvent>, wait: Duration) {
        if self.failed.is_some() || self.closed {
            return;
        }
        let deadline = deadline_after(wait);
        let error = loop {
            let left = if out.is_empty() { deadline.saturating_duration_since(Instant::now()) } else { Duration::ZERO };
            let socket = socket_of(&self.ws);
            if socket.is_none_or(|socket| socket.set_read_timeout(Some(left.max(DRAIN))).is_err()) {
                break network_error(&self.url);
            }
            match self.ws.read() {
                Ok(Message::Text(text)) => {
                    // Anything that isn't JSON isn't one of pyannoteAI's events.
                    let Ok(message) = serde_json::from_str::<Value>(text.as_str()) else {
                        continue;
                    };
                    match parse_live_event(&message, &self.secrets) {
                        Ok(event) => out.extend(event),
                        Err(error) => break error,
                    }
                }
                Ok(Message::Close(_)) | Err(WsError::ConnectionClosed | WsError::AlreadyClosed) => {
                    self.close(out);
                    return;
                }
                Ok(_) => {}
                Err(WsError::Io(error)) if is_timeout(&error) => {
                    if !out.is_empty() || Instant::now() >= deadline {
                        return;
                    }
                }
                // A socket dropped without a close frame is clean only after end_of_stream.
                Err(WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake)) if self.ended => {
                    self.close(out);
                    return;
                }
                Err(error) => break transport_error(error, &self.url, self.timeout),
            }
        };
        self.fail(error);
    }

    fn send(&mut self, message: Message) -> Result<(), ProviderError> {
        self.check_failed()?;
        let Err(error) = self.ws.send(message) else {
            return Ok(());
        };
        let error = transport_error(error, &self.url, self.timeout);
        // pyannoteAI may say why it dropped the session; that says more than the broken socket.
        self.read_into(&mut Vec::new(), WRITE_FAILURE_READ);
        let error = self.failed.take().unwrap_or(error);
        Err(self.fail(error))
    }
}

impl LiveCloudStream for LiveStream {
    fn push(&mut self, pcm: &[i16]) -> Result<(), ProviderError> {
        self.check_failed()?;
        if self.closed {
            return Err(ProviderError::new(ErrorKind::Network, "pyannoteAI closed the live stream."));
        }
        if self.ended {
            return Err(ProviderError::provider("The live stream to pyannoteAI already ended."));
        }
        self.partial.extend_from_slice(pcm);
        let buffered = std::mem::take(&mut self.partial);
        let whole = buffered.len() / LIVE_CHUNK_SAMPLES * LIVE_CHUNK_SAMPLES;
        for frame in buffered[..whole].chunks_exact(LIVE_CHUNK_SAMPLES) {
            self.send(Message::binary(f32_frame(frame)))?;
        }
        self.partial = buffered[whole..].to_vec();
        Ok(())
    }

    fn poll(&mut self, wait: Duration) -> Result<Vec<LiveDiarEvent>, ProviderError> {
        self.check_failed()?;
        let mut events = Vec::new();
        self.read_into(&mut events, wait);
        match &self.failed {
            // The events before an error still count; the error comes with the next call.
            Some(error) if events.is_empty() => Err(error.clone()),
            _ => Ok(events),
        }
    }

    fn end(&mut self) -> Result<(), ProviderError> {
        self.check_failed()?;
        if self.ended || self.closed {
            return Ok(());
        }
        if !self.partial.is_empty() {
            let rest = std::mem::take(&mut self.partial);
            self.send(Message::binary(f32_frame(&rest)))?;
        }
        self.send(Message::text(json!({ "type": "end_of_stream" }).to_string()))?;
        self.ended = true;
        Ok(())
    }
}

impl Drop for LiveStream {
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

/// One live message as an event. Unknown types are `None`; an `error` is an `Err` with
/// pyannoteAI's own message, at the top or under `data`, without `secrets`.
fn parse_live_event(message: &Value, secrets: &[String]) -> Result<Option<LiveDiarEvent>, ProviderError> {
    let data = message.get("data");
    let field = |name: &str| data.and_then(|data| data.get(name));
    let seconds = |name: &str| field(name).and_then(Value::as_f64).filter(|s| s.is_finite());
    let kind = message.get("type").and_then(Value::as_str).unwrap_or("");
    let event = match kind {
        "diarization_speaker_start" | "diarization_speaker_end" => {
            let (Some(timestamp_s), Some(speaker)) = (seconds("timestamp"), field("speaker").and_then(speaker_text))
            else {
                return Ok(None);
            };
            if kind == "diarization_speaker_start" {
                LiveDiarEvent::SpeakerStart { timestamp_s, speaker }
            } else {
                LiveDiarEvent::SpeakerEnd { timestamp_s, speaker }
            }
        }
        "heartbeat" => {
            let Some(stream_duration_s) = seconds("stream_duration") else {
                return Ok(None);
            };
            // Nothing labelled yet: the stream's start.
            let last_predicted_s = seconds("last_predicted_timestamp").unwrap_or(0.0);
            LiveDiarEvent::Heartbeat { stream_duration_s, last_predicted_s }
        }
        "error" => {
            let reason = [message.get("message"), field("message"), message.get("error")]
                .into_iter()
                .flatten()
                .map(|reason| reason_text(reason, secrets))
                .find(|text| !text.is_empty())
                .unwrap_or_else(|| "no reason given".to_string());
            return Err(ProviderError::provider(format!("pyannoteAI's live diarization failed: {reason}")));
        }
        _ => return Ok(None),
    };
    Ok(Some(event))
}
