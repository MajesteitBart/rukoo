//! The speaker worker must exit when its parent is killed.

#![cfg(target_os = "macos")]

const EXE: &str = env!("CARGO_BIN_EXE_rukoo-voice-speakers");
include!("../../../test-support/worker-parent.rs");
