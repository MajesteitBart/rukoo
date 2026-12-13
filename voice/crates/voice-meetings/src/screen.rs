//! Follows a meeting's screen journal (`screen/journal.jsonl`, voice/RECORDING.md "The screen
//! folder"), which the screen process writes, and turns it into the events Rukoo gets: a `frame`
//! for each saved frame, and the screen marks of voice/PROTOCOL.md. Every event has a stable key,
//! so reading the journal again from the start after a restart sends nothing twice.
//!
//! | Journal | Event |
//! |---|---|
//! | `frame` | `frame { id, at, width, height, text }` |
//! | `dropped` video | mark `dropped-video`, kind `video_dropped` |
//! | `dropped` frames | mark `dropped-frames`, kind `dropped` |
//! | `monitor` with reason `user` or `lost` | mark `monitor-<t 9 digits>`, kind `monitor` |
//! | `lock` then `unlock` (or `stop`) | mark `gap-screen-<t>`, kind `screen_gap`, detail `locked` |
//! | `crash` | mark `gap-screen-<lastSeen>`, kind `screen_gap`, detail `crash` |
//! | `device_lost` then `capture` (or `stop`) | mark `gap-screen-<t>`, kind `screen_gap`, detail `device` |
//! | `no_monitor` then `capture` (or `stop`) | mark `gap-screen-<t>`, kind `screen_gap`, detail `monitor` |
//! | `stop` reason `failed`: the app gave up on the screen process | mark `dropped-frames`, kind `dropped`, detail `crash` |

use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use voice_protocol::{Frame, Mark, MarkKind, MarkTrack, MAX_FRAME_TEXT_CHARS};
use voice_screen_files::journal::{JournalReader, Line};
use voice_screen_files::screenfile;

/// How long after the timeline's `stop` a meeting waits for the journal's `stop` when no screen
/// process answers any more. A live one drains its OCR and finalizes its video within seconds.
const SCREEN_STOP_WAIT: Duration = Duration::from_secs(60);
/// How often a waiting meeting asks whether the screen process still lives.
const LIVE_CHECK: Duration = Duration::from_secs(2);
/// The open gaps of [`ScreenFollower`], by index, with their marks' detail.
const LOCKED: usize = 0;
const DEVICE: usize = 1;
const MONITOR: usize = 2;
const GAPS: [&str; 3] = ["locked", "device", "monitor"];

/// An event the screen journal leads to.
#[derive(Clone, Debug, PartialEq)]
pub enum ScreenDerived {
    Frame(Frame),
    Mark(Mark),
}

/// The key the pipeline stores for an event once the log has it: `frame:<id>` or `mark:<id>`.
pub fn derived_key(d: &ScreenDerived) -> String {
    match d {
        ScreenDerived::Frame(frame) => format!("frame:{}", frame.id),
        ScreenDerived::Mark(mark) => format!("mark:{}", mark.id),
    }
}

/// Reads a meeting's screen journal as it grows.
#[derive(Debug)]
pub struct ScreenFollower {
    meeting: PathBuf,
    reader: JournalReader,
    /// The `t` of a `lock`, `device_lost` or `no_monitor` whose end hasn't come yet.
    open: [Option<u64>; 3],
    /// The highest `t` of any line, and whether any line came at all.
    last_t: u64,
    seen_lines: bool,
    /// Whether the journal has its `stop` line.
    stopped: bool,
    finished: bool,
    stop_seen: Option<Instant>,
    live_checked: Option<(Instant, bool)>,
}

impl ScreenFollower {
    pub fn new(meeting: &Path) -> ScreenFollower {
        ScreenFollower {
            meeting: meeting.to_path_buf(),
            reader: JournalReader::new(meeting),
            open: [None; 3],
            last_t: 0,
            seen_lines: false,
            stopped: false,
            finished: false,
            stop_seen: None,
            live_checked: None,
        }
    }

