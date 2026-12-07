'use strict';
const { t } = require('../../i18n');
// iCalendar objects (RFC 5545) as CalDAV servers and the demo keep them: read into events, series expanded, and changed.
const crypto = require('crypto');
const ICAL = require('ical.js');
const { calendarError, localDay, dayKey, plainDescription } = require('./google');
const { isZone, DAY, WEEKDAYS: DAYS, daysInMonth: daysIn, pad } = require('./zone');
const { vtimezone } = require('./vtimezone');
// Occurrences stepped through per series; a series that needs more fails the fetch instead of going missing.
const MAX_STEPS = 100000;
const PRODID = '-//Rukoo Mail//Calendar//EN';
const PARTSTAT = { ACCEPTED: 'accepted', DECLINED: 'declined', TENTATIVE: 'tentative', 'NEEDS-ACTION': 'needsAction' };
const ANSWER = { accepted: 'ACCEPTED', tentative: 'TENTATIVE', declined: 'DECLINED' };
const VIDEO = /^https:\/\/([a-z0-9-]+\.)*(zoom\.us|teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|meet\.jit\.si|whereby\.com|webex\.com)\/\S*$/i;
const CLASSES = { PUBLIC: 'public', PRIVATE: 'private', CONFIDENTIAL: 'confidential' };
// RFC 9074: the alarm that says the event has none, so "no reminders" isn't read back as "unknown".
const NO_ALARM = '1976-04-01T00:55:45Z';
// A change to these, or to the times, sends invitations again (RFC 5546 2.1.4), so only they raise SEQUENCE.
const SIGNIFICANT = ['rrule', 'rdate', 'exdate', 'status', 'location'];
const BOOKING = 'x-rukoo-booking';
const notFound = () => calendarError('not_found', t('errors.calendar.notFound'));
const refused = (key) => calendarError('refused', t(key));
const tooMany = () => calendarError('too_many', t('errors.calendar.tooMany'));
const val = (comp, name) => String(comp.getFirstPropertyValue(name) || '');
const upper = (comp, name) => val(comp, name).toUpperCase();
const raw = (comp, name) => String(comp.getFirstPropertyValue(name) ?? '');
const dateText = (time) => `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}`;
const toSecond = (ms) => Math.floor(ms / 1000) * 1000;
// A clock reading taken as if it were UTC (a "wall" time), so a difference between two is a difference on the clock.
const onClock = (c) => Date.UTC(c.year, c.month - 1, c.day, c.hour || 0, c.minute || 0, c.second || 0);
const dateWall = (date) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
const localTime = (c) => new Date(c.year, c.month - 1, c.day, c.hour, c.minute, c.second).getTime();
function clockParts(wall) {
  const d = new Date(wall);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
}
function localParts(ms) {
  const d = new Date(ms);
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() };
}
function plusDays(from, n) { const d = new Date(from); d.setDate(d.getDate() + n); return d; }
const nextDay = (date) => dayKey(plusDays(localDay(date), 1));
function utcStamp(ms) {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}
const formatters = new Map();
function zoneFormatter(tzid) {
  if (formatters.has(tzid)) return formatters.get(tzid);
  let f = null;
  try {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tzid, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  } catch (_) {}
  formatters.set(tzid, f); return f;
}
function wallClock(f, ms) {
  const v = {}; for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') v[p.type] = Number(p.value);
  return { year: v.year, month: v.month, day: v.day, hour: v.hour % 24, minute: v.minute, second: v.second };
}
// The second pass settles the hour around a clock change.
function fromWallClock(time, f) {
  const wall = Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
  const offset = (ms, c = wallClock(f, ms)) => Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, c.second) - toSecond(ms);
  return wall - offset(wall - offset(wall));
}
const floating = (time) => !time.zone || time.zone === ICAL.Timezone.localTimezone || time.zone.tzid === 'floating';
const utcTime = (time) => !time.isDate && time.zone === ICAL.Timezone.utcTimezone;
// Dates are local midnight, as Google's are; a time without a zone is floating, the same clock time wherever the PC is.
function instant(time, tzid) {
  if (time.isDate) return localDay(dateText(time));
  if (!floating(time)) return time.toUnixTime() * 1000;
  const f = tzid && zoneFormatter(tzid); return f ? fromWallClock(time, f) : localTime(time);
}
const tzidOf = (comp, name) => comp.getFirstProperty(name)?.getParameter('tzid') || null;
const ridOf = (time, tzid) => (time.isDate ? dateText(time).replace(/-/g, '') : utcStamp(instant(time, tzid)));
function ridInstant(rid) {
  const s = String(rid || ''); if (/^\d{8}$/.test(s)) return localDay(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`);
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) : NaN;
}
const zoneParam = (time, tzid) => (time.isDate || time.zone === ICAL.Timezone.utcTimezone ? null : (time.zone && !floating(time) && time.zone.tzid) || tzid || null);
function property(name, value, params = {}) {
  const p = new ICAL.Property(name); p.setValue(value);
  for (const [k, v] of Object.entries(params)) if (v) p.setParameter(k, v);
  return p;
}
function setTime(comp, name, { time, tzid }) { comp.removeAllProperties(name); comp.addProperty(property(name, time, { tzid })); }
function retime(comp, start, end) { comp.removeAllProperties('duration'); setTime(comp, 'dtstart', start); setTime(comp, 'dtend', end); }
const dateValue = (date) => ({ time: ICAL.Time.fromDateString(date), tzid: null });
function clock(tzid, vcal) {
  if (tzid === 'UTC') return { toWall: (ms) => toSecond(ms), fromWall: (w) => w };
  const zone = tzid && vcal ? vcal.getTimeZoneByID(tzid) : null;
  if (zone) {
    const fromWall = (w) => ICAL.Time.fromData({ ...clockParts(w), isDate: false }, zone).toUnixTime() * 1000;
    // ical.js converts from UTC as if the reading were the zone's own, off around a clock change; the way back is exact.
    const toWall = (ms) => {
      const at = toSecond(ms); let w = at + zone.utcOffset(ICAL.Time.fromJSDate(new Date(at), true)) * 1000;
      for (let i = 0, back; i < 3 && (back = fromWall(w)) !== at; i++) w += at - back;
      return w;
    };
    return { toWall, fromWall };
  }
  const f = tzid && zoneFormatter(tzid);
  if (f) return { toWall: (ms) => onClock(wallClock(f, ms)), fromWall: (w) => fromWallClock(clockParts(w), f) };
  return { toWall: (ms) => onClock(localParts(ms)), fromWall: (w) => localTime(clockParts(w)) };
}
function frameOf(comp) {
  const p = comp.getFirstProperty('dtstart'); const time = p.getFirstValue();
  return time.isDate ? { allDay: true, tzid: null } : { allDay: false, tzid: utcTime(time) ? 'UTC' : p.getParameter('tzid') || null };
}
const frameClock = (frame, vcal) => clock(frame.allDay ? null : frame.tzid, vcal);
const named = (tzid) => Boolean(tzid) && tzid !== 'UTC';
const knownZone = (tzid, vcal) => named(tzid) && Boolean((vcal && vcal.getTimeZoneByID(tzid)) || zoneFormatter(tzid));
function wallIn(time, tzid, frame, vcal) {
  if (time.isDate) return Date.UTC(time.year, time.month - 1, time.day);
  const own = utcTime(time) ? 'UTC' : tzid || null;
  return !frame.allDay && own === frame.tzid ? onClock(time) : frameClock(frame, vcal).toWall(instant(time, tzid));
}
function timeFromWall(wall, frame) {
  const c = clockParts(wall);
  if (frame.allDay) return { time: ICAL.Time.fromData({ year: c.year, month: c.month, day: c.day, isDate: true }), tzid: null };
  if (frame.tzid === 'UTC') return { time: ICAL.Time.fromData({ ...c, isDate: false }, ICAL.Timezone.utcTimezone), tzid: null };
  return { time: ICAL.Time.fromData({ ...c, isDate: false }), tzid: frame.tzid };
}
function ridAt(wall, frame, vcal) {
  const c = clockParts(wall);
  return frame.allDay ? `${pad(c.year, 4)}${pad(c.month)}${pad(c.day)}` : utcStamp(frameClock(frame, vcal).fromWall(wall));
}
// A clock time the zone shows twice (the hour the clocks go back) is written in UTC: readers take the first of the two.
function writeTime(ms, tzid, vcal) {
  const utc = { time: ICAL.Time.fromJSDate(new Date(ms), true), tzid: null };
  if (!knownZone(tzid, vcal)) return utc;
  const c = clock(tzid, vcal); const at = toSecond(ms);
  const w = c.toWall(at);
  if (c.fromWall(w) !== at) return utc;
  for (const d of [1800000, 3600000, 7200000]) if (c.toWall(at - d) === w || c.toWall(at + d) === w) return utc;
  return { time: ICAL.Time.fromData({ ...clockParts(w), isDate: false }), tzid };
}
// A series' start or end stays a clock time in its zone, which the rule follows; in UTC it would drift by a clock change.
function writeSeriesTime(ms, tzid, vcal) {
  if (!knownZone(tzid, vcal)) return writeTime(ms, tzid, vcal);
  return { time: ICAL.Time.fromData({ ...clockParts(clock(tzid, vcal).toWall(ms)), isDate: false }), tzid };
}
const zoneOrNull = (zone) => (zone === 'UTC' || (typeof zone === 'string' && isZone(zone)) ? zone : null);
function parseObject(text) {
  const jcal = ICAL.parse(String(text || '')); const vcal = new ICAL.Component(typeof jcal[0] === 'string' ? jcal : jcal[0]);
  if (vcal.name !== 'vcalendar') throw new Error('not a calendar');
  const vevents = vcal.getAllSubcomponents('vevent');
  return { vcal, master: vevents.find((v) => !v.hasProperty('recurrence-id')) || null, exceptions: vevents.filter((v) => v.hasProperty('recurrence-id')) };
}
const recurring = (comp) => Boolean(comp && (comp.hasProperty('rrule') || comp.hasProperty('rdate')));
const cancelled = (comp) => upper(comp, 'status') === 'CANCELLED';
const exceptionRid = (x) => ridOf(x.getFirstPropertyValue('recurrence-id'), tzidOf(x, 'recurrence-id'));
const exceptionAt = (x) => instant(x.getFirstPropertyValue('recurrence-id'), tzidOf(x, 'recurrence-id'));
const ranged = (x) => /^thisandfuture$/i.test(String(x.getFirstProperty('recurrence-id').getParameter('range') || ''));
function span(comp) { const tzid = tzidOf(comp, 'dtstart'); return { ev: new ICAL.Event(comp), tzid, endTzid: tzidOf(comp, 'dtend') || tzid }; }
// RDATE and EXDATE in the start's frame (moments or clock times), or an EXDATE written another way would never match.
function stepper(master) {
  const start = master.getFirstPropertyValue('dtstart');
  if (!start || start.isDate || !(master.hasProperty('exdate') || master.hasProperty('rdate'))) return master;
  const own = tzidOf(master, 'dtstart'); const clockTime = floating(start);
  const f = clockTime && own ? zoneFormatter(own) : null;
  const frame = (ms) => (clockTime ? ICAL.Time.fromData({ ...(f ? wallClock(f, ms) : localParts(ms)), isDate: false }) : ICAL.Time.fromJSDate(new Date(ms), true));
  const convert = (time, tzid) => {
    if (!time || typeof time.isDate !== 'boolean' || time.isDate) return time;
    if (clockTime ? floating(time) && (!tzid || tzid === own || !zoneFormatter(tzid)) : !floating(time)) return time;
    return frame(instant(time, tzid));
  };
  let converted = false;
  const values = (name) =>
    master.getAllProperties(name).map((p) =>
      p.getValues().map((v) => { const next = convert(v, p.getParameter('tzid') || null); if (next !== v) converted = true; return next; })
    );
  const lists = [['exdate', values('exdate')], ['rdate', values('rdate')]];
  if (!converted) return master;
  const vcal = new ICAL.Component(['vcalendar', [], []]);
  for (const zone of master.parent ? master.parent.getAllSubcomponents('vtimezone') : []) vcal.addSubcomponent(clone(zone));
  const copy = clone(master); vcal.addSubcomponent(copy);
  for (const [name, list] of lists) {
    copy.removeAllProperties(name);
    for (const vals of list) { const p = new ICAL.Property(name); p.setValues(vals); copy.addProperty(p); }
  }
  return copy;
}
function* starts(master) {
  const it = new ICAL.Event(stepper(master)).iterator();
  for (let i = 0, next; i < MAX_STEPS; i++) { if (!(next = it.next())) return; yield next; }
  throw tooMany();
}
function occurrenceStart(master, rid) {
  const tzid = tzidOf(master, 'dtstart');
  for (const time of starts(master)) { const r = ridOf(time, tzid); if (r === rid) return time; if (r > rid && r.length === rid.length) return null; }
  return null;
}
function person(p) {
  return { name: String(p.getParameter('cn') || '').trim(), address: String(p.getFirstValue() || '').replace(/^mailto:/i, '').trim().toLowerCase() };
}
const roomOrResource = (p) => /^(room|resource)$/i.test(String(p.getParameter('cutype') || ''));
function meetingLink(comp, location, description, video = VIDEO) {
  const candidates = [comp.getFirstPropertyValue('x-google-conference'), comp.getFirstPropertyValue('url'), location, ...(String(description).match(/https:\/\/[^\s<>"']+/g) || [])];
  return candidates.map((v) => String(v || '').trim()).find((v) => video.test(v)) || null;
}
const invitesOf = (cal) => (cal.invites === 'provider' || cal.invites === 'none' ? cal.invites : cal.scheduling === true ? 'provider' : 'none');
function triggerMinutes(alarm, start, length) {
  const p = alarm.getFirstProperty('trigger'); const value = p && p.getFirstValue();
  if (!value) return null;
  let seconds;
  if (value instanceof ICAL.Duration) seconds = -value.toSeconds() - (/^end$/i.test(String(p.getParameter('related') || '')) ? length / 1000 : 0);
  else if (value instanceof ICAL.Time) seconds = (start - value.toUnixTime() * 1000) / 1000;
  else return null;
  return Number.isFinite(seconds) ? Math.round(seconds / 60) : null;
}
const actionOf = (alarm) => upper(alarm, 'action');
function readReminders(comp, start, length) {
  const alarms = comp.getAllSubcomponents('valarm'); if (!alarms.length) return null;
  const overrides = [];
  for (const a of alarms.filter((x) => !x.hasProperty('related-to'))) {
    const action = actionOf(a);
    const method = action === 'EMAIL' ? 'email' : action === 'DISPLAY' || action === 'AUDIO' ? 'popup' : null;
    const minutes = method && triggerMinutes(a, start, length);
    if (method && minutes !== null && !overrides.some((r) => r.method === method && r.minutes === minutes)) overrides.push({ method, minutes });
  }
  return { useDefault: false, overrides: overrides.sort((a, b) => a.minutes - b.minutes) };
}
function toEvent(comp, { cal, href, etag, me, rid = null, seriesId = null, locked = false, startTime, endTime, tzid, endTzid, original = null, local = false, video = VIDEO }) {
  const allDay = startTime.isDate; let start = instant(startTime, tzid);
  let end = endTime ? instant(endTime, endTzid) : start; const startDate = allDay ? dateText(startTime) : null;
  let endDate = allDay && endTime && endTime.isDate ? dateText(endTime) : null;
  if (allDay && (!endDate || end <= start)) { endDate = nextDay(startDate); end = localDay(endDate); }
  if (end < start) end = start;
  const org = comp.getFirstProperty('organizer'); const host = org && person(org);
  const organizer = host ? { ...host, self: !host.address || me.has(host.address) } : null; const own = !organizer || organizer.self;
  // Rooms and resources aren't shown as guests, but a change still reaches them.
  const everyone = comp.getAllProperties('attendee').map((p) => {
    const who = person(p);
    const response = PARTSTAT[String(p.getParameter('partstat') || 'NEEDS-ACTION').toUpperCase()] || 'needsAction';
    const isOrganizer = Boolean(organizer && organizer.address && organizer.address === who.address);
    return { ...who, response, self: me.has(who.address), organizer: isOrganizer, optional: /^opt-participant$/i.test(String(p.getParameter('role') || '')), booked: roomOrResource(p) };
  }).filter((a) => a.address);
  const attendees = everyone.filter((a) => !a.booked).map(({ booked, ...a }) => a); const mine = attendees.find((a) => a.self);
  // With guests, only where the server sends the invitations; elsewhere a change could email them without Rukoo asking.
  const invites = invitesOf(cal); const guests = everyone.filter((a) => !a.self && !(own && a.organizer));
  const changeable = Boolean(cal.writable && own && !locked && (local || invites === 'provider' || !guests.length));
  const location = val(comp, 'location').trim(); const description = plainDescription(comp.getFirstPropertyValue('description'));
  // A TZID is the sender's text: only a zone the PC knows by name, or UTC, reaches the store.
  const zone = zoneOrNull(tzid) || (!allDay && utcTime(startTime) ? 'UTC' : null);
  // A booking id counts only on an event the user organizes: anyone can send an invitation that carries one.
  const booking = own ? val(comp, BOOKING).trim() : '';
  return {
    calendarId: cal.id, eventId: rid ? `${href}#${rid}` : href, etag: etag || null, eventType: 'default', seriesId, uid: val(comp, 'uid') || null,
    originalStart: original, recurring: Boolean(seriesId), title: val(comp, 'summary'), location, description, allDay, start, end, startDate, endDate,
    timeZone: zone, endTimeZone: zoneOrNull(endTzid) || zone, status: upper(comp, 'status') === 'TENTATIVE' ? 'tentative' : 'confirmed',
    busy: upper(comp, 'transp') !== 'TRANSPARENT', visibility: CLASSES[upper(comp, 'class')] || 'default', reminders: readReminders(comp, start, end - start),
    response: mine && !own ? mine.response : null, canEdit: changeable, canDelete: changeable,
    canRespond: local ? Boolean(mine && !own) : Boolean(mine && !own && cal.writable && invites === 'provider' && !locked),
    canInvite: !local && invites === 'provider' && cal.writable && own && !locked ? 'edit' : false, canMove: changeable && own,
    organizer, attendees, moreAttendees: false, link: null, meeting: meetingLink(comp, location, description, video), conference: null, bookingId: booking || null
  };
}
function ownEvent(comp, ctx) {
  const { ev, tzid, endTzid } = span(comp); const rid = comp.hasProperty('recurrence-id') ? exceptionRid(comp) : null;
  return toEvent(comp, { ...ctx, rid, startTime: ev.startDate, endTime: ev.endDate, tzid, endTzid, original: rid ? exceptionAt(comp) : null });
}
function clockOf(master) {
  const c = frameClock(frameOf(master), master.parent);
  return { toClock: (ms) => clockParts(c.toWall(ms)), fromClock: (parts) => c.fromWall(onClock(parts)) };
}
// From its original start each occurrence moves by shift on the series' clock, so a week stays a week across summer time.
function laterChanges(obj) {
  const seriesClock = clockOf(obj.master);
  return obj.exceptions.filter(ranged).map((x) => {
    const { ev, tzid: tz, endTzid } = span(x); const from = exceptionAt(x);
    const start = instant(ev.startDate, tz); const shift = onClock(seriesClock.toClock(start)) - onClock(seriesClock.toClock(from));
    return { comp: x, tz, from, shift, clock: seriesClock, length: Math.max(0, instant(ev.endDate, endTzid) - start), allDay: ev.startDate.isDate };
  }).sort((a, b) => a.from - b.from);
}
const moved = (at, change) => change.clock.fromClock(clockParts(onClock(change.clock.toClock(at)) + change.shift));
// A series with such a change is shown but locked: a change to one occurrence there would apply to every later one.
function seriesContext(obj, ctx) { const changes = laterChanges(obj); return { ...ctx, seriesId: ctx.href, locked: changes.length > 0, changes }; }
function ruleEvent(master, time, series) {
  const tzid = tzidOf(master, 'dtstart'); const { changes = [], ...ctx } = series;
  const rid = ridOf(time, tzid); const at = instant(time, tzid);
  const change = changes.filter((c) => c.from <= at).pop();
  if (!change) return toEvent(master, { ...ctx, rid, startTime: time, endTime: plusLength(master, time), tzid, endTzid: tzid, original: at });
  if (cancelled(change.comp)) return null;
  let startTime, endTime;
  if (change.allDay) {
    const d = plusDays(at, Math.round(change.shift / DAY)); startTime = ICAL.Time.fromDateString(dayKey(d));
    endTime = ICAL.Time.fromDateString(dayKey(plusDays(d, Math.max(1, Math.round(change.length / DAY)))));
  } else {
    const from = moved(at, change);
    [startTime, endTime] = [ICAL.Time.fromJSDate(new Date(from), true), ICAL.Time.fromJSDate(new Date(from + change.length), true)];
  }
  return toEvent(change.comp, { ...ctx, rid, startTime, endTime, tzid: change.tz, endTzid: change.tz, original: at });
}
function plusLength(master, time) { const end = time.clone(); end.addDuration(new ICAL.Event(master).duration); return end; }
function expand(obj, ctx, start, end) {
  const out = []; const add = (e) => e && e.start < end && e.end > start && out.push(e);
  const { master, exceptions } = obj;
  if (!recurring(master)) { for (const comp of [master, ...exceptions]) if (comp && !cancelled(comp)) add(ownEvent(comp, ctx)); return out; }
  if (cancelled(master)) return out;
  const series = seriesContext(obj, ctx); const { changes, ...own } = series;
  const tzid = tzidOf(master, 'dtstart'); const changed = new Set(exceptions.map(exceptionRid));
  // Later occurrences moved earlier come into view from after the end; a day more covers a clock change on the way.
  const ahead = Math.min(0, ...changes.map((c) => c.shift - DAY));
  for (const time of starts(master)) {
    if (instant(time, tzid) + ahead >= end) break;
    if (!changed.has(ridOf(time, tzid))) add(ruleEvent(master, time, series));
  }
  for (const x of exceptions) if (!cancelled(x)) add(ownEvent(x, own));
  return out;
}
function pick(obj, ctx, rid) {
  const { master, exceptions } = obj;
  if (!rid) return master && !recurring(master) && !cancelled(master) ? ownEvent(master, ctx) : null;
  const series = recurring(master) ? seriesContext(obj, ctx) : ctx; const { changes, ...own } = series;
  const x = exceptions.find((c) => exceptionRid(c) === rid);
  if (x) return cancelled(x) ? null : ownEvent(x, own);
  if (!recurring(master) || cancelled(master)) return null;
  const time = occurrenceStart(master, rid); return time ? ruleEvent(master, time, series) : null;
}
function splitId(eventId) {
  const s = String(eventId); const i = s.lastIndexOf('#');
  return i < 0 ? { href: s, rid: null } : { href: s.slice(0, i), rid: s.slice(i + 1) };
}
function seriesInfo(obj) {
  const { master } = obj; if (!master || !recurring(master)) throw notFound();
  const { ev, tzid, endTzid } = span(master); const allDay = ev.startDate.isDate;
  const rules = master.getAllProperties('rrule').map((p) => p.getFirstValue().toString());
  return {
    rule: rules[0] || null, rules, extra: ['rdate', 'exdate', 'exrule'].flatMap((name) => master.getAllProperties(name).map((p) => p.toICALString())),
    exdates: master.getAllProperties('exdate').flatMap((p) => p.getValues().filter((v) => v instanceof ICAL.Time).map((v) => instant(v, p.getParameter('tzid') || null))),
    start: instant(ev.startDate, tzid), end: instant(ev.endDate, endTzid), allDay, startDate: allDay ? dateText(ev.startDate) : null, endDate: allDay ? dateText(ev.endDate) : null,
    timeZone: zoneOrNull(tzid) || (!allDay && utcTime(ev.startDate) ? 'UTC' : null)
  };
}
const hasGuests = (obj) => [obj.master, ...obj.exceptions].some((c) => c && c.hasProperty('attendee'));
function firstRid(obj) {
  const { master } = obj; if (!master || !recurring(master)) return null;
  for (const time of starts(master)) return ridOf(time, tzidOf(master, 'dtstart'));
  return null;
}
function text(comp, name, value) { if (value) comp.updatePropertyWithValue(name, value); else comp.removeAllProperties(name); }
const clone = (comp) => new ICAL.Component(JSON.parse(JSON.stringify(comp.toJSON())));
const oldFields = (master) => ({ comp: master, summary: raw(master, 'summary'), location: raw(master, 'location'), description: raw(master, 'description') });
function significance(comp) {
  const { ev, tzid, endTzid } = span(comp);
  const times = ev.startDate ? [instant(ev.startDate, tzid), ev.startDate.isDate, ev.endDate ? instant(ev.endDate, endTzid) : null] : [];
  return JSON.stringify([times, ...SIGNIFICANT.map((n) => comp.getAllProperties(n).map((p) => p.toICALString()).sort())]);
}
function touch(comp, before) {
  const now = ICAL.Time.fromJSDate(new Date(), true);
  comp.updatePropertyWithValue('dtstamp', now); comp.updatePropertyWithValue('last-modified', now);
  if (before !== undefined && significance(comp) !== before) comp.updatePropertyWithValue('sequence', (Number(comp.getFirstPropertyValue('sequence')) || 0) + 1);
}
const writeBusy = (comp, busy) => text(comp, 'transp', busy === false ? 'TRANSPARENT' : null);
const writeVisibility = (comp, visibility) => text(comp, 'class', Object.keys(CLASSES).find((k) => CLASSES[k] === visibility));
function alarm(fields) { const a = new ICAL.Component('valarm'); for (const [name, value] of fields) a.addProperty(property(name, value)); return a; }
function writeReminders(comp, reminders, title) {
  if (!reminders || !Array.isArray(reminders.overrides)) return;
  const wanted = [...new Set(reminders.overrides.filter((r) => r && r.method === 'popup' && Number.isInteger(r.minutes)).map((r) => r.minutes))];
  const { ev, tzid, endTzid } = span(comp); const start = instant(ev.startDate, tzid);
  const length = instant(ev.endDate, endTzid) - start; const kept = new Set();
  for (const a of comp.getAllSubcomponents('valarm')) {
    const action = actionOf(a); const own = !a.hasProperty('related-to');
    if (action === 'EMAIL' && own) continue;
    const minutes = triggerMinutes(a, start, length);
    if ((action === 'DISPLAY' || action === 'AUDIO') && own && wanted.includes(minutes) && !kept.has(minutes)) kept.add(minutes);
    else comp.removeSubcomponent(a);
  }
  for (const minutes of wanted.filter((m) => !kept.has(m))) {
    comp.addSubcomponent(alarm([['uid', crypto.randomUUID()], ['action', 'DISPLAY'], ['description', title || 'Reminder'], ['trigger', ICAL.Duration.fromSeconds(-minutes * 60)]]));
  }
  if (!comp.getAllSubcomponents('valarm').length) comp.addSubcomponent(alarm([['uid', crypto.randomUUID()], ['action', 'NONE'], ['trigger', ICAL.Time.fromString(NO_ALARM)]]));
}
const hasDiff = (diff) => Boolean(diff && ((diff.add && diff.add.length) || (diff.remove && diff.remove.length) || (diff.optional && Object.keys(diff.optional).length)));
function attendeeProperty(address, { name = '', role = 'REQ-PARTICIPANT', partstat = 'NEEDS-ACTION', rsvp = true } = {}) {
  return property('attendee', `mailto:${address}`, { cn: name, cutype: 'INDIVIDUAL', role, partstat, rsvp: rsvp ? 'TRUE' : null });
}
function applyGuests(comp, diff, { me, organizer }) {
  if (!hasDiff(diff)) return;
  const org = comp.getFirstProperty('organizer');
  if (org && !me.has(person(org).address)) throw refused('errors.calendar.notOrganizer');
  const role = (optional) => (optional ? 'OPT-PARTICIPANT' : 'REQ-PARTICIPANT');
  const remove = new Set((diff.remove || []).map((a) => String(a).trim().toLowerCase()));
  for (const p of comp.getAllProperties('attendee')) {
    const address = person(p).address;
    if (remove.has(address) && !roomOrResource(p) && !me.has(address)) comp.removeProperty(p);
  }
  const find = (address) => comp.getAllProperties('attendee').find((p) => person(p).address === address);
  for (const g of diff.add || []) {
    const address = String(g.address || '').trim().toLowerCase();
    if (!address || me.has(address)) continue;
    const there = find(address);
    if (!there) comp.addProperty(attendeeProperty(address, { name: String(g.name || '').trim(), role: role(g.optional) }));
    else if (typeof g.optional === 'boolean' && !roomOrResource(there)) there.setParameter('role', role(g.optional));
  }
  for (const [address, optional] of Object.entries(diff.optional || {})) {
    const p = find(String(address).trim().toLowerCase());
    if (p && !roomOrResource(p) && typeof optional === 'boolean') p.setParameter('role', role(optional));
  }
  const others = comp.getAllProperties('attendee').filter((p) => !me.has(person(p).address));
  if (others.length && !comp.hasProperty('organizer') && organizer && organizer.address) {
    comp.addProperty(property('organizer', `mailto:${organizer.address}`, { cn: organizer.name }));
    if (!find(organizer.address)) comp.addProperty(attendeeProperty(organizer.address, { name: organizer.name, role: 'CHAIR', partstat: 'ACCEPTED', rsvp: false }));
  }
  if (!others.length) { comp.removeAllProperties('organizer'); for (const p of comp.getAllProperties('attendee')) comp.removeProperty(p); }
}
function changes(event, input) {
  const startOf = (x) => (x.allDay ? x.startDate : x.start); const endOf = (x) => (x.allDay ? x.endDate : x.end);
  const allDay = input.allDay !== event.allDay; const differs = (name) => input[name] !== undefined && input[name] !== event[name];
  return {
    title: differs('title'), location: differs('location'), description: differs('description'), allDay,
    start: allDay || startOf(input) !== startOf(event), end: allDay || endOf(input) !== endOf(event),
    reminders: input.reminders !== undefined && JSON.stringify(input.reminders) !== JSON.stringify(event.reminders),
    busy: differs('busy'), visibility: differs('visibility'), guests: hasDiff(input.guests)
  };
}
function applyFields(comp, input, ch, o, old = null) {
  const own = (name) => Boolean(old) && comp !== old.comp && raw(comp, name) !== old[name];
  if (ch.title && !own('summary')) text(comp, 'summary', input.title);
  if (ch.location && !own('location')) text(comp, 'location', input.location);
  if (ch.description && !own('description')) text(comp, 'description', input.description);
  if (ch.busy) writeBusy(comp, input.busy);
  if (ch.visibility) writeVisibility(comp, input.visibility);
  if (ch.guests) applyGuests(comp, input.guests, o);
  if (ch.reminders) writeReminders(comp, input.reminders, input.title);
}
function untilAt(wall, frame, vcal) {
  const c = clockParts(wall);
  if (frame.allDay) return ICAL.Time.fromData({ year: c.year, month: c.month, day: c.day, isDate: true });
  if (frame.tzid === null) return ICAL.Time.fromData({ ...c, isDate: false });
  return ICAL.Time.fromJSDate(new Date(frameClock(frame, vcal).fromWall(wall)), true);
}
// An end date includes that whole day.
function normalizeRule(value, frame, vcal) {
  let recur = null;
  try { recur = ICAL.Recur.fromString(String(value).replace(/^RRULE:/i, '')); } catch (_) {}
  if (!recur || !recur.freq) throw calendarError('invalid', t('errors.calendar.invalidRule'));
  const u = recur.until;
  if (u) {
    let wall = onClock(u);
    if (u.isDate) wall = frame.allDay ? Date.UTC(u.year, u.month - 1, u.day) : Date.UTC(u.year, u.month - 1, u.day, 23, 59, 59);
    else if (utcTime(u)) wall = frameClock(frame, vcal).toWall(u.toUnixTime() * 1000);
    recur.until = untilAt(wall, frame, vcal);
  }
  return recur;
}
function sameRule(master, value, frame, vcal) {
  if (value === null) return !recurring(master);
  const rules = master.getAllProperties('rrule');
  return rules.length === 1 && normalizeRule(value, frame, vcal).toString() === rules[0].getFirstValue().toString();
}
function rewriteRules(master, fn) {
  for (const p of master.getAllProperties('rrule')) { const recur = p.getFirstValue(); if (fn(recur) !== false) p.setValue(recur); }
}
// A rule on several weekdays can't follow a move to another weekday, nor one that picks among its days (BYSETPOS).
function shiftRule(recur, from, to) {
  const [a, b] = [clockParts(from), clockParts(to)];
  if (a.year === b.year && a.month === b.month && a.day === b.day) return;
  const wb = new Date(to).getUTCDay(); const parts = recur.parts;
  const has = (key) => parts[key] && parts[key].length;
  const fail = () => { throw refused('errors.calendar.seriesDayChange'); };
  if (has('BYSETPOS') || has('BYYEARDAY') || has('BYWEEKNO')) fail();
  if (has('BYDAY') && parts.BYDAY.length > 1) {
    if (new Date(from).getUTCDay() !== wb && !(recur.freq === 'DAILY' && parts.BYDAY.includes(DAYS[wb]))) fail();
  } else if (has('BYDAY')) {
    const m = /^([+-]?\d{1,2})?([A-Z]{2})$/.exec(String(parts.BYDAY[0]).toUpperCase());
    if (!m) fail();
    const nth = Math.ceil(b.day / 7);
    // The 5th of a weekday is always the month's last.
    const n = !m[1] ? '' : Number(m[1]) < 0 && b.day + 7 > daysIn(b.year, b.month) ? -1 : nth <= 4 ? nth : -1;
    parts.BYDAY = [`${n}${DAYS[wb]}`];
  }
  if (has('BYMONTHDAY') && a.day !== b.day) {
    if (parts.BYMONTHDAY.length > 1) fail();
    parts.BYMONTHDAY = [parts.BYMONTHDAY[0] < 0 && b.day === daysIn(b.year, b.month) ? -1 : b.day];
  }
  if (has('BYMONTH') && a.month !== b.month) { if (parts.BYMONTH.length > 1) fail(); parts.BYMONTH = [b.month]; }
}
function rewriteDates(comp, name, { map = null, keep = () => true, frame = null, into = comp } = {}) {
  const lists = comp.getAllProperties(name).map((p) => ({ tzid: p.getParameter('tzid') || null, values: p.getValues(), type: p.type }));
  if (into === comp) comp.removeAllProperties(name);
  for (const { tzid, values, type } of lists) {
    const out = values.filter((v) => !(v instanceof ICAL.Time) || keep(v, tzid));
    if (!out.length) continue;
    const q = new ICAL.Property(name);
    if (!map || out.some((v) => !(v instanceof ICAL.Time))) {
      if (type === 'period') q.resetType('period');
      q.setValues(out);
      if (tzid) q.setParameter('tzid', tzid);
    } else { q.setValues(out.map((v) => map(v, tzid).time)); if (frame && !frame.allDay && named(frame.tzid)) q.setParameter('tzid', frame.tzid); }
    into.addProperty(q);
  }
}
function exceptionFor(obj, rid) {
  const found = obj.exceptions.find((c) => exceptionRid(c) === rid); if (found) return found;
  const { master } = obj; const time = recurring(master) ? occurrenceStart(master, rid) : null;
  if (!time) return null;
  const tzid = tzidOf(master, 'dtstart'); const x = clone(master);
  for (const name of ['rrule', 'rdate', 'exdate', 'exrule', 'recurrence-id', 'duration']) x.removeAllProperties(name);
  obj.vcal.addSubcomponent(x); const end = plusLength(master, time);
  setTime(x, 'recurrence-id', { time: time.clone(), tzid: zoneParam(time, tzid) });
  setTime(x, 'dtstart', { time: time.clone(), tzid: zoneParam(time, tzid) }); setTime(x, 'dtend', { time: end, tzid: zoneParam(end, tzid) });
  obj.exceptions.push(x); return x;
}
// One moved on its own stays where it was put, unless the series changes between dates and times.
function carry(from, to, r, rz, map, ds, de, reframed) {
  const { ev, tzid, endTzid } = span(from); const alone = ev.startDate.isDate !== r.isDate || instant(ev.startDate, tzid) !== instant(r, rz);
  if (!alone || reframed) retime(to, map(ev.startDate, tzid, ds), map(ev.endDate, endTzid, de));
}
function applyOne(obj, comp, event, input, o) {
  const { vcal } = obj; const before = significance(comp);
  const ch = changes(event, input); applyFields(comp, input, ch, o);
  const frame = frameOf(comp); const chosen = input.allDay ? null : zoneOrNull(input.timeZone);
  const series = !comp.hasProperty('recurrence-id') && typeof input.recurrence === 'string';
  const masterFrame = obj.master && obj.master !== comp ? frameOf(obj.master) : null;
  let tzid = chosen || (frame.allDay ? (masterFrame && !masterFrame.allDay && masterFrame.tzid) || o.zone : frame.tzid);
  // A rule follows a clock: a series in UTC or floating times would be an hour off after the clocks change.
  if (series && !input.allDay && !named(tzid)) tzid = o.zone;
  const zoneChange = !input.allDay && (frame.allDay || (tzid || null) !== (frame.tzid || null));
  if ((ch.start || ch.end || zoneChange) && input.allDay) retime(comp, dateValue(input.startDate), dateValue(input.endDate));
  else if (ch.start || ch.end || zoneChange) {
    const endTzid = !zoneChange && tzidOf(comp, 'dtend') ? tzidOf(comp, 'dtend') : tzid; const write = series ? writeSeriesTime : writeTime;
    retime(comp, write(input.start, tzid, vcal), write(input.end, endTzid, vcal));
  }
  let rid = null;
  if (series) {
    comp.removeAllProperties('rrule'); comp.addPropertyWithValue('rrule', normalizeRule(input.recurrence, frameOf(comp), vcal));
    rid = ridOf(comp.getFirstPropertyValue('dtstart'), tzidOf(comp, 'dtstart'));
  }
  touch(comp, before); return rid;
}
function applyAll(obj, event, input, o) {
  const { vcal, master } = obj; const before = new Map([master, ...obj.exceptions].map((c) => [c, significance(c)]));
  const ch = changes(event, input); const old = oldFields(master);
  const opened = (o.rid && obj.exceptions.find((x) => exceptionRid(x) === o.rid)) || null; const f0 = frameOf(master);
  const rule = input.recurrence; const ruleChange = rule !== undefined && !sameRule(master, rule, f0, vcal);
  const chosen = zoneOrNull(input.timeZone);
  const f1 = { allDay: Boolean(input.allDay), tzid: input.allDay ? null : chosen || (!f0.allDay && (named(f0.tzid) || !ruleChange) ? f0.tzid : o.zone) };
  const [c0, c1] = [frameClock(f0, vcal), frameClock(f1, vcal)]; const wallOld = (ms, date, allDay) => (allDay ? dateWall(date) : c0.toWall(ms));
  const wallNew = (ms, date) => (f1.allDay ? dateWall(date) : c1.toWall(ms)); const from = wallOld(event.start, event.startDate, event.allDay);
  const to = wallNew(input.start, input.startDate); const endTo = wallNew(input.end, input.endDate);
  const [ds, de] = [to - from, endTo - wallOld(event.end, event.endDate, event.allDay)];
  // Where the rule put the opened occurrence, which it has to keep making; not the day it was moved to on its own.
  const slot = opened ? wallIn(opened.getFirstPropertyValue('recurrence-id'), tzidOf(opened, 'recurrence-id'), f0, vcal) : from;
  const reframe = ds !== 0 || de !== 0 || f0.allDay !== f1.allDay || f0.tzid !== f1.tzid;
  const map = (time, tz, d) => timeFromWall(wallIn(time, tz, f0, vcal) + d, f1); let rid = o.rid;
  if (reframe) {
    const { ev, tzid: tz0, endTzid } = span(master); retime(master, map(ev.startDate, tz0, ds), map(ev.endDate, endTzid, de));
    for (const x of obj.exceptions) {
      const ridProp = x.getFirstProperty('recurrence-id');
      const [range, r, rz] = [ridProp.getParameter('range'), ridProp.getFirstValue(), tzidOf(x, 'recurrence-id')];
      setTime(x, 'recurrence-id', map(r, rz, ds));
      if (range) x.getFirstProperty('recurrence-id').setParameter('range', range);
      if (x === opened) retime(x, timeFromWall(to, f1), timeFromWall(endTo, f1));
      else carry(x, x, r, rz, map, ds, de, f0.allDay !== f1.allDay);
    }
    for (const name of ['exdate', 'rdate']) rewriteDates(master, name, { map: (v, tz) => map(v, tz, ds), frame: f1 });
    rewriteRules(master, (recur) => { if (!recur.until) return false; recur.until = untilAt(wallIn(recur.until, null, f0, vcal) + ds, f1, vcal); });
    if (rid) rid = ridAt(c0.toWall(ridInstant(rid)) + ds, f1, vcal);
  }
  if (rule === null) {
    for (const name of ['rrule', 'rdate', 'exdate', 'exrule']) master.removeAllProperties(name);
    for (const x of obj.exceptions) obj.vcal.removeSubcomponent(x);
    obj.exceptions = []; rid = null;
  } else if (ruleChange) {
    master.removeAllProperties('rrule'); master.addPropertyWithValue('rrule', normalizeRule(rule, f1, vcal));
    prune(obj);
  } else if (reframe) rewriteRules(master, (recur) => shiftRule(recur, slot, slot + ds));
  for (const c of [master, ...obj.exceptions]) applyFields(c, input, ch, o, c === opened ? null : old);
  for (const c of [master, ...obj.exceptions]) touch(c, before.get(c));
  return rid;
}
// Changed occurrences and exdates a new rule doesn't make go, or they'd show as extra events; the start always counts.
function prune(obj) {
  const { master } = obj; const start = master.getFirstPropertyValue('dtstart');
  const tzid = tzidOf(master, 'dtstart'); const kind = (time) => time instanceof ICAL.Time && time.isDate === start.isDate;
  const wanted = new Set();
  for (const x of obj.exceptions) if (kind(x.getFirstPropertyValue('recurrence-id'))) wanted.add(exceptionRid(x));
  for (const p of master.getAllProperties('exdate')) for (const v of p.getValues()) if (kind(v)) wanted.add(ridOf(v, p.getParameter('tzid') || tzid));
  if (!wanted.size) return;
  const last = Math.max(...[...wanted].map(ridInstant)); const made = new Set([ridOf(start, tzid)]);
  let reached = -Infinity;
  // Stepped through without its excluded dates: a date it leaves out is still one of its occurrences.
  const excluded = master.getAllProperties('exdate');
  for (const p of excluded) master.removeProperty(p);
  try {
    const it = new ICAL.Event(stepper(master)).iterator();
    for (let i = 0; i < MAX_STEPS; i++) {
      const next = it.next(); const at = next ? instant(next, tzid) : Infinity;
      if (at > last) { reached = Infinity; break; }
      made.add(ridOf(next, tzid)); reached = at;
    }
  } finally { for (const p of excluded) master.addProperty(p); }
  const stays = (rid) => made.has(rid) || ridInstant(rid) > reached;
  const gone = obj.exceptions.filter((x) => kind(x.getFirstPropertyValue('recurrence-id')) && !stays(exceptionRid(x)));
  for (const x of gone) obj.vcal.removeSubcomponent(x);
  obj.exceptions = obj.exceptions.filter((x) => !gone.includes(x));
  rewriteDates(master, 'exdate', { keep: (v, tz) => !kind(v) || stays(ridOf(v, tz || tzid)) });
}
// COUNT counts excluded dates too.
function countBefore(master, recur, at) {
  const tzid = tzidOf(master, 'dtstart');
  const it = ICAL.Recur.fromString(recur.toString()).iterator(master.getFirstPropertyValue('dtstart'));
  for (let n = 0, next; n < MAX_STEPS; n++) if (!(next = it.next()) || instant(next, tzid) >= at) return n;
  throw tooMany();
}
function hasBefore(obj, at) {
  const { master, exceptions } = obj; const tzid = tzidOf(master, 'dtstart');
  const gone = new Set(exceptions.filter(cancelled).map(exceptionRid));
  for (const time of starts(master)) { if (instant(time, tzid) >= at) break; if (!gone.has(ridOf(time, tzid))) return true; }
  return exceptions.some((x) => !cancelled(x) && exceptionAt(x) < at);
}
function cutAt(obj, at) {
  const { master } = obj; const before = significance(master);
  const frame = frameOf(master); let until;
  if (frame.allDay) until = ICAL.Time.fromDateString(dayKey(plusDays(at, -1)));
  else if (frame.tzid === null) until = ICAL.Time.fromData({ ...clockParts(clock(null).toWall(at - 1000)), isDate: false });
  else until = ICAL.Time.fromJSDate(new Date(at - 1000), true);
  rewriteRules(master, (recur) => {
    recur.count = null;
    if (!recur.until || instant(recur.until, null) > instant(until, null)) recur.until = until;
  });
  for (const x of obj.exceptions.filter((c) => exceptionAt(c) >= at)) obj.vcal.removeSubcomponent(x);
  obj.exceptions = obj.exceptions.filter((c) => exceptionAt(c) < at);
  for (const name of ['exdate', 'rdate']) rewriteDates(master, name, { keep: (v, tzid) => instant(v, tzid) < at });
  touch(master, before);
}
// "This and following": the series is cut before the occurrence and a new one (UID o.newUid) takes over from there.
function split(obj, event, input, o) {
  const { vcal, master } = obj; const at = ridInstant(o.rid);
  if (!Number.isFinite(at) || !hasBefore(obj, at)) return null;
  const f0 = frameOf(master);
  if (typeof input.recurrence === 'string' && sameRule(master, input.recurrence, f0, vcal)) input = { ...input, recurrence: undefined };
  const ch = changes(event, input); const chosen = zoneOrNull(input.timeZone);
  const f1 = input.allDay ? { allDay: true, tzid: null } : { allDay: false, tzid: chosen || (!f0.allDay && named(f0.tzid) ? f0.tzid : o.zone) };
  const [c0, c1] = [frameClock(f0, vcal), frameClock(f1, vcal)]; const { ev: mev, tzid: tz0, endTzid } = span(master);
  const length = wallIn(mev.endDate, endTzid, f0, vcal) - wallIn(mev.startDate, tz0, f0, vcal); const w0 = c0.toWall(at);
  const timesChanged = ch.start || ch.end;
  const sw = timesChanged ? (f1.allDay ? dateWall(input.startDate) : c1.toWall(input.start)) : c1.toWall(at);
  const ew = timesChanged ? (f1.allDay ? dateWall(input.endDate) : c1.toWall(input.end)) : sw + length;
  const [ds, de] = [sw - w0, ew - (w0 + length)]; const map = (time, tz, d) => timeFromWall(wallIn(time, tz, f0, vcal) + d, f1);
  const old = oldFields(master); const opened = obj.exceptions.find((x) => exceptionRid(x) === o.rid) || null;
  const single = input.recurrence === null; const next = new ICAL.Component(['vcalendar', [], []]);
  for (const name of ['prodid', 'version', 'calscale']) for (const p of vcal.getAllProperties(name)) next.addPropertyWithValue(name, p.getFirstValue());
  for (const [name, value] of [['prodid', PRODID], ['version', '2.0']]) if (!next.hasProperty(name)) next.addPropertyWithValue(name, value);
  for (const z of vcal.getAllSubcomponents('vtimezone')) next.addSubcomponent(clone(z));
  const now = ICAL.Time.fromJSDate(new Date(), true);
  const fresh = (comp) => {
    for (const [name, value] of [['uid', o.newUid], ['sequence', 0], ['dtstamp', now], ['last-modified', now]]) comp.updatePropertyWithValue(name, value);
  };
  const head = clone(single && opened ? opened : master); next.addSubcomponent(head);
  for (const name of ['recurrence-id', 'rrule', 'rdate', 'exdate', 'exrule', 'duration', 'created']) head.removeAllProperties(name);
  fresh(head); head.addPropertyWithValue('created', now);
  if (!single) retime(head, timeFromWall(sw, f1), timeFromWall(ew, f1));
  else if (input.allDay) retime(head, dateValue(input.startDate), dateValue(input.endDate));
  else retime(head, writeTime(input.start, f1.tzid, next), writeTime(input.end, f1.tzid, next));
  applyFields(head, input, ch, o); const carried = [];
  if (!single) {
    if (input.recurrence !== undefined) head.addPropertyWithValue('rrule', normalizeRule(input.recurrence, f1, next));
    for (const p of input.recurrence !== undefined ? [] : master.getAllProperties('rrule')) {
      const recur = ICAL.Recur.fromString(p.getFirstValue().toString());
      if (recur.count && (recur.count -= countBefore(master, p.getFirstValue(), at)) <= 0) continue;
      if (recur.until) recur.until = untilAt(wallIn(recur.until, null, f0, vcal) + ds, f1, next);
      shiftRule(recur, w0, sw); head.addPropertyWithValue('rrule', recur);
    }
    for (const name of ['exdate', 'rdate']) rewriteDates(master, name, { keep: (v, tz) => instant(v, tz) >= at, map: (v, tz) => map(v, tz, ds), frame: f1, into: head });
    for (const x of obj.exceptions) {
      if (exceptionAt(x) < at) continue;
      const y = clone(x); next.addSubcomponent(y);
      fresh(y); const [r, rz] = [x.getFirstPropertyValue('recurrence-id'), tzidOf(x, 'recurrence-id')];
      setTime(y, 'recurrence-id', map(r, rz, ds));
      if (x !== opened) carry(x, y, r, rz, map, ds, de, f0.allDay !== f1.allDay);
      else if (timesChanged) retime(y, timeFromWall(sw, f1), timeFromWall(ew, f1));
      applyFields(y, input, ch, o, x === opened ? null : old); carried.push(y);
    }
  }
  const made = { vcal: next, master: head, exceptions: carried };
  if (!single && typeof input.recurrence === 'string') prune(made);
  cutAt(obj, at); return { next: made, nextRid: single ? null : ridAt(sw, f1, next) };
}
function edit(obj, event, input, o) {
  const { master } = obj; const rid = o.rid || null;
  if (!rid) { if (!master || recurring(master)) throw notFound(); return { rid: applyOne(obj, master, event, input, o) }; }
  const scope = o.scope === 'following' || o.scope === 'all' ? o.scope : 'one';
  if (!recurring(master) || scope === 'one') {
    if (recurring(master) && input.recurrence !== undefined && !sameRule(master, input.recurrence, frameOf(master), obj.vcal)) throw refused('errors.calendar.ruleKept');
    const comp = recurring(master) ? exceptionFor(obj, rid) : obj.exceptions.find((c) => exceptionRid(c) === rid);
    if (!comp) throw notFound();
    applyOne(obj, comp, event, { ...input, recurrence: undefined }, o); return { rid };
  }
  const org = master.getFirstProperty('organizer');
  if (org && !o.me.has(person(org).address)) throw refused('errors.calendar.notOrganizer');
  return (scope === 'following' && split(obj, event, input, o)) || { rid: applyAll(obj, event, input, o) };
}
function excludeOccurrence(obj, rid) {
  const { master } = obj; const time = master && recurring(master) ? occurrenceStart(master, rid) : null;
  for (const x of obj.exceptions.filter((c) => exceptionRid(c) === rid)) obj.vcal.removeSubcomponent(x);
  obj.exceptions = obj.exceptions.filter((c) => exceptionRid(c) !== rid);
  if (time) {
    const before = significance(master);
    master.addProperty(property('exdate', time.clone(), { tzid: zoneParam(time, tzidOf(master, 'dtstart')) }));
    touch(master, before);
  }
  return !obj.vcal.getAllSubcomponents('vevent').length;
}
function truncate(obj, rid) {
  const at = ridInstant(rid); if (!obj.master || !recurring(obj.master) || !Number.isFinite(at)) throw notFound();
  if (!hasBefore(obj, at)) return true;
  cutAt(obj, at); return false;
}
function endsBefore(obj, rid) {
  const at = ridInstant(rid); const { master } = obj;
  if (!master || !recurring(master) || !Number.isFinite(at)) return null;
  const tzid = tzidOf(master, 'dtstart');
  for (const time of starts(master)) if (instant(time, tzid) >= at) return false;
  return !obj.exceptions.some((x) => !cancelled(x) && exceptionAt(x) >= at);
}
function respond(obj, rid, response, { me, series = false }) {
  const whole = !rid || (series && recurring(obj.master));
  const comps = (whole ? [obj.master, ...obj.exceptions] : [exceptionFor(obj, rid)]).filter(Boolean);
  const mine = comps.flatMap((c) => c.getAllProperties('attendee').filter((p) => me.has(person(p).address)));
  for (const p of mine) p.setParameter('partstat', ANSWER[response]);
  return mine.length > 0;
}
function newObject(input, { uid, zone, bookingId = null, me = new Set(), organizer = null }) {
  const vcal = new ICAL.Component(['vcalendar', [], []]);
  vcal.addPropertyWithValue('prodid', PRODID); vcal.addPropertyWithValue('version', '2.0');
  const vevent = new ICAL.Component('vevent'); vcal.addSubcomponent(vevent);
  for (const [name, value] of [['uid', uid], ['created', ICAL.Time.fromJSDate(new Date(), true)], ['sequence', 0]]) vevent.addPropertyWithValue(name, value);
  for (const [name, value] of [['summary', input.title], ['location', input.location], ['description', input.description]]) text(vevent, name, value);
  const tzid = zoneOrNull(input.timeZone) || zoneOrNull(zone) || 'UTC';
  const write = typeof input.recurrence === 'string' ? writeSeriesTime : writeTime;
  if (input.allDay) retime(vevent, dateValue(input.startDate), dateValue(input.endDate));
  else retime(vevent, write(input.start, tzid, vcal), write(input.end, tzid, vcal));
  // New all-day events don't block the day, as in Google, Apple and Outlook; timed ones do.
  writeBusy(vevent, input.busy === undefined ? !input.allDay : input.busy);
  if (input.visibility) writeVisibility(vevent, input.visibility);
  if (input.reminders) writeReminders(vevent, input.reminders, input.title);
  if (bookingId) vevent.updatePropertyWithValue(BOOKING, String(bookingId));
  if (typeof input.recurrence === 'string') vevent.addPropertyWithValue('rrule', normalizeRule(input.recurrence, frameOf(vevent), vcal));
  if (hasDiff(input.guests)) applyGuests(vevent, input.guests, { me, organizer });
  touch(vevent); return { vcal, master: vevent, exceptions: [] };
}
function coversFrom(zone, ms) {
  return zone.getAllSubcomponents().some((o) => {
    const [start, from] = [o.getFirstPropertyValue('dtstart'), o.getFirstPropertyValue('tzoffsetfrom')];
    return Boolean(start && from) && Date.UTC(start.year, start.month - 1, start.day, start.hour, start.minute, start.second) - from.toSeconds() * 1000 <= ms;
  });
}
// Every zone used gets a VTIMEZONE covering its earliest time (RFC 5545); unused ones go, unknown zones keep their own.
function ensureZones(vcal, now = Date.now()) {
  const used = new Map();
  const note = (tzid, ms, open = false) => {
    if (!Number.isFinite(ms)) return;
    const e = used.get(tzid) || { from: ms, to: ms, open: false };
    used.set(tzid, { from: Math.min(e.from, ms), to: Math.max(e.to, ms), open: e.open || open });
  };
  for (const comp of vcal.getAllSubcomponents().filter((c) => c.name !== 'vtimezone')) {
    for (const p of comp.getAllProperties()) {
      const tzid = p.getParameter('tzid');
      for (const v of tzid ? p.getValues() : []) {
        const time = v instanceof ICAL.Time ? v : v && v.start instanceof ICAL.Time ? v.start : null;
        if (time && !time.isDate) note(tzid, instant(time, tzid));
      }
    }
    const tzid = tzidOf(comp, 'dtstart');
    for (const p of tzid ? comp.getAllProperties('rrule') : []) {
      const recur = p.getFirstValue();
      if (recur.until) note(tzid, instant(recur.until, tzid));
      else note(tzid, now, true);
    }
  }
  for (const [tzid, e] of used) {
    if (!isZone(tzid)) continue;
    const have = vcal.getAllSubcomponents('vtimezone').find((z) => z.getFirstPropertyValue('tzid') === tzid);
    if (have && coversFrom(have, e.from)) continue;
    if (have) vcal.removeSubcomponent(have);
    vcal.addSubcomponent(vtimezone(tzid, { from: e.from, until: e.open ? null : e.to, now }));
  }
  for (const z of vcal.getAllSubcomponents('vtimezone')) if (!used.has(z.getFirstPropertyValue('tzid'))) vcal.removeSubcomponent(z);
  // Zone definitions first, as most apps write them.
  const rest = vcal.getAllSubcomponents().filter((c) => c.name !== 'vtimezone');
  for (const c of rest) vcal.removeSubcomponent(c);
  for (const c of rest) vcal.addSubcomponent(c);
}
function serialize(obj, { zones = true, now = Date.now() } = {}) { if (zones) ensureZones(obj.vcal, now); return obj.vcal.toString(); }
module.exports = {
  PRODID, VIDEO, parseObject, serialize, expand, pick, splitId, seriesInfo, hasGuests, firstRid, recurring, newObject, edit, excludeOccurrence,
  truncate, endsBefore, respond, ensureZones, invitesOf, person, instant, utcStamp, ridOf, ridInstant
};
