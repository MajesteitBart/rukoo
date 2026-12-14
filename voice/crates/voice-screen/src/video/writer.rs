//! Writes fragmented H.264 with Media Foundation, hardware encoders taking textures through a DXGI device manager.
//! Frame-rate conversion is off (`MF_XVP_DISABLE_FRC`) and sample times are quantized to the file's timescale
//! before differencing, or a 144 Hz display drifts about a second an hour.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use voice_screen_files::caps::{video_size, EncoderInfo};
use windows::core::{Interface, GUID, HSTRING};
use windows::Win32::Graphics::Direct3D11::ID3D11Texture2D;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{IStream, STREAM_SEEK_END, STREAM_SEEK_SET};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Shell::SHCreateMemStream;

use super::encoders;
use super::fault;
use super::mf::Mf;
use super::FPS;
use crate::capture::d3d::{is_device_lost, D3D};
use crate::capture::Texture;
use crate::platform::VideoWriter as PlatformWriter;
use crate::platform::{VideoError, VideoMaker, WriterOptions};

/// One second in 100 ns units.
const SECOND: i64 = 10_000_000;
/// `MF_MPEG4SINK_MIN_FRAGMENT_DURATION`: the sink ends a fragment at the keyframe after a sample this far in, which
/// `emit` forces on the next sample (forcing it on the crossing one ran fragments to 2.0-2.4 s on a still screen).
const MIN_FRAGMENT: i64 = SECOND;
/// The longest a frame stays without a re-submit: with the 250 ms tick, a fragment ends before 1 s plus two gaps.
const RESUBMIT: i64 = SECOND / 4;
/// The track's timescale in Media Foundation's fMP4 sink, and the last sample's duration: one frame.
const TIMESCALE: i64 = 1_000 * FPS as i64;
const LAST_UNITS: i64 = TIMESCALE / FPS as i64;
const LAST_DURATION: i64 = from_units(LAST_UNITS);

/// A media time in 100 ns as whole units of the file's timescale, rounded to the nearest, and back.
const fn to_units(time: i64) -> i64 {
    (time * TIMESCALE + SECOND / 2) / SECOND
}

const fn from_units(units: i64) -> i64 {
    (units * SECOND + TIMESCALE / 2) / TIMESCALE
}

/// The media time of a frame captured `elapsed` after the file's first: on the grid, a unit after `last` at least.
fn sample_time(elapsed: i64, last: Option<i64>) -> i64 {
    let units = to_units(elapsed.max(0));
    from_units(last.map_or(units, |last| units.max(to_units(last) + 1)))
}

pub struct VideoWriter {
    mf: &'static Mf,
    d3d: D3D,
    writer: Option<IMFSinkWriter>,
    stream: u32,
    codec: Option<ICodecAPI>,
    gpu: bool,
    staging: Option<ID3D11Texture2D>,
    width: u32,
    height: u32,
    video_width: u32,
    video_height: u32,
    start_boot: Option<u64>,
    /// The media time of the open fragment's keyframe, and whether a sample lay `MIN_FRAGMENT` past it already.
    fragment_start: Option<i64>,
    fragment_full: bool,
    pending: Option<(ID3D11Texture2D, i64)>,
    last_time: Option<i64>,
    /// The last frame written and the newest one held back, newer than it, with their capture times.
    last_texture: Option<(ID3D11Texture2D, u64)>,
    held: Option<(ID3D11Texture2D, u64)>,
    path: Option<PathBuf>,
    memory: Option<IStream>,
    encoder: String,
    hardware: bool,
    options: WriterOptions,
    /// Set by the `write-fail=video@` test switch: the byte stream's writes fail.
    disk_failing: Arc<AtomicBool>,
}

impl VideoWriter {
    pub fn finish_memory(mut self, end: u64) -> Result<Vec<u8>, VideoError> {
        self.flush()?;
        if let (Some((texture, time)), Some(start)) = (self.pending.take(), self.start_boot) {
            let until = sample_time(end.saturating_sub(start) as i64, Some(time));
            self.emit(&texture, time, until - time)?;
        }
        let stream = self.memory.take().expect("memory writer");
        self.finish()?;
        let mut len = 0;
        unsafe { stream.Seek(0, STREAM_SEEK_END, Some(&mut len)) }.map_err(classify)?;
        if len > 64 * 1024 * 1024 {
            return Err(VideoError::Encoder("oversized video segment".into()));
        }
        let mut data = vec![0; len as usize];
        let mut read = 0;
        unsafe {
            stream.Seek(0, STREAM_SEEK_SET, None).map_err(classify)?;
            stream.Read(data.as_mut_ptr().cast(), len as u32, Some(&mut read)).ok().map_err(classify)?;
        }
        if read as u64 != len {
            return Err(VideoError::Encoder("incomplete video segment".into()));
        }
        Ok(data)
    }

