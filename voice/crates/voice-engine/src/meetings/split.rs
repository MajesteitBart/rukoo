//! `speakers.split`, `speakers.diarize` and `speakers.status` (voice/PROTOCOL.md): a command only checks and answers
//! on the bridge's thread; the diarization runs as one job per meeting and track on a `speakers-split` thread until
//! stored in `transcript.db`. Every check of the jobs and the change it leads to happen under one lock.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::thread;

use serde_json::Value;
use voice_bridge::{split_reasons, ControlError, EventLog, SplitResult, SplitStage, Track};
use voice_core::speakers::DiarErrorKind;
use voice_core::ErrorKind;
use voice_meetings::{FollowerTiming, MeetingDir, PostDiarizer, SplitError, TrackDiarization};

use super::controller::Controller;
use crate::engine::lock;

/// The diarizer a command uses: Nemotron, or pyannoteAI's post-meeting jobs.
pub type ResolvedDiarizer = PostDiarizer;

/// The diarizer the saved Settings choose, or the bridge's refusal; asked by every command that starts a run.
pub type Diarizers = Arc<dyn Fn() -> Result<ResolvedDiarizer, ControlError> + Send + Sync>;

const NO_MEETING: &str = "There is no meeting with that id.";

/// Which command asked: `done` for `speakers.split` has `voices` only, as before `speakers.diarize` existed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ask {
    Split,
    Diarize,
}

impl Ask {
    fn done(self, stored: &TrackDiarization) -> Value {
        match self {
            Ask::Split => SplitResult::done(stored.voices),
            Ask::Diarize => SplitResult::Done {
                voices: stored.voices,
                engine: stored.engine.clone(),
                model: stored.model.clone(),
                generation: stored.generation,
            },
        }
        .to_value()
    }
}

/// How far a run got: meeting ms of the track for Nemotron, or the stage of pyannoteAI's job with `at` and `end` 0.
struct Progress(Mutex<SplitResult>);

impl Progress {
    fn start(local: bool, end: u64) -> Progress {
        Progress(Mutex::new(if local {
            SplitResult::running(0, end)
        } else {
            SplitResult::staged(SplitStage::Uploading)
        }))
    }

    fn set(&self, at: u64, end: u64, stage: Option<SplitStage>) {
        *lock(&self.0) = SplitResult::Running { at, end, stage };
    }

    fn answer(&self) -> Value {
        lock(&self.0).to_value()
    }
}

enum Job {
    /// `local` while Nemotron's worker runs it, which keeps its model from being removed.
    Running {
        progress: Arc<Progress>,
        local: bool,
    },
    Done(TrackDiarization),
    /// Answered once; the next command starts over.
    Failed(ControlError),
}

type Jobs = HashMap<(String, Track), Job>;

/// The answer of a job this Voice runs or ran; `force` forgets a finished or failed one, but a running one answers.
fn answer_from(jobs: &mut Jobs, key: &(String, Track), force: bool, ask: Ask) -> Option<Result<Value, ControlError>> {
    match jobs.get(key)? {
        Job::Running { progress, .. } => Some(Ok(progress.answer())),
        Job::Done(_) | Job::Failed(_) if force => {
            jobs.remove(key);
            None
        }
        Job::Done(stored) => Some(Ok(ask.done(stored))),
        Job::Failed(_) => match jobs.remove(key) {
            Some(Job::Failed(error)) => Some(Err(error)),
            _ => None,
        },
    }
}

struct Start {
    dir: MeetingDir,
    diarizer: ResolvedDiarizer,
    end: u64,
    force: bool,
    ask: Ask,
}

pub struct SplitService {
    controller: Arc<Controller>,
    log: EventLog,
    diarizers: Diarizers,
    timing: FollowerTiming,
    jobs: Mutex<Jobs>,
    /// Meetings newer text from another computer replaces now, where no diarization starts. Changed under `jobs`.
    replacing: Mutex<HashSet<String>>,
    /// Holds on failed meetings a pipeline transcribes again, or that `meeting.retry` took for one, by meeting
    /// ([`SplitService::hold_retry`]): no diarization starts while one is held. Changed under `jobs`.
    retrying: Mutex<HashMap<String, usize>>,
    stopping: Arc<AtomicBool>,
    this: Weak<SplitService>,
}

