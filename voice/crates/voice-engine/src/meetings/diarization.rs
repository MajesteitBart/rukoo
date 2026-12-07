//! Who labels speakers besides Mistral's realtime stream: Nemotron here or pyannoteAI in the cloud. pyannoteAI gets
//! audio only with the user's agreement for its host (decision 10), `stream` (covering uploads too) or `batch`,
//! checked before any audio is read and again right before audio goes out, with the Settings saved by then.

use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use voice_bridge::{split_reasons, ControlError};
use voice_core::config::{Config, ConsentMode, DiarizationConfig};
use voice_core::consent::{self, ConsentState};
use voice_core::providers::endpoint_host;
use voice_core::providers::stream::has_built_in_diarization;
use voice_core::speakers::pyannote::{
    BatchDiarizer, BatchStage, BeforeUpload, LiveCloudDiarizer, LiveCloudStream, PyannoteConfig, RawTurn,
    DEFAULT_PYANNOTE_ENDPOINT, DEFAULT_PYANNOTE_MODEL, LABEL,
};
use voice_core::speakers::{RuntimeInfo, Unavailable};
use voice_core::{ErrorKind, ProviderError};
use voice_meetings::{ConsentCheck, Labels, PostDiarizer};
use voice_protocol::StatusDiarization;

use crate::engine::lock;
use crate::services::Speech;

/// Nemotron on this computer, as Settings and the bridge name it.
pub const NEMOTRON: &str = "nemotron";
/// pyannoteAI's cloud service, as Settings and the bridge name it.
pub const PYANNOTE: &str = "pyannote";

const SETTINGS_PAGE: &str = "Settings > Meetings > Transcription";

/// The Settings saved now, or `None` once Voice quits. A meeting's stream reads it at every step.
pub type CurrentConfig = Arc<dyn Fn() -> Option<Arc<Config>> + Send + Sync>;

/// Why pyannoteAI can't be used: Settings' reason (`key`, `config` or `consent`) and a sentence; never the key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    pub reason: &'static str,
    pub message: String,
}

impl Refusal {
    fn config(message: String) -> Refusal {
        Refusal { reason: split_reasons::CONFIG, message }
    }

    /// As `speakers.split` and `speakers.diarize` answer it: `not_available` with the reason.
    pub fn control_error(&self) -> ControlError {
        ControlError::not_available(self.message.clone()).with_reason(self.reason)
    }

    /// For the meeting code: a missing key as an auth error, which stops labels with reason `key`, else config.
    fn provider_error(&self) -> ProviderError {
        let kind = if self.reason == split_reasons::KEY { ErrorKind::Auth } else { ErrorKind::Config };
        ProviderError::new(kind, self.message.clone())
    }
}

/// The host pyannoteAI's audio goes to: the saved endpoint's, or pyannoteAI's own while none is saved.
pub fn pyannote_host(cfg: &DiarizationConfig) -> String {
    match cfg.endpoint.trim() {
        "" => endpoint_host(DEFAULT_PYANNOTE_ENDPOINT),
        endpoint => endpoint_host(endpoint),
    }
}

/// How pyannoteAI would get meeting audio: a stream when live labels are on and the model doesn't label, else uploads.
pub fn live_mode(cfg: &Config) -> ConsentMode {
    if cfg.meetings_live_speakers && !has_built_in_diarization(&cfg.meeting_audio()) {
        ConsentMode::Stream
    } else {
        ConsentMode::Batch
    }
}

/// The checked pyannoteAI setup for `mode`: key, then endpoint and model, then agreement, as Settings lists reasons.
pub fn pyannote_setup(cfg: &Config, mode: ConsentMode) -> Result<PyannoteConfig, Refusal> {
    let diarization = cfg.diarization_config();
    if diarization.api_key.trim().is_empty() {
        let message = format!("Add a pyannoteAI API key in {SETTINGS_PAGE}.");
        return Err(Refusal { reason: split_reasons::KEY, message });
    }
    let setup = diarization.pyannote().map_err(|e| Refusal::config(e.message))?;
    match consent::diarization_state(&diarization, mode, cfg.meetings_diarization_consent.as_ref()) {
        ConsentState::NotNeeded | ConsentState::Granted => Ok(setup),
        ConsentState::Required { host, mode, .. } => Err(Refusal {
            reason: split_reasons::CONSENT,
            message: match mode {
                ConsentMode::Stream => {
                    format!("Allow streaming call audio to {LABEL} at {host} in {SETTINGS_PAGE} first.")
                }
                _ => {
                    format!("Allow uploading the recordings you diarize to {LABEL} at {host} in {SETTINGS_PAGE} first.")
                }
            },
        }),
    }
}

