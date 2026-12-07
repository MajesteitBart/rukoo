//! The master key and the bucket secret in `<data>/sync` (spec 2.3, 2.4).

use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

use crate::names::{hex, hmac_sha256};
use crate::protect::{self, Protector, MASTER_KEY_LABEL, MASTER_KEY_MAGIC, SECRET_LABEL, SECRET_MAGIC};
use crate::{SyncError, SyncErrorKind};

pub const MASTER_KEY_FILE: &str = "master-key.bin";
/// The key's id and dates, no secret: [`KeyFile`].
pub const KEY_FILE: &str = "key.json";
pub const SECRET_FILE: &str = "bucket-secret.bin";

/// Zeroized on drop; its Debug prints only the kid.
pub struct MasterKey([u8; 32]);

impl MasterKey {
    pub fn generate() -> Result<MasterKey, SyncError> {
        let mut key = MasterKey([0u8; 32]);
        random(&mut key.0)?;
        Ok(key)
    }

    pub fn from_bytes(bytes: [u8; 32]) -> MasterKey {
        MasterKey(bytes)
    }

    /// 16 hex characters: `hex(HMAC(MK, "rukoo-voice/kid/v1"))[0..16]`.
    pub fn kid(&self) -> String {
        hex(&self.kid_bytes())
    }

    pub(crate) fn kid_bytes(&self) -> [u8; 8] {
        let mac = Zeroizing::new(hmac_sha256(&self.0, &[b"rukoo-voice/kid/v1"]));
        mac[..8].try_into().expect("8 bytes")
    }

    /// `HMAC(MK, "rukoo-voice/names/v1")`.
    pub fn name_key(&self) -> [u8; 32] {
        hmac_sha256(&self.0, &[b"rukoo-voice/names/v1"])
    }

    /// `HMAC(MK, "rukoo-voice/wrap/v1")`. Callers keep it in a `Zeroizing`.
    pub fn wrap_key(&self) -> [u8; 32] {
        hmac_sha256(&self.0, &[b"rukoo-voice/wrap/v1"])
    }

    pub(crate) fn bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

impl Drop for MasterKey {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl fmt::Debug for MasterKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("MasterKey").field(&self.kid()).finish()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyFile {
    pub kid: String,
    pub created_at: u64,
    pub exported_at: Option<u64>,
}

pub struct KeyStore {
    dir: PathBuf,
    protector: Arc<dyn Protector>,
}

impl KeyStore {
    pub fn new(sync_dir: &Path, protector: Arc<dyn Protector>) -> KeyStore {
        KeyStore { dir: sync_dir.to_path_buf(), protector }
    }

    /// Ok(None) without a key. The key is written before `key.json`, so after a crash in between loading writes it
    /// again, dated like the key file and not exported, so Settings ask the user to save the key.
    pub fn load(&self) -> Result<Option<MasterKey>, SyncError> {
        let path = self.dir.join(MASTER_KEY_FILE);
        let read = protect::read_protected(&path, MASTER_KEY_MAGIC, MASTER_KEY_LABEL, self.protector.as_ref())?;
        let Some(plain) = read else { return Ok(None) };
        let mut key = MasterKey([0u8; 32]);
        if plain.len() != key.0.len() {
            return Err(SyncError::new(SyncErrorKind::Key, "The encryption key file on this computer is damaged."));
        }
        key.0.copy_from_slice(&plain);
        let kid = key.kid();
        if self.info().is_none_or(|info| info.kid != kid) {
            let modified = fs::metadata(&path).and_then(|m| m.modified()).ok();
            let created_at =
                modified.and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
            self.write_info(&KeyFile { kid, created_at, exported_at: None })?;
        }
        Ok(Some(key))
    }

