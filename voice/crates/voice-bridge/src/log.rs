//! The event log in `bridge.db`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::{fmt, fs, io};

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};
use serde_json::{Map, Value};
use tokio::sync::broadcast;
use voice_protocol::{events, is_instance, new_instance, validate_incoming, Invalid, Side, MAX_VOICE_MESSAGE};

/// The event log's file name in Voice's data folder.
pub const DB_FILE: &str = "bridge.db";

/// How many live events a subscriber may fall behind before it gets `Lagged`.
const LIVE_CAPACITY: usize = 1024;

const SCHEMA_VERSION: i64 = 1;

const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        instance TEXT NOT NULL,
        head INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY,
        event TEXT NOT NULL,
        meeting TEXT,
        created_at INTEGER NOT NULL,
        data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_by_meeting ON events (meeting);
    CREATE TABLE IF NOT EXISTS notes (
        meeting TEXT NOT NULL,
        key TEXT NOT NULL,
        PRIMARY KEY (meeting, key)
    );
";

/// Room for the envelope around `data` in an `event` message.
const ENVELOPE_BYTES: usize = 256;

/// An event as the log stores it.
#[derive(Clone, Debug, PartialEq)]
pub struct Stored {
    pub seq: u64,
    pub event: String,
    pub meeting: Option<String>,
    pub created_at: u64,
    pub data: Value,
}

impl Stored {
    /// The `event` message that carries this event.
    pub fn to_json(&self) -> String {
        event_message(self.seq, &self.event, self.meeting.as_deref(), self.created_at, self.data.clone()).to_string()
    }
}

fn event_message(seq: u64, event: &str, meeting: Option<&str>, created_at: u64, data: Value) -> Value {
    let mut message = Map::new();
    message.insert("type".into(), "event".into());
    message.insert("seq".into(), seq.into());
    message.insert("event".into(), event.into());
    if let Some(meeting) = meeting {
        message.insert("meeting".into(), meeting.into());
    }
    message.insert("createdAt".into(), created_at.into());
    message.insert("data".into(), data);
    Value::Object(message)
}

/// Why the log couldn't do something.
#[derive(Debug)]
pub enum LogError {
    Db(rusqlite::Error),
    Io(io::Error),
    /// The event breaks a rule of "Checking messages"; Rukoo would drop it.
    Invalid(Invalid),
    /// The event's message would be larger than the 8 MiB Voice may send.
    TooLarge {
        bytes: usize,
    },
    /// `bridge.db` holds something this version can't read.
    Corrupt(String),
}

impl fmt::Display for LogError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LogError::Db(e) => write!(f, "the event log failed: {e}"),
            LogError::Io(e) => write!(f, "the event log's folder failed: {e}"),
            LogError::Invalid(e) => write!(f, "the event is invalid: {e}"),
            LogError::TooLarge { bytes } => write!(f, "the event is {bytes} bytes, more than a message may hold"),
            LogError::Corrupt(what) => write!(f, "bridge.db can't be read: {what}"),
        }
    }
}

impl std::error::Error for LogError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            LogError::Db(e) => Some(e),
            LogError::Io(e) => Some(e),
            LogError::Invalid(e) => Some(e),
            LogError::TooLarge { .. } | LogError::Corrupt(_) => None,
        }
    }
}

macro_rules! from_error {
    ($($source:ty => $variant:ident),+) => {
        $(impl From<$source> for LogError {
            fn from(e: $source) -> LogError {
                LogError::$variant(e)
            }
        })+
    };
}

from_error!(rusqlite::Error => Db, io::Error => Io, Invalid => Invalid);

/// The events Voice keeps for Rukoo, numbered across restarts; one connection per folder and process.
/// Every method blocks on SQLite: call them from a blocking task in async code.
#[derive(Clone)]
pub struct EventLog {
    inner: Arc<Inner>,
}

struct Inner {
    db: Mutex<Db>,
    instance: String,
    path: PathBuf,
    live: broadcast::Sender<Stored>,
}

struct Db {
    conn: Connection,
    /// The last number given out, which may be above every stored event.
    head: u64,
}

impl EventLog {
    /// Opens or creates `bridge.db` in `data_dir`; a new file gets a new instance id, so Rukoo knows
    /// the numbers started again.
    pub fn open(data_dir: &Path) -> Result<EventLog, LogError> {
        static OPEN: OnceLock<Mutex<HashMap<PathBuf, Weak<Inner>>>> = OnceLock::new();
        fs::create_dir_all(data_dir)?;
        // A second log on the same file would number events on its own and push them to its own
        // subscribers, so the bridge would never see what the other appends: share one per folder.
        let key = fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_owned());
        let mut open = OPEN.get_or_init(Default::default).lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(inner) = open.get(&key).and_then(Weak::upgrade) {
            return Ok(EventLog { inner });
        }
        let inner = Arc::new(Inner::open(data_dir)?);
        open.retain(|_, log| log.strong_count() > 0);
        open.insert(key, Arc::downgrade(&inner));
        Ok(EventLog { inner })
    }
}

