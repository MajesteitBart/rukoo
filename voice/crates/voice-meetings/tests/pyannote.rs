//! Live speaker labels from pyannoteAI in the pipeline, with a fake live service instead of the
//! network: ids per session, the pace of the audio, sessions that end at a gap and new ids after
//! it, heartbeats that settle silence, a consent taken back, sessions that fail, restarts, and how
//! a meeting chooses and keeps pyannoteAI.
//!
//! The calls are synthetic: each hidden speaker is a square wave of its own loudness, which the
//! fake hears, and which the test knows from the script.

mod common;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use common::*;
use serde_json::{json, Value};
use voice_bridge::{EventLog, Stored};
use voice_core::ErrorKind;
use voice_meetings::transcript::{LABELLED_KEY, MODE_KEY, REASON_KEY, SETTLED_KEY};
use voice_meetings::{
    ConsentCheck, FollowerTiming, LabelState, Labels, Library, Pipeline, PipelineHandle,
    PipelineOptions, PipelineState, Timing, Transcript,
};
use voice_protocol::Track;

const WAIT: Duration = Duration::from_secs(60);

fn fast() -> Timing {
    Timing {
        poll: Duration::from_millis(10),
        busy_poll: Duration::from_millis(1),
        retry_first: Duration::from_millis(10),
        retry_max: Duration::from_millis(40),
        attempts_after_stop: 3,
    }
}

/// Real time a thousand times over, so a test doesn't wait for the pace.
fn timing() -> FollowerTiming {
    FollowerTiming {
        poll: Duration::from_millis(5),
        backoff: vec![Duration::from_millis(10)],
        cloud_speed: 1000.0,
        cloud_drain: Duration::from_secs(2),
        ..FollowerTiming::default()
    }
}

fn agreed() -> ConsentCheck {
    Arc::new(|| Ok(()))
}

/// Orukeet-like word timings from [`Bursts`], labels from `live`.
fn cloud(live: &FakeLive, allowed: ConsentCheck, speakers: FollowerTiming) -> PipelineOptions {
    PipelineOptions {
        timed: Some(Arc::new(Bursts)),
        timing: fast(),
        labels: Labels::Cloud {
            diarizer: Arc::new(live.clone()),
            allowed,
        },
        speakers,
        ..PipelineOptions::new(Arc::new(Offline))
    }
}

fn seconds(pieces: &[(f64, Option<usize>)]) -> f64 {
    pieces.iter().map(|p| p.0).sum()
}

fn ms(seconds: f64) -> u64 {
    (seconds * 1000.0).round() as u64
}

/// Voices 0, 1 and 2 take turns, `talk` s each with 1.2 s of quiet between them.
fn three_voices(rounds: usize, talk: f64) -> Vec<(f64, Option<usize>)> {
    let order = [0, 1, 2, 0, 2, 1];
    let mut pieces = vec![(0.5, None)];
    for i in 0..rounds {
        pieces.push((talk, Some(order[i % order.len()])));
        pieces.push((1.2, None));
    }
    pieces
}

/// A stopped recording of only a call made of `pieces`.
fn finished_call(lib: &Library, pieces: &[(f64, Option<usize>)]) -> Recording {
    let rec = Recording::new(lib, &[Track::Call]);
    rec.session(0, 1);
    rec.segment("call", 1, 0, &voices(pieces));
    rec.stop(ms(seconds(pieces)));
    rec
}

fn wait_done(handle: &PipelineHandle) {
    wait_until("done", WAIT, || {
        let state = handle.state();
        assert!(
            !matches!(state, PipelineState::Failed { .. } | PipelineState::Stopped),
            "{state:?}"
        );
        (state == PipelineState::Done).then_some(())
    });
}

/// Each call passage's last revision, by start: (start, end, speaker).
fn call_passages(events: &[Stored]) -> Vec<(u64, u64, Option<String>)> {
    let mut last: HashMap<String, &Value> = HashMap::new();
    for p in of(events, "passage") {
        if p["track"] == "call" {
            last.insert(p["id"].as_str().unwrap().to_owned(), p);
        }
    }
    let mut list: Vec<(u64, u64, Option<String>)> = last
        .values()
        .map(|p| {
            (
                p["start"].as_u64().unwrap(),
                p["end"].as_u64().unwrap(),
                p["speaker"].as_str().map(str::to_owned),
            )
        })
        .collect();
    list.sort();
    list
}

