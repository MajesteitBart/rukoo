//! Writes VideoToolbox H.264 samples with `voice_screen_files::fmp4`, a keyframe at each fragment boundary so
//! recovery discards just the open fragment. Frames of the video's size pass through; larger ones are scaled to
//! `caps::video_size` on the CPU.

use std::path::Path;

use voice_screen_files::caps::video_size;
use voice_screen_files::fmp4::{self, Mp4Writer};

use super::vt::{self, Encoder, Kind};
use crate::capture::mac::PixelBuffer;
use crate::disk;
use crate::platform::{VideoError, VideoMaker, VideoWriter, WriterOptions};

/// The longest a frame stays without a re-submit, in 100 ns: with the 250 ms tick, fragments end within 2 s.
const RESUBMIT: u64 = 2_500_000;

pub struct MacVideoWriter {
    mp4: Option<Mp4Writer>,
    encoder: Encoder,
    width: u32,
    height: u32,
    start_boot: Option<u64>,
    /// When the last frame was submitted and its picture, and the newest one held back, newer than it.
    last_boot: Option<u64>,
    last_picture: Option<PixelBuffer>,
    held: Option<(PixelBuffer, u64)>,
    /// The last presentation time handed to the encoder, in meeting ms: VideoToolbox needs them strictly increasing.
    last_pts: Option<u64>,
    /// The file's first sample, which must be a keyframe, is still to come.
    first: bool,
    options: WriterOptions,
    encoder_name: String,
    hardware: bool,
}

/// Makes video files, the encoder primed with a black frame in the frames' format: `420f` if `biplanar`, else BGRA.
pub struct MacVideoMaker {
    biplanar: bool,
}

impl MacVideoMaker {
    /// A frame of the video's own size goes to the encoder as it is; a larger one is scaled through BGRA.
    pub fn for_picture(first: &PixelBuffer) -> MacVideoMaker {
        let (width, height) = (first.width(), first.height());
        MacVideoMaker { biplanar: first.is_biplanar() && video_size(width & !1, height & !1) == (width, height) }
    }
}

impl VideoMaker for MacVideoMaker {
    type File = MacVideoWriter;

    /// Creates `path` (it must not exist); the video gets `caps::video_size`. On failure nothing stays at `path`.
    fn create(&mut self, path: &Path, width: u32, height: u32, opts: WriterOptions) -> Result<Self::File, VideoError> {
        let options = opts;
        let (video_width, video_height) = video_size(width, height);
        if video_width == 0 || video_height == 0 {
            return Err(VideoError::Encoder("the frame has no size".into()));
        }
        // Only the `software-encoder` switch allows Apple's software encoder, as on Windows.
        let software = options.allow_software;
        if !software && (options.no_hardware || !vt::hardware_available()) {
            return Err(VideoError::Software);
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| match disk::is_disk_full(&e) {
                true => VideoError::Disk(e.to_string()),
                false => VideoError::Encoder(format!("can't create the video folder: {e}")),
            })?;
        }
        let kind = if software { Kind::Software } else { Kind::Hardware };
        let mut encoder = Encoder::create(video_width, video_height, kind).map_err(VideoError::Encoder)?;
        // The file needs the SPS and PPS, which come with a first sample: one black frame in the frames' format.
        // Primed with BGRA, the SPS has no colour description and every `420f` frame is converted to video range
        // (about 3 ms a frame at 3456 x 2234); primed with `420f`, it signals full range and BT.709.
        let black = match self.biplanar {
            true => PixelBuffer::black_420f(video_width, video_height),
            false => PixelBuffer::new(video_width, video_height).inspect(|black| black.fill([0, 0, 0, 0xff])),
        };
        let black = black.ok_or_else(|| VideoError::Encoder("can't allocate the encoder's frame".into()))?;
        encoder.encode(&black, 0, true).map_err(VideoError::Encoder)?;
        let (sps, pps) =
            encoder.parameter_sets().ok_or_else(|| VideoError::Encoder("the encoder gave no parameter sets".into()))?;
        encoder.identify();
        // The encoder's own size is what the file declares, even when it differs from the ask.
        let (width, height) = encoder.size();
        let side = |side: u32, what: &str| {
            u16::try_from(side).map_err(|_| VideoError::Encoder(format!("the video is too {what} for the format")))
        };
        let mp4 = Mp4Writer::create(path, fmp4::TIMESCALE, side(width, "wide")?, side(height, "tall")?, &sps, &pps)
            .map_err(classify)?;
        let (encoder_name, hardware) = (encoder.description().0.to_string(), encoder.description().1);
        Ok(MacVideoWriter {
            mp4: Some(mp4),
            encoder,
            width,
            height,
            start_boot: None,
            last_boot: None,
            last_picture: None,
            held: None,
            // The priming frame went in at 0.
            last_pts: Some(0),
            first: true,
            options,
            encoder_name,
            hardware,
        })
    }
}

