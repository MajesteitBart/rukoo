//! The engine's shared state and the [`EngineApi`] the app drives.

use crate::meetings::now_ms;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard, OnceLock, PoisonError, RwLock, Weak};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use voice_bridge::ControlError;
use voice_core::config::{self as core_config, Config};
use voice_core::local::ModelRegistry;
use voice_core::providers::stream;
use voice_core::{Hints, ProviderError, Recognized, SpeechToText};
use voice_input::Key;
use voice_meetings::{Labels, StreamOptions};
use voice_protocol::events::MEETING_STATE;
use voice_protocol::{ScreenMode, StartArgs, StartedBy};
use voice_screen_files::policy::{Part, Reason};

use crate::api::{
    ApiError, EngineApi, EngineOptions, Folder, Locale, Notification, PillSnapshot, StopReason, Theme, TrayState,
    UiOptions, UiSink,
};
use crate::dictation::{self, Dictation};
use crate::media::MediaService;
use crate::meetings::controller::{CallSound, Change, NOTIFY_MEETING};
use crate::meetings::diarization::{self, CurrentConfig, PostMeeting};
use crate::meetings::screen::ScreenChange;
use crate::meetings::{Meetings, PipelineOptions};
#[cfg(target_os = "macos")]
use crate::permissions::PermissionState;
use crate::pill::{notices, Looks, MeetingPhase, PillDriver, ACTION_HOLD, DROP_HOLD, MOVED_HOLD};
use crate::platform::CHIME_COOLDOWN;
use crate::services::Services;
use crate::settings::{self, SettingsRuntime};
use crate::sync::{self, SyncRuntime};

pub(crate) struct Core {
    pub opts: EngineOptions,
    pub svc: Services,
    pub sink: Arc<dyn UiSink>,
    config: RwLock<Arc<Config>>,
    /// Settings changes one at a time, so two saves can't undo each other.
    writing: Mutex<()>,
    pub pill: PillDriver,
    pub dictation: Dictation,
    pub settings: SettingsRuntime,
    pub meetings: Meetings,
    /// Bucket sync; `None` when its store didn't open, and Voice runs without it.
    pub sync: Option<Arc<voice_sync::BucketSync>>,
    pub sync_rt: SyncRuntime,
    pub media: Arc<MediaService>,
    shutting_down: AtomicBool,
    last_chime: Mutex<Option<Instant>>,
    /// What Settings > Rukoo and Speaker labels last showed, to tell when they change.
    rukoo: Mutex<Value>,
    labels: Mutex<Value>,
    /// The last meeting's id and its call track as the recorder's silence check saw it.
    call_sound: Mutex<Option<(String, CallSound)>>,
    pub settings_seq: AtomicU64,
    /// Only Settings' states read the privacy permissions, so Voice doesn't call TCC before it opens.
    settings_open: AtomicBool,
    /// Settings states go out one at a time, each built after its `seq` was given.
    emitting: Mutex<()>,
    /// The engine itself, for work that outlives a call: set once by `start_with`.
    this: OnceLock<Weak<Core>>,
}

pub(crate) struct Parts {
    pub config: Config,
    pub meetings: Meetings,
    pub settings: SettingsRuntime,
    pub sync: Option<Arc<voice_sync::BucketSync>>,
    pub media: Arc<MediaService>,
}

impl Core {
    pub fn new(opts: EngineOptions, svc: Services, sink: Arc<dyn UiSink>, parts: Parts) -> Core {
        let Parts { config, meetings, settings, sync, media } = parts;
        let looks = looks(&opts, &svc, &config);
        Core {
            pill: PillDriver::new(looks, Arc::clone(&sink)),
            dictation: Dictation::new(&config, opts.dev_mode),
            config: RwLock::new(Arc::new(config)),
            writing: Mutex::new(()),
            settings,
            meetings,
            sync,
            sync_rt: SyncRuntime::default(),
            media,
            opts,
            svc,
            sink,
            shutting_down: AtomicBool::new(false),
            last_chime: Mutex::new(None),
            rukoo: Mutex::new(Value::Null),
            labels: Mutex::new(Value::Null),
            call_sound: Mutex::new(None),
            settings_seq: AtomicU64::new(1),
            settings_open: AtomicBool::new(false),
            emitting: Mutex::new(()),
            this: OnceLock::new(),
        }
    }

    pub fn set_this(self: &Arc<Self>) {
        let _ = self.this.set(Arc::downgrade(self));
    }

    pub fn config(&self) -> Arc<Config> {
        Arc::clone(&self.config.read().unwrap_or_else(PoisonError::into_inner))
    }

