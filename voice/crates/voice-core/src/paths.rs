//! Where Voice keeps its files, and where Ownkey keeps the files Voice reads.

use std::path::{Path, PathBuf};

/// Set and non-empty: Voice keeps everything in this folder and runs in development mode.
pub const DATA_DIR_ENV: &str = "RUKOO_VOICE_DATA_DIR";
/// Set and non-empty: the full path of the local speech worker, instead of the one next to the exe.
pub const LOCAL_EXE_ENV: &str = "RUKOO_VOICE_LOCAL_EXE";
/// Set and non-empty: the full path of the speaker label worker, instead of the one next to the exe.
pub const SPEAKERS_EXE_ENV: &str = "RUKOO_VOICE_SPEAKERS_EXE";
/// A development copy only: the NeMo-Speech.cpp runtime folder to use, unchecked.
pub const NEMO_DIR_ENV: &str = "RUKOO_VOICE_NEMO_DIR";
/// A development copy only: `cpu`, `runtime` or `model` makes speaker labels unavailable for that reason.
pub const NO_SPEAKERS_ENV: &str = "RUKOO_VOICE_TEST_NO_SPEAKERS";
#[cfg(windows)]
pub const LOCAL_EXE_NAME: &str = "rukoo-voice-local.exe";
#[cfg(not(windows))]
pub const LOCAL_EXE_NAME: &str = "rukoo-voice-local";

/// A non-empty environment variable of the running process; empty counts as unset, as PROTOCOL.md requires.
pub(crate) fn env_var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

fn join(base: &str, parts: &[&str]) -> String {
    let sep = if cfg!(windows) { '\\' } else { '/' };
    let mut path = base.trim_end_matches(['/', '\\']).to_string();
    if path.is_empty() {
        // A root such as "/" would otherwise lose its only character.
        path.push(sep);
    }
    for part in parts {
        if !path.ends_with(sep) {
            path.push(sep);
        }
        path.push_str(part);
    }
    path
}

fn home() -> Option<String> {
    let home = || env_var("HOME");
    if cfg!(windows) {
        env_var("USERPROFILE").or_else(home)
    } else {
        home()
    }
}

fn base(var: &str, parts: &[&str]) -> Option<String> {
    env_var(var).or_else(|| home().map(|home| join(&home, parts)))
}

fn local_app_data() -> Option<String> {
    base("LOCALAPPDATA", &["AppData", "Local"])
}

/// Development mode: `RUKOO_VOICE_DATA_DIR` is set. Default hotkeys become F13 and F14 (not on macOS),
/// the Ownkey import only runs on request and autostart is never registered.
pub fn dev_mode() -> bool {
    env_var(DATA_DIR_ENV).is_some()
}

/// Voice's data folder: config, bridge files, meetings, Voice's own model downloads and logs.
pub fn data_dir() -> Option<PathBuf> {
    let dir = match env_var(DATA_DIR_ENV) {
        Some(dir) => dir,
        None if cfg!(windows) => join(&local_app_data()?, &["Rukoo Voice"]),
        None if cfg!(target_os = "macos") => join(&home()?, &["Library", "Application Support", "Rukoo Voice"]),
        None => join(&base("XDG_STATE_HOME", &[".local", "state"])?, &["rukoo-voice"]),
    };
    Some(PathBuf::from(dir))
}

pub fn config_file(data_dir: &Path) -> PathBuf {
    data_dir.join("config.json")
}

/// Models Voice downloaded itself. "Remove download" only ever works in here.
pub fn models_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("models")
}

pub fn meetings_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("meetings")
}

pub fn logs_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("logs")
}

/// Ownkey's settings file. Voice only ever reads it. Ownkey never ran on macOS.
pub fn ownkey_config() -> Option<PathBuf> {
    let path = if cfg!(windows) {
        join(&base("APPDATA", &[])?, &["Ownkey", "config.json"])
    } else if cfg!(target_os = "macos") {
        return None;
    } else {
        join(&base("XDG_CONFIG_HOME", &[".config"])?, &["ownkey", "config.json"])
    };
    Some(PathBuf::from(path))
}

/// Ownkey's model folder. Voice uses the models in it and never writes, moves or deletes anything there.
pub fn ownkey_models() -> Option<PathBuf> {
    let path = if cfg!(windows) {
        join(&local_app_data()?, &["Ownkey", "models"])
    } else if cfg!(target_os = "macos") {
        return None;
    } else {
        join(&base("XDG_CACHE_HOME", &[".cache"])?, &["ownkey", "models"])
    };
    Some(PathBuf::from(path))
}

/// The NeMo-Speech.cpp runtime inside the installed Ownkey, which only ever shipped speaker labels for
/// Windows. Voice loads it read only, and only when its DLLs match Ownkey's known build.
pub fn ownkey_nemo_runtime() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    Some(PathBuf::from(join(&local_app_data()?, &["Programs", "Ownkey", "backend", "_internal", "nemo_speech"])))
}

fn worker_exe(env: &str, name: &str) -> Option<PathBuf> {
    if let Some(path) = env_var(env) {
        return Some(PathBuf::from(path));
    }
    Some(std::env::current_exe().ok()?.parent()?.join(name))
}

/// The local speech worker: `RUKOO_VOICE_LOCAL_EXE`, otherwise `rukoo-voice-local` next to the running exe.
pub fn local_worker_exe() -> Option<PathBuf> {
    worker_exe(LOCAL_EXE_ENV, LOCAL_EXE_NAME)
}

/// The speaker label worker: `RUKOO_VOICE_SPEAKERS_EXE`, otherwise `rukoo-voice-speakers` next to the exe.
pub fn speakers_worker_exe() -> Option<PathBuf> {
    worker_exe(SPEAKERS_EXE_ENV, crate::speakers::SPEAKERS_EXE_NAME)
}