fn speaker_ids(events: &[Stored]) -> Vec<String> {
    of(events, "speaker")
        .iter()
        .map(|s| s["id"].as_str().unwrap().to_owned())
        .collect()
}

/// No id names two hidden voices. Returns each hidden voice's ids.
fn ids_by_voice(
    passages: &[(u64, u64, Option<String>)],
    timeline: &[(u64, u64, usize)],
) -> HashMap<usize, HashSet<String>> {
    let mut voices: HashMap<String, usize> = HashMap::new();
    let mut ids: HashMap<usize, HashSet<String>> = HashMap::new();
    for (start, end, speaker) in passages {
        let Some(id) = speaker else { continue };
        let hidden = who(timeline, *start, *end).expect("someone speaks in a passage");
        if let Some(before) = voices.insert(id.clone(), hidden) {
            assert_eq!(before, hidden, "{id} names two voices: {passages:?}");
        }
        ids.entry(hidden).or_default().insert(id.clone());
    }
    ids
}

fn open_turns(rec: &Recording) -> i64 {
    let conn = rusqlite::Connection::open(rec.dir.path().join("transcript.db")).unwrap();
    conn.query_row(
        r#"SELECT COUNT(*) FROM speaker_turns WHERE "end" IS NULL"#,
        [],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn pyannote_labels_the_call_with_one_id_per_voice_and_finishes_at_the_stop() {
    let tmp = TempDir::new("pyannote-three");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let pieces = three_voices(6, 1.5);
    let rec = finished_call(&lib, &pieces);
    let live = FakeLive::default();
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&live, agreed(), timing()),
    );
    wait_done(&handle);
    let status = handle.labels();
    assert_eq!(
        (status.mode.as_str(), status.state, status.speakers),
        ("pyannote", LabelState::Finished, 3)
    );
    let end = ms(seconds(&pieces));
    assert_eq!(
        status.settled_ms,
        Some(end),
        "settled at the end of the call"
    );
    handle.shutdown();

    let all = events(&log, &rec.id());
    assert_no_repeats(&all);
    // The call isn't one speaker: no `call-1` before its first passage, and ids in the order the
    // voices were first heard.
    assert_eq!(speaker_ids(&all), ["call-1", "call-2", "call-3"]);
    let first_passage = all.iter().position(|e| e.event == "passage").unwrap();
    let first_speaker = all.iter().position(|e| e.event == "speaker").unwrap();
    assert!(first_speaker < first_passage);
    let call = call_passages(&all);
    assert_eq!(call.len(), 6, "{call:?}");
    assert!(call.iter().all(|p| p.2.is_some()), "{call:?}");
    let ids = ids_by_voice(&call, &timeline_of(&pieces, 0));
    assert_eq!(ids[&0], HashSet::from(["call-1".to_owned()]));
    assert_eq!(ids[&1], HashSet::from(["call-2".to_owned()]));
    assert_eq!(ids[&2], HashSet::from(["call-3".to_owned()]));

    // One session, ended with end_of_stream, and nothing pushed after it.
    assert_eq!(live.connects(), 1);
    let script = live.script();
    assert!(script.sessions[0].ended);
    assert_eq!(script.sessions[0].after_end, 0);
    assert_eq!(script.sessions[0].samples, voices(&pieces).len() as u64);
    drop(script);
    let t = Transcript::open(rec.dir.path()).unwrap();
    assert_eq!(t.meta_get(MODE_KEY).unwrap().as_deref(), Some("pyannote"));
    assert_eq!(t.meta_get(LABELLED_KEY).unwrap().as_deref(), Some("1"));
    assert_eq!(t.meta_u64(SETTLED_KEY).unwrap(), Some(end));
    let epochs = t.epochs().unwrap();
    assert_eq!(epochs.len(), 1);
    assert_eq!(
        (epochs[0].engine.as_str(), epochs[0].reason.as_str()),
        ("pyannote", "start")
    );
    drop(t);
    assert_eq!(open_turns(&rec), 0, "every turn closed");

    // The next start opens no session for a meeting whose call is labelled.
    let again = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&live, agreed(), timing()),
    );
    wait_done(&again);
    assert_eq!(
        (again.labels().mode.as_str(), again.labels().state),
        ("pyannote", LabelState::Finished)
    );
    again.shutdown();
    assert_eq!(live.connects(), 1);
    assert_eq!(events(&log, &rec.id()).len(), all.len());
}

