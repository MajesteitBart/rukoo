//! Speaker labels for a meeting's call track: who the pipeline asks (Nemotron on this computer,
//! pyannoteAI's live service or Mistral's realtime stream), and what Settings reads back about
//! it. The public types here are frozen; the followers, the binarizer and the matching are private
//! modules of this one. `split` tells apart the voices on either track of a stopped meeting, on
//! request.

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
use voice_core::speakers::Diarizer;

use crate::pipeline::ConsentCheck;

#[derive(Clone)]
pub enum Labels {
    /// The whole call is `call-1`, as in Voice 0.1. `reason` is a Settings reason code, such as
    /// `off`, `cpu` or `runtime`, or for pyannoteAI `key`, `consent` or `config`.
    Off { reason: String },
    /// Nemotron on this computer.
    Local { diarizer: Arc<dyn Diarizer> },
    /// pyannoteAI's live service. `allowed` is the user's agreement to stream the call there: no
    /// audio leaves without it, and labels stop for the meeting when it is taken back.
    Cloud {
        diarizer: Arc<dyn LiveCloudDiarizer>,
        allowed: ConsentCheck,
    },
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
