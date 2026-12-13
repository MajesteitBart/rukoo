'use strict';
const { readJson, writeJson } = require('./json-file');
const { t, setLanguage, normalizeLanguage, getLocale } = require('../i18n');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { simpleParser } = require('mailparser');
const { ImapAccount, friendlyError, errorCode } = require('./imap');
const { DemoAccount, DEMO_EMAIL } = require('./demo');
const { serverDefaults, publicProviders } = require('./providers');
const { discoverCalDav, serverUrl } = require('./calendar/caldav');
const invite = require('./calendar/invite');
const util = require('./mailutil');
const { cleanSignatureHtml, signatureText } = require('./signature');
const { normalizeZoom } = require('./zoom');
const { normalizeHidden } = require('./modes');
const COLORS = ['#2fd6c0', '#4a7dff', '#ff8a3d', '#c56cf0', '#f5c542', '#ff5d73', '#5ec2ff'];
const SYNC_ROLES = ['inbox', 'sent', 'drafts', 'trash', 'junk', 'archive'];
const LIMITS = { inbox: 300, default: 100, batch: 100, extra: 1000 }; // newest cached per folder; Load older adds batch at a time, up to extra more
const OLDER_VIEWS = ['inbox', 'folder', 'sent', 'drafts', 'trash', 'junk', 'archive'];
const SEARCH = { min: 2, folders: 12, hits: 50, kept: 300 }; const PREFETCH = { count: 30, maxBytes: 1024 * 1024 };
const BLANK_IMAGE = 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%220%22%20height=%220%22/%3E'; // sizeless loading placeholder
const VIEW_ROLES = { drafts: 'drafts', sent: 'sent', trash: 'trash', junk: 'junk', archive: 'archive' };
const OLD_DEFAULT_SIGNATURE = 'Verzonden vanaf mijn pc'; // earlier versions put it under every mail by default; it is now opt-in
const UNDO_MS = 10 * 60 * 1000; const MOVES_KEPT = 500;
const MOVE_PAST = 5; const SYSTEM_ROLES = ['inbox', 'sent', 'drafts', 'trash', 'junk']; // roles not archived, though Gmail's All Mail also holds them
const RELATED_LIMIT = 20;
const UNDO_SEND_SECONDS = [0, 5, 10, 20, 30]; const UNDO_SEND_DEFAULT = 5;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/; const NO_REPLY = /no-?reply|do-?not-?reply/;
const DEFAULT_SETTINGS = { language: 'en', theme: 'system', swipeActions: true, fitContent: true, darkEmails: true, notifications: true, newMailSound: false,
  chatNotifications: true, chatAppsTip: '', badge: 'new', density: 'standard', sort: 'date-desc', syncInterval: 5, hiddenViews: [], hiddenModes: [],
  vips: [], spam: [], defaultAccountId: null, signature: '', signatureHtml: '', bookingFooter: false, bookingFooterText: null,
  calendar: calendarDefaults(), senderLogos: true, stackSenders: false, undoSend: UNDO_SEND_DEFAULT, zoomLevel: 100,
  closeToTray: process.platform === 'win32', minimizeToTray: false, swipeRight: 'read', swipeLeft: 'delete', quickActions: ['archive', 'read', 'delete'],
  keymap: 'rukoo', checkUpdates: true, updateChannel: null, whatsNewSeen: '', meetingHideWindow: true, meetingAgentsCanRead: true };
const SWIPE_ACTIONS = ['none', 'read', 'archive', 'delete', 'star', 'move', 'category'];
const QUICK_ACTIONS = ['archive', 'read', 'delete', 'star', 'move', 'category'];
const KEYMAPS = ['rukoo', 'gmail', 'outlook', 'apple', 'thunderbird'];
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const footerText = (v) => (typeof v === 'string' && v.trim() && v.trim().length <= 300 && v.includes('{url}') ? v.trim() : null);
const inviteMode = (v) => (v === 'provider' || v === 'none' ? v : null);
const authOf = (acc) => acc.auth || (acc.type === 'demo' ? 'none' : 'password');
const emptyCache = () => ({ folders: [], boxes: {}, lastSync: null });
const isSaved = (id) => String(id).startsWith('saved:');
const boxIn = (engine, accountId, folder) => (engine.caches.get(accountId) || { boxes: {} }).boxes[folder];
const roleOf = (cache, folderPath) => cache.folders.find((f) => f.path === folderPath)?.role;
const olderUnseen = (box) => (box && Number.isInteger(box.olderUnseen) ? box.olderUnseen : 0);
const hiddenOf = (engine) => (engine.hiddenCategories ? engine.hiddenCategories() : new Set());
const minUid = (messages) => Math.min(...messages.map((m) => m.uid));
function slot(map, key, make = () => []) { if (!map.has(key)) map.set(key, make()); return map.get(key); }
function tryLocate(engine, id) { try { return engine.locate(id); } catch (_) { return null; } }
function put(obj, key, value) { if (value) obj[key] = value; else delete obj[key]; }
function saveAccounts(engine) { engine.persistAccounts(); engine.emit('updated'); }
function setDefaultAccount(engine, id) { engine.settings.defaultAccountId = id; engine.persistSettings(); }
function takeSession(engine, id) { const old = engine.sessions.get(id); engine.sessions.delete(id); return old; }
function writeCache(engine, accountId) { const cache = engine.caches.get(accountId); if (cache) writeJson(engine.file('cache', `${accountId}.json`), cache); }
function answers(ids, out, done) { return ids.map((id) => { const r = out.get(id); return r instanceof Error ? { id, ...answer(r) } : { id, ...done(r) }; }); }
const SETTING_CHOICES = [
  ['undoSend', UNDO_SEND_SECONDS, UNDO_SEND_DEFAULT], ['chatAppsTip', ['show', 'done'], ''], ['swipeRight', SWIPE_ACTIONS, DEFAULT_SETTINGS.swipeRight],
  ['swipeLeft', SWIPE_ACTIONS, DEFAULT_SETTINGS.swipeLeft], ['keymap', KEYMAPS, DEFAULT_SETTINGS.keymap], ['updateChannel', ['stable', 'nightly'], null]
];
function normalizeSettings(s) {
  s.language = normalizeLanguage(s.language);
  s.zoomLevel = normalizeZoom(s.zoomLevel);
  s.hiddenModes = normalizeHidden(s.hiddenModes);
  s.calendar = normalizeCalendar(s.calendar);
  s.bookingFooterText = footerText(s.bookingFooterText);
  s.closeToTray = typeof s.closeToTray === 'boolean' ? s.closeToTray : DEFAULT_SETTINGS.closeToTray;
  for (const k of ['minimizeToTray', 'stackSenders', 'newMailSound', 'bookingFooter']) s[k] = s[k] === true;
  for (const k of ['chatNotifications', 'checkUpdates', 'meetingHideWindow', 'meetingAgentsCanRead']) s[k] = s[k] !== false;
  for (const k of ['signatureHtml', 'whatsNewSeen']) s[k] = typeof s[k] === 'string' ? s[k] : '';
  for (const [k, ok, fallback] of SETTING_CHOICES) s[k] = ok.includes(s[k]) ? s[k] : fallback;
  s.quickActions = Array.isArray(s.quickActions) ? [...new Set(s.quickActions.filter((a) => QUICK_ACTIONS.includes(a)))].slice(0, 4) : DEFAULT_SETTINGS.quickActions;
}
function calendarDefaults() { return { visible: {}, availability: {}, colors: {}, weekStart: null, weekends: true, workDays: [1, 2, 3, 4, 5],
  workStart: '09:00', workEnd: '17:00', duration: 60, reminder: 10, notify: true, notifiedUpgrade: false }; }