#[test]
fn the_audio_never_runs_more_than_two_seconds_ahead_of_real_time() {
    let tmp = TempDir::new("pyannote-pace");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    // 4.5 s recorded already: a session that catches up still keeps the pace.
    let pieces = vec![(0.5, None), (1.5, Some(0)), (1.0, None), (1.5, Some(1))];
    let rec = finished_call(&lib, &pieces);
    let live = FakeLive::default();
    let real_time = FollowerTiming {
        cloud_speed: 1.0,
        ..timing()
    };
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&live, agreed(), real_time),
    );
    wait_done(&handle);
    handle.shutdown();
    let script = live.script();
    let session = &script.sessions[0];
    assert_eq!(session.samples, 72_000);
    for &(at, samples) in &session.pushes {
        let allowed = (at.as_secs_f64() + 2.0) * 16_000.0;
        assert!(
            samples as f64 <= allowed + 1.0,
            "{samples} samples went out {at:?} into the session"
        );
        // Never more than pyannoteAI's 5 s buffer ahead.
        assert!((samples as f64) < (at.as_secs_f64() + 5.0) * 16_000.0);
    }
    let last = session.pushes.last().unwrap().0;
    assert!(last >= Duration::from_millis(2_400), "{last:?}");
    // The first 2 s went at once, in 100 ms pieces.
    let (first, _) = session.pushes[19];
    assert!(first < Duration::from_millis(500), "{first:?}");
    assert!(session.pushes.iter().all(|&(_, s)| s % 1_600 == 0));
}

#[test]
fn a_gap_ends_the_session_and_the_audio_after_it_gets_new_ids() {
    let tmp = TempDir::new("pyannote-gap");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let before = vec![
        (0.5, None),
        (2.0, Some(0)),
        (0.5, None),
        (2.0, Some(1)),
        (0.5, None),
    ];
    let after = vec![(0.5, None), (2.0, Some(0)), (0.5, None), (2.0, Some(1))];
    let rec = Recording::new(&lib, &[Track::Call]);
    rec.session(0, 1);
    rec.segment("call", 1, 0, &voices(&before));
    // The device was gone for 4.5 s.
    rec.segment("call", 2, 10_000, &voices(&after));
    rec.stop(15_000);
    let live = FakeLive::default();
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&live, agreed(), timing()),
    );
    wait_done(&handle);
    handle.shutdown();

    // The first session ended at the gap, before the second opened, and neither got the gap.
    assert_eq!(live.connects(), 2);
    let script = live.script();
    assert!(script.sessions.iter().all(|s| s.ended && s.after_end == 0));
    assert_eq!(script.sessions[0].samples, voices(&before).len() as u64);
    assert_eq!(script.sessions[1].samples, voices(&after).len() as u64);
    drop(script);
    let t = Transcript::open(rec.dir.path()).unwrap();
    let reasons: Vec<String> = t.epochs().unwrap().into_iter().map(|e| e.reason).collect();
    assert_eq!(reasons, ["start", "reconnect"]);
    drop(t);

    let all = events(&log, &rec.id());
    assert_no_repeats(&all);
    let mut timeline = timeline_of(&before, 0);
    timeline.extend(timeline_of(&after, 10_000));
    let call = call_passages(&all);
    assert_eq!(call.len(), 4, "{call:?}");
    assert!(call.iter().all(|p| p.2.is_some()), "{call:?}");
    // pyannoteAI names voices per session: after the gap the same voices get new ids, and no id
    // ever names another voice.
    let ids = ids_by_voice(&call, &timeline);
    assert_eq!(
        ids[&0],
        HashSet::from(["call-1".to_owned(), "call-3".to_owned()])
    );
    assert_eq!(
        ids[&1],
        HashSet::from(["call-2".to_owned(), "call-4".to_owned()])
    );
    assert_eq!(speaker_ids(&all), ["call-1", "call-2", "call-3", "call-4"]);
    assert_eq!(open_turns(&rec), 0);
}

