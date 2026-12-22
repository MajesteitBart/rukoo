//! The command line of `rukoo-voice-screen`.

use std::path::PathBuf;

use voice_screen_files::policy::Part;

use crate::ExitError;

#[cfg(not(target_os = "macos"))]
pub const USAGE: &str = "\
usage:
  rukoo-voice-screen record   --meeting <dir> --mode off|frames|video [--resume] [--monitor <id>] [--test <spec>]
  rukoo-voice-screen finalize --meeting <dir> [--reason interrupted|failed]
  rukoo-voice-screen probe
  rukoo-voice-screen inspect <file.mp4>
  rukoo-voice-screen history  save|video ...";

/// macOS also takes `--exclude-pid`, the processes whose windows ScreenCaptureKit leaves out.
#[cfg(target_os = "macos")]
pub const USAGE: &str = "\
usage:
  rukoo-voice-screen record   --meeting <dir> --mode off|frames|video [--resume] [--monitor <id>] [--exclude-pid <pid>]... [--test <spec>]
  rukoo-voice-screen finalize --meeting <dir> [--reason interrupted|failed]
  rukoo-voice-screen probe
  rukoo-voice-screen inspect <file.mp4>";

/// What a meeting records of the screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Off,
    Frames,
    Video,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Off => "off",
            Mode::Frames => "frames",
            Mode::Video => "video",
        }
    }

    pub fn parse(mode: &str) -> Option<Mode> {
        [Mode::Off, Mode::Frames, Mode::Video].into_iter().find(|m| m.as_str() == mode)
    }
}

/// `--test synthetic:<w>x<h>[,<option>]...`: a synthetic screen instead of the real monitors, and the faults the
/// tests need, as the `--test` table in `voice/RECORDING.md` describes them. Times are meeting time in ms,
/// except `type-every` and `idle-every`, which count from the start of capture.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TestSpec {
    pub width: u32,
    pub height: u32,
    pub change_every_ms: Option<u64>,
    pub text: Option<String>,
    pub monitors: u32,
    pub type_every_ms: Option<u64>,
    pub idle_every_ms: Option<u64>,
    pub dirty: bool,
    pub software_encoder: bool,
    pub no_hardware: bool,
    pub free_bytes_file: Option<PathBuf>,
    /// Holds the id of the monitor with the window in front, for the rolling history.
    pub front_file: Option<PathBuf>,
    pub encoder_fail_at_ms: Option<u64>,
    pub write_fail: Option<(Part, u64)>,
    pub device_lost_at_ms: Option<u64>,
    pub device_create_failures: u32,
    pub no_video_devices: u32,
    pub monitor_gone_at_ms: Option<u64>,
    pub warp: bool,
    pub biplanar: bool,
}

