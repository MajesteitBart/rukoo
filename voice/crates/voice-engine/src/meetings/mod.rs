//! Meetings: the recorder controller, the screen supervisor, the bridge for Rukoo, and the
//! voice-meetings pipelines that transcribe each meeting and send its events.

pub mod bridge;
pub mod controller;
pub mod diarization;
pub mod screen;
pub mod split;
pub mod tap;

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use voice_bridge::EventLog;
use voice_core::config::{Config, ConsentMode, Retention};
use voice_core::consent::ConsentState;
use voice_meetings::transcript::StoredPassage;
use voice_meetings::{LabelStatus, Pipeline, PipelineHandle};
use voice_protocol::{events, MeetingState, ScreenMode, Speaker, StatusDiarization, Track};

pub use voice_meetings::{Library, PipelineOptions, PipelineState, Swept};

use self::bridge::{Bridge, Control};
use self::controller::Controller;
use self::screen::ScreenSupervisor;
use self::split::{Diarizers, SplitService};
use crate::engine::lock;
use crate::media::MediaService;
use crate::services::{AudioSink, MicStream};

/// The exit codes of the recorder and the screen process (voice/RECORDING.md).
const EXIT_CONFLICT: i32 = 3;
const EXIT_BUSY: i32 = 4;

/// Wall time in ms.
pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

#[derive(Debug)]
struct LaunchError {
    code: Option<i32>,
    message: String,
}

type Launch<F> = Result<(Child, F), LaunchError>;

/// A log file for a child's stderr, or nothing when it can't be opened.
fn log_stdio(logs: &Path, name: &str) -> Stdio {
    let _ = fs::create_dir_all(logs);
    OpenOptions::new().create(true).append(true).open(logs.join(name)).map_or_else(|_| Stdio::null(), Stdio::from)
}

/// Spawns `command` detached and waits until `ready` finds its pid answering on the control port. One that exits
/// first fails with its exit code and the last line of `log`.
fn launch_detached<F>(
    command: &mut Command,
    log: &Path,
    timeout: Duration,
    quitting: impl Fn() -> bool,
    ready: impl Fn(u32) -> Option<F>,
) -> Launch<F> {
    let mut child = controller::spawn_detached(command).map_err(|e| LaunchError {
        code: None,
        message: format!("{} couldn't run: {e}", Path::new(command.get_program()).display()),
    })?;
    let deadline = Instant::now() + timeout;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            let message = last_line(log).unwrap_or_else(|| format!("it exited with {status}"));
            return Err(LaunchError { code: status.code(), message });
        }
        if let Some(file) = ready(child.id()) {
            return Ok((child, file));
        }
        if Instant::now() >= deadline || quitting() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(LaunchError { code: None, message: "it didn't answer in time".into() });
        }
        thread::sleep(Duration::from_millis(50));
    }
}

fn last_line(path: &Path) -> Option<String> {
    let text = fs::read_to_string(path).ok()?;
    text.lines().rev().find(|l| !l.trim().is_empty()).map(|l| l.trim().to_string())
}

/// The watchdog can sleep here without keeping its owning service alive.
struct WatchSlot<T> {
    live: Mutex<Option<T>>,
    changed: Condvar,
    stopped: AtomicBool,
    watchdog: Mutex<Option<JoinHandle<()>>>,
}

impl<T> WatchSlot<T> {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            live: Mutex::new(None),
            changed: Condvar::new(),
            stopped: AtomicBool::new(false),
            watchdog: Mutex::new(None),
        })
    }

    fn spawn<S: Send + Sync + 'static>(
        self: &Arc<Self>,
        name: &str,
        service: &Arc<S>,
        interval: Duration,
        check: fn(&S),
    ) -> std::io::Result<()>
    where
        T: Send + 'static,
    {
        let slot = Arc::clone(self);
        let owner = Arc::downgrade(service);
        let thread = thread::Builder::new().name(name.into()).spawn(move || {
            while slot.wait_for_live() {
                let Some(service) = owner.upgrade() else { return };
                check(&service);
                drop(service);
                thread::sleep(interval);
            }
        })?;
        *lock(&self.watchdog) = Some(thread);
        Ok(())
    }

    fn wait_for_live(&self) -> bool {
        let stopped = || self.stopped.load(Ordering::SeqCst);
        let _slot = self.changed.wait_while(lock(&self.live), |slot| slot.is_none() && !stopped());
        !stopped()
    }

    fn stop(&self) {
        let _slot = lock(&self.live);
        self.stopped.store(true, Ordering::SeqCst);
        self.changed.notify_all();
    }

    fn wait<'a>(&self, slot: MutexGuard<'a, Option<T>>, timeout: Duration) -> MutexGuard<'a, Option<T>> {
        self.changed.wait_timeout(slot, timeout).unwrap_or_else(PoisonError::into_inner).0
    }

    /// Waits for the watchdog to end, unless this is the watchdog.
    fn join(&self) {
        let thread = lock(&self.watchdog).take();
        if let Some(thread) = thread.filter(|thread| thread.thread().id() != thread::current().id()) {
            let _ = thread.join();
        }
    }

    /// Waits out a restart's backoff, or fails once the service stops.
    fn backoff(&self, delay: Duration) -> Result<(), LaunchError> {
        let deadline = Instant::now() + delay;
        while Instant::now() < deadline && !self.stopped.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(20).min(delay));
        }
        if self.stopped.load(Ordering::SeqCst) {
            Err(LaunchError { code: None, message: "Voice is quitting".into() })
        } else {
            Ok(())
        }
    }
}

