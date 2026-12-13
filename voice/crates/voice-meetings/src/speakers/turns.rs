//! Who said which words: stored turns applied to a window's recognized words, speaker cuts for the
//! window boundary, and passages from Mistral's labelled segments. From Ownkey's live path
//! (`meetings/segmentation.py:58-68`, `:91-122`): a word takes a speaker when exactly one speaker's
//! turns overlap it, and a passage starts at every speaker change or 0.9 s pause. Voice adds two
//! rules: a clear majority takes a word several speakers overlap (`MAJORITY_RULE`), and a run of
//! words without a speaker under 0.6 s between two words of one speaker takes that speaker, so a
//! backchannel doesn't split a sentence. Turn times are meeting ms; word times meeting seconds.

use crate::segmentation::{draft, seconds_to_ms, words, Draft, Token, PASSAGE_PAUSE_SECONDS, RATE};
use crate::transcript::StoredSegment;

const BRIDGE_MS: f64 = 600.0;
/// Only a hand-over with a gap of at most this many ms suggests a cut.
const CUT_GAP_MS: u64 = 2_000;
/// Rule (d): when several speakers overlap a word, one with at least twice the next's overlap and
/// half the word takes it. The AMI test (`tests/speakers_ami.rs`, real Nemotron worker, oracle
/// words) scored 87.5 % of transcript time with rules (a) to (c) alone and 92.1 % with it.
const MAJORITY_RULE: bool = true;

/// One speaker's turn in meeting milliseconds.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Turn {
    pub speaker: String,
    pub start: u64,
    pub end: u64,
}

/// Where a window starting at meeting sample `window_start` may be cut because one voice hands
/// over to another, in samples from the window start: a change between two speakers with a gap of
/// 0 to 2 s and no third turn over its midpoint. A port of Ownkey's `turn_boundaries`.
pub fn turn_cuts(turns: &[Turn], window_start: u64) -> Vec<usize> {
    let mut ordered: Vec<&Turn> = turns.iter().collect();
    ordered.sort_by_key(|t| t.start);
    let mut cuts = Vec::new();
    for pair in ordered.windows(2) {
        let (before, after) = (pair[0], pair[1]);
        if before.speaker == after.speaker || after.start < before.end || after.start - before.end > CUT_GAP_MS {
            continue;
        }
        // Twice the midpoint in ms, to stay in integers.
        let twice = before.end + after.start;
        if ordered.iter().any(|s| 2 * s.start < twice && twice < 2 * s.end) {
            continue;
        }
        if let Some(cut) = (twice * (RATE as u64 / 1000) / 2).checked_sub(window_start) {
            cuts.push(cut as usize);
        }
    }
    cuts
}

/// The distinct speakers whose turns overlap `[start, end)` in ms, with how much each overlaps.
fn overlapping(turns: &[Turn], start: f64, end: f64) -> Vec<(String, f64)> {
    let mut found: Vec<(String, f64)> = Vec::new();
    for t in turns.iter().filter(|t| (t.start as f64) < end && (t.end as f64) > start) {
        let (a, b) = ((t.start as f64).max(start), (t.end as f64).min(end));
        let share = (b - a).max(0.0);
        match found.iter_mut().find(|(s, _)| *s == t.speaker) {
            Some((_, total)) => *total += share,
            None => found.push((t.speaker.clone(), share)),
        }
    }
    found
}

/// The speaker of the span `[start, end)` in ms: the only one overlapping it, or with rule (d) a
/// clear majority.
fn span_speaker(turns: &[Turn], start: f64, end: f64, majority: bool) -> Option<String> {
    let mut found = overlapping(turns, start, end);
    if found.len() == 1 {
        return found.pop().map(|(s, _)| s);
    }
    if majority && found.len() > 1 {
        found.sort_by(|a, b| b.1.total_cmp(&a.1));
        let (best, next) = (found[0].1, found[1].1);
        if best >= 2.0 * next && best >= (end - start) / 2.0 {
            return Some(found.swap_remove(0).0);
        }
    }
    None
}

