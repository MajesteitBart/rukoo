//! The 1/8-scale luma thumbnail of a frame, averaged on the CPU at most five times a second. A BGRA frame
//! gets the BT.601 mix of the Windows thumbnailer's GPU path, so a threshold set there means the same here;
//! a bi-planar YCbCr frame from ScreenCaptureKit already holds its luma, read without converting to colour.

use voice_screen_files::frames::Thumb;

use super::luma_of;
use crate::capture::mac::PixelBuffer;
use crate::platform::{PlatformError, Thumbs};

pub struct Thumbnailer {
    width: u32,
    height: u32,
}

impl Thumbnailer {
    pub fn new(width: u32, height: u32) -> Thumbnailer {
        Thumbnailer { width, height }
    }
}

impl Thumbs for Thumbnailer {
    type Picture = PixelBuffer;

    fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn thumb(&mut self, picture: &PixelBuffer) -> Result<Thumb, PlatformError> {
        let (width, height) = (self.width as usize, self.height as usize);
        let locked = picture.lock_read().ok_or_else(|| PlatformError::new("can't read the frame for a thumbnail"))?;
        let (row, base) = (locked.bytes_per_row(), locked.base());
        if picture.is_biplanar() {
            let (plane, row) = locked.plane(0).ok_or_else(|| PlatformError::new("the frame has no luma plane"))?;
            let full = picture.is_full_range();
            let block = |y: usize, left: usize, right: usize| {
                // SAFETY: plane 0 has `height` rows of at least `width` bytes inside the locked buffer.
                let pixels = unsafe { std::slice::from_raw_parts(plane.add(y * row), right) };
                pixels[left..].iter().map(|&y| u32::from(y)).sum::<u32>()
            };
            return Ok(average(width, height, block, |mean| if full { mean } else { expand_video_range(mean) }));
        }
        let block = |y: usize, left: usize, right: usize| {
            // SAFETY: the row is inside the locked buffer, which has `height` rows of `row` bytes and at least
            // `width * 4` bytes in each.
            let pixels = unsafe { std::slice::from_raw_parts(base.add(y * row), right * 4) };
            pixels[left * 4..].chunks_exact(4).map(|px| u32::from(luma_of(px[0], px[1], px[2]))).sum::<u32>()
        };
        Ok(average(width, height, block, |mean| mean))
    }
}

/// The rounded mean of each 8 x 8 block of a `width` x `height` frame, `finish`ed. `row_sum(y, left, right)`
/// sums row `y` of a block from column `left` to `right`.
fn average(
    width: usize,
    height: usize,
    row_sum: impl Fn(usize, usize, usize) -> u32,
    finish: impl Fn(u8) -> u8,
) -> Thumb {
    let (thumb_width, thumb_height) = ((width / 8).max(1), (height / 8).max(1));
    let mut luma = vec![0u8; thumb_width * thumb_height];
    for ty in 0..thumb_height {
        let (top, bottom) = (ty * 8, ((ty + 1) * 8).min(height));
        for tx in 0..thumb_width {
            let (left, right) = (tx * 8, ((tx + 1) * 8).min(width));
            let sum: u32 = (top..bottom).map(|y| row_sum(y, left, right)).sum();
            let count = ((bottom - top) * (right - left)) as u32;
            luma[ty * thumb_width + tx] = finish(((sum + count / 2) / count.max(1)) as u8);
        }
    }
    Thumb { width: thumb_width as u32, height: thumb_height as u32, luma }
}

/// A video-range luma (16 to 235) as the full-range value the thumbnail's thresholds are set for.
fn expand_video_range(y: u8) -> u8 {
    ((u32::from(y.saturating_sub(16)) * 255 + 109) / 219).min(255) as u8
}
