//! The discovery file, where Rukoo finds Voice's port and token.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::{fmt, thread, time::Duration};

use serde_json::Value;

/// How often a rename blocked by another process (a virus scanner, Rukoo reading the old file)
/// is tried, and the pause between tries.
const RENAME_ATTEMPTS: u32 = 10;
const RENAME_PAUSE: Duration = Duration::from_millis(20);

/// A discovery file this Voice wrote. Dropping it removes the file.
pub struct Discovery {
    path: PathBuf,
    token: String,
}

impl Discovery {
    /// Writes `file` to `path`, readable only by the current user. It is written under a temporary
    /// name and renamed into place, so Rukoo never reads half of it. On Windows its access list
    /// grants only the current user and doesn't inherit from the folder; elsewhere it has mode
    /// 0600, and missing folders are made with 0700.
    pub fn write(path: &Path, file: &voice_protocol::Discovery) -> io::Result<Discovery> {
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "the discovery path has no file name"))?;
        let folder = match path.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => parent,
            _ => Path::new("."),
        };
        private::create_dir_all(folder)?;
        let mut json = serde_json::to_vec_pretty(file)?;
        json.push(b'\n');
        let temporary = folder.join(format!(".{}.{}.tmp", name.to_string_lossy(), std::process::id()));
        let written = write_then_rename(&temporary, path, &json);
        if written.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        written?;
        Ok(Discovery { path: path.to_owned(), token: file.token.clone() })
    }
}

impl Drop for Discovery {
    fn drop(&mut self) {
        // Another Voice sharing this path (two development copies paired through
        // RUKOO_VOICE_BRIDGE) may have replaced the file since. That file is the other Voice's.
        let file = fs::read_to_string(&self.path).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
        if file.is_some_and(|file| file["token"].as_str() == Some(self.token.as_str())) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

impl fmt::Debug for Discovery {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Discovery").field("path", &self.path).finish_non_exhaustive()
    }
}

fn write_then_rename(temporary: &Path, path: &Path, json: &[u8]) -> io::Result<()> {
    // A leftover from a crashed start would keep its old access list, so start from nothing.
    fs::remove_file(temporary).or_else(|e| if e.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(e) })?;
    let mut file = private::create_new(temporary)?;
    file.write_all(json)?;
    file.sync_all()?;
    drop(file);
    for _ in 1..RENAME_ATTEMPTS {
        match fs::rename(temporary, path) {
            Err(e) if is_transient(&e) => thread::sleep(RENAME_PAUSE),
            result => return result,
        }
    }
    fs::rename(temporary, path)
}

fn is_transient(e: &io::Error) -> bool {
    // ERROR_SHARING_VIOLATION and ERROR_LOCK_VIOLATION: someone has the old file open.
    cfg!(windows) && (e.kind() == io::ErrorKind::PermissionDenied || matches!(e.raw_os_error(), Some(32 | 33)))
}

#[cfg(unix)]
mod private {
    use std::fs::{self, DirBuilder, File, OpenOptions};
    use std::io;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
    use std::path::Path;

    /// Creates the missing folders with mode 0700. Folders that exist keep their mode: with
    /// RUKOO_VOICE_BRIDGE the file can sit in a folder Voice doesn't own.
    pub fn create_dir_all(folder: &Path) -> io::Result<()> {
        DirBuilder::new().recursive(true).mode(0o700).create(folder)
    }

    pub fn create_new(path: &Path) -> io::Result<File> {
        let file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
        // The umask can only take bits away; set the mode exactly anyway.
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        Ok(file)
    }
}

#[cfg(windows)]
mod private {
    use std::fs::{self, File};
    use std::io;
    use std::os::windows::io::{FromRawHandle, RawHandle};
    use std::path::Path;

    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, LocalFree, GENERIC_WRITE, HANDLE, HLOCAL};
    use windows::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows::Win32::Security::{
        GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    };
    use windows::Win32::Storage::FileSystem::{CreateFileW, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    /// The folder lives in the user's profile and keeps the access list it inherits; the file
    /// itself carries the restriction.
    pub fn create_dir_all(folder: &Path) -> io::Result<()> {
        fs::create_dir_all(folder)
    }

    /// Creates `path`, which must not exist, with an access list that grants only the current
    /// user. The list is set as the file is created, so the token is never readable by others.
    pub fn create_new(path: &Path) -> io::Result<File> {
        let sid = current_user_sid()?;
        // "D:P" is a DACL protected from inheritance; its one entry gives the user full access.
        let sddl = HSTRING::from(format!("D:P(A;;FA;;;{sid})"));
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(&sddl, SDDL_REVISION_1, &mut descriptor, None) }?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: false.into(),
        };
        let name = HSTRING::from(path);
        let created = unsafe {
            CreateFileW(
                &name,
                GENERIC_WRITE.0,
                FILE_SHARE_NONE,
                Some(&attributes),
                CREATE_NEW,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
        };
        unsafe { LocalFree(Some(HLOCAL(descriptor.0))) };
        let handle = created?;
        // The handle is ours alone from here on; File closes it.
        Ok(unsafe { File::from_raw_handle(handle.0 as RawHandle) })
    }

    /// The SID of the user this process runs as, such as `S-1-5-21-…-1001`.
    fn current_user_sid() -> io::Result<String> {
        let mut token = HANDLE::default();
        unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }?;
        let sid = token_user_sid(token);
        let _ = unsafe { CloseHandle(token) };
        sid
    }

    fn token_user_sid(token: HANDLE) -> io::Result<String> {
        let mut size = 0u32;
        // This call only reports the size; it fails with ERROR_INSUFFICIENT_BUFFER.
        let _ = unsafe { GetTokenInformation(token, TokenUser, None, 0, &mut size) };
        // u64 keeps the buffer aligned for TOKEN_USER and the SID that follows it.
        let mut buffer = vec![0u64; (size as usize).div_ceil(8).max(1)];
        unsafe { GetTokenInformation(token, TokenUser, Some(buffer.as_mut_ptr().cast()), size, &mut size) }?;
        let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
        let mut text = PWSTR::null();
        unsafe { ConvertSidToStringSidW(user.User.Sid, &mut text) }?;
        let converted = unsafe { text.to_string() };
        unsafe { LocalFree(Some(HLOCAL(text.0.cast()))) };
        converted.map_err(io::Error::other)
    }
}
