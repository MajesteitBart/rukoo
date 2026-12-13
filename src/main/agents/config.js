'use strict';
const { writeJson } = require('../json-file');
const fs = require('fs'), os = require('os'), crypto = require('crypto');
const { PERMISSIONS } = require('./permission');
const AGENT_IDS = ['clark', 'claude', 'codex', 'openclaw'], SECRET_AGENTS = ['clark', 'openclaw'];
const CUSTOM_ID = /^cx_[a-z0-9]{10}$/; // A custom agent id has no ':', which Settings actions split on. protocol 'runs' is hermes.js, 'openai' openai.js.
const CUSTOM_MAX = 8, CUSTOM_PROTOCOLS = ['runs', 'openai'];
const CUSTOM_PRESETS = {
  booper: { protocol: 'runs', name: 'Booper', url: 'http://127.0.0.1:8662' }, runs: { protocol: 'runs', name: 'Runs API agent', url: '' },
  openai: { protocol: 'openai', name: 'OpenAI-compatible agent', url: 'http://127.0.0.1:8000' } };
// seed: an encrypted secret the agent's MCP tokens come from (customTokenFor), so a new key doesn't break its setup.
const CUSTOM_DEFAULTS = { id: '', protocol: 'runs', preset: 'runs', name: '', enabled: true, url: '', key: null, seed: null, model: '', remote: false, history: true };
const OPENCLAW_URL = 'http://127.0.0.1:18789', ACCESS = ['ask', 'full'], EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const SHORTCUT_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/, SHORTCUT_RESERVED = new Set(['approved', 'declined', 'skill', 'shortcut']);
const SHORTCUT_ICONS = ['sparkle', 'mail', 'search', 'list', 'arrow-right', 'layers', 'clock', 'file', 'pen', 'calendar', 'person', 'globe', 'chart', 'link', 'check', 'shield', 'info', 'x'];
const SHORTCUT_WHEN = ['email', 'always'], SHORTCUTS_MAX = 40, SHORTCUT_LABEL_MAX = 60, SHORTCUT_PROMPT_MAX = 4000;
const DEFAULTS = {
  version: 1, defaultAgent: 'clark', permission: 'ask', shortcuts: null, // load() never maps old autoMailActions to Auto: it would add events without asking.
  clark: { enabled: true, name: 'Hermes', url: '', key: null, model: '' }, claude: { enabled: true, exe: '', configDir: '', model: '', access: 'ask' },
  codex: { enabled: true, exe: '', model: '', access: 'ask' }, openclaw: { enabled: true, url: OPENCLAW_URL, key: null, agent: '', model: '', remote: false },
  mcp: { port: 47800, remote: false, remoteHost: '' }, phone: { enabled: false, pairings: [] }
};
// tokenHash is the SHA-256 (hex) of the phone's token: the desktop only compares tokens, so it never keeps one.
const PAIRING_ID = /^ph_[a-z0-9]{10}$/, TOKEN_HASH = /^[0-9a-f]{64}$/, MAX_PAIRINGS = 20;
const SEEN_SAVE_MS = 60 * 1000; // lastSeenAt is written at most this often, so a phone polling every few seconds doesn't rewrite agents.json.
const oneLine = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const time = (v) => (Number.isFinite(v) && v > 0 ? v : null);
const pairingOf = (p, createdAt, lastSeenAt, lastExportAt) => ({
  id: p.id, name: oneLine(p.name, 60) || 'Phone', platform: oneLine(p.platform, 20) || 'android', model: oneLine(p.model, 60),
  createdAt, lastSeenAt, lastExportAt, exportUntil: time(p.exportUntil), tokenHash: p.tokenHash
});
function loadPairings(list) {
  const out = [];
  for (const p of Array.isArray(list) ? list : []) {
    if (out.length >= MAX_PAIRINGS) break;
    if (!isObj(p) || !PAIRING_ID.test(p.id) || typeof p.name !== 'string' || !TOKEN_HASH.test(p.tokenHash)) continue;
    if (!out.some((x) => x.id === p.id)) out.push(pairingOf(p, time(p.createdAt) || Date.now(), time(p.lastSeenAt), time(p.lastExportAt)));
  }
  return out;
}
const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('base64url');
function remoteTokenFor(key) { return key ? hmac(key, 'rukoo-mcp-v1') : ''; }
const BRIDGE_DOWNLOAD = 'https://raw.githubusercontent.com/MajesteitBart/rukoo/<tag>/integrations/hermes/rukoo_bridge.py';
// One token per listener, so a local token that leaks is of no use from the tailnet.
function openclawTokenFor(key, remote = false) { return key ? hmac(key, remote ? 'rukoo-mcp-openclaw-remote-v1' : 'rukoo-mcp-openclaw-v1') : ''; }
const OPENCLAW_TOKEN_VAR = 'RUKOO_MCP_TOKEN';
function customTokenFor(seed, id, remote = false) { return seed && id ? hmac(seed, `${remote ? 'rukoo-mcp-custom-remote-v1' : 'rukoo-mcp-custom-v1'}:${id}`) : ''; }
const READ_ONLY_TOOLS = ['get_context', 'search_mail', 'read_message', 'read_attachment', 'read_chat_file', 'get_draft', 'read_skill', 'list_events', 'find_free_time'];
function loadCustom(list) {
  const out = [];
  for (const c of Array.isArray(list) ? list : []) {
    if (out.length >= CUSTOM_MAX) break;
    if (!isObj(c) || !CUSTOM_ID.test(c.id) || out.some((x) => x.id === c.id)) continue;
    const entry = mergeSection(CUSTOM_DEFAULTS, c);
    if (!CUSTOM_PROTOCOLS.includes(entry.protocol)) continue;
    if (!CUSTOM_PRESETS[entry.preset] || CUSTOM_PRESETS[entry.preset].protocol !== entry.protocol) entry.preset = entry.protocol;
    entry.name = oneLine(entry.name, 40) || CUSTOM_PRESETS[entry.preset].name;
    out.push(entry);
  }
  return out;
}
const OPENCLAW_AGENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
class AgentError extends Error { // The message is the bare code, so the renderer can localize it from Error.message after the IPC round trip.
  constructor(code, detail = '') { super(code); this.code = code; this.detail = String(detail || ''); }
}
function writeJsonAtomic(file, data) { writeJson(file, data); }
const clone = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const invalid = (detail) => new AgentError('invalid', detail);
function isTailscale(ip) {
  const m = /^100\.(\d+)\.\d+\.\d+$/.exec(String(ip || ''));
  return Boolean(m) && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}
