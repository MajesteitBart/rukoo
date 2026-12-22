//! Hosts the bridge for Rukoo (voice/PROTOCOL.md): the server, `MeetingControl` over the controller and the meeting
//! library, and what Settings > Rukoo shows about the client.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Instant;

use serde_json::Value;
use voice_bridge::{BridgeServer, Clients, ControlError, EventLog, Handle, MediaOpenArgs, MeetingControl, Refused};
use voice_meetings::Held;
use voice_protocol::{
    retry_reasons, sync_reasons, ErrorCode, MeetingId, MeetingState, MeetingSummary, Refusal, ScreenMode, StartArgs,
    StartedBy, Status, StatusDiarization, SyncSettings, Track,
};
use voice_screen_files::frames::FrameIndex;
use voice_screen_files::media::{self, ClipCheck, MediaError};
use voice_screen_files::{paths, policy};
use voice_sync::{PullOrigin, SyncErrorKind};

use super::controller::Controller;
use super::screen::ScreenSupervisor;
use super::split::SplitService;
use crate::engine::lock;
use crate::media::{FrameFetch, MediaService};

type Reply<T> = Result<T, ControlError>;

/// What Rukoo's commands do.
pub struct Control {
    pub controller: Arc<Controller>,
    pub log: EventLog,
    pub dictating: Arc<AtomicBool>,
    pub screen: Arc<ScreenSupervisor>,
    /// Each meeting's frame index, read again when its journal grew.
    frames: Mutex<HashMap<String, (u64, Arc<FrameIndex>)>>,
    pub media: Arc<MediaService>,
    pub split: Arc<SplitService>,
    deleting: Mutex<()>,
    /// Starts a meeting's pipeline with the engine's options for `meeting.retry`, or says why the Settings don't let
    /// Voice transcribe now. Set once the engine is built.
    retry: OnceLock<RetryHook>,
    /// The engine, for the commands that change Settings: set once it exists.
    engine: OnceLock<Weak<crate::engine::Core>>,
}

/// What `meeting.retry` calls once the meeting may be transcribed again, with the hold on it that the pipeline it
/// starts keeps until it ends, or the reason the Settings don't let Voice transcribe now.
pub type RetryHook = Box<dyn Fn(&str, Held) -> Result<(), String> + Send + Sync>;

fn no_meeting() -> ControlError {
    ControlError::not_found("There is no meeting with that id.")
}

fn busy(message: &str) -> ControlError {
    ControlError::new(ErrorCode::Busy, message)
}

impl Control {
    pub fn new(
        controller: Arc<Controller>,
        screen: Arc<ScreenSupervisor>,
        log: EventLog,
        dictating: Arc<AtomicBool>,
        media: Arc<MediaService>,
        split: Arc<SplitService>,
    ) -> Control {
        let (frames, deleting, engine) = (Mutex::new(HashMap::new()), Mutex::new(()), OnceLock::new());
        Control { controller, log, dictating, screen, frames, media, split, deleting, retry: OnceLock::new(), engine }
    }

    /// Lets `meeting.retry` start a pipeline. Only the first call counts.
    pub fn set_retry(&self, hook: RetryHook) {
        let _ = self.retry.set(hook);
    }

