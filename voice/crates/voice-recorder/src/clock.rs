//! The meeting clock: wall-clock based across sessions, monotonic within one.

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Milliseconds since the Unix epoch.
pub fn wall_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO).as_millis() as u64
}

/// Meeting time in milliseconds, advanced by the monotonic clock.
pub struct MeetingClock {
    base: u64,
    start: Instant,
}

impl MeetingClock {
    pub fn starting_at(t: u64) -> Self {
        Self { base: t, start: Instant::now() }
    }

    pub fn now(&self) -> u64 {
        self.at(Instant::now())
    }

    /// The meeting time of an instant; one before the clock's start counts as its start.
    pub fn at(&self, instant: Instant) -> u64 {
        self.base + instant.saturating_duration_since(self.start).as_millis() as u64
    }

    /// Moves the clock forward to `t`; never backward.
    pub fn advance_to(&mut self, t: u64) {
        let now = Instant::now();
        if t > self.at(now) {
            self.base = t;
            self.start = now;
        }
    }
}

/// Where a resumed session's clock starts: the wall time since session 1 started, but never
/// before anything the timeline already holds, even when the wall clock went back.
pub fn resumed_start(first_wall: u64, now_wall: u64, latest_t: u64) -> u64 {
    now_wall.saturating_sub(first_wall).max(latest_t)
}

/// A clock that counts sleep, in 100 ns units, shared by every process: the interrupt time on
/// Windows, `mach_continuous_time` on macOS, `None` on Linux, whose monotonic clock stops while
/// the computer sleeps. Written next to `t` in `session` and `heartbeat` lines, so another process
/// can map any moment to meeting time exactly: `t + (boot_now - boot) / 10_000`.
#[cfg(windows)]
pub fn boot_100ns() -> Option<u64> {
    use windows::Win32::System::WindowsProgramming::QueryInterruptTimePrecise;
    // SAFETY: it only writes the u64 the binding hands it.
    Some(unsafe { QueryInterruptTimePrecise() })
}

#[cfg(target_os = "macos")]
pub fn boot_100ns() -> Option<u64> {
    Some(counter::timebase().to_100ns(counter::continuous()))
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn boot_100ns() -> Option<u64> {
    None
}

#[cfg(any(target_os = "macos", test))]
mod mach;
#[cfg(target_os = "macos")]
use mach::counter;
#[cfg(any(target_os = "macos", test))]
pub use mach::Timebase;

#[cfg(any(target_os = "macos", test))]
impl Timebase {
    pub fn to_ms(self, ticks: u64) -> u64 {
        self.scale(ticks, 1_000_000)
    }
}

/// Heartbeats are written this often.
pub const HEARTBEAT: Duration = Duration::from_secs(1);
/// The computer slept when more time passed than it was awake, by more than this.
pub const SUSPEND_MS: u64 = 3_000;

/// One reading of the clocks that tell sleep apart, in milliseconds. `awake` stops while the
/// computer sleeps and `elapsed` keeps counting; neither follows a change of the wall clock.
/// `wall` is the wall clock at the same moment, for the timeline.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    pub awake: u64,
    pub elapsed: u64,
    pub wall: u64,
}

impl Stamp {
    pub fn now() -> Stamp {
        let (awake, elapsed) = sleep_clocks();
        Stamp { awake, elapsed, wall: wall_ms() }
    }
}

/// Windows counts interrupt time, in 100 ns units since boot, with and without the time spent
/// asleep; the difference is exactly the sleep. Rust's `Instant` isn't used: whether it counts
/// sleep isn't specified, and on Windows it does.
#[cfg(windows)]
fn sleep_clocks() -> (u64, u64) {
    use windows::Win32::System::WindowsProgramming::{QueryInterruptTime, QueryUnbiasedInterruptTime};
    let mut awake = 0u64;
    // SAFETY: both only write the u64 they are given.
    let (ok, elapsed) = unsafe { (QueryUnbiasedInterruptTime(&mut awake).as_bool(), QueryInterruptTime()) };
    let elapsed = elapsed / 10_000;
    // Without the unbiased count, no sleep can be seen; that is what the call failing means.
    (if ok { awake / 10_000 } else { elapsed }, elapsed)
}

/// `mach_absolute_time` stops while the computer sleeps and `mach_continuous_time` counts it, as
/// the Windows pair does.
#[cfg(target_os = "macos")]
fn sleep_clocks() -> (u64, u64) {
    let base = counter::timebase();
    // Read elapsed second, so it cannot fall behind the awake sample.
    let awake = counter::absolute();
    (base.to_ms(awake), base.to_ms(counter::continuous()))
}

