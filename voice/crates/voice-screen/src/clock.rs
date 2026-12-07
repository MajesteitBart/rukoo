//! The meeting clock's readings on either capture platform, from the platform's boot counter.

#[cfg(target_os = "macos")]
use crate::clock_mac::{awake_100ns, boot_100ns};
#[cfg(windows)]
use crate::clockwin::{awake_100ns, boot_100ns};

use std::time::{SystemTime, UNIX_EPOCH};
use voice_screen_files::clock::Now;

use crate::platform::Clocks;

/// Unix time in ms.
pub fn wall_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Both clocks now, for `ScreenClock`.
pub fn now() -> Now {
    Now { boot: Some(boot_100ns()), wall: wall_ms() }
}

/// The clocks at an earlier boot time: the wall clock moved back by the same age.
pub fn at_boot(boot: u64) -> Now {
    let age_ms = boot_100ns().saturating_sub(boot) / 10_000;
    Now { boot: Some(boot), wall: wall_ms().saturating_sub(age_ms) }
}

/// The platform's clocks, as `clockwin` or `clock_mac` reads them.
pub struct OsClocks;

impl Clocks for OsClocks {
    fn boot_100ns(&self) -> u64 {
        boot_100ns()
    }

    fn awake_100ns(&self) -> u64 {
        awake_100ns()
    }

    fn now(&self) -> Now {
        now()
    }

    fn at_boot(&self, boot: u64) -> Now {
        at_boot(boot)
    }
}
