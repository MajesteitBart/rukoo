'use strict';
// VTIMEZONE definitions (RFC 5545 3.6.5) that match the PC's zone data: a yearly RRULE pair, as Google, Apple and Outlook
// write them, or every change as an RDATE (Israel, Chile, Morocco). Before its first observance a reader has no offset.
const ICAL = require('ical.js');
const { zonedParts, DAY, WEEKDAYS: DAYS, daysInMonth: daysIn, pad } = require('./zone');
const YEAR = 365.2425 * DAY;
const AHEAD = 20 * YEAR;
const FIRST = Date.UTC(1900, 0, 1);
// No zone has had two clock changes closer than this.
const STEP = 2 * DAY;
const offsetAt = (ms, tzid) => zonedParts(ms, tzid).offset;
function parts(wall) {
  const d = new Date(wall);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), weekday: d.getUTCDay() };
}
function local(wall) { const p = parts(wall); return `${pad(p.year, 4)}${pad(p.month)}${pad(p.day)}T${pad(p.hour)}${pad(p.minute)}00`; }
const utcOffset = (minutes) => `${minutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(minutes) / 60))}${pad(Math.abs(minutes) % 60)}`;
const years = new Map();
function changesIn(tzid, year) {
  const key = `${tzid}\n${year}`;
  if (years.has(key)) return years.get(key);
  const out = []; const end = Date.UTC(year + 1, 0, 1);
  let t = Date.UTC(year, 0, 1); let off = offsetAt(t, tzid);
  while (t < end) {
    const next = Math.min(t + STEP, end);
    if (offsetAt(next, tzid) === off) { t = next; continue; }
    let [lo, hi] = [t, next];
    while (hi - lo > 60000) { const mid = lo + Math.floor((hi - lo) / 120000) * 60000; if (offsetAt(mid, tzid) === off) lo = mid; else hi = mid; }
    const to = offsetAt(hi, tzid); out.push({ at: hi, from: off, to });
    [off, t] = [to, hi];
  }
  if (years.size > 2000) years.clear();
  years.set(key, out); return out;
}
function changes(tzid, start, end) {
  const out = [];
  for (let y = new Date(start).getUTCFullYear(); y <= new Date(end).getUTCFullYear(); y++) out.push(...changesIn(tzid, y));
  return out.filter((c) => c.at >= start && c.at < end);
}
// On the clock before the change, as VTIMEZONE writes DTSTART and RDATE.
const onsetWall = (c) => c.at + c.from * 60000;
function shape(c) {
  const p = parts(onsetWall(c)); const nth = Math.ceil(p.day / 7);
  return { month: p.month, weekday: p.weekday, hour: p.hour, minute: p.minute, nth: nth <= 4 ? nth : null, last: p.day + 7 > daysIn(p.year, p.month), from: c.from, to: c.to };
}
function ruleAt(rule, year) {
  const weekdayOf = (day) => new Date(Date.UTC(year, rule.month - 1, day)).getUTCDay(); let day = rule.n === -1 ? daysIn(year, rule.month) : 1;
  while (weekdayOf(day) !== rule.weekday) day += rule.n === -1 ? -1 : 1;
  if (rule.n !== -1) day += (rule.n - 1) * 7;
  return Date.UTC(year, rule.month - 1, day, rule.hour, rule.minute) - rule.from * 60000;
}
const sameChange = (a, b) => a.at === b.at && a.from === b.from && a.to === b.to;
function candidates(tzid, base) {
  const [a, b] = [changesIn(tzid, base), changesIn(tzid, base + 1)];
  if (a.length !== 2 || b.length !== 2) return null;
  const options = [];
  for (const up of [true, false]) {
    const x = shape(a.find((c) => (c.to > c.from) === up) || {}); const y = shape(b.find((c) => (c.to > c.from) === up) || {});
    if (x.from === undefined || y.from === undefined) return null;
    if (['month', 'weekday', 'hour', 'minute', 'from', 'to'].some((k) => x[k] !== y[k])) return null;
    const ns = [...(x.last && y.last ? [-1] : []), ...(x.nth && x.nth === y.nth ? [x.nth] : [])];
    if (!ns.length) return null;
    options.push(ns.map((n) => ({ daylight: up, month: x.month, weekday: x.weekday, hour: x.hour, minute: x.minute, from: x.from, to: x.to, n })));
  }
  return options[0].flatMap((d) => options[1].map((s) => [d, s]));
}
function fitsFrom(rules, actual, start, end) {
  const [first, last] = [new Date(start).getUTCFullYear() - 1, new Date(end).getUTCFullYear() + 1];
  const predicted = (y) => rules.map((r) => ({ at: ruleAt(r, y), from: r.from, to: r.to })).filter((c) => c.at >= start && c.at < end);
  let from = null;
  for (let y = last; y >= first; y--) {
    const [p, q] = [predicted(y).sort((a, b) => a.at - b.at), actual.filter((c) => new Date(c.at).getUTCFullYear() === y)];
    if (p.length !== q.length || p.some((c, i) => !sameChange(c, q[i]))) break;
    from = y;
  }
  return from;
}
function observance(name, from, to, start, extra = []) {
  return [`BEGIN:${name}`, `TZOFFSETFROM:${utcOffset(from)}`, `TZOFFSETTO:${utcOffset(to)}`, `DTSTART:${local(start)}`, ...extra, `END:${name}`];
}
function lines(tzid, { from, until = null, now = Date.now() }) {
  const start = from - YEAR; const base = Math.max(from, now);
  const end = Math.max(Math.min(until === null ? Infinity : until + DAY, base + AHEAD), start + 2 * YEAR);
  const actual = changes(tzid, Math.max(start, FIRST), end); const out = [];
  const onsets = [];
  // The first change of a kind is also its DTSTART, which ical.js doesn't count as a change when there are RDATEs.
  const rdates = (list) => {
    const groups = new Map();
    for (const c of list) { const key = `${c.to > c.from}\n${c.from}\n${c.to}`; groups.set(key, [...(groups.get(key) || []), c]); }
    for (const group of groups.values()) {
      const [first] = group;
      out.push(...observance(first.to > first.from ? 'DAYLIGHT' : 'STANDARD', first.from, first.to, onsetWall(first), group.map((c) => `RDATE:${local(onsetWall(c))}`)));
      onsets.push(first.at);
    }
  };
  const yearOf = new Date(base).getUTCFullYear(); const options = actual.length ? candidates(tzid, yearOf) || [] : [];
  const fitted = options.map((rules) => ({ rules, year: fitsFrom(rules, actual, start, end) })).find((f) => f.year !== null && f.year <= yearOf);
  if (fitted) {
    const begins = Math.min(...fitted.rules.map((r) => ruleAt(r, fitted.year))); rdates(actual.filter((c) => c.at < begins));
    for (const r of fitted.rules) {
      const at = ruleAt(r, fitted.year);
      out.push(...observance(r.daylight ? 'DAYLIGHT' : 'STANDARD', r.from, r.to, at + r.from * 60000, [`RRULE:FREQ=YEARLY;BYMONTH=${r.month};BYDAY=${r.n}${DAYS[r.weekday]}`]));
      onsets.push(at);
    }
  } else if (actual.length) rdates(actual);
  // Nothing defines the offset at the earliest time yet: the zone had no change in the year before it.
  if (!onsets.some((at) => at <= from)) {
    const offset = offsetAt(Math.max(start, FIRST), tzid); const day = parts(start + offset * 60000);
    out.unshift(...observance('STANDARD', offset, offset, Date.UTC(day.year, day.month - 1, day.day)));
  }
  return ['BEGIN:VTIMEZONE', `TZID:${tzid}`, ...out, 'END:VTIMEZONE'];
}
const made = new Map();
function vtimezone(tzid, { from, until = null, now = Date.now() } = {}) {
  const day = (ms) => Math.floor(ms / DAY); const key = [tzid, day(from), until === null ? '' : day(until), day(now)].join('\n');
  if (!made.has(key)) {
    if (made.size > 500) made.clear();
    made.set(key, lines(tzid, { from: day(from) * DAY, until: until === null ? null : (day(until) + 1) * DAY, now }).join('\r\n'));
  }
  return new ICAL.Component(ICAL.parse(made.get(key)));
}
module.exports = { vtimezone, changes };
