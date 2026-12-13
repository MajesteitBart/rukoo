// The composer's formatting commands (contract 3.3), pure for node tests. Edits touch only selection edges and line
// starts, so they never reach into a chip; each edit's at is in the text as the edits before it left it.
export const FORMATS = ['bold', 'italic', 'strike', 'code', 'link', 'bullets', 'numbers', 'quote', 'codeBlock'];
const INLINE = { bold: ['**', ['**', '__']], italic: ['_', ['_', '*']], strike: ['~~', ['~~']], code: ['`', ['`']] };
export const SHORTCUTS = {
  bold: 'Ctrl+B',
  italic: 'Ctrl+I',
  strike: 'Ctrl+Shift+X',
  code: 'Ctrl+E',
  link: 'Ctrl+Shift+U',
  bullets: 'Ctrl+Shift+8',
  numbers: 'Ctrl+Shift+7',
  quote: 'Ctrl+Shift+9',
  codeBlock: 'Ctrl+Alt+Shift+C'
};
export function formatForKey(e) {
  if (!e || !(e.ctrlKey || e.metaKey)) return null;
  const key = String(e.key || '').toLowerCase();
  const digit = /^Digit(\d)$/.exec(String(e.code || ''))?.[1] || (/^\d$/.test(key) ? key : null);
  if (e.altKey) return e.shiftKey && (key === 'c' || e.code === 'KeyC') ? 'codeBlock' : null;
  if (e.shiftKey) {
    if (key === 'x' || e.code === 'KeyX') return 'strike';
    if (key === 'u' || e.code === 'KeyU') return 'link';
    return { 8: 'bullets', 7: 'numbers', 9: 'quote' }[digit] || null;
  }
  return { __proto__: null, b: 'bold', i: 'italic', e: 'code' }[key] || null;
}
export function applyEdits(text, edits) {
  let s = String(text);
  for (const e of edits) s = s.slice(0, e.at) + (e.ins || '') + s.slice(e.at + (e.del || 0));
  return s;
}
export function format(kind, text, start, end) {
  const s = String(text ?? '');
  const a = Math.max(0, Math.min(start, s.length));
  const b = Math.max(a, Math.min(end, s.length));
  if (INLINE[kind]) return inline(kind, s, a, b);
  if (kind === 'link') return link(s, a, b);
  if (kind === 'codeBlock') return codeBlock(s, a, b);
  if (kind === 'bullets' || kind === 'numbers' || kind === 'quote') return lines(kind, s, a, b);
  return null;
}
function inline(kind, s, a, b) {
  const [marker, alternatives] = INLINE[kind];
  if (b > a) { while (b > a && /\s/.test(s[b - 1])) b--; while (a < b && /\s/.test(s[a])) a++; }
  for (const m of alternatives) {
    const n = m.length;
    // Markers just outside the selection (also an empty pair around the caret), unless the run goes on: "***" around a selection is bold and italic, and Ctrl+I there must not take a star of the bold.
    if (a - n >= 0 && s.slice(a - n, a) === m && s.slice(b, b + n) === m && s[a - n - 1] !== m[0] && s[b + n] !== m[0]) return { edits: [{ at: b, del: n }, { at: a - n, del: n }], start: a - n, end: b - n };
    if (b - a >= 2 * n && s.slice(a, a + n) === m && s.slice(b - n, b) === m) return { edits: [{ at: b - n, del: n }, { at: a, del: n }], start: a, end: b - 2 * n };
  }
  const n = marker.length;
  return { edits: [{ at: b, ins: marker }, { at: a, ins: marker }], start: a + n, end: b + n };
}
const URL = /^(https?:\/\/|mailto:)\S+$/i;
function link(s, a, b) {
  if (b > a && URL.test(s.slice(a, b).trim())) return { edits: [{ at: b, ins: ')' }, { at: a, ins: '[](' }], start: a + 1, end: a + 1 };
  if (b > a) return { edits: [{ at: b, ins: ']()' }, { at: a, ins: '[' }], start: b + 3, end: b + 3 };
  return { edits: [{ at: a, ins: '[]()' }], start: a + 1, end: a + 1 };
}
const lineStart = (s, i) => s.lastIndexOf('\n', i - 1) + 1;
const lineEnd = (s, i) => { const n = s.indexOf('\n', i); return n < 0 ? s.length : n; };
function touched(s, a, b) {
  const last = b > a && s[b - 1] === '\n' ? b - 1 : b;
  const out = [];
  for (let i = lineStart(s, a); ; ) {
    out.push(i);
    const e = lineEnd(s, i);
    if (e >= last || e >= s.length) break;
    i = e + 1;
  }
  return out;
}
const PREFIX = { bullets: /^[-*+] /, numbers: /^\d{1,9}[.)] /, quote: /^> ?/ };
function lines(kind, s, a, b) {
  const starts = touched(s, a, b);
  const has = (i) => PREFIX[kind].exec(s.slice(i, lineEnd(s, i)));
  const all = starts.every((i) => has(i));
  const edits = [];
  for (const [i, n] of starts.map((i, n) => [i, n]).reverse()) {
    const line = s.slice(i, lineEnd(s, i));
    let del = 0, ins = '';
    if (all) del = has(i)[0].length;
    else if (has(i)) continue;
    else {
      for (const k of ['bullets', 'numbers']) { const m = k !== kind && kind !== 'quote' && PREFIX[k].exec(line); if (m) del = m[0].length; }
      ins = kind === 'bullets' ? '- ' : kind === 'numbers' ? `${n + 1}. ` : '> ';
    }
    edits.push({ at: i, del, ins });
  }
  return edits.length ? { edits, start: mapPos(a, edits), end: mapPos(b, edits) } : null;
}
export function mapPos(pos, edits) {
  let p = pos;
  for (const e of edits) {
    const del = e.del || 0;
    const ins = (e.ins || '').length;
    if (p < e.at) continue;
    p = p >= e.at + del ? p + ins - del : e.at + ins;
  }
  return p;
}
const FENCE = '```';
function codeBlock(s, a, b) {
  const first = lineStart(s, a);
  const lastEnd = lineEnd(s, b > a && s[b - 1] === '\n' ? b - 1 : b);
  const before = first > 0 ? s.slice(lineStart(s, first - 1), first - 1) : null;
  const after = lastEnd < s.length ? s.slice(lastEnd + 1, lineEnd(s, lastEnd + 1)) : null;
  if (b > a && before !== null && after !== null && /^```\w*$/.test(before) && after === FENCE) {
    const openAt = lineStart(s, first - 1);
    return { edits: [{ at: lastEnd, del: FENCE.length + 1 }, { at: openAt, del: first - openAt }], start: a - (first - openAt), end: b - (first - openAt) };
  }
  if (b > a) return { edits: [{ at: lastEnd, ins: `\n${FENCE}` }, { at: first, ins: `${FENCE}\n` }], start: a + FENCE.length + 1, end: b + FENCE.length + 1 };
  const lead = a === lineStart(s, a) ? '' : '\n';
  const tail = a === lineEnd(s, a) ? '' : '\n';
  const caret = a + lead.length + FENCE.length + 1;
  return { edits: [{ at: a, ins: `${lead}${FENCE}\n\n${FENCE}${tail}` }], start: caret, end: caret };
}
export function emojiToken(before) { // The ":code" being typed before the caret, for the completion list (contract 3.4).
  const m = /(^|[\s([{])(:([a-z0-9_+-]{2,40}))$/i.exec(String(before || ''));
  return m ? { start: m.index + m[1].length, query: m[3].toLowerCase() } : null;
}
export function emojiCode(before) {
  const m = /(^|[\s([{]):([a-z0-9_+-]{1,40}):$/i.exec(String(before || ''));
  return m ? { start: m.index + m[1].length, code: m[2].toLowerCase() } : null;
}
