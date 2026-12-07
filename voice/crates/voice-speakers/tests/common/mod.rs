//! Drives the real `rukoo-voice-speakers` binary over its stdin and stdout.

#![allow(dead_code)]

use base64::Engine as _;
use serde_json::Value;

pub const EXE: &str = env!("CARGO_BIN_EXE_rukoo-voice-speakers");
#[rustfmt::skip]
#[path = "../../../../test-support/worker.rs"]
pub mod worker;
pub use worker::Worker;

#[cfg(target_os = "macos")]
#[rustfmt::skip]
#[path = "../../../../test-support/host.rs"]
mod host;

#[cfg(target_os = "macos")]
pub fn too_slow_for_live_labels(test: &str, factor: f64) -> bool {
    let Some(reason) = host::live_label_skip_reason(factor) else {
        return false;
    };
    eprintln!("skipped the speed check of {test}: {reason}");
    host::log_skip(test, &format!("speed check skipped: {reason}"));
    true
}

pub fn probs(response: &Value) -> Vec<f32> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(response["probs"].as_str().expect("probs"))
        .expect("probs is base64");
    assert_eq!(bytes.len() % 4, 0);
    bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect()
}

pub fn assert_failure(response: &Value, kind: &str) {
    assert_eq!(response["ok"], Value::Bool(false), "{response}");
    assert_eq!(response["kind"], Value::String(kind.into()), "{response}");
    assert!(response["error"].as_str().is_some_and(|e| !e.is_empty()), "{response}");
}
