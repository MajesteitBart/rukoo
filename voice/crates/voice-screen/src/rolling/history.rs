//! Sample the same monitor as the video. A pin owns references to exactly the
//! samples present at freeze time, even after the live window moves past them.
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::{json, Value};

use super::WINDOW_MS;
use crate::capture::{d3d::D3D, CapturedFrame};
use crate::frames::jpeg;

const HISTORY_LIMIT: usize = 128 * 1024 * 1024;
const PIN_LIMIT: usize = 256 * 1024 * 1024;
const MAX_PINS: usize = 8;
const PIN_TTL_MS: u64 = 30 * 60 * 1000;
// Leave space for base64 and JSON within the bridge's 8 MiB reply limit.
const FRAME_LIMIT: usize = 4 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Freeze { id: String, seconds: u64 },
    Frame { id: String, index: usize },
    Release { id: String },
}

struct Pin {
    expires: u64,
    frames: Vec<Rc<[u8]>>,
    bytes: usize,
}

#[derive(Default)]
pub(super) struct History {
    next_sample: u64,
    samples: VecDeque<(u64, Rc<[u8]>)>,
    bytes: usize,
    pins: HashMap<String, Pin>,
}

impl History {
    pub fn until_sample(&self, now: u64) -> Duration {
        Duration::from_millis(self.next_sample.saturating_sub(now))
    }

    pub fn sample(&mut self, device: &D3D, frame: &CapturedFrame, now: u64) {
        if now < self.next_sample {
            return;
        }
        self.next_sample = now + 1000;
        // A JPEG failure leaves a gap in screen context. MP4 recording continues.
        if let Ok((image, _, _)) =
            jpeg::pixels(device, frame).and_then(|pixels| jpeg::bitmap(&pixels)).and_then(|bmp| jpeg::encode(&bmp))
        {
            self.push(now, image);
        }
    }

    pub fn expire(&mut self, now: u64) {
        self.pins.retain(|_, pin| pin.expires > now);
        while self.samples.front().is_some_and(|(at, _)| now - at >= WINDOW_MS || self.bytes > HISTORY_LIMIT) {
            self.bytes -= self.samples.pop_front().unwrap().1.len();
        }
    }

    fn push(&mut self, now: u64, jpeg: Vec<u8>) {
        if !jpeg.is_empty() && jpeg.len() <= FRAME_LIMIT {
            self.bytes += jpeg.len();
            self.samples.push_back((now, jpeg.into()));
        }
        self.expire(now);
    }

    pub fn request(&mut self, line: &str, received: u64, now: u64) -> Value {
        self.expire(now);
        let result = match serde_json::from_str(line) {
            Ok(Request::Freeze { id, seconds }) => self.freeze(id, seconds, received),
            Ok(Request::Frame { id, index }) => self.pins.get(&id).ok_or("unavailable").and_then(|pin| {
                let image = pin.frames.get(index).ok_or("invalid_index")?;
                Ok(json!({ "jpeg": STANDARD.encode(image) }))
            }),
            Ok(Request::Release { id }) => self.pins.remove(&id).map(|_| json!({"released":true})).ok_or("unavailable"),
            Err(_) => Err("invalid_request"),
        };
        result.unwrap_or_else(|error| json!({ "error": error }))
    }

    fn freeze(&mut self, id: String, seconds: u64, received: u64) -> Result<Value, &'static str> {
        if !(1..=WINDOW_MS / 1000).contains(&seconds)
            || !(32..=64).contains(&id.len())
            || !id.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err("invalid_request");
        }
        if self.pins.contains_key(&id) {
            return Err("duplicate");
        }
        // Never include a sample collected while this request waited for a save or encoder flush.
        let mut frames = Vec::new();
        let mut offsets = Vec::new();
        let mut bytes = 0;
        let mut first = None;
        for (at, jpeg) in &self.samples {
            if *at <= received && received - at < seconds * 1000 {
                offsets.push(*at - *first.get_or_insert(*at));
                frames.push(Rc::clone(jpeg));
                bytes += jpeg.len();
            }
        }
        if frames.is_empty() {
            return Err("unavailable");
        }
        // Charge overlapping intervals independently so eviction cannot break an existing pin.
        if self.pins.len() >= MAX_PINS || self.pins.values().map(|pin| pin.bytes).sum::<usize>() + bytes > PIN_LIMIT {
            return Err("capacity");
        }
        self.pins.insert(id, Pin { expires: received + PIN_TTL_MS, frames, bytes });
        Ok(json!({ "count": offsets.len(), "offsetsMs": offsets }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123456789abcdef0123456789abcdef";

    fn call(h: &mut History, now: u64, request: Value) -> Value {
        h.request(&request.to_string(), now, now)
    }

    #[test]
    fn pins_are_stable_across_rotation_and_released_individually() {
        let mut h = History::default();
        for n in 0..=4 {
            h.push(n * 1000, vec![n as u8]);
        }
        let freeze = json!({"op":"freeze", "id":ID, "seconds":2});
        assert_eq!(h.request(&freeze.to_string(), 3000, 4000), json!({"count":2, "offsetsMs":[0,1000]}));
        assert_eq!(call(&mut h, 4000, freeze)["error"], "duplicate");
        let other = ID.to_uppercase();
        assert_eq!(call(&mut h, 4000, json!({"op":"freeze","id":other,"seconds":1}))["count"], 1);
        let now = WINDOW_MS + 4000;
        h.push(now, vec![99]);
        assert_eq!(h.samples.len(), 1);
        for (index, value) in [(0, 2), (1, 3)] {
            let reply = call(&mut h, now, json!({"op":"frame", "id":ID, "index":index}));
            assert_eq!(reply["jpeg"], STANDARD.encode([value]));
        }
        assert_eq!(call(&mut h, now, json!({"op":"frame","id":ID,"index":2}))["error"], "invalid_index");
        assert_eq!(call(&mut h, now, json!({"op":"release","id":ID})), json!({"released":true}));
        assert_eq!(call(&mut h, now, json!({"op":"frame","id":ID,"index":0}))["error"], "unavailable");
        let read = json!({"op":"frame", "id":other, "index":0});
        assert_eq!(call(&mut h, 3999 + PIN_TTL_MS, read.clone())["jpeg"], STANDARD.encode([4]));
        assert_eq!(call(&mut h, 4000 + PIN_TTL_MS, read)["error"], "unavailable");
        assert!(h.pins.is_empty());
        assert!(h.samples.is_empty());
    }

    #[test]
    fn bound_the_window_and_refuse_excess_pins_without_eviction() {
        let mut h = History::default();
        let freeze = json!({"op":"freeze", "id":ID, "seconds":300});
        assert_eq!(call(&mut h, 0, freeze)["error"], "unavailable");
        for n in 0..=300 {
            h.push(n * 1000, vec![1]);
        }
        assert_eq!(h.bytes, 300);
        for seconds in [0, 301] {
            let invalid = json!({"op":"freeze","id":ID,"seconds":seconds});
            assert_eq!(call(&mut h, WINDOW_MS, invalid)["error"], "invalid_request");
        }
        for n in 0..=MAX_PINS {
            let request = json!({"op":"freeze","id":format!("{n:032x}"),"seconds":300});
            let reply = call(&mut h, WINDOW_MS, request);
            if n == MAX_PINS {
                assert_eq!(reply["error"], "capacity");
            } else {
                assert_eq!(reply["count"], 300);
            }
        }
        assert!(h.pins.contains_key(&format!("{:032x}", 0)));
    }
}
