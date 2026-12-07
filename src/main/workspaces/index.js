'use strict';
// Team chat in the main process (contract 4.3). Every async job captures this.epoch, which moves on whenever a session
// ends or begins: guard() drops an older epoch's answer before it touches the store.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { openStore } = require('./store');
const wire = require('./wire');
const sync = require('./sync');
const { WakeSocket } = require('./socket');
const { History } = require('./history');
const { Outbox } = require('./outbox');
const { Manage } = require('./manage');
const { Notifier } = require('./notify');
const { Files } = require('./files');
const { ChatError, chatError } = wire;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const secs = (list) => list.map((s) => s * SECOND);
// The shared numbers of contract 3.19, in milliseconds where they are times.
const TIMING = {
  feedLimit: 64, pagesPerRun: 50, minFetchGap: 500, moreAfter: SECOND, eventsNewest: 50, eventsPage: 100, forwardGapMax: 300, backfillPages: 10,
  readFlush: 5 * SECOND, clockMaxAge: 6 * HOUR, sendBackoff: secs([2, 5, 15, 30, 60]), syncBackoff: secs([5, 15, 30, 60, 120]),
  socketBackoff: secs([1, 2, 4, 8, 16, 32, 60]), pingEvery: 30 * SECOND, pongTimeout: 10 * SECOND, reconnectGap: 10 * SECOND,
  leaseRefresh: 10 * MINUTE, listEvery: 30 * MINUTE, listFocusGap: MINUTE, infoEvery: HOUR, infoRetry: [15 * SECOND, MINUTE, 5 * MINUTE],
  notifyRooms: 3, sendsInFlight: 2, tombstoneDays: 14, catchupFocused: MINUTE, catchupAway: 5 * MINUTE, focusRunGap: 5 * SECOND,
  focusSpread: 10 * SECOND, socketsMax: 8, coalesce: 100, writeRetries: 3, writeRetryWindow: 30 * SECOND, retryDelay: 0, wipeRetry: MINUTE,
  fileCacheMax: 1024 * 1024 * 1024
};

function chatTiming(env = {}) {
  const out = {};
  if (!env.SEM_HIDDEN) return out;
  if (env.SEM_CHAT_FAST === '1') {
    Object.assign(out, { readFlush: 300, catchupFocused: 2 * SECOND, catchupAway: 2 * SECOND, syncBackoff: [100, 200, 400, 800, 1600],
      sendBackoff: [100, 200, 400, 800, 1600], socketBackoff: [100, 200, 400, 800, 1600, 3200, 6000] });
  }
  if (/^\d{1,7}$/.test(String(env.SEM_CHAT_RETRY_DELAY || ''))) out.retryDelay = Number(env.SEM_CHAT_RETRY_DELAY);
  return out;
}
const unrefIf = (timer, yes) => { if (yes && timer && timer.unref) timer.unref(); return timer; };
// Long timers never keep a test process alive.
const realTimers = {
  setTimeout: (fn, ms) => unrefIf(setTimeout(fn, ms), ms > SECOND),
  clearTimeout: (timer) => clearTimeout(timer),
  setInterval: (fn, ms) => unrefIf(setInterval(fn, ms), true),
  clearInterval: (timer) => clearInterval(timer)
};

class Stale extends Error {
  constructor() { super('The team chat session changed'); this.name = 'Stale'; this.stale = true; }
}
const sidecars = (file) => [file, `${file}-wal`, `${file}-shm`];
const anyExists = (file) => sidecars(file).some((f) => fs.existsSync(f));
const isInt = (v) => Number.isSafeInteger(v) && v >= 0;
const text = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const quietly = (fn) => { try { fn(); } catch (_) {} };
const safely = (svc, fn) => { try { fn(); } catch (err) { svc.hookFailed(err); } };
const settle = (r, outcome) => { for (const resolve of r.waiters.splice(0)) resolve({ ...outcome }); };
const stopSockets = (svc) => { for (const socket of svc.sockets.values()) socket.stop(1000); svc.sockets.clear(); };
const infoAt = (svc) => (typeof svc.account.infoAt === 'function' ? svc.account.infoAt() : null);
const configured = (svc) => { const status = svc.account.status(); return status && status.server; };
const setClock = (store, time, t0, t1) => {
  store.setMeta('clockOffset', String(Math.round(time - (t0 + t1) / 2)));
  store.setMeta('clockAt', String(t1));
};
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const DEBUG_ROOM = ['id', 'kind', 'head', 'floor', 'read', 'readLocal', 'readSent', 'unread', 'mentions', 'lo', 'hi', 'notified'];
const DEBUG_OUTBOX = ['local', 'room', 'root', 'state', 'reason', 'attempts', 'nextAt', 'createdAt'];
const notFound = () => new ChatError('not_found', { scope: 'workspace' });
const STALE_FLAGS = [['members', 'membersStale'], ['channels', 'channelsStale'], ['blocks', 'blocksStale']];
function hostOf(server) { try { return new URL(server).host; } catch (_) { return ''; } }

function isAvailable(info) {
  return Boolean(info && Array.isArray(info.features) && info.features.includes('workspaces-v1') && info.workspace &&
    Array.isArray(info.workspace.versions) && info.workspace.versions.includes(1));
}

function blankState() {
  return { available: false, storage: true, signedIn: false, server: '', host: '', operator: null, jurisdiction: null, signups: null,
    inviteSignups: false, retention: null, limits: null, notifications: true, pendingJoin: false, unsent: 0, lostUnsent: 0, selected: null,
    connection: 'idle', attention: 0, unread: false, workspaces: [], capabilities: [], files: null, agents: null };
}

