//! Who labels speakers besides Mistral's realtime stream, as Settings > Meetings > Transcription
//! chose it: Nemotron on this computer or pyannoteAI in the cloud (voice/ui/API.md,
//! `SpeakersState`). Live labels, the post-meeting diarization Rukoo starts
//! (`speakers.split`, `speakers.diarize`), Settings and the bridge's `status.diarization` all ask
//! here, so they never disagree about whether it can run.
//!
//! pyannoteAI gets audio only with the user's agreement for its host (decision 10): a `stream`
//! agreement for the call while a meeting records, which covers uploads of finished meetings
//! too, or a `batch` agreement for those uploads alone. Each check comes before any audio is read,
//! and again right before audio goes out: before each live session, and before a finished track's
//! upload asks pyannoteAI for an address and once more when the address came back, with the
//! Settings saved by then. Each live session sends the key saved by then too.

use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{json, Value};
use voice_bridge::{split_reasons, ControlError};
use voice_core::config::{Config, ConsentMode, DiarizationConfig};
use voice_core::consent::{self, ConsentState};
use voice_core::providers::endpoint_host;
use voice_core::providers::stream::has_built_in_diarization;
use voice_core::speakers::pyannote::{
    BatchDiarizer, BatchStage, BeforeUpload, LiveCloudDiarizer, LiveCloudStream, PyannoteConfig,
    RawTurn, DEFAULT_PYANNOTE_ENDPOINT, DEFAULT_PYANNOTE_MODEL, LABEL,
};
use voice_core::speakers::{RuntimeInfo, Unavailable};
use voice_core::{ErrorKind, ProviderError};
use voice_meetings::{ConsentCheck, Labels, PostDiarizer};
use voice_protocol::StatusDiarization;

use crate::services::Speech;

/// Nemotron on this computer, as Settings and the bridge name it.
pub const NEMOTRON: &str = "nemotron";
/// pyannoteAI's cloud service, as Settings and the bridge name it.
pub const PYANNOTE: &str = "pyannote";

const SETTINGS_PAGE: &str = "Settings > Meetings > Transcription";

/// The Settings saved now, or `None` once Voice quits. A meeting's stream reads it at every step.
pub type CurrentConfig = Arc<dyn Fn() -> Option<Arc<Config>> + Send + Sync>;

/// Why pyannoteAI can't be used with the saved settings: Settings' reason, `key`, `config` or
/// `consent`, and an English sentence for logs and Error details. It never holds the key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    pub reason: &'static str,
    pub message: String,
}

impl Refusal {
    /// The refusal as `speakers.split` and `speakers.diarize` answer it: `not_available` with
    /// the reason.
    pub fn control_error(&self) -> ControlError {
        ControlError::not_available(self.message.clone()).with_reason(self.reason)
    }

    /// The refusal as a provider error, for the meeting code: a missing key as an auth error,
    /// which stops labels with reason `key`, and the rest as config errors.
    fn provider_error(&self) -> ProviderError {
        let kind = if self.reason == split_reasons::KEY {
            ErrorKind::Auth
        } else {
            ErrorKind::Config
        };
        ProviderError::new(kind, self.message.clone())
    }
}

fn quitting() -> Refusal {
    Refusal {
        reason: split_reasons::CONFIG,
        message: "Voice is quitting.".into(),
    }
}

/// The host pyannoteAI's audio goes to: the saved endpoint's, or pyannoteAI's own while none is
/// saved. The agreement names the same host.
pub fn pyannote_host(cfg: &DiarizationConfig) -> String {
    match cfg.endpoint.trim() {
        "" => endpoint_host(DEFAULT_PYANNOTE_ENDPOINT),
        endpoint => endpoint_host(endpoint),
    }
}

/// How pyannoteAI would get meeting audio as Settings stand: a stream while meetings record when
/// live labels are on and the meeting model doesn't label speakers itself, else uploads of the
/// finished meetings the user diarizes.
pub fn live_mode(cfg: &Config) -> ConsentMode {
    if cfg.meetings_live_speakers && !has_built_in_diarization(&cfg.meeting_audio()) {
        ConsentMode::Stream
    } else {
        ConsentMode::Batch
    }
}

