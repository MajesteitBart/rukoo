//! Speaker identity, transcription after diarizer failure, a failed meeting transcribed again after a diarization,
//! and the shared scoring vectors.

mod common;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::score::{accuracy, Span};
use common::*;
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use voice_bridge::Stored;
use voice_core::providers::stream::{SpeechStream, StreamEvent, StreamSession, StreamingSpeech};
use voice_core::{ErrorKind, Hints, ProviderError};
use voice_meetings::transcript::MODE_KEY;
use voice_meetings::{
    diarize_track, FollowerTiming, Held, LabelState, Labels, Library, MeetingDir, Pipeline, PipelineHandle,
    PipelineOptions, PipelineState, PostDiarizer, StreamOptions, TimedSpeechToText, TimedText, Transcript,
};
use voice_protocol::Track;

const WAIT: Duration = Duration::from_secs(60);

fn follower_timing() -> FollowerTiming {
    FollowerTiming {
        poll: Duration::from_millis(5),
        backoff: vec![Duration::from_millis(10)],
        stream_speed: 1000.0,
        stream_retry_first: Duration::from_millis(10),
        stream_retry_max: Duration::from_millis(40),
        stream_drain: Duration::from_secs(2),
        ..FollowerTiming::default()
    }
}

fn labelled(d: &ScriptedDiarizer) -> PipelineOptions {
    PipelineOptions {
        timed: Some(Arc::new(Bursts)),
        timing: fast(),
        labels: Labels::Local { diarizer: Arc::new(d.clone()) },
        speakers: follower_timing(),
        ..PipelineOptions::new(Arc::new(Offline))
    }
}

/// Three voices take turns, each burst `talk` s long with 1.2 s pauses between them.
fn three_voices(rounds: usize, talk: f64) -> Vec<(f64, Option<usize>)> {
    let order = [0, 1, 2, 0, 2, 1];
    let mut pieces = vec![(0.5, None)];
    for i in 0..rounds {
        pieces.push((talk, Some(order[i % order.len()])));
        pieces.push((1.2, None));
    }
    pieces
}

fn seconds(pieces: &[(f64, Option<usize>)]) -> f64 {
    pieces.iter().map(|p| p.0).sum()
}

fn ms(seconds: f64) -> u64 {
    (seconds * 1000.0).round() as u64
}

fn last_revisions(events: &[Stored], track: &str) -> Vec<Span> {
    let mut last = std::collections::BTreeMap::new();
    for passage in of(events, "passage").into_iter().filter(|p| p["track"] == track) {
        let span: Span = serde_json::from_value(passage.clone()).unwrap();
        last.insert((span.start, passage["id"].as_str().unwrap()), span);
    }
    last.into_values().collect()
}

/// Every named call passage belongs to one hidden speaker, and every hidden speaker has one id:
/// the stable-id property. Returns hidden speaker to id.
fn assert_stable_ids(passages: &[Span], timeline: &[(u64, u64, usize)]) -> HashMap<usize, String> {
    let mut ids = HashMap::new();
    for p in passages {
        let Some(id) = &p.speaker else { continue };
        let voice = who(timeline, p.start, p.end).unwrap();
        assert_eq!(ids.entry(voice).or_insert_with(|| id.clone()), id, "speaker changed at {}", p.start);
    }
    assert_eq!(ids.values().collect::<HashSet<_>>().len(), ids.len(), "two voices share an ID");
    ids
}

fn wait_done(handle: &PipelineHandle) {
    wait_until("done", WAIT, || {
        let state = handle.state();
        assert!(!matches!(state, PipelineState::Failed { .. } | PipelineState::Stopped), "{state:?}");
        (state == PipelineState::Done).then_some(())
    });
}

