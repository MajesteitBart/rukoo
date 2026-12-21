//! The WebSocket server of PROTOCOL.md on `127.0.0.1`.

use std::collections::{BTreeMap, VecDeque};
use std::net::{Ipv4Addr, TcpListener as StdTcpListener};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{mpsc as std_mpsc, Arc, Mutex, MutexGuard, PoisonError};
use std::{io, time::Duration};

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use subtle::ConstantTimeEq;
use tokio::net::{TcpListener, TcpStream};
use tokio::runtime::{Builder, Runtime};
use tokio::sync::broadcast::{error::RecvError, Receiver};
use tokio::sync::{mpsc, oneshot, watch, OwnedSemaphorePermit, Semaphore};
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::{interval_at, sleep_until, timeout, timeout_at, Instant, MissedTickBehavior};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::protocol::{frame::coding::CloseCode, CloseFrame, WebSocketConfig};
use tokio_tungstenite::tungstenite::{http::StatusCode, Error as WsError, Message as Frame};
use tokio_tungstenite::WebSocketStream;
use voice_protocol::{
    close, new_token, replay_plan, validate_incoming, Command, CommandBody, ErrorCode, Hello, MeetingId, Message,
    Object, Refusal, Reply, ReplyError, Side, Welcome, BRIDGE_PATH, CLIP_WAIT, HELLO_TIMEOUT, MAX_CLIENTS,
    MAX_ID_CHARS, MAX_RUKOO_MESSAGE, MAX_VOICE_MESSAGE, MIN_PROTOCOL, PING_INTERVAL, PONG_TIMEOUT, PROTOCOL,
};

use crate::log::now_ms;
use crate::{ControlError, Discovery, EventLog, LogError, MeetingControl, Stored};

type Sink = SplitSink<WebSocketStream<TcpStream>, Frame>;
type Source = SplitStream<WebSocketStream<TcpStream>>;

/// Events per read while replaying or catching up.
const PAGE: usize = 500;
/// Connections in their upgrade or `hello` at once; a new one closes the oldest, so silent ones can't block Rukoo.
const MAX_PENDING: usize = 16;
/// Commands a connection may queue while an earlier one runs.
const COMMAND_QUEUE: usize = 32;
/// How long a close waits for the client's close in return.
const CLOSE_GRACE: Duration = Duration::from_secs(1);
/// How long shutdown waits for connections to close before it drops them.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);
/// WebSocket close codes for a message over the size limit and for an event log that failed.
const CLOSE_TOO_BIG: u16 = 1009;
const CLOSE_INTERNAL: u16 = 1011;

/// The server's timing. The defaults are PROTOCOL.md's; tests shorten them.
#[derive(Clone, Debug)]
pub struct Options {
    /// Time from connecting to a `hello`.
    pub hello_timeout: Duration,
    pub ping_interval: Duration,
    /// Time a ping waits for its pong before the connection closes.
    pub pong_timeout: Duration,
}

impl Default for Options {
    fn default() -> Options {
        Options { hello_timeout: HELLO_TIMEOUT, ping_interval: PING_INTERVAL, pong_timeout: PONG_TIMEOUT }
    }
}

/// A client that sent the token: what its `hello` said, and how far it has read since.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Client {
    pub client: String,
    pub client_version: Option<String>,
    /// Rukoo's pid, whose windows a screen recording leaves out.
    pub pid: Option<u64>,
    pub protocol: u32,
    pub after: u64,
    /// The highest sequence number the client has: sent on this connection, or `after` before that.
    pub sent: u64,
    /// Its `welcome` went out, so later events reach it live (earlier ones can land in its replay, read as history).
    pub welcomed: bool,
    /// In ms since the epoch.
    pub connected_at: u64,
}

/// A `hello` the server turned away for its token or its protocol version.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refused {
    pub refusal: Refusal,
    /// The version the client asked for, when it was a whole number.
    pub protocol: Option<u64>,
    pub client: Option<String>,
    pub client_version: Option<String>,
    /// In ms since the epoch.
    pub at: u64,
}

/// Who is connected now (oldest first), and the newest refused `hello`, for Settings.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Clients {
    pub connected: Vec<Client>,
    pub refused: Option<Refused>,
    /// When a client with the token last connected, in ms since the epoch: a refusal before it is history.
    pub last_admitted_at: Option<u64>,
}

#[derive(Default)]
struct Registry {
    next: u64,
    connected: BTreeMap<u64, Arc<Entry>>,
    refused: Option<Refused>,
    last_admitted_at: Option<u64>,
}

struct Entry {
    client: Client,
    sent: AtomicU64,
    welcomed: AtomicBool,
    protect_replay: bool,
    commands_only: bool,
    rolling_ack: AtomicU64,
}

impl Entry {
    fn welcomed_rukoo(&self) -> bool {
        !self.commands_only && self.client.client == "rukoo" && self.welcomed.load(SeqCst)
    }
}

/// Removes a connection from the registry when its task ends, also when it is aborted.
struct Registered(Arc<Mutex<Registry>>, u64);

impl Drop for Registered {
    fn drop(&mut self) {
        lock(&self.0).connected.remove(&self.1);
    }
}

