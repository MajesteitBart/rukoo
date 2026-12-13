//! Ownkey's level meter and activity check (`ownkey.py:250-266`, `3041-3081`); unchanged so the bars feel the same.

use std::time::Duration;

const DB_FLOOR: f32 = -52.0;
const DB_CEILING: f32 = -11.0;
/// The rolling peak decays slowly and never drops below this, so quiet rooms don't max the bars.
const PEAK_DECAY: f32 = 0.9975;
const PEAK_MIN: f32 = 0.45;
const PEAK_TARGET: f32 = 0.88;
/// Ownkey's starting peak; it is kept across recordings so the meter stays calibrated to the mic.
const PEAK_START: f32 = 0.7;
const GATE: f32 = 0.04;
const ATTACK: f32 = 0.55;
const RELEASE: f32 = 0.16;
/// Sound counts as heard at this loudness or level.
const ACTIVITY_DB: f32 = -57.0;
pub const ACTIVITY_LEVEL: f32 = 0.05;
/// "No audio detected" after this long without activity since the first buffer.
pub const NO_AUDIO_AFTER: Duration = Duration::from_secs(5);
/// At most 50 level ticks a second.
pub const PUSH_INTERVAL: Duration = Duration::from_millis(20);
/// The floor a peak reads against, so digital silence is one number; speech is 20 to 40 dB above it.
const SILENT_DBFS: f32 = -96.0;

/// The loudest sample as dBFS: tells a silent microphone from a recognizer that heard words and returned none.
pub fn peak_dbfs(block: &[i16]) -> f32 {
    let peak = block.iter().map(|&sample| f32::from(sample.unsigned_abs())).fold(0.0, f32::max);
    let floor = 10f32.powf(SILENT_DBFS / 20.0);
    20.0 * (peak / 32_768.0).max(floor).log10()
}

/// dBFS of a block of 16-bit samples.
fn dbfs(block: &[i16]) -> f32 {
    if block.is_empty() {
        return 20.0 * 1e-6_f32.log10();
    }
    let sum: f64 = block.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    let rms = (sum / block.len() as f64).sqrt() as f32;
    20.0 * (rms / 32_768.0).max(1e-6).log10()
}

/// The smoothed level for the pill and whether a block had sound in it.
#[derive(Clone, Debug)]
pub struct LevelMeter {
    peak: f32,
    level: f32,
}

impl Default for LevelMeter {
    fn default() -> LevelMeter {
        LevelMeter { peak: PEAK_START, level: 0.0 }
    }
}

impl LevelMeter {
    /// A meter for a new recording that keeps the calibration of the last one.
    pub fn restart(&self) -> LevelMeter {
        LevelMeter { peak: self.peak, level: 0.0 }
    }

    /// Feeds one block; returns the new level (0 to 1) and whether the block was heard.
    pub fn feed(&mut self, block: &[i16]) -> (f32, bool) {
        let db = dbfs(block);
        let raw = ((db - DB_FLOOR) / (DB_CEILING - DB_FLOOR)).clamp(0.0, 1.0);
        self.peak = raw.max(self.peak * PEAK_DECAY).max(PEAK_MIN);
        let boosted = (raw * (PEAK_TARGET / self.peak)).min(1.0);
        let target = ((boosted - GATE) / (1.0 - GATE)).max(0.0);
        let blend = if target > self.level { ATTACK } else { RELEASE };
        self.level = (self.level + (target - self.level) * blend).clamp(0.0, 1.0);
        (self.level, db >= ACTIVITY_DB || self.level >= ACTIVITY_LEVEL)
    }
}
