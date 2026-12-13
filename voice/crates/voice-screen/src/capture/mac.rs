//! The picture of a frame on macOS: an IOSurface-backed `CVPixelBuffer`, BGRA from the synthetic screen or `420f`
//! (bi-planar full-range YCbCr) from ScreenCaptureKit, which VideoToolbox takes as it is. Core Video's lock pins
//! the memory for the CPU, it isn't a mutex; readers lock read-only, keeping the surface's caches valid.

use std::ptr::NonNull;

use objc2_core_foundation::{CFDictionary, CFRetained, CFString, CFType};
use objc2_core_video::{
    kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, kCVImageBufferTransferFunctionKey,
    kCVImageBufferTransferFunction_ITU_R_709_2, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2,
    kCVPixelBufferIOSurfacePropertiesKey, kCVPixelFormatType_32BGRA, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
    kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, CVAttachmentMode, CVImageBuffer, CVPixelBuffer,
    CVPixelBufferCreate, CVPixelBufferGetBaseAddress, CVPixelBufferGetBaseAddressOfPlane, CVPixelBufferGetBytesPerRow,
    CVPixelBufferGetBytesPerRowOfPlane, CVPixelBufferGetHeight, CVPixelBufferGetPixelFormatType,
    CVPixelBufferGetPlaneCount, CVPixelBufferGetWidth, CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags,
    CVPixelBufferUnlockBaseAddress,
};

use crate::platform::Pixels;

#[derive(Clone)]
pub struct PixelBuffer {
    buffer: CFRetained<CVPixelBuffer>,
}

// SAFETY: Core Video objects are reference counted and free-threaded. A picture is only written before it is
// handed to another thread, and only read after.
unsafe impl Send for PixelBuffer {}

impl PixelBuffer {
    pub fn from_image(buffer: CFRetained<CVImageBuffer>) -> PixelBuffer {
        PixelBuffer { buffer }
    }

    /// A BGRA buffer, as VideoToolbox wants the frames it encodes; `None` when Core Video can't allocate it.
    pub fn new(width: u32, height: u32) -> Option<PixelBuffer> {
        PixelBuffer::create(width, height, kCVPixelFormatType_32BGRA)
    }

    fn create(width: u32, height: u32, format: u32) -> Option<PixelBuffer> {
        if width == 0 || height == 0 {
            return None;
        }
        // An empty IOSurface property dictionary asks for an IOSurface-backed buffer.
        let surface = CFDictionary::<CFString, CFString>::empty();
        let attributes = CFDictionary::from_slices(&[unsafe { kCVPixelBufferIOSurfacePropertiesKey }], &[&*surface]);
        let mut out: *mut CVPixelBuffer = std::ptr::null_mut();
        // SAFETY: every CFDictionary is the same object to Core Foundation, the arguments describe the buffer, and
        // `out` receives a retained buffer.
        let status = unsafe {
            let attributes = &*(&*attributes as *const _ as *const CFDictionary);
            let out = NonNull::new(&mut out).expect("a pointer to the out parameter");
            CVPixelBufferCreate(None, width as usize, height as usize, format, Some(attributes), out)
        };
        if status != 0 {
            return None;
        }
        Some(PixelBuffer { buffer: unsafe { CFRetained::from_raw(NonNull::new(out)?) } })
    }

    /// Calls `write` with each row of a BGRA buffer, `width * 4` bytes, under a lock; `None` without the lock.
    fn write_rows(&self, mut write: impl FnMut(usize, &mut [u8])) -> Option<()> {
        let locked = self.lock()?;
        let row = self.width() as usize * 4;
        for y in 0..self.height() as usize {
            // SAFETY: the locked buffer has `height` rows of `bytes_per_row`, at least `row` bytes each.
            write(y, unsafe { std::slice::from_raw_parts_mut(locked.base.add(y * locked.bytes_per_row), row) });
        }
        Some(())
    }

    pub fn from_pixels(pixels: &Pixels) -> Option<PixelBuffer> {
        let buffer = PixelBuffer::new(pixels.width, pixels.height)?;
        buffer.write_rows(|y, row| row.copy_from_slice(&pixels.bgra[y * row.len()..(y + 1) * row.len()]))?;
        Some(buffer)
    }