impl Inner {
    fn open(data_dir: &Path) -> Result<Inner, LogError> {
        let path = data_dir.join(DB_FILE);
        let mut conn = Connection::open(&path)?;
        conn.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0))?;
        // NORMAL survives a crash of Voice; a power cut can lose the last events, which Rukoo takes as removed.
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.busy_timeout(Duration::from_secs(5))?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: i64 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version > SCHEMA_VERSION {
            return Err(LogError::Corrupt(format!("it has schema version {version}, from a newer Voice")));
        }
        tx.execute_batch(SCHEMA)?;
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        let meta: Option<(String, i64)> = tx
            .query_row("SELECT instance, head FROM meta WHERE id = 1", [], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        let (instance, head) = match meta {
            Some((instance, _)) if !is_instance(&instance) => {
                return Err(LogError::Corrupt("its instance id is malformed".into()))
            }
            Some((instance, head)) => (instance, from_sql(head)?),
            None => {
                let instance = new_instance()?;
                tx.execute("INSERT INTO meta (id, instance, head) VALUES (1, ?1, 0)", [&instance])?;
                (instance, 0)
            }
        };
        let highest: Option<i64> = tx.query_row("SELECT MAX(seq) FROM events", [], |row| row.get(0))?;
        let head = head.max(highest.map(from_sql).transpose()?.unwrap_or(0));
        tx.commit()?;
        let (live, _) = broadcast::channel(LIVE_CAPACITY);
        Ok(Inner { db: Mutex::new(Db { conn, head }), instance, path, live })
    }
}

impl EventLog {
    /// This data folder's instance id.
    pub fn instance(&self) -> &str {
        &self.inner.instance
    }

    /// The path of `bridge.db`.
    pub fn path(&self) -> &Path {
        &self.inner.path
    }

    /// Checks an event as Rukoo will (a bad one fails here instead of being stored for good), stores
    /// it and pushes it to subscribers. Returns its sequence number.
    pub fn append(&self, event: &str, meeting: Option<&str>, data: Value) -> Result<u64, LogError> {
        let created_at = now_ms();
        let (data, data_json) = check(event, meeting, created_at, data)?;
        let mut db = self.lock();
        let head = db.head;
        let tx = db.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let seq = next_seq(&tx, head)?;
        insert(&tx, seq, event, meeting, created_at, &data_json)?;
        // Only the newest `status` counts, and every dictation sends two: keeping them all would grow
        // `bridge.db` and every full replay without bound (PROTOCOL.md, Events).
        if event == events::STATUS && meeting.is_none() {
            tx.execute(
                "DELETE FROM events WHERE event = ?1 AND meeting IS NULL AND seq < ?2",
                params![event, to_sql(seq)?],
            )?;
        }
        // Of a meeting's data only each writer's newest copy counts: the older ones go, so a meeting
        // whose notes change often doesn't fill the log (PROTOCOL.md, meeting.data).
        if event == events::MEETING_DATA {
            if let (Some(meeting), Some(writer)) = (meeting, data["writer"].as_str()) {
                tx.execute(
                    "DELETE FROM events WHERE event = ?1 AND meeting = ?2 \
                       AND json_extract(data, '$.writer') = ?3 AND seq < ?4",
                    params![event, meeting, writer, to_sql(seq)?],
                )?;
            }
        }
        tx.commit()?;
        db.head = seq;
        self.push(Stored { seq, event: event.to_owned(), meeting: meeting.map(str::to_owned), created_at, data });
        Ok(seq)
    }

    /// Deletes a meeting's events (their numbers are never given out again) and appends `meeting.removed`.
    pub fn remove_meeting(&self, meeting: &str) -> Result<u64, LogError> {
        self.remove_meeting_with_data(meeting, Value::Object(Map::new()))
    }

    /// Explicit user deletion also removes the personal notes Rukoo normally keeps.
    pub fn remove_meeting_by_user(&self, meeting: &str) -> Result<u64, LogError> {
        self.remove_meeting_with_data(meeting, serde_json::json!({ "reason": "user" }))
    }

