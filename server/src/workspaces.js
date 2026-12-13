// @ts-check
// Team chat's routes, /v1/workspaces and below (WORKSPACES.md, Gate 1 routes). Shapes are checked here; the
// workspace's Durable Object (workspace.js) decides who may do what. Making and listing workspaces span objects.

import { fromBase64url, hmac, randomBytes, sameBytes, sha256, toBase64url, utf8 } from './bytes.js';
import * as config from './config.js';
import { downloadable, fileRoute, filesOff, needFiles, reserved } from './files.js';
import { json, send } from './http.js';
import { HttpError, bool, given, integer, invalid, readJson } from './input.js';
import { pushKey } from './webpush.js';
import { schedulePreviews } from './previews.js';

// The wire versions this server speaks. A client names the one it uses in Rukoo-Workspace-Version; none means 1.
// A reader of version 2 takes a message with files and no text; one of version 1 gets the files' names as its text.
export const VERSIONS = [1, 2];
const PROTOCOL = 'rukoo.workspace.v1';
const TICKET_PREFIX = 'rukoo.ticket.';

const TOKEN = /^Bearer ([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]{43}$/i;
// An agent's key: "rka_", the 22 characters of its member id after "u_", a dot and 43 characters of secret. Workspace
// routes take it; the account routes never do, as their TOKEN wants a name of 43 characters.
const AGENT_KEY = /^Bearer (rka_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})$/;
const ID = (/** @type {string} */ prefix) => new RegExp(`^${prefix}_[A-Za-z0-9_-]{22}$`);
const [WORKSPACE_ID, CONVERSATION_ID, MEMBER_ID, EVENT_ID] = ['w', 'c', 'u', 'e'].map(ID);
const [INVITE_ID, GRANT_ID, FILE_ID] = ['i', 'g', 'f'].map(ID);
const GENERATION = /^[A-Za-z0-9_-]{22}$/;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
// A reaction is one emoji as Unicode recommends it for general interchange, skin tones and sequences included.
const EMOJI = /^\p{RGI_Emoji}$/v;
// Names hold no control characters, line breaks or characters that turn the direction of text around, which would
// let one name be drawn as another, or make the file "gpj.exe" read as "exe.jpg".
const NOT_IN_NAME = /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u;
const NOT_IN_FILE_NAME = /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069/\\]/u;

const NAME_LENGTH = 80;
const TEXT_BYTES = 16384;
const MENTIONS = 32;
const INVITE_CHANNELS = 20;
// The others in a DM, which holds 2 to 8 people; the files one message carries; the longest file name and MIME type.
const DM_OTHERS = 7;
const ATTACHMENTS = 10;
const FILE_NAME = 255;
const FILE_TYPE = 127;
const EMOJI_BYTES = 64;
// The members an agent that answers 'members' may name, and the parts one trigger's reply may have.
const AGENT_MEMBERS = 50;
const REPLY_PARTS = 5;

const encoder = new TextEncoder();

const installations = new Map();
/** What GET /v1/info says about workspaces, or null while they are off. @param {ServerEnv} env @param {URL} url */
export async function workspaceInfo(env, url) {
  if (!config.workspacesOn(env)) return null;
  const registry = config.registryObject(env);
  const where = String(env.JURISDICTION ?? '');
  if (registry && !installations.has(where)) installations.set(where, await registry.installation());
  const limits = config.workspaceLimits(env);
  const vapid = await pushKey(env);
  const files = { maxBytes: limits.fileBytes, workspaceBytes: limits.filesBytes, origin: config.filesOrigin(env, url) };
  return {
    versions: VERSIONS,
    home: { origin: config.workspaceOrigin(env) ?? url.origin, installation: installations.get(where) ?? null },
    // runner, mcp and protected-recovery are named here once this server has them.
    capabilities: capabilities(env, vapid !== null),
    ...(vapid !== null ? { push: { vapid } } : {}),
    ...(config.filesOn(env) ? { files } : {}),
    ...(config.agentsOn(env) ? { agents: agentInfo(env) } : {}),
    recovery: 'basic',
    // Whether a workspace invitation can make an account (POST /v1/signup, workspaceInvite), and with emailCode.
    inviteSignups: inviteSignups(env),
    inviteSignupsNeedCode: inviteSignupsNeedCode(env),
    limits: {
      workspacesPerAccount: limits.perAccount,
      membershipsPerAccount: limits.memberships,
      members: limits.members,
      sockets: limits.sockets,
      conversations: limits.conversations,
      textBytes: limits.textBytes
    },
    // feedDays: how long a device may stay away before it reloads; platformHistoryDays: how far back backups reach.
    retention: { contentDays: limits.retentionDays, feedDays: 14, platformHistoryDays: 30 }
  };
}

