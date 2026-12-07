//! Consent for sending meeting audio to a cloud provider (decision 10). Settings stores the agreement as
//! `{provider, host, mode}`; without it a meeting still records and transcription waits. An agreement
//! covers one provider, host and mode: windows never cover streaming, nor the other way round.
//! pyannoteAI's speaker labels need an agreement of their own, `stream` or `batch`; a stream agreement
//! covers uploads too, a batch one never covers streaming.

use serde::Serialize;

use crate::config::{Consent, ConsentMode, DiarizationConfig};
use crate::providers::realtime::is_loopback;
use crate::providers::{endpoint_host, is_local_host, normalize_provider, stream, ProviderConfig, ProviderId};
use crate::speakers::pyannote::{DEFAULT_PYANNOTE_ENDPOINT, LABEL as PYANNOTE_LABEL};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ConsentState {
    /// Audio stays on this computer: Orukeet, or a server on a local host.
    NotNeeded,
    Granted,
    // Transcription waits until the user agrees to send audio to this provider and host, in this mode.
    Required {
        provider: String,
        label: String,
        host: String,
        mode: ConsentMode,
    },
}

pub fn state(cfg: &ProviderConfig, consent: Option<&Consent>) -> ConsentState {
    let Some(id) = ProviderId::parse(&normalize_provider(&cfg.provider, ""))
        .filter(|id| *id != ProviderId::Orukeet && id.supports_audio())
    else {
        return ConsentState::NotNeeded;
    };
    let host = endpoint_host(&cfg.endpoint);
    if is_local_host(&host) {
        return ConsentState::NotNeeded;
    }
    let mode = if stream::streams(cfg) { ConsentMode::Stream } else { ConsentMode::Windows };
    match consent {
        Some(consent) if consent.provider == id.as_str() && consent.host == host && consent.mode == mode => {
            ConsentState::Granted
        }
        _ => ConsentState::Required { provider: id.as_str().to_string(), label: id.label().to_string(), host, mode },
    }
}

/// Whether meeting audio may go to the diarization provider in `mode`: `stream` while the meeting
/// records, `batch` for an upload after it. Nemotron and a loopback pyannoteAI host need none.
pub fn diarization_state(cfg: &DiarizationConfig, mode: ConsentMode, consent: Option<&Consent>) -> ConsentState {
    let endpoint = match cfg.endpoint.trim() {
        "" => DEFAULT_PYANNOTE_ENDPOINT,
        endpoint => endpoint,
    };
    let host = endpoint_host(endpoint);
    if !cfg.is_cloud() || is_loopback(&host) {
        return ConsentState::NotNeeded;
    }
    let covers = |stored: ConsentMode| stored == mode || (stored == ConsentMode::Stream && mode == ConsentMode::Batch);
    match consent {
        Some(consent) if consent.provider == "pyannote" && consent.host == host && covers(consent.mode) => {
            ConsentState::Granted
        }
        _ => ConsentState::Required { provider: "pyannote".to_string(), label: PYANNOTE_LABEL.to_string(), host, mode },
    }
}
