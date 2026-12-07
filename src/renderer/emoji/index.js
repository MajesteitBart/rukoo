// The team chat's emoji from data-en.js and data-nl.js (scripts/emoji-data.js); no DOM, for test/chat-emoji.test.js.
// Emoji = { char, label, shortcodes, skins }: char without a tone, shortcodes without colons, skins light to dark or null.
const FE0F = '️';
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const labelWords = (label) => fold(label).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const codeWords = (code) => [code, ...code.split(/[_-]+/).filter(Boolean)];
const labelCode = (label) => fold(label).replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');
function toned(char, tone) {
  const points = [...char];
  if (points[1] === FE0F) points.splice(1, 1);
  points.splice(1, 0, String.fromCodePoint(0x1f3fa + tone));
  return points.join('');
}
export function withSkin(emoji, tone) {
  if (!emoji) return '';
  const n = Number(tone);
  return emoji.skins && Number.isInteger(n) && n >= 1 && n <= 5 ? emoji.skins[n - 1] : emoji.char;
}
function build({ groups: heads, emoji: text }) {
  const sections = text.split('\n\n');
  const all = [];
  const groups = heads.map(([id, label], g) => {
    const emoji = [];
    for (const line of (sections[g] || '').split('\n')) {
      if (!line) continue;
      const [char, label, codes = '', words = '', tones = ''] = line.split('\t');
      const shortcodes = codes ? codes.split(' ').map((c) => (c === '=' ? labelCode(label) : c)) : [];
      const skins = tones === '+' ? [1, 2, 3, 4, 5].map((t) => toned(char, t)) : tones ? tones.split(' ') : null;
      const e = Object.freeze({ char, label, shortcodes: Object.freeze(shortcodes), skins: skins && Object.freeze(skins) });
      emoji.push(e);
      all.push({ e, label: labelWords(label).join(' '), words: [...labelWords(label), ...shortcodes.flatMap(codeWords)], tags: words ? words.split(' ') : [] });
    }
    return Object.freeze({ id, label, emoji: Object.freeze(emoji) });
  });
  const codes = new Map();
  const chars = new Map();
  for (const { e } of all) {
    e.shortcodes.forEach((code, at) => { if (!codes.has(code) || codes.get(code).at > at) codes.set(code, { e, at }); });
    for (const c of [e.char, ...(e.skins || [])]) {
      if (!chars.has(c)) chars.set(c, e);
      const bare = c.replaceAll(FE0F, '');
      if (!chars.has(bare)) chars.set(bare, e);
    }
  }
  function search(query, limit = Infinity) {
    const q = fold(String(query ?? '')).trim().replace(/^:+/, '').replace(/:+$/, '').trim();
    const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : Infinity;
    if (!q || !max) return [];
    const asLabel = /^[\p{L}\p{N}]/u.test(q) ? labelWords(q).join(' ') : ''; // +1 and -1 are short codes only: their digits don't start a label.
    const words = q.split(/[^\p{L}\p{N}+]+/u).filter(Boolean);
    const ranks = [[], [], [], []];
    for (const item of all) {
      if (item.e.shortcodes.includes(q)) ranks[0].push(item.e);
      else if (asLabel && item.label.startsWith(asLabel)) ranks[1].push(item.e);
      else if (!words.length) continue;
      else if (words.every((w) => item.words.some((x) => x.startsWith(w)))) ranks[2].push(item.e);
      else if (words.every((w) => item.words.some((x) => x.startsWith(w)) || item.tags.some((x) => x.startsWith(w)))) ranks[3].push(item.e);
    }
    const first = codes.get(q)?.e;
    if (first) ranks[0] = [first, ...ranks[0].filter((e) => e !== first)];
    return ranks.flat().slice(0, max);
  }
  const byShortcode = (code) => codes.get(String(code ?? '').trim().toLowerCase().replace(/^:/, '').replace(/:$/, ''))?.e || null;
  function byChar(char) { const c = String(char ?? ''); return chars.get(c) || chars.get(c.replaceAll(FE0F, '')) || null; }
  return { groups: Object.freeze(groups), search, byShortcode, byChar };
}
const loaded = new Map();
const languageOf = (locale) => (String(locale ?? '').toLowerCase().split(/[-_]/)[0] === 'nl' ? 'nl' : 'en');
const importData = (lang) => (lang === 'nl' ? import('./data-nl.js') : import('./data-en.js'));
export function loadEmoji(locale) {
  const lang = languageOf(locale);
  if (!loaded.has(lang)) {
    const loading = importData(lang).catch((err) => (lang === 'en' ? Promise.reject(err) : importData('en'))).then(build);
    loading.catch(() => loaded.delete(lang));
    loaded.set(lang, loading);
  }
  return loaded.get(lang);
}