/** @param {ServerEnv} env */
export function capabilities(env, push = false) {
  const extra = [config.filesOn(env) && 'files', config.previewsOn(env) && 'previews', config.agentsOn(env) && 'agents', push && 'push-wake'];
  return ['reactions', 'unread', ...extra.filter(Boolean)];
}

/** How many agents a workspace may have, how deep they answer each other and how often. @param {ServerEnv} env */
function agentInfo(env) {
  const limits = config.agentLimits(env);
  return { max: limits.agents, depth: limits.depth, repliesPerHour: limits.replies };
}

// An invitation stands in for an invite code only with team chat on, WORKSPACE_SIGNUPS not off, the registry (which
// holds each invitation to one account) and sign-ups by invite or verified. Anyone with an account can invite, so a
// verified sign-up still needs a code from the address; one set to verified that can't send codes takes invite codes
// alone, so a lost mail key doesn't let invitations make accounts for unchecked addresses.
/** @param {ServerEnv} env */
export function inviteSignups(env) {
  const mode = config.signups(env);
  const unchecked = mode === 'invite' && String(env.SIGNUPS ?? '').trim().toLowerCase() === 'verified';
  const takes = mode === 'invite' || mode === 'verified';
  return config.workspacesOn(env) && takes && !unchecked && config.workspaceSignups(env) && Boolean(env.REGISTRY);
}

/** @param {ServerEnv} env */
export function inviteSignupsNeedCode(env) {
  return inviteSignups(env) && config.signups(env) === 'verified';
}

// For POST /v1/signup without a good invite code: the code the registry counts this invitation's one account under,
// or null. Any other shape is null too, so a sign-up learns only what a wrong invite code tells it.
/** @param {ServerEnv} env @param {any} value */
export async function signupInvite(env, value) {
  if (!inviteSignups(env) || typeof value !== 'object' || value === null) return null;
  const { workspace, invite } = value;
  if (!isId(workspace, WORKSPACE_ID) || typeof invite !== 'string' || fromBase64url(invite)?.length !== 32) return null;
  if (!(await config.workspaceObject(env, workspace).inviteOpen(invite))) return null;
  return `workspace:${toBase64url(await sha256(utf8(invite)))}`;
}

/**
 * What a route below one workspace gets: call asks the workspace and gives its answer, ask sends that answer on.
 * @typedef {{ request: Request, env: ServerEnv, url: URL, ctx: ExecutionContext, id: string, wire: number,
 *   agent: boolean, call: (op: string, args?: object) => Promise<any>,
 *   ask: (op: string, args?: object) => Promise<Response>, body: () => Promise<Record<string, any>> }} Call
 */

