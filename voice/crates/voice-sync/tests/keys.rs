//! The recovery code, the protectors and the key store.

use std::sync::Arc;

use voice_sync::keys::{KeyStore, MasterKey, KEY_FILE, MASTER_KEY_FILE, SECRET_FILE};
use voice_sync::protect::{self, Protector, TestProtector, MASTER_KEY_LABEL, MASTER_KEY_MAGIC, SECRET_LABEL};
use voice_sync::{recovery, SyncError, SyncErrorKind};

#[rustfmt::skip]
#[path = "../../../test-support/tempdir.rs"]
mod tempdir;
use tempdir::TempDir as Scratch;

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
}

#[test]
fn the_key_store_keeps_the_key_and_the_secret_protected() -> Result<(), SyncError> {
    let dir = Scratch::new("store");
    let store = KeyStore::new(dir.path(), Arc::new(TestProtector));
    let key = store.create(1_000)?;
    assert!(store.create(2_000).is_err(), "recreating a key would orphan previous uploads");
    store.mark_exported(1_500)?;
    store.save_secret("s3cr3t-value")?;

    let reopened = KeyStore::new(dir.path(), Arc::new(TestProtector));
    assert_eq!(reopened.load()?.unwrap().kid(), key.kid());
    assert_eq!(reopened.info().unwrap().exported_at, Some(1_500));
    assert_eq!(reopened.secret()?.unwrap().as_str(), "s3cr3t-value");
    let master = std::fs::read(dir.path().join(MASTER_KEY_FILE)).unwrap();
    let secret = std::fs::read(dir.path().join(SECRET_FILE)).unwrap();
    let metadata = std::fs::read(dir.path().join(KEY_FILE)).unwrap();
    assert!(master.starts_with(b"RKVK\x01") && !contains(&master, &raw_key(&key)));
    assert!(secret.starts_with(b"RKVS\x01") && !contains(&secret, b"s3cr3t-value"));
    for file in [&master, &secret, &metadata] {
        assert!(!contains(file, recovery::encode(&key).as_bytes()));
    }
    reopened.remove_secret()?;
    assert!(reopened.secret()?.is_none());
    Ok(())
}

#[test]
fn loading_restores_a_key_json_a_crash_left_out() -> Result<(), SyncError> {
    let dir = Scratch::new("heal");
    let store = KeyStore::new(dir.path(), Arc::new(TestProtector));
    let key = store.create(1_000)?;
    store.mark_exported(2_000)?;

    // A crash right after master-key.bin was written: no key.json.
    std::fs::remove_file(dir.path().join(KEY_FILE)).unwrap();
    assert!(store.info().is_none());
    assert_eq!(store.load()?.unwrap().kid(), key.kid());
    let info = store.info().unwrap();
    assert_eq!(info.kid, key.kid());
    assert_eq!(info.exported_at, None, "not saved until the user says so");
    assert!(info.created_at > 1_700_000_000_000);
    store.mark_exported(3_000)?;

    // A crash during replace: the new key, the old key.json.
    let other = MasterKey::generate()?;
    protect::write_protected(
        &dir.path().join(MASTER_KEY_FILE),
        MASTER_KEY_MAGIC,
        MASTER_KEY_LABEL,
        &raw_key(&other),
        &TestProtector,
    )?;
    assert_eq!(store.info().unwrap().kid, key.kid());
    assert_eq!(store.load()?.unwrap().kid(), other.kid());
    assert_eq!(store.info().unwrap().kid, other.kid());
    assert_eq!(store.info().unwrap().exported_at, None);
    Ok(())
}

fn raw_key(key: &MasterKey) -> Vec<u8> {
    let dir = Scratch::new("raw");
    let store = KeyStore::new(dir.path(), Arc::new(TestProtector));
    store.replace(key, 0).unwrap();
    let file = std::fs::read(dir.path().join(MASTER_KEY_FILE)).unwrap();
    TestProtector.unprotect(&file[5..], MASTER_KEY_LABEL).unwrap().to_vec()
}

#[cfg(windows)]
mod dpapi {
    use super::*;
    use voice_sync::protect::Dpapi;

    #[test]
    fn dpapi_refuses_the_wrong_label_and_a_changed_blob() -> Result<(), SyncError> {
        let blob = Dpapi.protect(b"a secret for dpapi", SECRET_LABEL)?;
        let error = Dpapi.unprotect(&blob, MASTER_KEY_LABEL).unwrap_err();
        assert_eq!(error.kind, SyncErrorKind::Key);
        let mut changed = blob.clone();
        let last = changed.len() - 1;
        changed[last] ^= 1;
        assert_eq!(Dpapi.unprotect(&changed, SECRET_LABEL).unwrap_err().kind, SyncErrorKind::Key);
        Ok(())
    }
}

