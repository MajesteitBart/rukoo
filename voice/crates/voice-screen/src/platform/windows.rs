//! The Windows backend: Direct3D 11 for capture, thumbnails and pixels, Media Foundation for video, and
//! WinRT for JPEG and OCR.

use std::sync::mpsc::SyncSender;
use std::sync::Arc;

use voice_screen_files::monitors::{MonitorInfo, WindowInfo};

use super::{
    DeviceInfo, Displays, Frame, FrameIo, Jpeg, Pixels, Platform, PlatformError, Reader, Source, SourceOptions,
    ThreadInit, VideoMaker,
};
use crate::args::TestSpec;
use crate::capture::d3d::{self, is_device_lost, D3D};
use crate::capture::{monitors_win, session, synthetic, wgc, Texture};
use crate::com::{hresult, init_mta};
use crate::frames::thumb::Thumbnailer;
use crate::frames::{jpeg, ocr};
use crate::record::Ev;
use crate::video::writer::WinVideoMaker;

impl From<windows::core::Error> for PlatformError {
    fn from(e: windows::core::Error) -> PlatformError {
        PlatformError { device_lost: is_device_lost(&e), code: hresult(&e), message: e.message(), permission: false }
    }
}

/// The screen process's backend on Windows.
#[derive(Clone)]
pub struct WindowsPlatform;

impl Platform for WindowsPlatform {
    type Picture = Texture;
    type Device = D3D;
    type Thumbs = Thumbnailer;
    type Video = crate::video::writer::VideoWriter;

    fn init(&self) {
        init_mta();
        crate::com::dpi_aware();
    }

    fn thread_init(&self) -> Arc<dyn ThreadInit> {
        Arc::new(WinThreadInit)
    }

    fn displays(&self) -> &dyn Displays {
        &WinDisplays
    }

    fn reader(&self) -> Box<dyn Reader> {
        init_mta();
        Box::new(ocr::Ocr::new())
    }

    fn locked(&self) -> bool {
        session::locked()
    }

    fn frame_io(&self) -> FrameIo {
        let platform = self.clone();
        let reader = Box::new(move || platform.reader());
        FrameIo { setup: self.thread_init(), jpeg: Arc::new(WinJpeg), disk: self.disk(), reader }
    }

    fn create_device(&self, want_video: bool, warp: bool) -> Result<D3D, PlatformError> {
        Ok(d3d::create(want_video, warp)?)
    }

    fn device_info(&self, device: &D3D) -> DeviceInfo {
        DeviceInfo { video: device.video, warp: device.warp }
    }

    fn device_removed(&self, device: &D3D) -> bool {
        device.removed()
    }

    fn device_memory(&self, device: &D3D) -> Option<u64> {
        device.memory_in_use()
    }

    fn source(&self, device: D3D, options: &SourceOptions, to_main: SyncSender<Ev<Texture>>) -> Box<dyn Source> {
        // Windows leaves Rukoo out through Rukoo's own content protection, so the exclusions are ignored here.
        match &options.test {
            Some(spec) => Box::new(synthetic::new(device, to_main, spec)),
            None => Box::new(wgc::new(device, to_main, options.prefer_borderless)),
        }
    }

    fn thumbs(&self, device: &D3D, width: u32, height: u32) -> Result<Thumbnailer, PlatformError> {
        Ok(Thumbnailer::new(device, width, height)?)
    }

    fn pixels(&self, device: &D3D, frame: &Frame<Texture>) -> Result<Pixels, PlatformError> {
        Ok(jpeg::pixels(device, frame)?)
    }

    fn video_maker(&self, device: &D3D, _first: &Texture) -> Option<Box<dyn VideoMaker<File = Self::Video>>> {
        Some(Box::new(WinVideoMaker::new(crate::video::mf::shared()?, device.clone())))
    }
}

/// The monitors, the window Z-order and the cursor, as Windows reports them.
struct WinDisplays;

impl Displays for WinDisplays {
    fn list(&self, test: Option<&TestSpec>) -> Vec<MonitorInfo> {
        test.map_or_else(monitors_win::list, synthetic::monitors)
    }

    fn z_order(&self, _exclude_pids: &[u32]) -> Vec<WindowInfo> {
        monitors_win::z_order()
    }

    fn cursor_monitor(&self) -> Option<String> {
        monitors_win::cursor_monitor()
    }

    fn can_capture(&self) -> bool {
        wgc::supported()
    }
}

/// Frames as JPEG through WinRT's bitmap encoder.
struct WinJpeg;

impl Jpeg for WinJpeg {
    fn encode(&self, pixels: &Pixels) -> Result<(Vec<u8>, u32, u32), String> {
        let encoded = jpeg::bitmap(pixels).and_then(|bitmap| jpeg::encode(&bitmap));
        encoded.map_err(|e| format!("JPEG encoding failed: {}", hresult(&e)))
    }
}

/// COM's multithreaded apartment, which every thread that captures, encodes or reads joins.
struct WinThreadInit;

impl ThreadInit for WinThreadInit {
    fn init_thread(&self) {
        init_mta();
    }
}