// The routes below /v1/workspaces/{w} that take a session. PARAMS checks the segments it names, in path order; a
// route checks other named segments itself, after what must answer first (agents off: 404, files off: 403).
/** @type {Record<string, (c: Call, ...params: string[]) => Promise<Response>>} */
const ROUTES = {
  'GET /': (c) => c.ask('workspace.get'),
  'DELETE /': async (c) => remove(c.env, c.id, await c.call('workspace.delete')),
  'POST /join': async (c) => {
    await config.limitRate(c.request, c.env.RATE_LIMITER);
    const body = await c.body();
    return c.ask('join', { invite: secret(body.invite), name: name(body.name, 'name') });
  },
  'POST /invites/preview': async (c) => {
    await config.limitRate(c.request, c.env.RATE_LIMITER);
    return c.ask('invite.preview', { invite: secret((await c.body()).invite) });
  },
  'GET /invites': (c) => c.ask('invites.list'),
  'POST /invites': async (c) => c.ask('invite.create', invite(await c.body())),
  'DELETE /invites/:invite': (c, invite) => c.ask('invite.revoke', { invite }),
  'GET /members': (c) => c.ask('members.list', { version: c.wire }),
  'DELETE /members/:memberOrMe': (c, member) => c.ask('member.remove', { member }),
  'PATCH /members/:memberOrMe': async (c, member) => {
    const body = await c.body();
    if (member === 'me') return c.ask('member.rename', { name: name(body.name, 'name') });
    return c.ask('member.role', { member, role: oneOf(body.role, ['owner', 'admin', 'member', 'guest'], 'role') });
  },
  'GET /channels': (c) => c.ask('channels.list'),
  'POST /channels': async (c) => {
    const body = await c.body();
    const channel = name(body.name, 'name');
    const visibility = oneOf(body.visibility, ['workspace', 'private'], 'visibility');
    return c.ask('channel.create', { name: channel, visibility });
  },
  'PATCH /channels/:conversation': async (c, conversation) => {
    const body = await c.body();
    if (body.archived === true) return c.ask('channel.archive', { conversation });
    return c.ask('channel.rename', { conversation, name: name(body.name, 'name') });
  },
  'POST /channels/:conversation/join': (c, conversation) => c.ask('channel.join', { conversation }),
  'GET /channels/:conversation/members': (c, conversation) => c.ask('channel.members', { conversation }),
  'POST /channels/:conversation/members': async (c, conversation) =>
    c.ask('channel.admit', { conversation, member: match((await c.body()).member, MEMBER_ID, 'member') }),
  'DELETE /channels/:conversation/members/:memberOrMe': (c, conversation, member) => {
    const successor = c.url.searchParams.get('successor');
    const next = successor ? match(successor, MEMBER_ID, 'successor') : null;
    return c.ask('channel.remove', { conversation, member, successor: next });
  },
  // Nobody sets their own role in a channel: 'me' is no member id, so it is a 404.
  'PATCH /channels/:conversation/members/:member': async (c, conversation, member) =>
    c.ask('channel.role', { conversation, member, role: oneOf((await c.body()).role, ['manager', 'member'], 'role') }),
  'GET /changes': (c) => c.ask('changes', { ...changesQuery(c.url), version: c.wire }),
  'POST /socket-ticket': async (c) => ticket(c.env, c.id, await c.call('ticket')),
  // The people a DM is started with, besides the caller, each once. Who they are is the workspace's to check.
  'POST /dms': async (c) => {
    const { members } = await c.body();
    if (!ids(members, MEMBER_ID, 1, DM_OTHERS, true)) {
      throw invalid(`members must be a list of 1 to ${DM_OTHERS} member ids, each named once.`, 'members');
    }
    return c.ask('dm.start', { members });
  },
  'POST /dms/:conversation/leave': (c, conversation) => c.ask('dm.leave', { conversation }),
  'GET /blocks': (c) => c.ask('blocks.list'),
  'POST /blocks': async (c) => c.ask('block', { member: match((await c.body()).member, MEMBER_ID, 'member') }),
  'DELETE /blocks/:member': (c, member) => c.ask('unblock', { member }),
  'GET /agents': (c) => needAgents(c, () => c.ask('agents.list')),
  'POST /agents': (c) => needAgents(c, async () => c.ask('agent.create', agentSettings(await c.body(), true))),
  'GET /agents/me': (c) => needAgents(c, () => c.ask('agent.me')),
  'PATCH /agents/:member': (c, agent) =>
    needAgents(c, async () => c.ask('agent.update', { agent, ...agentSettings(await c.body(), false) })),
  'DELETE /agents/:member': (c, agent) => needAgents(c, () => c.ask('agent.remove', { agent })),
  'POST /agents/:member/key': (c, agent) => needAgents(c, () => c.ask('agent.key', { agent })),
  'POST /conversations/:conversation/messages': async (c, conversation) => {
    const args = message(conversation, await c.body(), c.agent);
    if (args.attachments.length && !config.filesOn(c.env)) throw filesOff();
    const result = await c.call('post', args);
    // A message that was just posted gets its link cards made after the answer; a retry's 200 doesn't.
    const posted = { workspace: c.id, conversation, message: result.body?.messageId };
    if (result.status === 201) schedulePreviews(c.ctx, c.env, c.url, posted, args.text);
    return send(result);
  },
  'GET /conversations/:conversation/events': (c, conversation) => {
    const before = number(c.url, 'before', null);
    const after = number(c.url, 'after', 0);
    if (before !== null && c.url.searchParams.has('after')) throw invalid('Give after or before, not both.', 'before');
    return c.ask('events', { conversation, after, before, limit: number(c.url, 'limit', 50, 100), version: c.wire });
  },
  // readMark: the room's readMark the device knew when it read, so a read from before a mark of unread moves nothing.
  'POST /conversations/:conversation/read': async (c, conversation) => {
    const body = await c.body();
    const seq = whole(body.seq, 'seq');
    const readMark = given(body.readMark) ? whole(body.readMark, 'readMark') : null;
    return c.ask('read', { conversation, seq, readMark });
  },
  'POST /conversations/:conversation/unread': async (c, conversation) =>
    c.ask('unread', { conversation, message: event((await c.body()).message, 'message') }),
  'POST /conversations/:conversation/uploads': async (c, conversation) => {
    needFiles(c.env);
    const fields = upload(await c.body(), c.env);
    return reserved(c.env, c.url, c.id, await c.call('upload.reserve', { conversation, ...fields }));
  },
  'DELETE /conversations/:conversation/uploads/:upload': (c, conversation, upload) => {
    needFiles(c.env);
    return c.ask('upload.cancel', { conversation, upload: match(upload, FILE_ID) });
  },
  'GET /conversations/:conversation/operations/:operationId': (c, conversation, operationId) =>
    c.ask('operation', { conversation, operationId, op: operation(operationId).bytes }),
  'POST /conversations/:conversation/files/:file/download': async (c, conversation, file) => {
    needFiles(c.env);
    const args = { conversation, file: match(file, FILE_ID) };
    return downloadable(c.env, c.url, c.id, await c.call('file.download', args));
  },
  'POST /conversations/:conversation/messages/:message/redact': (c, conversation, message) =>
    c.ask('redact', { conversation, message }),
  'POST /conversations/:conversation/messages/:message/react': async (c, conversation, message) => {
    const { emoji, on } = await c.body();
    if (typeof emoji !== 'string' || !emoji.isWellFormed() || encoder.encode(emoji).length > EMOJI_BYTES || !EMOJI.test(emoji)) {
      throw invalid('emoji must be one emoji.', 'emoji');
    }
    return c.ask('react', { conversation, message, emoji, on: bool(on, 'on') });
  },
  // remove is the address of a link card, as the card names it.
  'POST /conversations/:conversation/messages/:message/previews': async (c, conversation, message) => {
    const { remove } = await c.body();
    if (typeof remove !== 'string' || remove.length < 1 || remove.length > TEXT_BYTES) {
      throw invalid('remove must be the address of a link card.', 'remove');
    }
    return c.ask('previews.remove', { conversation, message, remove });
  }
};

