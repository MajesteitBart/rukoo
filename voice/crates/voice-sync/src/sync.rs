//! The facade the engine uses: one [`BucketSync`] per data folder.

use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use voice_protocol::MeetingId;
use zeroize::Zeroizing;

use crate::keys::{KeyStore, KEY_FILE, MASTER_KEY_FILE, SECRET_FILE};
use crate::manifest::is_meeting_path;
use crate::protect::{self, Protector};
use crate::pull::{sync_dir as flush_dir, PullInfo, PullOrigin};
use crate::queue::Queue;
use crate::restore::{self, Claim};
use crate::s3::Bucket;
use crate::stops;
use crate::worker::{self, local, Shared};
use crate::{recovery, ScreenFiles, SyncConfig, SyncError, SyncErrorKind, UrlStyle, SYNC_DIR};

/// The worker's clocks, rates and sizes; tests shorten them. `live_rate` is bytes per second while a meeting records;
/// `blocked` is how long errors that stop all uploads wait unless the settings, the secret or the key change (2.9);
/// ciphertexts over `single_max` upload in parts of `part_size`; `cache_gb` is the bytes one GB of the cache limit is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SyncTiming {
    pub scan_live: Duration,
    pub scan_all: Duration,
    pub live_rate: u64,
    pub backoff_min: Duration,
    pub backoff_max: Duration,
    pub blocked: Duration,
    pub manifest_live: Duration,
    pub index_debounce: Duration,
    pub prune_every: Duration,
    pub connect_timeout: Duration,
    pub request_timeout: Duration,
    pub part_size: u64,
    pub single_max: u64,
    pub pull_every: Duration,
    pub cache_gb: u64,
}

impl Default for SyncTiming {
    fn default() -> SyncTiming {
        SyncTiming {
            scan_live: Duration::from_secs(10),
            scan_all: Duration::from_secs(10 * 60),
            live_rate: 163_840,
            backoff_min: Duration::from_secs(2),
            backoff_max: Duration::from_secs(5 * 60),
            blocked: Duration::from_secs(15 * 60),
            manifest_live: Duration::from_secs(5 * 60),
            index_debounce: Duration::from_secs(60),
            prune_every: Duration::from_secs(24 * 60 * 60),
            connect_timeout: Duration::from_secs(10),
            request_timeout: Duration::from_secs(120),
            part_size: 8 << 20,
            single_max: 16 << 20,
            pull_every: Duration::from_secs(5 * 60),
            cache_gb: 1_000_000_000,
        }
    }
}

/// Sync keeps its files in `<data_dir>/sync`. `now` is wall ms, `reserve` says whether this many bytes may be written
/// now (reserve_ok, contract 2.2), and `on_change` hears of status changes at most twice a second.
#[derive(Clone)]
pub struct SyncOptions {
    pub data_dir: PathBuf,
    pub meetings_dir: PathBuf,
    pub protector: Arc<dyn Protector>,
    pub screen: Arc<dyn ScreenFiles>,
    pub now: Arc<dyn Fn() -> u64 + Send + Sync>,
    pub reserve: Arc<dyn Fn(u64) -> bool + Send + Sync>,
    pub timing: SyncTiming,
    pub on_change: Arc<dyn Fn() + Send + Sync>,
}

