//! The text on a frame, read by `Windows.Media.Ocr`: the user profile's language when Windows has an OCR
//! pack for it, else the first pack installed, else no text. Small text reads better twice as large, so
//! frames up to 1080 px high are upscaled first.

use windows::Globalization::Language;
use windows::Graphics::Imaging::SoftwareBitmap;
use windows::Media::Ocr::OcrEngine;

use super::jpeg;
use super::upscale::{upscale_2x, UPSCALE_MAX_HEIGHT};
use crate::com::hresult;
use crate::platform::{ImageText, Pixels, Reader};

/// Windows' OCR, created on the thread that reads.
pub struct Ocr {
    engine: Option<OcrEngine>,
    language: Option<String>,
    max_side: u32,
}

impl Ocr {
    pub(crate) fn new() -> Ocr {
        let engine = OcrEngine::TryCreateFromUserProfileLanguages().ok().or_else(|| {
            let first: Language = OcrEngine::AvailableRecognizerLanguages().ok()?.GetAt(0).ok()?;
            OcrEngine::TryCreateFromLanguage(&first).ok()
        });
        let tag = |e: &OcrEngine| e.RecognizerLanguage().and_then(|l| l.LanguageTag()).ok().map(|tag| tag.to_string());
        let language = engine.as_ref().and_then(tag);
        Ocr { engine, language, max_side: OcrEngine::MaxImageDimension().unwrap_or(4096) }
    }

    /// The text lines on a bitmap.
    fn read(&self, bitmap: &SoftwareBitmap) -> windows::core::Result<Vec<String>> {
        let Some(engine) = &self.engine else { return Ok(Vec::new()) };
        let result = engine.RecognizeAsync(bitmap)?.join()?;
        (&result.Lines()?).into_iter().map(|line| Ok(line.Text()?.to_string())).collect()
    }
}

impl Reader for Ocr {
    fn available(&self) -> bool {
        self.engine.is_some()
    }

    fn language(&self) -> Option<String> {
        self.language.clone()
    }

    /// Reads a frame's pixels, upscaled when it is small enough to gain from it.
    fn read_pixels(&self, pixels: &Pixels) -> Result<Vec<String>, String> {
        let (width, height, max) = (pixels.width, pixels.height, self.max_side);
        let bitmap = if height <= UPSCALE_MAX_HEIGHT && width * 2 <= max && height * 2 <= max {
            jpeg::bitmap(&upscale_2x(pixels))
        } else if width > max || height > max {
            return Ok(Vec::new());
        } else {
            jpeg::bitmap(pixels)
        };
        bitmap.and_then(|bitmap| self.read(&bitmap)).map_err(|e| hresult(&e))
    }

    fn read_image(&self, file: &[u8]) -> Result<(ImageText, (u32, u32)), String> {
        let bitmap = jpeg::decode(file).map_err(|e| hresult(&e))?;
        let size = (bitmap.PixelWidth().unwrap_or(0) as u32, bitmap.PixelHeight().unwrap_or(0) as u32);
        if !self.available() {
            return Ok((ImageText::None, size));
        }
        Ok((self.read(&bitmap).map_or(ImageText::Failed, ImageText::Text), size))
    }
}

/// Every OCR language Windows has a pack for, as BCP-47 tags.
pub fn languages() -> Vec<String> {
    let Ok(list) = OcrEngine::AvailableRecognizerLanguages() else { return Vec::new() };
    (&list).into_iter().filter_map(|l| l.LanguageTag().ok().map(|t| t.to_string())).collect()
}
