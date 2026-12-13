//! The `sync-worker` thread (spec 2.8, 2.9): scans, the queue's next row, one request at a time, the live lane's
//! token bucket, backoff, manifests and the index. Every loop catches panics, logs them and starts again after 5 s.
//! The worker only reads closed files and never talks to the recorder, so nothing it does can cost audio. It runs in
//! the platform's background mode (D20).

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Cursor, Read};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use voice_meetings::{transcript, MeetingDir};
use voice_protocol::MeetingState;
use voice_recorder::timeline::History;
use zeroize::Zeroizing;

use crate::format::{cipher_len, Header, Sealer};
use crate::keys::{KeyStore, MasterKey};
use crate::manifest::{manifest_for, Index, IndexEntry, Manifest};
use crate::names::{self, hex, sha256_hex};
use crate::pull::{PullHooks, PullInfo};
use crate::queue::{MeetingRow, NewRow, Progress, Queue, Row, MEDIA_KINDS};
use crate::s3::Bucket;
use crate::scan::{self, Found};
use crate::sync::{LastError, RestoreState, SyncOptions};
use crate::{BucketRetention, SyncConfig, SyncError, SyncErrorKind};

/// Files under this size are hashed again before each upload attempt (2.9).
const REHASH_MAX: u64 = 64 << 20;
/// A panicked loop starts again after this long.
const PANIC_PAUSE: Duration = Duration::from_secs(5);
/// `staging/` holds at most this much: no new transcript snapshot while it holds more (2.3).
const STAGING_MAX: u64 = 512 << 20;
/// Settings learns of changes at most this often.
const NOTIFY_EVERY: Duration = Duration::from_millis(500);
/// The worker looks at its clocks at least this often.
const TICK: Duration = Duration::from_secs(1);
/// A failed bucket retention run tries again after this long.
const PRUNE_RETRY: Duration = Duration::from_secs(15 * 60);
const DAY_MS: u64 = 86_400_000;
/// The staging folder in `<data>/sync`.
pub(crate) const STAGING_DIR: &str = "staging";
/// Settings hear the worker waits for the protector once a key read takes this long: an instant one never shows.
const UNLOCK_NOTICE: Duration = Duration::from_millis(250);

/// What the facade, the worker, restores and fetches share.
pub(crate) struct Shared {
    pub(crate) opts: SyncOptions,
    pub(crate) sync_dir: PathBuf,
    pub(crate) staging: PathBuf,
    pub(crate) queue: Queue,
    pub(crate) keys: KeyStore,
    pub(crate) state: Mutex<State>,
    pub(crate) wake: Condvar,
    /// Held while the worker makes a request or changes rows, so `forget_meeting` and a key import run between steps.
    pub(crate) busy: Mutex<()>,
    /// Meeting files `ensure_local` fetches now: a second `media-prepare` thread waits instead of writing one too.
    pub(crate) fetching: Mutex<HashSet<PathBuf>>,
    /// Signalled when a fetch ends.
    pub(crate) fetched: Condvar,
    /// Held while the key is read and made or replaced: the worker and `show_key` can both find no key at once.
    pub(crate) key_lock: Mutex<()>,
    /// Counts saves and removals of the bucket secret, so a Test connection knows whether its secret is still saved.
    pub(crate) secret_generation: AtomicU64,
    /// What the engine does with pulled meetings; no pull runs before it says.
    pull_hooks: Mutex<Option<Arc<dyn PullHooks>>>,
    /// Held while one meeting is restored: a pull and a restore would otherwise write the same `.restore-<id>` folder.
    pub(crate) restoring_one: Mutex<()>,
    /// The worker's connection, with the settings generation and the place it was made for.
    connected: Mutex<Option<Connected>>,
    /// When Settings last heard of a change and whether one waits: `on_change` runs at most twice a second.
    notify: Mutex<(Option<Instant>, bool)>,
}

/// The facade's and the worker's shared state.
#[derive(Default)]
pub(crate) struct State {
    pub(crate) cfg: Option<SyncConfig>,
    /// Counts changes of the configuration, the secret and the key: the worker reloads them and forgets errors.
    pub(crate) generation: u64,
    pub(crate) nudged: bool,
    /// Scan every meeting at the next chance.
    pub(crate) rescan: bool,
    pub(crate) stopping: bool,
    /// Counts wake-ups, so the worker never sleeps through one that came while it worked.
    pub(crate) wakes: u64,
    pub(crate) worker_exited: bool,
    pub(crate) restoring: bool,
    pub(crate) restore: RestoreState,
    /// An error that stops all uploads until the generation changes or its time is up.
    pub(crate) blocked: Option<Blocked>,
    /// Transient failures in a row.
    pub(crate) failures: u32,
    /// The last failure, `None` after a success.
    pub(crate) last_error: Option<LastError>,
    /// The generation whose remote meetings were counted for `restore.available`.
    pub(crate) listed: Option<u64>,
    /// The worker reads the key and the secret; on macOS that waits for the keychain dialog (`unlocking`).
    pub(crate) unlocking: bool,
    /// The last master key read failed with a key error, so Settings don't count it as a key (`sync.key.exists`).
    pub(crate) key_unreadable: bool,
    /// The place the queue's rows describe ([`SyncConfig::target`]), as `queue.db` has it.
    pub(crate) target: Option<String>,
    /// Counts changes of where and with which key Voice reads; a restore made before reads a stale [`Binding`].
    pub(crate) place: u64,
    /// Pull meetings from the other computers at the next chance ([`crate::pull`]).
    pub(crate) pull_requested: bool,
    pub(crate) pull: PullInfo,
    /// Settings from another computer are being applied or rolled back ([`crate::BucketSync::begin_apply`]): sync
    /// stays off, so nothing goes up with a key, a secret and a bucket that don't belong together.
    pub(crate) applying: bool,
    /// What [`crate::BucketSync::configure`] was told while `applying`, applied when it ends.
    pub(crate) held: Option<Option<SyncConfig>>,
}

impl State {
    /// Sync is on for another place than the rows describe, and the worker hasn't started the queue again for it.
    pub(crate) fn moving(&self) -> bool {
        self.cfg.as_ref().is_some_and(|cfg| self.target.as_deref() != Some(cfg.target().as_str()))
    }

