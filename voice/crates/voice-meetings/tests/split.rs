//! Speaker splits survive a partially published transcript and preserve dictated passages.

mod common;

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use common::*;
use serde_json::{json, Value};
use voice_bridge::{EventLog, Stored};
use voice_meetings::{
    catch_up_split, split_microphone, FollowerTiming, Library, MeetingDir, Pipeline, PipelineOptions, PipelineState,
    SplitError, Transcript,
};
use voice_protocol::Track;

fn timed() -> PipelineOptions {
    PipelineOptions { timed: Some(Arc::new(Bursts)), timing: fast(), ..PipelineOptions::new(Arc::new(Offline)) }
}

fn length_ms(pieces: &[(f64, Option<usize>)]) -> u64 {
    (pieces.iter().map(|p| p.0).sum::<f64>() * 1000.0).round() as u64
}

fn recorded(lib: &Library, pieces: &[(f64, Option<usize>)], dictation: &[(u64, u64)]) -> Recording {
    let rec = Recording::new(lib, &[Track::Mic]);
    rec.session(0, 1);
    rec.segment("mic", 1, 0, &voices(pieces));
    for &(start, end) in dictation {
        rec.line(json!({"kind":"dictation","t":start,"state":"start"}));
        rec.line(json!({"kind":"dictation","t":end,"state":"end"}));
    }
    rec.stop(length_ms(pieces));
    rec
}

fn transcribe(rec: &Recording, log: &EventLog, opts: PipelineOptions) {
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), opts);
    wait_for_state(&handle, PipelineState::is_final);
    assert_eq!(handle.state(), PipelineState::Done);
    handle.shutdown();
}

fn no_stop() -> AtomicBool {
    AtomicBool::new(false)
}

fn split(dir: &MeetingDir, log: &EventLog, d: &ScriptedDiarizer, stop: &AtomicBool) -> Result<u64, SplitError> {
    split_microphone(dir, log, d, &FollowerTiming::default(), stop, &|_, _| {})
}

fn log_sql(log: &EventLog, statement: &str) {
    let conn = rusqlite::Connection::open(log.path()).unwrap();
    conn.execute_batch(statement).unwrap();
}

#[test]
fn a_split_that_stopped_halfway_through_its_events_sends_the_rest_at_the_next_start() {
    let tmp = TempDir::new("split-halfway");
    let (lib, log) = tmp.stores();
    let rec = recorded(&lib, &an_exchange(), &[]);
    transcribe(&rec, &log, timed());
    let last = events(&log, &rec.id()).last().unwrap().seq;
    assert_eq!(split(&rec.dir, &log, &ScriptedDiarizer::new(), &no_stop()).unwrap(), 2);

    let changes = |rows: Vec<Stored>| rows.into_iter().map(|row| (row.event, row.data)).collect::<Vec<_>>();
    let published = log.after(last).unwrap();
    assert!(published.len() > 1);
    let first = published[0].seq;
    log_sql(&log, &format!("DELETE FROM events WHERE seq > {first}; DELETE FROM notes;"));
    assert_eq!(catch_up_split(&rec.dir, &log).unwrap(), published.len() - 1);
    assert_eq!(changes(log.after(last).unwrap()), changes(published));
    assert_eq!(catch_up_split(&rec.dir, &log).unwrap(), 0);
}

/// The user (0) says a word and another voice (1) answers 0.4 s later: too soon to end the
/// window or the passage, so the pipeline makes one passage of both, which voice 1 holds most
/// of. Then the user talks alone, longer, so the user is the voice heard longest.
fn an_exchange() -> Vec<(f64, Option<usize>)> {
    vec![
        (0.5, None),
        (1.0, Some(0)), // 0.5-1.5 s
        (0.4, None),
        (3.5, Some(1)), // 1.9-5.4 s, the same passage
        (1.5, None),
        (5.0, Some(0)), // 6.9-11.9 s
        (1.0, None),
    ]
}

/// The id of the exchange's first passage, the one both voices share.
const SHARED: &str = "mic-000000500";

/// The microphone passages in `transcript.db`, by start: (id, start, end, text, speaker,
/// revision).
fn stored(rec: &Recording) -> Vec<(String, u64, u64, String, String, u64)> {
    Transcript::open(rec.dir.path())
        .unwrap()
        .passages()
        .unwrap()
        .into_iter()
        .map(|s| s.passage)
        .filter(|p| p.track == Track::Mic)
        .map(|p| (p.id, p.start, p.end, p.text, p.speaker.unwrap(), p.revision))
        .collect()
}

