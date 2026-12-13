//! A saved frame's pixels, its JPEG through WinRT's `BitmapEncoder` (WIC underneath, 3.5 to 6.7 ms for
//! 1080p, no extra crate) and the way back for frames a crash left without text.

use voice_screen_files::frames::JPEG_QUALITY;
use windows::core::h;
use windows::Foundation::{PropertyType, PropertyValue};
use windows::Graphics::Imaging::{
    BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapInterpolationMode, BitmapPixelFormat, BitmapPropertySet,
    BitmapTypedValue, SoftwareBitmap,
};
use windows::Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream};

use super::upscale::jpeg_size;
use crate::capture::d3d::D3D;
use crate::capture::CapturedFrame;
use crate::platform::Pixels;

/// Reads a captured frame back from the GPU.
pub fn pixels(d3d: &D3D, frame: &CapturedFrame) -> windows::core::Result<Pixels> {
    let bgra = d3d.read_bgra(&frame.picture.0, frame.width, frame.height)?;
    Ok(Pixels { bgra, width: frame.width, height: frame.height })
}

/// A software bitmap of the pixels, opaque.
pub fn bitmap(pixels: &Pixels) -> windows::core::Result<SoftwareBitmap> {
    let writer = DataWriter::new()?;
    writer.WriteBytes(&pixels.bgra)?;
    let buffer = writer.DetachBuffer()?;
    let (width, height) = (pixels.width as i32, pixels.height as i32);
    SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
        &buffer,
        BitmapPixelFormat::Bgra8,
        width,
        height,
        BitmapAlphaMode::Ignore,
    )
}

/// The JPEG at quality `JPEG_QUALITY`, scaled to `jpeg_size`, and its width and height.
pub fn encode(bitmap: &SoftwareBitmap) -> windows::core::Result<(Vec<u8>, u32, u32)> {
    let (width, height) = (bitmap.PixelWidth()? as u32, bitmap.PixelHeight()? as u32);
    let stream = InMemoryRandomAccessStream::new()?;
    let options = BitmapPropertySet::new()?;
    let quality = BitmapTypedValue::Create(&PropertyValue::CreateSingle(JPEG_QUALITY)?, PropertyType::Single)?;
    options.Insert(h!("ImageQuality"), &quality)?;
    let encoder =
        BitmapEncoder::CreateWithEncodingOptionsAsync(BitmapEncoder::JpegEncoderId()?, &stream, &options)?.join()?;
    encoder.SetSoftwareBitmap(bitmap)?;
    let (out_width, out_height) = jpeg_size(width, height);
    if (out_width, out_height) != (width, height) {
        let transform = encoder.BitmapTransform()?;
        transform.SetScaledWidth(out_width)?;
        transform.SetScaledHeight(out_height)?;
        transform.SetInterpolationMode(BitmapInterpolationMode::Fant)?;
    }
    encoder.FlushAsync()?.join()?;
    let size = stream.Size()? as u32;
    let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
    reader.LoadAsync(size)?.join()?;
    let mut bytes = vec![0u8; size as usize];
    reader.ReadBytes(&mut bytes)?;
    Ok((bytes, out_width, out_height))
}

/// Decodes an image file's bytes, as BGRA.
pub fn decode(bytes: &[u8]) -> windows::core::Result<SoftwareBitmap> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(bytes)?;
    writer.StoreAsync()?.join()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    let decoder = BitmapDecoder::CreateAsync(&stream)?.join()?;
    decoder.GetSoftwareBitmapConvertedAsync(BitmapPixelFormat::Bgra8, BitmapAlphaMode::Ignore)?.join()
}

/// The pixel size of an image file, through `BitmapDecoder`.
pub fn decode_size(bytes: &[u8]) -> windows::core::Result<(u32, u32)> {
    let bitmap = decode(bytes)?;
    Ok((bitmap.PixelWidth()? as u32, bitmap.PixelHeight()? as u32))
}
