//! Speaker labels through the engine, on fakes: who labels a meeting, what Settings says about
//! it, and that Nemotron never hands a meeting to Mistral.
//!
//! No recorder runs. Each meeting is written the way the recorder writes one, stopped, before
//! the engine starts; the engine then transcribes it as a meeting that was cut off.

mod support;

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};
use support::{lock, wait_for, Harness, SpeechHandle};
use voice_audio::SegmentWriter;
use voice_bridge::{EventLog, MeetingControl, Stored};
use voice_core::local::{LocalStatus, Located, ModelError, ModelRegistry, ModelSpec, Progress};
use voice_core::providers::stream::{SpeechStream, StreamSession, StreamingSpeech};
use voice_core::providers::{Activity, ProviderConfig};
use voice_core::speakers::pyannote::{
    BatchDiarizer, BatchStage, BeforeUpload, PyannoteBatch, PyannoteConfig, RawTurn,
    STOPPED_MESSAGE,
};
use voice_core::speakers::{
    DiarError, DiarErrorKind, DiarStream, Diarizer, Probs, RuntimeInfo, RuntimeLocation,
    StreamGeometry, Unavailable,
};
use voice_core::{ProviderError, Rewriter, SpeechToText};
use voice_engine::meetings::PipelineOptions;
use voice_engine::services::Speech;
use voice_meetings::{CreateMeeting, Library};
use voice_protocol::{ScreenMode, StartedBy, Track};

const SECRET: &str = "sk-test-0123456789";
const REALTIME: &str = "voxtral-mini-transcribe-realtime-3";
const COMMIT: &str = "97a15afa5caa9bce5baaa86c1184103877af4101";

// Fakes ---------------------------------------------------------------------------------------

/// A door the fake diarizer's `open` waits at, so a meeting stays "labelling" while a test looks.
#[derive(Default)]
struct Door {
    opened: Mutex<bool>,
    changed: Condvar,
}

impl Door {
    fn close(&self) {
        *lock(&self.opened) = false;
    }

    fn open(&self) {
        *lock(&self.opened) = true;
        self.changed.notify_all();
    }

    fn wait(&self) {
        let mut opened = lock(&self.opened);
        while !*opened {
            opened = self
                .changed
                .wait(opened)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
        }
    }
}

/// Opens the door again when a test ends, also when it fails, so no thread waits forever.
struct OpenOnDrop(Arc<Door>);

impl Drop for OpenOnDrop {
    fn drop(&mut self) {
        self.0.open();
    }
}

/// A diarizer whose streams never open: the runtime refuses, after the door opens.
struct FakeDiarizer {
    door: Arc<Door>,
    opens: Arc<AtomicUsize>,
}

impl Diarizer for FakeDiarizer {
    fn open(&self) -> Result<Box<dyn DiarStream>, DiarError> {
        self.opens.fetch_add(1, Ordering::SeqCst);
        self.door.wait();
        Err(DiarError::new(
            DiarErrorKind::Runtime,
            "The fake runtime doesn't run.",
        ))
    }
}

/// A realtime model that counts connections and accepts none.
struct FakeStream {
    connects: Arc<AtomicUsize>,
}

impl StreamingSpeech for FakeStream {
    fn connect(&self, _session: &StreamSession) -> Result<Box<dyn SpeechStream>, ProviderError> {
        self.connects.fetch_add(1, Ordering::SeqCst);
        Err(ProviderError::provider("The fake stream accepts nothing."))
    }
}

/// Samples per frame of the [`LoudDiarizer`]: 10 ms.
const FRAME: usize = 160;
const LOUD_SPEAKERS: usize = 4;

/// The amplitude of hidden voice `k`: 2000, 3000, ...; quiet is ±50.
fn amplitude(k: usize) -> i16 {
    2000 + 1000 * k as i16
}

/// The microphone made of `(seconds, voice)` pieces: voice `k` is a 296 Hz square wave of
/// [`amplitude`]`(k)`, `None` is quiet.
fn voices(pieces: &[(f64, Option<usize>)]) -> Vec<i16> {
    let mut out = Vec::new();
    for &(seconds, voice) in pieces {
        let n = (seconds * 16_000.0).round() as usize;
        let level = voice.map_or(50, amplitude);
        out.extend((0..n).map(|i| if (i / 27) % 2 == 0 { level } else { -level }));
    }
    out
}

/// The hidden voice who talks most inside `[start, end)` ms of `pieces`.
fn who(pieces: &[(f64, Option<usize>)], start: u64, end: u64) -> Option<usize> {
    let mut at = 0.0;
    let mut best: Option<(u64, usize)> = None;
    for &(seconds, voice) in pieces {
        let (a, b) = (at as u64, (at + seconds * 1000.0) as u64);
        at += seconds * 1000.0;
        let Some(k) = voice else { continue };
        let shared = b.min(end).saturating_sub(a.max(start));
        if shared > 0 && best.is_none_or(|(s, _)| shared > s) {
            best = Some((shared, k));
        }
    }
    best.map(|(_, k)| k)
}

/// What a [`LoudDiarizer`] did, and how its streams fail.
#[derive(Default)]
struct Loud {
    opens: AtomicUsize,
    finishes: AtomicUsize,
    /// This many streams crash at their first push.
    crashes: AtomicUsize,
    /// `open` refuses with this kind.
    refuse: Mutex<Option<DiarErrorKind>>,
}

/// A diarizer that needs no model: each 10 ms frame's voice comes from its loudness, as in
/// voice-meetings' scripted diarizer, and every frame is committed at once.
#[derive(Clone, Default)]
struct LoudDiarizer(Arc<Loud>);

impl Diarizer for LoudDiarizer {
    fn open(&self) -> Result<Box<dyn DiarStream>, DiarError> {
        if let Some(kind) = *lock(&self.0.refuse) {
            return Err(DiarError::new(kind, "The fake runtime refused."));
        }
        self.0.opens.fetch_add(1, Ordering::SeqCst);
        // Takes one planned crash when one is left. A compare-exchange loop rather than
        // fetch_update, which Rust 1.100 deprecates and older toolchains still need.
        let crashes = &self.0.crashes;
        let mut left = crashes.load(Ordering::SeqCst);
        let crash = loop {
            if left == 0 {
                break false;
            }
            match crashes.compare_exchange(left, left - 1, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => break true,
                Err(now) => left = now,
            }
        };
        Ok(Box::new(LoudStream {
            loud: Arc::clone(&self.0),
            crash,
            buffer: Vec::new(),
            frames: 0,
        }))
    }
}

struct LoudStream {
    loud: Arc<Loud>,
    crash: bool,
    buffer: Vec<i16>,
    frames: u64,
}

impl LoudStream {
    fn commit(&mut self, frames: Vec<Vec<i16>>) -> Probs {
        let first = self.frames;
        let mut values = Vec::with_capacity(frames.len() * LOUD_SPEAKERS);
        for frame in &frames {
            let loudest = frame.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0);
            let voice = (loudest >= 1000).then(|| (loudest as usize).saturating_sub(1500) / 1000);
            for s in 0..LOUD_SPEAKERS {
                values.push(if voice == Some(s) { 0.95 } else { 0.02 });
            }
        }
        self.frames += frames.len() as u64;
        Probs {
            first_frame: first,
            frames: frames.len(),
            speakers: LOUD_SPEAKERS,
            values,
        }
    }
}

impl DiarStream for LoudStream {
    fn geometry(&self) -> StreamGeometry {
        StreamGeometry {
            speakers: LOUD_SPEAKERS,
            seconds_per_frame: 0.01,
        }
    }

    fn push(&mut self, pcm: &[i16]) -> Result<Probs, DiarError> {
        if self.crash {
            return Err(DiarError::new(
                DiarErrorKind::Crashed,
                "The fake worker crashed.",
            ));
        }
        self.buffer.extend_from_slice(pcm);
        let whole = self.buffer.len() / FRAME * FRAME;
        let frames = self.buffer.drain(..whole).collect::<Vec<i16>>();
        Ok(self.commit(frames.chunks(FRAME).map(<[i16]>::to_vec).collect()))
    }

