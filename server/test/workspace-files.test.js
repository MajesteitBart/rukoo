import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, inject, it } from 'vitest';
import { fromBase64url, hmac, toBase64url, utf8 } from '../src/bytes.js';
import { resolvesPublic, unfurl } from '../src/previews.js';
import {
  DAY, HOUR, MINUTE, ORIGIN, alarm, alarmAt, api, bucketKeys, cancel, events, fileBytes, fileRequest,
  inRoom, linkTo, newMember, newWorkspace, postIn, putBytes, redact, reserveIn, route, sendAndWait,
  sha256hex, sync, table, upload, uploadIn, uuidv7, workspaceSql, workspaceStub
} from './helpers.js';

const SLOW = { timeout: 20000 };
const text = (s) => new TextEncoder().encode(s);
const eventsIn = (ws, query = '', version = null) => events(ws.person, ws.id, ws.general, query, version);

const leaveGeneral = (ws, member) =>
  api('DELETE', route(ws, `/channels/${ws.general}/members/me`), { token: member.person.token });

async function newChannel(ws, name) {
  const made = await api('POST', route(ws, '/channels'), { token: ws.person.token, body: { name, visibility: 'workspace' } });
  return made.body.channel.id;
}

async function signed(id, claims) {
  const payload = toBase64url(utf8(JSON.stringify({ w: id, ...claims })));
  const mac = toBase64url(await hmac(env.PEPPER, `workspace-file\n${payload}`));
  return `${ORIGIN}/v1/workspaces/${id}/files/${payload}.${mac}`;
}

async function swapBucket(id, make) {
  await runInDurableObject(workspaceStub(id), (instance) => {
    const real = instance.env;
    instance.putBack = () => (instance.env = real);
    instance.env = { ...real, WORKSPACE_FILES: make(real.WORKSPACE_FILES, instance) };
  });
  return () => runInDurableObject(workspaceStub(id), (instance) => instance.putBack());
}

const PREVIEW_ORIGIN = inject('previewOrigin');
const HERE = { WORKSPACE_PREVIEW_HOSTS: inject('previewHost') };
const RULES = { own: new Set(['accounts.example']), exempt: new Set() };
const PUBLIC = '93.184.215.14';

async function previewPage(spec) {
  return (await (await fetch(`${PREVIEW_ORIGIN}/pages`, { method: 'POST', body: JSON.stringify(spec) })).json()).url;
}

const htmlPage = (html) => new Response(html, { headers: { 'content-type': 'text/html' } });

function dnsStandIn(zone, asked = []) {
  return async (address, init) => {
    const u = new URL(address);
    expect(`${u.origin}${u.pathname}`).toBe('https://cloudflare-dns.com/dns-query');
    expect(init.headers.accept).toBe('application/dns-json');
    const type = u.searchParams.get('type');
    let name = u.searchParams.get('name');
    asked.push(`${name} ${type}`);
    const Answer = [];
    for (let hop = 0; hop < 10; hop++) {
      const entry = zone[name];
      if (entry === 'fail') return new Response('busy', { status: 503 });
      if (entry === undefined) return Response.json({ Status: 3, Answer });
      if (!entry.CNAME) {
        for (const data of entry[type] ?? []) Answer.push({ name, type: type === 'A' ? 1 : 28, TTL: 60, data });
        break;
      }
      Answer.push({ name, type: 5, TTL: 60, data: `${entry.CNAME}.` });
      if (entry.stop) break;
      name = entry.CNAME;
    }
    return Response.json({ Status: 0, Answer });
  };
}

