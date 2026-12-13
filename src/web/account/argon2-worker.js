'use strict';
// The page's Argon2id in a dedicated Worker (bundled to web/argon2-worker.js), so a sign-in's 64 MiB hash doesn't hold
// up the page; ending it gives back the memory hash-wasm never shrinks. In: { id, options }; out: { id, hash } (32 bytes,
// transferred) or { id, error }. Requests are held to the account's limits (checkKdf), so no script can ask for more.
const { checkKdf } = require('./crypto');
async function handle(data, argon2id) {
  const id = data && Number.isSafeInteger(data.id) ? data.id : null;
  try {
    const o = data && data.options;
    if (id === null || !o || typeof o.password !== 'string' || !(o.salt instanceof Uint8Array) || o.salt.length !== 16 || o.hashLength !== 32) {
      throw new Error('argon2');
    }
    checkKdf({ alg: 'argon2id', m: o.memorySize, t: o.iterations, p: o.parallelism });
    const { password, salt, parallelism, iterations, memorySize } = o;
    const out = await argon2id({ password, salt, parallelism, iterations, memorySize, hashLength: 32, outputType: 'binary' });
    const hash = new Uint8Array(out); // a copy of its own, so transferring it can never detach memory hash-wasm still uses
    if (hash.length !== 32) throw new Error('argon2'); return { id, hash };
  } catch (err) { return { id, error: err && err.message ? String(err.message).slice(0, 200) : 'argon2' }; }
}
// Only inside a worker: Node's tests load this file for handle() alone.
if (typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope) {
  const { argon2id } = require('hash-wasm');
  self.onmessage = async ({ data }) => { const reply = await handle(data, argon2id); self.postMessage(reply, reply.hash ? [reply.hash.buffer] : []); };
}
module.exports = { handle };
