//! The bridge's answers to `frame.get` and `clip.get`, and the clip files bucket sync and media links share.
//! Clips are `screen/clips/c-<start 9>-<end 9>-<seq 6>.mp4`, written as `.mp4.tmp`, synced and renamed under a
//! process-wide lock per clip path, and deleted an hour after their last use.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};

use crate::frames::FrameIndex;
use crate::journal::{self, Line};
use crate::{mp4, paths};

/// Why a frame or clip can't be had. The bridge maps these to the error codes of the same name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MediaError {
    NotFound(String),
    NotAvailable(String),
    Failed(String),
}

impl std::fmt::Display for MediaError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MediaError::NotFound(m) | MediaError::NotAvailable(m) | MediaError::Failed(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for MediaError {}

/// The largest frame image `frame.get` returns; `IMAGE_MAX` in `src/main/agents/tools.js`.
pub const MAX_FRAME_BYTES: u64 = 5 << 20;
/// The most video one clip request cuts; `voice_protocol::MAX_CLIP_MS`.
pub const MAX_CLIP_MS: u64 = 300_000;
/// How long a background cut may run, its plan included.
pub const CLIP_BUDGET: Duration = Duration::from_secs(120);

fn failed(what: &str, e: impl std::fmt::Display) -> MediaError {
    MediaError::Failed(format!("{what}: {e}"))
}

/// `frame.get` for the frame at or before `at`; `image` is null once retention removed it, the text stays.
pub fn frame_reply(meeting: &Path, recorded_screen: bool, at: u64, index: &FrameIndex) -> Result<Value, MediaError> {
    if !recorded_screen {
        return Err(MediaError::NotAvailable("The meeting didn't record the screen.".into()));
    }
    let frame = index
        .at_or_before(at)
        .filter(|frame| capture_since(meeting, at).is_some_and(|since| frame.t >= since))
        .ok_or_else(|| MediaError::NotFound("No frame at or before that time.".into()))?;
    let path = paths::frame_path(meeting, &frame.file)
        .ok_or_else(|| MediaError::Failed("The screen journal names a file that isn't a frame.".into()))?;
    let data = json!({
        "id": frame.id, "at": frame.t, "width": frame.width, "height": frame.height, "text": frame.text,
    });
    let mut image = Vec::new();
    match File::open(&path) {
        Ok(file) => file.take(MAX_FRAME_BYTES + 1).read_to_end(&mut image).map(drop),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(json!({ "frame": data, "image": null })),
        Err(e) => Err(e),
    }
    .map_err(|e| failed("Can't read the frame's image", e))?;
    if image.len() as u64 > MAX_FRAME_BYTES {
        return Err(MediaError::Failed("The frame's image is larger than 5 MiB.".into()));
    }
    Ok(json!({ "frame": data, "image": { "type": "image/jpeg", "data": STANDARD.encode(&image) } }))
}

/// Whether a cut may go on, from the bytes of video it reads; runs on the cut's thread so it can't delay the answer.
pub type ClipCheck = Box<dyn FnOnce(u64) -> Result<(), MediaError> + Send>;

/// `clip.get`: the clips finished by `wait_until`, `[]` when none is yet.
pub fn clip_reply(
    meeting: &Path,
    recorded_video: bool,
    start: u64,
    end: u64,
    wait_until: Instant,
    check: Option<ClipCheck>,
) -> Result<Value, MediaError> {
    if !recorded_video {
        return Err(MediaError::NotAvailable("The meeting didn't record video.".into()));
    }
    let clips: Vec<Value> = cut_within(meeting, (start, end), wait_until, check)?
        .clips
        .iter()
        .map(|c| {
            json!({
                "path": c.path.to_string_lossy(), "start": c.start, "end": c.end,
                "width": c.width, "height": c.height, "bytes": c.bytes,
            })
        })
        .collect();
    Ok(json!({ "clips": clips }))
}

/// Deletes clips and `.mp4.tmp` leftovers older than `max_age_ms`, except ones in use. Returns how many.
pub fn sweep_clips(meetings_root: &Path, now_wall_ms: u64, max_age_ms: u64) -> usize {
    let Ok(meetings) = std::fs::read_dir(meetings_root) else { return 0 };
    let mut deleted = 0;
    for clips in meetings.flatten().filter_map(|meeting| std::fs::read_dir(paths::clips_dir(&meeting.path())).ok()) {
        for clip in clips.flatten() {
            let path = clip.path();
            let name = clip.file_name().to_string_lossy().into_owned();
            let target = name.strip_suffix(".tmp").map_or_else(|| path.clone(), |base| path.with_file_name(base));
            if !name.starts_with("c-") || target.extension().is_none_or(|e| e != "mp4") {
                continue;
            }
            let Some(_guard) = try_lock_path(&target) else { continue };
            let Some(modified) = clip.metadata().ok().and_then(|m| m.modified().ok()) else { continue };
            let modified = modified.duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO).as_millis() as u64;
            if now_wall_ms.saturating_sub(modified) > max_age_ms && std::fs::remove_file(&path).is_ok() {
                deleted += 1;
            }
        }
    }
    deleted
}