fn lock(registry: &Mutex<Registry>) -> MutexGuard<'_, Registry> {
    registry.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What a refused hello said about its client, as far as it could be read.
struct Said {
    protocol: Option<u64>,
    client: Option<String>,
    client_version: Option<String>,
}

type Refusing = (Refusal, Option<Said>);

/// Starts the bridge server.
pub struct BridgeServer;

impl BridgeServer {
    /// Listens on `127.0.0.1:0` on its own threads, then writes the discovery file; `version` is Voice's.
    pub fn start(
        log: EventLog,
        control: Arc<dyn MeetingControl>,
        discovery_path: &Path,
        version: &str,
    ) -> io::Result<Handle> {
        BridgeServer::start_with(log, control, discovery_path, version, Options::default())
    }

    /// [`BridgeServer::start`] with other timing.
    pub fn start_with(
        log: EventLog,
        control: Arc<dyn MeetingControl>,
        discovery_path: &Path,
        version: &str,
        options: Options,
    ) -> io::Result<Handle> {
        let runtime = Builder::new_multi_thread().worker_threads(2).thread_name("voice-bridge").enable_all().build()?;
        let (shutdown, quit) = watch::channel(false);
        // An error drops the handle, which stops the runtime in the background: dropping one in a task panics.
        let mut handle = Handle {
            port: 0,
            discovery_path: discovery_path.to_owned(),
            discovery: None,
            shutdown,
            server: None,
            runtime: Some(runtime),
            registry: Arc::default(),
            rolling: watch::channel(0).0,
        };
        let listener = StdTcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        handle.port = port;
        let runtime = handle.runtime.as_ref().expect("the runtime lives until the handle stops");
        let listener = {
            let _context = runtime.enter();
            TcpListener::from_std(listener)?
        };
        let token = new_token()?;
        let file = voice_protocol::Discovery {
            protocol: PROTOCOL,
            min_protocol: MIN_PROTOCOL,
            port,
            token: token.clone(),
            pid: std::process::id(),
            instance: log.instance().to_owned(),
            voice_version: version.to_owned(),
            started_at: now_ms(),
        };
        let (clients, registry) = (Arc::new(Semaphore::new(MAX_CLIENTS)), handle.registry.clone());
        let shared = Shared {
            rolling: handle.rolling.clone(),
            log,
            control,
            token,
            version: version.to_owned(),
            options,
            clients,
            registry,
        };
        let server = runtime.spawn(accept(listener, Arc::new(shared), quit));
        // The file comes last: Rukoo may connect the moment it appears.
        handle.discovery = Some(Discovery::write(discovery_path, &file)?);
        handle.server = Some(server);
        Ok(handle)
    }
}

/// A running bridge server. Dropping it shuts the server down, as [`Handle::shutdown`] does.
pub struct Handle {
    rolling: watch::Sender<u32>,
    port: u16,
    discovery_path: PathBuf,
    discovery: Option<Discovery>,
    shutdown: watch::Sender<bool>,
    server: Option<JoinHandle<()>>,
    runtime: Option<Runtime>,
    registry: Arc<Mutex<Registry>>,
}

/// A live hold only. Never enters the event log, a meeting or replay.
pub struct RollingProtection {
    registry: Arc<Mutex<Registry>>,
    signal: watch::Sender<u32>,
    request: u32,
    confirmed: std::sync::OnceLock<Vec<u64>>,
}

impl RollingProtection {
    pub fn ready(&self) -> bool {
        if *self.signal.borrow() != self.request {
            return false;
        }
        // Once capture starts, losing a protected connection must not turn
        // the acknowledgement check into a vacuous success.
        let registry = lock(&self.registry);
        let mut clients = Vec::new();
        for (id, entry) in &registry.connected {
            if entry.protect_replay {
                if entry.rolling_ack.load(SeqCst) != u64::from(self.request) {
                    return false;
                }
                clients.push(*id);
            }
        }
        self.confirmed.get_or_init(|| clients.clone()) == &clients
    }
}

impl Drop for RollingProtection {
    fn drop(&mut self) {
        self.signal.send_replace(0);
    }
}

impl Handle {
    pub fn protect_rolling(&self) -> RollingProtection {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let request = NEXT.fetch_add(1, SeqCst) as u32;
        self.rolling.send_replace(request);
        RollingProtection {
            registry: self.registry.clone(),
            signal: self.rolling.clone(),
            request,
            confirmed: Default::default(),
        }
    }

    pub fn protection_clients(&self) -> Vec<u64> {
        lock(&self.registry).connected.iter().filter(|(_, entry)| entry.welcomed_rukoo()).map(|(id, _)| *id).collect()
    }

    /// The welcomed `rukoo` clients' pids, oldest first, once each: macOS leaves their windows out by process.
    #[cfg(target_os = "macos")]
    pub fn rukoo_pids(&self) -> Vec<u32> {
        let mut pids: Vec<u32> = Vec::new();
        for entry in lock(&self.registry).connected.values().filter(|entry| entry.welcomed_rukoo()) {
            match entry.client.pid.and_then(|pid| u32::try_from(pid).ok()) {
                Some(pid) if pid != 0 && !pids.contains(&pid) => pids.push(pid),
                _ => {}
            }
        }
        pids
    }