    fn file_len(&self) -> u64 {
        self.path.as_ref().and_then(|path| std::fs::metadata(path).ok()).map_or(0, |m| m.len())
    }

    fn open(&mut self, hardware_encoders: &[EncoderInfo]) -> Result<(), VideoError> {
        let mf = self.mf;
        let bytes = if let Some(path) = &self.path {
            let url = HSTRING::from(path.as_os_str());
            mf.create_file(MF_ACCESSMODE_WRITE, MF_OPENMODE_FAIL_IF_EXIST, MF_FILEFLAGS_NONE, &url).map_err(classify)?
        } else {
            let stream =
                unsafe { SHCreateMemStream(None) }.ok_or_else(|| VideoError::Encoder("memory stream".into()))?;
            let bytes = mf.memory_stream(&stream).map_err(classify)?;
            self.memory = Some(stream);
            bytes
        };
        let bytes = match self.options.disk_fail_at {
            Some(_) => fault::wrap(bytes, self.disk_failing.clone()),
            None => bytes,
        };
        unsafe {
            let attributes = mf.create_attributes(6).map_err(classify)?;
            attributes.SetGUID(&MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_FMPEG4).map_err(classify)?;
            attributes.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, u32::from(self.gpu)).map_err(classify)?;
            if self.gpu {
                let (token, manager) = mf.create_dxgi_device_manager().map_err(classify)?;
                manager.ResetDevice(&self.d3d.device, token).map_err(classify)?;
                attributes.SetUnknown(&MF_SINK_WRITER_D3D_MANAGER, &manager).map_err(classify)?;
            }
            attributes.SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1).map_err(classify)?;
            // Samples reach the file without waiting for more input, so a hard kill loses less.
            attributes.SetUINT32(&MF_LOW_LATENCY, 1).map_err(classify)?;
            attributes.SetUINT64(&MF_MPEG4SINK_MIN_FRAGMENT_DURATION, MIN_FRAGMENT as u64).map_err(classify)?;
            let writer = mf.create_sink_writer(&bytes, &attributes).map_err(classify)?;
            self.writer = Some(writer.clone());
            let pixels = u64::from(self.video_width) * u64::from(self.video_height);
            let progressive = MFVideoInterlace_Progressive.0 as u32;
            let output = mf.create_media_type().map_err(classify)?;
            output.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(classify)?;
            output.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264).map_err(classify)?;
            output.SetUINT32(&MF_MT_AVG_BITRATE, (pixels * 2).min(8_000_000) as u32).map_err(classify)?;
            output.SetUINT32(&MF_MT_INTERLACE_MODE, progressive).map_err(classify)?;
            output.SetUINT64(&MF_MT_FRAME_SIZE, pack(self.video_width, self.video_height)).map_err(classify)?;
            output.SetUINT64(&MF_MT_FRAME_RATE, pack(FPS, 1)).map_err(classify)?;
            output.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack(1, 1)).map_err(classify)?;
            output.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32).map_err(classify)?;
            self.stream = writer.AddStream(&output).map_err(classify)?;
            let input = mf.create_media_type().map_err(classify)?;
            input.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(classify)?;
            input.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_ARGB32).map_err(classify)?;
            input.SetUINT32(&MF_MT_INTERLACE_MODE, progressive).map_err(classify)?;
            input.SetUINT64(&MF_MT_FRAME_SIZE, pack(self.width, self.height)).map_err(classify)?;
            input.SetUINT64(&MF_MT_FRAME_RATE, pack(FPS, 1)).map_err(classify)?;
            input.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack(1, 1)).map_err(classify)?;
            // Positive stride: rows run top-down, as in the texture.
            input.SetUINT32(&MF_MT_DEFAULT_STRIDE, self.width * 4).map_err(classify)?;
            writer.SetInputMediaType(self.stream, &input, None).map_err(classify)?;
            // The transforms are in place now; the video processor reads the switch when it starts streaming.
            self.keep_frame_times(&writer);
            let mut codec = std::ptr::null_mut();
            if writer.GetServiceForStream(self.stream, &GUID::zeroed(), &ICodecAPI::IID, &mut codec).is_ok()
                && !codec.is_null()
            {
                let codec = ICodecAPI::from_raw(codec);
                for (api, value) in [
                    (CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_Quality.0 as u32),
                    (CODECAPI_AVEncCommonQuality, 60),
                    (CODECAPI_AVLowLatencyMode, 1),
                    (CODECAPI_AVEncMPVGOPSize, 0),
                ] {
                    // An encoder that refuses one of these still records.
                    let _ = codec.SetValue(&api, &VARIANT::from(value));
                }
                self.codec = Some(codec);
            }
            writer.BeginWriting().map_err(classify)?;
            self.identify(&writer, hardware_encoders);
        }
        if !self.hardware && !self.options.allow_software {
            return Err(VideoError::Software);
        }
        if !self.gpu {
            self.staging = Some(self.d3d.staging(self.width, self.height).map_err(classify)?);
        }
        Ok(())
    }

    fn transforms(&self, writer: &IMFSinkWriter) -> Vec<(GUID, IMFTransform)> {
        let Ok(ex) = writer.cast::<IMFSinkWriterEx>() else { return Vec::new() };
        let transform = |index| {
            let (mut category, mut transform) = (GUID::zeroed(), None);
            unsafe { ex.GetTransformForStream(self.stream, index, Some(&mut category), &mut transform) }.ok()?;
            Some(transform.map(|transform| (category, transform)))
        };
        (0..8).map_while(transform).flatten().collect()
    }

    /// Turns off every video processor's frame rate conversion, so each frame keeps its capture time.
    fn keep_frame_times(&self, writer: &IMFSinkWriter) {
        for (category, transform) in self.transforms(writer) {
            if category != MFT_CATEGORY_VIDEO_PROCESSOR {
                continue;
            }
            let set = unsafe { transform.GetAttributes() }
                .and_then(|attributes| unsafe { attributes.SetUINT32(&MF_XVP_DISABLE_FRC, 1) });
            if let Err(e) = set {
                crate::log(format_args!("the video processor keeps converting the frame rate: {e}"));
            }
        }
    }

    /// Which encoder the sink writer loaded: one without a hardware vendor id is software, whatever was asked for.
    fn identify(&mut self, writer: &IMFSinkWriter, hardware_encoders: &[EncoderInfo]) {
        let transforms = self.transforms(writer).into_iter().rev();
        let found = transforms.filter(|(category, _)| *category == MFT_CATEGORY_VIDEO_ENCODER).map(|(_, t)| t).next();
        let (name, vendor) = match found.and_then(|t| unsafe { t.GetAttributes() }.ok()) {
            Some(attributes) => (
                Mf::string_attribute(&attributes, &MFT_FRIENDLY_NAME_Attribute),
                Mf::string_attribute(&attributes, &MFT_ENUM_HARDWARE_VENDOR_ID_Attribute),
            ),
            // No answer from the sink writer: trust the path it was given.
            None => (None, self.gpu.then(String::new)),
        };
        self.hardware = vendor.is_some();
        let by_vendor = vendor.as_deref().and_then(|v| {
            hardware_encoders
                .iter()
                .find(|e| !v.is_empty() && e.vendor.as_deref() == Some(v))
                .or(hardware_encoders.first())
        });
        self.encoder = name.or_else(|| by_vendor.map(|e| e.name.clone())).unwrap_or_else(|| match self.hardware {
            true => "Hardware H.264 encoder".into(),
            false => "H264 Encoder MFT".into(),
        });
    }

    /// A sample of `texture` at `boot`, captured at `captured` (earlier for a re-submit); it goes in once the next
    /// one, a re-submit or the end gives its duration.
    fn submit(&mut self, texture: &ID3D11Texture2D, boot: u64, captured: u64) -> Result<(), VideoError> {
        let start = *self.start_boot.get_or_insert(boot);
        let time = sample_time(boot.saturating_sub(start) as i64, self.last_time);
        let at = self.options.start_t + time as u64 / 10_000;
        if self.options.encoder_fail_at.is_some_and(|ms| at >= ms) {
            return Err(VideoError::Encoder("encoder-fail-at test switch".into()));
        }
        if self.options.disk_fail_at.is_some_and(|ms| at >= ms) {
            // The sink writer finds out when it next writes the file, as on a real full disk.
            self.disk_failing.store(true, Ordering::SeqCst);
        }
        if let Some((previous, previous_time)) = self.pending.take() {
            self.emit(&previous, previous_time, time - previous_time)?;
        }
        self.pending = Some((texture.clone(), time));
        self.last_time = Some(time);
        self.last_texture = Some((texture.clone(), captured));
        if self.held.as_ref().is_some_and(|(_, at)| *at <= captured) {
            self.held = None;
        }
        Ok(())
    }

    fn emit(&mut self, texture: &ID3D11Texture2D, time: i64, duration: i64) -> Result<(), VideoError> {
        let writer = self.writer.clone().ok_or(VideoError::Encoder("closed".into()))?;
        let buffer = self.buffer(texture)?;
        unsafe {
            let sample = self.mf.create_sample().map_err(classify)?;
            sample.AddBuffer(&buffer).map_err(classify)?;
            sample.SetSampleTime(time).map_err(classify)?;
            sample.SetSampleDuration(duration.max(1)).map_err(classify)?;
            match self.fragment_start {
                Some(start) if !self.fragment_full => self.fragment_full = time - start >= MIN_FRAGMENT,
                _ => {
                    if let Some(codec) = &self.codec {
                        let _ = codec.SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &VARIANT::from(1u32));
                    }
                    self.fragment_start = Some(time);
                    self.fragment_full = false;
                }
            }
            writer.WriteSample(self.stream, &sample).map_err(classify)?;
        }
        Ok(())
    }

    fn buffer(&self, texture: &ID3D11Texture2D) -> Result<IMFMediaBuffer, VideoError> {
        if self.gpu {
            let buffer = self.mf.create_dxgi_surface_buffer(texture).map_err(classify)?;
            unsafe {
                let len = buffer.cast::<IMF2DBuffer>().and_then(|b| b.GetContiguousLength()).map_err(classify)?;
                buffer.SetCurrentLength(len).map_err(classify)?;
            }
            return Ok(buffer);
        }
        let staging = self.staging.as_ref().ok_or(VideoError::Encoder("no staging texture".into()))?;
        let row = self.width as usize * 4;
        let len = (row * self.height as usize) as u32;
        let buffer = self.mf.create_memory_buffer(len).map_err(classify)?;
        unsafe {
            let mut data = std::ptr::null_mut();
            buffer.Lock(&mut data, None, None).map_err(classify)?;
            let copied = self.d3d.read_rows(staging, texture, self.width, self.height, |y, bytes| {
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), data.add(y * row), row);
            });
            let _ = buffer.Unlock();
            copied.map_err(classify)?;
            buffer.SetCurrentLength(len).map_err(classify)?;
        }
        Ok(buffer)
    }
}

