//! One Voice per data folder (decision 5): a second launch asks the running one to open Settings and exits.
//! Windows names a mutex and an event after the folder. macOS holds `flock` on `<data>/instance.lock` (the
//! kernel drops it however the process dies) and listens on `<data>/instance.sock`, or, when that is too
//! long for `sun_path`, on `$TMPDIR/rukoo-voice-<FNV-1a of the path>/instance.sock` in a 0700 folder that
//! must be this user's own; otherwise this copy runs without a listener.

/// The FNV-1a hash of some bytes: stable across builds and platforms, unlike std's hasher.
#[cfg(any(windows, target_os = "macos"))]
fn hash(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x0000_0100_0000_01b3))
}

pub enum Instance {
    First(Guard),
    /// Another Voice already runs on this data folder: `main.rs` signals it and exits.
    Running,
}

/// The first instance's lock, never closed, so it holds until the process ends.
pub struct Guard {
    #[cfg(windows)]
    event: isize,
    #[cfg(windows)]
    _mutex: isize,
    #[cfg(target_os = "macos")]
    _lock: Option<std::os::unix::io::RawFd>,
    #[cfg(target_os = "macos")]
    listener: std::sync::Mutex<Option<std::os::unix::net::UnixListener>>,
}

#[cfg(windows)]
mod imp {
    use std::path::Path;
    use std::time::{Duration, Instant};

