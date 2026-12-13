'use strict';
// The open room (team chat contract 3.7, 3.9, 3.13). A page joins the cached range [lo, hi] only when it adjoins or
// overlaps; each page checks, in its transaction, the grant and cache revision it started under.
const wire = require('./wire');
const { recount } = require('./sync');
const { ROOM_CACHE_MAX } = require('./store');
const { ChatError } = wire;
const keyOf = (ws, room) => `${ws}\n${room}`;
const AROUND = 50; // events before a notification's target that the opened view shows
const THREAD_EXTRA_MAX = 5000; // events a thread keeps from pages the cache couldn't take
function detached(e, removed) {
  const message = e.kind === 'message.posted', gone = message && (e.redacted === true || removed), data = {};
  for (const key of ['name', 'visibility', 'member', 'members', 'target', 'targetSeq', 'emoji']) if (e[key] !== undefined) data[key] = e[key];
  const rich = message && !gone;
  return {
    seq: e.seq, id: e.id, kind: e.kind, actor: e.actor, at: e.at, root: e.root ?? null, text: rich ? e.text : null,
    mentions: rich ? e.mentions || [] : [], redacted: Boolean(gone), data, attachments: rich ? e.attachments || [] : [],
    previews: rich ? e.previews || [] : [], reactions: rich ? e.reactions || [] : []
  };
}
function bySeq(a, b) { return a.seq - b.seq; }
function badgesAt(store, ws, c, to) {
  const r = store.getRoom(ws, c);
  if (!r) return;
  if (to >= r.head) { if (r.unread || r.mentions) store.setRoomFields(ws, c, { unread: 0, mentions: 0 }); return; }
  const me = store.getWs(ws)?.me;
  const covers = r.lo !== null && r.hi !== null && r.hi >= r.head && r.lo <= to + 1;
  if (covers && me) store.setRoomFields(ws, c, store.countBadges(ws, c, to, me));
}
function current(e, floor, gone) {
  if (e.seq < floor) return null;
  if (e.kind !== 'message.posted' || e.redacted || !gone(e.id)) return e;
  return { ...e, text: null, mentions: [], redacted: true, attachments: [], previews: [], reactions: [] };
}
class History {
  static METHODS = {
    chatOpen: (svc, ws, c, opts) => svc.history.openRoom(ws, c, opts), chatClose: (svc) => svc.history.closeRoom(),
    chatOlder: (svc, ws, c, before) => svc.history.older(ws, c, before), chatThread: (svc, ws, c, root) => svc.history.thread(ws, c, root),
    chatRoomMembers: (svc, ws, c) => svc.history.roomMembers(ws, c), chatRead: (svc, ws, c, seq) => svc.history.read(ws, c, seq),
    chatMarkRead: (svc, ws, c) => svc.history.markRead(ws, c), chatMute: (svc, ws, c, muted) => svc.history.mute(ws, c, muted),
    chatSaveDraft: (svc, ws, c, root, draft) => svc.history.saveDraft(ws, c, root, draft),
    chatDraft: (svc, ws, c, root) => svc.history.storedDraft(ws, c, root), chatMarkUnread: (svc, ws, c, message) => svc.history.markUnread(ws, c, message)
  };
  constructor(svc) {
    // open: the room on screen; quiet holds back events pushes while chatOpen builds its answer, lo is what the renderer has.
    Object.assign(this, { svc, open: null, loads: new Map(), flushes: new Map(), threadMemory: null, closed: false });
  }
  get timing() { return this.svc.timing; }
  get cacheMax() { return this.timing.roomCacheMax || ROOM_CACHE_MAX; }
  store() { if (!this.svc.store) throw new ChatError('signed_out'); return this.svc.store; }
  wsRow(ws) { const row = this.store().getWs(ws); if (!row) throw new ChatError('not_found', { scope: 'workspace' }); return row; }
  room(ws, c) { this.wsRow(ws); const row = this.store().getRoom(ws, c); if (!row) throw new ChatError('not_found', { scope: 'conversation' }); return row; }
  requireOk(ws) {
    const row = this.wsRow(ws);
    if (row.state === 'quarantined') throw new ChatError('paused');
    if (row.state === 'upgrade') throw new ChatError('upgrade_required');
    return row;
  }
  isOk(ws) { const row = this.svc.store && this.svc.store.getWs(ws); return Boolean(row && row.state === 'ok' && this.svc.live()); }
  isOpen(ws, room) {
    const o = this.open, a = this.svc.active;
    return Boolean(o && o.epoch === this.svc.epoch && o.ws === ws && o.room === room && a && a.ws === ws && a.room === room);
  }
  forget(fn) {
    for (const key of [...this.flushes.keys()]) {
      if (!fn(key)) continue;
      const f = this.flushes.get(key);
      if (f.timer) this.svc.timers.clearTimeout(f.timer);
      this.flushes.delete(key);
    }
  }
  close() { this.closed = true; this.forget(() => true); this.open = null; this.threadMemory = null; }
  async fetchEvents(ws, c, query) { return wire.checkEvents(await this.svc.call(ws, 'GET', `/conversations/${c}/events?${query}`)); }
  applyPage(ws, c, page, { grant, rev, kind, bound, newest = false }) {
    const store = this.store();
    const out = store.tx(() => {
      if (this.svc.revision(ws) !== rev) return null;
      let r = store.getRoom(ws, c);
      if (!r || r.grantId !== grant) return null;
      const removed = [], fields = {};
      if (page.head > r.head) fields.head = page.head;
      if (page.floor > r.floor) fields.floor = page.floor;
      if (Object.keys(fields).length) store.setRoomFields(ws, c, fields);
      if (fields.floor !== undefined) removed.push(...store.applyFloor(ws, c, fields.floor));
      r = store.getRoom(ws, c);
      const events = page.events.filter((e) => e.seq >= r.floor);
      const first = events.length ? events[0].seq : null;
      const last = events.length ? events[events.length - 1].seq : null;
      const low = kind === 'after' ? bound + 1 : first ?? bound;
      const high = kind === 'after' ? last ?? bound : bound - 1;
      let joined;
      if (r.lo === null || r.hi === null) joined = newest;
      else joined = low <= r.hi + 1 && high >= r.lo - 1;
      if (!joined && newest && r.lo !== null) {
        store.dropRoomCache(ws, c); // the cache moved away from head meanwhile: the newest page replaces it
        joined = true;
      }
      // A removal's targets: redacted those cached with text; targets all, as the renderer or a thread may hold others.
      const redacted = [], targets = [];
      for (const e of events) {
        if (e.kind !== 'message.redacted' || !e.target) continue;
        if (!targets.includes(e.target)) targets.push(e.target);
        const target = store.eventById(ws, e.target);
        if (target && target.room === c && !target.redacted) redacted.push(e.target);
      }
      const touched = new Set();
      if (joined && events.length) {
        store.writeEvents(ws, c, events, { touched, asOf: page.head });
        store.run('UPDATE room SET lo = MIN(COALESCE(lo, ?), ?), hi = MAX(COALESCE(hi, ?), ?) WHERE ws = ? AND id = ?', first, first, last, last, ws, c);
        store.trimRoom(ws, c, this.cacheMax);
      } else if (targets.length) {
        store.addTombstones(ws, targets); // not kept, but a removal it carries still counts
        store.redact(ws, targets);
      }
      recount(store, ws, c);
      const shown = events.map((e) => {
        const row = joined ? store.eventAt(ws, c, e.seq) : null;
        return row && row.id === e.id ? wire.toRenderer(row) : detached(e, store.hasTombstone(ws, e.id));
      });
      return { events: shown, joined, removed: [...new Set([...removed, ...targets])], redacted, updated: [...touched] };
    });
    if (out) this.afterApply(ws, c, out);
    return out;
  }
  afterApply(ws, c, out) {
    const svc = this.svc;
    svc.roomsChanged(ws, [c]);
    if (out.redacted.length) svc.emitChat({ kind: 'redacted', ws, conversation: c, ids: out.redacted });
    if (out.updated && out.updated.length) svc.emitUpdated(ws, c, out.updated);
    if (out.removed.length) {
      svc.hook(() => this.onRemoved(ws, c, out.removed));
      svc.hook(() => svc.notifier.onRemoved(ws, c, out.removed));
      svc.hook(() => svc.files.onRemoved(ws, c, out.removed));
    }
  }
  push(ws, c, events, { replace = false } = {}) {
    if (!this.isOpen(ws, c) || this.open.quiet) return;
    const r = this.svc.store && this.svc.store.getRoom(ws, c);
    if (!r || (!events.length && !replace)) return;
    if (replace) this.open.detached = null;
    this.heldByRenderer(this.open, events);
    this.open.lo = r.lo;
    this.svc.emitChat({ kind: 'events', ws, conversation: c, events, lo: r.lo, hi: r.hi, head: r.head, floor: r.floor, replace });
  }
  catchUp(ws, c) {
    const key = keyOf(ws, c), running = this.loads.get(key);
    if (running && running.epoch === this.svc.epoch) { running.again = true; return running.promise; }
    const entry = { epoch: this.svc.epoch, again: false, promise: null };
    entry.promise = (async () => {
      try {
        do { entry.again = false; await this.catchUpOnce(ws, c); } while (entry.again);
      } finally { if (this.loads.get(key) === entry) this.loads.delete(key); }
    })();
    this.loads.set(key, entry);
    return entry.promise;
  }
  catchUpLater(ws, c) { this.catchUp(ws, c).catch((err) => { if (!this.svc.isStale(err) && !(err && err.code)) this.svc.hookFailed(err); }); }
  async catchUpOnce(ws, c) {
    const svc = this.svc, epoch = svc.epoch, t = this.timing;
    const rounds = Math.ceil(t.forwardGapMax / t.eventsPage) + 4;
    for (let i = 0; i < rounds; i++) {
      svc.guard(epoch);
      if (!this.isOk(ws)) return;
      const r = svc.store.getRoom(ws, c);
      if (!r || (r.hi !== null && r.hi >= r.head)) return;
      const rev = svc.revision(ws);
      // Uncached or far behind: the newest page, and the renderer starts over; a cache it can't join goes in its transaction.
      const newest = r.hi === null || r.head - r.hi > t.forwardGapMax;
      const bound = newest ? r.head + 1 : r.hi;
      const page = await this.fetchEvents(ws, c, newest ? `before=${bound}&limit=${t.eventsNewest}` : `after=${bound}&limit=${t.eventsPage}`);
      svc.guard(epoch);
      const out = this.applyPage(ws, c, page, { grant: r.grantId, rev, kind: newest ? 'before' : 'after', bound, newest });
      if (!out) continue;
      this.push(ws, c, out.events, { replace: newest });
      if (!page.events.length) return;
    }
  }
  async pageBack(ws, c, before, pages, done, extra) {
    const svc = this.svc, epoch = svc.epoch;
    let bound = before;
    for (let i = 0; i < pages; i++) {
      const r = svc.store.getRoom(ws, c);
      if (!r) return { low: bound, floor: false, dropped: true };
      if (bound <= r.floor || bound <= 1) return { low: bound, floor: true, dropped: false };
      const rev = svc.revision(ws);
      const page = await this.fetchEvents(ws, c, `before=${bound}&limit=${this.timing.eventsPage}`);
      svc.guard(epoch);
      const out = this.applyPage(ws, c, page, { grant: r.grantId, rev, kind: 'before', bound });
      if (!out) return { low: bound, floor: false, dropped: true };
      for (const e of out.events) {
        const row = e.seq < bound && svc.store.eventAt(ws, c, e.seq);
        if (e.seq < bound && !(row && row.id === e.id)) extra.set(e.seq, e);
      }
      const floor = Math.max(page.floor, r.floor);
      if (!out.events.length || out.events[0].seq <= floor) return { low: out.events.length ? out.events[0].seq : bound, floor: true, dropped: false };
      bound = out.events[0].seq;
      if (done(bound)) break;
    }
    return { low: bound, floor: false, dropped: false };
  }
  pending(ws, c) {
    const outbox = this.svc.outbox;
    if (outbox && typeof outbox.pendingFor === 'function') return outbox.pendingFor(ws, c);
    let blocked = false;
    return this.store().outboxForRoom(ws, c).map((row) => {
      const out = wire.toPending(row, { waiting: blocked });
      if (row.state === 'held' || row.state === 'failed') blocked = true;
      return out;
    });
  }
  draft(ws, c, root) {
    const d = this.store().getDraft(ws, c, root);
    if (!d) return null;
    const { attachments, expired } = this.svc.files.restore(ws, c, root, d.attachments);
    if (expired) {
      try { this.store().putDraft(ws, c, root, { text: d.text, mentions: d.mentions, attachments }); } catch (err) { this.svc.hookFailed(err); }
    }
    return { text: d.text, mentions: d.mentions, attachments, expired };
  }
  roomView(ws, c, { at = null, reached = true, ranOut = false, readAtOpen, extra = null }) {
    const store = this.store(), r = store.getRoom(ws, c);
    if (!r) throw new ChatError('not_found', { scope: 'conversation' });
    let events = [], target = at;
    if (at === null) { if (r.hi !== null) events = store.eventsBefore(ws, c, r.hi + 1, this.timing.eventsPage).map(wire.toRenderer); } else {
      const cached = r.lo !== null ? store.eventsFrom(ws, c, r.lo, this.cacheMax).map(wire.toRenderer) : [];
      const merged = new Map();
      if (extra) { this.scrub(ws, c, extra); for (const [seq, e] of extra) merged.set(seq, e); }
      for (const e of cached) merged.set(e.seq, e);
      const all = [...merged.values()].sort(bySeq);
      if (!reached) target = ranOut && all.length ? all[0].seq : r.hi;
      if (target !== null) {
        let index = all.findIndex((e) => e.seq >= target);
        if (index < 0) index = all.length;
        events = all.slice(Math.max(0, index - (this.timing.around || AROUND)));
      }
    }
    const lo = events.length ? events[0].seq : null;
    return {
      room: wire.toRoom(r), events, lo, hi: r.hi, hasOlder: lo !== null && lo > r.floor, complete: at === null ? true : reached, readAtOpen,
      at: target, pending: this.pending(ws, c), draft: this.draft(ws, c, null)
    };
  }
  async openRoom(ws, c, opts = {}) {
    const svc = this.svc;
    let r = this.room(ws, c);
    const epoch = svc.epoch;
    // Opening the room again ends a hold of its reads after Mark unread; a chatOpen of the room already open doesn't.
    if (r.readPaused && !this.isOpen(ws, c)) {
      this.store().setRoomFields(ws, c, { readPaused: 0 });
      svc.roomsChanged(ws, [c]);
      r = this.room(ws, c);
    }
    const readAtOpen = r.readLocal, open = { ws, room: c, epoch, quiet: false, lo: r.lo };
    this.open = open;
    svc.setActive({ ws, room: c });
    if (opts.at === undefined || opts.at === null) {
      const view = this.roomView(ws, c, { readAtOpen });
      open.lo = r.lo;
      if (this.isOk(ws)) this.catchUpLater(ws, c);
      return view;
    }
    const at = Math.min(opts.at, Math.max(r.head, 1));
    if (r.lo !== null && r.lo <= at && r.hi >= r.head) {
      const view = this.roomView(ws, c, { at, readAtOpen });
      this.catchUpLater(ws, c);
      return view;
    }
    const rev = svc.revision(ws), extra = new Map();
    let reached = false;
    let ranOut = false; // the backfill went through and stopped short of at
    open.quiet = true;
    try {
      if (this.isOk(ws)) {
        await this.catchUp(ws, c);
        const now = svc.store.getRoom(ws, c);
        if (now && now.lo !== null && now.lo > at) {
          const back = await this.pageBack(ws, c, now.lo, this.timing.backfillPages, (low) => low <= at, extra);
          reached = back.low <= at;
          ranOut = !reached && !back.dropped;
        }
      }
    } catch (err) {
      if (svc.isStale(err)) throw err; // offline or refused: the room opens with what the cache has
    } finally { open.quiet = false; }
    svc.guard(epoch);
    this.room(ws, c);
    // A reset meanwhile: the pages loaded before belong to the cache as it stood.
    if (svc.revision(ws) !== rev) { extra.clear(); reached = false; ranOut = false; }
    const now = svc.store.getRoom(ws, c);
    if (now && now.lo !== null && now.lo <= at && at <= now.hi) reached = true;
    const read = now && now.readMark > r.readMark ? now.readLocal : readAtOpen; // a Mark unread meanwhile moved the New line
    const view = this.roomView(ws, c, { at, reached, ranOut, readAtOpen: read, extra });
    open.lo = svc.store.getRoom(ws, c)?.lo ?? null;
    this.heldByRenderer(open, view.events);
    return view;
  }
  // The renderer shows these uncached events of the open room, so a removal learned later tells it by ID (onRemoved).
  heldByRenderer(open, events) {
    const store = this.svc.store;
    for (const e of events) {
      if (e.kind !== 'message.posted' || e.redacted) continue;
      const row = store.eventAt(open.ws, open.room, e.seq);
      if (row && row.id === e.id) continue;
      (open.detached ||= new Map()).set(e.id, e.seq);
    }
  }
  scrub(ws, c, map, ids = null) {
    const store = this.svc.store, r = store && store.getRoom(ws, c);
    const floor = r ? r.floor : Infinity;
    const gone = (id) => Boolean(ids && ids.has(id)) || store.hasTombstone(ws, id);
    const lost = [];
    for (const [seq, e] of [...map]) {
      const now = current(e, floor, gone);
      if (now === e) continue;
      if (now) { map.set(seq, now); lost.push(e.id); } else map.delete(seq);
    }
    return lost;
  }
  closeRoom() { this.open = null; this.svc.setActive(null); return true; }
  async older(ws, c, before) {
    const svc = this.svc, r = this.room(ws, c), store = this.store();
    if (r.lo !== null && before > r.lo && before <= r.hi + 1) {
      const events = store.eventsBefore(ws, c, before, this.timing.eventsNewest).map(wire.toRenderer), lo = events[0].seq;
      return { events, lo, hasOlder: lo > r.floor };
    }
    if (before <= r.floor) return { events: [], lo: before, hasOlder: false };
    this.requireOk(ws);
    const epoch = svc.epoch, rev = svc.revision(ws);
    // A page (or an error) after the grant or cache revision moved is dropped; an events push brings the room again.
    const dropped = { events: [], lo: before, hasOlder: true };
    let page;
    try {
      page = await this.fetchEvents(ws, c, `before=${before}&limit=${this.timing.eventsNewest}`);
    } catch (err) { svc.guard(epoch); if (svc.revision(ws) !== rev) return dropped; throw err; }
    svc.guard(epoch);
    const out = this.applyPage(ws, c, page, { grant: r.grantId, rev, kind: 'before', bound: before });
    if (!out) return dropped;
    const events = out.events.filter((e) => e.seq < before);
    if (this.isOpen(ws, c)) this.heldByRenderer(this.open, events);
    const floor = Math.max(page.floor, r.floor);
    const lo = events.length ? events[0].seq : before;
    return { events, lo, hasOlder: events.length > 0 && lo > floor };
  }
  async thread(ws, c, rootId) {
    const svc = this.svc, epoch = svc.epoch;
    this.room(ws, c);
    const store = this.store();
    const key = `${ws}\n${c}\n${rootId}`;
    const fresh = () => ({ key, epoch, rev: svc.revision(ws), low: null, extra: new Map(), floor: false, cacheLo: undefined });
    const m = this.threadMemory;
    if (!m || m.key !== key || m.epoch !== epoch || m.rev !== svc.revision(ws)) this.threadMemory = fresh();
    let memory = this.threadMemory;
    const settle = () => {
      this.scrub(ws, c, memory.extra);
      const r = store.getRoom(ws, c);
      if (r && memory.low !== null && memory.low < r.floor) memory.floor = true;
    };
    const findRoot = () => {
      const row = store.eventById(ws, rootId);
      if (row && row.room === c) return wire.toRenderer(row);
      for (const e of memory.extra.values()) if (e.id === rootId) return e;
      return null;
    };
    settle();
    let root = findRoot();
    try {
      if (this.isOk(ws)) {
        const r = store.getRoom(ws, c);
        if (r && (r.hi === null || r.hi < r.head)) await this.catchUp(ws, c);
        svc.guard(epoch);
        const now = store.getRoom(ws, c);
        // The earlier pages went on from the cache's lo as it was; a cache dropped, trimmed or reset since breaks the chain.
        if (memory.rev !== svc.revision(ws) || (memory.cacheLo !== undefined && (!now || now.lo !== memory.cacheLo))) memory = this.threadMemory = fresh();
        root = findRoot();
        if (!root && !memory.floor && now && now.lo !== null) {
          const from = memory.low !== null ? Math.min(memory.low, now.lo) : now.lo;
          const back = await this.pageBack(ws, c, from, this.timing.backfillPages, () => Boolean(findRoot()), memory.extra);
          svc.guard(epoch);
          memory.low = back.low;
          memory.floor = back.floor;
          if (memory.extra.size > THREAD_EXTRA_MAX) {
            for (const [seq, e] of memory.extra) if (e.id !== rootId && e.root !== rootId) memory.extra.delete(seq);
          }
        }
      }
    } catch (err) {
      if (svc.isStale(err)) throw err; // offline: the thread shows what the cache has, as incomplete
    }
    svc.guard(epoch);
    // The workspace or room went meanwhile (also when SQLite couldn't delete it yet): nothing of its cache answers.
    this.room(ws, c);
    if (memory.rev !== svc.revision(ws)) memory = this.threadMemory = fresh();
    settle();
    root = findRoot();
    memory.cacheLo = store.getRoom(ws, c)?.lo ?? null;
    const replies = new Map();
    for (const e of memory.extra.values()) if (e.root === rootId && e.kind === 'message.posted') replies.set(e.seq, e);
    for (const row of store.replies(ws, c, rootId)) if (row.kind === 'message.posted') replies.set(row.seq, wire.toRenderer(row));
    return {
      root, replies: [...replies.values()].sort(bySeq), pending: this.pending(ws, c).filter((p) => p.root === rootId), complete: Boolean(root),
      expired: !root && memory.floor, draft: this.draft(ws, c, rootId)
    };
  }
  async roomMembers(ws, c) {
    const r = this.room(ws, c);
    if (r.kind === 'dm') {
      let participants = [];
      try { participants = JSON.parse(r.participants || '[]'); } catch (_) { participants = []; }
      return { members: (Array.isArray(participants) ? participants : []).map((member) => ({ member, role: 'member' })) };
    }
    this.requireOk(ws);
    return wire.checkRoomMembers(await this.svc.call(ws, 'GET', `/channels/${c}/members`));
  }
  // A room held back after Mark unread takes no read reports; force (chatMarkRead) ends the hold.
  read(ws, c, seq, { force = false } = {}) {
    const svc = this.svc, store = this.store();
    this.room(ws, c);
    let paused = false;
    const moved = store.tx(() => {
      const r = store.getRoom(ws, c);
      if (r.readPaused && !force) return false;
      if (r.readPaused) { store.setRoomFields(ws, c, { readPaused: 0 }); paused = true; }
      const to = Math.min(seq, r.head);
      if (to <= r.readLocal) return false;
      store.setRoomFields(ws, c, { readLocal: to });
      recount(store, ws, c);
      return true;
    });
    if (paused && !moved) svc.roomsChanged(ws, [c]);
    if (!moved) return true;
    svc.roomsChanged(ws, [c]);
    svc.hook(() => svc.notifier.onRead(ws, c));
    this.scheduleFlush(ws, c);
    return true;
  }
  markRead(ws, c) { const r = this.room(ws, c); return this.read(ws, c, r.head, { force: true }); }
  // chatMarkUnread (rich 3.2): read flushes on their way are dropped (flush checks readMark).
  async markUnread(ws, c, message) {
    const svc = this.svc;
    this.room(ws, c);
    this.requireOk(ws);
    const epoch = svc.epoch;
    const answer = wire.checkUnread(await svc.call(ws, 'POST', `/conversations/${c}/unread`, { message }, { retry: true }));
    svc.guard(epoch);
    const store = this.store(), f = this.flushes.get(keyOf(ws, c));
    if (f && f.timer) { svc.timers.clearTimeout(f.timer); f.timer = null; }
    const changed = store.tx(() => {
      const r = store.getRoom(ws, c);
      if (!r) return false;
      if (answer.readMark < r.readMark) return false; // another device marked it unread later; the feed brings that
      store.setRoomFields(ws, c, { read: answer.read, readLocal: answer.read, readSent: answer.read, readMark: answer.readMark, readPaused: 1 });
      badgesAt(store, ws, c, answer.read);
      return true;
    });
    if (changed) svc.roomsChanged(ws, [c]);
    svc.sync(ws, 'write');
    return { read: answer.read };
  }
  flushState(ws, c) {
    const key = keyOf(ws, c);
    let f = this.flushes.get(key);
    if (!f || f.epoch !== this.svc.epoch) {
      if (f && f.timer) this.svc.timers.clearTimeout(f.timer);
      f = { epoch: this.svc.epoch, lastStart: -Infinity, timer: null, inFlight: false, again: false };
      this.flushes.set(key, f);
    }
    return f;
  }
  scheduleFlush(ws, c) {
    if (this.closed) return;
    const f = this.flushState(ws, c);
    if (f.inFlight) { f.again = true; return; }
    const wait = f.lastStart + this.timing.readFlush - this.svc.now();
    if (wait <= 0) { if (f.timer) this.svc.timers.clearTimeout(f.timer); f.timer = null; this.flush(ws, c, f); return; }
    if (f.timer) return;
    f.timer = this.svc.timers.setTimeout(() => { f.timer = null; if (this.flushes.get(keyOf(ws, c)) === f) this.flush(ws, c, f); }, wait);
  }
  async flush(ws, c, f) {
    const svc = this.svc;
    if (this.closed || f.epoch !== svc.epoch || !svc.store || !this.isOk(ws)) return;
    const r = svc.store.getRoom(ws, c);
    if (!r || r.readLocal <= r.readSent) return;
    Object.assign(f, { lastStart: svc.now(), inFlight: true, again: false });
    const epoch = svc.epoch, rev = svc.revision(ws);
    const mark = r.readMark ?? 0;
    let ok = false;
    try {
      // A server that knows a higher readMark changes nothing and answers its own read; the feed brings the mark.
      const answer = wire.checkRead(await svc.call(ws, 'POST', `/conversations/${c}/read`, { seq: r.readLocal, readMark: mark }));
      svc.guard(epoch);
      const store = svc.store;
      const changed = store.tx(() => {
        if (svc.revision(ws) !== rev) return false; // a reset (a restore forgets reads) since: the next pass brings them
        const now = store.getRoom(ws, c);
        if (!now) return false;
        // Marked unread since the request went: its answer mustn't move the read forward again.
        if ((now.readMark ?? 0) !== mark || now.readPaused) return false;
        const readLocal = Math.max(now.readLocal, answer.read);
        store.setRoomFields(ws, c, { read: Math.max(now.read, answer.read), readSent: Math.max(now.readSent, answer.read), readLocal });
        // Another device may have moved the server's position past what this one reported.
        if (readLocal > now.readLocal) badgesAt(store, ws, c, readLocal);
        else recount(store, ws, c);
        return true;
      });
      if (changed) { svc.roomsChanged(ws, [c]); svc.hook(() => svc.notifier.onRead(ws, c)); }
      ok = true;
    } catch (err) {
      if (!svc.isStale(err) && !(err && err.code)) svc.hookFailed(err); // the next run's end tries again
    } finally { f.inFlight = false; f.again = false; }
    // Reads that came meanwhile go in the next flush, readFlush after this one started.
    if (!ok || f.epoch !== svc.epoch || !svc.store || this.flushes.get(keyOf(ws, c)) !== f) return;
    const after = svc.store.getRoom(ws, c);
    if (after && after.readLocal > after.readSent) this.scheduleFlush(ws, c);
  }
  mute(ws, c, muted) {
    this.room(ws, c);
    const store = this.store();
    store.setRoomFields(ws, c, { muted: muted ? 1 : 0 });
    this.svc.roomsChanged(ws, [c]);
    return { room: wire.toRoom(store.getRoom(ws, c)) };
  }
  saveDraft(ws, c, root, draft) {
    this.room(ws, c);
    const store = this.store();
    const attachments = draft && Array.isArray(draft.attachments) ? draft.attachments : [];
    if (!draft || (draft.text === '' && !attachments.length)) store.deleteDraft(ws, c, root);
    else store.putDraft(ws, c, root, { text: draft.text, mentions: draft.mentions, attachments });
    return true;
  }
  storedDraft(ws, c, root) { this.room(ws, c); return this.draft(ws, c, root); }
  activeQuery(ws) {
    const o = this.open;
    if (!o || !this.isOpen(o.ws, o.room) || o.ws !== ws) return null;
    const r = this.svc.store && this.svc.store.getRoom(ws, o.room);
    if (!r) return null;
    return r.hi !== null ? { active: o.room, roomAfter: r.hi } : { active: o.room };
  }
  afterPage(ws, result) {
    const o = this.open;
    if (!o || o.ws !== ws || !this.isOpen(ws, o.room)) return;
    const c = o.room, store = this.svc.store, r = store && store.getRoom(ws, c);
    if (!r) return;
    if (this.cacheDropped(ws, c, r)) { this.showAgain(ws, c); return; }
    if (result.appended && result.appended.room === c) this.push(ws, c, result.appended.events);
    if (result.pass || result.changed.includes(c)) this.followUp(ws, c);
  }
  // A trim at ROOM_CACHE_MAX also raises lo but keeps what the renderer shows valid; a new grant or emptying doesn't.
  cacheDropped(ws, c, r) {
    const o = this.open;
    if (o.lo === null || o.lo === undefined) return false;
    if (r.lo === null) return true;
    if (r.lo <= o.lo) return false;
    const count = this.svc.store.get('SELECT COUNT(*) AS n FROM event WHERE ws = ? AND room = ?', ws, c).n;
    return count < this.cacheMax;
  }
  showAgain(ws, c) {
    const r = this.svc.store.getRoom(ws, c);
    if (!r) return;
    if (r.hi !== null) this.push(ws, c, this.svc.store.eventsBefore(ws, c, r.hi + 1, this.timing.eventsPage).map(wire.toRenderer), { replace: true });
    else this.push(ws, c, [], { replace: true });
    this.followUp(ws, c);
  }
  followUp(ws, c) {
    const r = this.svc.store && this.svc.store.getRoom(ws, c);
    if (!r || !this.isOk(ws)) return;
    if (r.hi === null || r.hi < r.head) this.catchUpLater(ws, c);
  }
  afterRun(ws) {
    const svc = this.svc;
    if (!svc.store || !this.isOk(ws)) return;
    const due = svc.store.all('SELECT id FROM room WHERE ws = ? AND readLocal > readSent', ws);
    for (const { id } of due) this.scheduleFlush(ws, id);
    const o = this.open;
    if (o && o.ws === ws && this.isOpen(ws, o.room)) this.followUp(ws, o.room);
  }
  onReset(ws) {
    const o = this.open;
    if (this.threadMemory && this.threadMemory.key.startsWith(`${ws}\n`)) this.threadMemory = null;
    if (!o || o.ws !== ws || !this.isOpen(ws, o.room)) return;
    o.detached = null;
    const r = this.svc.store && this.svc.store.getRoom(ws, o.room);
    if (!r) return;
    if (this.cacheDropped(ws, o.room, r)) this.showAgain(ws, o.room);
    else this.followUp(ws, o.room);
  }
  // A cache dropped for removedMore takes the thread's memory with it, as it can't say which events went.
  onRemoved(ws, room, ids) {
    const store = this.svc.store;
    if (!store) return;
    const removed = new Set(Array.isArray(ids) ? ids : []);
    const r = store.getRoom(ws, room), lost = new Set(), m = this.threadMemory;
    if (m && m.key.startsWith(`${ws}\n${room}\n`)) {
      if (m.cacheLo !== undefined && (!r || (r.lo === null && m.cacheLo !== null))) this.threadMemory = null;
      else for (const id of this.scrub(ws, room, m.extra, removed)) lost.add(id);
    }
    const o = this.open;
    if (o && o.ws === ws && o.room === room && o.detached) {
      for (const [id, seq] of [...o.detached]) {
        if (r && seq < r.floor) o.detached.delete(id);
        else if (removed.has(id) || store.hasTombstone(ws, id)) { o.detached.delete(id); if (r) lost.add(id); }
      }
    }
    if (lost.size && this.isOpen(ws, room)) this.svc.emitChat({ kind: 'redacted', ws, conversation: room, ids: [...lost] });
  }
  onEvicted(ws, room) {
    const key = keyOf(ws, room);
    this.forget((k) => k === key);
    if (this.threadMemory && this.threadMemory.key.startsWith(`${key}\n`)) this.threadMemory = null;
    const o = this.open;
    if (o && o.ws === ws && o.room === room) {
      this.open = null;
      const a = this.svc.active;
      if (a && a.ws === ws && a.room === room) this.svc.setActive(null);
    }
  }
  onWorkspaceGone(ws) {
    this.forget((k) => k.startsWith(`${ws}\n`));
    if (this.threadMemory && this.threadMemory.key.startsWith(`${ws}\n`)) this.threadMemory = null;
    if (this.open && this.open.ws === ws) this.open = null;
  }
}
module.exports = { History };
