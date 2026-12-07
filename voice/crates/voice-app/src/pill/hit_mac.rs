//! macOS: the buttons' input, each a transparent non-activating `NSPanel` over the button the page draws, as
//! `hit.rs` does on Windows (pill-settings-design.md 3.7). It is neither key nor main, so a click never activates
//! Voice; `ignoresMouseEvents` is set false explicitly, or AppKit lets clicks through the transparent pixels, and
//! the view accepts the first mouse. A panel reaches past its button (`place::hit_areas`) so a near miss doesn't
//! hit the wallpaper ("click wallpaper to reveal desktop"); a third, inert panel swallows clicks on the pill.

use std::cell::{Cell, RefCell};

use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::{define_class, msg_send, AnyThread, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSAccessibility, NSAccessibilityButtonRole, NSBackingStoreType, NSColor, NSEvent, NSEventModifierFlags,
    NSEventType, NSPanel, NSTrackingArea, NSTrackingAreaOptions, NSView, NSWindowStyleMask,
};
use objc2_foundation::{NSObjectProtocol, NSPoint, NSRect, NSSize, NSString};
use voice_engine::UiOptions;

use super::pointer::PointerState;
use super::window;
pub use super::HitEvent;
use super::HitHandler;
use crate::pill::place::Frame;

pub struct PanelIvars {
    handler: HitHandler,
    pointer: RefCell<PointerState>,
    /// The drawn button in the panel's own coordinates; `None` for the inert body panel.
    button: Cell<Option<NSRect>>,
    /// The body panel: takes clicks and does nothing with them.
    inert: bool,
}

/// Half-open, as AppKit hit-tests.
fn contains(r: NSRect, p: NSPoint) -> bool {
    p.x >= r.origin.x && p.x < r.origin.x + r.size.width && p.y >= r.origin.y && p.y < r.origin.y + r.size.height
}

fn ns_rect(x: f64, y: f64, w: f64, h: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(w, h))
}

/// Where a panel goes, in AppKit screen points: the area it takes clicks in and the drawn button.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PanelFrame {
    pub hit: Frame,
    pub button: Option<Frame>,
}

define_class!(
    // SAFETY: NSPanel has no subclassing requirements, and this type implements no Drop.
    #[unsafe(super(NSPanel))]
    #[thread_kind = MainThreadOnly]
    #[name = "RukooVoicePillButtonPanel"]
    #[ivars = PanelIvars]
    struct ButtonPanel;

    impl ButtonPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key(&self) -> bool {
            false
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main(&self) -> bool {
            false
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            if self.ivars().inert {
                return;
            }
            let on_button = self.ivars().button.get().is_some_and(|b| contains(b, event.locationInWindow()));
            let events = self.ivars().pointer.borrow_mut().down(on_button);
            self.report(events);
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            if self.ivars().inert {
                return;
            }
            let size = self.frame().size;
            let on_panel = contains(ns_rect(0.0, 0.0, size.width, size.height), event.locationInWindow());
            let events = self.ivars().pointer.borrow_mut().up(on_panel);
            self.report(events);
        }

        #[unsafe(method(mouseEntered:))]
        fn mouse_entered(&self, _event: &NSEvent) {
            let events = self.ivars().pointer.borrow_mut().hovered(true);
            self.report(events);
        }

        #[unsafe(method(mouseExited:))]
        fn mouse_exited(&self, _event: &NSEvent) {
            let events = self.ivars().pointer.borrow_mut().hovered(false);
            self.report(events);
        }
    }
);

impl ButtonPanel {
    /// Calls the handler after the pointer state's borrow ended, so a handler that leads back here can't find it.
    fn report(&self, events: Vec<HitEvent>) {
        for event in events {
            (self.ivars().handler)(event);
        }
    }
}

