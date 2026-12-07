//! NeMo-Speech.cpp's diarization C ABI (`diar.h` and `asr.h` at the commit `nemo-runtime/manifest.json`
//! pins), loaded at run time and never unloaded. The model must outlive its streams, a stream is used from
//! one thread, and `nemo_speech_asr_last_error()` holds the reason for this thread's last failure.
//! Windows searches the DLL's own folder first and pins the system DLLs from System32; on macOS the
//! worker's `disable-library-validation` entitlement lets it load dylibs another team signed.

use std::ffi::{c_char, c_void, CStr, CString};
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr;

#[cfg(windows)]
use windows::core::{PCSTR, PCWSTR};
#[cfg(windows)]
use windows::Win32::Foundation::HMODULE;
#[cfg(windows)]
use windows::Win32::System::Diagnostics::Debug::{
    SetThreadErrorMode, SEM_FAILCRITICALERRORS, SEM_NOOPENFILEERRORBOX, THREAD_ERROR_MODE,
};
#[cfg(windows)]
use windows::Win32::System::LibraryLoader::{
    AddDllDirectory, GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
    LOAD_LIBRARY_SEARCH_USER_DIRS,
};

use crate::backend::{check_cpu, Frames, SAMPLE_RATE};
use crate::cpu;
use crate::protocol::{ErrorKind, Failure};

#[cfg(windows)]
type Module = HMODULE;
#[cfg(not(windows))]
type Module = *mut c_void;

/// The library with the C ABI, which imports the ggml libraries next to it.
#[cfg(windows)]
pub const LIBRARY: &str = "nemo_speech_asr_c.dll";
#[cfg(not(windows))]
pub const LIBRARY: &str = "libnemo_speech_asr_c.dylib";

/// The system DLLs `build.ps1` lets the runtime import (`api-ms-win-crt-*` resolve to ucrtbase). kernel32 and
/// advapi32 are KnownDLLs; dbghelp and ucrtbase the loader finds by search, starting in the runtime folder.
#[cfg(windows)]
const SYSTEM_IMPORTS: [&str; 4] = ["kernel32.dll", "advapi32.dll", "dbghelp.dll", "ucrtbase.dll"];

/// `nemo_speech_asr_status`: 0 is success.
type Status = i32;
const OK: Status = 0;

/// `nemo_speech_diar_model_config` (`diar.h:30-49`).
#[repr(C)]
#[derive(Debug)]
struct DiarModelConfig {
    size: usize,
    model_path: *const c_char,
    gpu: i32,
    preset: *const c_char,
    chunk_frames: i32,
    right_context_frames: i32,
    left_context_frames: i32,
    fifo_frames: i32,
    spkcache_frames: i32,
    update_period_frames: i32,
}
const _: () = assert!(std::mem::size_of::<DiarModelConfig>() == 56);

/// `nemo_speech_diar_segment` (`diar.h:66-70`).
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Segment {
    pub start_time: f64,
    pub end_time: f64,
    /// 1-based.
    pub speaker: i32,
}

type OfflineF32 = unsafe extern "C" fn(*mut c_void, *const f32, usize, i32, *mut *mut c_void) -> Status;

/// The exports the worker calls, as the pinned header declares them.
pub struct Runtime {
    create: unsafe extern "C" fn(*const DiarModelConfig, *mut *mut c_void) -> Status,
    destroy: unsafe extern "C" fn(*mut c_void),
    num_speakers: unsafe extern "C" fn(*const c_void) -> i32,
    seconds_per_frame: unsafe extern "C" fn(*const c_void) -> f64,
    stream_open: unsafe extern "C" fn(*mut c_void, *mut *mut c_void) -> Status,
    stream_push_f32: unsafe extern "C" fn(*mut c_void, *const f32, usize, i32) -> Status,
    stream_finish: unsafe extern "C" fn(*mut c_void) -> Status,
    stream_close: unsafe extern "C" fn(*mut c_void),
    frame_count: unsafe extern "C" fn(*const c_void) -> i64,
    frame_probs_start: unsafe extern "C" fn(*const c_void) -> i64,
    frame_probs: unsafe extern "C" fn(*const c_void, *mut f32, usize) -> Status,
    segments: unsafe extern "C" fn(*const c_void, *const c_void, *mut Segment, usize, *mut usize) -> Status,
    last_error: unsafe extern "C" fn() -> *const c_char,
    version: Option<unsafe extern "C" fn() -> *const c_char>,
}