    fn finish(&mut self) -> Result<Probs, DiarError> {
        self.loud.finishes.fetch_add(1, Ordering::SeqCst);
        let rest = std::mem::take(&mut self.buffer);
        Ok(self.commit(if rest.is_empty() { vec![] } else { vec![rest] }))
    }
}

/// pyannoteAI's post-meeting jobs without a network: what was asked of them, and a door each job
/// waits at before it answers.
struct Cloud {
    /// The endpoint and model of each job the engine built, one per command that started a run.
    setups: Mutex<Vec<(String, String)>>,
    /// The WAV files uploaded.
    uploads: AtomicUsize,
    door: Arc<Door>,
    /// Where a command waits once its job is built, before the job starts.
    built: Arc<Door>,
    /// When set, jobs are Voice's own pyannoteAI client, with the check the engine hands it, so a
    /// test can run them against a fake API on this computer.
    real: AtomicBool,
}

impl Default for Cloud {
    fn default() -> Cloud {
        let door = Arc::new(Door::default());
        door.open();
        let built = Arc::new(Door::default());
        built.open();
        Cloud {
            setups: Mutex::new(Vec::new()),
            uploads: AtomicUsize::new(0),
            door,
            built,
            real: AtomicBool::new(false),
        }
    }
}

/// One of the [`Cloud`]'s jobs: two voices, the first until 1.4 s and the second from 1.6 s.
struct CloudJob {
    cloud: Arc<Cloud>,
    model: String,
}

impl BatchDiarizer for CloudJob {
    fn model(&self) -> String {
        self.model.clone()
    }

    fn diarize_wav(
        &self,
        wav: &Path,
        stop: &AtomicBool,
        progress: &mut dyn FnMut(BatchStage),
    ) -> Result<Vec<RawTurn>, ProviderError> {
        progress(BatchStage::Uploading);
        assert!(wav.is_file(), "the track is uploaded from a file");
        self.cloud.uploads.fetch_add(1, Ordering::SeqCst);
        self.cloud.door.wait();
        progress(BatchStage::Running);
        if stop.load(Ordering::SeqCst) {
            return Err(ProviderError::provider(STOPPED_MESSAGE));
        }
        let turn = |speaker: &str, start_s: f64, end_s: f64| RawTurn {
            speaker: speaker.into(),
            start_s,
            end_s,
        };
        Ok(vec![
            turn("SPEAKER_00", 0.0, 1.4),
            turn("SPEAKER_01", 1.6, 3.0),
        ])
    }
}

/// The harness's speech, plus Nemotron and Mistral's stream as each test sets them up.
struct Labelling {
    base: SpeechHandle,
    availability: Mutex<Result<RuntimeInfo, Unavailable>>,
    /// `None`: a diarizer is handed out.
    refuse: Mutex<Option<Unavailable>>,
    door: Arc<Door>,
    diarizers: AtomicUsize,
    opens: Arc<AtomicUsize>,
    streams: AtomicUsize,
    connects: Arc<AtomicUsize>,
    /// When set, the diarizer handed out instead of the one whose streams never open.
    loud: Mutex<Option<LoudDiarizer>>,
    cloud: Arc<Cloud>,
}

impl Labelling {
    fn new(base: SpeechHandle) -> Labelling {
        let door = Arc::new(Door::default());
        door.open();
        Labelling {
            base,
            availability: Mutex::new(Err(Unavailable::Platform)),
            refuse: Mutex::new(Some(Unavailable::Platform)),
            door,
            diarizers: AtomicUsize::new(0),
            opens: Arc::new(AtomicUsize::new(0)),
            streams: AtomicUsize::new(0),
            connects: Arc::new(AtomicUsize::new(0)),
            loud: Mutex::new(None),
            cloud: Arc::new(Cloud::default()),
        }
    }

    /// Nemotron can run, and its diarizer hears voices by their loudness.
    fn loud(&self) -> LoudDiarizer {
        self.ready();
        let loud = LoudDiarizer::default();
        *lock(&self.loud) = Some(loud.clone());
        loud
    }

    /// Nemotron can't run here, for this reason, both for Settings and for meetings.
    fn unavailable(&self, why: Unavailable) {
        *lock(&self.availability) = Err(why.clone());
        *lock(&self.refuse) = Some(why);
    }

    /// Nemotron can run, from Voice's own runtime.
    fn ready(&self) {
        *lock(&self.availability) = Ok(RuntimeInfo {
            gpu_dir: None,
            dir: PathBuf::from("nemo_speech"),
            location: RuntimeLocation::Voice,
            commit: COMMIT.into(),
        });
        *lock(&self.refuse) = None;
    }
}

impl Speech for Labelling {
    fn recognizer(&self, cfg: &ProviderConfig) -> Result<Arc<dyn SpeechToText>, ProviderError> {
        self.base.recognizer(cfg)
    }

    fn meeting_recognizer(&self, cfg: &ProviderConfig) -> Result<PipelineOptions, ProviderError> {
        self.base.meeting_recognizer(cfg)
    }

    fn rewriter(&self, cfg: &ProviderConfig) -> Result<Arc<dyn Rewriter>, ProviderError> {
        self.base.rewriter(cfg)
    }

    fn list_models(
        &self,
        activity: Activity,
        cfg: &ProviderConfig,
    ) -> Result<Vec<String>, ProviderError> {
        self.base.list_models(activity, cfg)
    }

    fn local_preload(&self) {
        self.base.local_preload();
    }

    fn local_status(&self) -> LocalStatus {
        self.base.local_status()
    }

    fn local_load(&self, registry: ModelRegistry) -> Result<(), ProviderError> {
        self.base.local_load(registry)
    }

    fn local_configure(&self, registry: ModelRegistry, idle: Duration) {
        self.base.local_configure(registry, idle);
    }

    fn local_unload(&self) {
        self.base.local_unload();
    }

    fn download(
        &self,
        registry: &ModelRegistry,
        spec: &ModelSpec,
        progress: &mut dyn FnMut(Progress),
        cancel: &AtomicBool,
    ) -> Result<Located, ModelError> {
        self.base.download(registry, spec, progress, cancel)
    }

    fn shutdown(&self) {
        self.base.shutdown();
    }

    fn diarizer(&self) -> Result<Arc<dyn Diarizer>, Unavailable> {
        self.diarizers.fetch_add(1, Ordering::SeqCst);
        if let Some(loud) = lock(&self.loud)
            .clone()
            .filter(|_| lock(&self.refuse).is_none())
        {
            return Ok(Arc::new(loud));
        }
        match lock(&self.refuse).clone() {
            Some(why) => Err(why),
            None => Ok(Arc::new(FakeDiarizer {
                door: Arc::clone(&self.door),
                opens: Arc::clone(&self.opens),
            })),
        }
    }

    fn speaker_availability(&self) -> Result<RuntimeInfo, Unavailable> {
        lock(&self.availability).clone()
    }

    fn streaming(&self, _cfg: &ProviderConfig) -> Result<Arc<dyn StreamingSpeech>, ProviderError> {
        self.streams.fetch_add(1, Ordering::SeqCst);
        Ok(Arc::new(FakeStream {
            connects: Arc::clone(&self.connects),
        }))
    }

    fn cloud_batch(
        &self,
        cfg: PyannoteConfig,
        before_upload: BeforeUpload,
    ) -> Arc<dyn BatchDiarizer> {
        lock(&self.cloud.setups).push((cfg.endpoint.clone(), cfg.model.clone()));
        self.cloud.built.wait();
        if self.cloud.real.load(Ordering::SeqCst) {
            return Arc::new(
                PyannoteBatch::new(cfg)
                    .with_before_upload(before_upload)
                    .with_poll_interval(Duration::from_millis(5))
                    .with_max_wait(Duration::from_secs(5)),
            );
        }
        // The fake job asks nothing: `CheckedBatch` asked before handing it the track.
        Arc::new(CloudJob {
            cloud: Arc::clone(&self.cloud),
            model: cfg.model,
        })
    }
}