impl SplitService {
    pub fn new(controller: Arc<Controller>, log: EventLog, diarizers: Diarizers) -> Arc<SplitService> {
        Arc::new_cyclic(|this| SplitService {
            controller,
            log,
            diarizers,
            timing: FollowerTiming::default(),
            jobs: Mutex::new(HashMap::new()),
            replacing: Mutex::new(HashSet::new()),
            retrying: Mutex::new(HashMap::new()),
            stopping: Arc::new(AtomicBool::new(false)),
            this: this.clone(),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Jobs> {
        lock(&self.jobs)
    }

    /// `speakers.split` of the microphone: `running` (with `stage` for pyannoteAI), then `{ state: "done", voices }`.
    pub fn split(&self, id: &str, track: Track) -> Result<Value, ControlError> {
        if track != Track::Mic {
            return Err(ControlError::bad_request("Voice splits only the microphone into voices."));
        }
        self.ask(id, track, false, Ask::Split)
    }

    /// `speakers.diarize`: `running`, then `done` with `engine`, `model` and `generation` too; `force` runs again.
    pub fn diarize(&self, id: &str, track: Track, force: bool) -> Result<Value, ControlError> {
        self.ask(id, track, force, Ask::Diarize)
    }

    /// `speakers.status`, read only: never starts a run, reads audio or creates a missing `transcript.db`.
    pub fn status(&self, id: &str, track: Track) -> Result<Value, ControlError> {
        let dir = self.controller.library().dir(id).ok_or_else(|| ControlError::not_found(NO_MEETING))?;
        let key = (id.to_owned(), track);
        // One look under the jobs lock, which a run takes to store its result and a replacement to begin.
        let mut jobs = self.lock();
        if let Some(answer) = answer_from(&mut jobs, &key, false, Ask::Diarize) {
            return answer;
        }
        self.not_replacing(id)?;
        if voice_meetings::transcript::stored_diarized(dir.path(), track).is_none() {
            return Ok(SplitResult::None.to_value());
        }
        let stored =
            voice_meetings::send_track_diarization(&dir, &self.log, track).map_err(|e| split_error(id, track, e))?;
        let answer = Ask::Diarize.done(&stored);
        jobs.insert(key, Job::Done(stored));
        Ok(answer)
    }

    fn ask(&self, id: &str, track: Track, force: bool, ask: Ask) -> Result<Value, ControlError> {
        let dir = self.controller.library().dir(id).ok_or_else(|| ControlError::not_found(NO_MEETING))?;
        let key = (id.to_owned(), track);
        if let Some(answer) = answer_from(&mut self.lock(), &key, force, ask) {
            return answer;
        }
        self.stopped(id)?;
        if !force {
            // Under the jobs lock, which a replacement takes to begin.
            let mut jobs = self.lock();
            // Another command may have started a run since, also a forced one: its job answers, and stays.
            if let Some(answer) = answer_from(&mut jobs, &key, false, ask) {
                return answer;
            }
            self.not_replacing(id)?;
            // Diarized before: the events it still owes go out first.
            if voice_meetings::diarized_track(&dir, track).map_err(|e| split_error(id, track, e))?.is_some() {
                let stored = voice_meetings::send_track_diarization(&dir, &self.log, track)
                    .map_err(|e| split_error(id, track, e))?;
                let answer = ask.done(&stored);
                jobs.insert(key, Job::Done(stored));
                return Ok(answer);
            }
        }
        // Settings as they are now, checked before any audio is read.
        let diarizer = (self.diarizers)()?;
        let end = voice_meetings::track_end(&dir, track).map_err(|e| split_error(id, track, e))?;
        if end == 0 {
            return Err(split_error(id, track, SplitError::NoAudio));
        }
        self.start(key, Start { dir, diarizer, end, force, ask })
    }

    /// `busy` while newer text replaces the meeting's transcript. Called with the jobs lock held.
    fn not_replacing(&self, id: &str) -> Result<(), ControlError> {
        if lock(&self.replacing).contains(id) {
            return Err(ControlError::busy(id, "Voice is taking newer text of the meeting from another computer."));
        }
        Ok(())
    }

    /// `busy` while a pipeline transcribes the failed meeting again, or `meeting.retry` holds it for one. Called
    /// with the jobs lock held.
    fn not_retrying(&self, id: &str) -> Result<(), ControlError> {
        if lock(&self.retrying).contains_key(id) {
            return Err(ControlError::busy(id, "Voice is transcribing the meeting again."));
        }
        Ok(())
    }

    /// `busy` unless the meeting ended and its transcription is `done` or `failed`.
    fn stopped(&self, id: &str) -> Result<(), ControlError> {
        if self.controller.current().is_some_and(|r| r.id == id) {
            return Err(ControlError::busy(id, "The meeting is still recording."));
        }
        let snapshot =
            self.controller.library().get(id, &self.log).ok_or_else(|| ControlError::not_found(NO_MEETING))?;
        match snapshot["meeting"]["state"].as_str() {
            Some("done" | "failed") => Ok(()),
            Some("processing") => Err(ControlError::busy(id, "Voice is still transcribing the meeting.")),
            _ => Err(ControlError::busy(id, "The meeting is still recording.")),
        }
    }

    fn start(&self, key: (String, Track), job: Start) -> Result<Value, ControlError> {
        let local = matches!(job.diarizer, PostDiarizer::Local(_));
        let progress = Arc::new(Progress::start(local, job.end));
        {
            let mut jobs = self.lock();
            // Another connection asked first: its run answers; one that finished is the answer without `force`.
            if let Some(answer) = answer_from(&mut jobs, &key, job.force, job.ask) {
                return answer;
            }
            self.not_replacing(&key.0)?;
            // `stopped` read the meeting's state without this lock: a retry may have taken the failed meeting since.
            self.not_retrying(&key.0)?;
            jobs.insert(key.clone(), Job::Running { progress: Arc::clone(&progress), local });
        }
        let (this, running, answer) = (self.this.clone(), key.clone(), progress.answer());
        let started = thread::Builder::new()
            .name(format!("speakers-split-{}", key.0))
            .spawn(move || run(this, running, job, progress));
        if started.is_err() {
            self.lock().remove(&key);
            return Err(ControlError::failed("Voice couldn't start telling the voices apart."));
        }
        Ok(answer)
    }

    /// At start, before the bridge serves: sends what stored diarizations still owe Rukoo, as after a quit.
    pub fn catch_up(&self) {
        for dir in self.controller.library().dirs() {
            match voice_meetings::catch_up_diarization(&dir, &self.log) {
                Ok(0) => {}
                Ok(sent) => log::info!("speakers: {}: sent {sent} events of a speaker diarization", dir.id()),
                Err(e) => log::warn!("speakers: {}: couldn't send a speaker diarization's events: {e}", dir.id()),
            }
        }
    }

    /// Holds diarizations of the meeting off while newer text replaces its transcript. False while one runs.
    pub fn begin_replace(&self, meeting: &str) -> bool {
        let jobs = self.lock();
        if runs_for(&jobs, meeting) {
            return false;
        }
        lock(&self.replacing).insert(meeting.to_owned());
        // What this run remembers of the meeting's diarizations came from the old transcript.
        drop(jobs);
        self.lock().retain(|(m, _), _| m != meeting);
        true
    }

    pub fn end_replace(&self, meeting: &str) {
        let _jobs = self.lock();
        lock(&self.replacing).remove(meeting);
    }

    /// Holds the failed meeting for a pipeline that transcribes it again: no diarization of it starts until the hold
    /// is dropped. `None` while one of it runs, since it writes the transcript until it stored its result, or while
    /// newer text replaces the transcript. Decided under the jobs lock, which a diarization takes to start, so the
    /// two never begin together. Holds add up: `meeting.retry` takes one before it answers and hands it to the
    /// pipeline it starts, and a pipeline takes its own when it takes up a meeting without one.
    pub fn hold_retry(&self, meeting: &str) -> Option<RetryGuard> {
        let jobs = self.lock();
        if runs_for(&jobs, meeting) || self.not_replacing(meeting).is_err() {
            return None;
        }
        *lock(&self.retrying).entry(meeting.to_owned()).or_insert(0) += 1;
        Some(RetryGuard { service: self.this.clone(), meeting: meeting.to_owned() })
    }

    fn release_retry(&self, meeting: &str) {
        let _jobs = self.lock();
        let mut retrying = lock(&self.retrying);
        if let Some(count) = retrying.get_mut(meeting) {
            *count -= 1;
            if *count == 0 {
                retrying.remove(meeting);
            }
        }
    }

    /// Whether Nemotron diarizes a track now, so its model stays; pyannoteAI uses no model here.
    pub fn running(&self) -> bool {
        self.lock().values().any(|job| matches!(job, Job::Running { local: true, .. }))
    }

    /// A pyannoteAI run stopped on settings it couldn't use: the refusal Settings give now, as the next command would.
    fn refused_now(&self, error: &SplitError) -> Option<ControlError> {
        let SplitError::Cloud(e) = error else { return None };
        if !matches!(e.kind, ErrorKind::Auth | ErrorKind::Config) {
            return None;
        }
        let settings = |refusal: &ControlError| {
            matches!(
                refusal.reason.as_deref(),
                Some(split_reasons::KEY | split_reasons::CONSENT | split_reasons::CONFIG)
            )
        };
        (self.diarizers)().err().filter(settings)
    }

    /// Stops the runs at their next step; they store nothing.
    pub fn shutdown(&self) {
        self.stopping.store(true, Ordering::SeqCst);
    }
}

/// Whether a diarization of either track of the meeting runs now: it writes the transcript until it stored its result.
fn runs_for(jobs: &Jobs, meeting: &str) -> bool {
    jobs.iter().any(|((m, _), job)| m == meeting && matches!(job, Job::Running { .. }))
}

/// A hold on a failed meeting a pipeline transcribes again ([`SplitService::hold_retry`]): dropping the last one lets
/// diarizations of the meeting start again.
pub struct RetryGuard {
    service: Weak<SplitService>,
    meeting: String,
}

impl Drop for RetryGuard {
    fn drop(&mut self) {
        if let Some(service) = self.service.upgrade() {
            service.release_retry(&self.meeting);
        }
    }
}

fn run(service: Weak<SplitService>, key: (String, Track), job: Start, progress: Arc<Progress>) {
    crate::platform::background_thread();
    let Some(this) = service.upgrade() else { return };
    let report = |at: u64, end: u64, stage: Option<SplitStage>| progress.set(at, end, stage);
    let (id, track, name) = (&key.0, key.1, track_name(key.1));
    let (log, timing, stopping) = (&this.log, &this.timing, &this.stopping);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match job.ask {
        // A split stores the epoch of a split, as it always did.
        Ask::Split => voice_meetings::split_microphone_with(&job.dir, log, &job.diarizer, timing, stopping, &report),
        Ask::Diarize => {
            voice_meetings::diarize_track(&job.dir, log, track, &job.diarizer, job.force, timing, stopping, &report)
        }
    }));
    let answer = match result {
        Ok(Ok(stored)) => {
            log::info!("speakers: {id}: the {name} has {} voices ({})", stored.voices, job.diarizer.engine_name());
            Some(Job::Done(stored))
        }
        // Cut off by a quit, or the meeting went: nothing was stored, and nothing is answered.
        Ok(Err(SplitError::Stopped)) => None,
        Ok(Err(error)) => {
            log::info!("speakers: {id}: the {name} diarization failed: {error}");
            let refused = this.refused_now(&error);
            Some(Job::Failed(refused.unwrap_or_else(|| split_error(id, track, error))))
        }
        Err(_) => {
            log::error!("speakers: {id}: the {name} diarization panicked");
            Some(Job::Failed(ControlError::failed("Voice failed while telling the voices apart.")))
        }
    };
    let mut jobs = this.lock();
    match answer {
        Some(answer) => jobs.insert(key, answer),
        None => jobs.remove(&key),
    };
}

fn track_name(track: Track) -> &'static str {
    match track {
        Track::Mic => "microphone",
        Track::Call => "call",
    }
}

