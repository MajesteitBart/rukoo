'use strict';
const { readJson } = require('../json-file');
// Rukoo on a phone (docs/agents.md): a paired phone runs Claude Code and Codex turns here, and route() sends their tool calls to the phone's MCP server.
// All under /phone/v1 on the Tailscale listener while the setting is on; anything else answers 404, so a scan can't tell.
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { AgentError, EFFORTS, MAX_PAIRINGS, isTailscale, writeJsonAtomic } = require('./config'), { json, bearer, MAX_ABSURD } = require('./mcp');
const { describe } = require('./http'), { INLINE_IMAGE_MAX, MAX_FILES, MAX_EMAILS } = require('./chatfiles'), context = require('./context');
const { safeName } = require('../files');
const PHONE_AGENTS = ['claude', 'codex'], AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex' };
// Pairing: 8 characters of Crockford's base32 (40 bits), for five minutes and once; five wrong tries burn it.
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ', PAIR_TTL_MS = 5 * 60 * 1000, PAIR_FAILURES = 5, PAIR_LIMIT_ALL = 10, PAIR_LIMIT_SOURCE = 5;
// A token that fails AUTH_FAILURES times from one address in a minute locks that address out for five minutes.
const AUTH_FAILURES = 20, AUTH_BLOCK_MS = 5 * 60 * 1000, REQUESTS_PER_MINUTE = 60, MAX_TURNS_PER_PHONE = 4, MAX_TURNS_ALL = 8, MINUTE = 60 * 1000;
const PROVIDER_FILE = 'phone-sessions.json', PROVIDER_KINDS = ['sessionId', 'threadId'], MAX_PROVIDER_IDS = 2000, EXPORT_WINDOW_MS = 10 * 60 * 1000;
// A ping keeps a quiet stream open through Doze and mobile networks. An adapter that ignores stop gets STOP_GRACE_MS (hub.js) before the turn ends.
const HEARTBEAT_MS = 15000, REATTACH_GRACE_MS = 30000, KEEP_FINISHED_MS = 2 * 60 * 1000, MAX_EVENTS = 5000, STOP_GRACE_MS = 12000, START_OVER_WAIT_MS = 60000;
const ROUTE_IDLE_MS = 15 * 60 * 1000; // A chat's route outlives its turn as a Claude Code process does (claude.js IDLE_MS): tool calls between turns work.
// Claude Code and Codex give a Rukoo tool 120 s; read_attachment can return a 10 MB file as a base64 resource.
const FORWARD_TIMEOUT_MS = 115000, FORWARD_MAX = 32 * 1024 * 1024, SMALL_BODY = 16 * 1024, START_OVER_BODY = 1024 * 1024, PHONE_TURN_MAX = 52 * 1024 * 1024;
const INPUT_MAX = 400000, TEXT_MAX = 20000, INSTRUCTIONS_MAX = 20000, MAX_SKILLS = 20, CONVERSATION_ID = /^[A-Za-z0-9_-]{1,100}$/, ID = '([A-Za-z0-9_-]{1,40})';
const route = (method, path, action, max = 0, jsonBody = false, stream = false) => ({ method, match: new RegExp(`^/phone/v1/${path}$`), action, max, jsonBody, stream });
const ROUTES = [route('POST', 'pair', 'pair'), route('GET', 'hello', 'hello'), route('GET', 'export', 'export'),
  route('GET', 'agents/(claude|codex)/(models|skills)', 'lists'), route('POST', 'turns', 'startTurn', PHONE_TURN_MAX, true, true),
  route('GET', `turns/${ID}/events`, 'events', 0, false, true), route('POST', `turns/${ID}/approvals/${ID}`, 'decide', SMALL_BODY, true),
  route('POST', `turns/${ID}/stop`, 'stop', SMALL_BODY), route('POST', `turns/${ID}/start-over/${ID}`, 'startOverReply', START_OVER_BODY, true),
  route('POST', 'conversations/forget', 'forget', SMALL_BODY, true), route('DELETE', 'pairing', 'unpairSelf', SMALL_BODY)];
