//! pyannoteAI's client against loopback fakes: an HTTP server that plays the API and the upload
//! storage, and a WebSocket server that plays the live endpoint. No real key and no provider is
//! ever contacted.

mod support;

use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use support::{closed_port, FakeServer, Recorded, Reply, TempDir};
use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::http::StatusCode;
use tungstenite::protocol::frame::coding::CloseCode;
use tungstenite::protocol::CloseFrame;
use tungstenite::{Message, WebSocket};
use voice_core::providers::{wav_bytes, ErrorKind, ProviderError};
use voice_core::speakers::pyannote::{
    BatchDiarizer, BatchStage, BeforeUpload, LiveCloudDiarizer, LiveCloudStream, LiveDiarEvent,
    PyannoteBatch, PyannoteConfig, PyannoteLive, RawTurn, LIVE_CHUNK_SAMPLES, STOPPED_MESSAGE,
};

const KEY: &str = "pa-test-key-0123456789";
const SIGNATURE: &str = "sig-secret-abcdef123456";
const TOKEN: &str = "live-token-0987654321";
const WAIT: Duration = Duration::from_secs(5);

fn config(endpoint: &str, model: &str) -> PyannoteConfig {
    let mut cfg = PyannoteConfig::new(KEY, endpoint, model).unwrap();
    cfg.timeout = WAIT;
    cfg
}

/// Neither the key, nor the upload signature, nor the live token, in the message or in Debug.
fn assert_no_secret(error: &ProviderError) {
    let text = format!("{} {error:?}", error.message);
    for secret in [KEY, SIGNATURE, TOKEN] {
        assert!(!text.contains(secret), "{text}");
    }
}

fn pcm(len: usize, seed: i32) -> Vec<i16> {
    (0..len)
        .map(|i| ((i as i32 * seed) % 65_536 - 32_768) as i16)
        .collect()
}

/// A WAV of a few seconds in a temp folder, and its bytes.
fn wav_file(dir: &TempDir) -> (std::path::PathBuf, Vec<u8>) {
    let path = dir.join("Call track.wav");
    let bytes = wav_bytes(&pcm(16_000 * 3, 7), 16_000);
    std::fs::write(&path, &bytes).unwrap();
    (path, bytes)
}

fn turn(speaker: &str, start_s: f64, end_s: f64) -> RawTurn {
    RawTurn {
        speaker: speaker.into(),
        start_s,
        end_s,
    }
}

fn auth(request: &Recorded) -> Option<&str> {
    request.header("authorization")
}

/// How the fake API and its storage answer a post-meeting job.
#[derive(Clone)]
struct Job {
    /// The upload address `media/input` hands out; None means one on this fake, signed.
    upload: Option<String>,
    upload_status: u16,
    /// One answer per poll; the last repeats. `None` never answers, to test a timeout.
    polls: Vec<Option<Value>>,
    /// Statuses the first polls get instead, one each, before `polls` begin.
    refusals: Vec<u16>,
}

impl Job {
    fn polls(polls: Vec<Value>) -> Job {
        Job {
            upload: None,
            upload_status: 200,
            polls: polls.into_iter().map(Some).collect(),
            refusals: Vec::new(),
        }
    }
}

fn job_fake(job: Job) -> FakeServer {
    let polled = AtomicUsize::new(0);
    FakeServer::start(
        move |request| match (request.method.as_str(), request.path()) {
            ("POST", "/v1/media/input") => {
                let host = request.header("host").unwrap_or_default();
                let upload = job.upload.clone().unwrap_or_else(|| {
                format!(
                    "http://{host}/storage/rukoo.wav?X-Amz-Signature={SIGNATURE}&X-Amz-Date=20261204"
                )
            });
                Reply::json(200, json!({ "url": upload }))
            }
            ("PUT", "/storage/rukoo.wav") => Reply::text(
                job.upload_status,
                &format!("<Error><SignatureProvided>{SIGNATURE}</SignatureProvided></Error>"),
            ),
            ("POST", "/v1/diarize") => {
                Reply::json(200, json!({ "jobId": "job-1", "status": "created" }))
            }
            ("GET", "/v1/jobs/job-1") => {
                let n = polled.fetch_add(1, Ordering::SeqCst);
                if let Some(&status) = job.refusals.get(n) {
                    return Reply::json(status, json!({ "message": format!("Busy {KEY}") }));
                }
                let n = n - job.refusals.len();
                match &job.polls[n.min(job.polls.len() - 1)] {
                    Some(answer) => Reply::json(200, json!({ "jobId": "job-1" }).merge(answer)),
                    None => Reply::hang(),
                }
            }
            _ => Reply::json(404, json!({ "message": "Not found" })),
        },
    )
}

/// `{"a": 1}.merge({"b": 2})` is `{"a": 1, "b": 2}`.
trait Merge {
    fn merge(self, other: &Value) -> Value;
}

impl Merge for Value {
    fn merge(mut self, other: &Value) -> Value {
        if let (Some(map), Some(more)) = (self.as_object_mut(), other.as_object()) {
            for (key, value) in more {
                map.insert(key.clone(), value.clone());
            }
        }
        self
    }
}

fn succeeded(output: Value) -> Value {
    json!({ "status": "succeeded", "output": output })
}

/// Runs a job against `server` and returns its result and the stages it reported.
fn diarize(
    server: &FakeServer,
    model: &str,
    wav: &std::path::Path,
) -> (Result<Vec<RawTurn>, ProviderError>, Vec<BatchStage>) {
    let batch = PyannoteBatch::new(config(&server.url("/v1"), model))
        .with_poll_interval(Duration::from_millis(5));
    let stop = AtomicBool::new(false);
    let mut stages = Vec::new();
    let result = batch.diarize_wav(wav, &stop, &mut |stage| stages.push(stage));
    (result, stages)
}

