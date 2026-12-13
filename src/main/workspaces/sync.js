'use strict';
// The feed engine (team chat contract 3.6): a run pages GET /changes for one workspace and applies each checked page with
// its cursor in one transaction, only while the ws row and the cache revision are where its request began.
const wire = require('./wire');
const { ChatError } = wire;
const DAY = 24 * 60 * 60 * 1000;
const POSITION = ['cursor', 'passing', 'generation', 'keyId'];
const STALE = { members: 'membersStale', channels: 'channelsStale', blocks: 'blocksStale' };
function position(row) { return Object.fromEntries(POSITION.map((key) => [key, row[key] ?? null])); }

function atPosition(svc, ws, expect, rev = null) {
  if (rev !== null && svc.revision(ws) !== rev) return false;
  if (!expect) return true;
  const row = svc.store.getWs(ws);
  return Boolean(row) && POSITION.every((key) => (row[key] ?? null) === expect[key]);
}

function emptyResult() {
  return { changed: [], evicted: [], appended: null, removed: {}, pass: false, partial: false, droppedSends: {}, redacted: {}, updated: {} };
}

function addUnique(map, room, ids) {
  const list = map[room] || (map[room] = []);
  for (const id of ids) if (!list.includes(id)) list.push(id);
}
function addRemoved(result, room, ids) { if (ids.length) addUnique(result.removed, room, ids); }
function addRedacted(result, map) { for (const [room, ids] of Object.entries(map)) addUnique(result.redacted, room, ids); }
function changedRoom(result, room) { if (!result.changed.includes(room)) result.changed.push(room); }

// removedMore drops the room's cache and moves the revision: a fetch on its way may carry text the feed couldn't list.
function applyRemovals(svc, ws, room, result, alsoGone = []) {
  const store = svc.store;
  const id = room.conversation;
  const gone = [...alsoGone];
  if (room.removed.length) {
    store.addTombstones(ws, room.removed);
    addRedacted(result, store.redact(ws, room.removed));
    gone.push(...room.removed);
  }
  if (room.removedMore && store.getRoom(ws, id)) {
    const cached = store.all(`SELECT id FROM event WHERE ws = ? AND room = ? AND kind = 'message.posted'`, ws, id).map((r) => r.id);
    gone.push(...cached, ...store.noticesForRoom(ws, id).map((n) => n.message));
    store.dropRoomCache(ws, id);
    svc.bumpRevision(ws);
  }
  addRemoved(result, id, gone);
}

// The badges of a room read further here than the server knows (contract 3.9).
function recount(store, ws, room) {
  const r = store.getRoom(ws, room);
  if (!r || r.readLocal <= r.read) return false;
  if (r.readLocal >= r.head) {
    if (r.unread === 0 && r.mentions === 0) return false;
    store.setRoomFields(ws, room, { unread: 0, mentions: 0 });
    return true;
  }
  const covers = r.lo !== null && r.hi !== null && r.hi >= r.head && r.lo <= r.readLocal + 1;
  const me = store.getWs(ws)?.me;
  if (!covers || !me) return false;
  const badges = store.countBadges(ws, room, r.readLocal, me);
  if (badges.unread === r.unread && badges.mentions === r.mentions) return false;
  store.setRoomFields(ws, room, badges);
  return true;
}

function applyRoom(svc, ws, room, result) {
  const { dropped, grantChanged } = svc.store.upsertRoom(ws, room);
  if (grantChanged) svc.bumpRevision(ws);
  applyRemovals(svc, ws, room, result, dropped);
  recount(svc.store, ws, room.conversation);
  changedRoom(result, room.conversation);
}

function markStale(store, ws, directory) {
  const flags = {};
  for (const [key, flag] of Object.entries(STALE)) if (directory[key]) flags[flag] = 1;
  if (Object.keys(flags).length) store.updateWs(ws, flags);
}

function appendInline(store, ws, active, events, result) {
  if (!active || !events.length) return;
  const room = store.getRoom(ws, active);
  if (!room) return;
  const first = events[0].seq;
  const last = events[events.length - 1].seq;
  if (!(room.hi !== null ? first === room.hi + 1 : last === room.head)) return;
  const touched = new Set();
  const stored = store.appendEvents(ws, active, events, { touched, asOf: last });
  if (touched.size) result.updated[active] = [...touched];
  const targets = events.filter((e) => e.kind === 'message.redacted' && e.target).map((e) => e.target);
  if (targets.length) { addRedacted(result, { [active]: targets }); addRemoved(result, active, targets); }
  recount(store, ws, active);
  result.appended = { room: active, events: stored.map(wire.toRenderer) };
  changedRoom(result, active);
}

