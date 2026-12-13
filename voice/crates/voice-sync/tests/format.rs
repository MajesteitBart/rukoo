//! The `RKV1` format and the object names against `voice/fixtures/sync-vectors.json`, which an
//! implementation independent of this crate produced, and against damage of every kind.

use std::io::Cursor;

use serde_json::Value;
use sha2::{Digest, Sha256};
use voice_sync::format::{self, cipher_len, Header, Sealer, CHUNK, HEADER_LEN, TAG};
use voice_sync::keys::MasterKey;
use voice_sync::names::{self, hex};
use voice_sync::SyncErrorKind;

const CIPHER_CHUNK: u64 = CHUNK + TAG;

fn vectors() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/sync-vectors.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("sync-vectors.json")).expect("valid JSON")
}

fn unhex(text: &str) -> Vec<u8> {
    assert!(text.len() % 2 == 0, "odd hex");
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex")).collect()
}

fn array<const N: usize>(text: &str) -> [u8; N] {
    unhex(text).try_into().expect("length")
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_else(|| panic!("{key} is text"))
}

fn plain(len: u64) -> Vec<u8> {
    (0..len).map(|i| (i % 251) as u8).collect()
}

fn master(v: &Value) -> MasterKey {
    MasterKey::from_bytes(array(text(v, "masterKey")))
}

fn seal_all(sealer: &Sealer, header: &Header, data: &[u8]) -> Vec<u8> {
    let total = cipher_len(data.len() as u64);
    sealer.read_cipher(header, &mut Cursor::new(data), 0, total as usize).expect("seal")
}

fn with_fixture_material(v: &Value, key: &MasterKey, object: &str, len: u64) -> (Header, Sealer) {
    let m = &v["material"];
    Sealer::with_material(
        key,
        object,
        len,
        array(text(m, "dek")),
        array(text(m, "prefix")),
        array(text(m, "wrapNonce")),
    )
}

/// The 200,000-byte vector object, sealed with the vectors' material.
fn sample() -> (MasterKey, String, Header, Sealer, Vec<u8>, Vec<u8>) {
    let v = vectors();
    let key = master(&v);
    let entry = v["objects"].as_array().unwrap().iter().find(|o| o["plainLen"] == 200_000).unwrap();
    let object = text(entry, "object").to_owned();
    let data = plain(200_000);
    let (header, sealer) = with_fixture_material(&v, &key, &object, data.len() as u64);
    let bytes = seal_all(&sealer, &header, &data);
    (key, object, header, sealer, data, bytes)
}

#[test]
fn derivations_match_the_vectors() {
    let v = vectors();
    let key = master(&v);
    assert_eq!(key.kid(), text(&v, "kid"));
    assert_eq!(hex(&key.name_key()), text(&v, "nameKey"));
    assert_eq!(hex(&key.wrap_key()), text(&v, "wrapKey"));
    assert_eq!(format!("{key:?}"), format!("MasterKey({:?})", text(&v, "kid")));

    let code = voice_sync::recovery::encode(&key);
    assert_eq!(code, text(&v, "recoveryCode"));
    assert_eq!(voice_sync::recovery::decode(&code).unwrap().kid(), key.kid());

    let name_key = key.name_key();
    let meeting = text(&v, "meeting");
    let m = names::meeting_hash(&name_key, meeting);
    assert_eq!(m, text(&v, "meetingHash"));
    assert_eq!(names::manifest_object(&key.kid(), &m), text(&v, "manifestObject"));
    for file in v["files"].as_array().unwrap() {
        assert_eq!(
            names::file_object(&key.kid(), &m, &name_key, meeting, text(file, "path"), text(file, "sha256")),
            text(file, "object")
        );
    }
    assert_eq!(names::index_object(&key.kid(), &name_key, text(&v, "writer")), text(&v, "indexObject"));
    assert_eq!(names::index_prefix(&key.kid()), text(&v, "indexPrefix"));
    for object in v["objects"].as_array().unwrap() {
        let data = plain(object["plainLen"].as_u64().unwrap());
        assert_eq!(names::sha256_hex(&data), text(object, "plainSha256"));
        assert_eq!(
            names::file_object(&key.kid(), &m, &name_key, meeting, text(object, "path"), text(object, "plainSha256")),
            text(object, "object")
        );
    }
}

