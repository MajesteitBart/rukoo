//! Rukoo Voice's behavior behind one API: dictation, the pill, Settings and meetings. voice-app drives
//! [`api::EngineApi`] and renders [`api::UiSink`]; nothing here opens a window, so all of it is testable.

pub mod api;
pub mod autostart;
pub mod cache;
mod dictation;
mod engine;
pub mod media;
pub mod meetings;
pub mod permissions;
mod pill;
mod platform;
#[cfg(windows)]
mod rolling;
pub mod services;
mod settings;
pub mod sync;

use std::fs;
use std::sync::{Arc, OnceLock, Weak};

use voice_bridge::{ControlError, EventLog};
use voice_core::config::{Config, ConfigError};
use voice_core::paths::DATA_DIR_ENV;
use voice_core::providers::{missing_key_message, shared_key_applies, Purpose};
use voice_protocol::paths::{bridge_path, Platform};
use voice_protocol::Side;
use voice_screen_files::policy::reserve_ok;

pub use api::{
    Activity, ApiError, Edge, Engine, EngineApi, EngineOptions, Folder, Locale, MeetingPill, Notice, Notification,
    PillPhase, PillRepair, PillSnapshot, StopReason, Theme, TrayState, UiOptions, UiSink,
};
pub use platform::SystemInfo;
pub use services::Services;
pub use settings::{
    apply_provider_form, checked_shared_key, clear_provider_key,
    keys::{set as set_config, view as settings_config},
    providers,
};

use crate::dictation::Dictation;
use crate::engine::{Core, EngineImpl, Parts};
use crate::media::{FreeBytes, MediaService};
use crate::meetings::controller::{self, Controller, ControllerOptions};
use crate::meetings::diarization::{self, CurrentConfig};
use crate::meetings::screen::{ScreenOptions, ScreenSupervisor};
use crate::meetings::Meetings;
use crate::settings::SettingsRuntime;

/// Notification titles the engine uses besides dictation's (voice/ui/i18n `app.notify.*`).
pub const NOTIFY_SETTINGS: &str = "app.notify.settings";
pub const NOTIFY_WELCOME: &str = "app.notify.welcome";
pub use engine::{NOTIFY_CALL_SILENT, NOTIFY_SCREEN_PERMISSION};
pub use sync::NOTIFY_SYNC;

/// Every notification title the engine sends; voice-app checks that both catalogs have them.
pub const NOTIFY_TITLES: &[&str] = &[
    dictation::errors::TITLE_DICTATION,
    dictation::errors::TITLE_REWRITE,
    dictation::errors::TITLE_NO_TEXT_BOX,
    meetings::controller::NOTIFY_MEETING,
    NOTIFY_SETTINGS,
    NOTIFY_WELCOME,
    NOTIFY_SYNC,
];

/// The engine once it exists, for what reports to it before then.
type EngineCell = Arc<OnceLock<Weak<Core>>>;

/// Starts Voice: Settings (with the first-run Ownkey import), hotkeys, recordings, and Rukoo's bridge.
pub fn start(options: EngineOptions, sink: Arc<dyn UiSink>) -> Result<Engine, ApiError> {
    let services = Services::system(&options);
    start_with(options, sink, services)
}