#[test]
fn test_connection_maps_pyannotes_answers() {
    let server = FakeServer::always(Reply::json(200, json!({ "status": "OK" })));
    config(&server.url("/v1"), "").test_connection().unwrap();
    let request = server.only_request();
    assert_eq!(
        (request.method.as_str(), request.path()),
        ("GET", "/v1/test")
    );
    assert_eq!(auth(&request), Some(format!("Bearer {KEY}").as_str()));

    for status in [401, 403] {
        let server = FakeServer::always(Reply::json(
            status,
            json!({ "message": format!("Invalid API key {KEY}") }),
        ));
        let error = config(&server.url("/v1"), "")
            .test_connection()
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::Auth, "{status}");
        assert_no_secret(&error);
        assert!(error.message.contains("<redacted>"), "{error:?}");
    }

    let server = FakeServer::always(Reply::json(402, json!({ "message": "Payment required" })));
    let error = config(&server.url("/v1"), "")
        .test_connection()
        .unwrap_err();
    assert_eq!(
        error,
        ProviderError::provider("pyannoteAI subscription or credits required.")
    );

    let server = FakeServer::always(Reply::json(429, json!({ "message": "Too many requests" })));
    let error = config(&server.url("/v1"), "")
        .test_connection()
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Provider);
    assert!(error.message.contains("limiting requests"), "{error:?}");

    let server = FakeServer::always(Reply::json(500, json!({ "message": "Broken" })));
    let error = config(&server.url("/v1"), "")
        .test_connection()
        .unwrap_err();
    assert_eq!(error, ProviderError::provider("API error 500: Broken"));

    let endpoint = format!("http://127.0.0.1:{}/v1", closed_port());
    let error = config(&endpoint, "").test_connection().unwrap_err();
    assert_eq!(error.kind, ErrorKind::Network);
}

#[test]
fn a_job_uploads_without_the_key_then_diarizes_and_polls() {
    let dir = TempDir::new("pyannote-batch");
    let (wav, bytes) = wav_file(&dir);
    let server = job_fake(Job::polls(vec![
        json!({ "status": "pending" }),
        json!({ "status": "running" }),
        json!({ "status": "running" }),
        succeeded(json!({
            "diarization": [
                { "speaker": "SPEAKER_00", "start": 0.2, "end": 1.9 },
                { "speaker": "SPEAKER_01", "start": 1.5, "end": 2.8 }
            ],
            "exclusiveDiarization": [
                { "speaker": "SPEAKER_00", "start": 0.2, "end": 1.5 },
                { "speaker": "SPEAKER_01", "start": 1.5, "end": 2.8 }
            ]
        })),
    ]));
    let (result, stages) = diarize(&server, "precision-3", &wav);
    assert_eq!(
        result.unwrap(),
        vec![turn("SPEAKER_00", 0.2, 1.5), turn("SPEAKER_01", 1.5, 2.8)]
    );
    assert_eq!(
        stages,
        vec![
            BatchStage::Uploading,
            BatchStage::Queued,
            BatchStage::Running
        ]
    );

    let requests = server.requests();
    let bearer = format!("Bearer {KEY}");
    let input = &requests[0];
    assert_eq!(
        (input.method.as_str(), input.path()),
        ("POST", "/v1/media/input")
    );
    assert_eq!(auth(input), Some(bearer.as_str()));
    assert_eq!(input.header("content-type"), Some("application/json"));
    let media = input.json()["url"].as_str().unwrap().to_string();
    let key = media
        .strip_prefix("media://rukoo-call-track-")
        .and_then(|key| key.strip_suffix(".wav"))
        .unwrap_or_else(|| panic!("{media}"));
    assert!(
        key.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'),
        "{media}"
    );

    // The upload goes to the presigned address alone, with its length and without the key.
    let upload = &requests[1];
    assert_eq!(upload.method, "PUT");
    assert_eq!(
        upload.target,
        format!("/storage/rukoo.wav?X-Amz-Signature={SIGNATURE}&X-Amz-Date=20261204")
    );
    assert_eq!(auth(upload), None);
    assert_eq!(
        upload.header("content-length"),
        Some(bytes.len().to_string().as_str())
    );
    assert_eq!(upload.header("transfer-encoding"), None);
    assert_eq!(
        upload.header("content-type"),
        Some("application/octet-stream")
    );
    assert_eq!(upload.body, bytes);

    let job = &requests[2];
    assert_eq!((job.method.as_str(), job.path()), ("POST", "/v1/diarize"));
    assert_eq!(auth(job), Some(bearer.as_str()));
    assert_eq!(
        job.json(),
        json!({ "url": media, "model": "precision-3", "exclusive": true })
    );

    let polls = &requests[3..];
    assert_eq!(polls.len(), 4);
    for poll in polls {
        assert_eq!(
            (poll.method.as_str(), poll.path()),
            ("GET", "/v1/jobs/job-1")
        );
        assert_eq!(auth(poll), Some(bearer.as_str()));
    }
}

