//! The Accessibility grant and the focused element; [`prompt`] asks once a run, as each ask steals focus.

use crate::InputError;
use objc2_application_services::{
    kAXTrustedCheckOptionPrompt, AXError, AXIsProcessTrusted, AXIsProcessTrustedWithOptions, AXUIElement,
};
use objc2_core_foundation::{CFBoolean, CFDictionary, CFRetained, CFString, CFType};
use std::{ptr::NonNull, time::Duration};

/// How long a request may wait: the default 6 s of a hung app would delay the dictation's Cmd+C.
const REQUEST_TIMEOUT_SECONDS: f32 = 1.0;

pub fn is_trusted() -> bool {
    // The call only reads this process's TCC grant.
    unsafe { AXIsProcessTrusted() }
}

pub fn prompt() {
    let key = unsafe { kAXTrustedCheckOptionPrompt };
    let options = CFDictionary::<CFType, CFType>::from_slices(&[key.as_ref()], &[CFBoolean::new(true).as_ref()]);
    // The call takes the opaque dictionary, which this one is.
    let options: &CFDictionary = options.as_ref();
    // SAFETY: the dictionary holds the documented key with a `CFBoolean` value, and the call only reads it.
    let _ = unsafe { AXIsProcessTrustedWithOptions(Some(options)) };
}

pub(crate) fn check() -> Result<(), InputError> {
    is_trusted().then_some(()).ok_or(InputError::Accessibility)
}

fn copy_attribute(element: &AXUIElement, name: &str) -> (AXError, *const CFType) {
    let name = CFString::from_str(name);
    let mut value: *const CFType = std::ptr::null();
    // SAFETY: valid element and name; on success the copy rule hands the callers a +1 reference.
    let error = unsafe { element.copy_attribute_value(&name, NonNull::from(&mut value)) };
    (error, value)
}

fn attribute(element: &AXUIElement, name: &str) -> Option<CFRetained<CFType>> {
    let (error, value) = copy_attribute(element, name);
    if error != AXError::Success {
        return None;
    }
    // SAFETY: the copy rule gave Voice the +1 reference the pointer holds.
    NonNull::new(value.cast_mut()).map(|value| unsafe { CFRetained::from_raw(value) })
}

/// A text attribute (`AXRole`, `AXSelectedText`) of the element with the keyboard focus, in any app.
pub(crate) fn focused_text(name: &str) -> Option<String> {
    // SAFETY: it takes no arguments and always hands back a new element.
    let system_wide = unsafe { AXUIElement::new_system_wide() };
    // SAFETY: the element is valid; the timeout is a plain number of seconds.
    let _ = unsafe { system_wide.set_messaging_timeout(REQUEST_TIMEOUT_SECONDS) };
    let focused = attribute(&system_wide, "AXFocusedUIElement")?.downcast::<AXUIElement>().ok()?;
    attribute(&focused, name)?.downcast_ref::<CFString>().map(ToString::to_string)
}

/// Whether the app answers a request in time: a stuck main thread gives `kAXErrorCannotComplete`.
pub(crate) fn app_answers(pid: i32, timeout: Duration) -> bool {
    // SAFETY: any pid makes an element; one of a process that is gone just fails the request.
    let app = unsafe { AXUIElement::new_application(pid) };
    // SAFETY: the element is valid; the timeout is a plain number of seconds.
    let _ = unsafe { app.set_messaging_timeout(timeout.as_secs_f32()) };
    let (error, value) = copy_attribute(&app, "AXRole");
    if let Some(value) = NonNull::new(value.cast_mut()) {
        // SAFETY: the copy rule gave Voice the reference; dropping it releases it.
        drop(unsafe { CFRetained::from_raw(value) });
    }
    error != AXError::CannotComplete
}