function capabilitiesOf(info) {
  const ws = info && info.workspace && typeof info.workspace === 'object' ? info.workspace : null;
  const list = ws && Array.isArray(ws.capabilities) ? ws.capabilities : [];
  return [...new Set(list.filter((c) => typeof c === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(c)))].slice(0, 50);
}

function filesOf(info) {
  if (!capabilitiesOf(info).includes('files')) return null;
  const f = info.workspace.files && typeof info.workspace.files === 'object' ? info.workspace.files : {};
  let origin = '';
  if (typeof f.origin === 'string' && f.origin) {
    try { const u = new URL(f.origin); if (u.protocol === 'https:' || u.protocol === 'http:') origin = u.origin; } catch (_) {}
  }
  return { maxBytes: isInt(f.maxBytes) ? f.maxBytes : null, workspaceBytes: isInt(f.workspaceBytes) ? f.workspaceBytes : null, origin };
}

function agentsOf(info) {
  if (!capabilitiesOf(info).includes('agents')) return null;
  const a = info.workspace.agents && typeof info.workspace.agents === 'object' ? info.workspace.agents : {};
  const n = (v) => (isInt(v) ? v : null);
  return { max: n(a.max), depth: n(a.depth), repliesPerHour: n(a.repliesPerHour) };
}

