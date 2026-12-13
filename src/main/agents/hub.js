'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { AgentConfig, AgentError, AGENT_IDS, EFFORTS, writeJsonAtomic, tailscaleAddress, isCustomId } = require('./config');
const { McpServer, INSTRUCTIONS: MCP_INSTRUCTIONS, json: mcpJson } = require('./mcp');
const { decodeId } = require('../engine');
const tools = require('./tools');
const context = require('./context');
const skills = require('./skills');
const ownskills = require('./ownskills');
const { ChatFiles, shown: shownFile, MAX_FILES, MAX_EMAILS } = require('./chatfiles');
const { PdfReader } = require('../pdfread');
const { PhoneHost } = require('./phonehost');
const { MediaLinks } = require('./media');
const { isMeetingId } = require('../voice/protocol');
const { PERMISSIONS, permissionLevel, strictest } = require('./permission');
// Agents whose tool calls are bound to their chat (resolveCall()); agent/panel.js has the same list.
const BOUND_AGENTS = new Set(['claude', 'codex']);
const MAX_CONVERSATIONS = 150, MAX_EXTERNAL = 20, EXTERNAL_REUSE_MS = 4 * 60 * 60 * 1000;
const MAX_ITEMS = 400, MAX_TEXT = 40000, MAX_CONTINUED = 20, MAX_NEWER = 3, MAX_QUEUE = 20, MAX_REFERENCES = 50;
const UNREAD = ['reply', 'error']; const MESSAGE_TYPES = new Set(['user', 'assistant', 'approval']);
// SAVE_RUNNING_MS: saving every 400 ms while a turn streams would stall the main thread.
const SAVE_MS = 400, SAVE_RUNNING_MS = 2000, TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000, DELTA_MS = 50; const STOP_GRACE_MS = 12000;
const STATES = new Set(['ready', 'offline', 'unconfigured', 'disabled', 'missing', 'unauthorized', 'unknown']);
const MODELS_TTL_MS = 10 * 60 * 1000, MODELS_RETRY_MS = 30 * 1000, MAX_MODELS = 300, OWN_SKILLS_TTL_MS = 60 * 1000, OWN_SKILLS_RETRY_MS = 10 * 1000;
const NO_MENTIONS = new Set(['approved', 'declined', 'skill']); // Texts Rukoo wrote (an approval) or that are a whole skill: no $name in them counts.
const ADAPTERS = { clark: ['./hermes', 'HermesAdapter'], claude: ['./claude', 'ClaudeAdapter'], codex: ['./codex', 'CodexAdapter'], openclaw: ['./openclaw', 'OpenClawAdapter'] };
const CUSTOM_ADAPTERS = { runs: ['./hermes', 'HermesAdapter'], openai: ['./openai', 'OpenAiAdapter'] };
const DENY_IDS = new Set(['deny', 'decline', 'cancel']);
// English fallbacks for error notices; the renderer localizes by code.
const ERROR_TEXT = { offline: 'Could not reach the agent.', unauthorized: 'The agent rejected the key or token.',
  'not-configured': 'The agent is not set up yet.', 'not-installed': 'The agent program was not found.', disabled: 'The agent is turned off.',
  'spawn-failed': 'The agent program stopped unexpectedly.', busy: 'The agent is still working on the previous message.', window: "Rukoo's window is closed.",
  timeout: 'The agent did not respond in time.', protocol: 'The agent sent something Rukoo did not understand.',
  'rate-limited': 'The agent is rate limited. Try again in a moment.', stopped: 'Stopped.', unknown: 'Something went wrong.' };
const rand = (n = 6) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, '').slice(0, n).toLowerCase().padEnd(n, '0');
const newConversationId = () => `c_${Date.now().toString(36)}_${rand(6)}`;
const newItemId = () => `i_${rand(10)}`; const newQueueId = () => `q_${rand(10)}`;
const clip = (v, max) => String(v == null ? '' : v).slice(0, max); const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const errorNotice = (e) => ({ type: 'notice', text: ERROR_TEXT[e.code], detail: e.detail, tone: 'error', code: e.code, undo: null });
const agentFiles = (files) => files.filter((f) => !f.missing)
  .map(({ id, name, type, kind, size, path: file, inline }) => ({ id, name, type, kind, size, path: file, inline: Boolean(inline) }));
