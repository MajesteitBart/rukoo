//! Writer exclusion for WAV segments and the recorder and screen journals.

use std::fs::{File, OpenOptions};
use std::io;

/// Allow readers and renames while denying a second writer on Windows.
#[cfg(windows)]
pub fn exclusive_writer(options: &mut OpenOptions) {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 0x1;
    const FILE_SHARE_DELETE: u32 = 0x4;
    options.share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE);
}

#[cfg(not(windows))]
pub fn exclusive_writer(_options: &mut OpenOptions) {}

/// Keeps a second writer off a meeting file on macOS with an exclusive `flock` on the open file (Windows refused it
/// at open). It belongs to the file, so a hard kill releases it; readers never take it. `WouldBlock`: held already.
#[cfg(target_os = "macos")]
pub fn lock_writer(file: &File) -> io::Result<()> {
    use std::os::unix::io::AsRawFd;
    loop {
        // SAFETY: `flock` only reads the descriptor; the lock belongs to the file, not to memory.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        // A signal in the call changes nothing, so try again.
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn lock_writer(_file: &File) -> io::Result<()> {
    Ok(())
}

/// Windows refuses a second writer with a sharing violation at open; macOS with [`io::ErrorKind::WouldBlock`].
pub fn held_by_another_writer(e: &io::Error) -> bool {
    const ERROR_SHARING_VIOLATION: i32 = 32;
    let sharing_violation = cfg!(windows) && e.raw_os_error() == Some(ERROR_SHARING_VIOLATION);
    sharing_violation || (cfg!(target_os = "macos") && e.kind() == io::ErrorKind::WouldBlock)
}