    use windows::core::HSTRING;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE};
    use windows::Win32::System::Threading::{
        CreateEventW, CreateMutexW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE, INFINITE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};

    use super::*;

    /// The mutex and event names for a data folder. Windows paths ignore case and both slashes.
    fn names(data_dir: &Path) -> (HSTRING, HSTRING) {
        let path = data_dir.to_string_lossy().replace('/', "\\").to_lowercase();
        let hash = hash(path.trim_end_matches('\\').as_bytes());
        (format!("Local\\RukooVoice-{hash:016x}").into(), format!("Local\\RukooVoice-{hash:016x}-settings").into())
    }

    pub fn acquire(data_dir: &Path) -> Instance {
        let (mutex_name, event_name) = names(data_dir);
        unsafe {
            let mutex = match CreateMutexW(None, true, &mutex_name) {
                Ok(mutex) => mutex,
                Err(error) => {
                    // Without the mutex there's no telling; run rather than refuse to start.
                    log::warn!("single instance: no mutex: {error}");
                    return Instance::First(Guard { event: 0, _mutex: 0 });
                }
            };
            if GetLastError() == ERROR_ALREADY_EXISTS {
                return Instance::Running;
            }
            let event = CreateEventW(None, false, false, &event_name).map(|h| h.0 as isize).unwrap_or(0);
            Instance::First(Guard { event, _mutex: mutex.0 as isize })
        }
    }

    /// Asks the running Voice to open Settings, and lets it come to the foreground.
    pub fn signal(data_dir: &Path) -> bool {
        let (_, event_name) = names(data_dir);
        let deadline = Instant::now() + Duration::from_secs(3);
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            loop {
                // The first instance may still be creating its event.
                if let Ok(event) = OpenEventW(EVENT_MODIFY_STATE, false, &event_name) {
                    let ok = SetEvent(event).is_ok();
                    let _ = CloseHandle(event);
                    return ok;
                }
                if Instant::now() >= deadline {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }

    impl Guard {
        /// Calls `on_signal` on its own thread each time another launch signals.
        pub fn on_signal(&self, on_signal: impl Fn() + Send + 'static) {
            let event = self.event;
            if event == 0 {
                return;
            }
            let _ = std::thread::Builder::new().name("single-instance".into()).spawn(move || {
                while unsafe { WaitForSingleObject(HANDLE(event as *mut _), INFINITE) }.0 == 0 {
                    on_signal();
                }
            });
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::fs::{self, DirBuilder, OpenOptions};
    use std::io::{Read, Write};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
    use std::os::unix::io::IntoRawFd;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::thread;
    use std::time::{Duration, Instant};

    use super::*;

    const SOCKET: &str = "instance.sock";
    /// What a second launch sends. Anything else that finds the socket is ignored.
    const PING: &[u8] = b"settings\n";

    pub fn acquire(data_dir: &Path) -> Instance {
        let lock_path = data_dir.join("instance.lock");
        let mut options = OpenOptions::new();
        let lock = match options.read(true).write(true).create(true).truncate(false).mode(0o600).open(&lock_path) {
            Ok(file) => file,
            Err(error) => {
                // Without the lock file there's no telling; run rather than refuse to start.
                log::warn!("single instance: {}: {error}", lock_path.display());
                return Instance::First(Guard { _lock: None, listener: Mutex::new(None) });
            }
        };
        // The descriptor is never closed, so the lock outlives the guard, as the mutex handle does.
        let fd = lock.into_raw_fd();
        // SAFETY: `fd` is open and stays open; flock only reads it.
        if unsafe { libc::flock(fd, libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::WouldBlock {
                return Instance::Running;
            }
            log::warn!("single instance: no lock on {}: {error}", lock_path.display());
            return Instance::First(Guard { _lock: Some(fd), listener: Mutex::new(None) });
        }
        Instance::First(Guard { _lock: Some(fd), listener: Mutex::new(listen(data_dir)) })
    }

    /// Binds the socket a second launch connects to. We hold the lock, so an existing socket file is stale.
    fn listen(data_dir: &Path) -> Option<UnixListener> {
        let path = socket_path(data_dir);
        let dir = path.parent()?;
        if dir != data_dir && !private_dir(dir) {
            return None;
        }
        let _ = fs::remove_file(&path);
        match UnixListener::bind(&path) {
            Ok(listener) => {
                let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
                Some(listener)
            }
            Err(error) => {
                log::warn!("single instance: can't listen on {}: {error}", path.display());
                None
            }
        }
    }

    /// Only a real folder of this user's, open to nobody else, may hold the socket.
    fn private_dir(dir: &Path) -> bool {
        let meta = DirBuilder::new().recursive(true).mode(0o700).create(dir).and_then(|()| fs::symlink_metadata(dir));
        let meta = match meta {
            Ok(meta) => meta,
            Err(error) => {
                log::warn!("single instance: {}: {error}", dir.display());
                return false;
            }
        };
        if !meta.is_dir() {
            log::warn!("single instance: {} isn't a folder; not listening there", dir.display());
            return false;
        }
        // SAFETY: getuid only asks the kernel who this process belongs to.
        if meta.uid() != unsafe { libc::getuid() } {
            log::warn!("single instance: {} belongs to user {}; not listening there", dir.display(), meta.uid());
            return false;
        }
        if meta.mode() & 0o077 != 0 {
            if let Err(error) = fs::set_permissions(dir, fs::Permissions::from_mode(0o700)) {
                log::warn!("single instance: {} stays open to other users: {error}", dir.display());
                return false;
            }
        }
        true
    }

    /// Asks the running Voice to open Settings, retrying for 1.2 s: a second launch is gone within two.
    pub fn signal(data_dir: &Path) -> bool {
        let path = socket_path(data_dir);
        let deadline = Instant::now() + Duration::from_millis(1200);
        loop {
            match UnixStream::connect(&path) {
                Ok(mut socket) => return socket.write_all(PING).is_ok() && socket.flush().is_ok(),
                Err(error) if Instant::now() >= deadline => {
                    log::warn!("single instance: {}: {error}", path.display());
                    return false;
                }
                Err(_) => thread::sleep(Duration::from_millis(50)),
            }
        }
    }

    /// `<data>/instance.sock`, or the hashed fallback when that doesn't fit in `sun_path` with its NUL.
    fn socket_path(data_dir: &Path) -> PathBuf {
        let in_data = data_dir.join(SOCKET);
        let capacity = std::mem::size_of::<libc::sockaddr_un>() - std::mem::offset_of!(libc::sockaddr_un, sun_path) - 1;
        if in_data.as_os_str().as_bytes().len() <= capacity {
            return in_data;
        }
        let mut bytes = data_dir.as_os_str().as_bytes();
        while let [rest @ .., b'/'] = bytes {
            bytes = rest;
        }
        std::env::temp_dir().join(format!("rukoo-voice-{:016x}", hash(bytes))).join(SOCKET)
    }

    impl Guard {
        /// Calls `on_signal` on its own thread each time another launch asks for Settings.
        pub fn on_signal(&self, on_signal: impl Fn() + Send + 'static) {
            let Some(listener) = self.listener.lock().ok().and_then(|mut slot| slot.take()) else { return };
            let _ = thread::Builder::new().name("single-instance".into()).spawn(move || {
                for socket in listener.incoming() {
                    match socket {
                        Ok(mut socket) => {
                            // A client that doesn't send the message within 200 ms is a stray one.
                            let _ = socket.set_read_timeout(Some(Duration::from_millis(200)));
                            let mut buffer = [0u8; PING.len()];
                            if socket.read_exact(&mut buffer).is_ok() && buffer == *PING {
                                on_signal();
                            }
                        }
                        Err(error) => {
                            log::warn!("single instance: accept: {error}");
                            return;
                        }
                    }
                }
            });
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    use std::path::Path;

    use super::*;

    pub fn acquire(_data_dir: &Path) -> Instance {
        Instance::First(Guard {})
    }

    pub fn signal(_data_dir: &Path) -> bool {
        false
    }

    impl Guard {
        pub fn on_signal(&self, _on_signal: impl Fn() + Send + 'static) {}
    }
}

pub use imp::{acquire, signal};
