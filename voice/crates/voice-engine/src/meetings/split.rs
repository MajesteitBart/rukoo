//! `speakers.split`, `speakers.diarize` and `speakers.status` for the bridge (voice/PROTOCOL.md):
//! tells apart the voices on a track of a stopped meeting, the microphone or the call, with the
//! diarizer Settings choose when the command comes: Nemotron on this computer or pyannoteAI's
//! post-meeting jobs ([`super::diarization`]). Switching between them in Settings applies to the
//! next command.
//! `speakers.status` only reads: a Rukoo that connects again, also to a Voice that restarted and
//! lost its jobs, learns how a track stands without starting a run or uploading audio.
//!
//! A command runs on the bridge's command thread, so it only checks and looks up and answers
//! within milliseconds. pyannoteAI's key, settings and the user's agreement to upload are checked
//! here, before any audio is read. The diarization itself (`voice_meetings::diarize_track`) runs
//! as a job per meeting and track on a `speakers-split` thread in the platform's background mode,
//! and Nemotron's worker runs below normal priority as the follower's does; Rukoo asks again
//! until it is done. Both commands share the jobs: while one runs, either command about that
//! track answers `running`, also with `force`. Nemotron's `running` says how far it heard the
//! track; pyannoteAI can't say how far its job got, so its `running` names the job's stage with
//! `at` and `end` 0. Every check of the jobs and the change it leads to happen under one lock, so
//! a command never answers or stores a stale result while another command's run goes on.
//!
//! A finished diarization is stored in the meeting's `transcript.db`, so the same command answers
//! `done` after a restart too and never runs again, unless `speakers.diarize` comes with `force`,
//! which runs it again and replaces the track's speakers. A failure is answered once and the next
//! command starts over, as is a run a quit cut off, which stored nothing. A quit between storing
//! a diarization and sending its events is caught up at the next start ([`SplitService::catch_up`]),
//! and again before the next `done`.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::thread;

use serde_json::Value;
use voice_bridge::{split_reasons, ControlError, EventLog, SplitResult, SplitStage, Track};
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
    /// `speakers.diarize` and `speakers.status`: `done` also names the engine, its model and the
    /// stored result's generation.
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

/// How far a running diarization got: meeting ms of the track for Nemotron, or the stage of
/// pyannoteAI's job, with `at` and `end` 0, as its `running` answers it.
struct Progress(Mutex<SplitResult>);

impl Progress {
    /// Nemotron starts at 0 of the track's `end`; pyannoteAI starts uploading.
    fn start(local: bool, end: u64) -> Progress {
        Progress(Mutex::new(if local {
            SplitResult::running(0, end)
        } else {
            SplitResult::staged(SplitStage::Uploading)
        }))
    }

