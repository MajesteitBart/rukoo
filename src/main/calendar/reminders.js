'use strict'; // Desktop reminders: due() lists the reminders that fire in a stretch; reminders.json remembers which showed.
const { writeJson } = require('../json-file');
const fs = require('fs');
const { zonedParts, zonedInstant, addDays, pcZone, DAY, pad } = require('./zone');
const MINUTE = 60000;
const LATE = 5 * MINUTE; // a reminder still shows this long after its event started ('started 3 min ago')
const MAX_MINUTES = 40320; // 4 weeks before the start
const MIN_ALL_DAY = -1439; // on all-day events, a time on the event's own day
const MAX_FIRED = 5000; // fired keys stay until their event ends; this only bounds a damaged file
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function reminderMinutes(e, cal, fallback) { // the popup reminders of an event; email reminders are the provider's to send
  const r = e.reminders; let list;
  if (!plain(r)) {
    if (e.allDay || !cal || !(cal.writable || cal.primary)) return []; // unknown (CalDAV without VALARM, the demo): the fallback, never on subscribed calendars
    list = [{ method: 'popup', minutes: fallback }];
  } else if (r.useDefault) {
    if (e.allDay) return []; // a calendar's defaults (Google) are for timed events; on all-day events they would ping at 23:50 the evening before
    list = cal && Array.isArray(cal.defaultReminders) ? cal.defaultReminders : [];
  } else list = Array.isArray(r.overrides) ? r.overrides : []; // useDefault false without overrides: no reminders
  const out = [];
  for (const x of list) {
    const m = plain(x) && x.method === 'popup' ? x.minutes : NaN;
    if (Number.isInteger(m) && m <= MAX_MINUTES && m >= (e.allDay ? MIN_ALL_DAY : 0) && !out.includes(m)) out.push(m);
  }
  return out;
}
function firstDate(e, zone) {
  if (typeof e.startDate === 'string' && DATE.test(e.startDate)) {
    try { zonedInstant(e.startDate, '00:00', zone); return e.startDate; } catch (_) {} // not a real date: from start
  }
  return zonedParts(e.start, zone).date;
}
// Minutes count back from 00:00 of the first day on the wall clock (900: the day before at 09:00, -540: that day at 09:00).
function allDayTimes(e, minutes, zone) {
  const date = firstDate(e, zone); const after = -minutes;
  const days = Math.floor(after / 1440); const rest = after - days * 1440;
  return { at: zonedInstant(addDays(date, days), `${pad(Math.floor(rest / 60))}:${pad(rest % 60)}`, zone), until: zonedInstant(addDays(date, 1), '00:00', zone) };
}
// The reminders that fire in (from, to], one per key, by fire time; the key gives one meeting on two calendars one reminder and re-arms a moved event.
function due(events, { from, to, fallback = null, isShown, calendarOf, now = Date.now(), timeZone } = {}) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new RangeError(`Invalid range: ${from} to ${to}`);
  if (!Number.isFinite(now)) throw new RangeError(`Invalid time: ${now}`);
  if (!Array.isArray(events) || to <= from) return [];
  const zone = timeZone || pcZone();
  const shown = typeof isShown === 'function' ? isShown : () => true; const calendar = typeof calendarOf === 'function' ? calendarOf : () => null;
  const found = new Map();
  for (const e of events) {
    if (!plain(e) || !Number.isFinite(e.start) || !Number.isFinite(e.end)) continue;
    if (e.response === 'declined' || e.status === 'cancelled' || !shown(e)) continue;
    for (const minutes of reminderMinutes(e, calendar(e) || null, fallback)) {
      const { at, until } = e.allDay ? allDayTimes(e, minutes, zone) : { at: e.start - minutes * MINUTE, until: e.start + LATE };
      if (at <= from || at > to || now >= until) continue;
      const key = `${e.uid || e.id}\n${Number.isFinite(e.originalStart) ? e.originalStart : e.start}\n${e.start}\n${minutes}`;
      if (found.has(key)) continue;
      found.set(key, {
        key, id: e.id, title: typeof e.title === 'string' ? e.title : '', location: typeof e.location === 'string' ? e.location : '',
        meeting: typeof e.meeting === 'string' ? e.meeting : null, start: e.start, end: e.end, allDay: Boolean(e.allDay), minutes, at, until,
        late: !e.allDay && now > e.start ? Math.floor((now - e.start) / MINUTE) : 0
      });
    }
  }
  return [...found.values()].sort((a, b) => a.at - b.at || a.start - b.start || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
// What due() needs to see every reminder up to `to`: two days either side for all-day events cached in a zone up to 26 hours away, and the clock change.
function readRange({ to, now = Date.now() } = {}) {
  if (!Number.isFinite(to) || !Number.isFinite(now)) throw new RangeError(`Invalid time: ${to}, ${now}`);
  return { start: now - 2 * DAY, end: Math.max(to, now) + MAX_MINUTES * MINUTE + 2 * DAY };
}
function emptyState() { return { v: 1, lastCheck: null, fired: {} }; } // reminders.json: { v: 1, lastCheck: ms | null, fired: { key: until when it is kept } }
function normalizeState(value) {
  const state = emptyState();
  if (!plain(value) || value.v !== 1) return state;
  if (Number.isFinite(value.lastCheck)) state.lastCheck = value.lastCheck;
  if (plain(value.fired)) for (const [key, end] of Object.entries(value.fired)) if (key.length <= 4000 && Number.isFinite(end)) state.fired[key] = end;
  return state;
}
function loadState(file) { try { return normalizeState(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (_) { return emptyState(); } }
function saveState(file, state) { writeJson(file, normalizeState(state)); }
// Now when there was no check or the clock went back past it, so a first start shows nothing from before.
function since(state, now) { const last = state && state.lastCheck; return Number.isFinite(last) && last <= now ? last : now; }
const unfired = (list, state) => list.filter((d) => !own(state.fired, d.key));
// Shown reminders are kept until their event ends or due() stops offering them, plus LATE so a short event can't show twice.
function record(state, shown, now) {
  const fired = {};
  for (const [key, end] of Object.entries(state.fired)) if (end + LATE > now) fired[key] = end;
  for (const d of shown) fired[d.key] = Number.isFinite(d.until) ? Math.max(d.end, d.until) : d.end;
  const keys = Object.keys(fired);
  if (keys.length > MAX_FIRED) for (const key of keys.sort((a, b) => fired[a] - fired[b]).slice(0, keys.length - MAX_FIRED)) delete fired[key];
  return { v: 1, lastCheck: now, fired };
}
module.exports = { due, readRange, emptyState, normalizeState, loadState, saveState, since, unfired, record, LATE, MAX_MINUTES };
