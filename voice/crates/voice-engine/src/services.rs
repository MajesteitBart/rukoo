//! What the engine needs from the computer, behind traits so tests never touch the real devices,
//! registry or network: [`Services::system`] wires the real ones, tests pass fakes to [`crate::start_with`].

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use voice_core::local::{
    LocalEngine, LocalOptions, LocalStatus, Located, ModelError, ModelRegistry, ModelSpec, Progress,
};
use voice_core::providers::stream::{self, StreamingSpeech};
use voice_core::providers::{Activity, ProviderConfig};
use voice_core::speakers::pyannote::{
    BatchDiarizer, BeforeUpload, LiveCloudDiarizer, PyannoteBatch, PyannoteConfig, PyannoteLive,
};
use voice_core::speakers::{Diarizer, RuntimeInfo, SpeakerLabels, SpeakerOptions, Unavailable};
use voice_core::{ProviderError, Rewriter, SpeechToText};
use voice_input::{BeforeKeys, InputError, InsertMode, Key, TextTarget};
use voice_meetings::PipelineOptions;
use voice_sync::protect::Protector;
use voice_sync::{ScreenFiles, SyncTiming};

use crate::api::{EngineOptions, Locale, Theme};
use crate::media::{RecordedScreen, ScreenMedia};
use crate::meetings::controller::ControllerTiming;
use crate::meetings::screen::{ScreenTiming, SCREEN_EXE};
use crate::permissions::Permissions;

/// Whether a key is physically down.
pub type KeyState = Arc<dyn Fn(Key) -> bool + Send + Sync>;

/// How long ago a non-modifier key went down anywhere, `None` where unknown (voice-input's `since_key_down`).
pub type KeyActivity = Arc<dyn Fn() -> Option<Duration> + Send + Sync>;

/// Whether someone is at the console (a Mac's unlocked console session); hotkeys are ignored otherwise.
pub type AtConsole = Arc<dyn Fn() -> bool + Send + Sync>;

/// Text into the focused app and the selection out; `before_keys` runs right before each batch of keys.
pub trait TextInput: Send + Sync {
    fn insert(&self, text: &str, mode: InsertMode, before_keys: BeforeKeys) -> Result<(), InputError>;
    fn capture_selection(&self, timeout: Duration, before_keys: BeforeKeys) -> Result<Option<String>, InputError>;
    fn text_target(&self) -> TextTarget;
    /// Before quitting, so the user's clipboard comes back.
    fn wait_for_clipboard_restore(&self) {}
    /// The recovery code onto the clipboard, hidden from its history (voice-input's `copy_hidden`).
    fn copy_hidden(&self, _text: &str) -> Result<(), InputError> {
        Err(InputError::Unsupported)
    }
    /// Empties the clipboard while it still holds `text` (voice-input's `clear_if`).
    fn clear_if(&self, _text: &str) -> Result<bool, InputError> {
        Err(InputError::Unsupported)
    }
}

/// Blocks of 16 kHz mono samples, as they are captured.
pub type AudioSink = Box<dyn FnMut(&[i16]) + Send>;

/// An open microphone. Dropping it stops the capture.
pub trait MicStream: Send {}

/// Runs once, on a thread of its own, when an open microphone stops for good.
pub type MicLost = Box<dyn FnOnce() + Send>;

/// Which dictation opens the microphone, for its capture's log line; `reopen` is 0 for the first open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MicOpen {
    pub dictation: u64,
    pub reopen: u32,
}

impl MicOpen {
    pub fn first(dictation: u64) -> MicOpen {
        MicOpen { dictation, reopen: 0 }
    }
    pub fn reopen(dictation: u64, reopen: u32) -> MicOpen {
        MicOpen { dictation, reopen }
    }
}

pub trait Microphone: Send + Sync {
    /// Opens the default microphone, blocking until it is open; the error is an English sentence.
    fn open(&self, on_audio: AudioSink) -> Result<Box<dyn MicStream>, String>;
    /// [`Microphone::open`], calling `on_lost` when the device goes away or changes, logged under `about`.
    fn open_watched(
        &self,
        on_audio: AudioSink,
        on_lost: MicLost,
        about: MicOpen,
    ) -> Result<Box<dyn MicStream>, String> {
        let _ = (on_lost, about);
        self.open(on_audio)
    }
}