impl MacVideoWriter {
    /// The frame at the video's size, else scaled down to it through BGRA (only a monitor too large for the encoder).
    fn encoder_input(&self, picture: &PixelBuffer) -> Result<PixelBuffer, VideoError> {
        if (picture.width(), picture.height()) == (self.width, self.height) {
            return Ok(picture.clone());
        }
        let pixels = picture.pixels().ok_or_else(|| VideoError::Encoder("can't read the frame".into()))?;
        let scaled = crate::frames::upscale::scale_to(&pixels, self.width, self.height);
        PixelBuffer::from_pixels(&scaled).ok_or_else(|| VideoError::Encoder("can't make the encoder's frame".into()))
    }
}

impl VideoWriter for MacVideoWriter {
    type Picture = PixelBuffer;

    fn write(&mut self, picture: &PixelBuffer, boot: u64) -> Result<(), VideoError> {
        let start = *self.start_boot.get_or_insert(boot);
        let at = self.options.start_t + boot.saturating_sub(start) / 10_000;
        if self.options.encoder_fail_at.is_some_and(|fail| at >= fail) {
            return Err(VideoError::Encoder("encoder-fail-at test switch".into()));
        }
        if self.options.disk_fail_at.is_some_and(|fail| at >= fail) {
            // The next write of the file fails, as on a real full disk.
            return Err(VideoError::Disk("write-fail test switch".into()));
        }
        // A frame at or before the time before it (late after a re-submit, or at 0 after the priming frame) goes
        // in a millisecond after it, as the Windows writer keeps samples a unit apart.
        let at = match self.last_pts {
            Some(last) if at <= last => last + 1,
            _ => at,
        };
        let input = self.encoder_input(picture)?;
        let mp4 = self.mp4.as_mut().ok_or_else(|| VideoError::Encoder("the file is closed".into()))?;
        let sync = self.first || mp4.needs_keyframe(at);
        self.last_pts = Some(at);
        let samples = self.encoder.encode(&input, at, sync).map_err(VideoError::Encoder)?;
        // A frame the encoder dropped leaves no sample, so the next frame asks for the first keyframe again.
        self.first &= samples.is_empty();
        for sample in samples {
            mp4.add(at, sample.sync, &sample.data).map_err(classify)?;
        }
        self.last_picture = Some(picture.clone());
        self.last_boot = Some(boot);
        if self.held.as_ref().is_some_and(|(_, held)| *held <= boot) {
            self.held = None;
        }
        Ok(())
    }

    fn hold(&mut self, picture: &PixelBuffer, boot: u64) {
        if self.last_boot.is_none_or(|at| boot > at) {
            self.held = Some((picture.clone(), boot));
        }
    }

    fn tick(&mut self, boot_now: u64) -> Result<(), VideoError> {
        let (Some(_), Some(last)) = (self.start_boot, self.last_boot) else { return Ok(()) };
        if boot_now.saturating_sub(last) < RESUBMIT {
            return Ok(());
        }
        if let Some((picture, boot)) = self.held.take() {
            return self.write(&picture, boot);
        }
        match self.last_picture.clone() {
            Some(picture) => self.write(&picture, boot_now),
            None => Ok(()),
        }
    }

    fn flush(&mut self) -> Result<(), VideoError> {
        match self.held.take() {
            Some((picture, boot)) => self.write(&picture, boot),
            None => Ok(()),
        }
    }

    fn finish(mut self) -> Result<u64, VideoError> {
        self.mp4.take().map_or(Ok(0), |mp4| mp4.finish().map_err(classify))
    }

    fn abandon(&mut self) -> u64 {
        self.held = None;
        self.last_picture = None;
        self.mp4.take().map(|mp4| mp4.abandon()).unwrap_or(0)
    }

    fn encoder(&self) -> (&str, bool) {
        (&self.encoder_name, self.hardware)
    }

    fn video_size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn end_t(&self) -> u64 {
        self.options.start_t.max(self.mp4.as_ref().map(|mp4| mp4.end()).unwrap_or(0))
    }
}

/// Sorts an fMP4 writer error into what the drop order needs.
fn classify(e: fmp4::Error) -> VideoError {
    match &e {
        fmp4::Error::Io(io) if disk::is_disk_full(io) => VideoError::Disk(io.to_string()),
        fmp4::Error::Io(io) => VideoError::Encoder(format!("can't write the video file: {io}")),
        other => VideoError::Encoder(other.to_string()),
    }
}
