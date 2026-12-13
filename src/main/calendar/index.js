'use strict';
const { writeJson } = require('../json-file');
const { t } = require('../../i18n');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { CALENDAR_SCOPES } = require('../google');
const { GoogleCalendar, calendarError, localDay, hasGuests } = require('./google');
const { CalDavCalendar } = require('./caldav');
const { DemoCalendar } = require('./demo');
const { isZone, zonedInstant, pcZone } = require('./zone');
const { merge: mergeIntervals } = require('./availability');
const { COLORS } = require('../engine');
const DAY = 86400000;
const PAD = 14 * DAY; // fetched around what is on screen, so the next week is usually there already
const NEAR = 120 * DAY; // a view further from the cached stretch starts a new one
const MAX_SYNC = 180 * DAY; // a sync refetches the cached stretch, unless it grew longer than this
const RETRY_AFTER = 60000; // after a failed fetch views wait this long; a sync or Retry tries at once
const RESPONSES = new Set(['accepted', 'tentative', 'declined']); const SCOPES = new Set(['one', 'following', 'all']);
const MEMO_AGE = 5 * 60000; // what read() fetched serves later reads this long, unless they ask for fresher
const MEMO_KEEP = 30 * 60000; // and is kept this long, so event() finds what a reminder or booking points at
const FETCHED_MAX = 32; const MEMO_RANGES = 8;
const CONFERENCE_DELAYS = [2000, 5000, 15000]; // a Meet link Google is still making is read again after these
const SEARCH_YEAR = 365 * DAY; const SEARCH_MAX = 200;
const CONFLICTS_MAX = 20;
const HEX = /^#[0-9a-f]{6}$/i;
const ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/; // the engine's check
const CONTROL = /[\x00-\x1f\x7f]/g;
const VISIBILITIES = new Set(['default', 'public', 'private', 'confidential']); const METHODS = new Set(['popup', 'email']);
const DEMO_OWNED = new Set(['personal', 'work']); // the demo account's own calendars; its birthdays aren't
function paletteColor(acc, calendars, cal) {
  const i = [...calendars.filter((c) => c.primary), ...calendars.filter((c) => !c.primary)].findIndex((c) => c.id === cal.id);
  return i <= 0 ? acc.color : COLORS[(COLORS.indexOf(String(acc.color || '').toLowerCase()) + i) % COLORS.length];
}
function mineOf(acc, cal, kind) { // the user's own calendar, where Auto adds events without guests unasked (agents/permission.js); stricter than owned
  if (kind === 'demo') return typeof cal.owned === 'boolean' ? cal.owned : DEMO_OWNED.has(cal.id);
  if (kind !== 'google' && kind !== 'reconnect') return cal.owned === true;
  const me = String((acc && acc.email) || '').trim().toLowerCase();
  const isMe = (v) => Boolean(me) && typeof v === 'string' && v.trim().toLowerCase() === me;
  return cal.primary === true || isMe(cal.id) || isMe(cal.dataOwner);
}
const DAYNAME = '(?:[+-]?(?:[1-9]|[1-4]\\d|5[0-3]))?(?:MO|TU|WE|TH|FR|SA|SU)';
const list = (item) => new RegExp(`^${item}(?:,${item})*$`);
const RULE_VALUES = {
  FREQ: /^(?:DAILY|WEEKLY|MONTHLY|YEARLY)$/, INTERVAL: /^[1-9]\d{0,3}$/, COUNT: /^[1-9]\d{0,3}$/, UNTIL: /^\d{8}(?:T\d{6}Z?)?$/, BYDAY: list(DAYNAME),
  BYMONTHDAY: list('[+-]?(?:[1-9]|[12]\\d|3[01])'), BYMONTH: list('(?:[1-9]|1[0-2])'), BYSETPOS: list('[+-]?[1-9]\\d{0,2}'), WKST: /^(?:MO|TU|WE|TH|FR|SA|SU)$/
};
function encodeId(accountId, calendarId, eventId) { return [accountId, calendarId, eventId].map(encodeURIComponent).join(':'); }
function decodeId(id) { const [accountId, calendarId, eventId] = String(id).split(':').map(decodeURIComponent); return { accountId, calendarId, eventId }; }
const calendarKey = (accountId, calendarId) => `${accountId}\n${calendarId}`; // as settings.calendar and read() name it
const covers = (range, start, end) => Boolean(range && range.start <= start && range.end >= end);
const overlaps = (e, start, end) => e.start < end && e.end > start;
const finite = (e) => Number.isFinite(e.start) && Number.isFinite(e.end);
const sameEvent = (a, b) => a.calendarId === b.calendarId && a.eventId === b.eventId;
const inScope = (e, event, series) => e.calendarId === event.calendarId && (series && event.seriesId ? e.seriesId === event.seriesId : e.eventId === event.eventId);
const plain = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const isBusy = (e) => e.busy !== false && e.response !== 'declined';
const refused = (key) => calendarError('refused', t(key));
const codeOf = (err) => (err && err.calendar ? err.code : err && err.oauth && err.code === 'invalid_grant' ? 'signin' : 'error');
const badTimes = (start, end) => !Number.isFinite(start) || !Number.isFinite(end) || end <= start;
function unique(events) {
  const seen = new Map(); for (const e of events) seen.set(`${e.calendarId}\n${e.eventId}`, e);
  return [...seen.values()].sort((a, b) => a.start - b.start);
}
function dropEvent(store, acc, cache, event) {
  cache.events = cache.events.filter((e) => !sameEvent(e, event));
  store.persist(acc.id); store.emit('updated');
}
function setResponse(e, response) { e.response = response; for (const a of e.attendees || []) if (a.self) a.response = response; }
function apart(answer) { // a provider's answer to a change, apart from what the write did (written, from CalDAV), which only restamp() reads
  if (!answer || !Object.hasOwn(answer, 'written')) return { event: answer, written: null };
  const { written, ...event } = answer; return { event, written };
}
const filled = (e) => ({
  ...e, uid: e.uid ?? null, originalStart: e.originalStart ?? null, recurring: typeof e.recurring === 'boolean' ? e.recurring : Boolean(e.seriesId),
  reminders: e.reminders ?? null, visibility: VISIBILITIES.has(e.visibility) ? e.visibility : 'default', bookingId: e.bookingId ?? null,
  canInvite: e.canInvite === 'add' || e.canInvite === 'edit' ? e.canInvite : false, canMove: e.canMove === true, conference: e.conference ?? null, busy: typeof e.busy === 'boolean' ? e.busy : true
});
function cleanRule(text) {
  const bad = () => calendarError('invalid', t('errors.calendar.invalidRule'));
  if (typeof text !== 'string' || !text.trim() || text.length > 500) throw bad();
  const rule = text.trim().toUpperCase(); const parts = rule.split(';');
  const seen = new Map();
  for (const part of parts) {
    const m = /^([A-Z]+)=([A-Z0-9,+-]+)$/.exec(part);
    if (!m || !RULE_VALUES[m[1]] || seen.has(m[1]) || !RULE_VALUES[m[1]].test(m[2])) throw bad();
    seen.set(m[1], m[2]);
  }
  // RFC 5545 allows only one of COUNT and UNTIL, and BYSETPOS picks from the days another part names.
  if (!parts[0].startsWith('FREQ=') || (seen.has('COUNT') && seen.has('UNTIL')) || (seen.has('BYSETPOS') && !seen.has('BYDAY') && !seen.has('BYMONTHDAY'))) throw bad();
  return rule;
}
function cleanGuests(g) {
  const bad = () => calendarError('invalid', t('errors.calendar.invalidGuests'));
  if (!plain(g)) throw bad();
  const address = (a) => {
    const s = typeof a === 'string' ? a.trim().toLowerCase() : '';
    if (!s || s.length > 320 || !ADDRESS.test(s)) throw bad();
    return s;
  };
  const out = {};
  if (g.add !== undefined) {
    if (!Array.isArray(g.add) || g.add.length > 100) throw bad();
    const seen = new Set(); out.add = [];
    for (const a of g.add) {
      if (!plain(a)) throw bad();
      const addr = address(a.address);
      if (!seen.has(addr) && seen.add(addr)) out.add.push({ address: addr, name: typeof a.name === 'string' ? a.name.replace(CONTROL, ' ').trim().slice(0, 200) : '', optional: a.optional === true });
    }
  }
  if (g.remove !== undefined) { if (!Array.isArray(g.remove) || g.remove.length > 100) throw bad(); out.remove = [...new Set(g.remove.map(address))]; }
  if (g.optional !== undefined) {
    if (!plain(g.optional) || Object.keys(g.optional).length > 100) throw bad();
    out.optional = {};
    for (const [k, v] of Object.entries(g.optional)) { if (typeof v !== 'boolean') throw bad(); out.optional[address(k)] = v; }
  }
  return out;
}
function cleanReminders(r, allDay) { // minutes before the start, up to 4 weeks; below zero only on all-day events, from that day's midnight (09:00 is -540)
  const bad = () => calendarError('invalid', t('errors.calendar.invalidReminders'));
  if (!plain(r) || typeof r.useDefault !== 'boolean' || !Array.isArray(r.overrides) || r.overrides.length > 5) throw bad();
  const overrides = r.overrides.map((o) => {
    if (!plain(o) || !METHODS.has(o.method) || !Number.isInteger(o.minutes) || o.minutes < -1439 || o.minutes > 40320 || (o.minutes < 0 && !allDay)) throw bad();
    return { method: o.method, minutes: o.minutes };
  });
  return { useDefault: r.useDefault, overrides };
}
const matches = (e, needle) => [e.title, e.location, e.description, ...(e.attendees || []).flatMap((a) => [a.name, a.address])].some((s) => String(s || '').toLowerCase().includes(needle));
function exclusion(exclude) {
  const x = plain(exclude) ? exclude : {};
  const bookings = x.bookings === 'all' ? 'all' : new Set(Array.isArray(x.bookings) ? x.bookings : []); const ids = new Set(Array.isArray(x.ids) ? x.ids : []);
  return (e) => ids.has(e.id) || Boolean(e.bookingId && (bookings === 'all' || bookings.has(e.bookingId)));
}
function onlyGuests(e, input) { // texts compare as clean() leaves them: invitations from other calendars often end their title with a space
  const times = input.allDay ? e.allDay && input.startDate === e.startDate && input.endDate === e.endDate : !e.allDay && input.start === e.start && input.end === e.end;
  const same = (k) => input[k] === undefined || input[k] === e[k]; const text = (v, max) => String(v || '').slice(0, max);
  const texts = input.title === text(e.title, 1000).trim() && input.location === text(e.location, 1000).trim() && input.description === text(e.description, 20000);
  return times && texts && input.recurrence === undefined && input.reminders === undefined && input.addMeet === undefined && ['timeZone', 'busy', 'visibility'].every(same);
}
function oncePerAccount(failed) { const seen = new Set(); return failed.filter((f) => !seen.has(f.accountId) && seen.add(f.accountId)); }
class Calendars extends EventEmitter {
  constructor({ engine, fetchImpl = null }) {
    super();
    Object.assign(this, { engine, dataDir: engine.dataDir, fetch: fetchImpl || ((...args) => fetch(...args)) });
    Object.assign(this, { providers: new Map(), caches: new Map(), queues: new Map(), loading: new Map(), saveTimers: new Map(), memos: new Map(), found: new Map(), conferenceDelays: CONFERENCE_DELAYS });
    engine.on('account-removed', (acc) => this.forget(acc));
    engine.on('calendar-changed', (acc) => { this.forget(acc); this.emit('updated'); });
  }
  kind(acc) {
    if (acc.type === 'demo') return 'demo';
    if (acc.type === 'imap' && acc.auth !== 'oauth2' && acc.caldav && acc.caldav.url) return 'caldav';
    if (acc.provider !== 'google') return null;
    const scopes = acc.auth === 'oauth2' ? acc.scopes || [] : [];
    return CALENDAR_SCOPES.every((s) => scopes.includes(s)) ? 'google' : 'reconnect';
  }
  provider(acc) {
    const kind = this.kind(acc);
    if (kind !== 'demo' && kind !== 'google' && kind !== 'caldav') return null;
    const key = `${acc.id}:${kind}`;
    if (this.providers.has(key)) return this.providers.get(key);
    let p;
    if (kind === 'demo') p = new DemoCalendar(path.join(this.dataDir, 'demo-calendar.json'), acc);
    else if (kind === 'google') p = new GoogleCalendar({ token: () => this.engine.accessToken(this.engine.account(acc.id)), fetchImpl: this.fetch, timeZone: () => pcZone() });
    else {
      const current = () => this.engine.account(acc.id); const { url } = acc.caldav;
      p = new CalDavCalendar({
        url, home: acc.caldav.home || null,
        credentials: () => { // no password for a server Server settings no longer name, so a request never reaches the old server
          const now = current();
          if (!now.caldav || now.caldav.url !== url) throw calendarError('reconfigured', t('errors.caldav.reconfigured'));
          return { user: (now.imap && now.imap.user) || now.email, password: this.engine.credentials(now) };
        },
        addresses: () => this.engine.identities(current()).map((i) => i.address),
        onHome: (home) => this.engine.setCalDavHome(acc.id, home, url), fetchImpl: this.fetch,
        invites: () => this.engine.accounts.find((a) => a.id === acc.id)?.caldavInvites ?? null, // as Server settings say; null: the server's
        timeZone: () => pcZone()
      });
    }
    return this.providers.set(key, p).get(key);
  }
  accounts() { return this.engine.accounts.filter((a) => this.kind(a)); }
  publicAccount(acc) {
    const kind = this.kind(acc);
    const cache = kind === 'reconnect' ? null : this.cache(acc.id);
    const error = cache && cache.error;
    const state = kind === 'reconnect' || (error && (error.code === 'signin' || error.code === 'auth')) ? 'reconnect' : error ? 'error' : 'ready';
    return {
      id: acc.id, email: acc.email, name: acc.name || '', color: acc.color, kind, state, error: error || null, loading: this.loading.has(acc.id),
      syncedAt: (cache && cache.syncedAt) || null, calendars: cache ? cache.calendars.map((c) => this.publicCalendar(acc, c, cache.calendars)) : []
    };
  }
  choices() {
    const c = (this.engine.settings && this.engine.settings.calendar) || {};
    return { visible: plain(c.visible) ? c.visible : {}, availability: plain(c.availability) ? c.availability : {}, colors: plain(c.colors) ? c.colors : {} };
  }
  publicCalendar(acc, cal, calendars = this.caches?.get(acc.id)?.calendars || [cal]) {
    const { id, name, primary, writable, selected } = cal;
    const own = primary && acc.name && name.toLowerCase() === String(acc.email).toLowerCase();
    const kind = this.kind(acc); const key = calendarKey(acc.id, id);
    const choices = this.choices(); const owned = typeof cal.owned === 'boolean' ? cal.owned : kind === 'demo' ? DEMO_OWNED.has(id) : Boolean(primary);
    const providerColor = typeof cal.color === 'string' && HEX.test(cal.color) ? cal.color.toLowerCase() : null;
    const defaultColor = providerColor || paletteColor(acc, calendars, cal); const chosen = choices.colors[key];
    const invites = kind === 'google' ? 'provider' : kind !== 'caldav' ? 'none' : cal.invites === 'provider' || cal.invites === 'none' ? cal.invites : cal.scheduling === true ? 'provider' : 'none';
    return {
      id, name: own ? acc.name : name, primary, writable, selected, color: typeof chosen === 'string' && HEX.test(chosen) ? chosen : defaultColor, providerColor, defaultColor,
      conference: kind === 'google' && cal.conference === true, invites, timeZone: cal.timeZone || null,
      defaultReminders: Array.isArray(cal.defaultReminders) ? cal.defaultReminders : [], owned, mine: mineOf(acc, cal, kind),
      availability: typeof choices.availability[key] === 'boolean' ? choices.availability[key] : Boolean(writable && (primary || owned)),
      visible: typeof choices.visible[key] === 'boolean' ? choices.visible[key] : Boolean(selected)
    };
  }
  publicEvent(acc, e) {
    const out = { ...filled(e), id: encodeId(acc.id, e.calendarId, e.eventId), accountId: acc.id };
    if (out.canInvite && this.invitesOf(acc, e.calendarId) !== 'provider') out.canInvite = false;
    return out;
  }
  invitesOf(acc, calendarId) {
    const kind = this.kind(acc);
    if (kind === 'google') return 'provider';
    if (kind !== 'caldav') return 'none';
    const cal = ((this.caches.get(acc.id) || {}).calendars || []).find((c) => c.id === calendarId);
    return cal ? this.publicCalendar(acc, cal).invites : 'none';
  }
  grant(id) { return this.engine.grant(id); }
  reconnected(id) {
    for (const key of this.providers.keys()) if (key.startsWith(`${id}:`)) this.providers.delete(key);
    this.dropMemos(id);
    const cache = this.caches.get(id); if (cache) Object.assign(cache, { error: null, failedAt: null });
    this.emit('updated');
    this.syncAccount(id).catch(() => {});
  }
  forget(acc) {
    const id = acc.id;
    for (const key of this.providers.keys()) if (key.startsWith(`${id}:`)) this.providers.delete(key);
    this.caches.delete(id); this.dropMemos(id);
    clearTimeout(this.saveTimers.get(id)); this.saveTimers.delete(id);
    fs.rmSync(this.file(id), { force: true });
    if (acc.type === 'demo') fs.rmSync(path.join(this.dataDir, 'demo-calendar.json'), { force: true });
  }
  file(id) { return path.join(this.dataDir, 'calendar', `${id}.json`); }
  cache(id) {
    if (!this.caches.has(id)) {
      let saved = null;
      try { saved = JSON.parse(fs.readFileSync(this.file(id), 'utf8')); } catch (_) {} // never opened, or damaged: start empty
      this.caches.set(id, { calendars: [], events: [], range: null, view: null, fetched: [], syncedAt: null, error: null, failedAt: null, ...(saved || {}) });
      for (const e of this.caches.get(id).events) if (e.canDelete === undefined) e.canDelete = Boolean(e.canEdit); // from before canDelete
    }
    return this.caches.get(id);
  }
  persist(id) {
    clearTimeout(this.saveTimers.get(id));
    this.saveTimers.set(id, setTimeout(() => { this.saveTimers.delete(id); this.write(id); }, 250));
  }
  write(id) { const cache = this.caches.get(id); if (cache) writeJson(this.file(id), cache); }
  flush() { for (const [id, timer] of this.saveTimers) { clearTimeout(timer); this.write(id); } this.saveTimers.clear(); }
  queue(id, job) { // one job at a time per account, so a sync, a view, a read and a change never fetch over each other
    const run = (this.queues.get(id) || Promise.resolve()).then(job, job); this.queues.set(id, run.catch(() => {}));
    return run;
  }
  fetching(id, job) {
    this.loading.set(id, (this.loading.get(id) || 0) + 1);
    return this.queue(id, job).finally(() => {
      const n = this.loading.get(id) - 1;
      if (n > 0) this.loading.set(id, n); else this.loading.delete(id);
      this.emit('updated');
    });
  }
  view({ start, end }) {
    const out = { accounts: [], events: [] };
    for (const acc of this.accounts()) {
      if (this.kind(acc) !== 'reconnect') {
        const cache = this.cache(acc.id); cache.view = { start, end };
        const waiting = this.loading.has(acc.id) || (cache.failedAt && Date.now() - cache.failedAt < RETRY_AFTER);
        if (!covers(cache.range, start, end) && !waiting) this.ensure(acc.id, start, end).catch(() => {});
        for (const e of cache.events) if (overlaps(e, start, end)) out.events.push(this.publicEvent(acc, e));
      }
      out.accounts.push(this.publicAccount(acc));
    }
    return out;
  }
  list() { return this.accounts().map((acc) => this.publicAccount(acc)); }
  ensure(id, start, end) { return this.fetching(id, () => this.fill(id, start, end)); }
  async fill(id, start, end) {
    const acc = this.engine.accounts.find((a) => a.id === id); const p = acc && this.provider(acc);
    if (!p) return;
    const cache = this.cache(id); if (covers(cache.range, start, end)) return;
    const grant = this.grant(id);
    try {
      const calendars = cache.calendars.length && cache.range ? cache.calendars : await p.calendars();
      const r = cache.range; const stretch = Boolean(r && start < r.end + NEAR && end > r.start - NEAR);
      const range = stretch ? { start: Math.min(r.start, start - PAD), end: Math.max(r.end, end + PAD) } : { start: start - PAD, end: end + PAD };
      const windows = !stretch ? [range] : [range.start < r.start && { start: range.start, end: r.start }, range.end > r.end && { start: r.end, end: range.end }].filter(Boolean);
      const fetched = [];
      for (const w of windows) fetched.push({ w, events: await this.fetchEvents(p, calendars, w) });
      const at = Date.now(); cache.calendars = calendars;
      if (!stretch) cache.events = [];
      for (const { w, events } of fetched) this.merge(cache, w, events);
      cache.fetched = [...(stretch ? cache.fetched || [] : []), ...windows.map((w) => ({ start: w.start, end: w.end, at }))].slice(-FETCHED_MAX);
      Object.assign(cache, { range, syncedAt: cache.syncedAt || Date.now(), error: null, failedAt: null });
    } catch (err) { this.failed(acc, cache, err, grant); throw err; } finally { this.persist(id); }
  }
  async fetchEvents(p, calendars, w) { // two days more each side: Google filters all-day events by the calendar's zone, a day off from the PC's at worst
    const lists = await Promise.all(calendars.map((cal) => p.events(cal, w.start - 2 * DAY, w.end + 2 * DAY)));
    return lists.flat().filter((e) => finite(e) && overlaps(e, w.start, w.end));
  }
  merge(cache, w, events) { cache.events = unique([...cache.events.filter((e) => !overlaps(e, w.start, w.end)), ...events]); }
  failed(acc, cache, err, grant = this.grant(acc.id)) { // grant: the sign-in count at the request's start; an older grant's failure can't undo a new one
    const stale = grant !== this.grant(acc.id); const code = codeOf(err);
    if (stale && (code === 'scope' || code === 'signin' || code === 'auth')) return;
    if (code === 'scope') {
      this.engine.setScopes(acc.id, (acc.scopes || []).filter((s) => !CALENDAR_SCOPES.includes(s)));
      cache.error = null; return;
    }
    cache.error = { code, message: (err && err.message) || String(err), url: (err && err.url) || null }; cache.failedAt = Date.now();
  }
  failure(acc, err) {
    const code = codeOf(err);
    return { accountId: acc.id, email: acc.email, code: ['reconnect', 'auth', 'scope', 'signin'].includes(code) ? 'reconnect' : code };
  }
  // lastKnown (the reminder runner): an account that can't be read gives its cached events too.
  async read({ start, end, calendars = null, maxAgeMs = MEMO_AGE, lastKnown = false } = {}) {
    if (badTimes(start, end)) throw calendarError('invalid', t('errors.calendar.invalidTimes'));
    const wanted = Array.isArray(calendars) ? new Set(calendars) : null; const age = typeof maxAgeMs === 'number' && maxAgeMs >= 0 ? maxAgeMs : MEMO_AGE;
    const events = []; const failed = [];
    await Promise.all(this.accounts().map(async (acc) => {
      if (wanted && ![...wanted].some((k) => k.startsWith(`${acc.id}\n`))) return;
      if (!wanted && this.mailOnly(acc)) return; // nothing to read; one that lost its calendar fails below
      try { for (const e of await this.readAccount(acc, start, end, wanted, age)) events.push(this.publicEvent(acc, e)); } catch (err) {
        failed.push(this.failure(acc, err));
        if (lastKnown) for (const e of this.cache(acc.id).events) if (overlaps(e, start, end) && (!wanted || wanted.has(calendarKey(acc.id, e.calendarId)))) events.push(this.publicEvent(acc, e));
      }
    }));
    events.sort((a, b) => a.start - b.start || a.end - b.end);
    return { events, failed };
  }
  async readAccount(acc, start, end, wanted, age) {
    if (this.kind(acc) === 'reconnect' || this.publicAccount(acc).state === 'reconnect') throw calendarError('reconnect', t('errors.calendar.signIn'));
    const p = this.provider(acc); if (!p) return [];
    const cache = this.cache(acc.id); const mine = (e) => !wanted || wanted.has(calendarKey(acc.id, e.calendarId));
    const fresh = () => { // strictly younger, so maxAgeMs 0 always reads again, and only while no read since knows better
      const at = this.fetchedAt(cache, start, end); if (at === null || Date.now() - at >= age) return false;
      return ![...(this.memos.get(acc.id) || new Map()).values()].some((list) => list.some((m) => m.at >= at && m.start < end && m.end > start));
    };
    const cached = () => (!cache.error && cache.calendars.length && covers(cache.range, start, end) && fresh() ? cache.events.filter((e) => overlaps(e, start, end) && mine(e)) : null);
    const hit = cached(); if (hit) return hit;
    return this.queue(acc.id, async () => {
      const now = cached(); if (now) return now;
      const cals = (await this.calendarsFor(acc, p, cache)).filter((c) => !wanted || wanted.has(calendarKey(acc.id, c.id)));
      const memo = this.memo(acc.id); const at = Date.now();
      const out = []; const missing = [];
      for (const cal of cals) {
        const kept = (memo.get(cal.id) || []).find((m) => m.start <= start && m.end >= end && at - m.at < age);
        if (kept) out.push(...kept.events.filter((e) => overlaps(e, start, end)));
        else missing.push(cal);
      }
      const lists = await Promise.all(missing.map((cal) => p.events(cal, start - 2 * DAY, end + 2 * DAY))); // as fetchEvents
      missing.forEach((cal, i) => {
        const events = lists[i].filter((e) => finite(e) && overlaps(e, start, end));
        const kept = (memo.get(cal.id) || []).filter((m) => at - m.at <= MEMO_KEEP).slice(-(MEMO_RANGES - 1));
        memo.set(cal.id, [...kept, { start, end, at, events }]);
        out.push(...events);
      });
      return out;
    });
  }
  memo(id) { if (!this.memos.has(id)) this.memos.set(id, new Map()); return this.memos.get(id); }
  fetchedAt(cache, start, end) {
    let from = start; let at = Infinity;
    for (const f of (cache.fetched || []).filter((f) => f.start < end && f.end > start).sort((a, b) => a.start - b.start)) {
      if (f.start > from) return null;
      from = Math.max(from, f.end); at = Math.min(at, f.at);
    }
    return from >= end ? at : null;
  }
  mailOnly(acc) { return this.kind(acc) === 'reconnect' && !this.cache(acc.id).calendars.length; }
  async calendarsFor(acc, p, cache) {
    if (cache.calendars.length) return cache.calendars;
    const cals = await p.calendars(); cache.calendars = cals;
    this.persist(acc.id);
    return cals;
  }
  async loadCalendars() {
    const failed = [];
    await Promise.all(this.accounts().map(async (acc) => {
      const p = this.provider(acc); const cache = p ? this.cache(acc.id) : null;
      if (!p || cache.calendars.length) return;
      try { await this.queue(acc.id, () => this.calendarsFor(acc, p, cache)); } catch (err) { failed.push(this.failure(acc, err)); }
    }));
    return failed;
  }
  async availabilitySet() {
    const failed = await this.loadCalendars(); const keys = [];
    for (const acc of this.accounts()) {
      if (failed.some((f) => f.accountId === acc.id)) continue;
      const counted = this.cache(acc.id).calendars.filter((c) => this.publicCalendar(acc, c).availability);
      if (this.kind(acc) !== 'reconnect') keys.push(...counted.map((c) => calendarKey(acc.id, c.id)));
      else if (counted.length) failed.push(this.failure(acc, calendarError('reconnect', t('errors.calendar.signIn'))));
    }
    return { keys, failed };
  }
  span(e, timeZone) {
    if (e.allDay && e.startDate && e.endDate) {
      try { return [zonedInstant(e.startDate, '00:00', timeZone), zonedInstant(e.endDate, '00:00', timeZone)]; } catch (_) {} // damaged: the cached moments do
    }
    return [e.start, e.end];
  }
  async busyTimes({ start, end, calendars = null, timeZone, exclude = {}, maxAgeMs } = {}) {
    if (!isZone(timeZone)) throw calendarError('invalid', t('errors.calendar.invalidZone'));
    if (badTimes(start, end)) throw calendarError('invalid', t('errors.calendar.invalidTimes'));
    const set = Array.isArray(calendars) ? { keys: calendars, failed: [] } : await this.availabilitySet();
    const read = await this.read({ start: start - DAY, end: end + DAY, calendars: set.keys, maxAgeMs }); // a day wider for all-day dates in another zone
    const skip = exclusion(exclude);
    const intervals = []; const allDay = [];
    for (const e of read.events) {
      if (skip(e)) continue;
      const [s, en] = this.span(e, timeZone); if (!(s < end && en > start)) continue;
      if (e.allDay) allDay.push({ id: e.id, accountId: e.accountId, calendarId: e.calendarId, startDate: e.startDate, endDate: e.endDate, title: e.title, busy: isBusy(e) });
      if (isBusy(e) && en > s) intervals.push([Math.max(s, start), Math.min(en, end)]);
    }
    return { intervals: mergeIntervals(intervals), allDay, failed: oncePerAccount([...set.failed, ...read.failed]) };
  }
  async conflicts({ start, end, exclude = [] } = {}) {
    const set = await this.availabilitySet(); const read = await this.read({ start, end, calendars: set.keys, maxAgeMs: MEMO_KEEP });
    const skip = new Set(exclude);
    const events = read.events.filter((e) => !skip.has(e.id) && isBusy(e) && e.end > e.start && overlaps(e, start, end)).slice(0, CONFLICTS_MAX)
      .map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end, allDay: e.allDay }));
    return { events, failed: oncePerAccount([...set.failed, ...read.failed]) };
  }
  async search(query) { // Google searches a year back and ahead itself; other calendars are read from 30 days back to 180 ahead and searched here
    const q = typeof query === 'string' ? query.trim() : '';
    if (!q || q.length > 200) throw calendarError('invalid', t('errors.calendar.invalidQuery'));
    const needle = q.toLowerCase(); const now = Date.now();
    const events = []; const failed = [];
    await Promise.all(this.accounts().map(async (acc) => {
      try {
        if (this.kind(acc) === 'reconnect') throw calendarError('reconnect', t('errors.calendar.signIn'));
        const p = this.provider(acc); if (!p) return;
        if (typeof p.search !== 'function') {
          for (const e of await this.readAccount(acc, now - 30 * DAY, now + 180 * DAY, null, MEMO_AGE)) if (matches(e, needle)) events.push(this.publicEvent(acc, e));
          return;
        }
        const cache = this.cache(acc.id);
        const found = await this.queue(acc.id, async () => {
          const cals = await this.calendarsFor(acc, p, cache);
          return (await Promise.all(cals.map((cal) => p.search(cal, q, now - SEARCH_YEAR, now + SEARCH_YEAR)))).flat();
        });
        this.found.set(acc.id, { at: Date.now(), events: found });
        for (const e of found) events.push(this.publicEvent(acc, e));
      } catch (err) { failed.push(this.failure(acc, err)); }
    }));
    events.sort((a, b) => a.start - b.start);
    return { events: events.slice(0, SEARCH_MAX), failed };
  }
  syncAccount(id) {
    const acc = this.engine.accounts.find((a) => a.id === id); if (!acc || !this.provider(acc)) return Promise.resolve();
    const cache = this.cache(id); if (!cache.range && !cache.view) return Promise.resolve();
    return this.fetching(id, async () => {
      const p = this.provider(acc); if (!p) return;
      const grant = this.grant(id); let range = cache.range;
      if (!range || range.end - range.start > MAX_SYNC) {
        const v = cache.view || { start: Date.now(), end: Date.now() + 7 * DAY };
        range = { start: v.start - PAD, end: v.end + PAD };
      }
      try {
        const calendars = await p.calendars(); const events = await this.fetchEvents(p, calendars, range);
        const at = Date.now();
        Object.assign(cache, { calendars, range, events: [], fetched: [{ start: range.start, end: range.end, at }], syncedAt: at, error: null, failedAt: null });
        this.merge(cache, range, events); this.dropMemos(id);
      } catch (err) { this.failed(acc, cache, err, grant); throw err; } finally { this.persist(id); }
    }).then(() => { this.emit('synced', { accountId: id }); });
  }
  syncedEvents(accountId, window) {
    const acc = this.engine.accounts.find((a) => a.id === accountId); const cache = this.caches.get(accountId);
    if (!acc || !cache?.range || cache.error) return null;
    const start = Math.max(window.start, cache.range.start); const end = Math.min(window.end, cache.range.end);
    return start >= end ? null : { start, end, events: cache.events.filter((e) => overlaps(e, start, end)).map((e) => this.publicEvent(acc, e)) };
  }
  async syncAll() {
    const errors = [];
    await Promise.all(this.accounts().map((a) => this.syncAccount(a.id).catch((err) => errors.push(`${a.email}: ${err.message}`))));
    if (errors.length) throw new Error(errors.join('\n'));
  }
  locate(id) {
    const { accountId, calendarId, eventId } = decodeId(id);
    const acc = this.engine.accounts.find((a) => a.id === accountId); const p = acc && this.provider(acc);
    if (!p) throw calendarError('not_found', t('errors.calendar.notFound'));
    const cache = this.cache(accountId); const cal = cache.calendars.find((c) => c.id === calendarId);
    const event = cache.events.find((e) => e.calendarId === calendarId && e.eventId === eventId);
    if (!cal || !event) throw calendarError('not_found', t('errors.calendar.notFound'));
    return { acc, p, cache, cal, event };
  }
  locateAnswerable(id) {
    try { return this.locate(id); } catch (err) {
      const { accountId, calendarId, eventId } = decodeId(id);
      const acc = this.engine.accounts.find((a) => a.id === accountId); const cache = acc && this.provider(acc) ? this.cache(accountId) : null;
      const cal = cache && cache.calendars.find((c) => c.id === calendarId);
      const event = cal && this.recent(accountId, calendarId, (x) => x.calendarId === calendarId && x.eventId === eventId);
      if (!event) throw err;
      return { acc, p: this.provider(acc), cache, cal, event };
    }
  }
  clean(input) { // checked again: it comes from the renderer; newer fields are copied only when given, so a change keeps missing ones
    const text = (v, max) => (typeof v === 'string' ? v : '').slice(0, max);
    const out = { title: text(input.title, 1000).trim(), location: text(input.location, 1000).trim(), description: text(input.description, 20000), allDay: input.allDay === true };
    const date = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(localDay(d));
    if (out.allDay) {
      if (!date(input.startDate) || !date(input.endDate) || input.endDate <= input.startDate) throw calendarError('invalid', t('errors.calendar.invalidTimes'));
      Object.assign(out, { startDate: input.startDate, endDate: input.endDate });
    } else {
      const start = Number(input.start); const end = Number(input.end);
      if (badTimes(start, end)) throw calendarError('invalid', t('errors.calendar.invalidTimes'));
      Object.assign(out, { start, end });
    }
    if (input.timeZone !== undefined && !isZone(input.timeZone)) throw calendarError('invalid', t('errors.calendar.invalidZone'));
    if (input.timeZone !== undefined) out.timeZone = input.timeZone;
    if (input.guests !== undefined) out.guests = cleanGuests(input.guests);
    if (input.recurrence !== undefined) out.recurrence = input.recurrence === null ? null : cleanRule(input.recurrence);
    if (input.reminders !== undefined) out.reminders = cleanReminders(input.reminders, out.allDay);
    if (typeof input.busy === 'boolean') out.busy = input.busy;
    if (VISIBILITIES.has(input.visibility)) out.visibility = input.visibility;
    if (typeof input.addMeet === 'boolean') out.addMeet = input.addMeet;
    return out;
  }
  async change(acc, cache, event, job) {
    let grant = this.grant(acc.id);
    try { return await this.queue(acc.id, () => { grant = this.grant(acc.id); return job(); }); } catch (err) {
      if (err && err.code === 'not_found' && event) dropEvent(this, acc, cache, event);
      if (err && err.code === 'scope') { this.failed(acc, cache, err, grant); this.emit('updated'); }
      throw err;
    } finally { this.dropMemos(acc.id); } // whatever was read outside the view may be out of date now
  }
  // A provider with a newer version than etag refuses and the cache gets it; an event cached without one counts as changed.
  async unlessChanged(acc, p, cache, cal, event, etag, job, { series = false } = {}) {
    try {
      if (p.versioned && !etag) throw calendarError('changed', t('errors.calendar.changed'));
      return await job();
    } catch (err) {
      if (!err || err.code !== 'changed') throw err;
      let latest;
      try { latest = await p.get(cal, event.eventId); } catch (gone) {
        if (gone && gone.code === 'not_found' && series) { dropEvent(this, acc, cache, event); throw err; }
        throw gone && gone.code === 'not_found' ? gone : err; // deleted meanwhile is the news; other failures change nothing
      }
      this.store(acc, cache, latest, event); // only this occurrence: the others keep theirs, so a change to them says so too
      throw err;
    }
  }
  async seriesVersion(p, cal, event, etag, seriesEtag) {
    if (seriesEtag) return seriesEtag;
    if (p.versionedSeries && etag) return etag;
    if (typeof p.series !== 'function') return null;
    try { return (await p.series(cal, event)).etag || null; } catch (err) { if (err && err.code === 'not_found') return null; throw err; }
  }
  async refetch(acc, p, cache, ids) {
    const range = cache.range; if (!range) return;
    const cals = cache.calendars.filter((c) => ids.includes(c.id));
    try {
      const events = await this.fetchEvents(p, cals, range);
      cache.events = unique([...cache.events.filter((x) => !ids.includes(x.calendarId)), ...events]);
    } catch (_) { Object.assign(cache, { range: null, fetched: [] }); }
    this.persist(acc.id);
  }
  event(id) { // an id made on another computer (a synced meeting's event) names that computer's account: then one with the calendar
    const { accountId, calendarId, eventId } = decodeId(id);
    const match = (x) => x.calendarId === calendarId && x.eventId === eventId;
    const own = this.engine.accounts.find((a) => a.id === accountId);
    for (const acc of own ? [own] : this.engine.accounts.filter((a) => this.cache(a.id).calendars.some((c) => c.id === calendarId))) {
      const e = this.provider(acc) && (this.cache(acc.id).events.find(match) || this.recent(acc.id, calendarId, match));
      if (e) return this.publicEvent(acc, e);
    }
    return null;
  }
  recent(accountId, calendarId, match) {
    const now = Date.now();
    for (const m of ((this.memos.get(accountId) || new Map()).get(calendarId) || []).slice().reverse()) {
      const hit = now - m.at <= MEMO_KEEP && m.events.find(match); if (hit) return hit;
    }
    const searched = this.found.get(accountId); return (searched && now - searched.at <= MEMO_KEEP && searched.events.find(match)) || null;
  }
  // Only an event where me is the calendar's own guest counts, and only one its organizer stands for (a forged UID can't).
  async findInvite({ uid, start, end, rid = null, accountId = null, me = null, organizer = null }) {
    if (!uid || !Number.isFinite(start)) return null;
    const at = Number.isFinite(rid) ? rid : start;
    const { events } = await this.read({ start: Math.min(at, start) - DAY, end: Math.max(Number.isFinite(end) ? end : start, at) + DAY });
    const address = me ? String(me).toLowerCase() : null; const by = String(organizer || '').toLowerCase();
    const same = events.filter((e) => e.uid === uid && String((e.organizer && e.organizer.address) || '').toLowerCase() === by)
      .filter((e) => (address ? (e.attendees || []).some((a) => a.self && String(a.address).toLowerCase() === address) : accountId && e.accountId === accountId))
      .sort((a, b) => (b.accountId === accountId) - (a.accountId === accountId));
    if (Number.isFinite(rid)) return same.find((e) => e.originalStart === rid || (!e.seriesId && e.start === rid)) || null;
    return same.find((e) => !e.seriesId || e.start === start) || same[0] || null;
  }
  dropMemos(id) { this.memos.delete(id); this.found.delete(id); }
  store(acc, cache, event, replaces = null) {
    cache.events = cache.events.filter((e) => !sameEvent(e, replaces || event)).concat(event).sort((a, b) => a.start - b.start);
    this.dropMemos(acc.id); this.persist(acc.id);
    this.emit('updated');
    return this.publicEvent(acc, event);
  }
  restamp(p, cache, event, written) { // #53: where a series is one object with one version (CalDAV), occurrences at the replaced version move to the new one
    const fresh = new Set(); const { etag, replaced, occurrences } = written || {};
    if (!p.versionedSeries || !replaced || !etag || replaced === etag) return fresh;
    const behind = cache.events.filter((e) => inScope(e, event, true) && e.etag === replaced); if (!behind.length) return fresh;
    if (typeof occurrences !== 'function') { for (const e of behind) e.etag = etag; return fresh; }
    let latest; // occurrences Rukoo can't work out, such as a series too long to step through, keep their version
    try { latest = occurrences(Math.min(...behind.map((e) => e.start)) - DAY, Math.max(...behind.map((e) => e.end)) + DAY); } catch (_) { return fresh; }
    const read = new Map(latest.map((e) => [e.eventId, e]));
    cache.events = cache.events.map((e) => {
      if (!behind.includes(e) || !read.has(e.eventId)) return e;
      const next = read.get(e.eventId); fresh.add(next);
      return next;
    }).sort((a, b) => a.start - b.start);
    return fresh;
  }
  changed(acc, calendarId, kind, scope, event, previous) { this.emit('changed', { accountId: acc.id, calendarId, kind, scope, event, previous }); }
  watchConference(acc, cal, e) {
    if (!e || !e.conference || !e.conference.pending) return;
    const delays = [...this.conferenceDelays]; let waited = 0;
    const next = () => {
      if (!delays.length) return;
      const at = delays.shift();
      const timer = setTimeout(() => {
        const p = this.provider(acc); if (!p) return;
        this.queue(acc.id, async () => {
          const cache = this.caches.get(acc.id); if (!cache || !cache.events.some((x) => sameEvent(x, e))) return;
          let latest;
          try { latest = await p.get(cal, e.eventId); } catch (_) { next(); return; }
          this.store(acc, cache, latest);
          if (latest.conference && latest.conference.pending) next();
        });
      }, Math.max(0, at - waited));
      waited = at; if (timer.unref) timer.unref();
    };
    next();
  }
  checkChange(acc, cal, e, input, scope) {
    const calendar = this.publicCalendar(acc, cal);
    if (hasGuests(input.guests)) {
      if (calendar.invites !== 'provider') throw refused('errors.calendar.noGuests');
      if (!e.canInvite) throw refused(e.moreAttendees ? 'errors.calendar.guestListPartial' : 'errors.calendar.notOrganizer');
      if (e.canInvite === 'add' && ((input.guests.remove || []).length || Object.keys(input.guests.optional || {}).length)) throw refused('errors.calendar.notOrganizer');
    }
    if (input.addMeet === true && !calendar.conference && !e.conference) throw refused('errors.calendar.noMeet');
    if (input.recurrence !== undefined && e.seriesId && scope === 'one') throw refused('errors.calendar.ruleKept');
    if (scope === 'following' && e.organizer && !e.organizer.self) throw refused('errors.calendar.notOrganizer');
  }
  async create(input, { notify = false, bookingId = null, uid = null } = {}) { // bookingId and uid come from the booking service, never the renderer
    const acc = this.engine.accounts.find((a) => a.id === input.accountId); const p = acc && this.provider(acc);
    if (!p) throw calendarError('not_found', t('errors.calendar.noCalendar'));
    const cache = this.cache(acc.id); const cal = cache.calendars.find((c) => c.id === input.calendarId && c.writable);
    if (!cal) throw calendarError('read_only', t('errors.calendar.noCalendar'));
    const clean = this.clean(input);
    if (typeof input.id === 'string' && /^[a-v0-9]{5,1024}$/.test(input.id)) clean.id = input.id; // Google's own id format
    const booking = typeof bookingId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(bookingId) ? bookingId : null;
    const icalUid = typeof uid === 'string' && uid && uid.length <= 1000 && !/[\x00-\x1f\x7f]/.test(uid) ? uid : null;
    const calendar = this.publicCalendar(acc, cal); // a booking keeps its guest in its booking record when this calendar can't invite anyone
    if (hasGuests(clean.guests) && calendar.invites !== 'provider') { if (!booking) throw refused('errors.calendar.noGuests'); delete clean.guests; }
    if (clean.addMeet === true && !calendar.conference) throw refused('errors.calendar.noMeet');
    if (clean.recurrence === null) delete clean.recurrence;
    const repeats = typeof clean.recurrence === 'string';
    const made = await this.change(acc, cache, null, async () => {
      const e = await p.create(cal, clean, { notify, bookingId: booking, uid: icalUid });
      if (repeats) await this.refetch(acc, p, cache, [cal.id]); // a new series comes back as its first event
      return e;
    });
    let out; let cached = made;
    if (repeats) {
      const series = new Set([made.seriesId, made.eventId].filter(Boolean));
      const first = cache.events.filter((e) => e.calendarId === cal.id && series.has(e.seriesId)).sort((a, b) => a.start - b.start);
      cached = first.find((e) => (clean.allDay ? e.startDate === clean.startDate : e.start === clean.start)) || first[0] || null;
      out = this.publicEvent(acc, cached || made);
      this.emit('updated');
    } else out = this.store(acc, cache, made);
    this.changed(acc, cal.id, 'create', 'one', out, null);
    this.watchConference(acc, cal, cached);
    return out;
  }
  async update(id, input, { notify = false, etag = null, scope = 'one', seriesEtag = null } = {}) {
    const { acc, p, cache, cal, event } = this.locate(id);
    const clean = this.clean(input);
    const previous = this.publicEvent(acc, event); // a guest who may invite others changes nothing but the guest list
    if (!event.canEdit && !(previous.canInvite && hasGuests(clean.guests) && onlyGuests(event, clean))) throw calendarError('read_only', t('errors.calendar.readOnly'));
    const inSeries = Boolean(event.seriesId); const which = inSeries && SCOPES.has(scope) ? scope : 'one';
    this.checkChange(acc, cal, previous, clean, which);
    if (clean.recurrence === null && !inSeries) delete clean.recurrence;
    const ruleOnSingle = !inSeries && typeof clean.recurrence === 'string';
    const one = () => this.unlessChanged(acc, p, cache, cal, event, etag, () => p.update(cal, event, clean, { notify, etag, scope: 'one', seriesEtag: null }));
    if (which === 'one' && !ruleOnSingle) {
      const { event: next, written } = apart(await this.change(acc, cache, event, one));
      this.restamp(p, cache, event, written); // first: store() then puts the changed occurrence over what restamp() left
      const out = this.store(acc, cache, next, event);
      this.changed(acc, cal.id, 'update', 'one', out, previous);
      this.watchConference(acc, cal, next);
      return out;
    }
    const made = await this.change(acc, cache, event, async () => {
      let result;
      try {
        if (ruleOnSingle) result = apart(await one()).event;
        else {
          const version = await this.seriesVersion(p, cal, event, etag, seriesEtag);
          result = await p.update(cal, event, clean, { notify, etag, scope: which, seriesEtag: version });
        }
      } catch (err) { // changed elsewhere, or a split taken back or maybe half done: show the series as it is (unsure may be unreachable)
        if (err && (err.code === 'changed' || err.code === 'split_failed' || err.code === 'unsure')) {
          await this.refetch(acc, p, cache, [cal.id]).catch((again) => { if (err.code !== 'unsure') throw again; });
          this.emit('updated');
        }
        throw err;
      }
      await this.refetch(acc, p, cache, [cal.id]);
      return result;
    });
    const found = this.occurrence(cache, cal.id, made, event, clean); const out = found ? this.publicEvent(acc, found) : null;
    this.emit('updated');
    this.changed(acc, cal.id, 'series', ruleOnSingle ? 'all' : which, out, previous);
    if (found && cache.events.includes(found)) this.watchConference(acc, cal, found);
    return out;
  }
  occurrence(cache, calendarId, made, event, input) {
    const hit = made && made.eventId && cache.events.find((e) => e.calendarId === calendarId && e.eventId === made.eventId);
    if (hit) return hit;
    const inCal = cache.events.filter((e) => e.calendarId === calendarId && (e.seriesId || e.recurring));
    const series = new Set([made && made.seriesId, made && made.eventId, event.seriesId, event.eventId].filter(Boolean));
    const atNew = (e) => (input.allDay ? e.allDay && e.startDate === input.startDate : e.start === input.start);
    return inCal.find((e) => atNew(e) && series.has(e.seriesId)) || inCal.find((e) => atNew(e) && e.title === input.title) || inCal.find(atNew) ||
      inCal.find((e) => e.start === event.start && series.has(e.seriesId)) || // nothing cached: as the provider gave it back, never a series' master
      (made && (made.seriesId || !made.recurring) && !cache.range ? made : null);
  }
  async remove(id, { notify = false, scope, series = false, etag = null, seriesEtag = null } = {}) {
    const { acc, p, cache, cal, event } = this.locate(id);
    if (!event.canDelete) throw calendarError('read_only', t('errors.calendar.readOnly'));
    const which = !event.seriesId ? 'one' : SCOPES.has(scope) ? scope : series ? 'all' : 'one';
    if (which === 'following' && event.organizer && !event.organizer.self) throw refused('errors.calendar.notOrganizer');
    const previous = this.publicEvent(acc, event);
    const opts = { notify, scope: which, series: which === 'all', etag };
    let gone = false; let result = null;
    try {
      result = await this.change(acc, cache, event, async () => {
        if (which === 'one') return this.unlessChanged(acc, p, cache, cal, event, etag, () => p.remove(cal, event, { ...opts, seriesEtag: null }));
        const version = await this.seriesVersion(p, cal, event, etag, seriesEtag);
        const job = () => p.remove(cal, event, { ...opts, seriesEtag: version });
        let done;
        try { done = await (p.versionedSeries ? this.unlessChanged(acc, p, cache, cal, event, version, job, { series: true }) : job()); } catch (err) {
          if (err && err.code === 'unsure') { await this.refetch(acc, p, cache, [cal.id]); this.dropMemos(acc.id); this.emit('updated'); }
          throw err;
        }
        await this.refetch(acc, p, cache, [cal.id]);
        return done;
      });
    } catch (err) {
      if (!err || err.code !== 'not_found') throw err;
      gone = true; // already gone, for instance after a first try whose answer got lost: deleted, as asked
    }
    const from = event.originalStart ?? event.start;
    if (which === 'one') cache.events = cache.events.filter((e) => !sameEvent(e, event));
    else if (gone || which === 'all') cache.events = cache.events.filter((e) => !inScope(e, event, true));
    else cache.events = cache.events.filter((e) => !(e.calendarId === event.calendarId && e.seriesId === event.seriesId && (e.originalStart ?? e.start) >= from));
    if (!gone && which === 'one') this.restamp(p, cache, event, result); // the rest of its series has a new version
    this.dropMemos(acc.id); this.persist(acc.id);
    this.emit('updated');
    this.changed(acc, cal.id, which === 'one' ? 'remove' : 'series', which, null, previous);
  }
  async respond(id, response, { series = false } = {}) {
    const { acc, p, cache, cal, event } = this.locateAnswerable(id);
    if (!RESPONSES.has(response)) throw calendarError('invalid', t('errors.calendar.invalidResponse'));
    if (!event.canRespond) throw calendarError('not_invited', t('errors.calendar.notInvited'));
    const written = await this.change(acc, cache, event, () => p.respond(cal, event, response, { series }));
    const fresh = this.restamp(p, cache, event, written); // an occurrence read back shows the answer stored there, maybe one given elsewhere since
    for (const e of cache.events) if (inScope(e, event, series) && e.canRespond && !fresh.has(e)) setResponse(e, response);
    if (!cache.events.includes(event)) setResponse(event, response); // an event from outside the view's stretch
    this.persist(acc.id); this.emit('updated');
    const answered = cache.events.find((e) => sameEvent(e, event)) || event;
    this.changed(acc, cal.id, 'respond', series ? 'all' : 'one', this.publicEvent(acc, answered), null);
  }
  async move(id, calendarId, { notify = false } = {}) {
    const { acc, p, cache, cal, event } = this.locate(id);
    const to = cache.calendars.find((c) => c.id === calendarId);
    if (!to || !to.writable) throw calendarError('read_only', t('errors.calendar.noCalendar'));
    const previous = this.publicEvent(acc, event); if (to.id === cal.id) return previous;
    if (!previous.canMove || typeof p.move !== 'function') throw refused('errors.calendar.cannotMove');
    const whole = Boolean(event.seriesId);
    const moved = await this.change(acc, cache, event, async () => {
      const m = await p.move(cal, event, to, { notify });
      cache.events = cache.events.filter((e) => !inScope(e, event, whole));
      await this.refetch(acc, p, cache, [cal.id, to.id]);
      return m;
    });
    const inTo = cache.events.filter((e) => e.calendarId === to.id);
    const ids = new Set([moved && moved.eventId, event.eventId].filter(Boolean));
    const series = new Set([moved && moved.seriesId, moved && moved.eventId, event.seriesId].filter(Boolean));
    let found = inTo.find((e) => ids.has(e.eventId)) || (whole ? inTo.find((e) => series.has(e.seriesId) && e.start === event.start) : null) || null;
    if (!found && !whole && moved) { cache.events = cache.events.concat(moved).sort((a, b) => a.start - b.start); found = moved; }
    this.persist(acc.id);
    const out = found ? this.publicEvent(acc, found) : null;
    this.emit('updated');
    this.changed(acc, to.id, 'move', 'one', out, previous);
    return out;
  }
  async series(id) {
    const { acc, p, cache, cal, event } = this.locate(id);
    if (!event.seriesId || typeof p.series !== 'function') throw calendarError('not_found', t('errors.calendar.notFound'));
    return this.change(acc, cache, null, () => p.series(cal, event));
  }
}
module.exports = { Calendars, encodeId, decodeId, calendarKey };
