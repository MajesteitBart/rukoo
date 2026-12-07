//! A failed dictation's pill notice and tray notification text (ownkey-providers.md 7.3, voice/ui/API.md).

use voice_core::{ErrorKind, ProviderError};
use voice_input::InputError;

pub const NO_KEY: &str = "pill.error.noKey";
pub const AUTH: &str = "pill.error.auth";
pub const OFFLINE: &str = "pill.error.offline";
pub const TIMEOUT: &str = "pill.error.timeout";
pub const MIC: &str = "pill.error.mic";
pub const MODEL: &str = "pill.error.model";
pub const MODEL_MISSING: &str = "pill.error.modelMissing";
pub const BLOCKED: &str = "pill.error.blocked";
pub const ACCESSIBILITY: &str = "pill.error.accessibility";
pub const SELECT_TEXT: &str = "pill.error.selectText";
pub const SELECTION_TOO_LONG: &str = "pill.error.selectionTooLong";
pub const GENERIC: &str = "pill.error.generic";

/// Notification titles. The app looks them up in voice/ui/i18n.
pub const TITLE_DICTATION: &str = "app.notify.dictationFailed";
pub const TITLE_REWRITE: &str = "app.notify.rewriteFailed";
pub const TITLE_NO_TEXT_BOX: &str = "app.notify.noTextBox";

/// voice-core reports a missing key as `auth` with this opening; the pill says "Add an API key", not "API key refused".
fn is_missing_key(error: &ProviderError) -> bool {
    error.message.starts_with("No ") && error.message.contains("API key set")
}

pub fn provider_notice(error: &ProviderError) -> &'static str {
    match error.kind {
        ErrorKind::Auth | ErrorKind::Config if is_missing_key(error) => NO_KEY,
        ErrorKind::Auth => AUTH,
        ErrorKind::Network => OFFLINE,
        ErrorKind::Timeout => TIMEOUT,
        ErrorKind::LocalMissingModel if error.message.starts_with("Could not load") => MODEL,
        ErrorKind::LocalMissingModel => MODEL_MISSING,
        ErrorKind::Provider if error.message.starts_with("Could not load Orukeet") => MODEL,
        ErrorKind::Config | ErrorKind::Provider => GENERIC,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Transcribe,
    Rewrite,
}

/// The notification's body; the step goes in front, so a rewrite failure doesn't read "Transcription failed" (17.9).
pub fn provider_body(error: &ProviderError, step: Step) -> String {
    match error.kind {
        ErrorKind::Network | ErrorKind::Timeout => error.message.clone(),
        _ if is_missing_key(error) => error.message.clone(),
        _ if step == Step::Transcribe => format!("Transcription failed: {}", error.message),
        _ => format!("Rewrite failed: {}", error.message),
    }
}

pub fn input_notice(error: &InputError) -> &'static str {
    match error {
        InputError::Blocked => BLOCKED,
        // macOS's Accessibility grant is the one input failure with its own switch; the notification names the pane.
        InputError::Accessibility => ACCESSIBILITY,
        _ => GENERIC,
    }
}
