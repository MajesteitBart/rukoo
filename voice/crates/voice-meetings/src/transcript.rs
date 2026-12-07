//! `transcript.db`: a meeting's transcript and the pipeline's bookkeeping.
//!
//! It holds the passages, speakers and marks, how far each track is transcribed, and which events
//! already went into the event log, so a pipeline that starts again after a crash or a quit
//! continues where the last one stopped and sends nothing twice. Only the app writes it; the
//! recorder never opens it.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::Value;
use voice_protocol::{passage_id, Mark, MeetingState, Passage, Speaker, Track};

use crate::segmentation::{Draft, Token};
use crate::speakers::turns::Turn;

pub const FILE_NAME: &str = "transcript.db";

/// Tables added later keep version 1: they are created with `IF NOT EXISTS`, and an older Voice
/// ignores them, while a higher version would make it refuse the whole file.
const SCHEMA_VERSION: i64 = 1;

/// How the meeting's call speakers are labelled: `off`, `nemotron` or `mistral`. Set once.
pub const MODE_KEY: &str = "speakers.mode";
/// Why the mode is `off`: a Settings reason code, or `upgrade` for a meeting from Voice 0.1.
pub const REASON_KEY: &str = "speakers.reason";
/// Meeting ms up to which the call's speaker turns are final.
pub const SETTLED_KEY: &str = "speakers.settled.call";
/// Meeting ms up to which call passages without a speaker were looked at again.
pub const BACKFILL_KEY: &str = "speakers.backfill.call";
/// `1` when Mistral labels the call's voices, `0` when its stream only transcribes.
pub const DIARIZE_KEY: &str = "speakers.diarize";
/// `1` once Nemotron heard the whole call of a stopped meeting: its turns are final, and a
/// later pipeline starts no worker for it.
pub const LABELLED_KEY: &str = "speakers.finished.call";
/// The voices `speakers.split` or `speakers.diarize` left on the microphone, once they told its
/// voices apart: without `force` it never happens again. Set in the transaction that stores the
/// microphone's turns and cuts and moves its passages.
pub const SPLIT_KEY: &str = "speakers.split.mic";
/// How many times a pipeline took up the meeting again after it had `failed`: the `n` in the keys
/// of its later `processing` and `failed` events, which Rukoo must see once per try.
pub const RETRIES_KEY: &str = "transcript.retries";
/// The `reason` of the `processing` outcome and event of a meeting transcribed again.
pub const RETRY_REASON: &str = "retry";
/// The `reason` of a microphone split's epoch in `speaker_epochs`.
pub const SPLIT_REASON: &str = "split";
/// The voices `speakers.diarize` left on the call, once it diarized the track. Set in the
/// transaction that stores the call's turns and cuts and moves its passages, with
/// [`LABELLED_KEY`].
pub const DIARIZED_CALL_KEY: &str = "speakers.diarized.call";
/// The `reason` of a `speakers.diarize` epoch in `speaker_epochs`.
pub const DIARIZE_REASON: &str = "diarize";

/// The meta key with the voices a diarization left on `track`: [`SPLIT_KEY`] for the microphone,
/// so a split and a diarization of it are one, and [`DIARIZED_CALL_KEY`] for the call.
pub fn diarized_key(track: Track) -> &'static str {
    match track {
        Track::Mic => SPLIT_KEY,
        Track::Call => DIARIZED_CALL_KEY,
    }
}

/// The generation of `track`'s diarization: 1 for the first one stored, one more for each that
/// replaced it. A split stored before Voice counted them has none, which reads as 0.
pub fn generation_key(track: Track) -> String {
    format!("{}.gen", diarized_key(track))
}

/// The engine, `nemotron` or `pyannote`, and the model of `track`'s stored diarization.
pub fn engine_key(track: Track) -> String {
    format!("{}.engine", diarized_key(track))
}

pub fn model_key(track: Track) -> String {
    format!("{}.model", diarized_key(track))
}

/// The track a speaker id belongs to: `mic` and `mic-N` to the microphone, `call-N` to the call.
pub fn speaker_track(id: &str) -> Option<Track> {
    if id == "mic" || mic_number(id).is_some() {
        Some(Track::Mic)
    } else if call_number(id).is_some() {
        Some(Track::Call)
    } else {
        None
    }
}

/// Meeting ms up to which Mistral answered for a track's stream.
pub fn answered_key(track: Track) -> String {
    format!("stream.answered.{}", track.as_str())
}

/// The last stream segment of a track that a window took, as `epoch:n`.
pub fn taken_key(track: Track) -> String {
    format!("stream.taken.{}", track.as_str())
}

const SCHEMA: &str = r#"
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS progress (track TEXT PRIMARY KEY, cursor INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS windows (
        track TEXT NOT NULL,
        start INTEGER NOT NULL,
        "end" INTEGER NOT NULL,
        reason TEXT NOT NULL,
        PRIMARY KEY (track, start)
    );
    CREATE TABLE IF NOT EXISTS passages (
        id TEXT PRIMARY KEY,
        track TEXT NOT NULL,
        speaker TEXT,
        start INTEGER NOT NULL,
        "end" INTEGER NOT NULL,
        text TEXT NOT NULL,
        revision INTEGER NOT NULL,
        dictation INTEGER NOT NULL,
        language TEXT,
        tokens TEXT
    );
    CREATE INDEX IF NOT EXISTS passages_by_start ON passages (start);
    CREATE TABLE IF NOT EXISTS speakers (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS marks (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS emitted (key TEXT PRIMARY KEY, seq INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS speaker_epochs (
        epoch INTEGER PRIMARY KEY,
        track TEXT NOT NULL,
        engine TEXT NOT NULL,
        opened_at INTEGER NOT NULL,
        feed_from INTEGER NOT NULL,
        reason TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS speaker_map (
        epoch INTEGER NOT NULL,
        label TEXT NOT NULL,
        speaker TEXT NOT NULL,
        how TEXT NOT NULL,
        PRIMARY KEY (epoch, label)
    );
    CREATE TABLE IF NOT EXISTS speaker_turns (
        track TEXT NOT NULL,
        speaker TEXT NOT NULL,
        start INTEGER NOT NULL,
        "end" INTEGER,
        epoch INTEGER NOT NULL,
        PRIMARY KEY (track, speaker, start)
    );
    CREATE INDEX IF NOT EXISTS speaker_turns_by_start ON speaker_turns (track, start);
    CREATE TABLE IF NOT EXISTS stream_segments (
        track TEXT NOT NULL,
        epoch INTEGER NOT NULL,
        n INTEGER NOT NULL,
        label TEXT,
        text TEXT NOT NULL,
        start INTEGER NOT NULL,
        "end" INTEGER NOT NULL,
        timed INTEGER NOT NULL,
        PRIMARY KEY (track, epoch, n)
    );
"#;

/// One labelling stream of a meeting: a Nemotron worker stream, or a Mistral session.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Epoch {
    /// 1, 2, ... per meeting.
    pub epoch: u64,
    pub track: Track,
    /// `nemotron` or `mistral`.
    pub engine: String,
    /// Wall ms, for logs only.
    pub opened_at: u64,
    /// Meeting ms where the stream's stored output starts.
    pub feed_from: u64,
    /// `start`, `crash`, `restart` or `reconnect`.
    pub reason: String,
}

/// A stream's own label for a voice, and the `call-N` id it got.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MapRow {
    pub epoch: u64,
    pub label: String,
    pub speaker: String,
    /// `new` or `matched`.
    pub how: String,
}

/// A speaker turn as the follower writes it, in meeting ms; `end` is `None` while it is open.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TurnRow {
    pub speaker: String,
    pub start: u64,
    pub end: Option<u64>,
    pub epoch: u64,
}

/// What one step of a follower learned, written in one transaction.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LabelBatch {
    pub map: Vec<MapRow>,
    /// Turns to store; one with an end replaces the open turn of the same speaker and start.
    pub turns: Vec<TurnRow>,
    /// The new settled position in meeting ms; a lower value than the stored one is ignored.
    pub settled: Option<u64>,
    /// The stream heard the whole call of a stopped meeting ([`LABELLED_KEY`]).
    pub finished: bool,
}

impl LabelBatch {
    pub fn is_empty(&self) -> bool {
        self.map.is_empty() && self.turns.is_empty() && self.settled.is_none() && !self.finished
    }
}

/// A piece of text Mistral's realtime stream returned, in meeting ms.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredSegment {
    pub track: Track,
    pub epoch: u64,
    /// Order within the epoch.
    pub n: u64,
    /// Mistral's `speaker_id`; `None` for text deltas and the microphone.
    pub label: Option<String>,
    pub text: String,
    pub start: u64,
    pub end: u64,
    /// Whether Mistral sent the times, rather than Voice estimating them.
    pub timed: bool,
}

