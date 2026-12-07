//! Bytes only this user can read: the master key and the bucket secret (spec 2.3, D4).
//!
//! A protected file is the 4-byte magic, a version byte `1`, then the protector's blob, written to a temporary name
//! and renamed. Windows protects the blob with DPAPI, macOS with a wrapping key in the login keychain (`keychain.rs`).

use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::keys::local;
use crate::{SyncError, SyncErrorKind};

/// macOS: the login keychain's wrapping key per label and data folder.
#[cfg(target_os = "macos")]
pub mod keychain;

pub const MASTER_KEY_MAGIC: &[u8; 4] = b"RKVK";
pub const SECRET_MAGIC: &[u8; 4] = b"RKVS";
/// DPAPI entropy, and the keychain's account and associated data.
pub const MASTER_KEY_LABEL: &str = "rukoo-voice/master-key/v1";
pub const SECRET_LABEL: &str = "rukoo-voice/bucket-secret/v1";
const FILE_VERSION: u8 = 1;

/// Keeps bytes readable only by this user. `unprotect` fails with `Key`, or `KeyDenied` for refused keychain access. A
/// call may wait for the keychain dialog: callers never hold a lock anything else waits for.
pub trait Protector: Send + Sync {
    fn protect(&self, plain: &[u8], label: &str) -> Result<Vec<u8>, SyncError>;
    fn unprotect(&self, blob: &[u8], label: &str) -> Result<Zeroizing<Vec<u8>>, SyncError>;
}

/// CryptProtectData / CryptUnprotectData (windows-0.62.2 Security/Cryptography/mod.rs:1659,1872) with
/// CRYPTPROTECT_UI_FORBIDDEN (:8271), the label as entropy, and LocalFree on the output (Win32/Foundation/mod.rs:38).
/// CryptUnprotectData's output is zeroed before LocalFree, which frees without clearing; the copy is Zeroizing.
#[cfg(windows)]
pub struct Dpapi;

#[cfg(windows)]
impl Protector for Dpapi {
    fn protect(&self, plain: &[u8], label: &str) -> Result<Vec<u8>, SyncError> {
        use windows::core::PCWSTR;
        use windows::Win32::Security::Cryptography::{CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
        let input = dpapi::blob(plain)?;
        let entropy = dpapi::blob(label.as_bytes())?;
        let mut out = CRYPT_INTEGER_BLOB::default();
        // SAFETY: `input` and `entropy` point into slices that outlive the call; DPAPI only reads them. On success
        // `out` holds a LocalAlloc'd buffer that `dpapi::take` copies and frees.
        unsafe {
            CryptProtectData(&input, PCWSTR::null(), Some(&entropy), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        }
        .map_err(|e| SyncError::new(SyncErrorKind::Local, format!("Windows couldn't protect the data: {e}")))?;
        // SAFETY: `out` came from a successful CryptProtectData.
        Ok(unsafe { dpapi::take(&mut out, false) }.to_vec())
    }

    fn unprotect(&self, blob: &[u8], label: &str) -> Result<Zeroizing<Vec<u8>>, SyncError> {
        use windows::Win32::Security::Cryptography::{
            CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        };
        let input = dpapi::blob(blob)?;
        let entropy = dpapi::blob(label.as_bytes())?;
        let mut out = CRYPT_INTEGER_BLOB::default();
        // SAFETY: as in `protect`.
        unsafe { CryptUnprotectData(&input, None, Some(&entropy), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out) }
            .map_err(|e| {
                SyncError::new(SyncErrorKind::Key, format!("Windows can't open the protected data for this user: {e}"))
            })?;
        // SAFETY: `out` came from a successful CryptUnprotectData.
        Ok(unsafe { dpapi::take(&mut out, true) })
    }
}

#[cfg(windows)]
mod dpapi {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB;
    use zeroize::{Zeroize, Zeroizing};

    use crate::{SyncError, SyncErrorKind};

    /// A blob that points at `bytes`; DPAPI never writes through it.
    pub(super) fn blob(bytes: &[u8]) -> Result<CRYPT_INTEGER_BLOB, SyncError> {
        let len =
            u32::try_from(bytes.len()).map_err(|_| SyncError::new(SyncErrorKind::Local, "The data is too large."))?;
        Ok(CRYPT_INTEGER_BLOB { cbData: len, pbData: bytes.as_ptr().cast_mut() })
    }

    /// Copies DPAPI's output, zeroes the original when `wipe`, and frees it.
    ///
    /// # Safety
    /// `out` must hold a buffer DPAPI allocated with LocalAlloc, or be empty.
    pub(super) unsafe fn take(out: &mut CRYPT_INTEGER_BLOB, wipe: bool) -> Zeroizing<Vec<u8>> {
        if out.pbData.is_null() {
            return Zeroizing::new(Vec::new());
        }
        // SAFETY: DPAPI wrote `cbData` bytes at `pbData`.
        let data = unsafe { std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize) };
        let copy = Zeroizing::new(data.to_vec());
        if wipe {
            data.zeroize();
        }
        // SAFETY: the buffer came from LocalAlloc and isn't used after this.
        unsafe {
            LocalFree(Some(HLOCAL(out.pbData.cast())));
        }
        out.pbData = std::ptr::null_mut();
        out.cbData = 0;
        copy
    }
}

/// For tests and the fake engine on every platform: XORs with a stream derived from the label. The blob is `TPRT`,
/// the XORed bytes, and 8 bytes of a SHA-256 over the label and the plain bytes, so the wrong label or a changed blob
/// is refused like DPAPI refuses them. It hides nothing from anyone who reads this file.
pub struct TestProtector;

const TEST_MARKER: &[u8; 4] = b"TPRT";
const TEST_TAG: usize = 8;

impl TestProtector {
    fn xor(data: &mut [u8], label: &str) {
        for (block, chunk) in data.chunks_mut(32).enumerate() {
            let mut hash = Sha256::new();
            hash.update(b"rukoo-voice/test-protector/stream\0");
            hash.update(label.as_bytes());
            hash.update((block as u64).to_be_bytes());
            for (byte, mask) in chunk.iter_mut().zip(hash.finalize().iter()) {
                *byte ^= mask;
            }
        }
    }

