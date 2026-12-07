'use strict';
// http and https for the browser build, on fetch: redirect 'manual' refuses a redirect before the browser follows it with an upload's
// body; credentials 'omit' sends no cookie. fetch says nothing of a body while it goes, so it counts as sent once the answer comes.
const EventEmitter = require('./events');
const { Buffer } = require('./buffer');
// Headers a browser sets itself.
const FORBIDDEN = new Set(['accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method', 'connection',
  'content-length', 'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive', 'origin', 'referer', 'set-cookie', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'via']);
const allowedHeader = (name) => !FORBIDDEN.has(name) && !name.startsWith('proxy-') && !name.startsWith('sec-');
// Until the answer, a request's idle timer allows every body on its way (sending: request -> size; files.js sends up to three at once)
// the time it takes at UPLOAD_RATE, about 128 kbit/s for all of them together (backlog, in Date.now() ms).
const UPLOAD_RATE = 16 * 1024;
const sending = new Map();
let backlog = 0;
const paced = (bytes) => Math.ceil((bytes / UPLOAD_RATE) * 1000);
function rearmSending() {
  const left = Math.max(0, backlog - Date.now());
  for (const req of sending.keys()) req.arm(req.timeout + left);
}
function startSending(req, size) {
  backlog = Math.max(backlog, Date.now()) + paced(size);
  sending.set(req, size);
  rearmSending();
}
function stopSending(req) {
  if (!sending.delete(req)) return;
  backlog = Math.min(backlog, Date.now() + paced([...sending.values()].reduce((sum, size) => sum + size, 0)));
  rearmSending();
}
const later = (fn) => Promise.resolve().then(fn);
const toBuffer = (bytes) => new Buffer(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const hangUp = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
// An answer: next() gives the next chunk or null at the end; stop(err) gives up on the rest.
class IncomingMessage extends EventEmitter {
  constructor(statusCode, headers, { next, stop }) {
    super();
    Object.assign(this, { statusCode, headers, next, stop, reading: false, ended: false, destroyed: false, error: null });
  }
  // A 'data' listener starts the answer flowing, once the response callback has added the others.
  on(name, fn) {
    super.on(name, fn);
    if (name === 'data') later(() => this.flow());
    return this;
  }
  async flow() {
    if (this.reading) return;
    try {
      for await (const chunk of this) if (this.listenerCount('data')) this.emit('data', chunk);
      if (!this.destroyed) this.emit('end');
    } catch (err) {
      if (this.listenerCount('error')) this.emit('error', err);
    }
  }
  async *[Symbol.asyncIterator]() {
    if (this.reading) throw new Error('The answer is being read already');
    this.reading = true;
    for (;;) {
      if (this.destroyed) throw this.error || hangUp();
      const chunk = await this.next();
      if (this.destroyed) throw this.error || hangUp();
      if (chunk === null) break;
      yield chunk;
    }
    this.ended = true;
  }
  resume() {
    if (!this.reading && !this.listenerCount('data')) { this.reading = true; this.stop(null); }
    return this;
  }
  destroy(err) {
    if (!this.destroyed) { Object.assign(this, { destroyed: true, error: err || null }); this.stop(err || null); }
    return this;
  }
}
function headersOf(fetchHeaders) {
  const out = {};
  if (fetchHeaders && typeof fetchHeaders.forEach === 'function') fetchHeaders.forEach((value, name) => (out[name.toLowerCase()] = value));
  return out;
}
class ClientRequest extends EventEmitter {
  constructor(url, options, onResponse) {
    super();
    this.url = String(url);
    this.method = String(options.method || 'GET').toUpperCase();
    this.headers = {};
    for (const [name, value] of Object.entries(options.headers || {})) {
      const n = name.toLowerCase();
      if (allowedHeader(n) && value !== undefined) this.headers[n] = String(value);
    }
    Object.assign(this, {
      timeout: Number(options.timeout) > 0 ? Number(options.timeout) : 0, onResponse: typeof onResponse === 'function' ? onResponse : null,
      body: null, parts: [], onSent: null, started: false, destroyed: false, closed: false, res: null, timer: null, controller: new AbortController()
    });
  }
  // 'timeout' once nothing went either way for options.timeout ms, or for ms.
  arm(ms = this.timeout) {
    if (!this.timeout || this.destroyed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; if (!this.destroyed) this.emit('timeout'); }, ms);
  }
  disarm() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
  close() { if (!this.closed) { this.closed = true; this.disarm(); later(() => this.emit('close')); } }
  // fs.createReadStream's pipe hands over its Blob; onSent(bytes) hears its whole size once the answer came.
  sendBlob(blob, onSent) { Object.assign(this, { body: blob, onSent }); this.end(); }
  write(chunk) { this.parts.push(chunk); return true; }
  sent(bytes) { if (bytes > 0 && this.onSent) this.onSent(bytes); }
  end(chunk) {
    if (chunk !== undefined && chunk !== null) this.write(chunk);
    if (this.started) return this;
    this.started = true;
    if (!this.body && this.parts.length) this.body = new Blob(this.parts);
    this.parts = [];
    later(() => this.start());
    return this;
  }
  fail(err) {
    if (this.destroyed) return;
    shut(this, err);
    if (this.listenerCount('error')) this.emit('error', err);
    this.close();
  }
  destroy(err) {
    if (this.destroyed) return this;
    shut(this, err, true);
    // Destroyed before an answer, as Node: an error even without one given.
    const reported = err || (this.res ? null : hangUp());
    later(() => { if (reported && this.listenerCount('error')) this.emit('error', reported); });
    this.close();
    return this;
  }
  respond(res) {
    this.res = res;
    if (this.destroyed) res.destroy(this.controller.signal.reason);
    else if (this.onResponse) this.onResponse(res);
    else this.emit('response', res);
  }
  async start() {
    if (this.destroyed) return;
    const body = this.body;
    if (body) startSending(this, body.size);
    else this.arm();
    let answer;
    try {
      answer = await globalThis.fetch(this.url, { method: this.method, headers: this.headers, body: body || undefined, signal: this.controller.signal,
        redirect: 'manual', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    } catch (err) {
      if (!this.destroyed) this.fail(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    if (this.destroyed) return;
    stopSending(this);
    if (body) this.sent(body.size);
    this.arm();
    // A redirect's answer is opaque to the page (status 0): it counts as a 302, which transfer() refuses.
    const status = answer.type === 'opaqueredirect' ? 302 : answer.status;
    const reader = answer.body && status !== 302 ? answer.body.getReader() : null;
    this.respond(new IncomingMessage(status, headersOf(answer.headers), {
      next: async () => {
        const { done, value } = reader ? await reader.read() : { done: true };
        if (done) { this.close(); return null; }
        this.arm();
        return toBuffer(value);
      },
      stop: (err) => {
        if (reader) reader.cancel(err || undefined).catch(() => {});
        else if (answer.body) answer.body.cancel().catch(() => {});
        this.close();
      }
    }));
  }
}
function shut(req, err, abort) {
  req.destroyed = true;
  stopSending(req);
  req.disarm();
  if (abort) req.controller.abort(err || hangUp());
  if (req.res) req.res.destroy(err);
}
function request(url, options, onResponse) {
  let [target, opts, cb] = typeof options === 'function' ? [url, {}, options] : [url, options, onResponse];
  if (target && typeof target === 'object' && !(target instanceof URL) && !opts) [opts, target] = [target, null];
  opts = opts || {};
  if (!target) target = opts.href || `${opts.protocol || 'http:'}//${opts.host || opts.hostname}${opts.path || '/'}`;
  return new ClientRequest(target, opts, cb);
}
function get(url, options, onResponse) { return request(url, options, onResponse).end(); }
module.exports = { request, get, ClientRequest, IncomingMessage };