/// Starts the engine on the harness's fakes with `speech` for speech.
fn start(h: &Harness, speech: &Arc<Labelling>) -> voice_engine::Engine {
    let mut services = h.services();
    services.speech = Arc::clone(speech) as Arc<dyn Speech>;
    voice_engine::start_with(h.options(), h.sink.clone(), services).expect("the engine starts")
}

fn labelling(h: &Harness) -> Arc<Labelling> {
    Arc::new(Labelling::new(SpeechHandle(Arc::clone(&h.speech))))
}

// A recorded meeting --------------------------------------------------------------------------

/// Loud square waves: something for every window to transcribe.
fn tone(seconds: usize) -> Vec<i16> {
    (0..seconds * 16_000)
        .map(|i| if (i / 27) % 2 == 0 { 4000 } else { -4000 })
        .collect()
}

/// A stopped two-track meeting of 3 s, written as the recorder writes one.
fn record_meeting(data: &Path) -> String {
    let library = Library::open(data).unwrap();
    let dir = library
        .create(&CreateMeeting {
            title: "Planning".into(),
            tracks: vec![Track::Mic, Track::Call],
            sources: Default::default(),
            screen: ScreenMode::Off,
            started_by: StartedBy::Voice,
            context: None,
        })
        .unwrap();
    let mut timeline = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.path().join("timeline.jsonl"))
        .unwrap();
    let mut line = |value: Value| {
        timeline.write_all(format!("{value}\n").as_bytes()).unwrap();
    };
    line(
        json!({"kind": "session", "t": 0, "wall": 1_793_000_000_000u64, "session": 1, "pid": 1, "resumed": false, "version": 1}),
    );
    for track in ["mic", "call"] {
        let file = format!("audio/{track}/000001.wav");
        let path = dir.path().join(&file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut writer = SegmentWriter::create(&path).unwrap();
        line(json!({"kind": "segment", "t": 0, "track": track, "seq": 1, "file": file}));
        writer.append(&tone(3)).unwrap();
        let samples = writer.close().unwrap();
        line(
            json!({"kind": "segment_end", "t": samples / 16, "track": track, "seq": 1, "samples": samples}),
        );
    }
    line(json!({"kind": "stop", "t": 3000, "wall": 1_793_000_003_000u64, "reason": "user"}));
    dir.id().to_string()
}

fn events(data: &Path, id: &str) -> Vec<Stored> {
    EventLog::open(data).unwrap().meeting_events(id).unwrap().1
}

fn wait_done(data: &Path, id: &str) -> Vec<Stored> {
    wait_for("meeting.state done", || {
        events(data, id)
            .iter()
            .any(|e| e.event == "meeting.state" && e.data["state"] == "done")
    });
    events(data, id)
}

/// A meeting without speaker labels: You, and the whole call as Speaker 1.
fn assert_one_call_speaker(events: &[Stored]) {
    let speakers: Vec<&Value> = events
        .iter()
        .filter(|e| e.event == "speaker")
        .map(|e| &e.data)
        .collect();
    assert_eq!(
        speakers,
        [
            &json!({"id": "mic", "track": "mic", "label": "You"}),
            &json!({"id": "call-1", "track": "call", "label": "Speaker 1"}),
        ]
    );
    let calls: Vec<&Value> = events
        .iter()
        .filter(|e| e.event == "passage" && e.data["track"] == "call")
        .map(|e| &e.data)
        .collect();
    assert!(!calls.is_empty(), "the call was transcribed");
    for passage in calls {
        assert_eq!(passage["speaker"], "call-1", "{passage}");
    }
}

/// Voice's own copy of the Nemotron model, with the pinned size. Its bytes don't matter here.
fn own_nemotron(data: &Path) -> PathBuf {
    let spec = ModelSpec::nemotron();
    let dir = spec.install_dir(&voice_core::paths::models_dir(data));
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join(&spec.files[0].name);
    fs::File::create(&file)
        .unwrap()
        .set_len(spec.files[0].size)
        .unwrap();
    file
}

// Tests ---------------------------------------------------------------------------------------

#[test]
fn a_processor_nemotron_can_t_use_records_the_call_as_one_speaker() {
    let h = Harness::new("speakers-cpu");
    h.config(json!({}));
    let speech = labelling(&h);
    speech.unavailable(Unavailable::Cpu {
        missing: vec!["bmi2".into()],
    });
    let id = record_meeting(&h.data());
    let engine = start(&h, &speech);
    let state = engine.settings_state();
    assert_eq!(state["speakers"]["engine"], "nemotron");
    assert_eq!(state["speakers"]["ready"], false);
    assert_eq!(state["speakers"]["reason"], "cpu");
    assert_eq!(state["speakers"]["missing"], json!(["bmi2"]));
    assert_eq!(state["speakers"]["runtime"], Value::Null);
    let events = wait_done(&h.data(), &id);
    assert_one_call_speaker(&events);
    assert!(
        speech.diarizers.load(Ordering::SeqCst) >= 1,
        "the meeting asked"
    );
    assert_eq!(speech.opens.load(Ordering::SeqCst), 0);
    assert_eq!(speech.streams.load(Ordering::SeqCst), 0);
    engine.shutdown();
}

#[test]
fn nemotron_that_can_t_run_never_falls_back_to_mistral() {
    let h = Harness::new("speakers-no-fallback");
    // Mistral is set up for dictation, with a key; meetings stay on this computer.
    h.config(json!({
        "audio_provider": "mistral",
        "audio_api_key": SECRET,
        "audio_endpoint": "https://api.mistral.ai/v1/audio/transcriptions",
        "audio_model": "voxtral-mini-latest",
        "meetings_audio_provider": "orukeet",
    }));
    let speech = labelling(&h);
    speech.unavailable(Unavailable::Runtime);
    let id = record_meeting(&h.data());
    let engine = start(&h, &speech);
    assert_eq!(engine.settings_state()["speakers"]["reason"], "runtime");
    let events = wait_done(&h.data(), &id);
    assert_one_call_speaker(&events);
    assert!(speech.diarizers.load(Ordering::SeqCst) >= 1);
    assert_eq!(
        speech.streams.load(Ordering::SeqCst),
        0,
        "no stream was built"
    );
    assert_eq!(
        speech.connects.load(Ordering::SeqCst),
        0,
        "nothing streamed"
    );
    let providers = lock(&h.speech.meeting_providers).clone();
    assert!(
        !providers.is_empty() && providers.iter().all(|p| p == "orukeet"),
        "{providers:?}"
    );
    engine.shutdown();
}

#[test]
fn a_realtime_meeting_waits_for_consent_to_stream() {
    let h = Harness::new("speakers-consent");
    h.config(json!({
        "meetings_audio_provider": "mistral",
        "meetings_audio_api_key": SECRET,
        "meetings_audio_endpoint": "https://api.mistral.ai/v1/audio/transcriptions",
        "meetings_audio_model": REALTIME,
    }));
    let speech = labelling(&h);
    speech.ready();
    let id = record_meeting(&h.data());
    let engine = start(&h, &speech);
    let state = engine.settings_state();
    assert_eq!(state["speakers"]["engine"], "mistral");
    assert_eq!(state["speakers"]["ready"], false);
    assert_eq!(state["speakers"]["reason"], "consent");
    // The meeting got the stream, and its consent check holds everything back.
    wait_for("the meeting's options", || {
        speech.streams.load(Ordering::SeqCst) >= 1
    });
    wait_for("the meeting to begin", || {
        events(&h.data(), &id)
            .iter()
            .any(|e| e.event == "meeting.started")
    });
    thread::sleep(Duration::from_millis(1500));
    assert!(
        !events(&h.data(), &id).iter().any(|e| e.event == "passage"),
        "nothing was transcribed"
    );
    assert!(
        lock(&h.speech.meeting_heard).is_empty(),
        "no window went out"
    );
    assert_eq!(
        speech.connects.load(Ordering::SeqCst),
        0,
        "nothing streamed"
    );
    assert_eq!(
        speech.diarizers.load(Ordering::SeqCst),
        0,
        "Mistral labels these meetings, not Nemotron"
    );
    // Agreeing makes labels ready.
    engine
        .settings_save_provider(json!({
            "target": "meetings", "provider": "mistral",
            "endpoint": "https://api.mistral.ai/v1/audio/transcriptions",
            "model": REALTIME, "apiKey": null, "consent": true
        }))
        .unwrap();
    let state = engine.settings_state();
    assert_eq!(state["speakers"]["ready"], true);
    assert_eq!(state["speakers"]["reason"], Value::Null);
    engine.shutdown();
}