impl PlatformWriter for VideoWriter {
    type Picture = Texture;

    fn write(&mut self, picture: &Texture, boot: u64) -> Result<(), VideoError> {
        self.submit(&picture.0, boot, boot)
    }

    fn hold(&mut self, picture: &Texture, boot: u64) {
        if self.last_texture.as_ref().is_none_or(|(_, at)| boot > *at) {
            self.held = Some((picture.0.clone(), boot));
        }
    }

    fn tick(&mut self, boot_now: u64) -> Result<(), VideoError> {
        let (Some(start), Some(last)) = (self.start_boot, self.last_time) else { return Ok(()) };
        if (boot_now.saturating_sub(start) as i64) - last < RESUBMIT {
            return Ok(());
        }
        if let Some((texture, boot)) = self.held.take() {
            return self.submit(&texture, boot, boot);
        }
        match self.last_texture.clone() {
            Some((texture, captured)) => self.submit(&texture, boot_now, captured),
            None => Ok(()),
        }
    }

    fn flush(&mut self) -> Result<(), VideoError> {
        match self.held.take() {
            Some((texture, boot)) => self.submit(&texture, boot, boot),
            None => Ok(()),
        }
    }

    fn finish(mut self) -> Result<u64, VideoError> {
        let mut result = Ok(());
        if let Some((texture, time)) = self.pending.take() {
            result = self.emit(&texture, time, LAST_DURATION);
        }
        if let Some(writer) = self.writer.take() {
            result = result.and(unsafe { writer.Finalize() }.map_err(classify));
        }
        let bytes = self.file_len();
        result.map(|()| bytes)
    }

