'use strict';
// HTTP calls to a Rukoo account server (server/PROTOCOL.md). https only, apart from a server on this computer.
const http = require('http');
const https = require('https');
const { TIMEOUT, MAX_BYTES, AccountError, serverUrl, requestHeaders, errorDetails: parseDetails } = require('./wire');
const errorDetails = (json, res) => parseDetails(json, res && res.headers);
// meter: { bytes } each byte read for the answer is added to, so a caller can bound a run of requests by what they downloaded.
function request(server, method, path, { body, token, meter, headers: extra } = {}) {
  const url = new URL(server + path);
  const lib = url.protocol === 'https:' ? https : http;
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  // Answers come as they were sent, so the meter counts what was downloaded; Android's OkHttp asks for none either.
  const headers = { ...requestHeaders(token, extra), 'accept-encoding': 'identity' };
  if (payload) Object.assign(headers, { 'content-type': 'application/json', 'content-length': payload.length });
  return new Promise((resolve, reject) => {
    let status = 0;
    // A connection per request: a kept-alive one races with a server closing it when idle, as slow Argon2 between requests invites.
    const req = lib.request(url, { method, headers, timeout: TIMEOUT, agent: false }, (res) => {
      status = res.statusCode;
      // An answer compressed anyway can't be read, so it isn't downloaded either.
      const encodings = String(res.headers['content-encoding'] || '').split(',').map((e) => e.trim().toLowerCase());
      if (encodings.some((e) => e && e !== 'identity')) {
        req.destroy();
        return reject(new AccountError('server', res.statusCode));
      }
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (_) { json = null; }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(json);
        reject(new AccountError((json && json.error) || 'server', res.statusCode, json && json.message, errorDetails(json, res)));
      });
      res.on('error', (err) => reject(new AccountError('network', 0, err.message)));
    });
    let size = 0; // what comes off the connection, headers and chunk framing too: chunk extensions can pad each byte of a body
    req.on('socket', (socket) => socket.on('data', (data) => {
      size += data.length;
      if (meter) meter.bytes += data.length;
      if (size > MAX_BYTES) {
        req.destroy();
        reject(new AccountError('too_large', status));
      }
    }));
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => reject(new AccountError('network', 0, err.message)));
    if (payload) req.write(payload);
    req.end();
  });
}
module.exports = { AccountError, serverUrl, request, errorDetails };