const GONE = Object.freeze({ gone: true }); // A chat the phone's route was dropped for: its tool calls fail instead of running on this computer's mail.
const PING = '{"type":"ping"}\n', TOO_BIG = Symbol('too-big');
const rand = (n) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, '').slice(0, n).toLowerCase().padEnd(n, '0');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest(), isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const clip = (v, max) => String(v == null ? '' : v).slice(0, max), oneLine = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const peerOf = (req) => String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, ''), line = (event) => `${JSON.stringify(event)}\n`;
const hubModule = () => require('./hub'), providerId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\u0000-\u001f\u007f]/.test(v);
const errorResult = (text) => ({ content: [{ type: 'text', text }], isError: true }), providerKey = (kind, id) => `${kind}\n${id}`;
function quiet(fn, fallback) { try { return fn(); } catch (_) { return fallback; } }
function unref(timer) { if (timer.unref) timer.unref(); return timer; }
function fail(res, status, code, detail = '', extra = {}) { json(res, status, detail ? { error: code, detail } : { error: code }, extra); }
function tooLarge(res, max) { if (!res.destroyed) fail(res, 413, 'too-large', `The request is larger than ${max} bytes`, { Connection: 'close' }); }
const normalizeCode = (v) => String(v || '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'); // Crockford: O is 0, I and L 1.
const newCode = () => Array.from({ length: 8 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
function imageType(buf) { // From the file's first bytes; the phone's word for it does not count.
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
// Adapter events as the phone's hub takes them (hub.js onAdapterEvent); undefined drops one.
const ADAPTER_EVENTS = new Map([['text', (e) => ({ type: e.type, delta: clip(e.delta, 40000) })],
  ['thinking', (e) => ({ type: e.type, delta: clip(e.delta, 40000) })], ['commentary', (e) => ({ type: 'commentary', text: clip(e.text, 40000) })],
  ['thinking-done', () => ({ type: 'thinking-done' })],
  ['tool-start', (e) => ({ type: 'tool-start', key: clip(e.key, 200), name: clip(e.name || 'tool', 200), detail: clip(e.detail, 2000) })],
  ['tool-end', (e) => ({ type: 'tool-end', key: clip(e.key, 200), error: Boolean(e.error), ...(e.detail ? { detail: clip(e.detail, 2000) } : {}) })],
  ['error', (e, ERROR_TEXT) => ({ type: 'error', code: typeof e.code === 'string' && Object.prototype.hasOwnProperty.call(ERROR_TEXT, e.code) ? e.code : 'unknown', detail: clip(e.detail, 500) })],
  ['notice', (e) => ({ type: 'notice', text: clip(e.text, 500), tone: ['info', 'success', 'error'].includes(e.tone) ? e.tone : 'info', code: e.code ? clip(e.code, 60) : null })],
  ['usage', (e) => { const data = quiet(() => JSON.stringify(e), null); return data === null || data.length > 4000 ? undefined : JSON.parse(data); }]]);
class Limiter {
  constructor(limit, ms, now) { Object.assign(this, { limit, ms, now, windows: new Map() }); }
  window(key) {
    const t = this.now();
    let w = this.windows.get(key);
    if (!w || t - w.start >= this.ms) this.windows.set(key, (w = { start: t, count: 0 }));
    return w;
  }
  allows(key) { return this.window(key).count < this.limit; }
  take(key) { const w = this.window(key); if (w.count >= this.limit) return false; w.count++; return true; }
  retryAfter(key) { return String(Math.max(1, Math.ceil((this.window(key).start + this.ms - this.now()) / 1000))); }
  prune() { const t = this.now(); for (const [key, w] of this.windows) if (t - w.start >= this.ms) this.windows.delete(key); }
}
class BadRequest extends Error {}
function bad(detail) { throw new BadRequest(detail); }
class PhoneHost {
  constructor(hub, options = {}) {
    this.hub = hub;
    this.now = options.now || Date.now;
    this.waits = { grace: options.graceMs || REATTACH_GRACE_MS, stop: options.stopGraceMs || STOP_GRACE_MS, startOver: options.startOverWaitMs || START_OVER_WAIT_MS, heartbeat: options.heartbeatMs || HEARTBEAT_MS };
    this.isPeer = options.isPeer || isTailscale;
    this.hostname = options.hostname || (() => os.hostname());
    this.fetch = options.fetch || ((...args) => fetch(...args));
    const limiter = (limit) => new Limiter(limit, MINUTE, this.now);
    Object.assign(this, { code: null, hashes: [], pairAll: limiter(PAIR_LIMIT_ALL), pairSource: limiter(PAIR_LIMIT_SOURCE), authFailures: limiter(AUTH_FAILURES), blocked: new Map(), requests: limiter(REQUESTS_PER_MINUTE) });
    // threads (Codex thread → host chat) outlives the route, so a call from a phone's thread then fails rather than run here.
    Object.assign(this, { turns: new Map(), byConversation: new Map(), routes: new Map(), threads: new Map(), chats: new Map(), tokens: new Map(), uploads: new Map() });
    this.providerFile = path.join(hub.dataDir, PROVIDER_FILE);
    this.providerIds = this.loadProviderIds();
    this.refresh();
    this.sweeper = unref(setInterval(() => this.sweep(), MINUTE));
  }
  log(...args) { this.hub.log('phone', ...args); }
  owns(cid) { return String(cid || '').startsWith('p_'); }
  enabled() { return Boolean(this.hub.cfg.data.phone && this.hub.cfg.data.phone.enabled); }
  refresh() { this.hashes = this.hub.cfg.pairingHashes ? this.hub.cfg.pairingHashes() : []; }
  emit(payload) { this.hub.emitEvent({ kind: 'phone', ...payload }); }
  startPairing({ allowExport = false, address, port }) {
    this.dropCode(null);
    const code = newCode(), expiresAt = this.now() + PAIR_TTL_MS;
    const timer = unref(setTimeout(() => this.code && this.code.timer === timer && this.dropCode('expired'), PAIR_TTL_MS));
    this.code = { hash: sha256(code), expiresAt, allowExport, failures: 0, timer };
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt, allowExport, address, port, url: `http://${address}:${port}` };
  }
  cancelPairing() { this.dropCode(null); }
  pairCode() { return this.code && this.code.expiresAt > this.now() ? this.code : null; }
  dropCode(reason) {
    if (!this.code) return;
    clearTimeout(this.code.timer);
    this.code = null;
    if (reason) this.emit({ event: reason });
  }
  allowExport(id) {
    if (!this.hub.cfg.pairing(id)) return false;
    this.hub.cfg.setExportWindow(id, this.now() + EXPORT_WINDOW_MS);
    this.emit({ event: 'changed' });
    return true;
  }
  unpair(id, by) {
    const p = this.hub.cfg.pairing(id);
    if (!p) return false;
    for (const turn of this.turns.values()) if (turn.pairingId === id) this.stopTurn(turn);
    const prefix = `p_${id}_`;
    for (const [hostCid, r] of [...this.routes]) if (r.pairingId === id) this.forgetChat(hostCid, r.agent);
    for (const hostCid of [...this.tokens.keys()]) if (hostCid.startsWith(prefix)) this.forgetChat(hostCid, null);
    this.dropProviderIds((r) => r.pairingId === id);
    this.hub.cfg.removePairing(id);
    this.refresh();
    this.emit({ event: 'removed', pairing: { id, name: p.name }, by });
    return true;
  }
  stopAll() {
    this.dropCode(null);
    for (const turn of this.turns.values()) this.stopTurn(turn);
    for (const [hostCid, r] of [...this.routes]) this.forgetChat(hostCid, r.agent);
    for (const hostCid of [...this.tokens.keys()]) this.forgetChat(hostCid, null);
  }
  dispose() {
    clearInterval(this.sweeper);
    this.dropCode(null);
    for (const turn of [...this.turns.values()]) {
      if (!turn.done) { turn.controller.abort(); this.finish(turn, { status: 'stopped' }); }
      clearTimeout(turn.dropTimer);
    }
    this.turns.clear();
  }
  sweep() {
    const t = this.now();
    for (const [hostCid, r] of [...this.routes]) if (!(this.byConversation.has(hostCid) || t - r.at < ROUTE_IDLE_MS)) this.dropRoute(hostCid);
    for (const limiter of [this.pairAll, this.pairSource, this.authFailures, this.requests]) limiter.prune();
    for (const [ip, until] of this.blocked) if (until <= t) this.blocked.delete(ip);
  }
  dropRoute(hostCid) {
    this.routes.delete(hostCid);
    const token = this.tokens.get(hostCid);
    if (token) this.hub.revokeToken(token);
    this.tokens.delete(hostCid);
  }
  forgetChat(hostCid, agent) {
    const turnId = this.byConversation.get(hostCid), turn = turnId && this.turns.get(turnId);
    if (turn) this.stopTurn(turn);
    this.dropRoute(hostCid);
    const adapter = agent && this.hub.adapters.get(agent);
    if (adapter && typeof adapter.forget === 'function') Promise.resolve().then(() => adapter.forget({ id: hostCid })).catch(() => {});
  }
  handle(entry, req, res, pathname) {
    this.dispatch(entry, req, res, pathname).catch((err) => {
      this.log('request failed:', err && err.message);
      if (!res.headersSent) fail(res, 500, 'unknown', 'Something went wrong on the computer');
      else res.end();
    });
  }
  async dispatch(entry, req, res, pathname) {
    const ip = peerOf(req);
    if (!entry.remote || !this.enabled() || !this.isPeer(ip) || this.hub.disposed) return this.refuse(req, res, 404, 'not found');
    const matches = ROUTES.filter(({ match }) => match.test(pathname));
    if (!matches.length) return this.refuse(req, res, 404, 'not found');
    const hit = matches.find(({ method }) => method === req.method);
    if (!hit) return this.refuse(req, res, 405, 'method not allowed', '', { Allow: matches.map((route) => route.method).join(', ') });
    const { match, action: name, max, jsonBody, stream } = hit, params = match.exec(pathname).slice(1);
    const query = new URL(String(req.url || ''), 'http://phone').searchParams;
    if (name === 'pair') return this.pair(req, res, ip);
    const until = this.blocked.get(ip);
    if (until && until > this.now()) return this.refuse(req, res, 429, 'rate-limited', 'Too many tries with a wrong token', { 'Retry-After': String(Math.ceil((until - this.now()) / 1000)) });
    const pairing = this.identify(bearer(req));
    if (!pairing) {
      if (!this.authFailures.take(ip)) this.blocked.set(ip, this.now() + AUTH_BLOCK_MS);
      return this.refuse(req, res, 401, 'unauthorized');
    }
    if (!stream && !this.requests.take(pairing.id)) return this.refuse(req, res, 429, 'rate-limited', `At most ${REQUESTS_PER_MINUTE} requests a minute`, { 'Retry-After': this.requests.retryAfter(pairing.id) });
    if (this.hub.cfg.touchPairing(pairing.id, this.now())) this.emit({ event: 'changed' });
    // A turn's body can be 52 MB, so it takes its turn's place before it is read, until the request ends.
    const upload = name === 'startTurn', full = upload && this.turnsFull(pairing.id);
    if (full) return this.refuse(req, res, 429, 'rate-limited', full);
    if (upload) this.uploads.set(pairing.id, (this.uploads.get(pairing.id) || 0) + 1);
    try {
      const body = jsonBody ? await this.readJson(req, res, max) : await this.readCapped(req, res, max);
      if (body === undefined) return;
      // The phone may have been removed, or the switch turned off, while the body arrived: then nothing runs.
      const current = this.enabled() && !this.hub.disposed ? this.hub.cfg.pairing(pairing.id) : null;
      if (!current) return fail(res, this.enabled() ? 401 : 404, this.enabled() ? 'unauthorized' : 'not found');
      return await this[name](req, res, { pairing: current, ip, params, query, body });
    } finally {
      const left = upload ? (this.uploads.get(pairing.id) || 1) - 1 : 0;
      if (left > 0) this.uploads.set(pairing.id, left);
      else if (upload) this.uploads.delete(pairing.id);
    }
  }
  turnsFull(pairingId) {
    let mine = this.uploads.get(pairingId) || 0, all = 0;
    for (const n of this.uploads.values()) all += n;
    for (const turn of this.turns.values()) if (!turn.done) { all++; if (turn.pairingId === pairingId) mine++; }
    if (mine >= MAX_TURNS_PER_PHONE) return `At most ${MAX_TURNS_PER_PHONE} turns from one phone run at once`;
    if (all >= MAX_TURNS_ALL) return `At most ${MAX_TURNS_ALL} turns from phones run at once`;
    return null;
  }
  identify(token) { // Every entry is compared, in constant time, as in hub.identify().
    if (typeof token !== 'string' || !token || token.length > 512) return null;
    const hash = sha256(token);
    let found = null;
    for (const p of this.hashes) if (crypto.timingSafeEqual(p.hash, hash)) found = p.id;
    return found ? this.hub.cfg.pairing(found) : null;
  }
  // Answers once the request is read, like mcp.js reject(): a reset could otherwise reach the phone first.
  async refuse(req, res, status, code, detail = '', extra = {}) { await this.readBody(req, 0); if (!res.destroyed) fail(res, status, code, detail, extra); }
  readBody(req, max) {
    return new Promise((resolve) => {
      if (Number(req.headers['content-length'] || 0) > MAX_ABSURD) { req.destroy(); return resolve(TOO_BIG); }
      const chunks = [];
      let size = 0, tooBig = false;
      req.on('data', (chunk) => {
        if (tooBig) return;
        size += chunk.length;
        if (size > max) { tooBig = true; chunks.length = 0; } else chunks.push(chunk);
      });
      req.on('error', () => resolve(TOO_BIG));
      req.on('end', () => resolve(tooBig ? TOO_BIG : Buffer.concat(chunks)));
      req.on('close', () => resolve(TOO_BIG)); // Closed before the end (the phone hung up): settled anyway, so a turn's place comes free.
    });
  }
  async readCapped(req, res, max) { const raw = await this.readBody(req, max); return raw === TOO_BIG ? void tooLarge(res, max) : raw; }
  async readJson(req, res, max) {
    const raw = await this.readBody(req, max);
    if (raw === TOO_BIG) return void tooLarge(res, max);
    const body = quiet(() => JSON.parse(raw.toString('utf8') || 'null'), null);
    return isObj(body) ? body : void fail(res, 422, 'invalid', 'The body must be a JSON object');
  }
  desktop(req) {
    const s = req.socket;
    return { name: this.hostname(), version: this.hub.deps.appVersion || '0.0.0', platform: process.platform, address: String((s && s.localAddress) || this.hub.cfg.address()).replace(/^::ffff:/, ''),
      port: (s && s.localPort) || (this.hub.mcp && this.hub.mcp.ports().remote) || null };
  }
  async pair(req, res, ip) {
    if (!this.pairAll.allows('all') || !this.pairSource.allows(ip)) {
      const wait = this.pairSource.allows(ip) ? this.pairAll.retryAfter('all') : this.pairSource.retryAfter(ip);
      return this.refuse(req, res, 429, 'rate-limited', 'Too many tries. Wait a minute.', { 'Retry-After': wait });
    }
    this.pairAll.take('all');
    this.pairSource.take(ip);
    const body = await this.readJson(req, res, SMALL_BODY);
    if (body === undefined) return;
    const device = isObj(body.device) ? body.device : null;
    if (typeof body.code !== 'string' || body.code.length > 40 || !device || typeof device.name !== 'string') return fail(res, 422, 'invalid', 'Send {code, device: {name, platform, model, appVersion}}');
    const code = this.pairCode();
    if (!code) { this.dropCode(null); return fail(res, 410, 'expired', 'Start pairing again in Settings on the computer'); }
    if (!crypto.timingSafeEqual(sha256(normalizeCode(body.code)), code.hash)) {
      if (++code.failures >= PAIR_FAILURES) this.dropCode('burned');
      return fail(res, 401, 'wrong-code', 'That is not the code shown on the computer');
    }
    this.dropCode(null);
    const token = crypto.randomBytes(32).toString('base64url'), now = this.now();
    // Only a hash of the token is stored, as it is only compared and a hash needs no keyring; 256 random bits make plain SHA-256 as hard as guessing.
    const pairing = this.hub.cfg.addPairing({ id: `ph_${rand(10)}`, name: oneLine(device.name), platform: oneLine(device.platform), model: oneLine(device.model), tokenHash: sha256(token).toString('hex'),
      exportUntil: code.allowExport ? now + EXPORT_WINDOW_MS : null, now });
    if (!pairing) return fail(res, 409, 'full', `${MAX_PAIRINGS} phones are paired with this computer already. Remove one in Settings first.`);
    this.refresh();
    this.emit({ event: 'paired', pairing: { id: pairing.id, name: pairing.name } });
    return json(res, 200, { pairingId: pairing.id, token, desktop: this.desktop(req), exportUntil: pairing.exportUntil });
  }
  async hello(req, res, { pairing }) {
    const agents = {};
    await Promise.all(PHONE_AGENTS.map(async (id) => {
      const s = await this.hub.agentStatus(id).catch((err) => ({ state: 'unknown', detail: clip(err && err.message, 300) })), c = this.hub.cfg.data[id];
      agents[id] = { enabled: c.enabled !== false, state: s.state, detail: s.detail, model: c.model || '', access: 'ask' };
    }));
    const open = pairing.exportUntil && pairing.exportUntil > this.now();
    json(res, 200, { desktop: this.desktop(req), pairingId: pairing.id, exportUntil: open ? pairing.exportUntil : null, agents });
  }
  async export(req, res, { pairing }) {
    const until = pairing.exportUntil;
    if (!until || until <= this.now()) return fail(res, 403, 'export-closed', 'Open Settings > Agents > Phone on your computer and send your accounts again.');
    // One shot: closed before it goes out, so two requests at once can't both get it; a send that breaks off reopens it for the rest of the window.
    const bundle = this.bundle(), { cfg } = this.hub;
    cfg.setExportWindow(pairing.id, null);
    res.once('finish', () => {
      cfg.setExportWindow(pairing.id, null, { exported: true, now: this.now() });
      this.log('sent the accounts and settings to', pairing.id);
      this.emit({ event: 'exported', pairing: { id: pairing.id, name: pairing.name } });
    });
    res.once('close', () => { if (!res.writableFinished && until > this.now() && cfg.pairing(pairing.id)) cfg.setExportWindow(pairing.id, until); });
    json(res, 200, bundle);
  }
  // Not what describes this computer only: program paths, Claude's config folder, the Tailscale switches and host.
  bundle() {
    const { engine, cfg } = this.hub, s = (engine && engine.settings) || {};
    const keys = ['defaultAccountId', 'language', 'theme', 'signature', 'signatureHtml', 'vips', 'spam', 'syncInterval', 'hiddenViews', 'darkEmails', 'swipeActions', 'swipeRight', 'swipeLeft', 'notifications', 'sort', 'density'];
    const settings = {};
    for (const k of keys) if (k in s) settings[k] = JSON.parse(JSON.stringify(s[k]));
    const client = quiet(() => (engine && engine.google && typeof engine.google.client === 'function' ? engine.google.client() : null), null);
    const clark = cfg.get('clark'), openclaw = cfg.get('openclaw'), d = cfg.data;
    return {
      version: 1, exportedAt: this.now(), desktop: { name: this.hostname(), version: this.hub.deps.appVersion || '0.0.0' }, google: client ? { client_id: client.id, client_secret: client.secret } : null,
      accounts: engine && typeof engine.exportAccounts === 'function' ? engine.exportAccounts() : [], settings,
      // The phone only has Auto's mail part ("archive, move and mark mail without asking"), from Auto and Full. Clark's bridge uses the MCP port.
      agents: { defaultAgent: d.defaultAgent, permission: d.permission, autoMailActions: d.permission === 'auto' || d.permission === 'full', shortcuts: d.shortcuts ? JSON.parse(JSON.stringify(d.shortcuts)) : null,
        clark: { enabled: clark.enabled !== false, name: clark.name, url: clark.url, key: clark.key || '', model: clark.model },
        openclaw: { enabled: openclaw.enabled !== false, url: openclaw.url, key: openclaw.key || '', agent: openclaw.agent, model: openclaw.model },
        claude: { enabled: d.claude.enabled !== false, model: d.claude.model, access: d.claude.access },
        codex: { enabled: d.codex.enabled !== false, model: d.codex.model, access: d.codex.access }, mcp: { port: d.mcp.port } }
    };
  }
  async lists(req, res, { params, query }) {
    const [agent, what] = params;
    if (this.hub.cfg.data[agent].enabled === false) return fail(res, 409, 'disabled', `${AGENT_NAMES[agent]} is turned off on this computer`);
    const refresh = query.get('refresh') === '1';
    json(res, 200, what === 'models' ? await this.hub.models(agent, { refresh }) : await this.hub.ownSkills(agent, { refresh }));
  }
  async startTurn(req, res, { pairing, ip, body }) {
    let t;
    try { t = turnRequest(body, ip); } catch (err) { if (!(err instanceof BadRequest)) throw err; return fail(res, 422, 'invalid', err.message); }
    const hostCid = `p_${pairing.id}_${t.conversation.id}`;
    if (this.byConversation.has(hostCid)) return fail(res, 409, 'busy', 'A turn of this chat is still running');
    const turn = { id: `t_${rand(12)}`, pairingId: pairing.id, hostCid, phoneCid: t.conversation.id, agent: t.agent, controller: new AbortController(), approvals: new Map(), settled: new Set(),
      startOvers: new Map(), events: [], seq: 0, droppedMax: 0, res: null, heartbeat: null, graceTimer: null, stopTimer: null, dropTimer: null, tempDir: null, done: false, ended: false };
    turn.forced = new Promise((resolve) => (turn.force = resolve));
    this.turns.set(turn.id, turn);
    this.byConversation.set(hostCid, turn.id);
    this.chats.set(`${t.agent}\n${turn.phoneCid}`, hostCid);
    if (t.mcp) this.routes.set(hostCid, { pairingId: pairing.id, phoneCid: t.conversation.id, agent: t.agent, url: t.mcp.url, token: t.mcp.token, at: this.now() });
    this.push(turn, { type: 'started', turnId: turn.id, conversationId: turn.phoneCid, agent: turn.agent });
    this.attach(turn, req, res, 0);
    this.run(turn, t).catch((err) => this.finish(turn, { status: 'error', error: hubModule().toError(err) }));
  }
  async run(turn, t) {
    const hub = this.hub, { toError, ERROR_TEXT } = hubModule();
    if (hub.cfg.data[t.agent].enabled === false) return this.finish(turn, { status: 'error', error: { code: 'disabled', detail: `${AGENT_NAMES[t.agent]} is turned off on this computer` } });
    const adapter = hub.adapters.get(t.agent);
    if (!adapter) return this.finish(turn, { status: 'error', error: { code: 'unknown', detail: hub.adapterErrors.get(t.agent) || `${t.agent} adapter not available` } });
    const list = t.skills.length ? await hub.ownSkills(t.agent).catch(() => null) : null;
    const names = new Set((list && list.skills ? list.skills : []).map((s) => s.name));
    const skills = t.skills.filter((name) => names.has(name)).map((name) => ({ name }));
    if (turn.controller.signal.aborted || turn.done) return this.finish(turn, { status: 'stopped' });
    const files = this.writeImages(turn, t.files);
    // An effort the agent's current list no longer offers for the model goes, as hub.turnEffort() does.
    const offered = t.effort ? hub.effortsFor(t.agent, t.model) : null, effort = offered && !offered.includes(t.effort) ? null : t.effort;
    // Only a session or thread this computer gave this phone's chat: resuming another would hand its history and tool calls to this phone.
    const provider = this.ownProvider(turn, t.conversation.provider);
    if (provider.threadId) this.mapThread(provider.threadId, turn.hostCid);
    const kind = t.agent === 'codex' ? 'threadId' : 'sessionId', dropped = !t.firstTurn && Boolean(t.conversation.provider[kind]) && !provider[kind];
    const conversation = { id: turn.hostCid, agent: t.agent, title: t.conversation.title, provider, message: null, items: [] };
    const port = hub.mcp ? hub.mcp.ports().local : null;
    // Agents call the loopback listener and route() forwards: the phone's token stays off command lines and rollout files. Claude gets a per-chat token.
    const mcp = t.mcp && port ? { url: `http://127.0.0.1:${port}/mcp`, token: t.agent === 'claude' ? this.tokenFor(turn.hostCid, t.agent) : '' } : { url: '', token: '' };
    const setProvider = (patch) => {
      if (!isObj(patch) || turn.done) return;
      const clean = {};
      for (const k of ['sessionId', 'threadId']) if (typeof patch[k] === 'string' && patch[k]) clean[k] = clip(patch[k], 200);
      if (!Object.keys(clean).length) return;
      Object.assign(conversation.provider, clean);
      this.bindProvider(turn, clean);
      if (clean.threadId) this.mapThread(clean.threadId, turn.hostCid);
      this.push(turn, { type: 'provider', patch: clean });
    };
    const accepted = () => { if (turn.accepted || turn.done) return; turn.accepted = true; this.push(turn, { type: 'accepted' }); };
    // access 'ask': a paired phone's token should not be enough to run anything on this computer unseen.
    const handle = { id: turn.id, conversation, input: t.input, instructions: t.instructions || context.instructions(), text: t.text, action: t.action, skills, firstTurn: t.firstTurn, model: t.model,
      effort, access: 'ask', files, emails: t.emails, mcp, emit: (event) => this.onAdapterEvent(turn, event, ERROR_TEXT), approve: (request) => this.approve(turn, request), setProvider, accepted,
      startOver: () => this.startOver(turn, handle), signal: turn.controller.signal };
    if (dropped) {
      const text = t.agent === 'codex' ? 'Codex started a new thread' : 'Claude started a new session';
      this.push(turn, { type: 'notice', tone: 'info', code: t.agent === 'codex' ? 'new-thread' : 'new-session', text });
      await this.startOver(turn, handle);
    }
    let result;
    try { result = turn.controller.signal.aborted ? { status: 'stopped' } : await Promise.race([adapter.runTurn(handle), turn.forced]); }
    catch (err) { result = { status: 'error', error: toError(err) }; }
    this.finish(turn, result);
  }
  writeImages(turn, list) {
    if (!list.length) return [];
    const dir = path.join(this.hub.tempBase(), `phone-${rand(10)}`);
    fs.mkdirSync(dir, { recursive: true });
    this.hub.tempDirs.add(dir);
    turn.tempDir = dir;
    return list.map((f, i) => {
      const file = path.join(dir, `${i + 1}-${safeName(f.name)}`);
      fs.writeFileSync(file, f.data);
      return { id: f.id, name: f.name, type: f.type, kind: 'image', size: f.data.length, path: file, inline: true };
    });
  }
  removeTemp(turn) {
    const dir = turn.tempDir;
    if (!dir) return;
    turn.tempDir = null;
    fs.rm(dir, { recursive: true, force: true }, () => this.hub.tempDirs.delete(dir));
  }
  tokenFor(hostCid, agent) {
    let token = this.tokens.get(hostCid);
    if (!token) this.tokens.set(hostCid, (token = this.hub.issueToken({ agent, conversationId: hostCid })));
    return token;
  }
  mapThread(threadId, hostCid) { const key = String(threadId || ''); if (key && !this.hub.threads.has(key)) this.threads.set(key, hostCid); }
  loadProviderIds() {
    const stored = readJson(this.providerFile, null), ids = new Map();
    for (const r of isObj(stored) && Array.isArray(stored.ids) ? stored.ids.slice(-MAX_PROVIDER_IDS) : []) {
      if (!isObj(r) || !PROVIDER_KINDS.includes(r.kind) || !providerId(r.id) || !PHONE_AGENTS.includes(r.agent)) continue;
      if (typeof r.conversationId !== 'string' || !CONVERSATION_ID.test(r.conversationId) || typeof r.pairingId !== 'string' || !this.hub.cfg.pairing(r.pairingId)) continue;
      ids.set(providerKey(r.kind, r.id), { kind: r.kind, id: r.id, pairingId: r.pairingId, conversationId: r.conversationId, agent: r.agent });
    }
    return ids;
  }
  saveProviderIds() {
    try { writeJsonAtomic(this.providerFile, { version: 1, ids: [...this.providerIds.values()] }); } catch (err) { this.log('could not save the sessions of phone chats:', err && err.message); }
  }
  bindProvider(turn, patch) {
    if (!this.hub.cfg.pairing(turn.pairingId)) return; // A turn of a phone removed meanwhile is still stopping.
    let changed = false;
    for (const kind of PROVIDER_KINDS) {
      if (!providerId(patch[kind])) continue;
      const key = providerKey(kind, patch[kind]), was = this.providerIds.get(key);
      const r = { kind, id: patch[kind], pairingId: turn.pairingId, conversationId: turn.phoneCid, agent: turn.agent };
      this.providerIds.delete(key);
      this.providerIds.set(key, r);
      if (!was || was.pairingId !== r.pairingId || was.conversationId !== r.conversationId || was.agent !== r.agent) changed = true;
    }
    if (!changed) return;
    // Past the cap, the chats used longest ago start a new session next time.
    while (this.providerIds.size > MAX_PROVIDER_IDS) this.providerIds.delete(this.providerIds.keys().next().value);
    this.saveProviderIds();
  }
  // Only ids this computer gave this turn's phone, chat and agent, never one of its own chats'.
  ownProvider(turn, provider) {
    const out = {};
    for (const kind of PROVIDER_KINDS) {
      const id = provider[kind], key = providerKey(kind, id), r = id ? this.providerIds.get(key) : null;
      if (!r || r.pairingId !== turn.pairingId || r.conversationId !== turn.phoneCid || r.agent !== turn.agent || this.desktopHas(kind, id)) continue;
      out[kind] = id;
      this.providerIds.delete(key);
      this.providerIds.set(key, r);
    }
    return out;
  }
  desktopHas(kind, id) {
    if (kind === 'threadId' && this.hub.threads.has(id)) return true;
    for (const c of this.hub.conversations.values()) if (c.provider && c.provider[kind] === id) return true;
    return false;
  }
  dropProviderIds(match) {
    const before = this.providerIds.size;
    for (const [key, r] of [...this.providerIds]) if (match(r)) this.providerIds.delete(key);
    if (this.providerIds.size !== before) this.saveProviderIds();
  }
  onAdapterEvent(turn, event, ERROR_TEXT) {
    const build = turn.done || !isObj(event) ? null : ADAPTER_EVENTS.get(event.type), out = build ? build(event, ERROR_TEXT) : undefined;
    if (out !== undefined) this.push(turn, out);
  }
  push(turn, event) {
    if (turn.ended) return;
    const ev = { seq: ++turn.seq, ...event };
    turn.events.push(ev);
    if (turn.events.length > MAX_EVENTS) { // Streamed text goes first: the phone continues without it. Approvals, provider and done stay longest.
      const [gone] = turn.events.splice(Math.max(0, turn.events.findIndex((e) => e.type === 'text' || e.type === 'thinking')), 1);
      turn.droppedMax = Math.max(turn.droppedMax, gone.seq);
    }
    if (turn.res) turn.res.write(line(ev));
  }
  attach(turn, req, res, after) {
    if (turn.res && turn.res !== res) this.detach(turn, true);
    clearTimeout(turn.graceTimer);
    turn.graceTimer = null;
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
    if (req.socket) req.socket.setNoDelay(true);
    res.flushHeaders();
    if (turn.droppedMax > after) res.write(line({ type: 'gap' }));
    for (const ev of turn.events) if (ev.seq > after) res.write(line(ev));
    if (turn.ended) return res.end();
    turn.res = res;
    turn.heartbeat = unref(setInterval(() => res.write(PING), this.waits.heartbeat));
    res.on('close', () => this.streamClosed(turn, res));
  }
  detach(turn, end) {
    const res = turn.res;
    clearInterval(turn.heartbeat);
    Object.assign(turn, { res: null, heartbeat: null });
    if (res && end) res.end();
  }
  streamClosed(turn, res) {
    if (turn.res !== res) return;
    this.detach(turn, false);
    if (turn.done) return;
    turn.graceTimer = unref(setTimeout(() => { turn.graceTimer = null; if (!turn.res) this.stopTurn(turn); }, this.waits.grace));
  }
  finish(turn, result) {
    if (turn.done) return;
    turn.done = true;
    clearTimeout(turn.stopTimer);
    clearTimeout(turn.graceTimer);
    this.expireAll(turn);
    for (const done of [...turn.startOvers.values()]) done(null);
    const r = isObj(result) ? result : { status: 'error', error: { code: 'protocol', detail: 'the adapter returned nothing' } };
    const status = ['done', 'stopped', 'error'].includes(r.status) ? r.status : 'error';
    const error = status === 'error' ? hubModule().toError(r.error || { code: 'unknown' }) : null;
    this.push(turn, { type: 'done', status, ...(error ? { error } : {}) });
    turn.ended = true;
    if (this.byConversation.get(turn.hostCid) === turn.id) this.byConversation.delete(turn.hostCid);
    const route = this.routes.get(turn.hostCid);
    if (route) route.at = this.now();
    this.detach(turn, true);
    this.removeTemp(turn);
    turn.dropTimer = unref(setTimeout(() => this.turns.delete(turn.id), KEEP_FINISHED_MS));
  }
  stopTurn(turn) {
    if (turn.done) return;
    turn.controller.abort();
    this.expireAll(turn);
    for (const done of [...turn.startOvers.values()]) done(null);
    if (!turn.stopTimer) turn.stopTimer = unref(setTimeout(() => turn.force({ status: 'stopped' }), this.waits.stop));
  }
  ownTurn(pairing, turnId) { const turn = this.turns.get(turnId); return turn && turn.pairingId === pairing.id ? turn : null; }
  async events(req, res, { pairing, params, query }) {
    const turn = this.ownTurn(pairing, params[0]);
    if (!turn) return fail(res, 404, 'not-found', 'No such turn, or it ended more than two minutes ago');
    const after = Number.parseInt(query.get('after') || '0', 10);
    this.attach(turn, req, res, Number.isFinite(after) && after > 0 ? after : 0);
  }
  async stop(req, res, { pairing, params }) {
    const turn = this.ownTurn(pairing, params[0]);
    if (!turn) return fail(res, 404, 'not-found', 'No such turn');
    this.stopTurn(turn);
    json(res, 200, { ok: true });
  }
  approve(turn, request) {
    const { card, refusal } = hubModule().approvalCard(isObj(request) ? request : {});
    Object.assign(card, { source: turn.agent, kind: 'runtime' });
    const approvalId = `a_${rand(10)}`, answered = (choice) => Object.assign(Promise.resolve(choice), { itemId: approvalId });
    if (turn.done) return answered('cancel');
    if (refusal) {
      turn.settled.add(approvalId);
      this.push(turn, { type: 'approval', approvalId, card, status: 'denied', decision: refusal.id, declinedBy: 'rukoo' });
      return answered(refusal.id);
    }
    let resolve; // itemId: adapters hand it back to hub.expireApproval() when the agent withdraws the request.
    const promise = Object.assign(new Promise((r) => (resolve = r)), { itemId: approvalId });
    turn.approvals.set(approvalId, { resolve, key: request && request.key != null ? String(request.key) : null, choices: card.choices });
    this.push(turn, { type: 'approval', approvalId, card, status: 'pending' });
    return promise;
  }
  async decide(req, res, { pairing, params, body }) {
    const turn = this.ownTurn(pairing, params[0]);
    if (!turn) return fail(res, 404, 'not-found', 'No such turn');
    const approvalId = params[1], w = turn.approvals.get(approvalId);
    if (!w) return turn.settled.has(approvalId) ? json(res, 200, { status: 'settled' }) : fail(res, 404, 'not-found', 'No such approval');
    const choice = typeof body.choice === 'string' ? body.choice : '';
    if (!w.choices.some((c) => c.id === choice)) return fail(res, 422, 'invalid', 'That is not one of the choices on the card');
    turn.approvals.delete(approvalId);
    turn.settled.add(approvalId);
    w.resolve(choice);
    this.push(turn, { type: 'approval-decided', approvalId, decision: choice });
    json(res, 200, { ok: true });
  }
  expire(turn, approvalId, w) {
    turn.approvals.delete(approvalId);
    turn.settled.add(approvalId);
    w.resolve('cancel');
    this.push(turn, { type: 'approval-expired', approvalId });
  }
  expireAll(turn) { for (const [approvalId, w] of [...turn.approvals]) this.expire(turn, approvalId, w); }
  // From hub.expireApproval(): the agent withdrew a request. True for every chat of a phone, so the hub looks no further.
  expireApproval(cid, itemOrKey) {
    if (!this.owns(cid)) return false;
    const turn = this.turns.get(this.byConversation.get(cid));
    if (!turn) return true;
    const hit = [...turn.approvals].find(([approvalId, w]) => approvalId === itemOrKey || (w.key !== null && w.key === String(itemOrKey)));
    if (hit) this.expire(turn, hit[0], hit[1]);
    return true;
  }
  // The agent lost its session (hub.js startOver): the phone has the transcript and sends a new first turn to start-over/:requestId. Never throws.
  startOver(turn, handle) {
    if (turn.done || turn.controller.signal.aborted) return Promise.resolve(handle.input);
    const requestId = `r_${rand(10)}`;
    return new Promise((resolve) => {
      const done = (input, timedOut = false) => {
        clearTimeout(timer);
        turn.startOvers.delete(requestId);
        if (typeof input === 'string') handle.input = input;
        else if (timedOut) this.push(turn, { type: 'notice', tone: 'info', code: 'start-over-missed', text: 'The new session did not get the email again' });
        resolve(handle.input);
      };
      const timer = unref(setTimeout(() => done(null, true), this.waits.startOver));
      turn.startOvers.set(requestId, done);
      this.push(turn, { type: 'start-over', requestId });
    });
  }
  async startOverReply(req, res, { pairing, params, body }) {
    const turn = this.ownTurn(pairing, params[0]), done = turn && turn.startOvers.get(params[1]);
    if (!done) return fail(res, 404, 'not-found', 'No such request, or it timed out');
    if (typeof body.input !== 'string' || !body.input || body.input.length > INPUT_MAX) return fail(res, 422, 'invalid', `input must be text of at most ${INPUT_MAX} characters`);
    done(body.input);
    json(res, 200, { ok: true });
  }
  async forget(req, res, { pairing, body }) {
    if (!PHONE_AGENTS.includes(body.agent) || typeof body.conversationId !== 'string' || !CONVERSATION_ID.test(body.conversationId)) return fail(res, 422, 'invalid', 'Send {agent: "claude" or "codex", conversationId}');
    this.forgetChat(`p_${pairing.id}_${body.conversationId}`, body.agent);
    this.dropProviderIds((r) => r.pairingId === pairing.id && r.conversationId === body.conversationId && r.agent === body.agent);
    json(res, 200, { ok: true });
  }
  async unpairSelf(req, res, { pairing }) { this.unpair(pairing.id, 'phone'); json(res, 200, { ok: true }); }
  // Where a Claude Code or Codex tool call goes: a phone chat's route, GONE for one without, or null for this computer's own. Loopback identities only.
  route(identity, args, meta) {
    if (!identity || identity.remote) return null;
    const cid = identity.conversationId;
    if (cid) return this.owns(cid) ? this.routes.get(cid) || GONE : null;
    // Codex's token is shared: its thread id comes from Codex, not the model, so it counts before conversation_id.
    const m = isObj(meta) ? meta : {}, codex = isObj(m['x-codex-turn-metadata']) ? m['x-codex-turn-metadata'].thread_id : null, threadId = m.threadId || codex;
    if (threadId) {
      const key = String(threadId);
      if (this.hub.threads.has(key)) return null;
      const hostCid = this.threads.get(key);
      if (hostCid) return this.routes.get(hostCid) || GONE;
    }
    const asked = isObj(args) && typeof args.conversation_id === 'string' ? args.conversation_id : '';
    if (!asked || this.hub.conversations.has(asked)) return null;
    const hits = [...this.routes.values()].filter((r) => r.phoneCid === asked && r.agent === identity.agent);
    if (hits.length === 1) return hits[0];
    return !hits.length && this.chats.has(`${identity.agent}\n${asked}`) ? GONE : null;
  }
  // tools/call to the phone's MCP server with the phone's token for this chat; the phone finds the chat by _meta "rukoo/conversation", set here.
  async forward(route, identity, name, args, meta) {
    const hub = this.hub;
    if (route === GONE || !isObj(route) || !route.url) {
      return errorResult(`Rukoo could not run ${name}: this chat belongs to Rukoo on a phone, and the phone's connection to this chat has ended. Ask the user to send the message again from the phone.`);
    }
    // A custom agent's settings are in the custom list (config.agentData); a removed one has none.
    const agentCfg = hub.cfg && (typeof hub.cfg.agentData === 'function' ? hub.cfg.agentData(identity.agent) : hub.cfg.data && hub.cfg.data[identity.agent]);
    if (agentCfg && agentCfg.enabled === false) return errorResult(`${hub.agentName(identity.agent)} is turned off in Rukoo, so Rukoo's tools are not available. The user can turn it on in Settings > Agents.`);
    const failed = (detail) => errorResult(`Rukoo on your phone could not run ${name}: ${detail}`);
    if (!this.enabled() || !hub.cfg.pairing(route.pairingId)) return failed('this computer no longer lets the phone use it');
    route.at = this.now();
    const id = `f_${rand(10)}`;
    const _meta = { ...(isObj(meta) ? meta : {}), 'rukoo/conversation': route.phoneCid, 'rukoo/agent': route.agent, 'rukoo/host': this.hostname() };
    const message = { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: isObj(args) ? args : {}, _meta } };
    let res;
    try {
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${route.token}`, 'MCP-Protocol-Version': '2025-06-18' };
      res = await this.fetch(route.url, { method: 'POST', headers, body: JSON.stringify(message), redirect: 'error', signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS) });
    } catch (err) {
      const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return failed(timedOut ? `no answer within ${FORWARD_TIMEOUT_MS / 1000} s` : describe(err));
    }
    let text;
    try { text = await readAll(res, FORWARD_MAX); } catch (err) { return failed(err instanceof AgentError ? err.detail : `the answer broke off: ${describe(err)}`); }
    if (res.status === 401) return failed('the phone did not accept the token of this chat');
    if (res.status !== 200) return failed(`HTTP ${res.status}`);
    const reply = parseReply(text, res.headers.get('content-type'), id);
    if (!reply) return failed('the phone sent an answer this computer did not understand');
    if (reply.error !== undefined) return failed(clip(oneLine((isObj(reply.error) && reply.error.message) || reply.error), 300) || 'error');
    if (!isObj(reply.result)) return failed('the phone sent an answer this computer did not understand');
    return reply.result;
  }
}
async function readAll(res, max) {
  if (!res.body) return '';
  const reader = res.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw new AgentError('protocol', `the answer is larger than ${Math.round(max / 1024 / 1024)} MB`);
      chunks.push(value);
    }
  } finally { reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}
// A JSON-RPC answer, plain or as Server-Sent Events (Streamable HTTP lets a server choose); null when it is neither.
function parseReply(text, type, id) {
  const parse = (s) => quiet(() => { const v = JSON.parse(s); return isObj(v) ? v : null; }, null);
  if (!/text\/event-stream/i.test(String(type || ''))) return parse(text);
  let found = null;
  for (const block of String(text).split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    const msg = data ? parse(data) : null;
    if (msg && msg.id === id && ('result' in msg || 'error' in msg)) found = msg;
  }
  return found;
}
function turnRequest(body, ip) {
  const { cleanModel } = hubModule(), text = (v, max, field, required = false) => {
    if (v == null && !required) return '';
    if (typeof v !== 'string' || (required && !v) || v.length > max) bad(`${field} must be text of at most ${max} characters`);
    return v;
  };
  const list = (v, max, field) => (v == null ? [] : Array.isArray(v) && v.length <= max ? v : bad(`${field} must be a list of at most ${max}`));
  if (!PHONE_AGENTS.includes(body.agent)) bad('agent must be claude or codex');
  const c = isObj(body.conversation) ? body.conversation : bad('conversation is missing');
  if (typeof c.id !== 'string' || !CONVERSATION_ID.test(c.id)) bad('conversation.id must be 1 to 100 letters, digits, - or _');
  const provider = {};
  if (isObj(c.provider)) for (const k of PROVIDER_KINDS) if (providerId(c.provider[k])) provider[k] = c.provider[k];
  const skills = list(body.skills, MAX_SKILLS, 'skills'), files = list(body.files, MAX_FILES, 'files');
  const emails = body.emails == null ? [] : body.emails;
  if (!Array.isArray(emails) || emails.length > MAX_EMAILS || emails.some((e) => typeof e !== 'string' || !e || e.length > 4000)) bad(`emails must be a list of at most ${MAX_EMAILS} ids`);
  let effort = null;
  if (body.effort != null && body.effort !== '') effort = EFFORTS.includes(body.effort) ? body.effort : bad(`effort must be one of ${EFFORTS.join(', ')}`);
  let model = null;
  try { model = cleanModel(body.model); } catch (_) { bad('model must be a model name of at most 200 characters'); }
  // The input is built on the phone as context.turnText does with local false: no paths on the phone, and email inside it in <unsafe_content> tags.
  return {
    agent: body.agent, conversation: { id: c.id, title: oneLine(typeof c.title === 'string' ? c.title : '').slice(0, 80), provider }, input: text(body.input, INPUT_MAX, 'input', true),
    text: text(body.text, TEXT_MAX, 'text'), instructions: text(body.instructions, INSTRUCTIONS_MAX, 'instructions') || null, action: text(body.action, 40, 'action') || null,
    skills: skills.map((s) => (isObj(s) && typeof s.name === 'string' && s.name && s.name.length <= 200 ? s.name : bad('each skill is {name}'))),
    firstTurn: body.firstTurn === true, model, effort, files: files.map((f, i) => phoneImage(f, i)), emails: emails.slice(), mcp: body.mcp == null ? null : phoneMcp(body.mcp, ip)
  };
}
function phoneImage(f, i) {
  if (!isObj(f) || typeof f.data !== 'string') bad(`files[${i}] must be {id, name, type, kind: "image", data}`);
  if (f.kind != null && f.kind !== 'image') bad(`files[${i}]: only images go along with a turn`);
  // Room for line breaks: Android's Base64.DEFAULT wraps at 76 characters.
  if (f.data.length > Math.ceil((INLINE_IMAGE_MAX * 4) / 3) * 1.05 + 16 || !/^[A-Za-z0-9+/=\s]*$/.test(f.data)) bad(`files[${i}] is not base64 of at most ${INLINE_IMAGE_MAX} bytes`);
  const data = Buffer.from(f.data, 'base64'), type = imageType(data);
  if (!type) bad(`files[${i}] is not a PNG, JPEG, GIF or WebP image`);
  if (data.length > INLINE_IMAGE_MAX) bad(`files[${i}] is larger than ${INLINE_IMAGE_MAX} bytes`);
  const id = typeof f.id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(f.id) ? f.id : `phone-${i + 1}`;
  const name = oneLine(typeof f.name === 'string' ? f.name : '').slice(0, 200) || `image-${i + 1}`;
  return { id, name, type, data };
}
// The phone's own MCP server, on the address this request came from: a paired phone can't make this computer post tool calls to another tailnet host.
function phoneMcp(m, ip) {
  if (!isObj(m)) bad('mcp must be {url, token}');
  const u = quiet(() => new URL(String(m.url || '')), null), port = u ? Number(u.port) : 0;
  const ok = u && u.protocol === 'http:' && !u.username && !u.password && u.pathname === '/mcp' && !u.search && !u.hash && /^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname) && u.hostname === ip &&
    Number.isInteger(port) && port >= 1024 && port <= 65535;
  if (!ok) bad(`mcp.url must be http://${ip}:<port>/mcp, on the address this request came from`);
  if (typeof m.token !== 'string' || !m.token || m.token.length > 512 || /\s/.test(m.token)) bad('mcp.token must be a token of at most 512 characters');
  return { url: `http://${u.hostname}:${port}/mcp`, token: m.token };
}
module.exports = { PhoneHost, Limiter, peerOf, normalizeCode, imageType, CODE_ALPHABET, PAIR_TTL_MS, PAIR_FAILURES, EXPORT_WINDOW_MS, HEARTBEAT_MS,
  REATTACH_GRACE_MS, STOP_GRACE_MS, START_OVER_WAIT_MS, PHONE_TURN_MAX, MAX_TURNS_PER_PHONE, MAX_TURNS_ALL, MAX_PROVIDER_IDS };
