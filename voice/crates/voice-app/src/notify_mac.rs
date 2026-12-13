//! macOS notifications through Notification Center; tray.rs logs the text first, so a refusal fails nothing.
//! It needs an app bundle (an unbundled binary throws). Voice reads macOS's earlier answer first, which
//! never prompts, and asks once only while someone is at the console with the screen unlocked: asked during
//! a lock, macOS refuses silently and never lists the app. Until then notifications wait in a short queue.

use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_foundation::{NSBundle, NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotificationRequest,
    UNNotificationSettings, UNNotificationSound, UNUserNotificationCenter,
};

use crate::session_mac::at_the_console;

/// What macOS has said about our right to post.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Permission {
    /// Nobody has looked yet.
    Unknown,
    /// The settings are being read; that never prompts.
    Checking,
    /// macOS was never asked, and nobody is at the console to see the prompt.
    Deferred,
    /// The authorization request is out and hasn't been answered.
    Asking,
    Granted,
    /// Refused: the text stays in the log.
    Denied,
}

struct State {
    permission: Permission,
    /// Notifications that arrived before macOS answered.
    pending: Vec<(String, String)>,
}

impl State {
    /// Keeps a notification for the answer; a prompt nobody answers keeps only the last 8.
    fn hold(&mut self, title: &str, body: &str) {
        if self.pending.len() >= 8 {
            self.pending.remove(0);
        }
        self.pending.push((title.to_string(), body.to_string()));
    }
    /// macOS answered: everything that waited goes out, or is dropped when the answer was no.
    fn answered(&mut self, granted: bool) -> Vec<(String, String)> {
        self.permission = if granted { Permission::Granted } else { Permission::Denied };
        std::mem::take(&mut self.pending)
    }
}

static STATE: Mutex<State> = Mutex::new(State { permission: Permission::Unknown, pending: Vec::new() });
// Why macOS notifications stay in the log is worth saying once, not on every notification.
static UNBUNDLED_LOGGED: AtomicBool = AtomicBool::new(false);
static DENIED_LOGGED: AtomicBool = AtomicBool::new(false);
static POST_FAILED_LOGGED: AtomicBool = AtomicBool::new(false);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Shows a notification, or says once why it stays in the log. Never waits for a completion handler.
pub fn notify(title: &str, body: &str) {
    // Decided under the lock, done after it, so a completion handler that runs at once can't meet it.
    let (bundled, before, at_console) = {
        let mut state = state();
        let (bundled, at_console) = (NSBundle::mainBundle().bundleIdentifier().is_some(), at_the_console());
        let before = state.permission;
        if bundled && !matches!(before, Permission::Granted | Permission::Denied) {
            state.hold(title, body);
            match before {
                Permission::Unknown => state.permission = Permission::Checking,
                Permission::Deferred if at_console => state.permission = Permission::Asking,
                _ => {}
            }
        }
        (bundled, before, at_console)
    };
    match before {
        _ if !bundled => {
            if !UNBUNDLED_LOGGED.swap(true, Ordering::Relaxed) {
                log::info!("notifications: Voice isn't in an app bundle, so macOS notifications stay in the log");
            }
        }
        Permission::Granted => post(title, body),
        Permission::Unknown => check_settings(),
        Permission::Deferred if at_console => request_authorization(),
        // Denied: tray.rs already wrote the text to the log. Otherwise it waits for the answer or the unlock.
        _ => {}
    }
}

/// Reads what macOS decided in an earlier run. This never prompts, so it is safe on a locked screen.
fn check_settings() {
    let block = RcBlock::new(|settings: NonNull<UNNotificationSettings>| {
        // SAFETY: macOS hands the completion handler a live settings object for the length of the call.
        let status = unsafe { settings.as_ref() }.authorizationStatus();
        let at_console = at_the_console();
        // Authorized, provisional or ephemeral all let a notification through.
        let decided = match status {
            UNAuthorizationStatus::Denied => Some(false),
            UNAuthorizationStatus::Authorized
            | UNAuthorizationStatus::Provisional
            | UNAuthorizationStatus::Ephemeral => Some(true),
            _ => None,
        };
        let pending = {
            let mut state = state();
            match decided {
                Some(granted) => state.answered(granted),
                None => {
                    state.permission = if at_console { Permission::Asking } else { Permission::Deferred };
                    Vec::new()
                }
            }
        };
        match decided {
            Some(true) => {
                log::info!("notifications: macOS allowed them in an earlier run");
                pending.iter().for_each(|(title, body)| post(title, body));
            }
            Some(false) => log_denied(None),
            None if at_console => request_authorization(),
            None => {
                log::info!("notifications: the screen is locked, so Voice asks macOS for permission after the unlock")
            }
        }
    });
    UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&block);
}

fn request_authorization() {
    log::info!("notifications: asking macOS for permission to show alerts");
    let block = RcBlock::new(|granted: Bool, error: *mut NSError| {
        let granted = granted.as_bool();
        let pending = state().answered(granted);
        if granted {
            log::info!("notifications: macOS allows them");
            pending.iter().for_each(|(title, body)| post(title, body));
        } else {
            log_denied(unsafe { error.as_ref() }.map(|error| error.localizedDescription()).as_deref());
        }
    });
    let options = UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound;
    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(options, &block);
}

/// Says once that notifications stay in the log, with macOS's reason when it gave one.
fn log_denied(reason: Option<&NSString>) {
    if DENIED_LOGGED.swap(true, Ordering::Relaxed) {
        return;
    }
    match reason {
        Some(reason) => {
            log::warn!("notifications: macOS didn't allow notifications for Voice ({reason}), so they stay in the log")
        }
        None => log::warn!("notifications: macOS didn't allow notifications for Voice, so they stay in the log"),
    }
}

fn post(title: &str, body: &str) {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    content.setSound(Some(&UNNotificationSound::defaultSound()));
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let identifier = NSString::from_str(&format!("rukoo-voice-{}-{id}", std::process::id()));
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&identifier, &content, None);
    let block = RcBlock::new(|error: *mut NSError| {
        let Some(error) = (unsafe { error.as_ref() }) else { return };
        if !POST_FAILED_LOGGED.swap(true, Ordering::Relaxed) {
            let description: &NSString = &error.localizedDescription();
            log::warn!("notifications: Notification Center didn't take it ({description}), so they stay in the log");
        }
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .addNotificationRequest_withCompletionHandler(&request, Some(&block));
}
