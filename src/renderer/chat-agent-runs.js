import { api } from './ui.js'; // The team chat agents this computer runs (src/main/agent-runs.js), never a key. The browser app runs none.

const WEB = window.mail?.platform === 'web';
let snap = { available: false, runs: [] }, seq = 0;
const listeners = new Set();
function apply(next) {
  if (!next || typeof next !== 'object' || !Array.isArray(next.runs)) return;
  snap = next;
  for (const fn of [...listeners]) { try { fn(snap); } catch (_) {} }
}
if (!WEB && typeof window.mail?.on === 'function') {
  window.mail.on(({ type, payload } = {}) => { if (type !== 'agent-runs') return; seq += 1; apply(payload); });
}
export function loadRuns() {
  if (WEB) return Promise.resolve(snap);
  const at = seq;
  return api('agentRuns').then((next) => { if (seq === at) apply(next); return snap; }, () => snap);
}
export const runsNow = () => snap;
export const runOf = (ws, agent) => snap.runs.find((r) => r.ws === ws && r.agent === agent) || null;
export function onRuns(fn) { listeners.add(fn); return () => listeners.delete(fn); }
if (!WEB) loadRuns();