#[test]
fn an_agreement_for_windows_doesn_t_cover_a_stream() {
    let h = Harness::new("speakers-windows-agreement");
    h.config(json!({
        "meetings_audio_provider": "mistral",
        "meetings_audio_api_key": SECRET,
        "meetings_audio_endpoint": "https://api.mistral.ai/v1/audio/transcriptions",
        "meetings_audio_model": REALTIME,
        "meetings_transcription_consent": {"provider": "mistral", "host": "api.mistral.ai"},
    }));
    let speech = labelling(&h);
    speech.ready();
    let id = record_meeting(&h.data());
    let engine = start(&h, &speech);
    let state = engine.settings_state();
    // An agreement from Voice 0.1 or a batch model covers recorded windows only.
    assert_eq!(state["config"]["meetings"]["consent"]["mode"], "windows");
    assert_eq!(state["speakers"]["reason"], "consent");
    let refused = voice_engine::meetings::transcription_allowed(&h.saved_config()).unwrap_err();
    assert!(
        refused.contains("streaming meeting audio to Mistral at api.mistral.ai"),
        "{refused}"
    );
    wait_for("the meeting to begin", || {
        events(&h.data(), &id)
            .iter()
            .any(|e| e.event == "meeting.started")
    });
    thread::sleep(Duration::from_millis(1500));
    assert!(
        !events(&h.data(), &id).iter().any(|e| e.event == "passage"),
        "nothing was transcribed"
    );
    assert_eq!(
        speech.connects.load(Ordering::SeqCst),
        0,
        "nothing streamed"
    );
    // Agreeing to stream stores a stream agreement and makes labels ready.
    engine
        .settings_save_provider(json!({
            "target": "meetings", "provider": "mistral",
            "endpoint": "https://api.mistral.ai/v1/audio/transcriptions",
            "model": REALTIME, "apiKey": null, "consent": true
        }))
        .unwrap();
    let state = engine.settings_state();
    assert_eq!(state["config"]["meetings"]["consent"]["mode"], "stream");
    assert_eq!(state["speakers"]["ready"], true);
    assert!(voice_engine::meetings::transcription_allowed(&h.saved_config()).is_ok());
    engine.shutdown();
}

#[test]
fn the_switch_off_starts_no_worker_for_a_new_meeting() {
    let h = Harness::new("speakers-off");
    h.config(json!({"meetings_live_speakers": false}));
    let speech = labelling(&h);
    speech.ready();
    let id = record_meeting(&h.data());
    let engine = start(&h, &speech);
    let state = engine.settings_state();
    assert_eq!(state["config"]["meetings"]["liveSpeakers"], false);
    assert_eq!(state["speakers"]["ready"], false);
    assert_eq!(state["speakers"]["reason"], "off");
    let events = wait_done(&h.data(), &id);
    assert_one_call_speaker(&events);
    // The diarizer comes along for meetings that started with labels; this one started no
    // worker.
    assert_eq!(speech.opens.load(Ordering::SeqCst), 0);
    assert_eq!(speech.streams.load(Ordering::SeqCst), 0);
    engine.shutdown();
}

#[test]
fn settings_name_the_runtime_nemotron_runs_from() {
    let h = Harness::new("speakers-ready");
    h.config(json!({}));
    let speech = labelling(&h);
    speech.ready();
    let engine = start(&h, &speech);
    let state = engine.settings_state();
    assert_eq!(state["speakers"]["engine"], "nemotron");
    assert_eq!(state["speakers"]["ready"], true);
    assert_eq!(state["speakers"]["localSupported"], true);
    assert_eq!(state["speakers"]["reason"], Value::Null);
    assert_eq!(state["speakers"]["detail"], Value::Null);
    assert_eq!(
        state["speakers"]["runtime"],
        json!({"location": "voice", "commit": "97a15af", "gpu": false})
    );
    // An unsupported CPU still reports localSupported = false even when the live switch is off.
    speech.unavailable(Unavailable::Cpu {
        missing: vec!["bmi2".into()],
    });
    engine
        .settings_set("meetings.liveSpeakers", json!(false))
        .unwrap();
    let off_cpu = h.sink.last_settings();
    assert_eq!(off_cpu["speakers"]["reason"], "off");
    assert_eq!(off_cpu["speakers"]["localSupported"], false);
    engine
        .settings_set("meetings.liveSpeakers", json!(true))
        .unwrap();
    // A worker that failed since Voice started: Settings says so and has the error.
    speech.unavailable(Unavailable::RuntimeFailed {
        detail: "nemo_speech_asr_c.dll couldn't be loaded.".into(),
    });
    engine.settings_set("ui.theme", json!("light")).unwrap();
    let state = h.sink.last_settings();
    assert_eq!(state["speakers"]["reason"], "runtimeFailed");
    assert_eq!(
        state["speakers"]["detail"],
        "nemo_speech_asr_c.dll couldn't be loaded."
    );
    engine.shutdown();
}

#[test]
fn voice_s_own_nemotron_copy_is_removed_when_no_meeting_labels() {
    let h = Harness::new("speakers-remove");
    h.config(json!({}));
    let file = own_nemotron(&h.data());
    let speech = labelling(&h);
    speech.ready();
    let engine = start(&h, &speech);
    let model = engine.settings_state()["models"]["nemotron"].clone();
    assert_eq!(model["stage"], "installed");
    assert_eq!(model["location"], "voice");
    assert_eq!(model["removable"], true);
    engine.settings_model("nemotron", "remove").unwrap();
    assert!(!file.exists());
    assert_eq!(
        engine.settings_state()["models"]["nemotron"]["stage"],
        "missing"
    );
    engine.shutdown();
}

#[test]
fn removing_nemotron_waits_while_a_meeting_labels() {
    let h = Harness::new("speakers-busy");
    h.config(json!({}));
    let file = own_nemotron(&h.data());
    let speech = labelling(&h);
    speech.ready();
    speech.door.close();
    let _id = record_meeting(&h.data());
    let engine = start(&h, &speech);
    // Declared after the engine, so a failing assertion opens the door before the engine's drop
    // waits for the meeting's pipeline to stop.
    let _door = OpenOnDrop(Arc::clone(&speech.door));
    // The meeting's labels start: its stream is opening.
    wait_for("the diarizer to open", || {
        speech.opens.load(Ordering::SeqCst) >= 1
    });
    let refused = engine.settings_model("nemotron", "remove").unwrap_err();
    assert_eq!(refused.code, "busy");
    assert_eq!(
        refused.message,
        "A meeting is labelling speakers with this model."
    );
    assert!(file.exists());
    // The runtime refuses; labels stop for that meeting, and the model can go.
    speech.door.open();
    wait_for("the model to be removable", || {
        engine.settings_model("nemotron", "remove").is_ok()
    });
    assert!(!file.exists());
    engine.shutdown();
}

// Splitting the microphone ---------------------------------------------------------------------

/// A stopped microphone-only meeting of `pieces`, dictated over each `(start, end)` ms.
fn record_microphone(
    data: &Path,
    pieces: &[(f64, Option<usize>)],
    dictation: &[(u64, u64)],
) -> String {
    let library = Library::open(data).unwrap();
    let dir = library
        .create(&CreateMeeting {
            title: "At one microphone".into(),
            tracks: vec![Track::Mic],
            sources: Default::default(),
            screen: ScreenMode::Off,
            started_by: StartedBy::Voice,
            context: None,
        })
        .unwrap();
    let mut timeline = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.path().join("timeline.jsonl"))
        .unwrap();
    let mut line = |value: Value| {
        timeline.write_all(format!("{value}\n").as_bytes()).unwrap();
    };
    line(
        json!({"kind": "session", "t": 0, "wall": 1_793_000_000_000u64, "session": 1, "pid": 1, "resumed": false, "version": 1}),
    );
    let file = "audio/mic/000001.wav";
    let path = dir.path().join(file);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut writer = SegmentWriter::create(&path).unwrap();
    line(json!({"kind": "segment", "t": 0, "track": "mic", "seq": 1, "file": file}));
    writer.append(&voices(pieces)).unwrap();
    let samples = writer.close().unwrap();
    line(
        json!({"kind": "segment_end", "t": samples / 16, "track": "mic", "seq": 1, "samples": samples}),
    );
    for &(start, end) in dictation {
        line(json!({"kind": "dictation", "t": start, "state": "start"}));
        line(json!({"kind": "dictation", "t": end, "state": "end"}));
    }
    line(
        json!({"kind": "stop", "t": samples / 16, "wall": 1_793_000_000_000u64 + samples / 16, "reason": "user"}),
    );
    dir.id().to_string()
}

