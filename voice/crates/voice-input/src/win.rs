//! The Windows backend: key state, SendInput, the clipboard and the focus.

use std::time::{Duration, Instant};
use std::{mem::size_of, thread};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND, LPARAM, WPARAM};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardFormatNameW,
    GetClipboardSequenceNumber, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId,
    IsWindow, SendMessageTimeoutW, GUITHREADINFO, HWND_MESSAGE, SMTO_ABORTIFHUNG, SMTO_BLOCK, WINDOW_EX_STYLE,
    WINDOW_STYLE, WM_NULL,
};

pub use crate::clipboard::wait_for_restore as wait_for_clipboard_restore;
use crate::clipboard::{self, BeforeKeys, Clipboard, Guarded, Keyboard};
use crate::strokes::{release_after, Stroke};
use crate::target::{classify, TextTarget};
use crate::{InputError, Key};

/// pyperclip, which Ownkey used, retried OpenClipboard every 10 ms for 0.5 s.
const OPEN_TIMEOUT: Duration = Duration::from_millis(500);
const OPEN_RETRY: Duration = Duration::from_millis(10);
const CF_UNICODETEXT: u32 = 13;

pub(crate) fn key_state() -> Result<fn(Key) -> bool, InputError> {
    Ok(is_key_down)
}

/// Only the high bit, "down right now", counts: the low bit is shared with every caller and unreliable.
pub fn is_key_down(key: Key) -> bool {
    key.vk().is_some_and(|vk| unsafe { GetAsyncKeyState(i32::from(vk)) } as u16 & 0x8000 != 0)
}

pub(crate) fn type_text(text: &str, before: BeforeKeys) -> Result<(), InputError> {
    clipboard::type_text(text, &mut Guarded { keyboard: SendKeys, before })
}

pub(crate) fn paste_text(text: &str, before: BeforeKeys) -> Result<(), InputError> {
    clipboard::paste(text, WinClipboard, Guarded { keyboard: SendKeys, before }, || {
        // Ctrl+V went to the foreground window, which reads the clipboard.
        let hwnd = unsafe { GetForegroundWindow() }.0 as isize;
        move |timeout| answers(hwnd, timeout)
    })
}

pub(crate) fn capture_selection(timeout: Duration, before: BeforeKeys) -> Result<Option<String>, InputError> {
    clipboard::capture(WinClipboard, Guarded { keyboard: SendKeys, before }, timeout)
}

/// Whether the window Ctrl+V went to is gone or answers WM_NULL in time; a hung one keeps the dictation.
fn answers(hwnd: isize, timeout: Duration) -> bool {
    let window = HWND(hwnd as *mut core::ffi::c_void);
    if hwnd == 0 || !unsafe { IsWindow(Some(window)) }.as_bool() {
        return true;
    }
    let millis = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX);
    let (flags, mut result) = (SMTO_ABORTIFHUNG | SMTO_BLOCK, 0usize);
    unsafe { SendMessageTimeoutW(window, WM_NULL, WPARAM(0), LPARAM(0), flags, millis, Some(&mut result)) }.0 != 0
}

pub fn copy_hidden(text: &str) -> Result<(), InputError> {
    // After a pending paste restore, which would otherwise put the user's old clipboard back over it.
    let _turn = clipboard::enter();
    WinClipboard.set_text(text).map(|_| ())
}

pub fn clear_if(text: &str) -> Result<bool, InputError> {
    let _turn = clipboard::enter();
    // Read and emptied while the clipboard is open, so nobody's copy can come between the two.
    let _open = open()?;
    let holds = read_global(CF_UNICODETEXT).is_some_and(|data| utf16_text(&data) == text);
    if holds {
        unsafe { EmptyClipboard() }.map_err(clipboard_error)?;
    }
    Ok(holds)
}

pub fn text_target() -> TextTarget {
    let foreground = unsafe { GetForegroundWindow() };
    if foreground.is_invalid() {
        return TextTarget::Unknown;
    }
    let thread_id = unsafe { GetWindowThreadProcessId(foreground, None) };
    let mut gui = GUITHREADINFO { cbSize: size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    if thread_id == 0 || unsafe { GetGUIThreadInfo(thread_id, &mut gui) }.is_err() {
        return classify(None, false);
    }
    let focused = if gui.hwndFocus.is_invalid() { foreground } else { gui.hwndFocus };
    let mut buf = [0u16; 256];
    let len = unsafe { GetClassNameW(focused, &mut buf) };
    classify(Some(&String::from_utf16_lossy(&buf[..len.max(0) as usize])), !gui.hwndCaret.is_invalid())
}

struct SendKeys;

impl Keyboard for SendKeys {
    fn send(&mut self, batch: &[Stroke]) -> Result<(), InputError> {
        let inputs: Vec<INPUT> = batch.iter().map(to_input).collect();
        let inserted = unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) } as usize;
        if inserted >= inputs.len() {
            return Ok(());
        }
        // UIPI cuts input into an app that runs as administrator short; release what went down.
        let release: Vec<INPUT> = release_after(&batch[..inserted]).iter().map(to_input).collect();
        if !release.is_empty() {
            unsafe { SendInput(&release, size_of::<INPUT>() as i32) };
        }
        Err(InputError::Blocked)
    }
}

fn to_input(stroke: &Stroke) -> INPUT {
    let (vk, scan, kind, up) = match *stroke {
        // Ownkey's keyboard library sent the scan code too; some apps look only at it.
        Stroke::Key { vk, up } => (vk, unsafe { MapVirtualKeyW(u32::from(vk), MAPVK_VK_TO_VSC) } as u16, 0, up),
        Stroke::Unicode { unit, up } => (0, unit, KEYEVENTF_UNICODE.0, up),
    };
    let flags = KEYBD_EVENT_FLAGS(kind) | if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) };
    let ki = KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 };
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki } }
}

