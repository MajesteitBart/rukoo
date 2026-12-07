//! What the screen process needs from the recorder's `timeline.jsonl` ("The timeline" in `voice/RECORDING.md`):
//! anchors for the clock, pause and resume, suspend, crash and stop. Every other line reads as `Other`.

use std::io;
use std::path::Path;

use serde::Deserialize;

use crate::follow::Follower;

/// The recorder's journal inside a meeting folder.
pub const TIMELINE_FILE: &str = "timeline.jsonl";

/// Fields a variant doesn't name are ignored.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum TimelineLine {
    /// A recorder session starts.
    Session {
        t: u64,
        wall: u64,
        #[serde(default)]
        boot: Option<u64>,
        session: u64,
    },
    /// Every 2 s.
    Heartbeat {
        t: u64,
        wall: u64,
        #[serde(default)]
        boot: Option<u64>,
    },
    /// The user paused the recording.
    Pause { t: u64 },
    /// The user resumed it.
    Resume { t: u64 },
    /// The computer slept between the last heartbeat at `t` and meeting time `until`.
    Suspend { t: u64, until: u64 },
    /// A resumed recorder: the dead one was last seen at `last_seen`.
    Crash { t: u64, last_seen: u64 },
    /// Nothing follows.
    Stop { t: u64, reason: String },
    /// A kind the screen process doesn't read.
    #[serde(other)]
    Other,
}

impl TimelineLine {
    /// The line's meeting time; `None` for `Other`.
    pub fn t(&self) -> Option<u64> {
        match self {
            TimelineLine::Session { t, .. }
            | TimelineLine::Heartbeat { t, .. }
            | TimelineLine::Pause { t }
            | TimelineLine::Resume { t }
            | TimelineLine::Suspend { t, .. }
            | TimelineLine::Crash { t, .. }
            | TimelineLine::Stop { t, .. } => Some(*t),
            TimelineLine::Other => None,
        }
    }
}

/// Follows a growing `timeline.jsonl`: a last line without a newline waits, a line that doesn't parse is skipped.
#[derive(Debug)]
pub struct TimelineFollower {
    follower: Follower,
}

impl TimelineFollower {
    pub fn new(meeting: &Path) -> TimelineFollower {
        TimelineFollower { follower: Follower::new(meeting.join(TIMELINE_FILE)) }
    }

    /// The complete lines written since the last poll; a missing timeline reads as none yet.
    pub fn poll(&mut self) -> io::Result<Vec<TimelineLine>> {
        self.follower.poll()
    }
}