/// `sync` in Settings' state (voice/ui/API.md). The engine adds `screenRecording`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub available: bool,
    pub state: SyncState,
    pub waiting: u64,
    pub waiting_bytes: u64,
    pub oldest_waiting: Option<u64>,
    pub last_upload: Option<u64>,
    pub last_error: Option<LastError>,
    pub failing_since: Option<u64>,
    pub lost: u64,
    pub key: KeyInfo,
    pub restore: RestoreState,
    pub other_keys: u32,
    pub pull: PullInfo,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SyncState {
    #[default]
    Off,
    Idle,
    Uploading,
    Live,
    Retrying,
    Failing,
    /// Voice can't open its key or the bucket secret: `lastError` says why.
    Key,
    /// The worker waits for the protector to open the key or the secret (macOS: the keychain dialog).
    Unlocking,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LastError {
    pub at: u64,
    pub code: String,
    pub message: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct KeyInfo {
    /// Voice has a key and, the last time it read it, could open it.
    pub exists: bool,
    pub id: Option<String>,
    pub exported: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RestoreState {
    /// idle | listing | available | restoring | done | failed
    pub state: &'static str,
    pub available: u32,
    pub done: u32,
    pub total: u32,
    pub error: Option<String>,
}

impl Default for RestoreState {
    fn default() -> RestoreState {
        RestoreState { state: "idle", available: 0, done: 0, total: 0, error: None }
    }
}

/// A meeting in the bucket that isn't on this computer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteMeeting {
    pub id: String,
    pub title: String,
    pub started_at: u64,
    pub duration_ms: Option<u64>,
}

/// What a passed Test connection found: the URL style that worked, the other keys with meetings in the bucket, and
/// [`BucketSync::secret_generation`] when it read the secret (another one now means it tested another secret).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TestReport {
    pub url_style: UrlStyle,
    pub other_keys: u32,
    pub secret_generation: u64,
}

pub struct BucketSync {
    shared: Arc<Shared>,
    /// One cache trim at a time.
    trimming: Mutex<()>,
    /// Held while the cache limit checks and removes a file and while a keep changes, so no keep lands in between.
    evicting: Mutex<()>,
}

/// Whether a reader has a meeting's file (meeting, path) open now: the cache limit leaves it alone.
pub type InUse<'a> = &'a dyn Fn(&str, &str) -> bool;

/// `Core::shutdown` waits this long for the worker (2.9).
const SHUTDOWN_WAIT: Duration = Duration::from_secs(2);
/// `<sync>/apply`: what settings from another computer replace while they are applied, and the journal that says so.
const APPLY_DIR: &str = "apply";
const APPLY_JOURNAL: &str = "journal.json";
/// The key id Settings shows: its first 8 hex characters (voice/ui/API.md).
const SHOWN_KID: usize = 8;

impl BucketSync {
    /// Opens the queue, removes what a hard kill left and starts the idle `sync-worker`. Err: Voice runs without sync.
    pub fn open(opts: SyncOptions) -> Result<BucketSync, SyncError> {
        let sync_dir = opts.data_dir.join(SYNC_DIR);
        let queue = Queue::open(&sync_dir)?;
        restore::clear_partial(&opts.meetings_dir);
        let keys = KeyStore::new(&sync_dir, opts.protector.clone());
        let shared = Arc::new(Shared::new(opts, sync_dir, queue, keys));
        // An apply of another computer's settings stopped halfway: nothing uploads until it is rolled back.
        if shared.sync_dir.join(APPLY_DIR).join(APPLY_JOURNAL).exists() {
            shared.lock().applying = true;
        }
        worker::spawn(shared.clone()).map_err(|e| local("Voice can't start the sync worker", &e))?;
        crate::pull::spawn(shared.clone()).map_err(|e| local("Voice can't start pulling meetings", &e))?;
        Ok(BucketSync { shared, trimming: Mutex::new(()), evicting: Mutex::new(()) })
    }

    /// Lets the `sync-pull` thread bring meetings from the other computers.
    pub fn set_pull_hooks(&self, hooks: Arc<dyn crate::PullHooks>) {
        self.shared.set_pull_hooks(hooks);
    }

    /// Look for meetings from the other computers now. A pull that runs already counts.
    pub fn pull_now(&self) {
        let running = {
            let mut st = self.shared.lock();
            st.pull_requested |= !st.pull.running;
            st.pull.running
        };
        if !running {
            self.shared.poke();
        }
    }

    /// None turns sync off; turning it on makes the meetings there are a backfill (D7).
    pub fn configure(&self, cfg: Option<SyncConfig>) {
        let shared = &self.shared;
        let mut st = shared.lock();
        if st.applying {
            st.held = Some(cfg);
            return;
        }
        drop(st);
        let on = cfg.is_some();
        let was_on = shared.queue.meta("on").ok().flatten().as_deref() == Some("1");
        if on && !was_on {
            let now = shared.now().to_string();
            let _ = shared.queue.set_meta("enabled_at", Some(&now));
            let _ = shared.queue.set_meta("on", Some("1"));
        } else if !on && was_on {
            let _ = shared.queue.set_meta("on", Some("0"));
        }
        let mut st = shared.lock();
        let changed = st.cfg != cfg;
        // On, off or another bucket, endpoint or folder: a restore of the old place stops.
        let target = |cfg: &Option<SyncConfig>| cfg.as_ref().map(SyncConfig::target);
        if target(&st.cfg) != target(&cfg) {
            st.place += 1;
        }
        st.cfg = cfg;
        st.rescan = true;
        drop(st);
        if changed {
            shared.bump();
        } else {
            shared.poke();
        }
        if changed || on != was_on {
            shared.changed();
        }
    }

    /// Probes `cfg.url_style`, then the other style on a bucket, not found or endpoint error, with the saved secret.
    pub fn test(&self, cfg: &SyncConfig) -> Result<TestReport, SyncError> {
        // Read before the secret: a save in between then counts as a change, never the reverse.
        let secret_generation = self.secret_generation();
        let Some(secret) = self.shared.keys.secret()? else {
            return Err(SyncError::new(SyncErrorKind::NoSecret, "Save the secret access key first."));
        };
        let (url_style, other_keys) = self.probe(cfg, &secret)?;
        let shared = &self.shared;
        let _ = shared.queue.set_meta("other_keys", Some(&other_keys.to_string()));
        // A passed test of the bucket sync uploads to ends the stop an error caused, as Settings asked.
        let mut st = shared.lock();
        let active =
            st.cfg.as_ref().is_some_and(|active| SyncConfig { url_style: active.url_style, ..cfg.clone() } == *active);
        let unblocked = active && st.blocked.take().is_some();
        if unblocked {
            st.failures = 0;
        }
        drop(st);
        if unblocked {
            shared.poke();
        }
        shared.changed();
        Ok(TestReport { url_style, other_keys, secret_generation })
    }

    /// Test connection with a secret that isn't saved, as for settings from another computer.
    pub fn test_secret(&self, cfg: &SyncConfig, secret: &str) -> Result<UrlStyle, SyncError> {
        self.probe(cfg, secret).map(|(url_style, _)| url_style)
    }

    fn probe(&self, cfg: &SyncConfig, secret: &str) -> Result<(UrlStyle, u32), SyncError> {
        let own_kid = self.shared.keys.load().ok().flatten().map(|k| k.kid());
        let timing = &self.shared.opts.timing;
        let probe = |url_style: UrlStyle| -> Result<(UrlStyle, u32), SyncError> {
            let cfg = SyncConfig { url_style, ..cfg.clone() };
            let bucket = Bucket::new(&cfg, secret, timing.connect_timeout, timing.request_timeout)?;
            bucket.probe(own_kid.as_deref()).map(|n| (url_style, n))
        };
        match probe(cfg.url_style) {
            Err(e) if matches!(e.kind, SyncErrorKind::Bucket | SyncErrorKind::NotFound | SyncErrorKind::Endpoint) => {
                let other = match cfg.url_style {
                    UrlStyle::Path => UrlStyle::VirtualHost,
                    UrlStyle::VirtualHost => UrlStyle::Path,
                };
                probe(other).map_err(|_| e)
            }
            probed => probed,
        }
    }

    pub fn save_secret(&self, secret: &str) -> Result<(), SyncError> {
        self.shared.keys.save_secret(secret).map(|()| self.secret_changed())
    }

    pub fn remove_secret(&self) -> Result<(), SyncError> {
        self.shared.keys.remove_secret().map(|()| self.secret_changed())
    }

    fn secret_changed(&self) {
        self.shared.secret_generation.fetch_add(1, Ordering::SeqCst);
        self.shared.bump();
        self.shared.changed();
    }

    /// Grows with every save or removal of the bucket secret in this run.
    pub fn secret_generation(&self) -> u64 {
        self.shared.secret_generation.load(Ordering::SeqCst)
    }

    /// The saved bucket secret, to share with the user's other computers.
    pub fn saved_secret(&self) -> Result<Option<Zeroizing<String>>, SyncError> {
        self.shared.keys.secret()
    }

    /// (code, id) of the key there is, or `None`; never makes one.
    pub fn current_key(&self) -> Result<Option<(Zeroizing<String>, String)>, SyncError> {
        let _key = self.shared.key_lock();
        let read = self.shared.keys.load();
        self.shared.note_key_read(read.as_ref().err());
        Ok(read?.map(|key| (Zeroizing::new(recovery::encode(&key)), shown(&key.kid()))))
    }

    pub fn secret_saved(&self) -> bool {
        self.shared.sync_dir.join(SECRET_FILE).is_file()
    }

    /// (code, id); creates the key when there is none.
    pub fn show_key(&self) -> Result<(String, String), SyncError> {
        let shared = &self.shared;
        let (key, created) = shared.key_or_create(shared.now())?;
        if created {
            shared.queue.adopt_kid(&key.kid())?;
            shared.bump();
        }
        shared.changed();
        Ok((recovery::encode(&key), shown(&key.kid())))
    }

    pub fn mark_key_saved(&self) -> Result<(), SyncError> {
        self.shared.keys.mark_exported(self.shared.now()).map(|()| self.shared.changed())
    }

    /// Refused with KeyInUse once anything was uploaded with this computer's key and that key still opens (D5).
    pub fn import_key(&self, code: &str) -> Result<String, SyncError> {
        let shared = &self.shared;
        let key = recovery::decode(code)?;
        let kid = key.kid();
        {
            let _busy = shared.busy();
            let _key = shared.key_lock();
            match shared.keys.load() {
                Ok(Some(current)) if current.kid() == kid => return Ok(shown(&kid)),
                Ok(Some(current)) if shared.queue.uploaded_with(&current.kid())? => {
                    return Err(SyncError::new(
                        SyncErrorKind::KeyInUse,
                        "This computer already uploaded meetings with its own key, so it keeps that key.",
                    ));
                }
                Ok(_) => {}
                // The old key can't be opened any more, so nothing it uploaded can be read here. A key only refused now
                // (`KeyDenied`) still opens once allowed: that error comes back, or the check above would be skipped.
                Err(e) if e.kind == SyncErrorKind::Key => {}
                Err(e) => return Err(e),
            }
            shared.keys.replace(&key, shared.now())?;
            shared.note_key_read(None);
            shared.queue.adopt_kid(&kid)?;
            let mut st = shared.lock();
            st.restore = RestoreState::default();
            // Under `busy`, so a restore reading with the old key never imports rows after this.
            st.place += 1;
        }
        shared.bump();
        shared.changed();
        Ok(shown(&kid))
    }

    /// Whether this computer's key has uploaded anything, so `import_key` would refuse another key.
    pub fn key_in_use(&self) -> Result<bool, SyncError> {
        let _key = self.shared.key_lock();
        match self.shared.keys.load() {
            Ok(Some(current)) => self.shared.queue.uploaded_with(&current.kid()),
            Err(e) if e.kind != SyncErrorKind::Key => Err(e),
            _ => Ok(false),
        }
    }

    /// Before settings from another computer apply: uploads stop until `finish_apply`, and `<sync>/apply` keeps copies
    /// of the key and secret files and `note`. The journal goes last; nothing uploads while it is there.
    pub fn begin_apply(&self, note: &serde_json::Value) -> Result<(), SyncError> {
        if self.unfinished_apply()?.is_some() {
            return Err(SyncError::new(
                SyncErrorKind::Local,
                "An earlier change of the bucket settings isn't put back yet.",
            ));
        }
        self.pause();
        let begun = self.write_journal(note);
        if begun.is_err() {
            let _ = fs::remove_dir_all(self.apply_dir());
            self.resume();
        }
        begun
    }

    fn write_journal(&self, note: &serde_json::Value) -> Result<(), SyncError> {
        let dir = self.apply_dir();
        let _ = fs::remove_dir_all(&dir);
        let copy = |name: &str| match protect::read_if_exists(&self.shared.sync_dir.join(name)) {
            Ok(Some(bytes)) => protect::write_atomic(&dir.join(name), &bytes)
                .map(|()| true)
                .map_err(|e| local("Voice can't keep a copy of its key", &e)),
            Ok(None) => Ok(false),
            Err(e) => Err(local("Voice can't read its key", &e)),
        };
        let journal = {
            let _key = self.shared.key_lock();
            let key = copy(MASTER_KEY_FILE)?;
            if key {
                copy(KEY_FILE)?;
            }
            let secret = copy(SECRET_FILE)?;
            serde_json::json!({ "key": key, "secret": secret, "note": note })
        };
        let bytes = serde_json::to_vec(&journal).expect("the journal serializes");
        let path = dir.join(APPLY_JOURNAL);
        // Flushing the journal's own handle after its rename writes NTFS's log through it on Windows, so no key or
        // secret written after it can outlive it (as `pull` does).
        protect::write_atomic(&path, &bytes)
            .and_then(|()| fs::OpenOptions::new().write(true).open(&path)?.sync_all())
            .and_then(|()| flush_dir(&dir))
            .map_err(|e| local("Voice can't keep its journal", &e))
    }

    /// The note of an apply that neither finished nor was rolled back; an unreadable journal is an error (it may hold
    /// the only copies of the key and the secret).
    pub fn unfinished_apply(&self) -> Result<Option<serde_json::Value>, SyncError> {
        Ok(self.journal()?.map(|journal| journal["note"].clone()))
    }

    fn journal(&self) -> Result<Option<serde_json::Value>, SyncError> {
        let read = protect::read_if_exists(&self.apply_dir().join(APPLY_JOURNAL));
        let Some(bytes) = read.map_err(|e| local("Voice can't read its journal", &e))? else {
            return Ok(None);
        };
        // Written whole or not at all: an unreadable one never was a journal of ours.
        let journal = serde_json::from_slice(&bytes);
        Ok(journal.inspect_err(|e| log::warn!("sync: an unreadable apply journal is ignored: {e}")).ok())
    }

    /// The journal goes for good, then its copies, and only then does sync use the settings given meanwhile.
    pub fn finish_apply(&self) -> Result<(), SyncError> {
        let dir = self.apply_dir();
        match fs::remove_file(dir.join(APPLY_JOURNAL)) {
            Ok(()) => flush_dir(&dir).map_err(|e| local("Voice can't end its journal", &e))?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(local("Voice can't end its journal", &e)),
        }
        let _ = fs::remove_dir_all(&dir);
        self.resume();
        Ok(())
    }

    /// Puts back the key and the secret `begin_apply` found; each step can run again after a crash. True when the apply
    /// stays: the key there now was used before by this computer (nothing uploads while a journal is there).
    pub fn roll_back_apply(&self) -> Result<bool, SyncError> {
        let Some(journal) = self.journal()? else { return Ok(false) };
        let dir = self.apply_dir();
        let shared = &self.shared;
        let here = |name: &str| shared.sync_dir.join(name);
        let restore = |name: &str| -> Result<(), SyncError> {
            let bytes = fs::read(dir.join(name)).map_err(|e| local("Voice can't read its copy of the key", &e))?;
            protect::write_atomic(&here(name), &bytes).map_err(|e| local("Voice can't put its key back", &e))
        };
        let remove = |name: &str| {
            protect::remove_if_exists(&here(name)).map_err(|e| local("Voice can't remove the key it took", &e))
        };
        {
            let _busy = shared.busy();
            let _key = shared.key_lock();
            let old = if journal["key"] == true {
                let copy = KeyStore::new(&dir, shared.opts.protector.clone()).load()?;
                Some(copy.ok_or_else(|| SyncError::new(SyncErrorKind::Key, "Voice's copy of its key is gone."))?)
            } else {
                None
            };
            let current = match shared.keys.load() {
                Ok(current) => current,
                // Damaged, or half put back: nothing can be read with it here.
                Err(e) if e.kind == SyncErrorKind::Key => None,
                // Refused for now, say: tried again later, the journal stays.
                Err(e) => return Err(e),
            };
            if let Some(current) = &current {
                if old.as_ref().map(|old| old.kid()) != Some(current.kid())
                    && shared.queue.uploaded_with(&current.kid())?
                {
                    log::warn!("sync: the key taken from another computer stays: it was used");
                    return Ok(true);
                }
            }
            match &old {
                Some(old) => {
                    restore(MASTER_KEY_FILE)?;
                    stops::reached("rollback:key-file")?;
                    if dir.join(KEY_FILE).is_file() {
                        restore(KEY_FILE)?;
                    } else {
                        remove(KEY_FILE)?;
                    }
                    stops::reached("rollback:key-json")?;
                    shared.queue.adopt_kid(&old.kid())?;
                    stops::reached("rollback:queue")?;
                }
                None => {
                    remove(MASTER_KEY_FILE)?;
                    remove(KEY_FILE)?;
                }
            }
            shared.note_key_read(None);
            let mut st = shared.lock();
            st.restore = RestoreState::default();
            st.place += 1;
        }
        if journal["secret"] == true {
            restore(SECRET_FILE)?;
        } else {
            remove(SECRET_FILE)?;
        }
        shared.secret_generation.fetch_add(1, Ordering::SeqCst);
        stops::reached("rollback:secret")?;
        shared.bump();
        shared.changed();
        Ok(false)
    }

    /// Uploads stop: what `configure` says waits for `resume`.
    fn pause(&self) {
        let mut st = self.shared.lock();
        if st.applying {
            return;
        }
        st.applying = true;
        st.held = Some(st.cfg.take());
        drop(st);
        self.shared.bump();
        self.shared.changed();
    }

    /// Sync uses what `configure` said while uploads were off.
    fn resume(&self) {
        let mut st = self.shared.lock();
        if !st.applying {
            return;
        }
        st.applying = false;
        let held = st.held.take();
        drop(st);
        match held {
            Some(cfg) => self.configure(cfg),
            None => self.shared.changed(),
        }
    }

    fn apply_dir(&self) -> PathBuf {
        self.shared.sync_dir.join(APPLY_DIR)
    }

    /// Settings' Try again: reads the key and the secret again, also from a keychain that refused Voice.
    pub fn retry(&self) {
        self.shared.bump();
        self.shared.changed();
    }

    pub fn status(&self) -> SyncStatus {
        let shared = &self.shared;
        let (on, blocked, failures, last_error, restore, unlocking, key_unreadable, pull) = {
            let st = shared.lock();
            (
                st.cfg.is_some(),
                st.blocked.clone(),
                st.failures,
                st.last_error.clone(),
                st.restore.clone(),
                st.unlocking,
                st.key_unreadable,
                st.pull.clone(),
            )
        };
        let queue = &shared.queue;
        let (waiting, waiting_bytes, oldest_waiting) = queue.waiting().unwrap_or((0, 0, None));
        let live = queue.any_live().unwrap_or(false);
        let state = match (on, unlocking, blocked.map(|blocked| blocked.error.kind.is_key()), failures > 0, live) {
            (false, ..) => SyncState::Off,
            // A new read is under way; whatever stopped uploads before may be over with it.
            (_, true, ..) => SyncState::Unlocking,
            (_, _, Some(true), ..) => SyncState::Key,
            (_, _, Some(false), ..) => SyncState::Failing,
            (_, _, _, true, _) => SyncState::Retrying,
            (.., true) => SyncState::Live,
            // A manifest or the index still to go counts: idle means everything is in the bucket.
            _ if waiting > 0 || queue.pending().unwrap_or(true) => SyncState::Uploading,
            _ => SyncState::Idle,
        };
        let info = shared.keys.info();
        let failing_since = queue.meta_u64("failing_since").ok().flatten();
        SyncStatus {
            available: true,
            state,
            waiting,
            waiting_bytes,
            oldest_waiting,
            last_upload: queue.last_upload().ok().flatten(),
            // After a restart the queue remembers the failure that hasn't been followed by a success.
            last_error: last_error.or_else(|| {
                failing_since?;
                let (at, code, message) = queue.last_error().ok().flatten()?;
                Some(LastError { at, code, message })
            }),
            failing_since,
            lost: queue.lost().unwrap_or(0),
            key: KeyInfo {
                exists: info.is_some() && !(cfg!(target_os = "macos") && key_unreadable),
                id: info.as_ref().map(|k| shown(&k.kid)),
                exported: info.is_some_and(|k| k.exported_at.is_some()),
            },
            restore,
            other_keys: queue.meta_u64("other_keys").ok().flatten().and_then(|n| u32::try_from(n).ok()).unwrap_or(0),
            pull,
        }
    }

    /// Look at the meetings now: one stopped or became done.
    pub fn nudge(&self) {
        self.shared.lock().nudged = true;
        self.shared.poke();
    }

    /// Retention's hold (2.10). `true` on a database error or a poisoned lock: a broken queue never lets media go.
    pub fn holds_media(&self, meeting: &str, sync_on: bool) -> bool {
        let shared = &self.shared;
        let has_media = worker::has_media(&shared.meeting_dir(meeting));
        // Rows of the old bucket say nothing about a new one until the worker starts again.
        if sync_on && has_media && shared.lock().moving() {
            return true;
        }
        shared.queue.holds_media(meeting, sync_on, has_media, shared.now()).unwrap_or(true)
    }

    /// Marks the meeting's waiting rows of these kinds `lost`, released below the disk floor (2.10).
    pub fn mark_lost(&self, meeting: &str, kinds: &[&str]) -> u64 {
        let n = self.shared.queue.mark_lost(meeting, kinds).unwrap_or(0);
        if n > 0 {
            self.shared.changed();
        }
        n
    }

    /// On, with a readable key and a saved secret.
    pub fn can_fetch(&self) -> bool {
        let ok = {
            let st = self.shared.lock();
            st.cfg.is_some() && !st.moving() && !st.blocked.as_ref().is_some_and(|b| b.error.kind.is_key())
        };
        ok && self.shared.keys.info().is_some() && self.secret_saved()
    }

    /// A link uses these files: the ones a restore or fetch brought back stay at least 24 hours (D8, 2.10).
    pub fn used(&self, meeting: &str, paths: &[String]) {
        let now = self.shared.now();
        for path in paths {
            if let Err(e) = self.shared.queue.touch_restored(meeting, path, now) {
                log::warn!("sync: can't note a use of restored media: {e}");
            }
        }
    }

    /// Whether the newest version of this file reached the bucket; never while sync moves to another bucket.
    pub fn in_bucket(&self, meeting: &str, path: &str) -> bool {
        !self.shared.lock().moving() && matches!(self.shared.queue.in_bucket(meeting, path), Ok(Some(_)))
    }

    /// Fetches the files that aren't on disk with their row's size back from the bucket (2.11).
    pub fn ensure_local(&self, meeting: &str, paths: &[String], cancel: &AtomicBool) -> Result<(), SyncError> {
        restore::ensure_local(&self.shared, meeting, paths, cancel)
    }

    /// Runs `f` under the claim fetches and the cache limit take, `None` while it is held. Take no lock in `f` that a
    /// claim holder waits for.
    pub fn try_hold<R>(&self, meeting: &str, path: &str, f: impl FnOnce() -> R) -> Option<R> {
        let file = self.shared.meeting_dir(meeting).join(path);
        let _claim = Claim::try_take(&self.shared, &file)?;
        Some(f())
    }

    /// The meeting's audio, frames and video in the bucket, (path, size) in path order. Empty while sync moves.
    pub fn media_in_bucket(&self, meeting: &str) -> Vec<(String, u64)> {
        if self.shared.lock().moving() {
            return Vec::new();
        }
        self.shared.queue.media_in_bucket(meeting).unwrap_or_default()
    }

    /// Keeps the meeting's media here, out of the cache limit and retention.
    pub fn set_kept(&self, meeting: &str, keep: bool) -> Result<(), SyncError> {
        MeetingId::parse(meeting).ok_or_else(|| SyncError::new(SyncErrorKind::Local, "Invalid meeting id."))?;
        let _gate = self.evicting.lock().unwrap_or_else(PoisonError::into_inner);
        self.shared.queue.set_kept(meeting, keep, self.shared.now())
    }

    /// The sync clock in ms, as `used_at` counts it.
    pub fn now(&self) -> u64 {
        self.shared.now()
    }

    /// The meetings the user keeps on this computer.
    pub fn kept(&self) -> Vec<String> {
        self.shared.queue.kept().unwrap_or_default()
    }

    /// Fetched media on disk outside kept meetings: (meeting, path, bytes, used_at), least recently used first.
    fn cached(&self) -> Vec<(String, String, u64, u64)> {
        let shared = &self.shared;
        let Ok(rows) = shared.queue.restored_files() else { return Vec::new() };
        rows.into_iter()
            .filter(|(_, path, _)| restore::is_media_path(path) && is_meeting_path(path))
            .filter_map(|(meeting, path, used_at)| {
                let meta = fs::metadata(shared.meeting_dir(&meeting).join(&path)).ok()?;
                meta.is_file().then_some((meeting, path, meta.len(), used_at))
            })
            .collect()
    }

    /// Bytes of fetched media the cache limit counts now.
    pub fn cache_bytes(&self) -> u64 {
        self.cached().iter().map(|(_, _, bytes, _)| bytes).sum()
    }

    /// Removes fetched media, least recently used first, until the cache fits in `limit`; returns the bytes removed.
    pub fn trim_cache(&self, limit: u64, in_use: InUse<'_>) -> u64 {
        self.trim(limit, u64::MAX, in_use).0
    }

    /// Makes room for `bytes` more within `limit`, removing only files used before `used_before`; whether they fit.
    pub fn cache_room(&self, limit: u64, bytes: u64, used_before: u64, in_use: InUse<'_>) -> bool {
        let Some(target) = limit.checked_sub(bytes) else { return false };
        self.trim(target, used_before, in_use).1 <= target
    }

    /// Removes fetched media until the cache counts at most `target` bytes; (bytes removed, bytes left).
    fn trim(&self, target: u64, used_before: u64, in_use: InUse<'_>) -> (u64, u64) {
        let _one = self.trimming.lock().unwrap_or_else(PoisonError::into_inner);
        let shared = &self.shared;
        let cached = self.cached();
        let mut total: u64 = cached.iter().map(|(_, _, bytes, _)| bytes).sum();
        let mut removed = 0;
        for (meeting, path, bytes, used_at) in cached {
            if total <= target {
                break;
            }
            if used_at >= used_before || !self.in_bucket(&meeting, &path) {
                continue;
            }
            let file = shared.meeting_dir(&meeting).join(&path);
            // A fetch holds the claim; one that starts now waits, then finds the file gone and fetches it again.
            let Some(_claim) = Claim::try_take(shared, &file) else { continue };
            let _gate = self.evicting.lock().unwrap_or_else(PoisonError::into_inner);
            // Looked at again under the claim: the user may keep the meeting now, a reader may have opened the file,
            // or it was used again since the list was read.
            let kept = shared.queue.is_kept(&meeting).unwrap_or(true);
            let same = matches!(shared.queue.restored_used_at(&meeting, &path), Ok(Some(at)) if at == used_at);
            if kept || !same || in_use(&meeting, &path) {
                continue;
            }
            match fs::remove_file(&file) {
                Ok(()) => {
                    total = total.saturating_sub(bytes);
                    removed += bytes;
                    if let Err(e) = shared.queue.forget_restored(&meeting, &path) {
                        log::warn!("sync: can't forget removed cached media: {e}");
                    }
                }
                Err(e) => log::warn!("sync: cached media of {meeting} stays: {e}"),
            }
        }
        if removed > 0 {
            log::info!("sync: the cache limit removed {removed} bytes of fetched media");
        }
        (removed, total)
    }

    /// The bucket's meetings that aren't on this computer, newest first.
    pub fn remote_meetings(&self) -> Result<Vec<RemoteMeeting>, SyncError> {
        let shared = &self.shared;
        let (remote, binding) = shared.remote()?;
        let restoring = shared.lock().restoring;
        if !restoring {
            shared.lock().restore.state = "listing";
            shared.changed();
        }
        let listed = restore::list_remote(shared, &remote, &|| shared.still(&binding));
        if !restoring {
            let mut st = shared.lock();
            match &listed {
                Ok(meetings) => {
                    st.restore.state = "available";
                    st.restore.available = u32::try_from(meetings.len()).unwrap_or(u32::MAX);
                    st.restore.error = None;
                }
                Err(e) => {
                    st.restore.state = "failed";
                    st.restore.error = Some(e.message.clone());
                }
            }
            drop(st);
            shared.changed();
        }
        listed
    }

    /// Restores `ids` (when empty, all the bucket has that this computer doesn't) on the `sync-restore` thread.
    pub fn restore(&self, ids: Vec<String>, on_restored: Box<dyn Fn(&str) + Send>) -> Result<(), SyncError> {
        restore::spawn_restore(self.shared.clone(), ids, on_restored)
    }

    /// With `delete_objects`, deletes the meeting's objects and tombstones it; else only forgets its rows (D15).
    pub fn forget_meeting(&self, meeting: &str, delete_objects: bool) -> Result<(), SyncError> {
        let _busy = self.shared.busy();
        crate::prune::forget(&self.shared, meeting, delete_objects)
    }

    /// A durable deletion, also offline. One a pull read (`from`) counts only while sync uses the bucket and key it was
    /// read from, checked and noted under the lock every settings change takes.
    pub fn mark_deleted(&self, meeting: &str, from: Option<&PullOrigin<'_>>) -> Result<(), SyncError> {
        MeetingId::parse(meeting).ok_or_else(|| SyncError::new(SyncErrorKind::Local, "Invalid meeting id."))?;
        let shared = &self.shared;
        let _busy = shared.busy();
        {
            let st = shared.lock();
            if from.is_some_and(|from| !std::ptr::eq(from.shared, &**shared) || !st.uses(from.place)) {
                return Err(SyncError::new(
                    SyncErrorKind::Off,
                    "Bucket sync changed while the meeting was to be deleted.",
                ));
            }
            shared.queue.drop_meeting(meeting, Some(shared.now()))?;
        }
        shared.changed();
        shared.poke();
        Ok(())
    }

    /// Stops the worker between two requests and waits for it at most 2 s.
    pub fn shutdown(&self) {
        self.signal_stop();
        let deadline = Instant::now() + SHUTDOWN_WAIT;
        let mut st = self.shared.lock();
        while !st.worker_exited {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                log::warn!("sync: the worker didn't stop within 2 s");
                break;
            }
            st = self.shared.wake.wait_timeout(st, left).unwrap_or_else(PoisonError::into_inner).0;
        }
    }

    fn signal_stop(&self) {
        self.shared.lock().stopping = true;
        self.shared.poke();
    }
}

impl Drop for BucketSync {
    fn drop(&mut self) {
        self.signal_stop();
    }
}

fn shown(kid: &str) -> String {
    kid.chars().take(SHOWN_KID).collect()
}
