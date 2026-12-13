CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;

CREATE TABLE ws (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  me TEXT, myName TEXT,
  generation TEXT, keyId TEXT,
  limits TEXT, retention TEXT,
  cursor TEXT,
  passing INTEGER NOT NULL DEFAULT 1,
  fresh INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'quarantined', 'upgrade')),
  membersStale INTEGER NOT NULL DEFAULT 1,
  channelsStale INTEGER NOT NULL DEFAULT 1,
  blocksStale INTEGER NOT NULL DEFAULT 1,
  membersMore INTEGER NOT NULL DEFAULT 0,
  syncedAt INTEGER, activeAt INTEGER
) WITHOUT ROWID;

CREATE TABLE room (
  ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT, visibility TEXT NOT NULL,
  archived INTEGER NOT NULL, closedReason TEXT,
  participants TEXT, startedBy TEXT,
  grantId TEXT NOT NULL, role TEXT,
  members INTEGER NOT NULL,
  head INTEGER NOT NULL, floor INTEGER NOT NULL, lastAt INTEGER,
  read INTEGER NOT NULL,
  readLocal INTEGER NOT NULL,
  readSent INTEGER NOT NULL,
  unread INTEGER NOT NULL, mentions INTEGER NOT NULL,
  lo INTEGER, hi INTEGER,
  notified INTEGER NOT NULL DEFAULT 0,
  muted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ws, id)
) WITHOUT ROWID;

CREATE TABLE pass_room (
  ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  row TEXT NOT NULL,
  PRIMARY KEY (ws, id)
) WITHOUT ROWID;

CREATE TABLE event (
  ws TEXT NOT NULL, room TEXT NOT NULL, seq INTEGER NOT NULL,
  id TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, at INTEGER NOT NULL,
  root TEXT,
  text TEXT,
  mentions TEXT,
  data TEXT,
  redacted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ws, room, seq),
  FOREIGN KEY (ws, room) REFERENCES room(ws, id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE UNIQUE INDEX event_id ON event (ws, id);

CREATE INDEX event_root ON event (ws, room, root, seq) WHERE root IS NOT NULL;

CREATE TABLE tombstone (
  ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE,
  message TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (ws, message)
) WITHOUT ROWID;

CREATE TABLE member (
  ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE, id TEXT NOT NULL,
  kind TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, state TEXT NOT NULL, joinedAt INTEGER NOT NULL,
  PRIMARY KEY (ws, id)
) WITHOUT ROWID;

CREATE TABLE channel (
  ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE, id TEXT NOT NULL,
  name TEXT NOT NULL, visibility TEXT NOT NULL, archived INTEGER NOT NULL,
  joined INTEGER NOT NULL, role TEXT, members INTEGER NOT NULL,
  PRIMARY KEY (ws, id)
) WITHOUT ROWID;

CREATE TABLE block (
  ws TEXT NOT NULL REFERENCES ws(id) ON DELETE CASCADE, member TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (ws, member)
) WITHOUT ROWID;

CREATE TABLE outbox (
  local TEXT PRIMARY KEY,
  ws TEXT NOT NULL, room TEXT NOT NULL,
  actor TEXT NOT NULL, grantId TEXT NOT NULL, generation TEXT NOT NULL,
  text TEXT NOT NULL, mentions TEXT NOT NULL, root TEXT,
  operationId TEXT UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'held', 'failed')),
  reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0, nextAt INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL,
  FOREIGN KEY (ws, room) REFERENCES room(ws, id) ON DELETE CASCADE
);

CREATE INDEX outbox_room ON outbox (ws, room, createdAt);

CREATE TABLE draft (
  ws TEXT NOT NULL, room TEXT NOT NULL, root TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL, mentions TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (ws, room, root),
  FOREIGN KEY (ws, room) REFERENCES room(ws, id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE notice (
  ws TEXT NOT NULL, room TEXT NOT NULL, message TEXT NOT NULL, seq INTEGER NOT NULL,
  PRIMARY KEY (ws, room, message),
  FOREIGN KEY (ws, room) REFERENCES room(ws, id) ON DELETE CASCADE
) WITHOUT ROWID;

INSERT INTO meta (key, value) VALUES ('schema', '1');

INSERT INTO ws (id, name, role, me, membersStale) VALUES ('w_1', 'Team', 'owner', 'u_1', 0);

INSERT INTO member (ws, id, kind, name, role, state, joinedAt) VALUES ('w_1', 'u_1', 'human', 'Sam', 'owner', 'active', 1);

INSERT INTO room (ws, id, kind, visibility, archived, grantId, members, head, floor, read, readLocal, readSent, unread, mentions, muted) VALUES ('w_1', 'c_1', 'channel', 'workspace', 0, 'g_1', 2, 7, 1, 5, 5, 5, 2, 1, 1);

INSERT INTO outbox (local, ws, room, actor, grantId, generation, text, mentions, state, createdAt) VALUES ('l1', 'w_1', 'c_1', 'u_1', 'g_1', 'gen', 'hi', '[]', 'queued', 1);

INSERT INTO draft (ws, room, root, text, mentions, at) VALUES ('w_1', 'c_1', '', 'half a thought', '[]', 1);
