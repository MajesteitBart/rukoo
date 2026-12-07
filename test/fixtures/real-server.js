'use strict';

// Local account Worker with isolated storage, shared with Android and the browser.
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createRequire } = require('module');
const { tempDir, removeDir } = require('../tmp');
const { serverUrl } = require('../../src/main/account/client.js');

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER_DIR = path.join(ROOT, 'server');
const PREVIEW_PAGES = path.join(SERVER_DIR, 'test', 'fixtures', 'preview-pages.cjs');

let keysModule = null;
// Android runs this fixture with only server dependencies installed.
const keys = () => (keysModule ||= require('../../src/main/account/crypto.js'));

const PEPPER = 'test-pepper-not-secret-0123456789';
const INVITE = 'test-invite';
const UNAVAILABLE = 'run npm ci in server/ to test chat against the real server';

const PORT_FIRST = 38800;
const PORT_COUNT = 100;
const PORT_TRIES = 10;
const START_TIMEOUT = 60000;

const VARS = {
  SIGNUPS: 'invite',
  INVITE_USES: '0',
  JURISDICTION: '',
  OPERATOR_NAME: 'Test operator',
  OPERATOR_URL: 'https://example.test',
  OPERATOR_CONTACT: 'ops@example.test',
  PRIVACY_URL: '',
  BOOKING_ORIGIN: '',
  BOOKING_ALIASES: '',
  BOOKING_FORMER_ROOTS: '',
  BLOCKED_HANDLES: '',
  WORKSPACE_MODE: 'on',
  WORKSPACE_ORIGIN: ''
};

const realServerAvailable = () => fs.existsSync(path.join(SERVER_DIR, 'node_modules', 'wrangler', 'package.json'));
const realServerRequired = () => Boolean(process.env.CI) || process.env.RUKOO_REQUIRE_REAL_SERVER === '1';

function unavailableError() {
  const err = new Error(`The real account server is missing: ${UNAVAILABLE}`);
  err.code = 'REAL_SERVER_UNAVAILABLE';
  return err;
}

function skipWithoutServer(t) {
  if (realServerAvailable()) return false;
  if (realServerRequired()) throw unavailableError();
  t.skip(UNAVAILABLE);
  return true;
}

function liveTest(name, check) {
  return require('node:test')(name, async (t) => {
    if (!skipWithoutServer(t)) await check(t);
  });
}

function parseJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
      if (i === 0) break;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => resolve(false));
    probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

function candidatePorts() {
  const start = crypto.randomInt(PORT_COUNT);
  return Array.from({ length: PORT_COUNT }, (_, i) => PORT_FIRST + ((start + i) % PORT_COUNT));
}

const lockFile = (port) => path.join(os.tmpdir(), `rukoo-real-server-${port}.lock`);
const heldLocks = new Set();

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function lockOwner(file) {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch (_) {
    return null;
  }
}

function lockStale(file) {
  const pid = lockOwner(file);
  if (pid !== null) return pid !== process.pid && !alive(pid);
  try {
    return Date.now() - fs.statSync(file).mtimeMs > 5000;
  } catch (_) {
    return false;
  }
}

function makeLock(file) {
  try {
    fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
    return true;
  } catch (err) {
    if (err.code === 'EEXIST') return false;
    throw err;
  }
}

const GUARD_STALE_MS = 10000;
const reportedGuards = new Set();

// workerd can share an occupied port. Claim the port across processes before probing it.
function claimPort(port) {
  const file = lockFile(port);
  if (makeLock(file)) {
    heldLocks.add(port);
    return true;
  }
  if (!lockStale(file)) return false;
  const guard = `${file}.takeover`;
  if (!makeLock(guard)) {
    try {
      if (Date.now() - fs.statSync(guard).mtimeMs > GUARD_STALE_MS && !reportedGuards.has(guard)) {
        reportedGuards.add(guard);
        console.warn(`real-server: port ${port} stays unused while ${guard} exists. Delete it when no test is running.`);
      }
    } catch (_) {
    }
    return false;
  }
  try {
    if (!lockStale(file)) return false;
    fs.rmSync(file, { force: true });
    if (!makeLock(file)) return false;
    heldLocks.add(port);
    return true;
  } finally {
    fs.rmSync(guard, { force: true });
  }
}

