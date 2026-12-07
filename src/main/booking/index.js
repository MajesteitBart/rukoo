'use strict';
const { readJson, writeAtomic } = require('../json-file');
// The desktop booking page (design 2.9; server/PROTOCOL.md). Its records are encrypted; one computer, the booking device, publishes and makes events.
const path = require('path');
const { EventEmitter } = require('events');
const { AsyncLocalStorage } = require('async_hooks');
const { t, translate, getLanguage, getLocale } = require('../../i18n');
const { encodeId, calendarKey } = require('../calendar');
const { openWindows, workWeekly } = require('../calendar/availability');
const { zonedParts, zonedInstant, addDays, isZone, pcZone } = require('../calendar/zone');
const rules = require('./rules');
const keys = require('./keys');
const { withMeeting } = require('../video');
const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, POLL_EVERY = MINUTE, POLL_OTHER = 5 * MINUTE, REFRESH_OFF = 15 * MINUTE, INFO_EVERY = HOUR;
const PUBLISH_AFTER = MINUTE, PUBLISH_EVERY = 30 * MINUTE, PUBLISH_RETRY = 5 * MINUTE, RECONCILE_AFTER = 1500;
// LAST_GOOD: an unreadable calendar is published from its last good busy times this long; then every type waits for the host.
const LAST_GOOD = 12 * HOUR, STALE = 24 * HOUR, KEEP = 30 * DAY, LOOK_BACK = 31 * DAY, LOOK_AHEAD = 400 * DAY, PAGES = 50, PAGE_LIMIT = 500;
const MAX_PUBLISHED = 50, ACTIVE = new Set(['pending', 'confirmed']);
const STATUSES = new Set(['pending', 'confirmed', 'cancelled', 'declined', 'expired']), NOTICE_ID = /^[A-Za-z0-9_:.@-]{1,120}$/;
const UID = /^[\x21-\x7e]{1,255}$/; // A calendar UID the server takes with handled (PROTOCOL.md): 1 to 255 visible ASCII characters.
const plain = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const lower = (s) => String(s || '').trim().toLowerCase();
const num = (v) => (Number.isSafeInteger(v) ? v : null);
const httpUrl = (v) => typeof v === 'string' && /^https?:\/\//.test(v);
const bookedTitle = (type, start, end) => rules.titleFor(type, Math.round((end - start) / MINUTE));
const typeOf = (settings, slug) => settings && settings.types.find((x) => x.slug === slug);
const shortOf = (guest) => rules.shortName(guest && guest.name);
const destOf = (b, settings) => (settings && settings.destination ? b.resolve(settings.destination) : null);
const badDestination = (name) => rules.bookingError(name, { code: 'invalid', field: 'destination' });
const videoElsewhere = (i) => rules.bookingError('videoElsewhere', { code: 'invalid', field: `types[${i}].location.kind` });
const ownedKey = (k, acct) => k.startsWith(`map:${acct}:`) || k.startsWith(`meeting:${acct}:`);
const pull = (b) => b.after(b.account.sync().catch(() => {}));
const askInfo = (b) => b.after(b.account.serverInfo().catch(() => {}));
const loadCalendars = (b) => b.after(b.calendars.loadCalendars().catch(() => []));
const bookingRoute = (id) => `/v1/booking/bookings/${id}`;
const pageUrl = (b) => (b.file.page && b.file.page.url) || '';
const deviceId = (page) => (page && page.device ? page.device.id : null);
const availabilityOf = (published) => (plain(published) && Array.isArray(published.availability) ? published.availability : null);
const deviceOf = (b) => b.file.page && b.file.page.device;
const isStale = (err) => Boolean(err && err.code === 'stale_session');
const staleError = () => rules.bookingError('signedOut', { code: 'stale_session' });
const unlessStale = (err) => { if (isStale(err)) throw err; };
const otherDevice = (err) => Boolean(err && (err.code === 'other_device' || err.code === 'handle_lost'));
function emptyFile(acct = null) {
  return { v: 1, acct, cursor: 0, device: null, page: null, lost: false, rows: {}, handled: {}, seen: {}, unopened: {}, busy: {}, unchecked: [], publish: { at: 0, lastOk: null, hash: null, ok: true, error: null }, published: null, dismissed: {}, notices: [], unmoved: {}, noUid: false };
}
function titleOf(settings, row) { const type = typeOf(settings, row.type); return type ? bookedTitle(type, row.start, row.end) : row.type; }
function groupBy(list, keyOf) { const out = new Map(); for (const x of list) { const k = keyOf(x); if (!out.has(k)) out.set(k, []); out.get(k).push(x); } return out; }
function cleanRow(r) {
  if (!plain(r) || !rules.BOOKING_ID.test(r.id) || !STATUSES.has(r.status) || !Number.isSafeInteger(r.version)) return null;
  if (!Number.isSafeInteger(r.start) || !Number.isSafeInteger(r.end) || r.end <= r.start) return null;
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
  return { id: r.id, type: text(r.type, 40) || '', start: r.start, end: r.end, status: r.status, version: r.version, handledVersion: num(r.handledVersion) || 0,
    seq: num(r.seq) || 0, sealed: text(r.sealed, 16384), channel: ['web', 'api', 'mcp'].includes(r.channel) ? r.channel : 'web', createdAt: num(r.createdAt) || 0,
    updatedAt: num(r.updatedAt) || 0, expiresAt: num(r.expiresAt), reschedules: num(r.reschedules) || 0, uid: text(r.uid, 1000), notify: r.notify === true,
    cancelledBy: r.cancelledBy === 'guest' || r.cancelledBy === 'host' ? r.cancelledBy : null, reason: text(r.reason, 40),
    message: text(r.message, 500), bookedStart: num(r.bookedStart) ?? r.start, bookedEnd: num(r.bookedEnd) ?? r.end };
}
// base: where every page on the server starts; older servers don't send it.
function cleanPage(p) {
  if (!plain(p)) return null;
  const device = plain(p.device) && typeof p.device.id === 'string' ? { id: p.device.id.slice(0, 200), name: typeof p.device.name === 'string' ? p.device.name.slice(0, 200) : null, current: p.device.current === true } : null;
  const today = plain(p.today) ? { bookings: num(p.today.bookings) || 0, cap: num(p.today.cap) || 0, mail: num(p.today.mail) || 0, mailMax: num(p.today.mailMax) || 0 } : null;
  return { handle: typeof p.handle === 'string' ? p.handle.slice(0, 64) : null, url: httpUrl(p.url) ? p.url.slice(0, 2000) : null,
    base: httpUrl(p.base) ? p.base.slice(0, 2000).replace(/\/+$/, '') : null, enabled: p.enabled === true, device, publishedAt: num(p.publishedAt),
    keyId: typeof p.keyId === 'string' ? p.keyId.slice(0, 20) : null, seq: num(p.seq) || 0, pending: num(p.pending) || 0, upcoming: num(p.upcoming) || 0, today
  };
}
class Booking extends EventEmitter {
  constructor({ account, calendars, engine, secrets = null, video = null, dataDir, notify = () => {}, now = Date.now, timing = {} }) {
    super();
    Object.assign(this, { account, calendars, engine, video, secrets, dataDir, notifyHost: notify, now });
    // timing.auto is false in tests. jobs: each job's session (live()). own: bookings whose events this writes now. opened: guest details.
    this.timing = { auto: true, publishAfter: PUBLISH_AFTER, reconcileAfter: RECONCILE_AFTER, ...timing };
    Object.assign(this, { file: emptyFile(), queue: Promise.resolve(), running: 0, jobs: new AsyncLocalStorage(), timers: { tick: null, soon: new Map() }, last: { poll: 0, info: 0, refresh: 0 } });
    Object.assign(this, { own: new Set(), opened: new Map(), moves: new Map(), fullRead: false, saved: null, sent: null });
  }
  get path() { return path.join(this.dataDir, 'booking.json'); }
  init() {
    const saved = readJson(this.path, null);
    this.file = plain(saved) && saved.v === 1 ? { ...emptyFile(), ...saved } : emptyFile();
    delete this.file.unreadable; delete this.file.pageAt;
    for (const k of ['unopened', 'unmoved']) if (!plain(this.file[k])) this.file[k] = {};
    this.follow(); this.account.on('status', () => this.follow());
    this.account.on('records', ({ collections = [] } = {}) => { if (collections.includes('booking') || collections.includes('bookingkey')) this.recordsChanged(); });
    this.calendars.on('changed', (c) => this.calendarChanged(c)); this.calendars.on('synced', () => this.soon('publish', this.timing.publishAfter));
    if (typeof this.engine.on === 'function') this.engine.on('calendar-settings', () => this.soon('publish', this.timing.publishAfter));
    if (this.video && typeof this.video.on === 'function') this.video.on('changed', () => this.broadcast());
    if (!this.timing.auto) return this;
    this.timers.tick = setInterval(() => this.tick().catch(() => {}), POLL_EVERY); if (this.timers.tick.unref) this.timers.tick.unref();
    this.soon('tick', 5000); return this;
  }
  close() { clearInterval(this.timers.tick); for (const timer of this.timers.soon.values()) clearTimeout(timer); this.timers.soon.clear(); this.persist(); }
  persist() { const text = JSON.stringify(this.file); if (text === this.saved) return; try { writeAtomic(this.path, text); this.saved = text; } catch (_) {} }
  broadcast() { const state = this.state(), text = JSON.stringify(state); if (text !== this.sent) { this.sent = text; this.emit('state', state); } }
  changed() { this.persist(); this.broadcast(); }
  follow() {
    const acct = this.account.acct;
    if (acct && acct !== this.file.acct) { this.file = emptyFile(acct); this.opened.clear(); this.moves.clear(); this.fullRead = false; this.persist(); }
    const sig = `${this.account.signedIn}\n${acct}`; if (sig === this.followed) return;
    this.followed = sig; if (acct && this.timing.auto) this.soon('tick', 2000);
    this.broadcast();
  }
  // One job at a time. A job whose session ends while it waits or runs stops and gets the state there is now.
  exclusive(job) {
    const context = { session: this.account.session, acct: this.acct };
    const run = this.queue.then(async () => {
      this.running += 1;
      try { return await this.jobs.run(context, () => { this.live(); return job(); }); } catch (err) {
        if (isStale(err)) return this.state(); throw err;
      } finally { this.running -= 1; }
    });
    this.queue = run.catch(() => {}); return run;
  }
  // After every await a job checks this before it writes: after a switch, acct and mapKey() are the next account's.
  live() { const job = this.jobs.getStore(); if (job && (job.session !== this.account.session || job.acct !== this.acct)) throw staleError(); }
  async after(promise) { let value; try { value = await promise; } catch (err) { this.live(); throw err; } this.live(); return value; }
  soon(name, ms) {
    if (!this.timing.auto && name !== 'reconcile' && name !== 'publish') return;
    clearTimeout(this.timers.soon.get(name));
    const timer = setTimeout(() => {
      this.timers.soon.delete(name);
      const job = name === 'publish' ? () => this.exclusive(() => this.publish()) : name === 'reconcile' ? () => this.exclusive(() => this.reconcile()) : () => this.tick();
      job().then(() => name !== 'tick' && this.changed()).catch(() => {});
    }, ms);
    if (timer.unref) timer.unref();
    this.timers.soon.set(name, timer);
  }
  async tick() {
    if (!this.account.signedIn) return;
    const now = this.now();
    await this.exclusive(async () => {
      if (now - this.last.info >= INFO_EVERY) { this.last.info = now; await askInfo(this); }
      if (this.supported() === false) return;
      const on = this.status() === 'on', due = on ? (this.thisDevice() ? POLL_EVERY : POLL_OTHER) : REFRESH_OFF;
      if (now - this.last.poll < due - 1000) return; this.last.poll = now;
      if (!on) { await this.refresh(); return; }
      const every = this.file.publish.ok ? PUBLISH_EVERY : PUBLISH_RETRY;
      if (this.thisDevice() && now - (this.file.publish.at || 0) >= every) await this.publish({ force: true }).catch(unlessStale);
      await this.poll();
    }).catch(() => {});
    this.changed();
  }
  get acct() { return this.account.acct; }
  info() { return this.account.status().info || null; }
  supported() { const info = this.info(); return info ? Array.isArray(info.features) && info.features.includes('booking') : null; }
  status() {
    if (!this.account.signedIn) return 'signed_out';
    if (this.supported() === false) return 'unsupported';
    const page = this.file.page; return page && page.enabled && !this.file.lost ? 'on' : 'off';
  }
  // The page names this session, or the one this computer published with before it signed in again (contracts g).
  thisDevice() { const d = deviceOf(this); return Boolean(d && (d.current || (this.file.device && d.id === this.file.device))); }
  resigned() { const d = deviceOf(this); return Boolean(d && !d.current && this.file.device && d.id === this.file.device); }
  record(name) { const acct = this.acct; return acct ? this.account.get('booking', `${name}:${acct}`) : undefined; }
  settings() { const s = this.record('settings'); if (!plain(s)) return null; try { return rules.checkSettings(s, { meet: true, limit: false }); } catch (_) { return null; } }
  mapKey(id) { return `map:${this.acct}:${id}`; }
  map(id) { const m = this.acct ? this.account.get('booking', this.mapKey(id)) : undefined; return plain(m) && typeof m.eventId === 'string' ? m : null; }
  keyring() { const acct = this.acct, rec = acct ? this.account.get('bookingkey', acct) : undefined; return rec ? keys.openKeyring(rec) : null; }
  keyState() {
    const acct = this.acct, rec = acct ? this.account.get('bookingkey', acct) : undefined;
    if (!rec) return 'missing';
    const opened = keys.openKeyring(rec); if (!opened) return 'unreadable';
    const page = this.file.page; return page && page.enabled && page.keyId && !opened.keys.has(page.keyId) ? 'mismatch' : 'ok';
  }
  setPage(answer) {
    const page = cleanPage(answer); if (!page) return;
    this.file.page = page; this.file.lost = false;
    if (page.device && page.device.current) this.file.device = page.device.id;
  }
  async call(method, route, body) {
    this.live();
    let res;
    try { res = await this.account.bookingCall(method, route, body); } catch (err) {
      this.live(); if (err && err.code === 'handle_lost') this.file.lost = true;
      throw asBookingError(err);
    }
    this.live(); return res;
  }
  async refresh({ info = false } = {}) {
    if (!this.account.signedIn) return;
    if (info) { this.last.info = this.now(); await askInfo(this); }
    if (this.supported() === false) return; this.last.refresh = this.now();
    try { this.setPage(await this.call('GET', '/v1/booking')); } catch (err) { unlessStale(err); }
    await this.followUrl().catch(unlessStale);
  }
  async followUrl() {
    const page = this.file.page, s = this.settings(); if (!s || !page || !page.url || !page.enabled || page.handle !== s.handle || s.url === page.url) return;
    await this.writeSettings((current) => ({ ...current, url: page.url }));
  }
  async writeSettings(change) {
    await pull(this);
    const current = this.record('settings'), next = change(plain(current) ? current : null); if (!next) return null;
    const checked = rules.checkSettings(next, { meet: true, today: rules.todayIn(next.timeZone, this.now()) });
    this.account.put('booking', `settings:${this.acct}`, checked);
    await pull(this); return checked;
  }
  resolve(portable) {
    const p = rules.parsePortable(portable); if (!p) return null;
    for (const acc of this.calendars.list()) {
      const cal = lower(acc.email) === p.email && acc.calendars.find((c) => c.id === p.calendarId);
      if (cal) return { key: calendarKey(acc.id, cal.id), portable, accountId: acc.id, calendarId: cal.id, name: cal.name, email: acc.email, found: true, invites: cal.invites, conference: cal.conference, writable: cal.writable, kind: acc.kind };
    }
    return { key: null, portable, accountId: null, calendarId: p.calendarId, name: p.calendarId, email: p.email, found: false, invites: 'none', conference: false, writable: false, kind: null };
  }
  // A local key (account id and calendar id) becomes the portable key the record stores; a portable key stays.
  portable(key) {
    const at = key.indexOf('\n'); if (at < 0 || key.slice(0, at).includes('@')) return key;
    for (const acc of this.calendars.list()) { const cal = acc.calendars.find((c) => calendarKey(acc.id, c.id) === key); if (cal) return rules.portableKey(acc.email, cal.id); }
    return key;
  }
  resolved(settings) {
    const dest = destOf(this, settings);
    return {
      availability: (availabilityOf(this.record('published')) || []).map((k) => this.resolve(k)).filter(Boolean).map(({ key, portable, name, email, found }) => ({ key, portable, name, email, found })),
      destination: dest ? { key: dest.key, portable: dest.portable, name: dest.name, email: dest.email, found: dest.found, invites: dest.invites, conference: dest.conference } : null
    };
  }
  guestOf(row) {
    const map = this.map(row.id); if (map && plain(map.guest)) return map.guest;
    if (this.opened.has(row.id)) return this.opened.get(row.id);
    const opened = this.openRow(row); this.opened.set(row.id, opened);
    return opened;
  }
  openRow(row) {
    if (!row.sealed) return null;
    const ring = this.keyring(), page = this.file.page, handle = (page && page.handle) || (this.settings() || {}).handle;
    if (!ring || !handle) return null;
    let guest = null;
    try { guest = rules.checkGuest(keys.openSealed(ring, { handle, bookingId: row.id, blob: row.sealed }), row); } catch (_) { guest = null; }
    if (guest) delete this.file.unopened[row.id];
    else if (ACTIVE.has(row.status) && !this.file.unopened[row.id]) this.file.unopened[row.id] = this.now();
    return guest;
  }
  item(row) {
    const settings = this.settings(), map = this.map(row.id);
    const acc = map && this.engine.accounts.find((a) => lower(a.email) === lower(map.accountEmail)); const g = this.guestOf(row);
    return {
      id: row.id, status: row.status, type: row.type, typeTitle: titleOf(settings, row), start: row.start, end: row.end, channel: row.channel, createdAt: row.createdAt,
      updatedAt: row.updatedAt, expiresAt: row.status === 'pending' ? row.expiresAt : null, eventId: acc ? encodeId(acc.id, map.calendarId, map.eventId) : null,
      guest: g ? { name: g.name, email: g.email, notes: g.notes, timeZone: g.timeZone, locale: g.locale, via: g.via } : null, customLength: Boolean(map && map.customLength)
    };
  }
  state() {
    const status = this.status(), info = this.info(), settings = this.settings(), page = this.file.page, now = this.now();
    const rows = Object.values(this.file.rows), thisDevice = status !== 'signed_out' && this.thisDevice(), lastAt = this.file.publish.lastOk || null;
    const signedIn = this.account.signedIn, out = status === 'signed_out';
    const sorted = (keep) => rows.filter(keep).sort((a, b) => a.start - b.start).map((r) => this.item(r));
    return { status, signedIn, email: signedIn ? this.account.status().email : null, server: this.account.server || null,
      serverName: info && info.operator && typeof info.operator.name === 'string' ? info.operator.name : null, invite: Boolean(info && info.signups === 'invite'),
      handle: signedIn ? (page && page.handle) || (settings && settings.handle) || null : null,
      url: signedIn ? (page && page.url) || (settings && settings.url) || null : null, base: signedIn ? (page && page.base) || null : null,
      enabled: status === 'on', settings: signedIn ? settings : null, resolved: signedIn ? this.resolved(settings) : { availability: [], destination: null },
      device: signedIn && page && page.device ? { id: page.device.id, name: page.device.name || '', current: thisDevice } : null, thisDevice,
      publishing: {
        lastAt, lastError: this.file.publish.ok ? null : this.file.publish.error, stale: Boolean(thisDevice && status === 'on' && (!lastAt || now - lastAt > STALE)),
        unchecked: this.file.unchecked.map((u) => ({ email: u.email, since: u.since })) },
      key: signedIn ? this.keyState() : 'missing', bookings: out ? [] : sorted((r) => r.status === 'confirmed' && r.end >= now - KEEP),
      requests: out ? [] : sorted((r) => r.status === 'pending'), notices: out ? [] : this.notices(), today: page && page.today ? { ...page.today } : null,
      busy: this.running > 0, video: { missing: signedIn ? this.videoMissing(settings).map(({ service, name, status }) => ({ service, name, status })) : [] } };
  }
  url() { if (this.status() !== 'on') return null; const s = this.settings(); return pageUrl(this) || (s && s.url) || null; }
  locale() { const s = this.account.signedIn ? this.settings() : null; return s ? s.locale : null; }
  hours() {
    const s = this.status() === 'on' ? this.settings() : null;
    return s ? { weekly: s.hours.custom && s.hours.weekly ? s.hours.weekly : workWeekly(this.engine.settings.calendar), overrides: s.overrides, timeZone: s.timeZone } : null;
  }
  link() {
    const url = this.url(), s = url && this.settings();
    return s ? { url, types: s.types.filter((x) => !x.hidden).map((x) => ({ slug: x.slug, title: x.title, duration: x.duration, url: `${url}/${x.slug}` })) } : null;
  }
  notices() {
    const now = this.now(), page = this.file.page, on = this.status() === 'on', thisDevice = this.thisDevice(), settings = this.settings(), list = [];
    const conditions = new Set(); const action = (a) => ({ action: a, label: t(`booking.notices.actions.${a}`) });
    const add = (kind, tone, title, text, actions = [action('dismiss')], extra = {}) => {
      const n = { id: kind, kind, tone, title, text, actions, ...extra }; conditions.add(n.id); list.push(n);
    };
    const unknownDevice = () => t('booking.notices.otherDeviceUnknown');
    if (this.file.lost) add('handleLost', 'error', t('booking.notices.handleLostTitle'), t('booking.notices.handleLostText', { handle: (page && page.handle) || '' }));
    if (on && page.device && !thisDevice) {
      const missing = this.videoMissing(settings);
      const text = missing.length ? t('booking.notices.otherDeviceVideoText', { services: listText(missing.map((m) => m.name)) }) : t('booking.notices.otherDeviceText');
      add('otherDevice', 'info', t('booking.notices.otherDeviceTitle', { device: page.device.name || unknownDevice() }), text, [action('takeover'), action('dismiss')]);
    }
    if (on) {
      const key = this.keyState();
      if (key !== 'ok' && (thisDevice || key !== 'missing')) add('key', 'error', t('booking.notices.keyTitle'), t({ missing: 'booking.notices.keyMissingText', mismatch: 'booking.notices.keyMismatchText', unreadable: 'booking.notices.keyUnreadableText' }[key]));
      if (page.publishedAt && now - page.publishedAt > STALE) add('stale', 'warn', t('booking.notices.staleTitle'), t(thisDevice ? 'booking.notices.staleText' : 'booking.notices.staleOtherText', { device: (page.device && page.device.name) || unknownDevice() }));
      if (page.today && page.today.cap && page.today.bookings >= page.today.cap) add('cap', 'info', t('booking.notices.capTitle'), t('booking.notices.capText', { count: page.today.cap }));
    }
    if (on && thisDevice) {
      for (const u of this.file.unchecked) if (u.over && u.accountId) add('unchecked', 'warn', t('booking.notices.uncheckedTitle', { email: u.email }), t('booking.notices.uncheckedText'), [action('reconnect')], { id: `unchecked:${u.accountId}`, accountId: u.accountId, email: u.email });
      const dest = destOf(this, settings);
      if (dest && !(dest.found && dest.writable)) add('destination', 'error', t('booking.notices.destinationTitle'), t('booking.notices.destinationText', { email: dest.email }));
      if (!this.file.publish.ok) add('publishFailed', 'error', t('booking.notices.publishFailedTitle'), t('booking.notices.publishFailedText', { error: this.file.publish.error || '' }));
      for (const m of this.videoMissing(settings)) {
        const renew = m.status === 'renew', why = t(renew ? 'booking.notices.videoWhyRenew' : 'booking.notices.videoWhyOff', { service: m.name });
        const text = m.types.length ? t(renew ? 'booking.notices.videoRenewText' : 'booking.notices.videoMissingText', { service: m.name, types: listText(m.types) }) : t('booking.notices.videoBookingsText', { service: m.name, why, count: m.bookings });
        const title = m.types.length ? t('booking.notices.videoMissingTitle', { service: m.name }) : t('booking.notices.videoBookingsTitle', { service: m.name });
        add('videoMissing', 'warn', title, text, [action('video'), action('dismiss')], { id: `videoMissing:${m.service}` });
      }
      const unopened = Object.keys(this.file.unopened).filter((id) => this.file.rows[id] && ACTIVE.has(this.file.rows[id].status) && this.file.rows[id].end > now);
      const count = unopened.length;
      if (count) add('unopened', 'warn', t('booking.notices.unopenedTitle', { count }), t('booking.notices.unopenedText', { count }), [action('dismiss')], { since: Math.max(...unopened.map((id) => this.file.unopened[id])) });
    }
    for (const id of Object.keys(this.file.dismissed)) if (!this.file.notices.some((n) => n.id === id) && !conditions.has(id)) delete this.file.dismissed[id];
    for (const n of this.file.notices) { const shown = this.storedNotice(n, settings, action); if (shown) list.push(shown); }
    return list.filter((n) => !this.file.dismissed[n.id] || (n.since && n.since > this.file.dismissed[n.id]))
      .map((n) => ({ id: n.id, kind: n.kind, tone: n.tone, bookingId: n.bookingId || null, accountId: n.accountId || null, email: n.email || null, title: n.title, text: n.text, actions: n.actions }));
  }
  storedNotice(n, settings, action) {
    const type = typeOf(settings, n.type);
    // Notices stored before they kept their end have the type's own title.
    const params = { type: type ? (n.end ? bookedTitle(type, n.start, n.end) : type.title) : n.type || '', guest: n.name || t('booking.notifications.someone'), when: whenText(n.start) };
    const make = (tone, title, text, actions = [action('dismiss')]) => ({ id: n.id, kind: n.kind, bookingId: n.bookingId, tone, title, text, actions });
    if (n.kind === 'overlap') return make('warn', t('booking.notices.overlapTitle'), t('booking.notices.overlapText', params), [action('keep'), action('cancel'), action('open')]);
    if (n.kind === 'mailBudget') return make('warn', t('booking.notices.mailBudgetTitle'), t('booking.notices.mailBudgetText', params), [action('open'), action('dismiss')]);
    if (n.kind === 'guestCancelled') return make('info', t('booking.notices.guestCancelledTitle', params), t('booking.notices.guestCancelledText', params));
    if (n.kind === 'guestDeclined') return make('info', t('booking.notices.guestDeclinedTitle', params), t('booking.notices.guestDeclinedText', params));
    if (n.kind === 'hostDeleted') return make('info', t('booking.notices.hostDeletedTitle'), t('booking.notices.hostDeletedText', params));
    if (n.kind !== 'video') return null;
    const service = rules.VIDEO_SERVICES[n.service] || n.service || '';
    const why = n.reason === 'renew' ? t('booking.notices.videoWhyRenew', { service }) : n.reason === 'off' ? t('booking.notices.videoWhyOff', { service }) : n.error || t('booking.notices.videoWhyFailed', { service });
    const op = { update: 'Update', delete: 'Delete' }[n.op] || 'Create', p = { ...params, service, why };
    return make('warn', t(`booking.notices.video${op}Title`, p), t(`booking.notices.video${op}Text`, p), op === 'Delete' ? [action('video'), action('dismiss')] : [action('video'), action('open'), action('dismiss')]);
  }
  addNotice(kind, row, name, extra = {}) {
    this.live(); const id = `${kind}:${row.id}`;
    this.file.notices = this.file.notices.filter((n) => n.id !== id);
    this.file.notices.push({ ...extra, id, kind, bookingId: row.id, type: row.type, start: row.start, end: row.end, name: name || '', at: this.now() });
    delete this.file.dismissed[id];
  }
  requireSignedIn() { if (!this.account.signedIn) throw rules.bookingError('signedOut', { code: 'signed_out' }); }
  async requireSupported() { this.requireSignedIn(); if (this.supported() === null) await askInfo(this); if (this.supported() === false) throw rules.bookingError('unsupported'); }
  requireDevice() { if (this.status() !== 'on') throw rules.bookingError('notOn'); if (!this.thisDevice()) throw rules.bookingError('notBookingDevice'); }
  destinationOf(portable) {
    const d = portable ? this.resolve(portable) : null; if (!d) throw badDestination('noDestination');
    if (!d.found || !d.writable) throw badDestination('destinationGone');
    if ((d.kind === 'caldav' && d.invites !== 'provider') || !['google', 'caldav', 'demo'].includes(d.kind)) throw badDestination('noDestination');
    return d;
  }
  async enable(input) {
    return this.exclusive(async () => {
      await this.requireSupported(); const i = plain(input) ? input : {};
      await pull(this); await loadCalendars(this);
      const local = this.calendars.list().find((acc) => acc.calendars.some((c) => calendarKey(acc.id, c.id) === i.destination));
      const cal = local && local.calendars.find((c) => calendarKey(local.id, c.id) === i.destination); if (!cal) throw badDestination('noDestination');
      const destination = rules.portableKey(local.email, cal.id), dest = this.destinationOf(destination), current = this.record('settings');
      const prior = plain(current) ? current : null, locale = getLanguage() === 'nl' ? 'nl' : 'en';
      const first = rules.typeWithDefaults(i.type, prior && prior.types && prior.types[0] ? prior.types[0] : rules.defaultType(locale, { conference: dest.conference }));
      const others = prior && Array.isArray(prior.types) ? prior.types.slice(1).filter((x) => plain(x) && x.slug !== first.slug) : [];
      const hours = plain(i.hours) ? { custom: i.hours.custom === true, weekly: i.hours.weekly ?? null } : prior && prior.hours ? prior.hours : { custom: false, weekly: null };
      const draft = { v: 1, handle: typeof i.handle === 'string' ? i.handle.trim() : '',
        url: prior && typeof prior.url === 'string' ? prior.url : '', name: i.name, intro: prior ? prior.intro ?? '' : '', timeZone: i.timeZone,
        locale: prior && (prior.locale === 'en' || prior.locale === 'nl') ? prior.locale : locale, contact: prior ? prior.contact ?? null : null,
        dailyCap: prior && Number.isInteger(prior.dailyCap) ? prior.dailyCap : 20, hours, overrides: prior && plain(prior.overrides) ? prior.overrides : {},
        destination, device: null, types: [first, ...others] };
      const settings = rules.checkSettings(draft, { today: rules.todayIn(draft.timeZone, this.now()), meet: dest.conference });
      await this.publish({ force: true, settings, enabling: true, takeover: Boolean(deviceOf(this) && !this.thisDevice()) });
      const page = this.file.page; await this.writeSettings(() => ({ ...settings, url: (page && page.url) || settings.url, device: deviceId(page) }));
      await this.poll().catch(unlessStale); return this.state();
    }).finally(() => this.changed());
  }
  async save(patch) {
    return this.exclusive(async () => {
      this.requireSignedIn(); await pull(this);
      const current = this.record('settings'); if (!plain(current)) throw rules.bookingError('notOn');
      const p = { ...(plain(patch) ? patch : {}) }; if (typeof p.destination === 'string') p.destination = this.portable(p.destination);
      const next = rules.mergeSettings(current, p); let meet = true;
      if (p.destination !== undefined && p.destination !== current.destination) meet = this.destinationOf(next.destination).conference;
      else if (next.destination) { const d = this.resolve(next.destination); if (d && d.found) meet = d.conference; }
      patch = p; const settings = rules.checkSettings(next, { today: rules.todayIn(next.timeZone, this.now()), meet });
      // A video service is chosen on the booking device, where it must be connected; who handles bookings is asked fresh (videoStays).
      let on = this.status() === 'on'; const chosen = on ? newVideo(current, settings) : [];
      if (chosen.length) { this.setPage(await this.call('GET', '/v1/booking')); on = this.status() === 'on'; if (on && !this.thisDevice()) throw videoElsewhere(chosen[0]); }
      if (settings.handle !== current.handle && on) {
        if (!this.thisDevice()) throw rules.bookingError('notBookingDevice');
        await this.poll().catch(unlessStale); await this.publish({ force: true, settings });
      }
      const page = this.file.page; const written = await this.writeSettings((pulled) => {
        const merged = rules.mergeSettings(pulled || current, patch);
        return { ...merged, url: page && page.handle === settings.handle && page.url ? page.url : merged.url };
      });
      if (chosen.length && on && written) await this.videoStays(current, settings, chosen);
      if (on && this.thisDevice() && written) await this.publish({ force: true, settings: written }).catch(unlessStale);
      return this.state();
    }).finally(() => this.changed());
  }
  // A save that chose a video service is undone when another computer took over meanwhile, or the server can't say.
  async videoStays(before, settings, chosen) {
    let failure = null;
    try { this.setPage(await this.call('GET', '/v1/booking')); if (this.status() !== 'on' || this.thisDevice()) return; } catch (err) { unlessStale(err); failure = err; }
    const was = new Map((Array.isArray(before.types) ? before.types : []).filter(plain).map((x) => [x.slug, x.location]));
    const picked = new Map(chosen.map((i) => [settings.types[i].slug, settings.types[i].location.service]));
    const none = { kind: 'none', label: '', value: '', public: false };
    const back = (x) => (plain(x) && picked.has(x.slug) && plain(x.location) && x.location.kind === 'video' && x.location.service === picked.get(x.slug) ? { ...x, location: was.get(x.slug) || none } : x);
    await this.writeSettings((pulled) => ({ ...(pulled || settings), types: (pulled || settings).types.map(back) }));
    throw failure || videoElsewhere(chosen[0]);
  }
  async disable() {
    return this.exclusive(async () => {
      await this.requireSupported(); await this.call('DELETE', '/v1/booking');
      this.forgetBookings(); await this.refresh();
      return this.state();
    }).finally(() => this.changed());
  }
  forgetBookings() {
    const acct = this.acct; if (acct) for (const { k } of this.account.list('booking')) if (ownedKey(k, acct)) this.account.remove('booking', k);
    Object.assign(this.file, { rows: {}, handled: {}, seen: {}, unopened: {}, unmoved: {}, cursor: 0, notices: [], unchecked: [], lost: false });
    this.file.publish = { ...emptyFile().publish }; if (this.file.page) this.file.page = { ...this.file.page, enabled: false, device: null, today: null };
    this.opened.clear(); this.moves.clear();
  }
  // Before the Rukoo account is deleted (decision 22): the page goes first; when that fails, the account stays.
  async disableForDelete() {
    if (!this.account.signedIn) return;
    if (this.supported() === null) await this.account.serverInfo().catch(() => {});
    if (this.supported() !== true) return;
    for (const name of ['publish', 'reconcile']) { clearTimeout(this.timers.soon.get(name)); this.timers.soon.delete(name); }
    const session = this.account.session; const deleted = await this.exclusive(async () => {
      try {
        if (this.account.session !== session) throw staleError(); await this.after(this.account.bookingCall('DELETE', '/v1/booking'));
      } catch (err) { if (err && err.status === 404) return false; throw rules.bookingError('deleteFirst'); }
      this.forgetBookings(); return true;
    });
    // exclusive() gives a state, not an answer, when the session ended while the call waited in the queue.
    if (typeof deleted !== 'boolean') throw rules.bookingError('deleteFirst');
    if (deleted) this.changed();
  }
  async takeover() {
    return this.exclusive(async () => {
      await this.requireSupported(); await this.refresh();
      if (this.status() !== 'on') throw rules.bookingError('notOn');
      await pull(this); await loadCalendars(this);
      this.seedAvailability();
      const settings = this.settings(); if (!settings) throw rules.bookingError('notOn');
      this.destinationOf(settings.destination); await this.publish({ force: true, takeover: true, settings });
      const page = this.file.page; await this.writeSettings((current) => ({ ...(current || settings), device: deviceId(page) }));
      await this.poll().catch(unlessStale); return this.state();
    }).finally(() => this.changed());
  }
  seedAvailability() {
    const chosen = (this.engine.settings.calendar || {}).availability || {}; if (Object.keys(chosen).length) return;
    const published = availabilityOf(this.record('published')); if (!published) return;
    const wanted = new Set(published), patch = {};
    for (const acc of this.calendars.list()) for (const c of acc.calendars) patch[calendarKey(acc.id, c.id)] = wanted.has(rules.portableKey(acc.email, c.id));
    if (Object.keys(patch).length && typeof this.engine.calendarSettings === 'function') this.engine.calendarSettings({ availability: patch });
  }
  async checkHandle(handle) {
    const h = typeof handle === 'string' ? handle.trim().slice(0, 64) : '', problem = rules.handleProblem(h);
    if (problem) return { handle: h, available: false, reason: problem };
    await this.requireSupported(); const res = await this.call('GET', `/v1/booking/handles/${encodeURIComponent(h)}`);
    const reason = ['taken', 'reserved', 'invalid', 'yours'].includes(res && res.reason) ? res.reason : null; const settings = this.settings();
    // The handle of an account this device deleted and made again: reserved for the key it kept, which the publish sends.
    if (reason === 'reserved' && settings && settings.handle === h && this.account.handleKeyFor && this.account.handleKeyFor(this.account.status().email)) return { handle: h, available: true, reason: null };
    return { handle: h, available: Boolean(res && res.available), reason };
  }
  // A first write after a completed pull, so two devices share one key; used only once the server has it back.
  async ensureKey() {
    const acct = this.acct; if (!acct) throw rules.bookingError('signedOut', { code: 'signed_out' });
    const ready = () => { const st = this.account.recordState('bookingkey', acct); return st && !st.dirty && st.seq !== null; };
    if (!this.account.get('bookingkey', acct)) {
      try { await this.after(this.account.sync()); } catch (err) { unlessStale(err); throw rules.bookingError('noKey'); }
      if (!this.account.get('bookingkey', acct)) this.account.put('bookingkey', acct, keys.newKeyring(this.now()), { ifAbsent: true });
    }
    for (let i = 0; i < 3 && !ready(); i++) await pull(this);
    if (!ready()) throw rules.bookingError('noKey');
    const kid = this.account.get('bookingkey', acct).current;
    if (this.keyRead !== `${acct}\n${kid}`) {
      await pull(this); if (!ready() || this.account.get('bookingkey', acct).current !== kid) throw rules.bookingError('noKey');
      this.keyRead = `${acct}\n${kid}`;
    }
    const opened = this.keyring(); if (!opened) throw rules.bookingError('keyMismatch');
    return opened;
  }
  async payload(settings, opened) {
    const now = this.now(), zone = settings.timeZone; const horizon = Math.max(...settings.types.map((x) => x.horizon));
    const buffer = Math.max(0, ...settings.types.map((x) => Math.max(x.bufferBefore, x.bufferAfter))) * MINUTE;
    const today = zonedParts(now, zone).date, from = zonedInstant(today, '00:00', zone);
    const to = Math.min(zonedInstant(addDays(today, horizon + 1), '00:00', zone), now + 91 * DAY);
    const weekly = settings.hours.custom && settings.hours.weekly ? settings.hours.weekly : workWeekly(this.engine.settings.calendar);
    const overrides = Object.fromEntries(Object.entries(settings.overrides).filter(([date]) => date >= today));
    const windows = openWindows({ weekly, overrides, timeZone: zone, from, to }), set = await this.after(this.calendars.availabilitySet());
    const accounts = new Map(this.calendars.list().map((acc) => [acc.id, acc]));
    const byAccount = groupBy(set.keys, (key) => key.slice(0, key.indexOf('\n'))); const failedIds = new Set(set.failed.map((f) => f.accountId));
    for (const f of set.failed) if (!byAccount.has(f.accountId)) byAccount.set(f.accountId, []);
    const active = new Map(Object.values(this.file.rows).filter((r) => ACTIVE.has(r.status)).map((r) => [r.id, r]));
    const busy = [], unchecked = []; let confirmAll = false;
    for (const [accountId, list] of byAccount) {
      const acc = accounts.get(accountId); const email = lower(acc ? acc.email : (set.failed.find((f) => f.accountId === accountId) || {}).email);
      let ok = false;
      if (!failedIds.has(accountId) && list.length) {
        try {
          // A booking's own event at the booking's time is left out (the server keeps that time); every other event is busy.
          const read = await this.after(this.calendars.read({ start: from - buffer - DAY, end: to + buffer + DAY, calendars: list }));
          if (read.failed.length) throw new Error('unread');
          const ids = read.events.filter((e) => e.bookingId && active.has(e.bookingId) && e.start === active.get(e.bookingId).start && e.end === active.get(e.bookingId).end).map((e) => e.id);
          const r = await this.after(this.calendars.busyTimes({ start: from - buffer, end: to + buffer, calendars: list, timeZone: zone, exclude: { ids } }));
          if (!r.failed.length) { ok = true; busy.push(...r.intervals); this.file.busy[email] = { at: now, intervals: r.intervals }; }
        } catch (err) { unlessStale(err); ok = false; }
      } else if (!failedIds.has(accountId)) ok = true;
      if (ok) continue;
      const last = this.file.busy[email], fresh = Boolean(last && now - last.at <= LAST_GOOD);
      if (fresh) busy.push(...last.intervals.filter((i) => Array.isArray(i) && i[1] > from && i[0] < to + buffer));
      else confirmAll = true;
      unchecked.push({ accountId, email, since: last ? last.at : null, over: !fresh });
    }
    const destination = destOf(this, settings);
    const portableOf = (key) => { const acc = accounts.get(key.slice(0, key.indexOf('\n'))); return acc ? rules.portableKey(acc.email, key.slice(key.indexOf('\n') + 1)) : null; };
    const availability = set.keys.map(portableOf).filter(Boolean).sort().slice(0, MAX_PUBLISHED);
    const profile = rules.profileOf(settings, keys.published(opened), { confirmAll, invites: !(destination && destination.kind === 'demo') });
    return { profile, windows, busy: rules.publishedBusy(busy, windows, buffer), unchecked, availability };
  }
  // Only the booking device publishes; enabling and taking over make this computer it. settings: not stored yet.
  async publish({ force = false, takeover = false, settings: given = null, enabling = false } = {}) {
    if (!this.account.signedIn || this.supported() === false) return false;
    const settings = given || this.settings(); if (!settings) return false;
    const routine = !enabling && !takeover; if (routine && (this.status() !== 'on' || !this.thisDevice())) return false;
    const opened = await this.ensureKey(), payload = await this.payload(settings, opened), now = this.now();
    const body = { handle: settings.handle, enabled: true, profile: payload.profile, windows: { default: payload.windows }, busy: payload.busy };
    const hash = rules.payloadHash(body); this.file.unchecked = payload.unchecked;
    // Signed in again on the booking device: the page still names the old session until this publish takes over.
    if (!force && !this.resigned() && this.file.publish.ok && hash === this.file.publish.hash && now - this.file.publish.at < PUBLISH_EVERY) return false;
    if (routine) {
      // Another computer may have turned the page off or taken it over since; the server would take a publish then.
      await this.refresh(); if (this.status() !== 'on' || !this.thisDevice()) return false;
    }
    if (takeover || this.resigned()) body.takeover = true;
    const reclaim = this.account.handleKeyFor ? this.account.handleKeyFor(this.account.status().email) : null; if (reclaim) body.reclaim = reclaim;
    try { this.setPage(await this.call('PUT', '/v1/booking', body)); if (reclaim) this.account.dropHandleKey(); } catch (err) {
      unlessStale(err); this.file.publish = { ...this.file.publish, at: now, ok: false, error: err.message };
      if (err.code === 'other_device') await this.refresh().catch(unlessStale);
      throw err;
    }
    this.file.publish = { at: now, lastOk: now, hash, ok: true, error: null }; const before = availabilityOf(this.record('published'));
    if (!before || before.join('\n') !== payload.availability.join('\n')) this.account.put('booking', `published:${this.acct}`, { availability: payload.availability, at: now });
    this.persist();
    await this.reconcile().catch(unlessStale); return true;
  }
  async poll() {
    if (!this.account.signedIn || this.supported() === false) return;
    await this.refresh({ info: this.now() - this.last.info >= INFO_EVERY });
    const page = this.file.page; if (!page || !page.handle) return;
    await this.fetchRows(this.file.cursor, true);
    if (this.thisDevice() && page.enabled) {
      const opened = this.keyring();
      if ((opened && page.keyId && !opened.keys.has(page.keyId)) || this.resigned()) await this.publish({ force: true }).catch(unlessStale);
      await this.processAll();
    }
    this.prune();
  }
  async fetchRows(since, moveCursor) {
    let from = since;
    let restarted = false;
    for (let n = 0; n < PAGES; n++) {
      const res = await this.call('GET', `/v1/booking/bookings?since=${from}&limit=${PAGE_LIMIT}`);
      const list = res && Array.isArray(res.bookings) ? res.bookings : [], top = Number(res && res.seq);
      // The page was deleted or replaced: start again from the beginning, once.
      if (Number.isSafeInteger(top) && top < from) {
        if (restarted || !moveCursor) throw rules.bookingError('serverAnswer');
        restarted = true; from = 0;
        Object.assign(this.file, { cursor: 0, rows: {}, handled: {}, seen: {}, unopened: {}, unmoved: {} }); continue;
      }
      if (list.length > PAGE_LIMIT) throw rules.bookingError('serverAnswer');
      let last = from;
      for (const r of list) {
        const seq = Number(r && r.seq);
        if (!Number.isSafeInteger(seq) || seq <= last || (Number.isSafeInteger(top) && seq > top)) throw rules.bookingError('serverAnswer');
        last = seq;
      }
      for (const r of list) {
        const row = cleanRow(r); if (row) this.file.rows[row.id] = row;
        if (!row || ACTIVE.has(row.status)) continue;
        delete this.file.unopened[row.id];
        // The guest's details stay in memory until the change is handled: its notification names the guest.
        if (row.version <= this.handledVersion(row)) this.opened.delete(row.id);
      }
      from = last; if (moveCursor) this.file.cursor = from;
      if (!res.more || !list.length) break;
    }
  }
  handledVersion(row) { return Math.max(row.handledVersion || 0, this.file.handled[row.id] || 0); }
  async processAll() {
    for (const row of Object.values(this.file.rows).sort((a, b) => a.seq - b.seq)) {
      if (row.version <= this.handledVersion(row)) continue;
      try { await this.process(row); } catch (err) { unlessStale(err); if (otherDevice(err)) break; }
    }
  }
  async process(row) {
    const settings = this.settings(); if (!settings) return;
    const firstSeen = () => !this.file.seen[row.id] && (this.file.seen[row.id] = 1);
    if (row.status === 'pending') {
      const guest = this.guestOf(row); if (firstSeen()) this.tell('request', row, guest, { request: row.id });
    } else if (row.status === 'confirmed') {
      const guest = this.guestOf(row); if (!guest) return;
      const map = this.map(row.id), moved = map && (map.start !== row.start || map.end !== row.end);
      if (!map) {
        const ev = await this.createEvent(row, guest, settings); if (firstSeen()) this.tell('new', row, guest, { id: ev.id, start: ev.start });
      } else if (moved) {
        const ev = await this.moveEvent(map, row, guest, settings);
        this.tell('rescheduled', row, guest, ev ? { id: ev.id, start: ev.start } : { start: row.start });
      } else { this.writeMap({ ...map, version: row.version }); await this.followMeeting(row, guest); }
      if (!map || moved) { await this.checkOverlap(row, guest, settings); if (!row.notify) this.budgetNotice(row, guest, settings); }
    } else if (row.status === 'cancelled' && row.cancelledBy === 'guest') {
      const map = this.map(row.id), guest = map && map.guest ? map.guest : this.opened.get(row.id) || null;
      // Without a mapping record, and not a request seen here, another computer may have made the event: look it up.
      const target = map || (this.file.seen[row.id] ? null : await this.foundMap(row, settings));
      if (target) {
        await this.removeEvent(target, row.notify); if (map) this.writeMap({ ...map, version: row.version, cancelled: true });
        if (!row.notify) this.budgetNotice(row, guest, settings);
        this.tell('cancelled', row, guest, { start: row.start }); this.addNotice('guestCancelled', row, shortOf(guest));
      } else if (this.file.seen[row.id]) this.tell('cancelled', row, guest, { start: row.start }, 'withdrawn');
      await this.endMeeting(row, map, shortOf(guest)); this.dropNotices(row.id, ['overlap']);
    } else this.dropNotices(row.id, ['overlap']);
    await this.handled(row);
  }
  // The UID the calendar gave the event goes along while the server has another, so a retried handled still tells it.
  async handled(row) {
    const body = { action: 'handled', version: row.version }, map = this.map(row.id);
    if (map && typeof map.uid === 'string' && UID.test(map.uid) && row.uid && map.uid !== row.uid && !this.file.noUid) body.uid = map.uid;
    let res;
    try { res = await this.call('POST', bookingRoute(row.id), body); } catch (err) {
      if (!body.uid || err.code !== 'invalid') throw err; // A server from before uid on handled refuses the field; handled goes without it.
      this.file.noUid = true; delete body.uid;
      res = await this.call('POST', bookingRoute(row.id), body);
    }
    this.file.handled[row.id] = Math.max(this.file.handled[row.id] || 0, row.version);
    if (!ACTIVE.has(row.status)) this.opened.delete(row.id);
    const next = res && cleanRow(res.booking); if (next) this.file.rows[row.id] = next;
  }
  writeMap(map) { this.live(); this.account.put('booking', this.mapKey(map.id || map.bookingId), map); }
  dropNotices(bookingId, kinds) { this.file.notices = this.file.notices.filter((n) => !(n.bookingId === bookingId && kinds.includes(n.kind))); }
  tell(kind, row, guest, open, text = kind) {
    this.live(); const params = { guest: shortOf(guest) || t('booking.notifications.someone'), type: titleOf(this.settings(), row), when: whenText(row.start) };
    const keysFor = {
      new: ['booking.notifications.newTitle', 'booking.notifications.newBody'],
      request: ['booking.notifications.requestTitle', 'booking.notifications.requestBody'],
      rescheduled: ['booking.notifications.rescheduledTitle', 'booking.notifications.rescheduledBody'],
      cancelled: ['booking.notifications.cancelledTitle', 'booking.notifications.cancelledBody'],
      withdrawn: ['booking.notifications.withdrawnTitle', 'booking.notifications.withdrawnBody']
    }[text];
    try { this.notifyHost({ kind, title: t(keysFor[0]), body: t(keysFor[1], params), open }); } catch (_) {}
  }
  // The mail budget was used up (contracts g): only Google then sends no mail.
  budgetNotice(row, guest, settings) { const dest = destOf(this, settings); if (dest && dest.kind === 'google') this.addNotice('mailBudget', row, shortOf(guest)); }
  eventInput(row, guest, settings, dest) {
    const type = typeOf(settings, row.type) || { title: row.type, description: '', location: { kind: 'none', label: '', value: '' } };
    const locale = settings.locale, name = rules.shortName(guest.name), typeTitle = bookedTitle(type, row.start, row.end);
    const title = name ? translate(locale, 'booking.event.title', { type: typeTitle, host: settings.name, guest: name }) : translate(locale, 'booking.event.titleNoGuest', { type: typeTitle, host: settings.name });
    const description = [type.description, this.guestLines(row, guest, settings)].filter(Boolean).join('\n\n'), loc = type.location;
    const location = loc.kind === 'googleMeet' || loc.kind === 'none' ? '' : loc.value || loc.label || '';
    const input = { accountId: dest.accountId, calendarId: dest.calendarId, title, location, description, allDay: false, start: row.start, end: row.end, timeZone: isZone(settings.timeZone) ? settings.timeZone : pcZone(), busy: true, guests: { add: [{ address: guest.email }] } };
    if (loc.kind === 'googleMeet' && dest.conference) input.addMeet = true;
    return input;
  }
  // '' when the page's address or the key fails rules.guestLinks: server text goes into the host's mail only once checked.
  guestLines(row, guest, settings) {
    const slug = settings.types.some((x) => x.slug === row.type) ? row.type : null;
    const links = rules.guestLinks(settings.url || pageUrl(this), { id: row.id, slug, key: this.manageKeyOf(row, guest) }); if (!links) return '';
    const lines = links.reschedule ? [translate(settings.locale, 'booking.event.reschedule', { url: links.reschedule })] : [];
    lines.push(translate(settings.locale, 'booking.event.cancel', { url: links.manage })); return lines.join('\n');
  }
  manageKeyOf(row, guest) {
    if (guest && guest.manageKey) return guest.manageKey;
    const opened = this.opened.get(row.id) || this.openRow(row); return (opened && opened.manageKey) || null;
  }
  calendarKeys(accountId) { return this.calendars.list().filter((a) => a.id === accountId).flatMap((a) => a.calendars.map((c) => calendarKey(a.id, c.id))); }
  // Looked up before making an event, so a retry after a lost answer doesn't make a second.
  async findEvent(row, accountId) {
    const keysOf = this.calendarKeys(accountId); if (!keysOf.length) return null;
    const read = await this.after(this.calendars.read({ start: Math.min(row.start, row.bookedStart) - DAY, end: Math.max(row.end, row.bookedEnd) + DAY, calendars: keysOf, maxAgeMs: 0 }));
    if (read.failed.length) throw rules.bookingError('calendarUnreadable'); return read.events.find((e) => e.bookingId === row.id) || null;
  }
  // Read fresh over a wide stretch: this decides an event is gone, and the local copy can be older than it.
  async bookingEvents(accountId, around = []) {
    const keysOf = this.calendarKeys(accountId); if (!keysOf.length) throw rules.bookingError('calendarUnreadable');
    const now = this.now(); const start = Math.min(now - LOOK_BACK, ...around.map((a) => a.start - DAY));
    const end = Math.max(now + LOOK_AHEAD, ...around.map((a) => a.end + DAY));
    const read = await this.after(this.calendars.read({ start, end, calendars: keysOf, maxAgeMs: 0 }));
    if (read.failed.length) throw rules.bookingError('calendarUnreadable'); return byBooking(read.events);
  }
  // An event not found isn't gone when its calendar left the account's list (hidden, unsubscribed).
  mappedCalendarRead(map, accountId) { return this.calendarKeys(accountId).includes(calendarKey(accountId, map.calendarId)); }
  async foundMap(row, settings) {
    const dest = destOf(this, settings); if (!dest || !dest.accountId) return null;
    const ev = await this.findEvent(row, dest.accountId); if (!ev) return null;
    const acc = this.engine.accounts.find((a) => a.id === ev.accountId);
    return { id: row.id, accountEmail: lower(acc ? acc.email : dest.email), calendarId: ev.calendarId, eventId: ev.eventId, start: ev.start, end: ev.end };
  }
  async createEvent(row, guest, settings) {
    const dest = this.destinationOf(settings.destination); this.own.add(row.id);
    try {
      let ev = await this.findEvent(row, dest.accountId); let meeting = this.keptMeeting(row.id);
      if (!ev) {
        const input = this.eventInput(row, guest, settings, dest); meeting = await this.meetingFor(row, guest, settings, input);
        // The kept meeting is on disk before the calendar write: after a crash in between, a retry would make a second one.
        if (meeting && !this.account.flush()) throw Object.assign(new Error(''), { code: 'not_saved' }); if (meeting) delete input.addMeet;
        ev = await this.after(this.calendars.create(withMeeting(input, meeting && meeting.ref, { locale: settings.locale, name: videoName(meeting && meeting.ref) }), { notify: row.notify, bookingId: row.id, uid: row.uid }));
      } else if (ev.start !== row.start || ev.end !== row.end) ev = await this.moveTo(await this.intoCache(ev), row);
      const acc = this.engine.accounts.find((a) => a.id === ev.accountId);
      const uid = typeof ev.uid === 'string' && UID.test(ev.uid) ? ev.uid : row.uid; // The calendar's UID (Google may ignore ours), kept before handled.
      const { manageKey, ...kept } = guest; // The guest's manage key stays out of the record: Export my data writes records to a file.
      const video = meeting ? { video: { ...meeting.ref, start: meeting.start, end: meeting.end } } : {};
      this.writeMap({ id: row.id, accountEmail: lower(acc ? acc.email : dest.email), calendarId: ev.calendarId, eventId: ev.eventId, uid, version: row.version, type: row.type, start: row.start, end: row.end, guest: kept, customLength: false, ...video });
      if (meeting) this.dropKept(row.id, meeting.ref);
      await this.followMeeting(row, guest); return ev;
    } finally { this.own.delete(row.id); }
  }
  accountFor(map) { return this.engine.accounts.find((a) => lower(a.email) === lower(map.accountEmail)) || null; }
  // null only when a fresh read finds no event; throws when that can't be told.
  async writableEvent(map, around) {
    const acc = this.accountFor(map); if (!acc) throw rules.bookingError('calendarUnreadable');
    const events = this.calendars.cache(acc.id).events;
    const hit = events.find((e) => e.calendarId === map.calendarId && e.eventId === map.eventId) || events.find((e) => e.bookingId === map.id);
    if (hit) return this.calendars.event(encodeId(acc.id, hit.calendarId, hit.eventId));
    const found = eventFor((await this.bookingEvents(acc.id, [around])).get(map.id), map); if (found) return this.intoCache(found);
    if (!this.mappedCalendarRead(map, acc.id)) throw rules.bookingError('calendarUnreadable'); return null;
  }
  async intoCache(found) {
    const cached = () => this.calendars.cache(found.accountId).events.some((e) => e.calendarId === found.calendarId && e.eventId === found.eventId);
    const fetches = [() => this.calendars.ensure(found.accountId, found.start - DAY, found.end + DAY), () => this.calendars.syncAccount(found.accountId), () => this.calendars.ensure(found.accountId, found.start - DAY, found.end + DAY)];
    for (const fetch of fetches) { if (cached()) break; await this.after(fetch().catch(() => {})); }
    if (!cached()) throw rules.bookingError('calendarUnreadable'); return this.calendars.event(found.id);
  }
  async moveTo(ev, row) {
    const input = { accountId: ev.accountId, calendarId: ev.calendarId, title: ev.title, location: ev.location, description: ev.description, allDay: false, start: row.start, end: row.end };
    return (await this.after(this.calendars.update(ev.id, input, { notify: row.notify, etag: ev.etag, scope: 'one' }))) || ev;
  }
  async moveEvent(map, row, guest, settings) {
    this.own.add(row.id);
    try {
      const ev = await this.writableEvent(map, { start: Math.min(map.start, row.start), end: Math.max(map.end, row.end) });
      if (!ev) {
        const video = videoOf(map); if (video) this.keepMeeting(row.id, video);
        this.account.remove('booking', this.mapKey(row.id)); return this.createEvent(row, guest, settings);
      }
      const out = await this.moveTo(ev, row);
      this.writeMap({ ...map, version: row.version, start: row.start, end: row.end, customLength: false, calendarId: out.calendarId, eventId: out.eventId });
      await this.followMeeting(row, guest); return out;
    } finally { this.own.delete(row.id); }
  }
  // An unreadable calendar throws: the event, and the guest's invitation, may still be there.
  async removeEvent(map, notify) {
    if (!this.accountFor(map)) return; this.own.add(map.id);
    try {
      const ev = await this.writableEvent(map, { start: map.start, end: map.end }); if (!ev) return;
      await this.after(this.calendars.remove(ev.id, { notify, etag: ev.etag, scope: 'one' }).catch((err) => { if (!err || err.code !== 'not_found') throw err; }));
    } finally { this.own.delete(map.id); }
  }
  // A meeting made before its event was written, kept as a record so any retry, here or elsewhere, uses the same one.
  keptKey(id) { return `meeting:${this.acct}:${id}`; }
  keptMeeting(id) { return meetingOf(this.acct ? this.account.get('booking', this.keptKey(id)) : undefined); }
  keepMeeting(id, { ref, start, end }) { this.live(); this.account.put('booking', this.keptKey(id), { ...refOf(ref), start, end }); }
  // Only once the meeting is in the mapping record, or the service deleted it: otherwise nothing would know of it.
  dropKept(id, ref) { const kept = this.keptMeeting(id); if (kept && sameMeeting(kept.ref, ref)) this.account.remove('booking', this.keptKey(id)); }
  async meetingFor(row, guest, settings, input) {
    const kept = this.keptMeeting(row.id); if (kept) return kept;
    const type = typeOf(settings, row.type), loc = type && type.location; if (!loc || loc.kind !== 'video') return null;
    try {
      if (!this.video) throw Object.assign(new Error(''), { code: 'off' });
      const made = await this.after(this.video.create(loc.service, { title: input.title, start: row.start, end: row.end, timeZone: input.timeZone }));
      const meeting = { ref: refOf(made), start: row.start, end: row.end };
      this.keepMeeting(row.id, meeting); return meeting;
    } catch (err) {
      unlessStale(err); this.addNotice('video', row, shortOf(guest), videoProblem(loc.service, 'create', err));
      return null;
    }
  }
  // Retried on each pass until the service takes the new time; one notice per booking time.
  async followMeeting(row, guest) {
    const video = videoOf(this.map(row.id)); if (!video || !this.video || (video.start === row.start && video.end === row.end)) return;
    const settings = this.settings(), zone = settings && isZone(settings.timeZone) ? settings.timeZone : pcZone();
    try { await this.after(this.video.update(video.ref, { start: row.start, end: row.end, timeZone: zone })); } catch (err) {
      unlessStale(err);
      if (this.file.unmoved[row.id] !== row.start) {
        this.file.unmoved[row.id] = row.start; this.addNotice('video', row, shortOf(guest), videoProblem(video.ref.service, 'update', err));
      }
      return;
    }
    delete this.file.unmoved[row.id]; this.file.notices = this.file.notices.filter((n) => !(n.id === `video:${row.id}` && n.op === 'update'));
    const map = this.map(row.id);
    if (map && sameMeeting(map.video, video.ref)) this.writeMap({ ...map, video: { ...video.ref, start: row.start, end: row.end } });
  }
  // A booking that ended takes its mapped and kept meetings. The other video notices go only once every one is deleted.
  async endMeeting(row, map, name) {
    if (!this.video) return; const all = [videoOf(map), this.keptMeeting(row.id)].filter(Boolean).map((m) => m.ref);
    const refs = all.filter((r, i) => all.findIndex((x) => sameMeeting(x, r)) === i); let failed = null;
    for (const ref of refs) { try { await this.after(this.video.remove(ref)); this.dropKept(row.id, ref); } catch (err) { unlessStale(err); failed = failed || { ref, err }; } }
    if (failed) this.addNotice('video', row, name, videoProblem(failed.ref.service, 'delete', failed.err));
    else if (refs.length) this.dropNotices(row.id, ['video']);
  }
  videoMissing(settings) {
    if (!settings) return []; const by = new Map();
    const entry = (service) => {
      if (by.has(service)) return by.get(service);
      let status = 'off'; try { status = this.video ? this.video.status(service) : 'off'; } catch (_) { status = 'off'; }
      const e = { service, name: videoName({ service }), status, types: [], bookings: 0 };
      by.set(service, e); return e;
    };
    for (const type of settings.types) if (type.location.kind === 'video') entry(type.location.service).types.push(type.title);
    const now = this.now();
    for (const row of Object.values(this.file.rows)) {
      if (row.status !== 'confirmed' || row.end <= now) continue;
      const map = this.map(row.id), ref = (map && map.video) || (this.keptMeeting(row.id) || {}).ref;
      if (ref && typeof ref.service === 'string' && (!this.video || typeof this.video.manages !== 'function' || this.video.manages(ref.service))) entry(ref.service).bookings += 1;
    }
    return [...by.values()].filter((e) => e.status !== 'connected');
  }
  async checkOverlap(row, guest, settings) {
    try {
      const busy = await this.after(this.calendars.busyTimes({ start: row.start, end: row.end, calendars: null, timeZone: settings.timeZone, exclude: { bookings: [row.id] }, maxAgeMs: 0 }));
      if (busy.intervals.some(([s, e]) => s < row.end && e > row.start)) this.addNotice('overlap', row, shortOf(guest));
      else this.dropNotices(row.id, ['overlap']);
    } catch (err) { unlessStale(err); }
  }
  // Booking events against bookings (design 2.9): moved reschedules, gone or declined cancels, a new length stays.
  async reconcile() {
    if (!this.thisDevice() || this.status() !== 'on') return;
    const settings = this.settings(); if (!settings) return;
    const now = this.now();
    const rows = Object.values(this.file.rows).filter((r) => r.status === 'confirmed' && r.end > now && this.map(r.id) && r.version <= this.handledVersion(r));
    if (!rows.length) return; const byAccount = groupBy(rows.filter((row) => this.accountFor(this.map(row.id))), (row) => this.accountFor(this.map(row.id)).id);
    for (const [accountId, list] of byAccount) {
      const keysOf = this.calendarKeys(accountId); if (!keysOf.length) continue;
      const times = list.flatMap((r) => {
        const map = this.map(r.id), moved = this.moves.get(r.id); return [r.start, r.end, map.start, map.end, ...(moved ? [moved.start, moved.end] : [])];
      });
      let events;
      try {
        const read = await this.after(this.calendars.read({ start: Math.min(...times) - DAY, end: Math.max(...times) + DAY, calendars: keysOf }));
        if (read.failed.length) continue; const all = byBooking(read.events);
        events = new Map(list.map((r) => [r.id, eventFor(all.get(r.id), this.map(r.id))]).filter(([, ev]) => ev));
      } catch (err) { unlessStale(err); continue; }
      // One that isn't there may have moved further, or the local copy is older: only a wide fresh read tells.
      const missing = list.filter((r) => !events.has(r.id) && !this.own.has(r.id)); const unsure = new Set();
      if (missing.length) {
        try {
          const found = await this.bookingEvents(accountId, missing);
          for (const r of missing) {
            const ev = eventFor(found.get(r.id), this.map(r.id));
            if (ev) events.set(r.id, ev);
            else if (!this.mappedCalendarRead(this.map(r.id), accountId)) unsure.add(r.id);
          }
        } catch (err) { unlessStale(err); for (const r of missing) unsure.add(r.id); }
      }
      for (const row of list) {
        if (this.own.has(row.id) || unsure.has(row.id)) continue; this.moves.delete(row.id);
        const map = this.map(row.id), ev = events.get(row.id);
        try {
          if (!ev) { await this.hostCancel(row, 'host_deleted'); this.addNotice('hostDeleted', row, shortOf(map.guest)); continue; }
          const guest = (ev.attendees || []).find((a) => lower(a.address) === lower(map.guest && map.guest.email));
          if (guest && guest.response === 'declined') {
            await this.hostCancel(row, 'guest_declined'); this.addNotice('guestDeclined', row, rules.shortName(map.guest.name));
            continue;
          }
          const custom = ev.end - ev.start !== row.end - row.start; let next = { ...map, calendarId: ev.calendarId, eventId: ev.eventId, customLength: custom };
          if (ev.start !== row.start) {
            const res = await this.call('POST', bookingRoute(row.id), { action: 'reschedule', version: row.version, start: ev.start, host: true });
            const moved = cleanRow(res && res.booking) || { ...row, start: ev.start, end: ev.start + (row.end - row.start) };
            this.file.rows[row.id] = moved; next = { ...next, version: moved.version, start: moved.start, end: moved.end };
            this.writeMap(next);
            // The meeting goes along before handled, which can fail; later passes move it when it didn't.
            await this.followMeeting(moved, map.guest); await this.handled(moved);
            continue;
          }
          if (next.calendarId !== map.calendarId || next.eventId !== map.eventId || Boolean(map.customLength) !== custom) this.writeMap(next);
          await this.followMeeting(row, map.guest);
        } catch (err) {
          unlessStale(err);
          if (err && err.code === 'stale_version') await this.fetchRows(this.file.cursor, true).catch(unlessStale);
          else if (otherDevice(err)) return;
        }
      }
    }
  }
  async hostCancel(row, reason, message = null) {
    const body = { action: 'cancel', version: row.version, reason }; if (message) body.message = message;
    const res = await this.call('POST', bookingRoute(row.id), body);
    const next = cleanRow(res && res.booking) || { ...row, status: 'cancelled', cancelledBy: 'host', reason, version: row.version + 1 };
    this.file.rows[row.id] = next; const map = this.map(row.id);
    if (map) this.writeMap({ ...map, version: next.version, cancelled: true });
    this.dropNotices(row.id, ['overlap', 'mailBudget']); await this.handled(next).catch(unlessStale);
    await this.endMeeting(next, map, shortOf(map && map.guest)); return next;
  }
  // A booking event moved or deleted in Rukoo reschedules or cancels it; reconciliation reads where it went.
  calendarChanged(c) {
    if (!c || this.status() !== 'on') return;
    this.soon('publish', this.timing.publishAfter); if (!this.thisDevice()) return;
    const ids = [c.event && c.event.bookingId, c.previous && c.previous.bookingId].filter(Boolean);
    const theirs = (id) => !this.own.has(id) && this.file.rows[id] && this.file.rows[id].status === 'confirmed';
    if (c.event && c.event.bookingId && theirs(c.event.bookingId) && Number.isFinite(c.event.start) && Number.isFinite(c.event.end)) this.moves.set(c.event.bookingId, { start: c.event.start, end: c.event.end });
    if (ids.some(theirs)) this.soon('reconcile', this.timing.reconcileAfter);
  }
  recordsChanged() {
    const ring = this.keyring(), sig = `${JSON.stringify(this.record('settings') || null)}\n${ring ? ring.current : ''}`;
    if (sig !== this.recordsSeen) {
      const keyChanged = !this.recordsSeen || this.recordsSeen.slice(this.recordsSeen.lastIndexOf('\n') + 1) !== (ring ? ring.current : '');
      this.recordsSeen = sig; if (keyChanged) { this.opened.clear(); this.file.unopened = {}; }
      if (this.status() === 'on' && this.thisDevice()) this.soon('publish', 2000);
    }
    this.broadcast();
  }
  prune() {
    const now = this.now();
    for (const [id, row] of Object.entries(this.file.rows)) {
      if (!(row.end < now - KEEP || (!ACTIVE.has(row.status) && row.updatedAt < now - KEEP))) continue;
      for (const k of ['rows', 'handled', 'seen', 'unopened', 'unmoved']) delete this.file[k][id];
      this.opened.delete(id); this.moves.delete(id);
    }
    this.file.notices = this.file.notices.filter((n) => this.file.rows[n.bookingId] && now - n.at < KEEP);
    const acct = this.acct; if (!acct || !this.thisDevice()) return;
    for (const { k, v } of this.account.list('booking')) if (ownedKey(k, acct) && plain(v) && Number.isFinite(v.end) && v.end < now - KEEP) this.account.remove('booking', k);
  }
  async load({ refresh = false } = {}) {
    if (refresh && this.account.signedIn) {
      await this.exclusive(async () => {
        await this.refresh({ info: true });
        if (this.status() !== 'signed_out' && this.supported() !== false && this.file.page && this.file.page.handle) await this.fetchRows(this.file.cursor, true).catch(unlessStale);
      }).catch(() => {});
      this.changed();
    }
    return this.state();
  }
  async sync() {
    if (!this.account.signedIn) return this.state();
    await this.exclusive(async () => {
      await this.refresh({ info: true });
      if (this.status() === 'on' && this.thisDevice()) await this.publish().catch(unlessStale);
      await this.poll(); await this.reconcile().catch(unlessStale);
    }).finally(() => this.changed());
    return this.state();
  }
  async details(id) {
    if (!rules.BOOKING_ID.test(String(id)) || !this.account.signedIn) return null;
    let row = this.file.rows[id];
    if (!row && !this.fullRead && this.supported() !== false && this.file.page && this.file.page.handle) {
      this.fullRead = true; await this.exclusive(() => this.fetchRows(0, false)).catch(() => {});
      row = this.file.rows[id];
    }
    return row ? this.item(row) : null;
  }
  async action(id, action, opts = {}) {
    const o = plain(opts) ? opts : {};
    if (action === 'keep' || action === 'dismiss') {
      if (!NOTICE_ID.test(String(id))) throw rules.bookingError('notFound');
      this.file.dismissed[id] = this.now(); this.file.notices = this.file.notices.filter((n) => n.id !== id);
      this.changed(); return this.state();
    }
    if (!['accept', 'decline', 'cancel'].includes(action) || !rules.BOOKING_ID.test(String(id))) throw rules.bookingError('notFound');
    const message = o.message === undefined || o.message === null ? null : String(o.message).replace(/\r\n?/g, '\n').trim();
    if (message && Array.from(message).length > 500) throw rules.bookingError('invalidMessage', { code: 'invalid', field: 'message' });
    return this.exclusive(async () => {
      this.requireSignedIn(); this.requireDevice();
      const row = this.file.rows[id]; if (!row) throw rules.bookingError('notFound');
      try {
        if (action === 'accept') await this.accept(row);
        else if (action === 'decline') await this.decline(row, { message, email: o.email === true });
        else await this.cancel(row, { message, notify: o.notify !== false });
      } catch (err) { if (err && err.code === 'stale_version') await this.fetchRows(this.file.cursor, true).catch(unlessStale); throw err; }
      return this.state();
    }).finally(() => this.changed());
  }
  async accept(row) {
    if (row.status !== 'pending') throw rules.bookingError('notFound');
    const res = await this.call('POST', bookingRoute(row.id), { action: 'confirm', version: row.version }), next = cleanRow(res && res.booking);
    if (!next) return;
    this.file.rows[row.id] = next; this.file.seen[row.id] = 1;
    await this.process(next);
  }
  async decline(row, { message, email }) {
    if (row.status !== 'pending') throw rules.bookingError('notFound');
    const guest = this.guestOf(row), body = { action: 'decline', version: row.version }; if (message) body.message = message;
    const res = await this.call('POST', bookingRoute(row.id), body);
    const next = cleanRow(res && res.booking) || { ...row, status: 'declined', version: row.version + 1 };
    this.file.rows[row.id] = next; await this.handled(next).catch(unlessStale);
    if (email && guest) await this.declineMail(row, guest, message);
  }
  // From the destination account: only the host's words and the page's link, nothing the guest wrote.
  async declineMail(row, guest, message) {
    const settings = this.settings(); if (!settings || !settings.destination) return;
    const dest = this.resolve(settings.destination); if (!dest || !dest.accountId) return;
    const locale = settings.locale;
    const when = new Intl.DateTimeFormat(locale === 'nl' ? 'nl-NL' : 'en-GB', { timeZone: isZone(guest.timeZone) ? guest.timeZone : settings.timeZone, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(row.start);
    const url = settings.url || pageUrl(this), typeTitle = titleOf(settings, row);
    const subject = translate(locale, 'booking.decline.subject', { type: typeTitle, when });
    const text = [message || translate(locale, 'booking.decline.body', { type: typeTitle, when }), url ? translate(locale, 'booking.decline.again', { url }) : ''].filter(Boolean).join('\n\n');
    this.live(); await this.after(this.engine.send({ accountId: dest.accountId, to: [{ name: '', address: guest.email }], subject, text }));
  }
  // A booking that is over isn't cancelled: its event is an ordinary one to delete by then, and the guest isn't told.
  async cancel(row, { message, notify }) {
    if (!ACTIVE.has(row.status) || row.end <= this.now()) throw rules.bookingError('notFound');
    const map = this.map(row.id); if (map && row.status === 'confirmed') await this.removeEvent(map, notify);
    try { await this.hostCancel(row, 'host_cancelled', message); } catch (err) {
      if (!err || err.code !== 'stale_version') throw err;
      // The guest moved it meanwhile and its event is gone: cancel the booking as it is now, or the next poll remakes the event.
      await this.fetchRows(this.file.cursor, true).catch(unlessStale);
      const current = this.file.rows[row.id]; if (!current || !ACTIVE.has(current.status)) throw err;
      await this.hostCancel(current, 'host_cancelled', message);
    }
  }
}
function asBookingError(err) {
  if (!err || err.booking) return err;
  const out = new Error(err.message || String(err));
  out.booking = true; out.code = err.code || 'server';
  out.status = err.status || 0; if (err.details && err.details.field) out.field = err.details.field;
  if (err.details && err.details.booking) out.current = err.details.booking;
  return out;
}
function byBooking(events) { const out = new Map(); for (const e of events) if (e.bookingId) out.set(e.bookingId, [...(out.get(e.bookingId) || []), e]); return out; }
// The one its mapping names, else the first: a copied event with the same id doesn't take the booking's place.
function eventFor(list, map) { if (!list || !list.length) return null; return (map && list.find((e) => e.calendarId === map.calendarId && e.eventId === map.eventId)) || list[0]; }
function videoName(x) { const id = x && x.service; return rules.VIDEO_SERVICES[id] || String(id || ''); }
function refOf(v) { return { service: v.service, id: typeof v.id === 'string' ? v.id : String(v.id || ''), url: v.url }; }
function sameMeeting(a, b) { return plain(a) && plain(b) && a.service === b.service && String(a.id || '') === String(b.id || '') && a.url === b.url; }
function meetingOf(v) { return !plain(v) || typeof v.service !== 'string' || typeof v.url !== 'string' ? null : { ref: refOf(v), start: v.start, end: v.end }; }
function videoOf(map) { return meetingOf(map && map.video); }
function videoProblem(service, op, err) {
  const code = err && err.code; if (code === 'renew') return { service, op, reason: 'renew' };
  if (code === 'off' || code === 'unavailable') return { service, op, reason: 'off' };
  return { service, op, reason: 'failed', error: String((err && err.message) || '').slice(0, 300) };
}
function newVideo(current, settings) {
  const before = new Map((plain(current) && Array.isArray(current.types) ? current.types : []).filter(plain).map((x) => [x.slug, x.location]));
  return settings.types.flatMap((x, i) => {
    if (x.location.kind !== 'video') return [];
    const was = before.get(x.slug); return !plain(was) || was.kind !== 'video' || was.service !== x.location.service ? [i] : [];
  });
}
function listText(list) { try { return new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(list); } catch (_) { return list.join(', '); } }
function whenText(ms) {
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat(getLocale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(ms);
}
module.exports = { Booking, cleanRow };
