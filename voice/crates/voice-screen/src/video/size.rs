//! The video size rule (spec 1.2) lives in `voice_screen_files::caps::video_size`, so Linux CI tests it too.

/// A side rounded down to even, at least 2: captured frames are cropped to it, since H.264 and NV12 take no odd
/// sizes.
pub fn even(side: u32) -> u32 {
    (side & !1).max(2)
}