    /// Makes and keeps a new key. Refused when this computer has a key file already, even one that can't be opened.
    pub fn create(&self, now: u64) -> Result<MasterKey, SyncError> {
        if self.dir.join(MASTER_KEY_FILE).exists() {
            return Err(SyncError::new(SyncErrorKind::Local, "This computer has an encryption key already."));
        }
        let key = MasterKey::generate()?;
        self.write_key(&key, now, None)?;
        Ok(key)
    }

    /// Uses `key` from now on, such as one from a recovery code; whoever typed the code has it saved (`exportedAt`).
    pub fn replace(&self, key: &MasterKey, now: u64) -> Result<(), SyncError> {
        self.write_key(key, now, Some(now))
    }

    pub fn info(&self) -> Option<KeyFile> {
        serde_json::from_slice(&fs::read(self.dir.join(KEY_FILE)).ok()?).ok()
    }

    pub fn mark_exported(&self, at: u64) -> Result<(), SyncError> {
        let mut info = self
            .info()
            .ok_or_else(|| SyncError::new(SyncErrorKind::Key, "This computer has no encryption key yet."))?;
        info.exported_at = Some(at);
        self.write_info(&info)
    }

    pub fn save_secret(&self, secret: &str) -> Result<(), SyncError> {
        if secret.is_empty() {
            return Err(SyncError::new(SyncErrorKind::NoSecret, "The secret access key is empty."));
        }
        let path = self.dir.join(SECRET_FILE);
        protect::write_protected(&path, SECRET_MAGIC, SECRET_LABEL, secret.as_bytes(), self.protector.as_ref())
    }

    /// A secret that can't be opened any more (another user, a password reset) is `NoSecret`: the user saves it again.
    pub fn secret(&self) -> Result<Option<Zeroizing<String>>, SyncError> {
        let path = self.dir.join(SECRET_FILE);
        let mut plain = match protect::read_protected(&path, SECRET_MAGIC, SECRET_LABEL, self.protector.as_ref()) {
            Ok(Some(plain)) => plain,
            Ok(None) => return Ok(None),
            Err(error) if error.kind == SyncErrorKind::Key => {
                return Err(SyncError::new(
                    SyncErrorKind::NoSecret,
                    "Voice can't open the saved secret on this computer. Save it again.",
                ))
            }
            Err(error) => return Err(error),
        };
        match String::from_utf8(std::mem::take(&mut *plain)) {
            Ok(text) => Ok(Some(Zeroizing::new(text))),
            Err(error) => {
                error.into_bytes().zeroize();
                Err(SyncError::new(SyncErrorKind::NoSecret, "The saved secret is damaged. Save it again."))
            }
        }
    }

    pub fn remove_secret(&self) -> Result<(), SyncError> {
        protect::remove_if_exists(&self.dir.join(SECRET_FILE)).map_err(|e| local("remove the saved secret", &e))
    }

    fn write_key(&self, key: &MasterKey, now: u64, exported_at: Option<u64>) -> Result<(), SyncError> {
        let path = self.dir.join(MASTER_KEY_FILE);
        protect::write_protected(&path, MASTER_KEY_MAGIC, MASTER_KEY_LABEL, key.bytes(), self.protector.as_ref())?;
        self.write_info(&KeyFile { kid: key.kid(), created_at: now, exported_at })
    }

    fn write_info(&self, info: &KeyFile) -> Result<(), SyncError> {
        let bytes = serde_json::to_vec(info).expect("KeyFile serializes");
        protect::write_atomic(&self.dir.join(KEY_FILE), &bytes).map_err(|e| local("save key.json", &e))
    }
}

pub(crate) fn random(buf: &mut [u8]) -> Result<(), SyncError> {
    getrandom::fill(buf)
        .map_err(|e| SyncError::new(SyncErrorKind::Local, format!("The system's random number source failed: {e}")))
}

pub(crate) fn local(what: &str, error: &io::Error) -> SyncError {
    SyncError::new(SyncErrorKind::Local, format!("Couldn't {what}: {error}"))
}
