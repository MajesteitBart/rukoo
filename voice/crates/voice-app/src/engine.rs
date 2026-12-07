//! Starting the engine (or, in development, the fake one) and handing it to the parts that need it.

use std::path::PathBuf;
use std::sync::{Arc, OnceLock, Weak};

use voice_engine::{ApiError, Engine, EngineApi, EngineOptions, UiSink};

/// The engine, for parts built before it starts: the sink, the pill's stop window, the tray.
#[derive(Clone, Default)]
pub struct EngineSlot(Arc<OnceLock<Weak<dyn EngineApi>>>);

impl EngineSlot {
    pub fn set(&self, engine: &Engine) {
        let _ = self.0.set(Arc::downgrade(engine));
    }
    pub fn get(&self) -> Option<Engine> {
        self.0.get()?.upgrade()
    }
}

pub fn options(data_dir: PathBuf, dev_mode: bool, import_ownkey_from: Option<PathBuf>) -> EngineOptions {
    let exe_dir = std::env::current_exe().ok().and_then(|exe| exe.parent().map(PathBuf::from));
    // Test switches reach only a development copy.
    let dev_var = |name: &str| dev_mode.then(|| std::env::var(name).ok()).flatten().filter(|value| !value.is_empty());
    EngineOptions {
        data_dir,
        dev_mode,
        exe_dir: exe_dir.unwrap_or_else(|| PathBuf::from(".")),
        test_sources: dev_var("RUKOO_VOICE_TEST_SOURCES"),
        test_screen: dev_var("RUKOO_VOICE_TEST_SCREEN"),
        test_monitor: dev_var("RUKOO_VOICE_TEST_MONITOR"),
        // Only a macOS debug build keeps an empty dictation's audio: that file holds what someone said.
        dump_empty_dictation: cfg!(all(target_os = "macos", debug_assertions))
            && dev_var("RUKOO_VOICE_DUMP_EMPTY_DICTATION").is_some_and(|value| value == "1"),
        import_ownkey_from,
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

/// What to tell the user when the engine doesn't start.
pub fn start_failure(error: &ApiError, dev_mode: bool) -> String {
    if error.code != "not_ready" {
        return format!("Rukoo Voice couldn't start: {}", error.message);
    }
    let hint = if dev_mode {
        "To try the pill, its stop button, the tray and Settings, start it with --fake-engine \
         (scenarios: idle, meeting, dictation, cycle, first-run)."
    } else {
        "To try the windows in a development copy, set RUKOO_VOICE_DATA_DIR to a scratch folder \
         and start it with --fake-engine."
    };
    format!("This build of Rukoo Voice can't start: its engine isn't ready.\nDetails: {}\n\n{hint}", error.message)
}

pub fn start(options: EngineOptions, sink: Arc<dyn UiSink>, fake: Option<&str>) -> Result<Engine, ApiError> {
    if let Some(scenario) = fake {
        return Ok(crate::fake::FakeEngine::start(options, sink, scenario)?);
    }
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut services = voice_engine::Services::system(&options);
    // A press at the lock screen or from a switched-out session records nothing.
    #[cfg(target_os = "macos")]
    {
        services.at_console = Arc::new(crate::session_mac::at_the_console);
    }
    voice_engine::start_with(options, sink, services)
}