    /// Sync is on, Voice isn't quitting, and `place` is still the bucket and key it uses.
    pub(crate) fn uses(&self, place: u64) -> bool {
        !self.stopping && self.cfg.is_some() && self.place == place
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Blocked {
    pub(crate) error: SyncError,
    /// Monotonic, so a wall clock set back can't stretch the wait. `None` waits for a change: a refused keychain is
    /// asked again only when the user says so.
    pub(crate) until: Option<Instant>,
    pub(crate) generation: u64,
}

impl Shared {
    pub(crate) fn new(opts: SyncOptions, sync_dir: PathBuf, queue: Queue, keys: KeyStore) -> Shared {
        let state = State { target: queue.meta("target").ok().flatten(), ..State::default() };
        Shared {
            opts,
            staging: sync_dir.join(STAGING_DIR),
            sync_dir,
            queue,
            keys,
            state: Mutex::new(state),
            wake: Condvar::new(),
            busy: Mutex::new(()),
            fetching: Mutex::new(HashSet::new()),
            fetched: Condvar::new(),
            key_lock: Mutex::new(()),
            secret_generation: AtomicU64::new(0),
            pull_hooks: Mutex::new(None),
            restoring_one: Mutex::new(()),
            connected: Mutex::new(None),
            notify: Mutex::new((None, false)),
        }
    }

    pub(crate) fn now(&self) -> u64 {
        (self.opts.now)()
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, State> {
        guard(&self.state)
    }

    pub(crate) fn busy(&self) -> MutexGuard<'_, ()> {
        guard(&self.busy)
    }

    pub(crate) fn key_lock(&self) -> MutexGuard<'_, ()> {
        guard(&self.key_lock)
    }

    /// This computer's key, made now when it has none (true); one caller makes it, so every caller gets the same key.
    pub(crate) fn key_or_create(&self, now: u64) -> Result<(MasterKey, bool), SyncError> {
        let _key = self.key_lock();
        let made = match self.keys.load() {
            Ok(Some(key)) => Ok((key, false)),
            Ok(None) => self.keys.create(now).map(|key| (key, true)),
            Err(e) => Err(e),
        };
        self.note_key_read(made.as_ref().err());
        made
    }

    /// Remembers whether the last key read opened it; only macOS counts an unreadable key as missing in `key.exists`.
    pub(crate) fn note_key_read(&self, error: Option<&SyncError>) {
        if cfg!(target_os = "macos") {
            self.lock().key_unreadable = error.is_some_and(|e| e.kind.is_key());
        }
    }

    /// The error that stops uploads for this long, or until the next change for a refused key.
    pub(crate) fn block(&self, error: SyncError, generation: u64) {
        let until = (error.kind != SyncErrorKind::KeyDenied).then(|| Instant::now() + self.opts.timing.blocked);
        self.lock().blocked = Some(Blocked { error, until, generation });
    }

    pub(crate) fn cfg(&self) -> Option<SyncConfig> {
        self.lock().cfg.clone()
    }

    pub(crate) fn stopping(&self) -> bool {
        self.lock().stopping
    }

    pub(crate) fn connected(&self) -> Option<Connected> {
        guard(&self.connected).clone()
    }

    fn set_connected(&self, connected: Option<Connected>) {
        *guard(&self.connected) = connected;
    }

    /// Scan every meeting soon: one changed here.
    pub(crate) fn rescan_soon(&self) {
        self.lock().rescan = true;
        self.poke();
    }

    pub(crate) fn pull_hooks(&self) -> Option<Arc<dyn PullHooks>> {
        guard(&self.pull_hooks).clone()
    }

    pub(crate) fn set_pull_hooks(&self, hooks: Arc<dyn PullHooks>) {
        *guard(&self.pull_hooks) = Some(hooks);
        self.poke();
    }

    /// The configuration, the secret or the key changed: errors are forgotten.
    pub(crate) fn bump(&self) {
        let mut st = self.lock();
        st.generation += 1;
        st.blocked = None;
        st.failures = 0;
        st.listed = None;
        drop(st);
        self.poke();
    }

    pub(crate) fn poke(&self) {
        self.lock().wakes += 1;
        self.wake.notify_all();
    }

    /// Settings' state changed. Never call this while holding `state`.
    pub(crate) fn changed(&self) {
        let call = {
            let mut notify = guard(&self.notify);
            let due = notify.0.is_none_or(|at| at.elapsed() >= NOTIFY_EVERY);
            *notify = if due { (Some(Instant::now()), false) } else { (notify.0, true) };
            due
        };
        if call {
            (self.opts.on_change)();
        } else {
            self.poke();
        }
    }

    /// Passes on a change that came too soon; how long until it may go, when one waits.
    fn flush(&self) -> Option<Duration> {
        {
            let mut notify = guard(&self.notify);
            if !notify.1 {
                return None;
            }
            let since = notify.0.map_or(NOTIFY_EVERY, |at| at.elapsed());
            if since < NOTIFY_EVERY {
                return Some(NOTIFY_EVERY - since);
            }
            *notify = (Some(Instant::now()), false);
        }
        (self.opts.on_change)();
        None
    }

    /// The wake-up count, read before a round of work.
    pub(crate) fn wakes(&self) -> u64 {
        self.lock().wakes
    }

    /// Sleeps up to `d`, unless a wake-up came since `seen`. True when stopping.
    pub(crate) fn sleep(&self, d: Duration, seen: u64) -> bool {
        let st = self.lock();
        if st.stopping || st.wakes != seen {
            return st.stopping;
        }
        let (st, _) = self
            .wake
            .wait_timeout_while(st, d, |st| !st.stopping && st.wakes == seen)
            .unwrap_or_else(PoisonError::into_inner);
        st.stopping
    }

    /// Records a failure for Settings: the last error, and since when uploads fail.
    pub(crate) fn note_failure(&self, error: &SyncError) {
        let now = self.now();
        if let Err(e) = self.queue.note_error(now, error) {
            log::warn!("sync: can't note an error: {e}");
        }
        // A start in the future came from a clock that ran ahead and would hide the daily "sync is failing" notice.
        let since = self.queue.meta_u64("failing_since").ok().flatten();
        if since.is_none_or(|since| since > now) {
            let _ = self.queue.set_meta("failing_since", Some(&now.to_string()));
        }
        self.lock().last_error =
            Some(LastError { at: now, code: error.code().to_owned(), message: error.message.clone() });
    }

    /// The worker opened the key and the secret: an error that said it couldn't is over. Elsewhere one stays until a
    /// request succeeds.
    #[cfg(target_os = "macos")]
    fn note_key_opened(&self) {
        let stale = |code: &str| matches!(code, "key" | "key_denied" | "no_secret");
        let cleared = self.lock().last_error.take_if(|e| stale(&e.code)).is_some();
        let persisted_stale = self.queue.last_error().ok().flatten().is_some_and(|(_, code, _)| stale(&code));
        if cleared || persisted_stale {
            let _ = self.queue.set_meta("failing_since", None);
        }
    }

    /// A request succeeded: nothing fails any more.
    fn note_success(&self) {
        let mut st = self.lock();
        let changed = st.failures > 0 || st.last_error.is_some() || st.blocked.is_some();
        st.failures = 0;
        st.last_error = None;
        st.blocked = None;
        drop(st);
        let _ = self.queue.set_meta("failing_since", None);
        if changed {
            self.changed();
        }
    }

    /// The bucket and the key for restores and fetches, with the binding that tells whether sync still uses them.
    pub(crate) fn remote(&self) -> Result<(Remote, Binding), SyncError> {
        // Read together, before the key: any change from here on moves `place` on.
        let (cfg, place) = {
            let st = self.lock();
            (st.cfg.clone(), st.place)
        };
        let cfg = cfg.ok_or_else(|| SyncError::new(SyncErrorKind::Off, "Bucket sync is off."))?;
        let loaded = self.keys.load();
        self.note_key_read(loaded.as_ref().err());
        let key = loaded?.ok_or_else(|| SyncError::new(SyncErrorKind::Key, "Voice has no encryption key yet."))?;
        let secret = self
            .keys
            .secret()?
            .ok_or_else(|| SyncError::new(SyncErrorKind::NoSecret, "Save the secret access key first."))?;
        let timing = &self.opts.timing;
        let bucket = Bucket::new(&cfg, &secret, timing.connect_timeout, timing.request_timeout)?;
        let remote = Remote::new(bucket, key);
        let binding = Binding { place, target: cfg.target(), kid: remote.kid.clone() };
        Ok((remote, binding))
    }

    /// Err once Voice quits, or once `binding` no longer names the bucket and key sync uses (D10).
    pub(crate) fn still(&self, binding: &Binding) -> Result<(), SyncError> {
        let st = self.lock();
        if st.stopping {
            return Err(SyncError::new(SyncErrorKind::Local, "Voice is quitting."));
        }
        let cfg = st.cfg.as_ref().ok_or_else(|| SyncError::new(SyncErrorKind::Off, "Bucket sync is off."))?;
        if st.place == binding.place {
            return Ok(());
        }
        let message = if cfg.target() == binding.target {
            "Bucket sync was turned off, or the encryption key changed, while Voice read from the bucket."
        } else {
            "Bucket sync moved to another bucket, endpoint or folder."
        };
        Err(SyncError::new(SyncErrorKind::Off, message))
    }

    pub(crate) fn meeting_dir(&self, meeting: &str) -> PathBuf {
        self.opts.meetings_dir.join(meeting)
    }
}

/// The worker's connection, which the pull reads over ([`crate::pull`]), made for settings `generation`.
#[derive(Clone)]
pub(crate) struct Connected {
    pub(crate) generation: u64,
    pub(crate) remote: Arc<Remote>,
    pub(crate) binding: Binding,
}

/// What a restore or a fetch reads with: the bucket sync was on for and the key, when it started.
#[derive(Clone, Debug)]
pub(crate) struct Binding {
    /// [`State::place`] then.
    place: u64,
    /// [`SyncConfig::target`] of that bucket, endpoint and folder.
    pub(crate) target: String,
    pub(crate) kid: String,
}

impl Binding {
    pub(crate) fn place(&self) -> u64 {
        self.place
    }
}

/// A connection to the bucket with the key that opens it.
pub(crate) struct Remote {
    pub(crate) bucket: Bucket,
    pub(crate) key: MasterKey,
    pub(crate) kid: String,
    pub(crate) name_key: Zeroizing<[u8; 32]>,
}

impl Remote {
    pub(crate) fn new(bucket: Bucket, key: MasterKey) -> Remote {
        let kid = key.kid();
        let name_key = Zeroizing::new(key.name_key());
        Remote { bucket, key, kid, name_key }
    }
}

pub(crate) fn spawn(shared: Arc<Shared>) -> io::Result<()> {
    thread::Builder::new()
        .name("sync-worker".into())
        .spawn(move || {
            background_thread();
            while let Err(panic) = catch_unwind(AssertUnwindSafe(|| Worker::new(shared.clone()).run())) {
                log::error!("sync worker panicked: {}", panic_text(&panic));
                if shared.sleep(PANIC_PAUSE, shared.wakes()) {
                    break;
                }
            }
            shared.lock().worker_exited = true;
            shared.poke();
        })
        .map(drop)
}

pub(crate) fn panic_text(panic: &(dyn std::any::Any + Send)) -> String {
    let text = panic.downcast_ref::<&str>().copied().or_else(|| panic.downcast_ref::<String>().map(String::as_str));
    text.unwrap_or("unknown panic").to_owned()
}

/// Lets this thread's disk and CPU yield to everything else (D20). Does nothing off Windows and macOS.
pub(crate) fn background_thread() {
    #[cfg(windows)]
    {
        use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN};
        // SAFETY: GetCurrentThread returns a pseudo handle for this thread, valid for the call.
        let set = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) };
        if let Err(e) = set {
            log::debug!("sync: background mode refused: {e}");
        }
    }
    #[cfg(target_os = "macos")]
    {
        // Not BACKGROUND: that throttles disk access too, and an upload stalled on a read holds the connection open.
        // SAFETY: the call changes the quality of service of the calling thread and nothing else.
        let result = unsafe { libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_UTILITY, 0) };
        if result != 0 {
            log::debug!("sync: the system refused a lower quality of service: {result}");
        }
    }
}

