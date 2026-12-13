//! Which monitor to record. Pure; the platform side gathers the inputs.

use serde::{Deserialize, Serialize};

/// A monitor: `id` such as `\\.\DISPLAY1` (`MONITORINFOEXW.szDevice`), `x` and `y` its top-left on the desktop.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: String,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

/// A top-level window, in Z-order from the foreground down. `tool` is `WS_EX_TOOLWINDOW`, `shell` a shell window
/// (`Progman`, `WorkerW`, `Shell_TrayWnd`, `Shell_SecondaryTrayWnd`), `excluded` kept out of capture.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowInfo {
    /// The id of the monitor it is on.
    pub monitor: String,
    pub visible: bool,
    pub minimized: bool,
    pub cloaked: bool,
    pub tool: bool,
    pub shell: bool,
    pub excluded: bool,
}

/// The monitor of the topmost window the user could be looking at in a call; else the cursor's; else the primary.
/// Windows or a cursor on monitors not in `monitors` don't count. `None` only without monitors.
pub fn choose(z_order: &[WindowInfo], cursor: Option<&str>, monitors: &[MonitorInfo]) -> Option<String> {
    let known = |id: &str| monitors.iter().any(|m| m.id == id);
    let counts = |w: &&WindowInfo| w.visible && !w.minimized && !w.cloaked && !w.tool && !w.shell && !w.excluded;
    z_order
        .iter()
        .find(|w| counts(w) && known(&w.monitor))
        .map(|w| w.monitor.clone())
        .or_else(|| cursor.filter(|id| known(id)).map(str::to_string))
        .or_else(|| monitors.iter().find(|m| m.primary).map(|m| m.id.clone()))
        .or_else(|| ordered(monitors).first().map(|m| m.id.clone()))
}

/// The monitor after `current`, left to right, wrapping; the leftmost when `current` isn't there.
pub fn next(monitors: &[MonitorInfo], current: &str) -> Option<String> {
    let ordered = ordered(monitors);
    let after = ordered.iter().position(|m| m.id == current).map_or(0, |i| (i + 1) % ordered.len());
    ordered.get(after).map(|m| m.id.clone())
}

/// Left to right: by `x`, then `y`.
pub fn ordered(monitors: &[MonitorInfo]) -> Vec<MonitorInfo> {
    let mut ordered = monitors.to_vec();
    ordered.sort_by_key(|m| (m.x, m.y));
    ordered
}
