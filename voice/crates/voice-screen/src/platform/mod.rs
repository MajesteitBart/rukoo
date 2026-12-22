//! What the screen process needs from the computer it records, as traits with plain Rust types, so the
//! orchestration in `record` never names a graphics API, an encoder or an operating system: `windows.rs`
//! implements them with Direct3D, Media Foundation and WinRT, `macos.rs` with ScreenCaptureKit,
//! VideoToolbox and Vision.

use std::fmt;
use std::path::Path;
use std::sync::mpsc::SyncSender;
use std::sync::Arc;

use voice_screen_files::clock::Now;
use voice_screen_files::frames::Thumb;
use voice_screen_files::monitors::{MonitorInfo, WindowInfo};

use crate::args::TestSpec;
use crate::record::Ev;

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(windows)]
pub mod windows;

/// A captured frame: even `width` and `height` (an odd last column or row is cropped), `boot` when it was
/// composed in interrupt time, `dirty` the fraction its dirty regions cover where the platform reports
/// them, and the `generation` of its capture session, so frames of a stopped one are dropped.
#[derive(Clone)]
pub struct Frame<F> {
    pub picture: F,
    pub boot: u64,
    pub width: u32,
    pub height: u32,
    pub dirty: Option<f32>,
    pub generation: u64,
}

/// Why a platform call failed: whether the graphics device went, the platform's code for the log
/// (`0x887a0005`), and whether the platform itself refused this process the screen, as ScreenCaptureKit
/// does with a revoked grant the preflight may still read as given.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlatformError {
    pub device_lost: bool,
    pub code: String,
    pub message: String,
    pub permission: bool,
}

impl PlatformError {
    pub fn new(message: impl Into<String>) -> PlatformError {
        PlatformError { device_lost: false, code: String::new(), message: message.into(), permission: false }
    }
}

impl fmt::Display for PlatformError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.code.is_empty() {
            return f.write_str(&self.message);
        }
        write!(f, "{} {}", self.code, self.message)
    }
}

/// A capture of one monitor at a time; frames carry the `generation` it was started with.
pub trait Source: Send {
    fn start(&mut self, monitor: &MonitorInfo, generation: u64) -> Result<(), PlatformError>;
    /// Stops capturing. Frames already sent may still arrive; their generation is old.
    fn stop(&mut self);
    /// Read every tick while capturing: a stop the event queue may have lost, or a capture gone quiet.
    fn health(&mut self) -> Option<crate::record::CaptureStop> {
        None
    }
    /// The processes whose windows stay out from now on; a platform that can't filter by process ignores it.
    fn exclude(&mut self, _pids: &[u32]) {}
}

/// What a source needs besides its device: the test's synthetic screen, and the processes to leave out.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SourceOptions {
    pub test: Option<TestSpec>,
    pub exclude_pids: Vec<u32>,
    /// Only rolling replay asks Windows for borderless capture. Meetings keep the default.
    pub prefer_borderless: bool,
}

/// What ended a video file early.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VideoError {
    /// The disk is full (`0x80070070`, `STG_E_MEDIUMFULL`).
    Disk(String),
    Encoder(String),
    /// Only a software encoder would run, and the test switch doesn't allow one.
    Software,
    DeviceLost,
}

impl fmt::Display for VideoError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            VideoError::Disk(e) => write!(f, "the disk is full ({e})"),
            VideoError::Encoder(e) => write!(f, "the encoder failed ({e})"),
            VideoError::Software => f.write_str("no hardware H.264 encoder runs on this computer"),
            VideoError::DeviceLost => f.write_str("the graphics device was lost"),
        }
    }
}

/// How a file is made: `start_t` is the meeting time of media time 0, the rest the test faults
/// `software-encoder`, `no-hardware`, `encoder-fail-at` and `write-fail=video@` (`video::fault`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WriterOptions {
    pub allow_software: bool,
    pub no_hardware: bool,
    pub start_t: u64,
    pub encoder_fail_at: Option<u64>,
    pub disk_fail_at: Option<u64>,
    /// Frames come from files, faster than real time: the sink writer makes the caller wait for the encoder.
    pub from_files: bool,
}

