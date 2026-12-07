//! Speaker labels for a meeting's call track (Nemotron on this computer, pyannoteAI's live service
//! or Mistral's realtime stream) and what Settings reads back. The public types here are frozen.
//! `split` tells apart the voices on either track of a stopped meeting, on request.

pub(crate) mod batch;
pub(crate) mod binarizer;
pub(crate) mod clock;
pub(crate) mod follower;
pub(crate) mod matching;
pub(crate) mod pyannote_follower;
pub(crate) mod reconcile;
pub(crate) mod split;
pub(crate) mod stream;
pub(crate) mod turns;

use std::sync::Arc;

use serde::Serialize;
use voice_core::providers::stream::StreamingSpeech;
use voice_core::speakers::pyannote::LiveCloudDiarizer;
use voice_core::speakers::{DiarError, Diarizer};
use voice_core::ProviderError;

use crate::pipeline::ConsentCheck;

#[derive(Clone)]
pub enum Labels {
    /// The whole call is `call-1`. `reason` is a Settings reason code, such as `off`, `cpu` or
    /// `runtime`, or for pyannoteAI `key`, `consent` or `config`.
    Off { reason: String },
    /// Nemotron on this computer.
    Local { diarizer: Arc<dyn Diarizer> },
    /// pyannoteAI's live service. No audio leaves without `allowed`, the user's agreement.
    Cloud { diarizer: Arc<dyn LiveCloudDiarizer>, allowed: ConsentCheck },
}

#[derive(Clone)]
pub struct StreamOptions {
    pub speech: Arc<dyn StreamingSpeech>,
    pub diarize: bool,
    pub delay_ms: u32,
    pub language: Option<String>,
    pub context_bias: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LabelState {
    Off,
    Starting,
    Matching,
    Listening,
    CatchingUp,
    Restarting,
    Finished,
    Failed,
}

/// What speaker labels do for one meeting. `mode` is `off`, `nemotron`, `pyannote` or `mistral`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabelStatus {
    pub mode: String,
    pub state: LabelState,
    pub reason: Option<String>,
    pub epoch: u64,
    pub speakers: u32,
    pub settled_ms: Option<u64>,
    pub worker_pid: Option<u32>,
}

/// What a cloud follower's step did: sent or stored something, found nothing to do now, or heard
/// the whole track.
enum Flow {
    Busy,
    Idle,
    Finished,
}

/// Why a follower's step failed: its provider's (or speaker worker's) error, or the store's.
pub(super) enum StreamError<E = ProviderError> {
    Provider(E),
    Store(String),
}

impl StreamError {
    /// The message for the log and Settings; `empty` for a provider error without one.
    fn into_message(self, empty: &str) -> String {
        match self {
            StreamError::Provider(e) if e.message.trim().is_empty() => empty.to_owned(),
            StreamError::Provider(e) => e.message,
            StreamError::Store(m) => m,
        }
    }
}

impl From<ProviderError> for StreamError {
    fn from(e: ProviderError) -> StreamError {
        StreamError::Provider(e)
    }
}

impl From<DiarError> for StreamError<DiarError> {
    fn from(e: DiarError) -> StreamError<DiarError> {
        StreamError::Provider(e)
    }
}

impl<E> From<rusqlite::Error> for StreamError<E> {
    fn from(e: rusqlite::Error) -> StreamError<E> {
        StreamError::Store(format!("the transcript store failed: {e}"))
    }
}

impl<E> From<std::io::Error> for StreamError<E> {
    fn from(e: std::io::Error) -> StreamError<E> {
        StreamError::Store(format!("the meeting folder can't be read: {e}"))
    }
}
