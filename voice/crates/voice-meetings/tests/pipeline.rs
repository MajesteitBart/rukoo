//! Exercise pipeline replay, transcription consent, late dictation revisions and the tries of a failed meeting on
//! recorded segments.

mod common;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use common::*;
use serde_json::json;
use voice_bridge::{EventLog, Stored};
use voice_core::{Hints, ProviderError, Recognized, SpeechToText};
use voice_meetings::transcript::Outcome;
use voice_meetings::{Held, Library, Pipeline, PipelineOptions, PipelineState, Timing, Transcript, AUDIO_MISSING};
use voice_protocol::{MeetingState, Track};

/// A stopped two-track recording: the microphone speaks at 0-2 s and 3-5 s, the call is silent,
/// a user mark at 3 s and dictation from 0.5 to 1.5 s.
fn finished_recording(lib: &Library) -> Recording {
    let rec = Recording::new(lib, &[Track::Mic, Track::Call]);
    rec.session(0, 1);
    rec.segment("mic", 1, 0, &speech(&[(2.0, true), (1.0, false), (2.0, true), (1.5, false)]));
    rec.segment("call", 1, 0, &speech(&[(6.5, false)]));
    rec.line(json!({"kind":"dictation","t":500,"state":"start"}));
    rec.line(json!({"kind":"dictation","t":1500,"state":"end"}));
    rec.line(json!({"kind":"mark","t":3000,"id":"k-1","label":"Decision"}));
    rec.stop(6500);
    rec
}

fn echo() -> PipelineOptions {
    PipelineOptions { timing: fast(), ..PipelineOptions::new(Arc::new(Echo::default())) }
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
    of(events, "meeting.state").iter().map(|s| s["state"].as_str().unwrap().to_owned()).collect()
}

fn reasons(events: &[Stored]) -> Vec<String> {
    of(events, "meeting.state").iter().map(|s| s["reason"].as_str().unwrap_or_default().to_owned()).collect()
}

fn offline() -> PipelineOptions {
    PipelineOptions { timing: fast(), ..PipelineOptions::new(Arc::new(Offline)) }
}

/// `options` whose transcription waits until the flag is set.
fn waiting(options: PipelineOptions) -> (PipelineOptions, Arc<AtomicBool>) {
    let agreed = Arc::new(AtomicBool::new(false));
    let check = agreed.clone();
    let allowed = Arc::new(move || if check.load(Ordering::SeqCst) { Ok(()) } else { Err("waiting".into()) });
    (PipelineOptions { transcription_allowed: allowed, ..options }, agreed)
}

/// Runs a pipeline over `rec` until it ends, and returns how.
fn finish(rec: &Recording, log: &EventLog, options: PipelineOptions) -> PipelineState {
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options);
    let state = wait_for_state(&handle, PipelineState::is_final);
    handle.shutdown();
    state
}

/// A stopped recording whose transcription failed after the stop, with nothing transcribed.
fn failed_recording(lib: &Library, log: &EventLog) -> Recording {
    let rec = finished_recording(lib);
    assert!(matches!(finish(&rec, log, offline()), PipelineState::Failed { .. }));
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);
    rec
}

/// The outcome of try `tries` of the meeting taken up again, as a pipeline saves it.
fn retrying(rec: &Recording, tries: u64) {
    let outcome = Outcome {
        state: MeetingState::Processing,
        at: 6500,
        ended_at: 1_793_000_006_500,
        reason: Some("retry".into()),
        done_at: None,
    };
    Transcript::open(rec.dir.path()).unwrap().set_retry_outcome(&outcome, tries).unwrap();
}

/// Moves the first segment of `track` away, as the cache limit removes one and leaves `audio/`.
fn moved_away(rec: &Recording, track: &str) -> (PathBuf, PathBuf) {
    let segment = rec.dir.path().join(format!("audio/{track}/000001.wav"));
    let away = segment.with_extension("away");
    std::fs::rename(&segment, &away).unwrap();
    assert!(rec.dir.path().join("audio").is_dir());
    (segment, away)
}

