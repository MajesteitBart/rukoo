//! The HTTP client every provider uses, and the mapping of transport failures to user-facing errors.

use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

use ureq::http::StatusCode;

use super::urls::{host_and_port, is_local_host, split};
use super::{describe_api_error, ErrorKind, ProviderError};

/// A provider's own meaning for a refused request: the error for this status and body, or None
/// to describe it the usual way.
pub(crate) type StatusErrors = fn(u16, &str) -> Option<ProviderError>;

pub(crate) struct Http {
    agent: ureq::Agent,
    timeout: Duration,
    label: &'static str,
    status_errors: Option<StatusErrors>,
}

pub(crate) struct Reply {
    pub body: Vec<u8>,
}

impl Reply {
    pub fn json(&self, label: &str) -> Result<serde_json::Value, ProviderError> {
        serde_json::from_slice(&self.body).map_err(|_| {
            ProviderError::provider(format!("{label} sent a response Voice couldn't read."))
        })
    }
}

impl Http {
    pub fn new(timeout: Duration, label: &'static str) -> Http {
        // Python's requests applied its timeout to the connection and to each wait for data, not
        // to the whole call, so a long upload on a slow line still goes through. These phase
        // timeouts do the same.
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_connect(Some(timeout))
            .timeout_per_write(Some(timeout))
            .timeout_recv_response(Some(timeout))
            .timeout_recv_body(Some(timeout))
            .user_agent(format!("rukoo-voice/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .into();
        Http {
            agent,
            timeout,
            label,
            status_errors: None,
        }
    }

    /// Lets `map` turn some refused requests into errors of the provider's own, such as a
    /// subscription that ran out. Statuses it leaves alone are described as usual.
    pub fn with_status_errors(mut self, map: StatusErrors) -> Http {
        self.status_errors = Some(map);
        self
    }

    pub fn post(
        &self,
        url: &str,
        headers: &[(&'static str, String)],
        content_type: &str,
        body: &[u8],
    ) -> Result<Reply, ProviderError> {
        let mut request = self.agent.post(url).header("Content-Type", content_type);
        for (name, value) in headers {
            request = request.header(*name, value);
        }
        self.finish(request.send(body), url)
    }

    pub fn get(
        &self,
        url: &str,
        headers: &[(&'static str, String)],
        query: &[(&str, &str)],
    ) -> Result<Reply, ProviderError> {
        let mut request = self.agent.get(url);
        for (name, value) in headers {
            request = request.header(*name, value);
        }
        for (name, value) in query {
            request = request.query(*name, *value);
        }
        self.finish(request.call(), url)
    }

    /// A PUT of a body that is already in memory.
    // pyannoteAI's upload, the one PUT Voice makes, streams its file with `put_file` instead.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn put(
        &self,
        url: &str,
        headers: &[(&'static str, String)],
        content_type: &str,
        body: &[u8],
    ) -> Result<Reply, ProviderError> {
        let mut request = self.agent.put(url).header("Content-Type", content_type);
        for (name, value) in headers {
            request = request.header(*name, value);
        }
        self.finish(request.send(body), url)
    }

    /// A PUT of the file at `path`, read as it goes out, so a long meeting's audio is never held
    /// in memory twice. The request says its length: presigned storage URLs refuse a chunked body.
    pub fn put_file(
        &self,
        url: &str,
        headers: &[(&'static str, String)],
        content_type: &str,
        path: &Path,
    ) -> Result<Reply, ProviderError> {
        let unreadable = |error: std::io::Error| {
            ProviderError::provider(format!("Voice couldn't read the audio to upload: {error}"))
        };
        let file = File::open(path).map_err(unreadable)?;
        let length = file.metadata().map_err(unreadable)?.len();
        let mut request = self
            .agent
            .put(url)
            .header("Content-Type", content_type)
            .header("Content-Length", length.to_string());
        for (name, value) in headers {
            request = request.header(*name, value);
        }
        // `take` keeps the body to the length the header promised, even if the file grew.
        let body = ureq::SendBody::from_owned_reader(file.take(length));
        self.finish(request.send(body), url)
    }

    fn finish(
        &self,
        result: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
        url: &str,
    ) -> Result<Reply, ProviderError> {
        let mut response = result.map_err(|error| self.transport_error(error, url))?;
        let status = response.status();
        let body = response
            .body_mut()
            .read_to_vec()
            .map_err(|error| self.transport_error(error, url))?;
        if !status.is_success() {
            let text = String::from_utf8_lossy(&body);
            if let Some(error) = self
                .status_errors
                .and_then(|map| map(status.as_u16(), &text))
            {
                return Err(error);
            }
            return Err(ProviderError::new(
                status_kind(status),
                describe_api_error(Some(status.as_u16()), status.canonical_reason(), &text),
            ));
        }
        Ok(Reply { body })
    }

    fn transport_error(&self, error: ureq::Error, url: &str) -> ProviderError {
        match error {
            ureq::Error::Timeout(_) => timeout_error(self.label, self.timeout),
            ureq::Error::Io(io)
                if matches!(
                    io.kind(),
                    std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                ) =>
            {
                timeout_error(self.label, self.timeout)
            }
            ureq::Error::Io(_)
            | ureq::Error::HostNotFound
            | ureq::Error::ConnectionFailed
            | ureq::Error::Tls(_)
            | ureq::Error::Rustls(_) => network_error(url),
            ureq::Error::BadUri(_) => ProviderError::config(format!(
                "This endpoint isn't a valid web address: {}",
                url.trim()
            )),
            other => {
                ProviderError::provider(format!("The request to {} failed: {other}", self.label))
            }
        }
    }
}

fn status_kind(status: StatusCode) -> ErrorKind {
    match status.as_u16() {
        401 | 403 => ErrorKind::Auth,
        _ => ErrorKind::Provider,
    }
}

/// Differs from Ownkey on purpose: Ownkey said "Network error - check internet connection." even
/// for a local server that wasn't running. The message names the host and fits the case.
pub(crate) fn network_error(url: &str) -> ProviderError {
    let host = split(url.trim()).hostname();
    let message = if is_local_host(&host) {
        format!(
            "Couldn't connect to {}. Check that the server is running.",
            host_and_port(url)
        )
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
        format!(
            "{label} didn't answer within {}. Try again.",
            seconds_text(timeout)
        ),
    )
}

/// "1 second", "30 seconds": a timeout rounded up to whole seconds.
pub(crate) fn seconds_text(timeout: Duration) -> String {
    let seconds = timeout.as_secs_f64().ceil().max(1.0) as u64;
    if seconds == 1 {
        "1 second".to_string()
    } else {
        format!("{seconds} seconds")
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::thread;

    use super::*;
    use crate::speakers::tests::TempDir;

    /// What the fake server read: the request line, lower-case header names, and the body.
    struct Seen {
        line: String,
        headers: Vec<(String, String)>,
        body: Vec<u8>,
    }

    impl Seen {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.as_str())
        }
    }

    /// Accepts one request on a loopback port, answers `status` and returns what it read. The
    /// body is read by Content-Length only: a chunked body would come back empty.
    fn serve_once(status: u16, reply: &'static str) -> (String, thread::JoinHandle<Seen>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/upload?sig=abc", listener.local_addr().unwrap());
        let thread = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let mut headers = Vec::new();
            loop {
                let mut header = String::new();
                reader.read_line(&mut header).unwrap();
                let header = header.trim_end();
                if header.is_empty() {
                    break;
                }
                let (name, value) = header.split_once(':').unwrap();
                headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
            }
            let length = headers
                .iter()
                .find(|(name, _)| name == "content-length")
                .map_or(0, |(_, value)| value.parse::<usize>().unwrap());
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let mut stream = stream;
            write!(
                stream,
                "HTTP/1.1 {status} Status\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                reply.len()
            )
            .unwrap();
            Seen {
                line: line.trim_end().to_string(),
                headers,
                body,
            }
        });
        (url, thread)
    }

    #[test]
    fn put_file_streams_with_a_length_and_no_chunks() {
        let dir = TempDir::new("http-put-file");
        let path = dir.join("audio.wav");
        let bytes: Vec<u8> = (0..70_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&path, &bytes).unwrap();
        let (url, server) = serve_once(200, "");
        let http = Http::new(Duration::from_secs(5), "Test");
        http.put_file(&url, &[], "application/octet-stream", &path)
            .unwrap();
        let seen = server.join().unwrap();
        assert_eq!(seen.line, "PUT /upload?sig=abc HTTP/1.1");
        assert_eq!(seen.header("content-length"), Some("70000"));
        assert_eq!(seen.header("transfer-encoding"), None);
        assert_eq!(seen.header("authorization"), None);
        assert_eq!(
            seen.header("content-type"),
            Some("application/octet-stream")
        );
        assert_eq!(seen.body, bytes);
    }

    #[test]
    fn put_sends_the_body_and_its_headers() {
        let (url, server) = serve_once(200, "{\"ok\":true}");
        let http = Http::new(Duration::from_secs(5), "Test");
        let reply = http
            .put(&url, &[("X-Test", "1".into())], "text/plain", b"hello")
            .unwrap();
        assert_eq!(reply.json("Test").unwrap()["ok"], true);
        let seen = server.join().unwrap();
        assert!(seen.line.starts_with("PUT "), "{}", seen.line);
        assert_eq!(seen.header("content-length"), Some("5"));
        assert_eq!(seen.header("x-test"), Some("1"));
        assert_eq!(seen.body, b"hello");
    }

    #[test]
    fn a_missing_file_is_an_error_before_anything_is_sent() {
        let dir = TempDir::new("http-put-missing");
        let http = Http::new(Duration::from_secs(5), "Test");
        let error = http
            .put_file(
                "http://127.0.0.1:1/upload",
                &[],
                "application/octet-stream",
                &dir.join("missing.wav"),
            )
            .err()
            .expect("no file, no upload");
        assert_eq!(error.kind, ErrorKind::Provider);
        assert!(error.message.starts_with("Voice couldn't read the audio"));
    }

    #[test]
    fn status_errors_replace_the_usual_description() {
        fn map(status: u16, _body: &str) -> Option<ProviderError> {
            (status == 402).then(|| ProviderError::provider("Pay up."))
        }
        let (url, server) = serve_once(402, "{\"message\":\"no credits\"}");
        let http = Http::new(Duration::from_secs(5), "Test").with_status_errors(map);
        let error = http.put(&url, &[], "text/plain", b"x").err().unwrap();
        assert_eq!(error, ProviderError::provider("Pay up."));
        server.join().unwrap();

        // A status the map leaves alone keeps the provider's own message.
        let (url, server) = serve_once(401, "{\"message\":\"bad key\"}");
        let http = Http::new(Duration::from_secs(5), "Test").with_status_errors(map);
        let error = http.put(&url, &[], "text/plain", b"x").err().unwrap();
        assert_eq!(error.kind, ErrorKind::Auth);
        assert_eq!(error.message, "API error 401: bad key");
        server.join().unwrap();
    }
}
