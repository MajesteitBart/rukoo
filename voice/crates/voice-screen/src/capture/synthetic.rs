//! The synthetic screen of tests and live runs (`--test synthetic:…`) on Windows: numbered slides drawn with GDI
//! into memory, so nothing of the real desktop is ever captured. `slides` decides when frames go out.

use windows::core::w;
use windows::Win32::Foundation::{COLORREF, RECT, SIZE};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, CreateFontW, CreateSolidBrush, DeleteDC, DeleteObject, FillRect, GdiFlush,
    GetTextExtentPoint32W, SelectObject, SetBkMode, SetTextColor, TextOutW, ANTIALIASED_QUALITY, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, DIB_RGB_COLORS, FF_SWISS, FW_BOLD,
    HBITMAP, HDC, HFONT, HGDIOBJ, OUT_DEFAULT_PRECIS, TRANSPARENT,
};

use super::slides::key_rect;
pub use super::slides::{monitors, new, SyntheticSource};

/// A top-down 32-bit DIB to draw slides into.
pub(super) struct Canvas {
    dc: HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
    font: HFONT,
    bits: *mut u8,
    width: u32,
    height: u32,
}

impl Canvas {
    pub(super) fn new(width: u32, height: u32) -> Option<Canvas> {
        unsafe {
            let dc = CreateCompatibleDC(None);
            if dc.is_invalid() {
                return None;
            }
            let header = BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            };
            let info = BITMAPINFO { bmiHeader: header, ..Default::default() };
            let mut bits = std::ptr::null_mut();
            let Ok(bitmap) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0) else {
                let _ = DeleteDC(dc);
                return None;
            };
            let old = SelectObject(dc, bitmap.into());
            let font = CreateFontW(
                (height / 8).max(16) as i32,
                0,
                0,
                0,
                FW_BOLD.0 as i32,
                0,
                0,
                0,
                DEFAULT_CHARSET,
                OUT_DEFAULT_PRECIS,
                CLIP_DEFAULT_PRECIS,
                ANTIALIASED_QUALITY,
                (DEFAULT_PITCH.0 | FF_SWISS.0) as u32,
                w!("Segoe UI"),
            );
            SelectObject(dc, font.into());
            SetBkMode(dc, TRANSPARENT);
            Some(Canvas { dc, bitmap, old, font, bits: bits.cast(), width, height })
        }
    }

    fn fill(&self, rect: RECT, colour: u32) {
        unsafe {
            let brush = CreateSolidBrush(COLORREF(colour));
            FillRect(self.dc, &rect, brush);
            let _ = DeleteObject(brush.into());
        }
    }

    fn pixels_mut(&mut self) -> &mut [u8] {
        unsafe { std::slice::from_raw_parts_mut(self.bits, self.width as usize * self.height as usize * 4) }
    }

    /// Black text on white, centered, under a band whose colour says which monitor this is, over a row of eight
    /// cells that show the slide number in binary. A new slide flips at least one cell, 2% of the screen, so it
    /// counts as a change the way a real slide does; one changed digit alone stays under the saver's 1% threshold.
    pub(super) fn draw(&mut self, text: &str, slide: u64, monitor: u32) {
        const BANDS: [u32; 4] = [0x00B5_7A2D, 0x0030_9A3B, 0x002F_4FC7, 0x0080_3A8E];
        let (width, height) = (self.width as i32, self.height as i32);
        let all = RECT { left: 0, top: 0, right: width, bottom: height };
        self.fill(all, 0x00FF_FFFF);
        self.fill(RECT { bottom: height / 12, ..all }, BANDS[(monitor as usize - 1) % BANDS.len()]);
        unsafe {
            let grey = CreateSolidBrush(COLORREF(0x0040_4040));
            let cell = width / 8;
            for bit in (0..8).filter(|bit| slide >> bit & 1 == 1) {
                let left = (7 - bit) * cell;
                FillRect(self.dc, &RECT { left, top: height * 5 / 6, right: left + cell, bottom: height }, grey);
            }
            let _ = DeleteObject(grey.into());
            SetTextColor(self.dc, COLORREF(0));
            let wide: Vec<u16> = text.encode_utf16().collect();
            let mut size = SIZE::default();
            let _ = GetTextExtentPoint32W(self.dc, &wide, &mut size);
            let _ = TextOutW(self.dc, (width - size.cx).max(0) / 2, (height - size.cy).max(0) / 2, &wide);
            let _ = GdiFlush();
        }
        // GDI leaves alpha at 0; make every pixel opaque.
        self.pixels_mut().iter_mut().skip(3).step_by(4).for_each(|alpha| *alpha = 255);
    }

    /// Types keystroke `n` of the slide: a dark square in a row under the text, the next one along. Returns the
    /// share of the screen it covers.
    pub(super) fn type_key(&mut self, n: u32) -> f32 {
        let Some((left, top, right, bottom)) = key_rect(self.width, self.height, n) else { return 0.0 };
        self.fill(RECT { left: left as i32, top: top as i32, right: right as i32, bottom: bottom as i32 }, 0x0020_2020);
        let _ = unsafe { GdiFlush() };
        let width = self.width as usize;
        let pixels = self.pixels_mut();
        for y in top..bottom {
            for x in left..right {
                pixels[(y as usize * width + x as usize) * 4 + 3] = 255;
            }
        }
        ((right - left) * (bottom - top)) as f32 / (self.width * self.height) as f32
    }

    pub(super) fn pixels(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.bits, self.width as usize * self.height as usize * 4) }
    }
}

impl Drop for Canvas {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.old);
            let _ = DeleteObject(self.font.into());
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.dc);
        }
    }
}
