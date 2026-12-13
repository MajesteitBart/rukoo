//! Follows `timeline.jsonl` while the recorder writes it, and turns its lines into the
//! `meeting.state` and `mark` events of PROTOCOL.md. Every event's key depends only on the
//! timeline, so a watcher that starts over derives the same keys and nothing is sent twice.
//!
//! Mark ids: user marks keep the recorder's `k-<n>`. Derived marks use `gap-<track>-<at>`,
//! `dev-<track>-<at>`, `silent-<track>-<at>`, `dict-<at>`, and `gap-all-<at>` for a gap in every
//! track (a crash, a suspend), so they never collide with user marks and survive restarts.

use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use voice_protocol::{Mark, MarkKind, MarkTrack, MeetingState, MeetingStateChange, Track};
use voice_recorder::timeline::{Line, SegmentRecord, FILE_NAME};

/// How the recording ended: the timeline's `stop` line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stop {
    pub t: u64,
    pub wall: u64,
    pub reason: String,
}

/// A stretch of dictation on the microphone, in meeting ms; `end` is `None` while it goes on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stretch {
    pub start: u64,
    pub end: Option<u64>,
}

impl Stretch {
    /// Whether the stretch overlaps `[start, end]`.
    pub fn overlaps(&self, start: u64, end: u64) -> bool {
        start < self.end.unwrap_or(u64::MAX) && end > self.start
    }
}

/// An event derived from the timeline.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Derived {
    State(MeetingStateChange),
    Mark(Mark),
}

impl Derived {
    /// The key the pipeline remembers once the event is in the event log.
    pub fn key(&self) -> String {
        match self {
            Derived::State(s) => state_key(s.state, s.at),
            Derived::Mark(m) => mark_key(&m.id, m.kind.as_str(), m.until),
        }
    }
}

pub(crate) fn state_key(state: MeetingState, at: u64) -> String {
    format!("state:{state}:{at}")
}

/// The `kind` of the mark that says a call track held only silence (PROTOCOL.md).
pub(crate) const SILENT: &str = "silent";

/// A mark is sent once, except a `silent` mark, which is sent again with its end when the call
/// had sound; that second one has a key of its own.
pub(crate) fn mark_key(id: &str, kind: &str, until: Option<u64>) -> String {
    match until {
        Some(until) if kind == SILENT => format!("mark:{id}:until:{until}"),
        _ => format!("mark:{id}"),
    }
}

/// A mark with only its id, kind and time.
pub(crate) fn mark_at(id: String, kind: MarkKind, at: u64) -> Mark {
    Mark { id, kind, at, until: None, track: None, detail: None, label: None }
}

/// Turns timeline lines into events and keeps what the transcriber needs: segments, dictation, stop.
#[derive(Clone, Debug, Default)]
pub struct Mapper {
    state: Option<MeetingState>,
    stop: Option<Stop>,
    dictating_since: Option<u64>,
    stretches: Vec<Stretch>,
    /// Tracks without a device, since when.
    lost: BTreeMap<String, u64>,
    /// The `silent` mark each track has open, until its sound.
    silent: BTreeMap<String, Mark>,
    /// The device each track last opened.
    devices: BTreeMap<String, String>,
    ids: HashSet<String>,
    segments: Vec<SegmentRecord>,
    latest_t: u64,
}

