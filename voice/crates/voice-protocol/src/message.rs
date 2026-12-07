use std::fmt;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde::ser::SerializeStruct;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Map, Value};

use crate::{close, MeetingId};

/// A JSON object, as `data`, `args`, `result` and `context` carry.
pub type Object = Map<String, Value>;

/// The event names of PROTOCOL.md.
pub mod events {
    pub const STATUS: &str = "status";
    pub const MEETING_STARTED: &str = "meeting.started";
    pub const MEETING_STARTING: &str = "meeting.starting";
    pub const MEETING_STATE: &str = "meeting.state";
    pub const SPEAKER: &str = "speaker";
    pub const SPEAKER_REMOVED: &str = "speaker.removed";
    pub const PASSAGE: &str = "passage";
    pub const PASSAGE_REMOVED: &str = "passage.removed";
    pub const MARK: &str = "mark";
    pub const FRAME: &str = "frame";
    pub const MEETING_REMOVED: &str = "meeting.removed";
    pub const MEETING_DATA: &str = "meeting.data";

    /// True for the known events that belong to a meeting and so need `meeting`.
    pub fn is_meeting_event(name: &str) -> bool {
        matches!(
            name,
            MEETING_STARTED
                | MEETING_STARTING
                | MEETING_STATE
                | SPEAKER
                | SPEAKER_REMOVED
                | PASSAGE
                | PASSAGE_REMOVED
                | MARK
                | FRAME
                | MEETING_REMOVED
                | MEETING_DATA
        )
    }
}

/// The command names of PROTOCOL.md.
pub mod commands {
    pub const MEETING_START: &str = "meeting.start";
    pub const MEETING_STOP: &str = "meeting.stop";
    pub const MEETING_DELETE: &str = "meeting.delete";
    pub const MEETING_RETRY: &str = "meeting.retry";
    pub const MEETING_PAUSE: &str = "meeting.pause";
    pub const MEETING_RESUME: &str = "meeting.resume";
    pub const MEETING_MARK: &str = "meeting.mark";
    pub const MEETING_LIST: &str = "meeting.list";
    pub const MEETING_GET: &str = "meeting.get";
    pub const FRAME_GET: &str = "frame.get";
    pub const STATUS_GET: &str = "status.get";
    pub const CLIP_GET: &str = "clip.get";
    pub const MEETING_PROTECTED: &str = "meeting.protected";
    pub const SCREEN_GET: &str = "screen.get";
    pub const SCREEN_SELECT: &str = "screen.select";
    pub const SCREEN_SET: &str = "screen.set";
    pub const MEDIA_OPEN: &str = "media.open";
    pub const MEDIA_READ: &str = "media.read";
    pub const SPEAKERS_SPLIT: &str = "speakers.split";
    pub const SPEAKERS_DIARIZE: &str = "speakers.diarize";
    pub const SPEAKERS_STATUS: &str = "speakers.status";
    pub const SYNC_PULL: &str = "sync.pull";
    pub const SYNC_SETTINGS_GET: &str = "sync.settings.get";
    pub const SYNC_SETTINGS_SET: &str = "sync.settings.set";
    pub const MEETING_DATA_SET: &str = "meeting.data.set";
    pub const MEDIA_PREFETCH: &str = "media.prefetch";
    pub const MEDIA_KEEP: &str = "media.keep";
    pub const WINDOWS_HIDE: &str = "windows.hide";
}

/// What `media.prefetch` fetches: the only `kind` it takes.
pub const PREFETCH_FRAMES: &str = "frames";

/// Generates `as_str`, `parse`, `Display` and string serde for an enum of fixed names.
macro_rules! named {
    ($ty:ident { $($variant:ident => $name:literal),+ $(,)? }) => {
        impl $ty {
            pub fn as_str(self) -> &'static str {
                match self {
                    $($ty::$variant => $name,)+
                }
            }

            pub fn parse(name: &str) -> Option<$ty> {
                match name {
                    $($name => Some($ty::$variant),)+
                    _ => None,
                }
            }

            /// Every value, in the order PROTOCOL.md lists them.
            pub const ALL: &'static [$ty] = &[$($ty::$variant),+];
        }

        impl fmt::Display for $ty {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl Serialize for $ty {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }

        impl<'de> Deserialize<'de> for $ty {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<$ty, D::Error> {
                let name = String::deserialize(deserializer)?;
                $ty::parse(&name).ok_or_else(|| {
                    serde::de::Error::custom(format!(
                        concat!("unknown ", stringify!($ty), " `{}`"),
                        name
                    ))
                })
            }
        }
    };
}

/// An audio track.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Track {
    /// The user's microphone.
    Mic,
    /// The computer's audio output, which holds the other people in a call.
    Call,
}

named!(Track { Mic => "mic", Call => "call" });

impl AsRef<str> for Track {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

/// What a mark is about: a track, the screen, or (as `None` in [`Mark::track`]) the meeting.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MarkTrack {
    Mic,
    Call,
    Screen,
}

named!(MarkTrack { Mic => "mic", Call => "call", Screen => "screen" });

impl From<Track> for MarkTrack {
    fn from(track: Track) -> MarkTrack {
        match track {
            Track::Mic => MarkTrack::Mic,
            Track::Call => MarkTrack::Call,
        }
    }
}

/// How a meeting records the screen: not at all, as frames with their text, or as frames and
/// video.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum ScreenMode {
    #[default]
    Off,
    Frames,
    Video,
}

named!(ScreenMode { Off => "off", Frames => "frames", Video => "video" });

/// Which app started a meeting.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StartedBy {
    Voice,
    Rukoo,
}

named!(StartedBy { Voice => "voice", Rukoo => "rukoo" });

/// The state of a meeting, as `meeting.state` and `meeting.list` report it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MeetingState {
    Recording,
    Paused,
    Processing,
    Done,
    Failed,
}

named!(MeetingState {
    Recording => "recording",
    Paused => "paused",
    Processing => "processing",
    Done => "done",
    Failed => "failed",
});

impl MeetingState {
    /// `endedAt` comes with `processing` and every state after it.
    pub fn has_ended(self) -> bool {
        matches!(
            self,
            MeetingState::Processing | MeetingState::Done | MeetingState::Failed
        )
    }

    /// `reason` comes with `processing` and `failed`.
    pub fn needs_reason(self) -> bool {
        matches!(self, MeetingState::Processing | MeetingState::Failed)
    }
}

