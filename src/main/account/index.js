'use strict';
const sessionRules = require('./session-rules');
const { MIN_PASSWORD, validEmail, codesFor } = sessionRules;
const { readJson, writeJson } = require('../json-file');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { t, getLanguage } = require('../../i18n');
const keys = require('./crypto');
const { AccountError, serverUrl, request: httpRequest } = require('./client');
const SYNC_EVERY = 5 * 60 * 1000, PUSH_AFTER = 2000, SAVE_AFTER = 1000, SAVE_RETRY = 30000, PULL_LIMIT = 1000, PUSH_BATCH = 500;
const PULL_PAGES = 500, PULL_DATA = 256 * 1024 * 1024; // one pull's caps, checked between pages (a full account is about 170 MiB)
const RECORD_ID = /^[A-Za-z0-9_-]{43}$/; // an HMAC-SHA256 in base64url (server/PROTOCOL.md, Records)
const RECORD_BYTES = 16384; // the most a sealed record may take on the server
const FIRST_WRITE_WINS = new Set(['classification', 'bookingkey']); // the first device's write wins, so booking key pairs agree
const PER_ACCOUNT = new Set(['booking', 'bookingkey']); // keys name their Rukoo account (<acct>, bookingAcct())
const SECRET_COLLECTIONS = new Set(['bookingkey', 'voicesync']); // keys: keystore-sealed on disk, gone with the session, never exported
const FORMER_SERVERS = ['https://rukoo-account.bvdm.ai']; // former defaults: kept while signed in there (pin()), dropped after (forget())
// Which version of a record wins: the later change, on a tie the larger value, so every device picks the same one.
const gone = (x) => (x.d || x.deleted ? 1 : 0);
const newer = (a, b) => a.t > b.t || (a.t === b.t && JSON.stringify([gone(a), a.v]) > JSON.stringify([gone(b), b.v]));
const SYNC_ROUNDS = 3; // enough for a refused first write or a newer value that has to go up again
const ERRORS = sessionRules.errorCodes();
const codeKey = (purpose, address, server) => `${purpose}\n${address}\n${server}`; // a code works only where it was sent
function fail(code, status = 0, details = null) {
  const known = ERRORS.has(code) ? code : 'server';
  return new AccountError(known, status, t(`account.errors.${known}`), details);
}
const translated = (err) => (err instanceof AccountError ? fail(err.code, err.status, err.details) : err), entryKey = (c, k) => `${c}\n${k}`;
const bookingAcct = (email) => crypto.createHash('sha256').update(keys.normalizeEmail(email), 'utf8').digest('base64url').slice(0, 16);
// The <acct> a booking record's key names: bookingkey/<acct>, booking/settings:<acct>, booking/map:<acct>:<id>.
function acctOfKey(c, k) { return c === 'bookingkey' ? k : /^[a-z]+:([A-Za-z0-9_-]{16})(?::|$)/.exec(k)?.[1] ?? null; }
const unmark = (o, ...fields) => { for (const f of fields) delete o[f]; }, freshKdf = () => ({ salt: crypto.randomBytes(16), kdf: { ...keys.DEFAULT_KDF } });
function unwrapFrom(wrapKey, res, field) { try { return keys.unwrapDataKey(wrapKey, keys.unb64u(res[field])); } catch (_) { throw fail('server'); } }
function ended(service, session, then = () => {}) {
  if (service.session !== session) return;
  service.state.error = null;
  try { service.forget(); then(); } finally { service.changedStatus(); } // signed out even when the state can't be saved
}
const unrefTimer = (fn, ms, timer = setTimeout) => {
  const handle = timer(fn, ms);
  if (handle.unref) handle.unref();
  return handle;
};
class AccountService extends EventEmitter { // sealedCopies: each key record's last sealed copy on disk, kept while the keystore refuses a newer one.
  constructor({ dataDir, secrets, defaultServer = '', deviceName, platform = process.platform, request = httpRequest, now = Date.now }) {
    super();
    Object.assign(this, { dataDir, secrets, defaultServer: serverUrl(defaultServer) || '',
      deviceName: String(deviceName || os.hostname() || 'Rukoo').slice(0, 100), platform, http: request, now, state: {}, entries: new Map(), ids: new Map(),
      session: null, syncing: null, timers: { push: null, save: null, every: null }, durableCursor: 0, sealedCopies: new Map(), beforeDelete: null,
      codes: new Map(), codeSeq: 0 });
  }
  file(name) { return path.join(this.dataDir, name); }
  init() {
    this.state = readJson(this.file('account.json'), {});
    const saved = readJson(this.file('account-records.json'), { entries: [] });
    let unopened = false;
    for (const raw of Array.isArray(saved.entries) ? saved.entries : []) {
      if (!raw || typeof raw.c !== 'string' || typeof raw.k !== 'string') continue;
      const e = this.openEntry(raw);
      if (!e) { unopened = true; continue; }
      const key = entryKey(e.c, e.k);
      this.entries.set(key, e);
      if (raw !== e) this.sealedCopies.set(key, raw);
    }
    if (unopened) this.state.cursor = 0; // the cursor went past a record the keystore didn't open: pull it again
    this.durableCursor = Number(this.state.cursor) || 0;
    if (this.state.email && this.state.token && this.state.dataKey) {
      this.pin();
      try {
        this.open({ token: this.secrets.decrypt(this.state.token), dataKey: Buffer.from(this.secrets.decrypt(this.state.dataKey), 'base64'), server: this.server });
      } catch (_) { // stored under another user or on another computer: this device signs in again
        this.state.error = 'signed_out';
        this.forget();
      }
    }
    return this;
  }
  get server() { return this.state.server || this.defaultServer; }
  pin() {
    if (this.state.server) return;
    const at = serverUrl(this.state.sessionServer || (this.state.info && this.state.info.server));
    if (!at || at === this.defaultServer) return;
    this.state.server = at;
    this.saveState();
  }
  get signedIn() { return Boolean(this.session); }
  status() {
    const counts = {};
    let pending = 0;
    for (const e of this.entries.values()) {
      if (e.dirty) pending += 1;
      if (!e.deleted) counts[e.c] = (counts[e.c] || 0) + 1;
    }
    const { state, signedIn } = this;
    return { server: this.server, defaultServer: this.defaultServer, signedIn, email: signedIn ? state.email : null, lastSync: state.lastSync || null,
      syncing: Boolean(this.syncing), error: state.error || null,
      errorText: state.error ? t(`account.errors.${ERRORS.has(state.error) ? state.error : 'server'}`) : null,
      info: state.info && state.info.server === this.server ? state.info.data : null, pending: signedIn ? pending : 0, counts };
  }
  // A signed-in call goes to its session's address; a 401 for a session that already ended says nothing about the current one.
  async call(method, route, body, { auth = false, server, session = this.session, meter, raw = false, headers } = {}) {
    const to = server || (auth && session && session.server) || this.server;
    if (!to) throw fail('no_server');
    try { return await this.http(to, method, route, { body, token: auth ? session && session.token : undefined, meter, headers }); } catch (err) {
      if (auth && err instanceof AccountError && err.status === 401) {
        if (session && this.session === session) {
          this.state.error = 'signed_out';
          try { this.forget(); } catch (_) {} // forget() cleared the session before it tried to save.
          this.changedStatus();
        }
        throw fail('signed_out', 401);
      }
      throw raw ? err : translated(err);
    }
  }
  async workspaceCall(method, route, body, { session = this.session } = {}) {
    if (!this.signedIn || !session) throw fail('signed_out');
    const headers = { 'rukoo-workspace-version': String(this.workspaceVersion(session.server)) };
    return this.call(method, route, body, { auth: true, session, raw: true, headers });
  }
  workspaceVersion(server) { return sessionRules.workspaceVersion(this.state.info, server); }
  get sessionTag() { return this.session ? crypto.createHash('sha256').update(String(this.session.token), 'utf8').digest('base64url').slice(0, 22) : null; }
  async serverInfo(url = this.server) { return sessionRules.serverInfo(this, url, fail, (info) => { this.state.info = info; this.saveState(); }); }
  infoAt() { const saved = this.state.info; return saved && saved.server === this.server && Number.isFinite(saved.at) ? saved.at : null; }
  setServer(url) {
    if (this.signedIn) throw fail('signed_in');
    const server = url ? serverUrl(url) : '';
    if (url && !server) throw fail('no_server');
    this.state.server = server && server !== this.defaultServer ? server : null;
    this.state.info = null;
    unmark(this.state, 'formerServer', 'formerEmail');
    this.saveState();
    this.changedStatus();
    return this.status();
  }
  device() { return { name: this.deviceName, platform: this.platform }; }
  checkNew(email, password) { sessionRules.checkNew(this, email, password, fail); this.checkStorage(); }
  checkStorage() { this.secrets.encrypt('rukoo'); } // without a keyring, stop before the server makes an account
  async requestCode(input) { return sessionRules.requestCode(this, input, { fail, language: getLanguage, keyFor: codeKey, fixedServer: false }); }
  emailCodeFor(purpose, address, at, typed) {
    return sessionRules.emailCodeFor(typed, () => this.codes.get(codeKey(purpose, address, at)), () => this.now(), fail);
  }
  settleCode(purpose, address, at, emailCode, err = null) { sessionRules.settleCode(this.codes, () => codeKey(purpose, address, at), emailCode, err); }
  // The server is read once for every call and key; attach() refuses the session when it changed meanwhile.
  async signUp({ email, password, invite, workspaceInvite, emailCode: typed }) {
    const address = keys.normalizeEmail(email);
    this.checkNew(address, password);
    const at = this.server, invitation = await sessionRules.signupInvite(this, { address, at, workspaceInvite, invite, typed }, fail);
    const { salt, kdf } = freshKdf(), { authKey, wrapKey } = await keys.passwordKeys(password, salt, kdf, at);
    const dataKey = crypto.randomBytes(32), recoveryKey = crypto.randomBytes(20), { recoveryAuth, recoveryWrap } = keys.recoveryKeys(recoveryKey, at);
    const body = { email: address, ...invitation.fields, kdf, salt: keys.b64u(salt), authKey: keys.b64u(authKey),
      wrappedKey: keys.b64u(keys.wrapDataKey(wrapKey, dataKey)), recoveryAuth: keys.b64u(recoveryAuth),
      recoveryWrappedKey: keys.b64u(keys.wrapDataKey(recoveryWrap, dataKey)), device: this.device() };
    const res = await sessionRules.submitSignup(body, invitation, (request) => this.call('POST', '/v1/signup', request, { server: at }),
      (code, err) => this.settleCode('signup', address, at, code, err), fail);
    this.attach(address, res.token, dataKey, at);
    return { recoveryKey: keys.formatRecoveryKey(recoveryKey), account: res.account };
  }
  async authFor(email, password, at = this.server) {
    const pre = await this.call('POST', '/v1/prelogin', { email }, { server: at });
    const { kdf, salt } = sessionRules.prelogin(pre, keys.unb64u, fail);
    return keys.passwordKeys(password, salt, kdf, at);
  }
  async signIn({ email, password, emailCode: typed }) {
    const address = keys.normalizeEmail(email);
    if (this.signedIn) throw fail('signed_in');
    if (!validEmail(address)) throw fail('invalid_email');
    if (typeof password !== 'string' || !password) throw fail('unauthorized');
    this.checkStorage();
    const at = this.server, former = this.state.server ? null : this.state.formerServer, emailCode = this.emailCodeFor('unlock', address, at, typed);
    // Accounts made at a former address sign in only there, so it is tried too; each wrong proof costs an unlock code a try.
    const formerFirst = Boolean(former && emailCode && this.state.formerEmail === address), hosts = !former ? [at] : formerFirst ? [former, at] : [at, former];
    let first = null;
    for (const host of hosts) {
      if (first) {
        const goOn = formerFirst ? !/^code_/.test(first.code || '') && first.code !== 'signed_in' : first.code === 'unauthorized';
        if (!goOn) throw first;
        if (this.signedIn || this.server !== at || this.state.formerServer !== former) throw first;
      }
      try {
        const res = await this.login(address, password, host, at, emailCode);
        this.settleCode('unlock', address, at, emailCode);
        return res;
      } catch (err) {
        this.settleCode('unlock', address, at, emailCode, err);
        if (!first) { first = err || fail('server'); continue; }
        const second = err && (err.code === 'signed_in' || (emailCode && /^code_|^locked$/.test(err.code)) || (formerFirst && first.code === 'network'));
        throw second ? err : first; // otherwise a former address that answered says more than the default's wrong password
      }
    }
    throw first;
  }
  async login(address, password, at = this.server, from = at, emailCode = null) {
    const info = await this.serverInfo(at);
    const { authKey, wrapKey } = await this.authFor(address, password, at);
    const body = { email: address, authKey: keys.b64u(authKey), device: this.device(), ...(emailCode ? { emailCode } : {}) };
    const res = await this.call('POST', '/v1/login', body, { server: at }), dataKey = unwrapFrom(wrapKey, res, 'wrappedKey');
    this.attach(address, res.token, dataKey, at, { from, info });
    return { account: res.account };
  }
  async recover({ email, recoveryKey, password, emailCode: typed }) {
    const address = keys.normalizeEmail(email);
    this.checkNew(address, password);
    const key = keys.parseRecoveryKey(recoveryKey);
    if (!key) throw fail('recovery_key');
    const at = this.server, emailCode = this.emailCodeFor('unlock', address, at, typed), code = emailCode ? { emailCode } : {};
    let settled = false;
    try {
      await this.serverInfo(at);
      const { recoveryAuth, recoveryWrap } = keys.recoveryKeys(key, at);
      const start = await this.call('POST', '/v1/recover/start', { email: address, recoveryAuth: keys.b64u(recoveryAuth), ...code }, { server: at });
      const dataKey = unwrapFrom(recoveryWrap, start, 'recoveryWrappedKey'), { salt, kdf } = freshKdf();
      const { authKey, wrapKey } = await keys.passwordKeys(password, salt, kdf, at);
      const res = await this.call('POST', '/v1/recover/finish', { email: address, recoveryAuth: keys.b64u(recoveryAuth), kdf, salt: keys.b64u(salt),
        authKey: keys.b64u(authKey), wrappedKey: keys.b64u(keys.wrapDataKey(wrapKey, dataKey)), device: this.device(), ...code }, { server: at });
      this.settleCode('unlock', address, at, emailCode); // used up with the new password, also when attach() refuses the session
      settled = true;
      this.attach(address, res.token, dataKey, at);
      return { account: res.account };
    } catch (err) {
      if (!settled) this.settleCode('unlock', address, at, emailCode, err);
      throw err;
    }
  }
  async signOut() {
    if (!this.signedIn) return this.status();
    const session = this.session;
    await this.call('POST', '/v1/logout', undefined, { auth: true, session }).catch(() => {});
    ended(this, session);
    return this.status();
  }
  async details() { if (!this.signedIn) throw fail('signed_out'); return this.call('GET', '/v1/account', undefined, { auth: true }); }
  async removeDevice(id) {
    if (!this.signedIn) throw fail('signed_out');
    await this.call('DELETE', `/v1/devices/${encodeURIComponent(String(id))}`, undefined, { auth: true });
    return true;
  }
  async changePassword(current, next) {
    if (!this.signedIn) throw fail('signed_out');
    if (typeof next !== 'string' || [...next].length < MIN_PASSWORD) throw fail('weak_password');
    const { authKey } = await this.authFor(this.state.email, current);
    const { salt, kdf } = freshKdf(), fresh = await keys.passwordKeys(next, salt, kdf, this.server);
    const body = { authKey: keys.b64u(authKey), kdf, salt: keys.b64u(salt), newAuthKey: keys.b64u(fresh.authKey) };
    await this.call('POST', '/v1/password', { ...body, wrappedKey: keys.b64u(keys.wrapDataKey(fresh.wrapKey, this.session.dataKey)) }, { auth: true });
    return true;
  }
  async newRecoveryKey(password) {
    if (!this.signedIn) throw fail('signed_out');
    const { authKey } = await this.authFor(this.state.email, password), recoveryKey = crypto.randomBytes(20);
    const { recoveryAuth, recoveryWrap } = keys.recoveryKeys(recoveryKey, this.server);
    const recoveryWrappedKey = keys.b64u(keys.wrapDataKey(recoveryWrap, this.session.dataKey));
    await this.call('POST', '/v1/recovery', { authKey: keys.b64u(authKey), recoveryAuth: keys.b64u(recoveryAuth), recoveryWrappedKey }, { auth: true });
    return { recoveryKey: keys.formatRecoveryKey(recoveryKey) };
  }
  async deleteAccount(password) {
    if (!this.signedIn) throw fail('signed_out');
    const session = this.session;
    const { authKey } = await this.authFor(this.state.email, password);
    if (typeof this.beforeDelete === 'function') {
      await this.checkPassword(authKey, session); // what beforeDelete removes doesn't come back: a wrong password stops first
      await this.beforeDelete();
    }
    const handleKey = keys.b64u(crypto.randomBytes(32)), email = this.state.email; // the booking handle's way back: sign-ups don't prove addresses
    await this.call('DELETE', '/v1/account', { authKey: keys.b64u(authKey), handleKey }, { auth: true, session });
    ended(this, session, () => { this.state.handleKey = { email, key: handleKey }; this.saveState(); });
    return this.status();
  }
  handleKeyFor(email) { const k = this.state.handleKey; return k && email && k.email === keys.normalizeEmail(email) && typeof k.key === 'string' ? k.key : null; }
  dropHandleKey() {
    if (!this.state.handleKey) return;
    delete this.state.handleKey;
    this.saveState();
  }
  // Whether authKey is the password, counted toward the session's lock; a server without /v1/password/check signs in instead.
  async checkPassword(authKey, session = this.session) {
    try {
      await this.call('POST', '/v1/password/check', { authKey: keys.b64u(authKey) }, { auth: true, session });
      return;
    } catch (err) { if (!err || err.status !== 404) throw err; }
    let res;
    try { res = await this.call('POST', '/v1/login', { email: this.state.email, authKey: keys.b64u(authKey), device: this.device() }); } catch (err) {
      if (err && err.code === 'unauthorized') throw fail('wrong_password', 403);
      throw err;
    }
    if (res && typeof res.token === 'string') await this.call('POST', '/v1/logout', undefined, { auth: true, session: { token: res.token } }).catch(() => {});
  }
  open({ token, dataKey, server }) {
    this.session = { token, dataKey, server, keys: keys.recordKeys(dataKey) };
    this.ids.clear();
    for (const [key, e] of this.entries) {
      e.id = keys.recordId(this.session.keys.indexKey, e.c, e.k);
      this.ids.set(e.id, key);
    }
    clearInterval(this.timers.every);
    this.timers.every = unrefTimer(() => this.sync().catch(() => {}), SYNC_EVERY, setInterval);
  }
  attach(email, token, dataKey, at = this.server, { from = at, info = null } = {}) {
    if (from !== this.server || this.signedIn) { // refused and logged out: the server changed while the sign-in waited, or another one attached first
      const code = this.signedIn ? 'signed_in' : 'server';
      this.http(at, 'POST', '/v1/logout', { token }).catch(() => {});
      throw fail(code);
    }
    const moved = at !== this.server;
    this.state = { ...this.state, ...(moved ? { server: at, info: info ? { server: at, data: info, at: this.now() } : null } : {}), email, sessionServer: at,
      token: this.secrets.encrypt(token), dataKey: this.secrets.encrypt(dataKey.toString('base64')), cursor: 0, lastSync: null, error: null };
    unmark(this.state, 'formerServer', 'formerEmail');
    const acct = bookingAcct(email);
    for (const e of this.entries.values()) {
      delete e.seq;
      // Another Rukoo account's booking page stays with that account: kept here, never sent to this one.
      if (PER_ACCOUNT.has(e.c) && acctOfKey(e.c, e.k) !== acct) { unmark(e, 'dirty', 'ifAbsent'); continue; }
      e.dirty = true;
      if (FIRST_WRITE_WINS.has(e.c) && !e.deleted) e.ifAbsent = e.first = true;
    }
    this.open({ token, dataKey, server: at });
    this.saveState();
    this.changedStatus();
    this.sync().catch(() => {});
  }
  forget() {
    this.session = null;
    clearInterval(this.timers.every);
    clearTimeout(this.timers.push);
    this.ids.clear();
    for (const [key, e] of this.entries) {
      if (SECRET_COLLECTIONS.has(e.c)) this.entries.delete(key); // keys leave with the session, dropped so no deletion goes up
      else unmark(e, 'id', 'seq', 'dirty', 'ifAbsent');
    }
    // A device pinned to a former default goes back to it, remembering it and who signed in there for signIn().
    const former = FORMER_SERVERS.includes(this.state.server), { server, info, error, handleKey } = this.state;
    const kept = handleKey ? { handleKey } : {}, formerEmail = former ? this.state.email : this.state.formerEmail;
    const remembered = former ? { formerServer: server } : this.state.formerServer ? { formerServer: this.state.formerServer } : {};
    if (remembered.formerServer && formerEmail) remembered.formerEmail = formerEmail;
    this.state = former ? { server: null, info: null, error, ...remembered, ...kept } : { server, info, error, ...remembered, ...kept };
    this.saveState();
  }
  get(c, k) { const e = this.entries.get(entryKey(c, k)); return e && !e.deleted ? e.v : undefined; }
  list(c) { return [...this.entries.values()].filter((e) => e.c === c && !e.deleted).map((e) => ({ k: e.k, v: e.v, t: e.t })); }
  recordState(c, k) {
    const e = this.entries.get(entryKey(c, k));
    return !e || e.deleted ? null : { seq: Number.isSafeInteger(e.seq) ? e.seq : null, dirty: Boolean(e.dirty) };
  }
  putSealed(c, k, value) { if (!this.signedIn) throw fail('signed_out'); return this.put(c, k, { sealed: keys.sealInner(this.session.dataKey, c, k, value) }); }
  getSealed(c, k) {
    const v = this.get(c, k);
    return !this.signedIn || !v || typeof v.sealed !== 'string' ? undefined : keys.openInner(this.session.dataKey, c, k, v.sealed);
  }
  get acct() { return this.signedIn && this.state.email ? bookingAcct(this.state.email) : null; }
  async bookingCall(method, route, body) { if (!this.signedIn) throw fail('signed_out'); return this.call(method, route, body, { auth: true }); }
  put(c, k, v, { ifAbsent = false } = {}) {
    const key = entryKey(c, k), was = this.entries.get(key);
    if (ifAbsent && was && !was.deleted) return false;
    const e = { c, k, v, t: Math.max(this.now(), was ? was.t + 1 : 0), dirty: true };
    if (ifAbsent && !(was && was.deleted)) e.ifAbsent = e.first = true; // a first write, unless it replaces a known deletion: that settles by its time
    this.track(key, e);
    this.changedRecords([c]);
    return true;
  }
  remove(c, k) {
    const key = entryKey(c, k), was = this.entries.get(key);
    if (!was || was.deleted) return false;
    this.track(key, { c, k, v: null, t: Math.max(this.now(), was.t + 1), deleted: true, dirty: true });
    this.changedRecords([c]);
    return true;
  }
  track(key, e) {
    if (this.signedIn) {
      e.id = keys.recordId(this.session.keys.indexKey, e.c, e.k);
      this.ids.set(e.id, key);
    } else delete e.dirty;
    this.entries.set(key, e);
    this.saveEntries();
    if (!this.signedIn) return;
    clearTimeout(this.timers.push);
    this.timers.push = unrefTimer(() => this.sync().catch(() => {}), PUSH_AFTER);
  }
  exportData() { // "Export my data": no keys (an export is a file anyone may come across), and only the signed-in account's bookings.
    const acct = this.acct;
    const records = [...this.entries.values()]
      .filter((e) => !e.deleted && !SECRET_COLLECTIONS.has(e.c) && (!PER_ACCOUNT.has(e.c) || (acct && acctOfKey(e.c, e.k) === acct)))
      .map((e) => ({ collection: e.c, key: e.k, value: e.v, changed: new Date(e.t).toISOString() }));
    return { exportedAt: new Date(this.now()).toISOString(), server: this.signedIn ? this.server : null, email: this.signedIn ? this.state.email : null, records };
  }
  sync() {
    if (!this.signedIn) return Promise.resolve(this.status());
    const session = this.session, current = () => this.session === session;
    if (this.syncing && this.syncing.session === session) return this.syncing.promise;
    const promise = (async () => {
      this.changedStatus();
      try {
        for (let round = 0; round < SYNC_ROUNDS && current(); round++) {
          await this.pull(session);
          const refused = await this.push(session);
          if (!refused && ![...this.entries.values()].some((e) => e.dirty)) break;
        }
        if (current()) Object.assign(this.state, { lastSync: this.now(), error: null });
      } catch (err) {
        if (current()) this.state.error = err instanceof AccountError ? err.code : 'server';
        throw translated(err);
      } finally {
        if (this.syncing && this.syncing.promise === promise) this.syncing = null;
        if (current()) this.saveState();
        else this.saveEntries(true);
        this.changedStatus();
      }
      return this.status();
    })();
    this.syncing = { session, promise };
    return promise;
  }
  async pull(session = this.session) {
    const touched = new Set();
    try { await this.pullPages(session, touched); } finally { if (touched.size) this.changedRecords([...touched]); }
  }
  async pullPages(session, touched) {
    let restarted = false, pages = 0;
    const meter = { bytes: 0 };
    for (;;) {
      // A server that keeps answering more can't keep this device busy: what is left comes with the next sync.
      if (!session || this.session !== session || pages >= PULL_PAGES || meter.bytes >= PULL_DATA) return;
      pages += 1;
      const since = Number(this.state.cursor) || 0;
      const res = await this.call('GET', `/v1/records?since=${since}&limit=${PULL_LIMIT}`, undefined, { auth: true, session, meter });
      if (this.session !== session) return;
      const records = Array.isArray(res && res.records) ? res.records : [], top = Number(res && res.seq);
      if (Number.isSafeInteger(top) && top < since) { // the server's newest change is older than this device's cursor: start again, once
        if (restarted) throw fail('server');
        restarted = true;
        this.state.cursor = 0;
        continue;
      }
      if (records.length > PULL_LIMIT) throw fail('server'); // a page out of order, past the head or with bad ids is refused whole: no skipped records
      let last = since;
      for (const r of records) {
        const seq = Number(r && r.seq);
        if (!Number.isSafeInteger(seq) || seq <= last || (Number.isSafeInteger(top) && seq > top)) throw fail('server');
        if (typeof r.id !== 'string' || !RECORD_ID.test(r.id)) throw fail('server');
        last = seq;
      }
      for (const r of records) {
        const c = this.applyRemote(r);
        if (c) touched.add(c);
        if (Number(r.seq) > this.state.cursor) this.state.cursor = Number(r.seq);
      }
      if (!res || !res.more || !records.length) break;
    }
  }
  applyRemote({ id, seq, data }) {
    if (data === null || data === undefined) return null; // a tombstone proves nothing about who wrote it; devices seal d: true
    const rec = keys.openRecord(this.session.keys, id, data);
    if (!rec) return null;
    const k = entryKey(rec.c, rec.k), mine = this.entries.get(k);
    if (mine && !mine.dirty && mine.seq === Number(seq)) return null;
    // The later change wins on every device, so one newer here goes up again; the server decides a first write.
    if (mine && !mine.first && newer(mine, rec)) { mine.dirty = true; return null; }
    const e = { c: rec.c, k: rec.k, v: rec.v, t: rec.t, id, seq: Number(seq), ...(rec.d ? { deleted: true } : {}) };
    this.entries.set(k, e);
    this.ids.set(id, k);
    return rec.c;
  }
  async push(session = this.session) {
    let refused = false;
    for (;;) {
      if (!session || this.session !== session) return refused;
      const dirty = [...this.entries.values()].filter((e) => e.dirty).slice(0, PUSH_BATCH);
      if (!dirty.length) return refused;
      const batch = [], records = [];
      for (const e of dirty) {
        const out = keys.sealRecord(session.keys, e.deleted ? { ...e, v: null, d: true } : e);
        if (Buffer.byteLength(out.data, 'base64url') > RECORD_BYTES) { // stays on this device: sent along, it would fail the whole batch every time
          unmark(e, 'dirty', 'ifAbsent');
          e.tooLarge = true;
          continue;
        }
        if (e.ifAbsent && !e.deleted) out.ifAbsent = true;
        batch.push(e);
        records.push(out);
      }
      if (!records.length) { this.saveEntries(); continue; }
      const res = await this.call('POST', '/v1/records', { records }, { auth: true, session });
      if (this.session !== session) return refused;
      const results = new Map((Array.isArray(res && res.results) ? res.results : []).map((r) => [r && r.id, r]));
      if (batch.some((e) => !results.has(e.id))) throw fail('server'); // a record left out of the answer would go again forever
      for (const e of batch) {
        const r = results.get(e.id);
        if (!r || this.entries.get(entryKey(e.c, e.k)) !== e) continue;
        unmark(e, 'dirty', 'ifAbsent');
        if (r.stored) { e.seq = Number(r.seq); continue; }
        refused = true; // another device's first write came first: the next pull must bring it, even when it is older than the cursor
        delete e.seq;
        this.state.cursor = Math.min(Number(this.state.cursor) || 0, Number(r.seq) - 1);
      }
      this.saveEntries();
    }
  }
  saveState() { // the records go first, and the cursor on disk never passes the records last written (a full disk)
    this.saveEntries(true);
    const state = this.state.cursor === undefined ? this.state : { ...this.state, cursor: Math.min(Number(this.state.cursor) || 0, this.durableCursor) };
    writeJson(this.file('account.json'), state);
  }
  saveEntries(now = false) {
    clearTimeout(this.timers.save);
    this.timers.save = null;
    if (now) return this.writeEntries();
    this.timers.save = unrefTimer(() => this.writeEntries(), SAVE_AFTER);
    return true;
  }
  sealEntry(e) {
    if (!SECRET_COLLECTIONS.has(e.c) || e.v === undefined) return e;
    const { v, ...rest } = e;
    try { return { ...rest, sv: this.secrets.encrypt(JSON.stringify(v)) }; } catch (_) { return null; }
  }
  openEntry(e) {
    if (typeof e.sv !== 'string') return e;
    const { sv, ...rest } = e;
    try { return { ...rest, v: JSON.parse(this.secrets.decrypt(sv)) }; } catch (_) { return null; }
  }
  writeEntries() { // a record the keystore refuses keeps its last sealed copy and the cursor on disk stays, so a restart pulls it again
    this.timers.save = null;
    const cursor = Number(this.state.cursor) || 0, out = [];
    let sealedAll = true;
    for (const [key, e] of this.entries) {
      const sealed = this.sealEntry(e);
      if (sealed && sealed !== e) this.sealedCopies.set(key, sealed);
      if (sealed) out.push(sealed);
      else if (this.sealedCopies.has(key)) out.push(this.sealedCopies.get(key));
      if (!sealed) sealedAll = false;
    }
    for (const key of this.sealedCopies.keys()) if (!this.entries.has(key)) this.sealedCopies.delete(key);
    try {
      writeJson(this.file('account-records.json'), { entries: out });
      if (sealedAll) this.durableCursor = cursor;
    } catch (_) { sealedAll = false; }
    if (sealedAll) return true;
    this.timers.save = unrefTimer(() => this.writeEntries(), SAVE_RETRY);
    return false;
  }
  flush() { return this.timers.save ? this.saveEntries(true) : true; }
  close() {
    clearInterval(this.timers.every);
    clearTimeout(this.timers.push);
    this.flush();
  }
  changedStatus() { this.emit('status', this.status()); }
  changedRecords(collections) { this.emit('records', { collections }); }
}
module.exports = { AccountService, MIN_PASSWORD, PULL_PAGES, PULL_DATA, bookingAcct, codesFor };