/// Speech and rewrite providers, and the local model.
pub trait Speech: Send + Sync {
    fn recognizer(&self, cfg: &ProviderConfig) -> Result<Arc<dyn SpeechToText>, ProviderError>;
    /// How a meeting with this provider is transcribed; a streaming one uses [`Speech::streaming`].
    fn meeting_recognizer(&self, cfg: &ProviderConfig) -> Result<PipelineOptions, ProviderError> {
        self.recognizer(cfg).map(PipelineOptions::new)
    }
    fn rewriter(&self, cfg: &ProviderConfig) -> Result<Arc<dyn Rewriter>, ProviderError>;
    fn list_models(&self, activity: Activity, cfg: &ProviderConfig) -> Result<Vec<String>, ProviderError>;
    /// Starts loading Orukeet in the background, at a press.
    fn local_preload(&self);
    fn local_status(&self) -> LocalStatus;
    /// Switches Orukeet to `registry` and loads it now. On failure the old location stays.
    fn local_load(&self, registry: ModelRegistry) -> Result<(), ProviderError>;
    /// Where Orukeet is looked for and how long it stays loaded, after a Settings change.
    fn local_configure(&self, registry: ModelRegistry, idle: Duration);
    fn local_unload(&self);
    fn download(
        &self,
        registry: &ModelRegistry,
        spec: &ModelSpec,
        progress: &mut dyn FnMut(Progress),
        cancel: &AtomicBool,
    ) -> Result<Located, ModelError>;
    fn shutdown(&self);
    fn set_speaker_gpu(&self, _enabled: bool) {}
    /// Nemotron on this computer, for one meeting. Never a cloud provider.
    fn diarizer(&self) -> Result<Arc<dyn Diarizer>, Unavailable> {
        Err(Unavailable::Platform)
    }
    /// Whether Nemotron can run now, for Settings. Starts no process.
    fn speaker_availability(&self) -> Result<RuntimeInfo, Unavailable> {
        Err(Unavailable::Platform)
    }
    /// pyannoteAI's post-meeting jobs; each asks `before_upload` again right before audio goes out.
    fn cloud_batch(&self, cfg: PyannoteConfig, before_upload: BeforeUpload) -> Arc<dyn BatchDiarizer> {
        Arc::new(PyannoteBatch::new(cfg).with_before_upload(before_upload))
    }
    /// pyannoteAI's live stream for one meeting's call; it connects only while consent holds.
    fn cloud_live(&self, cfg: PyannoteConfig) -> Arc<dyn LiveCloudDiarizer> {
        Arc::new(PyannoteLive::new(cfg))
    }
    /// The realtime stream for a provider that streams.
    fn streaming(&self, _cfg: &ProviderConfig) -> Result<Arc<dyn StreamingSpeech>, ProviderError> {
        Err(ProviderError::provider("Streaming transcription isn't available."))
    }
}

pub trait Chime: Send + Sync {
    /// The ready chime: Windows' "Asterisk" sound, or macOS' alert sound, asynchronous.
    fn play(&self);
}

/// The HKCU Run value, or the macOS login item.
pub trait Autostart: Send + Sync {
    fn is_on(&self) -> bool;
    fn set(&self, on: bool) -> Result<(), String>;
}

pub trait Updates: Send + Sync {
    /// The newer Voice version on GitHub, `None` when this one is the newest.
    fn check(&self, current: &str) -> Result<Option<String>, String>;
}

/// What the engine reads from the system: the theme, the language, Ownkey's process, disk space.
pub trait System: Send + Sync {
    fn theme(&self) -> Theme;
    fn locale(&self) -> Locale;
    fn ownkey_running(&self) -> bool;
    fn free_bytes(&self, path: &Path) -> Option<u64>;
}

/// The safety limits on a held dictation.
#[derive(Clone, Copy, Debug)]
pub struct DictationTiming {
    /// How often the watchdog reads a recording's key; two reads in a row that find it up stop it.
    pub watchdog: Duration,
    /// The longest a recording runs before it stops as if the key came up.
    pub longest: Duration,
}

impl Default for DictationTiming {
    fn default() -> DictationTiming {
        // 10 minutes: 19 MB of 16 kHz WAV, under the 25 MB a cloud provider such as OpenAI takes.
        DictationTiming { watchdog: Duration::from_secs(1), longest: Duration::from_secs(10 * 60) }
    }
}

