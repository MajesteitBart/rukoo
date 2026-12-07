//! macOS only: the appearance of Voice's window chrome, and how it hears the system's theme change. tao's
//! `set_theme` pins `NSApp.appearance`, after which the app never follows the system, so Voice clears that
//! and gives each window its own appearance: none for System, Light or Dark when the user picked one.

use std::ffi::c_void;
use std::ptr::NonNull;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{msg_send, MainThreadMarker};
use objc2_app_kit::{NSAppearance, NSAppearanceCustomization, NSApplication, NSWindow, NSWindowStyleMask};
use objc2_foundation::{NSDistributedNotificationCenter, NSNotification, NSRect, NSString};
use voice_engine::{Theme, UiOptions};

/// The theme a window asks for; `None` follows the system.
fn choice(ui: &UiOptions) -> Option<Theme> {
    (!ui.theme_follows_system).then_some(ui.theme)
}

fn named(theme: Theme) -> Option<Retained<NSAppearance>> {
    let name = match theme {
        Theme::Dark => "NSAppearanceNameDarkAqua",
        Theme::Light => "NSAppearanceNameAqua",
    };
    NSAppearance::appearanceNamed(&NSString::from_str(name))
}

/// The app is never pinned. Main thread only.
fn clear_app_appearance() {
    let Some(mtm) = MainThreadMarker::new() else { return };
    let app = NSApplication::sharedApplication(mtm);
    // Setting an appearance, even the same one, makes AppKit redraw every window.
    if app.appearance().is_some() {
        app.setAppearance(None);
    }
}

/// Gives `window` the appearance `ui` asks for, the app's cleared first. Needs no particular thread.
pub fn apply_to_window(window: &tauri::WebviewWindow, ui: &UiOptions) {
    let choice = choice(ui);
    let _ = window.run_on_main_thread(clear_app_appearance);
    let _ = window.with_webview(move |webview| {
        // SAFETY: Tauri runs this on the main thread with the window it just handed out.
        if let Some(window) = unsafe { (webview.ns_window() as *const NSWindow).as_ref() } {
            window.setAppearance(choice.and_then(named).as_deref());
        }
    });
}

/// The same for Voice's own native windows (the pill's button panels). Main thread only.
pub fn apply_to_ns_window(window: &NSWindow, ui: &UiOptions) {
    window.setAppearance(choice(ui).and_then(named).as_deref());
}

/// Logs the asked and effective appearances, so a title bar that disagrees with its page shows up.
pub fn log_state(window: &tauri::WebviewWindow, why: &'static str) {
    let _ = window.with_webview(move |webview| {
        // SAFETY: as in `apply_to_window`; `inner` is the window's WKWebView.
        let line = unsafe { describe(webview.ns_window(), webview.inner()) };
        log::info!("appearance ({why}): {line}");
    });
}

/// # Safety
/// `ns_window` is a live `NSWindow`, `webview` its `WKWebView`, and this runs on the main thread.
unsafe fn describe(ns_window: *mut c_void, webview: *mut c_void) -> String {
    let Some(mtm) = MainThreadMarker::new() else { return "not on the main thread".into() };
    let name_of = |appearance: &NSAppearance| appearance.name().to_string();
    let app = NSApplication::sharedApplication(mtm);
    let app_set = app.appearance().map(|a| name_of(&a));
    let app_effective = name_of(&app.effectiveAppearance());
    let Some(window) = (unsafe { (ns_window as *const NSWindow).as_ref() }) else {
        return format!("no window; app {app_set:?} -> {app_effective}");
    };
    let window_set = window.appearance().map(|a| name_of(&a));
    let window_effective = name_of(&window.effectiveAppearance());
    // What could paint a title bar that disagrees: a full-size content view, a transparent bar, the web view.
    let full_size = window.styleMask().contains(NSWindowStyleMask::FullSizeContentView);
    let transparent_bar = window.titlebarAppearsTransparent();
    let window_bg = window.backgroundColor();
    let content_view = window.contentView().map(|view| view.frame());
    let layout = window.contentLayoutRect();
    let web = unsafe { (webview as *const AnyObject).as_ref() }.map(|web| {
        // SAFETY: `web` is a WKWebView; these are plain getters.
        let under_page: Option<Retained<AnyObject>> = unsafe { msg_send![web, underPageBackgroundColor] };
        let draws: Option<Retained<AnyObject>> =
            unsafe { msg_send![web, valueForKey: &*NSString::from_str("drawsBackground")] };
        let frame: NSRect = unsafe { msg_send![web, frame] };
        format!("webview frame {frame:?}, drawsBackground {draws:?}, underPageBackgroundColor {under_page:?}")
    });
    format!(
        "window {window_set:?} -> {window_effective}; app {app_set:?} -> {app_effective}; \
         fullSizeContentView {full_size}, titlebarAppearsTransparent {transparent_bar}, \
         window frame {:?}, contentView frame {content_view:?}, contentLayoutRect {layout:?}, \
         window backgroundColor {window_bg:?}, opaque {}; {}",
        window.frame(),
        window.isOpaque(),
        web.unwrap_or_else(|| "no webview".into())
    )
}

/// Calls `on_change` on `AppleInterfaceThemeChangedNotification`, which tao misses. Once, on the main thread.
pub fn watch_system(on_change: impl Fn() + Send + Sync + 'static) {
    let block = RcBlock::new(move |_: NonNull<NSNotification>| on_change());
    let center = NSDistributedNotificationCenter::defaultCenter();
    let name = NSString::from_str("AppleInterfaceThemeChangedNotification");
    // SAFETY: the block is `Send + Sync` and needs no queue: distributed notifications arrive on the main run loop.
    let observer = unsafe { center.addObserverForName_object_queue_usingBlock(Some(&name), None, None, &block) };
    // The center keeps what it was given, and Voice listens until it quits.
    std::mem::forget(observer);
}