    pub fn clients(&self) -> Clients {
        let registry = lock(&self.registry);
        let client = |e: &Arc<Entry>| Client {
            sent: e.sent.load(SeqCst),
            welcomed: e.welcomed.load(SeqCst),
            ..e.client.clone()
        };
        Clients {
            connected: registry.connected.values().map(client).collect(),
            refused: registry.refused.clone(),
            last_admitted_at: registry.last_admitted_at,
        }
    }

    /// The port on `127.0.0.1`.
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn discovery_path(&self) -> &Path {
        &self.discovery_path
    }

    /// Removes the discovery file, closes every connection with 1001 and stops, in about two seconds at most.
    pub fn shutdown(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        let Some(runtime) = self.runtime.take() else { return };
        // The file goes first, so Rukoo doesn't reconnect to a server that is going away.
        self.rolling.send_replace(0);
        drop(self.discovery.take());
        let _ = self.shutdown.send(true);
        if let Some(server) = self.server.take() {
            let (done, finished) = std_mpsc::channel();
            runtime.spawn(async move {
                let _ = server.await;
                let _ = done.send(());
            });
            let _ = finished.recv_timeout(SHUTDOWN_GRACE + CLOSE_GRACE);
        }
        runtime.shutdown_background();
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        self.stop();
    }
}

struct Shared {
    rolling: watch::Sender<u32>,
    log: EventLog,
    control: Arc<dyn MeetingControl>,
    token: String,
    version: String,
    options: Options,
    clients: Arc<Semaphore>,
    registry: Arc<Mutex<Registry>>,
}

impl Shared {
    /// Keeps a client that was admitted, until its connection ends.
    fn register(&self, hello: &Hello) -> (Arc<Entry>, Registered) {
        let client = Client {
            client: hello.client.clone(),
            client_version: hello.client_version.clone(),
            pid: hello.pid,
            protocol: hello.protocol,
            after: hello.after,
            sent: hello.after,
            welcomed: false,
            connected_at: now_ms(),
        };
        let entry = Arc::new(Entry {
            client,
            protect_replay: hello.commands_only != Some(true) && hello.protect_replay == Some(true),
            commands_only: hello.commands_only == Some(true),
            rolling_ack: AtomicU64::new(0),
            sent: AtomicU64::new(hello.after),
            welcomed: AtomicBool::new(false),
        });
        let mut registry = lock(&self.registry);
        registry.last_admitted_at = Some(entry.client.connected_at);
        registry.next += 1;
        let id = registry.next;
        registry.connected.insert(id, entry.clone());
        (entry, Registered(self.registry.clone(), id))
    }

    /// Remembers a hello refused for its token or version, so Settings can say why Rukoo isn't connected.
    fn note_refusal(&self, refusal: Refusal, said: Option<Said>) {
        let known = matches!(refusal, Refusal::BadToken | Refusal::UnsupportedProtocol);
        let Some(Said { protocol, client, client_version }) = said.filter(|_| known) else { return };
        lock(&self.registry).refused = Some(Refused { refusal, protocol, client, client_version, at: now_ms() });
    }
}

async fn accept(listener: TcpListener, shared: Arc<Shared>, mut quit: watch::Receiver<bool>) {
    let mut connections = JoinSet::new();
    // One per connection still in its upgrade or `hello`, oldest first; it drops its end past `hello`.
    let mut pending: VecDeque<oneshot::Sender<()>> = VecDeque::new();
    loop {
        tokio::select! {
            _ = quit.changed() => break,
            accepted = listener.accept() => match accepted {
                Ok((tcp, _)) => {
                    pending.retain(|waiting| !waiting.is_closed());
                    if pending.len() >= MAX_PENDING {
                        if let Some(oldest) = pending.pop_front() {
                            let _ = oldest.send(());
                        }
                    }
                    let (evict, evicted) = oneshot::channel();
                    pending.push_back(evict);
                    connections.spawn(connection(tcp, shared.clone(), evicted, quit.clone()));
                }
                // Out of sockets or handles; give the system a moment instead of spinning.
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            },
            Some(_) = connections.join_next(), if !connections.is_empty() => {}
        }
    }
    drop(listener);
    let closing = async { while connections.join_next().await.is_some() {} };
    let _ = timeout(SHUTDOWN_GRACE, closing).await;
    connections.abort_all();
}

