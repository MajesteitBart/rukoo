// @ts-check
// AWS Signature Version 4 for requests to an S3-compatible store (filestore.js), with Web Crypto only: a canonical
// request, a string to sign that holds its SHA-256, and an HMAC of that under a key derived from the secret, the day,
// the region and the service. What a request sends and what it signs are built from the same parts, so they can't
// drift apart. Nothing here logs, and nothing it throws holds the secret, the derived key or a signature.

import { utf8 } from './bytes.js';

export const ALGORITHM = 'AWS4-HMAC-SHA256';
// The SHA-256 of no bytes: the payload hash of a request without a body.
export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
// Every request goes to S3 or a service that speaks its API, which all sign as the s3 service.
const SERVICE = 's3';

export const hex = (/** @type {ArrayBuffer | Uint8Array} */ bytes) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256Hex = async (/** @type {BufferSource} */ bytes) => hex(await crypto.subtle.digest('SHA-256', bytes));

// A string as RFC 3986 encodes it, which S3 expects in a path segment and a query: everything but the unreserved
// characters A-Z a-z 0-9 - _ . ~ as %XX in upper case. encodeURIComponent leaves ! ' ( ) * as they are.
export function encodeRfc3986(/** @type {string} */ text) {
  return encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

// The canonical query string: each name and value encoded, sorted by name and then value, joined with &. The same
// string is the query the request is sent with.
export function canonicalQuery(/** @type {[string, unknown][]} */ query = []) {
  return query
    .map(([name, value]) => [encodeRfc3986(String(name)), encodeRfc3986(String(value ?? ''))])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
}

// 20130524T000000Z for a moment.
export function amzDate(/** @type {number} */ time) {
  return new Date(time).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

const hmacKey = (/** @type {BufferSource} */ raw) =>
  crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);

// The derived key changes once a day; it is kept for the secret, day and region it was made for.
/** @type {{ id: string, key: CryptoKey } | null} */
let derived = null;

async function signingKey(/** @type {string} */ secret, /** @type {string} */ day, /** @type {string} */ region) {
  const id = `${day}\n${region}\n${secret}`;
  if (derived?.id !== id) {
    let key = utf8(`AWS4${secret}`);
    for (const part of [day, region, SERVICE, 'aws4_request']) {
      key = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(key), utf8(part)));
    }
    derived = { id, key: await hmacKey(key) };
  }
  return derived.key;
}

/**
 * Signs a request. path is encoded exactly as sent; headers are signed besides host, x-amz-date and
 * x-amz-content-sha256, added here; payloadHash is the hex SHA-256 of the body; time is in milliseconds. Returns the
 * headers to send, Authorization included, the query string, and for tests the canonical request, string to sign and
 * signature.
 * @param {{ method: string, host: string, path: string, query?: [string, unknown][], headers?: Record<string, string>,
 *   payloadHash?: string, region: string, accessKeyId: string, secretAccessKey: string, time?: number }} request
 */
export async function sign({ method, host, path, query = [], headers = {}, payloadHash = EMPTY_SHA256, region, accessKeyId, secretAccessKey, time = Date.now() }) {
  const date = amzDate(time);
  const day = date.slice(0, 8);
  const all = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)]));
  all.set('host', host).set('x-amz-date', date).set('x-amz-content-sha256', payloadHash);
  const names = [...all.keys()].sort();
  // A missing host or payloadHash throws here instead of being signed as 'undefined'.
  const value = (/** @type {string} */ name) => /** @type {string} */ (all.get(name)).trim().replace(/\s+/g, ' ');
  const canonicalHeaders = names.map((name) => `${name}:${value(name)}\n`).join('');
  const signedHeaders = names.join(';');
  const queryString = canonicalQuery(query);
  const canonicalRequest = [method, path, queryString, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${day}/${region}/${SERVICE}/aws4_request`;
  const stringToSign = [ALGORITHM, date, scope, await sha256Hex(utf8(canonicalRequest))].join('\n');
  const key = await signingKey(secretAccessKey, day, region);
  const signature = hex(await crypto.subtle.sign('HMAC', key, utf8(stringToSign)));
  const out = Object.fromEntries([...all].filter(([name]) => name !== 'host'));
  out.authorization = `${ALGORITHM} Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers: out, query: queryString, canonicalRequest, stringToSign, signature };
}
