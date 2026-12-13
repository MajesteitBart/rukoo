//! The meeting library: one folder per meeting in `<data>/meetings`, in the format of
//! voice/RECORDING.md.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use voice_bridge::EventLog;
use voice_core::config::Retention;
use voice_protocol::{
    events, MeetingId, MeetingState, MeetingStateChange, MeetingSummary, Object, ScreenMode, StartedBy, Track,
};
use voice_recorder::timeline::{self, Line};

use crate::transcript;
use crate::watcher::derive;

/// The library's folder in Voice's data folder.
pub const MEETINGS: &str = "meetings";
pub const MEETING_FILE: &str = "meeting.json";
/// The version of `meeting.json`, as in voice/RECORDING.md.
const FORMAT_VERSION: u32 = 1;
/// The `meeting.json` field with Settings > Meetings > Keep audio as it was when the meeting
/// started: `days7`, `keep` or `after_transcription`. See [`MeetingDir::retention`].
const RETENTION_FIELD: &str = "retention";

/// `meeting.json`, written once before the recorder starts; [`RETENTION_FIELD`] is read on its own.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingFile {
    pub id: MeetingId,
    #[serde(default)]
    pub title: String,
    /// Wall time the app made the meeting; the meeting's `startedAt`.
    pub created_at: u64,
    pub tracks: Vec<Track>,
    /// The recorder source of each track, such as `"mic": "default-input"`.
    #[serde(default)]
    pub sources: BTreeMap<String, String>,
    #[serde(default)]
    pub screen: ScreenMode,
    pub started_by: StartedBy,
    #[serde(default)]
    pub context: Option<Object>,
    #[serde(default = "format_version")]
    pub version: u32,
}

fn format_version() -> u32 {
    FORMAT_VERSION
}

impl MeetingFile {
    /// The data of the meeting's `meeting.started` event.
    pub fn started(&self) -> Value {
        json!({
            "title": self.title,
            "startedAt": self.created_at,
            "tracks": self.tracks,
            "screen": self.screen,
            "startedBy": self.started_by,
            "context": self.context,
        })
    }
}

/// What a new meeting records.
#[derive(Clone, Debug, PartialEq)]
pub struct CreateMeeting {
    pub title: String,
    pub tracks: Vec<Track>,
    /// The recorder source of each track, such as `"mic" => "default-input"`.
    pub sources: BTreeMap<String, String>,
    pub screen: ScreenMode,
    pub started_by: StartedBy,
    /// The object `meeting.start` passed, kept unchanged.
    pub context: Option<Object>,
}

/// One meeting's folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MeetingDir {
    id: MeetingId,
    path: PathBuf,
}

impl MeetingDir {
    /// The meeting in `path`, whose folder name is its id.
    pub fn at(path: &Path) -> Option<MeetingDir> {
        let id = MeetingId::parse(path.file_name()?.to_str()?)?;
        Some(MeetingDir { id, path: path.to_owned() })
    }

