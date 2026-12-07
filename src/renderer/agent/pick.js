// Which agent a new chat starts on: the default, unless it is blocked, then the first ready agent (panel.js asks when the
// statuses come in). The stored default in Settings stays as it is. No imports: test/agent-pick.test.js loads this file
// on its own.
// Until these are fixed in Settings the agent cannot take a message; an offline agent can come back by itself. 'removed'
// is the panel's own state for a custom agent no longer in Settings; main never reports it.
export const BLOCKED = new Set(['unconfigured', 'disabled', 'missing', 'unauthorized', 'removed']);
const BUILT_IN = ['claude', 'codex', 'openclaw'];
const stateOf = (status, id) => (status && status[id] && typeof status[id].state === 'string' ? status[id].state : null);
export function fallbackOrder(agents) {
  const list = Array.isArray(agents) ? agents : [];
  return [...BUILT_IN.filter((id) => list.includes(id)), ...list.filter((id) => id !== 'clark' && !BUILT_IN.includes(id)), ...(list.includes('clark') ? ['clark'] : [])];
}
export const isBlocked = (status, id) => BLOCKED.has(stateOf(status, id));
export function readyAgents({ agents, status, except = null, limit = Infinity } = {}) {
  return fallbackOrder(agents).filter((id) => id !== except && stateOf(status, id) === 'ready').slice(0, limit);
}
export function startingAgent({ defaultAgent, agents, status } = {}) {
  if (!isBlocked(status, defaultAgent)) return defaultAgent;
  return readyAgents({ agents, status, except: defaultAgent, limit: 1 })[0] || defaultAgent;
}
const ruleAgent = (rule) => { if (!rule) return null; const id = startingAgent(rule); return Array.isArray(rule.agents) && rule.agents.includes(id) ? id : null; };
export function startDraft(rule, current) { return { agent: ruleAgent(rule) || current, hold: 'auto' }; }
export function keepDraft(draft) { return draft.hold === 'auto' ? { agent: draft.agent, hold: 'kept' } : draft; }
export function followDraft(draft, rule, written = false) {
  if (written) return keepDraft(draft);
  if (draft.hold !== 'auto') return draft;
  const id = ruleAgent(rule);
  return id && id !== draft.agent ? { agent: id, hold: 'auto' } : draft;
}
export function pickDraft(draft, id, convAgent = null) {
  if (convAgent && convAgent === id) return draft;
  return draft.agent === id && draft.hold === 'kept' ? draft : { agent: id, hold: 'kept' };
}
export function sendTarget({ shown, conv = null, draft }) {
  const agent = conv ? conv.agent : draft && draft.agent;
  if (!agent || shown !== agent) return null;
  return { agent, conv: conv ? conv.id : null };
}
export const TEXT_MAX = 20000; // The longest message text main takes (AGENT_TEXT_MAX in main.js; test/agent-draft.test.js checks they agree).
export const overLimit = (text) => Math.max(0, String(text || '').length - TEXT_MAX);
export function setupTarget({ state, enabled = true, fields = {} } = {}) {
  if (enabled === false || state === 'disabled') return 'enabled';
  if (state === 'unauthorized') { if (fields.replace) return 'replace'; if (fields.key) return 'key'; }
  if (state === 'missing' && fields.exe) return 'exe';
  const order = ['url', 'key', 'exe'];
  return order.find((k) => fields[k] && fields[k].empty) || order.find((k) => fields[k]) || (fields.replace ? 'replace' : null);
}
