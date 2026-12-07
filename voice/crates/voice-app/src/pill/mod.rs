//! The pill window: shows, places, raises and hides it from the engine's snapshots, keeps native windows over
//! its buttons and repairs a window that stopped painting (pill-settings-design.md 3.2-3.3, 3.7). Never dispatch
//! to the event loop while holding `inner`: on that thread `run_on_main_thread` runs the task at once.

pub mod place;
pub mod window;

#[cfg(windows)]
pub mod hit;
#[cfg(target_os = "macos")]
pub mod hit_mac;
#[cfg(target_os = "macos")]
pub mod pointer;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::menu::{CheckMenuItem, ContextMenu, Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use voice_engine::{PillPhase, PillRepair, PillSnapshot, UiOptions};

use crate::catalog::{keys, Catalog};
use crate::engine::EngineSlot;
use place::Layout;

pub const LABEL: &str = "pill";

/// The webview plays its 140 ms exit; the window hides 40 ms after that unless a newer visible snapshot came.
const HIDE_AFTER: Duration = Duration::from_millis(180);
/// No ack this long after a show: nudge so WebView2 paints (#13), then rebuild; a cold page gets `PAGE_LOAD_LIMIT`.
const NUDGE_AFTER: Duration = Duration::from_millis(500);
const REBUILD_AFTER: Duration = Duration::from_millis(2000);
const PAGE_LOAD_LIMIT: Duration = Duration::from_secs(10);
/// Display changes come in bursts; repair once they settle.
const SETTLE: Duration = Duration::from_millis(300);
/// How often the paint watchdog looks, and on macOS how often while the pill can't be seen.
const WATCH_POLL: Duration = Duration::from_millis(100);
#[cfg(target_os = "macos")]
const UNSEEN_POLL: Duration = Duration::from_secs(1);
/// At most one raise per this long from the foreground hook.
const RAISE_INTERVAL: Duration = Duration::from_millis(250);

/// What the self-test and logs read about the pill.
#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PillStatus {
    pub label: String,
    pub shown: bool,
    pub seq: u64,
    pub acked: u64,
    pub page_loaded: bool,
    pub rebuilds: u32,
    pub hit_visible: bool,
    pub screen_hit_visible: bool,
}

struct Inner {
    label: String,
    rebuilds: u32,
    snapshot: Option<PillSnapshot>,
    /// The window is shown, or a show is on its way to the event loop.
    shown: bool,
    page_loaded: bool,
    acked: u64,
    hide_gen: u64,
    watch_gen: u64,
    repair_gen: u64,
    /// The newest snapshot that draws a stop or screen button; older layouts are stale (not macOS).
    #[cfg(not(target_os = "macos"))]
    stop_seq: u64,
    layout: Option<Layout>,
    ui: UiOptions,
    /// What "Hide pill from capture" was last applied as, so only a real change is logged (macOS).
    #[cfg(target_os = "macos")]
    capture_applied: Option<bool>,
    last_raise: Option<Instant>,
    raise_queued: bool,
    hit_visible: bool,
    screen_hit_visible: bool,
    monitor: Option<window::Monitor>,
    /// The newest snapshot repaired and how far: the app's and the engine's watchdogs both repair, one is enough.
    repaired: (u64, Repair),
}

/// How far a repair went for one snapshot; a rebuild includes a nudge.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
enum Repair {
    #[default]
    None,
    Nudge,
    Rebuild,
}

pub struct Pill {
    app: AppHandle,
    engine: EngineSlot,
    catalog: Arc<Catalog>,
    webview_dir: Option<PathBuf>,
    inner: Mutex<Inner>,
    screen_actions: Mutex<HashMap<String, ScreenChoice>>,
    screen_menu: Mutex<Option<Menu<tauri::Wry>>>,
}

#[derive(Clone)]
struct ScreenChoice {
    meeting: String,
    mode: String,
    monitor: Option<String>,
}

/// What a native button window reports: the look for `pill://pointer`, or one press and release on it.
#[cfg(any(windows, target_os = "macos"))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HitEvent {
    Pointer { hover: bool, pressed: bool },
    Click,
}

#[cfg(any(windows, target_os = "macos"))]
pub type HitHandler = Box<dyn Fn(HitEvent)>;

/// The native window over a pill button: a layered window on Windows, a non-activating panel on macOS.
#[cfg(windows)]
use hit::HitWindow as ButtonWindow;
#[cfg(target_os = "macos")]
use hit_mac::HitPanel as ButtonWindow;

// The button windows live on the event loop thread, like the pill; on macOS the inert body panel too.
#[cfg(any(windows, target_os = "macos"))]
thread_local! {
    static HIT: std::cell::RefCell<Option<ButtonWindow>> = const { std::cell::RefCell::new(None) };
    static SCREEN_HIT: std::cell::RefCell<Option<ButtonWindow>> = const { std::cell::RefCell::new(None) };
}