/// Linux's monotonic clock stops during sleep and the wall clock stands in for the time that
/// passed, so a wall-clock step counts as sleep there.
#[cfg(not(any(windows, target_os = "macos")))]
fn sleep_clocks() -> (u64, u64) {
    use std::sync::OnceLock;
    static BASE: OnceLock<Instant> = OnceLock::new();
    (BASE.get_or_init(Instant::now).elapsed().as_millis() as u64, wall_ms())
}

/// How long the computer slept between two readings, when it slept more than `SUSPEND_MS`. A
/// stalled thread advances both clocks alike, and a wall-clock step neither, so neither counts.
pub fn slept(previous: &Stamp, now: &Stamp) -> Option<u64> {
    let passed = now.elapsed.saturating_sub(previous.elapsed);
    let slept = passed.saturating_sub(now.awake.saturating_sub(previous.awake));
    (slept > SUSPEND_MS).then_some(slept)
}

/// The meeting time after a sleep found between a heartbeat at `heartbeat_t` and now: the time
/// that passed since the heartbeat, but never more than `slept` past `current`, the clock's own
/// reading. A clock that already counted the sleep doesn't move again.
pub fn after_sleep(heartbeat_t: u64, current: u64, previous: &Stamp, now: &Stamp) -> u64 {
    let passed = now.elapsed.saturating_sub(previous.elapsed);
    (heartbeat_t + passed).min(current + slept(previous, now).unwrap_or(0)).max(current)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stamp(awake: u64, elapsed: u64, wall: u64) -> Stamp {
        Stamp { awake, elapsed, wall }
    }

    #[test]
    fn resumed_sessions_follow_the_wall_clock_but_never_go_back() {
        assert_eq!(resumed_start(1_000, 61_000, 30_000), 60_000);
        assert_eq!(resumed_start(1_000, 20_000, 30_000), 30_000);
        assert_eq!(resumed_start(90_000, 20_000, 30_000), 30_000);
    }

    #[test]
    fn a_stalled_thread_is_not_a_sleep() {
        // The recorder thread was blocked for 6 s, opening a device: every clock moved 6 s.
        assert_eq!(slept(&stamp(10_000, 10_000, 1_793_000_010_000), &stamp(16_000, 16_000, 1_793_000_016_000)), None);
    }

    #[test]
    fn the_clock_moves_by_the_sleep_and_never_by_a_wall_step() {
        let before = stamp(10_000, 10_000, 0);
        let asleep = stamp(11_000, 71_000, 0);
        // A monotonic clock that stopped while asleep reads one second past the heartbeat.
        assert_eq!(after_sleep(5_000, 6_000, &before, &asleep), 66_000);
        // One that counted the sleep already is where it should be and stays.
        assert_eq!(after_sleep(5_000, 66_000, &before, &asleep), 66_000);
        // A wall-clock step moves nothing.
        assert_eq!(after_sleep(5_000, 6_000, &before, &stamp(11_000, 11_000, 60_000)), 6_000);
        // Never back.
        assert_eq!(after_sleep(5_000, 70_000, &before, &asleep), 70_000);
    }

    #[test]
    fn mach_timebase_rounds_down_and_saturates() {
        let apple = Timebase { numer: 125, denom: 3 };
        let intel = Timebase { numer: 1, denom: 1 };
        assert_eq!((apple.to_100ns(24_000_000), apple.to_ms(24_000_000)), (10_000_000, 1_000));
        assert_eq!((intel.to_100ns(10_000), intel.to_ms(999_999)), (100, 0));
        assert_eq!(apple.to_100ns(u64::MAX), (u128::from(u64::MAX) * 125 / 300) as u64);
        let coarse = Timebase { numer: u32::MAX, denom: 1 };
        assert_eq!((coarse.to_100ns(u64::MAX), coarse.to_ms(u64::MAX)), (u64::MAX, u64::MAX));
    }

    #[test]
    fn a_mach_sleep_advances_only_the_continuous_counter() {
        let base = Timebase { numer: 125, denom: 3 };
        let stamp = |awake, elapsed, wall| Stamp { awake: base.to_ms(awake), elapsed: base.to_ms(elapsed), wall };
        let before = stamp(24_000_000, 24_000_000, 1_793_000_001_000);
        let after = stamp(48_000_000, 768_000_000, 1_793_000_032_000);
        assert_eq!(slept(&before, &after), Some(30_000));
        assert_eq!(after_sleep(5_000, 6_000, &before, &after), 36_000);
    }
}
