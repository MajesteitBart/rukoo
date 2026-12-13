//! The client for `rukoo-voice-local`, the local speech worker. The model runs in its own process so
//! a recognizer crash can't take dictation down; the worker starts on first use, unloads when idle
//! and restarts after a crash. A local model never falls back to the cloud: every failure is an error.

use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, TryLockError, Weak};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

#[cfg(windows)]
use super::job::Job;
use super::registry::{ModelRegistry, ModelSpec};
use crate::paths;
use crate::providers::http::seconds_text;
use crate::providers::{ErrorKind, Hints, ProviderError, Recognized, SpeechToText};
use crate::worker_process::WorkerProcess;

const MISSING_MODEL: &str = "Model missing. Download it in Settings > Transcription.";

#[derive(Clone, Debug)]
pub struct LocalOptions {
    /// None: `RUKOO_VOICE_LOCAL_EXE`, then `rukoo-voice-local` next to the running exe.
    pub worker_exe: Option<PathBuf>,
    pub registry: ModelRegistry,
    pub model: ModelSpec,
    /// Four threads outperformed two and all cores in Ownkey's measurements.
    pub threads: u32,
    /// Zero keeps the model loaded.
    pub idle_timeout: Duration,
    pub start_timeout: Duration,
    pub load_timeout: Duration,
    /// Allowed for a transcription on top of the audio's own length.
    pub transcribe_timeout: Duration,
}

impl LocalOptions {
    pub fn new(registry: ModelRegistry) -> LocalOptions {
        LocalOptions {
            worker_exe: None,
            registry,
            model: ModelSpec::orukeet(),
            threads: 4,
            idle_timeout: Duration::from_secs(20 * 60),
            start_timeout: Duration::from_secs(10),
            load_timeout: Duration::from_secs(180),
            transcribe_timeout: Duration::from_secs(60),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalState {
    #[default]
    Unloaded,
    Loading,
    Loaded,
    Error,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct LocalStatus {
    pub state: LocalState,
    /// The last load or transcription error; cleared by the next success.
    pub error: Option<String>,
    pub model_dir: Option<PathBuf>,
    /// A transcription or load is running or waiting.
    pub busy: bool,
    pub worker_pid: Option<u32>,
}

/// A transcription with Orukeet's word pieces, their start times and their lengths in seconds.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Timed {
    pub text: String,
    pub tokens: Vec<String>,
    pub timestamps: Vec<f64>,
    /// Aligned with `tokens`; empty when the worker doesn't send them.
    pub durations: Vec<f64>,
    pub ms: u64,
}

/// Dictionary words as sherpa-onnx hotwords: whitespace collapsed, empty terms dropped, and `/`
/// inside a term replaced by a space because `/` separates hotwords (`local_transcription.py:38-41`).
pub fn hotword_terms(vocabulary: &[String]) -> Vec<String> {
    vocabulary
        .iter()
        .map(|term| crate::cleanup::collapse_whitespace(term))
        .filter(|term| !term.is_empty())
        .map(|term| term.replace('/', " "))
        .collect()
}

/// The hotwords as the single string sherpa-onnx takes.
pub fn hotwords_string(vocabulary: &[String]) -> String {
    hotword_terms(vocabulary).join("/")
}

struct Worker {
    process: WorkerProcess,
    loaded: Option<PathBuf>,
    next_id: u64,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct Inner {
    options: Mutex<LocalOptions>,
    worker: Mutex<Option<Worker>>,
    status: Mutex<LocalStatus>,
    last_used: Mutex<Instant>,
    in_flight: AtomicUsize,
    closed: AtomicBool,
    stop: Arc<(Mutex<bool>, Condvar)>,
    #[cfg(windows)]
    job: Option<Job>,
}

impl Drop for Inner {
    fn drop(&mut self) {
        let (flag, wake) = &*self.stop;
        *lock(flag) = true;
        wake.notify_all();
        if let Some(worker) = lock(&self.worker).take() {
            worker.process.stop();
        }
    }
}

/// The local speech engine. Cheap to clone; every clone talks to the same worker.
#[derive(Clone)]
pub struct LocalEngine {
    inner: Arc<Inner>,
}

struct BusyGuard<'a>(&'a Inner);

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.in_flight.fetch_sub(1, Ordering::SeqCst);
        *lock(&self.0.last_used) = Instant::now();
    }
}

impl LocalEngine {
    pub fn new(options: LocalOptions) -> LocalEngine {
        let stop = Arc::new((Mutex::new(false), Condvar::new()));
        let inner = Arc::new(Inner {
            options: Mutex::new(options),
            worker: Mutex::new(None),
            status: Mutex::new(LocalStatus::default()),
            last_used: Mutex::new(Instant::now()),
            in_flight: AtomicUsize::new(0),
            closed: AtomicBool::new(false),
            stop: stop.clone(),
            #[cfg(windows)]
            job: Job::new(),
        });
        let weak = Arc::downgrade(&inner);
        let _ = thread::Builder::new().name("local-idle".into()).spawn(move || idle_loop(weak, stop));
        LocalEngine { inner }
    }

