'use strict';
const { EventEmitter } = require('events');
const { Tray, Menu, nativeImage } = require('electron');
const { t } = require('../i18n');
const DOT = { red: 0xd6, green: 0x33, blue: 0x6c };
// Paints the dot into a square bitmap in nativeImage's Windows format (BGRA, premultiplied alpha), ringed by clear pixels.
function withDot(bitmap, size) {
  const out = Buffer.from(bitmap);
  const radius = size * 0.22;
  const ring = Math.max(1, size / 16);
  const centre = size - radius;
  const coverage = (edge, d) => Math.min(1, Math.max(0, edge + 0.5 - d));
  const colour = [DOT.blue, DOT.green, DOT.red, 255];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - centre, y + 0.5 - centre);
      const clear = coverage(radius + ring, d);
      if (!clear) continue;
      const fill = coverage(radius, d);
      const i = (y * size + x) * 4;
      for (let k = 0; k < 4; k++) out[i + k] = Math.round(colour[k] * fill + out[i + k] * (1 - clear) * (1 - fill));
    }
  }
  return out;
}
function tooltip(unread) { return unread > 0 ? t('native.tray.tooltip', { count: unread }) : 'Rukoo Mail'; }
// Windows draws tray icons at 16 px at 100% scaling; the macOS menu bar wants 18 pt with a 2x copy for Retina.
function traySizes(platform, scaleFactor) {
  if (platform === 'darwin') return [{ scaleFactor: 1, size: 18 }, { scaleFactor: 2, size: 36 }];
  return [{ scaleFactor: 1, size: Math.round(16 * scaleFactor) }];
}
function trayImages(icon, platform, scaleFactor) {
  const sizes = traySizes(platform, scaleFactor);
  const source = nativeImage.createFromPath(icon);
  // Windows and Linux keep the resized image itself, which Linux's tray resizes again on HiDPI screens.
  if (platform !== 'darwin') {
    const [{ size }] = sizes;
    const plain = source.resize({ width: size, height: size, quality: 'best' });
    return { plain, dot: nativeImage.createFromBitmap(withDot(plain.toBitmap(), size), { width: size, height: size }) };
  }
  const plain = nativeImage.createEmpty();
  const dot = nativeImage.createEmpty();
  for (const { scaleFactor: scale, size } of sizes) {
    const bitmap = source.resize({ width: size, height: size, quality: 'best' }).toBitmap();
    plain.addRepresentation({ scaleFactor: scale, width: size, height: size, buffer: bitmap });
    dot.addRepresentation({ scaleFactor: scale, width: size, height: size, buffer: withDot(bitmap, size) });
  }
  return { plain, dot };
}
// Test mode (SEM_HIDDEN) puts no icon in the notification area; tests click this one through global.__semTray.
class TestTray extends EventEmitter {
  setImage(image) { this.image = image; }
  setToolTip(text) { this.tooltip = text; }
  setContextMenu(menu) { this.menu = menu; }
  destroy() { this.destroyed = true; }
}
class TrayIcon {
  constructor({ icon, platform, scaleFactor, actions, test = false }) {
    this.images = trayImages(icon, platform, scaleFactor);
    const { plain } = this.images;
    this.actions = actions;
    this.unread = 0;
    this.dot = false;
    this.tray = test ? new TestTray() : new Tray(plain);
    if (test) this.tray.setImage(plain);
    this.tray.on('click', () => actions.open());
    this.relabel();
  }
  relabel() {
    const a = this.actions;
    const mail = !a.mail || a.mail();
    this.menu = Menu.buildFromTemplate([
      { id: 'open', label: t('native.tray.open'), click: () => a.open() },
      ...(mail ? [{ id: 'compose', label: t('native.tray.compose'), click: () => a.compose() }] : []),
      { id: 'sync', label: t('native.tray.sync'), click: () => a.sync() },
      { type: 'separator' },
      { id: 'quit', label: t('native.tray.quit'), click: () => a.quit() }
    ]);
    this.tray.setContextMenu(this.menu);
    this.tray.setToolTip(tooltip(this.unread));
  }
  update({ unread, dot }) {
    if (unread !== this.unread) this.tray.setToolTip(tooltip(unread));
    if (dot !== this.dot) this.tray.setImage(dot ? this.images.dot : this.images.plain);
    this.unread = unread;
    this.dot = dot;
  }
  destroy() { this.tray.destroy(); }
}
module.exports = { TrayIcon, withDot, tooltip, traySizes, trayImages };