#[test]
fn heartbeats_settle_silence_while_the_meeting_records() {
    let tmp = TempDir::new("pyannote-heartbeat");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = Recording::new(&lib, &[Track::Call]);
    rec.session(0, 1);
    // pyannoteAI names nobody: only its heartbeats move the settled position.
    let live = FakeLive::with(|s| s.mute = true);
    let mut writer = rec.open_segment("call", 1, 0);
    // A session that waits for audio stays open, so its end can't settle anything either.
    let patient = FollowerTiming {
        cloud_idle: Duration::from_secs(60),
        ..timing()
    };
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&live, agreed(), patient),
    );
    let pieces = vec![(0.5, None), (2.0, Some(0)), (6.5, None)];
    writer.append(&voices(&pieces)).unwrap();
    // While it still records, the heartbeats settle the quiet after the voice, and the call's
    // passage goes out.
    wait_until("the settled position past the silence", WAIT, || {
        (handle.labels().settled_ms.unwrap_or(0) >= 8_000).then_some(())
    });
    wait_until("the call's passage while it records", WAIT, || {
        (!call_passages(&events(&log, &rec.id())).is_empty()).then_some(())
    });
    assert_eq!(live.connects(), 1);
    assert!(
        !live.script().sessions[0].ended,
        "the session is still open"
    );
    rec.close_segment(writer, "call", 1, 0);
    rec.stop(9_000);
    wait_done(&handle);
    handle.shutdown();
    assert!(live.script().sessions[0].ended);
}

#[test]
fn consent_taken_back_drops_the_session_and_no_more_audio_goes_out() {
    let tmp = TempDir::new("pyannote-consent");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = Recording::new(&lib, &[Track::Call]);
    rec.session(0, 1);
    let revoked = Arc::new(AtomicBool::new(false));
    let allowed: ConsentCheck = {
        let revoked = Arc::clone(&revoked);
        Arc::new(move || {
            if revoked.load(Ordering::SeqCst) {
                Err("The user took back the agreement to stream to pyannoteAI.".into())
            } else {
                Ok(())
            }
        })
    };
    let live = FakeLive::default();
    let first = vec![(0.5, None), (2.0, Some(0)), (1.0, None)];
    // Voice 0 speaks again 5 s into the rest of the call, long after the agreement goes.
    let second = vec![(2.0, Some(1)), (3.0, None), (2.0, Some(0)), (1.0, None)];
    let mut writer = rec.open_segment("call", 1, 0);
    writer.append(&voices(&first)).unwrap();
    // One session the whole time, so the agreement goes while that session streams.
    let patient = FollowerTiming {
        cloud_idle: Duration::from_secs(60),
        ..timing()
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), cloud(&live, allowed, patient));
    // The call goes on, 100 ms at a time at twice real time, while the test watches.
    let rest = voices(&second);
    let appender = thread::spawn(move || {
        for piece in rest.chunks(1_600) {
            writer.append(piece).unwrap();
            thread::sleep(Duration::from_millis(50));
        }
        writer
    });
    wait_until("a named call passage", WAIT, || {
        call_passages(&events(&log, &rec.id()))
            .iter()
            .any(|p| p.2.is_some())
            .then_some(())
    });
    let start = voices(&first).len() as u64;
    wait_until("the rest of the call flowing to pyannoteAI", WAIT, || {
        (live.pushed() >= start + 8 * 1_600).then_some(())
    });
    revoked.store(true, Ordering::SeqCst);
    let pushed = live.pushed();
    let connects = live.connects();
    assert!(
        pushed < start + 5 * 16_000,
        "the agreement went before voice 0 spoke again"
    );
    wait_until("labels to stop", WAIT, || {
        (handle.labels().state == LabelState::Failed).then_some(())
    });
    let writer = appender.join().unwrap();
    rec.close_segment(writer, "call", 1, 0);
    rec.stop(ms(seconds(&first) + seconds(&second)));
    wait_done(&handle);
    let status = handle.labels();
    assert_eq!(
        (status.mode.as_str(), status.state, status.reason.as_deref()),
        ("pyannote", LabelState::Failed, Some("consent"))
    );
    handle.shutdown();
    // At most the one piece a step had already begun to send when the agreement went.
    let after = live.pushed() - pushed;
    assert!(after <= 1_600, "{after} samples went out after the consent");
    assert_eq!(
        live.connects(),
        connects,
        "no session after the consent went"
    );
    assert_eq!(connects, 1);
    // Transcription went on: the voice heard only after it is transcribed without a speaker, as
    // after a failed Nemotron follower.
    let call = call_passages(&events(&log, &rec.id()));
    assert_eq!(call.len(), 3, "{call:?}");
    assert_eq!(call[0].2.as_deref(), Some("call-1"));
    assert_eq!(call[2].2, None, "{call:?}");
}

