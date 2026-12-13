//! `rukoo-voice-local`: Rukoo Voice's local speech worker. It runs Orukeet (sherpa-onnx) in its own process,
//! so a crashing or memory-hungry model can't take dictation down, and it only reads the model folder.
//!
//! Protocol: JSON requests on stdin, one per line and followed by exactly `bytes` raw bytes when they name them:
//! `ping`, `load`, `transcribe` (16 kHz mono s16le), `unload` and `quit`, with the fields in `worker.rs`. Each
//! but `quit` gets one JSON line on stdout, in order, carrying its `id` (`protocol.rs`); after a malformed line
//! the worker reads on. Logs and sherpa-onnx's own output go to stderr. The worker exits 0 on `quit` and when
//! stdin closes, and 70 on macOS when the app that started it is gone.

mod engine;
mod long_audio;
mod onnx;
// The watch that ends this worker with Voice lives in voice-core next to the client that spawns it,
// included by path so the worker doesn't link the app's network and archive stacks for a `kqueue` watch.
#[path = "../../voice-core/src/local/parent.rs"]
mod parent;
mod protocol;
mod stdio;
mod worker;

use std::process::ExitCode;

fn main() -> ExitCode {
    // First, so the worker ends with the app that started it; one started by hand stops at the end of stdin.
    parent::watch(engine::log);
    // Before anything native runs: sherpa-onnx and onnxruntime must never write into the protocol.
    let output = voice_worker::stdout::claim_stdout();
    let Ok(mut output) = output.inspect_err(|error| engine::log(&format!("could not set up stdout: {error}"))) else {
        return ExitCode::FAILURE;
    };
    let mut engine = engine::Engine::default();
    let result = worker::serve(&mut std::io::stdin().lock(), &mut output, &mut engine);
    engine.unload();
    let Err(error) = result else { return ExitCode::SUCCESS };
    engine::log(&format!("stopped: {error}"));
    ExitCode::FAILURE
}
