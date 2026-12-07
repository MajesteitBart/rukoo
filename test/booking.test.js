'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

describe("Booking contracts", () => {
  const fs = require('fs');
  const path = require('path');
  const rules = require('../src/main/booking/rules');
  const keys = require('../src/main/booking/keys');
  const { bookingAcct } = require('../src/main/account');

  const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'server', 'test', 'fixtures', 'booking-vectors.json'), 'utf8'));

  const Q = 15 * 60000;

  const ringOf = (v) => keys.openKeyring({ current: v.owner.keyId, keys: { [v.owner.keyId]: { privatePkcs8: v.owner.privatePkcs8, publicRaw: v.owner.publicRaw, createdAt: 0 } } });

  test("the desktop opens the server's sealed vectors byte for byte, and nothing else", () => {
    assert.deepEqual(require('./fixtures/booking-vectors.json'), vectors);
    assert.ok(vectors.seal.length >= 3);
    for (const v of vectors.seal) {
      const ring = ringOf(v);
      assert.equal(keys.kidOf(Buffer.from(v.owner.publicRaw, 'base64url')), v.owner.keyId);
      assert.equal(keys.openSealed(ring, { handle: v.handle, bookingId: v.bookingId, blob: v.blob }), v.plaintextJson, v.name);
      // Bound to its page and booking.
      assert.throws(() => keys.openSealed(ring, { handle: `${v.handle}x`, bookingId: v.bookingId, blob: v.blob }));
      assert.throws(() => keys.openSealed(ring, { handle: v.handle, bookingId: v.bookingId.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')), blob: v.blob }));
      const bytes = Buffer.from(v.blob, 'base64url');
      bytes[bytes.length - 1] ^= 1;
      assert.throws(() => keys.openSealed(ring, { handle: v.handle, bookingId: v.bookingId, blob: bytes.toString('base64url') }));
      // Sealed to a key this keyring doesn't have.
      assert.throws(() => keys.openSealed(keys.openKeyring(keys.newKeyring()), { handle: v.handle, bookingId: v.bookingId, blob: v.blob }), (err) => err.unknownKey === true);
    }
  });

  test('opened details pass only when every field is plain and matches the booking', () => {
    const v = vectors.seal[0];
    const row = { type: v.plaintext.type, bookedStart: v.plaintext.start, bookedEnd: v.plaintext.end };
    const ok = rules.checkGuest(v.plaintextJson, row);
    assert.deepEqual(ok, { name: 'Jane Doe', email: 'jane@example.com', notes: 'Kickoff', timeZone: 'Europe/Amsterdam', locale: 'en', via: '', manageKey: v.plaintext.manageKey });
    const bad = (change) => rules.checkGuest(JSON.stringify({ ...v.plaintext, ...change }), row);
    // A manage key that isn't 43 characters of base64url is left out; the guest's details still pass.
    for (const manageKey of [undefined, null, 42, '', 'short', `${v.plaintext.manageKey}A`, `${v.plaintext.manageKey.slice(0, 42)}=`, `${v.plaintext.manageKey.slice(0, 42)}/`, `${v.plaintext.manageKey.slice(0, 41)}\n`]) {
      const guest = bad({ manageKey });
      assert.equal(guest && guest.name, 'Jane Doe', String(manageKey));
      assert.equal(guest.manageKey, null, String(manageKey));
    }
    assert.equal(bad({ name: 'x'.repeat(81) }), null);
    assert.equal(bad({ name: 'Jane\u0007Doe' }), null);
    assert.equal(bad({ name: '' }), null);
    assert.equal(bad({ notes: 'n'.repeat(1001) }), null);
    assert.equal(bad({ email: '"jane"@example.com' }), null);
    assert.equal(bad({ email: 'jane@example.com, boss@example.com' }), null);
    assert.equal(bad({ timeZone: 'Mars/Olympus' }), null);
    assert.equal(bad({ locale: 'de' }), null);
    assert.equal(bad({ type: 'other' }), null);
    assert.equal(bad({ start: v.plaintext.start + 1 }), null);
    assert.equal(rules.checkGuest('not json', row), null);
    // A rescheduled booking is checked against the times it was made for.
    assert.ok(rules.checkGuest(v.plaintextJson, { ...row, start: row.bookedStart + 3600000 }));
  });

  test('<acct> is the trimmed, lowercased email hashed, as in the shared vectors', () => {
    for (const { email, acct } of vectors.acct) assert.equal(bookingAcct(email), acct);
  });

  test('handles and slugs follow the shared vectors', () => {
    for (const h of vectors.handles.valid) assert.equal(rules.handleProblem(h), null, h);
    for (const h of vectors.handles.invalid) assert.equal(rules.handleProblem(h), 'invalid', h);
    for (const h of vectors.handles.reserved) assert.equal(rules.handleProblem(h), 'reserved', h);
    for (const s of vectors.slugs.valid) assert.equal(rules.slugProblem(s), null, s);
    for (const s of vectors.slugs.invalid) assert.equal(rules.slugProblem(s), 'invalid', s);
    for (const s of vectors.slugs.reserved) assert.equal(rules.slugProblem(s), 'reserved', s);
  });

  test('published busy time covers only the open windows and their buffers, in whole quarter hours', () => {
    const day = Date.UTC(2026, 10, 2, 0, 0);
    const at = (h, m = 0) => day + h * 3600000 + m * 60000;
    const windows = [[at(9), at(12)], [at(14), at(17)]];
    const busy = [[at(7), at(8)], [at(9, 10), at(9, 20)], [at(12, 5), at(12, 20)], [at(13, 50), at(14, 7)], [at(20), at(21)]];
    // A 30-minute buffer: busy time up to 12:30 and from 13:30 still matters.
    assert.deepEqual(rules.publishedBusy(busy, windows, 30 * 60000), [[at(9), at(9, 30)], [at(12), at(12, 30)], [at(13, 45), at(14, 15)]]);
    assert.deepEqual(rules.publishedBusy(busy, windows, 0), [[at(9), at(9, 30)], [at(14), at(14, 15)]]);
    // Too many intervals are joined, never dropped.
    const many = Array.from({ length: 6000 }, (_, i) => [day + i * 2 * Q, day + i * 2 * Q + Q]);
    const out = rules.publishedBusy(many, [[day, day + 6000 * 2 * Q]], 0);
    assert.ok(out.length <= 5000);
    for (const [s, e] of many) assert.ok(out.some(([a, b]) => a <= s && b >= e));
  });
});

describe("Video sign-in", () => {
  const { secrets } = require('./fixtures/account-client');
  const fs = require('fs');
  const path = require('path');
  const { tempDir } = require('./tmp');
  const http = require('http');
  const crypto = require('crypto');

  const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  async function videoServer() {
    const s = {
      requests: [],
      codes: new Map(),
      access: new Map(),
      refresh: new Map(),
      meetings: new Map(),
      fail: null,
      expiresIn: 3600,
      browser: 'allow',
      pages: [],
      n: 0
    };
    const issue = (service) => {
      s.n += 1;
      const access = `${service}-access-${s.n}`;
      const refresh = `${service}-refresh-${s.n}`;
      s.access.set(access, service);
      s.refresh.set(refresh, service);
      return { access_token: access, refresh_token: refresh, expires_in: s.expiresIn, token_type: 'bearer' };
    };

    function token(service, r) {
      const f = r.form;
      if (f.grant_type === 'authorization_code') {
        const code = s.codes.get(f.code);
        if (!code || code.service !== service || code.redirect !== f.redirect_uri) return [400, { error: 'invalid_grant' }];
        const challenge = b64url(crypto.createHash('sha256').update(String(f.code_verifier)).digest());
        if (challenge !== code.challenge) return [400, { error: 'invalid_grant', error_description: 'PKCE verification failed' }];
        s.codes.delete(f.code);
        return [200, issue(service)];
      }
      if (f.grant_type === 'refresh_token') {
        if (s.refresh.get(f.refresh_token) !== service) return service === 'zoom' ? [401, { reason: 'Invalid Token!', error: 'invalid_request' }] : [400, { error: 'invalid_grant', error_description: 'AADSTS70000: The refresh token was revoked.' }];
        s.refresh.delete(f.refresh_token);
        return [200, issue(service)];
      }
      return [400, { error: 'unsupported_grant_type' }];
    }

    function authed(service, r) {
      const m = /^Bearer (.+)$/.exec(r.headers.authorization || '');
      return Boolean(m && s.access.get(m[1]) === service);
    }

    function zoom(r, path) {
      if (path === '/zoom/oauth/token' && r.method === 'POST') return token('zoom', r);
      if (!authed('zoom', r)) return [401, { code: 124, message: 'Invalid access token.' }];
      if (path === '/zoom/v2/users/me') return [200, { email: 'Host@Example.com', first_name: 'Bart', last_name: 'Host', display_name: 'Bart Host' }];
      if (path === '/zoom/v2/users/me/meetings' && r.method === 'POST') {
        s.n += 1;
        const id = 81000000000 + s.n;
        s.meetings.set(String(id), { service: 'zoom', ...r.json });
        return [201, { id, join_url: `https://us05web.zoom.us/j/${id}?pwd=abc${s.n}`, password: 'abc' }];
      }
      const m = /^\/zoom\/v2\/meetings\/([^/]+)$/.exec(path);
      if (m) {
        if (!s.meetings.has(m[1])) return [404, { code: 3001, message: 'Meeting does not exist: ' + m[1] }];
        if (r.method === 'PATCH') {
          Object.assign(s.meetings.get(m[1]), r.json);
          return [204, null];
        }
        if (r.method === 'DELETE') {
          s.meetings.delete(m[1]);
          return [204, null];
        }
      }
      return [404, { code: 404, message: 'No such route' }];
    }

    function teams(r, path) {
      if (/^\/ms\/[^/]+\/oauth2\/v2\.0\/token$/.test(path) && r.method === 'POST') return token('teams', r);
      if (!authed('teams', r)) return [401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token has expired or is not yet valid.' } }];
      if (path === '/graph/me') return [200, { displayName: 'Bart Host', mail: null, userPrincipalName: 'bart@contoso.example' }];
      if (path === '/graph/me/onlineMeetings' && r.method === 'POST') {
        s.n += 1;
        const id = `MSo1N2Y5ZGFjYy0${s.n}`;
        s.meetings.set(id, { service: 'teams', ...r.json });
        return [201, { id, joinWebUrl: `https://teams.microsoft.com/l/meetup-join/19%3ameeting_${s.n}%40thread.v2/0`, subject: r.json.subject }];
      }
      const m = /^\/graph\/me\/onlineMeetings\/([^/]+)$/.exec(path);
      if (m) {
        const id = decodeURIComponent(m[1]);
        if (!s.meetings.has(id)) return [404, { error: { code: 'NotFound', message: 'The meeting was not found.' } }];
        if (r.method === 'PATCH') {
          Object.assign(s.meetings.get(id), r.json);
          return [200, { id }];
        }
        if (r.method === 'DELETE') {
          s.meetings.delete(id);
          return [204, null];
        }
      }
      return [404, { error: { code: 'NotFound', message: 'No such route' } }];
    }

    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const url = new URL(req.url, 'http://x');
        const r = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, raw, form: {}, json: null };
        if (/x-www-form-urlencoded/.test(req.headers['content-type'] || '')) r.form = Object.fromEntries(new URLSearchParams(raw));
        if (/json/.test(req.headers['content-type'] || '') && raw) r.json = JSON.parse(raw);
        s.requests.push(r);
        Promise.resolve(s.hold && s.hold(r)).then(() => {
          const answer = (s.fail && s.fail(r)) || (r.path.startsWith('/zoom/') ? zoom(r, r.path) : teams(r, r.path));
          const [status, body] = answer;
          if (status === 204 || body === null) res.writeHead(status).end();
          else res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        });
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    s.url = base;
    s.zoomEndpoints = { auth: `${base}/zoom/oauth/authorize`, token: `${base}/zoom/oauth/token`, api: `${base}/zoom/v2` };
    s.teamsEndpoints = { login: `${base}/ms`, api: `${base}/graph` };

    s.openBrowser = (address) => {
      const u = new URL(address);
      const service = u.pathname.startsWith('/zoom/') ? 'zoom' : 'teams';
      s.opened = u;
      const back = new URL(u.searchParams.get('redirect_uri'));
      if (s.browser === 'deny') back.searchParams.set('error', 'access_denied');
      else if (s.browser === 'wait') return;
      else {
        const code = `code-${++s.n}`;
        s.codes.set(code, { service, challenge: u.searchParams.get('code_challenge'), redirect: u.searchParams.get('redirect_uri') });
        back.searchParams.set('code', code);
      }
      back.searchParams.set('state', s.browser === 'wrong-state' ? 'not-the-state' : u.searchParams.get('state'));
      setImmediate(() =>
        fetch(back)
          .then((res) => res.text())
          .then((html) => s.pages.push(html))
          .then(() => {
            if (s.browser === 'wrong-state') {
              s.browser = 'allow';
              s.openBrowser(address);
            }
          })
          .catch(() => {})
      );
    };
    s.close = () => new Promise((resolve) => server.close(resolve));
    return s;
  }
  const { VideoServices } = require('../src/main/video');
  const { jitsi } = require('../src/main/video/jitsi');
  const { zoom } = require('../src/main/video/zoom');
  const { teams } = require('../src/main/video/teams');

  const MEETING = { title: '30 minute meeting: Bart and Jane Doe', start: Date.UTC(2026, 10, 3, 9), end: Date.UTC(2026, 10, 3, 9, 30), timeZone: 'Europe/Amsterdam' };

  async function fake(t) {
    const s = await videoServer();
    t.after(() => s.close());
    return s;
  }

  function services(s, { env = {}, dir = tempDir('rukoo-video-'), now } = {}) {
    const v = new VideoServices({
      dataDir: path.join(dir, 'data'),
      configDir: dir,
      secrets,
      env,
      now,
      openBrowser: s ? s.openBrowser : () => {},
      adapters: [jitsi(), zoom({ endpoints: s ? s.zoomEndpoints : {} }), teams({ endpoints: s ? s.teamsEndpoints : {} })]
    }).init();
    return { v, dir };
  }

  const byId = (state, id) => state.services.find((x) => x.id === id);

  test('Zoom signs in with PKCE on a 127.0.0.1 loopback, keeps the refresh token encrypted, and makes, moves and deletes meetings', async (t) => {
    const s = await fake(t);
    const { v } = services(s, { env: { SEM_ZOOM_CLIENT_ID: 'zoom-client', SEM_ZOOM_CLIENT_SECRET: 'zoom-secret' } });
    const seen = [];
    v.on('changed', (st) => seen.push(st.pending));
    await v.connect('zoom');

    // The sign-in page: Rukoo's client, S256, and a redirect Zoom matches without the port.
    const q = s.opened.searchParams;
    assert.equal(s.opened.pathname, '/zoom/oauth/authorize');
    assert.equal(q.get('client_id'), 'zoom-client');
    assert.equal(q.get('response_type'), 'code');
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert.match(q.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    assert.equal(q.get('scope'), null, "Zoom's scopes come from the app's settings");
    assert.ok(seen.includes('zoom'), 'Settings saw the sign-in open');
    assert.match(s.pages[0], /You are signed in/);
    // A confidential client's secret goes as Basic authentication, with the verifier in the form.
    const exchange = s.requests.find((r) => r.form.grant_type === 'authorization_code');
    assert.equal(exchange.headers.authorization, `Basic ${Buffer.from('zoom-client:zoom-secret').toString('base64')}`);
    assert.equal(exchange.form.client_secret, undefined);
    assert.ok(exchange.form.code_verifier.length >= 43);

    const state = v.state();
    assert.equal(byId(state, 'zoom').status, 'connected');
    assert.deepEqual(byId(state, 'zoom').account, { email: 'host@example.com', name: 'Bart Host' });
    assert.equal(state.pending, null);
    const stored = fs.readFileSync(v.path, 'utf8');
    assert.ok(!stored.includes('zoom-refresh-'), 'the refresh token is stored encrypted');
    assert.equal(secrets.decrypt(JSON.parse(stored).accounts.zoom.secret), [...s.refresh.keys()][0]);

    const made = await v.create('zoom', MEETING);
    assert.equal(made.service, 'zoom');
    assert.match(made.url, /^https:\/\/us05web\.zoom\.us\/j\/\d+\?pwd=/);
    assert.deepEqual(s.meetings.get(made.id), { service: 'zoom', topic: MEETING.title, type: 2, start_time: '2026-11-03T09:00:00Z', duration: 30, timezone: 'Europe/Amsterdam' });

    await v.update(made, { ...MEETING, start: MEETING.start + 3600000, end: MEETING.end + 3600000 + 1800000 });
    assert.equal(s.meetings.get(made.id).start_time, '2026-11-03T10:00:00Z');
    assert.equal(s.meetings.get(made.id).duration, 60);
    await v.remove(made);
    assert.equal(s.meetings.has(made.id), false);
    // Gone already: deleting it again is done.
    await v.remove(made);
    // Moving one that was deleted in Zoom says so.
    await assert.rejects(v.update(made, MEETING), (err) => err.code === 'not_found' && /no longer has this meeting/.test(err.message));
  });
});

test('a guest booking survives polling twice and cancelling its event removes the public slot reservation', async t => {
  const { startRealServer, skipWithoutServer } = require('./fixtures/real-server');
  if (skipWithoutServer(t)) return;
  const { accountDevice, PASSWORD } = require('./fixtures/account-client');
  const { tempDir } = require('./tmp');
  const { Engine } = require('../src/main/engine');
  const { Calendars, calendarKey } = require('../src/main/calendar');
  const { Booking } = require('../src/main/booking');
  const server = await startRealServer({ vars: { SIGNUPS: 'open' } });
  t.after(() => server.close());
  const dataDir = tempDir('rukoo-booking-');
  const engine = new Engine({ dataDir }).init();
  t.after(() => engine.close());
  const demo = await engine.addAccount({ type: 'demo' });
  const calendars = new Calendars({ engine });
  t.after(() => calendars.flush());
  const account = accountDevice(t, server.url, 'Booking computer');
  await account.signUp({ email: 'host@example.com', password: PASSWORD });
  const booking = new Booking({ account, engine, calendars, dataDir, timing: { auto: false } }).init();
  t.after(() => booking.close());
  const state = await booking.enable({ name: 'Demo Host', handle: 'demo-host', timeZone: 'Europe/Amsterdam', destination: calendarKey(demo.id, 'personal') });
  assert.equal(state.status, 'on');
  const slots = await server.call('GET', '/meet/demo-host/api/slots?type=30min');
  assert.equal(slots.status, 200, JSON.stringify(slots.body));
  const start = slots.body.slots[0].start;
  const reserved = await server.call('POST', '/meet/demo-host/api/bookings', {
    body: { type: '30min', start, name: 'Guest', email: 'visitor@example.com', consent: true }
  });
  assert.equal(reserved.status, 201, JSON.stringify(reserved.body));
  await booking.sync();
  const id = reserved.body.booking.id;
  if (reserved.body.booking.status === 'pending') await booking.action(id, 'accept');
  const item = booking.state().bookings.find(row => row.id === id);
  assert.ok(item?.eventId, 'the booking reached the calendar');
  await booking.sync();
  assert.equal(booking.state().bookings.filter(row => row.id === id).length, 1);
  await calendars.remove(item.eventId);
  await booking.reconcile();
  const owner = await account.bookingCall('GET', '/v1/booking/bookings?since=0');
  assert.equal(owner.bookings.find(row => row.id === id).status, 'cancelled');
});