/// What the worker does next: go on at once, or wait this long.
enum Next {
    Go,
    Wait(Duration),
}

impl Next {
    /// Go on after `done`, or log its error and wait a tick.
    fn after(done: Result<(), SyncError>) -> Next {
        if let Err(e) = done {
            log::warn!("sync: {e}");
            return Next::Wait(TICK);
        }
        Next::Go
    }
}

/// Marks a read of the key and the secret: `sync.state` is `unlocking` until it drops, shown after [`UNLOCK_NOTICE`].
struct Unlocking<'a>(&'a Arc<Shared>);

impl<'a> Unlocking<'a> {
    fn start(shared: &'a Arc<Shared>) -> Unlocking<'a> {
        shared.lock().unlocking = true;
        let weak = Arc::downgrade(shared);
        let notice = thread::Builder::new().name("sync-unlock-notice".into()).spawn(move || {
            thread::sleep(UNLOCK_NOTICE);
            if let Some(shared) = weak.upgrade() {
                // The `if` condition drops the guard before `changed` runs.
                if shared.lock().unlocking {
                    shared.changed();
                }
            }
        });
        if let Err(e) = notice {
            log::debug!("sync: no notice of a slow key read: {e}");
        }
        Unlocking(shared)
    }
}

impl Drop for Unlocking<'_> {
    fn drop(&mut self) {
        self.0.lock().unlocking = false;
    }
}

/// The key and the secret a connect uses, read before the worker takes `busy`.
struct Unlocked {
    /// The generation they were read for; a connect for a later one reads them again.
    generation: u64,
    key: Result<MasterKey, SyncError>,
    /// Read only once the key opened, so a refused key brings no second keychain dialog.
    secret: Result<Option<Zeroizing<String>>, SyncError>,
}

/// The worker's own state for one run of its loop. A panic throws it away; the queue keeps everything that matters.
struct Worker {
    shared: Arc<Shared>,
    /// The generation the key, the secret and the bucket below belong to.
    generation: Option<u64>,
    cfg: Option<SyncConfig>,
    remote: Option<Arc<Remote>>,
    /// The last connection until the next connect, which cancels the uploads a change of bucket left open there.
    previous: Option<Arc<Remote>>,
    scanned_live: Option<Instant>,
    scanned_all: Option<Instant>,
    /// The live lane's token bucket in bytes, never above 0: one request may go into debt, the next waits (2.9).
    tokens: f64,
    refilled: Instant,
    /// Multipart rows whose parts this run checked with ListParts.
    listed: HashSet<i64>,
    /// After three failures in a row the whole worker waits until then, on the monotonic clock.
    wait_until: Option<Instant>,
    /// When bucket retention may run again after a failure.
    prune_retry: Option<Instant>,
    staged: AtomicU64,
    /// Meetings whose last scan couldn't queue a file (held open, say): not synced, so retention keeps their media.
    /// Every run starts with a full scan, which fills this before any manifest goes up.
    unread: HashSet<String>,
}

/// What became of one file a scan found.
#[derive(Debug, PartialEq, Eq)]
enum Queued {
    Added,
    /// Its row is there already.
    Known,
    /// It couldn't be read or changed while it was read: the next scan tries again.
    NotNow,
}

impl Worker {
    fn new(shared: Arc<Shared>) -> Worker {
        Worker {
            shared,
            generation: None,
            cfg: None,
            remote: None,
            previous: None,
            scanned_live: None,
            scanned_all: None,
            tokens: 0.0,
            refilled: Instant::now(),
            listed: HashSet::new(),
            wait_until: None,
            prune_retry: None,
            staged: AtomicU64::new(0),
            unread: HashSet::new(),
        }
    }

    fn run(&mut self) {
        let shared = self.shared.clone();
        while !shared.stopping() {
            let seen = shared.wakes();
            let pending = shared.flush();
            let unlocked = self.unlock();
            let next = {
                let _busy = shared.busy();
                match self.prepare(unlocked) {
                    Next::Go => {
                        self.maintain();
                        self.step()
                    }
                    wait => wait,
                }
            };
            if let Next::Wait(d) = next {
                if shared.sleep(d.min(TICK).min(pending.unwrap_or(TICK)), seen) {
                    return;
                }
            }
        }
    }

    /// Reads the key and the secret outside `busy` when a connect is due: on macOS a read waits for the keychain
    /// dialog, which a deletion, a key import or a restore must not. Elsewhere the connect reads them under `busy`.
    fn unlock(&self) -> Option<Unlocked> {
        if !cfg!(target_os = "macos") {
            return None;
        }
        let shared = &self.shared;
        let (on, generation, blocked) = {
            let st = shared.lock();
            (st.cfg.is_some(), st.generation, st.blocked.as_ref().map(|b| (b.generation, b.until)))
        };
        let connected = self.generation == Some(generation) && self.remote.is_some();
        let waits = |until: Option<Instant>| until.is_none_or(|until| until > Instant::now());
        if !on || connected || blocked.is_some_and(|(blocked, until)| blocked == generation && waits(until)) {
            return None;
        }
        let _unlocking = Unlocking::start(shared);
        let key = shared.key_or_create(shared.now()).map(|(key, _)| key);
        let secret = if key.is_ok() { shared.keys.secret() } else { Ok(None) };
        Some(Unlocked { generation, key, secret })
    }