/// Everything [`crate::start_with`] runs on.
pub struct Services {
    /// `None` reads the real keyboard through voice-input's poller; tests inject the key state.
    pub key_state: Option<KeyState>,
    pub hotkey_interval: Duration,
    pub dictation_timing: DictationTiming,
    /// The Mac's session state from the app; Windows has no such check, so always at the console.
    pub at_console: AtConsole,
    pub key_activity: KeyActivity,
    pub input: Arc<dyn TextInput>,
    pub microphone: Arc<dyn Microphone>,
    pub speech: Arc<dyn Speech>,
    pub chime: Arc<dyn Chime>,
    pub autostart: Arc<dyn Autostart>,
    pub updates: Arc<dyn Updates>,
    pub system: Arc<dyn System>,
    /// The macOS privacy permissions Settings shows; none on Windows and Linux.
    pub permissions: Arc<dyn Permissions>,
    /// Ownkey's settings, read only by the import.
    pub ownkey_config: Option<PathBuf>,
    /// Ownkey's model folder, read only.
    pub ownkey_models: Option<PathBuf>,
    pub recorder_exe: PathBuf,
    /// `rukoo-voice-screen`. A path that doesn't exist means this Voice records no screen.
    pub screen_exe: PathBuf,
    /// `None`: PROTOCOL.md's path for this data folder (`RUKOO_VOICE_BRIDGE` still wins).
    pub discovery_path: Option<PathBuf>,
    pub controller: ControllerTiming,
    pub screen_timing: ScreenTiming,
    /// What the screen recording left in a meeting folder, for bucket sync.
    pub screen_files: Arc<dyn ScreenFiles>,
    /// The same, for media links: frames and video clips.
    pub screen_media: Arc<dyn ScreenMedia>,
    /// Keeps the bucket secret and encryption key to this user: DPAPI, or the macOS login keychain.
    pub protector: Arc<dyn Protector>,
    /// Bucket sync's clocks and sizes; tests shorten them.
    pub sync_timing: SyncTiming,
}

impl Services {
    /// The real computer.
    pub fn system(options: &EngineOptions) -> Services {
        let ownkey_models = voice_core::paths::ownkey_models();
        let registry = ModelRegistry::new(&options.data_dir).with_ownkey_models(ownkey_models.clone());
        let mut local = LocalOptions::new(registry.clone());
        let worker = options.exe_dir.join(voice_core::paths::LOCAL_EXE_NAME);
        if worker.is_file() {
            local.worker_exe = Some(worker);
        }
        // voice-core finds the speaker worker next to the app, and its runtime in `nemo_speech\`.
        let mut speakers = SpeakerOptions::new(&options.exe_dir, registry);
        speakers.dev_mode = options.dev_mode;
        let screen = Arc::new(RecordedScreen::default());
        Services {
            key_state: None,
            hotkey_interval: voice_input::POLL_INTERVAL,
            dictation_timing: DictationTiming::default(),
            at_console: Arc::new(|| true),
            key_activity: Arc::new(voice_input::since_key_down),
            input: Arc::new(SystemInput),
            microphone: Arc::new(crate::dictation::capture::DefaultMicrophone),
            speech: Arc::new(SystemSpeech { local: LocalEngine::new(local), speakers: SpeakerLabels::new(speakers) }),
            chime: Arc::new(crate::platform::SystemChime),
            autostart: crate::autostart::system(),
            updates: Arc::new(GitHubUpdates),
            system: Arc::new(crate::platform::SystemInfo),
            permissions: Arc::new(crate::permissions::SystemPermissions),
            ownkey_config: voice_core::paths::ownkey_config(),
            ownkey_models,
            recorder_exe: options.exe_dir.join(RECORDER_EXE),
            screen_exe: options.exe_dir.join(SCREEN_EXE),
            discovery_path: None,
            controller: ControllerTiming::default(),
            screen_timing: ScreenTiming::default(),
            // The screen folder for both, sharing one frame index cache.
            screen_files: Arc::clone(&screen) as Arc<dyn ScreenFiles>,
            screen_media: screen,
            protector: voice_sync::protect::system(&options.data_dir),
            sync_timing: SyncTiming::default(),
        }
    }
}

pub const RECORDER_EXE: &str = if cfg!(windows) { "rukoo-voice-recorder.exe" } else { "rukoo-voice-recorder" };

