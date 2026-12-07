//! Speaker labels: NVIDIA Nemotron 3 Diarization on this computer in the `rukoo-voice-speakers`
//! worker, whether it can run here, and the client the meeting pipeline talks to. The worker only
//! turns audio into frame probabilities; voice-meetings makes speaker turns and stable `call-N` ids.
//! `pyannote` is the cloud alternative: pyannoteAI's live and post-meeting diarization.

pub mod api;
mod availability;
mod client;
pub mod pyannote;
mod runtime;

pub use api::*;
pub use availability::{SpeakerLabels, SpeakerOptions, Unavailable};
pub use runtime::{RuntimeInfo, RuntimeLocation};
pub use voice_worker::cpu::{detect as cpu_features, CpuFeatures};
