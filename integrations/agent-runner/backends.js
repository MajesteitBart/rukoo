'use strict';
// The agent runtimes a trigger can go to: runs (Hermes, Booper), openai (OpenClaw and others), claude, codex and command.
// Each run(prompt, { id, signal }) answers the reply text or throws a BackendError; every trigger is a fresh session.
const { spawn } = require('child_process');
const { bodyOf, readLimitedBody } = require('./rukoo');
const crypto = require('crypto'); const fs = require('fs');
const os = require('os'); const path = require('path');
const WINDOWS = process.platform === 'win32';
const DEFAULT_TIMEOUT = 600;
// What a process may write before the runner stops reading: far more than five messages.
const STDOUT_MAX = 1024 * 1024; const STDERR_MAX = 16 * 1024;
// The most of a server's answer the runner reads: a JSON answer, a streamed answer's text, an SSE line, an error body.
const JSON_MAX = 4 * 1024 * 1024; const ANSWER_MAX = STDOUT_MAX;
const SSE_LINE_MAX = 1024 * 1024; const ERROR_MAX = 64 * 1024;
// After a stop: how long a run's POST may still answer its id, and the stop request; together within runner.js STOP_GRACE.
const SUBMIT_GRACE = 1000; const STOP_REQUEST = 2500;
// A backend that couldn't answer: code in the runner's own words (README), and a message that can quote the backend.
class BackendError extends Error {
  constructor(message, code = 'backend', status = null) {
    super(message); this.code = code;
    if (Number.isSafeInteger(status)) this.status = status;
  }
}
const clip = (text, max = 300) => {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const causeOf = (err) => clip(err.cause ? err.cause.message || err.cause : err.message, 200);
const withTimeout = (ms, signal) => AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);
const sleep = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
});
// A secret from the config: key, else the variable keyEnv names.
function secret(config, env = process.env) {
  if (typeof config.key === 'string' && config.key.trim()) return config.key.trim();
  if (typeof config.keyEnv === 'string' && config.keyEnv.trim()) return String(env[config.keyEnv.trim()] || '').trim();
  return '';
}
function timeoutMs(config) { const n = Number(config.timeout); return (Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT) * 1000; }
// The URL of route under the url's path prefix (Hermes: /p/<name>/), without its query, fragment or credentials. Errors never quote the url (a token).
function endpoint(base, route) {
  let url;
  try { url = new URL(String(base || '').trim()); } catch { throw new BackendError('The backend\'s "url" is not an address', 'config'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BackendError('The backend\'s "url" must start with http:// or https://', 'config');
  const prefix = url.pathname.replace(/\/+$/, '');
  if (prefix.startsWith('//')) throw new BackendError('The backend\'s "url" has a path that starts with //', 'config');
  const out = new URL(`${url.origin}${prefix}${route}`);
  if (out.origin !== url.origin || !out.pathname.startsWith(`${prefix}/`)) throw new BackendError('Refusing a request outside the backend server', 'config');
  return out;
}
// Server-sent events. A line's and a frame's bytes are counted before anything is kept (past SSE_LINE_MAX: too_large), and lines split on the
// bytes CR and LF, which UTF-8 never uses inside a character.
class SseParser {
  constructor(onEvent) {
    this.onEvent = onEvent; this.parts = [];
    this.lineBytes = 0; this.frameBytes = 0;
    this.cr = false; // the last byte was a CR, so an LF right after it ends no other line
    this.event = ''; this.data = [];
  }
  count(n) {
    this.lineBytes += n; this.frameBytes += n;
    if (this.lineBytes > SSE_LINE_MAX) throw new BackendError('The stream sent a line that is too long', 'too_large');
    if (this.frameBytes > SSE_LINE_MAX) throw new BackendError('The stream sent an event that is too large', 'too_large');
  }
  push(chunk) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if (b !== 10 && b !== 13) continue;
      if (b === 10 && this.cr && i === start) {
        this.cr = false; start = i + 1;
        continue;
      }
      this.count(i - start);
      if (i > start) this.parts.push(Buffer.from(buf.subarray(start, i)));
      this.lineBytes = 0; this.count(1); // the line end belongs to the frame
      const text = Buffer.concat(this.parts).toString('utf8');
      this.parts = []; this.lineBytes = 0;
      this.cr = b === 13; start = i + 1;
      this.line(text);
    }
    if (start < buf.length) {
      this.count(buf.length - start);
      this.parts.push(Buffer.from(buf.subarray(start))); this.cr = false;
    }
  }
  line(text) {
    if (text === '') {
      const data = this.data; const event = this.event;
      this.event = ''; this.data = [];
      this.frameBytes = 0;
      if (data.length) this.onEvent({ event: event || 'message', data: data.join('\n') });
      return;
    }
    if (text[0] === ':') return;
    const colon = text.indexOf(':');
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? '' : text.slice(colon + 1);
    if (value[0] === ' ') value = value.slice(1);
    if (field === 'event') this.event = value;
    else if (field === 'data') this.data.push(value);
  }
}
async function readStream(body, parser, signal) {
  const reader = body.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  if (signal) signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      parser.push(value);
    }
    parser.push('\n\n');
  } catch (err) {
    cancel(); throw err; // a parser that refused what came, or an answer that broke off: nothing more is read
  } finally { if (signal) signal.removeEventListener('abort', cancel); }
}
// An answer's body as text, at most max bytes: { text, over }. over: there was more, which isn't read.
async function readText(res, max) {
  try { return await readLimitedBody(res, max, true); } catch (err) { throw new BackendError(`The answer broke off: ${clip(err.message, 200)}`, 'offline'); }
}
// An answer's JSON body, or null when it isn't JSON; past JSON_MAX a BackendError (too_large).
async function readJson(res) {
  const { text, over } = await readText(res, JSON_MAX);
  if (over) throw new BackendError('The answer was too large', 'too_large');
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}
async function errorOf(res) {
  let text = '';
  try { text = (await readText(res, ERROR_MAX)).text; } catch {}
  let detail = text;
  try {
    const data = JSON.parse(text);
    detail = (data && data.error && (data.error.message || data.error)) || (data && data.message) || text;
  } catch {}
  return new BackendError(`HTTP ${res.status}${detail ? `: ${clip(typeof detail === 'string' ? detail : JSON.stringify(detail), 200)}` : ''}`, 'http', res.status);
}
// runs: one run per trigger without session_id; the Idempotency-Key names trigger and input, so a resent POST gets the same run. Approval
// requests are denied: nobody is there to answer them.
class RunsBackend {
  constructor(config) { this.config = config; if (!config.url) throw new BackendError('The runs backend needs "url"', 'config'); }
  // What every request carries; --check sends the same (env: where the key's variable is read).
  headers(extra = {}, env = process.env) {
    const key = secret(this.config, env);
    return { Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...extra };
  }
  async call(method, route, { body, headers, signal, timeout = 30000 } = {}) {
    const res = await fetch(endpoint(this.config.url, route), {
      method, headers: this.headers({ ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }),
      body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: withTimeout(timeout, signal) });
    return res;
  }
  async run(prompt, { id, signal } = {}) {
    const deadline = withTimeout(timeoutMs(this.config), signal);
    // Stopped before it was sent: no run starts on the server that nobody follows.
    if (deadline.aborted) throw new BackendError('Stopped before the run started', 'stopped');
    const body = { input: prompt.input, instructions: prompt.instructions };
    // "provider::model", as Rukoo's model menu names a model of another provider.
    const model = String(this.config.model || '').trim();
    if (model) {
      const at = model.indexOf('::');
      if (at > 0) { body.provider = model.slice(0, at); body.model = model.slice(at + 2); } else body.model = model;
    }
    const digest = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
    // Only its id can stop a run, so after a stop the POST gets SUBMIT_GRACE more, and a run id that comes then is stopped.
    const submit = new AbortController();
    let graceTimer = null;
    const onDeadline = () => { graceTimer = setTimeout(() => submit.abort(), SUBMIT_GRACE); };
    deadline.addEventListener('abort', onDeadline, { once: true });
    let res; let started;
    try {
      try {
        res = await this.call('POST', '/v1/runs', { body, headers: { 'Idempotency-Key': `rukoo-agent-${id}-${digest}` }, signal: submit.signal, timeout: 30000 });
      } catch (err) {
        throw new BackendError(`Could not start a run: ${causeOf(err)}`, deadline.aborted ? 'timeout' : 'offline');
      }
      if (res.status !== 200 && res.status !== 202) throw await errorOf(res);
      started = await readJson(res);
    } finally { clearTimeout(graceTimer); deadline.removeEventListener('abort', onDeadline); }
    const runId = started && started.run_id;
    if (!runId) throw new BackendError('The server did not return a run id', 'protocol');
    try { return await this.follow(runId, deadline); } catch (err) {
      // Stopped or out of time: the run must not go on where nobody follows it. Within the runner's STOP_GRACE.
      await this.call('POST', `/v1/runs/${encodeURIComponent(runId)}/stop`, { timeout: STOP_REQUEST }).catch(() => {});
      throw err instanceof BackendError ? err : new BackendError(deadline.aborted ? 'The run took longer than the timeout and was stopped' : clip(err.message, 200), deadline.aborted ? 'timeout' : 'failed');
    }
  }
  // The run's event stream; when it breaks off, its status, until the run ends.
  async follow(runId, signal) {
    const state = { text: '', end: null };
    const onEvent = ({ event, data }) => {
      let d;
      try { d = JSON.parse(data); } catch { return; }
      const kind = (d && d.event) || event;
      if (kind === 'message.delta' || kind === 'assistant.delta') {
        state.text += typeof d.delta === 'string' ? d.delta : '';
        if (state.text.length > ANSWER_MAX) throw new BackendError('The answer was too large', 'too_large');
      } else if (kind === 'run.completed') state.end = { ok: true, output: typeof d.output === 'string' ? d.output : '' };
      else if (kind === 'run.failed' || kind === 'run.interrupted' || kind === 'error') state.end = { ok: false, detail: d.error || d.message || 'The run failed' };
      else if (kind === 'run.cancelled') state.end = { ok: false, detail: 'The run was cancelled' };
      else if (kind === 'approval.request') this.deny(runId, d.request_id);
    };
    try {
      const res = await this.call('GET', `/v1/runs/${encodeURIComponent(runId)}/events`, { headers: { Accept: 'text/event-stream' }, signal, timeout: timeoutMs(this.config) });
      if (res.ok && res.body) await readStream(res.body, new SseParser(onEvent), signal);
      else res.body?.cancel().catch(() => {});
    } catch (err) { if (signal.aborted || (err instanceof BackendError && err.code === 'too_large')) throw err; }
    while (!state.end) {
      if (signal.aborted) throw new BackendError('The run took longer than the timeout and was stopped', 'timeout');
      const res = await this.call('GET', `/v1/runs/${encodeURIComponent(runId)}`, { signal }).catch(() => null);
      const d = res && res.ok ? await readJson(res).catch(() => null) : null;
      if (d && d.status === 'completed') state.end = { ok: true, output: d.output || '' };
      else if (d && (d.status === 'failed' || d.status === 'interrupted')) state.end = { ok: false, detail: d.error || d.message || 'The run failed' };
      else if (d && d.status === 'cancelled') state.end = { ok: false, detail: 'The run was cancelled' };
      else if (d && d.status === 'waiting_for_approval') this.deny(runId, null);
      if (!state.end) await sleep(3000, signal);
    }
    if (!state.end.ok) throw new BackendError(clip(typeof state.end.detail === 'string' ? state.end.detail : JSON.stringify(state.end.detail), 200), 'failed');
    return state.end.output || state.text;
  }
  deny(runId, requestId) {
    const body = { choice: 'deny', ...(requestId ? { request_id: String(requestId) } : {}) };
    this.call('POST', `/v1/runs/${encodeURIComponent(runId)}/approval`, { body, timeout: 10000 }).catch(() => {});
  }
}
// openai: `user` is unique per trigger, since servers such as OpenClaw keep a session per user. A server that refuses the images
// (IMAGE_REFUSED) gets the turn once more as text alone; a 5xx doesn't, since the first try may have run tools.
const IMAGE_REFUSED = new Set([400, 413, 415, 422]);
class OpenAiBackend {
  constructor(config) { this.config = config; if (!config.url) throw new BackendError('The openai backend needs "url"', 'config'); }
  // The key and the config's own headers, which every request carries; --check sends the same.
  authHeaders(env = process.env) {
    const key = secret(this.config, env);
    const extra = this.config.headers && typeof this.config.headers === 'object' ? this.config.headers : {};
    return { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...extra };
  }
  async run(prompt, { id, signal } = {}) {
    const deadline = withTimeout(timeoutMs(this.config), signal);
    const images = Array.isArray(prompt.images) ? prompt.images : [];
    if (!images.length || !prompt.plain) return this.complete(prompt, { id, deadline });
    try { return await this.complete(prompt, { id, deadline, images }); } catch (err) {
      if (!(err instanceof BackendError && err.code === 'http' && IMAGE_REFUSED.has(err.status)) || deadline.aborted) throw err;
      return this.complete(prompt.plain, { id: `${id}:text`, deadline });
    }
  }
  // One request. deadline: the signal that ends it, the turn's timeout or the runner's stop.
  async complete(prompt, { id, deadline, images = [] } = {}) {
    const user = `${String(this.config.user || 'rukoo-agent').trim()}:${id}`;
    const content = images.length
      ? [{ type: 'text', text: prompt.input }, ...images.flatMap((img) => [{ type: 'text', text: img.label }, { type: 'image_url', image_url: { url: `data:${img.type};base64,${Buffer.from(img.data).toString('base64')}` } }])]
      : prompt.input;
    const body = { model: String(this.config.model || '').trim() || 'default', user, stream: true, messages: [{ role: 'system', content: prompt.instructions }, { role: 'user', content }] };
    let res;
    try {
      res = await fetch(endpoint(this.config.url, '/v1/chat/completions'), {
        method: 'POST', headers: { Accept: 'text/event-stream, application/json', 'Content-Type': 'application/json', ...this.authHeaders() }, body: JSON.stringify(body), redirect: 'error', signal: deadline
      });
    } catch (err) {
      throw new BackendError(deadline.aborted ? 'No answer within the timeout' : `No answer from the server: ${causeOf(err)}`, deadline.aborted ? 'timeout' : 'offline');
    }
    if (!res.ok) throw await errorOf(res);
    // A server that ignores stream answers one completion as JSON.
    if (!/text\/event-stream/i.test(res.headers.get('content-type') || '')) {
      const data = await readJson(res);
      const content = data && Array.isArray(data.choices) && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (typeof content !== 'string') throw new BackendError('The server answered without a message', 'protocol');
      return content;
    }
    const state = { text: '', error: null, done: false };
    const parser = new SseParser(({ data }) => {
      const raw = data.trim();
      if (raw === '[DONE]') return void (state.done = true);
      let d;
      try { d = JSON.parse(raw); } catch { return; }
      if (d && d.error) state.error = d.error.message || JSON.stringify(d.error);
      const choice = d && Array.isArray(d.choices) ? d.choices[0] : null;
      if (choice && choice.delta && typeof choice.delta.content === 'string') state.text += choice.delta.content;
      if (state.text.length > ANSWER_MAX) throw new BackendError('The answer was too large', 'too_large');
      if (choice && choice.finish_reason) state.done = true;
    });
    try { await readStream(res.body, parser, deadline); } catch (err) {
      if (err instanceof BackendError) throw err;
      throw new BackendError(deadline.aborted ? 'The answer took longer than the timeout' : `The connection broke off: ${clip(err.message, 200)}`, deadline.aborted ? 'timeout' : 'offline');
    }
    if (state.error) throw new BackendError(clip(state.error, 200), 'failed');
    if (!state.done) throw new BackendError('The connection closed before the answer was complete', 'protocol');
    return state.text;
  }
}
// Variables that tell a CLI it runs inside another agent session (src/main/agents/proc.js).
const SESSION_VARS = ['ELECTRON_RUN_AS_NODE', 'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'CLAUDE_AGENT_SDK_VERSION', 'CLAUDE_PLUGIN_DATA', 'CLAUDE_PLUGIN_ROOT'];
const SESSION_PATTERNS = [
  /^CLAUDE_CODE_(ENTRYPOINT|SESSION_ID|CHILD_SESSION|SESSION_ATTENDED|MESSAGING_SOCKET|MESSAGING_TOKEN|EXECPATH|SSE_PORT)$/,
  /^CODEX_(THREAD_ID|SESSION_ID|TURN_ID|COMPANION_.*|MANAGED_BY_NPM|MANAGED_PACKAGE_ROOT|SANDBOX|SANDBOX_NETWORK_DISABLED|CI|INTERNAL_.*)$/
];
// The environment for a child: the runner's own without the names and values to hide or the variables above, plus extra.
function childEnv(extra = {}, { hideNames = [], hideValues = [] } = {}, base = process.env) {
  const names = new Set(hideNames.filter(Boolean).map((n) => n.toUpperCase()));
  const values = hideValues.filter((v) => typeof v === 'string' && v.length >= 8);
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    const upper = k.toUpperCase();
    if (names.has(upper) || SESSION_VARS.includes(upper) || SESSION_PATTERNS.some((re) => re.test(upper))) continue;
    if (typeof v === 'string' && values.some((s) => v.includes(s))) continue;
    env[k] = v;
  }
  for (const [k, v] of Object.entries(extra || {})) {
    if (v === undefined || v === null) delete env[k];
    else env[k] = String(v);
  }
  return env;
}
function executable(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (!WINDOWS) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}
// A program approved by its full path ("pin": true): only while that path is still canonical and executable, else 'changed'.
function pinned(file) {
  const name = String(file || '');
  let real = null;
  try { real = fs.realpathSync.native(name); } catch {}
  if (!name || !path.isAbsolute(name) || real !== name || !executable(name)) throw new BackendError('The program changed since it was approved', 'changed');
  return name;
}
// The first existing candidate, else name on PATH; on Windows only a real .exe, since npm's .cmd shims need a shell.
function findExe(candidates, name) {
  for (const file of candidates) if (file && executable(file)) return file;
  for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const file = path.join(dir, WINDOWS ? `${name}.exe` : name);
    if (executable(file)) return file;
  }
  return null;
}
// How long a run may still hold its output pipes after its own process ended, through something it started.
const PIPE_GRACE = 2000;
// Ends a process and what it started: taskkill /T on Windows, else the process group, which can outlive its leader.
function killTree(child) {
  if (!child || !child.pid) return;
  if (WINDOWS) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => { try { child.kill(); } catch {} });
    return;
  }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
}
// Runs exe with input on stdin, without a shell. Resolves { code, stdout, stderr }; a timeout or stop kills the tree.
function runProcess(exe, args, { input = '', cwd, env, timeout, signal } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(exe, args, { cwd, env, shell: false, windowsHide: true, detached: !WINDOWS, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (err) {
      reject(new BackendError(`Could not start ${path.basename(exe)}: ${clip(err.message, 200)}`, 'start')); return;
    }
    const out = []; let outBytes = 0;
    let err = ''; let ended = null;
    let grace = null; let settled = false;
    // Over once the process ended and its pipes closed, or PIPE_GRACE after it ended while something it started holds them.
    const letGo = () => {
      if (grace) return;
      grace = setTimeout(() => {
        killTree(child);
        for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
        finish(child.exitCode, child.signalCode);
      }, PIPE_GRACE);
    };
    const stop = (why) => {
      if (ended) return;
      ended = why; killTree(child);
      letGo();
    };
    const timer = setTimeout(() => stop('timeout'), timeout);
    const onAbort = () => stop('stopped');
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const settle = () => {
      if (settled) return false;
      settled = true; clearTimeout(timer);
      clearTimeout(grace); if (signal) signal.removeEventListener('abort', onAbort);
      return true;
    };
    child.stdout.on('data', (chunk) => {
      if (outBytes >= STDOUT_MAX) return;
      out.push(chunk); outBytes += chunk.length;
    });
    child.stderr.on('data', (chunk) => { if (err.length < STDERR_MAX) err += chunk.toString('utf8'); });
    child.stdin.on('error', () => {});
    child.on('error', (e) => {
      if (!settle()) return;
      reject(new BackendError(e.code === 'ENOENT' ? `${path.basename(exe)} is not installed or not on PATH` : `Could not start ${path.basename(exe)}: ${clip(e.message, 200)}`, e.code === 'ENOENT' ? 'missing' : 'start'));
    });
    const finish = (code, sig) => {
      if (!settle()) return;
      if (ended === 'timeout') return reject(new BackendError(`${path.basename(exe)} took longer than ${Math.round(timeout / 1000)} s and was stopped`, 'timeout'));
      if (ended === 'stopped') return reject(new BackendError('Stopped', 'stopped'));
      resolve({ code: code === null ? -1 : code, signal: sig, stdout: Buffer.concat(out).toString('utf8'), stderr: err });
    };
    child.on('exit', letGo); child.on('close', finish);
    child.stdin.end(input, 'utf8');
  });
}
const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
// An empty folder for one run, so a CLI finds no project files, instructions or settings where it starts.
const scratchDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rukoo-agent-'));
function removeDir(dir) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch {} }
// The flags for `claude -p` (Claude Code 2.1.328, README "Claude Code"): no session, settings, tools or MCP servers, and nothing that asks.
// images: stream-json input, which takes stream-json output, which -p gives only with --verbose.
function claudeArgs(config, { images = false } = {}) {
  const args = ['-p', ...(images ? ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'] : ['--output-format', 'json']), '--no-session-persistence', '--safe-mode', '--tools', '',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--disable-slash-commands'];
  const model = String(config.model || '').trim(); if (model) args.push(`--model=${model}`);
  return args;
}
class CliBackend {
  constructor(config, { hide, launchArgs } = {}) {
    this.config = config; this.hide = hide || {};
    this.launchArgs = Array.isArray(launchArgs) ? launchArgs.map(String) : [];
  }
  exe() {
    if (this.config.pin === true) return pinned(this.config.exe);
    const configured = String(this.config.exe || '').trim();
    if (!configured) return this.discover();
    if (!executable(configured)) throw new BackendError(`"exe" is not a program: ${configured}`, 'missing');
    return configured;
  }
  launch(exe, args, { input, cwd, signal, env }) {
    return runProcess(exe, [...this.launchArgs, ...args], { input, cwd, signal, env: childEnv(env, this.hide), timeout: timeoutMs(this.config) });
  }
}
class ClaudeBackend extends CliBackend {
  constructor(config, options = {}) { super(config, options); }
  discover() {
    const found = findExe([path.join(os.homedir(), '.local', 'bin', WINDOWS ? 'claude.exe' : 'claude')], 'claude');
    if (!found) throw new BackendError('Claude Code is not installed: no claude on PATH or in ~/.local/bin. Set "exe".', 'missing');
    return found;
  }
  async run(prompt, { signal } = {}) {
    const exe = this.exe(); const dir = scratchDir();
    const images = Array.isArray(prompt.images) ? prompt.images : [];
    try {
      const env = this.config.configDir ? { CLAUDE_CONFIG_DIR: this.config.configDir } : {};
      // With images, one user message of stream-json: the text, then each image after its label (src/main/agents/claude.js).
      const content = [{ type: 'text', text: prompt.text }, ...images.flatMap((img) => [{ type: 'text', text: img.label }, { type: 'image', source: { type: 'base64', media_type: img.type, data: Buffer.from(img.data).toString('base64') } }])];
      const input = images.length ? `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n` : prompt.text;
      const res = await this.launch(exe, claudeArgs(this.config, { images: images.length > 0 }), { input, cwd: dir, env, signal });
      // One JSON object, possibly after other lines; in stream-json the result is the last of its lines.
      let data = null; const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean);
      for (const candidate of [res.stdout.trim(), ...lines.reverse()]) {
        try {
          const parsed = JSON.parse(candidate);
          if (images.length && !(parsed && parsed.type === 'result')) continue;
          data = parsed; break;
        } catch {}
      }
      if (!data || typeof data !== 'object') throw new BackendError(`Claude Code answered no result (exit code ${res.code})${res.stderr ? `: ${clip(res.stderr, 200)}` : ''}`, 'exit');
      if (data.is_error || (data.subtype && data.subtype !== 'success')) throw new BackendError(`Claude Code failed: ${clip(data.result || data.subtype || 'error', 200)}`, 'failed');
      return typeof data.result === 'string' ? data.result : '';
    } finally { removeDir(dir); }
  }
}
// The flags for `codex exec` (codex-cli 0.170.0, README "Codex"): no config.toml, command tool, hooks, plugins or apps. Each --image is followed
// by another flag, since --image takes several values.
function codexArgs(config, { dir, last, images = [] }) {
  const args = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--color', 'never',
    ...['shell_tool', 'hooks', 'plugins', 'apps', 'browser_use', 'computer_use'].flatMap((tool) => ['--disable', tool]),
    ...['mcp_servers={}', 'web_search="disabled"', 'approval_policy="never"'].flatMap((setting) => ['-c', setting]),
    ...images.flatMap((file) => ['--image', file]), '-C', dir, '--output-last-message', last];
  const model = String(config.model || '').trim(); if (model) args.push('-m', model);
  args.push('-');
  return args;
}
class CodexBackend extends CliBackend {
  constructor(config, options = {}) { super(config, options); }
  discover() {
    const candidates = [];
    if (WINDOWS) {
      // The native program inside the global npm package; its codex.cmd shim would need a shell.
      const npm = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@openai', 'codex');
      const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
      const pkg = process.arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64';
      candidates.push(path.join(npm, 'node_modules', '@openai', pkg, 'vendor', triple, 'bin', 'codex.exe'));
    } else candidates.push(path.join(os.homedir(), '.local', 'bin', 'codex'));
    const found = findExe(candidates, 'codex');
    if (!found) throw new BackendError('Codex is not installed: no codex found. Set "exe".', 'missing');
    return found;
  }
  async run(prompt, { signal } = {}) {
    const exe = this.exe(); const dir = scratchDir();
    const outDir = scratchDir(); const last = path.join(outDir, 'answer.txt');
    try {
      // Images go in the run's own scratch folder, named by number and type: no name a member chose reaches a path.
      const images = (Array.isArray(prompt.images) ? prompt.images : []).map((img, i) => {
        const file = path.join(outDir, `image-${i + 1}.${IMAGE_EXT[img.type] || 'png'}`);
        fs.writeFileSync(file, Buffer.from(img.data), { mode: 0o600 });
        return file;
      });
      const res = await this.launch(exe, codexArgs(this.config, { dir, last, images }), { input: prompt.text, cwd: dir, signal });
      if (res.code !== 0) throw new BackendError(`Codex stopped with exit code ${res.code}${res.stderr ? `: ${clip(res.stderr.split(/\r?\n/).filter(Boolean).slice(-3).join(' '), 200)}` : ''}`, 'exit');
      let text = '';
      try { text = fs.readFileSync(last, 'utf8'); } catch { throw new BackendError('Codex wrote no answer', 'empty'); }
      return text;
    } finally { removeDir(dir); removeDir(outDir); }
  }
}
// Any program. command: an array (the program and its arguments) or a string (the program), with args.
class CommandBackend {
  constructor(config, { hide } = {}) {
    this.config = config; this.hide = hide || {};
    const list = Array.isArray(config.command) ? config.command.map(String) : config.command ? [String(config.command)] : [];
    if (!list.length || !list[0]) throw new BackendError('The command backend needs "command"', 'config');
    this.argv = [...list, ...(Array.isArray(config.args) ? config.args.map(String) : [])];
  }
  async run(prompt, { signal } = {}) {
    const [exe, ...args] = this.argv; const env = childEnv(this.config.env, this.hide);
    const cwd = this.config.cwd ? String(this.config.cwd) : undefined;
    const res = await runProcess(exe, args, { input: prompt.text, cwd, env, timeout: timeoutMs(this.config), signal });
    if (res.code !== 0) throw new BackendError(`${path.basename(exe)} stopped with exit code ${res.code}${res.stderr ? `: ${clip(res.stderr, 200)}` : ''}`, 'exit');
    return res.stdout;
  }
}
// Checks (--check): [{ level, message, code }], 'error' when a backend can't answer as configured, 'warn' when the check couldn't tell. A message
// names a backend by its origin only and never quotes a request's error text.
const CHECK_TIMEOUT = 5000;
const PLACEHOLDER_COMMAND = 'my-agent'; // the backend command of a config made without one of the person's agents (src/renderer/chat-agents.js)
// The value of a variable, whatever its case on Windows, where a copy of process.env loses the case-insensitivity.
function envValue(env, name) {
  if (!WINDOWS) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}
