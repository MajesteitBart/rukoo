'use strict';
// src/main/account/client.js on fetch: the desktop's errors, headers, 20 s timeout and 32 MiB limit. A browser asks for
// compressed answers and unpacks them itself (a page can't send Accept-Encoding: identity), so answers aren't refused for
// being compressed, and the limit counts the unpacked body.
const { TIMEOUT, MAX_BYTES, AccountError, serverUrl, requestHeaders, headerOf, retryAfter, errorDetails } = require('../../main/account/wire');
const messageOf = (err) => (err && err.message ? String(err.message) : String(err));
function joined(chunks, size) {
  const out = new Uint8Array(size); let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}
// The body as text, refused once more than maxBytes of it came in. A failure to cancel changes nothing about the answer.
async function readText(res, maxBytes, status) {
  const declared = Number(headerOf(res.headers, 'content-length'));
  const chunks = []; let size = 0;
  try {
    if (Number.isFinite(declared) && declared > maxBytes) {
      if (res.body && typeof res.body.cancel === 'function') res.body.cancel().catch(() => {});
      throw new AccountError('too_large', status);
    }
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        size += value.byteLength; if (size > maxBytes) { reader.cancel().catch(() => {}); throw new AccountError('too_large', status); }
        chunks.push(value);
      }
    } else if (typeof res.arrayBuffer === 'function') {
      const all = new Uint8Array(await res.arrayBuffer()); if (all.byteLength > maxBytes) throw new AccountError('too_large', status);
      chunks.push(all); size = all.byteLength;
    }
  } catch (err) { throw err instanceof AccountError ? err : new AccountError('network', 0, messageOf(err)); }
  return new TextDecoder().decode(joined(chunks, size));
}
// request(server, method, path, { body, token, headers, keepalive }) as desktop's. A redirect is an answer like any other
// non-2xx (desktop follows none either); in a browser it reads as status 0. keepalive: sent also as the page goes away.
function createRequest({ fetch: fetchFn, now = Date.now, timeout = TIMEOUT, maxBytes = MAX_BYTES } = {}) {
  if (typeof fetchFn !== 'function') throw new TypeError('createRequest needs fetch');
  return async function request(server, method, path, { body, token, headers: extra, keepalive = false } = {}) {
    const url = new URL(server + path).href; const headers = requestHeaders(token, extra);
    const payload = body === undefined ? undefined : JSON.stringify(body); if (payload !== undefined) headers['content-type'] = 'application/json';
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(new Error('timeout')), timeout);
    try {
      let res;
      try {
        // Called unbound: window.fetch refuses any this but the window.
        res = await fetchFn(url, { method, headers, body: payload, signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'manual',
          referrerPolicy: 'no-referrer', ...(keepalive ? { keepalive: true } : {}) });
      } catch (err) { throw new AccountError('network', 0, messageOf(err)); }
      const status = Number(res.status) || 0; const text = await readText(res, maxBytes, status);
      let json = null; try { json = text ? JSON.parse(text) : null; } catch (_) { json = null; }
      if (status >= 200 && status < 300) return json;
      const code = json && typeof json.error === 'string' && json.error ? json.error : 'server';
      throw new AccountError(code, status, json && typeof json.message === 'string' ? json.message : '', errorDetails(json, res.headers, now()));
    } finally { clearTimeout(timer); }
  };
}
module.exports = { AccountError, TIMEOUT, MAX_BYTES, serverUrl, createRequest, errorDetails, retryAfter };
