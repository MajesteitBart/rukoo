//! Downloading a pinned model into Voice's own `models/` (`local_models.py:198-337`). An archive
//! model (Orukeet) goes to a temporary folder next to the install folder, is checked against its
//! pinned size and SHA-256, and is extracted strictly: every entry one of the pinned files, one
//! level under the archive's root folder, at its pinned size. A file model (Nemotron) streams each
//! pinned file from its own URL, checking size and SHA-256. Either way one rename swaps it in.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};

use super::registry::{
    files_present, hex, is_link, validate, Archive, Located, Location, ModelError, ModelErrorKind, ModelRegistry,
    ModelSpec, BLOCK,
};
use crate::fsutil;

/// Headroom on top of the archive and the extracted files, as Ownkey asks for.
const SPARE_BYTES: u64 = 64 << 20;
const NETWORK_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum Stage {
    Downloading,
    Verifying,
    Extracting,
    Installed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub stage: Stage,
    pub done: u64,
    pub total: Option<u64>,
}

/// Install folders with a download running in this process; a second one into the same folder
/// is refused.
static RUNNING: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

struct RunningGuard(PathBuf);

impl Drop for RunningGuard {
    fn drop(&mut self) {
        if let Ok(mut running) = RUNNING.lock() {
            running.retain(|dir| dir != &self.0);
        }
    }
}

fn archive_error(message: impl Into<String>) -> ModelError {
    ModelError::new(ModelErrorKind::Archive, message)
}

fn refused(message: &str) -> ModelError {
    ModelError::new(ModelErrorKind::Refused, message)
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), ModelError> {
    if cancel.load(Ordering::Relaxed) {
        return Err(ModelError::cancelled());
    }
    Ok(())
}

/// Refuses an install folder that is a link, or that holds anything besides the pinned files.
fn check_replaceable(spec: &ModelSpec, dir: &Path) -> Result<(), ModelError> {
    if is_link(dir) {
        return Err(refused("Choose a model folder without a symbolic link or junction."));
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let regular = entry.file_type().is_ok_and(|kind| kind.is_file());
        if !regular || !spec.files.iter().any(|file| file.name == name) {
            return Err(refused("This folder contains other files. Choose an empty folder for the download."));
        }
    }
    Ok(())
}

pub(crate) fn download(
    registry: &ModelRegistry,
    spec: &ModelSpec,
    progress: &mut dyn FnMut(Progress),
    cancel: &AtomicBool,
) -> Result<Located, ModelError> {
    // An archive, or every pinned file with its own URL.
    let archive = spec.archive.as_ref();
    if archive.is_none() && (spec.files.is_empty() || spec.files.iter().any(|f| f.url.is_none())) {
        let message = format!("Downloading {} isn't available in this version of Voice.", spec.label);
        return Err(ModelError::new(ModelErrorKind::Refused, message));
    }
    let install = registry.own_dir(spec);
    {
        let mut running = RUNNING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if running.contains(&install) {
            return Err(ModelError::new(ModelErrorKind::Busy, "This model is already downloading."));
        }
        running.push(install.clone());
    }
    let _guard = RunningGuard(install.clone());
    if files_present(spec, &install) {
        // Never replace a potentially loaded model, even if its hash is bad.
        return Err(refused("The model is already downloaded. Switch away and remove it before downloading again."));
    }
    check_replaceable(spec, &install)?;
    let parent = install.parent().map(Path::to_path_buf).unwrap_or_else(|| registry.own_root());
    fs::create_dir_all(&parent).map_err(ModelError::io)?;
    let needed = archive.map_or(0, |archive| archive.size) + spec.extracted_size() + SPARE_BYTES;
    if super::disk::free_space(&parent).is_some_and(|free| free < needed) {
        let what = if archive.is_some() { "the download and extraction" } else { "the download" };
        return Err(ModelError::new(
            ModelErrorKind::Disk,
            format!("Not enough disk space. Free at least {:.1} GB for {what}.", needed as f64 / 1e9),
        ));
    }
    let temp = parent.join(fsutil::unique_name(".download-", ""));
    fs::create_dir(&temp).map_err(ModelError::io)?;
    let result = install_into(spec, archive, &install, &temp, progress, cancel);
    // Only a folder inside Voice's own model folder goes, and never through a link.
    let root = registry.own_root();
    if temp.starts_with(&root) && temp != root && !is_link(&temp) {
        let _ = fs::remove_dir_all(&temp);
    }
    result?;
    progress(Progress { stage: Stage::Installed, done: spec.extracted_size(), total: Some(spec.extracted_size()) });
    Ok(Located { dir: install, location: Location::Voice })
}

