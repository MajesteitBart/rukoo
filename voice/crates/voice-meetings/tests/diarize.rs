//! Diarizing a track of a stopped meeting (`speakers.diarize`), with a fake pyannoteAI job and the
//! scripted diarizer instead of the network and the NeMo worker: the WAV file pyannoteAI gets and
//! the turns that come back in meeting time, call ids by first turn, the bleed gate on the
//! microphone only, a forced run that replaces speakers and takes ids back, a stored result that
//! only reconciles, events owed after a quit, and failures and stops that leave the meeting as it
//! was.

mod common;

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use serde_json::{json, Value};
use voice_bridge::{EventLog, Stored};
use voice_core::speakers::pyannote::BatchStage;
use voice_core::{Hints, ProviderError};
use voice_meetings::transcript::{DIARIZED_CALL_KEY, LABELLED_KEY};
use voice_meetings::{
    catch_up_diarization, diarize_track, diarized_track, split_microphone, split_microphone_with,
    split_voices, track_end, FollowerTiming, Library, MeetingDir, Pipeline, PipelineOptions,
    PipelineState, PostDiarizer, SplitError, TimedSpeechToText, TimedText, Timing,
    TrackDiarization, Transcript,
};
use voice_protocol::{SplitStage, Track};

fn fast() -> Timing {
    Timing {
        poll: Duration::from_millis(10),
        busy_poll: Duration::from_millis(1),
        retry_first: Duration::from_millis(10),
        retry_max: Duration::from_millis(40),
        attempts_after_stop: 3,
    }
}

/// Orukeet-like word timings from [`Bursts`]: one passage per burst of sound.
fn timed() -> PipelineOptions {
    PipelineOptions {
        timed: Some(Arc::new(Bursts)),
        timing: fast(),
        ..PipelineOptions::new(Arc::new(Offline))
    }
}

fn transcribe(rec: &Recording, log: &EventLog) {
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), timed());
    wait_for_state(&handle, PipelineState::is_final);
    assert_eq!(handle.state(), PipelineState::Done);
    handle.shutdown();
}

fn length_ms(pieces: &[(f64, Option<usize>)]) -> u64 {
    (pieces.iter().map(|p| p.0).sum::<f64>() * 1000.0).round() as u64
}

fn no_stop() -> AtomicBool {
    AtomicBool::new(false)
}

fn cloud(fake: &FakeBatch) -> PostDiarizer {
    PostDiarizer::Cloud(Arc::new(fake.clone()))
}

fn diarize(
    dir: &MeetingDir,
    log: &EventLog,
    track: Track,
    diarizer: &PostDiarizer,
    force: bool,
) -> Result<TrackDiarization, SplitError> {
    diarize_track(
        dir,
        log,
        track,
        diarizer,
        force,
        &FollowerTiming::default(),
        &no_stop(),
        &|_, _, _| {},
    )
}

/// pyannoteAI's stored result: `voices` on the track, from its `generation`th run.
fn pyannote(voices: u64, generation: u64) -> TrackDiarization {
    TrackDiarization {
        voices,
        engine: Some("pyannote".into()),
        model: Some("precision-3".into()),
        generation: Some(generation),
    }
}

/// The call's first segment from 0 s and its second from 20 s, after the device was gone.
fn call_before() -> Vec<(f64, Option<usize>)> {
    vec![
        (0.5, None),
        (2.0, Some(1)), // 0.5-2.5 s
        (1.0, None),
        (2.0, Some(0)), // 3.5-5.5 s
        (0.5, None),
    ]
}

fn call_after() -> Vec<(f64, Option<usize>)> {
    vec![
        (0.5, None),
        (2.0, Some(2)), // 20.5-22.5 s
        (1.0, None),
        (1.5, Some(1)), // 23.5-25 s
        (0.5, None),
    ]
}

/// Who speaks when on the call of [`two_part_call`].
fn call_timeline() -> Vec<(u64, u64, usize)> {
    let mut timeline = timeline_of(&call_before(), 0);
    timeline.extend(timeline_of(&call_after(), 20_000));
    timeline
}