    fn set(&self, at: u64, end: u64, stage: Option<SplitStage>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) =
            SplitResult::Running { at, end, stage };
    }

    fn answer(&self) -> Value {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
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

type Jobs = HashMap<(String, Track), Job>;

/// The answer of a job this Voice runs or ran, read and changed under the jobs lock. A failure
/// is answered once. With `force`, a finished or failed job is forgotten, so a new one starts; a
/// running one still answers.
fn answer_from(
    jobs: &mut Jobs,
    key: &(String, Track),
    force: bool,
    ask: Ask,
) -> Option<Result<Value, ControlError>> {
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
    jobs: Mutex<Jobs>,
    /// Meetings whose transcript newer text from another computer replaces now: no diarization
    /// starts while it does. Changed only while `jobs` is held, so a diarization and a
    /// replacement never begin together.
    replacing: Mutex<HashSet<String>>,
    /// The holds on failed meetings that a pipeline transcribes again, or that `meeting.retry`
    /// took for one, by meeting ([`SplitService::hold_retry`]): no diarization starts while one
    /// is held. Changed only while `jobs` is held, as `replacing`.
    retrying: Mutex<HashMap<String, usize>>,
    stopping: Arc<AtomicBool>,
    this: Weak<SplitService>,
    /// What tests run at a point of a command, to stage another command there.
    #[cfg(test)]
    hooks: Mutex<tests::Hooks>,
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
            retrying: Mutex::new(HashMap::new()),
            stopping: Arc::new(AtomicBool::new(false)),
            this: this.clone(),
            #[cfg(test)]
            hooks: Mutex::new(tests::Hooks::default()),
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

    fn lock(&self) -> MutexGuard<'_, Jobs> {
        self.jobs.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `speakers.split`: `{ state: "running", at, end }` while the split of the microphone runs,
    /// with `stage` for pyannoteAI, then `{ state: "done", voices }`.
    pub fn split(&self, id: &str, track: Track) -> Result<Value, ControlError> {
        if track != Track::Mic {
            return Err(ControlError::bad_request(
                "Voice splits only the microphone into voices.",
            ));
        }
        self.ask(id, track, false, Ask::Split)
    }

    /// `speakers.diarize`: `{ state: "running", at, end }` while the track's diarization runs,
    /// with `stage` for pyannoteAI, then `{ state: "done", voices, engine, model, generation }`.
    /// Without `force` a track diarized before answers its stored result; with it a run starts
    /// again, unless one runs now.
    pub fn diarize(&self, id: &str, track: Track, force: bool) -> Result<Value, ControlError> {
        self.ask(id, track, force, Ask::Diarize)
    }

    /// `speakers.status`: how the track's diarization stands, read only. `running` while a run
    /// of either command goes on, the `done` of `speakers.diarize` once one is stored, after the
    /// events it still owes went out, and `{ state: "none" }` otherwise. A run that failed answers
    /// its error once, as `speakers.diarize` would. It never chooses a diarizer, starts a run or
    /// reads audio, and doesn't create a `transcript.db` the meeting lacks. Unlike the other two
    /// it answers for a meeting that records or processes too: nothing is stored for it then.
    pub fn status(&self, id: &str, track: Track) -> Result<Value, ControlError> {
        let dir = self
            .controller
            .library()
            .dir(id)
            .ok_or_else(|| ControlError::not_found(NO_MEETING))?;
        let key = (id.to_owned(), track);
        // One look under the jobs lock, which a run takes to store its result and a replacement
        // to begin: the answer is never a run's stale state or a transcript half replaced.
        let mut jobs = self.lock();
        if let Some(answer) = answer_from(&mut jobs, &key, false, Ask::Diarize) {
            return answer;
        }
        self.not_replacing(id)?;
        // Read without creating the file: a meeting never diarized stays as it was.
        if voice_meetings::transcript::stored_diarized(dir.path(), track).is_none() {
            return Ok(SplitResult::None.to_value());
        }
        let stored = voice_meetings::send_track_diarization(&dir, &self.log, track)
            .map_err(|e| split_error(id, track, e))?;
        let answer = Ask::Diarize.done(&stored);
        jobs.insert(key, Job::Done(stored));
        Ok(answer)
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
        #[cfg(test)]
        self.hook(|hooks| hooks.after_known.take());
        self.stopped(id)?;
        if !force {
            // Under the jobs lock, which a replacement takes to begin: newer text from another
            // computer can't replace the transcript while this reads and writes it.
            let mut jobs = self.lock();
            // Another command may have started a run since `known` looked, also a forced one
            // that replaces the stored result: its job answers, and stays.
            if let Some(answer) = answer_from(&mut jobs, &key, false, ask) {
                return answer;
            }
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
        #[cfg(test)]
        self.hook(|hooks| hooks.before_start.take());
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

    /// The answer of a job this Voice runs or ran: see [`answer_from`].
    fn known(
        &self,
        key: &(String, Track),
        force: bool,
        ask: Ask,
    ) -> Option<Result<Value, ControlError>> {
        answer_from(&mut self.lock(), key, force, ask)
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

    /// `busy` while a pipeline transcribes the failed meeting again, or `meeting.retry` holds it
    /// for one. Called with the jobs lock held.
    fn not_retrying(&self, id: &str) -> Result<(), ControlError> {
        if self.retrying().contains_key(id) {
            return Err(ControlError::busy(
                id,
                "Voice is transcribing the meeting again.",
            ));
        }
        Ok(())
    }

    fn retrying(&self) -> MutexGuard<'_, HashMap<String, usize>> {
        self.retrying.lock().unwrap_or_else(PoisonError::into_inner)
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
        let local = matches!(job.diarizer, PostDiarizer::Local(_));
        let progress = Arc::new(Progress::start(local, job.end));
        {
            let mut jobs = self.lock();
            // Another connection asked first: its run answers. One that finished meanwhile is
            // the answer without `force`; a forced command starts over.
            if let Some(answer) = answer_from(&mut jobs, &key, job.force, job.ask) {
                return answer;
            }
            self.not_replacing(&key.0)?;
            // `stopped` read the meeting's state without this lock: a retry may have taken the
            // failed meeting up since.
            self.not_retrying(&key.0)?;
            jobs.insert(
                key.clone(),
                Job::Running {
                    progress: Arc::clone(&progress),
                    local,
                },
            );
        }
        let this = self.this.clone();
        let running = key.clone();
        let answer = progress.answer();
        let started = thread::Builder::new()
            .name(format!("speakers-split-{}", key.0))
            .spawn(move || run(this, running, job, progress));
        if started.is_err() {
            self.lock().remove(&key);
            return Err(ControlError::failed(
                "Voice couldn't start telling the voices apart.",
            ));
        }
        Ok(answer)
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
        if runs_for(&jobs, meeting) {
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

    /// Holds the failed meeting for a pipeline that transcribes it again: no diarization of it
    /// starts until the hold is dropped. `None` while one of it runs, since it writes the
    /// meeting's transcript until it stored its result, or while newer text replaces the
    /// transcript. Decided under the jobs lock, which a diarization takes to start, so the two
    /// never begin together. Holds on one meeting add up: `meeting.retry` takes one before it
    /// answers and hands it to the pipeline it starts, and a pipeline takes its own when it
    /// takes up a meeting without one.
    pub fn hold_retry(&self, meeting: &str) -> Option<RetryGuard> {
        let jobs = self.lock();
        if runs_for(&jobs, meeting) || self.not_replacing(meeting).is_err() {
            return None;
        }
        *self.retrying().entry(meeting.to_owned()).or_insert(0) += 1;
        Some(RetryGuard {
            service: self.this.clone(),
            meeting: meeting.to_owned(),
        })
    }

    fn release_retry(&self, meeting: &str) {
        let _jobs = self.lock();
        let mut retrying = self.retrying();
        if let Some(count) = retrying.get_mut(meeting) {
            *count -= 1;
            if *count == 0 {
                retrying.remove(meeting);
            }
        }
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

    /// Runs the hook `take` gives once, with no lock held.
    #[cfg(test)]
    fn hook(&self, take: impl FnOnce(&mut tests::Hooks) -> Option<tests::Hook>) {
        let hook = take(&mut self.hooks.lock().unwrap_or_else(PoisonError::into_inner));
        if let Some(hook) = hook {
            hook(self);
        }
    }
}

/// Whether a diarization of either track of the meeting runs now: it writes the meeting's
/// transcript until it stored its result.
fn runs_for(jobs: &Jobs, meeting: &str) -> bool {
    jobs.iter()
        .any(|((m, _), job)| m == meeting && matches!(job, Job::Running { .. }))
}

/// A hold on a failed meeting that a pipeline transcribes again ([`SplitService::hold_retry`]):
/// dropping it lets diarizations of the meeting start again, once no other hold is left.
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

/// A `speakers-split` thread: one diarization, then its answer for the next command.
fn run(service: Weak<SplitService>, key: (String, Track), job: Start, progress: Arc<Progress>) {
    crate::platform::background_thread();
    let Some(this) = service.upgrade() else {
        return;
    };
    let report = |at: u64, end: u64, stage: Option<SplitStage>| progress.set(at, end, stage);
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
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::AtomicUsize;
    use std::sync::Condvar;
    use std::time::{Duration, Instant};

    use serde_json::json;
    use voice_audio::SegmentWriter;
    use voice_core::speakers::pyannote::{BatchDiarizer, BatchStage, RawTurn, STOPPED_MESSAGE};
    use voice_core::ProviderError;
    use voice_meetings::CreateMeeting;
    use voice_protocol::{events, ErrorCode, ScreenMode, StartedBy};

    use super::*;
    use crate::meetings::controller::{ControllerOptions, ControllerTiming};

    /// Something a test runs at a point of a command, with the service, as another command
    /// arriving there would.
    pub(super) type Hook = Box<dyn FnOnce(&SplitService) + Send>;

    #[derive(Default)]
    pub(super) struct Hooks {
        /// After `known` found nothing, before the meeting is checked and the stored result read.
        pub after_known: Option<Hook>,
        /// Once the diarizer is chosen, right before the job starts.
        pub before_start: Option<Hook>,
    }

    const WAIT: Duration = Duration::from_secs(10);

    /// pyannoteAI's post-meeting job without a network: it counts its runs, says it is queued and
    /// waits until the test opens it, then hears two voices.
    #[derive(Default)]
    struct Gate {
        runs: AtomicUsize,
        open: Mutex<bool>,
        opened: Condvar,
    }

    impl Gate {
        fn opened() -> Arc<Gate> {
            let gate = Arc::new(Gate::default());
            gate.open();
            gate
        }

        fn open(&self) {
            *self.open.lock().unwrap() = true;
            self.opened.notify_all();
        }

        fn runs(&self) -> usize {
            self.runs.load(Ordering::SeqCst)
        }
    }

    struct GatedJob(Arc<Gate>);

    impl BatchDiarizer for GatedJob {
        fn model(&self) -> String {
            "precision-3".into()
        }

        fn diarize_wav(
            &self,
            wav: &Path,
            stop: &AtomicBool,
            progress: &mut dyn FnMut(BatchStage),
        ) -> Result<Vec<RawTurn>, ProviderError> {
            assert!(wav.is_file(), "the track is uploaded from a file");
            self.0.runs.fetch_add(1, Ordering::SeqCst);
            progress(BatchStage::Queued);
            let mut open = self.0.open.lock().unwrap();
            while !*open {
                if stop.load(Ordering::SeqCst) {
                    return Err(ProviderError::provider(STOPPED_MESSAGE));
                }
                open = self
                    .0
                    .opened
                    .wait_timeout(open, Duration::from_millis(10))
                    .unwrap()
                    .0;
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

    fn cloud(gate: &Arc<Gate>) -> PostDiarizer {
        PostDiarizer::Cloud(Arc::new(GatedJob(Arc::clone(gate))))
    }

    /// A data folder under the temp folder, removed when dropped.
    struct TempData(PathBuf);

    impl Drop for TempData {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// A stopped, transcribed meeting with a 3 s call track, and a service whose pyannoteAI jobs
    /// wait at `gate`, which counts the diarizers the service chose.
    struct Fixture {
        _data: TempData,
        id: String,
        service: Arc<SplitService>,
        gate: Arc<Gate>,
        chosen: Arc<AtomicUsize>,
    }

    impl Fixture {
        /// With `diarized`, the call was diarized once before, by an earlier run of Voice.
        fn new(label: &str, diarized: bool) -> Fixture {
            let data = std::env::temp_dir().join(format!(
                "voice-split-{label}-{}-{:?}",
                std::process::id(),
                thread::current().id()
            ));
            let _ = fs::remove_dir_all(&data);
            let data = TempData(data);
            let controller = Controller::new(
                ControllerOptions {
                    data_dir: data.0.clone(),
                    recorder_exe: data.0.join("no-recorder"),
                    sources: Vec::new(),
                    timing: ControllerTiming::default(),
                },
                |_| {},
            )
            .unwrap();
            let log = EventLog::open(&data.0).unwrap();
            let dir = record_call(controller.library());
            let id = dir.id().to_string();
            if diarized {
                let stored = voice_meetings::diarize_track(
                    &dir,
                    &log,
                    Track::Call,
                    &cloud(&Gate::opened()),
                    false,
                    &FollowerTiming::default(),
                    &AtomicBool::new(false),
                    &|_, _, _| {},
                )
                .unwrap();
                // No passages were transcribed, so the voices go to one call speaker.
                assert_eq!(stored.voices, 1);
            }
            log.append(
                events::MEETING_STATE,
                Some(&id),
                json!({"state": "done", "at": 3000, "endedAt": 1_793_000_003_000u64, "reason": "user"}),
            )
            .unwrap();
            let gate = Arc::new(Gate::default());
            let chosen = Arc::new(AtomicUsize::new(0));
            let diarizers: Diarizers = {
                let (gate, chosen) = (Arc::clone(&gate), Arc::clone(&chosen));
                Arc::new(move || {
                    chosen.fetch_add(1, Ordering::SeqCst);
                    Ok(cloud(&gate))
                })
            };
            Fixture {
                _data: data,
                id,
                service: SplitService::new(controller, log, diarizers),
                gate,
                chosen,
            }
        }

        fn diarize(&self, force: bool) -> Value {
            self.service.diarize(&self.id, Track::Call, force).unwrap()
        }

        fn status(&self) -> Value {
            self.service.status(&self.id, Track::Call).unwrap()
        }

        fn transcript_db(&self) -> PathBuf {
            let dir = self.service.controller.library().dir(&self.id).unwrap();
            dir.path().join("transcript.db")
        }

        /// Holds the next pyannoteAI job at the gate until the test opens it again.
        fn close_gate(&self) {
            *self.gate.open.lock().unwrap() = false;
        }

        fn job_is_running(&self) -> bool {
            matches!(
                self.service.lock().get(&(self.id.clone(), Track::Call)),
                Some(Job::Running { .. })
            )
        }
    }

    /// A stopped meeting with only a call track of 3 s, written as the recorder writes one.
    fn record_call(library: &voice_meetings::Library) -> MeetingDir {
        let dir = library
            .create(&CreateMeeting {
                title: "Planning".into(),
                tracks: vec![Track::Call],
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
        let file = "audio/call/000001.wav";
        let path = dir.path().join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut writer = SegmentWriter::create(&path).unwrap();
        line(json!({"kind": "segment", "t": 0, "track": "call", "seq": 1, "file": file}));
        let tone: Vec<i16> = (0..3 * 16_000)
            .map(|i| if (i / 27) % 2 == 0 { 4000 } else { -4000 })
            .collect();
        writer.append(&tone).unwrap();
        let samples = writer.close().unwrap();
        line(
            json!({"kind": "segment_end", "t": samples / 16, "track": "call", "seq": 1, "samples": samples}),
        );
        line(json!({"kind": "stop", "t": 3000, "wall": 1_793_000_003_000u64, "reason": "user"}));
        dir
    }

    fn wait_until(what: &str, done: impl Fn() -> bool) {
        let deadline = Instant::now() + WAIT;
        while !done() {
            assert!(
                Instant::now() < deadline,
                "{what} didn't happen within {WAIT:?}"
            );
            thread::sleep(Duration::from_millis(5));
        }
    }

    fn is_cloud_running(answer: &Value) -> bool {
        answer["state"] == "running"
            && answer["at"] == 0
            && answer["end"] == 0
            && matches!(answer["stage"].as_str(), Some("uploading" | "queued"))
    }

    /// A running diarization keeps a retry from taking its meeting, so `meeting.retry` answers
    /// `busy` instead of starting a pipeline that writes the same transcript; another meeting,
    /// and the meeting once the run finished, can be held.
    #[test]
    fn a_running_diarization_refuses_a_retry_hold() {
        let fx = Fixture::new("holds", false);
        drop(fx.service.hold_retry(&fx.id).expect("nothing runs yet"));
        let running = fx.diarize(false);
        assert!(is_cloud_running(&running), "{running}");
        assert!(fx.service.hold_retry(&fx.id).is_none());
        assert!(fx.service.hold_retry("m-20000101-000000-0000").is_some());
        fx.gate.open();
        wait_until("the run to finish", || !fx.job_is_running());
        assert!(fx.service.hold_retry(&fx.id).is_some());
    }

    /// While a retry holds the meeting no diarization of it starts; holds add up, and once the
    /// last is dropped, as when the retry's pipeline ended, the next command starts one.
    #[test]
    fn a_retry_hold_refuses_diarizations_until_the_last_is_dropped() {
        let fx = Fixture::new("held", false);
        let first = fx.service.hold_retry(&fx.id).unwrap();
        let second = fx.service.hold_retry(&fx.id).unwrap();
        let busy = |fx: &Fixture| {
            let refused = fx.service.diarize(&fx.id, Track::Call, false).unwrap_err();
            assert_eq!(refused.code, ErrorCode::Busy, "{}", refused.message);
            assert_eq!(refused.meeting.as_deref(), Some(fx.id.as_str()));
        };
        busy(&fx);
        drop(first);
        busy(&fx);
        assert!(!fx.job_is_running());
        drop(second);
        fx.gate.open();
        assert!(fx.diarize(false)["state"] == "running");
        wait_until("the run to finish", || !fx.job_is_running());
        assert_eq!(fx.gate.runs(), 1);
    }

    /// A diarization whose command checked the meeting's state before a retry took the meeting
    /// up checks again as it starts its job: it answers `busy` and runs nothing.
    #[test]
    fn a_diarization_that_checked_first_yields_to_a_retry_that_took_the_meeting_meanwhile() {
        let fx = Fixture::new("retry-race", false);
        let taken: Arc<Mutex<Option<RetryGuard>>> = Arc::default();
        *fx.service.hooks.lock().unwrap() = Hooks {
            after_known: None,
            before_start: Some(Box::new({
                let taken = Arc::clone(&taken);
                move |service: &SplitService| {
                    let id = service.controller.library().dirs()[0].id().to_string();
                    *taken.lock().unwrap() = Some(service.hold_retry(&id).unwrap());
                }
            })),
        };
        fx.gate.open();
        let refused = fx.service.diarize(&fx.id, Track::Call, false).unwrap_err();
        assert_eq!(refused.code, ErrorCode::Busy, "{}", refused.message);
        assert!(!fx.job_is_running());
        assert!(fx.service.status(&fx.id, Track::Call).unwrap()["state"] == "none");
        // The retry ended: the next command runs.
        drop(taken.lock().unwrap().take());
        assert!(fx.diarize(false)["state"] == "running");
        wait_until("the run to finish", || !fx.job_is_running());
        assert_eq!(fx.gate.runs(), 1);
    }

    /// A poll without `force` that passed `known` just before another connection started a forced
    /// run of a track diarized before answers that run, and leaves it running: it never reads the
    /// old stored result over it, never answers that stale `done`, and never starts a second job.
    #[test]
    fn a_poll_never_overwrites_a_forced_run_that_started_after_it_looked() {
        let fx = Fixture::new("forced-race", true);
        *fx.service.hooks.lock().unwrap() = Hooks {
            after_known: Some(Box::new(|service: &SplitService| {
                let id = service.controller.library().dirs()[0].id().to_string();
                let forced = service.diarize(&id, Track::Call, true).unwrap();
                assert!(is_cloud_running(&forced), "{forced}");
            })),
            before_start: None,
        };
        let polled = fx.diarize(false);
        assert!(
            is_cloud_running(&polled),
            "the poll answers the forced run: {polled}"
        );
        assert!(fx.job_is_running(), "the forced run still runs");
        // Polls that come after it answer the run as well.
        assert!(is_cloud_running(&fx.diarize(false)));
        wait_until("the forced job to start", || fx.gate.runs() == 1);
        assert!(fx.job_is_running());
        // Only the forced command chose a diarizer: the poll started nothing.
        assert_eq!(fx.chosen.load(Ordering::SeqCst), 1);

        fx.gate.open();
        wait_until("the forced run to finish", || !fx.job_is_running());
        // The forced run is the track's second diarization.
        assert_eq!(
            fx.diarize(false),
            json!({"state": "done", "voices": 1, "engine": "pyannote", "model": "precision-3", "generation": 2})
        );
        assert_eq!(fx.gate.runs(), 1, "one job, the forced one");
    }

    /// A command that chose its diarizer just as another connection's run of the track finished
    /// answers that run's result instead of starting a second job.
    #[test]
    fn a_run_that_finished_meanwhile_is_the_answer_without_force() {
        let fx = Fixture::new("finished-race", false);
        *fx.service.hooks.lock().unwrap() = Hooks {
            after_known: None,
            before_start: Some(Box::new(|service: &SplitService| {
                let id = service.controller.library().dirs()[0].id().to_string();
                let key = (id.clone(), Track::Call);
                // Another connection's command, whose job runs and finishes before this one's
                // command goes on.
                let other = service.diarize(&id, Track::Call, false).unwrap();
                assert!(other["state"] == "running", "{other}");
                wait_until("the other run to be done", || {
                    matches!(service.lock().get(&key), Some(Job::Done(_)))
                });
            })),
        };
        // The other connection's job may run at once.
        fx.gate.open();
        let answer = fx.diarize(false);
        assert_eq!(
            answer,
            json!({"state": "done", "voices": 1, "engine": "pyannote", "model": "precision-3", "generation": 1})
        );
        assert_eq!(fx.gate.runs(), 1, "no second job");
        assert!(!fx.job_is_running());
    }

    /// pyannoteAI's first `running` says it uploads, with `at` and `end` 0, never a share of the
    /// track; Nemotron's says how far it heard it.
    #[test]
    fn a_run_starts_at_its_stage_or_at_the_start_of_the_track() {
        assert_eq!(
            Progress::start(false, 3000).answer(),
            json!({"state": "running", "at": 0, "end": 0, "stage": "uploading"})
        );
        assert_eq!(
            Progress::start(true, 3000).answer(),
            json!({"state": "running", "at": 0, "end": 3000})
        );
        let progress = Progress::start(false, 3000);
        progress.set(0, 0, Some(SplitStage::Queued));
        assert_eq!(
            progress.answer(),
            json!({"state": "running", "at": 0, "end": 0, "stage": "queued"})
        );
    }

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

    fn stored(generation: u64) -> Value {
        json!({"state": "done", "voices": 1, "engine": "pyannote", "model": "precision-3", "generation": generation})
    }

    /// `speakers.status` of a track never diarized answers `none`, and only looks: it never
    /// chooses a diarizer, starts a job, caches one or creates the meeting's `transcript.db`.
    #[test]
    fn a_status_of_a_track_never_diarized_is_none_and_starts_nothing() {
        let fx = Fixture::new("status-none", false);
        // Nothing transcribed or diarized the meeting, so it has no `transcript.db` yet.
        assert!(!fx.transcript_db().exists());
        for _ in 0..3 {
            assert_eq!(fx.status(), json!({"state": "none"}));
        }
        assert_eq!(
            fx.service.status(&fx.id, Track::Mic).unwrap(),
            json!({"state": "none"})
        );
        assert_eq!(fx.chosen.load(Ordering::SeqCst), 0, "no diarizer chosen");
        assert_eq!(fx.gate.runs(), 0, "no job");
        assert!(fx.service.lock().is_empty(), "nothing cached");
        assert!(
            !fx.transcript_db().exists(),
            "a status created transcript.db"
        );

        // A meeting Voice doesn't have, and one whose transcript newer text replaces.
        let missing = fx
            .service
            .status("m-20200101-000000-0000", Track::Call)
            .unwrap_err();
        assert_eq!(missing.code, ErrorCode::NotFound);
        assert!(fx.service.begin_replace(&fx.id));
        let busy = fx.service.status(&fx.id, Track::Call).unwrap_err();
        assert_eq!(busy.code, ErrorCode::Busy);
        assert_eq!(busy.meeting.as_deref(), Some(fx.id.as_str()));
        fx.service.end_replace(&fx.id);
        assert_eq!(fx.status(), json!({"state": "none"}));
        assert_eq!(fx.chosen.load(Ordering::SeqCst), 0);
    }

    /// While a run goes on `speakers.status` answers its `running`, and once it is stored the
    /// `done` of `speakers.diarize` with its generation. A forced rerun that hears the same voices
    /// is the next generation.
    #[test]
    fn a_status_follows_a_run_and_counts_its_generation() {
        let fx = Fixture::new("status-run", false);
        assert!(is_cloud_running(&fx.diarize(false)));
        let status = fx.status();
        assert!(is_cloud_running(&status), "{status}");
        // The status follows the job's stage as it goes.
        wait_until("the status to say the job is queued", || {
            fx.status() == json!({"state": "running", "at": 0, "end": 0, "stage": "queued"})
        });
        assert_eq!(fx.gate.runs(), 1);
        fx.gate.open();
        wait_until("the run to finish", || !fx.job_is_running());
        assert_eq!(fx.status(), stored(1));
        assert_eq!(fx.diarize(false), stored(1));
        assert_eq!(fx.chosen.load(Ordering::SeqCst), 1, "only diarize chose");

        // Forced again: the job hears the same two voices.
        fx.close_gate();
        assert!(is_cloud_running(&fx.diarize(true)));
        assert!(is_cloud_running(&fx.status()));
        wait_until("the forced job to start", || fx.gate.runs() == 2);
        assert!(is_cloud_running(&fx.status()));
        fx.gate.open();
        wait_until("the forced run to finish", || !fx.job_is_running());
        assert_eq!(fx.status(), stored(2));
        assert_eq!(fx.diarize(false), stored(2));
        assert_eq!(fx.chosen.load(Ordering::SeqCst), 2);
        assert_eq!(fx.gate.runs(), 2);
    }

    /// A Voice that restarted has no jobs: `speakers.status` reads what an earlier run stored,
    /// caches it like `speakers.diarize` does, and never runs it again.
    #[test]
    fn a_status_after_a_restart_answers_the_stored_result() {
        let fx = Fixture::new("status-stored", true);
        assert!(fx.service.lock().is_empty());
        assert_eq!(fx.status(), stored(1));
        assert!(matches!(
            fx.service.lock().get(&(fx.id.clone(), Track::Call)),
            Some(Job::Done(_))
        ));
        assert_eq!(fx.status(), stored(1));
        assert_eq!(fx.diarize(false), stored(1));
        assert_eq!(fx.chosen.load(Ordering::SeqCst), 0, "no diarizer chosen");
        assert_eq!(fx.gate.runs(), 0, "no job");
        // The microphone wasn't diarized.
        assert_eq!(
            fx.service.status(&fx.id, Track::Mic).unwrap(),
            json!({"state": "none"})
        );
    }

    /// A run that failed is answered once, by whichever command comes first.
    #[test]
    fn a_status_answers_a_failed_run_once() {
        let fx = Fixture::new("status-failed", false);
        fx.service.lock().insert(
            (fx.id.clone(), Track::Call),
            Job::Failed(ControlError::failed(
                "pyannoteAI's diarization failed: gone.",
            )),
        );
        let failed = fx.service.status(&fx.id, Track::Call).unwrap_err();
        assert_eq!(failed.code, ErrorCode::Failed);
        assert_eq!(fx.status(), json!({"state": "none"}));
        assert_eq!(fx.chosen.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn split_answers_as_before_and_diarize_names_the_engine() {
        let stored = TrackDiarization {
            voices: 3,
            engine: Some("pyannote".into()),
            model: Some("precision-3".into()),
            generation: Some(2),
        };
        // `speakers.split` answers as it always did, without a generation either.
        assert_eq!(
            Ask::Split.done(&stored),
            serde_json::json!({"state": "done", "voices": 3})
        );
        assert_eq!(
            Ask::Diarize.done(&stored),
            serde_json::json!({"state": "done", "voices": 3, "engine": "pyannote", "model": "precision-3", "generation": 2})
        );
        // A split stored before Voice counted generations leaves it out.
        let nemotron = TrackDiarization {
            voices: 2,
            engine: Some("nemotron".into()),
            model: None,
            generation: None,
        };
        assert_eq!(
            Ask::Diarize.done(&nemotron),
            serde_json::json!({"state": "done", "voices": 2, "engine": "nemotron"})
        );
    }
}
