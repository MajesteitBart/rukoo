'use strict'; // Google Calendar over its REST API: https://developers.google.com/workspace/calendar/api/v3/reference
const { t } = require('../../i18n');
const crypto = require('crypto');
const ICAL = require('ical.js');
const { convert } = require('html-to-text');
const { zonedParts, zonedInstant, addDays, weekday, isZone, pcZone, DAY, WEEKDAYS, pad, daysInMonth: monthLength } = require('./zone');
const API = 'https://www.googleapis.com/calendar/v3';
const TIMEOUT = 20000;
const ACTIVATION_HOSTS = new Set(['console.developers.google.com', 'console.cloud.google.com']);
const SEARCH_MAX = 250; // per calendar; the store shows 200 in all
const RESPONSES = new Set(['needsAction', 'accepted', 'declined', 'tentative']);
const VISIBILITIES = new Set(['default', 'public', 'private', 'confidential']);
const METHODS = new Set(['popup', 'email']);
const GOOGLE_MADE = new Set(['fromGmail', 'birthday']); // made by Google: no new title, place or description, but deletable even when locked (#43)
const OWN_FIELDS = ['summary', 'description', 'location', 'transparency', 'visibility', 'colorId', 'reminders', 'attendees'];
const COPIED = ['summary', 'description', 'location', 'colorId', 'attendees', 'reminders', 'transparency', 'visibility', 'extendedProperties',
  'guestsCanModify', 'guestsCanInviteOthers', 'guestsCanSeeOtherGuests', 'anyoneCanAddSelf', 'source', 'attachments'];
