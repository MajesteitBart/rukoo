//! The tray icon, its menu and tooltip, and the engine's notifications (Windows balloons, notify_mac.rs).

use std::sync::{Arc, Mutex};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Wry};
use voice_engine::{Locale, Notification, TrayState};

use crate::catalog::{keys, Catalog};

const ID: &str = "voice";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayAction {
    Settings,
    Start,
    Pause,
    Resume,
    Stop,
    Quit,
    SaveClip,
    StopRolling,
}

/// Each action's menu id and catalog key, in the enum's order.
const ACTIONS: [(TrayAction, &str, &str); 8] = [
    (TrayAction::Settings, "settings", keys::TRAY_SETTINGS),
    (TrayAction::Start, "start", keys::TRAY_START),
    (TrayAction::Pause, "pause", keys::TRAY_PAUSE),
    (TrayAction::Resume, "resume", keys::TRAY_RESUME),
    (TrayAction::Stop, "stop", keys::TRAY_STOP),
    (TrayAction::Quit, "quit", keys::TRAY_QUIT),
    (TrayAction::SaveClip, "save-clip", "settings.rolling.save"),
    (TrayAction::StopRolling, "stop-rolling", "settings.rolling.stop"),
];

/// At most `max` UTF-16 units, ending in an ellipsis when cut.
fn cut(text: &str, max: usize) -> String {
    if text.encode_utf16().count() <= max {
        return text.to_string();
    }
    let (mut out, mut used) = (String::new(), 0);
    for c in text.chars() {
        used += c.len_utf16();
        if used > max - 1 {
            break;
        }
        out.push(c);
    }
    out.push('…');
    out
}

pub struct Tray {
    app: AppHandle,
    catalog: Arc<Catalog>,
    state: Mutex<(TrayState, Locale)>,
    /// The tray icon's window, which a Windows balloon needs.
    #[cfg(windows)]
    icon_window: Mutex<isize>,
}

