//! Pulls the remote indexes: new meetings come down as text, newer revisions apply, deletions propagate. It reuses the
//! worker's connection, so it never asks the keychain again. A revision is staged under `.update-<id>/files/`, then
//! `install.json` is written, the files move and the queue notes the version, which the upload worker waits for so a
//! pulled change never goes up as local; startup completes a staged install.

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io::{self, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use voice_meetings::MeetingFile;
use voice_protocol::MeetingId;
use voice_recorder::timeline;

use crate::manifest::{merge_indexes, IndexEntry, Manifest};
use crate::names::{self, sha256_hex};
use crate::protect::{read_if_exists, remove_if_exists};
use crate::restore::{
    check_manifest, check_meeting_file, check_timeline, fetch_to_file, import, open_object, read_indexes, restore_one,
    BAD_MANIFEST, NO_ROOM,
};
use crate::worker::{background_thread, local, panic_text, Binding, Remote, Shared};
use crate::{SyncError, SyncErrorKind};

/// The prefix of the folder in `<meetings>` that newer text waits in; the library and the worker skip it.
pub const UPDATE_PREFIX: &str = ".update-";
/// In a meeting folder: the meeting came or changed from the bucket, and Rukoo may not have heard all of it.
pub const PULLED: &str = ".pulled";
/// In an update folder: the files listed here replace the meeting's, also after a crash, until the queue noted it.
const INSTALL: &str = "install.json";
/// In an update folder: where the newer files come down.
const FILES: &str = "files";
/// In a meeting folder: what Rukoo owns of the meeting, as this data folder's own object ([`names::data_object`]).
pub const DATA_FILE: &str = "rukoo.json";
/// The largest copy of what Rukoo owns of a meeting that a pull takes: Rukoo sends at most 1 MiB.
const DATA_MAX: usize = 2 << 20;
/// The files a pull keeps up to date: what Voice shows and sends to Rukoo. Media stays where it is.
pub(crate) const TEXT: [&str; 4] =
    [voice_meetings::MEETING_FILE, timeline::FILE_NAME, voice_meetings::transcript::FILE_NAME, "screen/journal.jsonl"];
const TICK: Duration = Duration::from_secs(1);

/// What the engine does with what a pull brings.
pub trait PullHooks: Send + Sync {
    /// A finished meeting from another computer is in place.
    fn restored(&self, meeting: &str);

    /// Newer text waits: the engine holds off whatever uses the transcript, runs `swap`, then sends Rukoo what changed.
    fn update(&self, meeting: &str, swap: &mut dyn FnMut() -> Result<(), SyncError>) -> Result<(), SyncError>;

    /// Another computer deleted the meeting. True once it is gone here too; `from` goes to `mark_deleted`.
    fn deleted(&self, meeting: &str, from: &PullOrigin<'_>) -> bool;

    /// What Rukoo owns of a meeting as data folder `writer` last uploaded it. True once Rukoo can get it.
    fn data(&self, meeting: &str, writer: &str, data: serde_json::Map<String, serde_json::Value>) -> bool {
        let _ = (meeting, writer, data);
        false
    }
}

/// The bucket and key a pull read a deletion from.
pub struct PullOrigin<'a> {
    pub(crate) shared: &'a Shared,
    pub(crate) place: u64,
}

impl PullOrigin<'_> {
    /// True while sync still uses that bucket and key; `mark_deleted` checks again.
    pub fn holds(&self) -> bool {
        self.shared.lock().uses(self.place)
    }
}

/// The last pull, for Settings (voice/ui/API.md, `sync.pull`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullInfo {
    /// When the last pull finished, wall ms.
    pub at: Option<u64>,
    pub running: bool,
    pub error: Option<String>,
}

