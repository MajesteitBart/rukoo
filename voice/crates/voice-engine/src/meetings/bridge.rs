//! Hosts the bridge for Rukoo (voice/PROTOCOL.md): the server, `MeetingControl` over the
//! controller and the meeting library, and what Settings > Rukoo shows about the client.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError, Weak};
use std::time::Instant;

use serde_json::Value;
#[cfg(target_os = "macos")]
use voice_bridge::RukooWindows;
use voice_bridge::{
    BridgeServer, Clients, ControlError, EventLog, Handle, MediaOpenArgs, MeetingControl, Refused,
};
use voice_meetings::Held;
use voice_protocol::{
    retry_reasons, sync_reasons, ErrorCode, MeetingId, MeetingState, MeetingSummary, Refusal,
    StartArgs, StartedBy, Status, StatusDiarization, SyncSettings, Track,
};
use voice_screen_files::frames::FrameIndex;
use voice_screen_files::media::{self, ClipCheck, MediaError};
use voice_screen_files::{paths, policy};
use voice_sync::{PullOrigin, SyncErrorKind};

use super::controller::Controller;
use super::screen::ScreenSupervisor;
use super::split::SplitService;
use crate::media::{FrameFetch, MediaService};

/// What Rukoo's commands do.
pub struct Control {
    pub controller: Arc<Controller>,
    pub log: EventLog,
    pub dictating: Arc<AtomicBool>,
    pub screen: Arc<ScreenSupervisor>,
    /// Each meeting's frame index, read again when its journal grew.
    frames: Mutex<HashMap<String, (u64, Arc<FrameIndex>)>>,
    /// `media.open` and `media.read`.
    pub media: Arc<MediaService>,
    /// `speakers.split`, `speakers.diarize` and `speakers.status`.
    pub split: Arc<SplitService>,
    deleting: Mutex<()>,
    /// Starts a meeting's pipeline with the engine's options, for `meeting.retry`, or says why
    /// the Settings don't let Voice transcribe now. Set once the engine is built.
    retry: OnceLock<RetryHook>,
    /// The engine, for the commands that change Settings: set once it exists.
    engine: OnceLock<Weak<crate::engine::Core>>,
}

/// What `meeting.retry` calls once the meeting may be transcribed again, with the hold on it that
/// the pipeline it starts keeps until it ends, or the reason the Settings don't let Voice
/// transcribe now.
pub type RetryHook = Box<dyn Fn(&str, Held) -> Result<(), String> + Send + Sync>;

impl Control {
    pub fn new(
        controller: Arc<Controller>,
        screen: Arc<ScreenSupervisor>,
        log: EventLog,
        dictating: Arc<AtomicBool>,
        media: Arc<MediaService>,
        split: Arc<SplitService>,
    ) -> Control {
        Control {
            controller,
            log,
            dictating,
            screen,
            frames: Mutex::new(HashMap::new()),
            media,
            split,
            deleting: Mutex::new(()),
            engine: OnceLock::new(),
            retry: OnceLock::new(),
        }
    }

    /// Lets `sync.settings.*` reach Settings once the engine exists.
    pub(crate) fn set_engine(&self, core: Weak<crate::engine::Core>) {
        let _ = self.engine.set(core);
    }

    fn engine(&self) -> Result<Arc<crate::engine::Core>, ControlError> {
        self.engine
            .get()
            .and_then(Weak::upgrade)
            .ok_or_else(|| ControlError::failed("Voice is starting or quitting."))
    }

    /// Lets `meeting.retry` start a pipeline. Only the first call counts.
    pub fn set_retry(&self, hook: RetryHook) {
        let _ = self.retry.set(hook);
    }

