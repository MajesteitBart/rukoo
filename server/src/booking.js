// One Durable Object per booking page handle (PROTOCOL.md, Booking pages): the claim on the handle, what the booking
// device published, and the bookings made on the page. The Worker checks every input and orchestrates; objects don't
// call each other, except this one's daily check that its account still exists.
// As in Account, methods first await every hash, seal and key they need, then read and write in one synchronous
// stretch, so no other call slips in between a check and the write that depends on it: of two guests booking one slot
// at once, the second finds it taken. Failures are { ok: false, error, ... } with PROTOCOL.md's error codes. Nothing
// here logs guest details, keys or keyed URLs.

import { DurableObject } from 'cloudflare:workers';
import { blob, fromBase64url, randomBytes, sameBytes, sha256, toBase64url, utf8 } from './bytes.js';
import { ACCOUNT_NAME, accountObject, configProblem, jurisdiction } from './config.js';
import { saltedHash, seal, unwrapManageKey, wrapManageKey } from './seal.js';
import { expiresAt, isOpen, lengths, movingType, nearest, openSlots, resolveType, withLength } from './slots.js';
import { DAY, zonedParts } from './zone.js';

// The owner of a page whose account was deleted: deleted:<hash of the deleting device's handleKey> (wipe()).
const DELETED = 'deleted:';
const MINUTE = 60000;
// A handle given up stays reserved for its last account this long, then becomes free; a renamed one redirects.
export const RESERVED_FOR = 365 * DAY;
export const REDIRECT_FOR = 180 * DAY;
// Published data goes this long after the last publish, once no future bookings remain; bookings this long after they
// ended, were cancelled, declined or lapsed.
export const UNPUBLISHED_FOR = 60 * DAY;
export const KEEP_BOOKINGS = 30 * DAY;
export const IDEMPOTENCY_FOR = DAY;
export const NETWORK_DAILY = 3;
export const FUTURE_MAX = 500;
export const GUEST_RESCHEDULES = 2;
export const MAIL_BUDGET = 10;
const ACTIVE = ['pending', 'confirmed'];
// Another attempt, when the page changed while a booking was being sealed: a new key, type or day.
const RETRY = Symbol('retry');
// Bookings still ahead, or with a change the booking device hasn't handled yet.
const AHEAD =
  "SELECT COUNT(*) AS n FROM bookings WHERE end > ? AND (status IN ('pending', 'confirmed') OR version > handledVersion)";

const SCHEMA = `
  CREATE TABLE page (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    owner TEXT NOT NULL,
    deviceId TEXT,
    offDevice TEXT,
    handle TEXT NOT NULL,
    profile TEXT,
    windows TEXT,
    busy TEXT,
    publishedAt INTEGER,
    enabled INTEGER NOT NULL DEFAULT 0,
    movedTo TEXT,
    movedUntil INTEGER,
    retiredAt INTEGER,
    salt BLOB NOT NULL,
    daySalt BLOB,
    day TEXT,
    seq INTEGER NOT NULL DEFAULT 0,
    claimedAt INTEGER NOT NULL,
    checkedAt INTEGER NOT NULL DEFAULT 0,
    missingSince INTEGER,
    jurisdiction TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE bookings (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    start INTEGER NOT NULL,
    end INTEGER NOT NULL,
    bookedStart INTEGER NOT NULL,
    bookedEnd INTEGER NOT NULL,
    status TEXT NOT NULL,
    version INTEGER NOT NULL,
    sealed BLOB,
    keyHash BLOB,
    guestHash TEXT,
    channel TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    handledVersion INTEGER NOT NULL DEFAULT 0,
    reschedules INTEGER NOT NULL DEFAULT 0,
    sequence INTEGER NOT NULL DEFAULT 0,
    expiresAt INTEGER,
    uid TEXT NOT NULL,
    notify INTEGER NOT NULL DEFAULT 0,
    cancelledBy TEXT,
    reason TEXT,
    message TEXT
  );
  CREATE INDEX bookings_seq ON bookings (seq);
  CREATE INDEX bookings_start ON bookings (start);
  CREATE TABLE idem (
    key TEXT PRIMARY KEY,
    bodyHash TEXT NOT NULL,
    bookingId TEXT NOT NULL,
    wrappedKey BLOB NOT NULL,
    expiresAt INTEGER NOT NULL
  );
  CREATE TABLE counters (
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    n INTEGER NOT NULL,
    PRIMARY KEY (day, kind)
  );
`;

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const limited = (limit, page) => fail('limit_reached', { limit, page });
// A start that isn't open: slot_taken with the nearest open ones.
const taken = (input, start, extra = {}) => fail('slot_taken', { alternatives: nearest(input, start), ...extra });
// What restore() puts back after a rename that failed halfway.
const claimOf = ({ retiredAt, movedTo, movedUntil, enabled }) => ({ retiredAt, movedTo, movedUntil, enabled });