pub(crate) fn spawn(shared: Arc<Shared>) -> io::Result<()> {
    thread::Builder::new()
        .name("sync-pull".into())
        .spawn(move || {
            background_thread();
            while let Err(panic) = catch_unwind(AssertUnwindSafe(|| run(&shared))) {
                log::error!("sync pull panicked: {}", panic_text(&panic));
                let mut st = shared.lock();
                st.pull.running = false;
                st.pull.error = Some("Pulling meetings stopped unexpectedly.".into());
                drop(st);
                shared.changed();
                if shared.sleep(Duration::from_secs(5), shared.wakes()) {
                    break;
                }
            }
        })
        .map(drop)
}

fn run(shared: &Arc<Shared>) {
    let every = shared.opts.timing.pull_every;
    let mut last: Option<Instant> = None;
    let mut last_place: Option<u64> = None;
    loop {
        let seen = shared.wakes();
        let hooks = shared.pull_hooks();
        // Only over the worker's connection for the current settings, whose key and secret were read once.
        let connected = shared.connected();
        let (ready, due) = {
            let mut st = shared.lock();
            if st.stopping {
                return;
            }
            let ready = hooks.is_some()
                && st.cfg.is_some()
                && !st.moving()
                && !st.restoring
                && connected.as_ref().is_some_and(|c| c.generation == st.generation && c.binding.place() == st.place);
            let timer = last.is_none_or(|at| at.elapsed() >= every);
            let due = ready && (st.pull_requested || last_place != Some(st.place) || timer);
            if due {
                st.pull_requested = false;
                st.pull.running = true;
                last_place = Some(st.place);
            }
            (ready, due)
        };
        if !due {
            // Not ready: a change wakes the thread or it looks again in a second. Ready: it waits until it is due.
            let wait = match (ready, last) {
                (true, Some(at)) => every.saturating_sub(at.elapsed()).clamp(Duration::from_millis(50), TICK),
                _ => TICK,
            };
            if shared.sleep(wait, seen) {
                return;
            }
            continue;
        }
        shared.changed();
        let (hooks, connected) = (hooks.expect("checked above"), connected.expect("checked above"));
        let result = pull_once(shared, hooks.as_ref(), &connected.remote, &connected.binding);
        last = Some(Instant::now());
        let mut st = shared.lock();
        st.pull.running = false;
        if result.is_ok() {
            st.pull.at = Some(shared.now());
        }
        st.pull.error = result.err().inspect(|e| log::info!("sync: pull stopped: {e}")).map(|e| e.message);
        drop(st);
        shared.changed();
    }
}

/// One look at the bucket. A failed meeting doesn't stop the others and is the look's error; sync moving does.
fn pull_once(shared: &Shared, hooks: &dyn PullHooks, remote: &Remote, binding: &Binding) -> Result<(), SyncError> {
    let check = || shared.still(binding);
    let mut failed: Option<SyncError> = None;
    // Replacements whose version isn't noted go first: they hold their meetings out of uploads.
    for id in pending_installs(&shared.opts.meetings_dir) {
        check()?;
        if let Err(e) = settle_install(shared, binding, hooks, &id) {
            if e.kind == SyncErrorKind::Off {
                return Err(e);
            }
            log::warn!("sync: can't finish a meeting's newer text: {e}");
            failed.get_or_insert(e);
        }
    }
    let indexes = read_indexes(remote, &check)?;
    // What every data folder says of each meeting: ids can be shared and generations can tie.
    let mut all: HashMap<&str, Vec<(&str, &IndexEntry)>> = HashMap::new();
    for index in &indexes {
        for entry in &index.meetings {
            all.entry(entry.id.as_str()).or_default().push((index.writer.as_str(), entry));
        }
    }
    let mut not_here = 0u32;
    for entry in &merge_indexes(indexes.clone()) {
        check()?;
        if MeetingId::parse(&entry.id).is_none() {
            continue;
        }
        let writers = all.get(entry.id.as_str()).map_or(&[][..], Vec::as_slice);
        let pulled = pull_text(shared, remote, binding, hooks, entry, writers).and_then(|here| {
            if here {
                let created_at = created_at_of(&shared.meeting_dir(&entry.id).join(voice_meetings::MEETING_FILE));
                pull_data(shared, remote, binding, hooks, &entry.id, created_at, writers)?;
            }
            Ok(here)
        });
        match pulled {
            Ok(here) => not_here += u32::from(!here && !entry.deleted),
            Err(e) if e.kind == SyncErrorKind::Off => return Err(e),
            Err(e) => {
                log::warn!("sync: can't pull a meeting: {e}");
                not_here += u32::from(!entry.deleted);
                failed.get_or_insert(e);
            }
        }
    }
    let mut st = shared.lock();
    if !st.restoring {
        // What a restore would still bring: meetings that didn't finish, or failed to come in.
        st.restore.available = not_here;
    }
    drop(st);
    failed.map_or(Ok(()), Err)
}

