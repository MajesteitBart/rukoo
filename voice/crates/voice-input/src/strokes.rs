//! Keystroke sequences for the platform's key posting, built without touching the OS.

const VK_RETURN: u16 = 0x0D;
const VK_SHIFT: u16 = 0x10;
const VK_CONTROL: u16 = 0x11;
const VK_C: u16 = 0x43;
const VK_V: u16 = 0x56;

/// The macOS key codes the chords use, from `HIToolbox/Events.h`'s `kVK_...`.
#[cfg(target_os = "macos")]
pub(crate) mod mac_key {
    pub(crate) const COMMAND: u16 = 0x37;
    pub(crate) const SHIFT: u16 = 0x38;
    pub(crate) const OPTION: u16 = 0x3A;
    pub(crate) const CONTROL: u16 = 0x3B;
    pub(crate) const RETURN: u16 = 0x24;
    pub(crate) const V: u16 = 0x09; // kVK_ANSI_V
    pub(crate) const C: u16 = 0x08; // kVK_ANSI_C
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Stroke {
    /// A Windows virtual key.
    Key { vk: u16, up: bool },
    #[cfg(target_os = "macos")]
    MacKey { code: u16, up: bool },
    /// One UTF-16 code unit sent with `KEYEVENTF_UNICODE`, independent of the keyboard layout.
    Unicode { unit: u16, up: bool },
}

/// `modifier` held around a press of `key`. Plain VK_CONTROL is the left Ctrl key, as Ownkey sent it.
fn chord(stroke: fn(u16, bool) -> Stroke, modifier: u16, key: u16) -> Vec<Stroke> {
    vec![stroke(modifier, false), stroke(key, false), stroke(key, true), stroke(modifier, true)]
}

/// Ctrl+V, or Cmd+V on macOS.
pub(crate) fn paste() -> Vec<Stroke> {
    #[cfg(target_os = "macos")]
    let keys = chord(|code, up| Stroke::MacKey { code, up }, mac_key::COMMAND, mac_key::V);
    #[cfg(not(target_os = "macos"))]
    let keys = chord(|vk, up| Stroke::Key { vk, up }, VK_CONTROL, VK_V);
    keys
}

/// Ctrl+C, or Cmd+C on macOS.
pub(crate) fn copy() -> Vec<Stroke> {
    #[cfg(target_os = "macos")]
    let keys = chord(|code, up| Stroke::MacKey { code, up }, mac_key::COMMAND, mac_key::C);
    #[cfg(not(target_os = "macos"))]
    let keys = chord(|vk, up| Stroke::Key { vk, up }, VK_CONTROL, VK_C);
    keys
}

/// Shift+Return, macOS' newline in typed text.
#[cfg(target_os = "macos")]
pub(crate) fn newline() -> Vec<Stroke> {
    chord(|code, up| Stroke::MacKey { code, up }, mac_key::SHIFT, mac_key::RETURN)
}

/// One batch per character; a newline is Shift+Enter, unlike Ownkey, so a chat app doesn't send early.
pub(crate) fn typing(text: &str) -> Vec<Vec<Stroke>> {
    let mut batches = Vec::with_capacity(text.len());
    for (index, line) in text.replace("\r\n", "\n").split(['\r', '\n']).enumerate() {
        if index > 0 {
            batches.push(chord(|vk, up| Stroke::Key { vk, up }, VK_SHIFT, VK_RETURN));
        }
        // Other control characters aren't text a text box should receive.
        for c in line.chars().filter(|c| !c.is_control() || *c == '\t') {
            let mut buf = [0u16; 2];
            let units = c.encode_utf16(&mut buf);
            // All downs, then all ups: a surrogate pair is two units of one character.
            let downs = units.iter().map(|&unit| Stroke::Unicode { unit, up: false });
            batches.push(downs.chain(units.iter().map(|&unit| Stroke::Unicode { unit, up: true })).collect());
        }
    }
    batches
}

/// The key-ups that undo a batch inserted only partly, so a cut-off Cmd+V can't leave Command down.
pub(crate) fn release_after(inserted: &[Stroke]) -> Vec<Stroke> {
    let mut held: Vec<Stroke> = Vec::new();
    for stroke in inserted {
        match *stroke {
            Stroke::Key { vk, up: false } => held.push(Stroke::Key { vk, up: true }),
            #[cfg(target_os = "macos")]
            Stroke::MacKey { code, up: false } => held.push(Stroke::MacKey { code, up: true }),
            Stroke::Unicode { unit, up: false } => held.push(Stroke::Unicode { unit, up: true }),
            released => held.retain(|h| *h != released),
        }
    }
    held.reverse();
    held
}