    /// Loads the configuration, the key, the secret and the bucket when they changed; whether uploads may go.
    fn prepare(&mut self, unlocked: Option<Unlocked>) -> Next {
        let shared = self.shared.clone();
        let (cfg, generation, blocked, place) = {
            let st = shared.lock();
            (st.cfg.clone(), st.generation, st.blocked.clone(), st.place)
        };
        let Some(cfg) = cfg else {
            if self.cfg.take().is_some() {
                self.keep_previous();
                self.generation = None;
                shared.changed();
            }
            return Next::Wait(TICK);
        };
        let now = shared.now();
        if let Some(blocked) = &blocked {
            let left = blocked.until.map(|until| until.saturating_duration_since(Instant::now()));
            if blocked.generation == generation && left.is_none_or(|left| !left.is_zero()) {
                return Next::Wait(left.unwrap_or(TICK));
            }
            shared.lock().blocked.take_if(|b| b.generation == blocked.generation);
        }
        if self.generation == Some(generation) && self.remote.is_some() {
            return Next::Go;
        }
        // On macOS `unlock` reads the key and the secret for this generation first; elsewhere the connect does.
        let unlocked = unlocked.filter(|u| u.generation == generation);
        if unlocked.is_none() && cfg!(target_os = "macos") {
            return Next::Wait(Duration::ZERO);
        }
        self.keep_previous();
        self.listed.clear();
        self.wait_until = None;
        // Retries that a clock running ahead scheduled for later than any backoff can.
        self.reschedule_ahead(now);
        match self.connect(&cfg, now, unlocked) {
            Ok((remote, left_open)) => {
                self.cancel_left_open(left_open);
                let remote = Arc::new(remote);
                let binding = Binding { place, target: cfg.target(), kid: remote.kid.clone() };
                shared.set_connected(Some(Connected { generation, binding, remote: remote.clone() }));
                self.remote = Some(remote);
                self.cfg = Some(cfg);
                self.generation = Some(generation);
                #[cfg(target_os = "macos")]
                shared.note_key_opened();
                shared.lock().rescan = true;
                shared.changed();
                Next::Go
            }
            Err(error) => {
                log::warn!("sync: can't start uploading: {error}");
                shared.note_failure(&error);
                shared.block(error, generation);
                self.generation = Some(generation);
                shared.changed();
                Next::Wait(TICK)
            }
        }
    }

    /// The bucket and the key, and the multipart uploads a change of bucket left open in the old one.
    fn connect(
        &self,
        cfg: &SyncConfig,
        now: u64,
        unlocked: Option<Unlocked>,
    ) -> Result<(Remote, Vec<(String, String)>), SyncError> {
        let shared = &self.shared;
        let (key, secret) = match unlocked {
            Some(unlocked) => (unlocked.key?, Some(unlocked.secret)),
            None => (shared.key_or_create(now)?.0, None),
        };
        if shared.queue.adopt_kid(&key.kid())? {
            log::info!("sync: the encryption key changed; the queue starts again");
        }
        let secret = secret.unwrap_or_else(|| shared.keys.secret())?;
        let secret =
            secret.ok_or_else(|| SyncError::new(SyncErrorKind::NoSecret, "Save the secret access key first."))?;
        let timing = &shared.opts.timing;
        let bucket = Bucket::new(cfg, &secret, timing.connect_timeout, timing.request_timeout)?;
        let target = cfg.target();
        let left_open = shared.queue.adopt_target(&target)?;
        if left_open.is_some() {
            log::info!(
                "sync: the bucket, its endpoint or the folder changed; everything still on this computer goes up again"
            );
        }
        shared.lock().target = Some(target);
        Ok((Remote::new(bucket, key), left_open.unwrap_or_default()))
    }

    /// The connection Voice stops using, so a change of bucket can still cancel the uploads it left open there.
    fn keep_previous(&mut self) {
        self.shared.set_connected(None);
        if let Some(remote) = self.remote.take() {
            self.previous = Some(remote);
        }
    }

    /// Cancels the uploads a change of bucket left open there, so they don't keep taking space; best effort.
    fn cancel_left_open(&mut self, left_open: Vec<(String, String)>) {
        let previous = self.previous.take();
        if left_open.is_empty() {
            return;
        }
        let Some(old) = previous else {
            log::info!("sync: {} uploads stay open in the old bucket until it expires them", left_open.len());
            return;
        };
        for (object, upload_id) in left_open {
            if self.shared.stopping() {
                return;
            }
            if let Err(e) = old.bucket.abort_multipart(&object, &upload_id) {
                log::info!("sync: can't cancel an upload in the old bucket: {e}");
            }
        }
    }

    /// Scans, manifests, the index, bucket retention and tidying, each when it is due.
    fn maintain(&mut self) {
        let shared = self.shared.clone();
        let timing = &shared.opts.timing;
        let (nudged, rescan) = {
            let mut st = shared.lock();
            (std::mem::take(&mut st.nudged), std::mem::take(&mut st.rescan))
        };
        let all_due = rescan || self.scanned_all.is_none_or(|at| at.elapsed() >= timing.scan_all);
        let live_due = nudged || self.scanned_live.is_none_or(|at| at.elapsed() >= timing.scan_live);
        if all_due || live_due {
            let before = shared.queue.waiting().ok();
            if let Err(e) = self.scan(all_due) {
                log::warn!("sync: scan failed: {e}");
            }
            self.scanned_live = Some(Instant::now());
            if all_due {
                self.scanned_all = Some(Instant::now());
                self.tidy();
            }
            if shared.queue.waiting().ok() != before {
                shared.changed();
            }
        }
        if let Err(e) = self.manifests() {
            log::warn!("sync: can't make a manifest: {e}");
        }
        if let Err(e) = self.index() {
            log::warn!("sync: can't make the index: {e}");
        }
        if !shared.queue.any_live().unwrap_or(true) {
            self.prune();
            self.count_remote();
        }
    }

    /// Looks at the meeting folders: every one with `all`, else those that record or haven't synced and new ones.
    fn scan(&mut self, all: bool) -> Result<(), SyncError> {
        let shared = self.shared.clone();
        let now = shared.now();
        let rows: HashMap<String, MeetingRow> =
            shared.queue.meetings()?.into_iter().map(|m| (m.id.clone(), m)).collect();
        let enabled_at = shared.queue.meta_u64("enabled_at")?.unwrap_or(0);
        let library = &shared.opts.meetings_dir;
        let mut present = HashSet::new();
        for dir in meeting_dirs(library) {
            let id = dir.id().as_str().to_owned();
            present.insert(id.clone());
            let row = rows.get(&id);
            // Explicit deletion survives a full rescan, also before the engine renames the folder out of the library.
            if row.is_some_and(|r| r.phase == "forgotten") {
                continue;
            }
            // Newer text from the bucket, version not noted yet, isn't this computer's change to send back.
            if crate::pull::pending_install(library, &id) {
                let target = shared.lock().target.clone();
                let kid = shared.queue.meta("kid").ok().flatten();
                if !crate::pull::release_elsewhere(library, &id, target.as_deref(), kid.as_deref()) {
                    continue;
                }
            }
            // What Rukoo owns of a meeting changes long after it synced: a new copy doesn't wait for the full scan.
            if !all
                && row.is_some_and(|r| matches!(r.phase.as_str(), "synced" | "restored" | "forgotten"))
                && !self.data_changed(&dir, &id)
            {
                continue;
            }
            if shared.stopping() {
                return Ok(());
            }
            if let Err(e) = self.scan_meeting(&dir, enabled_at, now) {
                log::warn!("sync: can't scan a meeting: {e}");
            }
        }
        // A meeting whose folder went can't be live any more.
        for row in rows.values() {
            if row.phase == "live" && !present.contains(&row.id) {
                shared.queue.set_phase(&row.id, "after")?;
            }
        }
        Ok(())
    }

    /// Whether the meeting's copy of what Rukoo owns isn't the one its newest row describes.
    fn data_changed(&self, dir: &MeetingDir, id: &str) -> bool {
        let Some(mtime) = scan::modified_ms(&dir.path().join(crate::pull::DATA_FILE)) else { return false };
        !matches!(
            self.shared.queue.known(id, crate::pull::DATA_FILE),
            Ok(Some((_, Some(known), _))) if known == mtime
        )
    }

