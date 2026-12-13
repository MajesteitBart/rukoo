//! Where the pill window and its button windows go. Pure, so tests cover every layout (pill-settings-design.md 3.3).

use serde::Deserialize;
#[cfg(any(windows, target_os = "macos", test))]
use voice_engine::Edge;

/// The pill window in logical pixels (voice/ui/API.md); the pill draws 24 px from its top and 40 px from its bottom.
pub const WINDOW_W: f64 = 384.0;
pub const WINDOW_H: f64 = 100.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub fn width(&self) -> i32 {
        self.right - self.left
    }
    pub fn height(&self) -> i32 {
        self.bottom - self.top
    }
}

/// `dpi / 96`; 0 (an unknown DPI) counts as 100 %.
#[cfg(windows)]
pub fn scale_for_dpi(dpi: u32) -> f64 {
    if dpi == 0 {
        1.0
    } else {
        f64::from(dpi) / 96.0
    }
}

/// The pill window at `scale`, centred on the work area (which leaves out the taskbar), with its bottom on the
/// work area's bottom (the pill floats 40 px above the taskbar) or its top on the work area's top.
#[cfg(windows)]
pub fn pill_window_rect(work: &Rect, scale: f64, edge: Edge) -> Rect {
    let (w, h) = ((WINDOW_W * scale).round() as i32, (WINDOW_H * scale).round() as i32);
    let left = work.left + (work.width() - w) / 2;
    let top = match edge {
        Edge::Bottom => work.bottom - h,
        Edge::Top => work.top,
    };
    Rect { left, top, right: left + w, bottom: top + h }
}

/// A rectangle from `pill_layout`, in CSS pixels from the pill window's top left.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
pub struct CssRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// `pill_layout`'s payload (voice/ui/API.md).
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Layout {
    pub seq: u64,
    pub pill: Option<CssRect>,
    pub button: Option<CssRect>,
    /// The screen button, left of the stop button, while the pill shows it.
    #[serde(default, rename = "screenButton")]
    pub screen_button: Option<CssRect>,
}

/// A button window on Windows: the client origin plus the button in physical pixels, rounded outwards so the hit
/// area never falls short of the drawn button; `None` for an empty or broken rectangle.
#[cfg(windows)]
pub fn css_to_physical(origin: (i32, i32), scale: f64, r: &CssRect) -> Option<Rect> {
    let values = [r.x, r.y, r.width, r.height, scale];
    if values.iter().any(|v| !v.is_finite()) || r.width <= 0.0 || r.height <= 0.0 || scale <= 0.0 {
        return None;
    }
    let (left, top) = (origin.0 + (r.x * scale).floor() as i32, origin.1 + (r.y * scale).floor() as i32);
    let right = origin.0 + ((r.x + r.width) * scale).ceil() as i32;
    let bottom = origin.1 + ((r.y + r.height) * scale).ceil() as i32;
    Some(Rect { left, top, right, bottom })
}

/// Windows that are the desktop or the taskbar, not an app the user dictates into.
#[cfg(windows)]
pub fn is_shell_class(class: &str) -> bool {
    matches!(class, "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

// ---------- macOS: AppKit points from the primary display's bottom left, y up; screens are plain numbers ----------

/// A rectangle in AppKit's screen space: points, `y` growing upwards, `(x, y)` its bottom left.
#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[cfg(target_os = "macos")]
impl Frame {
    pub const fn new(x: f64, y: f64, w: f64, h: f64) -> Frame {
        Frame { x, y, w, h }
    }
    pub fn top(&self) -> f64 {
        self.y + self.h
    }
    pub fn right(&self) -> f64 {
        self.x + self.w
    }
    /// Half-open, as AppKit hit-tests: the left and bottom edges are inside, the others aren't.
    pub fn contains(&self, (x, y): (f64, f64)) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.top()
    }
    fn overlap(&self, other: &Frame) -> f64 {
        let w = self.right().min(other.right()) - self.x.max(other.x);
        let h = self.top().min(other.top()) - self.y.max(other.y);
        if w > 0.0 && h > 0.0 {
            w * h
        } else {
            0.0
        }
    }
    fn distance2(&self, (x, y): (f64, f64)) -> f64 {
        let dx = (self.x - x).max(0.0).max(x - self.right());
        let dy = (self.y - y).max(0.0).max(y - self.top());
        dx * dx + dy * dy
    }
}

/// One display as `NSScreen` describes it.
#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Screen {
    /// `CGDirectDisplayID` (`NSScreenNumber`), which stays the same while displays are rearranged.
    pub id: u32,
    pub frame: Frame,
    /// The frame without the menu bar and the Dock.
    pub visible: Frame,
    /// `safeAreaInsets.top` and `.bottom`: a notch, on a built-in display whose menu bar is hidden.
    pub safe_top: f64,
    pub safe_bottom: f64,
}

