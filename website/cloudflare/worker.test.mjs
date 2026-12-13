import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from './worker.js';
import { helpPolicy } from './help-center.js';

const origin = 'https://rukoo.io';
function bindings({ account = () => new Response('account'), limited = false } = {}) {
  const paths = [];
  const files = { '/': 'site', '/app/': 'app', '/help/': 'help', '/help/404': 'missing help page', '/help/icon.svg': '<svg/>' };
  return {
    paths, ACCOUNT: { fetch: account },
    ASSETS: { fetch(request) {
      const path = new URL(request.url).pathname;
      paths.push(path);
      return new Response(request.method === 'HEAD' ? null : files[path], {
        status: path in files ? 200 : 404, headers: { 'Content-Type': path.endsWith('.svg') ? 'image/svg+xml' : 'text/html', 'Permissions-Policy': 'camera=()' }
      });
    } },
    EARLY_ACCESS_LIMIT: { limit: async () => ({ success: !limited }) },
    EARLY_ACCESS_TO: 'owner@example.test', EARLY_ACCESS_FROM: 'form@example.test', RESEND_API_KEY: 'test-key'
  };
}
const route = (url, env, init) => worker.fetch(new Request(new URL(url, origin), init), env);

test('site files, booking pages and API requests reach their respective bindings', async () => {
  for (const [method, path, text, assets] of [
    ['GET', '/', 'site', ['/']], ['GET', '/someone', 'account', ['/someone']],
    ['GET', '/v1/info', 'account', []], ['POST', '/', 'account', []]
  ]) {
    const env = bindings();
    assert.equal(await (await route(path, env, { method })).text(), text, path);
    assert.deepEqual(env.paths, assets);
  }
  const echo = bindings({ account: (r) => new Response(r.headers.get('authorization')) });
  const upgrade = await route('/v1/workspaces/w/socket', echo, { headers: { Upgrade: 'websocket', Authorization: 'Ticket test' } });
  assert.equal(await upgrade.text(), 'Ticket test');
  for (const [url, location] of [
    ['https://www.rukoo.io/pricing?q=x', origin + '/pricing?q=x'],
    ['/help/mail/?q=x', 'https://help.rukoo.io/mail/?q=x'], ['/app?q=x', '/app/?q=x']
  ]) {
    const res = await route(url, bindings());
    assert.deepEqual([res.status, res.headers.get('location')], [301, location]);
  }
});

test('only an invitation page redirects /join to /app/ with its fragment preserved by the browser', async () => {
  const marked = bindings({ account: () => new Response('join', { headers: { 'X-Rukoo-Workspace-Invite': '1' } }) });
  for (const method of ['GET', 'HEAD']) {
    const res = await route('/join', marked, { method });
    assert.deepEqual([res.status, ...['location', 'cache-control', 'referrer-policy', 'x-robots-tag'].map(k => res.headers.get(k))],
      [302, '/app/', 'no-store', 'no-referrer', 'noindex']);
  }
  assert.equal(await (await route('/join', marked, { method: 'POST' })).text(), 'join');
  const other = new Response('booking page');
  assert.equal(await route('/join', bindings({ account: () => other })), other);
});

test('app and help assets enforce their own policies, including on missing paths', async () => {
  const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; font-src 'self'; media-src 'self'; connect-src 'self' wss://rukoo.io; frame-src 'none'; " +
    "object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'";
  for (const [path, status] of [['/app/', 200], ['/app/missing.js', 404]]) {
    const res = await route(path, bindings());
    assert.equal(res.status, status);
    for (const [key, value] of Object.entries({
      'content-security-policy': csp, 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex',
      'cross-origin-opener-policy': 'same-origin', 'x-content-type-options': 'nosniff', 'permissions-policy': 'camera=()'
    })) assert.equal(res.headers.get(key), value, key);
  }
  const local = await route('http://127.0.0.1:8787/app/', bindings());
  assert.match(local.headers.get('content-security-policy'), /wss:\/\/127\.0\.0\.1:8787 ws:\/\/127\.0\.0\.1:8787;/);
  for (const [path, status, body] of [['/', 200, 'help'], ['/v1/info', 404, 'missing help page'], ['/icon.svg', 200, '<svg/>']]) {
    const res = await route('https://help.rukoo.io' + path, bindings());
    assert.deepEqual([res.status, await res.text()], [status, body]);
    assert.equal(res.headers.get('content-security-policy'), helpPolicy({ page: path !== '/icon.svg' }));
  }
  assert.equal((await route('/app/', bindings(), { method: 'POST' })).status, 405);
});

test('the early-access form only sends valid same-origin submissions to the configured owner', async (t) => {
  const emails = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://api.resend.com/emails');
    emails.push(JSON.parse(init.body));
    return Response.json({ id: 'mail' });
  });
  function submit(fields, { from = origin, accept = 'application/json', limited = false } = {}) {
    return route('/api/early-access', bindings({ limited }), {
      method: 'POST', headers: { Origin: from, Accept: accept, 'CF-Connecting-IP': '192.0.2.1' },
      body: new URLSearchParams({ email: 'reader@example.test', ...fields })
    });
  }
  for (const [fields, options, status] of [
    [{}, { from: 'https://other.example' }, 403], [{ email: 'invalid' }, {}, 400],
    [{ name: 'x'.repeat(5000) }, {}, 400], [{}, { limited: true }, 429], [{ website: 'bot' }, {}, 200]
  ]) assert.equal((await submit(fields, options)).status, status);
  assert.deepEqual(emails, []);
  assert.deepEqual(await (await submit({ name: 'Reader' })).json(), { ok: true });
  assert.deepEqual([emails[0].to, emails[0].reply_to, emails[0].subject],
    [['owner@example.test'], 'reader@example.test', 'Rukoo early access: Reader']);
  assert.match(await (await submit({}, { accept: 'text/html' })).text(), /Thanks\. I'll be in touch/);
});
