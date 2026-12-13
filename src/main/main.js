'use strict';
const { plainObject, accountText, chatNoticeTarget, chatDetails, accountDetails, accountApi, safeUrl } = require('./window-values');
const { readJson, writeJson } = require('./json-file');
const { t } = require('../i18n');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, nativeTheme, nativeImage, Notification, Menu, screen, session, protocol } = require('electron');
const { Engine } = require('./engine');
const { Outbox, Handoff, savedToDrafts, askBeforeQuit } = require('./outbox');
const { cleanSignatureHtml } = require('./signature');
const { Calendars } = require('./calendar');
const { GoogleAuth } = require('./google');
const { VideoServices } = require('./video');
const { RISKY, safeName, markOfTheWeb } = require('./files');
const { WindowState } = require('./windowstate');
const { Logos, siteOf } = require('./logos');
const { oneClickUnsubscribe } = require('./net');
const { mailImage } = require('./mailimage');
const { nextZoom, zoomKey } = require('./zoom');
const { TrayIcon } = require('./tray');
const { NoticeKeeper } = require('./notices');
const { MODES, modeHidden, visibleModes } = require('./modes');
const mailto = require('./mailto');
const { MailClient, SETTINGS_URL } = require('./mailclient');
const { LinuxMailClient, DESKTOP } = require('./linux-mailclient');
const { titleBar, windowChrome, MailtoQueue, FileQueue, icsFromArgs, MacMailClient, macMenu, testNotice } = require('./desktop');
const { Invitations } = require('./calendar/invitations');
const invite = require('./calendar/invite');
const { clipboard, ClipboardItem, powerMonitor } = require('electron');
const { AgentHub } = require('./agents');
const { AccountService } = require('./account');
const { AccountError } = require('./account/client');
const { Categories } = require('./categories');
const { MailNotices } = require('./categories/notices');
const { DiagLog } = require('./diaglog');
const { rukoo: PACKAGE_RUKOO = {} } = require('../../package.json');
const { UpdateChecker, channelFor } = require('./updates');
const { UpdateInstaller, installKind } = require('./installer');
const { LoginItem, loginTarget, electronLogin, memoryLogin, whenRenderedAndShown } = require('./loginitem');
const WHATS_NEW = '2.1.0';
const { PanelGate } = require('./agents/gate');
const { free: freeTime } = require('./calendar/free');
const { Booking } = require('./booking');
const { ReminderRunner, reminderNotice } = require('./calendar/reminder-runner');
const { WorkspaceService, chatTiming } = require('./workspaces');
const { chatApi } = require('./workspaces/ipc');
const { AgentRuns, runBackend, exportBackend, runsApi } = require('./agent-runs');
const { VIEW_SCHEME: CHAT_FILE_SCHEME } = require('./workspaces/files');
// Team chat's downloaded images (workspaces/files.js); registered before the app is ready, as Electron requires.
protocol.registerSchemesAsPrivileged([{ scheme: CHAT_FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
const { VoiceService, VoiceError, bridgePathHere } = require('./voice');
const { VoiceShare } = require('./voice/share');
const { isMeetingId, SCREENS: MEETING_SCREENS } = require('./voice/protocol');

// A checkout gets its own AppUserModelID, or its Start menu shortcut takes over the installed app's icon.
const APP_ID = app.isPackaged ? 'nl.bvdm.rukoo-mail' : 'nl.bvdm.rukoo-mail.dev';
const ICON = path.join(__dirname, '..', '..', 'build', 'icon.png');
const RENDERER = path.join(__dirname, '..', 'renderer');
const WEB_PREFERENCES = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true };
// Before the rename the data lived in %APPDATA%\E-mail; a legacy folder in use stays in use for this run.
function adoptLegacyData() {
  const legacy = path.join(app.getPath('appData'), 'E-mail');
  const target = app.getPath('userData');
  if (!fs.existsSync(path.join(legacy, 'data')) || (fs.existsSync(target) && fs.readdirSync(target).length)) return;
  try {
    if (fs.existsSync(target)) fs.rmdirSync(target);
    fs.renameSync(legacy, target);
  } catch { app.setPath('userData', legacy); }
}
if (process.env.SEM_DATA_DIR) app.setPath('userData', process.env.SEM_DATA_DIR);
else adoptLegacyData();
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
if (process.platform === 'linux') app.setDesktopName(DESKTOP);
let win = null;
// Open compose windows by webContents id: { win, opts, draftId, heldId }.
const composeWindows = new Map();
let windowState = null, logos = null, engine = null, calendars = null, google = null, video = null, account = null;
let categories = null, mailNotices = null, diag = null, updates = null, installer = null, outbox = null;
let restartForUpdate = false, loginItem = null, startHidden = false;
let recoverLater = null, syncTimer = null, badgeShown = null, tray = null;
let newSinceFocus = new Set();
let quitting = false;
const quitAsks = new Set();
let quitAsked = false;
let hub = null, agentGate = null, booking = null, reminders = null, workspaces = null, agentRuns = null, invitations = null, voice = null, voiceShare = null;
let captureHidden = false, windowsHidden = false;
if (!process.env.SEM_DATA_DIR && !app.requestSingleInstanceLock()) app.quit();
const secrets = require('./secrets').createSecrets(safeStorage);
function send(type, payload) { if (win && !win.isDestroyed()) win.webContents.send('mail:event', { type, payload }); }
function windows() { return [win, ...[...composeWindows.values()].map((c) => c.win)].filter((w) => w && !w.isDestroyed()); }
function broadcast(type, payload) { for (const w of windows()) w.webContents.send('mail:event', { type, payload }); }
// Every BrowserWindow while Voice records. Windows doesn't say when it refuses, so each window is asked what it has now.
function protectWindows(on) {
  captureHidden = Boolean(on) && (process.platform === 'win32' || process.platform === 'darwin');
  let ok = true;
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    try { w.setContentProtection(captureHidden); if (w.isContentProtected() !== captureHidden) ok = false; } catch (_) { ok = false; }
  }
  windowsHidden = ok && captureHidden;
  return ok;
}
// Never the discovery file: its token stays in main.
function voiceState() {
  const base = voice ? voice.state() : { status: 'absent', reason: 'none', voiceVersion: null, protocol: null, older: null, recording: null, dictating: false, screenDefault: null, diarization: null };
  return { ...base, hidden: windowsHidden, canHide: process.platform === 'win32' || process.platform === 'darwin', share: voiceShare ? voiceShare.state() : null };
}
function screenRecording() { return Boolean(voice && voice.screenRecording()); }
function heldNotices(n) { if (process.env.SEM_HIDDEN) global.__semHeldNotices = (global.__semHeldNotices || 0) + n; }
function updatesState() { return { ...updates.state(), install: installer ? installer.state() : null }; }
function themeColors({ compose = false, scrims = 0 } = {}) {
  const bar = titleBar(nativeTheme.shouldUseDarkColors, engine.settings.zoomLevel, { compose, scrims });
  return { bar, background: titleBar(nativeTheme.shouldUseDarkColors).color };
}
const windowScrims = new WeakMap();
function applyBar(w) {
  if (process.platform === 'darwin' || !w || w.isDestroyed()) return;
  w.setTitleBarOverlay(themeColors({ compose: w !== win, scrims: windowScrims.get(w) || 0 }).bar);
}
function applyBars() { for (const w of windows()) applyBar(w); }
function applyTheme() {
  nativeTheme.themeSource = engine.settings.theme === 'light' ? 'light' : engine.settings.theme === 'dark' ? 'dark' : 'system';
  const { background } = themeColors();
  applyBars();
  for (const w of windows()) w.setBackgroundColor(background);
}
function scheduleSync() {
  clearInterval(syncTimer);
  const minutes = Number(engine.settings.syncInterval) || 0;
  if (minutes > 0) syncTimer = setInterval(() => { engine.syncAll().catch(() => {}); calendars.syncAll().catch(() => {}); }, minutes * 60000);
}
const RETURN_SYNC_AFTER = 60000;
function syncOnReturn() { if (!engine || !(Number(engine.settings.syncInterval) > 0)) return; engine.syncStale(RETURN_SYNC_AFTER); }
function shownModes() { return visibleModes(engine.settings.hiddenModes, Boolean(workspaces && workspaces.available), engine.accounts.length > 0); }
function modeOff(mode) { return Boolean(engine) && modeHidden(engine.settings.hiddenModes, mode, Boolean(workspaces && workspaces.available), engine.accounts.length > 0); }
let modesSeen = null;
function modesMaybeChanged() {
  if (!engine) return;
  const now = shownModes();
  const before = modesSeen;
  modesSeen = now;
  if (before && before.join(',') === now.join(',')) return;
  for (const m of before || []) if (!now.includes(m)) closeModeNotices(m);
  refreshBadge();
  if (tray) tray.relabel();
  if (workspaces) workspaces.settingsChanged();
  for (const c of composeWindows.values()) if (!c.win.isDestroyed()) c.win.webContents.send('mail:event', { type: 'modes', payload: now });
}
let modeOffWaiting = null;
const heldMailto = new mailto.HeldLinks();
if (process.env.SEM_HIDDEN) global.__semHeldMailto = heldMailto;
function offerHiddenMode(mode, { mailto: url = null } = {}) {
  const id = url ? heldMailto.hold(url) : null;
  modeOffWaiting = { mode, mailto: id };
  showWindow();
  send('mode-off');
}
function badgeCount() {
  if (engine.settings.badge === 'none' || modeOff('mail')) return 0;
  if (engine.settings.badge === 'unread') return engine.unreadCount();
  return engine.newCount(newSinceFocus);
}
function refreshBadge(count = badgeCount()) {
  badgeShown = count;
  if (process.platform === 'darwin') app.dock?.setBadge(count ? String(count) : '');
  send('badge', count);
  refreshTray(count);
}
function updateTray() {
  const wanted = engine.settings.closeToTray || engine.settings.minimizeToTray || (startHidden && process.platform !== 'darwin');
  if (wanted && !tray) {
    const actions = { open: showWindow, compose: () => (modeOff('mail') ? offerHiddenMode('mail') : openComposeWindow({ mode: 'new' })), mail: () => !modeOff('mail'),
      sync: () => engine.syncAll().catch(() => {}), quit: () => app.quit() };
    tray = new TrayIcon({ icon: ICON, platform: process.platform, scaleFactor: screen.getPrimaryDisplay().scaleFactor, test: Boolean(process.env.SEM_HIDDEN), actions });
    refreshTray();
  }
  if (!wanted && tray) destroyTray();
  if (process.env.SEM_HIDDEN) global.__semTray = tray;
}
function refreshTray(badge = badgeCount()) {
  if (!tray) return;
  const unread = engine.settings.badge === 'unread' ? badge : modeOff('mail') ? 0 : engine.unreadCount();
  tray.update({ unread, dot: badge > 0 });
}
function destroyTray() { if (tray) tray.destroy(); tray = null; if (process.env.SEM_HIDDEN) global.__semTray = null; }
function notify(messages) {
  if (modeOff('mail')) { if (process.env.SEM_HIDDEN) global.__semHiddenMail = (global.__semHiddenMail || 0) + messages.length; return; }
  for (const m of messages) newSinceFocus.add(m.id);
  refreshBadge();
  if (screenRecording()) return heldNotices(messages.length);
  mailNotices.add(messages);
}
// Never while Voice records: the call track records what the computer plays.
const SOUND_GAP = 2000;
let soundAt = 0;
function newMailSound() {
  if (!engine.settings.newMailSound || !win || win.isDestroyed() || (voice && voice.recording())) return false;
  if (Date.now() - soundAt < SOUND_GAP) return false;
  soundAt = Date.now();
  return true;
}
function categoryNow(m) {
  try { const { acc, msg } = engine.locate(m.id); return engine.categoryOf ? engine.categoryOf(acc, msg) : null; } catch (_) { return m.category || null; }
}
function showMailNotices(list, messages = []) {
  if (modeOff('mail')) return;
  if (screenRecording()) return heldNotices(list.length);
  const focused = Boolean(win && !win.isDestroyed() && win.isFocused());
  if (messages.length) {
    const mails = messages.map((m) => ({ id: m.id, from: String((m.from && (m.from.name || m.from.address)) || '').slice(0, 200),
      subject: String(m.subject || '').slice(0, 200), category: categoryNow(m) }));
    send('new-mail', { mails, toast: Boolean(engine.settings.notifications) && focused, sound: newMailSound() });
  }
  if (!engine.settings.notifications || focused || !Notification.isSupported()) return;
  const silent = engine.settings.newMailSound === true && Boolean(win && !win.isDestroyed());
  for (const { id, title, body } of list) {
    // nativeImage can read from inside app.asar; a plain path cannot.
    const n = id ? new Notification({ title, body, icon: nativeImage.createFromPath(ICON), silent }) : new Notification({ title, body, silent });
    notices.keep('mail', n);
    if (id) n.on('click', () => { if (!modeOff('mail')) { showWindow(); send('open-message', id); } });
    n.show();
  }
}
const notices = new NoticeKeeper();
const testNotices = new Set();
function closeModeNotices(mode) {
  if (process.env.SEM_HIDDEN) (global.__semClosedModes ||= []).push(mode);
  if (mode === 'chat') for (const key of notices.keys('chat')) closeChatNotification(key);
  else notices.close(mode);
}
function calendarNotice({ title, body, open }) {
  if (process.env.SEM_HIDDEN) return void (global.__semNotices ||= []).push({ title, body, open });
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: String(title).slice(0, 200), body: String(body).slice(0, 400), icon: nativeImage.createFromPath(ICON), silent: false });
  notices.keep('calendar', n);
  n.on('click', () => { if (modeOff('calendar')) return; showWindow(); if (open) send('calendar-open', open); });
  n.show();
}
function showReminders(list) { if (list.length && !modeOff('calendar')) calendarNotice(reminderNotice(list)); }
function showBookingNotification({ title, body, open }) {
  if (modeOff('calendar')) return;
  if (win && !win.isDestroyed() && win.isFocused() && !process.env.SEM_HIDDEN) return send('mode-toast', { mode: 'calendar', body: String(body).slice(0, 200) });
  if (screenRecording()) return heldNotices(1);
  calendarNotice({ title, body, open });
}
const chatHost = {
  async pickFiles() {
    if (process.env.SEM_HIDDEN && Array.isArray(global.__semChatPick)) { const paths = global.__semChatPick.filter((p) => typeof p === 'string'); global.__semChatPick = null; return paths; }
    const res = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], title: t('composer.attachments.pick') });
    return res.canceled ? [] : res.filePaths;
  },
  async saveDialog(name) {
    if (process.env.SEM_HIDDEN && global.__semChatSaveTo !== undefined) return takeSaveTo('__semChatSaveTo');
    const res = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), name) });
    return res.canceled || !res.filePath ? null : res.filePath;
  },
  async openPath(file) { if (!process.env.SEM_HIDDEN) return shell.openPath(file); (global.__semChatOpened ||= []).push(file); return ''; },
  async askRisky(name) { const res = await riskyBox(name); return res.response === 1 ? 'save' : 'cancel'; },
  thumbnail(file, side) {
    const img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const scale = Math.min(1, side / Math.max(width, height, 1));
    return img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' }).toDataURL();
  },
  imageSize(file) { const img = nativeImage.createFromPath(file); return img.isEmpty() ? null : img.getSize(); }
};
function takeSaveTo(hook) { const to = global[hook]; global[hook] = undefined; return typeof to === 'string' ? to : null; }
function riskyBox(name) {
  const buttons = [t('common.actions.cancel'), t('native.attachments.save')];
  const message = t('native.attachments.riskyTitle', { filename: name });
  return dialog.showMessageBox(win, { type: 'warning', title: t('native.attachments.open'), message, detail: t('native.attachments.riskyHelp'), buttons, defaultId: 0, cancelId: 0 });
}
const notFound = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
async function serveChatFile(request) {
  const hit = workspaces && workspaces.files ? workspaces.files.serve(request.url) : null;
  if (!hit) return notFound();
  let body;
  try { body = await fs.promises.readFile(hit.path); } catch (_) { return notFound(); }
  const image = hit.type !== 'application/octet-stream';
  const headers = { 'content-type': hit.type, 'content-length': String(body.length), 'content-disposition': image ? 'inline' : 'attachment', 'x-content-type-options': 'nosniff' };
  return new Response(body, { headers: { ...headers, 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, no-store' } });
}
function openChatNotice(open) {
  if (modeOff('chat')) return;
  const payload = chatNoticeTarget(open);
  showWindow();
  if (payload.ws && payload.conversation) send('chat', payload);
}
function showChatNotification({ id, title, body, open } = {}) {
  if (modeOff('chat')) return;
  const key = String(id || '').slice(0, 200);
  if (win && !win.isDestroyed() && win.isFocused()) {
    const target = chatNoticeTarget(open);
    return send('chat-toast', { id: key, body: String(body || '').slice(0, 200), open: target.ws && target.conversation ? target : null });
  }
  if (screenRecording()) return heldNotices(1);
  if (process.env.SEM_HIDDEN) return void (global.__semNotices ||= []).push({ chat: true, id: key, title, body, open });
  if (!Notification.isSupported()) return;
  closeChatNotification(key);
  const n = new Notification({ title: String(title || '').slice(0, 200), body: String(body || '').slice(0, 400), icon: nativeImage.createFromPath(ICON), silent: false });
  notices.keep('chat', n, key);
  n.on('click', () => openChatNotice(open));
  n.show();
}
function closeChatNotification(id) {
  const key = String(id || '').slice(0, 200);
  if (process.env.SEM_HIDDEN) (global.__semClosedNotices ||= []).push(key);
  send('chat-toast-hide', key);
  notices.closeKey('chat', key);
}
function showWindow() {
  if (!win || win.isDestroyed()) return void createWindow();
  // showInactive() does not restore minimized windows on Linux.
  if (win.isMinimized()) win.restore();
  if (process.env.SEM_HIDDEN) return void win.showInactive();
  win.show();
  win.focus();
}
function openMailto(url) {
  if (modeOff('mail')) return offerHiddenMode('mail', { mailto: url });
  if (!engine.accounts.length) showWindow();
  openComposeWindow({ mode: 'new', ...mailto.parse(url) });
}
function openUrl(url) { if (mailto.isMailto(url)) openMailto(url); else if (safeUrl(url)) shell.openExternal(url); }
// The portable build runs from a temporary copy; Windows has to start the .exe the user keeps.
function mailClient() {
  if (process.platform !== 'win32' || !app.isPackaged || process.env.SEM_DATA_DIR) return null;
  return new MailClient({ exe: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, description: t('settings.general.mailtoAppDescription') });
}
async function refreshMailClient() { const client = mailClient(); if (client) await client.refresh({ portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE) }); }
const TEST_LOGIN_EXE = { win32: 'C:\\Program Files\\Rukoo Mail\\Rukoo Mail.exe', darwin: '/Applications/Rukoo Mail.app/Contents/MacOS/Rukoo Mail' };
function makeLoginItem() {
  if (process.env.SEM_HIDDEN) {
    const platform = TEST_LOGIN_EXE[process.env.SEM_LOGIN_ITEM] ? process.env.SEM_LOGIN_ITEM : process.platform;
    const exe = TEST_LOGIN_EXE[platform];
    return new LoginItem({ platform, target: exe ? { exe } : null, system: memoryLogin({ platform, execPath: exe, opened: process.env.SEM_LOGIN_OPENED === '1' }) });
  }
  const platform = process.platform;
  const target = loginTarget({ platform, packaged: app.isPackaged, inApplications: () => app.isInApplicationsFolder() });
  return new LoginItem({ platform, target, system: target ? electronLogin(app) : null });
}
// Links never navigate an app window; they open in the browser or, for mailto:, in a compose window.
function harden(w) {
  w.webContents.setWindowOpenHandler(({ url }) => { openUrl(url); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (e, url) => {
    if (url !== w.webContents.getURL()) { e.preventDefault(); openUrl(url); }
  });
  // Clicks inside a mail frame must never replace the frame contents.
  w.webContents.on('will-frame-navigate', (e) => {
    if (!e.isMainFrame && !/^(about:|data:)/.test(e.url)) { e.preventDefault(); openUrl(e.url); }
  });
  // Electron's own listeners for these throw on a destroyed window; on macOS the error box then holds up the quit.
  w.once('closed', () => { for (const event of ['show', 'hide', 'minimize', 'maximize', 'restore']) w.removeAllListeners(event); });
}
const spelling = new WeakMap();
function forwardEditMenu(w) {
  const contents = w.webContents;
  contents.on('context-menu', async (_event, params) => {
    if (!params.isEditable) return;
    const word = params.misspelledWord || '';
    const found = { word, suggestions: word ? (params.dictionarySuggestions || []).slice(0, 5) : [] };
    spelling.set(contents, found);
    // A clipboard that can't be read leaves Paste on, as Ctrl+V would still try.
    const types = await Promise.resolve().then(() => clipboard.read()).then((items) => items.flatMap((item) => item.types), () => null);
    // A later right-click came in meanwhile: only its answer goes.
    if (contents.isDestroyed() || spelling.get(contents) !== found) return;
    contents.send('mail:event', { type: 'edit-menu', payload: { ...found, canPaste: !types || types.length > 0, canPastePlain: !types || types.includes('text/plain') } });
  });
}
function setZoom(level) {
  if (level === engine.settings.zoomLevel) return level;
  const { zoomLevel } = engine.updateSettings({ zoomLevel: level }, { quiet: true });
  for (const w of windows()) w.webContents.setZoomFactor(zoomLevel / 100);
  applyBars();
  broadcast('zoom', zoomLevel);
  return zoomLevel;
}
// Ctrl+wheel only raises zoom-changed, and a page starts at the zoom Chromium keeps for its file, so ours applies on commit.
function watchZoom(w) {
  const contents = w.webContents;
  contents.on('before-input-event', (event, input) => {
    const action = zoomKey(input);
    if (!action) return;
    event.preventDefault();
    setZoom(nextZoom(engine.settings.zoomLevel, action));
  });
  contents.on('zoom-changed', (_event, direction) => setZoom(nextZoom(engine.settings.zoomLevel, direction)));
  contents.on('did-navigate', () => contents.setZoomFactor(engine.settings.zoomLevel / 100));
}
function watchQuit(w) {
  const id = w.webContents.id;
  w.webContents.on('will-prevent-unload', () => { if (!quitting) return; quitAsks.add(id); scheduleSync(); if (w === win) showWindow(); });
  w.on('closed', () => answered(id, true));
  w.webContents.on('render-process-gone', () => answered(id, true));
  w.on('session-end', endSession);
}
function watchWindow(w) { harden(w); forwardEditMenu(w); watchZoom(w); watchQuit(w); }
function answered(id, closed) {
  if (!quitAsks.delete(id)) return;
  if (!closed) { cancelQuit(); if (!win && (process.platform === 'darwin' || engine.settings.closeToTray)) createWindow({ hidden: true }); return; }
  // Without windows left, window-all-closed has quit already; a second quit would cut will-quit's wait short.
  if (!quitAsks.size) setImmediate(() => (process.platform === 'darwin' || windows().length) && app.quit());
}
function cancelQuit() {
  quitAsks.clear();
  quitting = false;
  restartForUpdate = false;
  quitAsked = false;
  if (engine) scheduleSync();
  openKept(unsent.splice(0));
  forgetUnsent();
}
// Only once the quit can no longer be called off (will-quit, or the end of the Windows session). Runs once.
let servicesClosed = false;
function closeServices() {
  if (servicesClosed) return;
  servicesClosed = true;
  if (process.env.SEM_HIDDEN) global.__semServicesClosed = true;
  clearInterval(syncTimer);
  for (const service of [account, categories, mailNotices]) if (service) service.close();
  if (reminders) reminders.stop();
  for (const service of [booking, workspaces, agentRuns]) if (service) service.close();
}
// Windows is signing out or shutting down: no before-quit or will-quit follows. Runs once, for the first window.
let sessionEnded = false;
function endSession() {
  if (sessionEnded) return;
  sessionEnded = true;
  quitting = true;
  quitAsks.clear();
  refused.letGo();
  keepUnsent();
  if (outbox && outbox.size) outbox.flush().then(() => { keepUnsent(); engine.flush(); }).catch(() => {});
  const batches = engine.stopBatches();
  if (batches) batches.then(() => engine.flush()).catch(() => {});
  engine.flush();
  if (calendars) calendars.flush();
  closeServices();
  if (updates) updates.stop();
  if (voice) voice.close();
  destroyTray();
  if (hub) closeAgents();
}
// Test mode: a never-shown window does not paint, so park it off-screen without focus. hidden: it starts in the tray.
function reveal(w, maximized = false, hidden = false) {
  w.once('ready-to-show', () => {
    if (process.env.SEM_HIDDEN) { w.setPosition(-5000, -5000); if (!hidden) w.showInactive(); return; }
    if (hidden) { if (maximized) w.once('show', () => w.maximize()); return; }
    if (maximized) w.maximize();
    w.show();
  });
}
// Content protection before it first shows, so a meeting that records never captures it.
function newWindow(size, title, compose) {
  const { bar, background } = themeColors({ compose });
  const w = new BrowserWindow({ ...size, show: false, title, icon: fs.existsSync(ICON) ? ICON : undefined, backgroundColor: background,
    ...windowChrome(process.platform, bar), webPreferences: WEB_PREFERENCES });
  if (captureHidden) w.setContentProtection(true);
  return w;
}
const COMPOSE_MODES = new Set(['new', 'reply', 'replyAll', 'forward', 'draft']);
function composeOptions(input = {}) {
  const text = (v, max) => String(v || '').slice(0, max);
  const people = (list) => (Array.isArray(list) ? list : []).slice(0, 100).map((a) => ({ name: text(a && a.name, 200), address: text(a && a.address, 320) }));
  return {
    mode: COMPOSE_MODES.has(input.mode) ? input.mode : 'new', id: input.id ? text(input.id, 2000) : null, accountId: input.accountId ? text(input.accountId, 200) : null,
    to: people(input.to), cc: people(input.cc), bcc: people(input.bcc), subject: text(input.subject, 1000), body: text(input.body, 20000),
    restore: input.restore && typeof input.restore === 'object' && !Array.isArray(input.restore) ? input.restore : null, sendError: input.sendError ? text(input.sendError, 2000) : null
  };
}
function focusDraftWindow(id) {
  const open = [...composeWindows.values()].find((c) => c.draftId && c.draftId === id && !c.win.isDestroyed());
  if (!open) return false;
  open.win.show();
  open.win.focus();
  return true;
}
function openComposeWindow(input, { heldId = null } = {}) {
  const opts = composeOptions(input);
  const restoredDraft = opts.restore && opts.restore.state && typeof opts.restore.state.draftId === 'string' ? opts.restore.state.draftId : null;
  if (opts.mode === 'draft' && opts.id && !opts.restore && focusDraftWindow(opts.id)) return true;
  const b = windowState.bounds('compose', { width: 880, height: 780, minWidth: 560, minHeight: 460 });
  const others = windows().filter((w) => w !== win);
  const last = others[others.length - 1];
  const pos = last ? { x: last.getBounds().x + 28, y: last.getBounds().y + 28 } : Number.isFinite(b.x) ? { x: b.x, y: b.y } : {};
  const w = newWindow({ width: b.width, height: b.height, ...pos, minWidth: 560, minHeight: 460 }, t('composer.titles.new'), true);
  const id = w.webContents.id;
  composeWindows.set(id, { win: w, opts, draftId: opts.restore ? restoredDraft : opts.mode === 'draft' ? opts.id : null, heldId });
  w.on('closed', () => composeWindows.delete(id));
  watchWindow(w);
  if (!process.env.SEM_HIDDEN) windowState.track('compose', w);
  reveal(w);
  w.loadFile(path.join(RENDERER, 'compose.html'));
  return true;
}
async function saveAllAttachments(id) {
  const full = await engine.getMessage(id);
  const list = full.attachments || [];
  if (!list.length) return 0;
  const res = await dialog.showOpenDialog(win, { title: t('native.attachments.directory'), defaultPath: app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'] });
  if (res.canceled || !res.filePaths[0]) return 0;
  const dir = res.filePaths[0];
  for (const att of list) {
    const a = await engine.attachment(id, att.index);
    const name = safeName(a.filename);
    const ext = path.extname(name);
    let file = path.join(dir, name);
    for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${path.basename(name, ext)} (${n})${ext}`);
    writeMarked(file, a.content);
  }
  return list.length;
}
function writeMarked(file, content) { fs.writeFileSync(file, content); markOfTheWeb(file); }
async function saveTo(owner, options, content, mark = true) {
  const res = await dialog.showSaveDialog(owner, options);
  if (res.canceled || !res.filePath) return false;
  fs.writeFileSync(res.filePath, await content());
  if (mark) markOfTheWeb(res.filePath);
  return res.filePath;
}
const COMPOSE_FILE_MAX = 50 * 1024 * 1024;
async function tempAttachment(id, index) {
  const a = await engine.attachment(id, index);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rukoo-mail-')), safeName(a.filename));
  writeMarked(file, a.content);
  return file;
}
const emailImage = (src) => mailImage(src, { fetch: (url, opts) => session.defaultSession.fetch(url, opts) });
async function printHtml(html) {
  const printer = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  await printer.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((resolve) => printer.webContents.print({}, () => resolve()));
  printer.destroy();
}
const mailIds = (ids) => (Array.isArray(ids) ? ids : []).slice(0, 100000).map((id) => accountText(id, 4000));
const olderOpts = (o) => {
  const v = o && typeof o === 'object' ? o : {};
  return { scope: accountText(v.scope, 200) || 'all', view: accountText(v.view, 50) || 'inbox', folder: accountText(v.folder, 2000) || null, query: accountText(v.query, 500), resume: v.resume === true };
};
const refreshOpt = (options) => ({ refresh: plainObject(options).refresh === true });
const JSON_FILTERS = [{ name: 'JSON', extensions: ['json'] }];
const { calendarRange, calendarInput, calendarScope, calendarEtag, calendarSeriesEtag, calendarEventId, calendarCalendarId, calendarConflicts, calendarFreeOpts } = require('./calendar/ipc');
// Test runs send at once unless SEM_UNDO_SEND=1, so the suites that only write mail don't wait out each notice.
function undoSendDelay() { if (process.env.SEM_HIDDEN && process.env.SEM_UNDO_SEND !== '1') return 0; return (Number(engine.settings.undoSend) || 0) * 1000; }
const UNDO_AFTER_QUIT_MS = 5000;
function mailSent(payload, id = null) {
  if (hub && payload && payload.draftId) hub.draftMoved(String(payload.draftId), null);
  if (id) send('send-done', { id });
  else send('toast', t('composer.status.sent'));
}
// Emails a quit could neither send nor keep in Drafts: { id, restore, error }, reopened at the next start (reopenUnsent).
const unsent = [];
const unsentFile = () => path.join(app.getPath('userData'), 'data', 'unsent.json');
let unsentWritten = false;
let unsentBefore = [];
function writeUnsent(own) {
  const ids = new Set(own.map((u) => u.id));
  const all = [...unsentBefore.filter((u) => !ids.has(u.id)), ...own];
  const file = unsentFile();
  if (!all.length) return fs.rmSync(file, { force: true });
  writeJson(file, all);
}
function readList(file) { const list = readJson(file, []); return Array.isArray(list) ? list : []; }
const readUnsent = () => readList(unsentFile());
const refused = new Handoff({
  ms: 15000,
  elsewhere: (list) => { if (!quitting) return openKept(list); for (const { id, restore, error } of list) unsent.push({ id, restore, error }); keepUnsent(); }
});
if (process.env.SEM_HIDDEN) global.__semRefused = refused;
function holdRefused(item) { keepHeld([item]); refused.hold(item); send('send-failed', { id: item.id }); }
const fromMainWindow = (sender) => Boolean(win && !win.isDestroyed() && sender === win.webContents);
function keepUnsent() {
  const waiting = refused.list().map(({ id, restore, error }) => ({ id, restore, error }));
  const list = [...unsent, ...waiting].filter((u) => u.restore);
  try { if (list.length || unsentWritten) { writeUnsent(list); unsentWritten = list.length > 0; } } catch (_) {}
}
function forgetUnsent() {
  if (!unsentWritten) return;
  try { writeUnsent([]); unsentWritten = false; } catch (_) {}
}
function keepHeld(list) {
  const kept = list.filter((u) => u && typeof u.id === 'string' && u.restore && typeof u.restore === 'object' && !Array.isArray(u.restore));
  const ids = new Set(kept.map((u) => u.id));
  heldBefore = [...heldBefore.filter((e) => !ids.has(e.id)), ...kept.map(({ id, restore, error }) => ({ id, restore, error: String(error || '') }))];
  return { kept, written: writeOwnHeld() };
}
function openKept(list) {
  for (const e of keepHeld(list).kept) openComposeWindow({ ...(e.restore.opts || {}), restore: e.restore, sendError: String(e.error || '') }, { heldId: e.id });
}
// unsent.json goes to held.json first and only then from unsent.json: a kill in between finds each email in both files.
function reopenUnsent() {
  if (!unsentBefore.length || !keepHeld(unsentBefore.splice(0)).written) return;
  try { if (unsentWritten) keepUnsent(); else fs.rmSync(unsentFile(), { force: true }); } catch (_) {}
}
// The outbox, written at every change so a crash during the wait loses none (#256); no file while it is empty.
const heldFile = () => path.join(app.getPath('userData'), 'data', 'held.json');
let heldBefore = [];
function writeHeld(list) {
  const ids = new Set(heldBefore.map((e) => e.id));
  const all = [...heldBefore, ...list.filter((e) => !ids.has(e.id))];
  const file = heldFile();
  try { if (!all.length) fs.rmSync(file, { force: true }); else writeJson(file, all); return true; } catch (_) { return false; }
}
const writeOwnHeld = () => writeHeld(outbox ? outbox.journal() : []);
const readHeld = () => readList(heldFile()).filter((e) => e && e.restore && typeof e.restore === 'object' && !Array.isArray(e.restore));
function reopenHeld() {
  writeOwnHeld();
  const open = new Set([...refused.list().map((i) => i.id), ...[...composeWindows.values()].map((c) => c.heldId)]);
  for (const e of heldBefore) {
    if (open.has(e.id)) continue;
    const error = typeof e.error === 'string' ? e.error : t(e.state === 'sending' ? 'composer.undoSend.quitUnsure' : 'composer.undoSend.crashWaiting');
    openComposeWindow({ ...(e.restore.opts || {}), restore: e.restore, sendError: error }, { heldId: e.id });
  }
}
function letHeldGo(id) { heldBefore = heldBefore.filter((e) => e.id !== id); writeOwnHeld(); }
function heldSettled(sender, write = true) {
  const c = sender && composeWindows.get(sender.id);
  if (!c || !c.heldId) return;
  const id = c.heldId;
  c.heldId = null;
  if (write) letHeldGo(id);
  else heldBefore = heldBefore.filter((e) => e.id !== id);
}
async function waitedMailFailed(entry, err) {
  const error = (err && err.message) || String(err);
  let restore = entry.restore || {};
  if (quitting) {
    let saved = null;
    try { saved = { id: await api.saveDraft(entry.payload) }; } catch (_) {}
    if (quitting) {
      // Written down at once: Windows may end Rukoo while the quit waits for other emails.
      if (!saved) { unsent.push({ id: entry.id, restore: entry.restore, error: t('composer.undoSend.quitFailed', { error }) }); keepUnsent(); }
      return;
    }
    if (saved) restore = savedToDrafts(restore, saved.id);
  }
  if (entry.origin === 'main' && win && !win.isDestroyed()) { if (!win.isVisible() || win.isMinimized()) showWindow(); return holdRefused({ id: entry.id, restore, error }); }
  openKept([{ id: entry.id, restore, error }]);
}
const keepArgument = (value) => value;
// Only named methods are exposed. A route forwards exactly its declared arguments, even if the caller sends more.
function serviceRoutes(getService, checks, methods) {
  return Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, (...values) => {
    const service = getService();
    return service[method](...checks.map((check, index) => check(values[index])));
  }]));
}
// Every renderer call goes through this table; nothing else is reachable from the UI.
const accountsApi = accountApi(() => account);
const api = {
  state: () => ({ ...engine.state(), bookingUrl: booking ? booking.url() : null, bookingLocale: booking ? booking.locale() : null }),
  ...serviceRoutes(() => engine, [keepArgument], {
    list: 'listMessages', counts: 'counts', archive: 'archive', canUndo: 'canUndo', undoMove: 'undoMove', toggleVip: 'toggleVip', markSpam: 'markSpam',
    saveToDevice: 'saveToDevice', addAccount: 'addAccount', removeAccount: 'removeAccount', fetchGmailAliases: 'fetchGmailAliases'
  }),
  ...serviceRoutes(() => engine, [olderOpts], { olderState: 'olderState', loadOlder: 'loadOlder', searchServer: 'searchServer' }),
  contacts: () => engine.contacts(),
  threadContacts: (accountId, ids) => engine.threadContacts(accountText(accountId, 200), Array.isArray(ids) ? ids.slice(0, 200).map((id) => accountText(id, 1000)) : []),
  get: (id, opts) => engine.getMessage(id, { fast: Boolean(opts && opts.fast === true) }),
  downloaded: (id, opts) => engine.downloaded(id, { now: Boolean(opts && opts.now === true) }),
  related: (id, references) => engine.related(accountText(id, 2000), Array.isArray(references) ? references.slice(-200).map((r) => accountText(r, 1000)) : []),
  ...serviceRoutes(() => engine, [keepArgument, keepArgument], {
    setFlags: 'setFlags', move: 'move', emptyFolder: 'emptyFolder', updateAccount: 'updateAccount', openFolder: 'openFolder', createFolder: 'createFolder' }),
  setFlagsMany: (ids, flags) => engine.setFlagsMany(mailIds(ids), plainObject(flags)),
  remove: (id, opts) => (String(id).startsWith('saved:') ? engine.deleteSaved(id) : engine.remove(id, opts)),
  moveMany: (ids, dest) => engine.moveMany(mailIds(ids), accountText(dest, 1000)),
  removeMany: (ids, opts) => engine.removeMany(mailIds(ids), { force: Boolean(opts && opts.force === true) }),
  undoMany: (ids) => engine.undoMany(mailIds(ids)),
  removeSpam: (address) => engine.updateSettings({ spam: engine.settings.spam.filter((a) => a !== address) }),
  openCompose: (opts) => openComposeWindow(opts),
  draftWindow: (id) => focusDraftWindow(id),
  toastMain: (message) => send('toast', String(message || '').slice(0, 200)),
  modeShown: (mode) => MODES.includes(mode) && !modeOff(mode),
  mailIdentity: (id) => engine.messageIdentity(typeof id === 'string' ? id.slice(0, 2000) : ''),
  mailResolve: (ident) => {
    const i = plainObject(ident);
    const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
    return engine.resolveMessage({ id: text(i.id, 2000), accountId: text(i.accountId, 200), folder: text(i.folder, 1000),
      uidValidity: i.uidValidity == null ? null : String(i.uidValidity).slice(0, 100), messageId: text(i.messageId, 1000) });
  },
  takeModeOff: () => { const off = modeOffWaiting; modeOffWaiting = null; return off; },
  openHeldMailto: (id) => { const url = heldMailto.take(String(id)); if (!url || modeOff('mail')) return false; openMailto(url); return true; },
  dropHeldMailto: (id) => { heldMailto.drop(String(id)); return true; },
  notificationState: () => ({ supported: Notification.isSupported() }),
  testNotification: () =>
    testNotice(Notification, { title: t('native.notifications.testTitle'), body: t('native.notifications.testBody'), icon: nativeImage.createFromPath(ICON), silent: false },
      { keep: testNotices, onClick: showWindow }),
  saveDraft: async (payload) => {
    const id = await engine.saveDraft(payload);
    if (hub && payload && payload.draftId && id) hub.draftMoved(String(payload.draftId), id);
    return id;
  },
  discardDraft: async (id) => { const result = await engine.discardDraft(id); if (hub && id) hub.draftMoved(String(id), null); return result; },
  cleanSignature: (html) => cleanSignatureHtml(typeof html === 'string' ? html : ''),
  updateSettings: (patch) => {
    const s = engine.updateSettings(patch);
    if ('theme' in patch) applyTheme();
    if ('language' in patch) { broadcast('language'); if (tray) tray.relabel(); }
    if ('syncInterval' in patch) scheduleSync();
    if ('closeToTray' in patch || 'minimizeToTray' in patch) updateTray();
    if ('badge' in patch) refreshBadge();
    if ('updateChannel' in patch && updates) { updates.channelChanged(); broadcast('updates', updatesState()); updates.check().catch(() => {}); }
    if ('meetingHideWindow' in patch && voice) { voice.refreshProtection(); send('meeting', { kind: 'state', state: voiceState() }); }
    if ('chatNotifications' in patch && workspaces) workspaces.settingsChanged();
    if ('hiddenModes' in patch) modesMaybeChanged();
    return s;
  },
  setZoom: (level) => setZoom(level),
  sync: (accountId) => engine.syncNow(accountId).then(() => true),
  pickFiles: async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], title: t('composer.attachments.pick') });
    if (res.canceled) return [];
    return res.filePaths.map((p) => ({ path: p, filename: path.basename(p), size: fs.statSync(p).size }));
  },
  composeAddFile: (input) => {
    const i = plainObject(input);
    if (!(i.data instanceof Uint8Array)) throw new Error('invalid');
    if (i.data.byteLength > COMPOSE_FILE_MAX) throw new Error('too-large');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rukoo-compose-')), safeName(accountText(i.name, 1000)));
    writeMarked(file, i.data);
    return { path: file, filename: path.basename(file), size: i.data.byteLength };
  },
  pickImage: async () => {
    const filters = [{ name: t('native.attachments.images'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }];
    const res = await dialog.showOpenDialog(win, { properties: ['openFile'], title: t('composer.attachments.image'), filters });
    if (res.canceled || !res.filePaths[0]) return null;
    const file = res.filePaths[0];
    const ext = path.extname(file).slice(1).toLowerCase().replace('jpg', 'jpeg');
    return `data:image/${ext};base64,${fs.readFileSync(file).toString('base64')}`;
  },
  openAttachment: async (id, index) => {
    const a = await engine.attachment(id, index);
    if (isIcs(a)) {
      try {
        const acc = engine.messageAccount(id);
        showInviteFile(invitations.openText(a.content.toString('utf8'), safeName(a.filename), acc ? acc.id : null));
        return true;
      } catch (_) {}
    }
    if (RISKY.test(safeName(a.filename))) return (await riskyBox(safeName(a.filename))).response === 1 ? api.saveAttachment(id, index) : false;
    const err = await shell.openPath(await tempAttachment(id, index));
    if (err) throw new Error(err);
    return true;
  },
  saveAttachment: async (id, index) => {
    const a = await engine.attachment(id, index);
    return saveTo(win, { defaultPath: path.join(app.getPath('downloads'), safeName(a.filename)) }, () => a.content);
  },
  saveAllAttachments: (id) => saveAllAttachments(id),
  // Image attachments only; SVG can carry script.
  attachmentPreview: async (id, index) => {
    const a = await engine.attachment(id, index);
    const type = String(a.contentType || '').toLowerCase();
    if (!/^image\/(png|jpe?g|gif|webp)$/.test(type) || a.content.length > 8 * 1024 * 1024) return null;
    return `data:${type};base64,${a.content.toString('base64')}`;
  },
  unsubscribe: async (id) => {
    const m = await engine.getMessage(id);
    const u = m.unsubscribe;
    if (!u) throw new Error(t('errors.unsubscribe.missing'));
    const acc = engine.messageAccount(id);
    if (acc && acc.type === 'demo') return { done: true };
    // Only a 2xx from the endpoint itself counts; a redirect or failure falls back to the page in the browser.
    if (u.oneClick && (await oneClickUnsubscribe(u.url))) return { done: true };
    if (u.url) { shell.openExternal(u.url); return { opened: true }; }
    return { mailto: u.mail, message: mailto.parse(u.mail) };
  },
  senderLogos: (addresses) => {
    if (engine.settings.senderLogos === false) return {};
    const bySite = {};
    for (const a of (Array.isArray(addresses) ? addresses : []).slice(0, 300)) { const site = siteOf(a); if (site) bySite[a] = site; }
    return logos.get(Object.values(bySite)).then((found) => Object.fromEntries(Object.entries(bySite).map(([address, site]) => [address, found[site] || null])));
  },
  exportEml: async (id) => {
    const full = await engine.getMessage(id);
    const name = `${(full.subject || t('native.export.defaultName')).replace(/[<>:"/\\|?*]/g, '_').slice(0, 80)}.eml`;
    return saveTo(win, { defaultPath: path.join(app.getPath('documents'), name) }, () => engine.rawSource(id), false);
  },
  openExternal: (url) => openUrl(url),
  updatesState: () => updatesState(),
  updatesCheck: async () => { await updates.check({ force: true }); return updatesState(); },
  updatesInstall: () => {
    if (!installer || installer.status !== 'ready' || !updates.available || installer.version !== updates.available.version) return false;
    restartForUpdate = true;
    app.quit();
    return true;
  },
  copyText: async (text) => { if (typeof text !== 'string' || !text || text.length > 100000) throw new Error('invalid'); await clipboard.writeText(text); return true; },
  imageData: async (src) => {
    const img = await emailImage(src);
    return `data:${img.type};base64,${img.content.toString('base64')}`;
  },
  copyImage: async (png) => {
    const image = /^data:image\/png;base64,/.test(String(png || '')) ? nativeImage.createFromDataURL(png) : null;
    if (!image || image.isEmpty()) throw new Error(t('errors.image.unsupported'));
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([image.toPNG()], { type: 'image/png' }) })]);
    return true;
  },
  openImage: async (src) => {
    const img = await emailImage(src);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rukoo-mail-')), img.name);
    writeMarked(file, img.content);
    const err = await shell.openPath(file);
    if (err) throw new Error(err);
    return true;
  },
  // Only the release page that was found opens; the renderer can't pass another address.
  updatesOpen: () => {
    const found = updates.available;
    if (found && /^https:\/\/github\.com\//.test(found.url)) shell.openExternal(found.url);
  },
  whatsNewState: () => ({ version: WHATS_NEW, show: engine.settings.whatsNewSeen !== WHATS_NEW && process.env.SEM_WHATS_NEW !== '0' && (!process.env.SEM_HIDDEN || process.env.SEM_WHATS_NEW === '1') }),
  whatsNewDone: () => { engine.updateSettings({ whatsNewSeen: WHATS_NEW }, { quiet: true }); return true; },
  setupWizardState: () => ({ show: process.env.SEM_ONBOARDING !== '0' && (!process.env.SEM_HIDDEN || process.env.SEM_ONBOARDING === '1') }),
  mailtoStatus: async () => {
    if (process.platform === 'darwin') return new MacMailClient(app, Boolean(process.env.SEM_DATA_DIR)).status();
    if (process.platform === 'linux') {
      const status = await new LinuxMailClient().status();
      return { ...status, available: status.available && app.isPackaged && !process.env.SEM_DATA_DIR, linux: true };
    }
    const client = mailClient();
    const own = client ? path.resolve(client.exe).toLowerCase() : null;
    let handler = null;
    try { handler = await app.getApplicationInfoForProtocol('mailto:'); } catch (_) {}
    return { available: Boolean(client), app: handler && handler.name ? String(handler.name) : null, rukoo: Boolean(own && handler && handler.path && path.resolve(handler.path).toLowerCase() === own) };
  },
  useForMailto: async () => {
    if (process.platform === 'darwin') {
      const client = new MacMailClient(app, Boolean(process.env.SEM_DATA_DIR));
      if (!client.available) throw new Error(t('settings.general.mailtoMacUnavailable'));
      if (!client.register()) throw new Error(t('settings.general.mailtoMacFailed'));
      return true;
    }
    if (process.platform === 'linux') {
      if (!app.isPackaged || process.env.SEM_DATA_DIR) throw new Error(t('settings.general.mailtoLinuxUnavailable'));
      if (!await new LinuxMailClient().register()) throw new Error(t('settings.general.mailtoLinuxFailed'));
      return true;
    }
    const client = mailClient();
    if (!client) throw new Error(t('settings.general.mailtoUnavailable'));
    await client.register();
    await shell.openExternal(SETTINGS_URL);
    return true;
  },
  openAtLoginState: () => loginItem.status(),
  setOpenAtLogin: (on) => {
    if (!loginItem.status().available) throw new Error(t('settings.general.openAtLoginUnavailable'));
    try { return loginItem.set(on === true); } catch (_) { throw new Error(t('settings.general.openAtLoginFailed')); }
  },
  print: (html) => printHtml(html),
  setBadge: (dataUrl, count) => {
    if (!win || process.platform !== 'win32') return;
    if (!dataUrl || !count) win.setOverlayIcon(null, '');
    else win.setOverlayIcon(nativeImage.createFromDataURL(dataUrl), t('native.notifications.newCount', { count }));
  },
  googleSignIn: async () => { const grant = await google.signIn(); showWindow(); return engine.addGoogleAccount(grant); },
  googleReauth: async (accountId) => {
    const grant = await google.signIn(engine.account(accountId).email);
    showWindow();
    const acc = await engine.addGoogleAccount(grant, { reauthId: accountId });
    calendars.reconnected(accountId);
    return acc;
  },
  calendarView: (range) => calendars.view(calendarRange(range)),
  calendarSync: (accountId) => (accountId ? calendars.syncAccount(String(accountId)) : calendars.syncAll()).then(() => true),
  calendarEvent: (id) => calendars.event(calendarEventId(id)),
  // A booking id or uid never comes from a window: only the booking service makes booking events.
  calendarCreate: (input, opts) => calendars.create(calendarInput(input), { notify: plainObject(opts).notify === true }),
  calendarUpdate: (id, input, opts) =>
    calendars.update(calendarEventId(id), calendarInput(input), { notify: plainObject(opts).notify === true, etag: calendarEtag(opts), scope: calendarScope(opts), seriesEtag: calendarSeriesEtag(opts) }),
  calendarDelete: (id, opts) => calendars.remove(calendarEventId(id), {
    notify: plainObject(opts).notify === true, series: plainObject(opts).series === true, scope: plainObject(opts).scope === undefined ? undefined : calendarScope(opts),
    etag: calendarEtag(opts), seriesEtag: calendarSeriesEtag(opts)
  }),
  inviteFiles: () => inviteFiles.splice(0),
  inviteState: (source) => invitations.state(inviteSource(source)),
  inviteAnswer: (source, response) => invitations.answer(inviteSource(source), String(response)),
  inviteAdd: (source, target) => {
    const to = plainObject(target);
    return invitations.add(inviteSource(source), { accountId: accountText(to.accountId, 200), calendarId: calendarCalendarId(to.calendarId) });
  },
  calendarRespond: (id, response, opts) => calendars.respond(calendarEventId(id), String(response), { series: plainObject(opts).series === true }),
  calendarSeries: (id) => calendars.series(calendarEventId(id)),
  calendarMove: (id, calendarId, opts) => calendars.move(calendarEventId(id), calendarCalendarId(calendarId), { notify: plainObject(opts).notify === true }),
  calendarSearch: (query) => calendars.search(typeof query === 'string' && query.length <= 200 ? query : ''),
  calendarFree: (opts) => freeTime(calendars, engine.settings, booking ? booking.hours() : null, calendarFreeOpts(opts)),
  calendarList: () => calendars.loadCalendars().then(() => calendars.list()),
  calendarConflicts: (opts) => calendars.conflicts(calendarConflicts(opts)),
  calendarSettings: (patch) => { const settings = engine.calendarSettings(plainObject(patch)); calendars.emit('updated'); return settings; },
  googleCancel: () => google.cancel(),
  googleImportClient: async () => {
    const res = await dialog.showOpenDialog(win, { title: t('setup.google.import'), properties: ['openFile'], filters: JSON_FILTERS });
    if (res.canceled || !res.filePaths[0]) return false;
    google.importClient(res.filePaths[0]);
    engine.emit('updated');
    return true;
  },
  appInfo: () => ({ version: app.getVersion(), dataDir: app.getPath('userData') }),
  // The Rukoo account (account/index.js). Passwords stay in main: only their keys leave, and only to the server.
  ...accountsApi,
  accountSetServer: (url) => account.setServer(accountText(url, 2000)),
  accountSignUp: async (input) => {
    const i = plainObject(input);
    const field = accountText(i.invite, 2000);
    const none = { invite: field, workspaceInvite: null, link: null };
    const split = workspaces ? workspaces.manage.splitInvite(field) : none;
    const carried = workspaces && !split.link && accountText(i.join, 2000) ? workspaces.manage.splitInvite(accountText(i.join, 2000)) : none;
    const workspaceInvite = split.workspaceInvite || (!split.invite.trim() ? carried.workspaceInvite : null);
    const res = await accountsApi.accountSignUp({ ...i, invite: split.invite, workspaceInvite });
    const link = split.link || carried.link;
    if (link && workspaces) workspaces.manage.rememberJoin(link);
    return res;
  },
  accountSignIn: async (input) => {
    const i = plainObject(input);
    const res = await accountsApi.accountSignIn(i);
    const join = accountText(i.join, 2000);
    if (join && workspaces) workspaces.manage.rememberJoin(join);
    return res;
  },
  accountChangePassword: (current, next) => account.changePassword(accountText(current, 1000), accountText(next, 1000)),
  accountNewRecoveryKey: (password) => account.newRecoveryKey(accountText(password, 1000)),
  accountSync: () => account.sync(),
  ...serviceRoutes(() => categories, [], { categoriesState: 'state', categoriesPreview: 'preview', categoriesSortAgain: 'sortAgain', categoriesActivity: 'activity' }),
  categoriesSeed: () => { categories.seed(); return categories.state(); },
  categoriesSetEnabled: (on) => categories.setEnabled(on === true),
  categoriesSetUnsure: (id) => categories.setUnsure(accountText(id, 100)),
  categoriesSave: (input) => {
    const i = plainObject(input);
    const optional = (v, max) => (v === null ? null : typeof v === 'string' ? v.slice(0, max) : undefined);
    return categories.saveCategory({ id: accountText(i.id, 100) || null, name: optional(i.name, 100), description: optional(i.description, 1000),
      color: accountText(i.color, 20) || undefined, inbox: typeof i.inbox === 'boolean' ? i.inbox : undefined });
  },
  categoriesRemove: (id) => categories.removeCategory(accountText(id, 100)),
  categoriesSetNotify: (id, on) => categories.setNotify(accountText(id, 100), on === true),
  categoriesReorder: (ids) => categories.reorder((Array.isArray(ids) ? ids : []).slice(0, 50).map((id) => accountText(id, 100))),
  categoriesMove: (ids, category, opts) => categories.move(mailIds(ids), accountText(category, 100), { sender: plainObject(opts).sender === true }),
  categoriesForgetSender: (address) => categories.forgetSender(accountText(address, 320)),
  categoriesSetJev: (input) => {
    const i = plainObject(input);
    return categories.setJev({ on: typeof i.on === 'boolean' ? i.on : undefined, key: i.key === null ? null : accountText(i.key, 500) || undefined });
  },
  bookingState: (opts) => booking.load(refreshOpt(opts)),
  bookingEnable: (input) => booking.enable(plainObject(input)),
  bookingSave: (patch) => booking.save(plainObject(patch)),
  ...serviceRoutes(() => booking, [], { bookingDisable: 'disable', bookingSync: 'sync', bookingTakeover: 'takeover' }),
  bookingCheckHandle: (handle) => booking.checkHandle(accountText(handle, 64)),
  bookingAction: (id, action, opts) => {
    const kind = accountText(action, 20);
    const pattern = kind === 'keep' || kind === 'dismiss' ? /^[A-Za-z0-9_:.@-]{1,120}$/ : /^[A-Za-z0-9_-]{22}$/;
    const o = plainObject(opts);
    const options = { message: typeof o.message === 'string' ? o.message.slice(0, 2000) : undefined, email: o.email === true, notify: o.notify !== false };
    return booking.action(typeof id === 'string' && pattern.test(id) ? id : '', kind, options);
  },
  bookingDetails: (id) => booking.details(typeof id === 'string' && /^[A-Za-z0-9_-]{22}$/.test(id) ? id : ''),
  ...serviceRoutes(() => video, [], { videoState: 'state', videoCancel: 'cancel' }),
  videoConnect: async (id) => { const state = await video.connect(accountText(id, 20)); showWindow(); return state; },
  videoDisconnect: (id) => video.disconnect(accountText(id, 20)),
  videoRoom: (id, input) => {
    const i = plainObject(input);
    return video.setRoom(accountText(id, 20), { on: typeof i.on === 'boolean' ? i.on : undefined, server: typeof i.server === 'string' ? i.server.slice(0, 400) : undefined });
  },
  videoImportClient: async (id) => {
    const service = accountText(id, 20);
    const res = await dialog.showOpenDialog(win, { title: t('settings.video.importTitle', { service: video.name(service) }), properties: ['openFile'], filters: JSON_FILTERS });
    if (res.canceled || !res.filePaths[0]) return video.state();
    return video.importClient(service, res.filePaths[0]);
  },
  accountExport: async () => {
    const options = { title: t('settings.rukoo.export'), defaultPath: path.join(app.getPath('documents'), 'rukoo-account.json'), filters: JSON_FILTERS };
    return saveTo(win, options, () => JSON.stringify(account.exportData(), null, 2), false);
  },
  ...chatApi(() => workspaces)
};
// chatCreateAgent and chatNewAgentKey need the window document that asks, so they become documentApi calls.
function agentRunsService() { if (!agentRuns) throw new Error('unknown'); return agentRuns; }
const agentRunsIpc = runsApi(agentRunsService, { chatCreateAgent: api.chatCreateAgent, chatNewAgentKey: api.chatNewAgentKey, chatRemoveAgent: api.chatRemoveAgent });
delete api.chatCreateAgent;
delete api.chatNewAgentKey;
Object.assign(api, agentRunsIpc.api);
// Documents holding an agent's key, by token "webContents id:pages shown before"; a navigation or crash ends one.
const keyHolders = new Map();
function watchKeyHolder(contents) {
  if (keyHolders.has(contents.id)) return;
  const id = contents.id;
  keyHolders.set(id, { page: 0, gone: false });
  const drop = () => {
    const doc = keyHolders.get(id);
    if (doc) doc.page += 1;
    if (agentRuns) agentRuns.releaseOwner(`${id}:${doc ? doc.page - 1 : 0}`);
  };
  contents.on('did-start-navigation', (details) => { if (details && details.isMainFrame && !details.isSameDocument) drop(); });
  contents.on('render-process-gone', drop);
  contents.once('destroyed', () => { drop(); const doc = keyHolders.get(id); if (doc) doc.gone = true; });
}
function documentOf(event) {
  const contents = event && event.sender;
  const frame = event && event.senderFrame;
  const main = contents && contents.mainFrame;
  if (!contents || !fromMainWindow(contents) || !frame || !main || frame.processId !== main.processId || frame.routingId !== main.routingId) return null;
  watchKeyHolder(contents);
  return `${contents.id}:${keyHolders.get(contents.id).page}`;
}
function documentAlive(owner) {
  const [id, page] = String(owner || '').split(':').map(Number);
  const doc = keyHolders.get(id);
  return Boolean(doc && !doc.gone && doc.page === page && win && !win.isDestroyed() && win.webContents.id === id);
}
async function askAgentRun(q) {
  if (process.env.SEM_HIDDEN) {
    (global.__semAgentRunAsked ||= []).push({ kind: q.kind, message: q.message, detail: q.detail, buttons: q.buttons.map((b) => b.label) });
    const answer = global.__semAgentRunAnswer;
    return q.buttons.some((b) => b.id === answer) ? answer : q.cancel;
  }
  if (!win || win.isDestroyed()) return q.cancel;
  const cancelId = Math.max(0, q.buttons.findIndex((b) => b.id === q.cancel));
  const res = await dialog.showMessageBox(win, { type: 'question', title: 'Rukoo Mail', message: q.message, detail: q.detail, buttons: q.buttons.map((b) => b.label), defaultId: cancelId, cancelId, noLink: true });
  return (q.buttons[res.response] || q.buttons[cancelId]).id;
}
async function saveAgentRunConfig(name) {
  if (process.env.SEM_HIDDEN && global.__semAgentRunSaveTo !== undefined) return takeSaveTo('__semAgentRunSaveTo');
  if (!win || win.isDestroyed()) return null;
  const res = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), name), filters: JSON_FILTERS });
  return res.canceled || !res.filePath ? null : res.filePath;
}
function chatDirectory(ws) {
  try { return workspaces && workspaces.store ? workspaces.store.listMembers(ws) : null; } catch (_) { return null; }
}
// The panel refuses longer text before Send clears the input (TEXT_MAX in src/renderer/agent/pick.js).
const AGENT_TEXT_MAX = 20000;
function requiredId(value, max) { if (typeof value !== 'string' || !value || value.length > max) throw new Error('invalid'); return value; }
const agentId = (value) => requiredId(value, 200);
const agentMailId = (value) => requiredId(value, 4000);
const agentList = (v) => (Array.isArray(v) ? v.slice(0, 50) : []);
function agentHub() { if (!hub) throw new Error('unknown'); return hub; }
function agentMeeting(m) {
  if (!m || typeof m !== 'object' || !isMeetingId(m.id)) return null;
  return { id: m.id, title: accountText(m.title, 300), eventId: accountText(m.eventId, 4000) || null };
}
function agentMessage(m) {
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !m.id) return null;
  const from = m.from && typeof m.from === 'object' ? { name: accountText(m.from.name, 200), address: accountText(m.from.address, 320) } : null;
  return { id: m.id.slice(0, 2000), messageId: accountText(m.messageId, 1000) || null, accountId: accountText(m.accountId, 200) || null, subject: accountText(m.subject, 1000),
    from, date: Number(m.date) || null, unsubscribe: m.unsubscribe === true };
}
Object.assign(api, {
  ...serviceRoutes(agentHub, [], { agentConfig: 'config', agentCopyHermesSetup: 'copyHermesSetup', agentCopyOpenClawSetup: 'copyOpenClawSetup',
    agentPhonePairCancel: 'phonePairCancel', agentList: 'list', agentSkills: 'skillList' }),
  agentUpdateConfig: (patch) => agentHub().updateConfig(plainObject(patch)),
  agentSetSecret: (agent, value) => agentHub().setSecret(agentId(agent), accountText(value, 4000)),
  ...serviceRoutes(agentHub, [agentId], {
    agentTest: 'test', agentRemoveCustom: 'removeCustomAgent', agentCopyCustomSetup: 'copyCustomSetup', agentPhoneUnpair: 'phoneUnpair',
    agentPhoneAllowExport: 'phoneAllowExport', agentGet: 'forPanel', agentDropFile: 'unstageFile', agentStop: 'stop', agentRemove: 'remove'
  }),
  agentStatus: (id) => (id == null ? agentHub().status() : agentHub().agentStatus(agentId(id))),
  agentAddCustom: (preset) => agentHub().addCustomAgent(accountText(preset, 20)),
  agentPhonePair: (opts) => agentHub().phonePairStart({ allowExport: plainObject(opts).allowExport === true }),
  agentFindFor: (ref) => {
    const r = plainObject(ref);
    return agentHub().findFor({ id: accountText(r.id, 2000), messageId: accountText(r.messageId, 1000), accountId: accountText(r.accountId, 200) || null });
  },
  agentRelatedFor: (ref) => {
    const r = plainObject(ref);
    const references = (Array.isArray(r.references) ? r.references : []).slice(-100).map((v) => accountText(v, 1000)).filter(Boolean);
    return agentHub().relatedFor({ id: accountText(r.id, 2000), messageId: accountText(r.messageId, 1000), accountId: accountText(r.accountId, 200) || null,
      inReplyTo: accountText(r.inReplyTo, 1000) || null, references, date: Number(r.date) || null });
  },
  agentContinue: (id, message) => agentHub().continueFrom(agentId(id), agentMessage(message)),
  agentLocate: (ref) => {
    const r = plainObject(ref);
    return agentHub().locate({ id: accountText(r.id, 2000), messageHeader: accountText(r.messageHeader, 1000), accountId: accountText(r.accountId, 200) || null });
  },
  agentCreate: (input) => {
    const i = plainObject(input);
    return agentHub().create({ agent: accountText(i.agent, 20), message: agentMessage(i.message), meeting: agentMeeting(i.meeting), model: accountText(i.model, 300) || null,
      effort: accountText(i.effort, 20) || null, permission: accountText(i.permission, 20) || null });
  },
  agentFindForMeeting: (id) => (isMeetingId(id) ? agentHub().findForMeeting(id) : null),
  agentModels: (agent, options) => agentHub().models(agentId(agent), refreshOpt(options)),
  agentSetChoice: (id, choice) => {
    const c = plainObject(choice);
    const pick = {};
    for (const [key, max] of [['model', 300], ['effort', 20], ['permission', 20]]) if (key in c) pick[key] = accountText(c[key], max) || null;
    return agentHub().setChoice(agentId(id), pick);
  },
  agentSend: (id, input) => {
    const i = plainObject(input);
    return agentHub().send(agentId(id), {
      text: accountText(i.text, AGENT_TEXT_MAX), action: accountText(i.action, 40) || null, display: accountText(i.display, AGENT_TEXT_MAX) || null, skill: accountText(i.skill, 64) || null,
      files: agentList(i.files).map(agentId), emails: agentList(i.emails).map(agentMailId), mode: i.mode === 'steer' || i.mode === 'queue' ? i.mode : null
    });
  },
  agentSendQueued: (id, entryId) => agentHub().sendQueued(agentId(id), agentId(entryId)),
  agentUnqueue: (id, entryId, options) => agentHub().unqueue(agentId(id), agentId(entryId), { restage: plainObject(options).restage === true }),
  // Main's own dialog, so Rukoo reads only what the user picked. room: how many more files the message takes.
  agentPickFiles: async (room) => {
    const res = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], title: t('agent.panel.attach') });
    if (res.canceled) return [];
    return agentHub().stagePaths(res.filePaths, room);
  },
  // A file dropped on the chat or pasted into it. The sandboxed renderer sends its bytes, never a path to open.
  agentAddFile: (input) => {
    const i = plainObject(input);
    if (!(i.data instanceof Uint8Array)) throw new Error('invalid');
    const name = accountText(i.name, 1000);
    const refused = agentHub().refuseFile(name, i.data.byteLength);
    return refused ? { name, error: refused } : agentHub().stageFile(name, Buffer.from(i.data));
  },
  agentOwnSkills: (agent, options) => agentHub().ownSkills(agentId(agent), refreshOpt(options)),
  agentDecide: (id, itemId, choiceId) => agentHub().decide(agentId(id), agentId(itemId), agentId(choiceId)),
  agentView: (state) => agentHub().view(plainObject(state)),
  agentWatch: (id) => agentHub().watch(id == null ? null : agentId(id)),
  agentUiReply: (requestId, ok, result) => agentHub().uiReply(agentId(requestId), ok === true, result === undefined ? null : result),
  agentPanelReady: () => { if (agentGate) agentGate.open(); },
  agentUndo: (id, itemId) => agentHub().undo(agentId(id), agentId(itemId)),
  agentKeepDraft: (composerKey, draftId, was) => agentHub().keepDraft(agentId(composerKey), draftId == null ? null : agentMailId(draftId), was == null ? null : agentMailId(was)),
  agentPatchItem: (id, itemId, patch) => {
    const p = plainObject(patch);
    if (Object.keys(p).length !== 1 || typeof p.undone !== 'boolean') throw new Error('invalid');
    return agentHub().patchItem(agentId(id), agentId(itemId), { undone: p.undone });
  },
  // Links in agent cards may also open an Obsidian note; mail frames keep using openExternal.
  openAgentLink: (url) => { const u = accountText(url, 2000).trim(); if (/^obsidian:\/\/(open|search)\b/i.test(u)) return shell.openExternal(u); return openUrl(u); }
});
const meetingId = (v) => { if (!isMeetingId(v)) throw new Error('invalid'); return v; };
function voiceService() { if (!voice) throw new Error('unknown'); return voice; }
function voiceShareService() { if (!voiceShare) throw new Error('unknown'); return voiceShare; }
// A frame's image as the renderer's CSP takes it (img-src data:), or null for anything but a plain image.
function frameUrl(result) {
  const image = result && result.image;
  if (!image || !/^image\/(jpeg|png|webp)$/.test(image.type) || typeof image.data !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(image.data)) return null;
  return `data:${image.type};base64,${image.data}`;
}
Object.assign(api, {
  voiceState: () => voiceState(),
  voiceCheck: () => { if (voice) voice.bridge.check(); return voiceState(); },
  ...serviceRoutes(voiceService, [], { meetingList: 'list', meetingPull: 'pull' }),
  ...serviceRoutes(voiceService, [meetingId], { meetingGet: 'get', meetingStop: 'stop', meetingDelete: 'delete', meetingRetry: 'retry', meetingPause: 'pause', meetingResume: 'resume', meetingEvents: 'events' }),
  meetingStart: (opts) => {
    const o = plainObject(opts);
    return voiceService().start({ title: accountText(o.title, 300), eventId: accountText(o.eventId, 4000) || null, screen: MEETING_SCREENS.includes(o.screen) ? o.screen : undefined });
  },
  meetingRename: (id, title) => voiceService().rename(meetingId(id), title),
  meetingMark: (id, label) => voiceService().mark(meetingId(id), accountText(label, 200) || null).then(() => true),
  meetingSetEvent: (id, eventId) => voiceService().setEvent(meetingId(id), eventId == null ? null : accountText(eventId, 4000) || null),
  meetingSetSpeaker: (id, speakerId, value) => {
    const v = value === null ? null : plainObject(value);
    return voiceService().setSpeaker(meetingId(id), accountText(speakerId, 100), v && { name: accountText(v.name, 200), address: accountText(v.address, 320) });
  },
  meetingSaveNotes: (id, text, rev) => {
    if (!Number.isInteger(rev) || rev < 0) throw new Error('invalid');
    return voiceService().saveNotes(meetingId(id), typeof text === 'string' ? text : '', rev);
  },
  meetingNotesOther: (id, action) => voiceService().resolveNotes(meetingId(id), action === 'use' ? 'use' : 'dismiss'),
  meetingCorrect: (id, passageId, text) => voiceService().correct(meetingId(id), accountText(passageId, 100), text === null ? null : accountText(text, 20000)),
  meetingFrame: async (id, atMs) => {
    if (!Number.isInteger(atMs) || atMs < 0) throw new Error('invalid');
    const res = await voiceService().frame(meetingId(id), atMs);
    const text = res && res.frame && typeof res.frame.text === 'string' ? res.frame.text : null;
    return { url: frameUrl(res), text, pending: Boolean(res && res.pending === true), inBucket: Boolean(res && res.inBucket === true) };
  },
  meetingKeep: (id, keep) => voiceService().keepMedia(meetingId(id), typeof keep === 'boolean' ? keep : undefined),
  meetingPrefetch: (id) => voiceService().prefetchFrames(meetingId(id)),
  meetingScreen: (id) => voiceService().screenInfo(meetingId(id)),
  meetingScreenSet: (id, screen, monitor = null) => voiceService().setScreen(meetingId(id), screen, typeof monitor === 'string' ? monitor : null),
  meetingScreenSelect: (id, monitor) => {
    if (typeof monitor !== 'string' || !monitor || Array.from(monitor).length > 64) throw new Error('invalid');
    return voiceService().selectMonitor(meetingId(id), monitor);
  },
  meetingClip: async (id, start, end, piece) => {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) throw new Error('invalid');
    const clip = await voiceService().audioClip(meetingId(id), start, end, piece === true);
    return { url: `data:audio/wav;base64,${clip.data}`, start: clip.start, end: clip.end, more: clip.more };
  },
  meetingSplitMic: (id) => voiceService().splitMic(meetingId(id)),
  meetingDiarize: (id, track, force) => voiceService().diarize(meetingId(id), track === 'mic' ? 'mic' : 'call', { force: force === true }),
  meetingSetYou: (id, speakerId) => voiceService().setYou(meetingId(id), accountText(speakerId, 100)),
  meetingJoinMic: (id, joined) => voiceService().joinMic(meetingId(id), joined === true),
  voiceShareSet: (on) => voiceShareService().setShare(on === true),
  voiceShareUse: () => voiceShareService().use()
});
let mailSetupWaiting = false;
const windowApi = {
  dimTitleBar: (sender, scrims) => {
    const w = BrowserWindow.fromWebContents(sender);
    if (!w) return false;
    windowScrims.set(w, Math.max(0, Math.min(Number(scrims) || 0, 10)));
    applyBar(w);
    return true;
  },
  nativeEdit: (sender, action) => { if (['undo', 'redo', 'selectAll', 'copy', 'cut', 'paste', 'pasteAndMatchStyle'].includes(action)) sender[action](); },
  replaceMisspelling: (sender, word) => {
    const found = spelling.get(sender);
    if (!found || typeof word !== 'string' || !found.suggestions.includes(word)) throw new Error('invalid');
    spelling.delete(sender);
    sender.replaceMisspelling(word);
    return true;
  },
  addToDictionary: (sender) => {
    const found = spelling.get(sender);
    if (!found || !found.word) throw new Error('invalid');
    spelling.delete(sender);
    return sender.session.addWordToSpellCheckerDictionary(found.word);
  },
  saveImage: async (sender, src) => {
    const img = await emailImage(src);
    const owner = BrowserWindow.fromWebContents(sender) || win;
    return saveTo(owner, { defaultPath: path.join(app.getPath('downloads'), img.name) }, () => img.content);
  },
  send: async (sender, payload, restore) => {
    const ms = undoSendDelay();
    if (ms > 0 && restore && typeof restore === 'object' && win && !win.isDestroyed()) {
      engine.checkSend(payload);
      // A kept email leaves held.json in the write that lists its queued copy, so it is never listed twice.
      heldSettled(sender, false);
      const { id, until } = outbox.queue({ payload, restore, origin: sender === win.webContents ? 'main' : 'window', ms });
      send('send-queued', { id, ms, until });
      return { queued: id, ms };
    }
    await engine.send(payload);
    heldSettled(sender);
    mailSent(payload);
    return true;
  },
  undoSend: (sender, id) => {
    const entry = outbox.undo(String(id || ''));
    if (!entry) return { late: true };
    if (entry.origin === 'main' && win && !win.isDestroyed() && sender === win.webContents) return { restore: entry.restore };
    openComposeWindow({ ...(entry.restore.opts || {}), restore: entry.restore });
    return { window: true };
  },
  undoNotices: (sender) => (fromMainWindow(sender) ? outbox.resume(UNDO_AFTER_QUIT_MS) : []),
  sendFailures: (sender) => (fromMainWindow(sender) ? refused.waiting() : []),
  claimRefused: (sender, id) => fromMainWindow(sender) && refused.claim(String(id || '')),
  refusedOpened: (sender, id) => { if (!fromMainWindow(sender) || !refused.ack(String(id || ''))) return false; letHeldGo(String(id)); return true; },
  openRefused: (sender, id) => fromMainWindow(sender) && refused.release(String(id || '')),
  composeInit: (sender) => {
    const c = composeWindows.get(sender.id);
    if (process.env.SEM_HIDDEN && process.env.SEM_COMPOSE_HOLD === '1') { global.__semComposeHeld = (global.__semComposeHeld || 0) + 1; return new Promise(() => {}); }
    return c ? c.opts : null;
  },
  composeDraft: (sender, draftId) => { const c = composeWindows.get(sender.id); if (c) c.draftId = draftId ? String(draftId) : null; if (draftId) heldSettled(sender); },
  logRenderer: (sender, entry) => Boolean(diag && diag.fromWindow(fromMainWindow(sender) ? 'main' : 'compose', plainObject(entry))),
  unloadAnswer: (sender, closed) => answered(sender.id, closed === true),
  composeClose: (sender, answered) => { if (answered === true) heldSettled(sender); const w = BrowserWindow.fromWebContents(sender); if (w && w !== win) w.destroy(); },
  composeSetup: (sender) => {
    if (!composeWindows.has(sender.id) || engine.accounts.length) return false;
    mailSetupWaiting = true;
    showWindow();
    send('mail-setup');
    return true;
  },
  takeMailSetup: (sender) => { if (!fromMainWindow(sender) || !mailSetupWaiting) return false; mailSetupWaiting = false; return true; }
};
const documentApi = Object.fromEntries(Object.entries(agentRunsIpc.windowApi).map(([name, fn]) => [name, (event, ...args) => {
  const doc = documentOf(event);
  if (!doc) throw new Error('unknown');
  return fn(doc, ...args);
}]));
// Other codes stay here: Node's ENOSPC or a calendar's 'password' would reach the chat panel as one of the agent's own.
const WINDOW_CODES = new Set(['auth', 'uncertain', 'rebuilt']);
function windowError(err) {
  if (err instanceof VoiceError) return { voice: String(err.code).slice(0, 40), ...(typeof err.meeting === 'string' ? { meeting: err.meeting.slice(0, 100) } : {}), ...(typeof err.reason === 'string' ? { voiceReason: err.reason.slice(0, 40) } : {}) };
  if (err && err.booking === true && typeof err.code === 'string') return typeof err.field === 'string' ? { code: err.code.slice(0, 40), field: err.field.slice(0, 200) } : { code: err.code.slice(0, 40) };
  if (err && err.video === true && typeof err.code === 'string') return { code: err.code.slice(0, 40) };
  if (err && err.chat === true && typeof err.code === 'string') return chatDetails(err);
  if (err instanceof AccountError) return accountDetails(err, String(err.code).slice(0, 40));
  const code = err && WINDOW_CODES.has(err.code) ? err.code : null;
  if (!code) return {};
  return code === 'auth' && typeof err.appPasswordProvider === 'string' ? { code, appPasswordProvider: err.appPasswordProvider } : { code };
}
if (process.env.SEM_HIDDEN) global.__semApi = api;
ipcMain.handle('mail:call', async (event, method, args) => {
  const own = Object.prototype.hasOwnProperty;
  if (!own.call(api, method) && !own.call(windowApi, method) && !own.call(documentApi, method)) return { ok: false, error: `Onbekende actie: ${method}` };
  const started = Date.now();
  try {
    const result = own.call(documentApi, method)
      ? await documentApi[method](event, ...(args || []))
      : own.call(windowApi, method) ? await windowApi[method](event.sender, ...(args || [])) : await api[method](...(args || []));
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err), ...windowError(err) };
  } finally {
    if (process.env.SEM_TRACE) console.log(`[ipc] ${method} ${Date.now() - started}ms`);
  }
});

