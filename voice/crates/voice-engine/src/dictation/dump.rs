//! Keeps a dictation that inserted nothing as a WAV, only in a debug development copy with
//! `RUKOO_VOICE_DUMP_EMPTY_DICTATION=1`. Privacy: it is exactly what was said, unencrypted, never uploaded and never
//! deleted by Voice: treat it as a recording of the room and delete the folder once the miss is explained.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use voice_audio::segment_header;

/// The folder under the data folder these files go in.
pub const FOLDER: &str = "dictation-dumps";

/// Writes a 16 kHz mono WAV and returns where it went; a taken name gets a number, so a miss is never overwritten.
pub fn save(data_dir: &Path, id: u64, pcm: &[i16]) -> io::Result<PathBuf> {
    let folder = data_dir.join(FOLDER);
    fs::create_dir_all(&folder)?;
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).map(|since| since.as_millis()).unwrap_or(0);
    let mut bytes = Vec::with_capacity(segment_header(pcm.len() as u64).len() + pcm.len() * 2);
    bytes.extend_from_slice(&segment_header(pcm.len() as u64));
    bytes.extend(pcm.iter().flat_map(|sample| sample.to_le_bytes()));
    for copy in 1..=20 {
        let suffix = if copy == 1 { String::new() } else { format!("-{copy}") };
        let path = folder.join(format!("dictation-{id}-{millis}{suffix}.wav"));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => return file.write_all(&bytes).map(|()| path),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::other("every name for this dictation was taken"))
}