impl Mapper {
    /// The events `line` completes, in order.
    pub fn feed(&mut self, line: &Line) -> Vec<Derived> {
        // Nothing follows `stop`; a line that does anyway can't change the recording.
        if self.stop.is_some() {
            return Vec::new();
        }
        if let Some(t) = line.t() {
            self.latest_t = self.latest_t.max(t);
        }
        let mut out = Vec::new();
        match line {
            Line::Session { t, .. } => {
                if self.state.is_none() {
                    self.set_state(&mut out, MeetingState::Recording, *t);
                }
            }
            Line::Track { track, device, .. } => {
                self.devices.insert(track.clone(), device.clone());
            }
            Line::Segment { t, track, seq, file } => {
                self.segments.push(SegmentRecord {
                    track: track.clone(),
                    seq: *seq,
                    t: *t,
                    file: file.clone(),
                    ended: None,
                });
                // A gap after a lost device ends when the track has audio again.
                if let Some(at) = self.lost.remove(track) {
                    self.mark(&mut out, gap(MarkTrack::parse(track), at, *t, "device", track));
                }
            }
            Line::SegmentEnd { track, seq, samples, .. } => {
                if let Some(s) = self.segments.iter_mut().rev().find(|s| s.track == *track && s.seq == *seq) {
                    s.ended = Some(*samples);
                }
            }
            Line::DeviceLost { t, track, .. } => {
                if !self.lost.contains_key(track) {
                    self.lost.insert(track.clone(), *t);
                    let label = self.devices.get(track).cloned();
                    self.mark(&mut out, device(track, *t, "lost", label));
                }
            }
            Line::Device { t, track, device: name, reason } => {
                self.devices.insert(track.clone(), name.clone());
                self.mark(&mut out, device(track, *t, reason, Some(name.clone())));
            }
            Line::Pause { t } => {
                if self.state != Some(MeetingState::Paused) {
                    self.set_state(&mut out, MeetingState::Paused, *t);
                }
            }
            Line::Resume { t } => {
                if self.state == Some(MeetingState::Paused) {
                    self.set_state(&mut out, MeetingState::Recording, *t);
                }
            }
            Line::Mark { t, id, label } => {
                self.mark(&mut out, Mark { label: label.clone(), ..mark_at(id.clone(), MarkKind::User, *t) });
            }
            Line::Dictation { t, state } => match state.as_str() {
                "start" => {
                    self.dictating_since.get_or_insert(*t);
                }
                "end" => self.end_dictation(&mut out, *t),
                _ => {}
            },
            Line::Suspend { t, until } => self.mark(&mut out, gap(None, *t, *until, "suspend", "all")),
            Line::Crash { t, last_seen } => {
                // The recorder died: whatever the app said about dictation went with it.
                self.end_dictation(&mut out, *last_seen);
                self.mark(&mut out, gap(None, *last_seen, *t, "crash", "all"));
            }
            Line::Stop { t, wall, reason } => {
                for (track, at) in std::mem::take(&mut self.lost) {
                    self.mark(&mut out, gap(MarkTrack::parse(&track), at, *t, "device", &track));
                }
                self.end_dictation(&mut out, *t);
                let reason = if reason.is_empty() { "interrupted".to_owned() } else { reason.clone() };
                self.state = Some(MeetingState::Processing);
                out.push(Derived::State(MeetingStateChange {
                    state: MeetingState::Processing,
                    at: *t,
                    ended_at: Some(*wall),
                    reason: Some(reason.clone()),
                }));
                self.stop = Some(Stop { t: *t, wall: *wall, reason });
            }
            // The call track records only exact zeros while another app plays sound: macOS may
            // not let Voice record system audio. Rukoo hears of it at once, not at the end.
            Line::Silent { track, since, .. } => {
                let id = format!("silent-{track}-{since}");
                let mark =
                    Mark { track: MarkTrack::parse(track), ..mark_at(id, MarkKind::Other(SILENT.into()), *since) };
                self.mark(&mut out, mark);
                if let Some(Derived::Mark(sent)) = out.last() {
                    self.silent.insert(track.clone(), sent.clone());
                }
            }
            // The call had sound after all: the same mark again, now with its end, which
            // replaces the first in Rukoo.
            Line::Sound { t, track } => {
                if let Some(mut mark) = self.silent.remove(track) {
                    mark.until = Some((*t).max(mark.at));
                    out.push(Derived::Mark(mark));
                }
            }
            Line::Heartbeat { .. } | Line::Unknown => {}
        }
        out
    }

    fn set_state(&mut self, out: &mut Vec<Derived>, state: MeetingState, at: u64) {
        self.state = Some(state);
        out.push(Derived::State(MeetingStateChange { state, at, ended_at: None, reason: None }));
    }

