//! `--self-test <folder>` (development, with `--fake-engine`): drives the real windows through a meeting,
//! records what the platform reports about them and captures both pages in both themes and languages from
//! the web view, never reading the screen, into `<folder>/self-test.json` and PNGs. macOS then quits with 0
//! for an `ok` report, else 1, unless `RUKOO_VOICE_SELF_TEST_KEEP_RUNNING` is set.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::commands::Shared;
use crate::pill::Pill;
use crate::settings_window;

/// Theme and language of each capture: `pill-<theme>-<language>.png` and `settings-<theme>-<language>.png`.
const CAPTURES: [(&str, &str); 4] = [("dark", "en"), ("light", "en"), ("dark", "nl"), ("light", "nl")];

pub fn spawn(app: AppHandle, out: PathBuf) {
    let _ = thread::Builder::new().name("self-test".into()).spawn(move || {
        let report = run(&app, &out).unwrap_or_else(|error| {
            log::error!("self-test: {error}");
            json!({ "ok": false, "error": error })
        });
        let (path, tmp) = (out.join("self-test.json"), out.join("self-test.json.tmp"));
        let text = serde_json::to_string_pretty(&report).unwrap_or_default();
        if fs::write(&tmp, text).and_then(|_| fs::rename(&tmp, &path)).is_err() {
            log::error!("self-test: could not write {}", path.display());
        }
        log::info!("self-test: report in {}", path.display());
        // A test that reads the windows from outside afterwards keeps the Mac app running.
        #[cfg(target_os = "macos")]
        if std::env::var_os("RUKOO_VOICE_SELF_TEST_KEEP_RUNNING").is_none() {
            app.exit(if report["ok"] == true { 0 } else { 1 });
        }
    });
}

fn on_main<T: Send + 'static>(app: &AppHandle, task: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(task());
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "the event loop didn't answer".to_string())
}

fn wait(what: &str, limit: Duration, mut done: impl FnMut() -> bool) -> Result<(), String> {
    let start = Instant::now();
    while !done() {
        if start.elapsed() > limit {
            return Err(format!("timed out after {} s waiting for {what}", limit.as_secs()));
        }
        thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

fn painted(pill: &Pill, seq: u64) -> bool {
    let status = pill.status();
    status.shown && status.acked >= seq
}

/// Waits for the pill's paint acknowledgement (ownkey-windows #13); a Mac nobody sits at runs no frames.
fn await_paint(what: &str, limit: Duration, pill: &Pill, seq: u64) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if !crate::session_mac::at_the_console() {
        thread::sleep(Duration::from_millis(500));
        if !painted(pill, seq) {
            log::warn!(
                "self-test: {what}: no paint acknowledgement while nobody is at the console ({}); \
                 capturing what the page drew",
                session()
            );
        }
        return Ok(());
    }
    wait(what, limit, || painted(pill, seq))
}

#[cfg(target_os = "macos")]
fn session() -> Value {
    let (on_console, screen_locked) = crate::session_mac::session_flags();
    json!({
        "onConsole": on_console,
        "screenLocked": screen_locked,
        "atTheConsole": crate::session_mac::at_the_console_from(on_console, screen_locked),
    })
}

#[cfg(windows)]
fn foreground() -> Value {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let hwnd = GetForegroundWindow();
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        json!({ "hwnd": hwnd.0 as isize, "pid": pid })
    }
}

