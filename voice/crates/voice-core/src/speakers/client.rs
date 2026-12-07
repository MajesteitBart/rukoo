//! The client for the `rukoo-voice-speakers` worker: one process per stream, in the kill-on-close
//! job on Windows and watching its parent on macOS, at below-normal priority. The protocol is
//! voice-local's framing: a JSON request line on stdin (raw audio bytes after one that names
//! `bytes`), a JSON reply line per request on stdout, logs on stderr. A worker that crashes, hangs
//! or answers garbage is ended; the follower in voice-meetings decides whether to start a new one.

use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};

use super::api::{
    DiarError, DiarErrorKind, DiarStream, Diarizer, Probs, StreamGeometry, CHUNK_FRAMES, RIGHT_CONTEXT_FRAMES,
};
use super::availability::SpeakerLabels;
use super::runtime::{locate_in, manifest, RuntimeInfo};
use crate::local::{Located, ModelErrorKind, ModelSpec};
use crate::providers::http::seconds_text;
use crate::worker_process::WorkerProcess;

/// The worker takes at most 10 s of audio (320,000 bytes) per request; longer pushes are split.
const MAX_PUSH_SAMPLES: usize = 160_000;
const SAMPLE_RATE: u32 = 16_000;
/// Nemotron 3 Diarization's live streaming geometry: [`CHUNK_FRAMES`] frames of
/// 80 ms per chunk and [`RIGHT_CONTEXT_FRAMES`] of right context.
const PRESET: &str = "v3-streaming";

/// Opens streams in fresh workers with one verified runtime and model.
pub(crate) struct WorkerDiarizer {
    pub(crate) labels: SpeakerLabels,
    pub(crate) runtime: RuntimeInfo,
    pub(crate) model: Located,
}