/// A stopped meeting with a quiet microphone and a call in two segments with a gap, transcribed
/// without labels, so every call passage is `call-1`.
fn two_part_call(lib: &Library, log: &EventLog) -> Recording {
    let rec = Recording::new(lib, &[Track::Mic, Track::Call]);
    rec.session(0, 1);
    rec.segment("mic", 1, 0, &voices(&[(25.5, None)]));
    rec.segment("call", 1, 0, &voices(&call_before()));
    rec.segment("call", 2, 20_000, &voices(&call_after()));
    rec.stop(25_500);
    transcribe(&rec, log);
    rec
}

/// The last revision of each passage on `track`, by start: (id, start, end, speaker, revision).
fn last_passages(events: &[Stored], track: &str) -> Vec<(String, u64, u64, String, u64)> {
    let mut last: BTreeMap<String, &Value> = BTreeMap::new();
    for p in of(events, "passage") {
        if p["track"] == track {
            let id = p["id"].as_str().unwrap().to_owned();
            if last
                .get(&id)
                .is_none_or(|old| p["revision"].as_u64() >= old["revision"].as_u64())
            {
                last.insert(id, p);
            }
        }
    }
    let mut list: Vec<(String, u64, u64, String, u64)> = last
        .values()
        .map(|p| {
            (
                p["id"].as_str().unwrap().to_owned(),
                p["start"].as_u64().unwrap(),
                p["end"].as_u64().unwrap(),
                p["speaker"].as_str().unwrap_or_default().to_owned(),
                p["revision"].as_u64().unwrap(),
            )
        })
        .collect();
    list.sort_by_key(|p| p.1);
    list
}

/// Who has each passage of `track`: (hidden speaker, speaker id).
fn who_has(
    events: &[Stored],
    track: &str,
    timeline: &[(u64, u64, usize)],
) -> Vec<(Option<usize>, String)> {
    last_passages(events, track)
        .into_iter()
        .map(|(_, start, end, speaker, _)| (who(timeline, start, end), speaker))
        .collect()
}

/// The meeting's speakers as `meeting.get` folds them from its events.
fn snapshot_speakers(lib: &Library, log: &EventLog, rec: &Recording) -> Vec<String> {
    lib.get(&rec.id(), log).unwrap()["speakers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap().to_owned())
        .collect()
}

fn meta(rec: &Recording, key: &str) -> Option<String> {
    Transcript::open(rec.dir.path())
        .unwrap()
        .meta_get(key)
        .unwrap()
}

/// [`Bursts`] for the first `left` windows, then a provider that went away.
struct BurstsUntil(AtomicUsize);

impl TimedSpeechToText for BurstsUntil {
    fn transcribe_timed(&self, pcm: &[i16], hints: &Hints) -> Result<TimedText, ProviderError> {
        let mut left = self.0.load(Ordering::SeqCst);
        let took = loop {
            if left == 0 {
                break false;
            }
            match self
                .0
                .compare_exchange(left, left - 1, Ordering::SeqCst, Ordering::SeqCst)
            {
                Ok(_) => break true,
                Err(now) => left = now,
            }
        };
        if !took {
            return Err(ProviderError::new(
                voice_core::ErrorKind::Network,
                "Network error. Check your connection.",
            ));
        }
        Bursts.transcribe_timed(pcm, hints)
    }
}

/// A call transcribed without labels whose transcription failed partway, and which Identify
/// speakers diarized after the meeting, gives the passages a retry writes the voices of that
/// diarization's turns, as the microphone does after a split, instead of `call-1`.
#[test]
fn call_passages_a_retry_writes_after_a_call_diarization_take_its_voices() {
    let tmp = TempDir::new("diarize-retry");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = Recording::new(&lib, &[Track::Mic, Track::Call]);
    rec.session(0, 1);
    rec.segment("mic", 1, 0, &voices(&[(25.5, None)]));
    rec.segment("call", 1, 0, &voices(&call_before()));
    rec.segment("call", 2, 20_000, &voices(&call_after()));
    rec.stop(25_500);
    // The provider heard the call's first stretch and then went away.
    let failing = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        PipelineOptions {
            timed: Some(Arc::new(BurstsUntil(AtomicUsize::new(1)))),
            ..timed()
        },
    );
    wait_for_state(&failing, PipelineState::is_final);
    assert!(matches!(failing.state(), PipelineState::Failed { .. }));
    failing.shutdown();
    let heard = last_passages(&events(&log, &rec.id()), "call");
    assert!(
        !heard.is_empty() && heard.iter().all(|p| p.3 == "call-1" && p.2 <= 6_000),
        "{heard:?}"
    );

    diarize(
        &rec.dir,
        &log,
        Track::Call,
        &cloud(&FakeBatch::default()),
        false,
    )
    .unwrap();
    let before = events(&log, &rec.id()).len();

    // Voice transcribes the rest again: each new passage has the voice the stored turns give it.
    transcribe(&rec, &log);
    let all = events(&log, &rec.id());
    assert_eq!(
        who_has(&all, "call", &call_timeline()),
        [
            (Some(1), "call-1".into()),
            (Some(0), "call-2".into()),
            (Some(2), "call-3".into()),
            (Some(1), "call-1".into()),
        ]
    );
    // The new voice reached Rukoo before its first passage.
    let new = &all[before..];
    let speaker = new
        .iter()
        .position(|e| e.event == "speaker" && e.data["id"] == "call-3")
        .expect("call-3");
    let passage = new
        .iter()
        .position(|e| e.event == "passage" && e.data["speaker"] == "call-3")
        .unwrap();
    assert!(speaker < passage);
    assert_no_repeats(&all);
}

