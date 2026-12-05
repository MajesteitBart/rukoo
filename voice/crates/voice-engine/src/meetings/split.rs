//! `speakers.split` and `speakers.diarize` for the bridge (voice/PROTOCOL.md): tells apart the
//! voices on a track of a stopped meeting, the microphone or the call, with the diarizer Settings
//! choose when the command comes: Nemotron on this computer or pyannoteAI's post-meeting jobs
//! ([`super::diarization`]). Switching between them in Settings applies to the next command.
//!
//! A command runs on the bridge's command thread, so it only checks and looks up and answers
//! within milliseconds. pyannoteAI's key, settings and the user's agreement to upload are checked
//! here, before any audio is read. The diarization itself (`voice_meetings::diarize_track`) runs
//! as a job per meeting and track on a `speakers-split` thread in the platform's background mode,
//! and Nemotron's worker runs below normal priority as the follower's does; Rukoo asks again
//! until it is done. Both commands share the jobs: while one runs, either command about that
//! track answers `running`, also with `force`.
//!
//! A finished diarization is stored in the meeting's `transcript.db`, so the same command answers
//! `done` after a restart too and never runs again, unless `speakers.diarize` comes with `force`,
//! which runs it again and replaces the track's speakers. A failure is answered once and the next
//! command starts over, as is a run a quit cut off, which stored nothing. A quit between storing
//! a diarization and sending its events is caught up at the next start ([`SplitService::catch_up`]),
//! and again before the next `done`.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::thread;

use serde_json::Value;
use voice_bridge::{split_reasons, ControlError, EventLog, SplitResult, Track};
use voice_core::speakers::DiarErrorKind;
use voice_core::ErrorKind;
use voice_meetings::{FollowerTiming, MeetingDir, PostDiarizer, SplitError, TrackDiarization};

use super::controller::Controller;

/// The diarizer a command uses: Nemotron, or pyannoteAI's post-meeting jobs.
pub type ResolvedDiarizer = PostDiarizer;

/// Gives the diarizer the Settings saved now choose, or the refusal the bridge answers: see
/// [`super::diarization::post_diarizer`]. Called for every command that starts a run, so a
/// changed provider, key or agreement counts from the next one on.
pub type Diarizers = Arc<dyn Fn() -> Result<ResolvedDiarizer, ControlError> + Send + Sync>;

const NO_MEETING: &str = "There is no meeting with that id.";

/// Which command asked: they share the jobs, and differ in what `done` says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ask {
    /// `speakers.split`: `{ state: "done", voices }`, as before `speakers.diarize` existed.
    Split,
    /// `speakers.diarize`: `done` also names the engine and its model.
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
            },
        }
        .to_value()
    }
}

/// How far a running diarization got, in meeting ms.
#[derive(Default)]
struct Progress {
    at: AtomicU64,
    end: AtomicU64,
}