/// Fills `temp/staging` from the archive, or file by file with each checked while it streams in,
/// then swaps it in for `install`, putting the old folder back if the rename fails.
fn install_into(
    spec: &ModelSpec,
    archive: Option<&Archive>,
    install: &Path,
    temp: &Path,
    progress: &mut dyn FnMut(Progress),
    cancel: &AtomicBool,
) -> Result<(), ModelError> {
    let staging = temp.join("staging");
    if let Some(archive) = archive {
        let archive_path = temp.join("model.tar.bz2");
        let pin = Pin { url: &archive.url, size: archive.size, sha256: &archive.sha256, file: None };
        fetch(&pin, &archive_path, (0, archive.size), progress, cancel)?;
        fs::create_dir(&staging).map_err(ModelError::io)?;
        let input = File::open(&archive_path).map_err(ModelError::io)?;
        extract(spec, &archive.root, input, &staging, progress, cancel)?;
        validate(spec, &staging, cancel)?;
    } else {
        fs::create_dir(&staging).map_err(ModelError::io)?;
        let total = spec.extracted_size();
        let mut before = 0;
        for file in &spec.files {
            let url = file.url.as_deref().unwrap_or_default();
            let pin = Pin { url, size: file.size, sha256: &file.sha256, file: Some(&file.name) };
            fetch(&pin, &staging.join(&file.name), (before, total), progress, cancel)?;
            before += file.size;
        }
    }
    check_replaceable(spec, install)?;
    let previous = temp.join("previous");
    let had_previous = install.exists();
    if had_previous {
        fs::rename(install, &previous).map_err(ModelError::io)?;
    }
    if let Err(error) = fs::rename(&staging, install) {
        if had_previous {
            let _ = fs::rename(&previous, install);
        }
        return Err(ModelError::io(error));
    }
    Ok(())
}

/// One download and what it must be. `file` is the model file's name in file mode.
struct Pin<'a> {
    url: &'a str,
    size: u64,
    sha256: &'a str,
    file: Option<&'a str>,
}

impl Pin<'_> {
    fn too_big(&self) -> ModelError {
        archive_error(match self.file {
            None => "Model archive exceeds its pinned size.".to_string(),
            Some(name) => format!("Model file exceeds its pinned size: {name}."),
        })
    }

    fn mismatch(&self) -> ModelError {
        archive_error(match self.file {
            None => "Model archive checksum does not match. Try downloading again.".to_string(),
            Some(name) => format!("Model file checksum does not match: {name}. Try downloading again."),
        })
    }
}

