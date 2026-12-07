//! The meeting folder: file names, `recorder.json`, the live-recorder check and `finalize`.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;
use voice_audio::writer_lock::held_by_another_writer;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::clock::wall_ms;
use crate::control::Client;
use crate::timeline::{self, History, Line, SegmentRecord, TimelineWriter};
use crate::ExitError;

pub const TRACKS: [&str; 2] = ["mic", "call"];
pub const RECORDER_FILE: &str = "recorder.json";
pub const STOP_REASONS: [&str; 4] = ["user", "rukoo", "interrupted", "limit"];

/// `recorder.json`: how to reach the live recorder. Removed on a clean stop.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderFile {
    pub pid: u32,
    pub port: u16,
    pub token: String,
    pub session: u64,
    pub started_at: u64,
}

/// The folder-relative path of a segment, with forward slashes on every platform.
pub fn segment_file(track: &str, seq: u64) -> String {
    format!("audio/{track}/{seq:06}.wav")
}

pub fn timeline_path(dir: &Path) -> PathBuf {
    dir.join(timeline::FILE_NAME)
}

/// The segment files in `audio/<track>/` with their numbers.
fn segment_files(dir: &Path, track: &str) -> impl Iterator<Item = (fs::DirEntry, u64)> {
    let entries = fs::read_dir(dir.join("audio").join(track)).into_iter().flatten().filter_map(|e| e.ok());
    entries.filter_map(|e| {
        let seq = e.file_name().to_str()?.strip_suffix(".wav")?.parse::<u64>().ok()?;
        Some((e, seq))
    })
}

/// The highest segment number on disk, including files the timeline never mentioned because the
/// recorder died right after creating them.
pub fn highest_seq_on_disk(dir: &Path, track: &str) -> u64 {
    segment_files(dir, track).map(|(_, seq)| seq).max().unwrap_or(0)
}

/// Removes the segment files that no `segment` line names and that hold no audio, and returns
/// how many went: a recorder that died leaves the file it created ahead for each track. A file
/// with audio in it always stays; one that can't go is reported in `problems`.
pub fn remove_unnamed_empty_segments(dir: &Path, history: &History, problems: &mut Vec<String>) -> usize {
    let mut removed = 0;
    for track in TRACKS {
        for (entry, seq) in segment_files(dir, track) {
            let named = history.segments.iter().any(|s| s.track == track && s.seq == seq);
            let empty = entry.metadata().is_ok_and(|m| m.is_file() && m.len() <= voice_audio::HEADER_LEN);
            if named || !empty {
                continue;
            }
            match fs::remove_file(entry.path()) {
                Ok(()) => removed += 1,
                Err(e) => problems.push(format!("audio/{track}/{}: {e}", entry.file_name().to_string_lossy())),
            }
        }
    }
    removed
}

/// `recorder.json` written and synced under a temporary name, waiting for the rename that puts
/// it in place, so a reader never sees half. The recorder does the slow part before its session
/// starts and renames the file after its `session` line.
pub struct PreparedRecorderFile {
    tmp: PathBuf,
    path: PathBuf,
}

pub fn prepare_recorder_file(dir: &Path, file: &RecorderFile) -> io::Result<PreparedRecorderFile> {
    let tmp = dir.join("recorder.json.tmp");
    let bytes = serde_json::to_vec(file)?;
    let out = fs::File::create(&tmp)?;
    io::Write::write_all(&mut &out, &bytes)?;
    crate::disk::sync(&out)?;
    Ok(PreparedRecorderFile { tmp, path: dir.join(RECORDER_FILE) })
}

impl PreparedRecorderFile {
    pub fn publish(self) -> io::Result<()> {
        fs::rename(&self.tmp, &self.path)
    }
}

pub fn read_recorder_file(dir: &Path) -> Option<RecorderFile> {
    serde_json::from_slice(&fs::read(dir.join(RECORDER_FILE)).ok()?).ok()
}

pub fn remove_recorder_file(dir: &Path) {
    let _ = fs::remove_file(dir.join(RECORDER_FILE));
}

