import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { argon2id } = require('hash-wasm');
const k = require('../../src/web/account/crypto.js');
const { serverUrl } = require('../../src/web/account/client.js');
const { handle } = require('../../src/web/account/argon2-worker.js');
const vectors = JSON.parse(await readFile(new URL('../../test/fixtures/account-vectors.json', import.meta.url), 'utf8'));
const subtle = globalThis.crypto.subtle;
const keys = k.createKeys({ argon2id, subtle });
const PASSWORD = 'a long enough password';
const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const sha256 = async (bytes) => new Uint8Array(await subtle.digest('SHA-256', bytes));
const tagOf = async (token) => k.b64u(await sha256(new TextEncoder().encode(token))).slice(0, 22);

test('the keys match the shared vectors in Web Crypto, hash-wasm and the Argon2 worker', async () => {
  const salt = k.unb64u(vectors.salt, 16);
  assert.equal(k.normalizeEmail(vectors.email), vectors.normalizedEmail);
  assert.equal(k.b64u(await keys.masterKey(vectors.password, salt, vectors.kdf)), vectors.masterKey);
  const { authKey, wrapKey } = await keys.passwordKeys(vectors.password, salt, vectors.kdf, vectors.server);
  assert.equal(k.b64u(authKey), vectors.authKey);
  assert.equal(k.b64u(wrapKey), vectors.wrapKey);
  assert.equal(k.b64u(await sha256(authKey)), vectors.authVerifier);
  const dataKey = await keys.unwrapDataKey(wrapKey, k.unb64u(vectors.wrappedKey));
  assert.equal(k.b64u(dataKey), vectors.dataKey);
  const rewrapped = await keys.seal(wrapKey, dataKey, 'rukoo/v1/data-key', k.unb64u(vectors.wrapNonce));
  assert.equal(k.b64u(rewrapped), vectors.wrappedKey);
  const recovery = k.unb64u(vectors.recoveryKeyBytes, 20);
  assert.equal(k.formatRecoveryKey(recovery), vectors.recoveryKey);
  assert.deepEqual(k.parseRecoveryKey(vectors.recoveryKey), recovery);
  const { recoveryAuth, recoveryWrap } = await keys.recoveryKeys(recovery, vectors.server);
  assert.equal(k.b64u(recoveryAuth), vectors.recoveryAuth);
  assert.equal(k.b64u(recoveryWrap), vectors.recoveryWrap);
  const rk = await keys.recordKeys(dataKey);
  assert.equal(k.b64u(rk.recordKey), vectors.recordKey);
  assert.equal(k.b64u(rk.indexKey), vectors.indexKey);
  assert.equal(await keys.recordId(rk.indexKey, vectors.record.c, vectors.record.k), vectors.recordId);
  assert.deepEqual(await keys.openRecord(rk, vectors.recordId, vectors.recordData), vectors.record);
  const sealed = await keys.sealRecord(rk, vectors.record, k.unb64u(vectors.recordNonce));
  assert.deepEqual(sealed, { id: vectors.recordId, data: vectors.recordData });
  assert.equal(await keys.sessionTag('a.token'), await tagOf('a.token'));
  // The page's Argon2 worker hashes as hash-wasm does, and refuses what a sign-in could not ask for.
  const nfc = vectors.password.normalize('NFC');
  const options = { password: nfc, salt, parallelism: 1, iterations: 3, memorySize: 65536, hashLength: 32 };
  const reply = await handle({ id: 7, options }, argon2id);
  assert.deepEqual([reply.id, k.b64u(reply.hash)], [7, vectors.masterKey]);
  for (const [over, error] of [[{ iterations: 1 }, 'kdf'], [{ salt: random(8) }, 'argon2']]) {
    assert.deepEqual(await handle({ id: 8, options: { ...options, ...over } }, argon2id), { id: 8, error });
  }
});

test('weak settings, odd input and other places are refused: KDF, recovery keys, servers and records', async () => {
  for (const kdf of [{ m: 1024 }, { t: 1 }, { alg: 'scrypt' }, { p: 0 }, { m: 1048577 }, { t: 11 }, { m: 65536.5 }]) {
    assert.throws(() => k.checkKdf({ ...k.DEFAULT_KDF, ...kdf }), /kdf/, JSON.stringify(kdf));
  }
  assert.deepEqual(k.checkKdf({ ...k.DEFAULT_KDF, extra: true }), k.DEFAULT_KDF);
  const bytes = random(20);
  const text = k.formatRecoveryKey(bytes);
  assert.deepEqual(k.parseRecoveryKey(` ${text.toLowerCase().replace(/-/g, ' ')} `), bytes);
  const zeros = '-0000'.repeat(6);
  assert.deepEqual(k.parseRecoveryKey(`0O1I-L000${zeros}`), k.parseRecoveryKey(`0011-1000${zeros}`));
  for (const bad of ['too short', `${text}U`, 'U'.repeat(32), null]) assert.equal(k.parseRecoveryKey(bad), null, bad);
  for (const bad of ['ab+/', 'abcd=', 'abcde', 42]) assert.throws(() => k.unb64u(bad), /invalid base64url/);
  const servers = { 'https://Rukoo.IO/': 'https://rukoo.io', 'http://localhost:8787/': 'http://localhost:8787' };
  for (const bad of ['http://a.example', 'https://user:pw@example.com', 'https://example.com/?a=1', 'ftp://a.example']) {
    servers[bad] = null;
  }
  for (const [input, expected] of Object.entries(servers)) assert.equal(serverUrl(input), expected, input);
  // The sign-in proof is bound to the server address; the data key opens the same everywhere.
  const salt = random(16);
  const proof = (server) => keys.passwordKeys(PASSWORD, salt, k.DEFAULT_KDF, server);
  const [a, b] = await Promise.all([proof('https://a.example'), proof('https://b.example')]);
  assert.notDeepEqual(a.authKey, b.authKey);
  assert.deepEqual(a.wrapKey, b.wrapKey);
  // A sealed record refuses another id (the server swapped two), a changed tag and another account's keys.
  const rk = await keys.recordKeys(random(32));
  const { id, data } = await keys.sealRecord(rk, { c: 'sender', k: 'a@b.c', v: { category: 'x' }, t: 1 });
  const other = await keys.sealRecord(rk, { c: 'sender', k: 'd@e.f', v: null, t: 1 });
  const flipped = k.unb64u(data);
  flipped[flipped.length - 1] ^= 1;
  const stranger = await keys.recordKeys(random(32));
  for (const [ring, rid, sealedData] of [[rk, other.id, data], [rk, id, k.b64u(flipped)], [stranger, id, data]]) {
    assert.equal(await keys.openRecord(ring, rid, sealedData), null);
  }
  assert.equal((await keys.openRecord(rk, id, data)).k, 'a@b.c');
});
