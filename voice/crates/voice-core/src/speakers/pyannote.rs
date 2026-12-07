//! pyannoteAI, the cloud speaker diarization service a user can pick instead of Nemotron on this
//! computer.
//!
//! There are two ways in. After a meeting, [`PyannoteBatch`] diarizes a track's audio as a job:
//! `POST /media/input` hands out a presigned upload URL for a `media://` key, the WAV goes there
//! with a plain `PUT`, `POST /diarize` starts the job and `GET /jobs/{id}` is polled until it ends.
//! While a meeting records, [`PyannoteLive`] asks `POST /live` for a session and streams the call
//! audio to the WebSocket URL it returns, as raw `pcm_f32le` at 16 kHz in 100 ms frames, and reads
//! speaker start and end events back.
//!
//! The API key goes only to the configured endpoint, in an `Authorization` header. The presigned
//! upload URL carries its own signature and the live URL its own token, so the upload and the
//! socket never send the key, and none of the three ever shows up in an error or in `Debug`: each
//! is scrubbed from a provider's answer before anything cuts it short. No client follows a
//! redirect, so a request never goes to another address than the one Voice checked, nor over
//! plain `http` from an `https` endpoint.

use std::fmt;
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
    connect_tcp, deadline_after, handshake_body, is_loopback, is_timeout, shorten, socket_of,
    CONNECT_TIMEOUT, DRAIN, MAX_WAIT, WRITE_FAILURE_READ,
};
use crate::providers::urls::{quote, split};
use crate::providers::{
    describe_api_error_scrubbed, endpoint_host, redacted, scrub_secrets, ErrorKind, ProviderError,
    MODELS_TIMEOUT,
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

/// How long one request may wait for the connection and for each read or write.
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(60);
/// How often a post-meeting job is polled, and how long Voice waits for it at most.
const POLL_INTERVAL: Duration = Duration::from_millis(1500);
const MAX_JOB_WAIT: Duration = Duration::from_secs(30 * 60);
/// Failed polls in a row a job rides out before Voice gives up on it: a dropped connection, a
/// timeout, a rate limit or a gateway that couldn't reach the API for a moment.
const MAX_POLL_FAILURES: u32 = 5;
/// The longest wait between two polls after failures, which double the wait each time.
const MAX_POLL_BACKOFF: Duration = Duration::from_secs(30);
/// How often the live endpoint sends a heartbeat, in ms.
const LIVE_HEARTBEAT_MS: u64 = 2000;
/// The longest a stop request waits while Voice sleeps between polls.
const STOP_CHECK: Duration = Duration::from_millis(50);
/// Pieces of a URL shorter than this are too common to scrub from a message without mangling it.
const MIN_SECRET_LEN: usize = 8;

const SETTINGS_PAGE: &str = "Settings > Meetings > Transcription";

/// A checked pyannoteAI setup: the key, the API endpoint and the post-meeting model.
#[derive(Clone)]
pub struct PyannoteConfig {
    pub api_key: String,
    pub endpoint: String,
    pub model: String,
    pub timeout: Duration,
}

impl fmt::Debug for PyannoteConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PyannoteConfig")
            .field("api_key", &redacted(&self.api_key))
            .field("endpoint", &self.endpoint)
            .field("model", &self.model)
            .field("timeout", &self.timeout)
            .finish()
    }
}

impl PyannoteConfig {
    /// Checks and normalizes a setup: the key is trimmed and must be set, the endpoint goes
    /// through [`normalize_endpoint`], and the model must be one of [`PYANNOTE_MODELS`] (an empty
    /// one means [`DEFAULT_PYANNOTE_MODEL`]). Every problem is a config error. Requests wait 60 s.
    pub fn new(
        api_key: &str,
        endpoint: &str,
        model: &str,
    ) -> Result<PyannoteConfig, ProviderError> {
        let api_key = api_key.trim();
        if api_key.is_empty() {
            return Err(ProviderError::config(format!(
                "Add a pyannoteAI API key in {SETTINGS_PAGE}."
            )));
        }
        // The key goes into a header, which takes visible ASCII only.
        if !api_key.bytes().all(|byte| byte.is_ascii_graphic()) {
            return Err(ProviderError::config(format!(
                "The pyannoteAI API key has characters that can't be sent. Check it in {SETTINGS_PAGE}."
            )));
        }
        Ok(PyannoteConfig {
            api_key: api_key.to_string(),
            endpoint: normalize_endpoint(endpoint)?,
            model: normalize_model(model)?,
            timeout: DEFAULT_TIMEOUT,
        })
    }

    /// The lower-case host of the endpoint.
    pub fn host(&self) -> String {
        endpoint_host(&self.endpoint)
    }

