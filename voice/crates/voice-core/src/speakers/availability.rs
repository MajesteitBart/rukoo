//! Whether speaker labels can run on this computer, answered without starting a process, and what
//! Voice remembers about failed workers until it restarts.

use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use serde::Serialize;

use super::api::{DiarError, DiarErrorKind, Diarizer};
use super::client::WorkerDiarizer;
use super::runtime::{self, RuntimeInfo};
use super::{cpu_features, CpuFeatures};
#[cfg(windows)]
use crate::local::Job;
use crate::local::{Located, ModelRegistry, ModelSpec};
use crate::paths;

/// The runtime is built for Windows on x86-64 and, with its own build, for macOS on Apple Silicon.
const PLATFORM_SUPPORTED: bool =
    cfg!(all(windows, target_arch = "x86_64")) || cfg!(all(target_os = "macos", target_arch = "aarch64"));

/// Why speaker labels can't run. Serialized with the Settings reason code in `code`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum Unavailable {
    /// Not Windows on x86-64 or macOS on Apple Silicon.
    Platform,
    Cpu {
        missing: Vec<String>,
    },
    /// No runtime folder verifies, or the worker program is missing.
    Runtime,
    /// This platform's runtime isn't in the manifest at all: macOS until its runtime is published.
    NotPublished,
    /// A worker refused or crashed loading the runtime or the model since Voice started.
    RuntimeFailed {
        detail: String,
    },
    /// The Nemotron model isn't installed.
    Model,
    /// The model failed its check since Voice started.
    ModelDamaged {
        detail: String,
    },
}

impl Unavailable {
    /// The Settings reason code: the same string as the serialized `code`.
    pub fn code(&self) -> &'static str {
        match self {
            Unavailable::Platform => "platform",
            Unavailable::Cpu { .. } => "cpu",
            Unavailable::Runtime => "runtime",
            Unavailable::NotPublished => "notPublished",
            Unavailable::RuntimeFailed { .. } => "runtimeFailed",
            Unavailable::Model => "model",
            Unavailable::ModelDamaged { .. } => "modelDamaged",
        }
    }
}

impl fmt::Display for Unavailable {
    /// English, for logs. Settings shows its own text for each code.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Unavailable::Platform if cfg!(target_os = "macos") => {
                f.write_str("Speaker labels need Windows on an Intel or AMD PC, or an Apple Silicon Mac.")
            }
            Unavailable::Platform => f.write_str("Speaker labels work on Windows only."),
            Unavailable::Cpu { missing } => {
                write!(f, "This processor lacks {}, which speaker labels need.", missing.join(", "))
            }
            Unavailable::Runtime => f.write_str("The speaker label runtime is missing."),
            Unavailable::NotPublished => {
                f.write_str("Speaker labels aren't available on this platform yet: its NeMo runtime isn't published.")
            }
            Unavailable::RuntimeFailed { detail } | Unavailable::ModelDamaged { detail } => f.write_str(detail),
            Unavailable::Model => f.write_str("The speaker model isn't downloaded."),
        }
    }
}

/// How [`SpeakerLabels`] finds and runs the worker.
#[derive(Clone, Debug)]
pub struct SpeakerOptions {
    /// Request GPU acceleration for newly opened worker streams.
    pub gpu: bool,
    /// None: `RUKOO_VOICE_SPEAKERS_EXE`, then `rukoo-voice-speakers` next to the running exe.
    pub worker_exe: Option<PathBuf>,
    /// The folder the runtime is looked for in, as `nemo_speech\`.
    pub exe_dir: PathBuf,
    pub registry: ModelRegistry,
    pub dev_mode: bool,
    pub start_timeout: Duration,
    pub load_timeout: Duration,
    pub push_timeout: Duration,
    pub finish_timeout: Duration,
    /// Nemotron 3 Diarization. Tests use a small stand-in.
    pub model: ModelSpec,
    /// This processor's features. Tests simulate an older processor.
    pub cpu: CpuFeatures,
    /// `RUKOO_VOICE_NEMO_DIR` when the options were made; read in development mode only.
    pub nemo_dir: Option<PathBuf>,
    /// The installed Ownkey's runtime folder, read only; `None` never looks there.
    pub ownkey_runtime: Option<PathBuf>,
    /// `RUKOO_VOICE_TEST_NO_SPEAKERS`: `cpu`, `runtime` or `model` forces that answer in development mode.
    pub no_speakers: Option<String>,
}

