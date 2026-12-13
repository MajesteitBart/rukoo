import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  DAY, api, block, blocks, call, changes, channels, events, invite, newGuest,
  newMember, newWorkspace, openSocket, post, react, send, signup, startDm,
  sync, unblock, until, uuidv7, workspacePath, workspaceSql, workspaceStub
} from './helpers.js';

const NOBODY = 'u_AAAAAAAAAAAAAAAAAAAAAA';
const NO_ROOM = 'c_AAAAAAAAAAAAAAAAAAAAAA';
const NO_EVENT = 'e_AAAAAAAAAAAAAAAAAAAAAA';

const acct = (who) => who.person ?? who;
const at = (space) => (who, method, rest = '', body) => api(method, workspacePath(space.id, rest), { token: acct(who).token, body });
const listOf = async (who) => (await api('GET', '/v1/workspaces', { token: acct(who).token })).body.workspaces;

const channel = async (space, name, visibility = 'workspace', who = space) =>
  (await at(space)(who, 'POST', '/channels', { name, visibility })).body.channel.id;
const setRole = (by, space, member, role) => at(space)(by, 'PATCH', `/members/${member}`, { role });

const leaveRoom = (who, space, room, member = 'me', query = '') =>
  at(space)(who, 'DELETE', `/channels/${room}/members/${member}${query}`);
const redact = (who, space, room, message) => at(space)(who, 'POST', `/conversations/${room}/messages/${message}/redact`);
const readTo = (who, space, room, body) => at(space)(who, 'POST', `/conversations/${room}/read`, body);
const log = async (who, space, room, query = '') => (await events(acct(who), space.id, room, query)).body;
const roomOf = async (who, space, room) => (await sync(acct(who), space.id)).rooms.get(room);
const texts = (list) => list.filter((e) => e.kind === 'message.posted').map((e) => e.text);

const mentioning = (who, space, room, member, text) =>
  send(acct(who), space.id, room, { operationId: uuidv7(), text, mentions: [{ actor: member, start: 0, end: 5 }] });

function answer(res, status, fields) {
  expect(res.status, res.text).toBe(status);
  if (fields) expect(res.body).toMatchObject(fields);
  return res;
}

async function talking(who, space, members, text = 'hello') {
  const dm = answer(await startDm(acct(who), space.id, members), 201).body.dm.conversation;
  answer(await post(acct(who), space.id, dm, text), 201);
  return dm;
}

async function sameAsMissing(space, who, room, probes, shape = { error: 'not_found' }) {
  for (const [method, rest, body] of probes) {
    const real = answer(await at(space)(who, method, rest(room), body), 404, shape);
    expect(real.body, `${method} ${rest(room)}`).toEqual((await at(space)(who, method, rest(NO_ROOM), body)).body);
  }
}

describe('making a workspace', () => {
  it('lists an account’s workspaces, and keeps outsiders and other workspaces out alike', async () => {
    const ws = await newWorkspace('Acme');
    const other = await newWorkspace('Other');
    const mila = await newMember(ws, 'Mila');
    const q = at(ws);
    expect(await listOf(ws)).toEqual([{ id: ws.id, name: 'Acme', role: 'owner' }]);
    expect(await listOf(mila)).toEqual([{ id: ws.id, name: 'Acme', role: 'member' }]);
    expect((await listOf(other)).map((w) => w.name)).toEqual(['Other']);
    answer(await api('GET', '/v1/workspaces'), 401);
    // To an outsider a workspace that exists looks like one that doesn't.
    const real = answer(await q(other, 'GET'), 404, { error: 'not_found', scope: 'workspace' });
    expect(real.body).toEqual((await at({ id: 'w_AAAAAAAAAAAAAAAAAAAAAA' })(other, 'GET')).body);
    // So does it to an account whose first workspace request this is.
    expect(answer(await q(await signup(), 'GET'), 404).body).toEqual(real.body);
    for (const rest of ['/channels', '/changes']) answer(await q(other, 'GET', rest), 404);
    // No session at all is a different answer: sign in, not "you were removed".
    answer(await q({ token: `${'a'.repeat(43)}.${'b'.repeat(43)}` }, 'GET'), 401, { scope: 'account' });
    answer(await api('GET', workspacePath(ws.id)), 401);
    await post(other.person, other.id, other.general, 'for Other only');
    answer(await events(ws.person, ws.id, other.general), 404);
    answer(await events(other.person, ws.id, other.general), 404);
    answer(await post(ws.person, ws.id, other.general, 'x'), 404);
    answer(await setRole(ws, ws, other.me.id, 'admin'), 404);
  });
});

