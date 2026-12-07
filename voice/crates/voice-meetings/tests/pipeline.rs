//! The pipeline over meeting folders written the way the recorder writes them, with recognizers
//! that need no model: restarts, the consent gate, failures, word timings and dictation.

mod common;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use common::*;
use serde_json::{json, Value};
use voice_bridge::EventLog;
use voice_meetings::{Library, Pipeline, PipelineOptions, PipelineState, Timing, Transcript};
use voice_protocol::{MeetingState, Track};

/// A stopped two-track recording: the microphone speaks at 0-2 s and 3-5 s, the call is silent,
/// a user mark at 3 s and dictation from 0.5 to 1.5 s.
fn finished_recording(lib: &Library) -> Recording {
    let rec = Recording::new(lib, &[Track::Mic, Track::Call]);
    rec.session(0, 1);
    rec.segment(
        "mic",
        1,
        0,
        &speech(&[(2.0, true), (1.0, false), (2.0, true), (1.5, false)]),
    );
    rec.segment("call", 1, 0, &speech(&[(6.5, false)]));
    rec.line(json!({"kind":"dictation","t":500,"state":"start"}));
    rec.line(json!({"kind":"dictation","t":1500,"state":"end"}));
    rec.line(json!({"kind":"mark","t":3000,"id":"k-1","label":"Decision"}));
    rec.stop(6500);
    rec
}

fn fast() -> Timing {
    Timing {
        poll: Duration::from_millis(10),
        busy_poll: Duration::from_millis(1),
        retry_first: Duration::from_millis(10),
        retry_max: Duration::from_millis(40),
        attempts_after_stop: 3,
    }
}

fn echo() -> PipelineOptions {
    PipelineOptions {
        timing: fast(),
        ..PipelineOptions::new(Arc::new(Echo::default()))
    }
}

fn passages(events: &[voice_bridge::Stored]) -> Vec<(String, u64, u64, String, bool, u64)> {
    of(events, "passage")
        .iter()
        .map(|p| {
            (
                p["id"].as_str().unwrap().to_owned(),
                p["start"].as_u64().unwrap(),
                p["end"].as_u64().unwrap(),
                p["text"].as_str().unwrap().to_owned(),
                p["dictation"].as_bool().unwrap(),
                p["revision"].as_u64().unwrap(),
            )
        })
        .collect()
}