/// The pill window on `screen`: centred on the visible frame (a side Dock is left out), its bottom on the visible
/// frame's bottom (above the Dock) or its top under the menu bar and the notch, whichever reaches lower.
#[cfg(target_os = "macos")]
pub fn mac_pill_frame(screen: &Screen, edge: Edge) -> Frame {
    let (w, h) = (WINDOW_W, WINDOW_H);
    let x = screen.visible.x + (screen.visible.w - w) / 2.0;
    // A hidden menu bar leaves the visible frame's top at the screen's, and the notch is then the safe area alone.
    let ceiling = screen.visible.top().min(screen.frame.top() - screen.safe_top.max(0.0));
    let floor = screen.visible.y.max(screen.frame.y + screen.safe_bottom.max(0.0));
    let y = match edge {
        Edge::Bottom => floor,
        Edge::Top => ceiling - h,
    };
    // A screen too short for both: under the menu bar wins, so the pill is never behind it.
    Frame::new(x.round(), y.min(ceiling - h).round(), w, h)
}

/// The display the user works on: the one the front window overlaps most (or the nearest, for a window off
/// every display), else the pointer's, else the primary display (the first `NSScreen`, with the menu bar).
#[cfg(target_os = "macos")]
pub fn choose_screen(screens: &[Screen], front: Option<Frame>, mouse: Option<(f64, f64)>) -> Option<usize> {
    if screens.is_empty() {
        return None;
    }
    front
        .and_then(|f| screen_for_frame(screens, &f))
        .or_else(|| mouse.and_then(|p| screens.iter().position(|s| s.frame.contains(p))))
        .or(Some(0))
}

/// Whether a window-list entry can be the window the user works in: not fully transparent (`kCGWindowAlpha`
/// 0, missing counts as opaque) and at least 40 pt each way; smaller ones are an app's helper windows.
#[cfg(target_os = "macos")]
pub fn is_user_window(alpha: Option<f64>, frame: &Frame) -> bool {
    const MIN_FRONT_WINDOW: f64 = 40.0;
    alpha.is_none_or(|a| a > 0.0) && frame.w >= MIN_FRONT_WINDOW && frame.h >= MIN_FRONT_WINDOW
}

/// The screen a window overlaps most, else (its display is gone, or it sits in a gap) the one nearest its centre.
#[cfg(target_os = "macos")]
pub fn screen_for_frame(screens: &[Screen], frame: &Frame) -> Option<usize> {
    let mut best: Option<(usize, f64)> = None;
    for (i, s) in screens.iter().enumerate() {
        let area = s.frame.overlap(frame);
        if area > 0.0 && best.is_none_or(|(_, a)| area > a) {
            best = Some((i, area));
        }
    }
    if let Some((i, _)) = best {
        return Some(i);
    }
    let centre = (frame.x + frame.w / 2.0, frame.y + frame.h / 2.0);
    screens
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| a.frame.distance2(centre).total_cmp(&b.frame.distance2(centre)))
        .map(|(i, _)| i)
}

/// After a display change: the display the pill was placed on while it is still there, else the nearest one.
#[cfg(target_os = "macos")]
pub fn screen_after_change(screens: &[Screen], last: Option<u32>, window: &Frame) -> Option<usize> {
    last.and_then(|id| screens.iter().position(|s| s.id == id)).or_else(|| screen_for_frame(screens, window))
}

/// A window's bounds from `CGWindowListCopyWindowInfo` (`y` down from the primary display's top) in AppKit's space.
#[cfg(target_os = "macos")]
pub fn cg_to_appkit(primary_height: f64, x: f64, y: f64, w: f64, h: f64) -> Frame {
    Frame::new(x, primary_height - y - h, w, h)
}

