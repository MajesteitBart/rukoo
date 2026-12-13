//! Detects a possibly silent macOS call tap. A single nonzero sample clears any notice and
//! establishes that audio works for the rest of the session. While every sample is exactly zero,
//! count consecutive time with another process's output open; reset when no output is open. If
//! Core Audio cannot report output activity, wait four times the normal threshold. A call app can
//! hold output open while playing silence, so the notice only says recording appears silent and
//! leaves capture running.

/// Exact zeros while another app's output is open, this long in a row, make the call silent.
pub const DEFAULT_THRESHOLD_MS: u64 = 60_000;
/// When nobody can tell whether anything plays, the check waits this many times as long.
const UNKNOWN_FACTOR: u64 = 4;

/// What the check found out with one block.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// Only exact zeros since meeting time `since`, while sound played elsewhere.
    Silent { since: u64 },
    /// The first sound after the check said the call was silent.
    Sound,
}

#[derive(Debug, Clone)]
pub struct SilenceCheck {
    threshold_ms: u64,
    /// A sample that wasn't zero arrived: the grant works.
    heard: bool,
    /// The check said the call is silent.
    flagged: bool,
    /// Where the zeros started, in meeting time.
    since: Option<u64>,
    playing_ms: u64,
    unknown_ms: u64,
}

impl SilenceCheck {
    pub fn new(threshold_ms: u64) -> Self {
        let threshold_ms = threshold_ms.max(1);
        Self { threshold_ms, heard: false, flagged: false, since: None, playing_ms: 0, unknown_ms: 0 }
    }

    /// One block: `ms` of audio that arrived at meeting time `at`, all of it exactly zero or not,
    /// while another app played (`Some(true)`), didn't (`Some(false)`) or nobody could tell.
    pub fn feed(&mut self, zero: bool, ms: u64, at: u64, playing: Option<bool>) -> Option<Verdict> {
        if self.heard {
            return None;
        }
        if !zero {
            self.heard = true;
            return self.flagged.then_some(Verdict::Sound);
        }
        let since = *self.since.get_or_insert(at.saturating_sub(ms));
        match playing {
            Some(true) => self.playing_ms += ms,
            // Zeros while no app's output is open are what a working tap gives: start again.
            Some(false) => (self.playing_ms, self.unknown_ms) = (0, 0),
            None => self.unknown_ms += ms,
        }
        let long_enough = self.playing_ms >= self.threshold_ms || self.unknown_ms >= self.threshold_ms * UNKNOWN_FACTOR;
        if self.flagged || !long_enough {
            return None;
        }
        self.flagged = true;
        Some(Verdict::Silent { since })
    }

    /// The check says the call is silent now.
    pub fn silent(&self) -> bool {
        self.flagged && !self.heard
    }

    /// The source delivered sound this session, so the system lets Voice record it.
    pub fn heard(&self) -> bool {
        self.heard
    }
}

/// Whether a block is digital silence: every sample exactly zero, as a denied tap delivers.
pub fn all_zero(samples: &[f32]) -> bool {
    samples.iter().all(|&s| s == 0.0)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    /// Feeds `seconds` of 10 ms blocks from meeting time `from`, returning the verdicts.
    fn run(
        check: &mut SilenceCheck,
        from: u64,
        seconds: u64,
        zero: bool,
        playing: Option<bool>,
    ) -> Vec<(u64, Verdict)> {
        let blocks = (1..=seconds * 100).map(|n| from + n * 10);
        blocks.filter_map(|at| Some((at, check.feed(zero, 10, at, playing)?))).collect()
    }

    #[test]
    fn zeros_from_the_start_while_another_app_plays_are_reported_once() {
        let mut check = SilenceCheck::new(DEFAULT_THRESHOLD_MS);
        assert_eq!(run(&mut check, 1_000, 90, true, Some(true)), vec![(61_000, Verdict::Silent { since: 1_000 })]);
        assert!(check.silent() && !check.heard());
    }

    #[test]
    fn without_knowing_what_plays_it_waits_four_times_as_long() {
        let mut check = SilenceCheck::new(DEFAULT_THRESHOLD_MS);
        assert_eq!(run(&mut check, 0, 300, true, None), vec![(240_000, Verdict::Silent { since: 0 })]);
    }

    #[test]
    fn real_audio_proves_the_grant() {
        let mut check = SilenceCheck::new(DEFAULT_THRESHOLD_MS);
        assert!(run(&mut check, 0, 5, false, Some(true)).is_empty());
        assert!(check.heard());
        // Zeros after real audio are a quiet call, never a denied grant.
        assert!(run(&mut check, 5_000, 600, true, Some(true)).is_empty());
        assert!(!check.silent());
    }

    #[test]
    fn the_first_sound_after_the_notice_takes_it_back() {
        let mut check = SilenceCheck::new(1_000);
        assert_eq!(run(&mut check, 0, 2, true, Some(true)), vec![(1_000, Verdict::Silent { since: 0 })]);
        assert_eq!(check.feed(false, 10, 2_010, Some(true)), Some(Verdict::Sound));
        assert!(check.heard() && !check.silent());
        assert_eq!(check.feed(false, 10, 2_020, Some(true)), None);
        assert!(run(&mut check, 2_020, 10, true, Some(true)).is_empty());
    }

    #[test]
    fn only_time_in_a_row_with_an_output_open_counts() {
        let mut check = SilenceCheck::new(1_000);
        // Nothing open, then half a second open: not enough.
        assert!(run(&mut check, 0, 1, true, Some(false)).is_empty());
        for n in 1..=50 {
            assert_eq!(check.feed(true, 10, 1_000 + n * 10, Some(true)), None);
        }
        // Ten seconds with no output open start the count again.
        assert!(run(&mut check, 1_500, 10, true, Some(false)).is_empty());
        assert!(run(&mut check, 11_500, 0, true, Some(true)).is_empty());
        for n in 1..=50 {
            assert_eq!(check.feed(true, 10, 11_500 + n * 10, Some(true)), None);
        }
        // A full second in a row says it.
        assert_eq!(run(&mut check, 12_000, 1, true, Some(true)), vec![(12_500, Verdict::Silent { since: 0 })]);
    }

    #[test]
    fn a_block_is_silent_only_when_every_sample_is_exactly_zero() {
        assert!(all_zero(&[0.0, -0.0, 0.0]));
        assert!(all_zero(&[]));
        assert!(!all_zero(&[0.0, 1e-9, 0.0]));
    }
}