    pub fn shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::SeqCst)
    }

    pub fn key_down(&self, key: Key) -> bool {
        self.svc.key_state.as_ref().map_or_else(|| voice_input::is_key_down(key), |state| state(key))
    }

    pub fn registry(&self, cfg: &Config) -> ModelRegistry {
        ModelRegistry::for_config(&self.opts.data_dir, cfg).with_ownkey_models(self.svc.ownkey_models.clone())
    }

    pub fn notify(&self, title_key: &str, body: String) {
        if !self.shutting_down() {
            self.sink.notify(Notification { title_key: title_key.to_string(), body, body_key: None });
        }
    }

    /// A notification whose body has a catalog string; `english` is the fallback.
    fn notify_keyed(&self, title_key: &str, body_key: &str, english: &str) {
        if !self.shutting_down() {
            let body_key = Some(body_key.to_string());
            self.sink.notify(Notification { title_key: title_key.to_string(), body: english.to_string(), body_key });
        }
    }

    /// The ready chime, read from the live settings as Ownkey did, at most every 0.2 s.
    pub fn play_chime(&self) {
        if !self.config().ready_chime {
            return;
        }
        let mut last = lock(&self.last_chime);
        if last.is_some_and(|at| at.elapsed() < CHIME_COOLDOWN) {
            return;
        }
        *last = Some(Instant::now());
        drop(last);
        self.svc.chime.play();
    }

    /// Checks, saves `config.json`, then applies the change everywhere; a failure keeps the old settings.
    pub fn commit(&self, change: impl FnOnce(&mut Config) -> Result<(), ApiError>) -> Result<(), ApiError> {
        let _writing = lock(&self.writing);
        let old = self.config();
        let mut next = (*old).clone();
        change(&mut next)?;
        if next == *old {
            return Ok(());
        }
        next.save(&self.opts.data_dir)
            .map_err(|e| ApiError::new("failed", format!("Voice couldn't save Settings: {e}")))?;
        *self.config.write().unwrap_or_else(PoisonError::into_inner) = Arc::new(next.clone());
        self.apply(&old, &next);
        self.settings_changed();
        Ok(())
    }

    fn apply(&self, old: &Config, new: &Config) {
        self.svc.speech.set_speaker_gpu(new.meetings_speakers_gpu);
        self.dictation.apply(new, self.opts.dev_mode);
        self.svc.speech.local_configure(self.registry(new), new.idle_timeout());
        // Switching away from Orukeet frees its memory, unless meetings still use it.
        if old.audio_provider == "orukeet"
            && new.audio_provider != "orukeet"
            && new.meeting_audio().provider != "orukeet"
        {
            self.svc.speech.local_unload();
        }
        if old.meeting_audio() != new.meeting_audio() || old.meeting_hints() != new.meeting_hints() {
            // The pipelines start again on the new provider where transcript.db says; a shutdown waits for its call.
            if let Some(core) = self.this.get().and_then(Weak::upgrade) {
                spawn("meeting-restart", move || core.meetings.restart(|| core.pipeline_options()));
            }
        } else if old.meetings_transcription_consent != new.meetings_transcription_consent {
            // Decision 10: transcription waited for this; it needn't wait for the next poll.
            self.meetings.wake();
        }
        // Keep audio and the screen apply to meetings started from now on.
        self.meetings.library().set_retention(new.meetings_retention);
        if old.meetings_screen != new.meetings_screen {
            self.meetings.controller.set_screen(screen_mode(new), self.meetings.screen.available());
            self.meetings.publish_status();
        }
        self.media.cache().set_limit(sync::cache_limit(new, self.svc.sync_timing.cache_gb));
        if sync::cache_choice(old) != sync::cache_choice(new) {
            self.sync_rt.sweep_soon();
        }
        if old.extra.get(sync::SYNC_KEY) != new.extra.get(sync::SYNC_KEY) {
            sync::configure_sync(self, new);
            // Held media may go once sync is switched off; a changed field or secret only pauses uploads.
            if sync::switch_on(old) && !sync::switch_on(new) {
                self.sync_rt.sweep_soon();
            }
        }
        let before = looks(&self.opts, &self.svc, old);
        let after = looks(&self.opts, &self.svc, new);
        if before != after || old.pill_hide_from_capture != new.pill_hide_from_capture {
            self.pill.update(|p, _| p.set_looks(after));
            self.sink.ui_changed();
        }
    }

    /// Sends the whole Settings state with a new `seq`, one at a time, so a state built from older
    /// Settings never carries the newest `seq` (API.md). Callers hold none of the locks it reads.
    pub fn settings_changed(&self) {
        if self.shutting_down() {
            return;
        }
        // Any Settings change can change the diarizer post-meeting buttons use; it goes out when it differs.
        self.meetings.publish_status();
        let _emitting = lock(&self.emitting);
        self.settings_seq.fetch_add(1, Ordering::SeqCst);
        self.sink.settings(settings::state(self, self.settings_open()));
    }

    /// The Settings window was built or shown again: states carry the permissions, and it gets one.
    pub fn settings_opened(&self) {
        self.settings_open.store(true, Ordering::SeqCst);
        self.settings_changed();
    }

    pub fn settings_closed(&self) {
        self.settings_open.store(false, Ordering::SeqCst);
    }

    pub fn settings_open(&self) -> bool {
        self.settings_open.load(Ordering::SeqCst)
    }

    pub fn looks(&self) -> Looks {
        looks(&self.opts, &self.svc, &self.config())
    }

    /// The diarizer `speakers.diarize` would use now, and why it can't run.
    pub fn post_meeting(&self) -> PostMeeting {
        diarization::post_meeting(&self.config(), &self.svc.speech.speaker_availability())
    }

    /// Re-reads the system's theme and language: the pill and Settings learn a look from nowhere else.
    pub fn refresh_looks(&self) {
        let now = self.looks();
        if self.pill.read(|p| p.looks()) == now {
            return;
        }
        self.pill.update(|p, _| p.set_looks(now));
        self.sink.ui_changed();
        self.settings_changed();
    }

    pub fn tray(&self) -> TrayState {
        let recording = self.meetings.controller.current();
        TrayState {
            rolling: self.meetings.controller.rolling_active(),
            meeting: recording.as_ref().map(|r| if r.paused { "paused" } else { "recording" }.to_string()),
            meeting_at_ms: recording.map(|r| r.at_ms),
            status: None,
        }
    }

    /// A click on the pill's stop button or the stop key: the first asks, the second stops.
    pub fn stop_clicked(self: &Arc<Self>) {
        if !self.pill.update(|p, now| p.stop_click(now)) {
            return;
        }
        // The click comes from the app's window thread; stopping waits for the recorder.
        let core = Arc::clone(self);
        spawn("stop-meeting", move || {
            if let Err(e) = core.meetings.controller.stop(None, "user") {
                core.notify(NOTIFY_MEETING, format!("The meeting couldn't be stopped: {}", e.message));
            }
        });
    }

    /// How meetings are transcribed now: provider, dictionary hints, speaker labels and decision 10's consent.
    pub fn pipeline_options(self: &Arc<Self>) -> PipelineOptions {
        let (cfg, speech) = (self.config(), &self.svc.speech);
        let audio = cfg.meeting_audio();
        // A missing key or model: the pipeline retries and reports this reason if it still fails.
        let mut opts = speech
            .meeting_recognizer(&audio)
            .unwrap_or_else(|error| PipelineOptions::new(Arc::new(Unavailable(error))));
        opts.hints = cfg.meeting_hints();
        // A development copy logs how long the speaker worker's calls take (spec 7).
        opts.speakers.log_calls = self.opts.dev_mode;
        let weak = Arc::downgrade(self);
        let current: CurrentConfig = Arc::new(move || weak.upgrade().map(|core| core.config()));
        // Only a meeting choosing its label mode reads the switch; the diarizer comes with it off too, so
        // a restarted pipeline keeps a meeting's labels. No engine ever stands in for another.
        opts.live_speakers = cfg.meetings_live_speakers;
        if stream::has_built_in_diarization(&audio) {
            // The provider's stream labels the call; without one the pipeline waits with its choice.
            opts.labels = Labels::Off { reason: voice_meetings::STREAM_REASON.into() };
            let hints = cfg.meeting_hints();
            let stream = speech.streaming(&audio).map(|speech| StreamOptions {
                speech,
                diarize: cfg.meetings_live_speakers,
                delay_ms: STREAM_DELAY_MS,
                language: hints.language,
                context_bias: hints.vocabulary,
            });
            match stream {
                Ok(stream) => opts.stream = Some(stream),
                // No key: windows fail with that reason, and a key added later still streams.
                Err(error) => {
                    opts.stt = Arc::new(Unavailable(error));
                    opts.timed = None;
                }
            }
        } else if cfg.diarization_config().is_cloud() {
            // pyannoteAI's live stream reads the Settings again from `current` at every step.
            opts.labels = diarization::cloud_labels(&cfg, speech, current);
        } else {
            opts.labels = match speech.diarizer() {
                Ok(diarizer) => Labels::Local { diarizer },
                Err(unavailable) => Labels::Off { reason: unavailable.code().into() },
            };
        }
        let weak = Arc::downgrade(self);
        opts.transcription_allowed = Arc::new(move || {
            let Some(core) = weak.upgrade() else { return Err("Voice is quitting.".into()) };
            let cfg = core.config();
            // No audio goes to a provider the Settings no longer name; a restart is on its way.
            if cfg.meeting_audio() != audio {
                return Err("The meeting provider changed; transcription starts again.".into());
            }
            crate::meetings::transcription_allowed(&cfg)
        });
        // A failed meeting a pipeline takes up again, at Voice's start too, is held against diarizations of it until
        // that pipeline ends.
        if let Some(control) = self.meetings.control() {
            let split = Arc::downgrade(&control.split);
            opts.retry_hold =
                Arc::new(move |id| Some(Arc::new(split.upgrade()?.hold_retry(id)?) as voice_meetings::Held));
        }
        opts
    }

    pub fn follow(self: &Arc<Self>, id: &str) {
        self.meetings.follow(id, self.pipeline_options());
    }

    /// Transcribes a failed meeting again for `meeting.retry`, whose hold on it the pipeline keeps until it ends.
    /// When a pipeline follows the meeting already, the hold goes, and that pipeline takes its own as it takes the
    /// meeting up.
    pub fn follow_held(self: &Arc<Self>, id: &str, held: voice_meetings::Held) {
        let mut opts = self.pipeline_options();
        opts.held = Some(held);
        self.meetings.follow(id, opts);
    }

    /// Follows the meetings a pull brought until Rukoo can get all of them.
    pub fn settle_pulled(self: &Arc<Self>) {
        self.meetings.settle_pulled(|id| self.follow(id));
    }

    pub fn on_meeting(self: &Arc<Self>, change: Change) {
        let paused = matches!(change, Change::Paused { .. });
        match change {
            Change::Started { id, at_ms } => {
                self.pill.update(|p, now| p.meeting(&id, MeetingPhase::Recording, at_ms, now));
                // The screen process follows on its own thread, after the start handshake.
                self.meetings.screen.begin(&id);
                self.pill_screen(&id);
                self.follow(&id);
                self.nudge_sync();
                self.meeting_changed();
            }
            Change::Reattached { id, paused, at_ms } => {
                let phase = if paused { MeetingPhase::Paused } else { MeetingPhase::Recording };
                self.pill.update(|p, now| p.meeting(&id, phase, at_ms, now));
                self.meetings.screen.reattach(&id);
                self.pill_screen(&id);
                self.follow(&id);
                self.meeting_changed();
            }
            Change::Paused { id, at_ms } | Change::Resumed { id, at_ms } => {
                let phase = if paused { MeetingPhase::Paused } else { MeetingPhase::Recording };
                self.pill.update(|p, now| p.meeting(&id, phase, at_ms, now));
                // Forwarded to the screen process off the event thread.
                let screen = Arc::clone(&self.meetings.screen);
                spawn("screen-pause", move || screen.pause(&id, paused));
                self.meeting_changed();
            }
            Change::Clock { id, at_ms, mic_ok, call } => {
                self.pill.update(|p, now| {
                    p.meeting_clock(at_ms, now);
                    p.meeting_mic(mic_ok, now);
                });
                self.call_sound(&id, call);
                self.rukoo_changed();
            }
            Change::Restarted { .. } => {}
            Change::Ended { id, at_ms, .. } => {
                self.pill.update(|p, now| p.meeting(&id, MeetingPhase::Processing, at_ms, now));
                // Waiting for the screen process to stop takes up to 15 s, so it happens off this thread.
                let screen = Arc::clone(&self.meetings.screen);
                spawn("screen-end", move || screen.end(&id));
                self.nudge_sync();
                self.meeting_changed();
            }
            Change::Finalized { id } => {
                // Cut off while Voice wasn't running: what was recorded still gets transcribed.
                self.follow(&id);
                self.notify(
                    NOTIFY_MEETING,
                    "A meeting was cut off last time. Everything recorded until then is saved.".to_string(),
                );
            }
            Change::Notify { title_key, body } => self.notify(title_key, body),
        }
    }

    /// A call that turns silent gets a pill notice and one notification; Settings keeps what was learned.
    fn call_sound(&self, id: &str, call: CallSound) {
        let previous = {
            let mut last = lock(&self.call_sound);
            let previous = last.as_ref().filter(|(last_id, _)| last_id == id).map(|(_, sound)| *sound);
            // Unknown teaches nothing: what was learned stays until the check knows more.
            if call == CallSound::Unknown || previous == Some(call) {
                return;
            }
            *last = Some((id.to_string(), call));
            previous
        };
        if self.is_current(id) {
            let silent = call == CallSound::Silent;
            self.pill.update(|p, now| p.meeting_call_silent(silent, now));
        }
        if call == CallSound::Silent && previous != Some(CallSound::Silent) {
            self.notify_keyed(NOTIFY_MEETING, NOTIFY_CALL_SILENT, CALL_SILENT_TEXT);
        }
        self.settings_changed();
    }

    /// `SettingsState.callSound`: `heard`, `silent` or `null`. macOS only, as the key is.
    #[cfg(target_os = "macos")]
    pub fn call_sound_view(&self) -> Value {
        match lock(&self.call_sound).as_ref().map(|(_, sound)| *sound) {
            Some(CallSound::Heard) => Value::from("heard"),
            Some(CallSound::Silent) => Value::from("silent"),
            _ => Value::Null,
        }
    }

    /// What the last meeting learned about System Audio Recording, for Settings. macOS only.
    #[cfg(target_os = "macos")]
    pub fn system_audio_learned(&self) -> Option<PermissionState> {
        match lock(&self.call_sound).as_ref()?.1 {
            CallSound::Heard => Some(PermissionState::Granted),
            // A silent call is only a hint (voice-recorder `silence.rs`), not a refusal.
            CallSound::Silent | CallSound::Unknown => None,
        }
    }

    fn is_current(&self, id: &str) -> bool {
        self.meetings.controller.current().is_some_and(|r| r.id == id)
    }

    fn pill_screen(&self, id: &str) {
        let (mode, switch) = self.meetings.screen.pill_state(id);
        if self.is_current(id) {
            self.pill.update(|p, _| p.meeting_screen(mode.as_str(), switch));
        }
    }

    /// What the screen supervisor reports; every change but a move ends with a Settings state.
    pub fn on_screen(&self, change: ScreenChange) {
        match change {
            ScreenChange::Mode { id } => {
                self.pill_screen(&id);
                // The screen records again, so a stop's standing notice is over.
                self.screen_standing(&id, None);
            }
            ScreenChange::Dropped { id, what, reason } => {
                let (notice, text) = dropped(what, reason);
                self.screen_notice(&id, notice, Map::new(), DROP_HOLD);
                if let Some(body) = text {
                    self.notify(NOTIFY_MEETING, body.to_string());
                }
                self.pill_screen(&id);
            }
            ScreenChange::NoPermission { id, refused, was_recording } => {
                // Retrying can't help, so the notice names the setting. A meeting that recorded the
                // screen keeps it; one that never did shows it long enough to read.
                self.pill_screen(&id);
                if was_recording {
                    self.screen_standing(&id, Some(notices::SCREEN_PERMISSION));
                } else {
                    self.screen_notice(&id, notices::SCREEN_PERMISSION, Map::new(), ACTION_HOLD);
                }
                // The app asks macOS once, which lists Voice under Screen Recording for the user.
                if refused {
                    self.sink.screen_permission_needed();
                }
                self.notify_keyed(NOTIFY_MEETING, NOTIFY_SCREEN_PERMISSION, SCREEN_PERMISSION_TEXT);
            }
            ScreenChange::StoppedByUser { id } => {
                // Only a running screen process writes this, so the stop stands for the rest of the meeting.
                self.notify_keyed(NOTIFY_MEETING, NOTIFY_SCREEN_STOPPED, SCREEN_STOPPED_TEXT);
                self.pill_screen(&id);
                self.screen_standing(&id, Some(notices::SCREEN_STOPPED));
            }
            ScreenChange::GaveUp { id } => {
                self.screen_notice(&id, notices::SCREEN_FAILED, Map::new(), DROP_HOLD);
                self.notify(
                    NOTIFY_MEETING,
                    "Voice's screen recorder stopped 5 times in a row, so the screen isn't recorded any more. The audio goes on.".to_string(),
                );
                self.pill_screen(&id);
            }
            ScreenChange::Moved { id, name } => {
                let args = Map::from_iter([("name".to_string(), Value::String(name))]);
                self.screen_notice(&id, notices::SCREEN_MOVED, args, MOVED_HOLD);
                return;
            }
            ScreenChange::Monitors { .. } => {
                // Settings shows it, a computer that can't capture starts meetings with `off`, and
                // the pill's screen button shows when there is another monitor.
                let cfg = self.config();
                self.meetings.controller.set_screen(screen_mode(&cfg), self.meetings.screen.available());
                if let Some(id) = self.meetings.controller.current().map(|r| r.id) {
                    self.pill_screen(&id);
                }
                self.meetings.publish_status();
            }
        }
        self.settings_changed();
    }

    fn screen_notice(&self, id: &str, key: &str, args: Map<String, Value>, hold: Duration) {
        if self.is_current(id) {
            self.pill.update(|p, now| p.meeting_notice(key, args, hold, now));
        }
    }

    /// A screen notice that stands for the rest of the meeting, or `None` once the screen records again.
    fn screen_standing(&self, id: &str, key: Option<&'static str>) {
        if self.is_current(id) {
            self.pill.update(|p, now| p.meeting_screen_stopped(key, now));
        }
    }

    /// The pill's screen button opens a menu without changing the recording.
    pub fn screen_clicked(self: &Arc<Self>) {
        let core = Arc::clone(self);
        spawn("screen-menu", move || {
            let Some(meeting) = core.meetings.controller.current() else { return };
            match core.meetings.screen.describe(&meeting.id, Instant::now() + Duration::from_secs(4)) {
                Ok(mut info) => {
                    info["meeting"] = Value::String(meeting.id);
                    core.sink.screen_menu(info);
                }
                Err(e) => log::info!("screen: could not open the pill menu: {e}"),
            }
        });
    }

    pub fn rukoo_changed(&self) {
        if self.note_rukoo() {
            self.settings_changed();
        }
    }

    /// Records Rukoo's connection and shows it on the pill; whether it changed. The start records it
    /// before its first Settings state, so the watch loop doesn't send that state again.
    pub(crate) fn note_rukoo(&self) -> bool {
        let Some(bridge) = self.meetings.bridge.as_ref() else { return false };
        let info = bridge.rukoo();
        // `behind` moves with every event; Settings reads it with the next change.
        let key = json!([info.state, info.client_version, info.protocol]);
        let changed = std::mem::replace(&mut *lock(&self.rukoo), key.clone()) != key;
        if changed {
            self.pill.update(|p, _| p.set_rukoo(info.connected()));
        }
        changed
    }

    /// Tells Settings when speaker labels start, stop or fail in a meeting, or find another voice.
    pub fn labels_changed(&self) {
        let labels = self.meetings.labels().into_iter();
        let key: Value =
            labels.map(|(id, s)| json!([id, s.mode, s.state, s.reason, s.speakers, s.worker_pid])).collect();
        let changed = std::mem::replace(&mut *lock(&self.labels), key.clone()) != key;
        if changed {
            self.settings_changed();
        }
    }

    /// Removes meeting media whose retention (the Keep audio each meeting started with) ran out, and
    /// clips an hour after their last use. While sync is on, media not yet in the bucket stays, all of
    /// it while the queue is unreadable (spec 2.10); below 10 GiB free the oldest held media goes.
    pub fn sweep(&self) {
        let cfg = self.config();
        let switch_on = sync::switch_on(&cfg);
        let held_by = self.sync.as_deref();
        let swept = self.meetings.sweep(cfg.meetings_retention, |id| sync::holds(held_by, switch_on, id));
        let clips = voice_screen_files::media::sweep_clips(self.meetings.library().root(), now_ms(), CLIP_LIFETIME_MS);
        if !swept.removed.is_empty() {
            log::info!("retention: removed the media of {}", swept.removed.join(", "));
        }
        if !swept.held.is_empty() {
            log::info!("retention: kept the media of {} for the bucket", swept.held.join(", "));
        }
        let released = sync::release_below_floor(self, &swept.held);
        sync::note_held(self, !swept.held.is_empty());
        // Fetched media stays within its limit, and kept meetings that miss media fetch it.
        let trimmed = self.media.cache().trim();
        self.media.cache().resume();
        if !swept.removed.is_empty() || released || clips > 0 || trimmed > 0 {
            self.settings.forget_storage();
            self.settings_changed();
        }
    }

    /// Bucket sync's status changed, on sync's threads: the state (which asks sync) is built on another.
    pub fn sync_changed(self: &Arc<Self>) {
        self.sync_rt.changed();
        if self.sync_rt.status_pending.swap(true, Ordering::SeqCst) {
            return;
        }
        let core = Arc::clone(self);
        let spawned = spawn("sync-status", move || {
            core.sync_rt.status_pending.store(false, Ordering::SeqCst);
            core.settings_changed();
        });
        if !spawned {
            self.sync_rt.status_pending.store(false, Ordering::SeqCst);
        }
    }

    fn nudge_sync(&self) {
        if let Some(sync) = &self.sync {
            sync.nudge();
        }
    }

    /// Whether a meeting records the screen now: key dialogs refuse to open, since it could capture the code.
    pub fn screen_recording(&self) -> bool {
        self.meetings.controller.rolling_active()
            || self
                .meetings
                .controller
                .current()
                .is_some_and(|r| self.meetings.screen.mode_of(&r.id) != ScreenMode::Off)
    }

    fn meeting_changed(&self) {
        self.meetings.publish_status();
        self.sink.tray(self.tray());
        self.settings.forget_storage();
        self.settings_changed();
    }

    pub fn shutdown(&self) {
        if self.shutting_down.swap(true, Ordering::SeqCst) {
            return;
        }
        #[cfg(windows)]
        {
            *lock(&self.meetings.controller.rolling) = None;
        }
        // First, so an upload stops between requests while the rest shuts down (at most 2 s).
        if let Some(sync) = &self.sync {
            sync.shutdown();
        }
        self.media.shutdown();
        self.dictation.shutdown();
        self.meetings.shutdown();
        self.pill.update(|p, _| p.clear());
        self.pill.stop();
        // A meeting window can still hold the local worker (model load up to 180 s); quitting waits
        // only so long, and Windows ends the worker with the app through its kill-on-close job.
        let speech = Arc::clone(&self.svc.speech);
        let (stopped, wait) = mpsc::channel();
        let spawned = spawn("speech-shutdown", move || {
            speech.shutdown();
            let _ = stopped.send(());
        });
        if spawned {
            let _ = wait.recv_timeout(SPEECH_SHUTDOWN_WAIT);
        } else {
            self.svc.speech.shutdown();
        }
        self.svc.input.wait_for_clipboard_restore();
    }
}