    fn retry_meeting(&self, id: &str) -> Reply<()> {
        let library = self.controller.library();
        let (Some(dir), Some(snapshot)) = (library.dir(id), library.get(id, &self.log)) else {
            return Err(no_meeting());
        };
        let recording = || ControlError::busy(id, "The meeting is still recording.");
        if self.controller.current().is_some_and(|r| r.id == id) {
            return Err(recording());
        }
        // A log that says `processing` while the store saved the failure, as when Voice quit before a pipeline sent
        // that failure again to a restored meeting's log, is taken up as failed: nothing transcribes it.
        let saved_failed =
            voice_meetings::transcript::stored_outcome(dir.path()).is_some_and(|o| o.state == MeetingState::Failed);
        match snapshot["meeting"]["state"].as_str().and_then(MeetingState::parse) {
            // Transcribed now, after an earlier `meeting.retry` or at Voice's start: it goes on.
            Some(MeetingState::Processing) if !saved_failed => return Ok(()),
            Some(MeetingState::Processing | MeetingState::Failed) => {}
            Some(MeetingState::Done) => {
                return Err(ControlError::not_available("The meeting's transcript is complete."))
            }
            Some(MeetingState::Recording | MeetingState::Paused) | None => return Err(recording()),
        }
        // A diarization writes the meeting's transcript, as the pipeline would. The hold is taken under the lock a
        // diarization takes to start: one that runs now answers `busy` here, and none starts until the pipeline this
        // starts ends. Every refusal below drops it again.
        let held = self
            .split
            .hold_retry(id)
            .ok_or_else(|| ControlError::busy(id, "Voice is still telling the meeting's voices apart."))?;
        let missing = voice_meetings::needed_audio_missing(&dir)
            .map_err(|e| ControlError::failed(format!("Voice couldn't read the meeting's timeline: {e}")))?;
        if missing {
            return Err(ControlError::not_available(voice_meetings::AUDIO_MISSING).with_reason(retry_reasons::AUDIO));
        }
        let hook = self.retry.get().ok_or_else(|| ControlError::failed("Voice is still starting."))?;
        hook(id, Arc::new(held))
            .map_err(|reason| ControlError::not_available(reason).with_reason(retry_reasons::SETTINGS))
    }

    /// Lets `sync.settings.*` reach Settings once the engine exists.
    pub(crate) fn set_engine(&self, core: Weak<crate::engine::Core>) {
        let _ = self.engine.set(core);
    }

    fn engine(&self) -> Reply<Arc<crate::engine::Core>> {
        self.engine.get().and_then(Weak::upgrade).ok_or_else(|| ControlError::failed("Voice is starting or quitting."))
    }