/// Which events follow `welcome`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Replay {
    /// The events after Rukoo's `after`.
    Partial,
    /// Every stored event: Rukoo is new, knows another instance, or is ahead of the head.
    Full,
    /// Every stored event: events Rukoo missed were already removed.
    Gap,
}

named!(Replay { Partial => "partial", Full => "full", Gap => "gap" });

/// The error codes of command replies.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ErrorCode {
    BadRequest,
    UnknownCommand,
    NotFound,
    NotRecording,
    Busy,
    NotAvailable,
    Failed,
}

named!(ErrorCode {
    BadRequest => "bad_request",
    UnknownCommand => "unknown_command",
    NotFound => "not_found",
    NotRecording => "not_recording",
    Busy => "busy",
    NotAvailable => "not_available",
    Failed => "failed",
});

/// Why Voice refuses a connection before or at `hello`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Refusal {
    BadToken,
    UnsupportedProtocol,
    HelloTimeout,
    TooManyClients,
}

named!(Refusal {
    BadToken => "bad_token",
    UnsupportedProtocol => "unsupported_protocol",
    HelloTimeout => "hello_timeout",
    TooManyClients => "too_many_clients",
});

impl Refusal {
    /// The WebSocket close code that goes with the `error` message.
    pub fn close_code(self) -> u16 {
        match self {
            Refusal::BadToken => close::BAD_TOKEN,
            Refusal::UnsupportedProtocol => close::UNSUPPORTED_PROTOCOL,
            Refusal::HelloTimeout => close::HELLO_TIMEOUT,
            Refusal::TooManyClients => close::TOO_MANY_CLIENTS,
        }
    }

    /// The `error` message Voice sends before it closes the connection.
    pub fn message(self) -> ErrorMessage {
        let text = match self {
            Refusal::BadToken => "The token doesn't match.",
            Refusal::UnsupportedProtocol => "Voice doesn't speak the requested protocol version.",
            Refusal::HelloTimeout => "The first message wasn't a hello within 5 seconds.",
            Refusal::TooManyClients => "Four clients are already connected.",
        };
        ErrorMessage {
            code: self.as_str().to_owned(),
            message: text.to_owned(),
        }
    }
}

/// The kind of a mark. Kinds a newer Voice adds arrive as `Other`.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum MarkKind {
    /// Someone marked this moment.
    User,
    /// The user dictated into another app.
    Dictation,
    /// The track has no audio.
    Gap,
    /// The track moved to another device.
    Device,
    /// Voice stopped recording the screen, to keep recording audio.
    Dropped,
    Other(String),
}

impl MarkKind {
    pub fn as_str(&self) -> &str {
        match self {
            MarkKind::User => "user",
            MarkKind::Dictation => "dictation",
            MarkKind::Gap => "gap",
            MarkKind::Device => "device",
            MarkKind::Dropped => "dropped",
            MarkKind::Other(kind) => kind,
        }
    }

    pub fn parse(kind: &str) -> MarkKind {
        match kind {
            "user" => MarkKind::User,
            "dictation" => MarkKind::Dictation,
            "gap" => MarkKind::Gap,
            "device" => MarkKind::Device,
            "dropped" => MarkKind::Dropped,
            other => MarkKind::Other(other.to_owned()),
        }
    }
}

impl fmt::Display for MarkKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl Serialize for MarkKind {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for MarkKind {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<MarkKind, D::Error> {
        Ok(MarkKind::parse(&String::deserialize(deserializer)?))
    }
}

/// A message on the bridge, in either direction.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Message {
    Hello(Hello),
    Welcome(Welcome),
    Error(ErrorMessage),
    Event(Event),
    Command(Command),
    Reply(Reply),
}

impl Message {
    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).expect("bridge messages serialize to JSON")
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("bridge messages serialize to JSON")
    }
}

/// Rukoo's first message.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    pub protocol: u32,
    pub token: String,
    pub client: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_version: Option<String>,
    /// Rukoo's process id, when it sent one: the process that owns its windows. Voice on macOS
    /// uses it to leave Rukoo out of its own screen recording, or to keep it in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u64>,
    /// Whether Rukoo wants its windows left out of Voice's screen recording: `Some(false)` when
    /// the user turned hiding off in Rukoo's Settings. Left out, as an older Rukoo does, it
    /// counts as `true`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_windows: Option<bool>,
    /// The instance Rukoo last saw, or `None` on its first connection.
    pub instance: Option<String>,
    /// The last sequence number Rukoo saw, or 0.
    pub after: u64,
}

impl fmt::Debug for Hello {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Hellos end up in logs; the token must not.
        f.debug_struct("Hello")
            .field("protocol", &self.protocol)
            .field("token", &"<redacted>")
            .field("client", &self.client)
            .field("client_version", &self.client_version)
            .field("pid", &self.pid)
            .field("hide_windows", &self.hide_windows)
            .field("instance", &self.instance)
            .field("after", &self.after)
            .finish()
    }
}

/// Voice's answer to a good `hello`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Welcome {
    pub protocol: u32,
    pub voice_version: String,
    pub instance: String,
    pub head: u64,
    pub oldest: u64,
    pub replay: Replay,
    pub status: Status,
}

/// What Voice is doing right now: the `status` event and the status in `welcome`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Status {
    /// The meeting being recorded or paused.
    pub recording: Option<MeetingId>,
    /// True while the user holds a dictation key.
    pub dictating: bool,
    /// The `screen` a meeting gets when `meeting.start` leaves it out. An older Voice leaves it
    /// out.
    #[serde(
        rename = "screenDefault",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub screen_default: Option<ScreenMode>,
    /// The diarizer `speakers.diarize` would use now. An older Voice leaves it out, and Rukoo then
    /// takes it that `speakers.diarize` isn't there and uses `speakers.split`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diarization: Option<StatusDiarization>,
    /// What the screen recording does with Rukoo's windows, from a Mac Voice that knows
    /// `windows.hide`. Voice elsewhere, and an older one, leaves it out.
    #[serde(
        rename = "rukooWindows",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub rukoo_windows: Option<RukooWindowsReport>,
}

/// `diarization` in a status: the diarizer that Rukoo's buttons to identify the speakers of a
/// stopped meeting, or to identify them again, would use right now.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatusDiarization {
    /// `nemotron`, on this computer, or `pyannote`, pyannoteAI's cloud: 1 to
    /// [`MAX_ID_CHARS`](crate::MAX_ID_CHARS) characters.
    pub provider: String,
    /// The model the provider runs, such as `precision-3`, or `""` for Nemotron: at most
    /// [`MAX_DIARIZATION_MODEL_CHARS`](crate::MAX_DIARIZATION_MODEL_CHARS) characters.
    pub model: String,
    /// It can run now: Nemotron runs on this computer, or pyannoteAI has an API key, settings
    /// Voice can use and the user's agreement to upload a meeting's audio.
    pub ready: bool,
}

