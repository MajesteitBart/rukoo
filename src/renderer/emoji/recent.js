const RECENT = 'rukoo.chat.emoji.recent';
const SKIN = 'rukoo.chat.emoji.skin';
export const RECENT_LIMIT = 24;
const LONGEST = 64;
let recentHere = null, skinHere = null;
const isEmoji = (c) => typeof c === 'string' && c.length > 0 && c.length <= LONGEST && !/\s/.test(c);
const isTone = (n) => Number.isInteger(n) && n >= 1 && n <= 5;
function load(key) { try { return globalThis.localStorage.getItem(key); } catch { return null; } }
function save(key, value) {
  try {
    if (value === null) globalThis.localStorage.removeItem(key); else globalThis.localStorage.setItem(key, value);
    return true;
  } catch { return false; }
}
function clean(list) {
  const out = [];
  for (const c of Array.isArray(list) ? list : []) if (isEmoji(c) && !out.includes(c)) out.push(c);
  return out.slice(0, RECENT_LIMIT);
}
export function recentEmoji() {
  if (recentHere) return [...recentHere];
  try { return clean(JSON.parse(load(RECENT) || '[]')); } catch { return []; }
}
export function useEmoji(char) {
  if (!isEmoji(char)) return recentEmoji();
  const list = [char, ...recentEmoji().filter((c) => c !== char)].slice(0, RECENT_LIMIT);
  recentHere = save(RECENT, JSON.stringify(list)) ? null : list;
  return [...list];
}
export function skinTone() { if (skinHere !== null) return skinHere; const n = Number(load(SKIN)); return isTone(n) ? n : 0; }
export function setSkinTone(n) { const tone = isTone(n) ? n : 0; skinHere = save(SKIN, tone ? String(tone) : null) ? null : tone; return tone; }