pub struct Meetings {
    pub controller: Arc<Controller>,
    pub screen: Arc<ScreenSupervisor>,
    pub log: Option<EventLog>,
    pub bridge: Option<Arc<Bridge>>,
    control: Option<Arc<Control>>,
    dictating: Arc<AtomicBool>,
    pipelines: Mutex<Vec<PipelineHandle>>,
    published: Mutex<Option<Published>>,
    /// Meetings a pipeline followed in this run, since newer text last replaced theirs.
    followed: Mutex<HashSet<String>>,
    /// Meetings newer text from another computer replaces now, which no pipeline follows. Changed under `pipelines`.
    replacing: Mutex<HashSet<String>>,
}

/// What the last `status` event said: recording, dictating, the screen default, and the post-meeting diarizer.
type Published = (Option<String>, bool, ScreenMode, Option<StatusDiarization>);

/// A hook for the screen supervisor that asks the bridge while it exists.
fn bridge_hook<T: 'static>(
    bridge: &Option<Arc<Bridge>>,
    ask: fn(&Bridge) -> T,
    none: fn() -> T,
) -> Box<dyn Fn() -> T + Send + Sync> {
    let weak = bridge.as_ref().map(Arc::downgrade);
    Box::new(move || weak.as_ref().and_then(Weak::upgrade).map_or_else(none, |bridge| ask(&bridge)))
}

impl Meetings {
    pub fn new(
        controller: Arc<Controller>,
        screen: Arc<ScreenSupervisor>,
        log: Option<EventLog>,
        discovery_path: Option<PathBuf>,
        version: &str,
        media: Arc<MediaService>,
        diarizers: Diarizers,
    ) -> Meetings {
        let dictating = Arc::new(AtomicBool::new(false));
        let control = log.as_ref().map(|log| {
            Arc::new(Control::new(
                Arc::clone(&controller),
                Arc::clone(&screen),
                log.clone(),
                Arc::clone(&dictating),
                media,
                SplitService::new(Arc::clone(&controller), log.clone(), diarizers),
            ))
        });
        if let Some(control) = &control {
            control.recover_deletions();
            control.split.catch_up();
        }
        let bridge = match (&log, &control, discovery_path) {
            (Some(log), Some(control), Some(path)) => {
                Some(Arc::new(Bridge::start(log.clone(), Arc::clone(control), path, version)))
            }
            _ => None,
        };
        // The start handshake waits for the Rukoo clients connected now, or for one that was.
        screen.set_rukoo_clients(bridge_hook(&bridge, |b| (b.rukoo_clients(), b.rukoo_seen()), || (0, false)));
        screen.set_protection_clients(bridge_hook(&bridge, Bridge::protection_clients, Vec::new));
        // On macOS the screen process leaves every connected Rukoo's windows out of its capture.
        #[cfg(target_os = "macos")]
        screen.set_exclude_pids(bridge_hook(&bridge, Bridge::rukoo_pids, Vec::new));
        Meetings {
            controller,
            screen,
            log,
            bridge,
            control,
            dictating,
            pipelines: Mutex::new(Vec::new()),
            published: Mutex::new(None),
            followed: Mutex::new(HashSet::new()),
            replacing: Mutex::new(HashSet::new()),
        }
    }

    /// What Rukoo's commands reach, for tests that call it without a socket.
    pub fn control(&self) -> Option<Arc<Control>> {
        self.control.clone()
    }

    pub fn library(&self) -> &Library {
        self.controller.library()
    }