    /// A folder renamed out of the library is a durable deletion intent, finished before the bridge accepts clients.
    pub fn recover_deletions(&self) {
        let Ok(entries) = fs::read_dir(self.controller.library().root()) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(id) = name.to_str().and_then(|name| name.strip_prefix(".deleted-")) else { continue };
            if MeetingId::parse(id).is_some() {
                if let Err(error) = self.delete_meeting(id) {
                    log::warn!("meeting: {id}: couldn't finish deletion: {}", error.message);
                }
            }
        }
    }

    pub(crate) fn delete_meeting(&self, id: &str) -> Reply<()> {
        self.delete_meeting_from(id, None)
    }

    /// Deletes the meeting. With `from`, a pulled deletion that counts only while sync uses the bucket and key it read.
    pub(crate) fn delete_meeting_from(&self, id: &str, from: Option<&PullOrigin<'_>>) -> Reply<()> {
        let _deleting = lock(&self.deleting);
        if MeetingId::parse(id).is_none() {
            return Err(no_meeting());
        }
        let root = self.controller.library().root();
        let (source, pending) = (root.join(id), root.join(format!(".deleted-{id}")));
        if !pending.is_dir() {
            let snapshot = self.controller.library().get(id, &self.log).ok_or_else(no_meeting)?;
            if self.controller.current().is_some_and(|r| r.id == id)
                || !matches!(snapshot["meeting"]["state"].as_str(), Some("done" | "failed"))
            {
                return Err(busy("Stop the meeting and let it finish saving before deleting it."));
            }
        }
        let moved = || busy("Bucket sync changed while the meeting was to be deleted.");
        if from.is_some_and(|from| !from.holds()) {
            return Err(moved());
        }
        if !media::forget_meeting(&source, || self.media.forget_meeting(id))? {
            return Err(busy("A video clip is still being prepared. Try deleting the meeting again when it finishes."));
        }
        let noted = match (self.media.bucket_sync(), from) {
            (Some(sync), from) => sync.mark_deleted(id, from).map_err(|e| match e.kind {
                SyncErrorKind::Off if from.is_some() => moved(),
                _ => ControlError::failed(e.message),
            }),
            (None, Some(_)) => Err(moved()),
            (None, None) => Ok(()),
        };
        if let Err(e) = noted {
            // The meeting stays: its media can be prepared and cut again.
            media::keep_meeting(&source);
            self.media.keep_meeting(id);
            return Err(e);
        }
        self.media.evict_meeting(id);
        if !pending.is_dir() {
            fs::rename(&source, &pending).map_err(|e| {
                ControlError::failed(format!("Voice couldn't remove the meeting from its library: {e}"))
            })?;
        }
        self.log.remove_meeting_by_user(id).map_err(|e| ControlError::failed(e.to_string()))?;
        fs::remove_dir_all(&pending)
            .map_err(|e| ControlError::failed(format!("Voice couldn't finish deleting the meeting: {e}")))?;
        lock(&self.frames).remove(id);
        Ok(())
    }

    pub fn status(&self) -> Status {
        Status {
            recording: self.controller.current().and_then(|r| MeetingId::parse(&r.id)),
            dictating: self.dictating.load(Ordering::SeqCst),
            screen_default: Some(self.controller.screen_default()),
            diarization: self.diarization(),
        }
    }

    /// `status.diarization`: the diarizer `speakers.diarize` would use now; `None` only before the engine exists.
    pub fn diarization(&self) -> Option<StatusDiarization> {
        Some(self.engine.get().and_then(Weak::upgrade)?.post_meeting().status())
    }

    fn meeting_dir(&self, id: &str) -> Reply<PathBuf> {
        self.controller.library().dir(id).map(|dir| dir.path().to_path_buf()).ok_or_else(no_meeting)
    }

    fn frame_index(&self, id: &str, dir: &Path) -> Reply<Arc<FrameIndex>> {
        let length = fs::metadata(paths::journal_path(dir)).map_or(0, |m| m.len());
        let mut cache = lock(&self.frames);
        if let Some((_, index)) = cache.get(id).filter(|(known, _)| *known == length) {
            return Ok(Arc::clone(index));
        }
        let index = FrameIndex::load(dir)
            .map_err(|e| ControlError::failed(format!("The screen journal can't be read: {e}")))?;
        let index = Arc::new(index);
        // A handful of meetings is plenty: Rukoo asks about the one it shows.
        if cache.len() >= 8 {
            cache.clear();
        }
        cache.insert(id.to_string(), (length, Arc::clone(&index)));
        Ok(index)
    }
}

/// A refusal of Settings as `sync.settings.*` answers it (voice/PROTOCOL.md).
fn sync_settings_error(error: crate::api::ApiError) -> ControlError {
    let (code, reason) = match error.code.as_str() {
        "recording_screen" => (ErrorCode::Busy, Some(sync_reasons::SCREEN)),
        "key_in_use" => (ErrorCode::Busy, Some(sync_reasons::KEY_IN_USE)),
        "applying" => (ErrorCode::Busy, Some(sync_reasons::APPLYING)),
        "settings" | "invalid_value" => (ErrorCode::Failed, Some(sync_reasons::SETTINGS)),
        "test" => (ErrorCode::Failed, Some(sync_reasons::TEST)),
        "secret" => (ErrorCode::Failed, Some(sync_reasons::SECRET)),
        _ => (ErrorCode::Failed, None),
    };
    let refusal = ControlError::new(code, error.message);
    match reason {
        Some(reason) => refusal.with_reason(reason),
        None => refusal,
    }
}

fn media_error(error: MediaError) -> ControlError {
    match error {
        MediaError::NotFound(message) => ControlError::not_found(message),
        MediaError::NotAvailable(message) => ControlError::not_available(message),
        MediaError::Failed(message) => ControlError::failed(message),
    }
}

/// `MeetingControl` commands that hand their arguments on; `$this` names `self` in each body.
macro_rules! delegate {
    ($this:ident; $($name:ident($($arg:ident: $ty:ty),*) -> $ret:ty => $body:expr;)+) => {
        $(fn $name(&self, $($arg: $ty),*) -> $ret {
            let $this = self;
            $body
        })+
    };
}

