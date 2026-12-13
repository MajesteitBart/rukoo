//! Replies and error kinds specific to this worker.

use crate::long_audio::Recognized;
use serde::Serialize;
use serde_json::Value;

/// Error kinds the client can act on: a failure is `{"ok":false,"kind":…,"error":"<English message>"}`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    BadRequest,
    NotLoaded,
    MissingModel,
    BadModel,
    Failed,
}

impl voice_worker::ErrorKind for ErrorKind {
    const BAD_REQUEST: Self = Self::BadRequest;
}

pub type Failure = voice_worker::Failure<ErrorKind>;

/// One response line. Fields that don't apply to the op are left out.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub load_ms: Option<u64>,
    /// `text`, `tokens`, `timestamps` and `durations`, in that order.
    #[serde(flatten)]
    pub recognized: Option<Recognized>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<ErrorKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl Response {
    pub fn ok() -> Self {
        Self { ok: true, ..Self::default() }
    }
}