    fn tag(plain: &[u8], label: &str) -> [u8; TEST_TAG] {
        let mut hash = Sha256::new();
        hash.update(b"rukoo-voice/test-protector/tag\0");
        hash.update(label.as_bytes());
        hash.update([0u8]);
        hash.update(plain);
        hash.finalize()[..TEST_TAG].try_into().expect("8 bytes")
    }
}

impl Protector for TestProtector {
    fn protect(&self, plain: &[u8], label: &str) -> Result<Vec<u8>, SyncError> {
        let mut blob = [TEST_MARKER, plain].concat();
        TestProtector::xor(&mut blob[TEST_MARKER.len()..], label);
        blob.extend_from_slice(&TestProtector::tag(plain, label));
        Ok(blob)
    }

    fn unprotect(&self, blob: &[u8], label: &str) -> Result<Zeroizing<Vec<u8>>, SyncError> {
        let refused = || SyncError::new(SyncErrorKind::Key, "The test protector can't open this blob.");
        if blob.len() < TEST_MARKER.len() + TEST_TAG || !blob.starts_with(TEST_MARKER) {
            return Err(refused());
        }
        let (body, tag) = blob[TEST_MARKER.len()..].split_at(blob.len() - TEST_MARKER.len() - TEST_TAG);
        let mut plain = Zeroizing::new(body.to_vec());
        TestProtector::xor(&mut plain, label);
        if TestProtector::tag(&plain, label) != tag {
            return Err(refused());
        }
        Ok(plain)
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
struct Unsupported;

#[cfg(not(any(windows, target_os = "macos")))]
impl Protector for Unsupported {
    fn protect(&self, _plain: &[u8], _label: &str) -> Result<Vec<u8>, SyncError> {
        Err(SyncError::new(SyncErrorKind::Local, "Bucket sync needs Windows."))
    }

    fn unprotect(&self, _blob: &[u8], _label: &str) -> Result<Zeroizing<Vec<u8>>, SyncError> {
        Err(SyncError::new(SyncErrorKind::Key, "Bucket sync needs Windows."))
    }
}

/// Dpapi on Windows, the login keychain on macOS (tied to `data_dir`, so a development copy and the real Voice never
/// share a wrapping key), and elsewhere a protector that refuses ("Bucket sync needs Windows.").
pub fn system(data_dir: &Path) -> Arc<dyn Protector> {
    #[cfg(windows)]
    {
        let _ = data_dir;
        Arc::new(Dpapi)
    }
    #[cfg(target_os = "macos")]
    {
        keychain::system(data_dir)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = data_dir;
        Arc::new(Unsupported)
    }
}

/// `RKVK` / `RKVS` files (2.3): another magic or version, or a blob the protector can't open, is `Key`.
pub fn read_protected(
    path: &Path,
    magic: &[u8; 4],
    label: &str,
    p: &dyn Protector,
) -> Result<Option<Zeroizing<Vec<u8>>>, SyncError> {
    let Some(bytes) = read_if_exists(path).map_err(|e| local(&format!("read {}", file_name(path)), &e))? else {
        return Ok(None);
    };
    if bytes.len() <= magic.len() || &bytes[..magic.len()] != magic {
        return Err(SyncError::new(SyncErrorKind::Key, format!("{} isn't a protected Voice file.", file_name(path))));
    }
    if bytes[magic.len()] != FILE_VERSION {
        return Err(SyncError::new(SyncErrorKind::Key, format!("{} was written by a newer Voice.", file_name(path))));
    }
    p.unprotect(&bytes[magic.len() + 1..], label).map(Some)
}

pub fn write_protected(
    path: &Path,
    magic: &[u8; 4],
    label: &str,
    plain: &[u8],
    p: &dyn Protector,
) -> Result<(), SyncError> {
    let bytes = [magic.as_slice(), &[FILE_VERSION], &p.protect(plain, label)?].concat();
    write_atomic(path, &bytes).map_err(|e| local(&format!("save {}", file_name(path)), &e))
}

/// Replaces `path` so a crash leaves the old file or the new one: a temporary file, flushed, then renamed over it.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(dir)?;
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let count = COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp = dir.join(format!(".{}-{}-{nanos}-{count}.tmp", file_name(path), std::process::id()));
    let result = (|| {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

pub(crate) fn read_if_exists(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        read => read.map(Some),
    }
}

pub(crate) fn remove_if_exists(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| path.display().to_string())
}