    fn retry_meeting(&self, id: &str) -> Result<(), ControlError> {
        let library = self.controller.library();
        let (Some(dir), Some(snapshot)) = (library.dir(id), library.get(id, &self.log)) else {
            return Err(ControlError::not_found("There is no meeting with that id."));
        };
        let state = snapshot["meeting"]["state"]
            .as_str()
            .and_then(MeetingState::parse);
        if self.controller.current().is_some_and(|r| r.id == id) {
            return Err(ControlError::busy(id, "The meeting is still recording."));
        }
        // A log that says `processing` while the store saved the failure, as when Voice quit
        // before a pipeline sent that failure again to a restored meeting's log, is taken up as
        // failed: nothing transcribes it.
        let saved_failed = voice_meetings::transcript::stored_outcome(dir.path())
            .is_some_and(|outcome| outcome.state == MeetingState::Failed);
        match state {
            // Transcribed now, after an earlier `meeting.retry` or at Voice's start: it goes on.
            Some(MeetingState::Processing) if !saved_failed => return Ok(()),
            Some(MeetingState::Processing | MeetingState::Failed) => {}
            Some(MeetingState::Done) => {
                return Err(ControlError::not_available(
                    "The meeting's transcript is complete.",
                ))
            }
            Some(MeetingState::Recording | MeetingState::Paused) | None => {
                return Err(ControlError::busy(id, "The meeting is still recording."))
            }
        }
        // A diarization of the meeting writes its transcript, as the pipeline would. The hold is
        // taken under the lock a diarization takes to start: one that runs now answers `busy`
        // here, and none starts until the pipeline this starts ends. Every refusal below drops
        // it again.
        let held = self.split.hold_retry(id).ok_or_else(|| {
            ControlError::busy(id, "Voice is still telling the meeting's voices apart.")
        })?;
        let missing = voice_meetings::needed_audio_missing(&dir).map_err(|e| {
            ControlError::failed(format!("Voice couldn't read the meeting's timeline: {e}"))
        })?;
        if missing {
            return Err(ControlError::not_available(voice_meetings::AUDIO_MISSING)
                .with_reason(retry_reasons::AUDIO));
        }
        let hook = self
            .retry
            .get()
            .ok_or_else(|| ControlError::failed("Voice is still starting."))?;
        hook(id, Arc::new(held)).map_err(|reason| {
            ControlError::not_available(reason).with_reason(retry_reasons::SETTINGS)
        })
    }

