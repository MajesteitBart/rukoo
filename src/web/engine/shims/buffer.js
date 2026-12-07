// Node's Buffer for the browser build, over Uint8Array. It is ESM because esbuild's inject, which puts it in place of every free Buffer,
// only takes an ES module's named exports.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');
const unknownEncoding = (encoding) => Object.assign(new TypeError(`Unknown encoding: ${encoding}`), { code: 'ERR_UNKNOWN_ENCODING' });
const outOfRange = (offset) => Object.assign(new RangeError(`The value of "offset" is out of range. Received ${offset}`), { code: 'ERR_OUT_OF_RANGE' });
const isUtf8 = (encoding) => encoding === undefined || encoding === 'utf8' || encoding === 'utf-8';
const isLatin1 = (encoding) => encoding === 'latin1' || encoding === 'binary';
function binary(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return out;
}
const base64 = (bytes) => btoa(binary(bytes));
function checkByteLength(n) { if (!Number.isInteger(n) || n < 1 || n > 6) throw new RangeError('byteLength must be 1 to 6'); }
function readUInt(buffer, offset, byteLength, littleEndian) {
  buffer._check(offset, byteLength);
  let value = 0;
  for (let i = 0; i < byteLength; i++) value = value * 256 + buffer[offset + (littleEndian ? byteLength - 1 - i : i)];
  return value;
}
export class Buffer extends Uint8Array {
  static from(value, encoding) {
    if (typeof value === 'string') {
      if (!isUtf8(encoding)) throw unknownEncoding(encoding);
      const bytes = encoder.encode(value);
      return new Buffer(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    if (value instanceof ArrayBuffer) return new Buffer(value.slice(0));
    if (ArrayBuffer.isView(value)) return new Buffer(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    if (value && typeof value.length === 'number') return new Buffer(Array.from(value));
    throw new TypeError('The first argument must be a string, an ArrayBuffer, a typed array or an array-like object');
  }
  static alloc(size) { return new Buffer(size); }
  static isBuffer(value) { return value instanceof Buffer; }
  static concat(list, totalLength) {
    if (!Array.isArray(list)) throw new TypeError('The "list" argument must be an array');
    const length = totalLength === undefined ? list.reduce((n, b) => n + b.length, 0) : totalLength;
    const out = Buffer.alloc(length);
    let at = 0;
    for (const b of list) {
      if (at >= length) break;
      const part = b.length > length - at ? b.subarray(0, length - at) : b;
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
  toString(encoding, start = 0, end = this.length) {
    const from = Math.max(0, Math.min(this.length, start | 0));
    const to = Math.max(from, Math.min(this.length, end === undefined ? this.length : end | 0));
    const bytes = from === 0 && to === this.length ? this : this.subarray(from, to);
    if (isUtf8(encoding)) return decoder.decode(bytes);
    if (isLatin1(encoding)) return binary(bytes);
    if (encoding === 'hex') return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    if (encoding === 'base64') return base64(bytes);
    if (encoding === 'base64url') return base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    throw unknownEncoding(encoding);
  }
  copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
    const end = Math.min(sourceEnd, this.length, sourceStart + (target.length - targetStart));
    if (end <= sourceStart) return 0;
    target.set(this.subarray(sourceStart, end), targetStart);
    return end - sourceStart;
  }
  // Throws as Node does when byteLength bytes from offset aren't all there.
  _check(offset, byteLength) { if (!Number.isInteger(offset) || offset < 0 || offset + byteLength > this.length) throw outOfRange(offset); }
  readUInt16BE(offset = 0) { return readUInt(this, offset, 2, false); }
  readUInt16LE(offset = 0) { return readUInt(this, offset, 2, true); }
  readUInt32BE(offset = 0) { return readUInt(this, offset, 4, false); }
  readUInt32LE(offset = 0) { return readUInt(this, offset, 4, true); }
  readUIntLE(offset, byteLength) { checkByteLength(byteLength); return readUInt(this, offset, byteLength, true); }
  writeUIntBE(value, offset, byteLength) {
    checkByteLength(byteLength);
    if (!Number.isInteger(offset) || offset < 0 || offset + byteLength > this.length) throw new RangeError('The offset is out of range');
    if (!Number.isInteger(value) || value < 0 || value >= 2 ** (8 * byteLength)) throw new RangeError('The value is out of range');
    for (let i = byteLength - 1, rest = value; i >= 0; i--, rest = Math.floor(rest / 256)) this[offset + i] = rest % 256;
    return offset + byteLength;
  }
}