    fn abandon(&mut self) -> u64 {
        self.pending = None;
        self.held = None;
        self.writer = None;
        self.codec = None;
        self.file_len()
    }

    fn encoder(&self) -> (&str, bool) {
        (&self.encoder, self.hardware)
    }

    fn video_size(&self) -> (u32, u32) {
        (self.video_width, self.video_height)
    }

    /// The `video` line's `t` plus the file's media time in the sink's units, in ms as `mp4::Index::to_ms` reads it.
    fn end_t(&self) -> u64 {
        let end = |last: i64| ((to_units(last) + LAST_UNITS) * 1_000 / TIMESCALE) as u64;
        self.options.start_t + self.last_time.map_or(0, end)
    }
}

pub struct WinVideoMaker {
    mf: &'static Mf,
    d3d: D3D,
}

impl WinVideoMaker {
    pub fn new(mf: &'static Mf, d3d: D3D) -> WinVideoMaker {
        WinVideoMaker { mf, d3d }
    }
}

impl VideoMaker for WinVideoMaker {
    type File = VideoWriter;

    /// Creates `path` (it must not exist) for frames of `width` x `height`; the video processor scales them to
    /// `caps::video_size`. On failure nothing stays at `path`.
    fn create(&mut self, path: &Path, width: u32, height: u32, opts: WriterOptions) -> Result<VideoWriter, VideoError> {
        self.make(Some(path), width, height, opts)
    }
}