    fn scan_meeting(&mut self, dir: &MeetingDir, enabled_at: u64, now: u64) -> Result<(), SyncError> {
        let shared = self.shared.clone();
        let Some(remote) = &self.remote else { return Ok(()) };
        let Ok(file) = dir.meeting() else { return Ok(()) };
        let id = dir.id().as_str();
        let mhash = names::meeting_hash(&remote.name_key, id);
        shared.queue.ensure_meeting(id, &mhash, &file.title, file.created_at)?;
        let before = shared.queue.meeting(id)?;
        let backfill = file.created_at < enabled_at;
        let scan::Scan { live, found, unreadable: mut unread } = scan::scan(dir, shared.opts.screen.as_ref(), backfill);
        let outcome = if live { None } else { transcript::stored_outcome(dir.path()) };
        let state = match (&outcome, live) {
            (_, true) => "live",
            (Some(o), _) if o.state == MeetingState::Done => "done",
            (Some(o), _) if o.state == MeetingState::Failed => "failed",
            _ => "processing",
        };
        let done_at = outcome.as_ref().and_then(|o| match o.state {
            MeetingState::Done => o.done_at.or(Some(o.ended_at)),
            MeetingState::Failed => Some(o.ended_at),
            _ => None,
        });
        let duration_ms = if live { None } else { Some(History::from_lines(&dir.timeline()).latest_t) };
        let media_expired =
            before.as_ref().is_some_and(|m| m.media_removed_at.is_some()) || self.media_expired(done_at, now);
        for found in &found {
            if media_expired && MEDIA_KINDS.contains(&found.kind) {
                continue;
            }
            if shared.stopping() {
                return Ok(());
            }
            match self.add_file(dir, &mhash, found, now) {
                Ok(Queued::Added | Queued::Known) => {}
                Ok(Queued::NotNow) => unread = true,
                Err(e) => {
                    log::warn!("sync: can't queue a file: {e}");
                    unread = true;
                }
            }
        }
        if !unread {
            self.unread.remove(id);
        } else if self.unread.insert(id.to_owned()) {
            log::info!("sync: a file of a meeting can't be read now; its media stays held");
        }
        // A meeting that became done needs a manifest that says so.
        if before.as_ref().is_some_and(|b| b.state != state) {
            shared.queue.set_manifest_dirty(id)?;
        }
        let after = shared.queue.meeting(id)?;
        let waiting = shared.queue.meeting_waiting(id, true)?;
        // Synced only once every file the scan found has its row: one it couldn't read has none.
        let complete = !live
            && !unread
            && matches!(state, "done" | "failed")
            && !waiting
            && after.as_ref().is_some_and(|m| !m.manifest_dirty && m.uploaded_gen > 0);
        let restored = before.as_ref().is_some_and(|m| m.phase == "restored");
        let phase = match (live, complete, restored) {
            (true, _, _) => "live",
            (false, true, true) => "restored",
            (false, true, false) => "synced",
            (false, false, _) => "after",
        };
        shared.queue.set_progress(id, &Progress { phase, state, duration_ms, done_at }, now)
    }

    /// Whether bucket retention removes media of a meeting done at `done_at`.
    fn media_expired(&self, done_at: Option<u64>, now: u64) -> bool {
        let days = match self.cfg.as_ref().map(|c| c.retention) {
            Some(BucketRetention::Days365) => 365,
            Some(BucketRetention::Days90) => 90,
            _ => return false,
        };
        done_at.is_some_and(|at| at.saturating_add(days * DAY_MS) <= now)
    }

    /// Queues a found file when it is new or changed.
    fn add_file(&self, dir: &MeetingDir, mhash: &str, found: &Found, now: u64) -> Result<Queued, SyncError> {
        let id = dir.id().as_str();
        let known = self.shared.queue.known(id, &found.path)?;
        if found.kind == "transcript" {
            if known.as_ref().is_some_and(|k| k.1 == Some(found.mtime)) {
                return Ok(Queued::Known);
            }
            return self.add_transcript(dir, mhash, found, known.map(|k| k.2), now);
        }
        if known.as_ref().is_some_and(|k| k.0 == found.size && k.1 == Some(found.mtime)) {
            return Ok(Queued::Known);
        }
        // Another program holds it open, for instance, or it changed while it was read: the next scan tries again.
        let read = sha256_file(&dir.path().join(&found.path));
        let Some((sha, _)) = read.ok().filter(|(_, len)| *len == found.size) else { return Ok(Queued::NotNow) };
        if known.as_ref().is_some_and(|k| k.2 == sha) {
            self.shared.queue.set_mtime(id, &found.path, &sha, found.mtime)?;
            return Ok(Queued::Known);
        }
        let added = self.insert(id, mhash, found, found.size, sha, None, now)?;
        Ok(if added { Queued::Added } else { Queued::Known })
    }

    /// `transcript.db` goes up as a `VACUUM INTO` snapshot in `staging/`: a WAL database can't be copied as a file.
    fn add_transcript(
        &self,
        dir: &MeetingDir,
        mhash: &str,
        found: &Found,
        known_sha: Option<String>,
        now: u64,
    ) -> Result<Queued, SyncError> {
        let shared = &self.shared;
        let id = dir.id().as_str();
        if folder_size(&shared.staging) > STAGING_MAX || !(shared.opts.reserve)(found.size) {
            log::info!("sync: no room for a transcript snapshot now");
            return Ok(Queued::NotNow);
        }
        fs::create_dir_all(&shared.staging).map_err(|e| local("Voice can't make its staging folder", &e))?;
        let n = self.staged.fetch_add(1, Ordering::Relaxed);
        let staged = shared.staging.join(format!("{id}-transcript-{now}-{n}.db"));
        let discard = |e: SyncError| {
            let _ = fs::remove_file(&staged);
            e
        };
        let unchanged = |sha: &str| {
            let _ = fs::remove_file(&staged);
            shared.queue.set_mtime(id, &found.path, sha, found.mtime).map(|()| Queued::Known)
        };
        snapshot(&dir.path().join(transcript::FILE_NAME), &staged).map_err(discard)?;
        let (sha, size) =
            sha256_file(&staged).map_err(|e| discard(local("Voice can't read a transcript snapshot", &e)))?;
        if known_sha.as_deref() == Some(sha.as_str()) {
            return unchanged(&sha);
        }
        // The same transcript in other bytes, from following a pulled meeting: uploading it would bounce it back.
        let digest = crate::digest::transcript_digest(&staged).map_err(discard)?;
        if let Some(known_sha) = known_sha.as_deref() {
            if shared.queue.transcript_digest(id, known_sha)?.as_deref() == Some(digest.as_str()) {
                return unchanged(known_sha);
            }
        }
        if !self.insert(id, mhash, found, size, sha.clone(), Some(staged.clone()), now)? {
            let _ = fs::remove_file(&staged);
            return Ok(Queued::Known);
        }
        shared.queue.set_transcript_digest(id, &sha, &digest)?;
        Ok(Queued::Added)
    }

    /// One new row for a found file.
    #[allow(clippy::too_many_arguments)]
    fn insert(
        &self,
        meeting: &str,
        mhash: &str,
        found: &Found,
        size: u64,
        sha: String,
        source: Option<PathBuf>,
        now: u64,
    ) -> Result<bool, SyncError> {
        let Some(remote) = &self.remote else { return Ok(false) };
        let object = if found.kind == "data" {
            // One object per data folder that every version replaces, read by the other computers.
            let writer = names::writer_hash(&remote.name_key, &self.shared.queue.writer());
            names::data_object(&remote.kid, mhash, &writer)
        } else {
            names::file_object(&remote.kid, mhash, &remote.name_key, meeting, &found.path, &sha)
        };
        let row = NewRow {
            meeting: meeting.to_owned(),
            path: found.path.clone(),
            kind: found.kind.to_owned(),
            lane: found.lane,
            size,
            mtime: Some(found.mtime),
            sha256: sha,
            object,
            source,
            track: found.track.clone(),
            seq: found.seq,
            t: found.t,
            samples: found.samples,
            created_at: now,
            ..NewRow::default()
        };
        self.add_row(remote, row)
    }

    /// Queues `row` with a fresh header; older versions of its file that still wait go `gone` with their staged copies.
    fn add_row(&self, remote: &Remote, mut row: NewRow) -> Result<bool, SyncError> {
        row.header = Sealer::new(&remote.key, &row.object, row.size)?.0.to_bytes().to_vec();
        let added = self.shared.queue.insert(&row)?;
        if added {
            for source in self.shared.queue.supersede(&row.meeting, &row.path)? {
                let _ = fs::remove_file(source);
            }
        }
        Ok(added)
    }