/// A microphone made of `(seconds, voice)` pieces, and the dictation over it in `(start, end)` ms.
type Microphone = (Vec<(f64, Option<usize>)>, Vec<(u64, u64)>);

/// The user (0) dictates, a second voice (1) talks longest and also speaks, briefly, while the
/// user dictates.
fn two_at_the_microphone() -> Microphone {
    let pieces = vec![
        (0.5, None),
        (3.0, Some(0)), // 0.5-3.5 s, dictated
        (1.0, None),
        (4.0, Some(1)), // 4.5-8.5 s
        (1.0, None),
        (3.0, Some(0)), // 9.5-12.5 s
        (1.0, None),
        (4.0, Some(1)), // 13.5-17.5 s
        (1.0, None),
        (2.0, Some(1)), // 18.5-20.5 s, dictated
        (1.0, None),
    ];
    (pieces, vec![(700, 3_300), (18_700, 20_300)])
}

fn control_of(engine: &voice_engine::Engine) -> Arc<dyn MeetingControl> {
    engine.meeting_control().expect("the bridge runs")
}

/// Sends `speakers.split` until the split is done; returns `voices`.
fn split_until_done(control: &dyn MeetingControl, id: &str) -> u64 {
    let mut voices = None;
    wait_for("the split", || {
        let result = control
            .split_speakers(id, Track::Mic)
            .unwrap_or_else(|e| panic!("the split failed: {e}"));
        match result["state"].as_str() {
            Some("done") => {
                voices = result["voices"].as_u64();
                true
            }
            Some("running") => {
                assert!(result["at"].as_u64().unwrap() <= result["end"].as_u64().unwrap());
                false
            }
            other => panic!("a split is running or done, not {other:?}"),
        }
    });
    voices.expect("voices")
}

/// Sends `speakers.split` until it fails, and returns the error.
fn split_until_it_fails(control: &dyn MeetingControl, id: &str) -> voice_bridge::ControlError {
    let mut failure = None;
    wait_for("the split to fail", || {
        match control.split_speakers(id, Track::Mic) {
            Ok(result) => {
                assert_eq!(result["state"], "running", "{result}");
                false
            }
            Err(e) => {
                failure = Some(e);
                true
            }
        }
    });
    failure.expect("a failure")
}

/// The last revision of each microphone passage: (who spoke most of it, its speaker, dictated).
fn microphone(
    events: &[Stored],
    pieces: &[(f64, Option<usize>)],
) -> Vec<(Option<usize>, String, bool)> {
    let mut last: std::collections::BTreeMap<u64, &Value> = Default::default();
    for e in events
        .iter()
        .filter(|e| e.event == "passage" && e.data["track"] == "mic")
    {
        last.insert(e.data["start"].as_u64().unwrap(), &e.data);
    }
    last.values()
        .map(|p| {
            let (start, end) = (p["start"].as_u64().unwrap(), p["end"].as_u64().unwrap());
            (
                who(pieces, start, end),
                p["speaker"].as_str().unwrap().to_owned(),
                p["dictation"].as_bool().unwrap(),
            )
        })
        .collect()
}

#[test]
fn a_split_runs_then_is_done_and_stays_done_after_a_restart() {
    let h = Harness::new("split-done");
    h.config(json!({}));
    let speech = labelling(&h);
    let loud = speech.loud();
    let (pieces, dictation) = two_at_the_microphone();
    let id = record_microphone(&h.data(), &pieces, &dictation);
    let engine = start(&h, &speech);
    let before = wait_done(&h.data(), &id);
    let control = control_of(&engine);

    // The first command starts the split and answers at once.
    let first = control.split_speakers(&id, Track::Mic).unwrap();
    assert_eq!(first["state"], "running", "{first}");
    assert_eq!(first["end"], 21_500);
    assert_eq!(split_until_done(control.as_ref(), &id), 2);
    assert_eq!(loud.0.opens.load(Ordering::SeqCst), 1);

    // The other voice's passages moved; the user's and every dictated one stayed on `mic`. The
    // user is the voice heard while dictating, though the other one talked longer.
    let after = events(&h.data(), &id);
    let heard = microphone(&after, &pieces);
    assert!(heard.len() >= 5, "{heard:?}");
    for (voice, speaker, dictated) in &heard {
        let expected = if *dictated || *voice == Some(0) {
            "mic"
        } else {
            "mic-2"
        };
        assert_eq!(speaker, expected, "{heard:?}");
    }
    assert!(
        heard.iter().any(|(v, _, d)| *v == Some(1) && *d),
        "a dictated passage of voice 1: {heard:?}"
    );
    assert_eq!(
        heard.iter().filter(|h| h.1 == "mic-2").count(),
        2,
        "{heard:?}"
    );
    let new: Vec<&Stored> = after[before.len()..].iter().collect();
    assert_eq!(new[0].event, "speaker");
    assert_eq!(
        new[0].data,
        json!({"id": "mic-2", "track": "mic", "label": "Microphone 2"})
    );
    assert!(new[1..]
        .iter()
        .all(|e| e.event == "passage" && e.data["revision"] == 2));
    // meeting.get has the voice.
    let snapshot = control.get(&id).unwrap();
    assert!(snapshot["speakers"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["id"] == "mic-2"));

    // Asked again: done with the same voices, without a second split.
    assert_eq!(
        control.split_speakers(&id, Track::Mic).unwrap(),
        json!({"state": "done", "voices": 2})
    );
    engine.shutdown();
    drop(control);
    drop(engine);

    // After a restart the split is still done, at once, and nothing is sent twice.
    let engine = start(&h, &speech);
    let control = control_of(&engine);
    assert_eq!(
        control.split_speakers(&id, Track::Mic).unwrap(),
        json!({"state": "done", "voices": 2})
    );
    assert_eq!(loud.0.opens.load(Ordering::SeqCst), 1, "split once");
    assert_eq!(events(&h.data(), &id).len(), after.len());
    engine.shutdown();
}

/// Voice quit right after it stored a split, before it sent the split's events. The next start
/// sends them before the bridge serves, without a diarizer, so a Rukoo that never asks about the
/// meeting again still gets them; asked, `speakers.split` answers `done` with nothing left to
/// send.
#[test]
fn a_split_whose_events_never_went_out_reaches_rukoo_at_the_next_start() {
    let h = Harness::new("split-owed");
    h.config(json!({}));
    let speech = labelling(&h);
    let loud = speech.loud();
    let (pieces, dictation) = two_at_the_microphone();
    let id = record_microphone(&h.data(), &pieces, &dictation);
    let engine = start(&h, &speech);
    let before = wait_done(&h.data(), &id);
    engine.shutdown();
    drop(engine);

    // The split is stored, and its events went to another log.
    let dir = Library::open(&h.data()).unwrap().dir(&id).unwrap();
    let lost = EventLog::open(&h.dir.join("lost")).unwrap();
    let voices = voice_meetings::split_microphone(
        &dir,
        &lost,
        &loud,
        &voice_meetings::FollowerTiming::default(),
        &AtomicBool::new(false),
        &|_, _| {},
    )
    .unwrap();
    assert_eq!(voices, 2);
    assert_eq!(events(&h.data(), &id).len(), before.len());

    let engine = start(&h, &speech);
    let after = events(&h.data(), &id);
    let new = &after[before.len()..];
    assert!(!new.is_empty(), "nothing was sent at the start");
    assert_eq!(
        new[0].data,
        json!({"id": "mic-2", "track": "mic", "label": "Microphone 2"})
    );
    assert!(new[1..]
        .iter()
        .all(|e| e.event == "passage" && e.data["revision"] == 2));
    let heard = microphone(&after, &pieces);
    assert_eq!(
        heard.iter().filter(|h| h.1 == "mic-2").count(),
        2,
        "{heard:?}"
    );
    let control = control_of(&engine);
    assert_eq!(
        control.split_speakers(&id, Track::Mic).unwrap(),
        json!({"state": "done", "voices": 2})
    );
    assert_eq!(events(&h.data(), &id).len(), after.len());
    assert_eq!(loud.0.opens.load(Ordering::SeqCst), 1, "split once");
    engine.shutdown();
}