/// [`start`] on other services: tests run the engine on fakes this way.
pub fn start_with(options: EngineOptions, sink: Arc<dyn UiSink>, services: Services) -> Result<Engine, ApiError> {
    let data_dir = options.data_dir.clone();
    let dev_mode = options.dev_mode;
    fs::create_dir_all(&data_dir).map_err(|e| {
        ApiError::new("failed", format!("Voice couldn't make its data folder {}: {e}", data_dir.display()))
    })?;
    let first_run = Config::is_first_run(&data_dir);
    let mut notices: Vec<(&str, String)> = Vec::new();
    let mut cfg = match Config::load_as(&data_dir, dev_mode) {
        Ok(cfg) => cfg,
        Err(damaged @ ConfigError::Damaged { .. }) => {
            notices.push((NOTIFY_SETTINGS, damaged.to_string()));
            Config::defaults(dev_mode)
        }
        Err(e) => return Err(ApiError::new("config", e.to_string())),
    };
    let mut save = first_run;
    if first_run {
        // Voice transcribes on this computer unless the user picks a provider (voice/ui/API.md).
        cfg.switch_audio_provider("orukeet");
    }
    // The import: automatic on an installed copy's first start, else only with --import-ownkey <copy>.
    let mut start_page = None;
    let installed_first = || services.ownkey_config.clone().filter(|p| first_run && !dev_mode && p.is_file());
    let source = options.import_ownkey_from.clone().or_else(installed_first);
    if let Some(path) = source {
        match settings::ownkey::read(&path) {
            Ok((result, raw)) => {
                let report = settings::ownkey::apply(&result, &raw, &mut cfg, dev_mode);
                settings::ownkey::save_report(&data_dir, &report);
                start_page = Some("import".to_string());
                save = true;
            }
            Err(e) if options.import_ownkey_from.is_some() => {
                notices.push((NOTIFY_SETTINGS, format!("Ownkey's settings weren't imported: {}", e.message)));
            }
            Err(_) => {}
        }
    }
    save |= cfg.resolve_same_meeting_provider();
    if save {
        cfg.save(&data_dir).map_err(|e| ApiError::new("config", format!("Voice couldn't save Settings: {e}")))?;
    }
    // Decision 6: an installed copy starts at login from its first start; never re-enabled later.
    if first_run && !dev_mode {
        let _ = services.autostart.set(true);
    }
    let sources = match options.test_sources.as_deref().filter(|_| dev_mode) {
        Some(text) => controller::parse_sources(text).unwrap_or_else(|e| {
            notices.push((NOTIFY_SETTINGS, format!("RUKOO_VOICE_TEST_SOURCES was ignored: {e}")));
            controller::default_sources()
        }),
        None => controller::default_sources(),
    };
    let log = EventLog::open(&data_dir).ok();
    let discovery = services.discovery_path.clone().or_else(|| {
        let data = data_dir.display().to_string();
        let env = |name: &str| if name == DATA_DIR_ENV { Some(data.clone()) } else { std::env::var(name).ok() };
        bridge_path(Side::Voice, Platform::current(), &env).map(Into::into)
    });
    // Reports reach the engine once it exists; nothing records before `recover` below, so none is lost.
    let engine: EngineCell = Arc::new(OnceLock::new());
    let opened_meetings =
        |e: std::io::Error| ApiError::new("failed", format!("Voice couldn't open its meetings folder: {e}"));
    let controller = Controller::new(
        ControllerOptions {
            data_dir: data_dir.clone(),
            recorder_exe: services.recorder_exe.clone(),
            sources,
            timing: services.controller.clone(),
        },
        on_core(&engine, |core, change| core.on_meeting(change)),
    )
    .map_err(opened_meetings)?;
    let screen = ScreenSupervisor::new(
        ScreenOptions {
            data_dir: data_dir.clone(),
            exe: services.screen_exe.clone(),
            // Development copies only, like RUKOO_VOICE_TEST_SOURCES.
            test: options.test_screen.clone().filter(|_| dev_mode),
            test_monitor: options.test_monitor.clone().filter(|_| dev_mode),
            timing: services.screen_timing.clone(),
            free_bytes: Some(free_bytes(&services)),
        },
        log.clone(),
        on_core(&engine, |core, change| core.on_screen(change)),
    )
    .map_err(opened_meetings)?;
    // Before the bridge opens, so a meeting Rukoo starts at once keeps them too.
    controller.library().set_retention(cfg.meetings_retention);
    controller.set_screen(engine::screen_mode(&cfg), screen.available());
    // Without a sync store (locked, damaged, newer) retention keeps every meeting's media while it's on.
    let reserve = {
        let (controller, system) = (Arc::clone(&controller), Arc::clone(&services.system));
        let root = controller.library().root().to_path_buf();
        move |bytes| system.free_bytes(&root).is_none_or(|free| reserve_ok(free, bytes, controller.current().is_some()))
    };
    let sync_changed = on_core(&engine, |core, ()| core.sync_changed());
    let (sync, sync_error) = match voice_sync::BucketSync::open(voice_sync::SyncOptions {
        data_dir: data_dir.clone(),
        meetings_dir: controller.library().root().to_path_buf(),
        protector: Arc::clone(&services.protector),
        screen: Arc::clone(&services.screen_files),
        now: Arc::new(meetings::now_ms),
        reserve: Arc::new(reserve),
        timing: services.sync_timing.clone(),
        on_change: Arc::new(move || sync_changed(())),
    }) {
        Ok(sync) => (Some(Arc::new(sync)), None),
        Err(e) => {
            log::error!("sync: Voice runs without bucket sync: {}", e.message);
            (None, Some(e))
        }
    };
    // Settings from another computer that Voice stopped applying halfway go back first.
    if let Some(sync) = &sync {
        settings::recover_sync_apply(&mut cfg, sync, &data_dir);
    }
    if sync::migrate_secret(&mut cfg, sync.as_deref(), &data_dir, Arc::clone(&services.protector)) {
        if let Err(e) = cfg.save(&data_dir) {
            log::error!("sync: config.json wasn't saved after moving the bucket secret: {e}");
        }
    }
    let media = MediaService::new(
        &data_dir,
        Arc::clone(&controller),
        sync.clone(),
        Arc::clone(&services.screen_media),
        free_bytes(&services),
    );
    media.cache().set_limit(sync::cache_limit(&cfg, services.sync_timing.cache_gb));
    // The diarizer Settings choose when Rukoo asks, for `speakers.split` and `speakers.diarize`.
    let cell = Arc::clone(&engine);
    let diarizers = Arc::new(move || {
        let Some(core) = cell.get().and_then(Weak::upgrade) else {
            return Err(ControlError::failed("Voice is starting or quitting."));
        };
        // The upload checks the Settings saved by then once more before it starts.
        let weak = Arc::downgrade(&core);
        let current: CurrentConfig = Arc::new(move || weak.upgrade().map(|core| core.config()));
        diarization::post_diarizer(&core.config(), core.svc.speech.as_ref(), current)
    });
    let meetings = Meetings::new(controller, screen, log, discovery, &options.version, Arc::clone(&media), diarizers);
    let parts = Parts { config: cfg, meetings, settings: SettingsRuntime::new(start_page), sync, media };
    let core = Arc::new(Core::new(options, services, sink, parts));
    let _ = engine.set(Arc::downgrade(&core));
    core.set_this();
    if let Some(sync) = &core.sync {
        sync.set_pull_hooks(Arc::new(sync::EnginePull(Arc::downgrade(&core))));
    }
    if let Some(control) = core.meetings.control() {
        control.set_engine(Arc::downgrade(&core));
        let weak = Arc::downgrade(&core);
        control.set_retry(Box::new(move |id, held| {
            let core = weak.upgrade().ok_or("Voice is quitting.")?;
            crate::meetings::transcription_allowed(&core.config())?;
            log::info!("meeting: {id}: transcribing again for Rukoo");
            core.follow_held(id, held);
            Ok(())
        }));
    }
    if let Some(e) = &sync_error {
        core.sync_rt.store_failed(e);
    }
    let cfg = core.config();
    sync::configure_sync(&core, &cfg);
    core.svc.speech.set_speaker_gpu(cfg.meetings_speakers_gpu);
    core.svc.speech.local_configure(core.registry(&cfg), cfg.idle_timeout());
    if let Err(e) = Dictation::start(&core) {
        notices.push((dictation::errors::TITLE_DICTATION, format!("Keyboard setup is incomplete. {e}")));
    }
    // Reattach or finalize recordings, then finish stopped screen journals and unfinished transcripts.
    core.meetings.controller.recover();
    let live = core.meetings.controller.current().map(|r| r.id);
    core.meetings.screen.recover(live.as_deref());
    core.meetings.screen.probe_async();
    #[cfg(windows)]
    if cfg.rolling_on_launch {
        let weak = Arc::downgrade(&core);
        let _ = std::thread::Builder::new().name("rolling-launch".into()).spawn(move || {
            // Give an already running Mail time to discover Voice (5 s poll) and protect its windows.
            std::thread::sleep(std::time::Duration::from_secs(6));
            if let Some(core) = weak.upgrade() {
                core.launch_rolling();
            }
        });
    }
    for id in core.meetings.unfinished() {
        core.follow(&id);
    }
    core.settle_pulled();
    core.sweep();
    core.meetings.publish_status();
    if let Some(head) = core.meetings.log.as_ref().map(|log| log.head()) {
        let weak = Arc::downgrade(&core);
        let _ = std::thread::Builder::new().name("engine-watch".into()).spawn(move || engine::watch(weak, head));
    }
    let weak = Arc::downgrade(&core);
    let _ = std::thread::Builder::new().name("update-check".into()).spawn(move || settings::schedule_updates(weak));
    let status = first_run.then(|| settings::state(&core, false)["dictation"]["status"].as_str().map(str::to_string));
    match status.flatten().as_deref() {
        Some("modelMissing") => {
            let welcome =
                "Welcome to Rukoo Voice. Open Settings > Transcription to choose how your voice becomes text.";
            notices.push((NOTIFY_WELCOME, welcome.into()));
        }
        Some("noKey") => {
            // An import that chose a cloud provider without its key: API keys, or the form of the other
            // server dictation points at.
            let audio = core.config().dictation_audio();
            let page = if shared_key_applies(&audio.provider, &audio.endpoint) { "keys" } else { "transcription" };
            core.settings.open_next_at(page);
            let missing = missing_key_message(&audio.provider, &audio.endpoint, Purpose::Dictation);
            notices.push((NOTIFY_WELCOME, format!("Welcome to Rukoo Voice. {missing}")));
        }
        _ => {}
    }
    for (title, body) in notices {
        core.notify(title, body);
    }
    core.sink.tray(core.tray());
    core.note_rukoo();
    core.settings_changed();
    Ok(Arc::new(EngineImpl(core)))
}

/// A callback that runs `f` on the engine once it exists, and drops what comes before.
fn on_core<T: 'static>(
    engine: &EngineCell,
    f: impl Fn(&Arc<Core>, T) + Send + Sync + 'static,
) -> impl Fn(T) + Send + Sync + 'static {
    let engine = Arc::clone(engine);
    move |change| {
        if let Some(core) = engine.get().and_then(Weak::upgrade) {
            f(&core, change);
        }
    }
}

fn free_bytes(services: &Services) -> FreeBytes {
    let system = Arc::clone(&services.system);
    Arc::new(move |path: &std::path::Path| system.free_bytes(path))
}
