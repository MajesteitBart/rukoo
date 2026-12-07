// Shared DOM, form and dialog helpers for renderer modules, on top of ui.js. Plain ES module without Node imports.
import { t } from './i18n.js';
import { icons } from './icons.js';
import { esc } from './ui.js';

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class' || k === 'className') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = String(v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false).map((c) => (c instanceof Node ? c : String(c))));
  return el;
}
export const pad = (n) => String(n).padStart(2, '0');
export const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const copyText = (text) => navigator.clipboard.writeText(String(text ?? '')).then(() => true, () => false);
export const cancelButton = () => ({ get label() { return t('common.actions.cancel'); }, value: null });
export const closeButton = () => ({ get label() { return t('common.actions.close'); }, value: null });
export function showError(root, field, text) {
  for (const el of root.querySelectorAll('[data-error]')) {
    const mine = el.dataset.error === (field || '');
    el.hidden = !(mine && text);
    if (mine) el.textContent = text || '';
  }
  if (field && text) root.querySelector(`[name="${field}"]`)?.focus();
}
export const clearErrors = (root) => showError(root, null, '');
export function setBusy(scrim, busy) {
  if (!scrim) return;
  for (const b of scrim.querySelectorAll('.buttons button, .dialog-body [data-busy-off]')) b.disabled = busy;
  scrim.querySelector('.buttons button:last-child')?.toggleAttribute('aria-busy', busy);
}
export function enterSubmits(body, submit) {
  body.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.target.matches('input[type="text"], input:not([type])')) { e.preventDefault(); submit(body.closest('.scrim')); }
  });
}
export function settingsRow({ title, desc, value, preview, action, toggle, sep, cls = '', lead = '', disabled = false, chevron, cue, trail }, immediate = null) {
  const arrow = chevron ?? (Boolean(action) && toggle === undefined && !cls.includes('danger') && !disabled && !(immediate && immediate.test(action)));
  return `<button class="row ${cls}" ${action ? `data-a="${action}"` : ''}${toggle !== undefined ? ` role="switch" aria-checked="${Boolean(toggle)}"` : ''}${disabled ? ' disabled' : ''}> ${lead}<div class="text"><div class="title ${cls.includes('danger') ? 'danger' : ''}">${title}</div> ${desc ? `<div class="desc">${desc}</div>` : ''}${preview || ''}</div>${value ? `<span class="value">${value}</span>` : ''}${cue ? `<span class="row-cue" aria-hidden="true">${cue}</span>` : ''}${arrow || trail ? `<span class="row-chevron" aria-hidden="true">${icons[trail || 'chevronRight']}</span>` : ''}${toggle !== undefined ? `${sep ? '<span class="switch-sep"></span>' : ''}<span class="switch ${toggle ? 'on' : ''}" aria-hidden="true"></span>` : ''} </button>`;
}
export const sectionCard = (title, rows) => `${title ? `<div class="settings-group-title">${esc(title)}</div>` : ''}<div class="card">${[].concat(rows).join('')}</div>`;
export const radioRows = (name, options, current) =>
  options.map((o) => `<button type="button" class="radio-row" role="radio" data-${name}="${esc(o.value)}" aria-checked="${o.value === current}"><span class="radio ${o.value === current ? 'on' : ''}"></span><span class="rl">${esc(o.label)}</span>${o.hint ? `<span class="rh">${esc(o.hint)}</span>` : ''}</button>`).join('');
export function wireRadios(root, name, onPick) {
  const key = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const all = () => root.querySelectorAll(`[data-${name}]`);
  all().forEach((b) => b.addEventListener('click', () => {
    all().forEach((x) => { x.setAttribute('aria-checked', String(x === b)); x.querySelector('.radio')?.classList.toggle('on', x === b); });
    onPick(b.dataset[key], b);
  }));
}