/// `rukooWindows` in a status: the Rukoo processes whose windows the screen recording keeps in
/// now, as its screen process confirmed, and whether it can keep one in at all.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RukooWindowsReport {
    /// Sorted pids; empty while nothing records the screen or every Rukoo is left out.
    pub shown: Vec<u32>,
    /// False while the screen process that records can't keep a Rukoo in: one an older Voice
    /// started, reattached after Voice started again, which leaves Rukoo out until it ends.
    pub can_show: bool,
}

impl Default for RukooWindowsReport {
    fn default() -> RukooWindowsReport {
        RukooWindowsReport {
            shown: Vec::new(),
            can_show: true,
        }
    }
}

/// The message Voice sends before it closes a connection it refuses.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorMessage {
    pub code: String,
    pub message: String,
}

/// A stored event, with its sequence number.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    pub seq: u64,
    /// There for meeting events, missing for the others.
    pub meeting: Option<MeetingId>,
    pub created_at: u64,
    pub body: EventBody,
}

impl Serialize for Event {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut event = serializer.serialize_struct("Event", 5)?;
        event.serialize_field("seq", &self.seq)?;
        event.serialize_field("event", self.body.name())?;
        match &self.meeting {
            Some(meeting) => event.serialize_field("meeting", meeting)?,
            None => event.skip_field("meeting")?,
        }
        event.serialize_field("createdAt", &self.created_at)?;
        event.serialize_field("data", &self.body.data())?;
        event.end()
    }
}

/// The `event` name and `data` of an event.
#[derive(Clone, Debug, PartialEq)]
pub enum EventBody {
    Status(Status),
    MeetingStarted(MeetingStarted),
    MeetingStarting(MeetingStarting),
    MeetingState(MeetingStateChange),
    Speaker(Speaker),
    SpeakerRemoved(SpeakerRemoved),
    Passage(Passage),
    PassageRemoved(PassageRemoved),
    Mark(Mark),
    Frame(Frame),
    /// Voice deleted the meeting and its events.
    MeetingRemoved {
        reason: Option<String>,
    },
    /// What Rukoo owns of the meeting, as one computer's Rukoo last gave it.
    MeetingData {
        /// Whose copy: `local` for this computer's, else another data folder's index name.
        writer: String,
        data: Object,
    },
    /// An event type this version doesn't know. Rukoo ignores it.
    Unknown {
        event: String,
        data: Object,
    },
}

impl EventBody {
    /// The `event` field.
    pub fn name(&self) -> &str {
        match self {
            EventBody::Status(_) => events::STATUS,
            EventBody::MeetingStarted(_) => events::MEETING_STARTED,
            EventBody::MeetingStarting(_) => events::MEETING_STARTING,
            EventBody::MeetingState(_) => events::MEETING_STATE,
            EventBody::Speaker(_) => events::SPEAKER,
            EventBody::SpeakerRemoved(_) => events::SPEAKER_REMOVED,
            EventBody::Passage(_) => events::PASSAGE,
            EventBody::PassageRemoved(_) => events::PASSAGE_REMOVED,
            EventBody::Mark(_) => events::MARK,
            EventBody::Frame(_) => events::FRAME,
            EventBody::MeetingRemoved { .. } => events::MEETING_REMOVED,
            EventBody::MeetingData { .. } => events::MEETING_DATA,
            EventBody::Unknown { event, .. } => event,
        }
    }

    /// The `data` field.
    pub fn data(&self) -> Value {
        let data = match self {
            EventBody::Status(status) => serde_json::to_value(status),
            EventBody::MeetingStarted(started) => serde_json::to_value(started),
            EventBody::MeetingStarting(starting) => serde_json::to_value(starting),
            EventBody::MeetingState(state) => serde_json::to_value(state),
            EventBody::Speaker(speaker) => serde_json::to_value(speaker),
            EventBody::SpeakerRemoved(removed) => serde_json::to_value(removed),
            EventBody::Passage(passage) => serde_json::to_value(passage),
            EventBody::PassageRemoved(removed) => serde_json::to_value(removed),
            EventBody::Mark(mark) => serde_json::to_value(mark),
            EventBody::Frame(frame) => serde_json::to_value(frame),
            EventBody::MeetingRemoved { reason } => Ok(match reason {
                Some(reason) => json!({"reason": reason}),
                None => json!({}),
            }),
            EventBody::MeetingData { writer, data } => Ok(json!({"writer": writer, "data": data})),
            EventBody::Unknown { data, .. } => Ok(Value::Object(data.clone())),
        };
        data.expect("event data serializes to JSON")
    }

    /// The `event` name and the `data`, as `EventLog::append` takes them.
    pub fn into_parts(self) -> (String, Value) {
        let data = self.data();
        let name = match self {
            EventBody::Unknown { event, .. } => event,
            known => known.name().to_owned(),
        };
        (name, data)
    }
}

/// `meeting.started`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingStarted {
    pub title: String,
    pub started_at: u64,
    pub tracks: Vec<Track>,
    pub screen: ScreenMode,
    pub started_by: StartedBy,
    /// The object `meeting.start` passed, unchanged. Voice stores it and doesn't read it.
    pub context: Option<Object>,
}

/// `meeting.starting`: Voice is about to record the screen in a meeting it started itself, and
/// waits up to [`STARTING_WAIT`](crate::STARTING_WAIT) for every connected Rukoo to answer with
/// `meeting.protected`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MeetingStarting {
    pub screen: ScreenMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request: Option<String>,
}

/// `meeting.state`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingStateChange {
    pub state: MeetingState,
    /// The meeting time of the change.
    pub at: u64,
    /// Comes with `processing` and every state after it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<u64>,
    /// Comes with `processing` and `failed`: `user`, `rukoo`, `interrupted`, `limit`, or an
    /// error text for `failed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// `speaker`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Speaker {
    pub id: String,
    pub track: Track,
    pub label: String,
}

/// `speaker.removed`: diarizing a track again left this speaker without passages, so it is gone
/// from the meeting. A later `speaker` may give the id to another voice.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeakerRemoved {
    pub id: String,
}

