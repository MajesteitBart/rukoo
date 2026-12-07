'use strict';
const { readJson } = require('./json-file');
// "Run on this computer" for team chat agents (docs/chat.md), one agent-runner-child.js process each. Nothing the window calls alone runs a program,
// sends a secret without a person's native approval in main, or hands it a key. Keys are held in memory (hold) or stored encrypted (secrets.js); the
// window and the log hear codes, never a server's text.
const crypto = require('crypto'), EventEmitter = require('events'), fs = require('fs'), os = require('os'), path = require('path');
const { makeBackend, endpoint } = require('../../integrations/agent-runner/backends.js');
const FILE = 'agent-runs.json', DIR = 'agent-runs', CHILD = path.join(__dirname, 'agent-runner-child.js');
// The pauses before a runner that ended by itself starts again, the last repeating; one that ran STEADY starts over.
const DELAYS = [2000, 5000, 15000, 30000, 60000, 120000, 300000], STEADY = 2 * 60 * 1000, HELD_FOR = 10 * 60 * 1000;
const STOP_WAIT = 5000; // The runner itself waits up to 4 s for its turn (runner.js STOP_GRACE).
const RUNNER_CONTEXT = Object.freeze({ threadMessages: 50, channelMessages: 20, maxChars: 30000 }); // As the key step shows it (src/renderer/chat-agents.js).
const BUILT_IN = ['clark', 'openclaw', 'claude', 'codex'], CUSTOM_ID = /^cx_[a-z0-9]{10}$/, WS_ID = /^w_[A-Za-z0-9_-]{22}$/;
const MEMBER_ID = /^u_[A-Za-z0-9_-]{22}$/, AGENT_KEY = /^rka_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;
// "A program of my own" (chat-agents.js OWN_PROGRAM): only for the export.
const OWN_PROGRAM = 'own', PLACEHOLDER_BACKEND = Object.freeze({ type: 'command', command: 'my-agent' });
const KEY_ENV = Object.freeze({ hermes: 'HERMES_API_KEY', openclaw: 'OPENCLAW_GATEWAY_TOKEN', custom: 'AGENT_API_KEY' });
// The codes a runner reports, the only words of a runner that reach the window.
const CODES = new Set(['offline', 'http', 'timeout', 'missing', 'exit', 'empty', 'failed', 'protocol', 'config', 'server', 'too_large', 'stopped', 'backend',
  'unreachable', 'backend_key', 'key_env', 'placeholder', 'runner', 'changed', 'other']);
