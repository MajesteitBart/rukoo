//! Bucket sync in the engine (spec RUK-110 2.3, 2.10, 4.5): config, secret migration, Settings' state,
//! retention's hold and notifications. Nothing here holds the controller's lock or waits for the network.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use voice_core::config::Config;
use voice_meetings::{release_held, MediaPart};
use voice_protocol::events::{MEETING_DATA, MEETING_STARTED};
use voice_sync::keys::KeyStore;
use voice_sync::protect::Protector;
use voice_sync::{
    BucketSync, LastError, PullHooks, PullOrigin, SyncConfig, SyncError, SyncErrorKind, SyncState, SyncStatus,
};

use crate::engine::{lock, Core};
use crate::meetings::now_ms;

/// The notification about bucket sync (voice/ui/i18n `app.notify.sync`).
pub const NOTIFY_SYNC: &str = "app.notify.sync";
/// Retention holds media for the bucket only while the meetings volume has this much free.
pub const HOLD_FLOOR: u64 = 10 << 30;
/// Bucket sync's settings in `config.json`, under `extra` (voice/ui/API.md, `storage.sync.*`).
pub const SYNC_KEY: &str = "storage_sync";

const DAY_MS: u64 = 86_400_000;
const DAY: Duration = Duration::from_millis(DAY_MS);

const FAILING_BODY: &str = "Voice couldn't upload to your bucket for a day. Your audio stays on this computer until it can, as long as 10 GB stay free.";
const LOST_BODY: &str = "The disk was almost full, so Voice removed meeting media that hadn't reached your bucket yet. Settings > Storage lists how much.";
const UNREADABLE_BODY: &str =
    "The disk was almost full, so Voice removed meeting media it couldn't check against your bucket.";

/// What the engine does with meetings pulled from the other computers (voice-sync `pull`).
pub(crate) struct EnginePull(pub(crate) Weak<Core>);

impl PullHooks for EnginePull {
    fn restored(&self, meeting: &str) {
        if let Some(core) = self.0.upgrade() {
            // Its pipeline sends the meeting to Rukoo: the event log has none of it.
            core.follow(meeting);
            core.settings.forget_storage();
            core.settings_changed();
        }
    }

    fn update(&self, meeting: &str, swap: &mut dyn FnMut() -> Result<(), SyncError>) -> Result<(), SyncError> {
        let core = self.0.upgrade().ok_or_else(|| SyncError::new(SyncErrorKind::Local, "Voice is quitting."))?;
        if !core.meetings.begin_replace(meeting) {
            return Err(SyncError::new(SyncErrorKind::Local, "The meeting's transcript is being written here."));
        }
        core.meetings.stop_following(meeting);
        let swapped = swap();
        if swapped.is_ok() {
            // Before anything follows the meeting again; settling its `.pulled` file sends the rest.
            core.meetings.reconcile_replaced(meeting);
        }
        core.meetings.end_replace(meeting);
        // Either way: with newer text it sends what changed, and the meeting's `.pulled` file keeps
        // it followed until Rukoo can get all of it (Meetings::settle_pulled).
        core.follow(meeting);
        swapped
    }

    fn data(&self, meeting: &str, writer: &str, data: Map<String, Value>) -> bool {
        let Some(core) = self.0.upgrade() else {
            return false;
        };
        let Some(log) = core.meetings.log.as_ref() else {
            return false;
        };
        // Rukoo puts the data into a meeting it knows. One that just came in sends its start from
        // its pipeline a moment later; until then the next pull brings the data again.
        matches!(log.latest(meeting, MEETING_STARTED), Ok(Some(_)))
            && log
                .append(MEETING_DATA, Some(meeting), json!({ "writer": writer, "data": data }))
                .inspect_err(|e| log::warn!("sync: can't hand Rukoo another computer's notes: {e}"))
                .is_ok()
    }