fn states(events: &[voice_bridge::Stored]) -> Vec<String> {
    of(events, "meeting.state")
        .iter()
        .map(|s| s["state"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn a_recording_is_transcribed_once_and_restarts_send_nothing_twice() {
    let tmp = TempDir::new("pipeline-once");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = finished_recording(&lib);
    let id = rec.id();

    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();

    let first = events(&log, &id);
    assert_eq!(first[0].event, "meeting.started");
    assert_eq!(first[0].data["title"], "Planning");
    let speakers: Vec<&Value> = of(&first, "speaker");
    assert_eq!(
        speakers[0],
        &json!({"id":"mic","track":"mic","label":"You"})
    );
    assert_eq!(
        speakers[1],
        &json!({"id":"call-1","track":"call","label":"Speaker 1"})
    );
    assert_eq!(states(&first), ["recording", "processing", "done"]);
    let last = first.last().unwrap();
    assert_eq!(last.event, "meeting.state");
    assert_eq!(
        last.data,
        json!({"state":"done","at":6500,"endedAt":1_793_000_006_500u64})
    );
    let processing = of(&first, "meeting.state")[1];
    assert_eq!(processing["reason"], "user");
    assert_eq!(
        passages(&first),
        vec![
            (
                "mic-000000000".into(),
                0,
                2400,
                "heard 2400 ms".into(),
                true,
                1
            ),
            (
                "mic-000002400".into(),
                2400,
                5400,
                "heard 3000 ms".into(),
                false,
                1
            ),
        ]
    );
    let first_passage = of(&first, "passage")[0];
    assert_eq!(first_passage["speaker"], "mic");
    assert_eq!(first_passage["language"], "en");
    let marks: Vec<&str> = of(&first, "mark")
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .collect();
    assert_eq!(marks, ["dict-500", "k-1"]);
    assert_no_repeats(&first);

    // A second pipeline over the finished meeting sends nothing new.
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();
    assert_eq!(events(&log, &id), first);

    // Voice died after the log took the events and before transcript.db noted them: the log
    // still tells the next pipeline what Rukoo has.
    Transcript::open(rec.dir.path())
        .unwrap()
        .set_emitted(&HashMap::new())
        .unwrap();
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();
    assert_eq!(events(&log, &id), first);

    let summary = &lib.list(5)[0];
    assert_eq!(
        (summary.state, summary.duration),
        (MeetingState::Done, 6500)
    );
    let snapshot = lib.get(&id, &log).unwrap();
    assert_eq!(snapshot["meeting"]["state"], "done");
    assert_eq!(snapshot["passages"].as_array().unwrap().len(), 2);
    assert_eq!(snapshot["marks"].as_array().unwrap().len(), 2);
    assert_eq!(snapshot["head"], log.head());
}

#[test]
fn transcription_waits_for_consent_then_catches_up() {
    let tmp = TempDir::new("pipeline-consent");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = finished_recording(&lib);
    let agreed = Arc::new(AtomicBool::new(false));
    let echo_stt = Arc::new(Echo::default());
    let options = PipelineOptions {
        transcription_allowed: {
            let agreed = agreed.clone();
            Arc::new(move || {
                if agreed.load(Ordering::SeqCst) {
                    Ok(())
                } else {
                    Err("Agree to send meeting audio to OpenAI in Settings.".into())
                }
            })
        },
        timing: fast(),
        ..PipelineOptions::new(echo_stt.clone())
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options);
    let state = wait_for_state(&handle, |s| matches!(s, PipelineState::Waiting { .. }));
    assert_eq!(
        state,
        PipelineState::Waiting {
            reason: "Agree to send meeting audio to OpenAI in Settings.".into()
        }
    );
    // The recording's own events still reach Rukoo; nothing is transcribed.
    wait_until("the processing state", Duration::from_secs(10), || {
        states(&events(&log, &rec.id()))
            .contains(&"processing".to_owned())
            .then_some(())
    });
    std::thread::sleep(Duration::from_millis(200));
    assert!(passages(&events(&log, &rec.id())).is_empty());
    assert_eq!(echo_stt.calls.load(Ordering::SeqCst), 0);

    agreed.store(true, Ordering::SeqCst);
    handle.wake();
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    let all = events(&log, &rec.id());
    assert_eq!(passages(&all).len(), 2);
    assert_eq!(states(&all), ["recording", "processing", "done"]);
}

#[test]
fn a_transcribed_meeting_never_reaches_a_provider_without_consent() {
    // As a meeting from another computer arrives: its transcript says it is done, though audio is
    // here that its transcript doesn't cover.
    let tmp = TempDir::new("pipeline-transcribed");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = finished_recording(&lib);
    Transcript::open(rec.dir.path())
        .unwrap()
        .set_outcome(&voice_meetings::transcript::Outcome {
            state: MeetingState::Done,
            at: 6500,
            ended_at: 1_793_000_006_500,
            reason: Some("user".into()),
            done_at: Some(1_793_000_010_000),
        })
        .unwrap();
    let echo_stt = Arc::new(Echo::default());
    let options = PipelineOptions {
        transcription_allowed: Arc::new(|| Err("No consent on this computer.".into())),
        timing: fast(),
        ..PipelineOptions::new(echo_stt.clone())
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options);
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    assert_eq!(echo_stt.calls.load(Ordering::SeqCst), 0);
    assert!(passages(&events(&log, &rec.id())).is_empty());
    assert_eq!(
        states(&events(&log, &rec.id())).last().map(String::as_str),
        Some("done")
    );
}

#[test]
fn a_recognizer_that_keeps_failing_after_the_stop_fails_the_meeting() {
    let tmp = TempDir::new("pipeline-failed");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = finished_recording(&lib);
    let options = PipelineOptions {
        timing: fast(),
        ..PipelineOptions::new(Arc::new(Offline))
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options);
    let state = wait_for_state(&handle, |s| matches!(s, PipelineState::Failed { .. }));
    let reason = "Network error. Check your connection.";
    assert_eq!(
        state,
        PipelineState::Failed {
            reason: reason.into()
        }
    );
    let all = events(&log, &rec.id());
    assert_eq!(
        all.last().unwrap().data,
        json!({"state":"failed","at":6500,"endedAt":1_793_000_006_500u64,"reason":reason})
    );
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);

    // The audio stays; a later pipeline with a working recognizer finishes the meeting, and Rukoo
    // sees it transcribe again first.
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    let all = events(&log, &rec.id());
    assert_eq!(
        states(&all),
        ["recording", "processing", "failed", "processing", "done"]
    );
    assert_eq!(
        *of(&all, "meeting.state")[3],
        json!({"state":"processing","at":6500,"endedAt":1_793_000_006_500u64,"reason":"retry"})
    );
    assert_eq!(passages(&all).len(), 2);
    assert_eq!(lib.list(1)[0].state, MeetingState::Done);

    // A finished meeting isn't taken up again.
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    assert_eq!(states(&events(&log, &rec.id())).len(), 5);
}

#[test]
fn each_try_of_a_failed_meeting_sends_its_own_processing_and_failed() {
    let tmp = TempDir::new("pipeline-retry");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = finished_recording(&lib);
    let offline = || PipelineOptions {
        timing: fast(),
        ..PipelineOptions::new(Arc::new(Offline))
    };
    for _ in 0..2 {
        let handle = Pipeline::start(rec.dir.clone(), log.clone(), offline());
        wait_for_state(&handle, |s| matches!(s, PipelineState::Failed { .. }));
    }
    assert_eq!(
        states(&events(&log, &rec.id())),
        ["recording", "processing", "failed", "processing", "failed"]
    );
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);

    // A try that waits for the Settings leaves the meeting failed and sends nothing.
    let agreed = Arc::new(AtomicBool::new(false));
    let options = PipelineOptions {
        transcription_allowed: {
            let agreed = agreed.clone();
            Arc::new(move || {
                if agreed.load(Ordering::SeqCst) {
                    Ok(())
                } else {
                    Err("waiting".into())
                }
            })
        },
        ..echo()
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options);
    wait_for_state(&handle, |s| matches!(s, PipelineState::Waiting { .. }));
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(states(&events(&log, &rec.id())).len(), 5);
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);

    agreed.store(true, Ordering::SeqCst);
    handle.wake();
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    assert_eq!(
        states(&events(&log, &rec.id())),
        [
            "recording",
            "processing",
            "failed",
            "processing",
            "failed",
            "processing",
            "done"
        ]
    );
}

