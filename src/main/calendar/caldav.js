'use strict';
const { t } = require('../../i18n');
// CalDAV calendars (RFC 4791, 6764, 6638): objects are read whole (ics.js) and written only over the version the user saw.
const crypto = require('crypto');
const { DOMParser } = require('@xmldom/xmldom');
const { calendarError, maybeWritten } = require('./google');
const { isZone, pcZone } = require('./zone');
const ics = require('./ics');
const DAV = 'DAV:';
const CAL = 'urn:ietf:params:xml:ns:caldav';
const APPLE = 'http://apple.com/ns/ical/';
const CS = 'http://calendarserver.org/ns/';
const TIMEOUT = 20000;
const REDIRECTS = 5;
// Requests that follow a redirect. A change only goes to the address it was made for.
const FOLLOW = new Set(['GET', 'PROPFIND', 'REPORT']);
const ICS = 'text/calendar; charset=utf-8';
const XML = 'application/xml; charset=utf-8';
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;
// A password only goes over an encrypted connection; plain http is for a server on this PC.
const allowed = (u) => u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.test(u.hostname));
const invalidUrl = () => calendarError('invalid_url', t('errors.caldav.invalidUrl'));
const insecure = () => calendarError('insecure', t('errors.caldav.insecure'));
const elsewhere = (u) => calendarError('elsewhere', t('errors.caldav.elsewhere', { host: u.host }));
const unreachable = () => calendarError('network', t('errors.caldav.unreachable'));
const badAnswer = () => calendarError('bad_answer', t('errors.caldav.badAnswer'));
const changed = () => calendarError('changed', t('errors.calendar.changed'));
const notFound = () => calendarError('not_found', t('errors.calendar.notFound'));
const cannotMove = () => calendarError('refused', t('errors.calendar.cannotMove'));
const unsure = (err) => calendarError('unsure', t('errors.calendar.splitUnsure'), { partial: true, reason: err.code || null });
function serverUrl(text) {
  let s = String(text || '').trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch (_) { throw invalidUrl(); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw invalidUrl();
  if (!allowed(u)) throw insecure();
  return Object.assign(u, { username: '', password: '', hash: '' }).toString();
}
function resolve(href, base) {
  try { return Object.assign(new URL(href, base), { hash: '' }).toString(); } catch (_) { return null; }
}
const collection = (url) => (url.endsWith('/') ? url : `${url}/`);
// The same UID always gives the same file name, so a write tried again finds the object it made.
const nameFor = (uid) => crypto.createHash('sha256').update(String(uid)).digest('hex').slice(0, 32);
function elements(node) { const out = []; for (let n = node && node.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) out.push(n); return out; }
const kids = (node, ns, name) => elements(node).filter((n) => n.namespaceURI === ns && n.localName === name);
const kid = (node, ns, name) => kids(node, ns, name)[0] || null;
const textOf = (node) => (node ? String(node.textContent || '').trim() : '');
const okStatus = (status) => /^HTTP\/[\d.]+\s+2\d\d\b/i.test(status);
function multistatus(text, base) {
  let doc = null;
  try { doc = new DOMParser({ onError: () => {} }).parseFromString(String(text || ''), 'application/xml'); } catch (_) {}
  const root = doc && doc.documentElement;
  if (!root || root.namespaceURI !== DAV || root.localName !== 'multistatus') throw badAnswer();
  return kids(root, DAV, 'response').map((r) => {
    const props = new Map();
    for (const ps of kids(r, DAV, 'propstat').filter((x) => okStatus(textOf(kid(x, DAV, 'status'))))) {
      for (const p of elements(kid(ps, DAV, 'prop'))) props.set(`${p.namespaceURI} ${p.localName}`, p);
    }
    return { href: resolve(textOf(kid(r, DAV, 'href')), base), props };
  });
}
const prop = (r, ns, name) => r.props.get(`${ns} ${name}`) || null;
function hrefIn(r, ns, name, base) { const p = prop(r, ns, name); const h = p && kid(p, DAV, 'href'); return h ? resolve(textOf(h), base) : null; }
const propfind = (props) => `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="${CAL}" xmlns:a="${APPLE}" xmlns:cs="${CS}"><d:prop>${props}</d:prop></d:propfind>`;
const FIND_HOME = propfind('<d:current-user-principal/><c:calendar-home-set/>');
const LIST = propfind(
  '<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><d:current-user-privilege-set/><a:calendar-order/><a:calendar-color/><c:calendar-timezone/><c:calendar-timezone-id/><cs:shared-url/>'
);
function colorOf(r) {
  const m = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(textOf(prop(r, APPLE, 'calendar-color'))); return m ? `#${m[1].toLowerCase()}` : null;
}
function zoneOf(r) {
  const id = textOf(prop(r, CAL, 'calendar-timezone-id')); if (id && isZone(id)) return id;
  const m = /^TZID[^:\r\n]*:([^\r\n]+)$/im.exec(textOf(prop(r, CAL, 'calendar-timezone'))); const tzid = m ? m[1].trim() : '';
  return tzid && isZone(tzid) ? tzid : null;
}
const utcStamp = ics.utcStamp;
// Each error keeps the status, so a server error after a write (5xx) can be told from a refusal (4xx).
function httpError(status, { write = false } = {}) {
  const error = (code, message) => calendarError(code, message, { status });
  if (status === 401) return error('password', t('errors.caldav.signIn'));
  if (status === 403 && write) return error('read_only', t('errors.calendar.readOnly'));
  if (status === 404 || status === 410) return error('not_found', t('errors.calendar.notFound'));
  if (status === 412) return error('changed', t('errors.calendar.changed'));
  if (status === 429 || status === 503) return error('busy', t('errors.caldav.busy'));
  return error('request', t('errors.caldav.request', { reason: status }));
}
function must(res, opts) { if (!res.ok) throw httpError(res.status, opts); return res; }
function found(e) { if (!e) throw notFound(); return e; }
class CalDavCalendar {
  constructor({ url, home = null, credentials, addresses = () => [], onHome = () => {}, fetchImpl = (...a) => fetch(...a), invites = () => null, timeZone = () => pcZone() }) {
    Object.assign(this, { url, home, credentials, addresses, onHome, fetch: fetchImpl, invites, timeZone, versioned: true, versionedSeries: true });
  }
  me() { return new Set((this.addresses() || []).map((a) => String(a || '').toLowerCase()).filter(Boolean)); }
  organizer() { const [address] = this.me(); return address ? { address, name: '' } : null; }
  zone() { const zone = this.timeZone(); return zone === 'UTC' || isZone(zone) ? zone : 'UTC'; }
  ctx(cal, href, etag) { return { cal, href, etag: etag || null, me: this.me() }; }
  // The password only goes to the Server settings host; another host is refused by name, so the user can add it.
  trusts(u) { return u.origin === new URL(this.url).origin; }
  async request(method, url, { body = null, type = XML, depth = null, etag = null, create = false, headers: extra = {} } = {}) {
    let target = url;
    for (let hops = 0; ; hops++) {
      const u = new URL(target);
      if (!allowed(u)) throw insecure();
      if (!this.trusts(u)) throw elsewhere(u);
      const { user, password } = this.credentials();
      const headers = { ...extra, authorization: `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}` };
      if (body !== null) headers['content-type'] = type;
      if (depth !== null) headers.depth = String(depth);
      if (etag) headers['if-match'] = etag;
      if (create) headers['if-none-match'] = '*';
      let res;
      try {
        res = await this.fetch(target, { method, headers, body: body === null ? undefined : body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) });
      } catch (_) { throw unreachable(); }
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location && FOLLOW.has(method) && hops < REDIRECTS) {
        target = resolve(location, target);
        if (!target) throw httpError(res.status);
        continue;
      }
      let data;
      // A body that stops halfway is a failed request, never an empty answer: an empty list would clear the calendar.
      try { data = await res.text(); } catch (_) { throw unreachable(); }
      return { status: res.status, ok: res.status >= 200 && res.status < 300, url: target, etag: res.headers.get('etag'), dav: res.headers.get('dav'), body: data };
    }
  }
  async propfind(url, depth, body) { const res = must(await this.request('PROPFIND', url, { body, depth })); return multistatus(res.body, res.url); }
  async discover() {
    const start = new URL(this.url); const known = new URL('/.well-known/caldav', start).toString();
    let away = null;
    for (const url of start.pathname === '/' ? [known, start.toString()] : [start.toString(), known]) {
      let home = null;
      try { home = await this.homeFrom(url); } catch (err) {
        // A wrong password or no connection is the answer; anything else means: not here, try the next.
        if (err.code === 'password' || err.code === 'network' || err.code === 'insecure') throw err;
        if (err.code === 'elsewhere') away = away || err;
      }
      if (home) return collection(home);
    }
    throw away || calendarError('not_caldav', t('errors.caldav.notFound'));
  }
  async homeFrom(url) {
    const [first] = await this.propfind(url, 0, FIND_HOME);
    if (!first) return null;
    let home = hrefIn(first, CAL, 'calendar-home-set', first.href);
    if (!home) {
      const principal = hrefIn(first, DAV, 'current-user-principal', first.href);
      if (!principal) return null;
      const [p] = await this.propfind(principal, 0, FIND_HOME); home = p ? hrefIn(p, CAL, 'calendar-home-set', p.href) : null;
    }
    if (home && !this.trusts(new URL(home))) throw elsewhere(new URL(home));
    return home;
  }
  async findHome() { this.home = await this.discover(); this.onHome(this.home); return this.home; }
  async calendars() {
    if (!this.home) await this.findHome();
    let list;
    try { list = await this.propfind(this.home, 1, LIST); } catch (err) {
      if (err.code !== 'not_found') throw err;
      list = await this.propfind(await this.findHome(), 1, LIST);
    }
    const events = (r) => {
      const type = prop(r, DAV, 'resourcetype'); const comps = prop(r, CAL, 'supported-calendar-component-set');
      return Boolean(type && kid(type, CAL, 'calendar')) && (!comps || kids(comps, CAL, 'comp').some((c) => String(c.getAttribute('name')).toUpperCase() === 'VEVENT'));
    };
    const calendars = list.filter(events).map((r, i) => {
      const privileges = prop(r, DAV, 'current-user-privilege-set');
      const granted = privileges ? kids(privileges, DAV, 'privilege').flatMap((p) => elements(p).map((e) => e.localName)) : null;
      const segment = decodeURIComponent(new URL(r.href).pathname.replace(/\/$/, '').split('/').pop() || '');
      const id = collection(r.href);
      // A server that doesn't say what the user may do is taken at its word when a change fails.
      const writable = !granted || granted.some((g) => ['all', 'write', 'write-content', 'bind'].includes(g));
      const owned = writable && id.startsWith(collection(this.home)) && !prop(r, CS, 'shared-url');
      return { id, name: textOf(prop(r, DAV, 'displayname')) || segment, primary: false, writable, selected: true, timeZone: zoneOf(r), color: colorOf(r),
        conference: false, defaultReminders: [], owned, order: Number(textOf(prop(r, APPLE, 'calendar-order'))) || i + 1000 };
    }).sort((a, b) => a.order - b.order);
    // CalDAV has no primary calendar; new events go to the first one that takes them.
    const first = calendars.find((c) => c.writable);
    if (first) first.primary = true;
    const scheduling = calendars.length ? await this.schedules() : false; const chosen = this.invites();
    const invites = chosen === 'provider' || chosen === 'none' ? chosen : scheduling ? 'provider' : 'none';
    return calendars.map(({ order, ...c }) => ({ ...c, scheduling, invites })).sort((a, b) => Number(b.primary) - Number(a.primary));
  }
  // Without auto-scheduling (RFC 6638) an answer would stay in the user's calendar and the organizer would never hear it.
  async schedules() {
    try {
      const res = await this.request('OPTIONS', this.home); return res.ok && /(^|[\s,])calendar-auto-schedule([\s,]|$)/i.test(String(res.dav || ''));
    } catch (_) { return false; }
  }
  async events(cal, start, end) {
    const body = `<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="${CAL}"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${utcStamp(start)}" end="${utcStamp(end)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
    const res = must(await this.request('REPORT', cal.id, { body, depth: 1 })); const out = [];
    for (const r of multistatus(res.body, res.url)) {
      const data = textOf(prop(r, CAL, 'calendar-data'));
      if (!data || !r.href) continue;
      try { out.push(...ics.expand(ics.parseObject(data), this.ctx(cal, r.href, textOf(prop(r, DAV, 'getetag'))), start, end)); } catch (err) {
        // One unreadable event doesn't take the rest with it; a series too long to step through fails the whole fetch.
        if (err && err.code === 'too_many') throw err;
      }
    }
    return out;
  }
  async load(href) {
    const res = must(await this.request('GET', href));
    try { return { obj: ics.parseObject(res.body), etag: res.etag }; } catch (_) { throw badAnswer(); }
  }
  // A retried create finds the object an earlier try made, and writes over it when it is the same event and the user's own.
  async write(href, obj, { etag = null, create = false, uid = null, zones = true } = {}) {
    const body = ics.serialize(obj, { zones }); let res = await this.request('PUT', href, { body, type: ICS, etag: create ? null : etag, create });
    if (res.status === 412 && create && uid) {
      const made = await this.load(href); const master = made.obj.master;
      const org = master && master.getFirstProperty('organizer');
      const ours = master && String(master.getFirstPropertyValue('uid')) === uid && !(org && !this.me().has(ics.person(org).address));
      if (!ours) throw calendarError('conflict', t('errors.calendar.readOnly'));
      res = await this.request('PUT', href, { body, type: ICS, etag: made.etag });
    }
    must(res, { write: true });
    return res.etag ? { etag: res.etag, obj: ics.parseObject(body), read: false } : { ...(await this.load(href)), read: true };
  }
  written(cal, href, replaced, saved) {
    const ctx = this.ctx(cal, href, saved.etag);
    return { etag: saved.etag || null, replaced: replaced || null, occurrences: saved.read ? (start, end) => ics.expand(saved.obj, ctx, start, end) : null };
  }
  async get(cal, eventId) {
    const { href, rid } = ics.splitId(eventId); const { obj, etag } = await this.load(href);
    return found(ics.pick(obj, this.ctx(cal, href, etag), rid));
  }
  async create(cal, input, { bookingId = null, uid = null } = {}) {
    const id = input.id || (uid ? nameFor(uid) : crypto.randomUUID()); const href = new URL(`${encodeURIComponent(id)}.ics`, cal.id).toString();
    const name = uid || id;
    const obj = ics.newObject(input, { uid: name, zone: this.zone(), bookingId, me: this.me(), organizer: this.organizer() });
    const saved = await this.write(href, obj, { create: true, uid: input.id || uid ? name : null });
    return found(ics.pick(saved.obj, this.ctx(cal, href, saved.etag), ics.firstRid(saved.obj)));
  }
  async update(cal, event, input, { etag = null, scope = 'one', seriesEtag = null } = {}) {
    const { href, rid } = ics.splitId(event.eventId); const { obj, etag: current } = await this.load(href);
    const whole = Boolean(rid) && (scope === 'following' || scope === 'all'); const version = whole ? seriesEtag || etag : etag;
    if (version && current && version !== current) throw changed();
    const head = obj.master || obj.exceptions[0]; const newUid = `${head ? String(head.getFirstPropertyValue('uid') || '') : ''}-R${rid}`;
    const plan = ics.edit(obj, event, input, { rid, scope, me: this.me(), organizer: this.organizer(), zone: this.zone(), newUid });
    if (plan.next) {
      const nextHref = new URL(`${nameFor(newUid)}.ics`, cal.id).toString();
      const made = await this.write(nextHref, plan.next, { create: true, uid: newUid });
      try { await this.write(href, obj, { etag: version || current }); } catch (err) {
        // A cut without an answer may have been made all the same: the new series only goes when the old one still runs past it.
        const held = maybeWritten(err) ? await this.cutHeld(href, rid) : false;
        if (held === null) throw unsure(err);
        if (!held) {
          await this.request('DELETE', nextHref, { etag: made.etag }).catch(() => {});
          if (err && err.code === 'changed') throw err;
          throw calendarError('split_failed', t('errors.calendar.splitFailed'));
        }
      }
      return ics.pick(made.obj, this.ctx(cal, nextHref, made.etag), plan.nextRid);
    }
    const saved = await this.write(href, obj, { etag: version || current }); const e = ics.pick(saved.obj, this.ctx(cal, href, saved.etag), plan.rid);
    return whole ? e : { ...found(e), written: this.written(cal, href, version || current, saved) };
  }
  async remove(cal, event, { scope = null, series = false, etag = null, seriesEtag = null } = {}) {
    const { href, rid } = ics.splitId(event.eventId);
    const which = scope === 'following' || scope === 'all' || scope === 'one' ? scope : series ? 'all' : 'one';
    if (!rid || which === 'all') {
      // A series is one object whose version every occurrence carries: one changed elsewhere is refused (412), not deleted.
      must(await this.request('DELETE', href, { etag: which === 'all' ? seriesEtag || etag : etag }), { write: true });
      return { etag: null };
    }
    const version = which === 'following' ? seriesEtag || etag : etag; const { obj, etag: current } = await this.load(href);
    if (version && current && version !== current) throw changed();
    const empty = which === 'following' ? ics.truncate(obj, rid) : ics.excludeOccurrence(obj, rid);
    if (empty) { must(await this.request('DELETE', href, { etag: version || current }), { write: true }); return { etag: null }; }
    try { return this.written(cal, href, version || current, await this.write(href, obj, { etag: version || current })); } catch (err) {
      // A cut whose answer got lost may have been made: then the deletion is done, as asked.
      const held = which === 'following' && maybeWritten(err) ? await this.cutHeld(href, rid) : false;
      if (held === null) throw unsure(err);
      if (!held) throw err;
      return { etag: held.etag };
    }
  }
  async cutHeld(href, rid) {
    try {
      const { obj, etag } = await this.load(href); const ends = ics.endsBefore(obj, rid);
      return ends === null ? null : ends && { etag: etag || null };
    } catch (_) { return null; }
  }
  async respond(cal, event, response, { series = false } = {}) {
    const { href, rid } = ics.splitId(event.eventId); const { obj, etag } = await this.load(href);
    if (!ics.respond(obj, rid, response, { me: this.me(), series })) throw calendarError('not_invited', t('errors.calendar.notInvited'));
    return this.written(cal, href, etag, await this.write(href, obj, { etag, zones: false }));
  }
  async series(cal, event) {
    const { href } = ics.splitId(event.eventId); const { obj, etag } = await this.load(href);
    return { ...ics.seriesInfo(obj), etag: etag || null };
  }
  // WebDAV MOVE (RFC 4918) keeps the UID and invitations; without it only an event without guests is copied and deleted.
  async move(cal, event, toCal) {
    const { href, rid } = ics.splitId(event.eventId); const dest = new URL(href.slice(href.lastIndexOf('/') + 1), collection(toCal.id)).toString();
    const target = new URL(dest); if (!this.trusts(target)) throw elsewhere(target);
    const res = await this.request('MOVE', href, { etag: event.etag, headers: { destination: dest, overwrite: 'F' } });
    if (res.status === 412) {
      // Either the event changed since the user saw it, or the other calendar has an object by that name.
      const { etag: now } = await this.load(href);
      if (!event.etag || now !== event.etag) throw changed();
      throw cannotMove();
    }
    if ([400, 405, 501, 502].includes(res.status)) await this.copyAway(href, dest, event);
    else must(res, { write: true });
    const { obj, etag } = await this.load(dest);
    return found(ics.pick(obj, this.ctx(toCal, dest, etag), rid) || ics.pick(obj, this.ctx(toCal, dest, etag), ics.firstRid(obj)));
  }
  async copyAway(href, dest, event) {
    const { obj, etag } = await this.load(href);
    if (event.etag && etag !== event.etag) throw changed();
    if (ics.hasGuests(obj)) throw cannotMove();
    const put = await this.request('PUT', dest, { body: obj.vcal.toString(), type: ICS, create: true });
    if (put.status === 412) throw cannotMove();
    must(put, { write: true }); const del = await this.request('DELETE', href, { etag });
    if (!del.ok && del.status !== 404) {
      await this.request('DELETE', dest, { etag: put.etag }).catch(() => {});
      throw httpError(del.status, { write: true });
    }
  }
}
async function discoverCalDav({ url, user, password, fetchImpl }) {
  const address = serverUrl(url); const p = new CalDavCalendar({ url: address, credentials: () => ({ user, password }), fetchImpl });
  await p.findHome(); const calendars = await p.calendars();
  if (!calendars.length) throw calendarError('no_calendars', t('errors.caldav.noCalendars'));
  return { url: address, home: p.home };
}
module.exports = { CalDavCalendar, discoverCalDav, serverUrl, parseObject: ics.parseObject, expand: ics.expand, instant: ics.instant, utcStamp };