#[test]
fn a_split_that_finds_one_voice_sends_nothing() {
    let h = Harness::new("split-one");
    h.config(json!({}));
    let speech = labelling(&h);
    speech.loud();
    let pieces = vec![
        (0.5, None),
        (3.0, Some(0)),
        (1.0, None),
        (3.0, Some(0)),
        (1.0, None),
    ];
    let id = record_microphone(&h.data(), &pieces, &[]);
    let engine = start(&h, &speech);
    let before = wait_done(&h.data(), &id).len();
    let control = control_of(&engine);
    assert_eq!(split_until_done(control.as_ref(), &id), 1);
    assert_eq!(events(&h.data(), &id).len(), before, "nothing was sent");
    engine.shutdown();
}

#[test]
fn a_failed_split_is_answered_once_and_the_next_command_starts_over() {
    let h = Harness::new("split-retry");
    h.config(json!({}));
    let speech = labelling(&h);
    let loud = speech.loud();
    loud.0.crashes.store(1, Ordering::SeqCst);
    let (pieces, dictation) = two_at_the_microphone();
    let id = record_microphone(&h.data(), &pieces, &dictation);
    let engine = start(&h, &speech);
    let before = wait_done(&h.data(), &id).len();
    let control = control_of(&engine);
    assert_eq!(
        control.split_speakers(&id, Track::Mic).unwrap()["state"],
        "running"
    );
    let failure = split_until_it_fails(control.as_ref(), &id);
    assert_eq!(failure.code, voice_protocol::ErrorCode::Failed, "{failure}");
    assert!(failure.message.contains("crashed"), "{failure}");
    assert_eq!(
        events(&h.data(), &id).len(),
        before,
        "the failure sent nothing"
    );
    // The next command starts over, and this stream works.
    assert_eq!(
        control.split_speakers(&id, Track::Mic).unwrap()["state"],
        "running"
    );
    assert_eq!(split_until_done(control.as_ref(), &id), 2);
    assert_eq!(loud.0.opens.load(Ordering::SeqCst), 2);
    engine.shutdown();
}

#[test]
fn a_split_says_why_it_can_t_run_on_this_computer() {
    let h = Harness::new("split-unavailable");
    h.config(json!({}));
    let speech = labelling(&h);
    let (pieces, dictation) = two_at_the_microphone();
    let id = record_microphone(&h.data(), &pieces, &dictation);
    speech.unavailable(Unavailable::Runtime);
    let engine = start(&h, &speech);
    wait_done(&h.data(), &id);
    let control = control_of(&engine);
    let reason = |why: Unavailable| {
        speech.unavailable(why);
        let error = control.split_speakers(&id, Track::Mic).unwrap_err();
        assert_eq!(
            error.code,
            voice_protocol::ErrorCode::NotAvailable,
            "{error}"
        );
        error.reason.expect("a reason")
    };
    let cpu = Unavailable::Cpu {
        missing: vec!["bmi2".into()],
    };
    assert_eq!(reason(cpu), "cpu");
    assert_eq!(reason(Unavailable::Platform), "cpu");
    assert_eq!(reason(Unavailable::Runtime), "runtime");
    let failed = Unavailable::RuntimeFailed {
        detail: "nemo_speech_asr_c.dll couldn't be loaded.".into(),
    };
    assert_eq!(reason(failed), "runtime");
    assert_eq!(reason(Unavailable::Model), "model");
    let damaged = Unavailable::ModelDamaged {
        detail: "The hash doesn't match.".into(),
    };
    assert_eq!(reason(damaged), "model");

    // A worker that refuses the model when it starts says so too.
    let loud = speech.loud();
    *lock(&loud.0.refuse) = Some(DiarErrorKind::Model);
    assert_eq!(
        control.split_speakers(&id, Track::Mic).unwrap()["state"],
        "running"
    );
    let refused = split_until_it_fails(control.as_ref(), &id);
    assert_eq!(
        (refused.code, refused.reason.as_deref()),
        (voice_protocol::ErrorCode::NotAvailable, Some("model"))
    );

    // Retention removed the microphone's audio.
    *lock(&loud.0.refuse) = None;
    let library = Library::open(&h.data()).unwrap();
    fs::remove_dir_all(library.dir(&id).unwrap().audio_dir()).unwrap();
    let gone = control.split_speakers(&id, Track::Mic).unwrap_err();
    assert_eq!(
        (gone.code, gone.reason.as_deref()),
        (voice_protocol::ErrorCode::NotAvailable, Some("audio"))
    );
    assert_eq!(loud.0.opens.load(Ordering::SeqCst), 0);
    let unknown = control
        .split_speakers("m-20000101-000000-0000", Track::Mic)
        .unwrap_err();
    assert_eq!(unknown.code, voice_protocol::ErrorCode::NotFound);
    engine.shutdown();
}

#[test]
fn a_meeting_mistral_transcribes_splits_with_nemotron_once_it_is_done() {
    let h = Harness::new("split-mistral");
    h.config(json!({
        "meetings_audio_provider": "mistral",
        "meetings_audio_api_key": SECRET,
        "meetings_audio_endpoint": "https://api.mistral.ai/v1/audio/transcriptions",
        "meetings_audio_model": REALTIME,
    }));
    let speech = labelling(&h);
    let loud = speech.loud();
    let (pieces, dictation) = two_at_the_microphone();
    let id = record_microphone(&h.data(), &pieces, &dictation);
    let engine = start(&h, &speech);
    // Its transcription waits for consent to stream: the meeting is processing.
    wait_for("the meeting to process", || {
        events(&h.data(), &id)
            .iter()
            .any(|e| e.event == "meeting.state" && e.data["state"] == "processing")
    });
    let control = control_of(&engine);
    let busy = control.split_speakers(&id, Track::Mic).unwrap_err();
    assert_eq!(busy.code, voice_protocol::ErrorCode::Busy);
    assert_eq!(busy.meeting.as_deref(), Some(id.as_str()));
    assert_eq!(loud.0.opens.load(Ordering::SeqCst), 0);

    // Once it is done, Nemotron splits its microphone on this computer; nothing streams.
    EventLog::open(&h.data())
        .unwrap()
        .append(
            "meeting.state",
            Some(&id),
            json!({"state": "done", "at": 21_500, "endedAt": 1_793_000_021_500u64}),
        )
        .unwrap();
    assert_eq!(
        split_until_done(control.as_ref(), &id),
        1,
        "no passage to move yet"
    );
    assert_eq!(loud.0.opens.load(Ordering::SeqCst), 1);
    assert_eq!(loud.0.finishes.load(Ordering::SeqCst), 1);
    assert_eq!(
        speech.connects.load(Ordering::SeqCst),
        0,
        "nothing streamed"
    );
    engine.shutdown();
}

// Diarizing a finished meeting with the diarizer Settings choose --------------------------------

const PYANNOTE_KEY: &str = "pk-test-0123456789";

/// pyannoteAI chosen in `config.json` with a key and an agreement to upload, live labels off.
fn pyannote_config(patch: Value) -> Value {
    let mut config = json!({
        "meetings_live_speakers": false,
        "meetings_diarization_provider": "pyannote",
        "meetings_diarization_api_key": PYANNOTE_KEY,
        "meetings_diarization_endpoint": "https://api.pyannote.ai/v1",
        "meetings_diarization_model": "precision-2",
        "meetings_diarization_consent": {"provider": "pyannote", "host": "api.pyannote.ai", "mode": "batch"},
    });
    for (key, value) in patch.as_object().unwrap() {
        config[key] = value.clone();
    }
    config
}