/// The front app's process. A pill that activates Voice shows up here as Voice's pid.
#[cfg(target_os = "macos")]
fn foreground() -> Value {
    match objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication() {
        Some(front) => {
            json!({ "pid": front.processIdentifier(), "bundle": front.bundleIdentifier().map(|id| id.to_string()) })
        }
        None => json!({ "pid": null }),
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn foreground() -> Value {
    Value::Null
}

/// `open` makes a freshly started Voice the front app: give the front back before the first look.
#[cfg(target_os = "macos")]
fn yield_front(app: &AppHandle) -> Result<(), String> {
    on_main(app, || {
        if let Some(mtm) = objc2::MainThreadMarker::new() {
            let ns_app = objc2_app_kit::NSApplication::sharedApplication(mtm);
            if ns_app.isActive() {
                ns_app.deactivate();
            }
        }
    })?;
    thread::sleep(Duration::from_millis(500));
    Ok(())
}

/// Clicks a panel made like the pill's (click, drag off, click): two clicks, and nothing becomes key or active.
#[cfg(target_os = "macos")]
fn panel_clicks(app: &AppHandle) -> Result<Value, String> {
    on_main(app, || {
        use crate::pill::hit_mac::{HitEvent, HitPanel};
        let clicks = std::rc::Rc::new(std::cell::Cell::new(0u32));
        let counter = clicks.clone();
        let panel = HitPanel::create(
            "self-test",
            Box::new(move |event| {
                if event == HitEvent::Click {
                    counter.set(counter.get() + 1);
                }
            }),
        )?;
        // AppKit drops mouse events sent to a window that isn't ordered in, so it is, far off every display.
        let far = crate::pill::place::Frame::new(-20_000.0, -20_000.0, 40.0, 40.0);
        panel.show_at(crate::pill::hit_mac::PanelFrame { hit: far, button: Some(far) });
        for inside in [true, false, true] {
            panel.click_for_test(inside)?;
        }
        let recipe = panel.recipe();
        let active = objc2::MainThreadMarker::new()
            .is_some_and(|mtm| objc2_app_kit::NSApplication::sharedApplication(mtm).isActive());
        Ok::<_, String>(json!({
            "clicks": clicks.get(), "recipe": recipe, "voiceActive": active,
            "ok": clicks.get() == 2 && !recipe.is_key && !recipe.can_become_key && !active,
        }))
    })?
}

/// One stop click: Windows as its stop window does, macOS on the real panel, then the engine's next snapshot.
fn stop_click(app: &AppHandle, engine: &dyn voice_engine::EngineApi, pill: &Arc<Pill>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let before = engine.pill_snapshot().seq;
        let p = pill.clone();
        on_main(app, move || p.click_stop_for_test())??;
        wait("the stop panel's click", Duration::from_secs(5), || engine.pill_snapshot().seq > before)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, pill);
        engine.pill_stop_clicked();
        Ok(())
    }
}

fn pill_styles(app: &AppHandle, pill: &Arc<Pill>) -> Result<Value, String> {
    let pill = pill.clone();
    on_main(app, move || {
        // Only Windows and macOS have the button windows; macOS adds AppKit's own account.
        #[cfg_attr(not(any(windows, target_os = "macos")), allow(unused_mut))]
        let mut styles = json!({ "pill": pill.window().and_then(|w| crate::pill::window::styles(&w)) });
        #[cfg(any(windows, target_os = "macos"))]
        {
            styles["stopWindow"] = json!(pill.hit_styles());
        }
        #[cfg(target_os = "macos")]
        {
            styles["native"] = pill.native_status();
        }
        styles
    })
}

/// A capture as the report lists it: the PNG's size, or why there is none.
fn capture(window: Option<tauri::WebviewWindow>, path: &Path) -> Value {
    if let Err(error) = crate::capture::capture(window, path) {
        return error;
    }
    let bytes = fs::read(path).unwrap_or_default();
    let png = bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.len() > 24;
    let size = |at: usize| if png { u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap_or_default()) } else { 0 };
    let file = path.file_name().map(|n| n.to_string_lossy().into_owned());
    json!({ "file": file, "png": png, "bytes": bytes.len(), "width": size(16), "height": size(20) })
}

/// The pill never activates, stays on top and out of the taskbar (macOS reports the same shape).
fn styles_ok(styles: &Value) -> bool {
    let p = &styles["pill"];
    p["toolwindow"] == true
        && p["noactivate"] == true
        && p["topmost"] == true
        && p["appwindow"] == false
        && native_ok(styles)
}

#[cfg(not(target_os = "macos"))]
fn native_ok(_styles: &Value) -> bool {
    true
}

/// macOS: no panel activates, becomes key, hides with the app or leaves the pill's level.
#[cfg(target_os = "macos")]
fn native_ok(styles: &Value) -> bool {
    let stop = &styles["stopWindow"];
    let level = json!(crate::pill::window::LEVEL);
    let window_ok =
        |w: &Value| w["isKey"] == false && w["canBecomeKey"] == false && w["canHide"] == false && w["level"] == level;
    (stop.is_null() || (stop["noactivate"] == true && stop["topmost"] == true))
        && ["pill", "stopPanel", "bodyPanel"].iter().all(|name| window_ok(&styles["native"][name]))
}

