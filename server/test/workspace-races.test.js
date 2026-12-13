import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  DAY, access, accountStub, api, block, call, changes, channels, events,
  invite, newMember, newWorkspace, openSocket, post, send, signup, startDm,
  sync, until, uuidv7, withVars, workspacePath, workspaceSql, workspaceStub
} from './helpers.js';

const redact = (person, id, conversation, message) =>
  api('POST', workspacePath(id, `/conversations/${conversation}/messages/${message}/redact`), { token: person.token });

const join = (person, id, secret, name = 'P') =>
  api('POST', workspacePath(id, '/join'), { token: person.token, body: { invite: secret, name } });

const setRole = (ws, member, role) =>
  api('PATCH', workspacePath(ws.id, `/members/${member}`), { token: ws.person.token, body: { role } });

const setChannelRole = (person, id, channel, member, role) =>
  api('PATCH', workspacePath(id, `/channels/${channel}/members/${member}`), { token: person.token, body: { role } });
const joinChannel = (person, id, channel) => api('POST', workspacePath(id, `/channels/${channel}/join`), { token: person.token });

const removeFromChannel = (person, id, channel, member) =>
  api('DELETE', workspacePath(id, `/channels/${channel}/members/${member}`), { token: person.token });
const deleteAccount = (person) => call('DELETE', '/v1/account', { token: person.token, body: { authKey: person.authKey } });
const alarm = (id) => runInDurableObject(workspaceStub(id), (instance) => instance.alarm());
const settings = (id, vars) => runInDurableObject(workspaceStub(id), (instance) => void (instance.env = withVars(vars)));

const accountSql = async (email, query, ...args) =>
  runInDurableObject(await accountStub(email), (instance, state) => state.storage.sql.exec(query, ...args).toArray());

async function channel(ws, name, visibility = 'workspace', person = ws.person) {
  return (await api('POST', workspacePath(ws.id, '/channels'), { token: person.token, body: { name, visibility } })).body.channel.id;
}

describe('the feed, in an awkward order', () => {
  it('reports a redaction made during a first pass, and one the scan passed when its room changed again', async () => {
    const ws = await newWorkspace();
    const other = await channel(ws, 'other');
    const mila = await newMember(ws, 'Mila', { channels: [ws.general, other] });
    const gone = (await post(ws.person, ws.id, ws.general, 'will go')).body.messageId;
    const doomed = (await post(ws.person, ws.id, ws.general, 'will go later')).body.messageId;
    await post(ws.person, ws.id, other, 'newer');
    // The device has general, and may have loaded its history, when the message goes.
    const start = await changes(mila.person, ws.id, '?limit=1');
    expect(start.body.changes.map((room) => room.conversation)).toEqual([ws.general]);
    await redact(ws.person, ws.id, ws.general, gone);
    const seen = await sync(mila.person, ws.id, start.body.next, 1);
    expect(seen.rooms.get(ws.general).removed).toEqual([gone]);
    // Redacted in general, then something in the other room, then general changes again. One room per page: the
    // other comes first, as general's latest change is newer, and the redaction the scan passed is listed all the same.
    await redact(ws.person, ws.id, ws.general, doomed);
    await post(ws.person, ws.id, other, 'meanwhile');
    await post(ws.person, ws.id, ws.general, 'and again');
    const first = await changes(mila.person, ws.id, `?after=${seen.cursor}&limit=1`);
    expect(first.body).toMatchObject({ changes: [{ conversation: other }], more: true });
    const second = await changes(mila.person, ws.id, `?after=${first.body.next}&limit=1`);
    expect(second.body).toMatchObject({ changes: [{ conversation: ws.general, removed: [doomed] }], more: false });
    expect(second.body.changes).toHaveLength(1);
    // Once the pass is finished it isn't listed again.
    await post(ws.person, ws.id, ws.general, 'later');
    const after = await sync(mila.person, ws.id, second.body.next);
    expect(after.rooms.get(ws.general).removed).toEqual([]);
    // Every cursor has the same length, whatever the revision.
    await workspaceSql(ws.id, 'UPDATE workspace SET rev = rev + 987654321');
    await post(ws.person, ws.id, ws.general, 'x');
    expect((await sync(mila.person, ws.id, after.cursor)).cursor.length).toBe(after.cursor.length);
  });
});

