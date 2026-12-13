use std::time::{SystemTime, UNIX_EPOCH};
use std::{fmt, io};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::Invalid;

/// A meeting id: `m-`, the start time in UTC as `YYYYMMDD-HHMMSS`, a dash and four lowercase
/// hex digits, such as `m-20261030-171203-4f2a`.
#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct MeetingId(String);

impl MeetingId {
    /// A new id for a meeting that starts at `now`. Meetings started in the same second share the
    /// random suffix once in 65,536 times, so the caller still checks that the folder is new.
    pub fn new(now: SystemTime) -> MeetingId {
        let since_epoch = now.duration_since(UNIX_EPOCH).unwrap_or_default();
        let mut suffix = [0u8; 2];
        if getrandom::fill(&mut suffix).is_err() {
            // The suffix only separates meetings started in the same second; it guards no secret.
            suffix = (since_epoch.subsec_nanos() as u16).to_le_bytes();
        }
        let millis = u64::try_from(since_epoch.as_millis()).unwrap_or(u64::MAX);
        MeetingId::with_suffix(millis, u16::from_le_bytes(suffix))
    }

    /// The id for a meeting that started `started_at` ms after the Unix epoch, with a chosen suffix.
    pub fn with_suffix(started_at: u64, suffix: u16) -> MeetingId {
        let secs = started_at / 1000;
        let (year, month, day) = civil_from_days(secs / 86_400);
        let of_day = secs % 86_400;
        let (hours, minutes, seconds) = (of_day / 3600, of_day % 3600 / 60, of_day % 60);
        MeetingId(format!("m-{year:04}{month:02}{day:02}-{hours:02}{minutes:02}{seconds:02}-{suffix:04x}"))
    }

    /// Reads an id, or `None` when it doesn't have the shape of one.
    pub fn parse(id: &str) -> Option<MeetingId> {
        is_meeting_id(id).then(|| MeetingId(id.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn into_string(self) -> String {
        self.0
    }
}

impl fmt::Debug for MeetingId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(&self.0, f)
    }
}

impl fmt::Display for MeetingId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl AsRef<str> for MeetingId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for MeetingId {
    type Error = Invalid;

    fn try_from(id: String) -> Result<MeetingId, Invalid> {
        if is_meeting_id(&id) {
            Ok(MeetingId(id))
        } else {
            Err(Invalid::new("meeting"))
        }
    }
}

impl Serialize for MeetingId {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for MeetingId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<MeetingId, D::Error> {
        let id = String::deserialize(deserializer)?;
        MeetingId::try_from(id).map_err(|_| serde::de::Error::custom("not a meeting id"))
    }
}

/// True when `id` matches `^m-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$`.
pub fn is_meeting_id(id: &str) -> bool {
    let b = id.as_bytes();
    b.len() == 22
        && b.starts_with(b"m-")
        && b[2..10].iter().all(u8::is_ascii_digit)
        && b[10] == b'-'
        && b[11..17].iter().all(u8::is_ascii_digit)
        && b[17] == b'-'
        && b[18..].iter().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

/// True when `token` matches `^[A-Za-z0-9_-]{43}$`: 32 bytes in base64url without padding.
pub fn is_token(token: &str) -> bool {
    token.len() == 43 && is_base64url(token)
}

/// True when `instance` matches `^[A-Za-z0-9_-]{22}$`: 16 bytes in base64url without padding.
pub fn is_instance(instance: &str) -> bool {
    instance.len() == 22 && is_base64url(instance)
}

/// True when `media` matches `^md-[A-Za-z0-9_-]{22}$`: a prepared file of `media.open`.
pub fn is_media_id(media: &str) -> bool {
    media.strip_prefix("md-").is_some_and(is_instance)
}

fn is_base64url(text: &str) -> bool {
    text.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

/// A fresh bridge token: 32 random bytes from the operating system, in base64url.
pub fn new_token() -> io::Result<String> {
    random_base64url::<32>()
}

/// A fresh instance id: 16 random bytes from the operating system, in base64url.
pub fn new_instance() -> io::Result<String> {
    random_base64url::<16>()
}

/// A fresh id for a prepared media file: `md-` and 16 random bytes in base64url.
pub fn new_media_id() -> io::Result<String> {
    Ok(format!("md-{}", new_instance()?))
}

fn random_base64url<const N: usize>() -> io::Result<String> {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).map_err(|e| io::Error::other(format!("no random bytes: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// The id of a passage: the track, a dash and its start in ms as nine digits (more from 11 days
/// on), such as `call-000065320`.
pub fn passage_id(track: impl AsRef<str>, start: u64) -> String {
    format!("{}-{start:09}", track.as_ref())
}

/// Days since 1970-01-01 as a proleptic Gregorian (year, month, day): Howard Hinnant's
/// `civil_from_days`, limited to dates after the epoch.
fn civil_from_days(days: u64) -> (u64, u64, u64) {
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + u64::from(month <= 2), month, day)
}