/// The clipboard, open on this thread until dropped.
struct Open(HWND);

fn open() -> Result<Open, InputError> {
    // SetClipboardData may fail without an owner; this one lives only while the clipboard is open.
    let owner = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("STATIC"),
            PCWSTR::null(),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            None,
            None,
        )
    }
    .map_err(clipboard_error)?;
    let deadline = Instant::now() + OPEN_TIMEOUT;
    while unsafe { OpenClipboard(Some(owner)) }.is_err() {
        if Instant::now() >= deadline {
            let _ = unsafe { DestroyWindow(owner) };
            return Err(InputError::ClipboardBusy);
        }
        thread::sleep(OPEN_RETRY);
    }
    Ok(Open(owner))
}

impl Drop for Open {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
            let _ = DestroyWindow(self.0);
        }
    }
}

struct WinClipboard;

impl Clipboard for WinClipboard {
    type Snapshot = Vec<(u32, Vec<u8>)>;
    fn sequence(&self) -> u32 {
        unsafe { GetClipboardSequenceNumber() }
    }
    fn snapshot(&mut self) -> Result<Self::Snapshot, InputError> {
        let _open = open()?;
        let mut formats = Vec::new();
        let mut id = unsafe { EnumClipboardFormats(0) };
        while id != 0 {
            // A format its owner fails to render is left out rather than failing the whole paste.
            if holds_hglobal(id) && !is_process_bound(id) {
                formats.extend(read_global(id).map(|data| (id, data)));
            }
            id = unsafe { EnumClipboardFormats(id) };
        }
        Ok(formats)
    }
    fn set_text(&mut self, text: &str) -> Result<u32, InputError> {
        let data: Vec<u8> = text.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
        let _open = open()?;
        unsafe { EmptyClipboard() }.map_err(clipboard_error)?;
        put(CF_UNICODETEXT, &data)?;
        hide_from_history()?;
        Ok(self.sequence())
    }
    fn text(&mut self) -> Result<(Option<String>, u32), InputError> {
        let _open = open()?;
        let data = read_global(CF_UNICODETEXT);
        Ok((data.map(|data| utf16_text(&data)), self.sequence()))
    }
    fn restore(&mut self, snapshot: &Self::Snapshot, expected: Option<u32>) -> Result<bool, InputError> {
        let _open = open()?;
        // Nobody can copy while the clipboard is open, so a copy made while Open retried shows here.
        if expected.is_some_and(|expected| expected != self.sequence()) {
            return Ok(false);
        }
        unsafe { EmptyClipboard() }.map_err(clipboard_error)?;
        if snapshot.is_empty() {
            return Ok(true);
        }
        // Every format is put back; the first failure is the one reported.
        let mut result = Ok(());
        for (id, data) in snapshot {
            result = result.and(put(*id, data));
        }
        // The user's own content going back isn't a new copy for clipboard history.
        hide_from_history()?;
        result.map(|()| true)
    }
}

/// Not a GDI handle (CF_BITMAP, CF_PALETTE, CF_*METAFILE*, CF_OWNERDISPLAY, CF_DSP*) or private format.
fn holds_hglobal(id: u32) -> bool {
    !matches!(id, 2 | 3 | 9 | 14 | 0x80 | 0x82 | 0x83 | 0x8E | 0x200..=0x3FF)
}

/// Formats OLE ties to the copying process: put back after it's gone, they point OLE at a dead window.
fn is_process_bound(id: u32) -> bool {
    let mut buf = [0u16; 256];
    let len = unsafe { GetClipboardFormatNameW(id, &mut buf) };
    len > 0 && matches!(String::from_utf16_lossy(&buf[..len as usize]).as_str(), "DataObject" | "Ole Private Data")
}

/// The text of a `CF_UNICODETEXT` block, up to the terminating zero: GlobalSize can round up.
fn utf16_text(data: &[u8]) -> String {
    let units: Vec<u16> =
        data.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).take_while(|&unit| unit != 0).collect();
    String::from_utf16_lossy(&units)
}

fn read_global(id: u32) -> Option<Vec<u8>> {
    let handle = unsafe { GetClipboardData(id) }.ok().filter(|handle| !handle.is_invalid())?;
    let global = HGLOBAL(handle.0);
    unsafe {
        let size = GlobalSize(global);
        let ptr = GlobalLock(global) as *const u8;
        if ptr.is_null() {
            return None;
        }
        let data = std::slice::from_raw_parts(ptr, size).to_vec();
        let _ = GlobalUnlock(global);
        Some(data)
    }
}

/// Puts one format on the open clipboard, which owns the memory once it takes it.
fn put(id: u32, data: &[u8]) -> Result<(), InputError> {
    unsafe {
        // A zero-size moveable block can't be locked, so allocate at least one zeroed byte.
        let global = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, data.len().max(1)).map_err(clipboard_error)?;
        let ptr = GlobalLock(global) as *mut u8;
        if ptr.is_null() {
            let err = windows::core::Error::from_thread();
            let _ = GlobalFree(Some(global));
            return Err(clipboard_error(err));
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len());
        let _ = GlobalUnlock(global);
        SetClipboardData(id, Some(HANDLE(global.0))).map(|_| ()).map_err(|err| {
            let _ = GlobalFree(Some(global));
            clipboard_error(err)
        })
    }
}

fn hide_from_history() -> Result<(), InputError> {
    let id = unsafe { RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing")) };
    if id == 0 {
        return Err(clipboard_error(windows::core::Error::from_thread()));
    }
    put(id, &0u32.to_le_bytes())
}

fn clipboard_error(err: windows::core::Error) -> InputError {
    InputError::Clipboard(err.message())
}
