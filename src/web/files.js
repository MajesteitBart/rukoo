'use strict';
// main.js chatHost's file host for the page: the engine's files live in memory (engine/shims/vfs.js) under path-like names, which meet the
// page here: the chooser (picked/, unread), downloads (downloads/) and blob: URLs. Security: a blob: URL is of the page's origin, so a file
// opened as what it says it is could run script with the page's session. Only files.js VIEW_TYPES images get their own type; the rest downloads.
const vfs = require('./engine/shims/vfs');
const path = require('./engine/shims/path');
const { VIEW_TYPES } = require('../main/workspaces/files');
const PICKED = 'rukoo-web/picked';
const DOWNLOADS = 'rukoo-web/downloads';
// How long a blob: URL handed to a new tab or a download stays valid: long enough for it to load.
const HAND_OVER_MS = 60 * 1000;
const OCTET = 'application/octet-stream';
function randomName(page) {
  const bytes = new Uint8Array(9); page.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
// One name in the memory files: no folders, nothing path.normalize would take apart ('.' and '..').
const flat = (name) => String(name || '').replace(/[\\/]/g, '_').replace(/^\.\.?$/, '_') || 'file';
function createWebFiles(page, { log = console } = {}) {
  const doc = page.document; const URLs = page.URL;
  const canBlobUrl = Boolean(URLs && typeof URLs.createObjectURL === 'function');
  // A view link's token -> { url, path }. A browser loads a blob: URL without asking the page, so each link gets one of its
  // own, revoked once files.js serve() would refuse the link. Attachments with the same bytes share a Blob, never a URL.
  const views = new Map();
  function revoke(url) { try { URLs.revokeObjectURL(url); } catch (_) {} }
  function drop(token, v) { views.delete(token); revoke(v.url); }
  function revokeLater(url) { page.setTimeout(() => revoke(url), HAND_OVER_MS); }
  function download(blob, name) {
    if (!canBlobUrl || !doc || typeof doc.createElement !== 'function') throw new Error('This browser cannot download files');
    const url = URLs.createObjectURL(new page.Blob([blob], { type: OCTET }));
    const a = Object.assign(doc.createElement('a'), { href: url, download: name, rel: 'noopener', hidden: true });
    (doc.body || doc.documentElement).append(a); try { a.click(); } finally { a.remove(); revokeLater(url); }
  }
  // A copy files.js made in downloads/ downloads and goes. Bytes that left the cache take their view URLs with them, as
  // serve() would refuse those links; bytes written over (the same digest) still answer, so theirs stay.
  const stopWatching = vfs.watch(({ type, path: name, blob }) => {
    if (type === 'remove') {
      if (vfs.get(name)) return;
      for (const [token, v] of views) if (v.path === name) drop(token, v);
      return;
    }
    if (type !== 'put' || !name.startsWith(`${DOWNLOADS}/`)) return;
    try {
      download(blob, path.basename(name));
    } catch (err) {
      log.error('[web] the download did not start', err);
    } finally { vfs.remove(path.dirname(name), { recursive: true }); }
  });
  let picking = null;
  async function pickFiles() {
    if (!doc || typeof doc.createElement !== 'function') return [];
    // A click on Attach while a pick waits means that chooser closed without telling the page: it ends empty.
    if (picking) picking([]);
    const input = Object.assign(doc.createElement('input'), { type: 'file', multiple: true, hidden: true, tabIndex: -1 });
    (doc.body || doc.documentElement).append(input);
    // Focus coming back says nothing (it may come before 'change'); every browser but Chrome 112 sends 'cancel', and there the next Attach ends it.
    const files = await new Promise((resolve) => {
      const settle = (list) => {
        if (picking === settle) picking = null;
        input.remove(); resolve(list);
      };
      picking = settle;
      input.addEventListener('change', () => settle([...(input.files || [])]), { once: true });
      input.addEventListener('cancel', () => settle([]), { once: true });
      input.click(); // still inside the click that asked: a browser opens the chooser only for a user's own action
    });
    // Each file in a folder of its own, so two picked files with one name both keep it.
    return files.map((file) => {
      const at = `${PICKED}/${randomName(page)}/${flat(file.name)}`; vfs.put(at, file);
      return at;
    });
  }
  async function thumbnail(file, side) {
    const blob = vfs.get(file); if (!blob || typeof page.createImageBitmap !== 'function') return null;
    let bitmap; try { bitmap = await page.createImageBitmap(blob); } catch (_) { return null; }
    try {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height, 1));
      const width = Math.max(1, Math.round(bitmap.width * scale)); const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = Object.assign(doc.createElement('canvas'), { width, height });
      const g = canvas.getContext('2d'); if (!g) return null;
      g.imageSmoothingQuality = 'high'; g.drawImage(bitmap, 0, 0, width, height);
      return canvas.toDataURL('image/png');
    } finally { if (typeof bitmap.close === 'function') bitmap.close(); }
  }
  // A browser never opens a download, it only saves it, and warns about risky files itself.
  async function askRisky() { return 'save'; }
  async function saveDialog(name) { return `${DOWNLOADS}/${randomName(page)}/${flat(name)}`; }
  // No page may hand a file to an app, so it downloads; '' as shell.openPath answers on success. The copy goes.
  async function openPath(file) {
    const blob = vfs.get(file); if (!blob) return 'The file is gone';
    try { download(blob, path.basename(file)); return ''; } finally { vfs.remove(path.dirname(file), { recursive: true }); }
  }
  // A viewable image in a new tab. Without noopener, so a refused tab is known (null) and the caller downloads instead.
  function openTab(file, type) {
    const blob = vfs.get(file); if (!blob || !VIEW_TYPES.has(type) || !canBlobUrl || typeof page.open !== 'function') return false;
    const url = URLs.createObjectURL(new page.Blob([blob], { type }));
    let tab = null; try { tab = page.open(url, '_blank'); } catch (_) { tab = null; }
    if (!tab) { URLs.revokeObjectURL(url); return false; }
    try { tab.opener = null; } catch (_) {}
    revokeLater(url); return true;
  }
  // For <img> of the view link with this token, as serve() answers it: a view of the cached Blob, without a copy.
  function viewUrl(token, file, type) {
    const blob = vfs.get(file); if (!blob || !canBlobUrl || !token) return null;
    const known = views.get(token); if (known) return known.url;
    const url = URLs.createObjectURL(new page.Blob([blob], { type: VIEW_TYPES.has(type) ? type : OCTET }));
    views.set(token, { url, path: path.normalize(file) }); return url;
  }
  function checkViews(valid) { for (const [token, v] of views) if (!valid(token)) drop(token, v); }
  // A browser refuses to read a picked File again once it changed on disk (Chromium: NotReadableError).
  async function readable(file) {
    const blob = vfs.get(file); if (!blob) return false;
    try { await blob.slice(0, 1).arrayBuffer(); return true; } catch (_) { return false; }
  }
  function dropPicked() { vfs.remove(PICKED, { recursive: true }); }
  // keep(path): whether files.js may still stage it or a staged file reads it. Every memory lookup walks what stays.
  function prunePicked(keep) { for (const name of vfs.under(PICKED)) if (!keep(name)) vfs.remove(name); }
  function dispose() {
    stopWatching(); for (const v of views.values()) revoke(v.url);
    views.clear();
  }
  return { host: { pickFiles, thumbnail, askRisky, saveDialog, openPath }, viewUrl, checkViews, openTab, readable, dropPicked, prunePicked, dispose,
    views: () => views.size, stored: () => vfs.size() };
}
module.exports = { createWebFiles, PICKED, DOWNLOADS };