let menuLanguage = null;
function updateApplicationMenu() {
  if (process.platform !== 'darwin') { Menu.setApplicationMenu(null); return; }
  if (menuLanguage === engine.settings.language) return;
  menuLanguage = engine.settings.language;
  Menu.setApplicationMenu(Menu.buildFromTemplate(macMenu(t, (action) => {
    const focused = BrowserWindow.getFocusedWindow();
    if (focused) focused.webContents.send('mail:event', { type: 'menu-edit', payload: { action } });
  }, (action) => setZoom(nextZoom(engine.settings.zoomLevel, action)))));
}
function createWindow({ hidden = false } = {}) {
  const b = windowState.bounds('main', { width: 1440, height: 920, minWidth: 760, minHeight: 560 });
  badgeShown = null;
  win = newWindow({ width: b.width, height: b.height, ...(Number.isFinite(b.x) ? { x: b.x, y: b.y } : {}), minWidth: 760, minHeight: 560 }, 'Rukoo Mail', false);
  updateApplicationMenu();
  watchWindow(win);
  const returned = () => { syncOnReturn(); if (workspaces) workspaces.setFocused(true); };
  win.on('focus', () => { newSinceFocus.clear(); refreshBadge(); returned(); });
  win.on('show', returned);
  win.on('restore', returned);
  const away = () => { if (workspaces) workspaces.setFocused(false); };
  win.on('blur', away);
  win.on('hide', away);
  win.on('close', (event) => {
    if (quitAsks.has(win.webContents.id)) return event.preventDefault();
    if ((quitting && !quitAsks.size) || (process.platform !== 'darwin' && !engine.settings.closeToTray)) return;
    event.preventDefault();
    win.hide();
  });
  win.on('minimize', () => { if (engine.settings.minimizeToTray) win.hide(); });
  win.on('closed', () => { win = null; if (agentGate) agentGate.close(); refused.letGo(); });
  win.webContents.on('render-process-gone', () => refused.letGo());
  win.webContents.on('did-navigate', () => refused.unclaim());
  win.webContents.on('did-start-navigation', (details) => { if (agentGate && details && details.isMainFrame && !details.isSameDocument) agentGate.close(); });
  if (!process.env.SEM_HIDDEN) windowState.track('main', win);
  reveal(win, b.maximized, hidden);
  if (recoverLater) { whenRenderedAndShown(win, () => { const run = recoverLater; recoverLater = null; if (run) run(); }); }
  win.loadFile(path.join(RENDERER, 'index.html'));
}
const mailtoQueue = new MailtoQueue(openMailto);
mailtoQueue.accept(mailto.fromArgs(process.argv));
app.on('open-url', (event, url) => { if (mailtoQueue.accept(url)) event.preventDefault(); });
const icsQueue = new FileQueue(openIcsFile);
icsQueue.accept(icsFromArgs(process.argv));
app.on('open-file', (event, file) => { if (!/[.]ics$/i.test(String(file || ''))) return; event.preventDefault(); icsQueue.accept(file); });
const inviteFiles = [];
function showInviteFile(token) { inviteFiles.push(token); send('invite-file'); }
function openIcsFile(file) {
  showWindow();
  try { showInviteFile(invitations.openFile(file)); } catch (_) {
    dialog.showMessageBox(win, { type: 'warning', message: t('errors.invite.unreadable'), detail: file, buttons: [t('common.actions.ok')] }).catch(() => {});
  }
}
const isIcs = (a) => invite.isCalendarType(a.contentType) || /[.]ics$/i.test(String(a.filename || ''));
const inviteSource = (source) => ({ id: accountText(plainObject(source).id, 2000) || undefined, file: accountText(plainObject(source).file, 100) || undefined });
app.on('activate', () => { if (engine && windowState) showWindow(); });
app.on('second-instance', (e, argv, workingDirectory) => {
  const link = mailto.fromArgs(argv);
  const file = link ? null : icsFromArgs(argv, workingDirectory);
  if (link) mailtoQueue.accept(link);
  else if (file) icsQueue.accept(file);
  else if (engine && windowState && !(loginItem && loginItem.fromLogin(argv))) showWindow();
});
const voiceLog = (scope, line) => { if (!process.env.SEM_HIDDEN) console.warn(`[voice:${scope}] ${line}`); };
function exposed(hook, value) { if (process.env.SEM_HIDDEN) global[hook] = value; return value; }
app.whenReady().then(() => {
  const dataDir = path.join(app.getPath('userData'), 'data');
  windowState = new WindowState(path.join(app.getPath('userData'), 'window-state.json'));
  logos = new Logos(path.join(app.getPath('userData'), 'logos'), { enabled: !process.env.SEM_HIDDEN || Boolean(process.env.SEM_LOGOS) });
  google = new GoogleAuth({ configPath: path.join(app.getPath('userData'), 'google-oauth.json'), openBrowser: (url) => shell.openExternal(url) });
  diag = exposed('__semDiag', new DiagLog(path.join(dataDir, 'logs')));
  diag.info('app', `start ${app.getVersion()} ${process.platform} ${process.arch}`);
  engine = exposed('__semEngine', new Engine({ dataDir, secrets, google, log: (level, target, message) => diag.write(level, target, message) }).init());
  // Read before anything can be queued and write held.json anew.
  heldBefore = readHeld();
  unsentBefore = readUnsent();
  outbox = exposed('__semOutbox', new Outbox({ send: (payload) => engine.send(payload), sent: (entry) => mailSent(entry.payload, entry.id), failed: waitedMailFailed, changed: writeHeld }));
  engine.on('updated', () => {
    if (process.platform === 'darwin') updateApplicationMenu();
    send('updated');
    modesMaybeChanged();
    const count = badgeCount();
    if (count !== badgeShown) refreshBadge(count); else refreshTray(count);
  });
  engine.on('new-mail', notify);
  calendars = exposed('__semCalendars', new Calendars({ engine }));
  invitations = exposed('__semInvitations', new Invitations({ engine, calendars, dataDir }));
  calendars.on('updated', () => send('calendar'));
  account = exposed('__semAccount', new AccountService({ dataDir, secrets, defaultServer: process.env.RUKOO_ACCOUNT_SERVER || PACKAGE_RUKOO.accountServer || '' }).init());
  account.on('status', (status) => broadcast('account', status));
  account.sync().catch(() => {});
  categories = exposed('__semCategories', new Categories({ engine, account, secrets, dataDir }).init());
  categories.on('changed', () => broadcast('categories', categories.state()));
  categories.on('progress', (activity) => broadcast('categories-progress', activity));
  mailNotices = exposed('__semMailNotices', new MailNotices({ categories, show: showMailNotices }));
  video = exposed('__semVideo', new VideoServices({ dataDir, configDir: app.getPath('userData'), secrets, openBrowser: (url) => shell.openExternal(url) }).init());
  video.on('changed', (s) => broadcast('video', s));
  booking = exposed('__semBooking', new Booking({ account, calendars, engine, secrets, video, dataDir, notify: showBookingNotification }).init());
  booking.on('state', (s) => broadcast('booking', s));
  account.beforeDelete = () => booking.disableForDelete();
  const autoInfo = !process.env.SEM_HIDDEN || Boolean(process.env.RUKOO_ACCOUNT_SERVER);
  workspaces = exposed('__semChat', new WorkspaceService({ account, dataDir, settings: () => engine.settings, timing: chatTiming(process.env), host: chatHost,
    chatHidden: () => modeOff('chat'), autoInfo }).init());
  protocol.handle(CHAT_FILE_SCHEME, serveChatFile);
  exposed('__semChatOpen', (open) => openChatNotice(open));
  workspaces.on('event', (payload) => { send('chat', payload); if (payload && payload.kind === 'state') modesMaybeChanged(); });
  modesMaybeChanged();
  workspaces.on('notify', showChatNotification);
  workspaces.on('unnotify', closeChatNotification);
  powerMonitor.on('resume', () => workspaces && workspaces.nudge('resume'));
  powerMonitor.on('unlock-screen', () => workspaces && workspaces.nudge('resume'));
  reminders = exposed('__semReminders', new ReminderRunner({ calendars, engine, dataDir, notify: showReminders, powerMonitor }));
  reminders.start();
  const repo = (process.env.SEM_HIDDEN || process.env.SEM_DATA_DIR) && !process.env.RUKOO_RELEASES_URL ? null : PACKAGE_RUKOO.releases;
  const channel = () => channelFor(engine.settings.updateChannel, app.getVersion());
  updates = exposed('__semUpdates', new UpdateChecker({ current: app.getVersion(), repo, url: process.env.RUKOO_RELEASES_URL, enabled: () => engine.settings.checkUpdates !== false, channel }).start());
  installer = exposed('__semInstaller', new UpdateInstaller({ kind: process.env.SEM_HIDDEN ? null : installKind({ packaged: app.isPackaged }) }));
  updates.on('changed', () => broadcast('updates', updatesState()));
  updates.on('checked', (state) => installer.download(state.available).catch(() => {}));
  installer.on('changed', () => broadcast('updates', updatesState()));
  loginItem = exposed('__semLoginItem', makeLoginItem());
  startHidden = loginItem.fromLogin(process.argv, { first: true }) && (engine.accounts.length > 0 || account.signedIn);
  // Before the hub, whose meeting tools use it, and before the first window, which it may have to hide.
  const hide = () => engine.settings.meetingHideWindow !== false;
  voice = exposed('__semVoice', new VoiceService({ dataDir, discovery: bridgePathHere(process.env), appVersion: app.getVersion(), calendars, hide, protect: protectWindows, log: voiceLog }).init());
  voiceShare = exposed('__semVoiceShare', new VoiceShare({ account, voice, dataDir, log: voiceLog }).init());
  voiceShare.on('changed', () => send('meeting', { kind: 'state', state: voiceState() }));
  voice.on('state', () => send('meeting', { kind: 'state', state: voiceState() }));
  voice.on('meeting', (payload) => send('meeting', payload));
  hub = exposed('__semAgents', new AgentHub({
    engine, dataDir, secrets,
    deps: {
      calendars, calendarFree: (opts) => freeTime(calendars, engine.settings, booking ? booking.hours() : null, opts), bookingHours: () => (booking ? booking.hours() : null),
      bookingLink: () => (booking ? booking.link() : null), voice, unsubscribe: (id) => api.unsubscribe(id), openMailto: (url) => openUrl(url), appVersion: app.getVersion(), clipboard,
      idleSeconds: () => powerMonitor.getSystemIdleTime(), hasWindow: () => Boolean(win && !win.isDestroyed()), workspace: path.join(app.getPath('userData'), 'agent-workspace'),
      skills: { bundled: path.join(app.getAppPath(), 'skills'), user: path.join(app.getPath('userData'), 'skills') }
    }
  }));
  agentGate = new PanelGate((payload) => send('agent', payload));
  hub.on('event', (payload) => agentGate.event(payload));
  hub.start().catch((err) => console.error('[agents] start failed:', err));
  agentRuns = exposed('__semAgentRuns', new AgentRuns({
    dataDir, secrets, canKeep: () => secrets.available(), account, backendFor: (use) => runBackend(hub.cfg, use), exportFor: (use) => exportBackend(hub.cfg, use),
    agentExists: (ws, agent) => workspaces.manage.agents(ws).then((res) => res.agents.some((a) => a.id === agent), () => null), ask: askAgentRun, saveTo: saveAgentRunConfig,
    memberName: (ws, member) => { const found = (chatDirectory(ws) || []).find((m) => m && m.id === member); return found && typeof found.name === 'string' ? found.name : ''; },
    ownerAlive: documentAlive, readPdf: (bytes, opts) => hub.pdf.read(bytes, opts), log: (level, message) => diag.write(level, 'agent-runs', message)
  }).init());
  agentRuns.on('changed', (state) => send('agent-runs', state));
  workspaces.on('event', (e) => {
    if (e && e.kind === 'removed') agentRuns.forgetWorkspace(e.ws);
    if (e && e.kind === 'directory' && e.members === true) agentRuns.reconcile(e.ws, chatDirectory(e.ws), { complete: true });
  });
  hub.on('settings', () => agentRuns.settingsChanged());
  powerMonitor.on('resume', () => agentRuns.resume());
  nativeTheme.on('updated', () => { applyTheme(); broadcast('theme'); });
  applyTheme();
  const recover = () => { reopenUnsent(); reopenHeld(); };
  if (startHidden) recoverLater = recover;
  createWindow({ hidden: startHidden });
  // After the main window shows, so the compose window comes up in front of it.
  win.once('ready-to-show', () => { mailtoQueue.start(); icsQueue.start(); if (!startHidden) recover(); });
  refreshMailClient().catch(() => {});
  updateTray();
  scheduleSync();
  engine.syncAll().catch(() => {});
  calendars.syncAll().catch(() => {});
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin' && (quitting || !engine || !engine.settings.closeToTray)) app.quit(); });
function askQuitWithHeldMail() {
  if (quitAsked || !outbox) return true;
  const answer = askBeforeQuit(outbox, (count) => {
    if (process.env.SEM_HIDDEN) { global.__semQuitAsked = (global.__semQuitAsked || 0) + 1; return global.__semQuitAnswer || 0; }
    const parent = win && !win.isDestroyed() && win.isVisible() ? win : null;
    const buttons = [t('composer.undoSend.quitSend'), t('composer.undoSend.quitStay')];
    const message = t('composer.undoSend.quitTitle', { count });
    return dialog.showMessageBoxSync(parent, { type: 'question', title: 'Rukoo Mail', message, detail: t('composer.undoSend.quitHelp'), buttons, defaultId: 0, cancelId: 1 });
  });
  if (answer === 'stay') { cancelQuit(); showWindow(); send('send-paused'); return false; }
  if (answer === 'send') quitAsked = true;
  return true;
}
app.on('before-quit', (event) => {
  if (!askQuitWithHeldMail()) return event.preventDefault();
  quitting = true;
  quitAsks.clear();
  clearInterval(syncTimer);
  if (engine) engine.flush();
  if (calendars) calendars.flush();
});
app.on('will-quit', closeServices);
app.on('will-quit', destroyTray);
// Synchronous, before the agents' wait. Never meeting.stop: Voice keeps recording when Rukoo quits.
app.on('will-quit', () => { if (voiceShare) voiceShare.close(); if (voice) voice.close(); });
// An agent process kill only finishes while Rukoo runs and Clark's runs need a stop request, so the quit waits once.
const QUIT_WAIT = 5000;
let agentsClosing = null;
function closeAgents() { if (!agentsClosing) agentsClosing = hub.dispose().catch(() => {}); return agentsClosing; }
const SEND_QUIT_WAIT = 30000;
let quitWaited = false;
let quitSending = false;
const AGENT_RUNS_QUIT_WAIT = 7000;
app.on('will-quit', (event) => {
  if (quitSending) return event.preventDefault();
  const batches = engine ? engine.stopBatches() : null;
  if (quitWaited || (!hub && !(outbox && outbox.size) && !unsent.length && !batches && !(agentRuns && agentRuns.busy()))) return;
  quitWaited = true;
  event.preventDefault();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const sending = Boolean(outbox && outbox.size);
  quitSending = sending;
  const mail = (sending ? Promise.race([outbox.flush(), wait(SEND_QUIT_WAIT)]) : Promise.resolve()).then(() => { keepUnsent(); if (sending) engine.flush(); quitSending = false; });
  const agents = hub ? Promise.race([closeAgents(), wait(QUIT_WAIT)]) : null;
  const runners = agentRuns ? Promise.race([agentRuns.close(), wait(AGENT_RUNS_QUIT_WAIT)]) : null;
  const moves = batches ? Promise.race([batches, wait(QUIT_WAIT)]).then(() => engine.flush()) : null;
  // app.quit() after a prevented will-quit doesn't finish quitting. An update installs only while still on offer.
  Promise.all([mail, agents, runners, moves]).finally(() => {
    const offered = updates && updates.available;
    if (installer && offered && installer.version === offered.version && (restartForUpdate || engine.settings.checkUpdates !== false)) installer.install({ restart: restartForUpdate });
    app.exit(0);
  });
});
