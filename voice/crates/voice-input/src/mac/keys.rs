//! Reads the HID keyboard without Input Monitoring. Some Macs report a right-hand modifier at the left
//! code and only CGEventSourceFlagsState's device bits tell the side; a posted chord can clear them
//! mid-hold (macOS 27.2, Magic Keyboard), so a side is remembered until both codes are up.

use crate::{strokes::mac_key, InputError, Key};
use objc2_core_graphics::{CGEventSource, CGEventSourceStateID, CGEventType};
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

/// Right-hand keys last seen down by device bit; shared so every reader thread gets the same answer.
static REMEMBERED: AtomicU64 = AtomicU64::new(0);

/// A pair's left-hand code, its device bits (IOKit's `NX_DEVICELALTKEYMASK` and neighbours) and its bit.
struct Pair {
    key: Key,
    left_code: u16,
    left: u64,
    right: u64,
    remembered: u64,
}

const PAIRS: [Pair; 4] = [
    Pair { key: Key::RightCommand, left_code: mac_key::COMMAND, left: 0x08, right: 0x10, remembered: 1 << 0 },
    Pair { key: Key::RightAlt, left_code: mac_key::OPTION, left: 0x20, right: 0x40, remembered: 1 << 1 },
    Pair { key: Key::RightCtrl, left_code: mac_key::CONTROL, left: 0x01, right: 0x2000, remembered: 1 << 2 },
    Pair { key: Key::RightShift, left_code: mac_key::SHIFT, left: 0x02, right: 0x04, remembered: 1 << 3 },
];

/// Whether the right-hand key is down (its code or device bit), and whether to remember it. While
/// `remembered` and the flags lack both bits, a chord wiped them and the shared left code decides; a
/// real key event writes them again. Known limit: a left key held past the right key's release then
/// keeps the right key down until the left key's own event or release.
fn right_down(pair: &Pair, right_code: bool, left_code: bool, flags: u64, remembered: bool) -> (bool, bool) {
    let right_bit = flags & pair.right != 0;
    if flags & (pair.left | pair.right) != 0 {
        (right_code || right_bit, right_bit)
    } else if remembered {
        (right_code || left_code, right_code || left_code)
    } else {
        (right_code, false)
    }
}

pub(crate) fn key_state() -> Result<fn(Key) -> bool, InputError> {
    Ok(is_key_down)
}

pub fn is_key_down(key: Key) -> bool {
    let Some(own_code) = key.mac_code() else {
        return false;
    };
    let Some(pair) = PAIRS.iter().find(|pair| pair.key == key) else {
        return read(own_code);
    };
    let (right_code, left_code, flags) = (read(own_code), read(pair.left_code), flags());
    // One read, one decision and one settle, so two readers can't decide from one memory and store another.
    let mut word = REMEMBERED.load(SeqCst);
    loop {
        let (right, remember) = right_down(pair, right_code, left_code, flags, word & pair.remembered != 0);
        let next = if remember { word | pair.remembered } else { word & !pair.remembered };
        if next == word {
            return right;
        }
        match REMEMBERED.compare_exchange(word, next, SeqCst, SeqCst) {
            Ok(_) => return right,
            Err(now) => word = now,
        }
    }
}

/// For a lost key-up (lock, sleep): a released key reads up at once, a held one is remembered again.
pub(crate) fn forget_held_modifiers() {
    REMEMBERED.store(0, SeqCst);
}

/// The HID system state needs no grant and works from any thread.
fn read(code: u16) -> bool {
    CGEventSource::key_state(CGEventSourceStateID::HIDSystemState, code)
}

fn flags() -> u64 {
    CGEventSource::flags_state(CGEventSourceStateID::HIDSystemState).bits()
}

/// When Voice last posted a key-down, and the user's newest one before it, which it hides in the HID state.
static OWN: Mutex<Option<(Instant, Option<Instant>)>> = Mutex::new(None);

/// How far apart Voice's own post and the HID state's newest key-down can be and still be one event.
const OWN_KEY_MARGIN: Duration = Duration::from_millis(25);

/// Notes a key-down Voice is about to post, so [`since_key_down`] can tell it from the user's.
pub(crate) fn note_own_key_down() {
    let user_before = since_key_down().and_then(|since| Instant::now().checked_sub(since));
    *OWN.lock().unwrap_or_else(PoisonError::into_inner) = Some((Instant::now(), user_before));
}

/// The HID state keeps only the newest key-down; when that is Voice's own, the user's is the one before.
/// `CGEventSourceSecondsSinceLastEventType` should need no grant; unchecked at a real keyboard.
pub(crate) fn since_key_down() -> Option<Duration> {
    let seconds =
        CGEventSource::seconds_since_last_event_type(CGEventSourceStateID::HIDSystemState, CGEventType::KeyDown);
    let since = Duration::try_from_secs_f64(seconds).ok()?;
    let own = OWN
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_ref()
        .map(|(posted, user_before)| (posted.elapsed(), user_before.map(|at| at.elapsed())));
    match own {
        Some((posted, user_before)) if since.abs_diff(posted) <= OWN_KEY_MARGIN => user_before,
        _ => Some(since),
    }
}