impl MeetingControl for Control {
    #[cfg(windows)]
    fn replay(&self, request: Value) -> Reply<Value> {
        self.engine()?.replay(request)
    }

    delegate! { this;
        delete(id: &str) -> Reply<()> => this.delete_meeting(id);
        retry(id: &str) -> Reply<()> => this.retry_meeting(id);
        start(args: StartArgs) -> Reply<String> => this.controller.start(args, StartedBy::Rukoo);
        stop(id: &str) -> Reply<()> => this.controller.stop(Some(id), "rukoo");
        pause(id: &str) -> Reply<()> => this.controller.pause(Some(id));
        resume(id: &str) -> Reply<()> => this.controller.resume(Some(id));
        mark(id: &str, label: Option<&str>) -> Reply<(String, u64)> => this.controller.mark(Some(id), label);
        list(limit: usize) -> Vec<MeetingSummary> => this.controller.library().list(limit);
        set_screen(id: &str, mode: ScreenMode, monitor: Option<&str>, deadline: Instant) -> Reply<Value> =>
            this.screen.set_mode(id, mode, monitor, deadline);
        screen(id: &str, deadline: Instant) -> Reply<Value> => this.screen.describe(id, deadline);
        select_monitor(id: &str, monitor: &str, deadline: Instant) -> Reply<String> =>
            this.screen.select(id, monitor, deadline);
        status() -> Status => Control::status(this);
        media_open(args: &MediaOpenArgs) -> Reply<Value> => this.media.open(args);
        media_read(media: &str, offset: u64, length: u64) -> Reply<Value> => this.media.read(media, offset, length);
        split_speakers(id: &str, track: Track) -> Reply<Value> => this.split.split(id, track);
        diarize_speakers(id: &str, track: Track, force: bool) -> Reply<Value> => this.split.diarize(id, track, force);
        speakers_status(id: &str, track: Track) -> Reply<Value> => this.split.status(id, track);
        prefetch_frames(id: &str) -> Reply<Value> => this.media.cache().prefetch_frames(id);
        keep_media(id: &str, keep: Option<bool>) -> Reply<Value> => this.media.cache().keep(id, keep);
    }

    fn pull_meetings(&self) {
        if let Some(sync) = self.media.bucket_sync() {
            sync.pull_now();
        }
    }

    fn sync_settings(&self) -> Reply<Option<SyncSettings>> {
        crate::settings::sync_settings_get(&self.engine()?).map_err(sync_settings_error)
    }

    fn use_sync_settings(&self, settings: &SyncSettings) -> Reply<()> {
        crate::settings::sync_settings_set(&self.engine()?, settings).map_err(sync_settings_error)
    }

    /// Keeps Rukoo's data in the meeting's folder for bucket sync, and logs it as this computer's copy.
    fn set_data(&self, id: &str, data: &voice_protocol::Object) -> Reply<()> {
        let dir = self.meeting_dir(id)?;
        let unkept = |e: &dyn std::fmt::Display| ControlError::failed(format!("Voice can't keep the data: {e}"));
        let text = serde_json::to_vec(data).map_err(|e| unkept(&e))?;
        let (path, part) =
            (dir.join(voice_sync::pull::DATA_FILE), dir.join(format!("{}.part", voice_sync::pull::DATA_FILE)));
        fs::write(&part, &text).and_then(|()| fs::rename(&part, &path)).map_err(|e| unkept(&e))?;
        if let Some(sync) = self.media.bucket_sync() {
            sync.nudge();
        }
        let event = serde_json::json!({ "writer": "local", "data": data });
        self.log
            .append(voice_protocol::events::MEETING_DATA, Some(id), event)
            .map_err(|e| ControlError::failed(e.to_string()))?;
        Ok(())
    }

    fn get(&self, id: &str) -> Reply<Value> {
        let mut snapshot = self.controller.library().get(id, &self.log).ok_or_else(no_meeting)?;
        snapshot["meeting"]["initialScreen"] = snapshot["meeting"]["screen"].clone();
        snapshot["meeting"]["screen"] = serde_json::to_value(self.screen.mode_of(id)).unwrap_or(Value::Null);
        Ok(snapshot)
    }

