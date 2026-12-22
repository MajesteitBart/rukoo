//! The rolling screen history belongs to this Voice process. While it is on, `supervise` keeps a screen process running
//! between meetings: the meeting controller ends it under the same lock it takes to launch or reattach a recorder.
//! What it recorded is on disk, so ending it loses nothing, and here it expires whether or not anything records.
use crate::engine::{lock, Core};
use crate::meetings::now_ms;
use crate::ApiError;
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use voice_bridge::ControlError;
use voice_screen_files::history::{self, Kept, HISTORY_DIR};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// Gives an already running Mail time to discover Voice (5 s poll) and protect its windows.
const LAUNCH_WAIT: Duration = Duration::from_secs(6);
const RETRY: Duration = Duration::from_secs(5);
const RETRY_MOST: Duration = Duration::from_secs(60);
const PRUNE_EVERY: Duration = Duration::from_secs(60);
const PRUNE_FIRST: Duration = Duration::from_secs(5);
const SAVE_WAIT: Duration = Duration::from_secs(180);
/// `rukoo-voice-screen`'s exit code when the range holds nothing.
const EXIT_NOTHING: i32 = 6;

pub(crate) struct Session {
    protection: Option<voice_bridge::RollingProtection>,
    started: bool,
    child: Child,
    replies: Option<Receiver<String>>,
    /// `recording`, `waiting` or `disk`, as the process last said.
    state: Arc<Mutex<String>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        // Never wait for the process when a meeting needs the display.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn failed(e: impl std::fmt::Display) -> ApiError {
    ApiError::new("rolling_failed", e.to_string())
}

impl Session {
    fn protected(&self) -> bool {
        self.protection.as_ref().is_none_or(|p| p.ready())
    }

    fn new(core: &Core) -> Result<Self, ApiError> {
        let mut cmd = Command::new(&core.svc.screen_exe);
        cmd.arg("rolling").arg(crate::settings::clip_folder(core, &core.config()));
        if let Some(spec) = core.opts.test_screen.as_ref().filter(|_| core.opts.dev_mode) {
            cmd.arg("--test").arg(spec);
        }
        let child = cmd
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(failed)?;
        let (tx, rx) = mpsc::channel();
        let protection = core.meetings.bridge.as_ref().and_then(|b| b.protect_rolling());
        let state = Arc::new(Mutex::new("waiting".to_string()));
        let mut session = Self { protection, started: false, child, replies: Some(rx), state: Arc::clone(&state) };
        let output = session.child.stdout.take().unwrap();
        std::thread::Builder::new()
            .name("rolling-screen".into())
            .spawn(move || {
                for line in BufReader::new(output).lines().map_while(Result::ok) {
                    if let Some(now) = line.strip_prefix("state ") {
                        *lock(&state) = now.to_string();
                    } else if tx.send(line).is_err() {
                        break;
                    }
                }
            })
            .map_err(failed)?;
        Ok(session)
    }
}

/// Keeps the history recording while it is on, and removes what is past its time.
pub(crate) fn supervise(core: Weak<Core>) {
    let (mut next_try, mut wait) = (Instant::now() + LAUNCH_WAIT, RETRY);
    let (mut pruned, mut state) = (None::<Instant>, "off".to_string());
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let Some(core) = core.upgrade().filter(|core| !core.shutting_down()) else { return };
        let controller = &core.meetings.controller;
        let idle = !controller.rolling_active() && controller.current().is_none();
        if controller.rolling_on.load(Ordering::Acquire) && idle && Instant::now() >= next_try {
            match core.rolling_request("start", None, true) {
                Ok(_) => wait = RETRY,
                // The meeting that just ended still has the screen.
                Err(e) if e.code == "busy" => (),
                Err(e) => {
                    log::warn!("screen history: didn't start, trying again in {} s: {e}", wait.as_secs());
                    next_try = Instant::now() + wait;
                    wait = (wait * 2).min(RETRY_MOST);
                }
            }
            core.sink.tray(core.tray());
        }
        // Settings shows the first screenshots soon.
        let every = if controller.rolling_bytes.load(Ordering::Acquire) == 0 { PRUNE_FIRST } else { PRUNE_EVERY };
        if pruned.is_none_or(|at| at.elapsed() >= every) {
            pruned = Some(Instant::now());
            core.prune_history();
        }
        let now = core.rolling_state();
        if now != state {
            log::info!("screen history: {now}");
            state = now;
            core.settings_changed();
        }
    }
}

impl Core {
    /// `off`, `waiting` (on, but nothing records now), `recording` or `disk` (too little space).
    pub(crate) fn rolling_state(&self) -> String {
        let controller = &self.meetings.controller;
        match lock(&controller.rolling).as_ref() {
            Some(session) => lock(&session.state).clone(),
            None if controller.rolling_on.load(Ordering::Acquire) => "waiting".into(),
            None => "off".into(),
        }
    }

