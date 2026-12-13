// Images in the editor (rich-editor.js): a click selects one, framed with corner handles to drag it to a size and a bar with
// Small, Best fit, Original size and Remove. The width is set as an attribute for Outlook and a style for the others. The frame
// and bar sit beside the editor, never in its text; every change is an editing command, so Ctrl+Z undoes it.
import { t } from './i18n.js';
import { esc } from './ui.js';
import { h } from './dom.js';
import { placePopover, listeners, selectRange, arrowKeys } from './editor-links.js';

export const IMAGE_SMALL = 200;
export const IMAGE_FIT = 560;
const MIN = 24;
export function soleImage(range) {
  if (!range || range.collapsed || range.startContainer !== range.endContainer) return null;
  const at = range.startContainer;
  if (at.nodeType !== Node.ELEMENT_NODE || range.endOffset !== range.startOffset + 1) return null;
  const node = at.childNodes[range.startOffset];
  return node && node.nodeName === 'IMG' ? node : null;
}
export function mountEditorImages(editor, { onChange }) {
  const { listen, cleanups, dispose } = listeners();
  const frame = h('div', { class: 'img-frame', hidden: true, 'aria-hidden': 'true', html: ['nw', 'ne', 'sw', 'se'].map((c) => `<span class="img-handle" data-corner="${c}"></span>`).join('') });
  const button = (a, key) => `<button type="button" data-a="${a}" data-i18n="${key}">${esc(t(key))}</button>`;
  const bar = h('div', { class: 'img-bubble', popover: 'manual', role: 'toolbar', 'data-i18n-aria-label': 'composer.image.options', 'aria-label': t('composer.image.options'), html: `
    ${button('small', 'composer.image.small')}
    ${button('fit', 'composer.image.bestFit')}
    ${button('original', 'composer.image.original')}
    <span class="sep"></span>
    ${button('remove', 'composer.image.remove')}` });
  editor.after(frame, bar);
  cleanups.push(() => frame.remove(), () => bar.remove());
  const editable = (node) => (node && node.nodeName === 'IMG' && editor.contains(node) && node.isContentEditable ? node : null);
  const selectNode = (node) => { const range = document.createRange(); range.selectNode(node); selectRange(range); };
  const selectedImage = () => { const sel = window.getSelection(); return sel.rangeCount ? editable(soleImage(sel.getRangeAt(0))) : null; };
  const focusHere = () => document.activeElement === editor || editor.contains(document.activeElement) || bar.contains(document.activeElement);
  const images = () => [...editor.querySelectorAll('img')];
  const hideBar = () => bar.matches(':popover-open') && bar.hidePopover();
  let shown = null;
  let drag = null;
  let dragged = Promise.resolve();
  let dragEnded = () => {};
  const hide = () => { shown = null; frame.hidden = true; hideBar(); };
  const visibleRect = (img) => {
    let { left, top, right, bottom } = img.getBoundingClientRect();
    for (let el = img.parentElement; el; el = el.parentElement) {
      if (!/auto|scroll|hidden|clip/.test(getComputedStyle(el).overflowY)) continue;
      const c = el.getBoundingClientRect();
      left = Math.max(left, c.left);
      top = Math.max(top, c.top);
      right = Math.min(right, c.right);
      bottom = Math.min(bottom, c.bottom);
    }
    top = Math.max(top, 0);
    bottom = Math.min(bottom, window.innerHeight);
    return right > left && bottom > top ? { left, top, right, bottom } : null;
  };
  const placeBar = (at) => {
    bar.style.left = '0px';
    bar.removeAttribute('data-wrapped');
    const buttons = bar.querySelectorAll('button');
    bar.toggleAttribute('data-wrapped', buttons[buttons.length - 1].offsetTop > buttons[0].offsetTop);
    placePopover(bar, at);
  };
  const preset = (img, name) => {
    const natural = img.naturalWidth || Infinity;
    if (name === 'small') return Math.min(IMAGE_SMALL, natural);
    if (name === 'fit') return Math.min(IMAGE_FIT, natural);
    return null;
  };
  const sizeOf = (img) => {
    const width = Number(img.getAttribute('width')) || parseFloat(img.style.width) || 0;
    if (!width) return 'original';
    if (width === preset(img, 'small')) return 'small';
    if (width === preset(img, 'fit')) return 'fit';
    return width === (img.naturalWidth || Infinity) ? 'original' : '';
  };
  const place = () => {
    const img = shown;
    if (!img) return;
    frame.hidden = false;
    const r = img.getBoundingClientRect();
    const parent = frame.offsetParent || document.body;
    const p = parent.getBoundingClientRect();
    Object.assign(frame.style, { left: `${r.left - p.left - parent.clientLeft + parent.scrollLeft}px`, top: `${r.top - p.top - parent.clientTop + parent.scrollTop}px`, width: `${r.width}px`, height: `${r.height}px` });
    const seen = drag ? null : visibleRect(img);
    if (!seen) return hideBar();
    const size = sizeOf(img);
    for (const b of bar.querySelectorAll('[data-a]')) if (b.dataset.a !== 'remove') b.setAttribute('aria-pressed', String(b.dataset.a === size));
    if (!bar.matches(':popover-open')) bar.showPopover();
    placeBar(seen);
  };
  const sync = () => {
    if (drag) return;
    const img = focusHere() ? selectedImage() : null;
    if (!img) return hide();
    shown = img;
    place();
  };
  function resize(img, width) {
    const index = images().indexOf(img);
    const next = img.cloneNode();
    next.removeAttribute('height');
    next.style.height = 'auto';
    next.style.maxWidth = '100%';
    if (width) { next.setAttribute('width', String(width)); next.style.width = `${width}px`; } else { next.removeAttribute('width'); next.style.width = ''; }
    const link = img.parentElement.closest('a');
    const linked = link && editor.contains(link) && link.textContent.trim() === '' && link.querySelectorAll('img').length === 1;
    let html = next.outerHTML;
    if (linked) { const wrap = link.cloneNode(true); wrap.querySelector('img').replaceWith(next); html = wrap.outerHTML; }
    editor.focus();
    selectNode(linked ? link : img);
    document.execCommand('insertHTML', false, html);
    const now = images()[index];
    if (now) selectNode(now);
    onChange();
    sync();
  }
  function remove(img) {
    editor.focus();
    selectNode(img);
    document.execCommand('delete');
    onChange();
    sync();
  }
  listen(editor, 'click', (e) => { const img = editable(e.target); if (img) selectNode(img); });
  listen(document, 'selectionchange', sync);
  listen(editor, 'input', sync);
  listen(editor, 'focus', sync);
  listen(editor, 'focusout', (e) => !bar.contains(e.relatedTarget) && hide());
  listen(bar, 'focusout', (e) => e.relatedTarget !== editor && !bar.contains(e.relatedTarget) && hide());
  listen(editor, 'load', place, true);
  listen(document, 'scroll', place, true);
  const watch = new ResizeObserver(place);
  watch.observe(editor);
  cleanups.push(() => watch.disconnect());
  listen(bar, 'mousedown', (e) => e.preventDefault());
  listen(bar, 'click', (e) => {
    const b = e.target.closest('button');
    const img = shown;
    if (!b || !img) return;
    if (!img.isConnected) return hide();
    if (b.dataset.a === 'remove') remove(img); else resize(img, preset(img, b.dataset.a));
  });
  listen(bar, 'keydown', (e) => {
    if (e.key !== 'Escape') return arrowKeys(bar, e);
    e.preventDefault();
    e.stopPropagation();
    editor.focus();
    window.getSelection().collapseToEnd();
  });
  listen(editor, 'keydown', (e) => {
    if (e.key !== 'Escape' || !shown || drag) return;
    e.preventDefault();
    e.stopPropagation();
    window.getSelection().collapseToEnd();
  });
  const endDrag = (apply) => {
    if (!drag) return;
    const { img, style, width, handle, id, from } = drag;
    drag = null;
    frame.classList.remove('dragging');
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    if (style === null) img.removeAttribute('style'); else img.setAttribute('style', style);
    if (apply && width !== from && img.isConnected) resize(img, width); else sync();
    dragEnded();
  };
  listen(frame, 'pointerdown', (e) => {
    const handle = e.target.closest('.img-handle');
    const img = shown;
    if (drag || !handle || !img || e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const from = Math.round(img.getBoundingClientRect().width);
    dragged = new Promise((resolve) => (dragEnded = resolve));
    drag = { img, handle, id: e.pointerId, x: e.clientX, from, width: from, style: img.getAttribute('style'), sign: handle.dataset.corner.endsWith('e') ? 1 : -1 };
    frame.classList.add('dragging');
    hideBar();
  });
  listen(frame, 'pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const width = Math.round(Math.max(MIN, Math.min(drag.from + drag.sign * (e.clientX - drag.x), editor.clientWidth)));
    drag.width = width;
    drag.img.style.width = `${width}px`;
    drag.img.style.height = 'auto';
    place();
  });
  listen(frame, 'pointerup', (e) => drag && e.pointerId === drag.id && endDrag(true));
  listen(frame, 'pointercancel', () => endDrag(false));
  listen(document, 'keydown', (e) => {
    if (!drag || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    endDrag(false);
  }, true);
  return { idle: () => dragged, dispose: () => { endDrag(false); dispose(); } };
}
