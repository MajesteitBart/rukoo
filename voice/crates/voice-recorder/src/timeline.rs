//! `timeline.jsonl`: the meeting's append-only journal. The recorder is its only writer.
//!
//! Every line is one JSON object written with a single write and a trailing newline. A reader
//! ignores a last line without a newline and any line that doesn't parse.

use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;
use voice_audio::writer_lock::{exclusive_writer, lock_writer};

use serde::{Deserialize, Serialize};

pub const FILE_NAME: &str = "timeline.jsonl";
/// The version of the meeting folder format, in `session` lines.
pub const FORMAT_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Line {
    Session {
        t: u64,
        wall: u64,
        /// Windows interrupt time when `t` was read, in 100 ns units; missing elsewhere.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        boot: Option<u64>,
        session: u64,
        pid: u32,
        resumed: bool,
        version: u32,
        #[serde(default)]
        recorder: String,
    },
    Track {
        t: u64,
        track: String,
        source: String,
        device: String,
        #[serde(default)]
        device_id: String,
        native_rate: u32,
        native_channels: u16,
    },
    Segment {
        t: u64,
        track: String,
        seq: u64,
        file: String,
    },
    SegmentEnd {
        t: u64,
        track: String,
        seq: u64,
        samples: u64,
    },
    Heartbeat {
        t: u64,
        wall: u64,
        /// As in `session`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        boot: Option<u64>,
        samples: BTreeMap<String, u64>,
    },
    DeviceLost {
        t: u64,
        track: String,
        error: String,
    },
    Device {
        t: u64,
        track: String,
        device: String,
        reason: String,
    },
    Pause {
        t: u64,
    },
    Resume {
        t: u64,
    },
    Mark {
        t: u64,
        id: String,
        label: Option<String>,
    },
    Dictation {
        t: u64,
        state: String,
    },
    Suspend {
        t: u64,
        until: u64,
    },
    Crash {
        t: u64,
        last_seen: u64,
    },
    /// Only exact zeros since `since` while another app played sound (`silence.rs`); once per session.
    Silent {
        t: u64,
        track: String,
        since: u64,
    },
    /// The first sound on a track after its `silent` line.
    Sound {
        t: u64,
        track: String,
    },
    Stop {
        t: u64,
        wall: u64,
        reason: String,
    },
    /// A kind this version doesn't know.
    #[serde(other)]
    Unknown,
}

impl Line {
    pub fn t(&self) -> Option<u64> {
        match self {
            Line::Session { t, .. }
            | Line::Track { t, .. }
            | Line::Segment { t, .. }
            | Line::SegmentEnd { t, .. }
            | Line::Heartbeat { t, .. }
            | Line::DeviceLost { t, .. }
            | Line::Device { t, .. }
            | Line::Pause { t }
            | Line::Resume { t }
            | Line::Mark { t, .. }
            | Line::Dictation { t, .. }
            | Line::Suspend { t, .. }
            | Line::Crash { t, .. }
            | Line::Silent { t, .. }
            | Line::Sound { t, .. }
            | Line::Stop { t, .. } => Some(*t),
            Line::Unknown => None,
        }
    }
}

pub struct TimelineWriter {
    file: File,
}

impl TimelineWriter {
    /// Opens the timeline for appending, creating it when missing. A last line without a newline,
    /// left by a writer killed mid-write, is cut off first so the next line can't run into it.
    /// Readers can still open the file, but no second writer can: Windows refuses that through
    /// the share mode, Unix through a lock on the open file.
    pub fn open(path: &Path) -> io::Result<Self> {
        let mut options = OpenOptions::new();
        options.read(true).write(true).create(true);
        exclusive_writer(&mut options);
        let mut file = options.open(path)?;
        lock_writer(&file)?;
        let mut text = Vec::new();
        file.read_to_end(&mut text)?;
        if text.last().is_some_and(|&b| b != b'\n') {
            let keep = text.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
            file.set_len(keep as u64)?;
        }
        file.seek(SeekFrom::End(0))?;
        Ok(Self { file })
    }

    pub fn write(&mut self, line: &Line) -> io::Result<()> {
        let mut bytes = serde_json::to_vec(line)?;
        bytes.push(b'\n');
        self.file.write_all(&bytes)
    }

    pub fn sync(&self) -> io::Result<()> {
        crate::disk::sync(&self.file)
    }

    /// The open file, for a writer that syncs it itself.
    pub fn file(&self) -> &File {
        &self.file
    }
}

