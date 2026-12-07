//! Shows the macOS pill across Spaces without taking keyboard focus, on the main thread: orderFrontRegardless,
//! never a show, and the level, collection behavior and mouse flags again after each show or raise because tao
//! may reset them. The pill ignores mouse events (panels take its buttons); hide-from-capture is sharingType none.

use std::cell::Cell;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Once;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSAppearanceCustomization, NSApplicationDidChangeScreenParametersNotification, NSEvent, NSRunningApplication,
    NSScreen, NSStatusWindowLevel, NSWindow, NSWindowCollectionBehavior, NSWindowOcclusionState, NSWindowSharingType,
    NSWorkspace, NSWorkspaceApplicationKey, NSWorkspaceDidActivateApplicationNotification,
    NSWorkspaceDidWakeNotification, NSWorkspaceScreensDidWakeNotification,
    NSWorkspaceSessionDidBecomeActiveNotification,
};
use objc2_core_foundation::CFRetained;
use objc2_core_graphics::{CGWindowListCopyWindowInfo, CGWindowListOption};
use objc2_foundation::{
    NSArray, NSDictionary, NSDistributedNotificationCenter, NSNotification, NSNotificationCenter, NSNumber, NSPoint,
    NSRect, NSSize, NSString,
};

use super::*;
use crate::pill::place::{self, Frame, Rect, Screen};

/// The level both the pill and its button panels use.
pub const LEVEL: isize = NSStatusWindowLevel;

thread_local! {
    /// The display the pill was last placed on, so a display change keeps it there while it is connected.
    static LAST_DISPLAY: Cell<Option<u32>> = const { Cell::new(None) };
}

/// Posted on the distributed notification center when the screen unlocks.
const SCREEN_UNLOCKED: &str = "com.apple.screenIsUnlocked";

/// Whether another app coming forward raises the pill: on while it shows (`foreground_hook`).
static FOREGROUND: AtomicBool = AtomicBool::new(false);

/// `canJoinAllSpaces | fullScreenAuxiliary | stationary | ignoresCycle`, for the pill and its panels.
pub fn collection_behavior() -> NSWindowCollectionBehavior {
    NSWindowCollectionBehavior::CanJoinAllSpaces
        | NSWindowCollectionBehavior::FullScreenAuxiliary
        | NSWindowCollectionBehavior::Stationary
        | NSWindowCollectionBehavior::IgnoresCycle
}

/// "Hide pill from capture" as AppKit has it.
pub fn sharing_type(excluded: bool) -> NSWindowSharingType {
    if excluded {
        NSWindowSharingType::None
    } else {
        NSWindowSharingType::ReadOnly
    }
}

/// Sets "Hide pill from capture" on the pill's window directly: tauri's `set_content_protected` queues it for
/// the event loop, so a capture or the `status` hook right after `settings_set` could find the old value.
pub fn set_capture_excluded(window: &WebviewWindow, excluded: bool) {
    with_ns(window, |ns, _| ns.setSharingType(sharing_type(excluded)));
}

fn sharing_name(sharing: NSWindowSharingType) -> &'static str {
    match sharing {
        NSWindowSharingType::None => "none",
        NSWindowSharingType::ReadOnly => "readOnly",
        _ => "readWrite",
    }
}

/// How a native window of the pill stands, for the `status` dev hook and the self-test.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recipe {
    pub level: isize,
    pub collection_behavior: Vec<&'static str>,
    pub sharing_type: &'static str,
    pub ignores_mouse_events: bool,
    pub hides_on_deactivate: bool,
    /// `NSApp hide:` takes the window away with the app.
    pub can_hide: bool,
    pub can_become_key: bool,
    pub can_become_main: bool,
    pub is_key: bool,
    pub visible: bool,
    /// `occlusionState` has `.visible`: some of the window is on screen and WebKit paints it.
    pub occlusion_visible: bool,
    pub frame: Frame,
    /// `NSWindow.appearance`'s name, `None` while it follows the system.
    pub appearance: Option<String>,
}