fn retried_processing() -> serde_json::Value {
    json!({"state":"processing","at":6500,"endedAt":1_793_000_006_500u64,"reason":"retry"})
}

#[test]
fn a_recording_is_transcribed_once_and_restarts_send_nothing_twice() {
    let tmp = TempDir::new("pipeline-once");
    let (lib, log) = tmp.stores();
    let rec = finished_recording(&lib);
    let id = rec.id();

    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();

    let first = events(&log, &id);
    assert_no_repeats(&first);
    assert_eq!(states(&first), ["recording", "processing", "done"]);

    // Voice died after the log took the events and before transcript.db noted them: the log
    // still tells the next pipeline what Rukoo has.
    Transcript::open(rec.dir.path()).unwrap().set_emitted(&HashMap::new()).unwrap();
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();
    assert_eq!(events(&log, &id), first);

    let summary = &lib.list(5)[0];
    assert_eq!((summary.state, summary.duration), (MeetingState::Done, 6500));
}

#[test]
fn a_transcribed_meeting_never_reaches_a_provider_without_consent() {
    // As a meeting from another computer arrives: its transcript says it is done, though audio is
    // here that its transcript doesn't cover.
    let tmp = TempDir::new("pipeline-transcribed");
    let (lib, log) = tmp.stores();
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
    assert_eq!(states(&events(&log, &rec.id())).last().map(String::as_str), Some("done"));
}

#[test]
fn passages_follow_a_growing_segment_and_late_dictation_makes_a_new_revision() {
    let tmp = TempDir::new("pipeline-live");
    let (lib, log) = tmp.stores();
    let rec = Recording::new(&lib, &[Track::Mic]);
    rec.session(0, 1);
    let mut mic = rec.open_segment("mic", 1, 0);
    mic.append(&speech(&[(2.0, true), (0.5, false)])).unwrap();
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), echo());
    std::thread::sleep(Duration::from_millis(200));
    assert!(passages(&events(&log, &rec.id())).is_empty(), "the pause isn't long enough yet");
    mic.append(&speech(&[(0.7, false)])).unwrap();
    let id = "mic-000000000".to_owned();
    wait_until("the first passage", Duration::from_secs(10), || {
        let found = passages(&events(&log, &rec.id()));
        (!found.is_empty()).then_some(())
    });
    assert_eq!(passages(&events(&log, &rec.id())), vec![(id.clone(), 0, 2400, "heard 2400 ms".into(), false, 1)]);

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
        vec![(id.clone(), 0, 2400, "heard 2400 ms".into(), false, 1), (id, 0, 2400, "heard 2400 ms".into(), true, 2),]
    );
    assert_no_repeats(&all);
    let snapshot = lib.get(&rec.id(), &log).unwrap();
    assert_eq!(snapshot["passages"][0]["revision"], 2);
}

#[test]
fn each_try_of_a_failed_meeting_sends_its_own_processing_and_failed() {
    let tmp = TempDir::new("pipeline-retry");
    let (lib, log) = tmp.stores();
    let rec = failed_recording(&lib, &log);
    assert!(matches!(finish(&rec, &log, offline()), PipelineState::Failed { .. }));
    let all = events(&log, &rec.id());
    assert_eq!(states(&all), ["recording", "processing", "failed", "processing", "failed"]);
    assert_eq!(*of(&all, "meeting.state")[3], retried_processing());
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);

    // A try that waits for the Settings leaves the meeting failed and sends nothing.
    let (options, agreed) = waiting(echo());
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options);
    wait_for_state(&handle, |s| matches!(s, PipelineState::Waiting { .. }));
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(states(&events(&log, &rec.id())).len(), 5);
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);

    // Once they do, the audio that stayed transcribes, and Rukoo sees it transcribe again first.
    agreed.store(true, Ordering::SeqCst);
    handle.wake();
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    handle.shutdown();
    let all = events(&log, &rec.id());
    assert_eq!(states(&all)[5..], ["processing", "done"]);
    assert_eq!(passages(&all).len(), 2);
    assert_eq!(lib.list(1)[0].state, MeetingState::Done);
    assert_no_repeats(&all);

    // A finished meeting isn't taken up again.
    assert_eq!(finish(&rec, &log, echo()), PipelineState::Done);
    assert_eq!(states(&events(&log, &rec.id())).len(), 7);
}

