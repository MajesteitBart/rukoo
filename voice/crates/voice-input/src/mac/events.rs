//! Posts keys from a private event source. Keep the BeforeKeys wait for held modifiers: only
//! Key::can_copy_while_held permits capturing a selection on press.

use crate::clipboard::{Keyboard, TYPE_PACE};
use crate::strokes::{self, mac_key, Stroke};
use crate::InputError;
use objc2_core_foundation::CFRetained;
use objc2_core_graphics::{CGEvent, CGEventFlags, CGEventSource, CGEventSourceStateID, CGEventTapLocation, CGKeyCode};
use std::thread;

/// The harmless key code a Unicode event carries; the text rides in its Unicode string.
const UNICODE_KEY: u16 = 0;
/// UTF-16 units per Unicode event: at most 20 are kept, and some apps insert only a long one's first few.
const UNICODE_CHUNK: usize = 8;

struct KeyEvent {
    code: u16,
    down: bool,
    flags: CGEventFlags,
    text: Option<String>,
}

/// The events for `batch` with stroke indexes, flagged only with the batch's own modifiers: Cmd+V stays.
fn events(batch: &[Stroke]) -> Vec<(usize, KeyEvent)> {
    let mut held = CGEventFlags::empty();
    let mut events = Vec::with_capacity(batch.len());
    for (index, stroke) in batch.iter().enumerate() {
        let event = match *stroke {
            Stroke::MacKey { code, up } => {
                let mask = match code {
                    mac_key::COMMAND => CGEventFlags::MaskCommand,
                    mac_key::SHIFT => CGEventFlags::MaskShift,
                    mac_key::CONTROL => CGEventFlags::MaskControl,
                    mac_key::OPTION => CGEventFlags::MaskAlternate,
                    _ => CGEventFlags::empty(),
                };
                held.set(mask, !up);
                KeyEvent { code, down: !up, flags: held, text: None }
            }
            Stroke::Unicode { unit, up } => {
                KeyEvent { code: UNICODE_KEY, down: !up, flags: held, text: Some(String::from_utf16_lossy(&[unit])) }
            }
            // A Windows virtual key means nothing to macOS, and nothing here builds one.
            Stroke::Key { .. } => continue,
        };
        events.push((index, event));
    }
    events
}

/// The key-ups for what a batch cut off before stroke `failed` holds, so Command can't stay down.
fn cut_off(batch: &[Stroke], failed: usize) -> Vec<KeyEvent> {
    let sent = &batch[..failed];
    let mut whole = sent.to_vec();
    whole.extend(strokes::release_after(sent));
    events(&whole).into_iter().skip(events(sent).len()).map(|(_, event)| event).collect()
}

enum Typed {
    Text(String),
    Newline,
}

/// Chunks that never split a surrogate pair, newlines as Shift+Return, control characters dropped.
fn typing(text: &str) -> Vec<Typed> {
    let mut batches = Vec::new();
    for (index, line) in text.replace("\r\n", "\n").split(['\r', '\n']).enumerate() {
        if index > 0 {
            batches.push(Typed::Newline);
        }
        let (mut chunk, mut units) = (String::new(), 0);
        for c in line.chars().filter(|c| !c.is_control() || *c == '\t') {
            if units > 0 && units + c.len_utf16() > UNICODE_CHUNK {
                batches.push(Typed::Text(std::mem::take(&mut chunk)));
                units = 0;
            }
            chunk.push(c);
            units += c.len_utf16();
        }
        if units > 0 {
            batches.push(Typed::Text(chunk));
        }
    }
    batches
}

pub(crate) fn type_text(text: &str, keyboard: &mut impl Keyboard) -> Result<(), InputError> {
    for batch in typing(text) {
        match batch {
            Typed::Text(chunk) => keyboard.send_text(&chunk)?,
            Typed::Newline => keyboard.send(&strokes::newline())?,
        }
        thread::sleep(TYPE_PACE);
    }
    Ok(())
}

pub(crate) struct Keys;

impl Keyboard for Keys {
    fn send(&mut self, batch: &[Stroke]) -> Result<(), InputError> {
        // Cmd+V and Cmd+C on the keys that give v and c with Command held in this layout.
        let batch = &super::layout::shortcut_keys(batch);
        let source = private_source()?;
        for (index, event) in events(batch) {
            if let Err(err) = post(&source, &event) {
                for undo in cut_off(batch, index) {
                    let _ = post(&source, &undo);
                }
                return Err(err);
            }
        }
        Ok(())
    }
    fn send_text(&mut self, text: &str) -> Result<(), InputError> {
        let source = private_source()?;
        // Apps read the text from the down event; the up keeps their key state honest.
        for down in [true, false] {
            let event =
                KeyEvent { code: UNICODE_KEY, down, flags: CGEventFlags::empty(), text: Some(text.to_string()) };
            post(&source, &event)?;
        }
        Ok(())
    }
}

/// Voice's own key state, empty at the start, rather than the session's.
fn private_source() -> Result<CFRetained<CGEventSource>, InputError> {
    CGEventSource::new(CGEventSourceStateID::Private)
        .ok_or_else(|| InputError::System("macOS refused to create a keyboard event source.".into()))
}

/// At the HID level, where the session's own keys arrive.
fn post(source: &CGEventSource, event: &KeyEvent) -> Result<(), InputError> {
    let cg = CGEvent::new_keyboard_event(Some(source), event.code as CGKeyCode, event.down)
        .ok_or_else(|| InputError::System("macOS refused to create a keyboard event.".into()))?;
    CGEvent::set_flags(Some(&cg), event.flags);
    if let Some(text) = &event.text {
        let units: Vec<u16> = text.encode_utf16().collect();
        // SAFETY: the units live for the call, which is all macOS copies.
        unsafe { CGEvent::keyboard_set_unicode_string(Some(&cg), units.len() as _, units.as_ptr()) };
    }
    if event.down {
        super::keys::note_own_key_down();
    }
    CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&cg));
    Ok(())
}
