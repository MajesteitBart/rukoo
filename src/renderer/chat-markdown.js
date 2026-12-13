// Team chat Markdown read into blocks and inline nodes, never HTML; no DOM, so test/chat-markdown.test.js runs it in
// Node. Mentions are single tokens that formatting may wrap but nothing splits. Every step reads the text once and
// every search ahead remembers how far it got, so time stays linear even with long runs of *, _, ` or [ that never close.
import { validMentions } from './chat-text.js';
import { findUrls } from './linkify.js';

const ESCAPABLE = '\\`*_~[]()#>-+.!';
const MAX_DEPTH = 20;
const FENCE = /^```[ \t]*([A-Za-z0-9_+#.-]*)[ \t]*$/;
const FENCE_END = /^```[ \t]*$/;
const HEADING = /^(#{1,3}) /;
const LIST = /^([ \t]*)(?:([-*+])|(\d{1,9})[.)]) /;
const isSpace = (c) => c !== '' && /\s/u.test(c);
const isWord = (c) => c !== '' && /[\p{L}\p{N}\p{M}]/u.test(c);
function charBefore(s, pos, from) {
  if (pos <= from) return '';
  const low = s.charCodeAt(pos - 1);
  if (low >= 0xdc00 && low <= 0xdfff && pos - 2 >= from) { const high = s.charCodeAt(pos - 2); if (high >= 0xd800 && high <= 0xdbff) return s.slice(pos - 2, pos); }
  return s[pos - 1];
}
const charAt = (s, pos, to) => (pos >= to ? '' : s.codePointAt(pos) > 0xffff && pos + 1 < to ? s.slice(pos, pos + 2) : s[pos]);
function safeHref(href) {
  if (!href || /[\u0000-\u001f\u007f]/.test(href)) return false;
  const url = URL.parse(href);
  if (url?.protocol === 'mailto:') return /^mailto:./i.test(href);
  if (url?.protocol === 'http:' || url?.protocol === 'https:') return /^https?:\/\//i.test(href) && Boolean(url.hostname);
  return false;
}
function inline(t, marks) {
  const mask = new Uint8Array(t.length);
  for (const m of marks) mask.fill(1, m.from, m.to);
  return build(t, linkify(t, merge(scan(t, marks, mask))), 0, t.length);
}
function scan(t, marks, mask) {
  const atoms = [];
  let i = 0, plain = 0, mi = 0;
  const flush = () => { if (i > plain) atoms.push({ k: 'text', s: t.slice(plain, i), start: plain, end: i }); plain = i; };
  const put = (atom) => { flush(); atoms.push(atom); i = plain = atom.end; };
  const escaped = (j) => t[j] === '\\' && j + 1 < t.length && ESCAPABLE.includes(t[j + 1]) && !mask[j + 1];
  const runEnd = (p) => { while (p < t.length && t[p] === '`' && !mask[p]) p++; return p; };
  let runs = null;
  const closing = (length, after) => {
    if (!runs) {
      runs = new Map();
      for (let p = 0; p < t.length; p++) {
        if (t[p] !== '`' || mask[p]) continue;
        const q = runEnd(p);
        if (!runs.has(q - p)) runs.set(q - p, { at: [], next: 0 });
        runs.get(q - p).at.push(p);
        p = q - 1;
      }
    }
    const run = runs.get(length);
    if (!run) return -1;
    while (run.next < run.at.length && run.at[run.next] < after) run.next++;
    return run.next < run.at.length ? run.at[run.next] : -1;
  };
  const address = (p) => {
    let depth = 0, href = '';
    for (let j = p; j < t.length; j++) {
      const c = t[j];
      if (mask[j] || isSpace(c) || '[]<>'.includes(c)) return null;
      if (escaped(j)) href += t[++j];
      else if (c === ')' && depth-- === 0) return { href, end: j + 1 }; else { if (c === '(') depth++; href += c; }
    }
    return null;
  };
  const brackets = [];
  while (i < t.length) {
    while (mi < marks.length && marks[mi].from < i) mi++;
    if (marks[mi]?.from === i) {
      const m = marks[mi++];
      put({ k: 'mention', actor: m.actor, text: t.slice(m.from, m.to), me: m.me, start: m.from, end: m.to });
      continue;
    }
    const c = t[i];
    if (escaped(i)) put({ k: 'lit', s: t[i + 1], start: i, end: i + 2 });
    else if (c === '`') {
      const end = runEnd(i);
      const close = closing(end - i, end);
      if (close < 0) i = end;
      else {
        let code = t.slice(end, close);
        if (code.length > 1 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
        put({ k: 'code', text: code, start: i, end: close + (end - i) });
      }
    } else if (c === '[') {
      flush();
      brackets.push({ at: atoms.length, start: i });
      put({ k: 'text', s: '[', start: i, end: i + 1 });
    } else if (c === ']' && brackets.length) {
      flush();
      const open = brackets.pop();
      const link = atoms.length > open.at + 1 && t[i + 1] === '(' ? address(i + 2) : null;
      if (link && safeHref(link.href)) {
        const label = atoms.splice(open.at).slice(1);
        put({ k: 'link', href: link.href, children: label, start: open.start, end: link.end, from: open.start + 1, to: i });
        brackets.length = 0;
      } else i++;
    } else i++;
  }
  flush();
  return atoms;
}
function merge(atoms) {
  const out = [];
  for (const a of atoms) {
    const last = out.at(-1);
    if (a.k === 'text' && last?.k === 'text' && last.end === a.start) out[out.length - 1] = { ...last, s: last.s + a.s, end: a.end }; else out.push(a);
  }
  return out;
}
function linkify(t, atoms) {
  const out = [];
  for (const a of atoms) {
    if (a.k !== 'text') { out.push(a); continue; }
    let opener;
    const firstOpener = () => {
      if (opener === undefined) {
        opener = -1;
        for (let p = a.s.indexOf('_'); p >= 0 && opener < 0; p = a.s.indexOf('_', p + 1)) if (!isWord(charBefore(t, a.start + p, 0))) opener = p;
      }
      return opener;
    };
    let at = 0;
    for (const url of findUrls(a.s)) {
      let { text, href } = url;
      const under = /_{1,2}$/.exec(text)?.[0].length || 0;
      if (under && text.length - under > 8 && firstOpener() >= 0 && firstOpener() < url.start) { text = text.slice(0, -under); href = href.slice(0, -under); }
      if (url.start > at) out.push({ k: 'text', s: a.s.slice(at, url.start), start: a.start + at, end: a.start + url.start });
      out.push({ k: 'url', text, href, start: a.start + url.start, end: a.start + url.start + text.length });
      at = url.start + text.length;
    }
    if (!at) out.push(a); else if (at < a.s.length) out.push({ k: 'text', s: a.s.slice(at), start: a.start + at, end: a.end });
  }
  return out;
}
function delimiters(t, atoms, from, to) {
  const out = [];
  for (const a of atoms) {
    if (a.k !== 'text') { out.push(a); continue; }
    const s = a.s;
    let plain = 0;
    for (let p = 0; p < s.length; ) {
      const c = s[p];
      if (c !== '*' && c !== '_' && c !== '~') { p++; continue; }
      let q = p;
      while (q < s.length && s[q] === c) q++;
      if (c === '~' && q - p !== 2) { p = q; continue; }
      if (p > plain) out.push({ k: 'text', s: s.slice(plain, p) });
      const before = charBefore(t, a.start + p, from);
      const after = charAt(t, a.start + q, to);
      let canOpen = after !== '' && !isSpace(after), canClose = before !== '' && !isSpace(before);
      if (c === '_') { canOpen &&= !isWord(before); canClose &&= !isWord(after); }
      out.push({ k: 'delim', ch: c, count: q - p, canOpen, canClose, opens: [], closes: [] });
      p = plain = q;
    }
    if (plain < s.length) out.push({ k: 'text', s: plain ? s.slice(plain) : s });
  }
  return out;
}
function emphasis(atoms) {
  const stacks = { '*': [], _: [], '~': [] };
  atoms.forEach((d, pos) => {
    if (d.k !== 'delim') return;
    d.pos = pos;
    const own = stacks[d.ch];
    while (d.canClose && d.count > 0 && own.length) {
      const o = own.at(-1);
      const use = d.ch === '~' ? 2 : o.count >= 2 && d.count >= 2 ? 2 : 1;
      const type = d.ch === '~' ? 'strike' : use === 2 ? 'strong' : 'em';
      o.opens.push(type);
      d.closes.push(type);
      o.count -= use;
      d.count -= use;
      for (const stack of Object.values(stacks)) while (stack.length && stack.at(-1).pos > o.pos) stack.pop();
      if (!o.count) own.pop();
    }
    if (d.count > 0 && d.canOpen) own.push(d);
  });
}
const MARKER = { strong: 2, em: 1, strike: 2 };
function build(t, atoms, from, to) {
  const list = delimiters(t, atoms, from, to);
  emphasis(list);
  const root = [];
  const stack = [{ children: root }];
  const add = (node) => {
    const children = stack.at(-1).children;
    const last = children.at(-1);
    if (node.type === 'text' && !node.text) return;
    if (node.type === 'text' && last?.type === 'text') last.text += node.text; else children.push(node);
  };
  for (const a of list) {
    if (a.k === 'text' || a.k === 'lit') add({ type: 'text', text: a.s });
    else if (a.k === 'code') add({ type: 'code', text: a.text });
    else if (a.k === 'mention') add({ type: 'mention', actor: a.actor, text: a.text, me: a.me });
    else if (a.k === 'url') add({ type: 'link', href: a.href, children: [{ type: 'text', text: a.text }] });
    else if (a.k === 'link') add({ type: 'link', href: a.href, children: build(t, merge(a.children), a.from, a.to) });
    else if (a.k === 'delim') {
      for (let n = 0; n < a.closes.length; n++) { const top = stack.pop(); if (top.marker) add({ type: 'text', text: top.marker }); }
      add({ type: 'text', text: a.ch.repeat(a.count) });
      for (let n = a.opens.length - 1; n >= 0; n--) {
        const type = a.opens[n];
        if (stack.length > MAX_DEPTH) {
          const marker = a.ch.repeat(MARKER[type]);
          add({ type: 'text', text: marker });
          stack.push({ children: stack.at(-1).children, marker });
        } else {
          const node = { type, children: [] };
          add(node);
          stack.push({ children: node.children });
        }
      }
    }
  }
  return root;
}
function lines(s) {
  const out = [];
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c !== 10 && c !== 13) continue;
    out.push([start, i]);
    if (c === 13 && s.charCodeAt(i + 1) === 10) i++;
    start = i + 1;
  }
  out.push([start, s.length]);
  return out;
}
function columns(indent) {
  let n = 0;
  for (const c of indent) n = c === '\t' ? n + 4 - (n % 4) : n + 1;
  return n;
}
export function parse(text, mentions, { me = null, blocked = false } = {}) {
  const s = typeof text === 'string' ? text : '';
  if (!s) return [];
  const marks = (blocked ? [] : validMentions(s, mentions)).filter((m) => !/[\n\r]/.test(s.slice(m.from, m.to)));
  const mask = new Uint8Array(s.length);
  for (const m of marks) mask.fill(1, m.from, m.to);
  const free = (a, b) => !mask.subarray(a, b).includes(1);
  let mi = 0;
  const marksIn = (a, b) => {
    while (mi < marks.length && marks[mi].from < a) mi++;
    const out = [];
    for (; mi < marks.length && marks[mi].from < b; mi++) {
      const m = marks[mi];
      if (m.to <= b) out.push({ actor: m.actor, from: m.from - a, to: m.to - a, me: Boolean(me) && m.actor === me });
    }
    return out;
  };
  const content = (a, b) => inline(s.slice(a, b), marksIn(a, b));
  const all = lines(s);
  const blocks = [];
  let open = null;
  for (let n = 0; n < all.length; n++) {
    const [start, end] = all[n];
    const line = s.slice(start, end);
    const fence = free(start, end) && FENCE.exec(line);
    if (fence) {
      const body = [];
      for (n++; n < all.length; n++) { const l = s.slice(all[n][0], all[n][1]); if (FENCE_END.test(l)) break; body.push(l); }
      blocks.push({ type: 'code', lang: fence[1] || null, text: body.join('\n') });
      open = null;
      continue;
    }
    if (!line.trim()) { open = null; continue; }
    const heading = HEADING.exec(line);
    if (heading && free(start, start + heading[0].length) && line.slice(heading[0].length).trim()) {
      const lead = line.length - line.slice(heading[0].length).trimStart().length;
      const trail = line.length - line.trimEnd().length;
      blocks.push({ type: 'heading', level: heading[1].length, content: content(start + lead, end - trail) });
      open = null;
      continue;
    }
    if (line[0] === '>' && free(start, start + 1)) {
      const skip = line[1] === ' ' && free(start + 1, start + 2) ? 2 : 1;
      if (open?.type !== 'quote') blocks.push((open = { type: 'quote', lines: [] }));
      open.lines.push(content(start + skip, end));
      continue;
    }
    const item = LIST.exec(line);
    if (item && free(start, start + item[0].length)) {
      const ordered = item[3] !== undefined;
      const number = ordered ? Number(item[3]) : null;
      const cols = columns(item[1]);
      if (open?.type === 'list') {
        const { levels } = open;
        while (levels.length > 1 && cols < levels.at(-1)) levels.pop();
        if (cols >= levels.at(-1) + 2 && levels.length < 3) levels.push(cols);
        if (levels.length === 1 && ordered !== open.ordered) open = null;
      }
      if (open?.type !== 'list') blocks.push((open = { type: 'list', ordered, start: number ?? 1, items: [], levels: [cols] }));
      const rest = line.slice(item[0].length);
      const lead = item[0].length + rest.length - rest.trimStart().length;
      open.items.push({ depth: open.levels.length - 1, content: content(start + lead, end), ordered, number });
      continue;
    }
    if (open?.type !== 'paragraph') blocks.push((open = { type: 'paragraph', lines: [] }));
    open.lines.push(content(start, end));
  }
  for (const b of blocks) if (b.type === 'list') delete b.levels;
  return blocks;
}
function inlineText(nodes, out) { for (const node of nodes) node.children ? inlineText(node.children, out) : out.push(node.text); return out; }
const join = (nodes) => inlineText(nodes, []).join('');
export function plainText(text, mentions = []) {
  const out = [];
  for (const b of parse(text, mentions)) {
    if (b.type === 'paragraph' || b.type === 'quote') for (const l of b.lines) out.push(join(l));
    else if (b.type === 'heading') out.push(join(b.content));
    else if (b.type === 'list') for (const item of b.items) out.push(join(item.content)); else out.push(b.text);
  }
  return out.join('\n');
}
