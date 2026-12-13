//! The monitors, the windows front to back and the cursor, from Core Graphics. A monitor's size is the pixels its
//! current mode draws, as on Windows, its position in points, the unit window frames use. The id is the
//! `CGDirectDisplayID`, which ScreenCaptureKit uses too. The window list needs no Screen Recording grant: window
//! titles would, and none are read.

use objc2_core_foundation::{
    CFArray, CFBoolean, CFBundle, CFDictionary, CFNumber, CFRetained, CFString, CFType, CGRect, CFURL,
};
use objc2_core_graphics::{
    kCGWindowAlpha, kCGWindowBounds, kCGWindowIsOnscreen, kCGWindowLayer, kCGWindowOwnerPID, CGDisplayBounds,
    CGDisplayCopyDisplayMode, CGDisplayMode, CGDisplayPixelsHigh, CGDisplayPixelsWide, CGError, CGEvent,
    CGGetActiveDisplayList, CGPreflightScreenCaptureAccess, CGRectMakeWithDictionaryRepresentation,
    CGWindowListCopyWindowInfo, CGWindowListOption,
};
use voice_screen_files::monitors::{MonitorInfo, WindowInfo};

fn active_displays() -> Vec<u32> {
    let (mut ids, mut count) = ([0u32; 16], 0u32);
    // SAFETY: the call writes at most `ids.len()` ids and the count it wrote.
    if unsafe { CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) } != CGError::Success {
        return Vec::new();
    }
    ids[..(count as usize).min(ids.len())].to_vec()
}

/// A display's pixel size, oriented like its `frame` in points: its current mode's (an unrotated panel's), else
/// the size Core Graphics reports.
fn display_pixels(id: u32, frame: &CGRect) -> (u32, u32) {
    let (frame_width, frame_height) = (frame.size.width, frame.size.height);
    let mode = CGDisplayCopyDisplayMode(id);
    let mode =
        mode.as_deref().map(|mode| (CGDisplayMode::pixel_width(Some(mode)), CGDisplayMode::pixel_height(Some(mode))));
    let (width, height) = match mode {
        // A mode without a size: the frame stands in, which is right on a display that doesn't scale.
        Some((width, height)) if width == 0 || height == 0 => {
            return (frame_width.round() as u32, frame_height.round() as u32)
        }
        Some((width, height)) => (width as u32, height as u32),
        None => (CGDisplayPixelsWide(id) as u32, CGDisplayPixelsHigh(id) as u32),
    };
    // The frame is portrait when the display is turned, and then so is the picture.
    if (frame_height > frame_width) != (height > width) {
        (height, width)
    } else {
        (width, height)
    }
}

/// Every active display, left to right, the main one (whose bounds hold the origin) marked primary.
pub fn list() -> Vec<MonitorInfo> {
    let mut monitors: Vec<MonitorInfo> = active_displays()
        .into_iter()
        .enumerate()
        .map(|(n, id)| {
            let bounds = CGDisplayBounds(id);
            let (width, height) = display_pixels(id, &bounds);
            let (x, y) = (bounds.origin.x, bounds.origin.y);
            let (name, primary) = (format!("Display {}", n + 1), x.abs() < 1.0 && y.abs() < 1.0);
            MonitorInfo { id: id.to_string(), name, x: x.round() as i32, y: y.round() as i32, width, height, primary }
        })
        .collect();
    monitors.sort_by_key(|m| (m.x, m.y));
    if !monitors.iter().any(|m| m.primary) {
        if let Some(first) = monitors.first_mut() {
            first.primary = true;
        }
    }
    monitors
}

struct Place {
    id: String,
    frame: CGRect,
}

fn frames() -> Vec<Place> {
    active_displays().into_iter().map(|id| Place { id: id.to_string(), frame: CGDisplayBounds(id) }).collect()
}

/// The Screen Recording grant, from the preflight call, which never asks for it.
pub fn has_permission() -> bool {
    CGPreflightScreenCaptureAccess()
}

/// Why a real capture can't start, in the terms the session's start failure needs.
pub fn permission_error(granted: bool) -> Option<String> {
    (!granted).then(|| {
        "Screen Recording is off for Rukoo Voice: switch it on in System Settings > Privacy & \
         Security > Screen & System Audio Recording"
            .into()
    })
}

struct Entry {
    pid: i32,
    layer: i32,
    alpha: f64,
    bounds: CGRect,
    on_screen: bool,
}

/// The display under a window's centre, else the one it overlaps most, else none (to `choose`, a missing one).
fn display_of(bounds: CGRect, places: &[Place]) -> Option<String> {
    let centre = (bounds.origin.x + bounds.size.width / 2.0, bounds.origin.y + bounds.size.height / 2.0);
    if let Some(place) = places.iter().find(|p| contains(&p.frame, centre.0, centre.1)) {
        return Some(place.id.clone());
    }
    places
        .iter()
        .map(|p| (p, overlap(&p.frame, bounds)))
        .filter(|(_, area)| *area > 0.0)
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(p, _)| p.id.clone())
}