    pub fn status(&self) -> LocalStatus {
        let mut status = lock(&self.inner.status).clone();
        status.busy = self.inner.in_flight.load(Ordering::SeqCst) > 0;
        status
    }

    /// A model loaded from another folder is replaced on the next use.
    pub fn set_registry(&self, registry: ModelRegistry) {
        lock(&self.inner.options).registry = registry;
    }

    pub fn registry(&self) -> ModelRegistry {
        lock(&self.inner.options).registry.clone()
    }

    pub fn set_idle_timeout(&self, timeout: Duration) {
        lock(&self.inner.options).idle_timeout = timeout;
    }

    /// Loads the model now and waits, so Settings can check a model before dictation uses it.
    pub fn load(&self) -> Result<(), ProviderError> {
        self.with_worker(|_, _| Ok(()))
    }

    /// Loads the model in the background during a new recording; a failure shows in `status()`.
    pub fn preload(&self) {
        let engine = self.clone();
        let _ = thread::Builder::new().name("local-preload".into()).spawn(move || {
            let _ = engine.with_worker(|_, _| Ok(()));
        });
    }

    /// Stops the worker now, which frees the model's memory. The next use starts it again.
    pub fn unload(&self) {
        if let Some(worker) = lock(&self.inner.worker).take() {
            worker.process.stop();
        }
        self.set_state(LocalState::Unloaded, None, None, None);
    }

    /// Stops the worker for good; later calls fail. For quitting the app.
    pub fn shutdown(&self) {
        self.inner.closed.store(true, Ordering::SeqCst);
        self.unload();
    }

    /// A meeting window with its word timings. The caller has cut the audio already (at most 28 s
    /// plus context, as Ownkey's `transcribe_timed`), so the worker doesn't split it again at 15 s.
    pub fn transcribe_timed(&self, pcm: &[i16], hints: &Hints) -> Result<Timed, ProviderError> {
        self.transcribe_with(pcm, hints, false)
    }

    /// `split`: let the worker cut audio over 15 s itself, as dictation needs.
    fn transcribe_with(&self, pcm: &[i16], hints: &Hints, split: bool) -> Result<Timed, ProviderError> {
        let audio_seconds = pcm.len() as f64 / 16_000.0;
        let bytes: Vec<u8> = pcm.iter().flat_map(|sample| sample.to_le_bytes()).collect();
        let hotwords = hotword_terms(&hints.vocabulary);
        self.with_worker(|slot, options| {
            let worker = slot.as_mut().expect("with_worker provides a loaded worker");
            worker.next_id += 1;
            let id = worker.next_id;
            let timeout = options.transcribe_timeout + Duration::from_secs_f64(audio_seconds);
            let mut request =
                json!({"op": "transcribe", "id": id, "rate": 16000, "bytes": bytes.len(), "hotwords": hotwords});
            if !split {
                request["split"] = Value::Bool(false);
            }
            let reply = request_reply(slot, &request, &bytes, timeout)?;
            if reply.get("id").and_then(Value::as_u64) != Some(id) {
                drop(slot.take());
                return Err(protocol_error());
            }
            if reply.get("ok") != Some(&Value::Bool(true)) {
                let (kind, error) = refusal(&reply);
                return Err(ProviderError::new(
                    kind,
                    format!("Orukeet couldn't transcribe this recording: {}", error.trim()),
                ));
            }
            let list = |key: &str| reply.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
            Ok(Timed {
                text: reply.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_string(),
                tokens: list("tokens").iter().filter_map(Value::as_str).map(str::to_string).collect(),
                timestamps: list("timestamps").iter().filter_map(Value::as_f64).collect(),
                durations: list("durations").iter().filter_map(Value::as_f64).collect(),
                ms: reply.get("ms").and_then(Value::as_u64).unwrap_or(0),
            })
        })
    }

