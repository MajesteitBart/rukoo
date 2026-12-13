//! Removing meeting media that the user doesn't want kept, as Ownkey does for audio
//! (`store.py:684-698`, `service.py:1065-1098`).
//!
//! `audio/` goes with `screen/video`, `screen/frames` and `screen/clips`; the transcript, the
//! timeline, the screen journal and the events stay. Media goes only after the meeting is `done`,
//! counted from then, so a meeting never transcribed never loses it. Each meeting follows the
//! retention in its `meeting.json`, so a changed setting applies to new meetings only. Bucket
//! sync can hold media past its time ([`retention_sweep_holding`]) until it reached the bucket,
//! and give it up part by part when the disk runs low ([`release_held`]).

use crate::wall_ms as now_ms;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use voice_bridge::EventLog;
use voice_core::config::Retention;
use voice_protocol::{events, MeetingState};

use crate::library::{folder_size, Library, MeetingDir};

/// Seven days, for [`Retention::Days7`].
pub const WEEK_MS: u64 = 7 * 86_400_000;

/// Removes the audio and screen media of every meeting whose retention ran out and returns those
/// meetings. `retention_of` gives it for a meeting whose `meeting.json` doesn't hold it. Run it at
/// start, after a meeting is done, and every minute or so.
pub fn retention_sweep(lib: &Library, log: &EventLog, retention_of: impl Fn(&str) -> Retention) -> Vec<String> {
    retention_sweep_holding(lib, log, retention_of, |_| false, now_ms()).removed
}

/// What a sweep did.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Swept {
    /// Meetings whose media went.
    pub removed: Vec<String>,
    /// Expired meetings `hold` kept, oldest first, for the disk floor (voice/README.md, Storage).
    pub held: Vec<String>,
}

/// [`retention_sweep`] at the wall time `now` in ms, leaving alone the meetings `hold` names:
/// bucket sync holds media that hasn't reached the bucket. `hold` is asked only for a meeting
/// whose retention ran out, right before its media would go.
pub fn retention_sweep_holding(
    lib: &Library,
    log: &EventLog,
    retention_of: impl Fn(&str) -> Retention,
    hold: impl Fn(&str) -> bool,
    now: u64,
) -> Swept {
    let mut swept = Swept::default();
    // Meeting ids sort by their start, so the held list comes out oldest first.
    for dir in lib.dirs() {
        let id = dir.id().as_str();
        if !dir.has_media() || !expired(&dir, log, &retention_of, now) {
            continue;
        }
        if hold(id) {
            swept.held.push(id.to_owned());
            continue;
        }
        // A file that is in use stays until the next sweep.
        let mut gone = false;
        for media in std::iter::once(dir.audio_dir()).chain(dir.screen_media_dirs()) {
            if media.is_dir() && fs::remove_dir_all(&media).is_ok() {
                gone = true;
            }
        }
        if gone {
            swept.removed.push(id.to_owned());
        }
    }
    swept
}

/// Whether the meeting's retention ran out: it is `done` and its time since then is up.
fn expired(dir: &MeetingDir, log: &EventLog, retention_of: &impl Fn(&str) -> Retention, now: u64) -> bool {
    let id = dir.id().as_str();
    let retention = dir.retention().unwrap_or_else(|| retention_of(id));
    if retention == Retention::Keep {
        return false;
    }
    // The event log says when Rukoo was told the meeting is done.
    let Ok(Some(state)) = log.latest(id, events::MEETING_STATE) else {
        return false;
    };
    if state.data["state"].as_str() != Some(MeetingState::Done.as_str()) {
        return false;
    }
    match retention {
        Retention::AfterTranscription => true,
        Retention::Days7 => now.saturating_sub(state.created_at) >= WEEK_MS,
        Retention::Keep => false,
    }
}

/// One media folder of a meeting, in the order held media gives way when the disk runs low.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MediaPart {
    /// `screen/video`.
    Video,
    /// `screen/frames`.
    Frames,
    /// `audio/`.
    Audio,
}

impl MediaPart {
    /// Video first, then frames, then audio.
    pub const ORDER: [MediaPart; 3] = [MediaPart::Video, MediaPart::Frames, MediaPart::Audio];

    /// The kinds of bucket sync's queue rows this part holds.
    pub fn kind(self) -> &'static str {
        match self {
            MediaPart::Video => "video",
            MediaPart::Frames => "frame",
            MediaPart::Audio => "audio",
        }
    }

    /// The part's folder in a meeting folder.
    pub fn folder(self, meeting: &Path) -> PathBuf {
        match self {
            MediaPart::Video => meeting.join("screen").join("video"),
            MediaPart::Frames => meeting.join("screen").join("frames"),
            MediaPart::Audio => meeting.join("audio"),
        }
    }

    /// The part's files that bucket sync would upload, relative to the meeting folder with
    /// forward slashes, sorted. `*.tmp` and `*.restore` files never upload, so they aren't listed.
    pub fn files(self, meeting: &Path) -> Vec<String> {
        let mut files = Vec::new();
        collect_files(meeting, &self.folder(meeting), &mut files);
        files.sort();
        files
    }
}

fn collect_files(root: &Path, dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => collect_files(root, &path, out),
            Ok(_) => {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.ends_with(".tmp") || name.ends_with(".restore") {
                    continue;
                }
                if let Ok(relative) = path.strip_prefix(root) {
                    let parts: Vec<_> = relative.components().map(|c| c.as_os_str().to_string_lossy()).collect();
                    out.push(parts.join("/"));
                }
            }
            Err(_) => {}
        }
    }
}

/// Removes one media folder of one meeting and returns the bytes it freed. A part the meeting
/// doesn't have frees nothing: a meeting that recorded no screen has no `Video` or `Frames`.
pub fn release_held(lib: &Library, id: &str, part: MediaPart) -> io::Result<u64> {
    let dir = lib.dir(id).ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no meeting with that id"))?;
    let folder = part.folder(dir.path());
    if !folder.is_dir() {
        return Ok(0);
    }
    let bytes = folder_size(&folder);
    fs::remove_dir_all(&folder)?;
    Ok(bytes)
}
