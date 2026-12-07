'use strict';
// Child process helpers for the CLI adapters: finding the program, a clean environment, JSON lines, killing a process tree.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const WINDOWS = process.platform === 'win32';
const quiet = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
class AgentError extends Error { constructor(code, detail) { super(detail || code); this.code = code; this.detail = detail || ''; } }
function clip(text, max) { const s = String(text == null ? '' : text); return s.length > max ? s.slice(0, max - 1) + '…' : s; }
function logger(log) { if (typeof log === 'function') return log; return log && typeof log.warn === 'function' ? (...args) => log.warn(...args) : () => {}; }
function isFile(file) { return quiet(() => fs.statSync(file).isFile(), false); }
function isExecutable(file) { return isFile(file) && (WINDOWS || quiet(() => { fs.accessSync(file, fs.constants.X_OK); return true; }, false)); }
function nvmBins(home, readdir) {
  const root = path.posix.join(home, '.nvm', 'versions', 'node');
  let names;
  try { names = readdir(root); } catch { return []; }
  const versions = [...names].map((name) => ({ name: String(name), parts: (/^v(\d+)\.(\d+)\.(\d+)$/.exec(String(name)) || []).slice(1).map(Number) }));
  const newest = (a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2];
  return versions.filter((v) => v.parts.length).sort(newest).map(({ name }) => path.posix.join(root, name, 'bin'));
}
// macOS Finder starts apps with a short PATH: add the common CLI locations, for discovery and for child processes.
function cliPath(env = process.env, { platform = process.platform, home = os.homedir(), readdir = fs.readdirSync } = {}) {
  if (platform !== 'darwin') return env.PATH;
  const inherited = env.PATH ? env.PATH.split(':') : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const fnmDefault = (dir) => path.posix.join(home, ...dir, 'fnm', 'aliases', 'default', 'bin');
  const common = [path.posix.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', path.posix.join(home, '.volta', 'bin')];
  return [...new Set([...inherited, ...common, fnmDefault(['.local', 'share']), fnmDefault(['Library', 'Application Support']), ...nvmBins(home, readdir)])].join(':');
}
function onPath(name, { env = process.env, platform = process.platform, home = os.homedir(), readdir } = {}) {
  if (platform !== 'win32') {
    const files = (cliPath(env, { platform, home, readdir }) || '').split(':').map((dir) => path.resolve(dir || '.', name));
    return Promise.resolve([...new Set(files)].filter(isExecutable));
  }
  return new Promise((resolve) => {
    execFile('where', [name], { windowsHide: true, timeout: 5000 }, (err, stdout) => resolve(err ? [] : String(stdout).split(/\r?\n/).map((line) => line.trim()).filter(Boolean)));
  });
}
// Windows npm shims need a shell, so only a real .exe on PATH counts.
async function resolveExe(candidates, name) {
  for (const file of candidates) if (file && isExecutable(file)) return file;
  if (!name) return null;
  for (const file of await onPath(name)) if (!(WINDOWS && !/\.exe$/i.test(file)) && isExecutable(file)) return file;
  return null;
}
// Leaked in when Rukoo starts from a Claude Code or Codex terminal; they would confuse the child.
const SESSION_VARS = ['ELECTRON_RUN_AS_NODE', 'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'CLAUDE_AGENT_SDK_VERSION', 'CLAUDE_PLUGIN_DATA', 'CLAUDE_PLUGIN_ROOT'];
const SESSION_PATTERNS = [
  /^CLAUDE_CODE_(ENTRYPOINT|SESSION_ID|CHILD_SESSION|SESSION_ATTENDED|MESSAGING_SOCKET|MESSAGING_TOKEN|EXECPATH|SSE_PORT)$/,
  /^CODEX_(THREAD_ID|SESSION_ID|TURN_ID|COMPANION_.*|MANAGED_BY_NPM|MANAGED_PACKAGE_ROOT|SANDBOX|SANDBOX_NETWORK_DISABLED|CI|INTERNAL_.*)$/
];
const leaked = (key) => { const upper = key.toUpperCase(); return SESSION_VARS.includes(upper) || SESSION_PATTERNS.some((re) => re.test(upper)); };
function cleanEnv(extra = {}, base = process.env, options = {}) {
  const env = {};
  for (const [key, value] of Object.entries(base)) if (!leaked(key)) env[key] = value;
  for (const [key, value] of Object.entries(extra)) { if (value === undefined || value === null) delete env[key]; else env[key] = String(value); }
  const resolvedPath = cliPath(env, options);
  if (resolvedPath !== undefined) env.PATH = resolvedPath;
  return env;
}
function start(exe, args, { cwd, env } = {}) {
  const child = spawn(exe, args, { cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {}); // EPIPE after the child died; the exit handler reports the real problem
  return child;
}
function readLines(stream, onLine) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  const flush = (text) => { const line = text.endsWith('\r') ? text.slice(0, -1) : text; if (line.trim()) onLine(line); };
  stream.on('data', (chunk) => {
    buffer += decoder.write(chunk);
    let at;
    while ((at = buffer.indexOf('\n')) !== -1) { const line = buffer.slice(0, at); buffer = buffer.slice(at + 1); flush(line); }
  });
  stream.on('end', () => { buffer += decoder.end(); if (buffer) flush(buffer); buffer = ''; });
}
function readJsonLines(stream, onMessage, onJunk) {
  readLines(stream, (line) => { let message; try { message = JSON.parse(line); } catch { if (onJunk) onJunk(line); return; } onMessage(message); });
}
function tail(stream, max = 20) {
  const lines = [];
  readLines(stream, (line) => { lines.push(line.length > 500 ? line.slice(0, 500) : line); if (lines.length > max) lines.shift(); });
  return { lines, last: () => lines[lines.length - 1] || '' };
}
// taskkill /T ends the whole tree; a plain kill on Windows leaves the agent's shell commands running.
function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return Promise.resolve();
  if (WINDOWS) return new Promise((resolve) => {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => { try { child.kill(); } catch {} resolve(); });
    killer.on('exit', () => resolve());
  });
  // Claude Code detaches shell commands, so end the tree from the leaves up while each parent still runs to reap them.
  return descendants(child.pid).then(async (levels) => {
    const running = () => child.exitCode === null && child.signalCode === null;
    const deadline = Date.now() + 3000;
    const budget = deadline - 1500;
    let left = [];
    for (const level of [...levels].reverse()) {
      for (const pid of level) signal(pid, 'SIGTERM');
      if (Date.now() >= budget) { left.push(...level); continue; }
      let still = await living(level, 0, budget);
      while (still.length && Date.now() < budget) still = await living(still, 50, budget);
      left.push(...still);
    }
    if (running()) child.kill('SIGTERM');
    while ((running() || left.length) && Date.now() < deadline) left = await living(left, 50, deadline);
    if (running()) child.kill('SIGKILL');
    for (const pid of left) signal(pid, 'SIGKILL');
  });
}
// BSD ps reads "pid=,ppid=" as one header, so each field gets its own -o.
function ps(fields, timeout, done) {
  execFile('ps', ['-A', ...fields.flatMap((f) => ['-o', `${f}=`])], { timeout }, (err, stdout) => done(err ? null : String(stdout).split('\n').map((line) => line.trim().split(/\s+/))));
}
// A zombie still answers signal 0, so states come from ps while there is time for it.
function living(pids, ms = 0, until = Infinity) {
  return new Promise((resolve) => setTimeout(() => {
    if (!pids.length) return resolve([]);
    const quick = () => resolve(pids.filter((pid) => signal(pid, 0)));
    const time = until - Date.now();
    if (time < 100) return quick();
    ps(['pid', 'stat'], Math.min(1000, time), (rows) => {
      if (!rows) return quick();
      const states = new Map(rows.filter(([pid]) => pid).map(([pid, stat]) => [Number(pid), stat || '']));
      resolve(pids.filter((pid) => states.has(pid) && !states.get(pid).startsWith('Z')));
    });
  }, ms));
}
function signal(pid, sig) { return quiet(() => { process.kill(pid, sig); return true; }, false); }
function descendants(pid) {
  return new Promise((resolve) => ps(['pid', 'ppid'], 1000, (rows) => {
    if (!rows) return resolve([]);
    const children = new Map();
    for (const [kid, parent] of rows.map((row) => row.map(Number))) if (kid && parent) children.set(parent, [...(children.get(parent) || []), kid]);
    const seen = new Set([pid]);
    const levels = [];
    let level = [pid];
    while ((level = level.flatMap((parent) => (children.get(parent) || []).filter((kid) => !seen.has(kid) && seen.add(kid)))).length) levels.push(level);
    resolve(levels);
  }));
}
function writeJson(child, message) {
  if (!child || !child.stdin || child.stdin.destroyed || !child.stdin.writable) return false;
  return quiet(() => { child.stdin.write(JSON.stringify(message) + '\n'); return true; }, false);
}
// Approval cards never clip values. The renderer translates `key`; `label` is the English fallback.
const INPUT_KEYS = {
  command: ['command', 'Command'], file_path: ['file', 'File'], notebook_path: ['file', 'File'], path: ['path', 'Path'], cwd: ['folder', 'Folder'],
  url: ['url', 'URL'], query: ['query', 'Query'], pattern: ['pattern', 'Pattern'], content: ['content', 'Content'], new_source: ['content', 'Content'],
  old_string: ['before', 'Old text'], new_string: ['after', 'New text']
};
const MAX_FIELDS = 12; // the hub keeps this many fields; the rest of an input folds into the last one
function humanize(name) {
  const words = String(name).replace(/_+/g, ' ').replace(/([a-z])([A-Z])/g, (_, a, b) => `${a} ${b.toLowerCase()}`).trim();
  return words ? words[0].toUpperCase() + words.slice(1) : String(name);
}
const fieldText = (value) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value));
function inputField(name, value, label) {
  const known = INPUT_KEYS[name];
  return { key: known ? known[0] : 'input', label: label || (known ? known[1] : humanize(name)), value: fieldText(value) };
}
function inputFields(input, { lead = [], skip = [] } = {}) {
  if (input == null) return [];
  if (typeof input !== 'object' || Array.isArray(input)) return [{ key: 'input', label: 'Input', value: fieldText(input) }];
  const rank = (name) => (lead.includes(name) ? lead.indexOf(name) : lead.length);
  const names = Object.keys(input).filter((name) => input[name] !== undefined && !skip.includes(name)).sort((a, b) => rank(a) - rank(b));
  const fields = names.map((name) => inputField(name, input[name]));
  if (fields.length <= MAX_FIELDS) return fields;
  const rest = Object.fromEntries(names.slice(MAX_FIELDS - 1).map((name) => [name, input[name]]));
  return [...fields.slice(0, MAX_FIELDS - 1), { key: 'input', label: 'Other input', value: JSON.stringify(rest, null, 2) }];
}
const echoFree = (detail, fields) => (detail && fields.some((f) => f.value === detail) ? '' : detail || '');
const ASKS = { command: 'run a command', readFile: 'read a file', changeFiles: 'change files', web: 'open a web page' };
function approvalTitle(agent, tool, fallback) {
  if (tool.kind === 'mcp' && tool.server) return `${agent} wants to use ${tool.tool ? `${tool.server} · ${tool.tool}` : tool.server}`;
  if (tool.kind === 'permissions') return `${agent} wants more permissions`;
  if (ASKS[tool.kind]) return `${agent} wants to ${ASKS[tool.kind]}`;
  return `${agent} wants to use ${fallback || tool.name || 'a tool'}`;
}
function cliVersion(cache, exe) {
  if (cache.has(exe)) return cache.get(exe);
  const promise = new Promise((resolve) => execFile(exe, ['--version'], { windowsHide: true, timeout: 10000, env: cleanEnv() }, (err, stdout) => {
    const match = !err && String(stdout).match(/\d+\.\d+\.\d+/);
    resolve(match ? match[0] : '');
  }));
  cache.set(exe, promise);
  return promise;
}
function cliSettings(config, withDirectory = false) {
  const c = config || {};
  const configDir = withDirectory ? { configDir: String(c.configDir || '').trim() } : {};
  return { enabled: c.enabled !== false, exe: String(c.exe || '').trim(), ...configDir, model: String(c.model || '').trim(), access: c.access === 'full' ? 'full' : 'ask' };
}
function turnChoice(settings, turn, effort) {
  return { ...settings, model: String(turn?.model || '').trim() || settings.model, effort, access: turn?.access === 'ask' ? 'ask' : settings.access };
}
async function runAdapterTurn(adapter, turn, name, describeRemote) {
  try { return await adapter.turn(turn); } catch (err) {
    if (describeRemote && err instanceof AgentError && err.code === 'stopped') return { status: 'stopped' };
    const error = err instanceof AgentError ? err : new AgentError('unknown', clip(describeRemote ? describeRemote(err) : err && err.message, 200));
    if (!(err instanceof AgentError)) adapter.log(name + ': turn failed', err);
    return { status: 'error', error: { code: error.code, detail: error.detail } };
  }
}
module.exports = {
  cliVersion, cliSettings, turnChoice, runAdapterTurn, WINDOWS, AgentError, clip, logger, isFile, onPath, cliPath, resolveExe, cleanEnv, start,
  readLines, readJsonLines, tail, killTree, writeJson, humanize, fieldText, inputField, inputFields, echoFree, approvalTitle
};
