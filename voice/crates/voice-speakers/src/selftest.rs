//! `--self-test`: labels a WAV file once, the way the app's follower feeds a stream, and reports
//! what came out. The runtime build workflow runs it as its smoke test on the AMI excerpt.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::Serialize;

/// The report, one JSON line on stdout and optionally in a file.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// Distinct speakers in the runtime's own segments.
    pub speakers: usize,
    /// Frames the stream returned over all pushes and the finish.
    pub frames: u64,
    pub segments: usize,
    pub gpu: bool,
    pub load_ms: u64,
    /// Seconds of audio per second of pushing and finishing, without the load.
    pub realtime_factor: f64,
}

#[derive(Debug, PartialEq)]
pub struct Options {
    pub gpu: bool,
    pub runtime: PathBuf,
    pub model: PathBuf,
    pub wav: PathBuf,
    pub report: Option<PathBuf>,
}

pub const USAGE: &str =
    "rukoo-voice-speakers --self-test --runtime <dir> --model <gguf> --wav <16 kHz mono wav> [--report <json>] [--gpu]";

pub fn parse(args: &[OsString]) -> Result<Options, String> {
    let (mut runtime, mut model, mut wav, mut report) = (None, None, None, None);
    let mut gpu = false;
    let mut args = args.iter();
    while let Some(name) = args.next() {
        let slot = match name.to_str() {
            Some("--gpu") => {
                gpu = true;
                continue;
            }
            Some("--runtime") => &mut runtime,
            Some("--model") => &mut model,
            Some("--wav") => &mut wav,
            Some("--report") => &mut report,
            _ => return Err(format!("unknown argument {}", name.to_string_lossy())),
        };
        let value = args.next().ok_or_else(|| format!("{} needs a value", name.to_string_lossy()))?;
        *slot = Some(PathBuf::from(value));
    }
    let need = |value: Option<PathBuf>, name: &str| value.ok_or_else(|| format!("{name} is missing"));
    Ok(Options {
        gpu,
        runtime: need(runtime, "--runtime")?,
        model: need(model, "--model")?,
        wav: need(wav, "--wav")?,
        report,
    })
}

/// The samples of a 16 kHz mono 16-bit PCM WAV file. Chunks other than `fmt ` and `data` are
/// skipped; a `data` chunk that claims more than the file holds is read up to the end.
pub fn read_wav(bytes: &[u8]) -> Result<Vec<i16>, String> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("not a RIFF WAVE file".into());
    }
    let u16_at = |at: usize| u16::from_le_bytes([bytes[at], bytes[at + 1]]);
    let u32_at = |at: usize| u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]);
    let mut format = None;
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let (id, size, body) = (&bytes[at..at + 4], u32_at(at + 4) as usize, at + 8);
        if id == b"fmt " {
            if size < 16 || body + 16 > bytes.len() {
                return Err("the fmt chunk is too short".into());
            }
            format = Some((u16_at(body), u16_at(body + 2), u32_at(body + 4), u16_at(body + 14)));
        } else if id == b"data" {
            let Some((tag, channels, rate, bits)) = format else {
                return Err("the data chunk comes before the fmt chunk".into());
            };
            if tag != 1 || channels != 1 || rate != 16_000 || bits != 16 {
                return Err(format!(
                    "the audio must be 16 kHz mono 16-bit PCM, not format {tag} with {channels} channels at {rate} Hz and {bits} bits"
                ));
            }
            let end = body.saturating_add(size).min(bytes.len());
            return Ok(bytes[body..end].chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]])).collect());
        }
        at = body.saturating_add(size).saturating_add(size & 1);
    }
    Err("the file has no data chunk".into())
}

fn read_wav_file(path: &Path) -> Result<Vec<i16>, String> {
    let bytes = std::fs::read(path).map_err(|error| format!("could not read {}: {error}", path.display()))?;
    read_wav(&bytes).map_err(|error| format!("{}: {error}", path.display()))
}

/// Loads the runtime and the model, pushes the audio in 1 s pieces, finishes and counts.
#[cfg(any(windows, all(target_os = "macos", target_arch = "aarch64")))]
pub fn run(options: &Options) -> Result<Report, String> {
    use std::time::Instant;

    use crate::backend::{Frames, CHUNK_FRAMES, PRESET, RIGHT_CONTEXT_FRAMES, SAMPLE_RATE};
    use crate::nemo::{Model, Runtime, Stream};

    let pcm = read_wav_file(&options.wav)?;
    let failed = |failure: crate::protocol::Failure| failure.message;
    let started = Instant::now();
    let runtime = Runtime::load(&options.runtime, &[]).map_err(failed)?;
    let model = Model::create(runtime, &options.model, PRESET, CHUNK_FRAMES, RIGHT_CONTEXT_FRAMES, options.gpu)
        .map_err(failed)?;
    let load_ms = started.elapsed().as_millis() as u64;
    let model: &'static Model = Box::leak(Box::new(model));
    let started = Instant::now();
    let mut stream = Stream::open(model).map_err(failed)?;
    // Each reply's frames must start where the previous one's ended.
    let mut frames = 0u64;
    let mut take = |got: Frames| -> Result<(), String> {
        if got.first != frames {
            return Err(format!("frames resumed at {} instead of {frames}", got.first));
        }
        frames += (got.values.len() / model.speakers) as u64;
        Ok(())
    };
    for piece in pcm.chunks(SAMPLE_RATE as usize) {
        take(stream.push(piece).map_err(failed)?)?;
    }
    take(stream.finish().map_err(failed)?)?;
    let elapsed = started.elapsed().as_secs_f64();
    let segments = stream.segments().map_err(failed)?;
    let speakers = segments.iter().map(|segment| segment.speaker).collect::<std::collections::BTreeSet<_>>().len();
    let seconds = pcm.len() as f64 / f64::from(SAMPLE_RATE);
    let realtime_factor = if elapsed > 0.0 { seconds / elapsed } else { 0.0 };
    Ok(Report {
        speakers,
        gpu: model.gpu,
        frames,
        segments: segments.len(),
        load_ms,
        realtime_factor: (realtime_factor * 100.0).round() / 100.0,
    })
}

#[cfg(not(any(windows, all(target_os = "macos", target_arch = "aarch64"))))]
pub fn run(options: &Options) -> Result<Report, String> {
    read_wav_file(&options.wav)?;
    Err(if cfg!(target_os = "macos") {
        "speaker labels run on Windows on x86-64 and macOS on Apple Silicon only"
    } else {
        "speaker labels run on Windows only"
    }
    .into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gpu_is_a_flag() {
        let args = |gpu: bool| {
            let mut args = ["--runtime", "rt", "--model", "m.gguf", "--wav", "a.wav"].map(OsString::from).to_vec();
            if gpu {
                args.insert(2, "--gpu".into());
            }
            args
        };
        assert!(!parse(&args(false)).unwrap().gpu);
        assert!(parse(&args(true)).unwrap().gpu);
    }
}