/// A cut clip. `start` and `end` are meeting ms of what it holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClipFile {
    pub path: PathBuf,
    pub start: u64,
    pub end: u64,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
}

/// `complete`: every stretch of the range is cut.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClipCut {
    pub clips: Vec<ClipFile>,
    pub complete: bool,
}

/// One clip per stretch of video in `[start, min(end, start + MAX_CLIP_MS)]`, oldest first, cut by a background
/// thread per range; returns what is done at completion or `wait_until`.
pub fn cut_clips(meeting: &Path, start: u64, end: u64, wait_until: Instant) -> Result<ClipCut, MediaError> {
    cut_within(meeting, (start, end), wait_until, None)
}

/// `[start, end]` with `end` at least `start` and at most `MAX_CLIP_MS` after it.
fn capped((start, end): (u64, u64)) -> (u64, u64) {
    (start, end.max(start).min(start.saturating_add(MAX_CLIP_MS)))
}

/// Joins the range's running cut or starts one. Only a lookup happens under the map's lock, which every request
/// takes, so a slow cut never keeps another request past its deadline.
fn cut_within(meeting: &Path, range: (u64, u64), wait_until: Instant, check: Option<ClipCheck>) -> ClipResult {
    let (start, end) = capped(range);
    let key = (meeting.to_path_buf(), start, end);
    let (job, new) = {
        let mut jobs = lock(&JOBS);
        if jobs.deleted.contains(meeting) {
            return Err(MediaError::NotFound("The meeting was deleted.".into()));
        }
        let running = &mut jobs.running;
        // Completion wakes waiters before the worker removes its map entry. A retry must not
        // rejoin that completed failure after the user has freed disk space.
        match running.get(&key).filter(|job| !lock(&job.state).done) {
            Some(job) => (job.clone(), false),
            None => {
                let job = Arc::new(Job::default());
                running.insert(key.clone(), job.clone());
                (job, true)
            }
        }
    };
    if new {
        let worker = job.clone();
        let spawned = std::thread::Builder::new().name("clip-cut".into()).spawn(move || run_job(&worker, key, check));
        if let Err(e) = spawned {
            lock(&JOBS).running.remove(&(meeting.to_path_buf(), start, end));
            return Err(failed("Can't start the cut", e));
        }
    }
    job.wait(wait_until)
}

type ClipResult = Result<ClipCut, MediaError>;

/// Bytes the fragments of `[start, end]` take, an upper bound on the clip's size, for `policy::reserve_ok`.
pub fn clip_input_bytes(meeting: &Path, start: u64, end: u64) -> io::Result<u64> {
    let (start, end) = capped((start, end));
    let mut bytes = 0;
    for stretch in overlapping(&journal::read_all(meeting)?, start, end) {
        let Some(path) = paths::video_path(meeting, &stretch.file) else { continue };
        let index = match mp4::index_path(&path) {
            Ok(index) => index,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        };
        let (from, to) = stretch.media_range(start, end);
        bytes += mp4::plan(&index, from, to).map_or(0, |cut| cut.bytes);
    }
    Ok(bytes)
}

pub fn video_inputs(meeting: &Path, start: u64, end: u64) -> io::Result<Vec<String>> {
    let (start, end) = capped((start, end));
    let stretches = overlapping(&journal::read_all(meeting)?, start, end).into_iter();
    Ok(stretches.filter(|s| paths::video_path(meeting, &s.file).is_some()).map(|s| s.file).collect())
}

