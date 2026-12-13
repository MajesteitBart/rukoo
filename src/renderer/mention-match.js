const OPENERS = /[\s([{"'“‘«]/u;
const MAX_QUERY = 40;
export function mentionToken(text, prev = '') {
  const at = text.lastIndexOf('@');
  if (at < 0) return null;
  const before = at > 0 ? text[at - 1] : prev;
  if (before && !OPENERS.test(before)) return null;
  const query = text.slice(at + 1).replace(/\u00a0/g, ' ');
  if (query.length > MAX_QUERY || /^\s/.test(query) || /\s\s/.test(query) || /\n/.test(query)) return null;
  return { start: at, query };
}
const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
const ADDRESS = /^[^@\s,;<>"]+@[^@\s,;<>"]+\.[^@\s,;<>"]+$/;
export function matchScore(person, query) {
  const q = fold(query);
  if (!q) return 1;
  const name = fold(person.name);
  if (name.startsWith(q)) return 4;
  const words = name.split(' ');
  for (let i = 1; i < words.length; i++) if (words.slice(i).join(' ').startsWith(q)) return 3;
  const local = fold(person.address).split('@')[0];
  return local.startsWith(q) || local.split(/[._+-]+/).some((part) => part.startsWith(q)) ? 2 : 0;
}
export function rankPeople({ query = '', thread = [], contacts = [], own = [], limit = 6 }) { // The thread's people, then the address book (not for a bare @), never your own addresses.
  const skip = new Set(own.map((a) => String(a || '').toLowerCase()));
  const names = new Map();
  for (const c of contacts) if (c && c.name && c.address) names.set(String(c.address).toLowerCase(), c.name);
  const seen = new Set();
  const pick = (list, inThread) => {
    const out = [];
    list.forEach((p, i) => {
      const address = String((p && p.address) || '').trim();
      const key = address.toLowerCase();
      if (!ADDRESS.test(address) || skip.has(key) || seen.has(key)) return;
      seen.add(key);
      const person = { name: String((p && p.name) || names.get(key) || '').trim(), address, thread: inThread };
      const score = Math.max(matchScore(person, query), names.has(key) ? matchScore({ name: names.get(key), address }, query) : 0);
      if (score) out.push({ person, score, i });
    });
    return out.sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.person);
  };
  const fromThread = pick(thread, true);
  const fromBook = fold(query) ? pick(contacts, false) : [];
  return [...fromThread, ...fromBook].slice(0, limit);
}
export function rankMembers({ query = '', members = [], recent = [], limit = 8 }) {
  const rank = new Map();
  for (const id of recent || []) if (!rank.has(id)) rank.set(id, rank.size);
  const seen = new Set();
  const hits = [];
  (members || []).forEach((m, i) => {
    if (!m || !m.id || seen.has(m.id)) return;
    seen.add(m.id);
    const score = matchScore({ name: m.name, address: '' }, query);
    if (score) hits.push({ m, score, recent: rank.has(m.id) ? rank.get(m.id) : Infinity, i });
  });
  return hits.sort((a, b) => b.score - a.score || a.recent - b.recent || a.i - b.i).slice(0, limit).map((x) => x.m);
}
export const mentionLabel = (person) => `@${String(person.name || '').trim() || String(person.address || '').split('@')[0]}`;
export function withoutAddress(text, address) {
  const a = String(address || '').trim();
  if (!a.includes('@')) return text;
  return String(text).split(new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')).join(a.split('@')[0]);
}