/// A stopped recording whose transcription failed after the stop, with nothing transcribed.
fn failed_recording(lib: &Library, log: &EventLog) -> Recording {
    let rec = finished_recording(lib);
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        PipelineOptions {
            timing: fast(),
            ..PipelineOptions::new(Arc::new(Offline))
        },
    );
    wait_for_state(&handle, |s| matches!(s, PipelineState::Failed { .. }));
    handle.shutdown();
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);
    rec
}

/// The outcome of a try of the meeting taken up again, as a pipeline saves it.
fn retrying(rec: &Recording, tries: u64) {
    Transcript::open(rec.dir.path())
        .unwrap()
        .set_retry_outcome(
            &voice_meetings::transcript::Outcome {
                state: MeetingState::Processing,
                at: 6500,
                ended_at: 1_793_000_006_500,
                reason: Some("retry".into()),
                done_at: None,
            },
            tries,
        )
        .unwrap();
}

fn reasons(events: &[voice_bridge::Stored]) -> Vec<String> {
    of(events, "meeting.state")
        .iter()
        .map(|s| s["reason"].as_str().unwrap_or_default().to_owned())
        .collect()
}

#[test]
fn a_failed_meeting_whose_audio_the_cache_removed_stays_failed() {
    let tmp = TempDir::new("pipeline-retry-audio");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = failed_recording(&lib, &log);
    // The cache limit removed a segment the transcript still needs and left `audio/`.
    let segment = rec.dir.path().join("audio/mic/000001.wav");
    let away = segment.with_extension("away");
    std::fs::rename(&segment, &away).unwrap();
    assert!(rec.dir.audio_dir().is_dir());
    assert!(voice_meetings::needed_audio_missing(&rec.dir).unwrap());

    // A pipeline never reads the gone segment as silence: the meeting stays failed, and Rukoo
    // gets nothing new.
    let echo_stt = Arc::new(Echo::default());
    let with = |stt: &Arc<Echo>| PipelineOptions {
        timing: fast(),
        ..PipelineOptions::new(stt.clone())
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), with(&echo_stt));
    let state = wait_for_state(&handle, PipelineState::is_final);
    assert_eq!(
        state,
        PipelineState::Failed {
            reason: voice_meetings::AUDIO_MISSING.into()
        }
    );
    handle.shutdown();
    assert_eq!(
        states(&events(&log, &rec.id())),
        ["recording", "processing", "failed"]
    );
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);
    assert_eq!(echo_stt.calls.load(Ordering::SeqCst), 0);

    // A try that was taken up before the segment went ends `failed` too, after the `processing`
    // the log still lacked.
    retrying(&rec, 1);
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), with(&echo_stt));
    wait_for_state(&handle, PipelineState::is_final);
    handle.shutdown();
    let all = events(&log, &rec.id());
    assert_eq!(
        states(&all),
        ["recording", "processing", "failed", "processing", "failed"]
    );
    assert_eq!(reasons(&all)[3..], ["retry", voice_meetings::AUDIO_MISSING]);
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);
    assert_eq!(echo_stt.calls.load(Ordering::SeqCst), 0);
    assert!(passages(&all).is_empty());

    // With the segment back, the next try transcribes all of it.
    std::fs::rename(&away, &segment).unwrap();
    assert!(!voice_meetings::needed_audio_missing(&rec.dir).unwrap());
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), with(&echo_stt));
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();
    let all = events(&log, &rec.id());
    assert_eq!(states(&all)[5..], ["processing", "done"]);
    assert_eq!(passages(&all).len(), 2);
    assert_no_repeats(&all);
}

