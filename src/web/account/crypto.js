'use strict';
// src/main/account/crypto.js on Web Crypto, with the same bytes out (test/fixtures/account-vectors.json), so everything
// that derives, seals or opens returns a promise. createKeys() takes the Argon2id function (hash-wasm's signature),
// crypto.subtle and the source of random bytes; encoding, the recovery key's text and the kdf check need none of these.
const { DEFAULT_KDF, KDF_MIN, KDF_MAX, VERSION, NONCE, TAG, normalizeEmail, checkKdf, deriveMaster,
  formatRecoveryKey: formatBytes, decodeRecoveryKey, DATA_KEY_AAD, recordAad } = require('../../main/account/key-format');
const formatRecoveryKey = (value) => formatBytes(bytesOf(value));
const parseRecoveryKey = (text) => decodeRecoveryKey(text, (bytes) => Uint8Array.from(bytes));
const utf8 = (text) => new TextEncoder().encode(text);
function bytesOf(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError('bytes');
}
function b64u(value) {
  const bytes = bytesOf(value); let text = '';
  for (let at = 0; at < bytes.length; at += 32768) text += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
// Strict: anything but base64url characters, or a length no encoder makes, is refused (desktop's Buffer would drop it).
function unb64u(text, bytes = null) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error('invalid base64url');
  const out = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  if (bytes !== null && out.length !== bytes) throw new Error('invalid length'); return out;
}
function defaultRandom(size) { return globalThis.crypto.getRandomValues(new Uint8Array(size)); }
function exactly32(key, message) { if (key.length !== 32) throw new Error(message); return key; }
function createKeys({ argon2id, subtle, randomBytes = defaultRandom } = {}) {
  if (typeof argon2id !== 'function') throw new TypeError('createKeys needs an argon2id function');
  if (!subtle || typeof subtle.importKey !== 'function') throw new TypeError('createKeys needs crypto.subtle');
  const masterKey = async (password, salt, kdf) => exactly32(bytesOf(await deriveMaster(argon2id, password, salt, kdf, bytesOf)), 'argon2');
  async function hkdf(ikm, info) {
    const key = await subtle.importKey('raw', bytesOf(ikm), 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(info) }, key, 256));
  }
  const sha256 = async (value) => new Uint8Array(await subtle.digest('SHA-256', typeof value === 'string' ? utf8(value) : bytesOf(value)));
  // authKey proves the password to one server (its canonical address is part of the key), so a server someone was
  // tricked into using can't pass the proof on. wrapKey opens the data key and stays here.
  async function passwordKeys(password, salt, kdf, server) {
    if (!server) throw new Error('server'); const master = await masterKey(password, salt, kdf);
    try { return { authKey: await hkdf(master, `rukoo/v1/auth\n${server}`), wrapKey: await hkdf(master, 'rukoo/v1/wrap') }; } finally { master.fill(0); }
  }
  async function seal(key, plaintext, aad, nonce = randomBytes(NONCE)) {
    const iv = bytesOf(nonce); if (iv.length !== NONCE) throw new Error('nonce');
    const k = await subtle.importKey('raw', bytesOf(key), 'AES-GCM', false, ['encrypt']);
    const body = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(aad), tagLength: TAG * 8 }, k, bytesOf(plaintext)));
    const out = new Uint8Array(1 + NONCE + body.length); out[0] = VERSION;
    out.set(iv, 1); out.set(body, 1 + NONCE);
    return out;
  }
  async function open(key, sealed, aad) {
    const buf = bytesOf(sealed); if (buf.length < 1 + NONCE + TAG || buf[0] !== VERSION) throw new Error('sealed');
    const k = await subtle.importKey('raw', bytesOf(key), 'AES-GCM', false, ['decrypt']);
    // Web Crypto says only OperationError for a tag that doesn't verify; desktop's open() throws there too.
    try {
      const params = { name: 'AES-GCM', iv: buf.subarray(1, 1 + NONCE), additionalData: utf8(aad), tagLength: TAG * 8 };
      return new Uint8Array(await subtle.decrypt(params, k, buf.subarray(1 + NONCE)));
    } catch (_) { throw new Error('sealed'); }
  }
  const wrapDataKey = (wrapKey, dataKey) => seal(wrapKey, dataKey, DATA_KEY_AAD);
  const unwrapDataKey = async (wrapKey, wrapped) => exactly32(await open(wrapKey, wrapped, DATA_KEY_AAD), 'sealed');
  // recoveryAuth is bound to the server like authKey; recoveryWrap opens the data key wherever the account lives.
  async function recoveryKeys(recoveryKey, server) {
    if (!server) throw new Error('server');
    return { recoveryAuth: await hkdf(recoveryKey, `rukoo/v1/recovery-auth\n${server}`), recoveryWrap: await hkdf(recoveryKey, 'rukoo/v1/recovery-wrap') };
  }
  // server/PROTOCOL.md's records: the page syncs none, but the port is whole and the shared vectors cover every key.
  const recordKeys = async (dataKey) => ({ recordKey: await hkdf(dataKey, 'rukoo/v1/records'), indexKey: await hkdf(dataKey, 'rukoo/v1/index') });
  async function recordId(indexKey, c, k) {
    const key = await subtle.importKey('raw', bytesOf(indexKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return b64u(new Uint8Array(await subtle.sign('HMAC', key, utf8(`${c}\n${k}`))));
  }
  async function sealRecord(keys, { c, k, v, t, d }, nonce) {
    const id = await recordId(keys.indexKey, c, k); const record = d ? { c, k, v: null, t, d: true } : { c, k, v, t };
    return { id, data: b64u(await seal(keys.recordKey, utf8(JSON.stringify(record)), recordAad(id), nonce)) };
  }
  async function openRecord(keys, id, data) {
    try {
      const rec = JSON.parse(new TextDecoder().decode(await open(keys.recordKey, unb64u(data), recordAad(id))));
      if (!rec || typeof rec.c !== 'string' || typeof rec.k !== 'string' || (await recordId(keys.indexKey, rec.c, rec.k)) !== id) return null;
      return { c: rec.c, k: rec.k, v: rec.v === undefined ? null : rec.v, t: Number(rec.t) || 0, ...(rec.d === true ? { d: true } : {}) };
    } catch (_) { return null; }
  }
  // The team chat cache's tag of a session: the first 22 characters of base64url SHA-256 of the token.
  const sessionTag = async (token) => b64u(await sha256(String(token))).slice(0, 22);
  return { randomBytes, masterKey, hkdf, sha256, passwordKeys, seal, open, wrapDataKey, unwrapDataKey, recoveryKeys, recordKeys, recordId,
    sealRecord, openRecord, sessionTag };
}
module.exports = { DEFAULT_KDF, KDF_MIN, KDF_MAX, b64u, unb64u, normalizeEmail, checkKdf, formatRecoveryKey, parseRecoveryKey, createKeys };