    pub(crate) fn reap_rolling(&self) {
        let mut slot = lock(&self.meetings.controller.rolling);
        if slot.as_mut().is_some_and(|s| (s.started && !s.protected()) || !matches!(s.child.try_wait(), Ok(None))) {
            *slot = None;
            drop(slot);
            self.sink.tray(self.tray());
            self.settings_changed();
        }
    }

    /// The history in the chosen folder, and those left in folders chosen before.
    fn histories(&self) -> Vec<PathBuf> {
        let cfg = self.config();
        let old = cfg.rolling_old_folders.iter().map(PathBuf::from);
        std::iter::once(crate::settings::clip_folder(self, &cfg)).chain(old).map(|f| f.join(HISTORY_DIR)).collect()
    }

    /// Applies `work` to each history, the current one first, with the bytes those before it take. Keeps the total for
    /// Settings.
    fn each_history(&self, work: impl Fn(&std::path::Path, u64) -> std::io::Result<Kept>) -> Result<(), ApiError> {
        let (mut bytes, mut error, mut empty) = (0, None, Vec::new());
        for (n, path) in self.histories().iter().enumerate() {
            match work(path, bytes) {
                Ok(kept) => {
                    bytes += kept.bytes;
                    // A folder on a drive that isn't there now looks empty too: it stays on the list until it is back.
                    let there = path.parent().filter(|folder| folder.is_dir());
                    if n > 0 && kept.shots == 0 {
                        empty.extend(there.map(|folder| folder.display().to_string()));
                    }
                }
                Err(e) => error = Some(failed(format!("Couldn't clean up the screen history: {e}"))),
            }
        }
        let before = self.meetings.controller.rolling_bytes.swap(bytes, Ordering::AcqRel);
        if !empty.is_empty() {
            self.commit(|cfg| {
                cfg.rolling_old_folders.retain(|f| !empty.contains(f));
                Ok(())
            })?;
        } else if before != bytes {
            self.settings_changed();
        }
        error.map_or(Ok(()), Err)
    }

    fn prune_history(&self) {
        let cutoff = now_ms().saturating_sub(self.config().rolling_keep.ms());
        // One limit for all of them: what is left in earlier folders is the oldest.
        let room = |used| history::MAX_BYTES.saturating_sub(used);
        if let Err(e) = self.each_history(|path, used| history::prune(path, cutoff, room(used))) {
            log::warn!("{e}");
        }
    }

    /// The next session writes to the folder chosen now.
    pub(crate) fn rolling_folder_changed(&self) {
        *lock(&self.meetings.controller.rolling) = None;
    }

    /// Only the authenticated local bridge can request a snapshot. It cannot
    /// start recording, choose a file or pass an arbitrary child command.
    pub(crate) fn replay(&self, mut request: Value) -> Result<Value, ControlError> {
        let freeze = request["op"] == "freeze";
        if freeze {
            let mut bytes = [0; 32];
            getrandom::fill(&mut bytes).map_err(|_| ControlError::failed("No random source."))?;
            let mut id = String::with_capacity(64);
            for byte in bytes {
                use std::fmt::Write as _;
                write!(id, "{byte:02x}").unwrap();
            }
            request["id"] = Value::String(id);
        }
        let line = self
            .rolling_request("replay", Some(&request), false)
            .map_err(|e| ControlError::not_available(e.message))?;
        let mut reply: Value =
            serde_json::from_str(&line).map_err(|_| ControlError::failed("Invalid replay reply."))?;
        match reply["error"].as_str() {
            Some("capacity") => return Err(ControlError::not_available("Release an earlier replay first.")),
            Some(_) => return Err(ControlError::not_available("Replay unavailable.")),
            None => (),
        }
        if freeze {
            reply["pin"] = request["id"].take();
        }
        Ok(reply)
    }