// A malformed id in the path is a 404, like any other address that isn't there.
/** @type {Record<string, (segment: string) => string>} */
const PARAMS = {
  ':conversation': (segment) => match(segment, CONVERSATION_ID),
  ':member': (segment) => match(segment, MEMBER_ID),
  ':memberOrMe': (segment) => (segment === 'me' ? 'me' : match(segment, MEMBER_ID)),
  ':invite': (segment) => match(segment, INVITE_ID),
  ':message': (segment) => event(segment)
};

/** The route for a method and the segments after the workspace's id. @param {string} method @param {string[]} rest */
function findRoute(method, rest) {
  const segments = `/${rest.join('/')}`.split('/');
  for (const [key, handler] of Object.entries(ROUTES)) {
    const [verb, path] = key.split(' ');
    const parts = path.split('/');
    if (verb !== method || parts.length !== segments.length) continue;
    if (parts.some((part, i) => !part.startsWith(':') && part !== segments[i])) continue;
    const check = (/** @type {string} */ part, /** @type {number} */ i) => PARAMS[part]?.(segments[i]) ?? segments[i];
    return { handler, params: parts.flatMap((part, i) => (part.startsWith(':') ? [check(part, i)] : [])) };
  }
  return null;
}

// ctx is the request's ExecutionContext: link cards are made in its waitUntil, and an upload finishes in it when the
// device hangs up.
/** @param {Request} request @param {ServerEnv} env @param {URL} url @param {ExecutionContext} ctx */
export async function workspaces(request, env, url, ctx) {
  if (!config.workspacesOn(env)) throw notFound();
  const version = request.headers.get('rukoo-workspace-version');
  if (version !== null && !VERSIONS.includes(Number(version))) {
    throw new HttpError(426, 'upgrade_required', 'This server does not speak that version of the workspace protocol.', {}, {
      minVersion: VERSIONS[0],
      scope: 'workspace'
    });
  }
  const method = request.method;
  const parts = url.pathname.slice('/v1/workspaces'.length).split('/').slice(1);
  if (parts.length === 0) {
    if (method === 'GET') return list(request, env);
    if (method === 'POST') return create(request, env);
    throw notFound();
  }
  const [id, ...rest] = parts;
  if (!WORKSPACE_ID.test(id)) throw notFound();
  if (method === 'GET' && rest.length === 1 && rest[0] === 'socket') return socket(request, env, id);
  // A file link carries its own capability and no session (files.js).
  if (rest[0] === 'files' && rest.length === 2 && (method === 'PUT' || method === 'GET')) return fileRoute(request, env, id, rest[1], ctx);
  // The session comes first, so an address that isn't there answers 401 to someone signed out.
  const { token, agent } = workspaceSession(request, env);
  const stub = config.workspaceObject(env, id);
  const route = findRoute(method, rest);
  if (!route) throw notFound();
  // The workspace shapes the events it serves for this version.
  const wire = version === null ? 1 : Number(version);
  // call passes on only the arguments it gets; ask always sends args, as the workspace has always received them.
  /** @type {Call['call']} */
  const call = (...args) => stub.request(token, ...args);
  /** @type {Call['ask']} */
  const ask = async (op, args) => send(await stub.request(token, op, args));
  const body = () => readJson(request);
  return route.handler({ request, env, url, ctx, id, wire, agent, call, ask, body }, ...route.params);
}

// ---- Routes that span objects ----

/** An account object's answer, with the scope a device reads when its session has ended. @param {any} result */
function scoped(result) {
  return result.status === 401 ? { ...result, body: { ...result.body, scope: 'account' } } : result;
}