/// [`Echo`], whose first call moves a segment file away, as the cache limit can remove one
/// while a recognition of the try runs.
struct Evicting {
    file: std::path::PathBuf,
    away: std::path::PathBuf,
    calls: AtomicUsize,
}

impl voice_core::SpeechToText for Evicting {
    fn transcribe(
        &self,
        pcm: &[i16],
        _hints: &voice_core::Hints,
    ) -> Result<voice_core::Recognized, voice_core::ProviderError> {
        if self.calls.fetch_add(1, Ordering::SeqCst) == 0 {
            std::fs::rename(&self.file, &self.away).unwrap();
        }
        Ok(voice_core::Recognized {
            text: format!("heard {} ms", pcm.len() / 16),
            language: Some("en".into()),
        })
    }
}

#[test]
fn a_try_fails_when_the_cache_removes_audio_it_still_needs() {
    let tmp = TempDir::new("pipeline-retry-evicted");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    // The microphone speaks at 0-2 s and the call at 3-5 s; the first try fails after the stop.
    let rec = Recording::new(&lib, &[Track::Mic, Track::Call]);
    rec.session(0, 1);
    rec.segment("mic", 1, 0, &speech(&[(2.0, true), (4.5, false)]));
    rec.segment(
        "call",
        1,
        0,
        &speech(&[(3.0, false), (2.0, true), (1.5, false)]),
    );
    rec.stop(6500);
    let offline = PipelineOptions {
        timing: fast(),
        ..PipelineOptions::new(Arc::new(Offline))
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), offline);
    wait_for_state(&handle, |s| matches!(s, PipelineState::Failed { .. }));
    handle.shutdown();

    // The next try starts with all of its audio. While it recognizes the microphone's first
    // window, the cache limit removes the call's segment, which nothing transcribed yet.
    let segment = rec.dir.path().join("audio/call/000001.wav");
    let away = segment.with_extension("away");
    let stt = Arc::new(Evicting {
        file: segment.clone(),
        away: away.clone(),
        calls: AtomicUsize::new(0),
    });
    let handle = Pipeline::start(
        rec.dir.clone(),
        log.clone(),
        PipelineOptions {
            timing: fast(),
            ..PipelineOptions::new(stt.clone())
        },
    );
    let state = wait_for_state(&handle, PipelineState::is_final);
    handle.shutdown();
    assert!(stt.calls.load(Ordering::SeqCst) > 0, "the try recognized");
    assert!(away.is_file());
    // The try fails instead of taking the call for silence and ending `done` without it.
    assert_eq!(
        state,
        PipelineState::Failed {
            reason: voice_meetings::AUDIO_MISSING.into()
        }
    );
    let all = events(&log, &rec.id());
    assert_eq!(
        states(&all),
        ["recording", "processing", "failed", "processing", "failed"]
    );
    assert_eq!(reasons(&all)[4], voice_meetings::AUDIO_MISSING);
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);
    assert!(
        passages(&all).iter().all(|p| p.0.starts_with("mic")),
        "{:?}",
        passages(&all)
    );

    // With the segment back, the next try transcribes the call too.
    std::fs::rename(&away, &segment).unwrap();
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();
    let all = events(&log, &rec.id());
    assert_eq!(states(&all)[5..], ["processing", "done"]);
    assert!(
        passages(&all).iter().any(|p| p.0.starts_with("call")),
        "{:?}",
        passages(&all)
    );
    assert_no_repeats(&all);
}