async fn connection(
    tcp: TcpStream,
    shared: Arc<Shared>,
    mut evicted: oneshot::Receiver<()>,
    quit: watch::Receiver<bool>,
) {
    let _ = tcp.set_nodelay(true);
    // The time for `hello` runs from the connection, so a slow upgrade counts too.
    let deadline = Instant::now() + shared.options.hello_timeout;
    let config =
        WebSocketConfig::default().max_message_size(Some(MAX_RUKOO_MESSAGE)).max_frame_size(Some(MAX_RUKOO_MESSAGE));
    let upgrade = tokio_tungstenite::accept_hdr_async_with_config(tcp, check_upgrade, Some(config));
    // Until `hello`, a newer connection may need the place: then this one just ends.
    let socket = tokio::select! {
        _ = &mut evicted => return,
        upgraded = timeout_at(deadline, upgrade) => match upgraded {
            Ok(Ok(socket)) => socket,
            _ => return,
        },
    };
    let (mut sink, mut source) = socket.split();
    let first = tokio::select! {
        _ = &mut evicted => return,
        first = timeout_at(deadline, first_message(&mut source)) => first,
    };
    let admitted = match first {
        Err(_) => Err((Refusal::HelloTimeout, None)),
        Ok(None) => return,
        Ok(Some(hello)) => hello.and_then(|hello| admit(&shared, hello)),
    };
    drop(evicted);
    match admitted {
        Err((refusal, said)) => {
            shared.note_refusal(refusal, said);
            if sink.send(Frame::text(Message::Error(refusal.message()).to_json())).await.is_ok() {
                close(sink, source, refusal.close_code(), "").await;
            }
        }
        Ok((hello, _slot)) => {
            let (client, registered) = shared.register(&hello);
            let connection = registered.1;
            let session = Session { shared, sink, quit, last: 0, client, connection, waiting: VecDeque::new() };
            session.run(hello, source).await
        }
    }
}

/// Refuses anything not on `/bridge`, and any Origin: browsers always send one, Rukoo's main process never.
// tungstenite's `Callback` fixes this signature, large error and all.
#[allow(clippy::result_large_err)]
fn check_upgrade(request: &Request, response: Response) -> Result<Response, ErrorResponse> {
    let status = match request.uri().path() {
        path if path != BRIDGE_PATH => StatusCode::NOT_FOUND,
        _ if request.headers().contains_key("origin") => StatusCode::FORBIDDEN,
        _ => return Ok(response),
    };
    let mut response = ErrorResponse::new(None);
    *response.status_mut() = status;
    Err(response)
}

/// The first message: a hello, the refusal it earns, or `None` when the client went away.
async fn first_message(source: &mut Source) -> Option<Result<Hello, Refusing>> {
    while let Some(frame) = source.next().await {
        let text = match frame {
            Ok(Frame::Text(text)) => text,
            Ok(Frame::Ping(_) | Frame::Pong(_) | Frame::Frame(_)) => continue,
            Ok(Frame::Binary(_)) => return Some(Err((Refusal::HelloTimeout, None))),
            Ok(Frame::Close(_)) | Err(_) => return None,
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            return Some(Err((Refusal::HelloTimeout, None)));
        };
        return Some(match validate_incoming(Side::Rukoo, &value) {
            Ok(Message::Hello(hello)) => Ok(hello),
            // A hello with a malformed token or version gets the answer a wrong one gets.
            Err(invalid) if value["type"] == "hello" => {
                let refusal = match invalid.reason.as_str() {
                    "token" => Refusal::BadToken,
                    "protocol" => Refusal::UnsupportedProtocol,
                    _ => Refusal::HelloTimeout,
                };
                let text = |key: &str| value[key].as_str().map(str::to_owned);
                let protocol = value["protocol"].as_u64();
                Err((refusal, Some(Said { protocol, client: text("client"), client_version: text("clientVersion") })))
            }
            Ok(_) | Err(_) => Err((Refusal::HelloTimeout, None)),
        });
    }
    None
}

fn admit(shared: &Shared, hello: Hello) -> Result<(Hello, OwnedSemaphorePermit), Refusing> {
    let said = || {
        let client = Some(hello.client.clone());
        Some(Said { protocol: Some(u64::from(hello.protocol)), client, client_version: hello.client_version.clone() })
    };
    let token_matches: bool = hello.token.as_bytes().ct_eq(shared.token.as_bytes()).into();
    if !token_matches {
        return Err((Refusal::BadToken, said()));
    }
    if !(MIN_PROTOCOL..=PROTOCOL).contains(&hello.protocol) {
        return Err((Refusal::UnsupportedProtocol, said()));
    }
    // Only a client with the token takes a slot, so a program without it can't keep Rukoo out.
    let slot = shared.clients.clone().try_acquire_owned().map_err(|_| (Refusal::TooManyClients, said()))?;
    Ok((hello, slot))
}

/// Sends a close frame and waits briefly for the client's, so it reads ours before the TCP connection ends.
async fn close(mut sink: Sink, mut source: Source, code: u16, reason: &'static str) {
    let frame = CloseFrame { code: CloseCode::from(code), reason: reason.into() };
    if sink.send(Frame::Close(Some(frame))).await.is_err() {
        return;
    }
    let drain = async { while let Some(Ok(_)) = source.next().await {} };
    let _ = timeout(CLOSE_GRACE, drain).await;
}

enum End {
    Quit,
    TooBig,
    LogFailed,
    ClientClosed,
    Dropped,
}

/// A connection after a good `hello`.
struct Session {
    shared: Arc<Shared>,
    sink: Sink,
    quit: watch::Receiver<bool>,
    /// The highest sequence number sent on this connection.
    last: u64,
    client: Arc<Entry>,
    connection: u64,
    /// Replies waiting for events stored before their command finished, in order.
    waiting: VecDeque<Answered>,
}

