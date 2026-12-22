//! The JPEG and OCR threads. The JPEG thread writes each frame the main thread queued (`.jpg.tmp`, closed,
//! renamed) and hands it to the OCR thread, which hands its `frame` line back for the journal. OCR can fall
//! behind or hang without slowing capture or holding more than a few frames' pixels: past `QUEUE` frames
//! the oldest is journaled with its JPEG and `ocr: "skipped"` (spec 2.5), and with `JPEG_QUEUE` frames
//! waiting for their JPEG the main thread keeps its next frame for later (`accepts`).

use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use voice_screen_files::frames::clean_text;
use voice_screen_files::journal::Line;

use crate::platform::{Disk, FrameIo, Jpeg, Pixels, Reader};
use crate::record::Ev;

const QUEUE: usize = 8;
const JPEG_QUEUE: usize = 2;

pub struct FrameJob {
    pub id: String,
    pub t: u64,
    /// Where the JPEG goes, relative to the worker's folder.
    pub file: String,
    pub pixels: Pixels,
}

#[derive(Debug)]
pub enum FrameDone {
    /// The JPEG is on disk; the `frame` line goes into the journal.
    Saved(Line),
    /// The JPEG couldn't be written. `disk_full` drops the frames (spec 2.6).
    Failed { id: String, t: u64, disk_full: bool, error: String },
}

/// A frame whose JPEG is on disk, before its text is read.
#[derive(Clone, Debug)]
struct Written {
    id: String,
    t: u64,
    file: String,
    width: u32,
    height: u32,
    bytes: usize,
    jpeg_ms: u128,
}

impl Written {
    fn line(self, text: String, status: &str, ocr_ms: u128, language: Option<String>) -> FrameDone {
        let Written { id, t, file, width, height, bytes, jpeg_ms } = self;
        // By id, size and timing only: never the text (section 7 reads the timings from here).
        crate::log(format_args!(
            "frame {id}: {width}x{height}, {bytes} bytes, jpeg {jpeg_ms} ms, ocr {ocr_ms} ms ({status})"
        ));
        FrameDone::Saved(Line::Frame { t, id, file, width, height, text, ocr: status.into(), language })
    }

    fn skipped(self, language: Option<String>) -> FrameDone {
        self.line(String::new(), "skipped", 0, language)
    }
}

struct OcrJob {
    written: Written,
    pixels: Pixels,
}

#[derive(Default)]
struct State {
    jpeg: VecDeque<FrameJob>,
    jpeg_busy: bool,
    /// The JPEG thread ended: nothing more reaches the OCR queue.
    jpeg_ended: bool,
    ocr: VecDeque<OcrJob>,
    /// The frame in OCR, and whether its line is on its way: `skip_ocr` takes one that isn't, so a hung OCR
    /// call doesn't cost a frame its line.
    ocr_hand: Option<(Written, bool)>,
    closing: bool,
    skip_ocr: bool,
    /// The OCR language, once the OCR thread has its engine; skipped frames carry it too.
    language: Option<String>,
}

struct Shared {
    state: Mutex<State>,
    ready: Condvar,
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn wait<'a>(&self, state: MutexGuard<'a, State>) -> MutexGuard<'a, State> {
        self.ready.wait(state).unwrap_or_else(|e| e.into_inner())
    }
}

pub struct FrameWorker {
    shared: Arc<Shared>,
    meeting: PathBuf,
    handles: Vec<JoinHandle<()>>,
    /// Closes when both threads ended, so `join` can wait with a limit.
    finished: Option<mpsc::Receiver<()>>,
}

