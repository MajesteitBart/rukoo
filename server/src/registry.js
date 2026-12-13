// One object for the whole server, plus 64 that hold only the sign-in lock (config.js, lockObject). It counts accounts
// (MAX_ACCOUNTS bounds what strangers can store) and invite code uses (so one code can't fill that cap), and keeps a
// place per workspace (MAX_WORKSPACES) and the installation id (WORKSPACES.md, Conventions). What it holds about people
// is hashes made with PEPPER, which an alarm deletes when their day or lock is over (codes.js, signups.js, lock.js).

import { DurableObject } from 'cloudflare:workers';
import { fromBase64url, randomBytes, sameBytes, toBase64url } from './bytes.js';
import { workspaceObject } from './config.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// A claim lapses after this, far longer than a request takes, in case its Worker stopped before settling it.
const CLAIM_TIME = 60 * 1000;
// codes, by the hash of the challenge: token, address and code hash the long code, the address and the six digits
// (bound to purpose and challenge). The digits work until codeUntil and for `attempts` misses, the long code until
// `until`; failures counts wrong secrets sent with either. claim holds a code for one request; sent marks one whose
// email Resend took. code_sends: when codes were asked for in the last day, newest last. code_mail: sign-up emails in
// the hour `hour`.
const CODE_TABLES = `
  CREATE TABLE IF NOT EXISTS codes (
    challenge TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    address TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code TEXT NOT NULL,
    codeUntil INTEGER NOT NULL,
    until INTEGER NOT NULL,
    misses INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,
    claim TEXT,
    claimedUntil INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS codes_until ON codes (until);
  CREATE TABLE IF NOT EXISTS code_sends (
    address TEXT NOT NULL,
    purpose TEXT NOT NULL,
    times TEXT NOT NULL,
    until INTEGER NOT NULL,
    PRIMARY KEY (address, purpose)
  );
  CREATE INDEX IF NOT EXISTS code_sends_until ON code_sends (until);
  CREATE TABLE IF NOT EXISTS code_mail (purpose TEXT PRIMARY KEY, hour INTEGER NOT NULL, count INTEGER NOT NULL);
`;

// signup_domains: verified accounts per domain hash on `day`. tallies: server-wide counts in period `slot` ('verified'
// per hour; 'unlock', 'signup mail', 'alert' and 'alert domain' per day). unlock_mail: when counted unlock emails went
// to a mailbox, oldest first, and under "free\n" and an address the free ones. locks: wrong attempts since failedAt,
// attempts still running as [ticket, start], and lockedUntil. released: lifetimes of expired accounts whose place was
// given back, so a retry gives none back twice.
const GUARD_TABLES = `
  CREATE TABLE IF NOT EXISTS signup_domains (domain TEXT PRIMARY KEY, day INTEGER NOT NULL, count INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS tallies (name TEXT PRIMARY KEY, slot INTEGER NOT NULL, count INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS unlock_mail (mailbox TEXT PRIMARY KEY, times TEXT NOT NULL, until INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS unlock_mail_until ON unlock_mail (until);
  CREATE TABLE IF NOT EXISTS locks (
    address TEXT PRIMARY KEY,
    failures INTEGER NOT NULL,
    failedAt INTEGER NOT NULL,
    pending TEXT NOT NULL DEFAULT '[]',
    lockedUntil INTEGER NOT NULL,
    until INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS locks_until ON locks (until);
  CREATE TABLE IF NOT EXISTS released (key TEXT PRIMARY KEY, until INTEGER NOT NULL);
`;
// The tables whose rows go at `until`.
const EXPIRING = ['codes', 'code_sends', 'unlock_mail', 'locks', 'released'];
// An attempt under the lock that hasn't come back after this long never will, so it counts as a wrong one.
const IN_FLIGHT = 60 * 1000;
const RELEASED_FOR = 7 * DAY;
// How long a long code must still work to count as held, and the free unlock emails an address gets a day.
const UNLOCK_MARGIN = HOUR;
const FREE_UNLOCK = 2;
// A workspace place nobody settled is asked about after SETTLE_AFTER. A full server asks RECHECK_BATCH made workspaces
// at a time whether they still exist, each at most once per RECHECK_AFTER.
const SETTLE_AFTER = 5 * 60 * 1000;
const RECHECK_BATCH = 25;
const RECHECK_AFTER = 60 * 60 * 1000;