function tailscaleAddress(interfaces = os.networkInterfaces) {
  let list = {};
  try { list = interfaces() || {}; } catch (_) { return ''; }
  for (const addrs of Object.values(list)) {
    for (const a of addrs || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal && isTailscale(a.address)) return a.address;
  }
  return '';
}
function mergeSection(defaults, stored) {
  const out = { ...defaults };
  if (!isObj(stored)) return out;
  for (const [k, def] of Object.entries(defaults)) {
    const v = stored[k];
    if (v !== undefined && (def === null ? typeof v === 'string' || v === null : typeof v === typeof def)) out[k] = v;
  }
  return out;
}
function text(value, max, field) {
  if (typeof value !== 'string') throw invalid(`${field} must be text`);
  const s = value.trim();
  if (s.length > max) throw invalid(`${field} is longer than ${max} characters`);
  return s;
}
function bool(value, field) { if (typeof value !== 'boolean') throw invalid(`${field} must be true or false`); return value; }
function shortcutList(value) {
  if (value === null) return null;
  if (!Array.isArray(value)) throw invalid('shortcuts must be a list');
  if (value.length > SHORTCUTS_MAX) throw invalid(`at most ${SHORTCUTS_MAX} shortcuts`);
  const seen = new Set();
  return value.map((entry) => {
    if (!isObj(entry)) throw invalid('a shortcut must be an object');
    const key = text(entry.key, 40, 'shortcut name').toLowerCase();
    if (!SHORTCUT_KEY.test(key)) throw invalid('a shortcut name has lowercase letters, digits and single hyphens');
    if (SHORTCUT_RESERVED.has(key)) throw invalid(`/${key} is taken`);
    if (seen.has(key)) throw invalid(`/${key} is there twice`);
    seen.add(key);
    const out = { key };
    if (entry.custom === true) out.custom = true;
    if (entry.hidden !== undefined && bool(entry.hidden, 'shortcut hidden')) out.hidden = true;
    const label = entry.label == null ? '' : text(entry.label, SHORTCUT_LABEL_MAX, 'shortcut label');
    const prompt = entry.prompt == null ? '' : text(entry.prompt, SHORTCUT_PROMPT_MAX, 'shortcut prompt');
    if (label) out.label = label; if (prompt) out.prompt = prompt;
    if (out.custom) {
      if (!label || !prompt) throw invalid(`/${key} needs a label and a prompt`);
      out.icon = SHORTCUT_ICONS.includes(entry.icon) ? entry.icon : 'sparkle';
      out.when = SHORTCUT_WHEN.includes(entry.when) ? entry.when : 'email';
    }
    return out;
  });
}
function storedShortcuts(value) { try { return value === undefined ? null : shortcutList(value); } catch (_) { return null; } }
function httpUrl(value, field) {
  const s = text(value, 300, field);
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch (_) { throw invalid(`${field} is not a valid URL`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw invalid(`${field} must start with http:// or https://`);
  if (u.username || u.password) throw invalid(`${field} must not contain credentials`);
  return s.replace(/\/+$/, '');
}
const str = (max) => (v, field) => text(v, max, field);
const matching = (max, re, message) => (v, field) => { const s = text(v, max, field); if (s && !re.test(s)) throw invalid(message); return s; };
function access(v, field) { if (!ACCESS.includes(v)) throw invalid(`${field} must be ask or full`); return v; }
const validPort = (n) => Number.isInteger(n) && n >= 1024 && n <= 65535;
function mcpPort(v) { const n = Number(v); if (!validPort(n)) throw invalid('mcp.port must be between 1024 and 65535'); return n; }
const UPDATES = {
  clark: { enabled: bool, name: (v, f) => text(v, 40, f) || DEFAULTS.clark.name, url: httpUrl, model: str(100) },
  claude: { enabled: bool, exe: str(500), configDir: str(500), model: str(100), access },
  codex: { enabled: bool, exe: str(500), model: str(100), access },
  openclaw: { enabled: bool, url: httpUrl, agent: matching(64, OPENCLAW_AGENT, 'openclaw.agent is an agent id: letters, digits, - and _'), model: str(100), remote: bool },
  mcp: { port: mcpPort, remote: bool, remoteHost: matching(255, /^[A-Za-z0-9.\-]+$/, 'mcp.remoteHost must be an IPv4 address or host name') },
  custom: { enabled: bool, name: (v, f, s) => oneLine(text(v, 40, f), 40) || CUSTOM_PRESETS[s.preset].name, url: httpUrl, model: str(100), remote: bool, history: bool },
  phone: { enabled: bool }
};
function applyPatch(name, p, s) { for (const [k, fn] of Object.entries(UPDATES[name])) if (k in p) s[k] = fn(p[k], `${name}.${k}`, s); }
const lines = (...parts) => parts.join('\n');
class AgentConfig {
  constructor({ file, secrets, interfaces = os.networkInterfaces } = {}) {
    Object.assign(this, { file, secrets: secrets || { encrypt: (s) => s, decrypt: (s) => s }, interfaces, data: clone(DEFAULTS) });
    Object.assign(this, { runtime: { localPort: null, remotePort: null, note: null }, seenSaved: new Map() });
  }
  load() {
    let stored = null; try { stored = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (_) { stored = null; }
    const s = isObj(stored) ? stored : {};
    this.data = {
      version: 1, defaultAgent: typeof s.defaultAgent === 'string' ? s.defaultAgent : DEFAULTS.defaultAgent,
      permission: PERMISSIONS.includes(s.permission) ? s.permission : DEFAULTS.permission, shortcuts: storedShortcuts(s.shortcuts),
      clark: mergeSection(DEFAULTS.clark, s.clark), claude: mergeSection(DEFAULTS.claude, s.claude), codex: mergeSection(DEFAULTS.codex, s.codex),
      openclaw: mergeSection(DEFAULTS.openclaw, s.openclaw), mcp: mergeSection(DEFAULTS.mcp, s.mcp),
      phone: { enabled: isObj(s.phone) && s.phone.enabled === true, pairings: loadPairings(isObj(s.phone) ? s.phone.pairings : []) },
      custom: loadCustom(s.custom) };
    if (!this.agentIds().includes(this.data.defaultAgent)) this.data.defaultAgent = DEFAULTS.defaultAgent;
    if (this.data.openclaw.agent && !OPENCLAW_AGENT.test(this.data.openclaw.agent)) this.data.openclaw.agent = '';
    for (const id of ['claude', 'codex']) if (!ACCESS.includes(this.data[id].access)) this.data[id].access = 'ask';
    if (!validPort(this.data.mcp.port)) this.data.mcp.port = DEFAULTS.mcp.port;
    if (!this.data.clark.name) this.data.clark.name = DEFAULTS.clark.name;
    return this;
  }
  save() { writeJsonAtomic(this.file, this.data); }
  decrypt(value) { if (!value) return ''; try { return this.secrets.decrypt(value); } catch (_) { return ''; } }
  get(section) {
    if (isCustomId(section)) {
      const c = this.custom(section);
      if (!c) return null;
      const { seed, ...rest } = c;
      return { ...rest, key: this.decrypt(c.key) };
    }
    if (SECRET_AGENTS.includes(section)) return { ...this.data[section], key: this.decrypt(this.data[section].key) };
    if (this.data[section] && isObj(this.data[section])) return { ...this.data[section] };
    return null;
  }
  agentIds() { return [...AGENT_IDS, ...(this.data.custom || []).map((c) => c.id)]; }
  hasAgent(id) { return this.agentIds().includes(id); }
  custom(id) { return (isCustomId(id) && (this.data.custom || []).find((c) => c.id === id)) || null; }
  agentData(id) { return isCustomId(id) ? this.custom(id) : AGENT_IDS.includes(id) ? this.data[id] : null; }
  enabled(id) { const d = this.agentData(id); return Boolean(d) && d.enabled !== false; }
  displayName(agent) {
    if (agent === 'clark') return this.data.clark.name || DEFAULTS.clark.name;
    if (isCustomId(agent)) { const c = this.custom(agent); return c ? c.name : 'Removed agent'; }
    return agent === 'claude' ? 'Claude' : agent === 'codex' ? 'Codex' : agent === 'openclaw' ? 'OpenClaw' : String(agent || '');
  }
  addCustom({ preset = 'runs', random = crypto.randomBytes } = {}) {
    const p = CUSTOM_PRESETS[preset];
    if (!p) throw invalid('preset must be booper, runs or openai');
    if (this.data.custom.length >= CUSTOM_MAX) throw invalid(`at most ${CUSTOM_MAX} custom agents`);
    let id = '';
    do id = `cx_${[...random(10)].map((b) => (b % 36).toString(36)).join('')}`; while (this.data.custom.some((c) => c.id === id));
    const taken = new Set(this.agentIds().map((a) => this.displayName(a).toLowerCase()));
    let name = p.name;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${p.name} ${n}`;
    // No seed yet (ensureSeed): adding an agent then works without the system keyring, which Linux needs for secrets.
    this.data.custom.push({ ...CUSTOM_DEFAULTS, id, preset, protocol: p.protocol, name, url: p.url });
    this.save();
    return id;
  }
  ensureSeed(id, random = crypto.randomBytes) {
    const c = this.custom(id);
    if (!c) throw invalid('unknown custom agent');
    if (c.seed && this.decrypt(c.seed)) return;
    c.seed = this.secrets.encrypt(random(32).toString('base64url')); this.save();
  }
  removeCustom(id) {
    const before = this.data.custom.length;
    this.data.custom = this.data.custom.filter((c) => c.id !== id);
    if (this.data.custom.length === before) return false;
    if (this.data.defaultAgent === id) this.data.defaultAgent = DEFAULTS.defaultAgent;
    this.save();
    return true;
  }
  address() { return this.data.mcp.remoteHost || tailscaleAddress(this.interfaces); }
  publicView() {
    const d = this.data;
    const { key, ...clark } = d.clark;
    const { key: openclawKey, ...openclaw } = d.openclaw;
    return {
      version: 1, defaultAgent: d.defaultAgent, permission: d.permission, shortcuts: d.shortcuts ? clone(d.shortcuts) : null,
      clark: { ...clark, hasKey: Boolean(key) }, claude: { ...d.claude }, codex: { ...d.codex }, openclaw: { ...openclaw, hasKey: Boolean(openclawKey) },
      custom: (d.custom || []).map(({ key: customKey, seed, ...c }) => ({ ...c, hasKey: Boolean(customKey) })),
      mcp: { port: d.mcp.port, remote: d.mcp.remote, remoteHost: d.mcp.remoteHost, address: this.address(),
        localPort: this.runtime.localPort, remotePort: this.runtime.remotePort, note: this.runtime.note ? { ...this.runtime.note } : null },
      phone: { enabled: d.phone.enabled, pairings: d.phone.pairings.map((p) => ({
        id: p.id, name: p.name, platform: p.platform, model: p.model, createdAt: p.createdAt, lastSeenAt: p.lastSeenAt, lastExportAt: p.lastExportAt,
        exportOpen: Boolean(p.exportUntil && p.exportUntil > Date.now()) })) }
    };
  }
  update(patch) {
    if (!isObj(patch)) throw invalid('patch must be an object');
    const next = clone(this.data);
    if ('defaultAgent' in patch) {
      if (!this.agentIds().includes(patch.defaultAgent)) throw invalid('defaultAgent must be clark, claude, codex, openclaw or a custom agent');
      next.defaultAgent = patch.defaultAgent;
    }
    if ('permission' in patch) {
      if (!PERMISSIONS.includes(patch.permission)) throw invalid('permission must be ask, auto or full');
      next.permission = patch.permission;
    }
    if ('shortcuts' in patch) next.shortcuts = shortcutList(patch.shortcuts);
    const section = (name) => {
      if (!(name in patch)) return;
      if (!isObj(patch[name])) throw invalid(`${name} must be an object`);
      applyPatch(name, patch[name], next[name]);
    };
    for (const name of ['clark', 'claude', 'codex', 'openclaw', 'mcp']) section(name);
    if ('custom' in patch) {
      if (!isObj(patch.custom)) throw invalid('custom must be an object');
      for (const [id, p] of Object.entries(patch.custom)) {
        const s = (next.custom || []).find((c) => c.id === id);
        if (!s) throw invalid('unknown custom agent');
        if (!isObj(p)) throw invalid('a custom agent must be an object');
        applyPatch('custom', p, s);
      }
    }
    section('phone');
    this.data = next; this.save();
    return this.publicView();
  }
  pairing(id) { return this.data.phone.pairings.find((p) => p.id === id) || null; }
  addPairing({ id, name, platform, model, tokenHash, exportUntil = null, now = Date.now() }) {
    if (this.data.phone.pairings.length >= MAX_PAIRINGS) return null;
    const p = pairingOf({ id, name, platform, model, tokenHash, exportUntil }, now, now, null);
    this.data.phone.pairings.push(p); this.seenSaved.set(id, now);
    this.save();
    return p;
  }
  removePairing(id) {
    const before = this.data.phone.pairings.length;
    this.data.phone.pairings = this.data.phone.pairings.filter((p) => p.id !== id);
    if (this.data.phone.pairings.length === before) return false;
    this.save();
    return true;
  }
  touchPairing(id, at = Date.now()) {
    const p = this.pairing(id);
    if (!p) return false;
    p.lastSeenAt = at;
    const saved = this.seenSaved.get(id);
    if (saved !== undefined && at - saved < SEEN_SAVE_MS) return false;
    this.seenSaved.set(id, at); this.save();
    return true;
  }
  setExportWindow(id, until, { exported = false, now = Date.now() } = {}) {
    const p = this.pairing(id);
    if (!p) return null;
    p.exportUntil = time(until); if (exported) p.lastExportAt = now;
    this.save();
    return p;
  }
  pairingHashes() { return this.data.phone.pairings.map((p) => ({ id: p.id, hash: Buffer.from(p.tokenHash, 'hex') })); }
  setSecret(agent, value) {
    const section = SECRET_AGENTS.includes(agent) ? this.data[agent] : this.custom(agent);
    if (!section) throw invalid('only clark, openclaw and custom agents have a secret');
    if (typeof value !== 'string' || value.length > 4000) throw invalid('key must be text');
    const v = value.trim();
    section.key = v ? this.secrets.encrypt(v) : null; this.save();
    return this.publicView();
  }
  remoteToken() { return remoteTokenFor(this.get('clark').key); }
  // The remote token stays empty while the user doesn't allow a remote gateway, so the Tailscale listener takes none.
  openclawToken(remote = false) { return remote && !this.data.openclaw.remote ? '' : openclawTokenFor(this.get('openclaw').key, remote); }
  customToken(id, remote = false) {
    const c = this.custom(id);
    if (!c || (remote && !(c.remote && c.enabled !== false))) return '';
    return customTokenFor(this.decrypt(c.seed), id, remote);
  }
  customSetup(id, { remote = false, host = '127.0.0.1', port = this.runtime.localPort || this.data.mcp.port } = {}) {
    const c = this.custom(id);
    const token = this.customToken(id, remote);
    if (!c || !token || !host || !port) return '';
    const url = `http://${host}:${port}/mcp`;
    const intro = `lets ${c.name} read mail, write drafts and ask for approval in Rukoo, ${remote ? 'from another computer in your tailnet' : 'on this computer'}.`;
    if (c.preset === 'booper') {
      return lines(`# Rukoo Mail: ${intro}`, '# 1. Give Booper this environment variable (in the environment its service starts with), replacing an older one:',
        `#      RUKOO_MCP_AUTHORIZATION=Bearer ${token}`, '# 2. Merge this block into booper.yaml (keep your other mcp servers) and restart Booper.',
        'mcp:', '  servers:', '    rukoo:', `      url: ${url}`, '      headersEnv: { Authorization: RUKOO_MCP_AUTHORIZATION }', '      tools: ["*"]',
        `      safeTools: [${READ_ONLY_TOOLS.join(', ')}]`, '');
    }
    return lines(`// Rukoo Mail: ${intro}`, '// Add this MCP server (Streamable HTTP) to the agent and restart it. The token is a secret.',
      JSON.stringify({ rukoo: { url, transport: 'streamable-http', headers: { Authorization: `Bearer ${token}` } } }, null, 2), '');
  }
  // The header names the variable, so the token stays out of openclaw.json. Android's McpSetup.openClaw copies the same text.
  openclawSetup({ remote = false, host = '127.0.0.1', port = this.runtime.localPort || this.data.mcp.port } = {}) {
    const token = this.openclawToken(remote);
    if (!token || !host || !port) return '';
    const server = { url: `http://${host}:${port}/mcp`, transport: 'streamable-http', headers: { Authorization: `Bearer \${${OPENCLAW_TOKEN_VAR}}` } };
    return lines(`# Step 1, not a command: put this line in the OpenClaw .env file, ~/.openclaw/.env or $OPENCLAW_STATE_DIR/.env, in place of any older ${OPENCLAW_TOKEN_VAR} line.`,
      `${OPENCLAW_TOKEN_VAR}=${token}`, '# Step 2: run this command where the gateway runs, then restart the gateway.', `openclaw mcp set rukoo '${JSON.stringify(server)}'`, '');
  }
  hermesSetup({ version = '' } = {}) {
    const port = this.data.mcp.port;
    const name = this.displayName('clark');
    const release = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version) ? `v${version}` : '';
    return lines(`# Rukoo Mail: lets ${name} read mail, write drafts and ask for approval in Rukoo, on any of your devices.`,
      ...(release
        ? [`# 1. Download the bridge for Rukoo ${version} to ~/.hermes/ on this machine:`, `#    curl -fsSL -o ~/.hermes/rukoo_bridge.py ${BRIDGE_DOWNLOAD.replace('<tag>', release)}`]
        : ['# 1. Copy rukoo_bridge.py (Rukoo: integrations/hermes) to ~/.hermes/ on this machine.']),
      '# 2. Merge this block into ~/.hermes/config.yaml (keep your other mcp_servers).', '# 3. Check it with: hermes mcp test rukoo',
      `# On each device, turn on Settings > Agents > "Let ${name} use Rukoo".`,
      'mcp_servers:', '  rukoo:', '    command: python3', '    args: ["${userHome}/.hermes/rukoo_bridge.py"]', '    env:', '      RUKOO_KEY: ${API_SERVER_KEY}',
      ...(port !== DEFAULTS.mcp.port ? [`      RUKOO_PORT: "${port}"`] : []), '    timeout: 120', '');
  }
}
function isCustomId(id) { return typeof id === 'string' && CUSTOM_ID.test(id); }
module.exports = {
  AgentConfig, AgentError, AGENT_IDS, CUSTOM_MAX, CUSTOM_PRESETS, READ_ONLY_TOOLS, isCustomId, customTokenFor, SECRET_AGENTS, EFFORTS, DEFAULTS,
  SHORTCUT_ICONS, SHORTCUTS_MAX, MAX_PAIRINGS, writeJsonAtomic, tailscaleAddress, isTailscale, remoteTokenFor, openclawTokenFor
};
