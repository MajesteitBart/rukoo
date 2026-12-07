'use strict';
// The wake socket of one workspace (team chat contract 3.11): a {"t":"wake"} frame says the feed has something new.
const PROTOCOL = 'rukoo.workspace.v1';
const MAX_FRAME = 1024;
const defaultTimers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t) };
const PARK = ['signed_out', 'not_found', 'forbidden', 'upgrade_required'];
// The service's reactions run inside socket and timer callbacks, where a throw would be uncaught.
const safe = (fn) => (...args) => { try { fn(...args); } catch (_) {} };
// Each backoff step times 0.5 to 1.0, so devices don't all come back in the same second.
const jitter = (sock, step) => {
  const table = sock.timing.socketBackoff;
  return Math.round(table[Math.min(step, table.length - 1)] * (0.5 + 0.5 * sock.random()));
};

class WakeSocket {
  constructor({ url, ticket, WebSocket, timing, random = Math.random, now = Date.now, timers = defaultTimers,
    onOpen = () => {}, onWake = () => {}, onLease = () => {}, onRemoved = () => {}, onChange = () => {} }) {
    Object.assign(this, { url, ticket, WebSocket, timing, random, now, timers });
    this.on = { open: safe(onOpen), wake: safe(onWake), lease: safe(onLease), removed: safe(onRemoved), change: safe(onChange) };
    Object.assign(this, { state: 'off', wanted: false, attempt: 0, retries: 0, token: 0, socket: null, retry: null, retryAt: null });
    Object.assign(this, { pingTimer: null, pongTimer: null, quickAt: -Infinity, lastDelay: null, notBefore: 0 });
  }
  setState(state) { if (this.state === state) return; this.state = state; this.on.change(state); }
  start() {
    if (this.wanted && this.state !== 'off') return;
    this.wanted = true;
    this.retries = 0;
    this.connect();
  }
  tryAgain(atLeast = 0) {
    if (this.wanted) return;
    const delay = jitter(this, this.retries);
    this.retries += 1;
    this.wanted = true;
    this.later(Math.max(delay, atLeast));
  }
  stop(code = 1000) {
    this.wanted = false;
    this.token += 1;
    this.clearTimers();
    this.closeSocket(code);
    this.setState('off');
  }
  nudge() {
    if (!this.wanted) return;
    if (this.state === 'down') { this.attempt = 0; this.connect(); } else if (this.state === 'open') this.ping();
  }
  clearTimers() {
    if (this.retry) this.timers.clearTimeout(this.retry);
    if (this.pingTimer) this.timers.clearTimeout(this.pingTimer);
    if (this.pongTimer) this.timers.clearTimeout(this.pongTimer);
    this.retry = this.pingTimer = this.pongTimer = null;
    this.retryAt = null;
  }
  closeSocket(code) {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    try { socket.close(code); } catch (_) {}
  }
  later(delay) {
    this.clearTimers();
    this.lastDelay = delay;
    this.retryAt = this.now() + delay;
    this.setState('down');
    this.retry = this.timers.setTimeout(() => { this.retry = this.retryAt = null; if (this.wanted) this.connect(); }, delay);
  }
  backoff() { const delay = jitter(this, this.attempt); this.attempt += 1; this.later(delay); }
  async connect() {
    if (!this.wanted) return;
    // After a 429 to the ticket request, no ticket request goes out before its deadline, whatever asks for one.
    const wait = this.notBefore - this.now();
    if (wait > 0) { this.token += 1; this.closeSocket(1000); return void this.later(wait); }
    const token = ++this.token;
    this.clearTimers();
    this.closeSocket(1000);
    this.setState('connecting');
    let ticket;
    try { ticket = await this.ticket(); } catch (err) {
      if (token !== this.token || !this.wanted) return;
      const code = err && err.code;
      if ((err && err.stale) || PARK.includes(code)) return void this.stop();
      if (code !== 'rate_limited') return void this.backoff();
      const wait = (Number.isSafeInteger(err.retryAfter) ? err.retryAfter : 60) * 1000;
      this.notBefore = this.now() + wait;
      return void this.later(wait);
    }
    if (token !== this.token || !this.wanted) return;
    let socket;
    try {
      // The ticket goes in the Authorization header, never in the address.
      socket = new this.WebSocket(this.url, { protocols: [PROTOCOL], headers: { authorization: `Ticket ${ticket}` } });
    } catch (_) { return void this.backoff(); }
    this.socket = socket;
    const mine = () => token === this.token && this.socket === socket;
    socket.addEventListener('open', () => {
      if (!mine()) return;
      this.attempt = 0;
      this.setState('open');
      this.schedulePing();
      this.on.open();
    });
    socket.addEventListener('message', (event) => {
      if (!mine()) return;
      // Any frame says the connection lives.
      if (this.pongTimer) { this.timers.clearTimeout(this.pongTimer); this.pongTimer = null; }
      const data = event && event.data;
      if (typeof data !== 'string' || data.length > MAX_FRAME || data === 'pong') return;
      let frame;
      try { frame = JSON.parse(data); } catch (_) { return; }
      if (frame && typeof frame === 'object' && frame.t === 'wake') this.on.wake();
    });
    socket.addEventListener('error', () => {});
    socket.addEventListener('close', (event) => {
      if (!mine()) return;
      this.socket = null;
      this.clearTimers();
      if (!this.wanted) return this.setState('off');
      const code = event && event.code;
      if (code === 4001) {
        // 4001: the lease ran out instead of a wake, so something may be new; repeated 4001s meet the backoff.
        this.on.lease();
        const now = this.now();
        if (!(now - this.quickAt >= this.timing.reconnectGap)) return this.backoff();
        this.quickAt = now;
        return void this.connect();
      }
      // 4003: removed or deleted. The service asks GET /, whose 404 runs the removal path.
      if (code !== 4003) return this.backoff();
      this.wanted = false;
      this.setState('off');
      this.on.removed();
    });
  }
  schedulePing() {
    if (this.pingTimer) this.timers.clearTimeout(this.pingTimer);
    this.pingTimer = this.timers.setTimeout(() => { this.pingTimer = null; this.ping(); }, this.timing.pingEvery);
  }
  ping() {
    if (this.state !== 'open' || !this.socket) return;
    try { this.socket.send('ping'); } catch (_) {}
    if (!this.pongTimer) { this.pongTimer = this.timers.setTimeout(() => { this.pongTimer = null; this.dead(); }, this.timing.pongTimeout); }
    this.schedulePing();
  }
  dead() {
    if (this.state !== 'open') return;
    this.token += 1;
    this.closeSocket(1000);
    this.backoff();
  }
}
module.exports = { WakeSocket, PROTOCOL, MAX_FRAME };