    /// Runs `job` with a started worker that has the model loaded.
    fn with_worker<T>(
        &self,
        job: impl FnOnce(&mut Option<Worker>, &LocalOptions) -> Result<T, ProviderError>,
    ) -> Result<T, ProviderError> {
        if self.inner.closed.load(Ordering::SeqCst) {
            return Err(ProviderError::provider("Local transcription is shutting down."));
        }
        self.inner.in_flight.fetch_add(1, Ordering::SeqCst);
        let _busy = BusyGuard(&self.inner);
        let mut slot = lock(&self.inner.worker);
        // Settings are copied so a Settings change doesn't wait for a long transcription.
        let options = lock(&self.inner.options).clone();
        let result = self.ensure_loaded(&mut slot, &options).and_then(|()| job(&mut slot, &options));
        let dir = slot.as_ref().and_then(|w| w.loaded.clone());
        let pid = slot.as_ref().map(|w| w.process.id());
        let state = if result.is_ok() || dir.is_some() { LocalState::Loaded } else { LocalState::Error };
        self.set_state(state, result.as_ref().err().map(|error| error.message.clone()), dir, pid);
        result
    }

    fn set_state(&self, state: LocalState, error: Option<String>, dir: Option<PathBuf>, pid: Option<u32>) {
        let mut status = lock(&self.inner.status);
        status.state = state;
        status.error = error;
        status.model_dir = dir;
        status.worker_pid = pid;
    }

    fn ensure_loaded(&self, slot: &mut Option<Worker>, options: &LocalOptions) -> Result<(), ProviderError> {
        if slot.as_mut().is_some_and(|worker| worker.process.exited()) {
            // It died while idle; a new one starts below.
            *slot = None;
        }
        let located = options
            .registry
            .locate(&options.model)
            .ok_or_else(|| ProviderError::new(ErrorKind::LocalMissingModel, MISSING_MODEL))?;
        if slot.as_ref().and_then(|w| w.loaded.as_deref()) == Some(located.dir.as_path()) {
            return Ok(());
        }
        lock(&self.inner.status).state = LocalState::Loading;
        options
            .registry
            .verify(&options.model, &located, &AtomicBool::new(false))
            .map_err(|error| ProviderError::new(ErrorKind::LocalMissingModel, error.message))?;
        if slot.is_none() {
            *slot = Some(self.spawn(options)?);
        }
        if slot.as_ref().is_some_and(|w| w.loaded.is_some()) {
            request_reply(slot, &json!({"op": "unload"}), &[], options.start_timeout)?;
            if let Some(worker) = slot.as_mut() {
                worker.loaded = None;
            }
        }
        let request = json!({
            "op": "load",
            "model": "orukeet",
            "dir": located.dir.display().to_string(),
            "threads": options.threads,
        });
        let reply = request_reply(slot, &request, &[], options.load_timeout)?;
        if reply.get("ok") != Some(&Value::Bool(true)) {
            let (kind, error) = refusal(&reply);
            let error = error.trim_end_matches('.');
            return Err(ProviderError::new(
                kind,
                format!("Could not load Orukeet: {error}. Try again in Settings > Transcription."),
            ));
        }
        if let Some(worker) = slot.as_mut() {
            worker.loaded = Some(located.dir);
        }
        Ok(())
    }