#[test]
fn objects_match_the_vectors() {
    let v = vectors();
    let key = master(&v);
    let objects = v["objects"].as_array().unwrap();
    assert_eq!(objects.len(), 6);
    for entry in objects {
        let len = entry["plainLen"].as_u64().unwrap();
        let object = text(entry, "object");
        let data = plain(len);
        let (header, sealer) = with_fixture_material(&v, &key, object, len);
        assert_eq!(hex(&header.to_bytes()), text(entry, "header"), "{len}");
        assert_eq!(header.kid_hex(), key.kid());
        assert_eq!(header.plain_len(), len);

        let bytes = seal_all(&sealer, &header, &data);
        assert_eq!(bytes.len() as u64, entry["cipherLen"].as_u64().unwrap());
        assert_eq!(bytes.len() as u64, cipher_len(len));
        assert_eq!(hex(&Sha256::digest(&bytes)), text(entry, "cipherSha256"), "{len}");
        if len > CHUNK {
            let from = (HEADER_LEN + CIPHER_CHUNK - 2) as usize;
            let slice = sealer.read_cipher(&header, &mut Cursor::new(&data), from as u64, 5).unwrap();
            assert_eq!(slice, bytes[from..from + slice.len()]);
        }

        let parsed = Header::parse(&bytes).unwrap();
        assert_eq!(parsed, header);
        assert_eq!(Header::parse(&header.to_bytes()).unwrap(), header);
        assert_eq!(format::open_object(&key, object, &bytes).unwrap(), data);

        // A retry from the stored header encrypts to the same bytes.
        let again = Sealer::open(&key, object, &parsed).unwrap();
        assert_eq!(seal_all(&again, &parsed, &data), bytes);
    }
}

#[test]
fn a_flipped_byte_in_any_region_fails() {
    let (key, object, _, _, data, bytes) = sample();
    assert_eq!(format::open_object(&key, &object, &bytes).unwrap(), data);
    let last = bytes.len() - 1;
    for at in [0, 4, 5, 6, 10, 20, 30, 50, 80, 110, HEADER_LEN as usize + 1000, (HEADER_LEN + CHUNK) as usize + 3, last]
    {
        let mut damaged = bytes.clone();
        damaged[at] ^= 1;
        let expected = if at == 10 { SyncErrorKind::Key } else { SyncErrorKind::Crypto };
        assert_eq!(format::open_object(&key, &object, &damaged).unwrap_err().kind, expected, "byte {at}");
    }
    let renamed = object.replace("/o/", "/o/0");
    assert_eq!(format::open_object(&key, &renamed, &bytes).unwrap_err().kind, SyncErrorKind::Crypto);
    let other = MasterKey::from_bytes([9; 32]);
    assert_eq!(format::open_object(&other, &object, &bytes).unwrap_err().kind, SyncErrorKind::Key);
}

#[test]
fn reordered_truncated_and_extended_ciphertexts_are_rejected() {
    let (key, object, full_header, full_sealer, _, bytes) = sample();
    let chunk = CIPHER_CHUNK as usize;
    let start = HEADER_LEN as usize;
    let mut swapped = bytes.clone();
    swapped[start..start + 2 * chunk].rotate_left(chunk);
    assert!(format::open_object(&key, &object, &swapped).is_err());
    let last = start + 3 * chunk;
    assert!(format::open_object(&key, &object, &bytes[..last]).is_err());
    let mut long = bytes.clone();
    long.push(0);
    assert!(format::open_object(&key, &object, &long).is_err());

    // Even identical plaintext, keys and nonces cannot interchange a middle chunk and a final one.
    let len = 3 * CHUNK;
    let (short_header, short_sealer) = with_fixture_material(&vectors(), &key, &object, len);
    let short = seal_all(&short_sealer, &short_header, &plain(len));
    let third = last - chunk..last;
    assert!(short_sealer.open_chunk(&short_header, 2, &bytes[third.clone()]).is_err());
    assert!(full_sealer.open_chunk(&full_header, 2, &short[third.clone()]).is_err());
    assert_eq!(short_sealer.open_chunk(&short_header, 2, &short[third]).unwrap(), plain(len)[(2 * CHUNK) as usize..]);
}

#[test]
fn new_objects_get_fresh_material() {
    let key = MasterKey::generate().unwrap();
    let data = plain(70_000);
    let (h1, s1) = Sealer::new(&key, "rkv1/a", data.len() as u64).unwrap();
    let (h2, s2) = Sealer::new(&key, "rkv1/a", data.len() as u64).unwrap();
    assert_ne!(h1.to_bytes(), h2.to_bytes());
    assert_eq!(h1.to_bytes()[..24], h2.to_bytes()[..24]);
    let b1 = seal_all(&s1, &h1, &data);
    let b2 = seal_all(&s2, &h2, &data);
    assert_ne!(b1[HEADER_LEN as usize..], b2[HEADER_LEN as usize..]);
    assert_eq!(format::open_object(&key, "rkv1/a", &b1).unwrap(), data);
    assert_eq!(format::open_object(&key, "rkv1/a", &b2).unwrap(), data);
}
