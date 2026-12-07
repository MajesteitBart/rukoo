//! Which part of the screen recording stops when the disk fills, the encoder fails or the graphics device is lost, and
//! the free-space rule every other writer follows. Video stops below `VIDEO_MIN_FREE` free on the meeting folder's
//! volume, frames below `FRAMES_MIN_FREE`; video always goes first, a drop lasts the meeting, audio is never dropped.

use crate::journal::History;

pub const VIDEO_MIN_FREE: u64 = 4 << 30;
pub const FRAMES_MIN_FREE: u64 = 2 << 30;
pub const DISK_CHECK_MS: u64 = 5_000;
pub const ENCODER_RETRY_MS: u64 = 2_000;
pub const DEVICE_RETRIES: u32 = 2;
/// What another writer leaves free on top of the screen recording's floor.
pub const RESERVE_MARGIN: u64 = 2 << 30;

/// Whether another writer may put `bytes` on the meetings volume now: what stays free must cover the floor of the
/// screen recording that could be running (`VIDEO_MIN_FREE` while a meeting records) plus `RESERVE_MARGIN`.
pub fn reserve_ok(free: u64, bytes: u64, meeting_live: bool) -> bool {
    let floor = if meeting_live { VIDEO_MIN_FREE } else { FRAMES_MIN_FREE };
    bytes <= free && free - bytes >= floor + RESERVE_MARGIN
}

/// An enum whose variants have the journal's names: `as_str` and `parse`.
macro_rules! named {
    ($(#[$meta:meta])* $name:ident { $($variant:ident = $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum $name {
            $($variant),+
        }

        impl $name {
            pub fn as_str(self) -> &'static str {
                match self {
                    $($name::$variant => $text),+
                }
            }

            pub fn parse(text: &str) -> Option<$name> {
                match text {
                    $($text => Some($name::$variant),)+
                    _ => None,
                }
            }
        }
    };
}

named!(
    /// A part of the screen recording: the journal's `what`.
    Part { Video = "video", Frames = "frames" }
);

named!(
    /// Why a part was dropped: the journal's `reason` and the mark's `detail`. `Capture`: the platform's capture failed
    /// to start or stopped by itself too many times in a row.
    Reason { Disk = "disk", Encoder = "encoder", Device = "device", Capture = "capture" }
);

/// What has been dropped so far. Each `on_*` returns the drops it newly decided, video first; the caller journals
/// them in that order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DropState {
    pub video: Option<Reason>,
    pub frames: Option<Reason>,
    encoder_failures: u32,
    device_failures: u32,
    video_on: bool,
}

/// What to do after an encoder error or a device loss.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EncoderStep {
    /// Try again with a new device and a new file.
    Retry,
    Drop(Part, Reason),
    /// Nothing to do: the part is dropped already or was never on.
    Ignore,
}

impl DropState {
    /// Frames-only meetings: `video` stays `None`, but video counts as not recording.
    pub fn new(video_on: bool) -> DropState {
        DropState { video: None, frames: None, encoder_failures: 0, device_failures: 0, video_on }
    }

    /// The drops a resumed session inherits from the journal.
    pub fn from_history(h: &History, video_on: bool) -> DropState {
        let mut state = DropState::new(video_on);
        state.video = h.dropped_video.as_deref().and_then(Reason::parse);
        state.frames = h.dropped_frames.as_deref().and_then(Reason::parse);
        state
    }

    /// Whether video still records: on for the meeting and not dropped.
    pub fn video_recording(&self) -> bool {
        self.video_on && self.video.is_none()
    }

    pub fn set_video(&mut self, on: bool) {
        self.video_on = on;
    }

    pub fn frames_recording(&self) -> bool {
        self.frames.is_none()
    }