/// `passage`: a stretch of transcript.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Passage {
    /// [`passage_id`](crate::passage_id) of the track and the start.
    pub id: String,
    pub track: Track,
    pub speaker: Option<String>,
    pub start: u64,
    pub end: u64,
    pub text: String,
    pub revision: u64,
    pub dictation: bool,
    pub language: Option<String>,
}

/// `passage.removed`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PassageRemoved {
    pub id: String,
}

/// `mark`: something that happened at a moment in the meeting.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mark {
    pub id: String,
    pub kind: MarkKind,
    pub at: u64,
    pub until: Option<u64>,
    /// `None` when the mark is about the whole meeting.
    pub track: Option<MarkTrack>,
    pub detail: Option<String>,
    pub label: Option<String>,
}

/// `frame`: a moment the screen changed noticeably, in a meeting that records the screen. `text`
/// is what Voice read on it, at most [`MAX_FRAME_TEXT_CHARS`](crate::MAX_FRAME_TEXT_CHARS).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Frame {
    pub id: String,
    pub at: u64,
    pub width: u32,
    pub height: u32,
    pub text: String,
}

/// A command from Rukoo.
#[derive(Clone, Debug, PartialEq)]
pub struct Command {
    /// Rukoo's own id, returned unchanged in the reply.
    pub id: String,
    pub body: CommandBody,
}

impl Serialize for Command {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut command = serializer.serialize_struct("Command", 3)?;
        command.serialize_field("id", &self.id)?;
        command.serialize_field("command", self.body.name())?;
        command.serialize_field("args", &self.body.args())?;
        command.end()
    }
}

/// The `command` name and `args` of a command.
#[derive(Clone, Debug, PartialEq)]
pub enum CommandBody {
    MeetingStart(StartArgs),
    MeetingStop {
        meeting: MeetingId,
    },
    MeetingDelete {
        meeting: MeetingId,
    },
    /// Transcribes a `failed` meeting again from what is recorded.
    MeetingRetry {
        meeting: MeetingId,
    },
    MeetingPause {
        meeting: MeetingId,
    },
    MeetingResume {
        meeting: MeetingId,
    },
    MeetingMark {
        meeting: MeetingId,
        label: Option<String>,
    },
    MeetingList {
        /// With the default of 50 filled in.
        limit: u64,
    },
    MeetingGet {
        meeting: MeetingId,
    },
    FrameGet {
        meeting: MeetingId,
        at: u64,
    },
    StatusGet,
    /// Look in the bucket for meetings from the user's other computers now.
    SyncPull,
    /// The bucket's settings, its secret and the recovery code, to use on another computer.
    SyncSettingsGet,
    /// Uses the bucket of another computer: its settings, secret and recovery code.
    SyncSettingsSet {
        settings: SyncSettings,
    },
    /// Cuts the meeting's video between `start` and `end` (meeting ms, `end >= start`).
    ClipGet {
        meeting: MeetingId,
        start: u64,
        end: u64,
    },
    /// Rukoo applied its window protection after `meeting.starting`.
    MeetingProtected {
        meeting: MeetingId,
        request: Option<String>,
    },
    ScreenGet {
        meeting: MeetingId,
    },
    /// Moves the screen recording to the monitor with that id from `screen.get`.
    ScreenSelect {
        meeting: MeetingId,
        monitor: String,
    },
    ScreenSet {
        meeting: MeetingId,
        screen: ScreenMode,
        monitor: Option<String>,
    },
    MediaOpen(MediaOpenArgs),
    MediaRead {
        /// An id `media.open` gave.
        media: String,
        offset: u64,
        /// 1 to [`crate::MAX_MEDIA_READ`].
        length: u64,
    },
    /// Tells apart the voices on one track of a stopped meeting. The checks allow only `mic`.
    SpeakersSplit {
        meeting: MeetingId,
        track: Track,
    },
    /// Tells apart the voices on either track of a stopped meeting with the diarizer Settings
    /// chose. `force` diarizes a track again that was diarized before; `args` holds it only when
    /// it is `true`.
    SpeakersDiarize {
        meeting: MeetingId,
        track: Track,
        force: bool,
    },
    /// How a track's diarization stands, read only: a run that goes on, the stored result, or
    /// none. It never starts a run.
    SpeakersStatus {
        meeting: MeetingId,
        track: Track,
    },
    /// What Rukoo owns of the meeting, for Voice to keep and upload to the user's bucket.
    MeetingDataSet {
        meeting: MeetingId,
        data: Object,
    },
    /// Fetch the meeting's frame images back from the bucket in the background. The checks allow
    /// only `kind` [`PREFETCH_FRAMES`].
    MediaPrefetch {
        meeting: MeetingId,
    },
    /// Keep all of the meeting's media on this computer (`Some(true)`), let the cache limit apply
    /// again (`Some(false)`), or only say how it stands (`None`).
    MediaKeep {
        meeting: MeetingId,
        keep: Option<bool>,
    },
    /// Changes `hideWindows` of this connection's `hello`: whether Voice leaves the windows of
    /// Rukoo's `pid` out of its screen recording.
    WindowsHide {
        hide: bool,
    },
    /// A command this version doesn't know. Voice answers `unknown_command`.
    Unknown {
        command: String,
        args: Object,
    },
}