// Only an error's message reaches the renderer, so it names the missing files or emails as JSON (ids can hold spaces).
function missingError(code, ids, detail) { const err = new AgentError(code, detail); err.message = `${code}: ${JSON.stringify(ids)}`; err.ids = ids; return err; }
const normId = (v) => String(v || '').trim().replace(/^<|>$/g, '').toLowerCase();
function latest(chats, hit) { let best = null; for (const c of chats) if (hit(c) && (!best || c.updatedAt > best.updatedAt)) best = c; return best; }
function meetingRef(m) {
  if (!isObj(m) || !isMeetingId(m.id)) return null;
  return { id: m.id, title: clip(typeof m.title === 'string' ? m.title : '', 300), eventId: typeof m.eventId === 'string' && m.eventId ? clip(m.eventId, 4000) : null,
    readSeq: Number.isInteger(m.readSeq) && m.readSeq >= 0 ? m.readSeq : 0, ...(m.deleted === true ? { deleted: true } : {}) };
}
function toError(err) {
  if (!err) return { code: 'unknown', detail: '' }; if (typeof err !== 'object') return { code: 'unknown', detail: clip(err, 500) };
  const known = typeof err.code === 'string' && Object.prototype.hasOwnProperty.call(ERROR_TEXT, err.code); const code = known ? err.code : 'unknown';
  const message = typeof err.message === 'string' && err.message !== err.code ? err.message : '';
  const raw = !known && typeof err.code === 'string' ? err.code : ''; // Node system errors (ECONNREFUSED and friends) keep their code in the detail.
  return { code, detail: clip(err.detail || [raw, message].filter(Boolean).join(': '), 500) };
}
function withTimeout(promise, ms, code = 'timeout') {
  let timer;
  return Promise.race([Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new AgentError(code, `no answer after ${ms} ms`)), ms); })]);
}
function adapterClass(mod, name) {
  if (typeof mod === 'function') return mod; if (mod && typeof mod[name] === 'function') return mod[name];
  const any = mod && Object.values(mod).find((v) => typeof v === 'function' && /Adapter$/.test(v.name || ''));
  if (any) return any; throw new Error(`${name} not exported`);
}
function emptyView() { return { openMessageId: null, checkedIds: [], scope: 'all', view: 'inbox', folder: null, composer: null }; }
const REMOTE_NOTES = new Set(['noTailscale', 'listenFailed', 'listenFailedHost', 'remotePortInUse']);
function noteText(note) {
  if (!note) return '';
  switch (note.code) {
    case 'mcpFailed': return `MCP server did not start: ${note.error}`;
    case 'localPortInUse': return `Port ${note.want} is in use; Rukoo uses ${note.used} for local agents.`;
    case 'noTailscale': return 'No Tailscale address found on this PC.';
    case 'listenFailed': return `Could not listen on ${note.host}:${note.port}: ${note.error}`;
    case 'listenFailedHost': return `Could not listen on ${note.host}: ${note.error}`;
    case 'remotePortInUse': return `Port ${note.want} is in use on ${note.host}; Rukoo uses ${note.used}.`;
    default: return String(note.code || '');
  }
}
function closeThinking(hub, c, turn, now) {
  if (turn.thinking && turn.thinking.status === 'running') { Object.assign(turn.thinking, { status: 'done', endedAt: now }); hub.updateItem(c, turn.thinking); }
  turn.thinking = null;
}
function closeText(hub, c, turn) {
  if (turn.assistant && turn.assistant.status === 'streaming') { turn.assistant.status = 'done'; hub.updateItem(c, turn.assistant); }
  turn.assistant = null;
}
class AgentHub extends EventEmitter {
  // listen: false skips the MCP listeners (unit tests that call tools directly).
  constructor({ engine, dataDir, secrets, deps = {}, adapters = null, listen = true } = {}) {
    super(); Object.assign(this, { engine, dataDir, deps, listen });
    this.cfg = new AgentConfig({ file: path.join(dataDir, 'agents.json'), secrets, interfaces: deps.interfaces });
    this.file = path.join(dataDir, 'conversations.json'); this.workspace = deps.workspace || path.join(path.dirname(dataDir), 'agent-workspace');
    this.pdf = new PdfReader(deps.pdf); this.files = new ChatFiles(path.join(this.workspace, 'files'), this.pdf);
    const skillDirs = deps.skills || {};
    this.skills = new skills.Skills({
      bundled: skillDirs.bundled !== undefined ? skillDirs.bundled : path.join(__dirname, '..', '..', '..', 'skills'),
      user: skillDirs.user !== undefined ? skillDirs.user : path.join(path.dirname(dataDir), 'skills'),
      log: deps.skillLog || ((line) => console.warn(`[agent:skills] ${line}`))
    });
    Object.assign(this, { injectedAdapters: adapters, adapters: new Map(), adapterErrors: new Map(), conversations: new Map(), turns: new Map(), sending: new Map() });
    // lastOutcome: how each chat's last turn ended; only after 'done' does its queue move on.
    Object.assign(this, { approvals: new Map(), followUps: new Map(), lastOutcome: new Map(), tokens: [], convTokens: new Map(), remoteHash: null, openclawHash: null });
    Object.assign(this, { openclawRemoteHash: null, threads: new Map(), uiPending: new Map(), mailSettling: new Map(), mailRunning: new Map(), tempDirs: new Set() });
    Object.assign(this, { viewState: emptyView(), watching: null, modelLists: new Map(), skillLists: new Map(), statuses: {}, statusRound: new Map(AGENT_IDS.map((id) => [id, 0])) });
    Object.assign(this, { customHashes: new Map(), deltas: new Map(), deltaTimer: null, saveTimer: null, mcp: null, remoteTimer: null, remoteStarting: false });
    Object.assign(this, { remoteQueue: Promise.resolve(), phoneHost: null });
    const ttl = Number(process.env.SEM_MEDIA_LINK_TTL_MS);
    this.mediaLinks = new MediaLinks({
      voice: () => this.deps.voice || null, canRead: () => !this.meetingsOff(), agentAllowed: (agent, remote) => this.agentAllowed(agent, remote),
      tokenLive: (agent, remote, bind) => this.tokenLive(agent, remote, bind), endpoint: (remote) => this.mediaEndpoint(remote),
      ...(process.env.SEM_HIDDEN && Number.isSafeInteger(ttl) && ttl > 0 ? { ttlMs: ttl } : {}), log: (...a) => this.log('media', ...a)
    });
    this.started = false; this.disposed = false;
  }
  // The synchronous part runs before the first await, so renderer calls during the MCP start see the stored chats.
  async start() {
    if (this.started) return;
    this.started = true; this.cfg.load();
    this.phoneHost = new PhoneHost(this, this.deps.phone); this.load();
    this.meetingListener = (payload) => this.updateMeetingRefs(payload);
    this.deps.voice?.on?.('meeting', this.meetingListener); this.updateMeetingRefs();
    this.refreshRemoteHash(); this.sweepTemp(); this.registerAdapters();
    try { if (this.listen) await this.startMcp(); } catch (err) {
      this.cfg.runtime.note = { code: 'mcpFailed', error: err.message }; this.log('hub', noteText(this.cfg.runtime.note));
    }
    this.refreshStatus().catch(() => {});
  }
  // The long form: os.tmpdir() can be an 8.3 path, and Claude's --add-dir must match local_path or every attachment prompts.
  tempBase() {
    if (this.tempBaseDir) return this.tempBaseDir;
    const base = this.deps.tempDir || path.join(os.tmpdir(), 'rukoo-agent'); let dir = base;
    try { fs.mkdirSync(base, { recursive: true }); dir = fs.realpathSync.native(base); } catch (_) {}
    this.tempBaseDir = dir; return dir;
  }
  // Copies a crash left behind. Only old folders go, so a second instance (dev, tests) keeps the files it is using.
  sweepTemp() {
    const base = this.tempBase(); let names;
    try { names = fs.readdirSync(base); } catch (_) { return; }
    const cutoff = Date.now() - TEMP_MAX_AGE_MS;
    for (const name of names) {
      const dir = path.join(base, name);
      try { if (fs.statSync(dir).mtimeMs < cutoff) fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  }
  registerAdapters() { for (const id of this.cfg.agentIds()) this.registerAdapter(id); }
  syncCustomAdapters() {
    const ids = new Set(this.cfg.agentIds());
    for (const id of ids) if (!this.adapters.has(id) && !this.adapterErrors.has(id)) this.registerAdapter(id);
    for (const id of [...this.adapters.keys(), ...this.adapterErrors.keys()]) {
      if (ids.has(id) || !isCustomId(id)) continue;
      const a = this.adapters.get(id);
      this.adapters.delete(id); this.adapterErrors.delete(id);
      this.statusRound.delete(id);
      const { [id]: _gone, ...rest } = this.statuses || {}; this.statuses = rest;
      if (a && typeof a.dispose === 'function') Promise.resolve().then(() => a.dispose()).catch(() => {});
    }
  }
  registerAdapter(id) {
    if (!this.statusRound.has(id)) this.statusRound.set(id, 0);
    const custom = isCustomId(id) ? this.cfg.custom(id) : null;
    const opts = { id, ...(custom ? { custom: true } : {}), config: () => this.cfg.get(id), hub: this, log: (...args) => this.log(id, ...args),
      paths: { workspace: this.workspace, attachments: this.tempBase() } };
    try {
      let adapter;
      if (this.injectedAdapters) {
        const given = this.injectedAdapters[id] || (custom && this.injectedAdapters[`custom:${custom.protocol}`]);
        if (!given) return; adapter = typeof given.runTurn === 'function' ? given : given(opts);
      } else if (process.env.SEM_AGENT_FAKE === '1') { const { FakeAdapter } = require('./fake'); adapter = new FakeAdapter(opts); } else {
        // Each adapter loads on its own, so one broken or missing module only takes out that agent.
        const [file, name] = custom ? CUSTOM_ADAPTERS[custom.protocol] : ADAPTERS[id];
        const Cls = adapterClass(require(file), name); adapter = new Cls(opts);
      }
      this.adapters.set(id, adapter);
    } catch (err) { this.adapterErrors.set(id, clip(err && err.message, 300)); this.log(id, 'adapter not loaded:', err && err.message); }
  }
  log(scope, ...args) { if (process.env.SEM_AGENT_LOG || process.env.SEM_TRACE) console.log(`[agent:${scope}]`, ...args); }
  async startMcp() {
    this.mcp = new McpServer({ hub: this, version: this.deps.appVersion || '0.0.0', log: (...a) => this.log('mcp', ...a) });
    const want = this.cfg.data.mcp.port; let note = null;
    try { await this.mcp.listen({ host: '127.0.0.1', port: want, remote: false }); } catch (err) {
      if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
      await this.mcp.listen({ host: '127.0.0.1', port: 0, remote: false });
      note = { code: 'localPortInUse', want, used: this.mcp.ports().local };
    }
    this.cfg.runtime.localPort = this.mcp.ports().local; this.localNote = note;
    this.cfg.runtime.note = note; await this.startRemote();
    clearInterval(this.remoteTimer); // Tailscale often comes up after Rukoo (login items); keep trying while the user wants remote access.
    this.remoteTimer = setInterval(() => {
      if (this.disposed || !this.mcp || !this.wantsRemote() || this.mcp.ports().remote || this.remoteStarting) return;
      this.remoteStarting = true;
      this.startRemote().then(() => this.mcp && this.mcp.ports().remote && this.refreshStatus({ force: true })).catch(() => {})
        .finally(() => { this.remoteStarting = false; });
    }, 60000);
    if (this.remoteTimer.unref) this.remoteTimer.unref();
  }
  // One start at a time, so a start still waiting for its listener cannot add it after a later start closed it.
  startRemote() { const run = this.remoteQueue.then(() => this.openRemote()); this.remoteQueue = run.catch(() => {}); return run; }
  // The Tailscale listener offers the mailbox to the tailnet, so each use of it is an explicit opt-in.
  wantsRemote() {
    const { mcp, openclaw, phone, custom } = this.cfg.data;
    const customRemote = (custom || []).some((c) => c.remote && c.enabled !== false);
    return Boolean(mcp.remote || (openclaw.remote && openclaw.enabled !== false) || (phone && phone.enabled) || customRemote);
  }
  async openRemote() {
    const mcp = this.mcp; if (!mcp || mcp.closed) return;
    await mcp.closeRemote(); this.cfg.runtime.remotePort = null;
    if (REMOTE_NOTES.has(this.cfg.runtime.note && this.cfg.runtime.note.code)) this.cfg.runtime.note = this.localNote || null;
    const { remoteHost, port } = this.cfg.data.mcp; if (!this.wantsRemote()) return;
    const detected = tailscaleAddress(this.cfg.interfaces); const literal = /^\d+\.\d+\.\d+\.\d+$/.test(remoteHost);
    const host = literal ? remoteHost : detected || remoteHost;
    if (!host) { this.cfg.runtime.note = { code: 'noTailscale' }; return; }
    const names = remoteHost && remoteHost !== host ? [remoteHost] : [];
    try { await mcp.listen({ host, port, remote: true, hosts: names }); } catch (err) {
      if (mcp.closed) return; // dispose() or a port change closed this server meanwhile; the note belongs to the server that replaced it.
      if (err.code !== 'EADDRINUSE') { this.cfg.runtime.note = { code: 'listenFailed', host, port, error: err.code || err.message }; return; }
      try { await mcp.listen({ host, port: mcp.ports().local || 0, remote: true, hosts: names }); } catch (err2) {
        if (!mcp.closed) this.cfg.runtime.note = { code: 'listenFailedHost', host, error: err2.code || err2.message };
        return;
      }
    }
    this.cfg.runtime.remotePort = mcp.ports().remote;
    if (this.cfg.runtime.remotePort !== port) this.cfg.runtime.note = { code: 'remotePortInUse', want: port, host, used: this.cfg.runtime.remotePort };
  }
  async dispose() {
    if (this.disposed) return; this.disposed = true;
    if (this.meetingListener) this.deps.voice?.off?.('meeting', this.meetingListener);
    clearInterval(this.remoteTimer); this.pdf.dispose(); this.files.dispose();
    if (this.phoneHost) this.phoneHost.dispose();
    for (const turn of [...this.turns.values()]) {
      // runTurn() would give these back only after the flush below.
      const c = this.conversations.get(turn.cid); if (c && !turn.reached) this.giveBack(c, turn);
      turn.controller.abort(); this.finishTurn(turn, { status: 'stopped' });
    }
    for (const [id, p] of this.uiPending) { clearTimeout(p.timer); p.reject(new AgentError('window', 'Rukoo is closing')); this.uiPending.delete(id); }
    for (const [cid, queue] of this.followUps) { const c = this.conversations.get(cid); if (c) for (const message of queue) this.keepApproval(c, message); }
    this.followUps.clear();
    for (const [cid, running] of this.mailRunning) {
      const c = this.conversations.get(cid); if (!c) continue;
      for (const { label, kind } of running) c.notes.push(kind === 'calendar'
          ? `Rukoo closed while ${context.unsafeInline(label || 'an event', 'calendar')} was still being added, so its outcome is not known. Check the calendar with list_events before you ask again.`
          : `Rukoo closed while ${context.unsafeInline(label || 'a mail action', 'mail action')} was still running, so its outcome is not known. Check the mail before you act on it again.`);
    }
    clearTimeout(this.deltaTimer); this.deltas.clear();
    this.flush(); // Synchronous, so a quit that does not wait for this promise still keeps the transcript.
    for (const dir of this.tempDirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
    const closing = [...this.adapters.values()].map((a) => Promise.resolve().then(() => a.dispose && a.dispose()));
    if (this.mcp) closing.push(this.mcp.close());
    closing.push(...this.sending.values()); await Promise.allSettled(closing);
  }
  load() {
    let raw, broken = false;
    // A file Rukoo can't read in full is kept aside instead of being overwritten: moved when none of it loads, else copied.
    const keepAside = (move) => { broken = true; try { (move ? fs.renameSync : fs.copyFileSync)(this.file, `${this.file}.bad-${Date.now()}`); } catch (_) {} };
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') keepAside(true); }
    // Valid JSON is not yet a store: {"conversations": null} would load as no chats at all.
    if (raw !== undefined && !(isObj(raw) && Array.isArray(raw.conversations))) keepAside(true);
    const list = !broken && raw ? raw.conversations : [];
    for (const c of list) {
      if (!isObj(c) || typeof c.id !== 'string' || !(this.cfg.hasAgent(c.agent) || isCustomId(c.agent)) || !Array.isArray(c.items)) {
        if (!broken) keepAside(false);
        continue;
      }
      c.status = 'idle'; c.provider = isObj(c.provider) ? c.provider : {};
      c.notes = Array.isArray(c.notes) ? c.notes.filter((n) => typeof n === 'string') : [];
      if (typeof c.delivered !== 'boolean') c.delivered = c.items.some((i) => i.type === 'assistant');
      c.needsRecap = c.needsRecap === true; c.unread = UNREAD.includes(c.unread) ? c.unread : false;
      c.continued = Array.isArray(c.continued) ? c.continued.filter((e) => isObj(e) && typeof e.id === 'string' && e.id).map((e) => ({ ...e, pending: e.pending === true })) : [];
      c.model = typeof c.model === 'string' && c.model ? c.model : null; c.effort = EFFORTS.includes(c.effort) ? c.effort : null;
      c.permission = permissionLevel(c.permission); c.toldPermission = permissionLevel(c.toldPermission);
      c.files = Array.isArray(c.files) ? c.files.filter((f) => isObj(f) && typeof f.id === 'string' && typeof f.file === 'string') : [];
      c.meeting = meetingRef(c.meeting);
      if (typeof c.request !== 'string' || !c.request) {
        const first = c.items.find((i) => i.type === 'user');
        if (first) c.request = clip(userLine(first), 140); else delete c.request;
      }
      c.queue = cleanQueue(c.queue);
      for (const item of c.items) { // A turn cannot survive a restart: close whatever was still open.
        if (item.type === 'assistant' && item.status === 'streaming') item.status = 'stopped';
        if ((item.type === 'thinking' || item.type === 'tool') && item.status === 'running') Object.assign(item, { status: 'done', endedAt: item.endedAt || c.updatedAt });
        if (item.type === 'approval' && item.status === 'pending' && item.kind === 'runtime') item.status = 'expired';
        if (item.type === 'notice' && item.undo) item.undo = null; // The engine keeps what Undo needs in memory only.
      }
      this.conversations.set(c.id, c);
      if (c.provider.threadId) this.threads.set(String(c.provider.threadId), c.id);
    }
    // Not while a bad file is kept aside: its chats, and their files, may come back.
    if (!broken && !this.keptAside()) this.files.prune([...this.conversations.values()].map((c) => [c.id, [...c.files, ...c.queue.flatMap((e) => e.files)]]));
  }
  keptAside() {
    const prefix = `${path.basename(this.file)}.bad-`;
    try { return fs.readdirSync(path.dirname(this.file)).some((name) => name.startsWith(prefix)); } catch (_) { return true; }
  }
  scheduleSave() {
    if (this.saveTimer || this.disposed) return; // After dispose() flushed, nothing more is written: the app is quitting.
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.save(); }, this.turns.size ? SAVE_RUNNING_MS : SAVE_MS);
  }
  save() {
    try {
      const conversations = [...this.conversations.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      writeJsonAtomic(this.file, { version: 1, conversations });
    } catch (err) { this.log('hub', 'saving conversations failed:', err.message); }
  }
  flush() { clearTimeout(this.saveTimer); this.saveTimer = null; this.save(); }
  emitEvent(payload) { if (payload.kind !== 'delta') this.flushDeltas(); this.emit('event', payload); }
  queueDelta(cid, itemId, text) {
    const key = `${cid}\n${itemId}`; const d = this.deltas.get(key);
    if (d) d.text += text; else this.deltas.set(key, { conversationId: cid, itemId, text });
    if (!this.deltaTimer) this.deltaTimer = setTimeout(() => this.flushDeltas(), DELTA_MS);
  }
  flushDeltas() {
    clearTimeout(this.deltaTimer); this.deltaTimer = null;
    if (!this.deltas.size) return;
    const list = [...this.deltas.values()]; this.deltas.clear();
    for (const d of list) this.emit('event', { kind: 'delta', conversationId: d.conversationId, itemId: d.itemId, field: 'text', text: d.text });
  }
  emitConversation(c) { this.emitEvent({ kind: 'conversation', conversation: c }); }
  updateMeetingRefs(payload = null) {
    const voice = this.deps.voice; if (!voice) return;
    const id = payload?.id || payload?.meeting?.id; let changed = false;
    for (const c of this.conversations.values()) {
      if (!c.meeting || (id && c.meeting.id !== id)) continue;
      const m = voice.meeting?.(c.meeting.id);
      const title = m?.meeting.title || c.meeting.title;
      const deleted = voice.isDeleted?.(c.meeting.id) === true || m?.meeting.removed === true || (payload?.kind === 'removed' && id === c.meeting.id);
      if (c.meeting.title === title && (c.meeting.deleted === true) === deleted) continue;
      c.meeting = { ...c.meeting, title };
      if (deleted) c.meeting.deleted = true; else delete c.meeting.deleted;
      this.emitEvent({ kind: 'conversation', conversation: { id: c.id, meeting: c.meeting } }); changed = true;
    }
    if (changed) this.scheduleSave();
  }
  touch(c) { c.updatedAt = Date.now(); this.scheduleSave(); }
  addItem(c, fields) {
    const item = { id: newItemId(), at: Date.now(), ...fields };
    for (const k of ['text', 'detail', 'summary']) if (typeof item[k] === 'string') item[k] = clip(item[k], MAX_TEXT);
    c.items.push(item); const removed = this.trimItems(c, item);
    this.touch(c); this.emitEvent({ kind: 'item', conversationId: c.id, item });
    if (removed.length) this.emitEvent({ kind: 'trim', conversationId: c.id, itemIds: removed });
    return item;
  }
  trimItems(c, keep) {
    const removed = [];
    while (c.items.length > MAX_ITEMS) {
      let i = c.items.findIndex((x) => x !== keep && !(x.type === 'approval' && x.status === 'pending'));
      if (i < 0) { i = 0; const w = this.approvals.get(c.items[0].id); this.approvals.delete(c.items[0].id); if (w) w.resolve('cancel'); }
      removed.push(c.items.splice(i, 1)[0].id);
    }
    return removed;
  }
  updateItem(c, item) { this.touch(c); this.emitEvent({ kind: 'item', conversationId: c.id, item }); return item; }
  setStatus(c, status, error = null) {
    c.status = status; this.touch(c);
    this.emitEvent({ kind: 'status', conversationId: c.id, status, ...(error ? { error } : {}) });
  }
  mustGet(id) { const c = this.conversations.get(id); if (!c) throw new AgentError('invalid', 'unknown conversation'); return c; }
  agentName(agent) { return this.cfg.displayName(agent); }
  list() {
    const line = (v) => clip(String(v || '').replace(/\s+/g, ' ').trim(), 140);
    return [...this.conversations.values()].map((c) => ({ c, lastAt: lastMessageAt(c) })).sort((a, b) => b.lastAt - a.lastAt).map(({ c, lastAt }) => {
      const last = [...c.items].reverse().find((i) => (i.type === 'assistant' && !i.interim) || i.type === 'user');
      const request = c.request || userLine(c.items.find((i) => i.type === 'user'));
      const answer = [...c.items].reverse().find((i) => i.type === 'assistant' && !i.interim);
      const turn = c.status === 'running' ? this.turns.get(c.id) : null;
      return { id: c.id, agent: c.agent, title: c.title, message: c.message,
        meeting: c.meeting ? { id: c.meeting.id, title: c.meeting.title, ...(c.meeting.deleted ? { deleted: true } : {}) } : null,
        origin: c.origin, updatedAt: c.updatedAt, lastAt, status: c.status, unread: c.unread || null,
        waiting: c.items.some((i) => i.type === 'approval' && i.status === 'pending'), preview: line(userLine(last)), request: line(request),
        emailKey: c.message ? `${c.message.accountId || tools.accountOfId(c.message.id) || ''}|${normId(c.message.messageId) || c.message.id}` : null,
        answer: answer ? line(answer.text) : '', runningSince: turn && Number(turn.startedAt) ? Number(turn.startedAt) : null };
    });
  }
  watch(id) { const c = id ? this.conversations.get(id) : null; this.watching = c ? c.id : null; if (c && c.unread) this.markUnread(c, false); return true; }
  markUnread(c, unread) {
    if (c.unread === unread) return;
    c.unread = unread; this.scheduleSave();
    this.emitEvent({ kind: 'conversation', conversation: { id: c.id, unread } });
  }
  get(id) { this.flushDeltas(); return this.conversations.get(id) || null; }
  findFor(ref = {}) {
    const want = normId(ref.messageId); const id = ref.id ? String(ref.id) : '';
    const account = ref.accountId || tools.accountOfId(id);
    const about = (m) => {
      if (!isObj(m)) return false; const own = m.accountId || tools.accountOfId(m.id);
      return want && m.messageId ? normId(m.messageId) === want && !(account && own && own !== account) : Boolean(id) && m.id === id;
    };
    return latest(this.conversations.values(), (c) => about(c.message) || (c.continued || []).some(about));
  }
  findForMeeting(id) { return latest(this.conversations.values(), (c) => c.meeting && c.meeting.id === id); }
  relatedFor(ref = {}) {
    const id = ref.id ? String(ref.id) : ''; const cached = id ? this.liveMessage(id) : null;
    const account = tools.accountOfId(id) || cached?.accountId || ref.accountId || null; if (!account) return null;
    const email = { messageId: ref.messageId || cached?.messageId || null, inReplyTo: ref.inReplyTo || cached?.inReplyTo || null,
      references: Array.isArray(ref.references) && ref.references.length ? ref.references : cached?.references || [], date: Number(ref.date) || cached?.date || 0 };
    const chats = [...this.conversations.values()];
    const earlier = tools.earlierInThread(this.engine, email, account, chats.flatMap((c) => this.chatEmails(c, account)));
    if (!earlier.size) return null;
    const best = latest(chats, (c) => this.inThread(c, earlier, account)); if (!best || !best.message) return null;
    const m = best.message;
    return { id: best.id, agent: best.agent, title: best.title, updatedAt: best.updatedAt, message: { subject: m.subject || '', from: m.from || null, date: m.date || null } };
  }
  chatEmails(c, account) {
    if (!c.message) return [];
    return [c.message, ...(c.continued || [])].filter((m) => isObj(m) && m.messageId && (m.accountId || tools.accountOfId(m.id)) === account);
  }
  inThread(c, earlier, account) { return this.chatEmails(c, account).some((m) => earlier.has(normId(m.messageId))); }
  keepThread(ref, full) {
    if (!isObj(ref) || !isObj(full)) return false;
    const inReplyTo = full.inReplyTo ? clip(full.inReplyTo, 1000) : null;
    const references = [].concat(full.references || []).slice(-MAX_REFERENCES).map((v) => clip(v, 1000)).filter(Boolean);
    if ((ref.inReplyTo || null) === inReplyTo && JSON.stringify(ref.references || []) === JSON.stringify(references)) return false;
    ref.inReplyTo = inReplyTo; ref.references = references;
    return true;
  }
  async threadEmail(id) {
    const cached = this.liveMessage(id); if (!cached) return null;
    const account = String(id).startsWith('saved:') ? cached.accountId || null : tools.accountOfId(id); if (!account) return null;
    const full = await this.engine.getMessage(id).catch(() => null); const src = full || cached;
    return { account, full, email: { messageId: src.messageId || null, inReplyTo: src.inReplyTo || null, references: [].concat(src.references || []), date: src.date || 0 } };
  }
  // Only the email's id comes from the renderer: Rukoo checks itself that it is in the chat's account and thread.
  async continueFrom(id, input) {
    const c = this.mustGet(id); const ref = this.messageRef(isObj(input) ? { id: input.id } : null);
    const known = ref ? await this.threadEmail(ref.id) : null;
    if (!known) throw new AgentError('invalid', 'no such email to continue from');
    if (this.conversations.get(c.id) !== c) throw new AgentError('invalid', 'unknown conversation');
    const same = (a, b) => isObj(a) && (a.messageId && b.messageId ? normId(a.messageId) === normId(b.messageId) : a.id === b.id);
    if (same(c.message, ref)) return c;
    const earlier = tools.earlierInThread(this.engine, known.email, known.account, this.chatEmails(c, known.account));
    if (!this.inThread(c, earlier, known.account)) throw new AgentError('invalid', "that email is not a newer one in this chat's thread");
    const entry = { ...ref, messageId: known.email.messageId || ref.messageId, at: Date.now(), pending: true }; this.keepThread(entry, known.full);
    const list = (c.continued || []).filter((e) => !same(e, ref));
    list.push(entry); c.continued = this.pruneContinued(list);
    this.touch(c); this.emitContinued(c);
    return c;
  }
  pruneContinued(list) { for (let i = 0; list.length > MAX_CONTINUED && i < list.length; ) { if (list[i].pending) i++; else list.splice(i, 1); } return list; }
  emitContinued(c) { this.emitEvent({ kind: 'conversation', conversation: { id: c.id, continued: c.continued, updatedAt: c.updatedAt } }); }
  async locate(ref = {}) {
    const id = ref.id ? String(ref.id) : ''; const header = ref.messageHeader ? String(ref.messageHeader) : '';
    const cached = id ? tools.cacheMessage(this.engine, id) : null;
    if (cached && (!header || !cached.messageId || normId(cached.messageId) === normId(header))) return id;
    if (id.startsWith('saved:') && this.engine.saved.some((s) => s.id === id)) return id;
    if (!header) return null; const account = ref.accountId || tools.accountOfId(id);
    let folder = null; try { folder = id && !id.startsWith('saved:') ? decodeId(id).folder : null; } catch (_) { folder = null; }
    const copies = tools.copiesOf(this.engine, header).filter((h) => !account || h.acc.id === account);
    const live = copies.filter((h) => h.role !== 'all'); const same = live.filter((h) => h.folder === folder);
    if (same.length === 1) return same[0].id;
    if (account) {
      try {
        const moved = await this.engine.findMoved(account, header, folder); if (moved) return moved;
      } catch (err) { this.log('hub', 'finding a moved email failed:', err.message); }
    }
    if (live.length > 1) return null; return (live[0] || copies[0] || {}).id || null;
  }
  messageRef(input) {
    if (!isObj(input) || !input.id) return null; const id = clip(input.id, 2000);
    const ref = { id, messageId: input.messageId ? clip(input.messageId, 1000) : null, accountId: input.accountId ? clip(input.accountId, 200) : null,
      subject: clip(input.subject || '', 1000), from: isObj(input.from) ? { name: clip(input.from.name || '', 200), address: clip(input.from.address || '', 320) } : null,
      date: Number(input.date) || null, unsubscribe: input.unsubscribe === true };
    const cached = this.liveMessage(id);
    if (cached) {
      if (!ref.unsubscribe && cached.unsubscribe) ref.unsubscribe = true;
      if (!ref.messageId && cached.messageId) ref.messageId = cached.messageId;
      if (!ref.subject) ref.subject = cached.subject || '';
      if (!ref.from && cached.from) ref.from = { name: cached.from.name || '', address: cached.from.address || '' };
      if (!ref.date) ref.date = cached.date || null;
      if (cached.inReplyTo) ref.inReplyTo = clip(cached.inReplyTo, 1000);
      if (!ref.accountId) ref.accountId = id.startsWith('saved:') ? cached.accountId || null : id.split(':').map(decodeURIComponent)[0];
    }
    return ref;
  }
  // An agent Rukoo doesn't have is refused, never swapped, so a message only reaches the agent the person saw.
  create({ agent, message = null, meeting = null, origin = 'panel', title = '', model = null, effort = null, permission = null } = {}) {
    if (agent && !this.cfg.hasAgent(agent)) throw new AgentError('removed', `no agent ${clip(agent, 40)}`);
    const id = agent || this.cfg.data.defaultAgent;
    if (!this.cfg.enabled(id)) throw new AgentError('disabled', `${id} is turned off`);
    const about = meetingRef(meeting); const ref = about ? null : this.messageRef(message);
    const now = Date.now(); const meetingTitle = about && about.title && !this.meetingsOff() ? about.title : '';
    const c = {
      id: newConversationId(), agent: id, title: clip(ref && ref.subject ? ref.subject : meetingTitle || title, 80), message: ref,
      meeting: about ? { ...about, readSeq: 0 } : null, origin: origin === 'external' ? 'external' : 'panel',
      createdAt: now, updatedAt: now, status: 'idle', model: null, effort: null, permission: null, toldPermission: null, provider: {}, notes: [],
      delivered: false, needsRecap: false, unread: false, continued: [], files: [], queue: [], items: []
    };
    this.applyChoice(c, { model, effort, permission }); this.conversations.set(c.id, c);
    this.enforceLimit(c); this.scheduleSave(); this.emitConversation(c);
    return c;
  }
  enforceLimit(keep) {
    const external = keep.origin === 'external'; const max = external ? MAX_EXTERNAL : MAX_CONVERSATIONS;
    const same = [...this.conversations.values()].filter((c) => (c.origin === 'external') === external);
    const idle = same.filter((c) => c !== keep && !this.turns.has(c.id) && !this.sending.has(c.id)).sort((a, b) => a.updatedAt - b.updatedAt);
    for (let n = same.length; n > max && idle.length; n--) this.drop(idle.shift(), true);
  }
  remove(id) {
    const c = this.conversations.get(id); if (!c) return false;
    this.drop(c, false); this.scheduleSave();
    return true;
  }
  drop(c, quiet) {
    const turn = this.turns.get(c.id);
    if (turn) { turn.controller.abort(); this.finishTurn(turn, { status: 'stopped' }); }
    for (const [itemId, w] of this.approvals) { if (w.cid !== c.id) continue; this.approvals.delete(itemId); w.resolve('cancel'); }
    this.followUps.delete(c.id); this.lastOutcome.delete(c.id);
    const token = this.convTokens.get(c.id); if (token) this.revokeToken(token);
    this.convTokens.delete(c.id);
    for (const [threadId, cid] of this.threads) if (cid === c.id) this.threads.delete(threadId);
    this.conversations.delete(c.id); if (this.watching === c.id) this.watching = null;
    this.files.remove(c.id); const adapter = this.adapters.get(c.agent);
    if (adapter && typeof adapter.forget === 'function') Promise.resolve().then(() => adapter.forget(c)).catch(() => {});
    this.emitEvent({ kind: 'conversation', conversation: { id: c.id, removed: true } });
    if (!quiet) this.log('hub', 'removed', c.id);
  }
  view(state) {
    const s = isObj(state) ? state : {};
    const str = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
    const composer = isObj(s.composer) ? { mode: str(s.composer.mode, 20), replyToId: str(s.composer.replyToId, 2000), draftId: str(s.composer.draftId, 2000) } : null;
    this.viewState = { mode: ['mail', 'calendar', 'meeting', 'chat'].includes(s.mode) ? s.mode : 'mail', meetingId: str(s.meetingId, 80), openMessageId: str(s.openMessageId, 2000),
      checkedIds: (Array.isArray(s.checkedIds) ? s.checkedIds : []).filter((v) => typeof v === 'string').slice(0, 50).map((v) => v.slice(0, 2000)),
      scope: str(s.scope, 200) || 'all', view: str(s.view, 40) || 'inbox', folder: str(s.folder, 1000), composer };
    return true;
  }
  stageFile(name, data) { return this.files.stage(name, data); }
  stagePaths(paths, room) { return this.files.stagePaths(paths, room); }
  unstageFile(id) { return this.files.unstage(id); }
  refuseFile(name, size) { return this.files.refuse(name, size); }
  openMessageId() { const { mode, openMessageId: id } = this.viewState; if (mode && mode !== 'mail') return null; return id && this.liveMessage(id) ? id : null; }
  liveMessage(id) {
    if (!id) return null; return String(id).startsWith('saved:') ? this.engine.saved.find((s) => s.id === id) || null : tools.cacheMessage(this.engine, id);
  }
  async currentMessageId(c, ref = c && c.message) {
    if (!ref) return null; const found = await this.locate({ id: ref.id, messageHeader: ref.messageId, accountId: ref.accountId });
    // The chat may have been deleted while a folder synced.
    if (found && found !== ref.id && this.conversations.get(c.id) === c) { ref.id = found; this.touch(c); }
    return found;
  }
  cachedList(agent, refresh, entries, ttl, retry, load) {
    if (!this.cfg.hasAgent(agent)) throw new AgentError('invalid', 'unknown agent');
    const entry = entries.get(agent); if (entry && entry.pending) return entry.pending;
    if (entry && entry.value && Date.now() - entry.at < (refresh || entry.value.error ? retry : ttl)) return Promise.resolve(entry.value);
    const pending = load.call(this, agent).then((value) => {
      // Settings changed meanwhile (configChanged() dropped this entry): this list is about the old ones.
      const now = entries.get(agent); if (now && now.pending === pending) entries.set(agent, { at: Date.now(), value });
      return value;
    });
    entries.set(agent, { ...entry, pending }); return pending;
  }
  models(agent, { refresh = false } = {}) { return this.cachedList(agent, refresh, this.modelLists, MODELS_TTL_MS, MODELS_RETRY_MS, this.loadModels); }
  async loadModels(agent) {
    const adapter = this.adapters.get(agent); const settingsModel = String((this.cfg.agentData(agent) || {}).model || '').trim();
    let res = null, error = null;
    try {
      if (!adapter || typeof adapter.models !== 'function') throw new AgentError('unknown', this.adapterErrors.get(agent) || `${agent} cannot list its models`);
      res = await withTimeout(adapter.models(), 20000);
    } catch (err) { error = toError(err); }
    const models = [];
    for (const m of res && Array.isArray(res.models) ? res.models : []) {
      if (models.length >= MAX_MODELS) break;
      const id = isObj(m) ? cleanModel(m.id, false) : null;
      if (!id || models.some((x) => x.id === id)) continue;
      models.push({ id, label: clip(m.label || id, 120), ...(m.group ? { group: clip(m.group, 80) } : {}), ...(m.tag ? { tag: clip(m.tag, 120) } : {}),
        ...(m.route ? { route: true } : {}), ...(m.isDefault ? { isDefault: true } : {}),
        efforts: cleanEfforts(m.efforts), defaultEffort: EFFORTS.includes(m.defaultEffort) ? m.defaultEffort : '' });
    }
    const custom = cleanEfforts(res && res.custom);
    if (settingsModel && !models.some((m) => m.id === settingsModel)) models.unshift({ id: settingsModel, label: settingsModel, efforts: custom, defaultEffort: '' });
    const own = settingsModel ? models.find((m) => m.id === settingsModel) : null;
    return { agent, models, efforts: own ? own.efforts : cleanEfforts(res && res.efforts), custom, defaultModel: settingsModel, error };
  }
  ownSkills(agent, { refresh = false } = {}) { return this.cachedList(agent, refresh, this.skillLists, OWN_SKILLS_TTL_MS, OWN_SKILLS_RETRY_MS, this.loadOwnSkills); }
  async loadOwnSkills(agent) {
    const adapter = this.adapters.get(agent);
    try {
      if (!this.cfg.enabled(agent)) throw new AgentError('disabled', `${agent} is turned off`);
      if (!adapter || typeof adapter.skills !== 'function') throw new AgentError('unknown', this.adapterErrors.get(agent) || `${agent} cannot list its skills`);
      return { agent, skills: ownskills.cleanList(await withTimeout(adapter.skills(), 20000)), error: null };
    } catch (err) { return { agent, skills: [], error: toError(err) }; }
  }
  // Only text the user wrote counts as naming a skill ($name), never what Rukoo adds around it: that can quote an email.
  async mentionedSkills(agent, text, action) {
    if (NO_MENTIONS.has(action) || !/(^|\s)\$[a-zA-Z0-9]/.test(String(text || ''))) return [];
    let list; try { list = await withTimeout(this.ownSkills(agent), 10000); } catch (_) { return []; }
    const names = new Set((list && list.skills ? list.skills : []).map((s) => s.name)); const seen = new Set();
    return ownskills.mentionsIn(text, names).filter((m) => !seen.has(m.name) && seen.add(m.name)).map((m) => ({ name: m.name }));
  }
  effortsFor(agent, model) {
    const entry = this.modelLists.get(agent); const list = entry && entry.value;
    if (!list || list.error) return null; if (!model) return list.efforts;
    const m = list.models.find((x) => x.id === model); return m ? m.efforts : list.custom;
  }
  setChoice(id, choice) {
    const c = this.mustGet(id);
    this.applyChoice(c, choice); this.touch(c);
    this.emitEvent({ kind: 'conversation', conversation: { id: c.id, model: c.model, effort: c.effort, permission: c.permission } });
    return { model: c.model, effort: c.effort, permission: c.permission };
  }
  applyChoice(c, choice) {
    if (!isObj(choice)) throw new AgentError('invalid', 'choice must be an object');
    const model = 'model' in choice ? cleanModel(choice.model) : c.model;
    let effort = 'effort' in choice ? choice.effort || null : c.effort;
    if (effort !== null && !EFFORTS.includes(effort)) throw new AgentError('invalid', `effort must be one of ${EFFORTS.join(', ')}`);
    const offered = effort ? this.effortsFor(c.agent, model) : null; if (offered && !offered.includes(effort)) effort = null;
    const permission = 'permission' in choice ? choice.permission || null : c.permission || null;
    if (permission !== null && !PERMISSIONS.includes(permission)) throw new AgentError('invalid', `permission must be one of ${PERMISSIONS.join(', ')}`);
    c.model = model; c.effort = effort; c.permission = permission;
  }
  permissionOf(c) { return (c && permissionLevel(c.permission)) || permissionLevel(this.cfg.data.permission) || 'ask'; }
  // Hermes and OpenClaw name the chat in each call themselves, so their chats go no further than Settings.
  turnPermission(c) { const own = this.permissionOf(c); return BOUND_AGENTS.has(c.agent) ? own : strictest([own, this.permissionOf(null)]); }
  turnEffort(c) { const offered = c.effort ? this.effortsFor(c.agent, c.model) : null; return offered && !offered.includes(c.effort) ? null : c.effort || null; }
  send(id, { text, action = null, display = null, skill = null, files = [], emails = [], mode = null } = {}) {
    const c = this.mustGet(id); if (this.disposed) throw new AgentError('stopped', 'Rukoo is closing');
    const busy = this.turns.has(c.id) || this.sending.has(c.id);
    if (busy && mode !== 'steer' && mode !== 'queue') throw new AgentError('busy', 'a turn is running');
    if (!this.cfg.enabled(c.agent)) throw new AgentError('disabled', `${c.agent} is turned off`);
    if (skill) {
      const s = this.skills.get(skill);
      if (!s) throw new AgentError('skill-missing', `no skill named ${clip(skill, 80)}`);
      text = context.skillTurn(s); action = 'skill'; display = `/${s.name}`;
    }
    const body = clip(text, 20000); const fileIds = [].concat(files || []).map(String);
    if (fileIds.length > MAX_FILES) throw new AgentError('invalid', `at most ${MAX_FILES} files per message`);
    const staged = this.files.pending(fileIds);
    if (!staged) throw missingError('file-missing', this.files.missing(fileIds), 'a file is no longer ready to send; attach it again');
    const mails = this.attachEmails(c, emails);
    if (!body.trim() && !staged.length && !mails.length) throw new AgentError('invalid', 'empty message');
    const shown = display ? clip(display, 20000) : body;
    // display can be an approved proposal's title: the agent gets its <unsafe_content> tags, the user's line does not.
    const line = display ? context.untag(shown) : shown;
    const message = { body, action, shown, line, mails }; if (busy) return this.hold(c, message, staged, mode);
    if (!staged.length) return this.begin(c, message, []);
    const removed = () => { if (this.conversations.get(c.id) === c) return false; this.files.remove(c.id); return true; };
    const sent = this.files.keep(c.id, staged).then(
      async (kept) => {
        try {
          if (removed()) throw new AgentError('invalid', 'unknown conversation');
          if (this.disposed) { await this.files.discard(c.id, kept); throw new AgentError('stopped', 'Rukoo is closing'); }
        } finally { this.sending.delete(c.id); }
        return this.begin(c, message, kept);
      },
      (err) => {
        this.sending.delete(c.id);
        if (removed()) throw new AgentError('invalid', 'unknown conversation');
        if (this.disposed) throw new AgentError('stopped', 'Rukoo is closing');
        this.nextFollowUp(c.id);
        throw err;
      }
    );
    this.sending.set(c.id, sent); return sent;
  }
  begin(c, { body, action, shown, line, mails }, kept) {
    const firstTurn = !c.delivered; const recap = !firstTurn && c.needsRecap === true;
    this.addFiles(c, kept); const naming = !c.title;
    const said = (line.trim() ? line : [...kept.map((f) => f.name), ...mails.map((m) => m.subject)].join(', ')).replace(/\s+/g, ' ').trim();
    if (naming) c.title = clip(said, 80); if (!c.request) c.request = clip(said, 140);
    const userItem = this.addItem(c, { type: 'user', text: line, action: action || null, ...(kept.length ? { files: kept.map(shownFile) } : {}),
      ...(mails.length ? { emails: mails.map(({ id: mailId, subject, from }) => ({ id: mailId, subject, from })) } : {}) });
    if (naming) this.emitEvent({ kind: 'conversation', conversation: { id: c.id, title: c.title } });
    const turn = {
      id: `t_${rand(10)}`, cid: c.id, userItem: userItem.id, startedAt: Number(userItem.at) || Date.now(), controller: new AbortController(),
      items: new Set(), tools: new Map(), assistant: null, thinking: null, closed: false, errorShown: false, reached: false,
      model: c.model || null, effort: this.turnEffort(c), stopTimer: null, forceStop: null,
      attached: kept.length || mails.length ? { files: kept, emails: mails } : null, handle: null, ready: null, markReady: null
    };
    turn.ready = new Promise((resolve) => { turn.markReady = resolve; });
    this.turns.set(c.id, turn); this.setStatus(c, 'running');
    this.runTurn(c, turn, { text: body, action, firstTurn, recap, display: shown }).catch((err) => this.finishTurn(turn, { status: 'error', error: toError(err) }));
    return { conversationId: c.id, itemId: userItem.id };
  }
  attachEmails(c, ids) {
    const list = [].concat(ids || []); if (list.length > MAX_EMAILS) throw new AgentError('invalid', `at most ${MAX_EMAILS} emails per message`);
    const out = [], gone = [];
    const same = (a, b) => Boolean(a && b) && normId(a) === normId(b); const seen = [];
    for (const raw of list) {
      const id = clip(raw, 4000);
      if (!id || out.some((m) => m.id === id) || gone.includes(id) || (c.message && c.message.id === id)) continue;
      const m = this.liveMessage(id); if (!m) { gone.push(id); continue; }
      if (seen.some((key) => same(key, m.messageId)) || same(c.message && c.message.messageId, m.messageId)) continue;
      if ((c.continued || []).some((e) => e.id === id || same(e.messageId, m.messageId))) continue;
      if (m.messageId) seen.push(m.messageId);
      const from = isObj(m.from) ? { name: clip(m.from.name || '', 200), address: clip(m.from.address || '', 320) } : null;
      const accountId = id.startsWith('saved:') ? m.accountId || null : tools.accountOfId(id);
      out.push({ id, subject: clip(m.subject || '', 300), from, messageId: m.messageId ? clip(m.messageId, 1000) : null, accountId });
    }
    if (gone.length) throw missingError('email-missing', gone, 'an email added to the message is no longer here');
    return out;
  }
  localAgent(c) { return c.agent !== 'clark' && c.agent !== 'openclaw' && !isCustomId(c.agent); }
  async runTurn(c, turn, { text, action, firstTurn, recap = false, display = '' }) {
    const adapter = this.adapters.get(c.agent); let result;
    if (action === 'approved') turn.approval = { display: display || text };
    this.keepEmails(c, turn); // Before the first await, so the message has each email's Message-ID from the moment it is sent.
    // Stopped during an await: stop() already closed the turn and a newer turn may own the notes.
    const stopped = () => {
      if (!turn.closed && !turn.controller.signal.aborted) return false;
      this.giveBack(c, turn); this.finishTurn(turn, { status: 'stopped' });
      return true;
    };
    try {
      if (!adapter) throw new AgentError('unknown', this.adapterErrors.get(c.agent) || `${c.agent} adapter not available`);
      if (this.mailSettling.has(c.id)) { // Mail work that still runs reports into the notes this turn takes: wait for all of it first.
        for (let work = this.mailSettling.get(c.id); work; work = this.mailSettling.get(c.id)) await work;
        if (stopped()) return;
      }
      let message = null; if ((firstTurn || recap) && c.message) { message = await this.loadEmail(c); if (stopped()) return; }
      let newer = []; if ((c.continued || []).length) { newer = await this.loadNewer(c, { again: recap }); if (stopped()) return; }
      turn.newer = newer;
      if (turn.attached && turn.attached.files.length) {
        turn.attached = { files: await this.files.forTurn(c.id, turn.attached.files, { signal: turn.controller.signal }), emails: turn.attached.emails };
        if (stopped()) return;
      }
      const emails = [...(turn.attached ? turn.attached.emails : []), ...(recap ? this.earlierEmails(c, turn) : [])];
      if (emails.length) { await this.refreshEmails(c, emails); if (stopped()) return; }
      const named = await this.mentionedSkills(c.agent, text, action); if (stopped()) return;
      const openMessage = firstTurn ? null : this.openLine(c, newer); const notes = c.notes.splice(0);
      turn.notes = notes; const local = this.localAgent(c);
      turn.permission = this.turnPermission(c); // The instructions describe Ask: a turn names another level, and Ask again after the agent heard of another.
      const told = firstTurn || recap ? null : c.toldPermission;
      const permission = turn.permission !== 'ask' || (told && told !== 'ask') ? turn.permission : null;
      const input = context.turnText({ conversation: c, text, firstTurn, notes, message, openMessage, newer, earlier: recap ? this.earlier(c, turn) : null, attached: turn.attached, local, permission, meeting: this.meetingTurn(c) });
      const port = this.mcp ? this.mcp.ports().local : null; const attached = turn.attached || { files: [], emails: [] };
      const handle = {
        id: turn.id, conversation: c, input, instructions: context.instructions({ agent: c.agent, agentName: this.agentName(c.agent) }), text, action: action || null,
        skills: named, firstTurn, model: turn.model, effort: turn.effort, files: agentFiles(attached.files), emails: attached.emails.map((e) => e.id),
        mcp: { url: port ? `http://127.0.0.1:${port}/mcp` : '', token: this.tokenFor(c) }, emit: (event) => this.onAdapterEvent(turn, event),
        approve: (request) => this.requestApproval(c.id, { ...(request || {}), source: c.agent, kind: 'runtime' }),
        setProvider: (patch) => {
          if (!isObj(patch)) return; c.provider = { ...c.provider, ...patch };
          if (patch.threadId) this.mapThread(patch.threadId, c.id);
          this.touch(c);
        },
        accepted: () => { turn.reached = true; }, startOver: () => this.startOver(c, turn, handle, { text, ready: firstTurn || recap }),
        steered: (id) => this.onSteered(c, turn, id), isOpen: () => !turn.closed, signal: turn.controller.signal
      };
      const forced = new Promise((resolve) => { turn.forceStop = resolve; });
      if (turn.controller.signal.aborted) result = { status: 'stopped' };
      else { turn.handle = handle; turn.markReady(true); result = await Promise.race([adapter.runTurn(handle), forced]); }
    } catch (err) { result = { status: 'error', error: toError(err) }; }
    // A turn that never reached the agent uses up nothing: the next message is still a first turn with the notes.
    if (turn.reached || (result && result.status === 'done')) {
      if (!c.delivered || c.needsRecap) { c.delivered = true; c.needsRecap = false; this.touch(c); }
      if (turn.permission && c.toldPermission !== turn.permission) { c.toldPermission = turn.permission; this.touch(c); }
      const told = (turn.newer || []).filter((n) => n.ref.pending);
      if (told.length) {
        for (const n of told) n.ref.pending = false;
        c.continued = this.pruneContinued(c.continued || []);
        this.touch(c); this.emitContinued(c);
      }
    } else this.giveBack(c, turn);
    this.finishTurn(turn, result || { status: 'error', error: { code: 'protocol', detail: 'the adapter returned nothing' } });
  }
  async loadEmail(c, ref = c.message) {
    const liveId = await this.currentMessageId(c, ref);
    const full = liveId ? await this.engine.getMessage(liveId).catch(() => null) : null; if (!full) return null;
    if (this.keepThread(ref, full) && this.conversations.get(c.id) === c) this.touch(c);
    const acc = this.engine.accounts.find((a) => a.id === full.accountId); return { full, account: acc ? acc.email : '', folder: full.folder || '' };
  }
  async loadNewer(c, { again = false } = {}) {
    const byDate = (list) => list.slice().sort((a, b) => (Number(a.date) || 0) - (Number(b.date) || 0));
    const all = c.continued || []; let refs = byDate(all.filter((e) => e.pending)).slice(-MAX_NEWER);
    if (!refs.length && again) refs = byDate(all).slice(-1);
    const out = [];
    for (const ref of refs) {
      let email = null; try { email = await this.loadEmail(c, ref); } catch (err) { this.log('hub', 'loading the newer email failed:', err && err.message); }
      out.push({ ref, full: email ? email.full : null, account: email ? email.account : '', folder: email ? email.folder : '' });
    }
    const open = this.openMessageId(); for (const n of out) n.open = Boolean(open && open === n.ref.id);
    return out;
  }
  openLine(c, newer) {
    const openId = this.openMessageId(); const saysSo = Array.isArray(newer) && newer.length === 1 && newer[0].open;
    if (!openId || openId === (c.message ? c.message.id : null) || saysSo) return null;
    const m = this.liveMessage(openId); return { id: openId, subject: m ? m.subject : '' };
  }
  earlier(c, turn) { const at = c.items.findIndex((i) => i.id === turn.userItem); return at < 0 ? c.items.slice() : c.items.slice(0, at); }
  earlierEmails(c, turn) { return this.earlier(c, turn).flatMap((i) => (i.type === 'user' && Array.isArray(i.emails) ? i.emails : [])); }
  keepEmails(c, turn) {
    const emails = turn.attached ? turn.attached.emails : []; const item = emails.length ? c.items.find((i) => i.id === turn.userItem) : null;
    if (item) item.emails = emails;
  }
  async refreshEmails(c, emails) { for (const e of emails) if (isObj(e) && e.id && e.messageId) await this.currentMessageId(c, e); }
  async relocate(c, id) {
    if (!c || !id || this.conversations.get(c.id) !== c) return null;
    const attached = c.items.flatMap((i) => (i.type === 'user' && Array.isArray(i.emails) ? i.emails : []));
    const ref = [c.message, ...(c.continued || []), ...attached].find((e) => isObj(e) && e.id === id && e.messageId);
    return ref ? this.locate({ id, messageHeader: ref.messageId, accountId: ref.accountId || null }) : null;
  }
  async startOver(c, turn, handle, { text, ready }) {
    if (ready || turn.startedOver) return handle.input; turn.startedOver = true;
    c.needsRecap = true; // Kept until a turn reaches the new session, so a turn that fails on the way does not leave it without the email.
    if (c.meeting) { c.meeting.readSeq = 0; delete c.meeting.paging; } this.touch(c);
    let message = null;
    try {
      message = c.message ? await this.loadEmail(c) : null;
    } catch (err) { this.log('hub', 'loading the email for a new session failed:', err && err.message); }
    const newer = turn.newer && turn.newer.length ? turn.newer : (c.continued || []).length ? await this.loadNewer(c, { again: true }) : [];
    await this.refreshEmails(c, this.earlierEmails(c, turn));
    if (turn.closed || turn.controller.signal.aborted) return handle.input; turn.newer = newer;
    const openMessage = this.openLine(c, newer); const permission = turn.permission && turn.permission !== 'ask' ? turn.permission : null;
    handle.input = context.turnText({ conversation: c, text, firstTurn: true, notes: turn.notes, message, openMessage, newer, earlier: this.earlier(c, turn), attached: turn.attached, local: this.localAgent(c), permission, meeting: this.meetingTurn(c) });
    return handle.input;
  }
  meetingTurn(c) {
    if (!c.meeting) return null; const off = this.meetingsOff();
    const voice = this.deps.voice; const m = !off && voice ? voice.meeting(c.meeting.id) : null;
    return { id: c.meeting.id, off, known: Boolean(m), title: m ? m.meeting.title : c.meeting.title, state: m ? m.meeting.state : null,
      fresh: m ? m.passages.filter((p) => p.changed > c.meeting.readSeq).length : 0, total: m ? m.passages.length : 0 };
  }
  meetingsOff() { return Boolean(this.engine && this.engine.settings && this.engine.settings.meetingAgentsCanRead === false); }
  tokenFor(c) {
    let token = this.convTokens.get(c.id);
    if (!token) { token = this.issueToken({ agent: c.agent, conversationId: c.id }); this.convTokens.set(c.id, token); }
    return token;
  }
  onAdapterEvent(turn, event) {
    if (turn.closed || !isObj(event)) return;
    const c = this.conversations.get(turn.cid); if (!c) return;
    if (REACHED.has(event.type)) turn.reached = true;
    const now = Date.now();
    const own = (fields) => { const item = this.addItem(c, fields); turn.items.add(item.id); return item; };
    const endThinking = () => closeThinking(this, c, turn, now); const endText = () => closeText(this, c, turn);
    const append = (item, delta, updateTime = false) => {
      const piece = delta.slice(0, Math.max(0, MAX_TEXT - item.text.length)); if (!piece) return;
      item.text += piece; if (updateTime) c.updatedAt = now;
      this.queueDelta(c.id, item.id, piece);
    };
    switch (event.type) {
      case 'text': {
        const delta = String(event.delta || ''); if (!delta) return;
        endThinking();
        if (!turn.assistant) turn.assistant = own({ type: 'assistant', text: delta.slice(0, MAX_TEXT), status: 'streaming', interim: false });
        else append(turn.assistant, delta, true);
        return;
      }
      case 'commentary': {
        const text = String(event.text || '').trim(); if (!text) return;
        endThinking(); endText();
        own({ type: 'assistant', text, status: 'done', interim: true }); return;
      }
      case 'thinking': {
        const delta = String(event.delta || ''); endText();
        if (!turn.thinking) turn.thinking = own({ type: 'thinking', text: delta.slice(0, MAX_TEXT), status: 'running', startedAt: now, endedAt: null });
        else append(turn.thinking, delta);
        return;
      }
      case 'thinking-done': endThinking(); return;
      case 'tool-start': {
        endThinking(); endText();
        const name = clip(event.name || 'tool', 200); const key = String(event.key || `${name}#${turn.tools.size}`);
        const item = own({ type: 'tool', name, label: toolLabel(name), detail: chipDetail(event.detail), status: 'running', startedAt: now, endedAt: null,
          rukoo: tools.isRukooTool(name) });
        turn.tools.set(key, item); return;
      }
      case 'tool-end': {
        const item = turn.tools.get(String(event.key || '')); if (!item || item.status !== 'running') return;
        item.status = event.error ? 'error' : 'done'; item.endedAt = now;
        if (event.detail) item.detail = chipDetail(event.detail);
        this.updateItem(c, item);
        return;
      }
      case 'error': {
        endThinking(); endText();
        const err = toError(event);
        turn.errorShown = true; turn.lastError = err; own(errorNotice(err));
        return;
      }
      case 'notice': {
        const text = clip(oneLine(event.text), 500); if (!text) return;
        endThinking(); endText();
        own({ type: 'notice', text, tone: ['info', 'success', 'error'].includes(event.tone) ? event.tone : 'info', code: event.code || null, undo: null });
        return;
      }
      default: return;
    }
  }
  // Stop ends the turn, not what the user already approved: a queued approval follow-up still starts (SPEC 4.4 step 6).
  stop(id) {
    const turn = this.turns.get(id); if (!turn) return false;
    turn.controller.abort(); this.expireTurnApprovals(turn);
    if (!turn.forceStop) {
      const c = this.conversations.get(turn.cid); if (c && !turn.reached) this.giveBack(c, turn);
      this.finishTurn(turn, { status: 'stopped' }); return true;
    }
    if (!turn.stopTimer) turn.stopTimer = setTimeout(() => turn.forceStop && turn.forceStop({ status: 'stopped' }), STOP_GRACE_MS);
    return true;
  }
  expireTurnApprovals(turn) { for (const [itemId, w] of this.approvals) if (w.turnId === turn.id) this.expireApproval(w.cid, itemId); }
  finishTurn(turn, result) {
    if (turn.closed) return;
    turn.closed = true; clearTimeout(turn.stopTimer);
    if (turn.markReady) turn.markReady(false); if (this.turns.get(turn.cid) === turn) this.turns.delete(turn.cid);
    const c = this.conversations.get(turn.cid);
    const status = ['done', 'stopped', 'error'].includes(result && result.status) ? result.status : 'error';
    this.expireTurnApprovals(turn); if (!c) return;
    this.lastOutcome.set(c.id, status);
    const back = c.queue.filter((e) => e.state === 'steering' || (e.state === 'copying' && turn.copyingSteers && turn.copyingSteers.has(e)));
    if (back.length) {
      for (const e of back) if (e.state === 'steering') e.state = 'queued';
      c.queue = [...back, ...c.queue.filter((e) => !back.includes(e))];
      this.touch(c); this.emitQueue(c);
    }
    const now = Date.now();
    for (const item of c.items) {
      if (!turn.items.has(item.id)) continue;
      if (item.type === 'assistant' && item.status === 'streaming') {
        item.status = status === 'stopped' ? 'stopped' : 'done'; this.updateItem(c, item);
      } else if ((item.type === 'thinking' || item.type === 'tool') && item.status === 'running') {
        Object.assign(item, { status: 'done', endedAt: now }); this.updateItem(c, item);
      }
    }
    let error = null;
    if (status === 'error') {
      error = (result && result.error && toError(result.error)) || turn.lastError || { code: 'unknown', detail: '' };
      if (!turn.errorShown) this.addItem(c, errorNotice(error));
    }
    this.setStatus(c, status === 'error' ? 'error' : 'idle', error);
    if (status !== 'stopped' && this.watching !== c.id) this.markUnread(c, status === 'error' ? 'error' : 'reply');
    if (error && ['offline', 'unauthorized', 'not-configured', 'not-installed', 'spawn-failed'].includes(error.code)) this.refreshStatus().catch(() => {});
    // After a stop or an error the waiting messages stay: Stop means stop, and the next one would likely fail too.
    this.nextFollowUp(c.id, { queue: status === 'done' });
  }
  nextFollowUp(cid, { queue: andQueue = false } = {}) {
    if (this.disposed) return;
    const queue = this.followUps.get(cid); const next = queue && queue.shift();
    if (queue && !queue.length) this.followUps.delete(cid);
    if (next) setImmediate(() => this.sendFollowUp(cid, next)); else if (andQueue) setImmediate(() => this.nextQueued(cid));
  }
  sendFollowUp(cid, message) {
    if (this.disposed || !this.conversations.has(cid)) return;
    try { this.send(cid, message); } catch (err) {
      const c = this.conversations.get(cid); const e = toError(err);
      if (!c) return; this.addItem(c, errorNotice(e));
      if (message.action === 'approved') this.keepApproval(c, message);
    }
  }
  giveBack(c, turn) {
    if (turn.givenBack) return; turn.givenBack = true;
    if (turn.notes && turn.notes.length) { c.notes.unshift(...turn.notes); this.touch(c); }
    if (turn.approval) this.keepApproval(c, turn.approval);
    const a = turn.attached;
    if (a && (a.files.length || a.emails.length)) {
      const names = [...a.files.map((f) => `${context.unsafeInline(f.name, 'file name', 100)} (file_id ${f.id})`),
        ...a.emails.map((e) => `the email ${context.unsafeInline(e.subject || '', 'email subject', 100)} (id ${e.id})`)];
      c.notes.push(`The user attached ${names.join(', ')} to a message that did not reach you. read_chat_file and read_message return them.`);
      this.touch(c);
    }
  }
  keepApproval(c, message) {
    c.notes.push(`The user approved: ${message.display}. You were not told until now, so it has not been done; check with the user before you carry it out.`);
    const title = context.untag(message.display);
    this.addItem(c, { type: 'notice', text: `Not done yet: ${title}. ${this.agentName(c.agent)} hears about your approval with your next message.`, tone: 'info', code: 'kept-approval', params: { title: title.slice(0, 200) }, undo: null });
  }
  canSteer(agent) {
    const a = this.adapters.get(agent); if (!a || typeof a.steer !== 'function') return false;
    return typeof a.canSteer === 'function' ? a.canSteer() !== false : true;
  }
  emitQueue(c) { this.emitEvent({ kind: 'conversation', conversation: { id: c.id, queue: shownQueue(c.queue) } }); }
  forPanel(id) { const c = this.get(id); return c && c.queue.some((e) => e.state === 'copying') ? { ...c, queue: shownQueue(c.queue) } : c; }
  addFiles(c, kept) {
    const have = new Set((c.files || []).map((f) => f.id)); const add = (kept || []).filter((f) => !have.has(f.id));
    if (add.length) c.files = [...(c.files || []), ...add];
  }
  hold(c, message, staged, mode) {
    if (c.queue.length >= MAX_QUEUE) throw new AgentError('invalid', `at most ${MAX_QUEUE} messages can wait`);
    const startsSkill = !message.action && this.namesOwnSkill(c.agent, message.body);
    const steer = mode === 'steer' && !message.action && !startsSkill;
    const entry = { id: newQueueId(), state: staged.length ? 'copying' : 'queued', at: Date.now(), text: message.line, body: message.body, shown: message.shown,
      action: message.action || null, files: [], emails: message.mails, fallback: false, startsSkill };
    c.queue.push(entry); this.touch(c);
    let slot = null;
    const ready = (kept) => {
      entry.files = kept; entry.state = 'queued'; this.touch(c);
      if (slot && slot.turn === this.turns.get(c.id) && !slot.turn.closed) {
        entry.state = 'steering'; this.emitQueue(c);
      } else if (steer) this.steerEntry(c, entry);
      else this.emitQueue(c);
      const result = { conversationId: c.id, queued: entry.id, state: entry.state }; this.moveOn(c);
      return result;
    };
    if (!staged.length) return ready([]);
    const done = this.files.keep(c.id, staged).then(
      async (kept) => {
        if (this.conversations.get(c.id) !== c) { this.files.remove(c.id); throw new AgentError('invalid', 'unknown conversation'); }
        if (this.disposed) { this.dropEntry(c, entry); await this.files.discard(c.id, kept); throw new AgentError('stopped', 'Rukoo is closing'); }
        return ready(kept);
      },
      (err) => { this.dropEntry(c, entry); this.moveOn(c); throw err; }
    );
    if (steer) slot = this.steerEntry(c, entry, done);
    return done;
  }
  namesOwnSkill(agent, text) {
    const entry = this.skillLists.get(agent); const list = entry && entry.value;
    return list ? ownskills.mentionsIn(text, (list.skills || []).map((s) => s.name)).length > 0 : ownskills.hasMention(text);
  }
  dropEntry(c, entry) { const at = c.queue.indexOf(entry); if (at < 0) return; c.queue.splice(at, 1); this.touch(c); }
  moveOn(c) { if (!this.turns.has(c.id) && !this.sending.has(c.id) && this.lastOutcome.get(c.id) === 'done') this.nextQueued(c.id); }
  steerEntry(c, entry, copying = null) {
    const turn = this.turns.get(c.id);
    if (!turn || !this.canSteer(c.agent)) {
      if (copying) return null;
      entry.fallback = !this.canSteer(c.agent); this.touch(c); this.emitQueue(c);
      return null;
    }
    if (!copying) { entry.state = 'steering'; entry.fallback = false; this.touch(c); this.emitQueue(c); }
    const wait = copying && copying.catch(() => {}); if (copying) (turn.copyingSteers = turn.copyingSteers || new Set()).add(entry);
    turn.steering = (turn.steering || Promise.resolve()).then(() => wait).then(() => this.deliverSteer(c, turn, entry))
      .catch((err) => this.log('hub', 'steering failed:', err && err.message));
    return { turn };
  }
  async deliverSteer(c, turn, entry) {
    if (!(await turn.ready) || turn.closed || entry.state !== 'steering' || !c.queue.includes(entry)) return;
    const adapter = this.adapters.get(c.agent); if (entry.files.length) { this.addFiles(c, entry.files); this.touch(c); }
    const files = entry.files.length ? await this.files.forTurn(c.id, entry.files, { signal: turn.controller.signal }) : [];
    if (turn.closed || entry.state !== 'steering') return;
    const attached = files.length || entry.emails.length ? { files, emails: entry.emails } : null;
    const input = context.steerText({ text: entry.body, attached, local: this.localAgent(c) });
    let taken = false;
    try {
      taken = Boolean(await adapter.steer(turn.handle, { id: entry.id, input, text: entry.body, files: agentFiles(files) }));
    } catch (err) { this.log('hub', 'the adapter did not take a steer:', err && err.message); }
    if (taken || turn.closed || entry.state !== 'steering') return;
    entry.state = 'queued'; entry.fallback = true;
    this.touch(c); this.emitQueue(c);
  }
  onSteered(c, turn, id) {
    if (turn.closed || this.conversations.get(c.id) !== c) return;
    const at = c.queue.findIndex((e) => e.id === id && e.state === 'steering'); if (at < 0) return;
    const [entry] = c.queue.splice(at, 1);
    entry.state = 'read'; turn.reached = true; // Read: a later answer from the adapter can't put it back (deliverSteer()).
    closeThinking(this, c, turn, Date.now()); closeText(this, c, turn);
    this.addItem(c, { type: 'user', text: entry.text, action: null, steered: true, ...(entry.files.length ? { files: entry.files.map(shownFile) } : {}),
      ...(entry.emails.length ? { emails: entry.emails } : {}) });
    this.emitQueue(c);
  }
  nextQueued(cid, entryId = null) {
    if (this.disposed) return null; const c = this.conversations.get(cid);
    if (!c || this.turns.has(cid) || this.sending.has(cid) || !this.cfg.enabled(c.agent)) return null;
    const at = entryId ? c.queue.findIndex((e) => e.state === 'queued' && e.id === entryId) : c.queue.findIndex((e) => e.state === 'queued' || e.state === 'copying');
    if (at < 0 || c.queue[at].state !== 'queued') return null; const [entry] = c.queue.splice(at, 1);
    this.emitQueue(c);
    return this.begin(c, { body: entry.body, action: entry.action, shown: entry.shown, line: entry.text, mails: entry.emails }, entry.files);
  }
  sendQueued(id, entryId) {
    const c = this.mustGet(id); if (this.disposed) throw new AgentError('stopped', 'Rukoo is closing');
    const entry = c.queue.find((e) => e.id === entryId && e.state === 'queued'); if (!entry) throw new AgentError('invalid', 'unknown queued message');
    if (!this.cfg.enabled(c.agent)) throw new AgentError('disabled', `${c.agent} is turned off`);
    if (this.turns.has(c.id) || this.sending.has(c.id)) {
      if (entry.action || entry.startsSkill) throw new AgentError('busy', 'a turn is running');
      this.steerEntry(c, entry); return { conversationId: c.id, queued: entry.id, state: entry.state };
    }
    return this.nextQueued(c.id, entry.id);
  }
  async unqueue(id, entryId, { restage = false } = {}) {
    const c = this.mustGet(id); const at = c.queue.findIndex((e) => e.id === entryId && e.state === 'queued');
    if (at < 0) throw new AgentError('invalid', 'unknown queued message'); const [entry] = c.queue.splice(at, 1);
    this.touch(c); this.emitQueue(c);
    const given = new Set(c.files.map((f) => f.id)); const own = entry.files.filter((f) => !given.has(f.id));
    let files = [];
    if (restage && entry.files.length) {
      const back = new Map();
      for (const [list, keep] of [[own, false], [entry.files.filter((f) => given.has(f.id)), true]]) {
        const staged = list.length ? await this.files.restage(c.id, list, { keep }) : [];
        list.forEach((f, i) => back.set(f.id, staged[i]));
      }
      files = entry.files.map((f) => back.get(f.id));
    } else if (own.length) await this.files.discard(c.id, own);
    const emails = entry.emails.map(({ id: mailId, subject, from, messageId }) => ({ id: mailId, subject, from, messageId: messageId || null }));
    return { text: entry.text, action: entry.action, files, emails };
  }
  requestApproval(cid, { title, detail = '', fields = [], choices = [], source = 'rukoo', kind = 'runtime', key = null, mail = null, calendar = null, tool = null } = {}) {
    const c = this.mustGet(cid); const { card, refusal } = approvalCard({ title, detail, fields, choices, tool });
    const item = this.addItem(c, { type: 'approval', ...card, status: refusal ? 'denied' : 'pending', decision: refusal ? refusal.id : null,
      ...(refusal ? { declinedBy: 'rukoo' } : {}), source, kind, ...(mail ? { mail } : {}), ...(calendar ? { calendar } : {}) });
    const turn = kind === 'runtime' ? this.turns.get(cid) : null; if (turn) { turn.items.add(item.id); turn.reached = true; }
    if (refusal) {
      const shownTitle = context.untag(item.title);
      this.addItem(c, { type: 'notice', text: `Declined without asking: ${shownTitle}. Its input is too long to show here in full.`, tone: 'info', code: 'approval-too-long', params: { title: shownTitle }, undo: null });
      if (kind !== 'runtime') c.notes.push(`Rukoo declined ${kind === 'mail' ? context.unsafeInline(item.title, 'mail action') : kind === 'calendar' ? context.unsafeInline(item.title, 'calendar') : `"${oneLine(item.title)}"`} without asking the user: its input was too long to show in full. Ask again with shorter input.`);
      const declined = Promise.resolve(refusal.id); declined.itemId = item.id;
      return declined;
    }
    let resolve; const promise = new Promise((r) => { resolve = r; });
    promise.itemId = item.id; this.approvals.set(item.id, { cid, resolve, key: key == null ? null : String(key), turnId: turn ? turn.id : null });
    if (kind === 'runtime' && !turn) this.expireApproval(cid, item.id); // A runtime approval outside a running turn has nobody to answer it.
    return promise;
  }
  expireApproval(cid, itemOrKey) {
    if (this.phoneHost && this.phoneHost.expireApproval(cid, itemOrKey)) return true; const c = this.conversations.get(cid);
    for (const [itemId, w] of this.approvals) {
      if (w.cid !== cid || (itemId !== itemOrKey && (w.key === null || w.key !== String(itemOrKey)))) continue;
      this.approvals.delete(itemId); const item = c && c.items.find((i) => i.id === itemId);
      if (item && item.status === 'pending') { item.status = 'expired'; this.updateItem(c, item); }
      w.resolve('cancel'); return true;
    }
    return false;
  }
  decide(cid, itemId, choiceId) {
    const c = this.mustGet(cid); const item = c.items.find((i) => i.id === itemId && i.type === 'approval');
    if (!item) throw new AgentError('invalid', 'unknown approval'); if (item.status !== 'pending') return item;
    const choice = item.choices.find((ch) => ch.id === choiceId); if (!choice) throw new AgentError('invalid', 'unknown choice');
    const denied = choice.kind === 'danger' || DENY_IDS.has(choice.id);
    item.status = denied ? 'denied' : 'approved'; item.decision = choice.id;
    this.updateItem(c, item);
    const waiter = this.approvals.get(itemId); this.approvals.delete(itemId);
    if (waiter) waiter.resolve(choice.id);
    if (item.kind === 'proposal') this.onProposal(c, item, !denied);
    if (item.kind === 'mail') this.settleMail(c, () => this.onMailDecision(c, item, !denied), item.title);
    if (item.kind === 'calendar') this.settleMail(c, () => this.onCalendarDecision(c, item, !denied), item.title, 'calendar');
    return item;
  }
  settleMail(c, work, label = '', kind = 'mail') {
    const before = this.mailSettling.get(c.id);
    // Nothing queued: start at once, so a decision's own note is there when decide() returns.
    const started = before ? before.then(work) : new Promise((resolve) => resolve(work()));
    const running = this.mailRunning.get(c.id) || new Set(); const entry = { label, kind };
    running.add(entry); this.mailRunning.set(c.id, running);
    const op = started.catch((err) => { this.addItem(c, errorNotice(toError(err))); }).finally(() => {
      running.delete(entry);
      if (!running.size && this.mailRunning.get(c.id) === running) this.mailRunning.delete(c.id);
    });
    this.mailSettling.set(c.id, op); op.then(() => { if (this.mailSettling.get(c.id) === op) this.mailSettling.delete(c.id); });
    return op;
  }
  onProposal(c, item, approved) {
    if (!approved) {
      c.notes.push(`The user declined: ${item.title}.`); this.addItem(c, { type: 'user', text: context.untag(item.title), action: 'declined' });
      return;
    }
    const lines = [`Approved: ${item.title}. Go ahead and do it now, then report back briefly.`];
    if (item.detail) lines.push(`Details you proposed: ${item.detail}`);
    for (const f of item.fields || []) lines.push(`${f.label}: ${f.value}`);
    const message = { text: lines.join('\n'), display: item.title, action: 'approved' };
    if (this.turns.has(c.id) || this.sending.has(c.id)) {
      const queue = this.followUps.get(c.id) || [];
      queue.push(message); this.followUps.set(c.id, queue);
    } else this.sendFollowUp(c.id, message);
  }
  async onMailDecision(c, item, approved) {
    if (!approved) { c.notes.push(`The user declined: ${context.unsafeInline(item.title, 'mail action')}.`); this.touch(c); return; }
    const result = await tools.executeMail(this, c, item.mail || {});
    c.notes.push(`The user approved: ${context.unsafeInline(item.title, 'mail action')}. Rukoo: ${context.unsafeInline(result.text, 'mail result')}.`);
    this.touch(c);
  }
  async onCalendarDecision(c, item, approved) {
    const title = context.unsafeInline(item.title, 'calendar');
    if (!approved) { c.notes.push(`The user declined: ${title}. Rukoo did not add the event.`); this.touch(c); return; }
    const result = await tools.executeCalendar(this, c, item.calendar || {});
    c.notes.push(result.ok
      ? `The user approved: ${title}. Rukoo: ${context.unsafeInline(result.text, 'calendar result')}.`
      : `The user approved: ${title}, but Rukoo could not add it: ${context.unsafeInline(result.text, 'calendar result')}. Tell the user.`);
    this.touch(c);
  }
  patchItem(cid, itemId, patch) {
    const c = this.mustGet(cid); const item = c.items.find((i) => i.id === itemId);
    if (!item || item.type !== 'draft') throw new AgentError('invalid', 'unknown draft');
    if (!isObj(patch) || Object.keys(patch).some((k) => k !== 'undone') || typeof patch.undone !== 'boolean') throw new AgentError('invalid', 'only {undone: true|false} can change');
    item.undone = patch.undone; return this.updateItem(c, item);
  }
  keepDraft(composerKey, draftId, was = null) {
    const next = draftId || null;
    for (const c of this.conversations.values()) {
      for (const item of c.items) {
        if (item.type !== 'draft') continue;
        const mine = composerKey != null && String(item.composerKey || '').split(':')[0] === composerKey;
        if (!mine && !(was && item.draftId === was)) continue;
        if ((item.draftId || null) === next) continue;
        item.draftId = next; this.updateItem(c, item);
      }
    }
  }
  draftMoved(was, draftId) { if (was) this.keepDraft(null, draftId, was); }
  async undo(cid, itemId) {
    const c = this.mustGet(cid); const item = c.items.find((i) => i.id === itemId && i.type === 'notice');
    if (!item || !item.undo || item.undo.kind !== 'move') throw new AgentError('invalid', 'nothing to undo');
    const ids = item.undo.ids || [];
    item.undo = null; this.updateItem(c, item);
    let out = { restored: 0, failed: ids.length };
    await this.settleMail(c, async () => {
      let restored = 0; const failed = [];
      for (const id of ids) { try { await this.engine.undoMove(id); restored++; } catch (err) { failed.push(err.message); } }
      const text = failed.length ? `Restored ${restored} of ${ids.length} email${ids.length === 1 ? '' : 's'}. ${failed[0]}` : `Restored ${restored} email${restored === 1 ? '' : 's'}`;
      this.addItem(c, { type: 'notice', text, tone: failed.length && !restored ? 'error' : 'info', code: null, undo: null, mail: { action: 'undo', count: restored, failed: failed.length, folder: null } });
      c.notes.push(`The user undid ${context.unsafeInline(item.text, 'mail result')}. ${text}.`);
      this.touch(c); out = { restored, failed: failed.length };
    }, `Undo: ${item.text}`);
    return out;
  }
  issueToken({ agent, conversationId = null } = {}) {
    const token = crypto.randomBytes(32).toString('base64url');
    this.tokens.push({ token, hash: sha256(token), identity: { agent, conversationId: conversationId || null, remote: false } }); return token;
  }
  revokeToken(token) { this.tokens = this.tokens.filter((t) => t.token !== token); }
  // Constant-time compare of sha256 digests; every entry is checked so timing does not reveal a match position.
  identify(token) {
    if (typeof token !== 'string' || !token || token.length > 512) return null; const hash = sha256(token);
    let found = null; for (const t of this.tokens) if (crypto.timingSafeEqual(t.hash, hash)) found = t.identity;
    // Clark's token only while "Let Clark use Rukoo" is on: the Tailscale listener can also be open for others.
    if (this.remoteHash && crypto.timingSafeEqual(this.remoteHash, hash) && this.cfg.data.mcp.remote) found = { agent: 'clark', conversationId: null, remote: true };
    // OpenClaw's (and a custom agent's) local token works on the loopback listener, the remote one only on Tailscale's.
    if (this.openclawHash && crypto.timingSafeEqual(this.openclawHash, hash)) found = { agent: 'openclaw', conversationId: null, remote: false };
    if (this.openclawRemoteHash && crypto.timingSafeEqual(this.openclawRemoteHash, hash)) found = { agent: 'openclaw', conversationId: null, remote: true };
    for (const [agent, h] of this.customHashes || []) {
      if (h.local && crypto.timingSafeEqual(h.local, hash)) found = { agent, conversationId: null, remote: false };
      if (h.remote && crypto.timingSafeEqual(h.remote, hash)) found = { agent, conversationId: null, remote: true };
    }
    return found ? { ...found } : null;
  }
  tokenLive(agent, remote, bind) {
    if (typeof bind !== 'string' || !bind) return false; const hashes = [];
    if (!remote) for (const t of this.tokens) if (t.identity.agent === agent && !t.identity.remote) hashes.push(t.hash);
    if (agent === 'clark' && remote && this.remoteHash && this.cfg.data.mcp.remote) hashes.push(this.remoteHash);
    if (agent === 'openclaw') hashes.push(remote ? this.openclawRemoteHash : this.openclawHash);
    if (this.customHashes && this.customHashes.has(agent)) hashes.push(this.customHashes.get(agent)[remote ? 'remote' : 'local']);
    return hashes.some((h) => h && this.mediaLinks.bindOf(h.toString('hex')) === bind);
  }
  agentAllowed(agent, remote) {
    const data = this.cfg.data; const own = this.cfg.agentData(agent);
    if (!own || own.enabled === false) return false; if (!remote) return true;
    if (agent === 'clark') return Boolean(data.mcp.remote);
    if (agent === 'openclaw') return Boolean(data.openclaw.remote && data.openclaw.enabled !== false);
    if (isCustomId(agent)) return Boolean(own.remote); return false;
  }
  mediaEndpoint(remote) {
    const ports = this.mcp && !this.mcp.closed ? this.mcp.ports() : { local: null, remote: null };
    if (!remote) return ports.local ? { host: '127.0.0.1', port: ports.local } : null;
    const host = this.cfg.address(); return ports.remote && host ? { host, port: ports.remote } : null;
  }
  proof(challenge, endpoint) {
    if (!this.remoteHash || !this.cfg.data.mcp.remote || !endpoint) return '';
    return crypto.createHmac('sha256', this.remoteHash).update(`rukoo-proof:${endpoint}:${challenge}`).digest('base64url');
  }
  hello(identity, params = {}) {
    const id = typeof params.conversation_id === 'string' ? params.conversation_id : ''; const c = id ? this.conversations.get(id) : null;
    let idle = null; try { idle = this.deps.idleSeconds ? Number(this.deps.idleSeconds()) : null; } catch (_) { idle = null; }
    return { device: os.hostname(), version: this.deps.appVersion || '0.0.0', idle: Number.isFinite(idle) ? idle : null, owns: Boolean(c && identity && c.agent === identity.agent) };
  }
  mapThread(threadId, cid) {
    if (this.phoneHost && this.phoneHost.owns(cid)) return this.phoneHost.mapThread(threadId, cid);
    if (threadId && this.conversations.has(cid)) this.threads.set(String(threadId), cid);
  }
  resolveConversation(identity, args = {}, meta = {}) { return this.resolveCall(identity, args, meta).conversation; }
  resolveCall(identity, args = {}, meta = {}) {
    const none = { conversation: null, bound: false, unclear: null }; if (!identity) return none;
    const own = (id) => { const c = typeof id === 'string' && id ? this.conversations.get(id) : null; return c && c.agent === identity.agent ? c : null; };
    // A per-chat token speaks for its own chat only: a stale or forged conversation_id must not move its calls.
    if (identity.conversationId) { const c = own(identity.conversationId); return c ? { conversation: c, bound: true, unclear: null } : none; }
    // Codex's thread id comes from Codex in _meta, not from the model, so it counts before conversation_id.
    const codex = meta && isObj(meta['x-codex-turn-metadata']) ? meta['x-codex-turn-metadata'].thread_id : null;
    const threadId = (meta && meta.threadId) || codex;
    const mapped = threadId ? own(this.threads.get(String(threadId))) : null;
    if (mapped) return { conversation: mapped, bound: !identity.remote, unclear: null };
    // The model writes conversation_id, and the one running turn is only a guess.
    const id = args && typeof args.conversation_id === 'string' ? args.conversation_id : ''; const byArg = own(id);
    if (byArg) return { conversation: byArg, bound: false, unclear: null };
    const running = [...this.turns.keys()].map((cid) => this.conversations.get(cid)).filter((c) => c && c.agent === identity.agent);
    const named = id ? this.conversations.get(id) : null;
    const unclear = named ? { reason: 'foreign', id: named.id } : running.length > 1 ? { reason: 'ambiguous' } : null;
    return { conversation: running.length === 1 ? running[0] : null, bound: false, unclear };
  }
  workingElsewhere(agent, cid) {
    if (this.turns.has(cid)) return false;
    for (const id of this.turns.keys()) { const c = id !== cid && this.conversations.get(id); if (c && c.agent === agent) return true; }
    return false;
  }
  // A chat's own level counts only for a call bound to it (an email could talk an agent into naming a Full chat); any
  // other call gets the strictest of that chat, Settings and every chat the agent has a turn in now.
  permissionFor(call) {
    const c = (call && call.conversation) || null; if (c && call.boundTo === c.id) return this.permissionOf(c);
    const levels = [this.permissionOf(c), this.permissionOf(null)];
    for (const id of this.turns.keys()) {
      const busy = this.conversations.get(id); if (busy && call && busy.agent === call.agent) levels.push(this.permissionOf(busy));
    }
    return strictest(levels);
  }
  ensureConversation(call) {
    if (call.conversation) return call.conversation; const reuse = this.externalFor(call.agent);
    if (reuse) { call.conversation = reuse; return reuse; }
    const open = this.openMessageId();
    const c = this.create({ agent: call.agent, message: open ? { id: open } : null, origin: 'external', title: this.agentName(call.agent) });
    call.conversation = c; this.emitEvent({ kind: 'reveal', conversationId: c.id });
    return c;
  }
  externalFor(agent) {
    const open = this.openMessageId(); const m = open ? this.liveMessage(open) : null;
    const since = Date.now() - EXTERNAL_REUSE_MS; const account = tools.accountOfId(open) || (m && m.accountId) || null;
    const about = (c) => {
      if (!m || !c.message) return !m && !c.message; const own = c.message.accountId || tools.accountOfId(c.message.id);
      if (account && own && own !== account) return false;
      if (m.messageId && c.message.messageId) return normId(m.messageId) === normId(c.message.messageId);
      return c.message.id === open;
    };
    return [...this.conversations.values()].filter((c) => c.origin === 'external' && c.agent === agent && c.updatedAt >= since && about(c))
      .sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
  }
  listTools() { return tools.list(this); }
  // The skills part of the MCP instructions: what is left of the 2048 characters Claude Code keeps.
  skillInstructions() { return skills.instructions(this.skills.list(), skills.MCP_TEXT_MAX - MCP_INSTRUCTIONS.length - 2); }
  skillList() { return this.skills.list().map(({ name, description, source }) => ({ name, description, source })); }
  callTool(identity, name, args, meta) {
    // A custom agent removed, turned off or no longer allowed since its request came in gets nothing.
    if (identity && isCustomId(identity.agent) && !this.agentAllowed(identity.agent, identity.remote === true)) {
      const who = this.cfg.custom(identity.agent) ? this.agentName(identity.agent) : 'This agent';
      return { content: [{ type: 'text', text: `${who} may no longer use Rukoo's tools here. The user can set it up again in Settings > Agents.` }], isError: true };
    }
    const route = this.phoneHost && this.phoneHost.route(identity, args, meta); if (route) return this.phoneHost.forward(route, identity, name, args, meta);
    return tools.callTool(this, identity, name, args, meta);
  }
  ui(action, args = {}, timeoutMs = 10000) {
    const hasWindow = this.deps.hasWindow ? this.deps.hasWindow() : this.listenerCount('event') > 0;
    if (!hasWindow || this.disposed) return Promise.reject(new AgentError('window', 'the main window is closed'));
    const requestId = `u_${rand(10)}`; return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.uiPending.delete(requestId); reject(new AgentError('timeout', `the window did not answer ${action}`)); }, timeoutMs);
      this.uiPending.set(requestId, { resolve, reject, timer });
      this.emitEvent({ kind: 'ui', requestId, action, args, deadline: Date.now() + timeoutMs });
    });
  }
  uiReply(requestId, ok, result) {
    const p = this.uiPending.get(requestId); if (!p) return false;
    this.uiPending.delete(requestId); clearTimeout(p.timer);
    if (ok) p.resolve(result === undefined ? null : result);
    else if (isObj(result) && typeof result.code === 'string') p.reject(new AgentError(ERROR_TEXT[result.code] ? result.code : 'unknown', result.detail || result.message || result.code));
    else p.reject(new AgentError('unknown', typeof result === 'string' ? result : 'the window reported an error'));
    return true;
  }
  config() {
    const view = this.cfg.publicView();
    for (const id of ['claude', 'codex']) {
      const a = this.adapters.get(id);
      try {
        const exe = a && typeof a.defaultExe === 'function' ? a.defaultExe() : ''; view[id].detectedExe = typeof exe === 'string' ? exe : '';
      } catch (_) { view[id].detectedExe = ''; }
    }
    view.phone.pairingActive = Boolean(this.phoneHost && this.phoneHost.pairCode());
    return view;
  }
  async updateConfig(patch) {
    const before = JSON.stringify(this.cfg.data.mcp); const wanted = this.wantsRemote();
    const phoneWas = this.cfg.data.phone.enabled;
    this.cfg.update(patch); this.refreshRemoteHash();
    if (phoneWas && !this.cfg.data.phone.enabled && this.phoneHost) this.phoneHost.stopAll();
    if (isObj(patch) && Object.keys(patch).every((k) => k === 'shortcuts' || k === 'permission')) {
      this.emitEvent({ kind: 'agents', status: this.statuses }); return this.config();
    }
    if ((JSON.stringify(this.cfg.data.mcp) !== before || this.wantsRemote() !== wanted) && this.mcp) {
      if (this.cfg.data.mcp.port !== JSON.parse(before).port) {
        await this.mcp.close();
        await this.startMcp().catch((err) => { this.cfg.runtime.note = { code: 'mcpFailed', error: err.message }; });
      } else await this.startRemote();
    }
    this.configChanged(); return this.config();
  }
  setSecret(agent, value) { this.cfg.setSecret(agent, value); this.refreshRemoteHash(); this.configChanged(); return this.config(); }
  refreshRemoteHash() {
    const hash = (token) => (token ? sha256(token) : null); this.remoteHash = hash(this.cfg.remoteToken());
    this.openclawHash = hash(this.cfg.openclawToken()); this.openclawRemoteHash = hash(this.cfg.openclawToken(true));
    this.customHashes = new Map();
    for (const c of this.cfg.data.custom || []) this.customHashes.set(c.id, { local: hash(this.cfg.customToken(c.id)), remote: hash(this.cfg.customToken(c.id, true)) });
  }
  addCustomAgent(preset) {
    const id = this.cfg.addCustom({ preset });
    this.refreshRemoteHash(); this.syncCustomAdapters(); this.configChanged();
    return { id, config: this.config() };
  }
  async removeCustomAgent(id) {
    if (!this.cfg.custom(id)) throw new AgentError('invalid', 'unknown agent'); const wanted = this.wantsRemote();
    for (const turn of [...this.turns.values()]) { const c = this.conversations.get(turn.cid); if (c && c.agent === id) turn.controller.abort(); }
    this.cfg.removeCustom(id); this.refreshRemoteHash(); this.syncCustomAdapters();
    if (this.wantsRemote() !== wanted && this.mcp) await this.startRemote();
    this.configChanged(); return this.config();
  }
  copyCustomSetup(id) {
    const c = this.cfg.custom(id); if (!c) throw new AgentError('invalid', 'unknown agent');
    const remote = Boolean(c.remote); const ports = this.mcp ? this.mcp.ports() : { local: null, remote: null };
    const host = remote ? this.cfg.address() : '127.0.0.1'; const port = remote ? ports.remote : ports.local || this.cfg.data.mcp.port;
    if (!host || !port) throw new AgentError('not-configured', 'Rukoo is not listening on a Tailscale address');
    this.cfg.ensureSeed(id); this.refreshRemoteHash();
    const setup = this.cfg.customSetup(id, { remote, host, port }); if (!setup) throw new AgentError('not-configured', `${c.name} is turned off`);
    if (this.deps.clipboard) this.deps.clipboard.writeText(setup);
    return { remote, url: `http://${host}:${port}/mcp` };
  }
  async phonePairStart({ allowExport = false } = {}) {
    if (!this.cfg.data.phone.enabled) await this.updateConfig({ phone: { enabled: true } });
    const port = this.mcp ? this.mcp.ports().remote : null; const address = this.cfg.address();
    if (!port || !address) throw new AgentError('not-configured', 'Rukoo is not listening on a Tailscale address');
    return this.phoneHost.startPairing({ allowExport: allowExport === true, address, port });
  }
  phonePairCancel() { this.phoneHost.cancelPairing(); return true; }
  phoneUnpair(id) { if (!this.phoneHost.unpair(id, 'desktop')) throw new AgentError('invalid', 'unknown phone'); return this.config(); }
  phoneAllowExport(id) { if (!this.phoneHost.allowExport(id)) throw new AgentError('invalid', 'unknown phone'); return this.config(); }
  phoneRequest(entry, req, res, pathname) { return this.phoneHost.handle(entry, req, res, pathname); }
  mediaRequest(entry, req, res, pathname) { return this.disposed ? mcpJson(res, 404, { error: 'not found' }) : this.mediaLinks.handle(entry, req, res, pathname); }
  copyHermesSetup() { if (this.deps.clipboard) this.deps.clipboard.writeText(this.cfg.hermesSetup({ version: this.deps.appVersion })); return true; }
  copyOpenClawSetup() {
    const remote = Boolean(this.cfg.data.openclaw.remote); const ports = this.mcp ? this.mcp.ports() : { local: null, remote: null };
    if (!this.cfg.get('openclaw').key) throw new AgentError('not-configured', 'Save the gateway token first');
    const host = remote ? this.cfg.address() : '127.0.0.1'; const port = remote ? ports.remote : ports.local || this.cfg.data.mcp.port;
    if (!host || !port) throw new AgentError('not-configured', 'Rukoo is not listening on a Tailscale address');
    const setup = this.cfg.openclawSetup({ remote, host, port }); if (!setup) throw new AgentError('not-configured', 'Save the gateway token first');
    if (this.deps.clipboard) this.deps.clipboard.writeText(setup);
    return { remote, url: `http://${host}:${port}/mcp` };
  }
  configChanged() {
    this.emit('settings'); this.modelLists.clear(); this.skillLists.clear();
    for (const a of this.adapters.values()) if (typeof a.configChanged === 'function') Promise.resolve().then(() => a.configChanged()).catch(() => {});
    this.refreshStatus({ force: true }).catch(() => {});
  }
  async agentStatus(id, force = false) {
    if (!this.cfg.hasAgent(id)) throw new AgentError('invalid', 'unknown agent'); if (!this.cfg.enabled(id)) return { state: 'disabled', detail: '' };
    const a = this.adapters.get(id); if (!a) return { state: 'unknown', detail: this.adapterErrors.get(id) || 'adapter not available' };
    try {
      const s = await withTimeout(a.status({ force, fresh: force }), 12000);
      return { state: s && STATES.has(s.state) ? s.state : 'unknown', detail: clip((s && s.detail) || '', 300), steer: this.canSteer(id) };
    } catch (err) { return { state: 'unknown', detail: clip(err && (err.detail || err.message), 300) }; }
  }
  async probeStatus(id, force) {
    if (force && this.statusRound.has(id)) this.statusRound.set(id, this.statusRound.get(id) + 1);
    const round = this.statusRound.get(id); const s = await this.agentStatus(id, force);
    if (this.statusRound.get(id) !== round) return false; const changed = JSON.stringify(s) !== JSON.stringify(this.statuses[id]);
    this.statuses = { ...this.statuses, [id]: s }; return changed;
  }
  async refreshStatus({ force = false } = {}) {
    const changed = await Promise.all(this.cfg.agentIds().map((id) => this.probeStatus(id, force)));
    if (changed.includes(true) || force) this.emitEvent({ kind: 'agents', status: this.statuses });
    return this.statuses;
  }
  status() { return this.refreshStatus(); }
  async test(agent) { await this.probeStatus(agent, true); this.emitEvent({ kind: 'agents', status: this.statuses }); return this.statuses[agent]; }
}
function shownQueue(list) { return list.filter((e) => e.state !== 'copying'); }
function cleanQueue(list) {
  if (!Array.isArray(list)) return []; const out = [];
  for (const e of list) {
    if (!isObj(e) || typeof e.id !== 'string' || !e.id || typeof e.text !== 'string' || typeof e.body !== 'string' || e.state === 'copying') continue;
    if (out.length >= MAX_QUEUE) break;
    out.push({ id: e.id, state: 'queued', at: Number(e.at) || 0, text: e.text, body: e.body, shown: typeof e.shown === 'string' ? e.shown : e.text,
      action: typeof e.action === 'string' && e.action ? e.action : null,
      files: Array.isArray(e.files) ? e.files.filter((f) => isObj(f) && typeof f.id === 'string' && typeof f.file === 'string') : [],
      emails: Array.isArray(e.emails) ? e.emails.filter((m) => isObj(m) && typeof m.id === 'string' && m.id) : [], fallback: false, startsSkill: e.startsSkill === true });
  }
  return out;
}
function oneLine(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }
function userLine(item) { return item ? item.text || [...(item.files || []).map((f) => f.name), ...(item.emails || []).map((e) => e.subject)].join(', ') : ''; }
function lastMessageAt(c) {
  for (let i = c.items.length - 1; i >= 0; i--) { const item = c.items[i]; if (MESSAGE_TYPES.has(item.type) && Number(item.at)) return Number(item.at); }
  return Number(c.createdAt) || Number(c.updatedAt) || 0;
}
function cleanModel(v, strict = true) {
  if (v == null || v === '') return null; const s = typeof v === 'string' ? v.trim() : '';
  if (s && s.length <= 200 && !/[\u0000-\u001f\u007f]/.test(s)) return s;
  if (strict) throw new AgentError('invalid', 'model must be a model name of at most 200 characters'); return null;
}
function cleanEfforts(list) { const set = new Set(Array.isArray(list) ? list : []); return EFFORTS.filter((e) => set.has(e)); }
// Hermes clips chip previews on the server, which can cut an <unsafe_content> tag in half: a dangling piece goes too,
// but only with signs of a cut (an ellipsis, or 3+ letters of the tag's name), so "price <" or "n <u" stay.
const TAG_TAIL = /<\/?(u(?:n(?:s(?:a(?:f(?:e(?:_(?:c(?:o(?:n(?:t(?:e(?:n(?:t)?)?)?)?)?)?)?)?)?)?)?)?)?)?(?:\s(?:"[^"]*(?:"|$)|[^"<>])*)?(…|\.\.\.)?$/i;
function chipDetail(v) {
  let text = context.untag(v); const tail = TAG_TAIL.exec(text);
  if (tail && (tail[2] || (tail[1] || '').length >= 3)) text = text.slice(0, tail.index);
  return clip(oneLine(text), 200);
}
const REACHED = new Set(['text', 'commentary', 'thinking', 'tool-start']);
const FIELD_KEYS = new Set(['command', 'folder', 'file', 'path', 'url', 'query', 'pattern', 'content', 'before', 'after', 'diff', 'reason', 'input']);
const TOOL_KINDS = new Set(['command', 'readFile', 'changeFiles', 'web', 'mcp', 'permissions', 'other']);
// Allowing an approval allows all of its input: past 12 fields the rest is folded into one "Other input" field.
const FIELD_MAX = 20000, MAX_FIELDS = 12;
function foldFields(fields) {
  if (fields.length <= MAX_FIELDS) return fields;
  const rest = fields.slice(MAX_FIELDS - 1).map((f) => `${f.label || f.key || 'input'}: ${typeof f.value === 'string' ? f.value : JSON.stringify(f.value)}`);
  return [...fields.slice(0, MAX_FIELDS - 1), { key: 'input', label: 'Other input', value: rest.join('\n') }];
}
function approvalField(f) {
  const value = String(f.value == null ? '' : f.value); const out = { label: clip(f.label, 80), value: value.slice(0, FIELD_MAX) };
  if (FIELD_KEYS.has(f.key)) out.key = f.key; if (value.length > FIELD_MAX) out.truncated = value.length - FIELD_MAX;
  return out;
}
function approvalTool(tool) {
  if (!isObj(tool)) return null; const out = { name: clip(tool.name, 200), kind: TOOL_KINDS.has(tool.kind) ? tool.kind : 'other' };
  if (out.kind === 'mcp') { out.server = clip(tool.server, 120); out.tool = clip(tool.tool, 200); } return out;
}
function approvalCard({ title, detail = '', fields = [], choices = [], tool = null } = {}) {
  const cleanChoices = (Array.isArray(choices) ? choices : []).filter((ch) => isObj(ch) && ch.id).slice(0, 6)
    .map((ch) => ({ id: clip(ch.id, 60), label: clip(ch.label || ch.id, 60), kind: ['primary', 'danger', 'default'].includes(ch.kind) ? ch.kind : 'default' }));
  const cleanTool = approvalTool(tool);
  const shownChoices = cleanChoices.length ? cleanChoices : [{ id: 'allow', label: 'Allow', kind: 'primary' }, { id: 'deny', label: 'Deny', kind: 'danger' }];
  const shownFields = foldFields((Array.isArray(fields) ? fields : []).filter(isObj)).map(approvalField);
  // A card that cannot show all of its input is declined without asking, with the adapter's own deny choice: cancel
  // would end a Codex turn and leave Hermes unanswered.
  const refusal = shownFields.some((f) => f.truncated)
    ? shownChoices.find((ch) => ch.id !== 'cancel' && DENY_IDS.has(ch.id)) || shownChoices.find((ch) => ch.kind === 'danger') || { id: 'cancel' } : null;
  const card = { title: clip(title || 'Approval needed', 200), detail: clip(detail, 2000), fields: shownFields, ...(cleanTool ? { tool: cleanTool } : {}), choices: shownChoices };
  return { card, refusal };
}
const RUKOO_LABELS = { get_context: 'Read the email', read_message: 'Read the email', search_mail: 'Searched mail', write_draft: 'Wrote the draft',
  get_draft: 'Checked the draft', show_plan: 'Showed a plan', show_sources: 'Showed sources', propose_action: 'Asked for approval',
  mail_action: 'Proposed a mail action', read_attachment: 'Read an attachment', read_chat_file: 'Read an attached file', read_skill: 'Read a skill',
  list_events: 'Checked the calendar', find_free_time: 'Looked for free time', create_event: 'Proposed an event', get_booking_link: 'Got the booking link',
  read_meeting_transcript: 'Read the meeting', search_meetings: 'Searched meetings', read_meeting_notes: 'Read the meeting notes',
  get_meeting_frame: 'Looked at the screen', get_meeting_clip: 'Looked at the screen over a stretch', get_meeting_media_link: 'Got a link to meeting media',
  name_meeting_speaker: 'Named a voice in the meeting' };
