// What the public booking surfaces share: finding a page, reading its public profile, listing open times, booking,
// and a guest's own booking by its manage key. The JSON API (api.js), the MCP endpoint (mcp.js), the agent text
// (agent-text.js) and the human pages all go through these, so they offer the same times and refuse the same things.
// Values are plain: times in milliseconds, profiles as the host published them minus what the public never sees
// (windows, busy times, the public key, the owner, limits and private location values).

import { sha256, utf8 } from './bytes.js';
import { blockedHandles, bookingBase, bookingObject, bookingOrigin, bookingTimes, config } from './config.js';
import * as input from './input.js';
import { HttpError } from './input.js';
import { lengths } from './slots.js';
import { DAY, addDays, daysBetween, pad, zonedInstant, zonedParts } from './zone.js';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Location kinds as JSON, llms.txt and MCP write them, and the English name an empty label stands for.
export const LOCATION_KIND = { googleMeet: 'google_meet', phone: 'phone', inPerson: 'in_person', link: 'link', none: 'none' };
export const LOCATION_LABEL = { googleMeet: 'Google Meet', phone: 'Phone call', inPerson: 'In person', link: 'Link', none: '' };
export const MAX_SLOT_DAYS = 31;
export const DEFAULT_SLOT_DAYS = 14;

// The addresses a page's public routes use, all absolute: https://meet.rukoo.io/<handle>… under BOOKING_ORIGIN, else
// https://<this server>/meet/<handle>…. base is the part before the handle.
export function links(env, url, handle) {
  const origin = bookingOrigin(env, url);
  const base = bookingBase(env, url);
  const page = `${base}/${handle}`;
  // duration: a length other than the type's default, or null.
  const length = (duration) => (duration ? `&duration=${duration}` : '');
  return {
    origin,
    base,
    page,
    llmsTxt: `${page}/llms.txt`,
    // One type's guide, hidden types included: for a type's own pages, which may be hidden from the page-wide one.
    llmsFor: (slug) => `${page}/llms.txt?type=${encodeURIComponent(slug)}`,
    api: `${page}/api`,
    slots: `${page}/api/slots`,
    bookings: `${page}/api/bookings`,
    mcp: `${base}/mcp`,
    privacy: config(env, url).operator.privacy,
    type: (slug) => `${page}/${slug}`,
    slotsFor: (slug, duration = null) => `${page}/api/slots?type=${encodeURIComponent(slug)}${length(duration)}`,
    prepare: (slug, start, duration = null) => `${page}/${slug}?slot=${slotParam(start)}${length(duration)}`,
    manage: (id, key) => `${page}/booking/${id}?k=${encodeURIComponent(key)}`,
    ics: (id, key) => `${page}/booking/${id}.ics?k=${encodeURIComponent(key)}`
  };
}

// The handle in a path, or a 404 that looks the same for unknown, reserved and blocked handles. A handle reserved
// after it could be claimed still reaches the page someone made under it.
export function pathHandle(env, text) {
  if (input.handleCheck(text, blockedHandles(env), true)) throw notFound();
  return text;
}

export function notFound(message = 'There is no booking page at this address.') {
  return new HttpError(404, 'not_found', message);
}

// The page behind a handle: { state: 'moved', movedTo } or { state: 'page', handle, profile, accepting, stale, dark,
// publishedAt, enabled }. A handle nobody has, or one the operator blocked, is a 404.
export async function loadPage(env, handle) {
  pathHandle(env, handle);
  return found(await bookingObject(env, handle).view(bookingTimes(env)));
}

// An answer from the page's object, with a page nobody has as a 404.
function found(result) {
  if (result.state === 'none' || (result.ok === false && result.error === 'not_found')) throw notFound();
  return result;
}

// The profile as anyone may see it. Hidden types are kept, marked hidden: their own links still work.
export function publicProfile(page) {
  const p = page.profile;
  if (!p) return null;
  return {
    name: p.name,
    intro: p.intro,
    timeZone: p.timeZone,
    locale: p.locale,
    contact: p.contact,
    ...(p.invites === false ? { invites: false } : {}),
    types: p.types.map((t) => ({
      slug: t.slug,
      title: t.title,
      duration: t.duration,
      durations: lengths(t),
      description: t.description,
      location: publicLocation(t.location),
      needsApproval: t.confirm || page.stale,
      hidden: t.hidden
    }))
  };
}