    fn deleted(&self, meeting: &str, from: &PullOrigin<'_>) -> bool {
        let Some((core, control)) = self.0.upgrade().and_then(|core| core.meetings.control().map(|c| (core, c))) else {
            return false;
        };
        match control.delete_meeting_from(meeting, Some(from)) {
            Ok(()) => {
                log::info!("sync: a meeting deleted on another computer is gone here too");
                core.settings.forget_storage();
                core.settings_changed();
                true
            }
            Err(e) => {
                log::info!("sync: a meeting deleted elsewhere stays for now: {}", e.message);
                false
            }
        }
    }
}

/// What the engine remembers about sync between calls.
#[derive(Default)]
pub(crate) struct SyncRuntime {
    /// When each notification last went out, on the monotonic clock so a clock set back can't silence it.
    failing_note: Mutex<Option<Instant>>,
    lost_note: Mutex<Option<Instant>>,
    /// The last sweep held media for the bucket; a sync change may let it go now.
    held: AtomicBool,
    /// Sweep again soon: sync changed while media was held.
    resweep: AtomicBool,
    /// A Settings state for a sync change is on its way.
    pub status_pending: AtomicBool,
    /// Why the sync store didn't open at start, for Error details while Voice runs without it.
    pub open_error: Mutex<Option<LastError>>,
    /// Held while the engine makes, shows or replaces the encryption key: load-or-create isn't atomic.
    pub key: Mutex<()>,
    /// Held while Settings save or remove the bucket secret, and while a passed test commits.
    pub secret: Mutex<()>,
    /// Held while another computer's settings apply, one at a time; key and secret changes take it first.
    pub apply: Mutex<()>,
}

impl SyncRuntime {
    /// Sync's status changed: held media may have reached the bucket.
    pub fn changed(&self) {
        if self.held.load(Ordering::SeqCst) {
            self.resweep.store(true, Ordering::SeqCst);
        }
    }
    /// The sync settings changed: retention looks again soon.
    pub fn sweep_soon(&self) {
        self.resweep.store(true, Ordering::SeqCst);
    }
    /// Whether a sweep is due because of a sync change; clears the flag.
    pub fn take_resweep(&self) -> bool {
        self.resweep.swap(false, Ordering::SeqCst)
    }
    /// The sync store didn't open: Settings says why under Error details.
    pub fn store_failed(&self, error: &SyncError) {
        *lock(&self.open_error) =
            Some(LastError { at: now_ms(), code: error.code().to_owned(), message: error.message.clone() });
    }
}

/// `storage_sync` from `config.json`, or an empty object.
pub fn sync_value(cfg: &Config) -> Value {
    cfg.extra.get(SYNC_KEY).filter(|v| v.is_object()).cloned().unwrap_or_else(|| json!({}))
}

/// The cache limit's choices in Settings > Storage (`storage.sync.cache`) and their size in GB.
pub const CACHE_LIMITS: [(&str, u64); 3] = [("gb2", 2), ("gb5", 5), ("gb20", 20)];
/// The cache limit when Settings didn't choose one.
pub const CACHE_DEFAULT: &str = "gb5";

/// `storage.sync.cache`: one of [`CACHE_LIMITS`], else the default.
pub fn cache_choice(cfg: &Config) -> &'static str {
    let chosen = sync_value(cfg)["cache"].as_str().map(str::to_owned);
    CACHE_LIMITS.iter().map(|(name, _)| *name).find(|name| chosen.as_deref() == Some(*name)).unwrap_or(CACHE_DEFAULT)
}

/// The bytes media fetched back from the bucket may use; `gb` is [`voice_sync::SyncTiming::cache_gb`].
pub fn cache_limit(cfg: &Config, gb: u64) -> u64 {
    let choice = cache_choice(cfg);
    CACHE_LIMITS.iter().find(|(name, _)| *name == choice).map_or(5, |(_, n)| *n).saturating_mul(gb)
}