impl CommandBody {
    /// The `command` field.
    pub fn name(&self) -> &str {
        match self {
            CommandBody::MeetingStart(_) => commands::MEETING_START,
            CommandBody::MeetingStop { .. } => commands::MEETING_STOP,
            CommandBody::MeetingDelete { .. } => commands::MEETING_DELETE,
            CommandBody::MeetingRetry { .. } => commands::MEETING_RETRY,
            CommandBody::MeetingPause { .. } => commands::MEETING_PAUSE,
            CommandBody::MeetingResume { .. } => commands::MEETING_RESUME,
            CommandBody::MeetingMark { .. } => commands::MEETING_MARK,
            CommandBody::MeetingList { .. } => commands::MEETING_LIST,
            CommandBody::MeetingGet { .. } => commands::MEETING_GET,
            CommandBody::FrameGet { .. } => commands::FRAME_GET,
            CommandBody::StatusGet => commands::STATUS_GET,
            CommandBody::SyncPull => commands::SYNC_PULL,
            CommandBody::SyncSettingsGet => commands::SYNC_SETTINGS_GET,
            CommandBody::SyncSettingsSet { .. } => commands::SYNC_SETTINGS_SET,
            CommandBody::ClipGet { .. } => commands::CLIP_GET,
            CommandBody::MeetingProtected { .. } => commands::MEETING_PROTECTED,
            CommandBody::ScreenGet { .. } => commands::SCREEN_GET,
            CommandBody::ScreenSelect { .. } => commands::SCREEN_SELECT,
            CommandBody::ScreenSet { .. } => commands::SCREEN_SET,
            CommandBody::MediaOpen(_) => commands::MEDIA_OPEN,
            CommandBody::MediaRead { .. } => commands::MEDIA_READ,
            CommandBody::SpeakersSplit { .. } => commands::SPEAKERS_SPLIT,
            CommandBody::SpeakersDiarize { .. } => commands::SPEAKERS_DIARIZE,
            CommandBody::SpeakersStatus { .. } => commands::SPEAKERS_STATUS,
            CommandBody::MeetingDataSet { .. } => commands::MEETING_DATA_SET,
            CommandBody::MediaPrefetch { .. } => commands::MEDIA_PREFETCH,
            CommandBody::MediaKeep { .. } => commands::MEDIA_KEEP,
            CommandBody::WindowsHide { .. } => commands::WINDOWS_HIDE,
            CommandBody::Unknown { command, .. } => command,
        }
    }

    /// The `args` field.
    pub fn args(&self) -> Value {
        let mut args = Object::new();
        match self {
            CommandBody::MeetingStart(start) => {
                return serde_json::to_value(start).expect("start args serialize to JSON")
            }
            CommandBody::MeetingStop { meeting }
            | CommandBody::MeetingDelete { meeting }
            | CommandBody::MeetingRetry { meeting }
            | CommandBody::MeetingPause { meeting }
            | CommandBody::MeetingResume { meeting }
            | CommandBody::MeetingGet { meeting }
            | CommandBody::ScreenGet { meeting } => {
                args.insert("meeting".into(), meeting.as_str().into());
            }
            CommandBody::MeetingProtected { meeting, request } => {
                args.insert("meeting".into(), meeting.as_str().into());
                if let Some(request) = request {
                    args.insert("request".into(), request.as_str().into());
                }
            }
            CommandBody::ScreenSet {
                meeting,
                screen,
                monitor,
            } => {
                args.insert("meeting".into(), meeting.as_str().into());
                args.insert("screen".into(), screen.as_str().into());
                if let Some(monitor) = monitor {
                    args.insert("monitor".into(), monitor.as_str().into());
                }
            }
            CommandBody::MeetingMark { meeting, label } => {
                args.insert("meeting".into(), meeting.as_str().into());
                if let Some(label) = label {
                    args.insert("label".into(), label.as_str().into());
                }
            }
            CommandBody::MeetingList { limit } => {
                args.insert("limit".into(), (*limit).into());
            }
            CommandBody::FrameGet { meeting, at } => {
                args.insert("meeting".into(), meeting.as_str().into());
                args.insert("at".into(), (*at).into());
            }
            CommandBody::StatusGet | CommandBody::SyncPull | CommandBody::SyncSettingsGet => {}
            CommandBody::SyncSettingsSet { settings } => {
                args.insert("settings".into(), settings.to_value());
            }
            CommandBody::ClipGet {
                meeting,
                start,
                end,
            } => {
                args.insert("meeting".into(), meeting.as_str().into());
                args.insert("start".into(), (*start).into());
                args.insert("end".into(), (*end).into());
            }
            CommandBody::ScreenSelect { meeting, monitor } => {
                args.insert("meeting".into(), meeting.as_str().into());
                args.insert("monitor".into(), monitor.as_str().into());
            }
            CommandBody::MediaOpen(open) => {
                args.insert("meeting".into(), open.meeting.as_str().into());
                args.insert("kind".into(), open.kind.as_str().into());
                args.insert("start".into(), open.start.into());
                if let Some(end) = open.end {
                    args.insert("end".into(), end.into());
                }
                if open.piece {
                    args.insert("piece".into(), true.into());
                }
            }
            CommandBody::MediaRead {
                media,
                offset,
                length,
            } => {
                args.insert("media".into(), media.as_str().into());
                args.insert("offset".into(), (*offset).into());
                args.insert("length".into(), (*length).into());
            }
            CommandBody::SpeakersSplit { meeting, track }
            | CommandBody::SpeakersStatus { meeting, track } => {
                args.insert("meeting".into(), meeting.as_str().into());
                args.insert("track".into(), track.as_str().into());
            }
            CommandBody::SpeakersDiarize {
                meeting,
                track,
                force,
            } => {
                args.insert("meeting".into(), meeting.as_str().into());
                args.insert("track".into(), track.as_str().into());
                if *force {
                    args.insert("force".into(), true.into());
                }
            }
            CommandBody::MeetingDataSet { meeting, data } => {
                args.insert("meeting".into(), meeting.as_str().into());
                args.insert("data".into(), Value::Object(data.clone()));
            }
            CommandBody::MediaPrefetch { meeting } => {
                args.insert("meeting".into(), meeting.as_str().into());
                args.insert("kind".into(), PREFETCH_FRAMES.into());
            }
            CommandBody::MediaKeep { meeting, keep } => {
                args.insert("meeting".into(), meeting.as_str().into());
                if let Some(keep) = keep {
                    args.insert("keep".into(), (*keep).into());
                }
            }
            CommandBody::WindowsHide { hide } => {
                args.insert("hide".into(), (*hide).into());
            }
            CommandBody::Unknown { args: unknown, .. } => return Value::Object(unknown.clone()),
        }
        Value::Object(args)
    }
}

/// The arguments of `meeting.start`. Voice uses the Settings default for each one left out.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct StartArgs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tracks: Option<Vec<Track>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen: Option<ScreenMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<Object>,
}

/// The bucket sync settings of `sync.settings.get` and `sync.settings.set`: the fields of Voice's
/// Settings > Storage, the bucket secret and the recovery code. Every field is text of at most
/// [`MAX_SYNC_FIELD_CHARS`](crate::MAX_SYNC_FIELD_CHARS) characters. `Debug` leaves out the secret
/// and the code, so a log of a command never holds them.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSettings {
    pub service: String,
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    pub prefix: String,
    pub access_key_id: String,
    pub url_style: String,
    pub retention: String,
    pub secret: String,
    pub key: String,
}