const BASIC = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/;
const calendarError = (code, message, extra = {}) => Object.assign(new Error(message), { calendar: true, code }, extra);
const maybeWritten = (err) => Boolean(err && (err.code === 'network' || err.status >= 500)); // may have been made all the same: no answer, or a 5xx
function apiError(status, body) {
  const e = body?.error || {};
  const why = [...(e.errors || []).map((x) => x?.reason), ...(e.details || []).map((x) => x?.reason)].filter(Boolean).map(String);
  const has = (re) => why.some((r) => re.test(r));
  if (status === 401) return calendarError('auth', t('errors.calendar.signIn'));
  if (status === 403 && has(/^(insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT)$/)) return calendarError('scope', t('errors.calendar.scope'));
  if (status === 403 && has(/^(accessNotConfigured|SERVICE_DISABLED)$/)) {
    const meta = (e.details || []).map((d) => d && d.metadata).find((m) => m && m.activationUrl);
    let url = 'https://console.cloud.google.com/apis/library/calendar-json.googleapis.com';
    try { const u = new URL(meta.activationUrl); if (u.protocol === 'https:' && ACTIVATION_HOSTS.has(u.hostname)) url = u.toString(); } catch (_) {}
    return calendarError('api_disabled', t('errors.calendar.apiDisabled'), { url });
  }
  if (status === 404 || status === 410) return calendarError('not_found', t('errors.calendar.notFound'));
  if (status === 409) return calendarError('conflict', t('errors.calendar.request', { reason: e.message || status }));
  if (status === 412) return calendarError('changed', t('errors.calendar.changed')); // If-Match failed
  if (status === 429 || has(/^(rateLimitExceeded|userRateLimitExceeded)$/)) return calendarError('busy', t('errors.calendar.busy'));
  return calendarError('request', t('errors.calendar.request', { reason: e.message || status }));
}
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function localDay(text) { const [y, m, d] = String(text).split('-').map(Number); return new Date(y, m - 1, d).getTime(); } // the PC's local midnight
function plainDescription(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n');
  if (!/<[a-z][\s\S]*>/i.test(s)) return s.trim();
  try {
    return convert(s, { wordwrap: false, selectors: [{ selector: 'a', options: { hideLinkHrefIfSameAsText: true } }, { selector: 'img', format: 'skip' }] }).trim();
  } catch (_) { return s.replace(/<[^>]+>/g, ' ').trim(); }
}
const person = (p) => (p ? { name: String(p.displayName || ''), address: String(p.email || '').toLowerCase() } : null);
function hexColor(value) {
  const s = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  return /^#[0-9a-f]{6}$/.test(s) ? s : m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}` : null;
}
const reminderList = (list) => (Array.isArray(list) ? list : []).filter((r) => r && METHODS.has(r.method) && Number.isInteger(r.minutes)).map((r) => ({ method: r.method, minutes: r.minutes }));
const readReminders = (r) => (!r || typeof r !== 'object' ? { useDefault: true, overrides: [] } : { useDefault: r.useDefault === true, overrides: reminderList(r.overrides) });
const googleReminders = (r) => (r.useDefault ? { useDefault: true } : { useDefault: false, overrides: r.overrides.map(({ method, minutes }) => ({ method, minutes })) });
const sameReminders = (a, b) => JSON.stringify(a && googleReminders(a)) === JSON.stringify(b && googleReminders(b));
function conferenceOf(item) {
  const cd = item.conferenceData;
  if (!cd || typeof cd !== 'object') return item.hangoutLink ? { solution: 'hangoutsMeet', pending: false } : null;
  const status = cd.createRequest?.status?.statusCode;
  const type = cd.conferenceSolution?.key?.type || cd.createRequest?.conferenceSolutionKey?.type;
  if (status === 'failure' && !(cd.entryPoints || []).length) return null; // a request that failed made none
  return { solution: type === 'hangoutsMeet' ? 'hangoutsMeet' : 'other', pending: status === 'pending' };
}
function originalStartOf(item) {
  const o = item.originalStartTime;
  const ms = !o ? null : o.date ? localDay(o.date) : Date.parse(o.dateTime);
  return Number.isFinite(ms) ? ms : null;
}
function toEvent(item, cal) {
  const allDay = Boolean(item.start?.date);
  const attendees = (item.attendees || []).filter((a) => a && a.email && !a.resource)
    .map((a) => ({ ...person(a), response: RESPONSES.has(a.responseStatus) ? a.responseStatus : 'needsAction', self: Boolean(a.self), organizer: Boolean(a.organizer), optional: Boolean(a.optional) }));
  const me = attendees.find((a) => a.self);
  const organizer = item.organizer ? { ...person(item.organizer), self: Boolean(item.organizer.self) } : null; const own = !organizer || organizer.self;
  const video = item.hangoutLink || (item.conferenceData?.entryPoints || []).find((p) => p && p.entryPointType === 'video')?.uri || null;
  const eventType = typeof item.eventType === 'string' ? item.eventType : 'default';
  const allowed = Boolean(cal.writable && (own || item.guestsCanModify) && !item.privateCopy && !(cal.hidesPrivate && item.visibility === 'private'));
  const canEdit = allowed && !item.locked && !GOOGLE_MADE.has(eventType); const visibility = VISIBILITIES.has(item.visibility) ? item.visibility : 'default';
  const invites = Boolean(cal.writable && !item.locked && !item.privateCopy && !item.attendeesOmitted && eventType === 'default' && !(cal.hidesPrivate && visibility === 'private'));
  const canInvite = invites && (own || item.guestsCanModify) ? 'edit' : invites && item.guestsCanInviteOthers !== false ? 'add' : false;
  const booking = item.extendedProperties?.private?.rukooBooking;
  return {
    calendarId: cal.id, eventId: String(item.id), etag: typeof item.etag === 'string' ? item.etag : null, eventType, seriesId: item.recurringEventId ? String(item.recurringEventId) : null,
    title: String(item.summary || ''), location: String(item.location || ''), description: plainDescription(item.description), allDay,
    start: allDay ? localDay(item.start.date) : Date.parse(item.start.dateTime), end: allDay ? localDay(item.end.date) : Date.parse(item.end.dateTime),
    startDate: allDay ? item.start.date : null, endDate: allDay ? item.end.date : null, timeZone: item.start?.timeZone || cal.timeZone || null,
    endTimeZone: item.end?.timeZone || item.start?.timeZone || cal.timeZone || null, status: item.status === 'tentative' ? 'tentative' : 'confirmed',
    busy: item.transparency !== 'transparent', response: me && !own ? me.response : null, canEdit, canDelete: allowed && (!item.locked || GOOGLE_MADE.has(eventType)),
    canRespond: Boolean(me && !own), organizer, attendees, moreAttendees: Boolean(item.attendeesOmitted), link: /^https:\/\//.test(item.htmlLink || '') ? item.htmlLink : null,
    meeting: /^https:\/\//.test(video || '') ? video : null, uid: typeof item.iCalUID === 'string' ? item.iCalUID : null, originalStart: originalStartOf(item),
    recurring: Boolean(item.recurringEventId || (Array.isArray(item.recurrence) && item.recurrence.length)), reminders: readReminders(item.reminders), visibility,
    bookingId: typeof booking === 'string' && booking ? booking : null, canInvite, canMove: canEdit && own && eventType === 'default', conference: conferenceOf(item)
  };
}
function times(input, timeZone, { patch = false, endTimeZone = timeZone } = {}) {
  const clear = patch ? { dateTime: null, timeZone: null } : {};
  if (input.allDay) return { start: { ...clear, date: input.startDate }, end: { ...clear, date: input.endDate } };
  const at = (ms, zone) => ({ ...(patch ? { date: null } : {}), dateTime: new Date(ms).toISOString(), ...(zone ? { timeZone: zone } : {}) });
  return { start: at(input.start, timeZone), end: at(input.end, endTimeZone) };
}
const hasGuests = (g) => Boolean(g && ((g.add && g.add.length) || (g.remove && g.remove.length) || (g.optional && Object.keys(g.optional).length)));
function applyGuests(list, diff) {
  const lower = (s) => String(s || '').toLowerCase();
  const gone = new Set((diff.remove || []).map(lower));
  const out = list.filter((a) => !(a && gone.has(lower(a.email)) && !a.organizer && !a.resource)).map((a) => ({ ...a }));
  for (const [address, optional] of Object.entries(diff.optional || {})) {
    const a = out.find((x) => lower(x.email) === lower(address) && !x.resource);
    if (a) a.optional = optional;
  }
  for (const g of diff.add || []) {
    if (out.some((x) => lower(x.email) === g.address)) continue;
    const optional = (diff.optional && diff.optional[g.address]) ?? g.optional;
    out.push({ email: g.address, ...(g.name ? { displayName: g.name } : {}), ...(optional ? { optional: true } : {}), responseStatus: 'needsAction' });
  }
  return out;
}
const hhmm = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
function wall(ms, zone) {
  const p = zonedParts(ms, zone);
  const [h, m] = p.time.split(':').map(Number);
  return { date: p.date, minutes: h * 60 + m };
}
const dayNumber = (date) => Date.parse(`${date}T00:00:00Z`) / DAY;
const daysBetween = (a, b) => Math.round(dayNumber(b) - dayNumber(a));
const wallDelta = (a, b) => daysBetween(a.date, b.date) * 1440 + (b.minutes - a.minutes);
function shifted(w, by) { const days = Math.floor((w.minutes + by) / 1440); return { date: addDays(w.date, days), minutes: w.minutes + by - days * 1440 }; }
const instantOf = (w, zone) => zonedInstant(w.date, hhmm(w.minutes), zone);
const timeWall = (o, zone) => (o.date ? { date: o.date, minutes: 0 } : wall(Date.parse(o.dateTime), zone));
const valueWall = (v, zone) => (v.at === null ? { date: v.date, minutes: 0 } : wall(v.at, zone));
const originalWall = (item, zone) => timeWall(item.originalStartTime, zone);
const basicDate = (date) => date.replace(/-/g, '');
const basicUtc = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const basicWall = (w) => `${basicDate(w.date)}T${hhmm(w.minutes).replace(':', '')}00`;
const isRule = (line) => /^RRULE:/i.test(line);
const ruleParts = (rule) => rule.split(';').filter(Boolean).map((p) => [p.slice(0, p.indexOf('=')).toUpperCase(), p.slice(p.indexOf('=') + 1)]);
const ruleText = (parts) => parts.map(([k, v]) => `${k}=${v}`).join(';');
const rulePart = (parts, key) => (parts.find(([k]) => k === key) || [])[1];
function setPart(parts, key, value) {
  const i = parts.findIndex(([k]) => k === key);
  if (value !== null) parts.splice(i < 0 ? parts.length : i, 1, [key, value]);
  else if (i >= 0) parts.splice(i, 1);
}
const daysInMonth = (date) => monthLength(...date.split('-').slice(0, 2).map(Number));
const nthOf = (date, last) => (last && Number(date.slice(8)) + 7 > daysInMonth(date) ? -1 : Math.ceil(Number(date.slice(8)) / 7));
function moveRule(rule, from, to) { // BYDAY, BYMONTHDAY and BYMONTH follow the first occurrence, or the new start would be an extra occurrence
  if (!rule || from === to) return rule;
  const parts = ruleParts(rule); const refuse = () => calendarError('refused', t('errors.calendar.seriesDayChange'));
  const byday = rulePart(parts, 'BYDAY');
  if (byday) {
    const days = byday.split(',').map((d) => /^([+-]?\d{1,2})?([A-Z]{2})$/i.exec(d));
    const numbered = days.some((m) => m && m[1]);
    const next = days.map((m) => (!m ? null : m[1] ? `${nthOf(to, Number(m[1]) < 0)}${WEEKDAYS[weekday(to)]}` : WEEKDAYS[weekday(to)]));
    const same = weekday(from) === weekday(to) && (!numbered || nthOf(from, false) === nthOf(to, false));
    if (days.length > 1 || !days[0]) { if (!same) throw refuse(); } else setPart(parts, 'BYDAY', next[0]);
  }
  const monthday = rulePart(parts, 'BYMONTHDAY');
  if (monthday && from.slice(8) !== to.slice(8)) {
    if (monthday.includes(',')) throw refuse();
    setPart(parts, 'BYMONTHDAY', monthday === '-1' && Number(to.slice(8)) === daysInMonth(to) ? '-1' : String(Number(to.slice(8))));
  }
  const month = rulePart(parts, 'BYMONTH');
  if (month && from.slice(5, 7) !== to.slice(5, 7)) {
    if (month.includes(',')) throw refuse();
    setPart(parts, 'BYMONTH', String(Number(to.slice(5, 7))));
  }
  return ruleText(parts);
}
function countBefore(rule, start, split, allDay) { // EXDATEs count too: RFC 5545 applies COUNT before taking them out
  const parts = ruleParts(rule).filter(([k]) => k !== 'UNTIL');
  const time = (w) => {
    const [year, month, day] = w.date.split('-').map(Number);
    return ICAL.Time.fromData(allDay ? { year, month, day, isDate: true } : { year, month, day, hour: Math.floor(w.minutes / 60), minute: w.minutes % 60, second: 0, isDate: false });
  };
  const it = ICAL.Recur.fromString(ruleText(parts)).iterator(time(start)); const end = time(split);
  let n = 0;
  for (let next = it.next(); next && next.compare(end) < 0 && n < 100000; next = it.next()) n++;
  return n;
}
function lineDates(line, zone) {
  const m = /^(EXDATE|RDATE)((?:;[^:]*)?):(.+)$/i.exec(line);
  if (!m) return null;
  const params = Object.fromEntries(ruleParts(m[2]));
  const tz = params.TZID && isZone(params.TZID) ? params.TZID : zone;
  const values = m[3].split(',').map((v) => {
    const d = BASIC.exec(v.trim());
    if (!d) return null;
    const date = `${d[1]}-${d[2]}-${d[3]}`;
    if (!d[4]) return { date, at: null };
    return { date: null, at: d[7] ? Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(d[4]), Number(d[5]), Number(d[6])) : zonedInstant(date, `${d[4]}:${d[5]}`, tz) };
  });
  return values.every(Boolean) ? { kind: m[1].toUpperCase(), values } : null;
}
function dateLine(kind, values, zone, allDay) {
  return allDay ? `${kind};VALUE=DATE:${values.map((w) => basicDate(w.date)).join(',')}` : `${kind};TZID=${zone}:${values.map(basicWall).join(',')}`;
}
function splitLines(lines, split, zone, toAllDay, shift, toZone = zone) {
  const before = []; const after = [];
  for (const line of lines) {
    const parsed = lineDates(line, zone);
    if (!parsed) { before.push(line); continue; }
    const walls = parsed.values.map((v) => valueWall(v, zone));
    const early = walls.filter((w) => wallDelta(w, split) > 0);
    const late = walls.filter((w) => wallDelta(w, split) <= 0).map((w) => shifted(w, shift));
    if (early.length === walls.length) before.push(line);
    else if (early.length) before.push(dateLine(parsed.kind, early, zone, parsed.values[0].at === null));
    if (late.length) after.push(dateLine(parsed.kind, late, toZone, toAllDay));
  }
  return { before, after };
}
function untilBefore(until, split, zone, allDay) {
  const m = BASIC.exec(String(until));
  if (!m) return false;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (allDay || !m[4]) return date < split.wall.date;
  return (m[7] ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : instantOf({ date, minutes: m[4] * 60 + Number(m[5]) }, zone) + m[6] * 1000) < split.ms;
}
function endsBefore(lines, first, split, zone, allDay) {
  for (const line of lines) {
    if (isRule(line)) {
      const rule = line.slice(6); const parts = ruleParts(rule);
      const until = rulePart(parts, 'UNTIL'); const count = rulePart(parts, 'COUNT');
      if (!(until ? untilBefore(until, split, zone, allDay) : Boolean(count) && countBefore(rule, first, split.wall, allDay) >= Number(count))) return false;
      continue;
    }
    const d = lineDates(line, zone);
    if (d && d.kind === 'RDATE' && d.values.some((v) => wallDelta(valueWall(v, zone), split.wall) <= 0)) return false;
  }
  return true;
}
function shiftLines(lines, zone, toZone, toAllDay, shift) {
  return lines.map((line) => {
    const parsed = lineDates(line, zone);
    if (!parsed || (!shift && zone === toZone && (parsed.values[0].at === null) === toAllDay)) return line;
    return dateLine(parsed.kind, parsed.values.map((v) => shifted(valueWall(v, zone), shift)), toZone, toAllDay);
  });
}
function splitId(masterId, split, single = false) {
  const alphabet = '0123456789abcdefghijklmnopqrstuv';
  let bits = 0; let value = 0;
  let out = '';
  for (const b of crypto.createHash('sha256').update(`${masterId}\n${split}${single ? '\nsingle' : ''}`).digest()) {
    value = ((value << 8) | b) & 0xffff;
    for (bits += 8; bits >= 5; bits -= 5) out += alphabet[(value >>> (bits - 5)) & 31];
  }
  return out.slice(0, 26);
}
class GoogleCalendar {
  constructor({ token, fetchImpl = (...a) => fetch(...a), timeZone = pcZone }) {
    Object.assign(this, { token, fetch: fetchImpl, zone: typeof timeZone === 'function' ? timeZone : () => timeZone, versioned: true });
  }
  async request(method, path, { query = {}, body, etag = null } = {}) {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const token = await this.token(); let res;
    try {
      const headers = { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}), ...(etag ? { 'if-match': etag } : {}) };
      res = await this.fetch(url.toString(), { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) });
    } catch (_) { throw calendarError('network', t('errors.calendar.unreachable')); }
    if (res.status === 204) return null;
    let data = {}; // a body that stops halfway is a failed request, never an empty answer: an empty list would clear the calendar
    try { data = await res.json(); } catch (_) { if (res.ok) throw calendarError('network', t('errors.calendar.unreachable')); }
    if (res.ok) return data;
    throw Object.assign(apiError(res.status, data), { status: res.status });
  }
  async pages(path, query, max = 50) { // every page, or an error: a list cut off at the limit would look complete and replace the cached events
    const { items, more } = await listPages(this, path, query, max);
    if (more) throw calendarError('too_many', t('errors.calendar.tooMany'));
    return items;
  }
  async calendars() {
    const items = await this.pages('/users/me/calendarList', { maxResults: 250 });
    return items.filter((c) => c && c.id && c.accessRole !== 'freeBusyReader').map((c) => ({
      id: String(c.id), name: String(c.summaryOverride || c.summary || c.id), primary: Boolean(c.primary),
      writable: c.accessRole === 'owner' || c.accessRole === 'writer' || c.accessRole === 'writerWithoutPrivateAccess', hidesPrivate: c.accessRole === 'writerWithoutPrivateAccess',
      accessRole: c.accessRole, selected: c.selected === true, timeZone: c.timeZone || null, color: hexColor(c.backgroundColor),
      conference: Boolean(c.conferenceProperties && (c.conferenceProperties.allowedConferenceSolutionTypes || []).includes('hangoutsMeet')), defaultReminders: reminderList(c.defaultReminders),
      owned: c.accessRole === 'owner', dataOwner: typeof c.dataOwner === 'string' && c.dataOwner ? c.dataOwner : null // owner is manager access; see index.js mineOf
    })).sort((a, b) => Number(b.primary) - Number(a.primary));
  }
  async events(cal, start, end) {
    const query = { singleEvents: 'true', orderBy: 'startTime', timeMin: new Date(start).toISOString(), timeMax: new Date(end).toISOString(), maxResults: 2500 };
    return (await this.pages(this.eventsPath(cal), query)).filter(shown).map((i) => toEvent(i, cal));
  }
  async search(cal, query, start, end) {
    const q = { q: query, singleEvents: 'true', orderBy: 'startTime', timeMin: new Date(start).toISOString(), timeMax: new Date(end).toISOString(), maxResults: SEARCH_MAX };
    const { items } = await listPages(this, this.eventsPath(cal), q, 2, SEARCH_MAX);
    return items.filter(shown).slice(0, SEARCH_MAX).map((i) => toEvent(i, cal));
  }
  eventsPath(cal) { return `/calendars/${encodeURIComponent(cal.id)}/events`; }
  eventPath(cal, eventId) { return `${this.eventsPath(cal)}/${encodeURIComponent(eventId)}`; }
  async get(cal, eventId) {
    const item = await this.request('GET', this.eventPath(cal, eventId));
    if (!item || item.status === 'cancelled') throw calendarError('not_found', t('errors.calendar.notFound'));
    return toEvent(item, cal);
  }
  checkReminders(input) { // Google keeps reminders between 0 and 4 weeks before the start; "on the day at 09:00" can't be stored
    if (input.reminders && input.reminders.overrides.some((r) => r.minutes < 0)) throw calendarError('invalid', t('errors.calendar.invalidReminders'));
  }
  fields(input, { bookingId = null, patch = false, conference = null, requestId = null } = {}) {
    const body = { summary: input.title, location: input.location, description: input.description, ...times(input, input.timeZone || this.zone(), { patch }) };
    if (input.guests && input.guests.add && input.guests.add.length) body.attendees = applyGuests([], { add: input.guests.add, optional: input.guests.optional });
    if (typeof input.recurrence === 'string') body.recurrence = [`RRULE:${input.recurrence}`];
    if (input.reminders) body.reminders = googleReminders(input.reminders);
    body.transparency = (input.busy ?? !input.allDay) ? 'opaque' : 'transparent'; // new all-day events show as free
    if (input.visibility) body.visibility = input.visibility;
    if (bookingId) body.extendedProperties = { private: { rukooBooking: bookingId } };
    if (input.addMeet === true && !conference) body.conferenceData = meetRequest(requestId); // one meeting per requestId: a retry makes no second link
    if (input.addMeet === false && conference) body.conferenceData = null;
    return body;
  }
  async create(cal, input, { notify = false, bookingId = null, uid = null } = {}) {
    this.checkReminders(input);
    const requestId = bookingId || input.id || crypto.randomUUID();
    const booking = Boolean(bookingId || uid);
    const made = booking ? await this.findBooking(cal, bookingId, uid) : null;
    if (made) return this.restore(cal, made, input, { notify, bookingId, requestId });
    const body = { ...(uid ? { iCalUID: uid } : input.id ? { id: input.id } : {}), ...this.fields(input, { bookingId, requestId }) };
    try { return toEvent(await write(this, 'POST', this.eventsPath(cal), send(notify), body), cal); } catch (err) {
      if (err.code !== 'conflict' || (!input.id && !booking)) throw err;
    }
    const found = booking ? await this.findBooking(cal, bookingId, uid) : await this.request('GET', this.eventPath(cal, input.id));
    // The uid is taken by an event the user doesn't organize: the booking gets an event of its own.
    if (!found && booking && uid) return toEvent(await write(this, 'POST', this.eventsPath(cal), send(notify), this.fields(input, { bookingId, requestId })), cal);
    if (!found) throw calendarError('conflict', t('errors.calendar.readOnly'));
    return this.restore(cal, found, input, { notify, bookingId, requestId });
  }
  async findBooking(cal, bookingId, uid) { // by uid only an event the user organizes counts: anyone can send an invitation with the booking's uid
    const best = (items, ok) => {
      const list = items.filter((i) => i && !i.recurringEventId && ok(i));
      return list.find((i) => i.status !== 'cancelled') || list[0] || null;
    };
    if (bookingId) {
      const items = await this.pages(this.eventsPath(cal), { privateExtendedProperty: `rukooBooking=${bookingId}`, showDeleted: 'true' });
      const found = best(items, (i) => i.extendedProperties?.private?.rukooBooking === bookingId);
      if (found) return found;
    }
    if (!uid) return null;
    return best(await this.pages(this.eventsPath(cal), { iCalUID: uid, showDeleted: 'true' }), (i) => i.iCalUID === uid && Boolean(i.organizer?.self));
  }
  async restore(cal, item, input, { notify, bookingId, requestId }) {
    const cancelled = item.status === 'cancelled';
    if (!cancelled && !(item.organizer && item.organizer.self)) throw calendarError('conflict', t('errors.calendar.readOnly'));
    const body = { ...this.fields(input, { bookingId, patch: true, conference: conferenceOf(item), requestId }), ...(cancelled ? { status: 'confirmed' } : {}) };
    return toEvent(await write(this, 'PATCH', this.eventPath(cal, item.id), cancelled && notify ? 'all' : 'none', body), cal);
  }
  extras(input, event, { changesOnly = false, conference = event.conference, requestId } = {}) {
    const body = {};
    const differs = (a, b) => !changesOnly || a !== b;
    if (input.reminders !== undefined && (!changesOnly || !sameReminders(input.reminders, event.reminders))) body.reminders = googleReminders(input.reminders);
    if (input.busy !== undefined && differs(input.busy, event.busy)) body.transparency = input.busy ? 'opaque' : 'transparent';
    if (input.visibility !== undefined && differs(input.visibility, event.visibility)) body.visibility = input.visibility;
    if (input.addMeet === true && !conference) body.conferenceData = meetRequest(requestId);
    if (input.addMeet === false && (!changesOnly || conference)) body.conferenceData = null;
    return body;
  }
  requestId(event, etag) { // Google ignores a request id it has seen on the event, so Meet added again needs a new one; a retry repeats it
    const base = event.bookingId || event.eventId;
    return etag ? `${base}-${crypto.createHash('sha256').update(etag).digest('hex').slice(0, 8)}` : base;
  }
  async update(cal, event, input, { notify = false, etag = null, scope = 'one', seriesEtag = null } = {}) {
    this.checkReminders(input);
    if (!event.canEdit && hasGuests(input.guests)) {
      const id = event.seriesId && scope === 'all' ? event.seriesId : event.eventId;
      const attendees = await this.guestList(cal, id, input.guests);
      const item = await write(this, 'PATCH', this.eventPath(cal, id), send(notify), { attendees }, id === event.eventId ? etag : seriesEtag);
      return id === event.eventId ? toEvent(item, cal) : null;
    }
    if (event.seriesId && scope === 'all') return this.updateSeries(cal, event, input, { notify, seriesEtag });
    if (event.seriesId && scope === 'following') return this.split(cal, event, input, { notify, seriesEtag });
    const zone = input.timeZone || event.timeZone;
    const endZone = input.timeZone && input.timeZone !== event.timeZone ? input.timeZone : event.endTimeZone || event.timeZone;
    const body = { summary: input.title, location: input.location, ...(input.description !== event.description ? { description: input.description } : {}), ...times(input, zone, { patch: true, endTimeZone: endZone }) };
    if (hasGuests(input.guests)) body.attendees = await this.guestList(cal, event.eventId, input.guests);
    if (typeof input.recurrence === 'string' && !event.seriesId) body.recurrence = [`RRULE:${input.recurrence}`];
    Object.assign(body, this.extras(input, event, { requestId: this.requestId(event, etag) }));
    return toEvent(await write(this, 'PATCH', this.eventPath(cal, event.eventId), send(notify), body, etag), cal);
  }
  async guestList(cal, id, diff, item = null) { // Google replaces the whole guest list: the diff goes onto a fresh copy with every guest, room and answer
    const fresh = item || (await this.request('GET', this.eventPath(cal, id), { query: { maxAttendees: 1000 } }));
    if (!fresh || fresh.status === 'cancelled') throw calendarError('not_found', t('errors.calendar.notFound'));
    if (fresh.attendeesOmitted) throw calendarError('refused', t('errors.calendar.guestListPartial'));
    return applyGuests(fresh.attendees || [], diff);
  }
  async master(cal, event, seriesEtag = null) {
    const item = await this.request('GET', this.eventPath(cal, event.seriesId), { query: { maxAttendees: 1000 } });
    if (!item || item.status === 'cancelled' || !Array.isArray(item.recurrence)) throw calendarError('not_found', t('errors.calendar.notFound'));
    // Checked before anything is written, so a split never makes a new series it then has to take back.
    if (seriesEtag && item.etag && seriesEtag !== item.etag) throw calendarError('changed', t('errors.calendar.changed'));
    return item;
  }
  zoneOf(item, cal) { return item.start?.timeZone || cal.timeZone || this.zone(); }
  shiftMaster(master, event, input, zone) {
    const m = master.start; const mAllDay = Boolean(m.date);
    const endZone = master.end?.timeZone || zone;
    const iso = (ms) => new Date(ms).toISOString();
    const timed = (start, end, z, ez) => ({ start: { date: null, dateTime: iso(start), timeZone: z }, end: { date: null, dateTime: iso(end), timeZone: ez } });
    const dated = (start, end) => ({ start: { dateTime: null, timeZone: null, date: start }, end: { dateTime: null, timeZone: null, date: end } });
    if (input.allDay && event.allDay && mAllDay) {
      const to = addDays(m.date, daysBetween(event.startDate, input.startDate));
      return { ...dated(to, addDays(master.end.date, daysBetween(event.endDate, input.endDate))), from: m.date, to };
    }
    if (!input.allDay && !event.allDay && !mAllDay) {
      const ms = Date.parse(m.dateTime);
      const start = instantOf(shifted(wall(ms, zone), wallDelta(wall(event.start, zone), wall(input.start, zone))), zone);
      let end = instantOf(shifted(wall(Date.parse(master.end.dateTime), endZone), wallDelta(wall(event.end, endZone), wall(input.end, endZone))), endZone);
      if (end <= start) end = start + (input.end - input.start);
      return { ...timed(start, end, input.timeZone || zone, input.timeZone || endZone), from: wall(ms, zone).date, to: wall(start, input.timeZone || zone).date };
    }
    const z = input.allDay ? zone : input.timeZone || zone;
    const from = mAllDay ? m.date : wall(Date.parse(m.dateTime), z).date;
    const opened = event.allDay ? event.startDate : wall(event.start, z).date;
    if (input.allDay) {
      const to = addDays(from, daysBetween(opened, input.startDate));
      return { ...dated(to, addDays(to, daysBetween(input.startDate, input.endDate))), from, to };
    }
    const target = wall(input.start, z);
    const first = { date: addDays(from, daysBetween(opened, target.date)), minutes: target.minutes };
    const start = instantOf(first, z);
    return { ...timed(start, instantOf(shifted(first, wallDelta(target, wall(input.end, z))), z), z, z), from, to: first.date };
  }
  fieldChanges(master, event, input) {
    const body = {};
    if (input.title !== event.title) body.summary = input.title;
    if (input.location !== event.location) body.location = input.location;
    if (input.description !== event.description) body.description = input.description;
    const conference = event.conference || conferenceOf(master);
    return Object.assign(body, this.extras(input, event, { changesOnly: true, conference, requestId: this.requestId({ eventId: master.id, bookingId: event.bookingId }, master.etag) }));
  }
  seriesChanges(cal, master, event, input, gone = []) {
    const body = this.fieldChanges(master, event, input);
    const zone = this.zoneOf(master, cal);
    const lines = master.recurrence || [];
    let extra = lines.filter((l) => !isRule(l)); let rules = lines.filter(isRule).map((l) => l.slice(6));
    let changed = false;
    if (movedTimes(event, input)) {
      const { start, end, from, to } = this.shiftMaster(master, event, input, zone);
      Object.assign(body, { start, end });
      if (typeof input.recurrence !== 'string') {
        const moved = rules.map((r) => moveRule(r, from, to));
        changed = moved.some((r, i) => r !== rules[i]);
        rules = moved;
      }
      const fromAllDay = Boolean(master.start.date); const toAllDay = Boolean(start.date);
      const toZone = toAllDay ? zone : start.timeZone || zone;
      const first = timeWall(master.start, zone); const shift = wallDelta(first, timeWall(start, toZone));
      if (shift || toZone !== zone || toAllDay !== fromAllDay) {
        const next = shiftLines(extra, zone, toZone, toAllDay, shift);
        const key = (w) => `${w.date} ${w.minutes}`; // deleted ones become EXDATEs only at the series' time: older ones moved along could hide a real one
        const excluded = new Set(extra.map((l) => lineDates(l, zone)).filter((d) => d && d.kind === 'EXDATE').flatMap((d) => d.values.map((v) => key(valueWall(v, zone)))));
        const deleted = gone.map((i) => originalWall(i, zone)).filter((w) => (fromAllDay || w.minutes === first.minutes) && !excluded.has(key(w)));
        if (deleted.length) next.push(dateLine('EXDATE', deleted.map((w) => shifted(w, shift)), toZone, toAllDay));
        changed = changed || next.length !== extra.length || next.some((l, i) => l !== extra[i]);
        extra = next;
      }
    }
    if (typeof input.recurrence === 'string') body.recurrence = [`RRULE:${input.recurrence}`, ...extra];
    else if (input.recurrence === null) body.recurrence = extra.filter((l) => /^RDATE/i.test(l));
    else if (changed) body.recurrence = [...rules.map((r) => `RRULE:${r}`), ...extra];
    return body;
  }
  async updateSeries(cal, event, input, { notify = false, seriesEtag = null } = {}) {
    const master = await this.master(cal, event, seriesEtag);
    const gone = movedStart(event, input) ? (await this.exceptions(cal, master)).filter((i) => i.status === 'cancelled') : [];
    const body = this.seriesChanges(cal, master, event, input, gone);
    if (hasGuests(input.guests)) body.attendees = await this.guestList(cal, master.id, input.guests, master);
    if (Object.keys(body).length) await write(this, 'PATCH', this.eventPath(cal, master.id), send(notify), body, seriesEtag || master.etag);
    return null;
  }
  async splitPoint(cal, event, zone, allDay) {
    let original = event.originalStart;
    if (original === null || original === undefined) {
      const item = await this.request('GET', this.eventPath(cal, event.eventId));
      original = item ? originalStartOf(item) : null;
      if (original === null) throw calendarError('not_found', t('errors.calendar.notFound'));
    }
    return { ms: original, wall: allDay ? { date: dayKey(new Date(original)), minutes: 0 } : wall(original, zone) };
  }
  async exceptions(cal, master) {
    const items = await this.pages(this.eventsPath(cal), { iCalUID: master.iCalUID, showDeleted: 'true' });
    return items.filter((i) => i && i.recurringEventId === master.id && i.originalStartTime);
  }
  async laterExceptions(cal, master, split, zone) { return (await this.exceptions(cal, master)).filter((i) => wallDelta(split, originalWall(i, zone)) >= 0); }
  cutRecurrence(master, split, splitMs, zone, allDay) {
    const lines = master.recurrence || [];
    const until = allDay ? basicDate(addDays(split.date, -1)) : basicUtc(splitMs - 1000);
    const rules = lines.filter(isRule).map((l) => {
      const parts = ruleParts(l.slice(6));
      setPart(parts, 'COUNT', null); setPart(parts, 'UNTIL', until);
      return `RRULE:${ruleText(parts)}`;
    });
    return [...rules, ...splitLines(lines.filter((l) => !isRule(l)), split, zone, allDay, 0).before];
  }
  cut(cal, master, split, { zone, allDay, sendUpdates, seriesEtag }) {
    return write(this, 'PATCH', this.eventPath(cal, master.id), sendUpdates, { recurrence: this.cutRecurrence(master, split.wall, split.ms, zone, allDay) }, seriesEtag || master.etag);
  }
  async cutHeld(cal, master, split, { zone, allDay, first }) {
    try {
      const now = await this.request('GET', this.eventPath(cal, master.id));
      return !now || now.status === 'cancelled' || !Array.isArray(now.recurrence) ? null : endsBefore(now.recurrence, first, split, zone, allDay);
    } catch (_) { return null; }
  }
  async dropLater(cal, later) {
    for (const item of later) if (item.status !== 'cancelled') await this.request('DELETE', this.eventPath(cal, item.id), { query: { sendUpdates: 'none' } }).catch(() => {});
  }
  // "This and following": the new series (an id a retry repeats) is made first, then the old one cut; a refused cut undoes it.
  async split(cal, event, input, { notify = false, seriesEtag = null } = {}) {
    const { master, zone, allDay, split, first } = await splitAt(this, cal, event, seriesEtag);
    if (wallDelta(first, split.wall) <= 0) return this.updateSeries(cal, event, input, { notify, seriesEtag });
    const sendUpdates = send(notify); const later = await this.laterExceptions(cal, master, split.wall, zone);
    const moved = movedTimes(event, input); const changes = this.fieldChanges(master, event, input);
    const lines = master.recurrence || []; const repeats = typeof input.recurrence === 'string' || (input.recurrence !== null && lines.some(isRule));
    const own = repeats ? null : later.find((i) => i.id === event.eventId && i.status !== 'cancelled') || null;
    const durationDays = allDay ? daysBetween(master.start.date, master.end.date) : 0; const endZone = master.end?.timeZone || zone;
    const mins = allDay ? 0 : wallDelta(wall(Date.parse(master.start.dateTime), zone), wall(Date.parse(master.end.dateTime), endZone));
    const newZone = (moved || !repeats) && !input.allDay ? input.timeZone || zone : zone;
    let startTimes; let newStart = split.wall;
    if (moved || !repeats) {
      startTimes = times(input, input.timeZone || zone, { endTimeZone: input.timeZone || endZone });
      newStart = input.allDay ? { date: input.startDate, minutes: 0 } : wall(input.start, newZone);
    } else if (allDay) startTimes = { start: { date: split.wall.date }, end: { date: addDays(split.wall.date, durationDays) } };
    else {
      const end = instantOf(shifted(split.wall, mins), zone);
      startTimes = { start: { dateTime: new Date(split.ms).toISOString(), timeZone: zone }, end: { dateTime: new Date(end).toISOString(), timeZone: endZone } };
    }
    const newAllDay = Boolean(startTimes.start.date); const shift = wallDelta(split.wall, newStart);
    const rules = typeof input.recurrence === 'string' ? [input.recurrence] : input.recurrence === null ? [] : lines.filter(isRule).map((line) => {
      const parts = ruleParts(moveRule(line.slice(6), split.wall.date, newStart.date));
      const count = rulePart(parts, 'COUNT');
      if (count) setPart(parts, 'COUNT', String(Math.max(1, Number(count) - countBefore(line.slice(6), first, split.wall, allDay))));
      return ruleText(parts);
    });
    const { after } = splitLines(lines.filter((l) => !isRule(l)), split.wall, zone, newAllDay, shift, newZone);
    const gone = later.filter((i) => i.status === 'cancelled').map((i) => shifted(originalWall(i, zone), shift));
    if (gone.length && rules.length) after.push(dateLine('EXDATE', gone, newZone, newAllDay));
    const id = splitId(master.id, split.ms, !repeats);
    const body = { id, ...pick(master, COPIED), ...startTimes, ...(own ? ownFields(own, master) : {}), ...changes };
    if (rules.length) body.recurrence = [...rules.map((r) => `RRULE:${r}`), ...after];
    if (hasGuests(input.guests)) body.attendees = await this.guestList(cal, (own || master).id, input.guests, own || master);
    if (master.conferenceData && !('conferenceData' in changes)) body.conferenceData = copyConference(master.conferenceData);
    if (body.conferenceData && body.conferenceData.createRequest) body.conferenceData.createRequest.requestId = id;
    let made;
    try { made = await write(this, 'POST', this.eventsPath(cal), sendUpdates, body); } catch (err) {
      if (err.code !== 'conflict') throw err;
      const { id: _, ...rest } = body; // made by an earlier try whose answer got lost, or deleted again since
      made = await write(this, 'PATCH', this.eventPath(cal, id), sendUpdates, { ...rest, status: 'confirmed' });
    }
    const undo = async (err) => {
      try { await this.request('DELETE', this.eventPath(cal, made.id), { query: { sendUpdates } }); } catch (_) { throw err; }
      if (err && err.code === 'changed') throw err;
      throw calendarError('split_failed', t('errors.calendar.splitFailed'), { cause: err && err.code });
    };
    try { if (repeats) await this.copyExceptions(cal, master, made, later, { event, input, moved, shift, zone, newZone }); } catch (err) { await undo(err); }
    await cutOr(this, cal, master, split, { zone, allDay, sendUpdates, seriesEtag, first }, undo);
    await this.dropLater(cal, later);
    return repeats ? null : toEvent(made, cal);
  }
  async copyExceptions(cal, master, made, later, { event, input, moved, shift, zone, newZone = zone }) {
    for (const item of later) {
      const edited = item.id === event.eventId;
      if (item.status === 'cancelled' || (edited && moved)) continue;
      const body = ownFields(item, master);
      if (edited) for (const k of Object.keys(this.fieldChanges(master, event, input))) delete body[k];
      const original = originalWall(item, zone);
      if (!sameTime(item.start, item.originalStartTime)) Object.assign(body, { start: item.start, end: item.end });
      if (!Object.keys(body).length) continue;
      const at = shifted(original, shift); const originalStart = item.originalStartTime.date ? at.date : new Date(instantOf(at, newZone)).toISOString();
      const page = await this.request('GET', `${this.eventPath(cal, made.id)}/instances`, { query: { originalStart, showDeleted: 'true' } });
      const instance = ((page && page.items) || [])[0];
      if (!instance) continue;
      if (instance.status === 'cancelled') body.status = 'confirmed'; // left deleted by an earlier try that was taken back
      await write(this, 'PATCH', this.eventPath(cal, instance.id), 'none', body);
    }
  }
  async remove(cal, event, { notify = false, scope, series = false, etag = null, seriesEtag = null } = {}) {
    const which = scope || (series ? 'all' : 'one'); const sendUpdates = send(notify);
    const del = (id, version) => this.request('DELETE', this.eventPath(cal, id), { query: { sendUpdates }, etag: version });
    if (!event.seriesId || which === 'one') await del(event.eventId, etag);
    else if (which === 'all') await del(event.seriesId, seriesEtag);
    else {
      const { master, zone, allDay, split, first } = await splitAt(this, cal, event, seriesEtag);
      if (wallDelta(first, split.wall) <= 0) await del(master.id, seriesEtag || master.etag);
      else {
        const later = await this.laterExceptions(cal, master, split.wall, zone);
        await cutOr(this, cal, master, split, { zone, allDay, sendUpdates, seriesEtag, first }, (err) => { throw err; });
        await this.dropLater(cal, later);
      }
    }
  }
  async respond(cal, event, response, { series = false } = {}) { // only the user's entry with attendeesOmitted, so other guests' answers stay
    const id = series && event.seriesId ? event.seriesId : event.eventId;
    const item = await this.request('GET', this.eventPath(cal, id));
    const me = (item.attendees || []).find((a) => a.self);
    if (!me) throw calendarError('not_invited', t('errors.calendar.notInvited'));
    await write(this, 'PATCH', this.eventPath(cal, id), 'all', { attendeesOmitted: true, attendees: [{ ...me, responseStatus: response }] });
  }
  async series(cal, event) {
    if (!event.seriesId) throw calendarError('not_found', t('errors.calendar.notFound'));
    const item = await this.master(cal, event);
    const zone = this.zoneOf(item, cal); const lines = item.recurrence || [];
    const rules = lines.filter(isRule).map((l) => l.slice(6)); const extra = lines.filter((l) => !isRule(l));
    const exdates = extra.map((l) => lineDates(l, zone)).filter((d) => d && d.kind === 'EXDATE').flatMap((d) => d.values.map((v) => (v.at === null ? localDay(v.date) : v.at)));
    const e = toEvent(item, cal);
    return { rule: rules[0] || null, rules, extra, exdates, start: e.start, end: e.end, allDay: e.allDay, startDate: e.startDate, endDate: e.endDate, timeZone: e.timeZone, etag: e.etag };
  }
  async move(cal, event, toCal, { notify = false } = {}) {
    const item = await this.request('POST', `${this.eventPath(cal, event.seriesId || event.eventId)}/move`, { query: { destination: toCal.id, sendUpdates: send(notify) } });
    return toEvent(item, toCal);
  }
}
const shown = (i) => i && i.status !== 'cancelled' && i.eventType !== 'workingLocation' && i.start; // working locations are a status, not on the schedule
const meetRequest = (requestId) => ({ createRequest: { requestId: String(requestId || crypto.randomUUID()), conferenceSolutionKey: { type: 'hangoutsMeet' } } });
const send = (notify) => (notify ? 'all' : 'none');
const write = (gc, method, path, sendUpdates, body, etag) => gc.request(method, path, { query: { sendUpdates, conferenceDataVersion: 1 }, body, etag });
const copyConference = (cd) => Object.fromEntries(['conferenceId', 'conferenceSolution', 'entryPoints', 'notes', 'parameters', 'signature'].filter((k) => cd[k] !== undefined).map((k) => [k, cd[k]]));
const pick = (item, keys) => Object.fromEntries(keys.filter((k) => item[k] !== undefined).map((k) => [k, JSON.parse(JSON.stringify(item[k]))]));
const ownFields = (item, master) => Object.fromEntries(OWN_FIELDS.filter((k) => k in item && JSON.stringify(item[k]) !== JSON.stringify(master[k])).map((k) => [k, item[k]]));
const rezoned = (event, input) => input.allDay !== event.allDay || (input.timeZone !== undefined && input.timeZone !== event.timeZone);
const movedTimes = (event, input) => rezoned(event, input) || (input.allDay ? input.startDate !== event.startDate || input.endDate !== event.endDate : input.start !== event.start || input.end !== event.end);
const movedStart = (event, input) => rezoned(event, input) || (input.allDay ? input.startDate !== event.startDate : input.start !== event.start);
const sameTime = (a, b) => !a || !b || (a.date ? a.date === b.date : Date.parse(a.dateTime) === Date.parse(b.dateTime));
async function listPages(gc, path, query, max, enough = Infinity) {
  const items = []; let pageToken;
  for (let i = 0; i < max && items.length < enough; i++) {
    const page = await gc.request('GET', path, { query: { ...query, pageToken } });
    items.push(...((page && page.items) || []));
    pageToken = page && page.nextPageToken;
    if (!pageToken) return { items, more: false };
  }
  return { items, more: true };
}
async function splitAt(gc, cal, event, seriesEtag) {
  const master = await gc.master(cal, event, seriesEtag);
  const zone = gc.zoneOf(master, cal); const allDay = Boolean(master.start.date);
  const split = await gc.splitPoint(cal, event, zone, allDay);
  return { master, zone, allDay, split, first: timeWall(master.start, zone) };
}
async function cutOr(gc, cal, master, split, opts, failed) { // a cut with no answer or a 5xx may have held: undoing the new half would lose later occurrences
  try { await gc.cut(cal, master, split, opts); } catch (err) {
    const held = maybeWritten(err) ? await gc.cutHeld(cal, master, split, opts) : false;
    if (held === null) throw calendarError('unsure', t('errors.calendar.splitUnsure'), { partial: true, reason: err.code || null });
    if (!held) await failed(err);
  }
}
module.exports = { GoogleCalendar, toEvent, apiError, calendarError, maybeWritten, dayKey, localDay, plainDescription, hexColor, moveRule, countBefore, shiftLines, splitId, hasGuests, applyGuests };
