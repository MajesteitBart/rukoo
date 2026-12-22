//! The screen folder of a meeting (`voice/RECORDING.md`, "The screen folder"): `rukoo-voice-screen` writes it, the app,
//! the pipeline and bucket sync read it. Platform-neutral, except the fragmented MP4 writer (`fmp4`) macOS adds.

pub mod caps;
pub mod clock;
pub mod control;
#[cfg(any(test, target_os = "macos"))]
pub mod fmp4;
mod follow;
pub mod frames;
pub mod gate;
pub mod history;
pub mod journal;
pub mod media;
pub mod monitors;
pub mod mp4;
pub mod paths;
pub mod policy;
pub mod screenfile;
pub mod timeline;

#[cfg(test)]
#[rustfmt::skip]
#[path = "../../../test-support/tempdir.rs"]
mod testdir;
