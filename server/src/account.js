// One Durable Object per account, with its own SQLite database: the account row, its sessions and its records. The
// Worker has checked every input; this object checks secrets, keeps sequence numbers and counters, and decides what is
// stored. Methods are called over RPC and return { status, body } for the Worker to send. They first await every hash
// they need, then read and write in one synchronous stretch, so no other call slips in between a check and its write.

import { DurableObject } from 'cloudflare:workers';
import { blob, randomBytes, sameBytes, sha256, toBase64url, utf8 } from './bytes.js';
import { postable, pushOrigins, pushSwitch, sendWake } from './webpush.js';
import { EXPIRE_MIN_DAYS, expiryDays, registryObject, workspaceObject } from './config.js';

// Ten failed attempts within 15 minutes lock for 15 minutes (PROTOCOL.md, login): the account's sign-ins and recovery
// on a server without the registry (lock.js keeps that lock otherwise), and each session's password checks on its own.
const MAX_FAILURES = 10;
const FAILURE_WINDOW = 15 * 60 * 1000;
const LOCK_TIME = 15 * 60 * 1000;
// A device's last-seen time only needs to be roughly right, and writing it on every call would double the writes.
const SEEN_INTERVAL = 60 * 60 * 1000;
// Past this many sessions the one seen longest ago goes, so signing in again and again can't grow the list forever.
const MAX_SESSIONS = 100;
// A pull stops early at this much data and says there is more, so one page stays a size a phone can take.
const PAGE_BYTES = 4 * 1024 * 1024;
// An account can change its booking page's handle at most this often (PROTOCOL.md, Handles and meeting types).
export const HANDLE_CHANGES = 3;
export const HANDLE_WINDOW = 30 * 24 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const CLEANUP_RETRY = 60 * 1000;
const CLEANUP_RETRY_MAX = 60 * 60 * 1000;
// A workspace reference this young may belong to a join that hasn't committed yet, so listing doesn't drop it.
const REFERENCE_GRACE = 5 * 60 * 1000;

// A session's push endpoint for team chat's wakes (webpush.js; WORKSPACES.md, Push wakes): the address its push
// service gave the phone, the phone's public key and auth secret, when it was registered, and since when every wake to
// it has failed. They go with the session, so signing out, being signed out from another device and every other end of
// a session on the server take them along.
const SESSION_WAKE = ['wakeEndpoint TEXT', 'wakeKey BLOB', 'wakeAuth BLOB', 'wakeAt INTEGER', 'wakeFailedSince INTEGER'];
// What clears a session's push registration.
const CLEAR_WAKE = 'wakeEndpoint = NULL, wakeKey = NULL, wakeAuth = NULL, wakeAt = NULL, wakeFailedSince = NULL';
// Sessions of one account that may have a push endpoint at once. Registering one more clears the oldest.
const WAKE_ENDPOINTS = 10;
// A session gets one wake at once, then at most one more per window: activity in the window after a wake sends a
// single wake when it ends. Tests shorten it on the object (pushWindow).
const PUSH_WINDOW = 15 * 1000;
// An endpoint whose wakes have all failed for this long goes, as after a phone signed out without a connection and let
// go of its push registration, which some push services answer with an error that isn't 404 or 410.
const WAKE_FAILING = 7 * 24 * 60 * 60 * 1000;
// What one session may register: a burst of this many, then one more a minute (PUT /v1/push-endpoint). Tests that
// try many addresses raise the burst on the object (wakePutBurst).
const WAKE_PUTS = 6;
const WAKE_PUT_EVERY = 60 * 1000;

// A session's own count of wrong passwords and its lock.
const SESSION_LOCK = ['failures', 'failedAt', 'lockedUntil'].map((name) => `${name} INTEGER NOT NULL DEFAULT 0`);

// The booking page's handle, for accounts that ever had one. changes is a JSON list of when it was changed.
const BOOKING_TABLE = `
  CREATE TABLE IF NOT EXISTS booking (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    handle TEXT,
    changes TEXT NOT NULL DEFAULT '[]'
  );
`;

// Made on first use of a workspace (WORKSPACES.md, Accounts and external workspaces). incarnation: a random id for this
// lifetime of the account, so one made again at the same address is nobody in its workspaces. workspaces: those it is
// or was in, which hear when it is deleted; version goes up per reference, so giving one back never takes a newer one,
// and former marks one it left, which still hears of a deletion.
const WORKSPACE_TABLES = `
  CREATE TABLE IF NOT EXISTS identity (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    incarnation TEXT NOT NULL,
    class TEXT NOT NULL,
    versions INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    created INTEGER NOT NULL DEFAULT 0,
    former INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL,
    addedAt INTEGER NOT NULL
  );
`;
// What is left of a deleted account: the workspaces still to hear its incarnation is gone, and nothing else. Kept per
// incarnation, as an address can be deleted, made again and deleted again before a workspace answers.
const CLEANUP_TABLE = `
  CREATE TABLE IF NOT EXISTS cleanup (
    workspace TEXT NOT NULL,
    incarnation TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (workspace, incarnation)
  );
`;
// The check for use of an account made while EXPIRE_UNUSED_DAYS was set (expireUnused), due at.
const EXPIRY_TABLE = 'CREATE TABLE IF NOT EXISTS expiry (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL)';
// What is left of an account the check deleted until its place under MAX_ACCOUNTS is back (#finishExpiry).
const EXPIRED_TABLE =
  'CREATE TABLE IF NOT EXISTS expired (id INTEGER PRIMARY KEY CHECK (id = 1), key TEXT NOT NULL, released INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)';
// Every table a living account can have. Deleting an account that was in workspaces drops these and keeps cleanup.
const LIVE_TABLES = ['account', 'sessions', 'records', 'meta', 'booking', 'identity', 'workspaces', 'expiry'];

const SCHEMA = `
  CREATE TABLE account (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    kdf TEXT NOT NULL,
    salt BLOB NOT NULL,
    authVerifier BLOB NOT NULL,
    wrappedKey BLOB NOT NULL,
    recoveryVerifier BLOB NOT NULL,
    recoveryWrappedKey BLOB NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    failedAt INTEGER NOT NULL DEFAULT 0,
    lockedUntil INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    tokenHash BLOB NOT NULL,
    name TEXT NOT NULL,
    platform TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    lastSeenAt INTEGER NOT NULL,
    ${SESSION_LOCK.join(',\n    ')},
    ${SESSION_WAKE.join(',\n    ')}
  );
  CREATE TABLE records (
    id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    data BLOB,
    size INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL
  );
  CREATE INDEX records_seq ON records (seq);
  CREATE TABLE meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    seq INTEGER NOT NULL,
    records INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    tombstones INTEGER NOT NULL DEFAULT 0
  );
  ${BOOKING_TABLE}
`;