    fn frame(&self, id: &str, at: u64) -> Reply<Value> {
        let dir = self.meeting_dir(id)?;
        let (frames, _) = media::recorded(&dir);
        if !frames {
            return Err(ControlError::not_available("The meeting didn't record the screen."));
        }
        let index = self.frame_index(id, &dir)?;
        let mut reply = media::frame_reply(&dir, frames, at, &index).map_err(media_error)?;
        if !reply["image"].is_null() {
            if let Some(frame) = reply["frame"]["id"].as_str() {
                self.media.frame_used(id, &paths::frame_file(frame));
            }
            return Ok(reply);
        }
        // Not on this computer: it may come back from the bucket (PROTOCOL.md, frame.get).
        match self.media.fetch_frame(id, at) {
            FrameFetch::Ready => reply = media::frame_reply(&dir, frames, at, &index).map_err(media_error)?,
            FrameFetch::Pending => reply["pending"] = Value::Bool(true),
            FrameFetch::Unreachable => reply["inBucket"] = Value::Bool(true),
            FrameFetch::Gone => {}
        }
        Ok(reply)
    }

    fn clip(&self, id: &str, start: u64, end: u64, deadline: Instant) -> Reply<Value> {
        let dir = self.meeting_dir(id)?;
        let (_, video) = media::recorded(&dir);
        // A cut never eats into the screen recording's reserve (RUK-108 2.6); the slow check runs on its thread.
        let (screen, controller) = (Arc::clone(&self.screen), Arc::clone(&self.controller));
        let check: ClipCheck = Box::new(move |bytes| match screen.free_bytes() {
            Some(free) if !policy::reserve_ok(free, bytes, controller.current().is_some()) => {
                Err(MediaError::Failed("Not enough free disk space to cut a clip.".into()))
            }
            _ => Ok(()),
        });
        media::clip_reply(&dir, video, start, end, deadline, Some(check)).map_err(media_error)
    }

    fn protected(&self, id: &str) -> Reply<()> {
        self.meeting_dir(id)?;
        self.screen.ack(id);
        Ok(())
    }

    fn protected_for(&self, id: &str, request: Option<&str>, connection: u64) -> Reply<()> {
        self.meeting_dir(id)?;
        match request {
            Some(request) => self.screen.ack_mode(id, request, connection),
            None => self.screen.ack(id),
        }
        Ok(())
    }
}

/// Settings > Rukoo: who is connected, or why nobody is (voice/ui/API.md `rukoo`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RukooInfo {
    /// `connected`, `notRunning`, `rukooOutdated`, `voiceOutdated` or `refused`.
    pub state: &'static str,
    pub client_version: Option<String>,
    pub protocol: Option<u32>,
    /// The log's head minus the last event Rukoo has.
    pub behind: Option<u64>,
}

impl RukooInfo {
    pub fn connected(&self) -> bool {
        self.state == "connected"
    }
}

/// What the bridge's clients say about Rukoo. Pure, so it is tested without a server.
pub fn rukoo_info(clients: &Clients, head: u64) -> RukooInfo {
    let rukoo = clients.connected.iter().filter(|c| c.client == "rukoo").max_by_key(|c| c.connected_at);
    if let Some(client) = rukoo {
        return RukooInfo {
            state: "connected",
            client_version: client.client_version.clone().filter(|v| !v.is_empty()),
            protocol: Some(client.protocol),
            behind: Some(head.saturating_sub(client.sent)),
        };
    }
    // A refusal only counts until a client gets in again.
    let refused = clients.refused.as_ref().filter(|r| clients.last_admitted_at.is_none_or(|at| r.at > at));
    let state = match refused {
        Some(Refused { refusal: Refusal::BadToken, .. }) => "refused",
        // PROTOCOL.md, Versioning: the side with the older range needs the update.
        Some(Refused { refusal: Refusal::UnsupportedProtocol, protocol: Some(asked), .. })
            if *asked > u64::from(voice_protocol::PROTOCOL) =>
        {
            "voiceOutdated"
        }
        Some(Refused { refusal: Refusal::UnsupportedProtocol, .. }) => "rukooOutdated",
        _ => "notRunning",
    };
    RukooInfo { state, client_version: refused.and_then(|r| r.client_version.clone()), protocol: None, behind: None }
}