/// The number of a `call-N` id.
pub fn call_number(id: &str) -> Option<u64> {
    id.strip_prefix("call-")?.parse().ok().filter(|&n| n > 0)
}

/// The number of a `mic-N` id: another voice at the user's microphone after a split, from 2 on.
/// The user's own voice is `mic`, without a number.
pub fn mic_number(id: &str) -> Option<u64> {
    id.strip_prefix("mic-")?.parse().ok().filter(|&n| n > 1)
}

/// What a microphone split stores in one transaction.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SplitWrite {
    /// The stream's label for each voice and the id it got: `mic` or `mic-N`.
    pub map: Vec<(String, String)>,
    /// The microphone's turns, with their ids, all closed.
    pub turns: Vec<Turn>,
}

/// What [`Transcript::record_split`] did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SplitStored {
    /// The voices on the microphone now, `mic` included: 1 or more.
    pub voices: u64,
    /// The passages that changed, at their new revision, and the pieces that became passages of
    /// their own, at revision 1, by start.
    pub changed: Vec<Passage>,
}

/// What a diarization of one track stores in one transaction.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TrackWrite {
    /// The diarizer's label for each voice and the id it got: `mic` or `mic-N` on the
    /// microphone, `call-N` on the call.
    pub map: Vec<(String, String)>,
    /// The track's turns, with their ids, all closed.
    pub turns: Vec<Turn>,
    /// `nemotron` or `pyannote`.
    pub engine: String,
    /// The diarizer's model, such as `precision-3`; `None` for Nemotron.
    pub model: Option<String>,
    /// The epoch's reason: [`SPLIT_REASON`] or [`DIARIZE_REASON`].
    pub reason: String,
    /// Replaces a diarization of the track stored before, instead of keeping it.
    pub force: bool,
}

/// A track's stored diarization.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackDiarized {
    /// The voices on the track, at least 1.
    pub voices: u64,
    /// `None` for a split stored before Voice named engines.
    pub engine: Option<String>,
    pub model: Option<String>,
    /// See [`generation_key`].
    pub generation: u64,
}

/// What [`Transcript::record_track_diarization`] did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackStored {
    pub diarized: TrackDiarized,
    /// The passages that changed, at their new revision, and the pieces that became passages of
    /// their own, at revision 1, by start. Empty when a stored diarization was kept.
    pub changed: Vec<Passage>,
    /// The speakers of the track that no passage names any more, by id.
    pub removed: Vec<String>,
}

/// How the meeting's processing ended, or that it is processing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    /// `processing`, `done` or `failed`.
    pub state: MeetingState,
    /// Meeting time of the end of the recording.
    pub at: u64,
    /// Wall time of the end of the recording.
    pub ended_at: u64,
    pub reason: Option<String>,
    /// Wall time the transcript was complete, for `done`.
    pub done_at: Option<u64>,
}

/// A passage with the word timings it was built from, kept so speaker labels can split it later.
#[derive(Clone, Debug, PartialEq)]
pub struct StoredPassage {
    pub passage: Passage,
    pub tokens: Vec<Token>,
}

/// A meeting's `transcript.db`.
pub struct Transcript {
    conn: Connection,
    path: PathBuf,
}

impl std::fmt::Debug for Transcript {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Transcript")
            .field("path", &self.path)
            .finish_non_exhaustive()
    }
}