#[test]
fn a_pause_ends_the_session_and_the_audio_after_it_gets_new_ids() {
    let tmp = TempDir::new("pyannote-pause");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = Recording::new(&lib, &[Track::Call]);
    rec.session(0, 1);
    let before = vec![
        (0.5, None),
        (2.0, Some(0)),
        (0.5, None),
        (2.0, Some(1)),
        (0.5, None),
    ];
    let after = vec![
        (0.5, None),
        (2.0, Some(0)),
        (0.5, None),
        (2.0, Some(1)),
        (0.5, None),
    ];
    let live = FakeLive::default();
    // Only the pause can end this session: one waiting for audio would stay open a minute.
    let patient = FollowerTiming {
        cloud_idle: Duration::from_secs(60),
        ..timing()
    };
    let mut writer = rec.open_segment("call", 1, 0);
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&live, agreed(), patient),
    );
    writer.append(&voices(&before)).unwrap();
    wait_until("the first session", WAIT, || {
        (live.pushed() == voices(&before).len() as u64).then_some(())
    });
    rec.close_segment(writer, "call", 1, 0);
    rec.line(json!({"kind": "pause", "t": 6_000}));
    wait_until("the session to end at the pause", WAIT, || {
        live.script().sessions[0].ended.then_some(())
    });
    assert_eq!(live.connects(), 1, "nothing to send during the pause");

    rec.line(json!({"kind": "resume", "t": 12_000}));
    rec.segment("call", 2, 12_000, &voices(&after));
    rec.stop(18_000);
    wait_done(&handle);
    handle.shutdown();

    assert_eq!(live.connects(), 2);
    let script = live.script();
    assert!(script.sessions.iter().all(|s| s.ended && s.after_end == 0));
    assert_eq!(script.sessions[1].samples, voices(&after).len() as u64);
    drop(script);
    let t = Transcript::open(rec.dir.path()).unwrap();
    let reasons: Vec<String> = t.epochs().unwrap().into_iter().map(|e| e.reason).collect();
    assert_eq!(reasons, ["start", "reconnect"]);
    drop(t);
    let all = events(&log, &rec.id());
    assert_no_repeats(&all);
    let mut timeline = timeline_of(&before, 0);
    timeline.extend(timeline_of(&after, 12_000));
    let call = call_passages(&all);
    assert_eq!(call.len(), 4, "{call:?}");
    let ids = ids_by_voice(&call, &timeline);
    assert_eq!(
        ids[&0],
        HashSet::from(["call-1".to_owned(), "call-3".to_owned()])
    );
    assert_eq!(
        ids[&1],
        HashSet::from(["call-2".to_owned(), "call-4".to_owned()])
    );
    assert_eq!(open_turns(&rec), 0);
}

