//! A rolling capture belongs to this Voice process. The meeting controller
//! revokes it under the same lock it takes to launch or reattach a recorder.
use crate::engine::{lock, Core};
use crate::ApiError;
use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

pub(crate) struct Session {
    protection: Option<voice_bridge::RollingProtection>,
    started: bool,
    child: Child,
    replies: Option<Receiver<String>>,
    partial: PathBuf,
}

impl Drop for Session {
    fn drop(&mut self) {
        // Do not wait for encoder finalization or a save when a meeting needs the display.
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_file(&self.partial);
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
        let dir = core.opts.data_dir.join("Clips");
        let mut cmd = Command::new(&core.svc.screen_exe);
        cmd.arg("rolling").arg(&dir);
        if let Some(spec) = core.opts.test_screen.as_ref().filter(|_| core.opts.dev_mode) {
            cmd.arg("--test").arg(spec);
        }
        let child = cmd
            .creation_flags(0x0800_0000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(failed)?;
        let (tx, rx) = mpsc::channel();
        let protection = core.meetings.bridge.as_ref().and_then(|b| b.protect_rolling());
        let mut session =
            Self { protection, started: false, child, replies: Some(rx), partial: dir.join("rolling.partial") };
        let output = session.child.stdout.take().unwrap();
        std::thread::Builder::new()
            .name("rolling-screen".into())
            .spawn(move || {
                for line in BufReader::new(output).lines().map_while(Result::ok) {
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            })
            .map_err(failed)?;
        Ok(session)
    }
}

impl Core {
    pub fn reap_rolling(&self) {
        let mut slot = lock(&self.meetings.controller.rolling);
        if slot.as_mut().is_some_and(|s| (s.started && !s.protected()) || !matches!(s.child.try_wait(), Ok(None))) {
            *slot = None;
            drop(slot);
            self.sink.tray(self.tray());
            self.settings_changed();
        }
    }

    fn rolling_request(&self, action: &str) -> Result<String, ApiError> {
        let controller = &self.meetings.controller;
        if action == "stop" {
            *lock(&controller.rolling) = None;
            return Ok(String::new());
        }
        // Only launching needs the meeting lock. Waiting for the first frame or a
        // file write must never delay a meeting, including one started by Rukoo.
        let (pid, replies) = controller.while_idle(|| {
            if self.shutting_down() || self.meetings.screen.occupied() {
                return Err(ApiError::new("busy", "The screen is in use."));
            }
            let mut slot = lock(&controller.rolling);
            match action {
                "start" if slot.is_none() => *slot = Some(Session::new(self)?),
                "save" if slot.is_some() => (),
                _ => return Err(ApiError::new("busy", "Rolling recording changed.")),
            }
            let session = slot.as_mut().unwrap();
            let replies = session.replies.take().ok_or_else(|| ApiError::new("busy", "Capture is busy."))?;
            Ok((session.child.id(), replies))
        })?;
        // Resolve at Save, so changing folders never restarts capture or clears the buffer.
        let command = if action == "save" {
            let folder = crate::settings::clip_folder(self, &self.config());
            format!("save {}", serde_json::json!(folder))
        } else {
            action.to_owned()
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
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
            if action != "start" || std::time::Instant::now() >= deadline {
                *slot = None;
                return Err(ApiError::new("protection", "Rukoo could not protect its windows."));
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
            Ok(name) if action == "save" && name.ends_with(".mp4") => Ok(name.into()),
            Ok("failed") => Err(ApiError::new("save_failed", "Could not write the clip.")),
            _ => {
                *slot = None;
                Err(failed("Screen capture stopped."))
            }
        }
    }

    pub fn settings_rolling(&self, action: &str) -> Result<String, ApiError> {
        let result = self.rolling_request(action);
        self.sink.tray(self.tray());
        self.settings_changed();
        result
    }
}
