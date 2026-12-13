//! Restore and fetching back (spec 2.11). Every path and meeting id from a decrypted manifest or index is checked
//! before anything is written: AEAD stops the storage provider, but any holder of the key, such as a buggy older
//! Voice, could otherwise write outside `<meetings>/<id>/`.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Write;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, PoisonError};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use voice_meetings::MeetingFile;
use voice_protocol::MeetingId;
use voice_recorder::timeline::{self, samples_to_ms, Line};

use crate::format::{cipher_len, Header, Sealer, CHUNK, HEADER_LEN, TAG};
use crate::keys::MasterKey;
use crate::manifest::{is_meeting_path, is_segment_file, merge_indexes, Index, Manifest, ManifestFile};
use crate::names::{self, hex};
use crate::pull::{finish_install, write_marker, TEXT, UPDATE_PREFIX};
use crate::queue::{Import, MEDIA_KINDS};
use crate::s3::Bucket;
use crate::sync::RemoteMeeting;
use crate::worker::{background_thread, local, panic_text, Binding, Remote, Shared};
use crate::{SyncError, SyncErrorKind};

/// What a refused manifest or index says (2.11).
pub const BAD_MANIFEST: &str = "The bucket holds a manifest Voice can't use.";
pub const NO_ROOM: &str = "Not enough free disk space.";
/// Fetches read this many encrypted chunks per request: 8 MiB of plaintext.
const CHUNKS_PER_GET: u64 = 128;
const RESTORE_PREFIX: &str = ".restore-";
const QUEUE_WAIT: Duration = Duration::from_secs(30);

/// A timeline (voice/RECORDING.md) from the manifest's audio, for a meeting whose computer was lost mid-recording.
fn synthesize_timeline(created_at: u64, files: &[ManifestFile]) -> String {
    let mut segments: Vec<(u64, String, u64, String, u64)> = files
        .iter()
        .filter(|f| f.kind == "audio" && is_meeting_path(&f.path))
        .filter_map(|f| {
            let track =
                f.track.clone().or_else(|| f.path.strip_prefix("audio/")?.split('/').next().map(str::to_owned))?;
            let seq = f.seq.or_else(|| f.path.rsplit('/').next()?.strip_suffix(".wav")?.parse().ok())?;
            is_segment_file(&track, seq, &f.path).then_some(())?;
            Some((f.t?, track, seq, f.path.clone(), f.samples?))
        })
        .collect();
    segments.sort_by(|a, b| (a.0, &a.1, a.2).cmp(&(b.0, &b.1, b.2)));
    let mut lines = vec![Line::Session {
        t: 0,
        wall: created_at,
        boot: None,
        session: 1,
        pid: 0,
        resumed: false,
        version: timeline::FORMAT_VERSION,
        recorder: "restored".to_owned(),
    }];
    let mut end = 0;
    for (t, track, seq, file, samples) in segments {
        let segment_end = t + samples_to_ms(samples);
        end = end.max(segment_end);
        lines.push(Line::Segment { t, track: track.clone(), seq, file });
        lines.push(Line::SegmentEnd { t: segment_end, track, seq, samples });
    }
    lines.push(Line::Stop { t: end, wall: created_at + end, reason: "interrupted".to_owned() });
    lines.iter().filter_map(|line| serde_json::to_string(line).ok()).map(|json| json + "\n").collect()
}

/// GETs a whole `RKV1` object and opens it.
pub(crate) fn open_object(bucket: &Bucket, key: &MasterKey, object: &str) -> Result<Vec<u8>, SyncError> {
    let bytes = bucket.get(object, None)?;
    let (header, sealer) = open_header(key, object, &bytes)?;
    if bytes.len() as u64 != cipher_len(header.plain_len()) {
        return Err(crypto("An object in the bucket has the wrong length."));
    }
    crate::format::open_chunks(&header, &sealer, &bytes)
}

