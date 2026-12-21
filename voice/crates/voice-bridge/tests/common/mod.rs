//! Helpers shared by the integration tests: temporary folders, a fake `MeetingControl` and a
//! synchronous WebSocket client.

#![allow(dead_code)]

use std::fs;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tungstenite::client::IntoClientRequest;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message as Frame, WebSocket};
use voice_bridge::{
    BridgeServer, ControlError, EventLog, Handle, MeetingControl, MeetingSummary, Options, SplitResult, StartArgs,
    Status, Track,
};
use voice_protocol::{validate_discovery, validate_incoming, MeetingId, Side};

/// A meeting the fake knows, which isn't recording.
pub const DONE_MEETING: &str = "m-20261030-090000-00ff";
/// The id the fake gives a meeting it starts.
pub const NEW_MEETING: &str = "m-20261030-171203-4f2a";
/// No test waits longer than this for the server.
pub const READ_TIMEOUT: Duration = Duration::from_secs(10);

#[rustfmt::skip]
#[path = "../../../../test-support/tempdir.rs"]
mod tempdir;
pub use tempdir::TempDir;

/// A `MeetingControl` that records what it was asked and answers like a small Voice.
#[derive(Default)]
pub struct FakeControl {
    recording: Mutex<Option<String>>,
    pub started: Mutex<Vec<StartArgs>>,
    pub calls: Mutex<Vec<String>>,
    pub gate: Mutex<Option<mpsc::Receiver<()>>>,
    pub speakers_status: Mutex<Option<SplitResult>>,
}

impl MeetingControl for FakeControl {
    fn start(&self, args: StartArgs) -> Result<String, ControlError> {
        let mut recording = self.recording.lock().unwrap();
        if let Some(id) = recording.as_ref() {
            return Err(ControlError::busy(id.clone(), "Already recording."));
        }
        self.started.lock().unwrap().push(args);
        *recording = Some(NEW_MEETING.into());
        Ok(NEW_MEETING.into())
    }
    fn stop(&self, id: &str) -> Result<(), ControlError> {
        assert_eq!(self.recording.lock().unwrap().take().as_deref(), Some(id));
        Ok(())
    }
    fn pause(&self, _: &str) -> Result<(), ControlError> {
        unreachable!()
    }
    fn resume(&self, _: &str) -> Result<(), ControlError> {
        unreachable!()
    }
    fn list(&self, _: usize) -> Vec<MeetingSummary> {
        Vec::new()
    }
    fn get(&self, _: &str) -> Result<Value, ControlError> {
        unreachable!()
    }
    fn frame(&self, _: &str, _: u64) -> Result<Value, ControlError> {
        unreachable!()
    }
    fn replay(&self, request: Value) -> Result<Value, ControlError> {
        self.calls.lock().unwrap().push(request.to_string());
        match request["op"].as_str() {
            Some("freeze") => Ok(json!({"pin": "a".repeat(64), "count": 1, "offsetsMs": [0]})),
            Some("frame") => Ok(json!({"jpeg": "/9j/2Q=="})),
            Some("text") => {
                Ok(json!({"frames": [{"text": "Demo", "ocr": "ok", "jpeg": "/9j/2Q=="}], "jpeg": "/9j/2Q=="}))
            }
            Some("release") => Ok(json!({"released": true})),
            _ => unreachable!(),
        }
    }
    fn mark(&self, _: &str, label: Option<&str>) -> Result<(String, u64), ControlError> {
        assert_eq!(label, Some("wait"));
        self.gate.lock().unwrap().take().unwrap().recv_timeout(READ_TIMEOUT).unwrap();
        Ok(("k-1".into(), 4200))
    }
    fn speakers_status(&self, id: &str, track: Track) -> Result<Value, ControlError> {
        self.calls.lock().unwrap().push(format!("speakers.status {id} {track}"));
        if self.recording.lock().unwrap().as_deref() != Some(id) {
            return Err(ControlError::not_found("Unknown meeting."));
        }
        Ok(self.speakers_status.lock().unwrap().clone().unwrap_or(SplitResult::None).to_value())
    }
    fn status(&self) -> Status {
        Status {
            recording: self.recording.lock().unwrap().as_deref().and_then(MeetingId::parse),
            dictating: false,
            screen_default: None,
            diarization: None,
        }
    }
}

/// A started server with its log, fake control and discovery file.
pub struct Bridge {
    pub handle: Option<Handle>,
    pub log: EventLog,
    pub control: Arc<FakeControl>,
    pub discovery: voice_protocol::Discovery,
    pub discovery_path: PathBuf,
    pub dir: TempDir,
}

