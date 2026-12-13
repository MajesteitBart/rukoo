//! Replays the event log to reconcile one track against its committed transcript.db after
//! diarization: missing speakers, then changed passages, each raised above its highest logged
//! revision, then removed speakers. The generation is noted only after every event was appended,
//! so on restart a missing note resumes the reconciliation.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::{Mutex, PoisonError};

use serde_json::{json, Value};
use voice_bridge::{EventLog, LogError, Stored};
use voice_protocol::{events, Passage, Track};

use crate::library::MeetingDir;
use crate::pipeline::{emit_once, event_keys, passage_key};
use crate::speakers::split::SplitError;
use crate::transcript::{
    call_number, mic_number, speaker_for, speaker_track, stored_diarized, TrackDiarized, Transcript,
};

/// The [`EventLog::note`] that every event of a microphone split from before generations is logged.
pub const SPLIT_SENT_NOTE: &str = "split.mic";

/// The [`EventLog::note`] that every event of `track`'s diarization `generation` is in the log.
pub(crate) fn note_key(track: Track, generation: u64) -> String {
    if track == Track::Mic && generation == 0 {
        SPLIT_SENT_NOTE.to_owned()
    } else {
        format!("diarized.{}.{generation}", track.as_str())
    }
}

/// What the log holds of one meeting: the speakers Rukoo has with their track, each passage's
/// latest version, and the highest revision each passage id ever had, also one removed since.
#[derive(Default)]
struct Logged {
    speakers: BTreeMap<String, Option<Track>>,
    passages: HashMap<String, Value>,
    revisions: HashMap<String, u64>,
}

impl Logged {
    fn read(stored: &[Stored]) -> Logged {
        let mut logged = Logged::default();
        for event in stored {
            let Some(id) = event.data["id"].as_str() else {
                continue;
            };
            match event.event.as_str() {
                events::SPEAKER => {
                    let track = event.data["track"].as_str().and_then(Track::parse).or_else(|| speaker_track(id));
                    logged.speakers.insert(id.to_owned(), track);
                }
                events::SPEAKER_REMOVED => {
                    logged.speakers.remove(id);
                }
                events::PASSAGE => {
                    let revision = event.data["revision"].as_u64().unwrap_or(0);
                    let highest = logged.revisions.entry(id.to_owned()).or_insert(0);
                    let newer =
                        logged.passages.get(id).is_none_or(|old| revision >= old["revision"].as_u64().unwrap_or(0));
                    *highest = (*highest).max(revision);
                    if newer {
                        logged.passages.insert(id.to_owned(), event.data.clone());
                    }
                }
                events::PASSAGE_REMOVED => {
                    logged.passages.remove(id);
                }
                _ => {}
            }
        }
        logged
    }
}

