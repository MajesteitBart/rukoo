// @ts-check
// Responses. Every answer is nosniff, and no-store except the booking pages' font and icon files; booking pages add
// their own policy on top (PROTOCOL.md, Public routes).

/** @typedef {Record<string, string>} HeaderMap */

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' };

export function baseHeaders(/** @type {HeaderMap} */ headers = {}) {
  return { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers };
}

// A text answer (HTML, markdown, plain text, a calendar file, a font or an icon). HEAD gets the headers only.
/** @param {number} status @param {BodyInit} body @param {string} method @param {HeaderMap} headers */
export function textResponse(status, body, method, headers) {
  return new Response(method === 'HEAD' ? null : body, { status, headers });
}

export function json(/** @type {number} */ status, /** @type {unknown} */ body, /** @type {HeaderMap} */ headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: baseHeaders({ ...JSON_TYPE, ...headers }) });
}

// An object's { status, body, headers } reply. Other properties on it are for the Worker and never sent.
/** @param {{ status: number, body?: unknown, headers?: HeaderMap }} reply */
export function send({ status, body, headers }) {
  return status === 204 ? new Response(null, { status, headers: baseHeaders(headers) }) : json(status, body, headers);
}

// The account server's own pages (/, /privacy): no scripts, frames or forms, and only inline style.
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function html(/** @type {string} */ body, /** @type {string} */ method) {
  const headers = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_CSP };
  return textResponse(200, body, method, baseHeaders(headers));
}

// ---- Booking pages ----

export const MEET_CSP =
  "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

// same-origin: other websites never get a page's address, which can hold a manage key or a guest's name and email,
// and the pages' own form posts still carry their real Origin, which no-referrer hides (Fetch, "append a request
// Origin header"); browsers without Sec-Fetch-Site rely on that Origin to book.
export const MEET_REFERRER = 'same-origin';

export function meetHeaders(/** @type {HeaderMap} */ headers = {}) {
  return baseHeaders({ 'content-security-policy': MEET_CSP, 'referrer-policy': MEET_REFERRER, ...headers });
}

// Only GET reads may be read by other websites; writes never send CORS headers (PROTOCOL.md, Public routes).
export const READ_CORS = { 'access-control-allow-origin': '*' };
export const NOINDEX = { 'x-robots-tag': 'noindex' };

/** @param {number} status @param {unknown} body @param {HeaderMap} [headers] */
export function meetJson(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: meetHeaders({ ...JSON_TYPE, ...headers }) });
}

/** @param {number} status @param {BodyInit} body @param {string} contentType @param {HeaderMap} [headers] */
export function meetText(status, body, contentType, headers = {}, method = 'GET') {
  return textResponse(status, body, method, meetHeaders({ 'content-type': contentType, ...headers }));
}

// A font file (fonts.js). Unlike everything else it may be cached: the files never change under the same name.
export function meetFont(/** @type {BodyInit} */ body, /** @type {string} */ method) {
  const cache = 'public, max-age=31536000, immutable';
  return textResponse(200, body, method, baseHeaders({ 'content-type': 'font/woff2', 'cache-control': cache }));
}

// An icon (icons.js), cached for a day: unlike a font file, an icon keeps its name when it changes.
/** @param {{ body: BodyInit, type: string }} icon @param {string} method */
export function meetIcon({ body, type }, method) {
  return textResponse(200, body, method, meetHeaders({ 'content-type': type, 'cache-control': 'public, max-age=86400' }));
}

export function meetEmpty(/** @type {number} */ status, /** @type {HeaderMap} */ headers = {}) {
  return new Response(null, { status, headers: meetHeaders(headers) });
}

/** @param {number} status @param {string} location @param {HeaderMap} [headers] */
export function redirect(status, location, headers = {}) {
  return meetEmpty(status, { location, ...headers });
}