fn created_at_of(path: &Path) -> Option<u64> {
    serde_json::from_slice::<MeetingFile>(&fs::read(path).ok()?).ok().map(|m| m.created_at)
}

/// The other data folders' copies of what Rukoo owns of a meeting that is here, those changed since taken.
fn pull_data(
    shared: &Shared,
    remote: &Remote,
    binding: &Binding,
    hooks: &dyn PullHooks,
    id: &str,
    created_at: Option<u64>,
    writers: &[(&str, &IndexEntry)],
) -> Result<(), SyncError> {
    let own = names::writer_hash(&remote.name_key, &shared.queue.writer());
    let mhash = names::meeting_hash(&remote.name_key, id);
    for (writer, entry) in writers {
        let Some(sha) = &entry.data else { continue };
        let named = writer.len() == 32 && writer.bytes().all(|b| b.is_ascii_hexdigit());
        if *writer == own
            || !named
            || entry.deleted
            || Some(entry.created_at) != created_at
            || shared.queue.data_seen(id, writer)?.as_deref() == Some(sha.as_str())
        {
            continue;
        }
        shared.still(binding)?;
        let bytes = match open_object(&remote.bucket, &remote.key, &names::data_object(&remote.kid, &mhash, writer)) {
            Err(e) if e.kind == SyncErrorKind::NotFound => continue,
            opened => opened?,
        };
        match serde_json::from_slice::<serde_json::Value>(&bytes) {
            Ok(serde_json::Value::Object(data)) if bytes.len() <= DATA_MAX => {
                if hooks.data(id, writer, data) {
                    shared.queue.set_data_seen(id, writer, sha)?;
                }
            }
            _ => {
                log::warn!("sync: another computer's copy of a meeting's notes is unreadable");
                shared.queue.set_data_seen(id, writer, sha)?;
            }
        }
    }
    Ok(())
}

