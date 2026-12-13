//! `--dev-hooks <folder>` (development): a script (`voice/scripts/live-meeting.mjs`) writes
//! `<folder>/request.json` by rename, Voice removes it, acts and answers in `reply-<id>.json` the same way.
//! Commands: `status`, `start_meeting`, `stop_meeting`, `pill_screen_click`, `pill_screen_set`, `capture`,
//! `settings` (`settings_set`) and `sync` (Settings › Storage; `key` replies with the recovery code).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use voice_engine::{EngineApi, StopReason};

use crate::commands::Shared;
use crate::settings_window;

pub fn spawn(app: AppHandle, dir: PathBuf) {
    let _ = thread::Builder::new().name("dev-hooks".into()).spawn(move || {
        if let Err(error) = fs::create_dir_all(&dir) {
            log::error!("dev hooks: {}: {error}", dir.display());
            return;
        }
        log::warn!("dev hooks: listening in {}", dir.display());
        loop {
            thread::sleep(Duration::from_millis(100));
            let path = dir.join("request.json");
            let Ok(text) = fs::read_to_string(&path) else { continue };
            let _ = fs::remove_file(&path);
            let request: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            let id = request["id"].as_u64().unwrap_or(0);
            let reply = match handle(&app, &request) {
                Ok(result) => json!({ "id": id, "ok": true, "result": result }),
                Err(error) => json!({ "id": id, "ok": false, "error": error }),
            };
            let path = dir.join(format!("reply-{id}.json"));
            let tmp = path.with_extension("json.tmp");
            let text = serde_json::to_string_pretty(&reply).map_err(|e| e.to_string());
            let written = text.and_then(|text| {
                fs::write(&tmp, text)
                    .and_then(|()| fs::rename(&tmp, &path))
                    .map_err(|e| format!("{}: {e}", path.display()))
            });
            if let Err(error) = written {
                log::error!("dev hooks: {error}");
            }
        }
    });
}

fn handle(app: &AppHandle, request: &Value) -> Result<Value, String> {
    let shared = app.state::<Shared>();
    let engine = shared.engine.clone();
    let text = |name: &str| request[name].as_str();
    let done = |result: Result<(), voice_engine::ApiError>| result.map(|()| json!({})).map_err(|e| e.to_string());
    match text("cmd").unwrap_or_default() {
        "status" => {
            let tray = engine.tray_state();
            #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
            let mut status = json!({
                "pid": std::process::id(),
                "pill": engine.pill_snapshot(),
                "pillWindow": shared.pill.status(),
                "tray": { "meeting": tray.meeting, "meetingAtMs": tray.meeting_at_ms },
                "settings": engine.settings_state_quiet(),
            });
            // macOS: the windows' recipe as it reached AppKit, and whether Settings is open.
            #[cfg(target_os = "macos")]
            {
                status["pillNative"] = pill_native(app, &shared);
                status["settingsWindow"] = app.get_webview_window(settings_window::LABEL).is_some().into();
            }
            Ok(status)
        }
        "start_meeting" => engine.start_meeting().map(|id| json!({ "meeting": id })).map_err(|e| e.to_string()),
        "stop_meeting" => done(engine.stop_meeting(StopReason::User)),
        "pill_screen_click" => {
            engine.pill_screen_clicked();
            Ok(json!({}))
        }
        "pill_screen_set" => {
            let meeting = text("meeting").ok_or("pill_screen_set needs a meeting")?;
            done(engine.pill_screen_set(meeting, text("mode").ok_or("pill_screen_set needs a mode")?, text("monitor")))
        }
        "capture" => {
            let dir = text("dir").map(PathBuf::from).ok_or("capture needs a dir")?;
            capture(app, &shared, &dir, text("page").map(str::to_string))
        }
        "settings" => done(engine.settings_set(text("key").ok_or("settings needs a key")?, request["value"].clone())),
        "sync" => sync(&*engine, request),
        other => Err(format!("unknown dev hook {other:?}")),
    }
}

/// `Pill::native_status`, read on the event loop thread that owns the windows.
#[cfg(target_os = "macos")]
fn pill_native(app: &AppHandle, shared: &Shared) -> Value {
    let pill = shared.pill.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    if app.run_on_main_thread(move || drop(tx.send(pill.native_status()))).is_err() {
        return Value::Null;
    }
    rx.recv_timeout(Duration::from_secs(5)).unwrap_or_else(|_| json!({ "error": "the event loop didn't answer" }))
}

/// The bucket sync commands of Settings > Storage.
fn sync(engine: &dyn EngineApi, request: &Value) -> Result<Value, String> {
    let text = |name: &str| request[name].as_str().map(str::to_string);
    let result = match request["action"].as_str().unwrap_or_default() {
        "secret" => {
            engine.settings_sync_save_secret(text("secret").ok_or("secret needs a secret")?).map(|()| json!({}))
        }
        "test" => engine.settings_sync_test(),
        "key" => engine.settings_sync_key("show", None),
        "import" => engine.settings_sync_key("import", text("code")),
        #[cfg(target_os = "macos")]
        "retry" => engine.settings_sync_key("retry", None),
        "restore_list" => engine.settings_sync_restore("list"),
        "restore_start" => engine.settings_sync_restore("start"),
        "status" => Ok(engine.settings_state_quiet()["sync"].clone()),
        other => return Err(format!("unknown sync action {other:?}")),
    };
    result.map_err(|e| e.to_string())
}

fn capture(app: &AppHandle, shared: &Shared, dir: &Path, page: Option<String>) -> Result<Value, String> {
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let name = format!("voice-settings-{}.png", page.as_deref().unwrap_or("main"));
    let loads = shared.settings_loads.load(Ordering::Relaxed);
    let fresh = app.get_webview_window(settings_window::LABEL).is_none();
    settings_window::open(app, &*shared.engine, &shared.catalog, shared.webview_dir.clone(), false, page)
        .map_err(|e| e.to_string())?;
    let start = Instant::now();
    while fresh && shared.settings_loads.load(Ordering::Relaxed) <= loads {
        if start.elapsed() > Duration::from_secs(30) {
            return Err("the Settings page didn't load within 30 s".into());
        }
        thread::sleep(Duration::from_millis(50));
    }
    // The page draws its state after the first settings://state.
    thread::sleep(Duration::from_millis(1500));
    let png = |window, path: PathBuf| {
        let file = json!({ "file": path.display().to_string() });
        crate::capture::capture(window, &path).map_or_else(|error| error, |()| file)
    };
    Ok(json!({
        "pill": png(shared.pill.window(), dir.join("voice-pill.png")),
        "settings": png(app.get_webview_window(settings_window::LABEL), dir.join(name)),
    }))
}
