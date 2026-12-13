//! This Mac's GUI session (on the console, screen locked) and the moments it goes away while a hotkey may
//! be held: Voice polls its hotkeys and would miss that key-up, so each one releases it (Ownkey #11).

use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::Arc;

use block2::RcBlock;
use objc2_app_kit::{
    NSWorkspace, NSWorkspaceScreensDidSleepNotification, NSWorkspaceSessionDidResignActiveNotification,
    NSWorkspaceWillSleepNotification,
};
use objc2_core_foundation::{
    CFBoolean, CFDictionary, CFNotificationCenter, CFNotificationName, CFNotificationSuspensionBehavior, CFRetained,
    CFString, CFType,
};
use objc2_foundation::NSNotification;

/// `kCGSSessionOnConsoleKey` and `CGSSessionScreenIsLocked`; neither without a GUI session.
pub fn session_flags() -> (Option<bool>, Option<bool>) {
    let Some(dictionary) = objc2_core_graphics::CGSessionCopyCurrentDictionary() else { return (None, None) };
    // SAFETY: a session dictionary has string keys and CoreFoundation values, and outlives both reads.
    let dictionary: CFRetained<CFDictionary<CFString, CFType>> = unsafe { CFRetained::cast_unchecked(dictionary) };
    let read = |name: &str| {
        let key = CFString::from_str(name);
        // SAFETY: as above; the value is borrowed for the length of the closure body.
        unsafe { dictionary.get_unchecked(&key) }.and_then(CFType::downcast_ref::<CFBoolean>).map(CFBoolean::as_bool)
    };
    (read("kCGSSessionOnConsoleKey"), read("CGSSessionScreenIsLocked"))
}

/// The session is on the console and its screen isn't locked, from the two flags.
pub fn at_the_console_from(on_console: Option<bool>, screen_locked: Option<bool>) -> bool {
    on_console == Some(true) && screen_locked != Some(true)
}

/// Whether anyone is at this Mac's console looking at the app's windows.
pub fn at_the_console() -> bool {
    let (on_console, screen_locked) = session_flags();
    at_the_console_from(on_console, screen_locked)
}

/// A moment at which the key-up of a held hotkey can be lost.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Release {
    /// Fast user switching, logout or the screensaver with a password.
    SessionResigned,
    /// The screen locked (also posted for a switch).
    ScreenLocked,
    WillSleep,
    /// The displays sleep while the Mac stays awake.
    ScreensSleep,
}

impl Release {
    /// How the gap is named in the log.
    pub fn description(self) -> &'static str {
        match self {
            Release::SessionResigned => "the session resigned",
            Release::ScreenLocked => "the screen locked",
            Release::WillSleep => "the Mac is about to sleep",
            Release::ScreensSleep => "the screens slept",
        }
    }
}

type OnRelease = Arc<dyn Fn(Release) + Send + Sync>;

/// Calls `on_release` for each event that can swallow a key-up. Once, from the main thread.
pub fn watch_releases(on_release: impl Fn(Release) + Send + Sync + 'static) {
    let on: OnRelease = Arc::new(on_release);
    let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: AppKit's notification names are immutable strings that last as long as the process.
    let events = unsafe {
        [
            (NSWorkspaceSessionDidResignActiveNotification, Release::SessionResigned),
            (NSWorkspaceWillSleepNotification, Release::WillSleep),
            (NSWorkspaceScreensDidSleepNotification, Release::ScreensSleep),
        ]
    };
    for (name, event) in events {
        let on = Arc::clone(&on);
        let block = RcBlock::new(move |_: NonNull<NSNotification>| dispatch(&on, event));
        // SAFETY: the block is `Send + Sync` and only starts a thread; it is leaked on purpose.
        let observer = unsafe { workspace.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block) };
        std::mem::forget(observer);
    }
    // An accessory app gets distributed notifications late unless it asks for them at once, as only CF can.
    let Some(distributed) = CFNotificationCenter::distributed_center() else {
        log::warn!("session: no distributed notification center; the lock isn't observed");
        return;
    };
    // `com.apple.screenIsLocked`, posted when the screen locks, also for a fast user switch.
    let name = CFString::from_str("com.apple.screenIsLocked");
    // Leaked on purpose, like the observers above: the center keeps the pointer until Voice quits.
    let observer: *const OnRelease = Box::into_raw(Box::new(on));
    // SAFETY: the leaked observer stays valid for the process, and the callback reads it as an `OnRelease`.
    unsafe {
        distributed.add_observer(
            observer.cast::<c_void>(),
            Some(screen_locked),
            Some(&name),
            std::ptr::null(),
            CFNotificationSuspensionBehavior::DeliverImmediately,
        );
    }
}

/// Core Foundation's callback for `com.apple.screenIsLocked`.
unsafe extern "C-unwind" fn screen_locked(
    _center: *mut CFNotificationCenter,
    observer: *mut c_void,
    _name: *const CFNotificationName,
    _object: *const c_void,
    _info: *const CFDictionary,
) {
    // SAFETY: `watch_releases` registered a leaked `OnRelease` as the observer.
    dispatch(unsafe { &*observer.cast::<OnRelease>() }, Release::ScreenLocked);
}

/// Runs the handler on a thread, so a closing microphone never holds up AppKit, except before sleep: that
/// one runs inside the notification, so the recording stops before the Mac sleeps, not hours later.
fn dispatch(on: &OnRelease, event: Release) {
    if event == Release::WillSleep {
        return on(event);
    }
    let for_thread = Arc::clone(on);
    if std::thread::Builder::new().name("session-release".into()).spawn(move || for_thread(event)).is_err() {
        on(event);
    }
}