    /// The free bytes on the meeting folder's volume, checked every `DISK_CHECK_MS` and at capture start.
    pub fn on_free_bytes(&mut self, free: u64) -> Vec<(Part, Reason)> {
        let mut drops = Vec::new();
        if free < VIDEO_MIN_FREE {
            drops.extend(self.drop(Part::Video, Reason::Disk));
        }
        if free < FRAMES_MIN_FREE {
            drops.extend(self.drop(Part::Frames, Reason::Disk));
        }
        drops
    }

    /// A write failed with a full disk. A full disk under the frames ends the video too, first.
    pub fn on_disk_full(&mut self, part: Part) -> Vec<(Part, Reason)> {
        let mut drops: Vec<(Part, Reason)> = self.drop(Part::Video, Reason::Disk).into_iter().collect();
        if part == Part::Frames {
            drops.extend(self.drop(Part::Frames, Reason::Disk));
        }
        drops
    }

    /// First: `Retry`; second: `Drop(Video, Encoder)`.
    pub fn on_encoder_error(&mut self) -> EncoderStep {
        if !self.video_recording() {
            return EncoderStep::Ignore;
        }
        self.encoder_failures += 1;
        if self.encoder_failures == 1 {
            return EncoderStep::Retry;
        }
        self.step(Part::Video, Reason::Encoder)
    }

    /// No video encoder at all (no hardware encoder, or no Media Foundation): drops the video at once.
    pub fn on_no_encoder(&mut self) -> EncoderStep {
        self.step(Part::Video, Reason::Encoder)
    }

    /// Call it when the device is lost and each time creating a new one fails: `Retry` until `DEVICE_RETRIES`
    /// recreations failed, then one drop per call, video first, then `Ignore`. `on_device_recovered` starts again.
    pub fn on_device_lost(&mut self) -> EncoderStep {
        if self.all_dropped() {
            return EncoderStep::Ignore;
        }
        // The first call is the loss itself; every later one is a failed recreation.
        if self.device_failed() {
            return EncoderStep::Retry;
        }
        match self.step(Part::Video, Reason::Device) {
            EncoderStep::Ignore => self.step(Part::Frames, Reason::Device),
            step => step,
        }
    }

    /// A new device works but lacks the video support the lost one had, as a basic display driver while the real one
    /// restarts: a failed recreation for the video only. Once video is dropped or off, it suits the frames.
    pub fn on_device_without_video(&mut self) -> EncoderStep {
        if !self.video_recording() {
            return if self.frames_recording() { EncoderStep::Retry } else { EncoderStep::Ignore };
        }
        if self.device_failed() {
            return EncoderStep::Retry;
        }
        self.step(Part::Video, Reason::Device)
    }

    /// Counts a device failure; true while the retries last.
    fn device_failed(&mut self) -> bool {
        self.device_failures = self.device_failures.saturating_add(1);
        self.device_failures <= DEVICE_RETRIES
    }

    pub fn on_device_recovered(&mut self) {
        self.device_failures = 0;
    }

    /// Both parts stopped: the process writes `stop` with reason `dropped`.
    pub fn all_dropped(&self) -> bool {
        !self.video_recording() && !self.frames_recording()
    }

    fn step(&mut self, part: Part, reason: Reason) -> EncoderStep {
        self.drop(part, reason).map_or(EncoderStep::Ignore, |(part, reason)| EncoderStep::Drop(part, reason))
    }

