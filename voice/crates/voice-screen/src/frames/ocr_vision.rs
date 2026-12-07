//! The text on a frame, read with Vision's `VNRecognizeTextRequest`, chosen and upscaled as on Windows. The
//! request is created on the OCR thread (`FrameIo`'s reader factory), so Vision's state never leaves it.

use objc2::runtime::AnyObject;
use objc2::AllocAnyThread;
use objc2_core_graphics::CGImage;
use objc2_foundation::{NSArray, NSDictionary, NSLocale, NSString};
use objc2_vision::{
    VNImageOption, VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
};

use super::cgimage::from_pixels;
use super::jpeg_mac::decode_image;
use super::upscale::{upscale_2x, UPSCALE_MAX_HEIGHT};
use crate::platform::{ImageText, Pixels, Reader};

/// Frames whose longest side is over this are not read: Vision refuses them.
const MAX_SIDE: u32 = 8192;

// SAFETY: the request is created on the OCR thread (`FrameIo`'s reader factory runs there) and used by that
// thread only; Vision requests may be used from a background thread, and nothing touches one from two
// threads at once.
unsafe impl Send for VisionReader {}

pub struct VisionReader {
    request: objc2::rc::Retained<VNRecognizeTextRequest>,
    language: Option<String>,
}

impl VisionReader {
    /// A reader for the user's language, when Vision reads it.
    pub(crate) fn new() -> VisionReader {
        let request = VNRecognizeTextRequest::new();
        request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
        request.setUsesLanguageCorrection(true);
        let language = choose_language(&supported_languages(&request));
        if let Some(language) = &language {
            let tag = NSString::from_str(language);
            request.setRecognitionLanguages(&NSArray::from_slice(&[&*tag]));
        }
        VisionReader { request, language }
    }

    /// The text lines on a Core Graphics image.
    fn read_cgimage(&self, image: &CGImage) -> Result<Vec<String>, String> {
        let options = NSDictionary::<VNImageOption, AnyObject>::dictionary();
        // SAFETY: the handler reads the image for the duration of the call.
        let handler =
            unsafe { VNImageRequestHandler::initWithCGImage_options(VNImageRequestHandler::alloc(), image, &options) };
        let request: &VNRequest = &self.request;
        handler
            .performRequests_error(&NSArray::from_slice(&[request]))
            .map_err(|e| e.localizedDescription().to_string())?;
        let results = self.request.results();
        let candidates = results.iter().flat_map(|r| r.iter()).filter_map(|o| o.topCandidates(1).firstObject());
        Ok(candidates.map(|candidate| candidate.string().to_string()).collect())
    }
}

impl Reader for VisionReader {
    fn available(&self) -> bool {
        !supported_languages(&self.request).is_empty()
    }

    fn language(&self) -> Option<String> {
        self.language.clone()
    }

    fn read_pixels(&self, pixels: &Pixels) -> Result<Vec<String>, String> {
        if pixels.width > MAX_SIDE || pixels.height > MAX_SIDE {
            return Ok(Vec::new());
        }
        let big = (pixels.height <= UPSCALE_MAX_HEIGHT).then(|| upscale_2x(pixels));
        let image = from_pixels(big.as_ref().unwrap_or(pixels)).ok_or("can't make a CGImage of the frame")?;
        self.read_cgimage(&image)
    }

    fn read_image(&self, file: &[u8]) -> Result<(ImageText, (u32, u32)), String> {
        let image = decode_image(file)?;
        let size = (CGImage::width(Some(&image)) as u32, CGImage::height(Some(&image)) as u32);
        if !self.available() {
            return Ok((ImageText::None, size));
        }
        Ok((self.read_cgimage(&image).map_or(ImageText::Failed, ImageText::Text), size))
    }
}

/// Every language this Mac's Vision reads, as BCP-47 tags.
pub fn languages() -> Vec<String> {
    supported_languages(&VNRecognizeTextRequest::new())
}

fn supported_languages(request: &VNRecognizeTextRequest) -> Vec<String> {
    // SAFETY: the method only reads the request's configuration and returns a new array.
    match unsafe { request.supportedRecognitionLanguagesAndReturnError() } {
        Ok(list) => list.iter().map(|l| l.to_string()).collect(),
        Err(_) => Vec::new(),
    }
}

/// The user's first preferred language Vision reads, else Vision's first supported one. A bare language
/// matches a regional tag of the same language (`nl` matches `nl-NL`).
fn choose_language(supported: &[String]) -> Option<String> {
    let base = |tag: &str| tag.split(['-', '_']).next().unwrap_or(tag).to_ascii_lowercase();
    let matching = |language: String| {
        let exact = supported.iter().find(|s| **s == language);
        exact.or_else(|| supported.iter().find(|s| base(s.as_str()) == base(&language)))
    };
    NSLocale::preferredLanguages().iter().find_map(|l| matching(l.to_string())).or(supported.first()).cloned()
}
