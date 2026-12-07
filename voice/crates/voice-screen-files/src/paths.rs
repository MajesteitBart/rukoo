//! Where the screen files of a meeting live. Relative paths use forward slashes on every platform, as the journal and
//! bucket sync store them.

use std::path::{Path, PathBuf};

/// The screen folder in a meeting folder, and in it the journal, the live process's file and the media folders.
pub const SCREEN_DIR: &str = "screen";
pub const JOURNAL_FILE: &str = "journal.jsonl";
pub const SCREEN_FILE: &str = "screen.json";
pub const VIDEO_DIR: &str = "video";
pub const FRAMES_DIR: &str = "frames";
pub const CLIPS_DIR: &str = "clips";

pub fn screen_dir(meeting: &Path) -> PathBuf {
    meeting.join(SCREEN_DIR)
}

pub fn journal_path(meeting: &Path) -> PathBuf {
    screen_dir(meeting).join(JOURNAL_FILE)
}

pub fn screen_file_path(meeting: &Path) -> PathBuf {
    screen_dir(meeting).join(SCREEN_FILE)
}

pub fn clips_dir(meeting: &Path) -> PathBuf {
    screen_dir(meeting).join(CLIPS_DIR)
}

/// The relative path of a video file: `screen/video/000001.mp4`.
pub fn video_file(seq: u64) -> String {
    format!("{SCREEN_DIR}/{VIDEO_DIR}/{seq:06}.mp4")
}

/// A frame's id: `f-` and `at` as nine digits, `f-000412000`.
pub fn frame_id(at_ms: u64) -> String {
    format!("f-{at_ms:09}")
}

/// The relative path of a frame's JPEG: `screen/frames/f-000412000.jpg`.
pub fn frame_file(id: &str) -> String {
    format!("{SCREEN_DIR}/{FRAMES_DIR}/{id}.jpg")
}

/// The meeting time in a frame file's name, with or without its folder, for JPEGs a crash left without a `frame` line.
pub fn frame_at(file: &str) -> Option<u64> {
    let digits = file.rsplit('/').next()?.strip_prefix("f-")?.strip_suffix(".jpg")?;
    digits.parse().ok().filter(|_| digits.len() >= 9 && digits.bytes().all(|b| b.is_ascii_digit()))
}

/// `<meeting>/screen/clips/c-<start 9>-<end 9>-<seq 6>.mp4`, named by the requested range and the video file it was
/// cut from, so the same request gives the same name.
pub fn clip_path(meeting: &Path, start: u64, end: u64, seq: u64) -> PathBuf {
    clips_dir(meeting).join(format!("c-{start:09}-{end:09}-{seq:06}.mp4"))
}

/// The media folders retention removes with `audio/`: video, frames, clips.
pub fn media_dirs(meeting: &Path) -> [PathBuf; 3] {
    [VIDEO_DIR, FRAMES_DIR, CLIPS_DIR].map(|dir| screen_dir(meeting).join(dir))
}

/// The full path of a plain relative path inside `screen/` from the journal: no `..`, backslash, drive or root, so a
/// damaged journal can't point a reader at another file.
pub fn resolve(meeting: &Path, relative: &str) -> Option<PathBuf> {
    let mut parts = relative.split('/');
    if parts.next() != Some(SCREEN_DIR) {
        return None;
    }
    let mut path = screen_dir(meeting);
    let mut any = false;
    for part in parts {
        if part.is_empty() || part == "." || part == ".." || part.contains(['\\', ':', '\0']) {
            return None;
        }
        path.push(part);
        any = true;
    }
    any.then_some(path)
}

/// The full path of a video file the journal names, shaped as [`video_file`] gives (six or more digits): `finalize`
/// truncates it, so a damaged journal can't make it cut the audio or the journal.
pub fn video_path(meeting: &Path, relative: &str) -> Option<PathBuf> {
    let digits = relative.strip_prefix(&format!("{SCREEN_DIR}/{VIDEO_DIR}/"))?.strip_suffix(".mp4")?;
    resolve(meeting, relative).filter(|_| digits.len() >= 6 && digits.bytes().all(|b| b.is_ascii_digit()))
}

/// The full path of a frame's JPEG the journal names, shaped as [`frame_file`] gives: `frame.get` sends what it reads
/// here to Rukoo, so a damaged journal can't make it send `screen.json` and its token.
pub fn frame_path(meeting: &Path, relative: &str) -> Option<PathBuf> {
    let name = relative.strip_prefix(&format!("{SCREEN_DIR}/{FRAMES_DIR}/"))?;
    frame_at(name).filter(|_| !name.contains('/'))?;
    resolve(meeting, relative)
}