/// A rectangle of the pill's page on screen: a CSS pixel is a point, so only `y` turns around. Rounded outwards so
/// the click area never falls short of the drawn button; `None` for an empty or broken rectangle.
#[cfg(target_os = "macos")]
pub fn css_to_points(window: &Frame, r: &CssRect) -> Option<Frame> {
    let values = [r.x, r.y, r.width, r.height, window.x, window.y, window.h];
    if values.iter().any(|v| !v.is_finite()) || r.width <= 0.0 || r.height <= 0.0 {
        return None;
    }
    let (left, right) = ((window.x + r.x).floor(), (window.x + r.x + r.width).ceil());
    let (top, bottom) = ((window.top() - r.y).ceil(), (window.top() - r.y - r.height).floor());
    Some(Frame::new(left, bottom, right - left, top - bottom))
}

/// How far a button panel reaches past its button (points), so a near miss doesn't click the wallpaper.
#[cfg(target_os = "macos")]
pub const BUTTON_MARGIN: f64 = 6.0;
/// Half of `pill.css`'s 8px between the text and the first button, so a click on the text never stops the meeting.
#[cfg(target_os = "macos")]
pub const LABEL_CLEARANCE: f64 = 4.0;
/// How far the inert panel under the buttons reaches past the drawn pill.
#[cfg(target_os = "macos")]
pub const BODY_MARGIN: f64 = 6.0;

/// One button's panel in CSS pixels: where it takes clicks, and the drawn button, which alone looks hovered.
#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HitArea {
    pub hit: CssRect,
    pub button: CssRect,
}

/// The panels over the pill on macOS: the two buttons' and the inert one over the drawn pill.
#[cfg(target_os = "macos")]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct HitAreas {
    pub stop: Option<HitArea>,
    pub screen: Option<HitArea>,
    pub body: Option<CssRect>,
}

/// The macOS panels: each button reaches `BUTTON_MARGIN` past its edges, except halfway to the other button and
/// `LABEL_CLEARANCE` towards the text on its left. The body is the drawn pill with `BODY_MARGIN` around it.
#[cfg(target_os = "macos")]
pub fn hit_areas(layout: &Layout) -> HitAreas {
    let usable =
        |r: &CssRect| [r.x, r.y, r.width, r.height].iter().all(|v| v.is_finite()) && r.width > 0.0 && r.height > 0.0;
    let stop = layout.button.filter(usable);
    let screen = layout.screen_button.filter(usable);
    let area = |button: CssRect, other: Option<CssRect>| {
        let (mut left, mut right) = (LABEL_CLEARANCE, BUTTON_MARGIN);
        match other {
            Some(other) if other.x < button.x => left = ((button.x - (other.x + other.width)) / 2.0).max(0.0),
            Some(other) => right = ((other.x - (button.x + button.width)) / 2.0).max(0.0),
            None => {}
        }
        let (x, y) = (button.x - left, button.y - BUTTON_MARGIN);
        let hit = CssRect { x, y, width: button.width + left + right, height: button.height + 2.0 * BUTTON_MARGIN };
        HitArea { hit, button }
    };
    HitAreas {
        stop: stop.map(|b| area(b, screen)),
        screen: screen.map(|b| area(b, stop)),
        body: layout.pill.filter(usable).map(|p| CssRect {
            x: p.x - BODY_MARGIN,
            y: p.y - BODY_MARGIN,
            width: p.width + 2.0 * BODY_MARGIN,
            height: p.height + 2.0 * BODY_MARGIN,
        }),
    }
}

#[cfg(all(test, target_os = "macos"))]
mod mac_tests {
    use super::*;

    fn screen(id: u32, frame: Frame, visible: Frame, safe_top: f64) -> Screen {
        Screen { id, frame, visible, safe_top, safe_bottom: 0.0 }
    }

    /// A 1920x1080 display with a 30 pt menu bar and a 60 pt Dock at the bottom.
    fn mac_display(id: u32, x: f64, y: f64) -> Screen {
        screen(id, Frame::new(x, y, 1920.0, 1080.0), Frame::new(x, y + 60.0, 1920.0, 1080.0 - 60.0 - 30.0), 0.0)
    }

    /// A 14" MacBook Pro: 1512x982 points, a 38 pt menu bar the notch's height, the Dock hidden.
    fn notched(id: u32) -> Screen {
        screen(id, Frame::new(0.0, 0.0, 1512.0, 982.0), Frame::new(0.0, 0.0, 1512.0, 982.0 - 38.0), 32.0)
    }