#[cfg(target_os = "macos")]
thread_local! {
    static BODY: std::cell::RefCell<Option<ButtonWindow>> = const { std::cell::RefCell::new(None) };
}

#[cfg(any(windows, target_os = "macos"))]
type ButtonCell = std::thread::LocalKey<std::cell::RefCell<Option<ButtonWindow>>>;

#[cfg(any(windows, target_os = "macos"))]
fn with_button<T>(key: &'static ButtonCell, f: impl FnOnce(&ButtonWindow) -> T) -> Option<T> {
    key.with(|cell| cell.borrow().as_ref().map(f))
}

/// Where a button window goes: physical pixels on Windows, AppKit points reaching past the button on macOS.
#[cfg(windows)]
type ButtonRect = place::Rect;
#[cfg(target_os = "macos")]
type ButtonRect = hit_mac::PanelFrame;

#[cfg(windows)]
fn button_rect(win: &WebviewWindow, layout: &Layout, target: Target) -> Option<ButtonRect> {
    let css = if target == Target::Screen { layout.screen_button } else { layout.button }?;
    window::origin_and_scale(win).and_then(|(origin, scale)| place::css_to_physical(origin, scale, &css))
}

#[cfg(target_os = "macos")]
fn button_rect(win: &WebviewWindow, layout: &Layout, target: Target) -> Option<ButtonRect> {
    let areas = place::hit_areas(layout);
    let area = if target == Target::Screen { areas.screen } else { areas.stop }?;
    Some(hit_mac::PanelFrame {
        hit: window::button_frame(win, &area.hit)?,
        button: window::button_frame(win, &area.button),
    })
}

#[cfg(any(windows, target_os = "macos"))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Target {
    Stop,
    Screen,
}

/// Which monitor a show uses: the user's (a new show), the window's (display change) or the last (a rebuild).
#[derive(Clone, Copy)]
enum Place {
    Choose,
    Current,
    Last,
}

enum Action {
    Show,
    Raise { replace: bool },
    Hit,
    HideLater(u64),
}

fn has_stop(s: &PillSnapshot) -> bool {
    s.visible && s.meeting.as_ref().is_some_and(|m| m.stop_enabled)
}

fn has_screen(s: &PillSnapshot) -> bool {
    s.visible && s.phase == PillPhase::Meeting && s.meeting.as_ref().is_some_and(|m| m.screen_switch)
}

fn next(counter: &mut u64) -> u64 {
    *counter += 1;
    *counter
}

