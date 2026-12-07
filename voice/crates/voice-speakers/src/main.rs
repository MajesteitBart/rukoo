//! `rukoo-voice-speakers`: turns call audio into speaker frame probabilities with NeMo-Speech.cpp, in a
//! process of its own, so a crash in the native runtime never takes the app down. voice-core's
//! `speakers::client` starts one per labelled meeting stream, at below-normal priority; turning the
//! probabilities into speaker turns and `call-N` ids happens in the app. It writes nothing to disk.
//!
//! # Protocol
//!
//! voice-local's framing: one JSON request per line on stdin, `bytes` raw bytes after a request that
//! names them, one JSON line per request on stdout in order, except `quit`. Logs and the runtime's
//! output go to stderr. It exits 0 on `quit` or when stdin closes, 70 on macOS when the app is gone.
//!
//! | Request | Response |
//! |---|---|
//! | `{"op":"ping","id":1}` | `{"id":1,"ok":true,"pid":4242,"version":"0.1.0","cpu":{"avx2":true,"fma":true,"f16c":true,"bmi2":true}}`, plus `neon`, `dotprod` and `fp16` on Apple Silicon |
//! | `{"op":"load","id":2,"runtime":"C:\\…\\nemo_speech","model":"C:\\…\\Nemotron-3-Diarization.q8_0.gguf","preset":"v3-streaming","gpu":false,"chunkFrames":124,"rightContextFrames":1}` | `{"id":2,"ok":true,"speakers":8,"secondsPerFrame":0.01,"gpu":false,"loadMs":812,"runtimeVersion":"…"}` |
//! | `{"op":"open","id":3}` | `{"id":3,"ok":true}` |
//! | `{"op":"push","id":4,"rate":16000,"bytes":32000}` + 32000 bytes of s16le mono | `{"id":4,"ok":true,"first":0,"frames":304,"count":304,"probs":"<base64>"}` |
//! | `{"op":"finish","id":5}` | the shape of `push`, with the frames the tail produced |
//! | `{"op":"close","id":6}` | `{"id":6,"ok":true}` |
//! | `{"op":"quit"}` | exits 0 |
//!
//! - `load` works once per process; a failed one may be repeated. `preset`, `chunkFrames` and
//!   `rightContextFrames` default to the geometry above (0 keeps the preset's value).
//! - `open` closes any previous stream. `rate` is optional and must be 16000; a push carries at most 10 s.
//! - `probs` is base64 of `frames × speakers` little-endian f32 values, frame-major, for frames `first`
//!   to `count`, the stream's frame count after the call, where the next reply's `first` continues.
//! - A failure is `{"ok":false,"kind":…,"error":"<English message>"}` with `kind` one of `bad_request`,
//!   `cpu` (the processor lacks AVX2, FMA, F16C and BMI2 on Windows, NEON, dot-product and FP16 on
//!   macOS; nothing was loaded), `runtime` (the folder, library or an export is missing, or the library
//!   didn't load), `model` (the runtime refused it), `not_open` (`push` or `finish` without an open
//!   stream), `behind` (the runtime dropped frames not yet returned) or `failed`. `error` carries
//!   `nemo_speech_asr_last_error()` when the runtime gave one.
//!
//! `--self-test` (see [`selftest::USAGE`]) labels the file in 1 s pushes, on the GPU with `--gpu`, and
//! prints a [`selftest::Report`], whose `gpu` says whether the model ran there; `--version` prints the version.

mod backend;
use voice_worker::cpu;
#[cfg(any(windows, all(target_os = "macos", target_arch = "aarch64")))]
mod nemo;
// The watch Voice uses to end this worker with itself lives in voice-core, next to the client that
// spawns it. Included by path rather than as a dependency: a worker that a native runtime takes
// down shouldn't link the app's network and archive stacks for a `kqueue` watch.
#[path = "../../voice-core/src/local/parent.rs"]
mod parent;
mod protocol;
mod selftest;
mod worker;

use std::ffi::OsString;
use std::io::{self, Write};
use std::process::ExitCode;

fn main() -> ExitCode {
    #[cfg(windows)]
    quiet_crashes();
    // Before the arguments are read: when the app that started this worker is gone, so is the
    // worker. A worker started by hand has no parent to watch.
    parent::watch(worker::log);
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let result = match args.first().and_then(|arg| arg.to_str()) {
        None => serve(),
        Some("--version") => {
            println!("rukoo-voice-speakers {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        Some("--self-test") => self_test(&args[1..]),
        Some(_) => {
            eprintln!(
                "rukoo-voice-speakers: unknown arguments. Run it without arguments as the worker, or as\n  {}",
                selftest::USAGE
            );
            Err(ExitCode::from(2))
        }
    };
    result.err().unwrap_or(ExitCode::SUCCESS)
}

/// A crash in the native runtime ends the process at once, without Windows' error dialog, so the
/// app sees it exit instead of waiting on a window nobody can see.
#[cfg(windows)]
fn quiet_crashes() {
    use windows::Win32::System::Diagnostics::Debug::{
        SetErrorMode, SEM_FAILCRITICALERRORS, SEM_NOGPFAULTERRORBOX, SEM_NOOPENFILEERRORBOX,
    };
    unsafe {
        SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
    }
}

/// Logs `message` and fails the process.
fn failed(message: String) -> ExitCode {
    worker::log(&message);
    ExitCode::FAILURE
}

/// Before anything native runs: the runtime must never write into the protocol.
fn claim_stdout() -> Result<impl Write, ExitCode> {
    voice_worker::stdout::claim_stdout().map_err(|error| failed(format!("could not set up stdout: {error}")))
}

fn serve() -> Result<(), ExitCode> {
    let mut output = claim_stdout()?;
    let mut worker = worker::Worker::new(backend::Native::default());
    let result = worker::serve(&mut io::stdin().lock(), &mut output, &mut worker);
    worker.close();
    result.map_err(|error| failed(format!("stopped: {error}")))
}

fn self_test(args: &[OsString]) -> Result<(), ExitCode> {
    let options = selftest::parse(args).map_err(|error| {
        eprintln!("rukoo-voice-speakers: {error}\nusage: {}", selftest::USAGE);
        ExitCode::from(2)
    })?;
    let mut output = claim_stdout()?;
    let report = selftest::run(&options).map_err(|error| failed(format!("self-test failed: {error}")))?;
    let mut line = serde_json::to_vec(&report).expect("a report always serializes");
    line.push(b'\n');
    if let Some(path) = &options.report {
        std::fs::write(path, &line).map_err(|error| failed(format!("could not write {}: {error}", path.display())))?;
    }
    output.write_all(&line).map_err(|_| ExitCode::FAILURE)
}
