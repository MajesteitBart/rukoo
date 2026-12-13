'use strict';
const DEFAULT_KDF = Object.freeze({ alg: 'argon2id', m: 65536, t: 3, p: 1 });
// The desktop's limits. Below these a server could make a stolen verifier cheap to attack, so a device refuses them.
const KDF_MIN = Object.freeze({ m: 19456, t: 2 }), KDF_MAX = Object.freeze({ m: 1048576, t: 10, p: 4 });
const VERSION = 1, NONCE = 12, TAG = 16;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const normalizeEmail = (email) => String(email || '').trim().toLowerCase();
function checkKdf(kdf) {
  const k = kdf || {}, int = (v) => Number.isInteger(v);
  if (k.alg !== 'argon2id' || !int(k.m) || !int(k.t) || !int(k.p)) throw new Error('kdf');
  if (k.m < KDF_MIN.m || k.t < KDF_MIN.t || k.m > KDF_MAX.m || k.t > KDF_MAX.t || k.p < 1 || k.p > KDF_MAX.p) throw new Error('kdf');
  return { alg: 'argon2id', m: k.m, t: k.t, p: k.p };
}
function deriveMaster(argon2id, password, salt, kdf, bytes = (v) => v) {
  const k = checkKdf(kdf);
  return argon2id({
    password: String(password).normalize('NFC'), salt: bytes(salt), parallelism: k.p, iterations: k.t, memorySize: k.m, hashLength: 32, outputType: 'binary'
  });
}
// The recovery key as people write it down: 32 Crockford base32 characters in groups of four.
function formatRecoveryKey(bytes) {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    for (; bits >= 5; bits -= 5) out += CROCKFORD[(value >>> (bits - 5)) & 31];
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31];
  return out.match(/.{1,4}/g).join('-');
}
// Forgiving about how it was copied: case, dashes, spaces, and O, I and L for 0 and 1. Null unless it is 20 bytes.
function decodeRecoveryKey(text, from) {
  const clean = String(text || '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (clean.length !== 32) return null;
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const v = CROCKFORD.indexOf(ch);
    if (v < 0) return null;
    value = ((value << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return from(out);
}
const recordAad = (id) => `rukoo/v1/record:${id}`, DATA_KEY_AAD = 'rukoo/v1/data-key';
module.exports = { DEFAULT_KDF, KDF_MIN, KDF_MAX, VERSION, NONCE, TAG, normalizeEmail, checkKdf, deriveMaster, formatRecoveryKey, decodeRecoveryKey, DATA_KEY_AAD, recordAad };