impl SyncSettings {
    /// The field names, as PROTOCOL.md lists them.
    pub const FIELDS: [&'static str; 10] = [
        "service",
        "endpoint",
        "region",
        "bucket",
        "prefix",
        "accessKeyId",
        "urlStyle",
        "retention",
        "secret",
        "key",
    ];

    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).expect("sync settings serialize to JSON")
    }
}

impl fmt::Debug for SyncSettings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SyncSettings")
            .field("service", &self.service)
            .field("endpoint", &self.endpoint)
            .field("region", &self.region)
            .field("bucket", &self.bucket)
            .field("prefix", &self.prefix)
            .field("access_key_id", &self.access_key_id)
            .field("url_style", &self.url_style)
            .field("retention", &self.retention)
            .field("secret", &"<hidden>")
            .field("key", &"<hidden>")
            .finish()
    }
}

/// The `reason` of a failed `sync.settings.get` or `sync.settings.set`.
pub mod sync_reasons {
    /// A meeting records the screen, which could capture what Rukoo shows.
    pub const SCREEN: &str = "screen";
    /// The settings can't be used: a field Voice refuses, or a recovery code that isn't one.
    pub const SETTINGS: &str = "settings";
    /// Test connection failed with these settings.
    pub const TEST: &str = "test";
    /// This Voice already uploaded meetings with another key, so it keeps that key.
    pub const KEY_IN_USE: &str = "key_in_use";
    /// Voice couldn't keep the bucket secret.
    pub const SECRET: &str = "secret";
    /// Voice is using another computer's settings, or putting back what that changed, so its
    /// settings are half old and half new: ask again later.
    pub const APPLYING: &str = "applying";
}

/// What `media.open` prepares.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MediaKind {
    /// A WAV of all the meeting's tracks mixed, 16 kHz mono 16-bit, from `start` to `end`.
    Audio,
    /// The JPEG of the frame at or before `start`.
    Frame,
    /// An MP4 of one stretch of continuous video from `start` to `end`.
    Video,
}

named!(MediaKind { Audio => "audio", Frame => "frame", Video => "video" });

/// The arguments of `media.open`.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct MediaOpenArgs {
    pub meeting: MeetingId,
    pub kind: MediaKind,
    /// Meeting ms.
    pub start: u64,
    /// Meeting ms; Voice requires it for audio and video.
    pub end: Option<u64>,
    /// Audio only: Voice may end the mix at a segment boundary while the rest still comes back
    /// from the bucket, so a player can start early. The ready answer's `end` says where.
    pub piece: bool,
}

/// The result of `media.read`: `{ "offset", "data" }`, the bytes in standard base64 with padding
/// and without line breaks, as Rukoo reads them.
pub fn media_read_result(offset: u64, bytes: &[u8]) -> Value {
    let mut result = Object::new();
    result.insert("offset".into(), offset.into());
    result.insert("data".into(), STANDARD.encode(bytes).into());
    Value::Object(result)
}

/// Voice's answer to one command.
#[derive(Clone, Debug, PartialEq)]
pub struct Reply {
    pub id: String,
    pub outcome: Result<Object, ReplyError>,
}

impl Reply {
    pub fn ok(id: impl Into<String>, result: Object) -> Reply {
        Reply {
            id: id.into(),
            outcome: Ok(result),
        }
    }

    pub fn error(id: impl Into<String>, error: ReplyError) -> Reply {
        Reply {
            id: id.into(),
            outcome: Err(error),
        }
    }
}

impl Serialize for Reply {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut reply = serializer.serialize_struct("Reply", 3)?;
        reply.serialize_field("id", &self.id)?;
        match &self.outcome {
            Ok(result) => {
                reply.serialize_field("ok", &true)?;
                reply.serialize_field("result", result)?;
            }
            Err(error) => {
                reply.serialize_field("ok", &false)?;
                reply.serialize_field("error", error)?;
            }
        }
        reply.end()
    }
}

/// The `error` of a failed reply.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplyError {
    /// An [`ErrorCode`], kept as text so codes from a newer Voice survive.
    pub code: String,
    /// English, for logs. Rukoo shows its own text for a code.
    pub message: String,
    /// For `busy`: the meeting that is recording.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meeting: Option<MeetingId>,
    /// Why, for codes that say more: the `not_available` of `speakers.split` and
    /// `speakers.diarize` names one of [`split_reasons`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl ReplyError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> ReplyError {
        ReplyError {
            code: code.as_str().to_owned(),
            message: message.into(),
            meeting: None,
            reason: None,
        }
    }
}

/// The `reason` of a `speakers.split` or `speakers.diarize` that answers `not_available`.
pub mod split_reasons {
    /// The processor, or the platform, can't run speaker labels.
    pub const CPU: &str = "cpu";
    /// The speaker label runtime is missing or failed to load.
    pub const RUNTIME: &str = "runtime";
    /// The speaker model is missing or damaged.
    pub const MODEL: &str = "model";
    /// The track's audio is gone from this computer.
    pub const AUDIO: &str = "audio";
    /// The cloud diarizer has no API key.
    pub const KEY: &str = "key";
    /// The user hasn't agreed to upload a meeting's audio to the cloud diarizer.
    pub const CONSENT: &str = "consent";
    /// Voice can't use the diarization settings, such as an endpoint or a model it refuses.
    pub const CONFIG: &str = "config";
}

/// The `reason` of a `meeting.retry` that answers `not_available`.
pub mod retry_reasons {
    /// The meeting's audio is gone from this computer.
    pub const AUDIO: &str = "audio";
    /// Voice's Settings don't let it transcribe now, such as a missing key or consent.
    pub const SETTINGS: &str = "settings";
}

/// Where a cloud diarizer's run is, for the `stage` of a running split result. A diarizer on this
/// computer leaves it out and reports how far it heard the track instead.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SplitStage {
    /// The track's audio is being prepared and sent.
    Uploading,
    /// The provider has the audio and its job waits to start.
    Queued,
    /// The provider's job runs.
    Running,
}

impl SplitStage {
    pub fn as_str(self) -> &'static str {
        match self {
            SplitStage::Uploading => "uploading",
            SplitStage::Queued => "queued",
            SplitStage::Running => "running",
        }
    }

    pub fn parse(text: &str) -> Option<SplitStage> {
        match text {
            "uploading" => Some(SplitStage::Uploading),
            "queued" => Some(SplitStage::Queued),
            "running" => Some(SplitStage::Running),
            _ => None,
        }
    }
}

