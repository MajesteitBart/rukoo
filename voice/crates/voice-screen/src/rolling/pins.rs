//! What a local chat app may read of the screen history. A pin holds exactly the shots of its interval at the moment it
//! was made; their images are read from the history when asked for, so deleting the history ends the pin's images too.
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::{json, Value};
use voice_screen_files::history::Shot;

/// The longest interval, and the most frames in one.
pub const WINDOW_MS: u64 = 300_000;
const MAX_FRAMES: usize = 300;
const MAX_PINS: usize = 8;
const PIN_TTL_MS: u64 = 30 * 60 * 1000;
// Leave space for base64 and JSON within the bridge's 8 MiB reply limit.
const FRAME_LIMIT: usize = 4 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Freeze { id: String, seconds: u64 },
    Frame { id: String, index: usize },
    Text { id: String, start: usize },
    Release { id: String },
}

struct Pin {
    expires: u64,
    shots: Vec<Arc<Shot>>,
}

pub struct Pins {
    history: PathBuf,
    /// The shots of the last `WINDOW_MS`, oldest first.
    recent: VecDeque<Arc<Shot>>,
    pins: HashMap<String, Pin>,
}

impl Pins {
    pub fn new(history: PathBuf, recent: impl IntoIterator<Item = Shot>) -> Pins {
        Pins { history, recent: recent.into_iter().map(Arc::new).collect(), pins: HashMap::new() }
    }

    /// Adds a shot, or replaces the one with its time after `until` moved.
    pub fn put(&mut self, shot: &Shot) {
        let at = self.recent.partition_point(|s| s.t < shot.t);
        match self.recent.get_mut(at) {
            Some(same) if same.t == shot.t => *same = Arc::new(shot.clone()),
            _ => self.recent.insert(at, Arc::new(shot.clone())),
        }
    }

    /// `wall` in Unix ms, `boot` in ms since boot, so changing the clock never lengthens a pin.
    pub fn expire(&mut self, wall: u64, boot: u64) {
        self.pins.retain(|_, pin| pin.expires > boot);
        while self.recent.front().is_some_and(|s| s.until + WINDOW_MS < wall) {
            self.recent.pop_front();
        }
    }

    /// Answers one request that arrived at `wall`.
    pub fn request(&mut self, line: &str, wall: u64, boot: u64) -> Value {
        self.expire(wall, boot);
        let result = match serde_json::from_str(line) {
            Ok(Request::Freeze { id, seconds }) => self.freeze(id, seconds, wall, boot),
            Ok(Request::Frame { id, index }) => self.pin(&id).and_then(|pin| {
                let shot = pin.shots.get(index).ok_or("invalid_index")?;
                let image =
                    fs::read(self.history.join(&shot.file[..10]).join(&shot.file)).map_err(|_| "unavailable")?;
                (image.len() <= FRAME_LIMIT).then(|| json!({ "jpeg": STANDARD.encode(image) })).ok_or("unavailable")
            }),
            Ok(Request::Text { id, start }) => self.pin(&id).and_then(|pin| {
                let page = pin.shots.get(start..).filter(|page| !page.is_empty()).ok_or("unavailable")?;
                let frames: Vec<_> = page.iter().take(16).map(|s| json!({ "text": s.text, "ocr": s.ocr })).collect();
                Ok(json!({ "frames": frames }))
            }),
            Ok(Request::Release { id }) => self.pins.remove(&id).map(|_| json!({"released":true})).ok_or("unavailable"),
            Err(_) => Err("invalid_request"),
        };
        result.unwrap_or_else(|error| json!({ "error": error }))
    }