describe('invitations', () => {
  it('shows what one is for, lets one account in once, and refuses a wrong, withdrawn or expired one', async () => {
    const ws = await newWorkspace('Acme', 'Olga');
    const q = at(ws);
    const join = (who, secret, name = 'P') => q(who, 'POST', '/join', { invite: secret, name });
    const made = await invite(ws.person, ws.id, { role: 'member', channels: [ws.general] });
    expect(made.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(made.invite).toMatchObject({ role: 'member', channels: [ws.general], issuer: ws.me.id });
    expect(made.invite.expiresAt - made.invite.createdAt).toBe(DAY);
    expect(JSON.stringify(await workspaceSql(ws.id, 'SELECT * FROM invite'))).not.toContain(made.secret);
    const mila = await signup();
    expect((await q(mila, 'POST', '/invites/preview', { invite: made.secret })).body).toEqual({
      workspace: { id: ws.id, name: 'Acme' }, role: 'member', channels: 1, issuer: { name: 'Olga' },
      expiresAt: made.invite.expiresAt
    });
    const joined = answer(await join(mila, made.secret, 'Mila'), 201, { me: { name: 'Mila', role: 'member' } });
    const general = (await channels(mila, ws.id)).map((c) => [c.name, c.joined, c.role, c.members]);
    expect(general).toEqual([['general', true, 'member', 2]]);
    answer(await join(mila, made.secret, 'Other name'), 200, { me: { id: joined.body.me.id, name: 'Mila' } });
    answer(await join(await signup(), made.secret), 410, { error: 'invite_gone' });
    expect((await q(ws, 'GET', '/invites')).body.invites).toEqual([]);
    // A secret nobody issued looks like a workspace that isn't there.
    const person = await signup();
    answer(await join(person, 'A'.repeat(43)), 404, { scope: 'workspace' });
    answer(await join(person, 'short'), 400);
    const revoked = await invite(ws.person, ws.id);
    expect((await q(ws, 'GET', '/invites')).body.invites).toHaveLength(1);
    answer(await q(ws, 'DELETE', `/invites/${revoked.invite.id}`), 204);
    answer(await join(person, revoked.secret), 410);
    const expired = await invite(ws.person, ws.id, { role: 'member', expiresIn: 60 });
    expect(expired.invite.expiresAt - expired.invite.createdAt).toBe(60 * 1000);
    await workspaceSql(ws.id, 'UPDATE invite SET expiresAt = ? WHERE id = ?', Date.now() - 1, expired.invite.id);
    answer(await join(person, expired.secret), 410);
    // Nothing made this account a member, and the reference it took is given back the next time it lists.
    answer(await q(person, 'GET'), 404);
    expect(await listOf(person)).toEqual([]);
  });
});

describe('a workspace made by an older release', () => {
  it('gets the tables and columns of DMs, blocks, reactions, files and link cards when its object starts', async () => {
    const ws = await newWorkspace();
    const ada = await newMember(ws, 'Ada', { channels: [ws.general] });
    const before = (await post(ws.person, ws.id, ws.general, 'Written before the upgrade')).body;
    const lastAt = (await roomOf(ada, ws, ws.general)).lastAt;
    await runInDurableObject(workspaceStub(ws.id), (instance, state) => {
      const sql = state.storage.sql;
      sql.exec(`
        DROP INDEX conversation_dm_open;
        DROP TABLE block;
        DROP TABLE dm_start;
        ALTER TABLE conversation DROP COLUMN dmSet;
        ALTER TABLE conversation DROP COLUMN closedWhy;
        ALTER TABLE member DROP COLUMN blocksRev;
        DROP TABLE reaction;
        DROP TABLE upload;
        DROP TABLE attempt;
        DROP TABLE trash;
        ALTER TABLE conversation DROP COLUMN last;
        ALTER TABLE grants DROP COLUMN readMark;
        ALTER TABLE event DROP COLUMN previews;
        ALTER TABLE event DROP COLUMN noPreviews;
        ALTER TABLE workspace DROP COLUMN fileBytes;
      `);
      const columns = (table) => sql.exec(`PRAGMA table_info(${table})`).toArray().map((c) => c.name);
      expect(columns('member')).not.toContain('blocksRev');
      // Starting twice changes nothing more.
      new instance.constructor(state, instance.env);
      new instance.constructor(state, instance.env);
      expect(columns('member')).toContain('blocksRev');
      expect(columns('conversation')).toEqual(expect.arrayContaining(['dmSet', 'closedWhy', 'last']));
      expect(columns('grants')).toContain('readMark');
      expect(columns('event')).toEqual(expect.arrayContaining(['previews', 'noPreviews']));
      expect(columns('workspace')).toContain('fileBytes');
      const names = "('reaction', 'upload', 'attempt', 'trash', 'block', 'dm_start')";
      const tables = sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ${names}`).toArray();
      expect(tables).toHaveLength(6);
    });
    // The room's newest event is still its last activity, and an old message reads as a rich one.
    expect(await roomOf(ada, ws, ws.general)).toMatchObject({ lastAt, readMark: 0 });
    const message = (await log(ada, ws, ws.general)).events.find((e) => e.id === before.messageId);
    expect(message).toMatchObject({ text: 'Written before the upgrade', attachments: [], previews: [], reactions: [] });
    expect((await react(ada.person, ws.id, ws.general, before.messageId, '👍')).body.changed).toBe(true);
    expect((await roomOf(ada, ws, ws.general)).lastAt).toBe(lastAt);
    answer(await post(ws.person, ws.id, ws.general, 'Written after it'), 201);
    answer(await startDm(ws.person, ws.id, [ada.me.id]), 201);
    answer(await block(ws.person, ws.id, ada.me.id), 201);
    expect((await blocks(ws.person, ws.id)).body.blocks.map((b) => b.member)).toEqual([ada.me.id]);
    expect(texts((await log(ws, ws, ws.general)).events)).toEqual(['Written before the upgrade', 'Written after it']);
  });
});

describe('members', () => {
  it('lets owners appoint, admins move people between member and guest, and guests see only who they meet', async () => {
    const ws = await newWorkspace('Acme', 'Olga');
    const q = at(ws);
    const ada = await newMember(ws, 'Ada');
    const mila = await newMember(ws, 'Mila');
    const gus = await newGuest(ws, 'Gus', [ws.general]);
    answer(await setRole(mila, ws, ada.me.id, 'guest'), 403);
    expect((await setRole(ws, ws, ada.me.id, 'admin')).body.member.role).toBe('admin');
    const rows = [[ada, mila, 'guest', 200], [ada, mila, 'member', 200], [ada, mila, 'admin', 403]];
    rows.push([ada, ws, 'member', 403], [ws, mila, 'wizard', 400]);
    for (const [by, who, role, status] of rows) {
      answer(await setRole(by, ws, who.me.id, role), status);
    }
    // Nobody orphans the workspace: the only owner can't step down or leave, and with a second owner they can.
    answer(await setRole(ws, ws, ws.me.id, 'admin'), 409, { error: 'last_owner' });
    answer(await q(ws, 'DELETE', '/members/me'), 409);
    answer(await setRole(ws, ws, ada.me.id, 'owner'), 200);
    answer(await setRole(ws, ws, ws.me.id, 'member'), 200);
    const names = async (who) => (await q(who, 'GET', '/members')).body.members.map((m) => m.name).sort();
    for (const who of [ws, mila, gus]) expect(await names(who)).toEqual(['Ada', 'Gus', 'Mila', 'Olga']);
    // Mila got general on joining, and the guest sees her there. Once she left it, he doesn't.
    await leaveRoom(mila, ws, ws.general);
    expect(await names(gus)).toEqual(['Ada', 'Gus', 'Olga']);
    expect((await q(gus, 'PATCH', '/members/me', { name: 'Gus G.' })).body.me.name).toBe('Gus G.');
    expect(await names(ws)).toEqual(['Ada', 'Gus G.', 'Mila', 'Olga']);
    answer(await q(mila, 'DELETE', '/members/me'), 204);
    answer(await q(mila, 'GET'), 404);
    expect((await q(ws, 'GET', '/members')).body.members.find((m) => m.id === mila.me.id).state).toBe('left');
  });
});

describe('channels', () => {
  it('hides a private channel from everyone who is not in it, until its manager lets them in', async () => {
    const ws = await newWorkspace();
    const q = at(ws);
    const mila = await newMember(ws, 'Mila');
    const board = await channel(ws, 'board', 'private');
    await post(ws.person, ws.id, board, 'the plan');
    expect((await channels(mila.person, ws.id)).map((c) => c.name)).toEqual(['general']);
    await sameAsMissing(ws, mila, board, [
      ['GET', (c) => `/conversations/${c}/events`],
      ['POST', (c) => `/channels/${c}/join`],
      ['GET', (c) => `/channels/${c}/members`],
      ['PATCH', (c) => `/channels/${c}`, { archived: true }],
      ['PATCH', (c) => `/channels/${c}`, { name: 'mine' }],
      ['POST', (c) => `/conversations/${c}/read`, { seq: 1 }],
      ['DELETE', (c) => `/channels/${c}/members/me`],
      ['POST', (c) => `/channels/${c}/members`, { member: mila.me.id }]
    ]);
    answer(await post(mila.person, ws.id, board, 'let me in'), 404);
    expect(JSON.stringify((await changes(mila.person, ws.id)).body)).not.toContain(board);
    const admitted = await q(ws, 'POST', `/channels/${board}/members`, { member: mila.me.id });
    expect(admitted.body).toEqual({ member: mila.me.id, role: 'member' });
    const listed = (await channels(mila.person, ws.id)).map((c) => [c.name, c.visibility]);
    expect(listed).toEqual([['board', 'private'], ['general', 'workspace']]);
    expect(texts((await log(mila, ws, board)).events)).toEqual(['the plan']);
    expect((await q(mila, 'GET', `/channels/${board}/members`)).body.members).toEqual([
      { member: ws.me.id, role: 'manager' },
      { member: mila.me.id, role: 'member' }
    ]);
    const tess = await newMember(ws, 'Tess');
    answer(await q(mila, 'POST', `/channels/${board}/members`, { member: tess.me.id }), 403);
  });
});

describe('sending messages', () => {
  it('rolls back a failed message transaction and lets its operation retry once', async () => {
    const ws = await newWorkspace();
    const stub = workspaceStub(ws.id);
    const body = { operationId: uuidv7(), text: 'Interrupt this write' };
    const head = (await log(ws, ws, ws.general)).head;
    await runInDurableObject(stub, (_, state) => {
      const { storage } = state;
      const transaction = storage.transactionSync.bind(storage);
      storage.transactionSync = fn => transaction(() => {
        const result = fn();
        if (storage.sql.exec('SELECT id FROM event WHERE text = ?', body.text).toArray().length) {
          throw new Error('test interruption before commit');
        }
        return result;
      });
    });
    const submit = () => send(ws.person, ws.id, ws.general, body);
    try {
      expect((await submit()).status).toBe(500);
    } finally {
      await runInDurableObject(stub, (_, state) => { delete state.storage.transactionSync; });
    }
    expect((await log(ws, ws, ws.general)).head).toBe(head);
    const accepted = await submit(), replayed = await submit();
    expect([accepted.status, replayed.status, accepted.body.seq]).toEqual([201, 200, head + 1]);
    expect(replayed.body).toEqual(accepted.body);
    expect((await log(ws, ws, ws.general)).events.filter(e => e.text === body.text)).toHaveLength(1);
  });

  it('orders messages, answers a retry with the first result, and finds an operation for 30 days', async () => {
    const ws = await newWorkspace();
    const operationId = uuidv7();
    const first = answer(await send(ws.person, ws.id, ws.general, { operationId, text: 'one' }), 201);
    expect(first.body).toEqual({ operationId, messageId: expect.stringMatching(/^e_[A-Za-z0-9_-]{22}$/), seq: 3 });
    expect(answer(await send(ws.person, ws.id, ws.general, { operationId, text: 'one' }), 200).body).toEqual(first.body);
    expect((await post(ws.person, ws.id, ws.general, 'two')).body.seq).toBe(4);
    const page = await log(ws, ws, ws.general);
    expect(page).toMatchObject({ head: 4, floor: 1, more: false, events: [{}, {}, {}, { seq: 4, text: 'two' }] });
    expect(page.events[2]).toEqual({
      seq: 3, id: first.body.messageId, kind: 'message.posted', actor: ws.me.id, at: expect.any(Number), text: 'one',
      mentions: [], attachments: [], previews: [], reactions: []
    });
    const edited = await send(ws.person, ws.id, ws.general, { operationId, text: 'one, edited' });
    answer(edited, 409, { error: 'operation_conflict' });
    const mila = await newMember(ws, 'Mila', { channels: [ws.general] });
    answer(await send(mila.person, ws.id, ws.general, { operationId, text: 'mine' }), 201);
    // A device held a message for 31 days: too old to send, and not there to find.
    const lookup = (who, id) => at(ws)(who, 'GET', `/conversations/${ws.general}/operations/${id}`);
    const old = uuidv7(Date.now() - 31 * DAY);
    const late = await send(ws.person, ws.id, ws.general, { operationId: old, text: 'late' });
    answer(late, 409, { error: 'submission_expired' });
    answer(await lookup(ws, old), 404);
    const aged = uuidv7(Date.now() - 29 * DAY);
    const sent = answer(await send(ws.person, ws.id, ws.general, { operationId: aged, text: 'made it' }), 201).body;
    expect((await lookup(ws, aged)).body).toEqual({ messageId: sent.messageId, seq: sent.seq, visible: true });
    await redact(ws, ws, ws.general, sent.messageId);
    expect((await lookup(ws, aged)).body.visible).toBe(false);
    answer(await lookup(mila, aged), 404);
    const future = uuidv7(Date.now() + 10 * 60 * 1000);
    answer(await send(ws.person, ws.id, ws.general, { operationId: future, text: 'ahead' }), 400, { field: 'operationId' });
  });

  it('removes a message for its author or the channel manager, taking the text away for everyone', async () => {
    const ws = await newWorkspace();
    const mila = await newMember(ws, 'Mila', { channels: [ws.general] });
    const tess = await newMember(ws, 'Tess', { channels: [ws.general] });
    const hers = (await post(mila.person, ws.id, ws.general, 'a typo')).body;
    answer(await redact(tess, ws, ws.general, hers.messageId), 403);
    answer(await redact(mila, ws, ws.general, NO_EVENT), 404);
    const done = await redact(mila, ws, ws.general, hers.messageId);
    expect(done.body).toEqual({ messageId: hers.messageId, redacted: true });
    answer(await redact(mila, ws, ws.general, hers.messageId), 200);
    const [target, time] = [{ target: hers.messageId, targetSeq: hers.seq }, expect.any(Number)];
    expect((await log(tess, ws, ws.general, `?after=${hers.seq - 1}`)).events).toEqual([
      { seq: hers.seq, id: hers.messageId, kind: 'message.posted', actor: mila.me.id, at: time, redacted: true },
      { seq: hers.seq + 1, id: expect.any(String), kind: 'message.redacted', actor: mila.me.id, at: time, ...target }
    ]);
    const row = `SELECT text, data, size FROM event
      WHERE seq = ? AND conversation = (SELECT n FROM conversation WHERE id = ?)`;
    expect((await workspaceSql(ws.id, row, hers.seq, ws.general))[0]).toEqual({ text: null, data: null, size: 0 });
    answer(await redact(ws, ws, ws.general, (await post(tess.person, ws.id, ws.general, 'off topic')).body.messageId), 200);
    const pinged = await mentioning(tess, ws, ws.general, mila.me.id, '@Mila');
    expect((await roomOf(mila, ws, ws.general)).mentions).toBe(1);
    await redact(tess, ws, ws.general, pinged.body.messageId);
    expect(await roomOf(mila, ws, ws.general)).toMatchObject({ mentions: 0, unread: 0 });
  });
});

describe('the feed', () => {
  it('binds a cursor to its member and its workspace generation, and notices one that went back in time', async () => {
    const ws = await newWorkspace();
    const mila = await newMember(ws, 'Mila', { channels: [ws.general] });
    await post(ws.person, ws.id, ws.general, 'seen by the device');
    const mine = await sync(ws.person, ws.id);
    const reset = async (who, cursor) =>
      answer(await changes(acct(who), ws.id, `?after=${cursor}`), 410, { error: 'reset_required', scope: 'workspace' });
    await reset(mila, mine.cursor);
    await reset(ws, `${mine.cursor.slice(0, -2)}${mine.cursor.endsWith('AA') ? 'BB' : 'AA'}`);
    await reset(ws, 'A'.repeat(60));
    answer(await changes(ws.person, ws.id, '?after=not%20a%20cursor'), 400);
    expect(mine.cursor).not.toMatch(/^[0-9]+$/);
    expect((await sync(ws.person, ws.id)).cursor).not.toBe(mine.cursor);
    // The database is rolled back to before that message.
    await workspaceSql(ws.id, 'UPDATE workspace SET rev = rev - 3');
    const regressed = await changes(ws.person, ws.id, `?after=${mine.cursor}`);
    answer(regressed, 409, { error: 'history_regressed', scope: 'workspace' });
    // After a restore the generation differs, and every device starts over.
    await workspaceSql(ws.id, "UPDATE workspace SET generation = 'restored'");
    await reset(ws, mine.cursor);
  });
});

describe('removing a message with reactions', () => {
  const about = (list, message) => list.filter((e) => e.target === message);

  it('turns its reaction events into reaction.cleared by the remover, and leaves other reactions alone', async () => {
    const ws = await newWorkspace('Acme', 'Olga');
    const mila = await newMember(ws, 'Mila', { channels: [ws.general] });
    const tess = await newMember(ws, 'Tess', { channels: [ws.general] });
    const gone = (await post(mila.person, ws.id, ws.general, 'Lunch at noon?')).body;
    const kept = (await post(ws.person, ws.id, ws.general, 'Standup moved')).body;
    const reactions = [[tess, gone, '🎉'], [ws, kept, '❤️'], [mila, gone, '👍'], [mila, gone, '👍', false], [tess, kept, '👀']];
    for (const [who, target, emoji, on] of reactions) {
      await react(acct(who), ws.id, ws.general, target.messageId, emoji, on ?? true);
    }
    const before = await log(ws, ws, ws.general, `?after=${gone.seq}`);
    answer(await redact(ws, ws, ws.general, gone.messageId), 200);
    const after = await log(tess, ws, ws.general, `?after=${gone.seq}`);
    expect(after.head).toBe(before.head + 1);
    // Every row stays where it was: one event per sequence number, none missing.
    const every = Array.from({ length: after.head - gone.seq }, (_, i) => gone.seq + 1 + i);
    expect(after.events.map((e) => e.seq)).toEqual(every);
    const wasAbout = about(before.events, gone.messageId);
    expect(wasAbout.map((e) => e.kind)).toEqual(['reaction.added', 'reaction.added', 'reaction.removed']);
    const [target, time] = [{ target: gone.messageId, targetSeq: gone.seq }, expect.any(Number)];
    expect(about(after.events, gone.messageId)).toEqual([
      ...wasAbout.map((e) => ({ seq: e.seq, id: e.id, kind: 'reaction.cleared', actor: ws.me.id, at: e.at, ...target })),
      { seq: after.head, id: expect.stringMatching(/^e_/), kind: 'message.redacted', actor: ws.me.id, at: time, ...target }
    ]);
    const page = JSON.stringify(about(after.events, gone.messageId));
    for (const trace of ['🎉', '👍', 'emoji', tess.me.id, mila.me.id]) expect(page).not.toContain(trace);
    const untouched = about(after.events, kept.messageId);
    expect(untouched).toEqual(about(before.events, kept.messageId));
    const others = [['reaction.added', ws.me.id, '❤️'], ['reaction.added', tess.me.id, '👀']];
    expect(untouched.map((e) => [e.kind, e.actor, e.emoji])).toEqual(others);
    const inline = (await changes(tess.person, ws.id, `?active=${ws.general}&roomAfter=${gone.seq}`)).body.inlineEvents;
    expect(about(inline, gone.messageId)).toEqual(about(after.events, gone.messageId));
    expect(about(inline, kept.messageId).map((e) => e.emoji)).toEqual(['❤️', '👀']);
    const rows = await workspaceSql(ws.id, "SELECT data FROM event WHERE kind LIKE 'reaction.%'");
    expect(rows.filter((row) => row.data.includes('🎉') || row.data.includes('👍'))).toEqual([]);
    const stillThere = (await workspaceSql(ws.id, 'SELECT emoji FROM reaction')).map((r) => r.emoji);
    expect(stillThere.sort()).toEqual(['❤️', '👀'].sort());
    await react(mila.person, ws.id, ws.general, kept.messageId, '🙌');
    answer(await redact(ws, ws, ws.general, gone.messageId), 200);
    expect((await log(ws, ws, ws.general, `?after=${after.head}`)).events).toEqual([{
      seq: after.head + 1, id: expect.stringMatching(/^e_/), kind: 'reaction.added', actor: mila.me.id, at: time,
      target: kept.messageId, targetSeq: kept.seq, emoji: '🙌'
    }]);
    // An author removing their own message is the actor, and what the reader already read stays read.
    const typo = (await post(mila.person, ws.id, ws.general, 'Typo')).body;
    await react(ws.person, ws.id, ws.general, typo.messageId, '😅');
    await readTo(ws, ws, ws.general, { seq: typo.seq + 1 });
    answer(await redact(mila, ws, ws.general, typo.messageId), 200);
    const [cleared] = (await log(ws, ws, ws.general, `?after=${typo.seq}`)).events;
    const own = { seq: typo.seq + 1, kind: 'reaction.cleared', actor: mila.me.id, target: typo.messageId };
    expect(cleared.targetSeq).toBe(typo.seq);
    expect(cleared).toMatchObject(own);
    expect(cleared).not.toHaveProperty('emoji');
    expect((await changes(ws.person, ws.id)).body.changes.find((c) => c.conversation === ws.general).unread).toBe(0);
  });
});

describe('blocks', () => {
  it('close every open DM between the two, refuse new ones either way, and reopen nothing when lifted', async () => {
    const ws = await newWorkspace();
    const mila = await newMember(ws, 'Mila');
    const tess = await newMember(ws, 'Tess');
    const pair = await talking(ws, ws, [mila.me.id]);
    const group = await talking(ws, ws, [mila.me.id, tess.me.id]);
    const mine = await talking(ws, ws, [tess.me.id]);
    const theirs = await talking(mila, ws, [tess.me.id]);
    const before = await sync(ws.person, ws.id);
    const made = answer(await block(ws.person, ws.id, mila.me.id), 201);
    expect(made.body).toEqual({ block: { member: mila.me.id, at: expect.any(Number) } });
    const rooms = (await sync(ws.person, ws.id, before.cursor)).rooms;
    for (const dm of [pair, group]) expect(rooms.get(dm)).toMatchObject({ archived: true, closedReason: 'closed' });
    // A DM with only one of the two in it goes on. The others see the close, and nothing in it says who blocked whom.
    expect((await roomOf(ws, ws, mine)).archived).toBe(false);
    expect((await roomOf(tess, ws, theirs)).archived).toBe(false);
    expect(await roomOf(tess, ws, group)).toMatchObject({ archived: true, closedReason: 'closed' });
    expect((await log(mila, ws, pair)).events.map((e) => e.kind)).toEqual(['dm.started', 'message.posted']);
    const message = 'You blocked someone in this conversation. Unblock them first.';
    const blocked = answer(await startDm(ws.person, ws.id, [mila.me.id]), 409);
    expect(blocked.body).toEqual({ error: 'blocked', message, member: mila.me.id });
    answer(await startDm(ws.person, ws.id, [tess.me.id, mila.me.id]), 409, { member: mila.me.id });
    // Everyone else gets the answer an id nobody has gets.
    const unknown = await startDm(mila.person, ws.id, [NOBODY]);
    const others = [
      await startDm(mila.person, ws.id, [ws.me.id]),
      await startDm(tess.person, ws.id, [ws.me.id, mila.me.id]),
      await startDm(mila.person, ws.id, [tess.me.id, ws.me.id])
    ];
    for (const res of others) expect(answer(res, 403).body).toEqual(unknown.body);
    answer(await startDm(mila.person, ws.id, [tess.me.id]), 200);
    // A new DM without the blocker passes the block check, whether the blocked person starts it or someone else does.
    const dana = await newMember(ws, 'Dana');
    answer(await startDm(mila.person, ws.id, [dana.me.id]), 201);
    answer(await startDm(tess.person, ws.id, [mila.me.id, dana.me.id]), 201);
    answer(await unblock(ws.person, ws.id, mila.me.id), 204);
    expect(await roomOf(ws, ws, pair)).toMatchObject({ archived: true, closedReason: 'closed' });
    expect(answer(await startDm(ws.person, ws.id, [mila.me.id]), 201).body.dm.conversation).not.toBe(pair);
    expect((await blocks(ws.person, ws.id)).body).toEqual({ blocks: [] });
  });
});

describe('Workspace agents', () => {
  const KEY = /^rka_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;
  const UNAUTHORIZED = { error: 'unauthorized', scope: 'agent' };
  const encoder = new TextEncoder();

  const wrongKey = (key) => `${key.slice(0, 27)}${key.at(27) === 'A' ? 'B' : 'A'}${key.slice(28)}`;

  const expectStatus = async (request, status, fields) => answer(await request, status, fields);

  function mention(text, actor) {
    const needle = text.match(/@\w+/)[0];
    const start = encoder.encode(text.slice(0, text.indexOf(needle))).length;
    return { actor, start, end: start + encoder.encode(needle).length };
  }

  const makeAgent = (person, id, body = {}, vars) =>
    api('POST', workspacePath(id, '/agents'), { token: person.token, body: { name: 'Clark', answers: 'everyone', ...body }, vars });
  const newAgent = async (person, id, body = {}) => (await expectStatus(makeAgent(person, id, body), 201)).body;
  const as = (agent, method, path, options = {}) => api(method, path, { ...options, token: agent.key });
  const listAgents = async (person, ws) => (await api('GET', workspacePath(ws.id, '/agents'), { token: person.token })).body.agents;
  const setAgent = (person, ws, agent, body) => api('PATCH', workspacePath(ws.id, `/agents/${agent.agent.id}`), { token: person.token, body });
  const newKey = (person, ws, agent) => api('POST', workspacePath(ws.id, `/agents/${agent.agent.id}/key`), { token: person.token });
  const removeAgent = (person, ws, agent) => api('DELETE', workspacePath(ws.id, `/agents/${agent.agent.id}`), { token: person.token });
  const setRole = (ws, member, role) => api('PATCH', workspacePath(ws.id, `/members/${member}`), { token: ws.person.token, body: { role } });

  const addToChannel = (person, ws, channel, member) =>
    api('POST', workspacePath(ws.id, `/channels/${channel}/members`), { token: person.token, body: { member } });
  const log = async (person, ws, conversation = ws.general) => (await events(person, ws.id, conversation)).body.events;
  const eventById = async (person, ws, message) => (await log(person, ws)).find((e) => e.id === message);
  const agentState = async (ws, agent) => (await workspaceSql(ws.id, 'SELECT state FROM member WHERE id = ?', agent.agent.id))[0].state;
  const agentRoom = async (agent, ws, after = null) => (await sync({ token: agent.key }, ws.id, after)).rooms.get(ws.general);

  async function newChannel(person, ws, name, visibility = 'workspace') {
    return (await api('POST', workspacePath(ws.id, '/channels'), { token: person.token, body: { name, visibility } })).body.channel.id;
  }

  async function bring(person, ws, channel, ...members) {
    for (const member of members) await expectStatus(addToChannel(person, ws, channel, member), 200);
  }

  async function grantOf(ws, agent, conversation) {
    const query = `SELECT g.id FROM grants g JOIN member m ON m.n = g.member JOIN conversation c ON c.n = g.conversation
      WHERE m.id = ? AND c.id = ?`;
    return (await workspaceSql(ws.id, query, agent.agent.id, conversation))[0]?.id;
  }

  async function agentAccess(ws, agent, conversation) {
    const [space] = await workspaceSql(ws.id, 'SELECT generation FROM workspace');
    return { grant: (await grantOf(ws, agent, conversation)) ?? 'g_AAAAAAAAAAAAAAAAAAAAAA', generation: space.generation };
  }

  async function reply(agent, ws, body, conversation = ws.general) {
    const known = await agentAccess(ws, agent, conversation);
    const path = workspacePath(ws.id, `/conversations/${conversation}/messages`);
    return as(agent, 'POST', path, { body: { operationId: uuidv7(), ...known, ...body } });
  }

  async function ask(person, ws, agent, { text = '@Clark what is the plan?', conversation = ws.general, ...extra } = {}) {
    const sent = post(person, ws.id, conversation, text, { mentions: [mention(text, agent.agent.id)], ...extra });
    return (await expectStatus(sent, 201)).body.messageId;
  }

  async function crew(...names) {
    const people = { ws: await newWorkspace('Acme', 'Olga') };
    for (const name of names) people[name.toLowerCase()] = await newMember(people.ws, name);
    return people;
  }

  async function team(settings = {}) {
    const { ws, mila } = await crew('Mila');
    const clark = await newAgent(ws.person, ws.id, settings);
    await bring(ws.person, ws, ws.general, clark.agent.id);
    return { ws, mila, clark };
  }

  describe('an agent key', () => {
    it('works for its own workspace and the routes a runner needs, and nothing else', async () => {
      const { ws, mila, clark } = await team();
      const other = await newWorkspace('Other', 'Otto');
      await expectStatus(as(clark, 'GET', workspacePath(other.id)), 401, UNAUTHORIZED);
      await expectStatus(call('GET', '/v1/account', { token: clark.key }), 401);
      await expectStatus(as(clark, 'GET', '/v1/workspaces'), 401);
      await expectStatus(api('GET', workspacePath(ws.id), { token: wrongKey(clark.key) }), 401, UNAUTHORIZED);
      const general = `/conversations/${ws.general}`;
      const allowed = [
        ['GET', ''], ['GET', '/members'], ['GET', '/channels'], ['GET', '/changes'], ['POST', '/socket-ticket'],
        ['GET', `/channels/${ws.general}/members`], ['GET', '/agents/me'], ['GET', `${general}/events`],
        ['POST', `${general}/read`, { seq: 1 }]
      ];
      for (const [method, path, body] of allowed) await expectStatus(as(clark, method, workspacePath(ws.id, path), { body }), 200);
      const me = (await as(clark, 'GET', workspacePath(ws.id))).body.me;
      expect(me).toMatchObject({ id: clark.agent.id, kind: 'agent', role: 'member', agent: { sponsor: ws.me.id, answers: 'everyone' } });
      // lastSeen is the time of its last request, written once a minute at most.
      const seen = (await as(clark, 'GET', workspacePath(ws.id, '/agents/me'))).body.agent.lastSeen;
      expect(seen).toEqual(expect.any(Number));
      expect((await listAgents(ws.person, ws))[0].lastSeen).toBe(seen);
      await workspaceSql(ws.id, 'UPDATE agent SET lastSeen = lastSeen - 61000');
      await as(clark, 'GET', workspacePath(ws.id));
      expect((await as(clark, 'GET', workspacePath(ws.id, '/agents/me'))).body.agent.lastSeen).toBeGreaterThan(seen - 61000);
      // It sees the people of its channels, as a guest does, and only its own channels.
      const project = await newChannel(ws.person, ws, 'project');
      expect((await as(clark, 'GET', workspacePath(ws.id, '/channels'))).body.channels.map((c) => c.id)).toEqual([ws.general]);
      await expectStatus(as(clark, 'GET', workspacePath(ws.id, `/channels/${project}/members`)), 404);
      const message = await ask(mila.person, ws, clark);
      const forbidden = [
        ['POST', '/channels', { name: 'mine', visibility: 'workspace' }], ['POST', `/channels/${project}/join`],
        ['POST', `/channels/${ws.general}/members`, { member: mila.me.id }], ['DELETE', `/channels/${ws.general}/members/me`],
        ['PATCH', `/channels/${ws.general}`, { name: 'renamed' }], ['POST', '/invites', { role: 'member' }], ['GET', '/invites'],
        ['POST', '/dms', { members: [mila.me.id] }], ['GET', '/blocks'], ['POST', '/blocks', { member: mila.me.id }],
        ['PATCH', '/members/me', { name: 'Not Clark' }], ['DELETE', '/members/me'],
        ['PATCH', `/members/${mila.me.id}`, { role: 'guest' }], ['GET', '/agents'],
        ['POST', '/agents', { name: 'Child', answers: 'everyone' }], ['POST', `/agents/${clark.agent.id}/key`],
        ['POST', `${general}/messages/${message}/redact`], ['POST', `${general}/unread`, { message }],
        ['POST', `${general}/uploads`, { name: 'a.txt', size: 1, sha256: '0'.repeat(64) }], ['DELETE', '']
      ];
      for (const [method, path, body] of forbidden) {
        await expectStatus(as(clark, method, workspacePath(ws.id, path), { body }), 403, { error: 'agent_forbidden' });
      }
      expect(await agentState(ws, clark)).toBe('active');
    });

    it('is replaced by a new key at once, which closes its sockets and voids its tickets', async () => {
      const { ws, mila, clark } = await team();
      const socket = await openSocket({ token: clark.key }, ws.id);
      await ask(mila.person, ws, clark);
      expect(await until(() => socket.frames.length > 0)).toBe(true);
      const ticket = (await as(clark, 'POST', workspacePath(ws.id, '/socket-ticket'))).body.ticket;
      const issued = await workspaceSql(ws.id, 'SELECT * FROM ticket');
      await expectStatus(newKey(mila.person, ws, clark), 403);
      const renewed = (await expectStatus(newKey(ws.person, ws, clark), 200)).body;
      expect(renewed.key).toMatch(KEY);
      expect(renewed.key).not.toBe(clark.key);
      expect(renewed.agent.id).toBe(clark.agent.id);
      await expectStatus(as(clark, 'GET', workspacePath(ws.id)), 401, UNAUTHORIZED);
      await expectStatus(as(renewed, 'GET', workspacePath(ws.id)), 200);
      expect(await until(() => socket.closed !== null)).toBe(true);
      expect(socket.closed.code).toBe(4001);
      // The new key took the old one's tickets away, and one that got back in, as a ticket asked for while the key was
      // being replaced would, names the old key: neither opens anything.
      expect(await workspaceSql(ws.id, 'SELECT * FROM ticket')).toEqual([]);
      expect((await openSocket({ token: renewed.key }, ws.id, { ticket })).status).toBe(401);
      const insert = 'INSERT INTO ticket (nonce, member, session, expiresAt) VALUES (?, ?, ?, ?)';
      for (const old of issued) await workspaceSql(ws.id, insert, old.nonce, old.member, old.session, old.expiresAt);
      expect((await openSocket({ token: renewed.key }, ws.id, { ticket })).status).toBe(401);
      expect((await openSocket({ token: renewed.key }, ws.id)).status).toBe(101);
    });

    it("is its sponsor's alone to renew: an owner or admin outside a private channel can't read it with a new key", async () => {
      const { ws, mila, ada } = await crew('Mila', 'Ada');
      await expectStatus(setRole(ws, ada.me.id, 'admin'), 200);
      const milas = await newAgent(mila.person, ws.id, { name: 'Milabot' });
      const secret = await newChannel(mila.person, ws, 'secret', 'private');
      await bring(mila.person, ws, secret, milas.agent.id);
      await expectStatus(post(mila.person, ws.id, secret, 'The price is 4.2M, keep this to us.'), 201);
      for (const person of [ws.person, ada.person]) {
        await expectStatus(events(person, ws.id, secret), 404);
        expect((await expectStatus(newKey(person, ws, milas), 403, { error: 'forbidden' })).body).not.toHaveProperty('key');
      }
      await expectStatus(as(milas, 'GET', workspacePath(ws.id, `/conversations/${secret}/events`)), 200);
      // Owners and admins still change and remove it.
      await expectStatus(setAgent(ada.person, ws, milas, { name: 'Mila bot' }), 200);
      await expectStatus(newKey(mila.person, ws, milas), 200);
      await expectStatus(removeAgent(ada.person, ws, milas), 204);
    });

    it('stops a reply whose key was replaced after the key was checked', async () => {
      const { ws, mila, clark } = await team();
      const trigger = await ask(mila.person, ws, clark);
      const operationId = uuidv7();
      const op = new Uint8Array(operationId.replace(/-/g, '').match(/../g).map((h) => parseInt(h, 16)));
      const args = {
        conversation: ws.general, operationId, op, opTime: Date.now(), ...(await agentAccess(ws, clark, ws.general)),
        text: 'Late', size: 4, mentions: [], root: null, attachments: [], trigger, part: 0
      };
      // The post hashes what it covers after the key was checked; the key is replaced right then, as a sponsor's New
      // key in another request would.
      const result = await runInDurableObject(workspaceStub(ws.id), async (instance, state) => {
        const subtle = crypto.subtle;
        const digest = subtle.digest;
        const bump = 'UPDATE agent SET keyVersion = keyVersion + 1 WHERE member = (SELECT n FROM member WHERE id = ?)';
        let calls = 0;
        subtle.digest = async function (...input) {
          const out = await digest.apply(subtle, input);
          if (++calls === 2) state.storage.sql.exec(bump, clark.agent.id);
          return out;
        };
        try {
          return await instance.request(clark.key, 'post', args);
        } finally {
          subtle.digest = digest;
        }
      });
      expect(result).toMatchObject({ status: 401, body: UNAUTHORIZED });
      expect(await workspaceSql(ws.id, 'SELECT seq FROM agent_reply')).toEqual([]);
    });
  });

  describe('replies', () => {
    it('answer a mention once, in a thread under it, moving the read position there; a session never posts as an agent', async () => {
      const { ws, mila, clark } = await team();
      const trigger = await ask(mila.person, ws, clark);
      expect((await agentRoom(clark, ws)).mentions).toBe(1);
      const text = 'Here is the plan, @Mila.';
      const answered = await expectStatus(reply(clark, ws, { trigger, text, mentions: [mention(text, mila.me.id)] }), 201);
      const event = await eventById(mila.person, ws, answered.body.messageId);
      expect(event).toMatchObject({ actor: clark.agent.id, text, root: trigger, trigger, depth: 1, origin: mila.me.id });
      expect(event.mentions).toMatchObject([{ actor: mila.me.id }]);
      const asked = await eventById(mila.person, ws, trigger);
      for (const field of ['trigger', 'depth', 'origin']) expect(asked).not.toHaveProperty(field);
      expect(await agentRoom(clark, ws)).toMatchObject({ read: answered.body.seq, mentions: 0 });
      expect((await sync(mila.person, ws.id)).rooms.get(ws.general).mentions).toBe(1);
      // A session posts as its own member, with any trigger ignored.
      const sent = await expectStatus(post(mila.person, ws.id, ws.general, 'Me again', { trigger, part: 0 }), 201);
      const own = await eventById(ws.person, ws, sent.body.messageId);
      expect(own.actor).toBe(mila.me.id);
      for (const field of ['trigger', 'depth']) expect(own).not.toHaveProperty(field);
      await expectStatus(api('GET', workspacePath(ws.id, '/agents/me'), { token: mila.person.token }), 404);
      expect(await workspaceSql(ws.id, 'SELECT seq FROM agent_reply')).toHaveLength(1);
    });
  });
});