fn meeting_screen(meeting: &Path) -> Option<String> {
    let bytes = std::fs::read(meeting.join("meeting.json")).ok()?;
    serde_json::from_slice::<Value>(&bytes).ok()?["screen"].as_str().map(str::to_string)
}

/// (frames, video) from `meeting.json`'s `screen` and the journal.
pub fn recorded(meeting: &Path) -> (bool, bool) {
    let mut recorded = match meeting_screen(meeting).as_deref() {
        Some("frames") => (true, false),
        Some("video") => (true, true),
        _ => (false, false),
    };
    for line in journal::read_all(meeting).unwrap_or_default() {
        match line {
            Line::Session { mode, .. } | Line::Mode { mode, .. } => {
                recorded.0 |= mode == "frames" || mode == "video";
                recorded.1 |= mode == "video";
            }
            Line::Frame { .. } => recorded.0 = true,
            Line::Video { .. } => recorded.1 = true,
            _ => {}
        }
    }
    recorded
}

/// Start of the capture stretch containing `at`: a frame from before an Off interval can't describe a later instant.
pub fn capture_since(meeting: &Path, at: u64) -> Option<u64> {
    let mut mode = meeting_screen(meeting).unwrap_or_else(|| "frames".into());
    let mut since = 0;
    let mut lines = journal::read_all(meeting).unwrap_or_default();
    lines.sort_by_key(|line| line.t().unwrap_or(0));
    for line in lines.into_iter().take_while(|line| line.t().is_none_or(|t| t <= at)) {
        match line {
            Line::Mode { t, mode: next, .. } => (mode, since) = (next, t),
            Line::Dropped { what, .. } if what == "frames" => mode = "off".into(),
            _ => {}
        }
    }
    matches!(mode.as_str(), "frames" | "video").then_some(since)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ScreenFileKind {
    Journal,
    Frame,
    Video,
}

/// The closed screen files still on disk that may sync, in journal order: journaled frames, videos after their
/// `video_end`, and last the journal after `stop`; never `clips/`, `screen.json` or `*.tmp`.
pub fn closed_files(meeting: &Path) -> io::Result<Vec<(String, ScreenFileKind)>> {
    let lines = journal::read_all(meeting)?;
    let ended: HashSet<u64> =
        lines.iter().filter_map(|l| if let Line::VideoEnd { seq, .. } = l { Some(*seq) } else { None }).collect();
    let frames_dir = format!("{}/{}/", paths::SCREEN_DIR, paths::FRAMES_DIR);
    let video_dir = format!("{}/{}/", paths::SCREEN_DIR, paths::VIDEO_DIR);
    let (mut seen, mut out) = (HashSet::new(), Vec::new());
    for line in &lines {
        let (file, kind, dir, extension) = match line {
            Line::Frame { file, .. } => (file, ScreenFileKind::Frame, &frames_dir, ".jpg"),
            Line::Video { seq, file, .. } if ended.contains(seq) => (file, ScreenFileKind::Video, &video_dir, ".mp4"),
            _ => continue,
        };
        let on_disk = || paths::resolve(meeting, file).is_some_and(|p| p.is_file());
        if file.starts_with(dir.as_str()) && file.ends_with(extension) && on_disk() && seen.insert(file.clone()) {
            out.push((file.clone(), kind));
        }
    }
    if lines.iter().any(|line| matches!(line, Line::Stop { .. })) {
        out.push((format!("{}/{}", paths::SCREEN_DIR, paths::JOURNAL_FILE), ScreenFileKind::Journal));
    }
    Ok(out)
}

/// Sets a clip's modification time to now under its lock, so the sweep keeps it another hour.
pub fn touch_clip(path: &Path) -> io::Result<()> {
    let _guard = lock_path(path);
    touch(path)
}

fn touch(path: &Path) -> io::Result<()> {
    File::options().write(true).open(path)?.set_modified(SystemTime::now())
}

/// One video file of the journal; `end` is its `video_end`'s `t`.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Stretch {
    seq: u64,
    file: String,
    t: u64,
    end: Option<u64>,
    width: u32,
    height: u32,
}

impl Stretch {
    fn media_range(&self, start: u64, end: u64) -> (u64, u64) {
        (start.saturating_sub(self.t), end.saturating_sub(self.t))
    }
}