function releasePort(port) {
  if (!heldLocks.delete(port)) return;
  const file = lockFile(port);
  if (lockOwner(file) === process.pid) fs.rmSync(file, { force: true });
}

process.on('exit', () => {
  for (const port of [...heldLocks]) releasePort(port);
});

const RESEND_ORIGIN = 'https://api.resend.com';
const MAIL_KEY = 're_test_not_a_real_key';
const MAIL_FROM = 'Rukoo test <codes@example.test>';

function startMailSink() {
  const sent = [];
  const server = require('http').createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const answer = (status, json) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      if (req.method === 'POST' && url.pathname === '/emails') {
        if (req.headers.authorization !== `Bearer ${MAIL_KEY}`) return answer(401, { name: 'missing_api_key' });
        let body = null;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch (_) {
          body = null;
        }
        if (!body || !Array.isArray(body.to) || typeof body.text !== 'string') return answer(422, { name: 'validation_error' });
        sent.push({ ...body, at: Date.now() });
        return answer(200, { id: crypto.randomUUID() });
      }
      if (req.method === 'GET' && url.pathname === '/messages') {
        const to = String(url.searchParams.get('to') || '').toLowerCase();
        return answer(200, { messages: sent.filter((m) => !to || m.to.includes(to)).map(read) });
      }
      answer(404, { name: 'not_found' });
    });
  });
  const read = (m) => ({
    to: m.to[0],
    subject: m.subject,
    text: m.text,
    code: m.text.match(/^\d{6}$/m)?.[0] ?? null,
    token: m.text.match(/^[A-Za-z0-9_-]{43}$/m)?.[0] ?? null,
    at: m.at
  });
  const to = (address) => sent.filter((m) => m.to.includes(String(address).toLowerCase())).map(read);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const origin = `http://127.0.0.1:${server.address().port}`;
      resolve({
        origin,
        sent,
        to,
        code: (address) => to(address).at(-1)?.code ?? null,
        token: (address) => to(address).at(-1)?.token ?? null,
        async next(address, { after = 0, timeout = 10000 } = {}) {
          const until = Date.now() + timeout;
          for (;;) {
            const m = to(address).filter((x) => x.at > after).at(-1);
            if (m) return m;
            if (Date.now() > until) throw new Error(`No mail to ${address} within ${timeout} ms`);
            await new Promise((r) => setTimeout(r, 50));
          }
        },
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

function writeMailEntry(dir, sink, index = path.join(SERVER_DIR, 'src', 'index.js')) {
  const from = JSON.stringify(index.split(path.sep).join('/'));
  const file = path.join(dir, 'mail-entry.mjs');
  fs.writeFileSync(
    file,
    `// Written by test/fixtures/real-server.js: the account server with its mail going to ${sink}.
import worker from ${from};
export * from ${from};
const SINK = ${JSON.stringify(sink)};
const RESEND = ${JSON.stringify(RESEND_ORIGIN)};
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const address = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(address);
  if (url.origin === RESEND) return real(SINK + url.pathname, init);
  return real(input, init);
};
export default worker;
`
  );
  return file;
}

function writeConfig(dir, { vars, limiters, files, previewHost, sink }) {
  const config = parseJsonc(fs.readFileSync(path.join(SERVER_DIR, 'wrangler.jsonc'), 'utf8'));
  delete config.env;
  delete config.$schema;
  if (!limiters) delete config.ratelimits;
  config.rules = (config.rules || []).map((rule) => ({ ...rule, fallthrough: false }));
  config.main = sink ? writeMailEntry(dir, sink) : path.join(SERVER_DIR, 'src', 'index.js');
  if (files) config.r2_buckets = [{ binding: 'WORKSPACE_FILES', bucket_name: 'rukoo-workspace-files-test' }];
  else delete config.r2_buckets;
  config.vars = {
    ...config.vars,
    ...VARS,
    ...(previewHost ? { WORKSPACE_PREVIEW_HOSTS: previewHost } : {}),
    ...(sink ? { MAIL_FROM } : {}),
    ...vars
  };
  const file = path.join(dir, 'wrangler.json');
  fs.writeFileSync(file, JSON.stringify(config));
  return file;
}

async function startWorker(unstable_startWorker, { configPath, port, persist, logLevel, mail = false }) {
  const worker = await unstable_startWorker({
    config: configPath,
    bindings: {
      PEPPER: { type: 'secret_text', value: PEPPER },
      INVITE_CODES: { type: 'secret_text', value: INVITE },
      ...(mail ? { RESEND_API_KEY: { type: 'secret_text', value: MAIL_KEY } } : {})
    },
    envFiles: [],
    dev: {
      server: { hostname: '127.0.0.1', port },
      inspector: false,
      watch: false,
      liveReload: false,
      persist,
      logLevel
    }
  });
  let timer = null;
  try {
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`The Worker wasn't ready after ${START_TIMEOUT / 1000} s`)), START_TIMEOUT);
    });
    await Promise.race([worker.ready, late]);
    clearTimeout(timer);
    const url = (await worker.url).href.replace(/\/$/, '');
    if (Number(new URL(url).port) !== port) throw new Error(`The Worker bound ${url} instead of port ${port}`);
    return { worker, url };
  } catch (err) {
    clearTimeout(timer);
    await worker.dispose().catch(() => {});
    throw err;
  }
}