    /// Whether the endpoint is on this computer, the only place plain `http` and `ws` may go.
    pub fn is_loopback(&self) -> bool {
        is_loopback(&self.host())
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

    /// The client for the API itself, with pyannoteAI's meaning of 402 and 429, without
    /// redirects and with `secrets` scrubbed from its answers.
    fn http(&self, timeout: Duration, secrets: &[String]) -> Http {
        Http::no_redirects(timeout, LABEL)
            .with_status_errors(api_status_error)
            .with_secrets(secrets)
    }

    /// Checks an address pyannoteAI handed out: `secure` (`https` or `wss`), or `plain` only when
    /// the endpoint itself is on this computer. An endpoint on this computer needs no agreement
    /// because the audio stays here, so an address it hands out must be on this computer too.
    /// The error never shows the address, which carries a signature or a token.
    fn check_returned_url(
        &self,
        url: &str,
        secure: &str,
        plain: &str,
        refused: &str,
    ) -> Result<(), ProviderError> {
        let parts = split(url);
        let scheme = parts.scheme.to_ascii_lowercase();
        let host = parts.hostname();
        let usable = !host.is_empty()
            && !url.chars().any(|c| c.is_whitespace() || c.is_control())
            && (scheme == secure || (scheme == plain && self.is_loopback()));
        if !usable {
            return Err(ProviderError::config(refused));
        }
        if self.is_loopback() && !is_loopback(&host) {
            return Err(ProviderError::config(format!(
                "{LABEL} on this computer handed out an address on another computer, so Voice sent nothing there. Audio for a server on this computer stays on this computer."
            )));
        }
        Ok(())
    }
}

/// The endpoint as Voice stores and calls it: trimmed, without a trailing `/`, and
/// [`DEFAULT_PYANNOTE_ENDPOINT`] when empty. It must be `https`, or `http` on a loopback host,
/// without a query, a fragment or credentials. Anything else is a config error.
pub fn normalize_endpoint(endpoint: &str) -> Result<String, ProviderError> {
    let endpoint = endpoint.trim();
    if endpoint.is_empty() {
        return Ok(DEFAULT_PYANNOTE_ENDPOINT.to_string());
    }
    let invalid = || {
        ProviderError::config(format!(
            "This endpoint isn't a valid web address: {endpoint}"
        ))
    };
    if endpoint.contains(['?', '#', '@', '\\'])
        || endpoint
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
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
    Ok(format!(
        "{scheme}://{}{}",
        parts.netloc.to_ascii_lowercase(),
        parts.path.trim_end_matches('/')
    ))
}

fn normalize_model(model: &str) -> Result<String, ProviderError> {
    let model = model.trim().to_ascii_lowercase();
    if model.is_empty() {
        return Ok(DEFAULT_PYANNOTE_MODEL.to_string());
    }
    if PYANNOTE_MODELS.contains(&model.as_str()) {
        Ok(model)
    } else {
        Err(ProviderError::config(format!(
            "pyannoteAI has no model called {model}. Choose Precision-3, Precision-2 or Community-1 in {SETTINGS_PAGE}."
        )))
    }
}

/// pyannoteAI's own meaning of a refused API request; other statuses are described as usual,
/// with 401 and 403 as auth errors.
fn api_status_error(status: u16, _body: &str) -> Option<ProviderError> {
    match status {
        402 => Some(ProviderError::provider(
            "pyannoteAI subscription or credits required.",
        )),
        429 => Some(ProviderError::provider(
            "pyannoteAI is limiting requests right now. Wait a minute and try again.",
        )),
        _ => None,
    }
}

/// A job poll's refusal that says to ask again later, not that the job failed: a rate limit, or
/// a gateway in front of the API that couldn't reach it for a moment. These come back as network
/// errors, which [`PyannoteBatch::wait_for_job`] rides out; anything else as usual. A gateway's
/// answer is left out: it is often a page of HTML and can quote the request.
fn poll_status_error(status: u16, body: &str) -> Option<ProviderError> {
    match status {
        429 => Some(ProviderError::new(
            ErrorKind::Network,
            "pyannoteAI is limiting requests right now. Wait a minute and try again.",
        )),
        500..=599 => Some(ProviderError::new(
            ErrorKind::Network,
            format!("pyannoteAI couldn't answer for a moment (HTTP {status}). Try again."),
        )),
        _ => api_status_error(status, body),
    }
}

/// A refused upload. The storage's answer is left out: it can quote the signed request.
fn upload_status_error(status: u16, _body: &str) -> Option<ProviderError> {
    Some(ProviderError::provider(format!(
        "pyannoteAI's storage refused the audio upload (HTTP {status}). Try again."
    )))
}

/// The pieces of a handed-out address worth scrubbing: all of it, everything after the host,
/// the query and each query value, longest first so the whole goes before its parts.
fn url_secrets(url: &str) -> Vec<String> {
    let mut secrets = vec![url.to_string()];
    if let Some((_, rest)) = url.split_once("://") {
        if let Some(start) = rest.find(['/', '?']) {
            secrets.push(rest[start..].to_string());
        }
    }
    if let Some((_, query)) = url.split_once('?') {
        secrets.push(query.to_string());
        for pair in query.split('&') {
            let value = pair.split_once('=').map_or(pair, |(_, value)| value);
            secrets.push(value.to_string());
        }
    }
    secrets.retain(|secret| secret.len() >= MIN_SECRET_LEN);
    secrets
}

/// `error` without any of `secrets`.
fn scrub_all(secrets: &[String], error: ProviderError) -> ProviderError {
    ProviderError {
        kind: error.kind,
        message: scrub_secrets(&error.message, secrets),
    }
}

fn unreadable() -> ProviderError {
    ProviderError::provider(format!("{LABEL} sent a response Voice couldn't read."))
}

/// A non-empty string field of a response.
fn string_field(value: &Value, name: &str) -> Result<String, ProviderError> {
    value
        .get(name)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
        .ok_or_else(unreadable)
}

fn stopped() -> ProviderError {
    ProviderError::provider(STOPPED_MESSAGE)
}

fn check_stop(stop: &AtomicBool) -> Result<(), ProviderError> {
    if stop.load(Ordering::SeqCst) {
        Err(stopped())
    } else {
        Ok(())
    }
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
    let seconds = wait.as_secs();
    if seconds >= 60 && seconds % 60 == 0 {
        let minutes = seconds / 60;
        if minutes == 1 {
            "1 minute".to_string()
        } else {
            format!("{minutes} minutes")
        }
    } else {
        seconds_text(wait)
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

/// Asked right before a post-meeting job sends anything the user's agreement covers: before it
/// asks for an upload address and again right before the audio goes there. An error ends the job
/// with that error and nothing more goes out. Settings can change while a request is under way,
/// such as an agreement taken back or another provider or host chosen.
pub type BeforeUpload = Arc<dyn Fn() -> Result<(), ProviderError> + Send + Sync>;

/// Diarizes a finished recording. A trait so the meeting code can be tested without a provider.
pub trait BatchDiarizer: Send + Sync {
    /// The model this diarizer asks for, such as "precision-3".
    fn model(&self) -> String;
    /// Uploads the 16 kHz mono 16-bit WAV at `wav`, diarizes it and returns its turns in seconds
    /// of that file. Checks `stop` between steps and polls; a set `stop` returns
    /// `Err(ProviderError { kind: ErrorKind::Provider, message: STOPPED_MESSAGE })`.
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

impl fmt::Debug for PyannoteBatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PyannoteBatch")
            .field("cfg", &self.cfg)
            .field("poll_interval", &self.poll_interval)
            .field("max_wait", &self.max_wait)
            .field("before_upload", &self.before_upload.is_some())
            .finish()
    }
}

impl PyannoteBatch {
    /// Polls every 1.5 s and waits at most 30 minutes for a job.
    pub fn new(cfg: PyannoteConfig) -> PyannoteBatch {
        PyannoteBatch {
            cfg,
            poll_interval: POLL_INTERVAL,
            max_wait: MAX_JOB_WAIT,
            before_upload: None,
        }
    }

    /// Asks `check` before `POST /media/input` and again right before the audio's `PUT`, once
    /// the upload address came back: see [`BeforeUpload`].
    pub fn with_before_upload(mut self, check: BeforeUpload) -> PyannoteBatch {
        self.before_upload = Some(check);
        self
    }

    fn may_upload(&self) -> Result<(), ProviderError> {
        match &self.before_upload {
            Some(check) => check(),
            None => Ok(()),
        }
    }

    /// Replaces the 1.5 s between polls, for tests.
    pub fn with_poll_interval(mut self, every: Duration) -> PyannoteBatch {
        self.poll_interval = every.clamp(Duration::from_millis(1), MAX_WAIT);
        self
    }

    /// Replaces the 30 minutes a job may take.
    pub fn with_max_wait(mut self, max: Duration) -> PyannoteBatch {
        self.max_wait = max.min(MAX_WAIT);
        self
    }

    fn run(
        &self,
        wav: &Path,
        stop: &AtomicBool,
        progress: &mut dyn FnMut(BatchStage),
        secrets: &mut Vec<String>,
    ) -> Result<Vec<RawTurn>, ProviderError> {
        check_stop(stop)?;
        self.may_upload()?;
        progress(BatchStage::Uploading);
        let auth = self.cfg.auth();
        let media = media_url(wav);

        let input = json!({ "url": media });
        let reply = self.cfg.http(self.cfg.timeout, secrets).post(
            &self.cfg.api_url("media/input"),
            &auth,
            "application/json",
            input.to_string().as_bytes(),
        )?;
        let upload = string_field(&reply.json(LABEL)?, "url")?;
        secrets.extend(url_secrets(&upload));
        self.cfg.check_returned_url(
            &upload,
            "https",
            "http",
            "pyannoteAI handed out an upload address that isn't secure, so Voice didn't send the audio.",
        )?;

        check_stop(stop)?;
        // Asking for the address took a while: what the user allowed then may not hold now.
        self.may_upload()?;
        // The presigned URL is its own permission: the key never goes to the storage.
        Http::no_redirects(self.cfg.timeout, LABEL)
            .with_status_errors(upload_status_error)
            .with_secrets(secrets)
            .put_file(&upload, &[], "application/octet-stream", wav)?;

        check_stop(stop)?;
        let mut job = json!({ "url": media, "model": self.cfg.model });
        // Exclusive diarization gives one speaker at a time, which is what passages need. Only
        // the precision models offer it; the open-source community model doesn't.
        if matches!(self.cfg.model.as_str(), "precision-3" | "precision-2") {
            job["exclusive"] = json!(true);
        }
        let reply = self.cfg.http(self.cfg.timeout, secrets).post(
            &self.cfg.api_url("diarize"),
            &auth,
            "application/json",
            job.to_string().as_bytes(),
        )?;
        let id = string_field(&reply.json(LABEL)?, "jobId")?;
        self.wait_for_job(&id, stop, progress, secrets)
    }

    /// Polls the job until it ends. The job runs and is billed on pyannoteAI's side whatever
    /// happens to a poll, and trying again means uploading again, so a poll that fails for a
    /// moment is asked again, later each time, up to [`MAX_POLL_FAILURES`] in a row.
    fn wait_for_job(
        &self,
        id: &str,
        stop: &AtomicBool,
        progress: &mut dyn FnMut(BatchStage),
        secrets: &[String],
    ) -> Result<Vec<RawTurn>, ProviderError> {
        let api = Http::no_redirects(self.cfg.timeout, LABEL)
            .with_status_errors(poll_status_error)
            .with_secrets(secrets);
        let auth = self.cfg.auth();
        let url = self.cfg.api_url(&format!("jobs/{}", quote(id, "")));
        let deadline = deadline_after(self.max_wait);
        let mut stage = None;
        let mut failures = 0;
        loop {
            check_stop(stop)?;
            match api.get(&url, &auth, &[]) {
                Ok(reply) => {
                    failures = 0;
                    match job_state(&reply.json(LABEL)?, secrets)? {
                        JobState::Waiting(next) => {
                            if stage != Some(next) {
                                stage = Some(next);
                                progress(next);
                            }
                        }
                        JobState::Done(turns) => return Ok(turns),
                    }
                }
                // A dropped connection, a rate limit or a busy gateway during a long job isn't
                // the job failing.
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
                    format!(
                        "pyannoteAI didn't finish diarizing within {}. Try again.",
                        wait_text(self.max_wait)
                    ),
                ));
            }
            let wait = poll_wait(self.poll_interval, failures);
            sleep_unless_stopped(stop, wait.min(left))?;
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
        self.run(wav, stop, progress, &mut secrets)
            .map_err(|error| scrub_all(&secrets, error))
    }
}

/// The wait before the next poll: `every`, doubled for each failed poll in a row, at most
/// [`MAX_POLL_BACKOFF`] once it has failed.
fn poll_wait(every: Duration, failures: u32) -> Duration {
    if failures == 0 {
        return every;
    }
    every
        .saturating_mul(1u32 << failures.min(16))
        .min(MAX_POLL_BACKOFF.max(every))
}

/// A fresh `media://` address for one upload: `rukoo-`, the file's name in `[a-z0-9-]`, and the
/// time and a counter, so two uploads never share an object.
fn media_url(wav: &Path) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let stem = wav
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_lowercase())
        .unwrap_or_default();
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
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    let count = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("media://rukoo-{name}-{nanos:x}-{count:x}.wav")
}