/// The text of one meeting of the merged index. True when the meeting is on this computer afterwards.
fn pull_text(
    shared: &Shared,
    remote: &Remote,
    binding: &Binding,
    hooks: &dyn PullHooks,
    merged: &IndexEntry,
    writers: &[(&str, &IndexEntry)],
) -> Result<bool, SyncError> {
    let id = merged.id.as_str();
    let created_at = created_at_of(&shared.meeting_dir(id).join(voice_meetings::MEETING_FILE));
    let origin = PullOrigin { shared, place: binding.place() };
    if created_at.is_none() {
        let pending = shared.opts.meetings_dir.join(format!(".deleted-{id}"));
        if pending.is_dir() {
            // A deletion that stopped halfway goes on when the bucket says this meeting is deleted.
            let same = created_at_of(&pending.join(voice_meetings::MEETING_FILE))
                .is_none_or(|at| writers.iter().any(|(_, e)| e.deleted && e.created_at == at));
            if same && merged.deleted {
                hooks.deleted(id, &origin);
            }
            return Ok(false);
        }
        // Forgotten: deleted here while offline; the bucket doesn't know yet, and it stays deleted.
        if merged.deleted || merged.state != "done" || shared.queue.meeting(id)?.is_some_and(|r| r.phase == "forgotten")
        {
            return Ok(false);
        }
        if restore_one(shared, remote, binding, id)? {
            hooks.restored(id);
        }
        return Ok(true);
    }
    // Two computers can make the same id: only entries of the meeting that started at this millisecond count.
    let mine: Vec<&IndexEntry> = writers.iter().map(|(_, e)| *e).filter(|e| Some(e.created_at) == created_at).collect();
    let Some(entry) = mine.iter().copied().max_by_key(|e| (e.deleted, e.gen)) else {
        if !writers.is_empty() {
            log::warn!("sync: a meeting in the bucket has the id of another one here; both stay");
        }
        return Ok(true);
    };
    if entry.deleted {
        // Also when forgotten here already: a deletion that stopped halfway goes on.
        return Ok(!hooks.deleted(id, &origin));
    }
    // Forgotten: deleted here, and the next index says so. None: the worker hasn't scanned it yet.
    let Some(row) = shared.queue.meeting(id)?.filter(|r| r.phase != "forgotten") else { return Ok(true) };
    if pending_install(&shared.opts.meetings_dir, id) {
        // A replacement put its files in place before a crash: its version is noted now.
        settle_install(shared, binding, hooks, id)?;
        return Ok(true);
    }
    // Only a meeting whose every file is in the bucket: a change still on its way up wins with the next generation.
    if entry.state != "done" || !matches!(row.phase.as_str(), "synced" | "restored") {
        return Ok(true);
    }
    let own = shared.queue.manifest_id(id)?;
    // Another data folder published the same generation: both computers take whichever manifest went up last.
    let concurrent = mine.iter().any(|e| e.gen == row.uploaded_gen && e.mid.is_some() && own.is_some() && e.mid != own);
    if entry.gen > row.uploaded_gen || concurrent {
        update_one(shared, remote, binding, hooks, id, row.uploaded_gen, own, created_at)?;
    }
    Ok(true)
}

/// The meetings whose replacement stopped before its version was noted.
fn pending_installs(meetings: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(meetings) else { return Vec::new() };
    entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let id = name.strip_prefix(UPDATE_PREFIX)?;
            (MeetingId::parse(id).is_some() && pending_install(meetings, id)).then(|| id.to_owned())
        })
        .collect()
}

/// Whether newer text of the meeting is in place but its version isn't noted yet; the worker leaves it alone.
pub fn pending_install(meetings: &Path, id: &str) -> bool {
    update_dir(meetings, id).join(INSTALL).is_file()
}

fn update_dir(meetings: &Path, id: &str) -> PathBuf {
    meetings.join(format!("{UPDATE_PREFIX}{id}"))
}

