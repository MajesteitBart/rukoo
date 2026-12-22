//! Sample the same monitor as the video. A pin owns references to exactly the
//! samples present at freeze time, even after the live window moves past them.
use std::collections::{HashMap, VecDeque};
use std::sync::{mpsc, Arc, OnceLock, Weak};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use voice_screen_files::frames::clean_text;

use super::WINDOW_MS;
use crate::capture::{d3d::D3D, CapturedFrame};
use crate::frames::jpeg;
use crate::platform::{windows::WindowsPlatform, ImageText, Platform};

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
    Text { id: String, start: usize },
    Release { id: String },
}

#[derive(Serialize)]
struct Reading {
    text: String,
    ocr: &'static str,
}

impl Reading {
    const SKIPPED: Self = Self { text: String::new(), ocr: "skipped" };

    fn from_image(image: ImageText) -> Self {
        match image {
            ImageText::Text(lines) => Self { text: clean_text(&lines), ocr: "ok" },
            ImageText::None => Self { text: String::new(), ocr: "none" },
            ImageText::Failed => Self { text: String::new(), ocr: "failed" },
        }
    }
}

struct Sample {
    jpeg: Arc<[u8]>,
    reading: OnceLock<Arc<Reading>>,
}

struct Frozen {
    jpeg: Arc<[u8]>,
    reading: Option<Arc<Reading>>,
}

struct Pin {
    expires: u64,
    frames: Vec<Frozen>,
    bytes: usize,
}

#[derive(Default)]
pub(super) struct History {
    next_sample: u64,
    samples: VecDeque<(u64, Arc<Sample>)>,
    ocr: Option<mpsc::SyncSender<Weak<Sample>>>,
    bytes: usize,
    pins: HashMap<String, Pin>,
}

