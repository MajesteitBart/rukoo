import { t, getLocale, shortcutLabel } from './i18n.js';
import { icons } from './icons.js';

export const api = async (method, ...args) => {
  const { ok, result, error, ...details } = await window.mail.invoke(method, ...args);
  if (!ok) throw Object.assign(new Error(error), details);
  return result;
};
export const esc = (text) => String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const brandLogo = (cls) => `<img class="${cls} brand-dark" src="assets/rukoo-logo-dark.svg" alt="Rukoo Mail"><img class="${cls} brand-light" src="assets/rukoo-logo.svg" alt="Rukoo Mail">`;
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function afterDrag(done) {
  const end = (e) => {
    if (e.type === 'mousemove' && e.buttons) return;
    document.removeEventListener('dragend', end, true);
    document.removeEventListener('mousemove', end, true);
    done();
  };
  document.addEventListener('dragend', end, true);
  document.addEventListener('mousemove', end, true);
}
const isDate = (ts) => ts !== null && ts !== undefined && ts !== '' && Number.isFinite(new Date(ts).getTime());
const dateOptions = {
  time: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, monthDay: { day: 'numeric', month: 'short' }, weekday: { weekday: 'long' },
  longMonthDay: { day: 'numeric', month: 'long' }, monthYear: { month: 'long', year: 'numeric' }, fullDate: { day: 'numeric', month: 'long', year: 'numeric' },
  numeric: { day: '2-digit', month: '2-digit', year: 'numeric' }, reader: { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' },
  seconds: { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }
};
const formatters = new Map();
let formatterZone = '';
export function dateFormat(ts, style) {
  if (!isDate(ts)) return '';
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  if (zone !== formatterZone) { formatters.clear(); formatterZone = zone; }
  const locale = getLocale();
  const key = `${locale}/${style}`;
  if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat(locale, dateOptions[style]));
  return formatters.get(key).format(new Date(ts));
}
const pad = (n) => String(n).padStart(2, '0');
const startOfDay = (d) => new Date(d).setHours(0, 0, 0, 0);
const daysAgo = (ts, now) => Math.round((startOfDay(now) - startOfDay(ts)) / 86400000);
const capital = (s) => s.replace(/^./, (c) => c.toUpperCase());
export const hhmm = (ts) => dateFormat(ts, 'time');
export const numericDate = (ts) => dateFormat(ts, 'numeric');
export function listTime(ts, now = Date.now()) {
  if (!isDate(ts)) return '';
  if (startOfDay(ts) === startOfDay(now)) return hhmm(ts);
  return new Date(ts).getFullYear() === new Date(now).getFullYear() ? dateFormat(ts, 'monthDay') : numericDate(ts);
}
export function groupLabel(ts, now = Date.now()) {
  if (!isDate(ts)) return '';
  const diff = daysAgo(ts, now);
  if (diff <= 0) return t('common.dates.today');
  if (diff === 1) return t('common.dates.yesterday');
  if (diff < 7) return capital(dateFormat(ts, 'weekday'));
  if (new Date(ts).getFullYear() === new Date(now).getFullYear()) return dateFormat(ts, 'longMonthDay');
  return capital(dateFormat(ts, 'monthYear'));
}
export const longDate = (ts) => (isDate(ts) ? `${dateFormat(ts, 'fullDate')}  ${hhmm(ts)}` : '');
export function quoteDate(ts) {
  if (!isDate(ts)) return '';
  const off = -new Date(ts).getTimezoneOffset();
  return `${numericDate(ts)} ${hhmm(ts)} (GMT${off >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)})`;
}
export function fileSize(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 0 }).format(bytes / 1024)} kB`;
  return `${new Intl.NumberFormat(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(bytes / 1024 / 1024)} MB`;
}
export const person = (a) => (a ? a.name || a.address || '' : '');
export const formatAddress = (a) => (!a ? '' : a.name ? `${a.name} <${a.address}>` : a.address);
export function readerDate(ts, now = Date.now()) {
  if (!isDate(ts)) return '';
  const diff = daysAgo(ts, now);
  if (diff === 0) return `${t('common.dates.today')} ${hhmm(ts)}`;
  if (diff === 1) return `${t('common.dates.yesterday')} ${hhmm(ts)}`;
  return `${dateFormat(ts, 'reader')}, ${hhmm(ts)}`;
}
// ---------- previews ----------
// Newsletters open with "view in browser" lines and mail with a greeting; neither says what it is about.
const PREVIEW_NOISE = [
  /^(bekijk|lees|open|view|read)( (deze|de|het|this|the|onze|our))?( (e-?mail|mail|nieuwsbrief|newsletter|bericht|message))?( (in|online|op|on))?( (je|jouw|uw|de|een|your|a|the))? ?(web)?(browser|versie|version|site|website)\b[.!:]?\s*/i,
  /^(web ?versie|online versie|web version|view online|online bekijken)\b[.!:]?\s*/i,
  /^(problemen met (het )?(weergeven|bekijken|lezen)[^.?!]*[.?!]|(wordt|is) deze (e-?mail|nieuwsbrief) niet goed (weergegeven|leesbaar|zichtbaar)[^.?!]*[.?!]?|having trouble (viewing|reading)[^.?!]*[.?!]?|can'?t see (this|the) (e-?mail|images)[^.?!]*[.?!]?)\s*/i,
  /^(beste|hoi|hallo|hi|hey|hello|dear|geachte|goedemorgen|goedemiddag|goedenavond)\b[^,!\n]{0,40}[,!]\s*/i
];
export function cleanPreview(text) {
  let out = String(text || '').replace(/\s+/g, ' ').trim();
  for (let pass = 0, before = null; pass < 4 && out !== before; pass++) { before = out; for (const re of PREVIEW_NOISE) out = out.replace(re, ''); }
  return out || String(text || '').trim();
}
export function initials(a) {
  const raw = String((a && (a.name || a.address)) || '?').replace(/\(.*?\)|["'<>[\]]/g, ' ').trim();
  const words = a && !a.name && raw.includes('@') ? [raw.split('@')[0]] : raw.split(/[\s._-]+/).filter(Boolean);
  const first = [...(words[0] || '?')];
  const last = words.length > 1 ? [...words[words.length - 1]] : [];
  return (first[0] + (last[0] || first[1] || '')).toUpperCase();
}
export function hue(text) {
  let h = 7;
  for (const c of String(text || '').toLowerCase()) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
export const avatar = (a, cls = '') => `<span class="avatar ${cls}" style="--h:${hue((a && (a.address || a.name)) || '')}" aria-hidden="true">${esc(initials(a))}</span>`;
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
export function applyTheme(theme = 'system') {
  const light = theme === 'light' || (theme === 'system' && !darkQuery.matches);
  document.documentElement.classList.toggle('light', light);
  return light;
}
export const onSystemThemeChange = (fn) => darkQuery.addEventListener('change', fn);
export const isLight = () => document.documentElement.classList.contains('light');
let toastTimer = null, toastAction = null, toastWaits = false, toastWaiting = null, toastTag = null, toastGone = null, toastTick = null;
function toastWent() { const gone = toastGone; toastGone = null; try { gone?.(); } catch (_) {} }
function showWaiting() { const next = toastWaiting; toastWaiting = null; if (next) toast(next.message, next.opts); }
function hideToast({ next = true } = {}) {
  clearTimeout(toastTick);
  toastWent();
  const el = document.getElementById('toast');
  el?.classList.remove('show');
  el?.querySelectorAll('button').forEach((b) => (b.tabIndex = -1));
  toastAction = null;
  toastTag = null;
  if (next) showWaiting();
}
function hideNow() { clearTimeout(toastTimer); hideToast(); }
const toastShows = () => document.getElementById('toast')?.classList.contains('show');
export function toast(message, opts = {}) {
  if (typeof opts === 'number') opts = { ms: opts };
  const el = document.getElementById('toast');
  if (!el) return;
  if (opts.wait) { toastWaiting = toastAction && !toastWaits ? { message, opts } : null; if (toastWaiting) return; }
  if (el.classList.contains('show')) toastWent();
  toastGone = opts.onGone || null;
  toastWaits = Boolean(opts.wait);
  toastTag = opts.tag ?? null;
  const ms = opts.ms || (opts.action ? 8000 : 2600);
  el.textContent = '';
  el.appendChild(Object.assign(document.createElement('span'), { textContent: message }));
  clearTimeout(toastTick);
  let tick = null;
  if (opts.countdown) {
    const { until: end, label } = opts.countdown;
    const count = document.createElement('span');
    count.className = 'toast-count';
    count.setAttribute('aria-hidden', 'true');
    el.appendChild(count);
    tick = () => {
      const left = Math.max(0, end - Date.now());
      count.textContent = label(Math.ceil(left / 1000));
      if (left > 0) toastTick = setTimeout(tick, left % 1000 || 1000); else hideNow();
    };
  }
  toastAction = opts.action || null;
  if (toastAction) el.appendChild(Object.assign(document.createElement('button'), { textContent: toastAction.label })).addEventListener('click', () => runToastAction({ click: true }));
  el.classList.toggle('has-action', Boolean(toastAction));
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
  const until = Date.now() + ms;
  el.onmouseenter = () => clearTimeout(toastTimer);
  el.onmouseleave = () => { clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, Math.max(2500, until - Date.now())); };
  tick?.();
}
export const showingToast = (action) => Boolean(action) && toastAction === action;
export function dropToast(action) { if (showingToast(action)) hideNow(); }
export function dropTaggedToast(tag) {
  if (tag === null || tag === undefined) return;
  const matches = (x) => x !== null && x !== undefined && (typeof tag === 'function' ? Boolean(tag(String(x))) : x === tag);
  if (toastWaiting && matches(toastWaiting.opts.tag)) toastWaiting = null;
  if (matches(toastTag) && toastShows()) hideNow();
}
export function runToastAction({ click = false } = {}) {
  const action = toastAction;
  if (!action || (!click && action.shortcut === false)) return false;
  toastGone = null;
  hideToast({ next: false });
  const done = () => { if (!toastShows()) showWaiting(); };
  Promise.resolve(action.run()).then(done, done);
  return true;
}
let openMenu = null, menuReturn = null;
let menusOpened = 0;
function sameAs(el) {
  if (el.id) return `#${CSS.escape(el.id)}`;
  const data = [...el.attributes].filter((a) => a.name.startsWith('data-') && !a.name.startsWith('data-i18n'));
  if (data.length) return el.localName + data.map((a) => `[${CSS.escape(a.name)}="${CSS.escape(a.value)}"]`).join('');
  return el.classList.length ? el.localName + [...el.classList].map((c) => `.${CSS.escape(c)}`).join('') : null;
}
function returnPoint(anchor) {
  if (!anchor) return null;
  const selector = sameAs(anchor);
  const ancestors = [];
  for (let el = anchor.parentElement; el && el !== document.body; el = el.parentElement) ancestors.push(el);
  return { anchor, selector, index: selector ? [...document.querySelectorAll(selector)].indexOf(anchor) : -1, ancestors };
}
const FOCUSABLE = 'button, a[href], input, select, textarea, iframe, [tabindex]:not([tabindex="-1"])';
const takesFocus = (el) => (el.focus(), document.activeElement === el);
function returnFocus({ anchor, selector, index, ancestors }) {
  if (document.contains(anchor)) return anchor.focus();
  const copies = selector ? document.querySelectorAll(selector) : [];
  const copy = copies[index] || copies[0];
  if (copy && takesFocus(copy)) return;
  for (const el of ancestors) if (document.contains(el) && [el, ...el.querySelectorAll(FOCUSABLE)].some((x) => x.matches(FOCUSABLE) && takesFocus(x))) return;
}
export function closeMenu({ refocus = false } = {}) {
  if (!openMenu) return;
  openMenu.remove();
  openMenu = null;
  if (refocus && menuReturn) returnFocus(menuReturn);
  menuReturn = null;
}
export const menuOpen = () => Boolean(openMenu);
export const menuCount = () => menusOpened;
export function closeMenuNumber(n) { if (n && openMenu && menusOpened === n) closeMenu(); }
// Where an account or workspace menu opens: 8px right of the section rail's avatar with its foot level with the
// avatar's, above the account row at the sidebar's foot, or under a switcher at the sidebar's top.
export function sideMenuPlace(anchor) {
  if (anchor.closest('.mode-rail')) { const r = anchor.getBoundingClientRect(); return { at: { x: r.right + 8, y: r.bottom } }; }
  return { align: 'left', above: Boolean(anchor.closest('.sidebar-account')) };
}
export function showMenu(anchor, items, { above = false, at = null, align = 'right' } = {}) {
  closeMenu();
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.setAttribute('role', 'menu');
  const list = items.filter(Boolean);
  list.forEach((item, i) => {
    if (item.separator) return void (i > 0 && i < list.length - 1 && !list[i - 1].separator && menu.insertAdjacentHTML('beforeend', '<div class="menu-sep" role="separator"></div>'));
    if (item.heading) return menu.insertAdjacentHTML('beforeend', `<div class="menu-heading">${esc(item.heading)}</div>`);
    const b = document.createElement('button');
    const checks = item.checked !== undefined;
    b.setAttribute('role', checks ? 'menuitemcheckbox' : 'menuitem');
    if (checks) b.setAttribute('aria-checked', String(Boolean(item.checked)));
    b.className = `${item.danger ? 'danger' : ''} ${item.current ? 'current' : ''} ${item.sub ? 'two' : ''}`;
    if (item.current) b.setAttribute('aria-current', 'true');
    b.disabled = Boolean(item.disabled);
    const lead = checks ? (item.checked ? icons.check : '') : item.icon ? icons[item.icon] || item.icon : '';
    const label = item.sub ? `<span class="mt"><span class="ml">${esc(item.label)}</span><span class="ms">${esc(item.sub)}</span></span>` : `<span class="ml">${esc(item.label)}</span>`;
    b.innerHTML = `<span class="mi">${lead}</span>${label}${item.hint ? `<span class="mh">${esc(item.hint)}</span>` : ''}${item.shortcut ? `<kbd>${esc(shortcutLabel(item.shortcut))}</kbd>` : ''}`;
    b.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); item.action(); });
    menu.appendChild(b);
  });
  document.body.appendChild(menu);
  const { offsetWidth: mw, offsetHeight: mh } = menu;
  let left, top;
  if (at) {
    left = Math.min(at.x, window.innerWidth - mw - 8);
    top = at.y + mh > window.innerHeight - 8 ? Math.max(8, at.y - mh) : at.y;
    menu.style.transformOrigin = top < at.y ? 'bottom left' : 'top left';
  } else {
    const r = anchor.getBoundingClientRect();
    left = align === 'left' ? r.left : r.right - mw;
    top = above ? r.top - mh - 6 : r.bottom + 4;
    if (top + mh > window.innerHeight - 8) top = Math.max(48, r.top - mh - 6);
    menu.style.transformOrigin = `${above ? 'bottom' : 'top'} ${align === 'left' ? 'left' : 'right'}`;
  }
  menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - mw - 8))}px`;
  top = Math.max(8, top);
  menu.style.top = `${top}px`;
  if (top + mh > window.innerHeight - 8) { menu.style.maxHeight = `${window.innerHeight - 8 - top}px`; menu.classList.add('scrolls'); }
  openMenu = menu;
  menusOpened++;
  menuReturn = returnPoint(anchor);
  menu.addEventListener('keydown', (e) => {
    const buttons = [...menu.querySelectorAll('button:not(:disabled)')];
    const i = buttons.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      buttons[e.key === 'Home' ? 0 : buttons.length - 1]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu({ refocus: true });
    } else if (e.key === 'Tab') closeMenu({ refocus: true }); // Tab then moves on from the menu's button.
  });
  menu.querySelector('button:not(:disabled)')?.focus();
}
document.addEventListener('mousedown', (e) => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); });
window.addEventListener('blur', () => closeMenu());
window.addEventListener('resize', () => closeMenu());
export function segmented({ options, value, name, label }) { // Beautiful UI's SegmentedControl; name: the data attribute holding each value. Icons stand in where labels don't fit.
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  return `<div class="segmented" role="tablist" aria-label="${esc(label)}" style="--n:${options.length};--i:${index}">
    <span class="seg-thumb" aria-hidden="true"></span>${options.map((o) => `<button role="tab" aria-selected="${o.value === value}" data-${name}="${esc(o.value)}" title="${esc(o.title || o.label)}">${o.icon ? `<span class="seg-ic">${icons[o.icon]}</span>` : ''}<span class="seg-label">${esc(o.label)}</span></button>`).join('')}</div>`;
}
export function setSegmented(el, value) {
  if (!el) return;
  const buttons = [...el.querySelectorAll('[role="tab"]')];
  const index = buttons.findIndex((b) => Object.values(b.dataset).includes(value));
  if (index < 0) return;
  el.style.setProperty('--i', String(index));
  buttons.forEach((b, i) => b.setAttribute('aria-selected', String(i === index)));
}
export const KEEP_OPEN = Symbol('keep-open');
const TABBABLE = 'button, input, textarea, select, summary, a[href], [contenteditable]:not([contenteditable="false"]), [tabindex]';
export function dialog({ title, body = '', buttons = [{ get label() { return t('common.actions.ok'); }, value: true }], render, wide = false, beforeClose = null }) {
  return new Promise((resolve) => {
    const before = document.activeElement;
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.innerHTML = `<div class="dialog ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" ${title ? 'aria-labelledby="dialog-title"' : ''}>
      ${title ? `<h2 id="dialog-title">${esc(title)}</h2>` : ''} <div class="dialog-body">${body}</div>
      <div class="buttons">${buttons.map((b, i) => `<button data-i="${i}" class="${b.danger ? 'danger' : ''} ${b.primary ? 'primary' : ''} ${b.left ? 'left' : ''}">${esc(b.label)}</button>`).join('')}</div>
    </div>`;
    const done = (value) => {
      scrim.remove();
      document.removeEventListener('keydown', onKey, true);
      if (before && document.contains(before)) before.focus();
      resolve(value);
    };
    let asking = false;
    const tryClose = (value) => {
      if (!beforeClose) return done(value);
      if (asking) return;
      asking = true;
      Promise.resolve(beforeClose(value)).catch(() => false).then((ok) => { asking = false; if (ok && scrim.isConnected) done(value); });
    };
    const onKey = (e) => {
      if (scrim !== [...document.querySelectorAll('.scrim')].pop()) return;
      if (e.key === 'Escape') { e.stopPropagation(); tryClose(null); }
      if (e.key === 'Tab') {
        const items = [...scrim.querySelectorAll(TABBABLE)].filter((x) => !x.disabled && x.tabIndex >= 0 && x.getClientRects().length > 0 && !x.closest('[inert]'));
        if (!items.length) return;
        const [first, last] = [items[0], items[items.length - 1]];
        if (document.activeElement === (e.shiftKey ? first : last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) tryClose(null); });
    scrim.querySelectorAll('.buttons button').forEach((b) => b.addEventListener('click', () => {
      const btn = buttons[Number(b.dataset.i)];
      const value = typeof btn.value === 'function' ? btn.value(scrim) : btn.value;
      if (value !== KEEP_OPEN) tryClose(value);
    }));
    document.body.appendChild(scrim);
    if (render) render(scrim.querySelector('.dialog-body'), done);
    (scrim.querySelector('input, textarea') || scrim.querySelector('.buttons button:last-child'))?.focus();
  });
}
export function confirmDialog(title, message, okLabel = t('common.actions.ok'), danger = false) {
  return dialog({
    title,
    body: [].concat(message).map((p) => `<p>${esc(p)}</p>`).join(''),
    buttons: [{ get label() { return t('common.actions.cancel'); }, value: false }, { label: okLabel, value: true, danger, primary: !danger }]
  });
}
export function choiceDialog(title, options, current, { stacked = false } = {}) {
  const hint = (o) => (o.hint ? `<span class="rh">${esc(o.hint)}</span>` : '');
  return dialog({
    title,
    buttons: [{ get label() { return t('common.actions.cancel'); }, value: null }],
    render(body, done) {
      body.innerHTML = `<div class="choices ${stacked ? 'stacked' : ''}" role="radiogroup">${options.map((o, i) => `<button class="radio-row" role="radio" aria-checked="${o.value === current}" data-i="${i}"><span class="radio ${o.value === current ? 'on' : ''}"></span>${stacked ? `<span class="rt"><span class="rl">${esc(o.label)}</span>${hint(o)}</span>` : `<span class="rl">${esc(o.label)}</span>${hint(o)}`}</button>`).join('')}</div>`;
      body.querySelectorAll('.radio-row').forEach((b) => b.addEventListener('click', () => done(options[Number(b.dataset.i)].value)));
      setTimeout(() => (body.querySelector('.radio.on')?.parentElement || body.querySelector('.radio-row'))?.focus(), 0);
    }
  });
}
export const icon = (name) => icons[name] || '';
window.mail.on(({ type, payload }) => { // Native macOS window controls keep their screen size under zoom; Edit menu commands go to Chromium in text fields.
  if (type === 'zoom' && window.mail.platform === 'darwin' && Number.isFinite(payload) && payload > 0) {
    document.documentElement.style.setProperty('--mac-titlebar-inset', `${86 / (payload / 100)}px`);
    return;
  }
  if (type !== 'menu-edit') return;
  const action = payload?.action;
  if (!['undo', 'redo', 'selectAll'].includes(action)) return;
  const active = document.activeElement;
  if (active?.matches('input, textarea, iframe') || active?.isContentEditable) return void api('nativeEdit', action).catch((error) => toast(error.message));
  const all = action === 'selectAll';
  (active || document).dispatchEvent(new KeyboardEvent('keydown', { key: all ? 'a' : 'z', code: all ? 'KeyA' : 'KeyZ', metaKey: true, shiftKey: action === 'redo', bubbles: true, cancelable: true }));
});
