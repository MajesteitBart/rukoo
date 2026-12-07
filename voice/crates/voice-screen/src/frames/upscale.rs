//! Pixel scaling: twice the size for the text readers, which read small text better that way, and a
//! downscale for a frame larger than the JPEG or the video allows.

use voice_screen_files::frames::JPEG_MAX_SIDE;

use crate::platform::Pixels;

/// Frames at most this high are read at twice their size.
pub const UPSCALE_MAX_HEIGHT: u32 = 1080;

/// The size a JPEG gets: the frame's own, unless its longest side is over `JPEG_MAX_SIDE`.
pub fn jpeg_size(width: u32, height: u32) -> (u32, u32) {
    let longest = width.max(height);
    if longest <= JPEG_MAX_SIDE {
        return (width, height);
    }
    let scale = |side: u32| ((u64::from(side) * u64::from(JPEG_MAX_SIDE) / u64::from(longest)) as u32).max(1);
    (scale(width), scale(height))
}

/// Twice the size, bilinear: each row is doubled across once, then each new row is the mean of the doubled
/// rows around it.
pub fn upscale_2x(pixels: &Pixels) -> Pixels {
    let (w, h) = (pixels.width as usize, pixels.height as usize);
    let row_len = w * 4;
    let wide = |y: usize| -> Vec<u8> {
        let row = &pixels.bgra[y * row_len..(y + 1) * row_len];
        let mut out = Vec::with_capacity(row_len * 2);
        for (x, px) in row.chunks_exact(4).enumerate() {
            let right = if x + 1 < w { &row[(x + 1) * 4..(x + 2) * 4] } else { px };
            out.extend_from_slice(px);
            out.extend(px.iter().zip(right).map(|(a, b)| mean(*a, *b)));
        }
        out
    };
    let mut out = Vec::with_capacity(row_len * 4 * h);
    let mut current = wide(0);
    for y in 0..h {
        let next = if y + 1 < h { wide(y + 1) } else { current.clone() };
        out.extend_from_slice(&current);
        out.extend(current.iter().zip(&next).map(|(a, b)| mean(*a, *b)));
        current = next;
    }
    Pixels { bgra: out, width: (w * 2) as u32, height: (h * 2) as u32 }
}

/// Shrinks BGRA pixels to `width` x `height`, averaging each output pixel's block of source pixels: macOS's
/// JPEG and video writer use it for the JPEG's maximum side and a monitor larger than the encoder takes.
#[cfg(target_os = "macos")]
pub fn scale_to(pixels: &Pixels, width: u32, height: u32) -> Pixels {
    let (sw, sh) = (pixels.width as usize, pixels.height as usize);
    let (dw, dh) = (width as usize, height as usize);
    let mut bgra = vec![0u8; dw * dh * 4];
    if sw == 0 || sh == 0 || dw == 0 || dh == 0 {
        return Pixels { bgra, width, height };
    }
    for y in 0..dh {
        let top = (y * sh / dh).min(sh - 1);
        let bottom = ((y + 1) * sh / dh).max(top + 1).min(sh);
        for x in 0..dw {
            let left = (x * sw / dw).min(sw - 1);
            let right = ((x + 1) * sw / dw).max(left + 1).min(sw);
            let (mut sum, mut count) = ([0u32; 4], 0u32);
            for row in top..bottom {
                for px in pixels.bgra[(row * sw + left) * 4..(row * sw + right) * 4].chunks_exact(4) {
                    sum.iter_mut().zip(px).for_each(|(channel, value)| *channel += u32::from(*value));
                    count += 1;
                }
            }
            let (count, out) = (count.max(1), (y * dw + x) * 4);
            for (byte, total) in bgra[out..out + 4].iter_mut().zip(sum) {
                *byte = ((total + count / 2) / count) as u8;
            }
        }
    }
    Pixels { bgra, width, height }
}

fn mean(a: u8, b: u8) -> u8 {
    ((u16::from(a) + u16::from(b)) / 2) as u8
}