#[test]
fn three_crashes_stop_labels_and_never_transcription() {
    let tmp = TempDir::new("speakers-failed");
    let (lib, log) = tmp.stores();
    let rec = Recording::new(&lib, &[Track::Call]);
    rec.session(0, 1);
    let pieces = three_voices(10, 1.5);
    let call = voices(&pieces);
    let first = 4 * RATE * 27 / 10;
    let mut writer = rec.open_segment("call", 1, 0);
    writer.append(&call[..first]).unwrap();
    let d = ScriptedDiarizer::new();
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), labelled(&d));
    wait_until("named passages", WAIT, || {
        let named = last_revisions(&events(&log, &rec.id()), "call").iter().filter(|p| p.speaker.is_some()).count();
        (named >= 2).then_some(())
    });
    d.script().crash_all = true;
    writer.append(&call[first..]).unwrap();
    wait_until("labels to fail", WAIT, || (handle.labels().state == LabelState::Failed).then_some(()));
    let failed_at = handle.labels().settled_ms.unwrap_or(0);
    rec.close_segment(writer, "call", 1, 0);
    rec.stop(ms(seconds(&pieces)));
    wait_done(&handle);
    let status = handle.labels();
    assert_eq!(
        (status.mode.as_str(), status.state, status.reason.as_deref()),
        ("nemotron", LabelState::Failed, Some("runtimeFailed"))
    );
    let all = events(&log, &rec.id());
    let call = last_revisions(&all, "call");
    assert_eq!(call.len(), 10, "every burst transcribed: {call:#?}");
    let later: Vec<&Span> = call.iter().filter(|p| p.start > failed_at + 3_000).collect();
    assert!(!later.is_empty());
    assert!(later.iter().all(|p| p.speaker.is_none()), "{later:#?}");
    assert_stable_ids(&call, &timeline_of(&pieces, 0));
    handle.shutdown();
    assert_eq!(Transcript::open(rec.dir.path()).unwrap().meta_get(MODE_KEY).unwrap().as_deref(), Some("nemotron"));
}

/// [`Bursts`] for the first windows, then a provider that went away.
struct BurstsUntil(Mutex<usize>);

impl TimedSpeechToText for BurstsUntil {
    fn transcribe_timed(&self, pcm: &[i16], hints: &Hints) -> Result<TimedText, ProviderError> {
        let mut left = self.0.lock().unwrap();
        if *left == 0 {
            return Err(ProviderError::new(ErrorKind::Network, "Network error. Check your connection."));
        }
        *left -= 1;
        drop(left);
        Bursts.transcribe_timed(pcm, hints)
    }
}

/// A call transcribed without labels whose transcription failed partway, and which Identify speakers diarized after
/// the meeting, gives the passages a retry writes the voices of that diarization's turns, as the microphone does
/// after a split, instead of `call-1`.
#[test]
fn call_passages_a_retry_writes_after_a_call_diarization_take_its_voices() {
    let tmp = TempDir::new("diarize-retry");
    let (lib, log) = tmp.stores();
    // The call's first segment from 0 s, its second from 20 s, after the device was gone.
    let before = [(0.5, None), (2.0, Some(1)), (1.0, None), (2.0, Some(0)), (0.5, None)];
    let after = [(0.5, None), (2.0, Some(2)), (1.0, None), (1.5, Some(1)), (0.5, None)];
    let rec = Recording::new(&lib, &[Track::Mic, Track::Call]);
    rec.session(0, 1);
    rec.segment("mic", 1, 0, &voices(&[(25.5, None)]));
    rec.segment("call", 1, 0, &voices(&before));
    rec.segment("call", 2, 20_000, &voices(&after));
    rec.stop(25_500);
    let timed = |stt: Arc<dyn TimedSpeechToText>| PipelineOptions {
        timed: Some(stt),
        timing: fast(),
        ..PipelineOptions::new(Arc::new(Offline))
    };
    // The provider heard the call's first stretch and then went away.
    let failing = Pipeline::start(rec.dir.clone(), log.clone(), timed(Arc::new(BurstsUntil(Mutex::new(1)))));
    assert!(matches!(wait_for_state(&failing, PipelineState::is_final), PipelineState::Failed { .. }));
    failing.shutdown();
    let heard = last_revisions(&events(&log, &rec.id()), "call");
    assert!(!heard.is_empty() && heard.iter().all(|p| p.speaker.as_deref() == Some("call-1") && p.end <= 6_000));

    let nemotron = PostDiarizer::Local(Arc::new(ScriptedDiarizer::new()));
    let timing = FollowerTiming::default();
    diarize_track(&rec.dir, &log, Track::Call, &nemotron, false, &timing, &AtomicBool::new(false), &|_, _, _| {})
        .unwrap();
    let sent = events(&log, &rec.id()).len();

    // Voice transcribes the rest again: each new passage has the voice the stored turns give it.
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), timed(Arc::new(Bursts)));
    assert_eq!(wait_for_state(&handle, PipelineState::is_final), PipelineState::Done);
    handle.shutdown();
    let all = events(&log, &rec.id());
    let mut timeline = timeline_of(&before, 0);
    timeline.extend(timeline_of(&after, 20_000));
    let who_has: Vec<(Option<usize>, String)> = last_revisions(&all, "call")
        .into_iter()
        .map(|p| (who(&timeline, p.start, p.end), p.speaker.unwrap_or_default()))
        .collect();
    let voices = [(1, "call-1"), (0, "call-2"), (2, "call-3"), (1, "call-1")];
    assert_eq!(who_has, voices.map(|(k, id)| (Some(k), id.to_owned())));
    // The new voice reached Rukoo before its first passage.
    let new = &all[sent..];
    let speaker = new.iter().position(|e| e.event == "speaker" && e.data["id"] == "call-3").expect("call-3");
    let passage = new.iter().position(|e| e.event == "passage" && e.data["speaker"] == "call-3").unwrap();
    assert!(speaker < passage);
    assert_no_repeats(&all);
}

