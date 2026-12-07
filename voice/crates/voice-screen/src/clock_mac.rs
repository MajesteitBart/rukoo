//! The clocks the screen process reads on macOS. `boot` is `mach_continuous_time`: it counts sleep, every
//! process shares it, and the recorder writes it next to `t` in its `session` and `heartbeat` lines, so
//! `voice_screen_files::clock::ScreenClock` maps it onto the meeting clock. `awake` is
//! `mach_absolute_time`, which stops while the computer sleeps, for the orphan rule.

#[path = "../../voice-recorder/src/clock/mach.rs"]
mod mach;
pub use crate::clock::{now, wall_ms};
use mach::counter;

pub fn boot_100ns() -> u64 {
    counter::timebase().to_100ns(counter::continuous())
}

pub fn awake_100ns() -> u64 {
    counter::timebase().to_100ns(counter::absolute())
}

/// The boot time of a frame presented at `pts_100ns` on `mach_absolute_time`: only its age crosses over, so a
/// frame captured before a sleep lands after it, and a time in the future is now.
pub fn frame_boot(pts_100ns: u64) -> u64 {
    let (boot, awake) = paired(|| (counter::continuous(), counter::absolute()));
    boot.saturating_sub(awake.saturating_sub(pts_100ns))
}

/// The two counters are read within 100 µs (in 100 ns units), or the closest of `PAIR_TRIES` pairs counts.
const PAIR_GAP: u64 = 1_000;
const PAIR_TRIES: u32 = 4;

/// Both counters at one moment, in 100 ns units: a preempted read would move the frame, so the continuous
/// counter is read on both sides of the absolute one and the pair again when they are too far apart.
fn paired(mut read: impl FnMut() -> (u64, u64)) -> (u64, u64) {
    let base = counter::timebase();
    let mut best: Option<(u64, u64, u64)> = None;
    for _ in 0..PAIR_TRIES {
        let (before, awake) = read();
        let (after, _) = read();
        let (before, after, awake) = (base.to_100ns(before), base.to_100ns(after), base.to_100ns(awake));
        let gap = after.saturating_sub(before);
        let boot = before + gap / 2;
        if gap <= PAIR_GAP {
            return (boot, awake);
        }
        if best.is_none_or(|(g, _, _)| gap < g) {
            best = Some((gap, boot, awake));
        }
    }
    best.map_or((0, 0), |(_, boot, awake)| (boot, awake))
}
