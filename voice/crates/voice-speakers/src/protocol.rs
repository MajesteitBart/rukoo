//! Replies and error kinds specific to this worker.

use crate::cpu::CpuFeatures;
use serde::Serialize;
use serde_json::Value;

/// Error kinds the client can act on; main.rs's protocol notes say when each one comes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(not(windows), allow(dead_code))] // Only the runtime reports model, behind and failed.
pub enum ErrorKind {
    BadRequest,
    Cpu,
    Runtime,
    Model,
    NotOpen,
    Behind,
    Failed,
}

impl voice_worker::ErrorKind for ErrorKind {
    const BAD_REQUEST: Self = Self::BadRequest;
}

pub type Failure = voice_worker::Failure<ErrorKind>;

/// One response line. Fields that don't apply to the op are left out.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Value>,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu: Option<CpuFeatures>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speakers: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seconds_per_frame: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub load_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frames: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub probs: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<ErrorKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl Response {
    pub fn ok() -> Self {
        Self { ok: true, ..Self::default() }
    }

    pub fn failure(failure: Failure) -> Self {
        Self { ok: false, kind: Some(failure.kind), error: Some(failure.message), ..Self::default() }
    }
}