async function startRealServer({ vars = {}, port = null, limiters = false, logLevel = 'error', files = true, mail = false } = {}) {
  if (!realServerAvailable()) throw unavailableError();
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';
  const { unstable_startWorker } = createRequire(path.join(SERVER_DIR, 'package.json'))('wrangler');
  const pages = await require(PREVIEW_PAGES).startPreviewServer();
  const sink = mail ? await startMailSink() : null;
  const dir = tempDir('rukoo-real-server-');
  const settings = {
    configPath: writeConfig(dir, { vars, limiters, files, previewHost: pages.host, sink: sink && sink.origin }),
    persist: path.join(dir, 'state'),
    logLevel,
    mail: Boolean(sink)
  };

  let worker = null;
  let url = null;
  async function startOn(at) {
    try {
      ({ worker, url } = await startWorker(unstable_startWorker, { ...settings, port: at }));
    } catch (err) {
      releasePort(at);
      throw err;
    }
  }
  try {
    if (port !== null) {
      const at = Number(port);
      if (!claimPort(at)) throw new Error(`Port ${at} on 127.0.0.1 is in use by another test server (${lockFile(at)})`);
      if (!(await portFree(at))) {
        releasePort(at);
        throw new Error(`Port ${at} on 127.0.0.1 is in use`);
      }
      await startOn(at);
    } else {
      let tries = 0;
      let last = null;
      for (const at of candidatePorts()) {
        if (tries >= PORT_TRIES) break;
        if (!claimPort(at)) continue;
        if (!(await portFree(at))) {
          releasePort(at);
          continue;
        }
        tries++;
        try {
          await startOn(at);
          break;
        } catch (err) {
          if (await portFree(at)) throw err;
          last = err;
        }
      }
      if (!worker) throw last || new Error(`No free port from ${PORT_FIRST} to ${PORT_FIRST + PORT_COUNT - 1}`);
    }
  } catch (err) {
    removeDir(dir);
    await pages.close();
    await sink?.close();
    throw err;
  }
  const boundPort = Number(new URL(url).port);

  async function stop() {
    const w = worker;
    worker = null;
    if (w) await w.dispose();
  }
  async function start() {
    if (worker) return;
    let free = await portFree(boundPort);
    for (let i = 0; !free && i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      free = await portFree(boundPort);
    }
    if (!free) throw new Error(`Port ${boundPort} on 127.0.0.1 was taken while the server was stopped`);
    ({ worker } = await startWorker(unstable_startWorker, { ...settings, port: boundPort }));
  }

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    try {
      await stop();
    } finally {
      releasePort(boundPort);
      removeDir(dir);
      await pages.close();
      await sink?.close();
    }
  }

  return { ...seeding(url, { pages }), dir, lockFile: lockFile(boundPort), previewOrigin: pages.origin, mail: sink, stop, start, close };
}

