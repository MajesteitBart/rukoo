//! A small S3-compatible server with fault injection, for Rukoo Voice's sync tests and the live paired run. std only.
//! It serves one bucket path-style and virtual-host, checks the access key and a presigned URL's expiry (403
//! `AccessDenied` "Request has expired") but no signature, and answers S3's XML for the calls in [`Op`]. ETags are
//! `"<length hex>-<FNV-1a 64 hex>"`. A thread per connection with keep-alive; a body is read in full before anything
//! is stored, so a client killed mid-upload leaves no object and no part behind.

mod http;

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const XML: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n";
const NS: &str = "xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\"";
const OCTET: &str = "application/octet-stream";
const ENTITIES: [(&str, char); 5] = [("amp", '&'), ("lt", '<'), ("gt", '>'), ("quot", '"'), ("apos", '\'')];
/// `<status> <reason>` for each status the fake answers, `|` between them.
const REASONS: &str = "200 OK|204 No Content|206 Partial Content|400 Bad Request|403 Forbidden|404 Not Found|\
    405 Method Not Allowed|416 Range Not Satisfiable|500 Internal Server Error";
/// `<code>: <message>` for the S3 error codes the fake answers, `|` between them; the others share a fallback.
const MESSAGES: &str = "AccessDenied: Access Denied|\
    InvalidAccessKeyId: The AWS Access Key Id you provided does not exist in our records.|\
    NoSuchBucket: The specified bucket does not exist|NoSuchKey: The specified key does not exist.|\
    NoSuchUpload: The specified multipart upload does not exist.|\
    InvalidPart: One or more of the specified parts could not be found.|\
    InvalidPartOrder: The list of parts was not in ascending order.|\
    InvalidRange: The requested range is not satisfiable|MalformedXML: The XML you provided was not well-formed.|\
    InternalError: We encountered an internal error. Please try again.";
/// How long stopping waits for answers on their way and their log lines. macOS only: elsewhere it closes at once.
#[cfg(target_os = "macos")]
const STOP_WAIT: Duration = Duration::from_secs(5);

/// A TcpListener on 127.0.0.1, a thread per connection, the store, the log and the faults.
pub struct FakeS3 {
    addr: SocketAddr,
    shared: Arc<Shared>,
    accept: Option<JoinHandle<()>>,
}

/// Faults to inject. Each applies to the requests that arrive after it was set.
#[derive(Debug, Default)]
pub struct Faults {
    /// Hold every answer this long.
    pub stall: Option<Duration>,
    /// Refuse unequal non-last parts, as R2 does (InvalidPart).
    pub r2_parts: bool,
    /// NoSuchUpload for every open upload: the next request forgets them all and clears the flag.
    pub forget_uploads: bool,
}

/// The S3 calls. `log.jsonl` names them in snake case: `put`, `upload_part`, …
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Put,
    Get,
    Head,
    Delete,
    DeleteMany,
    List,
    Create,
    UploadPart,
    ListParts,
    Complete,
    Abort,
}

/// One answered request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Logged {
    pub op: Op,
    /// The object key, or for a listing its prefix; empty for `DeleteMany`.
    pub key: String,
    pub part: Option<u16>,
    /// Body bytes received for uploads (`Put`, `UploadPart`), sent for successful `Get`s; 0 otherwise.
    pub bytes: u64,
    pub status: u16,
    /// Wall ms since the epoch when the answer went out.
    pub at: u64,
}

impl FakeS3 {
    /// On a free port. `dir`: keep objects on disk, for another process after a restart, as `src/main.rs` describes.
    pub fn start(bucket: &str, access_key: &str, dir: Option<PathBuf>) -> io::Result<FakeS3> {
        FakeS3::start_on(0, bucket, access_key, dir)
    }

    /// On `port` of 127.0.0.1 (0 for a free one), so a restarted fake keeps its endpoint.
    pub fn start_on(port: u16, bucket: &str, access_key: &str, dir: Option<PathBuf>) -> io::Result<FakeS3> {
        let store = Mutex::new(dir.as_deref().map_or_else(|| Ok(Store::default()), Store::load)?);
        let open_log = |dir: &PathBuf| OpenOptions::new().create(true).append(true).open(dir.join("log.jsonl"));
        let log_file = Mutex::new(dir.as_ref().map(open_log).transpose()?);
        let listener = TcpListener::bind(("127.0.0.1", port))?;
        let addr = listener.local_addr()?;
        let (bucket, access_key) = (bucket.to_string(), access_key.to_string());
        let shared = Arc::new(Shared { bucket, access_key, dir, store, log_file, ..Shared::default() });
        let inner = Arc::clone(&shared);
        let accept = thread::Builder::new().name("fake-s3-accept".into());
        let accept = accept.spawn(move || accept_loop(inner, listener))?;
        Ok(FakeS3 { addr, shared, accept: Some(accept) })
    }

    /// `http://127.0.0.1:<port>`.
    pub fn endpoint(&self) -> String {
        format!("http://{}", self.addr)
    }

