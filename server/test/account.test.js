import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { registryObject } from '../src/config.js';
import { hmac, sha256, toBase64url, utf8 } from '../src/bytes.js';
import { FakeResend, installFakeResend, MAIL_VARS } from './fixtures/fake-resend.js';
import { accountStub, call, credentials, DAY, device, INVITE, key, login, MINUTE, newEmail, pull, push, randomIp, sealed, signup } from './helpers.js';

const register = (person, extra, vars) => call('POST', '/v1/signup', { body: { ...person, device: device(), ...extra }, vars });
const me = token => call('GET', '/v1/account', { token });
const check = (token, authKey) => call('POST', '/v1/password/check', { token, body: { authKey } });
const later = ms => vi.setSystemTime(Date.now() + ms);
afterEach(() => vi.useRealTimers());

it.each([
  ['open', undefined, 201], ['invite', undefined, 403], ['invite', 'incorrect', 403],
  ['invite', INVITE, 201], ['closed', INVITE, 403]
])('signup mode %s with invite %s returns %i', async (mode, invite, status) => {
  expect((await register(credentials(), { invite }, { SIGNUPS: mode })).status).toBe(status);
});

it('returns a failed registration’s invite use and admits only one claimant for the last use', async () => {
  const owner = await signup();
  const vars = { INVITE_CODES: crypto.randomUUID(), INVITE_USES: '1' };
  const claim = email => register(credentials(email), { invite: vars.INVITE_CODES }, vars);
  expect((await claim(` ${owner.email.toUpperCase()} `)).status).toBe(409);
  const claims = await Promise.all([claim(newEmail()), claim(newEmail())]);
  expect(claims.map(r => r.status).sort()).toEqual([201, 403]);
  expect(claims.find(r => r.status === 403).body.error).toBe('invite_required');
});

it('normalizes sign-in, obscures unknown accounts, and rejects unauthenticated or revoked sessions', async () => {
  const p = await signup();
  const prelogin = email => call('POST', '/v1/prelogin', { body: { email } });
  expect((await prelogin(p.email.toUpperCase())).body).toEqual({ kdf: p.kdf, salt: p.salt });
  const unknown = newEmail(), fake = (await prelogin(unknown)).body;
  expect(fake).toEqual({ kdf: p.kdf, salt: expect.any(String) });
  expect((await prelogin(unknown.toUpperCase())).body).toEqual(fake);
  expect((await prelogin(newEmail())).body.salt).not.toBe(fake.salt);
  for (const email of [unknown, p.email]) {
    const wrong = await login({ email, authKey: key() });
    expect([wrong.status, wrong.body.error]).toEqual([401, 'unauthorized']);
  }
  const second = await login({ ...p, email: p.email.toUpperCase() }, 'Phone');
  expect(second.body.wrappedKey).toBe(p.wrappedKey);
  expect(second.body.account.devices.map(d => d.current).sort()).toEqual([false, true]);
  const hashes = await runInDurableObject(await accountStub(p.email), (_, state) =>
    state.storage.sql.exec('SELECT tokenHash FROM sessions').toArray().map(row => toBase64url(new Uint8Array(row.tokenHash)))
  );
  const expected = await Promise.all([p.token, second.body.token].map(async token => toBase64url(await sha256(utf8(token)))));
  expect(hashes.sort()).toEqual(expected.sort());
  for (const token of [null, key(), `${p.token.split('.')[0]}.${key()}`]) expect((await me(token)).status).toBe(401);
  expect((await call('POST', '/v1/logout', { token: second.body.token })).status).toBe(204);
  expect((await me(second.body.token)).status).toBe(401);
  expect((await me(p.token)).status).toBe(200);
});

it('password changes and recovery revoke old credentials and preserve encrypted records', async () => {
  const p = await signup(), phone = (await login(p)).body.token;
  const record = { id: key(), data: sealed(60) };
  expect((await push(p.token, [record])).status).toBe(200);
  const next = credentials(p.email);
  const password = authKey => call('POST', '/v1/password', {
    token: p.token, body: { authKey, newAuthKey: next.authKey, kdf: next.kdf, salt: next.salt, wrappedKey: next.wrappedKey }
  });
  expect((await password(key())).status).toBe(403);
  expect((await password(p.authKey)).status).toBe(204);
  expect((await me(phone)).status).toBe(401);
  expect((await login(p)).status).toBe(401);
  expect((await login(next)).body.wrappedKey).toBe(next.wrappedKey);
  const start = await call('POST', '/v1/recover/start', { body: { email: p.email, recoveryAuth: p.recoveryAuth } });
  expect(start.body.recoveryWrappedKey).toBe(p.recoveryWrappedKey);
  const recover = recoveryAuth => call('POST', '/v1/recover/finish', { body: { ...p, recoveryAuth, device: device() } });
  expect((await recover(key())).status).toBe(401);
  const recovered = await recover(p.recoveryAuth);
  expect(recovered.status).toBe(200);
  const token = recovered.body.token;
  expect((await me(p.token)).status).toBe(401);
  expect((await pull(token)).body.records).toEqual([{ ...record, seq: 1 }]);
  for (const [authKey, status] of [[key(), 403], [p.authKey, 204]]) {
    expect((await call('DELETE', '/v1/account', { token, body: { authKey } })).status).toBe(status);
  }
  expect((await me(token)).status).toBe(401);
});