/// The checked pyannoteAI setup when the saved settings let audio go there in `mode`. The key
/// comes first, then an endpoint and model that check, then the user's agreement for that host
/// and mode, in the order Settings lists the reasons. A stream agreement covers uploads too.
pub fn pyannote_setup(cfg: &Config, mode: ConsentMode) -> Result<PyannoteConfig, Refusal> {
    let diarization = cfg.diarization_config();
    if diarization.api_key.trim().is_empty() {
        return Err(Refusal {
            reason: split_reasons::KEY,
            message: format!("Add a pyannoteAI API key in {SETTINGS_PAGE}."),
        });
    }
    let setup = diarization.pyannote().map_err(|e| Refusal {
        reason: split_reasons::CONFIG,
        message: e.message,
    })?;
    match consent::diarization_state(
        &diarization,
        mode,
        cfg.meetings_diarization_consent.as_ref(),
    ) {
        ConsentState::NotNeeded | ConsentState::Granted => Ok(setup),
        ConsentState::Required { host, mode, .. } => Err(Refusal {
            reason: split_reasons::CONSENT,
            message: match mode {
                ConsentMode::Stream => format!(
                    "Allow streaming call audio to {LABEL} at {host} in {SETTINGS_PAGE} first."
                ),
                _ => format!(
                    "Allow uploading the recordings you diarize to {LABEL} at {host} in {SETTINGS_PAGE} first."
                ),
            },
        }),
    }
}

/// Whether a meeting's call may still stream to pyannoteAI at `host`, read from `cfg`: the
/// provider is still pyannoteAI at that host and the agreement to stream holds. Taking the
/// agreement back, or choosing another provider or host, stops the stream at its next step. A
/// key removed meanwhile doesn't: the stream that runs needs none.
pub fn stream_allowed(cfg: &Config, host: &str) -> Result<(), String> {
    let diarization = cfg.diarization_config();
    if !diarization.is_cloud() {
        return Err("Speaker diarization no longer uses pyannoteAI.".into());
    }
    if pyannote_host(&diarization) != host {
        return Err(format!(
            "Speaker diarization no longer uses {LABEL} at {host}."
        ));
    }
    match consent::diarization_state(
        &diarization,
        ConsentMode::Stream,
        cfg.meetings_diarization_consent.as_ref(),
    ) {
        ConsentState::NotNeeded | ConsentState::Granted => Ok(()),
        ConsentState::Required { .. } => Err(format!(
            "Live speaker labels wait until you allow streaming call audio to {LABEL} at {host} in {SETTINGS_PAGE}."
        )),
    }
}

/// Live labels with pyannoteAI for a meeting started now: its stream, which may send audio only
/// while [`stream_allowed`] says so with the Settings `current` reads, or `Off` with the reason
/// it can't start (`key`, `config` or `consent`). Each session it opens sets pyannoteAI up again
/// from `current` ([`CurrentLive`]).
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
            Labels::Cloud {
                diarizer: Arc::new(CurrentLive {
                    speech: Arc::clone(speech),
                    current,
                    built: Mutex::new((setup, first)),
                }),
                allowed,
            }
        }
        Err(refusal) => Labels::Off {
            reason: refusal.reason.into(),
        },
    }
}

/// pyannoteAI's live service for one meeting. A meeting can record for hours and opens a session
/// after every pause, so each session takes the key and endpoint saved when it opens: a key
/// replaced during the meeting is the one the next session sends, and a removed key stops labels
/// for the meeting with reason `key` instead of going out once more.
struct CurrentLive {
    speech: Arc<dyn Speech>,
    current: CurrentConfig,
    /// The setup the last session used and the service built for it.
    built: Mutex<(PyannoteConfig, Arc<dyn LiveCloudDiarizer>)>,
}

impl LiveCloudDiarizer for CurrentLive {
    fn connect(&self) -> Result<Box<dyn LiveCloudStream>, ProviderError> {
        let cfg = (self.current)().ok_or_else(|| quitting().provider_error())?;
        let setup = pyannote_setup(&cfg, ConsentMode::Stream)
            .map_err(|refusal| refusal.provider_error())?;
        let diarizer = {
            let mut built = self.built.lock().unwrap_or_else(PoisonError::into_inner);
            if built.0.api_key != setup.api_key || built.0.endpoint != setup.endpoint {
                let service = self.speech.cloud_live(setup.clone());
                *built = (setup, service);
            }
            Arc::clone(&built.1)
        };
        diarizer.connect()
    }
}