const INSERT_ACCOUNT = `INSERT INTO account (id, email, createdAt, kdf, salt, authVerifier, wrappedKey, recoveryVerifier, recoveryWrappedKey)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`;
const SET_PASSWORD = 'UPDATE account SET kdf = ?, salt = ?, authVerifier = ?, wrappedKey = ? WHERE id = 1';
const SET_HANDLE =
  'INSERT INTO booking (id, handle, changes) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET handle = excluded.handle, changes = excluded.changes';
const LIST_WORKSPACES = 'SELECT id, version, addedAt, former FROM workspaces WHERE former = 0 OR created = 1 ORDER BY addedAt, id';
const UPSERT_WORKSPACE = `INSERT INTO workspaces (id, created, former, version, addedAt) VALUES (?, ?, 0, ?, ?)
         ON CONFLICT (id) DO UPDATE SET created = MAX(created, excluded.created), former = 0,
           version = excluded.version, addedAt = excluded.addedAt`;
const UPSERT_RECORD = `INSERT INTO records (id, seq, data, size, updatedAt) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET seq = excluded.seq, data = excluded.data, size = excluded.size, updatedAt = excluded.updatedAt`;

class QuotaExceeded extends Error {}

function reply(status, body = null, headers) {
  return { status, body, headers };
}

function failure(status, error, message, headers) {
  return reply(status, { error, message }, headers);
}

const UNAUTHORIZED = failure(401, 'unauthorized', 'Sign in again.');
const WRONG_PASSWORD = failure(401, 'unauthorized', 'The email address or password is wrong.');
const WRONG_RECOVERY = failure(401, 'unauthorized', 'The email address or recovery key is wrong.');

// A session made in a browser keeps its token where any script on the site can read it, so it can't reach the records
// or the booking page (PROTOCOL.md, Sessions made in a browser). Its platform is written once, when it is made.
const BROWSER = 'web';
const BROWSER_SESSION = failure(403, 'browser_session', "A session made in a browser can't use this. Use the Rukoo app.");

function locked(until, now) {
  return failure(429, 'locked', 'Too many failed attempts. Try again later.', {
    'retry-after': String(Math.ceil((until - now) / 1000))
  });
}

// The wait after failed tries in a row: a minute, doubling, an hour at most.
function backoff(tries) {
  return Math.min(CLEANUP_RETRY * 2 ** Math.min(tries, 10), CLEANUP_RETRY_MAX);
}