#[test]
fn only_the_precision_models_ask_for_exclusive_turns() {
    let dir = TempDir::new("pyannote-models");
    let (wav, _) = wav_file(&dir);
    let output = json!({
        "diarization": [{ "speaker": "SPEAKER_00", "start": 0.0, "end": 2.0 }],
        "exclusiveDiarization": []
    });
    for (model, exclusive) in [
        ("precision-3", Some(true)),
        ("precision-2", Some(true)),
        ("community-1", None),
    ] {
        let server = job_fake(Job::polls(vec![succeeded(output.clone())]));
        let batch = PyannoteBatch::new(config(&server.url("/v1"), model));
        assert_eq!(batch.model(), model);
        let (result, _) = diarize(&server, model, &wav);
        // An empty exclusive list falls back to the ordinary turns.
        assert_eq!(result.unwrap(), vec![turn("SPEAKER_00", 0.0, 2.0)]);
        let body = server.requests()[2].json();
        assert_eq!(body["model"], model);
        assert_eq!(
            body.get("exclusive").and_then(Value::as_bool),
            exclusive,
            "{body}"
        );
    }

    // Without exclusive turns at all, the ordinary ones.
    let server = job_fake(Job::polls(vec![succeeded(json!({
        "diarization": [{ "speaker": "SPEAKER_01", "start": 1.0, "end": 1.5 }]
    }))]));
    let (result, _) = diarize(&server, "precision-3", &wav);
    assert_eq!(result.unwrap(), vec![turn("SPEAKER_01", 1.0, 1.5)]);
}

#[test]
fn a_failed_or_canceled_job_says_why() {
    let dir = TempDir::new("pyannote-failed");
    let (wav, _) = wav_file(&dir);
    let server = job_fake(Job::polls(vec![
        json!({ "status": "running" }),
        json!({ "status": "failed", "output": { "error": "The audio file is too short." } }),
    ]));
    let (result, stages) = diarize(&server, "precision-3", &wav);
    assert_eq!(
        result.unwrap_err(),
        ProviderError::provider(
            "pyannoteAI couldn't diarize the audio: The audio file is too short."
        )
    );
    assert_eq!(stages, vec![BatchStage::Uploading, BatchStage::Running]);

    let server = job_fake(Job::polls(vec![json!({ "status": "canceled" })]));
    let (result, _) = diarize(&server, "precision-3", &wav);
    assert_eq!(
        result.unwrap_err(),
        ProviderError::provider("pyannoteAI canceled the diarization.")
    );
}

#[test]
fn stop_ends_a_job_between_steps_and_polls() {
    let dir = TempDir::new("pyannote-stop");
    let (wav, _) = wav_file(&dir);

    // Set before the start: nothing is sent at all.
    let server = job_fake(Job::polls(vec![json!({ "status": "running" })]));
    let batch = PyannoteBatch::new(config(&server.url("/v1"), ""));
    let stop = AtomicBool::new(true);
    let error = batch.diarize_wav(&wav, &stop, &mut |_| {}).unwrap_err();
    assert_eq!(error, ProviderError::provider(STOPPED_MESSAGE));
    assert!(server.requests().is_empty());

    // Set while the job runs: the polls stop.
    let server = job_fake(Job::polls(vec![json!({ "status": "running" })]));
    let batch = PyannoteBatch::new(config(&server.url("/v1"), ""))
        .with_poll_interval(Duration::from_secs(10));
    let stop = AtomicBool::new(false);
    let started = Instant::now();
    let error = batch
        .diarize_wav(&wav, &stop, &mut |stage| {
            if stage == BatchStage::Running {
                stop.store(true, Ordering::SeqCst);
            }
        })
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Provider);
    assert_eq!(error.message, STOPPED_MESSAGE);
    assert!(started.elapsed() < WAIT, "{:?}", started.elapsed());
    assert_eq!(server.requests().len(), 4, "one poll, then the stop");
}

#[test]
fn a_job_that_takes_too_long_times_out() {
    let dir = TempDir::new("pyannote-max-wait");
    let (wav, _) = wav_file(&dir);
    let server = job_fake(Job::polls(vec![json!({ "status": "running" })]));
    let batch = PyannoteBatch::new(config(&server.url("/v1"), ""))
        .with_poll_interval(Duration::from_millis(5))
        .with_max_wait(Duration::from_millis(100));
    let error = batch
        .diarize_wav(&wav, &AtomicBool::new(false), &mut |_| {})
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Timeout);
    assert!(
        error.message.starts_with("pyannoteAI didn't finish"),
        "{error:?}"
    );
}

