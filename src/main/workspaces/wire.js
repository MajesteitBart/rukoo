'use strict';
// Team chat protocol entry point, invitation links, operation IDs and cached row projections.
const crypto = require('crypto');
const responses = require('./wire-responses');
const { input, ARGS, checkArgs } = require('./wire-input');
const types = require('./wire-types');
const { WORKSPACE_ID, SECRET, ChatError, isObject } = types, pick = (...names) => Object.fromEntries(names.map((n) => [n, types[n]]));
const LINK_QUOTES = '‘’‚“”„«»‹›'; // like a full stop or a bracket, these can't end (or start) a link; IDs never end in one
const LINK_CLOSING = new RegExp(`[.,;:!?)\\]}>'"${LINK_QUOTES}]+$`), LINK_OPENING = new RegExp(`^[(\\[{<'"${LINK_QUOTES}]+`);
const LINK_WITHOUT_SCHEME = /^[A-Za-z0-9.-]+(:[0-9]+)?(\/\S*)?\/join#\S*$/; // <host>[:<port>][/<path>]/join#<fragment>
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'], urlOf = (text) => { try { return new URL(text); } catch (_) { return null; } };
const webOrLocal = (url) => url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname));
const hostOf = (server) => urlOf(server)?.host ?? String(server);
// Contract 3.2 step 1: the first http(s) URL up to white space, else the first link word without its scheme.
function linkInText(text) {
  const trimmed = text.trim(), found = /https?:\/\/\S+/.exec(trimmed);
  if (found) return found[0].replace(LINK_CLOSING, '');
  for (const word of trimmed.split(/\s+/)) {
    const bare = word.replace(LINK_OPENING, '').replace(LINK_CLOSING, '');
    if (LINK_WITHOUT_SCHEME.test(bare)) return `https://${bare}`;
  }
  return null;
}
// An invitation link in pasted text (contract 3.2). server: the addresses of the own server (sameServers()), configured one first.
function parseInviteLink(text, server = null) {
  const bad = () => new ChatError('bad_link');
  const found = typeof text === 'string' ? linkInText(text) : null, url = found && urlOf(found);
  if (!url || !webOrLocal(url) || url.username || url.password || !url.pathname.endsWith('/join')) throw bad();
  const pairs = url.hash.replace(/^#/, '').split('&');
  if (pairs.length !== 2) throw bad();
  const fragment = {};
  for (const pair of pairs) {
    const eq = pair.indexOf('='), key = pair.slice(0, eq);
    if (eq < 0 || (key !== 'w' && key !== 'i') || Object.hasOwn(fragment, key)) throw bad();
    fragment[key] = pair.slice(eq + 1);
  }
  if (!WORKSPACE_ID.test(fragment.w || '') || !SECRET.test(fragment.i || '')) throw bad();
  const linkServer = url.origin + url.pathname.slice(0, -'/join'.length).replace(/\/+$/, '');
  const accepted = server === null || server === undefined ? null : [].concat(server).filter((s) => typeof s === 'string' && s);
  if (accepted && !accepted.includes(linkServer)) throw new ChatError('other_server', { host: url.host, own: hostOf(accepted[0] || '') });
  return { server: linkServer, workspace: fragment.w, secret: fragment.i };
}
// rukoo.io was rukoo-account.bvdm.ai. Fixed here, so no server's /v1/info can claim rukoo.io links (Android: InviteLink.SAME_SERVERS).
const SAME_SERVERS = Object.freeze([Object.freeze(['https://rukoo.io', 'https://rukoo-account.bvdm.ai'])]);
function homeOf(info) {
  const home = info && info.workspace && typeof info.workspace === 'object' && info.workspace.home;
  const origin = home && typeof home === 'object' ? home.origin : null;
  if (typeof origin !== 'string' || !origin || origin.length > 2000) return null;
  const url = urlOf(origin);
  return !url || !webOrLocal(url) || url.username || url.password ? null : url.origin;
}
function sameServers(server) {
  if (typeof server !== 'string' || !server) return [];
  const group = SAME_SERVERS.find((g) => g.includes(server));
  return group ? [server, ...group.filter((s) => s !== server)] : [server];
}
function inviteServer(server, info = null) {
  const home = homeOf(info);
  return home && sameServers(server).includes(home) ? home : server;
}
// A sign-up's invite field (contract 3.3); a link to another server throws other_server: sent as a code, its secret would leak.
function splitInvite(text, servers) {
  const raw = typeof text === 'string' ? text : '';
  let found = null;
  try { found = parseInviteLink(raw, servers); } catch (err) { if (err && err.code === 'other_server') throw err; found = null; }
  if (!found) return { invite: raw, workspaceInvite: null, link: null };
  return { invite: '', workspaceInvite: { workspace: found.workspace, invite: found.secret }, link: inviteLink(found.server, found.workspace, found.secret) };
}
function inviteLink(server, workspace, secret) {
  if (typeof server !== 'string' || !/^https?:\/\//.test(server)) throw new ChatError('invalid', { field: 'server' });
  if (!WORKSPACE_ID.test(workspace)) throw new ChatError('invalid', { field: 'workspace' });
  if (!SECRET.test(secret)) throw new ChatError('invalid', { field: 'secret' });
  return `${server.replace(/\/+$/, '')}/join#w=${workspace}&i=${secret}`;
}
function uuidv7(ms, random10 = crypto.randomBytes(10)) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 0xffffffffffff) throw new RangeError('uuidv7 needs a 48-bit millisecond time');
  const r = Buffer.from(random10);
  if (r.length !== 10) throw new RangeError('uuidv7 needs 10 random bytes');
  const b = Buffer.alloc(16);
  b.writeUIntBE(ms, 0, 6); r.copy(b, 9, 3, 10);
  [b[6], b[7], b[8]] = [0x70 | (r[0] & 0x0f), r[1], 0x80 | (r[2] & 0x3f)];
  return b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}
