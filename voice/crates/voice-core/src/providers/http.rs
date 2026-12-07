//! The HTTP client every provider uses, and the mapping of transport failures to user-facing errors.

use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

use super::realtime::is_timeout;
use super::urls::{host_and_port, is_local_host, split};
use super::{describe_api_error_scrubbed, scrub_secrets, ErrorKind, ProviderError};

/// A provider's own error for a refused request's status and (scrubbed) body, or None for the usual one.
pub(crate) type StatusErrors = fn(u16, &str) -> Option<ProviderError>;

pub(crate) struct Http {
    agent: ureq::Agent,
    timeout: Duration,
    label: &'static str,
    status_errors: Option<StatusErrors>,
    secrets: Vec<String>, // scrubbed from a refused request's body before anything reads or cuts it
}

pub(crate) struct Reply {
    pub body: Vec<u8>,
}

impl Reply {
    pub fn json(&self, label: &str) -> Result<serde_json::Value, ProviderError> {
        serde_json::from_slice(&self.body)
            .map_err(|_| ProviderError::provider(format!("{label} sent a response Voice couldn't read.")))
    }
}

type Headers<'a> = &'a [(&'static str, String)];

impl Http {
    /// A client that never follows a redirect: a 3xx answer is an error naming its status and target
    /// host, and nothing goes there. Every request may carry a provider key, and a provider whose
    /// endpoint must stay `https`, or on this computer, can't be sent elsewhere or over plain `http`.
    pub fn new(timeout: Duration, label: &'static str) -> Http {
        // Python's requests applied its timeout to the connection and to each wait for data, not to
        // the whole call, so a long upload on a slow line still goes through. These phase timeouts too.
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            // On a redirect to another server ureq drops `Authorization` but keeps Google's
            // `x-goog-api-key` and Anthropic's `x-api-key`. With 0 the 3xx comes back as it is.
            .max_redirects(0)
            .timeout_connect(Some(timeout))
            .timeout_per_write(Some(timeout))
            .timeout_recv_response(Some(timeout))
            .timeout_recv_body(Some(timeout))
            .user_agent(format!("rukoo-voice/{}", env!("CARGO_PKG_VERSION")));
        Http { agent: config.build().into(), timeout, label, status_errors: None, secrets: Vec::new() }
    }

    /// Scrubs `secrets` from a refused request's body before anything reads or cuts it.
    pub fn with_secrets(mut self, secrets: &[String]) -> Http {
        self.secrets = secrets.to_vec();
        self
    }

    /// Lets `map` turn some refused requests into the provider's own errors, such as a lapsed subscription.
    pub fn with_status_errors(mut self, map: StatusErrors) -> Http {
        self.status_errors = Some(map);
        self
    }

    pub fn post(&self, url: &str, headers: Headers, content_type: &str, body: &[u8]) -> Result<Reply, ProviderError> {
        let request = self.agent.post(url).header("Content-Type", content_type);
        let request = headers.iter().fold(request, |request, (name, value)| request.header(*name, value));
        self.finish(request.send(body), url)
    }

    pub fn get(&self, url: &str, headers: Headers, query: &[(&str, &str)]) -> Result<Reply, ProviderError> {
        let request = headers.iter().fold(self.agent.get(url), |request, (name, value)| request.header(*name, value));
        let request = query.iter().fold(request, |request, (name, value)| request.query(*name, *value));
        self.finish(request.call(), url)
    }

    /// A PUT of the file at `path`, read as it goes out, so a long meeting's audio is never held
    /// in memory twice. The request says its length: presigned storage URLs refuse a chunked body.
    pub fn put_file(
        &self,
        url: &str,
        headers: Headers,
        content_type: &str,
        path: &Path,
    ) -> Result<Reply, ProviderError> {
        let unreadable = |error: std::io::Error| {
            ProviderError::provider(format!("Voice couldn't read the audio to upload: {error}"))
        };
        let file = File::open(path).map_err(unreadable)?;
        let length = file.metadata().map_err(unreadable)?.len();
        let request =
            self.agent.put(url).header("Content-Type", content_type).header("Content-Length", length.to_string());
        let request = headers.iter().fold(request, |request, (name, value)| request.header(*name, value));
        // `take` keeps the body to the length the header promised, even if the file grew.
        self.finish(request.send(ureq::SendBody::from_owned_reader(file.take(length))), url)
    }

    fn finish(
        &self,
        result: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
        url: &str,
    ) -> Result<Reply, ProviderError> {
        let mut response = result.map_err(|error| self.transport_error(error, url))?;
        let status = response.status();
        // Refused before its body is read: a redirect whose body stalls or breaks off would
        // otherwise end as a timeout or a network error, which a caller may try again. Only the
        // Location's host is named: its path and query can quote a signed address.
        if status.is_redirection() {
            let location = response.headers().get("location").and_then(|value| value.to_str().ok()).unwrap_or_default();
            return Err(redirect_error(self.label, status.as_u16(), &scrub_secrets(location, &self.secrets)));
        }
        let body = response.body_mut().read_to_vec().map_err(|error| self.transport_error(error, url))?;
        if status.is_success() {
            return Ok(Reply { body });
        }
        let text = scrub_secrets(&String::from_utf8_lossy(&body), &self.secrets);
        if let Some(error) = self.status_errors.and_then(|map| map(status.as_u16(), &text)) {
            return Err(error);
        }
        let message =
            describe_api_error_scrubbed(Some(status.as_u16()), status.canonical_reason(), &text, &self.secrets);
        Err(ProviderError::new(status_kind(status.as_u16()), message))
    }

    fn transport_error(&self, error: ureq::Error, url: &str) -> ProviderError {
        match error {
            ureq::Error::Timeout(_) => timeout_error(self.label, self.timeout),
            ureq::Error::Io(io) if is_timeout(&io) => timeout_error(self.label, self.timeout),
            ureq::Error::Io(_)
            | ureq::Error::HostNotFound
            | ureq::Error::ConnectionFailed
            | ureq::Error::Tls(_)
            | ureq::Error::Rustls(_) => network_error(url),
            ureq::Error::BadUri(_) => invalid_endpoint(url),
            other => ProviderError::provider(format!("The request to {} failed: {other}", self.label)),
        }
    }
}

pub(crate) fn status_kind(status: u16) -> ErrorKind {
    if matches!(status, 401 | 403) {
        ErrorKind::Auth
    } else {
        ErrorKind::Provider
    }
}

/// A provider that answered with a redirect, which Voice doesn't follow: the key goes nowhere but the
/// endpoint in Settings. The message names the status and where the provider pointed, by host only.
pub(crate) fn redirect_error(label: &str, status: u16, location: &str) -> ProviderError {
    let host = split(location.trim()).hostname();
    let target = if host.is_empty() { "another address".to_string() } else { host };
    ProviderError::provider(format!(
        "{label} answered with a redirect (HTTP {status}) to {target}. Voice doesn't follow redirects, so it sent nothing there, your API key included."
    ))
}

pub(crate) fn invalid_endpoint(endpoint: &str) -> ProviderError {
    ProviderError::config(format!("This endpoint isn't a valid web address: {}", endpoint.trim()))
}

/// Differs from Ownkey on purpose: Ownkey said "Network error - check internet connection." even
/// for a local server that wasn't running. The message names the host and fits the case.
pub(crate) fn network_error(url: &str) -> ProviderError {
    let host = split(url.trim()).hostname();
    let message = if is_local_host(&host) {
        format!("Couldn't connect to {}. Check that the server is running.", host_and_port(url))
    } else if host.is_empty() {
        "Couldn't connect. Check the endpoint in Settings.".to_string()
    } else {
        format!("Couldn't reach {host}. Check your internet connection.")
    };
    ProviderError::new(ErrorKind::Network, message)
}

/// Differs from Ownkey on purpose: a slow provider is a timeout with its own message, not
/// "Transcription failed: HTTPSConnectionPool(...): Read timed out."
pub(crate) fn timeout_error(label: &str, timeout: Duration) -> ProviderError {
    ProviderError::new(
        ErrorKind::Timeout,
        format!("{label} didn't answer within {}. Try again.", seconds_text(timeout)),
    )
}

pub(crate) fn seconds_text(timeout: Duration) -> String {
    match timeout.as_secs_f64().ceil().max(1.0) as u64 {
        1 => "1 second".to_string(),
        seconds => format!("{seconds} seconds"),
    }
}
