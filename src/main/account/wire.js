'use strict';
const TIMEOUT = 20000, MAX_BYTES = 32 * 1024 * 1024;
class AccountError extends Error { // only these documented error fields cross the account boundary
  constructor(code, status = 0, message = '', details = null) {
    super(message || code);
    Object.assign(this, { code, status, details });
  }
}
const SCOPES = ['account', 'workspace', 'conversation'], CONVERSATION_ID = /^c_[A-Za-z0-9_-]{22}$/, MEMBER_ID = /^u_[A-Za-z0-9_-]{22}$/;
function retryAfter(raw, now = Date.now(), max = 3600) { // whole seconds, 1 to max, from a number of seconds or an HTTP date; null when there is none
  const text = String(Array.isArray(raw) ? raw[0] : raw ?? '').trim();
  if (!text) return null;
  if (/^\d{1,10}$/.test(text)) return Math.min(Math.max(Number(text), 1), max);
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.min(Math.max(Math.ceil((at - now) / 1000), 1), max) : null;
}
const DAY_SECONDS = 86400; // the longest wait the code step says (waitSeconds): an address gets at most ten codes a day
// headers: a fetch Headers, or a plain object of lowercase names.
function headerOf(headers, name) { return !headers ? undefined : typeof headers.get === 'function' ? headers.get(name) ?? undefined : headers[name]; }
function errorDetails(json, headers, now = Date.now()) {
  const out = {};
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    if (typeof json.field === 'string') out.field = json.field.slice(0, 200);
    if (json.booking && typeof json.booking === 'object' && !Array.isArray(json.booking)) out.booking = json.booking;
    if (Array.isArray(json.alternatives)) out.alternatives = json.alternatives.filter(Number.isSafeInteger).slice(0, 3);
    if (SCOPES.includes(json.scope)) out.scope = json.scope;
    if (Number.isSafeInteger(json.minVersion) && json.minVersion > 0) out.minVersion = json.minVersion;
    const channels = Array.isArray(json.channels) ? json.channels.filter((c) => typeof c === 'string' && CONVERSATION_ID.test(c)).slice(0, 100) : [];
    if (channels.length) out.channels = channels;
    if (typeof json.member === 'string' && MEMBER_ID.test(json.member)) out.member = json.member;
    if (typeof json.limit === 'string' && /^[A-Za-z]{1,40}$/.test(json.limit)) out.limit = json.limit;
    // An emailed code that doesn't match: the tries its challenge has left (code_wrong).
    if (Number.isSafeInteger(json.attemptsLeft) && json.attemptsLeft >= 0) out.attemptsLeft = Math.min(json.attemptsLeft, 100);
  }
  const wait = retryAfter(headerOf(headers, 'retry-after'), now);
  if (wait !== null) out.retryAfter = wait;
  // A wait longer than an hour, up to a day, for the code step's "ask again in 5 hours".
  const long = retryAfter(headerOf(headers, 'retry-after'), now, DAY_SECONDS);
  if (long !== null && long !== wait) out.waitSeconds = long;
  return Object.keys(out).length ? out : null;
}
function serverUrl(text) { // the server's base URL without a trailing slash, or null unless it is https, or http on this computer
  let url;
  try { url = new URL(String(text || '').trim()); } catch (_) { return null; }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
function requestHeaders(token, extra) {
  const headers = { accept: 'application/json' };
  const version = extra && typeof extra === 'object' && extra['rukoo-workspace-version'];
  if (typeof version === 'string' && /^[\x21-\x7e]{1,40}$/.test(version)) headers['rukoo-workspace-version'] = version;
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}
module.exports = { TIMEOUT, MAX_BYTES, AccountError, serverUrl, requestHeaders, headerOf, retryAfter, errorDetails };