fn contains(frame: &CGRect, x: f64, y: f64) -> bool {
    x >= frame.origin.x
        && y >= frame.origin.y
        && x < frame.origin.x + frame.size.width
        && y < frame.origin.y + frame.size.height
}

fn overlap(frame: &CGRect, bounds: CGRect) -> f64 {
    let (left, top) = (frame.origin.x.max(bounds.origin.x), frame.origin.y.max(bounds.origin.y));
    let right = (frame.origin.x + frame.size.width).min(bounds.origin.x + bounds.size.width);
    let bottom = (frame.origin.y + frame.size.height).min(bounds.origin.y + bounds.size.height);
    (right - left).max(0.0) * (bottom - top).max(0.0)
}

/// Top-level windows front to back, for `voice_screen_files::monitors::choose`. A window of this process, of
/// `exclude_pids`, or of an app in `bundles` (from the owner's executable, so this never waits on
/// ScreenCaptureKit) counts as excluded, so the choice looks past it.
pub fn z_order_without(exclude_pids: &[u32], bundles: &[&str]) -> Vec<WindowInfo> {
    let entries = entries();
    if entries.is_empty() {
        return Vec::new();
    }
    let mut pids = exclude_pids.to_vec();
    if !bundles.is_empty() {
        let mut owners: Vec<i32> = entries.iter().map(|e| e.pid).collect();
        owners.sort_unstable();
        owners.dedup();
        for owner in owners.into_iter().filter(|&pid| pid > 0) {
            let ids = executable(owner).map(|path| bundle_ids_at(&path)).unwrap_or_default();
            if ids.iter().any(|id| bundles.contains(&id.as_str())) {
                pids.push(owner as u32);
            }
        }
    }
    let (places, own) = (frames(), std::process::id() as i32);
    entries
        .iter()
        .map(|entry| WindowInfo {
            monitor: display_of(entry.bounds, &places).unwrap_or_default(),
            visible: entry.on_screen && entry.alpha > 0.0,
            // Minimized windows and windows in another Space aren't on screen, so the list only holds the others.
            minimized: false,
            cloaked: false,
            tool: entry.layer != 0,
            shell: false,
            excluded: entry.pid == own || pids.contains(&(entry.pid.max(0) as u32)),
        })
        .collect()
}

fn executable(pid: i32) -> Option<std::path::PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: the buffer has the size the call is told.
    let len = unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
    if len <= 0 {
        return None;
    }
    buffer.truncate(len as usize);
    Some(std::ffi::OsString::from_vec(buffer).into())
}

/// The bundle ids of the app bundles that hold `path`, innermost first: an Electron helper counts as its app.
fn bundle_ids_at(path: &std::path::Path) -> Vec<String> {
    path.ancestors()
        .filter(|dir| dir.extension().is_some_and(|ext| ext == "app"))
        .filter_map(|app| {
            let url = CFURL::from_directory_path(app)?;
            Some(CFBundle::new(None, Some(&url))?.identifier()?.to_string())
        })
        .collect()
}

fn entries() -> Vec<Entry> {
    let options = CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
    let Some(list) = CGWindowListCopyWindowInfo(options, 0) else { return Vec::new() };
    // SAFETY: the call answers with one dictionary per window.
    let list = unsafe { CFRetained::cast_unchecked::<CFArray<CFDictionary<CFString, CFType>>>(list) };
    list.iter().filter_map(|window| entry(&window)).collect()
}

/// One window's numbers; a window without a bounds rectangle or an owner can't be placed or attributed.
fn entry(window: &CFDictionary<CFString, CFType>) -> Option<Entry> {
    let number = |key: &CFString| -> Option<f64> { window.get(key)?.downcast_ref::<CFNumber>()?.as_f64() };
    // `kCGWindowIsOnscreen` is a `CFBoolean`; a number is taken too, in case a system says it that way.
    let flag = |key: &CFString| -> bool {
        let Some(value) = window.get(key) else { return false };
        match value.downcast_ref::<CFBoolean>() {
            Some(flag) => flag.value(),
            None => number(key).is_some_and(|v| v != 0.0),
        }
    };
    let pid = number(unsafe { kCGWindowOwnerPID })? as i32;
    let layer = number(unsafe { kCGWindowLayer })?.round() as i32;
    let alpha = number(unsafe { kCGWindowAlpha }).unwrap_or(1.0);
    let bounds = window.get(unsafe { kCGWindowBounds }).and_then(|value| {
        // SAFETY: the value is the dictionary of "X", "Y", "Width" and "Height" Core Graphics documents, and the
        // call writes only `rect`.
        let dict: &CFDictionary = unsafe { &*(&*value as *const CFType as *const CFDictionary) };
        let mut rect = CGRect::default();
        unsafe { CGRectMakeWithDictionaryRepresentation(Some(dict), &mut rect) }.then_some(rect)
    })?;
    Some(Entry { pid, layer, alpha, bounds, on_screen: flag(unsafe { kCGWindowIsOnscreen }) })
}

pub fn cursor_monitor() -> Option<String> {
    let point = CGEvent::location(CGEvent::new(None).as_deref());
    frames().iter().find(|p| contains(&p.frame, point.x, point.y)).map(|p| p.id.clone())
}
