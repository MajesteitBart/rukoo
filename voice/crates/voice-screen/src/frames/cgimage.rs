//! A `CGImage` of a frame's BGRA bytes for the JPEG encoder and Vision, without a bitmap context. The
//! bytes are sRGB, the colour space the capture asks ScreenCaptureKit for, and the image says so, so the
//! JPEG carries it too.

use objc2_core_foundation::{CFData, CFDictionary, CFRetained, CFType};
use objc2_core_graphics::{
    kCGColorSpaceSRGB, CGColorRenderingIntent, CGColorSpace, CGDataProvider, CGImage, CGImageAlphaInfo,
    CGImageByteOrderInfo,
};

use crate::platform::Pixels;

/// `kCGBitmapByteOrder32Little` with alpha first in each word: BGRA bytes, as a `CVPixelBuffer` holds its
/// `32BGRA` pixels.
const BGRA: u32 = CGImageAlphaInfo::PremultipliedFirst.0 | CGImageByteOrderInfo::Order32Little.0;

/// The pixels as an 8-bit BGRA image, which keeps the data alive for as long as it lives.
pub fn from_pixels(pixels: &Pixels) -> Option<CFRetained<CGImage>> {
    if pixels.width == 0 || pixels.height == 0 {
        return None;
    }
    let data = CFData::from_bytes(&pixels.bgra);
    let provider = CGDataProvider::with_cf_data(Some(&data))?;
    // SAFETY: the name is a static the framework owns.
    let space = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB })).or_else(CGColorSpace::new_device_rgb)?;
    let (width, height) = (pixels.width as usize, pixels.height as usize);
    let (info, intent) = (objc2_core_graphics::CGBitmapInfo(BGRA), CGColorRenderingIntent::RenderingIntentDefault);
    // SAFETY: the provider holds the pixels, and the layout matches `BGRA`.
    unsafe {
        CGImage::new(
            width,
            height,
            8,
            32,
            width * 4,
            Some(&space),
            info,
            Some(&provider),
            std::ptr::null(),
            false,
            intent,
        )
    }
}

/// A `CFDictionary` of concrete types as the untyped one the Core APIs take.
pub fn opaque<K: Sized, V: Sized>(dict: &CFDictionary<K, V>) -> &CFDictionary {
    // SAFETY: every CFDictionary is the same Core Foundation object.
    unsafe { &*(dict as *const CFDictionary<K, V> as *const CFDictionary) }
}

/// A Core Foundation object as the untyped `CFType` an attribute dictionary takes.
pub fn as_cf_type<T: Sized>(value: &T) -> &CFType {
    // SAFETY: only CF objects are handed to this.
    unsafe { &*(value as *const T as *const CFType) }
}