    /// A `420f` buffer holding BGRA `pixels`, as ScreenCaptureKit delivers a frame, BT.709 attached; each chroma
    /// sample is the mean of its two by two luma pixels (fewer at an odd edge).
    pub fn from_pixels_420f(pixels: &Pixels) -> Option<PixelBuffer> {
        let (width, height) = (pixels.width as usize, pixels.height as usize);
        let buffer = PixelBuffer::create(pixels.width, pixels.height, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange)?;
        {
            let locked = buffer.lock()?;
            let (luma, luma_row) = locked.plane_mut(0)?;
            let (chroma, chroma_row) = locked.plane_mut(1)?;
            let rgb = |x: usize, y: usize| -> (f32, f32, f32) {
                let px = &pixels.bgra[(y * width + x) * 4..][..4];
                (f32::from(px[2]), f32::from(px[1]), f32::from(px[0]))
            };
            for y in 0..height {
                for x in 0..width {
                    let (r, g, b) = rgb(x, y);
                    // SAFETY: plane 0 has `height` rows of `luma_row` bytes, at least `width`.
                    unsafe { *luma.add(y * luma_row + x) = to_byte(luma_709(r, g, b)) };
                }
            }
            for cy in 0..height.div_ceil(2) {
                for cx in 0..width.div_ceil(2) {
                    let (mut cb, mut cr, mut n) = (0f32, 0f32, 0f32);
                    for y in cy * 2..(cy * 2 + 2).min(height) {
                        for x in cx * 2..(cx * 2 + 2).min(width) {
                            let (r, g, b) = rgb(x, y);
                            let luma = luma_709(r, g, b);
                            cb += (b - luma) / 1.8556;
                            cr += (r - luma) / 1.5748;
                            n += 1.0;
                        }
                    }
                    // SAFETY: plane 1 has `height` / 2 rounded up rows of `chroma_row` bytes, two a luma pair.
                    unsafe {
                        let at = chroma.add(cy * chroma_row + cx * 2);
                        *at = to_byte(cb / n + 128.0);
                        *at.add(1) = to_byte(cr / n + 128.0);
                    }
                }
            }
        }
        buffer.attach_709();
        Some(buffer)
    }

    /// A black `420f` buffer, attached as `from_pixels_420f`'s are: luma 0 and chroma 128.
    pub fn black_420f(width: u32, height: u32) -> Option<PixelBuffer> {
        let buffer = PixelBuffer::create(width, height, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange)?;
        {
            let locked = buffer.lock()?;
            for (plane, value, rows) in [(0, 0u8, height as usize), (1, 128, (height as usize).div_ceil(2))] {
                let (base, row) = locked.plane_mut(plane)?;
                // SAFETY: the plane has `rows` rows of `row` bytes.
                unsafe { std::ptr::write_bytes(base, value, rows * row) };
            }
        }
        buffer.attach_709();
        Some(buffer)
    }

    /// Says on the buffer that it is BT.709 YCbCr, as ScreenCaptureKit's buffers do, so VideoToolbox signals it.
    fn attach_709(&self) {
        // SAFETY: the keys and values are Core Video's static strings, and the buffer retains them.
        unsafe {
            for (key, value) in [
                (kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2),
                (kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2),
                (kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2),
            ] {
                let value: &CFType = value.as_ref();
                self.buffer.set_attachment(key, value, CVAttachmentMode::ShouldPropagate);
            }
        }
    }

    pub fn buffer(&self) -> &CVPixelBuffer {
        &self.buffer
    }

    pub fn fill(&self, bgra: [u8; 4]) {
        let _ = self.write_rows(|_, row| row.chunks_exact_mut(4).for_each(|px| px.copy_from_slice(&bgra)));
    }

    pub fn width(&self) -> u32 {
        CVPixelBufferGetWidth(&self.buffer) as u32
    }

    pub fn height(&self) -> u32 {
        CVPixelBufferGetHeight(&self.buffer) as u32
    }

    pub fn pixel_format(&self) -> u32 {
        CVPixelBufferGetPixelFormatType(&self.buffer)
    }