impl Session {
    /// The client has every event up to `seq`.
    fn reached(&mut self, seq: u64) {
        self.last = seq;
        self.client.sent.store(seq, SeqCst);
    }

    async fn run(mut self, hello: Hello, mut source: Source) {
        let end = self.serve(hello, &mut source).await.unwrap_or_else(|end| end);
        let mut sink = self.sink;
        match end {
            End::Quit => close(sink, source, close::QUITTING, "Voice is quitting").await,
            End::TooBig => close(sink, source, CLOSE_TOO_BIG, "").await,
            End::LogFailed => close(sink, source, CLOSE_INTERNAL, "").await,
            // tungstenite answered the client's close already; send it on its way.
            End::ClientClosed => {
                let _ = sink.close().await;
            }
            End::Dropped => {}
        }
    }

    async fn serve(&mut self, hello: Hello, source: &mut Source) -> Result<End, End> {
        // Subscribe before reading the log: an event appended meanwhile arrives twice and `last` drops one.
        let mut live = self.shared.log.subscribe();
        let instance = self.shared.log.instance().to_owned();
        let (head, oldest, replay, from, status) = if self.client.commands_only {
            // A replay attachment needs no meeting cursor, activity or event stream.
            (0, 1, voice_protocol::Replay::Full, 1, voice_protocol::Status::default())
        } else {
            let log = self.shared.log.clone();
            let (head, oldest) = blocking(move || log.bounds()).await?;
            let (replay, from) = replay_plan(hello.instance.as_deref(), hello.after, &instance, head, oldest);
            let control = self.shared.control.clone();
            let status = tokio::task::spawn_blocking(move || control.status()).await.unwrap_or_default();
            (head, oldest, replay, from, status)
        };
        let voice_version = self.shared.version.clone();
        let commands_only = self.client.commands_only.then_some(true);
        let welcome =
            Welcome { protocol: hello.protocol, voice_version, instance, head, oldest, replay, status, commands_only };
        self.sink.send(Frame::text(Message::Welcome(welcome).to_json())).await.map_err(|_| End::Dropped)?;
        self.client.welcomed.store(true, SeqCst);
        self.reached(from.saturating_sub(1));
        // The replay goes out from the loop a page at a time, so commands are read and run meanwhile.
        let (jobs, queue) = mpsc::channel(COMMAND_QUEUE);
        // Unbounded, so the worker never waits on this loop while this loop waits on the worker.
        let (replies_out, mut replies) = mpsc::unbounded_channel();
        let worker =
            tokio::spawn(run_commands(self.shared.control.clone(), self.shared.log.clone(), queue, replies_out));
        let end = self.live(&mut live, source, &jobs, &mut replies).await;
        worker.abort();
        end
    }

    async fn live(
        &mut self,
        live: &mut Receiver<Stored>,
        source: &mut Source,
        jobs: &mpsc::Sender<Job>,
        replies: &mut mpsc::UnboundedReceiver<Answered>,
    ) -> Result<End, End> {
        let mut rolling = self.shared.rolling.subscribe();
        if *rolling.borrow_and_update() != 0 {
            rolling.mark_changed();
        }
        let options = &self.shared.options;
        let mut ping = interval_at(Instant::now() + options.ping_interval, options.ping_interval);
        ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let pong_timeout = options.pong_timeout;
        let mut pong_due: Option<Instant> = None;
        if *self.quit.borrow() {
            return Ok(End::Quit);
        }
        // Events this connection lacks (replay, a lagged burst, a reply's) go out a page at a time from the log.
        let mut behind = !self.client.commands_only;
        // After a frame or reply an owed page goes first, so a busy client can't hold back its replies' pages.
        let mut page_next = false;
        // The last pass read a frame: the next leaves input out, so replies and live events get a turn.
        let mut read_last = false;
        loop {
            if behind && std::mem::take(&mut page_next) {
                behind = self.next_page().await?;
                continue;
            }
            let skip_input = std::mem::take(&mut read_last);
            // Pages last: commands are read between pages, and a reply follows the events it waits for.
            tokio::select! {
                biased;
                _ = self.quit.changed() => return Ok(End::Quit),
                _ = rolling.changed(), if self.client.protect_replay => {
                    let request = *rolling.borrow_and_update();
                    self.sink.send(Frame::text(Message::Rolling { request }.to_json())).await.map_err(|_| End::Dropped)?;
                }
                frame = source.next(), if !skip_input => {
                    page_next = true;
                    read_last = true;
                    match frame {
                        Some(Ok(Frame::Text(text))) => behind |= self.command(&text, jobs).await?,
                        Some(Ok(Frame::Pong(_))) => pong_due = None,
                        // tungstenite answers pings; binary frames mean nothing here.
                        Some(Ok(Frame::Ping(_) | Frame::Binary(_) | Frame::Frame(_))) => {}
                        Some(Ok(Frame::Close(_))) | None => return Ok(End::ClientClosed),
                        Some(Err(WsError::Capacity(_))) => return Ok(End::TooBig),
                        Some(Err(_)) => return Ok(End::Dropped),
                    }
                }
                Some(answered) = replies.recv() => {
                    page_next = true;
                    behind |= self.answer(answered).await?;
                }
                _ = ping.tick() => {
                    if pong_due.is_none() {
                        self.sink.send(Frame::Ping(Default::default())).await.map_err(|_| End::Dropped)?;
                        pong_due = Some(Instant::now() + pong_timeout);
                    }
                }
                // No answer: the peer is gone or stuck. A close frame would wait for it too.
                _ = sleep_until(pong_due.unwrap_or_else(Instant::now)), if pong_due.is_some() => {
                    return Ok(End::Dropped);
                }
                received = live.recv(), if !self.client.commands_only && !behind => match received {
                    Ok(stored) if stored.seq <= self.last => {}
                    Ok(stored) if stored.seq == self.last + 1 => {
                        self.last = stored.seq;
                        self.sink.send(Frame::text(stored.to_json())).await.map_err(|_| End::Dropped)?;
                        self.reached(stored.seq);
                    }
                    // A burst outran the channel, or an event went missing in it: the log has them all.
                    Ok(_) | Err(RecvError::Lagged(_)) => behind = true,
                    Err(RecvError::Closed) => return Ok(End::Dropped),
                },
                // Only when nothing above is ready.
                _ = std::future::ready(()), if behind => behind = self.next_page().await?,
                // A pass without input that found nothing else to do: read input again.
                _ = std::future::ready(()), if skip_input => {}
            }
        }
    }

