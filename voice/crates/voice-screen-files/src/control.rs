//! The screen process's control port: the recorder's line protocol (`voice/RECORDING.md`, "The control port") on
//! `127.0.0.1`, one JSON object per line with the token. Commands: `status`, `monitors`, `monitor { id }`, `pause`,
//! `resume`, `stop`, `mode`, and on macOS `exclude { pids }`. Connection threads only read, check and answer what is
//! wrong with a request; the process's main loop answers the rest, so the journal keeps a single writer.

#[path = "../../voice-recorder/src/control/wire.rs"]
mod wire;
pub use wire::{bind, error};
use wire::{send, Connection, LineLimit};

use std::io::{self, BufRead, BufReader};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::mpsc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::Value;

pub const MAX_CONNECTIONS: usize = 8;
/// A connection that sends no complete request within this time is closed.
pub const FIRST_REQUEST: Duration = Duration::from_secs(5);
/// The longest request line, in bytes.
pub const MAX_LINE: usize = 64 * 1024;
const SCREEN_LINE: LineLimit = LineLimit { payload: MAX_LINE, with_newline: MAX_LINE + 1 };
/// The commands the port knows (on macOS also `exclude`, which leaves processes' windows out of the capture).
#[cfg(not(target_os = "macos"))]
pub const COMMANDS: [&str; 7] = ["status", "monitors", "monitor", "pause", "resume", "stop", "mode"];
#[cfg(target_os = "macos")]
pub const COMMANDS: [&str; 8] = ["status", "monitors", "monitor", "pause", "resume", "stop", "mode", "exclude"];
/// The most pids `exclude` takes.
#[cfg(target_os = "macos")]
pub const MAX_EXCLUDED: usize = 64;

/// The pids of an `exclude` request: at most `MAX_EXCLUDED` pids from 1 up, sorted and without repeats.
#[cfg(target_os = "macos")]
pub fn excluded_pids(request: &Value) -> Option<Vec<u32>> {
    let list = request["pids"].as_array().filter(|list| list.len() <= MAX_EXCLUDED)?;
    let mut pids = list
        .iter()
        .map(|pid| pid.as_u64().and_then(|pid| u32::try_from(pid).ok()).filter(|&pid| pid > 0))
        .collect::<Option<Vec<u32>>>()?;
    pids.sort_unstable();
    pids.dedup();
    Some(pids)
}
/// The longest monitor id `monitor` takes, as `screen.select` in the bridge.
pub const MAX_MONITOR_ID: usize = 64;

/// 32 random bytes, base64url without padding.
pub fn new_token() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| io::Error::other(format!("no random bytes: {e}")))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

/// A request with a good token for the main loop, answered on `reply`; `body` is without the token, for logs.
#[derive(Debug)]
pub struct Request {
    pub body: Value,
    pub reply: mpsc::Sender<Value>,
}

/// Serves the port on its own thread and hands good requests to `to_main`. `bad_token` and a line that isn't a JSON
/// object close the connection; `bad_request` (no `cmd`, a bad argument) and `unknown_command` keep it open. A line
/// over `MAX_LINE` or no request within `FIRST_REQUEST` closes it unanswered; connections over `MAX_CONNECTIONS` too.
pub fn serve(listener: TcpListener, token: String, to_main: mpsc::SyncSender<Request>) -> io::Result<JoinHandle<()>> {
    wire::listen(listener, "screen-control", MAX_CONNECTIONS, move |stream| {
        let _ = connection(stream, &token, &to_main);
    })
}

fn connection(stream: TcpStream, token: &str, to_main: &mpsc::SyncSender<Request>) -> io::Result<()> {
    let mut connection = Connection::new(stream, FIRST_REQUEST, SCREEN_LINE)?;
    while let Some(request) = connection.next(token)? {
        if let Err(code) = check(&request) {
            send(&mut connection.writer, &error(code))?;
            continue;
        }
        let (reply, answer) = mpsc::channel();
        if to_main.send(Request { body: request, reply }).is_err() {
            return Ok(());
        }
        let Ok(answer) = answer.recv() else { return Ok(()) };
        send(&mut connection.writer, &answer)?;
    }
    Ok(())
}

/// What the port refuses before the main loop sees a request.
fn check(request: &Value) -> Result<(), &'static str> {
    let cmd = request["cmd"].as_str().ok_or("bad_request")?;
    if !COMMANDS.contains(&cmd) {
        return Err("unknown_command");
    }
    let bad_monitor = |id: &str| id.is_empty() || id.chars().count() > MAX_MONITOR_ID;
    if cmd == "monitor" && request["id"].as_str().is_none_or(bad_monitor) {
        return Err("bad_request");
    }
    #[cfg(target_os = "macos")]
    if cmd == "exclude" && excluded_pids(request).is_none() {
        return Err("bad_request");
    }
    if cmd == "mode" && !matches!(request["mode"].as_str(), Some("off" | "frames" | "video")) {
        return Err("bad_request");
    }
    if cmd == "mode" && !request["monitor"].is_null() && request["monitor"].as_str().is_none_or(bad_monitor) {
        return Err("bad_request");
    }
    Ok(())
}

/// `body`, a JSON object, with the token added.
fn with_token(body: Value, token: &str) -> io::Result<Value> {
    let Value::Object(mut object) = body else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "a request is a JSON object"));
    };
    object.insert("token".into(), Value::String(token.to_string()));
    Ok(Value::Object(object))
}

fn parse_answer(line: &str) -> io::Result<Value> {
    serde_json::from_str(line).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

/// Sends one request and reads its answer. `timeout` bounds the connection and each of the write and the read.
pub fn request(port: u16, token: &str, body: Value, timeout: Duration) -> io::Result<Value> {
    let body = with_token(body, token)?;
    let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), timeout)?;
    stream.set_nodelay(true)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    send(&mut stream, &body)?;
    let mut line = String::new();
    if BufReader::new(stream).read_line(&mut line)? == 0 {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    parse_answer(&line)
}

/// [`request`], with the connection, the write and the whole answer (up to `MAX_LINE`) done by `deadline`: a slow or
/// silent process makes it fail with `TimedOut` then, never later.
pub fn request_until(port: u16, token: &str, body: Value, deadline: Instant) -> io::Result<Value> {
    let left = || match deadline.saturating_duration_since(Instant::now()) {
        left if left.is_zero() => Err(io::Error::from(io::ErrorKind::TimedOut)),
        left => Ok(left),
    };
    let body = with_token(body, token)?;
    let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), left()?)?;
    stream.set_nodelay(true)?;
    stream.set_write_timeout(Some(left()?))?;
    send(&mut stream, &body)?;
    let line = wire::read_line(&mut BufReader::new(stream), Some(deadline), SCREEN_LINE)?
        .ok_or(io::ErrorKind::UnexpectedEof)?;
    parse_answer(&line)
}