#[test]
fn a_poll_that_times_out_is_tried_again() {
    let dir = TempDir::new("pyannote-retry");
    let (wav, _) = wav_file(&dir);
    let mut job = Job::polls(vec![]);
    job.polls = vec![
        None,
        Some(succeeded(json!({
            "diarization": [{ "speaker": "SPEAKER_00", "start": 0.0, "end": 1.0 }]
        }))),
    ];
    let server = job_fake(job);
    let mut cfg = config(&server.url("/v1"), "");
    cfg.timeout = Duration::from_millis(400);
    let batch = PyannoteBatch::new(cfg).with_poll_interval(Duration::from_millis(5));
    let turns = batch
        .diarize_wav(&wav, &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    assert_eq!(turns, vec![turn("SPEAKER_00", 0.0, 1.0)]);
}

#[test]
fn a_poll_refused_for_a_moment_is_tried_again() {
    let dir = TempDir::new("pyannote-busy");
    let (wav, _) = wav_file(&dir);
    // A gateway that can't reach the API and a rate limit: the job still runs, so Voice asks
    // again instead of uploading the audio once more.
    let mut job = Job::polls(vec![
        json!({ "status": "running" }),
        succeeded(json!({
            "diarization": [{ "speaker": "SPEAKER_00", "start": 0.0, "end": 1.0 }]
        })),
    ]);
    job.refusals = vec![503, 429, 502];
    let server = job_fake(job);
    let (result, stages) = diarize(&server, "", &wav);
    assert_eq!(result.unwrap(), vec![turn("SPEAKER_00", 0.0, 1.0)]);
    assert_eq!(stages, vec![BatchStage::Uploading, BatchStage::Running]);
    let polls = server
        .requests()
        .iter()
        .filter(|r| r.path() == "/v1/jobs/job-1")
        .count();
    assert_eq!(polls, 5);
    let puts = server
        .requests()
        .iter()
        .filter(|r| r.method == "PUT")
        .count();
    assert_eq!(puts, 1, "uploaded once");

    // One that keeps refusing gives up in the end, without the key in its message.
    let mut job = Job::polls(vec![json!({ "status": "running" })]);
    job.refusals = vec![503; 20];
    let server = job_fake(job);
    let (result, _) = diarize(&server, "", &wav);
    let error = result.unwrap_err();
    assert_eq!(error.kind, ErrorKind::Network, "{error:?}");
    assert_no_secret(&error);
    let polls = server
        .requests()
        .iter()
        .filter(|r| r.path() == "/v1/jobs/job-1")
        .count();
    assert_eq!(polls, 6, "five failures ridden out, the sixth ends it");

    // A refusal that asking again won't change ends the job at once.
    let mut job = Job::polls(vec![json!({ "status": "running" })]);
    job.refusals = vec![404];
    let server = job_fake(job);
    let (result, _) = diarize(&server, "", &wav);
    assert_eq!(result.unwrap_err().kind, ErrorKind::Provider);
}

#[test]
fn upload_failures_never_show_the_signed_address() {
    let dir = TempDir::new("pyannote-upload");
    let (wav, _) = wav_file(&dir);

    // The storage refuses, quoting the signature: the error leaves its answer out.
    let mut job = Job::polls(vec![json!({ "status": "running" })]);
    job.upload_status = 403;
    let server = job_fake(job);
    let (result, _) = diarize(&server, "", &wav);
    let error = result.unwrap_err();
    assert_eq!(error.kind, ErrorKind::Provider);
    assert_eq!(
        error.message,
        "pyannoteAI's storage refused the audio upload (HTTP 403). Try again."
    );
    assert_eq!(server.requests().len(), 2, "no job without the audio");

    // Nothing answers at the address: the error names the host only.
    let mut job = Job::polls(vec![json!({ "status": "running" })]);
    job.upload = Some(format!(
        "http://127.0.0.1:{}/storage/rukoo.wav?X-Amz-Signature={SIGNATURE}",
        closed_port()
    ));
    let server = job_fake(job);
    let (result, _) = diarize(&server, "", &wav);
    let error = result.unwrap_err();
    assert_eq!(error.kind, ErrorKind::Network);
    assert_no_secret(&error);
    assert!(!error.message.contains("storage/rukoo"), "{error:?}");

    // An address Voice won't send audio to: nothing is uploaded. The fake API is on this
    // computer, which needs no agreement, so storage on another computer is refused too.
    for upload in [
        format!("ftp://127.0.0.1/storage/rukoo.wav?X-Amz-Signature={SIGNATURE}"),
        format!("file:///C:/rukoo.wav?X-Amz-Signature={SIGNATURE}"),
        format!("https://bucket.example.com/rukoo.wav?X-Amz-Signature={SIGNATURE}"),
        format!("http://storage.example.com/rukoo.wav?X-Amz-Signature={SIGNATURE}"),
    ] {
        let mut job = Job::polls(vec![json!({ "status": "running" })]);
        job.upload = Some(upload);
        let server = job_fake(job);
        let (result, _) = diarize(&server, "", &wav);
        let error = result.unwrap_err();
        assert_eq!(error.kind, ErrorKind::Config);
        assert_no_secret(&error);
        assert_eq!(server.requests().len(), 1);
    }
}

#[test]
fn api_errors_during_a_job_never_show_the_key() {
    let dir = TempDir::new("pyannote-job-errors");
    let (wav, _) = wav_file(&dir);
    let server = FakeServer::always(Reply::json(
        401,
        json!({ "message": format!("Key {KEY} was revoked") }),
    ));
    let (result, stages) = diarize(&server, "", &wav);
    let error = result.unwrap_err();
    assert_eq!(error.kind, ErrorKind::Auth);
    assert_no_secret(&error);
    assert_eq!(stages, vec![BatchStage::Uploading]);

    let server = FakeServer::always(Reply::json(402, json!({})));
    let (result, _) = diarize(&server, "", &wav);
    assert_eq!(
        result.unwrap_err(),
        ProviderError::provider("pyannoteAI subscription or credits required.")
    );

    // An answer without the upload address.
    let server = FakeServer::always(Reply::json(200, json!({ "id": "x" })));
    let (result, _) = diarize(&server, "", &wav);
    assert_eq!(
        result.unwrap_err(),
        ProviderError::provider("pyannoteAI sent a response Voice couldn't read.")
    );
}

/// The check a job asks before it sends anything: allowed while `allowed` holds, else the refusal
/// Voice's Settings give when the agreement is taken back.
fn agreement(allowed: &Arc<AtomicBool>) -> BeforeUpload {
    let allowed = Arc::clone(allowed);
    Arc::new(move || {
        if allowed.load(Ordering::SeqCst) {
            Ok(())
        } else {
            Err(ProviderError::config(
                "Allow uploading the recordings you diarize to pyannoteAI first.",
            ))
        }
    })
}

/// Storage that records every request and accepts any upload.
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
    let upload = storage.url(&format!(
        "/storage/rukoo.wav?X-Amz-Signature={SIGNATURE}&X-Amz-Date=20261204"
    ));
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
    asked
        .recv_timeout(WAIT)
        .expect("the job asks for an address");
    allowed.store(false, Ordering::SeqCst);
    release.send(()).unwrap();
    let (result, stages) = job.join().unwrap();
    assert_eq!(
        result.unwrap_err(),
        ProviderError::config("Allow uploading the recordings you diarize to pyannoteAI first.")
    );
    assert_eq!(stages, vec![BatchStage::Uploading]);
    assert!(
        storage.requests().is_empty(),
        "the storage got {:?}",
        storage.requests()
    );
    let paths: Vec<String> = api
        .requests()
        .iter()
        .map(|r| r.path().to_string())
        .collect();
    assert_eq!(paths, ["/v1/media/input"], "no job without the audio");

    // Taken back before the job starts: nothing goes out at all.
    let api = job_fake(Job::polls(vec![json!({ "status": "running" })]));
    let (wav, _) = wav_file(&dir);
    let batch =
        PyannoteBatch::new(config(&api.url("/v1"), "")).with_before_upload(agreement(&allowed));
    let error = batch
        .diarize_wav(&wav, &AtomicBool::new(false), &mut |_| {})
        .unwrap_err();
    assert_eq!(error.kind, ErrorKind::Config);
    assert!(api.requests().is_empty());

    // While the agreement holds, the job goes through with the check asked twice.
    let asked = Arc::new(AtomicUsize::new(0));
    let counting: BeforeUpload = {
        let asked = Arc::clone(&asked);
        Arc::new(move || {
            asked.fetch_add(1, Ordering::SeqCst);
            Ok(())
        })
    };
    let api = job_fake(Job::polls(vec![succeeded(json!({
        "diarization": [{ "speaker": "SPEAKER_00", "start": 0.0, "end": 1.0 }]
    }))]));
    let batch = PyannoteBatch::new(config(&api.url("/v1"), ""))
        .with_poll_interval(Duration::from_millis(5))
        .with_before_upload(counting);
    let turns = batch
        .diarize_wav(&wav, &AtomicBool::new(false), &mut |_| {})
        .unwrap();
    assert_eq!(turns, vec![turn("SPEAKER_00", 0.0, 1.0)]);
    assert_eq!(
        asked.load(Ordering::SeqCst),
        2,
        "before the address and before the upload"
    );
}