/// Brings newer text of a meeting this computer has at `local_gen`, `own` the manifest it came with.
#[allow(clippy::too_many_arguments)]
fn update_one(
    shared: &Shared,
    remote: &Remote,
    binding: &Binding,
    hooks: &dyn PullHooks,
    id: &str,
    local_gen: u64,
    own: Option<String>,
    created_at: Option<u64>,
) -> Result<(), SyncError> {
    let tmp = update_dir(&shared.opts.meetings_dir, id);
    if tmp.join(INSTALL).is_file() {
        // A replacement that started is settled from its journal, never fetched over.
        return Ok(());
    }
    let check = || shared.still(binding);
    let mhash = names::meeting_hash(&remote.name_key, id);
    let object = names::manifest_object(&remote.kid, &mhash);
    check()?;
    let bytes = match open_object(&remote.bucket, &remote.key, &object) {
        Err(e) if e.kind == SyncErrorKind::NotFound => return Ok(()),
        opened => opened?,
    };
    let manifest: Manifest =
        serde_json::from_slice(&bytes).map_err(|_| SyncError::new(SyncErrorKind::Crypto, BAD_MANIFEST))?;
    check_manifest(&manifest, id, &remote.kid, &mhash)?;
    let theirs = sha256_hex(&bytes);
    let newer =
        manifest.gen > local_gen || (manifest.gen == local_gen && own.is_some() && own.as_deref() != Some(&theirs));
    if !newer || manifest.state != "done" {
        return Ok(());
    }
    let files = tmp.join(FILES);
    let _ = fs::remove_dir_all(&files);
    let result = (|| -> Result<(), SyncError> {
        let dir = shared.meeting_dir(id);
        let transcript = voice_meetings::transcript::FILE_NAME;
        let digest_here = || crate::digest::transcript_digest(&dir.join(transcript)).ok();
        // A transcript that differs from what this computer last synced is a change made here: it goes up instead.
        let ours = digest_here();
        let changed_here = |now: &Option<String>| -> Result<bool, SyncError> {
            let recorded = match shared.queue.in_bucket(id, transcript)? {
                Some(row) => shared.queue.transcript_digest(id, &row.sha256)?,
                None => None,
            };
            Ok(matches!((recorded, now), (Some(r), Some(n)) if r != *n))
        };
        if changed_here(&ours)? {
            shared.rescan_soon();
            return Err(SyncError::new(
                SyncErrorKind::Local,
                "The meeting changed here and its change hasn't gone up yet.",
            ));
        }
        let mut swap: Vec<String> = Vec::new();
        let mut transcript_digest: Option<String> = None;
        for file in manifest.files.iter().filter(|f| TEXT.contains(&f.path.as_str())) {
            if shared.queue.in_bucket(id, &file.path)?.is_some_and(|r| r.sha256 == file.sha256) {
                continue;
            }
            if !(shared.opts.reserve)(file.size) {
                return Err(SyncError::new(SyncErrorKind::Local, NO_ROOM));
            }
            let dest = files.join(&file.path);
            fetch_to_file(&remote.bucket, &remote.key, &file.object, file.size, &file.sha256, &dest, &check)?;
            if file.path == voice_meetings::MEETING_FILE {
                // The same id can name another computer's meeting: its text never lands here.
                if Some(check_meeting_file(&dest, id)?.created_at) != created_at {
                    return Err(SyncError::new(
                        SyncErrorKind::Crypto,
                        "The bucket's newer text is of another meeting with the same id.",
                    ));
                }
            } else if file.path == timeline::FILE_NAME {
                check_timeline(&dest)?;
            } else if file.path == transcript {
                let theirs = crate::digest::transcript_digest(&dest)?;
                shared.queue.set_transcript_digest(id, &file.sha256, &theirs)?;
                transcript_digest = Some(theirs.clone());
                // The same text in other bytes: nothing changes here.
                if ours.as_deref() == Some(theirs.as_str()) {
                    continue;
                }
            }
            swap.push(file.path.clone());
        }
        let title_dir = if swap.iter().any(|p| p == voice_meetings::MEETING_FILE) { &files } else { &dir };
        let title_file = title_dir.join(voice_meetings::MEETING_FILE);
        let journal = Journal {
            paths: swap.clone(),
            manifest: manifest.clone(),
            manifest_id: theirs.clone(),
            mhash: mhash.clone(),
            target: binding.target.clone(),
            kid: binding.kid.clone(),
            transcript_digest,
        };
        check_meeting_file(&title_file, id)?;
        // The downloads and their names are on disk before the journal says to move them, so a move has its journal.
        let root = &shared.opts.meetings_dir;
        let mut folders = BTreeSet::new();
        for path in &swap {
            let mut at = files.join(path).parent().map(Path::to_path_buf);
            while let Some(folder) = at {
                if !folder.starts_with(root) || !folders.insert(folder.clone()) {
                    break;
                }
                at = folder.parent().filter(|_| folder != *root).map(Path::to_path_buf);
            }
        }
        // Deepest first, so a folder is flushed after the names in it.
        for folder in folders.iter().rev() {
            sync_dir(folder).map_err(|e| local("Voice can't keep newer meeting text", &e))?;
        }
        // Under `busy`, right before anything changes: the meeting is as the pull found it, with nothing on its way up.
        let unchanged = || -> Result<(), SyncError> {
            check()?;
            let row = shared.queue.meeting(id)?;
            let now = digest_here();
            let same = row
                .is_some_and(|r| r.uploaded_gen == local_gen && matches!(r.phase.as_str(), "synced" | "restored"))
                && !shared.queue.meeting_waiting(id, true)?
                && now == ours
                && !changed_here(&now)?;
            if same {
                return Ok(());
            }
            shared.rescan_soon();
            Err(SyncError::new(SyncErrorKind::Local, "The meeting changed here while its newer text came."))
        };
        if swap.is_empty() {
            let _busy = shared.busy();
            unchanged()?;
            return record(shared, id, &journal, &title_file);
        }
        let installed = dir.join(voice_meetings::MEETING_FILE);
        let mut put = || -> Result<(), SyncError> {
            let _busy = shared.busy();
            unchanged()?;
            // From here the replacement goes on to the end, also after a crash.
            write_install(&tmp, &journal).map_err(|e| local("Voice can't note newer meeting text", &e))?;
            finish_install(root, id).map_err(|e| local("Voice can't put newer meeting text in place", &e))?;
            record(shared, id, &journal, &installed)?;
            let _ = fs::remove_dir_all(&tmp);
            Ok(())
        };
        hooks.update(id, &mut put)
    })();
    // Whatever came down goes; a replacement that started stays whole until the queue noted its version.
    if !tmp.join(INSTALL).is_file() {
        let _ = fs::remove_dir_all(&tmp);
    }
    result
}