    fn pin(&self, id: &str) -> Result<&Pin, &'static str> {
        self.pins.get(id).ok_or("unavailable")
    }

    fn freeze(&mut self, id: String, seconds: u64, wall: u64, boot: u64) -> Result<Value, &'static str> {
        if !(1..=WINDOW_MS / 1000).contains(&seconds)
            || !(32..=64).contains(&id.len())
            || !id.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err("invalid_request");
        }
        if self.pins.contains_key(&id) {
            return Err("duplicate");
        }
        if self.pins.len() >= MAX_PINS {
            return Err("capacity");
        }
        let start = wall.saturating_sub(seconds * 1000);
        // The first can have appeared before the interval and still have been on screen when it began.
        let mut shots: Vec<_> = self.recent.iter().filter(|s| s.t <= wall && s.until >= start).cloned().collect();
        shots.drain(..shots.len().saturating_sub(MAX_FRAMES));
        let first = shots.first().ok_or("unavailable")?.t.max(start);
        let offsets: Vec<u64> = shots.iter().map(|s| s.t.max(start) - first).collect();
        self.pins.insert(id, Pin { expires: boot + PIN_TTL_MS, shots });
        Ok(json!({ "count": offsets.len(), "offsetsMs": offsets }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123456789abcdef0123456789abcdef";
    const T: u64 = 1_797_933_600_000;

    fn shot(n: u64, until: u64, text: &str) -> Shot {
        Shot {
            t: T + n,
            until: T + until,
            time: String::new(),
            file: format!("2026-12-22_10-00-00-{:03}.jpg", n / 1000),
            monitor: "one".into(),
            width: 8,
            height: 8,
            ocr: if text.is_empty() { "none" } else { "ok" }.into(),
            language: None,
            text: text.into(),
        }
    }

    fn call(pins: &mut Pins, at: u64, request: Value) -> Value {
        pins.request(&request.to_string(), T + at, at)
    }

    #[test]
    fn an_interval_starts_with_what_was_already_on_screen() {
        let mut pins = Pins::new(PathBuf::new(), [shot(0, 9_000, "old"), shot(9_000, 50_000, "still")]);
        pins.put(&shot(50_000, 50_000, "new"));
        pins.put(&shot(50_000, 60_000, "new"));
        let frozen = call(&mut pins, 60_000, json!({"op":"freeze","id":ID,"seconds":30}));
        assert_eq!(frozen, json!({"count":2,"offsetsMs":[0,20_000]}));
        pins.put(&shot(61_000, 61_000, "later"));
        let page = call(&mut pins, 62_000, json!({"op":"text","id":ID,"start":0}));
        assert_eq!(page, json!({"frames":[{"text":"still","ocr":"ok"},{"text":"new","ocr":"ok"}]}));
        assert_eq!(call(&mut pins, 62_000, json!({"op":"text","id":ID,"start":2}))["error"], "unavailable");
        let again = call(&mut pins, 62_000, json!({"op":"freeze","id":ID,"seconds":30}));
        assert_eq!(again["error"], "duplicate");
    }

    #[test]
    fn pins_outlive_the_window_and_end_on_release_expiry_or_a_deleted_history() {
        let dir = std::env::temp_dir().join(format!("voice-screen-pins-{}", std::process::id()));
        fs::create_dir_all(dir.join("2026-12-22")).unwrap();
        fs::write(dir.join("2026-12-22/2026-12-22_10-00-00-001.jpg"), b"jpeg").unwrap();
        let mut pins = Pins::new(dir.clone(), [shot(1_000, 2_000, "one")]);
        let other = ID.to_uppercase();
        for id in [ID, &other] {
            assert_eq!(call(&mut pins, 2_000, json!({"op":"freeze","id":id,"seconds":300}))["count"], 1);
        }
        let read = |id: &str| json!({"op":"frame","id":id,"index":0});
        let later = WINDOW_MS + 60_000;
        assert_eq!(call(&mut pins, later, read(ID))["jpeg"], STANDARD.encode("jpeg"));
        assert!(pins.recent.is_empty());
        assert_eq!(call(&mut pins, later, json!({"op":"frame","id":ID,"index":1}))["error"], "invalid_index");
        assert_eq!(call(&mut pins, later, json!({"op":"release","id":ID})), json!({"released":true}));
        assert_eq!(call(&mut pins, later, read(ID))["error"], "unavailable");
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(call(&mut pins, later, read(&other))["error"], "unavailable");
        call(&mut pins, 2_000 + PIN_TTL_MS, read(&other));
        assert!(pins.pins.is_empty());
    }

    #[test]
    fn intervals_and_pins_are_limited() {
        let every_second = (0..=300).map(|n| Shot { file: String::new(), ..shot(n * 1000, (n + 1) * 1000, "x") });
        let mut pins = Pins::new(PathBuf::new(), every_second);
        for seconds in [0, 301] {
            let bad = json!({"op":"freeze","id":ID,"seconds":seconds});
            assert_eq!(call(&mut pins, WINDOW_MS, bad)["error"], "invalid_request");
        }
        for n in 0..=MAX_PINS {
            let made = call(&mut pins, WINDOW_MS, json!({"op":"freeze","id":format!("{n:032x}"),"seconds":300}));
            if n == MAX_PINS {
                assert_eq!(made["error"], "capacity");
            } else {
                assert_eq!(made["count"], 300);
            }
        }
        let empty = json!({"op":"freeze","id":ID,"seconds":1});
        assert_eq!(call(&mut Pins::new(PathBuf::new(), []), 0, empty)["error"], "unavailable");
    }
}