#[test]
fn the_call_goes_to_pyannote_without_its_gaps_and_its_turns_come_back_in_meeting_time() {
    let tmp = TempDir::new("diarize-call");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = two_part_call(&lib, &log);
    let before = events(&log, &rec.id());
    assert!(who_has(&before, "call", &call_timeline())
        .iter()
        .all(|(_, id)| id == "call-1"));

    let fake = FakeBatch::default();
    let seen = Mutex::new(Vec::new());
    let found = diarize_track(
        &rec.dir,
        &log,
        Track::Call,
        &cloud(&fake),
        false,
        &FollowerTiming::default(),
        &no_stop(),
        &|at, end, stage| seen.lock().unwrap().push((at, end, stage)),
    )
    .unwrap();
    assert_eq!(found, pyannote(3, 1));
    let end = track_end(&rec.dir, Track::Call).unwrap();
    assert_eq!(end, 25_500);
    // pyannoteAI can't say how far it got: every report is 0 of 0 with the job's stage, so Rukoo
    // never shows the track as nearly done while it uploads or the job waits.
    let seen = seen.into_inner().unwrap();
    assert_eq!(
        seen,
        [
            (0, 0, Some(SplitStage::Uploading)),
            (0, 0, Some(SplitStage::Uploading)),
            (0, 0, Some(SplitStage::Running)),
            (0, 0, Some(SplitStage::Running)),
        ]
    );
    assert_eq!(
        fake.script().stages,
        [BatchStage::Uploading, BatchStage::Running]
    );

    // One file: the two stretches back to back with 0.5 s of silence between them, nothing of
    // the 14.5 s gap, and the call's voices as recorded: the bleed gate is the microphone's.
    let (path, wav) = fake.script().files[0].clone();
    assert_eq!(wav.len(), (6.0 + 0.5 + 5.5) as usize * RATE);
    assert_eq!(
        bursts(&wav).iter().map(|b| b.0).collect::<Vec<_>>(),
        [1, 0, 2, 1]
    );
    assert!(!path.exists(), "the file went once the job was done");
    assert!(path.starts_with(rec.dir.audio_dir()));

    // The turns in meeting time, the voices numbered by their first turn.
    let t = Transcript::open(rec.dir.path()).unwrap();
    let turns: Vec<(String, u64, u64)> = t
        .turns(Track::Call, 0, u64::MAX)
        .unwrap()
        .into_iter()
        .map(|t| (t.speaker, t.start, t.end))
        .collect();
    assert_eq!(
        turns,
        [
            ("call-1".to_owned(), 500, 2_500),
            ("call-2".to_owned(), 3_500, 5_500),
            ("call-3".to_owned(), 20_500, 22_500),
            ("call-1".to_owned(), 23_500, 25_000),
        ]
    );
    let epochs = t.epochs().unwrap();
    let last = epochs.last().unwrap();
    assert_eq!(
        (last.track, last.engine.as_str(), last.reason.as_str()),
        (Track::Call, "pyannote", "diarize")
    );
    drop(t);
    assert_eq!(meta(&rec, DIARIZED_CALL_KEY).as_deref(), Some("3"));
    assert_eq!(meta(&rec, LABELLED_KEY).as_deref(), Some("1"));
    assert_eq!(
        diarized_track(&rec.dir, Track::Call).unwrap(),
        Some(pyannote(3, 1))
    );

    // The events: the two new speakers, then the passages that changed; call-1 kept its own.
    let after = events(&log, &rec.id());
    let new: Vec<(&str, &Value)> = after[before.len()..]
        .iter()
        .map(|e| (e.event.as_str(), &e.data))
        .collect();
    let kinds: Vec<&str> = new.iter().map(|e| e.0).collect();
    assert_eq!(kinds, ["speaker", "speaker", "passage", "passage"]);
    assert_eq!(
        new[0].1,
        &json!({"id": "call-2", "track": "call", "label": "Speaker 2"})
    );
    assert_eq!(new[1].1["id"], "call-3");
    for (_, p) in &new[2..] {
        assert_eq!(p["revision"], 2, "{p}");
    }
    assert_eq!(
        who_has(&after, "call", &call_timeline()),
        [
            (Some(1), "call-1".into()),
            (Some(0), "call-2".into()),
            (Some(2), "call-3".into()),
            (Some(1), "call-1".into()),
        ]
    );
    assert_no_repeats(&after);
    assert_eq!(
        snapshot_speakers(&lib, &log, &rec),
        ["mic", "call-1", "call-2", "call-3"]
    );

    // Asked again without force: the stored result, no job and no events.
    assert_eq!(
        diarize(&rec.dir, &log, Track::Call, &cloud(&fake), false).unwrap(),
        pyannote(3, 1)
    );
    assert_eq!(fake.calls(), 1);
    assert_eq!(events(&log, &rec.id()).len(), after.len());
    // A pipeline over the meeting again sends nothing twice either.
    transcribe(&rec, &log);
    assert_eq!(events(&log, &rec.id()).len(), after.len());

    // Forced again, the job hears the same: no speaker or passage changes, so no event says the
    // run finished, but the stored result's generation counts it.
    assert_eq!(
        diarize(&rec.dir, &log, Track::Call, &cloud(&fake), true).unwrap(),
        pyannote(3, 2)
    );
    assert_eq!(fake.calls(), 2);
    assert_eq!(events(&log, &rec.id()).len(), after.len());
    assert_eq!(
        diarized_track(&rec.dir, Track::Call).unwrap(),
        Some(pyannote(3, 2))
    );
}