#[test]
fn a_failed_meeting_whose_audio_the_cache_removed_stays_failed() {
    let tmp = TempDir::new("pipeline-retry-audio");
    let (lib, log) = tmp.stores();
    let rec = failed_recording(&lib, &log);
    let (segment, away) = moved_away(&rec, "mic");
    assert!(voice_meetings::needed_audio_missing(&rec.dir).unwrap());

    // A pipeline never reads the gone segment as silence: the meeting stays failed, and Rukoo gets nothing new.
    let stt = Arc::new(Echo::default());
    let with = || PipelineOptions { timing: fast(), ..PipelineOptions::new(stt.clone()) };
    assert_eq!(finish(&rec, &log, with()), PipelineState::Failed { reason: AUDIO_MISSING.into() });
    assert_eq!(states(&events(&log, &rec.id())), ["recording", "processing", "failed"]);
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);

    // A try taken up before the segment went ends `failed` too, after the `processing` the log still lacked.
    retrying(&rec, 1);
    finish(&rec, &log, with());
    let all = events(&log, &rec.id());
    assert_eq!(states(&all), ["recording", "processing", "failed", "processing", "failed"]);
    assert_eq!(reasons(&all)[3..], ["retry", AUDIO_MISSING]);
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);
    assert_eq!(stt.calls.load(Ordering::SeqCst), 0);
    assert!(passages(&all).is_empty());

    // With the segment back, the next try transcribes all of it.
    std::fs::rename(&away, &segment).unwrap();
    assert!(!voice_meetings::needed_audio_missing(&rec.dir).unwrap());
    assert_eq!(finish(&rec, &log, with()), PipelineState::Done);
    let all = events(&log, &rec.id());
    assert_eq!(states(&all)[5..], ["processing", "done"]);
    assert_eq!(passages(&all).len(), 2);
    assert_no_repeats(&all);
}

/// [`Echo`] whose first call moves `file` away, as the cache limit can remove a segment while a try recognizes.
struct Evicting {
    file: PathBuf,
    away: PathBuf,
    calls: AtomicUsize,
}

impl SpeechToText for Evicting {
    fn transcribe(&self, pcm: &[i16], _hints: &Hints) -> Result<Recognized, ProviderError> {
        if self.calls.fetch_add(1, Ordering::SeqCst) == 0 {
            std::fs::rename(&self.file, &self.away).unwrap();
        }
        Ok(Recognized { text: format!("heard {} ms", pcm.len() / 16), language: Some("en".into()) })
    }
}

