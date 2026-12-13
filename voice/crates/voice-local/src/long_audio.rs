//! Long dictation, ported from Ownkey (`local_transcription.py:189-234`, `meetings/segmentation.py`): audio
//! is cut at pauses and decoded window by window, each with a little audio on both sides for context.

use crate::protocol::Failure;
use serde::Serialize;

const RATE: usize = 16_000;
pub const SPLIT_ABOVE: usize = 15 * RATE; // Untimed audio longer than this is split (`local_transcription.py:189-190`).
const WINDOW: usize = 28 * RATE; // Audio handed to the boundary search per step.
const FRAME: usize = 800; // Energy is measured in 50 ms frames.
const CORE_LIMIT: usize = 27 * RATE; // No window owns more than 27 s.
const LEFT_CONTEXT: usize = 9_600; // 600 ms decoded with a window but owned by the one before.
const RIGHT_CONTEXT: usize = 3_200; // 200 ms decoded with a window but owned by the one after.
const SILENCE: usize = 5 * RATE; // Five seconds without speech end a window, so silence doesn't fill one up.
const LIMIT_SEARCH: usize = 8 * RATE; // A forced cut picks the quietest frame in the last 8 s before the limit.
const HISTORY_FRAMES: usize = 200; // The quiet threshold looks back at most 200 frames (10 s).
const MIN_THRESHOLD: f64 = 60.0;

/// What a decode returns, with times in seconds from the start of the decoded audio.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Recognized {
    pub text: String,
    pub tokens: Vec<String>,
    pub timestamps: Vec<f64>,
    pub durations: Vec<f64>,
}

/// Where the next window ends in the non-empty `samples`, `meetings/segmentation.py` `next_boundary` without
/// speaker cuts. `None` means more audio is needed first; with `last` set there is always an answer.
fn next_boundary(samples: &[i16], last: bool) -> Option<usize> {
    let total = samples.len();
    let mean = |frame: &[i16]| frame.iter().map(|&s| f64::from(s).abs()).sum::<f64>() / FRAME as f64;
    let energy: Vec<f64> = samples.chunks_exact(FRAME).map(mean).collect();
    let (mut run, mut heard) = (0, false);
    let paused = (0..energy.len().min(CORE_LIMIT / FRAME)).find_map(|i| {
        let quiet = energy[i] < quiet_threshold(&energy[(i + 1).saturating_sub(HISTORY_FRAMES)..=i]);
        heard |= !quiet;
        run = if quiet { run + 1 } else { 0 };
        let elapsed = (i + 1) * FRAME;
        // Quiet needed for a cut: 800 ms, or 300 ms once the window is 12 s long.
        let needed = if elapsed >= 12 * RATE { 4_800 } else { 12_800 };
        match heard {
            true if run * FRAME >= needed => Some(elapsed - run * FRAME / 2), // The middle of the quiet stretch.
            false if elapsed >= SILENCE => Some(elapsed),
            _ => None,
        }
    });
    let (low, high) = ((CORE_LIMIT - LIMIT_SEARCH) / FRAME, CORE_LIMIT / FRAME);
    let quietest = || (low..high).fold(low, |best, i| if energy[i] < energy[best] { i } else { best });
    let boundary = paused
        .or_else(|| (total >= CORE_LIMIT + RIGHT_CONTEXT).then(|| quietest() * FRAME + FRAME / 2))
        .or_else(|| last.then(|| total.min(CORE_LIMIT)));
    boundary.filter(|&end| last || end + RIGHT_CONTEXT <= total)
}

/// `max(60, 8 % of the 90th percentile of the non-zero frames)`, with numpy's linear interpolation.
fn quiet_threshold(history: &[f64]) -> f64 {
    let mut heard: Vec<f64> = history.iter().copied().filter(|&e| e > 0.0).collect();
    if heard.is_empty() {
        return MIN_THRESHOLD;
    }
    heard.sort_by(f64::total_cmp);
    let rank = 0.9 * (heard.len() - 1) as f64;
    let (below, above) = (rank.floor() as usize, rank.ceil() as usize);
    MIN_THRESHOLD.max(0.08 * (heard[below] + (heard[above] - heard[below]) * (rank - below as f64)))
}

/// Decodes long audio window by window, `decode` getting each window with its context, and joins the result.
pub fn transcribe<F>(pcm: &[i16], mut decode: F) -> Result<Recognized, Failure>
where
    F: FnMut(&[i16]) -> Result<Recognized, Failure>,
{
    let seconds = |samples: usize| samples as f64 / RATE as f64;
    let (mut joined, mut parts, mut end) = (Recognized::default(), Vec::new(), 0);
    // Each window owns `start..end`, decoded with context on both sides; together they cover `pcm` once.
    while end < pcm.len() {
        let start = end;
        let core = &pcm[start..(start + WINDOW).min(pcm.len())];
        // A full 28 s window and the last one always have a boundary; the fallback only keeps the loop moving.
        let length = next_boundary(core, start + core.len() >= pcm.len()).unwrap_or(core.len().min(CORE_LIMIT));
        end = start + length.max(1);
        let left = start.saturating_sub(LEFT_CONTEXT);
        // `np.any(np.abs(samples) > .002)` on float samples: a window without speech isn't decoded.
        if !pcm[start..end].iter().any(|&s| f64::from(s).abs() / 32_768.0 > 0.002) {
            continue;
        }
        let result = decode(&pcm[left..(end + RIGHT_CONTEXT).min(pcm.len())])?;
        if result.tokens.is_empty() {
            parts.push(result.text.trim().to_owned());
            continue;
        }
        // Ownkey's `owned_tokens`: a word belongs to the window that holds its middle, so a word that two
        // windows both hear is kept once. A piece that starts with whitespace starts a word.
        let mut words: Vec<Vec<(String, f64, f64)>> = Vec::new();
        for (i, piece) in result.tokens.into_iter().enumerate() {
            let at = seconds(left) + result.timestamps.get(i).copied().unwrap_or(0.0);
            let until = at + result.durations.get(i).copied().unwrap_or(0.2).max(0.02);
            match words.last_mut() {
                Some(word) if !piece.starts_with(char::is_whitespace) => word.push((piece, at, until)),
                _ => words.push(vec![(piece, at, until)]),
            }
        }
        let (owned, first) = (seconds(start)..seconds(end), joined.tokens.len());
        for word in words.into_iter().filter(|word| owned.contains(&((word[0].1 + word[word.len() - 1].2) / 2.0))) {
            for (piece, at, until) in word {
                joined.timestamps.push(at);
                joined.durations.push(until - at);
                joined.tokens.push(piece);
            }
        }
        parts.push(joined.tokens[first..].concat().trim().to_owned());
    }
    parts.retain(|text| !text.is_empty());
    joined.text = parts.join(" ");
    Ok(joined)
}