impl SpeakerOptions {
    pub fn new(exe_dir: impl Into<PathBuf>, registry: ModelRegistry) -> SpeakerOptions {
        SpeakerOptions {
            gpu: false,
            worker_exe: None,
            exe_dir: exe_dir.into(),
            registry,
            dev_mode: false,
            start_timeout: Duration::from_secs(10),
            load_timeout: Duration::from_secs(60),
            push_timeout: Duration::from_secs(30),
            finish_timeout: Duration::from_secs(60),
            model: ModelSpec::nemotron(),
            cpu: cpu_features(),
            nemo_dir: paths::env_var(paths::NEMO_DIR_ENV).map(PathBuf::from),
            ownkey_runtime: paths::ownkey_nemo_runtime(),
            no_speakers: paths::env_var(paths::NO_SPEAKERS_ENV),
        }
    }

    pub fn worker(&self) -> Option<PathBuf> {
        self.worker_exe.clone().or_else(paths::speakers_worker_exe)
    }

    fn forced(&self) -> Option<Unavailable> {
        match self.no_speakers.as_deref().map(str::trim).filter(|_| self.dev_mode) {
            Some("cpu") => Some(Unavailable::Cpu {
                missing: CpuFeatures::default().missing().into_iter().map(String::from).collect(),
            }),
            Some("runtime") => Some(Unavailable::Runtime),
            Some("model") => Some(Unavailable::Model),
            _ => None,
        }
    }
}

/// One per process: answers whether labels can run and opens diarizers for meetings.
#[derive(Clone)]
pub struct SpeakerLabels {
    inner: Arc<Inner>,
}

struct Inner {
    opts: Mutex<SpeakerOptions>,
    memory: Mutex<Memory>,
    /// Every worker goes in here, so none outlives Voice.
    #[cfg(windows)]
    job: Option<Job>,
}

/// What failed since Voice started.
#[derive(Default)]
struct Memory {
    runtime_failed: Option<String>,
    damaged: Option<Damaged>,
    gpu_failed: bool,
}

/// A model that failed its check, as long as its files stay as they were.
struct Damaged {
    dir: PathBuf,
    files: Vec<Option<(u64, Option<SystemTime>)>>,
    detail: String,
}

/// Each pinned file's size and modification time, so a new download clears the memory.
fn file_stamps(spec: &ModelSpec, dir: &Path) -> Vec<Option<(u64, Option<SystemTime>)>> {
    spec.files
        .iter()
        .map(|file| fs::symlink_metadata(dir.join(&file.name)).ok().map(|meta| (meta.len(), meta.modified().ok())))
        .collect()
}

impl SpeakerLabels {
    pub fn new(opts: SpeakerOptions) -> SpeakerLabels {
        SpeakerLabels {
            inner: Arc::new(Inner {
                opts: Mutex::new(opts),
                memory: Mutex::new(Memory::default()),
                #[cfg(windows)]
                job: Job::new(),
            }),
        }
    }

    /// Whether labels can run now: platform, processor, remembered failures, runtime and model.
    /// Starts no process; the model's hash is checked when a meeting opens a stream.
    pub fn availability(&self) -> Result<RuntimeInfo, Unavailable> {
        let opts = self.options();
        if let Some(forced) = opts.forced() {
            return Err(forced);
        }
        if !PLATFORM_SUPPORTED {
            return Err(Unavailable::Platform);
        }
        let missing = opts.cpu.missing();
        if !missing.is_empty() {
            return Err(Unavailable::Cpu { missing: missing.into_iter().map(String::from).collect() });
        }
        if let Some(detail) = self.memory().runtime_failed.clone() {
            return Err(Unavailable::RuntimeFailed { detail });
        }
        let runtime = find_runtime(&opts)?;
        let model = opts.registry.locate(&opts.model).ok_or(Unavailable::Model)?;
        if let Some(detail) = self.damaged(&opts.model, &model.dir) {
            return Err(Unavailable::ModelDamaged { detail });
        }
        Ok(runtime)
    }

