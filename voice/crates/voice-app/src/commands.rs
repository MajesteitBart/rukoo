//! Every Tauri command in voice/ui/API.md, run on Tauri's blocking pool since engine calls can block.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use serde_json::Value;
use tauri::{State, WebviewWindow};
use voice_engine::{ApiError, Engine, EngineApi, Folder, PillSnapshot};

use crate::catalog::{keys, Catalog};
use crate::pill::place::Layout;
use crate::pill::Pill;
use crate::shell::Shell;
use crate::sink::AppSink;
use crate::tray::Tray;

/// The app's state, managed by Tauri.
pub struct Shared {
    pub engine: Engine,
    pub pill: Arc<Pill>,
    pub tray: Arc<Tray>,
    pub sink: Arc<AppSink>,
    pub shell: Arc<dyn Shell>,
    pub catalog: Arc<Catalog>,
    /// The webview's profile in the data folder; `None` where the webview keeps its own store (macOS).
    pub webview_dir: Option<PathBuf>,
    /// How often the Settings page asked for its state: it loaded and its IPC works.
    pub settings_loads: AtomicU64,
    pub shut_down: AtomicBool,
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|e| ApiError::new("failed", format!("The command stopped: {e}")))?
}

fn failed(error: String) -> ApiError {
    ApiError::new("failed", error)
}

/// Each privacy permission's System Settings pane (macOS 27); System Audio shares Screen Recording's.
#[cfg(target_os = "macos")]
const PERMISSION_PANES: [(&str, &str); 5] = [
    ("microphone", "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"),
    ("systemAudio", "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"),
    ("inputMonitoring", "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent"),
    ("accessibility", "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"),
    ("screenRecording", "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"),
];

#[cfg(target_os = "macos")]
fn open_permission(shell: &dyn Shell, permission: &str) -> Result<(), ApiError> {
    let pane = PERMISSION_PANES.iter().find(|(id, _)| *id == permission);
    let (_, url) = pane.ok_or_else(|| ApiError::new("invalid_value", format!("Unknown permission {permission}")))?;
    // macOS lists an app under Screen Recording only once it asked.
    if permission == "screenRecording" {
        shell.request_screen_recording();
    }
    shell.open_url(url).map_err(failed)
}

/// The page names a link and never sends a URL.
fn open_link(shell: &dyn Shell, link: &str) -> Result<(), ApiError> {
    let url = match link {
        "orukeet" => "https://huggingface.co/oruk/orukeet",
        "nemotron" => "https://huggingface.co/nvidia/Nemotron-3-Diarization",
        _ => return Err(ApiError::new("invalid_value", format!("Unknown link {link}"))),
    };
    shell.open_url(url).map_err(failed)
}

fn open_folder(engine: &dyn EngineApi, shell: &dyn Shell, name: &str) -> Result<(), ApiError> {
    let folder = match name {
        "clips" => Folder::Clips,
        "logs" => Folder::Logs,
        "bridge" => Folder::Bridge,
        "recordings" => Folder::Recordings,
        "models" => Folder::Models,
        _ => return Err(ApiError::new("invalid_value", format!("Unknown folder {name}"))),
    };
    let path = engine
        .folder_path(folder)
        .ok_or_else(|| ApiError::new("not_found", format!("Voice has no {name} folder yet.")))?;
    if !Path::new(&path).is_dir() {
        return Err(ApiError::new("not_found", format!("{} doesn't exist yet.", path.display())));
    }
    shell.open_path(&path).map_err(failed)
}

