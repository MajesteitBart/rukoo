//! `transcript.db`: a meeting's passages, speakers and marks, how far each track is transcribed,
//! and which events already went into the event log, so a pipeline that starts again after a
//! crash or a quit continues where the last one stopped and sends nothing twice. Only the app
//! writes it; the recorder never opens it.

use crate::wall_ms;
use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::time::Duration;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::Value;
use voice_protocol::{passage_id, Mark, MeetingState, Passage, Speaker, Track};

use crate::segmentation::{Draft, Token};
use crate::speakers::turns::Turn;

pub const FILE_NAME: &str = "transcript.db";
/// New tables keep version 1 (`IF NOT EXISTS`): an older Voice ignores them but refuses a higher one.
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
/// `1` once a stopped meeting's call is labelled to its end: no later pipeline labels it.
pub const LABELLED_KEY: &str = "speakers.finished.call";
/// How many times a pipeline took up the meeting again after it had `failed`: the `n` in the keys of its later
/// `processing` and `failed` events, which Rukoo must see once per try.
pub const RETRIES_KEY: &str = "transcript.retries";
/// The `reason` of the `processing` outcome and event of a meeting transcribed again.
pub const RETRY_REASON: &str = "retry";
/// The `reason` of a microphone split's epoch in `speaker_epochs`.
pub const SPLIT_REASON: &str = "split";
/// The `reason` of a `speakers.diarize` epoch in `speaker_epochs`.
pub const DIARIZE_REASON: &str = "diarize";

/// The meta key with the voices a diarization left on `track`, set in the transaction that
/// stores its turns; without `force` it never happens again. A split and a diarization of the
/// microphone are one. With `part` `.gen` (1 for the first one stored, one more for each that
/// replaced it, none for a split from before Voice counted them), `.engine` or `.model`.
fn diarized_key(track: Track, part: &str) -> String {
    let key = match track {
        Track::Mic => "speakers.split.mic",
        Track::Call => "speakers.diarized.call",
    };
    format!("{key}{part}")
}

/// The track a speaker id belongs to: `mic` and `mic-N` to the microphone, `call-N` to the call.
pub fn speaker_track(id: &str) -> Option<Track> {
    if id == "mic" || mic_number(id).is_some() {
        Some(Track::Mic)
    } else {
        call_number(id).map(|_| Track::Call)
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

/// One labelling stream of a meeting, a Nemotron worker stream or a Mistral session: `epoch` 1,
/// 2, ... per meeting, `engine` `nemotron` or `mistral`, `opened_at` wall ms for logs only,
/// `feed_from` the meeting ms where its output starts, `reason` `start`, `crash`, `restart` or
/// `reconnect`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Epoch {
    pub epoch: u64,
    pub track: Track,
    pub engine: String,
    pub opened_at: u64,
    pub feed_from: u64,
    pub reason: String,
}

/// A stream's own label for a voice, and the `call-N` id it got (`how`: `new` or `matched`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MapRow {
    pub epoch: u64,
    pub label: String,
    pub speaker: String,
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

/// A piece of text Mistral's realtime stream returned, in meeting ms: `n` orders it within the
/// epoch, `label` is Mistral's `speaker_id` (`None` for text deltas and the microphone), and
/// `timed` says Mistral sent the times rather than Voice estimating them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredSegment {
    pub track: Track,
    pub epoch: u64,
    pub n: u64,
    pub label: Option<String>,
    pub text: String,
    pub start: u64,
    pub end: u64,
    pub timed: bool,
}

/// The number of a `call-N` id.
pub fn call_number(id: &str) -> Option<u64> {
    id.strip_prefix("call-")?.parse().ok().filter(|&n| n > 0)
}

/// The number of a `mic-N` id, from 2 on: another voice at the microphone (the user is `mic`).
pub fn mic_number(id: &str) -> Option<u64> {
    id.strip_prefix("mic-")?.parse().ok().filter(|&n| n > 1)
}

/// What a microphone split stores: each voice's label and id (`mic`, `mic-N`), and closed turns.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SplitWrite {
    pub map: Vec<(String, String)>,
    pub turns: Vec<Turn>,
}

