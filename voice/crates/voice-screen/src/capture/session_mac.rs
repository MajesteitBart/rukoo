//! Whether the macOS session is locked: the screen shows the lock screen then, so the screen process stops
//! capturing and writes `lock`, and on `unlock` it starts a new capture session. Unlike Windows there is no second
//! desktop to tell apart.

use std::ptr::NonNull;

use objc2_core_foundation::{CFBoolean, CFDictionary, CFRetained, CFString};

extern "C" {
    /// The session's attributes, retained, or null outside a GUI session.
    fn CGSessionCopyCurrentDictionary() -> *mut CFDictionary;
}

pub fn locked() -> bool {
    // SAFETY: the call returns a retained dictionary or null, never a borrowed one.
    let Some(dict) = NonNull::new(unsafe { CGSessionCopyCurrentDictionary() }) else { return false };
    // SAFETY: the dictionary came back with a reference of its own, which this drops, and stores the flag, when it
    // is there, as a CFBoolean.
    let dict = unsafe { CFRetained::from_raw(dict) };
    let dict: &CFDictionary<CFString, CFBoolean> = unsafe { &*(&*dict as *const CFDictionary as *const _) };
    dict.get(&CFString::from_static_str("CGSSessionScreenIsLocked")).is_some_and(|flag| flag.value())
}
