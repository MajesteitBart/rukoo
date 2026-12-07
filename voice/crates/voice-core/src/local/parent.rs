//! On macOS, stop the worker when the Voice process that spawned it exits. Voice names its PID before
//! the spawn, because the worker may already be reparented to launchd at startup; the worker watches
//! it with kqueue NOTE_EXIT, falling back to polling once a second. Windows uses a kill-on-close job.

/// Windows ends workers through the job object in `local/job.rs`, so there is nothing to watch.
#[cfg(not(target_os = "macos"))]
pub fn watch(_log: impl Fn(&str) + Send + Sync + 'static) {}

/// The glob keeps the macOS-only constants out of the import list a binary crate doesn't use.
#[cfg(target_os = "macos")]
pub use watched::*;

#[cfg(target_os = "macos")]
mod watched {
    use std::sync::Arc;
    use std::thread;
    use std::time::Duration;

    /// The environment variable in which the spawning app names its own process id.
    pub const PARENT_PID: &str = "RUKOO_VOICE_PARENT_PID";

    /// A worker's exit code when its app is gone: not 0 (asked to quit) and not 1 (failed).
    pub const PARENT_GONE: i32 = 70;

    /// Starts the watch if the app that started this process named itself; `log` gets one line
    /// when the parent is gone. A worker started by hand runs until its stdin closes.
    pub fn watch(log: impl Fn(&str) + Send + Sync + 'static) {
        let Some(parent) = named_parent() else {
            return;
        };
        let log = Arc::new(log);
        if !alive(parent) {
            end_after_log(&*log, &gone(parent));
        }
        // Only when the named pid is this process's own parent may `getppid()` changing mean
        // "my parent is gone"; a launcher or a test may name another process.
        // SAFETY: getppid takes no arguments and can't fail.
        let own_parent = unsafe { libc::getppid() as u32 } == parent;
        let logger = Arc::clone(&log);
        let spawned = thread::Builder::new().name("parent-watch".into()).spawn(move || {
            wait_for_exit(parent, own_parent);
            end_after_log(&*logger, &gone(parent));
        });
        if let Err(error) = spawned {
            // No thread, no watch: the app still stops the worker it started.
            log(&format!("could not watch Voice ({parent}): {error}"));
        }
    }

    /// Logs why and ends the process. The app held this process's stderr pipe, so `eprintln!` can
    /// panic on a broken pipe; a log that fails must not keep the worker alive.
    fn end_after_log(log: &dyn Fn(&str), line: &str) -> ! {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| log(line)));
        // `_exit` on purpose: an orderly exit waits for locks another thread may hold, such as one
        // busy in a model, instead of ending when its app does.
        // SAFETY: no handler runs and nothing needs flushing; the log line has been written.
        unsafe { libc::_exit(PARENT_GONE) }
    }

    fn named_parent() -> Option<u32> {
        let pid = std::env::var(PARENT_PID).ok()?.trim().parse::<u32>().ok()?;
        // 0 and 1 are never Voice: an odd value means no watch.
        (pid > 1).then_some(pid)
    }

    fn gone(pid: u32) -> String {
        format!("Voice ({pid}) is gone; stopping.")
    }

    fn alive(pid: u32) -> bool {
        // SAFETY: signal 0 only checks that the process exists.
        let result = unsafe { libc::kill(pid as libc::pid_t, 0) };
        result == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }

    /// The slow path, once a second: enough for the two seconds a worker may outlive its app. Being
    /// handed to another parent only happens when the watched parent died.
    fn poll_until_gone(pid: u32, own_parent: bool) {
        loop {
            thread::sleep(Duration::from_secs(1));
            // SAFETY: getppid takes no arguments and can't fail.
            if (own_parent && unsafe { libc::getppid() as u32 } != pid) || !alive(pid) {
                return;
            }
        }
    }

    fn wait_for_exit(pid: u32, own_parent: bool) {
        use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};

        // SAFETY: the queue is owned from here on, and the kevent structs are zeroed before use.
        unsafe {
            let queue = libc::kqueue();
            if queue < 0 {
                return poll_until_gone(pid, own_parent);
            }
            let queue = OwnedFd::from_raw_fd(queue);
            let mut change: libc::kevent = std::mem::zeroed();
            change.ident = pid as libc::uintptr_t;
            change.filter = libc::EVFILT_PROC;
            change.flags = libc::EV_ADD | libc::EV_ENABLE | libc::EV_ONESHOT;
            change.fflags = libc::NOTE_EXIT;
            let added = libc::kevent(queue.as_raw_fd(), &change, 1, std::ptr::null_mut(), 0, std::ptr::null());
            if added < 0 {
                // ESRCH means the process ended before the watch was in place; anything else
                // means this queue can't watch it.
                if std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH) {
                    poll_until_gone(pid, own_parent);
                }
                return;
            }
            let mut event: libc::kevent = std::mem::zeroed();
            // No timeout: the queue wakes this thread when the process exits.
            let fired = libc::kevent(queue.as_raw_fd(), std::ptr::null(), 0, &mut event, 1, std::ptr::null());
            if fired <= 0 {
                poll_until_gone(pid, own_parent);
            }
        }
    }
}
