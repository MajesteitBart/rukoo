//! The control port: newline-delimited JSON on 127.0.0.1, every request carrying the token.
//! Connection threads only parse and authenticate; the recorder thread runs every command, so
//! the timeline keeps a single writer.

mod wire;
pub use wire::bind;
use wire::{error, send, Connection, LineLimit};

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::record::Event;

/// Longest request line; anything longer closes the connection.
const MAX_REQUEST: usize = 64 * 1024;
/// Longest mark label, in characters.
const MAX_LABEL: usize = 1000;
/// Simultaneous connections; more are closed at once.
const MAX_CONNECTIONS: usize = 16;
/// Tap blocks of 10 ms queued for a slow reader before it's disconnected.
const TAP_QUEUE: usize = 512;
/// A connection must send its first request with the token this soon, so connections that
/// never authenticate can't hold the slots.
const AUTH_TIMEOUT: Duration = Duration::from_secs(5);
/// How often a tap looks whether its client is still there, also while the track sends nothing.
const PEER_CHECK: Duration = Duration::from_millis(250);
/// About the audio `TAP_QUEUE` holds.
const TAP_WRITE_TIMEOUT: Duration = Duration::from_secs(5);

/// A command the recorder thread runs.
pub enum Command {
    Status,
    Stop { reason: String },
    Pause,
    Resume,
    Mark { label: Option<String> },
    Dictation { state: String },
    Tap { track: String, pcm: SyncSender<Vec<u8>> },
}

/// The recorder's answer. `written` is signalled once the reply is on the socket, so the
/// recorder doesn't exit before a `stop` reply reaches its client.
pub struct Reply {
    pub value: Value,
    pub written: Option<Sender<()>>,
}

impl Reply {
    pub fn ok(value: Value) -> Self {
        Self { value, written: None }
    }

    pub fn error(code: &str) -> Self {
        Self::ok(error(code))
    }
}

pub(crate) fn spawn(listener: TcpListener, token: String, events: SyncSender<Event>) -> io::Result<()> {
    wire::listen(listener, "control", MAX_CONNECTIONS, move |stream| {
        let _ = serve(stream, &token, &events);
    })?;
    Ok(())
}

fn serve(stream: TcpStream, token: &str, events: &SyncSender<Event>) -> io::Result<()> {
    let limit = LineLimit { payload: MAX_REQUEST, with_newline: MAX_REQUEST };
    let mut connection = Connection::new(stream, AUTH_TIMEOUT, limit)?;
    while let Some(request) = connection.next(token)? {
        let (command, tap) = match parse(&request) {
            Ok(parsed) => parsed,
            Err(code) => {
                send(&mut connection.writer, &error(code))?;
                continue;
            }
        };
        let (reply_tx, reply_rx) = mpsc::channel();
        if events.send(Event::Command { command, reply: reply_tx, at: Instant::now() }).is_err() {
            return Ok(());
        }
        let Ok(reply) = reply_rx.recv() else { return Ok(()) };
        let sent = send(&mut connection.writer, &reply.value);
        if let Some(written) = reply.written {
            let _ = written.send(());
        }
        sent?;
        if let Some(pcm) = tap.filter(|_| reply.value["ok"] == true) {
            return stream_pcm(connection.writer, pcm);
        }
    }
    Ok(())
}

/// A command, and for `tap` the receiving end of its PCM.
type Parsed = (Command, Option<Receiver<Vec<u8>>>);

fn parse(request: &Value) -> Result<Parsed, &'static str> {
    let text = |key: &str| request[key].as_str().map(str::to_string);
    let command = match request["cmd"].as_str().ok_or("bad_request")? {
        "status" => Command::Status,
        "stop" => {
            let reason = text("reason").unwrap_or_else(|| "user".into());
            if reason != "user" && reason != "rukoo" {
                return Err("bad_request");
            }
            Command::Stop { reason }
        }
        "pause" => Command::Pause,
        "resume" => Command::Resume,
        "mark" => Command::Mark {
            label: match &request["label"] {
                Value::Null => None,
                Value::String(s) if s.chars().count() <= MAX_LABEL => Some(s.clone()),
                _ => return Err("bad_request"),
            },
        },
        "dictation" => {
            let state = text("state").ok_or("bad_request")?;
            if state != "start" && state != "end" {
                return Err("bad_request");
            }
            Command::Dictation { state }
        }
        "tap" => {
            let track = text("track").ok_or("bad_request")?;
            let (pcm, rx) = mpsc::sync_channel(TAP_QUEUE);
            return Ok((Command::Tap { track, pcm }, Some(rx)));
        }
        _ => return Err("unknown_command"),
    };
    Ok((command, None))
}

/// Writes tap PCM until the client goes away or the recorder drops the tap. A track without
/// audio, such as a silent loopback, sends nothing for a long time, so the client is checked on
/// a timer too: its slot must come free when it closes.
fn stream_pcm(mut writer: TcpStream, pcm: Receiver<Vec<u8>>) -> io::Result<()> {
    // A client that stays connected but stops reading is as far behind as one the recorder
    // disconnects for its full queue.
    writer.set_write_timeout(Some(TAP_WRITE_TIMEOUT))?;
    let mut next_check = Instant::now() + PEER_CHECK;
    loop {
        match pcm.recv_timeout(PEER_CHECK) {
            Ok(block) => writer.write_all(&block)?,
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
        }
        if Instant::now() >= next_check {
            if peer_closed(&writer)? {
                return Ok(());
            }
            next_check = Instant::now() + PEER_CHECK;
        }
    }
}

/// Whether the client closed its end. It sends nothing after `tap`; whatever it does send is
/// read and dropped, so an end of stream behind it is still found.
fn peer_closed(stream: &TcpStream) -> io::Result<bool> {
    stream.set_nonblocking(true)?;
    let (mut buf, mut reader) = ([0u8; 512], stream);
    let closed = loop {
        match reader.read(&mut buf) {
            Ok(0) => break true,
            Ok(_) => continue,
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => break false,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break true,
        }
    };
    stream.set_nonblocking(false)?;
    Ok(closed)
}

/// A client for the control port, used by the live-recorder check and by tests.
pub struct Client {
    reader: BufReader<TcpStream>,
    writer: TcpStream,
}

impl Client {
    pub fn connect(port: u16, timeout: Duration) -> io::Result<Self> {
        let stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), timeout)?;
        stream.set_read_timeout(Some(timeout.max(Duration::from_secs(2))))?;
        stream.set_nodelay(true)?;
        Ok(Self { reader: BufReader::new(stream.try_clone()?), writer: stream })
    }

    /// Sends one request and reads its reply line.
    pub fn request(&mut self, request: &Value) -> io::Result<Value> {
        send(&mut self.writer, request)?;
        let mut line = String::new();
        if self.reader.read_line(&mut line)? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        serde_json::from_str(&line).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
    }

    /// After a successful `tap`, the rest of the connection is raw PCM: s16le, 16 kHz, mono.
    pub fn into_pcm(self) -> BufReader<TcpStream> {
        self.reader
    }

    /// Sets how long a reply may take. On Windows the clone replies are read through has a read
    /// timeout of its own, so both handles get it.
    pub fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.reader.get_ref().set_read_timeout(timeout)?;
        self.writer.set_read_timeout(timeout)
    }
}
