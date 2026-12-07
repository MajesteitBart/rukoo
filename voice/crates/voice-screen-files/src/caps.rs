//! What `rukoo-voice-screen probe` prints, and the video size rule.

use serde::{Deserialize, Serialize};

use crate::monitors::MonitorInfo;

/// A Media Foundation H.264 encoder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderInfo {
    pub name: String,
    pub hardware: bool,
    pub vendor: Option<String>,
}

/// What this computer can record. `ocr` holds the OCR languages as BCP-47 tags.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub version: u32,
    pub capture: bool,
    /// The Screen Recording grant, macOS only; without it the screen process refuses to start (exit code 5).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen_recording: Option<bool>,
    pub encoders: Vec<EncoderInfo>,
    pub hardware_encoder: Option<EncoderInfo>,
    pub ocr: Vec<String>,
    pub monitors: Vec<MonitorInfo>,
}

/// The longest side the encoder takes (NVENC on Pascal).
pub const MAX_VIDEO_SIDE: u32 = 4096;
/// The most 16 x 16 macroblocks in a frame at H.264 level 5.1.
pub const MAX_MACROBLOCKS: u32 = 36_864;

/// The monitor's size when each side is at most `MAX_VIDEO_SIDE` and the frame at most `MAX_MACROBLOCKS`, else scaled
/// by one factor to fit both; then both sides rounded down to even. 5120 x 1440 becomes 4096 x 1152.
pub fn video_size(width: u32, height: u32) -> (u32, u32) {
    if width == 0 || height == 0 {
        return (0, 0);
    }
    // One factor for both sides, as the long side scaled to `long`, in integers so that a
    // limit that is met exactly stays met.
    let longest = width.max(height);
    let size_at = |long: u32| {
        let side = |s: u32| (u64::from(s) * u64::from(long) / u64::from(longest)).max(1) as u32;
        (side(width), side(height))
    };
    let fits = |(w, h): (u32, u32)| u64::from(w.div_ceil(16)) * u64::from(h.div_ceil(16)) <= u64::from(MAX_MACROBLOCKS);
    let mut long = longest.min(MAX_VIDEO_SIDE);
    if !fits(size_at(long)) {
        // The largest long side that fits; one pixel always does.
        let (mut lo, mut hi) = (1, long);
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            if fits(size_at(mid)) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        long = lo;
    }
    let (w, h) = size_at(long);
    ((w & !1).max(2), (h & !1).max(2))
}