/// The speaker of each word of `owned` (see the module docs for the rules).
pub fn word_speakers(owned: &[Token], turns: &[Turn]) -> Vec<Option<String>> {
    let spans: Vec<(f64, f64)> =
        words(owned).iter().map(|w| (w[0].start * 1000.0, w[w.len() - 1].end * 1000.0)).collect();
    let mut speakers: Vec<Option<String>> =
        spans.iter().map(|&(at, until)| span_speaker(turns, at, until, MAJORITY_RULE)).collect();
    // (c): bridge a short run without a speaker between two words of the same speaker.
    let mut i = 0;
    while i < speakers.len() {
        if speakers[i].is_some() {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < speakers.len() && speakers[j].is_none() {
            j += 1;
        }
        if i > 0 && j < speakers.len() && speakers[i - 1] == speakers[j] && spans[j - 1].1 - spans[i].0 < BRIDGE_MS {
            let speaker = speakers[j].clone();
            speakers[i..j].fill(speaker);
        }
        i = j;
    }
    speakers
}

/// Groups a window's owned words into passages, as `timed_passages` does, and also starts a new
/// passage where the speaker changes. Each draft carries its words' speaker.
pub fn speaker_passages(owned: &[Token], turns: &[Turn]) -> Vec<Draft> {
    let speakers = word_speakers(owned, turns);
    let mut passages: Vec<(f64, f64, Vec<Token>, Option<String>)> = Vec::new();
    for (word, speaker) in words(owned).into_iter().zip(speakers) {
        let (at, until) = (word[0].start, word[word.len() - 1].end);
        match passages.last_mut() {
            Some(last) if last.3 == speaker && at - last.1 < PASSAGE_PAUSE_SECONDS => {
                last.1 = last.1.max(until);
                last.2.extend_from_slice(word);
            }
            _ => passages.push((at.max(0.0), until, word.to_vec(), speaker)),
        }
    }
    passages
        .into_iter()
        .filter_map(|(start, end, tokens, speaker)| {
            let text: String = tokens.iter().map(|t| t.text.as_str()).collect();
            Some(Draft { speaker, ..draft(seconds_to_ms(start), seconds_to_ms(end), &text, tokens)? })
        })
        .collect()
}

/// The speaker of a whole window, for recognizers without timings: the only one overlapping it.
pub fn window_speaker(turns: &[Turn], start_ms: u64, end_ms: u64) -> Option<String> {
    span_speaker(turns, start_ms as f64, end_ms as f64, false)
}

/// The speaker a stored passage without one can get later: the only speaker overlapping it, or
/// with rule (d) a clear majority, since a passage let go during a stall often overlaps several.
pub fn passage_speaker(turns: &[Turn], start_ms: u64, end_ms: u64) -> Option<String> {
    span_speaker(turns, start_ms as f64, end_ms as f64, MAJORITY_RULE)
}

/// The speaker whose turns overlap `[start_ms, end_ms)` the longest; a tie goes to the one whose
/// turn came first in `turns`. None when no turn overlaps it.
pub fn longest_speaker(turns: &[Turn], start_ms: u64, end_ms: u64) -> Option<String> {
    let mut best: Option<(String, f64)> = None;
    for (speaker, share) in overlapping(turns, start_ms as f64, end_ms as f64) {
        if share > 0.0 && best.as_ref().is_none_or(|(_, most)| share > *most) {
            best = Some((speaker, share));
        }
    }
    best.map(|(speaker, _)| speaker)
}

/// Passages from the segments Mistral's realtime stream returned for one window: one per run of
/// the same speaker (`speaker_of`), with times clamped to `[start_ms, end_ms]`. Labelled segments
/// are whole phrases and join with a space; unlabelled ones are deltas with their own spacing.
pub fn segment_passages(
    segments: &[StoredSegment],
    start_ms: u64,
    end_ms: u64,
    speaker_of: impl Fn(&StoredSegment) -> Option<String>,
) -> Vec<Draft> {
    let mut runs: Vec<(u64, u64, String, Option<String>)> = Vec::new();
    for segment in segments {
        let speaker = speaker_of(segment);
        let a = segment.start.clamp(start_ms, end_ms);
        let b = segment.end.clamp(a, end_ms);
        match runs.last_mut() {
            Some(run) if run.3 == speaker => {
                if segment.label.is_some()
                    && !run.2.ends_with(char::is_whitespace)
                    && !segment.text.starts_with(char::is_whitespace)
                {
                    run.2.push(' ');
                }
                run.2.push_str(&segment.text);
                run.0 = run.0.min(a);
                run.1 = run.1.max(b);
            }
            _ => runs.push((a, b, segment.text.clone(), speaker)),
        }
    }
    runs.into_iter()
        .filter_map(|(a, b, text, speaker)| Some(Draft { speaker, ..draft(a, b, &text, Vec::new())? }))
        .collect()
}