#[test]
fn a_forced_run_replaces_the_speakers_and_takes_back_ids_left_without_passages() {
    let tmp = TempDir::new("diarize-force");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = two_part_call(&lib, &log);
    let fake = FakeBatch::default();
    assert_eq!(
        diarize(&rec.dir, &log, Track::Call, &cloud(&fake), false).unwrap(),
        pyannote(3, 1)
    );
    let first = events(&log, &rec.id());
    let revision_of = |events: &[Stored], hidden: usize| {
        last_passages(events, "call")
            .into_iter()
            .find(|p| who(&call_timeline(), p.1, p.2) == Some(hidden))
            .unwrap()
            .4
    };
    let was = revision_of(&first, 2);

    // This time the model hears voice 2 as voice 0.
    fake.script().merge = vec![(2, 0)];
    assert_eq!(
        diarize(&rec.dir, &log, Track::Call, &cloud(&fake), true).unwrap(),
        pyannote(2, 2)
    );
    let second = events(&log, &rec.id());
    let new: Vec<(&str, &Value)> = second[first.len()..]
        .iter()
        .map(|e| (e.event.as_str(), &e.data))
        .collect();
    let kinds: Vec<&str> = new.iter().map(|e| e.0).collect();
    assert_eq!(kinds, ["passage", "speaker.removed"], "{new:?}");
    assert_eq!(new[0].1["speaker"], "call-2");
    assert!(revision_of(&second, 2) > was, "a higher revision");
    assert_eq!(new[1].1, &json!({"id": "call-3"}));
    assert_eq!(
        who_has(&second, "call", &call_timeline()),
        [
            (Some(1), "call-1".into()),
            (Some(0), "call-2".into()),
            (Some(2), "call-2".into()),
            (Some(1), "call-1".into()),
        ]
    );
    assert_eq!(
        snapshot_speakers(&lib, &log, &rec),
        ["mic", "call-1", "call-2"]
    );
    let t = Transcript::open(rec.dir.path()).unwrap();
    let ids: Vec<String> = t.speakers().unwrap().into_iter().map(|s| s.id).collect();
    assert_eq!(ids, ["call-1", "call-2", "mic"]);
    drop(t);
    assert_eq!(
        meta(&rec, "speakers.diarized.call.gen").as_deref(),
        Some("2")
    );
    // A pipeline over the meeting doesn't bring the removed speaker back.
    transcribe(&rec, &log);
    assert_eq!(events(&log, &rec.id()).len(), second.len());

    // Forced once more, without the mistake: call-3 comes back, before the passage that names
    // it.
    fake.script().merge.clear();
    assert_eq!(
        diarize(&rec.dir, &log, Track::Call, &cloud(&fake), true).unwrap(),
        pyannote(3, 3)
    );
    let third = events(&log, &rec.id());
    let kinds: Vec<&str> = third[second.len()..]
        .iter()
        .map(|e| e.event.as_str())
        .collect();
    assert_eq!(kinds, ["speaker", "passage"]);
    assert_eq!(third[second.len()].data["id"], "call-3");
    assert_eq!(
        snapshot_speakers(&lib, &log, &rec),
        ["mic", "call-1", "call-2", "call-3"]
    );
    assert_eq!(fake.calls(), 3);
}

