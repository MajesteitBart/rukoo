// @ts-check
// Guest details sealed to the host's booking key (PROTOCOL.md, Sealed guest details). The server reads a guest's
// name, email and notes once, while a booking is made, and keeps only this blob, which only the host's devices can
// open. Also the wrapping of a manage key under an Idempotency-Key, so a retried booking can get its key back without
// the server keeping a usable copy.

import { fromBase64url, sha256, toBase64url, utf8 } from './bytes.js';

export const SEAL_VERSION = 0x02;
const INFO = 'rukoo/v1/booking-guest';
const AAD = 'rukoo/v1/booking:';
const IDEM_INFO = 'rukoo/v1/booking-idempotency';
const IDEM_AAD = 'rukoo/v1/booking-idem:';
const P256 = { name: 'ECDH', namedCurve: 'P-256' };
// Version, key id, ephemeral public key, nonce and tag: the bytes a sealed blob has on top of its plaintext.
export const SEAL_OVERHEAD = 1 + 8 + 65 + 12 + 16;

// The plaintext's keys, in the order the JSON must have them.
export const GUEST_KEYS = ['name', 'email', 'notes', 'timeZone', 'locale', 'via', 'manageKey', 'type', 'start', 'end'];

/** @param {Record<string, unknown>} details */
export function guestJson(details) {
  return JSON.stringify(Object.fromEntries(GUEST_KEYS.map((key) => [key, details[key]])));
}

/** keyId = SHA-256(ownerPublicRaw)[0..8]. @param {Uint8Array} publicRaw */
export async function keyId(publicRaw) {
  return (await sha256(publicRaw)).slice(0, 8);
}

// A raw P-256 public key as WebCrypto takes it. Importing checks that the point is on the curve.
/** @param {Uint8Array} publicRaw */
export function importPublic(publicRaw) {
  return crypto.subtle.importKey('raw', publicRaw, P256, true, []);
}

/** @param {...Uint8Array} parts */
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** @param {Uint8Array} ikm @param {Uint8Array} salt @param {string} info */
async function hkdf(ikm, salt, info) {
  const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8(info) }, base, 256);
  return new Uint8Array(bits);
}

// The ECDH secret between one side's public and the other's private key. The runtime's types call the public key
// $public, where WebCrypto takes public.
/** @param {CryptoKey} publicKey @param {CryptoKey} privateKey */
async function sharedSecret(publicKey, privateKey) {
  const algorithm = /** @type {SubtleCryptoDeriveKeyAlgorithm} */ ({ name: 'ECDH', public: publicKey });
  return new Uint8Array(await crypto.subtle.deriveBits(algorithm, privateKey, 256));
}

// AES-256-GCM over a booking's details, bound to its handle and id.
/** @param {'encrypt' | 'decrypt'} mode @param {Uint8Array} key @param {Uint8Array} iv
 *  @param {string} handle @param {string} bookingId @param {Uint8Array} data */
async function guestCipher(mode, key, iv, handle, bookingId, data) {
  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, [mode]);
  const algorithm = { name: 'AES-GCM', iv, additionalData: utf8(`${AAD}${handle}:${bookingId}`), tagLength: 128 };
  return new Uint8Array(await crypto.subtle[mode](algorithm, aes, data));
}

/** @typedef {{ privatePkcs8: Uint8Array, publicRaw: Uint8Array }} Ephemeral */

/** @param {Ephemeral | null} given */
async function ephemeralPair(given) {
  if (given) {
    const privateKey = await crypto.subtle.importKey('pkcs8', given.privatePkcs8, P256, false, ['deriveBits']);
    return { privateKey, publicRaw: given.publicRaw };
  }
  const pair = /** @type {CryptoKeyPair} */ (await crypto.subtle.generateKey(P256, true, ['deriveBits']));
  const publicRaw = new Uint8Array(/** @type {ArrayBuffer} */ (await crypto.subtle.exportKey('raw', pair.publicKey)));
  return { privateKey: pair.privateKey, publicRaw };
}

// Seals details to a page's public key. ephemeral and nonce are injected only by tests, so a fixed vector can be
// reproduced; a booking always gets fresh ones. Returns the blob and, for the vectors, the intermediate values.
/**
 * @param {{ publicRaw: Uint8Array, handle: string, bookingId: string, plaintext: string | Record<string, unknown>,
 *   ephemeral?: Ephemeral | null, nonce?: Uint8Array | null }} sealing
 */