    /// Drops `part` when it still records. Callers drop the video first.
    fn drop(&mut self, part: Part, reason: Reason) -> Option<(Part, Reason)> {
        let slot = match part {
            Part::Video if self.video_recording() => &mut self.video,
            Part::Frames if self.frames_recording() => &mut self.frames,
            _ => return None,
        };
        *slot = Some(reason);
        Some((part, reason))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1 << 30;

    #[test]
    fn video_goes_below_4_gib_and_frames_below_2_gib() {
        let mut s = DropState::new(true);
        assert_eq!(s.on_free_bytes(10 * GIB), vec![]);
        assert_eq!(s.on_free_bytes(VIDEO_MIN_FREE), vec![]);
        assert_eq!(s.on_free_bytes(VIDEO_MIN_FREE - 1), vec![(Part::Video, Reason::Disk)]);
        assert!(!s.all_dropped());
        // A drop lasts: more space doesn't bring the video back, and nothing is dropped twice.
        for free in [100 * GIB, 3 * GIB, FRAMES_MIN_FREE] {
            assert_eq!(s.on_free_bytes(free), vec![]);
        }
        assert_eq!(s.on_free_bytes(FRAMES_MIN_FREE - 1), vec![(Part::Frames, Reason::Disk)]);
        assert!(s.all_dropped());
        assert_eq!(s.on_free_bytes(0), vec![]);
        assert_eq!((s.video, s.frames), (Some(Reason::Disk), Some(Reason::Disk)));
    }

    #[test]
    fn a_full_disk_drops_what_it_hit_video_first() {
        let mut s = DropState::new(true);
        assert_eq!(s.on_disk_full(Part::Video), vec![(Part::Video, Reason::Disk)]);
        assert_eq!(s.on_disk_full(Part::Video), vec![]);
        assert!(s.frames_recording());
        let mut s = DropState::new(true);
        assert_eq!(s.on_disk_full(Part::Frames), vec![(Part::Video, Reason::Disk), (Part::Frames, Reason::Disk)]);
        assert!(s.all_dropped());
        let mut s = DropState::new(false);
        assert_eq!(s.on_disk_full(Part::Video), vec![]);
        assert_eq!(s.on_disk_full(Part::Frames), vec![(Part::Frames, Reason::Disk)]);
    }

    #[test]
    fn a_lost_device_is_retried_twice_then_both_parts_go() {
        use EncoderStep::{Drop, Ignore, Retry};
        let steps = |s: &mut DropState, n| (0..n).map(|_| s.on_device_lost()).collect::<Vec<_>>();
        // Lost, and both recreations fail.
        let mut s = DropState::new(true);
        let both = [Retry, Retry, Drop(Part::Video, Reason::Device), Drop(Part::Frames, Reason::Device), Ignore];
        assert_eq!(steps(&mut s, 5), both);
        assert!(s.all_dropped());
        // Losses that recover each time never drop anything.
        let mut s = DropState::new(true);
        for _ in 0..5 {
            assert_eq!(s.on_device_lost(), Retry);
            s.on_device_recovered();
        }
        assert!(!s.all_dropped());
        // Frames only: frames go once the retries are spent.
        let mut s = DropState::new(false);
        assert_eq!(steps(&mut s, 4), [Retry, Retry, Drop(Part::Frames, Reason::Device), Ignore]);
        // Video dropped for the encoder earlier: the device loss only takes the frames.
        let mut s = DropState::new(true);
        s.on_no_encoder();
        assert_eq!(steps(&mut s, 3)[2], Drop(Part::Frames, Reason::Device));
        assert_eq!(s.video, Some(Reason::Encoder));
    }

    #[test]
    fn a_resumed_session_inherits_the_drops() {
        let h = History { dropped_video: Some("encoder".into()), ..History::default() };
        let s = DropState::from_history(&h, true);
        assert_eq!((s.video, s.frames), (Some(Reason::Encoder), None));
        assert!(!s.video_recording() && s.frames_recording());
        let h =
            History { dropped_video: Some("disk".into()), dropped_frames: Some("disk".into()), ..History::default() };
        assert!(DropState::from_history(&h, true).all_dropped());
        // Frames only with nothing dropped.
        let s = DropState::from_history(&History::default(), false);
        assert!(!s.video_recording() && s.frames_recording());
        // A reason this version doesn't know isn't a drop.
        let h = History { dropped_video: Some("gremlins".into()), ..History::default() };
        assert!(DropState::from_history(&h, true).video_recording());
    }
}