impl Diarizer for WorkerDiarizer {
    fn open(&self) -> Result<Box<dyn DiarStream>, DiarError> {
        let opts = self.labels.options();
        if let Some(refusal) = self.labels.refusal(&opts.model, &self.model) {
            return Err(refusal);
        }
        let missing = opts.cpu.missing();
        if !missing.is_empty() {
            return Err(DiarError::new(DiarErrorKind::Cpu, format!("This processor lacks {}.", missing.join(", "))));
        }
        // Hashed once, then trusted through the stamp while the file stays the same.
        if let Err(error) = opts.registry.verify(&opts.model, &self.model, &AtomicBool::new(false)) {
            return Err(match error.kind {
                ModelErrorKind::Damaged => {
                    self.labels.remember_damaged_model(&opts.model, &self.model, &error.message);
                    DiarError::new(DiarErrorKind::Model, error.message)
                }
                ModelErrorKind::Missing => DiarError::new(DiarErrorKind::Model, error.message),
                _ => DiarError::new(DiarErrorKind::Failed, error.message),
            });
        }
        let exe = opts.worker().unwrap_or_default();
        if !exe.is_file() {
            let message =
                format!("Voice's speaker label worker is missing ({}). Reinstall Rukoo Voice.", exe.display());
            self.labels.remember_runtime_failure(&message);
            return Err(DiarError::new(DiarErrorKind::Runtime, message));
        }
        let spawn = |disable_vulkan: bool| -> Result<_, DiarError> {
            let mut slot = Some(Worker::spawn(&exe, &self.labels, disable_vulkan)?);
            call(&mut slot, "ping", json!({}), &[], opts.start_timeout)?;
            Ok(slot)
        };
        let load = |slot: &mut Option<Worker>, runtime: &RuntimeInfo, gpu: bool| {
            let request = json!({
                "runtime": runtime.dir.display().to_string(),
                "dllDirs": runtime.dll_dirs().iter().map(|dir| dir.display().to_string()).collect::<Vec<_>>(),
                "model": self.model.dir.join(gguf_name(&opts.model)).display().to_string(),
                "gpu": gpu,
                "preset": PRESET,
                "chunkFrames": CHUNK_FRAMES,
                "rightContextFrames": RIGHT_CONTEXT_FRAMES,
            });
            call(slot, "load", request, &[], opts.load_timeout)
        };
        let locate = || locate_in(&opts.exe_dir, None, opts.ownkey_runtime.as_deref(), manifest());
        // On CPU, prefer a verified CPU-only runtime over a Vulkan-enabled folder so ggml never
        // enumerates or registers Vulkan drivers on the CPU path: the CPU folder next to a Vulkan
        // sibling, else another verified folder without a GPU backend.
        let cpu_runtime = || -> RuntimeInfo {
            if self.runtime.gpu_dir.is_some() {
                return self.runtime.cpu_runtime();
            }
            if self.runtime.has_gpu_backend() {
                let cpu_only = locate().map(|rt| rt.cpu_runtime());
                if let Some(cpu_only) = cpu_only.filter(|rt| rt.dir != self.runtime.dir && !rt.has_gpu_backend()) {
                    return cpu_only;
                }
            }
            self.runtime.clone()
        };
        // Remembers the GPU failure and loads `runtime` in a fresh CPU worker.
        let restart_on_cpu = |slot: &mut Option<Worker>, why: String, runtime: RuntimeInfo| {
            self.labels.remember_gpu_failure();
            eprintln!("{why}");
            drop(slot.take());
            *slot = spawn(true)?;
            load(slot, &runtime, false).map_err(|error| self.load_failed(&runtime, error))
        };
        let want_gpu = opts.gpu && !self.labels.gpu_failed();
        let initial_runtime = if want_gpu { self.runtime.gpu_runtime() } else { cpu_runtime() };
        let mut slot = spawn(!want_gpu)?;
        let (loaded, mut using_gpu) = match load(&mut slot, &initial_runtime, want_gpu) {
            Ok(loaded) => {
                let using_gpu = loaded.get("gpu").and_then(Value::as_bool).unwrap_or(want_gpu);
                // A worker that fell back to CPU inside the Vulkan folder moves to the CPU folder.
                match (want_gpu && !using_gpu).then(cpu_runtime).filter(|rt| rt.dir != initial_runtime.dir) {
                    Some(runtime) => {
                        let why = "voice: GPU speaker initialization fell back to CPU, restarting on CPU runtime";
                        (restart_on_cpu(&mut slot, why.into(), runtime)?, false)
                    }
                    None => (loaded, using_gpu),
                }
            }
            Err(error) if want_gpu => {
                // A failed model creation already retried inside the worker. A missing Vulkan
                // loader needs the CPU folder, and a driver that killed the worker a fresh CPU process.
                let runtime = cpu_runtime();
                let retry = matches!(error.kind, DiarErrorKind::Crashed | DiarErrorKind::Timeout)
                    || (error.kind == DiarErrorKind::Runtime && runtime.dir != initial_runtime.dir);
                if !retry {
                    return Err(self.load_failed(&initial_runtime, error));
                }
                let why = format!("voice: GPU speaker worker unavailable ({}), restarting on CPU", error.message);
                (restart_on_cpu(&mut slot, why, runtime)?, false)
            }
            Err(error) => return Err(self.load_failed(&initial_runtime, error)),
        };
        let mut geometry = geometry_of(&loaded)?;
        if let Err(error) = call(&mut slot, "open", json!({}), &[], opts.start_timeout) {
            if !(using_gpu && gpu_suspect(&error)) {
                return Err(error);
            }
            let why = format!("voice: GPU speaker worker failed to open stream ({}), restarting on CPU", error.message);
            geometry = geometry_of(&restart_on_cpu(&mut slot, why, cpu_runtime())?)?;
            call(&mut slot, "open", json!({}), &[], opts.start_timeout)?;
            using_gpu = false;
        }
        Ok(Box::new(WorkerStream {
            labels: self.labels.clone(),
            worker: slot,
            geometry,
            using_gpu,
            push_timeout: opts.push_timeout,
            finish_timeout: opts.finish_timeout,
            next_frame: 0,
            finished: false,
        }))
    }
}

impl WorkerDiarizer {
    /// A load that can never work here is remembered until Voice restarts: the runtime or model
    /// refused, the processor lacks a feature, or the worker died while loading.
    fn load_failed(&self, runtime: &RuntimeInfo, error: DiarError) -> DiarError {
        let message = match error.kind {
            // Both already say what happened: the missing feature, or the worker's last words.
            DiarErrorKind::Cpu | DiarErrorKind::Crashed => error.message.clone(),
            DiarErrorKind::Runtime => {
                format!("Couldn't load the speaker label runtime from {}: {}", runtime.dir.display(), error.message)
            }
            DiarErrorKind::Model => format!("Couldn't load the speaker model: {}", error.message),
            _ => return error,
        };
        self.labels.remember_runtime_failure(&message);
        DiarError::new(error.kind, message)
    }
}

fn geometry_of(loaded: &Value) -> Result<StreamGeometry, DiarError> {
    let speakers = loaded.get("speakers").and_then(Value::as_u64).unwrap_or(0) as usize;
    let seconds_per_frame = loaded.get("secondsPerFrame").and_then(Value::as_f64).unwrap_or(0.0);
    if speakers == 0 || !(seconds_per_frame > 0.0 && seconds_per_frame.is_finite()) {
        return Err(garbage());
    }
    Ok(StreamGeometry { speakers, seconds_per_frame })
}