impl Transcript {
    /// Opens or creates `transcript.db` in a meeting folder.
    pub fn open(meeting_dir: &Path) -> rusqlite::Result<Transcript> {
        let path = meeting_dir.join(FILE_NAME);
        let mut conn = Connection::open(&path)?;
        conn.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0))?;
        // A crash of Voice keeps every commit; a power cut may lose the last ones, which the
        // pipeline then does again from the recorded audio.
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.busy_timeout(Duration::from_secs(5))?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: i64 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version > SCHEMA_VERSION {
            return Err(rusqlite::Error::InvalidParameterName(format!(
                "{} has schema version {version}, from a newer Voice",
                path.display()
            )));
        }
        tx.execute_batch(SCHEMA)?;
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        tx.commit()?;
        Ok(Transcript { conn, path })
    }

    /// How far `track` is transcribed, in meeting samples.
    pub fn cursor(&self, track: Track) -> rusqlite::Result<u64> {
        let cursor: Option<i64> = self
            .conn
            .query_row(
                "SELECT cursor FROM progress WHERE track = ?1",
                [track.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        Ok(cursor.map_or(0, to_u64))
    }

    /// Stores a window: its passages, and the track's cursor moving from `start` to `end`, in one
    /// transaction. Passage ids that are taken already move their start on by a millisecond.
    ///
    /// Returns the passages as stored, or `None` without changing anything when the cursor isn't
    /// at `start`: another pipeline got there first.
    pub fn commit_window(
        &mut self,
        track: Track,
        start: u64,
        end: u64,
        reason: &str,
        passages: Vec<StoredPassage>,
    ) -> rusqlite::Result<Option<Vec<StoredPassage>>> {
        self.commit_window_with(track, start, end, reason, passages, &[])
    }

    /// [`Transcript::commit_window`] that also sets `meta` keys in the same transaction.
    pub fn commit_window_with(
        &mut self,
        track: Track,
        start: u64,
        end: u64,
        reason: &str,
        passages: Vec<StoredPassage>,
        meta: &[(String, String)],
    ) -> rusqlite::Result<Option<Vec<StoredPassage>>> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let cursor: Option<i64> = tx
            .query_row(
                "SELECT cursor FROM progress WHERE track = ?1",
                [track.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        if cursor.map_or(0, to_u64) != start {
            return Ok(None);
        }
        let mut stored = Vec::with_capacity(passages.len());
        for mut p in passages {
            loop {
                let id = passage_id(track, p.passage.start);
                let taken: bool = tx.query_row(
                    "SELECT EXISTS (SELECT 1 FROM passages WHERE id = ?1)",
                    [&id],
                    |row| row.get(0),
                )?;
                if !taken {
                    p.passage.id = id;
                    break;
                }
                p.passage.start += 1;
                p.passage.end = p.passage.end.max(p.passage.start);
            }
            insert_passage(&tx, &p)?;
            stored.push(p);
        }
        tx.execute(
            r#"INSERT OR REPLACE INTO windows (track, start, "end", reason) VALUES (?1, ?2, ?3, ?4)"#,
            params![track.as_str(), to_i64(start), to_i64(end), reason],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO progress (track, cursor) VALUES (?1, ?2)",
            params![track.as_str(), to_i64(end)],
        )?;
        for (key, value) in meta {
            tx.execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
                params![key, value],
            )?;
        }
        tx.commit()?;
        Ok(Some(stored))
    }

    pub fn meta_get(&self, key: &str) -> rusqlite::Result<Option<String>> {
        self.conn
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()
    }

    pub fn meta_set(&self, key: &str, value: &str) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
            params![key, value],
        )?;
        Ok(())
    }

    /// A meta value that holds a number; `None` when it is missing or isn't one.
    pub fn meta_u64(&self, key: &str) -> rusqlite::Result<Option<u64>> {
        Ok(self.meta_get(key)?.and_then(|v| v.parse().ok()))
    }

    /// Sets a number unless the stored one is higher already. Returns the value it holds now.
    pub fn meta_raise(&self, key: &str, value: u64) -> rusqlite::Result<u64> {
        raise(&self.conn, key, value)
    }

    /// Whether a passage on `track` is stored.
    pub fn has_passage_on(&self, track: Track) -> rusqlite::Result<bool> {
        self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM passages WHERE track = ?1)",
            [track.as_str()],
            |row| row.get(0),
        )
    }

    /// The speaker turns on `track` that overlap `[from_ms, to_ms)`, by start. An open turn ends
    /// at the stored settled position, and never before its start.
    pub fn turns(&self, track: Track, from_ms: u64, to_ms: u64) -> rusqlite::Result<Vec<Turn>> {
        let settled = self
            .meta_u64(&format!("speakers.settled.{}", track.as_str()))?
            .unwrap_or(0);
        let mut statement = self.conn.prepare(
            r#"SELECT speaker, start, "end" FROM speaker_turns
               WHERE track = ?1 AND start < ?3 AND ("end" IS NULL OR "end" > ?2)
               ORDER BY start, speaker"#,
        )?;
        let rows = statement.query_map(
            params![track.as_str(), to_i64(from_ms), to_i64(to_ms)],
            |row| {
                let start = to_u64(row.get(1)?);
                let end: Option<i64> = row.get(2)?;
                Ok(Turn {
                    speaker: row.get(0)?,
                    start,
                    end: end.map_or(settled.max(start), to_u64),
                })
            },
        )?;
        let turns: Vec<Turn> = rows.collect::<rusqlite::Result<_>>()?;
        // An open turn that ends at the settled position may end before `from_ms`.
        Ok(turns
            .into_iter()
            .filter(|t| t.end > from_ms || t.start >= from_ms)
            .collect())
    }

    /// The `call-N` speakers stored so far, by number.
    pub fn speaker_ids(&self) -> rusqlite::Result<Vec<String>> {
        let mut statement = self.conn.prepare("SELECT id FROM speakers")?;
        let mut ids: Vec<(u64, String)> = statement
            .query_map([], |row| row.get::<_, String>(0))?
            .filter_map(|id| match id {
                Ok(id) => call_number(&id).map(|n| Ok((n, id))),
                Err(e) => Some(Err(e)),
            })
            .collect::<rusqlite::Result<_>>()?;
        ids.sort();
        Ok(ids.into_iter().map(|(_, id)| id).collect())
    }

    /// The highest `N` of a `call-N` given so far, in the stream maps or as a stored speaker.
    pub fn highest_speaker_number(&self) -> rusqlite::Result<u64> {
        let mut highest = 0;
        let mut statement = self
            .conn
            .prepare("SELECT speaker FROM speaker_map UNION SELECT id FROM speakers")?;
        for id in statement.query_map([], |row| row.get::<_, String>(0))? {
            highest = highest.max(call_number(&id?).unwrap_or(0));
        }
        Ok(highest)
    }

    /// The `call-N` id each stream label got, by epoch and label.
    pub fn speaker_map(&self) -> rusqlite::Result<HashMap<(u64, String), String>> {
        let mut statement = self
            .conn
            .prepare("SELECT epoch, label, speaker FROM speaker_map")?;
        let rows = statement.query_map([], |row| {
            Ok(((to_u64(row.get(0)?), row.get(1)?), row.get(2)?))
        })?;
        rows.collect()
    }

    /// The number the next labelling stream gets.
    pub fn next_epoch(&self) -> rusqlite::Result<u64> {
        let highest: Option<i64> =
            self.conn
                .query_row("SELECT MAX(epoch) FROM speaker_epochs", [], |row| {
                    row.get(0)
                })?;
        Ok(highest.map_or(0, to_u64) + 1)
    }

    /// Records a new labelling stream and returns its number: the next free one, taken in the
    /// same transaction, so the call's and the microphone's streams never share one.
    /// `feed_from` is in meeting ms.
    pub fn open_epoch(
        &mut self,
        track: Track,
        engine: &str,
        feed_from: u64,
        reason: &str,
    ) -> rusqlite::Result<u64> {
        let opened_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let highest: Option<i64> =
            tx.query_row("SELECT MAX(epoch) FROM speaker_epochs", [], |row| {
                row.get(0)
            })?;
        let epoch = highest.map_or(0, to_u64) + 1;
        tx.execute(
            "INSERT INTO speaker_epochs (epoch, track, engine, opened_at, feed_from, reason)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                to_i64(epoch),
                track.as_str(),
                engine,
                to_i64(opened_at),
                to_i64(feed_from),
                reason
            ],
        )?;
        tx.commit()?;
        Ok(epoch)
    }

    /// Every labelling stream so far, in order.
    pub fn epochs(&self) -> rusqlite::Result<Vec<Epoch>> {
        let mut statement = self.conn.prepare(
            "SELECT epoch, track, engine, opened_at, feed_from, reason FROM speaker_epochs ORDER BY epoch",
        )?;
        let rows = statement.query_map([], |row| {
            let track: String = row.get(1)?;
            Ok(Epoch {
                epoch: to_u64(row.get(0)?),
                track: Track::parse(&track).unwrap_or(Track::Call),
                engine: row.get(2)?,
                opened_at: to_u64(row.get(3)?),
                feed_from: to_u64(row.get(4)?),
                reason: row.get(5)?,
            })
        })?;
        rows.collect()
    }

    /// Writes what a follower learned: new labels, turns and the settled position, at once.
    pub fn record_labels(&mut self, batch: &LabelBatch) -> rusqlite::Result<()> {
        if batch.is_empty() {
            return Ok(());
        }
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        Self::write_labels(&tx, Track::Call, batch)?;
        tx.commit()
    }

    /// The voices a microphone split left on the track ([`SPLIT_KEY`]), or `None` before one.
    pub fn split_voices(&self) -> rusqlite::Result<Option<u64>> {
        self.meta_u64(SPLIT_KEY)
    }

    /// Stores a finished microphone split ([`Transcript::record_track_diarization`] of the
    /// microphone by Nemotron for `speakers.split`). A meeting that was split already keeps its
    /// split: nothing changes, and the answer has its voices and changes nothing.
    pub fn record_split(
        &mut self,
        split: &SplitWrite,
        cut: impl Fn(&StoredPassage, &dyn Fn(u64) -> bool) -> Vec<Draft>,
    ) -> rusqlite::Result<SplitStored> {
        let write = TrackWrite {
            map: split.map.clone(),
            turns: split.turns.clone(),
            engine: "nemotron".into(),
            model: None,
            reason: SPLIT_REASON.into(),
            force: false,
        };
        let stored = self.record_track_diarization(Track::Mic, &write, cut)?;
        Ok(SplitStored {
            voices: stored.diarized.voices,
            changed: stored.changed,
        })
    }

    /// The stored diarization of `track`, or `None` before one. A microphone split counts.
    pub fn diarized(&self, track: Track) -> rusqlite::Result<Option<TrackDiarized>> {
        diarized(&self.conn, track)
    }

    /// Stores a finished diarization of `track` in one transaction: a new epoch for it, the label
    /// map, the track's turns in place of the ones it had, the track's passages as `cut` makes
    /// them, its speakers, and the voices, engine, model and next generation under
    /// [`diarized_key`]. On the call it also sets [`LABELLED_KEY`], so no follower labels it
    /// again. A crash leaves either all of it or none.
    ///
    /// `cut` sees each passage of the track as stored, and whether a passage starting at a
    /// meeting ms is stored already, and returns its pieces by start, each with its speaker. The
    /// first piece is the passage: when its speaker, end, text or word timings differ, it gets
    /// them at a new revision. Each later piece becomes a new passage at revision 1, with the id
    /// of its start; `cut` must not start one where a passage is. No pieces leave the passage as
    /// it is.
    ///
    /// The track's speakers become those its passages name, with `mic` always on the
    /// microphone: each is saved, and every other speaker of the track goes, except `call-1` on a
    /// call whose passages name nobody.
    ///
    /// Without `force`, a track diarized before keeps its diarization: nothing changes, and the
    /// answer has what is stored.
    pub fn record_track_diarization(
        &mut self,
        track: Track,
        write: &TrackWrite,
        cut: impl Fn(&StoredPassage, &dyn Fn(u64) -> bool) -> Vec<Draft>,
    ) -> rusqlite::Result<TrackStored> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !write.force {
            if let Some(diarized) = diarized(&tx, track)? {
                return Ok(TrackStored {
                    diarized,
                    changed: Vec::new(),
                    removed: Vec::new(),
                });
            }
        }
        let highest: Option<i64> =
            tx.query_row("SELECT MAX(epoch) FROM speaker_epochs", [], |row| {
                row.get(0)
            })?;
        let epoch = highest.map_or(0, to_u64) + 1;
        tx.execute(
            "INSERT INTO speaker_epochs (epoch, track, engine, opened_at, feed_from, reason)
             VALUES (?1, ?2, ?3, ?4, 0, ?5)",
            params![
                to_i64(epoch),
                track.as_str(),
                write.engine,
                to_i64(wall_ms()),
                write.reason
            ],
        )?;
        tx.execute(
            "DELETE FROM speaker_turns WHERE track = ?1",
            [track.as_str()],
        )?;
        let batch = LabelBatch {
            map: write
                .map
                .iter()
                .map(|(label, speaker)| MapRow {
                    epoch,
                    label: label.clone(),
                    speaker: speaker.clone(),
                    how: write.reason.clone(),
                })
                .collect(),
            turns: write
                .turns
                .iter()
                .map(|t| TurnRow {
                    speaker: t.speaker.clone(),
                    start: t.start,
                    end: Some(t.end),
                    epoch,
                })
                .collect(),
            ..LabelBatch::default()
        };
        Self::write_labels(&tx, track, &batch)?;
        let mut changed = Vec::new();
        // The ids the track's passages name.
        let mut named = std::collections::BTreeSet::new();
        // An error reads as taken: no cut there, rather than a write that fails.
        let taken = |start: u64| has_passage(&tx, &passage_id(track, start)).unwrap_or(true);
        for stored in query_passages(&tx, "WHERE track = ?1", [track.as_str()])? {
            let pieces = cut(&stored, &taken);
            let mut passage = stored.passage;
            let Some((first, rest)) = pieces.split_first() else {
                named.extend(passage.speaker.clone());
                continue;
            };
            if passage.speaker != first.speaker
                || passage.end != first.end
                || passage.text != first.text
                || stored.tokens != first.tokens
            {
                passage.speaker = first.speaker.clone();
                passage.end = first.end;
                passage.text = first.text.clone();
                passage.revision += 1;
                rewrite_passage(&tx, &passage, &first.tokens)?;
                changed.push(passage.clone());
            }
            named.extend(passage.speaker.clone());
            for piece in rest {
                let new = StoredPassage {
                    passage: Passage {
                        id: passage_id(track, piece.start),
                        track,
                        speaker: piece.speaker.clone(),
                        start: piece.start,
                        end: piece.end,
                        text: piece.text.clone(),
                        revision: 1,
                        dictation: passage.dictation,
                        language: passage.language.clone(),
                    },
                    tokens: piece.tokens.clone(),
                };
                // Without OR REPLACE: a piece on a stored passage's id fails the whole run.
                write_passage(&tx, "INSERT", &new)?;
                named.extend(new.passage.speaker.clone());
                changed.push(new.passage);
            }
        }
        changed.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.id.cmp(&b.id)));
        named.retain(|id| speaker_track(id) == Some(track));
        if track == Track::Mic {
            named.insert(crate::pipeline::speaker_of(Track::Mic).id);
        }
        let voices = match track {
            Track::Mic => 1 + named.iter().filter(|id| mic_number(id).is_some()).count() as u64,
            Track::Call => named.len().max(1) as u64,
        };
        let removed = save_track_speakers(&tx, track, &named)?;
        let generation = meta_number(&tx, &generation_key(track))?.unwrap_or(0) + 1;
        let set = |key: &str, value: Option<String>| -> rusqlite::Result<()> {
            match value {
                Some(value) => tx.execute(
                    "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
                    params![key, value],
                ),
                None => tx.execute("DELETE FROM meta WHERE key = ?1", [key]),
            }
            .map(drop)
        };
        set(diarized_key(track), Some(voices.to_string()))?;
        set(&generation_key(track), Some(generation.to_string()))?;
        set(&engine_key(track), Some(write.engine.clone()))?;
        set(&model_key(track), write.model.clone())?;
        if track == Track::Call {
            set(LABELLED_KEY, Some("1".into()))?;
        }
        tx.commit()?;
        Ok(TrackStored {
            diarized: TrackDiarized {
                voices,
                engine: Some(write.engine.clone()),
                model: write.model.clone(),
                generation,
            },
            changed,
            removed,
        })
    }

    /// Whether a passage with this id is stored.
    pub fn has_passage(&self, id: &str) -> rusqlite::Result<bool> {
        has_passage(&self.conn, id)
    }

    /// Ends the call's speaker turns at `at_ms`, for a stream that stopped: open turns and turns
    /// past it end there, and turns that start at or after it go, since the next stream hears
    /// that audio again.
    pub fn close_open_turns(&mut self, at_ms: u64) -> rusqlite::Result<()> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "DELETE FROM speaker_turns WHERE track = 'call' AND start >= ?1",
            [to_i64(at_ms)],
        )?;
        tx.execute(
            r#"UPDATE speaker_turns SET "end" = ?1
               WHERE track = 'call' AND ("end" IS NULL OR "end" > ?1)"#,
            [to_i64(at_ms)],
        )?;
        tx.commit()
    }

    /// Stores segments from one stream session, and how far the session answered, at once.
    pub fn store_segments(
        &mut self,
        track: Track,
        epoch: u64,
        rows: &[StoredSegment],
        answered_ms: u64,
    ) -> rusqlite::Result<()> {
        self.store_answers(&LabelBatch::default(), track, epoch, rows, answered_ms)
    }

    /// Stores what a stream session answered: the ids of new labels, its segments and how far
    /// it answered, at once, so a failed write stores none of it and uses up no id.
    pub fn store_answers(
        &mut self,
        labels: &LabelBatch,
        track: Track,
        epoch: u64,
        rows: &[StoredSegment],
        answered_ms: u64,
    ) -> rusqlite::Result<()> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        Self::write_labels(&tx, Track::Call, labels)?;
        for s in rows {
            tx.execute(
                r#"INSERT OR REPLACE INTO stream_segments
                   (track, epoch, n, label, text, start, "end", timed)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)"#,
                params![
                    track.as_str(),
                    to_i64(epoch),
                    to_i64(s.n),
                    s.label,
                    s.text,
                    to_i64(s.start),
                    to_i64(s.end),
                    s.timed
                ],
            )?;
        }
        raise(&tx, &answered_key(track), answered_ms)?;
        tx.commit()
    }

    /// Writes the rows of a label batch for `track` inside a transaction.
    fn write_labels(
        tx: &rusqlite::Transaction<'_>,
        track: Track,
        batch: &LabelBatch,
    ) -> rusqlite::Result<()> {
        for row in &batch.map {
            tx.execute(
                "INSERT OR REPLACE INTO speaker_map (epoch, label, speaker, how) VALUES (?1, ?2, ?3, ?4)",
                params![to_i64(row.epoch), row.label, row.speaker, row.how],
            )?;
        }
        for turn in &batch.turns {
            tx.execute(
                r#"INSERT INTO speaker_turns (track, speaker, start, "end", epoch)
                   VALUES (?1, ?2, ?3, ?4, ?5)
                   ON CONFLICT (track, speaker, start) DO UPDATE SET
                       "end" = COALESCE(excluded."end", speaker_turns."end")"#,
                params![
                    track.as_str(),
                    turn.speaker,
                    to_i64(turn.start),
                    turn.end.map(to_i64),
                    to_i64(turn.epoch)
                ],
            )?;
        }
        if let Some(settled) = batch.settled {
            raise(tx, SETTLED_KEY, settled)?;
        }
        if batch.finished {
            tx.execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, '1')",
                [LABELLED_KEY],
            )?;
        }
        Ok(())
    }

    /// The stored segments of `track` that overlap `[from_ms, to_ms)`, in the order they came.
    pub fn segments(
        &self,
        track: Track,
        from_ms: u64,
        to_ms: u64,
    ) -> rusqlite::Result<Vec<StoredSegment>> {
        self.query_segments(
            r#"WHERE track = ?1 AND start < ?3 AND "end" > ?2"#,
            params![track.as_str(), to_i64(from_ms), to_i64(to_ms)],
        )
    }

    /// The stored segments of `track` that came after `(epoch, n)`, in the order they came.
    pub fn segments_after(
        &self,
        track: Track,
        epoch: u64,
        n: u64,
    ) -> rusqlite::Result<Vec<StoredSegment>> {
        self.query_segments(
            "WHERE track = ?1 AND (epoch > ?2 OR (epoch = ?2 AND n > ?3))",
            params![track.as_str(), to_i64(epoch), to_i64(n)],
        )
    }

    /// Where the last stored segment of `track` ends, in meeting ms: how far the stream
    /// demonstrably answered.
    pub fn segments_end(&self, track: Track) -> rusqlite::Result<Option<u64>> {
        self.conn
            .query_row(
                r#"SELECT MAX("end") FROM stream_segments WHERE track = ?1"#,
                params![track.as_str()],
                |row| row.get::<_, Option<i64>>(0),
            )
            .map(|end| end.map(to_u64))
    }

    fn query_segments(
        &self,
        filter: &str,
        args: impl rusqlite::Params,
    ) -> rusqlite::Result<Vec<StoredSegment>> {
        let mut statement = self.conn.prepare(&format!(
            r#"SELECT track, epoch, n, label, text, start, "end", timed FROM stream_segments
               {filter} ORDER BY epoch, n"#
        ))?;
        let rows = statement.query_map(args, |row| {
            let track: String = row.get(0)?;
            Ok(StoredSegment {
                track: Track::parse(&track).unwrap_or(Track::Mic),
                epoch: to_u64(row.get(1)?),
                n: to_u64(row.get(2)?),
                label: row.get(3)?,
                text: row.get(4)?,
                start: to_u64(row.get(5)?),
                end: to_u64(row.get(6)?),
                timed: row.get(7)?,
            })
        })?;
        rows.collect()
    }

    /// Drops the segments of a session that start at or after `from_ms`: a session that broke
    /// off is fed again from there.
    pub fn drop_segments_from(
        &mut self,
        track: Track,
        epoch: u64,
        from_ms: u64,
    ) -> rusqlite::Result<()> {
        self.conn.execute(
            "DELETE FROM stream_segments WHERE track = ?1 AND epoch = ?2 AND start >= ?3",
            params![track.as_str(), to_i64(epoch), to_i64(from_ms)],
        )?;
        Ok(())
    }

    /// Call passages without a speaker that start at or after `from_ms` and end by `to_ms`, by
    /// start.
    pub fn null_call_passages(
        &self,
        from_ms: u64,
        to_ms: u64,
    ) -> rusqlite::Result<Vec<StoredPassage>> {
        // The pipeline asks every step, so the store filters rather than reading every passage.
        self.query_passages(
            r#"WHERE track = 'call' AND speaker IS NULL AND start >= ?1 AND "end" <= ?2"#,
            params![to_i64(from_ms), to_i64(to_ms)],
        )
    }

    /// Every passage, in the order of their start.
    pub fn passages(&self) -> rusqlite::Result<Vec<StoredPassage>> {
        self.query_passages("", [])
    }

    fn query_passages(
        &self,
        filter: &str,
        args: impl rusqlite::Params,
    ) -> rusqlite::Result<Vec<StoredPassage>> {
        query_passages(&self.conn, filter, args)
    }

    /// Replaces a passage's dictation flag, revision, speaker and text.
    pub fn update_passage(&self, passage: &Passage) -> rusqlite::Result<()> {
        update_passage(&self.conn, passage)
    }

    pub fn save_speaker(&self, speaker: &Speaker) -> rusqlite::Result<()> {
        self.save_json("speakers", &speaker.id, speaker)
    }

    /// Every stored speaker, by id.
    pub fn speakers(&self) -> rusqlite::Result<Vec<Speaker>> {
        let mut statement = self.conn.prepare("SELECT data FROM speakers ORDER BY id")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        let mut speakers = Vec::new();
        for data in rows {
            if let Ok(speaker) = serde_json::from_str(&data?) {
                speakers.push(speaker);
            }
        }
        Ok(speakers)
    }

    pub fn save_mark(&self, mark: &Mark) -> rusqlite::Result<()> {
        self.save_json("marks", &mark.id, mark)
    }

    fn save_json(
        &self,
        table: &str,
        id: &str,
        value: &impl serde::Serialize,
    ) -> rusqlite::Result<()> {
        let data = serde_json::to_string(value).expect("protocol types serialize");
        self.conn.execute(
            &format!("INSERT OR REPLACE INTO {table} (id, data) VALUES (?1, ?2)"),
            params![id, data],
        )?;
        Ok(())
    }

    /// The marks stored so far, in the order of their time.
    pub fn marks(&self) -> rusqlite::Result<Vec<Mark>> {
        let mut statement = self.conn.prepare("SELECT data FROM marks")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        let mut marks: Vec<Mark> = Vec::new();
        for data in rows {
            if let Ok(mark) = serde_json::from_str(&data?) {
                marks.push(mark);
            }
        }
        marks.sort_by(|a: &Mark, b: &Mark| a.at.cmp(&b.at).then_with(|| a.id.cmp(&b.id)));
        Ok(marks)
    }

    /// The keys of the events already in the event log, with their sequence numbers.
    pub fn emitted(&self) -> rusqlite::Result<HashMap<String, u64>> {
        let mut statement = self.conn.prepare("SELECT key, seq FROM emitted")?;
        let rows = statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, to_u64(row.get(1)?)))
        })?;
        rows.collect()
    }

    pub fn record_emitted(&self, key: &str, seq: u64) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO emitted (key, seq) VALUES (?1, ?2)",
            params![key, to_i64(seq)],
        )?;
        Ok(())
    }

    /// Makes the emitted keys exactly `keys`: what the event log holds for this meeting.
    pub fn set_emitted(&mut self, keys: &HashMap<String, u64>) -> rusqlite::Result<()> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("DELETE FROM emitted", [])?;
        {
            let mut insert = tx.prepare("INSERT INTO emitted (key, seq) VALUES (?1, ?2)")?;
            for (key, seq) in keys {
                insert.execute(params![key, to_i64(*seq)])?;
            }
        }
        tx.commit()
    }

    /// The end of the recording, once the pipeline saw it, and what came of it.
    pub fn outcome(&self) -> rusqlite::Result<Option<Outcome>> {
        read_outcome(&self.conn)
    }

    pub fn set_outcome(&mut self, outcome: &Outcome) -> rusqlite::Result<()> {
        self.store_outcome(outcome, None)
    }

    /// Saves the outcome of a meeting taken up again after it failed together with the number
    /// of that try ([`RETRIES_KEY`]), so a crash never leaves one without the other.
    pub fn set_retry_outcome(&mut self, outcome: &Outcome, tries: u64) -> rusqlite::Result<()> {
        self.store_outcome(outcome, Some(tries))
    }

    fn store_outcome(&mut self, outcome: &Outcome, tries: Option<u64>) -> rusqlite::Result<()> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let set = |key: &str, value: Option<String>| -> rusqlite::Result<()> {
            match value {
                Some(value) => tx.execute(
                    "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
                    params![key, value],
                ),
                None => tx.execute("DELETE FROM meta WHERE key = ?1", [key]),
            }
            .map(drop)
        };
        set("state", Some(outcome.state.as_str().to_owned()))?;
        set("at", Some(outcome.at.to_string()))?;
        set("endedAt", Some(outcome.ended_at.to_string()))?;
        set("reason", outcome.reason.clone())?;
        set("doneAt", outcome.done_at.map(|t| t.to_string()))?;
        if let Some(tries) = tries {
            set(RETRIES_KEY, Some(tries.to_string()))?;
        }
        tx.commit()
    }
}

