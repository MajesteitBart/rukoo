'use strict'; // Codex via `codex app-server`: one process for every Codex chat. The MCP token goes in its environment, never in a rollout file.
const fs = require('fs'), os = require('os'), path = require('path');
const { untag, imageLabel } = require('./context');
const { cliSettings, cliVersion, turnChoice, runAdapterTurn, AgentError, clip, logger, resolveExe, cleanEnv, start, readJsonLines, tail, killTree, writeJson, WINDOWS, humanize, fieldText, inputField, approvalTitle } = require('./proc');
const EXE_TTL = 30000, STOP_WAIT = 10000, START_WAIT = 30000, IDLE_WAIT_MS = 10 * 60 * 1000, STEER_TIMEOUT = 15000;
const ESCALATE = 'When the sandbox blocks a command you need (writing files, network access), request escalated permissions so the user can approve it in Rukoo.';
let appVersion = '0.0.0'; try { appVersion = require('../../../package.json').version || appVersion; } catch {}
const oneLine = (text) => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
const missing = (s) => (s.exe ? `Not found: ${clip(s.exe, 150)}` : 'Codex is not installed');
const homeExe = (adapter) => (WINDOWS ? adapter.npmExe() : path.join(os.homedir(), '.local', 'bin', 'codex'));
const field = (key, label, value) => ({ key, label, value }), aborted = (turn) => Boolean(turn.signal && turn.signal.aborted);
const stoppedOr = (run, error) => (run.stopping ? { status: 'stopped' } : { status: 'error', error });
function unquote(inner, powershell) { // Unquoted only when it is exactly one quoted string: the approval card must not read differently from what runs.
  let m;
  if (powershell) {
    if ((m = /^'((?:[^']|'')*)'$/.exec(inner))) return m[1].replace(/''/g, "'");
    if ((m = /^"((?:[^"`]|""|`[\s\S])*)"$/.exec(inner))) return m[1].replace(/""|`"/g, '"');
  } else if ((m = /^'((?:[^']|'\\'')*)'$/.exec(inner))) return m[1].replace(/'\\''/g, "'");
  else if ((m = /^"((?:[^"\\]|\\[\s\S])*)"$/.exec(inner))) return m[1].replace(/\\(["\\$`])/g, '$1');
  return inner;
}
function stripShell(command) {
  const c = String(command || '').trim();
  const ps = c.match(/^(?:"[^"]*?(?:powershell|pwsh)(?:\.exe)?"|\S*?(?:powershell|pwsh)(?:\.exe)?)\s+(?:-(?:NoProfile|NoLogo|NonInteractive)\s+)*-(?:Command|c)\s+([\s\S]+)$/i);
  const sh = !ps && c.match(/^(?:\S*\/)?(?:bash|sh|zsh)\s+-l?c\s+([\s\S]+)$/);
  return !ps && !sh ? c : unquote((ps || sh)[1].trim(), Boolean(ps));
}
function commandText(actions, command) {
  const parsed = (Array.isArray(actions) ? actions : []).map((a) => a && a.command).filter(Boolean);
  return parsed.length ? parsed.join('; ') : stripShell(command);
}
function argDetail(args) {
  if (!args || typeof args !== 'object') return typeof args === 'string' ? clip(oneLine(untag(args)), 200) : '';
  const text = (v) => typeof v === 'string' && v.trim();
  for (const key of ['query', 'message_id', 'command', 'path', 'url', 'title', 'subject']) if (text(args[key])) return clip(oneLine(untag(args[key])), 200);
  for (const [key, value] of Object.entries(args)) if (key !== 'conversation_id' && text(value)) return clip(oneLine(untag(value)), 200);
  return '';
}
const changePaths = (item) => (Array.isArray(item.changes) ? item.changes.map((c) => c && c.path).filter(Boolean) : []);
const changeName = (c) => (c.kind && c.kind.move_path ? `${c.path} → ${c.kind.move_path}` : String(c.path));
const VERBS = { add: 'Add', delete: 'Delete', update: 'Update' };
function patchText(changes) {
  if (!changes.some((c) => typeof c.diff === 'string' && c.diff)) return '';
  return changes.map((c) => {
    const type = (c.kind && c.kind.type) || 'update';
    const diff = typeof c.diff === 'string' ? c.diff.replace(/\n+$/, '') : '';
    return changes.length === 1 && type === 'update' ? diff : `*** ${VERBS[type] || 'Update'} File: ${changeName(c)}` + (diff ? `\n${diff}` : '');
  }).join('\n');
}
function toolOf(item) {
  switch (item.type) {
    case 'commandExecution': return { name: 'shell', detail: clip(oneLine(commandText(item.commandActions, item.command)), 200) };
    case 'mcpToolCall': return { name: `mcp__${item.server}__${item.tool}`, detail: argDetail(item.arguments) };
    case 'webSearch': return { name: 'web_search', detail: clip(oneLine(item.query || (item.action || {}).query || (item.action || {}).url || ''), 200) };
    case 'fileChange': return { name: 'apply_patch', detail: clip(changePaths(item).join(', '), 200) };
    case 'dynamicToolCall': return { name: item.namespace ? `${item.namespace}__${item.tool}` : String(item.tool || 'tool'), detail: argDetail(item.arguments) };
    case 'collabAgentToolCall': return { name: 'subagent', detail: clip(oneLine(item.prompt || item.tool || ''), 200) };
    case 'subAgentActivity': return { name: 'subagent', detail: clip(oneLine(item.agentPath || item.kind || ''), 200) };
    case 'imageGeneration': return { name: 'image_generation', detail: '' };
    default: return null;
  }
}
function toolFailed(item) {
  if ((item.type === 'dynamicToolCall' && item.success === false) || (item.type === 'mcpToolCall' && item.error)) return true;
  return item.status === 'failed' || item.status === 'declined';
}
function turnError(error) {
  const info = error && error.codexErrorInfo;
  const kind = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : '';
  const detail = clip(oneLine((error && error.message) || kind || 'Codex reported an error'), 200);
  if (kind === 'usageLimitExceeded' || kind === 'rateLimitExceeded' || kind === 'serverOverloaded') return { code: 'rate-limited', detail };
  if (kind === 'unauthorized') return { code: 'unauthorized', detail };
  return { code: /ConnectionFailed|Disconnected|TooManyFailedAttempts/.test(kind) ? 'offline' : 'unknown', detail };
}
function turnInput(turn) {
  const input = [{ type: 'text', text: turn.input, text_elements: [] }];
  const images = (Array.isArray(turn.files) ? turn.files : []).filter((f) => f.kind === 'image' && f.inline && f.path);
  return input.concat(images.flatMap((f) => [{ type: 'text', text: imageLabel(f), text_elements: [] }, { type: 'localImage', path: f.path }]));
}
const decision = (choice) => ({ decision: choice === 'accept' || choice === 'acceptForSession' || choice === 'cancel' ? choice : 'decline' });
const APPROVE_CHOICES = [{ id: 'accept', label: 'Allow', kind: 'primary' }, { id: 'acceptForSession', label: 'Allow for this chat', kind: 'default' }, { id: 'decline', label: 'Deny', kind: 'danger' }];
async function exeFor(adapter, s) {
  if (!s.enabled) throw new AgentError('disabled', 'Codex is turned off');
  const exe = await adapter.exe();
  if (!exe) throw new AgentError('not-installed', missing(s));
  return exe;
}
async function readyServer(adapter) {
  const s = adapter.settings();
  const exe = await exeFor(adapter, s);
  if (adapter.starting) await adapter.starting.catch(() => {});
  const server = adapter.server && !adapter.server.exited ? adapter.server : await adapter.ensureServer(exe, { conversation: null, mcp: null }, s);
  if (!server) throw new AgentError('busy', 'Codex is restarting');
  return server;
}
class CodexAdapter {
  constructor({ id = 'codex', config, hub, log, paths, launchArgs = [], stopWait = STOP_WAIT, startWait = START_WAIT } = {}) {
    Object.assign(this, { id, config: typeof config === 'function' ? config : () => config || {}, hub: hub || null, log: logger(log), paths: paths || {}, launchArgs, stopWait, startWait });
    Object.assign(this, { server: null, starting: null, exeCache: null, versions: new Map(), runs: new Map(), busy: 0, disposed: false });
  }
  settings() { return cliSettings(this.config()); }
  withChoice(s, turn) { return turnChoice(s, turn, String(turn?.effort || '').trim()); }
  async models() {
    const server = await readyServer(this);
    const found = []; let cursor = null;
    for (let page = 0; page < 5; page++) {
      const res = await server.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }, 15000);
      found.push(...(res && Array.isArray(res.data) ? res.data : []));
      if (!(cursor = res && res.nextCursor)) break;
    }
    const models = found.filter((m) => m && !m.hidden && typeof (m.model || m.id) === 'string').map((m) => ({
      id: String(m.model || m.id), label: String(m.displayName || m.model || m.id),
      efforts: (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : []).map((e) => e && String(e.reasoningEffort || '')).filter(Boolean),
      defaultEffort: typeof m.defaultReasoningEffort === 'string' ? m.defaultReasoningEffort : '' }));
    const common = models.length ? models.reduce((acc, m) => acc.filter((e) => m.efforts.includes(e)), models[0].efforts) : [];
    return { models, efforts: common, custom: [] };
  }
  async skills() {
    const server = await readyServer(this);
    const cwd = this.workspace();
    const res = await server.request('skills/list', { cwds: [cwd] }, 15000);
    const entries = res && Array.isArray(res.data) ? res.data : [];
    const entry = entries.find((e) => e && e.cwd === cwd);
    const found = entry ? entry.skills : entries.flatMap((e) => (e && Array.isArray(e.skills) ? e.skills : []));
    return (Array.isArray(found) ? found : []).filter((k) => k && k.enabled !== false).map((k) => ({ name: k.name,
      description: k.shortDescription || (k.interface && k.interface.shortDescription) || k.description || '',
      scope: typeof k.scope === 'string' ? k.scope : '' }));
  }
  npmExe() { // The native binary inside the global npm package; its codex.cmd/.ps1 shims would need a shell.
    if (!WINDOWS) return null;
    const npm = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@openai', 'codex');
    const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
    const pkg = process.arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64';
    return path.join(npm, 'node_modules', '@openai', pkg, 'vendor', triple, 'bin', 'codex.exe');
  }
  async exe() {
    const { exe } = this.settings();
    if (this.exeCache && this.exeCache.configured === exe && Date.now() - this.exeCache.at < EXE_TTL) return this.exeCache.value;
    const value = await resolveExe(exe ? [exe] : [homeExe(this)], exe ? null : WINDOWS ? 'codex.exe' : 'codex');
    this.exeCache = { configured: exe, at: Date.now(), value };
    return value;
  }
  version(exe) { return cliVersion(this.versions, exe); }
  invalidate() { this.exeCache = null; }
  defaultExe() {
    if (this.exeCache && !this.exeCache.configured && this.exeCache.value) return this.exeCache.value;
    const file = homeExe(this);
    return file && fs.existsSync(file) ? file : '';
  }
  configChanged() {
    this.invalidate();
    const exe = this.settings().exe;
    if (this.server && !this.server.exited && this.busy === 0 && exe && exe !== this.server.exe) this.server.close();
  }
  async status({ force = false } = {}) {
    if (force) this.invalidate();
    const s = this.settings();
    if (!s.enabled) return { state: 'disabled', detail: '' };
    const exe = await this.exe();
    if (!exe) return { state: 'missing', detail: missing(s) };
    const version = await this.version(exe);
    return { state: 'ready', detail: version ? `Codex ${version}` : 'Codex' };
  }
  workspace() {
    const dir = this.paths.workspace || path.join(os.tmpdir(), 'rukoo-agent-workspace');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  async runTurn(turn) { return runAdapterTurn(this, turn, 'codex'); }
  async turn(turn) {
    const s = this.withChoice(this.settings(), turn);
    const exe = await exeFor(this, s);
    if (aborted(turn)) return { status: 'stopped' };
    const server = await this.ensureServer(exe, turn, s);
    if (!server || aborted(turn)) return { status: 'stopped' };
    this.busy++;
    try {
      const threadId = await this.ensureThread(server, turn, s);
      if (aborted(turn)) return { status: 'stopped' };
      const run = new Run(this, server, turn, threadId); this.runs.set(threadId, run);
      try {
        const params = { threadId, input: turnInput(turn) };
        const loaded = server.threads.get(threadId);
        let next = null;
        if (loaded && (loaded.access !== s.access || loaded.model !== s.model || loaded.effort !== s.effort)) {
          if (loaded.access !== s.access || loaded.model !== s.model) { Object.assign(params, this.policy(s).turn); if (s.model) params.model = s.model; }
          if (s.effort) params.effort = s.effort; // A cleared model or effort has no override: the thread keeps the old one until ensureServer reloads it.
          next = { ...loaded, access: s.access, model: s.model || loaded.model, effort: s.effort || loaded.effort };
        }
        server.request('turn/start', params, this.startWait).then((res) => {
          if (next && server.threads.has(threadId)) server.threads.set(threadId, next); // Only now Codex has the overrides: a refused start sends them again.
          run.started(res && res.turn && res.turn.id);
        }).catch((err) => {
          if (run.ended) return;
          const detail = clip(err.message, 200);
          if (err.code === 'timeout' && !server.exited) { // No answer in time: Codex may have started the turn anyway, where Rukoo cannot follow or stop it.
            this.log('codex: turn/start got no answer; ending the app-server');
            return this.endServer(run, stoppedOr(run, { code: 'timeout', detail }), 'Codex was restarted because another chat did not start in time');
          }
          run.finish({ status: 'error', error: { code: 'protocol', detail } });
        });
        return await run.done;
      } finally { if (this.runs.get(threadId) === run) this.runs.delete(threadId); }
    } finally { this.busy--; }
  }
  async steer(turn, { id, input, files }) { // turn/steer needs the turn's id, so this waits until Codex has started the turn (verified with 0.165).
    const end = Date.now() + this.startWait;
    for (;;) {
      const run = [...this.runs.values()].find((r) => r.turn === turn);
      if (run && (run.ended || run.stopping)) return false;
      if (run && run.turnId) return run.steer({ id, input, files });
      if (this.disposed || aborted(turn) || (typeof turn.isOpen === 'function' && !turn.isOpen()) || Date.now() > end) return false;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  policy(s) {
    if (s.access === 'full') return { thread: { approvalPolicy: 'never', sandbox: 'danger-full-access' }, turn: { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } } };
    return { thread: { approvalPolicy: 'on-request', sandbox: 'read-only' }, turn: { approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess: false } } };
  }
  threadState(turn, s) { return { access: s.access, model: s.model, effort: '', url: (turn.mcp && turn.mcp.url) || '' }; }
  reloadNeeded(server, turn, s) { // A loaded thread ignores new config: another MCP address, or a model or effort no longer named, needs a new app-server.
    const known = turn.conversation && turn.conversation.provider && turn.conversation.provider.threadId;
    const loaded = known ? server.threads.get(known) : null;
    return !!loaded && (loaded.url !== ((turn.mcp && turn.mcp.url) || '') || Boolean(loaded.model && !s.model) || Boolean(loaded.effort && !s.effort));
  }
  threadParams(turn, s) {
    const instructions = [turn.instructions || '', s.access === 'full' ? '' : ESCALATE].filter(Boolean).join('\n\n');
    const url = turn.mcp && turn.mcp.url;
    // config is sent on every start and resume; notify: [] keeps the user's turn-ended hook from firing for Rukoo's turns.
    const params = { cwd: this.workspace(), ...this.policy(s).thread, developerInstructions: instructions, config: { notify: [] } };
    if (url) params.config.mcp_servers = { rukoo: { url, bearer_token_env_var: 'RUKOO_MCP_TOKEN', default_tools_approval_mode: 'approve', tool_timeout_sec: 120, startup_timeout_sec: 20 } };
    if (s.model) params.model = s.model;
    return params;
  }
  async ensureServer(exe, turn, s = this.settings()) {
    if (this.starting) await this.starting.catch(() => {});
    if (this.disposed || aborted(turn)) return null; // A start that failed while the turn waited (dispose() closed it) must not start another one.
    const server = this.server && !this.server.exited ? this.server : null;
    if (server && server.exe === exe && !this.reloadNeeded(server, turn, s)) return server;
    if (server && this.busy > 0) return (await this.whenIdle(turn.signal)) ? this.ensureServer(exe, turn, this.withChoice(this.settings(), turn)) : null;
    if (server) server.close();
    if (!this.starting) this.starting = this.startServer(exe, turn).finally(() => { this.starting = null; });
    return this.starting;
  }
  async whenIdle(signal, limitMs = IDLE_WAIT_MS) {
    const end = Date.now() + limitMs;
    while (this.busy > 0) {
      if (signal && signal.aborted) return false;
      if (Date.now() > end) throw new AgentError('busy', 'Codex restarts with the new settings once the other Codex chat finishes. Try again then.');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return !(signal && signal.aborted);
  }
  async startServer(exe, turn) {
    const hub = this.hub; // One token for the whole process; Rukoo maps calls to conversations through _meta.threadId.
    const token = hub && typeof hub.issueToken === 'function' ? hub.issueToken({ agent: this.id, conversationId: null }) : turn.mcp && turn.mcp.token;
    const server = new AppServer(this, exe, token);
    server.start({ cwd: this.workspace(), env: cleanEnv({ RUKOO_MCP_TOKEN: token }) });
    this.server = server;
    try {
      const capabilities = { experimentalApi: false, optOutNotificationMethods: ['remoteControl/status/changed', 'account/rateLimits/updated'] };
      await server.request('initialize', { clientInfo: { name: 'rukoo', title: 'Rukoo Mail', version: appVersion }, capabilities }, 20000);
      server.notify('initialized');
    } catch (err) {
      server.close();
      if (this.server === server) this.server = null;
      if (this.disposed) return null;
      throw err instanceof AgentError ? err : new AgentError('spawn-failed', clip(err.message, 200));
    }
    return this.disposed ? null : server; // dispose() closed this server while initialize was out, but the answer came in before the process died.
  }
  async ensureThread(server, turn, s) {
    const cid = turn.conversation.id;
    const known = turn.conversation.provider && turn.conversation.provider.threadId;
    const map = (threadId) => { if (this.hub && typeof this.hub.mapThread === 'function') this.hub.mapThread(threadId, cid); };
    if (known && server.threads.has(known)) { map(known); return known; }
    const params = this.threadParams(turn, s);
    let lost = false;
    if (known) {
      try {
        await server.request('thread/resume', { threadId: known, excludeTurns: true, ...params }, 60000);
        server.threads.set(known, this.threadState(turn, s));
        map(known); return known;
      } catch (err) {
        if (server.exited) throw new AgentError('spawn-failed', clip(err.message, 200));
        this.log(`codex: could not resume thread ${known}: ${err.message}`);
        lost = true;
      }
    }
    let res;
    try { res = await server.request('thread/start', params, 60000); } catch (err) { throw new AgentError(server.exited ? 'spawn-failed' : 'protocol', clip(err.message, 200)); }
    const threadId = res && res.thread && res.thread.id;
    if (!threadId) throw new AgentError('protocol', 'Codex did not return a thread id');
    server.threads.set(threadId, this.threadState(turn, s));
    turn.setProvider({ threadId }); map(threadId);
    if (lost) {
      turn.emit({ type: 'notice', tone: 'info', code: 'new-thread', text: 'Codex started a new thread' });
      if (typeof turn.startOver === 'function') await turn.startOver();
    }
    return threadId;
  }
  onServerExit(server, detail) {
    if (this.server === server) this.server = null;
    for (const run of [...this.runs.values()]) if (run.server === server) run.finish(stoppedOr(run, { code: 'spawn-failed', detail }));
    this.revoke(server);
  }
  revoke(server) {
    const hub = this.hub;
    if (!server.token || server.revoked || !hub || typeof hub.revokeToken !== 'function') return;
    server.revoked = true; hub.revokeToken(server.token);
  }
  forceStop(run) { // A stopped turn Codex did not end in time: kill the app-server with every command it runs, so nothing goes on behind Stopped.
    if (run.ended) return;
    this.log('codex: a stopped turn did not end in time; ending the app-server');
    this.endServer(run, { status: 'stopped' }, 'Codex was restarted to stop another chat');
  }
  endServer(run, outcome, why) {
    const server = run.server;
    run.finish(outcome);
    if (server.exited) return;
    for (const other of [...this.runs.values()]) if (other.server === server && !other.ended) other.finish(stoppedOr(other, { code: 'unknown', detail: why }));
    server.kill();
  }
  async dispose() {
    this.disposed = true; // First, so a turn on its way to ensureServer() cannot start an app-server after this.
    for (const run of [...this.runs.values()]) run.finish({ status: 'stopped' });
    const closing = this.server ? this.server.close() : null;
    this.server = null;
    await closing;
  }
}
class AppServer {
  constructor(adapter, exe, token) {
    Object.assign(this, { adapter, log: adapter.log, exe, token, child: null, exited: false, nextId: 1, pending: new Map(), threads: new Map() });
  }
  start(options) {
    let child;
    try {
      child = start(this.exe, [...this.adapter.launchArgs, 'app-server'], options);
    } catch (err) { this.exited = true; throw new AgentError(err.code === 'ENOENT' ? 'not-installed' : 'spawn-failed', clip(err.message, 200)); }
    this.child = child;
    this.stderr = tail(child.stderr);
    child.stdout.on('error', () => {});
    readJsonLines(child.stdout, (msg) => this.onMessage(msg), (line) => this.log(`codex: ${clip(line, 200)}`));
    child.on('error', (err) => this.onExit(err.code === 'ENOENT' ? 'not-installed' : 'spawn-failed', clip(err.message, 200)));
    child.on('exit', (code, signal) => this.onExit('spawn-failed', clip(this.stderr.last() || `Codex exited (${signal || code})`, 200)));
  }
  request(method, params, timeout = 30000) {
    if (this.exited) return Promise.reject(new AgentError('spawn-failed', 'Codex is not running'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id); reject(new AgentError('timeout', `Codex did not answer ${method} within ${timeout / 1000} s`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      if (writeJson(this.child, { id, method, params })) return;
      clearTimeout(timer); this.pending.delete(id);
      reject(new AgentError('spawn-failed', 'Codex is not accepting input'));
    });
  }
  notify(method, params) { writeJson(this.child, params === undefined ? { method } : { method, params }); }
  respond(id, result) { writeJson(this.child, { id, result }); }
  respondError(id, code, message) { writeJson(this.child, { id, error: { code, message } }); }
  onMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    try {
      if (msg.id !== undefined && typeof msg.method === 'string') return this.onRequest(msg);
      if (msg.id !== undefined) return this.onResponse(msg);
      if (typeof msg.method === 'string') return this.onNotification(msg.method, msg.params || {});
    } catch (err) { this.log(`codex: could not handle ${msg.method || 'a response'}`, err); }
  }
  onResponse(msg) {
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    this.pending.delete(msg.id); clearTimeout(pending.timer);
    if (msg.error) pending.reject(Object.assign(new Error(msg.error.message || `${pending.method} failed`), { rpcCode: msg.error.code }));
    else pending.resolve(msg.result);
  }
  runFor(params) {
    const run = params && params.threadId ? this.adapter.runs.get(params.threadId) : null;
    return run && run.server === this ? run : null;
  }
  onNotification(method, params) {
    const run = this.runFor(params);
    if (method === 'mcpServer/startupStatus/updated' && params.name === 'rukoo' && params.status === 'failed') this.log(`codex: the rukoo MCP server failed to start: ${clip(params.error || '', 200)}`);
    if (run) run.onNotification(method, params);
  }
  onRequest(msg) {
    const run = this.runFor(msg.params);
    if (run) return run.onRequest(msg.id, msg.method, msg.params || {});
    if (msg.method === 'item/commandExecution/requestApproval' || msg.method === 'item/fileChange/requestApproval') return this.respond(msg.id, { decision: 'cancel' });
    if (msg.method === 'mcpServer/elicitation/request') return this.respond(msg.id, { action: 'cancel', content: null, _meta: null });
    if (msg.method === 'item/permissions/requestApproval') return this.respond(msg.id, { permissions: {}, scope: 'turn' });
    this.respondError(msg.id, -32601, `Rukoo does not handle ${msg.method}`);
  }
  onExit(code, detail) {
    if (this.exited) return;
    this.exited = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new AgentError(code, detail)); }
    this.pending.clear();
    this.adapter.onServerExit(this, detail);
  }
  kill() {
    if (!this.child || this.exited) return;
    if (this.adapter.server === this) this.adapter.server = null;
    this.adapter.revoke(this); killTree(this.child);
  }
  close() { if (!this.child || this.exited) return Promise.resolve(); try { this.child.stdin.end(); } catch {} return killTree(this.child); }
}
class Run {
  constructor(adapter, server, turn, threadId) {
    Object.assign(this, { adapter, server, turn, threadId, turnId: null, items: new Map(), open: new Set(), thinking: new Set(), approvals: new Map() });
    Object.assign(this, { stopping: false, errored: false, ended: false, steers: [], userSeen: new Set(), ownSeen: false });
    this.done = new Promise((resolve) => { this.resolve = resolve; });
    this.onAbort = () => this.stop();
    if (turn.signal) turn.signal.addEventListener('abort', this.onAbort, { once: true });
  }
  emit(event) { if (!this.ended) this.turn.emit(event); }
  started(turnId) { if (turnId && !this.turnId) this.turnId = turnId; if (this.stopping) this.interrupt(); }
  stop() {
    if (this.ended || this.stopping) return;
    this.stopping = true;
    if (this.turnId) this.interrupt();
    this.stopTimer = setTimeout(() => this.adapter.forceStop(this), this.adapter.stopWait);
  }
  async steer({ id, input, files }) {
    if (this.ended || this.stopping || this.server.exited) return false;
    const entry = { id };
    this.steers.push(entry); // Before the request: the userMessage item can come before its answer.
    try {
      await this.server.request('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input: turnInput({ input, files }), clientUserMessageId: id }, STEER_TIMEOUT);
      return true;
    } catch (err) {
      this.adapter.log(`codex: turn/steer refused: ${err.message}`);
      const at = this.steers.indexOf(entry); if (at >= 0) this.steers.splice(at, 1);
      return false;
    }
  }
  userMessage(item) {
    if (!item.id || this.userSeen.has(item.id)) return;
    this.userSeen.add(item.id);
    const at = item.clientId ? this.steers.findIndex((s) => s.id === item.clientId) : -1;
    const own = at < 0 && !this.ownSeen; this.ownSeen = true;
    if (own || !this.steers.length || (at < 0 && item.clientId)) return;
    const [s] = this.steers.splice(at < 0 ? 0 : at, 1);
    if (typeof this.turn.steered === 'function') this.turn.steered(s.id);
  }
  interrupt() {
    if (this.interrupted || !this.turnId) return;
    this.interrupted = true;
    this.server.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }, 10000).catch((err) => this.adapter.log(`codex: interrupt failed: ${err.message}`));
  }
  finish(outcome) {
    if (this.ended) return;
    for (const key of this.open) this.turn.emit({ type: 'tool-end', key, error: false });
    if (this.thinking.size) this.turn.emit({ type: 'thinking-done' });
    this.open.clear(); this.thinking.clear();
    this.ended = true;
    clearTimeout(this.stopTimer);
    if (this.turn.signal) this.turn.signal.removeEventListener('abort', this.onAbort);
    this.resolve(outcome);
  }
  onNotification(method, p) {
    if (this.ended) return;
    if (p.turnId && this.turnId && p.turnId !== this.turnId && method !== 'turn/completed') return;
    switch (method) {
      case 'turn/started': return this.started(p.turn && p.turn.id);
      case 'item/started': return this.itemStarted(p.item || {});
      case 'item/completed': return this.itemCompleted(p.item || {});
      case 'item/agentMessage/delta': {
        const entry = this.items.get(p.itemId) || this.track({ id: p.itemId, type: 'agentMessage', phase: null });
        if (typeof p.delta !== 'string' || !p.delta) return;
        if (entry.phase === 'commentary') entry.text += p.delta; else { entry.streamed = true; this.emit({ type: 'text', delta: p.delta }); }
        return;
      }
      case 'item/reasoning/summaryPartAdded': if (p.summaryIndex > 0) this.emit({ type: 'thinking', delta: '\n\n' }); return;
      case 'item/reasoning/summaryTextDelta': if (p.delta) { this.thinking.add(p.itemId); this.emit({ type: 'thinking', delta: p.delta }); } return;
      case 'thread/tokenUsage/updated': if (p.tokenUsage && p.tokenUsage.last) this.emit({ type: 'usage', ...p.tokenUsage.last }); return;
      case 'error':
        if (p.willRetry) return;
        this.errored = true; this.lastError = turnError(p.error);
        this.emit({ type: 'error', code: this.lastError.code, detail: this.lastError.detail });
        return;
      case 'serverRequest/resolved': { const pending = this.approvals.get(String(p.requestId)); if (pending) this.expire(pending); return; }
      case 'turn/completed': return this.completed(p.turn || {});
      default: return;
    }
  }
  track(item) {
    const entry = { type: item.type, phase: item.phase || null, text: '', streamed: false, item };
    this.items.set(item.id, entry);
    return entry;
  }
  itemStarted(item) {
    if (!item.id) return;
    if (item.type === 'userMessage') return this.userMessage(item);
    const entry = this.track(item);
    if (item.type === 'reasoning') { this.thinking.add(item.id); this.emit({ type: 'thinking', delta: '' }); return; }
    const tool = toolOf(item);
    if (!tool) return;
    entry.tool = true; this.open.add(item.id);
    this.emit({ type: 'tool-start', key: item.id, name: tool.name, detail: tool.detail });
  }
  itemCompleted(item) {
    if (!item.id) return;
    if (item.type === 'userMessage') return this.userMessage(item);
    const entry = this.items.get(item.id) || this.track(item);
    if (item.type === 'agentMessage') {
      const phase = item.phase || entry.phase;
      const text = typeof item.text === 'string' ? item.text : entry.text;
      if (phase === 'commentary') {
        if (text.trim()) this.emit({ type: 'commentary', text: text.trim() });
      } else if (!entry.streamed && text) this.emit({ type: 'text', delta: text });
      return;
    }
    if (item.type === 'reasoning') { if (this.thinking.delete(item.id)) this.emit({ type: 'thinking-done' }); return; }
    const tool = toolOf(item);
    if (!tool) return;
    if (!this.open.has(item.id)) this.emit({ type: 'tool-start', key: item.id, name: tool.name, detail: tool.detail });
    this.open.delete(item.id);
    const end = { type: 'tool-end', key: item.id, error: toolFailed(item) };
    if (end.error && item.error && item.error.message) end.detail = clip(oneLine(item.error.message), 200);
    this.emit(end);
  }
  completed(turn) {
    if (turn.id && this.turnId && turn.id !== this.turnId) return;
    if (turn.status === 'completed') return this.finish({ status: 'done' });
    if (turn.status === 'interrupted') return this.finish({ status: 'stopped' });
    const error = turn.error ? turnError(turn.error) : this.lastError || { code: 'unknown', detail: 'The Codex turn failed' };
    if (!this.errored) this.emit({ type: 'error', code: error.code, detail: error.detail });
    this.finish({ status: 'error', error });
  }
  onRequest(id, method, p) {
    const reason = p.reason && field('reason', 'Reason', String(p.reason));
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        // The raw command: commandActions are Codex's summary for display and can leave out parts of a pipeline.
        const command = p.command ? stripShell(p.command) : commandText(p.commandActions, '');
        const network = p.networkApprovalContext && field('input', 'Network', fieldText(p.networkApprovalContext));
        const fields = [command && field('command', 'Command', command), p.cwd && field('folder', 'Folder', String(p.cwd)), network, reason].filter(Boolean);
        const tool = { name: 'shell', kind: 'command' };
        // Codex 0.160 honours acceptForSession and decline beyond availableDecisions; decline lets the model carry on, cancel ends the turn.
        const title = p.kind === 'writeStdin' ? 'Codex wants to send input to a command' : approvalTitle('Codex', tool);
        return this.ask(id, { title, detail: '', fields, tool, choices: APPROVE_CHOICES }, decision);
      }
      case 'item/fileChange/requestApproval': {
        const entry = this.items.get(p.itemId);
        const changes = entry && entry.item && Array.isArray(entry.item.changes) ? entry.item.changes.filter((c) => c && c.path) : [];
        const diff = patchText(changes);
        const files = changes.length && field('file', changes.length === 1 ? 'File' : 'Files', changes.map(changeName).join('\n'));
        const fields = [files, diff && field('diff', 'Changes', diff), p.grantRoot && field('folder', 'Folder', String(p.grantRoot)), reason].filter(Boolean);
        const tool = { name: 'apply_patch', kind: 'changeFiles' };
        return this.ask(id, { title: approvalTitle('Codex', tool), detail: '', fields, tool, choices: APPROVE_CHOICES }, decision);
      }
      case 'mcpServer/elicitation/request': {
        // Rukoo's own tools need no second question: Rukoo asks the user itself where it matters.
        if (p.serverName === 'rukoo') return this.server.respond(id, { action: 'accept', content: null, _meta: null });
        const meta = p._meta && typeof p._meta === 'object' ? p._meta : {};
        const server = String(p.serverName || '');
        const named = /run (?:tool )?"([^"]+)"/.exec(String(p.message || '')); // 'Allow linear to run tool "create_issue"?': the name is only in the message.
        const raw = named ? named[1] : '';
        const shown = String(meta.tool_title || raw);
        const tool = server ? { name: raw ? `mcp__${server}__${raw}` : `mcp__${server}`, kind: 'mcp', server, tool: shown } : { name: 'mcp', kind: 'other' };
        const fields = [];
        if (p.mode === 'url' && p.url) fields.push(field('url', 'URL', String(p.url)));
        const params = Array.isArray(meta.tool_params_display) ? meta.tool_params_display
          : meta.tool_params && typeof meta.tool_params === 'object' ? Object.entries(meta.tool_params).map(([name, value]) => ({ name, value })) : [];
        // Nothing the user allows may be left off the card; the hub folds long lists into one field.
        for (const param of params) {
          if (param && param.name) fields.push(inputField(String(param.name), param.value, param.display_name && param.display_name !== param.name ? String(param.display_name) : ''));
        }
        const choices = [{ id: 'accept', label: 'Allow', kind: 'primary' }, { id: 'decline', label: 'Deny', kind: 'danger' }];
        return this.ask(id, { title: approvalTitle('Codex', tool, shown || 'a tool'), detail: clip(p.message || '', 2000), fields, tool, choices },
          (choice) => ({ action: choice === 'accept' ? 'accept' : choice === 'cancel' ? 'cancel' : 'decline', content: null, _meta: null }));
      }
      case 'item/permissions/requestApproval': {
        const perms = p.permissions || {};
        const fields = [];
        const net = perms.network && typeof perms.network === 'object' ? perms.network : null; // Allow grants these as they are: the card shows all.
        if (net && Object.keys(net).some((k) => k !== 'enabled')) fields.push(field('input', 'Network', fieldText(net)));
        else if (net && net.enabled) fields.push(field('input', 'Network', 'Internet access'));
        for (const [name, value] of Object.entries(perms.fileSystem && typeof perms.fileSystem === 'object' ? perms.fileSystem : {})) {
          if (Array.isArray(value) && !value.length) continue;
          const label = name === 'read' ? 'Read' : name === 'write' ? 'Write' : humanize(name);
          fields.push(field('input', label, Array.isArray(value) && value.every((v) => typeof v === 'string') ? value.join('\n') : fieldText(value)));
        }
        if (reason) fields.push(reason);
        const granted = { ...(perms.network ? { network: perms.network } : {}), ...(perms.fileSystem ? { fileSystem: perms.fileSystem } : {}) };
        const tool = { name: 'permissions', kind: 'permissions' };
        const choices = [{ id: 'allow', label: 'Allow for this turn', kind: 'primary' }, { id: 'deny', label: 'Deny', kind: 'danger' }];
        return this.ask(id, { title: approvalTitle('Codex', tool), detail: '', fields, tool, choices }, (choice) => ({ permissions: choice === 'allow' ? granted : {}, scope: 'turn' }));
      }
      default: return this.server.respondError(id, -32601, `Rukoo does not handle ${method}`);
    }
  }
  ask(id, request, answer) {
    const promise = this.turn.approve({ ...request, key: `codex:${id}` });
    const pending = { promise, expired: false, id };
    this.approvals.set(String(id), pending);
    Promise.resolve(promise).catch(() => 'cancel').then((choice) => {
      this.approvals.delete(String(id));
      if (pending.expired || this.server.exited) return;
      this.server.respond(id, answer(choice || 'cancel'));
    });
  }
  expire(pending) {
    pending.expired = true;
    const itemId = (pending.promise && pending.promise.itemId) || `codex:${pending.id}`;
    const hub = this.adapter.hub;
    if (hub && typeof hub.expireApproval === 'function') hub.expireApproval(this.turn.conversation.id, itemId);
  }
}
module.exports = { CodexAdapter, stripShell, toolOf, argDetail };