/// A redirect is never followed, by the API calls, the upload or the polls: the address it
/// points at gets nothing, also when it would answer 200.
#[test]
fn no_pyannote_request_follows_a_redirect() {
    let dir = TempDir::new("pyannote-redirect");
    let (wav, _) = wav_file(&dir);
    let elsewhere = FakeServer::always(Reply::json(200, json!({ "status": "OK" })));
    let target = elsewhere.url(&format!("/v1/test?token={TOKEN}"));

    let api = FakeServer::always(Reply::redirect(302, &target));
    let error = config(&api.url("/v1"), "").test_connection().unwrap_err();
    assert_eq!(error.kind, ErrorKind::Provider);
    assert!(error.message.contains("redirect (HTTP 302)"), "{error:?}");
    assert_no_secret(&error);
    assert_eq!(api.requests().len(), 1);

    // `POST /media/input` redirected.
    let (result, _) = diarize(&api, "", &wav);
    let error = result.unwrap_err();
    assert!(error.message.contains("redirect"), "{error:?}");
    assert_eq!(api.requests().len(), 2);

    // The upload redirected, to plain http elsewhere: no job starts.
    let redirecting_storage = FakeServer::always(Reply::redirect(307, &target));
    let mut job = Job::polls(vec![json!({ "status": "running" })]);
    job.upload =
        Some(redirecting_storage.url(&format!("/storage/rukoo.wav?X-Amz-Signature={SIGNATURE}")));
    let server = job_fake(job);
    let (result, _) = diarize(&server, "", &wav);
    let error = result.unwrap_err();
    assert!(error.message.contains("redirect (HTTP 307)"), "{error:?}");
    assert_no_secret(&error);
    assert_eq!(redirecting_storage.requests().len(), 1);
    assert!(server.requests().iter().all(|r| r.path() != "/v1/diarize"));

    // A poll redirected ends the job.
    let polls = FakeServer::start({
        let target = target.clone();
        move |request| match (request.method.as_str(), request.path()) {
            ("POST", "/v1/media/input") => {
                let host = request.header("host").unwrap_or_default();
                Reply::json(
                    200,
                    json!({ "url": format!("http://{host}/storage/rukoo.wav?X-Amz-Signature={SIGNATURE}") }),
                )
            }
            ("PUT", _) => Reply::text(200, ""),
            ("POST", "/v1/diarize") => Reply::json(200, json!({ "jobId": "job-1" })),
            _ => Reply::redirect(302, &target),
        }
    });
    let (result, _) = diarize(&polls, "", &wav);
    let error = result.unwrap_err();
    assert!(error.message.contains("redirect (HTTP 302)"), "{error:?}");

    assert!(
        elsewhere.requests().is_empty(),
        "the redirect's target got {:?}",
        elsewhere.requests()
    );
}

/// No piece of 6 or more characters of the key, the upload signature or the live token: neither a
/// prefix nor a suffix.
fn assert_no_piece(error: &ProviderError) {
    let text = format!("{} {error:?}", error.message);
    for secret in [KEY, SIGNATURE, TOKEN] {
        for piece in 6..=secret.len() {
            assert!(
                !text.contains(&secret[..piece]) && !text.contains(&secret[secret.len() - piece..]),
                "a piece of {secret} survived: {text}"
            );
        }
    }
}

