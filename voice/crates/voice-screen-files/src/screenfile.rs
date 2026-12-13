//! `screen/screen.json`: how to reach the live screen process. Written after the `session` line (temp name, then
//! rename, like `recorder.json`) and removed on a clean stop. It holds the control token: it never syncs or logs.

use std::fmt;
use std::io::{self, Write};
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{control, paths};

/// How long `live` waits for the process to answer `status`.
pub const LIVE_TIMEOUT: Duration = Duration::from_secs(1);

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenFile {
    pub pid: u32,
    pub port: u16,
    pub token: String,
    pub session: u64,
    pub started_at: u64,
}

impl fmt::Debug for ScreenFile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Screen files end up in logs; the token must not.
        f.debug_struct("ScreenFile")
            .field("pid", &self.pid)
            .field("port", &self.port)
            .field("token", &"<redacted>")
            .field("session", &self.session)
            .field("started_at", &self.started_at)
            .finish()
    }
}

/// Writes `screen.json` to a temporary name, syncs it and renames it into place, so a reader never sees half of it.
pub fn write(meeting: &Path, file: &ScreenFile) -> io::Result<()> {
    let dir = paths::screen_dir(meeting);
    std::fs::create_dir_all(&dir)?;
    let tmp = dir.join(format!("{}.tmp", paths::SCREEN_FILE));
    let bytes = serde_json::to_vec(file)?;
    let mut out = std::fs::File::create(&tmp)?;
    out.write_all(&bytes)?;
    out.sync_data()?;
    drop(out);
    std::fs::rename(&tmp, paths::screen_file_path(meeting))
}

/// The screen file, when one parses; it proves nothing about the process (see `live`).
pub fn read(meeting: &Path) -> Option<ScreenFile> {
    serde_json::from_slice(&std::fs::read(paths::screen_file_path(meeting)).ok()?).ok()
}

/// Removes the screen file; a missing one is fine.
pub fn remove(meeting: &Path) {
    let _ = std::fs::remove_file(paths::screen_file_path(meeting));
}

/// The screen file, when its process answers `status` with its token within 1 s; a stale file doesn't count.
pub fn live(meeting: &Path) -> Option<ScreenFile> {
    let file = read(meeting)?;
    let reply = control::request(file.port, &file.token, json!({ "cmd": "status" }), LIVE_TIMEOUT).ok()?;
    (reply["ok"] == true).then_some(file)
}