impl Bridge {
    pub fn start(tag: &str) -> Bridge {
        let dir = TempDir::new(tag);
        let log = EventLog::open(dir.path()).unwrap();
        let control = Arc::new(FakeControl::default());
        let discovery_path = dir.path().join("pair").join("bridge.json");
        let handle =
            BridgeServer::start_with(log.clone(), control.clone(), &discovery_path, "0.1.0", Options::default())
                .unwrap();
        let discovery = read_discovery(&discovery_path);
        assert_eq!(discovery.port, handle.port());
        Bridge { handle: Some(handle), log, control, discovery, discovery_path, dir }
    }

    pub fn port(&self) -> u16 {
        self.discovery.port
    }

    pub fn token(&self) -> &str {
        &self.discovery.token
    }

    pub fn client(&self, instance: Option<&str>, after: u64) -> (Client, Value) {
        let mut client = Client::connect(self.port());
        client.hello(self.token(), instance, after);
        let welcome = client.read();
        assert_eq!(welcome["type"], "welcome", "{welcome}");
        (client, welcome)
    }

    pub fn shutdown(&mut self) {
        self.handle.take().unwrap().shutdown();
    }
}

pub fn read_discovery(path: &Path) -> voice_protocol::Discovery {
    let text = fs::read_to_string(path).unwrap();
    validate_discovery(&serde_json::from_str(&text).unwrap()).unwrap()
}

/// A synchronous WebSocket client, as a test plays Rukoo.
pub struct Client {
    pub socket: WebSocket<MaybeTlsStream<TcpStream>>,
}

impl Client {
    pub fn connect(port: u16) -> Client {
        Client::try_connect(port, "/bridge", &[]).unwrap()
    }

    pub fn try_connect(port: u16, path: &str, headers: &[(&'static str, &str)]) -> Result<Client, tungstenite::Error> {
        let mut request = format!("ws://127.0.0.1:{port}{path}").into_client_request().unwrap();
        for (name, value) in headers {
            request.headers_mut().insert(*name, value.parse().unwrap());
        }
        let (socket, _) = tungstenite::connect(request)?;
        if let MaybeTlsStream::Plain(tcp) = socket.get_ref() {
            tcp.set_read_timeout(Some(READ_TIMEOUT)).unwrap();
        }
        Ok(Client { socket })
    }

    pub fn send(&mut self, message: Value) {
        self.send_text(message.to_string());
    }

    pub fn send_text(&mut self, text: String) {
        self.socket.send(Frame::text(text)).unwrap();
    }

    pub fn hello(&mut self, token: &str, instance: Option<&str>, after: u64) {
        self.send(json!({ "type": "hello", "protocol": voice_protocol::PROTOCOL, "token": token, "client": "rukoo", "clientVersion": "2.3.0", "instance": instance, "after": after }));
    }

    pub fn command(&mut self, id: &str, command: &str, args: Value) {
        self.send(json!({ "type": "command", "id": id, "command": command, "args": args }));
    }

    pub fn read(&mut self) -> Value {
        loop {
            match self.socket.read().expect("a message from Voice") {
                Frame::Text(text) => {
                    let value: Value = serde_json::from_str(&text).unwrap();
                    if let Err(invalid) = validate_incoming(Side::Voice, &value) {
                        panic!("Voice sent an invalid message ({invalid}): {value}");
                    }
                    return value;
                }
                Frame::Close(frame) => panic!("closed while waiting for a message: {frame:?}"),
                _ => continue,
            }
        }
    }

    pub fn read_reply(&mut self, id: &str) -> Value {
        let reply = self.read();
        assert_eq!(reply["type"], "reply", "{reply}");
        assert_eq!(reply["id"], id, "{reply}");
        reply
    }

    pub fn read_events_until(&mut self, seq: u64) -> Vec<u64> {
        let mut seqs = Vec::new();
        loop {
            let event = self.read();
            assert_eq!(event["type"], "event", "{event}");
            let got = event["seq"].as_u64().unwrap();
            seqs.push(got);
            if got >= seq {
                return seqs;
            }
        }
    }

    /// Reads until the server closes, and returns the close code, or `None` when the connection
    /// ended without a close frame.
    pub fn read_close(&mut self) -> Option<u16> {
        loop {
            match self.socket.read() {
                Ok(Frame::Close(frame)) => return frame.map(|f| u16::from(f.code)),
                Ok(_) => continue,
                Err(_) => return None,
            }
        }
    }

    pub fn read_refusal(&mut self) -> (String, Option<u16>) {
        let error = self.read();
        assert_eq!(error["type"], "error", "{error}");
        (error["code"].as_str().unwrap().to_owned(), self.read_close())
    }
}

pub fn passage(start: u64) -> Value {
    json!({ "id": format!("mic-{start:09}"), "track": "mic", "speaker": "mic", "start": start, "end": start + 500, "text": "hello", "revision": 1, "dictation": false, "language": "en" })
}