function pageTx(svc, ws, expect, rev, fill) {
  const store = svc.store;
  return store.tx(() => { if (!atPosition(svc, ws, expect, rev)) return null; const result = emptyResult(); fill(store, result); return result; });
}

function applyPage(svc, ws, page, { active = null, expect = null, rev = null } = {}) {
  return pageTx(svc, ws, expect, rev, (store, result) => {
    const listed = new Set();
    for (const room of page.changes) { applyRoom(svc, ws, room, result); listed.add(room.conversation); }
    for (const id of page.evictions) {
      if (listed.has(id) || !store.getRoom(ws, id)) continue;
      result.droppedSends[id] = store.deleteRoom(ws, id);
      result.evicted.push(id);
    }
    appendInline(store, ws, active, page.inlineEvents, result);
    markStale(store, ws, page.directory);
    store.updateWs(ws, { cursor: page.next });
  });
}

function dropEvictedFromPass(store, ws, page) {
  const listed = new Set(page.changes.map((room) => room.conversation));
  const evicted = page.evictions.filter((id) => !listed.has(id));
  if (evicted.length) store.deletePassRooms(ws, evicted);
}

function applyPassPage(svc, ws, page, { expect = null, rev = null } = {}) {
  return pageTx(svc, ws, expect, rev, (store, result) => {
    result.partial = true;
    dropEvictedFromPass(store, ws, page);
    for (const room of page.changes) {
      store.putPassRoom(ws, room);
      if (store.getRoom(ws, room.conversation)) applyRemovals(svc, ws, room, result, store.applyFloor(ws, room.conversation, room.floor));
      else if (room.removed.length) store.addTombstones(ws, room.removed);
    }
    markStale(store, ws, page.directory);
    store.updateWs(ws, { cursor: page.next });
  });
}

// The first pass of a workspace alerts nothing: every room counts as notified up to its head.
function installPass(svc, ws, page, { expect = null, rev = null } = {}) {
  return pageTx(svc, ws, expect, rev, (store, result) => {
    result.pass = true;
    dropEvictedFromPass(store, ws, page);
    for (const room of page.changes) store.putPassRoom(ws, room);
    const rooms = store.listPassRooms(ws);
    const keep = new Set(rooms.map((r) => r.conversation));
    for (const r of store.listRooms(ws)) {
      if (keep.has(r.id)) continue;
      result.droppedSends[r.id] = store.deleteRoom(ws, r.id);
      result.evicted.push(r.id);
    }
    for (const room of rooms) applyRoom(svc, ws, room, result);
    if (store.getWs(ws).fresh) store.run('UPDATE room SET notified = MAX(notified, head) WHERE ws = ?', ws);
    markStale(store, ws, page.directory);
    store.updateWs(ws, { cursor: page.next, passing: 0, fresh: 0 });
    store.clearPass(ws);
    store.pruneTombstones(ws, svc.now() - svc.timing.tombstoneDays * DAY);
  });
}

function wholeTx(svc, ws, fn) {
  const store = svc.store;
  store.tx(() => { fn(store); });
  svc.roomsChanged(ws, store.listRooms(ws).map((r) => r.id));
}

// A pass from the start lists no removals, so cached bodies and notice rows go before it.
function dropEvents(svc, ws) {
  svc.bumpRevision(ws);
  svc.store.run('DELETE FROM notice WHERE ws = ?', ws);
  svc.store.deleteWsEvents(ws);
}

function reset(svc, ws) {
  wholeTx(svc, ws, (store) => { dropEvents(svc, ws); store.clearPass(ws); store.updateWs(ws, { cursor: null, passing: 1 }); });
}

function quarantine(svc, ws) {
  wholeTx(svc, ws, (store) => {
    svc.bumpRevision(ws);
    store.updateWs(ws, { state: 'quarantined' });
    store.deleteWsEvents(ws);
    store.run('UPDATE room SET unread = 0, mentions = 0 WHERE ws = ?', ws);
  });
  svc.updateSockets();
  svc.stateChanged();
}

function startOver(svc, ws) {
  wholeTx(svc, ws, (store) => {
    dropEvents(svc, ws);
    store.updateWs(ws, { state: 'ok', cursor: null, passing: 1 });
    store.clearPass(ws);
    store.markLookup(ws, null);
  });
}

