//! The command line (`USAGE`). `--fake-engine`, `--self-test` and `--dev-hooks` are development tools and
//! only run when `RUKOO_VOICE_DATA_DIR` is set. Windows starts Voice at login without arguments.

use std::ffi::OsString;
use std::path::PathBuf;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Args {
    /// Run the windows against [`crate::fake::FakeEngine`] with this scenario instead of the engine.
    pub fake_engine: Option<String>,
    /// Exercise the windows once and write a report and captures of the app's own windows here.
    pub self_test: Option<PathBuf>,
    /// The only way a development copy imports Ownkey's settings: from a copy of its config.json.
    pub import_ownkey: Option<PathBuf>,
    /// Take requests from a script in this folder ([`crate::devhook`]).
    pub dev_hooks: Option<PathBuf>,
}

impl Args {
    /// Whether any development flag is set.
    pub fn dev_flag(&self) -> bool {
        self.fake_engine.is_some() || self.self_test.is_some() || self.dev_hooks.is_some()
    }
}

pub const USAGE: &str = "Usage: rukoo-voice [--fake-engine[=<scenario>]] [--self-test <folder>] [--dev-hooks <folder>] [--import-ownkey <copy of Ownkey's config.json>]";

pub fn parse(args: impl IntoIterator<Item = OsString>) -> Result<Args, String> {
    let mut out = Args::default();
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let arg = arg.into_string().map_err(|arg| format!("Unreadable argument {arg:?}"))?;
        let (name, inline) = match arg.split_once('=') {
            Some((name, value)) => (name.to_string(), Some(value.to_string())),
            None => (arg.clone(), None),
        };
        let mut value = |what: &str| {
            let next = || args.next().and_then(|v| v.into_string().ok());
            inline.clone().or_else(next).filter(|v| !v.is_empty()).ok_or_else(|| format!("{name} needs {what}"))
        };
        match name.as_str() {
            "--fake-engine" if inline.as_deref() == Some("") => {
                return Err("--fake-engine= needs a scenario".to_string())
            }
            "--fake-engine" => out.fake_engine = Some(inline.clone().unwrap_or_else(|| "idle".to_string())),
            "--self-test" => out.self_test = Some(PathBuf::from(value("a folder")?)),
            "--dev-hooks" => out.dev_hooks = Some(PathBuf::from(value("a folder")?)),
            "--import-ownkey" => out.import_ownkey = Some(PathBuf::from(value("a path")?)),
            _ => return Err(format!("Unknown argument {arg}")),
        }
    }
    Ok(out)
}
