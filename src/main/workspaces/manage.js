'use strict';
// Workspaces, invitations, members, channels, DMs, blocks and agents (the Manage rows of team chat contract 4.4).
// Previewing and joining use svc.call(null, …), so a wrong secret's 404 can't remove a workspace the person is in.
const fs = require('fs');
const path = require('path');
const wire = require('./wire');
const sync = require('./sync');
const { ChatError } = wire;
// The longest an invitation lasts.
const PENDING_MAX = 7 * 24 * 60 * 60 * 1000;
const FAILS_FOR_GOOD = new Set(['invite_gone', 'not_found', 'bad_link', 'other_server']);
const isGone = (err, scope) => Boolean(err && err.code === 'not_found' && err.scope === scope);
const isPlainGone = (err) => err && err.code === 'not_found' && !err.scope;
const noWorkspace = () => new ChatError('not_found', { scope: 'workspace' });
const begin = (m, ws) => { const epoch = m.svc.epoch; m.row(ws); return epoch; };

function roomOfFeed(dm) {
  return wire.toRoom({
    id: dm.conversation, kind: dm.kind, name: dm.name, visibility: dm.visibility, archived: dm.archived ? 1 : 0, closedReason: dm.closedReason,
    participants: JSON.stringify(dm.participants || []), startedBy: dm.startedBy, role: dm.role, members: dm.members, agents: dm.agents ?? 0,
    head: dm.head, floor: dm.floor, lastAt: dm.lastAt, readLocal: dm.read, unread: dm.unread, mentions: dm.mentions, muted: 0, lo: null
  });
}
const METHOD_NAMES = ['createWorkspace', 'previewInvite', 'join', 'takePendingJoin', 'dropPendingJoin', 'checkLink', 'leaveWorkspace',
  'deleteWorkspace', 'setMyName', 'setRole', 'removeMember', 'invites', 'createInvite', 'withdrawInvite', 'createChannel', 'renameChannel',
  'archiveChannel', 'joinChannel', 'addToChannel', 'setChannelRole', 'removeFromChannel', 'leaveChannel', 'startDm', 'leaveDm', 'block',
  'unblock', 'agents', 'createAgent', 'updateAgent', 'newAgentKey', 'removeAgent'];

