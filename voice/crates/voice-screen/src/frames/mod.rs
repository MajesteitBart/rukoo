//! Frames: a small luma thumbnail of each captured frame decides with `voice_screen_files::frames::Saver`
//! which to keep; a kept frame becomes a JPEG and the text the platform reads on it (`worker`).

pub mod upscale;
pub mod worker;

#[cfg(windows)]
pub mod jpeg;
#[cfg(windows)]
pub mod ocr;
#[cfg(windows)]
pub mod thumb;

#[cfg(target_os = "macos")]
pub mod cgimage;
#[cfg(target_os = "macos")]
pub mod jpeg_mac;
#[cfg(target_os = "macos")]
pub mod ocr_vision;
#[cfg(target_os = "macos")]
pub mod thumb_mac;

/// The macOS JPEG code under the Windows module's name, so callers (and the crash tests) name one module.
#[cfg(target_os = "macos")]
pub use self::jpeg_mac as jpeg;
/// Every language this computer's text reader reads, as BCP-47 tags.
#[cfg(windows)]
pub use self::ocr::languages;
#[cfg(target_os = "macos")]
pub use self::ocr_vision::languages;

/// BT.601 luma from BGRA, as the Windows thumbnail's GPU path mixes it.
pub fn luma_of(b: u8, g: u8, r: u8) -> u8 {
    ((u32::from(b) * 29 + u32::from(g) * 150 + u32::from(r) * 77) >> 8) as u8
}
