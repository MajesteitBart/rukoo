'use strict';
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const mailto = require('./mailto');
const TITLE_BAR = 40;
const SCRIM = { rgb: [10, 12, 18], alpha: 0.45 };
function underScrims(hex, scrims) {
  const alpha = 1 - (1 - SCRIM.alpha) ** scrims;
  const mix = SCRIM.rgb.map((c, i) => Math.round(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) * (1 - alpha) + c * alpha).toString(16).padStart(2, '0'));
  return `#${mix.join('')}`;
}
function titleBar(dark, zoom = 100, { compose = false, scrims = 0 } = {}) {
  const height = compose ? Math.floor(((TITLE_BAR - 1) * zoom) / 100) : Math.round((TITLE_BAR * zoom) / 100);
  const bar = dark ? { color: '#0f1013', symbolColor: '#e6e8ee', height } : { color: '#eef0f3', symbolColor: '#1a1c22', height };
  return scrims > 0 ? { ...bar, color: underScrims(bar.color, scrims), symbolColor: underScrims(bar.symbolColor, scrims) } : bar;
}
function windowChrome(platform, bar) {
  return platform === 'darwin' ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 13 } } : { titleBarStyle: 'hidden', titleBarOverlay: bar };
}
// macOS delivers open-url and open-file before ready as well as while running: early ones wait until start().
class MailtoQueue {
  constructor(open) { this.open = open; this.pending = []; this.started = false; }
  accept(url) { if (!mailto.isMailto(url)) return false; if (this.started) this.open(url); else this.pending.push(url); return true; }
  start() { this.started = true; for (const url of this.pending.splice(0)) this.open(url); }
}
function icsFromArgs(args, cwd = process.cwd(), isFile = fileExists) {
  for (const arg of (args || []).slice(1)) {
    let s = String(arg || '');
    if (/^file:\/\//i.test(s)) { try { s = fileURLToPath(s); } catch (_) { continue; } }
    if (s.startsWith('-') || !/\.ics$/i.test(s)) continue;
    const file = path.resolve(cwd || process.cwd(), s);
    if (isFile(file)) return file;
  }
  return null;
}
function fileExists(file) { try { return fs.statSync(file).isFile(); } catch (_) { return false; } }
class FileQueue {
  constructor(open) { this.open = open; this.pending = []; this.started = false; }
  accept(file) { if (!file) return false; if (this.started) this.open(file); else this.pending.push(file); return true; }
  start() { this.started = true; for (const file of this.pending.splice(0)) this.open(file); }
}
// Launch Services opens mailto: links with a copy it knows by bundle ID, so a copy from the DMG or Downloads may not register.
function inApplications(app) { try { return app.isInApplicationsFolder() === true; } catch { return false; } }
class MacMailClient {
  constructor(app, isolated = false) { this.app = app; this.available = app.isPackaged && !isolated && inApplications(app); }
  status() {
    let name = null;
    try { name = this.app.getApplicationNameForProtocol('mailto:') || null; } catch { /* No registered handler. */ }
    return { available: this.available, app: name, rukoo: this.app.isDefaultProtocolClient('mailto'), platform: 'darwin' };
  }
  register() { return this.available && this.app.setAsDefaultProtocolClient('mailto'); }
}
function macMenu(t, edit, zoom) {
  return [
    { role: 'appMenu' },
    { label: t('native.menu.edit'), submenu: [
      { label: t('native.menu.undo'), accelerator: 'Command+Z', click: () => edit('undo') },
      { label: t('native.menu.redo'), accelerator: 'Command+Shift+Z', click: () => edit('redo') },
      { type: 'separator' },
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' },
      { type: 'separator' },
      { label: t('native.menu.selectAll'), accelerator: 'Command+A', click: () => edit('selectAll') }
    ] },
    { label: t('native.menu.view'), submenu: [
      { label: t('native.menu.zoomIn'), accelerator: 'Command+=', click: () => zoom('in') },
      { label: t('native.menu.zoomIn'), accelerator: 'Command+Plus', visible: false, acceleratorWorksWhenHidden: true, click: () => zoom('in') },
      { label: t('native.menu.zoomOut'), accelerator: 'Command+-', click: () => zoom('out') },
      { label: t('native.menu.actualSize'), accelerator: 'Command+0', click: () => zoom('reset') }
    ] },
    { role: 'windowMenu', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }, { type: 'separator' }, { role: 'front' }] }
  ];
}
// keep holds the notification until it closes, so Windows keeps its click handler.
function testNotice(Notification, options, { keep = new Set(), onClick = () => {}, wait = 5000 } = {}) {
  if (!Notification.isSupported()) return Promise.resolve({ result: 'unavailable' });
  return new Promise((resolve) => {
    const n = new Notification(options);
    keep.add(n);
    const drop = () => keep.delete(n);
    let timer = null;
    const answer = (value) => { clearTimeout(timer); resolve(value); };
    const failed = (error) => { drop(); answer({ result: 'failed', error: String(error || '').slice(0, 300) }); };
    n.on('show', () => answer({ result: 'sent' }));
    n.on('failed', (_event, error) => failed(error));
    n.on('close', drop);
    n.on('click', () => { drop(); onClick(); });
    timer = setTimeout(() => answer({ result: 'sent' }), wait);
    if (timer.unref) timer.unref();
    try { n.show(); } catch (err) { failed(err && err.message); }
  });
}
module.exports = { titleBar, windowChrome, MailtoQueue, FileQueue, icsFromArgs, MacMailClient, macMenu, testNotice };