/// Whether the provider is still pyannoteAI at `host`.
fn still_pyannote(diarization: &DiarizationConfig, host: &str) -> Result<(), String> {
    if !diarization.is_cloud() {
        return Err("Speaker diarization no longer uses pyannoteAI.".into());
    }
    if pyannote_host(diarization) != host {
        return Err(format!("Speaker diarization no longer uses {LABEL} at {host}."));
    }
    Ok(())
}

/// Whether a call may still stream to pyannoteAI at `host`; a key removed meanwhile doesn't matter to a running stream.
pub fn stream_allowed(cfg: &Config, host: &str) -> Result<(), String> {
    let diarization = cfg.diarization_config();
    still_pyannote(&diarization, host)?;
    match consent::diarization_state(&diarization, ConsentMode::Stream, cfg.meetings_diarization_consent.as_ref()) {
        ConsentState::NotNeeded | ConsentState::Granted => Ok(()),
        ConsentState::Required { .. } => Err(format!(
            "Live speaker labels wait until you allow streaming call audio to {LABEL} at {host} in {SETTINGS_PAGE}."
        )),
    }
}

/// Live labels with pyannoteAI, sending only while [`stream_allowed`] says so, or `Off` with the reason.
pub fn cloud_labels(cfg: &Config, speech: &Arc<dyn Speech>, current: CurrentConfig) -> Labels {
    match pyannote_setup(cfg, ConsentMode::Stream) {
        Ok(setup) => {
            let host = pyannote_host(&cfg.diarization_config());
            let reader = Arc::clone(&current);
            let allowed: ConsentCheck = Arc::new(move || {
                let cfg = reader().ok_or_else(|| "Voice is quitting.".to_string())?;
                stream_allowed(&cfg, &host)
            });
            let first = speech.cloud_live(setup.clone());
            let built = Mutex::new((setup, first));
            Labels::Cloud { diarizer: Arc::new(CurrentLive { speech: Arc::clone(speech), current, built }), allowed }
        }
        Err(refusal) => Labels::Off { reason: refusal.reason.into() },
    }
}

/// pyannoteAI's live service for one meeting: each session takes the key and endpoint saved when it opens.
struct CurrentLive {
    speech: Arc<dyn Speech>,
    current: CurrentConfig,
    /// The setup the last session used and the service built for it.
    built: Mutex<(PyannoteConfig, Arc<dyn LiveCloudDiarizer>)>,
}

impl LiveCloudDiarizer for CurrentLive {
    fn connect(&self) -> Result<Box<dyn LiveCloudStream>, ProviderError> {
        let cfg = (self.current)().ok_or_else(|| quitting().provider_error())?;
        let setup = pyannote_setup(&cfg, ConsentMode::Stream).map_err(|refusal| refusal.provider_error())?;
        let diarizer = {
            let mut built = lock(&self.built);
            if built.0.api_key != setup.api_key || built.0.endpoint != setup.endpoint {
                let service = self.speech.cloud_live(setup.clone());
                *built = (setup, service);
            }
            Arc::clone(&built.1)
        };
        diarizer.connect()
    }
}

fn quitting() -> Refusal {
    Refusal::config("Voice is quitting.".into())
}

/// Whether a finished track may still be uploaded to pyannoteAI at `host`.
pub fn batch_allowed(cfg: &Config, host: &str) -> Result<(), Refusal> {
    still_pyannote(&cfg.diarization_config(), host).map_err(Refusal::config)?;
    pyannote_setup(cfg, ConsentMode::Batch).map(|_| ())
}

/// The check a post-meeting upload makes right before it starts: see [`batch_allowed`].
pub type BatchCheck = Arc<dyn Fn() -> Result<(), Refusal> + Send + Sync>;

/// pyannoteAI's post-meeting job, which asks [`BatchCheck`] again once the slow-to-write track WAV exists.
struct CheckedBatch {
    inner: Arc<dyn BatchDiarizer>,
    allowed: BatchCheck,
}

impl BatchDiarizer for CheckedBatch {
    fn model(&self) -> String {
        self.inner.model()
    }