    /// Makes the due manifests (2.8): live every `manifest_live` after an upload; after it once its rows are done.
    fn manifests(&mut self) -> Result<(), SyncError> {
        let shared = self.shared.clone();
        let Some(remote) = &self.remote else { return Ok(()) };
        let now = shared.now();
        let enabled_at = shared.queue.meta_u64("enabled_at")?.unwrap_or(0);
        let live_every = millis(shared.opts.timing.manifest_live);
        for m in shared.queue.dirty_meetings()? {
            let live = m.phase == "live";
            // A stamp from a clock that ran ahead doesn't hold the live manifest off: it would miss new segments.
            let recent = m.manifest_at > 0 && m.manifest_at <= now && now - m.manifest_at < live_every;
            if (live && recent) || (!live && shared.queue.meeting_waiting(&m.id, false)?) {
                continue;
            }
            if shared.queue.manifest_rows(&m.id)?.is_empty() {
                // Nothing of it reached the bucket: the first upload marks it again.
                shared.queue.clear_manifest_dirty(&m.id)?;
                continue;
            }
            let state = if m.state.is_empty() { "processing" } else { m.state.as_str() };
            let manifest = manifest_for(&shared.queue, &m.id, state, now)?;
            if manifest.files.is_empty() {
                continue;
            }
            let text = serde_json::to_vec(&manifest)
                .map_err(|e| SyncError::new(SyncErrorKind::Local, format!("Voice can't write a manifest: {e}")))?;
            // Lane 0 live, 1 after, 2 backfill.
            let lane = if live { 0 } else { 1 + u8::from(m.created_at < enabled_at) };
            let object = names::manifest_object(&remote.kid, &m.mhash);
            let name = format!("{}-manifest-{}.json", m.id, manifest.gen);
            self.stage(&m.id, "manifest", lane, &text, object, Some(manifest.gen), &name, now)?;
            // Only now that its row waits: something is pending at every moment in between.
            shared.queue.clear_manifest_dirty(&m.id)?;
        }
        Ok(())
    }

    /// Makes the index once `index_debounce` passed after the last manifest went up.
    fn index(&mut self) -> Result<(), SyncError> {
        let shared = self.shared.clone();
        let Some(remote) = &self.remote else { return Ok(()) };
        let now = shared.now();
        let Some(due) = shared.queue.meta_u64("index_due")? else { return Ok(()) };
        // Due further ahead than the debounce: stamped by a clock that ran ahead. The index goes now instead.
        if now < due && due - now <= millis(shared.opts.timing.index_debounce) {
            return Ok(());
        }
        let meetings: Vec<IndexEntry> = shared
            .queue
            .meetings()?
            .into_iter()
            .filter(|m| m.uploaded_gen > 0)
            .map(|m| {
                let deleted = m.phase == "forgotten";
                let mid = shared.queue.manifest_id(&m.id).ok().flatten();
                let data = shared.queue.in_bucket(&m.id, crate::pull::DATA_FILE).ok().flatten().map(|r| r.sha256);
                IndexEntry {
                    id: m.id,
                    m: m.mhash,
                    title: m.title,
                    created_at: m.created_at,
                    duration_ms: m.duration_ms,
                    state: if m.state.is_empty() { "processing".into() } else { m.state },
                    // A deletion outranks the version this computer knew.
                    gen: m.uploaded_gen + u64::from(deleted),
                    media_removed_at: m.media_removed_at,
                    deleted,
                    mid,
                    data,
                }
            })
            .collect();
        if meetings.is_empty() {
            return shared.queue.set_meta("index_due", None);
        }
        let object = names::index_object(&remote.kid, &remote.name_key, &shared.queue.writer());
        let writer = object.rsplit('/').next().unwrap_or_default().to_owned();
        let index = Index { v: crate::manifest::VERSION, writer, updated_at: now, meetings };
        let text = serde_json::to_vec(&index)
            .map_err(|e| SyncError::new(SyncErrorKind::Local, format!("Voice can't write the index: {e}")))?;
        let name = format!("index-{now}-{}.json", self.staged.fetch_add(1, Ordering::Relaxed));
        self.stage("", "index", 1, &text, object, None, &name, now)?;
        shared.queue.set_meta("index_due", None)
    }

    /// Writes `text` to `staging/<name>` and queues it with `kind` as its kind and path.
    #[allow(clippy::too_many_arguments)]
    fn stage(
        &self,
        meeting: &str,
        kind: &'static str,
        lane: u8,
        text: &[u8],
        object: String,
        seq: Option<u64>,
        name: &str,
        now: u64,
    ) -> Result<(), SyncError> {
        let Some(remote) = &self.remote else { return Ok(()) };
        let staging = &self.shared.staging;
        fs::create_dir_all(staging).map_err(|e| local("Voice can't make its staging folder", &e))?;
        let staged = staging.join(name);
        fs::write(&staged, text).map_err(|e| local("Voice can't stage a file", &e))?;
        let row = NewRow {
            meeting: meeting.to_owned(),
            path: kind.to_owned(),
            kind: kind.to_owned(),
            lane,
            size: text.len() as u64,
            sha256: sha256_hex(text),
            object,
            source: Some(staged.clone()),
            seq,
            created_at: now,
            ..NewRow::default()
        };
        if !self.add_row(remote, row)? {
            let _ = fs::remove_file(&staged);
        }
        Ok(())
    }

    /// Bucket retention, once per `prune_every` (2.10).
    fn prune(&mut self) {
        let shared = self.shared.clone();
        let (Some(cfg), Some(remote)) = (&self.cfg, &self.remote) else { return };
        let now = shared.now();
        if self.prune_retry.is_some_and(|at| Instant::now() < at) {
            return;
        }
        let last = shared.queue.meta_u64("pruned_at").ok().flatten().unwrap_or(0);
        // A run stamped by a clock that ran ahead doesn't hold the next one off until the clock catches up.
        if last <= now && now - last < millis(shared.opts.timing.prune_every) {
            return;
        }
        match crate::prune::bucket_retention(&shared, remote, cfg.retention, now) {
            Ok(n) => {
                if n > 0 {
                    log::info!("sync: bucket retention removed the media of {n} meetings");
                    shared.changed();
                }
                let _ = shared.queue.set_meta("pruned_at", Some(&now.to_string()));
            }
            Err(e) => {
                log::warn!("sync: bucket retention failed: {e}");
                self.prune_retry = Some(Instant::now() + PRUNE_RETRY);
            }
        }
    }

    /// Counts the bucket's meetings that aren't on this computer, once per configuration.
    fn count_remote(&mut self) {
        let shared = self.shared.clone();
        let Some(remote) = &self.remote else { return };
        let generation = self.generation;
        {
            let st = shared.lock();
            if st.listed == generation || st.restoring {
                return;
            }
        }
        // Only while the configuration, the secret and the key the worker connected with hold.
        let check = || {
            let st = shared.lock();
            if st.stopping || Some(st.generation) != generation {
                return Err(SyncError::new(SyncErrorKind::Off, "Bucket sync changed."));
            }
            Ok(())
        };
        match crate::restore::list_remote(&shared, remote, &check) {
            Ok(meetings) => {
                let mut st = shared.lock();
                st.listed = generation;
                if matches!(st.restore.state, "idle" | "available") {
                    st.restore.state = "available";
                    st.restore.available = u32::try_from(meetings.len()).unwrap_or(u32::MAX);
                }
                drop(st);
                shared.changed();
            }
            Err(e) => {
                log::info!("sync: can't list the bucket's meetings now: {e}");
                shared.lock().listed = generation;
            }
        }
    }

    /// Makes rows due now whose retry lies beyond any backoff: a wall clock that ran ahead scheduled them.
    fn reschedule_ahead(&self, now: u64) {
        let horizon = millis(self.shared.opts.timing.backoff_max).saturating_mul(2);
        match self.shared.queue.reschedule_ahead(now, horizon) {
            Ok(0) => {}
            Ok(n) => log::info!("sync: {n} retries lay further ahead than any backoff; due now"),
            Err(e) => log::warn!("sync: {e}"),
        }
    }

    /// Aborts uploads nothing will finish, drops rows nobody needs and staged files no row names.
    fn tidy(&mut self) {
        let shared = self.shared.clone();
        self.reschedule_ahead(shared.now());
        if let Some(remote) = &self.remote {
            for (id, object, upload_id) in shared.queue.dangling_uploads().unwrap_or_default() {
                match remote.bucket.abort_multipart(&object, &upload_id) {
                    Err(e) if !matches!(e.kind, SyncErrorKind::NoSuchUpload | SyncErrorKind::NotFound) => {
                        log::info!("sync: can't abort an upload now: {e}");
                    }
                    _ => {
                        let _ = shared.queue.clear_upload(id);
                    }
                }
            }
        }
        if let Err(e) = shared.queue.tidy() {
            log::warn!("sync: can't tidy the queue: {e}");
        }
        let Ok(needed) = shared.queue.staged() else { return };
        let needed: HashSet<PathBuf> = needed.into_iter().collect();
        let staged = fs::read_dir(&shared.staging).into_iter().flatten().filter_map(Result::ok).map(|e| e.path());
        for path in staged.filter(|path| !needed.contains(path)) {
            let _ = fs::remove_file(&path);
        }
    }