export class Booking extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Tables are made by the first claim, not here: public requests for handles nobody has reach empty objects, and
    // those should stay empty so probing handles leaves nothing behind.
    this.ready = this.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'page'").toArray().length > 0;
    this.cache = null;
  }

  #first(query, ...args) {
    return this.sql.exec(query, ...args).toArray()[0] ?? null;
  }

  #n(query, ...args) {
    return this.sql.exec(query, ...args).one().n;
  }

  #setPage(sets, ...args) {
    this.sql.exec(`UPDATE page SET ${sets} WHERE id = 1`, ...args);
  }

  #page() {
    return this.ready ? this.#first('SELECT * FROM page WHERE id = 1') : null;
  }

  #row(id) {
    return this.#first('SELECT * FROM bookings WHERE id = ?', id);
  }

  // The published profile, windows and busy times, parsed once per publish.
  #published(page) {
    if (!page?.profile) return null;
    if (this.cache?.at !== page.publishedAt) {
      const [profile, windows, busy] = [page.profile, page.windows, page.busy].map((text) => JSON.parse(text));
      this.cache = { at: page.publishedAt, profile, windows, busy };
    }
    return this.cache;
  }

  #moved(page, now) {
    return Boolean(page.movedTo) && page.movedUntil > now;
  }

  // ---- What the public routes read ----

  // The page as the public routes need it. state: 'none' (nobody has it), 'moved' (renamed, redirecting) or 'page'.
  // times: { staleMs, darkMs } from the Worker's settings.
  view(times) {
    const at = this.#reach(times);
    if (at.ok) return { state: 'page', ...at.info };
    return at.error === 'moved' ? { state: 'moved', movedTo: at.movedTo } : { state: 'none' };
  }

  // The page now, as { now, page, info }, unless nobody has it or it moved.
  #reach(times) {
    const now = Date.now();
    const page = this.#page();
    if (!page) return fail('not_found');
    if (this.#moved(page, now)) return fail('moved', { movedTo: page.movedTo });
    return { ok: true, now, page, info: this.#info(page, now, times) };
  }

  // #reach() for a page taking bookings, plus the type asked for: by slug, or the only visible one when type is null;
  // at duration (minutes), or its default length when that is null.
  #resolve(times, type, duration) {
    const at = this.#reach(times);
    if (!at.ok) return at;
    const { info } = at;
    if (!info.accepting) return fail('not_accepting', { page: info });
    const resolved = resolveType(info.profile, type, duration);
    if (resolved.error) return fail(resolved.error, { page: info, visible: resolved.visible, durations: resolved.durations });
    return { ...at, type: resolved.type };
  }

  #info(page, now, times) {
    const pub = page.retiredAt ? null : this.#published(page);
    const age = pub ? now - page.publishedAt : Infinity;
    return {
      handle: page.handle,
      profile: pub ? pub.profile : null,
      publishedAt: pub ? page.publishedAt : null,
      enabled: page.enabled === 1,
      accepting: Boolean(pub) && page.enabled === 1,
      stale: age > times.staleMs,
      dark: age > times.darkMs
    };
  }

  // Open starts of one type in [from, to). exclude: { id, keyHash } of a booking the guest is moving: with a matching
  // key it doesn't count against its new time, and the starts and the type returned are at its length (movingType()).
  slots({ type, duration = null, from, to, exclude = null }, times) {
    const at = this.#resolve(times, type, duration);
    if (!at.ok) return at;
    this.#expire(at.now);
    const input = this.#movingInput(at, at.type, this.#excluded(exclude));
    const starts = openSlots({ ...input, from, to }).map((s) => s.start);
    return { ok: true, page: at.info, type: input.type, starts, now: at.now };
  }

  // The open starts of every visible type in [from, to), at most limit each, at each type's default length: the
  // landing page's and llms.txt's "next open times". With slug, that type only (hidden types too), at duration when
  // it is one of its lengths. exclude as for slots().
  overview({ from, to, limit = 40, slug = null, duration = null, exclude = null }, times) {
    const at = this.#reach(times);
    if (!at.ok) return at;
    if (!at.info.accepting) return { ok: true, page: at.info, slots: {}, now: at.now };
    this.#expire(at.now);
    const moving = this.#excluded(exclude);
    const slots = {};
    for (const listed of at.info.profile.types) {
      if (slug ? listed.slug !== slug : listed.hidden) continue;
      const type = slug && duration !== null && lengths(listed).includes(duration) ? withLength(listed, duration) : listed;
      const input = this.#movingInput(at, type, moving);
      slots[type.slug] = openSlots({ ...input, from, to }).slice(0, limit).map((s) => s.start);
    }
    return { ok: true, page: at.info, slots, now: at.now };
  }

  // Whether one start is open, and if not the nearest open ones: for the booking form a link opens. Reads only.
  check({ type, duration = null, start, exclude = null }, times) {
    const at = this.#resolve(times, type, duration);
    if (!at.ok) return at;
    this.#expire(at.now);
    const input = this.#movingInput(at, at.type, this.#excluded(exclude));
    const open = isOpen(input, start);
    const alternatives = open ? [] : nearest(input, start);
    return { ok: true, page: at.info, type: input.type, open, alternatives, now: at.now };
  }

  // The booking to leave out of the slot rules, when its manage key matches; else null and nothing is left out.
  #excluded(exclude) {
    if (!exclude || typeof exclude.id !== 'string' || !exclude.keyHash) return null;
    return this.#guestRow(exclude.id, exclude.keyHash);
  }

  // What openSlots() takes for a type. exclude: the id of a booking that doesn't count against its own new time.
  #slotInput({ page, now, info }, type, exclude = null) {
    const { profile, windows, busy } = this.#published(page);
    const bookings = this.sql
      .exec("SELECT id, type, start, end FROM bookings WHERE status IN ('pending', 'confirmed') AND end > ?", now - DAY)
      .toArray();
    return { profile, windows, busy, bookings, type, now, dark: info.dark, exclude };
  }

  // #slotInput() with a booking being moved (or null) left out, its type checked at the booking's own length.
  #movingInput(at, type, moving) {
    return this.#slotInput(at, movingType(type, moving), moving?.id ?? null);
  }

  // ---- Booking ----

  // input: { type, duration, start, name, email, notes, timeZone, locale, via, channel, idempotencyKey, network,
  // uidHost }. duration: the length the guest picked in minutes, or null for the type's default.
  async book(input, times) {
    for (let attempt = 0; attempt < 3; attempt++) {
      // The page as it is now (its key, the type, the day's salt); one that can't take the booking stops it here.
      const snap = this.#prepare(input, times);
      if (!snap.ok) return snap;

      const bookingId = toBase64url(randomBytes(16));
      const manageKey = toBase64url(randomBytes(32));
      const end = input.start + snap.type.duration * MINUTE;
      // guestJson() seals only the guest's details, in a fixed order; the type and end are the ones checked.
      const plaintext = { ...input, manageKey, type: snap.type.slug, end };
      const publicRaw = fromBase64url(snap.publicKey);
      const sealed = await seal({ publicRaw, handle: snap.page.handle, bookingId, plaintext });
      const keyHash = await sha256(utf8(manageKey));
      // Bound to the type and start, so it tells one booking of a time from another and links nothing else.
      const guestHash = await saltedHash(snap.salt, `guest\n${snap.type.slug}\n${input.start}\n${input.email}`);
      const network = await saltedHash(snap.daySalt, `network\n${input.network}`);
      let idem = null;
      if (input.idempotencyKey) {
        idem = {
          key: await saltedHash(snap.salt, `idempotency\n${input.idempotencyKey}`),
          bodyHash: toBase64url(await sha256(utf8(bodyText(input, snap.type.slug, input.duration ?? null)))),
          wrapped: await wrapManageKey(input.idempotencyKey, bookingId, manageKey)
        };
      }

      const made = { bookingId, manageKey, end, sealed: sealed.blob, keyHash, guestHash, network, idem };
      const result = this.#commit(snap, input, times, made);
      if (result === RETRY) continue;
      if (!result.replay) return result;
      // A replay writes nothing, so the key can be unwrapped after the stretch.
      const key = await unwrapManageKey(input.idempotencyKey, result.booking.id, result.wrapped).catch(() => null);
      return { ok: true, outcome: 'replayed', booking: result.booking, key, page: result.page };
    }
    return fail('server');
  }

  // The type at the length the guest picked: the booking's end, its slot check and the sealed details follow it.
  #prepare(input, times) {
    const at = this.#resolve(times, input.type, input.duration ?? null);
    if (!at.ok) return at;
    const day = this.#rollDay(at.info.profile, at.now);
    const salt = new Uint8Array(at.page.salt);
    return { ...at, publicKey: at.info.profile.publicKey, salt, daySalt: day.salt, day: day.day };
  }

  // The day's salt and date in the host's zone, made new when the day turned. Counters of other days go with it.
  #rollDay(profile, now) {
    const today = zonedParts(now, profile?.timeZone ?? 'UTC').date;
    const current = this.#page();
    if (current.day === today && current.daySalt) return { day: today, salt: new Uint8Array(current.daySalt) };
    const salt = randomBytes(32);
    this.#setPage('day = ?, daySalt = ?', today, blob(salt));
    this.sql.exec('DELETE FROM counters WHERE day != ?', today);
    return { day: today, salt };
  }

  #commit(snap, input, times, made) {
    const now = Date.now();
    const page = this.#page();
    if (!page) return fail('not_found');
    const info = this.#info(page, now, times);
    if (!info.accepting) return fail('not_accepting', { page: info });
    const resolved = resolveType(info.profile, input.type, input.duration ?? null);
    // The page changed while the details were sealed: seal again against what it is now. A length the guest picked
    // that the type no longer offers fails on the next try; without one, a changed default length gives a new end.
    const type = resolved.type;
    const same = !resolved.error && type.slug === snap.type.slug && type.duration === snap.type.duration;
    if (!same || info.profile.publicKey !== snap.publicKey || page.day !== snap.day) return RETRY;
    this.#expire(now);

    if (made.idem) {
      const prior = this.#first('SELECT * FROM idem WHERE key = ? AND expiresAt > ?', made.idem.key, now);
      if (prior) {
        if (prior.bodyHash !== made.idem.bodyHash) return fail('idempotency_mismatch', { page: info });
        const booking = this.#row(prior.bookingId);
        if (booking) return { replay: true, booking: publicRow(booking), wrapped: prior.wrappedKey, page: info };
      }
    }
    const already = this.#first(
      "SELECT * FROM bookings WHERE type = ? AND start = ? AND guestHash = ? AND status IN ('pending', 'confirmed')",
      type.slug,
      input.start,
      made.guestHash
    );
    if (already) return { ok: true, outcome: 'already', booking: publicRow(already), key: null, page: info };

    const network = `network:${made.network}`;
    if (this.#counter(snap.day, network) >= NETWORK_DAILY) return limited('network', info);
    if (this.#counter(snap.day, 'new') >= info.profile.dailyCap) return limited('day', info);
    const future = this.#n("SELECT COUNT(*) AS n FROM bookings WHERE status IN ('pending', 'confirmed') AND end > ?", now);
    if (future >= FUTURE_MAX) return limited('future', info);

    const slotInput = this.#slotInput({ page, now, info }, type);
    if (!isOpen(slotInput, input.start)) return taken(slotInput, input.start, { page: info, type });

    // A type that needs the host's OK, a page not published to for a day, or a day past its mail budget: a request.
    const confirmed = !type.confirm && !info.stale && this.#counter(snap.day, 'mail') < MAIL_BUDGET;
    const seq = this.#bump();
    this.sql.exec(
      `INSERT INTO bookings (id, type, start, end, bookedStart, bookedEnd, status, version, sealed, keyHash, guestHash, channel,
         createdAt, updatedAt, seq, expiresAt, uid, notify)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      made.bookingId,
      type.slug,
      input.start,
      made.end,
      input.start,
      made.end,
      confirmed ? 'confirmed' : 'pending',
      blob(made.sealed),
      blob(made.keyHash),
      made.guestHash,
      input.channel,
      now,
      now,
      seq,
      confirmed ? null : expiresAt(now, input.start, type.minNotice),
      `${made.bookingId}@${input.uidHost}`,
      confirmed ? 1 : 0
    );
    this.#tally(snap.day, network);
    this.#tally(snap.day, 'new');
    if (confirmed) this.#tally(snap.day, 'mail');
    if (made.idem) {
      const { key, bodyHash, wrapped } = made.idem;
      this.sql.exec(
        'INSERT OR REPLACE INTO idem (key, bodyHash, bookingId, wrappedKey, expiresAt) VALUES (?, ?, ?, ?, ?)',
        key,
        bodyHash,
        made.bookingId,
        blob(wrapped),
        now + IDEMPOTENCY_FOR
      );
    }
    return { ok: true, outcome: 'created', booking: publicRow(this.#row(made.bookingId)), key: made.manageKey, page: info };
  }

  #tally(day, kind) {
    this.sql.exec('INSERT INTO counters (day, kind, n) VALUES (?, ?, 1) ON CONFLICT (day, kind) DO UPDATE SET n = n + 1', day, kind);
  }

  #counter(day, kind) {
    return this.#first('SELECT n FROM counters WHERE day = ? AND kind = ?', day, kind)?.n ?? 0;
  }

  // A counter for the host's today; a day nobody counted in yet is 0.
  #todayCount(page, kind) {
    const today = zonedParts(Date.now(), this.#published(page)?.profile.timeZone ?? 'UTC').date;
    return page.day === today ? this.#counter(today, kind) : 0;
  }

  // Whether the host's calendar may still mail guests today for their changes; a host confirm always sends.
  #mailLeft(page) {
    return this.#todayCount(page, 'mail') < MAIL_BUDGET;
  }

  #countMail(profile) {
    this.#tally(this.#rollDay(profile, Date.now()).day, 'mail');
  }

  // ---- What a guest does with their manage key (the Worker hashes the key first) ----

  #guestRow(id, keyHash) {
    const row = this.#row(id);
    if (!row || !row.keyHash || !sameBytes(new Uint8Array(row.keyHash), new Uint8Array(keyHash))) return null;
    return row;
  }

  // The guest's booking as { now, page, row, info }, once due requests lapsed. A booking that isn't here may be on a
  // renamed page's new handle, booked by the guest's assistant through the old link: moved sends the Worker there.
  #guest(id, keyHash, times) {
    const now = Date.now();
    const page = this.#page();
    if (!page) return fail('not_found');
    this.#expire(now);
    const row = this.#guestRow(id, keyHash);
    if (!row) return this.#moved(page, now) ? fail('moved', { movedTo: page.movedTo }) : fail('not_found');
    return { ok: true, now, page, row, info: this.#info(page, now, times) };
  }

  guestGet(id, keyHash, times) {
    const at = this.#guest(id, keyHash, times);
    return at.ok ? { ok: true, booking: publicRow(at.row), page: at.info } : at;
  }

  guestCancel(id, keyHash, times) {
    const at = this.#guest(id, keyHash, times);
    if (!at.ok) return at;
    const { now, row, info } = at;
    if (row.status === 'cancelled') return { ok: true, booking: publicRow(row), page: info };
    if (!ACTIVE.includes(row.status) || row.end <= now) return fail('not_active', { booking: publicRow(row), page: info });
    // Past the day's budget the host's calendar still removes the event, without mailing the guest.
    const notify = row.status === 'confirmed' && this.#mailLeft(at.page);
    if (notify) this.#countMail(info.profile);
    this.#change(row.id, { status: 'cancelled', cancelledBy: 'guest', reason: null, notify });
    return { ok: true, booking: publicRow(this.#row(row.id)), page: info };
  }

  guestReschedule(id, keyHash, start, times) {
    const at = this.#guest(id, keyHash, times);
    if (!at.ok) return at;
    const { row, info } = at;
    const inactive = () => fail('not_active', { booking: publicRow(row), page: info });
    if (!ACTIVE.includes(row.status) || row.start <= at.now) return inactive();
    // A move to the time it already has changes nothing: no move used, no new invitation, no mail.
    if (start === row.start) return { ok: true, unchanged: true, booking: publicRow(row), page: info };
    if (!info.accepting) return fail('not_accepting', { page: info });
    if (row.reschedules >= GUEST_RESCHEDULES) return limited('reschedules', info);
    const confirmed = row.status === 'confirmed';
    if (confirmed && !this.#mailLeft(at.page)) return limited('mail', info);
    // On a stale page the busy times may be out of date, which is why new bookings wait for the host there. Moving a
    // confirmed booking would have the host's calendar mail the guest a time checked against those same busy times,
    // so it is refused; the guest can cancel and book again, as a request. A pending one stays pending anyway.
    if (confirmed && info.stale) return limited('stale', info);
    const type = info.profile.types.find((t) => t.slug === row.type);
    if (!type) return inactive();
    // The booking keeps its length, also when the host has changed the type's duration since: the new time must fit it.
    const slotInput = this.#movingInput(at, type, row);
    if (!isOpen(slotInput, start)) return taken(slotInput, start, { page: info, type: slotInput.type });
    if (confirmed) this.#countMail(info.profile);
    this.#change(row.id, {
      start,
      end: start + (row.end - row.start),
      reschedules: row.reschedules + 1,
      sequence: row.sequence + (confirmed ? 1 : 0),
      notify: confirmed,
      expiresAt: confirmed ? null : expiresAt(row.createdAt, start, type.minNotice)
    });
    return { ok: true, booking: publicRow(this.#row(row.id)), page: info };
  }

  // ---- What the host's devices do (the Worker has checked the session and passes the account's routing name) ----

  // For GET /v1/booking. Without tables the handle is free again: the account still names it, nothing is on it. A
  // booking device whose page another session turned off has now seen that: its publishes need no takeover any more.
  ownerView(owner, times, deviceId = null) {
    const page = this.#page();
    if (!page) return { ok: true, empty: true };
    if (page.owner !== owner) return fail('handle_lost');
    if (deviceId && page.offDevice === deviceId) this.#setPage('offDevice = NULL');
    return { ok: true, view: this.#ownerView(times) };
  }

  // Whether a publish or rename without takeover must be refused: another device handles the page (a retired page has
  // none), or this is the booking device after another session turned the page off, before it read the page again.
  // Publishing what it knew from before would turn the page back on.
  #otherDevice(page, deviceId, takeover) {
    if (takeover) return false;
    const other = Boolean(page.deviceId) && page.deviceId !== deviceId && !page.retiredAt;
    return other || (Boolean(deviceId) && page.offDevice === deviceId);
  }

  #ownerView(times) {
    const now = Date.now();
    this.#expire(now);
    const page = this.#page();
    const pub = page.retiredAt ? null : this.#published(page);
    return {
      handle: page.handle,
      enabled: page.enabled === 1 && !page.retiredAt,
      deviceId: page.deviceId,
      publishedAt: page.publishedAt,
      keyId: pub ? pub.profile.keyId : null,
      seq: page.seq,
      pending: this.#n("SELECT COUNT(*) AS n FROM bookings WHERE status = 'pending'"),
      upcoming: this.#n("SELECT COUNT(*) AS n FROM bookings WHERE status = 'confirmed' AND end > ?", now),
      today: pub
        ? { bookings: this.#todayCount(page, 'new'), cap: pub.profile.dailyCap, mail: this.#todayCount(page, 'mail'), mailMax: MAIL_BUDGET }
        : null,
      stale: pub ? now - page.publishedAt > times.staleMs : false
    };
  }

  // Who has this handle, for GET /v1/booking/handles: 'free', 'mine' (this account's, in use or kept), 'taken'
  // (another account uses it) or 'reserved' (another account gave it up less than 12 months ago).
  claim(owner) {
    const page = this.#page();
    if (!page) return 'free';
    if (page.owner === owner) return 'mine';
    return page.retiredAt ? 'reserved' : 'taken';
  }

  // PUT /v1/booking: claims the handle if nobody has it, takes it back when this account kept it, and publishes.
  // Returns the claim as it was, so the Worker can undo it when the rest of a rename fails.
  async publish(owner, deviceId, takeover, data, times) {
    const now = Date.now();
    const fresh = !this.ready;
    if (fresh) {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(SCHEMA);
        this.sql.exec(
          'INSERT INTO page (id, owner, handle, salt, claimedAt, jurisdiction) VALUES (1, ?, ?, ?, ?, ?)',
          owner,
          data.handle,
          blob(randomBytes(32)),
          now,
          jurisdiction(this.env) ?? ''
        );
      });
      this.ready = true;
    }
    const page = this.#page();
    if (page.owner !== owner) {
      // A deleted account's handle goes to the account that brings the deleting device's key, nobody else.
      if (!data.reclaim || page.owner !== `${DELETED}${data.reclaim}`) return fail('other_owner', { retired: Boolean(page.retiredAt) });
      this.#setPage('owner = ?', owner);
    }
    if (this.#otherDevice(page, deviceId, takeover)) return fail('other_device');
    const previous = { fresh, ...claimOf(page) };
    this.sql.exec(
      `UPDATE page SET handle = ?, profile = ?, windows = ?, busy = ?, publishedAt = ?, enabled = ?, deviceId = ?,
         offDevice = NULL, retiredAt = NULL, movedTo = NULL, movedUntil = NULL, missingSince = NULL WHERE id = 1`,
      data.handle,
      JSON.stringify(data.profile),
      JSON.stringify(data.windows),
      JSON.stringify(data.busy),
      now,
      data.enabled ? 1 : 0,
      deviceId
    );
    this.cache = null;
    const view = this.#ownerView(times);
    if (fresh) await this.ctx.storage.setAlarm(now + DAY);
    return { ok: true, view, previous };
  }

  // Undoes a claim publish() made, when the rest of a rename failed.
  async unclaim(owner, previous) {
    const page = this.#page();
    if (!page || page.owner !== owner || !previous) return;
    if (previous.fresh && this.#n('SELECT COUNT(*) AS n FROM bookings') === 0) await this.#forget();
    else this.restore(owner, previous);
  }

  // The first half of a rename: the old handle stops taking bookings and redirects, but keeps what it published
  // until finishRetire(), so restore() can put it back exactly. Refused while bookings lie ahead, or a change to one
  // (a guest's cancellation) waits for the booking device, which only reads the new handle afterwards; and, like a
  // publish, from a device that doesn't handle the page.
  retire(owner, movedTo, deviceId = null, takeover = false) {
    const now = Date.now();
    const page = this.#page();
    if (!page) return { ok: true, previous: null };
    if (page.owner !== owner) return fail('handle_lost');
    if (deviceId && this.#otherDevice(page, deviceId, takeover)) return fail('other_device');
    this.#expire(now);
    if (this.#n(AHEAD, now) > 0) return fail('has_bookings');
    const previous = claimOf(page);
    const movedUntil = movedTo ? now + REDIRECT_FOR : null;
    this.#setPage('retiredAt = ?, movedTo = ?, movedUntil = ?, enabled = 0', page.retiredAt ?? now, movedTo, movedUntil);
    return { ok: true, previous };
  }

  restore(owner, previous) {
    const page = this.#page();
    if (!page || page.owner !== owner || !previous) return;
    const { retiredAt, movedTo, movedUntil, enabled } = previous;
    this.#setPage('retiredAt = ?, movedTo = ?, movedUntil = ?, enabled = ?', retiredAt, movedTo, movedUntil, enabled);
  }

  // The second half of a rename: what the old handle published goes.
  finishRetire(owner) {
    const page = this.#page();
    if (!page || page.owner !== owner || !page.retiredAt) return;
    this.#unpublish();
    this.#setPage('deviceId = NULL');
  }

  // DELETE /v1/booking and account deletion: everything on the page goes; the claim stays, reserved for this account.
  // deviceId: the session that turned the page off, for DELETE /v1/booking. reclaim, after an account deletion: the
  // owner becomes deleted:<reclaim>, so a new account with the same email (not every sign-up proves the address) gets the
  // handle only with the deleting device's handleKey.
  wipe(owner, deviceId = null, { reclaim = null } = {}) {
    const page = this.#page();
    if (!page) return { ok: true };
    if (page.owner !== owner) return fail('handle_lost');
    this.#wipe(Date.now(), deviceId);
    if (reclaim) this.#setPage('owner = ?', `${DELETED}${reclaim}`);
    return { ok: true };
  }

  // When another session turns the page off, the booking device doesn't know yet and may still publish what it had,
  // which would turn the page on again. offDevice keeps that device until it reads the page or takes over.
  #wipe(now, deviceId = null) {
    const page = this.#page();
    // The booking device, or the one an earlier turn-off left unaware; never the session that turns it off now.
    const unaware = page.deviceId ?? page.offDevice;
    const offDevice = deviceId && unaware !== deviceId ? unaware : null;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM bookings');
      this.sql.exec('DELETE FROM idem');
      this.sql.exec('DELETE FROM counters');
      this.sql.exec(
        `UPDATE page SET profile = NULL, windows = NULL, busy = NULL, publishedAt = NULL, enabled = 0, deviceId = NULL,
           offDevice = ?, retiredAt = ?, seq = 0, salt = ?, daySalt = NULL, day = NULL, missingSince = NULL WHERE id = 1`,
        offDevice,
        page.retiredAt ?? now,
        blob(randomBytes(32))
      );
    });
    this.cache = null;
  }

  #unpublish() {
    this.#setPage('profile = NULL, windows = NULL, busy = NULL, enabled = 0');
    this.cache = null;
  }

  // Everything goes and the handle is free. The alarm goes first, so it can't wake an object without tables.
  async #forget() {
    this.ready = false;
    this.cache = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  // GET /v1/booking/bookings: the bookings changed after since, oldest change first.
  list(owner, since, limit) {
    const page = this.#page();
    if (!page) return { ok: true, bookings: [], seq: 0, more: false };
    if (page.owner !== owner) return fail('handle_lost');
    this.#expire(Date.now());
    const rows = this.sql.exec('SELECT * FROM bookings WHERE seq > ? ORDER BY seq LIMIT ?', since, limit + 1).toArray();
    return { ok: true, bookings: rows.slice(0, limit).map(ownerRow), seq: this.#page().seq, more: rows.length > limit };
  }

  // POST /v1/booking/bookings/<id> from the booking device.
  act(owner, deviceId, id, a, times) {
    const now = Date.now();
    const page = this.#page();
    if (!page || page.owner !== owner) return fail('handle_lost');
    if (page.deviceId && page.deviceId !== deviceId) return fail('other_device');
    this.#expire(now);
    const row = this.#row(id);
    if (!row) return fail('not_found');
    if (a.action === 'handled') {
      if (a.version > row.version) return fail('invalid', { field: 'version' });
      // uid: the UID the host's calendar really gave the event, when it kept another than the booking's (Google may
      // ignore the iCalUID a client sends). The guest's calendar file uses it from then on, so the two merge.
      const handled = 'UPDATE bookings SET handledVersion = MAX(handledVersion, ?), uid = COALESCE(?, uid) WHERE id = ?';
      this.sql.exec(handled, a.version, a.uid ?? null, id);
      return { ok: true, booking: ownerRow(this.#row(id)) };
    }
    const stale = () => fail('stale_version', { booking: ownerRow(row) });
    if (a.version !== row.version) return stale();
    const pub = page.retiredAt ? null : this.#published(page);
    const active = ACTIVE.includes(row.status);
    switch (a.action) {
      case 'confirm':
        if (row.status !== 'pending') return stale();
        // The host chose to confirm, so the invitation goes out; it still counts toward the day's budget.
        this.#countMail(pub?.profile);
        this.#change(id, { status: 'confirmed', notify: true, expiresAt: null });
        break;
      case 'decline':
        if (row.status !== 'pending') return stale();
        this.#change(id, { status: 'declined', notify: false, message: a.message });
        break;
      case 'cancel':
        if (!active) return stale();
        // A meeting that is over stays as it went, as a guest's cancellation does (guestCancel).
        if (row.end <= now) return fail('not_active', { booking: ownerRow(row) });
        this.#change(id, { status: 'cancelled', notify: false, cancelledBy: 'host', reason: a.reason, message: a.message });
        break;
      case 'reschedule': {
        if (!active) return stale();
        const type = pub?.profile.types.find((t) => t.slug === row.type) ?? null;
        if (!a.host) {
          const info = this.#info(page, now, times);
          if (!type || !info.accepting) return fail('slot_taken', { alternatives: [] });
          // As for a guest's move: checked at the booking's own length.
          const slotInput = this.#movingInput({ page, now, info }, type, row);
          if (!isOpen(slotInput, a.start)) return taken(slotInput, a.start);
        }
        this.#change(id, {
          start: a.start,
          end: a.start + (row.end - row.start),
          sequence: row.sequence + (row.status === 'confirmed' ? 1 : 0),
          notify: false,
          expiresAt: row.status === 'pending' ? expiresAt(row.createdAt, a.start, type ? type.minNotice : 0) : null
        });
        break;
      }
    }
    return { ok: true, booking: ownerRow(this.#row(id)) };
  }

  // ---- Bookkeeping ----

  #bump() {
    const seq = this.#page().seq + 1;
    this.#setPage('seq = ?', seq);
    return seq;
  }

  // A new version of a booking: the next seq, and the guest's details gone once it is no longer active. The key hash
  // stays until the row is purged, so the guest's manage page can still show what happened and the host's message.
  #change(id, fields) {
    const seq = this.#bump();
    const sets = ['version = version + 1', 'seq = ?', 'updatedAt = ?'];
    const args = [seq, Date.now()];
    const ended = fields.status && !ACTIVE.includes(fields.status);
    for (const [k, v] of Object.entries(fields)) {
      if (ended && k === 'expiresAt') continue;
      sets.push(`${k} = ?`);
      args.push(typeof v === 'boolean' ? (v ? 1 : 0) : (v ?? null));
    }
    if (ended) {
      sets.push('sealed = NULL', 'guestHash = NULL', 'expiresAt = NULL');
      this.sql.exec('DELETE FROM idem WHERE bookingId = ?', id);
    }
    this.sql.exec(`UPDATE bookings SET ${sets.join(', ')} WHERE id = ?`, ...args, id);
  }

  // Requests nobody confirmed lapse at their expiresAt. Noticed lazily, by whatever reads next; a lapse is a change.
  #expire(now) {
    const due = this.sql.exec("SELECT id FROM bookings WHERE status = 'pending' AND expiresAt <= ?", now).toArray();
    for (const { id } of due) this.#change(id, { status: 'expired', notify: false });
  }

  // Whether the account can be looked up where it lives. Objects are found per jurisdiction, so with a JURISDICTION
  // that is broken, or not the one this page was claimed under, the lookup reaches an empty object and every account
  // would seem gone. The Worker refuses requests then; the check waits until the setting is right again.
  #canLookUpOwner(page) {
    return configProblem(this.env) === null && page.jurisdiction === (jurisdiction(this.env) ?? '');
  }

  // Once a day: lapse, purge, drop old idempotency entries and counters, check the account, and let go of the past.
  async alarm() {
    let now = Date.now();
    let page = this.#page();
    if (!page) return;
    if (page.retiredAt && now - page.retiredAt >= RESERVED_FOR) return this.#forget();
    this.ctx.storage.transactionSync(() => {
      this.#expire(now);
      const purge = "DELETE FROM bookings WHERE (status NOT IN ('pending', 'confirmed') AND updatedAt < ?) OR end < ?";
      this.sql.exec(purge, now - KEEP_BOOKINGS, now - KEEP_BOOKINGS);
      this.sql.exec('DELETE FROM idem WHERE expiresAt <= ?', now);
      // A day's counters, network HMACs among them, go with the salt that made them once the host's day is over, also
      // when nobody books the next day. The next booking makes a new salt (#rollDay).
      const pub = page.retiredAt ? null : this.#published(page);
      if (page.day !== zonedParts(now, pub?.profile.timeZone ?? 'UTC').date) {
        this.sql.exec('DELETE FROM counters');
        this.#setPage('day = NULL, daySalt = NULL');
      }
      if (page.movedTo && page.movedUntil <= now) this.#setPage('movedTo = NULL, movedUntil = NULL');
      // A retired handle publishes nothing; a rename that stopped halfway leaves its old data for this.
      if (page.retiredAt && page.profile) this.#unpublish();
      const unused = !page.retiredAt && page.publishedAt && now - page.publishedAt >= UNPUBLISHED_FOR;
      if (unused && this.#n(AHEAD, now) === 0) this.#unpublish();
    });

    page = this.#page();
    if (!page.retiredAt && now - page.checkedAt >= DAY && ACCOUNT_NAME.test(page.owner) && this.#canLookUpOwner(page)) {
      const owner = page.owner;
      let alive = null;
      try {
        alive = await accountObject(this.env, owner).exists();
      } catch {
        // Unknown this time; asked again tomorrow.
      }
      now = Date.now();
      page = this.#page();
      if (page?.owner === owner) {
        // Gone on two checks a day apart, with no answer in between that found it: only then is the page wiped, which
        // can't be undone. The account is gone, so nobody can take the handle back by signing up with its email.
        if (alive === false && page.missingSince !== null) {
          this.#wipe(now);
          this.#setPage('owner = ?', `${DELETED}${toBase64url(randomBytes(32))}`);
        } else if (alive === false) this.#setPage('checkedAt = ?, missingSince = ?', now, now);
        else if (alive === true) this.#setPage('checkedAt = ?, missingSince = NULL', now);
        else this.#setPage('checkedAt = ?', now);
      }
    }
    if (this.ready) await this.ctx.storage.setAlarm(Date.now() + DAY);
  }
}

// What an Idempotency-Key's body hash is made of: the booking as checked, so field order and spelling don't matter,
// only what would be booked. A length the guest named counts; a body without one hashes as it did before guests
// could pick a length, so a retry across a server update still matches.
function bodyText(input, type, duration) {
  const fields = [type, input.start, input.name, input.email, input.notes, input.timeZone, input.via];
  return JSON.stringify(duration === null ? fields : [...fields, duration]);
}

const pick = (row, fields) => Object.fromEntries(fields.map((key) => [key, row[key]]));

// A booking as the host's devices get it (PROTOCOL.md, GET /v1/booking/bookings).
const OWNER_FIELDS = (
  'id type start end status version handledVersion seq sealed channel createdAt updatedAt expiresAt reschedules uid ' +
  'notify cancelledBy reason message bookedStart bookedEnd'
).split(' ');

export function ownerRow(r) {
  const sealed = r.sealed ? toBase64url(new Uint8Array(r.sealed)) : null;
  return { ...pick(r, OWNER_FIELDS), sealed, notify: r.notify === 1 };
}

// What a guest may see of their booking; the Worker writes it out in the public shape. sequence counts the moves of
// the confirmed booking: the calendar file's SEQUENCE, in step with the host's invitation.
const PUBLIC_FIELDS =
  'id type start end status version expiresAt reschedules sequence cancelledBy message uid createdAt'.split(' ');

export function publicRow(r) {
  return pick(r, PUBLIC_FIELDS);
}
