//! Validate fields in protocol order and report the first invalid wire name.

use std::fmt;

use serde_json::Value;

use crate::message::{
    events, Command, CommandBody, Discovery, ErrorMessage, Event, EventBody, Hello, MediaOpenResult, Message, Object,
    Reply, ReplyError, SplitResult, SplitStage, SyncSettings, Track, Welcome,
};
use crate::{
    is_instance, is_media_id, is_token, MeetingId, Side, MAX_CONTEXT_BYTES, MAX_ID_CHARS, MAX_SYNC_FIELD_CHARS,
};

/// A message that breaks a rule. `reason` names the field, as the fixtures do.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Invalid {
    pub reason: String,
}

impl Invalid {
    pub fn new(reason: impl Into<String>) -> Invalid {
        Invalid { reason: reason.into() }
    }
}

impl fmt::Display for Invalid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "`{}` is missing or invalid", self.reason)
    }
}

impl std::error::Error for Invalid {}

pub(super) type Checked<T> = Result<T, Invalid>;

fn invalid<T>(reason: &str) -> Checked<T> {
    Err(Invalid::new(reason))
}

/// Checks a message that `from` sent and builds the typed message. Rukoo sends `hello` and
/// `command`; Voice sends `welcome`, `error`, `event` and `reply`; anything else fails with the
/// reason `type`. An unknown event or command comes back as [`EventBody::Unknown`] or
/// [`CommandBody::Unknown`].
pub fn validate_incoming(from: Side, value: &Value) -> Result<Message, Invalid> {
    let fields = Fields(value.as_object().ok_or_else(|| Invalid::new("type"))?);
    match (from, fields.read("type", Value::as_str)?) {
        (_, "rolling") => Ok(Message::Rolling { request: fields.read("request", uint32)? }),
        (Side::Rukoo, "hello") => Hello::checked(&fields).map(Message::Hello),
        (Side::Rukoo, "command") => command(&fields).map(Message::Command),
        (Side::Voice, "welcome") => Welcome::checked(&fields).map(Message::Welcome),
        (Side::Voice, "error") => ErrorMessage::checked(&fields).map(Message::Error),
        (Side::Voice, "event") => event(&fields).map(Message::Event),
        (Side::Voice, "reply") => reply(&fields).map(Message::Reply),
        _ => invalid("type"),
    }
}

/// Checks a discovery file.
pub fn validate_discovery(value: &Value) -> Result<Discovery, Invalid> {
    let f = Fields(value.as_object().ok_or_else(|| Invalid::new("protocol"))?);
    let protocol = f.read("protocol", version)?;
    let min_protocol = f.read("minProtocol", version)?;
    if min_protocol > protocol {
        return invalid("minProtocol");
    }
    let port = f.read("port", |v| u16::try_from(positive(v)?).ok())?;
    let token = f.read("token", token)?;
    let pid = f.read("pid", uint32)?;
    let instance = f.read("instance", instance)?;
    let voice_version = f.read("voiceVersion", owned_text)?;
    let started_at = f.read("startedAt", Value::as_u64)?;
    Ok(Discovery { protocol, min_protocol, port, token, pid, instance, voice_version, started_at })
}

fn event(f: &Fields) -> Checked<Event> {
    let seq = f.read("seq", positive)?;
    let name = f.read("event", |v| v.as_str().filter(|s| !s.is_empty()))?;
    let created_at = f.read("createdAt", Value::as_u64)?;
    let meeting = f.read_optional("meeting", meeting_id)?;
    let data = Fields(f.read("data", Value::as_object)?);
    if events::is_meeting_event(name) && meeting.is_none() {
        return invalid("meeting");
    }
    let body = EventBody::checked(name, &data)?;
    Ok(Event { seq, meeting, created_at, body })
}

fn command(f: &Fields) -> Checked<Command> {
    let id = f.read("id", short_text)?;
    let name = f.read("command", |v| v.as_str().filter(|s| !s.is_empty()))?;
    let empty = Object::new();
    let args = f.read_optional("args", Value::as_object)?.unwrap_or(&empty);
    let body = CommandBody::checked(name, &Fields(args))?;
    Ok(Command { id, body })
}

/// The result of `sync.settings.get`: `{ "settings": null }`, or settings checked as `sync.settings.set`'s.
pub fn validate_sync_settings_result(result: &Object) -> Result<Option<SyncSettings>, Invalid> {
    Fields(result).read_nullable("settings", Value::as_object)?.map(|o| SyncSettings::checked(&Fields(o))).transpose()
}

fn reply(f: &Fields) -> Checked<Reply> {
    let id = f.read("id", short_text)?;
    let outcome = if f.read("ok", Value::as_bool)? {
        Ok(f.read("result", Value::as_object)?.clone())
    } else {
        Err(f.read("error", |v| ReplyError::checked(&Fields(v.as_object()?)).ok())?)
    };
    Ok(Reply { id, outcome })
}