/// Runs `work` on a thread named `name`; whether the thread started.
fn spawn<T: Send + 'static>(name: &str, work: impl FnOnce() -> T + Send + 'static) -> bool {
    thread::Builder::new().name(name.to_string()).spawn(work).is_ok()
}

/// How long a clip `clip.get` cut stays after its last use.
const CLIP_LIFETIME_MS: u64 = 3_600_000;

/// Settings > Meetings > Screen as the protocol names it.
pub(crate) fn screen_mode(cfg: &Config) -> ScreenMode {
    match cfg.meetings_screen {
        core_config::ScreenMode::Off => ScreenMode::Off,
        core_config::ScreenMode::Frames => ScreenMode::Frames,
        core_config::ScreenMode::Video => ScreenMode::Video,
    }
}

/// Catalog keys (voice/ui/i18n `app.notify.*`) of notification bodies, with their English text.
pub const NOTIFY_SCREEN_PERMISSION: &str = "app.notify.screenPermission";
pub const NOTIFY_CALL_SILENT: &str = "app.notify.callSilent";
const CALL_SILENT_TEXT: &str = "Voice has heard no sound from the call for a minute while another app had its audio output open. If people in the call are talking, macOS may not be letting Voice record it. Check System Settings > Privacy & Security > Screen & System Audio Recording: Rukoo Voice should be switched on under System Audio Recording Only. If it is on and the call stays silent after an update of Voice, remove Rukoo Voice there with the minus button and add it again. The recording goes on.";
const SCREEN_PERMISSION_TEXT: &str = "Screen Recording is off for Rukoo Voice, so Voice records no screen in this meeting. The audio goes on. Switch it on in System Settings > Privacy & Security > Screen & System Audio Recording, then start a new meeting.";
pub const NOTIFY_SCREEN_STOPPED: &str = "app.notify.screenStopped";
const SCREEN_STOPPED_TEXT: &str = "The screen recording was stopped from macOS' screen sharing control, so Voice records no screen for the rest of this meeting. The audio goes on.";