pub fn recipe_of(ns: &NSWindow) -> Recipe {
    let behavior = ns.collectionBehavior();
    let flags = [
        (NSWindowCollectionBehavior::CanJoinAllSpaces, "canJoinAllSpaces"),
        (NSWindowCollectionBehavior::MoveToActiveSpace, "moveToActiveSpace"),
        (NSWindowCollectionBehavior::Managed, "managed"),
        (NSWindowCollectionBehavior::Transient, "transient"),
        (NSWindowCollectionBehavior::Stationary, "stationary"),
        (NSWindowCollectionBehavior::ParticipatesInCycle, "participatesInCycle"),
        (NSWindowCollectionBehavior::IgnoresCycle, "ignoresCycle"),
        (NSWindowCollectionBehavior::FullScreenPrimary, "fullScreenPrimary"),
        (NSWindowCollectionBehavior::FullScreenAuxiliary, "fullScreenAuxiliary"),
        (NSWindowCollectionBehavior::FullScreenNone, "fullScreenNone"),
    ];
    Recipe {
        level: ns.level(),
        collection_behavior: flags.into_iter().filter(|(flag, _)| behavior.contains(*flag)).map(|(_, n)| n).collect(),
        sharing_type: sharing_name(ns.sharingType()),
        ignores_mouse_events: ns.ignoresMouseEvents(),
        hides_on_deactivate: ns.hidesOnDeactivate(),
        can_hide: ns.canHide(),
        can_become_key: ns.canBecomeKeyWindow(),
        can_become_main: ns.canBecomeMainWindow(),
        is_key: ns.isKeyWindow(),
        visible: ns.isVisible(),
        occlusion_visible: ns.occlusionState().contains(NSWindowOcclusionState::Visible),
        frame: to_frame(ns.frame()),
        appearance: ns.appearance().map(|a| a.name().to_string()),
    }
}

/// The pill's own `NSWindow`, on the main thread only.
fn with_ns<T>(window: &WebviewWindow, f: impl FnOnce(&NSWindow, MainThreadMarker) -> T) -> Option<T> {
    let mtm = MainThreadMarker::new()?;
    let ptr = NonNull::new(window.ns_window().ok()?.cast::<NSWindow>())?;
    // SAFETY: tauri hands out the live window's NSWindow, and this runs on the main thread that owns it; the
    // reference doesn't outlive this call.
    let ns = unsafe { ptr.as_ref() };
    Some(f(ns, mtm))
}

pub fn recipe(window: &WebviewWindow) -> Option<Recipe> {
    with_ns(window, |ns, _| recipe_of(ns))
}

/// The window's own sharing type, as AppKit reports it, for the capture log.
pub fn sharing_of(window: &WebviewWindow) -> Option<&'static str> {
    with_ns(window, |ns, _| sharing_name(ns.sharingType()))
}

fn to_frame(r: NSRect) -> Frame {
    Frame::new(r.origin.x, r.origin.y, r.size.width, r.size.height)
}

/// Once after the window is built: the recipe, and the observers, which outlive any rebuilt window.
pub fn prepare(window: &WebviewWindow) {
    apply_styles(window);
    if let Some(r) = recipe(window) {
        log::info!(
            "pill: mac recipe level={} behaviour={} ignoresMouseEvents={} canBecomeKey={} canBecomeMain={} sharing={}",
            r.level,
            r.collection_behavior.join("|"),
            r.ignores_mouse_events,
            r.can_become_key,
            r.can_become_main,
            r.sharing_type
        );
    }
    static OBSERVE: Once = Once::new();
    OBSERVE.call_once(observe);
}

/// Display changes and app activations, until Voice quits. Every center here delivers on the main thread.
fn observe() {
    // A display connected, removed, rearranged or rescaled, the Dock or the menu bar moved, and the session
    // coming back (the Mac or its screens woke, a switched-out session returned, the screen unlocked), as on
    // Windows (#13): the pill repairs itself once the burst settles, which does nothing to a hidden pill.
    let changed = RcBlock::new(|_: NonNull<NSNotification>| {
        if let Some(callbacks) = CALLBACKS.get() {
            (callbacks.display_changed)();
        }
    });
    // Another app came forward while the pill shows: put the pill back at the front of its level, above a call
    // app's own floating or status-level window (Ownkey #14).
    let activated = RcBlock::new(|note: NonNull<NSNotification>| {
        if !FOREGROUND.load(Ordering::Relaxed) || activated_is_us(note) {
            return;
        }
        if let Some(callbacks) = CALLBACKS.get() {
            (callbacks.foreground_changed)();
        }
    });
    let defaults = NSNotificationCenter::defaultCenter();
    let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
    let unlocked = NSString::from_str(SCREEN_UNLOCKED);
    // SAFETY: AppKit's notification names are immutable strings that last as long as the process, and the
    // blocks take the notification AppKit hands them and only call the pill's callbacks, which schedule work.
    // The observers are leaked on purpose: the centers keep the blocks, and Voice listens until it quits.
    unsafe {
        let screens = NSApplicationDidChangeScreenParametersNotification;
        std::mem::forget(defaults.addObserverForName_object_queue_usingBlock(Some(screens), None, None, &changed));
        for name in [
            NSWorkspaceDidWakeNotification,
            NSWorkspaceScreensDidWakeNotification,
            NSWorkspaceSessionDidBecomeActiveNotification,
        ] {
            std::mem::forget(workspace.addObserverForName_object_queue_usingBlock(Some(name), None, None, &changed));
        }
        let distributed = NSDistributedNotificationCenter::defaultCenter();
        std::mem::forget(distributed.addObserverForName_object_queue_usingBlock(Some(&unlocked), None, None, &changed));
        let name = NSWorkspaceDidActivateApplicationNotification;
        std::mem::forget(workspace.addObserverForName_object_queue_usingBlock(Some(name), None, None, &activated));
    }
}