    fn remove_meeting_with_data(&self, meeting: &str, value: Value) -> Result<u64, LogError> {
        let created_at = now_ms();
        let event = events::MEETING_REMOVED;
        let (data, data_json) = check(event, Some(meeting), created_at, value)?;
        let mut db = self.lock();
        let head = db.head;
        let tx = db.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let seq = next_seq(&tx, head)?;
        tx.execute("DELETE FROM events WHERE meeting = ?1", [meeting])?;
        tx.execute("DELETE FROM notes WHERE meeting = ?1", [meeting])?;
        insert(&tx, seq, event, Some(meeting), created_at, &data_json)?;
        tx.commit()?;
        db.head = seq;
        self.push(Stored { seq, event: event.to_owned(), meeting: Some(meeting.to_owned()), created_at, data });
        Ok(seq)
    }

    /// Notes that every event of `key` for `meeting` is stored. Call it after appending them: a power
    /// cut that loses some of them loses the note too. Removing the meeting removes it.
    pub fn note(&self, meeting: &str, key: &str) -> Result<(), LogError> {
        let db = self.lock();
        db.conn.execute("INSERT OR IGNORE INTO notes (meeting, key) VALUES (?1, ?2)", params![meeting, key])?;
        Ok(())
    }

    /// Whether [`EventLog::note`] noted `key` for `meeting` in this file.
    pub fn noted(&self, meeting: &str, key: &str) -> Result<bool, LogError> {
        let db = self.lock();
        Ok(db.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM notes WHERE meeting = ?1 AND key = ?2)",
            params![meeting, key],
            |row| row.get(0),
        )?)
    }

    /// Every stored event after `seq`, oldest first.
    pub fn after(&self, seq: u64) -> Result<Vec<Stored>, LogError> {
        self.page(seq, usize::MAX)
    }

    /// At most `limit` stored events after `seq`, oldest first.
    pub fn page(&self, seq: u64, limit: usize) -> Result<Vec<Stored>, LogError> {
        let limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let db = self.lock();
        let mut statement = db.conn.prepare_cached(
            "SELECT seq, event, meeting, created_at, data FROM events
             WHERE seq > ?1 ORDER BY seq LIMIT ?2",
        )?;
        let rows = statement.query_map(params![to_sql(seq)?, limit], read_row)?;
        rows.map(|row| row?).collect()
    }

    /// Every stored event of `meeting`, oldest first, and the head they are complete up to, read under
    /// one lock for `meeting.get`'s snapshot.
    pub fn meeting_events(&self, meeting: &str) -> Result<(u64, Vec<Stored>), LogError> {
        let db = self.lock();
        let mut statement = db.conn.prepare_cached(
            "SELECT seq, event, meeting, created_at, data FROM events
             WHERE meeting = ?1 ORDER BY seq",
        )?;
        let rows = statement.query_map([meeting], read_row)?;
        Ok((db.head, rows.map(|row| row?).collect::<Result<_, LogError>>()?))
    }

    /// The newest stored `event` of `meeting`, such as its last `meeting.state`.
    pub fn latest(&self, meeting: &str, event: &str) -> Result<Option<Stored>, LogError> {
        let db = self.lock();
        let mut statement = db.conn.prepare_cached(
            "SELECT seq, event, meeting, created_at, data FROM events
             WHERE meeting = ?1 AND event = ?2 ORDER BY seq DESC LIMIT 1",
        )?;
        statement.query_row(params![meeting, event], read_row).optional()?.transpose()
    }

    /// The last sequence number given out, or 0.
    pub fn head(&self) -> u64 {
        self.lock().head
    }

    /// `(head, oldest)`, read together; `oldest` is `head + 1` when nothing is stored.
    pub fn bounds(&self) -> Result<(u64, u64), LogError> {
        let db = self.lock();
        let lowest: Option<i64> = db.conn.query_row("SELECT MIN(seq) FROM events", [], |row| row.get(0))?;
        let oldest = match lowest {
            Some(lowest) => from_sql(lowest)?,
            None => db.head + 1,
        };
        Ok((db.head, oldest))
    }

    /// Every event appended from now on, in order; 1024 behind gives `Lagged`, then read [`EventLog::after`].
    pub fn subscribe(&self) -> broadcast::Receiver<Stored> {
        self.inner.live.subscribe()
    }

    fn push(&self, stored: Stored) {
        // Called with the database locked, so subscribers get events in order. No subscriber is fine.
        let _ = self.inner.live.send(stored);
    }

    fn lock(&self) -> MutexGuard<'_, Db> {
        // A panic while locked can't leave a half-written event: SQLite rolls back, `head` moves after commit.
        self.inner.db.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl fmt::Debug for EventLog {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EventLog")
            .field("path", &self.inner.path)
            .field("instance", &self.inner.instance)
            .finish_non_exhaustive()
    }
}