define_class!(
    // SAFETY: NSView has no subclassing requirements, and this type implements no Drop.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "RukooVoicePillButtonView"]
    struct ButtonView;

    impl ButtonView {
        /// The first click on a window of an inactive app is a click.
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool {
            true
        }

        /// VoiceOver's press is a click on the button.
        #[unsafe(method(accessibilityPerformPress))]
        fn accessibility_perform_press(&self) -> Bool {
            let Some(window) = self.window().filter(|w| w.isKindOfClass(ButtonPanel::class())) else {
                return Bool::NO;
            };
            // SAFETY: checked just above that the window is a `ButtonPanel`.
            let panel: Retained<ButtonPanel> = unsafe { Retained::cast_unchecked(window) };
            panel.report(vec![HitEvent::Click]);
            Bool::YES
        }
    }
);

/// Owned by the main thread, like every window.
pub struct HitPanel {
    panel: Retained<ButtonPanel>,
    view: Retained<ButtonView>,
    /// The tracking area over the drawn button, replaced when the button moves.
    tracking: RefCell<Option<Retained<NSTrackingArea>>>,
}

impl HitPanel {
    /// A hidden, invisible button panel. `title` is what screen readers announce.
    pub fn create(title: &str, handler: HitHandler) -> Result<HitPanel, String> {
        Self::build(title, handler, false)
    }
    /// The hidden body panel, which swallows clicks on the pill around its buttons.
    pub fn create_inert() -> Result<HitPanel, String> {
        Self::build("", Box::new(|_| {}), true)
    }
    fn build(title: &str, handler: HitHandler, inert: bool) -> Result<HitPanel, String> {
        let mtm = MainThreadMarker::new().ok_or("the button panel has to be made on the main thread")?;
        let frame = ns_rect(0.0, 0.0, 1.0, 1.0);
        let pointer = RefCell::new(PointerState::default());
        let this = ButtonPanel::alloc(mtm).set_ivars(PanelIvars { handler, pointer, button: Cell::new(None), inert });
        let mask = NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel;
        // SAFETY: NSPanel's designated initializer, on a freshly allocated instance of a subclass that adds only
        // Rust ivars.
        let panel: Retained<ButtonPanel> = unsafe {
            msg_send![
                super(this),
                initWithContentRect: frame,
                styleMask: mask,
                backing: NSBackingStoreType::Buffered,
                defer: false
            ]
        };
        // SAFETY: NSView's designated initializer on a fresh instance of a subclass without ivars.
        let view: Retained<ButtonView> = unsafe { msg_send![ButtonView::alloc(mtm), initWithFrame: frame] };
        // VoiceOver announces a button with the stop or screen label and can press it; the body panel is nothing.
        view.setAccessibilityElement(!inert);
        if !inert {
            // SAFETY: AppKit's role constants are immutable strings that last as long as the process.
            view.setAccessibilityRole(Some(unsafe { NSAccessibilityButtonRole }));
            view.setAccessibilityLabel(Some(&NSString::from_str(title)));
        }
        panel.setContentView(Some(&view));
        // Not `setFloatingPanel(true)`: that moves the panel to the floating level, below the pill.
        panel.setLevel(window::LEVEL);
        panel.setCollectionBehavior(window::collection_behavior());
        panel.setBecomesKeyOnlyIfNeeded(true);
        // Settings' folder picker runs modally; the stop button still has to stop the meeting.
        panel.setWorksWhenModal(true);
        panel.setHidesOnDeactivate(false);
        // Hide in Settings or Hide Others elsewhere leaves the buttons with the pill.
        panel.setCanHide(false);
        panel.setOpaque(false);
        panel.setHasShadow(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setIgnoresMouseEvents(false);
        panel.setTitle(&NSString::from_str(title));
        // SAFETY: nobody else holds a claim on this window's release; Rust owns it.
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.orderOut(None);
        Ok(HitPanel { panel, view, tracking: RefCell::new(None) })
    }
    pub fn set_title(&self, title: &str) {
        let title = NSString::from_str(title);
        self.panel.setTitle(&title);
        self.view.setAccessibilityLabel(Some(&title));
    }
    /// Over the button, right after every raise of the pill, so it sits directly above it at the same level.
    pub fn show_at(&self, place: PanelFrame) {
        let hit = place.hit;
        if hit.w <= 0.0 || hit.h <= 0.0 {
            return;
        }
        self.panel.setFrame_display(ns_rect(hit.x, hit.y, hit.w, hit.h), false);
        let button = place.button.map(|b| ns_rect(b.x - hit.x, b.y - hit.y, b.w, b.h));
        if !self.panel.ivars().inert && self.panel.ivars().button.replace(button) != button {
            self.track(button);
        }
        self.panel.setLevel(window::LEVEL);
        self.panel.orderFrontRegardless();
    }
    /// Hover over the drawn button only: a tracking area of that size, active while Voice isn't.
    fn track(&self, button: Option<NSRect>) {
        if let Some(old) = self.tracking.borrow_mut().take() {
            self.view.removeTrackingArea(&old);
        }
        let Some(button) = button else { return };
        let options = NSTrackingAreaOptions::MouseEnteredAndExited
            | NSTrackingAreaOptions::ActiveAlways
            | NSTrackingAreaOptions::EnabledDuringMouseDrag;
        // SAFETY: a fresh tracking area whose owner is the panel; AppKit holds the owner weakly, and the panel
        // outlives the view it is added to.
        let area = unsafe {
            NSTrackingArea::initWithRect_options_owner_userInfo(
                NSTrackingArea::alloc(),
                button,
                options,
                Some(&self.panel),
                None,
            )
        };
        self.view.addTrackingArea(&area);
        *self.tracking.borrow_mut() = Some(area);
    }
    pub fn hide(&self) {
        if self.panel.isVisible() {
            self.panel.orderOut(None);
        }
        // A hidden panel gets no `mouseExited:`; the next show starts plain.
        self.panel.ivars().pointer.borrow_mut().reset();
    }
    pub fn is_visible(&self) -> bool {
        self.panel.isVisible()
    }
    /// For the self-test: a press in the middle, released there or just right of it, as `NSEvent`s given to the
    /// panel's `sendEvent:` like a real click; nothing reaches the window server. Main thread only.
    pub fn click_for_test(&self, release_inside: bool) -> Result<(), String> {
        let size = self.panel.frame().size;
        let middle = NSPoint::new(size.width / 2.0, size.height / 2.0);
        let off = NSPoint::new(size.width + 10.0, size.height / 2.0);
        let event = |kind, point| {
            NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                kind,
                point,
                NSEventModifierFlags::empty(),
                0.0,
                self.panel.windowNumber(),
                None,
                0,
                1,
                1.0,
            )
            .ok_or("AppKit made no mouse event")
        };
        let down = event(NSEventType::LeftMouseDown, middle)?;
        let up = event(NSEventType::LeftMouseUp, if release_inside { middle } else { off })?;
        self.panel.sendEvent(&down);
        self.panel.sendEvent(&up);
        Ok(())
    }
    /// "Hide pill from capture": the panel draws nothing, but it is a window over the pill and follows it.
    pub fn set_capture_excluded(&self, excluded: bool) {
        self.panel.setSharingType(window::sharing_type(excluded));
    }
    /// The pill's theme, so anything AppKit draws for the panel matches the page under it.
    pub fn set_appearance(&self, ui: &UiOptions) {
        crate::appearance::apply_to_ns_window(&self.panel, ui);
    }
    pub fn recipe(&self) -> window::Recipe {
        window::recipe_of(&self.panel)
    }
    pub fn styles(&self) -> window::Styles {
        window::styles_of(&self.panel)
    }
}

impl Drop for HitPanel {
    fn drop(&mut self) {
        self.panel.orderOut(None);
        self.panel.close();
    }
}