/// How far `track` is transcribed, in meeting samples, read without creating the file: 0 for a
/// meeting without a readable `transcript.db`.
pub fn stored_cursor(meeting_dir: &Path, track: Track) -> u64 {
    let Some(conn) = open_existing(meeting_dir) else {
        return 0;
    };
    conn.query_row(
        "SELECT cursor FROM progress WHERE track = ?1",
        [track.as_str()],
        |row| row.get::<_, i64>(0),
    )
    .map_or(0, to_u64)
}

/// The outcome stored in a meeting folder's `transcript.db`, without creating the file.
pub fn stored_outcome(meeting_dir: &Path) -> Option<Outcome> {
    let path = meeting_dir.join(FILE_NAME);
    if !path.is_file() {
        return None;
    }
    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    conn.busy_timeout(Duration::from_secs(2)).ok()?;
    read_outcome(&conn).ok().flatten()
}

/// The voices a microphone split left ([`SPLIT_KEY`]), read without creating the file: `None`
/// before a split, and for a meeting without a readable `transcript.db`.
pub fn stored_split_voices(meeting_dir: &Path) -> Option<u64> {
    let conn = open_existing(meeting_dir)?;
    meta_number(&conn, SPLIT_KEY).ok()?
}

/// The generation of `track`'s stored diarization ([`generation_key`]; 0 for a split stored
/// before Voice counted them), read without creating the file: `None` before one, and for a
/// meeting without a readable `transcript.db`.
pub fn stored_diarized(meeting_dir: &Path, track: Track) -> Option<u64> {
    let conn = open_existing(meeting_dir)?;
    meta_number(&conn, diarized_key(track)).ok()??;
    Some(
        meta_number(&conn, &generation_key(track))
            .ok()
            .flatten()
            .unwrap_or(0),
    )
}

