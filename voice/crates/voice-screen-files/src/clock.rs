//! Meeting time in the screen process, from the latest `session` or `heartbeat` line of the recorder's session:
//! `t = anchor.t + (boot - anchor.boot) / 10_000` with `boot` on both sides, else `anchor.t + (wall - anchor.wall)`.
//! Time never steps back. The recorder's `t` is QPC on Windows, and interrupt time comes from the same counter and
//! counts sleep too, so the boot mapping is exact; the wall clock lags by setup and follows time syncs: a fallback.

use crate::timeline::TimelineLine;

/// A recorder line's meeting time with the clocks read next to it; `boot` is interrupt time in 100 ns units.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Anchor {
    pub t: u64,
    pub wall: u64,
    pub boot: Option<u64>,
}

impl Anchor {
    /// Meeting time at `now` by this anchor, which can be before the anchor and even below 0.
    fn map(&self, now: Now) -> i64 {
        match (self.boot, now.boot) {
            (Some(anchor), Some(boot)) => self.t as i64 + (boot as i64 - anchor as i64).div_euclid(BOOT_UNITS_PER_MS),
            _ => self.t as i64 + (now.wall as i64 - self.wall as i64),
        }
    }
}

/// 100 ns units per millisecond.
const BOOT_UNITS_PER_MS: i64 = 10_000;

/// The clocks read now: `boot` in 100 ns units, `wall` in Unix ms.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Now {
    pub boot: Option<u64>,
    pub wall: u64,
}

/// What feeding a timeline line did to the mapping.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fed {
    /// The line isn't an anchor, or kept the mapping.
    Nothing,
    /// The first anchor.
    Anchored,
    /// A new recorder session moved the mapping by `jump_ms` at the same instant.
    Reanchored { jump_ms: i64 },
}

/// A new session that moves the mapping by more than this ends the open video file (`video_end` reason `clock`).
pub const REANCHOR_SPLIT_MS: i64 = 50;

#[derive(Debug, Default)]
pub struct ScreenClock {
    anchor: Option<Anchor>,
    session: u64,
    last: u64,
}

impl ScreenClock {
    pub fn new() -> ScreenClock {
        ScreenClock::default()
    }

    /// Takes `session` and `heartbeat` lines. A heartbeat refreshes the current session's anchor; a `session` line
    /// with a new number re-anchors and reports the jump at `now`.
    pub fn feed(&mut self, line: &TimelineLine, now: Now) -> Fed {
        let (anchor, session) = match *line {
            TimelineLine::Session { t, wall, boot, session } => (Anchor { t, wall, boot }, Some(session)),
            TimelineLine::Heartbeat { t, wall, boot } => (Anchor { t, wall, boot }, None),
            _ => return Fed::Nothing,
        };
        let Some(old) = self.anchor.replace(anchor) else {
            self.session = session.unwrap_or(0);
            return Fed::Anchored;
        };
        match session {
            Some(session) if session != self.session => {
                self.session = session;
                Fed::Reanchored { jump_ms: anchor.map(now) - old.map(now) }
            }
            _ => Fed::Nothing,
        }
    }

    /// Meeting time now: never backward; `None` before an anchor.
    pub fn at(&mut self, now: Now) -> Option<u64> {
        self.last = self.last.max(self.anchor?.map(now).max(0) as u64);
        Some(self.last)
    }

    /// Whether the mapping uses `boot` (`anchor: "boot"` in the journal's `session` line).
    pub fn uses_boot(&self) -> bool {
        self.anchor.is_some_and(|a| a.boot.is_some())
    }
}