const ZONE = {
  'public.example': { A: [PUBLIC], AAAA: ['2606:4700::1111'] },
  'v4only.example': { A: [PUBLIC] },
  'loopback.example': { A: ['127.0.0.1'] },
  'private.example': { A: ['10.20.30.40'] },
  'mapped.example': { A: [PUBLIC], AAAA: ['::ffff:127.0.0.1'] },
  'mapped-hex.example': { AAAA: ['::ffff:7f00:1'] },
  'mixed.example': { A: [PUBLIC, '192.168.1.10'] },
  'alias.example': { CNAME: 'hop.example' },
  'hop.example': { CNAME: 'inside.example' },
  'inside.example': { A: ['172.16.5.5'] },
  'cut.example': { CNAME: 'inside.example', stop: true },
  'cut-public.example': { CNAME: 'public.example', stop: true },
  'broken.example': 'fail',
  'empty.example': {},
  'garbled.example': { A: ['not an address'] }
};

async function postLinks(ws, words, vars = {}) {
  const sent = await sendAndWait(ws.person, ws.id, ws.general, { text: words }, { ...HERE, ...vars });
  expect(sent.status).toBe(201);
  const log = (await eventsIn(ws, `?after=${sent.body.seq - 1}`)).body.events;
  return {
    sent: sent.body,
    message: log.find((e) => e.id === sent.body.messageId),
    previewed: log.filter((e) => e.kind === 'message.previewed' && e.target === sent.body.messageId)
  };
}

async function unfurlWith(ws, message, addresses, answer, dns) {
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => answer(typeof input === 'string' ? input : input.url);
  try {
    const rules = { own: new Set(), exempt: new Set(), dns };
    await unfurl(env, { workspace: ws.id, conversation: ws.general, message }, addresses, rules);
  } finally {
    globalThis.fetch = real;
  }
}

