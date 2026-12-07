'use strict';
// Team chat's SQLite cache (contract 3.5 schema, 4.2 store API), synchronous: a transaction never spans an await. Rows are
// upserted with ON CONFLICT DO UPDATE, never INSERT OR REPLACE, whose delete would cascade to a room's events and sends.
const fs = require('fs');
const path = require('path');
const { ChatError, jsonList } = require('./wire');
const SCHEMA_VERSION = 4, ROOM_CACHE_MAX = 2000;
const FILES_DIR = 'chat-files', UPLOADS_DIR = 'chat-uploads';
// busy_timeout first, so a lock another connection holds a moment longer is waited for from the first statement on.
const PRAGMAS = 'PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;';
const SCHEMA_V1 = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE ws (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, me TEXT, myName TEXT, generation TEXT, keyId TEXT, limits TEXT,
  retention TEXT, cursor TEXT, passing INTEGER NOT NULL DEFAULT 1, fresh INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'quarantined', 'upgrade')), membersStale INTEGER NOT NULL DEFAULT 1,
  channelsStale INTEGER NOT NULL DEFAULT 1, blocksStale INTEGER NOT NULL DEFAULT 1, membersMore INTEGER NOT NULL DEFAULT 0, syncedAt INTEGER, activeAt INTEGER
) WITHOUT ROWID;
-- room: readLocal = max(read, what this device marked read); readSent = the highest the server confirmed from this device
CREATE TABLE room (ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE, id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT, visibility TEXT NOT NULL,
  archived INTEGER NOT NULL, closedReason TEXT, participants TEXT, startedBy TEXT, grantId TEXT NOT NULL, role TEXT, members INTEGER NOT NULL,
  head INTEGER NOT NULL, floor INTEGER NOT NULL, lastAt INTEGER, read INTEGER NOT NULL, readLocal INTEGER NOT NULL, readSent INTEGER NOT NULL,
  unread INTEGER NOT NULL, mentions INTEGER NOT NULL, lo INTEGER, hi INTEGER, notified INTEGER NOT NULL DEFAULT 0, muted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ws, id)
) WITHOUT ROWID;
CREATE TABLE pass_room (ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE, id TEXT NOT NULL, row TEXT NOT NULL, PRIMARY KEY (ws, id)) WITHOUT ROWID;
CREATE TABLE event (ws TEXT NOT NULL, room TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL,
  at INTEGER NOT NULL, root TEXT, text TEXT, mentions TEXT, data TEXT, redacted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (ws, room, seq),
  FOREIGN KEY (ws, room) REFERENCES room(ws, id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE UNIQUE INDEX event_id ON event (ws, id);
CREATE INDEX event_root ON event (ws, room, root, seq) WHERE root IS NOT NULL;
CREATE TABLE tombstone (ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE, message TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (ws, message))
  WITHOUT ROWID;
CREATE TABLE member (ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE, id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL, state TEXT NOT NULL, joinedAt INTEGER NOT NULL, PRIMARY KEY (ws, id)
) WITHOUT ROWID;
CREATE TABLE channel (ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL, visibility TEXT NOT NULL,
  archived INTEGER NOT NULL, joined INTEGER NOT NULL, role TEXT, members INTEGER NOT NULL, PRIMARY KEY (ws, id)
) WITHOUT ROWID;
CREATE TABLE block (ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE, member TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (ws, member)) WITHOUT ROWID;
CREATE TABLE outbox (local TEXT PRIMARY KEY, ws TEXT NOT NULL, room TEXT NOT NULL, actor TEXT NOT NULL, grantId TEXT NOT NULL, generation TEXT NOT NULL,
  text TEXT NOT NULL, mentions TEXT NOT NULL, root TEXT, operationId TEXT UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'held', 'failed')), reason TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  nextAt INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL,
  FOREIGN KEY (ws, room) REFERENCES room(ws, id) ON DELETE CASCADE
);
CREATE INDEX outbox_room ON outbox (ws, room, createdAt);
CREATE TABLE draft (ws TEXT NOT NULL, room TEXT NOT NULL, root TEXT NOT NULL DEFAULT '', text TEXT NOT NULL, mentions TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (ws, room, root), FOREIGN KEY (ws, room) REFERENCES room(ws, id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE notice (ws TEXT NOT NULL, room TEXT NOT NULL, message TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (ws, room, message),
  FOREIGN KEY (ws, room) REFERENCES room(ws, id) ON DELETE CASCADE
) WITHOUT ROWID;
`;
const MIGRATIONS = {
  2: `
ALTER TABLE event ADD COLUMN attachments TEXT;
ALTER TABLE event ADD COLUMN previews TEXT;
ALTER TABLE event ADD COLUMN reactions TEXT;
ALTER TABLE outbox ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
ALTER TABLE draft ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
ALTER TABLE room ADD COLUMN readMark INTEGER NOT NULL DEFAULT 0;
ALTER TABLE room ADD COLUMN readPaused INTEGER NOT NULL DEFAULT 0;
CREATE TABLE file_cache (ws TEXT NOT NULL, room TEXT NOT NULL, file TEXT NOT NULL, message TEXT, sha256 TEXT NOT NULL, size INTEGER NOT NULL,
  name TEXT NOT NULL, type TEXT NOT NULL, usedAt INTEGER NOT NULL, PRIMARY KEY (ws, file),
  FOREIGN KEY (ws, room) REFERENCES room(ws, id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX file_cache_message ON file_cache (ws, message) WHERE message IS NOT NULL;
CREATE INDEX file_cache_sha ON file_cache (sha256);
`,
  3: `
ALTER TABLE event ADD COLUMN asOf INTEGER;
`,
  4: `
ALTER TABLE member ADD COLUMN agent TEXT;
ALTER TABLE room ADD COLUMN agents INTEGER NOT NULL DEFAULT 0;
-- An older app kept an agent's row without its settings: the next run loads the directory again (Android's ChatDb too).
UPDATE ws SET membersStale = 1;
`
};
const SCHEMA = [SCHEMA_V1, ...Object.keys(MIGRATIONS).sort((a, b) => a - b).map((v) => MIGRATIONS[v])].join('\n');
const WS_FIELDS = ['name', 'role', 'me', 'myName', 'generation', 'keyId', 'limits', 'retention', 'cursor', 'passing', 'fresh', 'state',
  'membersStale', 'channelsStale', 'blocksStale', 'membersMore', 'syncedAt', 'activeAt'];
const ROOM_FIELDS = ['kind', 'name', 'visibility', 'archived', 'closedReason', 'participants', 'startedBy', 'grantId', 'role', 'members',
  'head', 'floor', 'lastAt', 'read', 'readLocal', 'readSent', 'unread', 'mentions', 'lo', 'hi', 'notified', 'muted', 'readMark', 'readPaused', 'agents'];
const OUTBOX_FIELDS = ['grantId', 'generation', 'text', 'mentions', 'root', 'operationId', 'state', 'reason', 'attempts', 'nextAt', 'attachments'];
const JSON_FIELDS = new Set(['limits', 'retention', 'participants', 'mentions', 'attachments']);
// An event's other fields go to data as JSON; a message keeps RICH_COLUMNS as columns, other kinds keep them in data.
const EVENT_COLUMNS = new Set(['seq', 'id', 'kind', 'actor', 'at', 'root', 'text', 'mentions', 'redacted']);
const RICH_COLUMNS = new Set(['attachments', 'previews', 'reactions']);
const CHANGE_KINDS = new Set(['reaction.added', 'reaction.removed', 'message.previewed']);
const listColumn = (list) => (Array.isArray(list) && list.length ? JSON.stringify(list) : null);
function parseData(text) {
  if (text === null || text === undefined) return {};
  try { const v = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (_) { return {}; }
}
function reactionChange(list, emoji, actor, on) {
  const groups = Array.isArray(list) ? list.map((g) => ({ emoji: g.emoji, actors: Array.isArray(g.actors) ? [...g.actors] : [] })) : [];
  const group = groups.find((g) => g.emoji === emoji);
  if (on) {
    if (group && group.actors.includes(actor)) return null;
    if (group) group.actors.push(actor);
    else groups.push({ emoji, actors: [actor] });
    return groups;
  }
  if (!group || !group.actors.includes(actor)) return null;
  group.actors = group.actors.filter((a) => a !== actor);
  return group.actors.length ? groups : groups.filter((g) => g !== group);
}
const filesDir = (file) => path.join(path.dirname(file), FILES_DIR);
const uploadsDir = (file) => path.join(path.dirname(file), UPLOADS_DIR);
function removeFileFolders(file) {
  for (const dir of [filesDir(file), uploadsDir(file)]) {
    // A file another process holds stays; the files module sweeps what no row names at the next start.
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (_) {}
  }
}
const sidecars = (file) => [file, `${file}-wal`, `${file}-shm`];
function bindable(key, value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (JSON_FIELDS.has(key) && typeof value === 'object') return JSON.stringify(value);
  return value;
}
const isSqliteError = (err) => err && typeof err === 'object' && (err.code === 'ERR_SQLITE_ERROR' || typeof err.errcode === 'number');
const notSaved = (err) => (isSqliteError(err) ? new ChatError('not_saved', { cause: err }) : err);
function transaction(store, fn, begin, commit, undo) {
  try { store.db.exec(begin); } catch (err) { throw notSaved(err); }
  store.depth += 1;
  try {
    const result = fn();
    if (result && typeof result.then === 'function') throw new TypeError('A store transaction must not be asynchronous');
    store.db.exec(commit);
    return result;
  } catch (err) {
    try { for (const sql of undo) store.db.exec(sql); } catch (_) {} // SQLite may have rolled back already.
    throw notSaved(err);
  } finally { store.depth -= 1; }
}
// Only SQLITE_CORRUPT and SQLITE_NOTADB prove the file bad; busy, locked, I/O errors or a full disk may pass.
const SQLITE_CORRUPT = 11, SQLITE_NOTADB = 26;
const isBrokenFile = (err) => Boolean(err && typeof err.errcode === 'number' && [SQLITE_CORRUPT, SQLITE_NOTADB].includes(err.errcode & 0xff));
// True when none of the three files is left: on Windows a scanner or the indexer can hold a handle past the retries.
function removeFiles(file) {
  for (const f of sidecars(file)) { try { fs.rmSync(f, { force: true, maxRetries: 5, retryDelay: 50 }); } catch (_) {} }
  return sidecars(file).every((f) => !fs.existsSync(f));
}
function directory(table, columns, values, update) {
  const fields = ['ws', ...columns];
  const insert = 'INSERT INTO ' + table + ' (' + fields.join(', ') + ') VALUES (' + fields.map(() => '?').join(', ') + ')';
  return (store, ws, rows, more) => store.tx(() => {
    store.run('DELETE FROM ' + table + ' WHERE ws = ?', ws);
    for (const row of rows) store.run(insert, ws, ...values(row));
    update(store, ws, more);
  });
}
const writeMembers = directory('member', ['id', 'kind', 'name', 'role', 'state', 'joinedAt', 'agent'],
  (m) => [m.id, m.kind, m.name, m.role, m.state, m.joinedAt, m.kind === 'agent' && m.agent && typeof m.agent === 'object' ? JSON.stringify(m.agent) : null],
  (store, ws, more) => store.run('UPDATE ws SET membersStale = 0, membersMore = ? WHERE id = ?', more ? 1 : 0, ws));
const writeChannels = directory('channel', ['id', 'name', 'visibility', 'archived', 'joined', 'role', 'members'],
  (c) => [c.id, c.name, c.visibility, c.archived ? 1 : 0, c.joined ? 1 : 0, c.role ?? null, c.members],
  (store, ws) => store.run('UPDATE ws SET channelsStale = 0 WHERE id = ?', ws));
const writeBlocks = directory('block', ['member', 'at'], (b) => [b.member, b.at],
  (store, ws) => store.run('UPDATE ws SET blocksStale = 0 WHERE id = ?', ws));
class Store {
  constructor(db, file, { now = Date.now, lostUnsent = 0 } = {}) {
    Object.assign(this, { db, file, now, lostUnsent, statements: new Map(), depth: 0, closed: false, hidden: new Set() });
  }
  q(sql) {
    let statement = this.statements.get(sql);
    if (!statement) { statement = this.db.prepare(sql); this.statements.set(sql, statement); }
    return statement;
  }
  all(sql, ...args) { return this.q(sql).all(...args).map((row) => ({ ...row })); }
  get(sql, ...args) { const row = this.q(sql).get(...args); return row ? { ...row } : null; }
  run(sql, ...args) { return this.q(sql).run(...args); }
  // A nested transaction runs in a SAVEPOINT, so the outer one can catch its error and go on. fn is synchronous.
  tx(fn) { return this.depth > 0 ? this.inner(fn) : transaction(this, fn, 'BEGIN IMMEDIATE', 'COMMIT', ['ROLLBACK']); }
  inner(fn) {
    const name = `s${this.depth}`;
    return transaction(this, fn, `SAVEPOINT ${name}`, `RELEASE ${name}`, [`ROLLBACK TO ${name}`, `RELEASE ${name}`]);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.statements.clear();
    try { this.db.close(); } catch (_) {}
  }
  // Ends a session's cache (3.4): rows go first (secure_delete zeroes them, the checkpoint empties the WAL), then the files.
  // False when a file stayed held: it is erased, meta.schema too, so openStore replaces it rather than reusing it.
  wipe() {
    if (!this.closed) {
      try { this.erase(); } catch (_) {} // A database this broken may still go with its file.
    }
    this.close();
    removeFileFolders(this.file);
    return removeFiles(this.file);
  }
  erase() {
    const tables = this.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all().map((r) => r.name);
    this.tx(() => { for (const table of tables) this.db.exec(`DELETE FROM "${table.replaceAll('"', '""')}"`); });
    this.checkpoint();
  }
  quickCheck() { const rows = this.db.prepare('PRAGMA quick_check').all(); return rows.length === 1 && Object.values(rows[0])[0] === 'ok'; }
  checkpoint() { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); }
  setFields(table, fields, allowed, where, keys) {
    const names = Object.keys(fields).filter((k) => allowed.includes(k));
    if (!names.length) return 0;
    const sql = `UPDATE ${table} SET ${names.map((k) => `${k} = ?`).join(', ')} WHERE ${where}`;
    return this.tx(() => Number(this.run(sql, ...names.map((k) => bindable(k, fields[k])), ...keys).changes));
  }
  getMeta(key) { const row = this.get('SELECT value FROM meta WHERE key = ?', key); return row ? row.value : null; }
  setMeta(key, value) {
    this.tx(() => this.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value)));
  }
  deleteMeta(key) { this.tx(() => this.run('DELETE FROM meta WHERE key = ?', key)); }
  // A workspace gone on the server whose rows couldn't be deleted yet stays hidden until deleteWs succeeds.
  listWs() { const rows = this.all('SELECT * FROM ws ORDER BY id'); return this.hidden.size ? rows.filter((r) => !this.hidden.has(r.id)) : rows; }
  getWs(id) { return this.hidden.has(id) ? null : this.get('SELECT * FROM ws WHERE id = ?', id); }
  hideWs(id) { this.hidden.add(id); }
  // A role across the guest line changes the channel directory (3.6): a guest has none; a promoted member loads it next run.
  roleChanged(id, before, after) {
    if (!before || !after || (before === 'guest') === (after === 'guest')) return;
    if (after === 'guest') this.replaceChannels(id, []);
    else this.updateWs(id, { channelsStale: 1 });
  }
  insertWs(row) {
    return this.tx(() => {
      const before = this.get('SELECT role FROM ws WHERE id = ?', row.id);
      const sql = 'INSERT INTO ws (id, name, role) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, role = excluded.role';
      this.run(sql, row.id, row.name, row.role);
      const { id, name, role, ...extra } = row;
      this.updateWs(row.id, extra);
      if (before) this.roleChanged(row.id, before.role, row.role);
      return this.getWs(row.id);
    });
  }
  updateWs(id, fields) { return this.setFields('ws', fields, WS_FIELDS, 'id = ?', [id]); }
  deleteWs(id) {
    const deleted = this.tx(() => Number(this.run('DELETE FROM ws WHERE id = ?', id).changes) > 0);
    this.hidden.delete(id);
    return deleted;
  }
  listRooms(ws) { return this.all('SELECT * FROM room WHERE ws = ? ORDER BY id', ws); }
  getRoom(ws, id) { return this.get('SELECT * FROM room WHERE ws = ? AND id = ?', ws, id); }
  // A feed room row (3.6). readMark (rich 3.2) counts Mark unreads: a higher one takes its read even when lower and holds
  // back this device's reads (readPaused); a lower one predates the last Mark unread, so its read and badges stay out.
  upsertRoom(ws, feed, { keepLocal = true } = {}) {
    return this.tx(() => {
      const before = this.getRoom(ws, feed.conversation), grantChanged = Boolean(before && before.grantId !== feed.grant);
      if (before && (grantChanged || !keepLocal)) this.dropRoomCache(ws, feed.conversation);
      const local = before && keepLocal && !grantChanged; // what this device read counts only under the grant it read in
      const mark = feed.readMark ?? 0;
      const older = grantChanged ? '0' : 'excluded.readMark < room.readMark';
      const newer = grantChanged ? '0' : 'excluded.readMark > room.readMark';
      this.run(
        `INSERT INTO room (ws, id, kind, name, visibility, archived, closedReason, participants, startedBy, grantId, role, members, head, floor, lastAt,
           read, readLocal, readSent, unread, mentions, readMark, agents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (ws, id) DO UPDATE SET kind = excluded.kind, name = excluded.name, visibility = excluded.visibility, archived = excluded.archived,
           closedReason = excluded.closedReason, participants = excluded.participants, startedBy = excluded.startedBy, grantId = excluded.grantId,
           role = excluded.role, members = excluded.members, agents = excluded.agents, head = excluded.head, floor = excluded.floor, lastAt = excluded.lastAt,
           read = CASE WHEN ${older} THEN room.read ELSE excluded.read END,
           readLocal = CASE WHEN ${older} THEN room.readLocal WHEN ${newer} THEN excluded.read
             ELSE ${local ? 'MAX(room.readLocal, excluded.read)' : 'excluded.read'} END,
           readSent = CASE WHEN ${older} THEN room.readSent WHEN ${newer} THEN excluded.read
             ELSE ${local ? 'MAX(room.readSent, excluded.read)' : 'excluded.read'} END,
           unread = CASE WHEN ${older} THEN room.unread ELSE excluded.unread END, mentions = CASE WHEN ${older} THEN room.mentions ELSE excluded.mentions END,
           readPaused = ${grantChanged ? '0' : `CASE WHEN ${newer} THEN 1 ELSE room.readPaused END`},
           readMark = ${grantChanged ? 'excluded.readMark' : 'MAX(room.readMark, excluded.readMark)'}`,
        ws, feed.conversation, feed.kind, feed.name ?? null, feed.visibility, feed.archived ? 1 : 0, feed.closedReason ?? null,
        feed.participants ? JSON.stringify(feed.participants) : null, feed.startedBy ?? null, feed.grant, feed.role ?? null, feed.members ?? 0,
        feed.head, feed.floor, feed.lastAt ?? null, feed.read, feed.read, feed.read, feed.unread, feed.mentions, mark, feed.agents ?? 0
      );
      const dropped = this.applyFloor(ws, feed.conversation, feed.floor);
      return { row: this.getRoom(ws, feed.conversation), inserted: !before, grantChanged, dropped };
    });
  }
  setRoomFields(ws, id, fields) { return this.setFields('room', fields, ROOM_FIELDS, 'ws = ? AND id = ?', [ws, id]); }
  deleteRoom(ws, id) {
    return this.tx(() => {
      const sends = this.get('SELECT COUNT(*) AS n FROM outbox WHERE ws = ? AND room = ?', ws, id).n;
      this.run('DELETE FROM room WHERE ws = ? AND id = ?', ws, id);
      return sends;
    });
  }
  dropRoomCache(ws, id) {
    this.tx(() => {
      this.run('DELETE FROM event WHERE ws = ? AND room = ?', ws, id);
      this.run('UPDATE room SET lo = NULL, hi = NULL WHERE ws = ? AND id = ?', ws, id);
    });
  }
  putPassRoom(ws, row) {
    const sql = 'INSERT INTO pass_room (ws, id, row) VALUES (?, ?, ?) ON CONFLICT (ws, id) DO UPDATE SET row = excluded.row';
    this.tx(() => this.run(sql, ws, row.conversation, JSON.stringify(row)));
  }
  deletePassRooms(ws, ids) { this.tx(() => { for (const id of ids) this.run('DELETE FROM pass_room WHERE ws = ? AND id = ?', ws, id); }); }
  listPassRooms(ws) { return this.all('SELECT row FROM pass_room WHERE ws = ? ORDER BY id', ws).map((r) => JSON.parse(r.row)); }
  clearPass(ws) { this.tx(() => this.run('DELETE FROM pass_room WHERE ws = ?', ws)); }
  // Reaction and card events change their cached target only when newer than its asOf, so an older page can't undo them.
  writeEvents(ws, room, events, { touched = null, asOf = null } = {}) {
    const stored = [], messages = new Set();
    let from = Infinity;
    const newer = 'COALESCE(event.asOf, event.seq) > excluded.asOf'; // a message cached with newer reactions and cards keeps them
    for (const e of events) {
      const message = e.kind === 'message.posted', removed = message && (e.redacted === true || this.hasTombstone(ws, e.id));
      const data = {};
      // A removed message keeps nothing of what it was, also not the trigger, depth and origin of an agent's reply.
      if (!removed) for (const [k, v] of Object.entries(e)) if (!EVENT_COLUMNS.has(k) && !(message && RICH_COLUMNS.has(k))) data[k] = v;
      const rich = message && !removed;
      const current = rich ? Math.max(e.seq, asOf ?? 0) : null;
      this.run(
        `INSERT INTO event (ws, room, seq, id, kind, actor, at, root, text, mentions, data, redacted, attachments, previews, reactions, asOf)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ws, room, seq) DO UPDATE SET
           id = excluded.id, kind = excluded.kind, actor = excluded.actor, at = excluded.at, root = excluded.root,
           text = CASE WHEN event.redacted = 1 OR excluded.redacted = 1 THEN NULL ELSE excluded.text END,
           mentions = CASE WHEN event.redacted = 1 OR excluded.redacted = 1 THEN NULL ELSE excluded.mentions END,
           attachments = CASE WHEN event.redacted = 1 OR excluded.redacted = 1 THEN NULL ELSE excluded.attachments END,
           previews = CASE WHEN event.redacted = 1 OR excluded.redacted = 1 THEN NULL WHEN ${newer} THEN event.previews ELSE excluded.previews END,
           reactions = CASE WHEN event.redacted = 1 OR excluded.redacted = 1 THEN NULL WHEN ${newer} THEN event.reactions ELSE excluded.reactions END,
           asOf = CASE WHEN event.redacted = 1 OR excluded.redacted = 1 THEN NULL ELSE MAX(COALESCE(event.asOf, event.seq), excluded.asOf) END,
           data = excluded.data, redacted = MAX(event.redacted, excluded.redacted)`,
        ws, room, e.seq, e.id, e.kind, e.actor, e.at, e.root ?? null, rich ? e.text : null, rich ? JSON.stringify(e.mentions || []) : null,
        Object.keys(data).length ? JSON.stringify(data) : null, removed ? 1 : 0,
        rich ? listColumn(e.attachments) : null, rich ? listColumn(e.previews) : null, rich ? listColumn(e.reactions) : null, current
      );
      if (e.kind === 'message.redacted' && e.target) { this.addTombstones(ws, [e.target]); this.redact(ws, [e.target]); }
      if (rich) { messages.add(e.id); from = Math.min(from, current); }
      if (CHANGE_KINDS.has(e.kind) && this.applyChange(ws, room, e) && touched) touched.add(e.target);
      stored.push(e.seq);
    }
    // The cached reaction and card events newer than these messages' reactions and cards, on top of them in order.
    if (messages.size) {
      const later = this.all(`SELECT seq, kind, actor, data FROM event WHERE ws = ? AND room = ? AND seq > ?
        AND kind IN ('reaction.added', 'reaction.removed', 'message.previewed') ORDER BY seq`, ws, room, from);
      for (const row of later) {
        const data = parseData(row.data);
        if (!messages.has(data.target)) continue;
        this.applyChange(ws, room, { ...data, kind: row.kind, actor: row.actor, seq: row.seq });
      }
    }
    return stored.map((seq) => this.eventAt(ws, room, seq)).filter(Boolean);
  }
  applyChange(ws, room, e) {
    if (!e || typeof e.target !== 'string') return false;
    const target = this.get('SELECT room, seq, kind, redacted, previews, reactions, asOf FROM event WHERE ws = ? AND id = ?', ws, e.target);
    if (!target || target.room !== room || target.kind !== 'message.posted' || target.redacted) return false;
    const seq = Number.isSafeInteger(e.seq) ? e.seq : null;
    if (seq !== null && seq <= (target.asOf ?? target.seq)) return false;
    let column = null, value = null;
    if (e.kind === 'message.previewed') {
      value = listColumn(Array.isArray(e.previews) ? e.previews : []);
      if (value !== target.previews) column = 'previews';
    } else {
      const next = reactionChange(jsonList(target.reactions), e.emoji, e.actor, e.kind === 'reaction.added');
      if (next) { column = 'reactions'; value = listColumn(next); }
    }
    if (column) this.run(`UPDATE event SET ${column} = ?, asOf = COALESCE(?, asOf) WHERE ws = ? AND room = ? AND seq = ?`, value, seq, ws, room, target.seq);
    else if (seq !== null) this.run('UPDATE event SET asOf = ? WHERE ws = ? AND room = ? AND seq = ?', seq, ws, room, target.seq);
    return Boolean(column);
  }
  react(ws, room, message, emoji, actor, on) {
    return this.tx(() => this.applyChange(ws, room, { kind: on ? 'reaction.added' : 'reaction.removed', target: message, emoji, actor }));
  }
  setPreviews(ws, room, message, previews) { return this.tx(() => this.applyChange(ws, room, { kind: 'message.previewed', target: message, previews })); }
  appendEvents(ws, room, events, { max = ROOM_CACHE_MAX, touched = null, asOf = null } = {}) {
    if (!events.length) return [];
    return this.tx(() => {
      const stored = this.writeEvents(ws, room, events, { touched, asOf });
      const first = events[0].seq, last = events[events.length - 1].seq;
      this.run('UPDATE room SET lo = COALESCE(lo, ?), hi = MAX(COALESCE(hi, ?), ?), head = MAX(head, ?) WHERE ws = ? AND id = ?', first, last, last, last, ws, room);
      this.trimRoom(ws, room, max);
      return stored.filter((row) => this.eventAt(ws, room, row.seq));
    });
  }
  prependEvents(ws, room, events, { touched = null, asOf = null } = {}) {
    if (!events.length) return [];
    return this.tx(() => {
      const stored = this.writeEvents(ws, room, events, { touched, asOf });
      const first = events[0].seq, last = events[events.length - 1].seq;
      this.run('UPDATE room SET lo = MIN(COALESCE(lo, ?), ?), hi = COALESCE(hi, ?), head = MAX(head, ?) WHERE ws = ? AND id = ?', first, first, last, last, ws, room);
      return stored;
    });
  }
  eventsBefore(ws, room, seq, limit) {
    return this.all('SELECT * FROM event WHERE ws = ? AND room = ? AND seq < ? ORDER BY seq DESC LIMIT ?', ws, room, seq, limit).reverse();
  }
  eventsFrom(ws, room, seq, limit) {
    return this.all('SELECT * FROM event WHERE ws = ? AND room = ? AND seq >= ? ORDER BY seq LIMIT ?', ws, room, seq, limit);
  }
  eventById(ws, id) { return this.get('SELECT * FROM event WHERE ws = ? AND id = ?', ws, id); }
  eventAt(ws, room, seq) { return this.get('SELECT * FROM event WHERE ws = ? AND room = ? AND seq = ?', ws, room, seq); }
  replies(ws, room, root) { return this.all('SELECT * FROM event WHERE ws = ? AND room = ? AND root = ? ORDER BY seq', ws, room, root); }
  replyCounts(ws, room, roots) {
    const out = {};
    const sql = `SELECT COUNT(*) AS count, MAX(seq) AS lastSeq, MAX(at) AS lastAt FROM event
      WHERE ws = ? AND room = ? AND root = ? AND kind = 'message.posted'`;
    for (const root of roots) {
      const row = this.get(sql, ws, room, root);
      if (row && row.count > 0) out[root] = { count: row.count, lastSeq: row.lastSeq, lastAt: row.lastAt };
    }
    return out;
  }
  // Returns the messages that went, cached or shown by an alert, so alerts can be taken back.
  applyFloor(ws, room, floor) {
    return this.tx(() => {
      const gone = this.all(`SELECT id FROM event WHERE ws = ? AND room = ? AND seq < ? AND kind = 'message.posted'`, ws, room, floor).map((r) => r.id);
      for (const n of this.all('SELECT message FROM notice WHERE ws = ? AND room = ? AND seq < ?', ws, room, floor)) {
        if (!gone.includes(n.message)) gone.push(n.message);
      }
      this.run('DELETE FROM event WHERE ws = ? AND room = ? AND seq < ?', ws, room, floor);
      // Stored with the deletion, so a history page that comes in meanwhile can't put back what retention removed.
      this.run(`UPDATE room SET lo = CASE WHEN hi IS NULL OR hi < ? THEN NULL ELSE MAX(lo, ?) END, hi = CASE WHEN hi IS NULL OR hi < ? THEN NULL ELSE hi END,
        floor = MAX(floor, ?) WHERE ws = ? AND id = ?`, floor, floor, floor, floor, ws, room);
      return gone;
    });
  }
  redact(ws, ids) {
    return this.tx(() => {
      const out = {};
      for (const id of ids) {
        const row = this.get('SELECT room, redacted FROM event WHERE ws = ? AND id = ?', ws, id);
        if (!row) continue;
        this.run(`UPDATE event SET text = NULL, mentions = NULL, attachments = NULL, previews = NULL, reactions = NULL, redacted = 1,
          data = CASE WHEN kind = 'message.posted' THEN NULL ELSE data END WHERE ws = ? AND id = ?`, ws, id);
        if (!row.redacted) (out[row.room] ||= []).push(id);
      }
      return out;
    });
  }
  trimRoom(ws, room, max = ROOM_CACHE_MAX) {
    return this.tx(() => {
      const count = this.get('SELECT COUNT(*) AS n FROM event WHERE ws = ? AND room = ?', ws, room).n;
      if (count <= max) return 0;
      const cut = this.get('SELECT seq FROM event WHERE ws = ? AND room = ? ORDER BY seq DESC LIMIT 1 OFFSET ?', ws, room, max - 1).seq;
      const gone = Number(this.run('DELETE FROM event WHERE ws = ? AND room = ? AND seq < ?', ws, room, cut).changes);
      this.run('UPDATE room SET lo = ? WHERE ws = ? AND id = ?', cut, ws, room);
      return gone;
    });
  }
  deleteWsEvents(ws) {
    this.tx(() => { this.run('DELETE FROM event WHERE ws = ?', ws); this.run('UPDATE room SET lo = NULL, hi = NULL WHERE ws = ?', ws); });
  }
  countBadges(ws, room, after, me, blocked) {
    const list = Array.isArray(blocked) ? blocked : this.listBlocks(ws).map((b) => b.member);
    const unread = this.get(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM event WHERE ws = ? AND room = ? AND seq > ? AND kind = 'message.posted'
      AND actor != ? AND redacted = 0 LIMIT 100)`, ws, room, after, me).n;
    const mentions = this.get(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM event e WHERE e.ws = ? AND e.room = ? AND e.seq > ? AND e.kind = 'message.posted'
      AND e.actor != ? AND e.redacted = 0 AND e.actor NOT IN (SELECT value FROM json_each(?))
      AND EXISTS (SELECT 1 FROM json_each(e.mentions) m WHERE json_extract(m.value, '$.actor') = ?) LIMIT 100)`,
    ws, room, after, me, JSON.stringify(list), me).n;
    return { unread, mentions };
  }
  addTombstones(ws, ids, at = this.now()) {
    this.tx(() => {
      for (const id of ids) this.run('INSERT INTO tombstone (ws, message, at) VALUES (?, ?, ?) ON CONFLICT (ws, message) DO NOTHING', ws, id, at);
    });
  }
  hasTombstone(ws, id) { return Boolean(this.get('SELECT 1 AS x FROM tombstone WHERE ws = ? AND message = ?', ws, id)); }
  pruneTombstones(ws, before) { return this.tx(() => Number(this.run('DELETE FROM tombstone WHERE ws = ? AND at < ?', ws, before).changes)); }
  replaceMembers(ws, rows, more = false) { writeMembers(this, ws, rows, more); }
  listMembers(ws) {
    return this.all('SELECT id, kind, name, role, state, joinedAt, agent FROM member WHERE ws = ? ORDER BY id', ws).map((row) => {
      const { agent, ...m } = row;
      if (agent === null || agent === undefined) return m;
      const settings = parseData(agent);
      return Object.keys(settings).length ? { ...m, agent: settings } : m;
    });
  }
  replaceChannels(ws, rows) { writeChannels(this, ws, rows); }
  listChannels(ws) {
    return this.all('SELECT id, name, visibility, archived, joined, role, members FROM channel WHERE ws = ? ORDER BY id', ws)
      .map((c) => ({ ...c, archived: Boolean(c.archived), joined: Boolean(c.joined) }));
  }
  replaceBlocks(ws, rows) { writeBlocks(this, ws, rows); }
  listBlocks(ws) { return this.all('SELECT member, at FROM block WHERE ws = ? ORDER BY at DESC, member', ws); }
  insertOutbox(row) {
    this.tx(() => this.run(
      `INSERT INTO outbox (local, ws, room, actor, grantId, generation, text, mentions, root, operationId, state, reason, attempts, nextAt, createdAt, attachments)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row.local, row.ws, row.room, row.actor, row.grantId, row.generation, row.text, JSON.stringify(row.mentions || []), row.root ?? null,
      row.operationId ?? null, row.state ?? 'queued', row.reason ?? null, row.attempts ?? 0, row.nextAt ?? 0, row.createdAt ?? this.now(),
      JSON.stringify(row.attachments || [])
    ));
    return this.getOutbox(row.local);
  }
  getOutbox(local) { return this.get('SELECT * FROM outbox WHERE local = ?', local); }
  updateOutbox(local, fields) { return this.setFields('outbox', fields, OUTBOX_FIELDS, 'local = ?', [local]); }
  deleteOutbox(local) { return this.tx(() => Number(this.run('DELETE FROM outbox WHERE local = ?', local).changes) > 0); }
  // Same-millisecond rows keep their order: outbox is a rowid table.
  outboxForRoom(ws, room) { return this.all('SELECT * FROM outbox WHERE ws = ? AND room = ? ORDER BY createdAt, rowid', ws, room); }
  outboxForWs(ws) { return this.all('SELECT * FROM outbox WHERE ws = ? ORDER BY createdAt, rowid', ws); }
  // Per room only its oldest row, when queued and due, so a row sending, held or failed holds back its room.
  nextDue(now, limit) {
    return this.all(`SELECT o.* FROM outbox o JOIN ws w ON w.id = o.ws WHERE w.state = 'ok' AND o.state = 'queued' AND o.nextAt <= ?
      AND NOT EXISTS (SELECT 1 FROM outbox p WHERE p.ws = o.ws AND p.room = o.room
        AND (p.createdAt < o.createdAt OR (p.createdAt = o.createdAt AND p.rowid < o.rowid)))
      ORDER BY o.createdAt, o.rowid LIMIT ?`, now, limit);
  }
  countUnsent() { return this.get('SELECT COUNT(*) AS n FROM outbox').n; }
  markLookup(ws, generation = null) {
    return this.tx(() => {
      const one = generation !== null && generation !== undefined;
      return Number(this.run(`UPDATE outbox SET state = 'queued', reason = 'lookup', nextAt = 0 WHERE ws = ?${one ? ' AND generation = ?' : ''}
        AND (state IN ('queued', 'sending') OR (state = 'held' AND reason = 'stale_grant'))`, ...(one ? [ws, generation] : [ws])).changes);
    });
  }
  getDraft(ws, room, root) {
    const row = this.get('SELECT text, mentions, attachments, at FROM draft WHERE ws = ? AND room = ? AND root = ?', ws, room, root || '');
    return row ? { text: row.text, mentions: JSON.parse(row.mentions), attachments: jsonList(row.attachments), at: row.at } : null;
  }
  putDraft(ws, room, root, draft) {
    this.tx(() => this.run(
      `INSERT INTO draft (ws, room, root, text, mentions, attachments, at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (ws, room, root) DO UPDATE SET text = excluded.text, mentions = excluded.mentions, attachments = excluded.attachments, at = excluded.at`,
      ws, room, root || '', draft.text, JSON.stringify(draft.mentions || []), JSON.stringify(draft.attachments || []), this.now()
    ));
  }
  deleteDraft(ws, room, root) { this.tx(() => this.run('DELETE FROM draft WHERE ws = ? AND room = ? AND root = ?', ws, room, root || '')); }
  addNotices(ws, room, rows) {
    this.tx(() => {
      const sql = 'INSERT INTO notice (ws, room, message, seq) VALUES (?, ?, ?, ?) ON CONFLICT (ws, room, message) DO UPDATE SET seq = excluded.seq';
      for (const n of rows) this.run(sql, ws, room, n.message, n.seq);
    });
  }
  noticesForRoom(ws, room) { return this.all('SELECT message, seq FROM notice WHERE ws = ? AND room = ? ORDER BY seq', ws, room); }
  deleteNotices(ws, room, messages) {
    return this.tx(() => {
      const rows = this.noticesForRoom(ws, room).filter((n) => !messages || messages.includes(n.message));
      for (const n of rows) this.run('DELETE FROM notice WHERE ws = ? AND room = ? AND message = ?', ws, room, n.message);
      return rows;
    });
  }
  messageWithFile(ws, room, file) {
    const needle = `"id":"${file}"`;
    const rows = this.all(`SELECT id, attachments, previews FROM event WHERE ws = ? AND room = ? AND kind = 'message.posted' AND redacted = 0
      AND (instr(attachments, ?) > 0 OR instr(previews, ?) > 0) ORDER BY seq DESC LIMIT 5`, ws, room, needle, needle);
    for (const row of rows) {
      const found = jsonList(row.attachments).find((f) => f && f.id === file) || jsonList(row.previews).map((p) => p && p.image).find((f) => f && f.id === file);
      if (found) return { message: row.id, file: found };
    }
    return null;
  }
  getCachedFile(ws, file) { return this.get('SELECT * FROM file_cache WHERE ws = ? AND file = ?', ws, file); }
  putCachedFile(row) {
    this.tx(() => this.run(
      `INSERT INTO file_cache (ws, room, file, message, sha256, size, name, type, usedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (ws, file) DO UPDATE SET room = excluded.room, message = COALESCE(excluded.message, file_cache.message),
         sha256 = excluded.sha256, size = excluded.size, name = excluded.name, type = excluded.type, usedAt = excluded.usedAt`,
      row.ws, row.room, row.file, row.message ?? null, row.sha256, row.size, row.name, row.type, row.usedAt ?? this.now()
    ));
  }
  touchCachedFile(ws, file, at = this.now()) { this.tx(() => this.run('UPDATE file_cache SET usedAt = ? WHERE ws = ? AND file = ?', at, ws, file)); }
  dropCachedFilesOf(ws, messages) {
    return this.tx(() => {
      let n = 0;
      for (const message of messages) n += Number(this.run('DELETE FROM file_cache WHERE ws = ? AND message = ?', ws, message).changes);
      return n;
    });
  }
  deleteCachedFile(ws, file) { this.tx(() => this.run('DELETE FROM file_cache WHERE ws = ? AND file = ?', ws, file)); }
  cachedFiles() { return this.all('SELECT sha256, MAX(size) AS size, MAX(usedAt) AS usedAt FROM file_cache GROUP BY sha256 ORDER BY usedAt, sha256'); }
  forgetCachedSha(sha256) { this.tx(() => this.run('DELETE FROM file_cache WHERE sha256 = ?', sha256)); }
  hasCachedSha(sha256) { return Boolean(this.get('SELECT 1 AS x FROM file_cache WHERE sha256 = ? LIMIT 1', sha256)); }
}
function countOutbox(db) { try { return db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n; } catch (_) { return 0; } }
function connect(DatabaseSync, file) {
  const db = new DatabaseSync(file);
  try { db.exec(PRAGMAS); return db; } catch (err) { db.close(); throw err; }
}
function inspect(db) {
  const check = db.prepare('PRAGMA quick_check').all();
  if (check.length !== 1 || Object.values(check[0])[0] !== 'ok') return 'broken';
  if (!db.prepare(`SELECT 1 AS x FROM sqlite_master WHERE type = 'table'`).get()) return 'empty';
  if (!db.prepare(`SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'meta'`).get()) return 'broken';
  const version = db.prepare(`SELECT value FROM meta WHERE key = 'schema'`).get();
  if (version && version.value === String(SCHEMA_VERSION)) return 'ok';
  const from = version ? Number(version.value) : NaN;
  return Number.isSafeInteger(from) && from >= 1 && from < SCHEMA_VERSION ? 'old' : 'broken';
}
// Result codes that say nothing about the file: a migration failing with one leaves the file for the next attempt.
const PASSING = new Set([5, 6, 10, 13, 14]);
const passing = (err) => Boolean(err && typeof err.errcode === 'number' && PASSING.has(err.errcode & 0xff));
function migrate(db, from) {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (let v = from + 1; v <= SCHEMA_VERSION; v++) db.exec(MIGRATIONS[v]);
    db.prepare(`UPDATE meta SET value = ? WHERE key = 'schema'`).run(String(SCHEMA_VERSION));
    db.exec('COMMIT');
  } catch (err) { try { db.exec('ROLLBACK'); } catch (_) {} throw err; }
}
// Only proof of a bad file replaces it (3.4); a lock or I/O error is thrown and the file stays for the next attempt.
function openStore(file, { now = Date.now } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let lostUnsent = 0, db = null, state = 'broken';
  try { db = connect(DatabaseSync, file); state = inspect(db); } catch (err) {
    if (!isBrokenFile(err)) { try { if (db) db.close(); } catch (_) {} throw err; }
    state = 'broken';
  }
  if (state === 'old') {
    try {
      const from = Number(db.prepare(`SELECT value FROM meta WHERE key = 'schema'`).get().value);
      migrate(db, from);
      state = 'ok';
    } catch (err) { if (passing(err)) { db.close(); throw err; } state = 'broken'; }
  }
  if (state === 'broken') {
    if (db) { lostUnsent = countOutbox(db); try { db.close(); } catch (_) {} }
    if (!removeFiles(file)) throw new ChatError('not_saved');
    removeFileFolders(file);
    db = connect(DatabaseSync, file);
    state = 'empty';
  }
  if (state === 'empty') {
    try {
      db.exec('BEGIN IMMEDIATE');
      db.exec(SCHEMA);
      db.prepare(`INSERT INTO meta (key, value) VALUES ('schema', ?)`).run(String(SCHEMA_VERSION));
      db.exec('COMMIT');
    } catch (err) { try { db.exec('ROLLBACK'); } catch (_) {} db.close(); throw err; }
  }
  return new Store(db, file, { now, lostUnsent });
}
module.exports = { openStore, Store, SCHEMA, SCHEMA_V1, MIGRATIONS, PRAGMAS, SCHEMA_VERSION, ROOM_CACHE_MAX, reactionChange, filesDir, uploadsDir };