/// Mistral's realtime stream without a network: a segment per burst of a hidden speaker, sent when the burst ends,
/// with that speaker's label on a session that labels voices. With `fail`, every push of such a session drops.
#[derive(Clone, Default)]
struct FakeStream(Arc<Mutex<StreamCounts>>);

#[derive(Default)]
struct StreamCounts {
    sessions: usize,
    pushes: usize,
    fail: bool,
}

impl FakeStream {
    fn counts(&self) -> std::sync::MutexGuard<'_, StreamCounts> {
        self.0.lock().unwrap()
    }

    /// Sessions opened and audio pushed so far.
    fn used(&self) -> (usize, usize) {
        let counts = self.counts();
        (counts.sessions, counts.pushes)
    }
}

struct FakeSession {
    counts: FakeStream,
    diarize: bool,
    position: u64,
    /// The burst going on: hidden speaker and its first stream sample.
    burst: Option<(usize, u64)>,
    events: Vec<StreamEvent>,
}

impl StreamingSpeech for FakeStream {
    fn connect(&self, session: &StreamSession) -> Result<Box<dyn SpeechStream>, ProviderError> {
        self.counts().sessions += 1;
        let (counts, diarize) = (self.clone(), session.diarize);
        Ok(Box::new(FakeSession { counts, diarize, position: 0, burst: None, events: Vec::new() }))
    }
}

impl FakeSession {
    fn end_burst(&mut self) {
        let Some((k, start)) = self.burst.take() else { return };
        // A word per 350 ms, so a segment without times gets about the burst's length.
        let words = ((self.position - start) / (RATE as u64 * 350 / 1000)).max(1) as usize;
        let text = vec![format!("w{}", start / 16); words].join(" ");
        let (text, speaker) = if self.diarize { (text, Some(format!("v{k}"))) } else { (format!(" {text}"), None) };
        self.events.push(StreamEvent::Segment { text, speaker, start: None, end: None });
    }
}

impl SpeechStream for FakeSession {
    fn push(&mut self, pcm: &[i16]) -> Result<(), ProviderError> {
        let mut counts = self.counts.counts();
        counts.pushes += 1;
        if self.diarize && counts.fail {
            return Err(ProviderError::new(ErrorKind::Network, "The fake stream dropped the connection."));
        }
        drop(counts);
        for frame in pcm.chunks(FRAME) {
            match (self.burst, hidden_speaker(frame)) {
                (Some((now, _)), Some(k)) if now == k => {}
                (_, Some(k)) => {
                    self.end_burst();
                    self.burst = Some((k, self.position));
                }
                (Some(_), None) => self.end_burst(),
                (None, None) => {}
            }
            self.position += frame.len() as u64;
        }
        Ok(())
    }