/// What an update folder's [`INSTALL`] holds: the files and the version they are, noted without the bucket.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Journal {
    paths: Vec<String>,
    manifest: Manifest,
    manifest_id: String,
    mhash: String,
    target: String,
    kid: String,
    #[serde(default)]
    transcript_digest: Option<String>,
}

fn read_journal(tmp: &Path) -> io::Result<Option<Journal>> {
    read_if_exists(&tmp.join(INSTALL))?.map(|text| serde_json::from_slice(&text).map_err(io::Error::other)).transpose()
}

/// Notes the journal's version in the queue, durably, and only then removes the journal.
fn record(shared: &Shared, id: &str, journal: &Journal, title_file: &Path) -> Result<(), SyncError> {
    let title = check_meeting_file(title_file, id)?;
    let manifest = &journal.manifest;
    let import = import(manifest, &title, &journal.mhash, shared.now(), &journal.target, &journal.kid, true);
    // What the version's transcript says as it came down: following it isn't a change, one made here since still is.
    let transcript = manifest.files.iter().find(|f| f.path == voice_meetings::transcript::FILE_NAME);
    if let (Some(file), Some(digest)) = (transcript, &journal.transcript_digest) {
        shared.queue.set_transcript_digest(id, &file.sha256, digest)?;
    }
    if !shared.queue.import(&import)? {
        return Err(SyncError::new(SyncErrorKind::Local, "Sync hasn't started with this bucket yet."));
    }
    shared.queue.set_manifest_id(id, &journal.manifest_id)?;
    shared.queue.set_meta("index_due", Some(&shared.now().to_string()))?;
    // On disk before the journal goes: a power cut must not leave the newer text unnoted.
    shared.queue.checkpoint()?;
    remove_if_exists(&update_dir(&shared.opts.meetings_dir, id).join(INSTALL))
        .map_err(|e| local("Voice can't finish putting newer meeting text in place", &e))
}

/// Finishes a replacement whose version wasn't noted. One of another bucket or key lets the meeting go: its text is
/// this computer's own now.
fn settle_install(shared: &Shared, binding: &Binding, hooks: &dyn PullHooks, id: &str) -> Result<(), SyncError> {
    let meetings = &shared.opts.meetings_dir;
    let tmp = update_dir(meetings, id);
    let Some(journal) = read_journal(&tmp).map_err(|e| local("Voice can't read a meeting's update", &e))? else {
        return Ok(());
    };
    if journal.target != binding.target || journal.kid != binding.kid {
        let _ = fs::remove_dir_all(&tmp);
        shared.rescan_soon();
        return Ok(());
    }
    let installed = meetings.join(id).join(voice_meetings::MEETING_FILE);
    let mut finish = || -> Result<(), SyncError> {
        let _busy = shared.busy();
        shared.still(binding)?;
        match finish_install(meetings, id) {
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::InvalidData => {
                // Text of two versions: it is this computer's own now and goes up as a change.
                log::warn!("sync: a meeting's newer text didn't all arrive; its text here goes up");
                let _ = fs::remove_dir_all(&tmp);
                shared.rescan_soon();
                return Ok(());
            }
            Err(e) => return Err(local("Voice can't put newer meeting text in place", &e)),
        }
        record(shared, id, &journal, &installed)?;
        let _ = fs::remove_dir_all(&tmp);
        Ok(())
    };
    hooks.update(id, &mut finish)
}