impl History {
    pub fn start() -> Self {
        // Never block capture on recognition. Queued work cannot keep expired
        // images alive, and the engine is created and used on its own thread.
        let (tx, rx) = mpsc::sync_channel::<Weak<Sample>>(2);
        let worker = std::thread::Builder::new().name("replay-ocr".into()).spawn(move || {
            let reader = WindowsPlatform.reader();
            for job in rx {
                let Some(sample) = job.upgrade() else { continue };
                let result = if reader.available() {
                    reader.read_image(&sample.jpeg).map_or(ImageText::Failed, |(text, _)| text)
                } else {
                    ImageText::None
                };
                let _ = sample.reading.set(Arc::new(Reading::from_image(result)));
            }
        });
        Self { ocr: worker.ok().map(|_| tx), ..Self::default() }
    }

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
            self.bytes -= self.samples.pop_front().unwrap().1.jpeg.len();
        }
    }

    fn push(&mut self, now: u64, jpeg: Vec<u8>) {
        if !jpeg.is_empty() && jpeg.len() <= FRAME_LIMIT {
            self.bytes += jpeg.len();
            let sample = match self.samples.back() {
                Some((_, last)) if *last.jpeg == *jpeg && last.reading.get().is_none_or(|r| r.ocr != "skipped") => {
                    Arc::clone(last)
                }
                _ => {
                    let sample = Arc::new(Sample { jpeg: jpeg.into(), reading: OnceLock::new() });
                    if self.ocr.as_ref().is_none_or(|tx| tx.try_send(Arc::downgrade(&sample)).is_err()) {
                        let _ = sample.reading.set(Arc::new(Reading::SKIPPED));
                    }
                    sample
                }
            };
            self.samples.push_back((now, sample));
        }
        self.expire(now);
    }

    pub fn request(&mut self, line: &str, received: u64, now: u64) -> Value {
        self.expire(now);
        let result = match serde_json::from_str(line) {
            Ok(Request::Freeze { id, seconds }) => self.freeze(id, seconds, received),
            Ok(Request::Frame { id, index }) => self.pins.get(&id).ok_or("unavailable").and_then(|pin| {
                let image = pin.frames.get(index).ok_or("invalid_index")?;
                Ok(json!({ "jpeg": STANDARD.encode(&image.jpeg) }))
            }),
            Ok(Request::Text { id, start }) => self.pins.get(&id).ok_or("unavailable").and_then(|pin| {
                if start >= pin.frames.len() {
                    return Err("unavailable");
                }
                let skipped = Reading::SKIPPED;
                let frames: Vec<_> = pin.frames[start..]
                    .iter()
                    .take(16)
                    .map(|frame| frame.reading.as_deref().unwrap_or(&skipped))
                    .collect();
                Ok(json!({ "frames": frames }))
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
        for (at, sample) in &self.samples {
            if *at <= received && received - at < seconds * 1000 {
                offsets.push(*at - *first.get_or_insert(*at));
                // Pending work counts as skipped for this pin. Late results
                // can be used by a later freeze but never change an attachment.
                frames.push(Frozen { jpeg: Arc::clone(&sample.jpeg), reading: sample.reading.get().cloned() });
                bytes += sample.jpeg.len();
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
    fn frozen_text_pages_are_ordered_bounded_and_stable_when_ocr_finishes_late() {
        let (tx, rx) = mpsc::sync_channel(2);
        let mut h = History { ocr: Some(tx), ..History::default() };
        for n in 0..18 {
            h.push(n * 1000, vec![n as u8]);
            if n == 17 {
                break;
            }
            let image = match n {
                0 => ImageText::Text(vec!["   Example   title  ".into(), "é".repeat(9000)]),
                1 => ImageText::None,
                2 => ImageText::Failed,
                _ => ImageText::Text(vec![format!("Page {n}")]),
            };
            let sample = rx.recv().unwrap().upgrade().unwrap();
            assert!(sample.reading.set(Arc::new(Reading::from_image(image))).is_ok());
        }
        let now = 17_000;
        assert_eq!(call(&mut h, now, json!({"op":"freeze","id":ID,"seconds":30}))["count"], 18);
        let page = call(&mut h, now, json!({"op":"text","id":ID,"start":0}));
        let frames = page["frames"].as_array().unwrap();
        assert_eq!(frames.len(), 16);
        let first = frames[0]["text"].as_str().unwrap();
        assert!(first.starts_with("Example title\né"));
        assert_eq!(first.chars().count(), 8000);
        assert_eq!(frames[1], json!({"ocr":"none","text":""}));
        assert_eq!(frames[2], json!({"ocr":"failed","text":""}));
        let tail = json!({"op":"text","id":ID,"start":16});
        let expected = json!({"frames":[{"ocr":"ok","text":"Page 16"},{"ocr":"skipped","text":""}]});
        assert_eq!(call(&mut h, now, tail.clone()), expected);
        let late = rx.recv().unwrap().upgrade().unwrap();
        assert!(late.reading.set(Arc::new(Reading::from_image(ImageText::None))).is_ok());
        assert_eq!(call(&mut h, now, tail.clone()), expected);
        assert_eq!(call(&mut h, now, json!({"op":"text","id":ID,"start":18}))["error"], "unavailable");
        call(&mut h, now, json!({"op":"release","id":ID}));
        assert_eq!(call(&mut h, now, tail)["error"], "unavailable");
    }

    #[test]
    fn unchanged_samples_share_work_and_a_full_queue_never_blocks_recording() {
        let (tx, rx) = mpsc::sync_channel(1);
        let mut h = History { ocr: Some(tx), ..History::default() };
        h.push(0, vec![1]);
        h.push(1000, vec![1]);
        h.push(2000, vec![2]);
        assert!(Arc::ptr_eq(&h.samples[0].1, &h.samples[1].1));
        assert_eq!(h.samples[2].1.reading.get().unwrap().ocr, "skipped");
        let waiting = rx.recv().unwrap();
        h.push(3000, vec![2]);
        assert!(h.samples[3].1.reading.get().is_none());
        h.expire(3000 + WINDOW_MS);
        assert!(waiting.upgrade().is_none());
        assert!(rx.recv().unwrap().upgrade().is_none());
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