    fn poll(&mut self, _wait: Duration) -> Result<Vec<StreamEvent>, ProviderError> {
        Ok(std::mem::take(&mut self.events))
    }

    fn end(&mut self) -> Result<(), ProviderError> {
        self.end_burst();
        self.events.push(StreamEvent::Done);
        Ok(())
    }
}

/// Rows in a table of `dir`'s `transcript.db`, read while no pipeline writes it.
fn rows(dir: &MeetingDir, table: &str) -> i64 {
    let conn = Connection::open_with_flags(dir.path().join("transcript.db"), OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0)).unwrap()
}

/// A failed Mistral meeting that a pipeline takes up again at Voice's start opens no stream and writes nothing to its
/// transcript while a diarization of the meeting holds it. Once that ends, the stream transcribes it.
#[test]
fn a_failed_mistral_meeting_streams_nothing_while_a_diarization_holds_it() {
    let tmp = TempDir::new("speakers-mistral-held");
    let (lib, log): (Library, _) = tmp.stores();
    // A stopped recording: a quiet microphone and three voices on the call.
    let pieces = three_voices(2, 1.5);
    let rec = Recording::new(&lib, &[Track::Mic, Track::Call]);
    rec.session(0, 1);
    rec.segment("mic", 1, 0, &voices(&[(seconds(&pieces), None)]));
    rec.segment("call", 1, 0, &voices(&pieces));
    rec.stop(ms(seconds(&pieces)));
    let fake = FakeStream::default();
    let mistral = || PipelineOptions {
        timing: fast(),
        labels: Labels::Off { reason: "stream".into() },
        stream: Some(StreamOptions {
            speech: Arc::new(fake.clone()),
            diarize: true,
            delay_ms: 0,
            language: None,
            context_bias: Vec::new(),
        }),
        speakers: FollowerTiming { stream_speed: 20.0, ..follower_timing() },
        ..PipelineOptions::new(Arc::new(Offline))
    };
    fake.counts().fail = true;
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), mistral());
    assert!(matches!(wait_for_state(&handle, PipelineState::is_final), PipelineState::Failed { .. }));
    handle.shutdown();
    let used = fake.used();
    let sent = events(&log, &rec.id()).len();
    let (stored, emitted) = (rows(&rec.dir, "stream_segments"), rows(&rec.dir, "emitted"));

    fake.counts().fail = false;
    let free = Arc::new(AtomicBool::new(false));
    let retry_hold = {
        let free = free.clone();
        Arc::new(move |_: &str| free.load(Ordering::SeqCst).then(|| Arc::new(()) as Held))
    };
    let handle = Pipeline::start(rec.dir.clone(), log.clone(), PipelineOptions { retry_hold, ..mistral() });
    let state = wait_for_state(&handle, |s| matches!(s, PipelineState::Waiting { .. }));
    assert_eq!(state, PipelineState::Waiting { reason: "Voice is telling the meeting's voices apart.".into() });
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(fake.used(), used, "no stream or audio while held");
    assert_eq!(events(&log, &rec.id()).len(), sent, "nothing sent while held");
    assert_eq!((rows(&rec.dir, "stream_segments"), rows(&rec.dir, "emitted")), (stored, emitted));

    free.store(true, Ordering::SeqCst);
    handle.wake();
    wait_done(&handle);
    handle.shutdown();
    assert!(fake.used().0 > used.0);
    let all = events(&log, &rec.id());
    assert_no_repeats(&all);
    let states: Vec<&str> = of(&all, "meeting.state").iter().map(|e| e["state"].as_str().unwrap()).collect();
    assert_eq!(states, ["recording", "processing", "failed", "processing", "done"]);
}

#[test]
fn the_scorer_passes_the_shared_vectors() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/speaker-score-vectors.json");
    let vectors: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let spans = |list: &Value| serde_json::from_value::<Vec<Span>>(list.clone()).unwrap();
    let cases = vectors["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 5);
    for case in cases {
        let got = accuracy(&spans(&case["passages"]), &spans(&case["reference"]));
        let want = case["accuracy"].as_f64().unwrap();
        assert!((got - want).abs() < 1e-9, "{}: {got} against {want}", case["name"]);
    }
}