const IDENTITY = ['use', 'kind', 'type', 'program', 'args', 'configDir', 'address', 'agent', 'headers']; // What an approval records, in this order.
const ROUTE = Object.freeze({ runs: '/v1/runs', openai: '/v1/chat/completions' }), EXIT_CHANGED = 3;
// The runner's PDF_MAX (10 MB) as base64, and one file's text in the chat panel (chatfiles.js FILE_TEXT_INLINE).
const PDF_DATA_MAX = Math.ceil((10 * 1024 * 1024) / 3) * 4, PDF_TEXT_MAX = 20000;
const text = (v) => (typeof v === 'string' ? v.trim() : ''), withModel = (backend, model) => (text(model) ? { ...backend, model: text(model) } : backend);
const idOf = (ws, agent) => `${ws} ${agent}`, isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const validIds = (ws, agent) => WS_ID.test(ws) && MEMBER_ID.test(agent);
const recycle = (runs, id, restart) => runs.queue(id, () => runs.cycle(id, { restart })).catch(() => {});
const codeOf = (v) => (typeof v === 'string' && CODES.has(v) ? v : 'other'), statusOf = (v) => (Number.isSafeInteger(v) && v >= 100 && v <= 599 ? v : null);
const errCode = (err) => (typeof err.code === 'string' ? err.code : 'error');
const stored = ({ ws, agent, name, use, key, keyAt, on, refused, stoppedAt, approved }) => ({ ws, agent, name, use, key, keyAt, on, refused, stoppedAt, approved });
// Without control or format characters, which could turn text around in a native question.
const cleanName = (v) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) : '');
// A path given in full: absolute, with nothing that a working folder or a drive of the moment would decide.
const fullPath = (p) => typeof p === 'string' && p !== '' && path.isAbsolute(p) && path.resolve(p) === path.normalize(p);
class RunError extends Error { constructor(code) { super(code); this.code = code; } }
function quiet(fn, fallback) { try { return fn(); } catch (_) { return fallback; } }
function orThrow(fn, code) { try { return fn(); } catch (_) { throw new RunError(code); } }
function customKeyEnv(name) { // As chat-agents.js customKeyEnv makes it: the name in capitals with _API_KEY.
  const base = text(name).normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (!base) return KEY_ENV.custom;
  return /^[0-9]/.test(base) ? `AGENT_${base}_API_KEY` : `${base}_API_KEY`;
}
function runBackend(cfg, use) {
  if (!cfg || typeof use !== 'string' || !(BUILT_IN.includes(use) || CUSTOM_ID.test(use))) return null;
  if (typeof cfg.enabled === 'function' && !cfg.enabled(use)) return null;
  const c = cfg.get(use);
  if (!c || c.enabled === false) return null;
  const name = typeof cfg.displayName === 'function' ? cfg.displayName(use) : use;
  if (use === 'clark') return text(c.url) ? { name, kind: 'hermes', backend: withModel({ type: 'runs', url: text(c.url) }, c.model), secret: text(c.key) } : null;
  if (use === 'openclaw') { // A backend model of Settings goes in the x-openclaw-model header, as Rukoo sends it.
    if (!text(c.url)) return null;
    const headers = text(c.model) ? { headers: { 'x-openclaw-model': text(c.model) } } : {};
    return { name, kind: 'openclaw', backend: { type: 'openai', url: text(c.url), model: `openclaw/${text(c.agent) || 'default'}`, ...headers }, secret: text(c.key) };
  }
  if (use === 'claude' || use === 'codex') {
    const exe = text(c.exe), configDir = use === 'claude' ? text(c.configDir) : '';
    return { name, kind: use, backend: withModel({ type: use, ...(exe ? { exe } : {}), ...(configDir ? { configDir } : {}) }, c.model), secret: '' };
  }
  if (!text(c.url) || !['runs', 'openai'].includes(c.protocol)) return null;
  return { name: text(c.name) || name, kind: 'custom', backend: withModel({ type: c.protocol, url: text(c.url) }, c.model), secret: text(c.key) };
}
function exportBackend(cfg, use) {
  if (use === OWN_PROGRAM) return { ...PLACEHOLDER_BACKEND };
  const b = runBackend(cfg, use);
  if (!b) return null;
  if (!b.secret) return b.backend;
  const keyEnv = b.kind === 'custom' ? customKeyEnv(b.name) : KEY_ENV[b.kind], { type, url, ...rest } = b.backend;
  return { type, url, keyEnv, ...rest };
}
function canonicalProgram(file, { platform = process.platform } = {}) {
  const win = platform === 'win32';
  if (!fullPath(file) || (win && path.extname(file).toLowerCase() !== '.exe')) throw new RunError('unresolved');
  const real = orThrow(() => {
    const r = fs.realpathSync.native(file);
    if (!fs.statSync(r).isFile()) throw new Error('not a file');
    if (!win) fs.accessSync(r, fs.constants.X_OK);
    return r;
  }, 'missing');
  if (win && path.extname(real).toLowerCase() !== '.exe') throw new RunError('unresolved');
  return real;
}
// Where backends.js exe() finds the program, made canonical: the runner gets exactly that file and looks for nothing.
function resolveProgram(type, exe) { return canonicalProgram(orThrow(() => makeBackend({ type, ...(exe ? { exe } : {}) }).exe(), 'missing')); }
// As backends.js endpoint() sends to it, without query, fragment or credentials; null for one it refuses.
const addressOf = (url) => quiet(() => endpoint(text(url), '/').href.replace(/\/$/, ''), null);
const requestOf = (be) => quiet(() => endpoint(text(be.url), ROUTE[be.type]).href, null);
// Loopback, a private or carrier-grade (tailnet) IPv4 range, ::1, a unique local IPv6 address, or a .ts.net name.
function ownNetwork(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || (host.endsWith('.ts.net') && host.length > '.ts.net'.length)) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (host === '::1') return true;
  const first = host.includes(':') ? host.split(':')[0] : null;
  return first !== null && first !== '' && (parseInt(first, 16) & 0xfe00) === 0xfc00;
}
function plainHttp(url) { return quiet(() => { const u = new URL(text(url)); return u.protocol === 'http:' && !ownNetwork(u.hostname); }, false); }
function fullFolder(dir) { if (!fullPath(dir)) throw new RunError('unresolved'); return path.normalize(dir); }
// What a person approves: a program and its settings folder, or a server's address, OpenClaw's agent and a headers hash.
function identify(use, b, { resolve = resolveProgram, env = process.env, home = os.homedir() } = {}) {
  const be = (b && b.backend) || {}, out = { use, kind: b.kind || be.type };
  if (be.type === 'claude' || be.type === 'codex') {
    const configDir = () => fullFolder(be.type === 'claude' ? text(be.configDir) || text(env.CLAUDE_CONFIG_DIR) || path.join(home, '.claude') : text(env.CODEX_HOME) || path.join(home, '.codex'));
    return Object.assign(out, { type: be.type, program: resolve(be.type, text(be.exe)), configDir: configDir() });
  }
  if (be.type === 'command') { // Only a test's backendFor answers a command; runBackend never does.
    const argv = (Array.isArray(be.command) ? be.command : [be.command]).map(String);
    return Object.assign(out, { type: 'command', program: resolve('command', argv[0]), args: argv.slice(1) });
  }
  if (be.type !== 'runs' && be.type !== 'openai') throw new RunError('unknown_backend');
  const address = addressOf(be.url);
  if (!address) throw new RunError('unknown_backend');
  Object.assign(out, { type: be.type, address });
  if (b.kind === 'openclaw') out.agent = text(be.model);
  const headers = Object.entries(isObj(be.headers) ? be.headers : {}).filter(([k]) => k.toLowerCase() !== 'x-openclaw-model');
  const sorted = headers.map(([k, v]) => [k.toLowerCase(), String(v)]).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  if (sorted.length) out.headers = crypto.createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
  return out;
}
function pickIdentity(v) {
  if (!isObj(v)) return null;
  const out = {};
  for (const k of IDENTITY) {
    if (v[k] === undefined) continue;
    if (k === 'args' && Array.isArray(v.args)) out.args = v.args.map(String);
    else if (k !== 'args' && typeof v[k] === 'string') out[k] = v[k];
    else return null;
  }
  return out.use && out.type ? out : null;
}
const sameIdentity = (a, b) => Boolean(a && b) && JSON.stringify(pickIdentity(a)) === JSON.stringify(pickIdentity(b));
// A utility process in Electron, a fork in plain Node (the tests). kill() a second time ends it outright.
function forkRunner(modulePath, args, { env, serviceName }) {
  if (process.versions.electron && process.type === 'browser') {
    const child = require('electron').utilityProcess.fork(modulePath, args, { env, stdio: ['ignore', 'ignore', 'pipe'], serviceName });
    return { post: (msg) => child.postMessage(msg), onMessage: (fn) => child.on('message', fn), onExit: (fn) => child.on('exit', (code) => fn(code)), stderr: child.stderr,
      kill: () => child.kill() };
  }
  // execArgv in full: a fork would inherit the parent's, such as the test runner's.
  const child = require('child_process').fork(modulePath, args, { env, execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
  child.on('error', () => {}); // A message to a process that just ended fails with EPIPE; the exit says what happened.
  let kills = 0;
  const post = (msg) => { if (child.connected) child.send(msg, () => {}); };
  return { post, onMessage: (fn) => child.on('message', fn), onExit: (fn) => child.on('exit', (code) => fn(code === null ? -1 : code)), stderr: child.stderr,
    kill: () => child.kill(++kills > 1 ? 'SIGKILL' : 'SIGTERM') };
}
function runnerEnv(base = process.env) {
  const env = { ...base };
  for (const name of Object.keys(env)) if (['ELECTRON_RUN_AS_NODE', 'RUKOO_AGENT_KEY'].includes(name.toUpperCase())) delete env[name];
  return env;
}
// Writes a new 0600 file of a random name that then takes file's place, so a link at file is replaced, never followed. Windows can refuse the rename
// for a moment while another process has the file open: a few tries.
function writePrivate(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(file)}.${crypto.randomBytes(8).toString('hex')}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, data);
    fs.closeSync(fd);
    fd = null;
    for (let tries = 1; ; tries++) {
      try { fs.renameSync(tmp, file); return; } catch (err) {
        if (tries >= 5 || process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  } finally {
    if (fd !== null) fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
  }
}
class AgentRuns extends EventEmitter {
  constructor({ dataDir, secrets, canKeep = () => false, account, backendFor = () => null, exportFor = () => null, agentExists = () => Promise.resolve(null),
    ask = async (q) => q.cancel, saveTo = async () => null, memberName = () => '', ownerAlive = () => true, readPdf = null, t = require('../i18n').t,
    resolve = resolveProgram, env = process.env, home = os.homedir(), fork = forkRunner, child = CHILD, delays = DELAYS, steady = STEADY,
    stopWait = STOP_WAIT, heldFor = HELD_FOR, now = Date.now, log = () => {} }) {
    super();
    Object.assign(this, { dataDir, file: path.join(dataDir, FILE), dir: path.join(dataDir, DIR) });
    Object.assign(this, { secrets, canKeep, account, backendFor, exportFor, agentExists, ask, saveTo, memberName, ownerAlive, t, resolve, env, home, fork, child, delays, steady, stopWait, now, log });
    this.readPdf = typeof readPdf === 'function' ? readPdf : null;
    this.heldFor = heldFor || HELD_FOR;
    this.data = { version: 1, server: null, session: null, runs: [] };
    Object.assign(this, { live: new Map(), procs: new Map(), ops: new Map(), held: new Map(), asking: false, followed: null, closed: false, closing: null });
    this.onStatus = () => this.follow();
    this.writeFile = writePrivate;
  }
  init() {
    this.load();
    if (this.account && typeof this.account.on === 'function') this.account.on('status', this.onStatus);
    this.follow();
    return this;
  }
  load() {
    const saved = readJson(this.file, null);
    if (!saved || saved.version !== 1 || !Array.isArray(saved.runs)) return;
    const runs = [], num = (v) => (Number.isFinite(v) ? v : null), str = (v) => (typeof v === 'string' ? v : null);
    for (const r of saved.runs) {
      if (!r || !WS_ID.test(r.ws) || !MEMBER_ID.test(r.agent) || typeof r.key !== 'string' || !r.key.startsWith('enc:') || runs.some((x) => x.ws === r.ws && x.agent === r.agent)) continue;
      runs.push({ ws: r.ws, agent: r.agent, name: text(r.name).slice(0, 80), use: text(r.use), key: r.key, keyAt: num(r.keyAt), on: r.on === true, refused: r.refused === true,
        stoppedAt: num(r.stoppedAt), approved: pickIdentity(r.approved) });
    }
    this.data = { version: 1, server: str(saved.server), session: str(saved.session), runs };
  }
  // Writes runs and only then takes them: a write that fails throws RunError('save_failed') and changes nothing.
  persist(runs, meta = this.data) {
    try {
      if (!runs.length) fs.rmSync(this.file, { force: true });
      else this.writeFile(this.file, JSON.stringify({ version: 1, server: meta.server, session: meta.session, runs: runs.map(stored) }));
    } catch (err) {
      this.log('warn', `could not save the agent setups: ${errCode(err)}`);
      throw new RunError('save_failed');
    }
    this.data = { version: 1, server: meta.server, session: meta.session, runs };
  }
  update(id, changes) { this.persist(this.data.runs.map((r) => (idOf(r.ws, r.agent) === id ? { ...r, ...changes } : r))); return this.findId(id); }
  signature() {
    const status = this.account && typeof this.account.status === 'function' ? this.account.status() : null, signedIn = Boolean(status && status.signedIn);
    return { signedIn, server: signedIn ? String(status.server || '') : '', session: signedIn ? this.account.sessionTag || null : null };
  }
  signedIn() { return this.signature().signedIn; }
  follow() {
    if (this.closed) return;
    const { signedIn, server, session } = this.signature(), sig = `${signedIn}\n${server}\n${session}`;
    if (sig === this.followed) return;
    this.followed = sig;
    if (!signedIn) return this.wipe('signed out');
    if (this.data.runs.length && (this.data.session !== session || this.data.server !== server)) this.wipe('another sign-in');
    Object.assign(this.data, { server, session });
    for (const run of this.data.runs) if (run.on && !run.refused) recycle(this, idOf(run.ws, run.agent), false);
    this.changed();
  }
  // Files go again once each runner exited, as one that stops can still write its state file.
  wipe(why) {
    const had = this.data.runs.length;
    this.data = { version: 1, server: null, session: null, runs: [] };
    for (const map of [this.live, this.held]) { for (const v of map.values()) clearTimeout(v.timer); map.clear(); }
    for (const id of [...this.procs.keys()]) this.endProcess(id).then(() => !this.data.runs.length && this.removeFiles());
    this.removeFiles();
    if (had) this.log('info', `agent setups deleted: ${why}`);
    this.changed();
  }
  hold(ws, agent, key, owner, name = '') {
    if (!validIds(ws, agent) || typeof key !== 'string' || !AGENT_KEY.test(key) || key.slice(4, 26) !== agent.slice(2) || owner == null) return false;
    const { signedIn, session } = this.signature();
    if (!signedIn || !this.ownerAlive(owner)) return false;
    const id = idOf(ws, agent);
    this.drop(id);
    const timer = setTimeout(() => this.drop(id), this.heldFor);
    if (timer.unref) timer.unref();
    this.held.set(id, { key, owner, session, name: cleanName(name), timer });
    return true;
  }
  holdOf(id, owner) {
    const h = this.held.get(id);
    if (!h || owner == null || h.owner !== owner) return null;
    const { signedIn, session } = this.signature();
    if (signedIn && h.session === session && this.ownerAlive(owner)) return h;
    this.drop(id);
    return null;
  }
  drop(id) {
    const h = this.held.get(id);
    if (!h) return false;
    clearTimeout(h.timer);
    return this.held.delete(id);
  }
  release(ws, agent, owner) { return this.holdOf(idOf(ws, agent), owner) ? this.drop(idOf(ws, agent)) : false; }
  releaseOwner(owner) { for (const [id, h] of [...this.held]) if (h.owner === owner) this.drop(id); }
  takeKey(ws, answer, { renew = false, owner = null, session } = {}) {
    if (!answer || typeof answer !== 'object' || typeof answer.key !== 'string' || !answer.agent || typeof answer.agent.id !== 'string') return answer;
    const { key, ...rest } = answer;
    const { id: agent, name } = answer.agent;
    if (session !== undefined && this.signature().session !== session) return { ...rest, held: false, runsHere: false };
    const renewed = renew && this.find(ws, agent) ? this.replaceKey(ws, agent, key) === 'saved' : null;
    const runsHere = renewed === true;
    if (!runsHere) this.hold(ws, agent, key, owner, name);
    return { ...rest, held: this.holdOf(idOf(ws, agent), owner) !== null, runsHere, ...(renewed === false ? { unsaved: true } : {}) };
  }
  find(ws, agent) { return this.data.runs.find((r) => r.ws === ws && r.agent === agent) || null; }
  findId(id) { return this.data.runs.find((r) => idOf(r.ws, r.agent) === id) || null; }
  encrypt(key) {
    if (!this.canKeep()) throw new RunError('no_keyring');
    const value = orThrow(() => this.secrets.encrypt(key), 'no_keyring');
    if (typeof value !== 'string' || !value.startsWith('enc:')) throw new RunError('no_keyring');
    return value;
  }
  current(use) {
    const b = this.backendFor(use);
    if (!b) return null;
    if (b.secret && plainHttp(b.backend && b.backend.url)) throw new RunError('plain_http');
    return { b, identity: identify(use, b, { resolve: this.resolve, env: this.env, home: this.home }) };
  }
  invalidate(id) {
    const run = this.findId(id);
    if (!run || !run.approved) return;
    try { this.update(id, { approved: null }); } catch (_) { run.approved = null; }
    this.log('info', `${run.agent}'s approval no longer matches Settings, Agents`);
  }
  async askOnce(question) {
    if (this.asking) throw new RunError('busy');
    this.asking = true;
    try {
      const answer = await this.ask(question);
      return question.buttons.some((b) => b.id === answer) ? answer : question.cancel;
    } finally { this.asking = false; }
  }
  // From main's copy of the workspace's directory, the server's answer behind the hold, or the setup. Never the window's.
  nameOf(ws, agent, h = null) {
    const fromDirectory = quiet(() => cleanName(this.memberName(ws, agent)), ''), run = this.find(ws, agent);
    return fromDirectory || (h && h.name) || (run && cleanName(run.name)) || '';
  }
  approvalQuestion(name, b, identity) {
    const t = this.t, use = identity.kind === 'claude' ? 'Claude Code' : identity.kind === 'codex' ? 'Codex' : b.name;
    const agent = cleanName(name) || t('native.agentRuns.thisAgent'), request = identity.address ? requestOf(b.backend) || identity.address : '';
    const address = identity.agent ? `${request}\n${t('native.agentRuns.gatewayAgent', { agent: identity.agent })}` : request;
    const detail = identity.address
      ? t('native.agentRuns.runServer', { name: agent, use, address })
      : t('native.agentRuns.runProgram', { name: agent, use, program: [identity.program, ...(identity.args || [])].join(' '), folder: identity.configDir || '' });
    return { kind: 'run', message: t('native.agentRuns.runTitle', { name: agent, use }), detail,
      buttons: [{ id: 'cancel', label: t('common.actions.cancel') }, { id: 'run', label: t('native.agentRuns.run') }], cancel: 'cancel' };
  }
  async start(ws, agent, { use = '', owner = null } = {}) {
    if (this.closed) throw new RunError('closed');
    if (!validIds(ws, agent)) throw new RunError('invalid');
    if (!this.signedIn()) throw new RunError('signed_out');
    if (!this.canKeep()) throw new RunError('no_keyring');
    const id = idOf(ws, agent), session = this.signature().session, existing = this.find(ws, agent), h0 = this.holdOf(id, owner);
    if (!h0 && !existing) throw new RunError('no_key');
    if (existing && existing.refused && !h0) throw new RunError('refused');
    const wanted = text(use) || (existing && existing.use) || '', now = this.current(wanted);
    if (!now) throw new RunError('unknown_backend');
    const label = this.nameOf(ws, agent, h0), approved = existing && existing.use === wanted && sameIdentity(existing.approved, now.identity);
    if (!approved && (await this.askOnce(this.approvalQuestion(label, now.b, now.identity))) !== 'run') throw new RunError('declined');
    return this.queue(id, async () => {
      if (this.closed) throw new RunError('closed');
      if (!this.signedIn() || this.signature().session !== session) throw new RunError('signed_out');
      const again = this.current(wanted);
      if (!again) throw new RunError('unknown_backend');
      if (!sameIdentity(again.identity, now.identity)) throw new RunError('changed');
      const h = this.holdOf(id, owner);
      if (h0 && h !== h0) throw new RunError('no_key');
      const run = this.find(ws, agent);
      if (!h && !run) throw new RunError('no_key');
      const key = h ? this.encrypt(h.key) : null, at = this.now();
      const next = { ...(run || { ws, agent, name: '', key: null, keyAt: at, refused: false }), ...(key ? { key, keyAt: at, refused: false } : {}), name: this.nameOf(ws, agent, h) || label,
        use: wanted, on: true, stoppedAt: null, approved: pickIdentity(now.identity) };
      const status = this.signature();
      this.persist(run ? this.data.runs.map((r) => (r === run ? next : r)) : [...this.data.runs, next], { server: status.server, session: status.session });
      if (h) this.drop(id);
      this.state(id).failures = 0;
      this.log('info', `${agent} runs on this computer with ${wanted}`);
      await this.cycle(id, { restart: true });
      return this.view(this.findId(id));
    });
  }
  async stop(ws, agent) {
    if (!validIds(ws, agent)) throw new RunError('invalid');
    const id = idOf(ws, agent);
    if (!this.find(ws, agent)) throw new RunError('not_found');
    return this.queue(id, async () => {
      const run = this.findId(id);
      if (!run) throw new RunError('not_found');
      this.update(id, { on: false, stoppedAt: this.now() });
      const s = this.state(id);
      this.clearTimer(s);
      if (!['refused', 'changed'].includes(s.phase)) s.phase = run.refused ? 'refused' : 'stopped';
      this.log('info', `${agent} stopped on this computer`);
      this.changed();
      await this.endProcess(id);
      return this.view(this.findId(id));
    });
  }
  async forget(ws, agent) {
    if (!validIds(ws, agent)) throw new RunError('invalid');
    const id = idOf(ws, agent);
    this.drop(id);
    return this.queue(id, async () => {
      if (!this.findId(id)) return false;
      this.persist(this.data.runs.filter((r) => idOf(r.ws, r.agent) !== id));
      const s = this.live.get(id);
      if (s) this.clearTimer(s);
      this.live.delete(id);
      this.log('info', `${agent} no longer runs on this computer`);
      this.changed();
      await this.endProcess(id);
      if (!this.findId(id)) this.removeFiles(id);
      return true;
    });
  }
  forgetWorkspace(ws) {
    for (const run of this.data.runs.filter((r) => r.ws === ws)) this.forget(run.ws, run.agent).catch(() => {});
    for (const id of [...this.held.keys()]) if (id.startsWith(`${ws} `)) this.drop(id);
  }
  // Only an authoritative member list counts (complete), and one with no active person in it says nothing.
  reconcile(ws, members, { complete = false } = {}) {
    if (complete !== true || !Array.isArray(members) || !members.some((m) => m && m.kind !== 'agent' && m.state === 'active')) return;
    const active = new Set(members.filter((m) => m && m.state === 'active').map((m) => m.id));
    for (const run of this.data.runs.filter((r) => r.ws === ws && !active.has(r.agent))) {
      this.log('info', `${run.agent} is no longer in the workspace`);
      this.forget(run.ws, run.agent).catch(() => {});
    }
  }
  replaceKey(ws, agent, key) {
    const id = idOf(ws, agent);
    if (!this.findId(id)) return false;
    let next;
    try {
      next = this.update(id, { key: this.encrypt(key), keyAt: this.now(), refused: false });
    } catch (_) {
      // The old key stopped at the server and the new one can't be kept: the runner stays stopped, as after a restart.
      this.state(id).phase = 'refused';
      quiet(() => this.update(id, { refused: true }));
      this.log('warn', `${agent}'s new key could not be kept on this computer`);
      this.queue(id, () => this.endProcess(id)).catch(() => {});
      this.changed();
      return 'unsaved';
    }
    if (next.on) { this.state(id).failures = 0; recycle(this, id, true); } else this.changed();
    return 'saved';
  }
  // Into a file the person picks: never to the window or the clipboard, which a window can read back through a paste.
  async exportConfig(ws, agent, { use = '', owner = null } = {}) {
    if (!validIds(ws, agent)) throw new RunError('invalid');
    if (!this.signedIn()) throw new RunError('signed_out');
    const id = idOf(ws, agent);
    const h0 = this.holdOf(id, owner);
    if (!h0) throw new RunError('no_key');
    const backend = this.exportFor(text(use));
    if (!backend) throw new RunError('unknown_backend');
    const t = this.t, label = this.nameOf(ws, agent, h0) || t('native.agentRuns.thisAgent');
    const answer = await this.askOnce({ kind: 'export', message: t('native.agentRuns.exportTitle', { name: label }), detail: t('native.agentRuns.exportBody', { name: label }),
      buttons: [{ id: 'cancel', label: t('common.actions.cancel') }, { id: 'save', label: t('native.agentRuns.save') }], cancel: 'cancel' });
    if (answer !== 'save') return { done: null };
    // The document navigated, its session ended, or the hold ran out or was replaced while a question was open.
    const still = () => { if (this.holdOf(id, owner) !== h0) throw new RunError('no_key'); };
    const out = () => `${JSON.stringify({ server: String(this.signature().server || '').replace(/\/+$/, ''), workspace: ws, key: h0.key, backend, context: { ...RUNNER_CONTEXT }, instructions: '' }, null, 2)}\n`;
    still();
    const file = await this.saveTo('agent.json');
    if (!file) return { done: null };
    still();
    orThrow(() => this.writeFile(file, out()), 'save_failed');
    return { done: 'saved' };
  }
  settingsChanged() {
    for (const run of [...this.data.runs]) {
      const id = idOf(run.ws, run.agent);
      if (!run.approved) continue;
      // Settings still have the agent, but what they name can't run (unresolved, plain_http): changed, not gone.
      let now = null, refusedNow = false;
      try { now = this.current(run.use); } catch (_) { refusedNow = true; }
      const s = this.live.get(id);
      if (now && sameIdentity(now.identity, run.approved)) {
        if (run.on && !run.refused && s && this.procs.has(id) && this.fingerprint(now.b, now.identity) !== s.fingerprint) recycle(this, id, true);
        continue;
      }
      this.invalidate(id);
      if (!run.on || run.refused) continue;
      const st = this.state(id);
      this.clearTimer(st);
      this.mark(st, 'changed', { gone: !now && !refusedNow });
      this.endProcess(id); // At once, so nothing the old runner still reports can say otherwise.
    }
  }
  resume() {
    for (const [id, s] of this.live) {
      const p = this.procs.get(id);
      if (!p || s.child !== p.child || p.stopping) continue;
      Object.assign(s, { stale: true, wake: (s.wake || 0) + 1 });
      quiet(() => p.child.post({ type: 'wake', seq: s.wake }));
    }
    this.changed();
  }
  // The state file of a setup, and the config file an earlier version kept next to it.
  files(id) { return ['.state.json', '.json'].map((ext) => `${path.join(this.dir, id.replace(' ', '-'))}${ext}`); }
  queue(id, fn) {
    const run = (this.ops.get(id) || Promise.resolve()).then(() => fn()), tail = run.then(() => {}, () => {});
    this.ops.set(id, tail);
    tail.then(() => { if (this.ops.get(id) === tail) this.ops.delete(id); });
    return run;
  }
  state(id) {
    let s = this.live.get(id);
    if (!s) {
      const run = this.findId(id);
      s = { phase: run && run.refused ? 'refused' : run && run.on ? 'starting' : 'stopped', child: null, failures: 0, timer: null, startedAt: null, connectedAt: null, passAt: null,
        answeredAt: null, channels: null, problems: [], unreachable: null, failure: null, error: null, retryAt: null, gone: false, stale: false, fingerprint: null, stderr: [] };
      this.live.set(id, s);
    }
    return s;
  }
  clearTimer(s) { clearTimeout(s.timer); Object.assign(s, { timer: null, retryAt: null }); }
  mark(s, phase, { gone = false } = {}) { Object.assign(s, { phase, gone }); this.changed(); }
  fingerprint(b, identity) { return crypto.createHash('sha256').update(JSON.stringify([b.backend, b.secret, identity])).digest('hex'); }
  async cycle(id, { restart }) { if (!restart && this.procs.has(id)) return; await this.endProcess(id); this.spawn(id); }
  spawn(id) {
    const run = this.findId(id);
    if (!run || !run.on || run.refused || this.closed || !this.signedIn() || this.procs.has(id)) return;
    const s = this.state(id);
    this.clearTimer(s);
    Object.assign(s, { error: null, gone: false });
    const fail = (code) => {
      Object.assign(s, { phase: 'error', error: { code } });
      this.log('warn', `${run.agent} can't start: ${code}`);
      this.changed();
    };
    let now;
    try { now = this.current(run.use); } catch (err) { return fail(err instanceof RunError ? err.code : 'unknown_backend'); }
    if (!now || !sameIdentity(now.identity, run.approved)) {
      this.log('warn', `${run.agent} answers with something that changed in Settings, Agents: it runs again once approved`);
      this.invalidate(id);
      return this.mark(s, 'changed', { gone: !now });
    }
    const key = quiet(() => this.secrets.decrypt(run.key), '');
    if (!AGENT_KEY.test(key)) return fail('key_unreadable');
    const identity = now.identity, backend = { ...now.b.backend };
    // Exactly the approved program, which the runner checks again before each turn (backends.js pinned()).
    if (identity.type === 'claude' || identity.type === 'codex') Object.assign(backend, { exe: identity.program, pin: true }, backend.configDir ? { configDir: identity.configDir } : {});
    if (identity.type === 'command') backend.command = [identity.program, ...(identity.args || [])];
    // The backend's secret goes only to the address that was approved.
    const secret = identity.address ? (addressOf(backend.url) === identity.address ? now.b.secret || '' : '') : now.b.secret || '';
    // The app's own server gets the key where the app's session goes already, also over plain http.
    const config = { server: this.data.server, workspace: run.ws, backend, context: { ...RUNNER_CONTEXT }, instructions: '', state: this.files(id)[0],
      ...(/^http:/i.test(String(this.data.server || '')) ? { allowHttp: true } : {}) };
    let child;
    try { child = this.fork(this.child, [], { env: runnerEnv(this.env), serviceName: `Rukoo agent ${run.name || run.agent}` }); } catch (_) { return fail('spawn'); }
    // key: the stored key it runs with, so a refusal of a key that New key replaced meanwhile isn't this setup's.
    const proc = { child, stopping: false, killTimer: null, done: null, key: run.key };
    proc.exited = new Promise((resolve) => (proc.done = resolve));
    this.procs.set(id, proc);
    Object.assign(s, { child, phase: 'starting', startedAt: this.now(), connectedAt: null, problems: [], unreachable: null, failure: null, stale: false, stderr: [], fingerprint: this.fingerprint(now.b, identity) });
    if (child.stderr) {
      child.stderr.setEncoding('utf8'); // Read, or the pipe fills and the runner stalls. The last lines stay in memory only: they can quote a server.
      child.stderr.on('data', (d) => (s.stderr = s.stderr.concat(String(d).split('\n').filter(Boolean)).slice(-20)));
    }
    child.onMessage((msg) => (msg && msg.type === 'pdf' ? this.pdf(id, child, msg) : this.report(id, child, msg)));
    child.onExit((code) => {
      clearTimeout(proc.killTimer);
      if (this.procs.get(id) === proc) this.procs.delete(id);
      proc.done();
      this.exited(id, child, code, proc);
    });
    child.post({ type: 'start', config, key, backendKey: secret });
    this.log('info', `${run.agent} starting`);
    this.changed();
  }
  pdf(id, child, msg) {
    const p = this.procs.get(id);
    if (!p || p.child !== child || p.stopping || !Number.isSafeInteger(msg.id)) return;
    const answer = (r) => {
      const o = r && typeof r === 'object' ? r : {};
      quiet(() => child.post({ type: 'pdf', id: msg.id,
        result: { text: typeof o.text === 'string' ? o.text : '', truncated: o.truncated === true, partial: o.partial === true, encrypted: o.encrypted === true, failed: typeof o.failed === 'string' ? o.failed : null } }));
    };
    const maxChars = Number.isSafeInteger(msg.maxChars) ? Math.min(PDF_TEXT_MAX, Math.max(0, msg.maxChars)) : 0;
    if (!this.readPdf || typeof msg.data !== 'string' || msg.data.length > PDF_DATA_MAX || !maxChars) return answer({ failed: 'error' });
    const bytes = Buffer.from(msg.data, 'base64');
    Promise.resolve()
      .then(() => this.readPdf(bytes, { maxChars }))
      .then((r) => answer(r && typeof r.text === 'string' ? { ...r, text: r.text.slice(0, maxChars) } : r), () => answer({ failed: 'error' }));
  }
  // A process that was asked to stop has nothing more to say: whoever stopped it says what the setup is now.
  report(id, child, msg) {
    const s = this.live.get(id);
    const p = this.procs.get(id);
    if (!s || s.child !== child || !p || p.child !== child || p.stopping || !msg || msg.type !== 'report' || !isObj(msg.event)) return;
    const e = msg.event, { type } = e, now = this.now(), coded = () => ({ code: codeOf(e.code), status: statusOf(e.status), at: now });
    if (type === 'connected') Object.assign(s, { phase: 'running', connectedAt: now, unreachable: null });
    else if (type === 'problems') s.problems = (Array.isArray(e.problems) ? e.problems : []).slice(0, 5).map((p) => ({ code: codeOf(p && p.code) }));
    else if (type === 'pass') {
      // Every wake and every 30 s: the window hears when what it shows changed, and the time at most once a minute.
      const channels = Number.isSafeInteger(e.channels) ? e.channels : null;
      const same = s.phase === 'running' && !s.unreachable && s.channels === channels && s.passAt && now - s.passAt < 60000;
      if (s.phase === 'starting') s.phase = 'running';
      Object.assign(s, { unreachable: null, channels });
      if (same) return;
      s.passAt = now;
    } else if (type === 'woke') {
      if (!s.stale || e.seq !== s.wake) return;
      s.stale = false;
    } else if (type === 'changed') s.changedSeen = true;
    else if (type === 'unreachable') s.unreachable = coded();
    else if (type === 'answered') Object.assign(s, { answeredAt: now, failure: null, problems: [] });
    else if (type === 'failed') s.failure = coded();
    else if (type === 'refused') s.refusedSeen = true;
    else if (type === 'error') s.error = { code: codeOf(e.code) };
    else return;
    this.changed();
  }
  exited(id, child, code, proc) {
    const s = this.live.get(id);
    if (!s || s.child !== child) return;
    s.child = null;
    const run = this.findId(id);
    if (!run) return void this.live.delete(id);
    const ranFor = s.startedAt ? this.now() - s.startedAt : 0, refused = code === 2 || s.refusedSeen;
    s.refusedSeen = false;
    if (refused && run.key === proc.key) {
      s.phase = 'refused';
      quiet(() => this.update(id, { refused: true, stoppedAt: this.now() }));
      this.log('warn', `${run.agent}'s key stopped working`);
      this.changed();
      // A removed agent's setup goes; one whose key was replaced elsewhere waits for New key here.
      const gone = (exists) => exists === false && this.findId(id)?.refused && this.forget(run.ws, run.agent).catch(() => {});
      Promise.resolve().then(() => this.agentExists(run.ws, run.agent)).then(gone, () => {});
      return;
    }
    const changedProgram = code === EXIT_CHANGED || s.changedSeen;
    s.changedSeen = false;
    if (changedProgram && !proc.stopping) {
      this.clearTimer(s);
      this.invalidate(id);
      this.log('warn', `${run.agent}'s program is no longer the one that was approved`);
      return this.mark(s, 'changed');
    }
    // Asked to stop: whoever asked says what it is now, and without a process it isn't starting or running.
    if (proc.stopping || !run.on || this.closed) {
      if (!run.on && !['refused', 'changed'].includes(s.phase)) s.phase = 'stopped';
      else if (['starting', 'running'].includes(s.phase)) s.phase = 'stopped';
      s.stale = false;
      return this.changed();
    }
    if (ranFor >= this.steady) s.failures = 0;
    const wait = this.delays[Math.min(s.failures, this.delays.length - 1)];
    Object.assign(s, { failures: s.failures + 1, phase: 'waiting', error: s.error || { code: 'crashed' }, retryAt: this.now() + wait });
    this.log('warn', `${run.agent} ended with code ${Number.isSafeInteger(code) ? code : '?'}; starting again in ${Math.round(wait / 1000)} s`);
    const timer = setTimeout(() => {
      if (s.timer !== timer) return;
      s.timer = null;
      recycle(this, id, false);
    }, wait);
    s.timer = timer;
    if (timer.unref) timer.unref();
    this.changed();
  }
  endProcess(id) {
    const p = this.procs.get(id);
    if (!p) return Promise.resolve();
    if (!p.stopping) {
      p.stopping = true;
      quiet(() => p.child.post({ type: 'stop' }));
      const kill = () => quiet(() => p.child.kill());
      p.killTimer = setTimeout(() => {
        this.log('warn', `${id.split(' ')[1]} did not stop in time; its process was ended`);
        kill();
        p.killTimer = setTimeout(kill, 1000);
        if (p.killTimer.unref) p.killTimer.unref();
      }, this.stopWait);
      if (p.killTimer.unref) p.killTimer.unref();
    }
    return p.exited;
  }
  removeFiles(id = null) {
    try {
      if (id) for (const f of this.files(id)) fs.rmSync(f, { force: true });
      else { fs.rmSync(this.file, { force: true }); fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
    } catch (err) { this.log('warn', `could not delete an agent setup: ${errCode(err)}`); }
  }
  close() {
    if (this.closing) return this.closing;
    this.closed = true;
    if (this.account && typeof this.account.removeListener === 'function') this.account.removeListener('status', this.onStatus);
    for (const s of this.live.values()) this.clearTimer(s);
    for (const h of this.held.values()) clearTimeout(h.timer);
    this.held.clear();
    this.closing = Promise.all([...this.procs.keys()].map((id) => this.endProcess(id))).then(() => {});
    return this.closing;
  }
  busy() { return this.procs.size > 0; }
  view(run) {
    if (!run) return null;
    const s = this.state(idOf(run.ws, run.agent));
    return { ws: run.ws, agent: run.agent, name: run.name, use: run.use, on: run.on, phase: s.phase, gone: s.gone, stale: s.stale, keyAt: run.keyAt, stoppedAt: run.stoppedAt,
      startedAt: s.startedAt, connectedAt: s.connectedAt, passAt: s.passAt, answeredAt: s.answeredAt, channels: s.channels, problem: s.problems[0] || null,
      unreachable: s.unreachable, failure: s.failure, error: s.error, retryAt: s.retryAt };
  }
  snapshot() { return { available: this.signedIn() && Boolean(this.canKeep()), runs: this.data.runs.map((r) => this.view(r)) }; }
  changed() { if (!this.closed) this.emit('changed', this.snapshot()); }
}
// The IPC methods, and the chat* methods they wrap so main keeps the keys. windowApi's take the calling window document first (main.js documentOf).
// Nothing answers a key, and main names the agent itself.
function runsApi(get, chat) {
  const id = (v, re) => { if (typeof v !== 'string' || !re.test(v)) throw new RunError('invalid'); return v; };
  const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const owner = (doc) => (typeof doc === 'string' && doc ? doc : null);
  const session = () => get().signature().session;
  // The session signed in when the call came is what its answer must still find (takeKey).
  const take = async (ws, call, opts) => { const at = session(); return get().takeKey(ws, await call(), { ...opts, session: at }); };
  const api = {
    chatRemoveAgent: async (ws, agent) => {
      const done = await chat.chatRemoveAgent(ws, agent);
      if (WS_ID.test(String(ws)) && MEMBER_ID.test(String(agent))) await get().forget(ws, agent).catch(() => {});
      return done;
    },
    agentRuns: () => get().snapshot(),
    agentRunStop: (ws, agent) => get().stop(id(ws, WS_ID), id(agent, MEMBER_ID)),
    agentRunForget: (ws, agent) => get().forget(id(ws, WS_ID), id(agent, MEMBER_ID))
  };
  const windowApi = {
    chatCreateAgent: async (doc, ws, input) => take(ws, () => chat.chatCreateAgent(ws, input), { owner: owner(doc) }),
    chatNewAgentKey: async (doc, ws, agent) => take(ws, () => chat.chatNewAgentKey(ws, agent), { renew: true, owner: owner(doc) }),
    agentRunStart: (doc, ws, agent, opts) => get().start(id(ws, WS_ID), id(agent, MEMBER_ID), { use: text(plain(opts).use).slice(0, 40), owner: owner(doc) }),
    agentRunExport: (doc, ws, agent, opts) => get().exportConfig(id(ws, WS_ID), id(agent, MEMBER_ID), { use: text(plain(opts).use).slice(0, 40), owner: owner(doc) }),
    agentRunRelease: (doc, ws, agent) => get().release(id(ws, WS_ID), id(agent, MEMBER_ID), owner(doc))
  };
  return { api, windowApi };
}
module.exports = { AgentRuns, RunError, runBackend, exportBackend, identify, resolveProgram, canonicalProgram, ownNetwork, plainHttp, writePrivate, runsApi, runnerEnv, forkRunner, customKeyEnv, DELAYS, STEADY, HELD_FOR, STOP_WAIT, RUNNER_CONTEXT, CHILD };