/// What a diarization of one track stores in one transaction: each voice's label and its id
/// (`mic` or `mic-N`, or `call-N`), the track's closed turns with those ids, the `engine`
/// (`nemotron` or `pyannote`) and its `model` (`None` for Nemotron), the epoch's `reason`
/// ([`SPLIT_REASON`] or [`DIARIZE_REASON`]), and with `force` it replaces one stored before.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TrackWrite {
    pub map: Vec<(String, String)>,
    pub turns: Vec<Turn>,
    pub engine: String,
    pub model: Option<String>,
    pub reason: String,
    pub force: bool,
}

/// A track's stored diarization: its voices (at least 1), engine (`None` for a split stored
/// before Voice named engines), model, and generation (1 for the first one stored, one more for
/// each that replaced it, 0 for an old split).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackDiarized {
    pub voices: u64,
    pub engine: Option<String>,
    pub model: Option<String>,
    pub generation: u64,
}

/// What [`Transcript::record_track_diarization`] did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackStored {
    pub diarized: TrackDiarized,
    /// Changed passages at their new revision and new pieces at revision 1, by start; empty if kept.
    pub changed: Vec<Passage>,
    /// The speakers of the track that no passage names any more, by id.
    pub removed: Vec<String>,
}

/// How the meeting's processing ended (`done` or `failed`), or that it is `processing`: the end
/// of the recording in meeting time (`at`) and wall time, and for `done` the wall time the
/// transcript was complete.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    pub state: MeetingState,
    pub at: u64,
    pub ended_at: u64,
    pub reason: Option<String>,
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
        Ok(Transcript { conn })
    }

    /// How far `track` is transcribed, in meeting samples.
    pub fn cursor(&self, track: Track) -> rusqlite::Result<u64> {
        cursor(&self.conn, track)
    }

    /// Stores a window in one transaction: its passages, the track's cursor moving from `start`
    /// to `end`, and `meta` keys. A taken passage id moves its start on by a millisecond. Returns
    /// the passages as stored, or `None` without a change when another pipeline moved the cursor.
    pub fn commit_window_with(
        &mut self,
        track: Track,
        start: u64,
        end: u64,
        reason: &str,
        passages: Vec<StoredPassage>,
        meta: &[(String, String)],
    ) -> rusqlite::Result<Option<Vec<StoredPassage>>> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if cursor(&tx, track)? != start {
            return Ok(None);
        }
        let mut stored = Vec::with_capacity(passages.len());
        for mut p in passages {
            while has_passage(&tx, &passage_id(track, p.passage.start))? {
                p.passage.start += 1;
                p.passage.end = p.passage.end.max(p.passage.start);
            }
            p.passage.id = passage_id(track, p.passage.start);
            write_passage(&tx, "INSERT OR REPLACE", &p)?;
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
            set_meta(&tx, key, Some(value))?;
        }
        tx.commit()?;
        Ok(Some(stored))
    }

    pub fn meta_get(&self, key: &str) -> rusqlite::Result<Option<String>> {
        meta_text(&self.conn, key)
    }

    pub fn meta_set(&self, key: &str, value: &str) -> rusqlite::Result<()> {
        set_meta(&self.conn, key, Some(value))
    }

    /// A meta value that holds a number; `None` when it is missing or isn't one.
    pub fn meta_u64(&self, key: &str) -> rusqlite::Result<Option<u64>> {
        meta_number(&self.conn, key)
    }

    /// Whether a passage on `track` is stored.
    pub fn has_passage_on(&self, track: Track) -> rusqlite::Result<bool> {
        self.conn
            .query_row("SELECT EXISTS (SELECT 1 FROM passages WHERE track = ?1)", [track.as_str()], |row| row.get(0))
    }

    /// The speaker turns on `track` that overlap `[from_ms, to_ms)`, by start. An open turn ends
    /// at the stored settled position, and never before its start.
    pub fn turns(&self, track: Track, from_ms: u64, to_ms: u64) -> rusqlite::Result<Vec<Turn>> {
        let settled = self.meta_u64(&format!("speakers.settled.{}", track.as_str()))?.unwrap_or(0);
        let mut statement = self.conn.prepare(
            r#"SELECT speaker, start, "end" FROM speaker_turns
               WHERE track = ?1 AND start < ?3 AND ("end" IS NULL OR "end" > ?2)
               ORDER BY start, speaker"#,
        )?;
        let rows = statement.query_map(params![track.as_str(), to_i64(from_ms), to_i64(to_ms)], |row| {
            let start = to_u64(row.get(1)?);
            let end: Option<i64> = row.get(2)?;
            Ok(Turn { speaker: row.get(0)?, start, end: end.map_or(settled.max(start), to_u64) })
        })?;
        let turns: Vec<Turn> = rows.collect::<rusqlite::Result<_>>()?;
        // An open turn that ends at the settled position may end before `from_ms`.
        Ok(turns.into_iter().filter(|t| t.end > from_ms || t.start >= from_ms).collect())
    }

    /// The `call-N` speakers stored so far, by number.
    pub fn speaker_ids(&self) -> rusqlite::Result<Vec<String>> {
        let ids = column(&self.conn, "SELECT id FROM speakers")?;
        let mut ids: Vec<(u64, String)> = ids.into_iter().filter_map(|id| Some((call_number(&id)?, id))).collect();
        ids.sort();
        Ok(ids.into_iter().map(|(_, id)| id).collect())
    }

    /// The highest `N` of a `call-N` given so far, in the stream maps or as a stored speaker.
    pub fn highest_speaker_number(&self) -> rusqlite::Result<u64> {
        let ids = column(&self.conn, "SELECT speaker FROM speaker_map UNION SELECT id FROM speakers")?;
        Ok(ids.iter().map(|id| call_number(id).unwrap_or(0)).fold(0, u64::max))
    }

    /// The `call-N` id each stream label got, by epoch and label.
    pub fn speaker_map(&self) -> rusqlite::Result<HashMap<(u64, String), String>> {
        let mut statement = self.conn.prepare("SELECT epoch, label, speaker FROM speaker_map")?;
        let rows = statement.query_map([], |row| Ok(((to_u64(row.get(0)?), row.get(1)?), row.get(2)?)))?;
        rows.collect()
    }

    /// The number the next labelling stream gets.
    pub fn next_epoch(&self) -> rusqlite::Result<u64> {
        next_epoch(&self.conn)
    }

    /// Records a new labelling stream (`feed_from` in meeting ms) and returns its number, taken
    /// in the same transaction, so the call's and the microphone's streams never share one.
    pub fn open_epoch(&mut self, track: Track, engine: &str, feed_from: u64, reason: &str) -> rusqlite::Result<u64> {
        // Stamped before the write lock, so a wait for another writer doesn't shift `opened_at`.
        let opened_at = wall_ms();
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let epoch = insert_epoch(&tx, track, engine, feed_from, reason, Some(opened_at))?;
        tx.commit()?;
        Ok(epoch)
    }

    /// Every labelling stream so far, in order.
    pub fn epochs(&self) -> rusqlite::Result<Vec<Epoch>> {
        let mut statement = self
            .conn
            .prepare("SELECT epoch, track, engine, opened_at, feed_from, reason FROM speaker_epochs ORDER BY epoch")?;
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
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        write_labels(&tx, Track::Call, batch)?;
        tx.commit()
    }

    /// The voices a microphone split left on the track, or `None` before one.
    pub fn split_voices(&self) -> rusqlite::Result<Option<u64>> {
        self.meta_u64(&diarized_key(Track::Mic, ""))
    }

    /// The stored diarization of `track`, or `None` before one. A microphone split counts.
    pub fn diarized(&self, track: Track) -> rusqlite::Result<Option<TrackDiarized>> {
        diarized(&self.conn, track)
    }

    /// Stores a finished diarization of `track` in one transaction, so a crash leaves all of it or
    /// none: a new epoch, the label map, the track's turns in place of its old ones, its passages
    /// as `cut` makes them, its speakers, and the voices, engine, model and next generation. On
    /// the call it also sets [`LABELLED_KEY`], so no follower labels it again.
    ///
    /// `cut` sees each passage of the track and whether a passage starts at a meeting ms, and
    /// returns its pieces by start, each with its speaker: the first piece is the passage, at a
    /// new revision when its speaker, end, text or word timings differ, and each later piece a
    /// new passage at revision 1 (never where a passage is). No pieces leave the passage as is.
    ///
    /// The track's speakers become those its passages name, with `mic` always on the microphone;
    /// every other speaker of the track goes, except `call-1` on a call that names nobody.
    /// Without `force`, a track diarized before keeps its diarization and nothing changes.
    pub fn record_track_diarization(
        &mut self,
        track: Track,
        write: &TrackWrite,
        cut: impl Fn(&StoredPassage, &dyn Fn(u64) -> bool) -> Vec<Draft>,
    ) -> rusqlite::Result<TrackStored> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !write.force {
            if let Some(diarized) = diarized(&tx, track)? {
                return Ok(TrackStored { diarized, changed: Vec::new(), removed: Vec::new() });
            }
        }
        let epoch = insert_epoch(&tx, track, &write.engine, 0, &write.reason, None)?;
        tx.execute("DELETE FROM speaker_turns WHERE track = ?1", [track.as_str()])?;
        let map = write.map.iter().map(|(label, speaker)| MapRow {
            epoch,
            label: label.clone(),
            speaker: speaker.clone(),
            how: write.reason.clone(),
        });
        let turns =
            write.turns.iter().map(|t| TurnRow { speaker: t.speaker.clone(), start: t.start, end: Some(t.end), epoch });
        let batch = LabelBatch { map: map.collect(), turns: turns.collect(), ..LabelBatch::default() };
        write_labels(&tx, track, &batch)?;
        let mut changed = Vec::new();
        // The ids the track's passages name.
        let mut named = BTreeSet::new();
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
                tx.execute(
                    r#"UPDATE passages SET speaker = ?2, "end" = ?3, text = ?4, revision = ?5, tokens = ?6
                       WHERE id = ?1"#,
                    params![
                        passage.id,
                        passage.speaker,
                        to_i64(passage.end),
                        passage.text,
                        to_i64(passage.revision),
                        stored_tokens(&first.tokens)
                    ],
                )?;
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
        let generation = meta_number(&tx, &diarized_key(track, ".gen"))?.unwrap_or(0) + 1;
        set_meta(&tx, &diarized_key(track, ""), Some(&voices.to_string()))?;
        set_meta(&tx, &diarized_key(track, ".gen"), Some(&generation.to_string()))?;
        set_meta(&tx, &diarized_key(track, ".engine"), Some(&write.engine))?;
        set_meta(&tx, &diarized_key(track, ".model"), write.model.as_deref())?;
        if track == Track::Call {
            set_meta(&tx, LABELLED_KEY, Some("1"))?;
        }
        tx.commit()?;
        let (engine, model) = (Some(write.engine.clone()), write.model.clone());
        Ok(TrackStored { diarized: TrackDiarized { voices, engine, model, generation }, changed, removed })
    }

    /// Whether a passage with this id is stored.
    pub fn has_passage(&self, id: &str) -> rusqlite::Result<bool> {
        has_passage(&self.conn, id)
    }

    /// Ends the call's speaker turns at `at_ms`, for a stream that stopped: open turns and turns
    /// past it end there, and turns from it on go, since the next stream hears that audio again.
    pub fn close_open_turns(&mut self, at_ms: u64) -> rusqlite::Result<()> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("DELETE FROM speaker_turns WHERE track = 'call' AND start >= ?1", [to_i64(at_ms)])?;
        tx.execute(
            r#"UPDATE speaker_turns SET "end" = ?1
               WHERE track = 'call' AND ("end" IS NULL OR "end" > ?1)"#,
            [to_i64(at_ms)],
        )?;
        tx.commit()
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
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        write_labels(&tx, Track::Call, labels)?;
        let track_name = track.as_str();
        for s in rows {
            tx.execute(
                r#"INSERT OR REPLACE INTO stream_segments
                   (track, epoch, n, label, text, start, "end", timed)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)"#,
                params![
                    track_name,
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

    /// The stored segments of `track` that overlap `[from_ms, to_ms)`, in the order they came.
    pub fn segments(&self, track: Track, from_ms: u64, to_ms: u64) -> rusqlite::Result<Vec<StoredSegment>> {
        self.query_segments(
            r#"WHERE track = ?1 AND start < ?3 AND "end" > ?2"#,
            params![track.as_str(), to_i64(from_ms), to_i64(to_ms)],
        )
    }

    /// The stored segments of `track` that came after `(epoch, n)`, in the order they came.
    pub fn segments_after(&self, track: Track, epoch: u64, n: u64) -> rusqlite::Result<Vec<StoredSegment>> {
        self.query_segments(
            "WHERE track = ?1 AND (epoch > ?2 OR (epoch = ?2 AND n > ?3))",
            params![track.as_str(), to_i64(epoch), to_i64(n)],
        )
    }

    /// Where the last stored segment of `track` ends, in meeting ms: how far the stream answered.
    pub fn segments_end(&self, track: Track) -> rusqlite::Result<Option<u64>> {
        self.conn
            .query_row(r#"SELECT MAX("end") FROM stream_segments WHERE track = ?1"#, params![track.as_str()], |row| {
                row.get::<_, Option<i64>>(0)
            })
            .map(|end| end.map(to_u64))
    }

    fn query_segments(&self, filter: &str, args: impl rusqlite::Params) -> rusqlite::Result<Vec<StoredSegment>> {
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

    /// Drops a session's segments from `from_ms` on: a session that broke off is fed again there.
    pub fn drop_segments_from(&mut self, track: Track, epoch: u64, from_ms: u64) -> rusqlite::Result<()> {
        self.conn.execute(
            "DELETE FROM stream_segments WHERE track = ?1 AND epoch = ?2 AND start >= ?3",
            params![track.as_str(), to_i64(epoch), to_i64(from_ms)],
        )?;
        Ok(())
    }

    /// Call passages without a speaker that start at or after `from_ms` and end by `to_ms`, by
    /// start. The pipeline asks every step, so the store filters.
    pub fn null_call_passages(&self, from_ms: u64, to_ms: u64) -> rusqlite::Result<Vec<StoredPassage>> {
        query_passages(
            &self.conn,
            r#"WHERE track = 'call' AND speaker IS NULL AND start >= ?1 AND "end" <= ?2"#,
            params![to_i64(from_ms), to_i64(to_ms)],
        )
    }

    /// Every passage, in the order of their start.
    pub fn passages(&self) -> rusqlite::Result<Vec<StoredPassage>> {
        query_passages(&self.conn, "", [])
    }

    /// Replaces a passage's dictation flag, revision, speaker and text.
    pub fn update_passage(&self, passage: &Passage) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE passages SET dictation = ?2, revision = ?3, speaker = ?4, text = ?5 WHERE id = ?1",
            params![passage.id, passage.dictation, to_i64(passage.revision), passage.speaker, passage.text],
        )?;
        Ok(())
    }

    pub fn save_speaker(&self, speaker: &Speaker) -> rusqlite::Result<()> {
        save_json(&self.conn, "speakers", &speaker.id, speaker)
    }

    /// Every stored speaker, by id; rows that don't parse are left out.
    pub fn speakers(&self) -> rusqlite::Result<Vec<Speaker>> {
        let rows = column(&self.conn, "SELECT data FROM speakers ORDER BY id")?;
        Ok(rows.iter().filter_map(|data| serde_json::from_str(data).ok()).collect())
    }

    pub fn save_mark(&self, mark: &Mark) -> rusqlite::Result<()> {
        save_json(&self.conn, "marks", &mark.id, mark)
    }

    /// The keys of the events already in the event log, with their sequence numbers.
    pub fn emitted(&self) -> rusqlite::Result<HashMap<String, u64>> {
        let mut statement = self.conn.prepare("SELECT key, seq FROM emitted")?;
        let rows = statement.query_map([], |row| Ok((row.get::<_, String>(0)?, to_u64(row.get(1)?))))?;
        rows.collect()
    }

    pub fn record_emitted(&self, key: &str, seq: u64) -> rusqlite::Result<()> {
        self.conn.execute("INSERT OR REPLACE INTO emitted (key, seq) VALUES (?1, ?2)", params![key, to_i64(seq)])?;
        Ok(())
    }

    /// Makes the emitted keys exactly `keys`: what the event log holds for this meeting.
    pub fn set_emitted(&mut self, keys: &HashMap<String, u64>) -> rusqlite::Result<()> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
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

    /// Saves the outcome of a meeting taken up again after it failed together with the number of that try
    /// ([`RETRIES_KEY`]), so a crash never leaves one without the other.
    pub fn set_retry_outcome(&mut self, outcome: &Outcome, tries: u64) -> rusqlite::Result<()> {
        self.store_outcome(outcome, Some(tries))
    }

    fn store_outcome(&mut self, outcome: &Outcome, tries: Option<u64>) -> rusqlite::Result<()> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        set_meta(&tx, "state", Some(outcome.state.as_str()))?;
        set_meta(&tx, "at", Some(&outcome.at.to_string()))?;
        set_meta(&tx, "endedAt", Some(&outcome.ended_at.to_string()))?;
        set_meta(&tx, "reason", outcome.reason.as_deref())?;
        set_meta(&tx, "doneAt", outcome.done_at.map(|t| t.to_string()).as_deref())?;
        if let Some(tries) = tries {
            set_meta(&tx, RETRIES_KEY, Some(&tries.to_string()))?;
        }
        tx.commit()
    }
}

