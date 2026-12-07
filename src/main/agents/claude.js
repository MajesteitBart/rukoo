'use strict'; // Claude Code as one long-lived `claude -p` process per chat, stream-json both ways; closed when idle and resumed with --resume.
const crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path');
const { untag, imageLabel } = require('./context');
const { claudeDispatch, claudeSkills } = require('./ownskills');
const { cliSettings, cliVersion, turnChoice, runAdapterTurn, AgentError, clip, logger, resolveExe, cleanEnv, start, readJsonLines, tail, killTree, writeJson, WINDOWS, inputFields, echoFree, approvalTitle } = require('./proc');
const IDLE_MS = 15 * 60 * 1000, STOP_WAIT = 5000, STEER_WAIT = 30000, FOLLOW_WAIT = 15000, INPUT_WAIT = 1500, EXE_TTL = 30000;
const DENIED = 'The user denied this in Rukoo.';
const MODELS = [{ id: 'fable', label: 'Fable' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const DETAIL_KEYS = ['command', 'file_path', 'path', 'url', 'query', 'pattern', 'description', 'prompt', 'subject', 'title', 'message_id'];
const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim();
const missing = (s) => (s.exe ? `Not found: ${clip(s.exe, 150)}` : 'Claude Code is not installed');
const homeExe = () => path.join(os.homedir(), '.local', 'bin', WINDOWS ? 'claude.exe' : 'claude');
const isToolUse = (type) => type === 'tool_use' || type === 'server_tool_use' || type === 'mcp_tool_use';
const isThinking = (type) => type === 'thinking' || type === 'redacted_thinking';
const userMessage = (content) => ({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' });
function toolDetail(input) {
  if (!input || typeof input !== 'object') return '';
  for (const key of DETAIL_KEYS) if (typeof input[key] === 'string' && input[key].trim()) return clip(oneLine(untag(input[key])), 200);
  for (const [key, value] of Object.entries(input)) if (key !== 'conversation_id' && typeof value === 'string' && value.trim()) return clip(oneLine(untag(value)), 200);
  return '';
}
const KINDS = { Bash: 'command', PowerShell: 'command', Read: 'readFile', NotebookRead: 'readFile', Grep: 'readFile', Glob: 'readFile', LS: 'readFile',
  Write: 'changeFiles', Edit: 'changeFiles', MultiEdit: 'changeFiles', NotebookEdit: 'changeFiles', WebFetch: 'web', WebSearch: 'web' };
function toolKind(name) {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return mcp ? { name, kind: 'mcp', server: mcp[1], tool: mcp[2] } : { name, kind: KINDS[name] || 'other' };
}
function approvalFields(input, description = '') {
  const skip = description && input && input.description === description ? ['description'] : [];
  return inputFields(input, { lead: ['command', 'file_path', 'notebook_path', 'url', 'query', 'pattern', 'path'], skip });
}
function userContent(turn) { // Only the user's own text at the end of the input can start a skill: what Rukoo puts before it can quote an email.
  const input = String(turn.input || ''), own = String(turn.text || '');
  const names = (Array.isArray(turn.skills) ? turn.skills : []).map((s) => s.name);
  const dispatch = names.length && own && input.endsWith(own) ? claudeDispatch(own, names) : null;
  const before = dispatch ? `${input.slice(0, input.length - own.length)}${dispatch.leading}`.trimEnd() : input;
  const content = [{ type: 'text', text: before }];
  for (const f of Array.isArray(turn.files) ? turn.files : []) {
    if (f.kind !== 'image' || !f.inline || !f.path) continue;
    try {
      const data = fs.readFileSync(f.path).toString('base64');
      content.push({ type: 'text', text: imageLabel(f) }, { type: 'image', source: { type: 'base64', media_type: f.type, data } });
    } catch { }
  }
  if (dispatch) content.push({ type: 'text', text: dispatch.command });
  return content;
}
function resultError(msg, stderr) {
  const errors = Array.isArray(msg.errors) ? msg.errors.map((e) => (typeof e === 'string' ? e : e && e.message) || '').filter(Boolean) : [];
  const detail = clip(oneLine((typeof msg.result === 'string' && msg.result) || errors.join('; ') || stderr || msg.subtype || 'Claude Code reported an error'), 200);
  const status = Number(msg.api_error_status) || 0;
  if (status === 429 || /rate.?limit|usage limit|overloaded/i.test(detail)) return { code: 'rate-limited', detail };
  if (status === 401 || status === 403 || /\/login|not logged in|authenticat|invalid api key/i.test(detail)) return { code: 'unauthorized', detail };
  return { code: 'unknown', detail };
}
class ClaudeAdapter {
  // launchArgs: tests run a fake CLI through node. exiting: chat id → promise settled when its closed process exited. disposed: no process starts after quit.
  constructor({ id = 'claude', config, hub, log, paths, launchArgs = [] } = {}) {
    Object.assign(this, { id, config: typeof config === 'function' ? config : () => config || {}, hub: hub || null, log: logger(log), paths: paths || {}, launchArgs });
    Object.assign(this, { sessions: new Map(), exiting: new Map(), exeCache: null, versions: new Map(), rateLimit: null, disposed: false });
  }
  settings() { return cliSettings(this.config(), true); }
  async exe() {
    const { exe } = this.settings(); // A configured path that does not exist is a mistake to report, not a reason to run another copy.
    if (this.exeCache && this.exeCache.configured === exe && Date.now() - this.exeCache.at < EXE_TTL) return this.exeCache.value;
    const value = await resolveExe(exe ? [exe] : [homeExe()], exe ? null : WINDOWS ? 'claude.exe' : 'claude');
    this.exeCache = { configured: exe, at: Date.now(), value };
    return value;
  }
  version(exe) { return cliVersion(this.versions, exe); }
  withChoice(s, turn) { return turnChoice(s, turn, EFFORTS.includes(turn?.effort) ? turn.effort : ''); }
  async models() { return { models: MODELS.map((m) => ({ ...m, efforts: EFFORTS })), efforts: EFFORTS, custom: EFFORTS }; }
  async skills() { const s = this.settings(); return claudeSkills({ configDir: s.configDir || undefined, cwd: this.workspace() }); }
  invalidate() { this.exeCache = null; }
  defaultExe() {
    if (this.exeCache && !this.exeCache.configured && this.exeCache.value) return this.exeCache.value;
    const file = homeExe();
    return fs.existsSync(file) ? file : '';
  }
  configChanged() {
    this.invalidate();
    const now = JSON.stringify(this.settings());
    if (this.lastSettings === now) return;
    this.lastSettings = now;
    for (const session of [...this.sessions.values()]) if (!session.current) this.closeSession(session);
  }
  async status({ force = false } = {}) {
    if (force) this.invalidate();
    const s = this.settings();
    if (!s.enabled) return { state: 'disabled', detail: '' };
    const exe = await this.exe();
    if (!exe) return { state: 'missing', detail: missing(s) };
    const version = await this.version(exe);
    const limit = this.rateLimit && this.rateLimit.status && this.rateLimit.status !== 'allowed' ? ` (${this.rateLimit.status})` : '';
    return { state: 'ready', detail: (version ? `Claude Code ${version}` : 'Claude Code') + limit };
  }
  workspace() {
    const dir = this.paths.workspace || path.join(os.tmpdir(), 'rukoo-agent-workspace');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  attachmentsDir() { // The long form: os.tmpdir() can be an 8.3 path, which Claude Code does not match against --add-dir, so every attachment would prompt.
    const dir = this.paths.attachments;
    if (!dir) return null;
    fs.mkdirSync(dir, { recursive: true });
    try { return fs.realpathSync.native(dir); } catch { return dir; }
  }
  async runTurn(turn) { return runAdapterTurn(this, turn, 'claude'); }
  async turn(turn, fresh = false) {
    const s = this.withChoice(this.settings(), turn);
    if (!s.enabled) throw new AgentError('disabled', 'Claude Code is turned off');
    const exe = await this.exe();
    if (!exe) throw new AgentError('not-installed', missing(s));
    if (turn.signal && turn.signal.aborted) return { status: 'stopped' };
    const cid = turn.conversation.id;
    const key = crypto.createHash('sha256').update(JSON.stringify([exe, s.configDir, s.model, s.effort, s.access, turn.mcp && turn.mcp.url, turn.mcp && turn.mcp.token, turn.instructions])).digest('hex');
    let session = this.sessions.get(cid);
    if (session && (session.key !== key || session.exited || session.current)) { this.closeSession(session); session = null; }
    if (!session) {
      const old = this.exiting.get(cid);
      if (old) await Promise.race([old, new Promise((r) => setTimeout(r, STOP_WAIT))]);
      // Stop or dispose() can land during the waits above; an abort that already fired never reaches a later listener.
      if (this.disposed || (turn.signal && turn.signal.aborted)) return { status: 'stopped' };
      session = this.spawn(turn, exe, s, key, fresh);
    }
    const outcome = await session.run(turn);
    if (outcome.lostSession && !fresh) { // The CLI no longer has this session: a fresh one gets the email and a recap. The lost one never read the input.
      this.closeSession(session);
      turn.emit({ type: 'notice', tone: 'info', code: 'new-session', text: 'Claude started a new session' });
      if (typeof turn.startOver === 'function') await turn.startOver();
      return this.turn(turn, true);
    }
    return outcome.result;
  }
  spawn(turn, exe, s, key, fresh) {
    const known = !fresh && turn.conversation.provider && turn.conversation.provider.sessionId;
    const sessionId = known || crypto.randomUUID();
    const url = turn.mcp && turn.mcp.url;
    const mcp = { mcpServers: { rukoo: { type: 'http', url, headers: { Authorization: `Bearer ${turn.mcp && turn.mcp.token}` }, alwaysLoad: true, timeout: 120000 } } };
    const args = [ // `--opt=value` where the value is free text: a title or prompt starting with '-' must not read as a flag.
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      ...(url ? ['--mcp-config', JSON.stringify(mcp), '--allowedTools', 'mcp__rukoo'] : []), `--append-system-prompt=${turn.instructions || ''}`,
      `--name=${clip(oneLine(turn.conversation.title || 'Rukoo chat'), 80)}`,
      '--thinking', 'adaptive', '--thinking-display', 'summarized', '--settings', JSON.stringify({ showThinkingSummaries: true }),
      known ? `--resume=${sessionId}` : `--session-id=${sessionId}`, '--permission-prompt-tool', 'stdio',
      '--replay-user-messages' // Claude Code echoes each stdin message when it takes it in: for a steered message, the moment it read it.
    ];
    const attachments = this.attachmentsDir(); if (attachments) args.push('--add-dir', attachments);
    if (s.model) args.push(`--model=${s.model}`); if (s.effort) args.push(`--effort=${s.effort}`);
    if (s.access === 'full') args.push('--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions');
    else args.push('--permission-mode', 'default'); // "Ask" is explicit, so a defaultMode in the user's settings cannot quietly turn the prompts off.
    const env = cleanEnv(s.configDir ? { CLAUDE_CONFIG_DIR: s.configDir } : {});
    const session = new Session(this, { cid: turn.conversation.id, key, sessionId, resumed: Boolean(known) });
    session.start(exe, [...this.launchArgs, ...args], { cwd: this.workspace(), env });
    this.sessions.set(session.cid, session);
    return session;
  }
  closeSession(session, { now = false } = {}) {
    if (this.sessions.get(session.cid) === session) this.sessions.delete(session.cid);
    if (session.child && !session.exited && !now) {
      const gone = new Promise((resolve) => session.child.once('exit', resolve));
      this.exiting.set(session.cid, gone);
      gone.then(() => { if (this.exiting.get(session.cid) === gone) this.exiting.delete(session.cid); });
    }
    return session.close({ now });
  }
  async steer(turn, { id, input, files }) { // Claude Code takes a steered message within the turn, after the tool calls under way (verified with 2.1.312).
    const cid = turn.conversation.id;
    const end = Date.now() + STEER_WAIT;
    for (;;) {
      const session = this.sessions.get(cid);
      const t = session && session.current;
      if (t && t.turn === turn) return session.steer(t, { id, input, files });
      if (this.disposed || (turn.signal && turn.signal.aborted) || (typeof turn.isOpen === 'function' && !turn.isOpen()) || Date.now() > end) return false;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  forget(conversation) { const session = conversation && this.sessions.get(conversation.id); if (session) this.closeSession(session); }
  async dispose() { this.disposed = true; await Promise.all([...this.sessions.values()].map((session) => this.closeSession(session, { now: true }))); }
}
class Session {
  constructor(adapter, { cid, key, sessionId, resumed }) {
    Object.assign(this, { adapter, log: adapter.log, cid, key, sessionId, resumed, child: null, exited: false, current: null, idleTimer: null, stderr: null });
  }
  start(exe, args, options) {
    let child;
    try {
      child = start(exe, args, options);
    } catch (err) { this.exited = true; throw new AgentError(err.code === 'ENOENT' ? 'not-installed' : 'spawn-failed', clip(err.message, 200)); }
    this.child = child;
    this.stderr = tail(child.stderr);
    child.stdout.on('error', () => {});
    readJsonLines(child.stdout, (msg) => this.onMessage(msg), (line) => this.log(`claude: ${clip(line, 200)}`));
    child.on('error', (err) => { this.spawnError = err; this.onExit(null, null); });
    child.on('exit', (code, signal) => this.onExit(code, signal));
  }
  run(turn) {
    clearTimeout(this.idleTimer);
    return new Promise((resolve) => {
      // steers: steered messages Claude Code has not taken in yet ({id, text}); following: the result the turn waits behind while it answers them (end()).
      const t = { turn, resolve, blocks: {}, open: new Set(), waiting: new Map(), late: new Map(), textSeen: new Set(), approvals: new Map() };
      Object.assign(t, { stopping: false, stopTimer: null, message: null, steers: [], ownSeen: false, following: null, followTimer: null });
      this.current = t; t.onAbort = () => this.stop(t);
      if (turn.signal) turn.signal.addEventListener('abort', t.onAbort, { once: true });
      if (this.exited) return this.onExit(this.child && this.child.exitCode, null);
      if (turn.signal && turn.signal.aborted) return this.finish({ result: { status: 'stopped' } });
      if (!writeJson(this.child, userMessage(userContent(turn)))) this.finish({ result: { status: 'error', error: { code: 'spawn-failed', detail: 'Claude Code is not accepting input' } } });
    });
  }
  steer(t, { id, input, files }) {
    if (this.current !== t || this.exited || this.closing || t.stopping) return false;
    const ok = writeJson(this.child, userMessage(userContent({ input, files })));
    if (ok) t.steers.push({ id, text: String(input || '') });
    return ok;
  }
  onReplay(t, message) {
    if (!t.ownSeen) { t.ownSeen = true; return; }
    if (!t.steers.length) return;
    const content = message.content;
    const first = Array.isArray(content) ? content.find((b) => b && b.type === 'text') : null;
    const text = first ? String(first.text || '') : typeof content === 'string' ? content : '';
    const at = t.steers.findIndex((s) => s.text === text);
    if (at < 0) return;
    const [s] = t.steers.splice(at, 1);
    clearTimeout(t.followTimer);
    if (typeof t.turn.steered === 'function') t.turn.steered(s.id);
  }
  end(t, outcome) { // Claude Code answers steered messages it had no step to take in a turn of its own right after the result; the turn waits for it.
    if (!t.steers.length || t.stopping || this.exited) return this.finish(outcome);
    t.following = outcome; clearTimeout(t.followTimer);
    t.followTimer = setTimeout(() => { if (this.current !== t) return; this.adapter.closeSession(this); this.finish(t.following); }, FOLLOW_WAIT);
  }
  finish(outcome) {
    const t = this.current;
    if (!t) return;
    this.current = null;
    clearTimeout(t.stopTimer); clearTimeout(t.followTimer);
    if (t.turn.signal) t.turn.signal.removeEventListener('abort', t.onAbort);
    for (const w of t.waiting.values()) clearTimeout(w.timer);
    for (const key of t.open) t.turn.emit({ type: 'tool-end', key, error: false });
    t.resolve(outcome);
    if (!this.exited) {
      clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => this.adapter.closeSession(this), IDLE_MS); this.idleTimer.unref?.();
    }
  }
  stop(t) {
    if (t !== this.current || t.stopping) return;
    t.stopping = true;
    if (t.steers.length) { // After an interrupt Claude Code would run the messages it holds as a new turn after Stop, so the process goes instead.
      this.adapter.closeSession(this);
      t.stopTimer = setTimeout(() => { if (this.current === t) this.finish({ result: { status: 'stopped' } }); }, STOP_WAIT);
      return;
    }
    writeJson(this.child, { type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'interrupt' } });
    // An interrupt normally lands within milliseconds; a stuck process (or hook) gets killed.
    t.stopTimer = setTimeout(() => { if (this.current === t) { this.adapter.closeSession(this); this.finish({ result: { status: 'stopped' } }); } }, STOP_WAIT);
  }
  close({ now = false } = {}) {
    clearTimeout(this.idleTimer);
    if (!this.child || this.exited) return Promise.resolve();
    this.closing = true;
    if (now || this.current) return killTree(this.child);
    try { this.child.stdin.end(); } catch {}
    const timer = setTimeout(() => killTree(this.child), 5000); timer.unref?.();
    this.child.once('exit', () => clearTimeout(timer));
  }
  onExit(code, signal) {
    if (this.exited && !this.current) return;
    this.exited = true;
    clearTimeout(this.idleTimer);
    if (this.adapter.sessions.get(this.cid) === this) this.adapter.sessions.delete(this.cid);
    const t = this.current;
    if (!t) return;
    const stderr = this.stderr ? this.stderr.lines.join('\n') : '';
    if (/No conversation found with session ID/i.test(stderr)) return this.finish({ lostSession: true });
    if (t.stopping) return this.finish({ result: { status: 'stopped' } });
    if (t.following) return this.finish(t.following);
    if (this.closing) return this.finish({ result: { status: 'stopped' } });
    const err = this.spawnError;
    if (err && err.code === 'ENOENT') return this.finish({ result: { status: 'error', error: { code: 'not-installed', detail: clip(err.message, 200) } } });
    const last = this.stderr ? this.stderr.last() : '';
    const detail = clip(last || (err && err.message) || `Claude Code exited (${signal || code})`, 200);
    this.finish({ result: { status: 'error', error: { code: this.initSeen ? 'protocol' : 'spawn-failed', detail } } });
  }
  onMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    try { this.handle(msg); } catch (err) { this.log(`claude: could not handle ${msg.type}`, err); }
  }
  handle(msg) {
    const t = this.current;
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') {
          this.initSeen = true;
          if (msg.session_id && t && !this.persisted) {
            this.persisted = true; this.sessionId = msg.session_id;
            t.turn.setProvider({ sessionId: msg.session_id });
          }
          const rukoo = Array.isArray(msg.mcp_servers) && msg.mcp_servers.find((m) => m.name === 'rukoo');
          if (rukoo && rukoo.status === 'failed') this.log('claude: the rukoo MCP server failed to connect');
        }
        return;
      case 'rate_limit_event': this.adapter.rateLimit = msg.rate_limit_info || null; return;
      case 'stream_event': if (t && !msg.parent_tool_use_id) this.onStream(t, msg.event || {}); return;
      case 'assistant': if (t && !msg.parent_tool_use_id) this.onAssistant(t, msg.message || {}); return;
      case 'user':
        if (t && msg.isReplay) this.onReplay(t, msg.message || {}); else if (t && !msg.parent_tool_use_id) this.onToolResults(t, msg.message || {});
        return;
      case 'result': if (t) this.onResult(t, msg); return;
      case 'control_request': this.onControl(t, msg); return;
      case 'control_cancel_request': this.onCancel(t, msg.request_id); return;
      default: return;
    }
  }
  onStream(t, ev) {
    const emit = (e) => t.turn.emit(e);
    if (ev.type === 'message_start') {
      t.blocks = {}; t.message = (ev.message && ev.message.id) || null;
    } else if (ev.type === 'content_block_start') {
      const block = ev.content_block || {};
      t.blocks[ev.index] = { type: block.type, id: block.id };
      if (isThinking(block.type)) emit({ type: 'thinking', delta: '' });
      else if (isToolUse(block.type)) { // Its input (the chip's preview) streams in after this; give it a moment before showing the chip.
        if (block.id && !t.open.has(block.id) && !t.waiting.has(block.id)) {
          const timer = setTimeout(() => this.startTool(t, block.id, block.name, ''), INPUT_WAIT);
          t.waiting.set(block.id, { name: block.name || 'tool', timer });
        }
      } else if (block.tool_use_id && /_tool_result$/.test(block.type || '')) { this.endTool(t, block.tool_use_id, Boolean(block.is_error)); }
    } else if (ev.type === 'content_block_delta') {
      const delta = ev.delta || {};
      if (delta.type === 'text_delta' && delta.text) {
        if (t.message) t.textSeen.add(t.message);
        emit({ type: 'text', delta: delta.text });
      } else if (delta.type === 'thinking_delta' && delta.thinking) emit({ type: 'thinking', delta: delta.thinking });
    } else if (ev.type === 'content_block_stop' && t.blocks[ev.index] && isThinking(t.blocks[ev.index].type)) emit({ type: 'thinking-done' });
  }
  onAssistant(t, message) {
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (isToolUse(block.type)) {
        if (!block.id) continue;
        const detail = toolDetail(block.input);
        if (t.open.has(block.id)) t.late.set(block.id, detail); else this.startTool(t, block.id, block.name, detail);
      } else if (block.type === 'text' && block.text && message.id && !t.textSeen.has(message.id)) {
        t.textSeen.add(message.id); t.turn.emit({ type: 'text', delta: block.text });
      }
    }
  }
  onToolResults(t, message) {
    if (!Array.isArray(message.content)) return;
    for (const block of message.content) if (block && block.type === 'tool_result' && block.tool_use_id) this.endTool(t, block.tool_use_id, Boolean(block.is_error));
  }
  startTool(t, key, name, detail) {
    const waiting = t.waiting.get(key);
    if (waiting) clearTimeout(waiting.timer);
    t.waiting.delete(key);
    if (t.open.has(key) || this.current !== t) return;
    t.open.add(key);
    t.turn.emit({ type: 'tool-start', key, name: name || (waiting && waiting.name) || 'tool', detail });
  }
  endTool(t, key, error) {
    if (t.waiting.has(key)) this.startTool(t, key, null, '');
    if (!t.open.has(key)) return;
    t.open.delete(key);
    const end = { type: 'tool-end', key, error };
    if (t.late.get(key)) end.detail = t.late.get(key);
    t.turn.emit(end);
  }
  onResult(t, msg) {
    if (typeof msg.total_cost_usd === 'number' || msg.usage) t.turn.emit({ type: 'usage', costUsd: msg.total_cost_usd, usage: msg.usage });
    const stderr = this.stderr ? this.stderr.lines.join('\n') : '';
    if (msg.subtype === 'success' && !msg.is_error) return this.end(t, { result: { status: 'done' } });
    if (/^aborted/.test(String(msg.terminal_reason || '')) || (t.stopping && msg.subtype === 'error_during_execution')) return this.finish({ result: { status: 'stopped' } });
    const errors = JSON.stringify(msg.errors || '');
    if (msg.num_turns === 0 && /No conversation found/i.test(errors + stderr)) return this.finish({ lostSession: true });
    const error = resultError(msg, this.stderr && this.stderr.last());
    t.turn.emit({ type: 'error', code: error.code, detail: error.detail });
    this.end(t, { result: { status: 'error', error } });
  }
  respond(requestId, response) { writeJson(this.child, { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }); }
  onControl(t, msg) {
    const request = msg.request || {};
    const requestId = msg.request_id;
    if (request.subtype !== 'can_use_tool') {
      writeJson(this.child, { type: 'control_response', response: { subtype: 'error', request_id: requestId, error: `Rukoo does not support ${request.subtype}` } });
      return;
    }
    if (!t) return this.respond(requestId, { behavior: 'deny', message: DENIED });
    const tool = toolKind(String(request.tool_name || 'tool'));
    const description = typeof request.description === 'string' ? request.description : '';
    const fields = approvalFields(request.input, description);
    const promise = t.turn.approve({
      title: approvalTitle('Claude', tool, request.display_name || request.tool_name), detail: clip(echoFree(description, fields), 2000), fields, tool,
      choices: [{ id: 'allow', label: 'Allow', kind: 'primary' }, { id: 'deny', label: 'Deny', kind: 'danger' }], key: requestId });
    const pending = { promise, cancelled: false }; t.approvals.set(requestId, pending);
    Promise.resolve(promise).catch(() => 'cancel').then((choice) => {
      t.approvals.delete(requestId);
      if (pending.cancelled || this.exited) return;
      this.respond(requestId, choice === 'allow' ? { behavior: 'allow', updatedInput: request.input || {} } : { behavior: 'deny', message: DENIED });
    });
  }
  onCancel(t, requestId) {
    const pending = t && t.approvals.get(requestId);
    if (!pending) return;
    pending.cancelled = true;
    const itemId = (pending.promise && pending.promise.itemId) || requestId;
    const hub = this.adapter.hub;
    if (hub && typeof hub.expireApproval === 'function') hub.expireApproval(this.cid, itemId);
  }
}
module.exports = { ClaudeAdapter, toolDetail, approvalFields, toolKind, userContent };
