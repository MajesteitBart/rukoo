//! The clocks the screen process reads on Windows. `boot` is interrupt time: it counts sleep, every process
//! shares it, and the recorder writes it next to `t` in its `session` and `heartbeat` lines, so
//! `voice_screen_files::clock::ScreenClock` maps it onto the meeting clock.

pub use crate::clock::{now, wall_ms};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::WindowsProgramming::{QueryInterruptTimePrecise, QueryUnbiasedInterruptTimePrecise};

/// Interrupt time in 100 ns units: counts sleep.
pub fn boot_100ns() -> u64 {
    unsafe { QueryInterruptTimePrecise() }
}

/// Unbiased interrupt time in 100 ns units: awake time only, for the 60 s orphan rule.
pub fn awake_100ns() -> u64 {
    unsafe { QueryUnbiasedInterruptTimePrecise() }
}

/// The boot time of a captured frame. The clocks are read back to back, so only the frame's age, a few ms,
/// goes through the performance counter, the clock of its `SystemRelativeTime`.
pub fn frame_boot(system_relative_time_100ns: i64) -> u64 {
    let boot = boot_100ns();
    let (mut counter, mut frequency) = (0i64, 0i64);
    unsafe {
        let _ = QueryPerformanceCounter(&mut counter);
        let _ = QueryPerformanceFrequency(&mut frequency);
    }
    let qpc = if frequency <= 0 { 0 } else { (counter as u128 * 10_000_000 / frequency as u128) as u64 };
    boot.saturating_sub(qpc.saturating_sub(system_relative_time_100ns.max(0) as u64))
}
