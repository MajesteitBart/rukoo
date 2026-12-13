// The Workspace Durable Object: one SQLite database per workspace, holding a team's chat. WORKSPACES.md is the
// contract, and nothing here is encrypted to its users. Load is shed from in-memory buckets before any query or call.
// Every change runs in one transaction that checks the caller's rights again, so a removal and a send never pass each
// other, and devices are woken after the commit with an empty frame (they read GET /changes under their own access).
// File bytes never pass through here: this object tracks every bucket key it handed out until the bucket deleted it.

import { DurableObject } from 'cloudflare:workers';
import { blob, fromBase64url, hmac, randomBytes, sameBytes, sha256, toBase64url, utf8 } from './bytes.js';
import { accountObject, agentLimits, filesOn, workspaceLimits } from './config.js';
import { pushSwitch } from './webpush.js';
import { fileStore } from './filestore.js';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
// Operation ids older than OPERATION_AGE are refused even without a receipt, and ones further ahead than
// OPERATION_AHEAD can't come from a device that asked the time. A receipt lasts while a retry can still be let in.
const OPERATION_AGE = 30 * DAY;
const OPERATION_AHEAD = 5 * MINUTE;
const RECEIPT_TIME = OPERATION_AGE + DAY;
const FORMER_MEMBERS = 1000;
// A socket stays authorized this long after its session last passed a real sign-in check.
const SOCKET_LEASE = 15 * MINUTE;
const TICKET_TIME = 30 * 1000;
// A device woken less than this long ago is woken again at the end of the window: two fetches a second at most.
// A socket counts as working for push wakes while it answered a ping, or opened, this recently. Rukoo for Android pings
// every 30 seconds while the phone is awake. A phone that dozes stops pinging and doesn't read its socket, which can
// stay open for minutes, so after this long its session gets a push wake instead (#push).
const SOCKET_LIVE = 75 * 1000;
const WAKE_WINDOW = 500;
const INVITE_TIME = DAY;
const INVITE_TIME_MAX = 7 * DAY;
const PENDING_INVITES = 100;
const REMOVED_IDS = 64;
const BADGE_CAP = 100;
const INLINE_EVENTS = 20;
// How long the feed remembers evictions and redactions; an older cursor starts over.
const FEED_DAYS = 14;
const SWEEP_BATCH = 2000;
const PROTOCOL = 'rukoo.workspace.v1';
const DM_DAILY = 20;
const REACTIONS = 20;
// Unsent uploads one member holds, how long a reservation lasts, attempts under way per upload, and when an attempt
// that never reported back counts as dead (an S3 upload stops well before: S3_TIME.upload in filestore.js).
const OPEN_UPLOADS = 20;
const UPLOAD_TIME = HOUR;
const ATTEMPTS = 2;
export const ATTEMPT_TIME = 2 * HOUR;
// How long a failed write may still land in the bucket (S3 can store a PUT the Worker stopped waiting for): deleting
// the workspace waits that long after one (landingUntil), and so does deleting its key (#toTrash).
const LANDING_TIME = 5 * MINUTE;
// Keys one bucket delete takes at most (R2's limit), and when the alarm comes for new trash and after a failed delete.
const TRASH_BATCH = 1000;
const TRASH_SOON = 10 * 1000;
const TRASH_RETRY = 5 * MINUTE;
const CLEARING_BATCH = 1000;
// Events that are no activity: never unread, and they don't move a room's lastAt.
const QUIET = new Set(['reaction.added', 'reaction.removed', 'reaction.cleared', 'message.previewed']);
const FULL = new Set(['owner', 'admin', 'member']);
const ADMIN = new Set(['owner', 'admin']);
// The members who share a room with member ?.
const PEERS = 'SELECT member FROM grants WHERE conversation IN (SELECT conversation FROM grants WHERE member = ?)';

// Agents (WORKSPACES.md) are members of kind and role 'agent', a role in neither FULL nor ADMIN, so role checks refuse
// them unless they name agents. An agent signs in with its own key, "rka_" + its member id without "u_" + "." + a
// 43-character secret; devices see role 'member' with kind 'agent'. The key may do only AGENT operations (#OPS).
const AGENT_PREFIX = 'rka_';
const SEEN_EVERY = MINUTE;
const ANSWERS = new Set(['everyone', 'sponsor', 'members']);

// Integer keys inside, random ids outside; conversation keys are never reused, as receipts outlive them. A DM's dmSet
// is its people's keys, ascending and comma-joined: one open DM per set. #upgrade() adds later tables to old ones.
const RICH_TABLES = `
  CREATE TABLE IF NOT EXISTS reaction (
    conversation INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    emoji TEXT NOT NULL,
    member INTEGER NOT NULL,
    ord INTEGER NOT NULL,
    PRIMARY KEY (conversation, seq, emoji, member)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS upload (
    n INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    member INTEGER NOT NULL,
    conversation INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    state TEXT NOT NULL,
    key TEXT,
    createdAt INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL,
    seq INTEGER,
    pos INTEGER,
    preview INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS upload_open ON upload (member, expiresAt) WHERE seq IS NULL;
  CREATE INDEX IF NOT EXISTS upload_expiry ON upload (expiresAt) WHERE seq IS NULL;
  CREATE INDEX IF NOT EXISTS upload_message ON upload (conversation, seq);
  CREATE TABLE IF NOT EXISTS attempt (
    key TEXT PRIMARY KEY,
    upload INTEGER,
    size INTEGER NOT NULL,
    charge INTEGER NOT NULL,
    at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS attempt_upload ON attempt (upload);
  CREATE INDEX IF NOT EXISTS attempt_at ON attempt (at);
  CREATE TABLE IF NOT EXISTS trash (
    key TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS trash_at ON trash (at);
`;

// keyHash is the SHA-256 of an agent's key secret (null once removed). An agent_reply row is one reply to one part of
// one trigger: its primary key keeps a trigger to one reply per part, whichever runner posts it.
const AGENT_TABLES = `
  CREATE TABLE IF NOT EXISTS agent (
    member INTEGER PRIMARY KEY,
    answers TEXT NOT NULL,
    members TEXT NOT NULL DEFAULT '[]',
    agents INTEGER NOT NULL DEFAULT 0,
    keyHash BLOB,
    keyVersion INTEGER NOT NULL DEFAULT 1,
    lastSeen INTEGER,
    createdAt INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS agent_reply (
    agent INTEGER NOT NULL,
    conversation INTEGER NOT NULL,
    triggerSeq INTEGER NOT NULL,
    part INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (agent, conversation, triggerSeq, part)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS agent_reply_at ON agent_reply (agent, at);
  CREATE INDEX IF NOT EXISTS agent_reply_seq ON agent_reply (agent, conversation, seq);
  CREATE INDEX IF NOT EXISTS member_sponsor ON member (sponsor) WHERE sponsor IS NOT NULL;
`;

// An upload goes reserved, uploading, ready, then bound to a message (seq, pos) or a link card (preview). attempt and
// trash hold the keys of writes under way and of objects to delete; fileBytes counts all of them.
const SCHEMA = `
  CREATE TABLE workspace (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    wid TEXT NOT NULL,
    name TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    generation TEXT NOT NULL,
    rev INTEGER NOT NULL,
    feedFloor INTEGER NOT NULL,
    membersRev INTEGER NOT NULL,
    channelsRev INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    fileBytes INTEGER NOT NULL DEFAULT 0,
    landingUntil INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE member (
    n INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    incarnation TEXT UNIQUE,
    account TEXT,
    ref INTEGER,
    role TEXT NOT NULL,
    state TEXT NOT NULL,
    name TEXT NOT NULL,
    joinedAt INTEGER NOT NULL,
    endedAt INTEGER,
    rev INTEGER NOT NULL DEFAULT 0,
    blocksRev INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'human',
    sponsor INTEGER
  );
  CREATE TABLE IF NOT EXISTS retired (incarnation TEXT PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE conversation (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    visibility TEXT NOT NULL,
    name TEXT NOT NULL,
    createdBy INTEGER NOT NULL,
    createdAt INTEGER NOT NULL,
    archivedAt INTEGER,
    head INTEGER NOT NULL,
    floor INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    roster INTEGER NOT NULL DEFAULT 0,
    dmSet TEXT,
    closedWhy TEXT,
    last INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX conversation_dm_open ON conversation (dmSet) WHERE dmSet IS NOT NULL AND archivedAt IS NULL;
  CREATE TABLE block (
    blocker INTEGER NOT NULL,
    blocked INTEGER NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (blocker, blocked)
  ) WITHOUT ROWID;
  CREATE INDEX block_blocked ON block (blocked);
  CREATE TABLE dm_start (member INTEGER NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX dm_start_member ON dm_start (member, at);
  CREATE TABLE grants (
    member INTEGER NOT NULL,
    conversation INTEGER NOT NULL,
    id TEXT NOT NULL,
    role TEXT NOT NULL,
    startSeq INTEGER NOT NULL,
    readSeq INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    readMark INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (member, conversation)
  ) WITHOUT ROWID;
  CREATE INDEX grants_conversation ON grants (conversation);
  CREATE TABLE evicted (
    member INTEGER NOT NULL,
    conversation TEXT NOT NULL,
    rev INTEGER NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (member, conversation)
  ) WITHOUT ROWID;
  CREATE TABLE event (
    conversation INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    id BLOB NOT NULL,
    kind TEXT NOT NULL,
    actor INTEGER NOT NULL,
    at INTEGER NOT NULL,
    root BLOB,
    text TEXT,
    data TEXT,
    size INTEGER NOT NULL DEFAULT 0,
    op BLOB,
    opHash BLOB,
    redactedAt INTEGER,
    previews TEXT,
    noPreviews INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation, seq)
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX event_id ON event (id);
  CREATE UNIQUE INDEX event_op ON event (actor, op) WHERE op IS NOT NULL;
  CREATE INDEX event_at ON event (at);
${RICH_TABLES}
${AGENT_TABLES}
  CREATE TABLE receipt (
    actor INTEGER NOT NULL,
    op BLOB NOT NULL,
    conversation INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    id BLOB NOT NULL,
    opHash BLOB NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (actor, op)
  ) WITHOUT ROWID;
  CREATE TABLE mention (
    member INTEGER NOT NULL,
    conversation INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY (member, conversation, seq)
  ) WITHOUT ROWID;
  CREATE TABLE removal (
    conversation INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    id BLOB NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (conversation, rev)
  ) WITHOUT ROWID;
  CREATE TABLE invite (
    id TEXT PRIMARY KEY,
    hash BLOB NOT NULL UNIQUE,
    issuer INTEGER NOT NULL,
    role TEXT NOT NULL,
    channels TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL,
    redeemedBy INTEGER,
    redeemedAt INTEGER,
    revokedAt INTEGER
  );
  CREATE TABLE ticket (
    nonce TEXT PRIMARY KEY,
    member INTEGER NOT NULL,
    session TEXT NOT NULL,
    expiresAt INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS upgrade (step TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
`;

// Token buckets per caller and lane (tokens held, added per second), then the workspace ceiling, which control skips
// so removals go through while it is busy. dm sheds DM-start retry storms. Non-members share the strangers' bucket.
const LANES = {
  fetch: { burst: 60, rate: 8 },
  send: { burst: 30, rate: 3 },
  dm: { burst: 10, rate: 0.1 },
  ticket: { burst: 6, rate: 0.2 },
  control: { burst: 60, rate: 5 }
};
const WORKSPACE_LANE = { burst: 600, rate: 300 };
const STRANGER_LANE = { burst: 30, rate: 2 };
// Flags of an operation in #OPS: an agent's key may do it, and it runs in one transaction (#write).
const AGENT = 1;
const WRITE = 2;

// A refusal thrown inside a transaction: the transaction rolls back and the caller gets this answer.
class Refusal extends Error {
  constructor(status, error, message, extra = {}, headers) {
    super(message);
    this.reply = { status, body: { error, message, ...extra }, headers };
  }
}

function reply(status, body = null, headers) {
  return { status, body, headers };
}

// Outsiders get the same 404 whether a workspace exists or not, and a private channel looks like one never made.
const NO_WORKSPACE = () => new Refusal(404, 'not_found', 'There is no such workspace.', { scope: 'workspace' });
const NO_CONVERSATION = () => new Refusal(404, 'not_found', 'There is no such conversation.', { scope: 'conversation' });
const NO_MEMBER = () => new Refusal(404, 'not_found', 'There is no member with this id.');
const NOT_IN_CHANNEL = () => new Refusal(404, 'not_found', 'There is no member with this id in the channel.');
const NO_MESSAGE = () => new Refusal(404, 'not_found', 'There is no message with this id here.');
const NOTHING_HERE = () => new Refusal(404, 'not_found', 'There is nothing here.');
const FORBIDDEN = (message) => new Refusal(403, 'forbidden', message);
const INVALID = (message, field) => new Refusal(400, 'invalid', message, { field });
const SIGN_IN = () => new Refusal(401, 'unauthorized', 'Sign in again.', { scope: 'account' });
const LAST_OWNER = () => new Refusal(409, 'last_owner', 'A workspace needs an owner. Appoint another one first.');
const NAME_TAKEN = () => new Refusal(409, 'name_taken', 'There is already a channel with this name.');
const BAD_ANSWERS = () => INVALID('answers must be everyone, sponsor or members.', 'answers');
const BUSY = (message) => new Refusal(503, 'unavailable', message, {}, { 'retry-after': '30' });
const RATE_LIMITED = (message, extra, wait) =>
  new Refusal(429, 'rate_limited', message, extra, { 'retry-after': String(wait) });
const TOO_MANY = (wait) => RATE_LIMITED('Too many requests. Try again shortly.', { scope: 'workspace' }, wait).reply;
// One answer for every DM that can't be started for a reason the caller mustn't learn (WORKSPACES.md, Direct messages).
const DM_UNAVAILABLE = () =>
  new Refusal(403, 'dm_unavailable', "You can't start a conversation with these people.", { field: 'members' });
const ARCHIVED = (c) =>
  new Refusal(409, 'archived', c.kind === 'dm' ? 'This conversation is closed.' : 'This channel is archived.', { scope: 'conversation' });
// An upload a PUT can't go to: sent already, cancelled, expired or never made.
const INVALID_STATE = () => new Refusal(409, 'invalid_state', 'This upload was sent, cancelled or has expired. Attach the file again.');
const FILES_QUOTA = () =>
  new Refusal(413, 'quota', 'This workspace has no room for more files. Remove some first.', { scope: 'workspace', limit: 'files' });
// An agent key that isn't one here: wrong, replaced, removed, or its sponsor can no longer have agents.
const AGENT_UNAUTHORIZED = () => new Refusal(401, 'unauthorized', 'This agent key is not valid here.', { scope: 'agent' });
const NOT_ANSWERED = (reason, message) => new Refusal(403, 'not_answered', message, { reason });

function newId(prefix) {
  return `${prefix}_${toBase64url(randomBytes(16))}`;
}

function eventId(bytes) {
  return `e_${toBase64url(new Uint8Array(bytes))}`;
}

// The 16 bytes of an "e_…" id, or null.
function eventBytes(id) {
  const bytes = typeof id === 'string' && id.startsWith('e_') ? fromBase64url(id.slice(2)) : null;
  return bytes && bytes.length === 16 ? bytes : null;
}

// A fresh secret and its SHA-256. Only the hash is ever kept.
async function newSecret() {
  const secret = toBase64url(randomBytes(32));
  return { secret, hash: await sha256(utf8(secret)) };
}

// A retry-after: the whole seconds until a time, at least one.
function secondsUntil(at, now) {
  return Math.max(1, Math.ceil((at - now) / 1000));
}

function marks(values) {
  return values.map(() => '?').join(', ');
}

// The name an agent's key starts with, and which its buckets are kept under.
function agentName(id) {
  return `${AGENT_PREFIX}${id.slice(2)}`;
}

// A person's message stores its mentions as a list; an agent's reply stores them with its trigger, depth and origin
// (the member id of the person who started the chain).
function storedReply(data) {
  const value = data ? JSON.parse(data) : [];
  if (Array.isArray(value)) return { mentions: value, depth: 0, origin: null };
  return { mentions: value.mentions ?? [], depth: value.depth ?? 0, origin: value.origin ?? null };
}

// A member as the directory shows them. Older apps take only the four roles, so an agent is role 'member' with kind
// 'agent' and its reply settings in agent (#memberOut).
function memberOut(row, agent = null) {
  const { id, name, state, joinedAt } = row;
  if (row.kind === 'agent') {
    return { id, kind: 'agent', name, role: 'member', state, joinedAt, ...(agent ? { agent } : {}) };
  }
  return { id, kind: 'human', name, role: row.role, state, joinedAt };
}

// A file as a message carries it. Width and height only for an image that gave them.
function fileOut(row) {
  const out = { id: row.id, name: row.name, type: row.type, size: row.size };
  if (row.width && row.height) Object.assign(out, { width: row.width, height: row.height });
  return out;
}

// A new bucket key under the workspace's own prefix, by which a deleted workspace's leftovers can be found.
function fileKey(wid) {
  return `ws/${wid}/${toBase64url(randomBytes(16))}`;
}

function closeSocket(ws, code, reason) {
  try {
    ws.close(code, reason);
  } catch {
    // Already closed.
  }
}

class Bucket {
  constructor({ burst, rate }, now) {
    this.burst = burst;
    this.rate = rate;
    this.tokens = burst;
    this.at = now;
  }

  // Takes a token: 0 when there was one, else the seconds until there is.
  take(now) {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) / 1000) * this.rate);
    this.at = now;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 0;
    }
    return Math.max(1, Math.ceil((1 - this.tokens) / this.rate));
  }
}

