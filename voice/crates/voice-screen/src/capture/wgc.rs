//! Windows.Graphics.Capture of one monitor. The free-threaded frame pool calls on a thread-pool thread; each frame
//! is copied into a texture the process owns. Meetings keep the Windows border. Replay requests permission to omit it.

use std::sync::mpsc::SyncSender;
use std::sync::{Arc, Mutex};

use voice_screen_files::monitors::MonitorInfo;
use windows::core::{factory, h, IInspectable, Interface};
use windows::Foundation::Metadata::ApiInformation;
use windows::Foundation::{TimeSpan, TypedEventHandler};
use windows::Graphics::Capture::{
    Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureAccess, GraphicsCaptureAccessKind,
    GraphicsCaptureDirtyRegionMode, GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus;
use windows::Win32::Graphics::Direct3D11::{ID3D11Texture2D, D3D11_BOX, D3D11_TEXTURE2D_DESC};
use windows::Win32::System::WinRT::Direct3D11::IDirect3DDxgiInterfaceAccess;
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;

use super::d3d::{is_device_lost, D3D};
use super::{monitors_win, CapturedFrame, Texture};
use crate::clockwin;
use crate::platform::{PlatformError, Source};
use crate::record::Ev;
use crate::video::size::even;

/// 15 fps at most: `MinUpdateInterval` where Windows has it (24H2), else frames closer than this are dropped here.
const MIN_INTERVAL_100NS: i64 = 660_000;

/// Which of the newer session properties this Windows has: setting a missing one fails on older builds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Features {
    pub cursor: bool,
    pub min_update_interval: bool,
    pub dirty_regions: bool,
}

pub fn features() -> Features {
    let session = h!("Windows.Graphics.Capture.GraphicsCaptureSession");
    let present = |name| ApiInformation::IsPropertyPresent(session, name).unwrap_or(false);
    Features {
        cursor: present(h!("IsCursorCaptureEnabled")),
        min_update_interval: present(h!("MinUpdateInterval")),
        dirty_regions: present(h!("DirtyRegionMode")),
    }
}

pub fn supported() -> bool {
    GraphicsCaptureSession::IsSupported().unwrap_or(false)
}

pub struct WgcSource {
    d3d: D3D,
    to_main: SyncSender<Ev<Texture>>,
    features: Features,
    prefer_borderless: bool,
    live: Option<Live>,
}

struct Live {
    item: GraphicsCaptureItem,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    frame_token: i64,
    closed_token: i64,
    handler: Arc<Mutex<Handler>>,
}

pub fn new(d3d: D3D, to_main: SyncSender<Ev<Texture>>, prefer_borderless: bool) -> WgcSource {
    WgcSource { d3d, to_main, features: features(), prefer_borderless, live: None }
}

fn request_borderless(session: &GraphicsCaptureSession) -> windows::core::Result<bool> {
    if !ApiInformation::IsPropertyPresent(
        h!("Windows.Graphics.Capture.GraphicsCaptureSession"),
        h!("IsBorderRequired"),
    )? {
        return Ok(false);
    }
    let access = GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless)?.join()?;
    if access != AppCapabilityAccessStatus::Allowed {
        return Ok(false);
    }
    session.SetIsBorderRequired(false)?;
    Ok(!session.IsBorderRequired()?)
}

impl Source for WgcSource {
    fn start(&mut self, monitor: &MonitorInfo, generation: u64) -> Result<(), PlatformError> {
        self.stop();
        let hmon = monitors_win::hmonitor(&monitor.id).ok_or_else(|| {
            windows::core::Error::new(windows::core::HRESULT(0x80070490u32 as i32), "the monitor isn't there")
        })?;
        let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
        let item: GraphicsCaptureItem = unsafe { interop.CreateForMonitor(hmon)? };
        let size = item.Size()?;
        let format = DirectXPixelFormat::B8G8R8A8UIntNormalized;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&self.d3d.winrt, format, 2, size)?;
        let session = pool.CreateCaptureSession(&item)?;
        // Borderless capture is optional. A denial or an older OS must not disable replay.
        if self.prefer_borderless && !request_borderless(&session).unwrap_or(false) {
            crate::log("rolling: Windows kept the capture border");
        }
        let Features { cursor, min_update_interval, dirty_regions } = self.features;
        if cursor {
            session.SetIsCursorCaptureEnabled(false)?;
        }
        if min_update_interval {
            session.SetMinUpdateInterval(TimeSpan { Duration: MIN_INTERVAL_100NS })?;
        }
        if dirty_regions {
            // The whole frame is drawn, and its dirty regions are reported.
            session.SetDirtyRegionMode(GraphicsCaptureDirtyRegionMode::ReportOnly)?;
        }
        let handler = Arc::new(Mutex::new(Handler {
            d3d: self.d3d.clone(),
            to_main: self.to_main.clone(),
            generation,
            size,
            last_boot: 0,
            throttle: !min_update_interval,
            dirty_regions,
            carried: 0.0,
            lost: false,
            stopped: false,
        }));
        let on_frame = handler.clone();
        let frame_token =
            pool.FrameArrived(&TypedEventHandler::<Direct3D11CaptureFramePool, IInspectable>::new(move |pool, _| {
                let pool = pool.ok()?;
                on_frame.lock().unwrap_or_else(|e| e.into_inner()).on_frame(pool)
            }))?;
        let to_main = self.to_main.clone();
        let closed_token = item.Closed(&TypedEventHandler::<GraphicsCaptureItem, IInspectable>::new(move |_, _| {
            let _ = to_main.try_send(Ev::CaptureClosed(generation));
            Ok(())
        }))?;
        session.StartCapture()?;
        self.live = Some(Live { item, pool, session, frame_token, closed_token, handler });
        Ok(())
    }

    fn stop(&mut self) {
        if let Some(live) = self.live.take() {
            live.handler.lock().unwrap_or_else(|e| e.into_inner()).stopped = true;
            let _ = live.pool.RemoveFrameArrived(live.frame_token);
            let _ = live.item.RemoveClosed(live.closed_token);
            let _ = live.session.Close();
            let _ = live.pool.Close();
        }
    }
}