/// Whether a finished track may still be uploaded to pyannoteAI at `host`, read from `cfg`: the
/// provider is still pyannoteAI at that host, with a key, settings Voice can use and an
/// agreement that covers uploads.
pub fn batch_allowed(cfg: &Config, host: &str) -> Result<(), Refusal> {
    let diarization = cfg.diarization_config();
    if !diarization.is_cloud() {
        return Err(Refusal {
            reason: split_reasons::CONFIG,
            message: "Speaker diarization no longer uses pyannoteAI.".into(),
        });
    }
    if pyannote_host(&diarization) != host {
        return Err(Refusal {
            reason: split_reasons::CONFIG,
            message: format!("Speaker diarization no longer uses {LABEL} at {host}."),
        });
    }
    pyannote_setup(cfg, ConsentMode::Batch).map(|_| ())
}

/// The check a post-meeting upload makes right before it starts: see [`batch_allowed`].
pub type BatchCheck = Arc<dyn Fn() -> Result<(), Refusal> + Send + Sync>;

/// pyannoteAI's post-meeting job, which asks [`BatchCheck`] once more when the track's WAV file
/// is written and before anything is uploaded. Writing a long meeting's track takes a while, and
/// an agreement taken back meanwhile, or another provider chosen, keeps the audio here. The job
/// itself asks the same check before it asks for an upload address and again right before the
/// audio goes out ([`BeforeUpload`]), since asking for the address takes a while too.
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

/// The diarizer Rukoo's "Identify speakers" and "Diarize again" would use now, and why it can't
/// run: `speakers.postMeeting*` in Settings and `status.diarization` on the bridge.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PostMeeting {
    /// [`NEMOTRON`] or [`PYANNOTE`].
    pub engine: &'static str,
    /// pyannoteAI's post-meeting model, such as `precision-3`; `""` for Nemotron.
    pub model: String,
    /// Nemotron's availability code, or `key`, `config` or `consent` for pyannoteAI; `None` when
    /// it can run.
    pub reason: Option<String>,
}

impl PostMeeting {
    pub fn ready(&self) -> bool {
        self.reason.is_none()
    }

    /// `status.diarization` (voice/PROTOCOL.md).
    pub fn status(&self) -> StatusDiarization {
        StatusDiarization {
            provider: self.engine.to_owned(),
            model: self.model.clone(),
            ready: self.ready(),
        }
    }
}

/// [`PostMeeting`] for the saved settings, with Nemotron's `availability` as the speech services
/// report it. The live switch plays no part: the user starts this diarization.
pub fn post_meeting(cfg: &Config, availability: &Result<RuntimeInfo, Unavailable>) -> PostMeeting {
    let diarization = cfg.diarization_config();
    if diarization.is_cloud() {
        let model = match diarization.model.trim() {
            "" => DEFAULT_PYANNOTE_MODEL.to_owned(),
            model => model.to_lowercase(),
        };
        return PostMeeting {
            engine: PYANNOTE,
            model,
            reason: pyannote_setup(cfg, ConsentMode::Batch)
                .err()
                .map(|refusal| refusal.reason.to_owned()),
        };
    }
    PostMeeting {
        engine: NEMOTRON,
        model: String::new(),
        reason: availability.as_ref().err().map(|why| why.code().to_owned()),
    }
}