/// How far `track` is transcribed, in meeting samples, without creating the file: 0 without a readable
/// `transcript.db`.
pub fn stored_cursor(meeting_dir: &Path, track: Track) -> u64 {
    open_existing(meeting_dir).and_then(|conn| cursor(&conn, track).ok()).unwrap_or(0)
}

/// The outcome stored in a meeting folder's `transcript.db`, without creating the file.
pub fn stored_outcome(meeting_dir: &Path) -> Option<Outcome> {
    read_outcome(&open_existing(meeting_dir)?).ok().flatten()
}

/// The generation of `track`'s stored diarization (0 for a split stored before Voice counted
/// them), without creating the file: `None` before one, and without a readable `transcript.db`.
pub fn stored_diarized(meeting_dir: &Path, track: Track) -> Option<u64> {
    let conn = open_existing(meeting_dir)?;
    meta_number(&conn, &diarized_key(track, "")).ok()??;
    Some(meta_number(&conn, &diarized_key(track, ".gen")).ok().flatten().unwrap_or(0))
}

/// A meeting folder's `transcript.db`, when it exists: never created here.
fn open_existing(meeting_dir: &Path) -> Option<Connection> {
    let path = meeting_dir.join(FILE_NAME);
    if !path.is_file() {
        return None;
    }
    let conn =
        Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
    conn.busy_timeout(Duration::from_secs(2)).ok()?;
    Some(conn)
}