    fn step(&mut self) -> Next {
        let shared = self.shared.clone();
        let now = shared.now();
        if let Some(until) = self.wait_until {
            let left = until.saturating_duration_since(Instant::now());
            if !left.is_zero() {
                return Next::Wait(left);
            }
            self.wait_until = None;
        }
        let live = match shared.queue.any_live() {
            Ok(live) => live,
            Err(e) => {
                log::warn!("sync: can't read the queue: {e}");
                return Next::Wait(TICK);
            }
        };
        if !live {
            self.tokens = 0.0;
        }
        let row = match shared.queue.next(now, live) {
            Ok(Some(row)) => row,
            Ok(None) => {
                let due = shared.queue.next_due(live).ok().flatten();
                let until = due.map_or(TICK, |at| Duration::from_millis(at.saturating_sub(now).max(1)));
                return Next::Wait(until.min(shared.opts.timing.scan_live));
            }
            Err(e) => {
                log::warn!("sync: can't read the queue: {e}");
                return Next::Wait(TICK);
            }
        };
        match self.upload(&row, live, now) {
            Ok(next) => next,
            Err(e) => self.failed(&row, e),
        }
    }

    /// The token bucket of the live lane: how long to wait before the next request, if at all.
    fn throttle(&mut self, live: bool) -> Option<Duration> {
        if !live {
            return None;
        }
        let rate = self.shared.opts.timing.live_rate.max(1) as f64;
        self.tokens = (self.tokens + self.refilled.elapsed().as_secs_f64() * rate).min(0.0);
        self.refilled = Instant::now();
        (self.tokens < 0.0).then(|| Duration::from_secs_f64(-self.tokens / rate).max(Duration::from_millis(1)))
    }

    fn spend(&mut self, live: bool, bytes: u64) {
        if live {
            self.tokens -= bytes as f64;
        }
    }

    fn upload(&mut self, row: &Row, live: bool, now: u64) -> Result<Next, SyncError> {
        let shared = self.shared.clone();
        let source = row.source.clone().unwrap_or_else(|| shared.meeting_dir(&row.meeting).join(&row.path));
        let size = match fs::metadata(&source) {
            Ok(meta) => meta.len(),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return self.gone(row, "its file is gone"),
            Err(e) => return Err(read_error(e)),
        };
        if size != row.size {
            return self.gone(row, "its file changed");
        }
        let Some(remote) = &self.remote else { return Ok(Next::Wait(TICK)) };
        let header = match row.header.as_deref().map(Header::parse) {
            Some(Ok(header)) if header.plain_len() == row.size => header,
            _ => return self.gone(row, "its header is unusable"),
        };
        let Ok(sealer) = Sealer::open(&remote.key, &row.object, &header) else {
            return self.gone(row, "its header doesn't open with this key");
        };
        let total = cipher_len(row.size);
        if total > shared.opts.timing.single_max {
            return self.multipart(row, &source, &header, &sealer, total, live, now);
        }
        if let Some(wait) = self.throttle(live) {
            return Ok(Next::Wait(wait));
        }
        let plain = fs::read(&source).map_err(read_error)?;
        if plain.len() as u64 != row.size || sha256_hex(&plain) != row.sha256 {
            return self.gone(row, "its file changed");
        }
        let body = sealer.read_cipher(&header, &mut Cursor::new(&plain), 0, to_usize(total))?;
        self.spend(live, total);
        self.remote.as_ref().expect("checked above").bucket.put(&row.object, &body)?;
        self.finished(row, Some(&plain), now)?;
        Ok(Next::Go)
    }

    #[allow(clippy::too_many_arguments)]
    fn multipart(
        &mut self,
        row: &Row,
        source: &Path,
        header: &Header,
        sealer: &Sealer,
        total: u64,
        live: bool,
        now: u64,
    ) -> Result<Next, SyncError> {
        let shared = self.shared.clone();
        let part_size = row.part_size.unwrap_or(shared.opts.timing.part_size).max(1);
        let count = total.div_ceil(part_size);
        // Before an upload starts or resumes in this run, the file must still have the row's bytes.
        if (row.upload_id.is_none() || !self.listed.contains(&row.id)) && !self.unchanged(row, source)? {
            return self.gone(row, "its file changed");
        }
        let Some(upload_id) = row.upload_id.clone() else {
            let upload_id = self.remote.as_ref().expect("connected").bucket.create_multipart(&row.object)?;
            shared.queue.set_upload(row.id, Some(&upload_id), Some(part_size))?;
            shared.queue.replace_parts(row.id, &[])?;
            self.listed.insert(row.id);
            return Ok(Next::Go);
        };
        if !self.listed.contains(&row.id) {
            let found = self.remote.as_ref().expect("connected").bucket.list_parts(&row.object, &upload_id)?;
            let keep: Vec<_> = found
                .into_iter()
                .filter(|p| {
                    let n = u64::from(p.number);
                    n >= 1 && n <= count && p.size == part_len(total, part_size, n)
                })
                .collect();
            shared.queue.replace_parts(row.id, &keep)?;
            self.listed.insert(row.id);
            return Ok(Next::Go);
        }
        let mut have = shared.queue.parts(row.id)?;
        let Some(n) = (1..=count).find(|n| !have.iter().any(|p| u64::from(p.number) == *n)) else {
            have.sort_by_key(|p| p.number);
            let etags: Vec<String> = have.into_iter().map(|p| p.etag).collect();
            self.remote.as_ref().expect("connected").bucket.complete_multipart(&row.object, &upload_id, &etags)?;
            self.listed.remove(&row.id);
            self.finished(row, None, now)?;
            return Ok(Next::Go);
        };
        let number = u16::try_from(n)
            .map_err(|_| SyncError::new(SyncErrorKind::Local, "The file needs more than 65,535 parts."))?;
        let len = part_len(total, part_size, n);
        if let Some(wait) = self.throttle(live) {
            return Ok(Next::Wait(wait));
        }
        let mut file = File::open(source).map_err(read_error)?;
        let body = sealer.read_cipher(header, &mut file, (n - 1) * part_size, to_usize(len))?;
        self.spend(live, len);
        let remote = self.remote.as_ref().expect("connected");
        let etag = remote.bucket.upload_part(&row.object, &upload_id, number, &body)?;
        shared.queue.part_done(row.id, number, &etag, len)?;
        shared.note_success();
        Ok(Next::Go)
    }

    /// Whether a file about to go up in parts still has its row's bytes: SHA-256 under 64 MiB, else the size checked.
    fn unchanged(&self, row: &Row, source: &Path) -> Result<bool, SyncError> {
        if row.size >= REHASH_MAX {
            return Ok(true);
        }
        let (sha, len) = sha256_file(source).map_err(read_error)?;
        Ok(len == row.size && sha == row.sha256)
    }

    /// The row reached the bucket.
    fn finished(&mut self, row: &Row, plain: Option<&[u8]>, now: u64) -> Result<(), SyncError> {
        let shared = self.shared.clone();
        if row.kind == "manifest" || row.kind == "data" {
            // Before the row is done, so the index is pending from then on; it announces a new copy of Rukoo's data.
            let due = now + millis(shared.opts.timing.index_debounce);
            shared.queue.set_meta("index_due", Some(&due.to_string()))?;
        }
        shared.queue.done(row.id, now)?;
        if let Some(source) = &row.source {
            let _ = fs::remove_file(source);
        }
        if row.kind == "manifest" {
            if let Some(Err(e)) = plain.map(|plain| self.manifest_uploaded(row, plain)) {
                log::warn!("sync: can't remove replaced objects: {e}");
            }
            self.settle_phase(&row.meeting)?;
        }
        shared.note_success();
        shared.changed();
        Ok(())
    }

    /// A finished meeting with nothing left to upload is synced now, so retention lets go as Settings says idle.
    fn settle_phase(&self, meeting: &str) -> Result<(), SyncError> {
        let queue = &self.shared.queue;
        let Some(m) = queue.meeting(meeting)? else { return Ok(()) };
        if m.phase == "after"
            && !self.unread.contains(meeting)
            && matches!(m.state.as_str(), "done" | "failed")
            && !m.manifest_dirty
            && !queue.meeting_waiting(meeting, true)?
        {
            queue.set_phase(meeting, "synced")?;
        }
        Ok(())
    }