/// Whether an activation notification names Voice itself.
fn activated_is_us(note: NonNull<NSNotification>) -> bool {
    // SAFETY: AppKit hands the block a live notification for the length of the call, and the key is an
    // immutable AppKit string that lasts as long as the process.
    let (note, key) = unsafe { (note.as_ref(), NSWorkspaceApplicationKey) };
    note.userInfo()
        .and_then(|info| info.objectForKey(key))
        .and_then(|app| app.downcast::<NSRunningApplication>().ok())
        .is_some_and(|app| app.processIdentifier() == std::process::id() as i32)
}

/// Level, Spaces behaviour, click-through body and no deactivation hiding.
pub fn apply_styles(window: &WebviewWindow) {
    with_ns(window, |ns, _| set_recipe(ns));
}

fn set_recipe(ns: &NSWindow) {
    ns.setLevel(LEVEL);
    ns.setCollectionBehavior(collection_behavior());
    ns.setIgnoresMouseEvents(true);
    ns.setHidesOnDeactivate(false);
    ns.setCanHide(false);
}

/// Shows without activating: `orderFrontRegardless`, never `makeKeyAndOrderFront`.
pub fn show(window: &WebviewWindow) {
    raise(window);
}

pub fn hide(window: &WebviewWindow) {
    with_ns(window, |ns, _| ns.orderOut(None));
}

/// Ownkey #14: back to the front of its level without activating; `update_hit` keeps the panels above it.
pub fn raise(window: &WebviewWindow) {
    with_ns(window, |ns, _| {
        set_recipe(ns);
        ns.orderFrontRegardless();
    });
}

/// Every display, the primary one (with the menu bar) first, as `NSScreen.screens` orders them.
fn screens(mtm: MainThreadMarker) -> Vec<Screen> {
    let key = NSString::from_str("NSScreenNumber");
    let number = |screen: &NSScreen| {
        screen.deviceDescription().objectForKey(&key)?.downcast_ref::<NSNumber>().map(|n| n.unsignedIntValue())
    };
    NSScreen::screens(mtm)
        .iter()
        .enumerate()
        .map(|(index, screen)| {
            let insets = screen.safeAreaInsets();
            Screen {
                // A display without a number (never seen) still gets an id of its own.
                id: number(&screen).unwrap_or(u32::MAX - index as u32),
                frame: to_frame(screen.frame()),
                visible: to_frame(screen.visibleFrame()),
                safe_top: insets.top,
                safe_bottom: insets.bottom,
            }
        })
        .collect()
}

/// The front app's front window, in AppKit's space: its first window on layer 0, front to back, that is neither
/// transparent nor tiny. Bounds, owner, layer and alpha need no Screen Recording permission (only names do).
/// The Finder's desktop sits on a lower layer, so an app with no windows falls back to the pointer.
fn front_window(screens: &[Screen]) -> Option<Frame> {
    let pid = NSWorkspace::sharedWorkspace().frontmostApplication()?.processIdentifier();
    let primary_height = screens.first()?.frame.h;
    let list = CGWindowListCopyWindowInfo(
        CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements,
        0,
    )?;
    // SAFETY: a CFArray of CFDictionaries with CFString keys is toll-free bridged to the NSArray of
    // NSDictionaries this reads it as, and `list` outlives the borrow.
    let windows: &NSArray<NSDictionary<NSString, AnyObject>> = unsafe { &*CFRetained::as_ptr(&list).as_ptr().cast() };
    let number = |info: &NSDictionary<NSString, AnyObject>, key: &str| -> Option<f64> {
        info.objectForKey(&NSString::from_str(key))?.downcast_ref::<NSNumber>().map(NSNumber::as_f64)
    };
    for info in windows.iter() {
        if number(&info, "kCGWindowOwnerPID") != Some(f64::from(pid)) || number(&info, "kCGWindowLayer") != Some(0.0) {
            continue;
        }
        let bounds = info.objectForKey(&NSString::from_str("kCGWindowBounds"))?.downcast::<NSDictionary>().ok()?;
        // SAFETY: `kCGWindowBounds` is a dictionary with string keys and number values.
        let bounds: Retained<NSDictionary<NSString, AnyObject>> = unsafe { Retained::cast_unchecked(bounds) };
        let [x, y, w, h] = ["X", "Y", "Width", "Height"].map(|key| number(&bounds, key));
        let frame = place::cg_to_appkit(primary_height, x?, y?, w?, h?);
        if place::is_user_window(number(&info, "kCGWindowAlpha"), &frame) {
            return Some(frame);
        }
    }
    None
}

