'use strict';
// Booking rules that need no server or calendar: the settings record, handles and slugs, what is published, opened guest details, the short guest name.
const crypto = require('crypto');
const { t, translate } = require('../../i18n');
const { isZone, zonedParts } = require('../calendar/zone');
const { isRanges, isWeekly, merge, intersect } = require('../calendar/availability');
const MINUTE = 60000, QUARTER = 15 * MINUTE, HANDLE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,31}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,39}$/, BOOKING_ID = /^[A-Za-z0-9_-]{22}$/;
const MANAGE_KEY = /^[A-Za-z0-9_-]{43}$/; // A guest's manage key: 32 random bytes as base64url (server/PROTOCOL.md, Sealed guest details).
// The page address as the server reports it, only partly trusted; get_booking_link has the same rule (agents/tools.js).
const PAGE_URL = /^[A-Za-z0-9\-._~:/?#[\]@!$&()*+,;=%]{1,300}$/, DATE = /^\d{4}-\d{2}-\d{2}$/;
// The server's reserved handles and slugs (server/src/input.js); the renderer keeps a copy (booking-settings.js).
const RESERVED_HANDLES = new Set([
  'api assets v1 meet mcp llms admin help privacy rukoo www mail support account settings login signup book booking',
  'bookings cal calendar openapi well-known static abuse security status operator bvdm',
  'img media download downloads github releases styles app film video docs blog about pricing features terms legal',
  'press contact changelog android windows mac linux robots sitemap favicon index booker 404 500'
].join(' ').split(' '));
const RESERVED_SLUGS = new Set('api mcp booking bookings llms openapi ics assets manage prepare'.split(' '));
const LOCATIONS = ['googleMeet', 'video', 'phone', 'inPerson', 'link', 'none'];
// The video services a 'video' location can name (src/main/video). The server knows one only as a link labelled with the name.
const VIDEO_SERVICES = { jitsi: 'Jitsi Meet', zoom: 'Zoom', teams: 'Microsoft Teams' };
// SETTINGS_BYTES: the settings record before sealing, in UTF-8 bytes (contracts g).
const SETTINGS_BYTES = 12288, MAX_TYPES = 10, MAX_DURATIONS = 10, MAX_OVERRIDES = 60, MAX_RANGES = 6, MAX_BUSY = 5000;
// Line breaks and the characters that reorder text on screen; refused in one-line fields, as on the server.
const NOT_IN_LINE = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]/u;
const NOT_IN_TEXT = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]/;
const ATEXT = "A-Za-z0-9!#$%&'*+/=?^_`{|}~-"; // EMAIL: a plain address, as the server checks a guest's: a dot-atom local part and a host name.
const EMAIL = new RegExp(`^[${ATEXT}]+(?:\\.[${ATEXT}]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$`);
const plain = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const points = (text) => Array.from(text).length;
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
function bookingError(name, { code = null, field = null, message = null } = {}) {
  const err = new Error(message || t(`booking.errors.${name}`)); err.booking = true;
  err.code = code || (field ? 'invalid' : name); if (field) err.field = field;
  return err;
}
const refused = (name, field) => bookingError(name, { code: 'invalid', field });
const problem = (pattern, reserved) => (text) => (typeof text !== 'string' || !pattern.test(text) ? 'invalid' : reserved.has(text) ? 'reserved' : null);
const handleProblem = problem(HANDLE, RESERVED_HANDLES), slugProblem = problem(SLUG, RESERVED_SLUGS);
const handleFrom = (text) => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/g, '');
// The handle setup suggests: the default account's name, else its address's local part (contracts h).
function defaultHandle(name, email) {
  for (const candidate of [handleFrom(name), handleFrom(String(email || '').split('@')[0])]) if (!handleProblem(candidate)) return candidate;
  return '';
}
// One line of text: trimmed, within max code points, without control or direction characters. null when it isn't.
function line(value, { min = 0, max }) {
  if (typeof value !== 'string') return null;
  const text = value.trim(); if (NOT_IN_LINE.test(text)) return null;
  const n = points(text); return n >= min && n <= max ? text : null;
}
// Text that may have several lines: line breaks become \n.
function paragraph(value, { max }) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\r\n?/g, '\n').trim(); if (NOT_IN_TEXT.test(text)) return null;
  return points(text) <= max ? text : null;
}
const lengthTitle = (locale, minutes) => translate(locale, 'booking.defaults.typeTitle', { minutes });
// A title Rukoo made ("30 minute meeting", or "Meeting" for several lengths) names the booked length instead; one the host wrote stays.
function titleFor(type, minutes) {
  if (!type) return '';
  if (!Number.isInteger(minutes) || minutes <= 0) return type.title;
  for (const locale of ['en', 'nl']) {
    if (type.title === lengthTitle(locale, type.duration) || type.title === translate(locale, 'booking.defaults.typeTitleAny')) return lengthTitle(locale, minutes);
  }
  return type.title;
}
// The first meeting type (contracts h): Google Meet when the destination calendar can add it.
function defaultType(locale, { conference = false } = {}) {
  return { slug: '30min', title: lengthTitle(locale, 30), duration: 30, durations: [30], description: '',
    location: { kind: conference ? 'googleMeet' : 'none', label: '', value: '', public: false },
    bufferBefore: 0, bufferAfter: 0, minNotice: 240, horizon: 30, slotInterval: null, dailyLimit: null, confirm: false, hidden: false };
}
// A meeting type as given, with defaults for what it leaves out; checkType() checks it afterwards.
function typeWithDefaults(type, base) {
  const t0 = plain(type) ? type : {}, loc = plain(t0.location) ? t0.location : {};
  const pick = (k) => (own(t0, k) ? t0[k] : base[k]); const at = (k) => (own(loc, k) ? loc[k] : base.location[k]);
  return { slug: pick('slug'), title: pick('title'), duration: pick('duration'),
    durations: own(t0, 'durations') ? t0.durations : own(t0, 'duration') ? [t0.duration] : base.durations, // without lengths: only its duration
    description: pick('description'), location: { kind: at('kind'), label: at('label'), value: at('value'), public: at('public'), service: at('service') },
    bufferBefore: pick('bufferBefore'), bufferAfter: pick('bufferAfter'), minNotice: pick('minNotice'), horizon: pick('horizon'),
    slotInterval: pick('slotInterval'), dailyLimit: pick('dailyLimit'), confirm: pick('confirm'), hidden: pick('hidden') };
}
// One meeting type, checked field by field. meet: whether the destination can add Google Meet.
function checkType(type, i, { meet }) {
  const f = (name) => `types[${i}].${name}`; const bad = (name) => refused('invalidType', f(name));
  if (!plain(type)) throw refused('invalidType', `types[${i}]`);
  const slug = slugProblem(type.slug); if (slug) throw refused(slug === 'reserved' ? 'reservedSlug' : 'invalidSlug', f('slug'));
  const title = line(type.title, { min: 1, max: 100 }); if (title === null) throw bad('title');
  if (!int(type.duration, 5, 480) || type.duration % 5) throw bad('duration');
  const durations = type.durations === undefined || type.durations === null ? [type.duration] : type.durations; // older records have none
  const lengthsOk = Array.isArray(durations) && durations.length >= 1 && durations.length <= MAX_DURATIONS && durations.every((m) => int(m, 5, 480) && m % 5 === 0);
  if (!lengthsOk || new Set(durations).size !== durations.length || !durations.includes(type.duration)) throw bad('durations');
  const description = paragraph(type.description ?? '', { max: 500 }); if (description === null) throw bad('description');
  const loc = plain(type.location) ? type.location : {}; if (!LOCATIONS.includes(loc.kind)) throw bad('location.kind');
  const label = line(loc.label ?? '', { max: 100 }); if (label === null) throw bad('location.label');
  const value = line(loc.value ?? '', { max: 500 }); if (value === null) throw bad('location.value');
  if (loc.kind === 'link' && value) { let url = null; try { url = new URL(value); } catch (_) { url = null; } if (!url || url.protocol !== 'https:') throw bad('location.value'); }
  if (loc.kind === 'googleMeet' && !meet) throw refused('noMeet', f('location.kind'));
  if (loc.kind === 'video' && !own(VIDEO_SERVICES, loc.service)) throw bad('location.service');
  if (typeof loc.public !== 'boolean') throw bad('location.public');
  const lengths = [...durations].sort((a, b) => a - b);
  // durations only for a type with several lengths, so a record an older app wrote reads back byte for byte within SETTINGS_BYTES.
  const out = { slug: type.slug, title, duration: type.duration, ...(lengths.length > 1 ? { durations: lengths } : {}), description,
    // A video service's link is made per booking: nothing to keep or show beforehand.
    location: loc.kind === 'video' ? { kind: 'video', label, value: '', public: false, service: loc.service } : { kind: loc.kind, label, value, public: loc.public },
    bufferBefore: type.bufferBefore, bufferAfter: type.bufferAfter, minNotice: type.minNotice, horizon: type.horizon,
    slotInterval: type.slotInterval, dailyLimit: type.dailyLimit, confirm: type.confirm, hidden: type.hidden };
  for (const [k, lo, hi] of [['bufferBefore', 0, 240], ['bufferAfter', 0, 240], ['minNotice', 0, 43200], ['horizon', 1, 90]]) if (!int(out[k], lo, hi)) throw bad(k);
  if (out.slotInterval !== null && !int(out.slotInterval, 5, 480)) throw bad('slotInterval');
  if (out.dailyLimit !== null && !int(out.dailyLimit, 1, 50)) throw bad('dailyLimit');
  if (typeof out.confirm !== 'boolean') throw bad('confirm'); if (typeof out.hidden !== 'boolean') throw bad('hidden');
  return out;
}
const dayRanges = (ranges) => isRanges(ranges) && ranges.length <= MAX_RANGES;
const portableKey = (email, calendarId) => `${String(email || '').trim().toLowerCase()}\n${calendarId}`;
function parsePortable(key) {
  if (typeof key !== 'string' || key.length > 1400) return null;
  const at = key.indexOf('\n'); if (at < 3) return null;
  const email = key.slice(0, at), calendarId = key.slice(at + 1);
  if (!/^[^@\s]+@[^@\s]+$/.test(email) || !calendarId || calendarId.length > 1000) return null; return { email, calendarId };
}
// The record as stored, or a booking error naming the first refused field (contracts h). today drops older overrides. limit: false on reads, as
// only a write can change the size, so the booking device never stops over it.
function checkSettings(s, { today = null, meet = false, limit = true } = {}) {
  if (!plain(s)) throw refused('invalidType', 'settings');
  const handle = handleProblem(s.handle); if (handle) throw refused(handle === 'reserved' ? 'reservedHandle' : 'invalidHandle', 'handle');
  const name = line(s.name, { min: 1, max: 100 }); if (name === null) throw refused('invalidName', 'name');
  const intro = paragraph(s.intro ?? '', { max: 1000 }); if (intro === null) throw refused('invalidIntro', 'intro');
  if (!isZone(s.timeZone)) throw refused('invalidZone', 'timeZone');
  const locale = s.locale === 'nl' ? 'nl' : s.locale === 'en' ? 'en' : null; if (!locale) throw refused('invalidType', 'locale');
  let contact = null;
  if (s.contact !== null && s.contact !== undefined) {
    contact = line(s.contact, { max: 200 }); if (contact === null) throw refused('invalidContact', 'contact');
    contact = contact || null;
  }
  if (!int(s.dailyCap, 1, 50)) throw refused('invalidCap', 'dailyCap');
  const hours = plain(s.hours) ? s.hours : { custom: false, weekly: null }; if (typeof hours.custom !== 'boolean') throw refused('invalidHours', 'hours');
  let weekly = null;
  if (hours.weekly !== null && hours.weekly !== undefined) {
    if (!isWeekly(hours.weekly) || !hours.weekly.every(dayRanges)) throw refused('invalidHours', 'hours.weekly');
    weekly = hours.weekly.map((day) => day.map(([a, b]) => [a, b]));
  }
  if (hours.custom && !weekly) throw refused('invalidHours', 'hours.weekly');
  const overrides = {};
  for (const [date, ranges] of Object.entries(plain(s.overrides) ? s.overrides : {})) {
    if (!DATE.test(date) || !Array.isArray(ranges) || (ranges.length && !dayRanges(ranges))) throw refused('invalidOverrides', `overrides.${date}`);
    if (today && date < today) continue; overrides[date] = ranges.map(([a, b]) => [a, b]);
  }
  if (Object.keys(overrides).length > MAX_OVERRIDES) throw refused('invalidOverrides', 'overrides');
  const destination = s.destination === null || s.destination === undefined ? null : s.destination;
  if (destination !== null && !parsePortable(destination)) throw refused('noDestination', 'destination');
  if (!Array.isArray(s.types) || s.types.length < 1 || s.types.length > MAX_TYPES) throw refused('invalidType', 'types');
  const types = s.types.map((type, i) => checkType(type, i, { meet })); const slugs = new Set();
  types.forEach((type, i) => { if (slugs.has(type.slug)) throw refused('duplicateSlug', `types[${i}].slug`); slugs.add(type.slug); });
  const out = {
    v: 1, handle: s.handle, url: typeof s.url === 'string' ? s.url.slice(0, 2000) : '', name, intro, timeZone: s.timeZone, locale, contact, dailyCap: s.dailyCap,
    hours: { custom: hours.custom, weekly }, overrides, destination, device: typeof s.device === 'string' && s.device.length <= 200 ? s.device : null, types };
  if (limit && Buffer.byteLength(JSON.stringify(out), 'utf8') > SETTINGS_BYTES) throw bookingError('tooLarge', { code: 'too_large' }); return out;
}
// bookingSave's merge (contracts g): fields replace, types and hours whole; overrides per date, null deleting one; v, url and device stay as recorded.
function mergeSettings(current, patch) {
  const out = { ...current };
  for (const [k, v] of Object.entries(plain(patch) ? patch : {})) {
    if (k === 'v' || k === 'url' || k === 'device' || !own(current, k)) continue;
    if (k !== 'overrides') { out[k] = v; continue; }
    const next = { ...(plain(current.overrides) ? current.overrides : {}) };
    for (const [date, ranges] of Object.entries(plain(v) ? v : {})) { if (ranges === null) delete next[date]; else next[date] = ranges; }
    out.overrides = next;
  }
  return out;
}
// A type on the page (contracts h): the location value only when public, every length, and a null slot interval to follow the picked length.
// An older server drops durations and reads a null slot interval as duration, so it offers the default length as before.
function publishedType(type, { confirm = false } = {}) {
  const location = type.location.kind === 'video' ? { kind: 'link', label: type.location.label || VIDEO_SERVICES[type.location.service] } : { kind: type.location.kind, label: type.location.label };
  if (type.location.public && type.location.value) location.value = type.location.value;
  const durations = Array.isArray(type.durations) && type.durations.length ? type.durations : [type.duration];
  return {
    slug: type.slug, title: type.title, duration: type.duration, durations, description: type.description, location, bufferBefore: type.bufferBefore,
    bufferAfter: type.bufferAfter, minNotice: type.minNotice, horizon: type.horizon, slotInterval: type.slotInterval ?? (durations.length > 1 ? null : type.duration),
    dailyLimit: type.dailyLimit, confirm: type.confirm || confirm, hidden: type.hidden, schedule: 'default' };
}
// confirmAll: every type waits for the host (a calendar couldn't be checked). invites: false when a demo destination sends none (design 1.2).
function profileOf(settings, { keyId, publicKey }, { confirmAll = false, invites = true } = {}) {
  return {
    name: settings.name, intro: settings.intro, timeZone: settings.timeZone, locale: settings.locale, keyId, publicKey, contact: settings.contact,
    dailyCap: settings.dailyCap, ...(invites ? {} : { invites: false }), types: settings.types.map((type) => publishedType(type, { confirm: confirmAll })) };
}
// Busy time near the open windows (widened by the buffer), rounded out to quarter hours; past 5000 the closest join, so busy never shows as free.
function publishedBusy(busy, windows, bufferMs) {
  const near = merge(windows.map(([s, e]) => [s - bufferMs, e + bufferMs]));
  let out = merge(intersect(merge(busy), near).map(([s, e]) => [Math.floor(s / QUARTER) * QUARTER, Math.ceil(e / QUARTER) * QUARTER]));
  for (let gap = QUARTER; out.length > MAX_BUSY; gap *= 2) out = merge(out.map(([s, e]) => [s, e + gap])).map(([s, e]) => [s, e - gap]);
  return out;
}
const payloadHash = (payload) => crypto.createHash('sha256').update(JSON.stringify(payload)).digest('base64url');
// The guest's name as it may appear in the event title: letters, marks, spaces, apostrophes, hyphens and periods, at most 4 words and 40 characters.
function shortName(name) {
  const words = String(name || '').normalize('NFC').replace(/[^\p{L}\p{M}'’\-.\s]/gu, ' ').split(/\s+/).map((w) => w.replace(/^[-'’.]+|[-'’]+$/g, '')).filter((w) => /\p{L}/u.test(w)).slice(0, 4);
  let out = '';
  for (const w of words) { const next = out ? `${out} ${w}` : w; if (points(next) > 40) break; out = next; }
  if (!out && words.length) out = Array.from(words[0]).slice(0, 40).join('');
  return out;
}
// The guest's details opened from the sealed blob and checked again (PROTOCOL.md), or null. A malformed manageKey becomes null: no guest links.
function checkGuest(text, row) {
  let d; try { d = JSON.parse(text); } catch (_) { return null; }
  if (!plain(d)) return null;
  const name = line(d.name, { min: 1, max: 80 }), email = typeof d.email === 'string' ? d.email.trim().toLowerCase() : '';
  const notes = paragraph(d.notes ?? '', { max: 1000 }), via = line(d.via ?? '', { max: 80 });
  if (name === null || notes === null || via === null) return null;
  if (email.length > 254 || email.split('@')[0].length > 64 || !EMAIL.test(email)) return null;
  if (!isZone(d.timeZone)) return null; if (d.locale !== 'en' && d.locale !== 'nl') return null;
  if (d.type !== row.type || d.start !== row.bookedStart || d.end !== row.bookedEnd) return null;
  const manageKey = typeof d.manageKey === 'string' && MANAGE_KEY.test(d.manageKey) ? d.manageKey : null;
  return { name, email, notes, timeZone: d.timeZone, locale: d.locale, via, manageKey };
}
// The page's address when it may go into mail: plain https without a query or fragment, or http on this computer.
function pageUrl(v) {
  if (typeof v !== 'string' || !PAGE_URL.test(v) || /[?#]/.test(v)) return null;
  try {
    const u = new URL(v);
    if (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))) return v.replace(/\/+$/, '');
  } catch (_) {}
  return null;
}
// The guest's links as its manage page has them (PROTOCOL.md, Public routes); null when the address, id or key fails; reschedule needs a page slug.
function guestLinks(url, { id, slug = null, key }) {
  const page = pageUrl(url);
  if (!page || typeof id !== 'string' || !BOOKING_ID.test(id) || typeof key !== 'string' || !MANAGE_KEY.test(key)) return null;
  return { reschedule: slugProblem(slug) === null ? `${page}/${slug}?reschedule=${id}&k=${key}` : null, manage: `${page}/booking/${id}?k=${key}` };
}
const todayIn = (timeZone, now) => zonedParts(now, isZone(timeZone) ? timeZone : 'UTC').date;
module.exports = {
  BOOKING_ID, SETTINGS_BYTES, RESERVED_HANDLES, RESERVED_SLUGS, VIDEO_SERVICES, bookingError, handleProblem, slugProblem, defaultHandle, defaultType, lengthTitle,
  titleFor, typeWithDefaults, checkSettings, mergeSettings, portableKey, parsePortable, publishedType, profileOf, publishedBusy, payloadHash, shortName,
  checkGuest, pageUrl, guestLinks, todayIn };
