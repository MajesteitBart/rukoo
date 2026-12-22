//! The Settings window (pill-settings-design.md 4.1): built on demand, centred under the cursor, in the
//! theme's background before the page loads so it never flashes white.

use std::path::PathBuf;

use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use voice_engine::{EngineApi, Theme, UiOptions};

#[cfg(target_os = "macos")]
use crate::appearance;
use crate::catalog::{keys, Catalog};

pub const LABEL: &str = "settings";

/// The pages and groups `settings.html?page=` opens at (voice/ui/API.md).
const PAGES: &[&str] = &[
    "keys",
    "transcription",
    "dictionary",
    "fillers",
    "rewriting",
    "meetingTranscription",
    "speakers",
    "storage",
    "rukoo",
    "import",
    "status",
    "rolling",
    "dictation",
    "meetings",
    "general",
    "about",
];

/// The page's `--bg`.
fn background(theme: Theme) -> Color {
    match theme {
        Theme::Dark => Color(0x0f, 0x10, 0x13, 0xff),
        Theme::Light => Color(0xee, 0xf0, 0xf3, 0xff),
    }
}

#[cfg(not(target_os = "macos"))]
fn native_theme(theme: Theme) -> tauri::Theme {
    match theme {
        Theme::Dark => tauri::Theme::Dark,
        Theme::Light => tauri::Theme::Light,
    }
}

/// Shows Settings, building it at `page` when needed. Never call on the event loop thread.
pub fn open(
    app: &AppHandle,
    engine: &dyn EngineApi,
    catalog: &Catalog,
    webview_dir: Option<PathBuf>,
    focus: bool,
    page: Option<String>,
) -> tauri::Result<WebviewWindow> {
    let window = match app.get_webview_window(LABEL) {
        Some(window) => {
            let _ = window.unminimize();
            // An open window goes to the page it comes forward for, such as API keys after a dictation without a
            // key (voice/ui/API.md, `settings://page`); without a known page it stays where the user left it.
            if let Some(page) = page.as_deref().filter(|page| PAGES.contains(page)) {
                let _ = app.emit_to(LABEL, "settings://page", serde_json::json!({ "page": page }));
            }
            window
        }
        None => {
            let url = match page.as_deref() {
                Some(page) if PAGES.contains(&page) => format!("settings.html?page={page}"),
                Some(page) => {
                    log::warn!("settings: unknown start page {page}; opening the top page");
                    "settings.html".to_string()
                }
                None => "settings.html".to_string(),
            };
            let ui = engine.ui();
            let mut builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App(url.into()))
                .title(catalog.text(ui.locale, keys::SETTINGS_TITLE))
                .inner_size(760.0, 680.0)
                .min_inner_size(480.0, 480.0)
                .resizable(true)
                .background_color(background(ui.theme))
                .focused(focus)
                .visible(false)
                .disable_drag_drop_handler();
            // On macOS tao would pin the whole app with this theme.
            #[cfg(not(target_os = "macos"))]
            {
                builder = builder.theme(Some(native_theme(ui.theme)));
            }
            if let Some(dir) = webview_dir {
                builder = builder.data_directory(dir);
            }
            // The default style puts the web view under a translucent bar that came up near-black over a light page.
            #[cfg(target_os = "macos")]
            {
                builder = builder.title_bar_style(tauri::TitleBarStyle::Transparent);
            }
            let window = builder.build()?;
            #[cfg(target_os = "macos")]
            {
                appearance::apply_to_window(&window, &ui);
                appearance::log_state(&window, "settings window built");
            }
            place_under_cursor(&window);
            window
        }
    };
    window.show()?;
    if focus {
        window.set_focus()?;
    }
    // On macOS Settings' pushed states read the privacy permissions while it exists.
    #[cfg(target_os = "macos")]
    engine.settings_opened();
    Ok(window)
}

fn place_under_cursor(window: &WebviewWindow) {
    let Some((work, target_scale)) = crate::pill::window::cursor_work_area() else {
        let _ = window.center();
        return;
    };
    let (Ok(size), Ok(scale)) = (window.outer_size(), window.scale_factor()) else { return };
    // The window may sit on a monitor with another scale until it moves; size it for the target.
    let factor = target_scale / scale;
    let size = ((f64::from(size.width) * factor).round() as i32, (f64::from(size.height) * factor).round() as i32);
    // Centred in the work area, kept inside it.
    let x = work.left + ((work.width() - size.0) / 2).max(0);
    let y = work.top + ((work.height() - size.1) / 2).max(0);
    let _ = window.set_position(PhysicalPosition::new(x, y));
}

/// Theme or language changed while Settings is open.
pub fn apply_ui(app: &AppHandle, ui: &UiOptions, catalog: &Catalog) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    let _ = window.set_title(&catalog.text(ui.locale, keys::SETTINGS_TITLE));
    let _ = window.set_background_color(Some(background(ui.theme)));
    #[cfg(not(target_os = "macos"))]
    let _ = window.set_theme(Some(native_theme(ui.theme)));
    #[cfg(target_os = "macos")]
    {
        appearance::apply_to_window(&window, ui);
        appearance::log_state(&window, "settings window restyled");
    }
}
