'use strict';
// Rukoo installs at the end of a quit (main.js): electron-updater's quitAndInstall starts before the windows are asked.
const { EventEmitter } = require('events');
function installKind({ platform = process.platform, packaged, env = process.env } = {}) {
  if (!packaged) return null;
  if (platform === 'win32') return env.PORTABLE_EXECUTABLE_DIR ? null : 'nsis';
  if (platform === 'linux') return env.APPIMAGE ? 'appimage' : null;
  return null;
}
function electronUpdater(kind) {
  const { NsisUpdater, AppImageUpdater } = require('electron-updater');
  const Updater = kind === 'nsis' ? NsisUpdater : AppImageUpdater;
  return new Updater({ provider: 'generic', url: 'https://github.com/' });
}
class UpdateInstaller extends EventEmitter {
  constructor({ kind, createUpdater = electronUpdater }) {
    super();
    this.kind = kind;
    this.createUpdater = createUpdater;
    this.updater = null;
    this.status = null;
    this.version = null;
    this.percent = 0;
    this.next = null;
  }
  get supported() { return Boolean(this.kind); }
  state() { return this.kind ? { status: this.status, version: this.version, percent: this.percent } : null; }
  setup() {
    if (this.updater) return this.updater;
    const u = this.createUpdater(this.kind);
    u.autoDownload = false;
    u.autoInstallOnAppQuit = false;
    u.allowPrerelease = true;
    u.allowDowngrade = false;
    // Each release has its own download folder, so the installed version's blockmap isn't beside the new one.
    u.disableDifferentialDownload = true;
    u.logger = null;
    u.on('download-progress', (p) => {
      const percent = Math.max(0, Math.min(100, Math.floor(Number(p && p.percent) || 0)));
      if (this.status !== 'downloading' || percent === this.percent) return;
      this.percent = percent;
      this.emit('changed', this.state());
    });
    u.on('error', () => {});
    this.updater = u;
    return u;
  }
  async download(found) {
    if (!this.kind || !found || !found.feed) return this.state();
    if (found.version === this.version && this.status !== 'failed') return this.state();
    if (this.status === 'downloading') { this.next = found; return this.state(); }
    const u = this.setup();
    Object.assign(this, { status: 'downloading', version: found.version, percent: 0, next: null });
    this.emit('changed', this.state());
    try {
      u.setFeedURL({ provider: 'generic', url: found.feed });
      const result = await u.checkForUpdates();
      // The description must be for the release updates.js found, not whatever else the folder holds.
      if (!result || !result.updateInfo || result.updateInfo.version !== found.version) throw new Error('mismatch');
      await u.downloadUpdate();
      this.status = 'ready';
      this.percent = 100;
    } catch (_) { this.status = 'failed'; }
    this.emit('changed', this.state());
    const next = this.next;
    this.next = null;
    if (next && next.version !== this.version) return this.download(next);
    return this.state();
  }
  install({ restart = false } = {}) {
    if (this.status !== 'ready' || !this.updater) return false;
    try { return this.updater.install(true, restart) === true; } catch (_) { return false; }
  }
}
module.exports = { UpdateInstaller, installKind };