export class Workspace extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Tables are made with the workspace: a request for an id nobody made leaves its object empty.
    this.present = this.#hasTable('workspace');
    // Kept in memory: a join still waiting on its account when the workspace is deleted gives its reference back.
    this.wid = this.present ? this.#ws().wid : null;
    if (this.present) this.#upgrade();
    // Members' accounts, and active agents' current key hashes by key name, so a request gets its buckets before any
    // query runs (request). Agent changes update agentKeys once their transaction commits.
    this.accounts = new Set();
    this.agentKeys = new Map();
    if (this.present) {
      for (const row of this.#rows("SELECT account FROM member WHERE state = 'active' AND account IS NOT NULL")) {
        this.accounts.add(row.account);
      }
      const agents = this.#rows(
        `SELECT m.id, a.keyHash FROM member m JOIN agent a ON a.member = m.n
         WHERE m.state = 'active' AND m.kind = 'agent' AND a.keyHash IS NOT NULL`
      );
      for (const row of agents) this.agentKeys.set(agentName(row.id), new Uint8Array(row.keyHash));
    }
    // What a change asks to happen once its transaction has committed, such as closing an agent's sockets (#write).
    this.after = [];
    const now = Date.now();
    this.buckets = new Map();
    this.strangers = new Bucket(STRANGER_LANE, now);
    // A PUT carries no session, only its upload link: each upload gets a stranger's allowance of its own.
    this.uploadLanes = new Map();
    this.ceiling = new Bucket(WORKSPACE_LANE, now);
    // The earliest time a change asked the alarm for (#alarmBy), and how many deletions are deleting this workspace's
    // files right now: no write to the bucket starts meanwhile.
    this.alarmAt = null;
    this.deleting = 0;
    this.lastWake = new Map();
    this.trailing = new Map();
    this.wakes = new Set();
    this.pushes = new Set();
    this.key = null;
    this.checking = new Set();
    // A device's keepalive is answered without waking this object, and renews nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // Brings a workspace made before DMs, rich messages or agents up to date before it answers anything. Every step can
  // run again; one-time data changes are recorded in the upgrade table, which a new workspace fills at creation.
  #upgrade() {
    const has = (table, column) => this.sql.exec(`PRAGMA table_info(${table})`).toArray().some((c) => c.name === column);
    if (!has('member', 'blocksRev')) this.sql.exec('ALTER TABLE member ADD COLUMN blocksRev INTEGER NOT NULL DEFAULT 0');
    if (!has('conversation', 'dmSet')) this.sql.exec('ALTER TABLE conversation ADD COLUMN dmSet TEXT');
    if (!has('conversation', 'closedWhy')) this.sql.exec('ALTER TABLE conversation ADD COLUMN closedWhy TEXT');
    // Every older event counts as activity. Column and values come in one step, or a restart could leave lastAt null.
    if (!has('conversation', 'last')) {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('ALTER TABLE conversation ADD COLUMN last INTEGER NOT NULL DEFAULT 0');
        this.sql.exec('UPDATE conversation SET last = head');
      });
    }
    if (!has('grants', 'readMark')) this.sql.exec('ALTER TABLE grants ADD COLUMN readMark INTEGER NOT NULL DEFAULT 0');
    if (!has('event', 'previews')) this.sql.exec('ALTER TABLE event ADD COLUMN previews TEXT');
    if (!has('event', 'noPreviews')) this.sql.exec('ALTER TABLE event ADD COLUMN noPreviews INTEGER NOT NULL DEFAULT 0');
    if (!has('workspace', 'fileBytes')) this.sql.exec('ALTER TABLE workspace ADD COLUMN fileBytes INTEGER NOT NULL DEFAULT 0');
    if (!has('workspace', 'landingUntil')) this.sql.exec('ALTER TABLE workspace ADD COLUMN landingUntil INTEGER NOT NULL DEFAULT 0');
    // Agents: every member of a workspace made before them is a person.
    if (!has('member', 'kind')) this.sql.exec("ALTER TABLE member ADD COLUMN kind TEXT NOT NULL DEFAULT 'human'");
    if (!has('member', 'sponsor')) this.sql.exec('ALTER TABLE member ADD COLUMN sponsor INTEGER');
    this.sql.exec(RICH_TABLES);
    this.sql.exec(AGENT_TABLES);
    this.sql.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS conversation_dm_open ON conversation (dmSet) WHERE dmSet IS NOT NULL AND archivedAt IS NULL;
      CREATE TABLE IF NOT EXISTS block (
        blocker INTEGER NOT NULL,
        blocked INTEGER NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY (blocker, blocked)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS block_blocked ON block (blocked);
      CREATE TABLE IF NOT EXISTS dm_start (member INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS dm_start_member ON dm_start (member, at);
      CREATE TABLE IF NOT EXISTS upgrade (step TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
    `);
    // Messages removed before removals cleared their reactions (#redact) still say who reacted with what. Requests
    // wait until that is cleared.
    if (!this.#any("SELECT 1 FROM upgrade WHERE step = 'reactions.cleared'")) {
      this.ctx.blockConcurrencyWhile(() => this.#clearRemovedReactions());
    }
  }

  // Turns the reaction events of every removed message into reaction.cleared, as #redact does now: newest first,
  // CLEARING_BATCH per transaction, noting each message.redacted in upgrade_removed before its reactions are met (a
  // removal follows them and retention deletes oldest first). upgrade_at keeps the position, so a stopped object resumes.
  async #clearRemovedReactions() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS upgrade_at (step TEXT PRIMARY KEY, conversation INTEGER NOT NULL, seq INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS upgrade_removed (
        conversation INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        target TEXT NOT NULL,
        actor INTEGER NOT NULL,
        PRIMARY KEY (conversation, seq)
      ) WITHOUT ROWID;
    `);
    // Writes without an await between them commit together, so each batch is made durable before the next one starts.
    while (!this.ctx.storage.transactionSync(() => this.#clearReactionsBatch())) await this.ctx.storage.sync();
  }

  // One batch of #clearRemovedReactions: true when it was the last.
  #clearReactionsBatch() {
    const at = this.#row("SELECT conversation, seq FROM upgrade_at WHERE step = 'reactions.cleared'");
    const rows = this.#rows(
      `SELECT conversation, seq, kind, actor,
         CASE WHEN kind IN ('reaction.added', 'reaction.removed', 'message.redacted') THEN data END AS data
       FROM event ${at ? 'WHERE (conversation, seq) < (?, ?)' : ''} ORDER BY conversation DESC, seq DESC LIMIT ?`,
      ...(at ? [at.conversation, at.seq] : []),
      CLEARING_BATCH
    );
    for (const row of rows) {
      if (row.data === null) continue;
      const { target, targetSeq } = JSON.parse(row.data);
      if (row.kind === 'message.redacted') {
        const note = 'INSERT OR REPLACE INTO upgrade_removed (conversation, seq, target, actor) VALUES (?, ?, ?, ?)';
        this.sql.exec(note, row.conversation, targetSeq, target, row.actor);
        continue;
      }
      const query = 'SELECT target, actor FROM upgrade_removed WHERE conversation = ? AND seq = ?';
      const removal = this.#row(query, row.conversation, targetSeq);
      if (!removal) continue;
      const data = JSON.stringify({ target: removal.target, targetSeq });
      const update = "UPDATE event SET kind = 'reaction.cleared', actor = ?, data = ? WHERE conversation = ? AND seq = ?";
      this.sql.exec(update, removal.actor, data, row.conversation, row.seq);
    }
    if (rows.length === CLEARING_BATCH) {
      const last = rows.at(-1);
      const mark = "INSERT OR REPLACE INTO upgrade_at (step, conversation, seq) VALUES ('reactions.cleared', ?, ?)";
      this.sql.exec(mark, last.conversation, last.seq);
      return false;
    }
    this.sql.exec('DROP TABLE upgrade_at');
    this.sql.exec('DROP TABLE upgrade_removed');
    this.sql.exec("INSERT OR IGNORE INTO upgrade (step, at) VALUES ('reactions.cleared', ?)", Date.now());
    return true;
  }

  // ---- Called by the Worker ----

  // Makes the workspace with its first owner and a first channel. who is what Account.principal() answered.
  async create(who, input) {
    if (this.present) return reply(409, { error: 'exists', message: 'This workspace already exists.' });
    // The maker's account may have been deleted since it asked, and have told this object already (retire).
    const retired = this.#hasTable('retired') && this.#any('SELECT 1 FROM retired WHERE incarnation = ?', who.incarnation);
    if (retired) return SIGN_IN().reply;
    const now = Date.now();
    const me = this.ctx.storage.transactionSync(() => {
      this.sql.exec(SCHEMA);
      const row = { id: 1, wid: input.id, name: input.name, createdAt: now, generation: toBase64url(randomBytes(16)) };
      this.#insert('workspace', { ...row, rev: 0, feedFloor: 0, membersRev: 0, channelsRev: 0, bytes: 0 });
      // Its removals clear their reactions themselves, so the backfill for older workspaces has nothing to do here.
      this.sql.exec("INSERT OR IGNORE INTO upgrade (step, at) VALUES ('reactions.cleared', ?)", now);
      const owner = this.#addMember(who, 'owner', input.displayName, now);
      this.#newChannel(owner, { name: 'general', visibility: 'workspace' }, now);
      return owner;
    });
    this.present = true;
    this.wid = input.id;
    this.accounts.add(who.name);
    await this.ctx.storage.setAlarm(now + DAY);
    return this.#welcome(201, me);
  }

  // Every other route. token is the caller's session token, op one of #OPS, args what the Worker checked.
  async request(token, op, args = {}) {
    const dot = token.indexOf('.');
    const name = token.slice(0, dot);
    // An agent key's name has 26 characters, an account's 43. An agent's name is its public member id, so only a key
    // whose secret matches the hash in memory gets its buckets. No query runs before the buckets.
    const agent = name.length === AGENT_PREFIX.length + 22 && name.startsWith(AGENT_PREFIX);
    const hash = agent ? await sha256(utf8(token.slice(dot + 1))) : null;
    const known = agent ? this.agentKeys.has(name) && sameBytes(this.agentKeys.get(name), hash) : this.accounts.has(name);
    const wait = this.#admit(known ? name : null, op, Date.now());
    if (wait) return TOO_MANY(wait);
    if (agent) return this.#run(() => this.#agentRequest(name, hash, op, args));
    const who = await accountObject(this.env, name).principal(token);
    if (who.status !== 200) return reply(who.status, { ...who.body, scope: 'account' });
    // Joining and an invitation's preview come before the caller is a member, and set no alarm.
    const before = op === 'join' || op === 'invite.preview';
    return this.#run(async () => {
      if (!this.present) throw NO_WORKSPACE();
      if (op === 'join') return this.#join(token, who, args);
      if (op === 'invite.preview') return this.#preview(args);
      const me = this.#actor(who);
      if (!me) throw NO_WORKSPACE();
      this.#renew(who.session);
      return this.#dispatch(op, me, who, args);
    }, !before);
  }

  // A request with an agent's key, checked against the hash kept here: the agent is active, the key is its current
  // one and its sponsor is still a full member. A post checks the agent again in its own transaction (#post).
  async #agentRequest(name, hash, op, args) {
    if (!this.present || agentLimits(this.env).agents === 0) throw AGENT_UNAUTHORIZED();
    const row = this.#keyedAgent('id', `u_${name.slice(AGENT_PREFIX.length)}`);
    if (!row || !sameBytes(new Uint8Array(row.keyHash), hash)) throw AGENT_UNAUTHORIZED();
    const { keyHash, ...me } = row;
    if (!(Workspace.#OPS[op]?.[1] & AGENT)) throw new Refusal(403, 'agent_forbidden', "An agent's key can't do this.");
    const now = Date.now();
    if (me.lastSeen === null || now - me.lastSeen >= SEEN_EVERY) this.sql.exec('UPDATE agent SET lastSeen = ? WHERE member = ?', now, me.n);
    const session = this.#agentSession(me);
    this.#renew(session);
    return this.#dispatch(op, me, { session }, args);
  }

  // The active agent with its key hash, key version and lastSeen, by member id or key, while its key is set and its
  // sponsor is an active full member. Otherwise null.
  #keyedAgent(column, value) {
    const row = this.#row(
      `SELECT m.*, a.keyHash, a.keyVersion, a.lastSeen FROM member m JOIN agent a ON a.member = m.n
       WHERE m.${column} = ? AND m.kind = 'agent' AND m.state = 'active'`,
      value
    );
    return row && row.keyHash && this.#sponsorQualifies(row.sponsor) ? row : null;
  }

  #sponsorQualifies(n) {
    const sponsor = this.#row("SELECT role, kind FROM member WHERE n = ? AND state = 'active'", n);
    return Boolean(sponsor && sponsor.kind !== 'agent' && FULL.has(sponsor.role));
  }

  // What stands for a session for an agent. Its tickets and sockets carry it, so a new key ends both.
  #agentSession(agent) {
    return `agent:${agent.id}:${agent.keyVersion}`;
  }

  // The session agent n holds right now, or null: removed, without a key, or its sponsor can't have agents any more.
  #currentAgentSession(n) {
    const row = this.#keyedAgent('n', n);
    return row ? this.#agentSession(row) : null;
  }

  // ---- Called by the Worker for files and link cards ----

  // A PUT to an upload link, before any byte is written: whether the upload takes one now, and a fresh key for this
  // attempt, recorded first so that no key in the bucket is ever unknown. length is the Content-Length.
  async startAttempt(id, length) {
    const wait = this.#admitUpload(id, Date.now());
    if (wait) return TOO_MANY(wait);
    return this.#run(() => this.#write(() => this.#startAttempt(id, length, Date.now())));
  }

  // The end of a PUT: ok when the bucket took the bytes and digest. gone: the workspace was deleted, or is deleting its
  // files and the key went to the trash, which goes with the database; the Worker then deletes the key itself.
  async finishAttempt(id, key, size, ok) {
    if (!this.present) return { status: 404, body: NO_WORKSPACE().reply.body, gone: true };
    return this.#run(() =>
      this.#write(() => {
        const answer = this.#finishAttempt(id, key, size, ok, Date.now());
        const trashed = this.deleting && this.#any('SELECT 1 FROM trash WHERE key = ?', key);
        return trashed ? { ...answer, gone: true } : answer;
      })
    );
  }

  // A key for a link card's image, recorded before it is written; null without room or when the message gets no cards.
  async previewKey(conversation, message, size) {
    if (!this.present || !filesOn(this.env)) return null;
    const key = await this.#run(() => this.#write(() => this.#previewKey(conversation, message, size, Date.now())));
    return typeof key === 'string' ? key : null;
  }

  async publishPreviews(conversation, message, previews, discard = []) {
    if (!this.present) return { published: false, gone: true };
    return this.#run(() => this.#write(() => this.#publishPreviews(conversation, message, previews, discard, Date.now())));
  }

  // Whether this workspace was made. The Worker and the registry ask when an answer to making it got lost.
  async exists() {
    return this.present;
  }

  // Whether an invitation secret can still be used, for a sign-up that offers it in place of an invite code.
  async inviteOpen(secret) {
    if (!this.present || typeof secret !== 'string') return false;
    try {
      this.#usable(await sha256(utf8(secret)), Date.now());
      return this.present;
    } catch (err) {
      if (err instanceof Refusal) return false;
      throw err;
    }
  }

  // What an account incarnation is here, for GET /v1/workspaces.
  async membership(incarnation) {
    const member = this.present && this.#row('SELECT role, state FROM member WHERE incarnation = ?', incarnation);
    if (!member) return { state: 'none' };
    if (member.state !== 'active') return { state: 'former' };
    const ws = this.#ws();
    return { state: 'active', id: ws.wid, name: ws.name, role: member.role };
  }

  // An account was deleted (Account, #cleanup): its membership ends, its name goes, and nothing still on its way in
  // under that incarnation can commit. What it wrote stays, under a deleted member, until retention removes it.
  async retire(incarnation) {
    const now = Date.now();
    if (!this.present) {
      // Only an account with a reference asks, so this workspace is on its way to being made: the note stops create().
      this.sql.exec('CREATE TABLE IF NOT EXISTS retired (incarnation TEXT PRIMARY KEY, at INTEGER NOT NULL)');
      this.sql.exec('INSERT OR IGNORE INTO retired (incarnation, at) VALUES (?, ?)', incarnation, now);
      return true;
    }
    const gone = this.#write(() => {
      this.sql.exec('INSERT OR IGNORE INTO retired (incarnation, at) VALUES (?, ?)', incarnation, now);
      const member = this.#row('SELECT * FROM member WHERE incarnation = ?', incarnation);
      if (!member) return null;
      if (member.state === 'active') this.#endMembership(member, member, now);
      // Its agents go with it, also when it had left already: they went then.
      this.#dropSponsored(member, member, now);
      this.sql.exec(
        `UPDATE member SET state = 'deleted', incarnation = NULL, account = NULL, ref = NULL, name = '',
           endedAt = COALESCE(endedAt, ?) WHERE n = ?`,
        now, member.n
      );
      // None of its blocks are kept. Whoever had blocked it loads their list again.
      const blockers = this.#rows('DELETE FROM block WHERE blocked = ? RETURNING blocker', member.n);
      for (const row of blockers) this.#blocksChanged(row.blocker);
      this.sql.exec('DELETE FROM block WHERE blocker = ?', member.n);
      this.#memberChanged(member);
      return member;
    });
    if (gone) this.#forget(gone);
    // A DM that closed with the account before anyone wrote in it was deleted, with any upload that waited for it.
    await this.#settle();
    return true;
  }

  // The socket a device waits on. The Worker checked the ticket's signature and passes its nonce; the ticket was issued
  // here, to one session, and works once.
  async fetch(request) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response(null, { status: 426 });
    // A workspace deleted after it issued the ticket: the Worker answers its 404.
    if (!this.present) return new Response(null, { status: 404 });
    const now = Date.now();
    const nonce = request.headers.get('x-ticket') || '';
    const active = (n) => this.#row("SELECT n, kind, incarnation, account FROM member WHERE n = ? AND state = 'active'", n);
    // An agent's ticket holds its key version, which must still be the agent's current one.
    const holds = (row) => {
      const member = active(row.member);
      return Boolean(member && (member.kind !== 'agent' || this.#currentAgentSession(member.n) === row.session));
    };
    const asked = this.#row('SELECT member, session, expiresAt FROM ticket WHERE nonce = ?', nonce);
    const holder = asked && asked.expiresAt > now ? active(asked.member) : null;
    // A ticket being checked right now is in use: a second upgrade with it gets no check of its own.
    if (!holder || this.checking.has(nonce)) return new Response(null, { status: 401 });
    // The session may have been signed out since; only its account knows. An agent's key is known here.
    this.checking.add(nonce);
    let alive;
    try {
      alive = holder.kind === 'agent' ? holds(asked) : await accountObject(this.env, holder.account).session(holder.incarnation, asked.session);
    } finally {
      this.checking.delete(nonce);
    }
    // The workspace may have been deleted while the account answered; its database is gone with it.
    if (!this.present) return new Response(null, { status: 404 });
    if (!alive) {
      this.sql.exec('DELETE FROM ticket WHERE nonce = ?', nonce);
      return new Response(null, { status: 401 });
    }
    // That waited, so the ticket is taken and the member checked again in one step: a ticket opens one socket.
    const ticket = this.ctx.storage.transactionSync(() => {
      const row = this.#row('DELETE FROM ticket WHERE nonce = ? RETURNING member, session, expiresAt', nonce);
      return row && row.expiresAt > Date.now() && holds(row) ? row : null;
    });
    if (!ticket) return new Response(null, { status: 401 });
    if (this.ctx.getWebSockets().length >= workspaceLimits(this.env).sockets) {
      return new Response(null, { status: 429, headers: { 'retry-after': '60' } });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [`m:${ticket.member}`, `s:${ticket.session}`]);
    pair[1].serializeAttachment({ m: ticket.member, s: ticket.session, until: now + SOCKET_LEASE, at: now });
    const headers = request.headers.get('x-protocol') ? { 'sec-websocket-protocol': PROTOCOL } : {};
    return new Response(null, { status: 101, webSocket: pair[0], headers });
  }

  // Devices have nothing to say on this socket; a frame is answered with silence.
  async webSocketMessage() {}

  async webSocketClose(ws, code) {
    closeSocket(ws, code === 1005 || code === 1006 ? 1000 : code);
  }

  async webSocketError(ws) {
    closeSocket(ws, 1011);
  }

  // At least daily: retention, what the feed no longer needs, spent tickets and invitations, uploads that expired
  // unsent, then the trash leaves the bucket. It comes sooner for trash, an expiring upload or a sweep left unfinished.
  async alarm() {
    if (!this.present) return;
    const now = Date.now();
    const limits = workspaceLimits(this.env);
    let more = false;
    try {
      more = this.#write(() => {
        this.sql.exec('DELETE FROM ticket WHERE expiresAt <= ?', now);
        this.sql.exec('DELETE FROM invite WHERE expiresAt <= ?', now - 30 * DAY);
        this.sql.exec('DELETE FROM retired WHERE at <= ?', now - 30 * DAY);
        this.sql.exec('DELETE FROM receipt WHERE at <= ?', now - RECEIPT_TIME);
        this.sql.exec('DELETE FROM dm_start WHERE at <= ?', now - DAY);
        this.#trimFeed(now - FEED_DAYS * DAY);
        const files = this.#expireUploads(now);
        return this.#expire(now - limits.retentionDays * DAY, now) || files;
      });
    } catch (err) {
      // A sweep that fails is tried again tomorrow. Without the next alarm, retention would stop for good.
      console.error('A workspace could not run its daily sweep:', err?.stack || err);
    }
    let failed = false;
    try {
      more = (await this.#emptyTrash()) || more;
    } catch (err) {
      failed = true;
      console.error('A workspace could not delete files from its bucket:', err?.message || err);
    }
    this.alarmAt = null;
    if (this.present) await this.ctx.storage.setAlarm(this.#nextAlarm(now, more, failed));
  }

  // ---- Load shedding, transactions and sockets ----

  // 0 to let a request in, else the seconds to wait, before any query or call. The caller's own bucket comes first, so
  // one over its allowance takes nothing from the ceiling. name: an account or a matched agent key name; null: stranger.
  #admit(name, op, now) {
    const lane = Workspace.#OPS[op]?.[0] ?? 'send';
    let wait;
    if (name === null) wait = this.strangers.take(now);
    else {
      if (!this.buckets.has(name)) this.buckets.set(name, {});
      const mine = this.buckets.get(name);
      mine[lane] ??= new Bucket(LANES[lane], now);
      wait = mine[lane].take(now);
    }
    if (wait || lane === 'control') return wait;
    return this.ceiling.take(now);
  }

  // A request that passed a real sign-in check keeps its session's sockets authorized, rewritten only once a good part
  // of the lease is gone.
  #renew(session) {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets(`s:${session}`)) {
      const state = ws.deserializeAttachment();
      if (state && state.until - now < SOCKET_LEASE / 2) ws.serializeAttachment({ ...state, until: now + SOCKET_LEASE });
    }
  }

  // Runs a change in one transaction; a Refusal thrown inside rolls it back. Only after the commit are the devices it
  // concerns woken and what it asked for afterwards (this.after) done.
  #write(fn) {
    this.wakes = new Set();
    this.pushes = new Set();
    this.after = [];
    // A request that was waiting when the workspace was deleted finds nothing to write to.
    const result = this.ctx.storage.transactionSync(() => {
      if (!this.present) throw NO_WORKSPACE();
      return fn();
    });
    const { wakes, pushes, after } = this;
    this.wakes = new Set();
    this.pushes = new Set();
    this.after = [];
    this.#wake(wakes);
    this.#push(pushes);
    for (const step of after) step();
    return result;
  }

  // Runs a call: a Refusal becomes its answer and, with settle, an alarm a change asked for is set afterwards.
  async #run(fn, settle = true) {
    try {
      const result = await fn();
      if (settle) await this.#settle();
      return result;
    } catch (err) {
      if (err instanceof Refusal) return err.reply;
      throw err;
    }
  }

  // Asks the alarm to come by at. A transaction can't wait on the alarm, so #settle() sets it later; a change that
  // rolled back may have asked too, which costs an early alarm and nothing else.
  #alarmBy(at) {
    this.alarmAt = this.alarmAt === null ? at : Math.min(this.alarmAt, at);
  }

  async #settle() {
    const at = this.alarmAt;
    this.alarmAt = null;
    if (at === null || !this.present) return;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at) await this.ctx.storage.setAlarm(at);
  }

  // A PUT's allowance: per upload, as a stranger's, then the ceiling. Old entries go first; an upload that comes back
  // later gets a full allowance, which a PUT every half second at most can't turn into a flood.
  #admitUpload(id, now) {
    let bucket = this.uploadLanes.get(id);
    if (!bucket) {
      if (this.uploadLanes.size >= 1000) this.uploadLanes.delete(this.uploadLanes.keys().next().value);
      bucket = new Bucket(STRANGER_LANE, now);
      this.uploadLanes.set(id, bucket);
    }
    return bucket.take(now) || this.ceiling.take(now);
  }

  #wake(members) {
    const now = Date.now();
    for (const n of members) {
      const since = now - (this.lastWake.get(n) ?? 0);
      if (since >= WAKE_WINDOW) this.#send(n, now);
      else if (!this.trailing.has(n)) {
        const send = () => {
          this.trailing.delete(n);
          this.#send(n, Date.now());
        };
        this.trailing.set(n, setTimeout(send, WAKE_WINDOW - since));
      }
    }
  }

  // The frame names no workspace, channel or count. A socket whose session hasn't proved itself for the lease closes.
  #send(n, now) {
    this.lastWake.set(n, now);
    for (const ws of this.ctx.getWebSockets(`m:${n}`)) {
      try {
        const state = ws.deserializeAttachment();
        if (!state || state.until <= now) ws.close(4001, 'lease');
        else ws.send('{"t":"wake"}');
      } catch {
        // The socket is gone; the device catches up from its cursor.
      }
    }
  }

  // Push wakes (webpush.js; WORKSPACES.md, Push wakes): each member's account sends a wake to the devices that
  // registered a push endpoint, apart from the sessions whose socket to this workspace works (SOCKET_LIVE), which heard
  // of it there. Not awaited: a post's answer never waits for a push service, and a failure only costs that wake.
  // waitUntil keeps the object from being evicted before the account has answered.
  #push(members) {
    if (!members.size || !pushSwitch(this.env)) return;
    const now = Date.now();
    for (const n of members) {
      const row = this.sql.exec("SELECT account, incarnation, kind FROM member WHERE n = ? AND state = 'active'", n).toArray()[0];
      if (!row || row.kind === 'agent' || !row.account || !row.incarnation) continue;
      const live = [];
      for (const ws of this.ctx.getWebSockets(`m:${n}`)) {
        try {
          const state = ws.deserializeAttachment();
          const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
          if (state && state.until > now && Math.max(pinged, state.at ?? 0) > now - SOCKET_LIVE) live.push(state.s);
        } catch {
          // A socket that is gone counts as not working.
        }
      }
      const asked = accountObject(this.env, row.account)
        .wake(row.incarnation, live, this.wid)
        .catch((err) => console.error('Could not ask an account to send a push wake:', err?.message || err));
      this.ctx.waitUntil?.(asked);
    }
  }

  // Someone left or was removed: their sockets go, and their bucket unless the account is an active member again
  // under a newer incarnation. A removed agent's key name and buckets go too.
  #forget(member) {
    if (member.account && !this.#any("SELECT 1 FROM member WHERE account = ? AND state = 'active'", member.account)) {
      this.accounts.delete(member.account);
      this.buckets.delete(member.account);
    }
    if (member.kind === 'agent') {
      this.agentKeys.delete(agentName(member.id));
      this.buckets.delete(agentName(member.id));
    }
    this.#closeSockets(member.n, 4003, 'removed');
  }

  #closeSockets(n, code, reason) {
    for (const ws of this.ctx.getWebSockets(`m:${n}`)) closeSocket(ws, code, reason);
  }

  // ---- Small reads and writes ----

  #rows = (query, ...args) => this.sql.exec(query, ...args).toArray();
  #row = (query, ...args) => this.#rows(query, ...args)[0];
  #one = (query, ...args) => this.sql.exec(query, ...args).one();
  // The n of a query's one row, such as COUNT(*) AS n.
  #count = (query, ...args) => this.#one(query, ...args).n;
  #any = (query, ...args) => this.#rows(query, ...args).length > 0;
  #hasTable = (name) => this.#any("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", name);
  #ws = () => this.#one('SELECT * FROM workspace WHERE id = 1');
  // The next feed revision. Every row the feed pages over gets a revision of its own, so two entries never tie.
  #rev = () => this.#one('UPDATE workspace SET rev = rev + 1 WHERE id = 1 RETURNING rev').rev;
  #actor = (who) => this.#row("SELECT * FROM member WHERE incarnation = ? AND state = 'active'", who.incarnation);
  #member = (id) => this.#row("SELECT * FROM member WHERE id = ? AND state = 'active'", id);
  #idOf = (n) => this.#row('SELECT id FROM member WHERE n = ?', n)?.id ?? null;
  #owners = () => this.#count("SELECT COUNT(*) AS n FROM member WHERE state = 'active' AND role = 'owner'");
  #conversation = (id) => this.#row('SELECT * FROM conversation WHERE id = ?', id);
  #grant = (member, c) => this.#row('SELECT * FROM grants WHERE member = ? AND conversation = ?', member.n, c.n);
  #managers = (c) => this.#count("SELECT COUNT(*) AS n FROM grants WHERE conversation = ? AND role = 'manager'", c.n);

  // Inserts one row, given as an object whose keys are its columns, in the order its values are worked out.
  #insert(table, row, or = '') {
    const columns = Object.keys(row);
    const verb = or ? `INSERT ${or}` : 'INSERT';
    this.sql.exec(`${verb} INTO ${table} (${columns.join(', ')}) VALUES (${marks(columns)})`, ...Object.values(row));
  }

  // A member's name, role or standing changed. Full members load the directory again, and so do the people who share a
  // room with the member, which is how a guest hears of it, and of nothing else.
  #memberChanged(member) {
    const rev = this.#rev();
    this.sql.exec('UPDATE member SET rev = ? WHERE n = ?', rev, member.n);
    this.sql.exec('UPDATE workspace SET membersRev = ? WHERE id = 1', rev);
    this.#wakeFull();
    const peers = this.sql.exec(
      'SELECT DISTINCT member FROM grants WHERE conversation IN (SELECT conversation FROM grants WHERE member = ?)',
      member.n
    );
    for (const row of peers) this.wakes.add(row.member);
    this.wakes.add(member.n);
  }

  #channelsChanged() {
    this.sql.exec('UPDATE workspace SET channelsRev = ? WHERE id = 1', this.#rev());
    this.#wakeFull();
  }

  // Full members. An agent's role is 'agent', so it isn't one.
  #wakeFull() {
    const full = this.#rows("SELECT n FROM member WHERE state = 'active' AND role IN ('owner', 'admin', 'member')");
    for (const row of full) this.wakes.add(row.n);
  }

  #wakeRoom(c) {
    for (const row of this.#rows('SELECT member FROM grants WHERE conversation = ?', c.n)) this.wakes.add(row.member);
  }

  // A member's own list of blocks changed: their devices load it again (directory.blocks in the feed).
  #blocksChanged(n) {
    this.sql.exec('UPDATE member SET blocksRev = ? WHERE n = ?', this.#rev(), n);
    this.wakes.add(n);
  }

  // The workspace's default channel: its oldest open channel everyone can see, normally general.
  #defaultChannel() {
    return this.#row(
      "SELECT * FROM conversation WHERE kind = 'channel' AND visibility = 'workspace' AND archivedAt IS NULL ORDER BY n LIMIT 1"
    );
  }

  #nameTaken(name, except) {
    const query = `SELECT 1 FROM conversation WHERE visibility = 'workspace' AND archivedAt IS NULL
      AND name = ? COLLATE NOCASE AND n IS NOT ?`;
    return this.#any(query, name, except);
  }

  // The conversation and the caller's grant in it, or the same 404 for a missing one and one they aren't in.
  #room(me, id) {
    const c = this.#conversation(id);
    const grant = c && this.#grant(me, c);
    if (!grant) throw NO_CONVERSATION();
    return { c, grant };
  }

  // The same for the channel routes, to which a DM is a conversation that doesn't exist.
  #channel(me, id) {
    const room = this.#room(me, id);
    if (room.c.kind !== 'channel') throw NO_CONVERSATION();
    return room;
  }

  // The message.posted an "e_…" id names in conversation c, removed or not.
  #posted(c, id) {
    const bytes = eventBytes(id);
    const query = "SELECT * FROM event WHERE id = ? AND conversation = ? AND kind = 'message.posted'";
    return bytes && this.#row(query, blob(bytes), c.n);
  }

  // A message of this conversation that is still there, or the 404 of one that isn't.
  #message(c, id) {
    const row = this.#posted(c, id);
    if (!row || row.redactedAt) throw NO_MESSAGE();
    return row;
  }

  async #cursorKey() {
    if (!this.key) {
      // From the host's secret, not from this database: a database that is lost or rolled back keeps its key, so a
      // device's cursor from before still opens and can show that the workspace went backwards.
      const raw = await hmac(this.env.PEPPER, `workspace-cursor\n${this.#ws().wid}`);
      this.key = {
        key: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']),
        id: toBase64url((await sha256(utf8(`workspace-key-id\n${toBase64url(raw)}`))).slice(0, 8))
      };
    }
    return this.key;
  }

  // A sealed cursor (a device mustn't read the revision counter, which counts channels it isn't in): where the scan is
  // (at) and the revision a finished pass reached (base), at a fixed width so its length says nothing about either.
  async #cursor(me, generation, at, base) {
    const fixed = (n) => String(n).padStart(16, '0');
    const { key } = await this.#cursorKey();
    const nonce = randomBytes(12);
    const plain = utf8(JSON.stringify([me.id, generation, fixed(at), fixed(base)]));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
    const out = new Uint8Array(13 + sealed.length);
    out[0] = 1;
    out.set(nonce, 1);
    out.set(sealed, 13);
    return toBase64url(out);
  }

  async #open(text) {
    const bytes = fromBase64url(text);
    if (!bytes || bytes.length < 30 || bytes[0] !== 1) return null;
    try {
      const { key } = await this.#cursorKey();
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(1, 13) }, key, bytes.slice(13));
      const value = JSON.parse(new TextDecoder().decode(plain));
      if (!Array.isArray(value) || value.length !== 4) return null;
      const cursor = { member: value[0], generation: value[1], at: Number(value[2]), base: Number(value[3]) };
      return Number.isSafeInteger(cursor.at) && Number.isSafeInteger(cursor.base) ? cursor : null;
    } catch {
      return null;
    }
  }

  async #workspaceOut() {
    const ws = this.#ws();
    const { members, conversations, textBytes, fileBytes, filesBytes, retentionDays } = workspaceLimits(this.env);
    return {
      id: ws.wid, name: ws.name, createdAt: ws.createdAt, generation: ws.generation,
      keyId: (await this.#cursorKey()).id,
      time: Date.now(),
      limits: { members, conversations, textBytes, fileBytes, filesBytes },
      retention: { contentDays: retentionDays, feedDays: FEED_DAYS }
    };
  }

  // The workspace and the caller as the directory shows them, for opening, making or joining it.
  async #welcome(status, member) {
    return reply(status, { workspace: await this.#workspaceOut(), me: this.#memberOut(member) });
  }

  // ---- Operations ----

  // Every operation request() passes on: [lane, flags, handler]. join and invite.preview come before membership. Older
  // Workers may leave out later fields: attachments on a post, readMark on a read, version on events, feed, directory.
  static #OPS = {
    __proto__: null,
    'workspace.get': ['fetch', AGENT, (self, me) => self.#welcome(200, me)],
    'members.list': ['fetch', AGENT, (self, me, a) => self.#members(me, a.version ?? 1)],
    'channels.list': ['fetch', AGENT, (self, me) => self.#channels(me)],
    'channel.members': ['fetch', AGENT, (self, me, a) => self.#channelMembers(me, a.conversation)],
    'invites.list': ['fetch', 0, (self, me) => self.#invites(me)],
    events: ['fetch', AGENT, (self, me, a) => self.#events(me, { ...a, version: a.version ?? 1 })],
    changes: ['fetch', AGENT, (self, me, a) => self.#changes(me, { ...a, version: a.version ?? 1 })],
    operation: ['fetch', AGENT, (self, me, a) => self.#operation(me, a.conversation, a.op)],
    'blocks.list': ['fetch', 0, (self, me) => self.#blocks(me)],
    'file.download': ['fetch', AGENT, (self, me, a) => self.#download(me, a.conversation, a.file)],
    'agents.list': ['fetch', 0, (self, me) => self.#agents(me)],
    'agent.me': ['fetch', AGENT, (self, me) => self.#agentMe(me)],
    'agent.create': ['send', 0, (self, me, a) => self.#createAgent(me, a)],
    'agent.update': ['send', WRITE, (self, me, a) => self.#updateAgent(me, a)],
    post: ['send', AGENT, (self, me, a) => self.#post(me, { ...a, attachments: a.attachments ?? [] })],
    read: ['send', AGENT | WRITE, (self, me, a) => self.#read(me, a.conversation, a.seq, a.readMark ?? null)],
    react: ['send', AGENT | WRITE, (self, me, a) => self.#react(me, a.conversation, a.message, a.emoji, a.on)],
    unread: ['send', WRITE, (self, me, a) => self.#unread(me, a.conversation, a.message)],
    'upload.reserve': ['send', WRITE, (self, me, a) => self.#reserve(me, a)],
    'upload.cancel': ['send', WRITE, (self, me, a) => self.#cancelUpload(me, a.conversation, a.upload)],
    'previews.remove': ['send', WRITE, (self, me, a) => self.#removePreview(me, a.conversation, a.message, a.remove)],
    join: ['send', 0, null],
    'invite.preview': ['send', 0, null],
    'invite.create': ['send', 0, (self, me, a) => self.#invite(me, a)],
    'member.rename': ['send', WRITE, (self, me, a) => self.#rename(me, a.name)],
    'channel.create': ['send', WRITE, (self, me, a) => self.#createChannel(me, a)],
    'channel.rename': ['send', WRITE, (self, me, a) => self.#renameChannel(me, a.conversation, a.name)],
    'channel.join': ['send', WRITE, (self, me, a) => self.#joinChannel(me, a.conversation)],
    'channel.admit': ['send', WRITE, (self, me, a) => self.#admitToChannel(me, a.conversation, a.member)],
    unblock: ['send', WRITE, (self, me, a) => self.#unblock(me, a.member)],
    'dm.start': ['dm', WRITE, (self, me, a) => self.#startDm(me, a.members)],
    ticket: ['ticket', AGENT, (self, me, a, who) => self.#ticket(me, who.session)],
    'member.role': ['control', WRITE, (self, me, a) => self.#setRole(me, a.member, a.role)],
    'channel.role': ['control', WRITE, (self, me, a) => self.#channelRole(me, a.conversation, a.member, a.role)],
    'member.remove': ['control', 0, (self, me, a) => self.#removeMember(me, a.member)],
    'invite.revoke': ['control', WRITE, (self, me, a) => self.#revoke(me, a.invite)],
    'channel.archive': ['control', WRITE, (self, me, a) => self.#archive(me, a.conversation)],
    'channel.remove': ['control', WRITE, (self, me, a) => self.#leaveChannel(me, a.conversation, a.member, a.successor)],
    'dm.leave': ['control', WRITE, (self, me, a) => self.#leaveDm(me, a.conversation)],
    block: ['control', WRITE, (self, me, a) => self.#block(me, a.member)],
    redact: ['control', WRITE, (self, me, a) => self.#redact(me, a.conversation, a.message)],
    'workspace.delete': ['control', 0, (self, me, a, who) => self.#deleteWorkspace(me, who)],
    'agent.key': ['control', 0, (self, me, a) => self.#newKey(me, a.agent)],
    'agent.remove': ['control', WRITE, (self, me, a) => self.#removeAgent(me, a.agent)]
  };

  #dispatch(op, me, who, args) {
    const [, flags, run] = Workspace.#OPS[op] ?? [];
    if (!run) throw NOTHING_HERE();
    return flags & WRITE ? this.#write(() => run(this, me, args, who)) : run(this, me, args, who);
  }

  // ---- Members ----

  // Adds an account as a member, or brings back the row it had under the same incarnation, so what it wrote stays its
  // own. who.ref is the version of the account's reference here, which ending the membership marks and no newer one.
  #addMember(who, role, name, now) {
    const old = this.#row('SELECT n FROM member WHERE incarnation = ?', who.incarnation);
    const fields = { role, name, account: who.name, ref: who.ref ?? null, joinedAt: now };
    if (old) {
      const set = 'role = ?, name = ?, account = ?, ref = ?, joinedAt = ?';
      this.sql.exec(`UPDATE member SET state = 'active', ${set}, endedAt = NULL WHERE n = ?`, ...Object.values(fields), old.n);
    } else {
      this.#insert('member', { id: newId('u'), incarnation: who.incarnation, ...fields, state: 'active' });
    }
    const member = this.#actor(who);
    this.#memberChanged(member);
    return member;
  }

  // Full members see everyone active and the latest of those who left, so old messages keep their author's name. A
  // guest or an agent sees the people in its rooms. version: the reader's wire version (#memberOut).
  #members(me, version = 1) {
    if (!FULL.has(me.role)) {
      const query = `SELECT * FROM member WHERE state = 'active' AND (n = ? OR n IN (${PEERS})) ORDER BY n`;
      const rows = this.#rows(query, me.n, me.n);
      const visible = new Set(rows.map((row) => row.id));
      return reply(200, { members: rows.map((row) => this.#memberOut(row, visible, version)), more: false });
    }
    const active = this.#rows("SELECT * FROM member WHERE state = 'active'");
    const latest = "SELECT * FROM member WHERE state != 'active' ORDER BY endedAt DESC, n DESC LIMIT ?";
    const former = this.#rows(latest, FORMER_MEMBERS + 1);
    const rows = [...active, ...former.slice(0, FORMER_MEMBERS)].sort((x, y) => x.n - y.n);
    return reply(200, { members: rows.map((row) => this.#memberOut(row)), more: former.length > FORMER_MEMBERS });
  }

  // A member for the directory, with an agent's settings but never its key or lastSeen. visible: the member ids the
  // viewer may know of (null for all); others are left out, so the sponsor may be null for a wire version 2 reader. A
  // version 1 reader then gets no settings: the Android nightly 0.6.1-nightly.20261124.17 refuses a null sponsor.
  #memberOut(row, visible = null, version = 1) {
    if (row.kind !== 'agent') return memberOut(row);
    const settings = this.#row('SELECT answers, members, agents FROM agent WHERE member = ?', row.n);
    if (!settings) return memberOut(row);
    const known = (id) => !visible || visible.has(id);
    const chosen = this.#idsOf(JSON.parse(settings.members)).filter(known);
    const sponsor = this.#idOf(row.sponsor);
    const shown = sponsor && known(sponsor) ? sponsor : null;
    if (!shown && version < 2) return memberOut(row);
    return memberOut(row, { sponsor: shown, answers: settings.answers, members: chosen, agents: settings.agents === 1 });
  }

  // The ids of the active members among the keys ns, in the order of their keys.
  #idsOf(ns) {
    if (!ns.length) return [];
    const rows = this.#rows(`SELECT id FROM member WHERE n IN (${marks(ns)}) AND state = 'active' ORDER BY n`, ...ns);
    return rows.map((row) => row.id);
  }

  #rename(me, name) {
    this.sql.exec('UPDATE member SET name = ? WHERE n = ?', name, me.n);
    this.#memberChanged(me);
    return reply(200, { me: memberOut({ ...me, name }) });
  }

  // Owners change anyone; admins move people between member and guest. Whether the caller may do this at all is
  // settled before the lookup, so the answer says nothing about ids they can't see.
  #setRole(me, id, role) {
    const NOT_ALLOWED = () => FORBIDDEN('Your role in this workspace does not allow this change.');
    if (!ADMIN.has(me.role)) throw NOT_ALLOWED();
    const target = this.#member(id);
    if (!target) throw NO_MEMBER();
    // An agent's settings say whom it answers (PATCH /agents/{u}); it has no role of its own.
    if (target.kind === 'agent') throw new Refusal(400, 'agent_role', 'An agent has no role to change.', { field: 'member' });
    const allowed =
      me.role === 'owner' || (me.role === 'admin' && !ADMIN.has(target.role) && (role === 'member' || role === 'guest'));
    if (!allowed) throw NOT_ALLOWED();
    if (target.role === 'owner' && role !== 'owner' && this.#owners() <= 1) throw LAST_OWNER();
    this.sql.exec('UPDATE member SET role = ? WHERE n = ?', role, target.n);
    // A guest is in no DM and has no agents: their open DMs close and their agents go.
    if (role === 'guest' && target.role !== 'guest') {
      const now = Date.now();
      for (const c of this.#openDms(target.n)) this.#closeDm(c, 'ineligible', now);
      this.#dropSponsored(target, me, now);
    }
    this.#memberChanged(target);
    return reply(200, { member: memberOut({ ...target, role }) });
  }

  // Leaving, or being removed: every grant ends. The account's reference stays, marked as left, so the workspace still
  // hears if the account is deleted and can take the name off what it wrote.
  async #removeMember(me, id) {
    const now = Date.now();
    const self = id === 'me' || id === me.id;
    const NOT_ALLOWED = () => FORBIDDEN('Your role in this workspace does not allow removing this member.');
    // Removing an agent is DELETE /agents/{u}, for its sponsor, an owner or an admin.
    if (!self && this.#member(id)?.kind === 'agent') {
      if (!FULL.has(me.role)) throw NOT_ALLOWED();
      return this.#write(() => this.#removeAgent(me, id));
    }
    const gone = this.#write(() => {
      if (!self && !ADMIN.has(me.role)) throw NOT_ALLOWED();
      const target = this.#member(self ? me.id : id);
      if (!target) throw NO_MEMBER();
      if (!self && me.role === 'admin' && ADMIN.has(target.role)) throw NOT_ALLOWED();
      if (target.role === 'owner' && this.#owners() <= 1) throw LAST_OWNER();
      // Someone leaving hands each channel they alone manage to another person first; nobody waits for a removed member.
      // Agents don't count: a channel with only agents left is archived when its last person goes.
      const mine = !self
        ? []
        : this.#rows(
            `SELECT c.id FROM grants g JOIN conversation c ON c.n = g.conversation
             WHERE g.member = ? AND g.role = 'manager' AND c.archivedAt IS NULL
               AND (SELECT COUNT(*) FROM grants WHERE conversation = c.n AND role = 'manager') = 1
               AND (SELECT COUNT(*) FROM grants gg JOIN member mm ON mm.n = gg.member WHERE gg.conversation = c.n AND mm.kind != 'agent') > 1
             ORDER BY c.n`,
            target.n
          );
      if (mine.length > 0) {
        throw new Refusal(409, 'last_manager', 'You are the only manager of channels other people are in. Appoint a manager in each first.', {
          channels: mine.map((row) => row.id)
        });
      }
      this.#endMembership(target, me, now);
      this.sql.exec('UPDATE member SET state = ?, endedAt = ? WHERE n = ?', self ? 'left' : 'removed', now, target.n);
      this.#dropSponsored(target, me, now);
      this.#memberChanged(target);
      return target;
    });
    this.#forget(gone);
    try {
      await accountObject(this.env, gone.account).leftWorkspace(gone.incarnation, this.#ws().wid, gone.ref);
    } catch (err) {
      // The account's list still shows the workspace until it next asks, and then learns that it left.
      console.error('Could not mark a workspace reference as left:', err?.message || err);
    }
    return reply(204);
  }

  // Ends every grant a member holds, withdraws the invitations they issued and takes them off every agent's chosen
  // members.
  #endMembership(member, by, now) {
    const rooms = 'SELECT c.* FROM grants g JOIN conversation c ON c.n = g.conversation WHERE g.member = ?';
    for (const c of this.#rows(rooms, member.n)) this.#endGrant(member, c, by, now);
    this.sql.exec('UPDATE invite SET revokedAt = ? WHERE issuer = ? AND redeemedAt IS NULL AND revokedAt IS NULL', now, member.n);
    this.sql.exec('DELETE FROM ticket WHERE member = ?', member.n);
    const choosers = this.#rows(
      `SELECT a.member, a.members FROM agent a JOIN member m ON m.n = a.member
       WHERE m.state = 'active' AND a.answers = 'members'`
    );
    for (const row of choosers) {
      const chosen = JSON.parse(row.members);
      if (!chosen.includes(member.n)) continue;
      const kept = chosen.filter((m) => m !== member.n);
      this.sql.exec('UPDATE agent SET members = ? WHERE member = ?', JSON.stringify(kept), row.member);
      this.#memberChanged({ n: row.member });
    }
    this.wakes.add(member.n);
  }

  // ---- Agents ----

  // An agent as its sponsor and the full members see it (AgentOut in WORKSPACES.md).
  #agentOut(n) {
    const row = this.#one(
      `SELECT m.id, m.name, m.sponsor, a.answers, a.members, a.agents, a.lastSeen, a.createdAt
       FROM member m JOIN agent a ON a.member = m.n WHERE m.n = ?`,
      n
    );
    const { id, name, answers, createdAt } = row;
    const sponsor = this.#idOf(row.sponsor);
    const members = this.#idsOf(JSON.parse(row.members));
    return { id, name, sponsor, answers, members, agents: row.agents === 1, lastSeen: row.lastSeen ?? null, createdAt };
  }

  #agents(me) {
    if (!FULL.has(me.role)) throw FORBIDDEN('Only full members see the agents of a workspace.');
    const rows = this.#rows("SELECT n FROM member WHERE kind = 'agent' AND state = 'active' ORDER BY n");
    return reply(200, { agents: rows.map((row) => this.#agentOut(row.n)) });
  }

  #agentMe(me) {
    if (me.kind !== 'agent') throw NOTHING_HERE();
    return reply(200, { agent: this.#agentOut(me.n) });
  }

  // The active agent an id names, for its sponsor, an owner or an admin. Whether the caller may manage agents at all is
  // settled before the lookup, so a guest learns nothing about ids.
  #managedAgent(me, id) {
    if (!FULL.has(me.role)) throw FORBIDDEN('Only full members manage agents.');
    const agent = this.#row("SELECT * FROM member WHERE id = ? AND kind = 'agent' AND state = 'active'", id);
    if (!agent) throw new Refusal(404, 'not_found', 'There is no agent with this id.');
    if (agent.sponsor !== me.n && !ADMIN.has(me.role)) throw FORBIDDEN('Only its sponsor, an owner or an admin changes an agent.');
    return agent;
  }

  // The keys of an agent's chosen members: active people, without its sponsor, who is always answered.
  #chosen(ids, sponsor) {
    const ns = new Set();
    for (const id of ids) {
      const member = this.#member(id);
      if (!member || member.kind === 'agent') {
        throw INVALID('members names someone who is not an active member of this workspace.', 'members');
      }
      if (member.n !== sponsor) ns.add(member.n);
    }
    return [...ns].sort((x, y) => x - y);
  }

  // A full member makes an agent and becomes its sponsor. The key is in this answer only.
  async #createAgent(me, a) {
    const { secret, hash } = await newSecret();
    const now = Date.now();
    const agent = this.#write(() => {
      // Making the hash waited: the caller is checked again.
      const sponsor = this.#member(me.id);
      if (!sponsor || !FULL.has(sponsor.role)) throw FORBIDDEN('Only full members make agents.');
      const limit = agentLimits(this.env).agents;
      if (this.#count("SELECT COUNT(*) AS n FROM member WHERE kind = 'agent' AND state = 'active'") >= limit) {
        throw new Refusal(409, 'agent_limit', `A workspace has at most ${limit} agents. Remove one first.`, { limit: 'agents' });
      }
      if (!ANSWERS.has(a.answers)) throw BAD_ANSWERS();
      const chosen = a.answers === 'members' ? this.#chosen(a.members ?? [], sponsor.n) : [];
      const id = newId('u');
      const human = { id, incarnation: null, account: null, ref: null, role: 'agent', state: 'active', name: a.name };
      this.#insert('member', { ...human, joinedAt: now, kind: 'agent', sponsor: sponsor.n });
      const row = this.#member(id);
      const settings = { member: row.n, answers: a.answers, members: JSON.stringify(chosen), agents: a.agents ? 1 : 0 };
      this.#insert('agent', { ...settings, keyHash: blob(hash), keyVersion: 1, createdAt: now });
      this.#memberChanged(row);
      this.after.push(() => this.agentKeys.set(agentName(id), hash));
      return row;
    });
    return reply(201, { agent: this.#agentOut(agent.n), key: `${agentName(agent.id)}.${secret}` });
  }

  // Renames an agent or changes whom it answers; answers other than 'members' clear the chosen members. A change is a
  // directory change, as a rename is.
  #updateAgent(me, a) {
    const agent = this.#managedAgent(me, a.agent);
    const settings = this.#one('SELECT * FROM agent WHERE member = ?', agent.n);
    const answers = a.answers ?? settings.answers;
    if (!ANSWERS.has(answers)) throw BAD_ANSWERS();
    let chosen = [];
    if (answers === 'members') chosen = a.members !== undefined ? this.#chosen(a.members, agent.sponsor) : JSON.parse(settings.members);
    const agents = a.agents ?? settings.agents === 1;
    const name = a.name ?? agent.name;
    const changed =
      name !== agent.name || answers !== settings.answers || JSON.stringify(chosen) !== settings.members || agents !== (settings.agents === 1);
    if (changed) {
      this.sql.exec('UPDATE member SET name = ? WHERE n = ?', name, agent.n);
      this.sql.exec('UPDATE agent SET answers = ?, members = ?, agents = ? WHERE member = ?', answers, JSON.stringify(chosen), agents ? 1 : 0, agent.n);
      this.#memberChanged(agent);
    }
    return reply(200, { agent: this.#agentOut(agent.n) });
  }

  // A new key replaces the old one at once: its unused tickets go and its sockets close with 4001. It reads every
  // channel the agent is in, and owners or admins aren't in every private one, so only the sponsor makes one.
  async #newKey(me, id) {
    const { secret, hash } = await newSecret();
    const agent = this.#write(() => {
      const fresh = this.#member(me.id);
      if (!fresh) throw NO_WORKSPACE();
      const target = this.#managedAgent(fresh, id);
      if (target.sponsor !== fresh.n) throw FORBIDDEN('Only its sponsor makes a new key for an agent.');
      this.sql.exec('UPDATE agent SET keyHash = ?, keyVersion = keyVersion + 1 WHERE member = ?', blob(hash), target.n);
      this.sql.exec('DELETE FROM ticket WHERE member = ?', target.n);
      this.after.push(() => {
        this.agentKeys.set(agentName(target.id), hash);
        this.#closeSockets(target.n, 4001, 'key');
      });
      return target;
    });
    return reply(200, { agent: this.#agentOut(agent.n), key: `${agentName(agent.id)}.${secret}` });
  }

  #removeAgent(me, id) {
    this.#dropAgent(this.#managedAgent(me, id), me, Date.now());
    return reply(204);
  }

  // Its grants end with member.left in each channel, its key stops working and its sockets close. Its messages stay.
  #dropAgent(agent, by, now) {
    this.#endMembership(agent, by, now);
    this.sql.exec("UPDATE member SET state = 'removed', endedAt = ? WHERE n = ?", now, agent.n);
    this.sql.exec('UPDATE agent SET keyHash = NULL WHERE member = ?', agent.n);
    this.#memberChanged(agent);
    this.after.push(() => this.#forget(agent));
  }

  // A sponsor left, was removed, became a guest or deleted their account: their agents go with them.
  #dropSponsored(sponsor, by, now) {
    const agents = this.#rows("SELECT * FROM member WHERE sponsor = ? AND kind = 'agent' AND state = 'active'", sponsor.n);
    for (const agent of agents) this.#dropAgent(agent, by, now);
  }

  // ---- Invitations ----

  #invites(me) {
    if (!ADMIN.has(me.role)) throw FORBIDDEN('Only owners and admins see invitations.');
    const rows = this.#rows(
      `SELECT i.*, m.id AS issuerId FROM invite i JOIN member m ON m.n = i.issuer
       WHERE i.redeemedAt IS NULL AND i.revokedAt IS NULL AND i.expiresAt > ? ORDER BY i.createdAt`,
      Date.now()
    );
    // An admin outside a private channel learns that an invitation leads into one, not which.
    const invites = rows.map((row) => {
      const rooms = this.#leadsInto(row, this.#row("SELECT * FROM member WHERE n = ? AND state = 'active'", row.issuer));
      const mine = rooms.filter((c) => c.visibility === 'workspace' || this.#grant(me, c));
      return inviteOut(row, mine.map((c) => c.id), rooms.length);
    });
    return reply(200, { invites });
  }

  // An invitation is a secret that works once; only its hash is stored. Its channels are ones its issuer manages, each
  // kept with the grant they manage it under: one who loses that grant has to invite again.
  async #invite(me, a) {
    const { secret, hash } = await newSecret();
    const now = Date.now();
    const invite = this.#write(() => {
      const issuer = this.#member(me.id);
      if (!issuer || !ADMIN.has(issuer.role)) throw FORBIDDEN('Only owners and admins invite people.');
      const open = 'SELECT COUNT(*) AS n FROM invite WHERE redeemedAt IS NULL AND revokedAt IS NULL AND expiresAt > ?';
      if (this.#count(open, now) >= PENDING_INVITES) {
        const extra = { scope: 'workspace', limit: 'invites' };
        throw new Refusal(413, 'quota', 'This workspace has too many open invitations. Revoke some first.', extra);
      }
      const channels = a.channels.map((id) => {
        const c = this.#conversation(id);
        const grant = c && c.kind === 'channel' && this.#grant(issuer, c);
        if (!grant) throw NO_CONVERSATION();
        if (grant.role !== 'manager') throw FORBIDDEN('You can only invite into channels you manage.');
        return { c: id, g: grant.id };
      });
      const id = newId('i');
      const expiresAt = now + Math.min(a.expiresIn ? a.expiresIn * 1000 : INVITE_TIME, INVITE_TIME_MAX);
      const stored = { role: a.role, channels: JSON.stringify(channels), createdAt: now, expiresAt };
      this.#insert('invite', { id, hash: blob(hash), issuer: issuer.n, ...stored });
      const row = { id, issuerId: issuer.id, ...stored };
      return { row, ids: this.#leadsInto(row, issuer).map((c) => c.id) };
    });
    return reply(201, { invite: inviteOut(invite.row, invite.ids, invite.ids.length), secret });
  }

  #revoke(me, id) {
    const invite = this.#row('SELECT * FROM invite WHERE id = ?', id);
    if (!invite || !(ADMIN.has(me.role) || invite.issuer === me.n)) {
      throw new Refusal(404, 'not_found', 'There is no invitation with this id.');
    }
    if (!invite.revokedAt && !invite.redeemedAt) this.sql.exec('UPDATE invite SET revokedAt = ? WHERE id = ?', Date.now(), id);
    return reply(204);
  }

  // The invitation a secret belongs to, with its issuer, while it can be used. An unknown secret looks like a workspace
  // that doesn't exist; a spent one says so, as does one whose issuer left or can no longer invite.
  #usable(hash, now) {
    const GONE = () => new Refusal(410, 'invite_gone', 'This invitation was used, withdrawn or has expired. Ask for a new one.');
    const invite = this.#row('SELECT * FROM invite WHERE hash = ?', blob(hash));
    if (!invite) throw NO_WORKSPACE();
    if (invite.redeemedAt || invite.revokedAt || invite.expiresAt <= now) throw GONE();
    const issuer = this.#row("SELECT * FROM member WHERE n = ? AND state = 'active'", invite.issuer);
    if (!issuer || !ADMIN.has(issuer.role)) throw GONE();
    return { invite, issuer };
  }

  // What an invitation is for, shown before someone joins.
  async #preview(a) {
    const { invite, issuer } = this.#usable(await sha256(utf8(a.invite)), Date.now());
    const ws = this.#ws();
    const channels = this.#leadsInto(invite, issuer).length;
    const workspace = { id: ws.wid, name: ws.name };
    return reply(200, { workspace, role: invite.role, channels, issuer: { name: issuer.name }, expiresAt: invite.expiresAt });
  }

  // Redeems an invitation. The account records its reference before the membership exists, so an account deleted a
  // moment later still tells this workspace; the transaction that makes the member checks everything again.
  async #join(token, who, a) {
    if (who.class !== 'full') {
      throw new Refusal(403, 'workspace_account_scope', 'This account cannot join workspaces on this server.');
    }
    const hash = await sha256(utf8(a.invite));
    const already = this.#actor(who);
    if (already) return this.#welcome(200, already);
    this.#usable(hash, Date.now());
    const most = workspaceLimits(this.env).memberships;
    const ref = await accountObject(this.env, who.name).addWorkspace(token, this.wid, { most });
    if (ref.status !== 200) return reply(ref.status, { ...ref.body, scope: ref.status === 401 ? 'account' : undefined });
    who = { ...who, ref: ref.ref };
    // Deleted while the account recorded its reference: it goes back, and the join finds no workspace.
    if (!this.present) {
      await this.#giveBack(who);
      throw NO_WORKSPACE();
    }
    if (ref.incarnation !== who.incarnation) throw SIGN_IN();
    let joined;
    try {
      joined = this.#redeem(who, hash, a, Date.now());
    } catch (err) {
      // Refused after the account recorded its reference: settled now, so it doesn't count against its workspaces.
      if (err instanceof Refusal) await this.#giveBack(who);
      throw err;
    }
    this.accounts.add(who.name);
    return this.#welcome(joined.made ? 201 : 200, joined.member);
  }

  // A refused join's reference: someone who was a member before keeps it as left, so their name can still be taken off
  // later; anyone else gets it back, and so does everyone once the workspace is deleted.
  async #giveBack(who) {
    const known = this.present && this.#any('SELECT 1 FROM member WHERE incarnation = ?', who.incarnation);
    const account = accountObject(this.env, who.name);
    try {
      if (known) await account.leftWorkspace(who.incarnation, this.wid, who.ref);
      else await account.dropWorkspace(who.incarnation, this.wid, who.ref);
    } catch (err) {
      console.error('Could not settle a workspace reference after a refused join:', err?.message || err);
    }
  }

  // The channels an invitation names that still hold: unarchived, and managed by its issuer under the same grant.
  #invited(invite, issuer) {
    const rooms = [];
    for (const { c: id, g } of JSON.parse(invite.channels)) {
      const c = this.#conversation(id);
      const grant = c && !c.archivedAt && issuer ? this.#grant(issuer, c) : null;
      if (grant?.role === 'manager' && grant.id === g) rooms.push(c);
    }
    return rooms;
  }

  // Every channel joining with this invitation leads into now: the invited ones and, for a member, the default channel.
  #leadsInto(invite, issuer) {
    const rooms = this.#invited(invite, issuer);
    const first = invite.role === 'member' ? this.#defaultChannel() : null;
    if (first && !rooms.some((c) => c.id === first.id)) rooms.push(first);
    return rooms;
  }

  // The transaction that makes a member of an invitation's holder: { member, made }, made false for a member already.
  #redeem(who, hash, a, now) {
    return this.#write(() => {
      if (this.#any('SELECT 1 FROM retired WHERE incarnation = ?', who.incarnation)) throw SIGN_IN();
      const again = this.#actor(who);
      if (again) {
        // Two joins at once: the account kept the later reference, and so does the member, whichever join came first.
        this.sql.exec('UPDATE member SET ref = MAX(COALESCE(ref, 0), ?) WHERE n = ?', who.ref, again.n);
        return { member: again, made: false };
      }
      const { invite, issuer } = this.#usable(hash, now);
      // Agents don't count against the members a workspace may have.
      const members = this.#count("SELECT COUNT(*) AS n FROM member WHERE state = 'active' AND kind != 'agent'");
      if (members >= workspaceLimits(this.env).members) {
        throw new Refusal(413, 'quota', 'This workspace is full.', { scope: 'workspace', limit: 'members' });
      }
      const member = this.#addMember(who, invite.role, a.name, now);
      this.sql.exec('UPDATE invite SET redeemedBy = ?, redeemedAt = ? WHERE id = ?', member.n, now, invite.id);
      for (const c of this.#invited(invite, issuer)) this.#grantTo(member, c, 'member', issuer, now);
      // A member also lets themselves into the default channel, so nobody joins a team in no room. A guest gets only
      // what the invitation names.
      if (invite.role === 'member') {
        const first = this.#defaultChannel();
        if (first && !this.#grant(member, first)) this.#grantTo(member, first, 'member', member, now);
      }
      return { member, made: true };
    });
  }

  // ---- Deleting the workspace ----

  // The owner, as its only member, deletes it. Files leave the bucket first while it stays (a failing bucket answers
  // 503 and the owner retries), so no file outlives the database. Then one transaction checks again and withdraws the
  // open invitations, the sockets close and the database goes. The Worker gives back the account reference returned.
  async #deleteWorkspace(me, who) {
    const check = () => {
      const self = this.#member(me.id);
      if (!self || self.role !== 'owner') throw FORBIDDEN('Only an owner deletes a workspace.');
      // Agents don't count: they go with the workspace.
      if (this.#count("SELECT COUNT(*) AS n FROM member WHERE state = 'active' AND kind != 'agent' AND n != ?", self.n) > 0) {
        throw new Refusal(409, 'members_remain', 'Remove everyone else first.');
      }
      // A write under way (an upload's attempt or a card's image) or one that failed within LANDING_TIME could land
      // after the bucket was listed.
      const now = Date.now();
      if (this.#any('SELECT 1 FROM attempt WHERE at > ? LIMIT 1', now - ATTEMPT_TIME) || this.#ws().landingUntil > now) {
        throw BUSY('A file is being uploaded. Try again shortly.');
      }
      return self;
    };
    this.#write(check);
    // Other requests come in while this waits on the bucket; none starts a write there (#startAttempt, #previewKey).
    this.deleting += 1;
    let owner;
    try {
      try {
        await this.#forgetFiles(this.wid);
      } catch (err) {
        console.error('Could not delete the files of a workspace, which stays:', err?.message || err);
        return BUSY('The workspace could not be deleted. Try again shortly.').reply;
      }
      const now = Date.now();
      owner = this.#write(() => {
        const self = check();
        this.sql.exec('UPDATE invite SET revokedAt = ? WHERE redeemedAt IS NULL AND revokedAt IS NULL', now);
        return self;
      });
      // From here every request, and every join still waiting on its account, finds no workspace.
      this.present = false;
    } finally {
      this.deleting -= 1;
    }
    for (const ws of this.ctx.getWebSockets()) closeSocket(ws, 4003, 'deleted');
    for (const timer of this.trailing.values()) clearTimeout(timer);
    for (const held of [this.trailing, this.accounts, this.agentKeys, this.buckets]) held.clear();
    this.key = null;
    this.alarmAt = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return { status: 204, body: null, account: who.name, incarnation: who.incarnation, ref: owner.ref };
  }

  // Deletes every object under the workspace's prefix, which holds every key it made (fileKey). A failure throws, and so
  // does a server without a file store (one whose S3 settings lost a secret) while keys are known: they'd outlive it.
  async #forgetFiles(wid) {
    if (!wid) return;
    const store = fileStore(this.env);
    if (!store) {
      const known = `SELECT 1 FROM upload WHERE key IS NOT NULL
        UNION ALL SELECT 1 FROM attempt UNION ALL SELECT 1 FROM trash LIMIT 1`;
      if (this.#any(known)) {
        throw new Error('The workspace has files, and the server has no file store to delete them from.');
      }
      return;
    }
    const limit = Math.min(TRASH_BATCH, store.batch);
    let cursor = null;
    do {
      const page = await store.list({ prefix: `ws/${wid}/`, cursor, limit });
      if (page.keys.length) await store.delete(page.keys);
      cursor = page.cursor;
    } while (cursor);
  }

  // ---- Channels ----

  // A channel or a DM takes one of the workspace's conversation slots until retention collects it or it is deleted.
  #roomForAnother() {
    if (this.#count('SELECT COUNT(*) AS n FROM conversation') >= workspaceLimits(this.env).conversations) {
      throw new Refusal(413, 'quota', 'This workspace has no room for another conversation.', { scope: 'workspace', limit: 'conversations' });
    }
  }

  // A new conversation row with its first revision; its first event is the caller's to append.
  #newConversation(kind, visibility, name, by, now, dmSet = null) {
    const id = newId('c');
    const row = { id, kind, visibility, name, createdBy: by.n, createdAt: now, head: 0, floor: 1, rev: this.#rev(), dmSet };
    this.#insert('conversation', row);
    return this.#conversation(id);
  }

  #newChannel(me, { name, visibility }, now) {
    this.#roomForAnother();
    // Names are unique among the channels everyone can see. A private channel's is never compared, or the refusal would
    // tell an outsider it exists.
    if (visibility === 'workspace' && this.#nameTaken(name, null)) throw NAME_TAKEN();
    const c = this.#newConversation('channel', visibility, name, me, now);
    this.#append(c, 'channel.created', me, now, { data: { name, visibility } });
    this.#grantTo(me, c, 'manager', me, now);
    if (visibility === 'workspace') this.#channelsChanged();
    return c;
  }

  #createChannel(me, a) {
    if (!FULL.has(me.role)) throw FORBIDDEN('Guests cannot create channels.');
    return reply(201, { channel: this.#channelOut(me, this.#newChannel(me, a, Date.now())) });
  }

  // The directory: every channel the caller is in and, for full members, every one the workspace can see; DMs never
  // (the feed has them). members counts the people in a channel, not its agents.
  #channels(me) {
    const rows = this.#rows(
      `SELECT c.*, g.role AS grantRole,
         (SELECT COUNT(*) FROM grants gg JOIN member mm ON mm.n = gg.member WHERE gg.conversation = c.n AND mm.kind != 'agent') AS members
       FROM conversation c LEFT JOIN grants g ON g.conversation = c.n AND g.member = ?
       WHERE c.kind = 'channel' AND (g.member IS NOT NULL OR (? AND c.visibility = 'workspace' AND c.archivedAt IS NULL))
       ORDER BY c.name COLLATE NOCASE, c.n`,
      me.n, FULL.has(me.role) ? 1 : 0
    );
    return reply(200, { channels: rows.map(channelRow) });
  }

  #channelOut(me, c) {
    const fresh = this.#conversation(c.id);
    const grant = this.#grant(me, fresh);
    return channelRow({ ...fresh, grantRole: grant?.role ?? null, members: this.#held(fresh.n).people });
  }

  // How many people and how many agents hold a grant in a conversation.
  #held(conversation) {
    const row = this.#one(
      `SELECT COALESCE(SUM(m.kind != 'agent'), 0) AS people, COALESCE(SUM(m.kind = 'agent'), 0) AS agents
       FROM grants g JOIN member m ON m.n = g.member WHERE g.conversation = ?`,
      conversation
    );
    return { people: row.people, agents: row.agents };
  }

  #renameChannel(me, id, name) {
    const { c, grant } = this.#channel(me, id);
    if (grant.role !== 'manager') throw FORBIDDEN('Only a channel manager renames it.');
    if (c.archivedAt) throw ARCHIVED(c);
    if (c.visibility === 'workspace' && this.#nameTaken(name, c.n)) throw NAME_TAKEN();
    if (name !== c.name) {
      this.sql.exec('UPDATE conversation SET name = ? WHERE n = ?', name, c.n);
      this.#append(c, 'channel.renamed', me, Date.now(), { data: { name } });
      this.#wakeRoom(c);
      if (c.visibility === 'workspace') this.#channelsChanged();
    }
    return reply(200, { channel: this.#channelOut(me, c) });
  }

  // A channel the caller is in, or as a full member one the workspace can see, with their grant if any. A DM is no
  // channel: an admin in one could otherwise archive it.
  #visibleChannel(me, id) {
    const c = this.#conversation(id);
    const grant = c && this.#grant(me, c);
    if (!(c && c.kind === 'channel' && (grant || (FULL.has(me.role) && c.visibility === 'workspace')))) throw NO_CONVERSATION();
    return { c, grant };
  }

  // A manager archives their channel, an admin one they can see. Posting stops for good; reading goes on until
  // retention removed the history, and then its slot is free again (#expire).
  #archive(me, id) {
    const { c, grant } = this.#visibleChannel(me, id);
    if (!(grant?.role === 'manager' || ADMIN.has(me.role))) throw FORBIDDEN('Only a channel manager or an admin archives it.');
    if (!c.archivedAt) this.#archiveChannel(c, me, Date.now());
    return reply(200, { channel: this.#channelOut(me, c) });
  }

  #archiveChannel(c, by, now) {
    this.sql.exec('UPDATE conversation SET archivedAt = ? WHERE n = ?', now, c.n);
    c.archivedAt = now;
    this.#append(c, 'channel.archived', by, now, {});
    this.#wakeRoom(c);
    if (c.visibility === 'workspace') this.#channelsChanged();
  }

  // A full member lets themselves into a channel the workspace can see. To a guest such a channel doesn't exist.
  #joinChannel(me, id) {
    const c = this.#conversation(id);
    if (!c || c.kind !== 'channel') throw NO_CONVERSATION();
    if (c.visibility !== 'workspace' || !FULL.has(me.role)) {
      if (this.#grant(me, c)) return reply(200, { channel: this.#channelOut(me, c) });
      throw NO_CONVERSATION();
    }
    if (!this.#grant(me, c)) {
      if (c.archivedAt) throw ARCHIVED(c);
      this.#grantTo(me, c, 'member', me, Date.now());
    }
    return reply(200, { channel: this.#channelOut(me, c) });
  }

  #channelMembers(me, id) {
    const { c } = this.#visibleChannel(me, id);
    const query = `SELECT m.id AS member, g.role FROM grants g JOIN member m ON m.n = g.member
      WHERE g.conversation = ? ORDER BY m.n`;
    const members = this.#rows(query, c.n);
    return reply(200, { members });
  }

  // A manager lets a member in (a guest also needs an admin's sign-off); a sponsor may bring their agent into a channel
  // everyone can see that they are in. An agent enters a private channel only with its sponsor there (#endGrant).
  #admitToChannel(me, id, memberId) {
    const { c, grant } = this.#channel(me, id);
    if (grant.role !== 'manager') {
      const own = c.visibility === 'workspace' && this.#member(memberId);
      if (!(own && own.kind === 'agent' && own.sponsor === me.n)) throw FORBIDDEN('Only a channel manager adds people.');
    }
    if (c.archivedAt) throw ARCHIVED(c);
    const target = this.#member(memberId);
    if (!target) throw NO_MEMBER();
    if (target.role === 'guest' && !ADMIN.has(me.role)) {
      throw new Refusal(403, 'cosign_required', 'Adding a guest to a channel needs a workspace admin.');
    }
    if (target.kind === 'agent' && c.visibility === 'private' && !this.#grant(target, c) && !this.#grant({ n: target.sponsor }, c)) {
      throw new Refusal(409, 'sponsor_not_in_channel', 'An agent comes into a private channel only while its sponsor is in it. Add its sponsor first.');
    }
    if (!this.#grant(target, c)) this.#grantTo(target, c, 'member', me, Date.now());
    return reply(200, { member: target.id, role: this.#grant(target, c).role });
  }

  #channelRole(me, id, memberId, role) {
    const { c, grant } = this.#channel(me, id);
    if (grant.role !== 'manager') throw FORBIDDEN('Only a channel manager changes roles.');
    const target = this.#member(memberId);
    const theirs = target && this.#grant(target, c);
    if (!theirs) throw NOT_IN_CHANNEL();
    if (target.kind === 'agent' && role === 'manager') {
      throw new Refusal(400, 'agent_not_manager', 'An agent cannot manage a channel.', { field: 'member' });
    }
    if (theirs.role === 'manager' && role !== 'manager' && this.#managers(c) <= 1) {
      throw new Refusal(409, 'last_manager', 'A channel needs a manager. Appoint another one first.');
    }
    if (theirs.role !== role) {
      this.sql.exec('UPDATE grants SET role = ?, rev = ? WHERE member = ? AND conversation = ?', role, this.#rev(), target.n, c.n);
      if (role !== 'manager') this.#uninvite(target, c);
      this.wakes.add(target.n);
    }
    return reply(200, { member: target.id, role });
  }

  // Takes a channel out of the open invitations a member issued once they stop managing it, for good.
  #uninvite(member, c) {
    const open = 'SELECT id, channels FROM invite WHERE issuer = ? AND redeemedAt IS NULL AND revokedAt IS NULL';
    for (const row of this.#rows(open, member.n)) {
      const all = JSON.parse(row.channels);
      const kept = all.filter((entry) => entry.c !== c.id);
      if (kept.length !== all.length) this.sql.exec('UPDATE invite SET channels = ? WHERE id = ?', JSON.stringify(kept), row.id);
    }
  }

  // Leaving a channel, or a manager taking someone out. A last manager names who takes over; the last person archives
  // it by leaving. A sponsor takes their agent out of any channel, also one they aren't in: it passes on what it reads.
  #leaveChannel(me, id, memberId, successorId) {
    const c = this.#conversation(id);
    const channel = c && c.kind === 'channel' ? c : null;
    const grant = channel && this.#grant(me, channel);
    const now = Date.now();
    const target = memberId === 'me' ? me : this.#member(memberId);
    const sponsor = Boolean(target && target.kind === 'agent' && target.sponsor === me.n);
    const theirs = channel && target && this.#grant(target, channel);
    if (!grant && !(sponsor && theirs)) throw NO_CONVERSATION();
    if (!theirs) throw NOT_IN_CHANNEL();
    const self = target.n === me.n;
    if (!self && !sponsor && grant.role !== 'manager') throw FORBIDDEN('Only a channel manager removes people.');
    if (theirs.role === 'manager' && this.#managers(c) <= 1 && !c.archivedAt) {
      if (this.#held(c.n).people - 1 === 0) this.#archiveChannel(c, me, now);
      else {
        const successor = self && successorId ? this.#member(successorId) : null;
        if (successor && successor.kind === 'agent') {
          throw new Refusal(400, 'agent_not_manager', 'An agent cannot manage a channel. Name a person who takes over.', { field: 'successor' });
        }
        if (!(successor && successor.n !== me.n && this.#grant(successor, c))) {
          throw new Refusal(409, 'last_manager', 'A channel needs a manager. Name who takes over.');
        }
        this.sql.exec("UPDATE grants SET role = 'manager', rev = ? WHERE member = ? AND conversation = ?", this.#rev(), successor.n, c.n);
      }
    }
    this.#endGrant(target, c, me, now);
    return reply(204);
  }

  // Lets a member into a conversation. The join is an event in its order, where the grant and its read position start.
  // A DM's people all start at its dm.started event (seq), so it opens with one marker instead of one per person.
  #grantTo(member, c, role, by, now, seq = null) {
    if (seq === null) seq = this.#append(c, 'member.joined', by, now, { data: { member: member.id } }).seq;
    const grant = { member: member.n, conversation: c.n, id: newId('g'), role, startSeq: seq, readSeq: seq };
    this.#insert('grants', { ...grant, rev: this.#rev() });
    this.sql.exec('DELETE FROM evicted WHERE member = ? AND conversation = ?', member.n, c.id);
    this.sql.exec('UPDATE conversation SET roster = ? WHERE n = ?', this.#rev(), c.n);
    this.#wakeRoom(c);
  }

  // Ends a grant. The feed keeps an eviction for the member's devices, which is how they learn to drop the room.
  #endGrant(member, c, by, now) {
    this.sql.exec('DELETE FROM grants WHERE member = ? AND conversation = ?', member.n, c.n);
    this.sql.exec('DELETE FROM mention WHERE member = ? AND conversation = ?', member.n, c.n);
    this.#uninvite(member, c);
    this.#append(c, 'member.left', by, now, { data: { member: member.id } });
    this.#evict(member.n, c, now);
    this.sql.exec('UPDATE conversation SET roster = ? WHERE n = ?', this.#rev(), c.n);
    this.#wakeRoom(c);
    // However their grant ends, a private channel keeps someone's agents only while they are in it (#admitToChannel).
    if (c.kind === 'channel' && c.visibility === 'private' && member.kind !== 'agent') {
      this.#endAgentGrants(c, by, now, member.n);
    }
    // One person leaving a DM closes it for the rest; a closed one nobody holds any more goes.
    if (c.kind === 'dm') {
      if (!c.archivedAt) this.#closeDm(c, 'left', now);
      else if (this.#count('SELECT COUNT(*) AS n FROM grants WHERE conversation = ?', c.n) === 0) this.#dropConversation(c, now);
      return;
    }
    // A channel no person is in can't be reached, so it is archived and its agents' grants end; retention collects it.
    if (member.kind === 'agent' || this.#held(c.n).people > 0) return;
    if (!c.archivedAt) this.#archiveChannel(c, by, now);
    this.#endAgentGrants(c, by, now);
  }

  // Ends the grants of the agents in a channel, or only of one sponsor's.
  #endAgentGrants(c, by, now, sponsor = null) {
    const query = `SELECT m.* FROM grants g JOIN member m ON m.n = g.member
      WHERE g.conversation = ? AND m.kind = 'agent' ORDER BY m.n`;
    for (const agent of this.#rows(query, c.n)) {
      if (sponsor === null || agent.sponsor === sponsor) this.#endGrant(agent, c, by, now);
    }
  }

  // Member n's devices drop a conversation: the feed keeps the eviction for them.
  #evict(n, c, now) {
    this.#insert('evicted', { member: n, conversation: c.id, rev: this.#rev(), at: now }, 'OR REPLACE');
    this.wakes.add(n);
  }

  // Deletes a conversation and everything in it, freeing its slot: a DM with nothing worth keeping, or an archived
  // channel retention emptied. Whoever still held it gets an eviction.
  #dropConversation(c, now) {
    for (const { member } of this.#rows('SELECT member FROM grants WHERE conversation = ?', c.n)) this.#evict(member, c, now);
    const bytes = this.#count('SELECT COALESCE(SUM(size), 0) AS n FROM event WHERE conversation = ?', c.n);
    this.sql.exec('UPDATE workspace SET bytes = MAX(0, bytes - ?) WHERE id = 1', bytes);
    for (const table of ['grants', 'mention', 'removal', 'agent_reply']) {
      this.sql.exec(`DELETE FROM ${table} WHERE conversation = ?`, c.n);
    }
    this.#dropRich('conversation = ?', c.n);
    this.sql.exec('DELETE FROM event WHERE conversation = ?', c.n);
    this.sql.exec('DELETE FROM conversation WHERE n = ?', c.n);
  }

  // ---- Direct messages ----

  // Starts a DM, or answers its set's open one. Refusals come in an order that tells no more than the caller's own
  // blocks: indistinguishable cases first, then the open DM (a retry never meets a limit), own blocks, then limits.
  #startDm(me, ids) {
    if (ids.includes(me.id)) throw INVALID('members lists the other people, not you.', 'members');
    const rows = [me];
    for (const id of ids) {
      const member = this.#member(id);
      if (!member) throw DM_UNAVAILABLE();
      rows.push(member);
    }
    // Agents talk in channels only. Full members see who is an agent anyway; a guest gets the usual answer.
    if (FULL.has(me.role) && rows.some((row) => row.kind === 'agent')) {
      throw new Refusal(400, 'agent_in_dm', 'Agents are not in direct messages. Mention them in a channel.', { field: 'members' });
    }
    if (rows.some((row) => !FULL.has(row.role))) throw DM_UNAVAILABLE();
    rows.sort((x, y) => x.n - y.n);
    const ns = rows.map((row) => row.n);
    const set = ns.join(',');
    const open = this.#row('SELECT * FROM conversation WHERE dmSet = ? AND archivedAt IS NULL', set);
    if (open) return reply(200, { dm: this.#roomOut(me, open.id, null) });
    const among = marks(ns);
    const between = `SELECT blocker, blocked FROM block WHERE blocker IN (${among}) AND blocked IN (${among})`;
    const blocks = this.#rows(between, ...ns, ...ns);
    const mine = rows.find((row) => blocks.some((b) => b.blocker === me.n && b.blocked === row.n));
    if (mine) {
      throw new Refusal(409, 'blocked', 'You blocked someone in this conversation. Unblock them first.', { member: mine.id });
    }
    if (blocks.length > 0) throw DM_UNAVAILABLE();
    const now = Date.now();
    const today = 'SELECT COUNT(*) AS n, MIN(at) AS oldest FROM dm_start WHERE member = ? AND at > ?';
    const started = this.#one(today, me.n, now - DAY);
    if (started.n >= DM_DAILY) {
      const wait = secondsUntil(started.oldest + DAY, now);
      throw RATE_LIMITED('You started many conversations today. Try again later.', { limit: 'dailyDms' }, wait);
    }
    // It opens at once: the conversation, one dm.started event, and a grant for each person that starts there.
    this.#roomForAnother();
    const c = this.#newConversation('dm', 'dm', '', me, now, set);
    const { seq } = this.#append(c, 'dm.started', me, now, { data: { members: rows.map((row) => row.id) } });
    for (const member of rows) this.#grantTo(member, c, 'member', me, now, seq);
    this.#insert('dm_start', { member: me.n, at: now });
    return reply(201, { dm: this.#roomOut(me, c.id, null) });
  }

  // Closes a DM for good, saying why (left, ineligible or closed); those who hold it keep reading it. One nobody wrote
  // in or nobody holds has nothing worth keeping and is deleted instead.
  #closeDm(c, why, now) {
    const fresh = this.#conversation(c.id);
    if (!fresh || fresh.archivedAt) return;
    const written = this.#any("SELECT 1 FROM event WHERE conversation = ? AND kind = 'message.posted' LIMIT 1", fresh.n);
    if (!written || this.#count('SELECT COUNT(*) AS n FROM grants WHERE conversation = ?', fresh.n) === 0) {
      this.#dropConversation(fresh, now);
    } else {
      this.sql.exec('UPDATE conversation SET archivedAt = ?, closedWhy = ?, rev = ? WHERE n = ?', now, why, this.#rev(), fresh.n);
      this.#wakeRoom(fresh);
    }
    c.archivedAt = now;
  }

  #openDms(n) {
    return this.#rows(
      `SELECT c.* FROM grants g JOIN conversation c ON c.n = g.conversation
       WHERE g.member = ? AND c.kind = 'dm' AND c.archivedAt IS NULL ORDER BY c.n`,
      n
    );
  }

  // Leaving a DM closes it for the others; leaving a closed one only takes it off the caller's list.
  #leaveDm(me, id) {
    const { c } = this.#room(me, id);
    if (c.kind !== 'dm') throw NO_CONVERSATION();
    this.#endGrant(me, c, me, Date.now());
    return reply(204);
  }

  // ---- Blocks ----

  // The caller's own blocks, newest first. Nobody else's list ever names them.
  #blocks(me) {
    const rows = this.#rows(
      `SELECT m.id AS member, b.at FROM block b JOIN member m ON m.n = b.blocked
       WHERE b.blocker = ? ORDER BY b.at DESC, b.blocked DESC`,
      me.n
    );
    return reply(200, { blocks: rows.map((row) => ({ member: row.member, at: row.at })) });
  }

  // A block closes the two's open DMs, keeps them out of new ones and stops the blocked person's mentions counting,
  // past ones too; nobody is told. A guest can block only the people they share a room with.
  #block(me, id) {
    if (id === me.id) throw INVALID('You cannot block yourself.', 'member');
    const peer = `SELECT * FROM member WHERE id = ? AND state = 'active' AND n IN (${PEERS})`;
    const target = FULL.has(me.role) ? this.#member(id) : this.#row(peer, id, me.n);
    if (!target) throw NO_MEMBER();
    // An agent is in no DM, so a block would close nothing; its sponsor or a manager takes it out of a channel.
    if (target.kind === 'agent') {
      throw new Refusal(400, 'agent_block', 'An agent cannot be blocked. Ask its sponsor or a channel manager to remove it.', { field: 'member' });
    }
    const old = this.#row('SELECT at FROM block WHERE blocker = ? AND blocked = ?', me.n, target.n);
    if (old) return reply(200, { block: { member: target.id, at: old.at } });
    const now = Date.now();
    this.#insert('block', { blocker: me.n, blocked: target.n, at: now });
    for (const c of this.#openDms(me.n)) {
      if (c.dmSet.split(',').map(Number).includes(target.n)) this.#closeDm(c, 'closed', now);
    }
    const rooms = this.#rows(
      `DELETE FROM mention WHERE member = ? AND EXISTS (
         SELECT 1 FROM event e WHERE e.conversation = mention.conversation AND e.seq = mention.seq AND e.actor = ?
       ) RETURNING conversation`,
      me.n, target.n
    );
    // Each room that lost a mention comes back in the blocker's feed with its count put right.
    for (const conversation of new Set(rooms.map((row) => row.conversation))) {
      this.sql.exec('UPDATE grants SET rev = ? WHERE member = ? AND conversation = ?', this.#rev(), me.n, conversation);
    }
    this.#blocksChanged(me.n);
    return reply(201, { block: { member: target.id, at: now } });
  }

  // Unblocking takes the block away and nothing else: a closed DM stays closed, and mentions that went stay gone.
  #unblock(me, id) {
    const target = this.#row('SELECT n FROM member WHERE id = ?', id);
    const gone = target && this.#any('DELETE FROM block WHERE blocker = ? AND blocked = ? RETURNING at', me.n, target.n);
    if (gone) this.#blocksChanged(me.n);
    return reply(204);
  }

  // ---- Messages ----

  // Appends one event and gives it the next sequence. c is updated in place, so a transaction that appends twice gets
  // consecutive sequences. A quiet event, such as a reaction, moves head but not last.
  #append(c, kind, actor, now, { text = null, data = null, root = null, size = 0, op = null, opHash = null }) {
    const seq = c.head + 1;
    const id = randomBytes(16);
    const rev = this.#rev();
    const row = { conversation: c.n, seq, id: blob(id), kind, actor: actor.n, at: now, root: root ? blob(root) : null, text };
    const json = data ? JSON.stringify(data) : null;
    this.#insert('event', { ...row, data: json, size, op: op ? blob(op) : null, opHash: opHash ? blob(opHash) : null });
    const loud = !QUIET.has(kind);
    const update = 'UPDATE conversation SET head = ?, rev = ?, last = CASE WHEN ? THEN ? ELSE last END WHERE n = ?';
    this.sql.exec(update, seq, rev, loud ? 1 : 0, seq, c.n);
    c.head = seq;
    c.rev = rev;
    if (loud) c.last = seq;
    return { seq, id, rev };
  }

  // The message an operation id of this member made, from the message or, once retention removed it, its receipt.
  #sent(me, op) {
    return (
      this.#row('SELECT conversation, seq, id, opHash, redactedAt FROM event WHERE actor = ? AND op = ?', me.n, blob(op)) ??
      this.#row('SELECT conversation, seq, id, opHash, 1 AS redactedAt FROM receipt WHERE actor = ? AND op = ?', me.n, blob(op))
    );
  }

  // Who a message just posted gives something that notifies, as the apps decide it (docs/chat.md, Unread,
  // notifications and mute): everyone else in a DM; in a channel, the people it mentions and the author of the message
  // it replies to, unless they blocked the sender. They get a push wake once the post commits (#push). A device still
  // decides for itself whether to show a notification, for one by what it muted.
  #notifies(me, c, mentioned, root, blockers) {
    const notify = new Set();
    if (c.kind === 'dm') {
      for (const row of this.sql.exec('SELECT member FROM grants WHERE conversation = ?', c.n)) notify.add(row.member);
    } else {
      for (const n of mentioned) notify.add(n);
      if (root) {
        const top = this.sql
          .exec('SELECT e.actor FROM event e JOIN grants g ON g.member = e.actor AND g.conversation = e.conversation WHERE e.id = ? AND e.conversation = ?', blob(root), c.n)
          .toArray()[0];
        if (top) notify.add(top.actor);
      }
    }
    notify.delete(me.n);
    for (const n of notify) if (!blockers.has(n)) this.pushes.add(n);
  }

  // A message. Its operation id, made before the first attempt and resent on retries, stays on the message and then a
  // receipt, so a lost answer never means a double post. The grant it names stops a message written before the member
  // lost the channel. Its files are bound here; an agent's post is a reply (#replyRules) covering trigger and part.
  async #post(me, a) {
    const agent = me.kind === 'agent';
    if (agent && a.attachments.length) {
      throw new Refusal(400, 'agent_attachments', 'An agent posts text only.', { field: 'attachments' });
    }
    if (agent && !eventBytes(a.trigger)) throw INVALID('trigger must be the id of the message this replies to.', 'trigger');
    // A message without files hashes as before files existed, so an old retry still matches what it sent.
    const covered = [a.conversation, a.text, a.mentions, a.root];
    if (a.attachments.length) covered.push(a.attachments);
    if (agent) covered.push({ trigger: a.trigger, part: a.part ?? 0 });
    const hash = (await sha256(utf8(JSON.stringify(covered)))).slice(0, 16);
    const now = Date.now();
    return this.#write(() => {
      // The key was checked before the hash was made: a new key or a removal in between stops the reply here.
      if (agent && this.#currentAgentSession(me.n) !== this.#agentSession(me)) throw AGENT_UNAUTHORIZED();
      const { c, grant } = this.#room(me, a.conversation);
      const before = this.#sent(me, a.op);
      if (before) {
        if (before.conversation !== c.n || !sameBytes(new Uint8Array(before.opHash), hash)) {
          throw new Refusal(409, 'operation_conflict', 'This operation id was used for a different message.');
        }
        return reply(200, { operationId: a.operationId, messageId: eventId(before.id), seq: before.seq });
      }
      if (a.generation !== this.#ws().generation) {
        throw new Refusal(409, 'stale_generation', 'This workspace was restored since the message was written. Load it again first.', { scope: 'workspace' });
      }
      if (a.grant !== grant.id) {
        throw new Refusal(409, 'stale_grant', 'This message was written before you were let back into the conversation. Check it before sending it again.', { scope: 'conversation' });
      }
      if (a.opTime < now - OPERATION_AGE) {
        throw new Refusal(409, 'submission_expired', 'This message waited too long to be sent. Check whether it arrived.');
      }
      if (a.opTime > now + OPERATION_AHEAD) throw INVALID("operationId is ahead of the server's time.", 'operationId');
      if (c.archivedAt) throw ARCHIVED(c);
      if (this.#ws().bytes + a.size > workspaceLimits(this.env).contentBytes) {
        throw new Refusal(413, 'quota', 'This workspace is full. An admin can lower retention or remove content.', { scope: 'workspace', limit: 'bytes' });
      }
      const mentioned = a.mentions.map((mention) => {
        const target = this.#member(mention.actor);
        if (!target || !this.#grant(target, c)) {
          throw INVALID('A mention names someone who is not in this conversation.', 'mentions');
        }
        return target.n;
      });
      const answer = agent ? this.#replyRules(me, c, grant, a, now) : null;
      let root = answer ? answer.root : null;
      if (!agent && a.root) {
        root = eventBytes(a.root);
        const top = this.#posted(c, a.root);
        if (!top || top.root || top.redactedAt) throw INVALID('root must be a top-level message in this conversation.', 'root');
      }
      // Each file must be the caller's own ready, unsent and unexpired upload here; the refusal names every one that
      // isn't, and nothing is posted.
      const files = a.attachments.map((id) => this.#row('SELECT * FROM upload WHERE id = ?', id));
      const missing = a.attachments.filter((id, i) => {
        const row = files[i];
        return !row || row.member !== me.n || row.conversation !== c.n || row.state !== 'ready' || row.expiresAt <= now;
      });
      if (missing.length) {
        throw new Refusal(409, 'files_unavailable', 'A file in this message is no longer available. Attach it again.', { files: missing });
      }
      let data = a.mentions.length ? a.mentions : null;
      if (answer) data = { mentions: a.mentions, trigger: a.trigger, depth: answer.depth, origin: answer.origin };
      const event = { text: a.text, data, root, size: a.size, op: a.op, opHash: hash };
      const { seq, id } = this.#append(c, 'message.posted', me, now, event);
      if (answer) {
        const slot = { agent: me.n, conversation: c.n, triggerSeq: answer.triggerSeq, part: answer.part };
        this.#insert('agent_reply', { ...slot, seq, at: now });
      }
      const bind = "UPDATE upload SET state = 'bound', seq = ?, pos = ? WHERE n = ?";
      files.forEach((row, pos) => this.sql.exec(bind, seq, pos, row.n));
      // Someone who blocked the sender isn't called by their mentions; the text stays as written.
      const blockers = new Set(this.#rows('SELECT blocker FROM block WHERE blocked = ?', me.n).map((row) => row.blocker));
      for (const n of new Set(mentioned)) {
        if (n !== me.n && !blockers.has(n)) this.#insert('mention', { member: n, conversation: c.n, seq });
      }
      this.#notifies(me, c, mentioned, root, blockers);
      this.sql.exec('UPDATE workspace SET bytes = bytes + ? WHERE id = 1', a.size);
      // Whoever posts has the conversation in front of them, so it is read up to their own message.
      this.sql.exec('UPDATE grants SET readSeq = ?, rev = ? WHERE member = ? AND conversation = ?', seq, this.#rev(), me.n, c.n);
      this.#wakeRoom(c);
      return reply(201, { operationId: a.operationId, messageId: eventId(id), seq });
    });
  }

  // An agent's reply rules. The trigger is a message.posted here, still there, after the agent's grant, not its own,
  // mentioning it; one by another agent needs the agents setting. Whom it answers applies to the origin (who started the
  // chain); they and the trigger's author are still in the channel. Depth is capped and each part gets one reply.
  #replyRules(me, c, grant, a, now) {
    if (c.kind !== 'channel') throw NO_CONVERSATION();
    const BAD = (message) => new Refusal(400, 'bad_trigger', message, { field: 'trigger' });
    const BAD_ROOT = (message) => new Refusal(400, 'bad_root', message, { field: 'root' });
    const part = a.part ?? 0;
    if (!Number.isSafeInteger(part) || part < 0 || part > 4) throw INVALID('part must be a whole number from 0 to 4.', 'part');
    const trigger = this.#posted(c, a.trigger);
    if (!trigger || trigger.redactedAt) throw BAD('trigger must be a message in this channel that is still there.');
    if (trigger.seq <= grant.startSeq) throw BAD('trigger came before this agent was added to the channel.');
    if (trigger.actor === me.n) throw BAD('An agent does not answer its own messages.');
    const stored = storedReply(trigger.data);
    if (!stored.mentions.some((m) => m.actor === me.id)) throw BAD('trigger does not mention this agent.');
    // The reply goes in the trigger's thread, or starts one under it; a thread whose first message went takes no more.
    const root = new Uint8Array(trigger.root ?? trigger.id);
    if (trigger.root) {
      const top = this.#row('SELECT redactedAt FROM event WHERE id = ? AND conversation = ?', trigger.root, c.n);
      if (!top || top.redactedAt) throw BAD_ROOT('The thread this message is in was removed.');
    }
    if (a.root && a.root !== eventId(root)) throw BAD_ROOT("root must be the trigger's thread, which the server sets.");
    const slot = 'SELECT seq FROM agent_reply WHERE agent = ? AND conversation = ? AND triggerSeq = ? AND part = ?';
    const answered = this.#row(slot, me.n, c.n, trigger.seq, part);
    if (answered) {
      const earlier = this.#row('SELECT id FROM event WHERE conversation = ? AND seq = ?', c.n, answered.seq);
      const messageId = earlier ? eventId(earlier.id) : null;
      throw new Refusal(409, 'already_answered', 'This agent answered this message already.', { messageId });
    }
    const settings = this.#one('SELECT answers, members, agents FROM agent WHERE member = ?', me.n);
    const author = this.#row('SELECT * FROM member WHERE n = ?', trigger.actor);
    // So an agent that answers only its sponsor doesn't answer someone else who asks it through another agent.
    let origin = author;
    if (author?.kind === 'agent') {
      if (settings.agents !== 1) throw NOT_ANSWERED('agents_off', 'This agent does not answer other agents.');
      origin = stored.origin ? this.#row("SELECT * FROM member WHERE id = ? AND kind != 'agent'", stored.origin) : undefined;
    }
    // Before whom it answers: someone who left also left every agent's chosen members, and is gone, not unlisted.
    for (const who of new Set([author, origin])) {
      if (!who || who.state !== 'active' || !this.#grant(who, c)) {
        throw NOT_ANSWERED('author_gone', 'Whoever wrote this message, or started the conversation it answers, is no longer in the channel.');
      }
    }
    if (origin.n !== me.sponsor) {
      if (settings.answers === 'sponsor') throw NOT_ANSWERED('sponsor_only', 'This agent answers only its sponsor.');
      if (settings.answers === 'members' && !JSON.parse(settings.members).includes(origin.n)) {
        throw NOT_ANSWERED('not_listed', 'This agent does not answer this member.');
      }
    }
    const limits = agentLimits(this.env);
    const depth = stored.depth + 1;
    if (depth > limits.depth) throw new Refusal(409, 'too_deep', `Agents answer each other at most ${limits.depth} deep.`, { limit: 'depth' });
    const lastHour = 'SELECT COUNT(*) AS n, MIN(at) AS first FROM agent_reply WHERE agent = ? AND at > ?';
    const recent = this.#one(lastHour, me.n, now - HOUR);
    if (recent.n >= limits.replies) {
      const wait = secondsUntil(recent.first + HOUR, now);
      throw RATE_LIMITED(`An agent posts at most ${limits.replies} replies an hour.`, { limit: 'agentReplies' }, wait);
    }
    return { root, depth, origin: origin.id, triggerSeq: trigger.seq, part };
  }

  // Whether a message from this operation id is here, for a device that lost the answer and can no longer resend.
  #operation(me, conversation, op) {
    const { c } = this.#room(me, conversation);
    const row = this.#sent(me, op);
    if (!row || row.conversation !== c.n) throw new Refusal(404, 'not_found', 'There is no message from this operation here.');
    return reply(200, { messageId: eventId(row.id), seq: row.seq, visible: !row.redactedAt });
  }

  // Whether member n is an agent that me sponsors or sponsored: its sponsor answers for what it wrote.
  #sponsorOf(me, n) {
    return this.#any("SELECT 1 FROM member WHERE n = ? AND kind = 'agent' AND sponsor = ?", n, me.n);
  }

  // Removes a message's text for everyone: by its author, a manager, or an agent's sponsor (also once it was removed).
  // Its place stays and an event says it was removed; its reactions and cards go silently and its files to the trash.
  #redact(me, conversation, message) {
    const { c, grant } = this.#room(me, conversation);
    const target = this.#posted(c, message);
    if (!target) throw NO_MESSAGE();
    if (target.actor !== me.n && grant.role !== 'manager' && !this.#sponsorOf(me, target.actor)) {
      throw FORBIDDEN("Only its author, a channel manager or, for an agent's message, the agent's sponsor removes a message.");
    }
    if (target.redactedAt) return reply(200, { messageId: message, redacted: true });
    const now = Date.now();
    const at = [c.n, target.seq];
    const blank = `UPDATE event SET text = NULL, data = NULL, size = 0, previews = NULL, redactedAt = ?
      WHERE conversation = ? AND seq = ?`;
    this.sql.exec(blank, now, ...at);
    this.sql.exec('DELETE FROM mention WHERE conversation = ? AND seq = ?', ...at);
    this.#dropRich('conversation = ? AND seq = ?', ...at);
    // Its cards also went out in message.previewed events, with the addresses from its text: those lose the cards.
    const scrubbed = JSON.stringify({ target: message, targetSeq: target.seq, previews: [] });
    const cards = "SELECT seq, data FROM event WHERE conversation = ? AND seq > ? AND kind = 'message.previewed'";
    for (const row of this.#rows(cards, ...at)) {
      if (JSON.parse(row.data).target === message) this.sql.exec('UPDATE event SET data = ? WHERE conversation = ? AND seq = ?', scrubbed, c.n, row.seq);
    }
    // The events of its reactions said who reacted with what: they become reaction.cleared by the remover, target only.
    this.sql.exec(
      `UPDATE event SET kind = 'reaction.cleared', actor = ?, data = ?
       WHERE conversation = ? AND seq > ? AND kind IN ('reaction.added', 'reaction.removed') AND json_extract(data, '$.targetSeq') = ?`,
      me.n,
      JSON.stringify({ target: message, targetSeq: target.seq }),
      ...at,
      target.seq
    );
    this.sql.exec('UPDATE workspace SET bytes = MAX(0, bytes - ?) WHERE id = 1', target.size);
    const { rev } = this.#append(c, 'message.redacted', me, now, { data: { target: message, targetSeq: target.seq } });
    this.#insert('removal', { conversation: c.n, rev, id: target.id, at: now });
    this.#wakeRoom(c);
    return reply(200, { messageId: message, redacted: true });
  }

  // A read position only moves forward and never past what exists, and the member's other devices are woken. A read
  // naming a readMark below the room's was made before the member marked something unread, and moves nothing.
  #read(me, conversation, seq, readMark) {
    const { c, grant } = this.#room(me, conversation);
    if (readMark !== null && readMark < grant.readMark) return reply(200, { read: grant.readSeq, readMark: grant.readMark });
    const next = Math.min(Math.max(grant.readSeq, seq), c.head);
    if (next !== grant.readSeq) {
      this.sql.exec('UPDATE grants SET readSeq = ?, rev = ? WHERE member = ? AND conversation = ?', next, this.#rev(), me.n, c.n);
      this.wakes.add(me.n);
    }
    return reply(200, { read: next, readMark: grant.readMark });
  }

  // Marking a message unread moves the read position back to just before it, never below what the room holds, and
  // counts the move in readMark so the member's other devices take the lower position from the feed.
  #unread(me, conversation, message) {
    const { c, grant } = this.#room(me, conversation);
    const target = this.#posted(c, message);
    if (!target) throw NO_MESSAGE();
    const next = Math.max(target.seq - 1, c.floor - 1, 0);
    if (next >= grant.readSeq) return reply(200, { read: grant.readSeq, readMark: grant.readMark });
    const update = 'UPDATE grants SET readSeq = ?, readMark = readMark + 1, rev = ? WHERE member = ? AND conversation = ?';
    this.sql.exec(update, next, this.#rev(), me.n, c.n);
    this.wakes.add(me.n);
    return reply(200, { read: next, readMark: grant.readMark + 1 });
  }

  // A reaction, once per emoji and person, or taking it back. Each change is an event in the conversation's order but
  // no activity: never unread, mentions or alerts nobody, leaves lastAt alone. A change to nothing appends nothing.
  #react(me, conversation, message, emoji, on) {
    const { c } = this.#room(me, conversation);
    const target = this.#message(c, message);
    if (c.archivedAt) throw ARCHIVED(c);
    const key = [c.n, target.seq, emoji, me.n];
    const mine = this.#any('SELECT 1 FROM reaction WHERE conversation = ? AND seq = ? AND emoji = ? AND member = ?', ...key);
    if (mine === on) return reply(200, { messageId: message, emoji, on, changed: false });
    const now = Date.now();
    const data = { target: message, targetSeq: target.seq, emoji };
    if (on) {
      const count = 'SELECT COUNT(DISTINCT emoji) AS n, MAX(emoji = ?) AS here FROM reaction WHERE conversation = ? AND seq = ?';
      const kinds = this.#one(count, emoji, c.n, target.seq);
      if (!kinds.here && kinds.n >= REACTIONS) {
        throw new Refusal(409, 'reaction_limit', `A message holds at most ${REACTIONS} different reactions.`);
      }
      const { seq } = this.#append(c, 'reaction.added', me, now, { data });
      this.#insert('reaction', { conversation: c.n, seq: target.seq, emoji, member: me.n, ord: seq });
    } else {
      this.sql.exec('DELETE FROM reaction WHERE conversation = ? AND seq = ? AND emoji = ? AND member = ?', ...key);
      this.#append(c, 'reaction.removed', me, now, { data });
    }
    this.#wakeRoom(c);
    return reply(200, { messageId: message, emoji, on, changed: true });
  }

  // ---- Files ----
  //
  // workspace.fileBytes counts an upload's bytes from its reservation until the bucket confirms its key's delete. Each
  // attempt at writing an upload gets a key of its own; the upload's count covers one attempt under way and any other
  // is counted by itself (attempt.charge), so whatever the bucket may hold is always counted.

  #fileBytes(delta) {
    if (delta) this.sql.exec('UPDATE workspace SET fileBytes = MAX(0, fileBytes + ?) WHERE id = 1', delta);
  }

  // A write that failed may still land in the bucket: deleting the workspace waits LANDING_TIME for it.
  #mayLand(now) {
    this.sql.exec('UPDATE workspace SET landingUntil = MAX(landingUntil, ?) WHERE id = 1', now + LANDING_TIME);
  }

  // A key whose object goes from the bucket, counted until the alarm deleted it. A failed write's key waits LANDING_TIME
  // first: deleted before its object lands, the object would stay with nothing left that knows its key.
  #toTrash(key, size, now, failed = false) {
    const due = failed ? now + LANDING_TIME : now;
    const added = this.#any('INSERT OR IGNORE INTO trash (key, size, at) VALUES (?, ?, ?) RETURNING key', key, size, due);
    if (added) this.#fileBytes(size);
    else if (failed) this.sql.exec('UPDATE trash SET at = MAX(at, ?) WHERE key = ?', due, key);
    this.#alarmBy(Math.max(now + TRASH_SOON, due + 1000));
  }

  // The attempts an upload's own count covered get counts of their own once it stops covering them.
  #uncover(n) {
    const charged = this.#rows('UPDATE attempt SET charge = size WHERE upload = ? AND charge = 0 RETURNING size', n);
    for (const row of charged) this.#fileBytes(row.size);
  }

  // An upload goes, in any state: its key to the trash, its count with it.
  #dropUpload(row, now) {
    this.#uncover(row.n);
    if (row.key) this.#toTrash(row.key, row.size, now);
    this.sql.exec('DELETE FROM upload WHERE n = ?', row.n);
    this.#fileBytes(-row.size);
  }

  // The reactions and files of the messages a condition on conversation and seq picks, when they go. Without seq in the
  // condition, unsent uploads go too.
  #dropRich(where, ...args) {
    const now = Date.now();
    this.sql.exec(`DELETE FROM reaction WHERE ${where}`, ...args);
    for (const row of this.#rows(`SELECT * FROM upload WHERE ${where}`, ...args)) this.#dropUpload(row, now);
  }

  // Reserves an upload of a file to send in this conversation. The Worker signs the PUT link (files.js).
  #reserve(me, a) {
    const { c } = this.#room(me, a.conversation);
    if (c.archivedAt) throw ARCHIVED(c);
    const now = Date.now();
    const waiting = `SELECT COUNT(*) AS n, MIN(expiresAt) AS first FROM upload
      WHERE member = ? AND seq IS NULL AND expiresAt > ?`;
    const open = this.#one(waiting, me.n, now);
    if (open.n >= OPEN_UPLOADS) {
      const message = `You have ${OPEN_UPLOADS} files waiting to be sent. Send or remove some first.`;
      throw RATE_LIMITED(message, { limit: 'uploads' }, secondsUntil(open.first, now));
    }
    if (this.#ws().fileBytes + a.size > workspaceLimits(this.env).filesBytes) throw FILES_QUOTA();
    const id = newId('f');
    const expiresAt = now + UPLOAD_TIME;
    const file = { name: a.name, type: a.type, size: a.size, sha256: a.sha256, width: a.width, height: a.height };
    this.#insert('upload', { id, member: me.n, conversation: c.n, ...file, state: 'reserved', createdAt: now, expiresAt });
    this.#fileBytes(a.size);
    // The alarm frees it once it expires, if no message took it.
    this.#alarmBy(expiresAt + 1000);
    return { status: 201, body: { upload: { id, expiresAt } }, file: { id, expiresAt } };
  }

  // Cancels the caller's own upload that no message has. Nothing to cancel is fine too.
  #cancelUpload(me, conversation, id) {
    const c = this.#conversation(conversation);
    const unsent = 'SELECT * FROM upload WHERE id = ? AND member = ? AND conversation = ? AND seq IS NULL';
    const row = c && this.#row(unsent, id, me.n, c.n);
    if (row) this.#dropUpload(row, Date.now());
    return reply(204);
  }

  // What a download link needs, for a file of a message the caller can read that wasn't removed and retention keeps, or
  // one of its link cards' images. The Worker signs the link with key (files.js).
  #download(me, conversation, id) {
    const { c } = this.#room(me, conversation);
    const row = this.#row(
      `SELECT u.*, e.redactedAt FROM upload u JOIN event e ON e.conversation = u.conversation AND e.seq = u.seq
       WHERE u.id = ? AND u.conversation = ? AND u.state = 'bound'`,
      id, c.n
    );
    if (!row || row.redactedAt || row.seq < c.floor || !row.key) {
      throw new Refusal(404, 'not_found', 'There is no file with this id here.');
    }
    return { status: 200, body: { name: row.name, type: row.type, size: row.size, sha256: row.sha256 }, file: { id, key: row.key } };
  }

  #startAttempt(id, length, now) {
    if (this.deleting) throw BUSY('The workspace is busy. Try again shortly.');
    const upload = this.#row('SELECT * FROM upload WHERE id = ?', id);
    if (!upload || !(upload.state === 'reserved' || upload.state === 'uploading') || upload.expiresAt <= now) throw INVALID_STATE();
    if (length !== upload.size) {
      throw INVALID(`This upload takes exactly ${upload.size} bytes, the size it was reserved with.`, 'size');
    }
    if (this.#count('SELECT COUNT(*) AS n FROM attempt WHERE upload = ? AND at > ?', upload.n, now - ATTEMPT_TIME) >= ATTEMPTS) {
      throw RATE_LIMITED('This file is being uploaded already. Try again shortly.', { limit: 'attempts' }, 60);
    }
    // A second attempt under way is counted by itself, and only starts when the workspace has room for it.
    const charge = this.#any('SELECT 1 FROM attempt WHERE upload = ? AND charge = 0', upload.n) ? upload.size : 0;
    if (charge && this.#ws().fileBytes + charge > workspaceLimits(this.env).filesBytes) throw FILES_QUOTA();
    const key = fileKey(this.wid);
    this.#insert('attempt', { key, upload: upload.n, size: upload.size, charge, at: now });
    this.#fileBytes(charge);
    this.sql.exec("UPDATE upload SET state = 'uploading' WHERE n = ?", upload.n);
    this.#alarmBy(now + ATTEMPT_TIME + 1000);
    const attempt = { key, size: upload.size, type: upload.type, name: upload.name, sha256: upload.sha256 };
    return { status: 200, body: null, attempt };
  }

  // The first attempt that ends well makes the upload ready with its key; every other key goes to the trash. Answers
  // are returned, never thrown: a thrown refusal would roll back the key's way to the trash.
  #finishAttempt(id, key, size, ok, now) {
    const READY = () => reply(200, { upload: { id, ready: true } });
    const GONE = () => INVALID_STATE().reply;
    if (!ok) this.#mayLand(now);
    const upload = this.#row('SELECT * FROM upload WHERE id = ?', id);
    const attempt = this.#row('SELECT * FROM attempt WHERE key = ?', key);
    if (!attempt) {
      // The same end told twice: the key won, and stays.
      if (this.#any('SELECT 1 FROM upload WHERE key = ?', key)) return READY();
      // Given up on as dead, its key maybe deleted already before this write landed: the key goes to the trash again.
      this.#toTrash(key, size, now, !ok);
      if (ok && upload?.key) return READY();
      return ok ? GONE() : reply(200, null);
    }
    this.sql.exec('DELETE FROM attempt WHERE key = ?', key);
    this.#fileBytes(-attempt.charge);
    const mine = upload && upload.n === attempt.upload;
    if (ok && mine && (upload.state === 'reserved' || upload.state === 'uploading') && !upload.key && upload.expiresAt > now) {
      this.sql.exec("UPDATE upload SET state = 'ready', key = ? WHERE n = ?", key, upload.n);
      this.#uncover(upload.n);
      return READY();
    }
    this.#toTrash(key, attempt.size, now, !ok);
    if (!ok) return reply(200, null);
    // Another attempt won meanwhile: this one's key goes, and the answer is the same.
    return mine && upload.key ? READY() : GONE();
  }

  // Uploads that expired unsent and attempts that never reported back. Returns whether more is due than one sweep takes.
  #expireUploads(now) {
    const uploads = this.#rows('SELECT * FROM upload WHERE seq IS NULL AND expiresAt <= ? LIMIT ?', now, SWEEP_BATCH);
    for (const row of uploads) this.#dropUpload(row, now);
    const dead = this.#rows('SELECT * FROM attempt WHERE at <= ? LIMIT ?', now - ATTEMPT_TIME, SWEEP_BATCH);
    for (const row of dead) {
      this.sql.exec('DELETE FROM attempt WHERE key = ?', row.key);
      this.#fileBytes(-row.charge);
      this.#toTrash(row.key, row.size, now);
    }
    return uploads.length >= SWEEP_BATCH || dead.length >= SWEEP_BATCH;
  }

  // Deletes due trash from the bucket in batches, and only then stops counting it. A failed delete throws; keys the
  // store names as failed (err.failed) go to the back so they hold up no other. Returns whether more is waiting.
  async #emptyTrash() {
    const store = fileStore(this.env);
    if (!store) return false;
    const size = Math.min(TRASH_BATCH, store.batch);
    const due = Date.now();
    const rows = this.#rows('SELECT key FROM trash WHERE at <= ? ORDER BY at LIMIT ?', due, size + 1);
    if (!rows.length) return false;
    const batch = rows.slice(0, size).map((row) => row.key);
    let failure = null;
    try {
      await store.delete(batch);
    } catch (err) {
      if (!Array.isArray(err?.failed)) throw err;
      failure = err;
    }
    if (!this.present) return false;
    const failed = new Set(failure?.failed);
    const now = Date.now();
    this.#write(() => {
      for (const key of batch) {
        if (failed.has(key)) this.sql.exec('UPDATE trash SET at = MAX(at, ?) WHERE key = ?', now, key);
        else {
          // A key that a failed write put back meanwhile stays until it is due again.
          const gone = this.#row('DELETE FROM trash WHERE key = ? AND at <= ? RETURNING size', key, due);
          if (gone) this.#fileBytes(-gone.size);
        }
      }
    });
    if (failure) throw failure;
    return rows.length > size;
  }

  // In a minute while a sweep left work, five minutes after a failed delete, when the next trash, upload or attempt is
  // due (trash at least a minute out), and in a day at the latest.
  #nextAlarm(now, more, failed) {
    if (failed) return now + TRASH_RETRY;
    if (more) return now + MINUTE;
    let next = now + DAY;
    const trash = filesOn(this.env) ? this.#one('SELECT MIN(at) AS t FROM trash').t : null;
    if (trash !== null) next = Math.min(next, Math.max(trash + 1000, now + MINUTE));
    const upload = this.#one('SELECT MIN(expiresAt) AS t FROM upload WHERE seq IS NULL').t;
    if (upload !== null) next = Math.min(next, upload + 1000);
    const attempt = this.#one('SELECT MIN(at) AS t FROM attempt').t;
    if (attempt !== null) next = Math.min(next, attempt + ATTEMPT_TIME + 1000);
    return Math.max(next, now + 1000);
  }

  // ---- Link cards ----

  // The message cards are for while it can get them: there, not removed, never given cards nor had one taken away.
  #unfurlable(conversation, message) {
    const c = this.#conversation(conversation);
    const target = c && this.#posted(c, message);
    if (!target || target.redactedAt || target.noPreviews || target.previews !== null) return null;
    return { c, target };
  }

  #previewKey(conversation, message, size, now) {
    if (this.deleting || !this.#unfurlable(conversation, message)) return null;
    if (this.#ws().fileBytes + size > workspaceLimits(this.env).filesBytes) return null;
    const key = fileKey(this.wid);
    this.#insert('attempt', { key, upload: null, size, charge: size, at: now });
    this.#fileBytes(size);
    this.#alarmBy(now + ATTEMPT_TIME + 1000);
    return key;
  }

  // A message's link cards, published once. A message removed meanwhile or barred from cards gets none, and the images
  // go to the trash with discard (failed writes); while files are being deleted the answer says gone for the Worker.
  #publishPreviews(conversation, message, previews, discard, now) {
    // An image's key, taken from the attempts it was recorded in: false when this object had given up on it already.
    const take = (key) => {
      const row = this.#row('DELETE FROM attempt WHERE key = ? AND upload IS NULL RETURNING charge', key);
      if (row) this.#fileBytes(-row.charge);
      return Boolean(row);
    };
    const drop = (image, failed = false) => {
      take(image.key);
      this.#toTrash(image.key, image.size, now, failed);
    };
    if (discard.length) this.#mayLand(now);
    for (const image of discard) drop(image, true);
    const found = !this.deleting && this.#unfurlable(conversation, message);
    if (!found || previews.length === 0) {
      for (const p of previews) if (p.image) drop(p.image);
      return this.deleting ? { published: false, gone: true } : { published: false };
    }
    const { c, target } = found;
    const out = previews.map((p, pos) => {
      let image = null;
      if (p.image && take(p.image.key)) {
        const { ext, type, size, width = null, height = null } = p.image;
        const row = { id: newId('f'), name: `preview.${ext}`, type, size, width, height };
        const place = { state: 'bound', key: p.image.key, createdAt: now, expiresAt: now, seq: target.seq, pos, preview: 1 };
        const file = { name: row.name, type, size, sha256: p.image.sha256, width, height };
        this.#insert('upload', { id: row.id, member: target.actor, conversation: c.n, ...file, ...place });
        this.#fileBytes(size);
        image = fileOut(row);
      } else if (p.image) {
        this.#toTrash(p.image.key, p.image.size, now);
      }
      return { url: p.url, title: p.title, description: p.description, site: p.site, image, video: p.video };
    });
    this.#setPreviews(c, target, message, out, now);
    return { published: true, previews: out };
  }

  // A message's link cards are now these: stored on it and announced in message.previewed, with its author as actor.
  #setPreviews(c, target, message, previews, now) {
    this.sql.exec('UPDATE event SET previews = ? WHERE conversation = ? AND seq = ?', JSON.stringify(previews), c.n, target.seq);
    const data = { target: message, targetSeq: target.seq, previews };
    this.#append(c, 'message.previewed', { n: target.actor }, now, { data });
    this.#wakeRoom(c);
  }

  // The author takes a card off their message, or a sponsor off their agent's, and its image goes to the trash. Asking
  // at all means the message never gets cards again, so cards still being made for it are dropped when they arrive.
  #removePreview(me, conversation, message, url) {
    const { c } = this.#room(me, conversation);
    const target = this.#message(c, message);
    if (target.actor !== me.n && !this.#sponsorOf(me, target.actor)) {
      throw FORBIDDEN("Only its author or, for an agent's message, the agent's sponsor removes a link card from a message.");
    }
    const previews = target.previews ? JSON.parse(target.previews) : [];
    const kept = previews.filter((p) => p.url !== url);
    this.sql.exec('UPDATE event SET noPreviews = 1 WHERE conversation = ? AND seq = ?', c.n, target.seq);
    if (kept.length !== previews.length) {
      const now = Date.now();
      for (const p of previews) {
        if (p.url !== url || !p.image) continue;
        const row = this.#row('SELECT * FROM upload WHERE id = ? AND conversation = ? AND seq = ?', p.image.id, c.n, target.seq);
        if (row) this.#dropUpload(row, now);
      }
      this.#setPreviews(c, target, message, kept, now);
    }
    return reply(200, { previews: kept });
  }

  // ---- Events ----

  // A page of a conversation's events, oldest first: after a sequence, or the newest ones before a sequence.
  #events(me, a) {
    const { c } = this.#room(me, a.conversation);
    const rows =
      a.before !== null
        ? this.#eventRows('e.conversation = ? AND e.seq < ? ORDER BY e.seq DESC LIMIT ?', c.n, a.before, a.limit + 1)
        : this.#eventRows('e.conversation = ? AND e.seq > ? ORDER BY e.seq LIMIT ?', c.n, a.after, a.limit + 1);
    const page = rows.slice(0, a.limit);
    if (a.before !== null) page.reverse();
    const events = this.#eventsOut(c.n, page, a.version);
    return reply(200, { events, head: c.head, floor: c.floor, more: rows.length > a.limit });
  }

  #eventRows(where, ...args) {
    const columns = 'e.seq, e.id, e.kind, e.at, e.root, e.text, e.data, e.redactedAt, e.previews, m.id AS actor';
    return this.#rows(`SELECT ${columns} FROM event e JOIN member m ON m.n = e.actor WHERE ${where}`, ...args);
  }

  // Events as devices get them, with each message's files and reactions as they are now, read for the whole page at
  // once; its link cards are on its own row. version is the reader's wire version.
  #eventsOut(conversation, rows, version) {
    const seqs = rows.filter((row) => row.kind === 'message.posted' && !row.redactedAt).map((row) => row.seq);
    if (!seqs.length) return rows.map((row) => eventOut(row));
    const range = [conversation, Math.min(...seqs), Math.max(...seqs)];
    const files = new Map();
    const attached = 'SELECT * FROM upload WHERE conversation = ? AND seq BETWEEN ? AND ? AND preview = 0 ORDER BY seq, pos';
    for (const row of this.#rows(attached, ...range)) {
      if (!files.has(row.seq)) files.set(row.seq, []);
      files.get(row.seq).push(fileOut(row));
    }
    // Who reacted, in the order they did; each emoji's group in the order of its first reaction.
    const reactions = new Map();
    const reacted = this.#rows(
      'SELECT r.seq, r.emoji, m.id AS actor FROM reaction r JOIN member m ON m.n = r.member WHERE r.conversation = ? AND r.seq BETWEEN ? AND ? ORDER BY r.seq, r.ord',
      ...range
    );
    for (const row of reacted) {
      if (!reactions.has(row.seq)) reactions.set(row.seq, new Map());
      const groups = reactions.get(row.seq);
      if (!groups.has(row.emoji)) groups.set(row.emoji, []);
      groups.get(row.emoji).push(row.actor);
    }
    return rows.map((row) => {
      const groups = reactions.get(row.seq);
      const out = eventOut(row, files.get(row.seq) ?? [], groups ? [...groups].map(([emoji, actors]) => ({ emoji, actors })) : []);
      return version < 2 ? namedFiles(out) : out;
    });
  }

  // ---- The feed ----

  // What changed for the caller since a cursor: rooms whose state moved, with badges, and rooms lost. Latest revisions
  // per room, grant and eviction are paged in revision order, so an early page end leaves the rest ahead of its cursor.
  // A cursor holds at (the scan) and base (where the last finished pass got, or this pass began); redactions are
  // listed from base so none passed while paging is missed, and base is what the feed must still remember.
  async #changes(me, a) {
    const cursor = a.after ? await this.#open(a.after) : null;
    // Opening the cursor waited, and the caller may have been removed meanwhile.
    me = this.#member(me.id);
    if (!me) throw NO_WORKSPACE();
    const ws = this.#ws();
    const RESET = () => new Refusal(410, 'reset_required', 'This device has to load the workspace again.', { scope: 'workspace' });
    if (a.after) {
      if (!cursor || cursor.member !== me.id || cursor.generation !== ws.generation) throw RESET();
      if (cursor.at > ws.rev || cursor.base > ws.rev) {
        throw new Refusal(409, 'history_regressed', 'This workspace is behind what this device has seen.', { scope: 'workspace' });
      }
      if (cursor.base < ws.feedFloor) throw RESET();
    }
    const after = cursor ? cursor.at : 0;
    const base = cursor ? cursor.base : ws.rev;
    const rows = this.#rows(
      `SELECT 0 AS gone, c.id AS id, MAX(c.rev, g.rev) AS rev FROM grants g JOIN conversation c ON c.n = g.conversation
       WHERE g.member = ? AND MAX(c.rev, g.rev) > ?
       UNION ALL
       SELECT 1, conversation, rev FROM evicted WHERE member = ? AND rev > ?
       ORDER BY rev LIMIT ?`,
      me.n, after, me.n, after, a.limit + 1
    );
    const more = rows.length > a.limit;
    const page = rows.slice(0, a.limit);
    const full = FULL.has(me.role);
    const body = {
      changes: page.filter((row) => !row.gone).map((row) => this.#roomOut(me, row.id, cursor ? base : null)),
      evictions: page.filter((row) => row.gone).map((row) => row.id),
      inlineEvents: [],
      // Whether to load the members, the channel directory and the caller's blocks again. A guest has no directory, and
      // hears of members only when someone they share a room with changed, came or went.
      directory: {
        members: !cursor || (full ? ws.membersRev > base : this.#peersChanged(me, base)),
        channels: full && (!cursor || ws.channelsRev > base),
        blocks: !cursor || me.blocksRev > base
      },
      more
    };
    const active = a.active ? this.#conversation(a.active) : null;
    if (active && this.#grant(me, active)) {
      const from = a.roomAfter ?? Math.max(active.head - INLINE_EVENTS, 0);
      const inline = this.#eventRows('e.conversation = ? AND e.seq > ? ORDER BY e.seq LIMIT ?', active.n, from, INLINE_EVENTS);
      body.inlineEvents = this.#eventsOut(active.n, inline, a.version);
    }
    body.next = more
      ? await this.#cursor(me, ws.generation, page[page.length - 1].rev, base)
      : await this.#cursor(me, ws.generation, ws.rev, ws.rev);
    return reply(200, body);
  }

  // Whether the people a guest sees changed since a revision: someone came into or left one of their rooms or changed
  // name or role, the guest lost a room, or the guest's own name or role changed on another device.
  #peersChanged(me, since) {
    return this.#any(
      `SELECT 1 FROM grants g JOIN conversation c ON c.n = g.conversation WHERE g.member = ? AND c.roster > ?
       UNION ALL
       SELECT 1 FROM member m WHERE m.rev > ? AND (m.n = ? OR m.n IN (${PEERS}))
       UNION ALL
       SELECT 1 FROM evicted WHERE member = ? AND rev > ?
       LIMIT 1`,
      me.n, since, since, me.n, me.n, me.n, since
    );
  }

  // One room as the feed shows it. after: the cursor's base, or null on a first page, whose history already omits what
  // was removed. A DM names its people, starter and close reason instead of a name. An agent's row has lastTrigger,
  // kept when its reply is removed, so a runner that lost its state finds its place.
  #roomOut(me, id, after) {
    const c = this.#conversation(id);
    const grant = this.#grant(me, c);
    const unread = this.#count(
      `SELECT COUNT(*) AS n FROM (SELECT 1 FROM event WHERE conversation = ? AND seq > ? AND kind = 'message.posted'
       AND actor != ? AND redactedAt IS NULL LIMIT ?)`,
      c.n, grant.readSeq, me.n, BADGE_CAP
    );
    const mentions = this.#count(
      'SELECT COUNT(*) AS n FROM (SELECT 1 FROM mention WHERE member = ? AND conversation = ? AND seq > ? LIMIT ?)',
      me.n, c.n, grant.readSeq, BADGE_CAP
    );
    const removals = 'SELECT id FROM removal WHERE conversation = ? AND rev > ? ORDER BY rev LIMIT ?';
    const removed = after === null ? [] : this.#rows(removals, c.n, after, REMOVED_IDS + 1);
    const held = this.#held(c.n);
    const last = this.#row('SELECT at FROM event WHERE conversation = ? AND seq = ?', c.n, c.last);
    const dm = c.kind === 'dm';
    const agent = me.kind === 'agent';
    let people = {};
    if (dm) {
      // Member rows outlive a membership, so someone who left or was deleted is still named.
      const ns = c.dmSet.split(',').map(Number);
      const rows = this.#rows(`SELECT n, id FROM member WHERE n IN (${marks(ns)}) ORDER BY n`, ...ns);
      const participants = rows.map((row) => row.id);
      people = { participants, startedBy: this.#idOf(c.createdBy), closedReason: c.closedWhy ?? null };
    }
    const replies = 'SELECT triggerSeq FROM agent_reply WHERE agent = ? AND conversation = ? ORDER BY seq DESC LIMIT 1';
    const newest = agent && this.#row(replies, me.n, c.n);
    return {
      conversation: c.id,
      kind: c.kind,
      name: dm ? null : c.name,
      visibility: c.visibility,
      archived: c.archivedAt !== null,
      ...people,
      grant: grant.id,
      role: grant.role,
      members: held.people,
      agents: held.agents,
      head: c.head,
      floor: c.floor,
      lastAt: last ? last.at : null,
      read: grant.readSeq,
      readMark: grant.readMark,
      unread,
      mentions,
      removed: removed.slice(0, REMOVED_IDS).map((row) => eventId(row.id)),
      removedMore: removed.length > REMOVED_IDS,
      ...(agent ? { lastTrigger: newest ? newest.triggerSeq : null } : {})
    };
  }

  // A socket ticket: 30 seconds, one use, for the session that asked. The Worker signs it (workspaces.js).
  #ticket(me, session) {
    const ticket = { nonce: toBase64url(randomBytes(16)), expiresAt: Date.now() + TICKET_TIME };
    this.#insert('ticket', { nonce: ticket.nonce, member: me.n, session, expiresAt: ticket.expiresAt });
    return { status: 200, body: null, ticket };
  }

  // ---- Retention ----

  // Removes events older than the cutoff, a batch at a time, raising each conversation's floor to match, and collects
  // archived conversations with nothing left. Returns whether more is due.
  #expire(cutoff, now) {
    const batch = this.#rows(
      `SELECT conversation, MAX(seq) AS upto, SUM(size) AS bytes FROM (
         SELECT conversation, seq, size FROM event WHERE at < ? ORDER BY at LIMIT ?
       ) GROUP BY conversation`,
      cutoff, SWEEP_BATCH
    );
    let count = 0;
    for (const { conversation, upto } of batch) {
      const range = [conversation, upto];
      const counted = 'SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM event WHERE conversation = ? AND seq <= ?';
      const freed = this.#one(counted, ...range);
      // With retention shorter than a retry may take, a message can go while its operation id is in use: its receipt
      // stays, so the retry gets the first answer instead of posting again.
      this.sql.exec(
        `INSERT OR IGNORE INTO receipt (actor, op, conversation, seq, id, opHash, at)
         SELECT actor, op, conversation, seq, id, opHash, at FROM event
         WHERE conversation = ? AND seq <= ? AND op IS NOT NULL AND at > ?`,
        ...range, now - RECEIPT_TIME
      );
      this.sql.exec('DELETE FROM event WHERE conversation = ? AND seq <= ?', ...range);
      this.sql.exec('DELETE FROM mention WHERE conversation = ? AND seq <= ?', ...range);
      // A trigger that is gone can't be answered again, so its replies' slots go too.
      this.sql.exec('DELETE FROM agent_reply WHERE conversation = ? AND triggerSeq <= ?', ...range);
      this.#dropRich('conversation = ? AND seq <= ?', ...range);
      this.sql.exec('UPDATE workspace SET bytes = MAX(0, bytes - ?) WHERE id = 1', freed.bytes);
      this.sql.exec('UPDATE conversation SET floor = ?, rev = ? WHERE n = ?', upto + 1, this.#rev(), conversation);
      this.#wakeRoom({ n: conversation });
      count += freed.n;
    }
    const emptied = this.#rows('SELECT * FROM conversation WHERE archivedAt IS NOT NULL AND floor > head');
    for (const c of emptied) this.#dropConversation(c, now);
    return count >= SWEEP_BATCH;
  }

  // Forgets evictions and redactions older than the feed keeps them; a cursor from before the newest one forgotten can
  // no longer be answered exactly, so it starts over.
  #trimFeed(cutoff) {
    const forgotten = 'SELECT rev FROM removal WHERE at <= ? UNION ALL SELECT rev FROM evicted WHERE at <= ?';
    const oldest = this.#one(`SELECT MAX(rev) AS rev FROM (${forgotten})`, cutoff, cutoff).rev;
    if (oldest === null) return;
    this.sql.exec('DELETE FROM removal WHERE at <= ?', cutoff);
    this.sql.exec('DELETE FROM evicted WHERE at <= ?', cutoff);
    this.sql.exec('UPDATE workspace SET feedFloor = MAX(feedFloor, ?) WHERE id = 1', oldest);
  }
}