enum JobState {
    Waiting(BatchStage),
    Done(Vec<RawTurn>),
}

/// A job poll's answer: still waiting, the turns, or the job's own error without `secrets`.
fn job_state(job: &Value, secrets: &[String]) -> Result<JobState, ProviderError> {
    let status = job
        .get("status")
        .and_then(Value::as_str)
        .map(|status| status.trim().to_ascii_lowercase())
        .ok_or_else(unreadable)?;
    match status.as_str() {
        "pending" | "created" => Ok(JobState::Waiting(BatchStage::Queued)),
        "running" => Ok(JobState::Waiting(BatchStage::Running)),
        "succeeded" => turns(job.get("output")).map(JobState::Done),
        "failed" => Err(job_error(
            job,
            "pyannoteAI couldn't diarize the audio",
            secrets,
        )),
        "canceled" | "cancelled" => Err(job_error(
            job,
            "pyannoteAI canceled the diarization",
            secrets,
        )),
        // A status this Voice doesn't know yet: the job hasn't ended, as far as Voice can tell.
        _ => Ok(JobState::Waiting(BatchStage::Running)),
    }
}

/// The turns of a finished job: `exclusiveDiarization` when it has any, else `diarization`. A
/// turn without a speaker or with times that aren't a span is left out.
fn turns(output: Option<&Value>) -> Result<Vec<RawTurn>, ProviderError> {
    let output = output
        .filter(|output| output.is_object())
        .ok_or_else(unreadable)?;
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
            (start_s >= 0.0 && end_s >= start_s).then_some(RawTurn {
                speaker,
                start_s,
                end_s,
            })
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
    let reason = job
        .get("output")
        .and_then(|output| output.get("error"))
        .map(|reason| reason_text(reason, secrets))
        .unwrap_or_default();
    if reason.is_empty() {
        ProviderError::provider(format!("{what}."))
    } else {
        ProviderError::provider(format!("{what}: {reason}"))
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
    shorten(&scrub_secrets(
        &crate::cleanup::collapse_whitespace(&text),
        secrets,
    ))
}

/// What the live endpoint says while audio streams.
#[derive(Clone, Debug, PartialEq)]
pub enum LiveDiarEvent {
    /// `speaker` started talking at `timestamp_s` seconds of the stream.
    SpeakerStart { timestamp_s: f64, speaker: String },
    /// `speaker` stopped talking at `timestamp_s` seconds of the stream.
    SpeakerEnd { timestamp_s: f64, speaker: String },
    /// The stream is `stream_duration_s` long and labelled up to `last_predicted_s`.
    Heartbeat {
        stream_duration_s: f64,
        last_predicted_s: f64,
    },
    /// The endpoint closed the socket, after `end_of_stream` or on its own. It comes once; more
    /// audio needs a new session.
    Closed,
}

/// One open live session. Owned by one thread.
pub trait LiveCloudStream: Send {
    /// Sends 16 kHz mono audio; samples short of a whole 100 ms frame wait for the next push.
    fn push(&mut self, pcm: &[i16]) -> Result<(), ProviderError>;
    /// Events received so far; waits at most `wait` for the first.
    fn poll(&mut self, wait: Duration) -> Result<Vec<LiveDiarEvent>, ProviderError>;
    /// Sends what is left of the last frame, then `end_of_stream`, after which the endpoint sends
    /// its last events and closes.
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

impl fmt::Debug for PyannoteLive {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PyannoteLive")
            .field("cfg", &self.cfg)
            .finish()
    }
}

impl PyannoteLive {
    /// Each `connect` asks for a session and opens its socket within the config's timeout, at
    /// most 10 s.
    pub fn new(cfg: PyannoteConfig) -> PyannoteLive {
        PyannoteLive { cfg }
    }

    /// How long the session request, the connection and each write may take.
    fn timeout(&self) -> Duration {
        self.cfg
            .timeout
            .min(CONNECT_TIMEOUT)
            .max(Duration::from_millis(1))
    }

    fn open(&self, secrets: &mut Vec<String>) -> Result<LiveStream, ProviderError> {
        let timeout = self.timeout();
        let session = json!({ "heartbeat": { "enabled": true, "interval": LIVE_HEARTBEAT_MS } });
        let reply = self.cfg.http(timeout, secrets).post(
            &self.cfg.api_url("live"),
            &self.cfg.auth(),
            "application/json",
            session.to_string().as_bytes(),
        )?;
        let session = reply.json(LABEL)?;
        let url = string_field(&session, "url")?;
        secrets.extend(url_secrets(&url));
        let id = session
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let refused = "pyannoteAI handed out a live stream address that isn't secure, so Voice didn't connect.";
        self.cfg.check_returned_url(&url, "wss", "ws", refused)?;

        let unusable = || {
            ProviderError::config("pyannoteAI handed out a live stream address Voice can't use.")
        };
        let mut request = url.as_str().into_client_request().map_err(|_| unusable())?;
        // The token in the address is the permission: no Authorization header goes along.
        request.headers_mut().insert(
            USER_AGENT,
            HeaderValue::from_static(concat!("rukoo-voice/", env!("CARGO_PKG_VERSION"))),
        );
        let tcp = connect_tcp(&url, timeout, LABEL)?;
        let _ = tcp.set_nodelay(true);
        // Set on this handle: on Windows a timeout set through a `try_clone` handle doesn't
        // reach reads on the original.
        tcp.set_read_timeout(Some(timeout))
            .and_then(|()| tcp.set_write_timeout(Some(timeout)))
            .map_err(|_| network_error(&url))?;
        let ws = match tungstenite::client_tls_with_config(request, tcp, None, None) {
            Ok((ws, _response)) => ws,
            Err(HandshakeError::Failure(error)) => {
                return Err(handshake_error(error, &url, timeout, unusable(), secrets))
            }
            // A read timeout during the handshake shows up as an interrupted handshake on Unix.
            Err(HandshakeError::Interrupted(_)) => return Err(timeout_error(LABEL, timeout)),
        };
        Ok(LiveStream {
            ws,
            url,
            id,
            timeout,
            secrets: secrets.clone(),
            partial: Vec::with_capacity(LIVE_CHUNK_SAMPLES),
            failed: None,
            ended: false,
            closed: false,
        })
    }
}

impl LiveCloudDiarizer for PyannoteLive {
    fn connect(&self) -> Result<Box<dyn LiveCloudStream>, ProviderError> {
        let mut secrets = vec![self.cfg.api_key.trim().to_string()];
        match self.open(&mut secrets) {
            Ok(stream) => Ok(Box::new(stream)),
            Err(error) => Err(scrub_all(&secrets, error)),
        }
    }
}

/// A refused live handshake, described without `secrets`: they go from the answer's body before
/// anything reads or cuts it.
fn handshake_error(
    error: WsError,
    url: &str,
    timeout: Duration,
    unusable: ProviderError,
    secrets: &[String],
) -> ProviderError {
    match error {
        WsError::Http(response) => {
            let status = response.status();
            let body = scrub_secrets(&handshake_body(&response), secrets);
            api_status_error(status.as_u16(), &body).unwrap_or_else(|| {
                let kind = match status.as_u16() {
                    401 | 403 => ErrorKind::Auth,
                    _ => ErrorKind::Provider,
                };
                ProviderError::new(
                    kind,
                    describe_api_error_scrubbed(
                        Some(status.as_u16()),
                        status.canonical_reason(),
                        &body,
                        secrets,
                    ),
                )
            })
        }
        WsError::Url(_) | WsError::HttpFormat(_) => unusable,
        other => transport_error(other, url, timeout),
    }
}

fn transport_error(error: WsError, url: &str, timeout: Duration) -> ProviderError {
    match error {
        WsError::Io(error) if is_timeout(&error) => timeout_error(LABEL, timeout),
        WsError::Io(_) | WsError::Tls(_) => network_error(url),
        WsError::ConnectionClosed
        | WsError::AlreadyClosed
        | WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake) => ProviderError::new(
            ErrorKind::Network,
            "pyannoteAI closed the live stream before it finished.",
        ),
        other => ProviderError::provider(format!("The live stream to {LABEL} failed: {other}")),
    }
}

