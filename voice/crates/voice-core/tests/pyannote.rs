//! Cloud uploads are checked for consent immediately before sending to loopback storage.

mod support;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::{self};
use std::time::Duration;

use serde_json::json;
use support::{FakeServer, Reply, TempDir};
use voice_core::providers::{wav_bytes, ErrorKind, ProviderError};
use voice_core::speakers::pyannote::{BatchDiarizer, BatchStage, BeforeUpload, PyannoteBatch, PyannoteConfig};

const KEY: &str = "pa-test-key-0123456789";
const SIGNATURE: &str = "sig-secret-abcdef123456";
const WAIT: Duration = Duration::from_secs(5);

fn config(endpoint: &str, model: &str) -> PyannoteConfig {
    let mut cfg = PyannoteConfig::new(KEY, endpoint, model).unwrap();
    cfg.timeout = WAIT;
    cfg
}

fn pcm(len: usize, seed: i32) -> Vec<i16> {
    (0..len).map(|i| ((i as i32 * seed) % 65_536 - 32_768) as i16).collect()
}

/// A WAV of a few seconds in a temp folder, and its bytes.
fn wav_file(dir: &TempDir) -> (std::path::PathBuf, Vec<u8>) {
    let path = dir.join("Call track.wav");
    let bytes = wav_bytes(&pcm(16_000 * 3, 7), 16_000);
    std::fs::write(&path, &bytes).unwrap();
    (path, bytes)
}

/// The check a job asks before it sends anything: allowed while `allowed` holds, else the refusal
/// Voice's Settings give when the agreement is taken back.
fn agreement(allowed: &Arc<AtomicBool>) -> BeforeUpload {
    let allowed = Arc::clone(allowed);
    Arc::new(move || {
        if allowed.load(Ordering::SeqCst) {
            Ok(())
        } else {
            Err(ProviderError::config("Allow uploading the recordings you diarize to pyannoteAI first."))
        }
    })
}

fn storage() -> FakeServer {
    FakeServer::always(Reply::text(200, ""))
}

/// The user takes the agreement back, or chooses another provider or host, while Voice waits for
/// `POST /media/input`: once the address comes back, the job asks again and the storage never
/// hears from Voice.
#[test]
fn an_agreement_taken_back_while_the_upload_address_comes_keeps_the_audio_here() {
    let dir = TempDir::new("pyannote-revoked-in-flight");
    let (wav, _) = wav_file(&dir);
    let storage = storage();
    let upload = storage.url(&format!("/storage/rukoo.wav?X-Amz-Signature={SIGNATURE}&X-Amz-Date=20261204"));
    let (arrived, asked) = mpsc::channel::<()>();
    let (release, go) = mpsc::channel::<()>();
    let (arrived, go) = (Mutex::new(arrived), Mutex::new(go));
    let api = FakeServer::start(move |request| match request.path() {
        "/v1/media/input" => {
            arrived.lock().unwrap().send(()).unwrap();
            go.lock().unwrap().recv_timeout(WAIT).unwrap();
            Reply::json(200, json!({ "url": upload }))
        }
        "/v1/diarize" => Reply::json(200, json!({ "jobId": "job-1", "status": "created" })),
        // Should the audio go out after all, the job ends at once and the test fails quickly.
        _ => Reply::json(200, json!({ "status": "failed" })),
    });
    let allowed = Arc::new(AtomicBool::new(true));
    let batch = PyannoteBatch::new(config(&api.url("/v1"), ""))
        .with_poll_interval(Duration::from_millis(5))
        .with_max_wait(Duration::from_secs(2))
        .with_before_upload(agreement(&allowed));
    let job = thread::spawn(move || {
        let mut stages = Vec::new();
        let result = batch.diarize_wav(&wav, &AtomicBool::new(false), &mut |s| stages.push(s));
        (result, stages)
    });
    asked.recv_timeout(WAIT).expect("the job asks for an address");
    allowed.store(false, Ordering::SeqCst);
    release.send(()).unwrap();
    let (result, stages) = job.join().unwrap();
    assert_eq!(
        result.unwrap_err(),
        ProviderError::config("Allow uploading the recordings you diarize to pyannoteAI first.")
    );
    assert_eq!(stages, vec![BatchStage::Uploading]);
    assert!(storage.requests().is_empty(), "the storage got {:?}", storage.requests());
    let paths: Vec<String> = api.requests().iter().map(|r| r.path().to_string()).collect();
    assert_eq!(paths, ["/v1/media/input"], "no job without the audio");

    // Taken back before the job starts: nothing goes out at all.
    let api = FakeServer::always(Reply::json(500, json!({})));
    let (wav, _) = wav_file(&dir);
    let batch = PyannoteBatch::new(config(&api.url("/v1"), "")).with_before_upload(agreement(&allowed));
    let error = batch.diarize_wav(&wav, &AtomicBool::new(false), &mut |_| {}).unwrap_err();
    assert_eq!(error.kind, ErrorKind::Config);
    assert!(api.requests().is_empty());
}
