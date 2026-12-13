'use strict';
// A Rukoo account in a browser page: what team chat needs of src/main/account/index.js, on fetch, Web Crypto and localStorage
// (rukoo.web.session: { v: 1, server, email, token, at }; never the password or the data key). Errors are AccountError with the code as
// message, which the bridge words. No records, export, password change or server choice.
const sessionRules = require('../../main/account/session-rules');
const { WORKSPACE_VERSIONS, validEmail, codesFor } = sessionRules;
const { accountApi } = require('../../main/window-values');
const { AccountError, serverUrl, createRequest } = require('./client');
const { normalizeEmail, unb64u, b64u, formatRecoveryKey, parseRecoveryKey, DEFAULT_KDF, createKeys } = require('./crypto');
const SESSION_KEY = 'rukoo.web.session';
const PLATFORM = 'web';
// A token an Authorization header can carry; the server's are name.<43 base64url characters>.
const TOKEN = /^[\x21-\x7e]{1,1000}$/;
const ERRORS = sessionRules.errorCodes(true);
const codeKey = (purpose, address) => `${purpose}\n${address}`;
function fail(code, status = 0, details = null) { const known = ERRORS.has(code) ? code : 'server'; return new AccountError(known, status, known, details); }
const translated = (err) => (err instanceof AccountError ? fail(err.code, err.status, err.details) : err);
const BROWSERS = [[/Edg(A|iOS)?\//, 'Edge'], [/OPR\//, 'Opera'], [/(Firefox|FxiOS)\//, 'Firefox'], [/(Chrome|CriOS|Chromium)\//, 'Chrome'], [/Safari\//, 'Safari']];
const SYSTEMS = [[/Android/, 'Android'], [/iPhone|iPad|iPod/, 'iOS'], [/Windows/, 'Windows'], [/Macintosh|Mac OS X/, 'macOS'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux']];
// The device list's name for this browser, such as "Firefox · Windows": a page can't learn the computer's name.
function browserDevice(userAgent) {
  const ua = String(userAgent || '');
  const first = (list, none) => (list.find(([pattern]) => pattern.test(ua)) || [null, none])[1];
  const browser = first(BROWSERS, 'Browser'); const system = first(SYSTEMS, '');
  return system ? `${browser} · ${system}` : browser;
}
// localStorage may be missing, refuse writes or throw on every access: what it refuses is kept in memory instead.
function sessionStore(storage) {
  const memory = new Map();
  return {
    get(key) { if (memory.has(key)) return memory.get(key); try { return storage ? storage.getItem(key) : null; } catch (_) { return null; } },
    set(key, value) { try { storage.setItem(key, value); memory.delete(key); } catch (_) { memory.set(key, value); } },
    remove(key) { memory.delete(key); try { if (storage) storage.removeItem(key); } catch (_) {} }
  };
}
function adopt(service, session, email) { service.session = session; service.state = { email, error: null }; }
function dropSession(service, session) {
  if (service.session !== session) return;
  service.state.error = null; service.forget(session);
  service.changedStatus();
}
class Emitter {
  constructor() { this.listeners = new Map(); }
  on(name, fn) { if (!this.listeners.has(name)) this.listeners.set(name, []); this.listeners.get(name).push(fn); return this; }
  addListener(name, fn) { return this.on(name, fn); }
  once(name, fn) {
    const wrapped = (...args) => { this.removeListener(name, wrapped); fn.apply(this, args); };
    wrapped.listener = fn; return this.on(name, wrapped);
  }
  // The most recently added copy, as Node's removeListener does.
  removeListener(name, fn) {
    const list = this.listeners.get(name) || []; const at = list.findLastIndex((f) => f === fn || f.listener === fn);
    if (at >= 0) list.splice(at, 1); return this;
  }
  off(name, fn) { return this.removeListener(name, fn); }
  listenerCount(name) { return (this.listeners.get(name) || []).length; }
  emit(name, ...args) {
    const list = [...(this.listeners.get(name) || [])]; for (const fn of list) fn.apply(this, args);
    return list.length > 0;
  }
}
class WebAccountService extends Emitter {
  constructor({ server, fetch, storage, subtle, argon2, now = Date.now, t = null, language = null, deviceName, userAgent, randomBytes, timeout }) {
    super();
    this.api = accountApi(() => this); this.address = serverUrl(server) || '';
    this.http = createRequest({ fetch, now, timeout }); this.keys = createKeys({ argon2id: argon2, subtle, randomBytes });
    this.store = sessionStore(storage); this.now = now;
    this.t = typeof t === 'function' ? t : null; this.language = typeof language === 'function' ? language : () => 'en';
    this.codes = new Map(); this.codeSeq = 0;
    const ua = userAgent !== undefined ? userAgent : globalThis.navigator && globalThis.navigator.userAgent;
    this.deviceName = String(deviceName || browserDevice(ua)).slice(0, 100);
    this.platform = PLATFORM; this.state = { email: null, error: null };
    Object.assign(this, { session: null, revoked: null, info: null, initializing: null, infoLoad: null });
  }
  get server() { return this.address; }
  get signedIn() { return Boolean(this.session); }
  status() {
    const error = this.state.error || null;
    return { server: this.server, defaultServer: this.server, signedIn: this.signedIn, email: this.signedIn ? this.state.email : null, lastSync: null,
      syncing: false, error, errorText: error && this.t ? this.t(`account.errors.${ERRORS.has(error) ? error : 'server'}`) : null,
      info: this.info && this.info.server === this.server ? this.info.data : null, pending: 0, counts: {} };
  }
  changedStatus() { this.emit('status', this.status()); }
  // This page's own sign-out or deletion ended session: a 401 another call got meanwhile was its doing, so that error goes.
  endedHere(session, by) {
    if (!this.session && this.state.error === 'signed_out' && this.revoked === session) { this.state.error = null; this.changedStatus(); }
    this.emit('ended', { tag: session.tag, by });
  }
  readSession() {
    let saved; try { saved = JSON.parse(this.store.get(SESSION_KEY) || 'null'); } catch (_) { return null; }
    if (!saved || typeof saved !== 'object' || saved.v !== 1 || saved.server !== this.server || !this.server) return null;
    if (typeof saved.email !== 'string' || !validEmail(saved.email) || typeof saved.token !== 'string' || !TOKEN.test(saved.token)) return null;
    return { server: saved.server, email: saved.email, token: saved.token, at: Number(saved.at) || 0 };
  }
  init() { if (!this.initializing) this.initializing = this.restore(); return this.initializing; }
  async restore() {
    const saved = this.readSession();
    if (saved) {
      const tag = await this.keys.sessionTag(saved.token);
      if (!this.session) adopt(this, { token: saved.token, server: saved.server, tag }, saved.email); // a sign-in meanwhile is newer
    }
    this.changedStatus(); this.infoLoad = this.server ? this.serverInfo().catch(() => null) : Promise.resolve(null);
    return this;
  }
  async storageChanged() {
    await this.init(); const saved = this.readSession();
    if (this.session ? saved && saved.token === this.session.token : !saved) return;
    const tag = saved ? await this.keys.sessionTag(saved.token) : null;
    const now = this.readSession();
    if ((now && now.token) !== (saved && saved.token)) return; // changed again while the tag was made: that change's event follows
    if (this.session && saved && saved.token === this.session.token) return;
    adopt(this, saved ? { token: saved.token, server: saved.server, tag } : null, saved ? saved.email : null); this.changedStatus();
  }
  forget(session = this.session) {
    if (session && this.session === session) this.session = null;
    const saved = this.readSession(); if (session && saved && saved.token === session.token) this.store.remove(SESSION_KEY);
  }
  // session: the one the call is for (a 401 answered after a sign-out or another sign-in says nothing of the current one); raw: the
  // server's own error comes back.
  async call(method, route, body, { auth = false, server, session = this.session, raw = false, headers, keepalive = false } = {}) {
    const to = server || (auth && session && session.server) || this.server; if (!to) throw fail('no_server');
    try {
      return await this.http(to, method, route, { body, token: auth ? session && session.token : undefined, headers, keepalive });
    } catch (err) {
      if (auth && err instanceof AccountError && err.status === 401) {
        if (session && this.session === session) {
          this.state.error = 'signed_out'; this.revoked = session;
          this.forget(session); this.changedStatus();
        }
        throw fail('signed_out', 401);
      }
      throw raw ? err : translated(err);
    }
  }
  // In the newest workspace protocol both sides speak (version 1 sends file names as a message's text), keeping the server's error
  // code and details for the engine. keepalive: sent as the page goes away.
  async workspaceCall(method, route, body, { session = this.session, keepalive = false } = {}) {
    if (!this.signedIn || !session) throw fail('signed_out'); const headers = { 'rukoo-workspace-version': String(this.workspaceVersion(session.server)) };
    return this.call(method, route, body, { auth: true, session, raw: true, headers, keepalive });
  }
  workspaceVersion(server) { return sessionRules.workspaceVersion(this.info, server); }
  get sessionTag() { return this.session ? this.session.tag : null; }
  async serverInfo(url = this.server) { return sessionRules.serverInfo(this, url, fail, (info) => { this.info = info; }); }
  device() { return { name: this.deviceName, platform: this.platform }; }
  checkNew(email, password) { sessionRules.checkNew(this, email, password, fail); }
  async requestCode(input) { return sessionRules.requestCode(this, input, { fail, language: () => this.language(), keyFor: codeKey, fixedServer: true }); }
  emailCodeFor(purpose, address, at, typed) {
    const getHeld = () => { const held = this.codes.get(codeKey(purpose, address)); return held?.server === at ? held : null; };
    return sessionRules.emailCodeFor(typed, getHeld, () => this.now(), fail);
  }
  settleCode(purpose, address, emailCode, err = null) { sessionRules.settleCode(this.codes, () => codeKey(purpose, address), emailCode, err); }
  async signUp({ email, password, invite, workspaceInvite, emailCode: typed }) {
    const address = normalizeEmail(email); this.checkNew(address, password);
    const at = this.server; if (!at) throw fail('no_server');
    const invitation = await sessionRules.signupInvite(this, { address, at, workspaceInvite, invite, typed }, fail);
    const k = this.keys; const salt = k.randomBytes(16);
    const kdf = { ...DEFAULT_KDF }; const dataKey = k.randomBytes(32);
    const recoveryKey = k.randomBytes(20);
    const { authKey, wrapKey } = await k.passwordKeys(password, salt, kdf, at);
    const { recoveryAuth, recoveryWrap } = await k.recoveryKeys(recoveryKey, at);
    let body;
    try {
      body = { email: address, ...invitation.fields, kdf, salt: b64u(salt), authKey: b64u(authKey), wrappedKey: b64u(await k.wrapDataKey(wrapKey, dataKey)),
        recoveryAuth: b64u(recoveryAuth), recoveryWrappedKey: b64u(await k.wrapDataKey(recoveryWrap, dataKey)), device: this.device() };
    } finally { for (const key of [dataKey, authKey, wrapKey, recoveryAuth, recoveryWrap]) key.fill(0); }
    const res = await sessionRules.submitSignup(body, invitation, (request) => this.call('POST', '/v1/signup', request),
      (code, err) => this.settleCode('signup', address, code, err), fail);
    await this.attach(address, res && res.token, at);
    const text = formatRecoveryKey(recoveryKey); recoveryKey.fill(0);
    return { recoveryKey: text, account: res.account };
  }
  async authFor(email, password, at = this.server) {
    const pre = await this.call('POST', '/v1/prelogin', { email }); const { kdf, salt } = sessionRules.prelogin(pre, unb64u, fail);
    return this.keys.passwordKeys(password, salt, kdf, at);
  }
  async signIn({ email, password, emailCode: typed }) {
    const address = normalizeEmail(email); if (this.signedIn) throw fail('signed_in');
    if (!validEmail(address)) throw fail('invalid_email');
    if (typeof password !== 'string' || !password) throw fail('unauthorized');
    const at = this.server; if (!at) throw fail('no_server');
    const emailCode = this.emailCodeFor('unlock', address, at, typed); await this.serverInfo(at);
    const { authKey, wrapKey } = await this.authFor(address, password, at);
    let res;
    try {
      try {
        res = await this.call('POST', '/v1/login', { email: address, authKey: b64u(authKey), device: this.device(), ...(emailCode ? { emailCode } : {}) });
      } catch (err) { this.settleCode('unlock', address, emailCode, err); throw err; }
      this.settleCode('unlock', address, emailCode);
      // The data key isn't kept, but a wrappedKey that doesn't open is a server not to trust with the session either.
      try {
        (await this.keys.unwrapDataKey(wrapKey, unb64u(res && res.wrappedKey))).fill(0);
      } catch (_) { this.endToken(at, res && res.token); throw fail('server'); }
    } finally { authKey.fill(0); wrapKey.fill(0); }
    await this.attach(address, res.token, at); return { account: res.account };
  }
  async recover({ email, recoveryKey, password, emailCode: typed }) {
    const address = normalizeEmail(email); this.checkNew(address, password);
    const key = parseRecoveryKey(recoveryKey); if (!key) throw fail('recovery_key');
    const at = this.server; if (!at) throw fail('no_server');
    const emailCode = this.emailCodeFor('unlock', address, at, typed); const code = emailCode ? { emailCode } : {};
    await this.serverInfo(at); const k = this.keys;
    const { recoveryAuth, recoveryWrap } = await k.recoveryKeys(key, at); key.fill(0);
    let start;
    try {
      start = await this.call('POST', '/v1/recover/start', { email: address, recoveryAuth: b64u(recoveryAuth), ...code });
    } catch (err) { this.settleCode('unlock', address, emailCode, err); throw err; }
    let dataKey;
    try {
      dataKey = await k.unwrapDataKey(recoveryWrap, unb64u(start && start.recoveryWrappedKey));
    } catch (_) { throw fail('server'); } finally { recoveryWrap.fill(0); }
    const salt = k.randomBytes(16); const kdf = { ...DEFAULT_KDF };
    let body;
    try {
      const { authKey, wrapKey } = await k.passwordKeys(password, salt, kdf, at);
      body = { email: address, recoveryAuth: b64u(recoveryAuth), kdf, salt: b64u(salt), authKey: b64u(authKey),
        wrappedKey: b64u(await k.wrapDataKey(wrapKey, dataKey)), device: this.device(), ...code }; wrapKey.fill(0);
    } finally { dataKey.fill(0); }
    let res;
    try { res = await this.call('POST', '/v1/recover/finish', body); } catch (err) { this.settleCode('unlock', address, emailCode, err); throw err; }
    this.settleCode('unlock', address, emailCode); await this.attach(address, res && res.token, at);
    return { account: res.account };
  }
  async signOut() {
    if (!this.signedIn) return this.status();
    const session = this.session; let taken = false;
    await this.call('POST', '/v1/logout', undefined, { auth: true, session }).then(() => (taken = true), () => {});
    // Something else ended it while the request was out: the server's yes says that was this sign-out.
    const here = this.session === session; dropSession(this, session);
    if (here || taken) this.endedHere(session, 'sign-out');
    return this.status();
  }
  async details() { if (!this.signedIn) throw fail('signed_out'); return this.call('GET', '/v1/account', undefined, { auth: true }); }
  async removeDevice(id) {
    if (!this.signedIn) throw fail('signed_out');
    await this.call('DELETE', `/v1/devices/${encodeURIComponent(String(id))}`, undefined, { auth: true }); return true;
  }
  async deleteAccount(password) {
    if (!this.signedIn) throw fail('signed_out');
    // hash-wasm refuses an empty password with an error of its own; the server would refuse it as this.
    if (typeof password !== 'string' || !password) throw fail('wrong_password', 403);
    const session = this.session; const { authKey, wrapKey } = await this.authFor(this.state.email, password);
    wrapKey.fill(0); try { await this.call('DELETE', '/v1/account', { authKey: b64u(authKey) }, { auth: true, session }); } finally { authKey.fill(0); }
    dropSession(this, session); this.endedHere(session, 'delete');
    return this.status();
  }
  endToken(at, token) { if (typeof token !== 'string' || !TOKEN.test(token)) return; this.http(at, 'POST', '/v1/logout', { token }).catch(() => {}); }
  async attach(email, token, at) {
    if (typeof token !== 'string' || !TOKEN.test(token)) throw fail('server');
    const tag = await this.keys.sessionTag(token);
    if (this.signedIn || at !== this.server) {
      const code = this.signedIn ? 'signed_in' : 'server';
      this.endToken(at, token); throw fail(code);
    }
    adopt(this, { token, server: at, tag }, email);
    this.store.set(SESSION_KEY, JSON.stringify({ v: 1, server: at, email, token, at: this.now() })); this.changedStatus();
  }
  async invokeAccount(method, ...args) { await this.init(); return this.api[method](...args); }
  async accountStatus() { return this.invokeAccount('accountStatus'); }
  async accountServerInfo() { return this.invokeAccount('accountServerInfo'); }
  async accountSignUp(input) { return this.invokeAccount('accountSignUp', input); }
  async accountEmailCode(input) { return this.invokeAccount('accountEmailCode', input); }
  async accountSignIn(input) { return this.invokeAccount('accountSignIn', input); }
  async accountRecover(input) { return this.invokeAccount('accountRecover', input); }
  async accountSignOut() { return this.invokeAccount('accountSignOut'); }
  async accountDetails() { return this.invokeAccount('accountDetails'); }
  async accountRemoveDevice(id) { return this.invokeAccount('accountRemoveDevice', id); }
  async accountDelete(password) { return this.invokeAccount('accountDelete', password); }
}
function createAccountService(deps = {}) { return new WebAccountService(deps); }
module.exports = { createAccountService, WebAccountService, AccountError, SESSION_KEY, browserDevice, ERRORS, WORKSPACE_VERSIONS, codesFor };
