use std::fmt;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde::ser::SerializeStruct;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{json, Map, Value};

use crate::validate as check;
use crate::{close, MeetingId};

/// A JSON object, as `data`, `args`, `result` and `context` carry.
pub type Object = Map<String, Value>;

/// What `media.prefetch` fetches: the only `kind` it takes.
pub const PREFETCH_FRAMES: &str = "frames";

/// Debug output uses the wire type's field order and masks the listed credentials before formatting.
macro_rules! debug_fields {
    ($ty:ident { $($field:ident $(= $mask:literal)?),+ }) => {
        impl fmt::Debug for $ty {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                let mut debug = f.debug_struct(stringify!($ty));
                $(debug.field(stringify!($field), debug_fields!(@value self, $field $(= $mask)?));)+
                debug.finish()
            }
        }
    };
    (@value $this:ident, $field:ident = $mask:literal) => { &$mask };
    (@value $this:ident, $field:ident) => { &$this.$field };
}

/// Bridge enums and their stable wire names. The same table drives parsing, serde and Display.
macro_rules! named {
    ($($(#[$meta:meta])* $ty:ident { $($(#[$attr:meta])* $variant:ident => $wire:literal),+ $(,)? })+) => {$(
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
        pub enum $ty { $($(#[$attr])* #[serde(rename = $wire)] $variant),+ }

        impl $ty {
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];
            pub fn as_str(self) -> &'static str { match self { $(Self::$variant => $wire),+ } }
            pub fn parse(name: &str) -> Option<Self> {
                match name { $($wire => Some(Self::$variant),)+ _ => None }
            }
        }
        impl fmt::Display for $ty {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str(self.as_str()) }
        }
    )+};
}

named! {
    /// One end of the bridge, with the names the fixtures use.
    Side { Voice => "voice", Rukoo => "rukoo" }
    /// An audio track.
    #[derive(PartialOrd, Ord)] Track { Mic => "mic", Call => "call" }
    /// What a mark is about: a track, the screen, or (as `None` in [`Mark::track`]) the meeting.
    MarkTrack { Mic => "mic", Call => "call", Screen => "screen" }
    /// How a meeting records the screen: not at all, as frames with their text, or as frames and video.
    #[derive(Default)] ScreenMode { #[default] Off => "off", Frames => "frames", Video => "video" }
    /// Which app started a meeting.
    StartedBy { Voice => "voice", Rukoo => "rukoo" }
    /// The state of a meeting, as `meeting.state` and `meeting.list` report it.
    MeetingState {
        Recording => "recording", Paused => "paused", Processing => "processing", Done => "done", Failed => "failed",
    }
    /// Which events follow `welcome`.
    Replay { Partial => "partial", Full => "full", Gap => "gap" }
    /// The error codes of command replies.
    ErrorCode {
        BadRequest => "bad_request", UnknownCommand => "unknown_command", NotFound => "not_found",
        NotRecording => "not_recording", Busy => "busy", NotAvailable => "not_available", Failed => "failed",
    }
    /// Why Voice refuses a connection before or at `hello`.
    Refusal {
        BadToken => "bad_token", UnsupportedProtocol => "unsupported_protocol", HelloTimeout => "hello_timeout",
        TooManyClients => "too_many_clients",
    }
    /// What `media.open` prepares.
    MediaKind { Audio => "audio", Frame => "frame", Video => "video" }
    /// A cloud job reports a stage in place of native audio progress.
    SplitStage { Uploading => "uploading", Queued => "queued", Running => "running" }
}

impl AsRef<str> for Track {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl MeetingState {
    /// `endedAt` comes with `processing` and every state after it.
    pub fn has_ended(self) -> bool {
        matches!(self, MeetingState::Processing | MeetingState::Done | MeetingState::Failed)
    }

    /// `reason` comes with `processing` and `failed`.
    pub fn needs_reason(self) -> bool {
        matches!(self, MeetingState::Processing | MeetingState::Failed)
    }
}

impl Refusal {
    fn details(self) -> (u16, &'static str) {
        match self {
            Self::BadToken => (close::BAD_TOKEN, "The token doesn't match."),
            Self::UnsupportedProtocol => {
                (close::UNSUPPORTED_PROTOCOL, "Voice doesn't speak the requested protocol version.")
            }
            Self::HelloTimeout => (close::HELLO_TIMEOUT, "The first message wasn't a hello within 5 seconds."),
            Self::TooManyClients => (close::TOO_MANY_CLIENTS, "Four clients are already connected."),
        }
    }

    pub fn close_code(self) -> u16 {
        self.details().0
    }

    pub fn message(self) -> ErrorMessage {
        ErrorMessage { code: self.as_str().to_owned(), message: self.details().1.to_owned() }
    }
}

/// Known mark names and the original string for extensions from newer Voice versions.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", from = "String")]
pub enum MarkKind {
    User,
    Dictation,
    Gap,
    Device,
    Dropped,
    #[serde(untagged)]
    Other(String),
}

impl MarkKind {
    pub fn as_str(&self) -> &str {
        match self {
            Self::User => "user",
            Self::Dictation => "dictation",
            Self::Gap => "gap",
            Self::Device => "device",
            Self::Dropped => "dropped",
            Self::Other(kind) => kind,
        }
    }

    pub fn parse(kind: &str) -> Self {
        let known = [Self::User, Self::Dictation, Self::Gap, Self::Device, Self::Dropped];
        known.into_iter().find(|known| known.as_str() == kind).unwrap_or_else(|| Self::Other(kind.to_owned()))
    }
}

impl From<String> for MarkKind {
    fn from(kind: String) -> Self {
        Self::parse(&kind)
    }
}

/// A message on the bridge, in either direction.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Message {
    /// Live window protection, echoed by each Rukoo. Zero releases the hold.
    Rolling {
        request: u32,
    },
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

/// Keep the JSON representation and its ordered boundary checks beside each field.
macro_rules! payload {
    ($(#[$doc:meta])* $name:ident($($derive:ident),*) |$fields:ident| {
        $($(#[$attr:meta])* $field:ident: $ty:ty = $read:expr),+ $(,)?
    } $(then |$value:ident| $verify:block)?) => {
        $(#[$doc])*
        #[derive(Clone, PartialEq, Serialize, Deserialize, $($derive),*)]
        #[serde(rename_all = "camelCase")]
        pub struct $name { $($(#[$attr])* pub $field: $ty,)+ }

        impl $name {
            pub(super) fn checked($fields: &check::Fields<'_>) -> check::Checked<Self> {
                let payload = Self { $($field: $read,)+ };
                $(let $value = &payload; $verify)?
                Ok(payload)
            }
        }
    };
}

payload! {
    /// A desktop client's first message.
    Hello(Eq) |f| {
        protocol: u32 = f.read("protocol", check::version)?,
        token: String = f.read("token", check::token)?,
        client: String = f.read("client", check::short_text)?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        client_version: Option<String> = f.read_optional("clientVersion", check::owned_text)?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        /// Participate in the live-only replay protection handshake.
        protect_replay: Option<bool> = f.read_optional("protectReplay", Value::as_bool)?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        /// Receive replies without the historical or live event stream.
        commands_only: Option<bool> = f.read_optional("commandsOnly", Value::as_bool)?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        /// The window owner to exclude from screen recordings, when supplied.
        pid: Option<u64> = f.read_optional("pid", check::positive)?,
        instance: Option<String> = f.read_nullable("instance", check::instance)?,
        after: u64 = f.read("after", Value::as_u64)?,
    }
}

debug_fields! { Hello { protocol, token = "<redacted>", client, client_version, protect_replay, commands_only, pid, instance, after } }

payload! {
    /// Voice's answer to a good `hello`.
    Welcome(Debug, Eq) |f| {
        protocol: u32 = f.read("protocol", check::version)?,
        voice_version: String = f.read("voiceVersion", check::owned_text)?,
        instance: String = f.read("instance", check::instance)?,
        head: u64 = f.read("head", Value::as_u64)?,
        oldest: u64 = f.read("oldest", Value::as_u64)?,
        replay: Replay = f.named("replay", Replay::parse)?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        commands_only: Option<bool> = f.read_optional("commandsOnly", Value::as_bool)?,
        status: Status = Status::checked(&check::Fields(f.read("status", Value::as_object)?))?,
    }
}

payload! {
    /// What Voice is doing right now: the `status` event and the status in `welcome`.
    Status(Debug, Default, Eq) |f| {
        /// A paused meeting also counts as recording.
        recording: Option<MeetingId> = f.read_nullable("recording", check::meeting_id)?,
        dictating: bool = f.read("dictating", Value::as_bool)?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        screen_default: Option<ScreenMode> = f.read_optional("screenDefault", |v| ScreenMode::parse(v.as_str()?))?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        diarization: Option<StatusDiarization> = f.read_optional("diarization", |v| StatusDiarization::checked(&check::Fields(v.as_object()?)).ok())?,
    }
}

payload! {
    /// Readiness for post-meeting diarization.
    StatusDiarization(Debug, Eq) |f| {
        provider: String = f.read("provider", check::short_text)?,
        /// Empty for Nemotron.
        model: String = f.read("model", check::bounded_text::<{ crate::MAX_DIARIZATION_MODEL_CHARS }>)?,
        ready: bool = f.read("ready", Value::as_bool)?,
    }
}

payload! {
    /// The message Voice sends before it closes a connection it refuses.
    ErrorMessage(Debug, Eq) |f| {
        code: String = f.read("code", check::id_text)?,
        message: String = f.read("message", check::owned_text)?,
    }
}

/// A stored event, with its sequence number; `meeting` is there for meeting events only.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    pub seq: u64,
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

/// Declares each public tag beside the payload it identifies. Unknown tags carry their original JSON.
macro_rules! wire_body {
    ($body:ident, $module:ident, $name:ident, $data:ident, |$input:ident|;
        $($constant:ident = $wire:literal => $(#[$attr:meta])* $variant:ident $(($payload:ty))?
            $({$($(#[$attr_field:meta])* $field:ident: $ty:ty = $read:expr),+ $(,)?})?),+ $(,)?) => {
        pub mod $module {
            $(pub const $constant: &str = $wire;)+
            wire_body!(@meeting $module; $($constant)|+);
        }
        #[derive(Clone, Debug, PartialEq, Serialize)]
        #[serde(untagged)]
        pub enum $body {
            $($(#[$attr])* $variant $(($payload))? $({$($(#[$attr_field])* $field: $ty,)+})?,)+
            Unknown { #[serde(skip)] $name: String, #[serde(flatten)] $data: Object },
        }
        impl $body {
            pub fn name(&self) -> &str {
                match self { $(Self::$variant { .. } => $wire,)+ Self::Unknown { $name, .. } => $name }
            }

            pub fn $data(&self) -> Value {
                serde_json::to_value(self).expect("a bridge payload serializes to JSON")
            }

            pub(super) fn checked(tag: &str, $input: &check::Fields<'_>) -> check::Checked<Self> {
                Ok(match tag {
                    $($wire => {
                        $($(let $field = $read;)+)?
                        Self::$variant $((<$payload>::checked($input)?))? $({$($field,)+})?
                    },)+
                    unknown => Self::Unknown { $name: unknown.to_owned(), $data: $input.0.clone() },
                })
            }
        }
    };
    (@meeting events; $($constant:ident)|+) => {
        pub fn is_meeting_event(name: &str) -> bool { name != STATUS && matches!(name, $($constant)|+) }
    };
    (@meeting commands; $($constant:ident)|+) => {};
}

wire_body! { EventBody, events, event, data, |f|;
    STATUS = "status" => Status(Status),
    MEETING_STARTED = "meeting.started" => MeetingStarted(MeetingStarted),
    MEETING_STARTING = "meeting.starting" => MeetingStarting(MeetingStarting),
    MEETING_STATE = "meeting.state" => MeetingState(MeetingStateChange),
    SPEAKER = "speaker" => Speaker(Speaker),
    SPEAKER_REMOVED = "speaker.removed" => SpeakerRemoved(SpeakerRemoved),
    PASSAGE = "passage" => Passage(Passage),
    PASSAGE_REMOVED = "passage.removed" => PassageRemoved(PassageRemoved),
    MARK = "mark" => Mark(Mark),
    FRAME = "frame" => Frame(Frame),
    MEETING_REMOVED = "meeting.removed" => MeetingRemoved {
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String> = f.read_optional("reason", check::short_text)?,
    },
    MEETING_DATA = "meeting.data" => MeetingData {
        writer: String = f.read("writer", check::short_text)?,
        data: Object = f.read("data", Value::as_object)?.clone(),
    },
}

payload! {
    /// `meeting.started`.
    MeetingStarted(Debug) |f| {
        title: String = f.read("title", check::owned_text)?,
        started_at: u64 = f.read("startedAt", Value::as_u64)?,
        tracks: Vec<Track> = f.read("tracks", check::tracks)?,
        screen: ScreenMode = f.named("screen", ScreenMode::parse)?,
        started_by: StartedBy = f.named("startedBy", StartedBy::parse)?,
        context: Option<Object> = f.read_nullable("context", Value::as_object)?.cloned(),
    }
}

payload! {
    /// Emitted before screen capture while waiting for meeting.protected acknowledgements.
    MeetingStarting(Debug, Eq) |f| {
        screen: ScreenMode = f.named("screen", ScreenMode::parse)?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request: Option<String> = f.read_optional("request", check::short_text)?,
    }
}

payload! {
    /// `meeting.state`.
    MeetingStateChange(Debug, Eq) |f| {
        state: MeetingState = f.named("state", MeetingState::parse)?,
        /// The meeting time of the change.
        at: u64 = f.read("at", Value::as_u64)?,
        /// Comes with `processing` and every state after it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ended_at: Option<u64> = f.read_optional("endedAt", Value::as_u64)?,
        /// With `processing` and `failed`: `user`, `rukoo`, `interrupted`, `limit`, or an error text.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String> = f.read_optional("reason", check::owned_text)?,
    } then |value| {
        if value.state.has_ended() && value.ended_at.is_none() {
            return Err(check::Invalid::new("endedAt"));
        }
        if value.state.needs_reason() && value.reason.as_deref().is_none_or(str::is_empty) {
            return Err(check::Invalid::new("reason"));
        }
    }
}

payload! {
    /// `speaker`.
    Speaker(Debug, Eq) |f| {
        id: String = f.read("id", check::id_text)?,
        track: Track = f.named("track", Track::parse)?,
        label: String = f.read("label", check::owned_text)?,
    }
}

payload! {
    /// A later diarization can reuse this speaker ID.
    SpeakerRemoved(Debug, Eq) |f| {
        id: String = f.read("id", check::id_text)?,
    }
}

payload! {
    /// `passage`: a stretch of transcript.
    Passage(Debug, Eq) |f| {
        /// [`passage_id`](crate::passage_id) of the track and the start.
        id: String = f.read("id", check::owned_text)?,
        track: Track = f.named("track", Track::parse)?,
        speaker: Option<String> = f.read_nullable("speaker", check::id_text)?,
        start: u64 = f.read("start", Value::as_u64)?,
        end: u64 = f.read("end", Value::as_u64)?,
        text: String = f.read("text", check::owned_text)?,
        revision: u64 = f.read("revision", check::positive)?,
        dictation: bool = f.read("dictation", Value::as_bool)?,
        language: Option<String> = f.read_nullable("language", check::owned_text)?,
    } then |value| {
        if value.end < value.start {
            return Err(check::Invalid::new("end"));
        }
        if value.id != crate::passage_id(value.track, value.start) {
            return Err(check::Invalid::new("id"));
        }
    }
}

payload! {
    /// `passage.removed`.
    PassageRemoved(Debug, Eq) |f| {
        id: String = f.read("id", check::id_text)?,
    }
}

payload! {
    /// `mark`: something that happened at a moment in the meeting.
    Mark(Debug, Eq) |f| {
        id: String = f.read("id", check::id_text)?,
        kind: MarkKind = MarkKind::parse(&f.read("kind", check::id_text)?),
        at: u64 = f.read("at", Value::as_u64)?,
        until: Option<u64> = f.read_nullable("until", Value::as_u64)?,
        /// `None` when the mark is about the whole meeting.
        track: Option<MarkTrack> = f.read_nullable("track", |v| MarkTrack::parse(v.as_str()?))?,
        detail: Option<String> = f.read_nullable("detail", check::owned_text)?,
        label: Option<String> = f.read_nullable("label", check::owned_text)?,
    } then |value| {
        if value.until.is_some_and(|until| until < value.at) {
            return Err(check::Invalid::new("until"));
        }
    }
}

payload! {
    /// An OCR sample and its screen dimensions at meeting time.
    Frame(Debug, Eq) |f| {
        id: String = f.read("id", check::id_text)?,
        at: u64 = f.read("at", Value::as_u64)?,
        width: u32 = f.read("width", check::uint32)?,
        height: u32 = f.read("height", check::uint32)?,
        text: String = f.read("text", check::owned_text)?,
    }
}

/// A command from Rukoo; `id` is Rukoo's own, returned unchanged in the reply.
#[derive(Clone, Debug, PartialEq)]
pub struct Command {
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

wire_body! { CommandBody, commands, command, args, |f|;
    MEETING_START = "meeting.start" => MeetingStart(StartArgs),
    MEETING_STOP = "meeting.stop" => MeetingStop { meeting: MeetingId = f.meeting()? },
    MEETING_DELETE = "meeting.delete" => MeetingDelete { meeting: MeetingId = f.meeting()? },
    // Transcribes a `failed` meeting again from what is recorded.
    MEETING_RETRY = "meeting.retry" => MeetingRetry { meeting: MeetingId = f.meeting()? },
    MEETING_PAUSE = "meeting.pause" => MeetingPause { meeting: MeetingId = f.meeting()? },
    MEETING_RESUME = "meeting.resume" => MeetingResume { meeting: MeetingId = f.meeting()? },
    MEETING_MARK = "meeting.mark" => MeetingMark {
        meeting: MeetingId = f.meeting()?,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String> = f.read_optional("label", check::bounded_text::<{ crate::MAX_LABEL_CHARS }>)?,
    },
    MEETING_LIST = "meeting.list" => MeetingList {
        limit: u64 = f.read_optional("limit", check::positive)?.unwrap_or(crate::DEFAULT_LIST_LIMIT),
    },
    MEETING_GET = "meeting.get" => MeetingGet { meeting: MeetingId = f.meeting()? },
    FRAME_GET = "frame.get" => FrameGet { meeting: MeetingId = f.meeting()?, at: u64 = f.read("at", Value::as_u64)? },
    STATUS_GET = "status.get" => #[serde(serialize_with = "empty_args")] StatusGet,
    SYNC_PULL = "sync.pull" => #[serde(serialize_with = "empty_args")] SyncPull,
    SYNC_SETTINGS_GET = "sync.settings.get" => #[serde(serialize_with = "empty_args")] SyncSettingsGet,
    SYNC_SETTINGS_SET = "sync.settings.set" => SyncSettingsSet {
        settings: SyncSettings = SyncSettings::checked(&check::Fields(f.read("settings", Value::as_object)?))?,
    },
    CLIP_GET = "clip.get" => ClipGet {
        meeting: MeetingId = f.meeting()?,
        start: u64 = f.read("start", Value::as_u64)?,
        end: u64 = f.read("end", |v| v.as_u64().filter(|n| *n >= start))?,
    },
    MEETING_PROTECTED = "meeting.protected" => MeetingProtected {
        meeting: MeetingId = f.meeting()?,
        #[serde(skip_serializing_if = "Option::is_none")]
        request: Option<String> = f.read_optional("request", check::short_text)?,
    },
    SCREEN_GET = "screen.get" => ScreenGet { meeting: MeetingId = f.meeting()? },
    SCREEN_SELECT = "screen.select" => ScreenSelect {
        meeting: MeetingId = f.meeting()?,
        monitor: String = f.read("monitor", check::short_text)?,
    },
    SCREEN_SET = "screen.set" => ScreenSet {
        meeting: MeetingId = f.meeting()?,
        screen: ScreenMode = f.named("screen", ScreenMode::parse)?,
        #[serde(skip_serializing_if = "Option::is_none")]
        monitor: Option<String> = f.read_optional("monitor", check::short_text)?,
    },
    MEDIA_OPEN = "media.open" => MediaOpen(MediaOpenArgs),
    REPLAY_FREEZE = "replay.freeze" => ReplayFreeze {
        seconds: u64 = f.read("seconds", |v| check::positive(v).filter(|n| *n <= 300))?,
    },
    REPLAY_FRAME = "replay.frame" => ReplayFrame {
        pin: String = f.read("pin", check::replay_pin)?,
        index: u64 = f.read("index", |v| v.as_u64().filter(|n| *n < 300))?,
    },
    REPLAY_TEXT = "replay.text" => ReplayText {
        pin: String = f.read("pin", check::replay_pin)?,
        start: u64 = f.read("start", |v| v.as_u64().filter(|n| *n < 300))?,
    },
    REPLAY_RELEASE = "replay.release" => ReplayRelease {
        pin: String = f.read("pin", check::replay_pin)?,
    },
    MEDIA_READ = "media.read" => MediaRead {
        media: String = f.read("media", check::media_id)?,
        offset: u64 = f.read("offset", Value::as_u64)?,
        length: u64 = f.read("length", |v| check::positive(v).filter(|n| *n <= crate::MAX_MEDIA_READ))?,
    },
    SPEAKERS_SPLIT = "speakers.split" => SpeakersSplit {
        meeting: MeetingId = f.meeting()?,
        track: Track = f.read("track", |v| (v == "mic").then_some(Track::Mic))?,
    },
    SPEAKERS_DIARIZE = "speakers.diarize" => SpeakersDiarize {
        meeting: MeetingId = f.meeting()?,
        track: Track = f.named("track", Track::parse)?,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        force: bool = f.read_optional("force", Value::as_bool)?.unwrap_or(false),
    },
    SPEAKERS_STATUS = "speakers.status" => SpeakersStatus {
        meeting: MeetingId = f.meeting()?,
        track: Track = f.named("track", Track::parse)?,
    },
    MEETING_DATA_SET = "meeting.data.set" => MeetingDataSet {
        meeting: MeetingId = f.meeting()?,
        data: Object = f.read("data", Value::as_object)?.clone(),
    },
    MEDIA_PREFETCH = "media.prefetch" => #[serde(serialize_with = "prefetch_args")] MediaPrefetch {
        meeting: MeetingId = {
            let meeting = f.meeting()?;
            f.read("kind", |value| (value == PREFETCH_FRAMES).then_some(()))?;
            meeting
        },
    },
    MEDIA_KEEP = "media.keep" => MediaKeep {
        meeting: MeetingId = f.meeting()?,
        #[serde(skip_serializing_if = "Option::is_none")]
        keep: Option<bool> = f.read_optional("keep", Value::as_bool)?,
    },
}

fn empty_args<S: Serializer>(s: S) -> Result<S::Ok, S::Error> {
    Object::new().serialize(s)
}

fn prefetch_args<S: Serializer>(meeting: &MeetingId, s: S) -> Result<S::Ok, S::Error> {
    json!({ "meeting": meeting, "kind": PREFETCH_FRAMES }).serialize(s)
}

payload! {
    /// The arguments of `meeting.start`. Voice uses the Settings default for each one left out.
    StartArgs(Debug, Default) |f| {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String> = f.read_optional("title", check::bounded_text::<{ crate::MAX_TITLE_CHARS }>)?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tracks: Option<Vec<Track>> = f.read_optional("tracks", check::tracks)?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        screen: Option<ScreenMode> = f.read_optional("screen", |v| ScreenMode::parse(v.as_str()?))?,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        context: Option<Object> = f.read_optional("context", check::context)?,
    }
}

payload! {
    /// Shared bucket settings. Debug masks the secret and recovery code.
    SyncSettings(Default, Eq) |f| {
        service: String = f.read("service", check::sync_text::<false>)?,
        endpoint: String = f.read("endpoint", check::sync_text::<false>)?,
        region: String = f.read("region", check::sync_text::<false>)?,
        bucket: String = f.read("bucket", check::sync_text::<true>)?,
        prefix: String = f.read("prefix", check::sync_text::<false>)?,
        access_key_id: String = f.read("accessKeyId", check::sync_text::<true>)?,
        url_style: String = f.read("urlStyle", check::sync_text::<false>)?,
        retention: String = f.read("retention", check::sync_text::<false>)?,
        secret: String = f.read("secret", check::sync_text::<true>)?,
        key: String = f.read("key", check::sync_text::<true>)?,
    }
}

impl SyncSettings {
    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).expect("sync settings serialize to JSON")
    }
}

debug_fields! { SyncSettings { service, endpoint, region, bucket, prefix, access_key_id, url_style, retention, secret = "<hidden>", key = "<hidden>" } }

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
    /// Voice's settings are half another computer's: ask again later.
    pub const APPLYING: &str = "applying";
}

/// The arguments of `media.open`, in meeting ms; Voice requires `end` for audio and video.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize)]
pub struct MediaOpenArgs {
    pub meeting: MeetingId,
    pub kind: MediaKind,
    pub start: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<u64>,
    /// Allows a partial audio mix ending at a segment boundary.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub piece: bool,
}

impl MediaOpenArgs {
    pub(super) fn checked(f: &check::Fields<'_>) -> check::Checked<Self> {
        let meeting = f.meeting()?;
        let kind = f.named("kind", MediaKind::parse)?;
        let start = f.read("start", Value::as_u64)?;
        let end = f.read_optional("end", |v| {
            v.as_u64().filter(|&end| (start..=start.saturating_add(crate::MAX_MEDIA_SPAN_MS)).contains(&end))
        })?;
        let piece = f.read_optional("piece", Value::as_bool)?.unwrap_or(false);
        Ok(Self { meeting, kind, start, end, piece })
    }
}

/// Returns standard padded base64 without line breaks.
pub fn media_read_result(offset: u64, bytes: &[u8]) -> Value {
    json!({ "offset": offset, "data": STANDARD.encode(bytes) })
}

/// Voice's answer to one command.
#[derive(Clone, Debug, PartialEq)]
pub struct Reply {
    pub id: String,
    pub outcome: Result<Object, ReplyError>,
}

impl Reply {
    pub fn error(id: impl Into<String>, error: ReplyError) -> Reply {
        Reply { id: id.into(), outcome: Err(error) }
    }
}

impl Serialize for Reply {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut reply = serializer.serialize_struct("Reply", 3)?;
        reply.serialize_field("id", &self.id)?;
        reply.serialize_field("ok", &self.outcome.is_ok())?;
        match &self.outcome {
            Ok(result) => reply.serialize_field("result", result)?,
            Err(error) => reply.serialize_field("error", error)?,
        }
        reply.end()
    }
}

payload! {
    /// The `error` of a failed reply.
    ReplyError(Debug, Eq) |f| {
        /// An [`ErrorCode`], kept as text so codes from a newer Voice survive.
        code: String = f.read("code", check::id_text)?,
        /// English, for logs. Rukoo shows its own text for a code.
        message: String = f.read("message", check::owned_text)?,
        /// For `busy`: the meeting that is recording.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        meeting: Option<MeetingId> = f.read_optional("meeting", check::meeting_id)?,
        /// See split_reasons for speaker refusals.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String> = f.read_optional("reason", check::owned_text)?,
    }
}

impl ReplyError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> ReplyError {
        ReplyError { code: code.as_str().to_owned(), message: message.into(), meeting: None, reason: None }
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

/// The result of `speakers.split`, `speakers.diarize` and `speakers.status`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum SplitResult {
    /// Native progress uses meeting milliseconds. A cloud job reports its stage.
    Running {
        at: u64,
        end: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        stage: Option<SplitStage>,
    },
    /// Legacy splits omit engine, model and generation. A fresh diarization increments generation.
    Done {
        voices: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        engine: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        generation: Option<u64>,
    },
    /// `speakers.status` only: no run of the track goes on and none was stored.
    None,
}

impl SplitResult {
    /// Done with `voices` voices, without `engine` and `model`.
    pub fn done(voices: u64) -> SplitResult {
        SplitResult::Done { voices, engine: None, model: None, generation: None }
    }

    /// Running at `at` of `end` ms, without a stage, as a diarizer on this computer answers.
    pub fn running(at: u64, end: u64) -> SplitResult {
        SplitResult::Running { at, end, stage: None }
    }

    /// Running in a cloud diarizer's `stage`, with `at` and `end` 0.
    pub fn staged(stage: SplitStage) -> SplitResult {
        SplitResult::Running { at: 0, end: 0, stage: Some(stage) }
    }

    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).expect("a split result serializes")
    }
}

/// The result of `media.open`: `Preparing` until Rukoo's repeated `media.open` finds it ready.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MediaOpenResult {
    Preparing {
        media: String,
    },
    /// A partial audio piece sets more when another segment follows.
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
            MediaOpenResult::Ready { media, kind, size, start, end, more } => {
                let mut value = json!({ "media": media, "ready": true, "type": kind, "size": size,
                    "start": start, "end": end });
                if *more {
                    value["more"] = true.into();
                }
                value
            }
        }
    }
}

/// One meeting in the result of `meeting.list`; `ended_at` is `None` while recording.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingSummary {
    pub id: MeetingId,
    pub title: String,
    pub started_at: u64,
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

debug_fields! { Discovery { protocol, min_protocol, port, token = "<redacted>", pid, instance, voice_version, started_at } }