/// pyannoteAI's errors quote a key or a signed address across the 220th character, where Voice
/// cuts them: no piece of either reaches the error.
#[test]
fn secrets_across_the_cut_never_reach_an_error() {
    let dir = TempDir::new("pyannote-cut");
    let (wav, _) = wav_file(&dir);
    for at in [200usize, 205, 210, 215, 219] {
        let pad = "x".repeat(at);

        // `GET /test` refused, quoting the key.
        let api = FakeServer::always(Reply::json(
            401,
            json!({ "message": format!("{pad}{KEY} is not a valid key") }),
        ));
        let error = config(&api.url("/v1"), "").test_connection().unwrap_err();
        assert_eq!(error.kind, ErrorKind::Auth);
        assert_no_piece(&error);

        // `POST /diarize` refused, quoting the signed upload address, once escaped as some JSON
        // writers do and once as is.
        for escaped in [false, true] {
            let quoted = pad.clone();
            let reply = move |host: &str| {
                let url = format!(
                    "http://{host}/storage/rukoo.wav?X-Amz-Signature={SIGNATURE}&X-Amz-Date=20261204"
                );
                let body =
                    json!({ "message": format!("{quoted}{url} was never uploaded") }).to_string();
                if escaped {
                    Reply {
                        content_type: "application/json",
                        ..Reply::text(400, &body.replace('/', "\\/").replace('&', "\\u0026"))
                    }
                } else {
                    Reply {
                        content_type: "application/json",
                        ..Reply::text(400, &body)
                    }
                }
            };
            let server = FakeServer::start(move |request| {
                let host = request.header("host").unwrap_or_default().to_string();
                match (request.method.as_str(), request.path()) {
                    ("POST", "/v1/media/input") => Reply::json(
                        200,
                        json!({ "url": format!("http://{host}/storage/rukoo.wav?X-Amz-Signature={SIGNATURE}&X-Amz-Date=20261204") }),
                    ),
                    ("PUT", _) => Reply::text(200, ""),
                    _ => reply(&host),
                }
            });
            let (result, _) = diarize(&server, "", &wav);
            let error = result.unwrap_err();
            assert_eq!(error.kind, ErrorKind::Provider, "{error:?}");
            assert!(error.message.starts_with("API error 400"), "{error:?}");
            assert_no_piece(&error);
        }

        // A failed job's reason quotes the signature.
        let server = job_fake(Job::polls(vec![json!({
            "status": "failed",
            "output": { "error": format!("{pad}{SIGNATURE} expired before the job read it") }
        })]));
        let (result, _) = diarize(&server, "", &wav);
        let error = result.unwrap_err();
        assert!(
            error.message.starts_with("pyannoteAI couldn't diarize"),
            "{error:?}"
        );
        assert_no_piece(&error);

        // The live socket's handshake refused, quoting its token and the key.
        let fake = LiveFake::refusing(400, format!("{pad}{TOKEN} {KEY} is not a valid session"));
        let error = fake.client().connect().err().unwrap();
        assert_no_piece(&error);
        fake.finish();
    }
}

/// What the fake live endpoint saw: the handshake and every frame the client sent.
#[derive(Debug, Default)]
struct Seen {
    uri: String,
    authorization: Option<String>,
    user_agent: Option<String>,
    frames: Vec<Vec<u8>>,
    texts: Vec<Value>,
}

/// The server side of one live session, for the scripts below.
struct Socket {
    ws: WebSocket<TcpStream>,
    seen: Seen,
}

impl Socket {
    /// The next data frame from the client.
    fn recv(&mut self) -> Message {
        let deadline = Instant::now() + WAIT;
        loop {
            assert!(Instant::now() < deadline, "the client sent nothing");
            match self.ws.read() {
                Ok(Message::Binary(bytes)) => {
                    self.seen.frames.push(bytes.to_vec());
                    return Message::Binary(bytes);
                }
                Ok(Message::Text(text)) => {
                    self.seen
                        .texts
                        .push(serde_json::from_str(text.as_str()).unwrap());
                    return Message::Text(text);
                }
                Ok(_) => {}
                Err(tungstenite::Error::Io(e))
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Err(e) => panic!("the client connection failed: {e}"),
            }
        }
    }

    fn recv_binary(&mut self) -> usize {
        match self.recv() {
            Message::Binary(bytes) => bytes.len(),
            other => panic!("expected audio, got {other:?}"),
        }
    }

    fn recv_text(&mut self) -> Value {
        match self.recv() {
            Message::Text(text) => serde_json::from_str(text.as_str()).unwrap(),
            other => panic!("expected text, got {other:?}"),
        }
    }

    fn send(&mut self, message: Value) {
        self.ws.send(Message::text(message.to_string())).unwrap();
    }

    /// Waits until the client has closed or dropped the socket.
    fn wait_for_close(&mut self) {
        let deadline = Instant::now() + WAIT;
        while Instant::now() < deadline {
            match self.ws.read() {
                Err(tungstenite::Error::Io(e))
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Ok(Message::Close(_)) | Err(_) => return,
                Ok(_) => {}
            }
        }
    }
}

struct LiveFake {
    /// The API, which hands out the socket's address.
    api: FakeServer,
    thread: JoinHandle<Seen>,
}

impl LiveFake {
    /// A live endpoint that accepts one session and runs `script` on it.
    fn start(script: impl FnOnce(&mut Socket) + Send + 'static) -> LiveFake {
        LiveFake::start_with(None, script)
    }

    /// One that refuses the socket's handshake with this status and body.
    fn refusing(status: u16, body: impl Into<String>) -> LiveFake {
        LiveFake::start_with(Some((status, body.into())), |_| {})
    }