// A restore also forgets read and alert positions: the restored feed may stand below them.
function restore(svc, ws, answer, { t0, t1 }) {
  const store = svc.store;
  const { workspace, me } = answer;
  return store.tx(() => {
    const row = store.getWs(ws);
    if (!row) return { restored: false, keyChanged: false };
    const restored = Boolean(row.generation) && row.generation !== workspace.generation;
    const keyChanged = !restored && Boolean(row.keyId) && row.keyId !== workspace.keyId;
    if (restored || keyChanged) { dropEvents(svc, ws); store.clearPass(ws); }
    if (restored) {
      store.run('UPDATE room SET read = 0, readLocal = 0, readSent = 0, notified = 0 WHERE ws = ?', ws);
      store.updateWs(ws, { cursor: null, passing: 1, generation: workspace.generation });
      store.markLookup(ws, row.generation);
    } else if (keyChanged) store.updateWs(ws, { cursor: null, passing: 1 });
    const { name, generation, keyId, limits, retention } = workspace;
    store.updateWs(ws, { name, role: me.role, me: me.id, myName: me.name, generation, keyId, limits, retention });
    store.roleChanged(ws, row.role, me.role);
    store.setMeta('clockOffset', String(Math.round(workspace.time - (t0 + t1) / 2)));
    store.setMeta('clockAt', String(t1));
    return { restored, keyChanged };
  });
}

async function hook(svc, fn) {
  try {
    const value = fn();
    if (value && typeof value.then === 'function') await value;
  } catch (err) { if (svc.isStale(err)) throw err; svc.hookFailed(err); }
}

async function afterPage(svc, ws, result) {
  if (result.changed.length || result.evicted.length) svc.roomsChanged(ws, result.changed, result.evicted);
  for (const room of result.evicted) svc.emitChat({ kind: 'evicted', ws, conversation: room, droppedSends: result.droppedSends[room] || 0 });
  for (const [room, ids] of Object.entries(result.redacted)) if (ids.length) svc.emitChat({ kind: 'redacted', ws, conversation: room, ids });
  for (const [room, ids] of Object.entries(result.updated || {})) svc.emitUpdated(ws, room, ids);
  if (!result.partial) await hook(svc, () => svc.history.afterPage(ws, result));
  // Every changed room goes to history, also without removed IDs: a raised floor may pass events held outside the cache.
  for (const room of new Set([...result.changed, ...Object.keys(result.removed)])) {
    const ids = result.removed[room] || [];
    await hook(svc, () => svc.history.onRemoved(ws, room, ids));
    if (!ids.length) continue;
    await hook(svc, () => svc.notifier.onRemoved(ws, room, ids));
    await hook(svc, () => svc.files.onRemoved(ws, room, ids));
  }
  for (const room of result.evicted) {
    await hook(svc, () => svc.notifier.onEvicted(ws, room));
    await hook(svc, () => svc.history.onEvicted(ws, room));
    await hook(svc, () => svc.files.onEvicted(ws, room));
  }
}

async function directory(svc, ws, guard = null) {
  const store = svc.store;
  const epoch = svc.epoch;
  if (!guard) guard = () => svc.guard(epoch);
  let changed = false;
  const load = async (flag, fetch) => {
    const row = store.getWs(ws);
    if (!row || !row[flag]) return;
    try { await fetch(row); changed = true; } catch (err) {
      if (svc.isStale(err) || (err && err.code === 'not_found' && err.scope === 'workspace' && !err.superseded)) throw err;
    }
  };
  let meChanged = false;
  let membersReplaced = false;
  await load('membersStale', async () => {
    const res = wire.checkMembers(await svc.call(ws, 'GET', '/members'));
    guard();
    store.tx(() => {
      const row = store.getWs(ws);
      if (!row) return;
      store.replaceMembers(ws, res.members, res.more);
      membersReplaced = !res.more;
      const mine = row.me && res.members.find((m) => m.id === row.me);
      if (mine && (mine.role !== row.role || mine.name !== row.myName)) {
        store.updateWs(ws, { role: mine.role, myName: mine.name });
        store.roleChanged(ws, row.role, mine.role);
        meChanged = true;
      }
    });
  });
  await load('channelsStale', async (row) => {
    if (row.role === 'guest') return void store.replaceChannels(ws, []);
    const rev = svc.revision(ws);
    const res = wire.checkChannels(await svc.call(ws, 'GET', '/channels'));
    guard();
    const now = store.getWs(ws);
    if (!now || now.role === 'guest' || svc.revision(ws) !== rev) return;
    store.replaceChannels(ws, res.channels);
  });
  await load('blocksStale', async () => {
    let res;
    try { res = wire.checkBlocks(await svc.call(ws, 'GET', '/blocks')); } catch (err) {
      if (!(err && err.code === 'not_found' && !err.scope)) throw err;
      res = { blocks: [] };
    }
    guard();
    if (store.getWs(ws)) store.replaceBlocks(ws, res.blocks);
  });
  if (changed && store.getWs(ws)) svc.emitChat({ kind: 'directory', ws, ...(membersReplaced ? { members: true } : {}) });
  if (meChanged) svc.stateChanged();
  return changed;
}