/// Sends what `track`'s stored diarization owes Rukoo and returns it with how many events went
/// out. `None` when `known_only` and the log has no events of the meeting.
pub(crate) fn send_owed(
    dir: &MeetingDir,
    log: &EventLog,
    track: Track,
    known_only: bool,
) -> Result<Option<(TrackDiarized, usize)>, SplitError> {
    // One sender at a time: two that read the log before either appends would both send.
    static SENDING: Mutex<()> = Mutex::new(());
    let _one = SENDING.lock().unwrap_or_else(PoisonError::into_inner);
    if !dir.path().is_dir() {
        return Err(SplitError::Stopped);
    }
    let transcript = Transcript::open(dir.path())?;
    let Some(diarized) = transcript.diarized(track)? else {
        return Err(SplitError::Store(match track {
            Track::Mic => "The microphone of this meeting wasn't split.".into(),
            Track::Call => "The call of this meeting wasn't diarized.".into(),
        }));
    };
    let meeting = dir.id().as_str();
    let (_, stored) = log.meeting_events(meeting)?;
    let Some(keys) = event_keys(&stored) else {
        return Err(SplitError::Stopped);
    };
    if known_only && keys.is_empty() {
        return Ok(None);
    }
    let logged = Logged::read(&stored);
    drop(stored);
    let mut emitted: HashSet<String> = keys.into_keys().collect();
    let mut sent = 0;
    let passages: Vec<Passage> =
        transcript.passages()?.into_iter().map(|stored| stored.passage).filter(|p| p.track == track).collect();
    // The track's speakers: those stored, those its passages name, and `mic`, which the microphone
    // always has; `mic` first, then by number.
    let speakers: BTreeSet<(u64, String)> = transcript
        .speakers()?
        .into_iter()
        .map(|s| s.id)
        .chain(passages.iter().filter_map(|p| p.speaker.clone()))
        .chain((track == Track::Mic).then(|| "mic".to_owned()))
        .filter(|id| speaker_track(id) == Some(track))
        .map(|id| (mic_number(&id).or_else(|| call_number(&id)).unwrap_or(0), id))
        .collect();
    let ids: HashSet<&str> = speakers.iter().map(|(_, id)| id.as_str()).collect();
    for (_, id) in &speakers {
        let speaker = match speaker_for(id) {
            Some(speaker) if !logged.speakers.contains_key(id) => speaker,
            _ => continue,
        };
        transcript.save_speaker(&speaker)?;
        // Sent again also when the log has an older `speaker` of it, which a `speaker.removed`
        // took back: `emit_once` would skip that key.
        if let Some(seq) = append(log, meeting, events::SPEAKER, to_data(&speaker))? {
            let key = format!("speaker:{id}");
            transcript.record_emitted(&key, seq)?;
            emitted.insert(key);
            sent += 1;
        }
    }
    for mut passage in passages {
        let data = to_data(&passage);
        if logged.passages.get(&passage.id) == Some(&data) {
            continue;
        }
        let highest = logged.revisions.get(&passage.id).copied().unwrap_or(0);
        if passage.revision <= highest {
            // Rukoo keeps a version it has over one at the same revision or lower.
            passage.revision = highest + 1;
            transcript.update_passage(&passage)?;
        }
        let key = passage_key(&passage.id, passage.revision);
        if emitted.contains(&key) {
            continue;
        }
        emit_once::<SplitError>(log, &transcript, &mut emitted, meeting, key, events::PASSAGE, to_data(&passage))?;
        sent += 1;
    }
    for (id, logged_track) in &logged.speakers {
        if *logged_track != Some(track) || ids.contains(id.as_str()) || id == "mic" {
            continue;
        }
        if append(log, meeting, events::SPEAKER_REMOVED, json!({ "id": id }))?.is_some() {
            sent += 1;
        }
    }
    // Without the note the next start reads the track again.
    if let Err(e) = log.note(meeting, &note_key(track, diarized.generation)) {
        eprintln!(
            "voice-meetings: {meeting}: couldn't note that the {} diarization's events went out: {e}",
            track.as_str()
        );
    }
    Ok(Some((diarized, sent)))
}

/// Appends one event and returns its number; `None` for an event the log refused as malformed,
/// which sending again can't help.
fn append(log: &EventLog, meeting: &str, event: &str, data: Value) -> Result<Option<u64>, SplitError> {
    match log.append(event, Some(meeting), data) {
        Ok(seq) => Ok(Some(seq)),
        Err(e @ (LogError::Invalid(_) | LogError::TooLarge { .. })) => {
            eprintln!("voice-meetings: {meeting}: dropped a {event} event: {e}");
            Ok(None)
        }
        Err(e) => Err(e.into()),
    }
}

/// At Voice's start, before the bridge serves: sends what the stored diarizations of `tracks` still
/// owe Rukoo and returns how many events went out. A track that wasn't diarized costs one read of
/// `transcript.db` (none is created), one noted as sent one more read of the log; a meeting the log
/// has no events of is left alone, since Rukoo doesn't know it from this log. No diarizer runs.
pub(crate) fn catch_up(dir: &MeetingDir, log: &EventLog, tracks: &[Track]) -> Result<usize, SplitError> {
    let mut sent = 0;
    for &track in tracks {
        let Some(generation) = stored_diarized(dir.path(), track) else {
            continue;
        };
        if log.noted(dir.id().as_str(), &note_key(track, generation))? {
            continue;
        }
        if let Some((_, n)) = send_owed(dir, log, track, true)? {
            sent += n;
        }
    }
    Ok(sent)
}

fn to_data(value: &impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("protocol types serialize")
}