/// Downloads one pinned file to `path`. `(before, total)` places it in the whole download for
/// progress: bytes of earlier files, and the size of all of them.
fn fetch(
    pin: &Pin,
    path: &Path,
    (before, total): (u64, u64),
    progress: &mut dyn FnMut(Progress),
    cancel: &AtomicBool,
) -> Result<(), ModelError> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_connect(Some(NETWORK_TIMEOUT))
        .timeout_per_read(Some(NETWORK_TIMEOUT))
        .user_agent(format!("rukoo-voice/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .into();
    let download_error =
        |detail: String| ModelError::new(ModelErrorKind::Download, format!("Couldn't download the model: {detail}"));
    let mut response = agent.get(pin.url).call().map_err(|error| download_error(error.to_string()))?;
    if !response.status().is_success() {
        return Err(download_error(format!("the server answered {}.", response.status())));
    }
    let mut body = response.body_mut().with_config().limit(pin.size + 1).reader();
    let mut output = fsutil::create_new(path).map_err(ModelError::io)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; BLOCK];
    let mut done = 0u64;
    progress(Progress { stage: Stage::Downloading, done: before, total: Some(total) });
    loop {
        check_cancel(cancel)?;
        let read = match body.read(&mut buffer) {
            Ok(read) => read,
            // The reader refuses to read past its limit: the server sent too much.
            Err(_) if done >= pin.size => return Err(pin.too_big()),
            Err(error) => return Err(download_error(error.to_string())),
        };
        if read == 0 {
            break;
        }
        done += read as u64;
        if done > pin.size {
            return Err(pin.too_big());
        }
        hasher.update(&buffer[..read]);
        output.write_all(&buffer[..read]).map_err(ModelError::io)?;
        progress(Progress { stage: Stage::Downloading, done: before + done, total: Some(total) });
    }
    output.sync_all().map_err(ModelError::io)?;
    progress(Progress { stage: Stage::Verifying, done: 0, total: None });
    if done != pin.size || !hex(&hasher.finalize()).eq_ignore_ascii_case(pin.sha256) {
        return Err(pin.mismatch());
    }
    Ok(())
}

/// Extracts a `.tar.bz2` model archive into `staging` with Ownkey's safety rules
/// (`local_models.py:257-288`).
pub fn extract(
    spec: &ModelSpec,
    root: &str,
    archive: impl Read,
    staging: &Path,
    progress: &mut dyn FnMut(Progress),
    cancel: &AtomicBool,
) -> Result<(), ModelError> {
    let unreadable = || archive_error("The model archive can't be read.");
    let unexpected = || archive_error("Unexpected entry in model archive.");
    let mut tar = tar::Archive::new(bzip2::read::BzDecoder::new(BufReader::new(archive)));
    let total = spec.extracted_size();
    let mut done = 0u64;
    let mut seen = HashSet::new();
    for entry in tar.entries().map_err(|_| unreadable())? {
        check_cancel(cancel)?;
        let mut entry = entry.map_err(|_| unreadable())?;
        let name = String::from_utf8(entry.path_bytes().into_owned()).map_err(|_| unexpected())?;
        // Reject absolute paths, drive letters, backslashes and parent references outright.
        if name.contains('\\')
            || name.contains(':')
            || name.starts_with('/')
            || name.split('/').any(|part| part == "..")
        {
            return Err(archive_error("Unsafe path in model archive."));
        }
        let name = name.trim_end_matches('/');
        let kind = entry.header().entry_type();
        if kind.is_dir() && name == root {
            continue;
        }
        // Links, devices and anything else that isn't a plain file are refused.
        let parts: Vec<&str> = name.split('/').collect();
        if !kind.is_file() || parts.len() != 2 || parts[0] != root {
            return Err(unexpected());
        }
        let file_name = parts[1];
        let size = entry.header().size().unwrap_or(u64::MAX);
        match spec.files.iter().find(|file| file.name == file_name) {
            Some(file) if file.size == size && !seen.contains(file_name) => {}
            _ => return Err(archive_error(format!("Unexpected model file: {file_name}"))),
        }
        seen.insert(file_name.to_string());
        let mut output = fsutil::create_new(&staging.join(file_name)).map_err(ModelError::io)?;
        let mut buffer = vec![0u8; BLOCK];
        // Copy in blocks so cancel and progress also work inside the 653 MB encoder file.
        loop {
            check_cancel(cancel)?;
            let read = entry.read(&mut buffer).map_err(|_| unreadable())?;
            if read == 0 {
                break;
            }
            output.write_all(&buffer[..read]).map_err(ModelError::io)?;
            done += read as u64;
            progress(Progress { stage: Stage::Extracting, done, total: Some(total) });
        }
        output.sync_all().map_err(ModelError::io)?;
    }
    if seen.len() != spec.files.len() {
        return Err(archive_error("The model archive is incomplete."));
    }
    Ok(())
}