#[test]
fn a_try_fails_when_the_cache_removes_audio_it_still_needs() {
    let tmp = TempDir::new("pipeline-retry-evicted");
    let (lib, log) = tmp.stores();
    // The microphone speaks at 0-2 s and the call at 3-5 s; the first try fails after the stop.
    let rec = Recording::new(&lib, &[Track::Mic, Track::Call]);
    rec.session(0, 1);
    rec.segment("mic", 1, 0, &speech(&[(2.0, true), (4.5, false)]));
    rec.segment("call", 1, 0, &speech(&[(3.0, false), (2.0, true), (1.5, false)]));
    rec.stop(6500);
    assert!(matches!(finish(&rec, &log, offline()), PipelineState::Failed { .. }));

    // The next try starts with all of its audio. While it recognizes the microphone's first window, the cache limit
    // removes the call's segment, which nothing transcribed yet.
    let file = rec.dir.path().join("audio/call/000001.wav");
    let stt = Arc::new(Evicting { away: file.with_extension("away"), file, calls: AtomicUsize::new(0) });
    let state = finish(&rec, &log, PipelineOptions { timing: fast(), ..PipelineOptions::new(stt.clone()) });
    assert!(stt.calls.load(Ordering::SeqCst) > 0 && stt.away.is_file(), "the try recognized");
    // The try fails instead of taking the call for silence and ending `done` without it.
    assert_eq!(state, PipelineState::Failed { reason: AUDIO_MISSING.into() });
    let all = events(&log, &rec.id());
    assert_eq!(states(&all), ["recording", "processing", "failed", "processing", "failed"]);
    assert_eq!(reasons(&all)[4], AUDIO_MISSING);
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);
    assert!(passages(&all).iter().all(|p| p.0.starts_with("mic")), "{:?}", passages(&all));

    // With the segment back, the next try transcribes the call too.
    std::fs::rename(&stt.away, &stt.file).unwrap();
    assert_eq!(finish(&rec, &log, echo()), PipelineState::Done);
    let all = events(&log, &rec.id());
    assert_eq!(states(&all)[5..], ["processing", "done"]);
    assert!(passages(&all).iter().any(|p| p.0.starts_with("call")), "{:?}", passages(&all));
    assert_no_repeats(&all);
}

/// A failed meeting restored from the bucket comes into a log without its events. Its timeline sends `processing`
/// again; the saved failure follows it, so Rukoo sees `failed` and `meeting.retry` can take the meeting up once its
/// audio is back.
#[test]
fn a_restored_failed_meeting_shows_its_failure_and_counts_the_tries_of_its_log() {
    let tmp = TempDir::new("pipeline-restored-failed");
    let (lib, log) = tmp.stores();
    // Two tries failed before the meeting went to the bucket.
    let rec = failed_recording(&lib, &log);
    let offline_for =
        |attempts| PipelineOptions { timing: Timing { attempts_after_stop: attempts, ..fast() }, ..offline() };
    assert!(matches!(finish(&rec, &log, offline_for(3)), PipelineState::Failed { .. }));
    let reason = reasons(&events(&log, &rec.id()))[4].clone();

    // Restored on another computer whose log has none of it, and without a segment the transcript still needs.
    let other = TempDir::new("pipeline-restored-failed-log");
    let restored = EventLog::open(other.path()).unwrap();
    let (segment, away) = moved_away(&rec, "mic");
    assert_eq!(finish(&rec, &restored, echo()), PipelineState::Failed { reason: AUDIO_MISSING.into() });
    let all = events(&restored, &rec.id());
    assert_eq!(states(&all), ["recording", "processing", "failed"]);
    assert_eq!(reasons(&all)[2], reason, "the saved reason");
    assert_eq!(lib.get(&rec.id(), &restored).unwrap()["meeting"]["state"], "failed");
    assert!(passages(&all).is_empty());
    // A pipeline after a restart sends nothing twice.
    finish(&rec, &restored, echo());
    assert_eq!(events(&restored, &rec.id()).len(), all.len());

    // With the audio back, the meeting is taken up as the first try this log knows. Voice quits while it runs, after
    // its `processing` went out; the try goes on after the restart without sending that `processing` twice.
    std::fs::rename(&away, &segment).unwrap();
    let handle = Pipeline::start(rec.dir.clone(), restored.clone(), offline_for(u32::MAX));
    wait_until("the try's processing", Duration::from_secs(30), || {
        (states(&events(&restored, &rec.id())).len() == 4).then_some(())
    });
    handle.shutdown();
    assert_eq!(finish(&rec, &restored, echo()), PipelineState::Done);
    let all = events(&restored, &rec.id());
    assert_eq!(states(&all), ["recording", "processing", "failed", "processing", "done"]);
    assert_no_repeats(&all);
}

