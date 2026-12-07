'use strict';
// Contract 3.8, 3.14; rich 2.4, 2.7. A row's operation ID is on disk before its POST and attempts resend the same bytes: a lost answer never posts twice.
const wire = require('./wire');
const { recount } = require('./sync');
const { ROOM_CACHE_MAX } = require('./store');
const { ChatError, chatError } = wire;
const BLOCKING = new Set(['held', 'failed']); // these hold back the later rows of their room, which show as waiting
const REFUSED = new Map(Object.entries({ operation_conflict: 'conflict', archived: 'archived', quota: 'quota', not_found: 'no_access', forbidden: 'no_access',
  files_unavailable: 'files' }));
function refusal(err) {
  if (err.code === 'stale_grant') return { state: 'held', reason: 'stale_grant' };
  // A reply's root the server refused: the client replies only to top-level messages, so it was removed meanwhile.
  if (err.code === 'invalid') return { state: 'failed', reason: err.field === 'mentions' ? 'mentions' : err.field === 'root' ? 'root_removed' : 'invalid' };
  return { state: 'failed', reason: REFUSED.get(err.code) ?? 'invalid' };
}
// The same request may get past these later: the network, the server's own trouble, or an answer this app couldn't read.
const transient = (err) => err.code === 'network' || (err.code === 'server' && (err.status === 0 || err.status >= 500));
const backoff = (svc, attempts) => svc.timing.sendBackoff[Math.min(attempts - 1, svc.timing.sendBackoff.length - 1)];
const minOf = (a, b) => (a === null ? b : Math.min(a, b));
class Outbox {
  static METHODS = { chatSend: (svc, ws, c, input) => svc.outbox.send(ws, c, input), chatResend: (svc, local, opts) => svc.outbox.resend(local, opts),
    chatDiscard: (svc, local) => svc.outbox.discard(local), chatRedact: (svc, ws, c, message) => svc.outbox.redact(ws, c, message),
    chatReact: (svc, ws, c, message, emoji, on) => svc.outbox.react(ws, c, message, emoji, on),
    chatRemovePreview: (svc, ws, c, message, url) => svc.outbox.removePreview(ws, c, message, url) };
  constructor(svc) { Object.assign(this, { svc, queue: null, timer: null, timerAt: null, closed: false }); }
  current() { // a new epoch starts clean: old jobs drop their answers. netFailed: per row, when it last failed for the network
    const svc = this.svc;
    if (!this.queue || this.queue.epoch !== svc.epoch) {
      this.queue = { epoch: svc.epoch, busy: new Set(), netFailed: new Map(), pumping: false, again: false };
      try { if (svc.store) svc.store.run(`UPDATE outbox SET state = 'queued' WHERE state = 'sending'`); } catch (_) {} // the next session's store
    }
    return this.queue;
  }
  kick(ws) { // retries at once rows waiting after a network failure or 5xx (not a 429); an orphan left sending gets looked up
    const svc = this.svc;
    if (this.closed || !svc.store || !svc.live()) return;
    const q = this.current(), now = svc.now(), only = ws ? ' AND ws = ?' : '', args = ws ? [ws] : [];
    for (const row of svc.store.all(`SELECT local, ws, room FROM outbox WHERE state = 'sending'${only}`, ...args)) {
      if (q.busy.has(`${row.ws}\n${row.room}`)) continue;
      svc.store.updateOutbox(row.local, { state: 'queued', reason: 'lookup', nextAt: 0 });
      this.emitPending(row.ws, row.room);
    }
    svc.store.run(`UPDATE outbox SET nextAt = ? WHERE state = 'queued' AND attempts > 0 AND nextAt > ?${only}`, now, now, ...args);
    this.pump();
  }
  unsent() { return this.svc.store ? this.svc.store.countUnsent() : 0; }
  close() { this.closed = true; this.clearTimer(); }
  pendingFor(ws, room) {
    const store = this.svc.store;
    if (!store) return [];
    let blocked = false;
    return store.outboxForRoom(ws, room).map((row) => {
      const out = wire.toPending(row, { waiting: blocked });
      if (BLOCKING.has(row.state)) blocked = true;
      return out;
    });
  }
  emitPending(ws, room) {
    if (!this.svc.store || !this.svc.store.getRoom(ws, room)) return;
    this.svc.emitChat({ kind: 'pending', ws, conversation: room, pending: this.pendingFor(ws, room) });
    this.svc.stateChanged();
  }
  async send(ws, room, input) {
    const svc = this.svc, { store, epoch } = svc;
    let row = this.writable(ws, room);
    if (!row.ws.generation || !row.ws.me) {
      await svc.details(ws);
      svc.guard(epoch);
      row = this.writable(ws, room);
    }
    if (row.room.archived || row.room.closedReason) throw new ChatError('archived'); // the composer shows a bar instead
    const ids = input.attachments || [], attachments = svc.files.forSend(ws, room, input.root, ids), local = wire.localId();
    store.tx(() => store.insertOutbox({ local, ws, room, actor: row.ws.me, grantId: row.room.grantId, generation: row.ws.generation, text: input.text,
      mentions: input.mentions, root: input.root, attachments, state: 'queued', operationId: null, createdAt: svc.now() }));
    svc.files.consume(ws, room, input.root, ids);
    const pending = this.pendingFor(ws, room).find((p) => p.local === local);
    this.emitPending(ws, room);
    this.pump();
    return { local, pending };
  }
  writable(ws, room) {
    const store = this.svc.store, wsRow = store.getWs(ws);
    if (!wsRow) throw new ChatError('not_found', { scope: 'workspace' });
    if (wsRow.state === 'quarantined') throw new ChatError('paused');
    if (wsRow.state === 'upgrade') throw new ChatError('upgrade_required');
    const roomRow = store.getRoom(ws, room);
    if (!roomRow) throw new ChatError('not_found', { scope: 'conversation' });
    return { ws: wsRow, room: roomRow };
  }
  async resend(local, { mode }) {
    const svc = this.svc, { store, epoch } = svc;
    let row = store.getOutbox(local);
    if (!row) throw new ChatError('not_found');
    const fits = (mode === 'send' && row.state === 'held' && (row.reason === 'stale_grant' || row.reason === 'unknown')) ||
      (mode === 'retry' && row.state === 'failed' && row.reason === 'quota') || (mode === 'withoutMentions' && row.state === 'failed' && row.reason === 'mentions');
    if (!fits) throw new ChatError('invalid', { field: 'mode' });
    let { room } = this.writable(row.ws, row.room);
    if (mode === 'send' && row.reason === 'stale_grant' && room.grantId === row.grantId) {
      const confirmed = row; // the grant this device last saw is the one the server refused: the feed knows the new one
      await svc.sync(row.ws, 'resend');
      svc.guard(epoch);
      row = store.getOutbox(local);
      if (!row) throw new ChatError('not_found');
      // Another Send or a restore changed the row meanwhile: what the person confirmed is no longer the row.
      if (row.state !== confirmed.state || row.reason !== confirmed.reason || row.operationId !== confirmed.operationId) {
        return { pending: this.pendingFor(row.ws, row.room).find((p) => p.local === local) };
      }
      ({ room } = this.writable(row.ws, row.room));
    }
    const fields = { state: 'queued', reason: null, attempts: 0, nextAt: 0 };
    // stale_grant keeps its ID: the server checks for a duplicate before the grant, so a committed message gets its answer.
    if (mode === 'send' && row.reason === 'stale_grant') fields.grantId = room.grantId;
    else if (mode === 'send') Object.assign(fields, { operationId: null, grantId: room.grantId, generation: store.getWs(row.ws).generation });
    else if (mode === 'withoutMentions') Object.assign(fields, { operationId: null, mentions: [] });
    store.updateOutbox(local, fields);
    this.forget(local);
    const pending = this.pendingFor(row.ws, row.room).find((p) => p.local === local);
    this.emitPending(row.ws, row.room);
    this.pump();
    return { pending };
  }
  discard(local) { // a POST already on its way may still land; the feed then shows the message
    const store = this.svc.store, row = store.getOutbox(local);
    if (!row) return true;
    store.deleteOutbox(local);
    this.forget(local);
    this.emitPending(row.ws, row.room);
    this.pump();
    return true;
  }
  async redact(ws, room, message) { // a tombstone keeps a slow history page from bringing the text back; these idempotent POSTs retry after a 429
    const svc = this.svc, epoch = svc.epoch;
    this.writable(ws, room);
    const answer = wire.checkRedact(await svc.call(ws, 'POST', `/conversations/${room}/messages/${message}/redact`, undefined, { retry: true }));
    svc.guard(epoch);
    const store = svc.store;
    if (!store.getRoom(ws, room)) return true;
    const changed = store.tx(() => {
      store.addTombstones(ws, [answer.messageId]);
      store.redact(ws, [answer.messageId]);
      return recount(store, ws, room);
    });
    svc.emitChat({ kind: 'redacted', ws, conversation: room, ids: [answer.messageId] });
    if (changed) svc.roomsChanged(ws, [room]);
    for (const part of ['history', 'notifier', 'files']) svc.hook(() => svc[part].onRemoved(ws, room, [answer.messageId]));
    svc.sync(ws, 'write');
    return true;
  }
  async react(ws, room, message, emoji, on) {
    const svc = this.svc, epoch = svc.epoch, { ws: wsRow } = this.writable(ws, room);
    const answer = wire.checkReact(await svc.call(ws, 'POST', `/conversations/${room}/messages/${message}/react`, { emoji, on }, { retry: true }));
    svc.guard(epoch);
    const store = svc.store, me = (store.getWs(ws) || wsRow).me;
    if (me && store.getRoom(ws, room) && store.react(ws, room, answer.messageId, answer.emoji, me, answer.on)) svc.emitUpdated(ws, room, [answer.messageId]);
    if (answer.changed) svc.sync(ws, 'write');
    return true;
  }
  async removePreview(ws, room, message, url) {
    const svc = this.svc, epoch = svc.epoch;
    this.writable(ws, room);
    const answer = wire.checkPreviewsAnswer(await svc.call(ws, 'POST', `/conversations/${room}/messages/${message}/previews`, { remove: url }, { retry: true }));
    svc.guard(epoch);
    const store = svc.store;
    if (store.getRoom(ws, room) && store.setPreviews(ws, room, message, answer.previews)) svc.emitUpdated(ws, room, [message]);
    svc.sync(ws, 'write');
    return true;
  }
  ready(ws) {
    const r = this.svc.runners.get(ws);
    if (!r) return false;
    if (r.ok) return true;
    const row = this.svc.store.getWs(ws);
    return Boolean(r.running && row && row.syncedAt !== null && row.syncedAt >= r.lastStart);
  }
  netHold(q, row) { // test knob retryDelay: after a network failure a row waits until the workspace answered again, then retryDelay more
    const delay = this.svc.timing.retryDelay, failed = q.netFailed.get(row.local);
    if (!delay || !failed) return 0;
    if (failed.back === null) {
      const ok = this.svc.lastOk.get(row.ws);
      if (!(ok > failed.at)) return null;
      failed.back = this.svc.now();
    }
    return failed.back + delay;
  }
  pump() {
    const svc = this.svc;
    if (this.closed || !svc.store || !svc.live()) return;
    const q = this.current();
    if (q.pumping) { q.again = true; return; }
    q.pumping = true;
    try {
      do {
        q.again = false;
        const now = svc.now();
        let wake = null;
        for (const row of svc.store.nextDue(now, 200)) {
          if (q.busy.size >= svc.timing.sendsInFlight) break;
          const key = `${row.ws}\n${row.room}`;
          if (q.busy.has(key) || !this.ready(row.ws)) continue;
          const hold = this.netHold(q, row);
          if (hold === null) continue;
          if (hold > now) { wake = minOf(wake, hold); continue; }
          q.busy.add(key);
          this.job(q, row).finally(() => {
            q.busy.delete(key);
            if (this.queue === q) this.pump();
          });
        }
        const next = svc.store.get(`SELECT MIN(nextAt) AS at FROM outbox o JOIN ws w ON w.id = o.ws WHERE w.state = 'ok' AND o.state = 'queued' AND o.nextAt > ?`, now);
        if (next && next.at !== null) wake = minOf(wake, next.at);
        this.armTimer(wake);
      } while (q.again);
    } finally { q.pumping = false; }
  }
  armTimer(at) {
    if (at === null || (this.timer && this.timerAt <= at)) return;
    this.clearTimer();
    this.timerAt = at;
    this.timer = this.svc.timers.setTimeout(() => {
      this.timer = this.timerAt = null;
      this.pump();
    }, Math.max(0, at - this.svc.now()));
  }
  clearTimer() {
    if (this.timer) this.svc.timers.clearTimeout(this.timer);
    this.timer = this.timerAt = null;
  }
  forget(local) { if (this.queue) this.queue.netFailed.delete(local); }
  async job(q, row) {
    try {
      if (row.reason === 'lookup' && row.operationId) await this.lookup(q, row);
      else await this.attempt(q, row);
    } catch (err) { if (!this.svc.isStale(err)) this.svc.hookFailed(err); }
  }
  still(q, row, operationId, states) {
    const store = this.svc.store;
    if (this.queue !== q || q.epoch !== this.svc.epoch || !store) return null;
    const now = store.getOutbox(row.local);
    return !now || now.operationId !== operationId || !states.includes(now.state) ? null : now;
  }
  async operationId(ws, { fresh = false } = {}) {
    const svc = this.svc, epoch = svc.epoch;
    if (fresh || svc.clock() === null) {
      await svc.details(ws);
      svc.guard(epoch);
    }
    return wire.uuidv7(Math.max(0, Math.round((svc.clock() ?? 0) + svc.now())));
  }
  async attempt(q, row) { // the row's stored bytes; only a refusal of the ID as ahead of the server's clock makes a new one, once
    const svc = this.svc;
    let operationId = row.operationId;
    if (!operationId) {
      try { operationId = await this.operationId(row.ws); } catch (err) {
        if (svc.isStale(err)) throw err;
        return this.failed(q, row, null, chatError(err), { states: ['queued'] });
      }
      if (!this.still(q, row, null, ['queued'])) return;
    }
    let clockRetried = false;
    for (;;) {
      svc.store.updateOutbox(row.local, { operationId, state: 'sending', reason: null });
      this.emitPending(row.ws, row.room);
      const current = svc.store.getOutbox(row.local);
      const body = { operationId, grant: current.grantId, generation: current.generation, text: current.text };
      Object.assign(body, { mentions: JSON.parse(current.mentions), root: current.root ?? null });
      const files = wire.jsonList(current.attachments).map((f) => f.id);
      if (files.length) body.attachments = files; // only when there are any, so a message without files is what a server from before takes
      let answer;
      try { answer = wire.checkPost(await svc.call(row.ws, 'POST', `/conversations/${row.room}/messages`, body)); } catch (raw) {
        if (svc.isStale(raw)) throw raw;
        const err = chatError(raw);
        if (err.code === 'invalid' && err.field === 'operationId' && !clockRetried) {
          clockRetried = true; // the server's clock is behind the ID: a 400 means it never committed, so a new ID on a fresh clock, once
          if (!this.still(q, row, operationId, ['sending'])) return;
          let fresh;
          try { fresh = await this.operationId(row.ws, { fresh: true }); } catch (e) {
            if (svc.isStale(e)) throw e;
            return this.failed(q, row, operationId, chatError(e));
          }
          if (!this.still(q, row, operationId, ['sending'])) return;
          operationId = fresh;
          continue;
        }
        return this.failed(q, row, operationId, err);
      }
      return this.acked(q, row, operationId, answer, { visible: true, states: ['sending'] });
    }
  }
  // 200: the row arrived, 404: nobody can tell. The answer counts only under the revision it began in: after a restore it could delete the only copy.
  async lookup(q, row) {
    const svc = this.svc, operationId = row.operationId, rev = svc.revision(row.ws);
    const moved = () => svc.revision(row.ws) !== rev;
    let answer;
    try { answer = wire.checkOperation(await svc.call(row.ws, 'GET', `/conversations/${row.room}/operations/${operationId}`)); } catch (raw) {
      if (svc.isStale(raw)) throw raw;
      if (moved()) return;
      const err = chatError(raw);
      if (!this.still(q, row, operationId, ['queued'])) return;
      if (err.code === 'not_found' && !err.scope) return this.settle(q, row, { state: 'held', reason: 'unknown' });
      return this.failed(q, row, operationId, err, { states: ['queued'], keep: { reason: 'lookup' } });
    }
    if (moved() || !this.still(q, row, operationId, ['queued', 'sending'])) return;
    return this.acked(q, row, operationId, answer, { visible: answer.visible, states: ['queued', 'sending'] });
  }
  async failed(q, row, operationId, err, { states = ['sending'], keep = {} } = {}) {
    const svc = this.svc, now = svc.now(), current = this.still(q, row, operationId, states);
    if (!current) return;
    if (transient(err)) {
      const attempts = current.attempts + 1;
      this.settle(q, row, { state: 'queued', attempts, nextAt: now + backoff(svc, attempts), ...keep });
      if (err.code === 'network') q.netFailed.set(row.local, { at: now, back: null });
      return;
    }
    // attempts 0 marks the wait as the server's own, which kick() doesn't cut short.
    if (err.code === 'rate_limited') return this.settle(q, row, { state: 'queued', attempts: 0, nextAt: now + (err.retryAfter || 1) * 1000, ...keep });
    // The workspace waits for a newer Rukoo (call() parked it), or the session ended: the row waits as it is.
    if (err.code === 'upgrade_required' || err.code === 'signed_out' || err.code === 'paused') return this.settle(q, row, { state: 'queued', ...keep });
    if (err.code === 'not_found' && err.scope === 'workspace') return; // call() removed the workspace with its rows
    if (err.code === 'submission_expired') return this.settle(q, row, { state: 'queued', reason: 'lookup', nextAt: 0 }); // too old: did it arrive?
    if (err.code === 'stale_generation') { // the workspace was restored: GET / runs the restore path, whose markLookup takes this row too
      try { await svc.details(row.ws); } catch (e) { if (svc.isStale(e)) throw e; }
      if (!this.still(q, row, operationId, ['sending', 'queued'])) return;
      return this.settle(q, row, { state: 'queued', reason: 'lookup', nextAt: 0 });
    }
    return this.settle(q, row, refusal(err));
  }
  settle(q, row, fields) {
    const store = this.svc.store;
    if (this.queue !== q || !store || !store.getOutbox(row.local)) return;
    this.forget(row.local);
    store.updateOutbox(row.local, fields);
    this.emitPending(row.ws, row.room);
  }
  acked(q, row, operationId, answer, { visible, states }) { // committed; when its transaction fails (a disk error), the row waits for a lookup
    const svc = this.svc, store = svc.store;
    if (this.queue !== q || !store) return;
    const { ws, room } = row;
    let done;
    try { done = this.ackTx(row, operationId, answer, { visible, states }); } catch (err) {
      const current = this.still(q, row, operationId, states);
      const attempts = current && current.attempts + 1;
      // When the disk refuses this too, the row stays sending, and the next kick() takes it up as an orphan.
      if (current) try { this.settle(q, row, { state: 'queued', reason: 'lookup', attempts, nextAt: svc.now() + backoff(svc, attempts) }); } catch (_) {}
      throw err;
    }
    this.forget(row.local);
    if (!done) return;
    svc.emitChat({ kind: 'sent', ws, conversation: room, local: row.local, messageId: answer.messageId, seq: answer.seq });
    this.emitPending(ws, room);
    svc.roomsChanged(ws, [room]);
    svc.sync(ws, 'sent');
  }
  ackTx(row, operationId, answer, { visible, states }) {
    const svc = this.svc, store = svc.store, { ws, room } = row;
    return store.tx(() => {
      const current = store.getOutbox(row.local);
      if (!current || current.operationId !== operationId || !states.includes(current.state)) return null;
      store.deleteOutbox(row.local);
      const r = store.getRoom(ws, room);
      if (!r) return { current };
      const seq = answer.seq, at = Math.round(svc.now() + (svc.clock() ?? 0));
      if (r.hi !== null && seq === r.hi + 1) store.appendEvents(ws, room, [{ seq, id: answer.messageId, kind: 'message.posted', actor: current.actor, at,
        root: current.root ?? null, text: current.text, mentions: JSON.parse(current.mentions), attachments: wire.jsonList(current.attachments),
        previews: [], reactions: [], redacted: !visible }], { max: svc.timing.roomCacheMax || ROOM_CACHE_MAX });
      const fresh = store.getRoom(ws, room), fields = { head: Math.max(fresh.head, seq), read: Math.max(fresh.read, seq) };
      Object.assign(fields, { readLocal: Math.max(fresh.readLocal, seq), readSent: Math.max(fresh.readSent, seq) });
      if (seq > fresh.head) fields.lastAt = Math.max(fresh.lastAt ?? 0, at);
      store.setRoomFields(ws, room, fields);
      this.badges(ws, room);
      return { current };
    });
  }
  badges(ws, room) {
    const store = this.svc.store, r = store.getRoom(ws, room);
    if (r.read >= r.head) {
      if (r.unread || r.mentions) store.setRoomFields(ws, room, { unread: 0, mentions: 0 });
      return;
    }
    const me = store.getWs(ws)?.me, covers = r.lo !== null && r.hi !== null && r.hi >= r.head && r.lo <= r.read + 1;
    if (covers && me) store.setRoomFields(ws, room, store.countBadges(ws, room, r.read, me));
  }
}
module.exports = { Outbox };
