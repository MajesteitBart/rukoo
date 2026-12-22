//! The engine's contract with the Tauri app: `voice/ui/API.md` commands call [`EngineApi`], events leave via [`UiSink`].

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How the app starts the engine.
#[derive(Clone, Debug)]
pub struct EngineOptions {
    /// Voice's data folder: `RUKOO_VOICE_DATA_DIR`, or the platform default.
    pub data_dir: PathBuf,
    /// `RUKOO_VOICE_DATA_DIR` is set: F13/F14 on Windows and Linux, no automatic Ownkey import, no autostart.
    pub dev_mode: bool,
    /// The folder holding `rukoo-voice-recorder`, `rukoo-voice-screen` and `rukoo-voice-local`.
    pub exe_dir: PathBuf,
    /// Development only: `RUKOO_VOICE_TEST_SOURCES`, e.g. `mic=file:a.wav,call=synthetic:tone:440`.
    pub test_sources: Option<String>,
    /// Development only: `RUKOO_VOICE_TEST_SCREEN`, the screen process's `--test` spec.
    pub test_screen: Option<String>,
    /// Development only: `RUKOO_VOICE_TEST_MONITOR`, the monitor every screen process records.
    pub test_monitor: Option<String>,
    /// Development builds only: `RUKOO_VOICE_DUMP_EMPTY_DICTATION=1` keeps an empty dictation's audio.
    pub dump_empty_dictation: bool,
    /// `--import-ownkey <copy>`: the only way a development copy imports Ownkey's settings.
    pub import_ownkey_from: Option<PathBuf>,
    /// Voice's version, `CARGO_PKG_VERSION` of the app.
    pub version: String,
}

/// Where the engine's output goes. The app turns these into Tauri events and window changes.
pub trait UiSink: Send + Sync + 'static {
    /// `pill://snapshot`. The app also shows, raises or hides the pill window from `visible`.
    fn pill(&self, snapshot: PillSnapshot);
    /// `pill://level`, only while the pill is listening, at most 50 times a second.
    fn level(&self, level: f32);
    /// `settings://state`: the whole `SettingsState` of API.md, sent whenever any part changes.
    fn settings(&self, state: Value);
    fn tray(&self, tray: TrayState);
    /// A tray notification for a full error text or a notice the pill only names.
    fn notify(&self, notification: Notification);
    /// Theme, language or pill options changed; the app re-reads [`EngineApi::ui`].
    fn ui_changed(&self);
    /// Show the pill's native screen mode and monitor menu for this live meeting.
    fn screen_menu(&self, _info: Value) {}
    /// A screen meeting started without macOS' Screen Recording grant: the app asks macOS once.
    fn screen_permission_needed(&self) {}
    /// The pill didn't ack snapshot `seq`: nudge after 500 ms, rebuild after 2 s (pill-settings-design.md 3.2).
    fn pill_repair(&self, _seq: u64, _repair: PillRepair) {}
}