/// The pyannoteAI form as Settings sends it, with an agreement.
fn pyannote_form(key: Value) -> Value {
    json!({
        "target": "diarization", "provider": "pyannote", "endpoint": "",
        "model": "precision-3", "apiKey": key, "consent": true
    })
}

/// Sends `speakers.diarize` without `force` until the track is done; returns the answer.
fn diarize_until_done(control: &dyn MeetingControl, id: &str, track: Track) -> Value {
    let mut done = Value::Null;
    wait_for("the diarization", || {
        let result = control
            .diarize_speakers(id, track, false)
            .unwrap_or_else(|e| panic!("the diarization failed: {e}"));
        match result["state"].as_str() {
            Some("done") => {
                done = result;
                true
            }
            Some("running") => false,
            other => panic!("a diarization is running or done, not {other:?}"),
        }
    });
    done
}

/// `speakers.diarize`'s refusal reason for the call.
fn refusal(control: &dyn MeetingControl, id: &str) -> String {
    let error = control
        .diarize_speakers(id, Track::Call, false)
        .unwrap_err();
    assert_eq!(
        error.code,
        voice_protocol::ErrorCode::NotAvailable,
        "{error}"
    );
    error.reason.expect("a reason")
}

#[test]
fn pyannote_diarizes_a_finished_call_and_both_commands_share_its_job() {
    let h = Harness::new("diarize-pyannote");
    h.config(pyannote_config(json!({})));
    let file = own_nemotron(&h.data());
    let speech = labelling(&h);
    speech.ready();
    let id = record_meeting(&h.data());
    let engine = start(&h, &speech);
    let _door = OpenOnDrop(Arc::clone(&speech.cloud.door));
    wait_done(&h.data(), &id);
    let control = control_of(&engine);

    speech.cloud.door.close();
    // pyannoteAI can't say how far it got: `running` names its stage, with `at` and `end` 0, and
    // never looks nearly done while the track uploads or the job waits.
    let uploading = json!({"state": "running", "at": 0, "end": 0, "stage": "uploading"});
    let first = control.diarize_speakers(&id, Track::Call, false).unwrap();
    assert_eq!(first, uploading);
    wait_for("the upload", || {
        speech.cloud.uploads.load(Ordering::SeqCst) == 1
    });
    // While it runs, every command about the call answers `running`, also with `force`.
    for force in [false, true] {
        assert_eq!(
            control.diarize_speakers(&id, Track::Call, force).unwrap(),
            uploading
        );
    }
    assert_eq!(lock(&speech.cloud.setups).len(), 1, "one job");
    // pyannoteAI uses no model here: Nemotron's can go meanwhile.
    engine.settings_model("nemotron", "remove").unwrap();
    assert!(!file.exists());

    speech.cloud.door.open();
    let done = diarize_until_done(control.as_ref(), &id, Track::Call);
    assert_eq!(done["engine"], "pyannote");
    assert_eq!(done["model"], "precision-2");
    assert!(done["voices"].as_u64().unwrap() >= 1, "{done}");
    assert_eq!(
        lock(&speech.cloud.setups).clone(),
        [(
            "https://api.pyannote.ai/v1".to_string(),
            "precision-2".to_string()
        )]
    );
    // Nemotron never stood in.
    assert_eq!(speech.opens.load(Ordering::SeqCst), 0);

    // Asked again: the stored answer, without another upload. With `force`, a new run.
    assert_eq!(
        control.diarize_speakers(&id, Track::Call, false).unwrap(),
        done
    );
    assert_eq!(speech.cloud.uploads.load(Ordering::SeqCst), 1);
    assert_eq!(
        control.diarize_speakers(&id, Track::Call, true).unwrap()["state"],
        "running"
    );
    let again = diarize_until_done(control.as_ref(), &id, Track::Call);
    assert_eq!(again["engine"], "pyannote");
    assert_eq!(speech.cloud.uploads.load(Ordering::SeqCst), 2);
    assert_eq!(lock(&speech.cloud.setups).len(), 2);
    engine.shutdown();
}

#[test]
fn pyannote_refuses_before_any_audio_goes_out() {
    let h = Harness::new("diarize-refused");
    // An endpoint edited by hand that Voice can't use: plain http to another computer.
    h.config(pyannote_config(json!({
        "meetings_diarization_endpoint": "http://api.pyannote.ai/v1",
        "meetings_diarization_consent": null,
    })));
    let speech = labelling(&h);
    speech.ready();
    let id = record_meeting(&h.data());
    let engine = start(&h, &speech);
    wait_done(&h.data(), &id);
    let control = control_of(&engine);
    assert_eq!(refusal(control.as_ref(), &id), "config");
    // `speakers.split` asks the same diarizer.
    let split = control.split_speakers(&id, Track::Mic).unwrap_err();
    assert_eq!(split.reason.as_deref(), Some("config"));

    // A usable endpoint, the key kept for its host, but nothing agreed to.
    engine
        .settings_save_provider(json!({
            "target": "diarization", "provider": "pyannote", "endpoint": "",
            "model": "precision-2", "apiKey": null, "consent": false
        }))
        .unwrap();
    assert_eq!(h.saved_config().meetings_diarization_api_key, PYANNOTE_KEY);
    assert_eq!(refusal(control.as_ref(), &id), "consent");
    // Agreed, then the key removed.
    engine
        .settings_save_provider(pyannote_form(Value::Null))
        .unwrap();
    engine.settings_remove_key("diarization").unwrap();
    assert_eq!(refusal(control.as_ref(), &id), "key");
    assert!(lock(&speech.cloud.setups).is_empty(), "no job was built");
    assert_eq!(
        speech.cloud.uploads.load(Ordering::SeqCst),
        0,
        "nothing went out"
    );

    // With a key and the agreement it runs.
    engine
        .settings_save_provider(pyannote_form(json!(PYANNOTE_KEY)))
        .unwrap();
    let done = diarize_until_done(control.as_ref(), &id, Track::Call);
    assert_eq!(done["model"], "precision-3");
    assert_eq!(speech.cloud.uploads.load(Ordering::SeqCst), 1);
    engine.shutdown();
}

#[test]
fn an_agreement_taken_back_before_the_upload_keeps_the_audio_here() {
    let h = Harness::new("diarize-revoked");
    h.config(pyannote_config(json!({})));
    let speech = labelling(&h);
    speech.ready();
    let id = record_meeting(&h.data());
    let engine = start(&h, &speech);
    let _built = OpenOnDrop(Arc::clone(&speech.cloud.built));
    wait_done(&h.data(), &id);
    let control = control_of(&engine);

    // The command passes every check and builds its job. Before the track goes out, the user
    // takes the agreement back.
    speech.cloud.built.close();
    let asking = {
        let control = Arc::clone(&control);
        let id = id.clone();
        thread::spawn(move || control.diarize_speakers(&id, Track::Call, false))
    };
    wait_for("the job to be built", || {
        lock(&speech.cloud.setups).len() == 1
    });
    engine
        .settings_save_provider(json!({
            "target": "diarization", "provider": "pyannote", "endpoint": "",
            "model": "precision-2", "apiKey": null, "consent": false
        }))
        .unwrap();
    speech.cloud.built.open();
    assert_eq!(asking.join().unwrap().unwrap()["state"], "running");

    // The run ends before the upload, and answers what Settings say now: the agreement.
    let mut refused = None;
    wait_for("the run to end", || {
        match control.diarize_speakers(&id, Track::Call, false) {
            Ok(answer) => {
                assert_eq!(answer["state"], "running", "{answer}");
                false
            }
            Err(error) => {
                refused = Some(error);
                true
            }
        }
    });
    let refused = refused.unwrap();
    assert_eq!(
        (refused.code, refused.reason.as_deref()),
        (voice_protocol::ErrorCode::NotAvailable, Some("consent")),
        "{refused}"
    );
    assert_eq!(
        speech.cloud.uploads.load(Ordering::SeqCst),
        0,
        "nothing went out"
    );
    let dir = Library::open(&h.data()).unwrap().dir(&id).unwrap();
    assert!(
        !dir.audio_dir().join("diarize-call.wav").exists(),
        "the track's file is gone"
    );
    engine.shutdown();
}