// The workspaces an account is in, as each confirms. A stale reference it doesn't know (a failed join) is given back
// and one it knows as former is marked left, at the version seen, so a join that recorded it again meanwhile keeps it.
/** @param {Request} request @param {ServerEnv} env */
async function list(request, env) {
  const { account, token } = session(request);
  const stub = config.accountObject(env, account);
  const mine = await stub.workspaces(token);
  if (mine.status !== 200) return send(scoped(mine));
  const found = await Promise.all(
    mine.workspaces.map(async (/** @type {any} */ ref) => {
      if (ref.former) {
        await settleMade(env, stub, mine.incarnation, ref);
        return null;
      }
      const here = await config.workspaceObject(env, ref.id).membership(mine.incarnation);
      if (here.state === 'active') return { id: here.id, name: here.name, role: here.role };
      if (ref.stale && here.state === 'former') await stub.leftWorkspace(mine.incarnation, ref.id, ref.version);
      if (ref.stale && here.state === 'none') await stub.dropWorkspace(mine.incarnation, ref.id, ref.version);
      return null;
    })
  );
  return json(200, { workspaces: found.filter(Boolean) });
}

/** Logs a failure that a later request settles by asking again. @param {string} what @param {() => any} work */
async function orLog(what, work) {
  try {
    await work();
  } catch (err) {
    console.error(`Could not ${what}:`, /** @type {any} */ (err)?.message || err);
  }
}

// A workspace the account made and left keeps its reference, so it hears of the account's deletion, and it counts
// against the limit on making workspaces until the workspace no longer knows the account.
/** @param {ServerEnv} env @param {any} stub @param {unknown} incarnation @param {any} ref */
async function settleMade(env, stub, incarnation, ref) {
  await orLog('settle the reference of a workspace this account made', async () => {
    const here = await config.workspaceObject(env, ref.id).membership(incarnation);
    if (here.state === 'none') await stub.dropWorkspace(incarnation, ref.id, ref.version);
  });
}

// The place under MAX_WORKSPACES and the account's reference come first, given back only if it says it wasn't made.
/** @param {Request} request @param {ServerEnv} env */
async function create(request, env) {
  const { account, token } = session(request);
  const stub = config.accountObject(env, account);
  await config.limitRate(request, env.RATE_LIMITER);
  const body = await readJson(request);
  const fields = { id: `w_${toBase64url(randomBytes(16))}`, name: name(body.name, 'name'), displayName: name(body.displayName, 'displayName') };
  const who = await stub.principal(token);
  if (who.status !== 200) return send(scoped(who));
  if (who.class !== 'full') {
    throw new HttpError(403, 'workspace_account_scope', 'This account cannot make workspaces on this server.');
  }
  const limits = config.workspaceLimits(env);
  const registry = config.registryObject(env);
  if (registry && (await registry.reserveWorkspace(fields.id, limits.max)) === 'full') {
    throw new HttpError(403, 'workspaces_full', 'This server has no room for another workspace.');
  }
  const release = async () => registry?.releaseWorkspace(fields.id);
  let ref;
  try {
    const add = () => stub.addWorkspace(token, fields.id, { created: true, max: limits.perAccount, most: limits.memberships });
    ref = await add();
    // At the limit, a workspace the account made, left and someone else deleted may still count: settle, try again.
    if (ref.status === 403 && ref.body?.error === 'workspace_limit') {
      const mine = await stub.workspaces(token);
      if (mine.status === 200) {
        const made = mine.workspaces.filter((/** @type {any} */ r) => r.former);
        await Promise.all(made.map((/** @type {any} */ r) => settleMade(env, stub, mine.incarnation, r)));
        if (made.length) ref = await add();
      }
    }
  } catch (err) {
    await release();
    throw err;
  }
  const undo = async () => {
    await release();
    if (ref.status === 200) await stub.dropWorkspace(who.incarnation, fields.id, ref.ref);
  };
  // A failed confirmation is made up for: the registry asks the workspace about a place nobody settled.
  const confirm = async () => registry?.confirmWorkspace(fields.id).catch(() => {});
  if (ref.status !== 200) {
    await undo();
    return send(scoped(ref));
  }
  let result;
  try {
    result = await config.workspaceObject(env, fields.id).create({ ...who, ref: ref.ref }, fields);
  } catch (err) {
    // A lost answer says nothing about whether it was made, so a new stub asks the workspace. If that fails too,
    // nothing is undone: the registry and the account's list settle the place and the reference by asking later.
    const made = await config.workspaceObject(env, fields.id).exists().catch(() => Promise.reject(err));
    if (!made) {
      await undo();
      throw err;
    }
    await confirm();
    const got = await config.workspaceObject(env, fields.id).request(token, 'workspace.get');
    return got.status === 200 ? json(201, got.body) : send(got);
  }
  if (result.status === 201) await confirm();
  else await undo();
  return send(result);
}

// A deleted workspace's reference goes back to its owner's account, freeing a slot of its limit, and the registry
// frees its place. A failure doesn't undo the delete: the account's list, and the registry once full, settle it later.
/** @param {ServerEnv} env @param {string} id @param {any} result */
async function remove(env, id, result) {
  if (result.status === 204) {
    await orLog('give back the reference of a deleted workspace', () =>
      config.accountObject(env, result.account).dropWorkspace(result.incarnation, id, result.ref)
    );
    const registry = config.registryObject(env);
    if (registry) await orLog('free the place of a deleted workspace', () => registry.forgetWorkspace(id));
  }
  return send(result);
}

