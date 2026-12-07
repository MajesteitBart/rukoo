//! Which captured frames go to the video encoder, so the frame rate stays low while the screen is still (RUK-108 work
//! item 3): Windows can hand over 15 frames a second while nothing changes, as when a window kept out of the capture
//! redraws. A frame is sent when its dirty regions since the last one sent add up to `DIRTY_SKIP` (or there are none
//! to tell) and its thumbnail differs from the last sent by `STILL`. Others are held: the video writes the newest at
//! its next re-submit, so small changes such as typing still arrive. A frame between thumbnails (at most five a
//! second) follows what the last one showed.

use crate::frames::{changed_fraction, Thumb, DIRTY_SKIP, STILL};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Gate {
    /// The encoder takes the frame.
    Send,
    /// The video keeps it as its newest picture, for the next re-submit.
    Hold,
}

/// Pure: call `frame` for every captured frame of one video file, in order.
#[derive(Debug, Default)]
pub struct VideoGate {
    /// The file has a frame: its first one is always sent.
    started: bool,
    /// The thumbnail of the last frame sent with one.
    sent: Option<Thumb>,
    /// The dirty regions of the frames since the last one sent or seen to match it, added up.
    unsent: f32,
    /// What the last thumbnail showed: the screen moving.
    moving: bool,
}

impl VideoGate {
    pub fn new() -> VideoGate {
        VideoGate::default()
    }

    /// Whether `frame` needs the thumbnail of a frame whose dirty regions cover `dirty` of the screen.
    pub fn wants_thumb(&self, dirty: Option<f32>) -> bool {
        !self.started || self.sent.is_none() || dirty.is_none_or(|d| self.unsent + d >= DIRTY_SKIP)
    }

    /// A captured frame, with its thumbnail when the caller read one.
    pub fn frame(&mut self, dirty: Option<f32>, thumb: Option<&Thumb>) -> Gate {
        if !self.started {
            self.started = true;
            return self.send(thumb);
        }
        if let Some(d) = dirty {
            self.unsent += d;
            if self.unsent < DIRTY_SKIP {
                // Next to nothing changed since the frame sent last.
                self.moving = false;
                return Gate::Hold;
            }
        }
        match thumb {
            Some(thumb) => {
                self.moving = self.sent.as_ref().map_or(1.0, |sent| changed_fraction(sent, thumb)) >= STILL;
                if self.moving {
                    return self.send(Some(thumb));
                }
                // The same picture as the frame sent last, as far as a thumbnail tells.
                self.unsent = 0.0;
                Gate::Hold
            }
            None if self.moving => self.send(None),
            None => Gate::Hold,
        }
    }

    fn send(&mut self, thumb: Option<&Thumb>) -> Gate {
        if let Some(thumb) = thumb {
            self.sent = Some(thumb.clone());
        }
        self.unsent = 0.0;
        Gate::Send
    }
}