const CALENDAR_MAPS = ['visible', 'availability', 'colors']; const CALENDAR_KEYS = 500;
const CALENDAR_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const isBoolean = (x) => typeof x === 'boolean';
const CALENDAR_VALUES = { visible: isBoolean, availability: isBoolean, colors: (x) => typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x) };
function normalizeCalendar(value, fallback = null) {
  const v = isObject(value) ? value : {};
  const out = { ...calendarDefaults(), ...(fallback || {}) };
  out.workDays = [...out.workDays];
  const map = (m, ok) => {
    const kept = {};
    if (!isObject(m)) return kept;
    for (const [k, x] of Object.entries(m)) { if (Object.keys(kept).length >= CALENDAR_KEYS) break; if (k && k.length <= 2000 && ok(x)) kept[k] = x; }
    return kept;
  };
  for (const name of CALENDAR_MAPS) out[name] = map(v[name], CALENDAR_VALUES[name]);
  if ([null, 0, 1, 6].includes(v.weekStart)) out.weekStart = v.weekStart;
  if (typeof v.weekends === 'boolean') out.weekends = v.weekends;
  if (Array.isArray(v.workDays) && v.workDays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) out.workDays = [...new Set(v.workDays)].sort((a, b) => a - b);
  const workStart = CALENDAR_TIME.test(v.workStart) && v.workStart !== '24:00' ? v.workStart : out.workStart;
  const workEnd = CALENDAR_TIME.test(v.workEnd) ? v.workEnd : out.workEnd;
  if (workEnd > workStart) Object.assign(out, { workStart, workEnd });
  if (Number.isInteger(v.duration) && v.duration >= 15 && v.duration <= 480 && v.duration % 5 === 0) out.duration = v.duration;
  if (v.reminder === null || (Number.isInteger(v.reminder) && v.reminder >= 0 && v.reminder <= 10080)) out.reminder = v.reminder;
  if (typeof v.notify === 'boolean') out.notify = v.notify;
  if (typeof v.notifiedUpgrade === 'boolean') out.notifiedUpgrade = v.notifiedUpgrade;
  return out;
}
function reclean(html) { try { return cleanSignatureHtml(html); } catch (_) { return ''; } }
function signatureFields(patch) {
  if (patch.signatureHtml == null) return { signature: String(patch.signature ?? ''), signatureHtml: '' };
  const html = cleanSignatureHtml(patch.signatureHtml);
  return { signature: signatureText(html), signatureHtml: html };
}
function encodeId(accountId, folder, uid) { return [accountId, folder, uid].map(encodeURIComponent).join(':'); }
function decodeId(id) { const [accountId, folder, uid] = String(id).split(':').map(decodeURIComponent); return { accountId, folder, uid: Number(uid) }; }
const settled = (err) => Boolean(err && (err.refused || err.unsent)); // server refused and nothing changed, or never sent; else it may have moved
const unsure = (err) => !settled(err);
const rebuiltFolder = (err) => Boolean(err && err.code === 'UIDVALIDITY');
function notMoved(err) { const out = new Error(friendlyError(err)); if (unsure(err)) out.code = 'uncertain'; return out; }
const answer = (err) => (err ? { error: err.message, ...(err.code ? { code: err.code } : {}) } : {});
function sha(text) { return crypto.createHash('sha1').update(text).digest('hex'); }
function lowerAddr(a) { return String((a && a.address) || a || '').trim().toLowerCase(); }
function messageKey(v) { return String(v || '').trim().replace(/[<>]/g, '').toLowerCase(); }
function addressList(list) { return (list || []).map((a) => (typeof a === 'string' ? { name: '', address: a.trim() } : a)).filter((a) => a && a.address); }
class Engine extends EventEmitter {
  constructor({ dataDir, secrets, google = null, fetchImpl = null, limits = null, search = null, log = null }) {
    super();
    Object.assign(this, { limits: { ...LIMITS, ...(limits || {}) }, search: { ...SEARCH, ...(search || {}) }, fetch: fetchImpl || ((...args) => fetch(...args)) });
    Object.assign(this, { dataDir, secrets: secrets || { encrypt: (s) => s, decrypt: (s) => s }, google, log, tokens: new Map(), grants: new Map(), accounts: [] });
    Object.assign(this, { settings: { ...DEFAULT_SETTINGS }, caches: new Map(), sessions: new Map(), syncs: new Map(), syncStarts: new Map(), saved: [] });
    Object.assign(this, { saveTimers: new Map(), pending: new Map(), recounts: new Map(), undoable: new Map(), downloads: new Map(), prefetching: new Set() });
    Object.assign(this, { found: new Map(), loading: new Map(), searching: null, closed: false, batches: new Set(), stopping: false });
  }
  file(...parts) { return path.join(this.dataDir, ...parts); }
  init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.accounts = readJson(this.file('accounts.json'), []);
    const fresh = !fs.existsSync(this.file('settings.json'));
    this.settings = { ...DEFAULT_SETTINGS, ...readJson(this.file('settings.json'), {}) };
    normalizeSettings(this.settings);
    if (fresh) this.settings.calendar.notifiedUpgrade = true;
    setLanguage(this.settings.language);
    if (!this.settings.signatureOptIn) {
      if (this.settings.signature === OLD_DEFAULT_SIGNATURE) this.settings.signature = '';
      this.settings.signatureOptIn = true;
      if (fs.existsSync(this.file('settings.json'))) this.persistSettings();
    }
    if (this.settings.signatureHtml) this.settings.signatureHtml = reclean(this.settings.signatureHtml);
    for (const acc of this.accounts) if (acc.signatureHtml) acc.signatureHtml = reclean(acc.signatureHtml);
    this.saved = readJson(this.file('saved.json'), []);
    for (const acc of this.accounts) this.caches.set(acc.id, readJson(this.file('cache', `${acc.id}.json`), emptyCache()));
    return this;
  }
  persistAccounts() { writeJson(this.file('accounts.json'), this.accounts); }
  persistSettings() { writeJson(this.file('settings.json'), this.settings); }
  persistCache(accountId) { // a save failing in a timer would open Electron's error box and block the quit; the next save tries again
    clearTimeout(this.saveTimers.get(accountId));
    this.saveTimers.set(accountId, setTimeout(() => { try { writeCache(this, accountId); } catch (_) {} }, 250));
  }
  flush() { for (const [accountId, timer] of this.saveTimers) { clearTimeout(timer); writeCache(this, accountId); } this.saveTimers.clear(); }
  changed(accountId) { if (accountId) this.persistCache(accountId); this.emit('updated'); }
  account(id) { const acc = this.accounts.find((a) => a.id === id); if (!acc) throw new Error(t('errors.account.missing')); return acc; }
  session(acc) {
    return slot(this.sessions, acc.id, () => (acc.type === 'demo' ? new DemoAccount(acc, this.file('demo-server.json')) : new ImapAccount(acc, this.credentials(acc))));
  }
  credentials(acc) { return acc.auth === 'oauth2' ? { accessToken: () => this.accessToken(acc) } : this.secrets.decrypt(acc.secret); }
  accessToken(acc) {
    const cached = this.tokens.get(acc.id);
    if (cached && cached.accessToken && cached.expiresAt - Date.now() > 60000) return Promise.resolve(cached.accessToken);
    if (cached && cached.refreshing) return cached.refreshing;
    if (!this.google) return Promise.reject(new Error(t('errors.google.unavailable')));
    const owns = () => this.tokens.get(acc.id)?.refreshing === refreshing; // a new sign-in replaces the entry; the old grant must not overwrite it
    const refreshing = this.google.refresh(this.secrets.decrypt(acc.secret)).then((t) => {
      if (!owns()) return t.accessToken;
      this.tokens.set(acc.id, t);
      if (t.scopes) this.setScopes(acc.id, t.scopes);
      return t.accessToken;
    }).catch((err) => { if (owns()) this.tokens.delete(acc.id); throw err; });
    this.tokens.set(acc.id, { refreshing });
    return refreshing;
  }
  grant(id) { return this.grants.get(id) || 0; }
  setScopes(id, scopes) {
    const acc = this.accounts.find((a) => a.id === id);
    const next = [...new Set((scopes || []).map(String))].sort();
    if (!acc || (acc.scopes && acc.scopes.join(' ') === next.join(' '))) return;
    acc.scopes = next; saveAccounts(this);
  }
  async addGoogleAccount(grant, { reauthId = null } = {}) {
    const email = String(grant.email || '').toLowerCase();
    if (reauthId) {
      const acc = this.account(reauthId);
      if (acc.email.toLowerCase() !== email) throw new Error(t('errors.google.wrongAccount', { signedInEmail: grant.email, accountEmail: acc.email }));
      Object.assign(acc, { auth: 'oauth2', secret: this.secrets.encrypt(grant.refreshToken) }); // encrypt first: a failing keyring changes nothing
      acc.scopes = [...new Set(grant.scopes || [])].sort();
      this.tokens.set(acc.id, { accessToken: grant.accessToken, expiresAt: grant.expiresAt });
      this.grants.set(acc.id, this.grant(acc.id) + 1);
      const old = takeSession(this, acc.id); if (old) await old.close();
      this.persistAccounts();
      this.syncAccount(acc.id).catch(() => {});
      return this.publicAccount(acc);
    }
    const defaults = serverDefaults('google', email);
    const acc = { id: crypto.randomUUID(), type: 'imap', provider: 'google', auth: 'oauth2', email, name: grant.name || email.split('@')[0], label: email,
      color: COLORS[this.accounts.length % COLORS.length], signature: null, imap: { ...defaults.imap, user: email }, smtp: { ...defaults.smtp, user: email },
      secret: this.secrets.encrypt(grant.refreshToken), scopes: [...new Set(grant.scopes || [])].sort(), createdAt: Date.now() };
    this.tokens.set(acc.id, { accessToken: grant.accessToken, expiresAt: grant.expiresAt });
    return this.finishAdd(acc);
  }
  identities(acc) {
    const aliases = (acc.aliases || []).filter((a) => a.address && a.address.toLowerCase() !== acc.email.toLowerCase())
      .map((a) => ({ address: a.address, name: a.name || acc.name || '', primary: false }));
    return [{ address: acc.email, name: acc.name || '', primary: true }, ...aliases];
  }
  identity(acc, address) {
    const list = this.identities(acc);
    if (!address) return list.find((i) => i.address.toLowerCase() === String(acc.defaultFrom || '').toLowerCase()) || list[0];
    return list.find((i) => i.address.toLowerCase() === String(address).toLowerCase()) || null;
  }
  async fetchGmailAliases(id) {
    const acc = this.account(id);
    if (acc.auth !== 'oauth2') throw new Error(t('errors.google.aliasesAuth'));
    const token = await this.accessToken(acc);
    let res;
    try {
      res = await this.fetch('https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs', { headers: { authorization: `Bearer ${token}` }, redirect: 'error' });
    } catch (_) { throw new Error(t('errors.google.unreachable')); }
    if (!res.ok) throw new Error(t('errors.google.aliases', { status: res.status }));
    const usable = ((await res.json()).sendAs || []).filter((s) => s.isPrimary || s.verificationStatus === 'accepted');
    acc.aliases = usable.filter((s) => s.sendAsEmail.toLowerCase() !== acc.email.toLowerCase())
      .map((s) => ({ address: s.sendAsEmail.toLowerCase(), name: s.displayName || '' }));
    const gmailDefault = usable.find((s) => s.isDefault);
    if (!acc.defaultFrom && gmailDefault) acc.defaultFrom = gmailDefault.sendAsEmail.toLowerCase();
    if (acc.defaultFrom && !this.identity(acc, acc.defaultFrom)) acc.defaultFrom = null;
    acc.aliasesFetchedAt = Date.now();
    saveAccounts(this);
    return this.publicAccount(acc);
  }
  defaultAccount() { return this.accounts.find((a) => a.id === this.settings.defaultAccountId) || this.accounts[0] || null; }
  publicAccount(acc) {
    const cache = this.caches.get(acc.id) || {};
    const booking = typeof acc.bookingFooter === 'boolean';
    return { id: acc.id, type: acc.type, provider: acc.provider, email: acc.email, name: acc.name, label: acc.label || acc.email, color: acc.color,
      signature: acc.signature, signatureHtml: acc.signatureHtml || null, bookingFooter: booking ? acc.bookingFooter : null,
      bookingFooterText: booking && typeof acc.bookingFooterText === 'string' ? acc.bookingFooterText : null, caldavInvites: inviteMode(acc.caldavInvites),
      auth: authOf(acc), identities: this.identities(acc), defaultFrom: this.identity(acc).address,
      imap: acc.imap ? { ...acc.imap } : null, smtp: acc.smtp ? { ...acc.smtp } : null, caldav: acc.caldav ? { url: acc.caldav.url } : null,
      isDefault: this.defaultAccount() === acc, lastSync: cache.lastSync || null, error: cache.error || null, syncing: this.syncs.has(acc.id),
      archive: (this.archiveFolder(acc.id) || {}).path || null,
      folders: (cache.folders || []).filter((f) => f.role !== 'flagged' && f.role !== 'important' && (f.role !== 'all' || this.archiveFolder(acc.id) === f))
        .map((f) => (f.role === 'all' ? { ...f, role: 'archive' } : f)).map((f) => ({ path: f.path, name: util.displayFolderName(f), role: f.role || null })) };
  }
  exportAccounts() { // secrets in plain text, only for the export a paired phone may fetch (agents/phonehost.js); nothing else may call this
    return this.accounts.map((acc) => {
      const auth = authOf(acc);
      const out = { id: acc.id, type: acc.type, provider: acc.provider, auth, email: acc.email, name: acc.name, label: acc.label || acc.email, color: acc.color,
        signature: acc.signature == null ? null : acc.signature, signatureHtml: acc.signatureHtml || null,
        imap: acc.imap ? { ...acc.imap } : null, smtp: acc.smtp ? { ...acc.smtp } : null, caldav: acc.caldav ? { ...acc.caldav } : null,
        aliases: Array.isArray(acc.aliases) ? acc.aliases.map((a) => ({ ...a })) : [], defaultFrom: acc.defaultFrom || null,
        scopes: Array.isArray(acc.scopes) ? [...acc.scopes] : [], createdAt: acc.createdAt || null };
      if (acc.type === 'demo' || !acc.secret) return out;
      try { out[auth === 'oauth2' ? 'refreshToken' : 'password'] = this.secrets.decrypt(acc.secret); } catch (_) { out.secretError = 'decrypt-failed'; }
      return out;
    });
  }
  state() {
    const googleAvailable = Boolean(this.google && this.google.available());
    return { accounts: this.accounts.map((a) => this.publicAccount(a)), settings: this.settings, providers: publicProviders(), googleAvailable, demoEmail: DEMO_EMAIL };
  }
  async addAccount(input) {
    const email = String(input.email || '').trim();
    const demo = input.type === 'demo';
    if (!demo && !EMAIL.test(email)) throw new Error(t('errors.account.invalidEmail'));
    const finalEmail = demo ? DEMO_EMAIL : email;
    const defaults = serverDefaults(input.provider || 'other', finalEmail);
    const acc = { id: crypto.randomUUID(), type: demo ? 'demo' : 'imap', provider: demo ? 'demo' : input.provider || 'other', email: finalEmail,
      name: input.name || (demo ? t('setup.demo.name') : finalEmail.split('@')[0]), label: finalEmail, color: COLORS[this.accounts.length % COLORS.length],
      signature: null, imap: demo ? null : { ...defaults.imap, user: finalEmail, ...(input.imap || {}) },
      smtp: demo ? null : { ...defaults.smtp, user: finalEmail, ...(input.smtp || {}) },
      secret: demo ? null : this.secrets.encrypt(String(input.password || '')), createdAt: Date.now() };
    if (acc.type === 'imap' && !input.password) throw new Error(t('errors.account.password'));
    const caldavUrl = acc.type === 'imap' && input.caldav ? String(input.caldav.url || '').trim() : '';
    return this.finishAdd(acc, caldavUrl ? { caldav: { url: caldavUrl } } : {});
  }
  async finishAdd(acc, { caldav = null } = {}) {
    if (this.accounts.some((a) => a.email.toLowerCase() === acc.email.toLowerCase())) throw new Error(t('errors.account.duplicate'));
    const session = this.session(acc);
    try {
      await session.verify();
      if (caldav) acc.caldav = await this.setupCalDav(acc, caldav);
    } catch (err) {
      this.sessions.delete(acc.id); this.tokens.delete(acc.id);
      await session.close();
      throw err;
    }
    this.accounts.push(acc); this.caches.set(acc.id, emptyCache());
    if (!this.settings.defaultAccountId) setDefaultAccount(this, acc.id);
    saveAccounts(this);
    this.syncAccount(acc.id).catch(() => {});
    return this.publicAccount(acc);
  }
  async updateAccount(id, patch) {
    const acc = this.account(id);
    const reset = patch.signature === null || patch.signatureHtml === null;
    const signature = patch.signature !== undefined || patch.signatureHtml !== undefined ? (reset ? { signature: null, signatureHtml: '' } : signatureFields(patch)) : null;
    if (patch.name !== undefined) acc.name = String(patch.name);
    if (signature) { acc.signature = signature.signature; acc.signatureHtml = signature.signatureHtml || null; }
    if (typeof patch.bookingFooter === 'boolean') acc.bookingFooter = patch.bookingFooter;
    else if (patch.bookingFooter !== undefined) { delete acc.bookingFooter; delete acc.bookingFooterText; }
    if (patch.bookingFooterText !== undefined && typeof acc.bookingFooter === 'boolean') put(acc, 'bookingFooterText', footerText(patch.bookingFooterText));
    if (patch.color) acc.color = patch.color;
    if (patch.aliases) {
      const next = new Map();
      for (const a of patch.aliases) {
        const address = String(a.address || '').trim().toLowerCase();
        if (!EMAIL.test(address)) throw new Error(t('common.errors.invalidEmailValue', { address: a.address }));
        if (address !== acc.email.toLowerCase() && !next.has(address)) next.set(address, { address, name: a.name || '' });
      }
      acc.aliases = [...next.values()];
      if (acc.defaultFrom && !this.identity(acc, acc.defaultFrom)) acc.defaultFrom = null;
    }
    if (patch.defaultFrom !== undefined) {
      if (patch.defaultFrom && !this.identity(acc, patch.defaultFrom)) throw new Error(t('errors.account.identity'));
      acc.defaultFrom = patch.defaultFrom ? patch.defaultFrom.toLowerCase() : null;
    }
    if (patch.makeDefault) setDefaultAccount(this, id);
    const serverChange = patch.imap || patch.smtp || patch.password;
    if ((serverChange || patch.caldav !== undefined) && acc.type === 'imap') {
      const secret = patch.password && acc.auth !== 'oauth2' ? this.secrets.encrypt(patch.password) : acc.secret;
      const next = { ...acc, imap: { ...acc.imap, ...(patch.imap || {}) }, smtp: { ...acc.smtp, ...(patch.smtp || {}) }, secret };
      if (serverChange) await new ImapAccount(next, this.credentials(next)).verify();
      const calendar = patch.caldav !== undefined && acc.auth !== 'oauth2' ? await this.checkCalDav(acc, next, patch) : undefined;
      Object.assign(acc, next);
      if (calendar !== undefined) acc.caldav = calendar.caldav;
      if (serverChange) takeSession(this, id)?.close();
      if (calendar && calendar.changed) this.emit('calendar-changed', acc);
    }
    const invites = inviteMode(patch.caldavInvites);
    if (patch.caldavInvites !== undefined && acc.type === 'imap' && (acc.caldavInvites || null) !== invites) {
      put(acc, 'caldavInvites', invites);
      if (acc.caldav) this.emit('calendar-changed', acc);
    }
    saveAccounts(this);
    return this.publicAccount(acc);
  }
  async checkCalDav(acc, next, patch) {
    const text = String((patch.caldav && patch.caldav.url) || '').trim();
    if (!text) return { caldav: null, changed: Boolean(acc.caldav) };
    const url = serverUrl(text);
    const user = next.imap.user || acc.email;
    if (acc.caldav && acc.caldav.url === url && !patch.password && user === (acc.imap.user || acc.email)) return { caldav: acc.caldav, changed: false };
    const found = await discoverCalDav({ url, user, password: this.credentials(next), fetchImpl: this.fetch });
    return { caldav: { url: found.url, home: found.home }, changed: true };
  }
  async setupCalDav(acc, caldav) {
    try { return (await this.checkCalDav(acc, acc, { caldav })).caldav; } catch (err) {
      if (err && err.code === 'password') throw Object.assign(new Error(t('errors.caldav.setupSignIn')), { calendar: true, code: 'password' });
      throw err;
    }
  }
  setCalDavHome(id, home, url) {
    const acc = this.accounts.find((a) => a.id === id);
    if (!acc || !acc.caldav || acc.caldav.url !== url || acc.caldav.home === home) return;
    acc.caldav = { ...acc.caldav, home };
    this.persistAccounts();
  }
  async removeAccount(id) {
    const acc = this.account(id);
    this.accounts = this.accounts.filter((a) => a !== acc); // off the list before its connection closes, so a prefetch meanwhile doesn't open a new one
    const s = takeSession(this, id); if (s) await s.close();
    this.caches.delete(id);
    for (const key of this.found.keys()) if (key.startsWith(`${id}\n`)) this.found.delete(key);
    this.tokens.delete(id);
    clearTimeout(this.saveTimers.get(id)); this.saveTimers.delete(id);
    fs.rmSync(this.file('cache', `${id}.json`), { force: true });
    fs.rmSync(this.file('bodies', id), { recursive: true, force: true });
    if (acc.type === 'demo') fs.rmSync(this.file('demo-server.json'), { force: true });
    if (this.settings.defaultAccountId === id) setDefaultAccount(this, this.accounts[0] ? this.accounts[0].id : null);
    this.persistAccounts();
    this.emit('account-removed', acc); this.emit('updated');
  }
  updateSettings(patch, { quiet = false } = {}) {
    if (patch && Object.hasOwn(patch, 'calendar')) { const { calendar, ...rest } = patch; patch = rest; }
    if (patch.signature !== undefined || patch.signatureHtml !== undefined) patch = { ...patch, ...signatureFields(patch) };
    this.settings = { ...this.settings, ...patch };
    normalizeSettings(this.settings); setLanguage(this.settings.language);
    this.persistSettings();
    if (!quiet) this.emit('updated');
    return this.settings;
  }
  calendarSettings(patch) {
    const p = isObject(patch) ? patch : {};
    const current = this.settings.calendar;
    const next = { ...current };
    for (const [key, value] of Object.entries(p)) {
      if (CALENDAR_MAPS.includes(key)) {
        const merged = { ...current[key] };
        for (const [k, x] of Object.entries(isObject(value) ? value : {})) {
          if (x === null) delete merged[k]; else if (CALENDAR_VALUES[key](x)) merged[k] = x;
        }
        next[key] = merged;
      } else if (Object.hasOwn(current, key)) next[key] = value;
    }
    this.settings = { ...this.settings, calendar: normalizeCalendar(next, current) };
    this.persistSettings();
    this.emit('calendar-settings', this.settings.calendar); this.emit('updated');
    return this.settings.calendar;
  }
  archiveFolder(accountId) { return this.folderByRole(accountId, 'archive') || this.folderByRole(accountId, 'all'); }
  folderByRole(accountId, role) { return this.caches.get(accountId)?.folders.find((f) => f.role === role); }
  folderInfo(accountId, folderPath) { return this.caches.get(accountId)?.folders.find((f) => f.path === folderPath); }
  async syncAll() {
    const errors = [];
    await Promise.all(this.accounts.map((a) => this.syncAccount(a.id).catch((err) => errors.push(`${a.email}: ${friendlyError(err, a)}`))));
    if (errors.length) throw new Error(errors.join('\n'));
  }
  async syncNow(accountId = null) {
    if (!accountId) return this.syncAll();
    try { await this.syncAccount(accountId); } catch (err) { throw new Error(friendlyError(err, this.accounts.find((a) => a.id === accountId))); }
  }
  pendingKey(accountId, folder, uid) { return `${accountId}\n${folder}\n${uid}`; }
  holdPending(accountId, folder, uid, patch, current = null) { // holds an optimistic change until its IMAP command settles so an older sync read can't undo it
    const key = this.pendingKey(accountId, folder, uid);
    const earlier = this.pending.get(key) || [];
    const base = earlier.length ? earlier[0].base : {};
    if (current) for (const k of Object.keys(patch)) if (!(k in base)) base[k] = Boolean(current[k]);
    let settle;
    const hold = { patch, base, settled: new Promise((resolve) => (settle = resolve)) };
    this.pending.set(key, [...earlier, hold]);
    return { before: Promise.all(earlier.map((h) => h.settled)),
      confirm: () => { for (const k of Object.keys(patch)) if (k in base) base[k] = patch[k]; },
      rollback: () => {
        const all = this.pending.get(key) || [];
        const later = all.slice(all.indexOf(hold) + 1);
        return Object.fromEntries(Object.keys(patch).filter((k) => k in base && !later.some((h) => k in h.patch)).map((k) => [k, base[k]]));
      },
      release: () => {
        settle();
        const rest = (this.pending.get(key) || []).filter((h) => h !== hold);
        if (rest.length) this.pending.set(key, rest); else { this.pending.delete(key); this.recounts.delete(key); }
      } };
  }
  async withPending(acc, folder, uid, patch, op, recount = null) {
    const hold = this.holdPending(acc.id, folder, uid, patch);
    if (recount) this.recounts.set(recount.key, recount);
    try { await hold.before; return await op(); } finally { hold.release(); }
  }
  applyPending(accountId, folder, messages) {
    if (!this.pending.size) return messages;
    const out = [];
    for (const m of messages) {
      const holds = this.pending.get(this.pendingKey(accountId, folder, m.uid));
      const p = holds && Object.assign({}, ...holds.map((h) => h.patch));
      if (!p) out.push(m); else if (!p.removed) out.push({ ...m, ...p });
    }
    return out;
  }
  syncAccount(id, extraFolders = []) {
    if (this.syncs.has(id)) return this.syncs.get(id);
    const started = Date.now(); this.syncStarts.set(id, started);
    const report = { folders: 0, failed: 0, fresh: 0 };
    const job = this.runSync(id, extraFolders, report)
      .then((fresh) => { this.logSync(id, started, report, null); return fresh; }, (err) => { this.logSync(id, started, report, err); throw err; })
      .finally(() => { this.syncs.delete(id); this.emit('updated'); });
    this.syncs.set(id, job); this.emit('updated');
    return job;
  }
  syncStale(age) {
    const now = Date.now();
    const started = [];
    for (const a of this.accounts) {
      if (this.syncs.has(a.id) || now - (this.syncStarts.get(a.id) || 0) < age) continue;
      this.syncAccount(a.id).catch(() => {}); started.push(a.id);
    }
    return started;
  }
  logSync(id, started, report, err) {
    if (!this.log) return;
    const acc = this.accounts.find((a) => a.id === id);
    const kind = !acc ? 'removed' : acc.type === 'demo' ? 'demo' : `${acc.provider || 'imap'}/${acc.auth === 'oauth2' ? 'oauth' : 'password'}`;
    const parts = [`account=${String(id).slice(0, 8)}`, kind, `start=${new Date(started).toISOString()}`, `ms=${Date.now() - started}`,
      `folders=${report.folders}`, `new=${report.fresh}`];
    if (report.failed) parts.push(`failedFolders=${report.failed}`);
    if (err) parts.push(`error=${errorCode(err)}`);
    try { this.log(err ? 'warn' : 'info', 'sync', parts.join(' ')); } catch (_) {}
  }
  async runSync(id, extraFolders, report = {}) {
    const acc = this.account(id);
    const cache = this.caches.get(id);
    const fresh = [];
    if (acc.auth === 'oauth2' && !acc.aliasesFetchedAt) await this.fetchGmailAliases(id).catch(() => {});
    if (!this.accounts.includes(acc)) return fresh; // an account removed during that wait must not get a new session
    let failed = null;
    try {
      cache.folders = await this.session(acc).listFolders({ background: true });
      const targets = cache.folders.filter((f) => SYNC_ROLES.includes(f.role)).map((f) => f.path);
      const archive = this.archiveFolder(id);
      const more = [...(archive ? [archive.path] : []), ...extraFolders, ...Object.keys(cache.boxes)];
      for (const p of more) if (!targets.includes(p) && cache.folders.some((f) => f.path === p)) targets.push(p);
      report.folders = targets.length;
      for (const p of targets) {
        try {
          fresh.push(...(await this.syncFolderInto(acc, p, { background: true })));
        } catch (err) { if (this.closed || !this.accounts.includes(acc)) throw err; failed = failed || err; report.failed = (report.failed || 0) + 1; }
      }
      report.fresh = fresh.length;
      for (const p of Object.keys(cache.boxes)) if (!cache.folders.some((f) => f.path === p)) delete cache.boxes[p];
      if (!failed) cache.lastSync = Date.now();
      cache.error = failed ? friendlyError(failed, acc) : null;
    } catch (err) { cache.error = friendlyError(err, acc); this.changed(id); throw err; }
    this.changed(id);
    if (fresh.length) this.emit('new-mail', fresh);
    this.prefetch(id);
    if (failed) throw failed;
    return fresh;
  }
  windowOf(accountId, folderPath) {
    const cache = this.caches.get(accountId);
    const info = cache?.folders.find((f) => f.path === folderPath) || {};
    const box = cache && cache.boxes[folderPath];
    return (info.role === 'inbox' ? this.limits.inbox : this.limits.default) + ((box && box.extra) || 0);
  }
  async syncFolderInto(acc, folderPath, { background = false } = {}) {
    const cache = this.caches.get(acc.id);
    const info = cache.folders.find((f) => f.path === folderPath) || { path: folderPath };
    const inbox = info.role === 'inbox';
    const prev = cache.boxes[folderPath];
    const known = new Map(prev ? prev.messages.map((m) => [m.uid, m]) : []);
    let asked = [];
    const res = await this.session(acc).syncFolder(folderPath, { limit: () => this.windowOf(acc.id, folderPath),
      keep: () => {
        const entry = this.foundIn(acc.id, folderPath);
        asked = entry ? [...entry.hits.keys()] : [];
        return [...new Set([...asked, ...[...this.recounts.values()].filter((r) => r.accountId === acc.id && r.folder === folderPath).map((r) => r.uid)])];
      },
      known, uidValidity: prev ? prev.uidValidity : null, background, signals: inbox, gmailTabs: inbox && acc.provider === 'google', olderUnseen: inbox });
    const sameValidity = prev && prev.uidValidity === res.uidValidity;
    const maxKnown = sameValidity ? Math.max(0, ...prev.messages.map((m) => m.uid)) : Infinity;
    const extra = (cache.boxes[folderPath] || {}).extra || 0;
    cache.boxes[folderPath] = { uidValidity: res.uidValidity, exists: res.exists,
      ...(inbox ? { olderUnseen: Number.isInteger(res.olderUnseen) ? res.olderUnseen : null } : {}), ...(extra ? { extra } : {}), syncedAt: Date.now(),
      messages: this.applyPending(acc.id, folderPath, res.messages) };
    this.pruneFound(acc.id, folderPath);
    this.refreshFound(acc.id, folderPath, asked, res.kept);
    this.carryRecounts(acc.id, folderPath, res.kept);
    if (!sameValidity && prev) {
      fs.rmSync(this.file('bodies', acc.id), { recursive: true, force: true });
      for (const [key, r] of this.undoable) if (r.accountId === acc.id && r.destination === folderPath) this.undoable.delete(key);
    }
    if (!inbox || !prev) return []; // only mail that arrived after an earlier sync is new, never the initial download
    return res.messages.filter((m) => m.uid > maxKnown && m.unread && !this.isSpam(m.from)).map((m) => this.publicMessage(acc, folderPath, m, info));
  }
  async openFolder(accountId, folderPath) {
    const box = this.caches.get(accountId)?.boxes[folderPath];
    if (box && Date.now() - box.syncedAt < 60000) return;
    await this.syncFolderAndNotify(this.account(accountId), folderPath);
  }
  async syncFolderAndNotify(acc, folderPath) {
    const fresh = await this.syncFolderInto(acc, folderPath);
    this.changed(acc.id);
    if (fresh.length) this.emit('new-mail', fresh);
  }
  isSpam(from) { return this.settings.spam.includes(lowerAddr(from)); }
  isVip(from) { return this.settings.vips.includes(lowerAddr(from)); }
  publicMessage(acc, folderPath, m, info = this.folderInfo(acc.id, folderPath)) {
    return { id: encodeId(acc.id, folderPath, m.uid), accountId: acc.id, accountColor: acc.color, folder: folderPath, role: (info && info.role) || null,
      uid: m.uid, messageId: m.messageId || null, subject: m.subject, from: m.from, to: m.to, cc: m.cc, date: m.date, preview: m.preview,
      unread: m.unread, starred: m.starred, answered: m.answered, hasAttachments: m.hasAttachments, vip: this.isVip(m.from),
      category: this.categoryOf && info && info.role === 'inbox' ? this.categoryOf(acc, m) : null };
  }
  scopeAccounts(scope) { return !scope || scope === 'all' ? this.accounts : this.accounts.filter((a) => a.id === scope); }
  collect(scope, predicate, { query = null } = {}) {
    const out = [];
    for (const acc of this.scopeAccounts(scope)) {
      const cache = this.caches.get(acc.id);
      if (!cache) continue;
      const hits = query ? (p) => this.olderHits(acc.id, p, query) : null;
      for (const [folderPath, box] of Object.entries(cache.boxes)) {
        const info = cache.folders.find((f) => f.path === folderPath) || { path: folderPath };
        let elsewhere; // Gmail's All Mail repeats the other folders; the archive view only hides what is still in a system folder
        const shown = (m) => {
          if (!predicate(info, m)) return false;
          if (info.role !== 'all' || !m.messageId) return true;
          elsewhere ??= this.messageIdsOutside(cache, folderPath, predicate.archive ? SYSTEM_ROLES : null, hits);
          return !elsewhere.has(m.messageId);
        };
        for (const m of box.messages) if (shown(m)) out.push(this.publicMessage(acc, folderPath, m, info));
        if (hits) for (const m of hits(folderPath)) if (shown(m)) out.push({ ...this.publicMessage(acc, folderPath, m, info), older: true });
      }
    }
    return out;
  }
  messageIdsOutside(cache, folderPath, roles = null, hits = null) {
    const ids = new Set();
    for (const [p, box] of Object.entries(cache.boxes)) {
      if (p === folderPath || (roles && !roles.includes(roleOf(cache, p)))) continue;
      for (const m of box.messages) if (m.messageId) ids.add(m.messageId);
      if (hits) for (const m of hits(p)) if (m.messageId) ids.add(m.messageId);
    }
    return ids;
  }
  viewPredicate(view, folder) {
    const inbox = (info, m) => info.role === 'inbox' && !this.isSpam(m.from);
    switch (view) {
      case 'inbox': return inbox;
      case 'unread': return (info, m) => inbox(info, m) && m.unread;
      case 'vip': return (info, m) => inbox(info, m) && this.isVip(m.from);
      case 'starred': return (info, m) => m.starred && info.role !== 'trash' && info.role !== 'junk';
      case 'folder': return (info) => info.path === folder;
      case 'everything': return () => true;
      case 'archive': return Object.assign((info) => info.role === 'archive' || info.role === 'all', { archive: true });
      default: return VIEW_ROLES[view] ? (info) => info.role === VIEW_ROLES[view] : () => false;
    }
  }
  listMessages({ scope = 'all', view = 'inbox', folder = null, query = '', sort } = {}) {
    const q = String(query || '').trim().toLowerCase();
    let list = view === 'saved' ? this.saved.filter((s) => scope === 'all' || s.accountId === scope).map((s) => ({ ...s, unread: false }))
      : this.collect(scope, this.viewPredicate(view, folder), { query: q || null });
    if (q) {
      const text = (m) => [m.subject, m.preview, m.from && m.from.name, m.from && m.from.address, ...[...(m.to || []), ...(m.cc || [])].map((t) => `${t.name} ${t.address}`)];
      list = list.filter((m) => m.older || text(m).join(' ').toLowerCase().includes(q));
    }
    const order = sort || this.settings.sort;
    const byDate = (a, b) => b.date - a.date || (b.uid || 0) - (a.uid || 0);
    if (order === 'date-asc') list.sort((a, b) => byDate(b, a));
    else if (order === 'unread') list.sort((a, b) => Number(b.unread) - Number(a.unread) || byDate(a, b));
    else if (order === 'sender') list.sort((a, b) => (a.from.name || a.from.address).localeCompare(b.from.name || b.from.address, getLocale()) || byDate(a, b));
    else list.sort(byDate);
    return list;
  }
  olderUnread(scope, folderPath = null) {
    const counted = (f) => f.role === 'inbox' && (folderPath === null || f.path === folderPath);
    const inboxes = (cache) => (cache ? cache.folders : []).filter(counted).map((f) => olderUnseen(cache.boxes[f.path]));
    return this.scopeAccounts(scope).flatMap((acc) => inboxes(this.caches.get(acc.id))).reduce((n, x) => n + x, 0);
  }
  inboxUnread(scope, hidden = hiddenOf(this)) {
    let count = 0;
    for (const acc of this.scopeAccounts(scope)) {
      const cache = this.caches.get(acc.id);
      for (const folder of cache?.folders || []) {
        const box = cache.boxes[folder.path];
        if (folder.role !== 'inbox' || !box) continue;
        count += olderUnseen(box);
        for (const m of box.messages) if (m.unread && !this.isSpam(m.from) && this.inboxCategoryShown(acc, m, hidden)) count++;
      }
    }
    return count;
  }
  inboxCategoryShown(acc, m, hidden) { return !hidden.size || !hidden.has(this.categoryOf ? this.categoryOf(acc, m) : null); }
  unreadCount() { return this.inboxUnread('all'); }
  newCount(ids) {
    const hidden = hiddenOf(this);
    let n = 0;
    for (const id of ids) {
      const found = tryLocate(this, id);
      if (!found) { ids.delete(id); continue; }
      const { acc, msg, folder } = found;
      if (!msg.unread || this.isSpam(msg.from) || (this.folderInfo(acc.id, folder) || {}).role !== 'inbox') continue;
      if (!(hidden.size && this.categoryOf && hidden.has(this.categoryOf(acc, msg)))) n++;
    }
    return n;
  }
  counts(scope = 'all') {
    const saved = this.saved.filter((s) => scope === 'all' || s.accountId === scope).length;
    const views = { inbox: 0, unread: 0, vip: 0, starred: 0, saved, drafts: 0, sent: 0, trash: 0, junk: 0, archive: 0 };
    const res = { accounts: {}, views, folders: {}, all: 0, olderUnread: 0, inboxLimit: this.limits.inbox };
    const hidden = hiddenOf(this);
    for (const acc of this.accounts) {
      const selected = !scope || scope === 'all' || scope === acc.id;
      const cache = this.caches.get(acc.id);
      let inbox = 0;
      for (const [path, box] of Object.entries(cache?.boxes || {})) {
        const role = roleOf(cache, path);
        if (!selected && role !== 'inbox') continue;
        const older = role === 'inbox' ? olderUnseen(box) : 0;
        inbox += older;
        let unread = 0;
        let elsewhere, system;
        for (const m of box.messages) {
          if (m.unread) unread++;
          if (role === 'inbox' && m.unread && !this.isSpam(m.from)) {
            if (this.inboxCategoryShown(acc, m, hidden)) inbox++;
            if (selected) { views.unread++; if (this.isVip(m.from)) views.vip++; }
          }
          if (!selected) continue;
          if (m.starred && role !== 'trash' && role !== 'junk') {
            if (role === 'all' && m.messageId) elsewhere ??= this.messageIdsOutside(cache, path);
            if (!elsewhere?.has(m.messageId)) views.starred++;
          }
          if (role === 'all' && m.unread) {
            if (m.messageId) system ??= this.messageIdsOutside(cache, path, SYSTEM_ROLES);
            if (!system?.has(m.messageId)) views.archive++;
          }
        }
        if (!selected) continue;
        views.unread += older; res.olderUnread += older;
        if (role === 'drafts' || role === 'sent' || role === 'trash') views[role] += box.messages.length;
        if (role === 'archive' || role === 'junk') views[role] += unread;
        if (scope === acc.id) res.folders[path] = unread + older;
      }
      res.accounts[acc.id] = inbox; res.all += inbox;
      if (selected) views.inbox += inbox;
    }
    return res;
  }
  viewFolders(accountId, view, folder = null) {
    const cache = this.caches.get(accountId);
    if (!cache) return [];
    const paths = Object.keys(cache.boxes);
    const having = (ok) => paths.filter((p) => ok(roleOf(cache, p)));
    switch (view) {
      case 'inbox': case 'unread': case 'vip': return having((r) => r === 'inbox');
      case 'folder': return paths.filter((p) => p === folder);
      case 'starred': return having((r) => r !== 'trash' && r !== 'junk');
      case 'everything': return paths;
      case 'archive': return having((r) => r === 'archive' || r === 'all');
      default: return VIEW_ROLES[view] ? having((r) => r === VIEW_ROLES[view]) : [];
    }
  }
  olderOnServer(accountId, folderPath) {
    const box = boxIn(this, accountId, folderPath);
    return box ? Math.max(0, (box.exists || 0) - this.windowOf(accountId, folderPath)) : 0;
  }
  olderFolders(accountId, view, folder = null) {
    if (!OLDER_VIEWS.includes(view)) return [];
    return this.viewFolders(accountId, view, folder).filter((p) => (this.caches.get(accountId).boxes[p].extra || 0) < this.limits.extra)
      .map((p) => ({ path: p, more: this.olderOnServer(accountId, p) })).filter((f) => f.more > 0);
  }
  olderCount({ scope = 'all', view = 'inbox', folder = null } = {}) {
    return this.scopeAccounts(scope).flatMap((acc) => this.olderFolders(acc.id, view, folder)).reduce((n, f) => n + f.more, 0);
  }
  olderState(opts = {}) {
    const { scope = 'all', view = 'inbox', folder = null } = opts;
    let server = 0;
    const accs = view === 'saved' ? [] : this.scopeAccounts(scope);
    for (const acc of accs) for (const p of this.viewFolders(acc.id, view, folder)) server += this.olderOnServer(acc.id, p);
    return { more: this.olderCount(opts), server };
  }
  loadOlder({ scope = 'all', view = 'inbox', folder = null } = {}) {
    const key = JSON.stringify([scope, view, folder]);
    if (this.loading.has(key)) return this.loading.get(key);
    const job = (async () => {
      const errors = [];
      await Promise.all(this.scopeAccounts(scope).map(async (acc) => {
        for (const { path: p } of this.olderFolders(acc.id, view, folder)) {
          const box = this.caches.get(acc.id).boxes[p];
          const before = box.extra || 0;
          const extra = Math.min(this.limits.extra, before + this.limits.batch);
          box.extra = extra;
          try { await this.syncFolderAndNotify(acc, p); } catch (err) {
            const now = boxIn(this, acc.id, p);
            if (now && now.extra === extra) now.extra = before;
            if (!this.closed && this.accounts.includes(acc)) errors.push(`${acc.email}: ${friendlyError(err, acc)}`);
            return;
          }
        }
      }));
      if (errors.length) throw new Error(errors.join('\n'));
    })().finally(() => this.loading.delete(key));
    this.loading.set(key, job);
    return job;
  }
  foundKey(accountId, folderPath) { return `${accountId}\n${folderPath}`; }
  foundIn(accountId, folderPath) {
    const entry = this.found.get(this.foundKey(accountId, folderPath));
    const box = boxIn(this, accountId, folderPath);
    return entry && box && entry.uidValidity === box.uidValidity ? entry : null;
  }
  olderHits(accountId, folderPath, query) {
    const entry = this.foundIn(accountId, folderPath);
    return entry ? [...entry.hits.values()].filter((h) => h.query === query).map((h) => h.msg) : [];
  }
  olderHit(accountId, folderPath, uid) { const hit = this.foundIn(accountId, folderPath)?.hits.get(Number(uid)); return hit ? hit.msg : null; }
  pruneFound(accountId, folderPath) {
    const key = this.foundKey(accountId, folderPath);
    const entry = this.found.get(key);
    if (!entry) return;
    const box = this.caches.get(accountId).boxes[folderPath];
    if (!box || box.uidValidity !== entry.uidValidity || !box.exists) this.found.delete(key);
    else { const first = minUid(box.messages); for (const uid of [...entry.hits.keys()]) if (uid >= first) entry.hits.delete(uid); }
  }
  refreshFound(accountId, folderPath, asked, kept) {
    const entry = this.foundIn(accountId, folderPath);
    if (!entry || !asked.length || !Array.isArray(kept)) return;
    const now = new Map(this.applyPending(accountId, folderPath, kept).map((r) => [r.uid, r]));
    for (const uid of asked) {
      const hit = entry.hits.get(uid);
      if (!hit) continue;
      const row = now.get(uid);
      if (!row) entry.hits.delete(uid); else for (const k of ['unread', 'starred', 'answered']) if (k in row) hit.msg[k] = row[k];
    }
  }
  async searchServer({ scope = 'all', view = 'inbox', folder = null, query = '', resume = false } = {}) {
    const text = String(query || '').trim().slice(0, 500);
    const key = text.toLowerCase();
    const out = { more: 0, errors: [], remaining: 0 };
    if (key.length < this.search.min || view === 'saved') return out;
    const criteria = view === 'unread' ? { seen: false } : view === 'starred' ? { flagged: true } : {};
    const id = JSON.stringify([scope, view, folder, key]);
    let run = this.searching;
    if (!resume || !run || run.id !== id) {
      run = { id, queue: new Map() };
      const todo = (acc) => this.viewFolders(acc.id, view, folder).filter((p) => this.olderOnServer(acc.id, p) > 0);
      for (const acc of this.scopeAccounts(scope)) if (this.caches.get(acc.id)) run.queue.set(acc.id, todo(acc));
      this.searching = run;
    }
    await Promise.all([...run.queue].map(async ([accountId, paths]) => {
      const batch = paths.splice(0, this.search.folders);
      const acc = this.accounts.find((a) => a.id === accountId);
      const cache = acc && this.caches.get(acc.id);
      if (!cache) { paths.length = 0; return; }
      for (const p of batch) {
        if (this.searching !== run) return;
        const box = cache.boxes[p];
        if (!box || this.olderOnServer(acc.id, p) === 0) continue;
        const prior = this.foundIn(acc.id, p);
        const known = new Map(prior ? [...prior.hits].map(([uid, h]) => [uid, h.msg]) : []);
        const role = roleOf(cache, p);
        let res;
        try {
          res = await this.session(acc).searchFolder(p, text, { below: box.messages.length ? minUid(box.messages) : null, limit: this.search.hits, known,
            uidValidity: box.uidValidity, signals: role === 'inbox', criteria, gmail: role !== 'trash' && role !== 'junk' });
        } catch (err) {
          paths.length = 0;
          if (this.searching === run && !this.closed && this.accounts.includes(acc)) out.errors.push(`${acc.email}: ${friendlyError(err, acc)}`);
          return;
        }
        if (this.searching !== run) return;
        this.keepHits(acc, p, key, res);
        out.more += Math.max(0, res.total - res.messages.length);
      }
    }));
    for (const paths of run.queue.values()) out.remaining += paths.length;
    return out;
  }
  keepHits(acc, folderPath, query, res) {
    const box = this.accounts.includes(acc) && boxIn(this, acc.id, folderPath);
    if (!box || box.uidValidity !== res.uidValidity) return;
    const key = this.foundKey(acc.id, folderPath);
    let entry = this.found.get(key);
    if (!entry || entry.uidValidity !== res.uidValidity) { entry = { uidValidity: res.uidValidity, hits: new Map() }; this.found.set(key, entry); }
    for (const h of entry.hits.values()) if (h.query === query) h.query = null;
    const first = minUid(box.messages);
    for (const m of this.applyPending(acc.id, folderPath, res.messages)) {
      if (m.uid >= first) continue;
      const prior = entry.hits.get(m.uid);
      if (prior) { Object.assign(prior.msg, m); prior.query = query; entry.hits.delete(m.uid); }
      entry.hits.set(m.uid, prior || { msg: m, query });
    }
    for (const uid of [...entry.hits.keys()]) { if (entry.hits.size <= this.search.kept) break; entry.hits.delete(uid); }
  }
  locate(id) {
    const { accountId, folder, uid } = decodeId(id);
    const acc = this.account(accountId);
    const cache = this.caches.get(accountId);
    const box = cache.boxes[folder];
    const cached = box && box.messages.find((m) => m.uid === uid);
    const msg = cached || this.olderHit(accountId, folder, uid);
    if (!msg) throw new Error(t('errors.message.missing'));
    return { acc, cache, box, msg, folder, uid, older: !cached };
  }
  async rawSource(id) {
    if (isSaved(id)) {
      const item = this.saved.find((s) => s.id === id);
      if (!item) throw new Error(t('errors.message.savedMissing'));
      return fs.readFileSync(this.file('saved', item.file));
    }
    const { acc, box, folder, uid } = this.locate(id);
    const file = this.bodyFile(acc, box, folder, uid);
    return fs.existsSync(file) ? fs.readFileSync(file) : this.download(acc, box, folder, uid, file, false);
  }
  bodyFile(acc, box, folder, uid) { return this.file('bodies', acc.id, `${sha(`${folder}|${box.uidValidity}|${uid}`)}.eml`); }
  download(acc, box, folder, uid, file, background) {
    const running = this.downloads.get(file);
    if (running && (background || !running.background)) return running.raw;
    const entry = { background };
    entry.raw = new Promise((resolve, reject) => (entry.settle = { resolve, reject }));
    if (running) entry.raw.then(running.settle.resolve, () => {});
    this.session(acc).fetchSource(folder, uid, { background }).then((raw) => {
      const now = this.caches.get(acc.id);
      if (this.accounts.includes(acc) && now && now.boxes[folder] && now.boxes[folder].uidValidity === box.uidValidity) {
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          const tmp = `${file}.${crypto.randomUUID()}.tmp`;
          fs.writeFileSync(tmp, raw); fs.renameSync(tmp, file);
        } catch (_) {}
      }
      return raw;
    }).finally(() => { if (this.downloads.get(file) === entry) this.downloads.delete(file); }).then(entry.settle.resolve, entry.settle.reject);
    this.downloads.set(file, entry);
    return entry.raw;
  }
  async downloaded(id, { now = false } = {}) {
    if (isSaved(id)) return true;
    const { acc, box, folder, uid } = this.locate(id);
    const file = this.bodyFile(acc, box, folder, uid);
    if (!fs.existsSync(file)) await (now ? this.rawSource(id) : this.download(acc, box, folder, uid, file, true));
    return fs.existsSync(file);
  }
  async readableSource(id) {
    if (isSaved(id)) return null;
    const { acc, box, msg, folder, uid } = this.locate(id);
    const file = this.bodyFile(acc, box, folder, uid);
    const session = this.session(acc);
    const running = this.downloads.get(file);
    if ((msg.size || 0) <= PREFETCH.maxBytes || typeof session.fetchReadable !== 'function' || (running && !running.background) || fs.existsSync(file)) return null;
    let source = null;
    try { source = await session.fetchReadable(folder, uid); } catch (_) {}
    if (!source) return null;
    this.download(acc, box, folder, uid, file, true).catch(() => {});
    return source;
  }
  async prefetch(accountId) {
    if (this.closed || this.prefetching.has(accountId)) return;
    this.prefetching.add(accountId);
    try {
      const acc = this.account(accountId);
      const cache = this.caches.get(accountId);
      this.pruneBodies(acc, cache);
      const inbox = cache.folders.find((f) => f.role === 'inbox');
      const box = inbox && cache.boxes[inbox.path];
      if (!box) return;
      for (const m of [...box.messages].sort((a, b) => b.date - a.date).slice(0, PREFETCH.count)) {
        if (this.closed || !this.accounts.includes(acc)) return;
        const file = this.bodyFile(acc, box, inbox.path, m.uid);
        if (m.size > PREFETCH.maxBytes || fs.existsSync(file)) continue;
        await this.download(acc, box, inbox.path, m.uid, file, true);
      }
    } catch (_) {} finally { this.prefetching.delete(accountId); }
  }
  pruneBodies(acc, cache) {
    const dir = this.file('bodies', acc.id);
    if (!fs.existsSync(dir)) return;
    const keep = new Set();
    for (const [folder, box] of Object.entries(cache.boxes)) {
      for (const m of box.messages) keep.add(path.basename(this.bodyFile(acc, box, folder, m.uid)));
      const found = this.foundIn(acc.id, folder);
      if (found) for (const uid of found.hits.keys()) keep.add(path.basename(this.bodyFile(acc, box, folder, uid)));
    }
    for (const name of fs.readdirSync(dir)) if (name.endsWith('.eml') && !keep.has(name)) fs.rmSync(path.join(dir, name), { force: true });
  }
  async getMessage(id, { fast = false } = {}) {
    const skeleton = fast ? await this.readableSource(id) : null;
    const parsed = await simpleParser(skeleton || (await this.rawSource(id)));
    const omitted = (a) => {
      const v = skeleton && a.headers && typeof a.headers.get === 'function' ? a.headers.get(util.OMITTED.toLowerCase()) : null;
      return v != null && /^\d+$/.test(String(v)) ? Number(v) : null;
    };
    const at = isSaved(id) ? null : this.locate(id);
    const base = at ? this.publicMessage(at.acc, at.folder, at.msg) : { ...this.saved.find((s) => s.id === id) };
    let html = parsed.html ? util.sanitizeHtml(parsed.html) : util.textToHtml(parsed.text || '');
    if (skeleton) html = html.replace(/data:image\/[\w.+-]+;base64,(?=["')\s>]|$)/gi, BLANK_IMAGE);
    const part = invite.calendarPart(parsed.attachments);
    const body = new Set(part ? part.hidden : []);
    const addr = util.addressFromParsed;
    return {
      ...(skeleton ? { partial: true } : {}), ...base, from: addr(parsed.from)[0] || base.from, to: addr(parsed.to), cc: addr(parsed.cc), bcc: addr(parsed.bcc),
      replyTo: addr(parsed.replyTo), subject: parsed.subject || base.subject || '', date: parsed.date ? parsed.date.getTime() : base.date,
      messageId: parsed.messageId || null, inReplyTo: parsed.inReplyTo || null, references: [].concat(parsed.references || []), html, isHtml: Boolean(parsed.html),
      unsubscribe: util.unsubscribeInfo(parsed), text: parsed.text || util.htmlToPlain(parsed.html || ''),
      invite: part ? this.readInvite(parsed, part, base.accountId) : null, attachments: (parsed.attachments || []).map((a, index) => ({
        index, filename: a.filename || t('native.attachments.defaultNumbered', { number: index + 1 }), contentType: a.contentType, size: omitted(a) ?? a.size,
        related: Boolean(a.related || (a.contentDisposition === 'inline' && a.cid)), ...(body.has(index) ? { calendar: true } : {})
      })).filter((a) => !a.related) };
  }
  ownAddresses(accountId = null) {
    const accs = this.accounts.filter((a) => !accountId || a.id === accountId);
    return (accs.length ? accs : this.accounts).flatMap((a) => this.identities(a).map((i) => i.address.toLowerCase()));
  }
  readInvite(parsed, part, accountId) {
    const a = parsed.attachments[part.index];
    return invite.readInvite(a && a.content ? a.content.toString('utf8') : '', { me: this.ownAddresses(accountId), method: part.method });
  }
  async inviteSource(id) {
    const parsed = await simpleParser(await this.rawSource(id));
    const part = invite.calendarPart(parsed.attachments);
    const a = part && parsed.attachments[part.index];
    if (!a || !a.content) return null;
    return { text: a.content.toString('utf8'), method: part.method, accountId: isSaved(id) ? null : this.locate(id).acc.id };
  }
  async attachment(id, index) {
    const a = ((await simpleParser(await this.rawSource(id))).attachments || [])[index];
    if (!a) throw new Error(t('errors.attachment.missing'));
    const type = a.headers && typeof a.headers.get === 'function' ? a.headers.get('content-type') : null;
    const charset = (type && type.params && type.params.charset) || null;
    return { filename: a.filename || t('native.attachments.defaultNumbered', { number: index + 1 }), content: a.content, contentType: a.contentType, charset };
  }
  async setFlags(id, flags) { this.locate(id); const { error } = await this.setFlagsMany([id], flags); if (error) throw new Error(error); }
  async setFlagsMany(ids, flags) {
    const patch = {};
    for (const k of ['unread', 'starred', 'answered']) if (flags[k] !== undefined) patch[k] = Boolean(flags[k]);
    const found = [];
    for (const id of new Set(ids)) { const at = tryLocate(this, id); if (at) found.push({ id, ...at }); }
    const accounts = new Set(found.map((f) => f.acc.id));
    for (const f of found) {
      f.hold = this.holdPending(f.acc.id, f.folder, f.uid, patch, f.msg);
      f.recount = f.older && patch.unread !== undefined ? this.recountOf(f.acc.id, f.folder, f.uid, f.msg) : null;
      Object.assign(f.msg, patch);
      if (f.recount) { this.recounts.set(f.recount.key, f.recount); this.recount(f.recount); }
    }
    for (const id of accounts) this.changed(id);
    const groups = new Map();
    for (const f of found) slot(groups, `${f.acc.id}\u0000${f.folder}`).push(f);
    await Promise.all([...groups.values()].map((group) => this.flagGroup(group, patch)));
    const failed = found.filter((f) => f.error);
    if (failed.length) for (const id of accounts) this.changed(id);
    return { done: found.filter((f) => !f.error).map((f) => f.id), failed: failed.map((f) => f.id), error: failed.length ? failed[0].error : null };
  }
  async flagGroup(group, patch) {
    const { acc, folder } = group[0];
    try {
      await Promise.all(group.map((f) => f.hold.before));
      await this.session(acc).setFlagsMany(folder, group.map((f) => f.uid), patch);
      for (const f of group) f.hold.confirm();
    } catch (err) {
      const error = friendlyError(err, acc);
      const stored = new Set(Array.isArray(err && err.stored) ? err.stored : []);
      for (const f of group) {
        if (stored.has(f.uid)) f.hold.confirm();
        else { f.error = error; Object.assign(tryLocate(this, f.id)?.msg || f.msg, f.hold.rollback()); if (f.recount) this.recount(f.recount); }
      }
    } finally { for (const f of group) f.hold.release(); }
  }
  recountOlder(box, n) { if (n && box && Number.isInteger(box.olderUnseen)) box.olderUnseen = Math.max(0, box.olderUnseen + n); }
  recountOf(accountId, folder, uid, msg) {
    const key = this.pendingKey(accountId, folder, uid);
    return this.recounts.get(key) || { key, accountId, folder, uid, msg, out: false, box: this.caches.get(accountId).boxes[folder],
      basis: Boolean(msg.unread), applied: 0 };
  }
  recount(r) { const want = (!r.out && r.msg.unread ? 1 : 0) - (r.basis ? 1 : 0); this.recountOlder(r.box, want - r.applied); r.applied = want; }
  carryRecounts(accountId, folderPath, kept) {
    const box = this.caches.get(accountId).boxes[folderPath];
    const rows = new Map((Array.isArray(kept) ? kept : []).map((k) => [k.uid, k]));
    for (const r of this.recounts.values()) {
      if (r.accountId !== accountId || r.folder !== folderPath) continue;
      const row = rows.get(r.uid);
      Object.assign(r, { box: row ? box : null, basis: Boolean(row && row.unread), applied: 0 });
      this.recount(r);
    }
  }
  removeFromCache(acc, folder, uid) {
    const box = this.caches.get(acc.id).boxes[folder];
    const msg = box && box.messages.find((m) => m.uid === uid);
    if (box) box.messages = box.messages.filter((m) => m.uid !== uid);
    const entry = this.foundIn(acc.id, folder);
    const hit = entry && entry.hits.get(uid);
    const recount = hit ? this.recountOf(acc.id, folder, uid, hit.msg) : null;
    if (hit) { entry.hits.delete(uid); recount.out = true; this.recount(recount); }
    return Object.assign(() => {
      const now = boxIn(this, acc.id, folder);
      if (!now) return;
      if (msg && !now.messages.some((m) => m.uid === uid)) now.messages.push(msg);
      if (hit && this.foundIn(acc.id, folder) === entry) { entry.hits.set(uid, hit); recount.out = false; this.recount(recount); }
    }, { recount });
  }
  async withPendingMany(acc, folder, items, op) {
    const holds = items.map(({ uid, putBack }) => {
      const hold = this.holdPending(acc.id, folder, uid, { removed: true });
      if (putBack.recount) this.recounts.set(putBack.recount.key, putBack.recount);
      return hold;
    });
    try { await Promise.all(holds.map((h) => h.before)); return await op(); } finally { for (const h of holds) h.release(); }
  }
  resolve(ids, out, same = new Map()) {
    const entries = [];
    const first = new Map();
    for (const id of ids) {
      let at;
      try { at = this.locate(id); } catch (err) { out.set(id, new Error(friendlyError(err))); continue; }
      const key = this.pendingKey(at.acc.id, at.folder, at.uid);
      if (first.has(key)) { if (first.get(key) !== id) same.set(id, first.get(key)); continue; }
      first.set(key, id);
      entries.push({ id, acc: at.acc, folder: at.folder, uid: at.uid, msg: at.msg, uidValidity: at.box ? at.box.uidValidity : null });
    }
    return entries;
  }
  shareAnswers(out, same) { for (const [id, first] of same) out.set(id, out.get(first)); }
  groupByFolder(entries) {
    const groups = new Map();
    for (const e of entries) {
      const make = () => ({ acc: e.acc, folder: e.folder, uidValidity: e.uidValidity, items: [] });
      slot(groups, [e.acc.id, e.folder, e.uidValidity].join('\n'), make).items.push(e);
    }
    return [...groups.values()];
  }
  async sendGroup(group, send) {
    const { acc, folder, items } = group;
    const stoppable = group.stoppable !== false;
    if (this.stopping && stoppable) {
      const stopped = Object.assign(new Error(t('errors.connection.closed')), { unsent: true });
      for (const it of items) Object.assign(it, { putBack: () => {}, result: { error: stopped } });
      return items;
    }
    const box = this.caches.get(acc.id).boxes[folder];
    for (const it of items) it.putBack = !box || String(box.uidValidity) === String(group.uidValidity) ? this.removeFromCache(acc, folder, it.uid) : () => {};
    this.changed(acc.id);
    let results;
    try {
      const stopped = stoppable ? () => this.stopping : null;
      results = await this.withPendingMany(acc, folder, items, () => send(items.map((it) => it.uid), group.uidValidity, stopped));
    } catch (err) { results = new Map(items.map((it) => [it.uid, { error: err }])); }
    for (const it of items) it.result = results.get(it.uid) || { error: new Error(t('errors.move.unknown')) };
    return items;
  }
  failed(group, it, err, folders) {
    if (rebuiltFolder(err)) group.resync.add(group.folder); else { it.putBack(); if (unsure(err)) for (const p of folders) group.resync.add(p); }
    return notMoved(err);
  }
  async moveAll(ids, destination) {
    const out = new Map();
    const same = new Map();
    await this.moveEntries(this.resolve(ids, out, same), destination, out);
    this.shareAnswers(out, same);
    return out;
  }
  moveEntries(entries, destination, out) { return this.tracked(this.sendMoves(entries, destination, out)); }
  tracked(p) {
    this.batches.add(p);
    const done = () => this.batches.delete(p); p.then(done, done);
    return p;
  }
  stopBatches() {
    this.stopping = true;
    if (!this.batches.size) return null;
    return (async () => { while (this.batches.size) await Promise.allSettled([...this.batches]); })();
  }
  async sendMoves(entries, destination, out) {
    for (const group of this.groupByFolder(entries)) {
      if (group.folder === destination) { for (const it of group.items) out.set(it.id, null); continue; }
      const { acc, folder } = group;
      group.resync = new Set();
      let moved = 0;
      const send = (uids, expectUidValidity, stopped) => this.session(acc).moveMany(folder, uids, destination, { expectUidValidity, stopped });
      for (const it of await this.sendGroup(group, send)) {
        const r = it.result;
        if (r.error) { out.set(it.id, this.failed(group, it, r.error, [folder, destination])); continue; }
        moved++; // servers without UIDPLUS do not report the new uid, so such a move cannot be undone
        if (r.uid && r.uidValidity) this.rememberMove(it.id, { accountId: acc.id, folder, destination, uid: r.uid, uidValidity: r.uidValidity, msg: it.msg });
        this.noteMove(acc.id, it.msg.messageId, destination, folder);
        out.set(it.id, null);
      }
      this.changed(acc.id);
      if (moved && this.caches.get(acc.id).boxes[destination]) group.resync.add(destination);
      this.resync(acc, group.resync);
    }
  }
  async move(id, destination) { const err = (await this.moveAll([id], destination)).get(id); if (err) throw err; }
  async moveMany(ids, destination) { return answers(ids, await this.moveAll(ids, destination), () => ({})); }
  resync(acc, folders) {
    const cache = this.caches.get(acc.id);
    if (!cache || this.stopping) return;
    for (const p of new Set(folders)) if (cache.boxes[p] || cache.folders.some((f) => f.path === p)) this.syncFolderAndNotify(acc, p).catch(() => {});
  }
  rememberMove(id, record) {
    const now = Date.now();
    for (const [key, r] of this.undoable) if (now - r.at > UNDO_MS) this.undoable.delete(key);
    this.undoable.set(id, { ...record, at: now });
  }
  canUndo(id) { return this.undoable.has(id); }
  noteMove(accountId, messageId, folder, source = null) {
    const key = messageKey(messageId);
    const cache = this.caches.get(accountId);
    if (!key || !cache) return;
    const moves = Array.isArray(cache.moves) ? cache.moves : [];
    const prev = moves.filter((m) => m.id === key && (source == null || m.folder === source)).pop();
    const past = [...((prev && prev.past) || []), ...(source ? [source] : [])].filter((f) => f !== folder).slice(-MOVE_PAST);
    const rest = moves.filter((m) => !(m.id === key && (source == null || m === prev)));
    rest.push({ id: key, folder, past });
    cache.moves = rest.slice(-MOVES_KEPT);
    this.persistCache(accountId);
  }
  async findMoved(accountId, messageId, from = null) {
    const key = messageKey(messageId);
    const cache = this.caches.get(accountId);
    const mine = key && cache && Array.isArray(cache.moves) ? cache.moves.filter((m) => m.id === key && (from == null || (m.past || []).includes(from))) : [];
    const last = mine[mine.length - 1];
    if (!last || !cache.folders.some((f) => f.path === last.folder)) return null;
    let uid = this.uidByMessageId(accountId, last.folder, messageId);
    if (!uid) { await this.openFolder(accountId, last.folder); uid = this.uidByMessageId(accountId, last.folder, messageId); }
    return uid ? encodeId(accountId, last.folder, uid) : null;
  }
  undoAll(ids) { return this.tracked(this.sendUndos(ids)); }
  async sendUndos(ids) {
    const out = new Map(); const groups = new Map();
    for (const id of new Set(ids)) {
      const rec = this.undoable.get(id); this.undoable.delete(id);
      if (!rec || Date.now() - rec.at > UNDO_MS) out.set(id, new Error(t('errors.undo.expired')));
      else slot(groups, [rec.accountId, rec.destination, rec.uidValidity, rec.folder].join('\n')).push({ id, rec, uid: rec.uid });
    }
    for (const items of groups.values()) {
      const { accountId, destination, folder, uidValidity } = items[0].rec;
      const acc = this.account(accountId);
      const group = { acc, folder: destination, uidValidity, items, resync: new Set() };
      const send = (uids, v, stopped) => this.session(acc).moveMany(destination, uids, folder, { expectUidValidity: uidValidity, stopped });
      for (const it of await this.sendGroup(group, send)) {
        const { rec, result: r } = it;
        const err = r.error;
        if (!err) {
          const box = this.caches.get(acc.id).boxes[folder]; // back at once: with the new uid cached, the follow-up sync won't report it as new mail
          if (box && r.uid && !box.messages.some((m) => m.uid === r.uid)) box.messages.push({ ...rec.msg, uid: r.uid });
          this.noteMove(acc.id, rec.msg.messageId, folder, destination);
          if (box) group.resync.add(folder);
          out.set(it.id, r.uid ? encodeId(acc.id, folder, r.uid) : null);
        } else if (err.refused === true) {
          it.putBack();
          this.keepMovedRow(acc, rec, group.resync);
          if (!this.undoable.has(it.id)) this.undoable.set(it.id, rec);
          out.set(it.id, notMoved(err));
        } else if (rebuiltFolder(err)) {
          group.resync.add(destination);
          out.set(it.id, Object.assign(new Error(t('errors.undo.rebuilt')), { code: 'rebuilt' }));
        } else {
          if (!unsure(err)) it.putBack();
          group.resync.add(destination);
          if (unsure(err)) group.resync.add(folder);
          out.set(it.id, notMoved(err));
        }
      }
      this.changed(acc.id); this.resync(acc, group.resync);
    }
    return out;
  }
  async undoMove(id) { const r = (await this.undoAll([id])).get(id); if (r instanceof Error) throw r; return r; }
  async undoMany(ids) { return answers(ids, await this.undoAll(ids), (r) => ({ restored: r || null })); }
  keepMovedRow(acc, rec, resync) {
    const box = this.caches.get(acc.id).boxes[rec.destination];
    if (!box || box.messages.some((m) => m.uid === rec.uid)) return;
    if (rec.msg && String(box.uidValidity) === String(rec.uidValidity)) box.messages.push({ ...rec.msg, uid: rec.uid }); else resync.add(rec.destination);
  }
  messageAccount(id) {
    if (!isSaved(id)) return this.account(decodeId(id).accountId);
    const s = this.saved.find((x) => x.id === id);
    return s ? this.account(s.accountId) : null;
  }
  async createFolder(accountId, name) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error(t('errors.folder.nameRequired'));
    if (clean.length > 100 || /[\\/%*]/.test(clean)) throw new Error(t('errors.folder.invalidName'));
    const acc = this.account(accountId);
    const cache = this.caches.get(acc.id);
    if (cache.folders.some((f) => (f.name || '').toLowerCase() === clean.toLowerCase())) throw new Error(t('errors.folder.duplicate'));
    const created = await this.session(acc).createFolder(clean);
    cache.folders = await this.session(acc).listFolders();
    this.changed(acc.id);
    return created;
  }
  async archive(id) {
    const { acc } = this.locate(id);
    const target = this.archiveFolder(acc.id);
    if (!target) throw new Error(t('errors.folder.noArchive'));
    await this.move(id, target.path);
  }
  async remove(id, opts = {}) { const r = (await this.removeAll([id], opts)).get(id); if (r instanceof Error) throw r; return r; }
  async removeAll(ids, { force = false } = {}) {
    const out = new Map(); const toTrash = new Map();
    const forGood = []; const mail = [];
    for (const id of ids) { if (!isSaved(id)) mail.push(id); else { this.deleteSaved(id); out.set(id, 'deleted'); } }
    const same = new Map();
    for (const e of this.resolve(mail, out, same)) {
      const trash = this.folderByRole(e.acc.id, 'trash');
      if (trash && trash.path !== e.folder) slot(toTrash, `${e.acc.id}\n${trash.path}`, () => ({ path: trash.path, entries: [] })).entries.push(e);
      else if (!trash && !force) out.set(e.id, 'confirm'); else forGood.push(e);
    }
    for (const { path, entries } of toTrash.values()) {
      const moved = new Map(); await this.moveEntries(entries, path, moved);
      for (const [id, err] of moved) out.set(id, err || 'trash');
    }
    await this.deleteEntries(forGood, out);
    this.shareAnswers(out, same);
    return out;
  }
  async deleteForGood(ids, out, opts = {}) {
    const same = new Map();
    await this.deleteEntries(this.resolve(ids, out, same), out, opts);
    this.shareAnswers(out, same);
  }
  deleteEntries(entries, out, { stoppable = true } = {}) { return this.tracked(this.sendDeletes(entries, out, stoppable)); }
  async sendDeletes(entries, out, stoppable) {
    for (const group of this.groupByFolder(entries)) {
      const { acc, folder } = group;
      group.stoppable = stoppable;
      group.resync = new Set();
      const send = (uids, expectUidValidity, stopped) => this.session(acc).deleteMany(folder, uids, { expectUidValidity, stopped });
      for (const it of await this.sendGroup(group, send)) out.set(it.id, it.result.error ? this.failed(group, it, it.result.error, [folder]) : 'deleted');
      this.changed(acc.id); this.resync(acc, group.resync);
    }
  }
  async removeMany(ids, opts = {}) { return answers(ids, await this.removeAll(ids, opts), (r) => ({ where: r })); }
  async emptyFolder(accountId, folderPath) {
    const ids = this.listMessages({ scope: accountId, view: 'folder', folder: folderPath }).map((m) => m.id);
    const out = { total: ids.length, trashed: 0, deleted: 0, stayed: 0, unsure: 0, reasons: { stayed: null, unsure: null } };
    for (const r of (await this.removeAll(ids, { force: true })).values()) {
      if (r === 'trash') out.trashed++;
      else if (!(r instanceof Error)) out.deleted++;
      else { const kind = r.code === 'uncertain' ? 'unsure' : 'stayed'; out[kind]++; out.reasons[kind] ||= r.message; }
    }
    return out;
  }
  toggleVip(address) {
    const a = lowerAddr(address);
    const vips = new Set(this.settings.vips);
    if (!vips.delete(a)) vips.add(a);
    this.updateSettings({ vips: [...vips] });
    return vips.has(a);
  }
  async markSpam(id) {
    const { acc, msg } = this.locate(id);
    const a = lowerAddr(msg.from);
    if (!this.settings.spam.includes(a)) this.updateSettings({ spam: [...this.settings.spam, a] });
    const junk = this.folderByRole(acc.id, 'junk'); if (junk) await this.move(id, junk.path);
  }
  async saveToDevice(id) {
    const raw = await this.rawSource(id);
    const { acc, folder, msg } = this.locate(id);
    const pub = this.publicMessage(acc, folder, msg);
    const savedId = `saved:${crypto.randomUUID()}`;
    const file = `${savedId.slice(6)}.eml`;
    fs.mkdirSync(this.file('saved'), { recursive: true });
    fs.writeFileSync(this.file('saved', file), raw);
    this.saved.push({ ...pub, messageId: msg.messageId || null, id: savedId, file, role: 'saved', folder: null, starred: false, unread: false });
    writeJson(this.file('saved.json'), this.saved); this.emit('updated');
    return savedId;
  }
  deleteSaved(id) {
    const item = this.saved.find((s) => s.id === id); if (!item) return;
    fs.rmSync(this.file('saved', item.file), { force: true });
    this.saved = this.saved.filter((s) => s !== item);
    writeJson(this.file('saved.json'), this.saved); this.emit('updated');
  }
  async buildMail(acc, payload) {
    const from = this.identity(acc, payload.from || null);
    if (!from) throw new Error(t('errors.send.identity', { address: payload.from }));
    const inline = util.inlineDataImages(payload.html || '');
    const attach = (a) => (a.path ? { filename: a.filename || path.basename(a.path), path: a.path }
      : { filename: a.filename, content: Buffer.from(a.content, 'base64'), contentType: a.contentType });
    return { from: { name: from.name || acc.name || '', address: from.address }, to: addressList(payload.to), cc: addressList(payload.cc),
      bcc: addressList(payload.bcc), subject: payload.subject || '', html: inline.html || undefined,
      text: payload.text || (payload.html ? util.htmlToPlain(payload.html) : ''), inReplyTo: payload.inReplyTo || undefined,
      references: payload.references && payload.references.length ? payload.references : undefined, date: new Date(),
      attachments: [...(payload.attachments || []).map(attach), ...(await this.forwardAttachments(payload)), ...inline.attachments] };
  }
  async forwardAttachments(payload) {
    if (!payload.forwardId || !(payload.forwardIndexes || []).length) return [];
    const out = [];
    for (const index of payload.forwardIndexes) {
      const a = await this.attachment(payload.forwardId, index);
      out.push({ filename: a.filename, content: a.content, contentType: a.contentType });
    }
    return out;
  }
  contacts() {
    const map = new Map();
    const add = (a, weight) => {
      const key = lowerAddr(a);
      if (!key || !key.includes('@') || NO_REPLY.test(key)) return;
      const prev = slot(map, key, () => ({ name: '', address: a.address, score: 0 }));
      if (!prev.name && a.name) prev.name = a.name;
      prev.score += weight;
    };
    const own = new Set(this.ownAddresses());
    for (const cache of this.caches.values()) {
      for (const [folderPath, box] of Object.entries(cache.boxes)) {
        const sent = roleOf(cache, folderPath) === 'sent';
        for (const m of box.messages) { if (sent) (m.to || []).concat(m.cc || []).forEach((a) => add(a, 3)); else add(m.from, 1); }
      }
    }
    return [...map.values()].filter((c) => !own.has(c.address.toLowerCase())).sort((a, b) => b.score - a.score).map(({ name, address }) => ({ name, address }));
  }
  threadContacts(accountId, ids) {
    const cache = this.caches.get(accountId);
    const want = new Set((Array.isArray(ids) ? ids : []).map(messageKey).filter(Boolean));
    if (!cache || !want.size) return [];
    const inThread = (v) => Boolean(v) && want.has(messageKey(v));
    const hits = [];
    for (const box of Object.values(cache.boxes)) for (const m of box.messages) if (inThread(m.messageId) || inThread(m.inReplyTo)) hits.push(m);
    hits.sort((a, b) => (b.date || 0) - (a.date || 0));
    const own = new Set(this.ownAddresses());
    const people = new Map();
    for (const m of hits) {
      for (const a of [m.from, ...(m.replyTo || []), ...(m.to || []), ...(m.cc || [])]) {
        const key = lowerAddr(a);
        if (!key.includes('@') || own.has(key) || NO_REPLY.test(key)) continue;
        const prev = people.get(key);
        if (!prev) people.set(key, { name: (a && a.name) || '', address: a.address }); else if (!prev.name && a.name) prev.name = a.name;
      }
    }
    return [...people.values()];
  }
  relatedMessages(m, { limit = 10, skipRoles = [], skipSpam = false } = {}) {
    const ids = util.threadIds(m);
    const self = util.normId(m.messageId);
    const subject = util.baseSubject(m.subject);
    const own = new Set(this.ownAddresses());
    const people = (x) => [x.from, ...(x.to || []), ...(x.cc || [])].map((a) => lowerAddr(a && a.address)).filter(Boolean);
    const theirs = new Set(people(m).filter((a) => !own.has(a)));
    const seen = new Set();
    const hits = [];
    for (const acc of this.accounts) {
      const cache = this.caches.get(acc.id); if (!cache) continue;
      const role = (p) => roleOf(cache, p);
      const boxes = Object.entries(cache.boxes).filter(([p]) => !skipRoles.includes(role(p))).sort(([a], [b]) => Number(role(a) === 'all') - Number(role(b) === 'all'));
      for (const [folder, box] of boxes) {
        for (const r of box.messages) {
          const id = encodeId(acc.id, folder, r.uid);
          const mid = util.normId(r.messageId);
          if (id === m.id || (mid && mid === self) || (skipSpam && this.isSpam(r.from))) continue;
          const link = util.linked(ids, r);
          const similar = !link && subject && util.baseSubject(r.subject) === subject && people(r).some((a) => theirs.has(a));
          const key = mid || id;
          if ((!link && !similar) || seen.has(key)) continue;
          seen.add(key); hits.push({ acc, folder, r });
        }
      }
    }
    hits.sort((a, b) => (b.r.date || 0) - (a.r.date || 0));
    return hits.slice(0, limit).map(({ acc, folder, r }) => this.publicMessage(acc, folder, r));
  }
  related(id, references = []) {
    if (isSaved(id)) return [];
    const { msg } = this.locate(id);
    const named = Array.isArray(references) && references.length ? references : msg.references || [];
    const m = { id, messageId: msg.messageId, inReplyTo: msg.inReplyTo, references: named, subject: msg.subject, from: msg.from, to: msg.to, cc: msg.cc };
    return this.relatedMessages(m, { limit: RELATED_LIMIT, skipRoles: ['trash', 'junk'], skipSpam: true });
  }
  checkSend(payload) {
    const acc = this.account(payload.accountId);
    if (!this.identity(acc, payload.from || null)) throw new Error(t('errors.send.identity', { address: payload.from }));
    const people = [...addressList(payload.to), ...addressList(payload.cc), ...addressList(payload.bcc)];
    if (!people.length) throw new Error(t('errors.send.noRecipients'));
    for (const a of people) if (!EMAIL.test(a.address)) throw new Error(t('common.errors.invalidEmailValue', { address: a.address }));
    return acc;
  }
  async send(payload, { icalEvent = null } = {}) {
    const acc = this.checkSend(payload);
    const draft = this.draftEntry(payload.draftId);
    const mail = await this.buildMail(acc, payload);
    if (icalEvent) mail.icalEvent = { method: icalEvent.method, content: icalEvent.content, filename: 'invite.ics' };
    const raw = await this.session(acc).send(mail);
    if (this.accounts.includes(acc)) { // new account settings close the session the send started on, so the Sent copy goes through the current one
      const session = this.session(acc);
      const sent = this.folderByRole(acc.id, 'sent');
      if (sent && !session.savesSentCopy()) await session.append(sent.path, raw, ['\\Seen']).catch(() => {});
    }
    if (draft) await this.discardDraft(draft.id, draft).catch(() => {});
    if (payload.replyToId) await this.setFlags(payload.replyToId, { answered: true }).catch(() => {});
    this.syncAccount(acc.id).catch(() => {});
    return true;
  }
  async saveDraft(payload) {
    const acc = this.account(payload.accountId);
    const drafts = this.folderByRole(acc.id, 'drafts');
    if (!drafts) throw new Error(t('errors.folder.noDrafts'));
    const draft = this.draftEntry(payload.draftId);
    const mail = await this.buildMail(acc, payload);
    mail.messageId = `<${crypto.randomUUID()}@${mail.from.address.split('@')[1] || 'rukoo.invalid'}>`; // finds the draft again if the server reports no uid
    const raw = await ImapAccount.compose({ ...mail, keepBcc: true });
    const uid = await this.session(acc).append(drafts.path, raw, ['\\Seen', '\\Draft']);
    if (draft) await this.discardDraft(draft.id, draft).catch(() => {});
    await this.syncFolderInto(acc, drafts.path);
    this.changed(acc.id);
    const stored = uid || this.uidByMessageId(acc.id, drafts.path, mail.messageId);
    return stored ? encodeId(acc.id, drafts.path, stored) : null;
  }
  uidByMessageId(accountId, folderPath, messageId) {
    const box = this.caches.get(accountId).boxes[folderPath];
    const want = messageKey(messageId);
    const hit = want && box && box.messages.find((m) => m.messageId && messageKey(m.messageId) === want);
    return hit ? hit.uid : null;
  }
  messageIdentity(id) {
    const key = String(id || '');
    if (key.startsWith('saved:')) return this.saved.some((s) => s.id === key) ? { id: key } : null;
    const found = tryLocate(this, key); if (!found) return null;
    return { id: key, accountId: found.acc.id, folder: found.folder, uidValidity: found.box ? found.box.uidValidity : null, messageId: found.msg.messageId || null };
  }
  resolveMessage(ident) {
    if (!ident || typeof ident.id !== 'string' || !ident.id) return null;
    if (ident.id.startsWith('saved:')) return this.saved.some((s) => s.id === ident.id) ? ident.id : null;
    const found = tryLocate(this, ident.id);
    const want = messageKey(ident.messageId);
    const sameBox = found && found.box && String(found.box.uidValidity) === String(ident.uidValidity);
    if (sameBox && (!want || !found.msg.messageId || messageKey(found.msg.messageId) === want)) return ident.id;
    if (!want || !this.caches.get(ident.accountId)) return null;
    const uid = this.uidByMessageId(ident.accountId, ident.folder, ident.messageId);
    return uid ? encodeId(ident.accountId, ident.folder, uid) : null;
  }
  async discardDraft(id, found = null) {
    const out = new Map();
    await (found ? this.deleteEntries([found], out, { stoppable: false }) : this.deleteForGood([id], out, { stoppable: false }));
    const r = out.get(id); if (r instanceof Error) throw r;
  }
  draftEntry(draftId) { return draftId ? this.resolve([draftId], new Map())[0] || null : null; }
  async close() {
    this.closed = true; this.flush();
    await Promise.all([...this.sessions.values()].map((s) => s.close().catch(() => {})));
    this.sessions.clear();
  }
}
module.exports = { Engine, encodeId, decodeId, DEFAULT_SETTINGS, COLORS };
