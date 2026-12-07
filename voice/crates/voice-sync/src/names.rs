//! Opaque object names in the bucket (spec 2.4), without the user's `<prefix>`. Every derivation is a plain
//! `HMAC-SHA256` of a UTF-8 label, with `\0` as one zero byte, not HKDF; `voice/fixtures/sync-vectors.json` pins them.

use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};

pub const ROOT: &str = "rkv1/";
pub const PROBE_PREFIX: &str = "rkv1/probe/";

/// `M`: `hex(HMAC(nameKey, "meeting\0" + meetingId))[0..32]`.
pub fn meeting_hash(name_key: &[u8; 32], meeting: &str) -> String {
    hex(&hmac_sha256(name_key, &[b"meeting\0", meeting.as_bytes()])[..16])
}

/// `rkv1/<kid>/m/<M>/o/<F>`, `F = hex(HMAC(nameKey, "file\0" + meetingId + "\0" + path + "\0" + sha256hex))[0..32]`.
pub fn file_object(kid: &str, mhash: &str, name_key: &[u8; 32], meeting: &str, path: &str, sha256_hex: &str) -> String {
    let mac =
        hmac_sha256(name_key, &[b"file\0", meeting.as_bytes(), b"\0", path.as_bytes(), b"\0", sha256_hex.as_bytes()]);
    format!("{ROOT}{kid}/m/{mhash}/o/{}", hex(&mac[..16]))
}

/// `rkv1/<kid>/m/<M>/manifest`.
pub fn manifest_object(kid: &str, mhash: &str) -> String {
    format!("{ROOT}{kid}/m/{mhash}/manifest")
}

/// `rkv1/<kid>/index/<W>`.
pub fn index_object(kid: &str, name_key: &[u8; 32], writer: &str) -> String {
    format!("{}{}", index_prefix(kid), writer_hash(name_key, writer))
}

/// `W`, a data folder's name in the bucket: `hex(HMAC(nameKey, "writer\0" + writerId))[0..32]`.
pub fn writer_hash(name_key: &[u8; 32], writer: &str) -> String {
    hex(&hmac_sha256(name_key, &[b"writer\0", writer.as_bytes()])[..16])
}

/// `rkv1/<kid>/m/<M>/r/<W>`: what Rukoo owns of the meeting as data folder `W` last uploaded it. In no manifest, so
/// an older Voice's restore never sees it; each data folder writes its own and reads the others' (crate::pull).
pub fn data_object(kid: &str, mhash: &str, writer_hash: &str) -> String {
    format!("{ROOT}{kid}/m/{mhash}/r/{writer_hash}")
}

/// `rkv1/<kid>/index/`.
pub fn index_prefix(kid: &str) -> String {
    format!("{ROOT}{kid}/index/")
}

/// Lowercase hex.
pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    bytes.iter().flat_map(|&b| [DIGITS[usize::from(b >> 4)] as char, DIGITS[usize::from(b & 15)] as char]).collect()
}

/// Lowercase hex of the SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// `HMAC-SHA256(key, parts concatenated)`.
pub(crate) fn hmac_sha256(key: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(key).expect("HMAC takes a key of any length");
    for part in parts {
        mac.update(part);
    }
    mac.finalize().into_bytes().into()
}