/// A meeting folder's `transcript.db`, when it exists: never created here.
fn open_existing(meeting_dir: &Path) -> Option<Connection> {
    let path = meeting_dir.join(FILE_NAME);
    if !path.is_file() {
        return None;
    }
    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    conn.busy_timeout(Duration::from_secs(2)).ok()?;
    Some(conn)
}

/// A track's stored diarization, read with `conn`, which may be a transaction.
fn diarized(conn: &Connection, track: Track) -> rusqlite::Result<Option<TrackDiarized>> {
    let Some(voices) = meta_number(conn, diarized_key(track))? else {
        return Ok(None);
    };
    let text = |key: &str| -> rusqlite::Result<Option<String>> {
        conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional()
    };
    Ok(Some(TrackDiarized {
        voices,
        engine: text(&engine_key(track))?,
        model: text(&model_key(track))?,
        generation: meta_number(conn, &generation_key(track))?.unwrap_or(0),
    }))
}

/// The speaker event of a speaker id: `mic` "You", `mic-N` "Microphone N", `call-N` "Speaker N".
pub(crate) fn speaker_for(id: &str) -> Option<Speaker> {
    Some(match speaker_track(id)? {
        Track::Mic if id == "mic" => crate::pipeline::speaker_of(Track::Mic),
        Track::Mic => crate::pipeline::mic_speaker(id),
        Track::Call => crate::pipeline::call_speaker(id),
    })
}

