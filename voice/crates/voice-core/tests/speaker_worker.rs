//! The speaker worker client against a fake `rukoo-voice-speakers`, with Voice's CPU runtime and a
//! Vulkan sibling installed side by side. This binary has its own main (`harness = false`) because
//! it is also the fake worker: the role travels in an environment variable the workers inherit.
//! Marker files in a runtime folder make the fake's `load`, `open` or `push` fail there, and it logs
//! every `load` to `loads.log` in the folder it named.
#[rustfmt::skip]
#[path = "../../../test-support/runner.rs"]
mod runner;
#[rustfmt::skip]
#[path = "../../../test-support/tempdir.rs"]
mod tempdir;

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tempdir::TempDir;
use voice_core::local::{Located, Location, ModelFile, ModelRegistry, ModelSpec};
use voice_core::speakers::{
    CpuFeatures, DiarErrorKind, DiarStream, Probs, RuntimeInfo, RuntimeLocation, SpeakerLabels, SpeakerOptions,
    Unavailable,
};

const ROLE: &str = "VOICE_CORE_TEST_ROLE";
const SPEAKERS: usize = 8;
const MODEL_BYTES: &[u8] = b"GGUF: a small stand-in for Nemotron 3 Diarization";

fn main() -> ExitCode {
    if std::env::var(ROLE).as_deref() == Ok("speakers") {
        fake_worker();
    }
    // Single-threaded here, so setting the variables is safe; every worker inherits them.
    std::env::set_var(ROLE, "speakers");
    // Start with an unrestricted fake driver, even on a host that disables Vulkan.
    std::env::remove_var("VK_LOADER_DRIVERS_DISABLE");
    let passed = runner::run_cases!(
        installed_runtime_follows_gpu_setting,
        installed_vulkan_load_and_open_failures_retry_and_remember_cpu,
        installed_vulkan_push_failure_uses_cpu_on_reopen,
    );
    if passed {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

/// The probability the fake reports for a frame and speaker.
fn prob(frame: u64, speaker: usize) -> f32 {
    ((frame * SPEAKERS as u64 + speaker as u64) % 997) as f32 / 1000.0
}

fn fake_worker() -> ! {
    voice_core::local::parent::watch(|line| eprintln!("fake speakers: {line}"));
    let mut input = BufReader::new(std::io::stdin().lock());
    let mut output = std::io::stdout().lock();
    let (mut line, mut frame, mut gpu, mut runtime) = (String::new(), 0u64, false, PathBuf::new());
    loop {
        line.clear();
        if input.read_line(&mut line).unwrap_or(0) == 0 {
            std::process::exit(0);
        }
        let request: Value = serde_json::from_str(line.trim()).expect("a JSON request");
        let id = request["id"].clone();
        let refuse = |kind: &str, error: &str| json!({"id": id, "ok": false, "kind": kind, "error": error});
        let marked = |runtime: &Path, name: &str| runtime.join(name).exists();
        let reply = match request["op"].as_str().unwrap_or_default() {
            "ping" => json!({"id": id, "ok": true, "pid": std::process::id(), "version": "0.1.0",
                "cpu": {"avx2": true, "fma": true, "f16c": true, "bmi2": true}}),
            "load" => {
                runtime = PathBuf::from(request["runtime"].as_str().unwrap_or_default());
                let mut logged = request.clone();
                logged["vkDisabled"] = json!(std::env::var("VK_LOADER_DRIVERS_DISABLE").ok());
                let mut log = fs::OpenOptions::new().create(true).append(true).open(runtime.join("loads.log")).unwrap();
                writeln!(log, "{logged}").unwrap();
                if marked(&runtime, "refuse-runtime") {
                    refuse("runtime", "nemo_speech_asr_c.dll is missing.")
                } else if marked(&runtime, "crash-on-load") {
                    eprintln!("fake speakers: ggml-cpu.dll crashed");
                    std::process::exit(4);
                } else if !Path::new(request["model"].as_str().unwrap_or_default()).is_file() {
                    refuse("model", "The model file is missing.")
                } else {
                    gpu = request["gpu"] == true && !marked(&runtime, "gpu-fallback-cpu");
                    json!({"id": id, "ok": true, "speakers": SPEAKERS, "secondsPerFrame": 0.01, "gpu": gpu,
                        "loadMs": 1, "runtimeVersion": "fake"})
                }
            }
            "open" if gpu && marked(&runtime, "fail-on-gpu-open") => {
                refuse("failed", "GPU stream initialization failed")
            }
            "open" => {
                frame = 0;
                json!({"id": id, "ok": true})
            }
            "push" => {
                let mut audio = vec![0u8; request["bytes"].as_u64().unwrap_or(0) as usize];
                input.read_exact(&mut audio).expect("the audio bytes");
                if gpu && marked(&runtime, "fail-on-gpu-push") {
                    refuse("failed", "vkQueueSubmit failed: VK_ERROR_DEVICE_LOST")
                } else {
                    let (first, frames) = (frame, (audio.len() / 2 / 160) as u64);
                    frame += frames;
                    let probs: Vec<u8> = (first..frame)
                        .flat_map(|f| (0..SPEAKERS).flat_map(move |s| prob(f, s).to_le_bytes()))
                        .collect();
                    json!({"id": id, "ok": true, "first": first, "frames": frames, "count": frame,
                        "probs": base64::engine::general_purpose::STANDARD.encode(probs)})
                }
            }
            "quit" => std::process::exit(0),
            other => refuse("bad_request", &format!("unknown op {other}")),
        };
        writeln!(output, "{reply}").unwrap();
        output.flush().unwrap();
    }
}

/// Voice's CPU runtime folder and a Vulkan sibling (with only the fake's marker files in them), the
/// model in Voice's own folder, and labels whose worker is this test binary.
struct Setup {
    _temp: TempDir,
    labels: SpeakerLabels,
    runtime: RuntimeInfo,
    model: Located,
}

impl Setup {
    fn new(gpu: bool) -> Setup {
        let temp = TempDir::new("dual-runtime");
        let (cpu_dir, gpu_dir) = (temp.path().join("nemo_speech"), temp.path().join("nemo_speech_vulkan"));
        fs::create_dir_all(&cpu_dir).unwrap();
        fs::create_dir_all(&gpu_dir).unwrap();
        let registry = ModelRegistry::new(temp.path().join("data")).with_ownkey_models(None);
        let mut opts = SpeakerOptions::new(temp.path().join("exe"), registry);
        opts.gpu = gpu;
        opts.worker_exe = Some(std::env::current_exe().unwrap());
        let sha256 = Sha256::digest(MODEL_BYTES).iter().map(|b| format!("{b:02x}")).collect();
        let file = ModelFile { name: "model.gguf".into(), size: MODEL_BYTES.len() as u64, sha256, url: None };
        opts.model = ModelSpec {
            id: "nemotron-test".into(),
            label: "Nemotron test".into(),
            revision: "rev1".into(),
            folder: "nemotron-test".into(),
            settings_page: "Meetings > Speaker labels".into(),
            custom_folder: false,
            archive: None,
            files: vec![file],
        };
        opts.cpu = CpuFeatures { avx2: true, fma: true, f16c: true, bmi2: true, neon: true, dotprod: true, fp16: true };
        (opts.ownkey_runtime, opts.nemo_dir, opts.no_speakers) = (None, None, None);
        opts.load_timeout = Duration::from_secs(10);
        opts.push_timeout = Duration::from_secs(10);
        let model_dir = opts.registry.own_dir(&opts.model);
        fs::create_dir_all(&model_dir).unwrap();
        fs::write(model_dir.join("model.gguf"), MODEL_BYTES).unwrap();
        Setup {
            _temp: temp,
            labels: SpeakerLabels::new(opts),
            runtime: RuntimeInfo {
                dir: cpu_dir,
                gpu_dir: Some(gpu_dir),
                location: RuntimeLocation::Voice,
                commit: String::new(),
            },
            model: Located { dir: model_dir, location: Location::Voice },
        }
    }

    fn gpu_dir(&self) -> &Path {
        self.runtime.gpu_dir.as_deref().unwrap()
    }

    fn open(&self) -> Box<dyn DiarStream> {
        let diarizer = self.labels.worker_diarizer(self.runtime.clone(), self.model.clone());
        diarizer.open().unwrap_or_else(|error| panic!("open failed: {error:?}"))
    }

    /// A GPU failure is never remembered as a runtime failure, which would keep labels off until
    /// Voice restarts.
    fn no_runtime_failure(&self) {
        let availability = self.labels.availability();
        assert!(!matches!(availability, Err(Unavailable::RuntimeFailed { .. })), "{availability:?}");
    }
}

/// `dir` received `count` loads, each for itself, on the GPU or in a worker with Vulkan disabled.
fn assert_loads(dir: &Path, gpu: bool, count: usize) {
    let log = fs::read_to_string(dir.join("loads.log")).unwrap_or_default();
    let loads: Vec<Value> = log.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(loads.len(), count, "loads from {}", dir.display());
    for load in loads {
        assert_eq!(load["runtime"], json!(dir));
        assert_eq!(load["gpu"], gpu);
        assert_eq!(load["vkDisabled"], if gpu { Value::Null } else { json!("*") });
    }
}

/// 10 frames of the fake's probabilities from frame 0, the answer to 1,600 samples.
fn check_frames(probs: &Probs) {
    assert_eq!((probs.first_frame, probs.frames, probs.speakers), (0, 10, SPEAKERS));
    let expected: Vec<f32> = (0..10).flat_map(|frame| (0..SPEAKERS).map(move |s| prob(frame, s))).collect();
    assert_eq!(probs.values, expected);
}

fn pcm() -> Vec<i16> {
    (0..1_600).map(|i| (i % 100) as i16).collect()
}

fn installed_runtime_follows_gpu_setting() {
    for gpu in [false, true] {
        let s = Setup::new(gpu);
        let mut stream = s.open();
        assert_eq!(stream.using_gpu(), gpu);
        check_frames(&stream.push(&pcm()).unwrap());
        assert_loads(s.gpu_dir(), true, usize::from(gpu));
        assert_loads(&s.runtime.dir, false, usize::from(!gpu));
    }
}

fn installed_vulkan_load_and_open_failures_retry_and_remember_cpu() {
    for marker in ["refuse-runtime", "crash-on-load", "fail-on-gpu-open", "gpu-fallback-cpu"] {
        let s = Setup::new(true);
        fs::write(s.gpu_dir().join(marker), b"").unwrap();
        for opens in 1..=2 {
            let mut stream = s.open();
            assert!(!stream.using_gpu(), "{marker}");
            check_frames(&stream.push(&pcm()).unwrap());
            assert_loads(s.gpu_dir(), true, 1);
            assert_loads(&s.runtime.dir, false, opens);
            s.no_runtime_failure();
        }
    }
}

fn installed_vulkan_push_failure_uses_cpu_on_reopen() {
    let s = Setup::new(true);
    fs::write(s.gpu_dir().join("fail-on-gpu-push"), b"").unwrap();
    assert_eq!(s.open().push(&pcm()).unwrap_err().kind, DiarErrorKind::Failed);
    assert_loads(&s.runtime.dir, false, 0);
    check_frames(&s.open().push(&pcm()).unwrap());
    assert_loads(s.gpu_dir(), true, 1);
    assert_loads(&s.runtime.dir, false, 1);
    s.no_runtime_failure();
}
