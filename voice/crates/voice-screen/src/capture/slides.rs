//! The synthetic screen's slide timing and monitors, shared by both platforms' canvases, which draw in memory only.
//! Like a real capture it sends frames only when the picture changes: a burst at each new slide, one per keystroke
//! with `type-every`, nothing in between unless `idle-every` sends the unchanged picture again; with `dirty` each
//! frame says what share of the screen changed since the frame before.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::SyncSender;
#[cfg(target_os = "macos")]
use std::sync::mpsc::TrySendError;
use std::sync::{Arc, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use voice_screen_files::monitors::MonitorInfo;

#[cfg(windows)]
use super::{d3d::D3D, synthetic::Canvas, Texture as Picture};
#[cfg(target_os = "macos")]
use super::{mac::PixelBuffer as Picture, synthetic_mac::Canvas};
use crate::args::TestSpec;
#[cfg(target_os = "macos")]
use crate::clock_mac::boot_100ns;
#[cfg(windows)]
use crate::clockwin::boot_100ns;
use crate::platform::{Frame, PlatformError, Source};
use crate::record::Ev;

/// Frames sent after each change, 66 ms apart, as a real screen sends while a slide draws.
const BURST: u32 = 5;
const FRAME_GAP: Duration = Duration::from_millis(66);
/// A keystroke's mark: a dark square on the 8-pixel grid of the 1/8-scale thumbnail, so it darkens two by two of
/// its pixels; `KEY_STEP` apart, in `KEY_ROWS` rows before typing starts again at the first.
const KEY: u32 = 16;
const KEY_STEP: u32 = 24;
const KEY_ROWS: u32 = 4;

/// The synthetic monitors: `\\.\SYNTHETIC1` … side by side, the first primary, each the size of the spec.
pub fn monitors(spec: &TestSpec) -> Vec<MonitorInfo> {
    (1..=spec.monitors.max(1))
        .map(|n| MonitorInfo {
            id: format!(r"\\.\SYNTHETIC{n}"),
            name: format!("Synthetic {n}"),
            x: ((n - 1) * spec.width) as i32,
            y: 0,
            width: spec.width,
            height: spec.height,
            primary: n == 1,
        })
        .collect()
}

/// One clock for the whole process, so a monitor switch or a new device doesn't start the slides again at 1.
fn epoch() -> Instant {
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    *EPOCH.get_or_init(Instant::now)
}

pub struct SyntheticSource {
    #[cfg(windows)]
    d3d: D3D,
    to_main: SyncSender<Ev<Picture>>,
    spec: TestSpec,
    worker: Option<(JoinHandle<()>, Arc<AtomicBool>)>,
}

pub fn new(#[cfg(windows)] d3d: D3D, to_main: SyncSender<Ev<Picture>>, spec: &TestSpec) -> SyntheticSource {
    epoch();
    SyntheticSource {
        #[cfg(windows)]
        d3d,
        to_main,
        spec: spec.clone(),
        worker: None,
    }
}

impl Source for SyntheticSource {
    fn start(&mut self, monitor: &MonitorInfo, generation: u64) -> Result<(), PlatformError> {
        self.stop();
        let index: u32 = monitor.id.trim_start_matches(r"\\.\SYNTHETIC").parse().unwrap_or(1);
        let stop = Arc::new(AtomicBool::new(false));
        #[cfg(windows)]
        let d3d = self.d3d.clone();
        let (to_main, spec, flag) = (self.to_main.clone(), self.spec.clone(), stop.clone());
        let thread = std::thread::Builder::new().name("synthetic-screen".into()).spawn(move || {
            #[cfg(windows)]
            crate::com::init_mta();
            run(
                #[cfg(windows)]
                d3d,
                to_main,
                spec,
                index,
                generation,
                flag,
            )
        });
        #[cfg(windows)]
        let handle = thread.map_err(|_| windows::core::Error::empty())?;
        #[cfg(target_os = "macos")]
        let handle = thread.map_err(|e| PlatformError::new(format!("can't start the synthetic screen: {e}")))?;
        self.worker = Some((handle, stop));
        Ok(())
    }

    fn stop(&mut self) {
        if let Some((handle, stop)) = self.worker.take() {
            stop.store(true, Ordering::SeqCst);
            let _ = handle.join();
        }
    }
}

impl Drop for SyntheticSource {
    fn drop(&mut self) {
        self.stop();
    }
}

fn run(
    #[cfg(windows)] d3d: D3D,
    to_main: SyncSender<Ev<Picture>>,
    spec: TestSpec,
    monitor: u32,
    generation: u64,
    stop: Arc<AtomicBool>,
) {
    let (width, height) = (spec.width & !1, spec.height & !1);
    let Some(mut canvas) = Canvas::new(width, height) else {
        crate::log("the synthetic screen couldn't make its canvas");
        return;
    };
    // Without `text=`, slides read "Screen <n>".
    let word = spec.text.clone().unwrap_or_else(|| "Screen".into());
    let millis = Duration::from_millis;
    // The slide shown, frames still to send, keystrokes typed on this slide, when the next is due, and the share of
    // the screen that changed since the last frame sent.
    let (mut shown, mut burst, mut typed, mut dirty, mut last_sent) = (0u64, 0u32, 0u32, 0f32, None::<Instant>);
    let mut next_key = spec.type_every_ms.map(|ms| Instant::now() + millis(ms));
    while !stop.load(Ordering::SeqCst) {
        let now = Instant::now();
        let slide = spec.change_every_ms.map_or(1, |every| 1 + now.duration_since(epoch()).as_millis() as u64 / every);
        if slide != shown {
            shown = slide;
            canvas.draw(&format!("{word} {slide}"), slide, monitor);
            (typed, burst, dirty) = (0, BURST, 1.0);
        }
        if let (Some(every), Some(at)) = (spec.type_every_ms, next_key) {
            if now >= at {
                next_key = Some(at + millis(every));
                dirty = (dirty + canvas.type_key(typed)).min(1.0);
                typed += 1;
                burst = burst.max(1);
            }
        }
        let idle = spec.idle_every_ms.is_some_and(|every| last_sent.is_some_and(|at| now - at >= millis(every)));
        if burst == 0 && idle {
            burst = 1;
        }
        if burst == 0 {
            std::thread::sleep(millis(20));
            continue;
        }
        burst -= 1;
        last_sent = Some(now);
        #[cfg(windows)]
        let picture = d3d.upload(width, height, canvas.pixels()).ok().map(Picture);
        #[cfg(target_os = "macos")]
        let picture = match spec.biplanar {
            true => Picture::from_pixels_420f(&canvas.pixels()),
            false => Picture::from_pixels(&canvas.pixels()),
        };
        let Some(picture) = picture else {
            let _ = to_main.try_send(Ev::DeviceLost(generation));
            return;
        };
        let frame =
            Frame { picture, boot: boot_100ns(), width, height, dirty: spec.dirty.then_some(dirty), generation };
        match to_main.try_send(Ev::Frame(frame)) {
            Ok(()) => dirty = 0.0,
            #[cfg(windows)]
            Err(_) => dirty = 0.0,
            // ScreenCaptureKit carries the dropped frame's changes into its next update.
            #[cfg(target_os = "macos")]
            Err(TrySendError::Full(_)) => {}
            #[cfg(target_os = "macos")]
            Err(TrySendError::Disconnected(_)) => return,
        }
        std::thread::sleep(FRAME_GAP);
    }
}

/// The rectangle of keystroke `n`, on the same 8-pixel thumbnail grid on either platform.
pub(super) fn key_rect(width: u32, height: u32, n: u32) -> Option<(u32, u32, u32, u32)> {
    let per_row = (width.saturating_sub(2 * 40) / KEY_STEP).max(1);
    let left = 40 + (n % per_row) * KEY_STEP;
    let top = ((height * 2 / 3) & !7) + (n / per_row % KEY_ROWS) * KEY_STEP;
    let (right, bottom) = ((left + KEY).min(width), (top + KEY).min(height));
    (right > left && bottom > top).then_some((left, top, right, bottom))
}
