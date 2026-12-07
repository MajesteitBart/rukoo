//! What a `transcript.db` says, as one hash: every table but `emitted`, row by row.
//!
//! Two copies of one transcript differ as files once a computer follows the meeting: `emitted` notes which events its
//! own event log holds, and SQLite lays out pages as the writes came. Comparing files would make two computers upload
//! and pull the meeting back and forth without end; the digest changes only with the text, speakers, marks or
//! labelling state.

use std::path::Path;

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use sha2::{Digest, Sha256};

use crate::{SyncError, SyncErrorKind};

/// Tables that only say what this computer's event log holds.
const LOCAL_TABLES: [&str; 1] = ["emitted"];

/// The digest of the transcript database at `path`, which may be in WAL mode.
pub fn transcript_digest(path: &Path) -> Result<String, SyncError> {
    let unreadable =
        |e: rusqlite::Error| SyncError::new(SyncErrorKind::Local, format!("Voice can't read a transcript: {e}"));
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(unreadable)?;
    digest_of(&conn).map_err(unreadable)
}

fn digest_of(conn: &Connection) -> rusqlite::Result<String> {
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut hash = Sha256::new();
    for table in tables.iter().filter(|table| !LOCAL_TABLES.contains(&table.as_str())) {
        let quoted = format!("\"{}\"", table.replace('"', "\"\""));
        let columns = conn.prepare(&format!("SELECT * FROM {quoted} LIMIT 0"))?.column_count();
        hash.update(b"table\0");
        hash.update(table.as_bytes());
        hash.update(b"\0");
        if columns == 0 {
            continue;
        }
        let order = (1..=columns).map(|i| i.to_string()).collect::<Vec<_>>().join(", ");
        let mut stmt = conn.prepare(&format!("SELECT * FROM {quoted} ORDER BY {order}"))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            hash.update(b"row");
            for i in 0..columns {
                // Each part goes in on its own: a text or blob is hashed in place, never copied.
                let parts: [&[u8]; 3] = match row.get_ref(i)? {
                    ValueRef::Null => [b"n", &[], &[]],
                    ValueRef::Integer(n) => [b"i", &n.to_be_bytes(), &[]],
                    ValueRef::Real(f) => [b"r", &f.to_bits().to_be_bytes(), &[]],
                    ValueRef::Text(t) => [b"t", &(t.len() as u64).to_be_bytes(), t],
                    ValueRef::Blob(b) => [b"b", &(b.len() as u64).to_be_bytes(), b],
                };
                for part in parts {
                    hash.update(part);
                }
            }
        }
    }
    Ok(crate::names::hex(&hash.finalize()))
}
