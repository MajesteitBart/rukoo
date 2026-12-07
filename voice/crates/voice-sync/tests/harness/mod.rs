//! The on-disk recording and bucket used by the multipart recovery tests.

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use voice_protocol::MeetingId;
use voice_s3_fake::FakeS3;
use voice_sync::keys::{KeyStore, MasterKey};
use voice_sync::protect::TestProtector;
use voice_sync::{
    names, BucketRetention, BucketSync, ScreenFile, ScreenFileKind, ScreenFiles, Service, SyncConfig, SyncOptions,
    SyncTiming, UrlStyle, SYNC_DIR,
};

pub const BUCKET: &str = "test";
pub const ACCESS_KEY: &str = "test";
pub const SECRET: &str = "test-secret";
pub const PREFIX: &str = "voice";

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

#[rustfmt::skip]
#[path = "../../../../test-support/tempdir.rs"]
pub mod tempdir;

/// Fast clocks for tests: scans every 50 ms, backoff from 20 ms, the index 50 ms after a manifest.
pub fn timing() -> SyncTiming {
    SyncTiming {
        scan_live: Duration::from_millis(50),
        scan_all: Duration::from_millis(300),
        live_rate: 1 << 40,
        backoff_min: Duration::from_millis(20),
        backoff_max: Duration::from_millis(200),
        blocked: Duration::from_secs(15 * 60),
        manifest_live: Duration::from_millis(100),
        index_debounce: Duration::from_millis(50),
        prune_every: Duration::from_secs(3600),
        connect_timeout: Duration::from_secs(2),
        request_timeout: Duration::from_secs(20),
        part_size: 8 << 20,
        single_max: 16 << 20,
        pull_every: Duration::from_millis(200),
        cache_gb: 1_000,
    }
}

pub fn fake() -> FakeS3 {
    FakeS3::start(BUCKET, ACCESS_KEY, None).unwrap()
}

pub fn config(endpoint: &str) -> SyncConfig {
    SyncConfig {
        service: Service::Other,
        endpoint: endpoint.to_owned(),
        region: "us-east-1".into(),
        bucket: BUCKET.into(),
        prefix: PREFIX.into(),
        access_key_id: ACCESS_KEY.into(),
        url_style: UrlStyle::Path,
        retention: BucketRetention::Keep,
    }
}

pub fn start_sync(data: &Path, endpoint: &str) -> BucketSync {
    fs::create_dir_all(data.join("meetings")).unwrap();
    let sync = BucketSync::open(SyncOptions {
        data_dir: data.to_owned(),
        meetings_dir: data.join("meetings"),
        protector: Arc::new(TestProtector),
        screen: Arc::new(TestScreen),
        now: Arc::new(now_ms),
        reserve: Arc::new(|_| true),
        timing: timing(),
        on_change: Arc::new(|| {}),
    })
    .unwrap();
    sync.save_secret(SECRET).unwrap();
    sync.configure(Some(config(endpoint)));
    sync
}

pub fn key_of(data: &Path) -> MasterKey {
    KeyStore::new(&data.join(SYNC_DIR), Arc::new(TestProtector)).load().unwrap().expect("a key")
}

/// Whether the last manifest PUT was followed by an index PUT.
pub fn index_after_last_manifest(fake: &FakeS3) -> bool {
    let log = fake.log();
    let put = |l: &&voice_s3_fake::Logged| l.op == voice_s3_fake::Op::Put && l.status == 200;
    let last_manifest = log.iter().rposition(|l| put(&l) && l.key.ends_with("/manifest"));
    let last_index = log.iter().rposition(|l| put(&l) && l.key.contains("/index/"));
    matches!((last_manifest, last_index), (Some(m), Some(i)) if i > m)
}

pub fn wait_for(timeout: Duration, mut f: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + timeout;
    loop {
        if f() {
            return true;
        }
        if Instant::now() > end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

pub fn unprefixed(key: &str) -> &str {
    key.strip_prefix(&format!("{PREFIX}/")).unwrap_or(key).trim_start_matches('/')
}

pub fn has_object(fake: &FakeS3, object: &str) -> bool {
    fake.log().iter().any(|l| unprefixed(&l.key) == object && l.op == voice_s3_fake::Op::Complete && l.status == 200)
}

pub fn file_object(key: &MasterKey, meeting: &str, path: &str, bytes: &[u8]) -> String {
    let name_key = key.name_key();
    let mhash = names::meeting_hash(&name_key, meeting);
    names::file_object(&key.kid(), &mhash, &name_key, meeting, path, &names::sha256_hex(bytes))
}

pub const VIDEO: &str = "screen/video/000001.mp4";

pub fn video_meeting(data: &Path, len: usize) -> (String, Vec<u8>) {
    let created = now_ms() - 600_000;
    let id = MeetingId::with_suffix(created, 1).into_string();
    let dir = data.join("meetings").join(&id);
    fs::create_dir_all(dir.join("screen/video")).unwrap();
    let meeting = serde_json::json!({
        "id": id, "title": "Video", "createdAt": created, "tracks": ["mic", "call"],
        "sources": {"mic": "default-input", "call": "default-output"}, "screen": "off",
        "startedBy": "voice", "context": null, "retention": "keep", "version": 1
    });
    let session = serde_json::json!({"kind":"session","t":0,"wall":created,"session":1,"pid":1,"resumed":false,"version":1,"recorder":"0.1.0"});
    let stop = serde_json::json!({"kind":"stop","t":1000,"wall":created+1000,"reason":"user"});
    fs::write(dir.join("meeting.json"), meeting.to_string()).unwrap();
    fs::write(dir.join("timeline.jsonl"), format!("{session}\n{stop}\n")).unwrap();
    let video = mp4(len);
    fs::write(dir.join(VIDEO), &video).unwrap();
    fs::write(dir.join(format!("{VIDEO}.closed")), []).unwrap();
    (id, video)
}

/// Exposes the video once the simulated recorder closes it.
pub struct TestScreen;

impl ScreenFiles for TestScreen {
    fn list(&self, meeting_dir: &Path, _stopped: bool) -> std::io::Result<Vec<ScreenFile>> {
        let path = VIDEO;
        Ok(if meeting_dir.join(path).is_file() {
            vec![ScreenFile {
                path: path.into(),
                kind: ScreenFileKind::Video,
                closed: meeting_dir.join(format!("{path}.closed")).is_file(),
            }]
        } else {
            Vec::new()
        })
    }
}

pub fn mp4(len: usize) -> Vec<u8> {
    let mut v = Vec::new();
    v.extend(24u32.to_be_bytes());
    v.extend(b"ftypisom");
    v.extend(0x200u32.to_be_bytes());
    v.extend(b"isomiso2");
    v.extend(8u32.to_be_bytes());
    v.extend(b"moov");
    v.extend(((len + 8) as u32).to_be_bytes());
    v.extend(b"mdat");
    v.extend((0..len).map(|i| (i as u32).wrapping_mul(2_654_435_761).to_le_bytes()[1]));
    v
}