#[test]
fn a_forced_run_never_leaves_a_passage_on_an_id_it_didn_t_give() {
    let tmp = TempDir::new("diarize-stale");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = two_part_call(&lib, &log);
    let fake = FakeBatch::default();
    assert_eq!(
        diarize(&rec.dir, &log, Track::Call, &cloud(&fake), false).unwrap(),
        pyannote(3, 1)
    );
    let first = events(&log, &rec.id());
    assert!(last_passages(&first, "call")
        .iter()
        .any(|p| p.3 == "call-3"));

    // This time the model doesn't hear voice 2 at all: its passage has no voice of this run, so
    // it can't keep call-3, which this run never gave.
    fake.script().silent = vec![2];
    assert_eq!(
        diarize(&rec.dir, &log, Track::Call, &cloud(&fake), true).unwrap(),
        pyannote(2, 2)
    );
    let second = events(&log, &rec.id());
    let passages = last_passages(&second, "call");
    assert!(passages.iter().all(|p| p.3 != "call-3"), "{passages:?}");
    assert_eq!(
        who_has(&second, "call", &call_timeline()),
        [
            (Some(1), "call-1".into()),
            (Some(0), "call-2".into()),
            (Some(2), "call-1".into()),
            (Some(1), "call-1".into()),
        ]
    );
    let removed: Vec<&Value> = of(&second[first.len()..], "speaker.removed");
    assert_eq!(removed, [&json!({"id": "call-3"})]);
    assert_eq!(
        snapshot_speakers(&lib, &log, &rec),
        ["mic", "call-1", "call-2"]
    );
    let t = Transcript::open(rec.dir.path()).unwrap();
    let ids: Vec<String> = t.speakers().unwrap().into_iter().map(|s| s.id).collect();
    assert_eq!(ids, ["call-1", "call-2", "mic"]);
    drop(t);
    assert_eq!(meta(&rec, DIARIZED_CALL_KEY).as_deref(), Some("2"));
    assert_no_repeats(&second);
}

/// A track as the fakes hear it: stretches of seconds, each silent or one voice.
type Spans = Vec<(f64, Option<usize>)>;

