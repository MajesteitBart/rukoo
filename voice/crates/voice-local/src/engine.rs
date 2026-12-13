//! The Orukeet recognizer, configured as Ownkey configures it (`local_transcription.py:14-35`).

use crate::long_audio::{self, Recognized};
use crate::protocol::ErrorKind::{BadModel, Failed, MissingModel, NotLoaded};
use crate::{onnx, protocol::Failure, stdio::StderrCapture};
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineTransducerModelConfig};
use std::io::ErrorKind::NotFound;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub const SAMPLE_RATE: i32 = 16_000;
/// "Four threads outperform two and os.cpu_count()" (Ownkey `local_transcription.py:15-16`).
pub const DEFAULT_THREADS: i32 = 4;
/// The model files the recognizer opens; `LICENSE-WEIGHTS` and `NOTICE.md` travel with them unread.
const FILES: [&str; 5] = ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt", "bpe.vocab"];
/// sherpa-onnx 2.0.1 ends the process with `_Exit(-1)` when the encoder lacks one, as another ONNX model does.
const ENCODER_METADATA: [&str; 4] = ["vocab_size", "subsampling_factor", "pred_rnn_layers", "pred_hidden"];
const MAX_REASON: usize = 400; // Longest reason taken from sherpa-onnx's output; the full text stays on stderr.

/// Holds at most one loaded model (its folder, thread count and recognizer). Only reads the model folder.
#[derive(Default)]
pub struct Engine(Option<(PathBuf, i32, OfflineRecognizer)>);

impl Engine {
    pub fn load(&mut self, dir: &Path, threads: i32) -> Result<Duration, Failure> {
        check_files(dir)?;
        check_parsable(dir)?;
        if self.0.as_ref().is_some_and(|(loaded, count, _)| loaded == dir && *count == threads) {
            return Ok(Duration::ZERO);
        }
        self.unload(); // Two resident copies of Orukeet would need about 2 GB.
        let [encoder, decoder, joiner, tokens, bpe_vocab] =
            FILES.map(|name| Some(dir.join(name).to_string_lossy().into()));
        let mut config = OfflineRecognizerConfig::default();
        config.feat_config.sample_rate = SAMPLE_RATE;
        config.feat_config.feature_dim = 128; // Orukeet (NeMo FastConformer) needs 128 mel bins, not the default 80.
        config.model_config.transducer = OfflineTransducerModelConfig { encoder, decoder, joiner };
        config.model_config.tokens = tokens;
        config.model_config.model_type = Some("nemo_transducer".into());
        config.model_config.num_threads = threads;
        config.model_config.provider = Some("cpu".into());
        // Beam search with the BPE vocabulary takes dictionary words as hotwords, at the speed of greedy
        // search on this model (Ownkey `local_transcription.py:23-25`).
        config.decoding_method = Some("modified_beam_search".into());
        config.max_active_paths = 4;
        config.model_config.modeling_unit = Some("bpe".into());
        config.model_config.bpe_vocab = bpe_vocab;
        config.hotwords_score = 1.5;
        let started = Instant::now();
        let capture = StderrCapture::start();
        let recognizer = OfflineRecognizer::create(&config);
        let printed = capture.map(StderrCapture::finish).unwrap_or_else(|error| {
            log(&format!("could not capture stderr during the load: {error}"));
            String::new()
        });
        let recognizer = recognizer.ok_or_else(|| load_failure(&printed))?;
        let elapsed = started.elapsed();
        log(&format!("loaded Orukeet from {} with {threads} threads in {} ms", dir.display(), elapsed.as_millis()));
        self.0 = Some((dir.to_owned(), threads, recognizer));
        Ok(elapsed)
    }

    pub fn unload(&mut self) {
        if self.0.take().is_some() {
            log("unloaded Orukeet");
        }
    }