/// A diarization of `track` of meeting `id` that didn't finish, in the bridge's codes.
fn split_error(id: &str, track: Track, error: SplitError) -> ControlError {
    let unavailable = |message: String, reason: &str| ControlError::not_available(message).with_reason(reason);
    match error {
        SplitError::Stopped => ControlError::not_found(NO_MEETING),
        SplitError::Recording => ControlError::busy(id, "The meeting is still recording."),
        SplitError::NoAudio => unavailable(
            format!("The {}'s audio of this meeting is no longer on this computer.", track_name(track)),
            split_reasons::AUDIO,
        ),
        // A worker that refuses to load can't run here, as Settings would say by now.
        SplitError::Worker(e) => match e.kind {
            DiarErrorKind::Cpu => unavailable(e.message, split_reasons::CPU),
            DiarErrorKind::Runtime => unavailable(e.message, split_reasons::RUNTIME),
            DiarErrorKind::Model => unavailable(e.message, split_reasons::MODEL),
            _ => ControlError::failed(format!("The speaker worker failed: {}", e.message)),
        },
        // pyannoteAI refused the key or the settings, which the user changes in Settings; anything else may work later.
        SplitError::Cloud(e) => match e.kind {
            ErrorKind::Auth => unavailable(e.message, split_reasons::KEY),
            ErrorKind::Config => unavailable(e.message, split_reasons::CONFIG),
            _ => ControlError::failed(format!("pyannoteAI's diarization failed: {}", e.message)),
        },
        SplitError::Store(message) => ControlError::failed(message),
    }
}

