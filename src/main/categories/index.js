'use strict';
const { readJson } = require('../json-file');
// Inbox categories, kept in the Rukoo account; an email's category is its correction, its sender's rule, its first sort or the rules.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { t } = require('../../i18n');
const { PRESETS, PRESET_COLORS, presetFor } = require('./rules');
const jevApi = require('./jev');
const { encodeId } = require('../engine');

const SETTING = 'categories';
const MESSAGE_ID_MAX = 256;
const MAX_CATEGORIES = 12;
const SORT_AFTER = 1500;
const JEV_AT_ONCE = 3;
const JEV_CONFIDENT = 0.5; // below this Jev's choice is a guess, and the email goes to the unsure category
const RECENT = 12; // Jev's last decisions, for the sidebar
const LIVE_EVERY = 2000; // while Jev works through a long list, the inbox catches up this often
const COLORS = ['#ff5d73', '#4a7dff', '#2fd6c0', '#f5c542', '#c56cf0', '#ff8a3d', '#5ec2ff', '#7a808e'];
const lower = (address) => String(address || '').trim().toLowerCase();
const unref = (timer) => { if (timer.unref) timer.unref(); return timer; };
const changedState = (self) => { self.changed(); return self.state(); };
const reconsider = (self) => { self.emit('changed'); self.emit('reconsider'); };
function entry(k, v) {
  const preset = PRESETS.includes(k) ? k : null;
  const o = v || {};
  return {
    id: k, preset, name: o.name || (preset ? t(`categories.presets.${preset}.name`) : k), description: o.description || (preset ? t(`categories.presets.${preset}.description`) : ''),
    custom: { name: Boolean(o.name), description: Boolean(o.description) }, color: o.color || PRESET_COLORS[preset] || COLORS[0], order: Number(o.order) || 0, inbox: o.inbox !== false
  };
}
class Categories extends EventEmitter {
  // jevGeneration: bumped by every change to Jev's settings, so answers to older requests are dropped.
  constructor({ engine, account, secrets, dataDir, jev = jevApi }) {
    super();
    Object.assign(this, { engine, account, secrets, dataDir, jev, local: {}, timer: null, retryTimer: null, sorting: null, jevBusyUntil: 0, jevGeneration: 0, redo: new Set(), asking: new Set(),
      progress: { running: false, user: false, again: false, total: 0, done: 0, asked: 0, answered: 0, sorted: 0, waiting: 0, startedAt: 0, finishedAt: 0 },
      recent: [], progressTimer: null, liveTimer: null, soonUser: false, running: false, recordsTimer: null, recordsLater: false });
  }
  file() { return path.join(this.dataDir, 'categories.json'); }
  init() {
    this.local = readJson(this.file(), {});
    this.redo = new Set(Array.isArray(this.local.redo) ? this.local.redo.filter((k) => typeof k === 'string') : []);
    this.engine.categoryOf = (acc, m) => this.of(acc, m);
    this.engine.hiddenCategories = () => this.hiddenFromInbox();
    this.account.on('records', ({ collections }) => {
      if (collections.some((c) => ['category', 'classification', 'override', 'sender', 'setting'].includes(c))) this.recordsChanged();
      if (collections.some((c) => c === 'category' || c === 'setting')) this.emit('reconsider');
    });
    this.engine.on('updated', () => this.soon());
    return this;
  }
  saveLocal() {
    const written = this.account.flush();
    this.local.redo = written ? [...this.redo] : [...new Set([...(this.local.redo || []), ...this.redo])];
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.file(), JSON.stringify(this.local));
  }
  changed() {
    this.recordsLater = false;
    this.emit('changed');
    this.engine.emit('updated');
  }
  // A burst of records redraws when it starts and once more on the next turn; a running sort paces it with live().
  recordsChanged() {
    if (this.running) return this.live();
    if (this.recordsTimer) { this.recordsLater = true; return; }
    this.changed();
    this.recordsTimer = setImmediate(() => { this.recordsTimer = null; if (this.recordsLater) this.changed(); });
  }
  settings() {
    const v = this.account.get('setting', SETTING) || {};
    return { enabled: v.enabled === true, unsure: typeof v.unsure === 'string' ? v.unsure : 'to-read', seeded: v.seeded === true };
  }
  putSettings(patch) { this.account.put('setting', SETTING, { ...this.settings(), ...patch }); }
  list() { return this.account.list('category').map(({ k, v }) => entry(k, v)).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)); }
  hiddenFromInbox() { return this.settings().enabled ? new Set(this.list().filter((c) => !c.inbox).map((c) => c.id)) : new Set(); }
  preview() { return this.settings().seeded ? this.list() : PRESETS.map((id, order) => entry(id, { color: PRESET_COLORS[id], order })); }
  seed() {
    if (this.settings().seeded) return;
    PRESETS.forEach((id, order) => {
      if (this.account.get('category', id) === undefined) this.account.put('category', id, { name: null, description: null, color: PRESET_COLORS[id], order });
    });
    this.putSettings({ seeded: true });
  }
  state() {
    const s = this.settings();
    const list = this.list();
    const j = this.local.jev;
    return {
      enabled: s.enabled, unsure: list.some((c) => c.id === s.unsure) ? s.unsure : (list[0] && list[0].id) || null, categories: list,
      jev: { on: Boolean(j && j.on), hasKey: Boolean(j && j.key), error: (j && j.error) || null, model: jevApi.MODEL },
      senders: this.account.list('sender').filter(({ v }) => v && list.some((c) => c.id === v.category)).map(({ k, v }) => ({ address: k, category: v.category }))
        .sort((a, b) => a.address.localeCompare(b.address)),
      muted: list.filter((c) => this.mutedIds().includes(c.id)).map((c) => c.id), signedIn: this.account.signedIn, limit: MAX_CATEGORIES
    };
  }
  setEnabled(on) {
    if (on) this.seed();
    this.putSettings({ enabled: Boolean(on) });
    this.changed();
    if (on) this.soon(0, { user: true });
    return this.state();
  }
  setUnsure(id) {
    if (!this.list().some((c) => c.id === id)) throw new Error('invalid');
    this.putSettings({ unsure: id });
    return changedState(this);
  }
  saveCategory({ id = null, name, description, color, inbox } = {}) {
    const list = this.list();
    const was = id ? this.account.get('category', id) : undefined;
    if (id && was === undefined) throw new Error('invalid');
    if (!id && list.length >= MAX_CATEGORIES) throw new Error(t('categories.errors.tooMany', { count: MAX_CATEGORIES }));
    const key = id || `c-${crypto.randomBytes(5).toString('hex')}`;
    const clean = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
    const value = { ...(was || {}), name: name === undefined ? (was && was.name) || null : clean(name, 40),
      description: description === undefined ? (was && was.description) || null : clean(description, 400),
      color: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : (was && was.color) || COLORS[list.length % COLORS.length],
      order: was ? Number(was.order) || 0 : Math.max(-1, ...list.map((c) => c.order)) + 1 };
    if (inbox === false) value.inbox = false;
    else if (inbox === true) delete value.inbox;
    if (!PRESETS.includes(key) && !value.name) throw new Error(t('categories.errors.needName'));
    this.account.put('category', key, value);
    this.changed();
    return { ...this.state(), saved: key };
  }
  removeCategory(id) {
    const list = this.list();
    if (!list.some((c) => c.id === id)) throw new Error('invalid');
    if (list.length <= 1) throw new Error(t('categories.errors.last'));
    this.account.remove('category', id);
    if (this.settings().unsure === id) this.putSettings({ unsure: list.find((c) => c.id !== id).id });
    if (this.mutedIds().includes(id)) { this.local.muted = this.mutedIds().filter((k) => k !== id); this.saveLocal(); }
    return changedState(this);
  }
  reorder(ids) {
    const list = this.list();
    if (ids.length !== list.length || !list.every((c) => ids.includes(c.id))) throw new Error('invalid');
    ids.forEach((id, order) => {
      const v = this.account.get('category', id);
      if (Number(v.order) !== order) this.account.put('category', id, { ...v, order });
    });
    return changedState(this);
  }
  // A very long Message-ID (the sender's choice) is kept as its hash, so no email makes a record too large to sync.
  key(acc, m) {
    const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
    const id = !m.messageId ? `h:${sha(`${lower(m.from && m.from.address)}\n${m.date}\n${m.subject || ''}`)}` : m.messageId.length > MESSAGE_ID_MAX ? `m:${sha(m.messageId)}` : m.messageId;
    return `${lower(acc.email)}\n${id}`;
  }
  own(acc) { return [acc.email, ...((acc.aliases || []).map((a) => a.address))].filter(Boolean); }
  writtenTo() {
    if (this.written && Date.now() - this.written.at < 30000) return this.written.set;
    const set = new Set();
    for (const cache of this.engine.caches.values()) {
      const sent = Object.entries(cache.boxes).filter(([folderPath]) => (cache.folders.find((f) => f.path === folderPath) || {}).role === 'sent');
      for (const [, box] of sent) for (const m of box.messages) for (const a of [...(m.to || []), ...(m.cc || [])]) if (a && a.address) set.add(lower(a.address));
    }
    this.written = { set, at: Date.now() };
    return set;
  }
  byRules(acc, m, ids, unsure, order = this.list().map((c) => c.id)) {
    const known = this.writtenTo().has(lower(m.from && m.from.address));
    const { preset, strength } = presetFor(m, { own: this.own(acc), vip: this.engine.isVip(m.from), known }, order);
    return ids.has(preset) ? { category: preset, strength } : { category: unsure, strength: 'weak' };
  }
  context() {
    const s = this.settings();
    const order = s.enabled ? this.list().map((c) => c.id) : [];
    if (!order.length) return null;
    const ids = new Set(order);
    return { ids, order, unsure: ids.has(s.unsure) ? s.unsure : order[0] };
  }
  of(acc, m, ctx = this.context()) {
    if (!ctx) return null;
    const { ids, order, unsure } = ctx;
    const key = this.key(acc, m);
    for (const [collection, k] of [['override', key], ['sender', lower(m.from && m.from.address)], ['classification', key]]) {
      const v = this.account.get(collection, k);
      if (v && ids.has(v.category)) return v.category;
    }
    return this.byRules(acc, m, ids, unsure, order).category;
  }
  move(ids, category, { sender = false } = {}) {
    if (!this.list().some((c) => c.id === category)) throw new Error('invalid');
    const senders = new Set();
    for (const id of ids) {
      const { acc, msg } = this.engine.locate(id);
      this.account.put('override', this.key(acc, msg), { category, at: Date.now() });
      if (sender && msg.from && msg.from.address) senders.add(lower(msg.from.address));
    }
    for (const address of senders) this.account.put('sender', address, { category, at: Date.now() });
    this.changed();
    return true;
  }
  forgetSender(address) {
    this.account.remove('sender', lower(address));
    this.changed();
    return true;
  }
  soon(delay = SORT_AFTER, { user = false } = {}) {
    clearTimeout(this.timer);
    this.soonUser = this.soonUser || user;
    const go = () => { const asked = this.soonUser; this.soonUser = false; this.sort({ user: asked }).catch(() => {}); };
    this.timer = unref(setTimeout(go, delay));
  }
  unsorted({ again = false } = {}) {
    const out = [];
    for (const acc of this.engine.accounts) {
      const cache = this.engine.caches.get(acc.id);
      if (!cache) continue;
      for (const f of cache.folders.filter((x) => x.role === 'inbox' && cache.boxes[x.path])) {
        for (const m of cache.boxes[f.path].messages) {
          const key = this.key(acc, m);
          if (this.toSort(key, again)) out.push({ id: encodeId(acc.id, f.path, m.uid), acc, m, key });
        }
      }
    }
    return out.sort((a, b) => b.m.date - a.m.date);
  }
  toSort(key, again = false) { return this.account.get('override', key) === undefined && (again || this.redo.has(key) || this.account.get('classification', key) === undefined); }
  jevWanted() { return Boolean(this.local.jev && this.local.jev.on && this.local.jev.key); }
  jevKey() {
    const j = this.local.jev;
    if (!this.jevWanted() || j.error === 'key' || Date.now() < this.jevBusyUntil) return null;
    try { return this.secrets.decrypt(j.key); } catch (_) { return null; }
  }
  sort({ again = false, user = false } = {}) {
    if (!this.settings().enabled) return Promise.resolve(0);
    if (this.sorting) {
      this.followUp = { again: Boolean(this.followUp && this.followUp.again) || again, user: Boolean(this.followUp && this.followUp.user) || user };
      return this.sorting;
    }
    clearTimeout(this.timer);
    this.timer = null;
    user = user || this.soonUser;
    this.soonUser = false;
    this.sorting = (async () => {
      let total = 0;
      for (let ask = { again, user }; ask; ask = this.followUp) {
        this.followUp = null;
        if (!this.settings().enabled) break;
        this.running = true; // before run() stores anything, which it can do before its first await
        try { total += await this.run(ask.again, ask.user); } finally { this.running = false; }
      }
      return total;
    })().finally(() => { this.sorting = null; });
    return this.sorting;
  }
  async run(again, user = false) {
    const list = this.list();
    if (!list.length) return 0;
    const ids = new Set(list.map((c) => c.id));
    const s = this.settings();
    const unsure = ids.has(s.unsure) ? s.unsure : list[0].id;
    const wanted = this.jevWanted();
    const key = this.jevKey();
    const generation = this.jevGeneration;
    // Sorting again replaces what an email had; otherwise the first stored category stays (first write wins).
    const replace = (k) => again || this.redo.has(k);
    const store = (k, value) => {
      const done = replace(k) ? this.account.put('classification', k, value) : this.account.put('classification', k, value, { ifAbsent: true });
      this.redo.delete(k);
      return done;
    };
    const later = (k) => { if (replace(k)) this.redo.add(k); };
    const forJev = [];
    let sorted = 0, byRules = 0, waiting = 0;
    for (const item of this.unsorted({ again })) {
      if (!item.m.signals) continue; // cached before Rukoo kept the mail-kind headers: the next sync brings them
      const rule = this.byRules(item.acc, item.m, ids, unsure);
      if (rule.strength === 'strong' || !wanted) {
        byRules++;
        if (store(item.key, { category: rule.category, source: 'rules', at: Date.now() }) !== false) sorted++;
      } else if (key) forJev.push(item);
      else { waiting++; later(item.key); }
    }
    const p = this.progress;
    const news = user || byRules + forJev.length;
    if (news) Object.assign(p, { running: true, user, again, total: byRules + forJev.length, done: byRules, asked: forJev.length, answered: 0, sorted, waiting, startedAt: Date.now(), finishedAt: 0 });
    if (news || p.waiting !== waiting) { p.waiting = waiting; this.progressChanged(true); }
    // A re-sort's emails go on file before Jev is asked, so a quit meanwhile resumes after a restart.
    const pending = forJev.filter((item) => replace(item.key));
    if (pending.length) { for (const item of pending) this.redo.add(item.key); this.saveLocal(); }
    let stop = null;
    let cancelled = false; // Jev or categories off, or a new key: nothing more goes to TypeSafe
    const next = async () => {
      while (forJev.length && !stop && !cancelled) {
        if (!this.settings().enabled || this.jevGeneration !== generation || this.jevKey() !== key) { cancelled = true; break; }
        const { id, acc, m, key: k } = forJev.shift();
        try {
          const own = this.own(acc).map(lower);
          const toMe = (m.to || []).some((a) => own.includes(lower(a.address)));
          const res = await this.jev.classify(key, m, list, { toMe });
          // Settings changed while the answer was on its way: it isn't stored, and the email waits for the next sort.
          if (!this.settings().enabled || this.jevGeneration !== generation) { later(k); cancelled = true; break; }
          const sure = res.confidence >= JEV_CONFIDENT;
          const category = sure ? res.category : unsure;
          if (store(k, { category, source: 'jev', confidence: res.confidence, model: res.model, at: Date.now() }) !== false) { sorted++; this.live(); }
          Object.assign(p, { answered: p.answered + 1, done: p.done + 1, sorted });
          const decision = { id, subject: m.subject || '', from: (m.from && (m.from.name || m.from.address)) || '', category, chose: res.category, confidence: res.confidence, sure, at: Date.now() };
          this.recent = [decision, ...this.recent.filter((r) => r.id !== id)].slice(0, RECENT); // one entry per email, the newest
          this.progressChanged();
        } catch (err) { later(k); stop = err; } finally {
          this.asking.delete(k); // its notification may wait for this answer (notices.js)
          this.emit('sorted', k);
        }
      }
    };
    const asked = forJev.length;
    for (const item of forJev) this.asking.add(item.key);
    await Promise.all(Array.from({ length: JEV_AT_ONCE }, next));
    this.asking.clear();
    for (const item of forJev) later(item.key);
    const held = Boolean(this.liveTimer);
    clearTimeout(this.liveTimer);
    this.liveTimer = null;
    if (p.running) Object.assign(p, { running: false, sorted, waiting: this.jevWanted() ? waiting + (p.asked - p.answered) : 0, finishedAt: Date.now() });
    // Jev answered again after being busy or out of reach; a refused key only clears with a new key (setJev).
    if (this.jevGeneration === generation && stop) this.jevFailed(stop);
    else if (this.jevGeneration === generation && asked && this.local.jev && (this.local.jev.error === 'busy' || this.local.jev.error === 'network')) this.setJevError(null);
    if (wanted && !key && Date.now() < this.jevBusyUntil && !this.retryTimer) this.retryAfter(this.jevBusyUntil - Date.now() + 1000);
    if (this.redo.size || (this.local.redo && this.local.redo.length)) this.saveLocal();
    if (sorted || held) this.changed();
    this.progressChanged(true);
    return sorted;
  }
  live() {
    if (!this.liveTimer) this.liveTimer = unref(setTimeout(() => { this.liveTimer = null; this.changed(); }, LIVE_EVERY));
  }
  activity() {
    const jev = this.jevWanted();
    return { ...this.progress, jev, error: jev ? (this.local.jev || {}).error || null : null, retryAt: jev && this.jevBusyUntil > Date.now() ? this.jevBusyUntil : 0, recent: this.recent.slice() };
  }
  progressChanged(now = false) {
    if (!now && this.progressTimer) return;
    clearTimeout(this.progressTimer);
    this.progressTimer = null;
    const tell = () => { this.progressTimer = null; this.emit('progress', this.activity()); };
    if (now) tell();
    else this.progressTimer = unref(setTimeout(tell, 150));
  }
  jevFailed(err) {
    if (err && err.code === 'key') { this.setJevError('key'); return; }
    const wait = 5 * 60 * 1000;
    this.jevBusyUntil = Date.now() + wait;
    this.setJevError(err && err.code === 'busy' ? 'busy' : 'network');
    this.retryAfter(wait + 1000);
  }
  retryAfter(ms) {
    clearTimeout(this.retryTimer);
    this.retryTimer = unref(setTimeout(() => { this.retryTimer = null; this.sort().catch(() => {}); }, ms));
  }
  setJevError(code) {
    this.local.jev = { ...(this.local.jev || {}), error: code };
    this.saveLocal();
    reconsider(this);
    this.progressChanged(true);
  }
  setJev({ on, key } = {}) {
    const j = { ...(this.local.jev || {}) };
    if (typeof key === 'string' && key.trim()) j.key = this.secrets.encrypt(key.trim());
    if (key === null) delete j.key;
    if (typeof on === 'boolean') j.on = on && Boolean(j.key);
    j.error = null;
    this.local.jev = j;
    this.jevBusyUntil = 0;
    this.jevGeneration += 1;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.saveLocal();
    reconsider(this);
    if (!j.on) this.progress.waiting = 0; // what waited for Jev is the next sort's to count
    this.progressChanged(true);
    if (j.on) this.soon(0, { user: true });
    return this.state();
  }
  sortAgain() { return this.sort({ again: true, user: true }); }
  mutedIds() { return Array.isArray(this.local.muted) ? this.local.muted.filter((k) => typeof k === 'string') : []; }
  setNotify(id, on) {
    if (!this.list().some((c) => c.id === id)) throw new Error('invalid');
    const ids = this.mutedIds().filter((k) => k !== id);
    this.local.muted = on ? ids : [...ids, id];
    this.saveLocal();
    reconsider(this);
    return this.state();
  }
  noticeContext() {
    const ctx = this.context();
    const ids = this.mutedIds();
    const muted = new Set(ctx ? ctx.order.filter((id) => ids.includes(id)) : []);
    return { ...ctx, muted, jev: Boolean(muted.size && this.jevKey()), again: Boolean(this.followUp && this.followUp.again) };
  }
  notice(m, { jev = true, ctx = this.noticeContext() } = {}) {
    if (!ctx.muted.size) return { what: 'show', key: null };
    const found = (() => { try { return this.engine.locate(m.id); } catch (_) { return null; } })();
    if (!found || !found.msg) return { what: ctx.muted.has(m.category) ? 'mute' : 'show', key: null };
    const key = this.key(found.acc, found.msg);
    if (jev && this.jevSoon(found.acc, found.msg, key, ctx)) return { what: 'wait', key };
    return { what: ctx.muted.has(this.of(found.acc, found.msg, ctx)) ? 'mute' : 'show', key };
  }
  jevSoon(acc, m, key, ctx) {
    if (!ctx.jev || this.account.get('override', key) !== undefined) return false;
    const sender = this.account.get('sender', lower(m.from && m.from.address));
    if (sender && ctx.ids.has(sender.category)) return false;
    if (this.asking.has(key)) return true;
    if (!m.signals || !this.toSort(key, ctx.again)) return false;
    return this.byRules(acc, m, ctx.ids, ctx.unsure, ctx.order).strength !== 'strong';
  }
  close() {
    for (const timer of [this.timer, this.retryTimer, this.progressTimer, this.liveTimer]) clearTimeout(timer);
    clearImmediate(this.recordsTimer);
    this.recordsTimer = null;
  }
}

module.exports = { Categories, MAX_CATEGORIES, JEV_CONFIDENT };