impl TestSpec {
    pub fn parse(spec: &str) -> Result<TestSpec, String> {
        let rest = spec
            .strip_prefix("synthetic:")
            .ok_or_else(|| format!("--test takes synthetic:<w>x<h>[,…], got {spec:?}"))?;
        let mut parts = rest.split(',');
        let size = parts.next().unwrap_or("");
        let (w, h) = size
            .split_once('x')
            .and_then(|(w, h)| Some((w.parse::<u32>().ok()?, h.parse::<u32>().ok()?)))
            .filter(|&(w, h)| (16..=16_384).contains(&w) && (16..=16_384).contains(&h))
            .ok_or_else(|| format!("the synthetic screen needs a size like 1920x1080, got {size:?}"))?;
        let mut test = TestSpec { width: w, height: h, monitors: 1, ..TestSpec::default() };
        let ms = |value: &str, what: &str| {
            value.parse::<u64>().map_err(|_| format!("{what} needs milliseconds, got {value:?}"))
        };
        let every = |value: &str, what: &str| Ok::<_, String>(Some(ms(value, what)?).filter(|&ms| ms > 0));
        let count =
            |value: &str, most: u32, error: String| value.parse().ok().filter(|n| (1..=most).contains(n)).ok_or(error);
        for part in parts {
            let (key, value) = match part.split_once('=') {
                Some((k, v)) => (k, Some(v)),
                None => (part, None),
            };
            match (key, value) {
                ("change-every", Some(v)) => test.change_every_ms = every(v, key)?,
                ("text", Some(v)) if !v.is_empty() && v.chars().count() <= 200 => test.text = Some(v.to_string()),
                ("monitors", Some(v)) => test.monitors = count(v, 8, format!("monitors takes 1 to 8, got {v:?}"))?,
                ("type-every", Some(v)) => test.type_every_ms = every(v, key)?,
                ("idle-every", Some(v)) => test.idle_every_ms = every(v, key)?,
                ("dirty", None) => test.dirty = true,
                ("software-encoder", None) => test.software_encoder = true,
                ("no-hardware", None) => test.no_hardware = true,
                ("warp", None) => test.warp = true,
                #[cfg(target_os = "macos")]
                ("format", Some("420f")) => test.biplanar = true,
                #[cfg(target_os = "macos")]
                ("format", Some("bgra")) => test.biplanar = false,
                ("free-bytes-file", Some(v)) if !v.is_empty() => test.free_bytes_file = Some(PathBuf::from(v)),
                ("front-file", Some(v)) if !v.is_empty() => test.front_file = Some(PathBuf::from(v)),
                ("encoder-fail-at", Some(v)) => test.encoder_fail_at_ms = Some(ms(v, key)?),
                ("write-fail", Some(v)) => {
                    let (what, at) = v
                        .split_once('@')
                        .ok_or_else(|| format!("write-fail takes video@<ms> or frames@<ms>, got {v:?}"))?;
                    let part =
                        Part::parse(what).ok_or_else(|| format!("write-fail takes video or frames, got {what:?}"))?;
                    test.write_fail = Some((part, ms(at, key)?));
                }
                ("device-lost-at", Some(v)) => {
                    let (at, times) = match v.split_once('x') {
                        Some((at, n)) => (at, count(n, 10, format!("device-lost-at takes <ms>x<n>, got {v:?}"))?),
                        None => (v, 0),
                    };
                    test.device_lost_at_ms = Some(ms(at, key)?);
                    test.device_create_failures = times;
                }
                ("no-video-device", Some(v)) => {
                    test.no_video_devices = count(v, 10, format!("no-video-device takes 1 to 10, got {v:?}"))?
                }
                ("monitor-gone-at", Some(v)) => test.monitor_gone_at_ms = Some(ms(v, key)?),
                _ => return Err(format!("unknown synthetic screen option {part:?}")),
            }
        }
        Ok(test)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecordOptions {
    pub meeting: PathBuf,
    pub mode: Mode,
    pub resume: bool,
    /// `--monitor`: record this monitor or exit 1.
    pub monitor: Option<String>,
    /// `--exclude-pid`: leave the windows of these processes out of the recording. macOS only; Windows
    /// leaves Rukoo out through Rukoo's own content protection.
    pub exclude_pids: Vec<u32>,
    pub test: Option<TestSpec>,
}

// `record`'s options are much larger than the other commands' arguments, which is fine for a command line
// that is parsed once.
#[allow(clippy::large_enum_variant)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Cmd {
    Record(RecordOptions),
    Finalize { meeting: PathBuf, reason: String },
    Probe,
    Inspect(PathBuf),
}

/// Parses a command line without the program name. `--test` needs `dev_mode`.
pub fn parse(args: &[String], dev_mode: bool) -> Result<Cmd, ExitError> {
    let Some((command, rest)) = args.split_first() else { return Err(ExitError::usage(USAGE)) };
    match command.as_str() {
        "record" => parse_record(rest, dev_mode).map(Cmd::Record),
        "finalize" => parse_finalize(rest),
        "probe" if rest.is_empty() => Ok(Cmd::Probe),
        "inspect" if rest.len() == 1 => Ok(Cmd::Inspect(PathBuf::from(&rest[0]))),
        _ => Err(ExitError::usage(USAGE)),
    }
}

fn required<T>(value: Option<T>, flag: &str) -> Result<T, ExitError> {
    value.ok_or_else(|| ExitError::usage(format!("{flag} is required\n{USAGE}")))
}

fn unknown(arg: &str) -> ExitError {
    ExitError::usage(format!("unknown argument {arg:?}\n{USAGE}"))
}

fn parse_record(args: &[String], dev_mode: bool) -> Result<RecordOptions, ExitError> {
    let (mut meeting, mut mode, mut resume, mut monitor, mut test) = (None, None, false, None, None);
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut exclude_pids: Vec<u32> = Vec::new();
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let mut value = || args.next().ok_or_else(|| ExitError::usage(format!("{arg} needs a value\n{USAGE}")));
        match arg.as_str() {
            "--meeting" => meeting = Some(PathBuf::from(value()?)),
            "--mode" => {
                let v = value()?;
                let error = || ExitError::usage(format!("--mode takes off, frames or video, got {v:?}"));
                mode = Some(Mode::parse(v).ok_or_else(error)?);
            }
            "--resume" => resume = true,
            #[cfg(target_os = "macos")]
            "--exclude-pid" => {
                let v = value()?;
                let pid = v.parse::<u32>().ok().filter(|&pid| pid != 0).ok_or_else(|| {
                    ExitError::usage(format!("--exclude-pid takes a process id of 1 or more, got {v:?}"))
                })?;
                if !exclude_pids.contains(&pid) {
                    exclude_pids.push(pid);
                }
            }
            "--monitor" => {
                let v = value()?;
                if v.is_empty() || v.chars().count() > 64 {
                    return Err(ExitError::usage("--monitor takes a monitor id of 1 to 64 characters"));
                }
                monitor = Some(v.clone());
            }
            "--test" => {
                let v = value()?;
                if !dev_mode {
                    return Err(ExitError::usage(
                        "--test works only in a development copy, with RUKOO_VOICE_DATA_DIR set",
                    ));
                }
                test = Some(TestSpec::parse(v).map_err(ExitError::usage)?);
            }
            _ => return Err(unknown(arg)),
        }
    }
    let (meeting, mode) = (required(meeting, "--meeting")?, required(mode, "--mode")?);
    Ok(RecordOptions { meeting, mode, resume, monitor, exclude_pids, test })
}

fn parse_finalize(args: &[String]) -> Result<Cmd, ExitError> {
    let (mut meeting, mut reason) = (None, "interrupted".to_string());
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--meeting" => meeting = args.next().map(PathBuf::from),
            "--reason" => {
                reason = args.next().cloned().ok_or_else(|| ExitError::usage("--reason needs a value"))?;
                if !["interrupted", "failed"].contains(&reason.as_str()) {
                    return Err(ExitError::usage(format!("unknown reason {reason:?}; use interrupted or failed")));
                }
            }
            _ => return Err(unknown(arg)),
        }
    }
    Ok(Cmd::Finalize { meeting: required(meeting, "--meeting")?, reason })
}
