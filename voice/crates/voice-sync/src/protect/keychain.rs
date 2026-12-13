//! The macOS Keychain protector (spec 2.3, D4): a wrapping key per label and data folder in the login keychain, and
//! the secret sealed with XChaCha20-Poly1305 under it.
//!
//! The item holds 32 random bytes. Its service is `nl.bvdm.rukoo.voice` and its account `<label>:<hash>`, `<hash>`
//! the first 16 hex characters of `SHA-256("rukoo-voice/keychain/account/v1\0" || canonical data folder path)`, so a
//! development copy and the real Voice never share a wrapping key and Keychain Access shows which file each item
//! opens. The canonical path is read on first use, while the key files are read or written in that folder; one that
//! can't be reached is a key error instead of a second account. A deleted item makes Voice report a key error.
//!
//! The blob after the file's magic and version byte is `KCK1`, a random 24-byte nonce, then the sealed secret with
//! the label as associated data; a blob from another protector fails the tag check, a key error.
//!
//! macOS ties an item's access to the signature of the program that made it, so after an update it asks once per
//! item (the master key's, then the bucket secret's); Always Allow ends each. Deny is [`StoreError::Denied`], a
//! `KeyDenied` error that Settings show with Try again. A read waits as long as the dialog is open, so the sync worker
//! reads items on its own thread, outside its `busy` lock, while `sync.state` is `unlocking`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use super::{Protector, SECRET_LABEL};
use crate::keys::random;
use crate::names::hex;
use crate::{SyncError, SyncErrorKind};

const SERVICE: &str = "nl.bvdm.rukoo.voice";
pub const BLOB_MARKER: &[u8; 4] = b"KCK1";
const HASH_DOMAIN: &[u8] = b"rukoo-voice/keychain/account/v1\0";
/// Hex characters of the folder hash in an account: 64 bits, enough to keep folders apart.
const HASH_CHARS: usize = 16;
const NONCE_LEN: usize = 24;
const KEY_LEN: usize = 32;
const TAG_LEN: usize = 16;
// SecBase.h, which security-framework-sys doesn't re-export.
const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
/// The user said no, or the keychain refused what the item's access control allows.
const ERR_SEC_AUTH_FAILED: i32 = -25293;
/// The user dismissed the access dialog.
const ERR_SEC_USER_CANCELED: i32 = -128;
/// Nobody could answer a dialog, such as a locked keychain in a session without a desktop.
const ERR_SEC_INTERACTION_NOT_ALLOWED: i32 = -25308;
/// The Mac is in dark wake (Power Nap), where no dialog can show.
const ERR_SEC_IN_DARK_WAKE: i32 = -25320;
const DAMAGED: &str = "The login keychain item that opens Voice's encryption key file is damaged.";
const RECOVER: &str = "Import the key from its recovery code, or save the bucket secret again.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StoreError {
    Missing,
    /// The user denied access, dismissed the dialog, or macOS couldn't ask now; the item is still there. The OSStatus.
    Denied(i32),
    Other(i32),
}

/// Where the wrapping keys live: the login keychain, or a fake in tests.
pub trait ItemStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Vec<u8>, StoreError>;
    fn set(&self, account: &str, secret: &[u8]) -> Result<(), StoreError>;
    fn delete(&self, account: &str) -> Result<(), StoreError>;
}

/// The login keychain's generic passwords (security-framework 3.7.0 `passwords.rs`:33,42,84).
pub struct LoginKeychain {
    service: String,
}

impl ItemStore for LoginKeychain {
    fn get(&self, account: &str) -> Result<Vec<u8>, StoreError> {
        security_framework::passwords::get_generic_password(&self.service, account).map_err(store_error)
    }

    fn set(&self, account: &str, secret: &[u8]) -> Result<(), StoreError> {
        security_framework::passwords::set_generic_password(&self.service, account, secret).map_err(store_error)
    }

    fn delete(&self, account: &str) -> Result<(), StoreError> {
        security_framework::passwords::delete_generic_password(&self.service, account).map_err(store_error)
    }
}

fn store_error(error: security_framework::base::Error) -> StoreError {
    match error.code() {
        ERR_SEC_ITEM_NOT_FOUND => StoreError::Missing,
        code @ (ERR_SEC_AUTH_FAILED
        | ERR_SEC_USER_CANCELED
        | ERR_SEC_INTERACTION_NOT_ALLOWED
        | ERR_SEC_IN_DARK_WAKE) => StoreError::Denied(code),
        code => StoreError::Other(code),
    }
}

/// The macOS protector: [`LoginKeychain`] on a real data folder, a fake store in tests.
pub struct Keychain<S: ItemStore = LoginKeychain> {
    data_dir: PathBuf,
    /// Its hash, the second half of every account, read on first use so the folder exists then.
    folder: OnceLock<String>,
    store: S,
}

impl Keychain<LoginKeychain> {
    pub fn new(data_dir: &Path) -> Keychain<LoginKeychain> {
        Keychain::with_store(data_dir, LoginKeychain { service: SERVICE.to_owned() })
    }
}

impl<S: ItemStore> Keychain<S> {
    pub fn with_store(data_dir: &Path, store: S) -> Keychain<S> {
        Keychain { data_dir: data_dir.to_path_buf(), folder: OnceLock::new(), store }
    }