/// The pill notice and the tray notification for a part of the screen recording that stopped.
fn dropped(what: Part, reason: Reason) -> (&'static str, Option<&'static str>) {
    match (what, reason) {
        (Part::Video, Reason::Disk) => (
            notices::VIDEO_DROPPED_DISK,
            Some("Voice stopped the screen video to keep recording audio: the disk is almost full. Frames go on."),
        ),
        (Part::Video, Reason::Encoder) => (
            notices::VIDEO_DROPPED_ENCODER,
            Some("Voice records the screen as frames only: no video encoder on this computer worked."),
        ),
        // The frames go on without video support; when no device came back, their notice says so.
        (Part::Video, Reason::Device) => (
            notices::VIDEO_DROPPED_DEVICE,
            Some("Voice stopped the screen video: the graphics device didn't come back with video support."),
        ),
        (Part::Frames, Reason::Disk) => (
            notices::FRAMES_DROPPED_DISK,
            Some("Voice stopped recording the screen to keep recording audio: the disk is almost full."),
        ),
        (Part::Frames, Reason::Device) => (
            notices::SCREEN_FAILED,
            Some(
                "Voice stopped recording the screen: the graphics device couldn't be started again. The audio goes on.",
            ),
        ),
        (Part::Frames, Reason::Capture) => (
            notices::SCREEN_FAILED,
            Some("Voice stopped recording the screen: the screen capture kept stopping. The audio goes on."),
        ),
        // A video capture failure stops the frames in the same moment, and their notice is the one shown.
        (Part::Frames, Reason::Encoder) | (Part::Video, Reason::Capture) => (notices::SCREEN_FAILED, None),
    }
}