impl WinVideoMaker {
    pub fn make(
        &mut self,
        path: Option<&Path>,
        width: u32,
        height: u32,
        opts: WriterOptions,
    ) -> Result<VideoWriter, VideoError> {
        let (mf, d3d, options) = (self.mf, &self.d3d, opts);
        let hardware_encoders = if options.no_hardware { Vec::new() } else { encoders::hardware_h264(mf) };
        if hardware_encoders.is_empty() && !options.allow_software {
            return Err(VideoError::Software);
        }
        let gpu = d3d.video && !hardware_encoders.is_empty() && !options.allow_software;
        if let Some(parent) = path.and_then(Path::parent) {
            std::fs::create_dir_all(parent).map_err(|e| match crate::disk::is_disk_full(&e) {
                true => VideoError::Disk(e.to_string()),
                false => VideoError::Encoder(format!("can't create the video folder: {e}")),
            })?;
        }
        let (video_width, video_height) = video_size(width, height);
        let mut writer = VideoWriter {
            mf,
            d3d: d3d.clone(),
            writer: None,
            stream: 0,
            codec: None,
            gpu,
            staging: None,
            width,
            height,
            video_width,
            video_height,
            start_boot: None,
            fragment_start: None,
            fragment_full: false,
            pending: None,
            last_time: None,
            last_texture: None,
            held: None,
            path: path.map(Path::to_path_buf),
            memory: None,
            encoder: String::new(),
            hardware: false,
            options,
            disk_failing: Arc::new(AtomicBool::new(false)),
        };
        writer.open(&hardware_encoders).inspect_err(|_| {
            writer.abandon();
            if let Some(path) = path {
                let _ = std::fs::remove_file(path);
            }
        })?;
        Ok(writer)
    }
}

fn pack(high: u32, low: u32) -> u64 {
    (u64::from(high) << 32) | u64::from(low)
}

/// Sorts a Media Foundation or Direct3D error into what the drop order needs.
fn classify(e: windows::core::Error) -> VideoError {
    let code = e.code().0 as u32;
    if is_device_lost(&e) {
        VideoError::DeviceLost
    } else if matches!(code, 0x8007_0070 | 0x8003_0070 | 0x8007_0027) {
        VideoError::Disk(format!("{code:#010x}"))
    } else {
        VideoError::Encoder(format!("{code:#010x} {}", e.message()))
    }
}
