//! Asks for Screen Recording, at most once per run and never at startup, when the user wants the screen
//! recorded: macOS lists an app in that pane only once it asked, and the screen helper must never ask.

use std::sync::atomic::{AtomicBool, Ordering};

use objc2_core_graphics::{CGPreflightScreenCaptureAccess, CGRequestScreenCaptureAccess};

static ASKED: AtomicBool = AtomicBool::new(false);

/// Asks on a thread of its own, unless granted or asked already: nothing waits for the user.
pub fn request() {
    if CGPreflightScreenCaptureAccess() || ASKED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = std::thread::Builder::new().name("screen-permission".into()).spawn(|| {
        let granted = CGRequestScreenCaptureAccess();
        log::info!("screen recording: asked macOS for the permission; granted now: {granted}");
    });
}