// An invitation as an owner or admin sees it: channels the viewer may know of, channelCount how many it leads into.
function inviteOut(row, channels, channelCount) {
  const { id, role, createdAt, expiresAt } = row;
  return { id, role, channels, channelCount, issuer: row.issuerId, createdAt, expiresAt };
}

function channelRow(row) {
  const { id, name, visibility, members } = row;
  const role = row.grantRole;
  return { id, name, visibility, archived: row.archivedAt !== null, joined: role !== null, role, members };
}

// An event as devices get it: a message with its files in order, link cards and reactions ([] when none), plus the
// trigger, depth and origin of an agent's reply. A redacted one keeps only its place, author and time.
function eventOut(row, attachments = [], reactions = []) {
  const out = { seq: row.seq, id: eventId(row.id), kind: row.kind, actor: row.actor, at: row.at };
  if (row.kind !== 'message.posted') return { ...out, ...(row.data ? JSON.parse(row.data) : {}) };
  if (row.root) out.root = eventId(row.root);
  if (row.redactedAt) return { ...out, redacted: true };
  const data = row.data ? JSON.parse(row.data) : null;
  const reply =
    data && !Array.isArray(data) ? { trigger: data.trigger, depth: data.depth, ...(data.origin ? { origin: data.origin } : {}) } : {};
  const previews = row.previews ? JSON.parse(row.previews) : [];
  const mentions = Array.isArray(data) ? data : (data?.mentions ?? []);
  return { ...out, text: row.text, mentions, attachments, previews, reactions, ...reply };
}

// A message of files without text, for a wire version 1 reader, which takes no message without text: its text becomes
// a paperclip and the files' names. What is stored doesn't change.
function namedFiles(event) {
  if (event.kind !== 'message.posted' || event.redacted || event.text !== '' || !event.attachments.length) return event;
  // Ten names of at most 255 characters stay under 10.3 KB, well within the 16,384-byte text limit, so nothing is cut.
  const text = `📎 ${event.attachments.map((file) => file.name).join(', ')}`;
  return { ...event, text, mentions: [] };
}