fn open_header(key: &MasterKey, object: &str, bytes: &[u8]) -> Result<(Header, Sealer), SyncError> {
    if (bytes.len() as u64) < HEADER_LEN {
        return Err(crypto("An object in the bucket is too short."));
    }
    let header = Header::parse(&bytes[..to_usize(HEADER_LEN)])?;
    if header.kid_hex() != key.kid() {
        return Err(SyncError::new(
            SyncErrorKind::Key,
            "This file in the bucket was saved with another encryption key.",
        ));
    }
    let sealer = Sealer::open(key, object, &header)?;
    Ok((header, sealer))
}

/// Fetches an object in 8 MiB ranges, decrypting into `<dest>.restore`, checks it and renames it into place. `check`
/// runs before the first request and each chunk.
pub(crate) fn fetch_to_file(
    bucket: &Bucket,
    key: &MasterKey,
    object: &str,
    size: u64,
    sha256: &str,
    dest: &Path,
    check: &dyn Fn() -> Result<(), SyncError>,
) -> Result<(), SyncError> {
    let total = cipher_len(size);
    let span = CHUNKS_PER_GET * (CHUNK + TAG);
    check()?;
    let first = bucket.get(object, Some((0, (HEADER_LEN + span).min(total) - 1)))?;
    let (header, sealer) = open_header(key, object, &first)?;
    if header.plain_len() != size {
        return Err(crypto("A file in the bucket has another size than its manifest says."));
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| local("Voice can't make a folder", &e))?;
    }
    let mut part = dest.as_os_str().to_owned();
    part.push(".restore");
    let part = PathBuf::from(part);
    let write_error = |e: std::io::Error| local("Voice can't write a fetched file", &e);
    let result = (|| {
        let mut out = File::create(&part).map_err(write_error)?;
        let mut hasher = Sha256::new();
        let mut buffer = first;
        let mut buffer_from = 0u64;
        for i in 0..crate::format::chunk_count(size) {
            check()?;
            let from = HEADER_LEN + i * (CHUNK + TAG);
            let to = (from + CHUNK + TAG).min(total);
            if to > buffer_from + buffer.len() as u64 {
                buffer = bucket.get(object, Some((from, (from + span).min(total) - 1)))?;
                buffer_from = from;
                if (buffer.len() as u64) < to - from {
                    return Err(crypto("A file in the bucket is shorter than its header says."));
                }
            }
            let at = to_usize(from - buffer_from);
            let plain = sealer.open_chunk(&header, i, &buffer[at..at + to_usize(to - from)])?;
            hasher.update(&plain);
            out.write_all(&plain).map_err(write_error)?;
        }
        out.sync_all().map_err(write_error)?;
        drop(out);
        if hex(&hasher.finalize()) != sha256 {
            return Err(crypto("A file from the bucket doesn't match its manifest."));
        }
        fs::rename(&part, dest).map_err(|e| local("Voice can't put a fetched file in place", &e))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&part);
    }
    result
}

/// `ensure_local` (2.11). A text file on disk stays whatever its size: it may be newer than its upload, or open.
pub(crate) fn ensure_local(
    shared: &Shared,
    meeting: &str,
    paths: &[String],
    cancel: &AtomicBool,
) -> Result<(), SyncError> {
    if MeetingId::parse(meeting).is_none() {
        return Err(SyncError::new(SyncErrorKind::NotInBucket, "That isn't a meeting id."));
    }
    let dir = shared.meeting_dir(meeting);
    let mut remote: Option<(Remote, Binding)> = None;
    for path in paths {
        if !is_meeting_path(path) {
            return Err(SyncError::new(SyncErrorKind::NotInBucket, "That isn't a file sync keeps."));
        }
        let dest = dir.join(path);
        let _claim = Claim::take(shared, &dest, cancel)?;
        let now = shared.now();
        let row = shared.queue.in_bucket(meeting, path)?;
        let on_disk = fs::metadata(&dest).is_ok_and(|meta| {
            meta.is_file() && (!is_media_path(path) || row.as_ref().is_none_or(|r| r.size == meta.len()))
        });
        if on_disk {
            shared.queue.touch_restored(meeting, path, now)?;
            continue;
        }
        if shared.cfg().is_none() {
            return Err(SyncError::new(SyncErrorKind::Off, "Bucket sync is off."));
        }
        let row = row.ok_or_else(|| SyncError::new(SyncErrorKind::NotInBucket, "That file isn't in the bucket."))?;
        not_cancelled(cancel)?;
        if !(shared.opts.reserve)(row.size) {
            return Err(SyncError::new(SyncErrorKind::Local, NO_ROOM));
        }
        if remote.is_none() {
            remote = Some(shared.remote()?);
        }
        let (r, binding) = remote.as_ref().expect("just connected");
        // Held from retention while it comes back, not only once it is in place (2.10).
        shared.queue.restored(meeting, path, now)?;
        // Only while sync stays on for this bucket and key (D10).
        let check = || not_cancelled(cancel).and_then(|()| shared.still(binding));
        fetch_to_file(&r.bucket, &r.key, &row.object, row.size, &row.sha256, &dest, &check)?;
        shared.queue.restored(meeting, path, shared.now())?;
    }
    Ok(())
}