/// Lets go of a replacement for a bucket or key sync no longer uses; true when there is nothing left to let go.
pub(crate) fn release_elsewhere(meetings: &Path, id: &str, target: Option<&str>, kid: Option<&str>) -> bool {
    let tmp = update_dir(meetings, id);
    match read_journal(&tmp) {
        Ok(None) => true,
        Ok(Some(journal)) if Some(journal.target.as_str()) != target || Some(journal.kid.as_str()) != kid => {
            fs::remove_dir_all(&tmp).is_ok()
        }
        _ => false,
    }
}

fn write_install(tmp: &Path, journal: &Journal) -> io::Result<()> {
    let text = serde_json::to_vec(journal).map_err(io::Error::other)?;
    let path = tmp.join(INSTALL);
    let part = tmp.join(format!("{INSTALL}.part"));
    let mut file = fs::File::create(&part)?;
    file.write_all(&text)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&part, &path)?;
    // Windows can't flush a folder; flushing the journal's own handle writes NTFS's one log per volume through this
    // rename and every change before it, so no move that comes after can outlive the journal.
    fs::OpenOptions::new().write(true).open(&path)?.sync_all()?;
    sync_dir(tmp)
}

/// Moves the files [`INSTALL`] lists that aren't moved yet into place and marks the meeting pulled; false without
/// one. Nothing may use the meeting's transcript meanwhile.
pub(crate) fn finish_install(meetings: &Path, id: &str) -> io::Result<bool> {
    let tmp = update_dir(meetings, id);
    let Some(journal) = read_journal(&tmp)? else { return Ok(false) };
    let dir = meetings.join(id);
    // Rukoo hears of it once the engine follows the meeting again.
    write_marker(&dir)?;
    let files = tmp.join(FILES);
    for path in journal.paths.iter().filter(|path| TEXT.contains(&path.as_str())) {
        let (from, dest) = (files.join(path), dir.join(path));
        if !from.is_file() {
            // Moved before the crash, when what is in place is the version's file.
            let wanted = journal.manifest.files.iter().find(|f| f.path == *path).map(|f| f.sha256.as_str());
            let have = crate::worker::sha256_file(&dest).ok().map(|(sha, _)| sha);
            if wanted.is_none() || have.as_deref() != wanted {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "a file of the newer version is neither staged nor in place",
                ));
            }
            continue;
        }
        if path == voice_meetings::transcript::FILE_NAME {
            // The old database's write-ahead log would be read into the new database, so it goes first.
            for suffix in ["-wal", "-shm"] {
                let mut name = dest.as_os_str().to_owned();
                name.push(suffix);
                remove_if_exists(Path::new(&name))?;
            }
        }
        let parent = dest.parent().unwrap_or(&dir);
        fs::create_dir_all(parent)?;
        fs::rename(&from, &dest)?;
        sync_dir(parent)?;
    }
    sync_dir(&dir)?;
    Ok(true)
}

pub(crate) fn write_marker(dir: &Path) -> io::Result<()> {
    let path = dir.join(PULLED);
    if path.is_file() {
        return Ok(());
    }
    fs::File::create(&path)?.sync_all()?;
    sync_dir(dir)
}

/// A rename or removal in `dir` survives a power cut once the folder is flushed; Windows can't open a folder for that.
pub(crate) fn sync_dir(dir: &Path) -> io::Result<()> {
    if cfg!(windows) {
        return Ok(());
    }
    fs::File::open(dir)?.sync_all()
}
