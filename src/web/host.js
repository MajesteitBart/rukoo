'use strict';
// window.mail in the browser: it exists synchronously, and each call waits for the account and the chat engine to start.
const { plainObject, accountText, chatNoticeTarget, chatDetails, accountDetails, safeUrl } = require('../main/window-values');
const { chatApi } = require('../main/workspaces/ipc');
const { chatTiming, blankState, isAvailable } = require('../main/workspaces');
const { inviteLink, parseInviteLink, sameServers, splitInvite } = require('../main/workspaces/wire');
const { AccountError } = require('./account/client');
const { createAccountService, ERRORS, SESSION_KEY } = require('./account/service');
const { createArgon2 } = require('./account/argon2');
const { createWebEngine } = require('./engine');
const { createJoin } = require('./join');
const { createWebFiles, PICKED } = require('./files');
const { VIEW_SCHEME, VIEW_TYPES } = require('../main/workspaces/files');
const vfs = require('./engine/shims/vfs');
const { SETTINGS_KEY, firstLanguage } = require('./language');
// Each tab's count of unsent chat messages, { tag, count }, under this prefix and the tab's id: tabs share the session.
const UNSENT_PREFIX = 'rukoo.web.unsent.';
const NOTIFY_KEY = 'rukoo.web.notifications';
const THEMES = ['system', 'light', 'dark'];
const UNAVAILABLE = 'Not available in the browser';
const FILE_CACHE_MAX = 256 * 1024 * 1024;
const VIEW_LINK = new RegExp(`^${VIEW_SCHEME}://view/([A-Za-z0-9_-]{1,64})$`);
// Chromium before 130 reads no host in a URL of an unknown scheme, so files.js serve() can't read a view link's token.
const standardUrls = (() => { try { return new URL(`${VIEW_SCHEME}://view/x`).hostname === 'view'; } catch (_) { return false; } })();
function storageOf(page, name) { try { return page[name] || null; } catch (_) { return null; } }
// <meta name="rukoo-server"> (another address of the same server, which sends no CORS headers), else the page's origin.
function serverAddress(doc, location) {
  let meta = null;
  try { meta = doc && typeof doc.querySelector === 'function' ? doc.querySelector('meta[name="rukoo-server"]') : null; } catch (_) { meta = null; }
  const content = meta ? (typeof meta.getAttribute === 'function' ? meta.getAttribute('content') : meta.content) : '';
  return String(content || '').trim() || String((location && location.origin) || '');
}
// Chromium on Android has Notification, but only a service worker may show one; Firefox learns it at the first alert.
function serviceWorkerOnly(navigator) {
  const ua = String((navigator && navigator.userAgent) || ''); const data = navigator && navigator.userAgentData;
  return Boolean(((data && data.platform === 'Android') || /Android/.test(ua)) && !/Firefox\//.test(ua));
}
function storedKeys(storage) {
  const keys = []; try { for (let i = 0; i < storage.length; i++) keys.push(storage.key(i)); } catch (_) {}
  return keys.filter((key) => typeof key === 'string');
}
function createHost(page) {
  const { document: doc, location, RukooI18n: i18n } = page; const log = page.console || console;
  const clone = typeof page.structuredClone === 'function' ? (v) => page.structuredClone(v) : (v) => v;
  const later = typeof page.queueMicrotask === 'function' ? (fn) => page.queueMicrotask(fn) : (fn) => Promise.resolve().then(fn);
  const local = storageOf(page, 'localStorage'); const t = (key, params) => i18n.t(key, params);
  const test = page.__rukooWebTest && typeof page.__rukooWebTest === 'object' ? page.__rukooWebTest : null; const listeners = new Set();
  const report = (err) => (typeof page.reportError === 'function' ? page.reportError(err) : log.error(err));
  function emit(type, payload) {
    let event; try { event = { type, payload: clone(payload) }; } catch (err) { log.error(`[web] the ${type} event could not be copied`, err); return; }
    later(() => [...listeners].forEach((entry) => { try { entry.fn(event); } catch (err) { report(err); } }));
  }
  const firstVisit = firstLanguage(page.navigator);
  function normalize(s) {
    const v = plainObject(s); const language = i18n.normalizeLanguage(typeof v.language === 'string' ? v.language : firstVisit);
    return { language, theme: THEMES.includes(v.theme) ? v.theme : 'system', chatNotifications: v.chatNotifications !== false };
  }
  function readSettings() { try { return normalize(JSON.parse((local && local.getItem(SETTINGS_KEY)) || 'null')); } catch (_) { return normalize(null); } }
  function saveSettings() { try { if (local) local.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) {} }
  let settings = readSettings(); i18n.setLanguage(settings.language);
  const server = serverAddress(doc, location); const script = doc && doc.currentScript && doc.currentScript.src ? doc.currentScript.src : null;
  const account = createAccountService({ server, fetch: (input, init) => page.fetch(input, init), storage: local, subtle: page.crypto && page.crypto.subtle,
    argon2: createArgon2({ Worker: page.Worker, url: script ? new URL('argon2-worker.js', script).href : 'web/argon2-worker.js' }),
    t, language: () => i18n.getLanguage() });
  const join = createJoin({ location, history: page.history, storage: storageOf(page, 'sessionStorage'), server: location && location.origin });
  const webFiles = createWebFiles(page, { log });
  let engine = null; let engineError = null;
  const offline = chatApi(() => null); const chat = () => (engine ? engine.chatApi : offline);
  const tabId = (() => {
    const bytes = new Uint8Array(8);
    try { page.crypto.getRandomValues(bytes); } catch (_) { for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256); }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  })();
  const unsentKey = UNSENT_PREFIX + tabId; let published = null;
  function publishUnsent(count) {
    const tag = account.sessionTag; const n = Number.isSafeInteger(count) && count > 0 && tag ? count : 0;
    const text = n ? JSON.stringify({ tag, count: n }) : null; if (text === published) return;
    published = text; try { if (local && text) local.setItem(unsentKey, text); else if (local) local.removeItem(unsentKey); } catch (_) {}
  }
  function unsentElsewhere() {
    const tag = account.sessionTag; if (!local || !tag) return 0;
    let sum = 0;
    for (const key of storedKeys(local)) {
      if (!key.startsWith(UNSENT_PREFIX) || key === unsentKey) continue;
      let v = null; try { v = JSON.parse(local.getItem(key)); } catch (_) {}
      if (v && v.tag === tag && Number.isSafeInteger(v.count) && v.count > 0) sum += Math.min(v.count, 10000);
    }
    return sum;
  }
  function dropUnsentOf(tag) {
    if (!local || !tag) return;
    for (const key of storedKeys(local)) {
      if (!key.startsWith(UNSENT_PREFIX)) continue;
      try {
        const v = JSON.parse(local.getItem(key)); if (!v || v.tag === tag) local.removeItem(key);
      } catch (_) { try { local.removeItem(key); } catch (__) {} }
    }
    if (published && published.includes(JSON.stringify(tag))) published = null;
  }
  // A session ended without this tab asking (another tab, a 401) takes the engine's unsent messages; after its own sign-out,
  // only those queued after its confirmation count.
  const endingHere = new Map();
  let lostElsewhere = 0; let statusTag = null;
  // Registered before the engine's own 'status' listener, so the engine still holds the old cache here.
  account.on('status', (status) => {
    const tag = status && status.signedIn ? account.sessionTag : null;
    if (statusTag && tag !== statusTag) {
      webFiles.dropPicked();
      const own = engine ? endingHere.get(statusTag) : null; const n = engine && !own ? engine.unsent() : 0;
      if (own) own.took = engine.unsentIds();
      else if (n > 0) lostElsewhere += n;
    }
    statusTag = tag; emit('account', { ...status, invitation: Boolean(join.peek()), session: tag });
  });
  account.on('ended', (ended) => { const own = endingHere.get(ended.tag); if (own) own.ended = true; });
  account.on('info', () => { if (!engine && engineError !== null) emit('chat', { kind: 'state', state: webState(blankState()) }); });
  // The page's invitation, rebuilt for the account server, as the pending join unless one waits; link: one the sign-up named.
  function offerJoin(link = null) {
    if (!engine) return;
    try {
      const manage = engine.svc.manage; const status = account.status();
      if (!status.signedIn || !account.sessionTag) return;
      const stored = link ? null : join.peek(); if (!link && (!stored || manage.pendingJoin())) return;
      manage.rememberJoin(link || inviteLink(status.server, stored.workspace, stored.secret));
    } catch (err) { log.error('[web] the invitation could not wait for the Join dialog', err); }
  }
  function joined(input) {
    const stored = join.peek(); if (!stored) return;
    try { if (parseInviteLink(String(plainObject(input).link || '')).secret === stored.secret) dropInvitation(); } catch (_) {}
  }
  // Files at another origin (/v1/info workspace.files.origin) are out of the page's reach: no CORS, and its policy.
  function filesElsewhere() {
    let info = null; try { info = engine ? engine.svc.filesInfo() : null; } catch (_) { info = null; }
    return Boolean(info && info.origin && location && location.origin && info.origin !== location.origin);
  }
  function needFiles() {
    if (!filesElsewhere()) return;
    let host = ''; try { host = new URL(account.status().server).host; } catch (_) { host = ''; }
    let message; try { message = t('chat.errors.webFilesElsewhere', { host }); } catch (_) { message = 'Files are kept at another address'; }
    throw Object.assign(new Error(message), { chat: true, code: 'files_web' });
  }
  function webState(state) {
    if (!state || typeof state !== 'object') return state;
    const out = { ...state, invitation: Boolean(join.peek()) };
    if (Array.isArray(state.capabilities) && state.capabilities.includes('files') && filesElsewhere()) out.capabilities = state.capabilities.filter((c) => c !== 'files');
    if (lostElsewhere > 0) Object.assign(out, { lostUnsent: (Number(state.lostUnsent) || 0) + lostElsewhere, lostUnsentElsewhere: lostElsewhere });
    if (engineError !== null) Object.assign(out, { engineFailed: isAvailable(account.status().info), engineError });
    return out;
  }
  function sendState() {
    try { emit('chat', { kind: 'state', state: webState(engine.svc.state()) }); } catch (err) { log.error('[web] the chat state could not be sent', err); }
  }
  function dropInvitation() { if (!join.peek()) return; join.clear(); if (engine) sendState(); }
  const pageFocused = () => !doc || (doc.visibilityState !== 'hidden' && (typeof doc.hasFocus !== 'function' || doc.hasFocus()));
  // A failed construction is learnt at the first alert (probing would show one) and remembered for later visits.
  let notifyRefused = serviceWorkerOnly(page.navigator);
  try { notifyRefused = notifyRefused || Boolean(local && local.getItem(NOTIFY_KEY) === 'unsupported'); } catch (_) {}
  const notifySupported = () => typeof page.Notification === 'function' && !notifyRefused;
  const notices = new Map();
  function dropNotice(key) { const n = notices.get(key); if (n) { notices.delete(key); try { n.close(); } catch (_) {} } }
  function openChatNotice(open) {
    const payload = chatNoticeTarget(open); try { page.focus(); } catch (_) {}
    if (payload.ws && payload.conversation) emit('chat', payload);
  }
  function showChatNotification(notice) {
    const { id, title, body, open } = plainObject(notice); const key = String(id || '').slice(0, 200);
    if (pageFocused()) {
      const target = chatNoticeTarget(open);
      return emit('chat-toast', { id: key, body: String(body || '').slice(0, 200), open: target.ws && target.conversation ? target : null });
    }
    const N = page.Notification; if (!settings.chatNotifications || !notifySupported() || N.permission !== 'granted') return;
    closeChatNotification(id); let n; // tag: another tab's notification of the same alert is replaced.
    try {
      n = new N(String(title || '').slice(0, 200), { body: String(body || '').slice(0, 400), tag: key, silent: false });
    } catch (err) {
      log.warn('[web] chat notification not shown', err);
      if (!err || err.name !== 'TypeError') return; // "Illegal constructor": only a service worker may show one here.
      notifyRefused = true; try { if (local) local.setItem(NOTIFY_KEY, 'unsupported'); } catch (_) {}
      return;
    }
    notices.set(key, n); const drop = () => { if (notices.get(key) === n) notices.delete(key); };
    n.onclick = () => { drop(); try { n.close(); } catch (_) {} openChatNotice(open); };
    n.onclose = drop; n.onerror = drop;
  }
  function closeChatNotification(id) { const key = String(id || '').slice(0, 200); emit('chat-toast-hide', key); dropNotice(key); }
  const files = () => engine && engine.svc.files;
  // files.js may stage a picked path for ten minutes (PICK_TTL), and a staged file reads it until it leaves the tray.
  function pickedInUse(name) {
    if (!files()) return false;
    const until = files().picked.get(name); if (until && until >= engine.svc.now()) return true;
    for (const e of files().staged.values()) if (e.path === name) return true;
    return false;
  }
  // A picked file changed on disk fails as 'network' (ERR_UPLOAD_FILE_CHANGED) and would fail a Retry too: once unreadable, it becomes 'unreadable'.
  const lookedAt = new WeakSet();
  function checkFailedPicks(list) {
    const owner = files(); if (!owner || !Array.isArray(list)) return;
    for (const s of list) {
      const entry = s && owner.staged.get(s.stage); if (!entry) continue;
      if (entry.state !== 'failed') { lookedAt.delete(entry); continue; }
      if (entry.error !== 'network' || lookedAt.has(entry) || typeof entry.path !== 'string' || !entry.path.startsWith(`${PICKED}/`)) continue;
      lookedAt.add(entry);
      webFiles.readable(entry.path).then((ok) => {
        if (ok || entry.gone || owner.staged.get(entry.stage) !== entry || entry.state !== 'failed' || entry.error !== 'network') return;
        entry.error = 'unreadable'; owner.emit(entry);
      });
    }
  }
  // The page goes for good: tray files' reservations would count against the upload limits for an hour, so they go.
  function releaseStaged() {
    if (!files()) return;
    for (const e of files().staged.values()) {
      if (!e.file) continue;
      account.workspaceCall('DELETE', `/v1/workspaces/${e.ws}/conversations/${e.conversation}/uploads/${e.file}`, undefined, { keepalive: true }).catch(() => {});
    }
  }
  function onEvent(payload) {
    if (webFiles.views()) checkViewsSoon();
    if (payload && payload.kind === 'state' && payload.state) {
      publishUnsent(payload.state.unsent);
      return emit('chat', { ...payload, state: webState(payload.state) });
    }
    if (payload && payload.kind === 'staged') { webFiles.prunePicked(pickedInUse); checkFailedPicks(payload.staged); }
    emit('chat', payload);
  }
  let timing = { fileCacheMax: FILE_CACHE_MAX };
  if (test && test.chatFast === true) timing = { ...timing, ...chatTiming({ SEM_HIDDEN: '1', SEM_CHAT_FAST: '1' }) };
  if (test && test.timing && typeof test.timing === 'object') timing = { ...timing, ...test.timing };
  const ready = (async () => {
    try { await account.init(); } catch (err) { log.error('[web] the Rukoo account could not start', err); }
    try {
      engine = await createWebEngine({ account, settings: () => settings, onEvent, onNotify: showChatNotification, onUnnotify: closeChatNotification,
        timing, host: webFiles.host });
    } catch (err) {
      engineError = String((err && err.message) || err || 'unknown').slice(0, 500);
      log.error('[web] team chat could not start', err); return;
    }
    engine.setFocused(pageFocused()); publishUnsent(engine.unsent());
    offerJoin();
  })();
  const methods = {};
  for (const name of Object.keys(offline)) methods[name] = (...args) => chat()[name](...args);
  const afterwards = (run, fn) => async (...args) => { const res = await run(...args); fn(...args); return res; };
  methods.chatState = async (...args) => {
    const state = webState(await chat().chatState(...args));
    return state && typeof state === 'object' ? { ...state, unsentElsewhere: unsentElsewhere() } : state;
  };
  for (const name of ['chatPickFiles', 'chatStage']) { const run = methods[name]; methods[name] = (...args) => { needFiles(); return run(...args); }; }
  methods.chatPickFiles = afterwards(methods.chatPickFiles, () => webFiles.prunePicked(pickedInUse));
  methods.webLostUnsentShown = (count) => {
    if (Number.isSafeInteger(count) && count > 0) lostElsewhere -= Math.min(count, lostElsewhere); return lostElsewhere;
  };
  // 'view': a blob: URL per rukoo-chat-file: link, valid while serve() answers it. 'open': a viewable image opens in a tab, anything else
  // downloads. 'download' or 'tab' replace true, so no "Saved" toast doubles the browser's own.
  methods.chatFile = async (ws, c, file, action, ...rest) => {
    needFiles(); if (action === 'open') return openFile(ws, c, file);
    const res = await chat().chatFile(ws, c, file, action, ...rest);
    if (action !== 'view') return res === true ? 'download' : res;
    const link = res && typeof res.url === 'string' ? res.url : ''; const token = VIEW_LINK.exec(link);
    const hit = token ? servedView(link) : null; const url = hit ? webFiles.viewUrl(token[1], hit.path, hit.type) : null;
    checkViewsSoon(); return { url };
  };
  async function openFile(ws, c, file) {
    const res = await chat().chatFile(ws, c, file, 'view'); checkViewsSoon();
    const hit = res && typeof res.url === 'string' ? servedView(res.url) : null;
    if (hit && VIEW_TYPES.has(hit.type) && webFiles.openTab(hit.path, hit.type)) return 'tab';
    const saved = await chat().chatFile(ws, c, file, 'save'); return saved === true ? 'download' : saved;
  }
  methods.chatJoin = afterwards(methods.chatJoin, (input) => joined(input));
  methods.webForgetInvitation = (link) => {
    const stored = join.peek(); if (!stored) return false;
    try { if (parseInviteLink(String(link || '')).secret !== stored.secret) return false; } catch (_) { return false; }
    dropInvitation(); return true;
  };
  // files.js serve(link), or its checks on the token where the URL parser reads no host in the link.
  function servedView(link) {
    const svc = engine && engine.svc; if (!svc || !svc.files) return null;
    if (standardUrls) return svc.files.serve(link);
    const m = VIEW_LINK.exec(link); const v = m ? svc.files.views.get(m[1]) : null;
    if (!v || v.epoch !== svc.epoch || !svc.store) return null;
    const row = svc.store.getCachedFile(v.ws, v.file);
    if (!row || row.room !== v.room || row.sha256 !== v.sha256 || !vfs.get(v.path)) return null;
    return { path: v.path, type: VIEW_TYPES.has(v.type) ? v.type : 'application/octet-stream', name: v.name };
  }
  // Once the change has run its course: a removal's events come before files.js drops the files' rows.
  let viewCheck = false;
  function checkViewsSoon() {
    if (viewCheck) return; viewCheck = true;
    later(() => { viewCheck = false; webFiles.checkViews((token) => Boolean(servedView(`${VIEW_SCHEME}://view/${token}`))); });
  }
  methods.accountStatus = async () => {
    const status = await account.accountStatus();
    return { ...status, invitation: Boolean(join.peek()), session: status.signedIn ? account.sessionTag : null };
  };
  methods.accountServerInfo = () => account.accountServerInfo();
  // An empty invite field takes the page's invitation, which an invite-only server accepts in place of a code.
  methods.accountSignUp = async (input) => {
    const i = plainObject(input); const field = accountText(i.invite, 2000);
    const split = engine ? engine.svc.manage.splitInvite(field) : splitInvite(field, sameServers(account.status().server));
    const stored = !split.link && !split.invite.trim() ? join.peek() : null;
    const workspaceInvite = stored ? { workspace: stored.workspace, invite: stored.secret } : split.workspaceInvite;
    const res = await account.accountSignUp({
      email: accountText(i.email, 320), password: accountText(i.password, 1000), invite: accountText(split.invite, 200),
      workspaceInvite: workspaceInvite || undefined, emailCode: accountText(i.emailCode, 200) });
    offerJoin(split.link); return res;
  };
  methods.accountEmailCode = (input) => account.accountEmailCode(input);
  for (const method of ['accountSignIn', 'accountRecover']) methods[method] = afterwards((input) => account[method](input), () => offerJoin());
  // The sign-out and delete dialogs name their account: another tab may have signed in to another one meanwhile.
  function sameAccount(expect) {
    const email = expect && typeof expect === 'object' ? expect.email : null; const status = account.status();
    if (typeof email === 'string' && status.signedIn && status.email !== email) throw new AccountError('account_changed', 0, 'account_changed');
  }
  async function endHere(fn) {
    const tag = account.sessionTag; let own = tag ? endingHere.get(tag) : null;
    if (tag && !own) { own = { runs: 0, warned: new Set(), took: null, ended: false }; endingHere.set(tag, own); }
    if (own) own.runs += 1;
    if (own && engine) for (const id of engine.unsentIds()) own.warned.add(id);
    try {
      const res = await fn(); dropInvitation();
      dropUnsentOf(tag); return res;
    } finally { if (own && --own.runs === 0) settleEnding(tag, own); }
  }
  function settleEnding(tag, own) {
    endingHere.delete(tag); if (!own.took || !engine) return;
    const lost = own.ended ? own.took.filter((id) => !own.warned.has(id)).length : own.took.length;
    if (lost <= 0) return;
    lostElsewhere += lost; sendState();
  }
  methods.accountSignOut = async (expect) => {
    sameAccount(expect); const res = await endHere(() => account.accountSignOut());
    if (res && res.signedIn) throw new AccountError('account_changed', 0, 'account_changed');
    return res;
  };
  methods.accountDetails = () => account.accountDetails();
  methods.accountRemoveDevice = (id) => account.accountRemoveDevice(id);
  methods.accountDelete = async (password, expect) => { sameAccount(expect); return endHere(() => account.accountDelete(password)); };
  methods.state = () => ({ accounts: [], settings: { ...settings }, providers: [], googleAvailable: false, demoEmail: null, web: true });
  function settingsApplied(changed) {
    if (changed('theme')) emit('theme');
    if (changed('language')) { i18n.setLanguage(settings.language); emit('language'); }
    if (changed('chatNotifications') && engine) engine.settingsChanged();
  }
  methods.updateSettings = (patch) => {
    const p = plainObject(patch); const next = { ...settings };
    for (const key of ['language', 'theme', 'chatNotifications']) if (Object.hasOwn(p, key)) next[key] = p[key];
    settings = normalize(next); saveSettings();
    settingsApplied((key) => Object.hasOwn(p, key));
    return { ...settings };
  };
  methods.setZoom = () => null; methods.setBadge = () => null;
  methods.logRenderer = (entry) => {
    const e = plainObject(entry); log.debug(`[renderer] ${accountText(e.kind, 40)}: ${accountText(e.message, 2000)}`);
    return null;
  };
  methods.toastMain = (message) => { emit('toast', String(message || '').slice(0, 200)); };
  methods.openExternal = (url) => { if (safeUrl(url)) page.open(String(url), '_blank', 'noopener,noreferrer'); };
  methods.updatesOpen = () => { location.reload(); };
  methods.notificationState = () => (notifySupported() ? { supported: true, permission: String(page.Notification.permission || 'default') }
    : { supported: false, permission: 'unsupported' });
  function unavailable() { try { return t('web.unavailable'); } catch (_) { return UNAVAILABLE; } }
  const accountCode = (err) => (ERRORS.has(err.code) ? err.code : 'server');
  function accountMessage(err) { const known = accountCode(err); try { return t(`account.errors.${known}`); } catch (_) { return err.message || known; } }
  function answerError(err) {
    if (err && err.chat === true && typeof err.code === 'string') return { ok: false, error: (err && err.message) || String(err), ...chatDetails(err) };
    if (err instanceof AccountError) return { ok: false, error: accountMessage(err), ...accountDetails(err, accountCode(err)) };
    return { ok: false, error: (err && err.message) || String(err) };
  }
  async function invoke(method, ...args) {
    const name = String(method);
    if (!Object.hasOwn(methods, name)) { log.warn(`[web] window.mail.${name} is not available in the browser`); return { ok: false, error: unavailable() }; }
    const input = clone(args); await ready;
    try { return { ok: true, result: clone(await methods[name](...input)) }; } catch (err) { return answerError(err); }
  }
  const mail = Object.freeze({
    platform: 'web',
    async call(method, ...args) { const res = await invoke(method, ...args); if (!res.ok) throw new Error(res.error); return res.result; },
    invoke,
    on(listener) {
      if (typeof listener !== 'function') return () => {};
      const entry = { fn: listener }; listeners.add(entry);
      return () => listeners.delete(entry);
    },
    pathForFile() { return ''; }
  });
  const on = (target, type, fn) => { if (target && typeof target.addEventListener === 'function') target.addEventListener(type, fn); };
  on(page, 'focus', () => { if (engine) engine.setFocused(!doc || doc.visibilityState !== 'hidden'); });
  on(page, 'blur', () => { if (engine) engine.setFocused(false); });
  on(doc, 'visibilitychange', () => {
    if (engine) engine.setFocused(pageFocused());
    if (engine && doc.visibilityState !== 'hidden') engine.nudge('resume');
  });
  on(page, 'online', () => { if (engine) engine.nudge('resume'); });
  // Back from the back-forward cache, with its sockets closed meanwhile.
  on(page, 'pageshow', (event) => {
    if (!event || !event.persisted || !engine) return;
    published = null; publishUnsent(engine.unsent());
    engine.setFocused(pageFocused()); engine.nudge('resume');
  });
  // pagehide, not beforeunload, which the person can still answer by staying.
  on(page, 'pagehide', (event) => {
    published = null; try { if (local) local.removeItem(unsentKey); } catch (_) {}
    if (!(event && event.persisted)) releaseStaged();
  });
  // Another tab signed in or out (key null: it cleared the site's storage), or changed the settings.
  on(page, 'storage', (event) => {
    const key = event ? event.key : null;
    if (key === SESSION_KEY || key === null) {
      account.storageChanged().then(() => offerJoin()).catch((err) => log.error('[web] the session of another tab could not be read', err));
    }
    if (key !== SETTINGS_KEY && key !== null) return;
    const before = settings; settings = readSettings();
    settingsApplied((name) => settings[name] !== before[name]);
  });
  // Unsent messages, drafts, tray files and a composer's text (saved a moment after the last key) live only in memory.
  const typing = () => {
    try { return Boolean(doc && typeof doc.querySelector === 'function' && doc.querySelector('.ch-input:not(.is-empty)')); } catch (_) { return false; }
  };
  const drafts = () => (typeof engine.drafts === 'function' ? engine.drafts() : 0);
  const busy = () => engine.unsent() > 0 || (files() ? files().staged.size : 0) > 0 || drafts() > 0 || typing();
  on(page, 'beforeunload', (event) => { if (engine && busy()) { event.preventDefault(); event.returnValue = true; } });
  try {
    const query = typeof page.matchMedia === 'function' ? page.matchMedia('(prefers-color-scheme: dark)') : null;
    if (query && typeof query.addEventListener === 'function') query.addEventListener('change', () => emit('theme'));
    else if (query && typeof query.addListener === 'function') query.addListener(() => emit('theme'));
  } catch (_) {}
  const host = { mail, ready, account, join, engine: () => engine };
  if (test) { Object.assign(test, { account, join, ready }); Object.defineProperty(test, 'engine', { get: () => engine, configurable: true }); }
  return host;
}
module.exports = { createHost, chatDetails, firstLanguage, serverAddress, SETTINGS_KEY };