    /// Transcribes a meeting and sends its events to Rukoo, one pipeline per meeting, resuming from `transcript.db`.
    pub fn follow(&self, id: &str, opts: PipelineOptions) {
        let Some(log) = &self.log else { return };
        let Some(dir) = self.library().dir(id) else { return };
        let mut pipelines = self.lock();
        if self.is_replacing(id) {
            // Followed again once the newer text is in place.
            return;
        }
        pipelines.retain(|p| !p.state().is_final());
        lock(&self.followed).insert(id.to_owned());
        if pipelines.iter().any(|p| p.meeting() == id) {
            return;
        }
        pipelines.push(Pipeline::start(dir, log.clone(), opts));
    }

    fn is_replacing(&self, id: &str) -> bool {
        lock(&self.replacing).contains(id)
    }

    /// Meetings with voice-sync's [`PULLED`](voice_sync::pull::PULLED) file are followed again until their pipeline
    /// finished and the log has the outcome; then the file goes, so a quit before Rukoo got all of it is caught up.
    pub fn settle_pulled(&self, follow: impl Fn(&str)) {
        let Some(log) = &self.log else { return };
        for dir in self.library().dirs() {
            let marker = dir.path().join(voice_sync::pull::PULLED);
            if !marker.is_file() {
                continue;
            }
            let id = dir.id().as_str();
            // Under the pipelines' lock, which a replacement takes to begin.
            let needs_follow = {
                let pipelines = self.lock();
                if pipelines.iter().any(|p| p.meeting() == id && !p.state().is_final()) || self.is_replacing(id) {
                    continue;
                }
                let followed = lock(&self.followed).contains(id);
                let state = log.latest(id, events::MEETING_STATE).ok().flatten();
                let ended = state.is_some_and(|s| matches!(s.data["state"].as_str(), Some("done" | "failed")));
                // It can write the transcript: no split meanwhile.
                if followed && ended && self.control.as_ref().is_none_or(|control| control.split.begin_replace(id)) {
                    let sent = self.reconcile_replaced(id);
                    if let Some(control) = &self.control {
                        control.split.end_replace(id);
                    }
                    if let Some(Err(e)) = sent.then(|| fs::remove_file(&marker)) {
                        log::warn!("meeting: {id}: can't mark a pulled meeting as sent: {e}");
                    }
                }
                !(followed && ended)
            };
            if needs_follow {
                follow(id);
            }
        }
    }

    /// Stops following a meeting, and waits until its pipeline let go of its transcript.
    pub fn stop_following(&self, id: &str) {
        let stopping: Vec<PipelineHandle> = {
            let mut pipelines = self.lock();
            let (stop, keep) = std::mem::take(&mut *pipelines).into_iter().partition(|p| p.meeting() == id);
            *pipelines = keep;
            stop
        };
        shutdown_all(stopping);
    }

    /// Holds off pipelines, splits and settling while newer text replaces the transcript, until `end_replace`. False
    /// while it records or a split of it runs.
    pub fn begin_replace(&self, id: &str) -> bool {
        let _pipelines = self.lock();
        if self.controller.current().is_some_and(|r| r.id == id)
            || !self.control.as_ref().is_none_or(|control| control.split.begin_replace(id))
        {
            return false;
        }
        lock(&self.replacing).insert(id.to_owned());
        // A pipeline that followed the old text doesn't count for the new.
        lock(&self.followed).remove(id);
        true
    }

    pub fn end_replace(&self, id: &str) {
        let _pipelines = self.lock();
        lock(&self.replacing).remove(id);
        if let Some(control) = &self.control {
            control.split.end_replace(id);
        }
    }