    /// Queues a frame's command, stamped now so its deadline counts the wait. A `meeting.protected` ack
    /// skips the queue: `screen.set` waits for every client's ack, this one's too, so it would deadlock.
    async fn command(&mut self, text: &str, jobs: &mpsc::Sender<Job>) -> Result<bool, End> {
        let Ok(value) = serde_json::from_str::<Value>(text) else { return Ok(false) };
        if value["type"] == "rolling" {
            if let Ok(Message::Rolling { request }) = validate_incoming(Side::Rukoo, &value) {
                if self.client.protect_replay && request == *self.shared.rolling.borrow() {
                    self.client.rolling_ack.store(request.into(), SeqCst);
                }
            }
            return Ok(false);
        }
        match read_command(&value, std::time::Instant::now()) {
            Some(Job::Run(Command { id, body }, _))
                if self.client.commands_only
                    != matches!(
                        body,
                        CommandBody::ReplayFreeze { .. }
                            | CommandBody::ReplayFrame { .. }
                            | CommandBody::ReplayText { .. }
                            | CommandBody::ReplayRelease { .. }
                    ) =>
            {
                let error = ReplyError::new(ErrorCode::NotAvailable, "Command unavailable on this connection.");
                jobs.send(Job::Answer(Reply::error(id, error))).await.map(|()| false).map_err(|_| End::Dropped)
            }
            Some(Job::Run(Command { id, body: CommandBody::MeetingProtected { meeting, request } }, _)) => {
                let answer = self.shared.control.protected_for(meeting.as_str(), request.as_deref(), self.connection);
                let reply = Reply { id, outcome: answer.map(|()| Object::new()).map_err(reply_error) };
                self.answer(Answered { json: within_limit(reply), head: self.shared.log.head() }).await
            }
            Some(job) => jobs.send(job).await.map(|()| false).map_err(|_| End::Dropped),
            None => Ok(false),
        }
    }

    /// Sends a reply after earlier replies and the events stored before its command finished; true while it waits.
    async fn answer(&mut self, answered: Answered) -> Result<bool, End> {
        if self.client.commands_only {
            self.sink.send(Frame::text(answered.json)).await.map_err(|_| End::Dropped)?;
            return Ok(false);
        }
        self.waiting.push_back(answered);
        if self.release(self.last).await? {
            self.sink.flush().await.map_err(|_| End::Dropped)?;
        }
        Ok(!self.waiting.is_empty())
    }

    /// Feeds the waiting replies, in order, whose command finished at a head at or below `seq`; returns whether any.
    async fn release(&mut self, seq: u64) -> Result<bool, End> {
        if self.waiting.front().is_none_or(|a| a.head > seq) {
            return Ok(false);
        }
        // The client has the events fed so far by the time it reads the reply.
        self.reached(self.last);
        while self.waiting.front().is_some_and(|a| a.head <= seq) {
            let Some(answered) = self.waiting.pop_front() else { break };
            self.sink.feed(Frame::text(answered.json)).await.map_err(|_| End::Dropped)?;
        }
        Ok(true)
    }

    /// Sends the next page after `last`, each waiting reply after its events; true when more may follow.
    async fn next_page(&mut self) -> Result<bool, End> {
        let log = self.shared.log.clone();
        let after = self.last;
        let page = blocking(move || log.page(after, PAGE)).await?;
        let more = page.len() == PAGE;
        for stored in page {
            // Numbers can skip: a reply whose head is below this event has all it waits for.
            self.release(stored.seq.saturating_sub(1)).await?;
            self.sink.feed(Frame::text(stored.to_json())).await.map_err(|_| End::Dropped)?;
            self.last = stored.seq;
        }
        // A short page holds every event stored when it was read, after every waiting reply's head.
        self.release(if more { self.last } else { u64::MAX }).await?;
        self.sink.flush().await.map_err(|_| End::Dropped)?;
        self.reached(self.last);
        Ok(more)
    }
}