/// pyannoteAI's API on this computer: `POST /v1/media/input` waits until the test lets it answer
/// with an upload address on this fake, and every request's method and path is recorded.
struct InFlightApi {
    port: u16,
    seen: Arc<Mutex<Vec<String>>>,
    asked: mpsc::Receiver<()>,
    release: mpsc::Sender<()>,
}

impl InFlightApi {
    fn start() -> InFlightApi {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (arrived, asked) = mpsc::channel();
        let (release, go) = mpsc::channel::<()>();
        let (arrived, go) = (Arc::new(Mutex::new(arrived)), Arc::new(Mutex::new(go)));
        let recorded = Arc::clone(&seen);
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                let (seen, arrived, go) =
                    (Arc::clone(&recorded), Arc::clone(&arrived), Arc::clone(&go));
                thread::spawn(move || {
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 {
                        return;
                    }
                    let mut length = 0;
                    loop {
                        let mut header = String::new();
                        reader.read_line(&mut header).unwrap();
                        let header = header.trim_end().to_ascii_lowercase();
                        if header.is_empty() {
                            break;
                        }
                        if let Some(value) = header.strip_prefix("content-length:") {
                            length = value.trim().parse().unwrap();
                        }
                    }
                    let mut body = vec![0; length];
                    let _ = reader.read_exact(&mut body);
                    let mut words = line.split_whitespace();
                    let method = words.next().unwrap_or_default();
                    let path = words
                        .next()
                        .unwrap_or_default()
                        .split('?')
                        .next()
                        .unwrap_or_default();
                    lock(&seen).push(format!("{method} {path}"));
                    let reply = match (method, path) {
                        ("POST", "/v1/media/input") => {
                            let _ = lock(&arrived).send(());
                            let _ = lock(&go).recv_timeout(Duration::from_secs(30));
                            json!({ "url": format!("http://127.0.0.1:{port}/storage/call.wav?X-Amz-Signature=sig-abcdef123456") })
                        }
                        ("POST", "/v1/diarize") => json!({ "jobId": "job-1" }),
                        _ => json!({ "status": "failed" }),
                    }
                    .to_string();
                    let mut stream = stream;
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                        reply.len()
                    );
                });
            }
        });
        InFlightApi {
            port,
            seen,
            asked,
            release,
        }
    }

    fn endpoint(&self) -> String {
        format!("http://127.0.0.1:{}/v1", self.port)
    }

    fn seen(&self) -> Vec<String> {
        lock(&self.seen).clone()
    }
}

/// The user chooses another provider while pyannoteAI hands out the upload address: Voice's own
/// client asks the engine's check again before the upload, and the storage never hears from it.
#[test]
fn another_provider_chosen_while_the_upload_address_comes_keeps_the_audio_here() {
    let h = Harness::new("diarize-switched-in-flight");
    let api = InFlightApi::start();
    // pyannoteAI on this computer needs no agreement: only the provider and its host count.
    h.config(pyannote_config(json!({
        "meetings_diarization_endpoint": api.endpoint(),
        "meetings_diarization_consent": null,
    })));
    let speech = labelling(&h);
    speech.ready();
    speech.cloud.real.store(true, Ordering::SeqCst);
    let id = record_meeting(&h.data());
    let engine = start(&h, &speech);
    wait_done(&h.data(), &id);
    let control = control_of(&engine);

    let first = control
        .diarize_speakers(&id, Track::Call, false)
        .expect("the run starts");
    assert_eq!(
        first,
        json!({"state": "running", "at": 0, "end": 0, "stage": "uploading"})
    );
    api.asked
        .recv_timeout(Duration::from_secs(30))
        .expect("the job asks for an upload address");
    engine
        .settings_save_provider(json!({
            "target": "diarization", "provider": "nemotron", "apiKey": null, "consent": null
        }))
        .unwrap();
    api.release.send(()).unwrap();

    let mut refused = None;
    wait_for("the run to end", || {
        match control.diarize_speakers(&id, Track::Call, false) {
            Ok(answer) => {
                assert_eq!(answer["state"], "running", "{answer}");
                assert_eq!((&answer["at"], &answer["end"]), (&json!(0), &json!(0)));
                false
            }
            Err(error) => {
                refused = Some(error);
                true
            }
        }
    });
    let refused = refused.unwrap();
    assert_eq!(
        (refused.code, refused.reason.as_deref()),
        (voice_protocol::ErrorCode::NotAvailable, Some("config")),
        "{refused}"
    );
    assert!(
        refused.message.contains("no longer uses pyannoteAI"),
        "{refused}"
    );
    assert_eq!(api.seen(), ["POST /v1/media/input"], "no upload and no job");
    let dir = Library::open(&h.data()).unwrap().dir(&id).unwrap();
    assert!(!dir.audio_dir().join("diarize-call.wav").exists());
    engine.shutdown();
}

#[test]
fn the_diarizer_settings_choose_applies_from_the_next_command() {
    let h = Harness::new("diarize-switch");
    h.config(json!({}));
    let speech = labelling(&h);
    let loud = speech.loud();
    let (pieces, dictation) = two_at_the_microphone();
    let id = record_microphone(&h.data(), &pieces, &dictation);
    let engine = start(&h, &speech);
    wait_done(&h.data(), &id);
    let control = control_of(&engine);

    // Nemotron splits the microphone; `speakers.diarize` then answers what was stored, and
    // names the engine, which `speakers.split` never does.
    assert_eq!(split_until_done(control.as_ref(), &id), 2);
    assert_eq!(
        control.diarize_speakers(&id, Track::Mic, false).unwrap(),
        json!({"state": "done", "voices": 2, "engine": "nemotron", "generation": 1})
    );
    // `speakers.status` reads the same stored result without running anything.
    assert_eq!(
        control.speakers_status(&id, Track::Mic).unwrap(),
        json!({"state": "done", "voices": 2, "engine": "nemotron", "generation": 1})
    );
    assert_eq!(loud.0.opens.load(Ordering::SeqCst), 1);

    // pyannoteAI chosen: the next forced run is its job.
    engine
        .settings_save_provider(pyannote_form(json!(PYANNOTE_KEY)))
        .unwrap();
    assert_eq!(
        control.diarize_speakers(&id, Track::Mic, true).unwrap()["state"],
        "running"
    );
    let done = diarize_until_done(control.as_ref(), &id, Track::Mic);
    assert_eq!(done["engine"], "pyannote");
    assert_eq!(done["model"], "precision-3");
    assert_eq!(done["generation"], 2);
    assert_eq!(speech.cloud.uploads.load(Ordering::SeqCst), 1);
    assert_eq!(
        loud.0.opens.load(Ordering::SeqCst),
        1,
        "Nemotron stayed idle"
    );
    // `speakers.split` answers the stored result as it always did.
    let split = control.split_speakers(&id, Track::Mic).unwrap();
    assert_eq!(split.as_object().unwrap().len(), 2, "{split}");
    assert_eq!(split["state"], "done");

    // Back to Nemotron.
    engine
        .settings_save_provider(json!({
            "target": "diarization", "provider": "nemotron", "endpoint": "", "model": "",
            "apiKey": "", "consent": false
        }))
        .unwrap();
    assert_eq!(
        control.diarize_speakers(&id, Track::Mic, true).unwrap()["state"],
        "running"
    );
    let done = diarize_until_done(control.as_ref(), &id, Track::Mic);
    // The third stored diarization of the microphone: the split, pyannoteAI's, this one.
    assert_eq!(
        done,
        json!({"state": "done", "voices": 2, "engine": "nemotron", "generation": 3})
    );
    assert_eq!(loud.0.opens.load(Ordering::SeqCst), 2);
    assert_eq!(speech.cloud.uploads.load(Ordering::SeqCst), 1);
    engine.shutdown();
}
