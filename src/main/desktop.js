'use strict';

const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const mailto = require('./mailto');

// The native window buttons on Windows and Linux (titleBarOverlay), in screen pixels. The title bar is 40 CSS px, so
// it grows and shrinks with the zoom, and the buttons follow it. A compose window's bar has a 1px border at the
// bottom, which the overlay would paint over: there the buttons stop above it.
// While dialogs are open (scrims: how many lie over the bar), the buttons take the colors they have under that many
// dialog scrims, each rgba(10, 12, 18, 0.45) in styles.css, so they dim with the rest of the bar.
const TITLE_BAR = 40;
const SCRIM = { rgb: [10, 12, 18], alpha: 0.45 };
function underScrims(hex, scrims) {
  const alpha = 1 - (1 - SCRIM.alpha) ** scrims;
  const mix = SCRIM.rgb.map((c, i) => {
    const own = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
    return Math.round(own * (1 - alpha) + c * alpha).toString(16).padStart(2, '0');
  });
  return `#${mix.join('')}`;
}
function titleBar(dark, zoom = 100, { compose = false, scrims = 0 } = {}) {
  const height = compose ? Math.floor(((TITLE_BAR - 1) * zoom) / 100) : Math.round((TITLE_BAR * zoom) / 100);
  const bar = dark ? { color: '#141519', symbolColor: '#e6e8ee', height } : { color: '#f4f5f7', symbolColor: '#1a1c22', height };
  return scrims > 0 ? { ...bar, color: underScrims(bar.color, scrims), symbolColor: underScrims(bar.symbolColor, scrims) } : bar;
}

function windowChrome(platform, bar) {
  return platform === 'darwin'
    ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 13 } }
    : { titleBarStyle: 'hidden', titleBarOverlay: bar };
}

// macOS delivers open-url before ready as well as while the app is running.
// Keep every early link until the services and the main window are ready.
class MailtoQueue {
  constructor(open) { this.open = open; this.pending = []; this.started = false; }
  accept(url) {
    if (!mailto.isMailto(url)) return false;
    if (this.started) this.open(url);
    else this.pending.push(url);
    return true;
  }
  start() {
    this.started = true;
    for (const url of this.pending.splice(0)) this.open(url);
  }
}

// An .ics file that Rukoo is started with ("Open with" on Windows, a second instance): the first argument after the
// program that names an existing .ics file. Switches and the "." of a run from a checkout are skipped; a relative path
// is the starting instance's, from its working directory. Linux desktops may pass a file:// URL instead.
function icsFromArgs(args, cwd = process.cwd(), isFile = fileExists) {
  for (const arg of (args || []).slice(1)) {
    let s = String(arg || '');
    if (/^file:\/\//i.test(s)) {
      try {
        s = fileURLToPath(s);
      } catch (_) {
        continue;
      }
    }
    if (s.startsWith('-') || !/\.ics$/i.test(s)) continue;
    const file = path.resolve(cwd || process.cwd(), s);
    if (isFile(file)) return file;
  }
  return null;
}

function fileExists(file) {
  try {
    return fs.statSync(file).isFile();
  } catch (_) {
    return false;
  }
}

// The same wait for .ics files, which macOS sends with open-file, also before ready.
class FileQueue {
  constructor(open) { this.open = open; this.pending = []; this.started = false; }
  accept(file) {
    if (!file) return false;
    if (this.started) this.open(file);
    else this.pending.push(file);
    return true;
  }
  start() {
    this.started = true;
    for (const file of this.pending.splice(0)) this.open(file);
  }
}

// Launch Services records the mailto: handler by bundle ID and opens links with a copy of the app it knows about.
// A copy run from the mounted DMG or from Downloads may be gone later, ejected or deleted, which leaves email links
// with nowhere to go. So only a copy in /Applications or ~/Applications may register, as Settings already says.
function inApplications(app) {
  try { return app.isInApplicationsFolder() === true; } catch { return false; }
}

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

// Settings > General's test notification: shows one and says what came of it. 'unavailable' where the system offers
// Rukoo no notifications, 'failed' with the system's reason (only Windows gives one), else 'sent' once the system shows
// it, or after wait ms without an answer. Sent means the system took it: a Mac that doesn't allow Rukoo's notifications,
// or an unsigned build, can still drop it without a word. keep holds the notification until it closes, so Windows
// doesn't drop its click handler with it.
function testNotice(Notification, options, { keep = new Set(), onClick = () => {}, wait = 5000 } = {}) {
  if (!Notification.isSupported()) return Promise.resolve({ result: 'unavailable' });
  return new Promise((resolve) => {
    const n = new Notification(options);
    keep.add(n);
    const drop = () => keep.delete(n);
    let timer = null;
    const answer = (value) => {
      clearTimeout(timer);
      resolve(value);
    };
    const failed = (error) => {
      drop();
      answer({ result: 'failed', error: String(error || '').slice(0, 300) });
    };
    n.on('show', () => answer({ result: 'sent' }));
    n.on('failed', (_event, error) => failed(error));
    n.on('close', drop);
    n.on('click', () => {
      drop();
      onClick();
    });
    timer = setTimeout(() => answer({ result: 'sent' }), wait);
    if (timer.unref) timer.unref();
    try {
      n.show();
    } catch (err) {
      failed(err && err.message);
    }
  });
}

module.exports = { titleBar, windowChrome, MailtoQueue, FileQueue, icsFromArgs, MacMailClient, macMenu, testNotice };