    fn lock(&self) -> Option<Locked<'_>> {
        self.lock_with(CVPixelBufferLockFlags(0))
    }

    /// Locks for reading only, as `CVPixelBuffer.h` asks readers to, "to avoid potentially invalidating any
    /// existing caches of the buffer contents".
    pub fn lock_read(&self) -> Option<Locked<'_>> {
        self.lock_with(CVPixelBufferLockFlags::ReadOnly)
    }

    fn lock_with(&self, flags: CVPixelBufferLockFlags) -> Option<Locked<'_>> {
        // SAFETY: the lock is balanced by the guard's `Drop`, with the same flags.
        if unsafe { CVPixelBufferLockBaseAddress(&self.buffer, flags) } != 0 {
            return None;
        }
        // A bi-planar buffer has no single base address: its planes are read one by one.
        let base = CVPixelBufferGetBaseAddress(&self.buffer) as *mut u8;
        if base.is_null() && CVPixelBufferGetPlaneCount(&self.buffer) == 0 {
            // SAFETY: the buffer is locked above, with these flags.
            unsafe { CVPixelBufferUnlockBaseAddress(&self.buffer, flags) };
            return None;
        }
        Some(Locked { buffer: &self.buffer, base, bytes_per_row: CVPixelBufferGetBytesPerRow(&self.buffer), flags })
    }

    pub fn is_biplanar(&self) -> bool {
        [kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
            .contains(&self.pixel_format())
    }

    /// Whether a bi-planar picture uses the whole 0 to 255 range for luma (`420f`), not 16 to 235.
    pub fn is_full_range(&self) -> bool {
        self.pixel_format() != kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    }

    /// The picture's pixels, BGRA, rows top-down without padding; `420f` is converted with the BT.709 matrix.
    pub fn pixels(&self) -> Option<Pixels> {
        let locked = self.lock_read()?;
        let (width, height) = (self.width(), self.height());
        let row = width as usize * 4;
        let mut bgra = vec![0u8; row * height as usize];
        if self.is_biplanar() {
            let full = self.is_full_range();
            let (luma, luma_row) = locked.plane(0)?;
            let (chroma, chroma_row) = locked.plane(1)?;
            for y in 0..height as usize {
                let out = &mut bgra[y * row..(y + 1) * row];
                // SAFETY: plane 0 has `height` rows of at least `width` bytes, and plane 1 half as many rows of two
                // bytes (Cb, Cr) per two luma pixels, so a row of `width` rounded up to even bytes.
                let luma = unsafe { std::slice::from_raw_parts(luma.add(y * luma_row), width as usize) };
                let chroma = unsafe {
                    std::slice::from_raw_parts(chroma.add((y / 2) * chroma_row), (width as usize).div_ceil(2) * 2)
                };
                for (x, (&luma, out)) in luma.iter().zip(out.chunks_exact_mut(4)).enumerate() {
                    let pair = x / 2 * 2;
                    out.copy_from_slice(&ycbcr_to_bgra(luma, chroma[pair], chroma[pair + 1], full));
                }
            }
        } else {
            for y in 0..height as usize {
                let out = &mut bgra[y * row..(y + 1) * row];
                // SAFETY: the locked buffer has `height` rows of at least `row` bytes.
                out.copy_from_slice(unsafe {
                    std::slice::from_raw_parts(locked.base.add(y * locked.bytes_per_row), row)
                });
            }
        }
        Some(Pixels { bgra, width, height })
    }
}

fn luma_709(r: f32, g: f32, b: f32) -> f32 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn to_byte(value: f32) -> u8 {
    value.round().clamp(0.0, 255.0) as u8
}

/// One BT.709 YCbCr sample to BGRA; `full` for full-range luma (`420f`), else video range (`420v`).
fn ycbcr_to_bgra(y: u8, cb: u8, cr: u8, full: bool) -> [u8; 4] {
    let (cb, cr) = (i32::from(cb) - 128, i32::from(cr) - 128);
    // 1.164 with the video-range offset, in 1/256ths.
    let y = if full { i32::from(y) } else { (298 * (i32::from(y) - 16) + 128) >> 8 };
    let r = y + ((403 * cr + 128) >> 8);
    let g = y - ((48 * cb + 120 * cr + 128) >> 8);
    let b = y + ((475 * cb + 128) >> 8);
    [b.clamp(0, 255) as u8, g.clamp(0, 255) as u8, r.clamp(0, 255) as u8, 0xff]
}

/// A locked pixel buffer's memory, with the lock's flags, which the unlock repeats when it drops.
pub struct Locked<'a> {
    buffer: &'a CVPixelBuffer,
    base: *mut u8,
    bytes_per_row: usize,
    flags: CVPixelBufferLockFlags,
}

impl Locked<'_> {
    pub fn base(&self) -> *const u8 {
        self.base
    }

    pub fn bytes_per_row(&self) -> usize {
        self.bytes_per_row
    }

    fn plane_mut(&self, index: usize) -> Option<(*mut u8, usize)> {
        debug_assert!(!self.flags.contains(CVPixelBufferLockFlags::ReadOnly), "a write under a read-only lock");
        self.plane(index).map(|(base, row)| (base.cast_mut(), row))
    }

    pub fn plane(&self, index: usize) -> Option<(*const u8, usize)> {
        if index >= CVPixelBufferGetPlaneCount(self.buffer) {
            return None;
        }
        // SAFETY: the buffer is locked and the plane is inside it.
        let base = CVPixelBufferGetBaseAddressOfPlane(self.buffer, index) as *const u8;
        (!base.is_null()).then(|| (base, CVPixelBufferGetBytesPerRowOfPlane(self.buffer, index)))
    }
}

impl Drop for Locked<'_> {
    fn drop(&mut self) {
        // SAFETY: the buffer is locked until this drop, and the flags are the lock's.
        unsafe { CVPixelBufferUnlockBaseAddress(self.buffer, self.flags) };
    }
}
