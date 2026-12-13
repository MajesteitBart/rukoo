//! pyannoteAI's side of diarizing a stopped meeting's track: the track's stretches of audio back
//! to back in one WAV, with 0.5 s of silence for each real gap ([`DRIFT_GAP`] or more), so a long
//! pause costs no upload; a stream clock maps every turn back to meeting time and cuts one across a
//! gap's silence in two. The microphone is bleed-gated first, as for Nemotron. The file is written
//! a minute at a time into the meeting's `audio` folder, which retention removes and sync never
//! reads, and deleted when the run ends; a run that died leaves it for the next one to replace.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use voice_audio::SegmentWriter;
use voice_core::speakers::pyannote::{BatchDiarizer, BatchStage, RawTurn, STOPPED_MESSAGE};
use voice_core::ErrorKind;
use voice_protocol::{SplitStage, Track};

use crate::library::MeetingDir;
use crate::pipeline::DRIFT_GAP;
use crate::reader::{TrackReader, PER_MS};
use crate::speakers::clock::StreamClock;
use crate::speakers::split::{mute, Heard, SplitError};
use crate::speakers::turns::Turn;

/// The silence that stands for a gap: 0.5 s.
const GAP_SILENCE: u64 = 8_000;
const CHUNK: u64 = 60_000 * PER_MS;

/// The WAV file, deleted when the run ends.
struct TempWav(PathBuf);

impl Drop for TempWav {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Has `diarizer` diarize the track, silent inside the gate's stretches, and maps its turns, under
/// its own labels, to meeting time. `progress` hears the stage only: uploading while the file is
/// written and sent, then queued and running as the job reports them, and running once its turns
/// are back. A set `stop` ends the run at its next step, also while the job runs.
pub(crate) fn diarize(
    dir: &MeetingDir,
    track: Track,
    reader: &TrackReader,
    gate: &[(u64, u64)],
    diarizer: &dyn BatchDiarizer,
    stop: &AtomicBool,
    progress: &dyn Fn(SplitStage),
) -> Result<Heard, SplitError> {
    let stopped = || stop.load(Ordering::SeqCst) || !dir.path().is_dir();
    let end_ms = reader.end().div_ceil(PER_MS);
    progress(SplitStage::Uploading);
    let path = dir.audio_dir().join(format!("diarize-{}.wav", track.as_str()));
    let _ = fs::remove_file(&path);
    let wav = TempWav(path);
    let (clock, gated) = write_track(&wav.0, reader, gate, &stopped)?;
    let mut stage = |stage: BatchStage| {
        progress(match stage {
            BatchStage::Uploading => SplitStage::Uploading,
            BatchStage::Queued => SplitStage::Queued,
            BatchStage::Running => SplitStage::Running,
        })
    };
    let raw = match diarizer.diarize_wav(&wav.0, stop, &mut stage) {
        Ok(raw) => raw,
        Err(_) if stopped() => return Err(SplitError::Stopped),
        Err(e) if e.kind == ErrorKind::Provider && e.message == STOPPED_MESSAGE => return Err(SplitError::Stopped),
        Err(e) => return Err(SplitError::Cloud(e)),
    };
    drop(wav);
    if stopped() {
        return Err(SplitError::Stopped);
    }
    // A job that was done at its first poll never said it ran.
    progress(SplitStage::Running);
    Ok(Heard { turns: map_turns(&raw, &clock, end_ms), labels: HashMap::new(), gated })
}

/// Writes the track's audio to `path` as a 16 kHz mono 16-bit WAV, with [`GAP_SILENCE`] for each
/// gap, and returns the clock of what went in and the samples the gate silenced.
fn write_track(
    path: &Path,
    reader: &TrackReader,
    gate: &[(u64, u64)],
    stopped: &dyn Fn() -> bool,
) -> Result<(StreamClock, u64), SplitError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut writer = SegmentWriter::create(path)?;
    let (mut clock, mut gated, mut fed) = (StreamClock::new(), 0, 0);
    loop {
        if stopped() {
            return Err(SplitError::Stopped);
        }
        if reader.covered(fed) {
            let span_end = reader.span_end(fed, 0).unwrap_or(fed);
            let len = (span_end - fed).min(CHUNK);
            let mut pcm = reader.read(fed, fed + len)?;
            gated += mute(&mut pcm, fed, gate);
            writer.append(&pcm)?;
            clock.append(fed, len);
            fed += len;
            continue;
        }
        let Some(next) = reader.next_audio(fed) else {
            break;
        };
        if next - fed >= DRIFT_GAP && clock.last_is_real() {
            writer.append(&vec![0i16; GAP_SILENCE as usize])?;
            clock.pad(GAP_SILENCE);
        }
        fed = next;
    }
    // The header counts every sample already; the file only has to close before the upload reads it.
    drop(writer.into_file());
    Ok((clock, gated))
}

/// pyannoteAI's turns, in seconds of the file, as turns in meeting ms by start: the real audio of
/// each, up to `end_ms`, the track's end.
fn map_turns(raw: &[RawTurn], clock: &StreamClock, end_ms: u64) -> Vec<Turn> {
    let sent = clock.sent();
    let at = |seconds: f64| ((seconds.max(0.0) * 16_000.0).round() as u64).min(sent);
    let mut turns = Vec::new();
    for turn in raw {
        if !turn.start_s.is_finite() || !turn.end_s.is_finite() || turn.end_s <= turn.start_s {
            continue;
        }
        for (from, to) in clock.split(at(turn.start_s), at(turn.end_s)) {
            let (start, end) = (from / PER_MS, to.div_ceil(PER_MS).min(end_ms));
            if end > start {
                turns.push(Turn { speaker: turn.speaker.clone(), start, end });
            }
        }
    }
    turns.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.speaker.cmp(&b.speaker)));
    turns
}