describe('a message and the access it was written under', () => {
  it('is refused under a grant that ended, also after the member got back in, or a generation since restored', async () => {
    const ws = await newWorkspace();
    const mila = await newMember(ws, 'Mila', { channels: [ws.general] });
    const write = (body) => send(mila.person, ws.id, ws.general, { operationId: uuidv7(), text: 'x', ...body });
    const before = await access(mila.person, ws.id, ws.general);
    const arrived = { operationId: uuidv7(), text: 'sent in time', ...before };
    const first = await send(mila.person, ws.id, ws.general, arrived);
    expect(first.status).toBe(201);
    // Taken out of the channel, then back in: a new grant.
    await removeFromChannel(ws.person, ws.id, ws.general, mila.me.id);
    await joinChannel(mila.person, ws.id, ws.general);
    const after = await access(mila.person, ws.id, ws.general);
    expect(after.grant).not.toBe(before.grant);
    // What still waited on the device is not sent on the strength of the new grant; what arrived is answered on retry.
    expect(await write(before)).toMatchObject({ status: 409, body: { error: 'stale_grant', scope: 'conversation' } });
    const retry = await send(mila.person, ws.id, ws.general, arrived);
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual(first.body);
    expect((await write(after)).status).toBe(201);
    const restored = await write({ grant: after.grant, generation: 'A'.repeat(22) });
    expect(restored).toMatchObject({ status: 409, body: { error: 'stale_generation', scope: 'workspace' } });
    // Both must be named, and a grant spelled wrong is refused.
    const path = workspacePath(ws.id, `/conversations/${ws.general}/messages`);
    const raw = (body) => api('POST', path, { token: mila.person.token, body: { operationId: uuidv7(), text: 'x', ...body } });
    expect((await raw({ generation: after.generation })).body.field).toBe('grant');
    expect((await raw({ grant: after.grant })).body.field).toBe('generation');
    expect((await raw({ grant: 'g_nope', generation: after.generation })).status).toBe(400);
    // A message id whose last of 22 characters sets bits no 16-byte id has is one that doesn't exist.
    const bent = `e_${'A'.repeat(21)}B`;
    expect((await redact(ws.person, ws.id, ws.general, bent)).status).toBe(404);
    const reply = await post(ws.person, ws.id, ws.general, 'x', { root: bent });
    expect(reply).toMatchObject({ status: 400, body: { field: 'root' } });
  });

  it('is not posted twice when retention removed it before its retry came', async () => {
    const ws = await newWorkspace();
    // This workspace keeps messages for a day, less than the 30 days a retry may take.
    await settings(ws.id, { WORKSPACE_RETENTION_DAYS: '1' });
    const known = await access(ws.person, ws.id, ws.general);
    const message = { operationId: uuidv7(Date.now() - 2 * DAY), text: 'answer lost', ...known };
    const write = (body) => send(ws.person, ws.id, ws.general, body);
    const first = await write(message);
    expect(first.status).toBe(201);
    await workspaceSql(ws.id, 'UPDATE event SET at = ? WHERE seq = ?', Date.now() - 2 * DAY, first.body.seq);
    await alarm(ws.id);
    expect((await events(ws.person, ws.id, ws.general)).body.events.find((e) => e.id === first.body.messageId)).toBeUndefined();
    const retry = await write(message);
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual(first.body);
    expect((await write({ ...message, text: 'something else' })).body.error).toBe('operation_conflict');
    const operation = workspacePath(ws.id, `/conversations/${ws.general}/operations/${message.operationId}`);
    const lookup = await api('GET', operation, { token: ws.person.token });
    expect(lookup.body).toEqual({ messageId: first.body.messageId, seq: first.body.seq, visible: false });
    // The receipt goes when no retry can come any more.
    await workspaceSql(ws.id, 'UPDATE receipt SET at = ?', Date.now() - 32 * DAY);
    await alarm(ws.id);
    expect(await workspaceSql(ws.id, 'SELECT COUNT(*) AS n FROM receipt')).toEqual([{ n: 0 }]);
  });
});

