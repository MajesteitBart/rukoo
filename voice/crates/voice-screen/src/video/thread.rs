//! One encoder thread per video file, fed through a queue of four that drops the oldest frame when the encoder
//! falls behind. The platform's writer lives and dies on this thread, so a finish that hangs costs only the thread:
//! `end` gives up after its timeout and the file stays readable to its last fragment.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

use crate::platform::{ThreadInit, VideoError, VideoMaker, VideoWriter, WriterOptions};
use crate::record::Ev;

const QUEUE: usize = 4;
/// How long the sink writer may take to start (243 ms measured with NVENC).
const START_WAIT: Duration = Duration::from_secs(10);

/// What a new file needs: `file` relative to the meeting folder, and the frame size.
pub struct VideoStart {
    pub path: PathBuf,
    pub file: String,
    pub seq: u64,
    pub width: u32,
    pub height: u32,
    pub options: WriterOptions,
}

struct State<F> {
    frames: VecDeque<(F, u64)>,
    held: Option<(F, u64)>,
    tick: Option<u64>,
    end: bool,
    dropped: u64,
}

struct Shared<F> {
    state: Mutex<State<F>>,
    ready: Condvar,
}

impl<F> Shared<F> {
    fn state(&self) -> MutexGuard<'_, State<F>> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// A running video file; `t` is the meeting time of media time 0.
pub struct VideoThread<W: VideoWriter> {
    shared: Arc<Shared<W::Picture>>,
    done: Receiver<Result<u64, VideoError>>,
    end_t: Arc<AtomicU64>,
    pub seq: u64,
    pub path: PathBuf,
    pub t: u64,
    pub width: u32,
    pub height: u32,
    pub video_width: u32,
    pub video_height: u32,
    pub encoder: String,
    pub hardware: bool,
}

/// Starts the thread, which runs `setup` and makes the writer, and waits until the encoder runs.
pub fn start<W: VideoWriter>(
    spec: VideoStart,
    setup: Arc<dyn ThreadInit>,
    mut maker: Box<dyn VideoMaker<File = W>>,
    to_main: SyncSender<Ev<W::Picture>>,
) -> Result<VideoThread<W>, VideoError> {
    let state = State { frames: VecDeque::new(), held: None, tick: None, end: false, dropped: 0 };
    let shared = Arc::new(Shared { state: Mutex::new(state), ready: Condvar::new() });
    let VideoStart { path, seq, width, height, options, .. } = spec;
    let end_t = Arc::new(AtomicU64::new(options.start_t));
    let t = options.start_t;
    let (ready_tx, ready_rx) = mpsc::channel();
    let (done_tx, done) = mpsc::channel();
    let (thread_shared, thread_end_t, thread_path) = (shared.clone(), end_t.clone(), path.clone());
    std::thread::Builder::new()
        .name(format!("video-{seq}"))
        .spawn(move || {
            setup.init_thread();
            match maker.create(&thread_path, width, height, options) {
                Ok(writer) => {
                    let (name, hardware) = writer.encoder();
                    let _ = ready_tx.send(Ok((name.to_string(), hardware, writer.video_size())));
                    run(writer, &thread_shared, &to_main, seq, &thread_end_t, done_tx);
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                }
            }
        })
        .map_err(|e| VideoError::Encoder(format!("can't start the video thread: {e}")))?;
    match ready_rx.recv_timeout(START_WAIT) {
        Ok(Ok((encoder, hardware, (video_width, video_height)))) => Ok(VideoThread {
            shared,
            done,
            end_t,
            seq,
            path,
            t,
            width,
            height,
            video_width,
            video_height,
            encoder,
            hardware,
        }),
        Ok(Err(e)) => Err(e),
        Err(_) => {
            shared.state().end = true;
            shared.ready.notify_all();
            Err(VideoError::Encoder("the encoder took too long to start".into()))
        }
    }
}

fn run<W: VideoWriter>(
    mut writer: W,
    shared: &Shared<W::Picture>,
    to_main: &SyncSender<Ev<W::Picture>>,
    seq: u64,
    end_t: &AtomicU64,
    done: mpsc::Sender<Result<u64, VideoError>>,
) {
    let mut failed = false;
    loop {
        let (frames, held, tick, end) = {
            let mut state = shared.state();
            while state.frames.is_empty() && state.tick.is_none() && !state.end {
                state = shared.ready.wait(state).unwrap_or_else(|e| e.into_inner());
            }
            (std::mem::take(&mut state.frames), state.held.take(), state.tick.take(), state.end)
        };
        if !failed {
            let mut result = Ok(());
            for (picture, boot) in frames {
                result = writer.write(&picture, boot);
                if result.is_err() {
                    break;
                }
            }
            if let Some((picture, boot)) = held {
                writer.hold(&picture, boot);
            }
            if let (Ok(()), Some(boot)) = (&result, tick) {
                result = writer.tick(boot);
            }
            // The file ends on the newest picture, and `end_t` covers it.
            if result.is_ok() && end {
                result = writer.flush();
            }
            end_t.store(writer.end_t(), Ordering::SeqCst);
            if let Err(error) = result {
                failed = true;
                report(shared, to_main, Ev::VideoError { seq, error });
            }
        }
        if end {
            let _ = done.send(if failed { Ok(writer.abandon()) } else { writer.finish() });
            return;
        }
    }
}

/// Sends an error to the main thread, which may be waiting in `end` for this thread: once the file is ending, a
/// full queue isn't waited for.
fn report<F>(shared: &Shared<F>, to_main: &SyncSender<Ev<F>>, mut event: Ev<F>) {
    loop {
        match to_main.try_send(event) {
            Ok(()) | Err(mpsc::TrySendError::Disconnected(_)) => return,
            Err(mpsc::TrySendError::Full(_)) if shared.state().end => return,
            Err(mpsc::TrySendError::Full(back)) => {
                event = back;
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

impl<W: VideoWriter> VideoThread<W> {
    pub fn send(&self, picture: W::Picture, boot: u64) {
        let mut state = self.shared.state();
        if state.frames.len() >= QUEUE {
            state.frames.pop_front();
            state.dropped += 1;
        }
        if state.held.as_ref().is_some_and(|(_, at)| *at <= boot) {
            state.held = None;
        }
        state.frames.push_back((picture, boot));
        self.shared.ready.notify_one();
    }

    /// Keeps a still screen's frame for the writer's next re-submit; a newer one replaces it.
    pub fn hold(&self, picture: W::Picture, boot: u64) {
        self.shared.state().held = Some((picture, boot));
    }

    /// Lets the writer put in the held frame, or its last frame again, after a quarter second without a sample.
    pub fn tick(&self, boot_now: u64) {
        let mut state = self.shared.state();
        state.tick = Some(boot_now);
        self.shared.ready.notify_one();
    }

    pub fn dropped(&self) -> u64 {
        self.shared.state().dropped
    }

    /// Writes what is queued, finalizes the file and returns its size and the meeting time where the video ends;
    /// after `timeout` the thread is left behind, the file stays as it is and the time is as far as it got.
    pub fn end(self, timeout: Duration) -> (Result<u64, VideoError>, u64) {
        self.shared.state().end = true;
        self.shared.ready.notify_all();
        let result = self.done.recv_timeout(timeout).unwrap_or_else(|_| {
            Err(VideoError::Encoder(format!("finishing the video took longer than {} s", timeout.as_secs())))
        });
        (result, self.end_t.load(Ordering::SeqCst))
    }
}