describe('reserving and uploading', SLOW, () => {
  it('reserves an upload with a put link, takes its bytes into the bucket once, and makes it ready', async () => {
    const ws = await newWorkspace();
    const bytes = text('The quarterly numbers');
    const res = await reserveIn(ws, { bytes, name: '  notes.txt ' });
    expect(res.status).toBe(201);
    const link = new RegExp(`^https://accounts\\.example/v1/workspaces/${ws.id}/files/[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]{43}$`);
    expect(res.body).toEqual({
      upload: { id: expect.stringMatching(/^f_[A-Za-z0-9_-]{22}$/), expiresAt: expect.any(Number) },
      put: { url: expect.stringMatching(link), expiresAt: res.body.upload.expiresAt }
    });
    expect(res.body.upload.expiresAt - Date.now()).toBeGreaterThan(59 * MINUTE);
    expect(res.body.upload.expiresAt - Date.now()).toBeLessThanOrEqual(HOUR);
    expect(await workspaceSql(ws.id, 'SELECT name, type, size, state, key FROM upload')).toEqual([
      { name: 'notes.txt', type: 'text/plain', size: bytes.length, state: 'reserved', key: null }
    ]);
    expect(await fileBytes(ws.id)).toBe(bytes.length);

    const put = await putBytes(res.body.put.url, bytes);
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ upload: { id: res.body.upload.id, ready: true } });
    const [row] = await workspaceSql(ws.id, 'SELECT state, key FROM upload');
    expect(row).toEqual({ state: 'ready', key: expect.stringMatching(new RegExp(`^ws/${ws.id}/[A-Za-z0-9_-]{22}$`)) });
    const stored = await env.WORKSPACE_FILES.get(row.key);
    expect(new TextDecoder().decode(await stored.arrayBuffer())).toBe('The quarterly numbers');
    expect(stored.httpMetadata.contentType).toBe('text/plain');
    expect(await table(ws.id, 'attempt')).toEqual([]);
    expect(await fileBytes(ws.id)).toBe(bytes.length);
    const again = await putBytes(res.body.put.url, bytes);
    expect([again.status, again.body.error]).toEqual([409, 'invalid_state']);
    const moved = await reserveIn(ws, { bytes }, { WORKSPACE_FILES_ORIGIN: 'https://files.example' });
    expect(moved.body.put.url.startsWith(`https://files.example/v1/workspaces/${ws.id}/files/`)).toBe(true);
  });

  it('refuses bytes of another length or digest, and deletes a failed write once it can no longer land', async () => {
    const ws = await newWorkspace();
    const bytes = text('exactly this');
    const reserved = (await reserveIn(ws, { bytes })).body;
    const short = await putBytes(reserved.put.url, text('exactly'));
    expect([short.status, short.body.field]).toEqual([400, 'size']);
    // Nothing was started for it.
    expect(await table(ws.id, 'attempt')).toEqual([]);
    const wrong = await putBytes(reserved.put.url, text('exactly that'));
    expect([wrong.status, wrong.body.field]).toEqual([400, 'sha256']);
    // The attempt's key went to the trash, and is counted there until the alarm deleted it.
    const trash = await workspaceSql(ws.id, 'SELECT key, size FROM trash');
    expect(trash).toEqual([{ key: expect.stringMatching(/^ws\//), size: bytes.length }]);
    expect(await fileBytes(ws.id)).toBe(2 * bytes.length);
    expect(await env.WORKSPACE_FILES.head(trash[0].key)).toBeNull();
    // A failed write's key waits until its object can no longer land, and is counted meanwhile.
    await alarm(ws.id);
    expect(await workspaceSql(ws.id, 'SELECT size FROM trash')).toEqual([{ size: bytes.length }]);
    expect(await fileBytes(ws.id)).toBe(2 * bytes.length);
    await workspaceSql(ws.id, 'UPDATE trash SET at = ?', Date.now() - 1);
    await alarm(ws.id);
    expect(await table(ws.id, 'trash')).toEqual([]);
    expect(await fileBytes(ws.id)).toBe(bytes.length);
    expect((await putBytes(reserved.put.url, bytes)).status).toBe(200);
  });

  it('refuses a put link that is expired, forged, for another workspace or a download, and an expired upload', async () => {
    const ws = await newWorkspace();
    const other = await newWorkspace();
    const bytes = text('late');
    const reserved = (await reserveIn(ws, { bytes })).body;
    const past = await signed(ws.id, { k: 'put', f: reserved.upload.id, key: null, exp: Date.now() - 1 });
    expect((await putBytes(past, bytes)).body.error).toBe('expired');
    // Another first character always changes the MAC's bytes; the last carries only two bits, so "AA" there could
    // still decode to the real MAC.
    const [payload, mac] = reserved.put.url.split('/files/')[1].split('.');
    const forged = `${ORIGIN}/v1/workspaces/${ws.id}/files/${payload}.${mac[0] === 'A' ? 'B' : 'A'}${mac.slice(1)}`;
    expect((await putBytes(forged, bytes)).status).toBe(404);
    expect((await putBytes(reserved.put.url.replace(ws.id, other.id), bytes)).status).toBe(404);
    expect((await fileRequest(reserved.put.url)).status).toBe(404);
    await workspaceSql(ws.id, 'UPDATE upload SET expiresAt = ?', Date.now() - 1);
    const expired = await putBytes(reserved.put.url, bytes);
    expect([expired.status, expired.body.error]).toEqual([409, 'invalid_state']);
  });
});

describe('sending files', SLOW, () => {
  it('checks the list of files, posts nothing while one is unavailable, and keeps retries matching', async () => {
    const ws = await newWorkspace();
    const mila = await newMember(ws, 'Mila', { channels: [ws.general] });
    const design = await newChannel(ws, 'design');
    const ready = await uploadIn(ws);
    for (const attachments of [ready.id, [ready.id, ready.id], ['f_short'], [7], Array.from({ length: 11 }, () => ready.id)]) {
      const res = await postIn(ws, 'x', { attachments });
      expect([res.status, res.body.field]).toEqual([400, 'attachments']);
    }
    const waiting = (await reserveIn(ws)).body.upload.id;
    const theirs = (await upload(mila.person, ws.id, ws.general)).id;
    const otherRoom = (await upload(ws.person, ws.id, design)).id;
    const expired = (await uploadIn(ws)).id;
    await workspaceSql(ws.id, 'UPDATE upload SET expiresAt = ? WHERE id = ?', Date.now() - 1, expired);
    const missing = 'f_AAAAAAAAAAAAAAAAAAAAAA';
    const head = (await eventsIn(ws)).body.head;
    const res = await postIn(ws, 'files', { attachments: [ready.id, waiting, theirs, otherRoom, expired, missing] });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'files_unavailable', files: [waiting, theirs, otherRoom, expired, missing] });
    expect((await eventsIn(ws)).body.head).toBe(head);
    expect(await workspaceSql(ws.id, 'SELECT state FROM upload WHERE id = ?', ready.id)).toEqual([{ state: 'ready' }]);

    // Sent once, a file is gone for a second message, but the retry of the first gets its first answer.
    const operationId = uuidv7();
    const first = await postIn(ws, 'once', { attachments: [ready.id], operationId });
    expect(first.status).toBe(201);
    const retry = await postIn(ws, 'once', { attachments: [ready.id], operationId });
    expect([retry.status, retry.body]).toEqual([200, first.body]);
    // The same operation with other files is a different message.
    expect((await postIn(ws, 'once', { operationId })).body.error).toBe('operation_conflict');
    const twice = await postIn(ws, 'twice', { attachments: [ready.id] });
    expect(twice.body).toMatchObject({ error: 'files_unavailable', files: [ready.id] });

    // A message without files hashes what it hashed before files existed: conversation, text, mentions and root.
    const plainOperation = uuidv7();
    const plain = (await postIn(ws, 'plain', { operationId: plainOperation })).body;
    const [{ opHash }] = await workspaceSql(
      ws.id,
      'SELECT opHash FROM event WHERE seq = ? AND conversation = (SELECT n FROM conversation WHERE id = ?)',
      plain.seq,
      ws.general
    );
    const before = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(JSON.stringify([ws.general, 'plain', [], null]))));
    expect(new Uint8Array(opHash)).toEqual(before.slice(0, 16));
    expect((await postIn(ws, 'plain', { operationId: plainOperation, attachments: [] })).status).toBe(200);
  });
});

