//! pyannoteAI's side of diarizing a stopped meeting's track: the track as one WAV file, and
//! pyannoteAI's turns back in meeting time.
//!
//! The file holds the track's stretches of audio back to back, read by meeting time as the
//! followers read them, with 0.5 s of silence for each real gap ([`DRIFT_GAP`] or more): enough
//! for pyannoteAI to hear a break, while a long pause costs no upload and no processing. A stream
//! clock records where each stretch came from, so every turn maps back to the meeting time it was
//! heard at; a turn in the silence alone maps to nothing, and one across it is cut in two. On the
//! microphone the bleed gate silences the call's speech first, as for Nemotron; the call is never
//! gated.
//!
//! The file is written a minute at a time, so a long meeting never sits in memory whole, into the
//! meeting's `audio` folder, which retention removes with the audio and bucket sync never reads.
//! It is deleted when the run ends, whatever happened; a run that died leaves it for the next run
//! of that track to replace.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use voice_audio::SegmentWriter;
use voice_core::speakers::pyannote::{BatchDiarizer, BatchStage, RawTurn, STOPPED_MESSAGE};
use voice_core::ErrorKind;
use voice_protocol::{SplitStage, Track};

use crate::library::MeetingDir;
use crate::pipeline::DRIFT_GAP;
use crate::reader::{TrackReader, PER_MS};
use crate::speakers::clock::StreamClock;
use crate::speakers::split::{mute, SplitError};
use crate::speakers::turns::Turn;

/// The silence that stands for a gap: 0.5 s.
pub(crate) const GAP_SILENCE: u64 = 8_000;
/// The track is read a minute at a time.
const CHUNK: u64 = 60_000 * PER_MS;

/// What pyannoteAI heard: its turns in meeting ms, under its own labels, by start, and the
/// samples the bleed gate silenced.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Uploaded {
    pub turns: Vec<Turn>,
    pub gated: u64,
}

/// Where a run puts the WAV file of `track`.
pub(crate) fn wav_path(dir: &MeetingDir, track: Track) -> PathBuf {
    dir.audio_dir()
        .join(format!("diarize-{}.wav", track.as_str()))
}

/// The WAV file, deleted when the run ends.
struct TempWav(PathBuf);

impl Drop for TempWav {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Writes the track as one WAV file, silent inside the gate's stretches, has `diarizer` diarize
/// it and maps its turns to meeting time. pyannoteAI can't say how far it got, so `progress`
/// hears the run's stage only: uploading from the start, while the file is written and sent, then
/// queued and running as the job reports them, and running once its turns are back. A set `stop`
/// ends the run at its next step, also while the job runs.
pub(crate) fn diarize(
    dir: &MeetingDir,
    track: Track,
    reader: &TrackReader,
    gate: &[(u64, u64)],
    diarizer: &dyn BatchDiarizer,
    stop: &AtomicBool,
    progress: &dyn Fn(SplitStage),
) -> Result<Uploaded, SplitError> {
    let stopped = || stop.load(Ordering::SeqCst) || !dir.path().is_dir();
    let end_ms = reader.end().div_ceil(PER_MS);
    progress(SplitStage::Uploading);
    let path = wav_path(dir, track);
    let _ = fs::remove_file(&path);
    let wav = TempWav(path);
    let (clock, gated) = write_track(&wav.0, reader, gate, &stopped)?;
    let mut stage = |stage: BatchStage| progress(split_stage(stage));
    let raw = match diarizer.diarize_wav(&wav.0, stop, &mut stage) {
        Ok(raw) => raw,
        Err(_) if stopped() => return Err(SplitError::Stopped),
        Err(e) if e.kind == ErrorKind::Provider && e.message == STOPPED_MESSAGE => {
            return Err(SplitError::Stopped)
        }
        Err(e) => return Err(SplitError::Cloud(e)),
    };
    drop(wav);
    if stopped() {
        return Err(SplitError::Stopped);
    }
    // A job that was done at its first poll never said it ran.
    progress(SplitStage::Running);
    Ok(Uploaded {
        turns: map_turns(&raw, &clock, end_ms),
        gated,
    })
}

/// A pyannoteAI job's stage as the bridge names it.
fn split_stage(stage: BatchStage) -> SplitStage {
    match stage {
        BatchStage::Uploading => SplitStage::Uploading,
        BatchStage::Queued => SplitStage::Queued,
        BatchStage::Running => SplitStage::Running,
    }
}

/// Writes the track's stretches of audio to `path`, a 16 kHz mono 16-bit WAV, with
/// [`GAP_SILENCE`] for each gap of [`DRIFT_GAP`] or more, and returns the clock of what went in
/// and the samples the gate silenced.
fn write_track(
    path: &std::path::Path,
    reader: &TrackReader,
    gate: &[(u64, u64)],
    stopped: &dyn Fn() -> bool,
) -> Result<(StreamClock, u64), SplitError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut writer = SegmentWriter::create(path)?;
    let mut clock = StreamClock::new();
    let mut gated = 0;
    let mut fed = 0;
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
        match reader.next_audio(fed) {
            Some(next) => {
                if next - fed >= DRIFT_GAP && clock.last_is_real() {
                    writer.append(&vec![0i16; GAP_SILENCE as usize])?;
                    clock.pad(GAP_SILENCE);
                }
                fed = next;
            }
            None => break,
        }
    }
    // The header counts every sample already; the file only has to close before the upload
    // reads it.
    drop(writer.into_file());
    Ok((clock, gated))
}