    /// Transcribes 16 kHz mono audio; with `split`, audio over 15 s is cut at pauses as Ownkey does for dictation.
    pub fn transcribe(&self, pcm: &[i16], hotwords: &str, split: bool) -> Result<Recognized, Failure> {
        let Some((dir, _, recognizer)) = &self.0 else {
            return Err(Failure::new(NotLoaded, "No model is loaded. Send load first."));
        };
        // As in Ownkey, a model removed while it is still in memory shows up as missing at once.
        check_files(dir)?;
        let decode = |window: &[i16]| decode(recognizer, window, hotwords);
        if pcm.is_empty() {
            Ok(Recognized::default())
        } else if split && pcm.len() > long_audio::SPLIT_ABOVE {
            long_audio::transcribe(pcm, decode)
        } else {
            decode(pcm)
        }
    }
}

/// Checks that the folder holds every file the recognizer opens, before sherpa-onnx says so less readably.
fn check_files(dir: &Path) -> Result<(), Failure> {
    let shown = dir.display();
    let fail = |kind, message| Err(Failure::new(kind, message));
    match dir.metadata() {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return fail(MissingModel, format!("Model folder not found: {shown} is not a folder.")),
        Err(e) if e.kind() == NotFound => return fail(MissingModel, format!("Model folder not found: {shown}.")),
        Err(e) => return fail(Failed, format!("Could not read the model folder {shown}: {e}.")),
    }
    for name in FILES {
        let (kind, message) = match dir.join(name).metadata() {
            Ok(meta) if meta.is_file() && meta.len() > 0 => continue,
            Ok(meta) if meta.is_file() => (BadModel, format!("Model file is damaged: {name} is empty.")),
            Ok(_) => (MissingModel, format!("Model missing: {name} is not a file in {shown}.")),
            Err(e) if e.kind() == NotFound => (MissingModel, format!("Model missing: {name} is not in {shown}.")),
            Err(e) => (Failed, format!("Could not read {name} in {shown}: {e}.")),
        };
        return fail(kind, message);
    }
    Ok(())
}

/// sherpa-onnx ends the process instead of returning an error on some damaged files, so those are checked first.
fn check_parsable(dir: &Path) -> Result<(), Failure> {
    let damaged = |name, detail: String| Failure::new(BadModel, format!("Model file is damaged: {name} {detail}."));
    // `<token> <id>`, or only `<id>` for the space token, as sherpa-onnx's `ReadTokens` reads them, and
    // `<piece> <score>`, as ssentencepiece reads its vocabulary.
    let token: fn(&[&str]) -> bool = |fields| matches!(fields, [id] | [_, id] if id.parse::<i32>().is_ok());
    let piece: fn(&[&str]) -> bool = |fields| matches!(fields, [_, score] if score.parse::<f32>().is_ok());
    for (name, valid) in [("tokens.txt", token), ("bpe.vocab", piece)] {
        let bytes = std::fs::read(dir.join(name))
            .map_err(|e| Failure::new(Failed, format!("Could not read {name} in {}: {e}.", dir.display())))?;
        let text = std::str::from_utf8(&bytes).map_err(|_| damaged(name, "is not UTF-8 text".into()))?;
        if let Some(index) = text.lines().position(|line| !valid(&line.split_ascii_whitespace().collect::<Vec<_>>())) {
            return Err(damaged(name, format!("has an unreadable line {}", index + 1)));
        }
    }
    // An encoder this can't read is left to sherpa-onnx, which reports that without exiting.
    let Some(entries) = onnx::metadata(&dir.join(FILES[0])) else { return Ok(()) };
    for key in ENCODER_METADATA {
        let value = entries.iter().find(|(entry, _)| entry == key).map(|(_, value)| value.trim());
        // sherpa-onnx reads the value with atoi and refuses only an empty or negative one.
        if !value.is_some_and(|value| !value.is_empty() && value.parse::<i64>().map_or(true, |number| number >= 0)) {
            return Err(damaged(FILES[0], format!("has no {key} in its metadata, so it isn't an Orukeet encoder")));
        }
    }
    Ok(())
}

