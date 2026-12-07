//! What can go wrong while syncing, and the codes Settings shows for it.

use std::fmt;

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncErrorKind {
    Endpoint,
    Network,
    Timeout,
    Auth,
    Bucket,
    Permission,
    Clock,
    Throttled,
    Server,
    NoSuchUpload,
    NotFound,
    NoSecret,
    Off,
    Key,
    /// The system wouldn't let Voice open its key now (Deny in macOS's keychain dialog); allowing Voice opens it again.
    KeyDenied,
    KeyInUse,
    NotInBucket,
    Crypto,
    Local,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SyncError {
    pub kind: SyncErrorKind,
    /// English, for logs and Error details. Never holds the secret or a signed URL.
    pub message: String,
}

impl SyncError {
    pub fn new(kind: SyncErrorKind, message: impl Into<String>) -> SyncError {
        SyncError { kind, message: message.into() }
    }

    /// The code Settings maps to text. A timeout counts as `network`: either way the endpoint didn't answer.
    pub fn code(&self) -> &'static str {
        use SyncErrorKind::*;
        match self.kind {
            Endpoint => "endpoint",
            Network | Timeout => "network",
            Auth => "auth",
            Bucket => "bucket",
            Clock => "clock",
            Permission => "permission",
            NoSecret => "no_secret",
            Key => "key",
            KeyDenied => "key_denied",
            KeyInUse => "key_in_use",
            Off => "off",
            Throttled | Server | NoSuchUpload | NotFound | NotInBucket | Crypto | Local => "failed",
        }
    }

    /// Whether waiting and trying again can help.
    pub fn transient(&self) -> bool {
        use SyncErrorKind::*;
        matches!(self.kind, Network | Timeout | Throttled | Server)
    }
}

impl SyncErrorKind {
    /// Voice can't open its key or the bucket secret here, unreadable, missing or refused: uploads stop (`key` state).
    pub fn is_key(self) -> bool {
        matches!(self, SyncErrorKind::Key | SyncErrorKind::KeyDenied)
    }
}

impl fmt::Display for SyncError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for SyncError {}