#[test]
fn a_session_without_audio_for_a_second_ends_and_the_next_audio_opens_another() {
    let tmp = TempDir::new("pyannote-idle");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = Recording::new(&lib, &[Track::Call]);
    rec.session(0, 1);
    let first = vec![(0.5, None), (2.0, Some(0)), (0.5, None)];
    let second = vec![(2.0, Some(1)), (0.5, None), (2.0, Some(0)), (0.5, None)];
    let live = FakeLive::default();
    let quick = FollowerTiming {
        cloud_idle: Duration::from_millis(300),
        ..timing()
    };
    // The recorder stalls with its segment open: no pause, no gap, just no audio.
    let mut writer = rec.open_segment("call", 1, 0);
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), cloud(&live, agreed(), quick));
    writer.append(&voices(&first)).unwrap();
    wait_until("the idle session to end", WAIT, || {
        live.script()
            .sessions
            .first()
            .is_some_and(|s| s.ended)
            .then_some(())
    });
    assert_eq!(
        live.script().sessions[0].samples,
        voices(&first).len() as u64
    );
    assert_eq!(live.connects(), 1);
    writer.append(&voices(&second)).unwrap();
    rec.close_segment(writer, "call", 1, 0);
    rec.stop(ms(seconds(&first) + seconds(&second)));
    wait_done(&handle);
    handle.shutdown();

    assert_eq!(live.connects(), 2);
    let script = live.script();
    assert!(script.sessions.iter().all(|s| s.ended && s.after_end == 0));
    assert_eq!(script.sessions[1].samples, voices(&second).len() as u64);
    drop(script);
    let all = events(&log, &rec.id());
    assert_no_repeats(&all);
    let mut timeline = timeline_of(&first, 0);
    timeline.extend(timeline_of(&second, ms(seconds(&first))));
    let call = call_passages(&all);
    assert_eq!(call.len(), 3, "{call:?}");
    assert!(call.iter().all(|p| p.2.is_some()), "{call:?}");
    // The session after the stall names its voices anew, after every id given out.
    let ids = ids_by_voice(&call, &timeline);
    assert_eq!(
        ids[&0],
        HashSet::from(["call-1".to_owned(), "call-3".to_owned()])
    );
    assert_eq!(ids[&1], HashSet::from(["call-2".to_owned()]));
    assert_eq!(open_turns(&rec), 0);
}

#[test]
fn a_session_that_drops_once_is_replaced_and_hears_the_audio_after_the_settled_position() {
    for with_error in [false, true] {
        let tmp = TempDir::new(if with_error {
            "pyannote-drop-error"
        } else {
            "pyannote-drop-close"
        });
        let lib = Library::open(tmp.path()).unwrap();
        let log = EventLog::open(tmp.path()).unwrap();
        let pieces = three_voices(6, 1.5);
        let rec = finished_call(&lib, &pieces);
        // The first session drops 6 s in, in the middle of the third voice's turn.
        let live = FakeLive::with(|s| {
            s.drop_after = Some(6 * 16_000);
            s.drop_with_error = with_error;
        });
        let handle = Pipeline::start(
            rec.dir.clone(),
            log.clone(),
            cloud(&live, agreed(), timing()),
        );
        wait_done(&handle);
        let status = handle.labels();
        assert_eq!(
            (status.mode.as_str(), status.state),
            ("pyannote", LabelState::Finished),
            "{with_error}"
        );
        handle.shutdown();

        assert_eq!(live.connects(), 2, "{with_error}");
        let script = live.script();
        assert!(!script.sessions[0].ended, "the first one dropped");
        assert!(script.sessions[1].ended && script.sessions[1].after_end == 0);
        drop(script);
        let t = Transcript::open(rec.dir.path()).unwrap();
        let reasons: Vec<String> = t.epochs().unwrap().into_iter().map(|e| e.reason).collect();
        assert_eq!(reasons, ["start", "crash"], "{with_error}");
        // No turn twice and none overlapping: the dropped session's turns end by the settled
        // position, and the replacement's start after it.
        let turns = t.turns(Track::Call, 0, u64::MAX).unwrap();
        for pair in turns.windows(2) {
            assert!(pair[0].end <= pair[1].start + 10, "{with_error}: {turns:?}");
        }
        drop(t);
        assert_eq!(open_turns(&rec), 0);

        let all = events(&log, &rec.id());
        assert_no_repeats(&all);
        let call = call_passages(&all);
        assert_eq!(call.len(), 6, "{with_error}: {call:?}");
        assert!(call.iter().all(|p| p.2.is_some()), "{with_error}: {call:?}");
        // Every id names one voice, and the replacement's ids come after the first session's.
        let ids = ids_by_voice(&call, &timeline_of(&pieces, 0));
        assert_eq!(ids.len(), 3, "{with_error}: {call:?}");
        let speakers = speaker_ids(&all);
        let unique: HashSet<&String> = speakers.iter().collect();
        assert_eq!(unique.len(), speakers.len(), "{speakers:?}");
    }
}

