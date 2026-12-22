//! The Rukoo Voice screen recorder: one monitor into the meeting's `screen/` folder as frames with their text
//! and, in video mode, a fragmented MP4 (`voice/RECORDING.md`). Its own process, so a driver, encoder or OCR
//! crash never costs audio. The operating system sits behind `platform`; elsewhere the commands refuse.

use std::fmt;
use std::io::Write;

pub mod args;
#[cfg(any(windows, target_os = "macos"))]
pub mod finalize;
#[cfg(any(windows, target_os = "macos"))]
pub mod frames;
#[cfg(windows)]
mod history;
pub mod inspect;
#[cfg(any(windows, target_os = "macos"))]
pub mod platform;
#[cfg(any(windows, target_os = "macos"))]
pub mod record;
#[cfg(windows)]
mod rolling;
pub mod video;

#[cfg(any(windows, target_os = "macos"))]
pub mod capture;
#[cfg(any(windows, target_os = "macos"))]
mod clock;
#[cfg(target_os = "macos")]
pub mod clock_mac;
#[cfg(windows)]
pub mod clockwin;
#[cfg(windows)]
mod com;
#[cfg(any(windows, target_os = "macos"))]
pub mod disk;
#[cfg(any(windows, target_os = "macos"))]
pub mod probe;

#[cfg(target_os = "macos")]
use platform::macos::MacPlatform as Os;
#[cfg(windows)]
use platform::windows::WindowsPlatform as Os;

/// The screen process's own version, written into `session` lines.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Exit codes of `rukoo-voice-screen`, as the recorder's.
pub mod exit {
    /// Anything else, such as a disk error at start, or a pinned monitor that isn't there.
    pub const FAILED: i32 = 1;
    /// The arguments are wrong, or the command can't run on this platform.
    pub const USAGE: i32 = 2;
    /// A journal with `stop`, or content without `--resume`.
    pub const CONFLICT: i32 = 3;
    /// Another screen process is recording into this meeting.
    pub const BUSY: i32 = 4;
    /// macOS' Screen Recording grant is off: nothing starts or is written, so Voice shows why and doesn't retry.
    pub const NO_PERMISSION: i32 = 5;
    /// The history holds nothing from the time asked for.
    pub const NOTHING: i32 = 6;
}

#[derive(Debug)]
pub struct ExitError {
    pub code: i32,
    pub message: String,
}

impl ExitError {
    pub fn usage(message: impl Into<String>) -> Self {
        Self { code: exit::USAGE, message: message.into() }
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self { code: exit::CONFLICT, message: message.into() }
    }

    pub fn busy() -> Self {
        Self { code: exit::BUSY, message: "another screen process is recording into this meeting".into() }
    }

    pub fn no_permission(message: impl Into<String>) -> Self {
        Self { code: exit::NO_PERMISSION, message: message.into() }
    }

    pub fn failed(message: impl Into<String>) -> Self {
        Self { code: exit::FAILED, message: message.into() }
    }
}

impl fmt::Display for ExitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

/// Whether this is a development copy, with `RUKOO_VOICE_DATA_DIR` set as for the app's own test switches.
/// Only then does `--test` work.
pub fn dev_mode() -> bool {
    std::env::var_os("RUKOO_VOICE_DATA_DIR").is_some_and(|v| !v.is_empty())
}

/// Runs one command line without the program name (`args::USAGE`). Tests call this from their own binary to
/// play the screen process.
pub fn run(args: &[String]) -> Result<(), ExitError> {
    #[cfg(windows)]
    if args.first().is_some_and(|s| s == "rolling") {
        return rolling::run(&args[1..]);
    }
    #[cfg(windows)]
    if args.first().is_some_and(|s| s == "history") {
        return history::run(&args[1..]);
    }
    match args::parse(args, dev_mode())? {
        args::Cmd::Inspect(path) => {
            let report = inspect::inspect(&path);
            print_line(&report.to_string());
            match report.get("error").and_then(|e| e.as_str()) {
                Some(error) => Err(ExitError::failed(error.to_string())),
                None => Ok(()),
            }
        }
        #[cfg(any(windows, target_os = "macos"))]
        args::Cmd::Record(opts) => record::record(Os, opts),
        #[cfg(any(windows, target_os = "macos"))]
        args::Cmd::Finalize { meeting, reason } => {
            let done = finalize::finalize(&Os, &meeting, &reason)?;
            print_line(&done.to_json().to_string());
            Ok(())
        }
        #[cfg(any(windows, target_os = "macos"))]
        args::Cmd::Probe => {
            print_line(&serde_json::to_string(&probe::probe()).unwrap_or_default());
            Ok(())
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        args::Cmd::Record(_) | args::Cmd::Finalize { .. } | args::Cmd::Probe => {
            Err(ExitError::usage("Screen recording needs Windows."))
        }
    }
}

/// Prints a result line. A closed stdout is the caller's business, not a reason to panic.
fn print_line(line: &str) {
    let _ = writeln!(std::io::stdout(), "{line}");
}

/// Writes a line to stderr, which the app sends to `<data>/logs/screen-<id>.log`. Callers never pass frame
/// text, window titles or monitor names: frames go by id and size, monitors by id.
#[doc(hidden)]
pub fn log(message: impl fmt::Display) {
    let _ = writeln!(std::io::stderr(), "rukoo-voice-screen: {message}");
}