impl FrameWorker {
    /// Starts the threads. `write_fail_at` is the `write-fail=frames@<ms>` test switch: from that meeting
    /// time every JPEG write fails as on a full disk.
    pub fn start<F: Clone + Send + 'static>(
        meeting: PathBuf,
        to_main: SyncSender<Ev<F>>,
        write_fail_at: Option<u64>,
        io: FrameIo,
    ) -> FrameWorker {
        let shared = Arc::new(Shared { state: Mutex::new(State::default()), ready: Condvar::new() });
        let (finished_tx, finished) = mpsc::channel::<()>();
        let mut handles = Vec::new();
        let FrameIo { setup, jpeg, disk, reader } = io;
        let ocr_setup = setup.clone();
        let (jpeg_shared, jpeg_main, jpeg_finished, jpeg_meeting) =
            (shared.clone(), to_main.clone(), finished_tx.clone(), meeting.clone());
        let jpeg = std::thread::Builder::new().name("frames-jpeg".into()).spawn(move || {
            // Dropped when the thread ends, also by a panic: `join` stops waiting, and the OCR thread knows
            // nothing more comes.
            let _finished = jpeg_finished;
            let _ended = Ended(&jpeg_shared);
            setup.init_thread();
            run_jpeg(&jpeg_meeting, &jpeg_shared, &jpeg_main, write_fail_at, jpeg.as_ref(), disk.as_ref());
        });
        match jpeg {
            Ok(handle) => handles.push(handle),
            Err(_) => shared.state().jpeg_ended = true,
        }
        let ocr_shared = shared.clone();
        let ocr = std::thread::Builder::new().name("frames-ocr".into()).spawn(move || {
            let _finished = finished_tx;
            ocr_setup.init_thread();
            let reader = reader();
            run_ocr(&ocr_shared, &to_main, reader.as_ref());
        });
        // Without an OCR thread the queue overflows into skipped frames, which keep their JPEG.
        handles.extend(ocr.ok());
        FrameWorker { shared, meeting, handles, finished: Some(finished) }
    }

    /// Whether `send` takes a frame now, asked before a frame is read back from the graphics card.
    pub fn accepts(&self) -> bool {
        self.shared.state().jpeg.len() < JPEG_QUEUE
    }

    /// Queues a frame for its JPEG, unless `JPEG_QUEUE` wait already. Returns whether it did.
    pub fn send(&self, job: FrameJob) -> bool {
        let mut state = self.shared.state();
        if state.jpeg.len() >= JPEG_QUEUE {
            return false;
        }
        state.jpeg.push_back(job);
        self.shared.ready.notify_all();
        true
    }

    /// Jobs queued or in hand: the frames whose pixels the threads hold.
    pub fn pending(&self) -> usize {
        let state = self.shared.state();
        state.jpeg.len() + usize::from(state.jpeg_busy) + state.ocr.len() + usize::from(state.ocr_hand.is_some())
    }

    /// Forgets queued frames from `t` on, as after a pause; a forgotten frame's JPEG goes too.
    pub fn cancel_from(&self, t: u64) {
        let mut state = self.shared.state();
        state.jpeg.retain(|job| job.t < t);
        let (keep, gone): (VecDeque<OcrJob>, VecDeque<OcrJob>) = state.ocr.drain(..).partition(|job| job.written.t < t);
        state.ocr = keep;
        drop(state);
        for job in gone {
            let _ = fs::remove_file(self.meeting.join(&job.written.file));
        }
    }

    /// Forgets every queued frame, as when frames are dropped, with the JPEGs already written.
    pub fn clear(&self) {
        self.cancel_from(0);
    }

    /// From now on frames keep their JPEG and skip OCR, as when the stop drain runs late. The frames waiting
    /// for OCR, and the one in it unless its line is on its way, come back as skipped for the caller.
    pub fn skip_ocr(&self) -> Vec<FrameDone> {
        let mut state = self.shared.state();
        state.skip_ocr = true;
        let language = state.language.clone();
        let hand = state.ocr_hand.take_if(|(_, emitting)| !*emitting);
        let mut done: Vec<FrameDone> = hand.into_iter().map(|(written, _)| written.skipped(language.clone())).collect();
        let waiting: Vec<OcrJob> = state.ocr.drain(..).collect();
        self.shared.ready.notify_all();
        drop(state);
        done.extend(waiting.into_iter().map(|job| job.written.skipped(language.clone())));
        done
    }

    /// Lets the threads end and waits for them, so the OCR engine and bitmaps are released on their own
    /// threads before the process exits. A thread still busy after `timeout`, stuck in OCR, is left behind.
    pub fn join(&mut self, timeout: Duration) {
        self.shared.state().closing = true;
        self.shared.ready.notify_all();
        if self.finished.take().is_some_and(|f| f.recv_timeout(timeout) == Err(mpsc::RecvTimeoutError::Timeout)) {
            crate::log("a frame thread didn't end in time; leaving it");
            self.handles.clear();
            return;
        }
        for handle in self.handles.drain(..) {
            let _ = handle.join();
        }
    }
}

impl Drop for FrameWorker {
    /// Lets the threads end once their queues are empty.
    fn drop(&mut self) {
        self.shared.state().closing = true;
        self.shared.ready.notify_all();
        self.handles.clear();
    }
}

/// Marks the JPEG thread ended when it ends, also by a panic.
struct Ended<'a>(&'a Shared);

impl Drop for Ended<'_> {
    fn drop(&mut self) {
        let mut state = self.0.state();
        state.jpeg_ended = true;
        state.jpeg_busy = false;
        self.0.ready.notify_all();
    }
}