    pub fn id(&self) -> &MeetingId {
        &self.id
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn meeting(&self) -> io::Result<MeetingFile> {
        let bytes = fs::read(self.path.join(MEETING_FILE))?;
        serde_json::from_slice(&bytes).map_err(io::Error::other)
    }

    /// The timeline's complete lines; an unreadable timeline reads as empty.
    pub fn timeline(&self) -> Vec<Line> {
        timeline::read(&self.path.join(timeline::FILE_NAME)).unwrap_or_default()
    }

    /// The folder that holds the recorded audio. Retention removes it; the text stays.
    pub fn audio_dir(&self) -> PathBuf {
        self.path.join("audio")
    }

    /// `screen/video`, `screen/frames` and `screen/clips`, which retention removes with `audio/`;
    /// the screen journal stays, so frame text survives.
    pub fn screen_media_dirs(&self) -> [PathBuf; 3] {
        voice_screen_files::paths::media_dirs(&self.path)
    }

    /// Whether any recorded media is left: audio or screen media.
    pub fn has_media(&self) -> bool {
        self.audio_dir().is_dir() || self.screen_media_dirs().iter().any(|d| d.is_dir())
    }

    /// How long this meeting's audio is kept, as chosen when it started (as Ownkey did, so a
    /// changed setting never removes older audio). `None` for an older or unreadable file.
    pub fn retention(&self) -> Option<Retention> {
        let bytes = fs::read(self.path.join(MEETING_FILE)).ok()?;
        let value: Value = serde_json::from_slice(&bytes).ok()?;
        serde_json::from_value(value.get(RETENTION_FIELD)?.clone()).ok()
    }

    /// Whether the timeline ends with `stop`. Reads only the end of the file.
    pub fn stopped(&self) -> bool {
        last_line(&self.path.join(timeline::FILE_NAME)).is_some_and(|line| matches!(line, Line::Stop { .. }))
    }
}

/// The meetings in `<data>/meetings`.
#[derive(Clone, Debug)]
pub struct Library {
    root: PathBuf,
    /// The retention new meetings get in `meeting.json`; clones share it.
    retention: Arc<Mutex<Option<Retention>>>,
}

impl Library {
    /// Opens the library of a data folder, creating `meetings/` when it's missing.
    pub fn open(data_dir: &Path) -> io::Result<Library> {
        let root = data_dir.join(MEETINGS);
        fs::create_dir_all(&root)?;
        Ok(Library { root, retention: Arc::default() })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The audio retention new meetings keep (Settings > Meetings > Keep audio), set on change.
    pub fn set_retention(&self, retention: Retention) {
        *self.retention.lock().unwrap_or_else(PoisonError::into_inner) = Some(retention);
    }

    /// Makes a new meeting's folder and `meeting.json`, trying another id while one is taken.
    pub fn create(&self, args: &CreateMeeting) -> io::Result<MeetingDir> {
        let now = SystemTime::now();
        let created_at =
            now.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
        for _ in 0..64 {
            let id = MeetingId::new(now);
            let path = self.root.join(id.as_str());
            match fs::create_dir(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
            let file = MeetingFile {
                id: id.clone(),
                title: args.title.clone(),
                created_at,
                tracks: args.tracks.clone(),
                sources: args.sources.clone(),
                screen: args.screen,
                started_by: args.started_by,
                context: args.context.clone(),
                version: FORMAT_VERSION,
            };
            let retention = *self.retention.lock().unwrap_or_else(PoisonError::into_inner);
            let written = serde_json::to_value(&file).map_err(io::Error::other).and_then(|mut value| {
                if let Some(retention) = retention {
                    value[RETENTION_FIELD] = json!(retention);
                }
                write_atomic(&path.join(MEETING_FILE), &value)
            });
            if let Err(e) = written {
                let _ = fs::remove_dir_all(&path);
                return Err(e);
            }
            return Ok(MeetingDir { id, path });
        }
        Err(io::Error::new(io::ErrorKind::AlreadyExists, "no free meeting id in this second"))
    }

    pub fn dir(&self, id: &str) -> Option<MeetingDir> {
        let id = MeetingId::parse(id)?;
        let path = self.root.join(id.as_str());
        path.join(MEETING_FILE).is_file().then_some(MeetingDir { id, path })
    }

    /// Every meeting folder that has a `meeting.json`.
    pub fn dirs(&self) -> Vec<MeetingDir> {
        let Ok(entries) = fs::read_dir(&self.root) else {
            return Vec::new();
        };
        let mut dirs: Vec<MeetingDir> = entries
            .filter_map(Result::ok)
            .filter_map(|e| MeetingDir::at(&e.path()))
            .filter(|d| d.path.join(MEETING_FILE).is_file())
            .collect();
        dirs.sort_by(|a, b| a.id.cmp(&b.id));
        dirs
    }

    /// The newest meetings first, at most `limit`, in the shape of `meeting.list`.
    pub fn list(&self, limit: usize) -> Vec<MeetingSummary> {
        let mut all: Vec<MeetingSummary> = self
            .dirs()
            .iter()
            .filter_map(|dir| {
                let file = dir.meeting().ok()?;
                let state = recorded_state(dir);
                Some(MeetingSummary {
                    id: dir.id.clone(),
                    title: file.title,
                    started_at: file.created_at,
                    ended_at: state.ended_at,
                    state: state.state,
                    duration: state.length,
                })
            })
            .collect();
        all.sort_by(|a, b| b.started_at.cmp(&a.started_at).then_with(|| b.id.cmp(&a.id)));
        all.truncate(limit);
        all
    }

    /// The snapshot `meeting.get` answers: `{ meeting, speakers, passages, marks, frames, head }`,
    /// the current version of everything the event log holds for the meeting up to `head`. Frames
    /// keep their text newest first while they stay under `SNAPSHOT_FRAME_TEXT`; older ones come
    /// with `"text": ""` and `"textOmitted": true`, and `frame.get` has their text.
    pub fn get(&self, id: &str, log: &EventLog) -> Option<Value> {
        let dir = self.dir(id)?;
        let file = dir.meeting().ok()?;
        let (head, stored) = log.meeting_events(id).ok()?;
        let mut snapshot = Snapshot { meeting: file.started(), ..Snapshot::default() };
        for event in &stored {
            if event.event == events::MEETING_REMOVED {
                return None;
            }
            snapshot.apply(&event.event, &event.data);
        }
        let state = match snapshot.state.take() {
            Some(change) => Known {
                state: change.state,
                at: Some(change.at),
                ended_at: change.ended_at,
                reason: change.reason,
                length: change.at,
            },
            None => recorded_state(&dir),
        };
        Some(snapshot.finish(id, state, head))
    }

    /// Meetings whose timeline has no `stop` and whose recorder doesn't answer: the app finalizes
    /// them at its start. One being created right now counts too, so call this before starting.
    pub fn interrupted(&self) -> Vec<String> {
        self.dirs()
            .into_iter()
            .filter(|d| !d.stopped())
            .filter(|d| voice_recorder::meeting::live_recorder(&d.path).is_none())
            .map(|d| d.id.into_string())
            .collect()
    }

    /// Bytes on disk in the library.
    pub fn usage_bytes(&self) -> u64 {
        folder_size(&self.root)
    }
}

/// A meeting's state as far as it is known.
struct Known {
    state: MeetingState,
    /// The meeting time of the change, when it is known.
    at: Option<u64>,
    ended_at: Option<u64>,
    reason: Option<String>,
    /// The meeting's length so far.
    length: u64,
}

/// The meeting's state from what the pipeline stored, or else from the timeline.
fn recorded_state(dir: &MeetingDir) -> Known {
    if let Some(o) = transcript::stored_outcome(&dir.path) {
        return Known { state: o.state, at: Some(o.at), ended_at: Some(o.ended_at), reason: o.reason, length: o.at };
    }
    let (mapper, _) = derive(&dir.timeline());
    match mapper.stop() {
        Some(stop) => Known {
            state: MeetingState::Processing,
            at: Some(stop.t),
            ended_at: Some(stop.wall),
            reason: Some(stop.reason.clone()),
            length: stop.t,
        },
        None => Known {
            state: mapper.state().unwrap_or(MeetingState::Recording),
            at: None,
            ended_at: None,
            reason: None,
            length: mapper.latest_t(),
        },
    }
}

/// The meeting as its events describe it, the newest version of each thing.
#[derive(Default)]
struct Snapshot {
    meeting: Value,
    state: Option<MeetingStateChange>,
    speakers: Vec<(String, Value)>,
    passages: HashMap<String, Value>,
    marks: HashMap<String, Value>,
    frames: HashMap<String, Value>,
}

impl Snapshot {
    fn apply(&mut self, event: &str, data: &Value) {
        match (event, data["id"].as_str().map(str::to_owned)) {
            (events::MEETING_STARTED, _) => self.meeting = data.clone(),
            (events::MEETING_STATE, _) => {
                if let Ok(state) = serde_json::from_value(data.clone()) {
                    self.state = Some(state);
                }
            }
            (events::SPEAKER, Some(id)) => match self.speakers.iter_mut().find(|(known, _)| *known == id) {
                Some(entry) => entry.1 = data.clone(),
                None => self.speakers.push((id, data.clone())),
            },
            // A diarization that ran again left the speaker without passages.
            (events::SPEAKER_REMOVED, Some(id)) => self.speakers.retain(|(known, _)| *known != id),
            (events::PASSAGE, Some(id)) => {
                let revision = |v: &Value| v["revision"].as_u64().unwrap_or(0);
                if self.passages.get(&id).is_none_or(|old| revision(data) >= revision(old)) {
                    self.passages.insert(id, data.clone());
                }
            }
            (events::PASSAGE_REMOVED, Some(id)) => {
                self.passages.remove(&id);
            }
            (events::MARK, Some(id)) => {
                self.marks.insert(id, data.clone());
            }
            (events::FRAME, Some(id)) => {
                self.frames.insert(id, data.clone());
            }
            _ => {}
        }
    }

    fn finish(self, id: &str, state: Known, head: u64) -> Value {
        let mut meeting = match self.meeting {
            Value::Object(object) => object,
            _ => Map::new(),
        };
        meeting.insert("id".into(), id.into());
        meeting.insert("state".into(), state.state.as_str().into());
        if let Some(at) = state.at {
            meeting.insert("at".into(), at.into());
        }
        meeting.insert("endedAt".into(), json!(state.ended_at));
        if let Some(reason) = state.reason {
            meeting.insert("reason".into(), reason.into());
        }
        let passages = sorted(self.passages.into_values(), "start", "track");
        let marks = sorted(self.marks.into_values(), "at", "id");
        let speakers: Vec<Value> = self.speakers.into_iter().map(|(_, v)| v).collect();
        let frames = snapshot_frames(sorted(self.frames.into_values(), "at", "id"));
        json!({
            "meeting": meeting,
            "speakers": speakers,
            "passages": passages,
            "marks": marks,
            "frames": frames,
            "head": head,
        })
    }
}

/// The values sorted by the number under `first`, then the text under `second`.
fn sorted(values: impl Iterator<Item = Value>, first: &str, second: &str) -> Vec<Value> {
    let mut values: Vec<Value> = values.collect();
    values.sort_by_key(|v| (v[first].as_u64().unwrap_or(0), v[second].as_str().unwrap_or("").to_owned()));
    values
}

/// The snapshot's frames, oldest first. Walking from the newest back, each keeps its text while
/// the frames' JSON stays within `SNAPSHOT_FRAME_TEXT`; every older frame gets `"text": ""` and
/// `"textOmitted": true`, so a meeting with hours of text-heavy frames still fits one reply.
fn snapshot_frames(frames: Vec<Value>) -> Vec<Value> {
    let size = |v: &Value| serde_json::to_vec(v).map_or(0, |b| b.len()) + 1;
    let omitted: Vec<Value> = frames
        .iter()
        .map(|frame| {
            let mut short = frame.clone();
            // A frame without text has nothing to leave out.
            if frame["text"].as_str().is_some_and(|text| !text.is_empty()) {
                short["text"] = json!("");
                short["textOmitted"] = json!(true);
            }
            short
        })
        .collect();
    // What the frames take with no text at all, plus the brackets; each text kept adds to it.
    let mut total: usize = 2 + omitted.iter().map(size).sum::<usize>();
    let mut keep = frames.len();
    for (frame, short) in frames.iter().zip(&omitted).rev() {
        let extra = size(frame).saturating_sub(size(short));
        if total + extra > voice_protocol::SNAPSHOT_FRAME_TEXT {
            break;
        }
        total += extra;
        keep -= 1;
    }
    frames
        .into_iter()
        .zip(omitted)
        .enumerate()
        .map(|(i, (frame, short))| if i < keep { short } else { frame })
        .collect()
}

/// Writes JSON to a temporary name and renames it into place, so a reader never sees half.
fn write_atomic(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(value).map_err(io::Error::other)?;
    {
        let mut out = File::create(&tmp)?;
        out.write_all(&bytes)?;
        out.sync_data()?;
    }
    fs::rename(&tmp, path)
}

/// The last complete line of a timeline that parses. Nothing follows `stop`, so this tells
/// whether a recording ended without reading an hour of heartbeats.
fn last_line(path: &Path) -> Option<Line> {
    const TAIL: u64 = 64 * 1024;
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(TAIL))).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    let end = bytes.iter().rposition(|&b| b == b'\n')?;
    // When the tail starts mid-line, its first piece doesn't parse and is passed over.
    bytes[..end].split(|&b| b == b'\n').rev().find_map(|raw| serde_json::from_slice::<Line>(raw).ok())
}

/// The bytes of every file under `path`.
pub(crate) fn folder_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    entries
        .filter_map(Result::ok)
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => folder_size(&entry.path()),
            Ok(_) => entry.metadata().map_or(0, |m| m.len()),
            Err(_) => 0,
        })
        .sum()
}