impl Pill {
    pub fn new(
        app: AppHandle,
        engine: EngineSlot,
        catalog: Arc<Catalog>,
        webview_dir: Option<PathBuf>,
        ui: UiOptions,
    ) -> Arc<Pill> {
        let pill = Arc::new(Pill {
            app: app.clone(),
            engine,
            catalog,
            webview_dir,
            inner: Mutex::new(Inner {
                label: LABEL.to_string(),
                rebuilds: 0,
                snapshot: None,
                shown: false,
                page_loaded: false,
                acked: 0,
                hide_gen: 0,
                watch_gen: 0,
                repair_gen: 0,
                #[cfg(not(target_os = "macos"))]
                stop_seq: 0,
                layout: None,
                ui,
                #[cfg(target_os = "macos")]
                capture_applied: None,
                last_raise: None,
                raise_queued: false,
                hit_visible: false,
                screen_hit_visible: false,
                monitor: None,
                repaired: (0, Repair::None),
            }),
            screen_actions: Mutex::new(HashMap::new()),
            screen_menu: Mutex::new(None),
        });
        let weak = Arc::downgrade(&pill);
        app.on_menu_event(move |_, event| {
            let Some(pill) = weak.upgrade() else { return };
            let choice =
                pill.screen_actions.lock().unwrap_or_else(|e| e.into_inner()).get(event.id().as_ref()).cloned();
            if let (Some(choice), Some(engine)) = (choice, pill.engine.get()) {
                thread::spawn(move || {
                    if let Err(error) = engine.pill_screen_set(&choice.meeting, &choice.mode, choice.monitor.as_deref())
                    {
                        log::warn!("screen: pill selection failed: {error}");
                    }
                });
            }
        });
        pill
    }
    pub fn screen_menu(self: &Arc<Self>, info: Value) {
        self.on_main(move |p| {
            if let Err(error) = p.show_screen_menu(info) {
                log::warn!("screen: could not show the pill menu: {error}");
            }
        });
    }
    fn show_screen_menu(&self, info: Value) -> tauri::Result<()> {
        let Some(window) = self.window() else { return Ok(()) };
        let Some(meeting) = info["meeting"].as_str() else { return Ok(()) };
        if !self.lock().snapshot.as_ref().is_some_and(has_screen) {
            return Ok(());
        }
        let locale = self.lock().ui.locale;
        let current = info["screen"].as_str().unwrap_or("off");
        let menu = Menu::new(&self.app)?;
        let mut actions = HashMap::new();
        let mut check = |id: String, text: String, checked: bool, choice: ScreenChoice| {
            menu.append(&CheckMenuItem::with_id(&self.app, &id, text, true, checked, None::<&str>)?)?;
            actions.insert(id, choice);
            tauri::Result::Ok(())
        };
        for (mode, key) in [("off", keys::SCREEN_OFF), ("frames", keys::SCREEN_FRAMES), ("video", keys::SCREEN_VIDEO)] {
            let choice = ScreenChoice { meeting: meeting.into(), mode: mode.into(), monitor: None };
            check(format!("pill-screen-{meeting}-{mode}"), self.catalog.text(locale, key), mode == current, choice)?;
        }
        if let Some(monitors) = info["monitors"].as_array().filter(|m| !m.is_empty()) {
            menu.append(&PredefinedMenuItem::separator(&self.app)?)?;
            let title = self.catalog.text(locale, keys::SCREEN_MONITOR);
            menu.append(&MenuItem::new(&self.app, title, false, None::<&str>)?)?;
            for (i, monitor) in monitors.iter().enumerate() {
                let Some(value) = monitor["id"].as_str() else { continue };
                let name = monitor["name"].as_str().unwrap_or(value).replace('&', "&&");
                let choice =
                    ScreenChoice { meeting: meeting.into(), mode: current.into(), monitor: Some(value.into()) };
                check(format!("pill-monitor-{meeting}-{i}"), name, info["monitor"] == value, choice)?;
            }
        }
        *self.screen_actions.lock().unwrap_or_else(|e| e.into_inner()) = actions;
        *self.screen_menu.lock().unwrap_or_else(|e| e.into_inner()) = Some(menu.clone());
        menu.popup(window.as_ref().window())
    }
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn label(&self) -> String {
        self.lock().label.clone()
    }
    pub fn status(&self) -> PillStatus {
        let i = self.lock();
        PillStatus {
            label: i.label.clone(),
            shown: i.shown,
            seq: i.snapshot.as_ref().map_or(0, |s| s.seq),
            acked: i.acked,
            page_loaded: i.page_loaded,
            rebuilds: i.rebuilds,
            hit_visible: i.hit_visible,
            screen_hit_visible: i.screen_hit_visible,
        }
    }
    pub fn window(&self) -> Option<WebviewWindow> {
        self.app.get_webview_window(&self.label())
    }
    /// Builds the hidden pill; not from an event loop handler, where building a WebView2 window deadlocks.
    pub fn create(self: &Arc<Self>) -> tauri::Result<()> {
        let label = self.label();
        let mut builder = WebviewWindowBuilder::new(&self.app, &label, WebviewUrl::App("pill.html".into()))
            .title("Rukoo Voice")
            .inner_size(place::WINDOW_W, place::WINDOW_H)
            .min_inner_size(place::WINDOW_W, place::WINDOW_H)
            .max_inner_size(place::WINDOW_W, place::WINDOW_H)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .focusable(false)
            .focused(false)
            .visible(false)
            .disable_drag_drop_handler();
        if let Some(dir) = &self.webview_dir {
            builder = builder.data_directory(dir.clone());
        }
        let window = builder.build()?;
        let this = self.clone();
        self.app.run_on_main_thread(move || {
            window::prepare(&window);
            // macOS: a new window is read-only to every capture until told otherwise, so this goes before a show.
            #[cfg(target_os = "macos")]
            this.apply_capture();
            this.ensure_hit();
            // A snapshot that came before the window (or a rebuild) shows now.
            let seq = {
                let i = this.lock();
                i.shown.then(|| i.snapshot.as_ref().map_or(0, |s| s.seq))
            };
            if let Some(seq) = seq {
                this.show_now(seq, Place::Last);
            }
        })
    }
    /// The stop window's styles (macOS: the stop panel's recipe in Windows' shape); event loop thread only.
    #[cfg(any(windows, target_os = "macos"))]
    pub fn hit_styles(&self) -> Option<window::Styles> {
        with_button(&HIT, ButtonWindow::styles)
    }
    /// The native recipe of the pill and its panels for the `status` dev hook (`window::Recipe`). Main thread only.
    #[cfg(target_os = "macos")]
    pub fn native_status(&self) -> Value {
        json!({
            "pill": self.window().and_then(|w| window::recipe(&w)),
            "stopPanel": with_button(&HIT, ButtonWindow::recipe),
            "screenPanel": with_button(&SCREEN_HIT, ButtonWindow::recipe),
            "bodyPanel": with_button(&BODY, ButtonWindow::recipe),
            "hidePillFromCapture": self.lock().ui.hide_pill_from_capture,
        })
    }
    /// For the self-test: one click handed straight to the stop panel. Main thread only.
    #[cfg(target_os = "macos")]
    pub fn click_stop_for_test(&self) -> Result<(), String> {
        with_button(&HIT, |panel| panel.click_for_test(true)).unwrap_or_else(|| Err("there is no stop panel".into()))
    }
    pub fn snapshot(self: &Arc<Self>, s: PillSnapshot) {
        let (label, action) = {
            let mut i = self.lock();
            // Snapshots from different engine threads can arrive out of order; the newest wins, as on the page.
            if i.snapshot.as_ref().is_some_and(|p| p.seq >= s.seq) {
                return;
            }
            let prev_phase = i.snapshot.as_ref().map(|p| p.phase);
            #[cfg(not(target_os = "macos"))]
            if has_stop(&s) || has_screen(&s) {
                i.stop_seq = i.stop_seq.max(s.seq);
            }
            // Every snapshot cancels a pending hide; a visible one like Ownkey's show().
            i.hide_gen += 1;
            let action = if !s.visible {
                Action::HideLater(i.hide_gen)
            } else if !i.shown {
                i.shown = true;
                Action::Show
            } else if prev_phase != Some(s.phase) {
                // A new key press may come from another monitor; a meeting pill otherwise stays put.
                Action::Raise { replace: s.phase == PillPhase::Arming }
            } else {
                Action::Hit
            };
            i.snapshot = Some(s.clone());
            (i.label.clone(), action)
        };
        let _ = self.app.emit_to(label.as_str(), "pill://snapshot", &s);
        let seq = s.seq;
        match action {
            Action::Show => self.on_main(move |p| p.show_now(seq, Place::Choose)),
            Action::Raise { replace } => self.on_main(move |p| {
                if replace {
                    p.replace_if_moved();
                }
                p.raise_now();
                p.arm_watchdog(seq);
            }),
            Action::Hit => self.on_main(|p| p.update_hit(false)),
            Action::HideLater(generation) => {
                // The button windows hide at once; the pill itself waits for its exit animation.
                self.on_main(|p| p.update_hit(false));
                self.later(HIDE_AFTER, move |p| p.hide_now(generation));
            }
        }
    }
    /// The engine's watchdog (`UiSink::pill_repair`) saw no ack of `seq`. On macOS the engine holds its pill lock
    /// here, so the event loop thread decides; a rebuild never runs there (building WebView2 would deadlock).
    pub fn engine_repair(self: &Arc<Self>, seq: u64, repair: PillRepair) {
        #[cfg(target_os = "macos")]
        self.on_main(move |p| p.engine_repair_now(seq, repair));
        #[cfg(not(target_os = "macos"))]
        self.engine_repair_now(seq, repair);
    }
    fn engine_repair_now(self: &Arc<Self>, seq: u64, repair: PillRepair) {
        let want = if repair == PillRepair::Nudge { Repair::Nudge } else { Repair::Rebuild };
        // A pill nobody can see doesn't paint on macOS. The app's watchdog takes the snapshot on and repairs it
        // once the pill can be seen; it may not be armed (a hide and show within one phase arms only the engine's).
        #[cfg(target_os = "macos")]
        if !self.paint_expected_here() {
            let current = {
                let i = self.lock();
                i.shown && i.acked < seq && i.snapshot.as_ref().is_some_and(|s| s.seq == seq)
            };
            log::info!("pill: the engine saw no paint of snapshot {seq} while the pill can't be seen; no {repair:?}");
            if current {
                self.arm_watchdog(seq);
            }
            return;
        }
        if !self.claim_repair(seq, want) {
            return;
        }
        log::warn!("pill: the engine saw no paint of snapshot {seq}; {repair:?}");
        match repair {
            #[cfg(target_os = "macos")]
            PillRepair::Nudge => self.nudge_now(),
            #[cfg(not(target_os = "macos"))]
            PillRepair::Nudge => self.on_main(|p| p.nudge_now()),
            PillRepair::Rebuild => {
                let this = self.clone();
                thread::spawn(move || this.rebuild(seq));
            }
        }
    }
    /// Takes on a repair of a shown, unpainted snapshot that nobody repaired (or a newer one) this far yet.
    fn claim_repair(&self, seq: u64, want: Repair) -> bool {
        let mut i = self.lock();
        let due = i.shown && i.acked < seq && i.repaired < (seq, want);
        if due {
            i.repaired = (seq, want);
        }
        due
    }
    pub fn level(&self, level: f32) {
        let _ = self.app.emit_to(self.label().as_str(), "pill://level", json!({ "level": level }));
    }
    pub fn set_ui(self: &Arc<Self>, ui: UiOptions) {
        self.lock().ui = ui;
        self.on_main(|p| p.apply_ui());
    }
    /// `pill_snapshot` from a pill page: that page has loaded.
    pub fn page_called(&self, label: &str) {
        let mut i = self.lock();
        if i.label == label {
            i.page_loaded = true;
        }
    }
    pub fn ack(&self, seq: u64) {
        let mut i = self.lock();
        i.acked = i.acked.max(seq);
    }
    pub fn layout(self: &Arc<Self>, layout: Layout) {
        {
            let mut i = self.lock();
            // macOS takes the page's newest layout even with an older seq: the page sends one only when the
            // rectangles change, so refusing it would strand the panels. Windows bars layouts before `stop_seq`.
            #[cfg(target_os = "macos")]
            if i.layout.as_ref().is_some_and(|held| held.seq > layout.seq) {
                return;
            }
            #[cfg(not(target_os = "macos"))]
            if layout.seq < i.stop_seq {
                return;
            }
            i.layout = Some(layout);
        }
        self.on_main(|p| p.update_hit(false));
    }
    fn on_main(self: &Arc<Self>, task: impl FnOnce(&Arc<Pill>) + Send + 'static) {
        let this = self.clone();
        let _ = self.app.run_on_main_thread(move || task(&this));
    }
    fn later(self: &Arc<Self>, delay: Duration, task: impl FnOnce(&Arc<Pill>) + Send + 'static) {
        let this = self.clone();
        thread::spawn(move || {
            thread::sleep(delay);
            this.on_main(task);
        });
    }
    /// Restore the size (#13), place, show without activating, restyle, raise (#14), buttons back, watch the paint.
    fn show_now(self: &Arc<Self>, seq: u64, at: Place) {
        let (edge, excluded, last) = {
            let i = self.lock();
            let Some(s) = i.snapshot.as_ref().filter(|_| i.shown) else { return };
            (s.edge, i.ui.hide_pill_from_capture, i.monitor)
        };
        // The window comes later (startup) or is being rebuilt; create() shows it then.
        let Some(win) = self.window() else { return };
        let _ = win.set_size(LogicalSize::new(place::WINDOW_W, place::WINDOW_H));
        // On macOS before anything can capture the pill, and again for a window the watchdog rebuilt.
        #[cfg(target_os = "macos")]
        {
            let _ = excluded;
            self.apply_capture();
        }
        let monitor = match (at, last) {
            (Place::Last, Some(last)) => Some(last),
            (Place::Choose, _) | (Place::Last, None) => Some(window::target_monitor()),
            (Place::Current, _) => window::current_monitor(&win),
        };
        if let Some(monitor) = monitor {
            window::place(&win, monitor, edge);
            self.lock().monitor = Some(monitor);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = win.set_content_protected(excluded);
        window::show(&win);
        window::raise(&win);
        self.update_hit(true);
        window::foreground_hook(true);
        self.arm_watchdog(seq);
    }
    fn hide_now(self: &Arc<Self>, generation: u64) {
        {
            let mut i = self.lock();
            if i.hide_gen != generation || i.snapshot.as_ref().is_none_or(|s| s.visible) {
                return;
            }
            i.shown = false;
            i.watch_gen += 1;
        }
        window::foreground_hook(false);
        self.update_hit(false);
        if let Some(win) = self.window() {
            window::hide(&win);
        }
    }
    fn raise_now(self: &Arc<Self>) {
        if !self.lock().shown {
            return;
        }
        if let Some(win) = self.window() {
            window::apply_styles(&win);
            window::raise(&win);
        }
        self.update_hit(true);
        self.lock().last_raise = Some(Instant::now());
    }
    /// Size, position, styles and topmost again, so WebView2 paints (#13) and the pill is on top (#14).
    fn nudge_now(self: &Arc<Self>) {
        if let Some(win) = self.window() {
            let _ = win.set_size(LogicalSize::new(place::WINDOW_W + 1.0, place::WINDOW_H));
            let _ = win.set_size(LogicalSize::new(place::WINDOW_W, place::WINDOW_H));
            let (monitor, edge) = {
                let i = self.lock();
                (i.monitor, i.snapshot.as_ref().map(|s| s.edge))
            };
            if let (Some(monitor), Some(edge)) = (monitor, edge) {
                window::place(&win, monitor, edge);
            }
            window::apply_styles(&win);
        }
        self.raise_now();
    }
    fn replace_if_moved(self: &Arc<Self>) {
        let Some(win) = self.window() else { return };
        let target = window::target_monitor();
        if window::current_monitor(&win) == Some(target) {
            return;
        }
        let Some(edge) = self.lock().snapshot.as_ref().map(|s| s.edge) else { return };
        let _ = win.set_size(LogicalSize::new(place::WINDOW_W, place::WINDOW_H));
        window::place(&win, target, edge);
        self.lock().monitor = Some(target);
    }
    fn apply_ui(self: &Arc<Self>) {
        let ui = self.lock().ui.clone();
        #[cfg(target_os = "macos")]
        {
            self.apply_capture();
            if let Some(win) = self.window() {
                crate::appearance::apply_to_window(&win, &ui);
                if self.lock().shown {
                    window::apply_styles(&win);
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        if self.lock().shown {
            if let Some(win) = self.window() {
                let _ = win.set_content_protected(ui.hide_pill_from_capture);
                window::apply_styles(&win);
            }
        }
        #[cfg(any(windows, target_os = "macos"))]
        for (cell, key) in [(&HIT, keys::STOP_BUTTON), (&SCREEN_HIT, keys::SCREEN_BUTTON)] {
            with_button(cell, |hit| {
                hit.set_title(&self.catalog.text(ui.locale, key));
                #[cfg(target_os = "macos")]
                hit.set_appearance(&ui);
            });
        }
        #[cfg(target_os = "macos")]
        with_button(&BODY, |body| body.set_appearance(&ui));
        #[cfg(not(any(windows, target_os = "macos")))]
        let _ = (&self.catalog, keys::STOP_BUTTON, keys::SCREEN_BUTTON);
    }
    /// Applies "Hide pill from capture" to the pill and its panels on every show, raise, move and layout, so the
    /// app and AppKit (which `status` reads) never disagree, and logs a change. Main thread only.
    #[cfg(target_os = "macos")]
    fn apply_capture(self: &Arc<Self>) {
        let hidden = self.lock().ui.hide_pill_from_capture;
        let changed = self.lock().capture_applied.replace(hidden) != Some(hidden);
        let win = self.window();
        if let Some(win) = &win {
            window::set_capture_excluded(win, hidden);
        }
        for cell in [&HIT, &SCREEN_HIT, &BODY] {
            with_button(cell, |panel| panel.set_capture_excluded(hidden));
        }
        if changed {
            let wording = if hidden { "hidden" } else { "shown" };
            match &win {
                Some(win) => log::info!(
                    "pill: capture {wording} (hidePillFromCapture={hidden}); AppKit says {}",
                    window::sharing_of(win).unwrap_or("?")
                ),
                _ => log::info!("pill: capture {wording} (hidePillFromCapture={hidden})"),
            }
        }
    }
    /// From the foreground hook: raise at once, or once the interval has passed.
    pub(crate) fn foreground_changed(self: &Arc<Self>) {
        let wait = {
            let mut i = self.lock();
            if !i.shown || i.raise_queued {
                return;
            }
            let wait = i.last_raise.map(|at| at.elapsed()).filter(|since| *since < RAISE_INTERVAL);
            i.raise_queued = wait.is_some();
            wait.map(|since| RAISE_INTERVAL - since)
        };
        match wait {
            None => self.raise_now(),
            Some(wait) => self.later(wait, |p| {
                p.lock().raise_queued = false;
                p.raise_now();
            }),
        }
    }
    pub(crate) fn display_changed(self: &Arc<Self>) {
        let generation = next(&mut self.lock().repair_gen);
        self.later(SETTLE, move |p| p.repair(generation));
    }
    fn repair(self: &Arc<Self>, generation: u64) {
        let (shown, seq) = {
            let i = self.lock();
            if i.repair_gen != generation {
                return;
            }
            (i.shown, i.snapshot.as_ref().map_or(0, |s| s.seq))
        };
        log::info!(
            "pill: {} changed; repairing the {} pill",
            if cfg!(target_os = "macos") { "display or session" } else { "display" },
            if shown { "visible" } else { "hidden" }
        );
        if shown {
            // Same monitor, or the nearest one if it went away.
            self.show_now(seq, Place::Current);
        } else if let Some(win) = self.window() {
            let _ = win.set_size(LogicalSize::new(place::WINDOW_W, place::WINDOW_H));
            window::apply_styles(&win);
        }
    }
    fn ensure_hit(self: &Arc<Self>) {
        #[cfg(any(windows, target_os = "macos"))]
        {
            let ui = self.lock().ui.clone();
            for (cell, target, key) in
                [(&HIT, Target::Stop, keys::STOP_BUTTON), (&SCREEN_HIT, Target::Screen, keys::SCREEN_BUTTON)]
            {
                cell.with(|cell| {
                    if cell.borrow().is_some() {
                        return;
                    }
                    match ButtonWindow::create(&self.catalog.text(ui.locale, key), self.hit_handler(target)) {
                        Ok(window) => {
                            #[cfg(target_os = "macos")]
                            window.set_appearance(&ui);
                            *cell.borrow_mut() = Some(window)
                        }
                        Err(error) => log::error!("pill: could not create the {target:?} window: {error}"),
                    }
                });
            }
            #[cfg(target_os = "macos")]
            BODY.with(|cell| {
                if cell.borrow().is_some() {
                    return;
                }
                match ButtonWindow::create_inert() {
                    Ok(panel) => {
                        panel.set_appearance(&ui);
                        *cell.borrow_mut() = Some(panel)
                    }
                    Err(error) => log::error!("pill: could not create the body panel: {error}"),
                }
            });
        }
    }
    #[cfg(any(windows, target_os = "macos"))]
    fn hit_handler(self: &Arc<Self>, target: Target) -> HitHandler {
        let this = Arc::downgrade(self);
        Box::new(move |event: HitEvent| {
            let Some(pill) = this.upgrade() else { return };
            match event {
                HitEvent::Pointer { hover, pressed } => {
                    let name = if target == Target::Screen { "screen" } else { "stop" };
                    let pointer = json!({ "hover": hover, "pressed": pressed, "target": name });
                    let _ = pill.app.emit_to(pill.label().as_str(), "pill://pointer", pointer);
                }
                // Both talk to a process of their own; keep them off the event loop.
                HitEvent::Click => {
                    if let Some(engine) = pill.engine.get() {
                        thread::spawn(move || match target {
                            Target::Stop => engine.pill_stop_clicked(),
                            Target::Screen => engine.pill_screen_clicked(),
                        });
                    }
                }
            }
        })
    }
    fn update_hit(self: &Arc<Self>, _raised: bool) {
        #[cfg(any(windows, target_os = "macos"))]
        {
            let (want_stop, want_screen, layout, excluded) = {
                let i = self.lock();
                let snapshot = i.snapshot.as_ref().filter(|_| i.shown);
                (
                    snapshot.is_some_and(has_stop),
                    snapshot.is_some_and(has_screen),
                    // macOS hides the panels with a snapshot that hides the pill.
                    i.layout.clone().filter(|_| !cfg!(target_os = "macos") || snapshot.is_some_and(|s| s.visible)),
                    i.ui.hide_pill_from_capture,
                )
            };
            let win = self.window();
            let rect = |want: bool, target: Target| match (want, &layout, &win) {
                (true, Some(layout), Some(win)) => button_rect(win, layout, target),
                _ => None,
            };
            // macOS: the body panel first, so the button panels order in above it.
            #[cfg(target_os = "macos")]
            {
                let body = layout.as_ref().zip(win.as_ref()).and_then(|(layout, win)| {
                    let hit = window::button_frame(win, &place::hit_areas(layout).body?)?;
                    Some(hit_mac::PanelFrame { hit, button: None })
                });
                with_button(&BODY, |panel| match body {
                    Some(place) => {
                        panel.set_capture_excluded(excluded);
                        panel.show_at(place);
                    }
                    None => panel.hide(),
                });
            }
            let rects = [(&HIT, rect(want_stop, Target::Stop)), (&SCREEN_HIT, rect(want_screen, Target::Screen))];
            let [visible, screen_visible] = rects.map(|(cell, rect)| {
                with_button(cell, |hit| {
                    match rect {
                        Some(r) => {
                            hit.set_capture_excluded(excluded);
                            #[cfg(windows)]
                            hit.show_at(r, _raised);
                            #[cfg(target_os = "macos")]
                            hit.show_at(r);
                        }
                        None => hit.hide(),
                    }
                    hit.is_visible()
                })
                .unwrap_or(false)
            });
            // On macOS the pill's window takes the capture setting too: a raise or a layout can bring it back.
            #[cfg(target_os = "macos")]
            if let Some(win) = &win {
                window::set_capture_excluded(win, excluded);
            }
            let mut i = self.lock();
            i.hit_visible = visible;
            i.screen_hit_visible = screen_visible;
        }
    }
    /// The page acks each painted snapshot; no ack means WebView2 shows nothing (#13).
    fn arm_watchdog(self: &Arc<Self>, seq: u64) {
        let generation = next(&mut self.lock().watch_gen);
        let this = self.clone();
        thread::spawn(move || this.watch(seq, generation));
    }
    /// `None` once the watch no longer matters or the snapshot is painted; else whether the page loaded.
    fn watch_state(&self, seq: u64, generation: u64) -> Option<bool> {
        let i = self.lock();
        (i.watch_gen == generation && i.shown && i.acked < seq).then_some(i.page_loaded)
    }
    fn watch(self: Arc<Self>, seq: u64, generation: u64) {
        let started = Instant::now();
        loop {
            match self.watch_state(seq, generation) {
                None => return,
                Some(true) => break,
                Some(false) if started.elapsed() >= PAGE_LOAD_LIMIT => break,
                Some(false) => thread::sleep(WATCH_POLL),
            }
        }
        #[cfg(not(target_os = "macos"))]
        for (wait, want) in [(NUDGE_AFTER, Repair::Nudge), (REBUILD_AFTER - NUDGE_AFTER, Repair::Rebuild)] {
            thread::sleep(wait);
            if self.watch_state(seq, generation).is_none() {
                return;
            }
            self.watchdog_repair(seq, want);
        }
        #[cfg(target_os = "macos")]
        self.watch_while_seen(seq, generation);
    }
    /// macOS: only time in which the pill can be seen, and so paint, counts; once it can again the grace restarts.
    #[cfg(target_os = "macos")]
    fn watch_while_seen(self: &Arc<Self>, seq: u64, generation: u64) {
        let (mut since, mut nudged, mut waiting_logged, mut pause) = (Instant::now(), false, false, WATCH_POLL);
        loop {
            thread::sleep(pause);
            if self.watch_state(seq, generation).is_none() {
                return;
            }
            let expected = self.paint_expected();
            pause = if expected { WATCH_POLL } else { UNSEEN_POLL };
            if !expected {
                if !waiting_logged {
                    log::info!("pill: snapshot {seq} not painted while the pill can't be seen; the watchdog waits");
                    waiting_logged = true;
                }
                since = Instant::now();
                continue;
            }
            let waited = Instant::now().saturating_duration_since(since);
            if waited >= REBUILD_AFTER {
                self.watchdog_repair(seq, Repair::Rebuild);
                return;
            }
            if waited >= NUDGE_AFTER && !nudged {
                nudged = true;
                self.watchdog_repair(seq, Repair::Nudge);
            }
        }
    }
    fn watchdog_repair(self: &Arc<Self>, seq: u64, want: Repair) {
        if !self.claim_repair(seq, want) {
            return;
        }
        if want == Repair::Nudge {
            log::warn!(
                "pill: no paint {} ms after showing snapshot {seq}; nudging the window",
                NUDGE_AFTER.as_millis()
            );
            self.on_main(|p| p.nudge_now());
        } else {
            self.rebuild(seq);
        }
    }
    /// Whether WebKit can paint (it runs no frames for an unseen pill), asked on the event loop thread; one that
    /// doesn't answer counts as painting, so the watchdog still repairs. The watchdog's thread only.
    #[cfg(target_os = "macos")]
    fn paint_expected(self: &Arc<Self>) -> bool {
        if objc2::MainThreadMarker::new().is_some() {
            return self.paint_expected_here();
        }
        let (tx, rx) = std::sync::mpsc::channel();
        self.on_main(move |p| {
            let _ = tx.send(p.paint_expected_here());
        });
        rx.recv_timeout(Duration::from_secs(1)).unwrap_or(true)
    }
    #[cfg(target_os = "macos")]
    fn paint_expected_here(&self) -> bool {
        self.window().is_none_or(|win| window::paint_expected(&win))
    }
    /// Replaces the pill window; on the watchdog's thread, never the event loop's.
    fn rebuild(self: &Arc<Self>, seq: u64) {
        let (old, label, rebuilds) = {
            let mut i = self.lock();
            if i.rebuilds > 0 && i.rebuilds % 3 == 0 {
                // Three rebuilds in a row didn't help; wait for the next show rather than loop.
                log::error!("pill: still no paint after {} rebuilds; waiting for the next show", i.rebuilds);
                i.rebuilds += 1;
                return;
            }
            i.rebuilds += 1;
            let old = i.label.clone();
            i.label = format!("{LABEL}-r{}", i.rebuilds);
            i.page_loaded = false;
            (old, i.label.clone(), i.rebuilds)
        };
        log::warn!(
            "pill: no paint {} ms after showing snapshot {seq}; rebuilding the window as {label} (rebuild {rebuilds})",
            REBUILD_AFTER.as_millis()
        );
        if let Some(win) = self.app.get_webview_window(&old) {
            let _ = win.destroy();
        }
        // create() shows the new window; its page asks for the current snapshot when it loads.
        if let Err(error) = self.create() {
            log::error!("pill: could not rebuild the window: {error}");
        }
    }
}