/// A path as the NUL-terminated UTF-16 Windows takes.
#[cfg(windows)]
fn wide(path: &std::ffi::OsStr) -> Vec<u16> {
    path.encode_wide().chain(std::iter::once(0)).collect()
}

fn runtime_failure(message: impl Into<String>) -> Failure {
    Failure::new(ErrorKind::Runtime, message)
}

/// Looks an export up and casts it to `T`, which must be the export's function pointer type in the header.
#[cfg(windows)]
unsafe fn symbol<T: Copy>(module: Module, name: &'static str) -> Option<T> {
    debug_assert_eq!(std::mem::size_of::<T>(), std::mem::size_of::<usize>());
    let c_name = CString::new(name).expect("export names have no NUL");
    let address = unsafe { GetProcAddress(module, PCSTR(c_name.as_ptr().cast())) }?;
    Some(unsafe { std::mem::transmute_copy(&address) })
}

/// Looks an export up and casts it to `T`, which must be the export's function pointer type in the header.
#[cfg(not(windows))]
unsafe fn symbol<T: Copy>(module: Module, name: &'static str) -> Option<T> {
    debug_assert_eq!(std::mem::size_of::<T>(), std::mem::size_of::<usize>());
    let c_name = CString::new(name).expect("export names have no NUL");
    // dlsym answers null both for a missing export and for one whose value is null; the C ABI
    // exports here are functions, so a null answer is the missing case.
    let address = unsafe { libc::dlsym(module, c_name.as_ptr()) };
    (!address.is_null()).then(|| unsafe { std::mem::transmute_copy(&address) })
}

unsafe fn require<T: Copy>(module: Module, name: &'static str) -> Result<T, Failure> {
    unsafe { symbol(module, name) }.ok_or_else(|| {
        runtime_failure(format!(
            "The speaker label runtime lacks the export {name}; it isn't the pinned NeMo-Speech.cpp build."
        ))
    })
}

/// Loads the DLL from `library`: its own folder, then `dll_dirs`, then System32, never the app folder.
#[cfg(windows)]
fn load_windows(dir: &Path, library: &Path, dll_dirs: &[PathBuf]) -> Result<Module, Failure> {
    // LOAD_LIBRARY_SEARCH_USER_DIRS searches the folders added this way, for the rest of the process.
    for extra in dll_dirs {
        // AddDllDirectory takes only an absolute path.
        let absolute = std::path::absolute(extra).map_err(|error| {
            runtime_failure(format!(
                "The folder {} for the speaker label runtime is not usable: {error}",
                extra.display()
            ))
        })?;
        let path = wide(absolute.as_os_str());
        if unsafe { AddDllDirectory(PCWSTR(path.as_ptr())) }.is_null() {
            return Err(runtime_failure(format!(
                "The speaker label runtime can't use the folder {}: {}",
                absolute.display(),
                std::io::Error::last_os_error()
            )));
        }
    }
    // An import whose name matches a loaded module binds to it without a search, so these never-freed
    // System32 copies win over a DLL of the same name in the runtime folder.
    let vulkan = dir.join("ggml-vulkan.dll").is_file().then_some("vulkan-1.dll");
    for name in SYSTEM_IMPORTS.into_iter().chain(vulkan) {
        let wide = wide(name.as_ref());
        unsafe { LoadLibraryExW(PCWSTR(wide.as_ptr()), None, LOAD_LIBRARY_SEARCH_SYSTEM32) }.map_err(|error| {
            runtime_failure(format!(
                "The speaker label runtime needs {name} from System32, which did not load: {}",
                error.message()
            ))
        })?;
    }
    let mut flags = LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32;
    if !dll_dirs.is_empty() {
        flags |= LOAD_LIBRARY_SEARCH_USER_DIRS;
    }
    let wide = wide(library.as_os_str());
    // A damaged or foreign DLL must fail the load instead of opening an error box nobody sees.
    let mut previous = THREAD_ERROR_MODE(0);
    let quiet =
        unsafe { SetThreadErrorMode(SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX, Some(&mut previous)) }.is_ok();
    let module = unsafe { LoadLibraryExW(PCWSTR(wide.as_ptr()), None, flags) };
    if quiet {
        let _ = unsafe { SetThreadErrorMode(previous, None) };
    }
    module.map_err(|error| {
        runtime_failure(format!("The speaker label runtime could not load from {}: {}", dir.display(), error.message()))
    })
}

