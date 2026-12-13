'use strict';
// Short-lived links to meeting media (RUK-110), served from Rukoo Voice over the bridge. A token is an HMAC-signed payload
// under a per-process key, bound to agent, listener, caller and MCP token, checked on every fetch and piece; never logged.
const crypto = require('crypto');
const { Limiter, peerOf } = require('./phonehost');
const { isMeetingId, MEDIA_ID, MEDIA_READ_MAX } = require('../voice/protocol');
const MEDIA_LINK_TTL_MS = 5 * 60 * 1000; const READ_CHUNK = MEDIA_READ_MAX; const PREPARE_WAIT_MS = 120 * 1000;
const VIDEO_END_WAIT_MS = 15 * 1000; // how long issuing waits for Voice to cut a video, so to_seconds can say where it ends
const STREAM_MAX_MS = 15 * 60 * 1000; // a download that started before expiry ends at the latest this long after it
const MAX_STREAMS = 3; const REQUESTS_PER_MINUTE = 60; const BAD_TOKENS_PER_MINUTE = 20; const BLOCK_MS = 5 * 60 * 1000; const MINUTE = 60 * 1000;
const POLL_FIRST_MS = 250; const POLL_MAX_MS = 1000; // media.open polls every 250 ms at first, then up to once a second
const TIMER_MAX = 2 ** 31 - 1; // setTimeout takes at most this; anything longer fires at once
const TYPES = { audio: 'audio/wav', frame: 'image/jpeg', video: 'video/mp4' };
const EXTENSIONS = { audio: 'wav', frame: 'jpg', video: 'mp4' };
const PATH = /^\/media\/v1\/([A-Za-z0-9_-]{20,600})\.([A-Za-z0-9_-]{43})(\/[^/]*)?$/;
const TOKEN = /^([A-Za-z0-9_-]{20,600})\.([A-Za-z0-9_-]{43})$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const SIGN_PREFIX = 'rukoo-media-v1.';
const VOICE_OFFLINE = [503, 'voice-offline', { 'Retry-After': '10' }];
const OPEN_FAILED = {
  preparing: [503, 'preparing', { 'Retry-After': '15' }], not_found: [404, 'gone'], not_available: [404, 'gone'], bad_request: [400, 'bad-request'],
  unknown_command: [501, 'voice-too-old'], offline: VOICE_OFFLINE, timeout: VOICE_OFFLINE
};
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isLoopback = (ip) => /^127\./.test(ip) || ip === '::1';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function mediaFileName({ meeting, kind, start, end }) {
  const from = Math.floor(start / 1000);
  const range = end === null || end === undefined ? `${from}` : `${from}-${Math.ceil(end / 1000)}`;
  return `${meeting}-${kind}-${range}.${EXTENSIONS[kind]}`;
}
function parseRange(header, size) {
  if (typeof header !== 'string' || !header.trim()) return null;
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') { const n = Number(m[2]); return n === 0 || size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - n), end: size - 1 }; }
  const start = Number(m[1]);
  if (start >= size) return 'unsatisfiable';
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  return end < start ? 'unsatisfiable' : { start, end };
}
function validPayload(p) {
  return isObj(p) && isMeetingId(p.m) && Object.hasOwn(TYPES, p.k) && Number.isSafeInteger(p.s) && p.s >= 0 && (p.e === null || (Number.isSafeInteger(p.e) && p.e >= p.s)) &&
    Number.isFinite(p.x) && typeof p.a === 'string' && typeof p.r === 'boolean' && (p.p === null || typeof p.p === 'string') && (p.t === null || typeof p.t === 'string');
}
function fail(req, res, status, code, extra = {}) {
  if (res.headersSent) return res.destroy();
  const body = JSON.stringify({ error: code });
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body), ...extra });
  return res.end(req.method === 'HEAD' ? undefined : body);
}
function drained(res) {
  return new Promise((resolve) => {
    const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
    res.on('drain', done);
    res.on('close', done);
  });
}
class MediaLinks {
  constructor({
    voice = () => null, canRead = () => true, agentAllowed = () => true, tokenLive = () => false, endpoint = () => null, now = Date.now, ttlMs = MEDIA_LINK_TTL_MS,
    prepareWaitMs = PREPARE_WAIT_MS, videoEndWaitMs = VIDEO_END_WAIT_MS, streamMaxMs = STREAM_MAX_MS, maxStreams = MAX_STREAMS, log = () => {}
  } = {}) {
    Object.assign(this, { voice, canRead, agentAllowed, tokenLive, endpoint, now, ttlMs, prepareWaitMs, videoEndWaitMs, streamMaxMs, maxStreams, log });
    Object.assign(this, { key: crypto.randomBytes(32), streams: 0, requests: new Limiter(REQUESTS_PER_MINUTE, MINUTE, now), badTokens: new Limiter(BAD_TOKENS_PER_MINUTE, MINUTE, now) });
    Object.assign(this, { blocked: new Map(), swept: 0 });
  }
  sign(body) { return crypto.createHmac('sha256', this.key).update(SIGN_PREFIX + body).digest('base64url'); }
  // 22 characters of an HMAC of the token's hash: names the token without carrying anything that could stand in for it.
  bindOf(tokenHash) { return crypto.createHmac('sha256', this.key).update(`tok${tokenHash}`).digest('base64url').slice(0, 22); }
  // peer null: only loopback on the local listener may fetch. tokenHash null: a call from inside Rukoo, which no token revokes.
  issue({ agent, remote = false, peer = null, tokenHash = null, meeting, kind, start, end = null }) {
    if (!isMeetingId(meeting) || !Object.hasOwn(TYPES, kind) || !Number.isSafeInteger(start) || start < 0) throw new TypeError('invalid media link');
    if (end !== null && (!Number.isSafeInteger(end) || end < start)) throw new TypeError('invalid media link end');
    const at = this.endpoint(Boolean(remote));
    if (!at || !at.host || !at.port) return null;
    const x = this.now() + this.ttlMs;
    const payload = {
      v: 1, m: meeting, k: kind, s: start, e: end, x, a: String(agent), r: Boolean(remote), p: typeof peer === 'string' && peer ? peer : null,
      t: typeof tokenHash === 'string' && tokenHash ? this.bindOf(tokenHash) : null, n: crypto.randomBytes(8).toString('base64url')
    };
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const name = mediaFileName({ meeting, kind, start, end });
    const host = String(at.host).includes(':') ? `[${at.host}]` : at.host;
    return { url: `http://${host}:${at.port}/media/v1/${body}.${this.sign(body)}/${name}`, expiresAt: x, name };
  }
  verify(token) {
    const m = TOKEN.exec(String(token || ''));
    if (!m) return null;
    const want = Buffer.from(this.sign(m[1]), 'utf8');
    const got = Buffer.from(m[2], 'utf8');
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    try { const payload = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); return isObj(payload) ? payload : null; } catch (_) { return null; }
  }
  sweep() {
    const t = this.now();
    if (t - this.swept < MINUTE) return;
    this.swept = t;
    this.requests.prune();
    this.badTokens.prune();
    for (const [ip, until] of this.blocked) if (until <= t) this.blocked.delete(ip);
  }
  // Never throws: it answers, or destroys a response it started.
  handle(entry, req, res, pathname) {
    this.serve(entry, req, res, pathname).catch((err) => {
      this.log('request failed:', (err && err.message) || err);
      if (!res.headersSent) fail(req, res, 500, 'unknown');
      else res.destroy();
    });
  }
  async serve(entry, req, res, pathname) {
    req.on('error', () => {}); // a GET has no body; whatever came along is read and dropped, so the connection stays usable
    req.resume();
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(req, res, 405, 'method-not-allowed', { Allow: 'GET, HEAD' });
    this.sweep();
    const peer = peerOf(req);
    const now = this.now();
    const until = this.blocked.get(peer);
    if (until && until > now) return fail(req, res, 429, 'rate-limited', { 'Retry-After': String(Math.ceil((until - now) / 1000)) });
    const m = PATH.exec(pathname);
    const payload = m ? this.verify(`${m[1]}.${m[2]}`) : null;
    if (!payload) {
      if (this.badTokens.take(peer)) return fail(req, res, 403, 'forbidden');
      this.blocked.set(peer, now + BLOCK_MS);
      this.log('blocked', peer, 'for bad links');
      return fail(req, res, 429, 'rate-limited', { 'Retry-After': String(BLOCK_MS / 1000) });
    }
    if (payload.v !== 1 || !validPayload(payload)) return fail(req, res, 403, 'forbidden');
    const p = payload;
    const what = `${p.a} ${p.k} ${p.m}`;
    const live = () => this.canRead() && this.agentAllowed(p.a, p.r) && (p.t === null || this.tokenLive(p.a, p.r, p.t));
    if (now > p.x) return fail(req, res, 410, 'expired');
    if (Boolean(entry.remote) !== p.r) return fail(req, res, 404, 'not-found');
    const fromCaller = p.p === null ? isLoopback(peer) && !entry.remote : peer === p.p;
    if (!fromCaller) return fail(req, res, 403, 'forbidden');
    if (!this.canRead()) return fail(req, res, 403, 'meetings-off');
    if (!this.agentAllowed(p.a, p.r)) return fail(req, res, 403, 'agent-off');
    if (p.t !== null && !this.tokenLive(p.a, p.r, p.t)) return fail(req, res, 403, 'token-gone');
    if (!this.requests.take(peer)) return fail(req, res, 429, 'rate-limited', { 'Retry-After': this.requests.retryAfter(peer) });
    if (this.streams >= this.maxStreams) return fail(req, res, 429, 'busy', { 'Retry-After': '5' });
    const voice = this.voice();
    if (!voice || !voice.connected) return fail(req, res, ...VOICE_OFFLINE);
    this.streams++;
    let closed = false;
    let timer = null;
    res.once('close', () => { closed = true; this.streams--; clearTimeout(timer); });
    const args = { meeting: p.m, kind: p.k, start: p.s, ...(p.e === null ? {} : { end: p.e }) };
    const opened = await this.prepare(voice, args, () => closed);
    if (closed) return undefined;
    if (!opened.ready) {
      const code = opened.error ? opened.error.code : 'preparing';
      this.log('not served', what, code);
      return this.openFailed(req, res, code);
    }
    const ready = opened.ready;
    const bad = ready.type !== TYPES[p.k] || !Number.isSafeInteger(ready.size) || ready.size < 0 || typeof ready.media !== 'string' || !MEDIA_ID.test(ready.media);
    if (bad) { this.log('not served', what, 'bad answer'); return fail(req, res, 502, 'bad-media'); }
    const size = ready.size;
    const range = parseRange(req.headers.range, size);
    if (range === 'unsatisfiable') return fail(req, res, 416, 'range', { 'Content-Range': `bytes */${size}` });
    const from = range ? range.start : 0;
    const to = range ? range.end + 1 : size;
    res.writeHead(range ? 206 : 200, {
      'Content-Type': ready.type, 'Content-Length': to - from, 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${from}-${to - 1}/${size}` } : {}),
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Disposition': `attachment; filename="${mediaFileName({ meeting: p.m, kind: p.k, start: p.s, end: p.e })}"`
    });
    if (req.method === 'HEAD') return res.end();
    res.flushHeaders(); // the status and size go out now, so a download cut before its first piece still says what it was
    // A reader too slow to finish would hold a stream for good: the response ends 15 minutes after the link expired.
    timer = setTimeout(() => res.destroy(), Math.min(TIMER_MAX, Math.max(0, p.x + this.streamMaxMs - this.now())));
    if (timer.unref) timer.unref();
    let [media, reopened, offset] = [ready.media, false, from];
    while (offset < to && !closed) {
      // Meetings turned off, the agent's access or its token gone, or the hard end stop a download after the current piece.
      if (!live() || this.now() > p.x + this.streamMaxMs) { this.log('stopped', what, `at ${offset} of ${size}`); return res.destroy(); }
      const length = Math.min(READ_CHUNK, to - offset);
      let reply;
      try { reply = await voice.mediaRead(media, offset, length); } catch (err) {
        // Voice forgot the file (unread for 10 minutes, or swept): open it again once and go on if it is the same file.
        if (err && err.code === 'not_found' && !reopened && !closed) {
          reopened = true;
          const again = await this.prepare(voice, args, () => closed);
          if (again.ready && again.ready.size === size && again.ready.type === ready.type && MEDIA_ID.test(String(again.ready.media))) { media = again.ready.media; continue; }
        }
        this.log('cut short', what, `at ${offset} of ${size}`, (err && err.code) || 'error');
        return res.destroy();
      }
      if (closed) break;
      const data = reply && typeof reply.data === 'string' && reply.offset === offset && reply.data.length % 4 === 0 && BASE64.test(reply.data) ? Buffer.from(reply.data, 'base64') : null;
      if (!data || data.length !== length) { this.log('cut short', what, `at ${offset} of ${size}`, 'bad piece'); return res.destroy(); }
      offset += length;
      if (!res.write(data)) await drained(res);
    }
    if (closed) { this.log('client left', what, `at ${offset} of ${size}`); return undefined; }
    this.log('served', what, `${to - from} bytes`);
    return res.end();
  }
  async prepare(voice, args, gone) {
    const started = Date.now();
    let wait = POLL_FIRST_MS;
    for (;;) {
      let out;
      try { out = await voice.mediaOpen(args); } catch (err) { return { error: err && err.code ? err : { code: 'failed' } }; }
      if (isObj(out) && out.ready === true) return { ready: out };
      if (gone() || Date.now() - started + wait > this.prepareWaitMs) return {};
      await sleep(wait);
      if (gone()) return {};
      wait = Math.min(POLL_MAX_MS, wait * 2);
    }
  }
  openFailed(req, res, code) {
    const [status, error, extra] = (typeof code === 'string' && Object.hasOwn(OPEN_FAILED, code) && OPEN_FAILED[code]) || [502, 'failed'];
    return fail(req, res, status, error, extra);
  }
}
module.exports = { MediaLinks, parseRange, mediaFileName, MEDIA_LINK_TTL_MS, READ_CHUNK, PREPARE_WAIT_MS, STREAM_MAX_MS, MAX_STREAMS, REQUESTS_PER_MINUTE, BAD_TOKENS_PER_MINUTE, BLOCK_MS };