/// sherpa-onnx returns no recognizer and prints why on stderr.
fn load_failure(printed: &str) -> Failure {
    let mut parts = printed.split("\u{1b}["); // Drops `ESC [ … letter` colour sequences.
    let mut plain = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        plain.push_str(part.split_once(|c: char| c.is_ascii_alphabetic()).map_or("", |(_, rest)| rest));
    }
    let mut reasons: Vec<&str> = plain.lines().map(reason_in).filter(|line| !line.is_empty()).collect();
    if reasons.len() > 1 {
        reasons.retain(|line| *line != "Errors in config");
    }
    reasons.dedup();
    let mut reason = reasons.join(" ");
    if reason.len() > MAX_REASON {
        reason.truncate((0..=MAX_REASON).rev().find(|&cut| reason.is_char_boundary(cut)).unwrap_or(0));
        reason.push('…');
    }
    // Running out of memory says nothing about the files; downloading them again wouldn't help.
    let lower = reason.to_lowercase();
    let kind = if lower.contains("bad allocation") || lower.contains("bad_alloc") { Failed } else { BadModel };
    let reason = if reason.is_empty() { "sherpa-onnx refused the model files." } else { &reason };
    Failure::new(kind, format!("Could not load Orukeet: {reason}"))
}

/// One line's reason: `D:\a\…\offline-model-config.cc:Validate:105 tokens: …` becomes `tokens: …`. onnxruntime
/// prints a coloured, timestamped record that sherpa-onnx then repeats, so those records give none.
fn reason_in(line: &str) -> &str {
    let line = line.trim();
    if line.contains("[E:onnxruntime") || line.contains("[W:onnxruntime") {
        return "";
    }
    for (i, _) in line.match_indices(':') {
        let (prefix, rest) = (&line[..i], &line[i + 1..]);
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        // Only a source location qualifies, not a time such as 18:43.
        let source = prefix.contains(".cc:") || prefix.contains(".h:") || prefix.contains(".cpp:");
        if digits > 0 && rest[digits..].starts_with(' ') && source {
            return rest[digits + 1..].trim();
        }
    }
    line
}

/// Ownkey's `hotwords_string`: each term's words joined by one space, and the terms by `/`, sherpa-onnx's
/// separator. Unlike Ownkey, "/" and control characters split words, so a lone "/" gives no empty hotword.
pub fn hotwords_string(terms: &[&str]) -> String {
    let collapse = |term: &&str| {
        term.replace(|c: char| c == '/' || c.is_control(), " ").split_whitespace().collect::<Vec<_>>().join(" ")
    };
    terms.iter().map(collapse).filter(|term| !term.is_empty()).collect::<Vec<_>>().join("/")
}

fn decode(recognizer: &OfflineRecognizer, pcm: &[i16], hotwords: &str) -> Result<Recognized, Failure> {
    let samples: Vec<f32> = pcm.iter().map(|&s| f32::from(s) / 32_768.0).collect();
    let stream =
        if hotwords.is_empty() { recognizer.create_stream() } else { recognizer.create_stream_with_hotwords(hotwords) };
    stream.accept_waveform(SAMPLE_RATE, &samples);
    recognizer.decode(&stream);
    let result = stream.get_result().ok_or_else(|| Failure::new(Failed, "Orukeet returned no result."))?;
    let seconds = |values: Option<Vec<f32>>| values.unwrap_or_default().into_iter().map(f64::from).collect();
    let (timestamps, durations) = (seconds(result.timestamps), seconds(result.durations));
    Ok(Recognized { text: result.text.trim().to_owned(), tokens: result.tokens, timestamps, durations })
}

pub fn log(message: &str) {
    eprintln!("rukoo-voice-local: {message}");
}