/// Loads the C ABI dylib by absolute path. Its `@loader_path` install names make dyld find the
/// five dylibs it imports in the same folder, so no `DYLD_LIBRARY_PATH` or rpath is involved.
#[cfg(not(windows))]
fn load_unix(dir: &Path, library: &Path) -> Result<Module, Failure> {
    use std::os::unix::ffi::OsStrExt;

    let path = CString::new(library.as_os_str().as_bytes()).map_err(|_| {
        runtime_failure(format!("The speaker label runtime path {} contains a NUL.", library.display()))
    })?;
    let module = unsafe { libc::dlopen(path.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL) };
    if module.is_null() {
        let reason = unsafe {
            let error = libc::dlerror();
            if error.is_null() {
                "no reason given".to_owned()
            } else {
                CStr::from_ptr(error).to_string_lossy().into_owned()
            }
        };
        return Err(runtime_failure(format!(
            "The speaker label runtime could not load from {}: {reason}",
            dir.display()
        )));
    }
    Ok(module)
}

impl Runtime {
    /// Checks the processor, then loads the library from `dir` and resolves its exports.
    pub fn load(dir: &Path, dll_dirs: &[PathBuf]) -> Result<&'static Runtime, Failure> {
        check_cpu(cpu::detect())?;
        // Both loaders need an absolute path: LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR on Windows, and a
        // hardened process refuses a relative dlopen before any signature check. A verbatim \\?\
        // path would keep the Windows loader from searching the DLL's folder, so no canonicalize.
        let dir = std::path::absolute(dir).map_err(|error| {
            runtime_failure(format!("The speaker label runtime folder {} is not usable: {error}", dir.display()))
        })?;
        let library = dir.join(LIBRARY);
        if !library.is_file() {
            return Err(runtime_failure(format!(
                "The speaker label runtime is missing: there is no {}.",
                library.display()
            )));
        }
        #[cfg(windows)]
        let module = load_windows(&dir, &library, dll_dirs)?;
        #[cfg(not(windows))]
        let module = {
            // Only Ownkey's Windows runtime has imports from a folder of its own.
            let _ = dll_dirs;
            load_unix(&dir, &library)?
        };
        let runtime = unsafe {
            // Present in the pinned build but unused: checked so a build without all 13 diarization exports fails.
            require::<OfflineF32>(module, "nemo_speech_diar_offline_f32")?;
            Runtime {
                create: require(module, "nemo_speech_diar_create")?,
                destroy: require(module, "nemo_speech_diar_destroy")?,
                num_speakers: require(module, "nemo_speech_diar_num_speakers")?,
                seconds_per_frame: require(module, "nemo_speech_diar_seconds_per_frame")?,
                stream_open: require(module, "nemo_speech_diar_stream_open")?,
                stream_push_f32: require(module, "nemo_speech_diar_stream_push_f32")?,
                stream_finish: require(module, "nemo_speech_diar_stream_finish")?,
                stream_close: require(module, "nemo_speech_diar_stream_close")?,
                frame_count: require(module, "nemo_speech_diar_frame_count")?,
                frame_probs_start: require(module, "nemo_speech_diar_frame_probs_start")?,
                frame_probs: require(module, "nemo_speech_diar_frame_probs")?,
                segments: require(module, "nemo_speech_diar_segments")?,
                last_error: require(module, "nemo_speech_asr_last_error")?,
                version: symbol(module, "nemo_speech_asr_version"),
            }
        };
        Ok(Box::leak(Box::new(runtime)))
    }

    /// `nemo_speech_asr_version()`, when the build exports it.
    pub fn version(&self) -> Option<String> {
        text(unsafe { (self.version?)() })
    }

    /// A failure with the runtime's reason. Call it on the thread of the failing call, right
    /// after it, before anything else touches the runtime.
    fn failure(&self, kind: ErrorKind, what: &str, status: Status) -> Failure {
        let detail =
            text(unsafe { (self.last_error)() }).unwrap_or_else(|| format!("The runtime returned status {status}."));
        Failure::new(kind, format!("Speaker labels failed while {what}. {detail}"))
    }

    /// [`Self::failure`] of kind `Failed` unless `status` is `OK`.
    fn check(&self, status: Status, what: &str) -> Result<(), Failure> {
        match status {
            OK => Ok(()),
            status => Err(self.failure(ErrorKind::Failed, what, status)),
        }
    }
}