/// Saves the speakers `named` on `track`, and deletes every other speaker of the track, except
/// `call-1` on a call that names nobody. Returns the ids it deleted.
fn save_track_speakers(
    conn: &Connection,
    track: Track,
    named: &BTreeSet<String>,
) -> rusqlite::Result<Vec<String>> {
    for id in named {
        if let Some(speaker) = speaker_for(id) {
            let data = serde_json::to_string(&speaker).expect("protocol types serialize");
            conn.execute(
                "INSERT OR REPLACE INTO speakers (id, data) VALUES (?1, ?2)",
                params![id, data],
            )?;
        }
    }
    let call_1 = crate::pipeline::speaker_of(Track::Call).id;
    let keep_call_1 = track == Track::Call && named.is_empty();
    let ids: Vec<String> = {
        let mut statement = conn.prepare("SELECT id FROM speakers ORDER BY id")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let stale: Vec<String> = ids
        .into_iter()
        .filter(|id| {
            speaker_track(id) == Some(track)
                && !named.contains(id)
                && !(keep_call_1 && *id == call_1)
        })
        .collect();
    for id in &stale {
        conn.execute("DELETE FROM speakers WHERE id = ?1", [id])?;
    }
    Ok(stale)
}

fn read_outcome(conn: &Connection) -> rusqlite::Result<Option<Outcome>> {
    let has_meta: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta')",
        [],
        |row| row.get(0),
    )?;
    if !has_meta {
        return Ok(None);
    }
    let mut statement = conn.prepare("SELECT key, value FROM meta")?;
    let meta: HashMap<String, String> = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let number = |key: &str| meta.get(key).and_then(|v| v.parse::<u64>().ok());
    let Some(state) = meta.get("state").and_then(|s| MeetingState::parse(s)) else {
        return Ok(None);
    };
    Ok(Some(Outcome {
        state,
        at: number("at").unwrap_or(0),
        ended_at: number("endedAt").unwrap_or(0),
        reason: meta.get("reason").cloned(),
        done_at: number("doneAt"),
    }))
}

fn query_passages(
    conn: &Connection,
    filter: &str,
    args: impl rusqlite::Params,
) -> rusqlite::Result<Vec<StoredPassage>> {
    let mut statement = conn.prepare(&format!(
        r#"SELECT id, track, speaker, start, "end", text, revision, dictation, language, tokens
           FROM passages {filter} ORDER BY start, track"#
    ))?;
    let rows = statement.query_map(args, |row| {
        let track: String = row.get(1)?;
        let tokens: Option<String> = row.get(9)?;
        Ok(StoredPassage {
            passage: Passage {
                id: row.get(0)?,
                track: Track::parse(&track).unwrap_or(Track::Mic),
                speaker: row.get(2)?,
                start: to_u64(row.get(3)?),
                end: to_u64(row.get(4)?),
                text: row.get(5)?,
                revision: to_u64(row.get(6)?),
                dictation: row.get(7)?,
                language: row.get(8)?,
            },
            tokens: tokens.as_deref().map(decode_tokens).unwrap_or_default(),
        })
    })?;
    rows.collect()
}

fn update_passage(conn: &Connection, passage: &Passage) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE passages SET dictation = ?2, revision = ?3, speaker = ?4, text = ?5 WHERE id = ?1",
        params![
            passage.id,
            passage.dictation,
            to_i64(passage.revision),
            passage.speaker,
            passage.text
        ],
    )?;
    Ok(())
}

/// Gives a passage the speaker, end, text, revision and word timings of a cut.
fn rewrite_passage(conn: &Connection, passage: &Passage, tokens: &[Token]) -> rusqlite::Result<()> {
    conn.execute(
        r#"UPDATE passages SET speaker = ?2, "end" = ?3, text = ?4, revision = ?5, tokens = ?6
           WHERE id = ?1"#,
        params![
            passage.id,
            passage.speaker,
            to_i64(passage.end),
            passage.text,
            to_i64(passage.revision),
            stored_tokens(tokens)
        ],
    )?;
    Ok(())
}

fn has_passage(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM passages WHERE id = ?1)",
        [id],
        |row| row.get(0),
    )
}

/// A meta value that holds a number, read with `conn`, which may be a transaction.
fn meta_number(conn: &Connection, key: &str) -> rusqlite::Result<Option<u64>> {
    let value: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional()?;
    Ok(value.and_then(|v| v.parse().ok()))
}

fn wall_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Sets a numeric meta value unless the stored one is higher; returns what it holds now.
fn raise(conn: &Connection, key: &str, value: u64) -> rusqlite::Result<u64> {
    let stored: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional()?;
    let stored = stored.and_then(|v| v.parse::<u64>().ok());
    if stored.is_some_and(|s| s >= value) {
        return Ok(stored.unwrap_or(value));
    }
    conn.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
        params![key, value.to_string()],
    )?;
    Ok(value)
}

fn insert_passage(tx: &rusqlite::Transaction<'_>, p: &StoredPassage) -> rusqlite::Result<()> {
    write_passage(tx, "INSERT OR REPLACE", p)
}

/// Writes a whole passage row with `verb`, `INSERT` or `INSERT OR REPLACE`.
fn write_passage(conn: &Connection, verb: &str, p: &StoredPassage) -> rusqlite::Result<()> {
    let passage = &p.passage;
    let tokens = stored_tokens(&p.tokens);
    conn.execute(
        &format!(
            r#"{verb} INTO passages
               (id, track, speaker, start, "end", text, revision, dictation, language, tokens)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)"#
        ),
        params![
            passage.id,
            passage.track.as_str(),
            passage.speaker,
            to_i64(passage.start),
            to_i64(passage.end),
            passage.text,
            to_i64(passage.revision),
            passage.dictation,
            passage.language,
            tokens
        ],
    )?;
    Ok(())
}

/// A passage's `tokens` column: `NULL` without word timings.
fn stored_tokens(tokens: &[Token]) -> Option<String> {
    (!tokens.is_empty()).then(|| encode_tokens(tokens))
}

/// Ownkey's token format: `[[text, start, end], ...]` in seconds, rounded to 10 ms.
fn encode_tokens(tokens: &[Token]) -> String {
    let round = |s: f64| (s * 100.0).round() / 100.0;
    let list: Vec<Value> = tokens
        .iter()
        .map(|t| serde_json::json!([t.text, round(t.start), round(t.end)]))
        .collect();
    Value::Array(list).to_string()
}

fn decode_tokens(text: &str) -> Vec<Token> {
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| {
            Some(Token {
                text: item.get(0)?.as_str()?.to_owned(),
                start: item.get(1)?.as_f64()?,
                end: item.get(2)?.as_f64()?,
            })
        })
        .collect()
}