class WorkspaceService extends EventEmitter {
  constructor({ account, dataDir, settings = () => ({}), timing = {}, WebSocket = globalThis.WebSocket, now = Date.now, random = Math.random,
    timers = realTimers, host = {}, autoInfo = true, keepJoin = true, chatHidden = null }) {
    super();
    this.chatHidden = typeof chatHidden === 'function' ? chatHidden : null;
    Object.assign(this, { account, dataDir, autoInfo, keepJoin, infoTries: new Map(), infoRetryTimers: new Map(), file: path.join(dataDir, 'chat.db') });
    this.settings = typeof settings === 'function' ? settings : () => settings || {};
    this.timing = { ...TIMING, ...timing };
    Object.assign(this, { WebSocket, now, random, timers, host: host || {} });
    Object.assign(this, { store: null, epoch: 0, storage: true, lostUnsent: 0, signedIn: false, server: '', info: null, available: false,
      followed: null, focused: false, active: null, selected: null, runners: new Map() });
    Object.assign(this, { revisions: new Map(), revisionSeq: 0, detailsRev: new Map(), detailsStarted: new Map(), detailsApplied: new Map() });
    Object.assign(this, { removeTimer: null, sockets: new Map(), lastOk: new Map(), listing: null, listedAt: -Infinity, listError: null,
      wipePending: false, closed: false, pending: { rooms: new Map(), state: false }, sentState: null, flushTimer: null, intervals: [],
      retryTimer: null, hookError: null });
    Object.assign(this, { history: new History(this), outbox: new Outbox(this), manage: new Manage(this), notifier: new Notifier(this) });
    this.files = new Files(this);
    this.onStatus = () => this.follow();
    this.onInfo = () => this.follow();
  }
  init() {
    this.account.on('status', this.onStatus);
    this.account.on('info', this.onInfo);
    this.follow();
    this.intervals.push(
      this.timers.setInterval(() => { if (this.live()) this.list().catch(() => {}); }, this.timing.listEvery),
      this.timers.setInterval(() => this.maybeRefreshInfo({ maxAge: Math.round(this.timing.infoEvery * 0.9) }), this.timing.infoEvery)
    );
    return this;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.account.removeListener('status', this.onStatus);
    this.account.removeListener('info', this.onInfo);
    for (const timer of this.intervals) this.timers.clearInterval(timer);
    this.intervals = [];
    for (const key of ['flushTimer', 'retryTimer', 'removeTimer']) if (this[key]) this.timers.clearTimeout(this[key]);
    this.flushTimer = this.retryTimer = this.removeTimer = null;
    this.stopInfoRetry();
    this.stopNetwork();
    for (const module of [this.history, this.outbox, this.manage, this.notifier, this.files]) {
      if (module && typeof module.close === 'function') quietly(() => module.close());
    }
    if (this.store) this.store.close();
    this.store = null;
  }
  live() { return Boolean(this.store && this.signedIn && this.available && !this.closed); }
  isStale(err) { return Boolean(err && err.stale === true); }
  guard(epoch, run = null) {
    if (epoch !== this.epoch || this.closed) throw new Stale();
    if (run && run.runner.stops !== run.stops) throw new Stale();
  }
  // The cache revision (contract 3.6) moves on every reset, restore, re-key, quarantine, park or removal.
  revision(ws) { return this.revisions.get(ws) || 0; }
  bumpRevision(ws) { this.revisionSeq += 1; this.revisions.set(ws, this.revisionSeq); return this.revisionSeq; }
  detailsCurrent(ws) { return this.detailsRev.has(ws) && this.detailsRev.get(ws) === this.revision(ws); }
  follow() {
    if (this.closed) return;
    const status = this.account.status();
    const signedIn = Boolean(status.signedIn);
    const server = String(status.server || '');
    const tag = signedIn ? this.account.sessionTag : null;
    const sig = `${signedIn}\n${server}\n${tag}`;
    this.info = status.info || null;
    const available = isAvailable(this.info);
    const changed = sig !== this.followed;
    const availableChanged = available !== this.available;
    Object.assign(this, { followed: sig, signedIn, server, available });
    if (changed) {
      this.endSession();
      if (!signedIn) this.discard();
      else { this.openCache(server, tag); this.maybeRefreshInfo({ maxAge: MINUTE }); this.startNetwork(); }
    } else if (availableChanged) {
      if (available && signedIn && !this.store) this.openCache(server, tag);
      if (this.live()) this.startNetwork();
      else this.stopNetwork({ keepRuns: true });
    }
    if (!signedIn) this.maybeRefreshInfo();
    else this.stopInfoRetry();
    this.stateChanged();
  }
  endSession() {
    this.epoch += 1;
    this.stopNetwork();
    Object.assign(this, { active: null, selected: null, listing: null, listedAt: -Infinity, listError: null });
    this.lastOk.clear();
    this.detailsRev.clear();
    this.pending.rooms.clear();
    safely(this, () => this.notifier.clear());
    safely(this, () => this.files.clear());
  }
  discard() {
    this.lostUnsent = 0;
    let gone = true;
    this.stopRemoveTimer();
    safely(this, () => this.manage.onSignedOut());
    if (this.store) { gone = this.store.wipe(); this.store = null; } else if (anyExists(this.file)) {
      try { gone = openStore(this.file, { now: this.now }).wipe(); } catch (_) {
        for (const f of sidecars(this.file)) quietly(() => fs.rmSync(f, { force: true }));
        gone = !anyExists(this.file);
      }
    }
    this.storage = true;
    this.wipePending = !gone;
    if (!gone) this.retryLater();
    return gone;
  }
  retryLater() {
    if (this.retryTimer || this.closed) return;
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      if (this.closed) return;
      if (!this.signedIn && this.wipePending) this.discard();
      else if (this.signedIn && this.available && !this.store) {
        this.openCache(this.server, this.account.sessionTag);
        this.startNetwork();
        this.stateChanged();
      }
    }, this.timing.wipeRetry);
  }
  openCache(server, tag) {
    if (this.store) { if (this.store.getMeta('session') === tag && this.store.getMeta('server') === server) return true; this.wipeStore(); }
    if (!this.available && !anyExists(this.file)) return false;
    try {
      let store = openStore(this.file, { now: this.now });
      const session = store.getMeta('session');
      const at = store.getMeta('server');
      if ((session && session !== tag) || (at && at !== server)) { store.wipe(); store = openStore(this.file, { now: this.now }); }
      if (!store.getMeta('session')) store.tx(() => { store.setMeta('session', tag); store.setMeta('server', server); });
      // A workspace parked for a newer protocol tries again once per start: this may be the newer Rukoo.
      store.run(`UPDATE ws SET state = 'ok' WHERE state = 'upgrade'`);
      this.store = store;
      this.storage = true;
      this.lostUnsent += store.lostUnsent;
      const selected = store.getMeta('selected');
      this.selected = selected && store.getWs(selected) ? selected : null;
    } catch (_) { this.store = null; this.storage = false; this.retryLater(); return false; }
    safely(this, () => this.manage.onSignedIn());
    safely(this, () => this.files.onOpened());
    return true;
  }
  wipeStore() {
    const store = this.store;
    this.stopRemoveTimer();
    this.store = null;
    if (store && !store.wipe()) { this.wipePending = true; this.retryLater(); }
  }
  refreshInfo() {
    if ((!this.signedIn && !this.autoInfo) || this.closed) return Promise.resolve();
    const server = configured(this);
    if (!server) return Promise.resolve();
    const tried = this.infoTries.get(server);
    if (tried && tried.asking) return tried.asking;
    this.stopInfoRetry(server);
    const entry = { at: this.now(), asking: null, failures: tried ? tried.failures : 0 };
    this.infoTries.set(server, entry);
    entry.asking = this.account.serverInfo(server).then(() => this.infoAnswered(server, entry, true), () => this.infoAnswered(server, entry, false));
    return entry.asking;
  }
  infoAnswered(server, entry, ok) {
    entry.asking = null;
    if (ok) entry.failures = 0;
    else { entry.failures += 1; this.armInfoRetry(server, entry); }
  }
  armInfoRetry(server, entry) {
    const delays = this.timing.infoRetry || [];
    if (this.closed || this.signedIn || !this.autoInfo || entry.failures > delays.length) return;
    if (this.infoTries.get(server) !== entry) return;
    this.stopInfoRetry(server);
    const timer = this.timers.setTimeout(() => {
      if (this.infoRetryTimers.get(server) === timer) this.infoRetryTimers.delete(server);
      const status = this.account.status();
      if (this.closed || this.signedIn || !status || status.server !== server || this.answeredSince(entry)) return;
      this.refreshInfo();
    }, delays[entry.failures - 1]);
    this.infoRetryTimers.set(server, timer);
  }
  stopInfoRetry(server = null) {
    for (const [s, timer] of this.infoRetryTimers) {
      if (server !== null && s !== server) continue;
      this.timers.clearTimeout(timer);
      this.infoRetryTimers.delete(s);
    }
  }
  answeredSince(entry) {
    const at = infoAt(this);
    if (!Number.isFinite(at) || at < entry.at) return false;
    entry.failures = 0;
    return true;
  }
  retryInfo() {
    if (this.closed || this.signedIn || !this.autoInfo) return;
    const server = configured(this);
    const tried = server ? this.infoTries.get(server) : null;
    if (!tried || !tried.failures || tried.asking || this.answeredSince(tried)) return;
    if (this.now() - tried.at < this.retryGap()) return;
    this.refreshInfo();
  }
  retryGap() { return (this.timing.infoRetry || [])[0] ?? MINUTE; }
  maybeRefreshInfo({ maxAge = this.timing.infoEvery } = {}) {
    if ((!this.signedIn && !this.autoInfo) || this.closed) return;
    const server = configured(this);
    if (!server) return;
    const tried = this.infoTries.get(server);
    const failed = !this.signedIn && tried && tried.failures && !this.answeredSince(tried);
    if (tried && (tried.asking || this.now() - tried.at < (failed ? this.retryGap() : MINUTE))) return;
    const at = infoAt(this);
    if (this.info && Number.isFinite(at) && this.now() - at < maxAge) return;
    this.refreshInfo();
  }
  startNetwork() {
    if (!this.live()) return;
    this.list().catch(() => {});
    for (const row of this.store.listWs()) if (row.state === 'ok') this.schedule(row.id, 0);
    this.updateSockets();
  }
  // keepRuns: a runner whose run is on its way stays, so a start before it ends can't begin a second run.
  stopNetwork({ keepRuns = false } = {}) {
    stopSockets(this);
    for (const [ws, r] of this.runners) {
      if (r.timer) this.timers.clearTimeout(r.timer);
      r.timer = r.due = null;
      r.stops += 1;
      settle(r, { stale: true });
      if (!keepRuns || !r.running) this.runners.delete(ws);
    }
  }
  async call(ws, method, route, body, { retry = false, goneReason = 'removed' } = {}) {
    if (!this.store || !this.signedIn) throw new ChatError('signed_out');
    if (!this.available) throw new ChatError('server');
    const epoch = this.epoch;
    const full = ws ? `/v1/workspaces/${ws}${route}` : route;
    const started = this.now();
    for (let attempt = 0; ; attempt++) {
      const rev = ws ? this.revision(ws) : null;
      try {
        const res = await this.account.workspaceCall(method, full, body);
        this.guard(epoch);
        if (ws) this.lastOk.set(ws, this.now());
        return res;
      } catch (raw) {
        if (this.isStale(raw)) throw raw;
        this.guard(epoch);
        const err = chatError(raw);
        if (retry && err.code === 'rate_limited' && attempt + 1 < this.timing.writeRetries) {
          const wait = (err.retryAfter || 1) * SECOND;
          if (this.now() + wait - started <= this.timing.writeRetryWindow) {
            await new Promise((resolve) => this.timers.setTimeout(resolve, wait));
            this.guard(epoch);
            continue;
          }
        }
        // A 404 or 426 acts only under the revision the request went out under; otherwise it goes on marked superseded.
        const scoped = ws && ((err.code === 'not_found' && err.scope === 'workspace') || err.code === 'upgrade_required');
        if (scoped && this.revision(ws) !== rev) err.superseded = true;
        else if (scoped && err.code === 'upgrade_required') this.park(ws);
        else if (scoped) this.removeWorkspace(ws, goneReason);
        throw err;
      }
    }
  }
  park(ws) {
    if (!this.store || !this.store.getWs(ws)) return;
    this.store.tx(() => { this.bumpRevision(ws); this.store.updateWs(ws, { state: 'upgrade' }); });
    this.updateSockets();
    this.stateChanged();
  }
  async details(ws, { goneReason = 'removed', inRun = false, run = null } = {}) {
    const epoch = this.epoch;
    const rev = this.revision(ws);
    const ticket = (this.detailsStarted.get(ws) || 0) + 1;
    this.detailsStarted.set(ws, ticket);
    const t0 = this.now();
    const answer = wire.checkWorkspace(await this.call(ws, 'GET', '', undefined, { goneReason }));
    const t1 = this.now();
    this.guard(epoch, run);
    if (!this.store.getWs(ws)) return answer;
    // The answer of an older revision, or one a later GET / overtook, only measures the clock.
    if (this.revision(ws) !== rev || ticket < (this.detailsApplied.get(ws) || 0)) {
      this.store.tx(() => { setClock(this.store, answer.workspace.time, t0, t1); });
      return answer;
    }
    this.detailsApplied.set(ws, ticket);
    const { restored, keyChanged } = sync.restore(this, ws, answer, { t0, t1 });
    this.detailsRev.set(ws, this.revision(ws));
    if (restored || keyChanged) {
      this.roomsChanged(ws, this.store.listRooms(ws).map((r) => r.id));
      await this.hook(() => this.notifier.onReset(ws));
      await this.hook(() => this.history.onReset(ws));
      if (restored) await this.hook(() => this.outbox.kick(ws));
    }
    if ((restored || keyChanged) && !inRun) this.sync(ws, 'restore');
    this.stateChanged();
    return answer;
  }
  clock() {
    if (!this.store) return null;
    const offset = Number(this.store.getMeta('clockOffset'));
    const at = Number(this.store.getMeta('clockAt'));
    if (!Number.isFinite(offset) || !Number.isFinite(at) || this.store.getMeta('clockAt') === null) return null;
    if (this.now() - at > this.timing.clockMaxAge) return null;
    return offset;
  }
  list() {
    if (!this.live()) return Promise.resolve(null);
    if (this.listing) return this.listing;
    const epoch = this.epoch;
    const run = (async () => {
      try {
        const answer = wire.checkWorkspaces(await this.call(null, 'GET', '/v1/workspaces'));
        this.guard(epoch);
        const store = this.store;
        const known = new Set(store.listWs().map((r) => r.id));
        const listed = new Set(answer.workspaces.map((w) => w.id));
        const added = [];
        store.tx(() => { for (const w of answer.workspaces) { if (!known.has(w.id)) added.push(w.id); store.insertWs(w); } });
        this.listedAt = this.now();
        this.listError = null;
        if (!this.selected || !store.getWs(this.selected)) this.pickSelected();
        for (const id of added) this.schedule(id, 0);
        for (const id of known) if (!listed.has(id)) this.details(id, { goneReason: 'gone' }).catch(() => {});
        this.updateSockets();
        this.stateChanged();
        return answer.workspaces;
      } catch (err) {
        if (this.isStale(err)) return null;
        this.listError = err && err.code ? err.code : 'server';
        this.stateChanged();
        throw err;
      } finally { if (this.listing === run) this.listing = null; }
    })();
    this.listing = run;
    return run;
  }
  pickSelected() { const rows = this.ordered(); this.setSelected(rows.length ? rows[0].id : null); }
  setSelected(ws) {
    this.selected = ws;
    if (!this.store) return;
    if (ws) this.store.setMeta('selected', ws); else this.store.deleteMeta('selected');
  }
  ordered() { return this.store ? this.store.listWs().sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)) : []; }
  async refreshDirectory(ws, which = {}) {
    if (!this.store || !this.store.getWs(ws)) throw notFound();
    const flags = {};
    for (const [key, flag] of STALE_FLAGS) if (which[key]) flags[flag] = 1;
    if (Object.keys(flags).length) this.store.updateWs(ws, flags);
    return sync.directory(this, ws);
  }
  removeWorkspace(ws, reason = 'removed') {
    if (!this.store || !this.store.getWs(ws)) return false;
    this.bumpRevision(ws);
    // Hidden from every read first, so a deletion SQLite refuses (retried every wipeRetry) shows nothing meanwhile.
    this.store.hideWs(ws);
    const socket = this.sockets.get(ws);
    if (socket) socket.stop(1000);
    this.sockets.delete(ws);
    const r = this.runners.get(ws);
    if (r) { if (r.timer) this.timers.clearTimeout(r.timer); settle(r, { gone: true }); this.runners.delete(ws); }
    this.deleteHidden();
    this.lastOk.delete(ws);
    if (this.active && this.active.ws === ws) this.active = null;
    if (this.selected === ws) this.pickSelected();
    this.emit('event', { kind: 'removed', ws, reason });
    this.hook(() => this.history.onWorkspaceGone(ws));
    this.hook(() => this.notifier.onWorkspaceGone(ws));
    this.hook(() => this.files.onWorkspaceGone(ws));
    this.updateSockets();
    this.stateChanged();
    if (reason === 'removed') this.list().catch(() => {});
    return true;
  }
  deleteHidden() {
    const store = this.store;
    if (!store || !store.hidden.size) return;
    let deleted = false;
    for (const ws of [...store.hidden]) {
      try { store.deleteWs(ws); deleted = true; } catch (err) { this.hookFailed(err); }
    }
    // A reader may hold the WAL; the next checkpoint gets it.
    if (deleted) quietly(() => store.checkpoint());
    if (!store.hidden.size || this.removeTimer || this.closed) return;
    this.removeTimer = this.timers.setTimeout(() => {
      this.removeTimer = null;
      if (!this.closed && this.store === store) this.deleteHidden();
    }, this.timing.wipeRetry);
  }
  stopRemoveTimer() { if (this.removeTimer) this.timers.clearTimeout(this.removeTimer); this.removeTimer = null; }
  runner(ws) {
    let r = this.runners.get(ws);
    if (!r) {
      r = { running: false, again: false, timer: null, due: null, lastStart: -Infinity, failures: 0, notBefore: 0, error: null, offline: false,
        ok: false, waiters: [], detailsDue: false, nudgedAt: -Infinity, stops: 0 };
      this.runners.set(ws, r);
    }
    return r;
  }
  schedule(ws, delay = 0) {
    if (!this.live() || !this.store.getWs(ws)) return;
    const r = this.runner(ws);
    if (r.running) { if (delay === 0) r.again = true; return; }
    const now = this.now();
    const at = Math.max(now + delay, r.lastStart + this.timing.minFetchGap, r.notBefore);
    if (r.timer && r.due <= at) return;
    if (r.timer) this.timers.clearTimeout(r.timer);
    r.due = at;
    r.timer = this.timers.setTimeout(() => { r.timer = null; r.due = null; this.run(ws); }, Math.max(0, at - now));
  }
  sync(ws, why = 'manual') {
    if (!this.live() || !ws || !this.store.getWs(ws)) return Promise.resolve({ skipped: true });
    const r = this.runner(ws);
    if (why !== 'catchup') r.failures = 0;
    return new Promise((resolve) => { r.waiters.push(resolve); this.schedule(ws, 0); });
  }
  async run(ws) {
    const r = this.runners.get(ws);
    if (!r || !this.live() || !this.store.getWs(ws)) { if (r) settle(r, { skipped: true }); return; }
    if (r.running) { r.again = true; return; }
    const epoch = this.epoch;
    const stops = r.stops;
    Object.assign(r, { running: true, again: false, lastStart: this.now() });
    const waiters = r.waiters.splice(0);
    this.stateChanged();
    let outcome;
    try {
      outcome = await sync.runSync(this, ws);
      Object.assign(r, { error: null, offline: false, failures: 0, ok: true });
    } catch (err) {
      if (this.isStale(err)) outcome = { stale: true };
      else {
        const e = chatError(err);
        r.error = wire.isInternal(e.code) ? 'server' : e.code;
        r.offline = e.code === 'network' || e.status >= 500;
        if (e.code === 'rate_limited') r.notBefore = this.now() + (e.retryAfter || 1) * SECOND;
        else r.failures += 1;
        outcome = { error: e };
      }
    } finally { r.running = false; }
    for (const resolve of waiters) resolve(outcome);
    if (epoch !== this.epoch || this.runners.get(ws) !== r || this.closed) return;
    // Retired by stopNetwork while it ran: still off, the runner goes; back on, the next run follows this one.
    if (stops !== r.stops) {
      if (!this.live()) this.runners.delete(ws);
      else if (r.again) this.schedule(ws, 0);
      return;
    }
    this.stateChanged();
    const row = this.store && this.store.getWs(ws);
    if (!row || row.state !== 'ok') return;
    if (r.again) this.schedule(ws, 0);
    else if (outcome.more) this.schedule(ws, this.timing.moreAfter);
    else if (outcome.error && outcome.error.code === 'rate_limited') this.schedule(ws, 0);
    else if (outcome.error) {
      const table = this.timing.syncBackoff;
      this.schedule(ws, table[Math.min(r.failures - 1, table.length - 1)]);
    } else this.schedule(ws, this.catchupDelay(ws));
  }
  catchupDelay(ws) {
    const open = this.socketState(ws) === 'open';
    let base;
    if (open && !(this.focused && ws === this.selected)) {
      const last = this.lastOk.has(ws) ? this.lastOk.get(ws) : this.now();
      base = Math.max(this.timing.leaseRefresh - (this.now() - last), 0);
    } else base = this.focused ? this.timing.catchupFocused : this.timing.catchupAway;
    return Math.max(0, Math.round(base * (0.9 + 0.2 * this.random())));
  }
  async syncNow(ws = null) {
    if (!this.live()) return this.state();
    if (ws && !this.store.getWs(ws)) throw notFound();
    if (!ws) await this.list().catch(() => {});
    const ids = ws ? [ws] : this.store ? this.store.listWs().map((r) => r.id) : [];
    await Promise.all(ids.map((id) => this.sync(id, 'manual')));
    return this.state();
  }
  async reload(ws) {
    if (!this.store || !this.store.getWs(ws)) throw notFound();
    sync.startOver(this, ws);
    Object.assign(this.runner(ws), { detailsDue: true, error: null, failures: 0, notBefore: 0 });
    await this.hook(() => this.notifier.onReset(ws));
    await this.hook(() => this.history.onReset(ws));
    await this.hook(() => this.outbox.kick(ws));
    this.updateSockets();
    this.stateChanged();
    this.sync(ws, 'reload');
    return this.state();
  }
  socketUrl(ws) { return `${this.server.replace(/^http/, 'ws')}/v1/workspaces/${ws}/socket`; }
  socketState(ws) { const socket = this.sockets.get(ws); return socket ? socket.state : 'off'; }
  updateSockets() {
    if (!this.live() || typeof this.WebSocket !== 'function') return stopSockets(this);
    const rows = this.store.listWs().filter((r) => r.state === 'ok')
      .sort((a, b) => (b.id === this.selected) - (a.id === this.selected) || (b.activeAt || 0) - (a.activeAt || 0) || (a.id < b.id ? -1 : 1));
    const wanted = new Set(rows.slice(0, this.timing.socketsMax).map((r) => r.id));
    for (const [ws, socket] of this.sockets) { if (wanted.has(ws)) continue; socket.stop(1000); this.sockets.delete(ws); }
    for (const ws of wanted) {
      if (this.sockets.has(ws)) continue;
      const socket = this.makeSocket(ws);
      this.sockets.set(ws, socket);
      socket.start();
    }
  }
  makeSocket(ws) {
    const epoch = this.epoch;
    const mine = () => this.epoch === epoch && this.sockets.get(ws) === socket;
    const socket = new WakeSocket({
      url: this.socketUrl(ws),
      ticket: async () => wire.checkTicket(await this.call(ws, 'POST', '/socket-ticket')).ticket,
      WebSocket: this.WebSocket, timing: this.timing, random: this.random, now: this.now, timers: this.timers,
      // Wakes sent while it was down are lost: a run catches up.
      onOpen: () => { if (!mine()) return; this.sync(ws, 'socket'); this.hook(() => this.outbox.kick(ws)); },
      onWake: () => { if (mine()) this.sync(ws, 'wake'); },
      onLease: () => { if (mine()) this.sync(ws, 'lease'); },
      onRemoved: () => {
        if (!mine()) return;
        const ok = () => mine() && this.store && this.store.getWs(ws) && this.store.getWs(ws).state === 'ok';
        this.details(ws).then(() => { if (ok()) socket.start(); }, (err) => {
          if (this.isStale(err) || !ok()) return;
          // A 404 or 426 from before a reset: the socket asks again under the cache as it is now.
          if (err && err.superseded) return socket.tryAgain(0);
          const code = err && err.code;
          if (['signed_out', 'not_found', 'forbidden', 'upgrade_required'].includes(code)) return;
          socket.tryAgain(code === 'rate_limited' ? (err.retryAfter || 1) * SECOND : 0);
        });
      },
      onChange: () => this.stateChanged()
    });
    return socket;
  }
  setFocused(on) { const was = this.focused; this.focused = Boolean(on); if (this.focused && !was) this.nudge('focus'); }
  nudge(why = 'focus') {
    this.retryInfo();
    if (this.closed || !this.live()) return;
    const now = this.now();
    if (now - this.listedAt >= this.timing.listFocusGap) this.list().catch(() => {});
    for (const row of this.store.listWs()) {
      if (row.state !== 'ok') continue;
      const r = this.runner(row.id);
      r.failures = 0;
      if (row.id !== this.selected) this.schedule(row.id, Math.floor(this.random() * this.timing.focusSpread));
      else if (now - r.nudgedAt >= this.timing.focusRunGap) { r.nudgedAt = now; this.schedule(row.id, 0); }
    }
    for (const socket of this.sockets.values()) socket.nudge();
    this.hook(() => this.outbox.kick());
  }
  setActive(active) {
    this.active = active && typeof active.ws === 'string' && typeof active.room === 'string' ? { ws: active.ws, room: active.room } : null;
    if (this.active) this.touch(this.active.ws);
  }
  isOnScreen(ws, room) { return Boolean(this.focused && this.active && this.active.ws === ws && this.active.room === room); }
  touch(ws) {
    if (!this.store || !this.store.getWs(ws)) return;
    this.store.updateWs(ws, { activeAt: this.now() });
    this.updateSockets();
  }
  capabilities() { return capabilitiesOf(this.info); }
  filesInfo() { return filesOf(this.info); }
  agentsInfo() { return agentsOf(this.info); }
  me(ws) {
    const row = this.store && this.store.getWs(ws);
    return row && row.me ? { id: row.me, name: row.myName, role: row.role } : null;
  }
  select(ws) {
    if (ws !== null && !this.store.getWs(ws)) throw notFound();
    this.setSelected(ws);
    if (ws) { this.touch(ws); this.sync(ws, 'select'); }
    this.updateSockets();
    this.stateChanged();
    return this.state();
  }
  totals() {
    const out = new Map();
    if (!this.store) return out;
    const rows = this.store.all(
      `SELECT ws, SUM(CASE WHEN muted = 1 THEN 0 WHEN kind = 'dm' THEN unread ELSE mentions END) AS attention,
              MAX(CASE WHEN muted = 0 AND unread > 0 THEN 1 ELSE 0 END) AS unread
       FROM room GROUP BY ws`
    );
    for (const r of rows) out.set(r.ws, { attention: Math.min(r.attention || 0, 100), unread: Boolean(r.unread) });
    return out;
  }
  summary(row, totals = this.totals().get(row.id)) {
    const r = this.runners.get(row.id);
    return {
      id: row.id, name: row.name, role: row.role, status: row.state !== 'ok' ? row.state : row.fresh ? 'loading' : 'ok', syncing: Boolean(r && r.running),
      socket: this.socketState(row.id), error: r && r.error ? r.error : null, attention: totals ? totals.attention : 0, unread: totals ? totals.unread : false
    };
  }
  connection(workspaces) {
    if (!this.live()) return 'idle';
    const w = workspaces.find((x) => x.id === this.selected) || workspaces[0];
    if (!w) return this.listError === 'network' ? 'offline' : Number.isFinite(this.listedAt) ? 'online' : 'connecting';
    const r = this.runners.get(w.id);
    // The last run failed on the network or a 5xx: offline, even while a socket is open (contract 3.6).
    if (w.error === 'network' || (r && r.offline && w.error)) return 'offline';
    if (w.status === 'quarantined' || w.status === 'upgrade') return 'idle';
    if (w.socket === 'open') return 'online';
    if (w.socket === 'off' && r && r.ok && !w.error) return 'online';
    return 'connecting';
  }
  state({ take = false } = {}) {
    const info = this.info || {};
    const ws = info.workspace && typeof info.workspace === 'object' ? info.workspace : {};
    const totals = this.totals();
    const workspaces = this.ordered().map((row) => this.summary(row, totals.get(row.id)));
    const attention = workspaces.reduce((sum, w) => sum + w.attention, 0);
    const unread = workspaces.some((w) => w.unread);
    const operator = info.operator && typeof info.operator === 'object' ? { name: text(info.operator.name), url: text(info.operator.url, 2000) } : null;
    const jurisdiction = info.hosting && ['eu', 'us', 'fedramp'].includes(info.hosting.jurisdiction) ? info.hosting.jurisdiction : null;
    const retention = ws.retention && isInt(ws.retention.contentDays) && isInt(ws.retention.feedDays)
      ? { contentDays: ws.retention.contentDays, feedDays: ws.retention.feedDays } : null;
    const limits = ws.limits && isInt(ws.limits.workspacesPerAccount) && isInt(ws.limits.members)
      ? { workspacesPerAccount: ws.limits.workspacesPerAccount, members: ws.limits.members } : null;
    let unsent = 0;
    let pendingJoin = false;
    try {
      unsent = this.store ? Number(this.outbox.unsent()) || 0 : 0;
      pendingJoin = Boolean(this.manage.pendingJoin());
    } catch (err) { this.hookFailed(err); }
    const state = {
      // session moves on with every session, so what only one session may see (an agent's key) goes with it.
      available: this.available, storage: this.storage, signedIn: this.signedIn, session: this.epoch, server: this.server, host: hostOf(this.server),
      operator, jurisdiction, signups: ['open', 'invite', 'closed'].includes(info.signups) ? info.signups : null, inviteSignups: ws.inviteSignups === true,
      retention, limits, notifications: this.settings().chatNotifications !== false, pendingJoin, unsent, lostUnsent: this.lostUnsent,
      selected: this.selected, connection: this.connection(workspaces), attention: Math.min(attention, 100), unread, workspaces,
      capabilities: this.capabilities(), files: this.filesInfo(), agents: this.agentsInfo()
    };
    if (take && this.lostUnsent) { this.lostUnsent = 0; this.stateChanged(); }
    return state;
  }
  view(ws) {
    const { store } = this;
    const row = store.getWs(ws);
    if (!row) throw notFound();
    const members = store.listMembers(ws);
    const me = members.find((m) => m.id === row.me) || { id: row.me, kind: 'human', name: row.myName || '', role: row.role, state: 'active', joinedAt: 0 };
    return { ws: this.summary(row), me, rooms: store.listRooms(ws).map(wire.toRoom), members, membersMore: Boolean(row.membersMore),
      channels: store.listChannels(ws), blocks: store.listBlocks(ws) };
  }
  emitChat(payload) {
    if (!payload || typeof payload !== 'object' || this.closed) return;
    if (payload.kind === 'state') return void this.stateChanged();
    if (payload.kind === 'rooms') {
      const ids = (Array.isArray(payload.rooms) ? payload.rooms : []).map((r) => (typeof r === 'string' ? r : r && r.id)).filter(Boolean);
      return void this.roomsChanged(payload.ws, ids, Array.isArray(payload.removed) ? payload.removed : []);
    }
    this.emit('event', payload);
  }
  emitUpdated(ws, room, ids) {
    if (!this.store || !Array.isArray(ids) || !ids.length) return;
    const events = [];
    for (const id of new Set(ids)) { const row = this.store.eventById(ws, id); if (row && row.room === room) events.push(wire.toRenderer(row)); }
    if (events.length) this.emit('event', { kind: 'updated', ws, conversation: room, events: events.sort((a, b) => a.seq - b.seq) });
  }
  roomsChanged(ws, ids = [], removed = []) {
    if (!ws || this.closed) return;
    let p = this.pending.rooms.get(ws);
    if (!p) this.pending.rooms.set(ws, (p = { ids: new Set(), removed: new Set() }));
    for (const id of ids) p.ids.add(id);
    for (const id of removed) p.removed.add(id);
    this.stateChanged();
  }
  stateChanged() {
    if (this.closed) return;
    this.pending.state = true;
    if (!this.flushTimer) this.flushTimer = this.timers.setTimeout(() => this.flush(), this.timing.coalesce);
  }
  flush() {
    this.flushTimer = null;
    if (this.closed) return;
    const rooms = this.pending.rooms;
    this.pending.rooms = new Map();
    for (const [ws, p] of this.store ? rooms : []) {
      if (!this.store.getWs(ws)) continue;
      const out = [];
      const removed = new Set(p.removed);
      for (const id of p.ids) { const row = this.store.getRoom(ws, id); if (row) out.push(wire.toRoom(row)); else removed.add(id); }
      for (const id of removed) if (this.store.getRoom(ws, id)) removed.delete(id);
      if (out.length || removed.size) this.emit('event', { kind: 'rooms', ws, rooms: out, removed: [...removed] });
    }
    if (!this.pending.state) return;
    this.pending.state = false;
    const state = this.state();
    const json = JSON.stringify(state);
    if (json === this.sentState) return;
    this.sentState = json;
    this.emit('event', { kind: 'state', state });
  }
  settingsChanged() { this.stateChanged(); }
  show(notice) { if (!this.closed) this.emit('notify', notice); }
  hide(id) { if (!this.closed) this.emit('unnotify', id); }
  hook(fn) {
    try {
      const value = fn();
      if (value && typeof value.then === 'function') return value.then(() => {}, (err) => { if (!this.isStale(err)) this.hookFailed(err); });
    } catch (err) { if (!this.isStale(err)) this.hookFailed(err); }
    return Promise.resolve();
  }
  hookFailed(err) {
    this.hookError = err;
    if (process.env.SEM_TRACE) console.warn('[chat] a module hook failed:', err && err.stack ? err.stack : err);
  }
  // For tests (contract 4.8): without message text, tokens or tickets.
  debugState() {
    const store = this.store;
    const workspaces = (store ? store.listWs() : []).map((row) => {
      const r = this.runners.get(row.id);
      const socket = this.sockets.get(row.id);
      const count = (table) => store.get(`SELECT COUNT(*) AS n FROM ${table} WHERE ws = ?`, row.id).n;
      return {
        id: row.id, name: row.name, role: row.role, me: row.me, state: row.state, passing: Boolean(row.passing), fresh: Boolean(row.fresh),
        cursor: Boolean(row.cursor), generation: Boolean(row.generation),
        stale: { members: Boolean(row.membersStale), channels: Boolean(row.channelsStale), blocks: Boolean(row.blocksStale) },
        syncedAt: row.syncedAt, activeAt: row.activeAt, syncing: Boolean(r && r.running), error: r ? r.error : null, failures: r ? r.failures : 0,
        socket: socket ? socket.state : 'off', socketAttempt: socket ? socket.attempt : 0,
        rooms: store.listRooms(row.id).map((room) => ({ ...pick(room, DEBUG_ROOM), muted: Boolean(room.muted) })),
        events: count('event'), passRooms: count('pass_room'), members: count('member'), channels: count('channel'), blocks: count('block'),
        outbox: store.outboxForWs(row.id).map((o) => ({ ...pick(o, DEBUG_OUTBOX), operationId: Boolean(o.operationId) }))
      };
    });
    return {
      file: this.file, exists: anyExists(this.file), storage: this.storage, signedIn: this.signedIn, available: this.available, live: this.live(),
      epoch: this.epoch, focused: this.focused, active: this.active, selected: this.selected,
      listedAt: Number.isFinite(this.listedAt) ? this.listedAt : null, listError: this.listError, unsent: store ? store.countUnsent() : 0,
      staged: [...this.files.staged.values()].map((e) => ({ stage: e.stage, ws: e.ws, room: e.conversation, state: e.state, error: e.error, file: e.file })),
      views: this.files.views.size, hookError: this.hookError ? String(this.hookError.message || this.hookError).slice(0, 500) : null, workspaces
    };
  }
}
module.exports = { WorkspaceService, chatTiming, blankState, isAvailable, capabilitiesOf, filesOf, TIMING, Stale };