impl Progress {
    fn answer(&self) -> Value {
        SplitResult::Running {
            at: self.at.load(Ordering::SeqCst),
            end: self.end.load(Ordering::SeqCst),
        }
        .to_value()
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

/// What a new job needs besides its meeting and track.
struct Start {
    dir: MeetingDir,
    diarizer: ResolvedDiarizer,
    end: u64,
    force: bool,
    ask: Ask,
}

/// The diarizations this Voice runs or ran, by meeting and track.
pub struct SplitService {
    controller: Arc<Controller>,
    log: EventLog,
    diarizers: Diarizers,
    timing: FollowerTiming,
    jobs: Mutex<HashMap<(String, Track), Job>>,
    /// Meetings whose transcript newer text from another computer replaces now: no diarization
    /// starts while it does. Changed only while `jobs` is held, so a diarization and a
    /// replacement never begin together.
    replacing: Mutex<HashSet<String>>,
    stopping: Arc<AtomicBool>,
    this: Weak<SplitService>,
}

impl SplitService {
    pub fn new(
        controller: Arc<Controller>,
        log: EventLog,
        diarizers: Diarizers,
    ) -> Arc<SplitService> {
        Arc::new_cyclic(|this| SplitService {
            controller,
            log,
            diarizers,
            timing: FollowerTiming::default(),
            jobs: Mutex::new(HashMap::new()),
            replacing: Mutex::new(HashSet::new()),
            stopping: Arc::new(AtomicBool::new(false)),
            this: this.clone(),
        })
    }

    /// A service whose diarizations never run, for tests of everything else: Nemotron isn't
    /// available.
    pub fn unavailable(controller: Arc<Controller>, log: EventLog) -> Arc<SplitService> {
        SplitService::new(
            controller,
            log,
            Arc::new(|| {
                Err(ControlError::not_available(
                    voice_core::speakers::Unavailable::Platform.to_string(),
                )
                .with_reason(split_reasons::CPU))
            }),
        )
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<(String, Track), Job>> {
        self.jobs.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `speakers.split`: `{ state: "running", at, end }` while the split of the microphone runs,
    /// then `{ state: "done", voices }`.
    pub fn split(&self, id: &str, track: Track) -> Result<Value, ControlError> {
        if track != Track::Mic {
            return Err(ControlError::bad_request(
                "Voice splits only the microphone into voices.",
            ));
        }
        self.ask(id, track, false, Ask::Split)
    }

    /// `speakers.diarize`: `{ state: "running", at, end }` while the track's diarization runs,
    /// then `{ state: "done", voices, engine, model }`. Without `force` a track diarized before
    /// answers its stored result; with it a run starts again, unless one runs now.
    pub fn diarize(&self, id: &str, track: Track, force: bool) -> Result<Value, ControlError> {
        self.ask(id, track, force, Ask::Diarize)
    }

    fn ask(&self, id: &str, track: Track, force: bool, ask: Ask) -> Result<Value, ControlError> {
        let dir = self
            .controller
            .library()
            .dir(id)
            .ok_or_else(|| ControlError::not_found(NO_MEETING))?;
        let key = (id.to_owned(), track);
        if let Some(answer) = self.known(&key, force, ask) {
            return answer;
        }
        self.stopped(id)?;
        if !force {
            // Under the jobs lock, which a replacement takes to begin: newer text from another
            // computer can't replace the transcript while this reads and writes it.
            let mut jobs = self.lock();
            self.not_replacing(id)?;
            // Diarized by this run or an earlier one: the events it still owes go out first.
            if voice_meetings::diarized_track(&dir, track)
                .map_err(|e| split_error(id, track, e))?
                .is_some()
            {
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
        self.start(
            key,
            Start {
                dir,
                diarizer,
                end,
                force,
                ask,
            },
        )
    }

    /// The answer of a job this Voice runs or ran. A failure is answered once. With `force`, a
    /// finished or failed job is forgotten, so a new one starts; a running one still answers.
    fn known(
        &self,
        key: &(String, Track),
        force: bool,
        ask: Ask,
    ) -> Option<Result<Value, ControlError>> {
        let mut jobs = self.lock();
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

    /// `busy` while newer text from another computer replaces the meeting's transcript. Called
    /// with the jobs lock held.
    fn not_replacing(&self, id: &str) -> Result<(), ControlError> {
        if self
            .replacing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains(id)
        {
            return Err(ControlError::busy(
                id,
                "Voice is taking newer text of the meeting from another computer.",
            ));
        }
        Ok(())
    }

    /// `busy` unless the meeting ended and its transcription is `done` or `failed`.
    fn stopped(&self, id: &str) -> Result<(), ControlError> {
        if self.controller.current().is_some_and(|r| r.id == id) {
            return Err(ControlError::busy(id, "The meeting is still recording."));
        }
        let snapshot = self
            .controller
            .library()
            .get(id, &self.log)
            .ok_or_else(|| ControlError::not_found(NO_MEETING))?;
        match snapshot["meeting"]["state"].as_str() {
            Some("done" | "failed") => Ok(()),
            Some("processing") => Err(ControlError::busy(
                id,
                "Voice is still transcribing the meeting.",
            )),
            _ => Err(ControlError::busy(id, "The meeting is still recording.")),
        }
    }

    /// Starts the job on its own thread and answers `running`.
    fn start(&self, key: (String, Track), job: Start) -> Result<Value, ControlError> {
        let progress = Arc::new(Progress::default());
        progress.end.store(job.end, Ordering::SeqCst);
        let local = matches!(job.diarizer, PostDiarizer::Local(_));
        {
            let mut jobs = self.lock();
            // Another connection asked first.
            if let Some(Job::Running { progress, .. }) = jobs.get(&key) {
                return Ok(progress.answer());
            }
            self.not_replacing(&key.0)?;
            jobs.insert(
                key.clone(),
                Job::Running {
                    progress: Arc::clone(&progress),
                    local,
                },
            );
        }
        let this = self.this.clone();
        let end = job.end;
        let running = key.clone();
        let started = thread::Builder::new()
            .name(format!("speakers-split-{}", key.0))
            .spawn(move || run(this, running, job, progress));
        if started.is_err() {
            self.lock().remove(&key);
            return Err(ControlError::failed(
                "Voice couldn't start telling the voices apart.",
            ));
        }
        Ok(SplitResult::Running { at: 0, end }.to_value())
    }

    /// At start, before the bridge serves and before any pipeline runs: sends what the
    /// diarizations an earlier run stored, of either track, still owe Rukoo, as when Voice quit
    /// between storing one and sending its events. A Rukoo that never asks about that meeting
    /// again still gets them. A meeting costs one read of its `transcript.db`, and a diarization
    /// whose events this event log noted as all sent one more of the log; only one that never
    /// finished sending is read in full. No diarizer runs.
    pub fn catch_up(&self) {
        for dir in self.controller.library().dirs() {
            match voice_meetings::catch_up_diarization(&dir, &self.log) {
                Ok(0) => {}
                Ok(sent) => log::info!(
                    "speakers: {}: sent {sent} events of a speaker diarization",
                    dir.id()
                ),
                Err(e) => log::warn!(
                    "speakers: {}: couldn't send a speaker diarization's events: {e}",
                    dir.id()
                ),
            }
        }
    }

    /// Holds diarizations of the meeting off while newer text replaces its transcript. False
    /// while one of it runs: its transcript is being written.
    pub fn begin_replace(&self, meeting: &str) -> bool {
        let jobs = self.lock();
        if jobs
            .iter()
            .any(|((m, _), job)| m == meeting && matches!(job, Job::Running { .. }))
        {
            return false;
        }
        self.replacing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(meeting.to_owned());
        // What this run remembers of the meeting's diarizations came from the old transcript.
        drop(jobs);
        self.lock().retain(|(m, _), _| m != meeting);
        true
    }

    pub fn end_replace(&self, meeting: &str) {
        let _jobs = self.lock();
        self.replacing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(meeting);
    }

    /// Whether Nemotron diarizes a track now, so its model stays. A run with pyannoteAI doesn't
    /// count: it uses no model on this computer.
    pub fn running(&self) -> bool {
        self.lock()
            .values()
            .any(|job| matches!(job, Job::Running { local: true, .. }))
    }

    /// A pyannoteAI run that stopped on settings it couldn't use, as when the user took the
    /// agreement back while the track's file was written: the refusal Settings give now, `key`,
    /// `consent` or `config`, which the next command would answer too. None for any other failure.
    fn refused_now(&self, error: &SplitError) -> Option<ControlError> {
        let SplitError::Cloud(e) = error else {
            return None;
        };
        if !matches!(e.kind, ErrorKind::Auth | ErrorKind::Config) {
            return None;
        }
        (self.diarizers)().err().filter(|refusal| {
            matches!(
                refusal.reason.as_deref(),
                Some(split_reasons::KEY | split_reasons::CONSENT | split_reasons::CONFIG)
            )
        })
    }

    /// Stops the diarizations that run at their next step. They store nothing and start over at
    /// the next command.
    pub fn shutdown(&self) {
        self.stopping.store(true, Ordering::SeqCst);
    }
}

/// A `speakers-split` thread: one diarization, then its answer for the next command.
fn run(service: Weak<SplitService>, key: (String, Track), job: Start, progress: Arc<Progress>) {
    crate::platform::background_thread();
    let Some(this) = service.upgrade() else {
        return;
    };
    let report = |at: u64, end: u64| {
        progress.at.store(at, Ordering::SeqCst);
        progress.end.store(end, Ordering::SeqCst);
    };
    let (id, track) = (&key.0, key.1);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match job.ask {
        // A split stores the epoch of a split, as it always did.
        Ask::Split => voice_meetings::split_microphone_with(
            &job.dir,
            &this.log,
            &job.diarizer,
            &this.timing,
            &this.stopping,
            &report,
        ),
        Ask::Diarize => voice_meetings::diarize_track(
            &job.dir,
            &this.log,
            track,
            &job.diarizer,
            job.force,
            &this.timing,
            &this.stopping,
            &report,
        ),
    }));
    let answer = match result {
        Ok(Ok(stored)) => {
            log::info!(
                "speakers: {id}: the {} has {} voices ({})",
                track_name(track),
                stored.voices,
                job.diarizer.engine_name()
            );
            Some(Job::Done(stored))
        }
        // Cut off by a quit, or the meeting went: nothing was stored, and nothing is answered.
        Ok(Err(SplitError::Stopped)) => None,
        Ok(Err(error)) => {
            log::info!(
                "speakers: {id}: the {} diarization failed: {error}",
                track_name(track)
            );
            let refused = this.refused_now(&error);
            Some(Job::Failed(
                refused.unwrap_or_else(|| split_error(id, track, error)),
            ))
        }
        Err(_) => {
            log::error!(
                "speakers: {id}: the {} diarization panicked",
                track_name(track)
            );
            Some(Job::Failed(ControlError::failed(
                "Voice failed while telling the voices apart.",
            )))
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
    match error {
        SplitError::Stopped => ControlError::not_found(NO_MEETING),
        SplitError::Recording => ControlError::busy(id, "The meeting is still recording."),
        SplitError::NoAudio => ControlError::not_available(format!(
            "The {}'s audio of this meeting is no longer on this computer.",
            track_name(track)
        ))
        .with_reason(split_reasons::AUDIO),
        // A worker that refuses to load can't run here, as Settings would say by now.
        SplitError::Worker(e) => match e.kind {
            DiarErrorKind::Cpu => {
                ControlError::not_available(e.message).with_reason(split_reasons::CPU)
            }
            DiarErrorKind::Runtime => {
                ControlError::not_available(e.message).with_reason(split_reasons::RUNTIME)
            }
            DiarErrorKind::Model => {
                ControlError::not_available(e.message).with_reason(split_reasons::MODEL)
            }
            _ => ControlError::failed(format!("The speaker worker failed: {}", e.message)),
        },
        // pyannoteAI refused the key or the settings: the user changes them in Settings. Anything
        // else, such as the network, a timeout or a failed job, may work when tried again.
        SplitError::Cloud(e) => match e.kind {
            ErrorKind::Auth => {
                ControlError::not_available(e.message).with_reason(split_reasons::KEY)
            }
            ErrorKind::Config => {
                ControlError::not_available(e.message).with_reason(split_reasons::CONFIG)
            }
            _ => ControlError::failed(format!("pyannoteAI's diarization failed: {}", e.message)),
        },
        SplitError::Store(message) => ControlError::failed(message),
    }
}

#[cfg(test)]
mod tests {
    use voice_core::ProviderError;
    use voice_protocol::ErrorCode;

    use super::*;

    #[test]
    fn pyannote_s_refusals_name_what_the_user_changes() {
        let cloud = |error: ProviderError| split_error("m", Track::Call, SplitError::Cloud(error));
        let auth = cloud(ProviderError {
            kind: ErrorKind::Auth,
            message: "pyannoteAI refused the API key.".into(),
        });
        assert_eq!(
            (auth.code, auth.reason.as_deref()),
            (ErrorCode::NotAvailable, Some("key"))
        );
        let config = cloud(ProviderError::config("The endpoint isn't https."));
        assert_eq!(
            (config.code, config.reason.as_deref()),
            (ErrorCode::NotAvailable, Some("config"))
        );
        for kind in [ErrorKind::Network, ErrorKind::Timeout, ErrorKind::Provider] {
            let failed = cloud(ProviderError {
                kind,
                message: "The job failed.".into(),
            });
            assert_eq!(
                (failed.code, failed.reason.as_deref()),
                (ErrorCode::Failed, None)
            );
            assert!(failed.message.contains("The job failed."), "{failed:?}");
        }
        let gone = split_error("m", Track::Call, SplitError::NoAudio);
        assert_eq!(gone.reason.as_deref(), Some("audio"));
        assert!(gone.message.contains("call's audio"), "{gone:?}");
        let mic = split_error("m", Track::Mic, SplitError::NoAudio);
        assert_eq!(
            mic.message,
            "The microphone's audio of this meeting is no longer on this computer."
        );
    }

    #[test]
    fn split_answers_as_before_and_diarize_names_the_engine() {
        let stored = TrackDiarization {
            voices: 3,
            engine: Some("pyannote".into()),
            model: Some("precision-3".into()),
        };
        assert_eq!(
            Ask::Split.done(&stored),
            serde_json::json!({"state": "done", "voices": 3})
        );
        assert_eq!(
            Ask::Diarize.done(&stored),
            serde_json::json!({"state": "done", "voices": 3, "engine": "pyannote", "model": "precision-3"})
        );
        let nemotron = TrackDiarization {
            voices: 2,
            engine: Some("nemotron".into()),
            model: None,
        };
        assert_eq!(
            Ask::Diarize.done(&nemotron),
            serde_json::json!({"state": "done", "voices": 2, "engine": "nemotron"})
        );
    }
}
