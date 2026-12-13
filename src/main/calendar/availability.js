'use strict'; // Open and free time as half-open [start, end) intervals in ms; hours are wall-clock ranges per weekday in a zone.
const { zonedParts, zonedInstant, addDays, weekday, isZone } = require('./zone');
const DAY = 86400000;
const MINUTE = 60000;
const MAX_DAYS = 3660; // a longer span is a bug in the caller; it would only make the loop run long
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const WORK = { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' };
const own = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
function isRanges(ranges) { // one day's ranges: sorted, non-overlapping [start, end] pairs of 'HH:MM' up to '24:00'; past midnight is two days
  if (!Array.isArray(ranges)) return false;
  let last = '00:00';
  for (const r of ranges) {
    if (!Array.isArray(r) || r.length !== 2 || !TIME.test(r[0]) || !TIME.test(r[1])) return false;
    if (!(r[0] < r[1]) || r[0] < last) return false; // 'HH:MM' strings compare like the times they name
    last = r[1];
  }
  return true;
}
const isWeekly = (weekly) => Array.isArray(weekly) && weekly.length === 7 && weekly.every(isRanges);
function merge(list) { // sorted, touching intervals joined, empty ones left out; never changes its argument
  if (!Array.isArray(list)) throw new RangeError('Intervals must be a list');
  for (const i of list) if (!Array.isArray(i) || !Number.isFinite(i[0]) || !Number.isFinite(i[1])) throw new RangeError(`Invalid interval: ${i}`);
  const out = [];
  for (const i of list.filter((i) => i[0] < i[1]).map((i) => [i[0], i[1]]).sort((x, y) => x[0] - y[0])) {
    const prev = out[out.length - 1];
    if (prev && i[0] <= prev[1]) prev[1] = Math.max(prev[1], i[1]); else out.push(i);
  }
  return out;
}
function subtract(a, b) {
  const cut = merge(b); const out = [];
  let j = 0;
  for (const [start, end] of merge(a)) {
    let s = start;
    while (j < cut.length && cut[j][1] <= s) j++; // both are sorted: a cut that ends before this ends before every later one
    for (let k = j; k < cut.length && cut[k][0] < end && s < end; k++) {
      if (cut[k][0] > s) out.push([s, cut[k][0]]);
      s = Math.max(s, cut[k][1]);
    }
    if (s < end) out.push([s, end]);
  }
  return out;
}
function intersect(a, b) {
  const x = merge(a); const y = merge(b);
  const out = [];
  let i = 0; let j = 0;
  while (i < x.length && j < y.length) {
    const s = Math.max(x[i][0], y[j][0]); const e = Math.min(x[i][1], y[j][1]);
    if (s < e) out.push([s, e]);
    if (x[i][1] < y[j][1]) i++; else j++;
  }
  return out;
}
function openWindows({ weekly, overrides = {}, timeZone, from, to } = {}) { // an override replaces a date's weekly ranges; [] blocks the date
  if (!isWeekly(weekly)) throw new RangeError('Invalid weekly hours');
  if (overrides !== null && typeof overrides !== 'object') throw new RangeError('Invalid date overrides');
  if (!isZone(timeZone)) throw new RangeError(`Invalid time zone: ${timeZone}`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new RangeError(`Invalid range: ${from} to ${to}`);
  if (to - from > MAX_DAYS * DAY) throw new RangeError('The range is too long');
  if (to <= from) return [];
  const out = []; const last = zonedParts(to, timeZone).date;
  // The date before from's is read too: it costs a day and needs no argument about zones whose midnight is skipped.
  for (let date = addDays(zonedParts(from, timeZone).date, -1); date <= last; date = addDays(date, 1)) {
    const ranges = own(overrides, date) ? overrides[date] : weekly[weekday(date)];
    if (!isRanges(ranges)) throw new RangeError(`Invalid hours for ${date}`);
    for (const [s, e] of ranges) {
      const start = Math.max(zonedInstant(date, s, timeZone), from); const end = Math.min(zonedInstant(date, e, timeZone), to);
      if (start < end) out.push([start, end]); // a range inside a skipped hour has no time that day
    }
  }
  return merge(out);
}
function freeWindows({ open, busy = [], minLength = 0 } = {}) {
  if (!Number.isFinite(minLength) || minLength < 0) throw new RangeError(`Invalid length: ${minLength}`);
  return subtract(open, busy).filter(([s, e]) => e - s >= minLength);
}
function hourCycle(locale, hour12) {
  const o = { hour: 'numeric' }; if (typeof hour12 === 'boolean') o.hour12 = hour12;
  return new Intl.DateTimeFormat(locale, o).resolvedOptions().hourCycle || 'h23';
}
// One line per day in the zone: 'Tue 3 Nov: 10:00–11:30, 14:00–15:00' (en-GB). Starts round up and ends down to the minute.
function formatFreeTimes(windows, { locale, timeZone, hour12 } = {}) {
  if (!isZone(timeZone)) throw new RangeError(`Invalid time zone: ${timeZone}`);
  const cycle = hourCycle(locale, hour12); const twelve = cycle === 'h11' || cycle === 'h12';
  const clock = { hour: twelve ? 'numeric' : '2-digit', minute: '2-digit', hourCycle: twelve ? cycle : 'h23' };
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short', day: 'numeric', month: 'short' });
  const time = new Intl.DateTimeFormat(locale, { ...clock, timeZone });
  const dayEnd = new Intl.DateTimeFormat(locale, { ...clock, timeZone: 'UTC', hourCycle: twelve ? cycle : 'h24' }).format(0);
  const plain = (s) => s.replace(/[  ]/g, ' '); // newer ICU puts a narrow no-break space before AM/PM; mail and agent replies read better with a plain one
  const dash = twelve ? ' – ' : '–'; const days = new Map();
  for (const [from, to] of merge(windows)) {
    let s = Math.ceil(from / MINUTE) * MINUTE; const e = Math.floor(to / MINUTE) * MINUTE;
    while (s < e) {
      const date = zonedParts(s, timeZone).date; const next = zonedInstant(addDays(date, 1), '00:00', timeZone);
      const end = next > s ? Math.min(e, next) : e;
      if (!days.has(date)) days.set(date, { label: plain(day.format(s)), parts: [] });
      days.get(date).parts.push(plain(time.format(s)) + dash + plain(end === next ? dayEnd : time.format(end)));
      s = end;
    }
  }
  return [...days.values()].map((d) => `${d.label}: ${d.parts.join(', ')}`);
}
function workWeekly(calendar) {
  const c = calendar && typeof calendar === 'object' ? calendar : {}; const days = Array.isArray(c.workDays) ? c.workDays : WORK.days;
  const range = isRanges([[c.workStart, c.workEnd]]) ? [c.workStart, c.workEnd] : [WORK.start, WORK.end];
  return Array.from({ length: 7 }, (_, d) => (days.includes(d) ? [[range[0], range[1]]] : []));
}
module.exports = { openWindows, merge, subtract, intersect, freeWindows, formatFreeTimes, workWeekly, isRanges, isWeekly };