export class Account extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Tables are made at sign-up: objects for addresses without an account must stay empty and leave nothing behind.
    this.present = this.#has('account');
    this.identity = null;
    this.cleaning = false;
    // Push wakes in memory: when each session last got one, the one each still waits to send and the workspaces it is
    // for (wake), and each session's allowance for registering (checkWakeSession).
    this.pushWindow = PUSH_WINDOW;
    this.wakeSent = new Map();
    this.wakeLater = new Map();
    this.wakeWorkspaces = new Map();
    this.wakePuts = new Map();
    this.wakePutBurst = WAKE_PUTS;
    if (this.present) this.migrate();
    this.expiring = this.present && this.#has('expiry');
    // Work for the alarm with no alarm set (the platform gives up on one that keeps failing) would wait forever, so an
    // object that starts with some has an alarm again before it answers anything.
    if (this.#has('cleanup') || this.expiring || this.#has('expired')) ctx.blockConcurrencyWhile(() => this.#rearm());
  }

  async #rearm() {
    if ((await this.ctx.storage.getAlarm()) !== null) return;
    if (this.#waiting() || this.#has('expired')) await this.ctx.storage.setAlarm(Date.now() + CLEANUP_RETRY);
    else if (this.expiring) await this.ctx.storage.setAlarm(this.#expiryAt());
  }

  #expiryAt() {
    return this.#row('SELECT at FROM expiry WHERE id = 1')?.at ?? null;
  }

  // Brings an older account up to the current tables. Each step checks whether it is needed, so it can run again.
  migrate() {
    const columns = (table) =>
      new Set(this.sql.exec('SELECT name FROM pragma_table_info(?)', table).toArray().map((c) => c.name));
    if (!columns('meta').has('tombstones')) {
      // The first version didn't count tombstones; count the ones there are.
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('ALTER TABLE meta ADD COLUMN tombstones INTEGER NOT NULL DEFAULT 0');
        this.sql.exec('UPDATE meta SET tombstones = (SELECT COUNT(*) FROM records WHERE data IS NULL) WHERE id = 1');
      });
    }
    if (!columns('sessions').has('lockedUntil')) {
      // Wrong passwords on signed-in calls counted toward the account's lock before; each session starts at none.
      this.ctx.storage.transactionSync(() => {
        for (const column of SESSION_LOCK) this.sql.exec(`ALTER TABLE sessions ADD COLUMN ${column}`);
      });
    }
    const sessionColumns = columns('sessions');
    const missing = SESSION_WAKE.filter((column) => !sessionColumns.has(column.split(' ')[0]));
    if (missing.length) {
      // Push wakes came later; no session had an endpoint before.
      this.ctx.storage.transactionSync(() => {
        for (const column of missing) this.sql.exec(`ALTER TABLE sessions ADD COLUMN ${column}`);
      });
    }
    // Booking pages came later; accounts from before have no handle yet.
    this.sql.exec(BOOKING_TABLE);
  }

  // Whether this object holds an account; Booking asks daily, so a page outlives its account by a day at most.
  async exists() {
    return this.present;
  }

  // Who is asking, for the booking page routes. passwordLock: the 429 while this session's password checks are locked,
  // for DELETE /v1/booking. 401 only for a dead session.
  async bookingAuth(token) {
    return this.#fromApp(token, (session, now) => {
      const row = this.#booking();
      const devices = {};
      for (const d of this.sql.exec('SELECT id, name FROM sessions')) devices[d.id] = d.name;
      return {
        status: 200,
        body: null,
        name: routingName(token),
        handle: row.handle,
        deviceId: session.id,
        changes: recentChanges(row.changes, now).length,
        devices,
        passwordLock: session.lockedUntil > now ? locked(session.lockedUntil, now) : null
      };
    });
  }

  // Sets the account's one handle. Replacing one is a change, and the fourth within 30 days is refused.
  async bookingSetHandle(token, handle) {
    return this.#fromApp(token, (session, now) => {
      // A booking page is use, for good (expireUnused).
      if (handle && this.expiring) this.#endExpiry();
      const row = this.#booking();
      const changes = recentChanges(row.changes, now);
      if (handle === row.handle) return reply(200, { handle, changes: changes.length });
      if (row.handle && handle) {
        if (changes.length >= HANDLE_CHANGES) {
          return failure(409, 'handle_changes', 'This account changed its handle 3 times in the last 30 days.');
        }
        changes.push(now);
      }
      this.sql.exec(SET_HANDLE, handle, JSON.stringify(changes));
      return reply(200, { handle, changes: changes.length });
    });
  }

  // Who a session is, for the workspace routes. 401 for a dead session.
  async principal(token) {
    return this.#signedIn(token, (session) => {
      return { status: 200, body: null, ...this.#identity(), session: session.id, name: routingName(token) };
    });
  }

  // Records that this account may become a member of a workspace, before the workspace makes it one, and answers with
  // the reference's version. It may make max workspaces and be in most at once.
  async addWorkspace(token, id, { created = false, max = 0, most = 0 } = {}) {
    return this.#signedIn(token, (session, now) => {
      // Making or joining a workspace is use, for good.
      if (this.expiring) this.#endExpiry();
      const identity = this.#identity();
      if (created && max > 0 && this.#count('SELECT COUNT(*) AS n FROM workspaces WHERE created = 1') >= max) {
        return failure(403, 'workspace_limit', `One account can make ${max} workspaces on this server.`);
      }
      if (most > 0 && this.#count('SELECT COUNT(*) AS n FROM workspaces WHERE former = 0 AND id != ?', id) >= most) {
        return failure(403, 'workspace_limit', `One account can be in ${most} workspaces on this server.`);
      }
      const version = this.sql.exec('UPDATE identity SET versions = versions + 1 WHERE id = 1 RETURNING versions').one().versions;
      this.sql.exec(UPSERT_WORKSPACE, id, created ? 1 : 0, version, now);
      return { status: 200, body: null, ...identity, ref: version };
    });
  }

  // The workspaces this account is in, and those it made and left (former), which count against making more. stale:
  // old enough to give back when the workspace doesn't know the account.
  async workspaces(token) {
    return this.#signedIn(token, (session, now) => {
      const identity = this.#identity();
      const list = this.#rows(LIST_WORKSPACES).map((row) => ({
        id: row.id,
        version: row.version,
        stale: now - row.addedAt > REFERENCE_GRACE,
        former: row.former === 1
      }));
      return { status: 200, body: null, ...identity, workspaces: list };
    });
  }

  // Gives a reference back when the workspace never made the account a member; called by the Worker. Only this version
  // and incarnation, so a later successful join or an account made again at the address keeps its own.
  async dropWorkspace(incarnation, id, version) {
    if (this.#knownIdentity()?.incarnation !== incarnation) return;
    this.sql.exec('DELETE FROM workspaces WHERE id = ? AND version = ?', id, version);
  }

  // The member left or was removed. The reference stays, so the workspace still hears when the account is deleted.
  async leftWorkspace(incarnation, id, version) {
    if (this.#knownIdentity()?.incarnation !== incarnation) return;
    this.sql.exec('UPDATE workspaces SET former = 1 WHERE id = ? AND version = ?', id, version);
  }

  // ---- Push wakes (webpush.js) ----

  // Before PUT /v1/push-endpoint does any work: 204 for a live session within its allowance, a burst of WAKE_PUTS and
  // then one a minute, else 429 with Retry-After, or 401. setWakeEndpoint checks the session again where it writes.
  async checkWakeSession(token) {
    return this.#signedIn(token, (session, now) => {
      // An allowance that has filled up again says nothing a fresh one wouldn't, so it goes.
      for (const [id, entry] of this.wakePuts) {
        if (id !== session.id && entry.tokens + (now - entry.at) / WAKE_PUT_EVERY >= this.wakePutBurst) this.wakePuts.delete(id);
      }
      const held = this.wakePuts.get(session.id) ?? { tokens: this.wakePutBurst, at: now };
      const tokens = Math.min(this.wakePutBurst, held.tokens + (now - held.at) / WAKE_PUT_EVERY);
      if (tokens < 1) {
        this.wakePuts.set(session.id, { tokens, at: now });
        const wait = Math.ceil(((1 - tokens) * WAKE_PUT_EVERY) / 1000);
        return failure(429, 'rate_limited', 'Too many push registrations. Try again shortly.', { 'retry-after': String(wait) });
      }
      this.wakePuts.set(session.id, { tokens: tokens - 1, at: now });
      return reply(204);
    });
  }

  // PUT /v1/push-endpoint: this session's push endpoint, which the Worker checked. It replaces the session's earlier
  // one. Another session of this account with the same endpoint lets go of it, so a phone that signed in again doesn't
  // get every wake twice, and past WAKE_ENDPOINTS the session that registered longest ago loses its own.
  async setWakeEndpoint(token, { endpoint, p256dh, auth }) {
    return this.#signedIn(token, (session, now) => {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(`UPDATE sessions SET ${CLEAR_WAKE} WHERE wakeEndpoint = ? AND id != ?`, endpoint, session.id);
        this.sql.exec(
          'UPDATE sessions SET wakeEndpoint = ?, wakeKey = ?, wakeAuth = ?, wakeAt = ?, wakeFailedSince = NULL WHERE id = ?',
          endpoint,
          blob(p256dh),
          blob(auth),
          now,
          session.id
        );
        this.sql.exec(
          `UPDATE sessions SET ${CLEAR_WAKE} WHERE id IN (
             SELECT id FROM sessions WHERE wakeEndpoint IS NOT NULL ORDER BY wakeAt DESC, id LIMIT -1 OFFSET ?)`,
          WAKE_ENDPOINTS
        );
      });
      return reply(204);
    });
  }

  // DELETE /v1/push-endpoint: this session gets no more wakes. 204 also when it had none, and while push wakes are off.
  async clearWakeEndpoint(token) {
    return this.#signedIn(token, (session) => {
      this.sql.exec(`UPDATE sessions SET ${CLEAR_WAKE} WHERE id = ?`, session.id);
      return reply(204);
    });
  }

  // A workspace has something for this account that notifies (workspace.js, #post): a wake goes to each of its
  // sessions with a push endpoint, apart from those in live, which have a working socket to that workspace and heard
  // of it there. Returns how many sessions got one at once; a session woken within the last pushWindow gets one when
  // the window ends instead, one for everything that came in it, naming every workspace it came from. The incarnation
  // must be this account's, so an account made again at the same address hears nothing of the old one's workspaces.
  async wake(incarnation, live = [], workspace = null) {
    if (!pushSwitch(this.env) || this.#knownIdentity()?.incarnation !== incarnation) return 0;
    const skip = new Set(live);
    const now = Date.now();
    const sends = [];
    for (const row of this.sql.exec('SELECT id FROM sessions WHERE wakeEndpoint IS NOT NULL').toArray()) {
      if (skip.has(row.id)) continue;
      const since = now - (this.wakeSent.get(row.id) ?? -Infinity);
      if (since >= this.pushWindow && !this.wakeLater.has(row.id)) {
        this.wakeSent.set(row.id, now);
        sends.push(this.#sendWake(row.id, workspace ? [workspace] : []));
        continue;
      }
      const waiting = this.wakeWorkspaces.get(row.id) ?? new Set();
      if (workspace) waiting.add(workspace);
      this.wakeWorkspaces.set(row.id, waiting);
      if (this.wakeLater.has(row.id)) continue;
      // The wake at the end of the window, which waitUntil keeps this object alive for.
      const later = new Promise((resolve) => {
        setTimeout(() => {
          this.wakeLater.delete(row.id);
          const workspaces = [...(this.wakeWorkspaces.get(row.id) ?? [])];
          this.wakeWorkspaces.delete(row.id);
          this.wakeSent.set(row.id, Date.now());
          this.#sendWake(row.id, workspaces)
            .catch((err) => console.error('A push wake failed:', err?.message || err))
            .finally(resolve);
        }, Math.max(0, this.pushWindow - since));
      });
      this.wakeLater.set(row.id, later);
      this.ctx.waitUntil?.(later);
    }
    await Promise.all(sends);
    return sends.length;
  }

  // Sends one wake to a session's endpoint as it is now. The push service's 404 or 410 means the registration is gone,
  // so the endpoint goes too, unless the session registered another meanwhile. Any other failure is logged without the
  // endpoint, and the next wake tries again; an endpoint whose wakes have all failed for WAKE_FAILING goes.
  async #sendWake(id, workspaces) {
    const row = this.#wakeTarget(id);
    if (!row) return;
    if (!postable(row.wakeEndpoint, pushOrigins(this.env))) {
      this.#dropWakeEndpoint(id, row);
      return;
    }
    let status = 0;
    try {
      status = await sendWake(this.env, { endpoint: row.wakeEndpoint, p256dh: row.wakeKey, auth: row.wakeAuth }, workspaces);
    } catch (err) {
      console.error('A push wake could not be sent:', err?.name || 'Error', err?.message || '');
    }
    if (status === 404 || status === 410) return this.#dropWakeEndpoint(id, row);
    if (status >= 200 && status < 300) return this.#wakeWorked(id, row, true);
    if (status) console.error(`A push service answered a wake with ${status}.`);
    this.#wakeWorked(id, row, false);
  }

  // Notes whether a wake to a registration worked. The first failure starts the clock; WAKE_FAILING later, with every
  // wake in between failed too, the registration goes.
  #wakeWorked(id, row, ok) {
    if (!this.present || !this.#has('sessions')) return;
    const same = 'id = ? AND wakeEndpoint = ? AND wakeKey = ? AND wakeAuth = ?';
    const args = [id, row.wakeEndpoint, row.wakeKey, row.wakeAuth];
    if (ok) {
      if (row.wakeFailedSince !== null) this.sql.exec(`UPDATE sessions SET wakeFailedSince = NULL WHERE ${same}`, ...args);
      return;
    }
    const now = Date.now();
    if (row.wakeFailedSince === null) this.sql.exec(`UPDATE sessions SET wakeFailedSince = ? WHERE ${same}`, now, ...args);
    else if (now - row.wakeFailedSince >= WAKE_FAILING) this.#dropWakeEndpoint(id, row);
  }

  // The endpoint, keys and failure clock of a session, or null: none registered, or the session or the account is gone.
  #wakeTarget(id) {
    if (!this.present || !this.#has('sessions')) return null;
    const row = this.sql.exec('SELECT wakeEndpoint, wakeKey, wakeAuth, wakeFailedSince FROM sessions WHERE id = ?', id).toArray()[0];
    return row?.wakeEndpoint ? row : null;
  }

  // Clears a session's registration when it is still the one in row, the same endpoint and keys: one the session made
  // meanwhile stays.
  #dropWakeEndpoint(id, row) {
    if (!this.present || !this.#has('sessions')) return;
    this.sql.exec(
      `UPDATE sessions SET ${CLEAR_WAKE} WHERE id = ? AND wakeEndpoint = ? AND wakeKey = ? AND wakeAuth = ?`,
      id,
      row.wakeEndpoint,
      row.wakeKey,
      row.wakeAuth
    );
  }

  // Forgets what memory holds about sessions that ended: their allowance for registering, when they last got a wake and
  // the workspaces their next wake is for. A wake still waiting for its window finds no session and sends nothing.
  #forgetEndedSessions() {
    const live = new Set(this.present && this.#has('sessions') ? this.sql.exec('SELECT id FROM sessions').toArray().map((r) => r.id) : []);
    for (const map of [this.wakePuts, this.wakeSent, this.wakeWorkspaces]) {
      for (const id of [...map.keys()]) if (!live.has(id)) map.delete(id);
    }
  }

  // Whether a session of this incarnation still exists, for a workspace about to open a socket for it.
  async session(incarnation, id) {
    if (this.#knownIdentity()?.incarnation !== incarnation) return false;
    return this.#rows('SELECT 1 FROM sessions WHERE id = ?', id).length > 0;
  }

  // Works through what deletions left, and checks for use with EXPIRE_UNUSED_DAYS as it is now.
  async alarm() {
    await this.#cleanup();
    await this.#finishExpiry();
    await this.expireUnused(expiryDays(this.env));
  }

  // Deletes this account when it is `days` days old (EXPIRE_MIN_DAYS at least) and was never used; 0 turns the check
  // off. The decision and the deletion are one transaction with nothing awaited before it, so a request that would use
  // the account comes first and keeps it, or finds none. Returns 'deleted', 'kept', 'waiting' or 'none'.
  async expireUnused(days) {
    if (!this.present || !this.#has('expiry')) return 'none';
    const now = Date.now();
    const { createdAt } = this.#account();
    if (!(days > 0)) return this.#endExpiry();
    days = Math.max(days, EXPIRE_MIN_DAYS);
    // An earlier account at this address isn't finished; #cleanup and #finishExpiry set the check's alarm after.
    if (this.#has('cleanup') || this.#has('expired')) return 'waiting';
    const due = createdAt + days * DAY;
    if (now < due) {
      this.sql.exec('UPDATE expiry SET at = ? WHERE id = 1', due);
      await this.ctx.storage.setAlarm(due);
      return 'waiting';
    }
    if (this.#everUsed(createdAt)) return this.#endExpiry();
    // The alarm that finishes the job if this run doesn't, set in the same stretch as the transaction (deleteAccount).
    const armed = this.#arm(now + CLEANUP_RETRY);
    this.ctx.storage.transactionSync(() => {
      for (const table of LIVE_TABLES) this.sql.exec(`DROP TABLE IF EXISTS ${table}`);
      this.sql.exec(EXPIRED_TABLE);
      this.sql.exec('INSERT INTO expired (id, key, released) VALUES (1, ?, 0)', toBase64url(randomBytes(16)));
    });
    this.present = false;
    this.#forgetEndedSessions();
    this.identity = null;
    this.expiring = false;
    await armed;
    await this.#finishExpiry();
    return 'deleted';
  }

  // Gives back an expired account's place, then wipes the rest. The registry releases once per key and this object
  // notes it, so a run that fails halfway never gives it back twice; an unreachable registry is tried again by the
  // alarm, or the place would be lost for good. A newer account or cleanup list here keeps everything but this.
  async #finishExpiry() {
    const row = this.#has('expired') ? this.#row('SELECT * FROM expired WHERE id = 1') : null;
    if (!row) return;
    if (!row.released) {
      try {
        await registryObject(this.env)?.releaseOnce(row.key);
      } catch (err) {
        // A marker from before the column was added gets it now.
        if (!('attempts' in row)) this.sql.exec('ALTER TABLE expired ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0');
        const attempts = (row.attempts ?? 0) + 1;
        this.sql.exec('UPDATE expired SET attempts = ? WHERE id = 1', attempts);
        await this.ctx.storage.setAlarm(Date.now() + backoff(attempts - 1));
        console.error('Giving back the place of an expired account failed; its alarm tries again.', err?.message || err);
        return;
      }
      this.sql.exec('UPDATE expired SET released = 1 WHERE id = 1');
    }
    if (this.present || this.#has('cleanup')) this.sql.exec('DROP TABLE expired');
    else await this.ctx.storage.deleteAll();
  }

  // Any use, ever: each of these stays once it happened (seq, workspace references, the booking row), and a device
  // that signed in or connected after the sign-up day.
  #everUsed(createdAt) {
    if (this.#meta().seq > 0) return true;
    if (this.#has('workspaces') && this.#count('SELECT COUNT(*) AS n FROM workspaces') > 0) return true;
    if (this.#count('SELECT COUNT(*) AS n FROM booking') > 0) return true;
    const seen = this.sql.exec('SELECT MAX(MAX(createdAt, lastSeenAt)) AS t FROM sessions').one().t;
    return seen !== null && seen > createdAt + DAY;
  }

  // A sign-in, or a device that connects, after the sign-up day: the account is used, and its check goes.
  #markUsed(now) {
    if (this.expiring && now - this.#account().createdAt > DAY) this.#endExpiry();
  }

  // The account keeps going for good: its check for use goes. Answers 'kept', for expireUnused.
  #endExpiry() {
    this.sql.exec('DROP TABLE IF EXISTS expiry');
    this.expiring = false;
    return 'kept';
  }

  async prelogin() {
    if (!this.present) return reply(200, null);
    const { kdf, salt } = this.#account();
    return reply(200, { kdf: JSON.parse(kdf), salt: base64(salt) });
  }

  // expireDays: EXPIRE_UNUSED_DAYS, which arms the check for use that many days from now; 0 arms none.
  async signup(name, input, limits, { expireDays = 0 } = {}) {
    const authVerifier = await sha256(input.authKey);
    const recoveryVerifier = await sha256(input.recoveryAuth);
    const { token, tokenHash } = await newToken(name);
    if (this.present) return failure(409, 'exists', 'This address already has an account.');
    const now = Date.now();
    const expireAt = expireDays > 0 ? now + expireDays * DAY : null;
    // Set in the same stretch as the account's rows (deleteAccount). An unfinished earlier account keeps its alarm.
    const armed = expireAt !== null && !this.#has('cleanup') && !this.#has('expired') ? this.#arm(expireAt) : null;
    let sessionId;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(SCHEMA);
      const keys = [input.salt, authVerifier, input.wrappedKey, recoveryVerifier, input.recoveryWrappedKey].map(blob);
      this.sql.exec(INSERT_ACCOUNT, input.email, now, JSON.stringify(input.kdf), ...keys);
      this.sql.exec('INSERT INTO meta (id, seq, records, bytes, tombstones) VALUES (1, 0, 0, 0, 0)');
      sessionId = this.#addSession(tokenHash, input.device, now);
      if (expireAt !== null) {
        this.sql.exec(EXPIRY_TABLE);
        this.sql.exec('INSERT INTO expiry (id, at) VALUES (1, ?)', expireAt);
      }
    });
    this.present = true;
    this.expiring = expireAt !== null;
    // An alarm that couldn't be set leaves the row, and the constructor sets it the next time the object starts.
    if (armed) await armed.catch((err) => console.error('Setting the check for an unused account failed:', err?.message || err));
    return reply(201, { token, account: this.#info(sessionId, limits) });
  }

  // unlocked: the Worker keeps the address's lock (lock.js) or checked an emailed code (codes.js), so this object's own
  // lock and count, used only without the registry, stay as they are.
  async login(name, input, limits, { unlocked = false } = {}) {
    const hash = await sha256(input.authKey);
    const { token, tokenHash } = await newToken(name);
    const now = Date.now();
    const refused = this.#verify('authVerifier', hash, now, unlocked, WRONG_PASSWORD);
    if (refused) return refused;
    this.#markUsed(now);
    const sessionId = this.ctx.storage.transactionSync(() => this.#addSession(tokenHash, input.device, now));
    return reply(200, { token, wrappedKey: base64(this.#account().wrappedKey), account: this.#info(sessionId, limits) });
  }

  async logout(token) {
    return this.#signedIn(token, (session) => {
      this.sql.exec('DELETE FROM sessions WHERE id = ?', session.id);
      this.#forgetEndedSessions();
      return reply(204);
    });
  }

  async account(token, limits) {
    return this.#signedIn(token, (session) => reply(200, this.#info(session.id, limits)));
  }

  async revoke(token, deviceId) {
    return this.#signedIn(token, () => {
      const { rowsWritten } = this.sql.exec('DELETE FROM sessions WHERE id = ?', deviceId);
      this.#forgetEndedSessions();
      return rowsWritten > 0 ? reply(204) : failure(404, 'not_found', 'There is no device with this id.');
    });
  }

  async changePassword(token, input) {
    const hash = await sha256(input.authKey);
    const newVerifier = await sha256(input.newAuthKey);
    return this.#withPassword(token, hash, (session) => {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(SET_PASSWORD, JSON.stringify(input.kdf), blob(input.salt), blob(newVerifier), blob(input.wrappedKey));
        this.sql.exec('DELETE FROM sessions WHERE id != ?', session.id);
        this.#forgetEndedSessions();
      });
      return reply(204);
    });
  }

  async replaceRecovery(token, input) {
    const hash = await sha256(input.authKey);
    const recoveryVerifier = await sha256(input.recoveryAuth);
    return this.#withPassword(token, hash, () => {
      const replace = 'UPDATE account SET recoveryVerifier = ?, recoveryWrappedKey = ? WHERE id = 1';
      this.sql.exec(replace, blob(recoveryVerifier), blob(input.recoveryWrappedKey));
      return reply(204);
    });
  }

  // Checks the password and changes nothing but this session's count (PROTOCOL.md, POST /v1/password/check): the same
  // lock as DELETE /v1/account, so the answer holds for the deletion a device asks it before.
  async checkPassword(token, input) {
    const hash = await sha256(input.authKey);
    return this.#withPassword(token, hash, () => reply(204));
  }

  async recoverStart(input, { unlocked = false } = {}) {
    const hash = await sha256(input.recoveryAuth);
    const refused = this.#verify('recoveryVerifier', hash, Date.now(), unlocked, WRONG_RECOVERY);
    if (refused) return refused;
    const { recoveryWrappedKey, kdf } = this.#account();
    return reply(200, { recoveryWrappedKey: base64(recoveryWrappedKey), kdf: JSON.parse(kdf) });
  }

  async recoverFinish(name, input, limits, { unlocked = false } = {}) {
    const hash = await sha256(input.recoveryAuth);
    const authVerifier = await sha256(input.authKey);
    const { token, tokenHash } = await newToken(name);
    const now = Date.now();
    const refused = this.#verify('recoveryVerifier', hash, now, unlocked, WRONG_RECOVERY);
    if (refused) return refused;
    this.#markUsed(now);
    const sessionId = this.ctx.storage.transactionSync(() => {
      this.sql.exec(SET_PASSWORD, JSON.stringify(input.kdf), blob(input.salt), blob(authVerifier), blob(input.wrappedKey));
      this.sql.exec('DELETE FROM sessions');
      this.#forgetEndedSessions();
      return this.#addSession(tokenHash, input.device, now);
    });
    return reply(200, { token, account: this.#info(sessionId, limits) });
  }

  async deleteAccount(token, input) {
    const hash = await sha256(input.authKey);
    // Gone from the moment the password checks out, before anything is awaited: a second delete finds no account (401),
    // so the Worker gives the place under MAX_ACCOUNTS back once. The handle goes to the Worker, which wipes the page.
    let armed = null;
    const result = await this.#withPassword(token, hash, (session, now) => {
      const { handle } = this.#booking();
      const references = this.#has('workspaces') ? this.#rows('SELECT id FROM workspaces') : [];
      // An earlier account's workspaces still to tell, or an expired one's place still to give back, wait as well.
      const cleanup = references.length > 0 || this.#waiting() || this.#has('expired');
      if (cleanup) {
        // Each workspace still has to hear the incarnation is gone. The account goes in one transaction with the list,
        // and the alarm is set in the same stretch with nothing awaited, which the platform stores as one write. Its
        // documentation doesn't name alarms there, so the constructor is the second safeguard.
        armed = this.#arm(now + CLEANUP_RETRY);
        const incarnation = this.#knownIdentity()?.incarnation;
        const insert = 'INSERT OR IGNORE INTO cleanup (workspace, incarnation, createdAt) VALUES (?, ?, ?)';
        this.ctx.storage.transactionSync(() => {
          for (const table of LIVE_TABLES) this.sql.exec(`DROP TABLE IF EXISTS ${table}`);
          this.sql.exec(CLEANUP_TABLE);
          for (const { id } of references) this.sql.exec(insert, id, incarnation, now);
        });
      }
      this.present = false;
      this.#forgetEndedSessions();
      this.identity = null;
      this.expiring = false;
      return { ...reply(204), handle, cleanup };
    });
    if (result.status !== 204) return result;
    if (result.cleanup) {
      // Told right away without the answer waiting; a workspace that doesn't answer now hears it from the alarm.
      await armed;
      this.ctx.waitUntil(
        this.#cleanup().catch((err) => console.error('Telling workspaces about a deleted account failed:', err?.stack || err))
      );
      return result;
    }
    try {
      // The whole SQLite database goes, so the object is as empty as one that never had an account.
      await this.ctx.storage.deleteAll();
    } catch (err) {
      this.present = this.#has('account');
      throw err;
    }
    return result;
  }

  // Tells each workspace on the list that an incarnation is gone, then wipes what is left unless the address has a new
  // account. Failures other than a workspace's are thrown, so the platform runs the alarm again.
  async #cleanup() {
    // One run at a time: the alarm can come due while a deletion's run still waits for a workspace.
    if (this.cleaning || !this.#has('cleanup')) return;
    this.cleaning = true;
    try {
      const now = Date.now();
      for (const row of this.#rows('SELECT workspace, incarnation, createdAt FROM cleanup')) {
        const key = [row.workspace, row.incarnation];
        try {
          await workspaceObject(this.env, row.workspace).retire(row.incarnation);
          this.sql.exec('DELETE FROM cleanup WHERE workspace = ? AND incarnation = ?', ...key);
        } catch (err) {
          this.sql.exec('UPDATE cleanup SET attempts = attempts + 1 WHERE workspace = ? AND incarnation = ?', ...key);
          const late = now - row.createdAt > DAY ? ' It has been waiting for more than a day.' : '';
          console.error(`A workspace has not heard that a deleted account is gone.${late}`, err?.message || err);
        }
      }
      // A deletion meanwhile may have added to the list, so it is read again.
      const left = this.sql.exec('SELECT COUNT(*) AS n, MIN(attempts) AS attempts FROM cleanup').one();
      if (left.n > 0) {
        await this.ctx.storage.setAlarm(Date.now() + backoff(left.attempts));
        return;
      }
      // A new account's check for use waited for this list; an expired account's place keeps the alarm going.
      const expired = this.#has('expired');
      if (expired) await this.ctx.storage.setAlarm(Date.now() + 1000);
      else if (this.present && this.expiring) await this.ctx.storage.setAlarm(Math.max(this.#expiryAt(), Date.now() + 1000));
      else await this.ctx.storage.deleteAlarm();
      if (this.present || expired) this.sql.exec('DROP TABLE cleanup');
      else await this.ctx.storage.deleteAll();
    } finally {
      this.cleaning = false;
    }
  }

  async pull(token, since, limit) {
    return this.#fromApp(token, () => {
      const rows = this.#rows('SELECT id, seq, data FROM records WHERE seq > ? ORDER BY seq LIMIT ?', since, limit + 1);
      const records = [];
      let bytes = 0;
      for (const row of rows.slice(0, limit)) {
        const size = row.data?.byteLength ?? 0;
        if (records.length > 0 && bytes + size > PAGE_BYTES) break;
        bytes += size;
        records.push({ id: row.id, seq: row.seq, data: row.data === null ? null : base64(row.data) });
      }
      return reply(200, { records, seq: this.#meta().seq, more: records.length < rows.length });
    });
  }

  async push(token, items, limits) {
    return this.#fromApp(token, (session, now) => {
      try {
        return reply(200, this.ctx.storage.transactionSync(() => this.#store(items, limits, now)));
      } catch (err) {
        if (err instanceof QuotaExceeded) return failure(413, 'quota', 'This account is full.');
        throw err;
      }
    });
  }

  // Writes a push in one transaction, counters included, which keeps them exact. A delete keeps the row without data
  // and with a new seq, so devices learn of it; deleting what is deleted or was never stored leaves no row.
  #store(items, limits, now) {
    const start = this.#meta();
    let { seq, records, bytes, tombstones } = start;
    const results = [];
    for (const item of items) {
      const old = this.#row('SELECT seq, size, data IS NOT NULL AS live FROM records WHERE id = ?', item.id);
      if (item.ifAbsent && old?.live) {
        results.push({ id: item.id, seq: old.seq, stored: false });
        continue;
      }
      if (!item.data && !old?.live) {
        results.push({ id: item.id, seq: old ? old.seq : seq, stored: true });
        continue;
      }
      seq += 1;
      const size = item.data ? item.data.byteLength : 0;
      records += (item.data ? 1 : 0) - (old?.live ? 1 : 0);
      bytes += size - (old?.live ? old.size : 0);
      tombstones += (item.data ? 0 : 1) - (old && !old.live ? 1 : 0);
      this.sql.exec(UPSERT_RECORD, item.id, seq, item.data ? blob(item.data) : null, size, now);
      results.push({ id: item.id, seq, stored: true });
    }
    // Only a push that adds to an account over its limit is refused, so one already over can still shrink. Tombstones
    // are limited to as many as records, or an account could grow them forever.
    const grows = (after, before, limit) => after > limit && after > before;
    if (
      grows(records, start.records, limits.records) ||
      grows(bytes, start.bytes, limits.bytes) ||
      grows(tombstones, start.tombstones, limits.records)
    ) {
      throw new QuotaExceeded();
    }
    const counters = 'UPDATE meta SET seq = ?, records = ?, bytes = ?, tombstones = ? WHERE id = 1';
    this.sql.exec(counters, seq, records, bytes, tombstones);
    return { results, seq };
  }

  // Runs fn with the token's session, or answers 401. Every hash is compared, so the time says nothing about tokens.
  async #signedIn(token, fn) {
    const hash = await sha256(utf8(token));
    if (!this.present) return UNAUTHORIZED;
    let session = null;
    for (const row of this.sql.exec('SELECT id, tokenHash, platform, lastSeenAt, failures, failedAt, lockedUntil FROM sessions')) {
      if (sameBytes(new Uint8Array(row.tokenHash), hash)) session = row;
    }
    if (!session) return UNAUTHORIZED;
    const now = Date.now();
    if (now - session.lastSeenAt >= SEEN_INTERVAL) {
      this.sql.exec('UPDATE sessions SET lastSeenAt = ? WHERE id = ?', now, session.id);
    }
    this.#markUsed(now);
    return fn(session, now);
  }

  // #signedIn for the records and the booking page: a browser's session gets 403 and changes nothing.
  async #fromApp(token, fn) {
    return this.#signedIn(token, (session, now) => (session.platform === BROWSER ? BROWSER_SESSION : fn(session, now)));
  }

  // #signedIn for calls that ask for the password again; a wrong one is 403, apart from an ended session. They count
  // per session, as anyone who knows the address can lock the account: a stolen session gets ten guesses per 15
  // minutes whatever other devices do, and can't delete the booking page while locked (owner.js).
  async #withPassword(token, hash, fn) {
    return this.#signedIn(token, (session, now) => {
      const right = sameBytes(new Uint8Array(this.#account().authVerifier), hash);
      const check = this.#attempt('sessions', session, right, now);
      if (check.result === 'locked') return locked(check.lockedUntil, now);
      if (check.result === 'wrong') return failure(403, 'wrong_password', 'The password is wrong.');
      return fn(session, now);
    });
  }

  // For sign-ins and recovery: checks a hash against a verifier, on the account's lock unless unlocked. Answers the
  // refusal (wrong for a wrong secret) or null.
  #verify(column, hash, now, unlocked, wrong) {
    if (!this.present) return wrong;
    const account = this.#account();
    const right = sameBytes(new Uint8Array(account[column]), hash);
    const check = unlocked ? { result: right ? 'ok' : 'wrong' } : this.#attempt('account', account, right, now);
    if (check.result === 'locked') return locked(check.lockedUntil, now);
    return check.result === 'wrong' ? wrong : null;
  }

  // Counts one attempt on row, the account or a session: { result: 'ok' | 'wrong' | 'locked', lockedUntil }. The
  // attempt that reaches the limit already answers 'locked'.
  #attempt(table, row, right, now) {
    const update = `UPDATE ${table} SET failures = ?, failedAt = ?, lockedUntil = ? WHERE id = ?`;
    const set = (failures, failedAt, lockedUntil) => this.sql.exec(update, failures, failedAt, lockedUntil, row.id);
    if (row.lockedUntil > now) return { result: 'locked', lockedUntil: row.lockedUntil };
    if (right) {
      if (row.failures > 0) set(0, 0, row.lockedUntil);
      return { result: 'ok' };
    }
    const fresh = now - row.failedAt >= FAILURE_WINDOW;
    const failures = fresh ? 1 : row.failures + 1;
    if (failures >= MAX_FAILURES) {
      set(0, 0, now + LOCK_TIME);
      return { result: 'locked', lockedUntil: now + LOCK_TIME };
    }
    set(failures, fresh ? now : row.failedAt, row.lockedUntil);
    return { result: 'wrong' };
  }

  #addSession(tokenHash, device, now) {
    const id = toBase64url(randomBytes(16));
    const count = this.#count('SELECT COUNT(*) AS n FROM sessions');
    if (count >= MAX_SESSIONS) {
      const oldest = 'DELETE FROM sessions WHERE id IN (SELECT id FROM sessions ORDER BY lastSeenAt, createdAt LIMIT ?)';
      this.sql.exec(oldest, count - MAX_SESSIONS + 1);
      this.#forgetEndedSessions();
    }
    const insert = 'INSERT INTO sessions (id, tokenHash, name, platform, createdAt, lastSeenAt) VALUES (?, ?, ?, ?, ?, ?)';
    this.sql.exec(insert, id, blob(tokenHash), device.name, device.platform, now, now);
    return id;
  }

  #account() {
    return this.sql.exec('SELECT * FROM account WHERE id = 1').one();
  }

  #meta() {
    return this.sql.exec('SELECT seq, records, bytes, tombstones FROM meta WHERE id = 1').one();
  }

  #booking() {
    return this.#row('SELECT handle, changes FROM booking WHERE id = 1') ?? { handle: null, changes: '[]' };
  }

  #has(table) {
    return this.#rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", table).length > 0;
  }

  // Whether an earlier account at this address still has workspaces to tell.
  #waiting() {
    return this.#has('cleanup') && this.#count('SELECT COUNT(*) AS n FROM cleanup') > 0;
  }

  #rows(query, ...params) {
    return this.sql.exec(query, ...params).toArray();
  }

  #row(query, ...params) {
    return this.#rows(query, ...params)[0];
  }

  #count(query, ...params) {
    return this.sql.exec(query, ...params).one().n;
  }

  // Sets an alarm in the same stretch as its writes; the caller awaits it later.
  #arm(at) {
    const armed = this.ctx.storage.setAlarm(at);
    armed.catch(() => {});
    return armed;
  }

  // The incarnation and class of an account that has them, without making them.
  #knownIdentity() {
    if (!this.present || !this.#has('identity')) return null;
    return this.#row('SELECT incarnation, class FROM identity WHERE id = 1') ?? null;
  }

  // The incarnation and class, made the first time a workspace route asks and kept in memory until deletion.
  #identity() {
    if (!this.identity) {
      this.sql.exec(WORKSPACE_TABLES);
      const make = "INSERT OR IGNORE INTO identity (id, incarnation, class) VALUES (1, ?, 'full')";
      this.sql.exec(make, toBase64url(randomBytes(16)));
      const row = this.sql.exec('SELECT incarnation, class FROM identity WHERE id = 1').one();
      this.identity = { incarnation: row.incarnation, class: row.class };
    }
    return this.identity;
  }

  // What GET /v1/account, sign-up, sign-in and recovery return. Reading it makes no incarnation.
  #info(currentId, limits) {
    const account = this.#account();
    const meta = this.#meta();
    const sessions = this.#rows('SELECT id, name, platform, createdAt, lastSeenAt FROM sessions ORDER BY createdAt, id');
    const identity = this.#knownIdentity();
    return {
      email: account.email,
      createdAt: account.createdAt,
      class: identity?.class ?? 'full',
      incarnation: identity?.incarnation ?? null,
      kdf: JSON.parse(account.kdf),
      usage: { records: meta.records, bytes: meta.bytes },
      limits,
      devices: sessions.map((d) => ({ ...d, current: d.id === currentId }))
    };
  }
}

// A token names its account, so the Worker routes it without a table of sessions; the random part is the secret.
async function newToken(name) {
  const token = `${name}.${toBase64url(randomBytes(32))}`;
  return { token, tokenHash: await sha256(utf8(token)) };
}

// The routing name, the token's first part, by which the Worker found this object.
function routingName(token) {
  return token.slice(0, token.indexOf('.'));
}

// A BLOB column in base64url.
function base64(buffer) {
  return toBase64url(new Uint8Array(buffer));
}

// The handle changes within the last 30 days.
function recentChanges(json, now) {
  let list;
  try {
    list = JSON.parse(json);
  } catch {
    return [];
  }
  return Array.isArray(list) ? list.filter((t) => Number.isFinite(t) && now - t < HANDLE_WINDOW) : [];
}
