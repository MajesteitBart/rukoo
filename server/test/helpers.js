import { createExecutionContext, runDurableObjectAlarm, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { expect } from 'vitest';
import worker from '../src/index.js';
import { hmac, toBase64url } from '../src/bytes.js';

const ORIGIN = 'https://accounts.example';
const INVITE = 'first-code';
const KDF = { alg: 'argon2id', m: 65536, t: 3, p: 1 };
const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const ON = { WORKSPACE_MODE: 'on' };
const random = n => crypto.getRandomValues(new Uint8Array(n));
const key = () => toBase64url(random(32));
const salt = () => toBase64url(random(16));
const newEmail = () => `user-${crypto.randomUUID()}@example.com`;
const randomIp = () => `10.${random(3).join('.')}`;
const device = (name = 'Test desktop', platform = 'linux') => ({ name, platform });
function sealed(size = 61) {
  const bytes = random(size);
  bytes[0] = 1;
  return toBase64url(bytes);
}
function credentials(email = newEmail()) {
  return { email, kdf: KDF, salt: salt(), authKey: key(), wrappedKey: sealed(), recoveryAuth: key(), recoveryWrappedKey: sealed() };
}
function withVars(vars) {
  const copy = { ...env, ...vars };
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete copy[k];
  return copy;
}
async function call(method, path, { token, body, vars, ip = randomIp(), origin = ORIGIN, headers = {}, contentType = 'application/json', wait = false } = {}) {
  const h = new Headers(headers);
  h.set('cf-connecting-ip', ip);
  if (token) h.set('authorization', `Bearer ${token}`);
  if (body !== undefined) h.set('content-type', contentType);
  const req = new Request(new URL(path, origin), { method, headers: h, redirect: 'manual', body: typeof body === 'string' ? body : JSON.stringify(body) });
  const ctx = createExecutionContext();
  const res = vars ? await worker.fetch(req, withVars(vars), ctx) : await exports.default.fetch(req);
  const text = await res.text();
  if (wait) await waitOnExecutionContext(ctx);
  const json = text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null;
  return { status: res.status, body: json, text, headers: res.headers };
}
async function signup(options = {}) {
  const person = { ...credentials(options.email), kdf: options.kdf ?? KDF };
  const res = await call('POST', '/v1/signup', { body: { ...person, invite: INVITE, device: options.device ?? device() }, vars: options.vars });
  expect(res.status, res.text).toBe(201);
  return { ...person, token: res.body.token, account: res.body.account };
}
const login = (p, name = 'Second device') => call('POST', '/v1/login', { body: { email: p.email, authKey: p.authKey, device: device(name, 'android') } });
const accountStub = async email => env.ACCOUNTS.getByName(toBase64url(await hmac(env.PEPPER, `account\n${email}`)));
const push = (token, records, vars) => call('POST', '/v1/records', { token, body: { records }, vars });
const pull = (token, query = '') => call('GET', `/v1/records${query}`, { token });
const api = (method, path, opts = {}) => call(method, path, { ...opts, vars: { ...ON, ...opts.vars } });
const ws = (id, rest = '') => `/v1/workspaces/${id}${rest}`;
const as = (p, method, id, rest, body) => api(method, ws(id, rest), { token: p.token, body });
const channels = async (p, id) => (await as(p, 'GET', id, '/channels')).body.channels;
async function newWorkspace(name = 'Acme', displayName = 'Olga Owner') {
  const person = await signup();
  const made = await api('POST', '/v1/workspaces', { token: person.token, body: { name, displayName } });
  expect(made.status, made.text).toBe(201);
  const { workspace: { id }, me } = made.body;
  const general = (await channels(person, id)).find(c => c.name === 'general').id;
  return { person, id, me, general };
}
async function invite(owner, id, body = { role: 'member' }) {
  const res = await as(owner, 'POST', id, '/invites', body);
  expect(res.status, res.text).toBe(201);
  return res.body;
}
async function newMember(space, name = 'Mila Member', { role = 'member', channels = [] } = {}) {
  const { secret } = await invite(space.person, space.id, { role, channels });
  const person = await signup();
  const joined = await as(person, 'POST', space.id, '/join', { invite: secret, name });
  expect(joined.status, joined.text).toBe(201);
  return { person, me: joined.body.me };
}
const newGuest = (space, name = 'Gita Guest', rooms = []) => newMember(space, name, { role: 'guest', channels: rooms });
const startDm = (p, id, members) => as(p, 'POST', id, '/dms', { members });
const block = (p, id, member) => as(p, 'POST', id, '/blocks', { member });
const workspaceStub = id => env.WORKSPACES.getByName(`workspace\n${id}`);
const workspaceSql = (id, query, ...args) =>
  runInDurableObject(workspaceStub(id), (_, state) => state.storage.sql.exec(query, ...args).toArray());
function uuidv7(ms = Date.now()) {
  const time = ms.toString(16).padStart(12, '0');
  const uuid = crypto.randomUUID();
  return `${time.slice(0, 8)}-${time.slice(8)}-7${uuid.slice(15)}`;
}
async function access(person, id, conversation) {
  const { incarnation } = (await call('GET', '/v1/account', { token: person.token })).body ?? {};
  const [grant] = await workspaceSql(id,
    'SELECT g.id FROM grants g JOIN member m ON m.n=g.member JOIN conversation c ON c.n=g.conversation WHERE m.incarnation=? AND c.id=?',
    incarnation ?? '', conversation);
  const [space] = await workspaceSql(id, 'SELECT generation FROM workspace');
  return { grant: grant?.id ?? 'g_AAAAAAAAAAAAAAAAAAAAAA', generation: space.generation };
}
async function send(person, id, conversation, body, opts = {}) {
  const known = body.grant && body.generation ? {} : await access(person, id, conversation);
  return api('POST', ws(id, `/conversations/${conversation}/messages`), { token: person.token, body: { ...known, ...body }, ...opts });
}
const post = (p, id, c, text, extra = {}) => send(p, id, c, { operationId: uuidv7(), text, ...extra });
const sendAndWait = (p, id, c, body, vars) => send(p, id, c, { operationId: uuidv7(), ...body }, { vars, wait: true });
const version = n => n == null ? {} : { 'rukoo-workspace-version': String(n) };
const events = (p, id, c, q = '', v) => api('GET', ws(id, `/conversations/${c}/events${q}`), { token: p.token, headers: version(v) });
const changes = (p, id, q = '', v) => api('GET', ws(id, `/changes${q}`), { token: p.token, headers: version(v) });
async function sync(p, id, after = null, limit = 32) {
  const rooms = new Map(), evictions = [];
  let cursor = after;
  for (let pages = 1; ; pages++) {
    const res = await changes(p, id, `?limit=${limit}${cursor ? `&after=${cursor}` : ''}`);
    expect(res.status, res.text).toBe(200);
    for (const room of res.body.changes) rooms.set(room.conversation, room);
    evictions.push(...res.body.evictions);
    cursor = res.body.next;
    if (!res.body.more) return { rooms, evictions, cursor, pages, last: res.body };
  }
}
async function until(check, ms = 2000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return Boolean(await check());
}
async function openSocket(p, id, { via = 'header', ticket } = {}) {
  if (!ticket) ticket = (await as(p, 'POST', id, '/socket-ticket')).body.ticket;
  const headers = { upgrade: 'websocket' };
  if (via === 'header') headers.authorization = `Ticket ${ticket}`;
  else headers['sec-websocket-protocol'] = `rukoo.workspace.v1, rukoo.ticket.${ticket}`;
  const response = await worker.fetch(new Request(ORIGIN + ws(id, '/socket'), { headers }), withVars(ON), createExecutionContext());
  const socket = response.webSocket, state = { status: response.status, socket, frames: [], closed: null, response, ticket };
  if (socket) {
    socket.accept();
    socket.addEventListener('message', e => { state.frames.push(e.data); });
    socket.addEventListener('close', e => { state.closed = { code: e.code, reason: e.reason }; });
  }
  return state;
}
const askDownload = (p, id, c, f, vars) => api('POST', ws(id, `/conversations/${c}/files/${f}/download`), { token: p.token, vars });
const sha256hex = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
const hello = new TextEncoder().encode('hello');
async function reserve(p, id, c, { bytes = hello, ...fields } = {}, vars) {
  const body = { name: 'hello.txt', type: 'text/plain', size: bytes.length, sha256: await sha256hex(bytes), ...fields };
  return api('POST', ws(id, `/conversations/${c}/uploads`), { token: p.token, body, vars });
}
async function fileRequest(url, { method = 'GET', body, length, headers = {}, vars } = {}) {
  const ctx = createExecutionContext(), size = length ?? (ArrayBuffer.isView(body) ? body.byteLength : undefined);
  const h = new Headers({ 'cf-connecting-ip': randomIp(), ...headers });
  if (size !== undefined) h.set('content-length', String(size));
  const res = await worker.fetch(new Request(url, { method, body, headers: h }), withVars({ ...ON, ...vars }), ctx);
  const bytes = new Uint8Array(await res.arrayBuffer());
  await waitOnExecutionContext(ctx);
  const json = bytes.length && res.headers.get('content-type')?.includes('json') ? JSON.parse(new TextDecoder().decode(bytes)) : null;
  return { status: res.status, headers: res.headers, bytes, body: json };
}
async function upload(p, id, c, { bytes = hello, ...fields } = {}) {
  const res = await reserve(p, id, c, { bytes, ...fields });
  expect(res.status, res.text).toBe(201);
  const put = await fileRequest(res.body.put.url, { method: 'PUT', body: bytes });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
  return { ...res.body.upload, put: res.body.put };
}

const unblock = (p, id, member) => as(p, 'DELETE', id, `/blocks/${member}`);
const blocks = (p, id) => as(p, 'GET', id, '/blocks');
const react = (p, id, c, msg, emoji, on = true) => as(p, 'POST', id, `/conversations/${c}/messages/${msg}/react`, { emoji, on });
async function bucketKeys(id) {
  const keys = [];
  let cursor;
  do {
    const page = await env.WORKSPACE_FILES.list({ prefix: `ws/${id}/`, cursor });
    keys.push(...page.objects.map(object => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}

const route = (space, rest = '') => ws(space.id, rest);
const inRoom = (ws, rest = '') => route(ws, `/conversations/${ws.general}${rest}`);
const reserveIn = (ws, fields, vars) => reserve(ws.person, ws.id, ws.general, fields, vars);
const uploadIn = (ws, fields) => upload(ws.person, ws.id, ws.general, fields);
const postIn = (ws, words, extra) => post(ws.person, ws.id, ws.general, words, extra);
const linkTo = (ws, file, person = ws.person, room = ws.general) => askDownload(person, ws.id, room, file);
const putBytes = (url, body) => fileRequest(url, { method: 'PUT', body });
const table = (id, name) => workspaceSql(id, `SELECT * FROM ${name}`);
const fileBytes = async (id) => (await workspaceSql(id, 'SELECT fileBytes FROM workspace'))[0].fileBytes;
const alarm = (id) => runDurableObjectAlarm(workspaceStub(id));
const alarmAt = (id) => runInDurableObject(workspaceStub(id), (instance, state) => state.storage.getAlarm());
const cancel = (ws, file, person = ws.person) => api('DELETE', inRoom(ws, `/uploads/${file}`), { token: person.token });
const redact = (ws, message) => api('POST', inRoom(ws, `/messages/${message}/redact`), { token: ws.person.token });

export {
  route, inRoom, reserveIn, uploadIn, postIn, linkTo, putBytes, table, fileBytes, alarm, alarmAt, cancel, redact,
  ORIGIN, INVITE, MINUTE, HOUR, DAY, key, sealed, newEmail, randomIp,
  device, credentials, withVars, call, signup, login, ws as workspacePath, accountStub, push, pull, api, channels, invite,
  newWorkspace, newMember, newGuest, startDm, block, workspaceStub, workspaceSql, uuidv7, access, send, post,
  unblock, blocks, react, bucketKeys, sendAndWait, events, changes, sync, until, openSocket, askDownload, sha256hex, reserve, fileRequest, upload
};