/// The result of `speakers.split`, `speakers.diarize` and `speakers.status`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SplitResult {
    /// Voice has labelled the track up to meeting time `at` of `end`, both in ms. A cloud
    /// diarizer can't say how far it got: it answers `at` and `end` 0 with its `stage`, which is
    /// written only when it is there.
    Running {
        at: u64,
        end: u64,
        stage: Option<SplitStage>,
    },
    /// Done: `voices` voices are left on the track, 1 or more. `engine` names the diarizer that
    /// made the stored result, `nemotron` or `pyannote`, and `model` its model when it has one.
    /// `generation` counts the track's stored diarizations, 1 for the first, so Rukoo can tell a
    /// rerun that came out the same from the result it had. Each is written only when it is
    /// there, so `speakers.split`, which leaves all three out, answers what it always did.
    Done {
        voices: u64,
        engine: Option<String>,
        model: Option<String>,
        generation: Option<u64>,
    },
    /// `speakers.status` only: no run of the track goes on and none was stored.
    None,
}

impl SplitResult {
    /// Done with `voices` voices, without `engine` and `model`.
    pub fn done(voices: u64) -> SplitResult {
        SplitResult::Done {
            voices,
            engine: None,
            model: None,
            generation: None,
        }
    }

    /// Running at `at` of `end` ms, without a stage, as a diarizer on this computer answers.
    pub fn running(at: u64, end: u64) -> SplitResult {
        SplitResult::Running {
            at,
            end,
            stage: None,
        }
    }

    /// Running in a cloud diarizer's `stage`, with `at` and `end` 0.
    pub fn staged(stage: SplitStage) -> SplitResult {
        SplitResult::Running {
            at: 0,
            end: 0,
            stage: Some(stage),
        }
    }

    pub fn to_value(&self) -> Value {
        match self {
            SplitResult::Running { at, end, stage } => {
                let mut value = json!({ "state": "running", "at": at, "end": end });
                if let Some(stage) = stage {
                    value["stage"] = stage.as_str().into();
                }
                value
            }
            SplitResult::Done {
                voices,
                engine,
                model,
                generation,
            } => {
                let mut value = json!({ "state": "done", "voices": voices });
                if let Some(engine) = engine {
                    value["engine"] = engine.as_str().into();
                }
                if let Some(model) = model {
                    value["model"] = model.as_str().into();
                }
                if let Some(generation) = generation {
                    value["generation"] = (*generation).into();
                }
                value
            }
            SplitResult::None => json!({ "state": "none" }),
        }
    }
}

/// The result of `media.open`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MediaOpenResult {
    /// Voice prepares the file: Rukoo sends the same `media.open` again.
    Preparing { media: String },
    /// The file is ready to read. `kind` is its media type, sent as `type`. `more` is `true` when
    /// Voice ended a `piece` at a segment boundary and audio follows; it is left out otherwise.
    Ready {
        media: String,
        kind: String,
        size: u64,
        start: u64,
        end: u64,
        more: bool,
    },
}

impl MediaOpenResult {
    pub fn to_value(&self) -> Value {
        match self {
            MediaOpenResult::Preparing { media } => json!({ "media": media, "ready": false }),
            MediaOpenResult::Ready {
                media,
                kind,
                size,
                start,
                end,
                more,
            } => {
                let mut value = json!({
                    "media": media,
                    "ready": true,
                    "type": kind,
                    "size": size,
                    "start": start,
                    "end": end,
                });
                if *more {
                    value["more"] = true.into();
                }
                value
            }
        }
    }
}

/// One meeting in the result of `meeting.list`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingSummary {
    pub id: MeetingId,
    pub title: String,
    pub started_at: u64,
    /// `None` while recording.
    pub ended_at: Option<u64>,
    pub state: MeetingState,
    /// In milliseconds.
    pub duration: u64,
}

/// The discovery file Voice writes when it starts.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    pub protocol: u32,
    pub min_protocol: u32,
    /// The WebSocket port on `127.0.0.1`.
    pub port: u16,
    /// 32 random bytes, fresh every time Voice starts.
    pub token: String,
    pub pid: u32,
    /// 16 random bytes, made once per Voice data folder.
    pub instance: String,
    pub voice_version: String,
    pub started_at: u64,
}

impl fmt::Debug for Discovery {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Discovery")
            .field("protocol", &self.protocol)
            .field("min_protocol", &self.min_protocol)
            .field("port", &self.port)
            .field("token", &"<redacted>")
            .field("pid", &self.pid)
            .field("instance", &self.instance)
            .field("voice_version", &self.voice_version)
            .field("started_at", &self.started_at)
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn named_values_round_trip() {
        fn check<T>(all: &[T])
        where
            T: Serialize + for<'de> Deserialize<'de> + PartialEq + fmt::Debug + Copy,
        {
            for value in all {
                let text = serde_json::to_value(value).unwrap();
                assert_eq!(serde_json::from_value::<T>(text).unwrap(), *value);
            }
        }
        check(Track::ALL);
        check(MarkTrack::ALL);
        check(ScreenMode::ALL);
        check(StartedBy::ALL);
        check(MeetingState::ALL);
        check(Replay::ALL);
        check(ErrorCode::ALL);
        check(Refusal::ALL);
        check(MediaKind::ALL);
        assert!(serde_json::from_value::<Track>(json!("room")).is_err());
    }

    #[test]
    fn unknown_mark_kinds_survive() {
        let kind: MarkKind = serde_json::from_value(json!("laughter")).unwrap();
        assert_eq!(kind, MarkKind::Other("laughter".into()));
        assert_eq!(serde_json::to_value(&kind).unwrap(), json!("laughter"));
        assert_eq!(MarkKind::parse("gap"), MarkKind::Gap);
    }

    #[test]
    fn refusals_carry_their_close_codes() {
        assert_eq!(Refusal::BadToken.close_code(), 4001);
        assert_eq!(Refusal::UnsupportedProtocol.close_code(), 4002);
        assert_eq!(Refusal::HelloTimeout.close_code(), 4003);
        assert_eq!(Refusal::TooManyClients.close_code(), 4004);
        assert_eq!(
            serde_json::to_value(Message::Error(Refusal::BadToken.message())).unwrap(),
            json!({ "type": "error", "code": "bad_token", "message": "The token doesn't match." })
        );
    }

