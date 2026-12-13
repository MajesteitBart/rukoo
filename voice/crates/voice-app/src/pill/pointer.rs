//! The pointer on one of the pill's macOS button panels (`hit_mac.rs`), as `hit.rs`'s window procedure: one press
//! and release on the panel is one click, but only the drawn button inside it looks hovered or pressed.

use super::HitEvent;

/// One panel's pointer, fed from its tracking area and its mouse events.
#[derive(Debug, Default)]
pub struct PointerState {
    /// The pointer is over the drawn button.
    hover: bool,
    /// A press that started on this panel and hasn't been released yet.
    pressed: bool,
    /// The look the page was last told, so it hears each change once.
    reported: (bool, bool),
}

impl PointerState {
    fn report(&mut self, mut out: Vec<HitEvent>) -> Vec<HitEvent> {
        // A press dragged off the button stops looking pressed until it comes back, as an AppKit button does.
        let look = (self.hover, self.pressed && self.hover);
        if self.reported != look {
            self.reported = look;
            out.push(HitEvent::Pointer { hover: look.0, pressed: look.1 });
        }
        out
    }
    /// The drawn button's tracking area; a press stays armed on exit: released on the panel, it still clicks.
    pub fn hovered(&mut self, hover: bool) -> Vec<HitEvent> {
        self.hover = hover;
        self.report(Vec::new())
    }
    /// `mouseDown:`; a press in the margin arms a click without looking pressed.
    pub fn down(&mut self, on_button: bool) -> Vec<HitEvent> {
        self.hover = on_button;
        self.pressed = true;
        self.report(Vec::new())
    }
    /// `mouseUp:`, sent to the panel that had the press even off it; one without a press here does nothing.
    pub fn up(&mut self, on_panel: bool) -> Vec<HitEvent> {
        if !std::mem::replace(&mut self.pressed, false) {
            return Vec::new();
        }
        self.report(if on_panel { vec![HitEvent::Click] } else { Vec::new() })
    }
    /// The panel hid: drop a press and start plain; the page clears a hidden button's look itself.
    pub fn reset(&mut self) {
        *self = PointerState::default();
    }
}