// ---- Sockets ----

// The workspace's ticket, signed so the upgrade turns away anything else without waking a workspace.
/** @param {ServerEnv} env @param {string} id @param {any} result */
async function ticket(env, id, result) {
  if (result.status !== 200) return send(result);
  const payload = toBase64url(utf8(JSON.stringify({ w: id, n: result.ticket.nonce, e: result.ticket.expiresAt })));
  const mac = toBase64url(await hmac(env.PEPPER, `workspace-ticket\n${payload}`));
  return json(200, { ticket: `${payload}.${mac}`, expiresAt: result.ticket.expiresAt, protocol: PROTOCOL });
}

// The ticket comes in the Authorization header ("Ticket <ticket>"), or, for a client that can't set one, as an entry
// in Sec-WebSocket-Protocol next to the protocol's own name. Never in the address.
/** @param {Request} request @param {ServerEnv} env @param {string} id */
async function socket(request, env, id) {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    throw new HttpError(426, 'upgrade_required', 'This address takes a WebSocket.');
  }
  const offered = (request.headers.get('sec-websocket-protocol') || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const header = (request.headers.get('authorization') || '').match(/^Ticket (\S+)$/i);
  const entry = offered.find((item) => item.startsWith(TICKET_PREFIX));
  const given = header ? header[1] : entry ? entry.slice(TICKET_PREFIX.length) : null;
  const refused = new HttpError(401, 'unauthorized', 'Ask for a new socket ticket.', {}, { scope: 'workspace' });
  if (!given) throw refused;
  const [payload, mac, ...more] = given.split('.');
  const signature = fromBase64url(mac ?? '');
  if (more.length > 0 || !signature) throw refused;
  if (!sameBytes(signature, await hmac(env.PEPPER, `workspace-ticket\n${payload}`))) throw refused;
  let claims;
  try {
    claims = JSON.parse(new TextDecoder().decode(fromBase64url(payload) ?? undefined));
  } catch {
    throw refused;
  }
  if (claims.w !== id || !(claims.e > Date.now())) throw refused;
  const response = await config.workspaceObject(env, id).fetch(
    new Request('https://workspace.internal/socket', {
      headers: { upgrade: 'websocket', 'x-ticket': String(claims.n), 'x-protocol': offered.includes(PROTOCOL) ? '1' : '' }
    })
  );
  if (response.status === 101) return response;
  if (response.status === 404) throw new HttpError(404, 'not_found', 'There is no such workspace.', {}, { scope: 'workspace' });
  if (response.status === 429) {
    throw new HttpError(429, 'rate_limited', 'This workspace has too many open connections.', { 'retry-after': '60' }, { scope: 'workspace' });
  }
  throw refused;
}

// ---- Input ----

/** The account name in a bearer token, and the token. @param {Request} request */
function session(request) {
  const found = (request.headers.get('authorization') || '').match(TOKEN);
  if (!found || !config.ACCOUNT_NAME.test(found[1])) {
    throw new HttpError(401, 'unauthorized', 'Sign in first.', {}, { scope: 'account' });
  }
  return { account: found[1], token: found[0].slice('Bearer '.length) };
}

// An account's session token, or, while agents are on, an agent's key; agent says which.
/** @param {Request} request @param {ServerEnv} env */
function workspaceSession(request, env) {
  const key = (request.headers.get('authorization') || '').match(AGENT_KEY);
  if (!key) return { token: session(request).token, agent: false };
  if (!config.agentsOn(env)) {
    throw new HttpError(401, 'unauthorized', 'This agent key is not valid here.', {}, { scope: 'agent' });
  }
  return { token: key[1], agent: true };
}

const notFound = () => new HttpError(404, 'not_found', 'There is nothing here.');

/** The agent routes exist only while agents are on. @param {Call} c @param {() => Promise<Response>} route */
function needAgents(c, route) {
  if (!config.agentsOn(c.env)) throw notFound();
  return route();
}

/** @param {unknown} value @param {RegExp} pattern @returns {value is string} */
const isId = (value, pattern) => typeof value === 'string' && pattern.test(value);

/** A malformed id in the path is a 404; one in a body or query is a 400 naming its field. @param {string} [field] */
const wrongId = (field) => (field ? invalid(`${field} is not an id of the right kind.`, field) : notFound());

/** @param {unknown} value @param {RegExp} pattern @param {string} [field] */
function match(value, pattern, field) {
  if (!isId(value, pattern)) throw wrongId(field);
  return value;
}