/// pyannoteAI's turns, in seconds of the file, as turns in meeting ms by start: the real audio of
/// each, up to `end_ms`, the track's end. A turn wholly in the silence for a gap goes, and one
/// across that silence becomes a turn on each side of it.
fn map_turns(raw: &[RawTurn], clock: &StreamClock, end_ms: u64) -> Vec<Turn> {
    let sent = clock.sent();
    let at = |seconds: f64| ((seconds.max(0.0) * 16_000.0).round() as u64).min(sent);
    let mut turns = Vec::new();
    for turn in raw {
        if !turn.start_s.is_finite() || !turn.end_s.is_finite() || turn.end_s <= turn.start_s {
            continue;
        }
        for (from, to) in clock.split(at(turn.start_s), at(turn.end_s)) {
            let start = from / PER_MS;
            let end = to.div_ceil(PER_MS).min(end_ms);
            if end > start {
                turns.push(Turn {
                    speaker: turn.speaker.clone(),
                    start,
                    end,
                });
            }
        }
    }
    turns.sort_by(|a, b| {
        a.start
            .cmp(&b.start)
            .then_with(|| a.speaker.cmp(&b.speaker))
    });
    turns
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(speaker: &str, start_s: f64, end_s: f64) -> RawTurn {
        RawTurn {
            speaker: speaker.into(),
            start_s,
            end_s,
        }
    }

    fn turn(speaker: &str, start: u64, end: u64) -> Turn {
        Turn {
            speaker: speaker.into(),
            start,
            end,
        }
    }

    #[test]
    fn turns_map_back_to_meeting_time_across_the_silence_for_a_gap() {
        // 3 s from meeting 1 s, the silence for a gap, then 2 s from meeting 20 s.
        let mut clock = StreamClock::new();
        clock.append(16_000, 48_000);
        clock.pad(GAP_SILENCE);
        clock.append(320_000, 32_000);
        let turns = map_turns(
            &[
                raw("B", 3.6, 4.5),
                raw("A", 0.5, 2.0),
                // Wholly in the silence.
                raw("C", 3.1, 3.4),
                // Across it: a turn on each side.
                raw("A", 2.5, 3.75),
                // Past the end of the file, and malformed ones.
                raw("B", 5.0, 9.0),
                raw("D", 2.0, 1.0),
                raw("D", f64::NAN, 1.0),
            ],
            &clock,
            22_000,
        );
        assert_eq!(
            turns,
            vec![
                turn("A", 1_500, 3_000),
                turn("A", 3_500, 4_000),
                turn("A", 20_000, 20_250),
                turn("B", 20_100, 21_000),
                turn("B", 21_500, 22_000),
            ]
        );
    }

    #[test]
    fn every_job_stage_has_its_bridge_name() {
        assert_eq!(split_stage(BatchStage::Uploading), SplitStage::Uploading);
        assert_eq!(split_stage(BatchStage::Queued), SplitStage::Queued);
        assert_eq!(split_stage(BatchStage::Running), SplitStage::Running);
    }

    #[test]
    fn the_end_of_the_track_bounds_every_turn() {
        let mut clock = StreamClock::new();
        clock.append(0, 32_000);
        assert_eq!(
            map_turns(&[raw("A", 0.0, 2.0)], &clock, 1_500),
            vec![turn("A", 0, 1_500)]
        );
        assert!(map_turns(&[raw("A", 0.0, 2.0)], &StreamClock::new(), 1_500).is_empty());
    }
}