    /// A folder renamed out of the library is a durable deletion intent. Finish it after a
    /// crash before the bridge accepts clients; only validated ids under the library qualify.
    pub fn recover_deletions(&self) {
        let Ok(entries) = fs::read_dir(self.controller.library().root()) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(id) = name
                .to_str()
                .and_then(|name| name.strip_prefix(".deleted-"))
            else {
                continue;
            };
            if MeetingId::parse(id).is_some() {
                if let Err(error) = self.delete_meeting(id) {
                    log::warn!("meeting: {id}: couldn't finish deletion: {}", error.message);
                }
            }
        }
    }

    pub(crate) fn delete_meeting(&self, id: &str) -> Result<(), ControlError> {
        self.delete_meeting_from(id, None)
    }

    /// Deletes the meeting. With `from`, the deletion is another computer's that a pull read, and
    /// it counts only while sync still uses the bucket and key the pull read it from: bucket sync
    /// checks that as it notes the deletion, before anything here goes.
    pub(crate) fn delete_meeting_from(
        &self,
        id: &str,
        from: Option<&PullOrigin<'_>>,
    ) -> Result<(), ControlError> {
        let _deleting = self.deleting.lock().unwrap_or_else(PoisonError::into_inner);
        if MeetingId::parse(id).is_none() {
            return Err(ControlError::not_found("There is no meeting with that id."));
        }
        let root = self.controller.library().root();
        let source = root.join(id);
        let pending = root.join(format!(".deleted-{id}"));
        if !pending.is_dir() {
            let snapshot = self
                .controller
                .library()
                .get(id, &self.log)
                .ok_or_else(|| ControlError::not_found("There is no meeting with that id."))?;
            if self.controller.current().is_some_and(|r| r.id == id)
                || !matches!(
                    snapshot["meeting"]["state"].as_str(),
                    Some("done" | "failed")
                )
            {
                return Err(ControlError::new(
                    voice_protocol::ErrorCode::Busy,
                    "Stop the meeting and let it finish saving before deleting it.",
                ));
            }
        }
        let moved = || {
            ControlError::new(
                voice_protocol::ErrorCode::Busy,
                "Bucket sync changed while the meeting was to be deleted.",
            )
        };
        if from.is_some_and(|from| !from.holds()) {
            return Err(moved());
        }
        if !media::forget_meeting(&source, || self.media.forget_meeting(id))? {
            return Err(ControlError::new(voice_protocol::ErrorCode::Busy, "A video clip is still being prepared. Try deleting the meeting again when it finishes."));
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
                ControlError::failed(format!(
                    "Voice couldn't remove the meeting from its library: {e}"
                ))
            })?;
        }
        self.log
            .remove_meeting_by_user(id)
            .map_err(|e| ControlError::failed(e.to_string()))?;
        fs::remove_dir_all(&pending).map_err(|e| {
            ControlError::failed(format!("Voice couldn't finish deleting the meeting: {e}"))
        })?;
        self.frames
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(id);
        Ok(())
    }

    pub fn status(&self) -> Status {
        Status {
            recording: self
                .controller
                .current()
                .and_then(|r| MeetingId::parse(&r.id)),
            dictating: self.dictating.load(Ordering::SeqCst),
            screen_default: Some(self.controller.screen_default()),
            diarization: self.diarization(),
            rukoo_windows: self.screen.rukoo_windows(),
        }
    }

    /// `status.diarization`: the diarizer `speakers.diarize` would use now and whether it can
    /// run. `None` only in the moment before the engine exists, as from a Voice without it.
    pub fn diarization(&self) -> Option<StatusDiarization> {
        let core = self.engine.get().and_then(Weak::upgrade)?;
        Some(core.post_meeting().status())
    }

    fn meeting_dir(&self, id: &str) -> Result<PathBuf, ControlError> {
        self.controller
            .library()
            .dir(id)
            .map(|dir| dir.path().to_path_buf())
            .ok_or_else(|| ControlError::not_found("There is no meeting with that id."))
    }

    /// The meeting's frame index, read again only when its journal grew.
    fn frame_index(&self, id: &str, dir: &Path) -> Result<Arc<FrameIndex>, ControlError> {
        let length = fs::metadata(paths::journal_path(dir)).map_or(0, |m| m.len());
        let mut cache = self.frames.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((known, index)) = cache.get(id) {
            if *known == length {
                return Ok(Arc::clone(index));
            }
        }
        let index =
            Arc::new(FrameIndex::load(dir).map_err(|e| {
                ControlError::failed(format!("The screen journal can't be read: {e}"))
            })?);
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

impl MeetingControl for Control {
    fn delete(&self, id: &str) -> Result<(), ControlError> {
        self.delete_meeting(id)
    }

    fn retry(&self, id: &str) -> Result<(), ControlError> {
        self.retry_meeting(id)
    }
    fn pull_meetings(&self) {
        if let Some(sync) = self.media.bucket_sync() {
            sync.pull_now();
        }
    }
    fn sync_settings(&self) -> Result<Option<SyncSettings>, ControlError> {
        crate::settings::sync_settings_get(&self.engine()?).map_err(sync_settings_error)
    }
    fn use_sync_settings(&self, settings: &SyncSettings) -> Result<(), ControlError> {
        crate::settings::sync_settings_set(&self.engine()?, settings).map_err(sync_settings_error)
    }
    /// Keeps what Rukoo owns of the meeting in its folder, where bucket sync takes it up for the
    /// user's other computers, and gives it back as this computer's copy in the event log, so a
    /// Rukoo whose profile is new gets it too.
    fn set_data(&self, id: &str, data: &voice_protocol::Object) -> Result<(), ControlError> {
        let dir = self.meeting_dir(id)?;
        let text = serde_json::to_vec(data)
            .map_err(|e| ControlError::failed(format!("Voice can't keep the data: {e}")))?;
        let path = dir.join(voice_sync::pull::DATA_FILE);
        let part = dir.join(format!("{}.part", voice_sync::pull::DATA_FILE));
        fs::write(&part, &text)
            .and_then(|()| fs::rename(&part, &path))
            .map_err(|e| ControlError::failed(format!("Voice can't keep the data: {e}")))?;
        if let Some(sync) = self.media.bucket_sync() {
            sync.nudge();
        }
        self.log
            .append(
                voice_protocol::events::MEETING_DATA,
                Some(id),
                serde_json::json!({ "writer": "local", "data": data }),
            )
            .map_err(|e| ControlError::failed(e.to_string()))?;
        Ok(())
    }
    fn start(&self, args: StartArgs) -> Result<String, ControlError> {
        self.controller.start(args, StartedBy::Rukoo)
    }

    fn stop(&self, id: &str) -> Result<(), ControlError> {
        self.controller.stop(Some(id), "rukoo")
    }

    fn pause(&self, id: &str) -> Result<(), ControlError> {
        self.controller.pause(Some(id))
    }

    fn resume(&self, id: &str) -> Result<(), ControlError> {
        self.controller.resume(Some(id))
    }

    fn mark(&self, id: &str, label: Option<&str>) -> Result<(String, u64), ControlError> {
        self.controller.mark(Some(id), label)
    }

    fn list(&self, limit: usize) -> Vec<MeetingSummary> {
        self.controller.library().list(limit)
    }

    fn get(&self, id: &str) -> Result<Value, ControlError> {
        let mut snapshot = self
            .controller
            .library()
            .get(id, &self.log)
            .ok_or_else(|| ControlError::not_found("There is no meeting with that id."))?;
        snapshot["meeting"]["initialScreen"] = snapshot["meeting"]["screen"].clone();
        snapshot["meeting"]["screen"] =
            serde_json::to_value(self.screen.mode_of(id)).unwrap_or(Value::Null);
        Ok(snapshot)
    }

    fn frame(&self, id: &str, at: u64) -> Result<Value, ControlError> {
        let dir = self.meeting_dir(id)?;
        let (frames, _) = media::recorded(&dir);
        if !frames {
            return Err(ControlError::not_available(
                "The meeting didn't record the screen.",
            ));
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
            FrameFetch::Ready => {
                reply = media::frame_reply(&dir, frames, at, &index).map_err(media_error)?;
            }
            FrameFetch::Pending => reply["pending"] = Value::Bool(true),
            FrameFetch::Unreachable => reply["inBucket"] = Value::Bool(true),
            FrameFetch::Gone => {}
        }
        Ok(reply)
    }

    fn clip(
        &self,
        id: &str,
        start: u64,
        end: u64,
        deadline: Instant,
    ) -> Result<Value, ControlError> {
        let dir = self.meeting_dir(id)?;
        let (_, video) = media::recorded(&dir);
        // A cut never eats into the free space the screen recording keeps (RUK-108 2.6). Its
        // input is known only once the journal is read and the video files are indexed, which
        // takes a while for a long meeting on a slow disk, so the check runs on the cut's thread
        // and this answers by `deadline` all the same.
        let screen = Arc::clone(&self.screen);
        let controller = Arc::clone(&self.controller);
        let check: ClipCheck = Box::new(move |bytes| match screen.free_bytes() {
            Some(free) if !policy::reserve_ok(free, bytes, controller.current().is_some()) => Err(
                MediaError::Failed("Not enough free disk space to cut a clip.".into()),
            ),
            _ => Ok(()),
        });
        media::clip_reply(&dir, video, start, end, deadline, Some(check)).map_err(media_error)
    }

    fn protected(&self, id: &str) -> Result<(), ControlError> {
        self.meeting_dir(id)?;
        self.screen.ack(id);
        Ok(())
    }

    fn protected_for(
        &self,
        id: &str,
        request: Option<&str>,
        connection: u64,
    ) -> Result<(), ControlError> {
        self.meeting_dir(id)?;
        match request {
            Some(request) => self.screen.ack_mode(id, request, connection),
            None => self.screen.ack(id),
        }
        Ok(())
    }

    fn set_screen(
        &self,
        id: &str,
        mode: voice_protocol::ScreenMode,
        monitor: Option<&str>,
        deadline: Instant,
    ) -> Result<Value, ControlError> {
        self.screen.set_mode(id, mode, monitor, deadline)
    }

    fn screen(&self, id: &str, deadline: Instant) -> Result<Value, ControlError> {
        self.screen.describe(id, deadline)
    }

    fn select_monitor(
        &self,
        id: &str,
        monitor: &str,
        deadline: Instant,
    ) -> Result<String, ControlError> {
        self.screen.select(id, monitor, deadline)
    }

    fn status(&self) -> Status {
        Control::status(self)
    }

    fn media_open(&self, args: &MediaOpenArgs) -> Result<Value, ControlError> {
        self.media.open(args)
    }

    fn media_read(&self, media: &str, offset: u64, length: u64) -> Result<Value, ControlError> {
        self.media.read(media, offset, length)
    }

    fn split_speakers(&self, id: &str, track: Track) -> Result<Value, ControlError> {
        self.split.split(id, track)
    }

    fn diarize_speakers(&self, id: &str, track: Track, force: bool) -> Result<Value, ControlError> {
        self.split.diarize(id, track, force)
    }

    fn speakers_status(&self, id: &str, track: Track) -> Result<Value, ControlError> {
        self.split.status(id, track)
    }

    fn prefetch_frames(&self, id: &str) -> Result<Value, ControlError> {
        self.media.cache().prefetch_frames(id)
    }

    fn keep_media(&self, id: &str, keep: Option<bool>) -> Result<Value, ControlError> {
        self.media.cache().keep(id, keep)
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
    let rukoo = clients
        .connected
        .iter()
        .filter(|c| c.client == "rukoo")
        .max_by_key(|c| c.connected_at);
    if let Some(client) = rukoo {
        return RukooInfo {
            state: "connected",
            client_version: client.client_version.clone().filter(|v| !v.is_empty()),
            protocol: Some(client.protocol),
            behind: Some(head.saturating_sub(client.sent)),
        };
    }
    // A refusal only counts until a client gets in again.
    let refused = clients
        .refused
        .as_ref()
        .filter(|r| clients.last_admitted_at.is_none_or(|at| r.at > at));
    let state = match refused {
        Some(Refused {
            refusal: Refusal::BadToken,
            ..
        }) => "refused",
        // PROTOCOL.md, Versioning: the side with the older range needs the update.
        Some(Refused {
            refusal: Refusal::UnsupportedProtocol,
            protocol: Some(asked),
            ..
        }) if *asked > u64::from(voice_protocol::PROTOCOL) => "voiceOutdated",
        Some(Refused {
            refusal: Refusal::UnsupportedProtocol,
            ..
        }) => "rukooOutdated",
        _ => "notRunning",
    };
    RukooInfo {
        state,
        client_version: refused.and_then(|r| r.client_version.clone()),
        protocol: None,
        behind: None,
    }
}

/// Rukoo clients whose `welcome` went out. A `meeting.starting` appended before a client's
/// welcome can land in its replay, which Rukoo treats as history and never acks, so the start
/// handshake counts a client only from its welcome on.
fn rukoo_count(clients: &Clients) -> usize {
    clients
        .connected
        .iter()
        .filter(|c| c.client == "rukoo" && c.welcomed)
        .count()
}

/// The running server, which a new token replaces.
pub struct Bridge {
    log: EventLog,
    control: Arc<Control>,
    path: PathBuf,
    version: String,
    handle: Mutex<Option<Handle>>,
    error: Mutex<Option<String>>,
    /// A Rukoo got in during this app run, also through a server a new token replaced.
    seen: AtomicBool,
}

impl Bridge {
    pub fn protection_clients(&self) -> Vec<u64> {
        self.handle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .map_or_else(Vec::new, Handle::protection_clients)
    }

    /// The pids of the connected Rukoo clients that sent one, split by whether they hide their
    /// windows, for the screen process's `--exclude-pid` and `--show-pid`. macOS only.
    #[cfg(target_os = "macos")]
    pub fn rukoo_windows(&self) -> RukooWindows {
        self.handle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .map_or_else(RukooWindows::default, Handle::rukoo_windows)
    }
    pub fn start(log: EventLog, control: Arc<Control>, path: PathBuf, version: &str) -> Bridge {
        let bridge = Bridge {
            log,
            control,
            path,
            version: version.to_string(),
            handle: Mutex::new(None),
            error: Mutex::new(None),
            seen: AtomicBool::new(false),
        };
        let _ = bridge.listen();
        bridge
    }

    fn listen(&self) -> io::Result<()> {
        let control: Arc<dyn MeetingControl> = self.control.clone();
        let result = BridgeServer::start(self.log.clone(), control, &self.path, &self.version);
        let mut handle = self.handle.lock().unwrap_or_else(PoisonError::into_inner);
        let mut error = self.error.lock().unwrap_or_else(PoisonError::into_inner);
        match result {
            Ok(started) => {
                *handle = Some(started);
                *error = None;
                Ok(())
            }
            Err(e) => {
                *error = Some(e.to_string());
                Err(e)
            }
        }
    }

    pub fn port(&self) -> Option<u16> {
        self.handle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .map(Handle::port)
    }

    pub fn discovery_path(&self) -> &Path {
        &self.path
    }

    /// The clients the server has now; empty while it doesn't run.
    pub fn clients(&self) -> Clients {
        self.handle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .map(Handle::clients)
            .unwrap_or_default()
    }

    pub fn rukoo(&self) -> RukooInfo {
        let clients = self.clients();
        self.note_seen(&clients);
        rukoo_info(&clients, self.log.head())
    }

    /// How many Rukoo clients are connected now and have their `welcome`.
    pub fn rukoo_clients(&self) -> usize {
        let clients = self.clients();
        self.note_seen(&clients);
        rukoo_count(&clients)
    }

    /// Whether a Rukoo completed `hello` earlier in this app run: one that isn't connected now
    /// is probably reconnecting.
    pub fn rukoo_seen(&self) -> bool {
        let clients = self.clients();
        self.note_seen(&clients);
        self.seen.load(Ordering::SeqCst)
    }

    fn note_seen(&self, clients: &Clients) {
        // A client with the token got in. Only Rukoo connects in normal use; another client
        // costs a meeting Voice starts at most the reconnect wait.
        if rukoo_count(clients) > 0 || clients.last_admitted_at.is_some() {
            self.seen.store(true, Ordering::SeqCst);
        }
    }

    /// A new token: the server restarts, which writes a new discovery file and closes every
    /// client; Rukoo reconnects with the new file (PROTOCOL.md, Connecting).
    pub fn new_token(&self) -> io::Result<()> {
        // The new server forgets who connected; this app run doesn't.
        self.note_seen(&self.clients());
        self.stop();
        self.listen()
    }

    pub fn stop(&self) {
        let handle = self
            .handle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(handle) = handle {
            handle.shutdown();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use voice_bridge::Client;

    fn client(name: &str, at: u64, sent: u64) -> Client {
        Client {
            client: name.into(),
            client_version: Some("2.2.0".into()),
            pid: None,
            hide_windows: true,
            protocol: 1,
            after: 0,
            sent,
            welcomed: true,
            connected_at: at,
        }
    }

    #[test]
    fn the_handshake_counts_rukoo_from_its_welcome_on() {
        let mut admitted = client("rukoo", 3, 0);
        admitted.welcomed = false;
        let clients = Clients {
            connected: vec![admitted, client("probe", 4, 0)],
            last_admitted_at: Some(4),
            ..Clients::default()
        };
        assert_eq!(rukoo_count(&clients), 0);
        let clients = Clients {
            connected: vec![client("rukoo", 3, 0), client("probe", 4, 0)],
            last_admitted_at: Some(4),
            ..Clients::default()
        };
        assert_eq!(rukoo_count(&clients), 1);
    }

    fn refused(refusal: Refusal, protocol: Option<u64>, at: u64) -> Option<Refused> {
        Some(Refused {
            refusal,
            protocol,
            client: Some("rukoo".into()),
            client_version: Some("2.3.0".into()),
            at,
        })
    }

    #[test]
    fn settings_say_who_is_connected_or_why_nobody_is() {
        let none = rukoo_info(&Clients::default(), 10);
        assert_eq!((none.state, none.behind), ("notRunning", None));

        let mut clients = Clients {
            connected: vec![client("probe", 5, 0), client("rukoo", 3, 7)],
            ..Clients::default()
        };
        let connected = rukoo_info(&clients, 10);
        assert_eq!(
            connected,
            RukooInfo {
                state: "connected",
                client_version: Some("2.2.0".into()),
                protocol: Some(1),
                behind: Some(3),
            }
        );
        assert!(connected.connected());

        // Another program on the bridge isn't Rukoo.
        clients.connected.retain(|c| c.client != "rukoo");
        assert_eq!(rukoo_info(&clients, 10).state, "notRunning");

        clients.refused = refused(Refusal::BadToken, Some(1), 20);
        assert_eq!(rukoo_info(&clients, 10).state, "refused");
        clients.refused = refused(
            Refusal::UnsupportedProtocol,
            Some(u64::from(voice_protocol::PROTOCOL) + 1),
            20,
        );
        let newer = rukoo_info(&clients, 10);
        assert_eq!(
            (newer.state, newer.client_version.as_deref()),
            ("voiceOutdated", Some("2.3.0"))
        );
        clients.refused = refused(Refusal::UnsupportedProtocol, Some(1), 20);
        assert_eq!(rukoo_info(&clients, 10).state, "rukooOutdated");
        // Once a client got in after the refusal, the refusal is history.
        clients.last_admitted_at = Some(25);
        assert_eq!(rukoo_info(&clients, 10).state, "notRunning");
    }
}