/// A failed meeting restored from the bucket comes into a log without its events. Its timeline
/// sends `processing` again; the saved failure follows it, so Rukoo sees `failed` and
/// `meeting.retry` can take the meeting up once its audio is back.
#[test]
fn a_restored_failed_meeting_shows_its_failure_and_counts_the_tries_of_its_log() {
    let tmp = TempDir::new("pipeline-restored-failed");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    // Two tries failed before the meeting went to the bucket.
    let rec = failed_recording(&lib, &log);
    let offline = |attempts: u32| PipelineOptions {
        timing: Timing {
            attempts_after_stop: attempts,
            ..fast()
        },
        ..PipelineOptions::new(Arc::new(Offline))
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), offline(3));
    wait_for_state(&handle, |s| matches!(s, PipelineState::Failed { .. }));
    handle.shutdown();
    assert_eq!(states(&events(&log, &rec.id())).len(), 5);
    let reason = reasons(&events(&log, &rec.id()))[4].clone();

    // Restored on another computer whose log has none of it, and without a segment the
    // transcript still needs.
    let other = TempDir::new("pipeline-restored-failed-log");
    let restored = EventLog::open(other.path()).unwrap();
    let segment = rec.dir.path().join("audio/mic/000001.wav");
    let away = segment.with_extension("away");
    std::fs::rename(&segment, &away).unwrap();
    let handle = Pipeline::start(rec.dir.clone(), restored.clone(), echo());
    let state = wait_for_state(&handle, PipelineState::is_final);
    handle.shutdown();
    assert_eq!(
        state,
        PipelineState::Failed {
            reason: voice_meetings::AUDIO_MISSING.into()
        }
    );
    let all = events(&restored, &rec.id());
    assert_eq!(states(&all), ["recording", "processing", "failed"]);
    assert_eq!(reasons(&all)[2], reason, "the saved reason");
    assert_eq!(
        lib.get(&rec.id(), &restored).unwrap()["meeting"]["state"],
        "failed"
    );
    assert!(passages(&all).is_empty());
    // A pipeline after a restart sends nothing twice.
    let handle = Pipeline::start(rec.dir.clone(), restored.clone(), echo());
    wait_for_state(&handle, PipelineState::is_final);
    handle.shutdown();
    assert_eq!(events(&restored, &rec.id()).len(), all.len());

    // With the audio back, the meeting is taken up as the first try this log knows. Voice quits
    // while it runs, after its `processing` went out; the try goes on after the restart
    // without sending that `processing` twice.
    std::fs::rename(&away, &segment).unwrap();
    let handle = Pipeline::start(rec.dir.clone(), restored.clone(), offline(u32::MAX));
    wait_until("the try's processing", Duration::from_secs(30), || {
        (states(&events(&restored, &rec.id())).len() == 4).then_some(())
    });
    handle.shutdown();
    let handle = Pipeline::start(rec.dir.clone(), restored.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();
    let all = events(&restored, &rec.id());
    assert_eq!(
        states(&all),
        ["recording", "processing", "failed", "processing", "done"]
    );
    assert_no_repeats(&all);
}