describe('downloading', SLOW, () => {
  it('gives a member a 60-second link that serves the file as plain bytes, and none for a file they cannot see', async () => {
    const ws = await newWorkspace();
    const mila = await newMember(ws, 'Mila', { channels: [ws.general] });
    const bytes = text('%PDF-1.7 a report');
    const made = await uploadIn(ws, { bytes, name: 'Résumé "final" ✓.pdf', type: 'application/pdf' });
    expect((await linkTo(ws, (await uploadIn(ws)).id)).status).toBe(404);
    const sent = (await postIn(ws, 'The report', { attachments: [made.id] })).body;

    const link = await linkTo(ws, made.id, mila.person);
    expect(link.status).toBe(200);
    expect(link.body).toEqual({
      url: expect.stringMatching(new RegExp(`^https://accounts\\.example/v1/workspaces/${ws.id}/files/`)),
      expiresAt: expect.any(Number),
      name: 'Résumé "final" ✓.pdf',
      type: 'application/pdf',
      size: bytes.length,
      sha256: await sha256hex(bytes)
    });
    expect(link.body.expiresAt - Date.now()).toBeGreaterThan(55 * 1000);
    expect(link.body.expiresAt - Date.now()).toBeLessThanOrEqual(60 * 1000);
    const got = await fileRequest(link.body.url);
    expect(got.status).toBe(200);
    expect(new TextDecoder().decode(got.bytes)).toBe('%PDF-1.7 a report');
    const names = ['content-type', 'content-disposition', 'content-length', 'x-content-type-options', 'content-security-policy'];
    expect(Object.fromEntries([...names, 'cache-control'].map((name) => [name, got.headers.get(name)]))).toEqual({
      'content-type': 'application/pdf',
      'content-disposition':
        `attachment; filename="R_sum_ _final_ _.pdf"; filename*=UTF-8''R%C3%A9sum%C3%A9%20%22final%22%20%E2%9C%93.pdf`,
      'content-length': String(bytes.length),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, no-store'
    });
    // A link past its time says so with 410; one that was never signed is nothing.
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(/\/files\/([^.]+)\./.exec(link.body.url)[1])));
    expect(claims).toMatchObject({ k: 'get', w: ws.id, f: made.id, exp: link.body.expiresAt });
    expect((await fileRequest(await signed(ws.id, { ...claims, exp: Date.now() - 1 }))).status).toBe(410);

    // A type that could run in a browser is served as plain bytes.
    const html = await uploadIn(ws, { bytes: text('<script>alert(1)</script>'), name: 'page.html', type: 'text/html' });
    const svg = await uploadIn(ws, { bytes: text('<svg/>'), name: 'icon.svg', type: 'image/svg+xml' });
    const png = await uploadIn(ws, { bytes: text('png'), name: 'a.png', type: 'image/png' });
    await postIn(ws, 'files', { attachments: [html.id, svg.id, png.id] });
    const typeOf = async (file) => (await fileRequest((await linkTo(ws, file.id)).body.url)).headers.get('content-type');
    const bytesOnly = 'application/octet-stream';
    expect([await typeOf(html), await typeOf(svg), await typeOf(png)]).toEqual([bytesOnly, bytesOnly, 'image/png']);

    // Not through another room, not below the floor, and not for someone outside the room.
    expect((await linkTo(ws, made.id, ws.person, await newChannel(ws, 'design'))).status).toBe(404);
    await workspaceSql(ws.id, 'UPDATE conversation SET floor = ? WHERE id = ?', sent.seq + 1, ws.general);
    expect((await linkTo(ws, made.id)).status).toBe(404);
    await workspaceSql(ws.id, 'UPDATE conversation SET floor = 1 WHERE id = ?', ws.general);
    expect((await linkTo(ws, made.id)).status).toBe(200);
    await leaveGeneral(ws, mila);
    expect((await linkTo(ws, made.id, mila.person)).body).toMatchObject({ error: 'not_found', scope: 'conversation' });
  });
});