struct SystemInput;

impl TextInput for SystemInput {
    fn insert(&self, text: &str, mode: InsertMode, before_keys: BeforeKeys) -> Result<(), InputError> {
        voice_input::insert_text_with(text, mode, before_keys)
    }
    fn capture_selection(&self, timeout: Duration, before_keys: BeforeKeys) -> Result<Option<String>, InputError> {
        voice_input::capture_selection_with(timeout, before_keys)
    }
    fn text_target(&self) -> TextTarget {
        voice_input::text_target()
    }
    fn wait_for_clipboard_restore(&self) {
        voice_input::wait_for_clipboard_restore();
    }
    fn copy_hidden(&self, text: &str) -> Result<(), InputError> {
        voice_input::copy_hidden(text)
    }
    fn clear_if(&self, text: &str) -> Result<bool, InputError> {
        voice_input::clear_if(text)
    }
}

struct SystemSpeech {
    local: LocalEngine,
    /// Nemotron on this computer: whether it can run, and a diarizer per meeting.
    speakers: SpeakerLabels,
}

impl Speech for SystemSpeech {
    fn recognizer(&self, cfg: &ProviderConfig) -> Result<Arc<dyn SpeechToText>, ProviderError> {
        voice_core::speech_to_text(cfg, &self.local).map(Arc::from)
    }

    fn meeting_recognizer(&self, cfg: &ProviderConfig) -> Result<PipelineOptions, ProviderError> {
        if stream::streams(cfg) {
            // A realtime model has no endpoint for recorded windows: a meeting that started with
            // another provider asks only after Settings switched to a realtime model mid-meeting.
            return Err(ProviderError::config(
                "A realtime model only transcribes meetings that start with it. Choose the meeting provider this meeting started with to transcribe the rest of it.",
            ));
        }
        if cfg.provider == "orukeet" {
            // The same worker as dictation: one model in memory, one request at a time.
            return Ok(PipelineOptions::local(self.local.clone()));
        }
        self.recognizer(cfg).map(PipelineOptions::new)
    }

    fn local_load(&self, registry: ModelRegistry) -> Result<(), ProviderError> {
        let before = self.local.registry();
        self.local.set_registry(registry);
        let result = self.local.load();
        if result.is_err() {
            self.local.set_registry(before);
        }
        result
    }

    fn local_configure(&self, registry: ModelRegistry, idle: Duration) {
        // Nemotron is looked for in the same places as Orukeet.
        self.speakers.set_registry(registry.clone());
        self.local.set_registry(registry);
        self.local.set_idle_timeout(idle);
    }

    fn download(
        &self,
        registry: &ModelRegistry,
        spec: &ModelSpec,
        progress: &mut dyn FnMut(Progress),
        cancel: &AtomicBool,
    ) -> Result<Located, ModelError> {
        registry.download(spec, progress, cancel)
    }

    fn rewriter(&self, cfg: &ProviderConfig) -> Result<Arc<dyn Rewriter>, ProviderError> {
        voice_core::rewriter(cfg).map(Arc::from)
    }
    fn list_models(&self, activity: Activity, cfg: &ProviderConfig) -> Result<Vec<String>, ProviderError> {
        voice_core::list_models(activity, cfg)
    }
    fn local_preload(&self) {
        self.local.preload();
    }
    fn local_status(&self) -> LocalStatus {
        self.local.status()
    }
    fn local_unload(&self) {
        self.local.unload();
    }
    fn shutdown(&self) {
        self.local.shutdown();
    }
    fn diarizer(&self) -> Result<Arc<dyn Diarizer>, Unavailable> {
        self.speakers.diarizer()
    }
    fn set_speaker_gpu(&self, enabled: bool) {
        self.speakers.set_gpu(enabled);
    }
    fn speaker_availability(&self) -> Result<RuntimeInfo, Unavailable> {
        self.speakers.availability()
    }
    fn streaming(&self, cfg: &ProviderConfig) -> Result<Arc<dyn StreamingSpeech>, ProviderError> {
        voice_core::providers::streaming_speech(cfg).map(Arc::from)
    }
}

struct GitHubUpdates;

impl Updates for GitHubUpdates {
    fn check(&self, current: &str) -> Result<Option<String>, String> {
        voice_core::update::check(current).map(|release| release.map(|r| r.version)).map_err(|e| e.to_string())
    }
}