#[cfg(test)]
#[rustfmt::skip]
#[path = "../../../../test-support/tempdir.rs"]
mod tempdir;

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Condvar;
    use std::time::{Duration, Instant};

    use serde_json::json;
    use voice_audio::SegmentWriter;
    use voice_core::speakers::pyannote::{BatchDiarizer, BatchStage, RawTurn, STOPPED_MESSAGE};
    use voice_core::ProviderError;
    use voice_meetings::CreateMeeting;
    use voice_protocol::{events, ErrorCode, ScreenMode, StartedBy};

    use super::tempdir::TempDir;
    use super::*;
    use crate::meetings::controller::{ControllerOptions, ControllerTiming};

    /// pyannoteAI's post-meeting job without a network: it counts its runs and waits until the test opens it.
    #[derive(Default)]
    struct Gate {
        runs: AtomicUsize,
        open: Mutex<bool>,
        opened: Condvar,
    }

    impl Gate {
        fn open(&self) {
            *lock(&self.open) = true;
            self.opened.notify_all();
        }
    }

    impl BatchDiarizer for Gate {
        fn model(&self) -> String {
            "precision-3".into()
        }

        fn diarize_wav(
            &self,
            _wav: &Path,
            stop: &AtomicBool,
            progress: &mut dyn FnMut(BatchStage),
        ) -> Result<Vec<RawTurn>, ProviderError> {
            self.runs.fetch_add(1, Ordering::SeqCst);
            progress(BatchStage::Queued);
            let mut open = lock(&self.open);
            while !*open {
                if stop.load(Ordering::SeqCst) {
                    return Err(ProviderError::provider(STOPPED_MESSAGE));
                }
                open = self.opened.wait_timeout(open, Duration::from_millis(10)).unwrap().0;
            }
            Ok(vec![RawTurn { speaker: "SPEAKER_00".into(), start_s: 0.0, end_s: 1.4 }])
        }
    }

    /// A stopped, `done` meeting with only a 3 s call track, and a service whose pyannoteAI jobs wait at `gate`.
    struct Fixture {
        _data: TempDir,
        id: String,
        service: Arc<SplitService>,
        gate: Arc<Gate>,
    }

    impl Fixture {
        fn new(label: &str) -> Fixture {
            let data = TempDir::new(label);
            let options = ControllerOptions {
                data_dir: data.path().to_path_buf(),
                recorder_exe: data.path().join("no-recorder"),
                sources: Vec::new(),
                timing: ControllerTiming::default(),
            };
            let controller = Controller::new(options, |_| {}).unwrap();
            let log = EventLog::open(data.path()).unwrap();
            let dir = controller
                .library()
                .create(&CreateMeeting {
                    title: "Planning".into(),
                    tracks: vec![Track::Call],
                    sources: Default::default(),
                    screen: ScreenMode::Off,
                    started_by: StartedBy::Voice,
                    context: None,
                })
                .unwrap();
            let file = "audio/call/000001.wav";
            std::fs::create_dir_all(dir.path().join("audio/call")).unwrap();
            let mut writer = SegmentWriter::create(&dir.path().join(file)).unwrap();
            let tone: Vec<i16> = (0..48_000).map(|i| if (i / 27) % 2 == 0 { 4000 } else { -4000 }).collect();
            writer.append(&tone).unwrap();
            let samples = writer.close().unwrap();
            let lines = [
                json!({"kind":"session","t":0,"wall":1_793_000_000_000u64,"session":1,"pid":1,"resumed":false,"version":1}),
                json!({"kind":"segment","t":0,"track":"call","seq":1,"file":file}),
                json!({"kind":"segment_end","t":samples / 16,"track":"call","seq":1,"samples":samples}),
                json!({"kind":"stop","t":3000,"wall":1_793_000_003_000u64,"reason":"user"}),
            ];
            std::fs::write(dir.path().join("timeline.jsonl"), lines.map(|l| format!("{l}\n")).concat()).unwrap();
            let id = dir.id().to_string();
            let done = json!({"state": "done", "at": 3000, "endedAt": 1_793_000_003_000u64, "reason": "user"});
            log.append(events::MEETING_STATE, Some(&id), done).unwrap();
            let gate = Arc::new(Gate::default());
            let diarizers: Diarizers = {
                let gate = Arc::clone(&gate);
                Arc::new(move || Ok(PostDiarizer::Cloud(Arc::clone(&gate) as Arc<dyn BatchDiarizer>)))
            };
            Fixture { _data: data, id, service: SplitService::new(controller, log, diarizers), gate }
        }

        fn diarize(&self) -> Result<Value, ControlError> {
            self.service.diarize(&self.id, Track::Call, false)
        }

        fn job_is_running(&self) -> bool {
            matches!(self.service.lock().get(&(self.id.clone(), Track::Call)), Some(Job::Running { .. }))
        }

        fn wait_finished(&self) {
            let deadline = Instant::now() + Duration::from_secs(10);
            while self.job_is_running() {
                assert!(Instant::now() < deadline, "the run didn't finish");
                thread::sleep(Duration::from_millis(5));
            }
        }
    }

    /// A running diarization keeps a retry from taking its meeting, so `meeting.retry` answers `busy` instead of
    /// starting a pipeline that writes the same transcript; another meeting, and the meeting once the run finished,
    /// can be held.
    #[test]
    fn a_running_diarization_refuses_a_retry_hold() {
        let fx = Fixture::new("holds");
        drop(fx.service.hold_retry(&fx.id).expect("nothing runs yet"));
        let running = fx.diarize().unwrap();
        assert!(running["state"] == "running", "{running}");
        assert!(fx.service.hold_retry(&fx.id).is_none());
        assert!(fx.service.hold_retry("m-20000101-000000-0000").is_some());
        fx.gate.open();
        fx.wait_finished();
        assert!(fx.service.hold_retry(&fx.id).is_some());
    }

    /// While a retry holds the meeting no diarization of it starts; holds add up, and once the last is dropped, as
    /// when the retry's pipeline ended, the next command starts one.
    #[test]
    fn a_retry_hold_refuses_diarizations_until_the_last_is_dropped() {
        let fx = Fixture::new("held");
        let (first, second) = (fx.service.hold_retry(&fx.id).unwrap(), fx.service.hold_retry(&fx.id).unwrap());
        let busy = || {
            let refused = fx.diarize().unwrap_err();
            assert_eq!((refused.code, refused.meeting.as_deref()), (ErrorCode::Busy, Some(fx.id.as_str())));
        };
        busy();
        drop(first);
        busy();
        assert!(!fx.job_is_running());
        drop(second);
        fx.gate.open();
        assert!(fx.diarize().unwrap()["state"] == "running");
        fx.wait_finished();
        assert_eq!(fx.gate.runs.load(Ordering::SeqCst), 1);
    }

    /// A diarization whose command checked the meeting's state before a retry took the meeting up checks again as it
    /// starts its job: it answers `busy` and runs nothing.
    #[test]
    fn a_diarization_that_checked_first_yields_to_a_retry_that_took_the_meeting_meanwhile() {
        let fx = Fixture::new("retry-race");
        // The command passed `stopped` and chose its diarizer; then a retry took the meeting up.
        let dir = fx.service.controller.library().dir(&fx.id).unwrap();
        let diarizer = (fx.service.diarizers)().unwrap();
        let held = fx.service.hold_retry(&fx.id).unwrap();
        let job = Start { dir, diarizer, end: 3000, force: false, ask: Ask::Diarize };
        let refused = fx.service.start((fx.id.clone(), Track::Call), job).unwrap_err();
        assert_eq!(refused.code, ErrorCode::Busy, "{}", refused.message);
        assert!(!fx.job_is_running());
        assert!(fx.service.status(&fx.id, Track::Call).unwrap()["state"] == "none");
        // The retry ended: the next command runs.
        drop(held);
        fx.gate.open();
        assert!(fx.diarize().unwrap()["state"] == "running");
        fx.wait_finished();
        assert_eq!(fx.gate.runs.load(Ordering::SeqCst), 1);
    }
}