/// The post-meeting diarizer as Settings choose it now, or the refusal the bridge answers before
/// any audio is read: `key`, `config` or `consent` for pyannoteAI, `cpu`, `runtime` or `model`
/// for Nemotron. pyannoteAI's job checks the Settings `current` reads once more right before the
/// upload ([`batch_allowed`]).
pub fn post_diarizer(
    cfg: &Config,
    speech: &dyn Speech,
    current: CurrentConfig,
) -> Result<PostDiarizer, ControlError> {
    if cfg.diarization_config().is_cloud() {
        let setup = pyannote_setup(cfg, ConsentMode::Batch).map_err(|r| r.control_error())?;
        let host = pyannote_host(&cfg.diarization_config());
        let allowed: BatchCheck = Arc::new(move || {
            let cfg = current().ok_or_else(quitting)?;
            batch_allowed(&cfg, &host)
        });
        let before_upload: BeforeUpload = {
            let allowed = Arc::clone(&allowed);
            Arc::new(move || allowed().map_err(|refusal| refusal.provider_error()))
        };
        return Ok(PostDiarizer::Cloud(Arc::new(CheckedBatch {
            inner: speech.cloud_batch(setup, before_upload),
            allowed,
        })));
    }
    speech.diarizer().map(PostDiarizer::Local).map_err(|why| {
        ControlError::not_available(why.to_string()).with_reason(unavailable_reason(&why))
    })
}

/// The reason Settings › Speaker labels gives, in the three Nemotron's refusals use on the
/// bridge: what the processor or the platform can't run, a runtime that is missing or failed to
/// load, and a model that is missing or damaged.
pub fn unavailable_reason(why: &Unavailable) -> &'static str {
    match why {
        Unavailable::Platform | Unavailable::Cpu { .. } => split_reasons::CPU,
        Unavailable::Runtime | Unavailable::NotPublished | Unavailable::RuntimeFailed { .. } => {
            split_reasons::RUNTIME
        }
        Unavailable::Model | Unavailable::ModelDamaged { .. } => split_reasons::MODEL,
    }
}