    pub fn faults(&self) -> MutexGuard<'_, Faults> {
        lock(&self.shared.faults)
    }

    /// What the fake answered, oldest first. A client has its answer a moment before the fake logs it, so this waits
    /// up to 2 s for answers being written: a test that reads the log right after a call sees that call.
    pub fn log(&self) -> Vec<Logged> {
        let answering = lock(&self.shared.answering);
        drop(self.shared.answered.wait_timeout_while(answering, Duration::from_secs(2), |n| *n > 0));
        lock(&self.shared.log).clone()
    }

    /// Keys and raw stored bytes, sorted by key.
    pub fn objects(&self) -> Vec<(String, Vec<u8>)> {
        lock(&self.shared.store).objects.clone().into_iter().collect()
    }

    /// Stops listening and closes every open connection.
    pub fn stop(self) {
        drop(self);
    }
}

impl Drop for FakeS3 {
    fn drop(&mut self) {
        self.shared.stopping.store(true, Ordering::SeqCst);
        // Wake the accept loop.
        let _ = TcpStream::connect_timeout(&self.addr, Duration::from_secs(1));
        let _ = self.accept.take().map(JoinHandle::join);
        let close = |how| lock(&self.shared.connections).values().for_each(|stream| _ = stream.shutdown(how));
        #[cfg(not(target_os = "macos"))]
        close(Shutdown::Both);
        // macOS: a connection between requests sees EOF and leaves, while one writing its answer finishes and logs it
        // (a request is logged after its answer), so a client that got an answer finds its line once `stop` returns.
        #[cfg(target_os = "macos")]
        {
            close(Shutdown::Read);
            // A thread drops its entry once it has logged its last answer.
            let deadline = std::time::Instant::now() + STOP_WAIT;
            while !lock(&self.shared.connections).is_empty() {
                if std::time::Instant::now() >= deadline {
                    // A client that doesn't read its answer keeps the thread in a write: let go.
                    close(Shutdown::Both);
                    return;
                }
                thread::sleep(Duration::from_millis(1));
            }
        }
    }
}

#[derive(Default)]
struct Shared {
    bucket: String,
    access_key: String,
    dir: Option<PathBuf>,
    store: Mutex<Store>,
    faults: Mutex<Faults>,
    log: Mutex<Vec<Logged>>,
    log_file: Mutex<Option<File>>,
    stopping: AtomicBool,
    /// A clone of each open connection, so stopping can close it.
    connections: Mutex<BTreeMap<u64, TcpStream>>,
    /// Connection ids, upload ids and temporary file names.
    counter: AtomicU64,
    /// Answers being written whose request isn't in the log yet, and the signal when one is.
    answering: Mutex<usize>,
    answered: Condvar,
}

impl Shared {
    fn next(&self) -> u64 {
        self.counter.fetch_add(1, Ordering::Relaxed)
    }

    fn record(&self, entry: Logged) {
        if let Some(file) = lock(&self.log_file).as_mut() {
            let Logged { op, key, part, bytes, status, at } = &entry;
            let (op, key) = (snake_case(*op), json_string(key));
            let part = part.map_or_else(|| "null".to_string(), |p| p.to_string());
            // One write per line: the live run stops the fake by its process id, and a line in pieces could be cut.
            let line =
                format!(r#"{{"op":"{op}","key":{key},"part":{part},"bytes":{bytes},"status":{status},"at":{at}}}"#);
            let _ = file.write_all((line + "\n").as_bytes());
        }
        lock(&self.log).push(entry);
    }
}

/// `UploadPart` as `upload_part`.
fn snake_case(op: Op) -> String {
    let word = |(i, c): (usize, char)| if i > 0 && c.is_ascii_uppercase() { format!("_{c}") } else { c.to_string() };
    format!("{op:?}").char_indices().map(word).collect::<String>().to_ascii_lowercase()
}

/// One answer being written, from just before its first byte until its request is in the log or it failed to go out.
struct Answering<'a>(&'a Shared);