// The program spawn() starts for file without a shell; on Windows, as libuv does, cwd first and also as .com and .exe.
function findProgram(file, { cwd = process.cwd(), env = process.env } = {}) {
  const name = String(file || '').trim();
  if (!name) return null;
  const forms = (base) => (WINDOWS && !path.extname(base) ? [base, `${base}.com`, `${base}.exe`] : [base]);
  if (path.isAbsolute(name) || /[\\/]/.test(name)) return forms(path.resolve(cwd, name)).find(executable) || null;
  for (const dir of [...(WINDOWS ? [cwd] : []), ...String(envValue(env, 'PATH') || '').split(path.delimiter).filter(Boolean)]) {
    const found = forms(path.join(dir, name)).find(executable);
    if (found) return found;
  }
  return null;
}
// A .cmd or .bat file, which Windows starts only through cmd.exe: spawn() without a shell fails on it (EINVAL).
const needsShell = (file) => WINDOWS && /\.(cmd|bat)$/i.test(String(file || '').trim());
const shellAdvice = (file) => `On Windows a .cmd or .bat file needs ["cmd", "/c", ${JSON.stringify(String(file))}] as "command".`;
// The address of a backend as messages say it: its origin, or the setting's name when it isn't an address.
function originOf(url) {
  try {
    const u = new URL(String(url || '').trim());
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin;
  } catch {}
  return 'the backend\'s "url"';
}
// The variable a backend names for its secret, when it is where the key comes from and isn't set.
function unsetKeyEnv(config, env) {
  if (typeof config.key === 'string' && config.key.trim()) return null;
  const name = typeof config.keyEnv === 'string' ? config.keyEnv.trim() : '';
  return name && !String(envValue(env, name) || '').trim() ? name : null;
}
const CHECK_BODY_MAX = 256 * 1024; // a contract's answer is small, and anything larger isn't one
// One request with the runner's headers: { status, type, data } (a 2xx's JSON), else { reason } and bad, timedOut or stopped.
async function probe(url, route, { headers = {}, timeout = CHECK_TIMEOUT, signal } = {}) {
  let target;
  try { target = endpoint(url, route); } catch (err) { return { reason: err.message, bad: true }; }
  try {
    // Like the runner's own requests, never a redirect: one shows as its 3xx status.
    const res = await fetch(target, { headers, redirect: 'manual', signal: withTimeout(timeout, signal) });
    const type = String(res.headers.get('content-type') || '').toLowerCase();
    if (res.status < 200 || res.status > 299) { res.body?.cancel().catch(() => {}); return { status: res.status, type }; }
    const text = await bodyOf(res, CHECK_BODY_MAX);
    let data;
    try { data = text === null ? undefined : JSON.parse(text); } catch { data = undefined; }
    return { status: res.status, type, data };
  } catch (err) {
    if (signal && signal.aborted) return { reason: 'stopped', stopped: true };
    if (err && err.name === 'TimeoutError') return { reason: `no answer within ${Math.round(timeout / 1000)} s`, timedOut: true };
    const code = err && err.cause && err.cause.code;
    return { reason: typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : 'no connection' };
  }
}
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
// What a 2xx answer was when it isn't the contract's, in the check's words: never the answer's own text.
const answerKind = (p) => (/html/.test(p.type) ? 'an HTML page' : p.data === undefined ? 'an answer that isn\'t JSON' : 'JSON of another shape');
// Each HTTP backend's routes, in the order the check asks them (README "--check"). required: it can't answer without it; refused: statuses that
// mean the key was refused; shape and problem: what a 2xx must be.
const RUNS_CONTRACT = { what: 'the Hermes or Booper server', routes: [
  { route: '/health', required: true, refused: [], shape: isObject, expect: 'a Runs API server\'s health' },
  { route: '/v1/capabilities', required: true, refused: [401, 403], shape: (d) => isObject(d) && (d.features === undefined || isObject(d.features)), expect: 'a Runs API server\'s capabilities',
    problem: (d) => (d.features && d.features.run_submission === false ? 'it takes no runs (run_submission is off in /v1/capabilities)' : ''),
    missing: 'Check that the address is the Runs API of Hermes Agent or Booper\'s app channel.' }
] };
const MODELS = { route: '/v1/models', refused: [401, 403], shape: (d) => isObject(d) && Array.isArray(d.data), expect: 'a list of models' };
const OPENCLAW_CONTRACT = { what: 'the OpenClaw gateway', routes: [{ ...MODELS, required: true,
  missing: 'Turn on the gateway\'s Chat Completions endpoint (gateway.http.endpoints.chatCompletions.enabled), or correct the backend\'s "url".' }] };