const localId = () => crypto.randomBytes(16).toString('base64url'); // the renderer's handle of an unsent message
const parseJson = (text, fallback) => { try { return text === null || text === undefined ? fallback : JSON.parse(text); } catch (_) { return fallback; } };
// trigger, depth and origin: an agent's reply, the message it answers, its depth and who started the chain.
const DATA_FIELDS = ['name', 'visibility', 'member', 'members', 'target', 'targetSeq', 'emoji', 'trigger', 'depth', 'origin'];
const asList = (v) => (Array.isArray(v) ? v : []), jsonList = (text) => asList(parseJson(text, [])); // [] for NULL or anything that isn't a list
function toRenderer(row) {
  const raw = parseJson(row.data, {}), data = {};
  for (const key of DATA_FIELDS) if (isObject(raw) && raw[key] !== undefined) data[key] = raw[key];
  const mentions = parseJson(row.mentions, []), rich = row.kind === 'message.posted' && !row.redacted;
  return { seq: row.seq, id: row.id, kind: row.kind, actor: row.actor, at: row.at, root: row.root ?? null, text: row.redacted ? null : row.text ?? null,
    mentions: row.redacted || !Array.isArray(mentions) ? [] : mentions, redacted: Boolean(row.redacted), data,
    attachments: rich ? jsonList(row.attachments) : [], previews: rich ? jsonList(row.previews) : [], reactions: rich ? jsonList(row.reactions) : [] };
}
function toRoom(row) {
  const dm = row.kind === 'dm', muted = Boolean(row.muted);
  return { id: row.id, kind: row.kind, name: dm ? null : row.name ?? null, visibility: row.visibility, archived: Boolean(row.archived),
    closedReason: row.closedReason ?? null, participants: dm ? parseJson(row.participants, []) : null, startedBy: row.startedBy ?? null,
    role: row.role, members: row.members, agents: row.agents ?? 0, head: row.head, floor: row.floor, lastAt: row.lastAt ?? null, read: row.readLocal,
    unread: row.unread, mentions: row.mentions, attention: muted ? 0 : dm ? row.unread : row.mentions, muted, hasCache: row.lo !== null && row.lo !== undefined,
    readMark: row.readMark ?? 0, readingPaused: Boolean(row.readPaused) };
}
const toPending = (row, { waiting = false } = {}) => ({ local: row.local, ws: row.ws, conversation: row.room, root: row.root ?? null, text: row.text,
  mentions: parseJson(row.mentions, []), attachments: jsonList(row.attachments), state: waiting && row.state === 'queued' ? 'waiting' : row.state,
  reason: row.reason ?? null, nextAt: row.nextAt, createdAt: row.createdAt });
module.exports = { ...pick('ChatError', 'chatError', 'errorKey', 'isInternal', 'mentionRule', 'checkMentions'), parseInviteLink, inviteLink, homeOf,
  sameServers, inviteServer, splitInvite, SAME_SERVERS, uuidv7, localId, ...responses, toRenderer, toRoom, toPending, jsonList, input, ARGS, checkArgs,
  patterns: pick('WORKSPACE_ID', 'CONVERSATION_ID', 'MEMBER_ID', 'EVENT_ID', 'GRANT_ID', 'INVITE_ID', 'FILE_ID', 'LOCAL_ID', 'SECRET', 'GENERATION', 'CURSOR',
    'UUID_V7', 'SHA256', 'RGI_EMOJI', 'MIME', 'AGENT_KEY'), AGENT_ANSWERS: types.AGENT_ANSWERS,
  limits: pick('AGENT_CHOSEN', 'NAME_LENGTH', 'TEXT_BYTES', 'MENTIONS_MAX', 'DRAFT_BYTES', 'DRAFT_MENTIONS', 'LINK_LENGTH', 'INVITE_CHANNELS', 'INVITE_EXPIRY',
    'DM_OTHERS', 'BADGE_CAP', 'ATTACHMENTS_MAX', 'PREVIEWS_MAX', 'REACTIONS_MAX', 'EMOJI_BYTES', 'FILE_NAME', 'FILE_TYPE') };
