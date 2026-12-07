import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBundled } from './web-test-kit.mjs';

const { files, vfs } = await loadBundled({ files: './src/web/files.js', vfs: './src/web/engine/shims/vfs.js' });

test('file views are typed by the preview policy and revoked when a grant or its bytes disappear', t => {
  const live = new Map(), revoked = [];
  const page = { Blob, URL: {
    createObjectURL(blob) { const url = `blob:${crypto.randomUUID()}`; live.set(url, blob); return url; },
    revokeObjectURL(url) { revoked.push(url); live.delete(url); }
  } };
  const host = files.createWebFiles(page);
  t.after(() => { host.dispose(); vfs.reset(); });
  vfs.put('cache/file', new Blob(['content']));
  const png = host.viewUrl('token1', 'cache/file', 'image/png');
  const html = host.viewUrl('token2', 'cache/file', 'text/html');
  assert.notEqual(png, html);
  assert.equal(host.viewUrl('token1', 'cache/file', 'image/png'), png);
  assert.equal(live.get(png).type, 'image/png');
  assert.equal(live.get(html).type, 'application/octet-stream');
  assert.equal(host.openTab('cache/file', 'text/html'), false);
  host.checkViews(token => token === 'token2');
  assert.deepEqual(revoked, [png]);
  vfs.remove('cache/file');
  assert.deepEqual(revoked, [png, html]);
  assert.equal(host.viewUrl('stale', 'cache/file', 'image/png'), null);
});

test('saving hands exact bytes to the browser as a download and removes the temporary file', async t => {
  let blob, clicked;
  const page = { Blob, crypto, setTimeout() {}, URL: { createObjectURL(value) { blob = value; return 'blob:download'; } },
    document: { body: { append() {} }, createElement() { return { click() { clicked = this; }, remove() {} }; } } };
  const web = files.createWebFiles(page);
  t.after(() => { web.dispose(); vfs.reset(); });
  const target = await web.host.saveDialog('report.html');
  vfs.put(target, new Blob(['the report'], { type: 'text/html' }));
  assert.equal(vfs.get(target), null);
  assert.deepEqual([clicked.href, clicked.download, clicked.rel], ['blob:download', 'report.html', 'noopener']);
  assert.equal(blob.type, 'application/octet-stream');
  assert.equal(await blob.text(), 'the report');
});