describe('invitations and the channels they lead into', () => {
  it('drop a channel their issuer stopped managing, also when they manage it again', async () => {
    const ws = await newWorkspace();
    // Not general: every member gets that one on joining, whatever the invitation says.
    const project = await channel(ws, 'project');
    const ada = await newMember(ws, 'Ada', { channels: [project] });
    await setRole(ws, ada.me.id, 'admin');
    const role = (value) => setChannelRole(ws.person, ws.id, project, ada.me.id, value);
    const issue = () => invite(ada.person, ws.id, { role: 'member', channels: [project] });
    const rooms = async (made) => {
      const person = await signup();
      expect((await join(person, ws.id, made.secret)).status).toBe(201);
      return (await channels(person, ws.id)).map((c) => [c.name, c.joined]);
    };
    await role('manager');
    const demoted = await issue();
    const left = await issue();
    // Demoted and promoted again; then out of the channel and back in as its manager, under a new grant.
    await role('member');
    await role('manager');
    expect(await rooms(demoted)).toEqual([['general', true], ['project', false]]);
    await removeFromChannel(ada.person, ws.id, project, 'me');
    await joinChannel(ada.person, ws.id, project);
    await role('manager');
    expect(await rooms(left)).toEqual([['general', true], ['project', false]]);
    expect(await rooms(await issue())).toEqual([['general', true], ['project', true]]);
  });
});

describe('leaving a workspace or deleting an account, and what is left behind', () => {
  it('fails an account deletion whose alarm cannot be set, and sets it again when the object starts with a list', async () => {
    const ws = await newWorkspace();
    const mila = await newMember(ws, 'Mila');
    const stub = await accountStub(mila.person.email);
    await runInDurableObject(stub, (instance, state) => {
      state.storage.setAlarm = () => Promise.reject(new Error('storage is unavailable'));
    });
    expect((await deleteAccount(mila.person)).status).toBe(500);
    // On the platform the tables and the alarm are one write, so a failure keeps both. Here only the alarm failed,
    // which leaves what the safeguard is for: a list of workspaces to tell and no alarm.
    const waiting = await runInDurableObject(stub, async (instance, state) => {
      delete state.storage.setAlarm;
      const rows = state.storage.sql.exec('SELECT COUNT(*) AS n FROM cleanup').one().n;
      return { rows, alarm: await state.storage.getAlarm() };
    });
    expect(waiting).toEqual({ rows: 1, alarm: null });
    // The object starts again on the same storage, as after any restart.
    const armed = await runInDurableObject(stub, async (instance, state) => {
      new instance.constructor(state, instance.env);
      await new Promise((resolve) => setTimeout(resolve, 50));
      return state.storage.getAlarm();
    });
    expect(armed).toBeGreaterThan(Date.now());
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const member = () => workspaceSql(ws.id, 'SELECT state FROM member WHERE id = ?', mila.me.id);
    expect(await until(async () => (await member())[0].state === 'deleted', 10000)).toBe(true);
  });
});

describe('sockets, sessions and allowances', () => {
  it('opens one socket for a ticket that arrives twice at once, and none for a session signed out since', async () => {
    const ws = await newWorkspace();
    const ticket = async (person) => (await api('POST', workspacePath(ws.id, '/socket-ticket'), { token: person.token })).body.ticket;
    const twice = await ticket(ws.person);
    const both = await Promise.all([1, 2].map(() => openSocket(ws.person, ws.id, { ticket: twice })));
    expect(both.map((socket) => socket.status).sort()).toEqual([101, 401]);
    both.find((socket) => socket.status === 101).socket.close(1000);
    const device = { name: 'Phone', platform: 'android' };
    const second = await call('POST', '/v1/login', { body: { email: ws.person.email, authKey: ws.person.authKey, device } });
    const phone = { token: second.body.token };
    const issued = await ticket(phone);
    // The desktop signs the phone out before the phone uses its ticket.
    const signedIn = second.body.account.devices.find((d) => d.current).id;
    expect((await call('DELETE', `/v1/devices/${signedIn}`, { token: ws.person.token })).status).toBe(204);
    expect((await openSocket(phone, ws.id, { ticket: issued })).status).toBe(401);
    // The refused ticket is spent, and the desktop's own still works.
    expect(await workspaceSql(ws.id, 'SELECT COUNT(*) AS n FROM ticket')).toEqual([{ n: 0 }]);
    const mine = await openSocket(ws.person, ws.id);
    expect(mine.status).toBe(101);
    mine.socket.close(1000);
  });

  it('answers a socket whose workspace was deleted while its session was checked as a missing workspace', async () => {
    const ws = await newWorkspace();
    await api('POST', workspacePath(ws.id, '/socket-ticket'), { token: ws.person.token });
    const status = await runInDurableObject(workspaceStub(ws.id), async (instance, state) => {
      const nonce = state.storage.sql.exec('SELECT nonce FROM ticket').one().nonce;
      // The account answers only once the workspace is gone.
      let answer;
      const held = new Promise((resolve) => (answer = resolve));
      const real = instance.env;
      const accounts = { idFromName: (name) => name, get: () => ({ session: () => held }) };
      instance.env = Object.assign(Object.create(real), { ACCOUNTS: accounts });
      try {
        const headers = { upgrade: 'websocket', 'x-ticket': nonce };
        const upgrade = instance.fetch(new Request('https://accounts.example/socket', { headers }));
        instance.present = false;
        await state.storage.deleteAll();
        answer(true);
        return (await upgrade).status;
      } finally {
        instance.env = real;
      }
    });
    expect(status).toBe(404);
  });
});

