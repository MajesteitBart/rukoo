//! The synthetic screen of tests and live runs (`--test synthetic:…`) on macOS: numbered slides drawn on the CPU
//! with Core Graphics and Core Text, so nothing of the real desktop is ever captured. `slides` decides when frames
//! go out; with `format=420f` they are bi-planar full-range YCbCr, so every stage runs a real frame's path. The
//! monitor ids are the Windows synthetic screen's, so the crash tests pin and switch monitors with one spec.

use std::ffi::c_void;
use std::ptr::NonNull;

use objc2_core_foundation::{CFAttributedString, CFDictionary, CFRetained, CFString, CFType, CGAffineTransform};
use objc2_core_graphics::{CGColorSpace, CGContext};
use objc2_core_text::{kCTFontAttributeName, CTFont, CTLine};

use super::slides::key_rect;
pub use super::slides::{monitors, new, SyntheticSource};
use crate::platform::Pixels;

/// A top-down BGRA canvas to draw slides into.
pub(super) struct Canvas {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

impl Canvas {
    pub(super) fn new(width: u32, height: u32) -> Option<Canvas> {
        (width >= 16 && height >= 16).then(|| Canvas {
            width,
            height,
            pixels: vec![0; width as usize * height as usize * 4],
        })
    }

    /// Black text on white, centered, under a band whose colour says which monitor this is, over a row of eight
    /// cells that show the slide number in binary. A new slide flips at least one cell, 2% of the screen, so it
    /// counts as a change the way a real slide does; one changed digit alone stays under the saver's 1% threshold.
    pub(super) fn draw(&mut self, text: &str, slide: u64, monitor: u32) {
        const BANDS: [(u8, u8, u8); 4] =
            [(0x2d, 0x7a, 0xb5), (0x3b, 0x9a, 0x30), (0xc7, 0x4f, 0x2f), (0x8e, 0x3a, 0x80)];
        let (width, height) = (self.width, self.height);
        self.fill(0, 0, width, height, (0xff, 0xff, 0xff));
        self.fill(0, 0, width, height / 12, BANDS[(monitor.max(1) as usize - 1) % BANDS.len()]);
        let (cell, top) = (width / 8, height * 5 / 6);
        for bit in (0..8).filter(|bit| slide >> bit & 1 == 1) {
            self.fill((7 - bit) * cell, top, cell, height - top, (0x40, 0x40, 0x40));
        }
        self.text(text);
    }

    /// Fills a rectangle, clipped to the canvas, with an opaque colour.
    fn fill(&mut self, x: u32, y: u32, width: u32, height: u32, (r, g, b): (u8, u8, u8)) {
        let (right, bottom, stride) = ((x + width).min(self.width), (y + height).min(self.height), self.width as usize);
        for row in y as usize..bottom as usize {
            for px in
                self.pixels[(row * stride + x as usize) * 4..(row * stride + right as usize) * 4].chunks_exact_mut(4)
            {
                px.copy_from_slice(&[b, g, r, 0xff]);
            }
        }
    }

    /// The centered line, in bold black, as big as the Windows synthetic screen's font.
    fn text(&mut self, text: &str) {
        let Some(context) = self.context() else { return };
        let size = f64::from((self.height / 8).max(16));
        let font = unsafe { CTFont::with_name(&CFString::from_static_str("Helvetica-Bold"), size, std::ptr::null()) };
        let attributes: CFRetained<CFDictionary<CFString, CFType>> =
            CFDictionary::from_slices(&[unsafe { kCTFontAttributeName }], &[cast::<_, CFType>(&*font)]);
        let string = CFString::from_str(text);
        // SAFETY: the attributed string and the line retain their parts for their lifetime.
        let Some(attributed) = (unsafe { CFAttributedString::new(None, Some(&string), Some(cast(&*attributes))) })
        else {
            return;
        };
        let line = unsafe { CTLine::with_attributed_string(&attributed) };
        // The context runs top-down like the canvas; the text matrix turns the glyphs upright.
        CGContext::translate_ctm(Some(&context), 0.0, f64::from(self.height));
        CGContext::scale_ctm(Some(&context), 1.0, -1.0);
        CGContext::set_rgb_fill_color(Some(&context), 0.0, 0.0, 0.0, 1.0);
        let upright = CGAffineTransform { a: 1.0, b: 0.0, c: 0.0, d: -1.0, tx: 0.0, ty: 0.0 };
        CGContext::set_text_matrix(Some(&context), upright);
        let (mut ascent, mut descent, mut leading) = (0.0, 0.0, 0.0);
        // SAFETY: the pointers are to three initialized doubles.
        let width = unsafe { line.typographic_bounds(&mut ascent, &mut descent, &mut leading) };
        let x = (f64::from(self.width) - width).max(0.0) / 2.0;
        CGContext::set_text_position(Some(&context), x, (f64::from(self.height) + ascent + descent) / 2.0);
        // SAFETY: the line and the context live until the call returns.
        unsafe { line.draw(&context) };
    }

    /// A context drawing into this canvas, so fills and text land where the canvas does.
    fn context(&mut self) -> Option<CFRetained<CGContext>> {
        let space = CGColorSpace::new_device_rgb()?;
        let (width, height) = (self.width as usize, self.height as usize);
        // SAFETY: the context writes into the canvas for as long as it lives, which is this call.
        // `kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little` is BGRA bytes.
        let context = unsafe {
            CGBitmapContextCreate(self.pixels.as_mut_ptr().cast(), width, height, 8, width * 4, &space, 0x2002)
        };
        // SAFETY: the call returns a context with a reference of its own.
        Some(unsafe { CFRetained::from_raw(NonNull::new(context)?) })
    }

    /// Types keystroke `n` of the slide: a dark square in a row under the text, the next one along. Returns the
    /// share of the screen it covers.
    pub(super) fn type_key(&mut self, n: u32) -> f32 {
        let Some((left, top, right, bottom)) = key_rect(self.width, self.height, n) else { return 0.0 };
        self.fill(left, top, right - left, bottom - top, (0x20, 0x20, 0x20));
        ((right - left) * (bottom - top)) as f32 / (self.width * self.height) as f32
    }

    pub(super) fn pixels(&self) -> Pixels {
        Pixels { bgra: self.pixels.clone(), width: self.width, height: self.height }
    }
}

extern "C" {
    /// A bitmap context over `data`, which `context` keeps using until it is released.
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: &CGColorSpace,
        bitmap_info: u32,
    ) -> *mut CGContext;
}

/// A Core Foundation object as an untyped one of the same object: a `CFDictionary` of concrete types, or a `CFType`.
fn cast<T, U>(value: &T) -> &U {
    // SAFETY: only Core Foundation objects are cast, whose layout starts with the CF type header.
    unsafe { &*(value as *const T as *const U) }
}

/// A slide of the synthetic screen as pixels, for the tests of the pieces that read pictures.
#[cfg(test)]
pub(crate) fn slide(text: &str, number: u64, width: u32, height: u32) -> Option<Pixels> {
    let mut canvas = Canvas::new(width, height)?;
    canvas.draw(text, number, 1);
    Some(canvas.pixels())
}
