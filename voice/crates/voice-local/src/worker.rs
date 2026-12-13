//! Reads requests, runs them one at a time and writes one response line each.

use crate::engine::{self, Engine, DEFAULT_THREADS, SAMPLE_RATE};
use crate::protocol::{Failure, Response};
use serde_json::Value;
use std::io::{self, BufRead, Write};
use std::{path::Path, time::Instant};
use voice_worker::{Request, TRANSCRIPTION};

const MAX_THREADS: u64 = 64; // More threads than this is a client bug, not a tuning choice.

pub fn serve(input: &mut impl BufRead, output: &mut impl Write, engine: &mut Engine) -> io::Result<()> {
    voice_worker::serve(input, output, TRANSCRIPTION, engine::log, |id, frame| {
        let response = frame.map_err(Failure::bad_request).and_then(|request| handle(request, engine));
        let failed =
            |error: Failure| Response { kind: Some(error.kind), error: Some(error.message), ..Response::default() };
        Response { id, ..response.unwrap_or_else(failed) }
    })
}

fn bad<T>(message: impl Into<String>) -> Result<T, Failure> {
    Err(Failure::bad_request(message))
}

fn handle(request: &Request, engine: &mut Engine) -> Result<Response, Failure> {
    match request.fields.get("op").map(Value::as_str) {
        Some(Some("ping")) => Ok(Response { version: Some(env!("CARGO_PKG_VERSION")), ..Response::ok() }),
        Some(Some("load")) => load(request, engine),
        Some(Some("transcribe")) => transcribe(request, engine),
        Some(Some("unload")) => {
            engine.unload();
            Ok(Response::ok())
        }
        Some(Some(other)) => bad(format!("Unknown op: {other}.")),
        Some(None) => bad("op must be a string."),
        None => bad("Request has no op."),
    }
}

fn load(request: &Request, engine: &mut Engine) -> Result<Response, Failure> {
    let Some(model) = request.str_field("model") else { return bad("load needs a model.") };
    if model != "orukeet" {
        return bad(format!("Unknown local model: {model}. The worker runs orukeet."));
    }
    let Some(dir) = request.str_field("dir").filter(|dir| !dir.trim().is_empty()) else {
        return bad("load needs the model folder in dir.");
    };
    let threads = match request.field("threads").map(Value::as_u64) {
        None => DEFAULT_THREADS,
        Some(Some(threads @ 1..=MAX_THREADS)) => threads as i32,
        Some(_) => return bad(format!("threads must be a whole number from 1 to {MAX_THREADS}.")),
    };
    Ok(Response { load_ms: Some(engine.load(Path::new(dir), threads)?.as_millis() as u64), ..Response::ok() })
}

fn transcribe(request: &Request, engine: &Engine) -> Result<Response, Failure> {
    let Some(payload) = &request.payload else {
        return bad("transcribe needs bytes and that many bytes of audio after the request line.");
    };
    if request.field("rate").is_some_and(|rate| rate.as_i64() != Some(i64::from(SAMPLE_RATE))) {
        return bad("Local transcription requires mono 16-bit audio at 16 kHz.");
    }
    if payload.len() % 2 != 0 {
        return bad(format!("Audio must be whole 16-bit samples, but bytes is the odd number {}.", payload.len()));
    }
    let hotwords = request
        .field("hotwords")
        .map_or(Some(Vec::new()), |value| value.as_array()?.iter().map(Value::as_str).collect());
    let Some(hotwords) = hotwords else { return bad("hotwords must be a list of strings.") };
    let Some(split) = request.field("split").map_or(Some(true), Value::as_bool) else {
        return bad("split must be true or false.");
    };
    let pcm: Vec<i16> = payload.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]])).collect();
    let started = Instant::now();
    let mut recognized = engine.transcribe(&pcm, &engine::hotwords_string(&hotwords), split)?;
    let ms = started.elapsed().as_millis() as u64;
    // Token times are whole milliseconds; rounding drops the f32 noise from the JSON.
    for seconds in recognized.timestamps.iter_mut().chain(&mut recognized.durations) {
        *seconds = (*seconds * 1000.0).round() / 1000.0;
    }
    Ok(Response { recognized: Some(recognized), ms: Some(ms), ..Response::ok() })
}