/// A C string from the runtime, trimmed; `None` when null or blank.
fn text(pointer: *const c_char) -> Option<String> {
    let text = (!pointer.is_null()).then(|| unsafe { CStr::from_ptr(pointer) }.to_string_lossy().trim().to_owned())?;
    (!text.is_empty()).then_some(text)
}

pub struct Model {
    pub gpu: bool,
    pub speakers: usize,
    pub seconds_per_frame: f64,
    rt: &'static Runtime,
    handle: *mut c_void,
}

impl Model {
    pub fn create(
        rt: &'static Runtime,
        gguf: &Path,
        preset: &str,
        chunk_frames: i32,
        right_context_frames: i32,
        gpu: bool,
    ) -> Result<Model, Failure> {
        let model_failure = |message: String| Failure::new(ErrorKind::Model, message);
        if !gguf.is_file() {
            return Err(model_failure(format!("The speaker model is missing: there is no {}.", gguf.display())));
        }
        // The header takes a UTF-8 path.
        let path = gguf
            .to_str()
            .ok_or_else(|| model_failure(format!("The speaker model path {} isn't valid Unicode.", gguf.display())))?;
        let path = CString::new(path).map_err(|_| model_failure("The speaker model path contains a NUL.".into()))?;
        let preset = CString::new(preset).map_err(|_| Failure::bad_request("preset must not contain a NUL."))?;
        // The given preset and chunk geometry, and the preset's values for everything else
        // (`left_context_frames < 0` keeps the preset; `0` would be an explicit zero).
        let mut config = DiarModelConfig {
            size: std::mem::size_of::<DiarModelConfig>(),
            model_path: path.as_ptr(),
            gpu: -1,
            preset: preset.as_ptr(),
            chunk_frames,
            right_context_frames,
            left_context_frames: -1,
            fifo_frames: 0,
            spkcache_frames: 0,
            update_period_frames: 0,
        };
        let mut create = |gpu| {
            config.gpu = if gpu { 0 } else { -1 };
            let mut handle = ptr::null_mut();
            match unsafe { (rt.create)(&config, &mut handle) } {
                OK if !handle.is_null() => Ok(handle),
                status => Err(rt.failure(ErrorKind::Model, "loading the model", status)),
            }
        };
        let on_gpu = gpu.then(|| create(true)).and_then(|created| {
            let log = |error: &Failure| {
                crate::worker::log(&format!("GPU acceleration unavailable, using CPU: {}", error.message))
            };
            created.inspect_err(log).ok()
        });
        let (handle, gpu) = match on_gpu {
            Some(handle) => (handle, true),
            None => (create(false)?, false),
        };
        let speakers = unsafe { (rt.num_speakers)(handle) };
        // To the microsecond: the runtime keeps the frame length as a float32, so 10 ms arrives as
        // 0.009999999776; a frame is a whole number of samples, and the app counts in exact frames.
        let seconds_per_frame = (unsafe { (rt.seconds_per_frame)(handle) } * 1e6).round() / 1e6;
        if speakers <= 0 || seconds_per_frame.is_nan() || seconds_per_frame <= 0.0 {
            unsafe { (rt.destroy)(handle) };
            return Err(model_failure(format!(
                "The speaker model reports {speakers} speakers and {seconds_per_frame} s per frame."
            )));
        }
        Ok(Model { gpu, speakers: speakers as usize, seconds_per_frame, rt, handle })
    }
}