export class Registry extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    const has = (table, column) => this.sql.exec(`PRAGMA table_info(${table})`).toArray().some((c) => c.name === column);
    this.sql.exec('CREATE TABLE IF NOT EXISTS counts (id INTEGER PRIMARY KEY CHECK (id = 1), accounts INTEGER NOT NULL)');
    this.sql.exec('INSERT OR IGNORE INTO counts (id, accounts) VALUES (1, 0)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, used INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS host (id INTEGER PRIMARY KEY CHECK (id = 1), installation TEXT NOT NULL)');
    // A place per workspace: made once it is known to exist, checked when it was last asked whether it still does.
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS workspace (id TEXT PRIMARY KEY, at INTEGER NOT NULL, made INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0)'
    );
    if (!has('workspace', 'checked')) this.sql.exec('ALTER TABLE workspace ADD COLUMN checked INTEGER NOT NULL DEFAULT 0');
    this.sql.exec(CODE_TABLES);
    this.sql.exec(GUARD_TABLES);
    // Columns that came after their tables: sent (markSent) and pending (lockAttempt).
    if (!has('codes', 'sent')) this.sql.exec('ALTER TABLE codes ADD COLUMN sent INTEGER NOT NULL DEFAULT 0');
    if (!has('locks', 'pending')) this.sql.exec("ALTER TABLE locks ADD COLUMN pending TEXT NOT NULL DEFAULT '[]'");
  }

  #first(query, ...bindings) {
    return this.sql.exec(query, ...bindings).toArray()[0];
  }

  // Resend took the email with this code: its long code is in the owner's mailbox (chargeUnlock).
  async markSent(challenge) {
    this.sql.exec('UPDATE codes SET sent = 1 WHERE challenge = ?', challenge);
  }

  // Keeps a new code: { result: 'ok' }, 'full' (a sign-up code past max) or 'wait' with retryAfter, by codes.js's
  // hashes and limits. A sign-up code for a domain that made its accounts today is kept and counted the same, but only
  // for its 10 minutes and with silent: true, so no email goes and the answers look alike (codes.js, requestCode).
  async issueCode(entry, { ttl, tokenTtl, gap, hourly, daily, max = 0, domain = null }) {
    const now = Date.now();
    this.#purgeCodes(now);
    if (max > 0 && this.count() >= max) return { result: 'full' };
    const row = this.#first('SELECT times FROM code_sends WHERE address = ? AND purpose = ?', entry.sends, entry.purpose);
    const times = sendTimes(row?.times).filter((t) => now - t < DAY);
    const hour = times.filter((t) => now - t < HOUR);
    let wait = 0;
    if (times.length > 0) wait = Math.max(wait, times[times.length - 1] + gap - now);
    if (hour.length >= hourly) wait = Math.max(wait, hour[hour.length - hourly] + HOUR - now);
    if (times.length >= daily) wait = Math.max(wait, times[times.length - daily] + DAY - now);
    if (wait > 0) return { result: 'wait', retryAfter: Math.ceil(wait / 1000) };
    const silent = this.#domainFull(domain, now);
    const until = silent ? now + ttl : now + tokenTtl;
    times.push(now);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        'INSERT INTO codes (challenge, token, address, purpose, code, codeUntil, until) VALUES (?, ?, ?, ?, ?, ?, ?)',
        entry.challenge,
        entry.token,
        entry.address,
        entry.purpose,
        entry.code,
        now + ttl,
        until
      );
      this.sql.exec(
        `INSERT INTO code_sends (address, purpose, times, until) VALUES (?, ?, ?, ?)
         ON CONFLICT (address, purpose) DO UPDATE SET times = excluded.times, until = excluded.until`,
        entry.sends,
        entry.purpose,
        JSON.stringify(times.slice(-daily)),
        now + DAY
      );
    });
    await this.#armCodes(until);
    return silent ? { result: 'ok', silent: true } : { result: 'ok' };
  }

  // Counts an email about to go out against perHour and perDay (UTC, 0 for none) for the whole server:
  // { ok: true, slot } or { ok: false, limit: 'hour' | 'day' }.
  async chargeMail(purpose, perHour, perDay = 0) {
    const now = Date.now();
    const hour = Math.floor(now / HOUR);
    const row = this.#first('SELECT hour, count FROM code_mail WHERE purpose = ?', purpose);
    if (perHour > 0 && row?.hour === hour && row.count >= perHour) return { ok: false, limit: 'hour' };
    const day = this.#charge(`${purpose} mail`, DAY, perDay, now);
    if (day === null) return { ok: false, limit: 'day' };
    this.sql.exec(
      `INSERT INTO code_mail (purpose, hour, count) VALUES (?, ?, 1)
       ON CONFLICT (purpose) DO UPDATE SET
         count = CASE WHEN code_mail.hour = excluded.hour THEN code_mail.count + 1 ELSE 1 END, hour = excluded.hour`,
      purpose,
      hour
    );
    return { ok: true, slot: { hour, day } };
  }

  // Gives back an email chargeMail counted when Resend refused it.
  async refundMail(purpose, { hour, day }) {
    this.sql.exec('UPDATE code_mail SET count = MAX(0, count - 1) WHERE purpose = ? AND hour = ?', purpose, hour);
    this.#refund(`${purpose} mail`, day);
  }

  // Counts an unlock email to a mailbox: { ok: true, at, slot, free }, or { ok: false, reason } after `daily` counted
  // emails to the mailbox ('mailbox') or today's `budget` ('budget'). An email to an address with no long code left
  // (Resend took it, unused, tries left, working UNLOCK_MARGIN more; not this request's id) goes free, FREE_UNLOCK a
  // day. Only the owner can use up a long code, so however a stranger spends the limits, the owner holds or gets one
  // that works; the cap stops someone who reads the mailbox from asking without limit.
  async chargeUnlock(mailbox, { address, id, daily, budget, attempts }) {
    const now = Date.now();
    const times = this.#unlockTimes(mailbox, now);
    const freeKey = `free\n${address}`;
    const freeTimes = this.#unlockTimes(freeKey, now);
    const usable = this.sql
      .exec(
        `SELECT COUNT(*) AS n FROM codes WHERE address = ? AND purpose = 'unlock' AND challenge != ? AND sent = 1
           AND until > ? AND failures < ?`,
        address,
        id,
        now + UNLOCK_MARGIN,
        attempts
      )
      .one().n;
    const free = usable === 0 && freeTimes.length < FREE_UNLOCK;
    let slot = null;
    if (!free) {
      if (times.length >= daily) return { ok: false, reason: 'mailbox' };
      slot = this.#charge('unlock', DAY, budget, now);
      if (slot === null) return { ok: false, reason: 'budget' };
      this.#saveUnlockTimes(mailbox, [...times, now], now);
    } else {
      this.#saveUnlockTimes(freeKey, [...freeTimes, now], now);
    }
    await this.#armCodes(now + DAY);
    return { ok: true, at: now, slot, free };
  }

  // Gives back what chargeUnlock counted when Resend refused the email.
  async refundUnlock(mailbox, { at, slot, free }, address) {
    const key = free ? `free\n${address}` : mailbox;
    const times = this.#unlockTimes(key, Date.now());
    const i = times.lastIndexOf(at);
    if (i >= 0) times.splice(i, 1);
    this.#saveUnlockTimes(key, times, Date.now());
    if (slot !== null) this.#refund('unlock', slot);
  }

  // When counted unlock emails went to a mailbox, or free ones to an address, in the last day, oldest first.
  #unlockTimes(key, now) {
    const row = this.#first('SELECT times FROM unlock_mail WHERE mailbox = ?', key);
    return sendTimes(row?.times).filter((t) => now - t < DAY);
  }

  #saveUnlockTimes(key, times, now) {
    this.sql.exec(
      `INSERT INTO unlock_mail (mailbox, times, until) VALUES (?, ?, ?)
       ON CONFLICT (mailbox) DO UPDATE SET times = excluded.times, until = excluded.until`,
      key,
      JSON.stringify(times),
      now + DAY
    );
  }

  // Counts one in the period that holds now: the slot it counted in, or null when limit (0 for none) is reached.
  #charge(name, period, limit, now) {
    const slot = Math.floor(now / period);
    const row = this.#first('SELECT slot, count FROM tallies WHERE name = ?', name);
    if (limit > 0 && row?.slot === slot && row.count >= limit) return null;
    this.sql.exec(
      `INSERT INTO tallies (name, slot, count) VALUES (?, ?, 1)
       ON CONFLICT (name) DO UPDATE SET
         count = CASE WHEN tallies.slot = excluded.slot THEN tallies.count + 1 ELSE 1 END, slot = excluded.slot`,
      name,
      slot
    );
    return slot;
  }

  #refund(name, slot) {
    this.sql.exec('UPDATE tallies SET count = MAX(0, count - 1) WHERE name = ? AND slot = ?', name, slot);
  }

  #tally(name, period, now) {
    const row = this.#first('SELECT slot, count FROM tallies WHERE name = ?', name);
    return row?.slot === Math.floor(now / period) ? row.count : 0;
  }

  // Whether a domain ({ domain, cap } from signups.js, or null when not counted) made its accounts for today.
  #domainFull(domain, now) {
    if (!domain?.domain || !(domain.cap > 0)) return false;
    const row = this.#first('SELECT day, count FROM signup_domains WHERE domain = ?', domain.domain);
    return row?.day === Math.floor(now / DAY) && row.count >= domain.cap;
  }

  // Counts an account made at a domain on a day and returns the day's count, or gives one back (step -1).
  #countDomain(domain, day, step) {
    if (step > 0) {
      return this.sql
        .exec(
          `INSERT INTO signup_domains (domain, day, count) VALUES (?, ?, 1)
           ON CONFLICT (domain) DO UPDATE SET
             count = CASE WHEN signup_domains.day = excluded.day THEN signup_domains.count + 1 ELSE 1 END, day = excluded.day
           RETURNING count`,
          domain,
          day
        )
        .one().count;
    }
    this.sql.exec('UPDATE signup_domains SET count = MAX(0, count - 1) WHERE domain = ? AND day = ?', domain, day);
    return null;
  }

  // Whether to mail the operator after a sign-up: reason 'signups' (this hour's verified sign-ups reached perHour) or
  // 'accounts' (80% of max), and domain when this sign-up capped its domain. One email of each a day: this claims it,
  // and alertFailed gives it back when Resend refused it.
  async alertDue({ perHour, max, capped = false }) {
    const now = Date.now();
    const day = Math.floor(now / DAY);
    const signups = this.#tally('verified', HOUR, now);
    const accounts = this.count();
    let reason = null;
    if (this.#tally('alert', DAY, now) === 0) {
      if (perHour > 0 && signups >= perHour) reason = 'signups';
      else if (max > 0 && accounts * 5 >= max * 4) reason = 'accounts';
    }
    const domain = capped && this.#tally('alert domain', DAY, now) === 0;
    if (!reason && !domain) return null;
    if (reason) this.#charge('alert', DAY, 0, now);
    if (domain) this.#charge('alert domain', DAY, 0, now);
    return { reason, domain, signups, accounts, day };
  }

  async alertFailed({ reason, domain, day }) {
    if (reason) this.#refund('alert', day);
    if (domain) this.#refund('alert domain', day);
  }

  // Lets an attempt in before its secret is compared ({ result: 'ok', ticket }), or answers 'locked' with retryAfter
  // while locked or while wrong and running attempts reach `max` together, so attempts sent at once get no more tries.
  // Only wrong attempts start the lock, so an owner's running attempt never helps a stranger lock the address.
  async lockAttempt(address, rules) {
    const now = Date.now();
    const state = this.#lockState(address, now, rules);
    if (state.lockedUntil > now) return { result: 'locked', retryAfter: seconds(state.lockedUntil - now) };
    if (state.failures >= rules.max) {
      await this.#saveLock(address, { ...state, failures: 0, pending: [], lockedUntil: now + rules.lockTime }, rules);
      return { result: 'locked', retryAfter: seconds(rules.lockTime) };
    }
    if (state.failures + state.pending.length >= rules.max) {
      await this.#saveLock(address, state, rules);
      return { result: 'locked', retryAfter: seconds(state.pending[0][1] + IN_FLIGHT - now) };
    }
    const ticket = toBase64url(randomBytes(12));
    state.pending.push([ticket, now]);
    await this.#saveLock(address, state, rules);
    return { result: 'ok', ticket };
  }

  // How the ticket's attempt ended: a right one resets the wrong ones, the wrong one that makes `max` locks the
  // address, and a ticket no longer running (counted wrong after IN_FLIGHT, or settled) changes nothing.
  async lockSettle(address, ticket, right, rules) {
    const now = Date.now();
    const state = this.#lockState(address, now, rules, ticket);
    const mine = state.pending.findIndex(([t]) => t === ticket);
    if (mine >= 0) state.pending.splice(mine, 1);
    let answer = { result: right ? 'ok' : 'wrong' };
    if (right) {
      if (mine >= 0) state.failures = 0;
    } else if (state.lockedUntil > now) {
      answer = { result: 'locked', retryAfter: seconds(state.lockedUntil - now) };
    } else {
      if (mine >= 0) state.failures += 1;
      if (state.failures >= rules.max) {
        Object.assign(state, { failures: 0, pending: [], lockedUntil: now + rules.lockTime });
        answer = { result: 'locked', retryAfter: seconds(rules.lockTime) };
      }
    }
    if (state.failures === 0 && state.pending.length === 0 && state.lockedUntil <= now) {
      this.sql.exec('DELETE FROM locks WHERE address = ?', address);
    } else {
      await this.#saveLock(address, state, rules);
    }
    return answer;
  }

  // The lock as of now. Running attempts past IN_FLIGHT, except `keep`, count as wrong from when they ran out, oldest
  // first, each in the window that moment falls in, and the one that makes `max` locks the address from then. A window
  // that started `window` ago starts again with the attempts still running.
  #lockState(address, now, { max, window, lockTime }, keep = null) {
    const row = this.#first('SELECT * FROM locks WHERE address = ?', address);
    if (!row) return { failures: 0, failedAt: now, pending: [], lockedUntil: 0 };
    let pending = parseList(row.pending, (p) => Array.isArray(p) && typeof p[0] === 'string' && Number.isFinite(p[1]));
    let { failures, failedAt, lockedUntil } = row;
    const lost = pending.filter(([t, at]) => t !== keep && now - at >= IN_FLIGHT).sort((a, b) => a[1] - b[1]);
    for (const [, at] of lost) {
      const out = at + IN_FLIGHT;
      if (lockedUntil > out) continue;
      if (out - failedAt >= window) {
        failures = 0;
        failedAt = out;
      }
      failures += 1;
      if (failures >= max) {
        lockedUntil = out + lockTime;
        failures = 0;
      }
    }
    pending = pending.filter((p) => !lost.includes(p));
    if (lockedUntil <= now && now - failedAt >= window) return { failures: 0, failedAt: now, pending, lockedUntil: 0 };
    return { failures, failedAt, pending, lockedUntil };
  }

  // A row stays as long as its window, its lock, or the lock an attempt still running could start once it runs out.
  async #saveLock(address, { failures, failedAt, pending, lockedUntil }, { window, lockTime }) {
    const until = Math.max(failedAt + window, lockedUntil, ...pending.map(([, at]) => at + IN_FLIGHT + lockTime));
    this.sql.exec(
      `INSERT INTO locks (address, failures, failedAt, pending, lockedUntil, until) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (address) DO UPDATE SET failures = excluded.failures, failedAt = excluded.failedAt,
         pending = excluded.pending, lockedUntil = excluded.lockedUntil, until = excluded.until`,
      address,
      failures,
      failedAt,
      JSON.stringify(pending),
      lockedUntil,
      until
    );
    await this.#armCodes(until);
  }

  // No email with the code's long code went out, so the row goes when the six digits expire, not a day later.
  async shortenCode(challenge) {
    this.sql.exec('UPDATE codes SET until = MIN(until, codeUntil) WHERE challenge = ?', challenge);
    const row = this.#first('SELECT until FROM codes WHERE challenge = ?', challenge);
    if (row) await this.#armCodes(row.until);
  }

  // Claims a code (six digits with their challenge, or the long code) for one request: 'ok' with id and claim, 'wrong'
  // with attemptsLeft, 'busy', or 'expired' (also for a long code of another address or purpose). Wrong digits cost
  // only their own tries, so whoever holds the challenge can't spend the long code. The claim counts a try for the
  // secret before the account compares it, which settleCode gives back only for a request that didn't fail.
  async claimCode(entry, attempts) {
    const now = Date.now();
    const byToken = typeof entry.token === 'string';
    const [column, value] = byToken ? ['token', entry.token] : ['challenge', entry.challenge];
    const row = this.#first(`SELECT * FROM codes WHERE ${column} = ?`, value);
    if (!row || row.until <= now || row.failures >= attempts) return { result: 'expired' };
    if (byToken) {
      if (row.address !== entry.address || row.purpose !== entry.purpose) return { result: 'expired' };
    } else {
      if (row.codeUntil <= now || row.misses >= attempts) return { result: 'expired' };
      const stored = fromBase64url(row.code);
      const given = fromBase64url(entry.code);
      const right = row.address === entry.address && row.purpose === entry.purpose && stored && given && sameBytes(stored, given);
      if (!right) {
        this.sql.exec('UPDATE codes SET misses = misses + 1 WHERE challenge = ?', row.challenge);
        return { result: 'wrong', attemptsLeft: Math.max(0, attempts - row.misses - 1) };
      }
    }
    if (row.claimedUntil > now) return { result: 'busy' };
    const claim = toBase64url(randomBytes(16));
    this.sql.exec(
      'UPDATE codes SET claim = ?, claimedUntil = ?, failures = failures + 1 WHERE challenge = ?',
      claim,
      now + CLAIM_TIME,
      row.challenge
    );
    return { result: 'ok', id: row.challenge, claim };
  }

  // 'used' deletes the code, 'failed' (a wrong secret) keeps the counted try, 'keep' gives it back. A claim that lapsed
  // gives back nothing, so it never ends a newer request's claim.
  async settleCode(id, claim, outcome, attempts) {
    if (outcome === 'used') {
      this.sql.exec('DELETE FROM codes WHERE challenge = ?', id);
      return;
    }
    if (outcome === 'keep') {
      this.sql.exec('UPDATE codes SET failures = MAX(0, failures - 1) WHERE challenge = ? AND claim = ?', id, claim);
    }
    this.sql.exec('UPDATE codes SET claim = NULL, claimedUntil = 0 WHERE challenge = ? AND claim = ?', id, claim);
    // Out of tries, unless a newer request holds the code: its own try is among them, and it settles the code itself.
    this.sql.exec(
      'DELETE FROM codes WHERE challenge = ? AND failures >= ? AND (claim IS NULL OR claimedUntil <= ?)',
      id,
      attempts,
      Date.now()
    );
  }

  // Deletes what has expired and waits for the next to expire.
  async alarm() {
    const now = Date.now();
    this.#purgeCodes(now);
    // One query per table: the platform's SQLite takes only a few terms in one compound SELECT.
    const times = EXPIRING.map((table) => this.sql.exec(`SELECT MIN(until) AS t FROM ${table}`).one().t);
    const day = this.sql.exec('SELECT MIN(day) AS d FROM signup_domains').one().d;
    if (day !== null) times.push((day + 1) * DAY);
    const due = times.filter((t) => t !== null);
    if (due.length > 0) await this.ctx.storage.setAlarm(Math.max(Math.min(...due), now + 1000));
  }

  #purgeCodes(now) {
    for (const table of EXPIRING) this.sql.exec(`DELETE FROM ${table} WHERE until <= ?`, now);
    this.sql.exec('DELETE FROM signup_domains WHERE day < ?', Math.floor(now / DAY));
  }

  // An alarm at the latest when this code goes. The alarm sets the next one itself.
  async #armCodes(at) {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  // Made the first time workspaces are used, and never changed.
  async installation() {
    this.sql.exec('INSERT OR IGNORE INTO host (id, installation) VALUES (1, ?)', toBase64url(randomBytes(16)));
    return this.sql.exec('SELECT installation FROM host WHERE id = 1').one().installation;
  }

  // 'ok' or 'full'. Places are kept by the workspace's id, so taking, confirming and giving one back can each repeat.
  async reserveWorkspace(id, max) {
    await this.#settle();
    const full = () => max > 0 && this.sql.exec('SELECT COUNT(*) AS n FROM workspace').one().n >= max;
    if (full()) {
      await this.#recheck();
      if (full()) return 'full';
    }
    this.sql.exec('INSERT OR IGNORE INTO workspace (id, at, made) VALUES (?, ?, 0)', id, Date.now());
    return 'ok';
  }

  async confirmWorkspace(id) {
    this.sql.exec('UPDATE workspace SET made = 1 WHERE id = ?', id);
  }

  // The workspace was not made. A place that was confirmed stays.
  async releaseWorkspace(id) {
    this.sql.exec('DELETE FROM workspace WHERE id = ? AND made = 0', id);
  }

  // The workspace was deleted, confirmed or not. Without this call, #recheck finds it once the server is full.
  async forgetWorkspace(id) {
    this.sql.exec('DELETE FROM workspace WHERE id = ?', id);
  }

  // On a full server, made workspaces not asked this hour, longest ago first, are asked whether they still exist. The
  // batch is marked first, so one that can't answer waits its hour and a reservation meanwhile asks the next batch.
  async #recheck() {
    const now = Date.now();
    const asked = this.sql
      .exec(
        `UPDATE workspace SET checked = ? WHERE id IN
           (SELECT id FROM workspace WHERE made = 1 AND checked < ? ORDER BY checked, at LIMIT ?)
         RETURNING id`,
        now,
        now - RECHECK_AFTER,
        RECHECK_BATCH
      )
      .toArray();
    await Promise.all(
      asked.map(async ({ id }) => {
        try {
          if (!(await workspaceObject(this.env, id).exists())) this.sql.exec('DELETE FROM workspace WHERE id = ? AND made = 1', id);
        } catch {
          // Asked again in an hour, the next time the server is full.
        }
      })
    );
  }

  // Places whose answer got lost: the workspace knows whether it exists, so a few are asked before the next place goes.
  async #settle() {
    const waiting = this.sql.exec('SELECT id FROM workspace WHERE made = 0 AND at < ? LIMIT 5', Date.now() - SETTLE_AFTER).toArray();
    for (const { id } of waiting) {
      try {
        if (await workspaceObject(this.env, id).exists()) this.sql.exec('UPDATE workspace SET made = 1 WHERE id = ?', id);
        else this.sql.exec('DELETE FROM workspace WHERE id = ? AND made = 0', id);
      } catch {
        // Asked again the next time a place is taken.
      }
    }
  }

  used(code) {
    return this.#first('SELECT used FROM invites WHERE code = ?', code)?.used ?? 0;
  }

  count() {
    return this.sql.exec('SELECT accounts FROM counts WHERE id = 1').one().accounts;
  }

  // A place for a new account and a use of its invite code (a hash): 'ok', 'full', 'used' or 'domain'. max and uses 0
  // mean no limit. usedFirst: a used code says so even on a full server (WORKSPACES.md, Signing up with an invitation).
  // verified: { domain, cap } counts this hour's sign-ups and the domain's accounts today; capped: this one hit the cap.
  async reserve(max, code = null, uses = 0, usedFirst = false, verified = null) {
    const used = () => code && uses > 0 && this.used(code) >= uses;
    if (usedFirst && used()) return { result: 'used' };
    if (max > 0 && this.count() >= max) return { result: 'full' };
    if (used()) return { result: 'used' };
    const now = Date.now();
    if (this.#domainFull(verified, now)) return { result: 'domain' };
    this.sql.exec('UPDATE counts SET accounts = accounts + 1 WHERE id = 1');
    if (code) this.sql.exec('INSERT INTO invites (code, used) VALUES (?, 1) ON CONFLICT (code) DO UPDATE SET used = used + 1', code);
    // The hour and day the sign-up counted in, which release takes it from again, also when the clock has moved on.
    const counted = verified ? { hour: Math.floor(now / HOUR), day: Math.floor(now / DAY) } : null;
    let capped = false;
    if (verified) {
      this.#charge('verified', HOUR, 0, now);
      if (verified.domain && verified.cap > 0) {
        capped = this.#countDomain(verified.domain, counted.day, 1) >= verified.cap;
        await this.#armCodes((counted.day + 1) * DAY);
      }
    }
    return { result: 'ok', counted, capped };
  }

  // Gives a place back, with the code's use and the verified counts when the sign-up didn't happen. A deleted account
  // gives back only its place, or a code, or a domain's day, could be used again and again.
  async release(code = null, verified = null, counted = null) {
    this.sql.exec('UPDATE counts SET accounts = MAX(0, accounts - 1) WHERE id = 1');
    if (code) this.sql.exec('UPDATE invites SET used = MAX(0, used - 1) WHERE code = ?', code);
    if (verified && counted) {
      this.#refund('verified', counted.hour);
      if (verified.domain && verified.cap > 0) this.#countDomain(verified.domain, counted.day, -1);
    }
  }

  // An expired account's place (account.js, expireUnused), given back once per key, however often its alarm asks. key
  // names that account's lifetime and is kept for a week.
  async releaseOnce(key) {
    const now = Date.now();
    if (this.sql.exec('SELECT 1 FROM released WHERE key = ?', key).toArray().length > 0) return;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT INTO released (key, until) VALUES (?, ?)', key, now + RELEASED_FOR);
      this.sql.exec('UPDATE counts SET accounts = MAX(0, accounts - 1) WHERE id = 1');
    });
    await this.#armCodes(now + RELEASED_FOR);
  }

  async accounts() {
    return this.count();
  }
}

function seconds(ms) {
  return Math.max(1, Math.ceil(ms / 1000));
}

// The entries of a JSON list that keep accepts, or none when it isn't one.
function parseList(json, keep) {
  try {
    const list = JSON.parse(json ?? '[]');
    return Array.isArray(list) ? list.filter(keep) : [];
  } catch {
    return [];
  }
}

function sendTimes(json) {
  return parseList(json, Number.isFinite);
}
