'use strict';
// Dependency-free text of untrusted PDFs, read in its own process (pdfread.js). Every cap ends the text early and marks it partial.
const crypto = require('crypto');
const zlib = require('zlib');
const iconv = require('iconv-lite');
const INFLATE_MAX = 64 * 1024 * 1024; // bytes the filters of all streams together may produce
const CONTENT_MAX = 64 * 1024 * 1024; // content read: a page's streams, and every form each time it is drawn
const PAGES_MAX = 1000, OPS_MAX = 3000000, GLYPHS_MAX = 10000000, FORM_DEPTH = 4, NEST_MAX = 64, RANGES_MAX = 32;
// Items kept per array or dictionary, plain and packed objects, codes all ToUnicode maps and CID widths may set, text per code.
const ITEMS_MAX = 100000, OBJECTS_MAX = 400000, CMAP_MAX = 500000, CMAP_TEXT_MAX = 512;
class Name { constructor(name) { this.name = name; } }
class Str { constructor(bytes) { this.bytes = bytes; } }
class Ref { constructor(num) { this.num = num; } }
class Limit extends Error {}
const nameOf = (v) => (v instanceof Name ? v.name : '');
const typed = (v, type) => v instanceof Map && nameOf(v.get('Type')) === type;
const isWs = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const isDelim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
const STRING_ESCAPE = { n: 10, r: 13, t: 9, b: 8, f: 12 };
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/; // one way to match a run of digits: "\d+\.?\d*" tried every split
const hexBytes = (text) => { const digits = text.replace(/[^0-9a-fA-F]/g, ''); return Buffer.from(digits.length % 2 ? `${digits}0` : digits, 'hex'); };
const limited = (fn) => { try { fn(); } catch (err) { if (!(err instanceof Limit)) throw err; return true; } return false; }; // a cap stopped fn
class Lexer { // tokens; Doc.scan() sets past (a cut string or comment runs on) and stops (a bare trailer keyword ends a value)
  constructor(s, pos = 0, end = s.length, flags = { partial: false }) {
    this.s = s;
    this.end = Math.max(0, Math.min(Number(end) || 0, s.length));
    this.pos = Math.max(0, Math.min(Number(pos) || 0, this.end));
    this.flags = flags; // what a cap that drops part of a value marks partial
    this.refs = true; // content has no references, and skipping the look-ahead keeps it fast
    this.past = null; this.grown = this.ended = this.stops = false;
  }
  stop(tok) {
    if (!this.stops || (tok !== 'trailer' && tok !== 'xref' && tok !== 'startxref')) return false;
    this.pos -= tok.length; return (this.ended = true);
  }
  skip() {
    const s = this.s;
    let i = this.pos;
    for (let c = s.charCodeAt(i); i < this.end && (isWs(c) || c === 37); c = s.charCodeAt(i)) {
      if (c !== 37) { i++; continue; }
      const eol = lineEnd(s, i, this.end), more = eol < 0 && this.past ? this.past(this, this.end, (from, limit) => lineEnd(s, from, limit)) : -1;
      i = more >= 0 ? more : eol < 0 ? this.end : eol;
    }
    this.pos = i;
  }
  word(start) {
    let end = start;
    while (end < this.end && !isWs(this.s.charCodeAt(end)) && !isDelim(this.s.charCodeAt(end))) end++;
    return this.s.slice(start, (this.pos = end));
  }
  token() {
    this.skip();
    const s = this.s, i = this.pos;
    if (i >= this.end) { this.ended = true; return null; }
    const c = s.charCodeAt(i);
    if (c === 47) return new Name(this.word(i + 1).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
    if (c === 40) return this.literal();
    if ((c === 60 || c === 62) && i + 1 < this.end && c === s.charCodeAt(i + 1)) return s.slice(i, (this.pos = i + 2));
    if (c === 60) return this.hex();
    if (isDelim(c)) { this.pos = i + 1; return s[i]; }
    const word = this.word(i);
    return NUMBER.test(word) ? Number(word) : word;
  }
  literal() { // without escapes a slice of the source, with them one buffer: never millions of string pieces
    const s = this.s, start = this.pos + 1;
    let i = start, depth = 1, escapes = false, n = 0;
    for (; i < this.end; i++) {
      const c = s.charCodeAt(i);
      if (c === 92) { escapes = true; i++; } else if (c === 40) depth++;
      else if (c === 41 && --depth === 0) break;
    }
    const close = depth > 0 && this.past ? this.past(this, i, (from, limit) => closing(s, from, limit, depth)) : -1;
    if (close >= 0) { i = close; escapes = true; depth = 0; }
    if (depth > 0) this.ended = true;
    const stop = Math.min(i, this.end);
    this.pos = Math.min(i + 1, this.end); // never past the end, where the next object can start
    if (!escapes) return new Str(s.slice(start, stop));
    const out = Buffer.allocUnsafe(stop - start);
    for (let k = start; k < stop; k++) {
      const c = s.charCodeAt(k);
      if (c !== 92) { out[n++] = c; continue; }
      const e = s.charCodeAt(++k), escaped = STRING_ESCAPE[s[k]];
      if (escaped !== undefined) out[n++] = escaped;
      else if (e === 13) { if (s.charCodeAt(k + 1) === 10) k++; } else if (e >= 48 && e <= 55) {
        let v = e - 48;
        for (let d = 1; d < 3 && k + 1 < stop && s.charCodeAt(k + 1) >= 48 && s.charCodeAt(k + 1) <= 55; d++) v = v * 8 + s.charCodeAt(++k) - 48;
        out[n++] = v & 255;
      } else if (e !== 10 && k < stop) out[n++] = e; // \ and a line feed continue the line
    }
    return new Str(out.toString('latin1', 0, n));
  }
  hex() { // ">" is looked for only up to the end, so one "<" can't make every token search the whole file
    const s = this.s;
    let stop = this.pos + 1;
    while (stop < this.end && s.charCodeAt(stop) !== 62) stop++;
    if (stop >= this.end) this.ended = true;
    const bytes = hexBytes(s.slice(this.pos + 1, stop));
    this.pos = Math.min(stop + 1, this.end);
    return new Str(bytes.toString('latin1'));
  }
}
function closing(s, i, end, depth) {
  for (; i < end; i++) { const c = s.charCodeAt(i); if (c === 92) i++; else if (c === 40) depth++; else if (c === 41 && --depth === 0) return i; }
  return -1;
}
function lineEnd(s, i, end) { for (; i < end; i++) if (s.charCodeAt(i) === 10 || s.charCodeAt(i) === 13) return i; return -1; }
function value(lex, tok, depth = 0) { // past NEST_MAX an item is null, past ITEMS_MAX dropped (partial); a null entry is no entry
  if (tok === 'null') return null;
  if (typeof tok === 'number') {
    if (!lex.refs || !Number.isInteger(tok) || tok < 0) return tok;
    const save = lex.pos, ended = lex.ended;
    if (Number.isInteger(lex.token()) && lex.token() === 'R') return new Ref(tok);
    lex.pos = save; lex.ended = ended; return tok;
  }
  if (tok === '[') {
    const list = [];
    for (let t = lex.token(); t !== null && t !== ']' && !lex.stop(t); t = lex.token()) {
      const room = list.length < ITEMS_MAX;
      if (room) list.push(depth < NEST_MAX ? value(lex, t, depth + 1) : null);
      else if (depth < NEST_MAX) value(lex, t, depth + 1);
      if (!room || depth >= NEST_MAX) lex.flags.partial = true;
    }
    return list;
  }
  if (tok !== '<<') return tok;
  const dict = new Map();
  for (let t = lex.token(); t !== null && t !== '>>' && !lex.stop(t); t = lex.token()) {
    if (!(t instanceof Name)) continue;
    const v = lex.token();
    if (v === '>>' || v === null || lex.stop(v)) break;
    const item = depth < NEST_MAX ? value(lex, v, depth + 1) : null, room = dict.size < ITEMS_MAX || dict.has(t.name);
    if (item === null) dict.delete(t.name);
    else if (room) dict.set(t.name, item);
    if (!room || depth >= NEST_MAX) lex.flags.partial = true;
  }
  return dict;
}
function asciiHex(data) { const text = data.toString('latin1'), stop = text.indexOf('>'); return hexBytes(stop < 0 ? text : text.slice(0, stop)); }
function ascii85(data, max) { // "z" stands for four zero bytes, so the output can be four times the data: past max it stops
  let text = data.toString('latin1').replace(/^\s*<~/, ''), n = 0, group = 0, count = 0;
  if (text.indexOf('~>') >= 0) text = text.slice(0, text.indexOf('~>'));
  const out = Buffer.allocUnsafe(Math.min(text.length * 4, Math.max(max, 0)) + 4);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i), v = c - 33;
    if (c === 122 && !count) {
      if (n + 4 > max) throw new Limit();
      out.fill(0, n, n + 4); n += 4;
    } else if (v >= 0 && v <= 84) {
      group = group * 85 + v;
      if (++count < 5) continue;
      if (n + 4 > max) throw new Limit();
      out.writeUInt32BE(group >>> 0, n); n += 4; group = count = 0;
    }
  }
  if (count > 1) {
    for (let k = count; k < 5; k++) group = group * 85 + 84;
    for (let k = 0; k < count - 1; k++) out[n++] = (group >>> (24 - 8 * k)) & 255;
  }
  return out.subarray(0, n);
}
const PASSWORD_PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (...parts) => crypto.createHash('md5').update(Buffer.concat(parts)).digest();
const sha = (bits, data) => crypto.createHash(`sha${bits}`).update(data).digest();
function rc4(key, data) {
  const s = new Uint8Array(256), out = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  for (let k = 0, i = 0, j = 0, t; k < data.length; k++) {
    i = (i + 1) & 255; j = (j + s[i]) & 255;
    t = s[i]; s[i] = s[j]; s[j] = t; // swap without allocating, byte by byte
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}
function aes(bits, key, iv, data, decrypt) { // CBC, whole blocks; a KeyObject sets the cipher up five times faster than a Buffer
  const c = (decrypt ? crypto.createDecipheriv : crypto.createCipheriv)(`aes-${bits}-cbc`, crypto.createSecretKey(key), iv);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(data), c.final()]);
}
function hash2B(salt) { // Algorithm 2.B of PDF 2.0 for the empty password and no U data: 64 to 288 rounds of AES-128 and SHA-2
  let k = sha(256, salt), e = null;
  for (let i = 0; i < 64 || e[e.length - 1] > i - 32; i++) {
    e = aes(128, k.subarray(0, 16), k.subarray(16, 32), Buffer.concat(Array(64).fill(k)), false);
    k = sha([256, 384, 512][e.subarray(0, 16).reduce((sum, b) => sum + b, 0) % 3], e);
  }
  return k.subarray(0, 32);
}
function objectKey(key, e, aes128) {
  const id = Buffer.from([e.num & 255, (e.num >> 8) & 255, (e.num >> 16) & 255, e.gen & 255, (e.gen >> 8) & 255]);
  return md5(key, id, aes128 ? Buffer.from('sAlT', 'latin1') : Buffer.alloc(0)).subarray(0, Math.min(key.length + 5, 16));
}
function openStandard(doc, dict, id) { // the empty password's file key (Algorithms 2 and 4/5, or UE from R 5), or null; P isn't enforced
  const get = (key) => doc.resolve(dict.get(key));
  const bytes = (key) => { const v = get(key); return v instanceof Str ? Buffer.from(v.bytes, 'latin1') : null; };
  const v = get('V'), r = get('R'), o = bytes('O'), u = bytes('U');
  if (nameOf(get('Filter')) !== 'Standard' || ![1, 2, 4, 5].includes(v) || !o || !u) return null;
  const metadata = get('EncryptMetadata') !== 'false', filters = v >= 4 ? get('CF') : null;
  const filter = (name) => { const cf = filters instanceof Map ? doc.resolve(filters.get(name)) : null; return cf instanceof Map ? cf : null; };
  const cfm = (cf) => ({ None: null, V2: 'rc4', AESV2: 'aes128', AESV3: 'aes256' })[cf ? nameOf(doc.resolve(cf.get('CFM'))) : 'None'];
  const method = (name) => (name === 'Identity' ? null : v < 4 ? 'rc4' : cfm(filter(name)));
  const stmf = v >= 4 ? nameOf(get('StmF')) || 'Identity' : 'StdCF';
  let key = null;
  if (r === 5 || r === 6) {
    const ue = bytes('UE'), hash = (salt) => (r === 6 ? hash2B(salt) : sha(256, salt));
    if (u.length < 48 || !ue || ue.length < 32 || !hash(u.subarray(32, 40)).equals(u.subarray(0, 32))) return null;
    key = aes(256, hash(u.subarray(40, 48)), Buffer.alloc(16), ue.subarray(0, 32), true);
  } else if (r >= 2 && r <= 4) {
    const p = get('P');
    if (!Number.isInteger(p) || o.length < 32 || u.length < (r === 2 ? 32 : 16)) return null;
    // Key bits: Length, else the stream crypt filter's (in bytes under 40, as some writers give it), else 128 from V 4 on, 40 before.
    let bits = get('Length');
    if (!Number.isInteger(bits) && v >= 4) { const cf = filter(stmf); bits = cf && doc.resolve(cf.get('Length')); }
    if (!Number.isInteger(bits)) bits = v >= 4 ? 128 : 40;
    if (bits < 40) bits *= 8;
    const n = r === 2 ? 5 : bits / 8, flags = Buffer.alloc(4);
    if (!Number.isInteger(n) || n < 5 || n > 16) return null;
    flags.writeInt32LE(p | 0);
    key = md5(PASSWORD_PAD, o.subarray(0, 32), flags, id, r >= 4 && !metadata ? Buffer.from([255, 255, 255, 255]) : Buffer.alloc(0)).subarray(0, n);
    if (r >= 3) for (let i = 0; i < 50; i++) key = md5(key).subarray(0, n);
    let check = rc4(key, r === 2 ? PASSWORD_PAD : md5(PASSWORD_PAD, id));
    if (r > 2) for (let i = 1; i <= 19; i++) check = rc4(key.map((b) => b ^ i), check);
    if (!check.equals(u.subarray(0, r === 2 ? 32 : 16))) return null;
  } else return null;
  return { key, stmf, metadata, method };
}
const VALUE_END = /^(?:endobj|stream|trailer|xref|startxref|\d+\s+\d+\s+obj\b)/; // what may follow a value that ran on
class Doc {
  constructor(buffer) { // a Length kept in a later object can make a second scan, inflating from nothing: at most twice the cap
    Object.assign(this, { s: buffer.toString('latin1'), objects: new Map(), packed: null, trailerDicts: null, inflated: 0 });
    Object.assign(this, { decrypted: new WeakMap(), count: 0, partial: false, fonts: new Map(), cmaps: new Map(), room: CMAP_MAX });
    const later = this.scan(), known = new Map();
    let again = false, stale = false;
    const take = ({ ref, entry, stop }, length) => {
      if (!this.fits(entry.start, length)) { if (this.cut(stop)) this.partial = true; return; }
      known.set(ref, length);
      if (stop < entry.start + length) return void (again = true);
      // An object stream unpacked before its own end was known (only its own packed Length can do that) is read again.
      if (this.packed && typed(entry.value, 'ObjStm') && entry.end !== entry.start + length) stale = true;
      entry.end = entry.start + length;
    };
    // Plain lengths first, so object streams that hold packed ones unpack with the ends they give.
    for (const l of later) if (this.length(l.ref) !== undefined) take(l, this.length(l.ref));
    for (const l of later) if (this.length(l.ref) === undefined) take(l, this.packedLength(l.ref));
    if (again) { this.partial = false; this.inflated = 0; this.scan(known); } else if (stale) this.packed = null;
  }
  scan(known = null) { // a string or comment holding "endobj" or "12 0 obj" runs on (past) only when a value's end follows
    const s = this.s, later = known ? null : [];
    // spans: object values and stream data as start and end pairs in file order; no trailer is inside one.
    Object.assign(this, { objects: new Map(), count: 0, packed: null, trailerDicts: null, crypt: undefined, spans: [] });
    const re = /(?<!\d)(\d+)\s+(\d+)\s+obj\b/g; // not inside a run of digits, which took quadratic time
    const ahead = new RegExp(re.source, 'g'), bound = new RegExp(`${re.source}|endobj`, 'g');
    let endobj = -1, next = -1, room = 4 * s.length, spent = false; // room: what cut strings may run on, together; spent: one stayed cut
    const past = (lex, from, find) => {
      if (from >= s.length) return -1;
      if (room <= 0) { spent = this.partial = true; return -1; }
      const limit = Math.min(s.length, from + room), at = find(from, limit);
      if (at < 0) { room -= limit - from; if (limit < s.length) spent = this.partial = true; return -1; }
      bound.lastIndex = at + 1;
      const b = bound.exec(s);
      lex.end = b ? b.index : s.length; room -= lex.end - from; lex.grown = true;
      return at;
    };
    const read = (at, num, gen, grow) => {
      const lex = new Lexer(s, at, Math.min(endobj, next), this);
      lex.past = grow ? past : null; lex.stops = true;
      const entry = { value: value(lex, lex.token()), start: -1, end: -1, num, gen }, valueEnd = lex.pos;
      lex.skip(); return { lex, entry, valueEnd };
    };
    for (let m = re.exec(s); m; m = re.exec(s)) {
      if (this.count >= OBJECTS_MAX) { this.partial = true; break; }
      this.count++;
      const at = m.index + m[0].length;
      if (endobj < at) endobj = s.indexOf('endobj', at);
      if (endobj < 0) endobj = s.length;
      if (next < at) { ahead.lastIndex = at; const n = ahead.exec(s); next = n ? n.index : s.length; }
      const partial = this.partial, num = Number(m[1]), gen = Number(m[2]);
      let { lex, entry, valueEnd } = read(at, num, gen, true);
      if (lex.grown && (lex.ended || !VALUE_END.test(s.slice(lex.pos, lex.pos + 40)))) {
        this.partial = partial || spent;
        ({ lex, entry, valueEnd } = read(at, num, gen, false));
      } else if (lex.grown) valueEnd = lex.pos;
      re.lastIndex = Math.max(re.lastIndex, Math.min(valueEnd, s.length));
      if (s.startsWith('stream', lex.pos)) {
        let start = lex.pos + 6, length = entry.value instanceof Map ? entry.value.get('Length') : undefined;
        if (s[start] === '\r') start++;
        if (s[start] === '\n') start++;
        const ref = length instanceof Ref ? length.num : -1;
        if (ref >= 0) length = known?.has(ref) ? known.get(ref) : this.length(ref);
        let end = this.fits(start, length) ? start + length : -1;
        if (end < 0) {
          const stop = s.indexOf('endstream', start), found = stop < 0 ? s.length : stop;
          end = found;
          if (s[end - 1] === '\n') end--;
          if (s[end - 1] === '\r') end--;
          if (ref >= 0 && later) later.push({ ref, entry, stop: found });
          else if (this.cut(stop)) this.partial = true;
        }
        Object.assign(entry, { start, end }); re.lastIndex = Math.max(re.lastIndex, end); this.spans.push(at, end);
      } else if (s.startsWith('endobj', lex.pos)) this.spans.push(at, lex.pos);
      // No endobj: a value that closed before the next object still holds its strings; one that was cut records nothing.
      else if (!lex.ended && (entry.value instanceof Map || Array.isArray(entry.value) || entry.value instanceof Str)) this.spans.push(at, valueEnd);
      this.objects.set(num, entry);
    }
    this.plain = this.count;
    return later;
  }
  // A Length given as a reference: only an integer written in that object itself, plain or packed.
  length(num) { const e = this.objects.get(num); return e && e.start < 0 && Number.isInteger(e.value) ? e.value : undefined; }
  packedLength(num) { const e = this.objects.has(num) ? null : this.entry(new Ref(num)); return e && Number.isInteger(e.value) ? e.value : undefined; }
  fits(start, length) { return Number.isInteger(length) && length >= 0 && /^\s*endstream/.test(this.s.slice(start + length, start + length + 40)); }
  cut(stop) { return stop >= 0 && !/^\s*(endobj|$)/.test(this.s.slice(stop + 9, stop + 49)); } // data went on past its first endstream
  entry(ref) {
    if (!(ref instanceof Ref)) return null;
    if (this.objects.has(ref.num)) return this.objects.get(ref.num);
    if (!this.packed) this.unpack();
    const k = this.packed.get(ref.num);
    return k === undefined ? null : this.packedEntry(k);
  }
  packedEntry(k) {
    const src = this.streams[this.packedIn[k]], at = this.packedAt[k];
    let e = src.read.get(at), lo = 0, hi = src.starts.length;
    if (e) return e;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (src.starts[mid] <= at) lo = mid + 1; else hi = mid; }
    const lex = new Lexer(src.s, at, lo < src.starts.length ? src.starts[lo] : src.s.length, this);
    src.read.set(at, (e = { value: value(lex, lex.token()), start: -1, end: -1 }));
    return e;
  }
  resolve(v, depth = 0) {
    if (!(v instanceof Ref)) return v;
    const e = this.entry(v);
    if (!e) return null;
    if (depth >= 8) { this.partial = true; return null; }
    return this.resolve(e.value, depth + 1);
  }
  unpack() {
    this.security();
    Object.assign(this, { packed: new Map(), streams: [], packedIn: [], packedAt: [], count: this.plain });
    for (const e of this.objects.values()) {
      if (!typed(e.value, 'ObjStm')) continue;
      if (this.count >= OBJECTS_MAX) { this.partial = true; break; }
      let s = null;
      if (limited(() => (s = this.stream(e)))) { this.partial = true; break; }
      if (s === null) continue;
      const n = Number(this.resolve(e.value.get('N'))) || 0, first = this.resolve(e.value.get('First'));
      if (!Number.isInteger(first) || first < 0 || first > s.length) { this.partial = true; continue; }
      const head = new Lexer(s, 0, first, this), ats = [];
      head.refs = false;
      for (let i = 0; i < n; i++) {
        const num = head.token(), offset = head.token();
        if (!Number.isInteger(num) || !Number.isInteger(offset) || this.count >= OBJECTS_MAX) { this.partial = true; break; }
        this.count++;
        const at = first + offset;
        if (num < 0 || offset < 0 || at >= s.length) { this.partial = true; continue; }
        ats.push(at);
        if (this.objects.has(num) || this.packed.has(num)) continue;
        this.packed.set(num, this.packedAt.length); this.packedIn.push(this.streams.length); this.packedAt.push(at);
      }
      const starts = Float64Array.from(ats).sort(); // each start once and in order, for packedEntry
      let unique = 0;
      for (let i = 0; i < starts.length; i++) if (!unique || starts[i] !== starts[unique - 1]) starts[unique++] = starts[i];
      this.streams.push({ s, starts: starts.subarray(0, unique), read: new Map() });
    }
  }
  stream(e) {
    if (!e || e.start < 0) return null;
    const dict = e.value instanceof Map ? e.value : new Map();
    const filters = [].concat(this.resolve(dict.get('Filter')) || []).map((f) => this.resolve(f)).filter((f) => f !== null).map(nameOf);
    const cipher = this.cipher(e, dict, filters);
    if (cipher === undefined) { this.partial = true; return null; }
    if (filters[0] === 'Crypt') filters.shift();
    if (!filters.length && !cipher) return this.s.slice(e.start, e.end);
    let data = cipher ? this.decrypted.get(e) : null;
    if (!data) {
      data = Buffer.from(this.s.slice(e.start, e.end), 'latin1');
      // Decrypted once, however often a page lists it. It is no larger than the stream, and counts as filter output.
      if (cipher) { this.spend(data); data = this.decrypt(cipher, e, data); this.decrypted.set(e, data); }
    }
    for (const f of filters) {
      if (f === 'FlateDecode' || f === 'Fl') data = this.inflate(data);
      else if (f === 'ASCIIHexDecode' || f === 'AHx') data = this.spend(asciiHex(data));
      else if (f === 'ASCII85Decode' || f === 'A85') data = this.spend(ascii85(data, INFLATE_MAX - this.inflated));
      else { this.partial = true; return null; }
    }
    return data.toString('latin1');
  }
  spend(data) { this.inflated += data.length; if (this.inflated > INFLATE_MAX) throw new Limit(); return data; }
  inflate(data) { // a stream that would inflate past what is left uses it all up, so the next one stops at once
    const room = INFLATE_MAX - this.inflated;
    if (room <= 0) throw new Limit();
    const opts = { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: room };
    const tooLarge = (err) => { if (err?.code !== 'ERR_BUFFER_TOO_LARGE') return; this.inflated = INFLATE_MAX; throw new Limit(); };
    let out;
    try { out = zlib.inflateSync(data, opts); } catch (err) {
      tooLarge(err);
      // Some writers leave out the zlib header.
      try { out = zlib.inflateRawSync(data, opts); } catch (rawErr) { tooLarge(rawErr); this.partial = true; out = Buffer.alloc(0); }
    }
    this.inflated += out.length;
    return out;
  }
  trailers() {
    if (this.trailerDicts) return this.trailerDicts;
    const s = this.s, spans = this.spans;
    this.trailerDicts = [];
    for (let at = s.indexOf('trailer'), k = 0; at >= 0; ) {
      while (k < spans.length && spans[k + 1] <= at) k += 2;
      if (k < spans.length && spans[k] <= at) { at = s.indexOf('trailer', spans[k + 1]); continue; }
      const lex = new Lexer(s, at + 7, s.length, this), t = value(lex, lex.token());
      if (t instanceof Map) this.trailerDicts.push(t);
      at = lex.pos < s.length ? s.indexOf('trailer', Math.max(at + 7, lex.pos)) : -1;
    }
    return this.trailerDicts;
  }
  handler() { // the last Encrypt that leads to a handler's dictionary (not a stream's), with the file's first ID string
    const dictOf = (v) => {
      const e = v instanceof Ref ? this.entry(v) : null, dict = e ? e.value : v;
      return v instanceof Ref && (!e || e.start >= 0) ? null : dict instanceof Map && this.resolve(dict.get('Filter')) instanceof Name ? dict : null;
    };
    const xrefs = [...this.objects.values()].filter((e) => typed(e.value, 'XRef')).sort((a, b) => a.start - b.start);
    let dict = null, id = null;
    for (const t of [...this.trailers(), ...xrefs.map((e) => e.value)]) {
      dict = dictOf(t.get('Encrypt')) || dict;
      const ids = this.resolve(t.get('ID')), first = Array.isArray(ids) ? this.resolve(ids[0]) : null;
      if (first instanceof Str) id = first;
    }
    return dict && { dict, id: id ? Buffer.from(id.bytes, 'latin1') : Buffer.alloc(0) }; // copied once for all trailers
  }
  security() { // null, { locked: true } or what decrypts the file, once per scan; object streams read meanwhile are read again
    if (this.crypt !== undefined) return this.crypt;
    this.crypt = null;
    const found = this.handler();
    let crypt = null;
    try { crypt = found && (openStandard(this, found.dict, found.id) || { locked: true }); } catch (_) { crypt = { locked: true }; }
    this.crypt = crypt;
    if (crypt && !crypt.locked) this.packed = null;
    return crypt;
  }
  cipher(e, dict, filters) { // 'rc4', 'aes128', 'aes256', null when not encrypted, or undefined for an unknown crypt filter
    const crypt = this.security(), open = crypt && !crypt.locked;
    let name = open ? crypt.stmf : null;
    if (filters[0] === 'Crypt') {
      const parms = this.resolve([].concat(this.resolve(dict.get('DecodeParms')) ?? [])[0]);
      const own = parms instanceof Map ? nameOf(this.resolve(parms.get('Name'))) : '';
      name = open ? own || 'Identity' : null;
    }
    if (!name || e.num === undefined) return null;
    const type = nameOf(this.resolve(dict.get('Type')));
    if (type === 'XRef' || (type === 'Metadata' && !crypt.metadata)) return null;
    return crypt.method(name);
  }
  decrypt(cipher, e, data) { // data that doesn't decrypt is not read; AES data is an IV and padded whole blocks
    const crypt = this.crypt;
    try {
      if (cipher === 'rc4') return rc4(objectKey(crypt.key, e, false), data);
      const blocks = Math.max(0, Math.floor((data.length - 16) / 16) * 16);
      if (data.length && blocks !== data.length - 16) this.partial = true;
      if (!blocks) return Buffer.alloc(0);
      const key = cipher === 'aes256' ? crypt.key : objectKey(crypt.key, e, true);
      const out = aes(cipher === 'aes256' ? 256 : 128, key, data.subarray(0, 16), data.subarray(16, 16 + blocks), true), pad = out[out.length - 1];
      if (pad < 1 || pad > 16) return out;
      for (let i = out.length - pad; i < out.length; i++) if (out[i] !== pad) return out;
      return out.subarray(0, out.length - pad);
    } catch (_) { this.partial = true; return Buffer.alloc(0); }
  }
  catalog() {
    const dicts = [...this.trailers(), ...[...this.objects.values()].map((e) => e.value).filter((v) => typed(v, 'XRef'))];
    for (const r of dicts.map((d) => d.get('Root')).filter(Boolean).reverse()) {
      const root = this.resolve(r);
      if (root instanceof Map && root.get('Pages')) return root;
    }
    for (const e of this.objects.values()) if (typed(e.value, 'Catalog')) return e.value;
    return null;
  }
  pages() {
    const out = [], seen = new Set();
    let deep = false;
    const walk = (node, inherited, depth) => {
      if (!(node instanceof Map)) return;
      if (out.length >= PAGES_MAX) { this.partial = true; return; }
      if (depth > 64) { deep = true; return; }
      const resources = node.has('Resources') ? this.resolve(node.get('Resources')) : inherited, kids = this.resolve(node.get('Kids'));
      if (!Array.isArray(kids) || nameOf(node.get('Type')) === 'Page') return void out.push({ node, resources });
      for (const kid of kids) {
        if (kid instanceof Ref && seen.has(kid.num)) continue;
        if (kid instanceof Ref) seen.add(kid.num);
        walk(this.resolve(kid), resources, depth + 1);
      }
    };
    const root = this.catalog();
    if (root) walk(this.resolve(root.get('Pages')), null, 0);
    if (deep && out.length) this.partial = true; // a branch too deep is lost, unless the tree gave no page: the scan finds them all
    if (out.length) return out;
    for (const num of [...this.objects.keys()].sort((a, b) => a - b)) {
      const v = this.objects.get(num).value;
      if (!typed(v, 'Page')) continue;
      if (out.length < PAGES_MAX) out.push({ node: v, resources: this.resolve(v.get('Resources')) });
      else this.partial = true;
    }
    return out;
  }
  font(ref) { // a font written into the resources directly is kept by its dictionary, or every Tf would read it again
    const dict = this.resolve(ref), key = ref instanceof Ref ? ref.num : dict instanceof Map ? dict : null;
    if (key !== null && this.fonts.has(key)) return this.fonts.get(key);
    const font = dict instanceof Map ? new Font(this, dict) : null;
    if (key !== null) this.fonts.set(key, font);
    return font;
  }
  cmap(e) {
    if (this.cmaps.has(e)) return this.cmaps.get(e);
    let cmap = null;
    try { const data = this.stream(e); if (data !== null) cmap = parseCMap(data, this); } catch (err) { if (err instanceof Limit) throw err; }
    this.cmaps.set(e, cmap);
    return cmap;
  }
}
let tables = null;
function baseTables() {
  if (tables) return tables;
  const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i)), win = [...iconv.decode(all, 'win1252')], mac = [...iconv.decode(all, 'macintosh')];
  const std = win.slice(); // StandardEncoding agrees with WinAnsi on letters and digits; its quotes differ
  std[0x27] = '’'; std[0x60] = '‘';
  for (let i = 0; i < 32; i++) win[i] = mac[i] = std[i] = '';
  return (tables = { WinAnsiEncoding: win, MacRomanEncoding: mac, StandardEncoding: std });
}
const GLYPHS = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", parenleft: '(',
  parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', period: '.', slash: '/', zero: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@',
  bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`', braceleft: '{', bar: '|', braceright: '}',
  asciitilde: '~', quoteright: '’', quoteleft: '‘', quotedblleft: '“', quotedblright: '”', quotesinglbase: '‚', quotedblbase: '„', endash: '–',
  emdash: '—', bullet: '•', ellipsis: '…', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', trademark: '™', copyright: '©', registered: '®',
  degree: '°', Euro: '€', euro: '€', section: '§', paragraph: '¶', minus: '−', multiply: '×', divide: '÷', nbspace: ' ', nonbreakingspace: ' ',
  sterling: '£', yen: '¥', cent: '¢', guillemotleft: '«', guillemotright: '»', germandbls: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', oslash: 'ø',
  Oslash: 'Ø', dotlessi: 'ı', lslash: 'ł', Lslash: 'Ł', eth: 'ð', Eth: 'Ð', thorn: 'þ', Thorn: 'Þ', dagger: '†', daggerdbl: '‡', periodcentered: '·',
  exclamdown: '¡', questiondown: '¿', perthousand: '‰', florin: 'ƒ', mu: 'µ', plusminus: '±', onehalf: '½', onequarter: '¼', threequarters: '¾'
};
const ACCENTS = { acute: '́', grave: '̀', circumflex: '̂', tilde: '̃', dieresis: '̈', ring: '̊', cedilla: '̧', caron: '̌' };
function glyphText(name) {
  const n = String(name || '').split('.')[0];
  if (Object.hasOwn(GLYPHS, n)) return GLYPHS[n];
  if (/^[A-Za-z]$/.test(n)) return n;
  let m = /^uni((?:[0-9A-Fa-f]{4})+)$/.exec(n);
  if (m) return m[1].match(/.{4}/g).map((h) => String.fromCharCode(parseInt(h, 16))).join('');
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(n);
  if (m) return parseInt(m[1], 16) <= 0x10ffff ? String.fromCodePoint(parseInt(m[1], 16)) : '';
  m = /^([A-Za-z])(acute|grave|circumflex|tilde|dieresis|ring|cedilla|caron)$/.exec(n);
  return m ? (m[1] + ACCENTS[m[2]]).normalize('NFC') : '';
}
const utf16 = (bytes) => {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1));
  return bytes.length === 1 ? bytes : out;
};
const codeKey = (len, code) => len * 2 ** 32 + code; // <20> and <0020> are different codes
// A code is one to four bytes: past the safe integers, a loop over a range of longer ones never moved on.
const cmapCode = (t) => (t instanceof Str && t.bytes.length >= 1 && t.bytes.length <= 4 ? read(t.bytes, 0, t.bytes.length) : -1);
function parseCMap(text, codes = { room: CMAP_MAX, partial: false }) { // codes: room and partial, shared by a document's maps
  const map = new Map(), ranges = [], lengths = new Set();
  const set = (len, code, mapped) => { map.set(codeKey(len, code), mapped); codes.room--; };
  const cut = () => (codes.partial = true);
  const textOf = (t) => { if (t.bytes.length > CMAP_TEXT_MAX) cut(); return utf16(t.bytes.slice(0, CMAP_TEXT_MAX)); };
  const lex = new Lexer(text, 0, text.length, codes), sections = new Set(['begincodespacerange', 'beginbfchar', 'beginbfrange']);
  lex.refs = false;
  for (let section = lex.token(); section !== null && codes.room > 0; section = lex.token()) {
    if (!sections.has(section)) continue;
    for (let a = lex.token(); a instanceof Str && codes.room > 0; a = lex.token()) {
      const lo = cmapCode(a), len = a.bytes.length, next = lex.token();
      if (section === 'beginbfchar' && (lo < 0 || !(next instanceof Str))) { cut(); continue; }
      if (section === 'beginbfchar') { lengths.add(len); set(len, lo, textOf(next)); continue; }
      const hi = cmapCode(next);
      if (section === 'begincodespacerange' && (lo < 0 || hi < 0 || ranges.length >= RANGES_MAX)) { cut(); continue; }
      if (section === 'begincodespacerange') { ranges.push({ len, lo, hi }); lengths.add(len); continue; }
      let dst = lex.token();
      if (dst === '[') dst = value(lex, dst);
      if (lo < 0 || hi < lo) { cut(); continue; }
      lengths.add(len);
      const last = Math.min(hi, lo + 65535);
      if (hi > last) cut();
      if (Array.isArray(dst)) {
        for (let i = 0; i < dst.length && lo + i <= last && codes.room > 0; i++) if (dst[i] instanceof Str) set(len, lo + i, textOf(dst[i]));
        continue;
      }
      const base = dst instanceof Str ? textOf(dst) : '';
      if (!base) { cut(); continue; }
      const head = base.slice(0, -1), tail = base.charCodeAt(base.length - 1);
      for (let c = lo; c <= last && codes.room > 0; c++) set(len, c, head + String.fromCharCode(tail + (c - lo)));
    }
  }
  if (codes.room <= 0) codes.partial = true;
  return { map, ranges, lengths: [...lengths].sort((a, b) => a - b) };
}
class Font {
  constructor(doc, dict) {
    const subtype = nameOf(doc.resolve(dict.get('Subtype')));
    this.doc = doc; this.composite = subtype === 'Type0';
    const encoding = doc.resolve(dict.get('Encoding')), tu = doc.entry(dict.get('ToUnicode'));
    this.cmap = tu ? doc.cmap(tu) : null;
    if (this.composite) {
      this.ucs2 = /UCS2|UTF16/i.test(nameOf(encoding)); // such as UniJIS-UCS2-H; Identity-H needs the ToUnicode map
      const desc = doc.resolve([].concat(doc.resolve(dict.get('DescendantFonts')) || [])[0]);
      this.dw = desc instanceof Map && typeof doc.resolve(desc.get('DW')) === 'number' ? doc.resolve(desc.get('DW')) : 1000;
      this.cidWidths = new Map();
      const w = desc instanceof Map ? doc.resolve(desc.get('W')) : null;
      for (let i = 0; Array.isArray(w) && i < w.length && doc.room > 0; ) { // each width costs one of the document's codes
        const first = doc.resolve(w[i]), next = doc.resolve(w[i + 1]);
        if (!Number.isInteger(first) || first < 0 || first > 0xffff) break;
        if (Array.isArray(next)) {
          for (let k = 0; k < next.length && doc.room > 0; k++, doc.room--) this.cidWidths.set(first + k, Number(doc.resolve(next[k])) || 0);
          i += 2;
        } else {
          const width = Number(doc.resolve(w[i + 2])) || 0, last = Math.min(Number(next), first + 65535);
          for (let c = first; c <= last && doc.room > 0; c++, doc.room--) this.cidWidths.set(c, width);
          i += 3;
        }
      }
      this.known = true; return;
    }
    const t = baseTables();
    let table = subtype === 'TrueType' ? t.WinAnsiEncoding : t.StandardEncoding, differences = null, code = 0;
    if (encoding instanceof Name && t[encoding.name]) table = t[encoding.name];
    else if (encoding instanceof Map) {
      const base = nameOf(doc.resolve(encoding.get('BaseEncoding')));
      if (t[base]) table = t[base];
      differences = doc.resolve(encoding.get('Differences'));
    }
    this.table = table.slice();
    for (const d of Array.isArray(differences) ? differences : []) {
      const v = doc.resolve(d);
      if (typeof v === 'number') code = v;
      else if (v instanceof Name && code >= 0 && code < 256) this.table[code++] = glyphText(v.name);
    }
    const widths = doc.resolve(dict.get('Widths'));
    this.first = Number(doc.resolve(dict.get('FirstChar'))) || 0;
    this.widths = Array.isArray(widths) ? widths.map((v) => Number(doc.resolve(v)) || 0) : null;
    const descriptor = doc.resolve(dict.get('FontDescriptor'));
    this.missing = descriptor instanceof Map ? Number(doc.resolve(descriptor.get('MissingWidth'))) || 0 : 0;
    const matrix = doc.resolve(dict.get('FontMatrix')); // Type 3 glyphs are measured in their own space
    this.scale = subtype === 'Type3' && Array.isArray(matrix) ? (Number(doc.resolve(matrix[0])) || 0.001) * 1000 : 1;
    this.known = Boolean(this.widths); // without widths (the standard 14 in older files) a glyph is half an em
  }
  codeLength(bytes, i) {
    const cmap = this.cmap, lengths = cmap && cmap.lengths.length ? cmap.lengths : null;
    if (!lengths) return this.composite ? 2 : 1;
    if (lengths.length === 1) return lengths[0];
    for (const l of lengths) {
      const code = read(bytes, i, l);
      if (cmap.ranges.some((r) => r.len === l && code >= r.lo && code <= r.hi) || cmap.map.has(codeKey(l, code))) return l;
    }
    return lengths[lengths.length - 1];
  }
  decode(bytes, max = Infinity, budget = { glyphs: 0 }) {
    let text = '', width = 0, spaces = 0, count = 0;
    for (let i = 0; i < bytes.length && text.length <= max; count++) {
      if (++budget.glyphs > GLYPHS_MAX) throw new Limit();
      const len = this.codeLength(bytes, i), code = read(bytes, i, len);
      i += len;
      const mapped = this.cmap ? this.cmap.map.get(codeKey(len, code)) : undefined;
      if (this.composite) {
        text += mapped !== undefined ? mapped : this.ucs2 ? String.fromCharCode(code) : '';
        width += (this.cidWidths.has(code) ? this.cidWidths.get(code) : this.dw) / 1000;
      } else {
        text += mapped !== undefined ? mapped : this.table[code] || '';
        const w = this.widths && code >= this.first && code - this.first < this.widths.length ? this.widths[code - this.first] : this.widths ? this.missing : 500;
        width += (w * this.scale) / 1000;
      }
      if (len === 1 && code === 32) spaces++;
    }
    return { text, width, count, spaces };
  }
}
function read(bytes, at, len) { let code = 0; for (let k = 0; k < len; k++) code = code * 256 + (bytes.charCodeAt(at + k) || 0); return code; }
const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const IDENTITY = [1, 0, 0, 1, 0, 0];
const translate = (matrix, x, y = 0) => mul([1, 0, 0, 1, x, y], matrix);
const matrix = (list) => (Array.isArray(list) && list.length === 6 && list.every((v) => typeof v === 'number') ? list : null);
// Every content stream operator, to tell content from the bytes of an inline image.
const OPERATORS = new Set(['b', 'B', 'b*', 'B*', 'BDC', 'BI', 'BMC', 'BT', 'BX', 'c', 'cm', 'CS', 'cs', 'd', 'd0', 'd1', 'Do', 'DP', 'EI', 'EMC', 'ET', 'EX', 'f', 'F', 'f*', 'G', 'g', 'gs', 'h', 'i', 'ID', 'j', 'J', 'K', 'k', 'l', 'm', 'M', 'MP', 'n', 'q', 'Q', 're', 'RG', 'rg', 'ri', 's', 'S', 'SC', 'sc', 'SCN', 'scn', 'sh', 'T*', 'Tc', 'Td', 'TD', 'Tf', 'Tj', 'TJ', 'TL', 'Tm', 'Tr', 'Ts', 'Tw', 'Tz', 'v', 'w', 'W', 'W*', 'y', "'", '"']);
const IMAGE_CHECK = 1024; // bytes looked at after a possible end of an inline image
const IMAGE_INFLATE = 256 * 1024; // the least zlib data of an inline image may inflate to in one step (flateEnd)
const COLOURS = new Map([['G', 1], ['DeviceGray', 1], ['CalGray', 1], ['I', 1], ['Indexed', 1], ['Separation', 1], ['RGB', 3], ['DeviceRGB', 3], ['CalRGB', 3], ['Lab', 3], ['CMYK', 4], ['DeviceCMYK', 4]]);
function components(doc, cs, resources) {
  let space = cs;
  if (space instanceof Name && !COLOURS.has(space.name)) {
    const named = resources instanceof Map ? doc.resolve(resources.get('ColorSpace')) : null;
    space = named instanceof Map ? doc.resolve(named.get(space.name)) : null;
  }
  const family = nameOf(Array.isArray(space) ? doc.resolve(space[0]) : space);
  if (family === 'ICCBased') {
    const e = doc.entry(space[1]), n = e && e.value instanceof Map ? doc.resolve(e.value.get('N')) : 0;
    return n === 1 || n === 3 || n === 4 ? n : 0;
  }
  if (family !== 'DeviceN') return COLOURS.get(family) || 0;
  const names = doc.resolve(space[1]);
  return Array.isArray(names) ? names.length : 0;
}
function imageBytes(doc, image, resources) {
  const get = (short, long) => (image.has(short) ? image.get(short) : image.get(long));
  const mask = get('IM', 'ImageMask') === 'true';
  const bits = mask ? 1 : get('BPC', 'BitsPerComponent'), colours = mask ? 1 : components(doc, get('CS', 'ColorSpace'), resources);
  const width = get('W', 'Width'), height = get('H', 'Height');
  if (![1, 2, 4, 8, 16].includes(bits) || !colours || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return -1;
  const bytes = Math.ceil((width * colours * bits) / 8) * height; // each row starts on a byte
  return Number.isSafeInteger(bytes) ? bytes : -1;
}
function endsImage(lex) { // whether an "EI" ends an inline image by what follows: 1 yes, -1 no, 0 can't tell
  const cut = lex.end < lex.s.length;
  let operators = 0, operands = 0;
  lex.refs = false;
  for (let tok = lex.token(); tok !== null; tok = lex.token()) {
    if (typeof tok === 'string' && tok !== '[' && tok !== '<<' && tok !== 'true' && tok !== 'false' && tok !== 'null') {
      if (cut && lex.pos >= lex.end) break; // a word the window cuts off can be part of an operator
      if (!OPERATORS.has(tok)) return -1;
      if (tok === 'ID') return 1; // another inline image's data comes next
      operators++; operands = 0;
    } else { value(lex, tok); if (++operands > 64) return -1; }
  }
  if (cut) return operators ? 1 : 0;
  return operands ? -1 : 1;
}
class Page { // room: characters the page may write (full once reached); tail: trailing blanks, kept apart for line breaks
  constructor(doc, budget, room = Infinity) { Object.assign(this, { doc, budget, room, out: '', tail: '', pen: null, full: false }); }
  content(e) { // counted against CONTENT_MAX before it is copied: a page can list one large stream hundreds of times
    const raw = e && e.start >= 0 ? e.end - e.start : 0;
    this.spend(raw);
    const data = this.doc.stream(e);
    if (data === null) this.doc.partial = true;
    else if (data.length > raw) this.spend(data.length - raw);
    return data;
  }
  spend(bytes) { this.budget.bytes += bytes; if (this.budget.bytes > CONTENT_MAX) throw new Limit(); }
  emit(text) {
    if (!text) return;
    let end = text.length;
    while (end && (text.charCodeAt(end - 1) === 32 || text.charCodeAt(end - 1) === 9)) end--;
    if (end) { this.out += this.tail + text.slice(0, end); this.tail = text.slice(end); } else this.tail += text;
    if (this.out.length + this.tail.length > this.room) {
      this.out = (this.out + this.tail).slice(0, this.room); this.tail = ''; this.full = true; throw new Limit();
    }
  }
  image(lex, resources) { // it ends where its size or filter says (dataEnd), else at a guessed EI (partial); searching counts
    const doc = this.doc, s = lex.s, dict = new Map();
    let tok = lex.token();
    for (; tok !== null && tok !== 'ID'; tok = lex.token()) {
      if (!(tok instanceof Name)) continue;
      const v = lex.token();
      if (v === null || v === 'ID') { tok = v; break; }
      dict.set(tok.name, value(lex, v));
    }
    if (tok === null) { doc.partial = true; return; }
    const start = isWs(s.charCodeAt(lex.pos)) ? lex.pos + 1 : lex.pos; // one white-space byte separates ID from the data
    const end = this.dataEnd(s, start, dict, resources), after = end < 0 ? -1 : this.tagEnd(s, end);
    if (after >= 0) { lex.pos = after; return; }
    doc.partial = true;
    const re = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g;
    re.lastIndex = lex.pos;
    let unsure = -1, searched = lex.pos;
    for (let m = re.exec(s); ; m = re.exec(s)) {
      const at = m ? m.index + m[0].length : s.length;
      this.spend(at - searched); searched = at;
      if (!m) break;
      const ahead = new Lexer(s, at, Math.min(s.length, at + IMAGE_CHECK), { partial: false }), ends = endsImage(ahead);
      this.spend(ahead.pos - at);
      if (ends > 0) { lex.pos = at; return; }
      if (ends === 0 && unsure < 0) unsure = at;
    }
    lex.pos = unsure >= 0 ? unsure : s.length;
  }
  dataEnd(s, start, image, resources) {
    const filters = [].concat((image.has('F') ? image.get('F') : image.get('Filter')) ?? []).filter((f) => f !== null);
    if (!filters.length) { const size = imageBytes(this.doc, image, resources); return size >= 0 && size <= s.length - start ? start + size : -1; }
    const first = nameOf(filters[0]);
    if (first === 'Fl' || first === 'FlateDecode') return this.flateEnd(s, start);
    if (first === 'DCT' || first === 'DCTDecode') return this.jpegEnd(s, start);
    if (first === 'RL' || first === 'RunLengthDecode') return this.runLengthEnd(s, start);
    const mark = first === 'AHx' || first === 'ASCIIHexDecode' ? '>' : first === 'A85' || first === 'ASCII85Decode' ? '~>' : '';
    if (!mark) return -1;
    const at = s.indexOf(mark, start);
    this.spend((at < 0 ? s.length : at) - start);
    return at < 0 ? -1 : at + mark.length;
  }
  flateEnd(s, start) { // zlib stops where its data ends; steps double, and a failed one counts all it was allowed
    const doc = this.doc;
    for (let take = Math.min(4096, s.length - start); ; take = Math.min(take * 2, s.length - start)) {
      this.spend(take);
      const room = INFLATE_MAX - doc.inflated;
      if (room <= 0) throw new Limit();
      const most = Math.min(room, Math.max(IMAGE_INFLATE, take * 64));
      let r = null;
      try {
        r = zlib.inflateSync(Buffer.from(s.slice(start, start + take), 'latin1'), { info: true, finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: most });
      } catch (err) {
        doc.inflated += most;
        if (doc.inflated >= INFLATE_MAX) throw new Limit();
        if (err?.code !== 'ERR_BUFFER_TOO_LARGE') return -1; // broken data has no end; too large may end in a larger step
      }
      if (r) { doc.inflated += r.buffer.length; if (r.engine.bytesWritten < take) return start + r.engine.bytesWritten; }
      if (take >= s.length - start) return -1;
    }
  }
  jpegEnd(s, start) { // right after FFD9, walking segments as a decoder does; FF00 is a stuffed FF, FFD0 to FFD7 restarts
    const n = s.length;
    let i = start, end = -1;
    if (s.charCodeAt(i) === 0xff && s.charCodeAt(i + 1) === 0xd8) {
      i += 2;
      while (i < n && s.charCodeAt(i) === 0xff) {
        while (i < n && s.charCodeAt(i) === 0xff) i++; // fill bytes
        if (i >= n) break;
        const marker = s.charCodeAt(i++);
        if (marker === 0xd9) { end = i; break; }
        if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
        if (marker === 0x00 || marker === 0xd8 || i + 2 > n) break;
        const length = (s.charCodeAt(i) << 8) | s.charCodeAt(i + 1);
        if (length < 2 || i + length > n) break;
        i += length;
        if (marker !== 0xda) continue;
        for (i = s.indexOf('\xff', i); i >= 0; i = s.indexOf('\xff', i + 2)) {
          const next = s.charCodeAt(i + 1);
          if (!(next === 0x00 || (next >= 0xd0 && next <= 0xd7))) break;
        }
        if (i < 0) i = n;
      }
    }
    this.spend(Math.min(end >= 0 ? end : i, n) - start);
    return end;
  }
  runLengthEnd(s, start) { // right after the end byte 128: length bytes up to 127 copy n + 1 bytes, from 129 on repeat one
    let i = start, end = -1;
    while (i < s.length) { const b = s.charCodeAt(i); if (b === 128) { end = i + 1; break; } i += b < 128 ? b + 2 : 2; }
    this.spend(Math.min(end >= 0 ? end : i, s.length) - start);
    return end;
  }
  tagEnd(s, at) { // past the EI after an image's data and white space, or -1; a run of white space is read once (white)
    let i = at;
    const run = this.white;
    if (run && run.s === s && at >= run.from && at <= run.to) i = run.to;
    else { while (i < s.length && isWs(s.charCodeAt(i))) i++; this.spend(i - at); this.white = { s, from: at, to: i }; }
    this.spend(3);
    return s.startsWith('EI', i) && (i + 2 >= s.length || isWs(s.charCodeAt(i + 2))) ? i + 2 : -1;
  }
  breakLine(blank) { if (!this.out) return; this.tail = ''; this.out += blank ? '\n\n' : '\n'; }
  space() { if (this.out && !this.tail && !/\s/.test(this.out[this.out.length - 1])) this.tail = ' '; }
  show(st, bytes) {
    const font = st.font;
    if (!font) { if (bytes.length) this.doc.partial = true; return; } // text in a font that isn't there can't be read
    const { text, width, count, spaces } = font.decode(bytes, this.room - this.out.length - this.tail.length, this.budget);
    const trm = mul(st.tm, st.ctm), x = trm[4], y = trm[5], height = Math.abs(st.size) * Math.hypot(trm[2], trm[3]) || 1;
    if (this.pen && text) {
      const dy = Math.abs(y - this.pen.y), gap = x - this.pen.x;
      if (dy > height * 0.6) this.breakLine(dy > height * 2.2);
      else if (gap > height * (this.pen.known ? 0.15 : 0.6) || gap < -height) this.space(); // without real widths, only a clear jump
    }
    this.emit(text); st.tm = translate(st.tm, (width * st.size + st.tc * count + st.tw * spaces) * st.th);
    const end = mul(st.tm, st.ctm);
    if (text) this.pen = { x: end[4], y: end[5], known: font.known };
  }
  run(s, resources, ctm, depth = 0, seen = new Set()) {
    const doc = this.doc, lex = new Lexer(s, 0, s.length, doc), stack = [];
    lex.refs = false;
    const fonts = resources instanceof Map ? doc.resolve(resources.get('Font')) : null;
    const xobjects = resources instanceof Map ? doc.resolve(resources.get('XObject')) : null;
    let st = { ctm, tm: IDENTITY, lm: IDENTITY, font: null, size: 0, tc: 0, tw: 0, th: 1, tl: 0 }, args = [];
    for (let tok = lex.token(); tok !== null; tok = lex.token()) {
      if (typeof tok !== 'string' || tok === '[' || tok === '<<') {
        args.push(value(lex, tok));
        if (args.length > 64) { args.shift(); doc.partial = true; } // no operator takes more than a few
        continue;
      }
      if (++this.budget.ops > OPS_MAX) throw new Limit();
      const a = args; args = [];
      switch (tok) {
        // A q past 64 saved states is not kept, so its Q restores an older state, font included: partial.
        case 'q': if (stack.length < 64) stack.push({ ...st }); else doc.partial = true; break;
        case 'Q': if (stack.length) st = { ...stack.pop(), tm: st.tm, lm: st.lm }; break;
        case 'cm': if (matrix(a)) st.ctm = mul(a, st.ctm); break;
        case 'BT': st.tm = st.lm = IDENTITY; break;
        case 'Tf': st.font = fonts instanceof Map && a[0] instanceof Name ? doc.font(fonts.get(a[0].name)) : null; st.size = Number(a[1]) || 0; break;
        case 'Tc': st.tc = Number(a[0]) || 0; break;
        case 'Tw': st.tw = Number(a[0]) || 0; break;
        case 'Tz': st.th = (Number(a[0]) || 100) / 100; break;
        case 'TL': st.tl = Number(a[0]) || 0; break;
        case 'TD': st.tl = -(Number(a[1]) || 0); // falls through
        case 'Td': st.tm = st.lm = translate(st.lm, Number(a[0]) || 0, Number(a[1]) || 0); break;
        case 'Tm': if (matrix(a)) st.tm = st.lm = a; break;
        case 'Tj': if (a[0] instanceof Str) this.show(st, a[0].bytes); break;
        case '"': st.tw = Number(a[0]) || 0; st.tc = Number(a[1]) || 0; // falls through
        case "'": case 'T*':
          st.tm = st.lm = translate(st.lm, 0, -st.tl);
          if (tok !== 'T*' && a.at(-1) instanceof Str) this.show(st, a.at(-1).bytes);
          break;
        case 'TJ':
          for (const part of Array.isArray(a[0]) ? a[0] : []) {
            if (part instanceof Str) this.show(st, part.bytes);
            else if (typeof part === 'number') st.tm = translate(st.tm, (-part / 1000) * st.size * st.th);
          }
          break;
        case 'Do': {
          if (!(xobjects instanceof Map) || !(a[0] instanceof Name)) break;
          const ref = xobjects.get(a[0].name), e = doc.entry(ref);
          // A form drawn inside itself would never end. One nested past FORM_DEPTH is not read, and says so.
          if (!e || !(e.value instanceof Map) || nameOf(doc.resolve(e.value.get('Subtype'))) !== 'Form' || seen.has(ref.num)) break;
          if (depth >= FORM_DEPTH) { doc.partial = true; break; }
          const form = this.content(e);
          if (form === null) break;
          seen.add(ref.num);
          const own = doc.resolve(e.value.get('Resources')), m = matrix(doc.resolve(e.value.get('Matrix')));
          this.run(form, own instanceof Map ? own : resources, m ? mul(m, st.ctm) : st.ctm, depth + 1, seen);
          seen.delete(ref.num);
          break;
        }
        case 'BI': this.image(lex, resources); break;
      }
    }
  }
}
function contentEntries(doc, raw) {
  const found = (refs) => { const list = refs.map((r) => doc.entry(r)); if (list.some((e) => !e)) doc.partial = true; return list.filter(Boolean); };
  const list = raw instanceof Ref ? doc.entry(raw) : null;
  if (raw instanceof Ref && !list) doc.partial = true;
  if (list) return Array.isArray(list.value) ? found(list.value) : [list];
  return Array.isArray(raw) ? found(raw) : [];
}
function pdfText(buffer, { maxChars = 200000 } = {}) { // truncated: the text goes on past maxChars; partial: a cap left part unread
  const empty = { text: '', pages: 0, truncated: false, partial: false, encrypted: false };
  try {
    if (!Buffer.isBuffer(buffer) || buffer.indexOf('%PDF-') < 0 || buffer.indexOf('%PDF-') > 1024) return empty;
    const doc = new Doc(buffer), crypt = doc.security();
    if (crypt && crypt.locked) return { ...empty, encrypted: true };
    const pages = doc.pages(), budget = { ops: 0, glyphs: 0, bytes: 0 }, parts = [];
    let size = 0, truncated = false, partial = false;
    for (const p of pages) {
      if (size > maxChars) { truncated = true; break; }
      const page = new Page(doc, budget, maxChars - size + 1), chunks = []; // one more than fits: a page that fills it exactly isn't cut
      const load = () => { for (const e of contentEntries(doc, p.node.get('Contents'))) { const data = page.content(e); if (data) chunks.push(data); } };
      if (limited(load)) partial = true;
      // Content split over several streams is one stream: a split can fall between an operator's operands.
      if (limited(() => page.run(chunks.join('\n'), p.resources, IDENTITY))) { if (page.full) truncated = true; else partial = true; }
      const text = page.out.replace(/[ \t]+\n/g, '\n').trim();
      parts.push(text); size += text.length;
      if (truncated || partial) break;
    }
    let text = parts.filter(Boolean).join('\n\n').replace(/\u0000/g, '').replace(/\n{3,}/g, '\n\n');
    if (text.length > maxChars) { text = text.slice(0, maxChars); truncated = true; }
    return { text, pages: pages.length, truncated, partial: partial || doc.partial, encrypted: false };
  } catch (_) {
    return { ...empty, partial: true }; // the reader broke on this PDF: whatever it holds was not read
  }
}
const isPdf = (buffer) => Buffer.isBuffer(buffer) && buffer.slice(0, 1024).includes('%PDF-');
module.exports = { pdfText, isPdf, glyphText, parseCMap };