/// Whether the switch is on in Settings.
pub fn switch_on(cfg: &Config) -> bool {
    sync_value(cfg)["enabled"].as_bool().unwrap_or(false)
}

/// Whether `storage_sync` holds its own fields' fingerprint, which only a passed Test connection writes.
pub fn is_tested(sync: &Value) -> bool {
    let tested = sync.get("tested").and_then(Value::as_str);
    tested.is_some_and(|tested| SyncConfig::from_json(sync).is_ok_and(|cfg| cfg.fingerprint() == tested))
}

/// The bucket to sync with: the switch is on and the fields passed Test connection, even if hand-edited.
pub fn sync_config(cfg: &Config) -> Option<SyncConfig> {
    let sync = sync_value(cfg);
    let on = sync["enabled"].as_bool().unwrap_or(false) && is_tested(&sync);
    on.then(|| SyncConfig::from_json(&sync).ok()).flatten()
}

/// Tells bucket sync what Settings say now.
pub(crate) fn configure_sync(core: &Core, cfg: &Config) {
    let Some(sync) = &core.sync else {
        return;
    };
    let bucket = sync_config(cfg);
    // The key exists before the worker connects, so the worker and Show key never both make one. On
    // macOS a read waits on the keychain dialog, so its worker makes it under voice-sync's key lock.
    #[cfg(not(target_os = "macos"))]
    if bucket.is_some() {
        let made = {
            let _key = lock(&core.sync_rt.key);
            sync.show_key()
        };
        if let Err(e) = made {
            log::warn!("sync: no encryption key yet: {}", e.message);
        }
    }
    sync.configure(bucket);
}

/// Moves an old plain secret into `<data>/sync/bucket-secret.bin` (spec 2.3); whether `cfg` changed.
pub fn migrate_secret(cfg: &mut Config, sync: Option<&BucketSync>, data: &Path, keys: Arc<dyn Protector>) -> bool {
    let Some(object) = cfg.extra.get_mut(SYNC_KEY).and_then(Value::as_object_mut) else {
        return false;
    };
    let Some(secret) = object.get("secret").and_then(Value::as_str) else {
        return false;
    };
    if secret.is_empty() {
        object.remove("secret");
        return true;
    }
    let secret = voice_sync::Zeroizing::new(secret.to_string());
    // A secret that can't be stored stays where it is, so it isn't lost.
    let store = || KeyStore::new(&data.join(voice_sync::SYNC_DIR), keys).save_secret(&secret);
    if let Err(e) = sync.map_or_else(store, |sync| sync.save_secret(&secret)) {
        log::warn!("sync: the bucket secret stays in config.json: {}", e.message);
        return false;
    }
    object.remove("secret");
    log::info!("sync: moved the bucket secret out of config.json");
    true
}

/// Settings' `sync` (voice/ui/API.md): voice-sync's status, `screenRecording`, and `paused` for an untested switch.
pub(crate) fn sync_view(core: &Core) -> Value {
    let status = core.sync.as_ref().map(|sync| sync.status()).unwrap_or_else(|| SyncStatus {
        available: false,
        last_error: lock(&core.sync_rt.open_error).clone(),
        ..SyncStatus::default()
    });
    let paused = status.state == SyncState::Off && switch_on(&core.config());
    let mut view = serde_json::to_value(&status).unwrap_or_else(|_| json!({}));
    if paused {
        view["state"] = json!("paused");
    }
    // API.md shows the key's first 8 hex characters, enough to tell keys apart.
    if let Some(id) = view["key"]["id"].as_str() {
        view["key"]["id"] = json!(short_id(id));
    }
    view["screenRecording"] = json!(core.screen_recording());
    view
}

/// A key id as Settings show it: 8 hex characters.
pub fn short_id(id: &str) -> String {
    id.chars().take(8).collect()
}

/// An error of voice-sync as the page gets it: its code and English text.
pub fn api_error(error: &SyncError) -> crate::api::ApiError {
    crate::api::ApiError::new(error.code(), error.message.clone())
}