async function runSync(svc, ws) {
  const store = svc.store;
  const epoch = svc.epoch;
  const runner = svc.runner(ws);
  const stops = runner.stops;
  const guard = () => svc.guard(epoch, { runner, stops });
  let row = store.getWs(ws);
  if (!row || row.state !== 'ok' || !svc.live()) return { skipped: true };
  const changed = new Set();
  let installed = false;
  let resets = 0;
  let pages = 0;
  let asked = 0;
  for (;;) {
    row = store.getWs(ws);
    if (!row || row.state !== 'ok') return { skipped: true, changed: [...changed] };
    if (pages >= svc.timing.pagesPerRun) return { more: true, changed: [...changed] };
    // At most three GET / per run, so answers dropped again and again can't keep it going.
    if (!row.generation || runner.detailsDue || (row.passing && !row.cursor && !svc.detailsCurrent(ws))) {
      if (asked >= 3) return { more: true, changed: [...changed] };
      asked += 1;
      runner.detailsDue = false;
      try { await svc.details(ws, { inRun: true, run: { runner, stops } }); } catch (err) {
        if (!svc.isStale(err)) runner.detailsDue = true;
        if (!(err && err.superseded)) throw err;
      }
      guard();
      continue;
    }
    const query = new URLSearchParams({ limit: String(svc.timing.feedLimit) });
    if (row.cursor) query.set('after', row.cursor);
    else if (row.passing) store.clearPass(ws);
    let active = null;
    if (!row.passing) {
      let open = null;
      try { open = svc.history.activeQuery(ws); } catch (err) { svc.hookFailed(err); }
      if (open && typeof open.active === 'string' && wire.patterns.CONVERSATION_ID.test(open.active)) {
        active = open.active;
        query.set('active', active);
        if (Number.isSafeInteger(open.roomAfter) && open.roomAfter >= 0) query.set('roomAfter', String(open.roomAfter));
      }
    }
    const rev = svc.revision(ws);
    let page;
    try {
      page = wire.checkChanges(await svc.call(ws, 'GET', `/changes?${query}`));
    } catch (err) {
      if (svc.isStale(err)) throw err;
      guard();
      const code = err && err.code;
      if (code === 'not_found' && err.scope === 'workspace' && !err.superseded) return { gone: true };
      if (code === 'upgrade_required' && !err.superseded) return { upgrade: true };
      // An error from before a reset, restore or park neither resets, quarantines nor counts as a failure.
      if (svc.revision(ws) !== rev) { pages += 1; continue; }
      if (code === 'reset_required') {
        if (resets > 0) throw new ChatError('server', { status: 410 });
        resets += 1;
        reset(svc, ws);
        await hook(svc, () => svc.notifier.onReset(ws));
        await hook(svc, () => svc.history.onReset(ws));
        guard();
        continue;
      }
      if (code !== 'history_regressed') throw err;
      quarantine(svc, ws);
      await hook(svc, () => svc.history.onReset(ws));
      return { quarantined: true };
    }
    guard();
    if (!store.getWs(ws)) return { gone: true };
    const expect = position(row);
    let result;
    if (!row.passing) result = applyPage(svc, ws, page, { active, expect, rev });
    else if (page.more) result = applyPassPage(svc, ws, page, { expect, rev });
    else result = installPass(svc, ws, page, { expect, rev });
    pages += 1;
    if (!result) continue;
    for (const id of result.changed) changed.add(id);
    if (result.pass) installed = true;
    await afterPage(svc, ws, result);
    guard();
    if (!page.more) break;
  }
  if (installed) svc.stateChanged();
  await directory(svc, ws, guard);
  guard();
  await hook(svc, () => svc.history.afterRun(ws));
  await hook(svc, () => svc.notifier.afterRun(ws, [...changed], { pass: installed }));
  guard();
  if (store.getWs(ws)) store.updateWs(ws, { syncedAt: svc.now() });
  await hook(svc, () => svc.outbox.kick(ws));
  return { changed: [...changed], pass: installed };
}
module.exports = { runSync, applyPage, applyPassPage, installPass, reset, quarantine, startOver, restore, directory, recount, afterPage };