/// Audio, frames and video never change once they went up: one on disk with another size than its row is damaged.
pub(crate) fn is_media_path(path: &str) -> bool {
    ["audio/", "screen/frames/", "screen/video/"].iter().any(|dir| path.starts_with(dir))
}

fn not_cancelled(cancel: &AtomicBool) -> Result<(), SyncError> {
    if cancel.load(Ordering::Relaxed) {
        return Err(SyncError::new(SyncErrorKind::Local, "Cancelled."));
    }
    Ok(())
}

/// One fetch of a file at a time: two writing one `<file>.restore` would interleave. The cache limit takes it too.
pub(crate) struct Claim<'a> {
    shared: &'a Shared,
    path: PathBuf,
}

impl<'a> Claim<'a> {
    fn take(shared: &'a Shared, path: &Path, cancel: &AtomicBool) -> Result<Claim<'a>, SyncError> {
        let mut fetching = shared.fetching.lock().unwrap_or_else(PoisonError::into_inner);
        while fetching.contains(path) {
            not_cancelled(cancel)?;
            let wait = shared.fetched.wait_timeout(fetching, Duration::from_millis(200));
            fetching = wait.unwrap_or_else(PoisonError::into_inner).0;
        }
        fetching.insert(path.to_owned());
        Ok(Claim { shared, path: path.to_owned() })
    }

    pub(crate) fn try_take(shared: &'a Shared, path: &Path) -> Option<Claim<'a>> {
        let mut fetching = shared.fetching.lock().unwrap_or_else(PoisonError::into_inner);
        fetching.insert(path.to_owned()).then(|| Claim { shared, path: path.to_owned() })
    }
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        self.shared.fetching.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.path);
        self.shared.fetched.notify_all();
    }
}

/// Removes the folders of restores a hard kill cut off and of pulls that replaced nothing; a started replacement goes
/// on. Runs before the worker starts and the engine follows any meeting.
pub(crate) fn clear_partial(meetings: &Path) {
    let Ok(entries) = fs::read_dir(meetings) else { return };
    for entry in entries.filter_map(Result::ok) {
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|_| entry.path().is_dir()) else { continue };
        if let Some(id) = name.strip_prefix(UPDATE_PREFIX).filter(|id| MeetingId::parse(id).is_some()) {
            match finish_install(meetings, id) {
                // The folder stays until a pull noted the version (crate::pull).
                Ok(true) => log::info!("sync: finished putting a meeting's newer text in place"),
                Ok(false) => {
                    if let Err(e) = fs::remove_dir_all(entry.path()) {
                        log::warn!("sync: can't remove an unfinished pull: {e}");
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
                    // Not all of it is staged or in place: the text here is this computer's own.
                    log::warn!("sync: a meeting's newer text didn't all arrive; its text here goes up");
                    let _ = fs::remove_dir_all(entry.path());
                }
                Err(e) => log::warn!("sync: can't finish putting newer meeting text in place: {e}"),
            }
        } else if name.strip_prefix(RESTORE_PREFIX).is_some_and(|id| MeetingId::parse(id).is_some()) {
            if let Err(e) = fs::remove_dir_all(entry.path()) {
                log::warn!("sync: can't remove an unfinished restore: {e}");
            }
        }
    }
}