function connectRealServer(url, { previews = null } = {}) {
  const base = serverUrl(url);
  if (!base) throw new Error(`Not a server address Rukoo may talk to: ${url}`);
  return seeding(base, { previews });
}

function seeding(url, { pages = null, previews = null } = {}) {
  const canonical = serverUrl(url);

  async function call(method, route, { body, token, headers = {}, timeout = 30000 } = {}) {
    const h = { accept: 'application/json', ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (token) h.authorization = `Bearer ${token}`;
    const res = await fetch(url + route, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout)
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (_) {
      json = null;
    }
    return { status: res.status, body: json, text, headers: res.headers };
  }

  async function expect(statuses, promise, what) {
    const r = await promise;
    if (![].concat(statuses).includes(r.status)) throw new Error(`${what}: ${r.status} ${r.text}`);
    return r.body;
  }

  let counter = 0;
  const newEmail = () => `person-${++counter}-${crypto.randomBytes(4).toString('hex')}@example.com`;

  async function seedAccount({ email = newEmail(), password = null, device = { name: 'Seeded', platform: 'linux' } } = {}) {
    let body;
    let recoveryKey = null;
    if (!password) {
      const b64 = (n) => crypto.randomBytes(n).toString('base64url');
      const sealedShape = () => {
        const bytes = crypto.randomBytes(61);
        bytes[0] = 1;
        return bytes.toString('base64url');
      };
      body = {
        email: email.trim().toLowerCase(),
        invite: INVITE,
        kdf: { alg: 'argon2id', m: 65536, t: 3, p: 1 },
        salt: b64(16),
        authKey: b64(32),
        wrappedKey: sealedShape(),
        recoveryAuth: b64(32),
        recoveryWrappedKey: sealedShape(),
        device
      };
    } else {
      const k = keys();
      const salt = crypto.randomBytes(16);
      const dataKey = crypto.randomBytes(32);
      const recovery = crypto.randomBytes(20);
      const { authKey, wrapKey } = await k.passwordKeys(password, salt, k.DEFAULT_KDF, canonical);
      const { recoveryAuth, recoveryWrap } = k.recoveryKeys(recovery, canonical);
      body = {
        email: k.normalizeEmail(email),
        invite: INVITE,
        kdf: k.DEFAULT_KDF,
        salt: k.b64u(salt),
        authKey: k.b64u(authKey),
        wrappedKey: k.b64u(k.wrapDataKey(wrapKey, dataKey)),
        recoveryAuth: k.b64u(recoveryAuth),
        recoveryWrappedKey: k.b64u(k.wrapDataKey(recoveryWrap, dataKey)),
        device
      };
      recoveryKey = k.formatRecoveryKey(recovery);
    }
    const made = await expect(201, call('POST', '/v1/signup', { body }), 'sign-up');
    return { email: body.email, password, token: made.token, account: made.account, recoveryKey };
  }

  const ws = (id, rest = '') => `/v1/workspaces/${id}${rest}`;
  const as = (person, extra = {}) => ({ token: person.token, ...extra });

  async function channels(person, wsId) {
    return (await expect(200, call('GET', ws(wsId, '/channels'), as(person)), 'channels')).channels;
  }

  async function seedWorkspace(person, { name = 'Acme', displayName = 'Olga Owner' } = {}) {
    const made = await expect(201, call('POST', '/v1/workspaces', as(person, { body: { name, displayName } })), 'workspace');
    const id = made.workspace.id;
    const general = (await channels(person, id)).find((c) => c.name === 'general');
    return { id, owner: person, me: made.me, general: general ? general.id : null };
  }

  async function createInvite(person, wsId, body = { role: 'member' }) {
    const made = await expect(201, call('POST', ws(wsId, '/invites'), as(person, { body })), 'invite');
    return { invite: made.invite, secret: made.secret, link: `${canonical}/join#w=${wsId}&i=${made.secret}` };
  }

  async function seedMember(w, person, name, { role = 'member', channels: into = [], joinGeneral = true } = {}) {
    const { secret } = await createInvite(w.owner, w.id, { role, channels: into });
    const joined = await expect([200, 201], call('POST', ws(w.id, '/join'), as(person, { body: { invite: secret, name } })), 'join');
    if (joinGeneral && role !== 'guest' && w.general) {
      const general = (await channels(person, w.id)).find((c) => c.id === w.general);
      if (general && !general.joined) await expect(200, call('POST', ws(w.id, `/channels/${w.general}/join`), as(person)), 'join general');
    }
    return joined.me;
  }

  async function seedTeam({ name = 'Acme', displayName = 'Olga', password } = {}) {
    const olga = await seedAccount();
    const bart = await seedAccount({ password });
    const ws = await seedWorkspace(olga, { name, displayName });
    const bartMe = await seedMember(ws, bart, 'Bart');
    return { olga, bart, ws, bartMe };
  }

  async function seedChannel(person, wsId, { name = 'project', visibility = 'workspace', members = [] } = {}) {
    const made = await expect(201, call('POST', ws(wsId, '/channels'), as(person, { body: { name, visibility } })), 'channel');
    for (const member of members) {
      await expect([200, 201, 204], call('POST', ws(wsId, `/channels/${made.channel.id}/members`), as(person, { body: { member } })), 'add to channel');
    }
    return made.channel;
  }

  async function seedDm(person, wsId, memberIds) {
    return (await expect([200, 201], call('POST', ws(wsId, '/dms'), as(person, { body: { members: memberIds } })), 'dm')).dm;
  }

  async function block(person, wsId, memberId) {
    return (await expect([200, 201], call('POST', ws(wsId, '/blocks'), as(person, { body: { member: memberId } })), 'block')).block;
  }

  async function access(person, wsId, conversation) {
    let cursor = null;
    let grant = null;
    for (;;) {
      const route = ws(wsId, `/changes${cursor ? `?after=${encodeURIComponent(cursor)}` : ''}`);
      const page = await expect(200, call('GET', route, as(person)), 'feed');
      const room = page.changes.find((c) => c.conversation === conversation);
      if (room) grant = room.grant;
      cursor = page.next;
      if (!page.more) break;
    }
    const meta = await expect(200, call('GET', ws(wsId), as(person)), 'workspace');
    return { grant, generation: meta.workspace.generation, time: meta.workspace.time };
  }

  async function post(person, wsId, conversation, text, extra = {}) {
    const a = await access(person, wsId, conversation);
    const body = { operationId: uuidv7(a.time), grant: a.grant, generation: a.generation, text, ...extra };
    return expect(201, call('POST', ws(wsId, `/conversations/${conversation}/messages`), as(person, { body })), 'post');
  }

  async function redact(person, wsId, conversation, messageId) {
    return expect(200, call('POST', ws(wsId, `/conversations/${conversation}/messages/${messageId}/redact`), as(person)), 'redact');
  }

  async function read(person, wsId, conversation, seq) {
    return expect(200, call('POST', ws(wsId, `/conversations/${conversation}/read`), as(person, { body: { seq } })), 'read');
  }

  const wid = (w) => (typeof w === 'string' ? w : w.id);

  async function react(person, w, conversation, message, emoji, on = true) {
    const route = ws(wid(w), `/conversations/${conversation}/messages/${message}/react`);
    return expect(200, call('POST', route, as(person, { body: { emoji, on } })), 'react');
  }

  async function upload(person, w, conversation, { name = 'file.bin', type, bytes = Buffer.from('hello'), width, height } = {}) {
    const data = Buffer.from(bytes);
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    const body = { name, type, size: data.length, sha256, width, height };
    const route = ws(wid(w), '/conversations/' + conversation + '/uploads');
    const reserved = await expect(201, call('POST', route, as(person, { body })), 'reserve upload');
    const put = await fetch(reserved.put.url, { method: 'PUT', body: data, signal: AbortSignal.timeout(30000) });
    if (put.status !== 200) throw new Error('upload: ' + put.status + ' ' + await put.text());
    return { id: reserved.upload.id, expiresAt: reserved.upload.expiresAt, name, type: type ?? 'application/octet-stream', size: data.length, sha256 };
  }

  async function download(person, w, conversation, file) {
    const asked = await call('POST', ws(wid(w), `/conversations/${conversation}/files/${file}/download`), as(person));
    if (asked.status !== 200) return { status: asked.status, headers: asked.headers, bytes: null, body: asked.body };
    const res = await fetch(asked.body.url, { signal: AbortSignal.timeout(30000) });
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, bytes, link: asked.body };
  }

  async function previewPage(spec = {}) {
    if (pages) return pages.page(spec);
    if (!previews) throw new Error('previewPage needs the page server: pass { previews } to connectRealServer');
    const res = await fetch(`${previews}/pages`, { method: 'POST', body: JSON.stringify(spec), signal: AbortSignal.timeout(10000) });
    return (await res.json()).url;
  }

  async function seedAgent(person, w, { name = 'Clark', answers = 'everyone', members, agents = false } = {}) {
    const body = { name, answers, agents, ...(members ? { members } : {}) };
    return expect(201, call('POST', ws(wid(w), '/agents'), as(person, { body })), 'agent');
  }

  function agentCall(key, method, route, options = {}) {
    return call(method, route, { ...options, token: key });
  }

  async function agentReply(key, w, conversation, { trigger, text, mentions = [], part = 0, operationId } = {}) {
    const a = await access({ token: key }, wid(w), conversation);
    const body = { operationId: operationId ?? uuidv7(a.time), grant: a.grant, generation: a.generation, text, mentions, trigger, part };
    return expect([200, 201], call('POST', ws(wid(w), `/conversations/${conversation}/messages`), { token: key, body }), 'agent reply');
  }

  return {
    url, inviteCode: INVITE, pepper: PEPPER, call, seedAccount, seedWorkspace, createInvite, seedMember,
    seedTeam, seedChannel, seedDm, block, channels, access, post, redact, read, react, upload, download,
    previewPage, seedAgent, agentCall, agentReply
  };
}

function uuidv7(time = Date.now()) {
  const bytes = crypto.randomBytes(16);
  let t = BigInt(time);
  for (let i = 5; i >= 0; i--) {
    bytes[i] = Number(t & 0xffn);
    t >>= 8n;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function mention(text, needle, actor, from = 0) {
  const i = text.indexOf(needle, from);
  if (i < 0) throw new Error(`"${needle}" isn't in the text`);
  return { actor, start: Buffer.byteLength(text.slice(0, i)), end: Buffer.byteLength(text.slice(0, i + needle.length)) };
}

module.exports = {
  startRealServer, connectRealServer, realServerAvailable, skipWithoutServer, liveTest, uuidv7, mention,
  INVITE, PEPPER, parseJsonc, startMailSink, writeMailEntry, MAIL_KEY, MAIL_FROM
};
