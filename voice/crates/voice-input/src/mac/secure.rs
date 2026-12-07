//! Secure Event Input, macOS' counterpart of UIPI: while a password field or Terminal's Secure
//! Keyboard Entry is active, macOS drops synthetic keys to other apps. Reading it needs no grant.

use crate::InputError;

// Carbon's `Boolean` is an `unsigned char`, not C's `_Bool`.
#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn IsSecureEventInputEnabled() -> u8;
}

pub(crate) fn check() -> Result<(), InputError> {
    // The call only reads a process-wide flag, so it is safe from any thread.
    (unsafe { IsSecureEventInputEnabled() } == 0).then_some(()).ok_or(InputError::Blocked)
}
