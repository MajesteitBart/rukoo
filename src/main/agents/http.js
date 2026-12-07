'use strict';
// HTTP helpers for agents on Tailscale or this computer (not ../net.js, which only reaches public addresses).
const { AgentError, clip } = require('./proc');
const CONNECT_TIMEOUT = 8000;
function describe(err) {
  const cause = err && err.cause;
  if (cause && cause.code) return [cause.code, cause.address && `${cause.address}:${cause.port}`].filter(Boolean).join(' ');
  if (cause && cause.message) return cause.message;
  return (err && err.message) || String(err);
}
function networkError(err, host, timeout = CONNECT_TIMEOUT) {
  if (err instanceof AgentError) return err;
  if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) return new AgentError('offline', `No answer from ${host} within ${timeout / 1000} s`);
  return new AgentError('offline', clip(describe(err), 200));
}
async function readCapped(res, ms, limit = 8192) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  const timer = setTimeout(() => reader.cancel().catch(() => {}), ms);
  try {
    while (size < limit) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; }
  } catch {} finally { clearTimeout(timer); reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).subarray(0, limit).toString('utf8');
}
function errorText(data) {
  if (!data) return '';
  if (typeof data === 'string') return clip(data.trim(), 200);
  const e = data.error;
  return clip((e && (e.message || (typeof e === 'string' ? e : ''))) || data.message || data.detail || '', 200);
}
function httpError(res) {
  const text = errorText(res.data);
  const detail = `HTTP ${res.status}${text ? ': ' + text : ''}`;
  if (res.status === 401 || res.status === 403) return new AgentError('unauthorized', detail);
  return new AgentError(res.status === 429 ? 'rate-limited' : 'protocol', detail);
}
function serverBase(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new AgentError('not-configured', 'The server URL is not valid'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new AgentError('not-configured', 'The server URL must start with http:// or https://');
  return { origin: parsed.origin, prefix: parsed.pathname.replace(/\/+$/, ''), host: parsed.host };
}
function serverEndpoint(url, path) {
  const { origin, prefix } = serverBase(url);
  const out = new URL(prefix + path, origin);
  if (out.origin !== origin) throw new AgentError('protocol', 'Refusing a request outside the configured server');
  return out;
}
// Share an in-flight status probe. An older probe cannot overwrite a forced check or invalidation.
function cachedStatus(owner, key, force, check) {
  if (!force && owner.cache && owner.cache.key === key && Date.now() - owner.cache.at < 30000) return owner.cache.value;
  if (!force && owner.checking && owner.checking.key === key) return owner.checking.promise;
  const n = ++owner.checks;
  const promise = check().then((value) => {
    if (owner.checking && owner.checking.promise === promise) owner.checking = null;
    if (n > owner.cachedCheck) { owner.cachedCheck = n; owner.cache = { key, at: Date.now(), value }; }
    return value;
  });
  owner.checking = { key, promise };
  return promise;
}
async function jsonAnswer(res) {
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, ok: res.ok, data };
}
module.exports = { cachedStatus, jsonAnswer, CONNECT_TIMEOUT, describe, networkError, readCapped, errorText, httpError, serverBase, serverEndpoint };
