//! Reads requests, runs them one at a time and writes one response line each.

use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::time::Instant;

use base64::Engine as _;
use serde_json::Value;
use voice_worker::{Request, SPEAKERS};

use crate::backend::{Frames, LoadRequest, Loaded, Native, CHUNK_FRAMES, PRESET, RIGHT_CONTEXT_FRAMES, SAMPLE_RATE};
use crate::cpu;
use crate::protocol::{ErrorKind, Failure, Response};

/// Chunk and context sizes beyond this are a client bug, not a tuning choice.
const MAX_GEOMETRY_FRAMES: i64 = 1000;

pub fn log(message: &str) {
    eprintln!("rukoo-voice-speakers: {message}");
}

fn logged<T>(what: &str, result: Result<T, Failure>) -> Result<T, Failure> {
    result.inspect_err(|failure| log(&format!("{what} failed: {}", failure.message)))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StreamState {
    Closed,
    Open,
    Finished,
}

/// One model and at most one stream, for the life of the process.
pub struct Worker {
    backend: Native,
    loaded: Option<Loaded>,
    stream: StreamState,
}

impl Worker {
    pub fn new(backend: Native) -> Self {
        Worker { backend, loaded: None, stream: StreamState::Closed }
    }

    /// Closes the stream before the process ends, so the runtime frees it while the model lives.
    pub fn close(&mut self) {
        if self.stream != StreamState::Closed {
            self.backend.close();
            self.stream = StreamState::Closed;
        }
    }

    fn handle(&mut self, request: &Request) -> Result<Response, Failure> {
        let op = match request.fields.get("op") {
            Some(Value::String(op)) => op.as_str(),
            Some(_) => return Err(Failure::bad_request("op must be a string.")),
            None => return Err(Failure::bad_request("Request has no op.")),
        };
        match op {
            "ping" => Ok(Response {
                pid: Some(std::process::id()),
                version: Some(env!("CARGO_PKG_VERSION")),
                cpu: Some(cpu::detect()),
                ..Response::ok()
            }),
            "load" => self.load(request),
            "open" => self.open(),
            "push" => self.push(request),
            "finish" => self.finish(),
            "close" => {
                self.close();
                Ok(Response::ok())
            }
            other => Err(Failure::bad_request(format!("Unknown op: {other}."))),
        }
    }

    fn load(&mut self, request: &Request) -> Result<Response, Failure> {
        let load = load_request(request)?;
        if self.loaded.is_some() {
            return Err(Failure::bad_request(
                "The model is already loaded. A worker loads once; start a new one for another model.",
            ));
        }
        log(&format!("loading the runtime from {} and the model {}", load.runtime.display(), load.model.display()));
        let started = Instant::now();
        let loaded = logged("load", self.backend.load(&load))?;
        let load_ms = started.elapsed().as_millis() as u64;
        log(&format!(
            "loaded in {load_ms} ms: {} speakers, {} s per frame, runtime {}",
            loaded.speakers,
            loaded.seconds_per_frame,
            loaded.runtime_version.as_deref().unwrap_or("of unknown version")
        ));
        let response = Response {
            speakers: Some(loaded.speakers),
            seconds_per_frame: Some(loaded.seconds_per_frame),
            load_ms: Some(load_ms),
            gpu: Some(loaded.gpu),
            runtime_version: loaded.runtime_version.clone(),
            ..Response::ok()
        };
        self.loaded = Some(loaded);
        Ok(response)
    }

    fn open(&mut self) -> Result<Response, Failure> {
        if self.loaded.is_none() {
            return Err(Failure::bad_request("open needs a loaded model; send load first."));
        }
        self.stream = StreamState::Closed;
        logged("open", self.backend.open())?;
        self.stream = StreamState::Open;
        Ok(Response::ok())
    }

    fn push(&mut self, request: &Request) -> Result<Response, Failure> {
        let payload = request.payload.as_ref().ok_or_else(|| {
            Failure::bad_request("push needs bytes and that many bytes of audio after the request line.")
        })?;
        if request.field("rate").is_some_and(|rate| rate.as_u64() != Some(u64::from(SAMPLE_RATE))) {
            return Err(Failure::bad_request("Speaker labels take mono 16-bit audio at 16 kHz."));
        }
        if payload.len() % 2 != 0 {
            return Err(Failure::bad_request(format!(
                "Audio must be whole 16-bit samples, but bytes is the odd number {}.",
                payload.len()
            )));
        }
        self.require_open()?;
        let pcm: Vec<i16> = payload.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]])).collect();
        let frames = logged("push", self.backend.push(&pcm))?;
        Ok(self.frames(frames))
    }

    fn finish(&mut self) -> Result<Response, Failure> {
        self.require_open()?;
        // Whatever happens, the stream takes no more audio.
        self.stream = StreamState::Finished;
        let frames = logged("finish", self.backend.finish())?;
        log(&format!("finished the stream at frame {}", frames.count));
        Ok(self.frames(frames))
    }

    fn require_open(&self) -> Result<(), Failure> {
        let message = match self.stream {
            StreamState::Open => return Ok(()),
            StreamState::Closed => "No stream is open; send open first.",
            StreamState::Finished => "The stream is finished; send open for a new one.",
        };
        Err(Failure::new(ErrorKind::NotOpen, message))
    }

    fn frames(&self, frames: Frames) -> Response {
        let speakers = self.loaded.as_ref().map_or(1, |loaded| loaded.speakers);
        let bytes: Vec<u8> = frames.values.iter().flat_map(|value| value.to_le_bytes()).collect();
        Response {
            first: Some(frames.first),
            frames: Some(frames.values.len() / speakers),
            count: Some(frames.count),
            probs: Some(base64::engine::general_purpose::STANDARD.encode(bytes)),
            ..Response::ok()
        }
    }
}

