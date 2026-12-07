//! The macOS backend. Reading the keyboard needs no grant ([`keys`] polls the HID state); posting keys
//! and reading other apps' accessibility objects need Accessibility (Privacy & Security › Device
//! Control and Data Access on macOS 27), else [`InputError::Accessibility`] names the switch.

pub use crate::clipboard::wait_for_restore as wait_for_clipboard_restore;
use crate::clipboard::{self, BeforeKeys, Guarded};
use crate::target::{self, TextTarget};
use crate::InputError;
use objc2::rc::autoreleasepool;
use objc2_app_kit::{NSRunningApplication, NSWorkspace};
use std::time::Duration;

mod ax;
mod events;
mod keys;
mod layout;
mod pasteboard;
mod secure;

/// The Accessibility grant, read without prompting, as Settings shows it.
pub use ax::is_trusted as accessibility_trusted;
/// Shows macOS's own Accessibility dialog and returns at once; Voice asks once in a run.
pub use ax::prompt as prompt_accessibility;
pub use keys::is_key_down;
pub(crate) use keys::{forget_held_modifiers, key_state, since_key_down};
pub use pasteboard::{clear_if, copy_hidden};

/// Why Voice can't type, in the order the user can act on it: a secure field stops even a trusted Voice.
fn check() -> Result<(), InputError> {
    secure::check()?;
    ax::check()
}

pub(crate) fn paste_text(text: &str, before: BeforeKeys) -> Result<(), InputError> {
    check()?;
    clipboard::paste(text, pasteboard::Pasteboard, Guarded { keyboard: events::Keys, before }, paste_target)
}

pub(crate) fn type_text(text: &str, before: BeforeKeys) -> Result<(), InputError> {
    check()?;
    events::type_text(text, &mut Guarded { keyboard: events::Keys, before })
}

/// The Accessibility API's selection leaves the clipboard alone; Cmd+C serves apps without it.
pub(crate) fn capture_selection(timeout: Duration, before: BeforeKeys) -> Result<Option<String>, InputError> {
    check()?;
    if let Some(text) = ax::focused_text("AXSelectedText").filter(|text| !text.is_empty()) {
        return Ok(Some(text));
    }
    clipboard::capture(pasteboard::Pasteboard, Guarded { keyboard: events::Keys, before }, timeout)
}

fn frontmost() -> Option<(Option<String>, i32)> {
    autoreleasepool(|_| {
        let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        Some((app.bundleIdentifier().map(|id| id.to_string()), app.processIdentifier()))
    })
}

/// Whether the app Cmd+V went to quit, lost the front or answers a request; a hung app may still paste.
fn paste_target() -> impl Fn(Duration) -> bool + Send + 'static {
    let pid = frontmost().map(|(_, pid)| pid).unwrap_or_default();
    move |timeout| pid == 0 || !is_running(pid) || !is_in_front(pid) || ax::app_answers(pid, timeout)
}

fn is_running(pid: i32) -> bool {
    autoreleasepool(|_| {
        NSRunningApplication::runningApplicationWithProcessIdentifier(pid).is_some_and(|app| !app.isTerminated())
    })
}

fn is_in_front(pid: i32) -> bool {
    autoreleasepool(|_| {
        NSWorkspace::sharedWorkspace().frontmostApplication().is_some_and(|app| app.processIdentifier() == pid)
    })
}

pub fn text_target() -> TextTarget {
    let Some((bundle_id, _)) = frontmost() else {
        return TextTarget::Unknown;
    };
    target::classify_mac(bundle_id.as_deref(), ax::focused_text("AXRole").as_deref())
}