    #[test]
    fn debug_output_hides_tokens() {
        let token = "q7hR0lJ3x2b8Yc5vN1mK4sT9wE6uA0dF3gH2jL5pZ8o";
        let hello = Hello {
            protocol: 1,
            token: token.into(),
            client: "rukoo".into(),
            client_version: None,
            pid: Some(4821),
            hide_windows: Some(false),
            instance: None,
            after: 0,
        };
        let discovery = Discovery {
            protocol: 1,
            min_protocol: 1,
            port: 1,
            token: token.into(),
            pid: 1,
            instance: "Vb3kQ9m2X7pL1sR4tY8wZQ".into(),
            voice_version: "0.1.0".into(),
            started_at: 0,
        };
        assert!(!format!("{hello:?}").contains(token));
        assert!(!format!("{discovery:?}").contains(token));
    }

    #[test]
    fn events_leave_out_a_missing_meeting_and_keep_nulls_in_data() {
        let event = Event {
            seq: 3,
            meeting: None,
            created_at: 10,
            body: EventBody::Status(Status::default()),
        };
        assert_eq!(
            Message::Event(event).to_value(),
            json!({ "type": "event", "seq": 3, "event": "status", "createdAt": 10, "data": { "recording": null, "dictating": false } })
        );
    }

    #[test]
    fn into_parts_gives_the_name_and_data() {
        let (name, data) = EventBody::PassageRemoved(PassageRemoved {
            id: "mic-000000000".into(),
        })
        .into_parts();
        assert_eq!(name, "passage.removed");
        assert_eq!(data, json!({ "id": "mic-000000000" }));
        let (name, data) = EventBody::MeetingRemoved { reason: None }.into_parts();
        assert_eq!((name.as_str(), data), ("meeting.removed", json!({})));
        let (name, data) = EventBody::SpeakerRemoved(SpeakerRemoved {
            id: "call-3".into(),
        })
        .into_parts();
        assert_eq!(name, "speaker.removed");
        assert_eq!(data, json!({ "id": "call-3" }));
        assert!(events::is_meeting_event(events::SPEAKER_REMOVED));
    }

    #[test]
    fn a_status_leaves_out_a_missing_diarization() {
        let status = Status {
            diarization: Some(StatusDiarization {
                provider: "pyannote".into(),
                model: "precision-3".into(),
                ready: false,
            }),
            ..Status::default()
        };
        assert_eq!(
            serde_json::to_value(&status).unwrap(),
            json!({ "recording": null, "dictating": false,
                    "diarization": { "provider": "pyannote", "model": "precision-3", "ready": false } })
        );
        assert!(serde_json::to_value(Status::default())
            .unwrap()
            .get("diarization")
            .is_none());
    }

    #[test]
    fn a_running_result_names_its_stage_only_when_it_has_one() {
        assert_eq!(
            SplitResult::running(412_000, 3_605_120).to_value(),
            json!({ "state": "running", "at": 412_000, "end": 3_605_120 })
        );
        for (stage, text) in [
            (SplitStage::Uploading, "uploading"),
            (SplitStage::Queued, "queued"),
            (SplitStage::Running, "running"),
        ] {
            assert_eq!(
                SplitResult::staged(stage).to_value(),
                json!({ "state": "running", "at": 0, "end": 0, "stage": text })
            );
            assert_eq!(SplitStage::parse(text), Some(stage));
        }
        assert_eq!(SplitStage::parse("done"), None);
        assert_eq!(SplitStage::parse("Uploading"), None);
    }

    #[test]
    fn a_done_names_its_engine_and_model_only_when_it_has_them() {
        // `speakers.split` answers exactly what it did before `speakers.diarize` existed.
        assert_eq!(
            SplitResult::done(2).to_value(),
            json!({ "state": "done", "voices": 2 })
        );
        let pyannote = SplitResult::Done {
            voices: 4,
            engine: Some("pyannote".into()),
            model: Some("precision-3".into()),
            generation: None,
        };
        assert_eq!(
            pyannote.to_value(),
            json!({ "state": "done", "voices": 4, "engine": "pyannote", "model": "precision-3" })
        );
        let nemotron = SplitResult::Done {
            voices: 1,
            engine: Some("nemotron".into()),
            model: None,
            generation: None,
        };
        assert_eq!(
            nemotron.to_value(),
            json!({ "state": "done", "voices": 1, "engine": "nemotron" })
        );
    }

    #[test]
    fn a_done_names_its_generation_only_when_it_has_one_and_none_is_bare() {
        let rerun = SplitResult::Done {
            voices: 2,
            engine: Some("pyannote".into()),
            model: Some("precision-3".into()),
            generation: Some(2),
        };
        assert_eq!(
            rerun.to_value(),
            json!({ "state": "done", "voices": 2, "engine": "pyannote", "model": "precision-3", "generation": 2 })
        );
        assert!(SplitResult::done(2).to_value().get("generation").is_none());
        assert_eq!(SplitResult::None.to_value(), json!({ "state": "none" }));
    }

    #[test]
    fn a_status_names_a_meeting_and_a_track() {
        let meeting = MeetingId::parse("m-20261030-171203-4f2a").unwrap();
        let body = CommandBody::SpeakersStatus {
            meeting,
            track: Track::Call,
        };
        assert_eq!(body.name(), "speakers.status");
        assert_eq!(
            body.args(),
            json!({ "meeting": "m-20261030-171203-4f2a", "track": "call" })
        );
    }

    #[test]
    fn a_diarize_writes_force_only_when_it_is_true() {
        let meeting = MeetingId::parse("m-20261030-171203-4f2a").unwrap();
        let body = |track, force| CommandBody::SpeakersDiarize {
            meeting: meeting.clone(),
            track,
            force,
        };
        assert_eq!(body(Track::Call, false).name(), "speakers.diarize");
        assert_eq!(
            body(Track::Call, false).args(),
            json!({ "meeting": "m-20261030-171203-4f2a", "track": "call" })
        );
        assert_eq!(
            body(Track::Mic, true).args(),
            json!({ "meeting": "m-20261030-171203-4f2a", "track": "mic", "force": true })
        );
    }

    #[test]
    fn media_pieces_are_padded_standard_base64() {
        assert_eq!(
            media_read_result(1_048_576, b"RIFF$\0\0\0WAVE"),
            json!({ "offset": 1_048_576, "data": "UklGRiQAAABXQVZF" })
        );
        // Bytes that differ between base64 and base64url, and padding.
        assert_eq!(
            media_read_result(0, &[0xfb, 0xff, 0xbf, 0xfe])["data"],
            "+/+//g=="
        );
        assert_eq!(
            media_read_result(7, &[]),
            json!({ "offset": 7, "data": "" })
        );
    }
}
