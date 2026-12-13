//! Input for Rukoo Voice dictation: hotkeys, text insertion, selection capture and the focused window,
//! ported from Ownkey for Windows. Without a Windows or macOS backend, calls return `Unsupported`.

use std::{fmt, time::Duration};

#[cfg_attr(not(windows), allow(dead_code))]
mod clipboard;
mod hotkeys;
mod keys;
mod ptt;
#[cfg_attr(not(windows), allow(dead_code))]
mod strokes;
pub mod target;

#[cfg(windows)]
mod win;
#[cfg(windows)]
use win as sys;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as sys;
#[cfg(not(any(windows, target_os = "macos")))]
mod unsupported;
#[cfg(not(any(windows, target_os = "macos")))]
use unsupported as sys;

pub use clipboard::BeforeKeys;
pub use hotkeys::{HotkeyEvent, HotkeyPoller, InOrder, POLL_INTERVAL};
pub use keys::Key;
#[cfg(target_os = "macos")]
pub use mac::{accessibility_trusted, prompt_accessibility};
pub use ptt::{Action, HotkeyConfig, Mode, PushToTalk};
/// Empties the clipboard only while it still holds exactly `text`; returns whether it did.
pub use sys::clear_if;
/// Puts a secret such as a recovery code on the clipboard, hidden from history, and restores nothing.
pub use sys::copy_hidden;
/// Whether a key is physically held right now. Always `false` on other platforms.
pub use sys::is_key_down;
/// Whether the focused window looks like it takes text; `Unknown` without a foreground window.
pub use sys::text_target;
/// Waits until a pending clipboard restore has finished. Call it before quitting.
pub use sys::wait_for_clipboard_restore;
pub use target::TextTarget;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum InsertMode {
    /// Through the clipboard with Ctrl+V, Ownkey's default.
    Paste,
    Type,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum InputError {
    Unsupported,
    /// The app refuses the keys: UIPI for an app that runs as administrator, or macOS' Secure Event Input.
    Blocked,
    Accessibility,
    ClipboardBusy,
    Clipboard(String),
    System(String),
}

impl fmt::Display for InputError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mac = cfg!(target_os = "macos");
        f.write_str(match self {
            InputError::Unsupported => "Typing and hotkeys aren't supported on this platform yet.",
            InputError::Blocked if mac => {
                "macOS blocks typing while a password field or Terminal's Secure Keyboard Entry is active."
            }
            InputError::Blocked => "Windows blocked typing into an app that runs as administrator.",
            // macOS loses the grant when an ad-hoc signed build changes, so this names the pane.
            InputError::Accessibility if mac => {
                "Voice isn't allowed to type into other apps. Switch Voice on under \
                 Privacy & Security › Device Control and Data Access in System Settings, then try again."
            }
            InputError::Accessibility => {
                "Voice isn't allowed to type into other apps. Its Accessibility permission is missing."
            }
            InputError::ClipboardBusy => "Another app is using the clipboard. Try again.",
            InputError::Clipboard(message) => return write!(f, "Could not use the clipboard: {message}"),
            InputError::System(message) => message,
        })
    }
}

impl std::error::Error for InputError {}

/// Inserts `text`, calling `before_keys` before every batch of keys; a paste restores the clipboard.
pub fn insert_text_with(text: &str, mode: InsertMode, before_keys: BeforeKeys) -> Result<(), InputError> {
    if text.is_empty() {
        return Ok(());
    }
    match mode {
        InsertMode::Paste => sys::paste_text(text, before_keys),
        InsertMode::Type => sys::type_text(text, before_keys),
    }
}

/// Copies the selection with Ctrl+C in two attempts of up to `timeout`, calling `before_keys` before each.
pub fn capture_selection_with(timeout: Duration, before_keys: BeforeKeys) -> Result<Option<String>, InputError> {
    sys::capture_selection(timeout, before_keys)
}

/// Forgets the right-hand modifiers macOS saw held, where a key-up can be lost (lock, sleep).
pub fn forget_held_modifiers() {
    #[cfg(target_os = "macos")]
    mac::forget_held_modifiers();
}

/// How long ago a key that isn't a modifier went down: a held Right Option may be typing. macOS only.
pub fn since_key_down() -> Option<Duration> {
    #[cfg(target_os = "macos")]
    {
        mac::since_key_down()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}
