//! A saved frame's pixels as a JPEG through ImageIO, from a `CGImage` of the BGRA bytes, and the way back
//! for frames a crash left without text.

use objc2_core_foundation::{CFData, CFDictionary, CFMutableData, CFNumber, CFRetained, CFString, CFType};
use objc2_core_graphics::CGImage;
use objc2_image_io::{kCGImageDestinationLossyCompressionQuality, CGImageDestination, CGImageSource};
use voice_screen_files::frames::JPEG_QUALITY;

use super::cgimage::{as_cf_type, from_pixels, opaque};
use super::upscale::{jpeg_size, scale_to};
use crate::platform::Pixels;

/// The JPEG at quality `JPEG_QUALITY`, scaled to `jpeg_size`, and its width and height.
pub fn encode(pixels: &Pixels) -> Result<(Vec<u8>, u32, u32), String> {
    let (width, height) = jpeg_size(pixels.width, pixels.height);
    let scaled = ((width, height) != (pixels.width, pixels.height)).then(|| scale_to(pixels, width, height));
    let image = from_pixels(scaled.as_ref().unwrap_or(pixels)).ok_or("can't make a CGImage of the frame")?;
    // SAFETY: the type is the JPEG UTI ImageIO documents.
    let kind = CFString::from_static_str("public.jpeg");
    let data = CFMutableData::new(None, 0).ok_or("can't make a data buffer")?;
    // SAFETY: one image goes into the destination, and the data outlives it.
    let destination =
        unsafe { CGImageDestination::with_data(&data, &kind, 1, None) }.ok_or("ImageIO has no JPEG encoder")?;
    // SAFETY: the key is the quality property and the number is a float it accepts.
    let properties: CFRetained<CFDictionary<CFString, CFType>> = CFDictionary::from_slices(
        &[unsafe { kCGImageDestinationLossyCompressionQuality }],
        &[as_cf_type(&*CFNumber::new_f32(JPEG_QUALITY))],
    );
    // SAFETY: the destination takes the image with its properties.
    unsafe { destination.add_image(&image, Some(opaque(&properties))) };
    // SAFETY: finalizing writes the JPEG into the data buffer.
    if !unsafe { destination.finalize() } {
        return Err("ImageIO couldn't finish the JPEG".into());
    }
    let bytes = data.to_vec();
    if bytes.len() < 2 || bytes[..2] != [0xFF, 0xD8] {
        return Err("ImageIO wrote no JPEG".into());
    }
    Ok((bytes, width, height))
}

/// An image file's `CGImage`, as a crash left it.
pub fn decode_image(bytes: &[u8]) -> Result<CFRetained<CGImage>, String> {
    let data = CFData::from_bytes(bytes);
    // SAFETY: the source reads the data, which it retains.
    let source = unsafe { CGImageSource::with_data(&data, None) }.ok_or("the image doesn't open")?;
    // SAFETY: the file has at least one image; the source retains the data.
    unsafe { source.image_at_index(0, None) }.ok_or_else(|| "the image holds no picture".to_string())
}

/// The pixel size of an image file.
pub fn decode_size(bytes: &[u8]) -> Result<(u32, u32), String> {
    let image = decode_image(bytes)?;
    Ok((CGImage::width(Some(&image)) as u32, CGImage::height(Some(&image)) as u32))
}
