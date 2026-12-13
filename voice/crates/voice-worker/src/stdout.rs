//! Keep native library output off the original protocol stream. On Windows the worker links
//! the static CRT. A DLL with its own CRT cannot write to the replaced stdout handle.

use libc::c_int;
use std::io::{self, Write};

const STDOUT: c_int = 1;
const STDERR: c_int = 2;

#[cfg(windows)]
extern "C" {
    fn _setmode(fd: c_int, mode: c_int) -> c_int;
}

/// Protocol output on a private duplicate of the original stdout.
pub struct ProtocolOut {
    fd: c_int,
}

/// Takes stdout for protocol lines and sends everything else written to descriptor 1 to stderr.
/// Call once, at startup, before anything native runs.
pub fn claim_stdout() -> io::Result<ProtocolOut> {
    let fd = unsafe { libc::dup(STDOUT) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // The C runtime opens stdout in text mode on Windows, which would turn "\n" into "\r\n".
    #[cfg(windows)]
    if unsafe { _setmode(fd, libc::O_BINARY) } < 0 {
        let error = io::Error::last_os_error();
        unsafe { libc::close(fd) };
        return Err(error);
    }
    if unsafe { libc::dup2(STDERR, STDOUT) } < 0 {
        let error = io::Error::last_os_error();
        unsafe { libc::close(fd) };
        return Err(error);
    }
    Ok(ProtocolOut { fd })
}

impl Write for ProtocolOut {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        write_fd(self.fd, buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        // Unbuffered: every write goes straight to the descriptor.
        Ok(())
    }
}

pub fn write_fd(fd: c_int, buf: &[u8]) -> io::Result<usize> {
    let len = buf.len().min(i32::MAX as usize);
    let written = unsafe { libc::write(fd, buf.as_ptr().cast(), len as _) };
    if written < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(written as usize)
}

impl Drop for ProtocolOut {
    fn drop(&mut self) {
        unsafe { libc::close(self.fd) };
    }
}
