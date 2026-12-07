//! `screen/journal.jsonl`: the screen process's append-only journal, of which it is the only writer. One JSON object
//! per line, `kind` first, each written with a single write and a trailing newline. A reader ignores a last line
//! without a newline and any line that doesn't parse, as for `timeline.jsonl`. `t` is meeting time in ms.

use std::collections::BTreeSet;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;
use voice_audio::writer_lock::{exclusive_writer, held_by_another_writer, lock_writer};

use serde::{Deserialize, Serialize};

use crate::follow::{self, Follower};
use crate::paths;

/// The version of the screen folder format, in `session` lines.
pub const FORMAT_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Line {
    /// The process starts recording: `mode` `off`, `frames` or `video`; `anchor` `boot` or `wall`, the clock the
    /// mapping uses; `screen` the crate version.
    Session {
        t: u64,
        wall: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        boot: Option<u64>,
        session: u64,
        pid: u32,
        resumed: bool,
        version: u32,
        mode: String,
        anchor: String,
        screen: String,
    },
    /// A user changes capture without ending the screen process or dropping a part.
    Mode { t: u64, id: String, mode: String, reason: String },
    /// Capture moves to a monitor. `reason`: `start`, `resume`, `user`, `lost`.
    Monitor { t: u64, id: String, name: String, width: u32, height: u32, primary: bool, reason: String },
    /// The first frame of a capture session arrived (start, switch, unlock, resume).
    Capture { t: u64, wall: u64, monitor: String, width: u32, height: u32 },
    /// A video file starts; its media time 0 is meeting time `t`.
    Video { t: u64, seq: u64, file: String, width: u32, height: u32, fps: u32, encoder: String, hardware: bool },
    /// A video file ended at its last sample's end. `reason`: `pause`, `lock`, `monitor`, `resize`, `clock`, `stop`,
    /// `error`, `disk`, `crash`.
    VideoEnd { t: u64, seq: u64, reason: String, bytes: u64 },
    /// A frame was saved and read, written after OCR. `ocr`: `ok`, `none`, `skipped`, `failed`.
    Frame {
        t: u64,
        id: String,
        file: String,
        width: u32,
        height: u32,
        text: String,
        ocr: String,
        language: Option<String>,
    },
    /// A part stopped for the rest of the meeting. `what`: `video`, `frames`; `reason`: `disk`, `encoder`, `device`.
    Dropped { t: u64, what: String, reason: String },
    /// The D3D device was removed or reset; the next `capture` ends the gap.
    DeviceLost { t: u64 },
    /// No monitor is left to record, or a pinned one went away; the next `capture` ends the wait.
    NoMonitor { t: u64 },
    /// macOS' Screen Recording grant is off or was revoked; written just before the `dropped` lines that end the
    /// screen part, so a reader can tell them from a lost graphics device. The audio is not affected.
    NoPermission { t: u64 },
    /// The user stopped the capture from the system's own control, such as macOS' menu bar button for screen sharing;
    /// written just before the `dropped` lines, in place of `no_permission`. The audio is not affected.
    StoppedByUser { t: u64 },
    /// The session locked or disconnected.
    Lock { t: u64 },
    /// The session came back.
    Unlock { t: u64 },
    /// Every 2 s.
    Heartbeat {
        t: u64,
        wall: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        boot: Option<u64>,
        frames: u64,
        video_bytes: u64,
    },
    /// Written by a resumed session: the dead one was last seen at `last_seen`.
    Crash { t: u64, last_seen: u64 },
    /// Nothing follows. `reason`: `meeting`, `dropped`, `failed`, `interrupted`.
    Stop { t: u64, reason: String },
    /// A kind this version doesn't know.
    #[serde(other)]
    Unknown,
}

impl Line {
    /// The line's meeting time, or `None` for an unknown kind.
    pub fn t(&self) -> Option<u64> {
        match self {
            Line::Session { t, .. }
            | Line::Mode { t, .. }
            | Line::Monitor { t, .. }
            | Line::Capture { t, .. }
            | Line::Video { t, .. }
            | Line::VideoEnd { t, .. }
            | Line::Frame { t, .. }
            | Line::Dropped { t, .. }
            | Line::DeviceLost { t }
            | Line::NoMonitor { t }
            | Line::NoPermission { t }
            | Line::StoppedByUser { t }
            | Line::Lock { t }
            | Line::Unlock { t }
            | Line::Heartbeat { t, .. }
            | Line::Crash { t, .. }
            | Line::Stop { t, .. } => Some(*t),
            Line::Unknown => None,
        }
    }
}

/// The journal's one writer.
#[derive(Debug)]
pub struct JournalWriter {
    file: File,
}

