'use strict';
// Team chat files (rich contract 3.5, 3.6, 4.6). Only paths chatPickFiles answered with can be staged by path, so a renderer
// can't make main read any other file. svc.host is the Electron side, which tests replace.
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { Transform, pipeline } = require('stream');
const wire = require('./wire');
const { filesDir, uploadsDir } = require('./store');
const { AccountError, errorDetails } = require('../account/client');
const { RISKY, safeName, markOfTheWeb } = require('../files');
const { ChatError, chatError } = wire;
const MiB = 1024 * 1024, FILE_BYTES_DEFAULT = 25 * MiB, PICK_TTL = 10 * 60 * 1000;
const HEADER_BYTES = 512 * 1024, THUMB_SIDE = 192, THUMB_RAW_MAX = 512 * 1024;
const IDLE_TIMEOUT = 60 * 1000; // a transfer that sends or receives nothing this long fails
const TRANSFERS = 3; // at once, uploads and downloads each
const VIEWS_MAX = 500, VIEW_SCHEME = 'rukoo-chat-file';
const VIEW_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']); // others are served as a download
// An agent's key (server AGENT_KEY) reads every channel its agent is in: a text file holding one gets agentKey, and the composer asks.
const AGENT_KEY = /rka_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}/, AGENT_KEYS = new RegExp(AGENT_KEY.source, 'g');
const KEY_MARK = '[agent key removed]', KEY_SCAN_MAX = 1 * MiB;
const NOT_TEXT = /^(image|audio|video)\/|^application\/(pdf|zip|gzip|x-7z-compressed|rtf|msword|vnd\.)/;
// Text for the key check and how to write it back (UTF-16 by BOM, else latin1); typed arrays, as the browser's Buffer is UTF-8 only.
function textOf(bytes) {
  const bom = bytes.subarray(0, 2);
  const units = (s, big) => {
    const out = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[2 * i + (big ? 1 : 0)] = c & 0xff; out[2 * i + (big ? 0 : 1)] = c >> 8; }
    return out;
  };
  const withBom = (body) => Buffer.concat([Buffer.from(bom), Buffer.from(body)]);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encode: (s) => withBom(units(s, false)) };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encode: (s) => withBom(units(s, true)) };
  if (bytes.subarray(0, 8192).includes(0)) return null;
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const encode = (s) => {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
    return Buffer.from(out);
  };
  return { text, encode };
}
const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', heic: 'image/heic',
  svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/vnd.microsoft.icon', pdf: 'application/pdf', txt: 'text/plain', log: 'text/plain', md: 'text/markdown',
  csv: 'text/csv', json: 'application/json', xml: 'application/xml', html: 'text/html', htm: 'text/html', ics: 'text/calendar', eml: 'message/rfc822',
  zip: 'application/zip', '7z': 'application/x-7z-compressed', gz: 'application/gzip', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm',
  mov: 'video/quicktime', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', rtf: 'application/rtf',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation'
};
function typeFromName(name) { return TYPES[path.extname(String(name || '')).slice(1).toLowerCase()] || 'application/octet-stream'; }
function nameOf(file) {
  let name = path.basename(String(file || '')).replace(/[\p{Cc}/\\]/gu, '_').trim();
  if (!name) name = 'file';
  const chars = Array.from(name);
  if (chars.length <= wire.limits.FILE_NAME) return name;
  const ext = Array.from(path.extname(name)).slice(0, 32);
  return chars.slice(0, wire.limits.FILE_NAME - ext.length).join('').trimEnd() + ext.join('');
}
function exifOrientation(tiff) {
  if (tiff.length < 8) return 1;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!le && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return 1;
  const u16 = (at) => (le ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at) => (le ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  if (u16(2) !== 42) return 1;
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.length) break;
    if (u16(at) === 0x0112) { const value = u16(at + 8); return value >= 1 && value <= 8 ? value : 1; }
  }
  return 1;
}
function jpegSize(b) {
  let orientation = 1, i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; } // markers without a length
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = b.readUInt16BE(i + 2);
    if (length < 2) return null;
    if (marker === 0xe1 && i + 10 <= b.length && b.toString('latin1', i + 4, i + 10) === 'Exif\0\0') {
      orientation = exifOrientation(b.subarray(i + 10, Math.min(b.length, i + 2 + length)));
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (i + 9 > b.length) return null;
      const height = b.readUInt16BE(i + 5), width = b.readUInt16BE(i + 7);
      return orientation >= 5 ? { width: height, height: width } : { width, height };
    }
    i += 2 + length;
  }
  return null;
}
const fits = (v) => Number.isSafeInteger(v) && v >= 1 && v <= 65535;
function imageInfo(b) {
  if (!b || b.length < 12) return null;
  let type = null, size = null;
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) {
    type = 'image/png';
    if (b.toString('latin1', 12, 16) === 'IHDR') size = { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  } else if (b.toString('latin1', 0, 6) === 'GIF87a' || b.toString('latin1', 0, 6) === 'GIF89a') {
    type = 'image/gif';
    size = { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  } else if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    type = 'image/webp';
    const chunk = b.toString('latin1', 12, 16);
    if (chunk === 'VP8 ' && b.length >= 30) size = { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    else if (chunk === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
      size = { width: 1 + (((b[22] & 0x3f) << 8) | b[21]), height: 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
    } else if (chunk === 'VP8X' && b.length >= 30) size = { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  } else if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) { type = 'image/jpeg'; size = jpegSize(b); }
  if (!type) return null;
  return size && fits(size.width) && fits(size.height) ? { type, ...size } : { type, width: null, height: null };
}
// An HTTP request of its own: no cookies, account headers, keep-alive or redirects. sink() runs in the tick the pipeline
// takes a 2xx body, so a file that can't be opened rejects.
function transfer(url, { method, headers = {}, body = null, sink = null, onChunk = null, limit = Infinity, signal }) {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false, onAbort = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (onAbort) signal.removeEventListener('abort', onAbort); // a signal that outlives the request keeps no listener of it
      fn(value);
    };
    const req = lib.request(u, { method, headers: { 'accept-encoding': 'identity', ...headers }, agent: false, timeout: IDLE_TIMEOUT }, (res) => {
      const status = res.statusCode;
      if (status >= 300 && status < 400) {
        res.resume();
        req.destroy();
        return finish(reject, new AccountError('server', status, 'redirect refused'));
      }
      const ok = status >= 200 && status < 300;
      if (ok && sink) {
        const out = sink();
        let got = 0;
        const meter = new Transform({
          transform(chunk, _encoding, done) {
            got += chunk.length;
            if (got > limit) return done(new AccountError('server', status, 'too long'));
            if (onChunk) onChunk(chunk);
            done(null, chunk);
          }
        });
        let failed = null; // an error of any of the three, the sink's included, ends all of them and rejects
        out.once('error', (err) => (failed = err));
        pipeline(res, meter, out, (err) => {
          if (!err) return finish(resolve, { status, json: null });
          req.destroy();
          finish(reject, err === failed || err.cancelled || err instanceof AccountError ? err : new AccountError('network', 0, err.message));
        });
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => { size += chunk.length; if (size > MiB) return req.destroy(); chunks.push(chunk); });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { json = null; }
        if (ok) return finish(resolve, { status, json });
        finish(reject, new AccountError((json && json.error) || 'server', status, json && json.message, errorDetails(json, res)));
      });
      res.on('error', (err) => finish(reject, new AccountError('network', 0, err.message)));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => finish(reject, err && err.cancelled ? err : new AccountError('network', 0, err && err.message)));
    if (signal) {
      if (signal.aborted) return req.destroy(cancelled());
      onAbort = () => req.destroy(cancelled());
      signal.addEventListener('abort', onAbort, { once: true });
    }
    if (!body) return req.end();
    body.on('data', (chunk) => { if (onChunk) onChunk(chunk); });
    body.on('error', (err) => req.destroy(err));
    // pipe() leaves the source open when the request ends early, which on Windows keeps a staged file from being deleted.
    req.once('close', () => body.destroy());
    body.pipe(req);
  });
}
function cancelled() { const err = new Error('cancelled'); err.cancelled = true; return err; }
function gate(n) {
  let running = 0;
  const waiting = [];
  const next = () => {
    if (running >= n || !waiting.length) return;
    running += 1;
    const { fn, resolve, reject, signal, drop } = waiting.shift();
    if (signal) signal.removeEventListener('abort', drop);
    Promise.resolve().then(fn).then(resolve, reject).finally(() => { running -= 1; next(); });
  };
  return (fn, signal = null) => new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(cancelled());
    const job = { fn, resolve, reject, signal, drop: null };
    if (signal) {
      job.drop = () => { const at = waiting.indexOf(job); if (at >= 0) waiting.splice(at, 1); reject(cancelled()); };
      signal.addEventListener('abort', job.drop, { once: true });
    }
    waiting.push(job);
    next();
  });
}
async function hashAndKeep(file, keep) {
  const hash = crypto.createHash('sha256'), chunks = [];
  let kept = 0, size = 0;
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk);
    size += chunk.length;
    if (kept < keep) { const part = chunk.subarray(0, keep - kept); chunks.push(part); kept += part.length; }
  }
  return { sha256: hash.digest('hex'), size, head: Buffer.concat(chunks, kept) };
}
const sha256Of = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function holdsKey(bytes) { const read = textOf(bytes); return Boolean(read && AGENT_KEY.test(read.text)); }
const removeQuietly = (file) => fsp.rm(file, { force: true }).catch(() => {});
async function stageBytes(store, bytes) {
  const dir = uploadsDir(store.file);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, crypto.randomBytes(16).toString('hex'));
  await fsp.writeFile(file, bytes);
  return file;
}
const stagedKey = (ws, room, root) => `${ws}\n${room}\n${root || ''}`;
const stagedEntry = (ws, c, root, fields) => ({
  stage: wire.localId(), key: stagedKey(ws, c, root), ws, conversation: c, root: root || null, width: null, height: null, loaded: 0, file: null,
  error: null, thumb: null, expiresAt: null, path: null, temp: false, sha256: null, put: null, abort: null, gone: false, ...fields
});
class Files {
  static METHODS = {
    chatPickFiles: (svc) => svc.files.pick(), chatStage: (svc, ws, c, root, source) => svc.files.stage(ws, c, root, source),
    chatUnstage: (svc, stage) => svc.files.unstage(stage), chatRetryStage: (svc, stage) => svc.files.retry(stage),
    chatRedactStaged: (svc, stage) => svc.files.redactKeys(stage), chatStaged: (svc, ws, c, root) => svc.files.list(ws, c, root),
    chatFile: (svc, ws, c, file, action) => svc.files.file(ws, c, file, action)
  };
  constructor(svc) {
    Object.assign(this, {
      svc, staged: new Map(), picked: new Map(), views: new Map(), downloads: new Map(), verified: new Set(), landing: new Set(), emits: new Map()
    });
    this.uploads = gate(TRANSFERS);
    this.fetches = gate(TRANSFERS);
    this.session = new AbortController(); // aborts when the session ends: waiting downloads go, running ones stop
    this.closed = false;
  }
  get host() { return this.svc.host || {}; }
  get cacheMax() { return this.svc.timing.fileCacheMax || 1024 * MiB; }
  store() { if (!this.svc.store) throw new ChatError('signed_out'); return this.svc.store; }
  dir() { return filesDir(this.store().file); }
  room(ws, c) {
    const store = this.store(), row = store.getWs(ws);
    if (!row) throw new ChatError('not_found', { scope: 'workspace' });
    if (row.state === 'quarantined') throw new ChatError('paused');
    if (row.state === 'upgrade') throw new ChatError('upgrade_required');
    const room = store.getRoom(ws, c);
    if (!room) throw new ChatError('not_found', { scope: 'conversation' });
    return { ws: row, room };
  }
  fileLimit(wsRow) {
    let limits = null;
    try { limits = wsRow && wsRow.limits ? JSON.parse(wsRow.limits) : null; } catch (_) { limits = null; }
    if (limits && Number.isSafeInteger(limits.fileBytes) && limits.fileBytes > 0) return limits.fileBytes;
    const info = this.svc.filesInfo();
    if (info && Number.isSafeInteger(info.maxBytes) && info.maxBytes > 0) return info.maxBytes;
    return FILE_BYTES_DEFAULT;
  }
  // A transfer link may point only at the account server's origin or the files origin /v1/info advertises.
  origins() {
    const out = new Set();
    try { out.add(new URL(this.svc.server).origin); } catch (_) {}
    const info = this.svc.filesInfo();
    if (info && typeof info.origin === 'string' && info.origin) {
      try { const u = new URL(info.origin); if (u.protocol === 'https:' || u.protocol === 'http:') out.add(u.origin); } catch (_) {}
    }
    return out;
  }
  allowedLink(url) {
    try {
      const u = new URL(url);
      return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && this.origins().has(u.origin);
    } catch (_) { return false; }
  }
  serverNow() { return this.svc.now() + (this.svc.clock() ?? 0); }
  view(entry) {
    return {
      stage: entry.stage, ws: entry.ws, conversation: entry.conversation, root: entry.root, name: entry.name, type: entry.type, size: entry.size,
      width: entry.width ?? null, height: entry.height ?? null, state: entry.state, loaded: entry.loaded, file: entry.file, error: entry.error,
      thumb: entry.thumb, expiresAt: entry.expiresAt, agentKey: entry.agentKey === true
    };
  }
  entries(ws, c, root) { const key = stagedKey(ws, c, root); return [...this.staged.values()].filter((e) => e.key === key); }
  list(ws, c, root) { this.room(ws, c); return this.entries(ws, c, root).map((e) => this.view(e)); }
  emit(entry, { progress = false } = {}) {
    const key = entry.key;
    let e = this.emits.get(key);
    if (!e) { e = { last: -Infinity, timer: null }; this.emits.set(key, e); }
    const send = () => {
      e.timer = null;
      e.last = this.svc.now();
      this.svc.emitChat({ kind: 'staged', ws: entry.ws, conversation: entry.conversation, root: entry.root, staged: this.entries(entry.ws, entry.conversation, entry.root).map((x) => this.view(x)) });
    };
    const wait = e.last + 100 - this.svc.now();
    if (!progress || wait <= 0) { if (e.timer) this.svc.timers.clearTimeout(e.timer); return send(); }
    if (!e.timer) e.timer = this.svc.timers.setTimeout(send, wait);
  }
  async pick() {
    if (typeof this.host.pickFiles !== 'function') return [];
    const paths = (await this.host.pickFiles()) || [];
    const out = [], until = this.svc.now() + PICK_TTL;
    for (const p of paths) {
      try {
        const stat = await fsp.stat(p);
        if (!stat.isFile()) continue;
        this.picked.set(p, until);
        const name = nameOf(p);
        out.push({ path: p, name, size: stat.size, type: typeFromName(name) });
      } catch (_) {} // Gone between the dialog and now.
    }
    return out;
  }
  async stage(ws, c, root, source) {
    const svc = this.svc;
    const { ws: wsRow } = this.room(ws, c);
    if (!svc.capabilities().includes('files')) throw new ChatError('files_off');
    if (this.entries(ws, c, root).length >= wire.limits.ATTACHMENTS_MAX) throw new ChatError('invalid', { field: 'attachments' });
    const limit = this.fileLimit(wsRow), epoch = svc.epoch;
    let file, name, type, size;
    let temp = false;
    if (source.path !== undefined) {
      const until = this.picked.get(source.path);
      if (!until || until < svc.now()) throw new ChatError('invalid', { field: 'path' });
      let stat;
      try { stat = await fsp.stat(source.path); } catch (err) { throw new ChatError('unreadable', { cause: err }); }
      if (!stat.isFile()) throw new ChatError('unreadable');
      file = source.path; name = nameOf(file); type = typeFromName(name); size = stat.size;
    } else { name = source.name; type = source.type || typeFromName(name); size = source.bytes.byteLength; }
    if (size < 1) throw new ChatError('invalid', { field: 'size' });
    if (size > limit) throw new ChatError('too_large', { limit: 'fileBytes', status: 413 });
    if (source.path === undefined) { file = await stageBytes(this.store(), source.bytes); temp = true; svc.guard(epoch); }
    if (this.entries(ws, c, root).length >= wire.limits.ATTACHMENTS_MAX) { // another attach may have filled the list meanwhile
      if (temp) await removeQuietly(file);
      throw new ChatError('invalid', { field: 'attachments' });
    }
    const entry = stagedEntry(ws, c, root, { name, type, size, state: 'measuring', epoch, path: file, temp });
    this.staged.set(entry.stage, entry);
    this.emit(entry);
    this.run(entry);
    return this.view(entry);
  }
  async run(entry) {
    const svc = this.svc;
    try {
      if (!entry.sha256) await this.measure(entry);
      if (entry.gone) return;
      Object.assign(entry, { state: 'uploading', loaded: 0 });
      this.emit(entry);
      await this.uploads(() => (entry.gone ? null : this.upload(entry)));
      if (entry.gone) return;
      Object.assign(entry, { state: 'ready', loaded: entry.size });
      this.emit(entry);
    } catch (err) {
      if (entry.gone || svc.isStale(err) || (err && err.cancelled) || entry.epoch !== svc.epoch) return;
      const e = chatError(err);
      // A file that changed on disk since it was measured is measured again by Retry.
      if (e.code === 'invalid' && (e.field === 'sha256' || e.field === 'size')) entry.sha256 = null;
      Object.assign(entry, { state: 'failed', error: wire.isInternal(e.code) ? 'server' : e.code, abort: null });
      this.emit(entry);
    }
  }
  async measure(entry) {
    let digest;
    const text = !NOT_TEXT.test(entry.type);
    try {
      digest = await hashAndKeep(entry.path, text ? KEY_SCAN_MAX + 1 : HEADER_BYTES);
    } catch (err) { throw new ChatError('unreadable', { cause: err }); }
    if (entry.gone) return;
    if (digest.size < 1) throw new ChatError('unreadable');
    Object.assign(entry, { size: digest.size, sha256: digest.sha256 });
    entry.agentKey = text && digest.size <= KEY_SCAN_MAX && holdsKey(digest.head);
    const image = imageInfo(digest.head.subarray(0, HEADER_BYTES));
    if (image) {
      entry.type = image.type;
      let size = image.width ? { width: image.width, height: image.height } : null;
      if (!size && typeof this.host.imageSize === 'function') { try { size = this.host.imageSize(entry.path); } catch (_) { size = null; } }
      if (size && fits(size.width) && fits(size.height)) Object.assign(entry, { width: size.width, height: size.height });
      entry.thumb = await this.thumbnail(entry, image.type);
    }
  }
  async redactKeys(stage) {
    const entry = this.staged.get(stage);
    if (!entry) throw new ChatError('not_found');
    if (!['ready', 'failed'].includes(entry.state) || entry.size > KEY_SCAN_MAX || NOT_TEXT.test(entry.type)) throw new ChatError('invalid', { field: 'stage' });
    if (!entry.path || !entry.sha256) throw new ChatError(entry.path ? 'file_changed' : 'file_gone', { field: 'stage' });
    const epoch = this.svc.epoch;
    let bytes;
    try { bytes = await fsp.readFile(entry.path); } catch (err) { throw new ChatError('file_gone', { field: 'stage', cause: err }); }
    this.svc.guard(epoch);
    if (bytes.length !== entry.size || sha256Of(bytes) !== entry.sha256) throw new ChatError('file_changed', { field: 'stage' });
    const read = textOf(bytes);
    if (!read || !AGENT_KEY.test(read.text)) { entry.agentKey = false; this.emit(entry); return this.view(entry); }
    const copy = read.encode(read.text.replace(AGENT_KEYS, KEY_MARK));
    const file = await stageBytes(this.store(), copy);
    this.svc.guard(epoch);
    if (entry.gone || this.staged.get(stage) !== entry || !['ready', 'failed'].includes(entry.state)) {
      await removeQuietly(file);
      throw new ChatError('invalid', { field: 'stage' });
    }
    this.cancelOnServer(entry);
    if (entry.temp) removeQuietly(entry.path);
    // agentKey stays until the copy is measured: only a copy without the key takes the file's place.
    Object.assign(entry, { path: file, temp: true, size: copy.length, sha256: null, file: null, put: null, expiresAt: null, state: 'measuring', loaded: 0, error: null, epoch: this.svc.epoch });
    this.emit(entry);
    this.run(entry);
    return this.view(entry);
  }
  async thumbnail(entry, type) {
    if (typeof this.host.thumbnail === 'function') {
      try {
        const url = await this.host.thumbnail(entry.path, THUMB_SIDE);
        if (typeof url === 'string' && /^data:image\/(png|jpeg);base64,/.test(url)) return url;
      } catch (_) {} // nativeImage can't read it; GIF and WebP below.
    }
    if ((type === 'image/gif' || type === 'image/webp') && entry.size <= THUMB_RAW_MAX) {
      try { return `data:${type};base64,${(await fsp.readFile(entry.path)).toString('base64')}`; } catch (_) { return null; }
    }
    return null;
  }
  async upload(entry) {
    for (let attempt = 0; ; attempt++) {
      if (!entry.file || !entry.put || entry.put.expiresAt <= this.serverNow() + 5000) await this.reserve(entry);
      if (entry.gone) return;
      try { await this.put(entry); return; } catch (raw) {
        if (raw && raw.cancelled) throw raw;
        const err = chatError(raw);
        if (attempt === 0 && (err.code === 'expired' || err.code === 'invalid_state')) {
          this.cancelOnServer(entry);
          Object.assign(entry, { file: null, put: null });
          continue;
        }
        throw err;
      }
    }
  }
  async reserve(entry) {
    const svc = this.svc, epoch = svc.epoch;
    if (entry.file) this.cancelOnServer(entry);
    const body = { name: entry.name, type: entry.type, size: entry.size, sha256: entry.sha256 };
    if (entry.width && entry.height && entry.type.startsWith('image/')) Object.assign(body, { width: entry.width, height: entry.height });
    const answer = wire.checkReserve(await svc.call(entry.ws, 'POST', `/conversations/${entry.conversation}/uploads`, body, { retry: true }));
    svc.guard(epoch);
    Object.assign(entry, { file: answer.upload.id, expiresAt: answer.upload.expiresAt, put: answer.put });
    if (entry.gone) this.cancelOnServer(entry);
  }
  async put(entry) {
    const svc = this.svc, epoch = svc.epoch;
    if (!this.allowedLink(entry.put.url)) throw new ChatError('server', { where: 'put.url' });
    const controller = new AbortController();
    entry.abort = () => controller.abort();
    entry.loaded = 0;
    try {
      const res = await transfer(entry.put.url, {
        method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'content-length': String(entry.size), accept: 'application/json' },
        body: fs.createReadStream(entry.path, { start: 0, end: entry.size - 1 }), signal: controller.signal,
        onChunk: (chunk) => {
          entry.loaded = Math.min(entry.size, entry.loaded + chunk.length);
          if (!entry.gone) this.emit(entry, { progress: true });
        }
      });
      svc.guard(epoch);
      const answer = wire.checkUploaded(res.json);
      if (answer.upload.id !== entry.file) throw new ChatError('server', { where: 'uploaded.upload.id' });
    } finally { entry.abort = null; }
  }
  cancelOnServer(entry) {
    const file = entry.file;
    if (!file || !this.svc.store) return;
    this.svc.call(entry.ws, 'DELETE', `/conversations/${entry.conversation}/uploads/${file}`).catch(() => {});
  }
  forgetEntry(entry, { cancel }) {
    entry.gone = true;
    this.staged.delete(entry.stage);
    if (entry.abort) entry.abort();
    if (cancel) this.cancelOnServer(entry);
    if (entry.temp && entry.path) removeQuietly(entry.path);
  }
  unstage(stage) {
    const entry = this.staged.get(stage);
    if (!entry) return true;
    this.forgetEntry(entry, { cancel: true });
    const store = this.svc.store;
    if (store && entry.file) {
      try {
        const draft = store.getDraft(entry.ws, entry.conversation, entry.root);
        if (draft && draft.attachments.some((f) => f.id === entry.file)) {
          store.putDraft(entry.ws, entry.conversation, entry.root, { ...draft, attachments: draft.attachments.filter((f) => f.id !== entry.file) });
        }
      } catch (err) { this.svc.hookFailed(err); }
    }
    this.emit(entry);
    return true;
  }
  retry(stage) {
    const entry = this.staged.get(stage);
    if (!entry) throw new ChatError('not_found');
    if (entry.state !== 'failed') return this.view(entry);
    if (!entry.path) throw new ChatError('invalid', { field: 'stage' });
    Object.assign(entry, { error: null, loaded: 0, state: entry.sha256 ? 'uploading' : 'measuring', epoch: this.svc.epoch });
    this.emit(entry);
    this.run(entry);
    return this.view(entry);
  }
  forSend(ws, c, root, ids) {
    if (!ids.length) return [];
    if (!this.svc.capabilities().includes('files')) throw new ChatError('files_off');
    const ready = new Map();
    for (const e of this.entries(ws, c, root)) if (e.state === 'ready' && e.file) ready.set(e.file, e);
    const draft = this.svc.store.getDraft(ws, c, root);
    const kept = new Map((draft ? draft.attachments : []).filter((f) => !(f.expiresAt <= this.serverNow())).map((f) => [f.id, f]));
    return ids.map((id) => {
      const e = ready.get(id);
      if (e) return fileOf(e);
      const f = kept.get(id);
      if (f) return fileOf(f);
      throw new ChatError('invalid', { field: 'attachments' });
    });
  }
  consume(ws, c, root, ids) {
    if (!ids.length) return;
    let any = null;
    for (const e of this.entries(ws, c, root)) { if (!e.file || !ids.includes(e.file)) continue; this.forgetEntry(e, { cancel: false }); any = e; }
    if (any) this.emit(any);
  }
  restore(ws, c, root, attachments) {
    const list = Array.isArray(attachments) ? attachments : [];
    const now = this.serverNow();
    const expired = (f) => Number.isSafeInteger(f.expiresAt) && f.expiresAt <= now;
    let changed = null;
    for (const e of this.entries(ws, c, root)) { if (e.state !== 'ready' || !expired(e)) continue; this.forgetEntry(e, { cancel: false }); changed = e; }
    const kept = list.filter((f) => !expired(f));
    const have = new Set(this.entries(ws, c, root).map((e) => e.file).filter(Boolean));
    for (const f of kept) {
      if (have.has(f.id)) continue;
      const entry = stagedEntry(ws, c, root, { // agentKey: the scan's answer from when it was attached; the bytes aren't here
        name: f.name, type: f.type, size: f.size, width: f.width ?? null, height: f.height ?? null, state: 'ready', loaded: f.size, file: f.id,
        expiresAt: f.expiresAt ?? null, agentKey: f.agentKey === true, epoch: this.svc.epoch
      });
      this.staged.set(entry.stage, entry);
      changed = entry;
    }
    if (changed) this.emit(changed);
    return { attachments: kept, expired: list.length - kept.length };
  }
  async file(ws, c, fileId, action) {
    this.room(ws, c);
    const local = await this.fetch(ws, c, fileId);
    if (action === 'view') return { url: this.viewLink(ws, c, fileId, local) };
    if (action === 'save') return this.saveAs(local);
    if (RISKY.test(safeName(local.name))) {
      const choice = typeof this.host.askRisky === 'function' ? await this.host.askRisky(safeName(local.name)) : 'cancel';
      return choice === 'save' ? this.saveAs(local) : false;
    }
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rukoo-chat-'));
    const copy = path.join(dir, safeName(local.name));
    await fsp.copyFile(local.path, copy);
    markOfTheWeb(copy);
    if (typeof this.host.openPath !== 'function') return true;
    const err = await this.host.openPath(copy);
    if (err) throw new ChatError('server', { cause: new Error(String(err)) });
    return true;
  }
  async saveAs(local) {
    if (typeof this.host.saveDialog !== 'function') return false;
    const target = await this.host.saveDialog(safeName(local.name));
    if (!target) return false;
    await fsp.copyFile(local.path, target);
    markOfTheWeb(target);
    return true;
  }
  viewLink(ws, room, file, local) {
    const token = crypto.randomBytes(18).toString('base64url');
    this.views.set(token, { ws, room, file, path: local.path, type: local.type, name: local.name, sha256: local.sha256, epoch: this.svc.epoch });
    while (this.views.size > VIEWS_MAX) this.views.delete(this.views.keys().next().value);
    return `${VIEW_SCHEME}://view/${token}`;
  }
  // What main.js serves for a view link: the link's own file must still be cached, of the same room and digest.
  serve(url) {
    let u;
    try { u = new URL(url); } catch (_) { return null; }
    if (u.protocol !== `${VIEW_SCHEME}:` || u.hostname !== 'view') return null;
    const token = u.pathname.replace(/^\/+/, ''), v = this.views.get(token);
    if (!v || v.epoch !== this.svc.epoch || !this.svc.store) return null;
    const row = this.svc.store.getCachedFile(v.ws, v.file);
    if (!row || row.room !== v.room || row.sha256 !== v.sha256 || !fs.existsSync(v.path)) return null;
    return { path: v.path, type: VIEW_TYPES.has(v.type) ? v.type : 'application/octet-stream', name: v.name };
  }
  fetch(ws, c, fileId) {
    const key = `${ws}\n${c}\n${fileId}`;
    const running = this.downloads.get(key);
    if (running && running.epoch === this.svc.epoch) return running.promise;
    const entry = { epoch: this.svc.epoch, promise: null };
    entry.promise = this.fetchOnce(ws, c, fileId).finally(() => { if (this.downloads.get(key) === entry) this.downloads.delete(key); });
    this.downloads.set(key, entry);
    return entry.promise;
  }
  // The cache answers alone only for a file of a live cached message of the room. A download is kept only when the grant
  // and that message survived meanwhile; else not_found, as the removal's cleanup may have run before its row existed.
  async fetchOnce(ws, c, fileId) {
    const svc = this.svc, epoch = svc.epoch, session = this.session.signal;
    const store = this.store(), dir = this.dir(), grant = store.getRoom(ws, c).grantId;
    const known = store.messageWithFile(ws, c, fileId), row = store.getCachedFile(ws, fileId);
    if (row) {
      const local = path.join(dir, row.sha256);
      if (!(await this.intact(local, row.size, row.sha256))) store.deleteCachedFile(ws, fileId);
      else if (known && row.room === c && row.message === known.message && svc.epoch === epoch && svc.store === store) {
        // Read again after the disk check: the hit holds only while the grant, the live message and the row stay.
        const r = store.getRoom(ws, c), holder = store.messageWithFile(ws, c, fileId), again = store.getCachedFile(ws, fileId);
        if (r && r.grantId === grant && holder && holder.message === known.message && again && again.room === c && again.message === row.message && again.sha256 === row.sha256) {
          store.touchCachedFile(ws, fileId);
          return { path: local, name: row.name, type: row.type, size: row.size, sha256: row.sha256 };
        }
      }
    }
    for (let attempt = 0; ; attempt++) {
      const link = wire.checkDownload(await svc.call(ws, 'POST', `/conversations/${c}/files/${fileId}/download`, undefined, { retry: true }));
      svc.guard(epoch);
      if (!this.allowedLink(link.url)) throw new ChatError('server', { where: 'download.url' });
      if (link.size > this.cacheMax) throw new ChatError('too_large', { status: 413 });
      this.landing.add(link.sha256);
      let kept = false, landed = false;
      try {
        if (!(await this.intact(path.join(dir, link.sha256), link.size, link.sha256))) {
          try { await this.fetches(() => this.download(link, dir, session), session); landed = true; } catch (raw) {
            svc.guard(epoch);
            const err = chatError(raw);
            if (attempt === 0 && err.code === 'expired') continue; // the 60-second link ran out on the way: a fresh one, once
            throw err;
          }
        }
        if (svc.epoch !== epoch || svc.store !== store) {
          // The session ended while the file came: its cache is wiped, so a file this download put there goes too.
          if (landed) { this.landing.delete(link.sha256); await this.unland(dir, link.sha256); }
          svc.guard(epoch);
          throw new ChatError('signed_out');
        }
        kept = store.tx(() => {
          const r = store.getRoom(ws, c);
          if (!r || r.grantId !== grant) return false;
          const holder = store.messageWithFile(ws, c, fileId);
          if (known && (!holder || holder.message !== known.message)) return false;
          store.putCachedFile({ ws, room: c, file: fileId, message: holder ? holder.message : null, sha256: link.sha256, size: link.size, name: link.name, type: link.type });
          return true;
        });
      } finally { this.landing.delete(link.sha256); }
      if (!kept) { this.sweep(); throw new ChatError('not_found'); }
      this.verified.add(link.sha256);
      this.trim();
      return { path: path.join(dir, link.sha256), name: link.name, type: link.type, size: link.size, sha256: link.sha256 };
    }
  }
  async intact(file, size, sha256) {
    try {
      const stat = await fsp.stat(file);
      if (stat.size !== size) return false;
      if (this.verified.has(sha256)) return true;
      const digest = await hashAndKeep(file, 0);
      if (digest.sha256 !== sha256) return false;
      this.verified.add(sha256);
      return true;
    } catch (_) { return false; }
  }
  // A download of an ended session stays only when the open session keeps or is landing the same bytes in the same folder.
  async unland(dir, sha256) {
    const store = this.svc.store;
    if (store && filesDir(store.file) === dir && (store.hasCachedSha(sha256) || this.landing.has(sha256))) return;
    await removeQuietly(path.join(dir, sha256));
  }
  async download(link, dir, signal = null) {
    if (signal && signal.aborted) throw cancelled();
    await fsp.mkdir(dir, { recursive: true });
    const target = path.join(dir, link.sha256);
    const part = path.join(dir, `.${crypto.randomBytes(8).toString('hex')}.part`);
    const hash = crypto.createHash('sha256');
    let size = 0, sink = null;
    try {
      await transfer(link.url, {
        method: 'GET', headers: { accept: '*/*' }, sink: () => (sink = fs.createWriteStream(part)), limit: link.size, signal,
        onChunk: (chunk) => { hash.update(chunk); size += chunk.length; }
      });
      if (size !== link.size || hash.digest('hex') !== link.sha256) throw new ChatError('server', { where: 'download.sha256' });
      await fsp.rename(part, target);
    } catch (err) {
      // The part goes once the stream let go of it (Windows won't delete an open file).
      if (sink) await new Promise((resolve) => (sink.closed ? resolve() : (sink.once('close', resolve), sink.destroy())));
      await removeQuietly(part);
      throw err;
    }
  }
  trim() {
    const store = this.svc.store;
    if (!store) return;
    const files = store.cachedFiles();
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const f of files) { if (total <= this.cacheMax) break; store.forgetCachedSha(f.sha256); total -= f.size; }
    this.sweep();
  }
  sweep() {
    const store = this.svc.store;
    if (!store) return;
    let names;
    const dir = this.dir();
    try { names = fs.readdirSync(dir); } catch (_) { return; }
    for (const name of names) {
      if ((name.endsWith('.part') && this.downloads.size) || this.landing.has(name)) continue;
      if (wire.patterns.SHA256.test(name) && store.hasCachedSha(name)) continue;
      try { fs.rmSync(path.join(dir, name), { force: true, recursive: true }); } catch (_) {} // Held; the next sweep tries again.
      this.verified.delete(name);
    }
  }
  onOpened() {
    this.sweep();
    const store = this.svc.store;
    if (!store) return;
    try { fs.rmSync(uploadsDir(store.file), { recursive: true, force: true }); } catch (_) {}
  }
  onRemoved(ws, room, ids) {
    const store = this.svc.store;
    if (!store || !Array.isArray(ids) || !ids.length) return;
    if (store.dropCachedFilesOf(ws, ids)) this.sweep();
  }
  onEvicted(ws, room) {
    for (const e of [...this.staged.values()]) if (e.ws === ws && e.conversation === room) this.forgetEntry(e, { cancel: false });
    this.sweep();
  }
  onWorkspaceGone(ws) {
    for (const e of [...this.staged.values()]) if (e.ws === ws) this.forgetEntry(e, { cancel: false });
    for (const [token, v] of this.views) if (v.ws === ws) this.views.delete(token);
    this.sweep();
  }
  clear() {
    this.session.abort();
    this.session = new AbortController();
    for (const e of [...this.staged.values()]) this.forgetEntry(e, { cancel: false });
    for (const e of this.emits.values()) if (e.timer) this.svc.timers.clearTimeout(e.timer);
    for (const m of [this.emits, this.picked, this.views, this.verified]) m.clear();
  }
  close() { this.closed = true; this.clear(); }
}
function fileOf(f) {
  const out = { id: f.file || f.id, name: f.name, type: f.type, size: f.size };
  if (f.width && f.height) Object.assign(out, { width: f.width, height: f.height });
  return out;
}
module.exports = { Files, imageInfo, typeFromName, nameOf, transfer, VIEW_SCHEME, VIEW_TYPES };