/// One video file, driven by the encoder thread. A frame goes in when the next arrives, so a sample lasts
/// the real gap to the next; frames held back on a still screen aren't samples, and the newest of them
/// waits for the next re-submit.
pub trait VideoWriter: 'static {
    type Picture: Send;

    /// Writes the frame captured at `boot` once the next frame, a re-submit or the end gives its duration.
    fn write(&mut self, picture: &Self::Picture, boot: u64) -> Result<(), VideoError>;
    /// Keeps the frame for the next re-submit, unless the last frame written is newer.
    fn hold(&mut self, picture: &Self::Picture, boot: u64);
    /// After a quarter second without a sample the held frame goes in, or the last one again at `boot_now`,
    /// so a still screen still gets a keyframe and a fragment every 1 to 2 s.
    fn tick(&mut self, boot_now: u64) -> Result<(), VideoError>;
    /// Writes the held frame, so the file ends on the newest picture.
    fn flush(&mut self) -> Result<(), VideoError>;
    /// Writes the last frame, finalizes the file and returns its size; a writer that failed before is
    /// abandoned instead, readable up to its last fragment.
    fn finish(self) -> Result<u64, VideoError>
    where
        Self: Sized;
    /// Drops the writer without finalizing, as after an error; returns the bytes on disk.
    fn abandon(&mut self) -> u64;
    fn encoder(&self) -> (&str, bool);
    /// The video's own size, which may differ from the captured frame's.
    fn video_size(&self) -> (u32, u32);
    /// The meeting time where the file's last sample ends.
    fn end_t(&self) -> u64;
}

/// Makes video files with the platform's encoders and container, one at a time.
pub trait VideoMaker: Send + 'static {
    type File: VideoWriter;

    /// Creates `path` (it must not exist) for frames of `width` x `height`; on failure nothing stays there.
    fn create(
        &mut self,
        path: &Path,
        width: u32,
        height: u32,
        options: WriterOptions,
    ) -> Result<Self::File, VideoError>;
}

/// A frame's pixels, BGRA, rows top-down without padding.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pixels {
    pub bgra: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// Whether Media Foundation's GPU path can use a graphics device, and whether it is a software rasterizer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DeviceInfo {
    pub video: bool,
    pub warp: bool,
}

/// The text on an image file a crash left behind: its lines, no reader on this computer, or a failure.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ImageText {
    Text(Vec<String>),
    None,
    Failed,
}

/// Interrupt time in 100 ns units (counts sleep, every process shares it), the awake-only counter of the
/// orphan rule, so a computer that slept isn't a dead recorder, and the wall clock.
pub trait Clocks: Send + Sync {
    fn boot_100ns(&self) -> u64;
    fn awake_100ns(&self) -> u64;
    fn now(&self) -> Now;
    fn at_boot(&self, boot: u64) -> Now;
}

/// The monitors to record and the windows that say which one shows the call.
pub trait Displays: Send + Sync {
    /// Every monitor, synthetic ones when a test spec asks for them.
    fn list(&self, test: Option<&TestSpec>) -> Vec<MonitorInfo>;
    /// Top-level windows from the foreground one down; one of a process in `exclude_pids` counts as excluded
    /// from the recording, so a meeting started from that app picks the display behind it.
    fn z_order(&self, exclude_pids: &[u32]) -> Vec<WindowInfo>;
    fn cursor_monitor(&self) -> Option<String>;
    fn can_capture(&self) -> bool;
    /// Why this process may not capture the screen, naming the setting (macOS' Screen Recording); `None`
    /// where there is no such grant, and when it is given.
    fn missing_permission(&self) -> Option<String> {
        None
    }
}

/// Free space on the meeting folder's volume, for the drop floors.
pub trait Disk: Send + Sync {
    fn free_bytes(&self, path: &Path, test_file: Option<&Path>) -> Option<u64>;
    fn is_disk_full(&self, e: &std::io::Error) -> bool;
}