/// Validate a diarization reply after matching its command ID.
pub fn validate_split_result(result: &Object) -> Result<SplitResult, Invalid> {
    let f = Fields(result);
    match f.read("state", Value::as_str)? {
        "running" => Ok(SplitResult::Running {
            at: f.read("at", Value::as_u64)?,
            end: f.read("end", Value::as_u64)?,
            stage: f.read_optional("stage", |v| SplitStage::parse(v.as_str()?))?,
        }),
        "done" => Ok(SplitResult::Done {
            voices: f.read("voices", positive)?,
            engine: f.read_optional("engine", owned_text)?,
            model: f.read_optional("model", owned_text)?,
            generation: f.read_optional("generation", positive)?,
        }),
        "none" => Ok(SplitResult::None),
        _ => invalid("state"),
    }
}

/// Validate a media.open reply after matching its command ID.
pub fn validate_media_open_result(result: &Object) -> Result<MediaOpenResult, Invalid> {
    let f = Fields(result);
    let media = f.read("media", media_id)?;
    if !f.read("ready", Value::as_bool)? {
        return Ok(MediaOpenResult::Preparing { media });
    }
    let kind = f.read("type", owned_text)?;
    let size = f.read("size", Value::as_u64)?;
    let start = f.read("start", Value::as_u64)?;
    let end = f.read("end", Value::as_u64)?;
    if end < start {
        return invalid("end");
    }
    let more = f.read_optional("more", Value::as_bool)?.unwrap_or(false);
    Ok(MediaOpenResult::Ready { media, kind, size, start, end, more })
}

/// Typed reads of an object's fields; every failure names the field. "Required" fields must be
/// there, "nullable" ones must be there and may be `null`, "optional" ones may be left out (or `null`).
pub(super) struct Fields<'a>(pub(super) &'a Object);

impl<'a> Fields<'a> {
    pub(super) fn meeting(&self) -> Checked<MeetingId> {
        self.read("meeting", meeting_id)
    }

    fn present(&self, key: &str) -> Checked<&'a Value> {
        self.0.get(key).ok_or_else(|| Invalid::new(key))
    }

    pub(super) fn read<T>(&self, key: &str, parse: impl FnOnce(&'a Value) -> Option<T>) -> Checked<T> {
        parse(self.present(key)?).ok_or_else(|| Invalid::new(key))
    }

    pub(super) fn read_optional<T>(&self, key: &str, parse: impl FnOnce(&'a Value) -> Option<T>) -> Checked<Option<T>> {
        let value = self.0.get(key).filter(|v| !v.is_null());
        value.map(|v| parse(v).ok_or_else(|| Invalid::new(key))).transpose()
    }

    pub(super) fn read_nullable<T>(&self, key: &str, parse: impl FnOnce(&'a Value) -> Option<T>) -> Checked<Option<T>> {
        self.present(key)?;
        self.read_optional(key, parse)
    }

    pub(super) fn named<T>(&self, key: &str, parse: fn(&str) -> Option<T>) -> Checked<T> {
        self.read(key, |v| parse(v.as_str()?))
    }
}

pub(super) fn positive(v: &Value) -> Option<u64> {
    v.as_u64().filter(|&n| n > 0)
}
pub(super) fn uint32(v: &Value) -> Option<u32> {
    u32::try_from(v.as_u64()?).ok()
}
pub(super) fn version(v: &Value) -> Option<u32> {
    uint32(v).filter(|&n| n > 0)
}
pub(super) fn owned_text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}
pub(super) fn bounded_text<const MAX: usize>(value: &Value) -> Option<String> {
    value.as_str().filter(|s| s.chars().count() <= MAX).map(str::to_owned)
}
pub(super) fn sync_text<const REQUIRED: bool>(value: &Value) -> Option<String> {
    bounded_text::<MAX_SYNC_FIELD_CHARS>(value).filter(|s| !REQUIRED || !s.trim().is_empty())
}
pub(super) fn context(value: &Value) -> Option<Object> {
    let object = value.as_object()?;
    (serde_json::to_vec(object).ok()?.len() <= MAX_CONTEXT_BYTES).then(|| object.clone())
}
pub(super) fn id_text(v: &Value) -> Option<String> {
    owned_text(v).filter(|s| !s.is_empty())
}
pub(super) fn short_text(v: &Value) -> Option<String> {
    id_text(v).filter(|s| s.chars().count() <= MAX_ID_CHARS)
}
pub(super) fn instance(v: &Value) -> Option<String> {
    v.as_str().filter(|s| is_instance(s)).map(str::to_owned)
}
pub(super) fn token(v: &Value) -> Option<String> {
    v.as_str().filter(|s| is_token(s)).map(str::to_owned)
}
pub(super) fn media_id(v: &Value) -> Option<String> {
    v.as_str().filter(|s| is_media_id(s)).map(str::to_owned)
}
pub(super) fn replay_pin(v: &Value) -> Option<String> {
    let pin = v.as_str()?;
    (pin.len() == 64 && pin.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))).then(|| pin.to_owned())
}
pub(super) fn meeting_id(v: &Value) -> Option<MeetingId> {
    MeetingId::parse(v.as_str()?)
}

/// Both tracks can occur once, in either order. The protocol requires at least one.
pub(super) fn tracks(value: &Value) -> Option<Vec<Track>> {
    let list = value.as_array().filter(|list| (1..=Track::ALL.len()).contains(&list.len()))?;
    let tracks: Vec<Track> = list.iter().map(|v| Track::parse(v.as_str()?)).collect::<Option<_>>()?;
    tracks.iter().enumerate().all(|(i, track)| !tracks[..i].contains(track)).then_some(tracks)
}