    #[test]
    fn mac_one_display_centres_the_pill_above_the_dock_and_under_the_menu_bar() {
        let screen = mac_display(1, 0.0, 0.0);
        assert_eq!(mac_pill_frame(&screen, Edge::Bottom), Frame::new(768.0, 60.0, 384.0, 100.0));
        let top = mac_pill_frame(&screen, Edge::Top);
        assert_eq!(top, Frame::new(768.0, 1080.0 - 30.0 - 100.0, 384.0, 100.0));
        assert!(top.top() <= screen.visible.top());
    }

    #[test]
    fn mac_a_notch_keeps_a_top_pill_under_it_even_with_the_menu_bar_hidden() {
        let screen = notched(1);
        assert_eq!(mac_pill_frame(&screen, Edge::Top).top(), 982.0 - 38.0);
        // The menu bar hidden: the visible frame reaches the top, the safe area still holds the notch.
        let hidden = Screen { visible: Frame::new(0.0, 0.0, 1512.0, 982.0), ..screen };
        let top = mac_pill_frame(&hidden, Edge::Top);
        assert_eq!(top.top(), 982.0 - 32.0);
        assert_eq!(top.x, (1512.0_f64 - 384.0) / 2.0);
        // At the bottom the notch changes nothing.
        assert_eq!(mac_pill_frame(&hidden, Edge::Bottom).y, 0.0);
    }

    #[test]
    fn mac_two_displays_the_front_window_decides_then_the_pointer_then_the_primary() {
        // A second display to the left and lower: negative x, its own Dock-less visible frame.
        let left = Frame::new(-2560.0, -300.0, 2560.0, 1440.0);
        let screens = [mac_display(1, 0.0, 0.0), screen(2, left, left, 0.0)];
        let on_left = Frame::new(-1400.0, 0.0, 800.0, 600.0);
        assert_eq!(choose_screen(&screens, Some(on_left), Some((10.0, 10.0))), Some(1));
        // Straddling both: the display with most of it, wherever its centre is.
        let straddling = Frame::new(-300.0, 100.0, 1000.0, 600.0);
        assert_eq!(choose_screen(&screens, Some(straddling), Some((-5.0, 0.0))), Some(0));
        assert_eq!(choose_screen(&screens, None, Some((-5.0, 0.0))), Some(1));
        // A front window off every display goes to the nearest one, not the pointer's.
        let above_left = Frame::new(-2000.0, 1300.0, 400.0, 300.0);
        assert_eq!(choose_screen(&screens, Some(above_left), Some((100.0, 100.0))), Some(1));
        assert_eq!(choose_screen(&screens, None, None), Some(0));
        assert_eq!(choose_screen(&[], None, None), None);
        let frame = mac_pill_frame(&screens[1], Edge::Bottom);
        assert_eq!(frame, Frame::new(-2560.0 + 1088.0, -300.0, 384.0, 100.0));
    }

    #[test]
    fn mac_a_display_going_away_moves_the_pill_to_the_nearest_one() {
        let main = mac_display(1, 0.0, 0.0);
        let right = mac_display(2, 1920.0, 0.0);
        let on_right = mac_pill_frame(&right, Edge::Bottom);
        // Both there: the display it was placed on.
        assert_eq!(screen_after_change(&[main, right], Some(2), &on_right), Some(1));
        // The right display unplugged: the pill's frame overlaps nothing; the nearest is the main one.
        assert_eq!(screen_after_change(&[main], Some(2), &on_right), Some(0));
        // Rearranged above the main one: its id still finds it, whatever the old frame overlaps now.
        let above = mac_display(2, 0.0, 1080.0);
        assert_eq!(screen_after_change(&[main, above], Some(2), &on_right), Some(1));
        // No record of the last display: the one the window overlaps most.
        let straddling = Frame::new(1800.0, 60.0, 384.0, 100.0);
        assert_eq!(screen_after_change(&[main, right], None, &straddling), Some(1));
        assert_eq!(screen_for_frame(&[], &straddling), None);
    }

    #[test]
    fn mac_window_list_bounds_turn_into_appkit_space() {
        // A 800x600 window 100 pt from the top of a 1080 pt primary display.
        assert_eq!(cg_to_appkit(1080.0, 50.0, 100.0, 800.0, 600.0), Frame::new(50.0, 380.0, 800.0, 600.0));
        // On a display above the primary, CG's y is negative.
        assert_eq!(cg_to_appkit(1080.0, 0.0, -900.0, 400.0, 300.0).y, 1680.0);
    }