/// The display of the front window, else the pointer's, else the primary one.
pub fn target_monitor() -> Monitor {
    let Some(mtm) = MainThreadMarker::new() else { return 0 };
    let all = screens(mtm);
    let mouse = NSEvent::mouseLocation();
    place::choose_screen(&all, front_window(&all), Some((mouse.x, mouse.y))).map_or(0, |i| all[i].id as Monitor)
}

/// The display the pill was placed on while it is connected, else the one nearest the window.
pub fn current_monitor(window: &WebviewWindow) -> Option<Monitor> {
    with_ns(window, |ns, mtm| {
        let all = screens(mtm);
        let last = LAST_DISPLAY.with(Cell::get);
        place::screen_after_change(&all, last, &to_frame(ns.frame())).map(|i| all[i].id as Monitor)
    })
    .flatten()
}

/// Settings' work area under the pointer: nothing on macOS yet; Settings opens where AppKit puts it.
pub fn cursor_work_area() -> Option<(Rect, f64)> {
    None
}

/// Puts the window on `monitor` (a display id): centred, above the Dock or under the menu bar and the notch.
/// A display that went away since the id was taken falls back to the nearest one.
pub fn place(window: &WebviewWindow, monitor: Monitor, edge: Edge) -> Option<Frame> {
    with_ns(window, |ns, mtm| {
        let all = screens(mtm);
        let index = all
            .iter()
            .position(|s| s.id as Monitor == monitor)
            .or_else(|| place::screen_for_frame(&all, &to_frame(ns.frame())))?;
        let screen = all[index];
        let frame = place::mac_pill_frame(&screen, edge);
        ns.setFrame_display(NSRect::new(NSPoint::new(frame.x, frame.y), NSSize::new(frame.w, frame.h)), true);
        LAST_DISPLAY.with(|last| last.set(Some(screen.id)));
        let at = |f: Frame| format!("({:.0}, {:.0}) {:.0}x{:.0}", f.x, f.y, f.w, f.h);
        log::info!(
            "pill: mac placement display {} at {} pt; frame {}, visible {}, safe area top {:.0} bottom {:.0}, edge {edge:?}",
            screen.id,
            at(frame),
            at(screen.frame),
            at(screen.visible),
            screen.safe_top,
            screen.safe_bottom,
        );
        Some(frame)
    })
    .flatten()
}

/// The recipe in the shape of Windows' extended styles, so the self-test reads both the same way: `exStyle` is
/// the level, `noactivate` neither key nor main, `topmost` at the pill's level, `transparent` click-through,
/// `toolwindow` out of Cmd+` and every Space's window cycle, `layered` not opaque.
pub fn styles_of(ns: &NSWindow) -> Styles {
    Styles {
        ex_style: u32::try_from(ns.level()).unwrap_or(0),
        toolwindow: ns.collectionBehavior().contains(collection_behavior()),
        noactivate: !ns.canBecomeKeyWindow() && !ns.canBecomeMainWindow(),
        topmost: ns.level() >= LEVEL,
        transparent: ns.ignoresMouseEvents(),
        layered: !ns.isOpaque(),
        appwindow: false,
        visible: ns.isVisible(),
    }
}

pub fn styles(window: &WebviewWindow) -> Option<Styles> {
    with_ns(window, |ns, _| styles_of(ns))
}

/// While the pill shows, another app's activation raises it.
pub fn foreground_hook(on: bool) {
    FOREGROUND.store(on, Ordering::Relaxed);
}

/// Where a button of the pill's page is on screen, in AppKit points.
pub fn button_frame(window: &WebviewWindow, css: &place::CssRect) -> Option<Frame> {
    with_ns(window, |ns, _| place::css_to_points(&to_frame(ns.frame()), css)).flatten()
}

/// Whether WebKit can paint the pill now: not while the screen is locked or the window is occluded (wholly
/// covered, off screen, or a switched-out session, which AppKit reports per session). Whether the session is
/// the console's doesn't count: one used over Screen Sharing paints. A window that can't be asked counts as
/// painting, so the watchdog still repairs it.
pub fn paint_expected(window: &WebviewWindow) -> bool {
    let (_, screen_locked) = crate::session_mac::session_flags();
    let visible = with_ns(window, |ns, _| ns.occlusionState().contains(NSWindowOcclusionState::Visible));
    screen_locked != Some(true) && visible != Some(false)
}
