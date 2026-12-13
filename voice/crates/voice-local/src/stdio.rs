//! Captures descriptor 2 while a model loads: stderr is the only place sherpa-onnx says why it refused a model.
//! The C runtime is linked statically on Windows (`voice/.cargo/config.toml`), so sherpa-onnx writes to this one.

use libc::c_int;
use std::io;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use voice_worker::stdout::write_fd;

const STDERR: c_int = 2;
static CAPTURE: Mutex<()> = Mutex::new(()); // Descriptor 2 is shared by the whole process: captures can't overlap.

/// Collects what is written to descriptor 2 until [`StderrCapture::finish`] or drop.
pub struct StderrCapture {
    saved: c_int,
    reader: Option<JoinHandle<Vec<u8>>>,
    _guard: MutexGuard<'static, ()>,
}

impl StderrCapture {
    pub fn start() -> io::Result<Self> {
        let guard = CAPTURE.lock().unwrap_or_else(PoisonError::into_inner);
        let mut fds = [0; 2];
        #[cfg(windows)]
        let piped = unsafe { libc::pipe(fds.as_mut_ptr(), 64 * 1024, libc::O_BINARY | libc::O_NOINHERIT) };
        #[cfg(unix)]
        let piped = unsafe { libc::pipe(fds.as_mut_ptr()) };
        if piped != 0 {
            return Err(io::Error::last_os_error());
        }
        let ([read_end, write_end], saved) = (fds, unsafe { libc::dup(STDERR) });
        if saved < 0 || unsafe { libc::dup2(write_end, STDERR) } < 0 {
            let error = io::Error::last_os_error();
            // A negative `saved` is a `dup` that failed.
            for fd in [read_end, write_end, saved].into_iter().filter(|&fd| fd >= 0) {
                unsafe { libc::close(fd) };
            }
            return Err(error);
        }
        unsafe { libc::close(write_end) };
        // Drained on its own thread, or a model that prints more than the pipe holds blocks the load. Each chunk
        // still reaches stderr at once, so the text gets out when sherpa-onnx ends the process with _Exit.
        let reader = thread::spawn(move || {
            let (mut captured, mut chunk) = (Vec::new(), [0u8; 4096]);
            loop {
                let read = unsafe { libc::read(read_end, chunk.as_mut_ptr().cast(), chunk.len() as _) };
                let Ok(read @ 1..) = usize::try_from(read) else { break };
                let mut rest = &chunk[..read];
                while !rest.is_empty() {
                    let Ok(written @ 1..) = write_fd(saved, rest) else { break };
                    rest = &rest[written..];
                }
                captured.extend_from_slice(&chunk[..read]);
            }
            unsafe { libc::close(read_end) };
            captured
        });
        Ok(Self { saved, reader: Some(reader), _guard: guard })
    }

    pub fn finish(mut self) -> String {
        String::from_utf8_lossy(&self.stop()).into_owned()
    }

    fn stop(&mut self) -> Vec<u8> {
        let Some(reader) = self.reader.take() else { return Vec::new() };
        // Replacing descriptor 2 closes the pipe's last write end, so the reader drains and ends; the saved
        // descriptor stays open until then because the reader passes text on through it.
        unsafe { libc::dup2(self.saved, STDERR) };
        let captured = reader.join().unwrap_or_default();
        unsafe { libc::close(self.saved) };
        captured
    }
}

impl Drop for StderrCapture {
    fn drop(&mut self) {
        self.stop();
    }
}