#[test]
fn a_failed_meeting_waits_for_its_hold_and_lets_go_when_the_pipeline_ends() {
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
                Some(Arc::new(Hold(held.clone())) as Held)
            })
        },
        ..echo()
    };

    // A meeting that never failed needs no hold.
    let other = TempDir::new("pipeline-retry-hold-fresh");
    let (other_lib, other_log) = other.stores();
    assert_eq!(finish(&finished_recording(&other_lib), &other_log, options()), PipelineState::Done);
    assert_eq!(taken.load(Ordering::SeqCst), 0);

    // A failed one waits while something else writes its transcript, and stays failed.
    let tmp = TempDir::new("pipeline-retry-hold");
    let (lib, log) = tmp.stores();
    let rec = failed_recording(&lib, &log);
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options());
    let state = wait_for_state(&handle, |s| matches!(s, PipelineState::Waiting { .. }));
    assert_eq!(state, PipelineState::Waiting { reason: "Voice is telling the meeting's voices apart.".into() });
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(states(&events(&log, &rec.id())).len(), 3);
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);

    free.store(true, Ordering::SeqCst);
    handle.wake();
    wait_for_state(&handle, |s| *s == PipelineState::Done);
    assert_eq!(taken.load(Ordering::SeqCst), 1);
    handle.shutdown();
    assert_eq!(held.load(Ordering::SeqCst), 0, "the hold went with the pipeline");
    assert_eq!(states(&events(&log, &rec.id())), ["recording", "processing", "failed", "processing", "done"]);
}

#[test]
fn a_try_whose_processing_never_reached_the_log_sends_it_before_going_on() {
    // A pipeline saved the try's outcome and number together, and the send of its `processing` failed, or Voice
    // quit, before the log had it.
    let tmp = TempDir::new("pipeline-retry-unsent");
    let (lib, log) = tmp.stores();
    let rec = failed_recording(&lib, &log);
    retrying(&rec, 1);
    assert_eq!(finish(&rec, &log, echo()), PipelineState::Done);
    let all = events(&log, &rec.id());
    assert_eq!(states(&all), ["recording", "processing", "failed", "processing", "done"]);
    assert_eq!(*of(&all, "meeting.state")[3], retried_processing());
    assert_no_repeats(&all);
}

#[test]
fn a_try_whose_failed_reached_the_log_before_its_outcome_is_never_failed_twice() {
    let tmp = TempDir::new("pipeline-retry-crash");
    let (lib, log) = tmp.stores();
    let rec = failed_recording(&lib, &log);
    assert!(matches!(finish(&rec, &log, offline()), PipelineState::Failed { .. }));
    // Voice quit after the log took the try's `failed` and before transcript.db saved it or noted its key: the store
    // still says the try runs.
    let crashed = |tries| {
        retrying(&rec, tries);
        Transcript::open(rec.dir.path()).unwrap().set_emitted(&HashMap::new()).unwrap();
    };
    crashed(1);
    assert_eq!(lib.list(1)[0].state, MeetingState::Processing);

    // The next pipeline reads the try's end from the log, so the meeting is failed again while it waits for the
    // Settings. Then it takes the meeting up as the next try, whose own `failed` is the only new one.
    let (options, agreed) = waiting(offline());
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), options);
    wait_for_state(&handle, |s| matches!(s, PipelineState::Waiting { .. }));
    assert_eq!(lib.list(1)[0].state, MeetingState::Failed);
    agreed.store(true, Ordering::SeqCst);
    handle.wake();
    wait_for_state(&handle, |s| matches!(s, PipelineState::Failed { .. }));
    handle.shutdown();
    let all = events(&log, &rec.id());
    let tries = ["recording", "processing", "failed", "processing", "failed", "processing", "failed"];
    assert_eq!(states(&all), tries);
    assert_no_repeats(&all);

    // The same with a recognizer that works: one `processing` for the try, then `done`.
    crashed(2);
    assert_eq!(finish(&rec, &log, echo()), PipelineState::Done);
    let all = events(&log, &rec.id());
    assert_eq!(states(&all)[7..], ["processing", "done"]);
    assert_no_repeats(&all);
}