fn overlapping(lines: &[Line], start: u64, end: u64) -> Vec<Stretch> {
    let mut stretches: Vec<Stretch> = Vec::new();
    for line in lines {
        match *line {
            Line::Video { t, seq, ref file, width, height, .. } => {
                stretches.push(Stretch { seq, file: file.clone(), t, end: None, width, height })
            }
            Line::VideoEnd { t, seq, .. } => {
                if let Some(s) = stretches.iter_mut().rev().find(|s| s.seq == seq) {
                    s.end = Some(t);
                }
            }
            _ => {}
        }
    }
    stretches.into_iter().filter(|s| s.t <= end && s.end.is_none_or(|e| e >= start)).collect()
}

/// One clip to make, with what the cut holds and how many fragments as the source looks now.
#[derive(Clone, Debug)]
struct Planned {
    stretch: Stretch,
    src: PathBuf,
    dst: PathBuf,
    range: (u64, u64),
    cut: mp4::Cut,
    fragments: usize,
}

impl Planned {
    fn clip(&self, cut: &mp4::Cut, bytes: u64) -> ClipFile {
        let Stretch { t, width, height, .. } = self.stretch;
        ClipFile { path: self.dst.clone(), start: t + cut.start_ms, end: t + cut.end_ms, width, height, bytes }
    }
}

/// The clips a request makes, from the journal and video files as they are now; slow, so only a cut's thread calls it.
fn plan_clips(meeting: &Path, start: u64, end: u64) -> Result<Vec<Planned>, MediaError> {
    let lines = journal::read_all(meeting).map_err(|e| failed("Can't read the screen journal", e))?;
    let stretches = overlapping(&lines, start, end);
    let (mut missing, mut planned) = (0, Vec::new());
    for stretch in &stretches {
        let Some(src) = paths::video_path(meeting, &stretch.file) else { continue };
        let index = match mp4::index_path(&src) {
            Ok(index) => index,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                missing += 1;
                continue;
            }
            Err(e) => return Err(failed("Can't read the video", e)),
        };
        let range = stretch.media_range(start, end);
        let Some(fragments) = mp4::select(&index, range.0, range.1) else { continue };
        let Some(cut) = mp4::plan(&index, range.0, range.1) else { continue };
        let (dst, fragments) = (paths::clip_path(meeting, start, end, stretch.seq), fragments.len());
        planned.push(Planned { stretch: stretch.clone(), src, dst, range, cut, fragments });
    }
    if planned.is_empty() {
        return Err(if missing > 0 && missing == stretches.len() {
            MediaError::NotAvailable("The meeting's video was removed.".into())
        } else {
            MediaError::NotFound("No video between those times.".into())
        });
    }
    Ok(planned)
}

#[derive(Default)]
struct Job {
    state: Mutex<JobState>,
    changed: Condvar,
}

#[derive(Default)]
struct JobState {
    clips: Vec<ClipFile>,
    done: bool,
    complete: bool,
    error: Option<MediaError>,
}

impl Job {
    /// The clips finished when the job is done or at `until`, whichever comes first; the deadline is absolute.
    fn wait(&self, until: Instant) -> ClipResult {
        let mut state = lock(&self.state);
        while !state.done {
            let now = Instant::now();
            if now >= until {
                break;
            }
            state = self.changed.wait_timeout(state, until - now).unwrap_or_else(|e| e.into_inner()).0;
        }
        match &state.error {
            Some(error) if state.done && state.clips.is_empty() => Err(error.clone()),
            _ => Ok(ClipCut { clips: state.clips.clone(), complete: state.done && state.complete }),
        }
    }

    fn add(&self, clip: ClipFile) {
        lock(&self.state).clips.push(clip);
        self.changed.notify_all();
    }
}

type JobKey = (PathBuf, u64, u64);

struct Jobs {
    running: BTreeMap<JobKey, Arc<Job>>,
    deleted: BTreeSet<PathBuf>,
}

static JOBS: Mutex<Jobs> = Mutex::new(Jobs { running: BTreeMap::new(), deleted: BTreeSet::new() });