impl Tray {
    pub fn new(app: &AppHandle, catalog: Arc<Catalog>, locale: Locale) -> Arc<Tray> {
        Arc::new(Tray {
            app: app.clone(),
            catalog,
            state: Mutex::new((TrayState::default(), locale)),
            #[cfg(windows)]
            icon_window: Mutex::new(0),
        })
    }
    fn current(&self) -> (TrayState, Locale) {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    /// Puts the icon in the tray. Call on the event loop thread (setup), once the engine runs.
    pub fn install(&self, on_action: impl Fn(TrayAction) + Send + Sync + 'static) -> tauri::Result<()> {
        let on_action = Arc::new(on_action);
        let on_menu = on_action.clone();
        let icon = self
            .app
            .default_window_icon()
            .cloned()
            .ok_or_else(|| tauri::Error::AssetNotFound("icons/icon.ico".into()))?;
        let built = TrayIconBuilder::with_id(ID)
            .icon(icon)
            .tooltip(self.tooltip())
            .menu(&self.menu()?)
            .show_menu_on_left_click(false)
            .on_menu_event(move |_, event| {
                if let Some((action, ..)) = ACTIONS.iter().find(|(_, id, _)| *id == event.id().as_ref()) {
                    on_menu(*action);
                }
            })
            .on_tray_icon_event(move |_, event| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } =
                    event
                {
                    on_action(TrayAction::Settings);
                }
            })
            // A template image: macOS draws it in black or white to match the menu bar.
            .icon_as_template(cfg!(target_os = "macos"))
            .build(&self.app)?;
        #[cfg(windows)]
        {
            let window = built.with_inner_tray_icon(|inner| inner.window_handle() as isize).unwrap_or(0);
            *self.icon_window.lock().unwrap_or_else(|e| e.into_inner()) = window;
        }
        #[cfg(not(windows))]
        let _ = built;
        Ok(())
    }
    /// Windows cuts a tray tooltip at 127 characters.
    fn tooltip(&self) -> String {
        let (state, locale) = self.current();
        let recording = matches!(state.meeting.as_deref(), Some("recording" | "paused"));
        if state.rolling {
            return self.catalog.text(locale, "settings.rolling.active");
        }
        let base = self.catalog.text(locale, if recording { keys::TRAY_TOOLTIP_RECORDING } else { keys::TRAY_TOOLTIP });
        let text = match state.status.as_deref() {
            Some(status) if !status.trim().is_empty() => format!("{base}\n{}", status.trim()),
            _ => base,
        };
        cut(&text, 127)
    }
    /// Stop is always there while a meeting records: the pill can't take keyboard focus.
    fn menu(&self) -> tauri::Result<Menu<Wry>> {
        let (state, locale) = self.current();
        let middle: &[TrayAction] = match state.meeting.as_deref() {
            Some("recording") => &[TrayAction::Pause, TrayAction::Stop],
            Some("paused") => &[TrayAction::Resume, TrayAction::Stop],
            _ => &[TrayAction::Start],
        };
        let menu = Menu::new(&self.app)?;
        let item = |wanted: TrayAction| -> tauri::Result<MenuItem<Wry>> {
            let (_, id, key) = ACTIONS[wanted as usize];
            MenuItem::with_id(&self.app, id, self.catalog.text(locale, key), true, None::<&str>)
        };
        menu.append(&item(TrayAction::Settings)?)?;
        menu.append(&PredefinedMenuItem::separator(&self.app)?)?;
        if state.rolling {
            menu.append(&item(TrayAction::SaveClip)?)?;
            menu.append(&item(TrayAction::StopRolling)?)?;
            menu.append(&PredefinedMenuItem::separator(&self.app)?)?;
        }
        for action in middle {
            menu.append(&item(*action)?)?;
        }
        menu.append(&PredefinedMenuItem::separator(&self.app)?)?;
        menu.append(&item(TrayAction::Quit)?)?;
        Ok(menu)
    }
    pub fn update(self: &Arc<Self>, state: TrayState) {
        let mut current = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if current.0 != state {
            current.0 = state;
            drop(current);
            self.refresh();
        }
    }
    pub fn set_locale(self: &Arc<Self>, locale: Locale) {
        let mut current = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if current.1 != locale {
            current.1 = locale;
            drop(current);
            self.refresh();
        }
    }
    fn refresh(self: &Arc<Self>) {
        let this = self.clone();
        let _ = self.app.run_on_main_thread(move || {
            let Some(icon) = this.app.tray_by_id(ID) else { return };
            match this.menu() {
                Ok(menu) => drop(icon.set_menu(Some(menu))),
                Err(error) => log::warn!("tray: could not build the menu: {error}"),
            }
            #[cfg(windows)]
            {
                let image = if this.current().0.rolling {
                    Some(tauri::include_image!("icons/tray-recording.png"))
                } else {
                    this.app.default_window_icon().cloned()
                };
                let _ = icon.set_icon(image);
            }
            let _ = icon.set_tooltip(Some(this.tooltip()));
        });
    }
    pub fn notify(&self, notification: &Notification) {
        let locale = self.current().1;
        let title = match self.catalog.get(locale, &notification.title_key) {
            Some(title) => title.to_string(),
            None => {
                log::warn!("tray: no catalog string {}; using the product name", notification.title_key);
                self.catalog.text(locale, keys::TRAY_TOOLTIP)
            }
        };
        // The engine's own words are the English fallback.
        let body = notification
            .body_key
            .as_deref()
            .and_then(|key| self.catalog.get(locale, key))
            .map_or_else(|| notification.body.clone(), str::to_string);
        log::info!("notification: {title}: {body}");
        #[cfg(windows)]
        {
            let window = *self.icon_window.lock().unwrap_or_else(|e| e.into_inner());
            if window == 0 || !balloon(window, &title, &body) {
                log::warn!("tray: could not show the notification");
            }
        }
        #[cfg(target_os = "macos")]
        crate::notify_mac::notify(&title, &body);
    }
}

#[cfg(windows)]
fn balloon(window: isize, title: &str, body: &str) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::{
        Shell_NotifyIconW, NIF_INFO, NIIF_INFO, NIIF_RESPECT_QUIET_TIME, NIM_MODIFY, NOTIFYICONDATAW,
    };
    let mut data = NOTIFYICONDATAW {
        cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: HWND(window as *mut _),
        uFlags: NIF_INFO,
        dwInfoFlags: NIIF_INFO | NIIF_RESPECT_QUIET_TIME,
        ..Default::default()
    };
    // Copies text into a fixed, NUL-terminated UTF-16 field.
    let fill = |field: &mut [u16], text: &str| {
        let text = cut(text, field.len().saturating_sub(1));
        field.fill(0);
        field.iter_mut().zip(text.encode_utf16()).for_each(|(slot, unit)| *slot = unit);
    };
    fill(&mut data.szInfoTitle, title);
    fill(&mut data.szInfo, body);
    // tray-icon keeps its icon's number to itself; a wrong number changes nothing.
    (1..=8).any(|id| {
        data.uID = id;
        unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) }.as_bool()
    })
}