const OPENAI_CONTRACT = { what: 'the server', routes: [{ ...MODELS, required: false }] };
// An openai backend for an OpenClaw gateway: an openclaw/ model (src/renderer/chat-agents.js) or the x-openclaw-model header.
function forOpenClaw(config) {
  const headers = isObject(config.headers) ? Object.keys(config.headers) : [];
  return /^openclaw\//i.test(String(config.model || '').trim()) || headers.some((h) => h.toLowerCase() === 'x-openclaw-model');
}
// Whether an HTTP backend can answer: an info line, an error, or a warning when only an optional route couldn't tell.
async function checkHttp(backend, { env, timeout, signal, headers, contract }) {
  const config = backend.config; const url = String(config.url || '').trim();
  const origin = originOf(url); const unset = unsetKeyEnv(config, env);
  const unsetWarn = { level: 'warn', message: `${unset} is not set, so the runner sends no key.` };
  const named = typeof config.keyEnv === 'string' && config.keyEnv.trim() ? config.keyEnv.trim() : '"key"';
  const cannot = (message, code) => [{ level: 'error', code, message }];
  const cantTell = (route, why) => [
    { level: 'warn', message: `The check couldn't tell whether ${origin} can answer: ${why} on ${route}, a route a server can chat without. The runner tries anyway, and its log says when a request fails.` },
    ...(unset ? [unsetWarn] : [])];
  for (const [i, r] of contract.routes.entries()) {
    const p = await probe(url, r.route, { headers, timeout, signal });
    if (p.stopped) return [];
    if (p.bad) return cannot(p.reason, 'config');
    if (p.reason) {
      if (i === 0) return cannot(`Nothing answers at ${origin} (${p.reason}). Start ${contract.what} there, or correct the backend's "url".`, 'unreachable');
      return r.required ? cannot(`${origin} doesn't answer ${r.route} (${p.reason}), which ${contract.what} answers.`, 'unreachable') : cantTell(r.route, p.reason);
    }
    if (p.status >= 200 && p.status < 300) {
      if (!r.shape(p.data)) return cannot(`${origin} answered ${r.route} with ${answerKind(p)}, not ${r.expect}. Correct the backend's "url" so it points at ${contract.what}.`, 'protocol');
      const problem = r.problem ? r.problem(p.data) : '';
      if (problem) return cannot(`${origin} can't answer: ${problem}.`, 'other');
      continue;
    }
    const status = `HTTP ${p.status}`;
    if (!r.required) return cantTell(r.route, r.refused.includes(p.status) ? `it refused the key (${status})` : `it answered ${status}`);
    if (r.refused.includes(p.status)) {
      return cannot(unset
        ? `${unset} is not set, and ${origin} asks for a key (${status} on ${r.route}). Set it in the terminal or service that starts the runner, then start it again.`
        : secret(config, env) ? `${origin} refused the backend's key (${status} on ${r.route}). Check the key or token in ${named}.`
          : `${origin} asks for a key (${status} on ${r.route}). Add "keyEnv" to the backend and set that variable to its key or token.`,
      unset ? 'key_env' : 'backend_key');
    }
    if (p.status === 404) return cannot(`${origin} has no ${r.route} (HTTP 404), which ${contract.what} answers. ${r.missing || 'Correct the backend\'s "url".'}`, 'protocol');
    return cannot(`${origin} answered ${r.route} with ${status}, where ${contract.what} answers 200.`, 'http');
  }
  const out = [{ level: 'info', message: `The backend answers at ${origin}` }];
  if (unset) out.push({ level: 'warn', message: `${unset} is not set, so the runner sends no key. ${origin} answered without one.` });
  return out;
}
RunsBackend.prototype.check = function check({ env = process.env, timeout = CHECK_TIMEOUT, signal } = {}) {
  return checkHttp(this, { env, timeout, signal, headers: this.headers({}, env), contract: RUNS_CONTRACT });
};
OpenAiBackend.prototype.check = function check({ env = process.env, timeout = CHECK_TIMEOUT, signal } = {}) {
  const contract = forOpenClaw(this.config) ? OPENCLAW_CONTRACT : OPENAI_CONTRACT;
  return checkHttp(this, { env, timeout, signal, headers: { Accept: 'application/json', ...this.authHeaders(env) }, contract });
};
// Claude Code and Codex: the program is found where the runner looks for it, and starts without a shell.
async function checkCli() {
  let exe;
  try { exe = this.exe(); } catch (err) { return [{ level: 'error', code: err.code === 'changed' ? 'changed' : 'missing', message: err.message }]; }
  if (needsShell(exe)) return [{ level: 'error', code: 'config', message: `"exe" is ${exe}, a .cmd or .bat file, which the runner can't start: it starts programs without a shell. Set "exe" to the program's .exe.` }];
  return [{ level: 'info', message: `The backend runs ${exe}` }];
}
ClaudeBackend.prototype.check = checkCli; CodexBackend.prototype.check = checkCli;
CommandBackend.prototype.check = async function check({ env = process.env } = {}) {
  const program = this.argv[0];
  if (program === PLACEHOLDER_COMMAND) {
    return [{ level: 'error', code: 'placeholder', message: `The backend's "command" is still ${PLACEHOLDER_COMMAND}, the placeholder from Rukoo. Put your own program there: it gets the prompt on stdin and answers on stdout. Or pick one of your agents when you copy the config.` }];
  }
  if (needsShell(program)) return [{ level: 'error', code: 'config', message: `The backend's program ${program} is a .cmd or .bat file, which the runner can't start: it starts programs without a shell. ${shellAdvice(program)}` }];
  const cwd = this.config.cwd ? path.resolve(String(this.config.cwd)) : process.cwd();
  const found = findProgram(program, { cwd, env: { ...env, ...(this.config.env || {}) } });
  if (!found) {
    const shim = WINDOWS && !path.extname(program) ? ` ${shellAdvice(`${program}.cmd`)}` : '';
    return [{ level: 'error', code: 'missing', message: `The backend's program ${program} was not found${/[\\/]/.test(program) ? '' : ' on PATH'}. Set "command" to a program on this computer.${shim}` }];
  }
  return [{ level: 'info', message: `The backend runs ${found}` }];
};
// Whether a backend sends images along: Rukoo's chat panel sends Hermes and Booper none, and a program gets text on stdin.
for (const [Type, images] of [[RunsBackend, false], [OpenAiBackend, true], [ClaudeBackend, true], [CodexBackend, true], [CommandBackend, false]]) Type.prototype.images = images;
const TYPES = { runs: RunsBackend, openai: OpenAiBackend, claude: ClaudeBackend, codex: CodexBackend, command: CommandBackend };
// hide: names and values child processes must not get. launchArgs: go before a CLI's own, for a test's scripted program.
function makeBackend(config, { hide, launchArgs } = {}) {
  const c = config && typeof config === 'object' ? config : {}; const Type = TYPES[c.type];
  if (!Type) throw new BackendError(`"backend.type" must be one of ${Object.keys(TYPES).join(', ')}`, 'config');
  return new Type(c, { hide, launchArgs });
}
module.exports = { makeBackend, BackendError, RunsBackend, OpenAiBackend, ClaudeBackend, CodexBackend, CommandBackend, SseParser, readText, readJson, childEnv,
  claudeArgs, codexArgs, runProcess, findExe, findProgram, endpoint, pinned, TYPES };