describe('account deletion, twice over', () => {
  const tables = (email) =>
    accountSql(email, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'");

  const memberState = async (ws, id) => (await workspaceSql(ws.id, 'SELECT state, name FROM member WHERE id = ?', id))[0];

  const deleted = (ws, id) => until(async () => (await memberState(ws, id)).state === 'deleted', 10000);

  async function strand(person, ws) {
    const incarnation = (await call('GET', '/v1/account', { token: person.token })).body.incarnation;
    const stub = await accountStub(person.email);
    await runInDurableObject(stub, async (instance, state) => {
      const sql = state.storage.sql;
      const gone = ['account', 'sessions', 'records', 'meta', 'booking', 'identity', 'workspaces'];
      for (const table of gone) sql.exec(`DROP TABLE IF EXISTS ${table}`);
      sql.exec(`CREATE TABLE cleanup (workspace TEXT NOT NULL, incarnation TEXT NOT NULL, createdAt INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace, incarnation))`);
      sql.exec('INSERT INTO cleanup VALUES (?, ?, ?, 0)', ws.id, incarnation, Date.now());
      instance.present = false;
      instance.identity = null;
      await state.storage.setAlarm(Date.now() + 60 * 60 * 1000);
    });
    return stub;
  }

  it.each([['used none', false], ['joined it as well', true]])(
    'still tells the workspace about the first account when a second that %s is deleted before it heard',
    async (_, joins) => {
      const ws = await newWorkspace();
      const mila = await newMember(ws, 'Mila', { channels: [ws.general] });
      const stub = await strand(mila.person, ws);
      const again = await signup({ email: mila.person.email });
      if (joins) {
        const joined = await join(again, ws.id, (await invite(ws.person, ws.id)).secret, 'Mila II');
        expect(joined.status).toBe(201);
        // The workspace now has both: the first still looks active, because nobody told it yet.
        expect((await memberState(ws, mila.me.id)).state).toBe('active');
        again.me = joined.body.me;
      }
      expect((await deleteAccount(again)).status).toBe(204);
      if (joins) expect(await deleted(ws, again.me.id)).toBe(true);
      expect(await deleted(ws, mila.me.id)).toBe(true);
      expect(await until(async () => (await tables(mila.person.email)).length === 0, 10000)).toBe(true);
      expect(await runInDurableObject(stub, (instance, state) => state.storage.getAlarm())).toBeNull();
    }
  );

  it('does not make a workspace for an account that was deleted while it was being made', async () => {
    const id = 'w_raceRaceRaceRaceRaceRA';
    const stub = workspaceStub(id);
    // The account's deletion reaches the workspace-to-be first; anyone else's workspace is made as usual.
    expect(await runInDurableObject(stub, (instance) => instance.retire('gone-incarnation'))).toBe(true);
    const who = { incarnation: 'gone-incarnation', class: 'full', session: 's', name: 'a'.repeat(43), ref: 'r' };
    const create = (incarnation, name) =>
      runInDurableObject(stub, (instance) => instance.create({ ...who, incarnation }, { id, name, displayName: 'P' }));
    expect((await create('gone-incarnation', 'Late')).status).toBe(401);
    expect(await runInDurableObject(stub, (instance) => instance.present)).toBe(false);
    expect((await create('alive', 'Fine')).status).toBe(201);
    await runDurableObjectAlarm(stub);
  });
});

describe('direct messages and deleting a workspace, in an awkward order', () => {
  it('never leaves an open DM between two people when a start and a block cross', async () => {
    const ws = await newWorkspace();
    const people = [];
    for (const name of ['Mila', 'Tess', 'Una']) people.push(await newMember(ws, name));
    // Each person starts a DM with the owner while the owner blocks them, and the other way round.
    await Promise.all(
      people.flatMap((person, i) =>
        i % 2 === 0
          ? [startDm(person.person, ws.id, [ws.me.id]), block(ws.person, ws.id, person.me.id)]
          : [startDm(ws.person, ws.id, [person.me.id]), block(person.person, ws.id, ws.me.id)]
      )
    );
    expect(await workspaceSql(ws.id, 'SELECT COUNT(*) AS n FROM block')).toEqual([{ n: 3 }]);
    const blockedOpen = `SELECT COUNT(*) AS n FROM conversation c JOIN block b
      WHERE c.kind = 'dm' AND c.archivedAt IS NULL
        AND (',' || c.dmSet || ',') LIKE ('%,' || b.blocker || ',%')
        AND (',' || c.dmSet || ',') LIKE ('%,' || b.blocked || ',%')`;
    expect(await workspaceSql(ws.id, blockedOpen)).toEqual([{ n: 0 }]);
  });

  it('lets a delete and a join at once end one way or the other, never both', async () => {
    for (let round = 0; round < 3; round++) {
      const ws = await newWorkspace();
      const { secret } = await invite(ws.person, ws.id);
      const joiner = await signup();
      const remove = api('DELETE', workspacePath(ws.id), { token: ws.person.token });
      const [deleted, joined] = await Promise.all([remove, join(joiner, ws.id, secret)]);
      const mine = (await api('GET', '/v1/workspaces', { token: joiner.token })).body.workspaces;
      if (joined.status === 201) {
        // The join won: the workspace stays, with its new member.
        expect(deleted).toMatchObject({ status: 409, body: { error: 'members_remain' } });
        expect(mine.map((w) => w.id)).toEqual([ws.id]);
      } else {
        expect([deleted.status, joined.status, joined.body.scope]).toEqual([204, 404, 'workspace']);
        expect(mine).toEqual([]);
      }
    }
  }, 30000);
});

describe('Wake delivery', () => {
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const path = (id, rest = '') => `/v1/workspaces/${id}${rest}`;
  const as = (who, method, id, rest = '', body) => api(method, path(id, rest), { token: (who.person ?? who).token, body });

  async function quiet(...sockets) {
    await pause(600);
    for (const socket of sockets) socket.frames.length = 0;
  }

  describe('wake sockets', () => {
    it('wake the devices of everyone in a conversation with a frame that says nothing, at most twice a second', async () => {
      const ws = await newWorkspace();
      const mila = await newMember(ws, 'Mila', { channels: [ws.general] });
      const board = (await as(ws, 'POST', ws.id, '/channels', { name: 'board', visibility: 'private' })).body.channel.id;
      // A ticket in a header, or as a subprotocol from a client that can't set one, which the answer then names.
      const byHeader = await openSocket(mila.person, ws.id);
      const byProtocol = await openSocket(mila.person, ws.id, { via: 'protocol' });
      expect([byHeader.status, byProtocol.status]).toEqual([101, 101]);
      expect(byHeader.response.headers.get('sec-websocket-protocol')).toBeNull();
      expect(byProtocol.response.headers.get('sec-websocket-protocol')).toBe('rukoo.workspace.v1');
      await quiet(byHeader, byProtocol);
      await post(ws.person, ws.id, board, 'between us');
      await as(ws, 'PATCH', ws.id, `/channels/${board}`, { name: 'board 2' });
      await pause(700);
      expect([...byHeader.frames, ...byProtocol.frames]).toEqual([]);
      const sent = await post(ws.person, ws.id, ws.general, 'are you there?');
      for (const socket of [byHeader, byProtocol]) {
        expect(await until(() => socket.frames.length > 0)).toBe(true);
        expect(socket.frames[0]).toBe('{"t":"wake"}');
      }
      expect((await sync(mila.person, ws.id)).rooms.get(ws.general)).toMatchObject({ head: sent.body.seq, unread: 1 });
      // A busy channel: the first wake comes at once and the rest fold into one at the end of the window.
      await quiet(byHeader);
      for (let i = 0; i < 6; i++) await post(ws.person, ws.id, ws.general, `burst ${i}`);
      await pause(900);
      expect(byHeader.frames.length).toBeGreaterThanOrEqual(1);
      expect(byHeader.frames.length).toBeLessThanOrEqual(3);
      expect((await sync(mila.person, ws.id)).rooms.get(ws.general).unread).toBe(7);
      for (const socket of [byHeader, byProtocol]) socket.socket.close(1000);
    }, 20000);
  });
});