/// The recorder named in `recorder.json`, if it answers on its port with its token. A stale
/// file, or another program that took the port since, doesn't count.
pub fn live_recorder(dir: &Path) -> Option<RecorderFile> {
    let file = read_recorder_file(dir)?;
    let mut client = Client::connect(file.port, Duration::from_millis(500)).ok()?;
    let reply = client.request(&json!({ "token": file.token, "cmd": "status" })).ok()?;
    (reply["ok"] == true).then_some(file)
}

/// Opens the timeline for writing, reporting a second writer as [`ExitError::busy`].
pub fn open_timeline(dir: &Path) -> Result<TimelineWriter, ExitError> {
    TimelineWriter::open(&timeline_path(dir)).map_err(|e| {
        if held_by_another_writer(&e) {
            ExitError::busy()
        } else {
            ExitError::failed(format!("can't open the timeline: {e}"))
        }
    })
}

/// Repairs the headers of `segments` from their file lengths and returns the samples each
/// holds. A missing or unreadable file counts as empty and is reported in `problems`.
pub fn repair_segments<'a>(
    dir: &Path,
    segments: impl IntoIterator<Item = &'a SegmentRecord>,
    problems: &mut Vec<String>,
) -> HashMap<(String, u64), u64> {
    let mut samples = HashMap::new();
    for s in segments {
        let n = voice_audio::repair_segment(&dir.join(&s.file)).unwrap_or_else(|e| {
            problems.push(format!("{}: {e}", s.file));
            0
        });
        samples.insert((s.track.clone(), s.seq), n);
    }
    samples
}

/// What `finalize` did.
#[derive(Debug, Default)]
pub struct Finalized {
    /// Segments that got their `segment_end` now.
    pub ended: usize,
    /// The `stop` line written now, or `None` when the timeline already had one.
    pub stopped_at: Option<u64>,
    pub problems: Vec<String>,
}

impl Finalized {
    pub fn to_json(&self) -> Value {
        json!({
            "ok": true,
            "ended": self.ended,
            "stopped": self.stopped_at.is_some(),
            "t": self.stopped_at,
            "problems": self.problems,
        })
    }
}

/// Finishes a meeting whose recorder died: repairs every segment header from the file length,
/// writes `segment_end` for segments that have none, and a final `stop` when the timeline has
/// none. Running it again changes nothing.
pub fn finalize(dir: &Path, reason: &str) -> Result<Finalized, ExitError> {
    if !dir.is_dir() {
        return Err(ExitError::usage(format!("meeting folder {} doesn't exist", dir.display())));
    }
    if live_recorder(dir).is_some() {
        return Err(ExitError::busy());
    }
    let mut timeline = open_timeline(dir)?;
    let lines =
        timeline::read(&timeline_path(dir)).map_err(|e| ExitError::failed(format!("can't read the timeline: {e}")))?;
    let history = History::from_lines(&lines);
    let mut report = Finalized::default();
    let samples = repair_segments(dir, &history.segments, &mut report.problems);
    remove_unnamed_empty_segments(dir, &history, &mut report.problems);
    let on_disk = |s: &SegmentRecord| samples.get(&(s.track.clone(), s.seq)).copied().unwrap_or(0);
    let mut write =
        |line: &Line| timeline.write(line).map_err(|e| ExitError::failed(format!("can't write the timeline: {e}")));
    for s in history.open_segments() {
        let n = on_disk(s);
        write(&Line::SegmentEnd {
            t: s.t + timeline::samples_to_ms(n),
            track: s.track.clone(),
            seq: s.seq,
            samples: n,
        })?;
        report.ended += 1;
    }
    if !history.stopped {
        let t = history.last_seen(on_disk);
        // The app that dictated read the microphone through the dead recorder's tap.
        if let Some(since) = history.dictating {
            write(&Line::Dictation { t: t.max(since), state: "end".into() })?;
        }
        let wall = history.first_wall.map_or_else(wall_ms, |w| w + t);
        write(&Line::Stop { t, wall, reason: reason.to_string() })?;
        report.stopped_at = Some(t);
    }
    timeline.sync().map_err(|e| ExitError::failed(format!("can't sync the timeline: {e}")))?;
    remove_recorder_file(dir);
    Ok(report)
}
