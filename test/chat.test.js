'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { startRealServer, realServerAvailable, liveTest, uuidv7, mention } = require('./fixtures/real-server');

const crypto = require('crypto');
const { tempDir } = require('./tmp');
const { AccountService } = require('../src/main/account');
const { WorkspaceService } = require('../src/main/workspaces');

const secrets = {
  encrypt: (s) => `plain:${Buffer.from(s).toString('base64')}`,
  decrypt: (s) => Buffer.from(String(s).slice(6), 'base64').toString()
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

async function until(check, ms = 10000, what = 'the condition') {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out after ${ms} ms waiting for ${what}`);
    await sleep(15);
  }
}

function newAccount(server, dir = tempDir('rukoo-chat-')) {
  const account = new AccountService({ dataDir: dir, secrets, defaultServer: server.url, deviceName: 'Chat test', platform: 'linux' }).init();
  return { account, dir };
}

function attach(server, person, { dir } = {}) {
  const made = newAccount(server, dir);
  made.account.attach(person.email, person.token, crypto.randomBytes(32));
  return made;
}

function chatService(account, dir, { timing = {}, WebSocket = null, now, random, timers, settings } = {}) {
  const svc = new WorkspaceService({
    account,
    dataDir: dir,
    settings: settings || (() => ({ chatNotifications: true })),
    timing: { coalesce: 5, ...timing },
    WebSocket,
    ...(now ? { now } : {}),
    ...(random ? { random } : {}),
    ...(timers ? { timers } : {})
  });
  svc.events = [];
  svc.notices = [];
  svc.on('event', (e) => svc.events.push(e));
  svc.on('notify', (n) => svc.notices.push(n));
  return svc.init();
}

async function settled(svc, ws, ms = 15000) {
  await until(() => {
    const row = svc.store && svc.store.getWs(ws);
    const r = svc.runners.get(ws);
    return row && !row.fresh && !row.passing && !(r && r.running);
  }, ms, `the first pass of ${ws}`);
  await sleep(20);
}

function watchCalls(account, answer = null) {
  const calls = [];
  const real = account.workspaceCall.bind(account);
  account.workspaceCall = async (method, route, body) => {
    calls.push({ method, route });
    if (answer) {
      const out = await answer(method, route, () => real(method, route, body), body);
      if (out !== undefined) return out;
    }
    return real(method, route, body);
  };
  return calls;
}

async function twoPeople(server, { name = 'Acme', timing, WebSocket, now, random, timers } = {}) {
  const { olga, bart, ws, bartMe } = await server.seedTeam({ name });
  const { account, dir } = attach(server, bart);
  const svc = chatService(account, dir, { timing, WebSocket, now, random, timers });
  return { olga, bart, ws, bartMe, account, dir, svc };
}

let server;
test.before(async () => {
  if (realServerAvailable()) server = await startRealServer({ vars: { WORKSPACE_BYTES: '20000' } });
});
test.after(async () => { await server?.close(); });

describe("Wire contracts", () => {
  const wire = require('../src/main/workspaces/wire');
  const vectors = require('./fixtures/chat-vectors.json');

  const { ChatError } = wire;

  function invalidField(fn, field) {
    assert.throws(fn, (err) => {
      assert.ok(err instanceof ChatError, `a ChatError, got ${err && err.stack}`);
      assert.equal(err.code, 'invalid');
      assert.equal(err.field, field);
      return true;
    });
  }

  test('every mention vector passes checkMentions unchanged', () => {
    for (const c of vectors.mentions) {
      assert.deepEqual(wire.checkMentions(c.text, c.bytes), c.bytes, c.name);
      assert.equal(wire.mentionRule(c.text, c.bytes), null, c.name);
    }
  });

  test('every bad mention vector breaks exactly its rule and is refused as invalid mentions', () => {
    for (const c of vectors.badMentions) {
      assert.equal(wire.mentionRule(c.text, c.bytes), c.rule, c.name);
      invalidField(() => wire.checkMentions(c.text, c.bytes), 'mentions');
    }
    // Mentions as UTF-16 offsets are what the editors hold; main takes only bytes, so a UTF-16 range that differs
    // from its bytes is refused or names other text.
    const zoe = vectors.mentions.find((c) => c.text.includes('Zoë') && c.bytes.length === 1);
    assert.notDeepEqual(zoe.utf16, zoe.bytes);
    assert.equal(wire.mentionRule(zoe.text, zoe.utf16), 'split_character');
  });

  test('every invitation link vector parses as desktop expects', () => {
    for (const c of vectors.inviteLinks) {
      let got;
      try {
        got = { result: wire.parseInviteLink(c.text, c.server), error: null };
      } catch (err) {
        assert.ok(err instanceof ChatError, `${c.name}: ${err}`);
        got = { result: null, error: err.code };
      }
      // Desktop follows the case itself; the android override applies to Android debug builds only.
      assert.deepEqual(got, { result: c.expect, error: c.error }, c.name);
    }
  });

  test('every UUIDv7 vector comes out of uuidv7 from its milliseconds and random bytes', () => {
    for (const c of vectors.uuidv7) assert.equal(wire.uuidv7(c.ms, Buffer.from(c.random, 'hex')), c.id, c.name);
  });
  const zoe = vectors.mentions.find((c) => c.text.includes('Zoë') && c.bytes.length === 1);
});

describe("Cache migrations and rich messages", () => {
  const crypto = require('crypto');
  const fs = require('fs');
  const path = require('path');
  const { DatabaseSync } = require('node:sqlite');
  const { tempDir } = require('./tmp');
  const { openStore, SCHEMA_V1, SCHEMA_VERSION, PRAGMAS } = require('../src/main/workspaces/store');
  const wire = require('../src/main/workspaces/wire');

  const id = (prefix, label) => `${prefix}_${crypto.createHash('sha256').update(label).digest('base64url').slice(0, 22)}`;

  const W = id('w', 'workspace');

  const C = id('c', 'general');

  const C2 = id('c', 'plans');

  const ME = id('u', 'zoe');

  const JOEL = id('u', 'joel');

  const MILA = id('u', 'mila');

  const G = id('g', 'grant');

  const F = id('f', 'plan');

  const F2 = id('f', 'photo');

  const GENERATION = 'AbCdEfGhIjKlMnOpQrStUv';

  const local = (label) => crypto.createHash('sha256').update(label).digest('base64url').slice(0, 22);

  function fresh(t, file = path.join(tempDir('rukoo-chat-rich-'), 'data', 'chat.db')) {
    const store = openStore(file);
    t.after(() => store.close());
    return store;
  }

  const feedRoom = (over = {}) => ({
    conversation: C, kind: 'channel', name: 'general', visibility: 'workspace', archived: false,
    participants: null, startedBy: null, closedReason: null,
    grant: G, role: 'member', members: 3, head: 20, floor: 1, lastAt: 1763550000000, read: 4, unread: 6, mentions: 0,
    removed: [], removedMore: false, readMark: 0, ...over
  });

  const posted = (seq, over = {}) => ({
    seq, id: id('e', `posted ${over.room || C} ${seq}`), kind: 'message.posted', actor: JOEL, at: 1000 + seq, text: `Bericht ${seq}`, mentions: [],
    attachments: [], previews: [], reactions: [], ...over
  });

  const reacted = (seq, target, emoji, actor, on = true) => ({
    seq, id: id('e', `reaction ${seq}`), kind: on ? 'reaction.added' : 'reaction.removed', actor, at: 1000 + seq, target: target.id, targetSeq: target.seq, emoji
  });

  const previewed = (seq, target, previews) => ({
    seq, id: id('e', `previewed ${seq}`), kind: 'message.previewed', actor: target.actor, at: 1000 + seq, target: target.id, targetSeq: target.seq, previews
  });

  const file = { id: F, name: 'plan.pdf', type: 'application/pdf', size: 1234 };

  const photo = { id: F2, name: 'foto.png', type: 'image/png', size: 99, width: 640, height: 480 };

  const card = (over = {}) => ({ url: 'https://example.com/a', title: 'A page', description: 'About it', site: 'example.com', image: null, video: false, ...over });

  function withRoom(store, room = feedRoom()) {
    if (!store.getWs(W)) store.insertWs({ id: W, name: 'Rukoo team', role: 'owner', me: ME });
    return store.upsertRoom(W, room);
  }

  const reactionsOf = (store, seq) => wire.toRenderer(store.eventAt(W, C, seq)).reactions;

  function versionOne(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec(PRAGMAS);
    db.exec(SCHEMA_V1);
    db.exec(`INSERT INTO meta (key, value) VALUES ('schema', '1'), ('session', 'tag')`);
    db.prepare(`INSERT INTO ws (id, name, role, me) VALUES (?, 'Old', 'member', ?)`).run(W, ME);
    db.prepare(
      `INSERT INTO room (ws, id, kind, name, visibility, archived, grantId, members, head, floor, read, readLocal, readSent, unread, mentions, lo, hi)
       VALUES (?, ?, 'channel', 'general', 'workspace', 0, ?, 2, 3, 1, 2, 3, 2, 1, 0, 3, 3)`
    ).run(W, C, G);
    db.prepare(`INSERT INTO event (ws, room, seq, id, kind, actor, at, text, mentions) VALUES (?, ?, 3, ?, 'message.posted', ?, 3, 'Hoi', '[]')`).run(W, C, posted(3).id, JOEL);
    db.prepare(
      `INSERT INTO outbox (local, ws, room, actor, grantId, generation, text, mentions, state, createdAt) VALUES (?, ?, ?, ?, ?, ?, 'unsent', '[]', 'queued', 1)`
    ).run(local('one'), W, C, ME, G, GENERATION);
    db.prepare(`INSERT INTO draft (ws, room, root, text, mentions, at) VALUES (?, ?, '', 'a draft', '[]', 1)`).run(W, C);
    db.close();
  }

  test('a version 1 cache migrates in place and keeps its rows', (t) => {
    const file = path.join(tempDir('rukoo-chat-migrate-'), 'data', 'chat.db');
    versionOne(file);
    const store = fresh(t, file);
    assert.equal(store.getMeta('schema'), String(SCHEMA_VERSION));
    assert.equal(store.getMeta('session'), 'tag');
    assert.equal(store.lostUnsent, 0);
    const room = store.getRoom(W, C);
    assert.deepEqual([room.readLocal, room.readMark, room.readPaused], [3, 0, 0]);
    const e = wire.toRenderer(store.eventAt(W, C, 3));
    assert.deepEqual([e.text, e.attachments, e.previews, e.reactions], ['Hoi', [], [], []]);
    const row = store.getOutbox(local('one'));
    assert.equal(row.attachments, '[]');
    assert.deepEqual(wire.toPending(row).attachments, []);
    assert.deepEqual(store.getDraft(W, C, null).attachments, []);
    assert.deepEqual(store.cachedFiles(), []);
    // A migrated file has the tables, indexes and columns a new one has.
    const names = (db) => db.prepare(`SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND sql IS NOT NULL ORDER BY name`).all().map((r) => r.name);
    const other = fresh(t);
    assert.deepEqual(names(store.db), names(other.db));
    for (const table of ['event', 'room', 'outbox', 'draft', 'file_cache']) {
      const columns = (db) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => `${c.name} ${c.type} ${c.notnull} ${c.dflt_value}`);
      assert.deepEqual(columns(store.db), columns(other.db), table);
    }
  });

  test('reaction events change their cached target in the same transaction, once, and only a live message of the room', (t) => {
    const store = fresh(t);
    withRoom(store);
    withRoom(store, feedRoom({ conversation: C2, name: 'plans', grant: id('g', 'plans') }));
    const m = posted(5, { reactions: [{ emoji: '👍', actors: [MILA] }] });
    store.appendEvents(W, C, [posted(4), m]);
    const touched = new Set();
    store.appendEvents(W, C, [reacted(6, m, '👍', JOEL), reacted(7, m, '🎉', JOEL), reacted(8, m, '👍', JOEL)], { touched });
    assert.deepEqual([...touched], [m.id]);
    assert.deepEqual(reactionsOf(store, 5), [{ emoji: '👍', actors: [MILA, JOEL] }, { emoji: '🎉', actors: [JOEL] }]);
    // Stored as events, so the range stays contiguous, and shown as none.
    assert.equal(store.getRoom(W, C).hi, 8);
    assert.deepEqual(wire.toRenderer(store.eventAt(W, C, 6)).data, { target: m.id, targetSeq: 5, emoji: '👍' });
    assert.deepEqual(wire.toRenderer(store.eventAt(W, C, 6)).reactions, []);
    // Taking back, and the last of a group.
    store.appendEvents(W, C, [reacted(9, m, '🎉', JOEL, false), reacted(10, m, '👍', MILA, false)]);
    assert.deepEqual(reactionsOf(store, 5), [{ emoji: '👍', actors: [JOEL] }]);
    // Reactions never count as unread or mentions.
    assert.equal(store.countBadges(W, C, 4, ME).unread, 1);
    // A removed target keeps nothing; one in another room isn't touched.
    store.redact(W, [m.id]);
    const after = new Set();
    store.appendEvents(W, C, [reacted(11, m, '👍', MILA)], { touched: after });
    assert.equal(after.size, 0);
    assert.equal(store.eventAt(W, C, 5).reactions, null);
    const other = posted(1, { room: C2 });
    store.appendEvents(W, C2, [other]);
    store.appendEvents(W, C, [reacted(12, other, '👍', MILA)]);
    assert.deepEqual(wire.toRenderer(store.eventAt(W, C2, 1)).reactions, []);
  });

  test('message.previewed replaces the target cards, also on top of an older page; a message keeps its files', (t) => {
    const store = fresh(t);
    withRoom(store);
    const m = posted(5, { text: 'Kijk https://example.com/a', attachments: [file, photo] });
    store.appendEvents(W, C, [m]);
    const touched = new Set();
    store.appendEvents(W, C, [previewed(6, m, [card(), card({ url: 'https://example.org/b', image: { ...photo, id: id('f', 'card') } })])], { touched });
    assert.deepEqual([...touched], [m.id]);
    const e = wire.toRenderer(store.eventAt(W, C, 5));
    assert.deepEqual(e.attachments, [file, photo]);
    assert.equal(e.previews.length, 2);
    assert.equal(e.previews[1].image.id, id('f', 'card'));
    // The author removed one.
    store.appendEvents(W, C, [previewed(7, m, [card()])]);
    assert.deepEqual(wire.toRenderer(store.eventAt(W, C, 5)).previews, [card()]);
    // A page with message 5 from before its cards: the cached message.previewed after it wins again.
    store.writeEvents(W, C, [{ ...m, previews: [] }]);
    assert.deepEqual(wire.toRenderer(store.eventAt(W, C, 5)).previews, [card()]);
    // setPreviews is what chatRemovePreview stores.
    assert.equal(store.setPreviews(W, C, m.id, []), true);
    assert.equal(store.setPreviews(W, C, m.id, []), false);
    // A removed message loses its files, cards and reactions with its text.
    store.redact(W, [m.id]);
    const gone = wire.toRenderer(store.eventAt(W, C, 5));
    assert.deepEqual([gone.attachments, gone.previews, gone.reactions, gone.redacted], [[], [], [], true]);
    assert.deepEqual(Object.values(store.get('SELECT attachments, previews, reactions FROM event WHERE seq = 5')), [null, null, null]);
  });
});

describe("Workspace changes", () => {


  async function setup(t, options = {}) {
    const made = await twoPeople(server, options);
    t.after(() => {
      made.svc.close();
      made.account.close();
    });
    await settled(made.svc, made.ws.id);
    return made;
  }

  const ofKind = (svc, kind) => svc.events.filter((e) => e.kind === kind);

  const route = (ws, rest = '') => `/v1/workspaces/${ws}${rest}`;

  liveTest('a first pass over several pages installs at once and survives a restart between pages', async (t) => {
    const { olga, bart, ws, bartMe } = await server.seedTeam({ name: 'Pages', displayName: 'Olga Owner' });
    for (const name of ['one', 'two', 'three', 'four']) await server.seedChannel(olga, ws.id, { name, members: [bartMe.id] });
    const { account, dir } = attach(server, bart);
    t.after(() => account.close());
    // One room per page, two pages per run, and the run that follows a cut-short one held back.
    const timing = { feedLimit: 1, pagesPerRun: 2, moreAfter: 600000 };
    const first = chatService(account, dir, { timing });
    await until(() => {
      const row = first.store && first.store.getWs(ws.id);
      return row && row.cursor && !(first.runners.get(ws.id) || {}).running;
    }, 15000, 'two pages of the pass');
    // Halfway: two rooms wait in pass_room, none is in room, and the workspace still passes.
    let row = first.store.getWs(ws.id);
    assert.equal(row.passing, 1);
    assert.equal(row.fresh, 1);
    assert.deepEqual(first.store.listRooms(ws.id), []);
    assert.equal(first.store.listPassRooms(ws.id).length, 2);
    assert.equal(first.state().workspaces[0].status, 'loading');
    const cursor = row.cursor;
    first.close();

    // A new start on the same file goes on from the stored cursor and pass_room.
    const calls = watchCalls(account);
    const second = chatService(account, dir, { timing: { feedLimit: 1, pagesPerRun: 50 } });
    t.after(() => second.close());
    await settled(second, ws.id);
    const feed = calls.filter((c) => c.route.startsWith(route(ws.id, '/changes')));
    assert.ok(feed[0].route.includes(`after=${cursor}`), 'the first page after the restart starts from the stored cursor');
    row = second.store.getWs(ws.id);
    assert.equal(row.passing, 0);
    assert.equal(row.fresh, 0);
    assert.equal(second.store.listPassRooms(ws.id).length, 0);
    const rooms = second.store.listRooms(ws.id);
    assert.equal(rooms.length, 5);
    // The first pass alerts nothing: every room counts as notified up to its head.
    for (const room of rooms) assert.equal(room.notified, room.head);
    // The rooms arrived together: one rooms event lists all five.
    const roomEvents = ofKind(second, 'rooms').filter((e) => e.ws === ws.id);
    assert.equal(roomEvents.length, 1);
    assert.equal(roomEvents[0].rooms.length, 5);
    assert.equal(second.state().workspaces[0].status, 'ok');
    // Members, channels and blocks came with it.
    assert.equal(second.store.listMembers(ws.id).length, 2);
    assert.equal(second.store.listChannels(ws.id).length, 5);
  });

  liveTest('a channel left on another device is evicted with its unsent messages', async (t) => {
    const { olga, bart, ws, bartMe, svc } = await setup(t);
    const channel = await server.seedChannel(olga, ws.id, { name: 'project', members: [bartMe.id] });
    await svc.sync(ws.id);
    const room = svc.store.getRoom(ws.id, channel.id);
    assert.ok(room, 'the new channel arrived');
    svc.store.insertOutbox({
      local: 'AAAAAAAAAAAAAAAAAAAAAA',
      ws: ws.id,
      room: channel.id,
      actor: bartMe.id,
      grantId: room.grantId,
      generation: svc.store.getWs(ws.id).generation,
      text: 'unsent words',
      mentions: [],
      createdAt: Date.now()
    });
    const left = await server.call('DELETE', route(ws.id, `/channels/${channel.id}/members/me`), { token: bart.token });
    assert.equal(left.status, 204);
    await svc.sync(ws.id);
    assert.equal(svc.store.getRoom(ws.id, channel.id), null);
    assert.equal(svc.store.countUnsent(), 0);
    const evicted = ofKind(svc, 'evicted');
    assert.deepEqual(evicted.at(-1), { kind: 'evicted', ws: ws.id, conversation: channel.id, droppedSends: 1 });
    await sleep(20);
    const rooms = ofKind(svc, 'rooms').at(-1);
    assert.ok(rooms.removed.includes(channel.id));
    assert.ok(!rooms.rooms.some((r) => r.id === channel.id));
  });
});

describe("Outbox delivery", () => {
  const wire = require('../src/main/workspaces/wire');
  const { AccountError } = require('../src/main/account/client');
  const { chatApi } = require('../src/main/workspaces/ipc');



  async function setup(t, options = {}) {
    const made = await twoPeople(server, options);
    t.after(() => {
      made.svc.close();
      made.account.close();
    });
    await settled(made.svc, made.ws.id);
    return { ...made, api: chatApi(() => made.svc) };
  }

  const route = (ws, rest = '') => `/v1/workspaces/${ws}${rest}`;

  const ofKind = (svc, kind) => svc.events.filter((e) => e.kind === kind);

  const isPost = (method, url) => method === 'POST' && /\/conversations\/c_[A-Za-z0-9_-]{22}\/messages$/.test(url);

  const lostAnswer = () => new AccountError('network', 0, 'socket hang up');

  async function serverMessages(person, ws, room) {
    const r = await server.call('GET', route(ws, `/conversations/${room}/events?limit=100`), { token: person.token });
    assert.equal(r.status, 200, r.text);
    return r.body.events.filter((e) => e.kind === 'message.posted');
  }

  const sentFor = (svc, local, ms = 15000) => until(() => ofKind(svc, 'sent').find((e) => e.local === local), ms, `sent for ${local}`);

  const rowIs = (svc, local, state, reason, ms = 15000) =>
    until(() => {
      const row = svc.store.getOutbox(local);
      return row && row.state === state && (reason === undefined || row.reason === reason) ? row : null;
    }, ms, `row ${local} ${state}${reason ? `/${reason}` : ''}`);

  liveTest('a lost answer after stop() is retried with the same ID and bytes and posts once', async (t) => {
    const { bart, ws, svc, api } = await setup(t, { timing: { sendBackoff: [200, 400, 800] } });
    t.after(() => server.start());
    const bodies = [];
    let committed = null;
    watchCalls(svc.account, async (method, url, real, body) => {
      if (!isPost(method, url)) return undefined;
      bodies.push(JSON.stringify(body));
      if (committed) return undefined;
      // The server commits the message, then goes away before its answer arrives.
      committed = await real();
      await server.stop();
      throw lostAnswer();
    });
    const { local } = await api.chatSend(ws.id, ws.general, { text: 'once only', mentions: [], root: null });
    const waiting = await rowIs(svc, local, 'queued');
    assert.equal(waiting.attempts >= 1, true);
    assert.equal(waiting.operationId, committed.operationId);
    // While the server is away the retries fail as well, with the same ID.
    await until(() => bodies.length >= 2, 10000, 'a retry while the server is stopped');
    assert.equal(svc.store.getOutbox(local).operationId, committed.operationId);
    await server.start();
    svc.nudge('resume');
    const sent = await sentFor(svc, local);
    assert.equal(sent.messageId, committed.messageId);
    assert.equal(sent.seq, committed.seq);
    assert.ok(bodies.length >= 3);
    assert.equal(new Set(bodies).size, 1, 'every attempt sent the same bytes');
    const onServer = await serverMessages(bart, ws.id, ws.general);
    assert.equal(onServer.filter((m) => m.text === 'once only').length, 1);
  });

  liveTest('a new service on the same file resumes a queued send and one a quit left sending, in order', async (t) => {
    const { bart, ws, account, dir, svc, api } = await setup(t, { timing: { sendBackoff: [60000] } });
    t.after(() => server.start());
    await server.stop();
    const one = await api.chatSend(ws.id, ws.general, { text: 'first, written offline', mentions: [], root: null });
    await rowIs(svc, one.local, 'queued');
    const two = await api.chatSend(ws.id, ws.general, { text: 'second, written offline', mentions: [], root: null });
    await until(() => svc.store.getOutbox(one.local).attempts >= 1, 10000, 'the first attempt to fail');
    // As if Rukoo quit while the first one's POST was on its way.
    const operationId = svc.store.getOutbox(one.local).operationId;
    assert.match(operationId, wire.patterns.UUID_V7);
    svc.store.updateOutbox(one.local, { state: 'sending' });
    assert.equal(svc.store.getOutbox(two.local).operationId, null, 'the second waited behind the first');
    svc.close();
    await server.start();

    const bodies = [];
    watchCalls(account, async (method, url, real, body) => {
      if (isPost(method, url)) bodies.push(body);
      return undefined;
    });
    const again = chatService(account, dir);
    t.after(() => again.close());
    assert.equal(again.state().unsent, 2);
    const a = await sentFor(again, one.local);
    const b = await sentFor(again, two.local);
    assert.equal(bodies[0].operationId, operationId, 'the row left sending went with its ID');
    assert.ok(a.seq < b.seq, 'in the order they were written');
    assert.equal(again.store.countUnsent(), 0);
    const texts = (await serverMessages(bart, ws.id, ws.general)).map((m) => m.text);
    assert.deepEqual(texts.filter((x) => /written offline/.test(x)), ['first, written offline', 'second, written offline']);
  });
});

describe("Conversation history", () => {
  const { chatApi } = require('../src/main/workspaces/ipc');


  const route = (ws, rest = '') => `/v1/workspaces/${ws}${rest}`;

  const keys = (o) => Object.keys(o).sort();

  const SMALL = { eventsNewest: 5, eventsPage: 10, forwardGapMax: 30 };

  async function setup(t, options = {}) {
    const made = await twoPeople(server, options);
    t.after(() => {
      made.svc.close();
      made.account.close();
    });
    await settled(made.svc, made.ws.id);
    made.api = chatApi(() => made.svc);
    return made;
  }

  async function postMany(person, wsId, conversation, n, { prefix = 'message', root } = {}) {
    const a = await server.access(person, wsId, conversation);
    const out = [];
    for (let i = 0; i < n; i++) {
      const body = { operationId: uuidv7(a.time + i), grant: a.grant, generation: a.generation, text: `${prefix} ${i + 1}` };
      if (root) body.root = root;
      for (;;) {
        const res = await server.call('POST', route(wsId, `/conversations/${conversation}/messages`), { token: person.token, body });
        if (res.status === 429) {
          await sleep(Number(res.headers.get('retry-after') || 1) * 1000);
          continue;
        }
        if (res.status !== 201) throw new Error(`post: ${res.status} ${res.text}`);
        out.push(res.body);
        break;
      }
    }
    return out;
  }

  const eventCalls = (calls, room) => calls.filter((c) => c.route.includes(`/conversations/${room}/events`)).map((c) => c.route.split('?')[1]);

  async function caughtUp(svc, ws, room) {
    await until(() => {
      const r = svc.store.getRoom(ws, room);
      return r && r.hi !== null && r.hi >= r.head && !svc.history.loads.size;
    }, 15000, 'the room to reach head');
    await sleep(20);
    return svc.store.getRoom(ws, room);
  }

  const cachedSeqs = (svc, ws, room) => svc.store.all('SELECT seq FROM event WHERE ws = ? AND room = ? ORDER BY seq', ws, room).map((r) => r.seq);

  liveTest('older pages come from the cache, then the server, down to the floor', async (t) => {
    const { olga, ws, svc, api, account } = await setup(t, { timing: SMALL });
    await postMany(olga, ws.id, ws.general, 22);
    await svc.sync(ws.id);
    await api.chatOpen(ws.id, ws.general);
    let room = await caughtUp(svc, ws.id, ws.general);
    const head = room.head;
    assert.equal(room.lo, head - 4);

    const calls = watchCalls(account);
    let before = room.lo;
    let pages = 0;
    let last;
    do {
      last = await api.chatOlder(ws.id, ws.general, before);
      assert.deepEqual(keys(last), ['events', 'hasOlder', 'lo']);
      assert.equal(last.events.at(-1).seq, before - 1, 'each page ends right below the one before');
      assert.equal(last.lo, last.events[0].seq);
      assert.equal(calls.at(-1).route.split('?')[1], `before=${before}&limit=5`);
      before = last.lo;
      pages += 1;
    } while (last.hasOlder && pages < 20);
    assert.equal(last.hasOlder, false);
    assert.equal(last.lo, 1, 'the floor of a new channel is its first event');
    assert.equal(eventCalls(calls, ws.general).length, pages);
    room = svc.store.getRoom(ws.id, ws.general);
    assert.equal(room.lo, 1, 'the pages were prepended to the cache');
    assert.equal(room.hi, head);
    assert.equal(cachedSeqs(svc, ws.id, ws.general).length, head);

    // The renderer scrolled away and back: what the cache has comes without a request.
    const cached = await api.chatOlder(ws.id, ws.general, 12);
    assert.deepEqual(
      cached.events.map((e) => e.seq),
      [7, 8, 9, 10, 11]
    );
    assert.equal(cached.lo, 7);
    assert.equal(cached.hasOlder, true);
    assert.equal(eventCalls(calls, ws.general).length, pages);

    // A floor from retention (synthetic: the real answer with floor raised) stops the history and trims the cache.
    svc.store.dropRoomCache(ws.id, ws.general);
    await api.chatClose();
    await api.chatOpen(ws.id, ws.general);
    room = await caughtUp(svc, ws.id, ws.general);
    const floor = room.lo - 3;
    watchCalls(account, async (method, url, real) => {
      if (!url.includes(`/conversations/${ws.general}/events?before=${room.lo}&`)) return undefined;
      return { ...(await real()), floor };
    });
    const aged = await api.chatOlder(ws.id, ws.general, room.lo);
    assert.equal(aged.hasOlder, false);
    assert.equal(aged.events[0].seq, floor);
    assert.equal(aged.events.length, 3);
    room = svc.store.getRoom(ws.id, ws.general);
    assert.equal(room.floor, floor);
    assert.equal(room.lo, floor);
    assert.equal(Math.min(...cachedSeqs(svc, ws.id, ws.general)), floor);
    assert.deepEqual(await api.chatOlder(ws.id, ws.general, floor), { events: [], lo: floor, hasOlder: false });
  });
});

describe("Notifications", () => {


  const roomKey = (ws, room) => `chat:${ws}:${room}`;

  async function scene(t, { before } = {}) {
    const { olga, bart, ws, bartMe } = await server.seedTeam();
    if (before) await before(olga, ws, bartMe);
    const settings = { chatNotifications: true };
    const { account, dir } = attach(server, bart);
    const made = device(t, account, dir, settings);
    await settled(made.svc, ws.id);
    return { olga, bart, ws, bartMe, account, dir, settings, ...made };
  }

  function device(t, account, dir, settings) {
    const svc = chatService(account, dir, { settings: () => settings });
    const hidden = [];
    svc.on('unnotify', (id) => hidden.push(id));
    t.after(() => {
      svc.close();
      account.close();
    });
    return { svc, hidden };
  }

  const mentioning = (text, actor) => ({ mentions: [mention(text, '@Bart', actor)] });

  liveTest('the first pass alerts nothing; a DM message and a mention alert once each', async (t) => {
    const { olga, ws, bartMe, svc } = await scene(t, {
      before: (olga, ws, bartMe) => server.post(olga, ws.id, ws.general, 'Morning @Bart', mentioning('Morning @Bart', bartMe.id))
    });
    assert.deepEqual(svc.notices, []);
    const general = svc.store.getRoom(ws.id, ws.general);
    assert.equal(general.mentions, 1);
    assert.equal(general.notified, general.head, 'the first pass counts as notified');

    const dm = await server.seedDm(olga, ws.id, [bartMe.id]);
    const posted = await server.post(olga, ws.id, dm.conversation, 'Hoi Bart, heb je even?');
    await svc.sync(ws.id);
    assert.deepEqual(svc.notices, [
      {
        id: roomKey(ws.id, dm.conversation),
        title: 'Olga',
        body: 'Olga: Hoi Bart, heb je even?',
        open: { ws: ws.id, conversation: dm.conversation, seq: posted.seq }
      }
    ]);
    assert.deepEqual(svc.store.noticesForRoom(ws.id, dm.conversation), [{ message: posted.messageId, seq: posted.seq }]);
    assert.equal(svc.store.getRoom(ws.id, dm.conversation).notified, posted.seq);

    // A message in general that doesn't mention Bart: general still has the old mention, but nothing new to show.
    await server.post(olga, ws.id, ws.general, 'Lunch?');
    await svc.sync(ws.id);
    assert.equal(svc.notices.length, 1);
    assert.equal(svc.store.getRoom(ws.id, ws.general).notified, svc.store.getRoom(ws.id, ws.general).head);

    // A mention: the text as sent, the first 120 characters.
    const long = `@Bart ${'x'.repeat(150)}`;
    const posted2 = await server.post(olga, ws.id, ws.general, long, mentioning(long, bartMe.id));
    await svc.sync(ws.id);
    assert.equal(svc.notices.length, 2);
    assert.deepEqual(svc.notices[1], {
      id: roomKey(ws.id, ws.general),
      title: '#general',
      body: `Olga: @Bart ${'x'.repeat(114)}…`,
      open: { ws: ws.id, conversation: ws.general, seq: posted2.seq }
    });

    // Nothing new, nothing more.
    await svc.sync(ws.id);
    assert.equal(svc.notices.length, 2);

    // Two new DM messages show together, the older first; Bart's own doesn't count.
    await server.post(olga, ws.id, dm.conversation, 'Eerste');
    const last = await server.post(olga, ws.id, dm.conversation, 'Tweede');
    await svc.sync(ws.id);
    assert.equal(svc.notices.length, 3);
    assert.equal(svc.notices[2].body, 'Olga: Eerste\nOlga: Tweede');
    assert.equal(svc.notices[2].open.seq, last.seq);
    assert.equal(svc.store.noticesForRoom(ws.id, dm.conversation).length, 2, 'the new alert replaced the old one');
  });

  liveTest('mute, the setting and the room on screen keep alerts away, also afterwards', async (t) => {
    const { olga, bart, ws, bartMe, svc, settings, hidden } = await scene(t);
    const dm = (await server.seedDm(olga, ws.id, [bartMe.id])).conversation;
    await svc.sync(ws.id);
    assert.deepEqual(svc.notices, [], 'a DM without messages asks for nothing');

    // Muted: what chatMute stores.
    svc.store.setRoomFields(ws.id, dm, { muted: 1 });
    await server.post(olga, ws.id, dm, 'stil');
    await svc.sync(ws.id);
    assert.deepEqual(svc.notices, []);
    const muted = svc.store.getRoom(ws.id, dm);
    assert.equal(muted.notified, muted.head);
    svc.store.setRoomFields(ws.id, dm, { muted: 0 });
    await svc.sync(ws.id);
    assert.deepEqual(svc.notices, [], 'unmuting brings back no alert');

    // Settings > General > Team chat notifications off, then on again.
    settings.chatNotifications = false;
    await server.post(olga, ws.id, dm, 'uit');
    await svc.sync(ws.id);
    settings.chatNotifications = true;
    await svc.sync(ws.id);
    assert.deepEqual(svc.notices, []);
    assert.equal(svc.state().notifications, true);

    // Chat hidden in Settings > General > Tabs: no alert, and none for that message once Chat shows again.
    settings.hiddenModes = ['chat'];
    await server.post(olga, ws.id, dm, 'verborgen');
    await svc.sync(ws.id);
    assert.deepEqual(svc.notices, [], 'a hidden Chat alerts nothing');
    settings.hiddenModes = [];
    await svc.sync(ws.id);
    assert.deepEqual(svc.notices, [], 'turning Chat on again brings back no old alert');

    // The desktop's main decides whether Chat shows (main.js modeOff): without a mail account Chat stays whatever the
    // setting says, and alerts with it; when main says Chat is hidden, nothing alerts.
    settings.hiddenModes = ['chat'];
    svc.chatHidden = () => false;
    await server.post(olga, ws.id, dm, 'blijft');
    await svc.sync(ws.id);
    assert.equal(svc.notices.length, 1, 'Chat that stays for want of a mail account alerts');
    assert.equal(svc.notices[0].body, 'Olga: blijft');
    svc.notices.length = 0;
    svc.chatHidden = () => true;
    settings.hiddenModes = [];
    await server.post(olga, ws.id, dm, 'weg');
    await svc.sync(ws.id);
    assert.deepEqual(svc.notices, [], 'main says Chat is hidden');
    svc.chatHidden = null;
    await svc.sync(ws.id);
    assert.deepEqual(svc.notices, []);

    // On screen in the focused window.
    svc.setFocused(true);
    svc.setActive({ ws: ws.id, room: dm });
    await server.post(olga, ws.id, dm, 'gezien');
    await svc.sync(ws.id);
    assert.deepEqual(svc.notices, []);

    // Focused on another room: main.js shows a toast when its window has focus too. The alert is recorded all the same,
    // because main.js may find the window unfocused and show a desktop notification, which a read must take back.
    svc.setActive({ ws: ws.id, room: ws.general });
    const toast = await server.post(olga, ws.id, dm, 'toast');
    await svc.sync(ws.id);
    assert.equal(svc.notices.length, 1);
    assert.equal(svc.notices[0].body, 'Olga: toast');
    assert.deepEqual(svc.store.noticesForRoom(ws.id, dm), [{ message: toast.messageId, seq: toast.seq }]);
    await server.read(bart, ws.id, dm, toast.seq);
    await svc.sync(ws.id);
    assert.deepEqual(hidden, [roomKey(ws.id, dm)], 'the read takes it back');
    assert.deepEqual(svc.store.noticesForRoom(ws.id, dm), []);

    // Away from the window: an alert that a read can take back.
    svc.setFocused(false);
    await server.post(olga, ws.id, dm, 'weg');
    await svc.sync(ws.id);
    assert.equal(svc.notices.length, 2);
    assert.equal(svc.store.noticesForRoom(ws.id, dm).length, 1);
  });
});

describe("Members and roles", () => {
  const { chatApi } = require('../src/main/workspaces/ipc');


  async function device(t, person, options = {}) {
    const { account, dir } = attach(server, person);
    const svc = chatService(account, dir, options);
    t.after(() => {
      svc.close();
      account.close();
    });
    await until(() => svc.live() && Number.isFinite(svc.listedAt), 15000, 'team chat to start');
    return { svc, account, dir, api: chatApi(() => svc) };
  }

  function fails(code, details = {}) {
    return (err) => {
      assert.equal(err.code, code, `${err.code}: ${err.message}`);
      assert.equal(err.chat, true);
      for (const [key, value] of Object.entries(details)) assert.deepEqual(err[key], value, key);
      return true;
    };
  }

  const route = (ws, rest = '') => `/v1/workspaces/${ws}${rest}`;

  liveTest('channels: make, rename, archive, join, add, roles, remove, and leave with last_manager', async (t) => {
    const { olga, bart, ws, bartMe } = await server.seedTeam();
    const { svc, api } = await device(t, bart);
    await settled(svc, ws.id);

    const { channel } = await api.chatCreateChannel(ws.id, { name: 'design', visibility: 'private' });
    assert.equal(channel.name, 'design');
    assert.equal(channel.visibility, 'private');
    assert.equal(channel.role, 'manager');
    assert.equal(channel.joined, true);
    const room = svc.store.getRoom(ws.id, channel.id);
    assert.equal(room.name, 'design', 'the room is in the cache when the call returns');
    assert.equal(room.role, 'manager');
    assert.ok((await api.chatView(ws.id)).channels.some((c) => c.id === channel.id));
    await assert.rejects(api.chatCreateChannel(ws.id, { name: 'General', visibility: 'workspace' }), fails('name_taken'));
    await assert.rejects(api.chatCreateChannel(ws.id, { name: 'two\nlines', visibility: 'workspace' }), fails('invalid', { field: 'name' }));

    const renamed = await api.chatRenameChannel(ws.id, channel.id, 'design team');
    assert.equal(renamed.channel.name, 'design team');
    assert.equal(svc.store.getRoom(ws.id, channel.id).name, 'design team');
    assert.equal((await api.chatView(ws.id)).channels.find((c) => c.id === channel.id).name, 'design team');

    // Olga's channel, which the workspace can see.
    const ops = await server.seedChannel(olga, ws.id, { name: 'ops' });
    const joined = await api.chatJoinChannel(ws.id, ops.id);
    assert.equal(joined.channel.joined, true);
    assert.equal(joined.channel.role, 'member');
    assert.equal(svc.store.getRoom(ws.id, ops.id).role, 'member');

    // Adding Olga, then leaving: the only manager names a successor first.
    assert.deepEqual(await api.chatAddToChannel(ws.id, channel.id, ws.me.id), { member: ws.me.id, role: 'member' });
    await assert.rejects(api.chatLeaveChannel(ws.id, channel.id, null), fails('last_manager'));
    assert.ok(svc.store.getRoom(ws.id, channel.id));
    assert.equal(await api.chatLeaveChannel(ws.id, channel.id, ws.me.id), true);
    assert.equal(svc.store.getRoom(ws.id, channel.id), null, 'the run took the room out');
    assert.ok(svc.events.some((e) => e.kind === 'evicted' && e.conversation === channel.id));
    const designMembers = await server.call('GET', route(ws.id, `/channels/${channel.id}/members`), { token: olga.token });
    assert.deepEqual(designMembers.body.members, [{ member: ws.me.id, role: 'manager' }]);
    // Leaving again is no error.
    assert.equal(await api.chatLeaveChannel(ws.id, channel.id, null), true);

    // Roles, taking someone out, and archiving.
    const temp = (await api.chatCreateChannel(ws.id, { name: 'temp', visibility: 'workspace' })).channel;
    await api.chatAddToChannel(ws.id, temp.id, ws.me.id);
    assert.deepEqual(await api.chatSetChannelRole(ws.id, temp.id, ws.me.id, 'manager'), { member: ws.me.id, role: 'manager' });
    assert.deepEqual(await api.chatSetChannelRole(ws.id, temp.id, ws.me.id, 'member'), { member: ws.me.id, role: 'member' });
    assert.equal(await api.chatRemoveFromChannel(ws.id, temp.id, ws.me.id), true);
    const tempMembers = await server.call('GET', route(ws.id, `/channels/${temp.id}/members`), { token: bart.token });
    assert.deepEqual(tempMembers.body.members, [{ member: bartMe.id, role: 'manager' }]);
    const archived = await api.chatArchiveChannel(ws.id, temp.id);
    assert.equal(archived.channel.archived, true);
    assert.equal(svc.store.getRoom(ws.id, temp.id).archived, 1);
    // Someone who isn't a manager can't rename.
    await assert.rejects(api.chatRenameChannel(ws.id, ops.id, 'mine'), fails('forbidden'));
  });

  liveTest('DMs: start (201 and 200), groups, leave, dm_unavailable and blocked; block and unblock refresh blocks', async (t) => {
    const olga = await server.seedAccount();
    const bart = await server.seedAccount();
    const mila = await server.seedAccount();
    const gus = await server.seedAccount();
    const ws = await server.seedWorkspace(olga, { name: 'Acme', displayName: 'Olga' });
    const bartMe = await server.seedMember(ws, bart, 'Bart');
    const milaMe = await server.seedMember(ws, mila, 'Mila');
    const gusMe = await server.seedMember(ws, gus, 'Gus', { role: 'guest', channels: [ws.general] });
    const { svc, api } = await device(t, bart);
    await settled(svc, ws.id);

    const one = await api.chatStartDm(ws.id, [ws.me.id]);
    assert.equal(one.room.kind, 'dm');
    assert.equal(one.room.name, null);
    assert.equal(one.room.visibility, 'dm');
    assert.deepEqual([...one.room.participants].sort(), [ws.me.id, bartMe.id].sort());
    assert.equal(one.room.startedBy, bartMe.id);
    assert.equal(one.room.closedReason, null);
    assert.equal(one.room.members, 2);
    assert.ok(svc.store.getRoom(ws.id, one.room.id), 'in the cache when the call returns');
    await until(() => svc.events.some((e) => e.kind === 'rooms' && e.rooms.some((r) => r.id === one.room.id)), 2000, 'the rooms event');
    // The open DM of the set, whoever starts it.
    assert.equal((await api.chatStartDm(ws.id, [ws.me.id])).room.id, one.room.id);
    assert.equal((await server.seedDm(olga, ws.id, [bartMe.id])).conversation, one.room.id);

    const group = await api.chatStartDm(ws.id, [milaMe.id, ws.me.id]);
    assert.notEqual(group.room.id, one.room.id);
    assert.equal(group.room.participants.length, 3);

    await assert.rejects(api.chatStartDm(ws.id, [gusMe.id]), fails('dm_unavailable', { field: 'members' }));
    await assert.rejects(api.chatStartDm(ws.id, ['u_AAAAAAAAAAAAAAAAAAAAAA']), fails('dm_unavailable'));
    await assert.rejects(api.chatStartDm(ws.id, [bartMe.id]), fails('invalid', { field: 'members' }));
    await assert.rejects(api.chatStartDm(ws.id, []), fails('invalid', { field: 'members' }));

    // Leaving the group, where nobody wrote, deletes it.
    assert.equal(await api.chatLeaveDm(ws.id, group.room.id), true);
    assert.equal(svc.store.getRoom(ws.id, group.room.id), null);
    assert.equal(await api.chatLeaveDm(ws.id, group.room.id), true, 'leaving again is no error');

    // A block closes the 1:1 DM, which has a message, and refuses a new one.
    await server.post(olga, ws.id, one.room.id, 'Hoi Bart');
    const blocked = await api.chatBlock(ws.id, ws.me.id);
    assert.deepEqual(
      blocked.blocks.map((b) => b.member),
      [ws.me.id]
    );
    assert.deepEqual(
      (await api.chatView(ws.id)).blocks.map((b) => b.member),
      [ws.me.id]
    );
    const closed = svc.store.getRoom(ws.id, one.room.id);
    assert.equal(closed.closedReason, 'closed');
    assert.equal(closed.archived, 1);
    await assert.rejects(api.chatStartDm(ws.id, [ws.me.id]), fails('blocked', { member: ws.me.id }));
    // Blocking twice keeps one block.
    assert.equal((await api.chatBlock(ws.id, ws.me.id)).blocks.length, 1);

    const unblocked = await api.chatUnblock(ws.id, ws.me.id);
    assert.deepEqual(unblocked.blocks, []);
    assert.deepEqual((await api.chatView(ws.id)).blocks, []);
    assert.equal(svc.store.getRoom(ws.id, one.room.id).closedReason, 'closed', 'unblocking reopens nothing');
    const again = await api.chatStartDm(ws.id, [ws.me.id]);
    assert.notEqual(again.room.id, one.room.id);
    assert.equal(again.room.closedReason, null);

    // Olga blocks Bart: Bart's start is refused like a start with someone unknown.
    await server.block(olga, ws.id, bartMe.id);
    await assert.rejects(api.chatStartDm(ws.id, [ws.me.id]), fails('dm_unavailable'));
    // A closed DM leaves the list when Bart leaves it.
    assert.equal(await api.chatLeaveDm(ws.id, one.room.id), true);
    assert.equal(svc.store.getRoom(ws.id, one.room.id), null);
  });
});