/// Runs an event log call on a blocking thread.
async fn blocking<T: Send + 'static>(call: impl FnOnce() -> Result<T, LogError> + Send + 'static) -> Result<T, End> {
    tokio::task::spawn_blocking(call).await.ok().and_then(Result::ok).ok_or(End::LogFailed)
}

/// A connection's command queue entry; bad commands' answers queue too, so replies keep the commands' order.
enum Job {
    /// A command and the moment the server read its frame.
    Run(Command, std::time::Instant),
    Answer(Reply),
}

/// The job for a text frame read at `received`, or `None` when there is nothing to answer.
fn read_command(value: &Value, received: std::time::Instant) -> Option<Job> {
    match validate_incoming(Side::Rukoo, value) {
        Ok(Message::Command(command)) => Some(Job::Run(command, received)),
        // A second hello.
        Ok(_) => None,
        Err(_) if value["type"] != "command" => None,
        // A bad command is answered when its id can be read.
        Err(invalid) => {
            let id = value["id"].as_str().filter(|id| !id.is_empty() && id.chars().count() <= MAX_ID_CHARS)?;
            let message = format!("The command's `{}` is missing or invalid.", invalid.reason);
            Some(Job::Answer(Reply::error(id, ReplyError::new(ErrorCode::BadRequest, message))))
        }
    }
}

/// A reply, and the log's head once its command had run: the events up to that head go out first.
struct Answered {
    json: String,
    head: u64,
}

async fn run_commands(
    control: Arc<dyn MeetingControl>,
    log: EventLog,
    mut queue: mpsc::Receiver<Job>,
    replies: mpsc::UnboundedSender<Answered>,
) {
    while let Some(job) = queue.recv().await {
        let (reply, head) = match job {
            // Nothing ran, so no event of this command is in the log.
            Job::Answer(reply) => (reply, 0),
            // Testing the bucket can take minutes: it runs beside the queue (PROTOCOL.md), even past the connection.
            Job::Run(Command { id, body: body @ CommandBody::SyncSettingsSet { .. } }, received) => {
                let (control, log, replies) = (control.clone(), log.clone(), replies.clone());
                tokio::spawn(async move {
                    let (reply, head) = run_command(control, log, id, body, received).await;
                    let _ = replies.send(Answered { json: within_limit(reply), head });
                });
                continue;
            }
            Job::Run(Command { id, body }, received) => {
                run_command(control.clone(), log.clone(), id, body, received).await
            }
        };
        if replies.send(Answered { json: within_limit(reply), head }).is_err() {
            return;
        }
    }
}

/// Runs one command on a blocking thread: its reply, and the log's head once it had run.
async fn run_command(
    control: Arc<dyn MeetingControl>,
    log: EventLog,
    id: String,
    body: CommandBody,
    received: std::time::Instant,
) -> (Reply, u64) {
    let log_after = log.clone();
    // The head is read on the command's thread once it returns, so every event it appended is at or below it.
    let run = move || (dispatch(control.as_ref(), body, received), log_after.head());
    match tokio::task::spawn_blocking(run).await {
        Ok((outcome, head)) => (Reply { id, outcome: outcome.map_err(reply_error) }, head),
        Err(_) => (
            Reply::error(id, ReplyError::new(ErrorCode::Failed, "Voice failed while running the command.")),
            log.head(),
        ),
    }
}