impl Drop for Answering<'_> {
    fn drop(&mut self) {
        let mut answering = lock(&self.0.answering);
        *answering = answering.saturating_sub(1);
        self.0.answered.notify_all();
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn accept_loop(shared: Arc<Shared>, listener: TcpListener) {
    for stream in listener.incoming().take_while(|_| !shared.stopping.load(Ordering::SeqCst)).flatten() {
        let id = shared.next();
        if let Ok(clone) = stream.try_clone() {
            lock(&shared.connections).insert(id, clone);
        }
        let shared = Arc::clone(&shared);
        let connection = move || {
            serve(&shared, stream);
            lock(&shared.connections).remove(&id);
        };
        if thread::Builder::new().name("fake-s3-conn".into()).spawn(connection).is_err() {
            break;
        }
    }
}

struct Head {
    method: String,
    /// The path, still percent-encoded.
    path: String,
    query: Vec<(String, String)>,
    headers: Vec<(String, String)>,
}

impl Head {
    /// None at the end of the connection or on a broken request.
    fn read(reader: &mut impl BufRead) -> Option<Head> {
        let http::RequestHead { method, target, headers } = http::read_head(reader).ok().flatten()?;
        let (path, query) = target.split_once('?').unwrap_or((&target, ""));
        let pairs = query.split('&').filter(|p| !p.is_empty()).map(|p| p.split_once('=').unwrap_or((p, "")));
        let query = pairs.map(|(k, v)| (percent_decode(k), percent_decode(v))).collect();
        Some(Head { method, path: path.to_string(), query, headers })
    }

    fn header(&self, name: &str) -> Option<&str> {
        http::header(&self.headers, name)
    }

    fn query(&self, name: &str) -> Option<&str> {
        self.query.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

struct Answer {
    status: u16,
    headers: Vec<(&'static str, String)>,
    body: Vec<u8>,
}

/// An answer either way; the error side lets `?` answer early.
type Reply = Result<Answer, Answer>;

impl Answer {
    fn new(status: u16, body: impl Into<Vec<u8>>) -> Answer {
        Answer { status, headers: Vec::new(), body: body.into() }
    }

    fn header(mut self, name: &'static str, value: impl Into<String>) -> Answer {
        self.headers.push((name, value.into()));
        self
    }

    fn xml(status: u16, body: String) -> Answer {
        Answer::new(status, body).header("Content-Type", "application/xml")
    }

    fn error(status: u16, code: &str, resource: &str) -> Answer {
        let message = lookup(MESSAGES, code, ": ").unwrap_or("The fake S3 refused the request.");
        Answer::xml(status, error_xml(code, message, resource))
    }
}

fn error_xml(code: &str, message: &str, resource: &str) -> String {
    let [code, message, resource] = [code, message, resource].map(xml_escape);
    format!("{XML}<Error><Code>{code}</Code><Message>{message}</Message><Resource>{resource}</Resource><RequestId>fake</RequestId></Error>")
}

/// The text after `<key><separator>` in a `|`-separated `table`.
fn lookup(table: &'static str, key: &str, separator: &str) -> Option<&'static str> {
    table.split('|').find_map(|entry| entry.strip_prefix(key)?.strip_prefix(separator))
}

/// One connection: requests until the client closes or asks to close.
fn serve(shared: &Shared, stream: TcpStream) {
    let _ = stream.set_nodelay(true);
    let Ok(read_half) = stream.try_clone() else { return };
    let (mut reader, mut writer, mut close) = (BufReader::new(read_half), stream, false);
    while !close && !shared.stopping.load(Ordering::SeqCst) {
        let Some(head) = Head::read(&mut reader) else { break };
        close = head.header("connection").is_some_and(|v| v.eq_ignore_ascii_case("close"));
        let expect = head.header("expect").is_some_and(|v| v.eq_ignore_ascii_case("100-continue"));
        if expect && writer.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").is_err() {
            break;
        }
        let Ok(body) = http::read_body(&mut reader, &head.headers, None) else { break };
        let (answer, logged) = handle(shared, &head, &body);
        let stall = lock(&shared.faults).stall;
        if let Some(stall) = stall {
            thread::sleep(stall);
        }
        *lock(&shared.answering) += 1;
        let answering = Answering(shared);
        if write_answer(&mut writer, &head, &answer, close).is_err() {
            break;
        }
        if let Some(logged) = logged {
            shared.record(Logged { at: now().as_millis() as u64, ..logged });
        }
        drop(answering);
    }
    let _ = writer.shutdown(Shutdown::Both);
}

fn write_answer(writer: &mut impl Write, head: &Head, answer: &Answer, close: bool) -> io::Result<()> {
    let reason = lookup(REASONS, &answer.status.to_string(), " ").unwrap_or("Status");
    let mut out = format!("HTTP/1.1 {} {reason}\r\n", answer.status);
    if answer.status != 204 {
        out += &format!("Content-Length: {}\r\n", answer.body.len());
    }
    out += "x-amz-request-id: fake\r\nServer: rukoo-voice-fake-s3\r\n";
    out.extend(answer.headers.iter().map(|(name, value)| format!("{name}: {value}\r\n")));
    out += if close { "Connection: close\r\n\r\n" } else { "\r\n" };
    writer.write_all(out.as_bytes())?;
    writer.write_all(if head.method == "HEAD" { &[] } else { &answer.body })?;
    writer.flush()
}

fn op_of(head: &Head) -> Option<Op> {
    let has = |name| head.query(name).is_some();
    Some(match head.method.as_str() {
        "PUT" if has("partNumber") && has("uploadId") => Op::UploadPart,
        "PUT" => Op::Put,
        "GET" if has("uploadId") => Op::ListParts,
        "GET" if has("list-type") || has("prefix") || has("delimiter") => Op::List,
        "GET" => Op::Get,
        "HEAD" => Op::Head,
        "DELETE" if has("uploadId") => Op::Abort,
        "DELETE" => Op::Delete,
        "POST" if has("uploads") => Op::Create,
        "POST" if has("uploadId") => Op::Complete,
        "POST" if has("delete") => Op::DeleteMany,
        _ => return None,
    })
}

/// Answers one request, with what the log keeps of it; a method S3 doesn't have isn't logged.
fn handle(shared: &Shared, head: &Head, body: &[u8]) -> (Answer, Option<Logged>) {
    let Some(op) = op_of(head) else { return (Answer::error(405, "MethodNotAllowed", &head.path), None) };
    let route = route(shared, head);
    // An empty key at the bucket's root is a listing, whatever else the query says.
    let op = if op == Op::Get && route.as_deref() == Some("") { Op::List } else { op };
    let part = head.query("partNumber").and_then(|n| n.parse::<u16>().ok());
    let answer = match &route {
        Some(key) => respond(shared, op, head, key, part, body).unwrap_or_else(|refused| refused),
        None => Answer::error(404, "NoSuchBucket", &head.path),
    };
    let key = match (op, route) {
        (Op::List, Some(_)) => head.query("prefix").unwrap_or("").to_string(),
        (Op::DeleteMany, _) | (_, None) => String::new(),
        (_, Some(key)) => key,
    };
    let bytes = match op {
        Op::Put | Op::UploadPart => body.len(),
        Op::Get if answer.status < 300 => answer.body.len(),
        _ => 0,
    };
    let logged = Logged { op, key, part, bytes: bytes as u64, status: answer.status, at: 0 };
    (answer, Some(logged))
}

/// The object key of a request for our bucket, path-style or virtual-host; None for another bucket.
fn route(shared: &Shared, head: &Head) -> Option<String> {
    let host = head.header("host").unwrap_or("");
    let numeric_port = |(_, port): &(&str, &str)| port.bytes().all(|c| c.is_ascii_digit());
    let host = host.rsplit_once(':').filter(numeric_port).map_or(host, |(name, _)| name);
    let path = percent_decode(&head.path);
    if host.strip_prefix(&format!("{}.", shared.bucket)).is_some_and(|rest| !rest.is_empty()) {
        return Some(path.strip_prefix('/').unwrap_or(&path).to_string());
    }
    let rest = path.strip_prefix('/')?.strip_prefix(shared.bucket.as_str())?;
    rest.is_empty().then(String::new).or_else(|| rest.strip_prefix('/').map(str::to_string))
}

/// The access key and the presigned URL's expiry; None when the request may go on.
fn check_auth(shared: &Shared, head: &Head, resource: &str) -> Option<Answer> {
    let from_header = || head.header("authorization")?.split_once("Credential=")?.1.split([',', ' ']).next();
    let Some(credential) = head.query("X-Amz-Credential").or_else(from_header) else {
        return Some(Answer::error(403, "AccessDenied", resource));
    };
    if credential.split('/').next() != Some(shared.access_key.as_str()) {
        return Some(Answer::error(403, "InvalidAccessKeyId", resource));
    }
    let (Some(date), Some(expires)) = (head.query("X-Amz-Date"), head.query("X-Amz-Expires")) else { return None };
    let (Some(signed), Ok(expires)) = (parse_amz_date(date), expires.parse::<u64>()) else {
        return Some(Answer::error(400, "AuthorizationQueryParametersError", resource));
    };
    let expired = || Answer::xml(403, error_xml("AccessDenied", "Request has expired", resource));
    (now().as_secs() > signed + expires).then(expired)
}

fn respond(shared: &Shared, op: Op, head: &Head, key: &str, part: Option<u16>, body: &[u8]) -> Reply {
    let resource = format!("/{}/{key}", shared.bucket);
    check_auth(shared, head, &resource).map_or(Ok(()), Err)?;
    if std::mem::take(&mut lock(&shared.faults).forget_uploads) {
        lock(&shared.store).forget_uploads(shared.dir.as_deref());
    }
    let id = head.query("uploadId").unwrap_or("");
    match op {
        Op::Put | Op::Create if key.is_empty() => Err(Answer::error(400, "InvalidArgument", "/")),
        Op::Put => lock(&shared.store)
            .insert(shared, key, body.to_vec())
            .map(|()| Answer::new(200, []).header("ETag", etag(body))),
        Op::Get => get(&lock(&shared.store), head, key, &resource),
        Op::Head => {
            let store = lock(&shared.store);
            let object = store.objects.get(key).ok_or_else(|| Answer::new(404, []))?;
            Ok(Answer::new(200, object.clone()).header("ETag", etag(object)).header("Content-Type", OCTET))
        }
        Op::Delete => {
            lock(&shared.store).remove(shared, key);
            Ok(Answer::new(204, []))
        }
        Op::DeleteMany => delete_many(shared, body),
        Op::List => list(shared, head),
        Op::Create => {
            let id = format!("{:016x}{:08x}", now().as_nanos() as u64, shared.next());
            lock(&shared.store).create(shared, &id, key)?;
            let [bucket, key] = [shared.bucket.as_str(), key].map(xml_escape);
            Ok(Answer::xml(200, format!("{XML}<InitiateMultipartUploadResult {NS}><Bucket>{bucket}</Bucket><Key>{key}</Key><UploadId>{id}</UploadId></InitiateMultipartUploadResult>")))
        }
        Op::UploadPart => {
            let invalid = || Answer::error(400, "InvalidArgument", &resource);
            let number = part.filter(|n| (1..=10_000).contains(n)).ok_or_else(invalid)?;
            let mut store = lock(&shared.store);
            let upload = store.upload(id, key, &resource)?;
            if let Some(dir) = &shared.dir {
                let path = dir.join("uploads").join(id).join(number.to_string());
                write_file(shared, dir, &path, body).map_err(|_| Answer::error(500, "InternalError", id))?;
            }
            upload.parts.insert(number, body.to_vec());
            Ok(Answer::new(200, []).header("ETag", etag(body)))
        }
        Op::ListParts => list_parts(shared, head, key, id, &resource),
        Op::Complete => complete(shared, key, id, body, &resource),
        Op::Abort => {
            let mut store = lock(&shared.store);
            store.upload(id, key, &resource)?;
            store.drop_upload(shared.dir.as_deref(), id);
            Ok(Answer::new(204, []))
        }
    }
}

fn get(store: &Store, head: &Head, key: &str, resource: &str) -> Reply {
    let object = store.objects.get(key).ok_or_else(|| Answer::error(404, "NoSuchKey", resource))?;
    let len = object.len() as u64;
    let refused = || Answer::error(416, "InvalidRange", resource).header("Content-Range", format!("bytes */{len}"));
    let answer = match head.header("range").map(|range| parse_range(range, len).ok_or_else(refused)).transpose()? {
        None => Answer::new(200, object.clone()),
        Some((from, to)) => Answer::new(206, &object[from as usize..=to as usize])
            .header("Content-Range", format!("bytes {from}-{to}/{len}")),
    };
    Ok(answer.header("ETag", etag(object)).header("Accept-Ranges", "bytes").header("Content-Type", OCTET))
}

/// `bytes=a-b`, `bytes=a-` or `bytes=-n` against `len`: the inclusive range, or None when it can't be satisfied.
fn parse_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let (a, b) = value.trim().strip_prefix("bytes=").filter(|spec| !spec.contains(','))?.split_once('-')?;
    let (from, to) = match (a.trim(), b.trim()) {
        ("", n) => n.parse::<u64>().ok().filter(|&n| n > 0 && len > 0).map(|n| (len.saturating_sub(n), len - 1))?,
        (a, "") => (a.parse().ok()?, len.checked_sub(1)?),
        (a, b) => (a.parse().ok()?, b.parse::<u64>().ok()?.min(len.checked_sub(1)?)),
    };
    (from < len && from <= to).then_some((from, to))
}

fn delete_many(shared: &Shared, body: &[u8]) -> Reply {
    let text = String::from_utf8_lossy(body);
    let quiet = elements(&text, "Quiet").first().is_some_and(|v| v.trim() == "true");
    let key = |object| elements(object, "Key").first().map(|k| xml_unescape(k));
    let keys: Vec<String> = elements(&text, "Object").into_iter().filter_map(key).collect();
    if keys.is_empty() || keys.len() > 1000 {
        return Err(Answer::error(400, "MalformedXML", "/"));
    }
    let mut out = format!("{XML}<DeleteResult {NS}>");
    let mut store = lock(&shared.store);
    for key in keys {
        store.remove(shared, &key);
        out += &if quiet { String::new() } else { format!("<Deleted><Key>{}</Key></Deleted>", xml_escape(&key)) };
    }
    Ok(Answer::xml(200, out + "</DeleteResult>"))
}

fn list(shared: &Shared, head: &Head) -> Reply {
    let (prefix, token) = (head.query("prefix").unwrap_or(""), head.query("continuation-token"));
    let delimiter = head.query("delimiter").filter(|d| !d.is_empty());
    let max_keys = head.query("max-keys").and_then(|n| n.parse::<usize>().ok()).unwrap_or(1000).min(1000);
    let after = match token {
        Some(token) => Some(unhex(token).ok_or_else(|| Answer::error(400, "InvalidArgument", "/"))?),
        None => head.query("start-after").map(str::to_string),
    };
    let (after, url) = (after.as_deref(), head.query("encoding-type") == Some("url"));
    let encode = if url { percent_encode } else { xml_escape };
    // Keys with their size and ETag, and common prefixes (None).
    let mut entries: Vec<(String, Option<(usize, String)>)> = Vec::new();
    let store = lock(&shared.store);
    // Keys that start with the prefix sit together right from the prefix on.
    for (key, bytes) in store.objects.range(prefix.max(after.unwrap_or("")).to_owned()..) {
        if after.is_some_and(|after| key.as_str() <= after) {
            continue;
        }
        if !key.starts_with(prefix) {
            break;
        }
        let common = delimiter.and_then(|d| key[prefix.len()..].find(d).map(|at| &key[..prefix.len() + at + d.len()]));
        let entry = common.map_or_else(|| (key.clone(), Some((bytes.len(), etag(bytes)))), |c| (c.to_owned(), None));
        // A common prefix counts once, and not again on a later page.
        let seen = after.is_some_and(|after| entry.0.as_str() <= after) || entries.last() == Some(&entry);
        if entry.1.is_none() && seen {
            continue;
        }
        entries.push(entry);
        if entries.len() > max_keys {
            break;
        }
    }
    drop(store);
    let truncated = entries.len() > max_keys;
    entries.truncate(max_keys);
    let (bucket, encoded, count) = (xml_escape(&shared.bucket), encode(prefix), entries.len());
    let mut out = format!("{XML}<ListBucketResult {NS}><Name>{bucket}</Name><Prefix>{encoded}</Prefix>");
    out += &delimiter.map(|d| format!("<Delimiter>{}</Delimiter>", encode(d))).unwrap_or_default();
    out += &format!("<KeyCount>{count}</KeyCount><MaxKeys>{max_keys}</MaxKeys><IsTruncated>{truncated}</IsTruncated>");
    out += if url { "<EncodingType>url</EncodingType>" } else { "" };
    out += &token.map(|t| format!("<ContinuationToken>{}</ContinuationToken>", xml_escape(t))).unwrap_or_default();
    let last = entries.last().map_or("", |(name, _)| name.as_str());
    let next: String = last.bytes().map(|b| format!("{b:02x}")).collect();
    out += &if truncated { format!("<NextContinuationToken>{next}</NextContinuationToken>") } else { String::new() };
    let modified = iso8601(now().as_secs());
    for (key, (size, etag)) in entries.iter().filter_map(|(key, object)| Some((key, object.as_ref()?))) {
        let (key, etag) = (encode(key), xml_escape(etag));
        out += &format!("<Contents><Key>{key}</Key><LastModified>{modified}</LastModified><ETag>{etag}</ETag><Size>{size}</Size><StorageClass>STANDARD</StorageClass></Contents>");
    }
    for (prefix, _) in entries.iter().filter(|(_, object)| object.is_none()) {
        out += &format!("<CommonPrefixes><Prefix>{}</Prefix></CommonPrefixes>", encode(prefix));
    }
    Ok(Answer::xml(200, out + "</ListBucketResult>"))
}

fn list_parts(shared: &Shared, head: &Head, key: &str, id: &str, resource: &str) -> Reply {
    let max_parts = head.query("max-parts").and_then(|n| n.parse::<usize>().ok()).unwrap_or(1000).clamp(1, 1000);
    let marker = head.query("part-number-marker").and_then(|n| n.parse::<u16>().ok()).unwrap_or(0);
    let mut store = lock(&shared.store);
    let parts = store.upload(id, key, resource)?.parts.range(marker.saturating_add(1)..).take(max_parts + 1);
    let mut parts: Vec<_> = parts.map(|(number, bytes)| (*number, bytes.len(), etag(bytes))).collect();
    drop(store);
    let truncated = parts.len() > max_parts;
    parts.truncate(max_parts);
    let [bucket, key, id] = [shared.bucket.as_str(), key, id].map(xml_escape);
    let mut out = format!("{XML}<ListPartsResult {NS}><Bucket>{bucket}</Bucket><Key>{key}</Key><UploadId>{id}</UploadId><PartNumberMarker>{marker}</PartNumberMarker>");
    if let Some((last, _, _)) = parts.last() {
        out += &format!("<NextPartNumberMarker>{last}</NextPartNumberMarker>");
    }
    out += &format!("<MaxParts>{max_parts}</MaxParts><IsTruncated>{truncated}</IsTruncated>");
    let modified = iso8601(now().as_secs());
    for (number, size, etag) in &parts {
        let etag = xml_escape(etag);
        out += &format!("<Part><PartNumber>{number}</PartNumber><LastModified>{modified}</LastModified><ETag>{etag}</ETag><Size>{size}</Size></Part>");
    }
    Ok(Answer::xml(200, out + "</ListPartsResult>"))
}

fn complete(shared: &Shared, key: &str, id: &str, body: &[u8], resource: &str) -> Reply {
    let text = String::from_utf8_lossy(body);
    let malformed = || Answer::error(400, "MalformedXML", resource);
    let invalid = || Answer::error(400, "InvalidPart", resource);
    let listed = elements(&text, "Part").into_iter().map(|part| {
        let number = elements(part, "PartNumber").first().and_then(|n| n.trim().parse::<u16>().ok());
        number.zip(elements(part, "ETag").first().map(|e| xml_unescape(e))).ok_or_else(malformed)
    });
    let listed = listed.collect::<Result<Vec<_>, _>>()?;
    let r2_parts = lock(&shared.faults).r2_parts;
    let mut store = lock(&shared.store);
    let upload = store.upload(id, key, resource)?;
    if listed.is_empty() {
        return Err(malformed());
    }
    if listed.windows(2).any(|w| w[0].0 >= w[1].0) {
        return Err(Answer::error(400, "InvalidPartOrder", resource));
    }
    let found = |(number, tag): &(u16, String)| {
        let bytes = upload.parts.get(number)?;
        (tag.trim_matches('"') == etag(bytes).trim_matches('"')).then_some(bytes.as_slice())
    };
    let parts = listed.iter().map(|part| found(part).ok_or_else(invalid)).collect::<Result<Vec<_>, _>>()?;
    // R2: every part but the last the same size, and the last no larger.
    let (last, rest) = parts.split_last().expect("at least one part");
    if r2_parts && (rest.iter().any(|part| part.len() != parts[0].len()) || last.len() > parts[0].len()) {
        return Err(invalid());
    }
    let object = parts.concat();
    let tag = etag(&object);
    store.insert(shared, key, object)?;
    store.drop_upload(shared.dir.as_deref(), id);
    let [location, bucket, key, etag] = [resource, shared.bucket.as_str(), key, tag.as_str()].map(xml_escape);
    let xml = format!("{XML}<CompleteMultipartUploadResult {NS}><Location>{location}</Location><Bucket>{bucket}</Bucket><Key>{key}</Key><ETag>{etag}</ETag></CompleteMultipartUploadResult>");
    Ok(Answer::xml(200, xml).header("ETag", tag))
}

#[derive(Default)]
struct Store {
    objects: BTreeMap<String, Vec<u8>>,
    uploads: BTreeMap<String, Upload>,
}

struct Upload {
    key: String,
    parts: BTreeMap<u16, Vec<u8>>,
}

impl Store {
    fn upload(&mut self, id: &str, key: &str, resource: &str) -> Result<&mut Upload, Answer> {
        self.uploads.get_mut(id).filter(|u| u.key == key).ok_or_else(|| Answer::error(404, "NoSuchUpload", resource))
    }

    /// What an earlier fake left in `dir`; removes its temporary files.
    fn load(dir: &Path) -> io::Result<Store> {
        let (objects, uploads, mut store) = (dir.join("objects"), dir.join("uploads"), Store::default());
        fs::create_dir_all(&objects)?;
        fs::create_dir_all(&uploads)?;
        for (key, file) in walk(&objects, "")? {
            store.objects.insert(key, fs::read(file)?);
        }
        for entry in fs::read_dir(&uploads)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with(".tmp-") {
                let _ = fs::remove_file(entry.path());
                continue;
            }
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let Ok(key) = fs::read_to_string(entry.path().join("key")) else { continue };
            let mut parts = BTreeMap::new();
            for part in fs::read_dir(entry.path())? {
                let path = part?.path();
                let Some(number) = path.file_name().and_then(|n| n.to_string_lossy().parse::<u16>().ok()) else {
                    continue;
                };
                parts.insert(number, fs::read(path)?);
            }
            store.uploads.insert(name, Upload { key, parts });
        }
        Ok(store)
    }

    fn insert(&mut self, shared: &Shared, key: &str, bytes: Vec<u8>) -> Result<(), Answer> {
        if let Some(dir) = &shared.dir {
            let path = object_path(dir, key).ok_or_else(|| Answer::error(400, "InvalidArgument", key))?;
            write_file(shared, dir, &path, &bytes).map_err(|_| Answer::error(500, "InternalError", key))?;
        }
        self.objects.insert(key.to_string(), bytes);
        Ok(())
    }

    fn remove(&mut self, shared: &Shared, key: &str) {
        let (Some(_), Some(dir)) = (self.objects.remove(key), &shared.dir) else { return };
        let Some(path) = object_path(dir, key) else { return };
        let _ = fs::remove_file(&path);
        // Leave no empty folders behind in objects/.
        let root = dir.join("objects");
        let mut parent = path.parent();
        while let Some(folder) = parent.filter(|folder| *folder != root.as_path() && fs::remove_dir(folder).is_ok()) {
            parent = folder.parent();
        }
    }

    fn create(&mut self, shared: &Shared, id: &str, key: &str) -> Result<(), Answer> {
        if let Some(dir) = &shared.dir {
            let folder = dir.join("uploads").join(id);
            let written = fs::create_dir_all(&folder).and_then(|()| fs::write(folder.join("key"), key));
            written.map_err(|_| Answer::error(500, "InternalError", key))?;
        }
        self.uploads.insert(id.to_string(), Upload { key: key.to_string(), parts: BTreeMap::new() });
        Ok(())
    }

    fn drop_upload(&mut self, dir: Option<&Path>, id: &str) {
        self.uploads.remove(id);
        if let Some(dir) = dir {
            let _ = fs::remove_dir_all(dir.join("uploads").join(id));
        }
    }

    fn forget_uploads(&mut self, dir: Option<&Path>) {
        for id in std::mem::take(&mut self.uploads).into_keys() {
            self.drop_upload(dir, &id);
        }
    }
}

/// `<dir>/objects/<key>`, the key's `/` as folders; None for a key no file system path can hold.
fn object_path(dir: &Path, key: &str) -> Option<PathBuf> {
    let bad_char = |c: char| c.is_control() || "<>:\"\\|?*".contains(c);
    let bad = key.split('/').any(|part| matches!(part, "" | "." | "..") || part.contains(bad_char));
    (!bad).then(|| dir.join("objects").join(key.split('/').collect::<PathBuf>()))
}

/// Writes through a temporary file in `uploads/`, so `objects/` only ever holds whole objects.
fn write_file(shared: &Shared, dir: &Path, path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temp = dir.join("uploads").join(format!(".tmp-{}-{}", std::process::id(), shared.next()));
    // Written, synced and closed before the rename.
    let write = |mut file: File| file.write_all(bytes).and_then(|()| file.sync_all());
    let result = File::create(&temp).and_then(write).and_then(|()| fs::rename(&temp, path));
    result.inspect_err(|_| drop(fs::remove_file(&temp)))
}

/// Every file under `dir`, with its path below `dir` as `a/b/c` after `prefix`.
fn walk(dir: &Path, prefix: &str) -> io::Result<Vec<(String, PathBuf)>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let key = format!("{prefix}{}", entry.file_name().to_string_lossy());
        if entry.file_type()?.is_dir() {
            files.extend(walk(&entry.path(), &format!("{key}/"))?);
        } else {
            files.push((key, entry.path()));
        }
    }
    Ok(files)
}

