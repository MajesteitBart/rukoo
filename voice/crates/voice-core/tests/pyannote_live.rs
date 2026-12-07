//! Opt-in live smoke test against the real pyannoteAI API (`https://api.pyannote.ai/v1`).
//!
//! Runs only with `--ignored` and `RUKOO_VOICE_TEST_PYANNOTE_KEY` set in the environment.
//! Never prints the key or signed URLs.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::thread;
use std::time::{Duration, Instant};

use voice_core::providers::wav_bytes;
use voice_core::speakers::pyannote::{
    BatchDiarizer, BatchStage, LiveCloudDiarizer, LiveDiarEvent, PyannoteBatch, PyannoteConfig,
    PyannoteLive, DEFAULT_PYANNOTE_ENDPOINT, DEFAULT_PYANNOTE_MODEL, LIVE_CHUNK_SAMPLES,
};

fn read_pcm_from_wav(path: &std::path::Path) -> Vec<i16> {
    let bytes = std::fs::read(path).expect("read test wav");
    assert!(bytes.len() > 44, "wav too short");
    // Locate the "data" subchunk so standard or extended RIFF headers both work.
    let mut i = 12;
    while i + 8 <= bytes.len() {
        let id = &bytes[i..i + 4];
        let size = u32::from_le_bytes(bytes[i + 4..i + 8].try_into().unwrap()) as usize;
        let start = i + 8;
        if id == b"data" {
            let end = (start + size).min(bytes.len());
            return bytes[start..end]
                .chunks_exact(2)
                .map(|c| i16::from_le_bytes([c[0], c[1]]))
                .collect();
        }
        i = start + size + (size % 2);
    }
    panic!("no data chunk in wav");
}

#[test]
#[ignore = "calls the real pyannoteAI API; set RUKOO_VOICE_TEST_PYANNOTE_KEY to run"]
fn live_pyannote_smoke() {
    let Ok(api_key) = std::env::var("RUKOO_VOICE_TEST_PYANNOTE_KEY") else {
        eprintln!("skipping: RUKOO_VOICE_TEST_PYANNOTE_KEY not set");
        return;
    };
    if api_key.trim().is_empty() {
        eprintln!("skipping: RUKOO_VOICE_TEST_PYANNOTE_KEY empty");
        return;
    }

    let cfg = PyannoteConfig::new(&api_key, DEFAULT_PYANNOTE_ENDPOINT, DEFAULT_PYANNOTE_MODEL)
        .expect("valid pyannote config");

    // 1. Test API key via GET /v1/test
    cfg.test_connection()
        .expect("GET /v1/test should succeed with live API key");
    eprintln!("PASS 1/3: GET /v1/test succeeded");

    // Prepare 16 kHz mono WAV for batch + live tests
    let wav_path = match std::env::var("RUKOO_VOICE_TEST_WAV") {
        Ok(p) if !p.trim().is_empty() => PathBuf::from(p),
        _ => {
            // 4-second synthetic 440 Hz burst as fallback if no speech WAV supplied
            let mut pcm = vec![0i16; 16_000 * 4];
            for (i, sample) in pcm.iter_mut().enumerate() {
                if (8_000..56_000).contains(&i) {
                    let t = i as f32 / 16_000.0;
                    *sample = ((t * 440.0 * std::f32::consts::TAU).sin() * 8000.0) as i16;
                }
            }
            let p = std::env::temp_dir().join("rukoo-pyannote-smoke.wav");
            std::fs::write(&p, wav_bytes(&pcm, 16_000)).expect("write fallback wav");
            p
        }
    };
    let pcm = read_pcm_from_wav(&wav_path);
    eprintln!(
        "Loaded WAV: {} samples ({:.2}s)",
        pcm.len(),
        pcm.len() as f64 / 16_000.0
    );

    // 2. Batch post-meeting diarization (POST /media/input -> PUT -> POST /diarize -> GET /jobs/{id})
    let batch = PyannoteBatch::new(cfg.clone());
    let stop = AtomicBool::new(false);
    let mut stages: Vec<BatchStage> = Vec::new();
    let turns = batch
        .diarize_wav(&wav_path, &stop, &mut |stage| {
            if stages.last() != Some(&stage) {
                stages.push(stage);
            }
        })
        .expect("PyannoteBatch precision-3 job should succeed");
    eprintln!(
        "PASS 2/3: PyannoteBatch (precision-3) succeeded: stages={stages:?}, turns={}",
        turns.len()
    );
    for t in &turns {
        eprintln!(
            "  batch turn: {} {:.2}s..{:.2}s",
            t.speaker, t.start_s, t.end_s
        );
    }

    // 3. Live streaming diarization (POST /v1/live -> WSS -> 100ms pcm_f32le chunks -> end_of_stream)
    let live = PyannoteLive::new(cfg);
    let mut stream = live
        .connect()
        .expect("POST /v1/live + WSS connect should succeed");
    let mut events = Vec::new();
    let started = Instant::now();
    // Stream up to 6 seconds at real-time pace (100 ms per chunk).
    let max_samples = pcm.len().min(16_000 * 6);
    for (idx, chunk) in pcm[..max_samples].chunks(LIVE_CHUNK_SAMPLES).enumerate() {
        let target = started + Duration::from_millis((idx as u64) * 100);
        if let Some(wait) = target.checked_duration_since(Instant::now()) {
            thread::sleep(wait);
        }
        stream.push(chunk).expect("live push chunk");
        let got = stream.poll(Duration::from_millis(5)).expect("live poll");
        events.extend(got);
    }
    stream.end().expect("live end_of_stream");
    let drain_deadline = Instant::now() + Duration::from_secs(15);
    let mut closed = events.iter().any(|e| matches!(e, LiveDiarEvent::Closed));
    while !closed && Instant::now() < drain_deadline {
        let got = stream
            .poll(Duration::from_millis(200))
            .expect("live drain poll");
        if got.iter().any(|e| matches!(e, LiveDiarEvent::Closed)) {
            closed = true;
        }
        events.extend(got);
    }
    let starts = events
        .iter()
        .filter(|e| matches!(e, LiveDiarEvent::SpeakerStart { .. }))
        .count();
    let ends = events
        .iter()
        .filter(|e| matches!(e, LiveDiarEvent::SpeakerEnd { .. }))
        .count();
    let heartbeats = events
        .iter()
        .filter(|e| matches!(e, LiveDiarEvent::Heartbeat { .. }))
        .count();
    eprintln!(
        "PASS 3/3: PyannoteLive succeeded: closed={closed}, starts={starts}, ends={ends}, heartbeats={heartbeats}"
    );
    assert!(
        closed || heartbeats > 0 || starts > 0,
        "expected clean close, heartbeat, or speaker events from live stream"
    );
}