describe('email codes', () => {
  const verified = { ...MAIL_VARS, SIGNUPS: 'verified', DOMAIN_SIGNUPS_PER_DAY: '0' };
  function mailbox() {
    const mail = new FakeResend();
    const restore = installFakeResend(mail);
    return { mail, restore, async code(email, purpose = 'signup') {
      const res = await call('POST', '/v1/email-code', { body: { email, purpose }, vars: verified, wait: true });
      expect(res.status).toBe(202);
      expect(mail.code(email)).toMatch(/^\d{6}$/);
      return { digits: { challenge: res.body.challenge, code: mail.code(email) }, token: mail.token(email) };
    } };
  }

  it('retries delivery with one idempotency key and limits requests to aliases of the same mailbox', async () => {
    const inbox = mailbox();
    try {
      const local = crypto.randomUUID().replaceAll('-', '');
      const tagged = local + '+signup@gmail.com';
      inbox.mail.failOnce = true;
      const { token } = await inbox.code(tagged);
      expect(inbox.mail.keys).toEqual([expect.stringMatching(/^email-code\//), inbox.mail.keys[0]]);
      expect(inbox.mail.sent).toHaveLength(1);
      const alias = local.slice(0, 3) + '.' + local.slice(3) + '@googlemail.com';
      const limited = await call('POST', '/v1/email-code', { body: { email: alias, purpose: 'signup' }, vars: verified });
      expect([limited.status, limited.body.error]).toEqual([429, 'rate_limited']);
      expect((await register(credentials(alias), { emailCode: { token } }, verified)).body.error).toBe('code_expired');
      expect((await register(credentials(tagged), { emailCode: { token } }, verified)).status).toBe(201);
    } finally { inbox.restore(); }
  });

  it('binds a code to its address and purpose, limits wrong guesses and consumes both forms once', async () => {
    const mail = mailbox();
    try {
      const p = credentials();
      const claim = (who, emailCode) => register(who, { emailCode }, verified);
      expect((await claim(p)).body.error).toBe('code_required');
      const { digits, token } = await mail.code(p.email);
      expect((await claim(credentials(), { token })).body.error).toBe('code_expired');
      const wrong = { ...digits, code: digits.code === '000000' ? '111111' : '000000' };
      for (let attemptsLeft = 4; attemptsLeft >= 0; attemptsLeft--) {
        expect((await claim(p, wrong)).body).toMatchObject({ error: 'code_wrong', attemptsLeft });
      }
      expect((await claim(p, digits)).body.error).toBe('code_expired');
      expect((await claim(p, { token })).status).toBe(201);
      expect((await claim(p, { token })).body.error).toBe('code_expired');
      const unlock = await mail.code(p.email, 'unlock');
      expect((await claim(p, { token: unlock.token })).body.error).toBe('code_expired');
    } finally { mail.restore(); }
  });

  it('stores hashes, expires the short and long codes separately, and purges the expired challenge', async () => {
    const mail = mailbox();
    try {
      const p = credentials(), { digits, token } = await mail.code(p.email);
      const registry = registryObject(env);
      const address = toBase64url(await hmac(env.PEPPER, `email-code address\n${p.email}`));
      const rows = () => runInDurableObject(registry, (_, state) => state.storage.sql.exec('SELECT * FROM codes WHERE address=?', address).toArray());
      const stored = await rows();
      expect(stored).toHaveLength(1);
      for (const secret of [p.email, digits.challenge, token]) expect(JSON.stringify(stored)).not.toContain(secret);
      later(11 * MINUTE);
      expect((await register(p, { emailCode: digits }, verified)).body.error).toBe('code_expired');
      expect(await rows()).toHaveLength(1);
      later(DAY);
      expect((await register(p, { emailCode: { token } }, verified)).body.error).toBe('code_expired');
      await runDurableObjectAlarm(registry);
      expect(await rows()).toEqual([]);
    } finally { mail.restore(); }
  });

  it('locks sign-in after ten failures but accepts an unlock code once for its owner', async () => {
    const mail = mailbox();
    try {
      const p = await signup();
      later(0);
      for (let i = 1; i <= 10; i++) expect((await login({ ...p, authKey: key() })).status).toBe(i < 10 ? 401 : 429);
      const locked = await login(p);
      expect([locked.body.error, Number(locked.headers.get('retry-after'))]).toEqual(['locked', 900]);
      expect((await check(p.token, p.authKey)).status).toBe(204);
      const { digits } = await mail.code(p.email, 'unlock');
      const unlock = () => call('POST', '/v1/login', { body: { email: p.email, authKey: p.authKey, device: device(), emailCode: digits }, vars: verified });
      expect((await unlock()).body.wrappedKey).toBe(p.wrappedKey);
      expect((await unlock()).body.error).toBe('code_expired');
      expect((await login(p)).status).toBe(429);
      later(16 * MINUTE);
      expect((await login(p)).status).toBe(200);
    } finally { mail.restore(); }
  });
});

it('locks privileged operations per session and releases the lock after fifteen minutes', async () => {
  const p = await signup(), phone = (await login(p)).body.token;
  for (let i = 1; i <= 10; i++) expect((await check(p.token, key())).status).toBe(i < 10 ? 403 : 429);
  expect((await call('DELETE', '/v1/account', { token: p.token, body: { authKey: p.authKey } })).body.error).toBe('locked');
  expect((await me(p.token)).status).toBe(200);
  expect((await check(phone, p.authKey)).status).toBe(204);
  later(16 * MINUTE);
  expect((await check(p.token, p.authKey)).status).toBe(204);
});

it('syncs opaque records and tombstones in sequence and rolls back an invalid or over-quota batch', async () => {
  const p = await signup(), other = await signup(), a = { id: key(), data: sealed(60) }, b = { id: key(), data: sealed() };
  expect((await push(p.token, [a])).body.seq).toBe(1);
  expect((await push(p.token, [{ ...a, data: sealed(), ifAbsent: true }])).body.results).toEqual([{ id: a.id, seq: 1, stored: false }]);
  expect((await push(p.token, [b, { id: key(), data: 'plaintext' }])).status).toBe(400);
  expect((await push(p.token, [b], { MAX_RECORDS: 1 })).body.error).toBe('quota');
  expect((await pull(p.token)).body.records).toEqual([{ ...a, seq: 1 }]);
  expect((await push(p.token, [b, { id: a.id, data: null }])).body.seq).toBe(3);
  expect((await pull(p.token, '?since=1&limit=1')).body).toMatchObject({ records: [{ ...b, seq: 2 }], more: true });
  expect((await pull(p.token, '?since=2')).body.records).toEqual([{ id: a.id, data: null, seq: 3 }]);
  expect((await pull(other.token)).body.records).toEqual([]);
  const web = await call('POST', '/v1/login', { body: { email: p.email, authKey: p.authKey, device: device('Browser', 'web') } });
  expect(web.status).toBe(200);
  for (const res of [await pull(web.body.token), await push(web.body.token, [a]), await call('GET', '/v1/booking', { token: web.body.token })]) {
    expect([res.status, res.body.error]).toEqual([403, 'browser_session']);
  }
});

it('expires only unused accounts and returns their capacity exactly once', async () => {
  const vars = { EXPIRE_UNUSED_DAYS: '7' };
  const unused = await signup({ vars }), active = await signup({ vars });
  await push(active.token, [{ id: key(), data: sealed() }]);
  const object = await accountStub(unused.email);
  expect(await object.expireUnused(7)).toBe('waiting');
  const before = await registryObject(env).accounts();
  later(7 * DAY + MINUTE);
  expect(await object.expireUnused(7)).toBe('deleted');
  expect(await object.expireUnused(7)).toBe('none');
  expect((await me(unused.token)).status).toBe(401);
  expect(['kept', 'none']).toContain(await (await accountStub(active.email)).expireUnused(7));
  expect((await me(active.token)).status).toBe(200);
  expect(await registryObject(env).accounts()).toBe(before - 1);
});

it('rate-limits prelogin per address or IPv6 /64 and leaves other addresses available', async () => {
  const ask = ip => call('POST', '/v1/prelogin', { body: { email: 'user@example.test' }, ip });
  const ip = randomIp(), network = crypto.randomUUID().slice(0, 4);
  for (const address of [() => ip, i => `2001:db8:${network}:1::${(i+1).toString(16)}`]) {
    const responses = await Promise.all(Array.from({ length: 45 }, (_, i) => ask(address(i))));
    const limited = responses.find(r => r.status === 429);
    expect(limited?.body.error).toBe('rate_limited');
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(responses.every(r => r.status === 200 || r.status === 429)).toBe(true);
  }
  expect((await ask(randomIp())).status).toBe(200);
}, 30000);
