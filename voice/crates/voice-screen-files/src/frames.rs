//! When a frame is saved, the text kept with it, and the index of saved frames. A frame is saved when `CHANGE` of the
//! 1/8-scale luma pixels moved by over `PIXEL_DELTA` since the last saved one, once the screen is still for
//! `SETTLE_MS` or `MAX_PENDING_MS` after the change began, at most one per `MIN_GAP_MS` (`BUSY_GAP_MS` after
//! `BUSY_AFTER` saves in a row); always one at capture start, monitor switch, unlock and resume (`Saver::reset`).
//! Frames whose dirty regions, added up since the last thumbnail, cover under `DIRTY_SKIP` need no thumbnail.

use std::collections::HashMap;
use std::io;
use std::path::Path;

use crate::journal::{self, Line};

pub const PIXEL_DELTA: u8 = 16;
pub const CHANGE: f32 = 0.04;
/// Below this fraction of changed pixels between two captures the screen counts as still.
pub const STILL: f32 = 0.002;
pub const SETTLE_MS: u64 = 700;
pub const MAX_PENDING_MS: u64 = 3_000;
pub const MIN_GAP_MS: u64 = 3_000;
pub const BUSY_GAP_MS: u64 = 15_000;
pub const BUSY_AFTER: u32 = 10;
pub const DIRTY_SKIP: f32 = 0.01;
/// The most characters of text kept with a frame; `voice_protocol::MAX_FRAME_TEXT_CHARS`.
pub const MAX_TEXT_CHARS: usize = 8_000;
pub const JPEG_QUALITY: f32 = 0.75;
pub const JPEG_MAX_SIDE: u32 = 2560;

/// A 1/8-scale luma thumbnail, row by row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Thumb {
    pub width: u32,
    pub height: u32,
    pub luma: Vec<u8>,
}

/// The fraction of pixels that changed by more than `PIXEL_DELTA`; thumbnails of different sizes changed fully.
pub fn changed_fraction(a: &Thumb, b: &Thumb) -> f32 {
    let n = a.luma.len();
    if a.width != b.width || a.height != b.height || n != b.luma.len() {
        return 1.0;
    }
    if n == 0 {
        return 0.0;
    }
    a.luma.iter().zip(&b.luma).filter(|(x, y)| x.abs_diff(**y) > PIXEL_DELTA).count() as f32 / n as f32
}

/// A small webcam tile may change continuously. Keep the lower threshold for edits
/// spread across a slide or document, such as a line of typing.
fn worth_saving(saved: &Thumb, current: &Thumb) -> bool {
    let fraction = changed_fraction(saved, current);
    if fraction >= CHANGE {
        return true;
    }
    if fraction < 0.01 || current.width == 0 {
        return false;
    }
    let width = current.width as usize;
    let (mut left, mut right, mut top, mut bottom) = (width, 0, current.height as usize, 0);
    for (i, (a, b)) in saved.luma.iter().zip(&current.luma).enumerate() {
        if a.abs_diff(*b) > PIXEL_DELTA {
            let (x, y) = (i % width, i / width);
            (left, right, top, bottom) = (left.min(x), right.max(x), top.min(y), bottom.max(y));
            if (right - left + 1) * 2 >= width || (bottom - top + 1) * 2 >= current.height as usize {
                return true;
            }
        }
    }
    false
}

/// A frame's own thumbnail: the one read for it, else the last one when its dirty regions say nothing changed, so a
/// re-offer reads its own rather than measuring on an older picture.
pub fn own_thumb(read: Option<&Thumb>, dirty: Option<f32>, last: Option<&Thumb>) -> Option<Thumb> {
    read.or(last.filter(|_| dirty == Some(0.0))).cloned()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Skip,
    Save,
}

/// How often frames may be saved. A meeting saves the moments that matter; the rolling history follows along.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pace {
    pub min_gap: u64,
    pub busy_gap: u64,
    pub max_pending: u64,
}

impl Pace {
    /// At most one frame a second, also while the screen keeps changing.
    pub const HISTORY: Pace = Pace { min_gap: 1_000, busy_gap: 1_000, max_pending: 1_000 };
}

impl Default for Pace {
    fn default() -> Pace {
        Pace { min_gap: MIN_GAP_MS, busy_gap: BUSY_GAP_MS, max_pending: MAX_PENDING_MS }
    }
}

/// Decides which captured frames to save; pure, times in meeting ms. Offer every frame, a still screen re-offered on
/// a timer too (a pending change is saved once an offer finds the screen settled), with its thumbnail whenever
/// `needs_thumb` asks, and call `saved` with the thumbnail of each frame saved.
#[derive(Debug, Default)]
pub struct Saver {
    pace: Pace,
    /// The last saved frame, which changes are measured against.
    last_saved: Option<(u64, Thumb)>,
    /// When the last save happened, kept across `reset` for the pace.
    last_save_t: Option<u64>,
    /// The last thumbnail looked at, for telling a still screen.
    previous: Option<Thumb>,
    /// The dirty regions of the frames offered without a thumbnail since `previous`, added up.
    unseen: f32,
    /// A frame that needed its thumbnail came without one, so the next offer needs one.
    stale: bool,
    /// When a change against the last saved frame was first seen, and when the screen last moved.
    pending_since: Option<u64>,
    still_since: Option<u64>,
    /// Saves in a row that came at the current pace.
    streak: u32,
}

impl Saver {
    pub fn new() -> Saver {
        Saver::default()
    }

    pub fn with_pace(pace: Pace) -> Saver {
        Saver { pace, ..Saver::default() }
    }

