//! The bucket side of the by-hand check against a real S3 bucket (spec RUK-110 6.4 item 1), with Voice's own S3
//! client; `voice/scripts/bucket-check.mjs` runs it: `cargo run -p voice-sync --example bucket -- <command>`.
//!
//! `list` prints `{"objects": n, "bytes": n}` for the folder; `dump <folder>` writes every object's raw bytes to
//! `<folder>/<key>`, the layout check-encrypted.mjs reads; `empty` deletes every object in the folder; `probe` runs
//! Test connection's probe and prints `{"otherKeys": n}`; `multipart` uploads 20 MiB in parts of 8, 8 and 4 MiB,
//! checks them with ListParts, completes the upload, reads the object back, compares it and deletes it.
//!
//! The bucket comes from `RUKOO_VOICE_SYNC_TEST_ENDPOINT`, `_REGION`, `_BUCKET`, `_ACCESS_KEY_ID`,
//! `_SECRET_ACCESS_KEY`, the folder from `_PREFIX` (required, so a run never touches a whole bucket) and the URL style
//! from `_URL_STYLE`. None is ever printed: an error prints only its code, as voice-sync's messages name the host.

use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::json;
use sha2::{Digest, Sha256};
use voice_sync::s3::{Bucket, Listing};
use voice_sync::SyncConfig;

const PART: usize = 8 << 20;

fn var(name: &str) -> String {
    std::env::var(format!("RUKOO_VOICE_SYNC_TEST_{name}")).unwrap_or_default()
}

fn fail(what: &str, code: &str) -> ! {
    eprintln!("bucket: {what} failed ({code})");
    std::process::exit(1);
}

fn usage(message: &str) -> ! {
    eprintln!("bucket: {message}");
    std::process::exit(2);
}

fn list(bucket: &Bucket) -> Listing {
    bucket.list("", None).unwrap_or_else(|e| fail("listing", e.code()))
}

fn multipart(bucket: &Bucket) {
    let started = Instant::now();
    let mut seed = u64::from(std::process::id()) | 1 << 40;
    let key = format!("multipart-check/{seed:016x}");
    // Bytes nobody could mistake for media: an xorshift stream.
    let mut body = Vec::with_capacity(2 * PART + PART / 2);
    while body.len() < 2 * PART + PART / 2 {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        body.extend_from_slice(&seed.to_le_bytes());
    }
    body.truncate(2 * PART + PART / 2);
    let upload = bucket.create_multipart(&key).unwrap_or_else(|e| fail("starting a multipart upload", e.code()));
    let etags: Vec<String> = (body.chunks(PART).enumerate())
        .map(|(i, chunk)| {
            let number = u16::try_from(i + 1).expect("three parts");
            bucket.upload_part(&key, &upload, number, chunk).unwrap_or_else(|e| fail("uploading a part", e.code()))
        })
        .collect();
    let parts = bucket.list_parts(&key, &upload).unwrap_or_else(|e| fail("listing the parts", e.code()));
    let sizes: Vec<u64> = parts.iter().map(|p| p.size).collect();
    let listed_ok = parts.len() == etags.len()
        && parts.iter().zip(&etags).enumerate().all(|(i, (p, etag))| usize::from(p.number) == i + 1 && &p.etag == etag);
    bucket
        .complete_multipart(&key, &upload, &etags)
        .unwrap_or_else(|e| fail("finishing the multipart upload", e.code()));
    let back = bucket.get(&key, None).unwrap_or_else(|e| fail("reading the object back", e.code()));
    let same = Sha256::digest(&back) == Sha256::digest(&body);
    let size = bucket.head(&key).unwrap_or_else(|e| fail("checking the object", e.code()));
    bucket.delete(&key).unwrap_or_else(|e| fail("deleting the object", e.code()));
    println!(
        "{}",
        json!({
            "parts": etags.len(), "listedSizes": sizes, "listedMatch": listed_ok, "size": size, "same": same,
            "ms": started.elapsed().as_millis() as u64,
        })
    );
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let prefix = var("PREFIX");
    if prefix.trim().trim_matches('/').is_empty() {
        usage("set RUKOO_VOICE_SYNC_TEST_PREFIX to the run's own folder");
    }
    let cfg = SyncConfig::from_json(&json!({
        "service": "other",
        "endpoint": var("ENDPOINT"),
        "region": var("REGION"),
        "bucket": var("BUCKET"),
        "prefix": prefix,
        "accessKeyId": var("ACCESS_KEY_ID"),
        "urlStyle": var("URL_STYLE"),
    }))
    .unwrap_or_else(|e| fail("reading the bucket's settings", e.code()));
    let bucket = Bucket::new(&cfg, &var("SECRET_ACCESS_KEY"), Duration::from_secs(10), Duration::from_secs(120))
        .unwrap_or_else(|e| fail("connecting", e.code()));
    match args.first().map(String::as_str) {
        Some("list") => {
            let listing = list(&bucket);
            let bytes: u64 = listing.keys.iter().map(|(_, size)| size).sum();
            println!("{}", json!({ "objects": listing.keys.len(), "bytes": bytes }));
        }
        Some("dump") => {
            let Some(dir) = args.get(1) else { usage("dump needs a folder") };
            let listing = list(&bucket);
            let mut bytes = 0u64;
            for (key, _) in &listing.keys {
                // Keys are voice-sync's own `rkv1/<hex>/...`: no `..`, no drive.
                if key.split('/').any(|part| part.is_empty() || part == "." || part == ".." || part.contains(':')) {
                    fail("checking a key", "failed");
                }
                let body = bucket.get(key, None).unwrap_or_else(|e| fail("downloading", e.code()));
                let path = Path::new(dir).join(key);
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent).unwrap_or_else(|_| fail("writing", "local"));
                }
                std::fs::write(&path, &body).unwrap_or_else(|_| fail("writing", "local"));
                bytes += body.len() as u64;
            }
            println!("{}", json!({ "objects": listing.keys.len(), "bytes": bytes }));
        }
        Some("empty") => {
            let keys: Vec<String> = list(&bucket).keys.into_iter().map(|(key, _)| key).collect();
            let failed = bucket.delete_many(&keys).unwrap_or_else(|e| fail("deleting", e.code()));
            println!("{}", json!({ "deleted": keys.len() - failed.len(), "failed": failed.len() }));
        }
        Some("probe") => {
            let others = bucket.probe(None).unwrap_or_else(|e| fail("the probe", e.code()));
            println!("{}", json!({ "otherKeys": others }));
        }
        Some("multipart") => multipart(&bucket),
        _ => usage("list, dump <folder>, empty, probe or multipart"),
    }
}