/// Checks an event as Rukoo will and returns its data with the data's JSON.
fn check(event: &str, meeting: Option<&str>, created_at: u64, data: Value) -> Result<(Value, String), LogError> {
    // Any valid number: the real one is given out under the lock.
    let mut message = event_message(1, event, meeting, created_at, data);
    validate_incoming(Side::Voice, &message)?;
    let data = message["data"].take();
    let data_json = data.to_string();
    let bytes = data_json.len() + event.len() + ENVELOPE_BYTES;
    if bytes > MAX_VOICE_MESSAGE {
        return Err(LogError::TooLarge { bytes });
    }
    Ok((data, data_json))
}

/// The next number; `meta`'s head counts too, as another process on the same folder may have given out more.
fn next_seq(tx: &Transaction<'_>, head: u64) -> Result<u64, LogError> {
    let stored: i64 = tx.query_row("SELECT head FROM meta WHERE id = 1", [], |row| row.get(0))?;
    Ok(head.max(from_sql(stored)?) + 1)
}

fn insert(
    tx: &Transaction<'_>,
    seq: u64,
    event: &str,
    meeting: Option<&str>,
    created_at: u64,
    data_json: &str,
) -> Result<(), LogError> {
    tx.execute(
        "INSERT INTO events (seq, event, meeting, created_at, data) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![to_sql(seq)?, event, meeting, to_sql(created_at)?, data_json],
    )?;
    tx.execute("UPDATE meta SET head = ?1 WHERE id = 1", [to_sql(seq)?])?;
    Ok(())
}

fn read_row(row: &Row<'_>) -> rusqlite::Result<Result<Stored, LogError>> {
    let (seq, event, meeting, created_at, data): (i64, String, Option<String>, i64, String) =
        (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?);
    let data = serde_json::from_str(&data).map_err(|e| LogError::Corrupt(format!("event {seq} holds bad JSON: {e}")));
    Ok(data
        .and_then(|data| Ok(Stored { seq: from_sql(seq)?, event, meeting, created_at: from_sql(created_at)?, data })))
}

fn to_sql(value: u64) -> Result<i64, LogError> {
    i64::try_from(value).map_err(|_| LogError::Corrupt(format!("{value} doesn't fit SQLite")))
}

fn from_sql(value: i64) -> Result<u64, LogError> {
    u64::try_from(value).map_err(|_| LogError::Corrupt(format!("a negative number: {value}")))
}

pub(crate) fn now_ms() -> u64 {
    let since_epoch = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    u64::try_from(since_epoch.as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
#[rustfmt::skip]
#[path = "../../../test-support/tempdir.rs"]
mod log_test_dir;

#[cfg(test)]
mod tests {
    use super::log_test_dir::TempDir;
    use super::*;
    use serde_json::json;
    use std::thread;

    const A: &str = "m-20261030-171203-4f2a";

    fn passage(start: u64) -> Value {
        json!({ "id": format!("mic-{start:09}"), "track": "mic", "speaker": "mic", "start": start, "end": start + 500, "text": "hello", "revision": 1, "dictation": false, "language": "en" })
    }

    #[test]
    fn removing_the_newest_events_never_hands_their_numbers_out_again() {
        let dir = TempDir::new("log-remove-newest");
        {
            let log = EventLog::open(dir.path()).unwrap();
            log.append("passage", Some(A), passage(0)).unwrap(); // 1
            log.append("passage", Some(A), passage(1_000)).unwrap(); // 2
            log.remove_meeting(A).unwrap(); // 3, and 1 and 2 go
            assert_eq!(log.remove_meeting(A).unwrap(), 4);
            assert_eq!(log.bounds().unwrap(), (4, 4));
        }
        let log = EventLog::open(dir.path()).unwrap();
        assert_eq!(log.head(), 4);
        assert_eq!(log.append("status", None, json!({ "recording": null, "dictating": false })).unwrap(), 5);
    }

    #[test]
    fn concurrent_appends_get_distinct_consecutive_numbers() {
        let dir = TempDir::new("log-concurrent");
        let log = Arc::new(EventLog::open(dir.path()).unwrap());
        let writers: Vec<_> = (0..4u64)
            .map(|writer| {
                let log = log.clone();
                thread::spawn(move || {
                    for i in 0..100u64 {
                        log.append("passage", Some(A), passage(writer * 1_000_000 + i * 1_000)).unwrap();
                    }
                })
            })
            .collect();
        for writer in writers {
            writer.join().unwrap();
        }
        let seqs: Vec<u64> = log.after(0).unwrap().iter().map(|s| s.seq).collect();
        assert_eq!(seqs, (1..=400).collect::<Vec<_>>());
    }
}