#[test]
fn sessions_that_keep_failing_lose_labels_and_never_transcription() {
    let tmp = TempDir::new("pyannote-failing");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let pieces = three_voices(4, 1.5);

    // Three failed sessions before any call speaker: the meeting goes on without labels.
    let dropping = FakeLive::with(|s| s.fail_all = true);
    let rec = finished_call(&lib, &pieces);
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&dropping, agreed(), timing()),
    );
    wait_done(&handle);
    let status = handle.labels();
    assert_eq!(
        (status.mode.as_str(), status.state, status.reason.as_deref()),
        ("off", LabelState::Failed, Some("stream"))
    );
    handle.shutdown();
    assert_eq!(dropping.connects(), 3);
    let all = events(&log, &rec.id());
    assert_eq!(speaker_ids(&all), ["call-1"]);
    let call = call_passages(&all);
    assert_eq!(call.len(), 4);
    assert!(call.iter().all(|p| p.2.as_deref() == Some("call-1")));
    let t = Transcript::open(rec.dir.path()).unwrap();
    assert_eq!(t.meta_get(MODE_KEY).unwrap().as_deref(), Some("off"));
    assert_eq!(t.meta_get(REASON_KEY).unwrap().as_deref(), Some("stream"));
    drop(t);

    // A key pyannoteAI refuses fails at once: another session would be refused too.
    let refusing = FakeLive::with(|s| s.refuse = Some(ErrorKind::Auth));
    let rec = finished_call(&lib, &pieces);
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&refusing, agreed(), timing()),
    );
    wait_done(&handle);
    assert_eq!(
        (handle.labels().state, handle.labels().reason.as_deref()),
        (LabelState::Failed, Some("key"))
    );
    handle.shutdown();
    assert_eq!(refusing.connects(), 0);
    assert!(call_passages(&events(&log, &rec.id()))
        .iter()
        .all(|p| p.2.as_deref() == Some("call-1")));
}

#[test]
fn a_restart_keeps_the_ids_and_never_gives_one_to_another_voice() {
    let tmp = TempDir::new("pyannote-restart");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = Recording::new(&lib, &[Track::Call]);
    rec.session(0, 1);
    let first = vec![
        (0.5, None),
        (2.0, Some(0)),
        (1.0, None),
        (2.0, Some(1)),
        (1.0, None),
    ];
    let second = vec![(2.0, Some(2)), (1.0, None), (2.0, Some(0)), (1.0, None)];
    let live = FakeLive::default();
    let mut writer = rec.open_segment("call", 1, 0);
    writer.append(&voices(&first)).unwrap();
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&live, agreed(), timing()),
    );
    wait_until("both voices named", WAIT, || {
        let named = call_passages(&events(&log, &rec.id()))
            .iter()
            .filter(|p| p.2.is_some())
            .count();
        (named >= 2).then_some(())
    });
    let before = call_passages(&events(&log, &rec.id()));
    handle.shutdown();
    let settled = Transcript::open(rec.dir.path())
        .unwrap()
        .meta_u64(SETTLED_KEY)
        .unwrap()
        .unwrap_or(0);

    // Voice starts again; the meeting went on meanwhile.
    writer.append(&voices(&second)).unwrap();
    rec.close_segment(writer, "call", 1, 0);
    let end = ms(seconds(&first) + seconds(&second));
    rec.stop(end);
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&live, agreed(), timing()),
    );
    wait_done(&handle);
    handle.shutdown();

    let all = events(&log, &rec.id());
    assert_no_repeats(&all);
    let call = call_passages(&all);
    // The passages from before the restart keep their ids.
    for p in before.iter().filter(|p| p.2.is_some()) {
        assert!(call.contains(p), "{p:?} changed: {call:?}");
    }
    let mut timeline = timeline_of(&first, 0);
    timeline.extend(timeline_of(&second, ms(seconds(&first))));
    let ids = ids_by_voice(&call, &timeline);
    assert_eq!(ids.len(), 3, "{call:?}");
    assert!(call.iter().all(|p| p.2.is_some()), "{call:?}");
    let t = Transcript::open(rec.dir.path()).unwrap();
    let reasons: Vec<String> = t.epochs().unwrap().into_iter().map(|e| e.reason).collect();
    assert_eq!(reasons, ["start", "restart"]);
    // No turn twice: the turns of the first run end by its settled position, and the second
    // run's start there.
    let turns = t.turns(Track::Call, 0, u64::MAX).unwrap();
    for pair in turns.windows(2) {
        assert!(pair[0].end <= pair[1].start + 10, "{turns:?}");
    }
    assert!(turns
        .iter()
        .all(|t| t.end <= settled || t.start >= settled - 10));
    assert_eq!(t.meta_u64(SETTLED_KEY).unwrap(), Some(end));
    drop(t);
    assert_eq!(live.connects(), 2);
    assert_eq!(open_turns(&rec), 0);
}