class Manage {
  // chatCreateWorkspace is answered by createWorkspace, and so on; wire.checkArgs checked the arguments.
  static METHODS = Object.fromEntries(METHOD_NAMES.map((m) => [`chat${m[0].toUpperCase()}${m.slice(1)}`, (svc, ...args) => svc.manage[m](...args)]));
  constructor(svc) {
    this.svc = svc;
    this.pending = null;
    this.offered = false;
    this.loaded = false;
  }
  file() { return path.join(this.svc.dataDir, 'chat-join.json'); }
  load() {
    if (this.loaded) return;
    this.loaded = true;
    if (this.svc.keepJoin === false) return;
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(this.file(), 'utf8')); } catch (_) { saved = null; }
    if (saved && typeof saved.link === 'string' && typeof saved.tag === 'string' && Number.isSafeInteger(saved.at)) {
      this.pending = { link: saved.link, tag: saved.tag, at: saved.at };
    }
  }
  save() {
    if (this.svc.keepJoin === false) return;
    try {
      if (!this.pending) return void fs.rmSync(this.file(), { force: true });
      fs.mkdirSync(path.dirname(this.file()), { recursive: true });
      const tmp = `${this.file()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.pending));
      fs.renameSync(tmp, this.file());
    } catch (err) { this.svc.hookFailed(err); }
  }
  forget() {
    this.load();
    const had = Boolean(this.pending);
    this.pending = null;
    this.offered = false;
    if (had || (this.svc.keepJoin !== false && fs.existsSync(this.file()))) this.save();
    if (had) this.svc.stateChanged();
  }
  current() {
    this.load();
    const p = this.pending;
    if (!p || !this.svc.signedIn || p.tag !== this.svc.account.sessionTag) return null;
    const age = this.svc.now() - p.at;
    if (age > PENDING_MAX || age < -PENDING_MAX) { this.forget(); return null; }
    return p;
  }
  splitInvite(text) { return wire.splitInvite(text, this.servers()); }
  rememberJoin(link) {
    let found = null;
    try { found = wire.parseInviteLink(link, this.servers()); } catch (_) { found = null; }
    const tag = this.svc.account.sessionTag;
    if (!found || !tag) return;
    this.loaded = true;
    this.pending = { link: wire.inviteLink(found.server, found.workspace, found.secret), tag, at: this.svc.now() };
    this.offered = false;
    this.save();
    this.svc.stateChanged();
  }
  pendingJoin() { return Boolean(this.current() && !this.offered && this.svc.store); }
  onSignedIn() { this.load(); if (this.pending && this.pending.tag !== this.svc.account.sessionTag) this.forget(); }
  onSignedOut() { this.forget(); }
  takePendingJoin() {
    const p = this.current();
    if (!p || this.offered || !this.svc.store) return null;
    this.offered = true;
    this.svc.stateChanged();
    return { link: p.link };
  }
  dropPendingJoin() { this.forget(); return true; }
  settled(secret) {
    const p = this.current();
    if (!p) return;
    let same = true;
    try { same = wire.parseInviteLink(p.link).secret === secret; } catch (_) {}
    if (same) this.forget();
  }
  server() {
    const status = this.svc.account && typeof this.svc.account.status === 'function' ? this.svc.account.status() : null;
    return (status && status.server) || this.svc.server || null;
  }
  servers() { return wire.sameServers(this.server()); }
  parse(text) { return wire.parseInviteLink(text, this.servers()); }
  checkLink(text) {
    const link = this.parse(text);
    let host = '';
    try { host = new URL(link.server).host; } catch (_) { host = ''; }
    return { link: wire.inviteLink(link.server, link.workspace, link.secret), host };
  }
  row(ws) { const row = this.svc.store && this.svc.store.getWs(ws); if (!row) throw noWorkspace(); return row; }
  write(ws, method, route, body, opts = {}) { return this.svc.call(ws, method, route, body, { retry: true, ...opts }); }
  async confirm(epoch, ws, wait = false) {
    const done = this.svc.sync(ws, 'write');
    if (!wait) return;
    await done;
    this.svc.guard(epoch);
  }
  adopt(epoch, answer, t0, t1) {
    const svc = this.svc;
    svc.guard(epoch);
    const { workspace, me } = answer;
    const known = svc.store.getWs(workspace.id);
    svc.store.insertWs({ id: workspace.id, name: workspace.name, role: me.role });
    if (!known || !known.generation) sync.restore(svc, workspace.id, answer, { t0, t1 });
    svc.stateChanged();
    return workspace.id;
  }
  async arrive(epoch, ws) {
    const svc = this.svc;
    try { await svc.list(); } catch (err) { if (svc.isStale(err)) throw err; }
    svc.guard(epoch);
    if (!svc.store.getWs(ws)) throw noWorkspace();
    svc.select(ws);
    await this.confirm(epoch, ws, true);
  }
  async gone(epoch, ws, reason) {
    const svc = this.svc;
    svc.guard(epoch);
    svc.removeWorkspace(ws, reason);
    try { await svc.list(); } catch (err) { if (svc.isStale(err)) throw err; }
    return true;
  }
  updateMember(ws, member) {
    const store = this.svc.store;
    store.tx(() => {
      store.run('UPDATE member SET name = ?, role = ?, state = ? WHERE ws = ? AND id = ?', member.name, member.role, member.state, ws, member.id);
      const row = store.getWs(ws);
      if (row && row.me === member.id) {
        const crossed = (row.role === 'guest') !== (member.role === 'guest');
        store.updateWs(ws, { myName: member.name, role: member.role, ...(crossed ? { channelsStale: 1 } : {}) });
      }
    });
    this.svc.emitChat({ kind: 'directory', ws });
    this.svc.stateChanged();
  }
  putChannel(ws, channel) {
    const store = this.svc.store;
    if (!store.getWs(ws)) return;
    store.run(
      `INSERT INTO channel (ws, id, name, visibility, archived, joined, role, members) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (ws, id) DO UPDATE SET name = excluded.name, visibility = excluded.visibility, archived = excluded.archived,
         joined = excluded.joined, role = excluded.role, members = excluded.members`,
      ws, channel.id, channel.name, channel.visibility, channel.archived ? 1 : 0, channel.joined ? 1 : 0, channel.role ?? null, channel.members
    );
    this.svc.emitChat({ kind: 'directory', ws });
  }
  async createWorkspace({ name, displayName }) {
    const svc = this.svc;
    const epoch = svc.epoch;
    const t0 = svc.now();
    const answer = wire.checkWorkspace(await svc.call(null, 'POST', '/v1/workspaces', { name, displayName }, { retry: true }));
    const t1 = svc.now();
    const ws = this.adopt(epoch, answer, t0, t1);
    await this.arrive(epoch, ws);
    return { ws };
  }
  async previewInvite(text) {
    const svc = this.svc;
    const epoch = svc.epoch;
    let link;
    try { link = this.parse(text); } catch (err) {
      const p = this.current();
      if (p && typeof text === 'string' && text.trim() === p.link) this.forget();
      throw err;
    }
    const cleaned = wire.inviteLink(link.server, link.workspace, link.secret);
    const already = Boolean(svc.store.getWs(link.workspace));
    try {
      const route = `/v1/workspaces/${link.workspace}/invites/preview`;
      const preview = wire.checkPreview(await svc.call(null, 'POST', route, { invite: link.secret }, { retry: true }));
      svc.guard(epoch);
      if (preview.workspace.id !== link.workspace) throw new ChatError('server', { where: 'preview.workspace.id' });
      const isIn = already || Boolean(svc.store.getWs(link.workspace));
      if (isIn) this.settled(link.secret);
      return { ...preview, already: isIn, link: cleaned };
    } catch (err) {
      if (!svc.isStale(err) && err && FAILS_FOR_GOOD.has(err.code) && err.scope !== 'conversation') this.settled(link.secret);
      if (svc.isStale(err) || !already) throw err;
      svc.guard(epoch);
      const row = svc.store.getWs(link.workspace);
      if (!row) throw err;
      const channels = svc.store.listRooms(link.workspace).filter((r) => r.kind === 'channel' && !r.archived).length;
      const role = row.role === 'guest' ? 'guest' : 'member';
      return { workspace: { id: row.id, name: row.name }, role, channels, issuer: { name: '' }, expiresAt: null, already: true, link: cleaned };
    }
  }
  async join({ link: text, name }) {
    const svc = this.svc;
    const epoch = svc.epoch;
    const link = this.parse(text);
    const already = Boolean(svc.store.getWs(link.workspace));
    const t0 = svc.now();
    const answer = wire.checkWorkspace(await svc.call(null, 'POST', `/v1/workspaces/${link.workspace}/join`, { invite: link.secret, name }, { retry: true }));
    const t1 = svc.now();
    if (answer.workspace.id !== link.workspace) throw new ChatError('server', { where: 'workspace.workspace.id' });
    const ws = this.adopt(epoch, answer, t0, t1);
    this.settled(link.secret);
    await this.arrive(epoch, ws);
    return { ws, already };
  }
  async leaveWorkspace(ws) { return this.leaveOrDelete(ws, '/members/me', 'left'); }
  async deleteWorkspace(ws) { return this.leaveOrDelete(ws, '', 'deleted'); }
  async leaveOrDelete(ws, path, reason) {
    const epoch = begin(this, ws);
    try { await this.write(ws, 'DELETE', path, undefined, { goneReason: reason }); } catch (err) { if (!isGone(err, 'workspace')) throw err; }
    return this.gone(epoch, ws, reason);
  }
  async setMyName(ws, name) {
    const epoch = begin(this, ws);
    const { me } = wire.checkMe(await this.write(ws, 'PATCH', '/members/me', { name }));
    this.svc.guard(epoch);
    this.updateMember(ws, me);
    this.confirm(epoch, ws);
    return { me };
  }
  async setRole(ws, member, role) {
    const epoch = begin(this, ws);
    const answer = wire.checkMemberAnswer(await this.write(ws, 'PATCH', `/members/${member}`, { role }));
    this.svc.guard(epoch);
    this.updateMember(ws, answer.member);
    await this.confirm(epoch, ws, answer.member.id === this.row(ws).me);
    return { member: answer.member };
  }
  async removeMember(ws, member) {
    const svc = this.svc;
    const epoch = svc.epoch;
    if (member === this.row(ws).me) return this.leaveWorkspace(ws);
    try { await this.write(ws, 'DELETE', `/members/${member}`); } catch (err) { if (!isPlainGone(err)) throw err; }
    svc.guard(epoch);
    svc.store.updateWs(ws, { membersStale: 1 });
    this.confirm(epoch, ws);
    return true;
  }
  async invites(ws) { this.row(ws); return { invites: wire.checkInvites(await this.svc.call(ws, 'GET', '/invites')).invites }; }
  async createInvite(ws, { role, channels, expiresIn }) {
    const svc = this.svc;
    const epoch = begin(this, ws);
    const made = wire.checkInvite(await this.write(ws, 'POST', '/invites', { role, channels, expiresIn }));
    svc.guard(epoch);
    this.confirm(epoch, ws);
    return { invite: made.invite, link: wire.inviteLink(wire.inviteServer(svc.server, svc.info), ws, made.secret) };
  }
  async withdrawInvite(ws, invite) {
    const epoch = begin(this, ws);
    await this.write(ws, 'DELETE', `/invites/${invite}`);
    this.svc.guard(epoch);
    this.confirm(epoch, ws);
    return true;
  }
  async createChannel(ws, { name, visibility }) { return this.changeChannel(ws, 'POST', '/channels', { name, visibility }); }
  async renameChannel(ws, c, name) { return this.changeChannel(ws, 'PATCH', `/channels/${c}`, { name }); }
  async archiveChannel(ws, c) { return this.changeChannel(ws, 'PATCH', `/channels/${c}`, { archived: true }); }
  async joinChannel(ws, c) { return this.changeChannel(ws, 'POST', `/channels/${c}/join`); }
  async changeChannel(ws, method, route, body) {
    const epoch = begin(this, ws);
    const { channel } = wire.checkChannel(await this.write(ws, method, route, body));
    this.svc.guard(epoch);
    this.putChannel(ws, channel);
    await this.confirm(epoch, ws, true);
    return { channel };
  }
  async addToChannel(ws, c, member) {
    const epoch = begin(this, ws);
    const answer = wire.checkRoomMember(await this.write(ws, 'POST', `/channels/${c}/members`, { member }));
    this.svc.guard(epoch);
    this.confirm(epoch, ws);
    return answer;
  }
  async setChannelRole(ws, c, member, role) {
    const epoch = this.svc.epoch;
    const row = this.row(ws);
    const answer = wire.checkRoomMember(await this.write(ws, 'PATCH', `/channels/${c}/members/${member}`, { role }));
    this.svc.guard(epoch);
    await this.confirm(epoch, ws, member === row.me);
    return answer;
  }
  async removeFromChannel(ws, c, member) {
    const epoch = this.svc.epoch;
    if (member === this.row(ws).me) return this.leaveChannel(ws, c, null);
    await this.write(ws, 'DELETE', `/channels/${c}/members/${member}`);
    this.svc.guard(epoch);
    this.confirm(epoch, ws);
    return true;
  }
  async leaveChannel(ws, c, successor) {
    const query = successor ? `?successor=${successor}` : '';
    return this.leaveRoom(ws, 'DELETE', `/channels/${c}/members/me${query}`);
  }
  async startDm(ws, members) {
    const svc = this.svc;
    const epoch = svc.epoch;
    const before = this.row(ws);
    const rev = svc.revision(ws);
    let answer;
    for (let attempt = 0; ; attempt++) {
      try { answer = wire.checkDm(await this.write(ws, 'POST', '/dms', { members })); break; } catch (err) {
        // The server finds the same DM through its set, so a lost answer is safe to send once more.
        if (attempt === 0 && err && err.code === 'network') continue;
        throw err;
      }
    }
    svc.guard(epoch);
    const { dm } = answer;
    const store = svc.store;
    const row = store.getWs(ws);
    // The room goes into the cache at once only when the cache didn't move while the POST was on its way.
    const unmoved = Boolean(row && svc.revision(ws) === rev && row.state === 'ok' && !before.passing && !row.passing &&
      row.cursor === before.cursor && row.generation === before.generation);
    let outcome = null;
    if (unmoved) {
      store.tx(() => { if (store.upsertRoom(ws, dm).grantChanged) svc.bumpRevision(ws); sync.recount(store, ws, dm.conversation); });
      svc.roomsChanged(ws, [dm.conversation]);
      this.confirm(epoch, ws);
    } else { outcome = await svc.sync(ws, 'write'); svc.guard(epoch); }
    const cached = svc.store.getRoom(ws, dm.conversation);
    if (cached) return { room: wire.toRoom(cached) };
    const after = svc.store.getWs(ws);
    const complete = outcome && !outcome.error && !outcome.skipped && !outcome.stale && !outcome.more;
    if (complete && after && !after.passing) throw new ChatError('not_found', { scope: 'conversation' });
    return { room: roomOfFeed(dm) };
  }
  async leaveDm(ws, c) { return this.leaveRoom(ws, 'POST', `/dms/${c}/leave`); }
  async leaveRoom(ws, method, route) {
    const epoch = begin(this, ws);
    try { await this.write(ws, method, route); } catch (err) { if (!isGone(err, 'conversation')) throw err; }
    this.svc.guard(epoch);
    await this.confirm(epoch, ws, true);
    return true;
  }
  async block(ws, member) {
    const svc = this.svc;
    const epoch = begin(this, ws);
    const answer = await this.write(ws, 'POST', '/blocks', { member });
    const block = wire.checkBlock(answer && answer.block, 'block.block');
    svc.guard(epoch);
    svc.store.run('INSERT INTO block (ws, member, at) VALUES (?, ?, ?) ON CONFLICT (ws, member) DO UPDATE SET at = excluded.at', ws, block.member, block.at);
    return this.afterBlocks(epoch, ws);
  }
  async unblock(ws, member) {
    const svc = this.svc;
    const epoch = begin(this, ws);
    await this.write(ws, 'DELETE', `/blocks/${member}`);
    svc.guard(epoch);
    svc.store.run('DELETE FROM block WHERE ws = ? AND member = ?', ws, member);
    return this.afterBlocks(epoch, ws);
  }
  async agents(ws) { this.row(ws); return { agents: wire.checkAgents(await this.svc.call(ws, 'GET', '/agents')).agents }; }
  async createAgent(ws, { name, answers, members, agents }) {
    const epoch = begin(this, ws);
    const body = { name, answers, agents, ...(answers === 'members' ? { members } : {}) };
    const made = wire.checkAgentAnswer(await this.write(ws, 'POST', '/agents', body), { key: true });
    await this.agentChanged(epoch, ws);
    return made;
  }
  async updateAgent(ws, agent, patch) {
    const epoch = begin(this, ws);
    const answer = wire.checkAgentAnswer(await this.write(ws, 'PATCH', `/agents/${agent}`, patch));
    await this.agentChanged(epoch, ws);
    return answer;
  }
  async newAgentKey(ws, agent) {
    const epoch = begin(this, ws);
    const made = wire.checkAgentAnswer(await this.write(ws, 'POST', `/agents/${agent}/key`), { key: true });
    this.svc.guard(epoch);
    return made;
  }
  async removeAgent(ws, agent) {
    const epoch = begin(this, ws);
    try { await this.write(ws, 'DELETE', `/agents/${agent}`); } catch (err) { if (!isPlainGone(err)) throw err; }
    await this.agentChanged(epoch, ws);
    return true;
  }
  async agentChanged(epoch, ws) {
    const svc = this.svc;
    svc.guard(epoch);
    if (!svc.store.getWs(ws)) return;
    svc.store.updateWs(ws, { membersStale: 1 });
    await this.confirm(epoch, ws, true);
  }
  async afterBlocks(epoch, ws) {
    const svc = this.svc;
    let replaced = false;
    try { replaced = await svc.refreshDirectory(ws, { blocks: true }); } catch (err) { if (svc.isStale(err)) throw err; }
    svc.guard(epoch);
    if (!replaced) svc.emitChat({ kind: 'directory', ws });
    await this.confirm(epoch, ws, true);
    return { blocks: svc.store.listBlocks(ws) };
  }
}
module.exports = { Manage };