impl Drop for Model {
    fn drop(&mut self) {
        unsafe { (self.rt.destroy)(self.handle) };
    }
}

/// One diarizer stream. `read` is the next frame to return.
pub struct Stream {
    model: &'static Model,
    handle: *mut c_void,
    read: u64,
    retained: Vec<f32>,
}

impl Stream {
    pub fn open(model: &'static Model) -> Result<Stream, Failure> {
        let mut handle = ptr::null_mut();
        match unsafe { (model.rt.stream_open)(model.handle, &mut handle) } {
            OK if !handle.is_null() => Ok(Stream { model, handle, read: 0, retained: Vec::new() }),
            status => Err(model.rt.failure(ErrorKind::Failed, "opening a stream", status)),
        }
    }

    /// Pushes 16 kHz mono samples and returns the frames committed since the last call.
    pub fn push(&mut self, pcm: &[i16]) -> Result<Frames, Failure> {
        let rt = self.model.rt;
        if !pcm.is_empty() {
            // The runtime takes floats in [-1, 1).
            let samples: Vec<f32> = pcm.iter().map(|&sample| f32::from(sample) / 32768.0).collect();
            let status =
                unsafe { (rt.stream_push_f32)(self.handle, samples.as_ptr(), samples.len(), SAMPLE_RATE as i32) };
            rt.check(status, "pushing audio")?;
        }
        self.collect()
    }

    /// Labels the rest of the audio and returns the last frames. The runtime ignores pushes after it.
    pub fn finish(&mut self) -> Result<Frames, Failure> {
        let rt = self.model.rt;
        rt.check(unsafe { (rt.stream_finish)(self.handle) }, "finishing the stream")?;
        self.collect()
    }

    /// Returns the retained probabilities from `read` on. The runtime keeps about the last 10 minutes
    /// once a stream passes 20; reading after every push stays far inside that.
    fn collect(&mut self) -> Result<Frames, Failure> {
        let (rt, speakers, read) = (self.model.rt, self.model.speakers, self.read);
        let count = unsafe { (rt.frame_count)(self.handle) };
        let start = unsafe { (rt.frame_probs_start)(self.handle) };
        let (count, start) = match (u64::try_from(count), u64::try_from(start)) {
            (Ok(count), Ok(start)) if start <= count => (count, start),
            _ => {
                return Err(Failure::new(ErrorKind::Failed, format!("The runtime reports frames {start} to {count}.")))
            }
        };
        // The runtime keeps frames `start..count`.
        if start > read {
            return Err(Failure::new(
                ErrorKind::Behind,
                format!(
                    "Speaker labels fell behind the runtime's retained frames: frame {read} is gone, the runtime keeps {start} to {count}."
                ),
            ));
        }
        if count < read {
            return Err(Failure::new(
                ErrorKind::Failed,
                format!("The runtime's frame count went back from {read} to {count}."),
            ));
        }
        if count == read {
            return Ok(Frames { first: read, values: Vec::new(), count });
        }
        let floats = (count - start) as usize * speakers;
        self.retained.resize(floats, 0.0);
        let status = unsafe { (rt.frame_probs)(self.handle, self.retained.as_mut_ptr(), floats) };
        rt.check(status, "reading frame probabilities")?;
        let values = self.retained[(read - start) as usize * speakers..].to_vec();
        self.read = count;
        Ok(Frames { first: read, values, count })
    }

    /// The runtime's own segments under its default postprocessing, for `--self-test`.
    pub fn segments(&self) -> Result<Vec<Segment>, Failure> {
        let rt = self.model.rt;
        let mut count = 0usize;
        let status = unsafe { (rt.segments)(self.handle, ptr::null(), ptr::null_mut(), 0, &mut count) };
        rt.check(status, "counting segments")?;
        let mut segments = vec![Segment::default(); count];
        let status =
            unsafe { (rt.segments)(self.handle, ptr::null(), segments.as_mut_ptr(), segments.len(), &mut count) };
        rt.check(status, "reading segments")?;
        segments.truncate(count);
        Ok(segments)
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        unsafe { (self.model.rt.stream_close)(self.handle) };
    }
}