/// A failure a GPU worker may have caused, so a CPU worker is worth a try.
fn gpu_suspect(error: &DiarError) -> bool {
    matches!(
        error.kind,
        DiarErrorKind::Crashed | DiarErrorKind::Timeout | DiarErrorKind::Runtime | DiarErrorKind::Failed
    )
}

/// The model file the worker loads: the GGUF of the spec.
fn gguf_name(spec: &ModelSpec) -> &str {
    let gguf = spec.files.iter().find(|file| file.name.ends_with(".gguf"));
    gguf.or(spec.files.first()).map_or("", |file| file.name.as_str())
}

/// One open stream in its own worker.
struct WorkerStream {
    /// Keeps the kill-on-close job open while the stream lives, even when the caller has let go of
    /// the diarizer, and records GPU failures so the follower's retry opens on CPU.
    labels: SpeakerLabels,
    worker: Option<Worker>,
    geometry: StreamGeometry,
    using_gpu: bool,
    push_timeout: Duration,
    finish_timeout: Duration,
    /// The frame after the last one returned.
    next_frame: u64,
    finished: bool,
}

impl WorkerStream {
    fn empty(&self) -> Probs {
        Probs { first_frame: self.next_frame, frames: 0, speakers: self.geometry.speakers, values: Vec::new() }
    }

    /// Adds one reply's frames to `into`. The frames must continue where the last ones ended:
    /// the worker reports dropped frames as `behind`, so a gap or an overlap means it lost track.
    fn take_frames(&mut self, reply: &Value, into: &mut Probs) -> Result<(), DiarError> {
        let first = reply.get("first").and_then(Value::as_u64);
        let frames = reply.get("frames").and_then(Value::as_u64);
        let encoded = reply.get("probs").and_then(Value::as_str).unwrap_or("");
        let decoded = base64::engine::general_purpose::STANDARD.decode(encoded);
        let (Some(first), Some(frames), Ok(bytes)) = (first, frames, decoded) else {
            return Err(self.garbage());
        };
        let expected = usize::try_from(frames)
            .ok()
            .and_then(|frames| frames.checked_mul(self.geometry.speakers))
            .and_then(|values| values.checked_mul(4));
        if expected != Some(bytes.len()) {
            return Err(self.garbage());
        }
        if frames == 0 {
            return Ok(());
        }
        let Some(next_frame) = first.checked_add(frames).filter(|_| first == self.next_frame) else {
            return Err(self.garbage());
        };
        if into.frames == 0 {
            into.first_frame = first;
        }
        into.frames += frames as usize;
        into.values.extend(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])));
        self.next_frame = next_frame;
        Ok(())
    }

    /// Ends the worker after an answer Voice can't use.
    fn garbage(&mut self) -> DiarError {
        drop(self.worker.take());
        garbage()
    }

    fn check_open(&self) -> Result<(), DiarError> {
        if self.finished {
            return Err(DiarError::new(DiarErrorKind::Failed, "This speaker label stream is finished."));
        }
        Ok(())
    }

    /// [`call`] and [`Self::take_frames`] of its reply, remembering a failure of either a GPU
    /// worker may have caused, so the next stream opens on CPU.
    fn exchange(
        &mut self,
        op: &str,
        request: Value,
        payload: &[u8],
        timeout: Duration,
        into: &mut Probs,
    ) -> Result<(), DiarError> {
        let result =
            call(&mut self.worker, op, request, payload, timeout).and_then(|reply| self.take_frames(&reply, into));
        result.inspect_err(|error| {
            if self.using_gpu && gpu_suspect(error) {
                self.labels.remember_gpu_failure();
                eprintln!("voice: GPU speaker worker failed during inference ({}), falling back to CPU", error.message);
            }
        })
    }
}

impl DiarStream for WorkerStream {
    fn geometry(&self) -> StreamGeometry {
        self.geometry
    }

    fn push(&mut self, pcm: &[i16]) -> Result<Probs, DiarError> {
        self.check_open()?;
        let mut probs = self.empty();
        for chunk in pcm.chunks(MAX_PUSH_SAMPLES) {
            let bytes: Vec<u8> = chunk.iter().flat_map(|sample| sample.to_le_bytes()).collect();
            let request = json!({"rate": SAMPLE_RATE, "bytes": bytes.len()});
            self.exchange("push", request, &bytes, self.push_timeout, &mut probs)?;
        }
        Ok(probs)
    }

    fn finish(&mut self) -> Result<Probs, DiarError> {
        self.check_open()?;
        self.finished = true;
        let mut probs = self.empty();
        self.exchange("finish", json!({}), &[], self.finish_timeout, &mut probs)?;
        Ok(probs)
    }

    fn worker_pid(&self) -> Option<u32> {
        self.worker.as_ref().map(|worker| worker.process.id())
    }

