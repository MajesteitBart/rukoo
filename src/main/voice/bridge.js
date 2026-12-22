'use strict';
// WebSocket client of the Rukoo Voice bridge (voice/PROTOCOL.md). It keeps trying while a discovery file exists; the token goes only in hello.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { PROTOCOL, MIN_PROTOCOL, VOICE_MESSAGE_MAX, RUKOO_MESSAGE_MAX, DISCOVERY_MAX, validate, validateDiscovery, negotiate } = require('./protocol');
const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];
const LIVE_RETRY_MS = 2000; // The longest wait while Voice runs: a meeting Voice starts itself waits up to 5 s for Rukoo to hide its windows.
const COMMAND_TIMEOUT_MS = 10000, WELCOME_TIMEOUT_MS = 10000, POLL_MS = 5000;
const HEARTBEAT_MS = 30000; // A browser-style WebSocket can't see Voice's pings: a hung Voice shows up as a status.get that times out.
const unref = (t) => { if (t.unref) t.unref(); return t; };
const closeWs = (ws) => { try { ws.close(1000); } catch (_) {} };
class VoiceError extends Error {
  constructor(code, message, meeting = null, reason = null) {
    super(message || code); this.code = code; if (meeting) this.meeting = meeting; if (reason) this.reason = reason;
  }
}
// JSON carries a lone surrogate as an escape Voice's parser refuses, and without the command's id Voice can't answer.
function wellFormed(v) {
  if (typeof v === 'string') return v.isWellFormed();
  if (v && typeof v === 'object') return Object.entries(v).every(([k, x]) => k.isWellFormed() && wellFormed(x));
  return true;
}
function pidAlive(pid) {
  if (!pid) return true; // pid 0 says nothing, so Rukoo connects to find out.
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } // EPERM: it runs as another user.
}
class VoiceBridge extends EventEmitter {
  constructor({
    file, clientVersion = '', cursor = () => ({ instance: null, after: 0 }), WebSocket = globalThis.WebSocket, backoffMs = BACKOFF_MS, liveRetryMs = LIVE_RETRY_MS,
    commandTimeoutMs = COMMAND_TIMEOUT_MS, welcomeTimeoutMs = WELCOME_TIMEOUT_MS, heartbeatMs = HEARTBEAT_MS, pollMs = POLL_MS, alive = pidAlive, platform = process.platform, log = () => {}
  } = {}) {
    super();
    Object.assign(this, { file: file || null, clientVersion: String(clientVersion || ''), cursor, WebSocket, backoffMs, liveRetryMs, commandTimeoutMs, welcomeTimeoutMs, heartbeatMs, pollMs, alive, platform, log });
    // parked: a discovery file Voice refused for its version, tried again only once it changes.
    Object.assign(this, { ws: null, welcomed: false, key: null, parked: null, attempt: 0, retryTimer: null, retryWait: null, pollTimer: null, heartbeatTimer: null, welcomeTimer: null });
    Object.assign(this, { watcher: null, pending: new Map(), nextId: 0, lastError: null, closed: false });
    this.current = { status: 'absent', reason: this.file ? 'missing' : 'none', voiceVersion: null, protocol: null, older: null };
  }
  state() { return { ...this.current }; }
  get connected() { return Boolean(this.ws && this.welcomed); }
  setState(next) {
    const s = { status: next.status, reason: next.reason || null, voiceVersion: next.voiceVersion || null, protocol: next.protocol || null, older: next.older || null };
    if (JSON.stringify(s) === JSON.stringify(this.current)) return;
    this.current = s; this.emit('state', this.state());
  }
  start() {
    if (!this.file) { this.setState({ status: 'absent', reason: 'none' }); return this; } this.watch();
    // The folder may only now exist, and fs.watch misses changes on some setups, so the poll checks the file too.
    this.pollTimer = unref(setInterval(() => { if (this.watcher && this.connected) return; if (!this.watcher) this.watch(); this.check(); }, this.pollMs));
    this.check(); return this;
  }
  watch() {
    try {
      const name = path.basename(this.file);
      // The long folder name: libuv on Windows asserts (killing the process) watching an 8.3 short name that reports a change under the long one.
      this.watcher = fs.watch(fs.realpathSync.native(path.dirname(this.file)), (type, changed) => { if (!changed || String(changed) === name) this.check(); });
      this.watcher.on('error', () => { if (this.watcher) this.watcher.close(); this.watcher = null; });
    } catch (_) { this.watcher = null; }
  }
  readDiscovery() {
    let st; try { st = fs.statSync(this.file); } catch (_) { return { status: 'absent', reason: 'missing' }; }
    if (!st.isFile() || st.size > DISCOVERY_MAX) return { status: 'absent', reason: 'invalid' };
    // On macOS and Linux only the user may read it. Windows relies on the access list Voice gives the file.
    if (this.platform !== 'win32' && typeof process.getuid === 'function' && ((st.mode & 0o077) !== 0 || st.uid !== process.getuid())) return { status: 'insecure', reason: 'permissions' };
    let parsed; try { parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (_) { return { status: 'absent', reason: 'invalid' }; }
    const checked = validateDiscovery(parsed); if (!checked.ok) return { status: 'absent', reason: 'invalid' };
    const d = checked.discovery;
    if (!this.alive(d.pid)) return { status: 'absent', reason: 'stale' }; // Left by a crashed Voice, which owns it: Rukoo waits for a new one.
    const protocol = negotiate([MIN_PROTOCOL, PROTOCOL], [d.minProtocol, d.protocol]);
    if (protocol === null) return { status: 'incompatible', voiceVersion: d.voiceVersion, older: d.protocol < MIN_PROTOCOL ? 'voice' : 'rukoo' };
    return { status: 'ok', discovery: d, protocol, key: [d.port, d.token, d.instance, d.pid].join('\n') };
  }
  check() {
    if (this.closed || !this.file) return; const d = this.readDiscovery();
    // A connection that works keeps working without the file; the next attempt after it closes finds out.
    if (d.status !== 'ok') { if (!this.ws && !this.retryTimer) { this.key = null; this.setState(d); } return; }
    if (d.key === this.parked) return; if (d.key === this.key && (this.ws || this.retryTimer)) return;
    if (d.key !== this.key) this.attempt = 0;
    this.connect(d);
  }
  connect(d) {
    this.drop(); clearTimeout(this.retryTimer);
    Object.assign(this, { retryTimer: null, key: d.key, parked: null, lastError: null });
    this.setState({ status: 'connecting', voiceVersion: d.discovery.voiceVersion, protocol: d.protocol });
    let ws; // The literal address: Voice listens on 127.0.0.1 only, and localhost may resolve elsewhere.
    try { ws = new this.WebSocket(`ws://127.0.0.1:${d.discovery.port}/bridge`); } catch (err) {
      this.log('bridge', `could not open the socket: ${err.message}`); this.retry(); return;
    }
    this.ws = ws; this.welcomed = false; const mine = () => this.ws === ws;
    ws.addEventListener('open', () => {
      if (!mine()) return; const { instance, after } = this.cursor();
      // On macOS the hello carries Rukoo's pid, so Voice's screen process leaves Rukoo's windows out of the capture.
      this.sendRaw({ type: 'hello', protocol: d.protocol, token: d.discovery.token, client: 'rukoo', clientVersion: this.clientVersion, protectReplay: true, ...(process.platform === 'darwin' ? { pid: process.pid } : {}), instance: instance || null, after: Number.isInteger(after) && after >= 0 ? after : 0 });
      this.welcomeTimer = setTimeout(() => {
        if (!mine() || this.welcomed) return;
        this.log('bridge', 'no welcome from Voice'); this.closeSocket();
      }, this.welcomeTimeoutMs);
    });
    ws.addEventListener('message', (e) => { if (mine()) this.onMessage(e.data, d); });
    ws.addEventListener('error', () => {}); // The close that follows says what to do.
    ws.addEventListener('close', (e) => { if (mine()) this.onClose(e.code, d); });
  }
  onMessage(data, d) {
    if (typeof data !== 'string') return;
    if (data.length > VOICE_MESSAGE_MAX) {
      this.log('bridge', 'a message from Voice was larger than the protocol allows'); this.closeSocket(); return;
    }
    let msg; try { msg = JSON.parse(data); } catch (_) { this.log('bridge', 'a message from Voice was not JSON'); return; }
    const checked = validate('voice', msg);
    if (!checked.ok) { // A bad event is skipped and never stops the events after it.
      this.log('bridge', `skipped a ${typeof (msg && msg.type) === 'string' ? msg.type.slice(0, 20) : 'message'} from Voice: invalid ${checked.reason}`);
      this.emit('invalid', { type: msg && msg.type, reason: checked.reason });
      if (!this.welcomed && msg && msg.type === 'welcome') this.closeSocket();
      return;
    }
    msg = checked.message;
    if (msg.type === 'error') { this.lastError = msg.code; this.log('bridge', `Voice refused the connection: ${msg.code}`); return; }
    if (!this.welcomed) {
      if (msg.type !== 'welcome') return;
      clearTimeout(this.welcomeTimer); Object.assign(this, { welcomeTimer: null, welcomed: true, attempt: 0 });
      this.setState({ status: 'connected', voiceVersion: msg.voiceVersion, protocol: msg.protocol });
      this.startHeartbeat(); this.emit('welcome', msg); return;
    }
    if (msg.type === 'rolling') this.emit('rolling', msg.request);
    else if (msg.type === 'event') this.emit('event', msg);
    else if (msg.type === 'reply') this.onReply(msg);
  }
  onReply(msg) {
    const p = this.pending.get(msg.id); if (!p) return; this.pending.delete(msg.id); clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new VoiceError(msg.error.code, msg.error.message, typeof msg.error.meeting === 'string' ? msg.error.meeting : null, typeof msg.error.reason === 'string' ? msg.error.reason.slice(0, 40) : null));
  }
  onClose(code, d) {
    const wasWelcomed = this.welcomed; this.ws = null; this.welcomed = false; this.stopTimers(); this.failPending('offline');
    if (wasWelcomed) this.emit('closed'); if (this.closed) return;
    if (code === 4002 || this.lastError === 'unsupported_protocol') {
      this.parked = this.key;
      this.setState({ status: 'incompatible', voiceVersion: d.discovery.voiceVersion, older: null }); return;
    }
    this.retry();
  }
  retry() {
    if (this.closed) return; let wait = this.backoffMs[Math.min(this.attempt, this.backoffMs.length - 1)];
    // A Voice that runs may be waiting for Rukoo to hide its windows; one that turned Rukoo down keeps the backoff.
    if (wait > this.liveRetryMs && !this.lastError && this.voiceRuns()) wait = this.liveRetryMs;
    this.retryWait = wait; this.attempt += 1;
    if (this.current.status !== 'connecting') this.setState({ ...this.current, status: 'connecting' });
    clearTimeout(this.retryTimer);
    this.retryTimer = unref(setTimeout(() => {
      this.retryTimer = null; const d = this.readDiscovery();
      if (d.status !== 'ok') { this.key = null; this.setState(d); return; }
      if (d.key !== this.key) this.attempt = 0;
      this.connect(d);
    }, wait));
  }
  voiceRuns() { const d = this.readDiscovery(); return d.status === 'ok' && d.discovery.pid > 0 && this.alive(d.discovery.pid); }
  startHeartbeat() {
    clearInterval(this.heartbeatTimer); if (!this.heartbeatMs) return;
    this.heartbeatTimer = unref(setInterval(() => {
      this.command('status.get', {}).then((status) => this.emit('status', status)).catch((err) => {
        if (err.code !== 'timeout') return;
        this.log('bridge', 'Voice stopped answering; connecting again'); this.closeSocket();
      });
    }, this.heartbeatMs));
  }
  stopTimers() { clearInterval(this.heartbeatTimer); clearTimeout(this.welcomeTimer); this.heartbeatTimer = this.welcomeTimer = null; }
  failPending(code) {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer); p.reject(new VoiceError(code, code === 'offline' ? 'Rukoo Voice is not connected.' : code));
      this.pending.delete(id);
    }
  }
  sendRaw(message) {
    try { this.ws.send(JSON.stringify(message)); return true; } catch (err) { this.log('bridge', `sending failed: ${err.message}`); return false; }
  }
  command(name, args = {}, { timeoutMs = this.commandTimeoutMs } = {}) {
    if (!this.connected) return Promise.reject(new VoiceError('offline', 'Rukoo Voice is not connected.'));
    const id = `c-${++this.nextId}`; const message = { type: 'command', id, command: name, args };
    const checked = validate('rukoo', message); if (!checked.ok) return Promise.reject(new VoiceError('bad_request', `invalid ${checked.reason}`));
    if (!wellFormed(args)) return Promise.reject(new VoiceError('bad_request', 'text with a lone surrogate'));
    // Voice counts a message in UTF-8 bytes.
    if (Buffer.byteLength(JSON.stringify(message)) > RUKOO_MESSAGE_MAX) return Promise.reject(new VoiceError('bad_request', 'too large'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id); reject(new VoiceError('timeout', `Rukoo Voice did not answer ${name} within ${timeoutMs} ms.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer }); if (this.sendRaw(message)) return;
      clearTimeout(timer); this.pending.delete(id); reject(new VoiceError('offline', 'Rukoo Voice is not connected.'));
    });
  }
  closeSocket() { if (this.ws) closeWs(this.ws); }
  drop() {
    const ws = this.ws; if (!ws) return;
    const wasWelcomed = this.welcomed;
    this.ws = null; this.welcomed = false; this.stopTimers(); this.failPending('offline'); closeWs(ws);
    if (wasWelcomed && !this.closed) this.emit('closed');
  }
  close() {
    this.closed = true; clearTimeout(this.retryTimer); clearInterval(this.pollTimer); this.retryTimer = this.pollTimer = null;
    if (this.watcher) this.watcher.close();
    this.watcher = null; this.drop();
  }
}
module.exports = { VoiceBridge, VoiceError, pidAlive, BACKOFF_MS, LIVE_RETRY_MS };
