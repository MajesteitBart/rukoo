//! The bridge from Rukoo Voice to Rukoo, as `voice/PROTOCOL.md` describes it: the event log in
//! `bridge.db`, the discovery file and the WebSocket server.
//!
//! The app opens the [`EventLog`], implements [`MeetingControl`] and starts the server:
//!
//! ```no_run
//! # use std::sync::Arc;
//! # use voice_bridge::{BridgeServer, EventLog, MeetingControl};
//! # fn run(data_dir: &std::path::Path, control: Arc<dyn MeetingControl>) -> std::io::Result<()> {
//! let log = EventLog::open(data_dir).expect("bridge.db opens");
//! let path = voice_protocol::paths::bridge_path_here(voice_protocol::Side::Voice).unwrap();
//! let bridge = BridgeServer::start(log.clone(), control, &path, "0.1.0")?;
//! // ... record meetings, append events to `log` ...
//! bridge.shutdown();
//! # Ok(()) }
//! ```

mod discovery;
mod log;
mod server;

use std::fmt;
use std::time::Instant;

use serde_json::Value;

pub use discovery::Discovery;
pub use log::{EventLog, LogError, Stored, DB_FILE};
pub use server::{BridgeServer, Client, Clients, Handle, Options, Refused, RollingProtection};
pub use voice_protocol::{
    retry_reasons, split_reasons, sync_reasons, ErrorCode, MediaKind, MediaOpenArgs, MeetingSummary, SplitResult,
    SplitStage, StartArgs, Status, StatusDiarization, SyncSettings, Track,
};

/// What the bridge asks of the app when Rukoo sends a command. The server calls these from a
/// blocking thread, one command at a time per connection, so an implementation may block; ids
/// passed the protocol checks, and a command's events go through the [`EventLog`], maybe before
/// the reply.
pub trait MeetingControl: Send + Sync {
    /// `meeting.start` with `startedBy` `rukoo`: the new id, or `busy` with the meeting that records.
    fn start(&self, args: StartArgs) -> Result<String, ControlError>;

    /// `meeting.stop`, which ends the meeting with the reason `rukoo`.
    fn stop(&self, id: &str) -> Result<(), ControlError>;

    fn delete(&self, _id: &str) -> Result<(), ControlError> {
        Err(ControlError::not_available("This Voice cannot delete meetings."))
    }

    /// `meeting.retry`: transcribes a `failed` meeting again. Answers at once; the pipeline runs on its own thread
    /// and sends `meeting.state` `processing` with the reason `retry`. `busy` while it records or pauses or a
    /// diarization of it runs, `not_available` for a `done` meeting or with a [`retry_reasons`] reason when it can't
    /// transcribe. A meeting that transcribes already answers `{}`.
    fn retry(&self, _id: &str) -> Result<(), ControlError> {
        Err(ControlError::new(ErrorCode::UnknownCommand, "This Voice cannot transcribe a meeting again."))
    }

    fn pause(&self, id: &str) -> Result<(), ControlError>;

    /// `not_recording` unless the meeting is paused.
    fn resume(&self, id: &str) -> Result<(), ControlError>;

    /// Adds a user mark. Returns the mark's id and its meeting time.
    fn mark(&self, id: &str, label: Option<&str>) -> Result<(String, u64), ControlError>;

    /// The newest meetings first, at most `limit` of them.
    fn list(&self, limit: usize) -> Vec<MeetingSummary>;

    /// `{ meeting, speakers, passages, marks, frames, head }` up to `head`; older frames may omit their text.
    fn get(&self, id: &str) -> Result<Value, ControlError>;

    /// `{ frame, image }` for the frame at or before `at`.
    fn frame(&self, id: &str, at: u64) -> Result<Value, ControlError>;

    /// `{ clips }` cut by `deadline`, [`CLIP_WAIT`](voice_protocol::CLIP_WAIT) after the read; longer cuts go on.
    fn clip(&self, _id: &str, _start: u64, _end: u64, _deadline: Instant) -> Result<Value, ControlError> {
        Err(ControlError::not_available("This Voice doesn't cut clips."))
    }

    /// `meeting.protected`: a Rukoo hid its windows after `meeting.starting`.
    fn protected(&self, _id: &str) -> Result<(), ControlError> {
        Ok(())
    }

    /// A protection ack must stay nonblocking: the bridge handles it ahead of queued commands.
    fn protected_for(&self, id: &str, _request: Option<&str>, _connection: u64) -> Result<(), ControlError> {
        self.protected(id)
    }

    fn set_screen(
        &self,
        _id: &str,
        _mode: voice_protocol::ScreenMode,
        _monitor: Option<&str>,
        _deadline: Instant,
    ) -> Result<Value, ControlError> {
        Err(ControlError::not_available("This Voice cannot change screen recording."))
    }

    /// `{ screen, state, video, frames, monitor, monitors }` by `deadline`, as `clip`.
    fn screen(&self, _id: &str, _deadline: Instant) -> Result<Value, ControlError> {
        Err(ControlError::not_available("This Voice doesn't record the screen."))
    }

