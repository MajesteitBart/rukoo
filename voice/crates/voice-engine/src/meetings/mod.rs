//! Meetings: the recorder controller, the screen supervisor, the bridge for Rukoo, and the
//! voice-meetings pipelines that transcribe each meeting and send its events.

pub mod bridge;
pub mod controller;
pub mod diarization;
pub mod screen;
pub mod split;
pub mod tap;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use serde_json::json;
use voice_bridge::EventLog;
use voice_core::config::{Config, ConsentMode, Retention};
use voice_core::consent::ConsentState;
use voice_meetings::{LabelStatus, Pipeline, PipelineHandle};
use voice_protocol::{MeetingState, ScreenMode, Speaker, StatusDiarization, Track};

pub use voice_meetings::{Library, PipelineOptions, PipelineState, Swept};

/// Wall time in ms.
pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

use self::bridge::{Bridge, Control};
use self::controller::Controller;
use self::screen::ScreenSupervisor;
use self::split::{Diarizers, SplitService};
use crate::media::MediaService;
use crate::services::{AudioSink, MicStream};

/// The watchdog can sleep here without keeping its owning service alive.
struct WatchSlot<T> {
    live: Mutex<Option<T>>,
    changed: std::sync::Condvar,
    stopped: AtomicBool,
}

impl<T> WatchSlot<T> {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            live: Mutex::new(None),
            changed: Default::default(),
            stopped: AtomicBool::new(false),
        })
    }

    fn wait_for_live(&self) -> bool {
        let slot = self.live.lock().unwrap_or_else(PoisonError::into_inner);
        let _slot = self
            .changed
            .wait_while(slot, |slot| {
                slot.is_none() && !self.stopped.load(Ordering::SeqCst)
            })
            .unwrap_or_else(PoisonError::into_inner);
        !self.stopped.load(Ordering::SeqCst)
    }

    fn stop(&self) {
        let _slot = self.live.lock().unwrap_or_else(PoisonError::into_inner);
        self.stopped.store(true, Ordering::SeqCst);
        self.changed.notify_all();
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
    /// Meetings a pipeline followed in this run, since newer text last replaced theirs, for
    /// [`Meetings::settle_pulled`].
    followed: Mutex<std::collections::HashSet<String>>,
    /// Meetings whose transcript newer text from another computer replaces now: no pipeline
    /// follows them meanwhile. Changed only while `pipelines` is held.
    replacing: Mutex<std::collections::HashSet<String>>,
}