    /// The next offer saves.
    pub fn reset(&mut self) {
        *self = Saver { pace: self.pace, last_save_t: self.last_save_t, streak: self.streak, ..Saver::default() };
    }

    /// Whether `offer` needs the thumbnail of a frame whose dirty regions cover `dirty` of the screen.
    pub fn needs_thumb(&self, dirty: Option<f32>) -> bool {
        self.previous.is_none() || self.stale || dirty.is_none_or(|d| self.unseen + d >= DIRTY_SKIP)
    }

    /// A captured frame at `t`, with its thumbnail when read. Without one it counts as the picture last looked at
    /// and its dirty regions add up, unless `needs_thumb` wanted one: then it is left for the next offer.
    pub fn offer(&mut self, t: u64, thumb: Option<&Thumb>, dirty: Option<f32>) -> Decision {
        match thumb {
            Some(thumb) => {
                if self.previous.as_ref().map_or(1.0, |p| changed_fraction(p, thumb)) >= STILL {
                    self.still_since = Some(t);
                }
                (self.previous, self.unseen, self.stale) = (Some(thumb.clone()), 0.0, false);
            }
            None if self.needs_thumb(dirty) => {
                self.stale = true;
                return Decision::Skip;
            }
            None => self.unseen += dirty.unwrap_or(0.0),
        }
        let still_since = *self.still_since.get_or_insert(t);
        let Some((saved_t, saved)) = &self.last_saved else { return Decision::Save };
        let Some(current) = self.previous.as_ref() else { return Decision::Skip };
        if !worth_saving(saved, current) {
            // Back to what was saved: nothing to save, and a later change starts afresh.
            self.pending_since = None;
            return Decision::Skip;
        }
        let pending_since = *self.pending_since.get_or_insert(t);
        let settled = t.saturating_sub(still_since) >= SETTLE_MS;
        let overdue = t.saturating_sub(pending_since) >= self.pace.max_pending;
        let paced = t.saturating_sub(*saved_t) >= self.gap();
        if (settled || overdue) && paced {
            Decision::Save
        } else {
            Decision::Skip
        }
    }

    /// The frame offered at `t` was saved, with `thumb` its own thumbnail to measure later changes against.
    pub fn saved(&mut self, t: u64, thumb: Thumb) {
        // A save within a short pace of the one before keeps the streak going; one after a quiet stretch ends it.
        self.streak = match self.last_save_t {
            Some(last) if t.saturating_sub(last) < self.gap() + self.pace.min_gap => self.streak.saturating_add(1),
            _ => 0,
        };
        (self.last_save_t, self.pending_since, self.unseen, self.stale) = (Some(t), None, 0.0, false);
        self.previous = Some(thumb.clone());
        self.last_saved = Some((t, thumb));
    }

    fn gap(&self) -> u64 {
        if self.streak >= BUSY_AFTER {
            self.pace.busy_gap
        } else {
            self.pace.min_gap
        }
    }
}

/// Trims each line, collapses runs of spaces, drops empty lines, joins with `\n` and cuts at `MAX_TEXT_CHARS`.
/// Stops at the cap, so a huge OCR answer costs no more than the text it keeps.
pub fn clean_text(raw_lines: &[String]) -> String {
    let mut out = String::new();
    let mut chars = 0;
    for line in raw_lines.iter().flat_map(|l| l.split(['\n', '\r'])) {
        let mut words = line.split_whitespace().peekable();
        if words.peek().is_none() {
            continue;
        }
        if !out.is_empty() {
            if chars + 1 > MAX_TEXT_CHARS {
                break;
            }
            out.push('\n');
            chars += 1;
        }
        for (i, word) in words.enumerate() {
            if i > 0 {
                if chars + 1 > MAX_TEXT_CHARS {
                    return out.trim_end().to_string();
                }
                out.push(' ');
                chars += 1;
            }
            for c in word.chars() {
                if chars == MAX_TEXT_CHARS {
                    return out.trim_end().to_string();
                }
                out.push(c);
                chars += 1;
            }
        }
    }
    out.trim_end().to_string()
}

/// A journaled frame; `file` is relative to the meeting folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FrameEntry {
    pub id: String,
    pub t: u64,
    pub file: String,
    pub width: u32,
    pub height: u32,
    pub text: String,
}

/// The journal's frames, sorted by `t`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FrameIndex {
    entries: Vec<FrameEntry>,
}

impl FrameIndex {
    /// The `frame` lines sorted by `t`; a frame journaled twice counts once, with its last line.
    pub fn from_lines(lines: &[Line]) -> FrameIndex {
        let mut entries: Vec<FrameEntry> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        for line in lines {
            let Line::Frame { t, id, file, width, height, text, .. } = line else { continue };
            let (id, t, file, width, height, text) = (id.clone(), *t, file.clone(), *width, *height, text.clone());
            let entry = FrameEntry { id: id.clone(), t, file, width, height, text };
            match at.get(&id) {
                Some(&i) => entries[i] = entry,
                None => {
                    at.insert(id, entries.len());
                    entries.push(entry);
                }
            }
        }
        entries.sort_by_key(|e| e.t);
        FrameIndex { entries }
    }

    pub fn load(meeting: &Path) -> io::Result<FrameIndex> {
        Ok(FrameIndex::from_lines(&journal::read_all(meeting)?))
    }

    /// The last frame with `t <= at`.
    pub fn at_or_before(&self, at: u64) -> Option<&FrameEntry> {
        self.entries.partition_point(|e| e.t <= at).checked_sub(1).map(|i| &self.entries[i])
    }
}
