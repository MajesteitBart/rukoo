//! The stop and screen buttons' input on Windows: a small native window over the button the page draws
//! (pill-settings-design.md 3.7), so the click-through pill's WebView2 never gets pointer input to take focus
//! with. Layered with alpha 1: invisible, yet hit-tested (alpha 0 lets clicks through). It answers
//! WM_MOUSEACTIVATE with MA_NOACTIVATE, so a click leaves the user's app in the foreground with its focus.

use std::cell::Cell;
use std::sync::Once;

use windows::core::{w, Result, HSTRING, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetWindowLongPtrW, IsWindowVisible, LoadCursorW,
    RegisterClassExW, SetCursor, SetLayeredWindowAttributes, SetWindowLongPtrW, SetWindowPos, SetWindowTextW,
    ShowWindow, CREATESTRUCTW, GWLP_USERDATA, HTCLIENT, HWND_TOPMOST, IDC_HAND, LWA_ALPHA, MA_NOACTIVATE,
    SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, WINDOW_EX_STYLE, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEACTIVATE,
    WM_MOUSEMOVE, WM_NCCREATE, WM_NCDESTROY, WM_NCHITTEST, WM_SETCURSOR, WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

use super::window::{self, Styles};
use super::{HitEvent, HitHandler};
use crate::pill::place::Rect;

const CLASS: PCWSTR = w!("RukooVoiceStopButton");
/// Not in the windows crate's WindowsAndMessaging module.
const WM_MOUSELEAVE: u32 = 0x02A3;
const EX_STYLE: u32 = WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0 | WS_EX_TOPMOST.0 | WS_EX_LAYERED.0;

/// Cells, because the handler may cause messages that re-enter the window procedure.
struct State {
    handler: HitHandler,
    pressed: Cell<bool>,
    tracking: Cell<bool>,
    reported: Cell<(bool, bool)>,
}

impl State {
    fn report(&self, hover: bool, pressed: bool) {
        if self.reported.replace((hover, pressed)) != (hover, pressed) {
            (self.handler)(HitEvent::Pointer { hover, pressed });
        }
    }
}

/// Owned by the event loop thread, like every window.
pub struct HitWindow {
    hwnd: HWND,
    rect: Cell<Option<Rect>>,
    excluded: Cell<Option<bool>>,
}

impl HitWindow {
    /// A hidden button window. `title` is what screen readers announce (`pill.stopButton`).
    pub fn create(title: &str, handler: HitHandler) -> Result<HitWindow> {
        register_class();
        let state = State { handler, pressed: Cell::default(), tracking: Cell::default(), reported: Cell::default() };
        let state = Box::into_raw(Box::new(state));
        unsafe {
            let instance = GetModuleHandleW(None)?;
            let (ex, title, module) = (WINDOW_EX_STYLE(EX_STYLE), HSTRING::from(title), Some(instance.into()));
            let hwnd = CreateWindowExW(ex, CLASS, &title, WS_POPUP, 0, 0, 1, 1, None, None, module, Some(state as _));
            // WM_NCCREATE never stored the state on a failure, so it is still ours to free.
            let hwnd = hwnd.inspect_err(|_| drop(Box::from_raw(state)))?;
            SetLayeredWindowAttributes(hwnd, COLORREF(0), 1, LWA_ALPHA)?;
            Ok(HitWindow { hwnd, rect: Cell::new(None), excluded: Cell::new(None) })
        }
    }
    pub fn styles(&self) -> Styles {
        window::styles_of(self.hwnd)
    }
    pub fn set_title(&self, title: &str) {
        let _ = unsafe { SetWindowTextW(self.hwnd, &HSTRING::from(title)) };
    }
    /// Over the button and above the pill: called right after every raise of the pill, so it sits directly
    /// above it in the topmost band.
    pub fn show_at(&self, r: Rect, raised: bool) {
        if !raised && self.rect.get() == Some(r) {
            return;
        }
        let flags = SWP_NOACTIVATE | SWP_SHOWWINDOW;
        if unsafe { SetWindowPos(self.hwnd, Some(HWND_TOPMOST), r.left, r.top, r.width(), r.height(), flags) }.is_ok() {
            self.rect.set(Some(r));
        }
    }
    pub fn set_capture_excluded(&self, excluded: bool) {
        if self.excluded.get() != Some(excluded) && window::set_capture_excluded(self.hwnd, excluded) {
            self.excluded.set(Some(excluded));
        }
    }
    pub fn hide(&self) {
        if self.rect.replace(None).is_some() {
            let _ = unsafe { ShowWindow(self.hwnd, SW_HIDE) };
        }
    }
    pub fn is_visible(&self) -> bool {
        unsafe { IsWindowVisible(self.hwnd).as_bool() }
    }
}

impl Drop for HitWindow {
    fn drop(&mut self) {
        let _ = unsafe { DestroyWindow(self.hwnd) };
    }
}

fn register_class() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| unsafe {
        let Ok(instance) = GetModuleHandleW(None) else { return };
        let class = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(proc),
            hInstance: instance.into(),
            hCursor: LoadCursorW(None, IDC_HAND).unwrap_or_default(),
            lpszClassName: CLASS,
            ..Default::default()
        };
        if RegisterClassExW(&class) == 0 {
            log::error!("pill: could not register the stop window class");
        }
    });
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    unsafe {
        if msg == WM_NCCREATE {
            let create = &*(lparam.0 as *const CREATESTRUCTW);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, create.lpCreateParams as isize);
            return DefWindowProcW(hwnd, msg, wparam, lparam);
        }
        let state = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut State;
        if msg == WM_NCDESTROY {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            if !state.is_null() {
                drop(Box::from_raw(state));
            }
            return DefWindowProcW(hwnd, msg, wparam, lparam);
        }
        let Some(state) = state.as_ref() else { return DefWindowProcW(hwnd, msg, wparam, lparam) };
        match msg {
            WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
            WM_NCHITTEST => LRESULT(HTCLIENT as isize),
            WM_SETCURSOR => {
                if let Ok(cursor) = LoadCursorW(None, IDC_HAND) {
                    SetCursor(Some(cursor));
                }
                LRESULT(1)
            }
            WM_MOUSEMOVE => {
                if !state.tracking.get() {
                    let size = std::mem::size_of::<TRACKMOUSEEVENT>() as u32;
                    let mut track =
                        TRACKMOUSEEVENT { cbSize: size, dwFlags: TME_LEAVE, hwndTrack: hwnd, dwHoverTime: 0 };
                    state.tracking.set(TrackMouseEvent(&mut track).is_ok());
                }
                state.report(true, state.pressed.get());
                LRESULT(0)
            }
            WM_MOUSELEAVE => {
                state.tracking.set(false);
                state.pressed.set(false);
                state.report(false, false);
                LRESULT(0)
            }
            WM_LBUTTONDOWN => {
                SetCapture(hwnd);
                state.pressed.set(true);
                state.report(true, true);
                LRESULT(0)
            }
            WM_LBUTTONUP => {
                // One click per press and release inside the button; a release without our press, or one
                // dragged off the button, is not a click.
                let was_pressed = state.pressed.replace(false);
                let _ = ReleaseCapture();
                // GET_X_LPARAM / GET_Y_LPARAM: signed, so a release left of or above the window reads as outside.
                let x = (lparam.0 & 0xffff) as u16 as i16 as i32;
                let y = ((lparam.0 >> 16) & 0xffff) as u16 as i16 as i32;
                let mut client = RECT::default();
                let inside = GetClientRect(hwnd, &mut client).is_ok()
                    && (client.left..client.right).contains(&x)
                    && (client.top..client.bottom).contains(&y);
                if was_pressed && inside {
                    (state.handler)(HitEvent::Click);
                }
                state.report(inside, false);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }
}