fn to_i64(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn to_u64(value: i64) -> u64 {
    u64::try_from(value).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn passage(track: Track, start: u64, text: &str) -> StoredPassage {
        StoredPassage {
            passage: Passage {
                id: String::new(),
                track,
                speaker: Some("mic".into()),
                start,
                end: start + 1000,
                text: text.into(),
                revision: 1,
                dictation: false,
                language: None,
            },
            tokens: vec![Token {
                text: " Hi".into(),
                start: start as f64 / 1000.0,
                end: start as f64 / 1000.0 + 0.123,
            }],
        }
    }

    #[test]
    fn windows_move_the_cursor_with_their_passages() {
        let tmp = TempDir::new("transcript");
        let mut t = Transcript::open(tmp.path()).unwrap();
        assert_eq!(t.cursor(Track::Mic).unwrap(), 0);
        let stored = t
            .commit_window(
                Track::Mic,
                0,
                48_000,
                "pause",
                vec![passage(Track::Mic, 1_000, "a")],
            )
            .unwrap()
            .unwrap();
        assert_eq!(stored[0].passage.id, "mic-000001000");
        assert_eq!(t.cursor(Track::Mic).unwrap(), 48_000);
        assert_eq!(t.cursor(Track::Call).unwrap(), 0);
        // A second pipeline with an old cursor changes nothing.
        assert!(t
            .commit_window(
                Track::Mic,
                0,
                10,
                "pause",
                vec![passage(Track::Mic, 2_000, "b")]
            )
            .unwrap()
            .is_none());
        // A start that is taken moves on by a millisecond.
        let stored = t
            .commit_window(
                Track::Mic,
                48_000,
                96_000,
                "silence",
                vec![passage(Track::Mic, 1_000, "c")],
            )
            .unwrap()
            .unwrap();
        assert_eq!(stored[0].passage.id, "mic-000001001");
        drop(t);

        let t = Transcript::open(tmp.path()).unwrap();
        assert_eq!(t.cursor(Track::Mic).unwrap(), 96_000);
        let all = t.passages().unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].passage.text, "a");
        assert_eq!(all[0].tokens[0].text, " Hi");
        assert!(
            (all[0].tokens[0].end - 1.12).abs() < 1e-9,
            "rounded to 10 ms"
        );
    }

    #[test]
    fn call_passages_without_a_speaker_by_time() {
        let tmp = TempDir::new("transcript-unlabelled");
        let mut t = Transcript::open(tmp.path()).unwrap();
        let with = |track: Track, start: u64, speaker: Option<&str>| {
            let mut p = passage(track, start, "x");
            p.passage.speaker = speaker.map(str::to_owned);
            p
        };
        t.commit_window(
            Track::Call,
            0,
            160_000,
            "pause",
            vec![
                with(Track::Call, 0, None),
                with(Track::Call, 2_000, Some("call-1")),
                with(Track::Call, 4_000, None),
            ],
        )
        .unwrap()
        .unwrap();
        t.commit_window(
            Track::Mic,
            0,
            160_000,
            "pause",
            vec![with(Track::Mic, 0, None)],
        )
        .unwrap()
        .unwrap();
        let starts = |from: u64, to: u64| -> Vec<u64> {
            t.null_call_passages(from, to)
                .unwrap()
                .iter()
                .map(|p| p.passage.start)
                .collect()
        };
        assert_eq!(starts(0, u64::MAX), [0, 4_000]);
        assert_eq!(starts(1, u64::MAX), [4_000], "from its start on");
        assert_eq!(starts(0, 4_999), [0], "ending by the limit");
        let found = t.null_call_passages(0, u64::MAX).unwrap();
        assert_eq!(found[0].tokens[0].text, " Hi");
    }

    fn row(speaker: &str, start: u64, end: Option<u64>, epoch: u64) -> TurnRow {
        TurnRow {
            speaker: speaker.into(),
            start,
            end,
            epoch,
        }
    }

    #[test]
    fn speaker_turns_open_close_and_end_at_the_settled_position() {
        let tmp = TempDir::new("transcript-turns");
        let mut t = Transcript::open(tmp.path()).unwrap();
        assert_eq!(t.next_epoch().unwrap(), 1);
        assert_eq!(
            t.open_epoch(Track::Call, "nemotron", 0, "start").unwrap(),
            1
        );
        assert_eq!(t.open_epoch(Track::Mic, "mistral", 0, "start").unwrap(), 2);
        t.record_labels(&LabelBatch {
            map: vec![MapRow {
                epoch: 1,
                label: "0".into(),
                speaker: "call-1".into(),
                how: "new".into(),
            }],
            turns: vec![row("call-1", 1_000, None, 1), row("call-2", 5_000, None, 1)],
            settled: Some(6_000),
            finished: false,
        })
        .unwrap();
        assert_eq!(t.meta_get(LABELLED_KEY).unwrap(), None);
        // The open turn ends at the settled position.
        let turns = t.turns(Track::Call, 0, 10_000).unwrap();
        assert_eq!(
            turns,
            vec![
                Turn {
                    speaker: "call-1".into(),
                    start: 1_000,
                    end: 6_000
                },
                Turn {
                    speaker: "call-2".into(),
                    start: 5_000,
                    end: 6_000
                },
            ]
        );
        // Closing a turn fills its end; a lower settled position is ignored.
        t.record_labels(&LabelBatch {
            turns: vec![row("call-1", 1_000, Some(4_000), 1)],
            settled: Some(5_500),
            ..LabelBatch::default()
        })
        .unwrap();
        assert_eq!(t.meta_u64(SETTLED_KEY).unwrap(), Some(6_000));
        assert_eq!(t.turns(Track::Call, 4_500, 10_000).unwrap().len(), 1);
        assert_eq!(t.turns(Track::Call, 0, 10_000).unwrap()[0].end, 4_000);
        assert_eq!(t.speaker_map().unwrap()[&(1, "0".into())], "call-1");
        assert_eq!(t.highest_speaker_number().unwrap(), 1);
        // The last batch of a stopped meeting marks its labels done, even with nothing else.
        let done = LabelBatch {
            finished: true,
            ..LabelBatch::default()
        };
        assert!(!done.is_empty());
        t.record_labels(&done).unwrap();
        assert_eq!(t.meta_get(LABELLED_KEY).unwrap().as_deref(), Some("1"));

        // A stream that stopped at 4.5 s: turns past it end there, later ones go.
        t.record_labels(&LabelBatch {
            turns: vec![
                row("call-3", 4_700, Some(5_200), 1),
                row("call-4", 3_000, Some(6_000), 1),
            ],
            ..LabelBatch::default()
        })
        .unwrap();
        t.close_open_turns(4_500).unwrap();
        let turns = t.turns(Track::Call, 0, 10_000).unwrap();
        assert_eq!(turns.len(), 2, "{turns:?}");
        assert_eq!((turns[0].speaker.as_str(), turns[0].end), ("call-1", 4_000));
        assert_eq!((turns[1].speaker.as_str(), turns[1].end), ("call-4", 4_500));
        assert_eq!(t.epochs().unwrap()[0].reason, "start");
        assert_eq!(t.epochs().unwrap()[1].track, Track::Mic);
        assert_eq!(t.next_epoch().unwrap(), 3);
    }

    #[test]
    fn speaker_ids_and_meta() {
        let tmp = TempDir::new("transcript-speakers");
        let t = Transcript::open(tmp.path()).unwrap();
        for id in ["call-10", "mic", "call-2", "call-1"] {
            t.save_speaker(&Speaker {
                id: id.into(),
                track: if id == "mic" { Track::Mic } else { Track::Call },
                label: id.into(),
            })
            .unwrap();
        }
        assert_eq!(t.speaker_ids().unwrap(), ["call-1", "call-2", "call-10"]);
        assert_eq!(t.highest_speaker_number().unwrap(), 10);
        assert_eq!(t.meta_get(MODE_KEY).unwrap(), None);
        t.meta_set(MODE_KEY, "nemotron").unwrap();
        assert_eq!(t.meta_get(MODE_KEY).unwrap().as_deref(), Some("nemotron"));
        assert_eq!(t.meta_raise("x", 5).unwrap(), 5);
        assert_eq!(t.meta_raise("x", 3).unwrap(), 5);
        assert_eq!(call_number("call-7"), Some(7));
        assert_eq!(call_number("call-0"), None);
        assert_eq!(call_number("mic"), None);
        assert!(!t.has_passage_on(Track::Call).unwrap());
    }

    #[test]
    fn stream_segments_by_time_and_after_a_mark() {
        let tmp = TempDir::new("transcript-segments");
        let mut t = Transcript::open(tmp.path()).unwrap();
        let segment = |epoch: u64, n: u64, start: u64| StoredSegment {
            track: Track::Call,
            epoch,
            n,
            label: Some("s1".into()),
            text: format!("w{start}"),
            start,
            end: start + 500,
            timed: false,
        };
        t.store_segments(
            Track::Call,
            1,
            &[segment(1, 0, 0), segment(1, 1, 1_000), segment(1, 2, 2_000)],
            2_000,
        )
        .unwrap();
        assert_eq!(t.meta_u64(&answered_key(Track::Call)).unwrap(), Some(2_000));
        assert_eq!(t.segments(Track::Call, 900, 1_600).unwrap().len(), 1);
        assert_eq!(t.segments(Track::Mic, 0, 9_000).unwrap().len(), 0);
        let after: Vec<u64> = t
            .segments_after(Track::Call, 1, 0)
            .unwrap()
            .iter()
            .map(|s| s.n)
            .collect();
        assert_eq!(after, [1, 2]);
        // A session that broke off is fed again from where it answered.
        t.drop_segments_from(Track::Call, 1, 1_500).unwrap();
        t.store_segments(Track::Call, 2, &[segment(2, 0, 1_600)], 1_000)
            .unwrap();
        assert_eq!(
            t.meta_u64(&answered_key(Track::Call)).unwrap(),
            Some(2_000),
            "answered never moves back"
        );
        let all = t.segments_after(Track::Call, 0, 0).unwrap();
        let keys: Vec<(u64, u64)> = all.iter().map(|s| (s.epoch, s.n)).collect();
        assert_eq!(keys, [(1, 0), (1, 1), (2, 0)]);
        assert_eq!(all[2].text, "w1600");
    }

    fn draft_of(stored: &StoredPassage, speaker: Option<&str>) -> Draft {
        Draft {
            start: stored.passage.start,
            end: stored.passage.end,
            text: stored.passage.text.clone(),
            tokens: stored.tokens.clone(),
            speaker: speaker.map(str::to_owned),
        }
    }

    #[test]
    fn a_track_s_diarization_replaces_its_turns_passages_and_speakers_at_once() {
        let tmp = TempDir::new("transcript-diarized");
        let mut t = Transcript::open(tmp.path()).unwrap();
        let call = |start: u64| {
            let mut p = passage(Track::Call, start, "x");
            p.passage.speaker = Some("call-1".into());
            p
        };
        t.commit_window(Track::Call, 0, 160_000, "pause", vec![call(0), call(2_000)])
            .unwrap()
            .unwrap();
        for id in ["mic", "call-1", "call-4"] {
            t.save_speaker(&speaker_for(id).unwrap()).unwrap();
        }
        t.record_labels(&LabelBatch {
            turns: vec![row("call-4", 0, Some(900), 1)],
            ..LabelBatch::default()
        })
        .unwrap();
        assert_eq!(t.diarized(Track::Call).unwrap(), None);
        let write = TrackWrite {
            map: vec![("A".into(), "call-1".into()), ("B".into(), "call-2".into())],
            turns: vec![
                Turn {
                    speaker: "call-1".into(),
                    start: 0,
                    end: 1_000,
                },
                Turn {
                    speaker: "call-2".into(),
                    start: 2_000,
                    end: 3_000,
                },
            ],
            engine: "pyannote".into(),
            model: Some("precision-3".into()),
            reason: DIARIZE_REASON.into(),
            force: false,
        };
        let by_start = |stored: &StoredPassage, _: &dyn Fn(u64) -> bool| {
            let speaker = if stored.passage.start == 0 {
                "call-1"
            } else {
                "call-2"
            };
            vec![draft_of(stored, Some(speaker))]
        };
        let stored = t
            .record_track_diarization(Track::Call, &write, by_start)
            .unwrap();
        let diarized = TrackDiarized {
            voices: 2,
            engine: Some("pyannote".into()),
            model: Some("precision-3".into()),
            generation: 1,
        };
        assert_eq!(stored.diarized, diarized);
        assert_eq!(stored.removed, ["call-4"]);
        let changed: Vec<(&str, Option<&str>, u64)> = stored
            .changed
            .iter()
            .map(|p| (p.id.as_str(), p.speaker.as_deref(), p.revision))
            .collect();
        assert_eq!(changed, [("call-000002000", Some("call-2"), 2)]);
        let ids: Vec<String> = t.speakers().unwrap().into_iter().map(|s| s.id).collect();
        assert_eq!(ids, ["call-1", "call-2", "mic"]);
        let turns = t.turns(Track::Call, 0, u64::MAX).unwrap();
        assert_eq!(turns.len(), 2, "the live turns went: {turns:?}");
        assert_eq!(t.meta_get(LABELLED_KEY).unwrap().as_deref(), Some("1"));
        assert_eq!(t.diarized(Track::Call).unwrap(), Some(diarized.clone()));
        assert_eq!(stored_diarized(tmp.path(), Track::Call), Some(1));
        assert_eq!(stored_diarized(tmp.path(), Track::Mic), None);
        let epoch = t.epochs().unwrap().pop().unwrap();
        assert_eq!(
            (epoch.track, epoch.engine.as_str(), epoch.reason.as_str()),
            (Track::Call, "pyannote", "diarize")
        );

        // Without force, the stored result stays.
        let kept = t
            .record_track_diarization(Track::Call, &write, |_, _| panic!("no cut"))
            .unwrap();
        assert_eq!((kept.diarized, kept.changed.len()), (diarized, 0));

        // A forced run that names nobody keeps `call-1` alone, at the next generation, and
        // Nemotron has no model to store.
        let nobody = TrackWrite {
            map: Vec::new(),
            turns: Vec::new(),
            engine: "nemotron".into(),
            model: None,
            force: true,
            ..write
        };
        let stored = t
            .record_track_diarization(Track::Call, &nobody, |stored, _| {
                vec![draft_of(stored, None)]
            })
            .unwrap();
        assert_eq!(
            stored.diarized,
            TrackDiarized {
                voices: 1,
                engine: Some("nemotron".into()),
                model: None,
                generation: 2,
            }
        );
        assert_eq!(stored.removed, ["call-2"]);
        let ids: Vec<String> = t.speakers().unwrap().into_iter().map(|s| s.id).collect();
        assert_eq!(ids, ["call-1", "mic"]);
        assert!(t.turns(Track::Call, 0, u64::MAX).unwrap().is_empty());

        // The microphone keeps `mic`, and its result is a split's too.
        let mic = t
            .record_track_diarization(
                Track::Mic,
                &TrackWrite {
                    engine: "nemotron".into(),
                    reason: SPLIT_REASON.into(),
                    ..TrackWrite::default()
                },
                |_, _| Vec::new(),
            )
            .unwrap();
        assert_eq!(mic.diarized.voices, 1);
        assert_eq!(t.split_voices().unwrap(), Some(1));
        assert_eq!(stored_split_voices(tmp.path()), Some(1));
        assert_eq!(
            t.meta_get(&generation_key(Track::Mic)).unwrap().as_deref(),
            Some("1")
        );
        assert_eq!(speaker_track("mic-3"), Some(Track::Mic));
        assert_eq!(speaker_track("call-3"), Some(Track::Call));
        assert_eq!(speaker_track("you"), None);
    }

    #[test]
    fn emitted_keys_and_the_outcome_survive_a_reopen() {
        let tmp = TempDir::new("transcript-meta");
        let mut t = Transcript::open(tmp.path()).unwrap();
        assert_eq!(stored_outcome(tmp.path()), None);
        t.record_emitted("started", 3).unwrap();
        t.record_emitted("passage:mic-000000000:1", 4).unwrap();
        let outcome = Outcome {
            state: MeetingState::Done,
            at: 7_000,
            ended_at: 1_793_000_007_000,
            reason: Some("user".into()),
            done_at: Some(1_793_000_009_000),
        };
        t.set_outcome(&outcome).unwrap();
        drop(t);
        assert_eq!(stored_outcome(tmp.path()), Some(outcome));
        let mut t = Transcript::open(tmp.path()).unwrap();
        assert_eq!(t.emitted().unwrap().get("started"), Some(&3));
        let keep: HashMap<String, u64> = [("started".to_owned(), 3)].into();
        t.set_emitted(&keep).unwrap();
        assert_eq!(t.emitted().unwrap(), keep);
        assert_eq!(stored_outcome(&tmp.path().join("nothing")), None);
    }
}