/// The user (0) and another voice (1) at the microphone, which also hears the call's voice (3)
/// through the speakers while the call speaks, 9-12 s. The microphone first, then the call.
fn the_call_at_the_microphone() -> (Spans, Spans) {
    let microphone = vec![
        (0.5, None),
        (3.0, Some(0)), // 0.5-3.5 s
        (1.5, None),
        (2.5, Some(1)), // 5-7.5 s
        (1.5, None),
        (3.0, Some(3)), // 9-12 s, the call through the speakers
        (1.5, None),
        (3.0, Some(0)), // 13.5-16.5 s
        (1.5, None),
        (2.0, Some(1)), // 18-20 s
        (1.0, None),
    ];
    let call = vec![(9.0, None), (3.0, Some(3)), (9.0, None)];
    (microphone, call)
}

/// A stopped, transcribed meeting of [`the_call_at_the_microphone`].
fn microphone_meeting(lib: &Library, log: &EventLog) -> Recording {
    let (microphone, call) = the_call_at_the_microphone();
    let rec = Recording::new(lib, &[Track::Mic, Track::Call]);
    rec.session(0, 1);
    rec.segment("mic", 1, 0, &voices(&microphone));
    rec.segment("call", 1, 0, &voices(&call));
    rec.stop(length_ms(&microphone));
    transcribe(&rec, log);
    rec
}

#[test]
fn the_microphone_through_pyannote_is_gated_where_the_call_speaks_and_split_as_by_nemotron() {
    let tmp = TempDir::new("diarize-mic");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let (microphone, _) = the_call_at_the_microphone();
    let rec = microphone_meeting(&lib, &log);
    let before = events(&log, &rec.id());

    let fake = FakeBatch::default();
    assert_eq!(
        diarize(&rec.dir, &log, Track::Mic, &cloud(&fake), false).unwrap(),
        pyannote(2, 1)
    );
    // pyannoteAI never heard the call's voice: the gate silenced it first.
    let wav = fake.script().files[0].1.clone();
    assert_eq!(wav.len(), voices(&microphone).len());
    assert_eq!(
        bursts(&wav).iter().map(|b| b.0).collect::<Vec<_>>(),
        [0, 1, 0, 1]
    );
    let after = events(&log, &rec.id());
    let kinds: Vec<&str> = after[before.len()..]
        .iter()
        .map(|e| e.event.as_str())
        .collect();
    assert_eq!(kinds, ["speaker", "passage", "passage"]);
    assert_eq!(
        who_has(&after, "mic", &timeline_of(&microphone, 0)),
        [
            (Some(0), "mic".into()),
            (Some(1), "mic-2".into()),
            (Some(3), "mic".into()),
            (Some(0), "mic".into()),
            (Some(1), "mic-2".into()),
        ]
    );
    // A split and a diarization of the microphone are one result.
    assert_eq!(split_voices(&rec.dir).unwrap(), Some(2));
    let nemotron = ScriptedDiarizer::new();
    assert_eq!(
        split_microphone(
            &rec.dir,
            &log,
            &nemotron,
            &FollowerTiming::default(),
            &no_stop(),
            &|_, _| {}
        )
        .unwrap(),
        2
    );
    assert_eq!(nemotron.script().opens, 0);
    assert_eq!(events(&log, &rec.id()).len(), after.len());
    assert_eq!(
        diarized_track(&rec.dir, Track::Mic).unwrap(),
        Some(pyannote(2, 1))
    );
    let epochs = Transcript::open(rec.dir.path()).unwrap().epochs().unwrap();
    assert_eq!(
        (epochs[0].track, epochs[0].reason.as_str()),
        (Track::Mic, "diarize")
    );
}

