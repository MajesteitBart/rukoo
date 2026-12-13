//! The calls this crate hasn't implemented on Linux. Every one says so instead of failing silently.

use crate::{clipboard::BeforeKeys, InputError, Key, TextTarget};
use std::time::Duration;

/// Functions whose arguments are ignored and that return [`InputError::Unsupported`].
macro_rules! unsupported {
    ($($vis:vis fn $name:ident($($ty:ty),*) -> $ok:ty;)*) => {
        $($vis fn $name($(_: $ty),*) -> Result<$ok, InputError> {
            Err(InputError::Unsupported)
        })*
    };
}

unsupported! {
    pub(crate) fn key_state() -> fn(Key) -> bool;
    pub(crate) fn type_text(&str, BeforeKeys) -> ();
    pub(crate) fn paste_text(&str, BeforeKeys) -> ();
    pub(crate) fn capture_selection(Duration, BeforeKeys) -> Option<String>;
    pub fn copy_hidden(&str) -> ();
    pub fn clear_if(&str) -> bool;
}

pub fn is_key_down(_key: Key) -> bool {
    false
}

pub fn wait_for_clipboard_restore() {}

pub fn text_target() -> TextTarget {
    TextTarget::Unknown
}