/// The JPEG of a saved frame at `voice_screen_files::frames`'s quality and maximum side, and its size.
pub trait Jpeg: Send + Sync {
    fn encode(&self, pixels: &Pixels) -> Result<(Vec<u8>, u32, u32), String>;
}

/// The text on a frame, read on this computer, in the language with the BCP-47 tag `language`.
pub trait Reader: Send {
    fn available(&self) -> bool;
    fn language(&self) -> Option<String>;
    /// The text lines on a saved frame, upscaled when small text reads better that way.
    fn read_pixels(&self, pixels: &Pixels) -> Result<Vec<String>, String>;
    /// An image file a crash left without a `frame` line: its text and its pixel size.
    fn read_image(&self, file: &[u8]) -> Result<(ImageText, (u32, u32)), String>;
}

/// The 1/8-scale luma thumbnail of a frame of `size`, which decides what is saved and what is encoded.
pub trait Thumbs {
    type Picture;

    fn size(&self) -> (u32, u32);
    fn thumb(&mut self, picture: &Self::Picture) -> Result<Thumb, PlatformError>;
}

/// Per-thread setup, such as COM's multithreaded apartment, on every thread that captures, encodes or reads.
pub trait ThreadInit: Send + Sync + 'static {
    fn init_thread(&self) {}
}

/// What the frame worker's threads need. The OCR thread calls `reader`, so the engine lives on that thread.
pub struct FrameIo {
    pub setup: Arc<dyn ThreadInit>,
    pub jpeg: Arc<dyn Jpeg>,
    pub disk: Arc<dyn Disk>,
    pub reader: Box<dyn FnOnce() -> Box<dyn Reader> + Send>,
}

/// The platform behind the screen process: the graphics device (or its equivalent, shared by capture,
/// thumbnails, pixels and video), the capture, thumbnails, pixels and the video writer.
pub trait Platform: Clone + Send + Sync + Sized + 'static {
    type Picture: Clone + Send + 'static;
    type Device: Clone + Send;
    type Thumbs: Thumbs<Picture = Self::Picture>;
    type Video: VideoWriter<Picture = Self::Picture>;

    /// The main thread's setup, before anything else: COM's apartment, DPI awareness.
    fn init(&self) {}
    fn thread_init(&self) -> Arc<dyn ThreadInit>;
    fn clocks(&self) -> &dyn Clocks {
        &crate::clock::OsClocks
    }
    fn displays(&self) -> &dyn Displays;
    fn disk(&self) -> Arc<dyn Disk> {
        Arc::new(crate::disk::OsDisk)
    }
    /// A new text reader, on the calling thread.
    fn reader(&self) -> Box<dyn Reader>;
    /// Whether the session is locked or on another desktop, so the screen shows the lock screen.
    fn locked(&self) -> bool;
    fn frame_io(&self) -> FrameIo;
    /// The graphics device: with video support when `want_video`, else without, else the software fallback.
    fn create_device(&self, want_video: bool, warp: bool) -> Result<Self::Device, PlatformError>;
    fn device_info(&self, device: &Self::Device) -> DeviceInfo;
    /// Whether the device was removed, even when no call has failed yet.
    fn device_removed(&self, _device: &Self::Device) -> bool {
        false
    }
    /// The graphics memory this process uses, for the measurements.
    fn device_memory(&self, _device: &Self::Device) -> Option<u64> {
        None
    }
    /// A capture of one monitor, real or the test's synthetic screen.
    fn source(
        &self,
        device: Self::Device,
        options: &SourceOptions,
        to_main: SyncSender<Ev<Self::Picture>>,
    ) -> Box<dyn Source>;
    fn thumbs(&self, device: &Self::Device, width: u32, height: u32) -> Result<Self::Thumbs, PlatformError>;
    /// Reads a captured frame back from the GPU, or its equivalent.
    fn pixels(&self, device: &Self::Device, frame: &Frame<Self::Picture>) -> Result<Pixels, PlatformError>;
    /// A maker for video files prepared for the file's `first` picture; `None` without any encoder.
    fn video_maker(
        &self,
        device: &Self::Device,
        first: &Self::Picture,
    ) -> Option<Box<dyn VideoMaker<File = Self::Video>>>;
}