    /// Records that monitor and returns its id by `deadline`, as `clip`, or `failed`.
    fn select_monitor(&self, _id: &str, _monitor: &str, _deadline: Instant) -> Result<String, ControlError> {
        Err(ControlError::not_available("This Voice doesn't record the screen."))
    }

    /// At once `{ media, ready: false }`, then `{ media, ready: true, type, size, start, end }`, one id per arguments.
    fn media_open(&self, _args: &MediaOpenArgs) -> Result<Value, ControlError> {
        Err(ControlError::not_available("This Voice doesn't serve meeting media."))
    }

    /// [`voice_protocol::media_read_result`] of at most `length` bytes; `bad_request` before it is ready.
    fn media_read(&self, _media: &str, _offset: u64, _length: u64) -> Result<Value, ControlError> {
        Err(ControlError::not_found("There is no media with that id."))
    }

    /// Freeze, read or release frames from a running replay. These calls never append meeting events.
    fn replay(&self, _request: Value) -> Result<Value, ControlError> {
        Err(ControlError::not_available("Screen replay is unavailable."))
    }

    /// At once [`SplitResult`] `running`, then `done`; `busy` while it records, or [`split_reasons`].
    fn split_speakers(&self, _id: &str, _track: Track) -> Result<Value, ControlError> {
        Err(ControlError::not_available("This Voice doesn't tell apart the voices on a track."))
    }

    /// As `split_speakers` on either track; `force` runs a stored result again, removing unused speakers.
    fn diarize_speakers(&self, _id: &str, _track: Track, _force: bool) -> Result<Value, ControlError> {
        Err(ControlError::not_available("This Voice doesn't diarize meeting tracks."))
    }

    /// The track's diarization, read only: `running`, the stored `done`, or `none`; a failure answers once.
    fn speakers_status(&self, _id: &str, _track: Track) -> Result<Value, ControlError> {
        Err(ControlError::not_available("This Voice doesn't say how a track's diarization stands."))
    }

    /// `sync.pull`: look in the bucket for meetings from the user's other computers now.
    fn pull_meetings(&self) {}

    /// The bucket's settings with secret and recovery code, or `None` while untested; `busy` while the screen records.
    fn sync_settings(&self) -> Result<Option<SyncSettings>, ControlError> {
        Err(ControlError::not_available("This Voice doesn't share its sync settings."))
    }

    /// Uses these settings as Settings > Storage would, or changes nothing: [`sync_reasons`].
    fn use_sync_settings(&self, _settings: &SyncSettings) -> Result<(), ControlError> {
        Err(ControlError::not_available("This Voice doesn't take sync settings from Rukoo."))
    }

    /// Keeps what Rukoo owns of the meeting and uploads it to the bucket.
    fn set_data(&self, _id: &str, _data: &voice_protocol::Object) -> Result<(), ControlError> {
        Err(ControlError::not_available("This Voice doesn't keep Rukoo's meeting data."))
    }

    /// Fetches missing frame images back from the bucket in the background; answers `{}` at once.
    fn prefetch_frames(&self, _id: &str) -> Result<Value, ControlError> {
        Err(ControlError::not_available("This Voice doesn't fetch media ahead."))
    }

    /// Keeps all of the meeting's media here or not; `{ keep, have, total, stalled }` in bytes.
    fn keep_media(&self, _id: &str, _keep: Option<bool>) -> Result<Value, ControlError> {
        Err(ControlError::not_available("This Voice doesn't keep media on this computer."))
    }

    fn status(&self) -> Status;
}

/// A command that failed, with one of the error codes of PROTOCOL.md.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ControlError {
    pub code: ErrorCode,
    /// English, for logs. Rukoo shows its own text for the code.
    pub message: String,
    /// For `busy`: the meeting that is recording.
    pub meeting: Option<String>,
    /// Why, for an error that says more, such as `not_available` of the speaker commands.
    pub reason: Option<String>,
}

impl ControlError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> ControlError {
        ControlError { code, message: message.into(), meeting: None, reason: None }
    }

    pub fn with_reason(self, reason: impl Into<String>) -> ControlError {
        ControlError { reason: Some(reason.into()), ..self }
    }

    pub fn not_found(message: impl Into<String>) -> ControlError {
        ControlError::new(ErrorCode::NotFound, message)
    }

    pub fn not_recording(message: impl Into<String>) -> ControlError {
        ControlError::new(ErrorCode::NotRecording, message)
    }

    /// A meeting is already recording: `meeting`.
    pub fn busy(meeting: impl Into<String>, message: impl Into<String>) -> ControlError {
        ControlError { meeting: Some(meeting.into()), ..ControlError::new(ErrorCode::Busy, message) }
    }

    pub fn not_available(message: impl Into<String>) -> ControlError {
        ControlError::new(ErrorCode::NotAvailable, message)
    }

    pub fn failed(message: impl Into<String>) -> ControlError {
        ControlError::new(ErrorCode::Failed, message)
    }

    /// Arguments that passed the protocol checks but this Voice can't take.
    pub fn bad_request(message: impl Into<String>) -> ControlError {
        ControlError::new(ErrorCode::BadRequest, message)
    }
}

impl fmt::Display for ControlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ControlError {}