    fn start_with(
        refuse: Option<(u16, String)>,
        script: impl FnOnce(&mut Socket) + Send + 'static,
    ) -> LiveFake {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let socket = format!(
            "ws://127.0.0.1:{}/v1/stream?token={TOKEN}",
            listener.local_addr().unwrap().port()
        );
        let thread = thread::spawn(move || {
            let (tcp, _) = listener.accept().unwrap();
            let mut seen = Seen::default();
            // tungstenite's handshake callback fixes the error type to its `ErrorResponse`.
            #[allow(clippy::result_large_err)]
            let callback = |request: &Request, response: Response| {
                let header = |name: &str| {
                    request
                        .headers()
                        .get(name)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_string)
                };
                seen.uri = request.uri().to_string();
                seen.authorization = header("authorization");
                seen.user_agent = header("user-agent");
                match refuse {
                    Some((status, body)) => {
                        let mut refusal = ErrorResponse::new(Some(body));
                        *refusal.status_mut() = StatusCode::from_u16(status).unwrap();
                        Err(refusal)
                    }
                    None => Ok(response),
                }
            };
            let ws = match tungstenite::accept_hdr(tcp, callback) {
                Ok(ws) => ws,
                Err(_) => return seen,
            };
            ws.get_ref()
                .set_read_timeout(Some(Duration::from_millis(50)))
                .unwrap();
            let mut server = Socket { ws, seen };
            script(&mut server);
            server.seen
        });
        let api =
            FakeServer::start(
                move |request| match (request.method.as_str(), request.path()) {
                    ("POST", "/v1/live") => {
                        Reply::json(200, json!({ "id": "session-1", "url": socket }))
                    }
                    _ => Reply::json(404, json!({ "message": "Not found" })),
                },
            );
        LiveFake { api, thread }
    }

    fn client(&self) -> PyannoteLive {
        PyannoteLive::new(config(&self.api.url("/v1"), ""))
    }

    fn finish(self) -> (Seen, Vec<Recorded>) {
        let seen = self.thread.join().expect("the fake live endpoint panicked");
        (seen, self.api.requests())
    }
}

/// Polls until `enough` holds for the events so far, an error or the timeout.
fn poll_until(
    stream: &mut dyn LiveCloudStream,
    enough: impl Fn(&[LiveDiarEvent]) -> bool,
) -> (Vec<LiveDiarEvent>, Option<ProviderError>) {
    let deadline = Instant::now() + WAIT;
    let mut events = Vec::new();
    while Instant::now() < deadline {
        match stream.poll(Duration::from_millis(100)) {
            Ok(batch) => {
                events.extend(batch);
                if enough(&events) {
                    return (events, None);
                }
            }
            Err(error) => return (events, Some(error)),
        }
    }
    panic!("the expected events didn't arrive within {WAIT:?}: {events:?}");
}

fn floats(frames: &[Vec<u8>]) -> Vec<f32> {
    frames
        .iter()
        .flat_map(|frame| frame.chunks_exact(4))
        .map(|four| f32::from_le_bytes([four[0], four[1], four[2], four[3]]))
        .collect()
}

#[test]
fn a_live_session_streams_float_frames_and_reads_events() {
    let fake = LiveFake::start(|server| {
        // Two whole frames once the second push makes them.
        assert_eq!(server.recv_binary(), 6400);
        assert_eq!(server.recv_binary(), 6400);
        server.send(json!({"type": "diarization_speaker_start", "data": {"timestamp": 1.24, "speaker": "SPEAKER_00"}}));
        server.send(json!({"type": "something_new", "data": {}}));
        server.ws.send(Message::text("not json")).unwrap();
        server.send(json!({"type": "heartbeat", "data": {"stream_duration": 4.0, "last_predicted_timestamp": 3.8}}));
        server.send(json!({"type": "diarization_speaker_end", "data": {"timestamp": 3.86, "speaker": "SPEAKER_00"}}));
        // end(): the rest of the audio, then end_of_stream.
        assert_eq!(server.recv_binary(), 1200);
        assert_eq!(server.recv_text(), json!({"type": "end_of_stream"}));
        server.send(json!({"type": "diarization_speaker_start", "data": {"timestamp": 4.0, "speaker": "SPEAKER_01"}}));
        server
            .ws
            .close(Some(CloseFrame {
                code: CloseCode::Normal,
                reason: "".into(),
            }))
            .unwrap();
        server.wait_for_close();
    });
    let first = pcm(1000, 3);
    let second = pcm(2500, -11);
    let mut stream = fake.client().connect().unwrap();
    stream.push(&first).unwrap();
    stream.push(&[]).unwrap();
    stream.push(&second).unwrap();
    let (events, error) = poll_until(stream.as_mut(), |events| events.len() >= 3);
    assert_eq!(error, None);
    assert_eq!(
        events,
        vec![
            LiveDiarEvent::SpeakerStart {
                timestamp_s: 1.24,
                speaker: "SPEAKER_00".into()
            },
            LiveDiarEvent::Heartbeat {
                stream_duration_s: 4.0,
                last_predicted_s: 3.8
            },
            LiveDiarEvent::SpeakerEnd {
                timestamp_s: 3.86,
                speaker: "SPEAKER_00".into()
            },
        ]
    );
    stream.end().unwrap();
    stream.end().unwrap();
    let (events, error) = poll_until(stream.as_mut(), |events| {
        events.contains(&LiveDiarEvent::Closed)
    });
    assert_eq!(error, None);
    assert_eq!(
        events,
        vec![
            LiveDiarEvent::SpeakerStart {
                timestamp_s: 4.0,
                speaker: "SPEAKER_01".into()
            },
            LiveDiarEvent::Closed,
        ]
    );
    // Once closed, polling is quiet and sending refused.
    assert_eq!(stream.poll(Duration::from_millis(20)), Ok(Vec::new()));
    assert_eq!(stream.push(&first).unwrap_err().kind, ErrorKind::Network);
    assert_eq!(stream.end(), Ok(()));
    drop(stream);

    let (seen, requests) = fake.finish();
    assert_eq!(seen.uri, format!("/v1/stream?token={TOKEN}"));
    assert_eq!(seen.authorization, None, "the token is the permission");
    assert!(
        seen.user_agent
            .as_deref()
            .is_some_and(|agent| agent.starts_with("rukoo-voice/")),
        "{seen:?}"
    );
    assert_eq!(seen.texts, vec![json!({"type": "end_of_stream"})]);
    let lengths: Vec<usize> = seen.frames.iter().map(Vec::len).collect();
    assert_eq!(
        lengths,
        vec![LIVE_CHUNK_SAMPLES * 4, LIVE_CHUNK_SAMPLES * 4, 1200]
    );
    let pushed: Vec<f32> = first
        .iter()
        .chain(&second)
        .map(|sample| *sample as f32 / 32768.0)
        .collect();
    assert_eq!(floats(&seen.frames), pushed);

    let session = &requests[0];
    assert_eq!(
        (session.method.as_str(), session.path()),
        ("POST", "/v1/live")
    );
    assert_eq!(auth(session), Some(format!("Bearer {KEY}").as_str()));
    assert_eq!(session.header("content-type"), Some("application/json"));
    assert_eq!(
        session.json(),
        json!({"heartbeat": {"enabled": true, "interval": 2000}})
    );
}

