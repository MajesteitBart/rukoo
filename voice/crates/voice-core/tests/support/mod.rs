//! Test helpers: temporary folders and a local fake HTTP server that records every request.
//! No test talks to a real provider or uses a real key.

#![allow(dead_code)]

#[path = "../../../voice-s3-fake/src/http.rs"]
mod http;

use std::io::{BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::Value;

#[rustfmt::skip]
#[path = "../../../../test-support/tempdir.rs"]
mod tempdir;
pub use tempdir::TempDir;
impl TempDir {
    pub fn join(&self, part: &str) -> PathBuf {
        self.path().join(part)
    }
}

#[derive(Clone, Debug)]
pub struct Recorded {
    pub method: String,
    /// Path and query, as sent.
    pub target: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Recorded {
    pub fn header(&self, name: &str) -> Option<&str> {
        let name = name.to_ascii_lowercase();
        http::header(&self.headers, &name)
    }

    pub fn path(&self) -> &str {
        self.target.split('?').next().unwrap_or("")
    }

    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).expect("request body is JSON")
    }
}

#[derive(Clone, Debug)]
pub struct Reply {
    pub status: u16,
    pub body: Vec<u8>,
    pub content_type: &'static str,
    pub location: Option<String>,
}

impl Reply {
    pub fn json(status: u16, body: Value) -> Reply {
        Reply { status, body: body.to_string().into_bytes(), content_type: "application/json", location: None }
    }

    pub fn text(status: u16, body: &str) -> Reply {
        Reply { status, body: body.as_bytes().to_vec(), content_type: "text/plain", location: None }
    }

    pub fn redirect(status: u16, location: &str) -> Reply {
        Reply { location: Some(location.into()), ..Reply::text(status, "") }
    }
}

type Handler = dyn Fn(&Recorded) -> Reply + Send + Sync;

pub struct FakeServer {
    port: u16,
    requests: Arc<Mutex<Vec<Recorded>>>,
    stopped: Arc<AtomicBool>,
}

impl FakeServer {
    pub fn start(handler: impl Fn(&Recorded) -> Reply + Send + Sync + 'static) -> FakeServer {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind fake server");
        let port = listener.local_addr().unwrap().port();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let stopped = Arc::new(AtomicBool::new(false));
        let handler: Arc<Handler> = Arc::new(handler);
        let (recorded, stop) = (requests.clone(), stopped.clone());
        thread::spawn(move || {
            for stream in listener.incoming() {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = stream else { continue };
                let (recorded, handler) = (recorded.clone(), handler.clone());
                thread::spawn(move || serve(stream, &recorded, &*handler));
            }
        });
        FakeServer { port, requests, stopped }
    }

    pub fn always(reply: Reply) -> FakeServer {
        FakeServer::start(move |_| reply.clone())
    }

    pub fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    pub fn requests(&self) -> Vec<Recorded> {
        self.requests.lock().unwrap().clone()
    }

    pub fn only_request(&self) -> Recorded {
        let requests = self.requests();
        assert_eq!(requests.len(), 1, "expected exactly one request");
        requests.into_iter().next().unwrap()
    }
}

impl Drop for FakeServer {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
        // Wake the accept loop so it sees the flag.
        let _ = TcpStream::connect(("127.0.0.1", self.port));
    }
}

fn serve(stream: TcpStream, recorded: &Mutex<Vec<Recorded>>, handler: &Handler) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let Ok(Some(head)) = http::read_head(&mut reader) else { return };
    let Ok(body) = http::read_body(&mut reader, &head.headers, None) else { return };
    let http::RequestHead { method, target, headers } = head;
    let request = Recorded { method, target, headers, body };
    recorded.lock().unwrap().push(request.clone());
    let reply = handler(&request);
    let mut stream = stream;
    let location = reply.location.map(|to| format!("Location: {to}\r\n")).unwrap_or_default();
    let head = format!(
        "HTTP/1.1 {} Response\r\n{location}Content-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        reply.status,
        reply.content_type,
        reply.body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(&reply.body);
    let _ = stream.flush();
}
