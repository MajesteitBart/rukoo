//! Free space on the meeting folder's volume, and the errors a full disk reports.

use std::io;
use std::path::Path;

/// The error a write fails with on a full disk: `ERROR_DISK_FULL` (112) on Windows, `ENOSPC` on Unix. The
/// `write-fail` test switch uses it, so a test frame fails as a real one does.
pub fn test_disk_full_error() -> io::Error {
    #[cfg(windows)]
    let code = 112;
    #[cfg(unix)]
    let code = libc::ENOSPC;
    io::Error::from_raw_os_error(code)
}

#[cfg(windows)]
fn volume_free(path: &Path) -> Option<u64> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let mut available = 0u64;
    let dir = HSTRING::from(path.as_os_str());
    unsafe { GetDiskFreeSpaceExW(&dir, Some(&mut available), None, None) }.ok()?;
    Some(available)
}

/// `statvfs`: the bytes available to this user. `f_bavail` is in `f_frsize` blocks.
#[cfg(unix)]
fn volume_free(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;

    let dir = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: the call fills in the struct it is handed and the path is a valid C string.
    if unsafe { libc::statvfs(dir.as_ptr(), stats.as_mut_ptr()) } != 0 {
        return None;
    }
    // SAFETY: `statvfs` succeeded, so the struct is initialized.
    let stats = unsafe { stats.assume_init() };
    let block = if stats.f_frsize > 0 { stats.f_frsize } else { stats.f_bsize };
    Some((stats.f_bavail as u128 * block as u128).min(u128::from(u64::MAX)) as u64)
}

/// Whether a write failed because the disk is full: `ERROR_DISK_FULL`, `ERROR_HANDLE_DISK_FULL` on Windows;
/// `ENOSPC`, `EDQUOT` (the user or group quota is spent) on Unix.
pub fn is_disk_full(e: &io::Error) -> bool {
    #[cfg(windows)]
    let full = [112, 39];
    #[cfg(unix)]
    let full = [libc::ENOSPC, libc::EDQUOT];
    e.raw_os_error().is_some_and(|code| full.contains(&code))
}

/// The platform's free space and full-disk errors.
pub struct OsDisk;

impl crate::platform::Disk for OsDisk {
    /// With `test_file` (the `free-bytes-file` test switch) the number written in that file instead, so tests
    /// can step through the drop thresholds.
    fn free_bytes(&self, path: &Path, test_file: Option<&Path>) -> Option<u64> {
        if let Some(file) = test_file {
            return std::fs::read_to_string(file).ok()?.trim().parse().ok();
        }
        volume_free(path)
    }

    fn is_disk_full(&self, e: &io::Error) -> bool {
        is_disk_full(e)
    }
}