    pub fn diarizer(&self) -> Result<Arc<dyn Diarizer>, Unavailable> {
        let runtime = self.availability()?;
        let opts = self.options();
        let model = opts.registry.locate(&opts.model).ok_or(Unavailable::Model)?;
        Ok(self.worker_diarizer(runtime, model))
    }

    /// A diarizer on this runtime and model without the lookup, for tests with a fake worker.
    #[doc(hidden)]
    pub fn worker_diarizer(&self, runtime: RuntimeInfo, model: Located) -> Arc<dyn Diarizer> {
        Arc::new(WorkerDiarizer { labels: self.clone(), runtime, model })
    }

    pub fn set_gpu(&self, enabled: bool) {
        lock(&self.inner.opts).gpu = enabled;
    }

    pub fn set_registry(&self, registry: ModelRegistry) {
        lock(&self.inner.opts).registry = registry;
    }

    pub(super) fn options(&self) -> SpeakerOptions {
        lock(&self.inner.opts).clone()
    }

    fn memory(&self) -> MutexGuard<'_, Memory> {
        lock(&self.inner.memory)
    }

    /// The GPU failed since Voice started: retries and new streams use the CPU without using up retries.
    pub(super) fn remember_gpu_failure(&self) {
        self.memory().gpu_failed = true;
    }

    pub(super) fn gpu_failed(&self) -> bool {
        self.memory().gpu_failed
    }

    /// Remembers that the runtime can't run here, until Voice restarts. The first reason stays.
    pub(super) fn remember_runtime_failure(&self, detail: &str) {
        self.memory().runtime_failed.get_or_insert_with(|| detail.to_string());
    }

    /// Remembers a model that failed its check, while its files stay as they are.
    pub(super) fn remember_damaged_model(&self, spec: &ModelSpec, model: &Located, detail: &str) {
        self.memory().damaged =
            Some(Damaged { dir: model.dir.clone(), files: file_stamps(spec, &model.dir), detail: detail.to_string() });
    }

    /// The remembered check failure for this model folder, if its files haven't changed since.
    fn damaged(&self, spec: &ModelSpec, dir: &Path) -> Option<String> {
        let mut memory = self.memory();
        let damaged = memory.damaged.as_ref()?;
        if damaged.dir != dir {
            return None;
        }
        if damaged.files != file_stamps(spec, dir) {
            // Replaced since, for example downloaded again: check it afresh.
            memory.damaged = None;
            return None;
        }
        Some(damaged.detail.clone())
    }

    /// Why a stream must not start, from what Voice remembers.
    pub(super) fn refusal(&self, spec: &ModelSpec, model: &Located) -> Option<DiarError> {
        if let Some(detail) = self.memory().runtime_failed.clone() {
            return Some(DiarError::new(DiarErrorKind::Runtime, detail));
        }
        self.damaged(spec, &model.dir).map(|detail| DiarError::new(DiarErrorKind::Model, detail))
    }

    #[cfg(windows)]
    pub(super) fn adopt(&self, child: &std::process::Child) {
        if let Some(job) = &self.inner.job {
            job.assign(child);
        }
    }
}

/// The runtime folder, and only when the worker program exists too. On macOS a manifest that pins
/// no files means the runtime isn't published, and "reinstall" would send the user after a file
/// that doesn't exist.
fn find_runtime(opts: &SpeakerOptions) -> Result<RuntimeInfo, Unavailable> {
    let manifest = runtime::manifest();
    if opts.worker().is_some_and(|exe| exe.is_file()) {
        let dev = opts.nemo_dir.as_deref().filter(|_| opts.dev_mode);
        if let Some(runtime) = runtime::locate_in(&opts.exe_dir, dev, opts.ownkey_runtime.as_deref(), manifest) {
            return Ok(runtime);
        }
    }
    if cfg!(target_os = "macos") && manifest.files().is_empty() {
        return Err(Unavailable::NotPublished);
    }
    Err(Unavailable::Runtime)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