    /// The events of the journal's lines since the last poll. A missing journal has no lines.
    pub fn poll(&mut self) -> io::Result<Vec<ScreenDerived>> {
        let lines = match self.reader.poll() {
            Ok(lines) => lines,
            Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e),
        };
        let mut out = Vec::new();
        for line in &lines {
            self.feed(line, &mut out);
        }
        Ok(out)
    }

    fn feed(&mut self, line: &Line, out: &mut Vec<ScreenDerived>) {
        // Nothing follows `stop`.
        if self.stopped {
            return;
        }
        if let Some(t) = line.t() {
            self.last_t = self.last_t.max(t);
            self.seen_lines = true;
        }
        match line {
            Line::Mode { t, id, mode, reason } => {
                out.push(mark(id.clone(), MarkKind::Other("screen_mode".into()), *t, None, reason, Some(mode)));
            }
            Line::Frame { t, id, width, height, text, .. } => {
                let text = cut(text);
                out.push(ScreenDerived::Frame(Frame { id: id.clone(), at: *t, width: *width, height: *height, text }));
            }
            Line::Dropped { t, what, reason } => {
                let (id, kind) = match what.as_str() {
                    "video" => ("dropped-video", MarkKind::Other("video_dropped".into())),
                    "frames" => ("dropped-frames", MarkKind::Dropped),
                    _ => return,
                };
                out.push(mark(id.into(), kind, *t, None, reason, None));
            }
            Line::Monitor { t, name, reason, .. } if reason == "user" || reason == "lost" => {
                let kind = MarkKind::Other("monitor".into());
                out.push(mark(format!("monitor-{t:09}"), kind, *t, None, reason, Some(name)));
            }
            Line::Lock { t } => {
                self.open[LOCKED].get_or_insert(*t);
            }
            Line::Unlock { t } => {
                if let Some(at) = self.open[LOCKED].take() {
                    out.push(gap(at, *t, "locked"));
                }
            }
            Line::DeviceLost { t } => {
                self.open[DEVICE].get_or_insert(*t);
            }
            Line::NoMonitor { t } => {
                self.open[MONITOR].get_or_insert(*t);
            }
            Line::Capture { t, .. } => {
                for i in [DEVICE, MONITOR] {
                    if let Some(at) = self.open[i].take() {
                        out.push(gap(at, *t, GAPS[i]));
                    }
                }
            }
            Line::Crash { t, last_seen } => {
                // The dead session's open gaps end where it was last seen; the resumed session
                // writes `lock` again when the computer is still locked.
                self.close_open(*last_seen, out);
                out.push(gap(*last_seen, *t, "crash"));
            }
            Line::Stop { t, reason } => {
                self.close_open(*t, out);
                // The app writes `failed` when it gave up restarting the screen process while
                // the meeting records: the screen recording stopped for good, now.
                if reason == "failed" {
                    out.push(mark("dropped-frames".into(), MarkKind::Dropped, *t, None, "crash", None));
                }
                self.stopped = true;
            }
            _ => {}
        }
    }

    /// Ends the open gaps at `until`, leaving out one that would end where it starts.
    fn close_open(&mut self, until: u64, out: &mut Vec<ScreenDerived>) {
        for (open, detail) in self.open.iter_mut().zip(GAPS) {
            if let Some(at) = open.take().filter(|at| *at < until) {
                out.push(gap(at, until, detail));
            }
        }
    }

    /// The marks that close the screen part once the timeline stopped at `timeline_stop_t`: a
    /// gap still open, or the silence after a screen process that vanished without a `stop`.
    /// Returns them once; later calls return nothing.
    fn finish(&mut self, timeline_stop_t: u64) -> Vec<ScreenDerived> {
        let mut out = Vec::new();
        if std::mem::replace(&mut self.finished, true) || self.stopped {
            return out;
        }
        // A gap still open explains the silence to the end; otherwise the process vanished.
        self.close_open(timeline_stop_t.max(self.last_t), &mut out);
        if out.is_empty() && self.seen_lines && self.last_t < timeline_stop_t {
            out.push(gap(self.last_t, timeline_stop_t, "crash"));
        }
        out
    }

    /// For the pipeline at the timeline's `stop`: `Some` with the closing marks once the screen
    /// is settled, which is when the journal has `stop`, or [`SCREEN_STOP_WAIT`] after the
    /// timeline's stop was first seen while no screen process answers. `None` while it waits.
    /// Call [`ScreenFollower::poll`] first; this reads nothing new.
    pub fn settle(&mut self, timeline_stop_t: u64) -> Option<Vec<ScreenDerived>> {
        let no_screen = !self.seen_lines && !voice_screen_files::paths::journal_path(&self.meeting).exists();
        if self.finished || self.stopped || no_screen {
            return Some(self.finish(timeline_stop_t));
        }
        let now = Instant::now();
        let since = *self.stop_seen.get_or_insert(now);
        if now.duration_since(since) < SCREEN_STOP_WAIT {
            return None;
        }
        let live = match self.live_checked {
            Some((at, live)) if now.duration_since(at) < LIVE_CHECK => live,
            _ => {
                let live = screenfile::live(&self.meeting).is_some();
                self.live_checked = Some((now, live));
                live
            }
        };
        (!live).then(|| self.finish(timeline_stop_t))
    }
}

/// Frame text as Rukoo takes it: at most [`MAX_FRAME_TEXT_CHARS`] characters.
fn cut(text: &str) -> String {
    match text.char_indices().nth(MAX_FRAME_TEXT_CHARS) {
        Some((at, _)) => text[..at].to_owned(),
        None => text.to_owned(),
    }
}

fn mark(
    id: String,
    kind: MarkKind,
    at: u64,
    until: Option<u64>,
    detail: &str,
    label: Option<&String>,
) -> ScreenDerived {
    let detail = Some(detail.to_owned());
    ScreenDerived::Mark(Mark { id, kind, at, until, track: Some(MarkTrack::Screen), detail, label: label.cloned() })
}

/// A `screen_gap` mark: the screen has no frames from `at` to `until`.
fn gap(at: u64, until: u64, detail: &str) -> ScreenDerived {
    mark(format!("gap-screen-{at}"), MarkKind::Other("screen_gap".into()), at, Some(until.max(at)), detail, None)
}
