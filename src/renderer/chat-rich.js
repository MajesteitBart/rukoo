import { t, getLocale } from './i18n.js';
import { icons, emojiGroupIcons } from './icons.js';
import { fileSize } from './ui.js';
import { h } from './agent/bui.js';
import { parse } from './chat-markdown.js';
import { fileLayout, fitBox, fileKind, cardImage, reactionNames, REACTION_LIMIT, VIEWABLE } from './chat-model.js';
import { FORMATS, SHORTCUTS } from './chat-format.js';

// Team chat's rich messages (contract 3.3 to 3.6, 5.2) for chat-view.js and chat-input.js. What people wrote or sent reaches the DOM only through h()'s text prop and text nodes, never as HTML.
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const WEB = window.mail?.platform === 'web';
const ROVE = { 'data-roving': '', tabindex: '-1' };
const quietly = (fn) => { try { return fn(); } catch (_) { return undefined; } };
export function svg(name) { const tpl = document.createElement('template'); tpl.innerHTML = icons[name] || ''; return tpl.content.firstElementChild; }
const iconBtn = (cls, label, title, icon, onclick) => h('button', { type: 'button', class: cls, ...ROVE, 'aria-label': label, title, onclick }, svg(icon));
// ---------- Markdown (contract 3.3) ---------- One to three emoji and nothing else show larger.
const ONLY_EMOJI = /^(?:\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|️|‍\p{Extended_Pictographic})*\s*){1,3}$/u;
function appendAll(el, list, make) {
  for (const x of list || []) { const node = make(x); if (node) el.append(node); }
  return el;
}
export function textEl(text, mentions, { me = null, blocked = false, nameOf = () => '' } = {}) {
  const s = typeof text === 'string' ? text : '';
  let blocks;
  try {
    blocks = parse(s, mentions, { me, blocked });
  } catch (_) { blocks = [{ type: 'paragraph', lines: s.split('\n').map((line) => [{ type: 'text', text: line }]) }]; }
  const div = appendAll(h('div', { class: 'ch-text sel' }), blocks, (b) => blockEl(b, nameOf));
  if (s.trim() && ONLY_EMOJI.test(s.trim())) div.classList.add('is-jumbo');
  return div;
}
function linesInto(el, lines, nameOf) {
  (lines || []).forEach((line, i) => { if (i) el.append('\n'); inlineInto(el, line, nameOf); });
  return el;
}
const level = (b) => Math.min(3, Math.max(1, b.level || 1));
function blockEl(b, nameOf) {
  switch (b && b.type) {
    case 'paragraph': return linesInto(h('p', { class: 'ch-p' }), b.lines, nameOf);
    case 'heading': return inlineInto(h('p', { class: `ch-h is-${level(b)}`, role: 'heading', 'aria-level': String(level(b) + 2) }), b.content, nameOf);
    case 'quote': return linesInto(h('blockquote', { class: 'ch-quote' }), b.lines, nameOf);
    case 'list': return listEl(b, nameOf);
    case 'code': return h('pre', { class: 'ch-pre' }, h('code', { text: String(b.text ?? '') }));
    default: return null;
  }
}
function listEl(b, nameOf) {
  const make = (ordered, start) => h(ordered ? 'ol' : 'ul', { class: 'ch-list', start: ordered && Number.isSafeInteger(start) && start !== 1 ? String(start) : null });
  const root = make(Boolean(b.ordered), b.start);
  const stack = [{ list: root, depth: 0, ordered: Boolean(b.ordered), last: null }];
  for (const item of b.items || []) {
    const depth = Math.max(0, Math.min(2, item.depth || 0));
    const ordered = typeof item.ordered === 'boolean' ? item.ordered : Boolean(b.ordered);
    while (stack.length > 1 && stack.at(-1).depth > depth) stack.pop();
    let top = stack.at(-1);
    while (depth > top.depth && top.last) {
      const inner = make(ordered, item.number);
      top.last.append(inner);
      stack.push((top = { list: inner, depth: top.depth + 1, ordered, last: null }));
    }
    if (top.depth > 0 && top.ordered !== ordered && top.list.parentElement) {
      const inner = make(ordered, item.number);
      top.list.parentElement.append(inner);
      stack[stack.length - 1] = top = { list: inner, depth: top.depth, ordered, last: null };
    }
    top.list.append((top.last = inlineInto(h('li'), item.content, nameOf)));
  }
  return root;
}
const inlineInto = (el, list, nameOf) => appendAll(el, list, (n) => inlineEl(n, nameOf));
function inlineEl(n, nameOf) {
  switch (n && n.type) {
    case 'text': return document.createTextNode(String(n.text ?? ''));
    case 'code': return h('code', { class: 'ch-code', text: String(n.text ?? '') });
    case 'strong':
    case 'em':
    case 'strike': return inlineInto(h(n.type === 'strike' ? 's' : n.type), n.children, nameOf);
    case 'link': {
      const a = inlineInto(h('a', { class: 'ch-link', href: String(n.href || ''), target: '_blank', rel: 'noopener noreferrer' }), n.children, nameOf);
      if (a.textContent !== n.href) a.title = n.href;
      return a;
    }
    case 'mention': return h('span', { class: n.me ? 'ch-mention is-me' : 'ch-mention', title: nameOf(n.actor) || null, text: String(n.text ?? '') });
    default: return null;
  }
}
const nameList = (names) => new Intl.ListFormat(getLocale(), { type: 'conjunction', style: 'long' }).format(names);
export function reactionWho(group, { me, members }) {
  const { names, more } = reactionNames(group, { me, members, t });
  const list = more ? t('chat.react.namesMore', { names: names.join(', '), count: more }) : nameList(names);
  return t('chat.react.who', { names: list, emoji: group.emoji, count: (group.actors || []).length });
}
export function reactionsEl(reactions, { me, members, canAdd = true, onToggle, onAdd }) {
  const row = h('div', { class: 'ch-reacts', role: 'group', 'aria-label': t('chat.react.label') });
  for (const g of reactions || []) {
    const actors = Array.isArray(g.actors) ? g.actors : [];
    if (!actors.length) continue;
    const mine = actors.includes(me);
    const who = reactionWho(g, { me, members });
    row.append(h('button', { type: 'button', class: `ch-react${mine ? ' is-mine' : ''}`, 'data-emoji': g.emoji, ...ROVE, 'aria-pressed': String(mine), 'aria-label': who, title: who, onclick: () => onToggle && onToggle(g.emoji, !mine) },
      h('span', { class: 'ch-react-e', 'aria-hidden': 'true', text: g.emoji }), h('span', { class: 'ch-react-n', 'aria-hidden': 'true', text: String(actors.length) })));
  }
  if (canAdd && (reactions || []).length < REACTION_LIMIT) {
    const add = iconBtn('ch-react-add', t('chat.react.add'), t('chat.react.add'), 'smilePlus', () => onAdd && onAdd(add));
    row.append(add);
  }
  return row;
}
const KIND_ICONS = { image: 'image', pdf: 'filePdf', video: 'fileVideo', audio: 'fileAudio', archive: 'fileArchive', sheet: 'fileSheet', slides: 'fileSlides', doc: 'fileText', text: 'fileText', file: 'file' };
export const fileIcon = (file) => KIND_ICONS[fileKind(file)] || 'file';
const imageUrls = new Map();
let lazy = null;
const pending = new WeakMap();
function observeImage(img, load) {
  lazy ||= new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      lazy.unobserve(e.target);
      const run = pending.get(e.target);
      pending.delete(e.target);
      run?.();
    }
  }, { rootMargin: '600px 0px' });
  pending.set(img, load);
  lazy.observe(img);
}
function imageUrl(file, url) {
  let p = imageUrls.get(file.id);
  if (!p && url) imageUrls.set(file.id, (p = Promise.resolve().then(() => url(file)).then((r) => (r && typeof r.url === 'string' ? r.url : typeof r === 'string' ? r : null))));
  return Promise.resolve(p);
}
const forgetUrl = (file, p) => imageUrls.get(file.id) === p && imageUrls.delete(file.id);
function fillImage(img, file, url, mark, live = () => true, again = () => true, tries = 0) {
  const p = imageUrl(file, url);
  const failed = () => { forgetUrl(file, p); if (live()) mark('is-failed'); };
  p.then((src) => {
    if (!live()) return;
    if (!src) return failed();
    img.onload = () => live() && mark('is-loaded');
    img.onerror = () => {
      if (!live()) return;
      forgetUrl(file, p);
      if (tries < 1 && again()) fillImage(img, file, url, mark, live, again, tries + 1); else failed();
    };
    img.src = src;
  }, failed);
}
export function loadImage(img, file, url) {
  const box = img.parentElement;
  const run = () => fillImage(img, file, url, (cls) => box && box.classList.add(cls));
  if (imageUrls.get(file.id)) run(); else observeImage(img, run);
}
// Images in a grid, other files as cards; pending: an unsent message's files, which show but don't open yet.
export function filesEl(files, { pending: unsent = false, url, onView, onOpen, onSave } = {}) {
  const { images, allImages, more, files: rest } = fileLayout(files);
  const wrap = h('div', { class: 'ch-files' });
  if (images.length && !unsent) {
    const grid = h('div', { class: `ch-media is-n${images.length}` });
    if (images.length === 1) {
      const box = fitBox(images[0].width, images[0].height);
      grid.style.setProperty('--w', `${box.width}px`);
      grid.style.setProperty('--ar', `${box.width} / ${box.height}`);
    }
    images.forEach((f, i) => {
      const extra = i === 3 && more ? more : 0;
      const label = extra ? t('chat.files.openImageMore', { name: f.name, count: extra }) : t('chat.files.openImage', { name: f.name });
      const img = h('img', { alt: f.name || '', draggable: 'false' });
      grid.append(h('button', { type: 'button', class: 'ch-img', 'data-file': f.id, ...ROVE, 'aria-label': label, title: f.name || '', onclick: () => onView && onView(allImages, i) },
        h('span', { class: 'ch-img-ph', 'aria-hidden': 'true' }, svg('image')), img, extra ? h('span', { class: 'ch-img-more', 'aria-hidden': 'true', text: `+${extra}` }) : null));
      if (url) loadImage(img, f, url);
    });
    wrap.append(grid);
  }
  const cards = unsent ? [...allImages, ...rest] : rest;
  if (cards.length) wrap.append(h('div', { class: 'ch-file-list' }, cards.map((f) => fileCard(f, { unsent, onOpen, onSave }))));
  return wrap;
}
const fileText = (name, sub) => h('span', { class: 'ch-file-text' }, h('span', { class: 'ch-file-name', text: name, title: name }), sub);
function fileCard(f, { unsent, onOpen, onSave }) {
  const meta = fileSize(Number(f.size) || 0);
  const name = f.name || '';
  const tile = h('span', { class: 'ch-file-ic', 'aria-hidden': 'true' }, svg(fileIcon(f)));
  const text = fileText(name, h('span', { class: 'ch-file-meta', text: meta }));
  if (unsent) return h('div', { class: 'ch-file is-unsent', 'data-file': f.id }, tile, text);
  const label = { name, size: meta };
  const tab = WEB && VIEWABLE.has(String(f.type || '').toLowerCase());
  const openLabel = WEB ? t(tab ? 'chat.files.webOpenImage' : 'chat.files.webOpen', label) : t('chat.files.open', label);
  const openTitle = WEB ? t(tab ? 'chat.files.webOpenImageTitle' : 'chat.files.webOpenTitle') : t('chat.files.openTitle');
  const card = h('div', { class: 'ch-file', 'data-file': f.id },
    h('button', { type: 'button', class: 'ch-file-main', ...ROVE, 'aria-label': openLabel, title: openTitle, onclick: () => onOpen && onOpen(f, card) }, tile, text),
    iconBtn('ch-file-dl', t('chat.files.save', { name }), t('chat.files.saveTitle'), 'download', () => onSave && onSave(f, card)));
  return card;
}
export async function busyCard(card, work) {
  if (!card || card.classList.contains('is-busy')) return work();
  card.classList.add('is-busy');
  card.setAttribute('aria-busy', 'true');
  const ic = card.querySelector('.ch-file-ic');
  const was = ic ? [...ic.childNodes] : [];
  ic?.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }));
  try { return await work(); } finally { card.classList.remove('is-busy'); card.removeAttribute('aria-busy'); ic?.replaceChildren(...was); }
}
export function cardsEl(previews, { canRemove = false, onRemove, url } = {}) {
  const wrap = h('div', { class: 'ch-cards' });
  for (const p of previews || []) {
    if (!p || !p.url || !p.title) continue;
    const where = cardImage(p);
    const title = h('a', { class: 'ch-card-title', href: p.url, target: '_blank', rel: 'noopener noreferrer', ...ROVE, text: p.title, title: p.url });
    const card = h('div', { class: `ch-card is-${where}${p.video ? ' is-video' : ''}`, 'data-url': p.url },
      h('div', { class: 'ch-card-text' }, p.site ? h('span', { class: 'ch-card-site', text: p.site }) : null, title, p.description ? h('span', { class: 'ch-card-desc', text: p.description }) : null));
    if (p.image && p.image.id) {
      const img = h('img', { alt: '', draggable: 'false' });
      const box = h('span', { class: 'ch-card-img', 'aria-hidden': 'true' }, h('span', { class: 'ch-img-ph' }, svg('image')), img, p.video ? h('span', { class: 'ch-card-play' }, svg('play')) : null);
      if (where === 'below') { const fit = fitBox(p.image.width, p.image.height, 360, 200); box.style.aspectRatio = `${fit.width} / ${fit.height}`; }
      card.append(box);
      if (url) loadImage(img, p.image, url);
    }
    if (canRemove) {
      card.append(iconBtn('ch-card-x', t('chat.cards.remove', { title: p.title }), t('chat.cards.removeTitle'), 'close', (e) => {
        e.stopPropagation();
        if (onRemove) onRemove(p.url, card);
      }));
    }
    card.addEventListener('click', (e) => { if (e.target.closest('a, button') || document.getSelection()?.toString()) return; title.click(); });
    wrap.append(card);
  }
  return wrap.childNodes.length ? wrap : null;
}
let viewer = null;
export function openViewer(images, index, { url, onOpen, onSave } = {}) {
  if (viewer) viewer.close();
  const list = (images || []).filter(Boolean);
  if (!list.length) return null;
  const returnTo = document.activeElement;
  let at = Math.max(0, Math.min(index || 0, list.length - 1));
  const name = h('span', { class: 'ch-viewer-name' });
  const meta = h('span', { class: 'ch-viewer-meta' });
  const btn = (id, icon, label, text = null) => h('button', { type: 'button', class: text ? 'btn secondary sm' : 'icon-btn', 'data-viewer': id, 'aria-label': label, title: label }, svg(icon), text ? h('span', { text }) : null);
  const openB = btn('open', 'popOut', t(WEB ? 'chat.viewer.webOpenTitle' : 'chat.viewer.openTitle'), t('chat.viewer.open'));
  const saveB = btn('save', 'download', t(WEB ? 'chat.viewer.webSaveTitle' : 'chat.viewer.saveTitle'), t(WEB ? 'chat.viewer.webSave' : 'chat.viewer.save'));
  const closeB = btn('close', 'close', t('chat.viewer.close'));
  const bar = h('div', { class: 'ch-viewer-bar' }, h('div', { class: 'ch-viewer-titles' }, name, meta), h('div', { class: 'ch-viewer-actions' }, openB, saveB, closeB));
  const img = h('img', { class: 'ch-viewer-img', alt: '', draggable: 'false' });
  const stage = h('div', { class: 'ch-viewer-stage' }, img);
  const prev = btn('prev', 'chevronLeft', t('chat.viewer.previous'));
  const next = btn('next', 'chevronRight', t('chat.viewer.next'));
  prev.classList.add('ch-viewer-step', 'is-prev');
  next.classList.add('ch-viewer-step', 'is-next');
  const root = h('div', { class: 'scrim ch-viewer', role: 'dialog', 'aria-modal': 'true' }, bar, stage);
  if (list.length > 1) root.append(prev, next);
  let token = 0;
  function show() {
    const f = list[at];
    const my = ++token;
    const size = fileSize(Number(f.size) || 0);
    name.textContent = f.name || '';
    name.title = f.name || '';
    meta.textContent = list.length > 1 ? t('chat.viewer.position', { n: at + 1, count: list.length, size }) : size;
    root.setAttribute('aria-label', f.name || t('chat.viewer.label'));
    img.alt = f.name || '';
    img.removeAttribute('src');
    stage.classList.remove('is-loaded', 'is-failed');
    const box = fitBox(f.width, f.height, f.width || 360, f.height || 280);
    img.width = box.width;
    img.height = box.height;
    fillImage(img, f, url, (cls) => stage.classList.add(cls), () => my === token, () => Boolean(url));
    prev.disabled = at === 0;
    next.disabled = at === list.length - 1;
  }
  const step = (to) => { at = Math.max(0, Math.min(list.length - 1, to)); show(); };
  function close({ refocus = true } = {}) {
    if (viewer !== api) return;
    viewer = null;
    document.removeEventListener('keydown', onKey, true);
    root.remove();
    if (refocus && returnTo && document.contains(returnTo)) returnTo.focus({ preventScroll: true });
  }
  function onKey(e) {
    const arrow = (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && list.length > 1 && !e.altKey && !e.ctrlKey;
    if (e.key !== 'Escape' && e.key !== 'Tab' && !arrow) return;
    e.preventDefault();
    if (e.key === 'Tab') {
      const stops = [...root.querySelectorAll('button:not(:disabled)')];
      const i = stops.indexOf(document.activeElement);
      return stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
    }
    e.stopPropagation();
    if (arrow) step(at + (e.key === 'ArrowRight' ? 1 : -1)); else close();
  }
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-viewer]');
    if (!b) return (e.target === root || e.target === stage) && close();
    const f = list[at];
    const action = b.dataset.viewer;
    if (action === 'close') close();
    else if (action === 'open' && onOpen) onOpen(f, b);
    else if (action === 'save' && onSave) onSave(f, b);
    else if (action === 'prev' && at > 0) step(at - 1); else if (action === 'next' && at < list.length - 1) step(at + 1);
  });
  const api = { close, el: root };
  viewer = api;
  document.body.append(root);
  document.addEventListener('keydown', onKey, true);
  show();
  closeB.focus({ preventScroll: true });
  return api;
}
export const viewerOpen = () => Boolean(viewer);
export function closeViewer({ refocus = true } = {}) { viewer?.close({ refocus }); }
let emojiMods = null;
const dataByLocale = new Map();
export function emojiData() {
  emojiMods ||= Promise.all([import('./emoji/index.js'), import('./emoji/recent.js')]);
  const locale = getLocale();
  if (!dataByLocale.has(locale)) {
    const p = emojiMods.then(([index]) => index.loadEmoji(locale));
    p.catch(() => dataByLocale.delete(locale));
    dataByLocale.set(locale, p);
  }
  return Promise.all([dataByLocale.get(locale), emojiMods.then(([, recent]) => recent)]).then(([data, recent]) => ({ data, recent }));
}
export const withTone = (e, tone) => (tone > 0 && Array.isArray(e.skins) && e.skins[tone - 1] ? e.skins[tone - 1] : e.char);
const byChar = (data, char) => (typeof data.byChar === 'function' ? data.byChar(char) : null);
const TONES = ['✋', '✋\u{1F3FB}', '✋\u{1F3FC}', '✋\u{1F3FD}', '✋\u{1F3FE}', '✋\u{1F3FF}'];
const COLUMNS = 9;
let picker = null;
export const pickerOpen = () => Boolean(picker);
export function closeEmojiPicker({ refocus = true } = {}) { picker?.close({ refocus }); }
export function openEmojiPicker({ anchor, onPick, onClose, label = t('chat.emoji.label') } = {}) {
  if (picker) { const same = picker.anchor === anchor; picker.close(); if (same) return null; }
  const returnTo = document.activeElement;
  const search = h('input', { type: 'search', class: 'ch-emoji-search', placeholder: t('chat.emoji.search'), 'aria-label': t('chat.emoji.search'), spellcheck: 'false', autocomplete: 'off' });
  const toneB = h('button', { type: 'button', class: 'ch-emoji-tone', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
  const tones = h('div', { class: 'ch-emoji-tones', role: 'radiogroup', 'aria-label': t('chat.emoji.tone'), hidden: true });
  const tabs = h('div', { class: 'ch-emoji-tabs', role: 'tablist', 'aria-label': t('chat.emoji.groups') });
  const grid = h('div', { class: 'ch-emoji-grid', role: 'grid', 'aria-label': label });
  const foot = h('div', { class: 'ch-emoji-foot', 'aria-hidden': 'true' });
  const status = h('div', { class: 'ch-emoji-status', role: 'status' });
  const root = h('div', { class: 'ch-emoji', role: 'dialog', 'aria-label': label }, h('div', { class: 'ch-emoji-top' }, h('span', { class: 'ch-emoji-field' }, svg('search'), search), toneB), tones, tabs, grid, status, foot);
  let data = null, recent = null, tone = 0, cells = [], active = 0, closed = false, pendingEnter = false;
  function close({ refocus = true } = {}) {
    if (closed) return;
    closed = true;
    if (picker === api) picker = null;
    root.remove();
    document.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('resize', onResize);
    anchor?.setAttribute('aria-expanded', 'false');
    onClose?.();
    if (refocus && returnTo && document.contains(returnTo)) returnTo.focus({ preventScroll: true });
  }
  function onDown(e) { if (!root.contains(e.target) && !(anchor && anchor.contains(e.target))) close({ refocus: false }); }
  const openWidth = window.innerWidth;
  const onResize = () => (WEB && window.innerWidth === openWidth ? place() : close({ refocus: false }));
  function pick(e) {
    const char = withTone(e, tone);
    if (recent) quietly(() => recent.useEmoji(char));
    close();
    if (onPick) onPick(char, e);
  }
  const cellOf = (e) => {
    const char = withTone(e, tone);
    const b = h('button', { type: 'button', class: 'ch-emoji-cell', role: 'gridcell', tabindex: '-1', 'aria-label': e.label || char, title: e.label || char, text: char, onclick: () => pick(e), onmouseenter: () => setActive(cells.indexOf(b), { focus: false }) });
    b.__emoji = e;
    return b;
  };
  const section = (id, title, list) => h('section', { class: 'ch-emoji-sec', 'data-group': id }, h('div', { class: 'ch-emoji-head', id: `ch-emoji-${id}`, text: title }), h('div', { class: 'ch-emoji-cells', role: 'row' }, list.map((e) => cellOf(e))));
  function setActive(i, { focus = true } = {}) {
    if (!cells.length) return;
    active = Math.max(0, Math.min(cells.length - 1, i));
    cells.forEach((c, j) => (c.tabIndex = j === active ? 0 : -1));
    const c = cells[active];
    if (focus) { c.focus({ preventScroll: true }); c.scrollIntoView({ block: 'nearest' }); }
    const e = c.__emoji;
    const code = e.shortcodes && e.shortcodes[0];
    foot.replaceChildren(h('span', { class: 'ch-emoji-big', text: c.textContent }), h('span', { class: 'ch-emoji-name', text: e.label || '' }), ...(code ? [h('span', { class: 'ch-emoji-code', text: `:${code}:` })] : []));
  }
  function recentList() {
    if (!recent || !data) return [];
    return (quietly(() => recent.recentEmoji()) || []).map((c) => {
      const e = byChar(data, c);
      return e ? { ...e, char: c, skins: null } : { char: c, label: c, shortcodes: [], skins: null };
    });
  }
  function draw() {
    const q = search.value.trim();
    grid.textContent = '';
    status.textContent = '';
    if (!data) return;
    if (q) {
      const hits = data.search(q, 90) || [];
      if (hits.length) grid.append(section('results', t('chat.emoji.results'), hits)); else status.textContent = t('chat.emoji.none');
      tabs.hidden = true;
    } else {
      tabs.hidden = false;
      const rec = recentList();
      if (rec.length) grid.append(section('recent', t('chat.emoji.recent'), rec));
      for (const g of data.groups || []) grid.append(section(g.id, g.label, g.emoji || []));
      markTab();
    }
    cells = [...grid.querySelectorAll('.ch-emoji-cell')];
    active = 0;
    if (cells.length) setActive(0, { focus: false }); else foot.textContent = '';
  }
  function drawTabs() { // Tabs carry line icons so they don't look like emoji to pick (issue 377).
    const list = [...(recentList().length ? [{ id: 'recent', label: t('chat.emoji.recent'), icon: 'clock' }] : []), ...(data.groups || []).map((g) => ({ id: g.id, label: g.label, icon: emojiGroupIcons[g.id] || 'smile' }))];
    tabs.replaceChildren(...list.map((g) => h('button', { type: 'button', class: 'ch-emoji-tab', role: 'tab', 'aria-selected': 'false', 'aria-label': g.label, title: g.label, 'data-group': g.id, onclick: () => {
      const sec = grid.querySelector(`[data-group="${CSS.escape(g.id)}"]`);
      if (!sec) return;
      jumpTo(sec, g.id);
      const first = sec.querySelector('.ch-emoji-cell');
      if (first) setActive(cells.indexOf(first), { focus: false });
    } }, svg(g.icon))));
    markTab();
  }
  function markTab(id = null) {
    if (!id) {
      const secs = [...grid.querySelectorAll('.ch-emoji-sec')];
      const end = grid.scrollTop > 0 && grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 1;
      const top = secs.filter((s) => s.offsetTop <= grid.scrollTop + 1);
      id = ((end ? secs.at(-1) : top.at(-1)) || secs[0])?.dataset.group || null;
    }
    for (const b of tabs.children) b.setAttribute('aria-selected', String(b.dataset.group === id));
  }
  let jump = null;
  function jumpTo(sec, id) {
    const mine = { id, until: Date.now() + 3000 };
    jump = mine;
    markTab(id);
    grid.scrollTo({ top: sec.offsetTop, behavior: reduced() ? 'auto' : 'smooth' });
    let last = -1, still = 0;
    const step = () => {
      if (jump !== mine || closed) return;
      const target = Math.min(sec.offsetTop, grid.scrollHeight - grid.clientHeight);
      if (!sec.isConnected || Date.now() > mine.until || Math.abs(grid.scrollTop - target) <= 1) {
        jump = null;
        return markTab(sec.isConnected && Math.abs(grid.scrollTop - target) <= 1 ? id : null);
      }
      still = grid.scrollTop === last ? still + 1 : 0;
      last = grid.scrollTop;
      if (still >= 6) grid.scrollTo({ top: target, behavior: 'auto' });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  const handBack = () => {
    if (!jump) return;
    jump = null;
    grid.scrollTo({ top: grid.scrollTop, behavior: 'instant' });
    markTab();
  };
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) grid.addEventListener(type, handBack, { passive: true });
  grid.addEventListener('scroll', () => !tabs.hidden && !jump && markTab(), { passive: true });
  const hideTones = () => { tones.hidden = true; toneB.setAttribute('aria-expanded', 'false'); };
  function drawTone() {
    toneB.textContent = TONES[tone] || TONES[0];
    toneB.setAttribute('aria-label', t('chat.emoji.toneButton'));
    toneB.title = t('chat.emoji.toneButton');
    tones.replaceChildren(...TONES.map((char, n) => h('button', { type: 'button', class: 'ch-emoji-tone-opt', role: 'radio', 'aria-checked': String(n === tone), 'aria-label': t(`chat.emoji.tone${n}`), title: t(`chat.emoji.tone${n}`), text: char, onclick: () => {
      tone = n;
      quietly(() => recent && recent.setSkinTone(n));
      hideTones();
      drawTone();
      draw();
      toneB.focus();
    } })));
  }
  toneB.addEventListener('click', () => {
    tones.hidden = !tones.hidden;
    toneB.setAttribute('aria-expanded', String(!tones.hidden));
    if (!tones.hidden) tones.querySelector('[aria-checked="true"]')?.focus();
  });
  search.addEventListener('input', () => draw());
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey && search.value)) {
      if (!cells.length) return;
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!data) pendingEnter = true; else if (cells.length) pick(cells[0].__emoji);
    }
  });
  const columns = (cell) => {
    const tracks = cell && cell.parentElement ? getComputedStyle(cell.parentElement).gridTemplateColumns : '';
    return /^[\d.]+px( [\d.]+px)*$/.test(tracks) ? tracks.split(' ').length : COLUMNS;
  };
  grid.addEventListener('keydown', (e) => {
    const i = cells.indexOf(document.activeElement);
    if (i < 0) return;
    const cols = columns(cells[i]);
    const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key];
    if (move) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'ArrowUp' && i < cols) return search.focus();
      setActive(i + move);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setActive(e.key === 'Home' ? 0 : cells.length - 1);
    } else if (e.key === 'PageDown' || e.key === 'PageUp') { e.preventDefault(); setActive(i + (e.key === 'PageDown' ? 1 : -1) * cols * 5); }
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (tones.hidden) return close();
    hideTones();
    toneB.focus();
  });
  const api = { close, el: root, anchor };
  picker = api;
  document.body.append(root);
  function place() { // Never over the title bar (it drags the desktop window; a tap there goes Back on a phone): 8px under it at most.
    const r = anchor ? anchor.getBoundingClientRect() : { left: 8, right: 8, top: 8, bottom: 8 };
    const bar = document.querySelector('.titlebar');
    const top = Math.max(8, (bar ? bar.getBoundingClientRect().bottom : 0) + 8);
    const bottom = window.innerHeight - 8;
    root.style.maxHeight = `${Math.max(0, bottom - top)}px`;
    const w = root.offsetWidth;
    const hgt = root.offsetHeight;
    const below = r.bottom + 6 + hgt <= bottom;
    const left = r.left + w > window.innerWidth - 8 ? r.right - w : r.left;
    root.style.left = `${Math.max(8, Math.min(left, window.innerWidth - w - 8))}px`;
    root.style.top = `${Math.max(top, Math.min(below ? r.bottom + 6 : r.top - hgt - 6, bottom - hgt))}px`;
    root.style.transformOrigin = below ? 'top left' : 'bottom left';
  }
  place();
  anchor?.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', onDown, true);
  window.addEventListener('resize', onResize);
  search.focus({ preventScroll: true });
  status.append(h('span', { class: 'spinner', 'aria-hidden': 'true' }));
  status.setAttribute('aria-label', t('chat.emoji.loading'));
  emojiData().then((r) => {
    if (closed) return;
    ({ data, recent } = r);
    tone = Math.max(0, Math.min(5, Number(quietly(() => recent.skinTone())) || 0));
    status.removeAttribute('aria-label');
    drawTone();
    drawTabs();
    draw();
    if (pendingEnter && search.value.trim() && cells.length) pick(cells[0].__emoji);
  }, () => { if (closed) return; status.removeAttribute('aria-label'); status.textContent = t('chat.emoji.failed'); });
  drawTone();
  return api;
}
const FORMAT_ICONS = { bold: 'bold', italic: 'italic', strike: 'strike', code: 'code', link: 'link', bullets: 'ul', numbers: 'ol', quote: 'quote', codeBlock: 'codeBlock' };
export function formatBarEl(onCommand) {
  const bar = h('div', { class: 'ch-fmt', role: 'toolbar', 'aria-label': t('chat.format.label') });
  FORMATS.forEach((kind, i) => {
    if (kind === 'link' || kind === 'bullets' || kind === 'codeBlock') bar.append(h('span', { class: 'ch-fmt-sep', 'aria-hidden': 'true' }));
    const label = t(`chat.format.${kind}`);
    bar.append(h('button', { type: 'button', class: 'icon-btn sm', 'data-format': kind, 'aria-label': label, title: `${label} (${SHORTCUTS[kind]})`, 'aria-keyshortcuts': SHORTCUTS[kind].replace(/Ctrl/g, 'Control'), tabindex: i === 0 ? '0' : '-1', onmousedown: (e) => e.preventDefault(), onclick: () => onCommand(kind) }, svg(FORMAT_ICONS[kind])));
  });
  bar.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const list = [...bar.querySelectorAll('button')];
    const i = list.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length;
    list.forEach((b, j) => (b.tabIndex = j === n ? 0 : -1));
    list[n].focus();
  });
  return bar;
}
// ---------- the composer's file tray (contract 3.5, 5.2) ---------- Staged files, kept by stage so progress moves a bar instead of redrawing. handlers: { onRemove, onRetry, errorText }.
export function mountTray(handlers) {
  const el = h('div', { class: 'ch-tray', role: 'list', 'aria-label': t('chat.files.trayLabel'), hidden: true });
  const items = new Map();
  const unmeasured = (s) => WEB && s.state === 'uploading';
  const percent = (s) => (s.size > 0 ? Math.max(0, Math.min(100, Math.floor(((Number(s.loaded) || 0) / s.size) * 100))) : 0);
  function stateText(s) {
    if (s.state === 'failed') return handlers.errorText ? handlers.errorText(s.error) : t('chat.files.failed');
    if (s.state === 'measuring') return t('chat.files.preparing');
    if (unmeasured(s)) return t('chat.files.webUploading');
    if (s.state === 'uploading') return t('chat.files.uploading', { percent: percent(s) });
    return t('chat.files.ready');
  }
  function build(s) {
    const image = Boolean(s.thumb);
    const x = h('button', { type: 'button', class: 'ch-tray-x', 'aria-label': t('chat.files.remove', { name: s.name || '' }), title: t('chat.files.removeTitle'), onclick: () => handlers.onRemove && handlers.onRemove(s.stage) }, svg('close'));
    const retry = h('button', { type: 'button', class: 'link-btn ch-tray-retry', text: t('common.actions.retry'), onclick: () => handlers.onRetry && handlers.onRetry(s.stage) });
    const bar = h('span', { class: 'ch-tray-bar', 'aria-hidden': 'true' }, h('i'));
    const sub = h('span', { class: 'ch-tray-sub' });
    const props = { class: `ch-tray-item ${image ? 'is-image' : 'is-file'}`, role: 'listitem', 'data-stage': s.stage };
    const node = image
      ? h('div', props, h('span', { class: 'ch-tray-thumb' }, h('img', { alt: '', src: s.thumb, draggable: 'false' }), bar), sub, x, retry)
      : h('div', props, h('span', { class: 'ch-file-ic', 'aria-hidden': 'true' }, svg(fileIcon(s))), fileText(s.name || '', sub), bar, x, retry);
    return { node, sub, bar, retry, image, thumb: s.thumb, name: s.name };
  }
  function update(item, s) {
    const text = stateText(s);
    const size = fileSize(Number(s.size) || 0);
    const { classList } = item.node;
    item.sub.textContent = item.image ? (s.state === 'failed' ? text : '') : `${size} · ${text}`;
    classList.toggle('is-busy', s.state === 'measuring' || s.state === 'uploading');
    classList.toggle('is-failed', s.state === 'failed');
    classList.toggle('is-ready', s.state === 'ready');
    classList.toggle('is-unmeasured', unmeasured(s));
    item.node.setAttribute('aria-label', `${s.name || ''}, ${size}, ${text}`);
    item.node.title = `${s.name || ''} · ${size} · ${text}`;
    item.bar.firstChild.style.width = unmeasured(s) ? '' : `${s.state === 'uploading' ? percent(s) : s.state === 'measuring' ? 0 : 100}%`;
    item.retry.hidden = s.state !== 'failed' || (WEB && s.error === 'unreadable');
  }
  function set(list) {
    const next = new Map();
    for (const s of list || []) {
      if (!s || !s.stage) continue;
      let item = items.get(s.stage);
      if (!item || Boolean(s.thumb) !== item.image) item = build(s);
      update(item, s);
      next.set(s.stage, item);
    }
    const hadFocus = el.contains(document.activeElement);
    let cursor = el.firstChild;
    for (const item of next.values()) { if (item.node === cursor) cursor = cursor.nextSibling; else el.insertBefore(item.node, cursor); }
    for (const [key, item] of items) if (next.get(key) !== item) item.node.remove();
    items.clear();
    for (const [k, v] of next) items.set(k, v);
    el.hidden = !items.size;
    return hadFocus && !el.contains(document.activeElement);
  }
  let last = [];
  function relabel() {
    el.setAttribute('aria-label', t('chat.files.trayLabel'));
    for (const item of items.values()) {
      const x = item.node.querySelector('.ch-tray-x');
      if (x) { x.setAttribute('aria-label', t('chat.files.remove', { name: item.name || '' })); x.title = t('chat.files.removeTitle'); }
      item.retry.textContent = t('common.actions.retry');
    }
    set(last);
  }
  return { el, set: (list) => set((last = list || [])), relabel };
}
export const dragHasFiles = (e) => Boolean(e.dataTransfer) && [...(e.dataTransfer.types || [])].includes('Files');