    /// After newer text replaced a transcript, Rukoo's passages follow it, read as Rukoo reads the log (highest
    /// revision wins, a later one at the same revision replaces it). A passage with a lower revision than Rukoo's gets
    /// the next one, in the transcript too, so its words win. New speakers go out first and stale ones (never `mic`)
    /// last. Nothing may write the transcript meanwhile. True when the log holds all of it.
    pub fn reconcile_replaced(&self, id: &str) -> bool {
        let (Some(log), Some(dir)) = (&self.log, self.library().dir(id)) else { return false };
        let Ok((_, stored)) = log.meeting_events(id) else { return false };
        let revision = |v: &Value| v["revision"].as_u64().unwrap_or(0);
        let mut sent: BTreeMap<String, Value> = BTreeMap::new();
        let mut speakers_sent = BTreeSet::new();
        for event in stored {
            let Some(passage) = event.data["id"].as_str().map(str::to_owned) else { continue };
            match event.event.as_str() {
                events::PASSAGE => {
                    if sent.get(&passage).is_none_or(|old| revision(&event.data) >= revision(old)) {
                        sent.insert(passage, event.data);
                    }
                }
                events::PASSAGE_REMOVED => {
                    sent.remove(&passage);
                }
                events::SPEAKER => {
                    speakers_sent.insert(passage);
                }
                events::SPEAKER_REMOVED => {
                    speakers_sent.remove(&passage);
                }
                _ => {}
            }
        }
        let read = voice_meetings::Transcript::open(dir.path()).and_then(|t| Ok((t.passages()?, t.speakers()?, t)));
        let (passages, kept, transcript) = match read {
            Ok(read) => read,
            Err(e) => {
                log::warn!("meeting: {id}: can't read the newer transcript: {e}");
                return false;
            }
        };
        let send = |event: &str, data: Value, what: &str| match log.append(event, Some(id), data) {
            Ok(_) => true,
            Err(e) => {
                log::warn!("meeting: {id}: can't send {what}: {e}");
                false
            }
        };
        let mut ok = true;
        let (new_speakers, gone_speakers) = speaker_changes(&speakers_sent, &transcript_speakers(kept, &passages));
        for speaker in &new_speakers {
            ok &= send(events::SPEAKER, json!(speaker), "a speaker of the newer text");
        }
        let mut present = HashSet::new();
        for stored in passages {
            let mut passage = stored.passage;
            present.insert(passage.id.clone());
            let Ok(data) = serde_json::to_value(&passage) else { continue };
            let last = sent.get(&passage.id);
            if last == Some(&data) {
                continue;
            }
            if let Some(last) = last.filter(|last| revision(last) > passage.revision) {
                passage.revision = revision(last) + 1;
                if let Err(e) = transcript.update_passage(&passage) {
                    log::warn!("meeting: {id}: can't give a passage its next revision: {e}");
                    ok = false;
                    continue;
                }
            }
            let Ok(data) = serde_json::to_value(&passage) else { continue };
            ok &= send(events::PASSAGE, data, "what newer text changed");
        }
        for passage in sent.keys().filter(|p| !present.contains(*p)) {
            ok &= send(events::PASSAGE_REMOVED, json!({ "id": passage }), "a removed passage");
        }
        for speaker in &gone_speakers {
            ok &= send(events::SPEAKER_REMOVED, json!({ "id": speaker }), "a removed speaker");
        }
        ok
    }

    /// Meetings that stopped but aren't transcribed, for the next start to try again.
    pub fn unfinished(&self) -> Vec<String> {
        let list = self.library().list(usize::MAX).into_iter();
        list.filter(|m| matches!(m.state, MeetingState::Processing | MeetingState::Failed))
            .map(|m| m.id.into_string())
            .collect()
    }

    pub(crate) fn following(&self) -> bool {
        self.lock().iter().any(|p| !p.state().is_final())
    }

    /// What speaker labels do in each meeting a pipeline still transcribes, for Settings.
    pub fn labels(&self) -> Vec<(String, LabelStatus)> {
        self.lock().iter().filter(|p| !p.state().is_final()).map(|p| (p.meeting().to_string(), p.labels())).collect()
    }

    /// Lets every pipeline look again now, for instance after the user gave consent.
    pub fn wake(&self) {
        self.lock().iter().for_each(PipelineHandle::wake);
    }

    /// Starts every running pipeline again with new options; blocks while the old ones finish a call (up to 5 s).
    pub fn restart(&self, options: impl Fn() -> PipelineOptions) {
        let old = std::mem::take(&mut *self.lock());
        let ids: Vec<String> = old.iter().filter(|p| !p.state().is_final()).map(|p| p.meeting().to_string()).collect();
        shutdown_all(old);
        for id in ids {
            self.follow(&id, options());
        }
    }

    /// Removes the media of meetings whose retention ran out, except where `hold` says bucket sync still needs it.
    pub fn sweep(&self, retention: Retention, hold: impl Fn(&str) -> bool) -> Swept {
        match &self.log {
            Some(log) => voice_meetings::retention_sweep_holding(self.library(), log, |_| retention, hold, now_ms()),
            None => Swept::default(),
        }
    }

    pub fn set_dictating(&self, on: bool) {
        self.dictating.store(on, Ordering::SeqCst);
        self.publish_status();
    }