/// Retention's hold (spec 2.10): voice-sync's answer, `true` on errors, else the switch for a meeting
/// with media. It follows the switch, not the uploads: only turning it off lets held media go (D8).
pub fn holds(sync: Option<&BucketSync>, switch_on: bool, meeting: &str) -> bool {
    sync.map_or(switch_on, |sync| sync.holds_media(meeting, switch_on))
}

/// Below [`HOLD_FLOOR`] free, releases held media part by part, oldest first: meetings all in the bucket,
/// then the others' video, frames and audio, whose rows become `lost`. Whether anything went.
pub(crate) fn release_below_floor(core: &Core, held: &[String]) -> bool {
    let lib = core.meetings.library();
    let free = || core.svc.system.free_bytes(lib.root());
    if held.is_empty() || free().is_none_or(|free| free >= HOLD_FLOOR) {
        return false;
    }
    let sync = core.sync.as_deref();
    let reached = |id: &str, path: &str| sync.is_some_and(|s| s.in_bucket(id, path));
    // Per file: `has_waiting` also counts the transcript and manifest, and is `true` on queue errors.
    let all_reached =
        |id: &str, dir: &Path| MediaPart::ORDER.iter().all(|p| p.files(dir).iter().all(|f| reached(id, f)));
    let (in_bucket, waiting): (Vec<&String>, Vec<&String>) =
        held.iter().partition(|id| lib.dir(id).is_some_and(|dir| all_reached(id, dir.path())));
    let mut released = false;
    // Rows marked lost, and files removed that weren't in the bucket.
    let (mut lost, mut unsynced) = (0, 0);
    'meetings: for id in in_bucket.into_iter().chain(waiting) {
        let Some(dir) = lib.dir(id) else {
            continue;
        };
        for part in MediaPart::ORDER {
            if free().is_none_or(|free| free >= HOLD_FLOOR) {
                break 'meetings;
            }
            let missing = part.files(dir.path()).iter().filter(|p| !reached(id, p)).count();
            match release_held(lib, id, part) {
                Ok(0) => continue,
                Ok(bytes) => {
                    released = true;
                    unsynced += missing;
                    log::warn!(
                        "retention: the disk is almost full; removed {} of {id} ({bytes} bytes, {missing} files not in the bucket)",
                        part.kind()
                    );
                    lost += sync.map_or(0, |sync| sync.mark_lost(id, &[part.kind()]));
                }
                Err(e) => log::warn!("retention: {} of {id} stays: {e}", part.kind()),
            }
        }
    }
    if lost > 0 || unsynced > 0 {
        // Without rows to count (no sync store, or an unreadable queue) Settings can't say how much.
        let body = if lost > 0 { LOST_BODY } else { UNREADABLE_BODY };
        notify_daily(core, &core.sync_rt.lost_note, body);
    }
    released
}

/// After a day of failing uploads, one notification a day (spec 2.15).
pub(crate) fn check_failing(core: &Core) {
    let Some(status) = core.sync.as_ref().map(|sync| sync.status()) else {
        return;
    };
    let now = now_ms();
    let a_day = status.failing_since.is_some_and(|since| now.saturating_sub(since) >= DAY_MS);
    if status.state == SyncState::Failing && a_day {
        notify_daily(core, &core.sync_rt.failing_note, FAILING_BODY);
    }
}

fn notify_daily(core: &Core, last: &Mutex<Option<Instant>>, body: &str) {
    {
        let mut last = lock(last);
        if last.is_some_and(|at| at.elapsed() < DAY) {
            return;
        }
        *last = Some(Instant::now());
    }
    core.notify(NOTIFY_SYNC, body.to_string());
}

/// Remembers whether the last sweep held media, so a sync change can sweep again.
pub(crate) fn note_held(core: &Core, held: bool) {
    core.sync_rt.held.store(held, Ordering::SeqCst);
}