fn run(app: &AppHandle, out: &Path) -> Result<Value, String> {
    fs::create_dir_all(out).map_err(|e| format!("{}: {e}", out.display()))?;
    let shared = app.state::<Shared>();
    let (engine, pill) = (shared.engine.clone(), shared.pill.clone());
    let mut steps = Vec::new();
    wait("the pill page to load", Duration::from_secs(60), || pill.status().page_loaded)?;
    #[cfg(target_os = "macos")]
    yield_front(app)?;
    let before = foreground();
    // 1. A meeting: the pill shows with its stop button.
    engine.start_meeting().map_err(|e| e.to_string())?;
    let seq = engine.pill_snapshot().seq;
    await_paint("the meeting pill to paint", Duration::from_secs(20), &pill, seq)?;
    // The button windows follow the page's layout, so a Mac that runs no frames has none.
    if cfg!(not(target_os = "macos")) || painted(&pill, seq) {
        wait("the stop window over the button", Duration::from_secs(5), || pill.status().hit_visible)?;
    }
    thread::sleep(Duration::from_millis(400));
    let after_pill = foreground();
    let shown = pill_styles(app, &pill)?;
    steps.push("meeting pill shown");
    // 2. Settings, opened without focus so the user's window stays in front.
    settings_window::open(app, &*engine, &shared.catalog, shared.webview_dir.clone(), false, None)
        .map_err(|e| e.to_string())?;
    wait("the Settings page to call settings_state", Duration::from_secs(30), || {
        shared.settings_loads.load(Ordering::Relaxed) >= 1
    })?;
    thread::sleep(Duration::from_millis(1500));
    let after_settings = foreground();
    let handle = app.clone();
    let settings_styles = on_main(app, move || {
        handle.get_webview_window(settings_window::LABEL).and_then(|w| crate::pill::window::styles(&w))
    })?;
    steps.push("Settings loaded");
    // 3. Both themes in both languages, captured from the web view.
    let mut captures = Vec::new();
    for (theme, language) in CAPTURES {
        for (key, value) in [("ui.theme", theme), ("ui.language", language)] {
            engine.settings_set(key, json!(value)).map_err(|e| e.to_string())?;
        }
        let seq = engine.pill_snapshot().seq;
        await_paint("the restyled pill to paint", Duration::from_secs(10), &pill, seq)?;
        thread::sleep(Duration::from_millis(1200));
        captures.push(capture(pill.window(), &out.join(format!("pill-{theme}-{language}.png"))));
        let settings = app.get_webview_window(settings_window::LABEL);
        captures.push(capture(settings, &out.join(format!("settings-{theme}-{language}.png"))));
    }
    steps.push("captured");
    // 4. The two-step stop as the stop window reports it, then the pill hides and shows again.
    #[cfg(target_os = "macos")]
    let panel = panel_clicks(app)?;
    stop_click(app, &*engine, &pill)?;
    let asked = engine.pill_snapshot().meeting.is_some_and(|m| m.confirm_stop);
    stop_click(app, &*engine, &pill)?;
    let saving = engine.pill_snapshot().meeting.map(|m| m.state);
    wait("the pill to hide after saving", Duration::from_secs(10), || !pill.status().shown)?;
    thread::sleep(Duration::from_millis(300));
    let hidden = pill_styles(app, &pill)?;
    engine.start_meeting().map_err(|e| e.to_string())?;
    let seq = engine.pill_snapshot().seq;
    await_paint("the pill to show again", Duration::from_secs(10), &pill, seq)?;
    thread::sleep(Duration::from_millis(400));
    let reshown = pill_styles(app, &pill)?;
    let end = foreground();
    steps.push("hidden and shown again");
    // Windows compares the foreground window, macOS also the front app (`hwnd` is null there).
    let same =
        |a: &Value, b: &Value| a["hwnd"] == b["hwnd"] && (cfg!(not(target_os = "macos")) || a["pid"] == b["pid"]);
    let unchanged = same(&before, &after_pill) && same(&before, &after_settings) && same(&before, &end);
    let ours = [&after_pill, &after_settings, &end].iter().any(|f| f["pid"] == json!(std::process::id()));
    let ok = unchanged
        && !ours
        && [&shown, &hidden, &reshown].into_iter().all(styles_ok)
        && asked
        && saving.as_deref() == Some("processing")
        && captures.iter().all(|c| c["png"] == true);
    // macOS also clicks a button panel the way the pill makes them.
    #[cfg(target_os = "macos")]
    let ok = ok && panel["ok"] == true;
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut report = json!({
        "ok": ok,
        "pid": std::process::id(),
        "steps": steps,
        "foreground": {
            "before": before, "afterPill": after_pill, "afterSettings": after_settings, "end": end,
            "unchanged": unchanged, "everOurs": ours
        },
        "styles": { "shown": shown, "hidden": hidden, "shownAgain": reshown, "settings": settings_styles },
        "pill": pill.status(),
        "settingsLoads": shared.settings_loads.load(Ordering::Relaxed),
        "twoStepStop": { "firstClickAsks": asked, "secondClickStops": saving },
        "captures": captures,
    });
    #[cfg(target_os = "macos")]
    {
        report["session"] = session();
        report["panelClicks"] = panel;
    }
    Ok(report)
}