/// Samples as little-endian 32-bit floats in [-1, 1), the `pcm_f32le` pyannoteAI reads.
fn f32_frame(samples: &[i16]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(samples.len() * 4);
    for sample in samples {
        bytes.extend_from_slice(&(*sample as f32 / 32768.0).to_le_bytes());
    }
    bytes
}

/// One live session's socket.
struct LiveStream {
    ws: WebSocket<MaybeTlsStream<TcpStream>>,
    /// The socket address. It carries the session's token, so it is never shown.
    url: String,
    id: String,
    timeout: Duration,
    /// The key and the pieces of `url`, scrubbed from every error.
    secrets: Vec<String>,
    /// Samples short of a whole frame, sent with the next push or by `end`.
    partial: Vec<i16>,
    /// Sticky: once the session failed, every later call returns this.
    failed: Option<ProviderError>,
    /// `end_of_stream` was sent.
    ended: bool,
    /// The socket closed; `Closed` went out.
    closed: bool,
}

impl fmt::Debug for LiveStream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LiveStream")
            .field("host", &endpoint_host(&self.url))
            .field("id", &self.id)
            .field("buffered", &self.partial.len())
            .field("ended", &self.ended)
            .field("closed", &self.closed)
            .field("failed", &self.failed)
            .finish()
    }
}

