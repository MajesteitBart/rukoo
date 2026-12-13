// The reference runner's config (integrations/agent-runner) for a team chat agent. No imports and no DOM: the node tests
// load it from a data: URL. A backend that needs a secret names an environment variable (keyEnv), never the secret.
export const RUNNER_CONTEXT = Object.freeze({ threadMessages: 50, channelMessages: 20, maxChars: 30000 });
export const PLACEHOLDER_BACKEND = Object.freeze({ type: 'command', command: 'my-agent' });
export const KEY_ENV = Object.freeze({ hermes: 'HERMES_API_KEY', openclaw: 'OPENCLAW_GATEWAY_TOKEN', custom: 'AGENT_API_KEY' });
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const withModel = (backend, model) => (text(model) ? { ...backend, model: text(model) } : backend);
export function customKeyEnv(name) {
  const base = text(name).normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (!base) return KEY_ENV.custom;
  return /^[0-9]/.test(base) ? `AGENT_${base}_API_KEY` : `${base}_API_KEY`;
}
export function runnerAgents(config, names = {}) {
  const out = [];
  if (!config || typeof config !== 'object') return out;
  const on = (section) => Boolean(section) && section.enabled !== false;
  const label = (id, fallback) => text(names[id]) || fallback;
  const clark = config.clark;
  if (on(clark) && text(clark.url))
    out.push({ id: 'clark', name: label('clark', text(clark.name) || 'Hermes'), kind: 'hermes', backend: withModel({ type: 'runs', url: text(clark.url), ...(clark.hasKey ? { keyEnv: KEY_ENV.hermes } : {}) }, clark.model) });
  const oc = config.openclaw;
  if (on(oc) && text(oc.url)) {
    const headers = text(oc.model) ? { headers: { 'x-openclaw-model': text(oc.model) } } : {};
    out.push({ id: 'openclaw', name: label('openclaw', 'OpenClaw'), kind: 'openclaw', backend: { type: 'openai', url: text(oc.url), ...(oc.hasKey ? { keyEnv: KEY_ENV.openclaw } : {}), model: `openclaw/${text(oc.agent) || 'default'}`, ...headers } });
  }
  for (const [id, kind, fallback] of [['claude', 'claude', 'Claude Code'], ['codex', 'codex', 'Codex']]) {
    const section = config[id];
    if (!on(section)) continue;
    const exe = text(section.exe);
    const configDir = kind === 'claude' ? text(section.configDir) : '';
    out.push({ id, name: label(id, fallback), kind, backend: withModel({ type: kind, ...(exe ? { exe } : {}), ...(configDir ? { configDir } : {}) }, section.model) });
  }
  for (const c of Array.isArray(config.custom) ? config.custom : []) {
    if (!c || !on(c) || !text(c.url) || !['runs', 'openai'].includes(c.protocol)) continue;
    const name = text(c.name) || 'Agent';
    out.push({ id: String(c.id || ''), name: label(c.id, name), kind: 'custom', backend: withModel({ type: c.protocol, url: text(c.url), ...(c.hasKey ? { keyEnv: customKeyEnv(name) } : {}) }, c.model) });
  }
  return out;
}
export function runnerConfig({ server, workspace, key, backend = PLACEHOLDER_BACKEND }) {
  return { server: String(server || '').replace(/\/+$/, ''), workspace: String(workspace || ''), key: String(key || ''), backend: { ...backend }, context: { ...RUNNER_CONTEXT }, instructions: '' };
}
export const runnerText = (config) => `${JSON.stringify(config, null, 2)}\n`;
export const runnerEnv = (config) => (config && config.backend && config.backend.keyEnv ? [config.backend.keyEnv] : []);
export const OWN_PROGRAM = 'own';
export const PLAIN_AGENTS = Object.freeze([
  Object.freeze({ id: 'claude', name: 'Claude Code', kind: 'claude', backend: Object.freeze({ type: 'claude' }) }),
  Object.freeze({ id: 'codex', name: 'Codex', kind: 'codex', backend: Object.freeze({ type: 'codex' }) })
]);
const UNFIT = new Set(['disabled', 'unconfigured', 'missing']);
export function runnerChoices(config, { status = null, names = {} } = {}) {
  const stateOf = (id) => (status && status[id] && typeof status[id].state === 'string' ? status[id].state : null);
  const list = (config ? runnerAgents(config, names) : PLAIN_AGENTS.map((a) => ({ ...a, backend: { ...a.backend } }))) .filter((a) => !UNFIT.has(stateOf(a.id)))
    .map((a) => ({ ...a, ready: stateOf(a.id) === 'ready' }));
  const preferred = config && typeof config.defaultAgent === 'string' ? config.defaultAgent : null;
  const rank = (a) => (a.ready ? 0 : 2) + (a.id === preferred ? 0 : 1);
  return list.map((a, i) => [a, i]).sort((x, y) => rank(x[0]) - rank(y[0]) || x[1] - y[1]).map(([a]) => a);
}
export const STATUS_WAIT = 3000;
export async function askedRunnerChoices(config, statusOf, { wait = STATUS_WAIT } = {}) {
  if (!config) return [];
  const ids = runnerChoices(config).map((a) => a.id);
  const entries = await Promise.all(ids.map((id) => Promise.race([Promise.resolve().then(() => statusOf(id)).catch(() => null), new Promise((resolve) => setTimeout(() => resolve(null), wait))]).then((s) => [id, s])));
  return runnerChoices(config, { status: Object.fromEntries(entries.filter(([, s]) => s && typeof s === 'object')) });
}
export const RUNNER_COMMAND = 'node runner.js --config agent.json';
export const RUNNER_URL = 'https://github.com/MajesteitBart/rukoo/blob/main/integrations/agent-runner/README.md#get-the-runner';
export function useName(config, id) {
  const found = (config ? runnerAgents(config) : []).concat(PLAIN_AGENTS).find((a) => a.id === id);
  return found ? found.name : String(id || '');
}
export function agentCopies(runs, { ws, workspaces = [] } = {}) {
  const names = new Map((Array.isArray(workspaces) ? workspaces : []).filter((w) => w && typeof w.id === 'string').map((w) => [w.id, String(w.name || '')]));
  return (Array.isArray(runs) ? runs : []) .filter((r) => r && r.ws !== ws && names.has(r.ws) && typeof r.agent === 'string' && text(r.use))
    .map((r) => ({ ws: r.ws, agent: r.agent, name: text(r.name), use: text(r.use), workspace: names.get(r.ws) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.workspace.localeCompare(b.workspace));
}
export function copiedSettings(copy, agent = null) {
  const answers = agent && ['everyone', 'sponsor', 'members'].includes(agent.answers) ? agent.answers : 'sponsor';
  return { name: text((agent && agent.name) || (copy && copy.name)).slice(0, 200), answers: answers === 'members' ? 'sponsor' : answers, agents: Boolean(agent && agent.agents), use: copy ? copy.use : '', chosenDropped: answers === 'members', unread: !agent };
}
// By the code the runner reported (agent-runner backends.js BackendError): the catalogs' words, never the runner's.
const FAILED = { timeout: 'failedTimeout', exit: 'failedExit', empty: 'failedEmpty', offline: 'failedOffline' };
function failureText(f, { t, use }) {
  if (f.code === 'missing') return { text: t('chat.agents.run.missing', { use }), tone: 'error' };
  if (f.code === 'http' && Number.isSafeInteger(f.status)) return { text: t('chat.agents.run.failedHttp', { use, status: f.status }), tone: 'warn' };
  return { text: t(`chat.agents.run.${FAILED[f.code] || 'failed'}`, { use }), tone: 'warn' };
}
export function runStateText(run, { t, use = '', locale = 'en', now = Date.now() }) {
  if (!run) return null;
  const error = (text) => ({ text, tone: 'error' });
  switch (run.phase) {
    case 'starting': return run.unreachable ? { text: t('chat.agents.run.startingOffline'), tone: 'warn' } : { text: t('chat.agents.run.starting'), tone: 'busy' };
    case 'running': {
      if (run.stale) return { text: t('chat.agents.run.stale'), tone: 'busy' };
      const p = run.problem;
      if (p && p.code === 'missing') return error(t('chat.agents.run.missing', { use }));
      if (p && p.code === 'unreachable') return error(t('chat.agents.run.unreachable', { use }));
      if (p && p.code === 'backend_key') return error(t('chat.agents.run.backendKey', { use }));
      if (p) return error(t('chat.agents.run.problem', { use }));
      if (run.unreachable) return { text: t('chat.agents.run.offline'), tone: 'warn' };
      if (run.failure && !(run.answeredAt > run.failure.at)) return failureText(run.failure, { t, use });
      if (run.channels === 0) return { text: t('chat.agents.run.noChannel'), tone: 'warn' };
      return { text: t('chat.agents.run.running'), tone: 'ok' };
    }
    case 'changed': return error(t(run.gone ? 'chat.agents.run.gone' : 'chat.agents.run.changed', { use }));
    case 'waiting': {
      const seconds = Math.max(1, Math.round(((run.retryAt || now) - now) / 1000));
      const time = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(seconds < 90 ? seconds : Math.round(seconds / 60), seconds < 90 ? 'second' : 'minute');
      return { text: t('chat.agents.run.waiting', { time }), tone: 'warn' };
    }
    case 'refused': return error(t('chat.agents.run.refused'));
    case 'error': {
      const code = run.error && run.error.code;
      if (code === 'unknown_backend') return error(t('chat.agents.run.unknownUse'));
      if (code === 'missing') return error(t('chat.agents.run.missing', { use }));
      if (code === 'key_unreadable') return error(t('chat.agents.run.keyUnreadable'));
      if (code === 'unresolved') return error(t('chat.agents.run.unresolved', { use }));
      if (code === 'plain_http') return error(t('chat.agents.run.plainHttp', { use }));
      return error(t('chat.agents.run.cantStart'));
    }
    default: return { text: t('chat.agents.run.stopped'), tone: 'off' };
  }
}
export const KEEPS_TOOLS = Object.freeze(['hermes', 'openclaw', 'custom']);
export const keepsTools = (choice) => Boolean(choice) && KEEPS_TOOLS.includes(choice.kind);
export const KEY_MASK = '••••••••••••';
export const ELSEWHERE_WITHIN = 10 * 60 * 1000;
export function ranElsewhere(lastSeen, run, now = Date.now()) {
  if (!Number.isFinite(lastSeen) || now - lastSeen > ELSEWHERE_WITHIN) return false;
  const here = Math.max(0, ...[run && run.stoppedAt, run && run.passAt, run && run.connectedAt].filter(Number.isFinite));
  return lastSeen > here + 60 * 1000;
}
export function agentSeenText(lastSeen, { t, locale, now = Date.now() }) {
  if (lastSeen === undefined) return '';
  if (lastSeen === null || !Number.isFinite(lastSeen)) return t('chat.agents.neverActive');
  return t('chat.agents.lastActive', { date: sinceText(lastSeen, now, locale) });
}
export function sinceText(at, now, locale) {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const minutes = Math.max(1, Math.floor((now - at) / 60000));
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  if (hours < 24) return rtf.format(-hours, 'hour');
  if (days < 7) return rtf.format(-days, 'day');
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', ...(new Date(at).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) }).format(at);
}