#[test]
fn a_failed_meeting_waits_for_its_hold_and_lets_go_when_the_pipeline_ends() {
    let tmp = TempDir::new("pipeline-retry-hold");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    /// A hold that counts how many are held.
    struct Hold(Arc<AtomicUsize>);
    impl Drop for Hold {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }
    let free = Arc::new(AtomicBool::new(false));
    let (held, taken) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let options = || PipelineOptions {
        retry_hold: {
            let (free, held, taken) = (free.clone(), held.clone(), taken.clone());
            Arc::new(move |_| {
                if !free.load(Ordering::SeqCst) {
                    return None;
                }
                held.fetch_add(1, Ordering::SeqCst);
                taken.fetch_add(1, Ordering::SeqCst);
                Some(Arc::new(Hold(held.clone())) as voice_meetings::Held)
            })
        },
        ..echo()
    };

    // A meeting that never failed needs no hold.
    let other = TempDir::new("pipeline-retry-hold-fresh");
    let fresh = finished_recording(&Library::open(other.path()).unwrap());
    let other_log = EventLog::open(other.path()).unwrap();
    let handle = Pipeline::start(fresh.dir.clone(), other_log, options());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();
    assert_eq!(taken.load(Ordering::SeqCst), 0);

    // A failed one waits while something else writes its transcript, and stays failed.
    let rec = failed_recording(&lib, &log);
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options());
    let state = wait_for_state(&handle, |s| matches!(s, PipelineState::Waiting { .. }));
    assert_eq!(
        state,
        PipelineState::Waiting {
            reason: "Voice is telling the meeting's voices apart.".into()
        }
    );
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(states(&events(&log, &rec.id())).len(), 3);
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);

    free.store(true, Ordering::SeqCst);
    handle.wake();
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    assert_eq!(taken.load(Ordering::SeqCst), 1);
    handle.shutdown();
    assert_eq!(
        held.load(Ordering::SeqCst),
        0,
        "the hold went with the pipeline"
    );
    assert_eq!(
        states(&events(&log, &rec.id())),
        ["recording", "processing", "failed", "processing", "done"]
    );
}

#[test]
fn a_try_whose_processing_never_reached_the_log_sends_it_before_going_on() {
    // A pipeline saved the try's outcome and number together, and the send of its `processing`
    // failed, or Voice quit, before the log had it.
    let tmp = TempDir::new("pipeline-retry-unsent");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = failed_recording(&lib, &log);
    retrying(&rec, 1);
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();
    let all = events(&log, &rec.id());
    assert_eq!(
        states(&all),
        ["recording", "processing", "failed", "processing", "done"]
    );
    assert_eq!(
        *of(&all, "meeting.state")[3],
        json!({"state":"processing","at":6500,"endedAt":1_793_000_006_500u64,"reason":"retry"})
    );
    assert_no_repeats(&all);
}