    /// A manifest went up: objects of older versions of the files it names are deleted (2.8).
    fn manifest_uploaded(&self, row: &Row, plain: &[u8]) -> Result<(), SyncError> {
        let shared = &self.shared;
        let Some(remote) = &self.remote else { return Ok(()) };
        shared.queue.set_manifest_id(&row.meeting, &sha256_hex(plain))?;
        let manifest: Manifest = serde_json::from_slice(plain)
            .map_err(|e| SyncError::new(SyncErrorKind::Local, format!("A staged manifest is unreadable: {e}")))?;
        let named: HashSet<&str> = manifest.files.iter().map(|f| f.object.as_str()).collect();
        let rows = shared.queue.done_rows(&row.meeting)?;
        let mut named_id: HashMap<&str, i64> = HashMap::new();
        for r in rows.iter().filter(|r| named.contains(r.object.as_str())) {
            let newest = named_id.entry(r.path.as_str()).or_insert(r.id);
            *newest = (*newest).max(r.id);
        }
        let stale: Vec<&Row> = rows
            .iter()
            .filter(|r| {
                !named.contains(r.object.as_str()) && named_id.get(r.path.as_str()).is_some_and(|id| r.id < *id)
            })
            .collect();
        if stale.is_empty() {
            return Ok(());
        }
        let keys: Vec<String> = stale.iter().map(|r| r.object.clone()).collect();
        let failed: HashSet<String> = remote.bucket.delete_many(&keys)?.into_iter().collect();
        let removed: Vec<i64> = stale.iter().filter(|r| !failed.contains(&r.object)).map(|r| r.id).collect();
        shared.queue.mark_removed(&removed)
    }

    /// The row can't go up as it is: the next scan makes a new one.
    fn gone(&mut self, row: &Row, why: &str) -> Result<Next, SyncError> {
        log::info!("sync: a queued {} isn't uploaded: {why}", row.kind);
        self.shared.queue.gone(row.id)?;
        if let Some(source) = &row.source {
            let _ = fs::remove_file(source);
        }
        self.listed.remove(&row.id);
        self.shared.changed();
        Ok(Next::Go)
    }

    /// A request failed: retry the row later, start its upload again, or stop uploads (2.9).
    fn failed(&mut self, row: &Row, error: SyncError) -> Next {
        let shared = self.shared.clone();
        let now = shared.now();
        log::info!("sync: an upload failed: {error}");
        self.listed.remove(&row.id);
        if error.kind == SyncErrorKind::NoSuchUpload {
            // The bucket also forgets a completed upload: after a kill or a lost answer the object is there already.
            if row.upload_id.is_some() {
                match self.completed_already(row) {
                    Ok(true) => {
                        log::info!("sync: a multipart upload had completed already");
                        return Next::after(self.finished(row, None, now));
                    }
                    Ok(false) => {}
                    // Can't tell now: retry later as for any failed request, upload id kept.
                    Err(e) => return self.failed(row, e),
                }
            }
            // R2 aborts uploads after 7 days: start this one again.
            return Next::after(shared.queue.set_upload(row.id, None, None));
        }
        shared.note_failure(&error);
        let generation = self.generation.unwrap_or(0);
        if error.transient() {
            let failures = {
                let mut st = shared.lock();
                st.failures += 1;
                st.failures
            };
            let _ = shared.queue.retry(row.id, now + self.backoff(row.attempts), &error);
            if failures >= 3 {
                self.wait_until = Some(Instant::now() + Duration::from_millis(self.backoff(failures - 3)));
            }
        } else if error.kind == SyncErrorKind::Local {
            let _ = shared.queue.retry(row.id, now + self.backoff(row.attempts), &error);
        } else if error.kind == SyncErrorKind::Crypto {
            let _ = self.gone(row, "it can't be encrypted");
        } else {
            shared.block(error, generation);
        }
        shared.changed();
        Next::Go
    }

    /// Whether the row's object is in the bucket at full length: name and header fix every byte, so it is this upload.
    fn completed_already(&self, row: &Row) -> Result<bool, SyncError> {
        let Some(remote) = &self.remote else { return Ok(false) };
        Ok(remote.bucket.head(&row.object)? == Some(cipher_len(row.size)))
    }

    /// `min(backoff_max, backoff_min · 2^n)` with ±20 % jitter, in ms.
    fn backoff(&self, n: u32) -> u64 {
        let timing = &self.shared.opts.timing;
        let base = millis(timing.backoff_min).saturating_mul(1u64 << n.min(40)).min(millis(timing.backoff_max));
        let mut r = [0u8; 2];
        let unit =
            if getrandom::fill(&mut r).is_ok() { f64::from(u16::from_le_bytes(r)) / f64::from(u16::MAX) } else { 0.5 };
        ((base as f64) * (0.8 + 0.4 * unit)) as u64
    }
}

/// The library's meeting folders, newest first: named as a meeting id, with a `meeting.json` (no `.restore-<id>`).
pub(crate) fn meeting_dirs(root: &Path) -> Vec<MeetingDir> {
    let Ok(entries) = fs::read_dir(root) else { return Vec::new() };
    let mut dirs: Vec<MeetingDir> = entries
        .filter_map(Result::ok)
        .filter_map(|e| MeetingDir::at(&e.path()))
        .filter(|d| d.path().join(voice_meetings::MEETING_FILE).is_file())
        .collect();
    dirs.sort_by(|a, b| b.id().as_str().cmp(a.id().as_str()));
    dirs
}

/// Whether the meeting folder holds media retention would remove: `audio/` and the screen media.
pub(crate) fn has_media(meeting_dir: &Path) -> bool {
    MeetingDir::at(meeting_dir).is_some_and(|dir| dir.has_media())
}

/// `VACUUM INTO` a fresh file: a consistent copy of a database another process writes.
fn snapshot(db: &Path, into: &Path) -> Result<(), SyncError> {
    use rusqlite::{Connection, OpenFlags};
    let fail = |e: rusqlite::Error| SyncError::new(SyncErrorKind::Local, format!("Voice can't copy a transcript: {e}"));
    let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(fail)?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(fail)?;
    conn.execute("VACUUM INTO ?1", [into.to_string_lossy().as_ref()]).map(drop).map_err(fail)
}

/// The ciphertext bytes of part `n` (from 1).
fn part_len(total: u64, part_size: u64, n: u64) -> u64 {
    part_size.min(total.saturating_sub((n - 1) * part_size))
}

/// SHA-256 of a file as hex, and how many bytes it had.
pub(crate) fn sha256_file(path: &Path) -> io::Result<(String, u64)> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut len = 0u64;
    while let n @ 1.. = file.read(&mut buf)? {
        hasher.update(&buf[..n]);
        len += n as u64;
    }
    Ok((hex(&hasher.finalize()), len))
}

fn folder_size(dir: &Path) -> u64 {
    let files = fs::read_dir(dir).into_iter().flatten().filter_map(Result::ok).filter_map(|e| e.metadata().ok());
    files.filter(fs::Metadata::is_file).map(|m| m.len()).sum()
}

pub(crate) fn millis(d: Duration) -> u64 {
    u64::try_from(d.as_millis()).unwrap_or(u64::MAX)
}

fn to_usize(n: u64) -> usize {
    usize::try_from(n).unwrap_or(usize::MAX)
}

fn guard<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn local(what: &str, e: &io::Error) -> SyncError {
    SyncError::new(SyncErrorKind::Local, format!("{what}: {e}"))
}

fn read_error(e: io::Error) -> SyncError {
    local("Voice can't read a file to upload", &e)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn the_worker_thread_lowers_its_quality_of_service() {
        let class = std::thread::spawn(|| {
            super::background_thread();
            let mut class = libc::qos_class_t::QOS_CLASS_DEFAULT;
            let mut priority = 0;
            // SAFETY: `pthread_self` names this thread, and both out-pointers are valid.
            let result = unsafe { libc::pthread_get_qos_class_np(libc::pthread_self(), &mut class, &mut priority) };
            assert_eq!(result, 0);
            class
        })
        .join()
        .expect("the thread ran");
        assert_eq!(class as u32, libc::qos_class_t::QOS_CLASS_UTILITY as u32);
    }
}
