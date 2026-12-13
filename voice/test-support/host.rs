//! Timing checks that depend on the macOS CI host. Each test binary uses a different subset.
#![allow(dead_code)]

use std::io::Write;

pub fn log_skip(test: &str, reason: &str) {
    let Some(path) = std::env::var_os("RUKOO_VOICE_SKIP_LOG").filter(|p| !p.is_empty()) else {
        return;
    };
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        // A single write keeps reports from parallel tests on separate lines.
        let line = format!("{} {test}: {reason}\n", env!("CARGO_PKG_NAME"));
        let _ = file.write_all(line.as_bytes());
    }
}

pub fn skip_on_slow_host(test: &str) -> bool {
    let slow = cfg!(target_os = "macos")
        && std::env::var_os("RUKOO_VOICE_SLOW_HOST").is_some_and(|v| !v.is_empty());
    if slow {
        let reason =
            "RUKOO_VOICE_SLOW_HOST is set, this host stalls longer than its timing windows allow";
        eprintln!("skipped {test}: {reason}");
        log_skip(test, reason);
    }
    slow
}

#[cfg(target_os = "macos")]
pub fn live_label_skip_reason(factor: f64) -> Option<String> {
    let min = std::env::var("RUKOO_VOICE_TEST_MIN_REALTIME")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(2.0);
    (factor < min).then(|| {
        format!(
            "the speaker worker runs at {factor} times real time on this host, below the {min} that live labels need"
        )
    })
}
