//! The HTTP client every provider uses, and the mapping of transport failures to user-facing errors.

use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

use ureq::http::StatusCode;

use super::urls::{host_and_port, is_local_host, split};
use super::{describe_api_error_scrubbed, scrub_secrets, ErrorKind, ProviderError};

/// A provider's own meaning for a refused request: the error for this status and body, or None
/// to describe it the usual way. The body comes without the client's secrets.
pub(crate) type StatusErrors = fn(u16, &str) -> Option<ProviderError>;

pub(crate) struct Http {
    agent: ureq::Agent,
    timeout: Duration,
    label: &'static str,
    status_errors: Option<StatusErrors>,
    /// Whether a redirect is followed. When it isn't, a 3xx answer is an error.
    redirects: bool,
    /// Scrubbed from a refused request's body before anything reads or cuts it.
    secrets: Vec<String>,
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
        Http::build(timeout, label, true)
    }

    /// A client that never follows a redirect: a 3xx answer is an error that names the status
    /// only, and nothing goes to the address it points at. A provider whose endpoint must stay
    /// `https`, or on this computer, uses it, so a redirect can't send a request elsewhere or
    /// over plain `http`.
    pub fn no_redirects(timeout: Duration, label: &'static str) -> Http {
        Http::build(timeout, label, false)
    }

    fn build(timeout: Duration, label: &'static str, redirects: bool) -> Http {
        // Python's requests applied its timeout to the connection and to each wait for data, not
        // to the whole call, so a long upload on a slow line still goes through. These phase
        // timeouts do the same.
        let mut config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_connect(Some(timeout))
            .timeout_per_write(Some(timeout))
            .timeout_recv_response(Some(timeout))
            .timeout_recv_body(Some(timeout))
            .user_agent(format!("rukoo-voice/{}", env!("CARGO_PKG_VERSION")));
        if !redirects {
            // With 0, ureq hands back the 3xx response itself without following it.
            config = config.max_redirects(0);
        }
        Http {
            agent: config.build().into(),
            timeout,
            label,
            status_errors: None,
            redirects,
            secrets: Vec::new(),
        }
    }

    /// Scrubs `secrets` from the body of a refused request before the provider's status errors
    /// read it and before it is described and cut short, so no part of one reaches an error.
    pub fn with_secrets(mut self, secrets: &[String]) -> Http {
        self.secrets = secrets.to_vec();
        self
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
        // Refused before its body is read: a redirect whose body stalls or breaks off would
        // otherwise end as a timeout or a network error, which a caller may try again. The answer
        // and its Location are left out: they can quote a signed address.
        if status.is_redirection() && !self.redirects {
            return Err(ProviderError::provider(format!(
                "{} answered with a redirect (HTTP {}). Voice doesn't follow redirects, so it sent nothing to the other address.",
                self.label,
                status.as_u16()
            )));
        }
        let body = response
            .body_mut()
            .read_to_vec()
            .map_err(|error| self.transport_error(error, url))?;
        if !status.is_success() {
            let text = scrub_secrets(&String::from_utf8_lossy(&body), &self.secrets);
            if let Some(error) = self
                .status_errors
                .and_then(|map| map(status.as_u16(), &text))
            {
                return Err(error);
            }
            return Err(ProviderError::new(
                status_kind(status),
                describe_api_error_scrubbed(
                    Some(status.as_u16()),
                    status.canonical_reason(),
                    &text,
                    &self.secrets,
                ),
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
    use std::sync::mpsc;
    use std::thread;
    use std::time::Instant;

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

    /// Answers one request on a loopback port with `head` as the whole response head and no body.
    fn answer_once(head: String) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/test", listener.local_addr().unwrap());
        let thread = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            loop {
                let mut header = String::new();
                reader.read_line(&mut header).unwrap();
                if header.trim_end().is_empty() {
                    break;
                }
            }
            let mut stream = stream;
            stream.write_all(head.as_bytes()).unwrap();
            line.trim_end().to_string()
        });
        (url, thread)
    }

    #[test]
    fn a_client_without_redirects_refuses_a_3xx_and_never_follows_it() {
        // Where the redirect points: it must never be asked.
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        target.set_nonblocking(true).unwrap();
        let location = format!(
            "http://{}/elsewhere?sig=secret-signature-123",
            target.local_addr().unwrap()
        );
        for status in [301, 302, 303, 307, 308] {
            let (url, server) = answer_once(format!(
                "HTTP/1.1 {status} Moved\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            ));
            let http = Http::no_redirects(Duration::from_secs(5), "Test");
            let error = http.get(&url, &[], &[]).err().expect("a redirect fails");
            assert_eq!(error.kind, ErrorKind::Provider, "{status}");
            assert!(
                error.message.contains(&format!("HTTP {status}")),
                "{error:?}"
            );
            assert!(!error.message.contains("secret-signature"), "{error:?}");
            assert!(!error.message.contains("elsewhere"), "{error:?}");
            assert_eq!(server.join().unwrap(), "GET /test HTTP/1.1");
            assert!(
                target.accept().is_err(),
                "the redirect's target got a request after {status}"
            );
        }
        // The usual client still follows one, so the target is asked.
        let (url, server) = answer_once(format!(
            "HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        ));
        target.set_nonblocking(false).unwrap();
        let follower = thread::spawn(move || {
            let (stream, _) = target.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let mut stream = stream;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
            )
            .unwrap();
            line
        });
        Http::new(Duration::from_secs(5), "Test")
            .get(&url, &[], &[])
            .unwrap();
        server.join().unwrap();
        assert!(follower.join().unwrap().starts_with("GET /elsewhere"));
    }

    /// A redirect is refused as soon as its status arrives. A body that never comes, or breaks
    /// off, never turns it into a timeout or a network error that a poll would try again.
    #[test]
    fn a_refused_redirect_never_waits_for_its_body() {
        let head =
            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/x\r\nContent-Length: 10000\r\n\r\n";
        let timeout = Duration::from_secs(10);

        // The server sends the head and holds the connection without the body until the client
        // is done.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/test", listener.local_addr().unwrap());
        let (done, held) = mpsc::channel::<()>();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.trim_end().is_empty() {
                    break;
                }
            }
            stream.write_all(head.as_bytes()).unwrap();
            stream.flush().unwrap();
            let _ = held.recv_timeout(Duration::from_secs(30));
        });
        let started = Instant::now();
        let error = Http::no_redirects(timeout, "Test")
            .get(&url, &[], &[])
            .err()
            .expect("a redirect fails");
        let took = started.elapsed();
        done.send(()).unwrap();
        server.join().unwrap();
        assert_eq!(error.kind, ErrorKind::Provider, "{error:?}");
        assert!(error.message.contains("HTTP 302"), "{error:?}");
        assert!(
            took < Duration::from_secs(3),
            "waited {took:?} for a body that never came"
        );

        // The server closes the connection after the head, short of the promised body.
        let (url, server) = answer_once(head.to_string());
        let error = Http::no_redirects(timeout, "Test")
            .get(&url, &[], &[])
            .err()
            .expect("a redirect fails");
        server.join().unwrap();
        assert_eq!(error.kind, ErrorKind::Provider, "{error:?}");
        assert!(error.message.contains("HTTP 302"), "{error:?}");
    }

    #[test]
    fn secrets_leave_a_refused_body_before_it_is_cut_short() {
        let secret = "sk-secret-abcdefghijklmnopqrstuvwxyz0123456789".to_string();
        // The secret straddles the 220th character of the provider's message.
        for at in [200usize, 210, 215, 219, 220] {
            let message = format!("{}{secret} and more text after it", "x".repeat(at));
            let body = serde_json::json!({ "message": message }).to_string();
            let reply: &'static str = Box::leak(body.into_boxed_str());
            let (url, server) = serve_once(400, reply);
            let http = Http::new(Duration::from_secs(5), "Test")
                .with_secrets(std::slice::from_ref(&secret));
            let error = http.put(&url, &[], "text/plain", b"x").err().unwrap();
            server.join().unwrap();
            for piece in 6..=secret.len() {
                assert!(
                    !error.message.contains(&secret[..piece]),
                    "a prefix of {piece} survived at {at}: {error:?}"
                );
                assert!(
                    !error.message.contains(&secret[secret.len() - piece..]),
                    "a suffix of {piece} survived at {at}: {error:?}"
                );
            }
        }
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
