//! The macOS backend: Core Video pixel buffers, the synthetic screen for tests, VideoToolbox for video,
//! Vision for text, ImageIO for JPEG and Core Graphics for the displays. The real screen is ScreenCaptureKit,
//! which needs the Screen Recording grant; `Displays::missing_permission` checks it without asking for it.

use std::sync::mpsc::SyncSender;
use std::sync::Arc;

use voice_screen_files::monitors::{MonitorInfo, WindowInfo};

use super::{
    DeviceInfo, Displays, Frame, FrameIo, Jpeg, Pixels, Platform, PlatformError, Reader, Source, SourceOptions,
    ThreadInit, VideoMaker,
};
use crate::args::TestSpec;
use crate::capture::mac::PixelBuffer;
use crate::capture::sck::{self, ScreenSource};
use crate::capture::{monitors_mac, session_mac, synthetic_mac};
use crate::frames::jpeg_mac;
use crate::frames::ocr_vision::VisionReader;
use crate::frames::thumb_mac::Thumbnailer;
use crate::record::Ev;
use crate::video::writer_mac::{MacVideoMaker, MacVideoWriter};

/// The screen process's backend on macOS.
#[derive(Clone)]
pub struct MacPlatform;

/// macOS' "graphics device": the encoder and the display aren't one object, so it only says whether
/// VideoToolbox has a hardware encoder, which the video's recovery rules ask about. It is never removed.
#[derive(Clone, Debug)]
pub struct MacDevice {
    pub video: bool,
}

impl Platform for MacPlatform {
    type Picture = PixelBuffer;
    type Device = MacDevice;
    type Thumbs = Thumbnailer;
    type Video = MacVideoWriter;

    fn thread_init(&self) -> Arc<dyn ThreadInit> {
        Arc::new(MacThreadInit)
    }

    fn displays(&self) -> &dyn Displays {
        &MacDisplays
    }

    fn reader(&self) -> Box<dyn Reader> {
        Box::new(VisionReader::new())
    }

    fn locked(&self) -> bool {
        session_mac::locked()
    }

    fn frame_io(&self) -> FrameIo {
        let reader = Box::new(|| Box::new(VisionReader::new()) as Box<dyn Reader>);
        FrameIo { setup: self.thread_init(), jpeg: Arc::new(MacJpeg), disk: self.disk(), reader }
    }

    fn create_device(&self, want_video: bool, _warp: bool) -> Result<MacDevice, PlatformError> {
        // A capture hands over pixel buffers; video support means VideoToolbox's hardware H.264 encoder.
        Ok(MacDevice { video: want_video && crate::video::vt::hardware_available() })
    }

    fn device_info(&self, device: &MacDevice) -> DeviceInfo {
        DeviceInfo { video: device.video, warp: false }
    }

    fn source(
        &self,
        _device: MacDevice,
        options: &SourceOptions,
        to_main: SyncSender<Ev<PixelBuffer>>,
    ) -> Box<dyn Source> {
        match &options.test {
            Some(spec) => Box::new(synthetic_mac::new(to_main, spec)),
            None => Box::new(ScreenSource::new(to_main, options.exclude_pids.clone())),
        }
    }

    fn thumbs(&self, _device: &MacDevice, width: u32, height: u32) -> Result<Thumbnailer, PlatformError> {
        Ok(Thumbnailer::new(width, height))
    }

    fn pixels(&self, _device: &MacDevice, frame: &Frame<PixelBuffer>) -> Result<Pixels, PlatformError> {
        frame.picture.pixels().ok_or_else(|| PlatformError::new("can't read the frame's pixels"))
    }

    fn video_maker(&self, _device: &MacDevice, first: &PixelBuffer) -> Option<Box<dyn VideoMaker<File = Self::Video>>> {
        Some(Box::new(MacVideoMaker::for_picture(first)))
    }
}

/// The monitors Core Graphics lists (synthetic ones for a test spec), and the windows and cursor that decide
/// which monitor to record.
struct MacDisplays;

impl Displays for MacDisplays {
    fn list(&self, test: Option<&TestSpec>) -> Vec<MonitorInfo> {
        test.map_or_else(monitors_mac::list, synthetic_mac::monitors)
    }

    fn z_order(&self, exclude_pids: &[u32]) -> Vec<WindowInfo> {
        // The windows the stream's filter leaves out: this process and Voice's, the pids named, and Rukoo and
        // Voice by bundle id, from the owners' executables, so the choice never waits on ScreenCaptureKit.
        monitors_mac::z_order_without(&ScreenSource::excluded_pids(exclude_pids), &sck::EXCLUDED_BUNDLES)
    }

    fn cursor_monitor(&self) -> Option<String> {
        monitors_mac::cursor_monitor()
    }

    fn can_capture(&self) -> bool {
        // ScreenCaptureKit is part of the system; whether this process may use it is the grant.
        true
    }

    fn missing_permission(&self) -> Option<String> {
        monitors_mac::permission_error(monitors_mac::has_permission())
    }
}

/// Frames as JPEG through ImageIO.
struct MacJpeg;

impl Jpeg for MacJpeg {
    fn encode(&self, pixels: &Pixels) -> Result<(Vec<u8>, u32, u32), String> {
        jpeg_mac::encode(pixels).map_err(|e| format!("JPEG encoding failed: {e}"))
    }
}

/// Nothing to set up per thread: Vision and VideoToolbox live on the threads that use them.
struct MacThreadInit;

impl ThreadInit for MacThreadInit {}