/// `speakers.consent` (live-aware, `mode` from [`live_mode`]) and `speakers.batchConsent`
/// (`mode` batch): `{ state, mode, host }`, with `mode` and `host` null when the audio stays on
/// this computer.
pub fn consent_view(cfg: &Config, mode: ConsentMode) -> Value {
    let diarization = cfg.diarization_config();
    match consent::diarization_state(
        &diarization,
        mode,
        cfg.meetings_diarization_consent.as_ref(),
    ) {
        ConsentState::NotNeeded => json!({"state": "not_needed", "mode": null, "host": null}),
        ConsentState::Granted => {
            json!({"state": "granted", "mode": mode, "host": pyannote_host(&diarization)})
        }
        ConsentState::Required { host, mode, .. } => {
            json!({"state": "required", "mode": mode, "host": host})
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use voice_core::config::Consent;
    use voice_core::speakers::RuntimeLocation;

    use super::*;

    const KEY: &str = "pk-test-0123456789";

    fn runtime() -> Result<RuntimeInfo, Unavailable> {
        Ok(RuntimeInfo {
            gpu_dir: None,
            dir: PathBuf::from("nemo_speech"),
            location: RuntimeLocation::Voice,
            commit: "97a15af".into(),
        })
    }

    fn pyannote(consent: Option<ConsentMode>) -> Config {
        let mut cfg = Config::defaults(true);
        cfg.switch_diarization_provider("pyannote");
        cfg.meetings_diarization_api_key = KEY.into();
        cfg.meetings_diarization_consent = consent.map(|mode| Consent {
            provider: "pyannote".into(),
            host: "api.pyannote.ai".into(),
            mode,
        });
        cfg
    }

    fn reason(result: Result<PyannoteConfig, Refusal>) -> Option<&'static str> {
        result.err().map(|r| r.reason)
    }

    #[test]
    fn every_nemotron_refusal_is_one_of_the_bridge_s() {
        let all = [
            Unavailable::Platform,
            Unavailable::Cpu {
                missing: vec!["bmi2".into()],
            },
            Unavailable::Runtime,
            Unavailable::NotPublished,
            Unavailable::RuntimeFailed {
                detail: "no".into(),
            },
            Unavailable::Model,
            Unavailable::ModelDamaged {
                detail: "no".into(),
            },
        ];
        let reasons: Vec<&str> = all.iter().map(unavailable_reason).collect();
        assert_eq!(
            reasons,
            ["cpu", "cpu", "runtime", "runtime", "runtime", "model", "model"]
        );
    }

    #[test]
    fn pyannote_needs_a_key_then_valid_settings_then_an_agreement() {
        let mut cfg = pyannote(None);
        cfg.meetings_diarization_api_key.clear();
        // Without a key the endpoint isn't even looked at.
        cfg.meetings_diarization_endpoint = "http://api.pyannote.ai/v1".into();
        assert_eq!(
            reason(pyannote_setup(&cfg, ConsentMode::Batch)),
            Some("key")
        );
        cfg.meetings_diarization_api_key = KEY.into();
        let refused = pyannote_setup(&cfg, ConsentMode::Batch).unwrap_err();
        assert_eq!(refused.reason, "config");
        assert!(!refused.message.contains(KEY), "{refused:?}");
        cfg.meetings_diarization_endpoint = "https://api.pyannote.ai/v1".into();
        cfg.meetings_diarization_model = "precision-9".into();
        assert_eq!(
            reason(pyannote_setup(&cfg, ConsentMode::Batch)),
            Some("config")
        );
        cfg.meetings_diarization_model = "precision-2".into();
        let refused = pyannote_setup(&cfg, ConsentMode::Batch).unwrap_err();
        assert_eq!(refused.reason, "consent");
        assert!(refused.message.contains("api.pyannote.ai"), "{refused:?}");
        assert_eq!(refused.control_error().reason.as_deref(), Some("consent"));
        assert_eq!(
            refused.control_error().code,
            voice_protocol::ErrorCode::NotAvailable
        );

        // A batch agreement covers uploads, never the stream; a stream agreement covers both.
        let batch = pyannote(Some(ConsentMode::Batch));
        let setup = pyannote_setup(&batch, ConsentMode::Batch).unwrap();
        assert_eq!(setup.model, "precision-3");
        assert_eq!(
            reason(pyannote_setup(&batch, ConsentMode::Stream)),
            Some("consent")
        );
        let stream = pyannote(Some(ConsentMode::Stream));
        assert!(pyannote_setup(&stream, ConsentMode::Batch).is_ok());
        assert!(pyannote_setup(&stream, ConsentMode::Stream).is_ok());

        // A server on this computer needs no agreement.
        let mut local = pyannote(None);
        local.meetings_diarization_endpoint = "http://127.0.0.1:8080/v1".into();
        assert!(pyannote_setup(&local, ConsentMode::Stream).is_ok());
    }

    #[test]
    fn the_live_mode_follows_the_switch_and_the_meeting_model() {
        let mut cfg = pyannote(None);
        assert_eq!(live_mode(&cfg), ConsentMode::Stream);
        cfg.meetings_live_speakers = false;
        assert_eq!(live_mode(&cfg), ConsentMode::Batch);
        cfg.meetings_live_speakers = true;
        cfg.switch_meeting_provider("mistral");
        cfg.meetings_audio_model = "voxtral-mini-transcribe-realtime-3".into();
        assert_eq!(live_mode(&cfg), ConsentMode::Batch, "Mistral labels these");
        assert_eq!(
            consent_view(&cfg, live_mode(&cfg)),
            json!({"state": "required", "mode": "batch", "host": "api.pyannote.ai"})
        );
    }

    #[test]
    fn a_stream_stops_when_its_agreement_provider_or_host_goes() {
        let cfg = pyannote(Some(ConsentMode::Stream));
        assert_eq!(stream_allowed(&cfg, "api.pyannote.ai"), Ok(()));
        // The key isn't needed by a stream that runs.
        let mut keyless = cfg.clone();
        keyless.meetings_diarization_api_key.clear();
        assert_eq!(stream_allowed(&keyless, "api.pyannote.ai"), Ok(()));
        // Live labels switched off don't stop it either: the stream agreement still holds.
        let mut off = cfg.clone();
        off.meetings_live_speakers = false;
        assert_eq!(stream_allowed(&off, "api.pyannote.ai"), Ok(()));
        // An agreement for uploads only doesn't cover streaming.
        let batch = pyannote(Some(ConsentMode::Batch));
        assert!(stream_allowed(&batch, "api.pyannote.ai").is_err());
        let mut revoked = cfg.clone();
        revoked.meetings_diarization_consent = None;
        assert!(stream_allowed(&revoked, "api.pyannote.ai").is_err());
        let mut moved = cfg.clone();
        moved.meetings_diarization_endpoint = "https://eu.pyannote.example/v1".into();
        assert!(stream_allowed(&moved, "api.pyannote.ai").is_err());
        let mut nemotron = cfg;
        nemotron.switch_diarization_provider("nemotron");
        assert!(stream_allowed(&nemotron, "api.pyannote.ai").is_err());
    }

    #[test]
    fn post_meeting_names_the_provider_its_model_and_why_it_can_t_run() {
        let cfg = Config::defaults(true);
        let nemotron = post_meeting(&cfg, &runtime());
        assert_eq!(
            nemotron.status(),
            StatusDiarization {
                provider: "nemotron".into(),
                model: String::new(),
                ready: true,
            }
        );
        let missing = post_meeting(&cfg, &Err(Unavailable::Model));
        assert_eq!(missing.reason.as_deref(), Some("model"));
        assert!(!missing.status().ready);
        // The live switch doesn't matter for diarization the user starts.
        let mut off = cfg.clone();
        off.meetings_live_speakers = false;
        assert!(post_meeting(&off, &runtime()).ready());

        let pyannote_cfg = pyannote(Some(ConsentMode::Batch));
        let cloud = post_meeting(&pyannote_cfg, &Err(Unavailable::Platform));
        assert_eq!(
            cloud.status(),
            StatusDiarization {
                provider: "pyannote".into(),
                model: "precision-3".into(),
                ready: true,
            }
        );
        let unagreed = post_meeting(&pyannote(None), &runtime());
        assert_eq!(unagreed.reason.as_deref(), Some("consent"));
        let mut keyless = pyannote(Some(ConsentMode::Stream));
        keyless.meetings_diarization_api_key.clear();
        assert_eq!(
            post_meeting(&keyless, &runtime()).reason.as_deref(),
            Some("key")
        );
    }

    #[test]
    fn an_upload_stops_when_its_agreement_provider_host_or_key_goes() {
        let cfg = pyannote(Some(ConsentMode::Batch));
        assert_eq!(batch_allowed(&cfg, "api.pyannote.ai"), Ok(()));
        // A stream agreement covers uploads too.
        assert_eq!(
            batch_allowed(&pyannote(Some(ConsentMode::Stream)), "api.pyannote.ai"),
            Ok(())
        );
        let refusal = |cfg: &Config| batch_allowed(cfg, "api.pyannote.ai").unwrap_err();
        let mut revoked = cfg.clone();
        revoked.meetings_diarization_consent = None;
        assert_eq!(refusal(&revoked).reason, "consent");
        let mut keyless = cfg.clone();
        keyless.meetings_diarization_api_key.clear();
        assert_eq!(refusal(&keyless).reason, "key");
        let mut moved = cfg.clone();
        moved.meetings_diarization_endpoint = "https://eu.pyannote.example/v1".into();
        assert_eq!(refusal(&moved).reason, "config");
        let mut nemotron = cfg;
        nemotron.switch_diarization_provider("nemotron");
        assert_eq!(refusal(&nemotron).reason, "config");
        // The meeting code reads a missing key as an auth error, the others as config errors.
        assert_eq!(refusal(&keyless).provider_error().kind, ErrorKind::Auth);
        assert_eq!(refusal(&revoked).provider_error().kind, ErrorKind::Config);
        assert!(!refusal(&revoked).provider_error().message.contains(KEY));
    }

    #[test]
    fn the_consent_views_say_what_each_way_of_sending_needs() {
        let nemotron = Config::defaults(true);
        let none = json!({"state": "not_needed", "mode": null, "host": null});
        assert_eq!(consent_view(&nemotron, live_mode(&nemotron)), none);
        assert_eq!(consent_view(&nemotron, ConsentMode::Batch), none);
        let batch = pyannote(Some(ConsentMode::Batch));
        assert_eq!(
            consent_view(&batch, live_mode(&batch)),
            json!({"state": "required", "mode": "stream", "host": "api.pyannote.ai"})
        );
        assert_eq!(
            consent_view(&batch, ConsentMode::Batch),
            json!({"state": "granted", "mode": "batch", "host": "api.pyannote.ai"})
        );
        let stream = pyannote(Some(ConsentMode::Stream));
        assert_eq!(
            consent_view(&stream, live_mode(&stream))["state"],
            "granted"
        );
        assert_eq!(
            consent_view(&stream, ConsentMode::Batch)["state"],
            "granted"
        );
    }
}