impl LiveStream {
    fn set_read_timeout(&self, timeout: Duration) -> std::io::Result<()> {
        match socket_of(&self.ws) {
            Some(socket) => socket.set_read_timeout(Some(timeout)),
            None => Err(std::io::Error::from(std::io::ErrorKind::Unsupported)),
        }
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
        loop {
            let left = if out.is_empty() {
                deadline.saturating_duration_since(Instant::now())
            } else {
                Duration::ZERO
            };
            if self.set_read_timeout(left.max(DRAIN)).is_err() {
                let error = network_error(&self.url);
                self.fail(error);
                return;
            }
            match self.ws.read() {
                Ok(Message::Text(text)) => {
                    // Anything that isn't JSON isn't one of pyannoteAI's events.
                    let Ok(message) = serde_json::from_str::<Value>(text.as_str()) else {
                        continue;
                    };
                    match parse_live_event(&message, &self.secrets) {
                        Ok(Some(event)) => out.push(event),
                        Ok(None) => {}
                        Err(error) => {
                            self.fail(error);
                            return;
                        }
                    }
                }
                Ok(Message::Close(_)) => {
                    self.close(out);
                    return;
                }
                Ok(_) => {}
                Err(WsError::Io(error)) if is_timeout(&error) => {
                    if !out.is_empty() || Instant::now() >= deadline {
                        return;
                    }
                }
                Err(WsError::ConnectionClosed | WsError::AlreadyClosed) => {
                    self.close(out);
                    return;
                }
                // A socket dropped without a close frame is clean only after end_of_stream.
                Err(WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake))
                    if self.ended =>
                {
                    self.close(out);
                    return;
                }
                Err(error) => {
                    let error = transport_error(error, &self.url, self.timeout);
                    self.fail(error);
                    return;
                }
            }
        }
    }

    fn send(&mut self, message: Message) -> Result<(), ProviderError> {
        if let Some(error) = &self.failed {
            return Err(error.clone());
        }
        let Err(error) = self.ws.send(message) else {
            return Ok(());
        };
        let mut error = transport_error(error, &self.url, self.timeout);
        // pyannoteAI may say why it dropped the session; that says more than the broken socket.
        let mut received = Vec::new();
        self.read_into(&mut received, WRITE_FAILURE_READ);
        if let Some(reason) = self.failed.take() {
            error = reason;
        }
        Err(self.fail(error))
    }

    fn usable(&self) -> Result<(), ProviderError> {
        if let Some(error) = &self.failed {
            return Err(error.clone());
        }
        if self.closed {
            return Err(ProviderError::new(
                ErrorKind::Network,
                "pyannoteAI closed the live stream.",
            ));
        }
        Ok(())
    }
}

impl LiveCloudStream for LiveStream {
    fn push(&mut self, pcm: &[i16]) -> Result<(), ProviderError> {
        self.usable()?;
        if self.ended {
            return Err(ProviderError::provider(
                "The live stream to pyannoteAI already ended.",
            ));
        }
        self.partial.extend_from_slice(pcm);
        if self.partial.len() < LIVE_CHUNK_SAMPLES {
            return Ok(());
        }
        let buffered = std::mem::take(&mut self.partial);
        let whole = buffered.len() / LIVE_CHUNK_SAMPLES * LIVE_CHUNK_SAMPLES;
        for frame in buffered[..whole].chunks_exact(LIVE_CHUNK_SAMPLES) {
            self.send(Message::binary(f32_frame(frame)))?;
        }
        self.partial = buffered[whole..].to_vec();
        Ok(())
    }

    fn poll(&mut self, wait: Duration) -> Result<Vec<LiveDiarEvent>, ProviderError> {
        if let Some(error) = &self.failed {
            return Err(error.clone());
        }
        let mut events = Vec::new();
        self.read_into(&mut events, wait);
        match &self.failed {
            // The events before an error still count; the error comes with the next call.
            Some(error) if events.is_empty() => Err(error.clone()),
            _ => Ok(events),
        }
    }