    #[test]
    fn mac_the_buttons_turn_into_screen_points_rounded_outwards() {
        let window = Frame::new(768.0, 60.0, 384.0, 100.0);
        let stop = css(257.0, 28.0, 28.0, 28.0);
        // Top of the window is 160; the button spans y 28..56 from the top, so 104..132 on screen.
        assert_eq!(css_to_points(&window, &stop), Some(Frame::new(1025.0, 104.0, 28.0, 28.0)));
        // The widened "Stop?" button, at fractional CSS pixels.
        let wide = css(233.5, 28.25, 52.5, 28.0);
        assert_eq!(css_to_points(&window, &wide), Some(Frame::new(1001.0, 103.0, 53.0, 29.0)));
        // The screen button left of it, on a display left of the primary.
        let left = Frame::new(-1792.0, -300.0, 384.0, 100.0);
        assert_eq!(css_to_points(&left, &css(225.0, 28.0, 28.0, 28.0)), Some(Frame::new(-1567.0, -256.0, 28.0, 28.0)));
        for broken in
            [CssRect { width: 0.0, ..stop }, CssRect { x: f64::NAN, ..stop }, CssRect { height: -1.0, ..stop }]
        {
            assert_eq!(css_to_points(&window, &broken), None);
        }
    }

    fn css(x: f64, y: f64, width: f64, height: f64) -> CssRect {
        CssRect { x, y, width, height }
    }

    fn overlap(a: &CssRect, b: &CssRect) -> bool {
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    }

    /// A meeting pill as the page lays it out: pill 96..289 x 24..60, the screen button 4px left of the stop
    /// button, both 4px inside the pill's right and vertical edges, the text ending 8px left of the screen button.
    fn meeting_layout() -> Layout {
        Layout {
            seq: 1,
            pill: Some(css(96.0, 24.0, 193.0, 36.0)),
            button: Some(css(257.0, 28.0, 28.0, 28.0)),
            screen_button: Some(css(225.0, 28.0, 28.0, 28.0)),
        }
    }

    #[test]
    fn mac_the_buttons_reach_past_their_edges_without_meeting_or_covering_the_text() {
        let areas = hit_areas(&meeting_layout());
        let (stop, screen) = (areas.stop.unwrap(), areas.screen.unwrap());
        // The stop button: 6 above, below and right; half the 4px gap on its left.
        assert_eq!(stop.hit, css(255.0, 22.0, 36.0, 40.0));
        assert_eq!(stop.button, css(257.0, 28.0, 28.0, 28.0));
        // The screen button: half the gap on its right, 4 of the 8px to the text on its left.
        assert_eq!(screen.hit, css(221.0, 22.0, 34.0, 40.0));
        // They touch and don't overlap.
        assert_eq!(screen.hit.x + screen.hit.width, stop.hit.x);
        assert!(!overlap(&stop.hit, &screen.hit));
        // The text ends at 225 - 8 = 217; nothing reaches it.
        assert!(screen.hit.x >= 217.0);
        // Each drawn button is inside its own area.
        for a in [stop, screen] {
            assert!(a.hit.x <= a.button.x && a.hit.y <= a.button.y);
            assert!(a.hit.x + a.hit.width >= a.button.x + a.button.width);
            assert!(a.hit.y + a.hit.height >= a.button.y + a.button.height);
        }
        // The body is the drawn pill and a margin, under both.
        assert_eq!(areas.body, Some(css(90.0, 18.0, 205.0, 48.0)));
    }

    #[test]
    fn mac_a_dictation_pill_has_only_the_body_and_broken_rectangles_nothing() {
        let layout = Layout { seq: 2, pill: Some(css(130.0, 24.0, 124.0, 36.0)), button: None, screen_button: None };
        let areas = hit_areas(&layout);
        assert_eq!((areas.stop, areas.screen), (None, None));
        assert!(areas.body.is_some());
        let broken = Layout {
            seq: 3,
            pill: Some(css(f64::NAN, 0.0, 10.0, 10.0)),
            button: Some(css(0.0, 0.0, 0.0, 28.0)),
            screen_button: None,
        };
        assert_eq!(hit_areas(&broken), HitAreas::default());
    }
}