/// Rukoo clients whose `welcome` went out: an earlier `meeting.starting` lands in the replay, which Rukoo never acks.
fn rukoo_count(clients: &Clients) -> usize {
    clients.connected.iter().filter(|c| c.client == "rukoo" && c.welcomed).count()
}

/// The running server, which a new token replaces.
pub struct Bridge {
    log: EventLog,
    control: Arc<Control>,
    path: PathBuf,
    version: String,
    handle: Mutex<Option<Handle>>,
    /// A Rukoo got in during this app run, also through a server a new token replaced.
    seen: AtomicBool,
}

impl Bridge {
    #[cfg(windows)]
    pub(crate) fn protect_rolling(&self) -> Option<voice_bridge::RollingProtection> {
        lock(&self.handle).as_ref().map(Handle::protect_rolling)
    }

    pub fn protection_clients(&self) -> Vec<u64> {
        lock(&self.handle).as_ref().map_or_else(Vec::new, Handle::protection_clients)
    }

    /// The pids of the connected Rukoo clients that sent one, for `--exclude-pid`. macOS only.
    #[cfg(target_os = "macos")]
    pub fn rukoo_pids(&self) -> Vec<u32> {
        lock(&self.handle).as_ref().map_or_else(Vec::new, Handle::rukoo_pids)
    }

    pub fn start(log: EventLog, control: Arc<Control>, path: PathBuf, version: &str) -> Bridge {
        let (handle, seen) = (Mutex::new(None), AtomicBool::new(false));
        let bridge = Bridge { log, control, path, version: version.to_string(), handle, seen };
        let _ = bridge.listen();
        bridge
    }

    fn listen(&self) -> io::Result<()> {
        let control: Arc<dyn MeetingControl> = self.control.clone();
        let started = BridgeServer::start(self.log.clone(), control, &self.path, &self.version)?;
        *lock(&self.handle) = Some(started);
        Ok(())
    }

    pub fn port(&self) -> Option<u16> {
        lock(&self.handle).as_ref().map(Handle::port)
    }

    pub fn discovery_path(&self) -> &Path {
        &self.path
    }

    pub fn clients(&self) -> Clients {
        lock(&self.handle).as_ref().map(Handle::clients).unwrap_or_default()
    }

    pub fn rukoo(&self) -> RukooInfo {
        let clients = self.clients();
        self.note_seen(&clients);
        rukoo_info(&clients, self.log.head())
    }

    pub fn rukoo_clients(&self) -> usize {
        let clients = self.clients();
        self.note_seen(&clients);
        rukoo_count(&clients)
    }

    /// Whether a Rukoo completed `hello` earlier in this app run: one not connected now is probably reconnecting.
    pub fn rukoo_seen(&self) -> bool {
        self.note_seen(&self.clients());
        self.seen.load(Ordering::SeqCst)
    }

    /// A client with the token got in: in normal use only Rukoo, and another costs at most the reconnect wait.
    fn note_seen(&self, clients: &Clients) {
        if rukoo_count(clients) > 0 || clients.last_admitted_at.is_some() {
            self.seen.store(true, Ordering::SeqCst);
        }
    }

    /// A new token restarts the server, with a new discovery file Rukoo reconnects with (PROTOCOL.md, Connecting).
    pub fn new_token(&self) -> io::Result<()> {
        self.note_seen(&self.clients());
        self.stop();
        self.listen()
    }

    pub fn stop(&self) {
        let handle = lock(&self.handle).take();
        if let Some(handle) = handle {
            handle.shutdown();
        }
    }
}