/// `"<length hex>-<FNV-1a 64 hex>"`, quotes included.
fn etag(bytes: &[u8]) -> String {
    let hash = bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, &b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
    format!("\"{:x}-{hash:016x}\"", bytes.len())
}

fn now() -> Duration {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default()
}

/// `20261102T120000Z` as seconds since the epoch.
fn parse_amz_date(value: &str) -> Option<u64> {
    let num = |from: usize, to: usize| -> Option<i64> { value.get(from..to)?.parse().ok() };
    let (year, month, day) = (num(0, 4)?, num(4, 6)?, num(6, 8)?);
    let (hour, minute, second) = (num(9, 11)?, num(11, 13)?, num(13, 15)?);
    let b = value.as_bytes();
    let valid = b.len() == 16 && b[8] == b'T' && b[15] == b'Z' && (1..=12).contains(&month) && (1..=31).contains(&day);
    let valid = valid && hour <= 23 && minute <= 59 && second <= 60;
    // Days since 1970-01-01 (Howard Hinnant's algorithm).
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year - era * 400;
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    u64::try_from(days * 86_400 + hour * 3600 + minute * 60 + second).ok().filter(|_| valid)
}

/// `2026-11-02T12:00:00.000Z`.
fn iso8601(secs: u64) -> String {
    let (z, rem) = ((secs / 86_400) as i64 + 719_468, secs % 86_400);
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.000Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

fn percent_decode(text: &str) -> String {
    let (bytes, mut out, mut i) = (text.as_bytes(), Vec::with_capacity(text.len()), 0);
    let digit = |at: usize| bytes.get(at).and_then(|&b| char::from(b).to_digit(16));
    while let Some(&b) = bytes.get(i) {
        let decoded = if b == b'%' { digit(i + 1).zip(digit(i + 2)) } else { None };
        out.push(decoded.map_or(b, |(high, low)| (high << 4 | low) as u8));
        i += if decoded.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn percent_encode(text: &str) -> String {
    let keep = |b: u8| b.is_ascii_alphanumeric() || b"-_.~/".contains(&b);
    text.bytes().map(|b| if keep(b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

/// A continuation token back to the key it holds.
fn unhex(token: &str) -> Option<String> {
    let digits = token.chars().map(|c| c.to_digit(16)).collect::<Option<Vec<u32>>>().filter(|d| d.len() % 2 == 0)?;
    String::from_utf8(digits.chunks(2).map(|pair| (pair[0] << 4 | pair[1]) as u8).collect()).ok()
}

fn xml_escape(text: &str) -> String {
    // `&` comes first in ENTITIES, so no entity is escaped twice.
    ENTITIES.iter().fold(text.to_string(), |out, (name, c)| out.replace(*c, &format!("&{name};")))
}

fn xml_unescape(text: &str) -> String {
    let (mut out, mut rest) = (String::with_capacity(text.len()), text);
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let Some(end) = rest.find(';') else { break };
        let entity = &rest[1..end];
        let numeric = entity.strip_prefix("#x").and_then(|h| u32::from_str_radix(h, 16).ok());
        let numeric = numeric.or_else(|| entity.strip_prefix('#')?.parse().ok()).and_then(char::from_u32);
        let decoded = ENTITIES.iter().find(|(name, _)| *name == entity).map(|&(_, c)| c).or(numeric);
        out.push(decoded.unwrap_or('&'));
        rest = &rest[decoded.map_or(1, |_| end + 1)..];
    }
    out + rest
}

/// The inner text of every `<tag>…</tag>` (or `<tag attr…>…</tag>`) in order, not nested.
fn elements<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let (open, close) = (format!("<{tag}"), format!("</{tag}>"));
    let (mut found, mut rest) = (Vec::new(), xml);
    while let Some(at) = rest.find(&open) {
        rest = &rest[at + open.len()..];
        // `<Part>` but not `<PartNumber>`.
        if !rest.starts_with(['>', ' ']) {
            continue;
        }
        let Some((inner, after)) = rest.split_once('>').and_then(|(_, body)| body.split_once(close.as_str())) else {
            break;
        };
        found.push(inner);
        rest = after;
    }
    found
}

fn json_string(text: &str) -> String {
    let escape = |c: char| match c {
        '"' | '\\' => format!("\\{c}"),
        '\n' => "\\n".to_string(),
        '\r' => "\\r".to_string(),
        '\t' => "\\t".to_string(),
        c if (c as u32) < 0x20 => format!("\\u{:04x}", c as u32),
        c => c.to_string(),
    };
    format!("\"{}\"", text.chars().map(escape).collect::<String>())
}
