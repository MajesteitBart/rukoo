//! Owns the child and drains all three pipes independently. A blocked write cannot extend
//! a request deadline. Dropping the transport reaps even a worker stuck inside native code.

use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

pub(crate) struct WorkerProcess {
    child: Child,
    input: Option<Sender<Vec<u8>>>,
    output: Receiver<String>,
    stderr: Arc<StderrTail>,
}

#[derive(Default)]
pub(crate) struct StderrTail {
    lines: Mutex<std::collections::VecDeque<String>>,
    closed: AtomicBool,
}

impl StderrTail {
    pub(crate) fn last_line(&self, wait: Duration) -> Option<String> {
        let deadline = Instant::now() + wait;
        while !self.closed.load(Ordering::SeqCst) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        let lines = self.lines.lock().unwrap_or_else(PoisonError::into_inner);
        lines.iter().rev().find(|line| !line.trim().is_empty()).cloned()
    }
}

fn spawn(name: String, body: impl FnOnce() + Send + 'static) -> Option<()> {
    thread::Builder::new().name(name).spawn(body).ok().map(drop)
}

impl WorkerProcess {
    pub(crate) fn attach(mut child: Child, name: &str) -> Option<Self> {
        let (Some(mut stdin), Some(stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        };
        let (input, writes) = mpsc::channel::<Vec<u8>>();
        let (lines, output) = mpsc::channel();
        let stderr_tail = Arc::new(StderrTail::default());
        let process = Self { child, input: Some(input), output, stderr: Arc::clone(&stderr_tail) };
        // If a pipe thread cannot start, dropping the partial transport reaps the child.
        spawn(format!("{name}-worker-in"), move || {
            let _ = writes.into_iter().try_for_each(|message| stdin.write_all(&message).and_then(|()| stdin.flush()));
        })?;
        spawn(format!("{name}-worker-out"), move || {
            let mut read = BufReader::new(stdout).lines().map_while(Result::ok);
            let _ = read.try_for_each(|line| lines.send(line.trim_end().to_owned()));
        })?;
        spawn(format!("{name}-worker-err"), move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let mut lines = stderr_tail.lines.lock().unwrap_or_else(PoisonError::into_inner);
                if lines.len() == 20 {
                    lines.pop_front();
                }
                lines.push_back(line.chars().take(500).collect());
            }
            stderr_tail.closed.store(true, Ordering::SeqCst);
        })?;
        Some(process)
    }

    pub(crate) fn id(&self) -> u32 {
        self.child.id()
    }

    pub(crate) fn exited(&mut self) -> bool {
        !matches!(self.child.try_wait(), Ok(None))
    }

    pub(crate) fn stderr(&self) -> Arc<StderrTail> {
        Arc::clone(&self.stderr)
    }

    pub(crate) fn exchange(
        &self,
        request: &Value,
        payload: &[u8],
        timeout: Duration,
    ) -> Result<String, RecvTimeoutError> {
        let mut message = serde_json::to_vec(request).expect("a JSON value serializes");
        message.push(b'\n');
        message.extend_from_slice(payload);
        let input = self.input.as_ref().ok_or(RecvTimeoutError::Disconnected)?;
        input.send(message).map_err(|_| RecvTimeoutError::Disconnected)?;
        self.output.recv_timeout(timeout)
    }

    pub(crate) fn stop(mut self) {
        if let Some(sender) = self.input.take() {
            let _ = sender.send(b"{\"op\":\"quit\"}\n".to_vec());
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline && !self.exited() {
            thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for WorkerProcess {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
    }
}
