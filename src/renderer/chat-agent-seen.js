import { api } from './ui.js';

const FRESH = 30000;
const WAIT = 1500;
const byWs = new Map();
let requests = 0;
const entryOf = (ws) => { if (!byWs.has(ws)) byWs.set(ws, { at: 0, seen: new Map(), loading: null, failedAt: 0, stored: 0 }); return byWs.get(ws); };
const seenMap = (agents) => new Map(agents.filter((a) => a && a.id).map((a) => [a.id, Number.isFinite(a.lastSeen) ? a.lastSeen : null]));
export function seenOf(ws, id) { const entry = byWs.get(ws); return entry && entry.seen.has(id) ? entry.seen.get(id) : undefined; }
export function rememberAgents(ws, agents, at = Date.now()) {
  if (!ws || !Array.isArray(agents)) return;
  Object.assign(entryOf(ws), { at, seen: seenMap(agents), failedAt: 0, stored: ++requests });
}
export function needsAsk(ws, maxAge = FRESH) {
  const entry = byWs.get(ws);
  if (!entry) return true;
  const now = Date.now();
  return !(entry.at && now - entry.at < maxAge) && !(entry.failedAt && now - entry.failedAt < maxAge) && !entry.loading;
}
export function refreshSeen(ws, { fresh = false } = {}) {
  const entry = entryOf(ws);
  if (entry.loading && !fresh) return entry.loading.promise;
  const n = ++requests;
  const current = () => byWs.get(ws) === entry;
  const done = () => { if (entry.loading && entry.loading.n === n) entry.loading = null; };
  const promise = api('chatAgents', ws).then((res) => {
    done();
    if (!current()) return null;
    const seen = seenMap((res && res.agents) || []);
    if (n > entry.stored) Object.assign(entry, { at: Date.now(), seen, failedAt: 0, stored: n });
    return seen;
  }, () => { done(); if (current() && n > entry.stored) entry.failedAt = Date.now(); return null; });
  entry.loading = { n, promise };
  return promise;
}
export function loadSeen(ws, { maxAge = FRESH } = {}) {
  const entry = byWs.get(ws);
  if (entry && entry.at && Date.now() - entry.at < maxAge) return Promise.resolve(entry.seen);
  return Promise.race([refreshSeen(ws), new Promise((resolve) => setTimeout(() => resolve(null), WAIT))]);
}
export function forgetSeen(ws) { if (ws === undefined) byWs.clear(); else byWs.delete(ws); }