// An event id in its one spelling: the 16 bytes behind it, in canonical base64url.
/** @param {unknown} value @param {string} [field] */
function event(value, field) {
  if (!isId(value, EVENT_ID) || fromBase64url(value.slice(2))?.length !== 16) throw wrongId(field);
  return value;
}

// Whether list holds min to max ids of one kind, each once when distinct.
/** @param {unknown} list @param {RegExp} pattern @param {number} min @param {number} max @param {boolean} distinct */
function ids(list, pattern, min, max, distinct) {
  if (!Array.isArray(list) || list.length < min || list.length > max) return false;
  return list.every((id) => isId(id, pattern)) && (!distinct || new Set(list).size === list.length);
}

/** @param {any} value @param {string[]} options @param {string} field */
function oneOf(value, options, field) {
  if (!options.includes(value)) throw invalid(`${field} must be one of: ${options.join(', ')}.`, field);
  return value;
}

/** @param {any} value @param {string} field @returns {number} */
function whole(value, field) {
  if (!Number.isSafeInteger(value) || value < 0) throw invalid(`${field} must be a whole number of 0 or more.`, field);
  return value;
}

// A name people see: one line, trimmed, at most 80 characters, joined emoji welcome.
/** @param {unknown} value @param {string} field */
function name(value, field) {
  if (typeof value !== 'string') throw invalid(`${field} must be a string.`, field);
  const trimmed = value.trim();
  if (!trimmed || Array.from(trimmed).length > NAME_LENGTH || NOT_IN_NAME.test(trimmed)) {
    throw invalid(`${field} must be one line of 1 to ${NAME_LENGTH} characters.`, field);
  }
  return trimmed;
}

/** An invitation's secret: 32 random bytes in base64url. @param {unknown} value */
function secret(value) {
  if (fromBase64url(value)?.length !== 32) throw invalid('invite must be an invitation secret.', 'invite');
  return value;
}

/** @param {Record<string, any>} body */
function invite(body) {
  const channels = body.channels === undefined ? [] : body.channels;
  if (!Array.isArray(channels) || channels.length > INVITE_CHANNELS) {
    throw invalid(`channels must be a list of at most ${INVITE_CHANNELS} channel ids.`, 'channels');
  }
  const expiresIn = body.expiresIn === undefined ? null : body.expiresIn;
  if (expiresIn !== null && (!Number.isSafeInteger(expiresIn) || expiresIn < 60 || expiresIn > 7 * 24 * 60 * 60)) {
    throw invalid('expiresIn must be a number of seconds from one minute to seven days.', 'expiresIn');
  }
  return {
    role: oneOf(body.role, ['member', 'guest'], 'role'),
    channels: [...new Set(channels.map((id) => match(id, CONVERSATION_ID, 'channels')))],
    expiresIn
  };
}

// An agent's settings as POST /agents makes them (creating) or PATCH /agents/{u} changes them. members are ids the
// workspace checks; agents says whether another agent's mention is a trigger.
/** @param {Record<string, any>} body @param {boolean} creating */
function agentSettings(body, creating) {
  /** @type {Record<string, unknown>} */
  const out = {};
  if (creating || body.name !== undefined) out.name = name(body.name, 'name');
  if (creating || body.answers !== undefined) out.answers = oneOf(body.answers, ['everyone', 'sponsor', 'members'], 'answers');
  if (given(body.members)) {
    if (!ids(body.members, MEMBER_ID, 0, AGENT_MEMBERS, false)) {
      throw invalid(`members must be a list of at most ${AGENT_MEMBERS} member ids.`, 'members');
    }
    out.members = [...new Set(body.members)];
  }
  if (body.agents !== undefined) out.agents = bool(body.agents, 'agents');
  else if (creating) out.agents = false;
  return out;
}

// The 16 bytes and the time of a UUIDv7, which a device makes once per message and sends again on every retry.
/** @param {unknown} value */
function operation(value) {
  if (typeof value !== 'string' || !UUID_V7.test(value)) {
    throw invalid('operationId must be a UUIDv7 in lowercase.', 'operationId');
  }
  const hex = value.replace(/-/g, '');
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return { bytes, time: parseInt(hex.slice(0, 12), 16) };
}