describe('the trash and deleting a workspace', SLOW, () => {
  it('takes the files of removed messages, deletes them on the alarm, and counts them while the bucket fails', async () => {
    const ws = await newWorkspace();
    const bytes = text('soon gone');
    const made = await uploadIn(ws, { bytes });
    const sent = (await postIn(ws, 'oops', { attachments: [made.id] })).body;
    const link = (await linkTo(ws, made.id)).body.url;
    await redact(ws, sent.messageId);
    expect(await table(ws.id, 'upload')).toEqual([]);
    expect(await workspaceSql(ws.id, 'SELECT size FROM trash')).toEqual([{ size: bytes.length }]);
    // Still counted until the delete happened, and the removal asked for the alarm soon.
    expect(await fileBytes(ws.id)).toBe(bytes.length);
    expect((await linkTo(ws, made.id)).status).toBe(404);
    expect((await alarmAt(ws.id)) - Date.now()).toBeLessThan(15 * 1000);
    await alarm(ws.id);
    expect(await bucketKeys(ws.id)).toEqual([]);
    expect(await fileBytes(ws.id)).toBe(0);
    expect((await fileRequest(link)).status).toBe(404);

    await postIn(ws, 'old', { attachments: [(await uploadIn(ws)).id] });
    await workspaceSql(ws.id, 'UPDATE event SET at = ?', Date.now() - 100 * DAY);
    await alarm(ws.id);
    expect(await table(ws.id, 'upload')).toEqual([]);
    expect(await bucketKeys(ws.id)).toEqual([]);
    expect(await fileBytes(ws.id)).toBe(0);

    // A bucket that fails leaves the trash and its count, and the alarm tries again later.
    await cancel(ws, (await uploadIn(ws)).id);
    const down = async () => {
      throw new Error('bucket down');
    };
    const putBack = await swapBucket(ws.id, () => ({ delete: down }));
    await alarm(ws.id);
    await putBack();
    expect(await workspaceSql(ws.id, 'SELECT size FROM trash')).toEqual([{ size: 5 }]);
    expect(await fileBytes(ws.id)).toBe(5);
    expect((await alarmAt(ws.id)) - Date.now()).toBeGreaterThan(4 * MINUTE);
    await alarm(ws.id);
    expect(await table(ws.id, 'trash')).toEqual([]);
    expect(await fileBytes(ws.id)).toBe(0);
  });
});

