import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { fromBase64url } from '../src/bytes.js';
import { sign } from '../src/sigv4.js';
import { FakeS3, installFakeS3 } from './fixtures/fake-s3.js';
import {
  MINUTE, alarm, alarmAt, api, cancel, events, fileBytes, fileRequest, linkTo, newWorkspace,
  postIn, putBytes, redact, reserveIn, route, sendAndWait, sha256hex, table, uploadIn, workspaceSql
} from './helpers.js';

let s3, restore;
const text = (s) => new TextEncoder().encode(s);
const decode = (bytes) => new TextDecoder().decode(bytes);
const hush = () => vi.spyOn(console, 'error').mockImplementation(() => {});
const slowDown = (status = 503) => new Response('<Error><Code>SlowDown</Code></Error>', { status });
const failing = (op, status) => async (request, seen) => (seen === op ? slowDown(status) : undefined);
const xml = (body) => new Response(body, { headers: { 'content-type': 'application/xml' } });

function unsized(bytes, headers = {}) {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    }
  });
  return new Response(body, { headers });
}

beforeEach(() => {
  s3 = new FakeS3();
  restore = installFakeS3(s3);
});
afterEach(() => {
  restore();
  vi.restoreAllMocks();
});

it('matches the published AWS S3 range GET signature', async () => {
  const signed = await sign({
    host: 'examplebucket.s3.amazonaws.com', region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', time: Date.parse('2013-05-24T00:00:00Z'),
    method: 'GET', path: '/test.txt', headers: { Range: 'bytes=0-9' }
  });
  expect(signed.signature).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

describe('files in messages with an S3 store', { timeout: 20000 }, () => {
  const keysOf = (id) => s3.keys(`ws/${id}/`);
  const alarmIn = async (id) => (await alarmAt(id)) - Date.now();
  const removeWorkspace = (ws) => api('DELETE', route(ws), { token: ws.person.token });
  const getWorkspace = (ws) => api('GET', route(ws), { token: ws.person.token });
  const expectBusy = (res) =>
    expect([res.status, res.body.error, res.headers.get('retry-after')]).toEqual([503, 'unavailable', '30']);

  it('streams an upload in, signed and with its digest, and serves it as an attachment, with a length or none', async () => {
    const ws = await newWorkspace();
    const bytes = text('%PDF-1.7 the quarterly numbers');
    const name = 'Résumé "final" ✓.pdf';
    const reserved = (await reserveIn(ws, { bytes, name, type: 'application/pdf' })).body;
    const signedBefore = s3.signed;
    const put = await putBytes(reserved.put.url, bytes);
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ upload: { id: reserved.upload.id, ready: true } });
    const [row] = await workspaceSql(ws.id, 'SELECT state, key FROM upload');
    expect(row.state).toBe('ready');
    expect(keysOf(ws.id)).toEqual([row.key]);
    const stored = s3.objects.get(row.key);
    const storedName = decode(fromBase64url(stored.name));
    expect([decode(stored.bytes), stored.type, storedName]).toEqual([decode(bytes), 'application/pdf', name]);
    // The PUT was signed, and declared the digest the reservation named.
    const sent = s3.ops('PUT').filter((entry) => entry.key === row.key);
    expect(sent).toEqual([expect.objectContaining({ sha256: await sha256hex(bytes) })]);
    expect(s3.signed).toBeGreaterThan(signedBefore);
    expect(s3.refused).toBe(0);

    await postIn(ws, 'The report', { attachments: [reserved.upload.id] });
    const link = await linkTo(ws, reserved.upload.id);
    expect(link.status).toBe(200);
    expect(link.body).toMatchObject({ name, type: 'application/pdf', size: bytes.length, sha256: await sha256hex(bytes) });
    const got = await fileRequest(link.body.url);
    expect(got.status).toBe(200);
    expect(decode(got.bytes)).toBe(decode(bytes));
    expect(got.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(got.headers.get('content-length')).toBe(String(bytes.length));
    // A service that leaves Content-Length out gets a download without one.
    const headers = { 'content-type': 'application/pdf' };
    s3.intercept = async (request, op, key) => (op === 'GET' ? unsized(s3.objects.get(key).bytes, headers) : undefined);
    const streamed = await fileRequest(link.body.url);
    const length = streamed.headers.get('content-length');
    expect([streamed.status, length, decode(streamed.bytes)]).toEqual([200, null, decode(bytes)]);
  });

  it('refuses bytes with another digest, found by the service or by the Worker, and keeps no object', async () => {
    const ws = await newWorkspace();
    const bytes = text('exactly this');
    const reserved = (await reserveIn(ws, { bytes })).body;
    // The service checks x-amz-content-sha256 and refuses.
    const wrong = await putBytes(reserved.put.url, text('exactly that'));
    expect(wrong.status).toBe(400);
    expect(wrong.body).toMatchObject({ error: 'invalid', field: 'sha256' });
    const trash = await workspaceSql(ws.id, 'SELECT key, size FROM trash');
    expect(trash).toEqual([{ key: expect.stringMatching(/^ws\//), size: bytes.length }]);
    expect(keysOf(ws.id)).toEqual([]);
    // A failed write's key is deleted once it can no longer land.
    await workspaceSql(ws.id, 'UPDATE trash SET at = ?', Date.now() - 1);
    await alarm(ws.id);
    expect(await table(ws.id, 'trash')).toEqual([]);
    expect(await fileBytes(ws.id)).toBe(bytes.length);

    // A service that stores whatever it gets: the Worker's own digest finds it out and deletes the object.
    s3.checkDigest = false;
    const unchecked = await putBytes(reserved.put.url, text('exactly than'));
    expect(unchecked.status).toBe(400);
    expect(unchecked.body).toMatchObject({ error: 'invalid', field: 'sha256' });
    const [{ key: lied }] = await workspaceSql(ws.id, 'SELECT key FROM trash');
    expect(s3.ops('PUT').some((entry) => entry.key === lied)).toBe(true);
    expect(s3.ops('DELETE').some((entry) => entry.key === lied)).toBe(true);
    expect(keysOf(ws.id)).toEqual([]);
    await workspaceSql(ws.id, 'UPDATE trash SET at = ?', Date.now() - 1);
    await alarm(ws.id);

    s3.checkDigest = true;
    expect((await putBytes(reserved.put.url, bytes)).status).toBe(200);
    expect(keysOf(ws.id)).toHaveLength(1);
    expect(await fileBytes(ws.id)).toBe(bytes.length);
  });

  it('empties the trash of removed messages, and keeps it and its count while deletes fail', async () => {
    const ws = await newWorkspace();
    const bytes = text('soon gone');
    const made = await uploadIn(ws, { bytes });
    const sent = (await postIn(ws, 'oops', { attachments: [made.id] })).body;
    const [{ key }] = await workspaceSql(ws.id, 'SELECT key FROM upload');
    await redact(ws, sent.messageId);
    expect(await workspaceSql(ws.id, 'SELECT size FROM trash')).toEqual([{ size: bytes.length }]);
    expect(keysOf(ws.id)).toEqual([key]);
    await alarm(ws.id);
    expect(keysOf(ws.id)).toEqual([]);
    expect(s3.ops('DELETE').map((entry) => entry.key)).toContain(key);
    expect(await fileBytes(ws.id)).toBe(0);

    await cancel(ws, (await uploadIn(ws)).id);
    s3.intercept = failing('DELETE');
    await alarm(ws.id);
    expect(await workspaceSql(ws.id, 'SELECT size FROM trash')).toEqual([{ size: 5 }]);
    expect(await fileBytes(ws.id)).toBe(5);
    expect(await alarmIn(ws.id)).toBeGreaterThan(4 * MINUTE);
    s3.intercept = null;
    await alarm(ws.id);
    expect(await table(ws.id, 'trash')).toEqual([]);
    expect(keysOf(ws.id)).toEqual([]);
    expect(await fileBytes(ws.id)).toBe(0);
  });

  it('deletes everything under the prefix page by page with the workspace, which stays while the bucket fails', async () => {
    const ws = await newWorkspace();
    await postIn(ws, 'kept', { attachments: [(await uploadIn(ws)).id] });
    await uploadIn(ws);
    // More objects than one page holds, which no row names, such as writes that landed late.
    for (let i = 0; i < 150; i++) s3.plant(`ws/${ws.id}/stray-${String(i).padStart(3, '0')}`, 'stray');
    const other = await newWorkspace();
    await uploadIn(other);
    hush();
    // Deletes that fail, a listing that fails, and a listing cut short, which would otherwise pass for the last page.
    const cutShort = async (request, op) => (op === 'LIST' ? xml('<?xml version="1.0"?><ListBucketResult>') : undefined);
    for (const intercept of [failing('DELETE'), failing('LIST', 500), cutShort]) {
      s3.intercept = intercept;
      expectBusy(await removeWorkspace(ws));
      expect(keysOf(ws.id)).toHaveLength(152);
      expect((await getWorkspace(ws)).status).toBe(200);
    }
    expect((await postIn(ws, 'still here')).status).toBe(201);
    s3.intercept = null;
    const lists = s3.ops('LIST').length;
    expect((await removeWorkspace(ws)).status).toBe(204);
    expect(keysOf(ws.id)).toEqual([]);
    expect((await getWorkspace(ws)).status).toBe(404);
    const pages = s3.ops('LIST').slice(lists);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((entry) => entry.query.prefix === `ws/${ws.id}/`)).toBe(true);
    expect(pages.slice(1).every((entry) => entry.query['continuation-token'] !== undefined)).toBe(true);
    expect(keysOf(other.id)).toHaveLength(1);
  });

  it("stores a link card's image in the bucket, and deletes it with its message", async () => {
    const spec = JSON.stringify({ title: 'Pictured', image: { width: 1200, height: 630 } });
    const url = (await (await fetch(`${inject('previewOrigin')}/pages`, { method: 'POST', body: spec })).json()).url;
    const ws = await newWorkspace();
    const reachable = { WORKSPACE_PREVIEW_HOSTS: inject('previewHost') };
    const sent = await sendAndWait(ws.person, ws.id, ws.general, { text: `See ${url}` }, reachable);
    expect(sent.status).toBe(201);
    const message = (await events(ws.person, ws.id, ws.general)).body.events.find((e) => e.id === sent.body.messageId);
    expect(message.previews[0].image).toMatchObject({ name: 'preview.png', type: 'image/png', width: 1200, height: 630 });
    const [{ key }] = await workspaceSql(ws.id, 'SELECT key FROM upload WHERE preview = 1');
    expect(keysOf(ws.id)).toEqual([key]);
    const got = await fileRequest((await linkTo(ws, message.previews[0].image.id)).body.url);
    expect([...got.bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    await redact(ws, sent.body.messageId);
    await alarm(ws.id);
    expect(keysOf(ws.id)).toEqual([]);
  });
});
