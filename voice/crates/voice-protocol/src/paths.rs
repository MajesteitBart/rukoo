//! "Where the file is" in PROTOCOL.md. The functions take the platform and the environment as
//! arguments and join with that platform's separator, so every platform's fixtures run on any host.

use std::path::PathBuf;

use crate::Side;

/// The full path of the discovery file; both apps read it.
pub const BRIDGE_ENV: &str = "RUKOO_VOICE_BRIDGE";
/// Voice's data folder; only Voice reads it.
pub const DATA_DIR_ENV: &str = "RUKOO_VOICE_DATA_DIR";
/// Rukoo's profile folder; only Rukoo reads it.
pub const RUKOO_PROFILE_ENV: &str = "SEM_DATA_DIR";

/// The discovery file's name in Voice's data folder.
pub const BRIDGE_FILE: &str = "bridge.json";
/// The discovery file's name in a Rukoo profile set with `SEM_DATA_DIR`.
pub const RUKOO_PROFILE_BRIDGE_FILE: &str = "voice-bridge.json";

/// An operating system, for its default folders and path separator.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Platform {
    Windows,
    MacOs,
    Linux,
}

impl Platform {
    /// The system this program runs on. Unix systems other than macOS count as Linux.
    pub fn current() -> Platform {
        if cfg!(windows) {
            Platform::Windows
        } else if cfg!(target_os = "macos") {
            Platform::MacOs
        } else {
            Platform::Linux
        }
    }

    /// Reads Node's `process.platform` names, as the fixtures use them.
    pub fn parse(name: &str) -> Option<Platform> {
        match name {
            "win32" => Some(Platform::Windows),
            "darwin" => Some(Platform::MacOs),
            "linux" => Some(Platform::Linux),
            _ => None,
        }
    }
}

/// An environment variable; an empty value counts as unset.
fn var(env: &dyn Fn(&str) -> Option<String>, name: &str) -> Option<String> {
    env(name).filter(|value| !value.is_empty())
}

/// The path of the discovery file as `side` works it out from `env`, or `None` when the
/// environment lacks the variable the default folder needs (`LOCALAPPDATA` or `HOME`).
pub fn bridge_path(side: Side, platform: Platform, env: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    if let Some(path) = var(env, BRIDGE_ENV) {
        return Some(path);
    }
    match side {
        Side::Voice => Some(join(platform, &voice_data_dir(platform, env)?, BRIDGE_FILE)),
        Side::Rukoo => match var(env, RUKOO_PROFILE_ENV) {
            Some(profile) => Some(join(platform, &profile, RUKOO_PROFILE_BRIDGE_FILE)),
            None => Some(join(platform, &default_data_dir(platform, env)?, BRIDGE_FILE)),
        },
    }
}

/// [`bridge_path`] for the running system and its environment.
pub fn bridge_path_here(side: Side) -> Option<PathBuf> {
    // A value that isn't Unicode can't be one of these paths; it counts as unset.
    bridge_path(side, Platform::current(), &|name: &str| std::env::var(name).ok()).map(PathBuf::from)
}

/// Voice's data folder: `RUKOO_VOICE_DATA_DIR` when set, otherwise the default folder.
pub fn voice_data_dir(platform: Platform, env: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    var(env, DATA_DIR_ENV).or_else(|| default_data_dir(platform, env))
}

/// The data folder of an installed Voice, which ignores `RUKOO_VOICE_DATA_DIR`.
fn default_data_dir(platform: Platform, env: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    match platform {
        Platform::Windows => Some(join(platform, &var(env, "LOCALAPPDATA")?, "Rukoo Voice")),
        Platform::MacOs => Some(join(platform, &var(env, "HOME")?, "Library/Application Support/Rukoo Voice")),
        Platform::Linux => {
            let state = match var(env, "XDG_STATE_HOME") {
                Some(state) => state,
                None => join(platform, &var(env, "HOME")?, ".local/state"),
            };
            Some(join(platform, &state, "rukoo-voice"))
        }
    }
}

/// Joins `base` and a relative `tail` written with `/`, using the platform's separator.
fn join(platform: Platform, base: &str, tail: &str) -> String {
    let windows = platform == Platform::Windows;
    let mut path = base.to_owned();
    for part in tail.split('/') {
        if !path.ends_with(|c| c == '/' || (windows && c == '\\')) {
            path.push(if windows { '\\' } else { '/' });
        }
        path.push_str(part);
    }
    path
}