#[test]
fn a_meeting_chooses_pyannote_once_and_keeps_it() {
    let tmp = TempDir::new("pyannote-decide");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let live = FakeLive::default();

    // Without a call there is nothing to label.
    let mic = Recording::new(&lib, &[Track::Mic]);
    mic.session(0, 1);
    mic.segment("mic", 1, 0, &voices(&[(2.0, Some(0)), (0.5, None)]));
    mic.stop(2_500);
    let handle = Pipeline::start(
        mic.dir.clone(),
        log.clone(),
        cloud(&live, agreed(), timing()),
    );
    wait_done(&handle);
    assert_eq!(
        (
            handle.labels().mode.as_str(),
            handle.labels().reason.as_deref()
        ),
        ("off", Some("noCall"))
    );
    handle.shutdown();
    assert_eq!(live.connects(), 0);

    // A pyannoteAI meeting that pipeline gets without pyannoteAI, as without consent after a
    // restart, is lost, keeps its mode, and its call goes on by the turns it has.
    let rec = Recording::new(&lib, &[Track::Call]);
    rec.session(0, 1);
    let first = vec![(0.5, None), (2.0, Some(0)), (1.0, None)];
    let mut writer = rec.open_segment("call", 1, 0);
    writer.append(&voices(&first)).unwrap();
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        cloud(&live, agreed(), timing()),
    );
    wait_until("a named call passage", WAIT, || {
        call_passages(&events(&log, &rec.id()))
            .iter()
            .any(|p| p.2.is_some())
            .then_some(())
    });
    handle.shutdown();
    writer
        .append(&voices(&[(2.0, Some(1)), (1.0, None)]))
        .unwrap();
    rec.close_segment(writer, "call", 1, 0);
    rec.stop(6_500);
    let without = PipelineOptions {
        labels: Labels::Off {
            reason: "consent".into(),
        },
        ..cloud(&live, agreed(), timing())
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), without);
    wait_done(&handle);
    let status = handle.labels();
    assert_eq!(
        (status.mode.as_str(), status.state, status.reason.as_deref()),
        ("pyannote", LabelState::Failed, Some("consent"))
    );
    handle.shutdown();
    let t = Transcript::open(rec.dir.path()).unwrap();
    assert_eq!(t.meta_get(MODE_KEY).unwrap().as_deref(), Some("pyannote"));
    drop(t);
    let call = call_passages(&events(&log, &rec.id()));
    assert_eq!(call.len(), 2, "{call:?}");
    assert_eq!(call[0].2.as_deref(), Some("call-1"));
    assert_eq!(call[1].2, None, "no turns for the voice after the restart");
}