#[test]
fn a_try_whose_failed_reached_the_log_before_its_outcome_is_never_failed_twice() {
    let tmp = TempDir::new("pipeline-retry-crash");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = failed_recording(&lib, &log);
    let offline = || PipelineOptions {
        timing: fast(),
        ..PipelineOptions::new(Arc::new(Offline))
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), offline());
    wait_for_state(&handle, |s| matches!(s, PipelineState::Failed { .. }));
    handle.shutdown();
    // Voice quit after the log took the first try's `failed` and before transcript.db saved it or
    // noted its key: the store still says the try runs.
    retrying(&rec, 1);
    Transcript::open(rec.dir.path())
        .unwrap()
        .set_emitted(&HashMap::new())
        .unwrap();
    assert_eq!(lib.list(1)[0].state, MeetingState::Processing);

    // The next pipeline reads the try's end from the log, so the meeting is failed again while it
    // waits for the Settings.
    let agreed = Arc::new(AtomicBool::new(false));
    let waiting = PipelineOptions {
        transcription_allowed: {
            let agreed = agreed.clone();
            Arc::new(move || {
                if agreed.load(Ordering::SeqCst) {
                    Ok(())
                } else {
                    Err("waiting".into())
                }
            })
        },
        ..offline()
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), waiting);
    wait_for_state(&handle, |s| matches!(s, PipelineState::Waiting { .. }));
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);
    // Then it takes the meeting up as the next try, whose own `failed` is the only new one.
    agreed.store(true, Ordering::SeqCst);
    handle.wake();
    wait_for_state(&handle, |s| matches!(s, PipelineState::Failed { .. }));
    handle.shutdown();
    let all = events(&log, &rec.id());
    assert_eq!(
        states(&all),
        [
            "recording",
            "processing",
            "failed",
            "processing",
            "failed",
            "processing",
            "failed"
        ]
    );
    assert_no_repeats(&all);

    // The same with a recognizer that works: one `processing` for the try, then `done`.
    retrying(&rec, 2);
    Transcript::open(rec.dir.path())
        .unwrap()
        .set_emitted(&HashMap::new())
        .unwrap();
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();
    let all = events(&log, &rec.id());
    assert_eq!(states(&all)[7..], ["processing", "done"]);
    assert_no_repeats(&all);
}

#[test]
fn a_timed_recognizer_hears_context_but_owns_each_word_once() {
    let tmp = TempDir::new("pipeline-timed");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = Recording::new(&lib, &[Track::Mic]);
    rec.session(0, 1);
    rec.segment(
        "mic",
        1,
        0,
        &speech(&[
            (1.0, false),
            (1.5, true),
            (1.0, false),
            (1.5, true),
            (2.0, false),
        ]),
    );
    rec.stop(7000);
    let options = PipelineOptions {
        timed: Some(Arc::new(Bursts)),
        timing: fast(),
        ..PipelineOptions::new(Arc::new(Offline))
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options);
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    // The second window starts at 2.9 s and hears from 2.3 s: it hears the end of the first
    // burst too (w0), but that word belongs to the first window. Its own word starts 1.2 s into
    // what it heard.
    let found: Vec<(u64, u64, String)> = passages(&events(&log, &rec.id()))
        .into_iter()
        .map(|(_, start, end, text, _, _)| (start, end, text))
        .collect();
    assert_eq!(
        found,
        vec![(1000, 2500, "w1000".into()), (3500, 5000, "w1200".into())]
    );
    // The word timings are kept for later speaker labels.
    let stored = Transcript::open(rec.dir.path())
        .unwrap()
        .passages()
        .unwrap();
    assert_eq!(stored[1].tokens[0].text, " w1200");
    assert!((stored[1].tokens[0].start - 3.5).abs() < 0.011);
}

#[test]
fn passages_follow_a_growing_segment_and_late_dictation_makes_a_new_revision() {
    let tmp = TempDir::new("pipeline-live");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = Recording::new(&lib, &[Track::Mic]);
    rec.session(0, 1);
    let mut mic = rec.open_segment("mic", 1, 0);
    mic.append(&speech(&[(2.0, true), (0.5, false)])).unwrap();
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        passages(&events(&log, &rec.id())).is_empty(),
        "the pause isn't long enough yet"
    );
    mic.append(&speech(&[(0.7, false)])).unwrap();
    let id = "mic-000000000".to_owned();
    wait_until("the first passage", Duration::from_secs(10), || {
        let found = passages(&events(&log, &rec.id()));
        (!found.is_empty()).then_some(())
    });
    assert_eq!(
        passages(&events(&log, &rec.id())),
        vec![(id.clone(), 0, 2400, "heard 2400 ms".into(), false, 1)]
    );

    // The app's dictation lines arrive after the passage was sent.
    rec.line(json!({"kind":"dictation","t":200,"state":"start"}));
    rec.line(json!({"kind":"dictation","t":1800,"state":"end"}));
    wait_until("the second revision", Duration::from_secs(10), || {
        (passages(&events(&log, &rec.id())).len() == 2).then_some(())
    });
    rec.close_segment(mic, "mic", 1, 0);
    rec.stop(3200);
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    let all = events(&log, &rec.id());
    assert_eq!(
        passages(&all),
        vec![
            (id.clone(), 0, 2400, "heard 2400 ms".into(), false, 1),
            (id, 0, 2400, "heard 2400 ms".into(), true, 2),
        ]
    );
    assert_no_repeats(&all);
    let snapshot = lib.get(&rec.id(), &log).unwrap();
    assert_eq!(snapshot["passages"][0]["revision"], 2);
}

