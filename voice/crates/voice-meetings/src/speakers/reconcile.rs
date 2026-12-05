//! What a stored diarization of a track owes Rukoo, sent through the event log.
//!
//! A diarization changes the track's passages and speakers in `transcript.db` in one transaction,
//! and its events follow. Voice can quit in between, a power cut can lose the last events, and a
//! run can take ids away that live labels or an earlier run gave. So the sender keeps no record
//! of its own: it reads the meeting's events in the order they were logged, which gives the
//! speakers Rukoo has (a `speaker` not taken back by a later `speaker.removed`) and each passage's
//! latest version (the highest revision, unless a `passage.removed` followed), and sends what
//! differs from `transcript.db`, in this order:
//!
//! 1. a `speaker` for each speaker of the track that Rukoo doesn't have,
//! 2. a `passage` for each passage of the track that Rukoo lacks or has in another version, at a
//!    revision higher than any it had: one that isn't higher gets the next one in
//!    `transcript.db` first,
//! 3. a `speaker.removed` for each speaker of the track Rukoo has that `transcript.db` no longer
//!    has.
//!
//! Then it notes the diarization's generation in the log ([`note_key`]), after those events, so a
//! power cut that lost any of them lost the note too, and Voice's next start reads only the note
//! of a diarization whose events all went out.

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

/// The [`EventLog::note`] that every event of a microphone split stored before Voice counted
/// generations is in the log.
pub const SPLIT_SENT_NOTE: &str = "split.mic";

/// The [`EventLog::note`] that every event of generation `generation` of `track`'s diarization is
/// in the log: `diarized.<track>.<generation>`, and for a split without a generation
/// [`SPLIT_SENT_NOTE`], as Voice noted it then.
pub(crate) fn note_key(track: Track, generation: u64) -> String {
    if track == Track::Mic && generation == 0 {
        SPLIT_SENT_NOTE.to_owned()
    } else {
        format!("diarized.{}.{generation}", track.as_str())
    }
}

