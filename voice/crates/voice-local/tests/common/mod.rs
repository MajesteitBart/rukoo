//! Drives the real `rukoo-voice-local` binary over its stdin and stdout.

#![allow(dead_code)]

use std::{fs, path::Path, time::SystemTime};

pub const EXE: &str = env!("CARGO_BIN_EXE_rukoo-voice-local");
#[rustfmt::skip]
#[path = "../../../../test-support/worker.rs"]
pub mod worker;
pub use worker::Worker;

pub fn listing(dir: &Path) -> Vec<(String, u64, SystemTime)> {
    let meta = fs::metadata(dir).unwrap();
    let mut entries = vec![(".".to_owned(), 0, meta.modified().unwrap())];
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let meta = entry.metadata().unwrap();
        entries.push((entry.file_name().to_string_lossy().into_owned(), meta.len(), meta.modified().unwrap()));
    }
    entries.sort();
    entries
}
