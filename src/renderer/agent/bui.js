// Ported from Beautiful UI (beautifului.dev), MIT License, Copyright (c) 2026 Shane Levine.
// Vanilla DOM ports of the components the agent panel uses. No HTML strings for anything the agent or
// the user wrote: text goes in through textContent. Every label is a parameter; there is no i18n here.
// h('div', { class, text, title, onClick, style: {…} }, ...children). Strings become text nodes. Team chat's log
// (chat-view.js) builds its rows with it too, so people's text reaches the DOM the same way.
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'style') Object.assign(el.style, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value); else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) if (child != null && child !== false) el.append(child);
  return el;
}
// Static SVG markup only; never pass agent text through here.
function svgFrom(markup) { const tpl = document.createElement('template'); tpl.innerHTML = markup; return tpl.content.firstElementChild; }
const SHIELD = '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>';
const FILE = '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>';
const ICONS = {
  plus: ['<path d="M12 5v14M5 12h14"/>', 2], clock: ['<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', 2],
  more: ['<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></g>', 2],
  send: ['<path d="M12 19V5M5 12l7-7 7 7"/>', 2.4], stop: ['<rect x="4.5" y="4.5" width="15" height="15" rx="3" fill="currentColor" stroke="none"/>', 0],
  check: ['<path d="M20 6L9 17l-5-5"/>', 2.5], x: ['<path d="M18 6L6 18M6 6l12 12"/>', 2.2], chevron: ['<path d="M6 9l6 6 6-6"/>', 2.2],
  'chevron-up': ['<path d="M18 15l-6-6-6 6"/>', 2.2], 'chevron-right': ['<path d="M9 6l6 6-6 6"/>', 2.2],
  file: [`${FILE}<path d="M14 2v6h6"/>`, 1.8], 'file-text': [`${FILE}<path d="M14 2v6h6M8 13h8M8 17h6"/>`, 1.8],
  image: ['<rect x="3" y="3" width="18" height="18" rx="2.5"/><circle cx="9" cy="9" r="2"/><path d="m21 15-4.6-4.6a1.5 1.5 0 0 0-2.1 0L5 21"/>', 1.8],
  clip: ['<path d="m21.4 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>', 1.8],
  globe: ['<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>', 1.8],
  layers: ['<path d="M12 2 2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5M2 12l10 5 10-5"/>', 1.8], chart: ['<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', 1.8],
  mic: ['<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"/>', 2],
  sparkle: ['<path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" fill="currentColor" stroke="none"/>', 0],
  search: ['<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>', 2], mail: ['<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 7.5 8.5 6 8.5-6"/>', 1.8],
  list: ['<path d="M4 6h16M4 12h16M4 18h10"/>', 2.2], 'list-check': ['<path d="m3 17 2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8"/>', 2],
  link: ['<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>', 1.8],
  'arrow-right': ['<path d="M5 12h14M12 5l7 7-7 7"/>', 2], 'arrow-out': ['<path d="M7 17L17 7M7 7h10v10"/>', 2.5],
  undo: ['<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>', 1.8], pen: ['<path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/>', 2],
  terminal: ['<path d="M4 17l6-5-6-5M12 19h8"/>', 2], retry: ['<path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6"/>', 2],
  copy: ['<rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', 1.8],
  shield: [`${SHIELD}<path d="m9 12 2 2 4-4"/>`, 1.8], 'shield-half': [`${SHIELD}<path d="M12 22V2"/>`, 1.8],
  'shield-off': ['<path d="m2 2 20 20"/><path d="M5 5a1 1 0 0 0-1 1v7c0 5 3.5 7.5 7.67 8.94a1 1 0 0 0 .67.01c2.35-.82 4.48-1.97 5.9-3.71"/><path d="M9.31 3.65a12.25 12.25 0 0 0 1.93-1.37 1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1v7a9.78 9.78 0 0 1-.08 1.26"/>', 1.8],
  wrench: ['<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>', 1.8],
  person: ['<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>', 1.8], calendar: ['<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4"/>', 1.8],
  info: ['<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.2"/>', 2], minus: ['<path d="M5 12h14"/>', 2.5], bolt: ['<path d="M13 2 4.5 13.5H12L11 22l8.5-11.5H12z"/>', 1.8],
  skill: ['<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>', 1.85],
  sliders: ['<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>', 1.8]
};
export function icon(name, size = 16, strokeWidth) {
  if (name === 'spinner') return h('span', { class: 'bui-spin', 'aria-hidden': 'true' });
  const key = Object.hasOwn(ICONS, name) ? name : 'wrench';
  const [paths, width] = ICONS[key];
  const sw = Number(strokeWidth ?? width) || 0;
  const stroke = sw ? `stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"` : 'stroke="none"';
  return svgFrom(`<svg width="${Number(size) || 16}" height="${Number(size) || 16}" viewBox="0 0 24 24" fill="none" ${stroke} aria-hidden="true" data-icon="${key}">${paths}</svg>`);
}
export function gauge(level = null, size = 13) {
  let mark = '<circle cx="12" cy="17" r="1.3" fill="currentColor" stroke="none"/>';
  if (typeof level === 'number' && Number.isFinite(level)) {
    const a = Math.PI * (1 - Math.max(0, Math.min(1, level)));
    mark = `<path d="M12 17l${(6.5 * Math.cos(a)).toFixed(2)} ${(-6.5 * Math.sin(a)).toFixed(2)}"/>`;
  }
  const n = Number(size) || 13;
  return svgFrom(`<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" data-icon="gauge"><path d="M3.5 17a8.5 8.5 0 1 1 17 0"/>${mark}</svg>`);
}
function hueOf(text) { let v = 7; for (const c of String(text || '').toLowerCase()) v = (v * 31 + c.charCodeAt(0)) % 360; return v; }
function initialsOf(label) {
  const raw = String(label || '?').replace(/\(.*?\)|["'<>[\]]/g, ' ').trim();
  const words = raw.includes('@') && !raw.includes(' ') ? [raw.split('@')[0]] : raw.split(/[\s._-]+/).filter(Boolean);
  if (!words.length) return '?';
  const first = [...words[0]];
  const last = words.length > 1 ? [...words[words.length - 1]] : [];
  return (first[0] + (last[0] || first[1] || '')).toUpperCase();
}
export function monogram({ label = '', hue, size = 16, src = null, agent = false } = {}) {
  const el = h('span', { class: 'bui-mono' + (agent ? ' bui-mono--agent' : ''), 'aria-hidden': 'true' });
  const key = hue ?? label;
  el.style.setProperty('--h', String(typeof key === 'number' ? key : hueOf(key)));
  if (size !== 16) Object.assign(el.style, { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.56)}px` });
  if (!src) { el.textContent = [...String(label)].length <= 2 ? String(label).toUpperCase() : initialsOf(label); return el; }
  el.classList.add('has-img');
  const img = h('img', { src, alt: '' });
  img.addEventListener('error', () => { el.classList.remove('has-img'); el.replaceChildren(initialsOf(label)); });
  el.append(img);
  return el;
}
export function button({ label, kind = 'secondary', size = 'md', icon: iconName = null, onClick, disabled = false, title } = {}) {
  const el = h('button', { type: 'button', class: `bui-btn bui-btn--${kind} bui-btn--${size}`, title }, iconName ? icon(iconName, size === 'md' ? 15 : 13) : null, label);
  el.disabled = Boolean(disabled);
  if (onClick) el.addEventListener('click', onClick);
  return el;
}
const buttonKind = (kind) => (kind === 'primary' || kind === 'danger' ? kind : 'secondary');
export function entityChip({ label, sub, monogram: mono, onRemove, removeLabel } = {}) {
  const avatar = mono instanceof Node ? mono : monogram(typeof mono === 'string' ? { label: mono } : mono || { label });
  const el = h('span', { class: 'bui-entity' + (onRemove ? ' has-remove' : '') }, avatar, h('span', { class: 'bui-entity__name', text: label, title: label }));
  if (sub) el.append(h('span', { class: 'bui-entity__sub', text: sub, title: sub }));
  if (onRemove) el.append(h('button', { type: 'button', class: 'bui-entity__x', 'aria-label': removeLabel || null, onClick: onRemove }, icon('x', 10, 2.5)));
  return el;
}
export function attachmentChip({ label, sub, icon: iconName = 'file', onRemove, removeLabel, pending = false, busy = '' } = {}) {
  const badge = h('span', { class: 'bui-entity__badge bui-entity__badge--file', 'aria-hidden': 'true' }, icon(iconName, 10, 2.2));
  const el = entityChip({ label, sub, monogram: badge, onRemove: pending ? null : onRemove, removeLabel });
  el.classList.add('bui-entity--attached');
  if (!pending) return el;
  el.classList.add('is-pending');
  el.setAttribute('aria-busy', 'true');
  if (busy) el.setAttribute('aria-label', busy);
  return el;
}
export function addChip({ label, title, onClick } = {}) {
  return h('button', { type: 'button', class: 'bui-entity bui-entity--add', title: title || null, onClick }, icon('plus', 11, 2.4), h('span', { class: 'bui-entity__name', text: label }));
}
export function shimmer(text) { return h('span', { class: 'bui-shimmer', text }); }
function autoStop(el, stop) { // Allow a tick to mount the component. A discarded component also stops if it never reached the page.
  let grace = true;
  return () => { if (!el.isConnected && !grace) stop(); grace = false; };
}
export function loadingState({ label } = {}) {
  const cells = Array.from({ length: 9 }, (_, i) => h('span', { class: 'bui-load__cell', style: { '--delay': `${((i % 3) + Math.abs(Math.floor(i / 3) - 1)) * 90}ms` } }));
  const time = h('span', { class: 'bui-load__time', text: '0.0s' });
  const el = h('div', { class: 'bui-load', role: 'status' }, h('span', { class: 'bui-load__grid', 'aria-hidden': 'true' }, cells), h('span', { class: 'bui-load__label', text: label || '' }), time);
  const started = performance.now();
  const check = autoStop(el, () => clearInterval(timer));
  const timer = setInterval(() => {
    const t = (performance.now() - started) / 1000;
    time.textContent = t < 60 ? `${t.toFixed(1)}s` : `${Math.floor(t / 60)}m ${(t % 60).toFixed(1)}s`;
    check();
  }, 100);
  el.stop = () => clearInterval(timer);
  return el;
}
const SAFE_LINK = /^(https?:|mailto:)/i;
const INLINE_RE = /(`+)([^`\n](?:[\s\S]*?[^`])?)\1(?!`)|\[([^\]\n]+)\]\(\s*([^)\s]+)\s*\)|(\*\*|__)(?=\S)([\s\S]*?\S)\5|(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|(?<![\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w_])|\bhttps?:\/\/[^\s<>"']+|\bmailto:[^\s<>"']+/g;
const FENCE_RE = /^\s*(```|~~~)/;
const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const RULE_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const HEAD_RE = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noreferrer', text });
function textNodes(str, into) {
  String(str).split('\n').forEach((line, i) => { if (i) into.append(h('br')); if (line) into.append(line); });
}
function closeOpen(str) {
  let s = str;
  for (const marker of ['**', '`']) {
    if ((s.split(marker).length - 1) % 2 === 0) continue;
    if (/(\*\*|`)\s*$/.test(s) && s.trimEnd().endsWith(marker)) s = s.trimEnd().slice(0, -marker.length); else s += marker;
  }
  return s;
}
function inline(str, into, open = false) {
  const src = open ? closeOpen(str) : str;
  const re = new RegExp(INLINE_RE.source, 'g');
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    let end = m.index + m[0].length;
    let node;
    if (m[1]) node = h('code', { text: m[2] });
    else if (m[3]) node = SAFE_LINK.test(m[4]) ? link(m[4], m[3]) : document.createTextNode(m[3]);
    else if (m[5] || m[7] || m[8]) inline(m[5] ? m[6] : m[7] || m[8], (node = h(m[5] ? 'strong' : 'em')));
    else {
      let url = m[0].replace(/[.,;:!?]+$/, '');
      while (url.endsWith(')') && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) url = url.slice(0, -1);
      end = m.index + url.length;
      node = link(url, url);
      re.lastIndex = end;
    }
    textNodes(src.slice(last, m.index), into);
    into.append(node);
    last = end;
  }
  textNodes(src.slice(last), into);
}
function list(lines, i, into, open) {
  const first = LIST_RE.exec(lines[i]);
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const el = h(ordered ? 'ol' : 'ul');
  if (ordered && parseInt(first[2], 10) !== 1) el.setAttribute('start', String(parseInt(first[2], 10)));
  into.append(el);
  let li = null;
  let text = [];
  const flush = (atEnd) => { if (li && text.length) inline(text.join('\n'), li, open && atEnd); text = []; };
  while (i < lines.length) {
    const line = lines[i];
    const m = LIST_RE.exec(line);
    if (m && m[1].length <= indent && /\d/.test(m[2]) === ordered && !RULE_RE.test(line)) {
      if (m[1].length < indent && li) break;
      flush(false);
      li = el.appendChild(h('li'));
      text = [m[3]];
      i++;
    } else if (m && m[1].length > indent && li) {
      flush(false);
      i = list(lines, i, li, open);
    } else if (!line.trim()) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      const next = j < lines.length && LIST_RE.exec(lines[j]);
      if (!(next && next[1].length >= indent && (next[1].length > indent || /\d/.test(next[2]) === ordered))) break;
      i = j;
    } else if (li && /^\s+\S/.test(line) && !m) { text.push(line.trim()); i++; } else break;
  }
  flush(i >= lines.length);
  return i;
}
function blocks(src, into, open = false) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  let para = [];
  let i = 0;
  const add = (tag, cls, str) => inline(str, into.appendChild(h(tag, cls ? { class: cls } : null)), open && i >= lines.length);
  const flush = () => { if (para.length) add('p', null, para.join('\n')); para = []; };
  while (i < lines.length) {
    const line = lines[i];
    const head = HEAD_RE.exec(line);
    const item = LIST_RE.exec(line);
    const startsList = item && (!para.length || !/\d/.test(item[2]) || parseInt(item[2], 10) === 1);
    if (!FENCE_RE.test(line) && line.trim() && !RULE_RE.test(line) && !head && !QUOTE_RE.test(line) && !startsList) { para.push(line); i++; continue; }
    flush();
    if (FENCE_RE.test(line)) {
      const fence = FENCE_RE.exec(line)[1];
      const code = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i++]);
      i++;
      into.append(h('pre', null, h('code', { text: code.join('\n') })));
    } else if (!line.trim()) i++;
    else if (RULE_RE.test(line)) {
      into.append(h('hr'));
      i++;
    } else if (head) {
      i++;
      add('p', 'bui-md-h', head[1]);
    } else if (QUOTE_RE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) inner.push(QUOTE_RE.exec(lines[i++])[1]);
      blocks(inner.join('\n'), into.appendChild(h('blockquote')), open && i >= lines.length);
    } else i = list(lines, i, into, open);
  }
  flush();
}
function fragment(src) { const box = document.createDocumentFragment(); blocks(src, box); return box; }
function caretHost(root) {
  let node = root.lastElementChild;
  while (node) {
    const inner = node.lastElementChild;
    if (/^(UL|OL|BLOCKQUOTE)$/.test(node.tagName) && inner) node = inner;
    else if (node.tagName === 'LI' && inner && /^(UL|OL)$/.test(inner.tagName) && node.lastChild === inner) node = inner;
    else if (node.tagName === 'PRE' && inner) return inner; else return node;
  }
  return null;
}
function blurTail(root, n) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let last = null;
  while (walker.nextNode()) if (walker.currentNode.textContent) last = walker.currentNode;
  if (!last || n <= 0) return;
  const s = last.textContent;
  const cut = Math.max(0, s.length - n);
  last.textContent = s.slice(0, cut);
  last.after(h('span', { class: 'bui-stream__tail', text: s.slice(cut) }));
}
function settleCut(s, from) { // The end of the last blank line outside a code fence after `from`; the last line can still grow, so it never counts.
  let cut = from;
  let fence = false;
  let offset = from;
  const lines = s.slice(from).split('\n');
  for (let k = 0; k < lines.length - 1; k++) {
    if (FENCE_RE.test(lines[k])) fence = !fence;
    offset += lines[k].length + 1;
    if (!fence && !lines[k].trim()) cut = offset;
  }
  return cut;
}
const RENDER_MS = 80;
export function streamText({ interim = false } = {}) {
  const el = h('div', { class: 'bui-stream' + (interim ? ' bui-stream--interim' : '') });
  const caret = h('span', { class: 'bui-stream__caret is-streaming', 'aria-hidden': 'true' });
  let text = '';
  let count = 0;
  let done = false;
  let timer = null;
  let delayTimer = null;
  let lastArrival = 0;
  let settled = 0; // Text up to `settled` sits in finished blocks that are never drawn again; the rest (live) is redrawn.
  let live = [];
  let lastRender = 0;
  let lastCount = 0;
  let final = false;
  const check = autoStop(el, () => { count = text.length; stop(); });
  function render() {
    lastRender = performance.now();
    const streaming = count < text.length;
    if (done && !streaming) {
      if (final) return;
      final = true;
      el.replaceChildren(fragment(text));
      live = [];
      return;
    }
    const shown = text.slice(0, count);
    const cut = settleCut(shown, settled);
    for (const node of live) node.remove();
    live = [];
    if (cut > settled) el.append(fragment(shown.slice(settled, cut)));
    settled = Math.max(settled, cut);
    const box = h('div');
    blocks(shown.slice(settled), box, true);
    if (streaming) blurTail(box, Math.min(24, Math.max(6, count - lastCount)));
    lastCount = count;
    if (!box.childElementCount) box.append(h('p'));
    (caretHost(box) || box).append(caret);
    live = [...box.childNodes];
    el.append(...live);
  }
  function stop() { clearTimeout(delayTimer); clearInterval(timer); delayTimer = timer = null; }
  function tick() {
    check();
    if (count < text.length) {
      count = Math.min(text.length, count + Math.max(18, Math.ceil((text.length - count) / 5)));
      if (count < text.length && /[\uD800-\uDBFF]/.test(text[count - 1])) count++;
    }
    if (count >= text.length) stop();
    render();
  }
  function start(smallTrickle = false) {
    if (timer || delayTimer) return;
    const run = () => { tick(); if (count < text.length && !timer) timer = setInterval(tick, RENDER_MS); };
    const wait = Math.max(0, (smallTrickle ? 16 : RENDER_MS) - (performance.now() - lastRender));
    if (wait === 0) return run();
    delayTimer = setTimeout(() => { delayTimer = null; run(); }, wait);
  }
  function calmArrival() { const now = performance.now(); const slow = !lastArrival || now - lastArrival >= 25; lastArrival = now; return slow && count === text.length; }
  render();
  return {
    el,
    append(delta) {
      if (!delta) return;
      const str = String(delta);
      const calm = calmArrival();
      text += str;
      start(calm && str.length <= 18);
    },
    set(next) {
      next = String(next ?? '');
      const small = calmArrival() && next.startsWith(text) && next.length > text.length && next.length - text.length <= 18;
      if (!next.startsWith(text)) { el.replaceChildren(); count = settled = lastCount = 0; live = []; }
      text = next;
      final = false;
      start(small);
    },
    finish() {
      done = true;
      caret.classList.remove('is-streaming');
      if (count === 0) count = text.length;
      if (count < text.length) return;
      stop();
      render();
    },
    get streaming() { return !done || count < text.length; },
    get text() { return text; }
  };
}
export function thinking({ labels = {}, startedAt } = {}) {
  const state = { text: '', status: 'running', startedAt: startedAt || Date.now(), endedAt: null, manual: null };
  const active = h('span', { class: 'bui-think__active', text: labels.thinking || '' });
  const secs = h('span', { class: 'bui-think__secs' });
  const doneLabel = h('span', { class: 'bui-think__done', hidden: true });
  const chev = icon('chevron', 14);
  chev.classList.add('bui-think__chev');
  const head = h('button', { type: 'button', class: 'bui-think__head', 'aria-expanded': 'false' }, h('span', { class: 'bui-think__icon' }, icon('sparkle', 16)), h('span', { class: 'bui-think__status', role: 'status' }, active, secs, doneLabel), chev);
  const textEl = h('div', { class: 'bui-think__text' });
  const trace = h('div', { class: 'bui-think__trace' }, textEl);
  const rail = h('span', { class: 'bui-think__rail', 'aria-hidden': 'true' });
  const el = h('div', { class: 'bui-think is-working' }, head, h('div', { class: 'bui-think__collapse' }, h('div', null, h('div', { class: 'bui-think__wrap' }, rail, trace))));
  const seconds = () => Math.max(1, Math.round(((state.endedAt || Date.now()) - state.startedAt) / 1000));
  const check = autoStop(el, () => clearInterval(timer));
  const timer = setInterval(() => { if (state.status === 'running') secs.textContent = `${seconds()}s`; check(); }, 500);
  secs.textContent = `${seconds()}s`;
  const expanded = () => (state.manual !== null ? state.manual : state.status === 'running' && Boolean(state.text));
  function layout() {
    const hasText = Boolean(state.text);
    const open = hasText && expanded();
    el.classList.toggle('has-text', hasText);
    el.classList.toggle('is-expanded', open);
    head.setAttribute('aria-expanded', String(open));
    head.disabled = chev.hidden = !hasText;
    requestAnimationFrame(() => (rail.style.height = `${Math.max(0, trace.offsetHeight - 2)}px`));
  }
  head.addEventListener('click', () => { if (!state.text) return; state.manual = !expanded(); layout(); });
  function update(next = {}) {
    if (next.text !== undefined) textEl.textContent = state.text = next.text || '';
    if (next.startedAt) state.startedAt = next.startedAt;
    if (next.endedAt !== undefined) state.endedAt = next.endedAt;
    if (next.status && next.status !== state.status && (state.status = next.status) !== 'running') {
      state.endedAt ||= Date.now();
      clearInterval(timer);
      el.classList.remove('is-working');
      active.hidden = secs.hidden = true;
      doneLabel.textContent = typeof labels.thoughtFor === 'function' ? labels.thoughtFor(seconds()) : String(labels.thoughtFor || '');
      doneLabel.hidden = false;
    }
    layout();
  }
  layout();
  return { el, update };
}
const KIND_ICONS = {
  mail: 'mail', search: 'search', draft: 'pen', plan: 'list-check', sources: 'layers', approval: 'shield', command: 'terminal',
  web: 'globe', file: 'file', calendar: 'calendar', link: 'link', meeting: 'mic', tool: 'wrench'
};
export function toolChip(item = {}) {
  const ico = h('span', { class: 'bui-tool__ico' });
  const label = h('span', { class: 'bui-tool__label' });
  const times = h('span', { class: 'bui-tool__count', hidden: true });
  const status = h('span', { class: 'bui-tool__status' });
  const el = h('button', { type: 'button', class: 'bui-tool', 'aria-expanded': 'false' }, ico, label, times, status);
  const detail = h('div', { class: 'bui-tool__detail', hidden: true });
  let current = {};
  function update(next = {}) {
    current = { ...current, ...next };
    ico.replaceChildren(icon(KIND_ICONS[current.kind] || 'wrench', 14));
    label.textContent = current.label || current.name || '';
    const n = Number(current.count) || 1;
    times.textContent = n > 1 ? `×${n}` : '';
    times.hidden = n <= 1;
    const st = current.status || 'done';
    el.classList.toggle('is-running', st === 'running');
    el.classList.toggle('is-done', st === 'done');
    el.classList.toggle('is-error', st === 'error');
    el.classList.toggle('is-rukoo', Boolean(current.rukoo));
    status.replaceChildren(st === 'running' ? icon('spinner') : st === 'error' ? icon('x', 11, 3) : icon('check', 11, 3));
    const text = current.detail ? String(current.detail) : '';
    el.classList.toggle('has-detail', Boolean(text));
    el.title = detail.textContent = text;
    detail.classList.toggle('is-mono', current.kind === 'command');
    if (!text && !detail.hidden) toggle(false);
  }
  function toggle(open) {
    detail.hidden = !open;
    el.setAttribute('aria-expanded', String(open));
    el.dispatchEvent(new CustomEvent('bui-toggle', { bubbles: true, detail: { open } }));
  }
  el.addEventListener('click', () => current.detail && toggle(detail.hidden));
  update(item);
  return { el, detail, update, toggle };
}
function place(parent, nodes) { // Moves only the nodes that are out of place, so the others keep their state and do not animate again.
  nodes.forEach((node, i) => parent.children[i] !== node && parent.insertBefore(node, parent.children[i] || null));
  while (parent.children.length > nodes.length) parent.lastElementChild.remove();
}
export function toolGroup() {
  const row = h('div', { class: 'bui-tools__row' });
  const details = h('div', { class: 'bui-tools__details' });
  const el = h('div', { class: 'bui-tools' }, row, details);
  const chips = [];
  el.addEventListener('bui-toggle', (e) => {
    if (!e.detail.open) return;
    for (const chip of chips) if (chip.el !== e.target && !chip.detail.hidden) chip.toggle(false);
  });
  return {
    el,
    add(chip) { chips.push(chip); row.append(chip.el); details.append(chip.detail); return chip; },
    set(list) { chips.splice(0, chips.length, ...list); place(row, list.map((c) => c.el)); place(details, list.map((c) => c.detail)); }
  };
}
const SKILL_SENT = /(^|\s)\$(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=[\s,.;!?)]|$)/g;
const SKILL_TYPED = /(^|\s)\$(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=[\s,.;!?)])/g;
export function skillLabel(skill) {
  const display = skill && typeof skill.displayName === 'string' ? skill.displayName.trim() : '';
  return display || String((skill && skill.name) || '').split(/[\s:_-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}
export function skillChip(skill, labels = {}) {
  const label = skillLabel(skill);
  const description = String(skill.description || '').trim();
  const name = typeof labels.skill === 'function' ? labels.skill(label) : label;
  const props = { class: 'bui-skill', 'data-skill': skill.name, title: description ? `$${skill.name}\n${description}` : `$${skill.name}`, 'aria-label': name };
  return h('span', props, icon('skill', 12), h('span', { class: 'bui-skill__name', text: label }));
}
function skillParts(text, skills, { typing = false, after = false } = {}) {
  const known = new Map((skills || []).map((s) => [s.name, s]));
  const out = [];
  if (!known.size || !text.includes('$')) return text ? [text] : [];
  const lead = after ? '.' : '';
  const s = lead + text;
  let at = lead.length;
  for (const m of s.matchAll(typing ? SKILL_TYPED : SKILL_SENT)) {
    const skill = known.get(m[2]);
    const start = m.index + m[1].length;
    if (!skill || start < at) continue;
    if (start > at) out.push(s.slice(at, start));
    out.push(skill);
    at = start + 1 + m[2].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}
export function skillText(text, skills, labels = {}) { return skillParts(String(text || ''), skills).map((p) => (typeof p === 'string' ? p : skillChip(p, labels))); }
export function copySkills(e) {
  const sel = document.getSelection();
  const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  if (!r || r.collapsed || !e.clipboardData) return;
  const copied = r.cloneContents();
  const chips = copied.querySelectorAll('.bui-skill');
  if (!chips.length) return;
  for (const chip of chips) chip.replaceWith(`$${chip.dataset.skill}`);
  const box = document.body.appendChild(h('div', { style: { position: 'fixed', left: '-10000px', top: '0', whiteSpace: 'pre-wrap' } }, copied));
  const text = box.innerText;
  box.remove();
  e.preventDefault();
  e.clipboardData.setData('text/plain', text);
}
function bubbleParts(text, attachments, skills, labels) {
  const chips = attachments.length ? h('div', { class: 'bui-ubatt' }, attachments) : null;
  return [chips, text || !chips ? h('div', { class: 'bui-ub' }, skillText(text, skills, labels)) : null];
}
export function userBubble({ text, action, labels = {}, attachments = [], skills = [] } = {}) {
  if (action !== 'approved' && action !== 'declined') return h('div', { class: 'bui-ubwrap' }, bubbleParts(text, attachments, skills, labels));
  const mark = h('span', { class: 'bui-sys__ico' }, icon(action === 'approved' ? 'check' : 'x', 9, 3.5));
  return h('div', { class: `bui-sys bui-sys--${action}` }, mark, h('span', { text: labels[action] || '' }), h('span', { class: 'bui-sys__title', text: text || '', title: text || '' }));
}
export function queuedBubble({ text = '', attachments = [], skills = [], status = '', tone = 'queued', actions = [], labels = {} } = {}) {
  const buttons = actions.map((a) => {
    const b = h('button', { type: 'button', class: 'bui-queued__btn', 'data-action': a.id, 'aria-label': a.label, title: a.label }, icon(a.icon, 13));
    b.addEventListener('click', () => { b.disabled = true; if (a.onClick) a.onClick(); });
    return b;
  });
  const mark = h('span', { class: 'bui-queued__ico', 'aria-hidden': 'true' }, tone === 'steering' ? icon('spinner') : icon('clock', 11));
  const line = h('div', { class: 'bui-queued__line' }, mark, h('span', { class: 'bui-queued__status', text: status }), ...buttons);
  return h('div', { class: `bui-ubwrap bui-queued bui-queued--${tone}` }, ...bubbleParts(text, attachments, skills, labels), line);
}
export function noticeLine(item = {}, { labels = {}, onUndo } = {}) {
  const ico = h('span', { class: 'bui-notice__ico' });
  const text = h('span', { class: 'bui-notice__text' });
  const undo = h('button', { type: 'button', class: 'bui-notice__undo', text: labels.undo || '', hidden: true });
  const el = h('div', { class: 'bui-notice' }, ico, text, undo);
  let current = {};
  undo.addEventListener('click', () => { undo.disabled = true; if (onUndo) onUndo(current); });
  function update(next = {}) {
    current = { ...current, ...next };
    const tone = current.tone || 'info';
    el.className = `bui-notice bui-notice--${tone}` + (current.icon ? ' bui-notice--icon' : '');
    ico.replaceChildren(current.icon ? icon(current.icon, 13, 1.9) : tone === 'success' ? icon('check', 9, 3.5) : tone === 'error' ? icon('x', 9, 3.5) : icon('minus', 9, 3));
    text.textContent = current.text || '';
    undo.hidden = !current.undo || !onUndo;
  }
  update(item);
  return { el, update };
}
function donePill(tone, label) {
  const mark = tone === 'red' ? icon('x', 11, 3) : tone === 'grey' ? icon('minus', 11, 3) : icon('check', 11, 3);
  return h('span', { class: `bui-donepill bui-donepill--${tone}` }, h('span', { class: 'bui-donepill__circle' }, mark), h('span', { text: label }));
}
const KIND_ORDER = { danger: 0, default: 1, primary: 2 };
const CODE_FIELDS = new Set(['command', 'path', 'file', 'folder', 'pattern', 'diff', 'content', 'before', 'after']);
const LONG_CHARS = 400;
const LONG_LINES = 6;
export function approvalCard(item = {}, { labels = {}, onChoose } = {}) {
  const title = h('div', { class: 'bui-approval__title' });
  const detail = h('div', { class: 'bui-approval__detail' });
  const fields = h('div', { class: 'bui-approval__fields' });
  const state = h('div', { class: 'bui-approval__state' });
  const actions = h('div', { class: 'bui-approval__actions' });
  const el = h('div', { class: 'bui-approval' }, h('div', { class: 'bui-approval__card' }, h('div', { class: 'bui-approval__pad' }, title, detail, fields), h('div', { class: 'bui-approval__footer' }, state, actions)));
  let current = {};
  let shownStatus = null;
  const unfolded = new Set();
  function field(f, i) {
    const value = String(f.value ?? '');
    const code = CODE_FIELDS.has(f.key);
    const v = h('div', { class: 'bui-approval__v' + (code ? ' is-code' : '') }, h('div', { class: 'bui-approval__text', text: value }));
    if (value.length > LONG_CHARS || value.split('\n').length > LONG_LINES) {
      const more = h('button', { type: 'button', class: 'bui-approval__more' });
      const show = () => {
        const open = unfolded.has(i);
        v.classList.toggle('is-folded', !open);
        more.textContent = open ? labels.showLess || '' : labels.showAll || '';
        more.setAttribute('aria-expanded', String(open));
      };
      more.addEventListener('click', () => { if (!unfolded.delete(i)) unfolded.add(i); show(); });
      show();
      v.append(more);
    }
    const cut = Number(f.truncated) || 0;
    if (cut > 0) v.append(h('div', { class: 'bui-approval__cut', text: typeof labels.truncated === 'function' ? labels.truncated(cut) : String(labels.truncated || '') }));
    return [h('span', { class: 'bui-approval__k' + (code ? ' is-code' : ''), text: f.label || '' }), v];
  }
  function update(next = {}) {
    current = { ...current, ...next };
    title.textContent = current.title || '';
    detail.textContent = current.detail || '';
    detail.hidden = !current.detail;
    fields.replaceChildren(...(current.fields || []).flatMap(field));
    fields.hidden = !fields.childElementCount;
    const status = current.status || 'pending';
    el.dataset.status = status;
    if (current.kind) el.dataset.kind = current.kind;
    if (status === shownStatus) return;
    shownStatus = status;
    const choices = current.choices || [];
    if (status === 'pending') {
      state.replaceChildren(shimmer(labels.waiting || ''));
      const sorted = [...choices].sort((a, b) => (KIND_ORDER[a.kind] ?? 1) - (KIND_ORDER[b.kind] ?? 1));
      actions.classList.toggle('is-many', sorted.length > 3); // Four choices (Hermes) do not fit on one row: two by two, so the primary never ends up alone.
      const choose = (c) => { for (const b of actions.querySelectorAll('button')) b.disabled = true; if (onChoose) onChoose(c.id); };
      return actions.replaceChildren(...sorted.map((c) => button({ label: c.label, kind: buttonKind(c.kind), size: 'sm', onClick: () => choose(c) })));
    }
    const label = labels[status] || status;
    const choice = choices.length > 2 ? choices.find((c) => c.id === current.decision) : null;
    state.replaceChildren(donePill(status === 'approved' ? 'green' : status === 'denied' ? 'red' : 'grey', label));
    if (choice && choice.label !== label) state.append(h('span', { class: 'bui-approval__choice', text: choice.label }));
    actions.replaceChildren();
  }
  update(item);
  return { el, update };
}
function ring(n, active, muted) {
  const arc = active ? '<circle cx="12" cy="12" r="11" fill="none" stroke="var(--ink-3)" stroke-width="2" stroke-linecap="round" stroke-dasharray="19.352 49.763"/>' : '';
  const track = svgFrom(`<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="none" stroke="var(--line)" stroke-width="2"/>${arc}</svg>`);
  return h('span', { class: 'bui-ring' + (active ? ' is-active' : '') + (muted ? ' is-muted' : '') }, track, h('span', { class: 'bui-ring__n', text: String(n) }));
}
function hostOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname.replace(/^www\./, '') : u.protocol.replace(/:$/, '');
  } catch { return String(url || ''); }
}
export function taskRows(item = {}, { labels = {}, onOpen } = {}) {
  const statuses = labels.statuses || {};
  const titleEl = h('span', { class: 'bui-plan__title' });
  const count = h('span', { class: 'bui-count' });
  const list = h('div', { class: 'bui-tasks' });
  const el = h('div', { class: 'bui-plan' }, h('div', { class: 'bui-plan__head' }, titleEl, count), list);
  const rows = new Map();
  function makeRow(index) {
    const slot = h('span', { class: 'bui-task__slot' });
    const label = h('span', { class: 'bui-task__label' });
    const amount = h('span', { class: 'bui-task__amount' });
    const pill = h('span', { class: 'bui-task__pill', hidden: true });
    const chev = h('span', { class: 'bui-task__chev', 'aria-hidden': 'true' }, icon('chevron', 15));
    const head = h('button', { type: 'button', class: 'bui-task__head', 'aria-expanded': 'false' }, slot, label, amount, pill, chev);
    const steps = h('div', { class: 'bui-task__steps' });
    const drawer = h('div', { class: 'bui-task__drawer' }, h('div', { class: 'bui-task__clip' }, h('div', { class: 'bui-task__detail' }, h('span', { class: 'bui-task__rail' }), steps)));
    const row = h('div', { class: 'bui-task', style: { '--i': String(index) } }, head, drawer);
    let task = {};
    let lastStatus = null;
    head.addEventListener('click', () => {
      if (!row.classList.contains('has-detail')) return;
      const open = !row.classList.contains('is-open');
      row.classList.toggle('is-open', open);
      head.setAttribute('aria-expanded', String(open));
    });
    const step = (...content) => h('div', { class: 'bui-task__step' }, h('span', null, ...content));
    function update(next, i) {
      task = next;
      label.textContent = label.title = task.title || '';
      amount.textContent = task.system || '';
      amount.hidden = !task.system;
      const status = task.status || 'todo';
      row.classList.toggle('is-skipped', status === 'skipped');
      if (status !== lastStatus) {
        lastStatus = status;
        slot.replaceChildren(
          status === 'done' ? h('span', { class: 'bui-badge bui-badge--green' }, icon('check', 13, 3.5))
          : status === 'failed' ? h('span', { class: 'bui-badge bui-badge--red' }, icon('x', 12, 3.5))
          : status === 'skipped' ? h('span', { class: 'bui-badge bui-badge--grey' }, icon('minus', 12, 3)) : ring(i + 1, status === 'running', status === 'proposed')
        );
        const pillFor = { done: 'done', failed: 'failed', proposed: 'proposed', skipped: 'skipped' }[status];
        pill.hidden = !pillFor;
        if (pillFor) { pill.className = `bui-task__pill bui-task__pill--${pillFor}`; pill.replaceChildren(statuses[pillFor] || pillFor); }
      }
      const parts = [];
      if (task.detail) parts.push(h('div', { class: 'bui-task__text', text: task.detail }));
      if (task.owner) parts.push(step(icon('person', 12), task.owner));
      if (task.due) parts.push(step(icon('calendar', 12), task.due));
      if (task.url) {
        const link = h('button', { type: 'button', class: 'bui-task__link', title: task.url }, h('span', { text: hostOf(task.url) }), icon('arrow-out', 10, 2.5));
        link.addEventListener('click', (e) => { e.stopPropagation(); if (onOpen) onOpen(task.url, task); });
        parts.push(step(link));
      }
      parts.forEach((p, j) => p.style.setProperty('--j', String(j)));
      steps.replaceChildren(...parts);
      row.classList.toggle('has-detail', parts.length > 0);
      chev.hidden = parts.length === 0;
      if (!parts.length) row.classList.remove('is-open');
    }
    return { el: row, update };
  }
  function update(next = {}) {
    titleEl.textContent = next.title || '';
    const tasks = Array.isArray(next.tasks) ? next.tasks : [];
    count.textContent = String(tasks.length);
    const seen = new Set();
    tasks.forEach((task, i) => {
      const id = task.id || `#${i}`;
      seen.add(id);
      if (!rows.has(id)) rows.set(id, makeRow(rows.size));
      rows.get(id).update(task, i);
      list.append(rows.get(id).el);
    });
    for (const [id, row] of rows) if (!seen.has(id)) { row.el.remove(); rows.delete(id); }
  }
  update(item);
  return { el, update };
}
export function contextCards(item = {}, { onOpen, labels = {} } = {}) {
  const titleEl = h('span', { class: 'bui-ctx__title' });
  const count = h('span', { class: 'bui-count' });
  const head = h('div', { class: 'bui-ctx__head' }, titleEl, count);
  const el = h('div', { class: 'bui-ctx' }, head);
  let shownTimer = null;
  function card(source, i) {
    const isMail = Boolean(source.messageId);
    const target = isMail || source.url;
    const host = source.url ? hostOf(source.url) : '';
    const open = () => onOpen && onOpen(source);
    const name = h('span', { class: 'bui-ctx__name' }, icon(isMail ? 'mail' : source.url ? 'globe' : 'list', 13, 2), h('span', { text: source.title || source.source || host }));
    const bar = h(target ? 'button' : 'div', { class: 'bui-ctx__bar' + (target ? ' is-link' : ''), type: target ? 'button' : null, title: source.url || null }, name, host ? h('span', { class: 'bui-ctx__size', text: host }) : null);
    if (target) bar.addEventListener('click', open);
    const label = source.source || (isMail ? labels.email || '' : host);
    const badge = h('span', { class: 'bui-ctx__badge' + (isMail ? ' bui-ctx__badge--mail' : '') });
    if (isMail) badge.append(icon('mail', 9, 2.2)); else { badge.textContent = initialsOf(label).slice(0, 2); badge.style.setProperty('--h', String(hueOf(label))); }
    const chip = h(target ? 'button' : 'span', { class: 'bui-ctx__chip', type: target ? 'button' : null, style: { '--i': String(i) } }, badge, h('span', { text: label }), target ? icon('arrow-out', 9, 2.5) : null);
    if (target) chip.addEventListener('click', open);
    return h('div', { class: 'bui-ctx__card', style: { '--i': String(i) } }, bar, source.snippet ? h('p', { class: 'bui-ctx__body', text: source.snippet }) : null, h('div', { class: 'bui-ctx__foot' }, chip));
  }
  function update(next = {}) {
    titleEl.textContent = next.title || '';
    const sources = Array.isArray(next.sources) ? next.sources : [];
    count.textContent = String(sources.length);
    el.replaceChildren(head, ...sources.map(card));
    el.classList.remove('chips-shown');
    clearTimeout(shownTimer);
    shownTimer = setTimeout(() => el.classList.add('chips-shown'), 150);
  }
  update(item);
  return { el, update };
}
export function recommendationCard({ eyebrow, title, body, actions = [], icon: eyebrowIcon = null } = {}, onAction) {
  const buttons = actions.map((a) => {
    const el = button({ label: h('span', { class: 'bui-rec__label', text: a.label }), kind: buttonKind(a.kind), size: 'sm', disabled: Boolean(a.disabled), title: a.label, onClick: () => !a.busy && onAction && onAction(a.id) });
    el.dataset.action = String(a.id);
    if (a.busy) { el.setAttribute('aria-disabled', 'true'); el.setAttribute('aria-busy', 'true'); }
    return el;
  });
  const eyebrowEl = eyebrow ? h('div', { class: 'bui-rec__eyebrow' }, eyebrowIcon instanceof Node ? eyebrowIcon : null, h('span', { text: eyebrow })) : null;
  const top = h('div', { class: 'bui-rec__top' }, eyebrowEl, h('div', { class: 'bui-rec__title', text: title || '' }), body ? h('p', { class: 'bui-rec__body', text: body }) : null);
  return { el: h('div', { class: 'bui-rec' }, top, actions.length ? h('div', { class: 'bui-rec__foot' }, buttons) : null) };
}
const people = (list) => (Array.isArray(list) ? list : []).map((p) => (typeof p === 'string' ? p : p && (p.name || p.address)) || '').filter(Boolean).join(', ');
export function draftCard(item = {}, { labels = {}, onAction } = {}) {
  const acts = h('div', { class: 'bui-draft__acts' });
  const meta = h('div', { class: 'bui-draft__meta' });
  const sum = h('div', { class: 'bui-draft__sum' });
  const bar = h('div', { class: 'bui-draft__bar' }, h('span', { class: 'bui-draft__ico' }, icon('pen', 12, 2)), h('span', { class: 'bui-draft__title', text: labels.title || '' }), acts);
  const el = h('div', { class: 'bui-draft' }, bar, meta, sum);
  let current = {};
  let undone = null;
  let undo = null;
  const act = (id) => () => onAction && onAction(id, current);
  function update(next = {}) {
    current = { ...current, ...next };
    meta.textContent = meta.title = [people(current.to), current.subject].filter(Boolean).join(' · ');
    meta.hidden = !meta.textContent;
    sum.textContent = current.summary || '';
    sum.hidden = !current.summary;
    const isUndone = Boolean(current.undone);
    if (isUndone !== undone) {
      undone = isUndone;
      el.classList.toggle('is-undone', isUndone);
      undo = isUndone ? null : button({ label: labels.undo || '', kind: 'quiet', size: 'xs', onClick: act('undo') });
      acts.replaceChildren(button({ label: labels.show || '', kind: 'secondary', size: 'xs', onClick: act('show') }), undo || h('span', { class: 'bui-draft__undone', text: labels.undone || '' }));
    }
    if (!undo) return;
    undo.disabled = current.canUndo === false;
    undo.title = undo.disabled ? labels.cannotUndo || '' : '';
  }
  update(item);
  return { el, update };
}
export function suggestionChips(list = [], onPick) {
  const chip = (s, i) => h('button', { type: 'button', class: 'bui-sugg__chip', style: { '--i': String(i) }, onClick: () => onPick && onPick(s.id) }, s.icon ? icon(s.icon, 13) : null, s.label);
  return h('div', { class: 'bui-sugg' }, list.map(chip));
}
export function suggestionEdit({ label, index = 0, onClick } = {}) {
  return h('button', { type: 'button', class: 'bui-sugg__chip bui-sugg__edit', style: { '--i': String(index) }, 'aria-label': label || null, title: label || null, onClick }, icon('sliders', 13));
}
export function offerRow({ label, sub, monogram: mono, title, onClick } = {}) {
  const avatar = mono instanceof Node ? mono : monogram({ size: 20, ...(typeof mono === 'string' ? { label: mono } : mono || { label }) });
  const text = h('span', { class: 'bui-offer__text' }, h('span', { class: 'bui-offer__label', text: label || '' }), sub ? h('span', { class: 'bui-offer__sub', text: sub }) : null);
  return h('button', { type: 'button', class: 'bui-offer', title: title || null, onClick }, avatar, text, icon('chevron-right', 13, 2.2));
}
let openMenu = null;
let headingIds = 0;
const DOT_TONES = { ready: 'ready', offline: 'offline', unauthorized: 'offline', error: 'offline', busy: 'busy', waiting: 'busy', unread: 'unread', none: 'none' };
function statusDot(status) {
  if (status === 'running') return icon('spinner');
  const tone = DOT_TONES[status] || null;
  return h('span', { class: 'bui-dot' + (tone ? ` bui-dot--${tone}` : ''), 'aria-hidden': 'true' });
}
function menuRow(it, pick) {
  const label = h('span', { class: 'bui-menu__label', text: it.label || '' });
  const tag = it.tag ? h('span', { class: 'bui-menu__tag', text: it.tag }) : null;
  const two = Boolean(it.sub);
  const row = h(
    'button',
    {
      type: 'button', class: 'bui-menu__row' + (two ? ' bui-menu__row--two' : '') + (it.checked ? ' is-checked' : ''), role: 'option', 'aria-selected': String(Boolean(it.checked)),
      'data-menu-row': '', 'data-id': it.id == null ? null : String(it.id), title: it.title || null
    },
    it.icon ? h('span', { class: 'bui-menu__ico' }, it.icon instanceof Node ? it.icon : icon(it.icon, 14)) : null,
    it.status ? (two ? h('span', { class: 'bui-menu__mark' }, statusDot(it.status)) : statusDot(it.status)) : null,
    two ? h('span', { class: 'bui-menu__text' }, h('span', { class: 'bui-menu__top' }, label, tag), h('span', { class: 'bui-menu__sub', text: it.sub })) : label,
    two ? null : tag,
    it.statusLabel ? h('span', { class: 'bui-sr', text: it.statusLabel }) : null,
    h('span', { class: 'bui-menu__check' }, icon('check', 13, 2.5))
  );
  row.disabled = Boolean(it.disabled);
  row.addEventListener('click', () => pick(it));
  return row;
}
export function glideMenu({ items = [], anchor, onPick, align = 'left', width } = {}) {
  if (openMenu) openMenu.close();
  const hl = h('span', { class: 'bui-glide__hl', 'aria-hidden': 'true' });
  const list = h('div', { class: 'bui-menu__list bui-glide', role: 'listbox' }, hl);
  const hideHl = () => (hl.style.opacity = '0');
  let rows = [];
  const pick = (it) => { close(); if (onPick) onPick(it.id, it); };
  function fill(next) {
    rows = [];
    list.replaceChildren(hl);
    let heading = null;
    for (const it of next) {
      if (!it) continue;
      if (it.separator) {
        list.append(h('div', { class: 'bui-menu__sep', role: 'separator' }));
        heading = null;
      } else if (it.heading) {
        heading = `bui-menu-h${++headingIds}`;
        list.append(h('div', { class: 'bui-menu__heading', id: heading, text: it.heading }));
      } else {
        const row = menuRow(it, pick);
        if (heading) row.setAttribute('aria-describedby', heading);
        rows.push(row);
        list.append(row);
      }
    }
  }
  fill(items);
  const el = h('div', { class: 'bui bui-menu', style: width ? { width: `${width}px` } : null }, list);
  function moveTo(target) {
    const row = target && target.closest ? target.closest('[data-menu-row]') : null;
    if (!row || !list.contains(row)) return;
    const c = list.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    Object.assign(hl.style, { top: `${r.top - c.top}px`, height: `${r.height}px`, opacity: '1' });
  }
  list.addEventListener('mouseover', (e) => moveTo(e.target));
  list.addEventListener('mouseleave', hideHl);
  list.addEventListener('focusin', (e) => moveTo(e.target));
  list.addEventListener('focusout', (e) => !list.contains(e.relatedTarget) && hideHl());
  function close() {
    if (openMenu !== menu) return;
    openMenu = null;
    el.remove();
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    if (anchor) anchor.setAttribute('aria-expanded', 'false');
  }
  function onDown(e) { if (!el.contains(e.target) && !(anchor && anchor.contains(e.target))) close(); }
  function onKey(e) {
    const enabled = rows.filter((r) => !r.disabled);
    const i = enabled.indexOf(document.activeElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : enabled.length - 1;
      enabled[(Math.max(i, 0) + (i < 0 && step === 1 ? 0 : step)) % enabled.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') enabled[e.key === 'Home' ? 0 : enabled.length - 1]?.focus();
    else if (e.key === 'Escape') {
      close();
      if (anchor) anchor.focus();
    } else if (e.key === 'Tab') close();
  }
  function update(next) {
    if (openMenu !== menu) return;
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : undefined;
    fill(next);
    hideHl();
    if (focused === undefined) return;
    (rows.find((r) => r.dataset.id === focused && !r.disabled) || rows.find((r) => !r.disabled))?.focus();
  }
  const menu = { el, close, update };
  openMenu = menu;
  document.body.append(el);
  const r = anchor ? anchor.getBoundingClientRect() : { left: 8, right: 8, top: 8, bottom: 8 };
  const mw = el.offsetWidth;
  const mh = el.offsetHeight;
  const below = r.bottom + 8 + mh <= window.innerHeight - 8;
  el.style.left = `${Math.max(8, Math.min(align === 'right' ? r.right - mw : r.left, window.innerWidth - mw - 8))}px`;
  el.style.top = `${below ? r.bottom + 8 : Math.max(8, r.top - mh - 8)}px`;
  el.style.transformOrigin = `${below ? 'top' : 'bottom'} ${align === 'right' ? 'right' : 'left'}`;
  if (anchor) anchor.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  (rows.find((row) => row.classList.contains('is-checked')) || rows[0])?.focus();
  return menu;
}
const SKILL_ROWS_MAX = 200;
const HISTORY_MAX = 100;
const HISTORY_MERGE_MS = 1000;
const HISTORY_MERGING = new Set(['insertText', 'deleteContentBackward', 'deleteContentForward']);
// The input's content as parts: strings, and {name} for each skill chip. Two strings never follow each other.
const partsText = (parts) => parts.map((p) => (typeof p === 'string' ? p : `$${p.name}`)).join('');
const partLength = (p) => (typeof p === 'string' ? p.length : p.name.length + 1);
const endsWithBreak = (parts) => typeof parts[parts.length - 1] === 'string' && parts[parts.length - 1].endsWith('\n');
const sameParts = (a, b) => a.length === b.length && a.every((p, i) => (typeof p === 'string' ? p === b[i] : typeof b[i] !== 'string' && b[i].name === p.name));
const attrOrNone = (el, name, value) => (value ? el.setAttribute(name, value) : el.removeAttribute(name));
function pushPart(out, p) { if (typeof p === 'string' && typeof out[out.length - 1] === 'string') out[out.length - 1] += p; else if (p !== '') out.push(p); }
function mergedParts(list) { const out = []; for (const p of list) pushPart(out, p); return out; }
function cutParts(parts, from, to) {
  const out = [];
  let at = 0;
  for (const p of parts) {
    const len = partLength(p);
    if (typeof p === 'string') {
      const a = Math.max(from, at);
      const b = Math.min(to, at + len);
      if (b > a) out.push(p.slice(a - at, b - at));
    } else if (at >= from && at + len <= to) out.push(p);
    at += len;
  }
  return out;
}
const spliceParts = (parts, start, end, text) => mergedParts([...cutParts(parts, 0, start), text, ...cutParts(parts, end, Infinity)]);
export function chatComposer(opts = {}, handlers = {}) {
  const labels = opts.labels || {};
  const state = {
    running: false, steer: true, disabled: false,
    agents: Array.isArray(opts.agents) ? opts.agents : [], agentId: opts.agentId || null, commands: Array.isArray(opts.commands) ? opts.commands : [],
    skills: { items: [], loading: false, error: '', heading: '' },
    sigil: null, dismissed: false, rows: [], active: 0, engaged: false, query: null, attached: false, holding: false, holdLabel: '', caret: 0
  };
  const attach = handlers.onAttach ? h('button', { type: 'button', class: 'bui-pb__attach', 'aria-label': labels.attach || null, title: labels.attach || null }, icon('clip', 15)) : null;
  const contextSlot = h('span', { class: 'bui-pb__slot' });
  const attachedSlot = h('span', { class: 'bui-pb__slot' });
  const files = h('div', { class: 'bui-pb__files', hidden: true }, attach, contextSlot, attachedSlot);
  const ta = h('div', {
    class: 'bui-pb__ta is-empty', contenteditable: 'plaintext-only', tabindex: '0', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'true',
    'data-placeholder': opts.placeholder || '', 'aria-placeholder': opts.placeholder || null, 'aria-label': opts.placeholder || labels.send || ''
  });
  const disabledRow = h('div', { class: 'bui-pb__disabled', hidden: true });
  let dot = statusDot(null);
  const agentName = h('span');
  const chevron = () => icon('chevron', 11, 2.4);
  const agentBtn = h('button', { type: 'button', class: 'bui-pb__modelbtn', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-label': labels.agent || '' }, dot, agentName, chevron());
  const pickers = {};
  for (const kind of ['model', 'effort', 'permission']) {
    const text = h('span', { class: 'bui-pb__opttext' });
    const lead = kind === 'effort' ? gauge(null) : kind === 'permission' ? icon('shield', 14) : null;
    const btn = h('button', { type: 'button', class: 'bui-pb__opt', 'data-pick': kind, 'aria-haspopup': 'listbox', 'aria-expanded': 'false', hidden: true }, lead, text, chevron());
    pickers[kind] = { btn, text, lead, meter: null, icon: kind === 'permission' ? 'shield' : null, items: () => [], menu: null };
    btn.addEventListener('click', () => openPicker(kind));
  }
  const send = h('button', { type: 'button', class: 'bui-pb__send', 'aria-label': labels.send || '' }, icon('send', 16));
  const go = h('button', { type: 'button', class: 'bui-pb__go' }, icon('send', 15));
  const more = h('button', { type: 'button', class: 'bui-pb__more', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-label': labels.sendOptions || null, title: labels.sendOptions || null }, chevron());
  const split = h('span', { class: 'bui-pb__split', hidden: true }, go, more);
  const row = h('div', { class: 'bui-pb__row' }, agentBtn, pickers.model.btn, pickers.effort.btn, h('span', { class: 'bui-pb__spacer' }), pickers.permission.btn, split, send);
  const el = h('div', { class: 'bui-pb' }, h('div', { class: 'bui-pb__box' }, files, ta, disabledRow, row));
  let menu = null;
  let hl = null;
  let composing = false;
  const history = { list: [{ parts: [], caret: 0 }], at: 0, type: '', last: 0, from: null };
  const isChip = (n) => n.nodeType === 1 && Boolean(n.dataset.skill);
  function partsOf(node, out = []) {
    let first = true;
    let block = false;
    for (const n of node.childNodes) {
      const isBlock = n.nodeType === 1 && (n.nodeName === 'DIV' || n.nodeName === 'P');
      if ((isBlock && !first) || (block && !isBlock)) pushPart(out, '\n');
      if (n.nodeType === 3) pushPart(out, n.data);
      else if (isChip(n)) pushPart(out, { name: n.dataset.skill });
      else if (n.nodeName === 'BR' && n !== node.lastChild) pushPart(out, '\n'); else if (n.nodeType === 1 && n.nodeName !== 'BR') partsOf(n, out);
      first = false;
      block = isBlock;
    }
    return out;
  }
  function current() {
    const parts = partsOf(ta);
    const last = ta.lastChild;
    if (!(last && last.nodeType === 3 && last.data.endsWith('\n') && endsWithBreak(parts))) return parts;
    parts[parts.length - 1] = parts[parts.length - 1].slice(0, -1);
    return mergedParts(parts);
  }
  const value = () => partsText(current());
  Object.defineProperty(ta, 'value', { get: value }); // Read like a textarea's, for the Electron tests and anything else that looks at the element.
  const canonical = () => [...ta.childNodes].every((n) => n.nodeType === 3 || isChip(n));
  function offsetAt(node, offset) { const r = document.createRange(); r.setStart(ta, 0); r.setEnd(node, offset); return partsText(partsOf(r.cloneContents())).length; }
  function selection() {
    const sel = document.getSelection();
    if (sel && sel.rangeCount && ta.contains(sel.anchorNode) && ta.contains(sel.focusNode)) {
      const len = value().length;
      const anchor = Math.min(offsetAt(sel.anchorNode, sel.anchorOffset), len);
      const focus = Math.min(offsetAt(sel.focusNode, sel.focusOffset), len);
      state.caret = Math.min(anchor, focus);
      return { start: state.caret, end: Math.max(anchor, focus), anchor, focus };
    }
    const at = Math.min(state.caret, value().length);
    return { start: at, end: at, anchor: at, focus: at };
  }
  const caret = () => selection().start;
  function pointAt(at) { // The DOM point for a position: in a text node, or before or after a chip (never inside one).
    let left = at;
    const nodes = ta.childNodes;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const len = n.nodeType === 3 ? n.data.length : isChip(n) ? n.dataset.skill.length + 1 : 0;
      if (left <= len) return n.nodeType === 3 ? [n, left] : [ta, left === 0 ? i : i + 1];
      left -= len;
    }
    return [ta, nodes.length];
  }
  const placeSelection = (anchor, focus = anchor) => document.getSelection().setBaseAndExtent(...pointAt(anchor), ...pointAt(focus));
  const skillOf = (name) => state.skills.items.find((s) => s.name === name) || { name };
  function chipFor(name) { const chip = skillChip(skillOf(name), labels); chip.setAttribute('contenteditable', 'false'); return chip; }
  function render(parts, anchor, focus = anchor) { // The selection only moves when it was in the input; otherwise the input keeps the caret for when it gets the focus.
    const sel = document.getSelection();
    const mine = document.activeElement === ta || Boolean(sel && sel.rangeCount && ta.contains(sel.anchorNode));
    const nodes = parts.map((p) => (typeof p === 'string' ? document.createTextNode(p) : chipFor(p.name)));
    if (endsWithBreak(parts)) nodes[nodes.length - 1].appendData('\n');
    ta.replaceChildren(...nodes);
    const len = partsText(parts).length;
    const clamp = (x) => Math.max(0, Math.min(x, len));
    state.caret = Math.min(clamp(anchor), clamp(focus));
    if (mine) placeSelection(clamp(anchor), clamp(focus));
    ta.classList.toggle('is-empty', !parts.length);
  }
  function chipify(parts, typing) {
    const out = [];
    parts.forEach((p, i) => {
      if (typeof p !== 'string') return out.push(p);
      const opts = { typing: typing || i < parts.length - 1, after: i > 0 };
      for (const q of skillParts(p, state.skills.items, opts)) out.push(typeof q === 'string' ? q : { name: q.name });
    });
    return mergedParts(out);
  }
  function reconcile(parts) {
    const known = new Set(state.skills.items.map((k) => k.name));
    const kept = parts.map((p, i) => {
      if (typeof p === 'string') return p;
      const before = parts[i - 1];
      const after = parts[i + 1];
      const starts = i === 0 || (typeof before === 'string' && /\s$/.test(before));
      const ends = after === undefined || (typeof after === 'string' && /^[\s,.;!?)]/.test(after));
      return starts && ends && (state.skills.loading || known.has(p.name)) ? p : `$${p.name}`;
    });
    return chipify(mergedParts(kept), true);
  }
  function focusInput() { if (document.activeElement === ta) return; ta.focus({ preventScroll: true }); placeSelection(Math.min(state.caret, value().length)); }
  function changed() { if (handlers.onChange) handlers.onChange(); }
  function record(type = '') {
    changed();
    const snap = { parts: current(), caret: caret() };
    const top = history.list[history.at];
    const from = history.from;
    history.from = null;
    if (sameParts(top.parts, snap.parts)) return void (top.caret = snap.caret);
    const now = Date.now();
    const merge = HISTORY_MERGING.has(type) && type === history.type && from === top.caret && now - history.last < HISTORY_MERGE_MS && history.at > 0;
    history.list.length = history.at + 1;
    if (merge) history.list[history.at] = snap; else history.at = history.list.push(snap) - 1;
    if (history.list.length > HISTORY_MAX) { history.list.shift(); history.at -= 1; }
    history.type = type;
    history.last = now;
  }
  function resetHistory() { history.list = [{ parts: current(), caret: state.caret }]; history.at = 0; history.type = ''; changed(); }
  function refresh() { refreshMenu(); updateSend(); }
  function undo(step) {
    const i = history.at + step;
    if (state.disabled || i < 0 || i >= history.list.length) return;
    history.at = i;
    history.type = '';
    render(reconcile(history.list[i].parts), history.list[i].caret);
    state.dismissed = false;
    refresh();
    changed();
  }
  function settle(type) {
    const parts = current();
    const next = reconcile(parts);
    const chipped = !sameParts(parts, next);
    if (chipped || !canonical()) { const { anchor, focus } = selection(); render(next, anchor, focus); } else ta.classList.toggle('is-empty', !parts.length);
    record(chipped ? 'chip' : type);
  }
  function insert(text, type) {
    const { start, end } = selection();
    let add = text;
    const last = /(?:^|\s)\$([a-zA-Z0-9][a-zA-Z0-9:_-]*)$/.exec(add);
    if (type === 'paste' && last && state.skills.items.some((s) => s.name === last[1]) && !/^[\s,.;!?)]/.test(value().slice(end))) add += ' ';
    render(reconcile(spliceParts(current(), start, end, add)), start + add.length);
    record(type);
    state.dismissed = false;
    refresh();
  }
  function restyle() {
    if (composing) return;
    const parts = current();
    const next = reconcile(parts);
    if (sameParts(parts, next)) return;
    const { anchor, focus } = selection();
    render(next, anchor, focus);
    history.list[history.at] = { parts: next, caret: state.caret };
  }
  const currentAgent = () => state.agents.find((a) => a.id === state.agentId) || state.agents[0];
  const hint = (v) => (typeof v === 'function' ? v(currentAgent() ? currentAgent().name : '') : v || '');
  const runningMode = () => (state.steer ? 'steer' : 'queue');
  const hasMessage = () => Boolean(value().trim()) || state.attached;
  function updateSend() {
    send.replaceChildren(icon(state.running ? 'stop' : 'send', 16));
    send.setAttribute('aria-label', state.running ? labels.stop || '' : labels.send || '');
    send.classList.toggle('is-stop', state.running);
    send.disabled = state.running ? false : state.disabled || state.holding || !hasMessage();
    send.title = !state.running && state.holding ? state.holdLabel : '';
    attrOrNone(send, 'aria-description', send.title);
    const offered = state.running && !state.disabled && hasMessage();
    split.hidden = !offered;
    send.classList.toggle('is-quiet', offered);
    if (!offered && more.getAttribute('aria-expanded') === 'true' && openMenu) openMenu.close();
    const steer = runningMode() === 'steer';
    go.replaceChildren(icon(steer ? 'send' : 'clock', 15));
    go.disabled = state.holding;
    go.setAttribute('aria-label', steer ? labels.steer || '' : labels.queue || '');
    go.title = state.holding ? state.holdLabel : `${hint(steer ? labels.steerHint : labels.queueHint)} (Enter)`;
    attrOrNone(go, 'aria-description', state.holding ? state.holdLabel : steer ? hint(labels.steerHint) : hint(labels.cantSteer));
  }
  function toggleMenu(anchor, align, items, onPick) {
    if (anchor.getAttribute('aria-expanded') === 'true') return openMenu && openMenu.close();
    const picked = (id) => { focusInput(); onPick(id); };
    return glideMenu({ anchor, align, items: items(), onPick: picked });
  }
  function refreshFiles() {
    if (attach) attach.hidden = state.disabled;
    files.hidden = !(attach && !attach.hidden) && !contextSlot.childNodes.length && !attachedSlot.childNodes.length;
  }
  function renderAgent() {
    const agent = currentAgent();
    agentName.textContent = agent ? agent.name : '';
    dot.replaceWith((dot = statusDot(agent ? agent.status : null)));
    agentBtn.hidden = !state.agents.length;
  }
  function token() {
    const at = caret();
    const m = /(^|\s)([/$])([\w:-]*)$/.exec(value().slice(0, at));
    if (!m || (m[2] === '$' && /^[0-9]/.test(m[3]))) return null;
    return { sigil: m[2], query: m[3].toLowerCase(), start: m.index + m[1].length, end: at };
  }
  function closeMenu() { if (menu) menu.remove(); menu = hl = null; Object.assign(state, { rows: [], query: null, sigil: null, engaged: false }); }
  function skillMatches(query) {
    const items = state.skills.items;
    if (!query) return items.slice(0, SKILL_ROWS_MAX);
    const scored = [];
    for (const k of items) {
      const name = k.name.toLowerCase();
      const score = name.startsWith(query) ? 0 : name.split(/[-_:]/).some((w) => w.startsWith(query)) ? 1 : name.includes(query) ? 2 : String(k.description || '').toLowerCase().includes(query) ? 3 : -1;
      if (score >= 0) scored.push({ k, score });
    }
    return scored.sort((a, b) => a.score - b.score || a.k.name.localeCompare(b.k.name)).slice(0, SKILL_ROWS_MAX).map((x) => x.k);
  }
  function highlight() {
    if (!hl) return;
    const row = state.rows[state.active];
    if (!row || !state.engaged) hl.style.opacity = '0'; else Object.assign(hl.style, { top: `${row.el.offsetTop}px`, height: `${row.el.offsetHeight}px`, opacity: '1' });
  }
  function refreshMenu() {
    const tok = state.disabled || state.dismissed || state.holding ? null : token();
    if (!tok) return closeMenu();
    const skills = tok.sigil === '$';
    const same = tok.query === state.query && tok.sigil === state.sigil;
    const was = same && state.rows[state.active] ? state.rows[state.active].cmd.name : null;
    if (!same) Object.assign(state, { active: 0, engaged: false });
    const opened = !menu || tok.sigil !== state.sigil;
    state.query = tok.query;
    state.sigil = tok.sigil;
    const matches = skills
      ? skillMatches(tok.query).map((k) => ({ name: k.name, label: k.description, description: k.description, tag: k.scope, icon: 'skill', skill: true }))
      : state.commands.filter((c) => String(c.name).toLowerCase().startsWith(tok.query));
    const kept = was === null ? -1 : matches.findIndex((m) => m.name === was);
    state.active = kept >= 0 ? kept : Math.min(state.active, Math.max(matches.length - 1, 0));
    if (!menu) el.prepend((menu = h('div', { class: 'bui-pb__menu', role: 'listbox' })));
    hl = h('span', { class: 'bui-glide__hl', 'aria-hidden': 'true' });
    const list = h('div', { class: 'bui-pb__list' }, hl);
    state.rows = matches.map((cmd, i) => {
      const rowEl = h(
        'button',
        { type: 'button', class: 'bui-pb__cmd', role: 'option', 'aria-selected': String(i === state.active), tabindex: '-1', title: cmd.description || null },
        h('span', { class: 'bui-pb__cmdicon' }, cmd.icon ? icon(cmd.icon, 15) : null),
        h('span', { class: 'bui-pb__cmdname', text: `${skills ? '$' : '/'}${cmd.name}` }),
        h('span', { class: 'bui-pb__cmddesc', text: cmd.label || cmd.description || '' }),
        cmd.tag ? h('span', { class: 'bui-pb__cmdtag', text: cmd.tag }) : null
      );
      rowEl.addEventListener('mousedown', (e) => e.preventDefault());
      rowEl.addEventListener('mouseenter', () => { Object.assign(state, { active: i, engaged: true }); highlight(); });
      rowEl.addEventListener('click', () => pick(cmd));
      list.append(rowEl);
      return { el: rowEl, cmd };
    });
    list.addEventListener('mouseleave', () => { state.engaged = false; highlight(); });
    const k = state.skills;
    const empty = (text, busy = false) => h('div', { class: 'bui-pb__empty', role: busy ? 'status' : null }, busy ? icon('spinner') : null, h('span', { text: text || '' }));
    const body = matches.length ? list
      : skills && k.loading ? empty(labels.skillsLoading, true)
      : skills && k.error ? empty(k.error)
      : skills && !k.items.length ? empty(labels.noSkills) : empty(typeof labels.noMatches === 'function' ? labels.noMatches(tok.query) : labels.noMatches || '');
    menu.replaceChildren(...(skills && k.heading ? [h('div', { class: 'bui-pb__heading', text: k.heading })] : []), body);
    highlight();
    if (opened && !skills && handlers.onSlash) handlers.onSlash();
    if (opened && skills && handlers.onDollar) handlers.onDollar();
  }
  function pick(cmd) {
    const tok = token();
    closeMenu();
    state.dismissed = false;
    focusInput();
    if (cmd.skill && tok && tok.sigil === '$') {
      const parts = current();
      const spaced = /^\s/.test(partsText(parts).slice(tok.end));
      render(reconcile(spliceParts(parts, tok.start, tok.end, `$${cmd.name}${spaced ? '' : ' '}`)), tok.start + cmd.name.length + 2);
      record('pick');
      return updateSend();
    }
    if (handlers.onCommand && handlers.onCommand(cmd.name) === false) return;
    if (tok) { render(spliceParts(current(), tok.start, tok.end, ''), tok.start); record('pick'); }
    updateSend();
  }
  function submit(mode = null) {
    const text = value().trim();
    if ((!text && !state.attached) || state.disabled || state.holding) return;
    if (handlers.onSend && handlers.onSend(text, state.running ? mode || runningMode() : null) === false) return;
    render([], 0);
    resetHistory();
    closeMenu();
    updateSend();
  }
  if (attach) attach.addEventListener('click', () => handlers.onAttach());
  ta.addEventListener('paste', (e) => {
    const data = e.clipboardData;
    const pasted = data ? [...data.files] : [];
    const types = data ? [...data.types] : [];
    e.preventDefault();
    if (state.disabled) return;
    if (pasted.length && handlers.onFiles && !types.includes('text/plain')) return handlers.onFiles(pasted.map((file) => ({ file, folder: false })));
    const text = data ? data.getData('text/plain').replace(/\r\n?/g, '\n') : '';
    if (text) insert(text, 'paste');
  });
  function copy(e, cut) {
    const sel = document.getSelection();
    const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!r || r.collapsed || !ta.contains(r.commonAncestorContainer)) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', partsText(partsOf(r.cloneContents())));
    if (cut) insert('', 'cut');
  }
  ta.addEventListener('copy', (e) => copy(e, false));
  ta.addEventListener('cut', (e) => copy(e, !state.disabled));
  ta.addEventListener('compositionstart', () => (composing = true));
  ta.addEventListener('compositionend', () => { composing = false; settle('insertText'); refresh(); });
  ta.addEventListener('input', (e) => { state.dismissed = false; if (!composing && !e.isComposing) settle(e.inputType); refresh(); });
  ta.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') { e.preventDefault(); return undo(e.inputType === 'historyUndo' ? -1 : 1); }
    const { start, end } = selection();
    history.from = start === end ? start : null;
  });
  ta.addEventListener('blur', () => { caret(); closeMenu(); });
  ta.addEventListener('click', () => refreshMenu());
  ta.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // While an IME composes, Enter, Tab, the arrows and Escape are its keys: they must not pick a command or send.
    const key = e.key.toLowerCase();
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (state.disabled && mod && key === 'a') { e.preventDefault(); return placeSelection(0, value().length); }
    if (mod && (key === 'z' || key === 'y')) { e.preventDefault(); return undo(key === 'y' || e.shiftKey ? 1 : -1); }
    const listed = menu && state.rows.length;
    if (listed && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const n = state.rows.length;
      Object.assign(state, { active: (state.active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n, engaged: true });
      state.rows.forEach((r, i) => r.el.setAttribute('aria-selected', String(i === state.active)));
      state.rows[state.active].el.scrollIntoView({ block: 'nearest' });
      return highlight();
    }
    if (listed && ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab')) { e.preventDefault(); return pick(state.rows[state.active].cmd); }
    if (e.key === 'Escape') {
      if (!menu) return;
      e.preventDefault();
      e.stopPropagation();
      state.dismissed = true;
      return closeMenu();
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(state.running && e.altKey ? 'queue' : null); }
  });
  send.addEventListener('click', () => (!state.running ? submit() : handlers.onStop && handlers.onStop()));
  go.addEventListener('click', () => submit(runningMode()));
  more.addEventListener('click', () => {
    const off = state.holding || !hasMessage();
    toggleMenu(more, 'right', () => [
      { id: 'steer', label: labels.steer || '', sub: hint(state.steer ? labels.steerHint : labels.cantSteer), tag: state.steer ? 'Enter' : '', icon: 'send', disabled: off || !state.steer },
      { id: 'queue', label: labels.queue || '', sub: hint(labels.queueHint), tag: state.steer ? 'Alt+Enter' : 'Enter', icon: 'clock', disabled: off }
    ], (id) => submit(id === 'steer' ? 'steer' : 'queue'));
  });
  agentBtn.addEventListener('click', () => {
    const items = () => state.agents.map((a) => ({ id: a.id, label: a.name, tag: a.tag, status: a.status, checked: a.id === state.agentId }));
    toggleMenu(agentBtn, 'left', items, (id) => handlers.onAgent && handlers.onAgent(id));
  });
  function openPicker(kind, again = false) {
    const p = pickers[kind];
    if (!again && p.btn.getAttribute('aria-expanded') === 'true') return openMenu && openMenu.close();
    const items = p.items();
    p.shown = JSON.stringify(items);
    const picked = (id) => { focusInput(); if (handlers.onPick) handlers.onPick(kind, id); };
    p.menu = glideMenu({ anchor: p.btn, align: 'left', items, onPick: picked });
  }
  function swapLead(p, next) { p.lead.replaceWith(next); p.lead = next; }
  const api = {
    el,
    focus: () => focusInput(),
    setValue(text) { const s = String(text ?? ''); render(chipify(s ? [s] : [], false), s.length); resetHistory(); updateSend(); },
    prepend(text) {
      const add = String(text ?? '');
      if (!add) return;
      const { anchor, focus } = selection();
      render(reconcile(spliceParts(current(), 0, 0, add)), anchor + add.length, focus + add.length);
      record('prepend');
      updateSend();
    },
    getValue: () => value(),
    shownAgent() { const a = currentAgent(); return a ? a.id : null; },
    setRunning(running) { state.running = Boolean(running); updateSend(); },
    setSteer(can) { state.steer = can !== false; updateSend(); },
    setHolding(holding, label = '') {
      const was = state.holding;
      state.holding = Boolean(holding);
      state.holdLabel = String(label || '');
      el.classList.toggle('is-holding', state.holding);
      if (state.holding) closeMenu(); else if (was && document.activeElement === ta) refreshMenu();
      updateSend();
    },
    setDisabled(disabled, reason, readable = false) {
      state.disabled = Boolean(disabled);
      el.classList.toggle('is-disabled', state.disabled);
      ta.hidden = state.disabled && !readable;
      const editable = state.disabled ? 'false' : 'plaintext-only';
      if (ta.getAttribute('contenteditable') !== editable) ta.setAttribute('contenteditable', editable);
      ta.setAttribute('aria-readonly', String(state.disabled));
      disabledRow.hidden = !state.disabled;
      disabledRow.replaceChildren();
      if (state.disabled && reason != null) disabledRow.append(reason instanceof Node ? reason : String(reason));
      if (state.disabled) closeMenu();
      refreshFiles();
      updateSend();
    },
    setAgents(list, currentId) {
      state.agents = Array.isArray(list) ? list : [];
      if (currentId !== undefined) state.agentId = currentId;
      renderAgent();
      updateSend();
    },
    // kind: 'model', 'effort' or 'permission'; items: a function that returns glideMenu items; meter: the effort level (0 to 1, null for none); tone 'warn' marks a level that never asks.
    setPicker(kind, { text = '', label = '', items, hidden = false, meter = null, icon: iconName = null, tone = '' } = {}) {
      const p = pickers[kind];
      if (!p) return;
      if (kind === 'effort' && meter !== p.meter) { swapLead(p, gauge(meter)); p.meter = meter; }
      if (kind === 'permission' && iconName && iconName !== p.icon) { swapLead(p, icon(iconName, 14)); p.icon = iconName; }
      if (tone) p.btn.dataset.tone = tone; else delete p.btn.dataset.tone;
      p.text.textContent = text;
      p.text.hidden = !text;
      p.btn.setAttribute('aria-label', label);
      p.btn.title = label;
      p.btn.hidden = Boolean(hidden);
      if (typeof items === 'function') p.items = items;
      const open = p.menu && openMenu === p.menu; // An open menu is drawn again only when its items changed, so the row in focus stays put otherwise.
      if (open && p.btn.hidden) openMenu.close(); else if (open && JSON.stringify(p.items()) !== p.shown) openPicker(kind, true);
    },
    setContext(chip) {
      contextSlot.replaceChildren();
      const remove = chip && chip.querySelector ? chip.querySelector('.bui-entity__x') : null;
      if (remove && labels.removeContext && !remove.getAttribute('aria-label')) remove.setAttribute('aria-label', labels.removeContext);
      if (chip) contextSlot.append(chip);
      refreshFiles();
    },
    setAttachments(chips) {
      const list = Array.isArray(chips) ? chips.filter(Boolean) : [];
      const lost = attachedSlot.contains(document.activeElement);
      attachedSlot.replaceChildren(...list);
      state.attached = list.length > 0;
      refreshFiles();
      updateSend();
      if (lost && !attachedSlot.contains(document.activeElement)) focusInput();
    },
    setCommands(list) { state.commands = Array.isArray(list) ? list : []; if (menu && state.sigil === '/') refreshMenu(); },
    setSkills({ items = [], loading = false, error = '', heading = '' } = {}) {
      state.skills = { items: Array.isArray(items) ? items : [], loading: Boolean(loading), error: String(error || ''), heading: String(heading || '') };
      restyle();
      if (menu && state.sigil === '$') refreshMenu();
    },
    setPlaceholder(text) { ta.dataset.placeholder = String(text ?? ''); attrOrNone(ta, 'aria-placeholder', text ? String(text) : ''); }
  };
  renderAgent();
  api.setContext(opts.context || null);
  updateSend();
  return api;
}