#[test]
fn a_passage_two_voices_share_is_cut_where_the_voice_changes() {
    let tmp = TempDir::new("split-cut");
    let (lib, log) = tmp.stores();
    let pieces = an_exchange();
    let rec = recorded(&lib, &pieces, &[]);
    transcribe(&rec, &log, timed());
    let before = events(&log, &rec.id());
    let last = stored(&rec)[1].clone();
    assert_eq!(stored(&rec), [(SHARED.into(), 500, 5_400, "w500 w1900".into(), "mic".into(), 1), last.clone(),]);

    let d = ScriptedDiarizer::new();
    assert_eq!(split(&rec.dir, &log, &d, &no_stop()).unwrap(), 2);
    // The first piece keeps the passage's id at a new revision and stays the user's; the second
    // is a passage of its own at revision 1. Taken whole, the passage would have gone to voice 1.
    let cut = vec![
        (SHARED.into(), 500, 1_500, "w500".into(), "mic".into(), 2),
        ("mic-000001900".into(), 1_900, 5_400, "w1900".into(), "mic-2".into(), 1),
        last,
    ];
    assert_eq!(stored(&rec), cut);
    let after = events(&log, &rec.id());
    let new: Vec<(&str, &Value)> = after[before.len()..].iter().map(|e| (e.event.as_str(), &e.data)).collect();
    assert_eq!(new.len(), 3, "{new:?}");
    assert_eq!(new[0], ("speaker", &json!({"id": "mic-2", "track": "mic", "label": "Microphone 2"})));
    assert_eq!((new[1].0, &new[1].1["id"], &new[1].1["revision"]), ("passage", &json!(SHARED), &json!(2)));
    assert_eq!((new[2].0, &new[2].1["id"], &new[2].1["revision"]), ("passage", &json!("mic-000001900"), &json!(1)));
    assert_eq!(new[2].1["text"], "w1900");
    assert_eq!(new[2].1["dictation"], false);
    assert_no_repeats(&after);
    // The pieces keep their word timings: each has its own word.
    let t = Transcript::open(rec.dir.path()).unwrap();
    let words: Vec<Vec<String>> =
        t.passages().unwrap().iter().take(2).map(|s| s.tokens.iter().map(|w| w.text.clone()).collect()).collect();
    assert_eq!(words, [vec![" w500"], vec![" w1900"]]);
    drop(t);
    // Reopen the meeting and the event log to test idempotence across a restart.
    drop(log);
    drop(lib);
    let (lib, log) = tmp.stores();
    let dir = lib.dir(&rec.id()).unwrap();
    assert_eq!(split(&dir, &log, &d, &no_stop()).unwrap(), 2);
    transcribe(&rec, &log, timed());
    assert_eq!(events(&log, &rec.id()).len(), after.len());
    assert_eq!(stored(&rec), cut);
    assert_eq!(d.script().opens, 1, "split once");
}

#[test]
fn a_dictated_passage_is_never_cut() {
    let tmp = TempDir::new("split-dictated");
    let (lib, log) = tmp.stores();
    // The exchange while the user dictated, then voice 1 alone.
    let mut pieces = an_exchange();
    pieces.extend([(1.5, None), (2.0, Some(1)), (1.0, None)]);
    let rec = recorded(&lib, &pieces, &[(500, 1_500)]);
    transcribe(&rec, &log, timed());
    let before = stored(&rec);
    assert_eq!(before.len(), 3, "{before:?}");
    let d = ScriptedDiarizer::new();
    assert_eq!(split(&rec.dir, &log, &d, &no_stop()).unwrap(), 2);
    let after = stored(&rec);
    assert_eq!(after.len(), 3, "{after:?}");
    // The dictated passage stays whole and the user's, at its revision; voice 1 alone moved.
    assert_eq!(after[0], before[0]);
    let t = Transcript::open(rec.dir.path()).unwrap();
    assert!(t.passages().unwrap()[0].passage.dictation);
    assert_eq!(after[1], before[1]);
    assert_eq!((after[2].4.as_str(), after[2].5), ("mic-2", 2));
}