    fn using_gpu(&self) -> bool {
        self.using_gpu
    }
}

impl Drop for WorkerStream {
    fn drop(&mut self) {
        if let Some(worker) = self.worker.take() {
            worker.process.stop();
        }
    }
}

struct Worker {
    process: WorkerProcess,
    next_id: u64,
}

impl Worker {
    fn spawn(exe: &Path, labels: &SpeakerLabels, disable_vulkan: bool) -> Result<Worker, DiarError> {
        let mut command = Command::new(exe);
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if disable_vulkan {
            // Suppress Vulkan driver loading and ggml Vulkan device registration on CPU retries
            // so a broken Vulkan driver cannot crash device enumeration inside a Vulkan build.
            command.env("GGML_VK_VISIBLE_DEVICES", "").env("VK_LOADER_DRIVERS_DISABLE", "*");
        }
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::process::CommandExt;
            // The worker ends with Voice, also when Voice is hard-killed.
            command.env(crate::local::parent::PARENT_PID, std::process::id().to_string());
            // Below normal, like the Windows priority class: recognition and dictation come first
            // when the processor is busy. A refused call keeps the default priority.
            // SAFETY: setpriority is async-signal-safe, which is all a child may do between fork
            // and exec.
            unsafe {
                command.pre_exec(|| {
                    let _ = libc::setpriority(libc::PRIO_PROCESS, 0, 10);
                    Ok(())
                });
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // No console window from a tray app, and meetings' recognition and dictation come
            // first when the processor is busy.
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
            command.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
        }
        let child = command.spawn().map_err(|error| {
            DiarError::new(DiarErrorKind::Failed, format!("Couldn't start Voice's speaker label worker: {error}"))
        })?;
        #[cfg(windows)]
        labels.adopt(&child);
        #[cfg(not(windows))]
        let _ = labels;
        let process = WorkerProcess::attach(child, "speakers")
            .ok_or_else(|| DiarError::new(DiarErrorKind::Failed, "Couldn't start Voice's speaker label worker."))?;
        Ok(Worker { process, next_id: 0 })
    }
}

fn garbage() -> DiarError {
    DiarError::new(DiarErrorKind::Failed, "Voice's speaker label worker sent an answer Voice couldn't read.")
}

/// Sends one request and waits for its answer. A refusal keeps the worker running; a worker that
/// crashed, hung or answered garbage is ended and removed from `slot`.
fn call(
    slot: &mut Option<Worker>,
    op: &str,
    mut request: Value,
    payload: &[u8],
    timeout: Duration,
) -> Result<Value, DiarError> {
    let Some(worker) = slot.as_mut() else {
        return Err(DiarError::new(DiarErrorKind::Crashed, "Voice's speaker label worker isn't running."));
    };
    worker.next_id += 1;
    let id = worker.next_id;
    request["op"] = json!(op);
    request["id"] = json!(id);
    let line = match worker.process.exchange(&request, payload, timeout) {
        Ok(line) => line,
        Err(RecvTimeoutError::Timeout) => {
            drop(slot.take());
            return Err(DiarError::new(
                DiarErrorKind::Timeout,
                format!("Voice's speaker label worker didn't answer within {}.", seconds_text(timeout)),
            ));
        }
        Err(RecvTimeoutError::Disconnected) => {
            let tail = slot.as_ref().map(|worker| worker.process.stderr());
            drop(slot.take());
            // The worker is gone, so its stderr closes; wait briefly for its last words.
            let detail = tail
                .and_then(|tail| tail.last_line(Duration::from_secs(1)))
                .map(|line| format!(" ({})", line.chars().take(180).collect::<String>()))
                .unwrap_or_default();
            return Err(DiarError::new(
                DiarErrorKind::Crashed,
                format!("Voice's speaker label worker stopped unexpectedly{detail}."),
            ));
        }
    };
    let reply = match serde_json::from_str::<Value>(&line) {
        Ok(reply) if reply.get("id").and_then(Value::as_u64) == Some(id) => reply,
        _ => {
            drop(slot.take());
            return Err(garbage());
        }
    };
    if reply.get("ok") != Some(&Value::Bool(true)) {
        let error = reply.get("error").and_then(Value::as_str).map(str::trim).filter(|error| !error.is_empty());
        let kind = match reply.get("kind").and_then(Value::as_str) {
            Some("cpu") => DiarErrorKind::Cpu,
            Some("runtime") => DiarErrorKind::Runtime,
            Some("model") => DiarErrorKind::Model,
            Some("behind") => DiarErrorKind::Behind,
            _ => DiarErrorKind::Failed,
        };
        return Err(DiarError::new(kind, error.unwrap_or("unknown error")));
    }
    Ok(reply)
}
