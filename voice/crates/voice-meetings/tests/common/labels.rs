//! Synthetic audio and a deterministic diarizer for speaker-label tests.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use voice_core::speakers::{DiarError, DiarErrorKind, DiarStream, Diarizer, Probs, StreamGeometry};

use super::RATE;

/// Samples per diarizer frame: 10 ms.
pub const FRAME: usize = 160;
/// Below this a frame holds no voice. Recorded quiet is ±50, so pushed padding (exact zeros) can
/// be told from recorded silence.
pub const VOICE_FLOOR: u16 = 1000;
pub const QUIET: i16 = 50;
pub const SCRIPTED_SPEAKERS: usize = 8;

pub fn amplitude(k: usize) -> i16 {
    2000 + 1000 * k as i16
}

pub fn hidden_speaker(pcm: &[i16]) -> Option<usize> {
    let loudest = pcm.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0);
    (loudest >= VOICE_FLOOR).then(|| (loudest as usize).saturating_sub(1500) / 1000)
}

/// A call made of `(seconds, speaker)` pieces: speaker `k` is a 296 Hz square wave of
/// [`amplitude`]`(k)`, `None` is quiet at ±50.
pub fn voices(pieces: &[(f64, Option<usize>)]) -> Vec<i16> {
    let mut out = Vec::new();
    for &(seconds, speaker) in pieces {
        let n = (seconds * RATE as f64).round() as usize;
        let level = speaker.map_or(QUIET, amplitude);
        out.extend((0..n).map(|i| if (i / 27) % 2 == 0 { level } else { -level }));
    }
    out
}

pub fn timeline_of(pieces: &[(f64, Option<usize>)], offset: u64) -> Vec<(u64, u64, usize)> {
    let mut out = Vec::new();
    let mut at = offset as f64;
    for &(seconds, speaker) in pieces {
        let end = at + seconds * 1000.0;
        if let Some(k) = speaker {
            out.push((at.round() as u64, end.round() as u64, k));
        }
        at = end;
    }
    out
}

/// The hidden speaker who talks most inside `[start, end)` ms.
pub fn who(timeline: &[(u64, u64, usize)], start: u64, end: u64) -> Option<usize> {
    let mut best: Option<(u64, usize)> = None;
    for &(a, b, k) in timeline {
        let shared = b.min(end).saturating_sub(a.max(start));
        if shared > 0 && best.is_none_or(|(s, _)| shared > s) {
            best = Some((shared, k));
        }
    }
    best.map(|(_, k)| k)
}

/// What a [`ScriptedDiarizer`] does and saw. Push numbers count from 1 over every stream.
#[derive(Default)]
pub struct Script {
    pub opens: usize,
    pub crash_all: bool,
}

/// A diarizer that needs no model: it hears each frame's hidden speaker from its loudness,
/// numbers the voices of each stream in the order it hears them, and shifts those numbers by
/// three per stream, so every new stream calls the same voices something else.
#[derive(Clone, Default)]
pub struct ScriptedDiarizer {
    pub script: Arc<Mutex<Script>>,
}

impl ScriptedDiarizer {
    pub fn new() -> ScriptedDiarizer {
        ScriptedDiarizer::default()
    }

    pub fn script(&self) -> MutexGuard<'_, Script> {
        self.script.lock().unwrap()
    }
}

impl Diarizer for ScriptedDiarizer {
    fn open(&self) -> Result<Box<dyn DiarStream>, DiarError> {
        let mut script = self.script();
        let number = script.opens;
        script.opens += 1;
        Ok(Box::new(ScriptedStream {
            script: self.script.clone(),
            number,
            labels: HashMap::new(),
            buffer: Vec::new(),
            committed: 0,
            finished: false,
        }))
    }
}

struct ScriptedStream {
    script: Arc<Mutex<Script>>,
    number: usize,
    labels: HashMap<usize, usize>,
    buffer: Vec<i16>,
    committed: usize,
    finished: bool,
}

impl ScriptedStream {
    fn label(&mut self, hidden: usize) -> usize {
        let next = self.labels.len();
        let shift = self.number * 3;
        *self.labels.entry(hidden).or_insert((next + shift) % SCRIPTED_SPEAKERS)
    }

    fn commit(&mut self, tail: bool) -> Probs {
        let count = if tail { self.buffer.len() } else { self.buffer.len() / FRAME * FRAME };
        let pcm: Vec<_> = self.buffer.drain(..count).collect();
        let frames = pcm.len().div_ceil(FRAME);
        let mut values = Vec::with_capacity(frames * SCRIPTED_SPEAKERS);
        for frame in pcm.chunks(FRAME) {
            let label = hidden_speaker(frame).map(|id| self.label(id));
            values.extend((0..SCRIPTED_SPEAKERS).map(|id| if Some(id) == label { 0.95 } else { 0.02 }));
        }
        let first_frame = self.committed as u64;
        self.committed += frames;
        Probs { first_frame, frames, speakers: SCRIPTED_SPEAKERS, values }
    }
}

impl DiarStream for ScriptedStream {
    fn geometry(&self) -> StreamGeometry {
        StreamGeometry { speakers: SCRIPTED_SPEAKERS, seconds_per_frame: 0.01 }
    }

    fn push(&mut self, pcm: &[i16]) -> Result<Probs, DiarError> {
        assert!(!self.finished, "a push after finish");
        if self.script.lock().unwrap().crash_all {
            return Err(DiarError::new(DiarErrorKind::Crashed, "The scripted worker crashed."));
        }
        self.buffer.extend_from_slice(pcm);
        Ok(self.commit(false))
    }

    fn finish(&mut self) -> Result<Probs, DiarError> {
        self.finished = true;
        Ok(self.commit(true))
    }

    fn worker_pid(&self) -> Option<u32> {
        Some(40_000 + self.number as u32)
    }
}
