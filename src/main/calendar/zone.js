'use strict';
// Wall-clock math in named time zones (Intl's zone data): dates 'YYYY-MM-DD', times 'HH:MM', zones IANA names or 'UTC'.
const DAY = 86400000;
const WEEKDAYS = Object.freeze(['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']);
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
// Intl also takes offsets such as '+01:00', which aren't zones a calendar can store.
const NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
const MAX_NAME = 64;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})$/;
const pad = (n, width = 2) => String(n).padStart(width, '0');
const formatters = new Map();
function formatter(timeZone) {
  let f = formatters.get(timeZone); if (f) return f;
  if (typeof timeZone !== 'string' || timeZone.length > MAX_NAME || !NAME.test(timeZone)) throw new RangeError(`Invalid time zone: ${timeZone}`);
  f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', era: 'short', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  if (formatters.size >= 1000) formatters.clear();
  formatters.set(timeZone, f); return f;
}
// Unlike Date.UTC, years 0 to 99 stay themselves.
function utc(year, month, day, hour = 0, minute = 0, second = 0) {
  const d = new Date(0); d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(hour, minute, second, 0); return d.getTime();
}
function offsetAt(f, ms) {
  const v = {}; for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') v[p.type] = p.value;
  const year = /^B/.test(v.era) ? 1 - Number(v.year) : Number(v.year);
  return utc(year, Number(v.month), Number(v.day), Number(v.hour) % 24, Number(v.minute), Number(v.second)) - Math.floor(ms / 1000) * 1000;
}
function parseDate(date) {
  const m = DATE.exec(typeof date === 'string' ? date : ''); const [y, mo, d] = m ? m.slice(1).map(Number) : [];
  const ms = m ? utc(y, mo, d) : NaN;
  // setUTCFullYear rolls 2026-02-30 over into March; reading the same day back means the date exists.
  if (m && mo >= 1 && mo <= 12 && new Date(ms).getUTCDate() === d) return ms;
  throw new RangeError(`Invalid date: ${date}`);
}
function parseTime(time) {
  const m = TIME.exec(typeof time === 'string' ? time : ''); const [h, mi] = m ? m.slice(1).map(Number) : [];
  if (m && ((h < 24 && mi < 60) || (h === 24 && mi === 0))) return h * 60 + mi;
  throw new RangeError(`Invalid time: ${time}`);
}
function dateText(ms) {
  const d = new Date(ms); const y = d.getUTCFullYear();
  return `${y < 0 ? '-' + pad(-y, 4) : pad(y, 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
function zonedParts(ms, timeZone) {
  const f = formatter(timeZone);
  if (typeof ms !== 'number' || !Number.isFinite(ms)) throw new RangeError(`Invalid time value: ${ms}`);
  const offset = offsetAt(f, ms); const local = new Date(ms + offset);
  return { date: dateText(local.getTime()), time: `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`, weekday: local.getUTCDay(), offset: Math.round(offset / 60000) };
}
// A skipped time (02:30 in a jump from 02:00 to 03:00) moves on by the jump, as RFC 5545 reads it; a repeated one is the first.
function zonedInstant(date, time, timeZone) {
  const f = formatter(timeZone); const wall = parseDate(date) + parseTime(time) * 60000;
  const [before, after] = [offsetAt(f, wall - DAY), offsetAt(f, wall + DAY)];
  for (const t of [wall - Math.max(before, after), wall - Math.min(before, after)]) if (t + offsetAt(f, t) === wall) return t;
  return wall - before;
}
function addDays(date, n) {
  if (!Number.isInteger(n)) throw new RangeError(`Invalid number of days: ${n}`); return dateText(parseDate(date) + n * DAY);
}
function weekday(date) { return new Date(parseDate(date)).getUTCDay(); }
function isZone(text) { try { return Boolean(formatter(text)); } catch (_) { return false; } }
function pcZone() { const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone; return isZone(zone) ? zone : 'UTC'; }
module.exports = { DAY, WEEKDAYS, daysInMonth, pad, zonedParts, zonedInstant, addDays, weekday, isZone, pcZone };