    fn spawn(&self, options: &LocalOptions) -> Result<Worker, ProviderError> {
        let exe = options.worker_exe.clone().or_else(paths::local_worker_exe).unwrap_or_default();
        if !exe.is_file() {
            return Err(ProviderError::provider(format!(
                "Voice's local speech worker is missing ({}). Reinstall Rukoo Voice.",
                exe.display()
            )));
        }
        let mut command = Command::new(&exe);
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        // The worker ends with Voice, also when Voice is hard-killed; Windows uses the job object.
        #[cfg(target_os = "macos")]
        command.env(super::parent::PARENT_PID, std::process::id().to_string());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // No console window flashing up from a tray app.
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let child = command
            .spawn()
            .map_err(|error| ProviderError::provider(format!("Couldn't start Voice's local speech worker: {error}")))?;
        #[cfg(windows)]
        if let Some(job) = &self.inner.job {
            job.assign(&child);
        }
        let process = WorkerProcess::attach(child, "local")
            .ok_or_else(|| ProviderError::provider("Couldn't start Voice's local speech worker."))?;
        let mut slot = Some(Worker { process, loaded: None, next_id: 0 });
        let reply = request_reply(&mut slot, &json!({"op": "ping"}), &[], options.start_timeout)?;
        if reply.get("ok") != Some(&Value::Bool(true)) {
            drop(slot.take());
            return Err(ProviderError::provider("Voice's local speech worker didn't start properly."));
        }
        Ok(slot.take().expect("the worker answered the ping"))
    }
}

impl SpeechToText for LocalEngine {
    fn transcribe(&self, pcm: &[i16], hints: &Hints) -> Result<Recognized, ProviderError> {
        let timed = self.transcribe_with(pcm, hints, true)?;
        Ok(Recognized { text: timed.text, language: None })
    }
}

fn protocol_error() -> ProviderError {
    ProviderError::provider("Voice's local speech worker sent an answer Voice couldn't read. Try again.")
}

/// A refusing worker's error kind and message.
fn refusal(reply: &Value) -> (ErrorKind, &str) {
    let kind = match reply.get("kind").and_then(Value::as_str) {
        Some("missing_model" | "bad_model") => ErrorKind::LocalMissingModel,
        _ => ErrorKind::Provider,
    };
    (kind, reply.get("error").and_then(Value::as_str).unwrap_or("unknown error"))
}

/// Sends one request and waits for its answer. A worker that crashed, hung or answered garbage
/// is ended and removed from `slot`, so the next request starts a new one.
fn request_reply(
    slot: &mut Option<Worker>,
    request: &Value,
    payload: &[u8],
    timeout: Duration,
) -> Result<Value, ProviderError> {
    let worker = slot.as_mut().expect("a running worker");
    match worker.process.exchange(request, payload, timeout) {
        Ok(line) => serde_json::from_str(&line).map_err(|_| {
            drop(slot.take());
            protocol_error()
        }),
        Err(RecvTimeoutError::Timeout) => {
            drop(slot.take());
            Err(ProviderError::new(
                ErrorKind::Timeout,
                format!("Orukeet didn't finish within {}. Try again.", seconds_text(timeout)),
            ))
        }
        Err(RecvTimeoutError::Disconnected) => {
            let tail = slot.as_ref().map(|worker| worker.process.stderr());
            drop(slot.take());
            // The worker is gone, so its stderr closes; wait briefly for its last words.
            let detail = tail
                .and_then(|tail| tail.last_line(Duration::from_secs(1)))
                .map(|line| format!(" ({})", line.chars().take(180).collect::<String>()))
                .unwrap_or_default();
            Err(ProviderError::provider(format!("Orukeet stopped unexpectedly{detail}. Try again.")))
        }
    }
}

fn idle_loop(weak: Weak<Inner>, stop: Arc<(Mutex<bool>, Condvar)>) {
    loop {
        let interval = {
            let Some(inner) = weak.upgrade() else { return };
            let timeout = lock(&inner.options).idle_timeout;
            unload_if_idle(&inner, timeout);
            if timeout.is_zero() {
                Duration::from_secs(1)
            } else {
                (timeout / 4).clamp(Duration::from_millis(50), Duration::from_secs(1))
            }
        };
        let (flag, wake) = &*stop;
        let stopped = lock(flag);
        if *stopped {
            return;
        }
        let (stopped, _) = wake.wait_timeout(stopped, interval).unwrap_or_else(|poisoned| poisoned.into_inner());
        if *stopped {
            return;
        }
    }
}

fn unload_if_idle(inner: &Inner, timeout: Duration) {
    if timeout.is_zero() || inner.in_flight.load(Ordering::SeqCst) > 0 || lock(&inner.last_used).elapsed() < timeout {
        return;
    }
    let mut slot = match inner.worker.try_lock() {
        Ok(slot) => slot,
        Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(TryLockError::WouldBlock) => return,
    };
    if let Some(worker) = slot.take() {
        // Stopping the process releases everything the model held, which unloading inside a
        // long-lived process can't promise.
        worker.process.stop();
        let mut status = lock(&inner.status);
        status.state = LocalState::Unloaded;
        status.model_dir = None;
        status.worker_pid = None;
    }
}