/// Every index under `rkv1/<kid>/index/`, one per data folder; an unreadable one is left out.
pub(crate) fn read_indexes(
    remote: &Remote,
    check: &dyn Fn() -> Result<(), SyncError>,
) -> Result<Vec<Index>, SyncError> {
    let listing = remote.bucket.list_checked(&names::index_prefix(&remote.kid), None, check)?;
    let mut indexes = Vec::new();
    for (object, _) in &listing.keys {
        check()?;
        let bytes = match open_object(&remote.bucket, &remote.key, object) {
            Err(e) if e.kind == SyncErrorKind::NotFound => continue,
            opened => opened?,
        };
        match serde_json::from_slice::<Index>(&bytes) {
            Ok(index) => indexes.push(index),
            Err(_) => log::warn!("sync: an index in the bucket is unreadable"),
        }
    }
    Ok(indexes)
}

/// The bucket's meetings that aren't on this computer, newest first, deleted ones and ids that don't parse left out.
pub(crate) fn list_remote(
    shared: &Shared,
    remote: &Remote,
    check: &dyn Fn() -> Result<(), SyncError>,
) -> Result<Vec<RemoteMeeting>, SyncError> {
    let indexes = read_indexes(remote, check)?;
    let mut local: HashSet<String> = crate::worker::meeting_dirs(&shared.opts.meetings_dir)
        .into_iter()
        .map(|d| d.id().as_str().to_owned())
        .collect();
    // An offline deletion may not have reached the bucket index yet.
    local.extend(shared.queue.meetings()?.into_iter().filter(|m| m.phase == "forgotten").map(|m| m.id));
    Ok(merge_indexes(indexes)
        .into_iter()
        .filter(|e| !e.deleted && MeetingId::parse(&e.id).is_some() && !local.contains(&e.id))
        .map(|e| RemoteMeeting { id: e.id, title: e.title, started_at: e.created_at, duration_ms: e.duration_ms })
        .collect())
}

pub(crate) fn spawn_restore(
    shared: Arc<Shared>,
    ids: Vec<String>,
    on_restored: Box<dyn Fn(&str) + Send>,
) -> Result<(), SyncError> {
    if shared.cfg().is_none() {
        return Err(SyncError::new(SyncErrorKind::Off, "Bucket sync is off."));
    }
    let mut st = shared.lock();
    if st.restoring {
        return Err(SyncError::new(SyncErrorKind::Local, "A restore is running already."));
    }
    st.restoring = true;
    st.restore.state = "restoring";
    st.restore.done = 0;
    st.restore.total = u32::try_from(ids.len()).unwrap_or(u32::MAX);
    st.restore.error = None;
    drop(st);
    shared.changed();
    let worker = shared.clone();
    let spawned = std::thread::Builder::new().name("sync-restore".into()).spawn(move || {
        background_thread();
        let shared = worker;
        let restored = catch_unwind(AssertUnwindSafe(|| restore_all(&shared, ids, on_restored.as_ref())));
        let result = restored.unwrap_or_else(|panic| {
            log::error!("sync restore panicked: {}", panic_text(&panic));
            Err(SyncError::new(SyncErrorKind::Local, "Restoring stopped unexpectedly."))
        });
        let mut st = shared.lock();
        st.restoring = false;
        match result {
            Ok(()) => {
                st.restore.state = "done";
                st.restore.available = st.restore.available.saturating_sub(st.restore.done);
            }
            Err(e) => {
                log::warn!("sync: restore stopped: {e}");
                st.restore.state = "failed";
                st.restore.error = Some(e.message);
            }
        }
        drop(st);
        shared.changed();
        shared.poke();
    });
    if let Err(e) = spawned {
        let mut st = shared.lock();
        st.restoring = false;
        st.restore.state = "failed";
        st.restore.error = Some("Voice can't start restoring.".into());
        drop(st);
        shared.changed();
        return Err(local("Voice can't start restoring", &e));
    }
    Ok(())
}