    pub fn account(&self, label: &str) -> Result<String, SyncError> {
        Ok(format!("{label}:{}", self.folder()?))
    }

    /// The data folder's hash, computed once. A folder Voice can't canonicalize is a `Key` error that names it: hashing
    /// the raw path would make a second account and leave the items the key files need out of reach.
    fn folder(&self) -> Result<&str, SyncError> {
        if let Some(folder) = self.folder.get() {
            return Ok(folder);
        }
        let canonical = fs::canonicalize(&self.data_dir).map_err(|e| {
            let message =
                format!("Voice can't reach its data folder to open its sync keys: {}: {e}", self.data_dir.display());
            SyncError::new(SyncErrorKind::Key, message)
        })?;
        let mut hash = Sha256::new();
        hash.update(HASH_DOMAIN);
        hash.update(canonical.as_os_str().as_encoded_bytes());
        let folder = hex(&hash.finalize()[..HASH_CHARS / 2]);
        Ok(self.folder.get_or_init(|| folder))
    }

    fn wrapping_key(&self, label: &str, create: bool) -> Result<Zeroizing<[u8; KEY_LEN]>, SyncError> {
        let account = self.account(label)?;
        let bytes = match self.store.get(&account) {
            Ok(bytes) => Zeroizing::new(bytes),
            Err(StoreError::Missing) if create => {
                let mut key = Zeroizing::new([0u8; KEY_LEN]);
                random(&mut *key)?;
                self.store.set(&account, &*key).map_err(|e| store_failed("save", label, &account, e))?;
                return Ok(key);
            }
            Err(StoreError::Missing) => {
                let message =
                    format!("Voice can't find the login keychain item that opens its encryption key file. {RECOVER}");
                return Err(SyncError::new(SyncErrorKind::Key, message));
            }
            Err(e) => return Err(store_failed("read", label, &account, e)),
        };
        if bytes.len() != KEY_LEN {
            return Err(SyncError::new(SyncErrorKind::Key, format!("{DAMAGED} {RECOVER}")));
        }
        let mut key = Zeroizing::new([0u8; KEY_LEN]);
        key.copy_from_slice(&bytes);
        Ok(key)
    }
}

/// A refusal is `KeyDenied`, so Settings ask the user to allow Voice instead of to enter the key again.
fn store_failed(what: &str, label: &str, account: &str, error: StoreError) -> SyncError {
    let item = if label == SECRET_LABEL { "the key that protects its bucket secret" } else { "its encryption key" };
    let (kind, message) = match error {
        StoreError::Denied(code) => (
            SyncErrorKind::KeyDenied,
            format!(
                "macOS didn't allow Voice to {what} {item} in the login keychain (error {code}). Choose Try again in Settings > Storage, then Always Allow when macOS asks."
            ),
        ),
        StoreError::Other(code) => {
            (SyncErrorKind::Key, format!("The login keychain couldn't {what} {item} (error {code}). Try again."))
        }
        StoreError::Missing => (
            SyncErrorKind::Key,
            format!("Voice can't find the login keychain item that holds its encryption key. {RECOVER}"),
        ),
    };
    log::warn!("sync: {message} (account {account})");
    SyncError::new(kind, message)
}

impl<S: ItemStore> Protector for Keychain<S> {
    fn protect(&self, plain: &[u8], label: &str) -> Result<Vec<u8>, SyncError> {
        let key = self.wrapping_key(label, true)?;
        let cipher =
            XChaCha20Poly1305::new_from_slice(&*key).map_err(|_| SyncError::new(SyncErrorKind::Key, DAMAGED))?;
        let mut nonce = [0u8; NONCE_LEN];
        random(&mut nonce)?;
        let sealed =
            cipher.encrypt(&XNonce::from(nonce), Payload { msg: plain, aad: label.as_bytes() }).map_err(|_| {
                SyncError::new(SyncErrorKind::Key, "Voice couldn't seal the data with its login keychain key.")
            })?;
        Ok([BLOB_MARKER.as_slice(), &nonce, &sealed].concat())
    }

    fn unprotect(&self, blob: &[u8], label: &str) -> Result<Zeroizing<Vec<u8>>, SyncError> {
        let refused = || {
            SyncError::new(
                SyncErrorKind::Key,
                "Voice can't open this file with the key in the login keychain. The file or the key was changed.",
            )
        };
        if blob.len() < BLOB_MARKER.len() + NONCE_LEN + TAG_LEN || !blob.starts_with(BLOB_MARKER) {
            return Err(refused());
        }
        let key = self.wrapping_key(label, false)?;
        let cipher = XChaCha20Poly1305::new_from_slice(&*key).map_err(|_| refused())?;
        let (nonce, sealed) = blob[BLOB_MARKER.len()..].split_at(NONCE_LEN);
        let nonce: [u8; NONCE_LEN] = nonce.try_into().expect("24 bytes");
        let plain = cipher
            .decrypt(&XNonce::from(nonce), Payload { msg: sealed, aad: label.as_bytes() })
            .map_err(|_| refused())?;
        Ok(Zeroizing::new(plain))
    }
}

pub fn system(data_dir: &Path) -> Arc<dyn Protector> {
    Arc::new(Keychain::new(data_dir))
}
