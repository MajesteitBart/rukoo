//! Mach clock conversion shared by the isolated audio and screen recorders.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Timebase {
    pub numer: u32,
    pub denom: u32,
}

impl Timebase {
    /// Convert absolute or continuous ticks to the 100 ns units used in the meeting journal.
    pub fn to_100ns(self, ticks: u64) -> u64 {
        self.scale(ticks, 100)
    }

    pub(super) fn scale(self, ticks: u64, unit_ns: u128) -> u64 {
        let denom = (u128::from(self.denom) * unit_ns).max(1);
        let units = u128::from(ticks) * u128::from(self.numer) / denom;
        u64::try_from(units).unwrap_or(u64::MAX)
    }
}

#[cfg(target_os = "macos")]
pub(super) mod counter {
    use super::Timebase;
    use std::sync::OnceLock;

    extern "C" {
        fn mach_continuous_time() -> u64;
        fn mach_absolute_time() -> u64;
        fn mach_timebase_info(info: *mut Timebase) -> i32;
    }

    pub fn timebase() -> Timebase {
        static BASE: OnceLock<Timebase> = OnceLock::new();
        *BASE.get_or_init(|| {
            let mut info = Timebase { numer: 1, denom: 1 };
            // SAFETY: the C representation is the two u32 fields the kernel writes.
            unsafe { mach_timebase_info(&mut info) };
            info
        })
    }

    pub fn continuous() -> u64 {
        // SAFETY: this reads the counter that advances during sleep.
        unsafe { mach_continuous_time() }
    }

    pub fn absolute() -> u64 {
        // SAFETY: this reads the counter that stops during sleep.
        unsafe { mach_absolute_time() }
    }
}
