//! The clocks the screen process reads on Windows. `boot` is interrupt time: it counts sleep, every process
//! shares it, and the recorder writes it next to `t` in its `session` and `heartbeat` lines, so
//! `voice_screen_files::clock::ScreenClock` maps it onto the meeting clock.

pub use crate::clock::{now, wall_ms};
use voice_screen_files::history::Local;
use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::Time::{
    FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTime, TzSpecificLocalTimeToSystemTime,
};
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

/// 1601 to 1970 in ms, between a `FILETIME` and Unix time.
const EPOCH_GAP_MS: u64 = 11_644_473_600_000;

/// A Unix time in ms on this computer's clock.
pub fn local(t: u64) -> Option<Local> {
    let ticks = (t + EPOCH_GAP_MS) * 10_000;
    let file = FILETIME { dwLowDateTime: ticks as u32, dwHighDateTime: (ticks >> 32) as u32 };
    let (mut utc, mut local) = (SYSTEMTIME::default(), SYSTEMTIME::default());
    unsafe {
        FileTimeToSystemTime(&file, &mut utc).ok()?;
        SystemTimeToTzSpecificLocalTime(None, &utc, &mut local).ok()?;
    }
    Some(Local {
        year: local.wYear,
        month: local.wMonth as u8,
        day: local.wDay as u8,
        hour: local.wHour as u8,
        minute: local.wMinute as u8,
        second: local.wSecond as u8,
    })
}

/// The Unix time in ms of a moment on this computer's clock; `None` for a date that doesn't exist.
pub fn unix(local: &Local) -> Option<u64> {
    let from = SYSTEMTIME {
        wYear: local.year,
        wMonth: local.month.into(),
        wDay: local.day.into(),
        wHour: local.hour.into(),
        wMinute: local.minute.into(),
        wSecond: local.second.into(),
        ..Default::default()
    };
    let (mut utc, mut file) = (SYSTEMTIME::default(), FILETIME::default());
    unsafe {
        TzSpecificLocalTimeToSystemTime(None, &from, &mut utc).ok()?;
        SystemTimeToFileTime(&utc, &mut file).ok()?;
    }
    let ticks = u64::from(file.dwHighDateTime) << 32 | u64::from(file.dwLowDateTime);
    (ticks / 10_000).checked_sub(EPOCH_GAP_MS)
}
