import { t } from './i18n.js';
import { icons } from './icons.js';
import { esc } from './ui.js';
import { mountEditorLinks, listeners, selectRange } from './editor-links.js';
import { mountEditorImages } from './editor-images.js';

export const formatButtons = () => `
  <button class="icon-btn sm" data-cmd="bold" data-i18n-title="composer.format.bold" title="${esc(t('composer.format.bold'))}">${icons.bold}</button>
  <button class="icon-btn sm" data-cmd="italic" data-i18n-title="composer.format.italic" title="${esc(t('composer.format.italic'))}">${icons.italic}</button>
  <button class="icon-btn sm" data-cmd="underline" data-i18n-title="composer.format.underline" title="${esc(t('composer.format.underline'))}">${icons.underline}</button>
  <span class="sep"></span>
  <button class="icon-btn sm" data-c="link" data-i18n-title="composer.format.link" title="${esc(t('composer.format.link'))}">${icons.link}</button>
  <button class="icon-btn sm" data-cmd="insertUnorderedList" data-i18n-title="composer.format.bullets" title="${esc(t('composer.format.bullets'))}">${icons.ul}</button>
  <button class="icon-btn sm" data-cmd="insertOrderedList" data-i18n-title="composer.format.numbered" title="${esc(t('composer.format.numbered'))}">${icons.ol}</button>`;
export function syncToolbar(root) {
  for (const cmd of ['bold', 'italic', 'underline', 'insertOrderedList', 'insertUnorderedList']) {
    const on = document.queryCommandState(cmd);
    root.querySelectorAll(`[data-cmd="${cmd}"]`).forEach((btn) => { btn.classList.toggle('on', on); btn.setAttribute('aria-pressed', String(on)); });
  }
}
export function mountRichEditor(page, editor, { onChange = () => {}, onSelection = () => {}, cssFormatting = true } = {}) {
  const { listen, cleanups, dispose } = listeners();
  listen(editor, 'focus', () => document.execCommand('styleWithCSS', false, cssFormatting)); // Chromium keeps this flag per document: styled spans for email, semantic tags for Markdown notes.
  const restoreRange = (range) => { editor.focus(); if (range) selectRange(range); };
  const editorRange = () => { const sel = window.getSelection(); return sel.rangeCount && editor.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null; };
  const links = mountEditorLinks(editor, { editorRange, restoreRange, onChange });
  const { insertLink } = links;
  const images = mountEditorImages(editor, { onChange });
  cleanups.push(() => links.dispose(), () => images.dispose());
  const updateToolbar = () => syncToolbar(page);
  listen(page, 'mousedown', (e) => { if (e.target.closest('[data-cmd], [data-c="link"]') && !editor.contains(e.target)) e.preventDefault(); });
  listen(page, 'click', (e) => {
    const b = e.target.closest('button');
    if (!b || editor.contains(b)) return;
    if (b.dataset.cmd) {
      editor.focus();
      document.execCommand(b.dataset.cmd, false, b.dataset.value || null);
      onChange();
      updateToolbar();
      onSelection();
    } else if (b.dataset.c === 'link') insertLink();
  });
  listen(editor, 'keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); insertLink(); } });
  listen(editor, 'input', onChange);
  listen(document, 'selectionchange', () => { if (editor.contains(document.activeElement)) updateToolbar(); });
  return { editorRange, restoreRange, insertLink, updateToolbar, idle: images.idle, dispose };
}