    fn end(&mut self) -> Result<(), ProviderError> {
        if let Some(error) = &self.failed {
            return Err(error.clone());
        }
        if self.ended || self.closed {
            return Ok(());
        }
        if !self.partial.is_empty() {
            let rest = std::mem::take(&mut self.partial);
            self.send(Message::binary(f32_frame(&rest)))?;
        }
        self.send(Message::text(
            json!({ "type": "end_of_stream" }).to_string(),
        ))?;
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
/// pyannoteAI's own message, which may sit at the top or under `data`, without `secrets`.
fn parse_live_event(
    message: &Value,
    secrets: &[String],
) -> Result<Option<LiveDiarEvent>, ProviderError> {
    let data = message.get("data");
    let field = |name: &str| data.and_then(|data| data.get(name));
    let seconds = |name: &str| {
        field(name)
            .and_then(Value::as_f64)
            .filter(|s| s.is_finite())
    };
    let kind = message.get("type").and_then(Value::as_str).unwrap_or("");
    let event = match kind {
        "diarization_speaker_start" | "diarization_speaker_end" => {
            let (Some(timestamp_s), Some(speaker)) = (
                seconds("timestamp"),
                field("speaker").and_then(speaker_text),
            ) else {
                return Ok(None);
            };
            if kind == "diarization_speaker_start" {
                LiveDiarEvent::SpeakerStart {
                    timestamp_s,
                    speaker,
                }
            } else {
                LiveDiarEvent::SpeakerEnd {
                    timestamp_s,
                    speaker,
                }
            }
        }
        "heartbeat" => {
            let Some(stream_duration_s) = seconds("stream_duration") else {
                return Ok(None);
            };
            LiveDiarEvent::Heartbeat {
                stream_duration_s,
                // Nothing labelled yet: the stream's start.
                last_predicted_s: seconds("last_predicted_timestamp").unwrap_or(0.0),
            }
        }
        "error" => {
            let reason = [
                message.get("message"),
                field("message"),
                message.get("error"),
            ]
            .into_iter()
            .flatten()
            .map(|reason| reason_text(reason, secrets))
            .find(|text| !text.is_empty())
            .unwrap_or_else(|| "no reason given".to_string());
            return Err(ProviderError::provider(format!(
                "pyannoteAI's live diarization failed: {reason}"
            )));
        }
        _ => return Ok(None),
    };
    Ok(Some(event))
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "pa-test-key-0123456789";

    #[test]
    fn endpoints_are_checked_and_normalized() {
        for (endpoint, normalized) in [
            ("", DEFAULT_PYANNOTE_ENDPOINT),
            ("   ", DEFAULT_PYANNOTE_ENDPOINT),
            (
                " https://api.pyannote.ai/v1/ ",
                "https://api.pyannote.ai/v1",
            ),
            ("HTTPS://API.pyannote.ai/v1", "https://api.pyannote.ai/v1"),
            (
                "https://eu.example.com:8443/api/v1",
                "https://eu.example.com:8443/api/v1",
            ),
            ("http://localhost:8000/v1", "http://localhost:8000/v1"),
            ("http://127.0.0.2:8000", "http://127.0.0.2:8000"),
            ("http://[::1]:8000/v1/", "http://[::1]:8000/v1"),
        ] {
            assert_eq!(
                normalize_endpoint(endpoint).unwrap(),
                normalized,
                "{endpoint:?}"
            );
        }
        for endpoint in [
            "http://api.pyannote.ai/v1",
            "http://192.168.1.10:8000/v1",
            "http://0.0.0.0:8000/v1",
        ] {
            let error = normalize_endpoint(endpoint).unwrap_err();
            assert_eq!(error.kind, ErrorKind::Config, "{endpoint}");
            assert!(error.message.contains("secure connection"), "{error:?}");
        }
        for endpoint in [
            "ftp://api.pyannote.ai/v1",
            "api.pyannote.ai/v1",
            "https://",
            "https://api.pyannote.ai:99999/v1",
            "https://api.pyannote.ai/v1?x=1",
            "https://api.pyannote.ai/v1#top",
            "https://user:secret@api.pyannote.ai/v1",
            "https://api pyannote.ai/v1",
            "wss://api.pyannote.ai/v1",
        ] {
            let error = normalize_endpoint(endpoint).unwrap_err();
            assert_eq!(error.kind, ErrorKind::Config, "{endpoint:?}");
        }
    }

    #[test]
    fn a_config_needs_a_key_and_a_known_model() {
        let cfg = PyannoteConfig::new(&format!(" {KEY} "), "", " Precision-2 ").unwrap();
        assert_eq!(cfg.api_key, KEY);
        assert_eq!(cfg.endpoint, DEFAULT_PYANNOTE_ENDPOINT);
        assert_eq!(cfg.model, "precision-2");
        assert_eq!(cfg.timeout, Duration::from_secs(60));
        assert_eq!(cfg.host(), "api.pyannote.ai");
        assert!(!cfg.is_loopback());
        assert_eq!(
            PyannoteConfig::new(KEY, "", "").unwrap().model,
            "precision-3"
        );
        assert!(
            PyannoteConfig::new(KEY, "http://127.0.0.1:9/v1", "community-1")
                .unwrap()
                .is_loopback()
        );

        let error = PyannoteConfig::new("  ", "", "").unwrap_err();
        assert_eq!(error.kind, ErrorKind::Config);
        assert_eq!(
            error.message,
            "Add a pyannoteAI API key in Settings > Meetings > Transcription."
        );
        let error = PyannoteConfig::new("key with spaces", "", "").unwrap_err();
        assert_eq!(error.kind, ErrorKind::Config);
        assert!(!error.message.contains("key with spaces"));
        let error = PyannoteConfig::new(KEY, "", "live-1").unwrap_err();
        assert_eq!(error.kind, ErrorKind::Config);
        let error = PyannoteConfig::new(KEY, "http://api.pyannote.ai/v1", "").unwrap_err();
        assert_eq!(error.kind, ErrorKind::Config);
    }

    #[test]
    fn debug_never_shows_the_key() {
        let cfg = PyannoteConfig::new(KEY, "", "").unwrap();
        let text = format!(
            "{cfg:?} {:?} {:?}",
            PyannoteBatch::new(cfg.clone()),
            PyannoteLive::new(cfg.clone())
        );
        assert!(!text.contains(KEY), "{text}");
        assert!(text.contains("<redacted>"), "{text}");
        assert!(text.contains("precision-3"), "{text}");
    }

    #[test]
    fn media_addresses_are_safe_and_unique() {
        let first = media_url(Path::new("Call Track (2026)é.wav"));
        let second = media_url(Path::new("Call Track (2026)é.wav"));
        assert_ne!(first, second);
        for url in [&first, &second] {
            let key = url
                .strip_prefix("media://rukoo-call-track-2026-")
                .and_then(|key| key.strip_suffix(".wav"))
                .unwrap_or_else(|| panic!("{url}"));
            assert!(
                key.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'),
                "{url}"
            );
        }
        let bare = media_url(Path::new("__.wav"));
        assert!(bare.starts_with("media://rukoo-audio-"), "{bare}");
        let long = media_url(Path::new(&"a".repeat(200)));
        assert!(long.len() < 100, "{long}");
    }

    #[test]
    fn handed_out_addresses_must_be_secure_away_from_this_computer() {
        let remote = PyannoteConfig::new(KEY, "", "").unwrap();
        let local = PyannoteConfig::new(KEY, "http://localhost:8000/v1", "").unwrap();
        let check = |cfg: &PyannoteConfig, url: &str| {
            cfg.check_returned_url(url, "https", "http", "refused")
        };
        assert!(check(&remote, "https://bucket.example.com/a?sig=1").is_ok());
        assert!(check(&local, "http://127.0.0.1:9/a?sig=1").is_ok());
        assert!(check(&local, "https://localhost:9/a?sig=1").is_ok());
        // A server on this computer needs no agreement, so it can't send the audio elsewhere,
        // also not over https.
        for url in [
            "https://bucket.example.com/a?sig=1",
            "http://storage.example.com/a?sig=1",
            "https://10.0.0.5/a",
        ] {
            let error = check(&local, url).unwrap_err();
            assert_eq!(error.kind, ErrorKind::Config, "{url}");
            assert!(error.message.contains("another computer"), "{error:?}");
            assert!(!error.message.contains("example"), "{error:?}");
        }
        let error = local
            .check_returned_url("ws://live.example.com/s?t=1", "wss", "ws", "refused")
            .unwrap_err();
        assert!(error.message.contains("another computer"), "{error:?}");
        assert!(local
            .check_returned_url("ws://[::1]:9/s?t=1", "wss", "ws", "refused")
            .is_ok());
        for url in [
            "http://bucket.example.com/a?sig=1",
            "ftp://bucket.example.com/a",
            "file:///C:/audio.wav",
            "https://",
            "https://bucket.example.com/a b",
            "javascript:alert(1)",
        ] {
            let error = check(&remote, url).unwrap_err();
            assert_eq!(error, ProviderError::config("refused"), "{url}");
        }
        let error = local
            .check_returned_url("wss://live.example.com/s", "https", "http", "refused")
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::Config);
    }

    #[test]
    fn handed_out_addresses_are_scrubbed_from_errors() {
        let url = "https://bucket.example.com/upload/rukoo-x.wav?X-Amz-Signature=sig-secret-123&X-Amz-Date=20261204";
        let mut secrets = vec![KEY.to_string()];
        secrets.extend(url_secrets(url));
        for leak in [
            format!("This endpoint isn't a valid web address: {url}"),
            "failed at /upload/rukoo-x.wav?X-Amz-Signature=sig-secret-123&X-Amz-Date=20261204"
                .to_string(),
            "signature sig-secret-123 didn't match".to_string(),
            format!("key {KEY} refused"),
        ] {
            let error = scrub_all(&secrets, ProviderError::provider(leak));
            assert!(!error.message.contains("sig-secret-123"), "{error:?}");
            assert!(!error.message.contains(KEY), "{error:?}");
            assert!(error.message.contains("<redacted>"), "{error:?}");
        }
        // Short, common pieces stay: they would mangle the message.
        let error = scrub_all(
            &url_secrets("ws://h/s?t=1"),
            ProviderError::provider("t=1 /s"),
        );
        assert_eq!(error.message, "t=1 /s");
    }

    /// A key and a signed token across the 220th character of a job's or a live session's error
    /// leave no prefix and no suffix of themselves behind.
    #[test]
    fn secrets_go_from_job_and_live_errors_before_they_are_cut_short() {
        let token = "X-Amz-Signature=sig-secret-abcdef1234567890abcdef";
        let url = format!("https://bucket.example.com/upload/rukoo.wav?{token}&X-Amz-Date=2026");
        let mut secrets = vec![KEY.to_string()];
        secrets.extend(url_secrets(&url));
        let survives = |text: &str| {
            for secret in [KEY, "sig-secret-abcdef1234567890abcdef"] {
                for piece in 6..=secret.len() {
                    if text.contains(&secret[..piece])
                        || text.contains(&secret[secret.len() - piece..])
                    {
                        return true;
                    }
                }
            }
            false
        };
        for at in [195usize, 205, 210, 215, 219] {
            for leak in [
                format!("{}{KEY} rejected", "x".repeat(at)),
                format!("{}{url} rejected", "x".repeat(at)),
                format!(
                    "{}sig-secret-abcdef1234567890abcdef rejected",
                    "y".repeat(at)
                ),
            ] {
                let failed = job_state(
                    &json!({"status": "failed", "output": {"error": leak}}),
                    &secrets,
                )
                .err()
                .unwrap();
                assert!(!survives(&failed.message), "{failed:?}");
                let canceled = job_state(
                    &json!({"status": "canceled", "output": {"error": {"message": leak}}}),
                    &secrets,
                )
                .err()
                .unwrap();
                assert!(!survives(&canceled.message), "{canceled:?}");
                let live = parse_live_event(
                    &json!({"type": "error", "data": {"message": leak}}),
                    &secrets,
                )
                .unwrap_err();
                assert!(!survives(&live.message), "{live:?}");
            }
        }
        // Without the secrets the cut leaves a prefix of the key behind: the cases above mean it.
        let leak = format!("{}{KEY} rejected", "x".repeat(210));
        let unscrubbed = job_state(&json!({"status": "failed", "output": {"error": leak}}), &[])
            .err()
            .unwrap();
        assert!(survives(&unscrubbed.message), "{unscrubbed:?}");
        assert!(!unscrubbed.message.contains(KEY), "{unscrubbed:?}");
    }

    #[test]
    fn jobs_prefer_exclusive_turns() {
        let turn = |speaker: &str, start: f64, end: f64| RawTurn {
            speaker: speaker.into(),
            start_s: start,
            end_s: end,
        };
        let done =
            |output: Value| match job_state(&json!({"status": "succeeded", "output": output}), &[])
            {
                Ok(JobState::Done(turns)) => turns,
                Ok(JobState::Waiting(stage)) => panic!("still {stage:?}"),
                Err(error) => panic!("{error:?}"),
            };
        let overlapping = json!([
            {"speaker": "SPEAKER_01", "start": 2.0, "end": 3.0},
            {"speaker": "SPEAKER_00", "start": 0.5, "end": 2.5}
        ]);
        let exclusive = json!([
            {"speaker": "SPEAKER_00", "start": 0.5, "end": 2.0},
            {"speaker": "SPEAKER_01", "start": 2.0, "end": 3.0}
        ]);
        assert_eq!(
            done(json!({"diarization": overlapping, "exclusiveDiarization": exclusive})),
            vec![turn("SPEAKER_00", 0.5, 2.0), turn("SPEAKER_01", 2.0, 3.0)]
        );
        // Without exclusive turns, or with none, the ordinary ones in time order.
        for output in [
            json!({"diarization": overlapping}),
            json!({"diarization": overlapping, "exclusiveDiarization": []}),
            json!({"diarization": overlapping, "exclusiveDiarization": null}),
        ] {
            assert_eq!(
                done(output),
                vec![turn("SPEAKER_00", 0.5, 2.5), turn("SPEAKER_01", 2.0, 3.0)]
            );
        }
        // Silence has no turns; broken turns are left out.
        assert_eq!(done(json!({"diarization": []})), Vec::new());
        assert_eq!(
            done(json!({"diarization": [
                {"speaker": "", "start": 0.0, "end": 1.0},
                {"speaker": "A", "start": 2.0, "end": 1.0},
                {"speaker": "A", "start": "0", "end": 1.0},
                {"start": 0.0, "end": 1.0},
                {"speaker": 3, "start": 0.0, "end": 1.0}
            ]})),
            vec![turn("3", 0.0, 1.0)]
        );
        for broken in [
            json!({"status": "succeeded"}),
            json!({"status": "succeeded", "output": {}}),
            json!({}),
        ] {
            assert!(job_state(&broken, &[]).is_err(), "{broken}");
        }
    }

    #[test]
    fn job_states_and_errors() {
        let stage = |status: &str| match job_state(&json!({ "status": status }), &[]) {
            Ok(JobState::Waiting(stage)) => stage,
            _ => panic!("{status} isn't waiting"),
        };
        assert_eq!(stage("pending"), BatchStage::Queued);
        assert_eq!(stage("created"), BatchStage::Queued);
        assert_eq!(stage("running"), BatchStage::Running);
        assert_eq!(stage("Something-New"), BatchStage::Running);
        let error = |job: Value| match job_state(&job, &[]) {
            Err(error) => error,
            Ok(_) => panic!("{job} didn't fail"),
        };
        assert_eq!(
            error(json!({"status": "failed", "output": {"error": "Audio is too short."}})),
            ProviderError::provider("pyannoteAI couldn't diarize the audio: Audio is too short.")
        );
        assert_eq!(
            error(json!({"status": "failed", "output": {"error": {"message": "  Bad\nfile "}}})),
            ProviderError::provider("pyannoteAI couldn't diarize the audio: Bad file")
        );
        assert_eq!(
            error(json!({"status": "failed"})),
            ProviderError::provider("pyannoteAI couldn't diarize the audio.")
        );
        assert_eq!(
            error(json!({"status": "canceled", "output": {"error": null}})),
            ProviderError::provider("pyannoteAI canceled the diarization.")
        );
    }

    #[test]
    fn live_events_are_read() {
        let event = |message: Value| parse_live_event(&message, &[]);
        assert_eq!(
            event(
                json!({"type": "diarization_speaker_start", "data": {"timestamp": 1.24, "speaker": "SPEAKER_00"}})
            ),
            Ok(Some(LiveDiarEvent::SpeakerStart {
                timestamp_s: 1.24,
                speaker: "SPEAKER_00".into()
            }))
        );
        assert_eq!(
            event(
                json!({"type": "diarization_speaker_end", "data": {"timestamp": 3.86, "speaker": "SPEAKER_00"}})
            ),
            Ok(Some(LiveDiarEvent::SpeakerEnd {
                timestamp_s: 3.86,
                speaker: "SPEAKER_00".into()
            }))
        );
        assert_eq!(
            event(
                json!({"type": "heartbeat", "data": {"stream_duration": 4.0, "last_predicted_timestamp": 3.8}})
            ),
            Ok(Some(LiveDiarEvent::Heartbeat {
                stream_duration_s: 4.0,
                last_predicted_s: 3.8
            }))
        );
        assert_eq!(
            event(
                json!({"type": "heartbeat", "data": {"stream_duration": 1.0, "last_predicted_timestamp": null}})
            ),
            Ok(Some(LiveDiarEvent::Heartbeat {
                stream_duration_s: 1.0,
                last_predicted_s: 0.0
            }))
        );
        for ignored in [
            json!({"type": "session_started"}),
            json!({"type": "diarization_speaker_start", "data": {"speaker": "SPEAKER_00"}}),
            json!({"type": "diarization_speaker_end", "data": {"timestamp": 1.0, "speaker": " "}}),
            json!({"type": "heartbeat", "data": {}}),
            json!({"data": {"timestamp": 1.0}}),
        ] {
            assert_eq!(event(ignored.clone()), Ok(None), "{ignored}");
        }
        assert_eq!(
            event(json!({"type": "error", "message": "Buffer overflow."})),
            Err(ProviderError::provider(
                "pyannoteAI's live diarization failed: Buffer overflow."
            ))
        );
        assert_eq!(
            event(json!({"type": "error", "data": {"message": "Idle timeout."}})),
            Err(ProviderError::provider(
                "pyannoteAI's live diarization failed: Idle timeout."
            ))
        );
        assert_eq!(
            event(json!({"type": "error"})),
            Err(ProviderError::provider(
                "pyannoteAI's live diarization failed: no reason given"
            ))
        );
    }

    #[test]
    fn frames_are_little_endian_floats() {
        let bytes = f32_frame(&[0, 16384, -32768, 32767]);
        let floats: Vec<f32> = bytes
            .chunks_exact(4)
            .map(|four| f32::from_le_bytes([four[0], four[1], four[2], four[3]]))
            .collect();
        assert_eq!(floats, vec![0.0, 0.5, -1.0, 32767.0 / 32768.0]);
        assert_eq!(f32_frame(&[0; LIVE_CHUNK_SAMPLES]).len(), 6400);
    }

    #[test]
    fn long_waits_read_in_minutes() {
        assert_eq!(wait_text(Duration::from_secs(30 * 60)), "30 minutes");
        assert_eq!(wait_text(Duration::from_secs(60)), "1 minute");
        assert_eq!(wait_text(Duration::from_millis(50)), "1 second");
        assert_eq!(wait_text(Duration::from_secs(90)), "90 seconds");
    }

    #[test]
    fn failed_polls_wait_longer_each_time() {
        let every = Duration::from_millis(1500);
        assert_eq!(poll_wait(every, 0), every);
        assert_eq!(poll_wait(every, 1), Duration::from_secs(3));
        assert_eq!(poll_wait(every, 3), Duration::from_secs(12));
        assert_eq!(poll_wait(every, 5), MAX_POLL_BACKOFF);
        assert_eq!(poll_wait(every, 40), MAX_POLL_BACKOFF);
        // A test's short interval stays short.
        let quick = Duration::from_millis(5);
        assert_eq!(poll_wait(quick, 2), Duration::from_millis(20));
    }

    #[test]
    fn polls_ride_out_rate_limits_and_busy_gateways() {
        for status in [429, 500, 502, 503, 504] {
            let error = poll_status_error(status, r#"{"message": "Try later"}"#).unwrap();
            assert_eq!(error.kind, ErrorKind::Network, "{status}");
        }
        // A gateway's answer stays out: it can be a page of HTML that quotes the request.
        assert_eq!(
            poll_status_error(503, r#"<html>Bad gateway for /v1/jobs?token=x</html>"#),
            Some(ProviderError::new(
                ErrorKind::Network,
                "pyannoteAI couldn't answer for a moment (HTTP 503). Try again."
            ))
        );
        assert_eq!(
            poll_status_error(402, ""),
            Some(ProviderError::provider(
                "pyannoteAI subscription or credits required."
            ))
        );
        // Statuses that won't change by asking again are described as usual.
        for status in [400, 401, 403, 404] {
            assert_eq!(poll_status_error(status, ""), None, "{status}");
        }
    }

    #[test]
    fn a_set_stop_ends_the_sleep() {
        let stop = AtomicBool::new(true);
        let started = Instant::now();
        assert_eq!(
            sleep_unless_stopped(&stop, Duration::from_secs(30)),
            Err(stopped())
        );
        assert!(started.elapsed() < Duration::from_secs(1));
        let stop = AtomicBool::new(false);
        assert_eq!(
            sleep_unless_stopped(&stop, Duration::from_millis(5)),
            Ok(())
        );
    }
}
