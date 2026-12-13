//! The Windows and macOS asset installers must pin the exact Nemotron model used by the app.

use std::fs;
use std::path::PathBuf;

fn voice_file(path: &str) -> String {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").join(path);
    fs::read_to_string(&file).unwrap_or_else(|error| panic!("read {}: {error}", file.display()))
}

#[path = "common/model_pin.rs"]
mod model_pin;

#[test]
fn the_assets_scripts_pin_one_immutable_nemotron_file() {
    let [windows, mac] = model_pin::installers();
    assert_eq!(windows, mac);
    let [url, size, sha] = windows;
    let suffix = url.strip_prefix("https://huggingface.co/nvidia/Nemotron-3-Diarization/resolve/").unwrap();
    let (revision, file) = suffix.split_once('/').unwrap();
    assert_eq!(file, "Nemotron-3-Diarization.q8_0.gguf");
    assert_eq!(revision.len(), 40);
    assert_eq!(sha.len(), 64);
    assert!(revision.bytes().chain(sha.bytes()).all(|b| b.is_ascii_hexdigit()));
    assert!(size.parse::<u64>().unwrap() > 0);
}

#[test]
fn the_tests_read_the_ami_files_the_manifest_pins() {
    let manifest: serde_json::Value = serde_json::from_str(&voice_file("fixtures/ami/manifest.json")).unwrap();
    let names: Vec<&str> =
        manifest["files"].as_array().unwrap().iter().map(|file| file["name"].as_str().unwrap()).collect();
    assert!(names.contains(&"ami_en2002d_2132.wav"), "{names:?}");
    // The excerpt is 60 s of 16 kHz mono 16-bit audio after the canonical 44-byte header, which
    // tests/runtime.rs relies on.
    let wav = &manifest["files"][names.iter().position(|name| *name == "ami_en2002d_2132.wav").unwrap()];
    assert_eq!(wav["size"], serde_json::json!(44 + 60 * 16_000 * 2));
}
