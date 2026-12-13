//! Common wire framing for Rukoo Voice's isolated inference workers.

pub mod cpu;
pub mod stdout;

use serde_json::{Map, Value};
use std::io::{self, BufRead, Read, Write};

const MAX_LINE: u64 = 64 * 1024;

/// The most payload bytes a request may carry; at 16 kHz, one sample is two bytes.
#[derive(Clone, Copy)]
pub struct PayloadLimit {
    bytes: u64,
    message: &'static str,
}

pub const TRANSCRIPTION: PayloadLimit =
    PayloadLimit { bytes: 16_000 * 2 * 60 * 60, message: "Audio is longer than one hour." };
pub const SPEAKERS: PayloadLimit = PayloadLimit {
    bytes: 16_000 * 2 * 10,
    message: "Audio is longer than 10 seconds; push at most 10 seconds at a time.",
};

/// Each worker has its own error vocabulary and a bad-request code for invalid frames.
pub trait ErrorKind {
    const BAD_REQUEST: Self;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure<K> {
    pub kind: K,
    pub message: String,
}

impl<K: ErrorKind> Failure<K> {
    pub fn new(kind: K, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(K::BAD_REQUEST, message)
    }
}

/// One unit read from stdin.
#[derive(Debug)]
pub enum Frame {
    /// A request, with its payload when it named one.
    Request(Request),
    /// A line that isn't a usable request; its payload, when its length was known, was read and dropped.
    Invalid { id: Option<Value>, error: String },
    /// Stdin closed between requests.
    End,
    /// Stdin closed inside a payload.
    Truncated { expected: u64, received: u64 },
}

#[derive(Debug)]
pub struct Request {
    pub fields: Map<String, Value>,
    /// Present exactly when the request named `bytes`.
    pub payload: Option<Vec<u8>>,
}

impl Request {
    pub fn id(&self) -> Option<Value> {
        self.fields.get("id").cloned()
    }

    pub fn str_field(&self, name: &str) -> Option<&str> {
        self.fields.get(name).and_then(Value::as_str)
    }

    /// The field's value, treating JSON `null` the same as a missing field.
    pub fn field(&self, name: &str) -> Option<&Value> {
        self.fields.get(name).filter(|value| !value.is_null())
    }
}

/// Skip blank lines. Consume a rejected payload when its length is known so the next request
/// stays aligned even when the audio contains newlines.
pub fn read_frame(input: &mut impl BufRead, limit: PayloadLimit) -> io::Result<Frame> {
    let invalid = |id, error: &str| Ok(Frame::Invalid { id, error: error.to_owned() });
    let mut line = Vec::new();
    loop {
        line.clear();
        let size = input.by_ref().take(MAX_LINE + 1).read_until(b'\n', &mut line)?;
        if size == 0 {
            return Ok(Frame::End);
        }
        if size as u64 > MAX_LINE && line.last() != Some(&b'\n') {
            input.skip_until(b'\n')?;
            return invalid(None, "Request line is longer than 64 KiB.");
        }
        if !line.iter().all(u8::is_ascii_whitespace) {
            break;
        }
    }
    let fields = match serde_json::from_slice::<Value>(&line) {
        Ok(Value::Object(fields)) => fields,
        Ok(_) => return invalid(None, "Request is not a JSON object."),
        Err(_) => return invalid(None, "Request is not valid JSON."),
    };
    let Some(bytes) = fields.get("bytes") else { return Ok(Frame::Request(Request { fields, payload: None })) };
    let id = fields.get("id").cloned();
    let Some(expected) = bytes.as_u64() else { return invalid(id, "bytes must be a whole number of bytes.") };
    let mut body = input.take(expected);
    if expected > limit.bytes {
        let received = io::copy(&mut body, &mut io::sink())?;
        return if received < expected {
            Ok(Frame::Truncated { expected, received })
        } else {
            invalid(id, limit.message)
        };
    }
    let mut payload = Vec::with_capacity(expected as usize);
    let received = body.read_to_end(&mut payload)? as u64;
    Ok(if received < expected {
        Frame::Truncated { expected, received }
    } else {
        Frame::Request(Request { fields, payload: Some(payload) })
    })
}

/// One serialized reply per request. A truncated audio body cannot carry another request,
/// and quit ends the pipe without a reply. All other failures preserve the request ID.
pub fn serve<R: serde::Serialize>(
    input: &mut impl BufRead,
    output: &mut impl Write,
    limit: PayloadLimit,
    log: impl Fn(&str),
    mut reply: impl FnMut(Option<Value>, Result<&Request, String>) -> R,
) -> io::Result<()> {
    loop {
        let response = match read_frame(input, limit)? {
            Frame::End => return Ok(()),
            Frame::Truncated { expected, received } => {
                log(&format!("stdin closed after {received} of {expected} payload bytes"));
                return Ok(());
            }
            Frame::Invalid { id, error } => reply(id, Err(error)),
            Frame::Request(request) if request.str_field("op") == Some("quit") => return Ok(()),
            Frame::Request(request) => reply(request.id(), Ok(&request)),
        };
        output.write_all(&response_line(&response))?;
        output.flush()?;
    }
}

pub fn response_line(response: &impl serde::Serialize) -> Vec<u8> {
    let mut line = serde_json::to_vec(response).expect("a response always serializes");
    line.push(b'\n');
    line
}