describe('host names', () => {
  const check = (address, dns, rules = RULES, ms = 2000) =>
    resolvesPublic(new URL(address), { ...rules, dns }, AbortSignal.timeout(ms));

  it('refuses a host that leads to a private address, through aliases too, or whose lookup fails or finds none', async () => {
    const asked = [];
    const dns = dnsStandIn(ZONE, asked);
    const names = ['loopback', 'private', 'mapped', 'mapped-hex', 'mixed', 'alias', 'cut', 'broken', 'missing', 'empty'];
    for (const name of [...names, 'garbled']) expect(await check(`https://${name}.example/page`, dns), name).toBe(false);
    // An answer that stops at an alias is followed with a query for it.
    const followed = ['cut.example A', 'inside.example A', 'cut.example AAAA', 'inside.example AAAA'];
    expect(asked).toEqual(expect.arrayContaining(followed));
    expect(await check('https://public.example/', async () => htmlPage('<html>'))).toBe(false);
    expect(await check('https://public.example/', async () => Promise.reject(new TypeError('network down')))).toBe(false);
    const never = (address, init) =>
      new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    const started = Date.now();
    expect(await check('https://public.example/', never, RULES, 50)).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('making cards', SLOW, () => {
  let ws;

  let mila;

  beforeAll(async () => {
    ws = await newWorkspace('Acme', 'Olga');
    mila = await newMember(ws, 'Mila', { channels: [ws.general] });
  });

  it('makes a card of a page, with its image as a file of the message, and no activity', async () => {
    const spec = { title: 'Q3 &amp; the plan', description: 'All &quot;about&quot; it', site: 'Example News' };
    const url = await previewPage({ ...spec, image: { width: 1200, height: 630 } });
    const before = (await sync(mila.person, ws.id)).rooms.get(ws.general);
    const bytesBefore = await fileBytes(ws.id);
    const { sent, message, previewed } = await postLinks(ws, `Read this: ${url}.`);
    const image = { id: expect.stringMatching(/^f_/), name: 'preview.png', type: 'image/png', size: expect.any(Number) };
    Object.assign(image, { width: 1200, height: 630 });
    const card = { url, title: 'Q3 & the plan', description: 'All "about" it', site: 'Example News', image, video: false };
    expect(message.previews).toEqual([card]);
    expect(message.attachments).toEqual([]);
    expect(previewed).toEqual([
      {
        seq: sent.seq + 1,
        id: expect.stringMatching(/^e_/),
        kind: 'message.previewed',
        actor: ws.me.id,
        at: expect.any(Number),
        target: sent.messageId,
        targetSeq: sent.seq,
        previews: [card]
      }
    ]);
    // A card is no activity: Mila's room has the message unread, and lastAt is the message's.
    const after = (await sync(mila.person, ws.id)).rooms.get(ws.general);
    expect(after).toMatchObject({ unread: before.unread + 1, head: sent.seq + 1, lastAt: message.at });
    // Any member downloads the image like a file, and it is counted.
    const { id, size } = message.previews[0].image;
    const link = await linkTo(ws, id, mila.person);
    expect(link.body).toMatchObject({ name: 'preview.png', type: 'image/png', size });
    expect([...(await fileRequest(link.body.url)).bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect((await fileBytes(ws.id)) - bytesBefore).toBe(size);
  });

  it('fetches no page, redirect or image whose host leads to a private address, and cuts a long host to a site', async () => {
    const far = `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.example`;
    const extra = { 'news.example': { A: [PUBLIC] }, 'img-inside.example': { CNAME: 'private.example' } };
    const dns = dnsStandIn({ ...ZONE, ...extra, [`www.${far}`]: { A: [PUBLIC] } });
    const guarded = (await sendAndWait(ws.person, ws.id, ws.general, { text: 'cards come' })).body;
    const distant = (await sendAndWait(ws.person, ws.id, ws.general, { text: 'a card from far away' })).body;
    const fetched = [];
    const answer = (address) => {
      fetched.push(address);
      if (address === 'https://news.example/moved') {
        return new Response(null, { status: 302, headers: { location: 'http://loopback.example/admin' } });
      }
      if (address === 'https://news.example/story') {
        return htmlPage('<title>The story</title><meta property="og:image" content="https://img-inside.example/x.png">');
      }
      return htmlPage(address.includes(far) ? '<title>Far away</title>' : '<title>Inside</title>');
    };
    const addresses = ['https://alias.example/', 'https://news.example/moved', 'https://news.example/story'];
    await unfurlWith(ws, guarded.messageId, addresses, answer, dns);
    expect(fetched.sort()).toEqual(['https://news.example/moved', 'https://news.example/story']);
    await unfurlWith(ws, distant.messageId, [`https://www.${far}/`], answer, dns);
    const log = (await eventsIn(ws, `?after=${guarded.seq - 1}`)).body.events;
    expect(log.find((e) => e.id === guarded.messageId).previews).toEqual([
      { url: 'https://news.example/story', title: 'The story', description: '', site: 'news.example', image: null, video: false }
    ]);
    const [card] = log.find((e) => e.id === distant.messageId).previews;
    expect(card.title).toBe('Far away');
    expect(Array.from(card.site)).toHaveLength(100);
    expect(card.site).toBe(`${far.slice(0, 99)}…`);
  });
});

describe('cards on a message', SLOW, () => {
  it('lets the author take a card off, and removes the cards, their images and what they said with the message', async () => {
    const ws = await newWorkspace('Acme', 'Olga');
    const mila = await newMember(ws, 'Mila', { channels: [ws.general] });
    const first = await previewPage({ title: 'First', image: true });
    const second = await previewPage({ title: 'Second', image: true });
    const { sent, message } = await postLinks(ws, `${first} ${second}`);
    const { size } = message.previews[0].image;
    const kept = { previews: [message.previews[1]] };
    const remove = (person, url) =>
      api('POST', inRoom(ws, `/messages/${sent.messageId}/previews`), { token: person.token, body: { remove: url } });

    const theirs = await remove(mila.person, first);
    expect([theirs.status, theirs.body.error]).toEqual([403, 'forbidden']);
    const head = (await eventsIn(ws)).body.head;
    const res = await remove(ws.person, first);
    expect([res.status, res.body]).toEqual([200, kept]);
    const announced = { kind: 'message.previewed', actor: ws.me.id, target: sent.messageId, targetSeq: sent.seq, ...kept };
    expect((await eventsIn(ws, `?after=${head}`)).body.events).toEqual([expect.objectContaining(announced)]);
    expect((await linkTo(ws, message.previews[0].image.id)).status).toBe(404);
    expect(await workspaceSql(ws.id, 'SELECT size FROM trash')).toEqual([{ size }]);
    // Taking away a card that isn't there changes nothing.
    expect((await remove(ws.person, first)).body).toEqual(kept);
    expect((await eventsIn(ws)).body.head).toBe(head + 1);
    expect((await remove(ws.person, 7)).body.field).toBe('remove');

    await redact(ws, sent.messageId);
    expect(await table(ws.id, 'upload')).toEqual([]);
    expect(await workspaceSql(ws.id, 'SELECT size FROM trash')).toEqual([{ size }, { size }]);
    const log = (await eventsIn(ws)).body.events;
    const redacted = { seq: sent.seq, id: sent.messageId, kind: 'message.posted', actor: ws.me.id, at: message.at };
    expect(log.find((e) => e.id === sent.messageId)).toEqual({ ...redacted, redacted: true });
    // The events that announced cards keep their place and lose the addresses and titles they held.
    const emptied = expect.objectContaining({ target: sent.messageId, targetSeq: sent.seq, previews: [] });
    expect(log.filter((e) => e.kind === 'message.previewed')).toEqual([emptied, emptied]);
    for (const url of [first, second]) expect(JSON.stringify(log)).not.toContain(url);
  });

  it('publishes cards once, never to a removed message or one whose author took a card off, nor while deleting', async () => {
    const ws = await newWorkspace();
    const stub = workspaceStub(ws.id);
    const lateCard = { url: 'https://example.com/', title: 'Late', description: '', site: 'example.com', video: false };
    const card = (image) => ({ ...lateCard, image });
    const imageAt = (key) => ({ key, type: 'image/png', ext: 'png', size: 3, sha256: '0'.repeat(64), width: 1, height: 1 });
    const postNow = async (words) => (await sendAndWait(ws.person, ws.id, ws.general, { text: words })).body;

    // Cards still being made when the message is removed: the image they stored goes to the trash.
    const gone = await postNow('soon gone');
    const key = await stub.previewKey(ws.general, gone.messageId, 3);
    expect(key).toMatch(new RegExp(`^ws/${ws.id}/`));
    await env.WORKSPACE_FILES.put(key, 'png');
    await redact(ws, gone.messageId);
    expect(await stub.previewKey(ws.general, gone.messageId, 3)).toBeNull();
    expect(await stub.publishPreviews(ws.general, gone.messageId, [card(imageAt(key))], [])).toEqual({ published: false });
    expect(await workspaceSql(ws.id, 'SELECT key FROM trash')).toEqual([{ key }]);
    // The author took cards away before any came.
    const kept = await postNow('no cards please');
    const body = { remove: 'https://example.com/' };
    await api('POST', inRoom(ws, `/messages/${kept.messageId}/previews`), { token: ws.person.token, body });
    expect(await stub.publishPreviews(ws.general, kept.messageId, [card(null)], [])).toEqual({ published: false });
    expect((await eventsIn(ws)).body.events.filter((e) => e.kind === 'message.previewed')).toEqual([]);
    const once = await postNow('once');
    expect((await stub.publishPreviews(ws.general, once.messageId, [card(null)], [])).published).toBe(true);
    expect((await stub.publishPreviews(ws.general, once.messageId, [card(null)], [])).published).toBe(false);

    // While the workspace deletes its files, none are published, and their images and those whose write failed go to
    // the trash, for the Worker to delete.
    const late = await postNow('cards soon');
    const image = await stub.previewKey(ws.general, late.messageId, 3);
    const failed = await stub.previewKey(ws.general, late.messageId, 2);
    const answer = await runInDurableObject(stub, async (instance) => {
      instance.deleting += 1;
      try {
        return await instance.publishPreviews(ws.general, late.messageId, [card(imageAt(image))], [{ key: failed, size: 2 }]);
      } finally {
        instance.deleting -= 1;
      }
    });
    expect(answer).toEqual({ published: false, gone: true });
    const posted = await workspaceSql(ws.id, "SELECT previews FROM event WHERE kind = 'message.posted' AND seq = ?", late.seq);
    expect(posted).toEqual([{ previews: null }]);
    expect(await table(ws.id, 'attempt')).toEqual([]);
    // The whole trash: the first step's key, and from the deletion only those two.
    const trashed = await workspaceSql(ws.id, 'SELECT key FROM trash ORDER BY key');
    expect(trashed).toEqual([key, image, failed].sort().map((k) => ({ key: k })));
  });
});
