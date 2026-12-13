//! A meeting's manifest and a data folder's index, both encrypted as `RKV1` objects (spec 2.6). Readers ignore kinds
//! and fields they don't know.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::queue::Queue;
use crate::SyncError;

/// The manifest and index format this version writes.
pub const VERSION: u32 = 1;

/// `rkv1/<kid>/m/<M>/manifest`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub v: u32,
    pub meeting: String,
    pub gen: u64,
    /// `live`, `processing`, `done` or `failed`.
    pub state: String,
    pub updated_at: u64,
    pub media_removed_at: Option<u64>,
    pub files: Vec<ManifestFile>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFile {
    pub path: String,
    /// `meeting`, `audio`, `frame`, `video`, `screen`, `timeline` or `transcript`.
    pub kind: String,
    pub object: String,
    pub size: u64,
    pub sha256: String,
    /// Audio only: from the timeline's `segment` line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub t: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub samples: Option<u64>,
}

/// `rkv1/<kid>/index/<W>`: the meetings one data folder synced.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Index {
    pub v: u32,
    pub writer: String,
    pub updated_at: u64,
    pub meetings: Vec<IndexEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexEntry {
    pub id: String,
    pub m: String,
    #[serde(default)]
    pub title: String,
    pub created_at: u64,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    pub state: String,
    pub gen: u64,
    #[serde(default)]
    pub media_removed_at: Option<u64>,
    #[serde(default)]
    pub deleted: bool,
    /// SHA-256 of the manifest of this data folder's version, so two that published one generation can tell
    /// (crate::pull). An older Voice leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
    /// SHA-256 of this data folder's copy of what Rukoo owns of the meeting in the bucket
    /// ([`crate::names::data_object`]). An older Voice leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}

/// The meeting's next manifest: the newest version of each of its files in the bucket. Counts the meeting's `gen` up
/// by one, so call it once per version that goes up.
pub fn manifest_for(queue: &Queue, meeting: &str, state: &str, now: u64) -> Result<Manifest, SyncError> {
    let files = queue.manifest_rows(meeting)?;
    let (gen, media_removed_at) = queue.start_manifest(meeting, now)?;
    Ok(Manifest {
        v: VERSION,
        meeting: meeting.to_owned(),
        gen,
        state: state.to_owned(),
        updated_at: now,
        media_removed_at,
        files,
    })
}

/// Every index under `rkv1/<kid>/index/`, keeping permanent deletions or the highest `gen`. Sorted by meeting id,
/// newest first.
pub fn merge_indexes(indexes: Vec<Index>) -> Vec<IndexEntry> {
    let mut by_id: BTreeMap<String, IndexEntry> = BTreeMap::new();
    for entry in indexes.into_iter().flat_map(|index| index.meetings) {
        let replace = match by_id.get(&entry.id) {
            None => true,
            Some(have) if have.deleted != entry.deleted => entry.deleted,
            // An equal gen from another writer: a deletion wins, so a forgotten meeting stays forgotten.
            Some(have) => have.gen < entry.gen || (have.gen == entry.gen && entry.deleted),
        };
        if replace {
            by_id.insert(entry.id.clone(), entry);
        }
    }
    by_id.into_values().rev().collect()
}

/// Whether `path` is a file of a meeting folder that sync uploads and a restore may write (2.11): `meeting.json`,
/// `timeline.jsonl`, `transcript.db`, `audio/(mic|call)/NNNNNN.wav`, `screen/journal.jsonl`,
/// `screen/frames/f-NNNNNNNNN.jpg` or `screen/video/NNNNNN.mp4`.
pub fn is_meeting_path(path: &str) -> bool {
    const NUMBERED: [(&str, usize, &str); 4] = [
        ("audio/mic/", 6, ".wav"),
        ("audio/call/", 6, ".wav"),
        ("screen/frames/f-", 9, ".jpg"),
        ("screen/video/", 6, ".mp4"),
    ];
    matches!(path, "meeting.json" | "timeline.jsonl" | "transcript.db" | "screen/journal.jsonl")
        || NUMBERED.iter().any(|(prefix, n, suffix)| {
            // `n` ASCII digits followed by exactly `suffix`.
            path.strip_prefix(prefix).is_some_and(|s| {
                s.len() == n + suffix.len()
                    && s.as_bytes()[..*n].iter().all(u8::is_ascii_digit)
                    && s.is_char_boundary(*n)
                    && &s[*n..] == *suffix
            })
        })
}

/// Whether a timeline's `segment` line names the file the recorder writes for it, `audio/<track>/<seq:06>.wav`
/// (voice/RECORDING.md). Readers join `file` to the meeting folder, so `..` or an absolute path would read any file.
pub fn is_segment_file(track: &str, seq: u64, file: &str) -> bool {
    is_meeting_path(file) && file == format!("audio/{track}/{seq:06}.wav")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meeting_paths_are_checked_exactly() {
        for ok in [
            "meeting.json",
            "timeline.jsonl",
            "transcript.db",
            "audio/mic/000001.wav",
            "audio/call/123456.wav",
            "screen/journal.jsonl",
            "screen/frames/f-000012345.jpg",
            "screen/video/000002.mp4",
        ] {
            assert!(is_meeting_path(ok), "{ok}");
        }
        for bad in [
            "",
            "../meeting.json",
            "../../evil.txt",
            "audio/mic/00001.wav",
            "audio/mic/0000001.wav",
            "audio/other/000001.wav",
            "audio/mic/000001.wav/..",
            "audio\\mic\\000001.wav",
            "screen/frames/f-12345678.jpg",
            "screen/clips/c-000000000-000001000-000001.mp4",
            "screen/screen.json",
            "screen/video/000001.mp4.tmp",
            "/meeting.json",
            "meeting.json ",
            "audio/mic/00000a.wav",
            "audio/mic/00000é.wav",
        ] {
            assert!(!is_meeting_path(bad), "{bad}");
        }
    }

    #[test]
    fn a_deletion_wins_over_a_newer_manifest_from_another_writer() {
        let entry = |gen, deleted| IndexEntry {
            id: "m-1".into(),
            m: format!("m{gen}"),
            title: String::new(),
            created_at: 0,
            duration_ms: None,
            state: "done".into(),
            gen,
            media_removed_at: None,
            deleted,
            mid: None,
            data: None,
        };
        let index = |writer: &str, gen, deleted| Index {
            v: 1,
            writer: writer.into(),
            updated_at: gen,
            meetings: vec![entry(gen, deleted)],
        };
        for indexes in
            [vec![index("a", 2, true), index("b", 99, false)], vec![index("b", 99, false), index("a", 2, true)]]
        {
            let merged = merge_indexes(indexes);
            assert_eq!(merged.len(), 1);
            assert!(merged[0].deleted);
        }
    }
}