export function publicLocation({ kind, label, value }) {
  return { kind, label: label || LOCATION_LABEL[kind], ...(value ? { value } : {}) };
}

export function visibleTypes(profile) {
  return profile ? profile.types.filter((t) => !t.hidden) : [];
}

// A type's lengths for assistants: '30 minutes', '15, 30 or 60 minutes'.
export function lengthsText(durations) {
  const list = durations.map(String);
  if (list.length === 1) return `${list[0]} minutes`;
  return `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]} minutes`;
}

// ---- Times ----

// '+01:00', '-03:00', '+05:45': an offset in minutes east of UTC.
function offsetPart(minutes) {
  const off = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${pad(Math.floor(off / 60))}:${pad(off % 60)}`;
}

// '2026-11-03T10:00:00+01:00': a moment on a zone's clock, with its offset.
export function isoIn(ms, zone) {
  const p = zonedParts(ms, zone);
  const seconds = pad(Math.floor((((ms % 60000) + 60000) % 60000) / 1000));
  return `${p.date}T${p.time}:${seconds}${offsetPart(p.offset)}`;
}

// '2026-11-03T09:00:00Z'.
export function utcIso(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// '2026-11-03T09:00Z', the canonical slot in links.
export function slotParam(ms) {
  return utcIso(ms).replace(/:00Z$/, 'Z');
}

// 'Tue 3 Nov 2026'.
export function dayText(ms, zone) {
  const p = zonedParts(ms, zone);
  const [y, m, d] = p.date.split('-').map(Number);
  return `${WEEKDAYS[p.weekday]} ${d} ${MONTHS[m - 1]} ${y}`;
}

// 'Tue 3 Nov 2026 10:00–10:30 Europe/Amsterdam', for messages an assistant passes on.
export function whenText(start, end, zone) {
  const a = zonedParts(start, zone);
  const b = zonedParts(end, zone);
  const span = a.date === b.date || (b.time === '00:00' && end - start <= DAY) ? `${a.time}–${b.time}` : `${a.time} to ${dayText(end, zone)} ${b.time}`;
  return `${dayText(start, zone)} ${span} ${zone}`;
}

// 'UTC+01:00', 'UTC-03:00', 'UTC+05:45'.
export function offsetText(ms, zone) {
  return `UTC${offsetPart(zonedParts(ms, zone).offset)}`;
}

// The day range of a slot listing, in a zone: from and to are dates, inclusive. Defaults: today and 13 days later.
export function slotRange({ from, to, timeZone }, now = Date.now()) {
  const today = zonedParts(now, timeZone).date;
  const start = from ?? (to ? (daysBetween(today, to) < 0 ? to : today) : today);
  const end = to ?? addDays(start, DEFAULT_SLOT_DAYS - 1);
  const days = daysBetween(start, end);
  if (days < 0) throw input.invalid('to must not be before from.', 'to');
  if (days > MAX_SLOT_DAYS) throw input.invalid(`from and to can be at most ${MAX_SLOT_DAYS} days apart.`, 'to');
  const fromMs = zonedInstant(start, '00:00', timeZone);
  return { from: start, to: end, fromMs, toMs: zonedInstant(addDays(end, 1), '00:00', timeZone) };
}

// ---- Reading and booking ----

async function keyHash(key) {
  if (typeof key !== 'string' || key.length < 1 || key.length > 200) return null;
  return sha256(utf8(key));
}

// A booking a guest is moving, as the Booking object takes it: { id, keyHash }, or null. The object leaves the
// booking out of the slot rules only when the key matches it.
async function excluded(exclude) {
  if (!exclude) return null;
  const hash = await keyHash(exclude.key);
  return hash && input.BOOKING_ID.test(exclude.id) ? { id: exclude.id, keyHash: hash } : null;
}

// Open starts of one type in a date range on a zone's clock. query: { type, duration, from, to, timeZone } as
// slotQuery() returns them, plus exclude: { id, key } for a guest moving their booking. Returns { ok: true, page,
// type, starts, timeZone, from, to, nextFrom } or the object's failure; type has the length the starts are for.
export async function listSlots(env, handle, query) {
  pathHandle(env, handle);
  const stub = bookingObject(env, handle);
  const times = bookingTimes(env);
  const view = found(await stub.view(times));
  if (view.state === 'moved') return { ok: false, error: 'moved', movedTo: view.movedTo };
  if (!view.accepting) return { ok: false, error: 'not_accepting', page: view };
  const timeZone = query.timeZone ?? view.profile.timeZone;
  const range = slotRange({ from: query.from, to: query.to, timeZone });
  const exclude = await excluded(query.exclude);
  const result = await stub.slots({ type: query.type ?? null, duration: query.duration ?? null, from: range.fromMs, to: range.toMs, exclude }, times);
  if (!result.ok) return result;
  const { page, type, starts } = result;
  const nextFrom = result.now + type.horizon * DAY > range.toMs ? addDays(range.to, 1) : null;
  return { ok: true, page, type, starts, timeZone, from: range.from, to: range.to, nextFrom };
}

// The next open times of every visible type (or of one type, hidden ones too, at duration when given), for the
// landing page, the type pages and llms.txt: the next days days, at most limit each. exclude as for listSlots().
export async function nextSlots(env, handle, { days = 7, limit = 40, slug = null, duration = null, exclude = null } = {}) {
  const now = Date.now();
  const skip = await excluded(exclude);
  const range = { from: now, to: now + days * DAY, limit, slug, duration, exclude: skip };
  return found(await bookingObject(env, handle).overview(range, bookingTimes(env)));
}

// Whether one start of a type is open now, and the 3 nearest open ones when it isn't: { ok: true, page, type, open,
// alternatives, now } or the object's failure. Books and holds nothing. duration: one of the type's lengths, or null.
export async function checkSlot(env, handle, { type, duration = null, start, exclude = null }) {
  pathHandle(env, handle);
  const skip = await excluded(exclude);
  return found(await bookingObject(env, handle).check({ type, duration, start, exclude: skip }, bookingTimes(env)));
}

// Makes a booking. fields: what guestBooking() returns, timeZone already defaulted or null; ctx: { url, channel,
// idempotencyKey, network, locale }. Returns the object's result: { ok: true, outcome: 'created' | 'replayed' |
// 'already', booking, key, page } or { ok: false, error, ... }.
export async function createBooking(env, handle, fields, ctx) {
  pathHandle(env, handle);
  const stub = bookingObject(env, handle);
  const { type, duration = null, start, name, email, notes, timeZone, via } = fields;
  const locale = fields.locale ?? ctx.locale ?? 'en';
  const { channel, idempotencyKey = null, network } = ctx;
  const uidHost = new URL(bookingOrigin(env, ctx.url)).host;
  const guest = { type, duration, start, name, email, notes, timeZone, locale, via };
  return stub.book({ ...guest, channel, idempotencyKey, network, uidHost }, bookingTimes(env));
}

// A guest's booking by id and manage key, for one of the object's guest methods. A wrong key, like an unknown id,
// is not_found.
async function asGuest(env, handle, id, key, call) {
  pathHandle(env, handle);
  const hash = await keyHash(key);
  if (!hash || !input.BOOKING_ID.test(id)) return { ok: false, error: 'not_found' };
  return call(bookingObject(env, handle), hash, bookingTimes(env));
}

export function findBooking(env, handle, id, key) {
  return asGuest(env, handle, id, key, (stub, hash, times) => stub.guestGet(id, hash, times));
}

export function cancelBooking(env, handle, id, key) {
  return asGuest(env, handle, id, key, (stub, hash, times) => stub.guestCancel(id, hash, times));
}

export function rescheduleBooking(env, handle, id, key, start) {
  return asGuest(env, handle, id, key, (stub, hash, times) => stub.guestReschedule(id, hash, start, times));
}

// The page's language for a request: ?lang, then Accept-Language, then the page's own.
export function requestLocale(request, url, fallback = 'en') {
  const asked = url.searchParams.get('lang');
  if (asked === 'en' || asked === 'nl') return asked;
  for (const part of (request.headers.get('accept-language') || '').split(',')) {
    const tag = part.split(';')[0].trim().toLowerCase();
    if (tag === 'nl' || tag.startsWith('nl-')) return 'nl';
    if (tag === 'en' || tag.startsWith('en-')) return 'en';
  }
  return fallback;
}
