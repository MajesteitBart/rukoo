//! The key that types a Command shortcut's letter in the current layout, as on Dvorak the ANSI V gives
//! another shortcut. Text Input Sources only answers on the main thread; else ANSI goes out.

use crate::strokes::{mac_key, Stroke};
use std::{ffi::c_void, sync::mpsc, time::Duration};

/// How long a chord waits for the main thread to read the layout before it falls back to ANSI.
const MAIN_THREAD_WAIT: Duration = Duration::from_millis(300);

/// `batch` with the ANSI V and C moved to the keys that give v and c with Command held.
pub(crate) fn shortcut_keys(batch: &[Stroke]) -> Vec<Stroke> {
    let has_letter =
        batch.iter().any(|s| matches!(s, Stroke::MacKey { code, .. } if *code == mac_key::V || *code == mac_key::C));
    if !has_letter {
        return batch.to_vec();
    }
    let layout = current_layout();
    let key_for = |code: u16, letter: char| match &layout {
        Some(layout) => pick(code, letter, |candidate| layout.command_char(candidate)),
        None => code,
    };
    let (v, c) = (key_for(mac_key::V, 'v'), key_for(mac_key::C, 'c'));
    let remap = |stroke: &Stroke| match *stroke {
        Stroke::MacKey { code, up } if code == mac_key::V => Stroke::MacKey { code: v, up },
        Stroke::MacKey { code, up } if code == mac_key::C => Stroke::MacKey { code: c, up },
        other => other,
    };
    batch.iter().map(remap).collect()
}

/// `ansi` if it gives `letter` with Command held, else the lowest main-block non-modifier key that does.
fn pick(ansi: u16, letter: char, command_char: impl Fn(u16) -> Option<char>) -> u16 {
    let gives = |code: u16| command_char(code).is_some_and(|c| c.to_ascii_lowercase() == letter);
    if gives(ansi) {
        return ansi;
    }
    (0..0x40).filter(|code| !(0x36..=0x3F).contains(code)).find(|code| gives(*code)).unwrap_or(ansi)
}

struct Layout {
    data: Vec<u8>,
    keyboard_type: u32,
}

impl Layout {
    /// What `code` types with Command held and nothing else, without dead keys.
    fn command_char(&self, code: u16) -> Option<char> {
        let mut dead_keys = 0u32;
        let mut length: usize = 0;
        let mut units = [0u16; 4];
        // SAFETY: `data` is a whole `uchr` resource, which it only reads; the out pointers live.
        let status = unsafe {
            UCKeyTranslate(
                self.data.as_ptr().cast(),
                code,
                0, // kUCKeyActionDown
                1, // (cmdKey >> 8) & 0xFF: Command alone
                self.keyboard_type,
                1, // 1 << kUCKeyTranslateNoDeadKeysBit
                &mut dead_keys,
                units.len(),
                &mut length,
                units.as_mut_ptr(),
            )
        };
        if status != 0 || length == 0 {
            return None;
        }
        let mut chars = char::decode_utf16(units[..length.min(units.len())].iter().copied());
        match (chars.next(), chars.next()) {
            (Some(Ok(c)), None) => Some(c),
            _ => None,
        }
    }
}

/// The current layout, read directly on the main thread, else through the main queue with a short wait.
fn current_layout() -> Option<Layout> {
    if objc2::MainThreadMarker::new().is_some() {
        return read_layout();
    }
    let (tx, rx) = mpsc::sync_channel::<Option<Layout>>(1);
    let context = Box::into_raw(Box::new(tx)).cast::<c_void>();
    extern "C" fn on_main(context: *mut c_void) {
        // SAFETY: `context` is the sender boxed below, handed over exactly once.
        let tx = unsafe { Box::from_raw(context.cast::<mpsc::SyncSender<Option<Layout>>>()) };
        let _ = tx.send(read_layout());
    }
    // SAFETY: the main queue outlives the process; `on_main` takes ownership of `context`.
    unsafe { dispatch_async_f(std::ptr::addr_of!(_dispatch_main_q).cast(), context, on_main) };
    rx.recv_timeout(MAIN_THREAD_WAIT).ok().flatten()
}

/// Copies the current keyboard layout's `uchr` data. Main thread only.
fn read_layout() -> Option<Layout> {
    // SAFETY: on the main thread; the +1 source is released after its property is copied.
    unsafe {
        let source = TISCopyCurrentKeyboardLayoutInputSource();
        if source.is_null() {
            return None;
        }
        let data = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
        let layout = if data.is_null() {
            None
        } else {
            let bytes = CFDataGetBytePtr(data);
            let len = CFDataGetLength(data);
            (!bytes.is_null() && len > 0).then(|| Layout {
                data: std::slice::from_raw_parts(bytes, len as usize).to_vec(),
                keyboard_type: u32::from(LMGetKbdType()),
            })
        };
        CFRelease(source);
        layout
    }
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    static kTISPropertyUnicodeKeyLayoutData: *const c_void;
    fn TISCopyCurrentKeyboardLayoutInputSource() -> *const c_void;
    fn TISGetInputSourceProperty(source: *const c_void, key: *const c_void) -> *const c_void;
    fn LMGetKbdType() -> u8;
    #[allow(clippy::too_many_arguments)]
    fn UCKeyTranslate(
        layout: *const c_void,
        virtual_key_code: u16,
        key_action: u16,
        modifier_key_state: u32,
        keyboard_type: u32,
        key_translate_options: u32,
        dead_key_state: *mut u32,
        max_string_length: usize,
        actual_string_length: *mut usize,
        unicode_string: *mut u16,
    ) -> i32;
}

extern "C" {
    fn CFDataGetBytePtr(data: *const c_void) -> *const u8;
    fn CFDataGetLength(data: *const c_void) -> isize;
    fn CFRelease(cf: *const c_void);
    static _dispatch_main_q: c_void;
    fn dispatch_async_f(queue: *const c_void, context: *mut c_void, work: extern "C" fn(*mut c_void));
}
