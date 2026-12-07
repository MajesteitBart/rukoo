'use strict';
const fs = require('fs');
const path = require('path');
const HIDDEN_FLAG = '--start-hidden';
// electron-builder's NSIS installer puts its uninstaller beside the program; an unpacked build has none.
const UNINSTALLER = 'Uninstall Rukoo Mail.exe';
// The name Electron gives the Run value: the installed app's AppUserModelID (main.js APP_ID).
const APP_ID = 'nl.bvdm.rukoo-mail';
function loginTarget({ platform = process.platform, packaged, env = process.env, execPath = process.execPath, exists = fs.existsSync, inApplications = () => false } = {}) {
  if (!packaged || env.SEM_DATA_DIR || env.SEM_HIDDEN) return null;
  if (platform === 'win32') {
    if (env.PORTABLE_EXECUTABLE_DIR || env.PORTABLE_EXECUTABLE_FILE) return null;
    return exists(path.join(path.dirname(execPath), UNINSTALLER)) ? { exe: execPath } : null;
  }
  if (platform === 'darwin') {
    let installed = false;
    try { installed = inApplications() === true; } catch (_) { installed = false; }
    return installed ? { exe: execPath } : null;
  }
  return null;
}
function hiddenFlag(argv) {
  for (const arg of Array.isArray(argv) ? argv.slice(1) : []) { if (arg === '--') return false; if (arg === HIDDEN_FLAG) return true; }
  return false;
}
// Electron's AddQuoteForArg (shell/common/command_line_util_win.cc), as CommandLineToArgvW reads it back.
function winQuote(arg) {
  if (!/[ \\"]/.test(arg)) return arg;
  let out = '"';
  for (let i = 0; i < arg.length; i++) {
    if (arg[i] === '\\') {
      let end = i + 1;
      while (end < arg.length && arg[end] === '\\') end++;
      const run = end - i;
      out += '\\'.repeat(end === arg.length || arg[end] === '"' ? run * 2 : run);
      i = end - 1;
    } else if (arg[i] === '"') out += '\\"';
    else out += arg[i];
  }
  return `${out}"`;
}
// The Run value Electron writes (browser_win.cc FormatCommandLineString).
function winCommand(exe, args = []) {
  const bare = exe.length >= 2 && exe.startsWith('"') && exe.endsWith('"') ? exe.slice(1, -1) : exe;
  return [winQuote(bare), ...args.map(winQuote)].join(' ');
}
// The program of a command line as Electron reads it (base::CommandLine::FromString(...).GetProgram()).
function winProgram(command) {
  const s = String(command).replace(/^[ \t]+/, '');
  if (s.startsWith('"')) { const end = s.indexOf('"', 1); return end < 0 ? s.slice(1) : s.slice(1, end); }
  return s.split(/[ \t]/)[0];
}
function electronLogin(app) { return { get: (options) => app.getLoginItemSettings(options), set: (settings) => app.setLoginItemSettings(settings) }; }
// Tests: Electron 44's login items in memory, on the platform it plays. off() is what the system's own settings do.
function memoryLogin({ platform = process.platform, execPath = process.execPath, opened = false } = {}) {
  const state = { run: {}, approved: {}, status: 'not-registered', needsApproval: false, wasOpenedAtLogin: opened === true };
  const calls = [];
  const win = platform === 'win32';
  return {
    state,
    calls,
    get(options = {}) {
      calls.push(['get', options]);
      if (!win) return { openAtLogin: state.status === 'enabled', status: state.status, wasOpenedAtLogin: state.wasOpenedAtLogin };
      const exe = options.path || execPath;
      const wanted = winProgram(exe).toLowerCase();
      const items = Object.entries(state.run)
        .filter(([, command]) => winProgram(command).toLowerCase() === wanted)
        .map(([name, command]) => ({ name, command, enabled: state.approved[name] === undefined || state.approved[name] === 2 }));
      return {
        openAtLogin: state.run[APP_ID] === winCommand(exe, options.args || []),
        executableWillLaunchAtLogin: items.some((i) => i.enabled),
        launchItems: items.map((i) => ({ name: i.name, path: winProgram(i.command), scope: 'user', enabled: i.enabled }))
      };
    },
    set(settings) {
      calls.push(['set', settings]);
      if (!win) { state.status = settings.openAtLogin ? (state.needsApproval ? 'requires-approval' : 'enabled') : 'not-registered'; return; }
      if (settings.openAtLogin) {
        state.run[APP_ID] = winCommand(settings.path || execPath, settings.args || []);
        if (settings.enabled === false) state.approved[APP_ID] = 3;
        else delete state.approved[APP_ID];
      } else { delete state.run[APP_ID]; delete state.approved[APP_ID]; }
    },
    off() { if (win) state.approved[APP_ID] = 3; else if (state.status === 'enabled') state.status = 'requires-approval'; }
  };
}
class LoginItem {
  constructor({ platform = process.platform, target, system }) { this.platform = platform; this.target = target || null; this.system = system; }
  // Windows reads the program as a command line, so a path with a space goes quoted; Electron unquotes the Run value.
  options() {
    return this.platform === 'win32' ? { path: `"${this.target.exe}"`, args: [HIDDEN_FLAG] } : {};
  }
  status() {
    const base = { available: Boolean(this.target), on: false, approval: false, platform: this.platform };
    if (!this.target) return base;
    try {
      const s = this.system.get(this.options()) || {};
      if (this.platform === 'darwin') return s.status ? { ...base, on: s.status === 'enabled', approval: s.status === 'requires-approval' } : { ...base, on: s.openAtLogin === true };
      return { ...base, on: typeof s.executableWillLaunchAtLogin === 'boolean' ? s.executableWillLaunchAtLogin : s.openAtLogin === true };
    } catch (_) { return base; }
  }
  set(on) {
    if (!this.target) throw new Error('unavailable');
    if (this.platform === 'darwin') this.system.set({ openAtLogin: Boolean(on) });
    // enabled: Windows' Startup apps turns it back on too, when someone had turned it off there.
    else this.system.set({ openAtLogin: Boolean(on), ...this.options(), enabled: Boolean(on) });
    return this.status();
  }
  fromLogin(argv, { first = false } = {}) {
    if (!this.target) return false;
    if (this.platform === 'win32') return hiddenFlag(argv);
    if (this.platform !== 'darwin' || !first) return false;
    try { return this.system.get({}).wasOpenedAtLogin === true; } catch (_) { return false; }
  }
}
function whenRenderedAndShown(w, fn) {
  let rendered = false;
  let shown = false;
  const go = () => rendered && shown && fn();
  w.once('ready-to-show', () => { rendered = true; go(); });
  w.once('show', () => { shown = true; go(); });
}
module.exports = { LoginItem, loginTarget, electronLogin, memoryLogin, hiddenFlag, whenRenderedAndShown, winQuote, winCommand, winProgram, HIDDEN_FLAG, UNINSTALLER, APP_ID };
