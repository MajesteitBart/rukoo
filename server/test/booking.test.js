import { afterEach, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { sha256, toBase64url, utf8 } from '../src/bytes.js';
import { keyId, open } from '../src/seal.js';
import { addDays, zonedInstant, zonedParts } from '../src/zone.js';
import vectors from './fixtures/booking-vectors.json' with { type: 'json' };
import { call, DAY, HOUR, login, MINUTE, newEmail, ORIGIN, signup } from './helpers.js';

const zone = 'Europe/Amsterdam';
const date = days => addDays(zonedParts(Date.now(), zone).date, days);
const slot = (days, time = '10:00') => zonedInstant(date(days), time, zone);
const iso = ms => new Date(ms).toISOString().replace('.000Z', 'Z');
const meeting = {
  slug: 'intro', title: 'Intro', duration: 30, durations: [30, 60], description: '', location: { kind: 'googleMeet', label: 'Google Meet' },
  bufferBefore: 0, bufferAfter: 0, minNotice: 60, horizon: 30, slotInterval: null, dailyLimit: null, confirm: false, hidden: false, schedule: 'default'
};
const publish = (token, body) => call('PUT', '/v1/booking', { token, body });
async function host(options = {}) {
  const person = await signup();
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const privatePkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const handle = `host-${crypto.randomUUID().slice(0, 8)}`;
  const profile = {
    name: 'Test host', intro: 'Come meet us', timeZone: zone, locale: 'en', keyId: toBase64url(await keyId(pub)),
    publicKey: toBase64url(pub), contact: 'Reply by email', dailyCap: 20, types: [meeting], ...options
  };
  const windows = { default: Array.from({ length: 15 }, (_, i) => [slot(i, '09:00'), slot(i, '17:00')]) };
  const body = { handle, profile, enabled: true, windows, busy: [] };
  const result = await publish(person.token, body);
  expect(result.status, result.text).toBe(200);
  return { person, privatePkcs8, handle, body, base: `/meet/${handle}` };
}
const guest = (days = 3, extra = {}) => ({ type: 'intro', start: iso(slot(days)), name: 'Guest', email: newEmail(), notes: 'Kickoff', time_zone: zone, ...extra });
const book = (h, body, headers = {}) => call('POST', `${h.base}/api/bookings`, { body, headers });
const bookings = async h => (await call('GET', '/v1/booking/bookings', { token: h.person.token })).body.bookings;
const form = (action, fields, origin = ORIGIN) => call('POST', action, {
  body: new URLSearchParams(fields).toString(), contentType: 'application/x-www-form-urlencoded', headers: { origin }
});
const mcp = async (name, args) => (await call('POST', '/meet/mcp', { headers: { accept: 'application/json' },
  body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
})).body.result;
afterEach(() => vi.useRealTimers());

it.each([
  ['Europe/Amsterdam', '2026-03-29', '02:30', '2026-03-29T01:30:00Z'],
  ['America/New_York', '2026-11-01', '01:30', '2026-11-01T05:30:00Z'],
  ['Australia/Lord_Howe', '2026-10-04', '02:15', '2026-10-03T15:45:00Z']
])('resolves %s wall clock %s %s at the DST boundary', (tz, day, hhmm, utc) => {
  expect(zonedInstant(day, hhmm, tz)).toBe(Date.parse(utc));
});

it('reserves one slot under contention, replays a retry and seals guest details for the host', async () => {
  const h = await host();
  const requests = Array.from({ length: 3 }, () => ({ body: guest(3, { duration: 60 }), headers: { 'idempotency-key': crypto.randomUUID() } }));
  const responses = await Promise.all(requests.map(({ body, headers }) => book(h, body, headers)));
  expect(responses.map(r => r.status).sort()).toEqual([201, 409, 409]);
  for (const r of responses.filter(r => r.status === 409)) expect(r.body.error).toBe('slot_taken');
  const index = responses.findIndex(r => r.status === 201);
  const { body, headers } = requests[index], { booking, key } = responses[index].body;
  const retry = await book(h, body, headers);
  expect(retry.headers.get('idempotent-replayed')).toBe('true');
  expect([retry.body.key, retry.body.booking.id]).toEqual([key, booking.id]);
  for (const changed of [{ duration: 30 }, { notes: 'Changed' }]) {
    const wrong = await book(h, { ...body, ...changed }, headers);
    expect([wrong.status, wrong.body.error]).toEqual([409, 'idempotency_mismatch']);
  }
  const rows = await bookings(h);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: booking.id, start: slot(3), end: slot(3) + HOUR, seq: 1 });
  const details = JSON.parse(await open({ privatePkcs8: h.privatePkcs8, handle: h.handle, bookingId: booking.id, blob: rows[0].sealed }));
  expect(Object.keys(details)).toEqual(Object.keys(vectors.seal[0].plaintext));
  expect(details).toMatchObject({ email: body.email, name: body.name, notes: body.notes, manageKey: key, end: slot(3) + HOUR });
  const store = env.BOOKINGS.getByName(`booking\n${h.handle}`);
  const stored = await runInDurableObject(store, (_, state) => state.storage.sql.exec('SELECT * FROM bookings WHERE id=?', booking.id).one());
  expect(new Uint8Array(stored.keyHash)).toEqual(await sha256(utf8(key)));
  for (const secret of [body.email, body.notes, key]) expect(JSON.stringify(stored)).not.toContain(secret);
});