/// What the log holds of one meeting.
#[derive(Default)]
struct Logged {
    /// The speakers Rukoo has, with their track.
    speakers: BTreeMap<String, Option<Track>>,
    /// Each passage's latest version.
    passages: HashMap<String, Value>,
    /// The highest revision each passage id ever had, also one removed since.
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
                    let track = event.data["track"]
                        .as_str()
                        .and_then(Track::parse)
                        .or_else(|| speaker_track(id));
                    logged.speakers.insert(id.to_owned(), track);
                }
                events::SPEAKER_REMOVED => {
                    logged.speakers.remove(id);
                }
                events::PASSAGE => {
                    let revision = event.data["revision"].as_u64().unwrap_or(0);
                    let highest = logged.revisions.entry(id.to_owned()).or_insert(0);
                    let newer = logged
                        .passages
                        .get(id)
                        .is_none_or(|old| revision >= old["revision"].as_u64().unwrap_or(0));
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

/// The order speakers go out in: `mic` first, then by number.
fn speaker_order(id: &str) -> (u64, String) {
    (
        mic_number(id).or_else(|| call_number(id)).unwrap_or(0),
        id.to_owned(),
    )
}

fn not_diarized(track: Track) -> SplitError {
    SplitError::Store(match track {
        Track::Mic => "The microphone of this meeting wasn't split.".into(),
        Track::Call => "The call of this meeting wasn't diarized.".into(),
    })
}

/// Sends what `track`'s stored diarization owes Rukoo (see the module docs) and returns the
/// stored diarization and how many events went out. `None` when `known_only` and the log has no
/// events of the meeting, which Rukoo then doesn't know from this log.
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
        return Err(not_diarized(track));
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

    let passages: Vec<Passage> = transcript
        .passages()?
        .into_iter()
        .map(|stored| stored.passage)
        .filter(|p| p.track == track)
        .collect();
    // The track's speakers: those stored for it, those its passages name, and `mic`, which the
    // microphone always has.
    let speakers: BTreeSet<(u64, String)> = transcript
        .speakers()?
        .into_iter()
        .map(|s| s.id)
        .chain(passages.iter().filter_map(|p| p.speaker.clone()))
        .chain((track == Track::Mic).then(|| "mic".to_owned()))
        .filter(|id| speaker_track(id) == Some(track))
        .map(|id| speaker_order(&id))
        .collect();
    let ids: HashSet<&str> = speakers.iter().map(|(_, id)| id.as_str()).collect();

    for (_, id) in &speakers {
        if logged.speakers.contains_key(id) {
            continue;
        }
        let Some(speaker) = speaker_for(id) else {
            continue;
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
        emit_once::<SplitError>(
            log,
            &transcript,
            &mut emitted,
            meeting,
            key,
            events::PASSAGE,
            to_data(&passage),
        )?;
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
    // Every event the diarization owes is in the log now. Without the note the next start reads
    // the track again.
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
fn append(
    log: &EventLog,
    meeting: &str,
    event: &str,
    data: Value,
) -> Result<Option<u64>, SplitError> {
    match log.append(event, Some(meeting), data) {
        Ok(seq) => Ok(Some(seq)),
        Err(e @ (LogError::Invalid(_) | LogError::TooLarge { .. })) => {
            eprintln!("voice-meetings: {meeting}: dropped a {event} event: {e}");
            Ok(None)
        }
        Err(e) => Err(e.into()),
    }
}

/// At Voice's start, before the bridge serves: sends what the stored diarizations of `tracks`
/// still owe Rukoo, as when Voice quit between storing one and sending its events. Returns how
/// many events went out. A track that wasn't diarized costs one read of the meeting's
/// `transcript.db`, and none is created; one whose events the log noted as all sent costs one
/// more read of the log; only a track without that note is read again in full. A meeting the log
/// has no events of is left alone, since Rukoo doesn't know it from this log. No diarizer runs.
pub(crate) fn catch_up(
    dir: &MeetingDir,
    log: &EventLog,
    tracks: &[Track],
) -> Result<usize, SplitError> {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn stored(seq: u64, event: &str, data: Value) -> Stored {
        Stored {
            seq,
            event: event.into(),
            meeting: Some("m-20261204-100000-0001".into()),
            created_at: 0,
            data,
        }
    }

    #[test]
    fn the_log_says_which_speakers_rukoo_has_and_each_passage_s_latest_version() {
        let p = |id: &str, revision: u64, speaker: &str| json!({ "id": id, "revision": revision, "speaker": speaker });
        let logged = Logged::read(&[
            stored(
                1,
                events::SPEAKER,
                json!({"id":"call-1","track":"call","label":"Speaker 1"}),
            ),
            stored(
                2,
                events::SPEAKER,
                json!({"id":"call-2","track":"call","label":"Speaker 2"}),
            ),
            stored(
                3,
                events::SPEAKER,
                json!({"id":"mic-2","track":"mic","label":"Microphone 2"}),
            ),
            stored(4, events::PASSAGE, p("call-000001000", 1, "call-1")),
            stored(5, events::PASSAGE, p("call-000001000", 3, "call-2")),
            // An older revision that came late doesn't replace the newer one.
            stored(6, events::PASSAGE, p("call-000001000", 2, "call-1")),
            stored(7, events::PASSAGE, p("call-000005000", 4, "call-1")),
            stored(8, events::PASSAGE_REMOVED, json!({"id":"call-000005000"})),
            stored(9, events::SPEAKER_REMOVED, json!({"id":"call-2"})),
        ]);
        let speakers: Vec<(&str, Option<Track>)> = logged
            .speakers
            .iter()
            .map(|(id, t)| (id.as_str(), *t))
            .collect();
        assert_eq!(
            speakers,
            [("call-1", Some(Track::Call)), ("mic-2", Some(Track::Mic))]
        );
        assert_eq!(
            logged.passages["call-000001000"],
            p("call-000001000", 3, "call-2")
        );
        assert!(!logged.passages.contains_key("call-000005000"));
        assert_eq!(
            logged.revisions["call-000005000"], 4,
            "removed, not forgotten"
        );
        assert_eq!(logged.revisions["call-000001000"], 3);
    }

    #[test]
    fn notes_name_the_track_and_its_generation() {
        assert_eq!(note_key(Track::Mic, 0), SPLIT_SENT_NOTE);
        assert_eq!(note_key(Track::Mic, 2), "diarized.mic.2");
        assert_eq!(note_key(Track::Call, 1), "diarized.call.1");
        assert_eq!(note_key(Track::Call, 0), "diarized.call.0");
        assert!(speaker_order("mic") < speaker_order("mic-2"));
        assert!(speaker_order("call-2") < speaker_order("call-10"));
    }
}