// A message as the workspace stores it: the text as sent, mentions as byte ranges in it, the grant and generation it
// was written under, and ready uploads in the order shown (with files, the text may be empty). An agent's post is part
// 0 to 4 of a reply to its trigger, and carries no files.
/** @param {string} conversation @param {Record<string, any>} body @param {boolean} agent */
function message(conversation, body, agent) {
  const { bytes: op, time: opTime } = operation(body.operationId);
  const grant = match(body.grant, GRANT_ID, 'grant');
  if (!isId(body.generation, GENERATION)) {
    throw invalid('generation must be the generation the workspace answered with.', 'generation');
  }
  const reply = {};
  if (agent) {
    const trigger = event(body.trigger, 'trigger');
    const part = integer(given(body.part) ? body.part : 0, 'part', 0, REPLY_PARTS - 1);
    if (Array.isArray(body.attachments) && body.attachments.length) {
      throw new HttpError(400, 'agent_attachments', 'An agent posts text only.', {}, { field: 'attachments' });
    }
    Object.assign(reply, { trigger, part });
  }
  const attachments = body.attachments === undefined ? [] : body.attachments;
  if (!ids(attachments, FILE_ID, 0, ATTACHMENTS, true)) {
    throw invalid(`attachments must be a list of at most ${ATTACHMENTS} different file ids.`, 'attachments');
  }
  if (typeof body.text !== 'string') throw invalid('text must be a string.', 'text');
  const utf8Text = encoder.encode(body.text);
  const size = utf8Text.length;
  const least = attachments.length ? 0 : 1;
  if (size < least || size > TEXT_BYTES || !body.text.isWellFormed()) {
    throw invalid(`text must be ${least} to ${TEXT_BYTES} bytes of UTF-8.`, 'text');
  }
  const list = body.mentions === undefined ? [] : body.mentions;
  if (!Array.isArray(list) || list.length > MENTIONS) throw invalid(`mentions must be a list of at most ${MENTIONS}.`, 'mentions');
  // A range starts and ends between characters, never inside one, and ranges come in order without overlapping.
  const boundary = (/** @type {number} */ at) => at === size || (utf8Text[at] & 0xc0) !== 0x80;
  let from = 0;
  const mentions = list.map((item) => {
    const { actor, start, end } = item ?? {};
    const ok = Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= from && end > start && end <= size;
    if (!isId(actor, MEMBER_ID) || !ok || !boundary(start) || !boundary(end)) {
      throw invalid('Each mention needs an actor and a start and end in bytes of the text.', 'mentions');
    }
    from = end;
    return { actor, start, end };
  });
  const root = given(body.root) ? event(body.root, 'root') : null;
  const { operationId, generation, text } = body;
  return { conversation, operationId, op, opTime, grant, generation, text, size, mentions, root, attachments, ...reply };
}

// A file to reserve an upload for. Its name is shown and saved as it is, so it is one line without path separators.
// width and height are an image's, for the apps to lay it out before they have it.
/** @param {Record<string, any>} body @param {ServerEnv} env */
function upload(body, env) {
  if (typeof body.name !== 'string') throw invalid('name must be a string.', 'name');
  const name = body.name.trim();
  const length = Array.from(name).length;
  if (!length || length > FILE_NAME || !name.isWellFormed() || NOT_IN_FILE_NAME.test(name)) {
    throw invalid(`name must be a file name of 1 to ${FILE_NAME} characters, without / or \\.`, 'name');
  }
  const type = given(body.type) ? body.type : 'application/octet-stream';
  if (typeof type !== 'string' || type.length > FILE_TYPE || !MIME.test(type)) {
    throw invalid('type must be a MIME type in lowercase, such as image/png.', 'type');
  }
  if (!Number.isSafeInteger(body.size) || body.size < 1) throw invalid("size must be the file's size in bytes.", 'size');
  const most = config.workspaceLimits(env).fileBytes;
  if (body.size > most) throw new HttpError(413, 'too_large', `A file can be at most ${most} bytes.`, {}, { limit: 'fileBytes' });
  if (typeof body.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(body.sha256)) {
    throw invalid("sha256 must be the file's SHA-256 in lowercase hex.", 'sha256');
  }
  /** @type {Record<string, number>} */
  const size = {};
  for (const field of ['width', 'height']) {
    const value = body[field];
    if (!given(value)) continue;
    if (!type.startsWith('image/') || !Number.isSafeInteger(value) || value < 1 || value > 65535) {
      throw invalid(`${field} must be a whole number from 1 to 65535, for an image.`, field);
    }
    size[field] = value;
  }
  if ((size.width === undefined) !== (size.height === undefined)) {
    throw invalid('width and height come together.', size.width === undefined ? 'width' : 'height');
  }
  return { name, type, size: body.size, sha256: body.sha256, width: size.width ?? null, height: size.height ?? null };
}

/** @template F @param {URL} url @param {string} key @param {F} fallback @param {number} [max] */
function number(url, key, fallback, max) {
  const raw = url.searchParams.get(key);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || (max !== undefined && (n < 1 || n > max))) {
    throw invalid(`${key} is not a number this route takes.`, key);
  }
  return n;
}

/** @param {URL} url */
function changesQuery(url) {
  const after = url.searchParams.get('after');
  if (after !== null && (after.length > 400 || !/^[A-Za-z0-9_-]+$/.test(after))) throw invalid('after is not a cursor.', 'after');
  const active = url.searchParams.get('active');
  return {
    after,
    limit: number(url, 'limit', 32, 100),
    active: active === null ? null : match(active, CONVERSATION_ID, 'active'),
    roomAfter: number(url, 'roomAfter', null)
  };
}
