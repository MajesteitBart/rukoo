//! Media fetched back from the bucket in the background: `media.prefetch`, `media.keep`, the cache limit.
//! One `media-behind` thread fetches a file at a time and waits while `media.open` prepares.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use voice_bridge::ControlError;
use voice_meetings::MediaPart;
use voice_sync::BucketSync;

use crate::media::MediaService;
use crate::meetings::controller::Controller;

/// How long [`MediaCache::forget`] waits for the fetch of a meeting that is being deleted.
const FORGET_WAIT: Duration = Duration::from_secs(10);
/// While `media.open` prepares, the background fetch looks again this often.
const YIELD: Duration = Duration::from_millis(100);
/// A stalled kept download is tried again at most this often when Rukoo asks how it stands.
const RETRY_STALLED: Duration = Duration::from_secs(30);

/// `Frames`: the meeting's frame images. `All`: all its media, which the user keeps here.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Task {
    Frames(String),
    All(String),
}

impl Task {
    fn meeting(&self) -> &str {
        match self {
            Task::Frames(id) | Task::All(id) => id,
        }
    }
}

#[derive(Default)]
struct Inner {
    queue: VecDeque<Task>,
    running: bool,
    /// The meeting the thread fetches for now, and the flag that stops that fetch.
    current: Option<(String, Arc<AtomicBool>)>,
    /// Kept meetings whose download stopped before it was complete, and when.
    stalled: HashMap<String, Instant>,
    /// Meetings being deleted: nothing is queued for them again.
    forgotten: HashSet<String>,
}

/// Background fetches and the cache limit.
pub struct MediaCache {
    sync: Option<Arc<BucketSync>>,
    controller: Arc<Controller>,
    media: Weak<MediaService>,
    /// Bytes; 0 until the engine sets it from Settings.
    limit: AtomicU64,
    /// Bytes a frame fetched ahead made room for and is fetching now: every trim leaves them free.
    reserved: AtomicU64,
    inner: Mutex<Inner>,
    idle: Condvar,
    stopping: AtomicBool,
    this: Weak<MediaCache>,
}