it('distinguishes host sessions and requires the booking key to read, move or cancel', async () => {
  const h = await host(), other = await signup();
  expect((await publish(other.token, h.body)).status).toBe(409);
  const second = (await login(h.person)).body.token;
  expect((await publish(second, h.body)).body.error).toBe('other_device');
  expect((await publish(second, { ...h.body, takeover: true })).status).toBe(200);
  expect((await publish(h.person.token, h.body)).body.error).toBe('other_device');
  const made = await book(h, guest());
  const path = `${h.base}/api/bookings/${made.body.booking.id}`, token = made.body.key;
  for (const [method, suffix, body] of [['GET', '', undefined], ['POST', '/cancel', {}], ['POST', '/reschedule', { start: iso(slot(4)) }]]) {
    expect((await call(method, path + suffix, { token: 'wrong', body })).status).toBe(404);
  }
  expect((await call('GET', path, { token })).body.booking.status).toBe('confirmed');
  for (const day of [4, 5]) {
    const moved = await call('POST', path + '/reschedule', { token, body: { start: iso(slot(day)) } });
    expect(moved.body.booking.reschedules_left).toBe(5 - day);
  }
  expect((await call('POST', path + '/reschedule', { token, body: { start: iso(slot(6)) } })).status).toBe(403);
  expect((await call('POST', path + '/cancel', { token, body: {} })).body.booking.status).toBe('cancelled');
  expect((await bookings(h))[0]).toMatchObject({ sealed: null, status: 'cancelled', cancelledBy: 'guest' });
});

it('shows public availability, escapes the host’s text and protects the scriptless booking form', async () => {
  const h = await host({ name: 'A <guest>', types: [meeting, { ...meeting, slug: 'private', title: 'Hidden type', hidden: true }] });
  const publicPage = await call('GET', h.base);
  expect(publicPage.status).toBe(200);
  expect(publicPage.text).toContain('A &lt;guest&gt;');
  expect(publicPage.text).not.toContain('Hidden type');
  const csp = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; " +
    "img-src 'self' data:; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
  for (const [key, value] of Object.entries({
    'content-security-policy': csp, 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store'
  })) expect(publicPage.headers.get(key)).toBe(value);
  const view = await call('GET', h.base + '/api');
  expect(view.body.types.map(t => t.slug)).toEqual(['intro']);
  for (const privateValue of [h.body.profile.publicKey, h.body.profile.keyId, h.person.token]) expect(view.text).not.toContain(privateValue);
  expect((await call('GET', h.base + '/api/slots?type=private')).body.slots.length).toBeGreaterThan(0);
  const link = publicPage.text.match(/<a class="slot" href="([^"]+)"/)[1].replaceAll('&amp;', '&');
  const action = h.base + '/intro';
  const choose = (await call('GET', link)).text.split(`method="post" action="${action}"`)[1].split('</form>')[0];
  const fields = Object.fromEntries([...choose.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(m => [m[1], m[2]]));
  const filled = { ...fields, name: 'Guest', email: newEmail(), notes: 'Kickoff' };
  expect((await form(action, filled, 'https://other.example')).status).toBe(403);
  expect(await bookings(h)).toEqual([]);
  const made = await form(action, filled), location = made.headers.get('location');
  expect(made.status).toBe(303);
  expect((await form(action, filled)).headers.get('location')).toBe(location);
  const manage = await call('GET', location + '&action=cancel');
  expect(manage.headers.get('x-robots-tag')).toBe('noindex');
  expect(manage.text).toContain('Booked');
  expect(await bookings(h)).toMatchObject([{ channel: 'web', status: 'confirmed', version: 1 }]);
});

it('offers the same duration through MCP and HTTP, then withdraws stale availability', async () => {
  const h = await host();
  const args = { link: h.handle, type: 'intro', duration: '60', from: date(5), to: date(5) };
  const found = await mcp('find_available_times', args);
  const http = await call('GET', `${h.base}/api/slots?type=intro&duration=60&from=${args.from}&to=${args.to}`);
  expect(found.structuredContent.slots).toEqual(http.body.slots);
  const [available] = http.body.slots;
  const booked = await mcp('book_meeting', { link: h.handle, ...guest(5), start: available.start, duration: '60' });
  expect(booked.structuredContent.booking.duration).toBe(60);
  vi.setSystemTime(Date.now() + 25 * HOUR);
  expect((await book(h, guest(3))).body.booking.status).toBe('pending');
  vi.setSystemTime(Date.now() + 7 * DAY);
  expect((await call('GET', h.base + '/api/slots?type=intro')).body.slots).toEqual([]);
  expect((await book(h, guest(3))).body).toMatchObject({ error: 'slot_taken', alternatives: [] });
});