/// A track's stored diarization, read with `conn`, which may be a transaction.
fn diarized(conn: &Connection, track: Track) -> rusqlite::Result<Option<TrackDiarized>> {
    let Some(voices) = meta_number(conn, &diarized_key(track, ""))? else {
        return Ok(None);
    };
    Ok(Some(TrackDiarized {
        voices,
        engine: meta_text(conn, &diarized_key(track, ".engine"))?,
        model: meta_text(conn, &diarized_key(track, ".model"))?,
        generation: meta_number(conn, &diarized_key(track, ".gen"))?.unwrap_or(0),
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
fn save_track_speakers(conn: &Connection, track: Track, named: &BTreeSet<String>) -> rusqlite::Result<Vec<String>> {
    for id in named {
        if let Some(speaker) = speaker_for(id) {
            save_json(conn, "speakers", id, &speaker)?;
        }
    }
    let call_1 = crate::pipeline::speaker_of(Track::Call).id;
    let keep_call_1 = track == Track::Call && named.is_empty();
    let ids = column(conn, "SELECT id FROM speakers ORDER BY id")?;
    let stale: Vec<String> = ids
        .into_iter()
        .filter(|id| speaker_track(id) == Some(track) && !named.contains(id) && !(keep_call_1 && *id == call_1))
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
    let meta: HashMap<String, String> =
        statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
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

/// The first column of every row `sql` selects.
fn column(conn: &Connection, sql: &str) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare(sql)?;
    let rows = statement.query_map([], |row| row.get(0))?;
    rows.collect()
}

fn cursor(conn: &Connection, track: Track) -> rusqlite::Result<u64> {
    let cursor: Option<i64> = conn
        .query_row("SELECT cursor FROM progress WHERE track = ?1", [track.as_str()], |row| row.get(0))
        .optional()?;
    Ok(cursor.map_or(0, to_u64))
}

fn has_passage(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    conn.query_row("SELECT EXISTS (SELECT 1 FROM passages WHERE id = ?1)", [id], |row| row.get(0))
}

fn next_epoch(conn: &Connection) -> rusqlite::Result<u64> {
    let highest: Option<i64> = conn.query_row("SELECT MAX(epoch) FROM speaker_epochs", [], |row| row.get(0))?;
    Ok(highest.map_or(0, to_u64) + 1)
}

/// Records the next labelling stream inside a transaction and returns its number.
/// Inserts the next epoch; `opened_at` is now (after the number is taken) unless the caller stamped it earlier.
fn insert_epoch(
    conn: &Connection,
    track: Track,
    engine: &str,
    feed_from: u64,
    reason: &str,
    opened_at: Option<u64>,
) -> rusqlite::Result<u64> {
    let epoch = next_epoch(conn)?;
    let opened_at = opened_at.unwrap_or_else(wall_ms);
    conn.execute(
        "INSERT INTO speaker_epochs (epoch, track, engine, opened_at, feed_from, reason)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![to_i64(epoch), track.as_str(), engine, to_i64(opened_at), to_i64(feed_from), reason],
    )?;
    Ok(epoch)
}

/// Writes the rows of a label batch for `track` inside a transaction.
fn write_labels(conn: &Connection, track: Track, batch: &LabelBatch) -> rusqlite::Result<()> {
    for row in &batch.map {
        conn.execute(
            "INSERT OR REPLACE INTO speaker_map (epoch, label, speaker, how) VALUES (?1, ?2, ?3, ?4)",
            params![to_i64(row.epoch), row.label, row.speaker, row.how],
        )?;
    }
    for turn in &batch.turns {
        conn.execute(
            r#"INSERT INTO speaker_turns (track, speaker, start, "end", epoch)
               VALUES (?1, ?2, ?3, ?4, ?5)
               ON CONFLICT (track, speaker, start) DO UPDATE SET
                   "end" = COALESCE(excluded."end", speaker_turns."end")"#,
            params![track.as_str(), turn.speaker, to_i64(turn.start), turn.end.map(to_i64), to_i64(turn.epoch)],
        )?;
    }
    if let Some(settled) = batch.settled {
        raise(conn, SETTLED_KEY, settled)?;
    }
    if batch.finished {
        set_meta(conn, LABELLED_KEY, Some("1"))?;
    }
    Ok(())
}

fn meta_text(conn: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| row.get(0)).optional()
}

/// A meta value that holds a number, read with `conn`, which may be a transaction.
fn meta_number(conn: &Connection, key: &str) -> rusqlite::Result<Option<u64>> {
    Ok(meta_text(conn, key)?.and_then(|v| v.parse().ok()))
}

/// Sets a meta value, or deletes it for `None`.
fn set_meta(conn: &Connection, key: &str, value: Option<&str>) -> rusqlite::Result<()> {
    match value {
        Some(value) => conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![key, value]),
        None => conn.execute("DELETE FROM meta WHERE key = ?1", [key]),
    }
    .map(drop)
}

/// Sets a numeric meta value unless the stored one is higher; returns what it holds now.
fn raise(conn: &Connection, key: &str, value: u64) -> rusqlite::Result<u64> {
    match meta_number(conn, key)? {
        Some(stored) if stored >= value => Ok(stored),
        _ => set_meta(conn, key, Some(&value.to_string())).map(|()| value),
    }
}

fn save_json(conn: &Connection, table: &str, id: &str, value: &impl serde::Serialize) -> rusqlite::Result<()> {
    let data = serde_json::to_string(value).expect("protocol types serialize");
    conn.execute(&format!("INSERT OR REPLACE INTO {table} (id, data) VALUES (?1, ?2)"), params![id, data])?;
    Ok(())
}

/// Writes a whole passage row with `verb`, `INSERT` or `INSERT OR REPLACE`.
fn write_passage(conn: &Connection, verb: &str, p: &StoredPassage) -> rusqlite::Result<()> {
    let passage = &p.passage;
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
            stored_tokens(&p.tokens)
        ],
    )?;
    Ok(())
}

/// A passage's `tokens` column, `NULL` without word timings: Ownkey's `[[text, start, end], ...]`
/// in seconds, rounded to 10 ms.
fn stored_tokens(tokens: &[Token]) -> Option<String> {
    let round = |s: f64| (s * 100.0).round() / 100.0;
    let list = tokens.iter().map(|t| serde_json::json!([t.text, round(t.start), round(t.end)]));
    (!tokens.is_empty()).then(|| Value::Array(list.collect()).to_string())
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