impl MediaCache {
    pub(crate) fn new(
        sync: Option<Arc<BucketSync>>,
        controller: Arc<Controller>,
        media: Weak<MediaService>,
    ) -> Arc<MediaCache> {
        Arc::new_cyclic(|this| MediaCache {
            sync,
            controller,
            media,
            limit: AtomicU64::new(0),
            reserved: AtomicU64::new(0),
            inner: Mutex::new(Inner::default()),
            idle: Condvar::new(),
            stopping: AtomicBool::new(false),
            this: this.clone(),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The cache limit in bytes, from Settings > Storage.
    pub fn set_limit(&self, bytes: u64) {
        self.limit.store(bytes, Ordering::SeqCst);
    }

    /// Removes media over the limit, least recently used first, except what a media job reads now.
    pub fn trim(&self) -> u64 {
        let limit = self.limit.load(Ordering::SeqCst);
        self.sync.as_ref().filter(|_| limit > 0).map_or(0, |sync| {
            sync.trim_cache(limit.saturating_sub(self.reserved.load(Ordering::SeqCst)), &|m, p| self.in_use(m, p))
        })
    }

    fn in_use(&self, meeting: &str, path: &str) -> bool {
        self.media.upgrade().is_some_and(|media| media.in_use(meeting, path))
    }

    /// Bytes of fetched media the limit counts now.
    pub fn bytes(&self) -> u64 {
        self.sync.as_ref().map_or(0, |sync| sync.cache_bytes())
    }

    /// `media.prefetch`: queues the meeting's frame images that aren't here, while sync can fetch.
    pub fn prefetch_frames(&self, meeting: &str) -> Result<Value, ControlError> {
        self.meeting_exists(meeting)?;
        if self.sync.as_ref().is_some_and(|sync| sync.can_fetch()) {
            self.push(Task::Frames(meeting.to_owned()));
        }
        Ok(json!({}))
    }

    /// `media.keep`: with `keep`, stores the choice and starts or stops the download; then how it stands.
    pub fn keep(&self, meeting: &str, keep: Option<bool>) -> Result<Value, ControlError> {
        self.meeting_exists(meeting)?;
        let Some(sync) = &self.sync else {
            return Err(ControlError::not_available("Keeping media on this computer needs bucket sync."));
        };
        if let Some(keep) = keep {
            sync.set_kept(meeting, keep).map_err(|e| ControlError::failed(e.message))?;
            self.lock().stalled.remove(meeting);
            if keep {
                self.push(Task::All(meeting.to_owned()));
            } else {
                // What the meeting fetched counts against the limit again.
                self.trim_soon();
            }
        }
        Ok(self.state(meeting))
    }

    /// `{ keep, have, total, stalled }`; asking about a stalled download retries it now and then.
    fn state(&self, meeting: &str) -> Value {
        let kept = self.sync.as_ref().is_some_and(|sync| sync.kept().iter().any(|id| id == meeting));
        let (have, total) = self.sizes(meeting);
        let mut stalled = false;
        if kept && have < total {
            let can_fetch = self.sync.as_ref().is_some_and(|sync| sync.can_fetch());
            let retry = {
                let inner = self.lock();
                let busy = inner.current.as_ref().is_some_and(|(id, _)| id == meeting)
                    || inner.queue.iter().any(|t| t.meeting() == meeting);
                let since = inner.stalled.get(meeting).copied();
                stalled = !can_fetch || since.is_some();
                !busy && can_fetch && since.is_none_or(|at| at.elapsed() >= RETRY_STALLED)
            };
            if retry {
                self.push(Task::All(meeting.to_owned()));
            }
        }
        json!({ "keep": kept, "have": have, "total": total, "stalled": stalled })
    }

    /// Bytes of the meeting's media here, and here plus what only the bucket has.
    fn sizes(&self, meeting: &str) -> (u64, u64) {
        let Some(dir) = self.controller.library().dir(meeting) else {
            return (0, 0);
        };
        let sizes: HashMap<String, u64> = MediaPart::ORDER
            .iter()
            .flat_map(|part| part.files(dir.path()))
            .filter_map(|path| fs::metadata(dir.path().join(&path)).ok().map(|meta| (path, meta.len())))
            .collect();
        let have = sizes.values().sum();
        let in_bucket = self.sync.as_ref().map(|sync| sync.media_in_bucket(meeting)).unwrap_or_default();
        let only_bucket: u64 =
            in_bucket.into_iter().filter(|(path, _)| !sizes.contains_key(path)).map(|(_, b)| b).sum();
        (have, have + only_bucket)
    }

    /// Kept meetings that miss media are queued again: at start and at each retention sweep.
    pub fn resume(&self) {
        let Some(sync) = self.sync.as_ref().filter(|sync| sync.can_fetch()) else {
            return;
        };
        for meeting in sync.kept() {
            let (have, total) = self.sizes(&meeting);
            if have < total {
                self.push(Task::All(meeting));
            }
        }
    }

    /// The meeting is being deleted: its fetches stop first, or `busy` and the meeting stays as it was.
    pub(crate) fn forget(&self, meeting: &str) -> Result<(), ControlError> {
        let mut inner = self.lock();
        inner.forgotten.insert(meeting.to_owned());
        inner.queue.retain(|t| t.meeting() != meeting);
        inner.stalled.remove(meeting);
        let deadline = Instant::now() + FORGET_WAIT;
        while let Some((_, cancel)) = inner.current.as_ref().filter(|(current, _)| current == meeting) {
            cancel.store(true, Ordering::SeqCst);
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                // The deletion doesn't go ahead: nothing may stay refused for the meeting.
                inner.forgotten.remove(meeting);
                return Err(ControlError::new(
                    voice_protocol::ErrorCode::Busy,
                    "Voice is still fetching this meeting's media. Try deleting it again in a moment.",
                ));
            }
            inner = self.idle.wait_timeout(inner, left).unwrap_or_else(PoisonError::into_inner).0;
        }
        Ok(())
    }

    /// Undoes [`forget`](Self::forget) for a deletion that didn't go ahead.
    pub(crate) fn unforget(&self, meeting: &str) {
        self.lock().forgotten.remove(meeting);
    }

    /// Stops the background fetch at its next step.
    pub fn shutdown(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        let mut inner = self.lock();
        inner.queue.clear();
        if let Some((_, cancel)) = &inner.current {
            cancel.store(true, Ordering::SeqCst);
        }
    }

    fn meeting_exists(&self, meeting: &str) -> Result<(), ControlError> {
        if self.lock().forgotten.contains(meeting) || self.controller.library().dir(meeting).is_none() {
            return Err(ControlError::not_found("There is no meeting with that id."));
        }
        Ok(())
    }

    /// Trims on a thread of its own, so the caller never waits for the files it removes.
    fn trim_soon(&self) {
        if let Some(this) = self.this.upgrade() {
            let _ = thread::Builder::new().name("media-trim".into()).spawn(move || this.trim());
        }
    }

    /// Queues a task unless the same one waits, and starts the thread when none runs.
    fn push(&self, task: Task) {
        if self.stopping.load(Ordering::SeqCst) {
            return;
        }
        let spawn = {
            let mut inner = self.lock();
            if inner.forgotten.contains(task.meeting()) || inner.queue.contains(&task) {
                return;
            }
            inner.queue.push_back(task);
            !std::mem::replace(&mut inner.running, true)
        };
        let this = self.this.clone();
        if spawn && thread::Builder::new().name("media-behind".into()).spawn(move || run_loop(this)).is_err() {
            let mut inner = self.lock();
            inner.running = false;
            inner.queue.clear();
        }
    }

    /// Fetches the task's missing files one at a time; `true` when it stopped for a reason that can pass.
    fn run(&self, task: &Task, cancel: &AtomicBool) -> bool {
        let Some(sync) = &self.sync else {
            return false;
        };
        let meeting = task.meeting();
        let rank =
            |p: &str| ["audio/", "screen/frames/", "screen/video/"].iter().position(|d| p.starts_with(d)).unwrap_or(3);
        let mut files = sync.media_in_bucket(meeting);
        files.retain(|(path, _)| matches!(task, Task::All(_)) || path.starts_with("screen/frames/"));
        files.sort_by(|(a, _), (b, _)| rank(a).cmp(&rank(b)).then_with(|| a.cmp(b)));
        let stop = || self.stopping.load(Ordering::SeqCst) || cancel.load(Ordering::SeqCst);
        // Frames fetched ahead make room only among media used before the task began, never its own.
        let began = sync.now();
        for (path, bytes) in files {
            if stop() {
                return false;
            }
            let Some(dir) = self.controller.library().dir(meeting) else {
                return false;
            };
            // What Rukoo asks for now goes first, and may bring this file or fill the cache.
            while self.media.upgrade().is_some_and(|media| media.busy()) {
                if stop() {
                    return false;
                }
                thread::sleep(YIELD);
            }
            if dir.path().join(&path).is_file() {
                continue;
            }
            if matches!(task, Task::All(_)) && !sync.kept().iter().any(|id| id == meeting) {
                return false;
            }
            if !sync.can_fetch() {
                return true;
            }
            // Unasked frames come only while they fit the limit; their room stays reserved until here.
            let limit = self.limit.load(Ordering::SeqCst);
            let ahead = matches!(task, Task::Frames(_)) && limit > 0;
            let reserved = ahead.then(|| Reserved::new(&self.reserved, bytes));
            if ahead && !sync.cache_room(limit, bytes, began, &|m, p| self.in_use(m, p)) {
                log::info!("media: fetching {meeting}'s frames ahead stopped at the cache limit");
                return false;
            }
            let fetched = sync.ensure_local(meeting, std::slice::from_ref(&path), cancel);
            drop(reserved);
            if let Err(e) = fetched {
                if stop() {
                    return false;
                }
                log::info!("media: fetching {meeting} in the background stopped: {e}");
                return true;
            }
            // A read meanwhile may have kept the cache from making room: fetching ahead stops while over.
            if ahead && !sync.cache_room(limit, 0, began, &|m, p| self.in_use(m, p)) {
                log::info!("media: fetching {meeting}'s frames ahead stopped at the cache limit");
                return false;
            }
        }
        false
    }
}

/// Bytes added to [`MediaCache::reserved`] while it lives: the total, and its share.
struct Reserved<'a>(&'a AtomicU64, u64);

impl<'a> Reserved<'a> {
    fn new(total: &'a AtomicU64, bytes: u64) -> Reserved<'a> {
        total.fetch_add(bytes, Ordering::SeqCst);
        Reserved(total, bytes)
    }
}

impl Drop for Reserved<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(self.1, Ordering::SeqCst);
    }
}

/// The `media-behind` thread: runs queued tasks until none is left.
fn run_loop(cache: Weak<MediaCache>) {
    crate::platform::background_thread();
    while let Some(this) = cache.upgrade() {
        let (task, cancel) = {
            let mut inner = this.lock();
            let Some(task) = inner.queue.pop_front() else {
                inner.running = false;
                return;
            };
            let cancel = Arc::new(AtomicBool::new(false));
            inner.current = Some((task.meeting().to_owned(), Arc::clone(&cancel)));
            (task, cancel)
        };
        let stalled = catch_unwind(AssertUnwindSafe(|| this.run(&task, &cancel))).unwrap_or_else(|_| {
            log::error!("media: a background fetch panicked");
            true
        });
        let mut inner = this.lock();
        inner.current = None;
        if let Task::All(meeting) = &task {
            if stalled {
                inner.stalled.insert(meeting.clone(), Instant::now());
            } else {
                inner.stalled.remove(meeting);
            }
        }
        this.idle.notify_all();
    }
}