fn restore_all(shared: &Shared, mut ids: Vec<String>, on_restored: &(dyn Fn(&str) + Send)) -> Result<(), SyncError> {
    let (remote, binding) = shared.remote()?;
    if ids.is_empty() {
        ids = list_remote(shared, &remote, &|| shared.still(&binding))?.into_iter().map(|m| m.id).collect();
        shared.lock().restore.total = u32::try_from(ids.len()).unwrap_or(u32::MAX);
        shared.changed();
    }
    for id in ids {
        shared.still(&binding)?;
        if restore_one(shared, &remote, &binding, &id)? {
            on_restored(&id);
        }
        shared.lock().restore.done += 1;
        shared.changed();
    }
    Ok(())
}

/// One meeting (2.11 steps 1 to 5), read with `binding`. False when it is on this computer already.
pub(crate) fn restore_one(shared: &Shared, remote: &Remote, binding: &Binding, id: &str) -> Result<bool, SyncError> {
    if MeetingId::parse(id).is_none() {
        return Err(crypto(BAD_MANIFEST));
    }
    let meetings = &shared.opts.meetings_dir;
    let target = meetings.join(id);
    let _one = shared.restoring_one.lock().unwrap_or_else(PoisonError::into_inner);
    if target.join(voice_meetings::MEETING_FILE).is_file() {
        return Ok(false);
    }
    let mhash = names::meeting_hash(&remote.name_key, id);
    let object = names::manifest_object(&remote.kid, &mhash);
    let bytes = open_object(&remote.bucket, &remote.key, &object).map_err(|e| match e.kind {
        SyncErrorKind::NotFound => SyncError::new(SyncErrorKind::NotInBucket, "That meeting isn't in the bucket."),
        _ => e,
    })?;
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|_| crypto(BAD_MANIFEST))?;
    check_manifest(&manifest, id, &remote.kid, &mhash)?;
    let tmp = meetings.join(format!("{RESTORE_PREFIX}{id}"));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(|e| local("Voice can't make a folder to restore into", &e))?;
    let manifest_id = names::sha256_hex(&bytes);
    let result = (|| -> Result<(), SyncError> {
        // Every request only while sync stays on for the bucket and key the restore started with (D10).
        let check = || shared.still(binding);
        let fetch = |file: &ManifestFile| -> Result<(), SyncError> {
            check()?;
            if !(shared.opts.reserve)(file.size) {
                return Err(SyncError::new(SyncErrorKind::Local, NO_ROOM));
            }
            let dest = tmp.join(&file.path);
            fetch_to_file(&remote.bucket, &remote.key, &file.object, file.size, &file.sha256, &dest, &check)
        };
        // Text first: what Voice shows and sends to Rukoo. The screen journal holds the frame text.
        for file in manifest.files.iter().filter(|f| TEXT.contains(&f.path.as_str())) {
            fetch(file)?;
        }
        let meeting_file = check_meeting_file(&tmp.join(voice_meetings::MEETING_FILE), id)?;
        if manifest.files.iter().any(|f| f.path == timeline::FILE_NAME) {
            check_timeline(&tmp.join(timeline::FILE_NAME))?;
        } else {
            let text = synthesize_timeline(meeting_file.created_at, &manifest.files);
            fs::write(tmp.join(timeline::FILE_NAME), text).map_err(|e| local("Voice can't write a timeline", &e))?;
        }
        // Unless the meeting is done, transcription has to finish on this computer.
        let audio: Vec<&ManifestFile> =
            manifest.files.iter().filter(|f| manifest.state != "done" && f.kind == "audio").collect();
        for file in &audio {
            fetch(file)?;
        }
        let rows = import(&manifest, &meeting_file, &mhash, shared.now(), &binding.target, &binding.kid, false);
        let media: Vec<&str> =
            audio.iter().filter(|f| MEDIA_KINDS.contains(&f.kind.as_str())).map(|f| f.path.as_str()).collect();
        // So following the meeting isn't a change to upload; noted before the worker can scan the meeting.
        let transcript = manifest.files.iter().find(|f| f.path == voice_meetings::transcript::FILE_NAME);
        if let Some(file) = transcript {
            if let Ok(digest) = crate::digest::transcript_digest(&tmp.join(&file.path)) {
                shared.queue.set_transcript_digest(id, &file.sha256, &digest)?;
            }
        }
        shared.queue.set_manifest_id(id, &manifest_id)?;
        // In place together with the meeting: Rukoo hears of it once the engine followed it.
        write_marker(&tmp).map_err(|e| local("Voice can't mark a restored meeting", &e))?;
        // Under `busy`, only while the binding holds and the queue describes the bucket read from: rows imported
        // before the worker started the queue for it would be dropped.
        let deadline = Instant::now() + QUEUE_WAIT;
        for attempt in 0.. {
            {
                let _busy = shared.busy();
                shared.still(binding)?;
                if shared.queue.import(&rows)? {
                    fs::rename(&tmp, &target).map_err(|e| local("Voice can't put a restored meeting in place", &e))?;
                    for path in &media {
                        shared.queue.restored(id, path, rows.now)?;
                    }
                    return Ok(());
                }
            }
            // The worker hasn't started the queue for this bucket yet.
            if Instant::now() >= deadline {
                break;
            }
            if attempt == 0 {
                shared.poke();
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Err(SyncError::new(SyncErrorKind::Local, "Sync hasn't started with this bucket yet."))
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&tmp);
    }
    result.map(|()| true)
}

/// The rows a manifest's version of a meeting becomes.
pub(crate) fn import<'a>(
    manifest: &'a Manifest,
    meeting: &'a MeetingFile,
    mhash: &'a str,
    now: u64,
    target: &'a str,
    kid: &'a str,
    update: bool,
) -> Import<'a> {
    Import {
        meeting: meeting.id.as_str(),
        mhash,
        title: &meeting.title,
        created_at: meeting.created_at,
        duration_ms: manifest.files.iter().filter_map(|f| Some(f.t? + samples_to_ms(f.samples?))).max(),
        state: &manifest.state,
        gen: manifest.gen,
        media_removed_at: manifest.media_removed_at,
        files: &manifest.files,
        now,
        target,
        kid,
        update,
    }
}