/// What the last `status` event said: recording, dictating, the screen default, the
/// post-meeting diarizer, and on macOS which Rukoo the screen recording keeps in.
type Published = (
    Option<String>,
    bool,
    ScreenMode,
    Option<StatusDiarization>,
    Option<voice_protocol::RukooWindowsReport>,
);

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
            (Some(log), Some(control), Some(path)) => Some(Arc::new(Bridge::start(
                log.clone(),
                Arc::clone(control),
                path,
                version,
            ))),
            _ => None,
        };
        // The start handshake waits for the Rukoo clients connected now, or for one that was.
        let weak = bridge.as_ref().map(Arc::downgrade);
        screen.set_rukoo_clients(Box::new(move || {
            weak.as_ref()
                .and_then(std::sync::Weak::upgrade)
                .map_or((0, false), |bridge| {
                    (bridge.rukoo_clients(), bridge.rukoo_seen())
                })
        }));
        let weak = bridge.as_ref().map(Arc::downgrade);
        screen.set_protection_clients(Box::new(move || {
            weak.as_ref()
                .and_then(std::sync::Weak::upgrade)
                .map_or_else(Vec::new, |bridge| bridge.protection_clients())
        }));
        // On macOS the screen process leaves every connected Rukoo's windows out of its capture,
        // and keeps those of a Rukoo whose user turned hiding off.
        #[cfg(target_os = "macos")]
        let weak = bridge.as_ref().map(Arc::downgrade);
        #[cfg(target_os = "macos")]
        screen.set_exclude_pids(Box::new(move || {
            let windows = weak
                .as_ref()
                .and_then(std::sync::Weak::upgrade)
                .map(|bridge| bridge.rukoo_windows())
                .unwrap_or_default();
            voice_screen_files::exclude::Exclusions::new(windows.hidden, windows.shown)
        }));
        Meetings {
            controller,
            screen,
            log,
            bridge,
            control,
            dictating,
            pipelines: Mutex::new(Vec::new()),
            published: Mutex::new(None),
            followed: Mutex::new(std::collections::HashSet::new()),
            replacing: Mutex::new(std::collections::HashSet::new()),
        }
    }

    /// What Rukoo's commands reach, for tests that call it without a socket.
    pub fn control(&self) -> Option<Arc<Control>> {
        self.control.clone()
    }

    pub fn library(&self) -> &Library {
        self.controller.library()
    }

    pub fn rukoo_connected(&self) -> bool {
        self.bridge.as_ref().is_some_and(|b| b.rukoo().connected())
    }

    /// Transcribes a meeting and sends its events to Rukoo: one pipeline per meeting at a time.
    /// A pipeline resumes from `transcript.db`, so following a meeting again never repeats an
    /// event.
    pub fn follow(&self, id: &str, opts: PipelineOptions) {
        let Some(log) = &self.log else {
            return;
        };
        let Some(dir) = self.library().dir(id) else {
            return;
        };
        let mut pipelines = self.lock();
        if self.is_replacing(id) {
            // Followed again once the newer text is in place.
            return;
        }
        pipelines.retain(|p| !p.state().is_final());
        self.followed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id.to_owned());
        if pipelines.iter().any(|p| p.meeting() == id) {
            return;
        }
        pipelines.push(Pipeline::start(dir, log.clone(), opts));
    }

    fn is_replacing(&self, id: &str) -> bool {
        self.replacing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains(id)
    }

    /// Meetings that came from the bucket or changed from there, with voice-sync's
    /// [`PULLED`](voice_sync::pull::PULLED) file: each is followed again until its pipeline
    /// finished and the event log has its outcome, and then the file goes. A Voice that quit after
    /// a pull put a meeting in place, but before Rukoo could get all of it, sends the rest at its
    /// next start.
    pub fn settle_pulled(&self, follow: impl Fn(&str)) {
        let Some(log) = &self.log else {
            return;
        };
        for dir in self.library().dirs() {
            let marker = dir.path().join(voice_sync::pull::PULLED);
            if !marker.is_file() {
                continue;
            }
            let id = dir.id().as_str();
            // Decided and done under the pipelines' lock, which a replacement takes to begin: it
            // can't start in between.
            let needs_follow = {
                let pipelines = self.lock();
                let following = pipelines
                    .iter()
                    .any(|p| p.meeting() == id && !p.state().is_final());
                if following || self.is_replacing(id) {
                    continue;
                }
                let followed = self
                    .followed
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .contains(id);
                let ended = log
                    .latest(id, voice_protocol::events::MEETING_STATE)
                    .ok()
                    .flatten()
                    .is_some_and(|s| matches!(s.data["state"].as_str(), Some("done" | "failed")));
                if followed && ended {
                    // It can write the transcript: no split meanwhile.
                    let reserved = self
                        .control
                        .as_ref()
                        .is_none_or(|control| control.split.begin_replace(id));
                    if reserved {
                        let sent = self.reconcile_replaced(id);
                        if let Some(control) = &self.control {
                            control.split.end_replace(id);
                        }
                        if sent {
                            if let Err(e) = std::fs::remove_file(&marker) {
                                log::warn!(
                                    "meeting: {id}: can't mark a pulled meeting as sent: {e}"
                                );
                            }
                        }
                    }
                    false
                } else {
                    true
                }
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
            let (stop, keep) = std::mem::take(&mut *pipelines)
                .into_iter()
                .partition(|p| p.meeting() == id);
            *pipelines = keep;
            stop
        };
        shutdown_all(stopping);
    }

    /// Holds off whatever reads or writes the meeting's transcript while newer text replaces it: a
    /// pipeline, a split, and settling its [`PULLED`](voice_sync::pull::PULLED) file. False while
    /// it records or a split of it runs. [`Meetings::end_replace`] lets them go on.
    pub fn begin_replace(&self, id: &str) -> bool {
        let _pipelines = self.lock();
        if self.controller.current().is_some_and(|r| r.id == id) {
            return false;
        }
        if !self
            .control
            .as_ref()
            .is_none_or(|control| control.split.begin_replace(id))
        {
            return false;
        }
        self.replacing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id.to_owned());
        // A pipeline that followed the old text doesn't count for the new.
        self.followed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(id);
        true
    }

    pub fn end_replace(&self, id: &str) {
        let _pipelines = self.lock();
        self.replacing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(id);
        if let Some(control) = &self.control {
            control.split.end_replace(id);
        }
    }

    /// After newer text from another computer replaced a meeting's transcript, what Rukoo has of
    /// its passages follows the transcript. The log is read the way Rukoo and `meeting.get` read
    /// it: a passage counts at its highest revision, a later one at the same revision replaces it,
    /// and a removal drops it. Then each transcript passage Rukoo lacks or has in other words goes
    /// out. One whose revision is lower than the one Rukoo has, as when this computer changed it
    /// too, would be ignored: it gets the next revision here first, in the transcript too, so its
    /// words win everywhere and the user's correction of it stays. A passage the transcript lacks is
    /// removed. Nothing may write the transcript meanwhile. True when the log holds all of it.
    ///
    /// Speakers follow the same way, as a `speaker` the log didn't take back with a
    /// `speaker.removed` counts: each speaker the transcript keeps or its passages name that
    /// Rukoo lacks goes out before the passages, and each one Rukoo has that the transcript no
    /// longer knows, as after the other computer diarized a track again, is removed after them.
    /// The microphone's user, `mic`, always stays.
    pub fn reconcile_replaced(&self, id: &str) -> bool {
        let (Some(log), Some(dir)) = (&self.log, self.library().dir(id)) else {
            return false;
        };
        let Ok((_, stored)) = log.meeting_events(id) else {
            return false;
        };
        let revision = |v: &serde_json::Value| v["revision"].as_u64().unwrap_or(0);
        let mut sent: std::collections::BTreeMap<String, serde_json::Value> =
            std::collections::BTreeMap::new();
        let mut speakers_sent = std::collections::BTreeSet::new();
        for event in stored {
            let Some(passage) = event.data["id"].as_str().map(str::to_owned) else {
                continue;
            };
            match event.event.as_str() {
                voice_protocol::events::PASSAGE => {
                    if sent
                        .get(&passage)
                        .is_none_or(|old| revision(&event.data) >= revision(old))
                    {
                        sent.insert(passage, event.data);
                    }
                }
                voice_protocol::events::PASSAGE_REMOVED => {
                    sent.remove(&passage);
                }
                voice_protocol::events::SPEAKER => {
                    speakers_sent.insert(passage);
                }
                voice_protocol::events::SPEAKER_REMOVED => {
                    speakers_sent.remove(&passage);
                }
                _ => {}
            }
        }
        let transcript = match voice_meetings::Transcript::open(dir.path()) {
            Ok(transcript) => transcript,
            Err(e) => {
                log::warn!("meeting: {id}: can't read the newer transcript: {e}");
                return false;
            }
        };
        let (passages, kept) = match transcript
            .passages()
            .and_then(|p| Ok((p, transcript.speakers()?)))
        {
            Ok(read) => read,
            Err(e) => {
                log::warn!("meeting: {id}: can't read the newer transcript: {e}");
                return false;
            }
        };
        let mut ok = true;
        let (new_speakers, gone_speakers) =
            speaker_changes(&speakers_sent, &transcript_speakers(kept, &passages));
        for speaker in &new_speakers {
            if let Err(e) = log.append(voice_protocol::events::SPEAKER, Some(id), json!(speaker)) {
                log::warn!("meeting: {id}: can't send a speaker of the newer text: {e}");
                ok = false;
            }
        }
        let mut present = std::collections::HashSet::new();
        for stored in passages {
            let mut passage = stored.passage;
            present.insert(passage.id.clone());
            let Ok(data) = serde_json::to_value(&passage) else {
                continue;
            };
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
            let Ok(data) = serde_json::to_value(&passage) else {
                continue;
            };
            if let Err(e) = log.append(voice_protocol::events::PASSAGE, Some(id), data) {
                log::warn!("meeting: {id}: can't send what newer text changed: {e}");
                ok = false;
            }
        }
        for passage in sent.keys().filter(|p| !present.contains(*p)) {
            if let Err(e) = log.append(
                voice_protocol::events::PASSAGE_REMOVED,
                Some(id),
                json!({ "id": passage }),
            ) {
                log::warn!("meeting: {id}: can't send a removed passage: {e}");
                ok = false;
            }
        }
        for speaker in &gone_speakers {
            if let Err(e) = log.append(
                voice_protocol::events::SPEAKER_REMOVED,
                Some(id),
                json!({ "id": speaker }),
            ) {
                log::warn!("meeting: {id}: can't send a removed speaker: {e}");
                ok = false;
            }
        }
        ok
    }

    /// Meetings that stopped but aren't transcribed: the app quit while they were processing,
    /// or their transcription failed. The next start tries again.
    pub fn unfinished(&self) -> Vec<String> {
        self.library()
            .list(usize::MAX)
            .into_iter()
            .filter(|m| matches!(m.state, MeetingState::Processing | MeetingState::Failed))
            .map(|m| m.id.into_string())
            .collect()
    }

    pub(crate) fn following(&self) -> bool {
        self.lock().iter().any(|p| !p.state().is_final())
    }

    /// The meetings a pipeline follows now, with what each is doing.
    pub fn pipelines(&self) -> Vec<(String, PipelineState)> {
        self.lock()
            .iter()
            .map(|p| (p.meeting().to_string(), p.state()))
            .collect()
    }

    /// What speaker labels do in each meeting a pipeline still transcribes, for Settings.
    pub fn labels(&self) -> Vec<(String, LabelStatus)> {
        self.lock()
            .iter()
            .filter(|p| !p.state().is_final())
            .map(|p| (p.meeting().to_string(), p.labels()))
            .collect()
    }

    /// Lets every pipeline look again now, for instance after the user gave consent.
    pub fn wake(&self) {
        for pipeline in self.lock().iter() {
            pipeline.wake();
        }
    }

    /// Starts every running pipeline again with new options, after the meeting provider or its
    /// words changed. Blocks while the old ones finish a recognition call (up to 5 s each).
    pub fn restart(&self, options: impl Fn() -> PipelineOptions) {
        let old = std::mem::take(&mut *self.lock());
        let ids: Vec<String> = old
            .iter()
            .filter(|p| !p.state().is_final())
            .map(|p| p.meeting().to_string())
            .collect();
        shutdown_all(old);
        for id in ids {
            self.follow(&id, options());
        }
    }

    /// Removes the audio and screen media of meetings whose retention ran out (Ownkey's rule;
    /// voice-meetings), except where `hold` says bucket sync still needs it.
    pub fn sweep(&self, retention: Retention, hold: impl Fn(&str) -> bool) -> Swept {
        match &self.log {
            Some(log) => voice_meetings::retention_sweep_holding(
                self.library(),
                log,
                |_| retention,
                hold,
                now_ms(),
            ),
            None => Swept::default(),
        }
    }

    pub fn set_dictating(&self, on: bool) {
        self.dictating.store(on, Ordering::SeqCst);
        self.publish_status();
    }

    pub fn dictating(&self) -> bool {
        self.dictating.load(Ordering::SeqCst)
    }

    /// A `status` event when what Voice is doing changed, or the diarizer Rukoo's post-meeting
    /// buttons would use, or whether it can run. The log keeps only the newest one.
    pub fn publish_status(&self) {
        let Some(log) = &self.log else {
            return;
        };
        let recording = self.controller.current().map(|r| r.id);
        let dictating = self.dictating();
        let screen = self.controller.screen_default();
        let diarization = self.control.as_ref().and_then(|c| c.diarization());
        // On macOS, which Rukoo the screen recording keeps in.
        let windows = self.screen.rukoo_windows();
        let mut published = self
            .published
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let now = (recording, dictating, screen, diarization, windows);
        if published.as_ref() == Some(&now) {
            return;
        }
        let mut data = json!({"recording": now.0, "dictating": dictating, "screenDefault": screen});
        if let Some(diarization) = &now.3 {
            data["diarization"] = json!(diarization);
        }
        if let Some(windows) = &now.4 {
            data["rukooWindows"] = json!(windows);
        }
        if log
            .append(voice_protocol::events::STATUS, None, data)
            .is_ok()
        {
            *published = Some(now);
        }
    }

    /// The meeting's microphone for a dictation, or `None` without a meeting.
    pub fn open_tap(
        &self,
        on_audio: AudioSink,
        on_end: tap::TapEnd,
    ) -> Option<Result<Box<dyn MicStream>, String>> {
        let file = self.controller.tap()?;
        Some(
            tap::open_until(&file, on_audio, on_end).map(|tap| Box::new(tap) as Box<dyn MicStream>),
        )
    }

    /// Whether a meeting records the microphone now, also while its recorder restarts.
    pub fn records_mic(&self) -> bool {
        let Some(recording) = self.controller.current() else {
            return false;
        };
        self.library()
            .dir(&recording.id)
            .and_then(|dir| dir.meeting().ok())
            .is_some_and(|meeting| meeting.tracks.contains(&Track::Mic))
    }

    /// Stops transcribing, the watchdogs and the bridge. A recorder or screen process that
    /// records goes on.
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

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<PipelineHandle>> {
        self.pipelines
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

/// The speakers a transcript knows, by id: those it keeps, and those its passages name, with the
/// label Voice gives each id (`mic` "You", `mic-N` "Microphone N", `call-N` "Speaker N").
fn transcript_speakers(
    kept: Vec<Speaker>,
    passages: &[voice_meetings::transcript::StoredPassage],
) -> std::collections::BTreeMap<String, Speaker> {
    let mut speakers: std::collections::BTreeMap<String, Speaker> = kept
        .into_iter()
        .map(|speaker| (speaker.id.clone(), speaker))
        .collect();
    for id in passages.iter().filter_map(|p| p.passage.speaker.as_deref()) {
        if !speakers.contains_key(id) {
            if let Some(speaker) = speaker_named(id) {
                speakers.insert(id.to_owned(), speaker);
            }
        }
    }
    speakers
}

/// What Rukoo's speakers need once newer text replaced a transcript: a `speaker` for each one the
/// transcript knows that the log doesn't have (`logged`), and a `speaker.removed` for each logged
/// one the transcript no longer knows. The microphone's user, `mic`, always stays.
fn speaker_changes(
    logged: &std::collections::BTreeSet<String>,
    known: &std::collections::BTreeMap<String, Speaker>,
) -> (Vec<Speaker>, Vec<String>) {
    let new = known
        .values()
        .filter(|speaker| !logged.contains(&speaker.id))
        .cloned()
        .collect();
    let gone = logged
        .iter()
        .filter(|id| *id != "mic" && !known.contains_key(*id))
        .cloned()
        .collect();
    (new, gone)
}

/// The speaker event Voice sends for a speaker id it gave, or `None` for an id it never gives.
fn speaker_named(id: &str) -> Option<Speaker> {
    use voice_meetings::transcript::{call_number, mic_number};
    let (track, label) = if id == "mic" {
        (Track::Mic, "You".to_owned())
    } else if let Some(n) = mic_number(id) {
        (Track::Mic, format!("Microphone {n}"))
    } else {
        (Track::Call, format!("Speaker {}", call_number(id)?))
    };
    Some(Speaker {
        id: id.to_owned(),
        track,
        label,
    })
}

/// Shuts pipelines down side by side: each may wait up to 5 s for a recognition call.
fn shutdown_all(pipelines: Vec<PipelineHandle>) {
    let waits: Vec<_> = pipelines
        .into_iter()
        .map(|p| thread::spawn(move || p.shutdown()))
        .collect();
    for wait in waits {
        let _ = wait.join();
    }
}

/// Decision 10's gate for a meeting's transcription: allowed with Orukeet, a local server or
/// valid consent for the saved provider and host; otherwise it waits and says why.
pub fn transcription_allowed(cfg: &Config) -> Result<(), String> {
    match cfg.meeting_consent() {
        ConsentState::NotNeeded | ConsentState::Granted => Ok(()),
        ConsentState::Required {
            label, host, mode, ..
        } => {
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

#[cfg(test)]
mod tests {
    use super::*;
    use voice_core::config::{Consent, ConsentMode};

    fn passage(
        id: &str,
        track: Track,
        speaker: Option<&str>,
    ) -> voice_meetings::transcript::StoredPassage {
        voice_meetings::transcript::StoredPassage {
            passage: voice_protocol::Passage {
                id: id.into(),
                track,
                speaker: speaker.map(str::to_owned),
                start: 0,
                end: 1000,
                text: "Words.".into(),
                revision: 1,
                dictation: false,
                language: None,
            },
            tokens: Vec::new(),
        }
    }

    #[test]
    fn newer_text_from_another_computer_brings_its_speakers_along() {
        // The other computer diarized the call again: `call-1` lost its passages there, `call-3`
        // is new, and its transcript still keeps `mic` and `call-2`.
        let kept = vec![
            speaker_named("mic").unwrap(),
            speaker_named("call-2").unwrap(),
        ];
        let passages = [
            passage("mic-000000000", Track::Mic, Some("mic")),
            passage("call-000001000", Track::Call, Some("call-2")),
            passage("call-000002000", Track::Call, Some("call-3")),
            passage("call-000003000", Track::Call, None),
        ];
        let known = transcript_speakers(kept, &passages);
        assert_eq!(
            known.keys().map(String::as_str).collect::<Vec<_>>(),
            ["call-2", "call-3", "mic"]
        );
        // Rukoo has `mic`, `call-1` and `call-2`.
        let logged: std::collections::BTreeSet<String> = ["mic", "call-1", "call-2"]
            .into_iter()
            .map(String::from)
            .collect();
        let (new, gone) = speaker_changes(&logged, &known);
        assert_eq!(
            new,
            [Speaker {
                id: "call-3".into(),
                track: Track::Call,
                label: "Speaker 3".into(),
            }]
        );
        assert_eq!(gone, ["call-1"]);
        // `mic` stays, also when the transcript doesn't name it.
        let (_, gone) = speaker_changes(&logged, &Default::default());
        assert_eq!(gone, ["call-1", "call-2"]);
    }

    #[test]
    fn a_speaker_the_newer_text_names_gets_voice_s_label() {
        let named = |id: &str| speaker_named(id).map(|s| (s.track, s.label));
        assert_eq!(named("mic"), Some((Track::Mic, "You".into())));
        assert_eq!(named("mic-3"), Some((Track::Mic, "Microphone 3".into())));
        assert_eq!(named("call-1"), Some((Track::Call, "Speaker 1".into())));
        assert_eq!(named("call-12"), Some((Track::Call, "Speaker 12".into())));
        for unknown in ["mic-1", "call-0", "guest", ""] {
            assert_eq!(named(unknown), None, "{unknown}");
        }
    }

    #[test]
    fn transcription_waits_for_consent_but_never_for_orukeet() {
        let mut cfg = Config::defaults(false);
        assert_eq!(transcription_allowed(&cfg), Ok(()));
        cfg.switch_meeting_provider("mistral");
        cfg.meetings_audio_model = "voxtral-mini-latest".into();
        let waiting = transcription_allowed(&cfg).unwrap_err();
        assert!(waiting.contains("Mistral at api.mistral.ai"), "{waiting}");
        cfg.meetings_transcription_consent = Some(Consent {
            provider: "mistral".into(),
            host: "api.mistral.ai".into(),
            mode: ConsentMode::Windows,
        });
        assert_eq!(transcription_allowed(&cfg), Ok(()));
        // Another host needs consent again.
        cfg.meetings_audio_endpoint = "https://eu.mistral.example/v1/audio/transcriptions".into();
        assert!(transcription_allowed(&cfg).is_err());
        // A server on this computer needs none.
        cfg.switch_meeting_provider("custom");
        cfg.meetings_audio_endpoint = "http://127.0.0.1:1234/v1/audio/transcriptions".into();
        assert_eq!(transcription_allowed(&cfg), Ok(()));
    }
}
