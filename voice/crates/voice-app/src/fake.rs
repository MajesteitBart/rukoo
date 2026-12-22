//! The development `--fake-engine`: scripted pill states (`idle`, `meeting`, `dictation`, `cycle`,
//! `first-run`) and Settings in memory, so the windows and tray run without recording.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use voice_core::config::{Config, ConsentMode};
use voice_core::providers::endpoint_host as host_of;
use voice_core::providers::stream::REALTIME_MODEL_PREFIX as REALTIME_PREFIX;
use voice_core::speakers::pyannote::normalize_endpoint;
use voice_engine::meetings::diarization;
use voice_engine::Activity::{Dictate, Rewrite};
use voice_engine::{
    Activity, ApiError, Edge, EngineApi, EngineOptions, Folder, Locale, MeetingPill, Notice, PillPhase, PillSnapshot,
    StopReason, Theme, TrayState, UiOptions, UiSink,
};

pub const SCENARIOS: &[&str] = &["idle", "meeting", "dictation", "cycle", "first-run"];
/// The key the fake's Test connection accepts, as the mock page's does.
const PYANNOTE_TEST_KEY: &str = "pk-ok";
const TICK: Duration = Duration::from_millis(20);
/// The fake meeting's monitors, which the pill's screen button cycles.
const MONITORS: &[&str] = &["DELL U2720Q", "Display 2"];
// The engine's hold times (pill-settings-design.md 3.4); NOTICE is how long "Screen: Display 2" stays.
const CONFIRM: Duration = Duration::from_millis(3000);
const COMPACT: Duration = Duration::from_millis(4000);
const SAVING: Duration = Duration::from_millis(2200);
const RESEND: Duration = Duration::from_secs(60);
const NOTICE: Duration = Duration::from_millis(2200);
/// The recovery code the fake shows: zeros, never a key.
const FAKE_RECOVERY_CODE: &str = "RKV1-00000-00000-00000-00000-00000-00000-00000-00000-00000-00000-00000";

