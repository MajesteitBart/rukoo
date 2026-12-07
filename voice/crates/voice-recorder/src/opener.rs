//! The opener: a thread per track that creates the track's next segment file ahead of time, so
//! starting a segment never waits for the disk. Creating a file can take hundreds of milliseconds
//! on Windows while a virus scanner checks every new file; on the recorder thread that held up
//! the heartbeats (#209). The recorder asks for segment `n + 1` as soon as segment `n` starts.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use voice_audio::SegmentWriter;

/// A segment file created for a track, or why it couldn't be.
pub struct Prepared {
    pub seq: u64,
    /// Relative to the meeting folder, as the timeline names it.
    pub file: String,
    pub created: io::Result<SegmentWriter>,
    pub took: Duration,
}

/// Creates the file of segment `from` of `track`, or of the first number after it that no file
/// has: a session that died right after creating a file never named it, and it is never
/// overwritten.
pub fn create(dir: &Path, track: &str, from: u64) -> Prepared {
    let mut seq = from;
    loop {
        let file = crate::meeting::segment_file(track, seq);
        let started = Instant::now();
        let created = crate::disk::create_segment(&dir.join(&file));
        let took = started.elapsed();
        match created {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => seq += 1,
            created => return Prepared { seq, file, created, took },
        }
    }
}

pub struct Opener {
    jobs: Option<Sender<u64>>,
    ready: Receiver<Prepared>,
    thread: Option<JoinHandle<()>>,
    /// A file was asked for and not taken yet.
    asked: bool,
}

impl Opener {
    pub fn start(dir: PathBuf, track: String) -> io::Result<Self> {
        let (jobs, rx) = mpsc::channel::<u64>();
        let (done, ready) = mpsc::channel();
        let thread = std::thread::Builder::new().name(format!("opener-{track}")).spawn(move || {
            for from in rx {
                if done.send(create(&dir, &track, from)).is_err() {
                    return;
                }
            }
        })?;
        Ok(Self { jobs: Some(jobs), ready, thread: Some(thread), asked: false })
    }

    /// Asks for the file of segment `from`, or the first free number after it; one at a time.
    pub fn ask(&mut self, from: u64) {
        if !self.asked {
            self.asked = self.jobs.as_ref().is_some_and(|jobs| jobs.send(from).is_ok());
        }
    }

    /// The file asked for, waiting while the thread creates it. `None` when nothing was asked for
    /// or the thread is gone.
    pub fn take(&mut self) -> Option<Prepared> {
        if !std::mem::take(&mut self.asked) {
            return None;
        }
        self.ready.recv().ok()
    }

    /// Stops the thread and returns the file it created that was never taken.
    pub fn finish(&mut self) -> Option<Prepared> {
        drop(self.jobs.take());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        self.asked = false;
        self.ready.try_iter().last()
    }
}
