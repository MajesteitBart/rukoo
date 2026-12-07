//! Framing shared by the recorder and screen control ports in RECORDING.md.
use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub fn bind() -> io::Result<TcpListener> {
    TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
}

pub fn error(code: &str) -> Value {
    json!({ "ok": false, "error": code })
}

pub(super) fn send(writer: &mut TcpStream, value: &Value) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(value)?;
    bytes.push(b'\n');
    writer.write_all(&bytes)
}

fn same_token(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub(super) fn listen(
    listener: TcpListener,
    name: &'static str,
    max_connections: usize,
    handle: impl Fn(TcpStream) + Send + Sync + 'static,
) -> io::Result<JoinHandle<()>> {
    let handle = Arc::new(handle);
    thread::Builder::new().name(name.into()).spawn(move || {
        let active = Arc::new(AtomicUsize::new(0));
        for stream in listener.incoming() {
            let Some(stream) = stream.ok().filter(|_| active.load(Ordering::Acquire) < max_connections) else {
                continue;
            };
            active.fetch_add(1, Ordering::AcqRel);
            let (pending, handle) = (Arc::clone(&active), Arc::clone(&handle));
            let spawned = thread::Builder::new().name(format!("{name}-connection")).spawn(move || {
                handle(stream);
                pending.fetch_sub(1, Ordering::AcqRel);
            });
            if spawned.is_err() {
                active.fetch_sub(1, Ordering::AcqRel);
            }
        }
    })
}

/// The audio port counts the newline in its limit; the screen port permits it after a full payload.
#[derive(Clone, Copy)]
pub(super) struct LineLimit {
    pub payload: usize,
    pub with_newline: usize,
}

pub(super) struct Connection {
    reader: BufReader<TcpStream>,
    pub writer: TcpStream,
    first: Option<Instant>,
    limit: LineLimit,
}

impl Connection {
    pub fn new(stream: TcpStream, first_request: Duration, limit: LineLimit) -> io::Result<Self> {
        stream.set_nodelay(true)?;
        let reader = BufReader::new(stream.try_clone()?);
        Ok(Self { reader, writer: stream, first: Some(Instant::now() + first_request), limit })
    }

    /// Check every request's token and keep it out of the command sent to the main loop.
    pub fn next(&mut self, token: &str) -> io::Result<Option<Value>> {
        while let Some(line) = read_line(&mut self.reader, self.first, self.limit)? {
            if line.trim().is_empty() {
                continue;
            }
            let Ok(Value::Object(mut object)) = serde_json::from_str(&line) else {
                send(&mut self.writer, &error("bad_request"))?;
                break;
            };
            let authentic = object.remove("token").is_some_and(|v| v.as_str().is_some_and(|t| same_token(t, token)));
            if !authentic {
                send(&mut self.writer, &error("bad_token"))?;
                break;
            }
            if self.first.take().is_some() {
                self.reader.get_ref().set_read_timeout(None)?;
            }
            return Ok(Some(Value::Object(object)));
        }
        Ok(None)
    }
}

/// A deadline covers the complete line, including time between partial reads.
pub(super) fn read_line(
    reader: &mut BufReader<TcpStream>,
    deadline: Option<Instant>,
    limit: LineLimit,
) -> io::Result<Option<String>> {
    let mut buf = Vec::new();
    loop {
        if let Some(deadline) = deadline {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            reader.get_ref().set_read_timeout(Some(left))?;
        }
        let bytes = match reader.fill_buf() {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if bytes.is_empty() {
            return Ok((!buf.is_empty()).then(|| String::from_utf8_lossy(&buf).into_owned()));
        }
        let newline = bytes.iter().position(|&b| b == b'\n');
        let data = newline.unwrap_or(bytes.len());
        let length = buf.len() + data;
        if length > limit.payload || (newline.is_some() && length + 1 > limit.with_newline) {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "request too long"));
        }
        buf.extend_from_slice(&bytes[..data]);
        reader.consume(data + usize::from(newline.is_some()));
        if newline.is_some() {
            return Ok(Some(String::from_utf8_lossy(&buf).into_owned()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Shutdown;

    fn line(input: &[u8], limit: LineLimit) -> io::Result<Option<String>> {
        let listener = bind()?;
        let mut client = TcpStream::connect(listener.local_addr()?)?;
        let (server, _) = listener.accept()?;
        client.write_all(input)?;
        client.shutdown(Shutdown::Write)?;
        read_line(&mut BufReader::new(server), Some(Instant::now() + Duration::from_secs(2)), limit)
    }

    #[test]
    fn each_port_keeps_its_documented_line_boundary() {
        let audio = LineLimit { payload: 4, with_newline: 4 };
        let screen = LineLimit { payload: 4, with_newline: 5 };
        assert_eq!(line(b"abc\n", audio).unwrap().as_deref(), Some("abc"));
        assert_eq!(line(b"abcd\n", audio).unwrap_err().kind(), io::ErrorKind::InvalidData);
        assert_eq!(line(b"abcd", audio).unwrap().as_deref(), Some("abcd"));
        assert_eq!(line(b"abcd\n", screen).unwrap().as_deref(), Some("abcd"));
        assert_eq!(line(b"abcde", screen).unwrap_err().kind(), io::ErrorKind::InvalidData);
    }
}