const COMMANDS = /^(bash|terminal|shell|powershell|command|commandexecution|exec(_command)?|run_command|local_shell|execute_code)$/i;
const BUILTINS = [
  [/^(websearch|web_search|websearchtool|search_web)$/i, 'Searched the web'], [/^(webfetch|web_fetch|web_extract|fetch_url|browser.*)$/i, 'Opened a web page'],
  [/^(read|read_file|view|cat)$/i, 'Read a file'], [/^(write|edit|multiedit|filechange|apply_patch|write_file|patch)$/i, 'Changed files'],
  [/^(task|agent|delegate_task|subagent.*|collabagenttoolcall)$/i, 'Ran a subagent'], [/^(glob|grep|ls|search_files)$/i, 'Looked through files'],
  [/^(todowrite|todo)$/i, 'Updated its to-do list'], [/^toolsearch$/i, 'Looked up tools'], [/^memory$/i, 'Checked its memory']];
function toolLabel(name) {
  const n = String(name || ''); const bare = tools.bareName(n);
  if (tools.isRukooTool(n) && RUKOO_LABELS[bare]) return RUKOO_LABELS[bare];
  if (COMMANDS.test(n)) return 'Ran a command';
  const mcp = /^mcp__([^_].*?)__(.+)$/.exec(n) || /^mcp_([a-z0-9-]+)_(.+)$/i.exec(n);
  if (mcp) return `${mcp[1]} · ${mcp[2]}`; for (const [re, label] of BUILTINS) if (re.test(n)) return label;
  return n;
}
module.exports = { AgentHub, toolLabel, approvalCard, toError, cleanModel, ERROR_TEXT, MAX_ITEMS, MAX_CONVERSATIONS, MAX_TEXT };