/// Hands an event to the main thread; false once it is gone.
fn emit<F: Send>(to_main: &SyncSender<Ev<F>>, done: FrameDone) -> bool {
    let mut event = Ev::FrameDone(done);
    loop {
        match to_main.try_send(event) {
            Ok(()) => return true,
            Err(mpsc::TrySendError::Disconnected(_)) => return false,
            Err(mpsc::TrySendError::Full(back)) => {
                event = back;
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

fn run_jpeg<F: Send>(
    meeting: &Path,
    shared: &Shared,
    to_main: &SyncSender<Ev<F>>,
    write_fail_at: Option<u64>,
    jpeg: &dyn Jpeg,
    disk: &dyn Disk,
) {
    loop {
        let job = {
            let mut state = shared.state();
            // The last job counted as busy until its line or its OCR job was out, so the stop drain never
            // sees nothing pending while a frame is on its way.
            state.jpeg_busy = false;
            loop {
                if let Some(job) = state.jpeg.pop_front() {
                    state.jpeg_busy = true;
                    break job;
                }
                if state.closing {
                    return;
                }
                state = shared.wait(state);
            }
        };
        let fault = write_fail_at.is_some_and(|at| job.t >= at);
        let out = match write_jpeg(meeting, &job, fault, jpeg, disk) {
            Err(failed) => Some(*failed),
            Ok(written) => {
                let mut state = shared.state();
                let language = state.language.clone();
                if state.skip_ocr {
                    drop(state);
                    Some(written.skipped(language))
                } else {
                    // A full OCR queue: its oldest frame goes into the journal without text.
                    let overflow = if state.ocr.len() >= QUEUE { state.ocr.pop_front() } else { None };
                    state.ocr.push_back(OcrJob { written, pixels: job.pixels });
                    shared.ready.notify_all();
                    drop(state);
                    overflow.map(|old| old.written.skipped(language))
                }
            }
        };
        if out.is_some_and(|done| !emit(to_main, done)) {
            return;
        }
    }
}

fn run_ocr<F: Send>(shared: &Shared, to_main: &SyncSender<Ev<F>>, reader: &dyn Reader) {
    let language = reader.language();
    shared.state().language = language.clone();
    loop {
        let OcrJob { written, pixels } = {
            let mut state = shared.state();
            loop {
                if let Some(job) = state.ocr.pop_front() {
                    state.ocr_hand = Some((job.written.clone(), false));
                    break job;
                }
                if state.jpeg_ended {
                    return;
                }
                state = shared.wait(state);
            }
        };
        let started = Instant::now();
        let (text, status) = match reader.available().then(|| reader.read_pixels(&pixels)) {
            None => (String::new(), "none"),
            Some(Ok(lines)) => (clean_text(&lines), "ok"),
            Some(Err(_)) => (String::new(), "failed"),
        };
        drop(pixels);
        let ocr_ms = started.elapsed().as_millis();
        // Still ours, unless `skip_ocr` journaled it as skipped meanwhile.
        let mine = match &mut shared.state().ocr_hand {
            Some((hand, emitting)) if hand.id == written.id => {
                *emitting = true;
                true
            }
            _ => false,
        };
        if mine {
            let sent = emit(to_main, written.line(text, status, ocr_ms, language.clone()));
            shared.state().ocr_hand = None;
            if !sent {
                return;
            }
        }
    }
}

/// Encodes and writes the JPEG of a frame. The error is the job's `FrameDone::Failed`.
fn write_jpeg(
    dir: &Path,
    job: &FrameJob,
    fault: bool,
    jpeg: &dyn Jpeg,
    disk: &dyn Disk,
) -> Result<Written, Box<FrameDone>> {
    let failed = |disk_full, error| Box::new(FrameDone::Failed { id: job.id.clone(), t: job.t, disk_full, error });
    let file = job.file.clone();
    let started = Instant::now();
    let (bytes, width, height) = jpeg.encode(&job.pixels).map_err(|e| failed(false, e))?;
    let jpeg_ms = started.elapsed().as_millis();
    write_atomic(&dir.join(&file), &bytes, fault).map_err(|e| failed(disk.is_disk_full(&e), e.to_string()))?;
    Ok(Written { id: job.id.clone(), t: job.t, file, width, height, bytes: bytes.len(), jpeg_ms })
}

/// `<path>.tmp`, synced and closed, then renamed to `path`; nothing stays on failure.
fn write_atomic(path: &Path, bytes: &[u8], fault: bool) -> io::Result<()> {
    let tmp = path.with_extension("jpg.tmp");
    let result = (|| {
        if fault {
            // The platform's full-disk error: ERROR_DISK_FULL on Windows, ENOSPC on Unix.
            return Err(crate::disk::test_disk_full_error());
        }
        let mut f = File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}