/// How long quitting waits for the local model: longer than its own 2 s quit grace.
const SPEECH_SHUTDOWN_WAIT: Duration = Duration::from_secs(3);
/// How often the engine looks at meeting outcomes and at Rukoo's connection.
const WATCH_POLL: Duration = Duration::from_secs(1);
/// How often retention runs besides at start and after a meeting is done.
const SWEEP_EVERY: Duration = Duration::from_secs(10 * 60);
/// Held media is looked at again at most this often after bucket sync made progress.
const RESWEEP_AFTER: Duration = Duration::from_secs(5);
/// How often prepared media is swept and bucket sync's notifications are checked.
const MINUTE: Duration = Duration::from_secs(60);

/// How far behind the audio Mistral's realtime model may answer, in ms: its default.
const STREAM_DELAY_MS: u32 = 480;

/// The engine's slow loop: pipeline outcomes, Settings > Rukoo and Speaker labels, retention, prepared media.
pub(crate) fn watch(core: Weak<Core>, mut seq: u64) {
    let (mut swept, mut minute) = (Instant::now(), Instant::now());
    let mut last_status = None;
    let mut was_active = false;
    loop {
        thread::sleep(WATCH_POLL);
        let Some(core) = core.upgrade().filter(|core| !core.shutting_down()) else { return };
        // Here and not in `rolling::supervise`, whose cleanup can take long: an app that left shows its windows 2 s later.
        #[cfg(windows)]
        core.reap_rolling();
        // Keep connection and handshake-refusal status responsive even when idle.
        core.rukoo_changed();
        let active =
            core.meetings.following() || core.meetings.bridge.as_ref().is_some_and(|bridge| bridge.rukoo_clients() > 0);
        if active || was_active || last_status.is_none_or(|at: Instant| at.elapsed() >= Duration::from_secs(10)) {
            core.labels_changed();
            // Nemotron can stop being able to run without a Settings change; Rukoo hears it here.
            core.meetings.publish_status();
            last_status = Some(Instant::now());
        }
        was_active = active;
        if swept.elapsed() >= SWEEP_EVERY || (swept.elapsed() >= RESWEEP_AFTER && core.sync_rt.take_resweep()) {
            swept = Instant::now();
            core.sweep();
        }
        if minute.elapsed() >= MINUTE {
            minute = Instant::now();
            core.media.sweep();
            sync::check_failing(&core);
            core.settle_pulled();
        }
        // Borrowed each round, so the log closes as soon as the engine is gone.
        let Some(log) = core.meetings.log.as_ref() else { return };
        if seq == log.head() {
            continue;
        }
        for stored in log.after(seq).unwrap_or_default() {
            seq = stored.seq;
            let Some(id) = stored.meeting.as_deref().filter(|_| stored.event == MEETING_STATE) else { continue };
            let at = stored.data["at"].as_u64().unwrap_or(0);
            // These outcomes can be an earlier meeting's; the pill keeps showing the one that records.
            match stored.data["state"].as_str() {
                Some("failed") => {
                    core.pill.update(|p, now| p.meeting(id, MeetingPhase::Failed, at, now));
                    let reason = stored.data["reason"].as_str().unwrap_or_default();
                    core.notify(
                        NOTIFY_MEETING,
                        format!("Voice couldn't finish a meeting's transcript: {reason}. The audio is kept."),
                    );
                }
                Some("done") => {
                    core.pill.update(|p, _| p.meeting_gone(id));
                    // The transcript and the timeline can go up, and "After transcription" removes the audio.
                    core.nudge_sync();
                    core.sweep();
                }
                _ => {}
            }
        }
    }
}