    fn diarize_wav(
        &self,
        wav: &Path,
        stop: &AtomicBool,
        progress: &mut dyn FnMut(BatchStage),
    ) -> Result<Vec<RawTurn>, ProviderError> {
        (self.allowed)().map_err(|refusal| refusal.provider_error())?;
        self.inner.diarize_wav(wav, stop, progress)
    }
}

/// The diarizer "Identify speakers" would use now and why it can't run (`speakers.postMeeting*`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PostMeeting {
    /// [`NEMOTRON`] or [`PYANNOTE`].
    pub engine: &'static str,
    /// pyannoteAI's post-meeting model, such as `precision-3`; `""` for Nemotron.
    pub model: String,
    /// Nemotron's availability code, or `key`, `config` or `consent` for pyannoteAI; `None` when it can run.
    pub reason: Option<String>,
}

impl PostMeeting {
    pub fn ready(&self) -> bool {
        self.reason.is_none()
    }

    /// `status.diarization` (voice/PROTOCOL.md).
    pub fn status(&self) -> StatusDiarization {
        StatusDiarization { provider: self.engine.to_owned(), model: self.model.clone(), ready: self.ready() }
    }
}

/// [`PostMeeting`] for the saved settings and Nemotron's `availability`; the live switch plays no part.
pub fn post_meeting(cfg: &Config, availability: &Result<RuntimeInfo, Unavailable>) -> PostMeeting {
    let diarization = cfg.diarization_config();
    if diarization.is_cloud() {
        let model = match diarization.model.trim() {
            "" => DEFAULT_PYANNOTE_MODEL.to_owned(),
            model => model.to_lowercase(),
        };
        let reason = pyannote_setup(cfg, ConsentMode::Batch).err().map(|refusal| refusal.reason.to_owned());
        return PostMeeting { engine: PYANNOTE, model, reason };
    }
    PostMeeting {
        engine: NEMOTRON,
        model: String::new(),
        reason: availability.as_ref().err().map(|why| why.code().to_owned()),
    }
}

/// The post-meeting diarizer as Settings choose it now, or the refusal the bridge answers before any audio is read.
pub fn post_diarizer(cfg: &Config, speech: &dyn Speech, current: CurrentConfig) -> Result<PostDiarizer, ControlError> {
    if cfg.diarization_config().is_cloud() {
        let setup = pyannote_setup(cfg, ConsentMode::Batch).map_err(|r| r.control_error())?;
        let host = pyannote_host(&cfg.diarization_config());
        let allowed: BatchCheck = Arc::new(move || batch_allowed(&*current().ok_or_else(quitting)?, &host));
        let before_upload: BeforeUpload = {
            let allowed = Arc::clone(&allowed);
            Arc::new(move || allowed().map_err(|refusal| refusal.provider_error()))
        };
        let inner = speech.cloud_batch(setup, before_upload);
        return Ok(PostDiarizer::Cloud(Arc::new(CheckedBatch { inner, allowed })));
    }
    speech
        .diarizer()
        .map(PostDiarizer::Local)
        .map_err(|why| ControlError::not_available(why.to_string()).with_reason(unavailable_reason(&why)))
}

/// The reason Settings › Speaker labels gives for Nemotron's refusals on the bridge.
pub fn unavailable_reason(why: &Unavailable) -> &'static str {
    match why {
        Unavailable::Platform | Unavailable::Cpu { .. } => split_reasons::CPU,
        Unavailable::Runtime | Unavailable::NotPublished | Unavailable::RuntimeFailed { .. } => split_reasons::RUNTIME,
        Unavailable::Model | Unavailable::ModelDamaged { .. } => split_reasons::MODEL,
    }
}

/// `speakers.consent` and `speakers.batchConsent`: `{ state, mode, host }`, nulls when the audio stays here.
pub fn consent_view(cfg: &Config, mode: ConsentMode) -> Value {
    let diarization = cfg.diarization_config();
    match consent::diarization_state(&diarization, mode, cfg.meetings_diarization_consent.as_ref()) {
        ConsentState::NotNeeded => json!({"state": "not_needed", "mode": null, "host": null}),
        ConsentState::Granted => json!({"state": "granted", "mode": mode, "host": pyannote_host(&diarization)}),
        ConsentState::Required { host, mode, .. } => json!({"state": "required", "mode": mode, "host": host}),
    }
}