/// Refuse deletion while a cut still writes files, then prevent later cuts from recreating them.
pub fn forget_meeting<E>(meeting: &Path, commit: impl FnOnce() -> Result<(), E>) -> Result<bool, E> {
    let mut jobs = lock(&JOBS);
    if jobs.running.iter().any(|(key, job)| key.0 == meeting && !lock(&job.state).done) {
        return Ok(false);
    }
    commit()?;
    jobs.deleted.insert(meeting.to_path_buf());
    Ok(true)
}

/// Undoes [`forget_meeting`] for a deletion that didn't go ahead: cuts may write the meeting's files again.
pub fn keep_meeting(meeting: &Path) {
    lock(&JOBS).deleted.remove(meeting);
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Plans the cut, asks `check`, then cuts or reuses each planned clip within the budget.
fn run_job(job: &Arc<Job>, key: JobKey, check: Option<ClipCheck>) {
    let deadline = Instant::now() + CLIP_BUDGET;
    let planned = plan_clips(&key.0, key.1, key.2).and_then(|planned| {
        check.map_or(Ok(()), |check| check(planned.iter().map(|p| p.cut.bytes).sum()))?;
        Ok(planned)
    });
    let (complete, error) = match planned {
        Ok(planned) => cut_planned(job, &planned, deadline),
        Err(e) => (false, Some(e)),
    };
    {
        let mut state = lock(&job.state);
        (state.done, state.complete, state.error) = (true, complete, error);
    }
    job.changed.notify_all();
    let mut jobs = lock(&JOBS);
    if jobs.running.get(&key).is_some_and(|j| Arc::ptr_eq(j, job)) {
        jobs.running.remove(&key);
    }
}

/// Cuts the planned clips until `deadline`. Returns whether every one is there, and the last failure's error.
fn cut_planned(job: &Job, planned: &[Planned], deadline: Instant) -> (bool, Option<MediaError>) {
    let (mut complete, mut error) = (true, None);
    for plan in planned {
        let _guard = lock_path(&plan.dst);
        if let Some(clip) = reuse(plan) {
            job.add(clip);
            continue;
        }
        let tmp = plan.dst.with_extension("mp4.tmp");
        let _ = std::fs::remove_file(&tmp);
        if let Some(Err(e)) = plan.dst.parent().map(std::fs::create_dir_all) {
            return (false, Some(failed("Can't write the clip", e)));
        }
        match mp4::cut_until(&plan.src, plan.range.0, plan.range.1, &tmp, Some(deadline)) {
            Ok(Some(cut)) => match std::fs::rename(&tmp, &plan.dst) {
                Ok(()) => job.add(plan.clip(&cut, cut.bytes)),
                Err(e) => {
                    let _ = std::fs::remove_file(&tmp);
                    (complete, error) = (false, Some(failed("Can't write the clip", e)));
                }
            },
            // The file lost the fragments since the plan, as a repair can do: nothing to cut.
            Ok(None) => {}
            Err(e) if e.kind() == io::ErrorKind::TimedOut => return (false, error),
            Err(e) => (complete, error) = (false, Some(failed("Can't cut the clip", e))),
        }
    }
    (complete, error)
}

/// The clip at the plan's path if it holds every planned fragment; one cut while its video grew is cut again.
fn reuse(plan: &Planned) -> Option<ClipFile> {
    let index = mp4::index_path(&plan.dst).ok()?;
    if index.fragments.len() != plan.fragments || index.complete_len != index.file_len {
        return None;
    }
    touch(&plan.dst).ok()?;
    Some(plan.clip(&plan.cut, index.file_len))
}

/// Clip paths being written or reused, process-wide, and the signal that one was let go.
static HELD: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());
static FREED: Condvar = Condvar::new();

struct PathGuard(PathBuf);

impl Drop for PathGuard {
    fn drop(&mut self) {
        lock(&HELD).remove(&self.0);
        FREED.notify_all();
    }
}

fn lock_path(path: &Path) -> PathGuard {
    let mut held = FREED.wait_while(lock(&HELD), |held| held.contains(path)).unwrap_or_else(|e| e.into_inner());
    held.insert(path.to_path_buf());
    PathGuard(path.to_path_buf())
}

fn try_lock_path(path: &Path) -> Option<PathGuard> {
    lock(&HELD).insert(path.to_path_buf()).then(|| PathGuard(path.to_path_buf()))
}