/// Shows the folder picker where the folder is now and saves the choice; `None` when the user cancelled.
fn choose_folder(
    engine: &dyn EngineApi,
    shell: &dyn Shell,
    catalog: &Catalog,
    purpose: &str,
    owner: Option<isize>,
) -> Result<Option<String>, ApiError> {
    let (title_key, folder) = match purpose {
        "clips" => ("settings.rolling.folder", Folder::Clips),
        "models" => (keys::FOLDER_MODELS, Folder::Models),
        "recordings" => (keys::FOLDER_RECORDINGS, Folder::Recordings),
        _ => return Err(ApiError::new("invalid_value", format!("Unknown folder purpose {purpose}"))),
    };
    let title = catalog.text(engine.ui().locale, title_key);
    let start = engine.folder_path(folder);
    let Some(path) = shell.pick_folder(&title, start.as_deref(), owner).map_err(failed)? else { return Ok(None) };
    engine.settings_set_folder(purpose, path.clone())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn pill_snapshot(window: WebviewWindow, state: State<'_, Shared>) -> Result<PillSnapshot, ApiError> {
    state.pill.page_called(window.label());
    let engine = state.engine.clone();
    blocking(move || Ok(engine.pill_snapshot())).await
}

#[tauri::command]
pub async fn pill_ack(seq: u64, state: State<'_, Shared>) -> Result<(), ApiError> {
    state.pill.ack(seq);
    let engine = state.engine.clone();
    blocking(move || {
        engine.pill_ack(seq);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn pill_layout(layout: Layout, state: State<'_, Shared>) -> Result<(), ApiError> {
    state.pill.layout(layout);
    Ok(())
}

#[tauri::command]
pub async fn settings_state(state: State<'_, Shared>) -> Result<Value, ApiError> {
    state.settings_loads.fetch_add(1, Ordering::Relaxed);
    let engine = state.engine.clone();
    blocking(move || Ok(engine.settings_state())).await
}

/// Commands that forward directly to the engine share the blocking-pool dispatch.
macro_rules! engine_commands {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $out:ty [$($pass:expr),*];)*) => { $(
        #[tauri::command]
        pub async fn $name($($arg: $ty,)* state: State<'_, Shared>) -> Result<$out, ApiError> {
            let engine = state.engine.clone();
            blocking(move || engine.$name($($pass),*)).await
        }
    )* };
}
engine_commands! {
    settings_rolling(action: String) -> String [&action];
    settings_set(key: String, value: Value) -> () [&key, value];
    settings_save_provider(save: Value) -> () [save];
    settings_save_key(provider: String, key: String) -> () [&provider, key];
    settings_remove_key(target: String) -> () [&target];
    settings_list_models(request: Value) -> Vec<String> [request];
    settings_test_diarization(endpoint: String, api_key: Option<String>) -> Value [&endpoint, api_key];
    settings_model(model: String, action: String) -> () [&model, &action];
    settings_clean_preview(preview: Value) -> String [preview];
    settings_new_token() -> () [];
    settings_import_ownkey() -> Value [];
    settings_sync_test() -> Value [];
    settings_sync_save_secret(secret: String) -> () [secret];
    settings_sync_key(action: String, code: Option<String>) -> Value [&action, code];
    settings_sync_key_copy() -> () [];
    settings_sync_restore(action: String) -> Value [&action];
}

#[tauri::command]
pub async fn settings_choose_folder(
    purpose: String,
    window: WebviewWindow,
    state: State<'_, Shared>,
) -> Result<Option<String>, ApiError> {
    #[cfg(windows)]
    let owner = window.hwnd().ok().map(|hwnd| hwnd.0 as isize);
    #[cfg(target_os = "macos")]
    let owner = window.ns_window().ok().map(|window| window as isize);
    #[cfg(not(any(windows, target_os = "macos")))]
    let owner = {
        let _ = &window;
        None
    };
    let (engine, shell, catalog) = (state.engine.clone(), state.shell.clone(), state.catalog.clone());
    blocking(move || choose_folder(&*engine, &*shell, &catalog, &purpose, owner)).await
}

#[tauri::command]
pub async fn settings_open_folder(folder: String, state: State<'_, Shared>) -> Result<(), ApiError> {
    let (engine, shell) = (state.engine.clone(), state.shell.clone());
    blocking(move || open_folder(&*engine, &*shell, &folder)).await
}

#[tauri::command]
pub async fn settings_open_link(link: String, state: State<'_, Shared>) -> Result<(), ApiError> {
    let shell = state.shell.clone();
    blocking(move || open_link(&*shell, &link)).await
}

/// macOS only: Settings' Open button of a privacy permission.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn settings_open_permission(permission: String, state: State<'_, Shared>) -> Result<(), ApiError> {
    let shell = state.shell.clone();
    blocking(move || open_permission(&*shell, &permission)).await
}

#[tauri::command]
pub async fn settings_check_updates(state: State<'_, Shared>) -> Result<Value, ApiError> {
    let engine = state.engine.clone();
    blocking(move || Ok(engine.settings_check_updates())).await
}

/// Hides Settings from screen capture while a key dialog is open, as the pill hides itself.
#[tauri::command]
pub async fn settings_protect(on: bool, window: WebviewWindow) -> Result<(), ApiError> {
    window
        .set_content_protected(on)
        .map_err(|e| failed(format!("Settings couldn't change its capture protection: {e}")))
}

#[tauri::command]
pub async fn settings_close(window: WebviewWindow) -> Result<(), ApiError> {
    window.close().map_err(|e| failed(format!("Could not close Settings: {e}")))
}

pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        pill_snapshot,
        pill_ack,
        pill_layout,
        settings_state,
        settings_rolling,
        settings_set,
        settings_save_provider,
        settings_save_key,
        settings_remove_key,
        settings_list_models,
        settings_test_diarization,
        settings_model,
        settings_choose_folder,
        settings_open_folder,
        settings_open_link,
        #[cfg(target_os = "macos")]
        settings_open_permission,
        settings_clean_preview,
        settings_check_updates,
        settings_new_token,
        settings_import_ownkey,
        settings_sync_test,
        settings_sync_save_secret,
        settings_sync_key,
        settings_sync_key_copy,
        settings_sync_restore,
        settings_protect,
        settings_close,
    ]
}