    /// A `status` event when what Voice does, or the post-meeting diarizer or its readiness, changed.
    pub fn publish_status(&self) {
        let Some(log) = &self.log else { return };
        let recording = self.controller.current().map(|r| r.id);
        let dictating = self.dictating.load(Ordering::SeqCst);
        let screen = self.controller.screen_default();
        let diarization = self.control.as_ref().and_then(|c| c.diarization());
        let mut published = lock(&self.published);
        let now = (recording, dictating, screen, diarization);
        if published.as_ref() == Some(&now) {
            return;
        }
        let mut data = json!({"recording": now.0, "dictating": dictating, "screenDefault": screen});
        if let Some(diarization) = &now.3 {
            data["diarization"] = json!(diarization);
        }
        if log.append(events::STATUS, None, data).is_ok() {
            *published = Some(now);
        }
    }

    /// The meeting's microphone for a dictation, or `None` without a meeting.
    pub fn open_tap(&self, on_audio: AudioSink, on_end: tap::TapEnd) -> Option<Result<Box<dyn MicStream>, String>> {
        let file = self.controller.tap()?;
        Some(tap::open_until(&file, on_audio, on_end).map(|tap| Box::new(tap) as Box<dyn MicStream>))
    }

    /// Whether a meeting records the microphone now, also while its recorder restarts.
    pub fn records_mic(&self) -> bool {
        let Some(recording) = self.controller.current() else { return false };
        let meeting = self.library().dir(&recording.id).and_then(|dir| dir.meeting().ok());
        meeting.is_some_and(|meeting| meeting.tracks.contains(&Track::Mic))
    }

    /// Stops transcribing, the watchdogs and the bridge; a recorder or screen process that records goes on.
    pub fn shutdown(&self) {
        if let Some(control) = &self.control {
            control.split.shutdown();
        }
        shutdown_all(std::mem::take(&mut *self.lock()));
        self.controller.shutdown();
        self.screen.shutdown();
        if let Some(bridge) = &self.bridge {
            bridge.stop();
        }
    }

    fn lock(&self) -> MutexGuard<'_, Vec<PipelineHandle>> {
        lock(&self.pipelines)
    }
}

/// The speakers a transcript keeps or its passages name, by id.
fn transcript_speakers(kept: Vec<Speaker>, passages: &[StoredPassage]) -> BTreeMap<String, Speaker> {
    let mut speakers: BTreeMap<String, Speaker> =
        kept.into_iter().map(|speaker| (speaker.id.clone(), speaker)).collect();
    for id in passages.iter().filter_map(|p| p.passage.speaker.as_deref()) {
        if !speakers.contains_key(id) {
            if let Some(speaker) = speaker_named(id) {
                speakers.insert(id.to_owned(), speaker);
            }
        }
    }
    speakers
}

/// The speakers the log lacks, and the logged ones the transcript no longer knows except `mic`.
fn speaker_changes(logged: &BTreeSet<String>, known: &BTreeMap<String, Speaker>) -> (Vec<Speaker>, Vec<String>) {
    let new = known.values().filter(|speaker| !logged.contains(&speaker.id)).cloned().collect();
    let gone = logged.iter().filter(|id| *id != "mic" && !known.contains_key(*id)).cloned().collect();
    (new, gone)
}

/// The speaker Voice names for an id it gave: `mic` "You", `mic-N` "Microphone N", `call-N` "Speaker N".
fn speaker_named(id: &str) -> Option<Speaker> {
    use voice_meetings::transcript::{call_number, mic_number};
    let (track, label) = if id == "mic" {
        (Track::Mic, "You".to_owned())
    } else if let Some(n) = mic_number(id) {
        (Track::Mic, format!("Microphone {n}"))
    } else {
        (Track::Call, format!("Speaker {}", call_number(id)?))
    };
    Some(Speaker { id: id.to_owned(), track, label })
}

/// Shuts pipelines down side by side: each may wait up to 5 s for a recognition call.
fn shutdown_all(pipelines: Vec<PipelineHandle>) {
    let waits: Vec<_> = pipelines.into_iter().map(|p| thread::spawn(move || p.shutdown())).collect();
    for wait in waits {
        let _ = wait.join();
    }
}

/// Decision 10's gate: transcription runs with Orukeet, a local server or consent for the saved provider and host.
pub fn transcription_allowed(cfg: &Config) -> Result<(), String> {
    match cfg.meeting_consent() {
        ConsentState::NotNeeded | ConsentState::Granted => Ok(()),
        ConsentState::Required { label, host, mode, .. } => {
            // Transcription never asks for `batch`, which is diarization's; it reads as sending.
            let what = match mode {
                ConsentMode::Windows | ConsentMode::Batch => "sending",
                ConsentMode::Stream => "streaming",
            };
            Err(format!(
                "Transcription waits until you allow {what} meeting audio to {label} at {host} in Settings > Meetings > Transcription."
            ))
        }
    }
}
