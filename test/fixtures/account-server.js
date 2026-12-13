'use strict';

// Inspectable transport for the desktop and browser account clients. Booking and
// sign-up codes exercise the real Worker and its local mail sink.
const http = require('node:http');
const crypto = require('node:crypto');
const hash = value => crypto.createHash('sha256').update(Buffer.from(value, 'base64url')).digest('base64url');
const token = () => crypto.randomBytes(32).toString('base64url');
const kdf = { alg: 'argon2id', m: 65536, t: 3, p: 1 };

async function startAccountServer({ signups = 'open', invites = [], limit = 1000 } = {}) {
  const accounts = new Map(), sessions = new Map(), calls = [];
  const control = { accounts, sessions, calls, fail: null };
  const info = () => ({
    protocol: 1, version: '1.0.0-test', signups, features: [],
    operator: { name: 'Test operator', url: 'https://example.test', contact: 'ops@example.test', privacy: 'https://example.test/privacy' },
    hosting: { provider: 'Local', company: 'Test', country: 'NL', jurisdiction: 'eu' },
    limits: { records: 250000, bytes: 104857600, recordBytes: 16384, batch: 500 }
  });
  const accountView = (acc, current) => ({
    email: acc.email,
    createdAt: acc.createdAt,
    kdf: acc.kdf,
    usage: { records: [...acc.records.values()].filter((r) => r.data).length, bytes: [...acc.records.values()].reduce((n, r) => n + (r.data ? Buffer.from(r.data, 'base64url').length : 0), 0) },
    limits: info().limits,
    devices: [...sessions.entries()]
      .filter(([, s]) => s.email === acc.email)
      .map(([tok, s]) => ({ id: s.id, name: s.name, platform: s.platform, createdAt: s.createdAt, lastSeenAt: s.createdAt, current: tok === current }))
  });
  const newSession = (acc, device) => {
    const tok = token();
    sessions.set(tok, { email: acc.email, id: crypto.randomBytes(8).toString('hex'), name: device.name, platform: device.platform, createdAt: Date.now() });
    return tok;
  };
  const endSessions = (email, keep) => {
    for (const [tok, s] of sessions) if (s.email === email && tok !== keep) sessions.delete(tok);
  };

  const wrongPassword = (acc, session, authKey) => acc.auth === hash(authKey) ? null : [403, { error: 'wrong_password' }];
  const unauthorized = [401, { error: 'unauthorized' }];
  const routes = {
    'GET /v1/info': () => [200, info()],
    'POST /v1/signup': ({ body }) => {
      if (signups === 'invite' && !invites.includes(body.invite)) return [403, { error: 'invite_required' }];
      if (accounts.has(body.email)) return [409, { error: 'exists' }];
      const acc = { email: body.email, createdAt: Date.now(), records: new Map(), seq: 0,
        kdf: body.kdf, salt: body.salt, auth: hash(body.authKey), wrappedKey: body.wrappedKey,
        recovery: hash(body.recoveryAuth), recoveryWrappedKey: body.recoveryWrappedKey };
      accounts.set(acc.email, acc);
      const tok = newSession(acc, body.device);
      return [201, { token: tok, account: accountView(acc, tok) }];
    },
    'POST /v1/prelogin': ({ body }) => {
      const account = accounts.get(body.email);
      const salt = account?.salt || crypto.createHash('sha256').update(body.email).digest().subarray(0, 16).toString('base64url');
      return [200, { kdf: account?.kdf || kdf, salt }];
    },
    'POST /v1/login': ({ body }) => {
      const acc = accounts.get(body.email);
      if (!acc || acc.auth !== hash(body.authKey)) return unauthorized;
      const tok = newSession(acc, body.device);
      return [200, { token: tok, wrappedKey: acc.wrappedKey, account: accountView(acc, tok) }];
    },
    'POST /v1/recover/start': ({ body }) => {
      const acc = accounts.get(body.email);
      if (!acc || acc.recovery !== hash(body.recoveryAuth)) return unauthorized;
      return [200, { recoveryWrappedKey: acc.recoveryWrappedKey, kdf: acc.kdf }];
    },
    'POST /v1/recover/finish': ({ body }) => {
      const acc = accounts.get(body.email);
      if (!acc || acc.recovery !== hash(body.recoveryAuth)) return unauthorized;
      Object.assign(acc, { kdf: body.kdf, salt: body.salt, auth: hash(body.authKey), wrappedKey: body.wrappedKey });
      endSessions(acc.email, null);
      const tok = newSession(acc, body.device);
      return [200, { token: tok, account: accountView(acc, tok) }];
    },
    'POST /v1/logout': ({ tok }) => { sessions.delete(tok); return [204]; },
    'GET /v1/account': ({ acc, tok }) => [200, accountView(acc, tok)],
    'POST /v1/password': ({ acc, tok, session, body }) => {
      const wrong = wrongPassword(acc, session, body.authKey);
      if (wrong) return wrong;
      Object.assign(acc, { kdf: body.kdf, salt: body.salt, auth: hash(body.newAuthKey), wrappedKey: body.wrappedKey });
      endSessions(acc.email, tok);
      return [204];
    },
    'POST /v1/password/check': ({ acc, session, body }) => wrongPassword(acc, session, body.authKey) || [204],
    'POST /v1/recovery': ({ acc, session, body }) => {
      const wrong = wrongPassword(acc, session, body.authKey);
      if (wrong) return wrong;
      Object.assign(acc, { recovery: hash(body.recoveryAuth), recoveryWrappedKey: body.recoveryWrappedKey });
      return [204];
    },
    'DELETE /v1/account': ({ acc, session, body }) => {
      const wrong = wrongPassword(acc, session, body.authKey);
      if (wrong) return wrong;
      accounts.delete(acc.email);
      endSessions(acc.email, null);
      return [204];
    },
    'GET /v1/records': ({ acc, url }) => {
      const since = Number(url.searchParams.get('since')) || 0;
      const max = Math.min(Number(url.searchParams.get('limit')) || limit, limit);
      const all = [...acc.records.entries()].map(([id, r]) => ({ id, seq: r.seq, data: r.data })).filter((r) => r.seq > since).sort((a, b) => a.seq - b.seq);
      return [200, { records: all.slice(0, max), seq: acc.seq, more: all.length > max }];
    },
    'POST /v1/records': ({ acc, body }) => {
      if (body.records.some((r) => r.data && Buffer.from(r.data, 'base64url').length > 16384)) return [413, { error: 'too_large' }];
      const results = body.records.map((r) => {
        const had = acc.records.get(r.id);
        if (r.ifAbsent && had && had.data) return { id: r.id, seq: had.seq, stored: false };
        acc.seq += 1;
        acc.records.set(r.id, { seq: acc.seq, data: r.data });
        return { id: r.id, seq: acc.seq, stored: true };
      });
      return [200, { results, seq: acc.seq }];
    }
  };


  const publicRoutes = new Set(['GET /v1/info', 'POST /v1/signup', 'POST /v1/prelogin', 'POST /v1/login', 'POST /v1/recover/start', 'POST /v1/recover/finish']);
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      const url = new URL(req.url, control.url);
      const route = req.method + ' ' + url.pathname;
      calls.push({ route, path: url.pathname + url.search, body });
      const tok = String(req.headers.authorization || '').replace(/^Bearer /, '');
      const session = sessions.get(tok);
      const acc = accounts.get(session?.email);
      const forced = control.fail?.({ route, body });
      const handler = routes[route];
      const result = forced || (!publicRoutes.has(route) && !acc ? unauthorized :
        handler ? handler({ body, url, tok, session, acc }) : [404, { error: 'not_found' }]);
      res.writeHead(result[0], { 'content-type': 'application/json' });
      res.end(JSON.stringify(result[1]));
    } catch (error) {
      res.writeHead(500);
      res.end(error.message);
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  control.url = 'http://127.0.0.1:' + server.address().port;
  control.close = () => new Promise(resolve => server.close(resolve));
  return control;
}

module.exports = { startAccountServer };
