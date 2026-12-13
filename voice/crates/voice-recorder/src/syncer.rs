//! The syncer: a thread of its own that puts the recorder's files on disk, so a slow disk never
//! holds up the recorder thread, its heartbeats or its audio.
//!
//! Jobs run in the order they were sent. A closed segment comes with its `segment_end` line,
//! which the syncer hands back only once the segment is on disk and closed. The recorder writes
//! the line then, so no sync of the timeline, not even one asked for before the segment closed,
//! puts a `segment_end` on disk ahead of the audio it describes.

use std::fs::File;
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::disk;
use crate::record::log;
use crate::timeline::Line;

/// A slower sync is logged, so a stalled recording can be told from a slow disk. On Windows a
/// sync of an open file also holds up the recorder thread's next write to it (the handles share
/// one file object), so syncs this short matter (#209).
pub const SLOW: Duration = Duration::from_millis(100);

/// Files to sync, each with what to call it in the log.
type Files = Vec<(String, File)>;

struct Job {
    files: Files,
    periodic: bool,
    /// Handed back once the files are on disk and closed.
    then: Option<Line>,
}

pub struct Syncer {
    jobs: Option<Sender<Job>>,
    thread: Option<JoinHandle<()>>,
    /// A periodic sync waits or runs.
    periodic: Arc<AtomicBool>,
    /// Lines whose files are on disk, in the order the files were handed over.
    synced: Receiver<Line>,
    /// Hands a line back at once when the syncer can't take its file.
    returned: Sender<Line>,
}

impl Syncer {
    pub fn start() -> io::Result<Self> {
        let (jobs, rx) = mpsc::channel::<Job>();
        let (returned, synced) = mpsc::channel::<Line>();
        let done = returned.clone();
        let periodic = Arc::new(AtomicBool::new(false));
        let running = periodic.clone();
        let thread = std::thread::Builder::new().name("syncer".into()).spawn(move || {
            for job in rx {
                for (what, file) in &job.files {
                    let started = Instant::now();
                    if let Err(e) = disk::sync(file) {
                        log(format_args!("can't sync {what}: {e}"));
                    }
                    let took = started.elapsed();
                    if took > SLOW {
                        log(format_args!("syncing {what} took {} ms", took.as_millis()));
                    }
                }
                // Closes the files handed over.
                drop(job.files);
                if job.periodic {
                    running.store(false, Ordering::Release);
                }
                // A failed sync was logged; the recording goes on, and so does its timeline.
                if let Some(line) = job.then {
                    let _ = done.send(line);
                }
            }
        })?;
        Ok(Self { jobs: Some(jobs), thread: Some(thread), periodic, synced, returned })
    }

    /// Puts a file that the recorder no longer writes on disk, then closes it. `then` comes back
    /// from [`Syncer::synced`] after that.
    pub fn close(&self, what: String, file: File, then: Line) {
        self.send(Job { files: vec![(what, file)], periodic: false, then: Some(then) });
    }

    /// Whether the previous periodic sync is done. On a slow disk the periodic syncs never pile
    /// up, while every closed segment still gets its own.
    pub fn periodic_due(&self) -> bool {
        !self.periodic.load(Ordering::Acquire)
    }

    /// Puts files that stay open on disk, through handles of their own.
    pub fn periodic(&self, files: Files) {
        self.periodic.store(true, Ordering::Release);
        self.send(Job { files, periodic: true, then: None });
    }

    /// The lines handed over with files that are on disk now, in order. Never waits.
    pub fn synced(&self) -> Vec<Line> {
        self.synced.try_iter().collect()
    }

    fn send(&self, job: Job) {
        let job = match &self.jobs {
            Some(jobs) => match jobs.send(job) {
                Ok(()) => return,
                Err(e) => e.0,
            },
            None => job,
        };
        log("the syncer stopped; a file wasn't synced");
        if let Some(line) = job.then {
            let _ = self.returned.send(line);
        }
    }

    /// Waits until every file handed over is on disk, and returns the lines that came with the
    /// files not yet returned by [`Syncer::synced`].
    pub fn finish(&mut self) -> Vec<Line> {
        drop(self.jobs.take());
        if let Some(thread) = self.thread.take() {
            if thread.join().is_err() {
                log("the syncer failed");
            }
        }
        self.synced()
    }
}

impl Drop for Syncer {
    fn drop(&mut self) {
        self.finish();
    }
}