/// A non-blank string as a path.
fn path_in(value: &Value) -> Option<PathBuf> {
    value.as_str().filter(|path| !path.trim().is_empty()).map(PathBuf::from)
}

fn load_request(request: &Request) -> Result<LoadRequest, Failure> {
    let path = |name: &str, what: &str| {
        request
            .field(name)
            .and_then(path_in)
            .ok_or_else(|| Failure::bad_request(format!("load needs {what} in {name}.")))
    };
    let runtime = path("runtime", "the runtime folder")?;
    let model = path("model", "the model file")?;
    let dll_dirs = match request.field("dllDirs") {
        None => Some(Vec::new()),
        Some(Value::Array(dirs)) => dirs.iter().map(path_in).collect(),
        Some(_) => None,
    }
    .ok_or_else(|| Failure::bad_request("dllDirs must list folders by their paths."))?;
    let preset = match request.field("preset") {
        None => PRESET.to_owned(),
        Some(Value::String(preset)) if !preset.trim().is_empty() => preset.clone(),
        Some(_) => return Err(Failure::bad_request("preset must be a preset name such as v3-streaming.")),
    };
    let gpu = match request.field("gpu") {
        None => false,
        Some(Value::Bool(gpu)) => *gpu,
        Some(_) => return Err(Failure::bad_request("gpu must be a boolean.")),
    };
    Ok(LoadRequest {
        runtime,
        dll_dirs,
        model,
        preset,
        gpu,
        chunk_frames: geometry(request, "chunkFrames", CHUNK_FRAMES)?,
        right_context_frames: geometry(request, "rightContextFrames", RIGHT_CONTEXT_FRAMES)?,
    })
}

/// A frame count in 80 ms encoder frames; 0 keeps the preset's value.
fn geometry(request: &Request, name: &str, default: i32) -> Result<i32, Failure> {
    let Some(value) = request.field(name) else { return Ok(default) };
    value
        .as_i64()
        .filter(|frames| (0..=MAX_GEOMETRY_FRAMES).contains(frames))
        .map(|frames| frames as i32)
        .ok_or_else(|| Failure::bad_request(format!("{name} must be a whole number from 0 to {MAX_GEOMETRY_FRAMES}.")))
}

/// Serves requests until `quit` or the end of `input`.
pub fn serve<R: BufRead, W: Write>(input: &mut R, output: &mut W, worker: &mut Worker) -> io::Result<()> {
    voice_worker::serve(input, output, SPEAKERS, log, |id, frame| {
        let response = frame.map_err(Failure::bad_request).and_then(|request| worker.handle(request));
        Response { id, ..response.unwrap_or_else(Response::failure) }
    })
}