#[test]
fn speakers_split_through_pyannote_stores_a_split_that_diarize_shares() {
    let tmp = TempDir::new("diarize-split-with");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = microphone_meeting(&lib, &log);
    let fake = FakeBatch::default();
    let split = |diarizer: &PostDiarizer| {
        split_microphone_with(
            &rec.dir,
            &log,
            diarizer,
            &FollowerTiming::default(),
            &no_stop(),
            &|_, _, _| {},
        )
    };
    assert_eq!(split(&cloud(&fake)).unwrap(), pyannote(2, 1));
    let epochs = Transcript::open(rec.dir.path()).unwrap().epochs().unwrap();
    assert_eq!(
        (
            epochs[0].track,
            epochs[0].engine.as_str(),
            epochs[0].reason.as_str()
        ),
        (Track::Mic, "pyannote", "split")
    );
    let sent = events(&log, &rec.id()).len();
    // Asked again, by either command: the stored result, without a job.
    assert_eq!(split(&cloud(&fake)).unwrap(), pyannote(2, 1));
    assert_eq!(
        diarize(&rec.dir, &log, Track::Mic, &cloud(&fake), false).unwrap(),
        pyannote(2, 1)
    );
    assert_eq!(fake.calls(), 1);
    assert_eq!(events(&log, &rec.id()).len(), sent);
}

#[test]
fn nemotron_diarizes_the_whole_call_after_the_meeting_too() {
    let tmp = TempDir::new("diarize-nemotron");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = two_part_call(&lib, &log);
    let d = ScriptedDiarizer::new();
    let local = PostDiarizer::Local(Arc::new(d.clone()));
    assert_eq!(local.engine_name(), "nemotron");
    assert_eq!(local.model_name(), None);
    assert_eq!(
        diarize(&rec.dir, &log, Track::Call, &local, false).unwrap(),
        TrackDiarization {
            voices: 3,
            engine: Some("nemotron".into()),
            model: None,
            generation: Some(1),
        }
    );
    assert_eq!(d.script().opens, 1);
    assert_eq!(
        who_has(&events(&log, &rec.id()), "call", &call_timeline()),
        [
            (Some(1), "call-1".into()),
            (Some(0), "call-2".into()),
            (Some(2), "call-3".into()),
            (Some(1), "call-1".into()),
        ]
    );
    assert_no_repeats(&events(&log, &rec.id()));
}

#[test]
fn a_diarization_stored_without_its_events_sends_them_once_at_the_next_start() {
    let tmp = TempDir::new("diarize-owed");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let lost = EventLog::open(&tmp.path().join("lost")).unwrap();
    let fake = FakeBatch::default();

    // Voice quit right after storing the diarization: its events went to `lost`.
    let rec = two_part_call(&lib, &log);
    let before = events(&log, &rec.id());
    diarize(&rec.dir, &lost, Track::Call, &cloud(&fake), false).unwrap();
    assert_eq!(events(&log, &rec.id()).len(), before.len());
    assert_eq!(catch_up_diarization(&rec.dir, &log).unwrap(), 4);
    let after = events(&log, &rec.id());
    let kinds: Vec<&str> = after[before.len()..]
        .iter()
        .map(|e| e.event.as_str())
        .collect();
    assert_eq!(kinds, ["speaker", "speaker", "passage", "passage"]);
    assert_no_repeats(&after);
    assert_eq!(catch_up_diarization(&rec.dir, &log).unwrap(), 0);

    // A power cut lost the last events and the note: only those go out again.
    let first = after[before.len()].seq;
    let conn = rusqlite::Connection::open(log.path()).unwrap();
    conn.execute_batch(&format!(
        "DELETE FROM events WHERE seq > {first}; DELETE FROM notes;"
    ))
    .unwrap();
    drop(conn);
    assert_eq!(catch_up_diarization(&rec.dir, &log).unwrap(), 3);
    assert_eq!(
        who_has(&events(&log, &rec.id()), "call", &call_timeline()),
        who_has(&after, "call", &call_timeline())
    );
    assert_no_repeats(&events(&log, &rec.id()));
    assert_eq!(catch_up_diarization(&rec.dir, &log).unwrap(), 0);

    // A meeting this log has no events of stays out of it, and one never diarized is read
    // without creating its transcript.db.
    let elsewhere = two_part_call(&lib, &lost);
    diarize(&elsewhere.dir, &lost, Track::Call, &cloud(&fake), false).unwrap();
    assert_eq!(catch_up_diarization(&elsewhere.dir, &log).unwrap(), 0);
    assert!(events(&log, &elsewhere.id()).is_empty());
    let untouched = Recording::new(&lib, &[Track::Call]);
    assert_eq!(catch_up_diarization(&untouched.dir, &log).unwrap(), 0);
    assert!(!untouched.dir.path().join("transcript.db").exists());
}