/// Runs one command; those waiting on a cut or the screen recorder answer by [`CLIP_WAIT`] after `received`.
fn dispatch(
    control: &dyn MeetingControl,
    body: CommandBody,
    received: std::time::Instant,
) -> Result<Object, ControlError> {
    use CommandBody::*;
    let deadline = received + CLIP_WAIT;
    let empty = |()| json!({});
    let result = match body {
        MeetingStart(args) => json!({ "meeting": control.start(args)? }),
        MeetingStop { meeting } => control.stop(meeting.as_str()).map(empty)?,
        MeetingDelete { meeting } => control.delete(meeting.as_str()).map(empty)?,
        MeetingRetry { meeting } => control.retry(meeting.as_str()).map(empty)?,
        MeetingPause { meeting } => control.pause(meeting.as_str()).map(empty)?,
        MeetingResume { meeting } => control.resume(meeting.as_str()).map(empty)?,
        MeetingMark { meeting, label } => {
            let (mark, at) = control.mark(meeting.as_str(), label.as_deref())?;
            json!({ "mark": mark, "at": at })
        }
        MeetingList { limit } => json!({ "meetings": control.list(usize::try_from(limit).unwrap_or(usize::MAX)) }),
        MeetingGet { meeting } => control.get(meeting.as_str())?,
        FrameGet { meeting, at } => control.frame(meeting.as_str(), at)?,
        MediaOpen(args) => control.media_open(&args)?,
        MediaRead { media, offset, length } => control.media_read(&media, offset, length)?,
        ReplayFreeze { seconds } => control.replay(json!({ "op": "freeze", "seconds": seconds }))?,
        ReplayFrame { pin, index } => control.replay(json!({ "op": "frame", "id": pin, "index": index }))?,
        ReplayText { pin, start } => {
            let page = control.replay(json!({ "op": "text", "id": pin, "start": start }))?;
            replay_text(page, start).ok_or_else(|| ControlError::failed("Invalid replay text page."))?
        }
        ReplayRelease { pin } => control.replay(json!({ "op": "release", "id": pin }))?,
        SpeakersSplit { meeting, track } => control.split_speakers(meeting.as_str(), track)?,
        SpeakersDiarize { meeting, track, force } => control.diarize_speakers(meeting.as_str(), track, force)?,
        SpeakersStatus { meeting, track } => control.speakers_status(meeting.as_str(), track)?,
        StatusGet => json!(control.status()),
        SyncPull => {
            control.pull_meetings();
            json!({})
        }
        SyncSettingsGet => json!({ "settings": control.sync_settings()?.map(|s| s.to_value()) }),
        SyncSettingsSet { settings } => control.use_sync_settings(&settings).map(empty)?,
        MeetingDataSet { meeting, data } => control.set_data(meeting.as_str(), &data).map(empty)?,
        MediaPrefetch { meeting } => control.prefetch_frames(meeting.as_str())?,
        MediaKeep { meeting, keep } => control.keep_media(meeting.as_str(), keep)?,
        ClipGet { meeting, start, end } => control.clip(meeting.as_str(), start, end, deadline)?,
        MeetingProtected { meeting, .. } => control.protected(meeting.as_str()).map(empty)?,
        ScreenGet { meeting } => control.screen(meeting.as_str(), deadline)?,
        ScreenSelect { meeting, monitor } => {
            json!({ "monitor": control.select_monitor(meeting.as_str(), &monitor, deadline)? })
        }
        ScreenSet { meeting, screen, monitor } => {
            control.set_screen(meeting.as_str(), screen, monitor.as_deref(), received + Duration::from_secs(15))?
        }
        Unknown { command, .. } => {
            let message = format!("Voice doesn't know the command `{command}`.");
            return Err(ControlError::new(ErrorCode::UnknownCommand, message));
        }
    };
    match result {
        Value::Object(result) => Ok(result),
        _ => Err(ControlError::failed("Voice built a result that isn't an object.")),
    }
}

/// Forward only text and its recognition state, even if a future recorder also returns images.
fn replay_text(mut page: Value, start: u64) -> Option<Value> {
    let frames = page.get_mut("frames")?.as_array_mut()?;
    if frames.is_empty() || frames.len() > 16 || start + frames.len() as u64 > 300 {
        return None;
    }
    for frame in frames.iter_mut() {
        let fields = frame.as_object_mut()?;
        if fields.get("text")?.as_str()?.chars().count() > voice_protocol::MAX_FRAME_TEXT_CHARS
            || !matches!(fields.get("ocr")?.as_str()?, "ok" | "none" | "skipped" | "failed")
        {
            return None;
        }
        fields.retain(|key, _| key == "text" || key == "ocr");
    }
    page.as_object_mut()?.retain(|key, _| key == "frames");
    Some(page)
}

fn reply_error(error: ControlError) -> ReplyError {
    ReplyError {
        code: error.code.as_str().to_owned(),
        message: error.message,
        // A malformed id would make Rukoo drop the whole reply; the code alone still helps.
        meeting: error.meeting.as_deref().and_then(MeetingId::parse),
        reason: error.reason,
    }
}

/// The reply as JSON, or a `failed` reply when it is over the 8 MiB Voice may send.
fn within_limit(reply: Reply) -> String {
    let json = Message::Reply(reply.clone()).to_json();
    if json.len() <= MAX_VOICE_MESSAGE {
        return json;
    }
    let message = format!("The reply would be {} bytes, more than a message may hold.", json.len());
    Message::Reply(Reply::error(reply.id, ReplyError::new(ErrorCode::Failed, message))).to_json()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_text_keeps_order_and_rejects_bad_pages() {
        let frame = json!({"text":"", "ocr":"none"});
        let mut frames = vec![frame.clone(); 16];
        frames[0] = json!({"text":"📷".repeat(8000), "ocr":"ok"});
        frames[1]["ocr"] = json!("skipped");
        frames[2]["ocr"] = json!("failed");
        let page = json!({"frames":frames});
        assert_eq!(replay_text(page.clone(), 284), Some(page.clone()));
        assert!(replay_text(page, 285).is_none());
        frames[0]["text"] = json!("x".repeat(8001));
        assert!(replay_text(json!({"frames":frames}), 0).is_none());
        assert!(replay_text(json!({"frames":[{"text":"", "ocr":"unknown"}]}), 0).is_none());
        assert!(replay_text(json!({"frames":vec![frame;17]}), 0).is_none());
        assert!(replay_text(json!({"frames":[]}), 0).is_none());
    }
}