/// The API's small enums: `Clone, Copy, Debug, PartialEq, Eq` plus the attributes given first.
macro_rules! api_enums {
    ($($(#[$attr:meta])* $name:ident { $($variant:ident),+ })+) => {
        $($(#[$attr])* #[derive(Clone, Copy, Debug, PartialEq, Eq)] pub enum $name { $($variant),+ })+
    };
}

api_enums! {
    /// What the app does to a pill window that didn't paint.
    PillRepair { Nudge, Rebuild }
    #[derive(Serialize, Deserialize)] #[serde(rename_all = "camelCase")]
    PillPhase { Hidden, Arming, Listening, Transcribing, Rewriting, Inserted, Rewrote, NothingHeard, Warning, Error, Meeting }
    #[derive(Serialize, Deserialize)] #[serde(rename_all = "camelCase")]
    Activity { Dictate, Rewrite }
    #[derive(Serialize, Deserialize)] #[serde(rename_all = "camelCase")]
    Edge { Bottom, Top }
    #[derive(Serialize, Deserialize)] #[serde(rename_all = "camelCase")]
    Theme { Light, Dark }
    #[derive(Serialize, Deserialize)] #[serde(rename_all = "camelCase")]
    Locale { En, Nl }
    /// Folders the app opens in Explorer or lets the user choose.
    Folder { Logs, Bridge, Recordings, Models, Clips }
    /// Who asked to stop a meeting.
    StopReason { User, Rukoo }
}

/// `pill://snapshot` in API.md.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PillSnapshot {
    pub seq: u64,
    pub visible: bool,
    pub phase: PillPhase,
    pub activity: Activity,
    pub notice: Option<Notice>,
    pub words: Option<u32>,
    pub meeting: Option<MeetingPill>,
    pub edge: Edge,
    pub theme: Theme,
    pub locale: Locale,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dev: bool,
}

/// A catalog key from `voice/ui/i18n` with its placeholders.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Notice {
    pub key: String,
    #[serde(default)]
    pub args: serde_json::Map<String, Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingPill {
    /// `recording`, `paused`, `processing`, `done` or `failed` (PROTOCOL.md `meeting.state`).
    pub state: String,
    pub at_ms: u64,
    /// What the meeting records of the screen now: `off`, `frames` or `video`.
    pub screen: String,
    /// The pill offers screen mode and monitor controls for this live meeting.
    pub screen_switch: bool,
    pub compact: bool,
    pub confirm_stop: bool,
    pub stop_enabled: bool,
    pub rukoo_connected: bool,
}

/// What the app needs to draw its windows and tray, resolved from Settings.
#[derive(Clone, Debug, PartialEq)]
pub struct UiOptions {
    pub theme: Theme,
    /// The Theme setting is System: `theme` is what the system shows now, and windows follow it.
    pub theme_follows_system: bool,
    pub locale: Locale,
    pub pill_edge: Edge,
    pub hide_pill_from_capture: bool,
    pub dev: bool,
}

/// The tray's menu and tooltip.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct TrayState {
    pub rolling: bool,
    /// `None` without a meeting, otherwise `recording`, `paused` or `processing`.
    pub meeting: Option<String>,
    /// The meeting time when this state was made, for the tooltip.
    pub meeting_at_ms: Option<u64>,
    /// A short status line for the tooltip, already translated.
    pub status: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Notification {
    /// Catalog key of the title, e.g. `app.notify.dictationFailed`.
    pub title_key: String,
    /// The body in the user's language or an English provider message; the fallback for `body_key`.
    pub body: String,
    /// Catalog key of an English and Dutch body the app shows in the user's language instead.
    pub body_key: Option<String>,
}

/// Rejection of a command, `{ code, message }` in API.md.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiError {
    pub code: String,
    pub message: String,
}

impl ApiError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self { code: code.into(), message: message.into() }
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ApiError {}

/// Everything the app calls; commands in API.md map one to one and JSON passes through as is.
pub trait EngineApi: Send + Sync + 'static {
    fn pill_snapshot(&self) -> PillSnapshot;
    fn pill_ack(&self, seq: u64);
    /// The native stop window took a click: the first asks "Stop?", a second within 3 s stops.
    fn pill_stop_clicked(&self);
    /// The native screen window took a click: open the screen menu.
    fn pill_screen_clicked(&self);
    fn pill_screen_set(&self, meeting: &str, mode: &str, monitor: Option<&str>) -> Result<(), ApiError>;
    /// The whole Settings state, reading the privacy permissions because the page is asking.
    fn settings_state(&self) -> Value;
    fn settings_rolling(&self, _action: &str) -> Result<String, ApiError> {
        Err(ApiError::new("not_available", "Rolling recording needs Windows."))
    }
    /// The same without reading the privacy permissions, so macOS doesn't list Voice while Settings is closed.
    #[doc(hidden)]
    fn settings_state_quiet(&self) -> Value;
    /// The Settings window was built or shown: pushed states now read the privacy permissions.
    fn settings_opened(&self);
    /// The Settings window is gone: pushed states leave the privacy permissions out.
    fn settings_closed(&self);
    fn settings_set(&self, key: &str, value: Value) -> Result<(), ApiError>;
    fn settings_save_provider(&self, save: Value) -> Result<(), ApiError>;
    /// Saves a provider's key in Settings > API keys, for every feature that uses the provider.
    /// The key never comes back to the page.
    fn settings_save_key(&self, provider: &str, key: String) -> Result<(), ApiError>;
    fn settings_remove_key(&self, target: &str) -> Result<(), ApiError>;
    fn settings_list_models(&self, request: Value) -> Result<Vec<String>, ApiError>;
    /// pyannoteAI's Test connection, saving nothing; `api_key: None` uses the saved key for the saved host.
    fn settings_test_diarization(&self, endpoint: &str, api_key: Option<String>) -> Result<Value, ApiError>;
    fn settings_model(&self, model: &str, action: &str) -> Result<(), ApiError>;
    /// After the app's folder picker: `models` or `recordings`.
    fn settings_set_folder(&self, purpose: &str, path: PathBuf) -> Result<(), ApiError>;
    fn settings_clean_preview(&self, preview: Value) -> Result<String, ApiError>;
    fn settings_check_updates(&self) -> Value;
    fn settings_new_token(&self) -> Result<(), ApiError>;
    fn settings_import_ownkey(&self) -> Result<Value, ApiError>;
    /// Test connection for `config.storage.sync` with the saved secret: `{ otherKeys }`.
    fn settings_sync_test(&self) -> Result<Value, ApiError>;
    /// Keeps the bucket's secret with DPAPI; uploads pause until the next passed test.
    fn settings_sync_save_secret(&self, secret: String) -> Result<(), ApiError>;
    /// The encryption key: `show` (`{ code, id }`), `saved`, or `import` with `code` (`{ id }`).
    fn settings_sync_key(&self, action: &str, code: Option<String>) -> Result<Value, ApiError>;
    /// Copies the recovery code to the hidden clipboard and clears it after 60 s if unchanged.
    fn settings_sync_key_copy(&self) -> Result<(), ApiError>;
    /// Meetings in the bucket that aren't here: `list` (`{ meetings }`) or `start` a restore.
    fn settings_sync_restore(&self, action: &str) -> Result<Value, ApiError>;
    /// The page or group Settings should open at after a start, e.g. `import` after the first run.
    fn settings_start_page(&self) -> Option<String>;
    fn folder_path(&self, folder: Folder) -> Option<PathBuf>;
    fn start_meeting(&self) -> Result<String, ApiError>;
    fn stop_meeting(&self, reason: StopReason) -> Result<(), ApiError>;
    fn pause_meeting(&self) -> Result<(), ApiError>;
    fn resume_meeting(&self) -> Result<(), ApiError>;
    fn ui(&self) -> UiOptions;
    /// A key-up may never arrive (session switch, lock, sleep): ends a running dictation, waiting 2 s at most.
    fn release_hotkeys(&self) {}
    /// The system's theme or language changed; safe to call when nothing did.
    fn system_looks_changed(&self);
    fn tray_state(&self) -> TrayState;
    /// Stops dictation, transcription and the bridge; never a recorder that is recording.
    fn shutdown(&self);
    /// For tests: what Rukoo's bridge commands reach, called without a socket.
    #[doc(hidden)]
    fn meeting_control(&self) -> Option<Arc<dyn voice_bridge::MeetingControl>> {
        None
    }
    /// For tests: a change the screen supervisor reported, as the app's own wiring delivers it.
    #[doc(hidden)]
    fn on_screen(&self, _change: crate::meetings::screen::ScreenChange) {}
}

/// Shared handle the app keeps.
pub type Engine = Arc<dyn EngineApi>;