impl Drop for WgcSource {
    fn drop(&mut self) {
        self.stop();
    }
}

struct Handler {
    d3d: D3D,
    to_main: SyncSender<Ev<Texture>>,
    generation: u64,
    size: SizeInt32,
    last_boot: u64,
    throttle: bool,
    dirty_regions: bool,
    /// The dirty share of frames that never reached the main thread, which goes with the next (spec 2.5).
    carried: f32,
    lost: bool,
    stopped: bool,
}

impl Handler {
    fn on_frame(&mut self, pool: &Direct3D11CaptureFramePool) -> windows::core::Result<()> {
        let frame = pool.TryGetNextFrame()?;
        let result = self.take(pool, &frame);
        let _ = frame.Close();
        if result.as_ref().is_err_and(|e| is_device_lost(e) || self.d3d.removed()) && !self.lost {
            self.lost = true;
            let _ = self.to_main.try_send(Ev::DeviceLost(self.generation));
        }
        result
    }

    fn take(&mut self, pool: &Direct3D11CaptureFramePool, frame: &Direct3D11CaptureFrame) -> windows::core::Result<()> {
        if self.stopped || self.lost {
            return Ok(());
        }
        let content = frame.ContentSize()?;
        if content.Width < 2 || content.Height < 2 {
            return Ok(());
        }
        if content != self.size {
            // The monitor changed resolution or orientation: the main thread ends the video file for it.
            pool.Recreate(&self.d3d.winrt, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, content)?;
            self.size = content;
            return Ok(());
        }
        let boot = clockwin::frame_boot(frame.SystemRelativeTime()?.Duration);
        let dirty = match self.dirty_regions {
            true => dirty_fraction(frame, content.Width as u32, content.Height as u32)
                .map(|d| (std::mem::take(&mut self.carried) + d).min(1.0)),
            false => None,
        };
        if self.throttle && self.last_boot != 0 && (boot as i64 - self.last_boot as i64) < MIN_INTERVAL_100NS {
            self.carried = dirty.unwrap_or(0.0);
            return Ok(());
        }
        let surface = frame.Surface()?;
        let access: IDirect3DDxgiInterfaceAccess = surface.cast()?;
        let source: ID3D11Texture2D = unsafe { access.GetInterface()? };
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { source.GetDesc(&mut desc) };
        let width = even((content.Width as u32).min(desc.Width));
        let height = even((content.Height as u32).min(desc.Height));
        // Until the copy is handed over, this frame's changes go with the next one.
        self.carried = dirty.unwrap_or(0.0);
        let texture = self.d3d.texture(width, height)?;
        let area = D3D11_BOX { left: 0, top: 0, front: 0, right: width, bottom: height, back: 1 };
        unsafe { self.d3d.context.CopySubresourceRegion(&texture, 0, 0, 0, 0, &source, 0, Some(&area)) };
        self.last_boot = boot;
        // A full queue means the main thread is behind: drop the frame rather than block, and carry its changes.
        let generation = self.generation;
        let frame = CapturedFrame { picture: Texture(texture), boot, width, height, dirty, generation };
        if self.to_main.try_send(Ev::Frame(frame)).is_ok() {
            self.carried = 0.0;
        }
        Ok(())
    }
}

/// The fraction of the frame the dirty rectangles cover, capped at 1 (they may overlap).
fn dirty_fraction(frame: &Direct3D11CaptureFrame, width: u32, height: u32) -> Option<f32> {
    let regions = frame.DirtyRegions().ok()?;
    let area =
        (&regions).into_iter().fold(0f64, |area, r| area + f64::from(r.Width.max(0)) * f64::from(r.Height.max(0)));
    Some((area / (f64::from(width) * f64::from(height))).min(1.0) as f32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::{windows::WindowsPlatform, Platform, SourceOptions};

    #[test]
    #[ignore = "requires a demo desktop and Windows permission for borderless capture"]
    fn replay_border_does_not_change_subsequent_meetings() {
        if std::env::var("VOICE_SCREEN_TEST_REAL_SCREEN").as_deref() != Ok("1") {
            eprintln!("skipped: needs VOICE_SCREEN_TEST_REAL_SCREEN=1 and demo windows on every display");
            return;
        }
        WindowsPlatform.init();
        let display = monitors_win::list().remove(0);
        let device = WindowsPlatform.create_device(false, false).unwrap();
        for (prefer_borderless, expected_border) in [(true, false), (SourceOptions::default().prefer_borderless, true)]
        {
            let (tx, rx) = std::sync::mpsc::sync_channel(2);
            let mut source = new(device.clone(), tx, prefer_borderless);
            source.start(&display, 1).unwrap();
            let frame = rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap();
            assert!(matches!(frame, Ev::Frame(_)));
            assert_eq!(source.live.as_ref().unwrap().session.IsBorderRequired().unwrap(), expected_border);
            source.stop();
        }
    }
}