/// A scripted pill state: ms after the start, phase (`Hidden` is invisible), activity, notice, words, sound.
type Step = (u64, PillPhase, Activity, Option<&'static str>, Option<u32>, bool);
/// A dictation, every 8 s.
const DICTATION: &[Step] = &[
    (0, PillPhase::Arming, Dictate, None, None, false),
    (60, PillPhase::Listening, Dictate, None, None, false),
    (700, PillPhase::Listening, Dictate, None, None, true),
    (3200, PillPhase::Transcribing, Dictate, None, None, false),
    (4300, PillPhase::Inserted, Dictate, None, Some(12), false),
    (5000, PillPhase::Hidden, Dictate, None, None, false),
];
/// Every pill state for 1.5 s, starting over after one more step.
const CYCLE: &[Step] = &[
    (0, PillPhase::Arming, Dictate, None, None, false),
    (1500, PillPhase::Listening, Dictate, None, None, false),
    (3000, PillPhase::Listening, Dictate, None, None, true),
    (4500, PillPhase::Listening, Dictate, Some("pill.noAudio"), None, false),
    (6000, PillPhase::Listening, Rewrite, None, None, true),
    (7500, PillPhase::Warning, Dictate, Some("pill.selectTextBox"), None, false),
    (9000, PillPhase::Transcribing, Dictate, None, None, false),
    (10500, PillPhase::Transcribing, Dictate, Some("pill.loadingModel"), None, false),
    (12000, PillPhase::Rewriting, Rewrite, None, None, false),
    (13500, PillPhase::Inserted, Dictate, None, Some(12), false),
    (15000, PillPhase::Rewrote, Rewrite, None, None, false),
    (16500, PillPhase::NothingHeard, Dictate, None, None, false),
    (18000, PillPhase::Error, Dictate, Some("pill.error.offline"), None, false),
    (19500, PillPhase::Error, Dictate, Some("pill.error.noKey"), None, false),
    (21000, PillPhase::Hidden, Dictate, None, None, false),
];

struct Script {
    steps: &'static [Step],
    started: Instant,
    next: usize,
    repeat: Duration,
}

struct Meeting {
    id: String,
    /// `recording`, `paused`, or `processing` until `saved_at`.
    state: &'static str,
    saved_at: Instant,
    started: Instant,
    confirm_until: Option<Instant>,
    compact_at: Option<Instant>,
    compact: bool,
    resend_at: Instant,
    /// An index into [`MONITORS`].
    monitor: usize,
    screen: String,
    notice: Option<(Notice, Instant)>,
}

struct State {
    pill: PillSnapshot,
    settings: Value,
    config: Config,
    /// Settings' window exists, so its states read the privacy permissions (macOS only, as the engine).
    #[cfg(target_os = "macos")]
    settings_open: bool,
    meeting: Option<Meeting>,
    meetings_started: u32,
    script: Option<Script>,
    sound: bool,
    /// The model a simulated download fetches, and since when.
    download: Option<(&'static str, Instant)>,
    start_page: Option<String>,
}

/// Output gathered under the lock and sent after it, so the sink never runs while the state is locked.
enum Out {
    Pill(PillSnapshot),
    Level(f32),
    Settings(Value),
    Tray(TrayState),
    Ui,
}

pub struct FakeEngine {
    sink: Arc<dyn UiSink>,
    data_dir: PathBuf,
    state: Mutex<State>,
    stopped: AtomicBool,
    born: Instant,
}

impl FakeEngine {
    pub fn start(options: EngineOptions, sink: Arc<dyn UiSink>, scenario: &str) -> Result<Arc<FakeEngine>, ApiError> {
        if !SCENARIOS.contains(&scenario) {
            let use_one = SCENARIOS.join(", ");
            return Err(invalid(format!("Unknown fake engine scenario {scenario}; use one of {use_one}.")));
        }
        let (config, settings) = base_settings(&options.data_dir, options.dev_mode, &options.version);
        let state = State {
            pill: PillSnapshot {
                seq: 0,
                visible: false,
                phase: PillPhase::Hidden,
                activity: Dictate,
                notice: None,
                words: None,
                meeting: None,
                edge: Edge::Bottom,
                theme: Theme::Dark,
                locale: Locale::En,
                dev: options.dev_mode,
            },
            settings,
            config,
            #[cfg(target_os = "macos")]
            settings_open: false,
            meeting: None,
            meetings_started: 0,
            script: None,
            sound: false,
            download: None,
            start_page: (scenario == "first-run").then(|| "import".to_string()),
        };
        let engine = Arc::new(FakeEngine {
            sink,
            data_dir: options.data_dir.clone(),
            state: Mutex::new(state),
            stopped: AtomicBool::new(false),
            born: Instant::now(),
        });
        engine.apply(|st, out| {
            st.restyle(out);
            st.settings_changed(out);
            out.push(Out::Tray(st.tray()));
        });
        let script = |steps, repeat| Some(Script { steps, started: Instant::now(), next: 0, repeat });
        match scenario {
            "meeting" => {
                // Screen frames, as Settings says, and Nemotron shared from Ownkey's folder to label speakers.
                let shared = options.data_dir.join("ownkey-models");
                engine.apply(|st, out| {
                    st.config.meetings_screen = voice_core::config::ScreenMode::Frames;
                    st.refresh_config();
                    st.settings_changed(out);
                    st.settings["models"]["nemotron"] = model_state("nemotron", Some(("ownkey", &shared)));
                });
                engine.start_meeting()?;
            }
            "dictation" => engine.apply(|st, _| st.script = script(DICTATION, Duration::from_secs(8))),
            "cycle" => engine.apply(|st, _| st.script = script(CYCLE, Duration::from_millis(1500 * 16))),
            _ => {}
        }
        let ticker = Arc::downgrade(&engine);
        thread::Builder::new()
            .name("fake-engine".into())
            .spawn(move || loop {
                thread::sleep(TICK);
                match ticker.upgrade() {
                    Some(engine) if !engine.stopped.load(Ordering::Relaxed) => engine.tick(),
                    _ => return,
                }
            })
            .map_err(|e| ApiError::new("failed", format!("Could not start the fake engine: {e}")))?;
        Ok(engine)
    }
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn apply<R>(&self, f: impl FnOnce(&mut State, &mut Vec<Out>) -> R) -> R {
        let mut out = Vec::new();
        let result = f(&mut self.lock(), &mut out);
        for o in out {
            match o {
                Out::Pill(s) => self.sink.pill(s),
                Out::Level(l) => self.sink.level(l),
                Out::Settings(v) => self.sink.settings(v),
                Out::Tray(t) => self.sink.tray(t),
                Out::Ui => self.sink.ui_changed(),
            }
        }
        result
    }
    /// Runs `edit` and, when it succeeds, publishes Settings.
    fn edit_settings<R>(
        &self,
        edit: impl FnOnce(&mut State, &mut Vec<Out>) -> Result<R, ApiError>,
    ) -> Result<R, ApiError> {
        self.apply(|state, out| {
            let result = edit(state, out)?;
            state.settings_changed(out);
            Ok(result)
        })
    }
    fn change_paused(&self, pause: bool) -> Result<(), ApiError> {
        let (from, to) = if pause { ("recording", "paused") } else { ("paused", "recording") };
        self.apply(|st, out| {
            let m = st.meeting.as_mut().filter(|m| m.state == from);
            let m = m.ok_or_else(|| ApiError::new("not_recording", format!("No meeting is {from}.")))?;
            m.state = to;
            m.compact &= !pause;
            m.compact_at = (!pause).then(|| Instant::now() + COMPACT);
            st.meeting_pill(out);
            out.push(Out::Tray(st.tray()));
            Ok(())
        })
    }
    fn tick(&self) {
        let now = Instant::now();
        self.apply(|st, out| {
            if let Some(m) = st.meeting.as_mut() {
                let mut changed = m.confirm_until.take_if(|until| now >= *until).is_some();
                if m.state == "recording" && m.compact_at.take_if(|at| now >= *at).is_some() {
                    (m.compact, changed) = (true, true);
                }
                if now >= m.resend_at {
                    (m.resend_at, changed) = (now + RESEND, true);
                }
                changed |= m.notice.take_if(|(_, until)| now >= *until).is_some();
                if m.state == "processing" && now >= m.saved_at {
                    st.meeting = None;
                    st.pill_change(out, |p| {
                        (p.visible, p.phase, p.meeting, p.notice) = (false, PillPhase::Hidden, None, None);
                    });
                    out.push(Out::Tray(st.tray()));
                    st.settings_changed(out);
                } else if changed {
                    st.meeting_pill(out);
                }
            }
            st.play_script(now, out);
            if st.pill.visible && st.pill.phase == PillPhase::Listening {
                let t = now.duration_since(self.born).as_secs_f32();
                let level =
                    if st.sound { (0.45 + 0.35 * (t * 5.3).sin() * (t * 1.7).cos()).clamp(0.0, 1.0) } else { 0.0 };
                out.push(Out::Level(level));
            }
            if let Some((id, started)) = st.download {
                let percent = (started.elapsed().as_millis() / 30).min(100) as u64;
                let model = &mut st.settings["models"][id];
                if percent >= 100 {
                    *model = model_state(id, Some(("voice", &self.data_dir.join("models"))));
                    st.download = None;
                    st.settings_changed(out);
                } else if model["percent"] != json!(percent) {
                    (model["stage"], model["percent"]) = (json!("downloading"), json!(percent));
                    st.settings_changed(out);
                }
            }
        });
    }
}

impl State {
    /// A changed connection field or secret pauses uploads until Test connection passes again.
    fn untest_sync(&mut self) {
        let sync = &mut self.settings["config"]["storage"]["sync"];
        sync["tested"] = json!(false);
        if sync["enabled"] == true {
            self.settings["sync"]["state"] = json!("paused");
        }
    }
    fn pill_change(&mut self, out: &mut Vec<Out>, f: impl FnOnce(&mut PillSnapshot)) {
        f(&mut self.pill);
        self.pill.seq += 1;
        out.push(Out::Pill(self.pill.clone()));
    }
    fn ui(&self) -> UiOptions {
        let ui = &self.settings["config"]["ui"];
        let theme = ui["theme"].as_str().unwrap_or("system");
        UiOptions {
            theme: match theme {
                "light" => Theme::Light,
                "dark" => Theme::Dark,
                _ if crate::system::prefers_light_theme() => Theme::Light,
                _ => Theme::Dark,
            },
            theme_follows_system: theme == "system",
            locale: match ui["language"].as_str().unwrap_or("system") {
                "nl" => Locale::Nl,
                "en" => Locale::En,
                _ => crate::system::locale(),
            },
            pill_edge: if ui["pillEdge"] == "top" { Edge::Top } else { Edge::Bottom },
            hide_pill_from_capture: ui["hidePillFromCapture"].as_bool().unwrap_or(true),
            dev: self.pill.dev,
        }
    }
    /// Theme, language or edge changed: every window follows.
    fn restyle(&mut self, out: &mut Vec<Out>) {
        let ui = self.ui();
        self.settings["theme"] = json!(if ui.theme == Theme::Light { "light" } else { "dark" });
        self.settings["locale"] = json!(if ui.locale == Locale::Nl { "nl" } else { "en" });
        self.pill_change(out, |p| (p.theme, p.locale, p.edge) = (ui.theme, ui.locale, ui.pill_edge));
        out.push(Out::Ui);
    }
    fn settings_changed(&mut self, out: &mut Vec<Out>) {
        self.settings["seq"] = json!(self.settings["seq"].as_u64().unwrap_or(0) + 1);
        // Read only while Settings exists: a preflight read alone can list the app on macOS 27.
        #[cfg(target_os = "macos")]
        {
            self.settings["permissions"] = if self.settings_open {
                voice_engine::permissions::view(&voice_engine::permissions::SystemPermissions).unwrap_or(Value::Null)
            } else {
                Value::Null
            };
        }
        self.settings["speakers"] = self.speakers();
        out.push(Out::Settings(self.settings.clone()));
    }
    /// Settings > Speaker labels as the real engine reports it.
    fn speakers(&self) -> Value {
        let cfg = &self.config;
        let mistral = cfg.meetings_audio_provider == "mistral" && cfg.meetings_audio_model.starts_with(REALTIME_PREFIX);
        let installed = self.settings["models"]["nemotron"]["stage"] == "installed";
        let pyannote = cfg.meetings_diarization_provider == "pyannote";
        // What keeps Nemotron or pyannoteAI from labelling in `mode`.
        let missing = |mode| {
            if !pyannote {
                (!installed).then_some("model")
            } else if cfg.meetings_diarization_api_key.is_empty() {
                Some("key")
            } else {
                (diarization::consent_view(cfg, mode)["state"] == "required").then_some("consent")
            }
        };
        let reason = if !cfg.meetings_live_speakers {
            Some("off")
        } else if mistral {
            (self.settings["config"]["meetings"]["consent"]["mode"] != "stream").then_some("consent")
        } else {
            missing(ConsentMode::Stream)
        };
        let (post_reason, ready) = (missing(ConsentMode::Batch), reason.is_none());
        let engine = match (mistral, pyannote) {
            (true, _) => "mistral",
            (_, true) => "pyannote",
            _ => "nemotron",
        };
        let (mode, state) = match (ready, mistral) {
            (true, _) => (engine, "listening"),
            (false, true) => ("mistral", "starting"),
            (false, false) => ("off", "off"),
        };
        json!({
            "engine": engine, "builtIn": mistral, "ready": ready, "localSupported": true, "reason": reason,
            "detail": null, "missing": [], "cpu": { "avx2": true, "fma": true, "f16c": true, "bmi2": true },
            "runtime": installed.then(|| json!({ "location": "voice", "commit": "97a15af", "gpu": false })),
            "live": self.meeting.iter().map(|m| json!({
                "meeting": m.id, "mode": mode, "state": state, "speakers": if ready { 2 } else { 0 },
                "reason": if mode == "off" { reason } else { None }, "workerPid": null,
            })).collect::<Vec<_>>(),
            "postMeetingEngine": if pyannote { "pyannote" } else { "nemotron" },
            "postMeetingReady": post_reason.is_none(), "postMeetingReason": post_reason,
            "consent": diarization::consent_view(cfg, diarization::live_mode(cfg)),
            "batchConsent": diarization::consent_view(cfg, ConsentMode::Batch),
        })
    }
    /// The bucket and autostart are simulated host services. All other fields come from Config.
    fn refresh_config(&mut self) {
        let before = &mut self.settings["config"];
        let autostart = before["dictation"]["startAtLogin"] == true;
        let mut next = voice_engine::settings_config(&self.config, autostart, false);
        next["storage"] = before["storage"].take();
        *before = next;
        self.settings["dictation"]["firstSetup"] = self.config.first_setup().into();
    }
    fn tray(&self) -> TrayState {
        self.meeting.as_ref().map_or_else(TrayState::default, |m| TrayState {
            rolling: false,
            meeting: Some(m.state.to_string()),
            meeting_at_ms: Some(m.started.elapsed().as_millis() as u64),
            status: None,
        })
    }
    fn meeting_pill(&mut self, out: &mut Vec<Out>) {
        let Some(m) = self.meeting.as_ref() else { return };
        let dictating = self.script.is_some() && self.pill.phase != PillPhase::Meeting && self.pill.visible;
        let live = m.state != "processing";
        let meeting = MeetingPill {
            state: m.state.to_string(),
            at_ms: m.started.elapsed().as_millis() as u64,
            screen: m.screen.clone(),
            screen_switch: live,
            compact: m.compact && m.state == "recording" && m.notice.is_none(),
            confirm_stop: m.confirm_until.is_some(),
            stop_enabled: !dictating && live,
            rukoo_connected: false,
        };
        let notice = m.notice.as_ref().map(|(notice, _)| notice.clone());
        self.pill_change(out, |p| {
            if !dictating {
                (p.visible, p.phase, p.notice, p.words, p.activity) = (true, PillPhase::Meeting, notice, None, Dictate);
            }
            p.meeting = Some(meeting);
        });
    }
    fn play_script(&mut self, now: Instant, out: &mut Vec<Out>) {
        let Some(script) = self.script.as_mut() else { return };
        if now.duration_since(script.started) >= script.repeat {
            (script.started, script.next) = (now, 0);
        }
        let elapsed = now.duration_since(script.started);
        let mut due = None;
        while let Some(step) = script.steps.get(script.next).filter(|s| Duration::from_millis(s.0) <= elapsed) {
            (due, script.next) = (Some(*step), script.next + 1);
        }
        let Some((_, phase, activity, notice, words, sound)) = due else { return };
        self.sound = sound;
        if phase == PillPhase::Hidden && self.meeting.is_some() {
            // Back to the meeting after the dictation, as the engine does.
            return self.meeting_pill(out);
        }
        let screen = self.settings["config"]["meetings"]["screen"].as_str().unwrap_or("off").to_string();
        let meeting = self.meeting.as_ref().map(|m| MeetingPill {
            state: "recording".to_string(),
            at_ms: m.started.elapsed().as_millis() as u64,
            screen,
            screen_switch: false,
            compact: true,
            confirm_stop: false,
            stop_enabled: false,
            rukoo_connected: false,
        });
        let notice = notice.map(|key| Notice { key: key.to_string(), args: Map::new() });
        self.pill_change(out, |p| {
            (p.visible, p.phase, p.activity, p.notice, p.words) =
                (phase != PillPhase::Hidden, phase, activity, notice, words);
            p.meeting = meeting;
        });
    }
}

fn invalid(message: impl Into<String>) -> ApiError {
    ApiError::new("invalid_value", message)
}

fn model_state(id: &str, install: Option<(&str, &Path)>) -> Value {
    let (name, size, folder) = match id {
        "nemotron" => ("Nemotron 3 Diarization", 107_000_000, "nemotron-3-diarization"),
        _ => ("Orukeet", 487_000_000, "orukeet-onnx-int8"),
    };
    json!({
        "id": id, "name": name, "sizeBytes": size,
        "stage": if install.is_some() { "installed" } else { "missing" }, "percent": null,
        "location": install.map(|(location, _)| location), "path": install.map(|(_, dir)| dir.join(folder)),
        "removable": install.is_some_and(|(location, _)| location == "voice"),
        "active": (install.is_some() && id == "orukeet").then_some("unloaded"), "error": null
    })
}

fn base_settings(data_dir: &Path, dev_mode: bool, version: &str) -> (Config, Value) {
    let discovery = voice_protocol::paths::bridge_path_here(voice_protocol::Side::Voice)
        .unwrap_or_else(|| data_dir.join("bridge.json"));
    let mut config = voice_core::config::Config::defaults(dev_mode);
    config.switch_audio_provider("orukeet");
    config.vocabulary = vec!["Rukoo".into(), "Orukeet".into()];
    config.corrections = vec![voice_core::cleanup::Correction::new("rocco", "Rukoo")];
    // "speakers", and on macOS "permissions", are filled in by State::settings_changed.
    let settings = json!({
        "seq": 0, "version": version, "devMode": dev_mode,
        "platform": if cfg!(windows) { "windows" } else if cfg!(target_os = "macos") { "macos" } else { "linux" },
        "features": { "screen": true, "speakers": true, "sync": true }, "theme": "dark", "locale": "en",
        "config": voice_engine::settings_config(&config, !dev_mode, false), "providers": voice_engine::providers(),
        "dictation": { "status": "ready", "firstSetup": config.first_setup() },
        "rukoo": { "state": "notRunning", "clientVersion": null, "protocol": null, "port": null, "discoveryPath": discovery, "behind": null },
        "models": {
            "orukeet": model_state("orukeet", Some(("voice", &data_dir.join("models")))),
            "nemotron": model_state("nemotron", None)
        },
        "speakers": null, "storage": { "folder": data_dir.join("meetings"), "usedBytes": 0, "freeBytes": null },
        "screen": { "available": true, "hardwareEncoder": "NVIDIA H.264 Encoder MFT", "ocr": ["en-US", "nl-NL"], "monitors": MONITORS.len() },
        "updates": { "state": "idle", "version": null },
        "ownkey": { "running": false, "keys": [], "configFound": false, "configPath": "%APPDATA%\\Ownkey\\config.json", "lastImport": null, "models": [], "report": null },
        "sync": {
            "available": true, "state": "off", "waiting": 0, "waitingBytes": 0, "oldestWaiting": null,
            "lastUpload": null, "lastError": null, "failingSince": null, "lost": 0, "screenRecording": false,
            "key": { "exists": false, "id": null, "exported": false },
            "restore": { "state": "idle", "available": 0, "done": 0, "total": 0, "error": null }, "otherKeys": 0
        }
    });
    (config, settings)
}

impl EngineApi for FakeEngine {
    fn pill_snapshot(&self) -> PillSnapshot {
        self.lock().pill.clone()
    }
    fn pill_ack(&self, _seq: u64) {}
    fn pill_screen_clicked(&self) {
        let info = self.lock().meeting.as_ref().filter(|m| m.state != "processing").map(|m| {
            json!({
                "meeting": m.id, "screen": m.screen, "monitor": MONITORS[m.monitor],
                "monitors": MONITORS.iter().map(|name| json!({"id": name, "name": name})).collect::<Vec<_>>()
            })
        });
        if let Some(info) = info {
            self.sink.screen_menu(info);
        }
    }
    fn pill_screen_set(&self, meeting: &str, mode: &str, monitor: Option<&str>) -> Result<(), ApiError> {
        if !matches!(mode, "off" | "frames" | "video") {
            return Err(ApiError::new("bad_args", "Unknown screen mode."));
        }
        self.apply(|st, out| {
            let m = st.meeting.as_mut().filter(|m| m.id == meeting && m.state != "processing");
            let m = m.ok_or_else(|| ApiError::new("not_recording", "The meeting stopped."))?;
            if let Some(monitor) = monitor {
                let index = MONITORS.iter().position(|name| *name == monitor);
                m.monitor = index.ok_or_else(|| ApiError::new("bad_args", "Unknown monitor."))?;
                let args = Map::from_iter([("name".into(), json!(MONITORS[m.monitor]))]);
                m.notice = Some((Notice { key: "pill.screenMoved".into(), args }, Instant::now() + NOTICE));
            }
            m.screen = mode.into();
            st.meeting_pill(out);
            Ok(())
        })
    }
    fn pill_stop_clicked(&self) {
        let now = Instant::now();
        let stop = self.apply(|st, out| {
            let Some(m) = st.meeting.as_mut().filter(|m| m.state != "processing") else { return false };
            if m.confirm_until.is_some_and(|until| now < until) {
                return true;
            }
            m.confirm_until = Some(now + CONFIRM);
            st.meeting_pill(out);
            false
        });
        if stop {
            let _ = self.stop_meeting(StopReason::User);
        }
    }
    fn settings_state(&self) -> Value {
        #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
        let mut state = self.lock();
        #[cfg(target_os = "macos")]
        if state.settings_open {
            state.settings["permissions"] =
                voice_engine::permissions::view(&voice_engine::permissions::SystemPermissions).unwrap_or(Value::Null);
        }
        state.settings.clone()
    }
    fn settings_state_quiet(&self) -> Value {
        self.lock().settings.clone()
    }
    // Only the macOS app tells the engine when Settings opens and closes.
    fn settings_opened(&self) {
        #[cfg(target_os = "macos")]
        self.apply(|st, out| {
            st.settings_open = true;
            st.settings_changed(out);
        });
    }
    fn settings_closed(&self) {
        #[cfg(target_os = "macos")]
        self.apply(|st, _| st.settings_open = false);
    }
    fn settings_set(&self, key: &str, value: Value) -> Result<(), ApiError> {
        self.edit_settings(|st, out| {
            if key == "dictation.startAtLogin" {
                if st.pill.dev {
                    return Err(ApiError::new("dev_mode", "A development copy never starts at login."));
                }
                let on = value.as_bool().ok_or_else(|| invalid("Start at login takes true or false."))?;
                st.settings["config"]["dictation"]["startAtLogin"] = on.into();
            } else if let Some(field) = key.strip_prefix("storage.sync.") {
                let sync = &st.settings["config"]["storage"]["sync"];
                match field {
                    "enabled" if value == true && sync["tested"] != true => {
                        return Err(ApiError::new("needs_test", "Test the connection before you turn sync on."))
                    }
                    "enabled" if value.is_boolean() => {
                        st.settings["sync"]["state"] = json!(if value == true { "idle" } else { "off" })
                    }
                    "retention" if matches!(value.as_str(), Some("keep" | "days365" | "days90")) => {}
                    "service" if !matches!(value.as_str(), Some("upcloud" | "r2" | "other")) => {
                        return Err(invalid(format!("{key} can't be {value}")))
                    }
                    // The connection fields: changing one needs a new Test connection.
                    "service" | "endpoint" | "region" | "bucket" | "prefix" | "accessKeyId" if value.is_string() => {
                        if sync[field] != value {
                            st.untest_sync();
                        }
                    }
                    "secret" => return Err(invalid("Save the secret with settings_sync_save_secret.")),
                    _ => return Err(invalid(format!("{key} can't be {value}"))),
                }
                st.settings["config"]["storage"]["sync"][field] = value;
            } else {
                voice_engine::set_config(&mut st.config, key, value)?;
                st.refresh_config();
                if key.starts_with("ui.") {
                    st.restyle(out);
                }
            }
            Ok(())
        })
    }
    fn settings_save_provider(&self, mut save: Value) -> Result<(), ApiError> {
        self.edit_settings(|st, _| {
            // Track key presence, as the real Settings view does. Never retain a typed credential.
            if let Some(key) = save["apiKey"].as_str() {
                save["apiKey"] = json!(if key.trim().is_empty() { "" } else { PYANNOTE_TEST_KEY });
            }
            voice_engine::apply_provider_form(&mut st.config, &save)?;
            if save["target"] == "transcription" && save["provider"] == "orukeet" {
                st.config.language = "auto".into();
            }
            st.refresh_config();
            Ok(())
        })
    }
    /// Checked as the engine checks it; the fake keeps a stand-in, never the typed key.
    fn settings_save_key(&self, provider: &str, key: String) -> Result<(), ApiError> {
        self.edit_settings(|st, _| {
            let (provider, _) = voice_engine::checked_shared_key(provider, &key)?;
            st.config.set_shared_key(&provider, PYANNOTE_TEST_KEY);
            st.refresh_config();
            Ok(())
        })
    }
    fn settings_remove_key(&self, target: &str) -> Result<(), ApiError> {
        self.edit_settings(|st, _| {
            if target == "sync" {
                st.untest_sync();
                st.settings["config"]["storage"]["sync"]["secretSaved"] = false.into();
            } else {
                voice_engine::clear_provider_key(&mut st.config, target)?;
                st.refresh_config();
            }
            Ok(())
        })
    }
    /// Accepts the key `pk-ok`, typed or saved, as the mock page does; nothing goes to the network.
    fn settings_test_diarization(&self, endpoint: &str, api_key: Option<String>) -> Result<Value, ApiError> {
        let endpoint = normalize_endpoint(endpoint).map_err(|error| ApiError::new("config", error.message))?;
        let current = self.lock().config.diarization_config();
        let saved = current.is_cloud()
            && !current.api_key.is_empty()
            && diarization::pyannote_host(&current) == host_of(&endpoint);
        let key = match api_key.map(|k| k.trim().to_string()) {
            Some(key) if !key.is_empty() => key,
            None if saved => PYANNOTE_TEST_KEY.to_string(),
            _ => return Err(ApiError::new("config", "Enter the API key to test.")),
        };
        if key != PYANNOTE_TEST_KEY {
            return Err(ApiError::new("auth", "pyannoteAI refused the API key (fake engine)."));
        }
        Ok(json!({ "ok": true }))
    }
    /// Sorted and without duplicates, as the real engine answers.
    fn settings_list_models(&self, request: Value) -> Result<Vec<String>, ApiError> {
        let models = match request["provider"].as_str().unwrap_or_default() {
            "mistral" => {
                "mistral-medium-latest mistral-small-latest voxtral-mini-latest voxtral-mini-transcribe-realtime-3 \
                 voxtral-small-latest"
            }
            "openai" => "gpt-4o-mini-transcribe gpt-4o-transcribe whisper-1",
            "google" => "gemini-2.5-flash gemini-2.5-pro",
            "anthropic" => "claude-haiku-4-5 claude-sonnet-4-5",
            "openrouter" => "mistralai/mistral-small openai/gpt-4o-mini",
            "orukeet" => "orukeet-onnx-int8",
            _ => {
                let endpoint = request["endpoint"].as_str().unwrap_or_default();
                return Err(ApiError::new("network", format!("Could not reach {endpoint} (fake engine).")));
            }
        };
        Ok(models.split_whitespace().map(str::to_string).collect())
    }
    fn settings_model(&self, model: &str, action: &str) -> Result<(), ApiError> {
        self.apply(|st, out| {
            let id = match model {
                "orukeet" => "orukeet",
                "nemotron" => "nemotron",
                _ => return Err(ApiError::new("not_found", format!("Unknown model {model}"))),
            };
            // Whether the meeting that records labels its speakers with this model.
            let labelling = id == "nemotron"
                && st.speakers()["live"].as_array().is_some_and(|live| live.iter().any(|l| l["mode"] == "nemotron"));
            let downloading = st.download.is_some_and(|(d, _)| d == id);
            let state = &mut st.settings["models"][id];
            match action {
                "download" if state["stage"] == "installed" || downloading => return Ok(()),
                "download" => st.download = Some((id, Instant::now())),
                "cancel" => {
                    (state["stage"], state["percent"]) = (json!("missing"), Value::Null);
                    if downloading {
                        st.download = None;
                    }
                }
                "remove" if state["removable"] != true => {
                    return Err(ApiError::new("not_removable", "This model isn't in Voice's own folder."))
                }
                "remove" if labelling => {
                    return Err(ApiError::new("busy", "A meeting is labelling speakers with this model."))
                }
                "remove" => *state = model_state(id, None),
                _ => return Err(invalid(format!("Unknown model action {action}"))),
            }
            st.settings_changed(out);
            Ok(())
        })
    }
    /// As the real engine: 0.1 keeps meetings in the data folder.
    fn settings_set_folder(&self, purpose: &str, path: PathBuf) -> Result<(), ApiError> {
        self.edit_settings(|st, _| {
            if purpose != "models" {
                return Err(invalid(format!("Unknown folder purpose {purpose}")));
            }
            st.config.local_model_directory = path.to_string_lossy().into_owned();
            st.refresh_config();
            Ok(())
        })
    }
    fn settings_clean_preview(&self, preview: Value) -> Result<String, ApiError> {
        let text = preview["text"].as_str().ok_or_else(|| invalid("preview.text is missing"))?;
        let languages = preview["languages"].as_array().into_iter().flatten();
        let cfg = voice_core::cleanup::CleanupConfig {
            remove_fillers: preview["enabled"].as_bool().unwrap_or(true),
            filler_languages: languages.filter_map(|c| c.as_str().map(str::to_string)).collect(),
            custom_fillers: preview["custom"].as_str().unwrap_or_default().to_string(),
            corrections: Vec::new(),
        };
        Ok(voice_core::cleanup::clean(text, &cfg))
    }
    /// Never on the network: the fake answers as an up-to-date copy.
    fn settings_check_updates(&self) -> Value {
        self.apply(|st, out| {
            st.settings["updates"] = json!({ "state": "upToDate", "version": null });
            st.settings_changed(out);
            st.settings["updates"].clone()
        })
    }
    fn settings_new_token(&self) -> Result<(), ApiError> {
        Ok(())
    }
    fn settings_import_ownkey(&self) -> Result<Value, ApiError> {
        let only = "A development copy imports Ownkey's settings only from a copy, with --import-ownkey <path>.";
        Err(ApiError::new("dev_mode", only))
    }
    fn settings_sync_test(&self) -> Result<Value, ApiError> {
        self.edit_settings(|st, _| {
            let sync = &mut st.settings["config"]["storage"]["sync"];
            if sync["secretSaved"] != true {
                return Err(ApiError::new("no_secret", "Save the secret access key first."));
            }
            if sync["bucket"] == "fail" {
                return Err(ApiError::new("bucket", "The bucket answered NoSuchBucket for fail."));
            }
            sync["tested"] = json!(true);
            if sync["enabled"] == true {
                st.settings["sync"]["state"] = json!("idle");
            }
            Ok(json!({ "otherKeys": 0 }))
        })
    }
    /// The fake keeps only that there is a secret.
    fn settings_sync_save_secret(&self, secret: String) -> Result<(), ApiError> {
        if secret.trim().is_empty() || secret.chars().count() > 1024 {
            return Err(invalid("The secret is 1 to 1024 characters."));
        }
        self.edit_settings(|st, _| {
            st.untest_sync();
            st.settings["config"]["storage"]["sync"]["secretSaved"] = json!(true);
            Ok(())
        })
    }
    fn settings_sync_key(&self, action: &str, code: Option<String>) -> Result<Value, ApiError> {
        self.edit_settings(|st, _| {
            let key = &mut st.settings["sync"]["key"];
            Ok(match action {
                "show" => {
                    (key["exists"], key["id"]) = (json!(true), json!("00000000"));
                    json!({ "code": FAKE_RECOVERY_CODE, "id": "00000000" })
                }
                "saved" => {
                    key["exported"] = json!(true);
                    Value::Null
                }
                "import" => {
                    let letters: String =
                        code.unwrap_or_default().chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
                    // RKV1 and 55 characters of base32, as a real code has.
                    if !letters.to_uppercase().starts_with("RKV1") || letters.len() != 59 {
                        return Err(invalid("That isn't a Rukoo Voice key."));
                    }
                    *key = json!({ "exists": true, "id": "00000000", "exported": true });
                    json!({ "id": "00000000" })
                }
                // Only macOS reads the key again on request, after a refused keychain dialog.
                #[cfg(target_os = "macos")]
                "retry" => {
                    let sync = &mut st.settings["sync"];
                    if sync["state"] == "key" {
                        (sync["state"], sync["lastError"], sync["key"]["exists"]) =
                            (json!("idle"), Value::Null, json!(true));
                    }
                    Value::Null
                }
                #[cfg(target_os = "macos")]
                _ => return Err(invalid("action is show, saved, import or retry.")),
                #[cfg(not(target_os = "macos"))]
                _ => return Err(invalid("action is show, saved or import.")),
            })
        })
    }
    /// The fake never touches the clipboard.
    fn settings_sync_key_copy(&self) -> Result<(), ApiError> {
        Ok(())
    }
    fn settings_sync_restore(&self, action: &str) -> Result<Value, ApiError> {
        self.edit_settings(|st, _| {
            let sync = &st.settings["config"]["storage"]["sync"];
            if sync["enabled"] != true || sync["tested"] != true {
                return Err(ApiError::new("off", "Turn sync on first."));
            }
            let restore = &mut st.settings["sync"]["restore"];
            match action {
                "list" => {
                    // The meetings the fake's bucket holds that aren't "on this computer".
                    let meetings = json!([
                        { "id": "m-20261028-140000-a1b2", "title": "Design review", "startedAt": 1_793_196_000_000u64, "duration": 2_712_000 },
                        { "id": "m-20261021-090000-c3d4", "title": "Weekly", "startedAt": 1_792_573_200_000u64, "duration": 1_800_000 }
                    ]);
                    let available = meetings.as_array().map_or(0, Vec::len);
                    *restore = json!({ "state": "available", "available": available, "done": 0, "total": 0, "error": null });
                    Ok(json!({ "meetings": meetings }))
                }
                "start" => {
                    *restore = json!({ "state": "done", "available": 0, "done": 2, "total": 2, "error": null });
                    Ok(Value::Null)
                }
                _ => Err(invalid("action is list or start.")),
            }
        })
    }
    fn settings_start_page(&self) -> Option<String> {
        self.lock().start_page.take()
    }
    fn folder_path(&self, folder: Folder) -> Option<PathBuf> {
        let st = self.lock();
        let settings = &st.settings;
        Some(match folder {
            Folder::Clips => self.data_dir.join("Clips"),
            Folder::Logs => voice_core::paths::logs_dir(&self.data_dir),
            // As the real engine: the folder chosen in Settings, else Voice's own models/.
            Folder::Models => match settings["config"]["local"]["modelFolder"].as_str().unwrap_or("").trim() {
                "" => voice_core::paths::models_dir(&self.data_dir),
                chosen => PathBuf::from(chosen),
            },
            Folder::Recordings => PathBuf::from(settings["storage"]["folder"].as_str()?),
            Folder::Bridge => {
                voice_protocol::paths::bridge_path_here(voice_protocol::Side::Voice)?.parent()?.to_path_buf()
            }
        })
    }
    fn start_meeting(&self) -> Result<String, ApiError> {
        self.apply(|st, out| {
            if let Some(m) = st.meeting.as_ref().filter(|m| m.state != "processing") {
                return Err(ApiError::new("busy", format!("Meeting {} is already recording.", m.id)));
            }
            st.meetings_started += 1;
            let now = Instant::now();
            let id = format!("fake-{}", st.meetings_started);
            st.meeting = Some(Meeting {
                id: id.clone(),
                state: "recording",
                saved_at: now,
                started: now,
                confirm_until: None,
                compact_at: Some(now + COMPACT),
                compact: false,
                resend_at: now + RESEND,
                monitor: 0,
                screen: st.settings["config"]["meetings"]["screen"].as_str().unwrap_or("off").into(),
                notice: None,
            });
            st.meeting_pill(out);
            out.push(Out::Tray(st.tray()));
            // Settings > Speaker labels lists the meeting.
            st.settings_changed(out);
            Ok(id)
        })
    }
    fn stop_meeting(&self, _reason: StopReason) -> Result<(), ApiError> {
        self.apply(|st, out| {
            let m = st.meeting.as_mut().filter(|m| m.state != "processing");
            let m = m.ok_or_else(|| ApiError::new("not_recording", "No meeting is recording."))?;
            (m.state, m.saved_at, m.confirm_until, m.compact) = ("processing", Instant::now() + SAVING, None, false);
            st.meeting_pill(out);
            out.push(Out::Tray(st.tray()));
            Ok(())
        })
    }
    fn pause_meeting(&self) -> Result<(), ApiError> {
        self.change_paused(true)
    }
    fn resume_meeting(&self) -> Result<(), ApiError> {
        self.change_paused(false)
    }
    fn ui(&self) -> UiOptions {
        self.lock().ui()
    }
    fn system_looks_changed(&self) {
        self.apply(|st, out| {
            st.restyle(out);
            st.settings_changed(out);
        });
    }
    fn tray_state(&self) -> TrayState {
        self.lock().tray()
    }
    fn shutdown(&self) {
        self.stopped.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use voice_engine::Notification;

    struct Settings(mpsc::Sender<Value>);
    impl UiSink for Settings {
        fn pill(&self, _: PillSnapshot) {}
        fn level(&self, _: f32) {}
        fn tray(&self, _: TrayState) {}
        fn notify(&self, _: Notification) {}
        fn ui_changed(&self) {}
        fn settings(&self, value: Value) {
            self.0.send(value).unwrap();
        }
    }

    #[test]
    fn fake_settings_publish_successful_changes_and_preserve_shared_models() {
        let options = EngineOptions {
            data_dir: PathBuf::from("fake-voice"),
            exe_dir: PathBuf::new(),
            dev_mode: true,
            test_sources: None,
            test_screen: None,
            test_monitor: None,
            dump_empty_dictation: false,
            import_ownkey_from: None,
            version: "test".into(),
        };
        let (send, events) = mpsc::channel();
        let engine = FakeEngine::start(options, Arc::new(Settings(send)), "meeting").unwrap();
        let state = events.try_iter().last().unwrap();
        let model = &state["models"]["nemotron"];
        assert_eq!(model["stage"], "installed");
        assert_eq!(model["location"], "ownkey");
        assert_eq!(model["removable"], false);
        assert!(Path::new(model["path"].as_str().unwrap())
            .ends_with(Path::new("ownkey-models").join("nemotron-3-diarization")));
        assert_eq!(engine.settings_model("nemotron", "remove").unwrap_err().code, "not_removable");
        assert_eq!(engine.settings_sync_test().unwrap_err().code, "no_secret");
        assert!(events.try_recv().is_err());
        engine.settings_sync_save_secret("test".into()).unwrap();
        let saved = events.try_recv().unwrap();
        assert_eq!(saved["seq"], state["seq"].as_u64().unwrap() + 1);
        assert_eq!(saved["config"]["storage"]["sync"]["secretSaved"], true);
        engine.settings_sync_test().unwrap();
        assert_eq!(events.try_recv().unwrap()["config"]["storage"]["sync"]["tested"], true);
        engine.settings_remove_key("sync").unwrap();
        let removed = events.try_recv().unwrap();
        assert_eq!(removed["config"]["storage"]["sync"]["secretSaved"], false);
        assert_eq!(removed["config"]["storage"]["sync"]["tested"], false);
        assert_eq!(removed, engine.settings_state_quiet());
        assert!(events.try_recv().is_err());
        let form = json!({ "target": "diarization", "provider": "pyannote", "endpoint": "", "model": "precision-3",
            "apiKey": "fixture-only-entered-key", "consent": true, "liveSpeakers": true });
        engine.settings_save_provider(form).unwrap();
        let updated = events.try_recv().unwrap();
        assert_eq!(updated["speakers"]["consent"]["state"], "granted");
        assert_eq!(updated["config"]["meetings"]["diarizationKeySaved"], true);
        assert_eq!(engine.lock().config.meetings_diarization_api_key, PYANNOTE_TEST_KEY);
        assert_eq!(engine.settings_test_diarization("", None).unwrap(), json!({"ok": true}));
        assert_eq!(updated["config"]["storage"], removed["config"]["storage"]);
        // A provider's key is saved once, for every form on that provider, and never reaches the page.
        assert_eq!(engine.settings_save_key("custom", "sk-x".into()).unwrap_err().code, "invalid_value");
        engine.settings_save_key("mistral", "sk-test-4711".into()).unwrap();
        let keyed = events.try_recv().unwrap();
        assert_eq!(keyed["config"]["apiKeys"]["mistral"]["saved"], true);
        assert_eq!(keyed["config"]["rewriting"]["keySaved"], true, "rewriting is on Mistral");
        assert!(!keyed.to_string().contains("sk-test-4711"));
        engine.settings_remove_key("mistral").unwrap();
        assert_eq!(events.try_recv().unwrap()["config"]["rewriting"]["keySaved"], false);
        engine.shutdown();
    }
}