    /// Starts a session or asks the running one. `automatic`: `supervise` starts it, unless it was switched off since.
    fn rolling_request(&self, action: &str, replay: Option<&Value>, automatic: bool) -> Result<String, ApiError> {
        let controller = &self.meetings.controller;
        // Only launching needs the meeting lock. Waiting for the process must never delay a meeting, including one
        // started by Rukoo.
        let (pid, replies) = controller.while_idle(|| {
            if self.shutting_down() || self.meetings.screen.occupied() {
                return Err(ApiError::new("busy", "The screen is in use."));
            }
            let mut slot = lock(&controller.rolling);
            match action {
                "start" if slot.is_none() => {
                    if automatic && !controller.rolling_on.load(Ordering::Acquire) {
                        return Err(ApiError::new("busy", "Rolling recording was switched off."));
                    }
                    *slot = Some(Session::new(self)?);
                    // Under the same lock as `stop`, and never by `supervise`: the last thing the user chose stays.
                    if !automatic {
                        controller.rolling_on.store(true, Ordering::Release);
                    }
                }
                "replay" if replay.is_some() && slot.as_ref().is_some_and(|s| s.started) => (),
                _ => return Err(ApiError::new("busy", "Rolling recording changed.")),
            }
            let session = slot.as_mut().unwrap();
            let replies = session.replies.take().ok_or_else(|| ApiError::new("busy", "Capture is busy."))?;
            Ok((session.child.id(), replies))
        })?;
        let command = replay.map_or_else(|| action.to_owned(), Value::to_string);
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let mut slot = lock(&controller.rolling);
            let Some(session) = slot.as_mut().filter(|s| s.child.id() == pid) else {
                return Err(ApiError::new("busy", "Capture stopped."));
            };
            if session.protected() {
                if let Err(e) = writeln!(session.child.stdin.as_mut().unwrap(), "{command}") {
                    *slot = None;
                    return Err(failed(e));
                }
                session.started = true;
                break;
            }
            if action != "start" || Instant::now() >= deadline {
                *slot = None;
                return Err(ApiError::new("protection", "A connected app did not confirm window protection."));
            }
            drop(slot);
            std::thread::sleep(Duration::from_millis(20));
        }
        let reply = replies.recv_timeout(Duration::from_secs(12));
        let mut slot = lock(&controller.rolling);
        let Some(session) = slot.as_mut().filter(|s| s.child.id() == pid) else {
            return Err(ApiError::new("busy", "Capture stopped."));
        };
        session.replies = Some(replies);
        match reply.as_deref() {
            Ok("ready") if action == "start" => Ok(String::new()),
            Ok(line) if replay.is_some() && line.starts_with('{') => Ok(line.into()),
            _ => {
                *slot = None;
                Err(failed("Screen capture stopped."))
            }
        }
    }

    /// Runs the command a person can run too: the last five minutes with a video, in a folder of their own. Returns
    /// that folder's name.
    fn save_history(&self) -> Result<String, ApiError> {
        let failed = |e: String| ApiError::new("save_failed", e);
        let mut child = Command::new(&self.svc.screen_exe)
            .args(["history", "save", "--last", "5m", "--video", "--folder"])
            .arg(crate::settings::clip_folder(self, &self.config()))
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| failed(e.to_string()))?;
        let deadline = Instant::now() + SAVE_WAIT;
        // Its one line of output fits the pipe, so waiting first can't block it.
        let status = loop {
            match child.try_wait().map_err(|e| failed(e.to_string()))? {
                Some(status) => break status,
                None if Instant::now() >= deadline || self.shutting_down() => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(failed("Saving took too long.".into()));
                }
                None => std::thread::sleep(Duration::from_millis(50)),
            }
        };
        if status.code() == Some(EXIT_NOTHING) {
            return Err(ApiError::new("nothing_recorded", "Nothing was recorded in the last 5 minutes."));
        }
        let mut output = String::new();
        let _ = child.stdout.take().map(|mut out| out.read_to_string(&mut output));
        let saved = serde_json::from_str::<Value>(&output).ok().filter(|_| status.success());
        if saved.as_ref().is_some_and(|s| s["video"].is_null()) {
            return Err(ApiError::new("no_video", "Saved the screenshots and text. The video failed."));
        }
        let folder = saved.and_then(|s| Some(PathBuf::from(s["folder"].as_str()?)));
        let name = folder.and_then(|f| Some(f.file_name()?.to_string_lossy().into_owned()));
        name.ok_or_else(|| failed("Could not save the screenshots.".into()))
    }

    pub fn settings_rolling(&self, action: &str) -> Result<String, ApiError> {
        let controller = &self.meetings.controller;
        let result = match action {
            "start" => self.rolling_request("start", None, false).inspect_err(|e| {
                let slot = lock(&controller.rolling);
                // `busy`: it never started, or something newer ended it.
                if e.code != "busy" && slot.is_none() {
                    controller.rolling_on.store(false, Ordering::Release);
                }
            }),
            "stop" => {
                let mut slot = lock(&controller.rolling);
                controller.rolling_on.store(false, Ordering::Release);
                *slot = None;
                Ok(String::new())
            }
            "save" => self.save_history(),
            // The session ends first, as it writes to its newest screenshot; `supervise` starts another.
            "clear" => {
                *lock(&controller.rolling) = None;
                self.each_history(|path, _| history::clear(path)).map(|()| String::new())
            }
            _ => Err(ApiError::new("invalid_value", format!("Unknown action {action}"))),
        };
        self.sink.tray(self.tray());
        self.settings_changed();
        result
    }
}