/// Refuses another meeting's id, a path outside the meeting folder's files, a file twice or an object elsewhere.
pub(crate) fn check_manifest(manifest: &Manifest, id: &str, kid: &str, mhash: &str) -> Result<(), SyncError> {
    let objects = format!("rkv1/{kid}/m/{mhash}/o/");
    let mut paths = HashSet::new();
    let files_ok = manifest.files.iter().all(|file| {
        let name = file.object.strip_prefix(&objects);
        let name_ok = name.is_some_and(|f| f.len() == 32 && f.bytes().all(|b| b.is_ascii_hexdigit()));
        is_meeting_path(&file.path) && name_ok && paths.insert(file.path.as_str())
    });
    let id_ok = manifest.meeting == id && MeetingId::parse(&manifest.meeting).is_some();
    if !id_ok || !files_ok || !paths.contains(voice_meetings::MEETING_FILE) {
        return Err(crypto(BAD_MANIFEST));
    }
    Ok(())
}

/// The segment lines of a restored timeline name the files that links and transcription read: each must be its own.
pub(crate) fn check_timeline(path: &Path) -> Result<(), SyncError> {
    let lines = timeline::read(path).map_err(|e| local("Voice can't read a restored timeline", &e))?;
    if lines
        .iter()
        .any(|line| matches!(line, Line::Segment { track, seq, file, .. } if !is_segment_file(track, *seq, file)))
    {
        return Err(crypto(BAD_MANIFEST));
    }
    Ok(())
}

/// The meeting file at `path`, when it names meeting `id`.
pub(crate) fn check_meeting_file(path: &Path, id: &str) -> Result<MeetingFile, SyncError> {
    let meeting_file = fs::read(path).ok().and_then(|b| serde_json::from_slice::<MeetingFile>(&b).ok());
    meeting_file.filter(|m| m.id.as_str() == id).ok_or_else(|| crypto(BAD_MANIFEST))
}

fn crypto(message: &str) -> SyncError {
    SyncError::new(SyncErrorKind::Crypto, message)
}

fn to_usize(n: u64) -> usize {
    usize::try_from(n).unwrap_or(usize::MAX)
}