export async function seal({ publicRaw, handle, bookingId, plaintext, ephemeral = null, nonce = null }) {
  const owner = await importPublic(publicRaw);
  const eph = await ephemeralPair(ephemeral);
  const ikm = await sharedSecret(owner, eph.privateKey);
  const key = await hkdf(ikm, concat(eph.publicRaw, publicRaw), INFO);
  const iv = nonce ?? crypto.getRandomValues(new Uint8Array(12));
  const text = typeof plaintext === 'string' ? plaintext : guestJson(plaintext);
  const ciphertext = await guestCipher('encrypt', key, iv, handle, bookingId, utf8(text));
  const blob = concat(Uint8Array.of(SEAL_VERSION), await keyId(publicRaw), eph.publicRaw, iv, ciphertext);
  return { blob, ikm, key, plaintextJson: text, ephemeralPublic: eph.publicRaw };
}

// Opens a blob with the owner's private key (PKCS #8). The server never does this; the vectors' test does, and it
// is the reference for what the host's devices do.
/** @param {{ privatePkcs8: Uint8Array, handle: string, bookingId: string, blob: string | Uint8Array }} sealed */
export async function open({ privatePkcs8, handle, bookingId, blob }) {
  const bytes = typeof blob === 'string' ? fromBase64url(blob) : blob;
  if (!bytes || bytes.length < SEAL_OVERHEAD || bytes[0] !== SEAL_VERSION) throw new Error('Not a sealed booking.');
  const privateKey = await crypto.subtle.importKey('pkcs8', privatePkcs8, P256, true, ['deriveBits']);
  // The public half, through JWK, so the key id and the HKDF salt can be checked and rebuilt.
  const jwk = /** @type {JsonWebKey} */ (await crypto.subtle.exportKey('jwk', privateKey));
  const coordinate = (/** @type {string | undefined} */ value) => /** @type {Uint8Array} */ (fromBase64url(value));
  const ownerPublic = concat(Uint8Array.of(4), coordinate(jwk.x), coordinate(jwk.y));
  const id = bytes.slice(1, 9);
  if (toBase64url(id) !== toBase64url(await keyId(ownerPublic))) throw new Error('Sealed to another key.');
  const ephemeralPublic = bytes.slice(9, 74);
  const iv = bytes.slice(74, 86);
  const ikm = await sharedSecret(await importPublic(ephemeralPublic), privateKey);
  const key = await hkdf(ikm, concat(ephemeralPublic, ownerPublic), INFO);
  const plain = await guestCipher('decrypt', key, iv, handle, bookingId, bytes.slice(86));
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(plain);
}

/** @param {string} idempotencyKey */
async function idemKey(idempotencyKey) {
  const bits = await hkdf(utf8(idempotencyKey), new Uint8Array(0), IDEM_INFO);
  return crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** @param {Uint8Array} iv @param {string} bookingId */
const idemAlgorithm = (iv, bookingId) => ({ name: 'AES-GCM', iv, additionalData: utf8(IDEM_AAD + bookingId) });

// The manage key, sealed under a key derived from the Idempotency-Key that made the booking: nonce ‖ ciphertext ‖
// tag. Only a caller who still has that Idempotency-Key can get the manage key back from a replay.
/** @param {string} idempotencyKey @param {string} bookingId @param {string} manageKey */
export async function wrapManageKey(idempotencyKey, bookingId, manageKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const out = await crypto.subtle.encrypt(idemAlgorithm(iv, bookingId), await idemKey(idempotencyKey), utf8(manageKey));
  return concat(iv, new Uint8Array(out));
}

/** @param {string} idempotencyKey @param {string} bookingId @param {ArrayBuffer | Uint8Array} wrapped */
export async function unwrapManageKey(idempotencyKey, bookingId, wrapped) {
  const bytes = new Uint8Array(wrapped);
  const iv = bytes.slice(0, 12);
  const out = await crypto.subtle.decrypt(idemAlgorithm(iv, bookingId), await idemKey(idempotencyKey), bytes.slice(12));
  return new TextDecoder().decode(out);
}

// HMAC-SHA256 under a raw secret, as base64url. For the page's salted hashes: idempotency keys, guests' natural
// keys and client networks.
/** @param {Uint8Array} salt @param {string} text */
export async function saltedHash(salt, text) {
  const key = await crypto.subtle.importKey('raw', salt, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toBase64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(text))));
}