impl JournalWriter {
    /// Opens the journal, and `screen/`, as the exclusive writer (`Busy` when another holds it) and cuts a last line
    /// without a newline. Readers take no lock, so `JournalReader` keeps following it.
    pub fn open(meeting: &Path) -> Result<JournalWriter, OpenError> {
        let busy_or = |e: io::Error| if held_by_another_writer(&e) { OpenError::Busy } else { OpenError::Io(e) };
        std::fs::create_dir_all(paths::screen_dir(meeting)).map_err(OpenError::Io)?;
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true);
        exclusive_writer(&mut options);
        let mut file = options.open(paths::journal_path(meeting)).map_err(busy_or)?;
        lock_writer(&file).map_err(busy_or)?;
        let mut text = Vec::new();
        file.read_to_end(&mut text).map_err(OpenError::Io)?;
        if text.last().is_some_and(|&b| b != b'\n') {
            // A writer killed mid-write left half a line; readers ignore it, and the next line
            // must not run into it.
            let keep = text.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
            file.set_len(keep as u64).map_err(OpenError::Io)?;
        }
        file.seek(SeekFrom::End(0)).map_err(OpenError::Io)?;
        Ok(JournalWriter { file })
    }

    /// One write, with a trailing newline.
    pub fn write(&mut self, line: &Line) -> io::Result<()> {
        let mut bytes = serde_json::to_vec(line)?;
        bytes.push(b'\n');
        self.file.write_all(&bytes)
    }

    /// Flushes the journal to disk; a failure shows up again at the next write.
    pub fn sync(&mut self) {
        let _ = self.file.sync_data();
    }
}

#[derive(Debug)]
pub enum OpenError {
    /// Another screen process writes this journal.
    Busy,
    Io(io::Error),
}

impl std::fmt::Display for OpenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            OpenError::Busy => f.write_str("another screen process writes this journal"),
            OpenError::Io(e) => write!(f, "can't open the screen journal: {e}"),
        }
    }
}

impl std::error::Error for OpenError {}

/// Follows a growing journal: each `poll` returns the complete lines written since the last.
#[derive(Debug)]
pub struct JournalReader {
    follower: Follower,
}

impl JournalReader {
    pub fn new(meeting: &Path) -> JournalReader {
        JournalReader { follower: Follower::new(paths::journal_path(meeting)) }
    }

    /// A missing journal reads as no lines yet; one replaced by a shorter one, as a restore can do, is read again.
    pub fn poll(&mut self) -> io::Result<Vec<Line>> {
        self.follower.poll()
    }
}

/// Every complete line of the journal. A missing journal reads as no lines.
pub fn read_all(meeting: &Path) -> io::Result<Vec<Line>> {
    follow::read_all(&paths::journal_path(meeting))
}

/// What a journal says about the sessions that wrote it, for `--resume`, `finalize` and the supervisor.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct History {
    pub sessions: u64,
    /// The highest `t` of any line.
    pub last_seen: u64,
    pub last_video_seq: u64,
    /// The video file without a `video_end`: seq, relative file.
    pub open_video: Option<(u64, String)>,
    /// The reason of a `dropped` line for each part, and of the `stop` line.
    pub dropped_video: Option<String>,
    pub dropped_frames: Option<String>,
    pub stopped: Option<String>,
    /// The `mode` of the last `session` or `mode` line.
    pub mode: Option<String>,
    /// The `t` of a `lock` without an `unlock` after it.
    pub locked_since: Option<u64>,
    /// The relative files of every `frame` line.
    pub journaled_frames: BTreeSet<String>,
}

impl History {
    pub fn from_lines(lines: &[Line]) -> History {
        let mut h = History::default();
        for line in lines {
            h.last_seen = h.last_seen.max(line.t().unwrap_or(0));
            match line {
                Line::Session { session, mode, .. } => {
                    h.sessions = h.sessions.max(*session);
                    h.mode = Some(mode.clone());
                }
                Line::Mode { mode, .. } => h.mode = Some(mode.clone()),
                Line::Video { seq, file, .. } => {
                    h.last_video_seq = h.last_video_seq.max(*seq);
                    h.open_video = Some((*seq, file.clone()));
                }
                Line::VideoEnd { seq, .. } if h.open_video.as_ref().is_some_and(|(open, _)| open == seq) => {
                    h.open_video = None
                }
                Line::Frame { file, .. } => {
                    h.journaled_frames.insert(file.clone());
                }
                Line::Dropped { what, reason, .. } if what == "video" => h.dropped_video = Some(reason.clone()),
                Line::Dropped { what, reason, .. } if what == "frames" => h.dropped_frames = Some(reason.clone()),
                Line::Lock { t } => {
                    h.locked_since.get_or_insert(*t);
                }
                Line::Unlock { .. } => h.locked_since = None,
                Line::Stop { reason, .. } => h.stopped = Some(reason.clone()),
                _ => {}
            }
        }
        h
    }
}
