'use strict';
// The keys and encryption of a Rukoo account (server/PROTOCOL.md); the server only gets authKey, recoveryAuth and sealed bytes.
const crypto = require('crypto');
const { argon2id } = require('hash-wasm');
const { DEFAULT_KDF, VERSION, NONCE, TAG, normalizeEmail, checkKdf, deriveMaster, formatRecoveryKey, decodeRecoveryKey, DATA_KEY_AAD,
  recordAad } = require('./key-format');
const parseRecoveryKey = (text) => decodeRecoveryKey(text, (bytes) => Buffer.from(bytes));
const b64u = (buf) => Buffer.from(buf).toString('base64url');
function unb64u(text, bytes = null) { // strict: anything but base64url characters is refused rather than skipped, as Buffer.from would
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('invalid base64url');
  const buf = Buffer.from(text, 'base64url');
  if (bytes !== null && buf.length !== bytes) throw new Error('invalid length');
  return buf;
}
const masterKey = async (password, salt, kdf) => Buffer.from(await deriveMaster(argon2id, password, salt, kdf));
const hkdf = (ikm, info) => Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from(info, 'utf8'), 32));
// authKey includes the server's address, so a server someone was tricked into using can't pass the proof on to the real one.
async function passwordKeys(password, salt, kdf, server) {
  if (!server) throw new Error('server');
  const master = await masterKey(password, salt, kdf);
  return { authKey: hkdf(master, `rukoo/v1/auth\n${server}`), wrapKey: hkdf(master, 'rukoo/v1/wrap') };
}
function seal(key, plaintext, aad, nonce = crypto.randomBytes(NONCE)) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), nonce, body, cipher.getAuthTag()]);
}
function open(key, sealed, aad) {
  const buf = Buffer.from(sealed);
  if (buf.length < 1 + NONCE + TAG || buf[0] !== VERSION) throw new Error('sealed');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(1, 1 + NONCE));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(buf.subarray(buf.length - TAG));
  return Buffer.concat([decipher.update(buf.subarray(1 + NONCE, buf.length - TAG)), decipher.final()]);
}
const wrapDataKey = (wrapKey, dataKey) => seal(wrapKey, dataKey, DATA_KEY_AAD);
function unwrapDataKey(wrapKey, wrapped) {
  const key = open(wrapKey, wrapped, DATA_KEY_AAD);
  if (key.length !== 32) throw new Error('sealed');
  return key;
}
function recoveryKeys(recoveryKey, server) { // recoveryAuth is bound to the server like authKey; recoveryWrap opens the data key anywhere
  if (!server) throw new Error('server');
  return { recoveryAuth: hkdf(recoveryKey, `rukoo/v1/recovery-auth\n${server}`), recoveryWrap: hkdf(recoveryKey, 'rukoo/v1/recovery-wrap') };
}
const recordKeys = (dataKey) => ({ recordKey: hkdf(dataKey, 'rukoo/v1/records'), indexKey: hkdf(dataKey, 'rukoo/v1/index') });
const recordId = (indexKey, c, k) => b64u(crypto.createHmac('sha256', indexKey).update(`${c}\n${k}`, 'utf8').digest());
function sealRecord(keys, { c, k, v, t, d }, nonce) {
  const id = recordId(keys.indexKey, c, k);
  const record = d ? { c, k, v: null, t, d: true } : { c, k, v, t };
  return { id, data: b64u(seal(keys.recordKey, Buffer.from(JSON.stringify(record), 'utf8'), recordAad(id), nonce)) };
}
function openRecord(keys, id, data) { // the record under id, or null when it doesn't open or claims to be another record than its id says
  try {
    const rec = JSON.parse(open(keys.recordKey, unb64u(data), recordAad(id)).toString('utf8'));
    if (!rec || typeof rec.c !== 'string' || typeof rec.k !== 'string') return null;
    if (recordId(keys.indexKey, rec.c, rec.k) !== id) return null;
    const out = { c: rec.c, k: rec.k, v: rec.v === undefined ? null : rec.v, t: Number(rec.t) || 0 };
    if (rec.d === true) out.d = true;
    return out;
  } catch (_) { return null; }
}
// Sealed again inside the record (server/PROTOCOL.md, innerKey): an older Rukoo that keeps any collection holds only these bytes.
const innerKey = (dataKey, c) => hkdf(dataKey, `rukoo/v1/inner:${c}`);
const innerAad = (c, k) => `rukoo/v1/inner:${c}\n${k}`;
const sealInner = (dataKey, c, k, value) => b64u(seal(innerKey(dataKey, c), Buffer.from(JSON.stringify(value), 'utf8'), innerAad(c, k)));
function openInner(dataKey, c, k, sealed) {
  try { return JSON.parse(open(innerKey(dataKey, c), unb64u(sealed), innerAad(c, k)).toString('utf8')); } catch (_) { return undefined; }
}
module.exports = { DEFAULT_KDF, b64u, unb64u, normalizeEmail, checkKdf, masterKey, hkdf, passwordKeys, seal, open, wrapDataKey, unwrapDataKey,
  formatRecoveryKey, parseRecoveryKey, recoveryKeys, recordKeys, recordId, sealRecord, openRecord, sealInner, openInner };