#[test]
fn an_error_event_ends_the_session_after_the_events_before_it() {
    let fake = LiveFake::start(|server| {
        server.send(json!({"type": "diarization_speaker_start", "data": {"timestamp": 0.5, "speaker": "SPEAKER_00"}}));
        server.send(json!({"type": "error", "data": {"message": "Audio buffer overflow."}}));
        server.wait_for_close();
    });
    let mut stream = fake.client().connect().unwrap();
    let (events, error) = poll_until(stream.as_mut(), |_| false);
    assert_eq!(
        events,
        vec![LiveDiarEvent::SpeakerStart {
            timestamp_s: 0.5,
            speaker: "SPEAKER_00".into()
        }]
    );
    let expected =
        ProviderError::provider("pyannoteAI's live diarization failed: Audio buffer overflow.");
    assert_eq!(error, Some(expected.clone()));
    // The failure sticks.
    assert_eq!(
        stream.poll(Duration::from_millis(10)),
        Err(expected.clone())
    );
    assert_eq!(
        stream.push(&pcm(LIVE_CHUNK_SAMPLES, 1)),
        Err(expected.clone())
    );
    assert_eq!(stream.end(), Err(expected));
    drop(stream);
    fake.finish();
}

#[test]
fn a_socket_dropped_mid_stream_is_a_network_error() {
    let fake = LiveFake::start(|server| {
        assert_eq!(server.recv_binary(), 6400);
        // Gone without a close frame.
        let _ = server.ws.get_ref().shutdown(std::net::Shutdown::Both);
    });
    let mut stream = fake.client().connect().unwrap();
    stream.push(&pcm(LIVE_CHUNK_SAMPLES, 5)).unwrap();
    let (events, error) = poll_until(stream.as_mut(), |_| false);
    assert_eq!(events, Vec::new());
    let error = error.unwrap();
    assert_eq!(error.kind, ErrorKind::Network, "{error:?}");
    assert_no_secret(&error);
    drop(stream);
    fake.finish();
}

#[test]
fn a_refused_live_handshake_never_shows_the_token() {
    let fake = LiveFake::refusing(401, format!("Token {TOKEN} is not valid."));
    let error = fake.client().connect().err().unwrap();
    assert_eq!(error.kind, ErrorKind::Auth);
    assert_no_secret(&error);
    assert!(error.message.contains("<redacted>"), "{error:?}");
    let (seen, _) = fake.finish();
    assert_eq!(seen.authorization, None);
}

#[test]
fn a_live_session_needs_a_usable_address() {
    for (answer, kind) in [
        (
            json!({"id": "s", "url": format!("http://127.0.0.1:1/v1/stream?token={TOKEN}")}),
            ErrorKind::Config,
        ),
        (
            json!({"id": "s", "url": format!("ftp://127.0.0.1/v1/stream?token={TOKEN}")}),
            ErrorKind::Config,
        ),
        // The endpoint is on this computer, so the call audio may not go anywhere else.
        (
            json!({"id": "s", "url": format!("wss://live.example.com/v1/stream?token={TOKEN}")}),
            ErrorKind::Config,
        ),
        (
            json!({"id": "s", "url": format!("ws://live.example.com/v1/stream?token={TOKEN}")}),
            ErrorKind::Config,
        ),
        (json!({"id": "s"}), ErrorKind::Provider),
    ] {
        let server = FakeServer::always(Reply::json(200, answer.clone()));
        let live = PyannoteLive::new(config(&server.url("/v1"), ""));
        let error = live.connect().err().unwrap();
        assert_eq!(error.kind, kind, "{answer}");
        assert_no_secret(&error);
    }

    let server = FakeServer::always(Reply::json(402, json!({})));
    let error = PyannoteLive::new(config(&server.url("/v1"), ""))
        .connect()
        .err()
        .unwrap();
    assert_eq!(
        error,
        ProviderError::provider("pyannoteAI subscription or credits required.")
    );

    let server = FakeServer::always(Reply::json(
        403,
        json!({"message": format!("Key {KEY} has no live access")}),
    ));
    let error = PyannoteLive::new(config(&server.url("/v1"), ""))
        .connect()
        .err()
        .unwrap();
    assert_eq!(error.kind, ErrorKind::Auth);
    assert_no_secret(&error);
}

#[test]
fn the_traits_take_shared_diarizers() {
    // The meeting code holds both behind an Arc and hands them to other threads.
    let cfg = config("http://127.0.0.1:9/v1", "");
    let batch: Arc<dyn BatchDiarizer> = Arc::new(PyannoteBatch::new(cfg.clone()));
    let live: Arc<dyn LiveCloudDiarizer> = Arc::new(PyannoteLive::new(cfg));
    let handle = thread::spawn(move || (batch.model(), Arc::strong_count(&live)));
    assert_eq!(handle.join().unwrap(), ("precision-3".to_string(), 1));
}