/// Reads a timeline; a missing file reads as empty.
pub fn read(path: &Path) -> io::Result<Vec<Line>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(parse(&String::from_utf8_lossy(&bytes))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

/// Parses complete lines, skipping the ones that don't parse and a last line without a newline.
pub fn parse(text: &str) -> Vec<Line> {
    let complete = text.rfind('\n').map_or("", |end| &text[..end]);
    complete.lines().filter_map(|line| serde_json::from_str(line).ok()).collect()
}

/// A segment as the timeline records it.
#[derive(Debug, Clone, PartialEq)]
pub struct SegmentRecord {
    pub track: String,
    pub seq: u64,
    pub t: u64,
    pub file: String,
    /// The samples in its `segment_end` line, when it has one.
    pub ended: Option<u64>,
}

/// What a resumed session or `finalize` needs to know about the meeting so far.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct History {
    pub lines: usize,
    pub sessions: u64,
    /// Wall time of session 1; meeting time 0.
    pub first_wall: Option<u64>,
    pub last_session_t: Option<u64>,
    pub latest_t: u64,
    pub last_heartbeat: Option<u64>,
    pub last_segment_end: Option<u64>,
    pub segments: Vec<SegmentRecord>,
    pub stopped: bool,
    pub paused: bool,
    /// The start of a dictation stretch that no `dictation` `end`, `crash` or `stop` closed.
    pub dictating: Option<u64>,
    /// The highest `n` among the `k-<n>` mark ids.
    pub last_mark: u64,
}

impl History {
    pub fn from_lines(lines: &[Line]) -> Self {
        let mut h = History { lines: lines.len(), ..History::default() };
        for line in lines {
            if let Some(t) = line.t() {
                h.latest_t = h.latest_t.max(t);
            }
            match line {
                Line::Session { t, wall, session, .. } => {
                    h.sessions = h.sessions.max(*session);
                    h.first_wall.get_or_insert(*wall);
                    h.last_session_t = Some(*t);
                }
                Line::Segment { t, track, seq, file } => h.segments.push(SegmentRecord {
                    track: track.clone(),
                    seq: *seq,
                    t: *t,
                    file: file.clone(),
                    ended: None,
                }),
                Line::SegmentEnd { t, track, seq, samples } => {
                    h.last_segment_end = Some(*t);
                    if let Some(s) = h.segments.iter_mut().rev().find(|s| s.track == *track && s.seq == *seq) {
                        s.ended = Some(*samples);
                    }
                }
                Line::Heartbeat { t, .. } => h.last_heartbeat = Some(*t),
                Line::Pause { .. } => h.paused = true,
                Line::Resume { .. } => h.paused = false,
                Line::Mark { id, .. } => {
                    if let Some(n) = id.strip_prefix("k-").and_then(|n| n.parse::<u64>().ok()) {
                        h.last_mark = h.last_mark.max(n);
                    }
                }
                Line::Dictation { t, state } if state == "start" => {
                    h.dictating.get_or_insert(*t);
                }
                Line::Dictation { state, .. } if state == "end" => h.dictating = None,
                // A dead recorder's dictation ended with it, as voice-meetings reads it.
                Line::Crash { .. } => h.dictating = None,
                Line::Stop { .. } => {
                    h.stopped = true;
                    h.dictating = None;
                }
                _ => {}
            }
        }
        h
    }

    pub fn is_empty(&self) -> bool {
        self.lines == 0
    }

    pub fn open_segments(&self) -> impl Iterator<Item = &SegmentRecord> {
        self.segments.iter().filter(|s| s.ended.is_none())
    }

    pub fn last_seq(&self, track: &str) -> u64 {
        self.segments.iter().filter(|s| s.track == track).map(|s| s.seq).max().unwrap_or(0)
    }

    /// The last moment the previous session is known to have recorded: the highest of its last
    /// heartbeat, its last `segment_end`, and for each track the last segment's start plus the
    /// samples on disk, which `disk_samples` gives.
    pub fn last_seen(&self, disk_samples: impl Fn(&SegmentRecord) -> u64) -> u64 {
        let mut seen =
            self.last_session_t.into_iter().chain(self.last_heartbeat).chain(self.last_segment_end).max().unwrap_or(0);
        let mut last_per_track: BTreeMap<&str, &SegmentRecord> = BTreeMap::new();
        for s in &self.segments {
            let entry = last_per_track.entry(&s.track).or_insert(s);
            if s.seq >= entry.seq {
                *entry = s;
            }
        }
        for s in last_per_track.values() {
            seen = seen.max(s.t + samples_to_ms(disk_samples(s)));
        }
        seen
    }
}

/// Duration of `samples` at 16 kHz, in whole milliseconds.
pub fn samples_to_ms(samples: u64) -> u64 {
    samples * 1000 / voice_audio::SAMPLE_RATE as u64
}
