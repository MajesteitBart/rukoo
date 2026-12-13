'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

describe("Encryption, recovery and synchronisation", () => {
  const { PASSWORD, secrets, accountDevice } = require('./fixtures/account-client');
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const crypto = require('crypto');
  const k = require('../src/main/account/crypto');
  const { AccountService } = require('../src/main/account');
  const { AccountError } = require('../src/main/account/client');
  const vectors = require('./fixtures/account-vectors.json');

  const { startAccountServer } = require('./fixtures/account-server');

  async function server(t, options) {
    const instance = await startAccountServer(options);
    t.after(() => instance.close());
    return instance;
  }

  // A device whose session ended on the server. A sync of its own may notice before the test asks (a change sets one
  // off two seconds later), so this checks where it ends up rather than which sync noticed.
  async function signedOut(device) {
    await device.sync().then(
      () => {},
      (err) => assert.equal(err.code, 'signed_out')
    );
    assert.equal(device.status().signedIn, false);
    assert.equal(device.status().error, 'signed_out');
  }

  function tmpDir(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rukoo-account-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  const device = (t, srv, name, dir) => accountDevice(t, srv.url, name, { dir });

  test('the keys match the shared vectors', async () => {
    const salt = k.unb64u(vectors.salt, 16);
    assert.equal(k.normalizeEmail(vectors.email), vectors.normalizedEmail);
    assert.equal(k.b64u(await k.masterKey(vectors.password, salt, vectors.kdf)), vectors.masterKey);
    const { authKey, wrapKey } = await k.passwordKeys(vectors.password, salt, vectors.kdf, vectors.server);
    assert.equal(k.b64u(authKey), vectors.authKey);
    assert.equal(k.b64u(wrapKey), vectors.wrapKey);
    assert.equal(crypto.createHash('sha256').update(authKey).digest('base64url'), vectors.authVerifier);
    const dataKey = k.unwrapDataKey(wrapKey, k.unb64u(vectors.wrappedKey));
    assert.equal(k.b64u(dataKey), vectors.dataKey);
    assert.equal(k.b64u(k.seal(wrapKey, dataKey, 'rukoo/v1/data-key', k.unb64u(vectors.wrapNonce))), vectors.wrappedKey);
    const recovery = k.unb64u(vectors.recoveryKeyBytes);
    assert.equal(k.formatRecoveryKey(recovery), vectors.recoveryKey);
    const { recoveryAuth, recoveryWrap } = k.recoveryKeys(recovery, vectors.server);
    assert.equal(k.b64u(recoveryAuth), vectors.recoveryAuth);
    assert.equal(k.b64u(recoveryWrap), vectors.recoveryWrap);
    const rk = k.recordKeys(dataKey);
    assert.equal(k.b64u(rk.recordKey), vectors.recordKey);
    assert.equal(k.b64u(rk.indexKey), vectors.indexKey);
    assert.equal(k.recordId(rk.indexKey, vectors.record.c, vectors.record.k), vectors.recordId);
    assert.deepEqual(k.openRecord(rk, vectors.recordId, vectors.recordData), vectors.record);
    assert.deepEqual(k.sealRecord(rk, vectors.record, k.unb64u(vectors.recordNonce)), { id: vectors.recordId, data: vectors.recordData });
    const changed = Buffer.from(vectors.recordData, 'base64url');
    changed[changed.length - 1] ^= 1;
    for (const [keys, id, data] of [
      [rk, vectors.recordId, changed.toString('base64url')],
      [rk, k.recordId(rk.indexKey, 'other', 'record'), vectors.recordData],
      [k.recordKeys(Buffer.alloc(32)), vectors.recordId, vectors.recordData]
    ]) assert.equal(k.openRecord(keys, id, data), null);
  });

  test('a sign-in proof made for one server address is no good at another', async (t) => {
    const srv = await server(t);
    const desk = device(t, srv, 'desk');
    const { recoveryKey } = await desk.signUp({ email: 'bound@example.com', password: PASSWORD });
    // The same server under another address, as a server that passes requests on would be.
    const other = srv.url.replace('127.0.0.1', 'localhost');
    const relayed = new AccountService({ dataDir: tmpDir(t), secrets, defaultServer: other, deviceName: 'relayed' }).init();
    t.after(() => relayed.close());
    await assert.rejects(relayed.signIn({ email: 'bound@example.com', password: PASSWORD }), { code: 'unauthorized' });
    await assert.rejects(relayed.recover({ email: 'bound@example.com', recoveryKey, password: 'some new password' }), { code: 'unauthorized' });
    const salt = crypto.randomBytes(16);
    const a = await k.passwordKeys(PASSWORD, salt, k.DEFAULT_KDF, 'https://one.example');
    const b = await k.passwordKeys(PASSWORD, salt, k.DEFAULT_KDF, 'https://two.example');
    assert.notDeepEqual(a.authKey, b.authKey);
    assert.deepEqual(a.wrapKey, b.wrapKey, 'the data key opens the same everywhere');
  });

  test('recovery keys read back however they were copied', () => {
    const bytes = crypto.randomBytes(20);
    const text = k.formatRecoveryKey(bytes);
    assert.match(text, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.deepEqual(k.parseRecoveryKey(text), bytes);
    assert.deepEqual(k.parseRecoveryKey(` ${text.toLowerCase().replace(/-/g, ' ')} `), bytes);
    assert.deepEqual(k.parseRecoveryKey('0O1I-L000-0000-0000-0000-0000-0000-0000'), k.parseRecoveryKey('0011-1000-0000-0000-0000-0000-0000-0000'));
    assert.equal(k.parseRecoveryKey('too short'), null);
    assert.equal(k.parseRecoveryKey(`${text}U`), null);
  });

  test('signing up sends no password and nothing readable, and gives a recovery key', async (t) => {
    const srv = await server(t);
    const desk = device(t, srv);
    desk.put('category', 'needs-you', { name: 'Needs you' });
    const { recoveryKey } = await desk.signUp({ email: ' Bart@Example.com ', password: PASSWORD });
    assert.ok(k.parseRecoveryKey(recoveryKey));
    assert.equal(desk.status().email, 'bart@example.com');
    await desk.sync();
    const sent = JSON.stringify(srv.calls);
    assert.ok(!sent.includes(PASSWORD), 'the password never leaves the device');
    assert.ok(!sent.includes('Needs you') && !sent.includes('needs-you'), 'records go up sealed');
    const stored = srv.accounts.get('bart@example.com');
    assert.equal(stored.records.size, 1);
    assert.equal(desk.status().pending, 0);
  });

  test('a second device signs in, gets the records and sends its own', async (t) => {
    const srv = await server(t);
    const desk = device(t, srv, 'desk');
    await desk.signUp({ email: 'b@example.com', password: PASSWORD });
    desk.put('category', 'money', { name: 'Money' });
    desk.put('sender', 'bank@example.com', { category: 'money' });
    await desk.sync();

    const laptop = device(t, srv, 'laptop');
    laptop.put('sender', 'shop@example.com', { category: 'promotions' });
    await laptop.signIn({ email: 'B@example.com', password: PASSWORD });
    await laptop.sync();
    assert.deepEqual(laptop.get('category', 'money'), { name: 'Money' });
    assert.deepEqual(laptop.get('sender', 'bank@example.com'), { category: 'money' });

    await desk.sync();
    assert.deepEqual(desk.get('sender', 'shop@example.com'), { category: 'promotions' }, "the laptop's own record went up");
    const details = await desk.details();
    assert.deepEqual(details.devices.map((d) => d.name).sort(), ['desk', 'laptop']);
  });

  test('the recovery key sets a new password and keeps the data', async (t) => {
    const srv = await server(t);
    const desk = device(t, srv, 'desk');
    const { recoveryKey } = await desk.signUp({ email: 'j@example.com', password: PASSWORD });
    desk.put('sender', 'boss@example.com', { category: 'needs-you' });
    await desk.sync();

    const phone = device(t, srv, 'phone');
    await assert.rejects(phone.recover({ email: 'j@example.com', recoveryKey: 'nope', password: 'brand new password' }), { code: 'recovery_key' });
    await assert.rejects(
      phone.recover({ email: 'j@example.com', recoveryKey: k.formatRecoveryKey(crypto.randomBytes(20)), password: 'brand new password' }),
      { code: 'unauthorized' }
    );
    await phone.recover({ email: 'j@example.com', recoveryKey: recoveryKey.toLowerCase(), password: 'brand new password' });
    await phone.sync();
    assert.deepEqual(phone.get('sender', 'boss@example.com'), { category: 'needs-you' });
    await signedOut(desk);

    const { recoveryKey: next } = await phone.newRecoveryKey('brand new password');
    assert.notEqual(next, recoveryKey);
    await phone.signOut();
    await assert.rejects(phone.recover({ email: 'j@example.com', recoveryKey, password: 'yet another password' }), { code: 'unauthorized' });
  });

  test('the cursor on disk never runs ahead of the records on disk', async (t) => {
    const srv = await server(t, { limit: 2 });
    const desk = device(t, srv, 'desk');
    await desk.signUp({ email: 'disk@example.com', password: PASSWORD });
    const dir = tmpDir(t);
    const laptop = device(t, srv, 'laptop', dir);
    await laptop.signIn({ email: 'disk@example.com', password: PASSWORD });
    await laptop.sync();
    for (let i = 1; i <= 5; i++) desk.put('category', `c${i}`, { name: `C${i}` });
    await desk.sync();

    // The second page never comes: the app quits while it waits.
    const http = laptop.http;
    let pages = 0;
    let second;
    const waiting = new Promise((r) => (second = r));
    laptop.http = (server, method, route, opts) => {
      if (method === 'GET' && route.startsWith('/v1/records') && ++pages === 2) {
        second();
        return new Promise(() => {});
      }
      return http(server, method, route, opts);
    };
    laptop.sync().catch(() => {});
    await waiting;
    // The first page is taken; something saves the account meanwhile (the account page asks who runs the server).
    await laptop.serverInfo();
    // The app starts again, offline, so what it shows is what was on disk.
    const fresh = new AccountService({ dataDir: dir, secrets, defaultServer: srv.url, deviceName: 'fresh', platform: 'linux' });
    fresh.http = () => Promise.reject(new AccountError('network'));
    fresh.init();
    t.after(() => fresh.close());
    assert.ok(fresh.state.cursor > 0, 'the cursor moved');
    assert.equal(fresh.list('category').length, 2, 'the records it moved past are on disk too');
  });
});