pub(crate) fn looks(opts: &EngineOptions, svc: &Services, cfg: &Config) -> Looks {
    Looks {
        edge: match cfg.pill_edge {
            core_config::PillEdge::Bottom => crate::api::Edge::Bottom,
            core_config::PillEdge::Top => crate::api::Edge::Top,
        },
        theme: match cfg.ui_theme {
            core_config::Theme::System => svc.system.theme(),
            core_config::Theme::Light => Theme::Light,
            core_config::Theme::Dark => Theme::Dark,
        },
        locale: match cfg.ui_language {
            core_config::UiLanguage::System => svc.system.locale(),
            core_config::UiLanguage::En => Locale::En,
            core_config::UiLanguage::Nl => Locale::Nl,
        },
        dev: opts.dev_mode,
    }
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn control_error(error: ControlError) -> ApiError {
    ApiError::new(error.code.as_str(), error.message)
}

pub(crate) struct EngineImpl(pub Arc<Core>);

// Commands that hand the engine to one function, a `Core` method or a Settings command.
macro_rules! forward {
    ($($method:ident($($arg:ident: $ty:ty),*) $(-> $ret:ty)? => $handler:path;)+) => {
        $(fn $method(&self, $($arg: $ty),*) $(-> $ret)? {
            $handler(&self.0, $($arg),*)
        })+
    };
}

impl EngineApi for EngineImpl {
    forward! {
        pill_stop_clicked() => Core::stop_clicked;
        pill_screen_clicked() => Core::screen_clicked;
        settings_opened() => Core::settings_opened;
        settings_closed() => Core::settings_closed;
        release_hotkeys() => dictation::release_all;
        tray_state() -> TrayState => Core::tray;
        shutdown() => Core::shutdown;
        on_screen(change: ScreenChange) => Core::on_screen;
        settings_set(key: &str, value: Value) -> Result<(), ApiError> => settings::set;
        settings_save_provider(save: Value) -> Result<(), ApiError> => settings::save_provider;
        settings_save_key(provider: &str, key: String) -> Result<(), ApiError> => settings::save_key;
        settings_remove_key(target: &str) -> Result<(), ApiError> => settings::remove_key;
        settings_list_models(request: Value) -> Result<Vec<String>, ApiError> => settings::list_models;
        settings_test_diarization(endpoint: &str, api_key: Option<String>) -> Result<Value, ApiError> => settings::test_diarization;
        settings_model(model: &str, action: &str) -> Result<(), ApiError> => settings::model;
        settings_set_folder(purpose: &str, path: PathBuf) -> Result<(), ApiError> => settings::set_folder;
        settings_clean_preview(preview: Value) -> Result<String, ApiError> => settings::clean_preview;
        settings_check_updates() -> Value => settings::check_updates;
        settings_new_token() -> Result<(), ApiError> => settings::new_token;
        settings_import_ownkey() -> Result<Value, ApiError> => settings::import_ownkey;
        settings_sync_test() -> Result<Value, ApiError> => settings::sync_test;
        settings_sync_save_secret(secret: String) -> Result<(), ApiError> => settings::sync_save_secret;
        settings_sync_key(action: &str, code: Option<String>) -> Result<Value, ApiError> => settings::sync_key;
        settings_sync_key_copy() -> Result<(), ApiError> => settings::sync_key_copy;
        settings_sync_restore(action: &str) -> Result<Value, ApiError> => settings::sync_restore;
        folder_path(folder: Folder) -> Option<PathBuf> => settings::folder_path;
    }

    #[cfg(windows)]
    fn settings_rolling(&self, action: &str) -> Result<String, ApiError> {
        self.0.settings_rolling(action)
    }

    fn pill_snapshot(&self) -> PillSnapshot {
        self.0.pill.read(|p| p.current())
    }

    fn pill_ack(&self, seq: u64) {
        self.0.pill.update(|p, _| p.ack(seq));
    }

    fn pill_screen_set(&self, meeting: &str, mode: &str, monitor: Option<&str>) -> Result<(), ApiError> {
        let mode = match mode {
            "off" => ScreenMode::Off,
            "frames" => ScreenMode::Frames,
            "video" => ScreenMode::Video,
            _ => return Err(ApiError::new("bad_args", "Choose off, frames or video.")),
        };
        let deadline = Instant::now() + Duration::from_secs(15);
        self.0.meetings.screen.set_mode(meeting, mode, monitor, deadline).map(|_| ()).map_err(|e| {
            self.0.screen_notice(meeting, notices::SCREEN_CHANGE_FAILED, Map::new(), DROP_HOLD);
            let body = e.message.clone();
            self.0.sink.notify(Notification { title_key: NOTIFY_MEETING.into(), body, body_key: None });
            ApiError::new(e.code.as_str(), e.message)
        })
    }

    fn settings_state(&self) -> Value {
        settings::state(&self.0, true)
    }

    fn settings_state_quiet(&self) -> Value {
        settings::state(&self.0, false)
    }

    fn settings_start_page(&self) -> Option<String> {
        self.0.settings.take_start_page()
    }

    fn start_meeting(&self) -> Result<String, ApiError> {
        self.0.meetings.controller.start(StartArgs::default(), StartedBy::Voice).map_err(control_error)
    }

    fn stop_meeting(&self, reason: StopReason) -> Result<(), ApiError> {
        let reason = if reason == StopReason::User { "user" } else { "rukoo" };
        self.0.meetings.controller.stop(None, reason).map_err(control_error)
    }

    fn pause_meeting(&self) -> Result<(), ApiError> {
        self.0.meetings.controller.pause(None).map_err(control_error)
    }

    fn resume_meeting(&self) -> Result<(), ApiError> {
        self.0.meetings.controller.resume(None).map_err(control_error)
    }

    /// macOS follows a system theme or language change; elsewhere the app re-reads `ui()`.
    fn system_looks_changed(&self) {
        if cfg!(target_os = "macos") {
            self.0.refresh_looks();
        }
    }

    fn ui(&self) -> UiOptions {
        let (cfg, looks) = (self.0.config(), self.0.looks());
        UiOptions {
            theme: looks.theme,
            theme_follows_system: cfg.ui_theme == core_config::Theme::System,
            locale: looks.locale,
            pill_edge: looks.edge,
            hide_pill_from_capture: cfg.pill_hide_from_capture,
            dev: self.0.opts.dev_mode,
        }
    }

    fn meeting_control(&self) -> Option<Arc<dyn voice_bridge::MeetingControl>> {
        self.0.meetings.control().map(|control| control as Arc<dyn voice_bridge::MeetingControl>)
    }
}

impl Drop for EngineImpl {
    fn drop(&mut self) {
        // Threads hold only weak references; this ends them if the app forgot to shut down.
        self.0.shutdown();
    }
}

/// The recognizer for a meeting provider that can't be built: every window fails with the reason.
struct Unavailable(ProviderError);

impl SpeechToText for Unavailable {
    fn transcribe(&self, _pcm: &[i16], _hints: &Hints) -> Result<Recognized, ProviderError> {
        Err(self.0.clone())
    }
}