/// Exercise keychain protection and denied access without touching the login keychain.
#[cfg(target_os = "macos")]
mod login {
    use super::*;
    use std::collections::BTreeMap;
    use std::sync::Mutex;
    use voice_sync::protect::keychain::{ItemStore, Keychain, StoreError, BLOB_MARKER};

    /// The login keychain's items in memory, shared with the keychains a test makes.
    #[derive(Clone, Default)]
    struct FakeStore {
        inner: Arc<Mutex<Inner>>,
    }

    #[derive(Default)]
    struct Inner {
        items: BTreeMap<String, Vec<u8>>,
        /// What every call answers instead, as a keychain does after Deny.
        denied: Option<StoreError>,
    }

    impl FakeStore {
        fn access<T>(&self, f: impl FnOnce(&mut BTreeMap<String, Vec<u8>>) -> Option<T>) -> Result<T, StoreError> {
            let mut store = self.inner.lock().unwrap();
            if let Some(error) = store.denied {
                return Err(error);
            }
            f(&mut store.items).ok_or(StoreError::Missing)
        }
    }

    impl ItemStore for FakeStore {
        fn get(&self, account: &str) -> Result<Vec<u8>, StoreError> {
            self.access(|items| items.get(account).cloned())
        }
        fn set(&self, account: &str, secret: &[u8]) -> Result<(), StoreError> {
            self.access(|items| {
                items.insert(account.into(), secret.to_vec());
                Some(())
            })
        }
        fn delete(&self, account: &str) -> Result<(), StoreError> {
            self.access(|items| items.remove(account).map(|_| ()))
        }
    }

    #[test]
    fn the_login_keychain_refuses_the_wrong_label_and_a_changed_blob() -> Result<(), SyncError> {
        let dir = Scratch::new("kc-refuse");
        let store = FakeStore::default();
        let p = Keychain::with_store(dir.path(), store.clone());
        let blob = p.protect(b"the bucket secret", SECRET_LABEL)?;
        let error = p.unprotect(&blob, MASTER_KEY_LABEL).unwrap_err();
        assert_eq!(error.kind, SyncErrorKind::Key);
        for at in [0, BLOB_MARKER.len(), BLOB_MARKER.len() + 12, blob.len() - 1] {
            let mut changed = blob.clone();
            changed[at] ^= 1;
            assert_eq!(p.unprotect(&changed, SECRET_LABEL).unwrap_err().kind, SyncErrorKind::Key, "byte {at}");
        }
        // Not a keychain blob, or too short to hold a nonce and a tag.
        assert!(p.unprotect(b"whatever", SECRET_LABEL).is_err());
        assert!(p.unprotect(&blob[..BLOB_MARKER.len() + 24 + 8], SECRET_LABEL).is_err());
        Ok(())
    }

    #[test]
    fn denied_access_is_a_key_denied_error() -> Result<(), SyncError> {
        let dir = Scratch::new("kc-denied");
        let store = FakeStore::default();
        let p = Keychain::with_store(dir.path(), store.clone());
        let blob = p.protect(b"the bucket secret", SECRET_LABEL)?;
        // errSecAuthFailed, as Deny in the access dialog leaves it.
        store.inner.lock().unwrap().denied = Some(StoreError::Denied(-25293));
        let error = p.unprotect(&blob, SECRET_LABEL).unwrap_err();
        assert_eq!(error.kind, SyncErrorKind::KeyDenied);
        assert_eq!(error.code(), "key_denied");
        assert!(error.kind.is_key());
        assert!(error.message.contains("-25293"), "{}", error.message);
        assert!(error.message.contains("didn't allow"), "{}", error.message);
        // A keychain that may not be asked at all fails a save the same way.
        let other = Scratch::new("kc-denied-new");
        let q = Keychain::with_store(other.path(), store.clone());
        let error = q.protect(b"a key", MASTER_KEY_LABEL).unwrap_err();
        assert_eq!(error.kind, SyncErrorKind::KeyDenied);
        assert!(!store.inner.lock().unwrap().items.contains_key(&q.account(MASTER_KEY_LABEL).unwrap()));
        // Allowing it again leaves what was there.
        store.inner.lock().unwrap().denied = None;
        assert_eq!(p.unprotect(&blob, SECRET_LABEL)?[..], b"the bucket secret"[..]);
        Ok(())
    }
}
