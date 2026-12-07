'use strict';
// crypto for the browser build. A file's digest is read out synchronously, as in Node, which Web Crypto can't: SHA-256 in JavaScript.
const { Buffer } = require('./buffer');
// getRandomValues fills at most 65,536 bytes per call.
const CHUNK = 65536;
function randomBytes(size) {
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError('The "size" argument must be a whole number of bytes');
  const out = Buffer.alloc(size);
  for (let at = 0; at < size; at += CHUNK) globalThis.crypto.getRandomValues(out.subarray(at, Math.min(at + CHUNK, size)));
  return out;
}
// The first 32 bits of the fractional parts of the cube roots of the first 64 primes.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);
const rotr = (x, n) => (x >>> n) | (x << (32 - n));
const finalized = () => Object.assign(new Error('Digest already called'), { code: 'ERR_CRYPTO_HASH_FINALIZED' });
class Sha256 {
  constructor() {
    this.h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    Object.assign(this, { w: new Uint32Array(64), block: new Uint8Array(64), fill: 0, bytes: 0, done: false });
  }
  compress(data, offset) {
    const w = this.w;
    for (let i = 0, j = offset; i < 16; i++, j += 4) w[i] = (data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3];
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = (w[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) | 0;
    }
    const h = this.h;
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      // Each working variable moves down one place (plain assignments: destructuring is far slower here).
      k = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d;
    h[4] += e; h[5] += f; h[6] += g; h[7] += k;
  }
  update(data, encoding) {
    if (this.done) throw finalized();
    const bytes = typeof data === 'string' ? Buffer.from(data, encoding) : data instanceof ArrayBuffer ? new Uint8Array(data)
      : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
    if (!bytes) throw new TypeError('The "data" argument must be a string or bytes');
    this.bytes += bytes.length;
    let at = 0;
    if (this.fill) {
      at = Math.min(64 - this.fill, bytes.length);
      this.block.set(bytes.subarray(0, at), this.fill);
      this.fill += at;
      if (this.fill < 64) return this;
      this.compress(this.block, 0);
      this.fill = 0;
    }
    for (; at + 64 <= bytes.length; at += 64) this.compress(bytes, at);
    if (at < bytes.length) { this.block.set(bytes.subarray(at), 0); this.fill = bytes.length - at; }
    return this;
  }
  digest(encoding) {
    if (this.done) throw finalized();
    this.done = true;
    const bits = this.bytes * 8;
    const block = this.block;
    block[this.fill++] = 0x80;
    if (this.fill > 56) { block.fill(0, this.fill); this.compress(block, 0); this.fill = 0; }
    block.fill(0, this.fill);
    // The length in bits, big-endian in the last 8 bytes; a file is far under 2^53 bits.
    const view = new DataView(block.buffer);
    view.setUint32(56, Math.floor(bits / 0x100000000));
    view.setUint32(60, bits >>> 0);
    this.compress(block, 0);
    const out = Buffer.alloc(32);
    for (let i = 0, outView = new DataView(out.buffer, out.byteOffset, 32); i < 8; i++) outView.setUint32(i * 4, this.h[i]);
    return encoding === undefined ? out : out.toString(encoding);
  }
}
function createHash(algorithm) {
  if (String(algorithm).toLowerCase() === 'sha256') return new Sha256();
  throw Object.assign(new Error(`Digest method not supported in the browser build: ${algorithm}`), { code: 'ERR_CRYPTO_INVALID_DIGEST' });
}
module.exports = { randomBytes, createHash };