    fn end_dictation(&mut self, out: &mut Vec<Derived>, t: u64) {
        let Some(start) = self.dictating_since.take() else {
            return;
        };
        let end = t.max(start);
        self.stretches.push(Stretch { start, end: Some(end) });
        let mark = mark_at(format!("dict-{start}"), MarkKind::Dictation, start);
        self.mark(out, Mark { until: Some(end), track: Some(MarkTrack::Mic), ..mark });
    }

    /// Adds a mark, giving it a fresh id should two derived marks ever land on the same one.
    fn mark(&mut self, out: &mut Vec<Derived>, mut mark: Mark) {
        if !self.ids.insert(mark.id.clone()) {
            let base = mark.id.clone();
            let mut n = 2;
            while !self.ids.insert(format!("{base}-{n}")) {
                n += 1;
            }
            mark.id = format!("{base}-{n}");
        }
        out.push(Derived::Mark(mark));
    }

    /// The meeting's state as far as the recording goes: `None` before the first session.
    pub fn state(&self) -> Option<MeetingState> {
        self.state
    }

    pub fn stop(&self) -> Option<&Stop> {
        self.stop.as_ref()
    }

    /// The dictation stretches so far, the open one last.
    pub fn stretches(&self) -> Vec<Stretch> {
        let open = self.dictating_since.map(|start| Stretch { start, end: None });
        self.stretches.iter().copied().chain(open).collect()
    }

    /// When the dictation that is going on now started.
    pub fn dictating_since(&self) -> Option<u64> {
        self.dictating_since
    }

    pub fn segments(&self) -> &[SegmentRecord] {
        &self.segments
    }

    /// The highest meeting time in the timeline so far.
    pub fn latest_t(&self) -> u64 {
        self.latest_t
    }
}

fn gap(track: Option<MarkTrack>, at: u64, until: u64, detail: &str, name: &str) -> Mark {
    let mark = mark_at(format!("gap-{name}-{at}"), MarkKind::Gap, at);
    Mark { until: Some(until.max(at)), track, detail: Some(detail.to_owned()), ..mark }
}

fn device(track: &str, at: u64, detail: &str, label: Option<String>) -> Mark {
    let mark = mark_at(format!("dev-{track}-{at}"), MarkKind::Device, at);
    Mark { track: MarkTrack::parse(track), detail: Some(detail.to_owned()), label, ..mark }
}

/// Every event a whole timeline gives, in order.
pub fn derive(lines: &[Line]) -> (Mapper, Vec<Derived>) {
    let mut mapper = Mapper::default();
    let events = lines.iter().flat_map(|line| mapper.feed(line)).collect();
    (mapper, events)
}

/// Reads the lines the recorder adds to a timeline, from where it left off.
#[derive(Debug)]
pub struct TimelineWatcher {
    path: PathBuf,
    /// Bytes of complete lines read so far.
    offset: u64,
    mapper: Mapper,
}

impl TimelineWatcher {
    pub fn new(meeting_dir: &Path) -> TimelineWatcher {
        TimelineWatcher { path: meeting_dir.join(FILE_NAME), offset: 0, mapper: Mapper::default() }
    }

    /// The events of the complete lines written since the last call; a line without newline waits.
    pub fn poll(&mut self) -> io::Result<Vec<Derived>> {
        let mut file = match File::open(&self.path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e),
        };
        file.seek(SeekFrom::Start(self.offset))?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        let Some(end) = bytes.iter().rposition(|&b| b == b'\n') else {
            return Ok(Vec::new());
        };
        self.offset += end as u64 + 1;
        // A line that doesn't parse is skipped, as voice/RECORDING.md asks of readers.
        let lines = bytes[..end].split(|&b| b == b'\n').filter_map(|raw| serde_json::from_slice::<Line>(raw).ok());
        Ok(lines.flat_map(|line| self.mapper.feed(&line)).collect())
    }

    pub fn mapper(&self) -> &Mapper {
        &self.mapper
    }
}

/// The tracks a meeting names, as protocol tracks, sorted.
pub(crate) fn tracks_of(names: impl IntoIterator<Item = impl AsRef<str>>) -> Vec<Track> {
    let mut tracks: Vec<Track> = names.into_iter().filter_map(|name| Track::parse(name.as_ref())).collect();
    tracks.sort();
    tracks.dedup();
    tracks
}
