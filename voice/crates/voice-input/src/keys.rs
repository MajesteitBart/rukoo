//! The hotkeys Voice offers, named as in Ownkey's config.

use std::fmt;

/// A key that can start dictation or a rewrite, named by Ownkey's config strings so its config imports.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Key {
    /// Also AltGr on international layouts, and Right Option on a Mac.
    RightAlt,
    /// A Mac keyboard's right Command key: in no key list elsewhere, so nothing parses to or reads it.
    RightCommand,
    RightCtrl,
    RightShift,
    F13,
    F14,
    F15,
    Pause,
    ScrollLock,
}

impl Key {
    /// Every offered key, in Ownkey's order; all are polled, so a Settings change needs no new poller.
    #[cfg(not(target_os = "macos"))]
    pub const ALL: [Key; 8] =
        [Key::RightAlt, Key::RightCtrl, Key::RightShift, Key::F13, Key::F14, Key::F15, Key::Pause, Key::ScrollLock];
    /// Ownkey's keys and Right Command, so a config copied from Windows keeps working on a Mac.
    #[cfg(target_os = "macos")]
    pub const ALL: [Key; 9] = [
        Key::RightAlt,
        Key::RightCommand,
        Key::RightCtrl,
        Key::RightShift,
        Key::F13,
        Key::F14,
        Key::F15,
        Key::Pause,
        Key::ScrollLock,
    ];

    fn codes(self) -> (&'static str, Option<u16>, Option<u16>) {
        match self {
            Key::RightAlt => ("right alt", Some(0xA5), Some(0x3D)), // VK_RMENU, kVK_RightOption
            Key::RightCommand => ("right command", None, Some(0x36)), // kVK_RightCommand
            Key::RightCtrl => ("right ctrl", Some(0xA3), Some(0x3E)), // VK_RCONTROL, kVK_RightControl
            Key::RightShift => ("right shift", Some(0xA1), Some(0x3C)), // VK_RSHIFT, kVK_RightShift
            Key::F13 => ("f13", Some(0x7C), Some(0x69)),
            Key::F14 => ("f14", Some(0x7D), Some(0x6B)),
            Key::F15 => ("f15", Some(0x7E), Some(0x71)),
            Key::Pause => ("pause", Some(0x13), None),
            Key::ScrollLock => ("scroll lock", Some(0x91), None),
        }
    }
    pub fn name(self) -> &'static str {
        self.codes().0
    }
    /// Ignores surrounding whitespace and case, as Ownkey's `sanitize_hotkey` did.
    pub fn parse(name: &str) -> Option<Key> {
        let name = name.trim().to_lowercase();
        Key::ALL.into_iter().find(|key| key.name() == name)
    }
    pub fn vk(self) -> Option<u16> {
        self.codes().1
    }
    /// The key's own code; the macOS backend also reads the flags, as some Macs report the left code.
    pub fn mac_code(self) -> Option<u16> {
        self.codes().2
    }
    /// Whether Ctrl+C (Cmd+C on a Mac) stays itself while this key is held, for a capture at press.
    pub fn can_copy_while_held(self) -> bool {
        if cfg!(target_os = "macos") {
            matches!(self, Key::RightCommand | Key::F13 | Key::F14 | Key::F15 | Key::Pause | Key::ScrollLock)
        } else {
            !matches!(self, Key::RightAlt | Key::RightShift)
        }
    }
}

impl fmt::Display for Key {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}