#[test]
fn recognition_waits_while_the_user_dictates() {
    let tmp = TempDir::new("pipeline-yield");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = Recording::new(&lib, &[Track::Mic]);
    rec.session(0, 1);
    let mut mic = rec.open_segment("mic", 1, 0);
    mic.append(&speech(&[(2.0, true), (1.5, false)])).unwrap();
    rec.line(json!({"kind":"dictation","t":3400,"state":"start"}));
    let stt = Arc::new(Echo::default());
    let options = PipelineOptions {
        timing: fast(),
        ..PipelineOptions::new(stt.clone())
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(stt.calls.load(Ordering::SeqCst), 0, "dictation comes first");
    rec.line(json!({"kind":"dictation","t":3450,"state":"end"}));
    wait_until("the passage", Duration::from_secs(10), || {
        (stt.calls.load(Ordering::SeqCst) > 0).then_some(())
    });
    rec.close_segment(mic, "mic", 1, 0);
    rec.stop(3500);
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    let all = events(&log, &rec.id());
    assert!(!passages(&all)[0].4, "the dictation came after the passage");
    let marks = of(&all, "mark");
    assert_eq!(marks[0]["id"], "dict-3400");
}

#[test]
fn a_window_ends_where_the_track_loses_its_device() {
    let tmp = TempDir::new("pipeline-gap");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = Recording::new(&lib, &[Track::Mic]);
    rec.session(0, 1);
    // The headset goes mid-sentence at 1.5 s and is back at 3 s.
    rec.segment("mic", 1, 0, &speech(&[(1.5, true)]));
    rec.line(json!({"kind":"device_lost","t":1500,"track":"mic","error":"gone"}));
    rec.line(
        json!({"kind":"device","t":3000,"track":"mic","device":"Headset","reason":"reconnected"}),
    );
    rec.segment("mic", 2, 3000, &speech(&[(2.0, true), (1.0, false)]));
    rec.stop(6000);
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    let all = events(&log, &rec.id());
    let found: Vec<(u64, u64, String)> = passages(&all)
        .into_iter()
        .map(|(_, start, end, text, _, _)| (start, end, text))
        .collect();
    assert_eq!(
        found,
        vec![
            (0, 1500, "heard 1500 ms".into()),
            (3000, 5400, "heard 2400 ms".into())
        ]
    );
    let marks: Vec<(String, Value)> = of(&all, "mark")
        .iter()
        .map(|m| (m["id"].as_str().unwrap().to_owned(), m["until"].clone()))
        .collect();
    assert_eq!(
        marks,
        vec![
            ("dev-mic-1500".to_owned(), Value::Null),
            ("dev-mic-3000".to_owned(), Value::Null),
            ("gap-mic-1500".to_owned(), json!(3000)),
        ]
    );
}

#[test]
fn a_meeting_that_is_removed_stops_its_pipeline() {
    let tmp = TempDir::new("pipeline-removed");
    let lib = Library::open(tmp.path()).unwrap();
    let log = EventLog::open(tmp.path()).unwrap();
    let rec = finished_recording(&lib);
    log.remove_meeting(&rec.id()).unwrap();
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Stopped);
    assert_eq!(events(&log, &rec.id()).len(), 1, "only meeting.removed");
}