/// Nothing a run wrote: no diarization, no turns, no epoch, passages and events as they were.
fn assert_untouched(rec: &Recording, log: &EventLog, before: &[Stored]) {
    assert_eq!(diarized_track(&rec.dir, Track::Call).unwrap(), None);
    let t = Transcript::open(rec.dir.path()).unwrap();
    assert!(t.turns(Track::Call, 0, u64::MAX).unwrap().is_empty());
    assert!(t.epochs().unwrap().is_empty());
    assert!(t
        .passages()
        .unwrap()
        .iter()
        .all(|p| p.passage.revision == 1));
    assert_eq!(events(log, &rec.id()).len(), before.len());
}

#[test]
fn a_failed_or_stopped_job_leaves_the_meeting_as_it_was_and_removes_the_file() {
    let tmp = TempDir::new("diarize-fail");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = two_part_call(&lib, &log);
    let before = events(&log, &rec.id());

    let failing = FakeBatch::with(|s| {
        s.fail = Some(ProviderError::provider(
            "pyannoteAI's diarization job failed: the file is too short.",
        ))
    });
    match diarize(&rec.dir, &log, Track::Call, &cloud(&failing), false) {
        Err(e @ SplitError::Cloud(_)) => assert_eq!(
            e.to_string(),
            "The diarization failed: pyannoteAI's diarization job failed: the file is too short."
        ),
        other => panic!("not a pyannoteAI failure: {other:?}"),
    }
    assert!(!failing.script().files[0].0.exists());
    assert_untouched(&rec, &log, &before);

    // A quit while the job runs.
    let stop = Arc::new(AtomicBool::new(false));
    let stopping = FakeBatch::with(|s| s.stop_during_job = Some(Arc::clone(&stop)));
    let result = diarize_track(
        &rec.dir,
        &log,
        Track::Call,
        &cloud(&stopping),
        false,
        &FollowerTiming::default(),
        &stop,
        &|_, _, _| {},
    );
    assert!(matches!(result, Err(SplitError::Stopped)), "{result:?}");
    assert!(!stopping.script().files[0].0.exists());
    assert_untouched(&rec, &log, &before);

    // A stop before anything went out sends nothing.
    let unused = FakeBatch::default();
    let result = diarize_track(
        &rec.dir,
        &log,
        Track::Call,
        &cloud(&unused),
        false,
        &FollowerTiming::default(),
        &stop,
        &|_, _, _| {},
    );
    assert!(matches!(result, Err(SplitError::Stopped)), "{result:?}");
    assert_eq!(unused.calls(), 0);
    assert!(!rec.dir.audio_dir().join("diarize-call.wav").exists());
    assert_untouched(&rec, &log, &before);

    // The next run starts over and finishes.
    assert_eq!(
        diarize(
            &rec.dir,
            &log,
            Track::Call,
            &cloud(&FakeBatch::default()),
            false
        )
        .unwrap(),
        pyannote(3, 1)
    );
}

#[test]
fn a_run_needs_a_stopped_meeting_with_the_track_s_audio() {
    let tmp = TempDir::new("diarize-refused");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let fake = FakeBatch::default();
    let pieces = vec![(0.5, None), (2.0, Some(0)), (1.0, None)];

    let live = Recording::new(&lib, &[Track::Call]);
    live.session(0, 1);
    live.segment("call", 1, 0, &voices(&pieces));
    assert!(matches!(
        diarize(&live.dir, &log, Track::Call, &cloud(&fake), true),
        Err(SplitError::Recording)
    ));

    // A meeting without a call has no call to diarize.
    let mic = Recording::new(&lib, &[Track::Mic]);
    mic.session(0, 1);
    mic.segment("mic", 1, 0, &voices(&pieces));
    mic.stop(3_500);
    assert_eq!(track_end(&mic.dir, Track::Call).unwrap(), 0);
    assert_eq!(track_end(&mic.dir, Track::Mic).unwrap(), 3_500);
    assert!(matches!(
        diarize(&mic.dir, &log, Track::Call, &cloud(&fake), false),
        Err(SplitError::NoAudio)
    ));
    assert_eq!(fake.calls(), 0);
}
