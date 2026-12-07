// @ts-check
// The lock on sign-ins and recovery (PROTOCOL.md, POST /v1/login): ten failed attempts with an address within 15
// minutes lock it for 15 minutes. A registry object keeps it under a PEPPER hash of the address whether or not the
// address has an account, so a 429 never tells that one exists. Attempts still running count toward the ten, so
// attempts sent at once get no more than ten tries between them; one whose client goes away counts as wrong after a
// minute, and a right one resets the count. Without the registry binding the account keeps the lock (account.js).

import { lockObject, pepperHash } from './config.js';

const MINUTE = 60 * 1000;
export const LOCK_RULES = { max: 10, window: 15 * MINUTE, lockTime: 15 * MINUTE };

// The hash the lock keeps an address under, which also picks its registry object.
export async function lockHash(/** @type {ServerEnv} */ env, /** @type {string} */ email) {
  return pepperHash(env, `sign-in lock\n${email}`);
}

// Runs a sign-in or recovery attempt under the lock; run gets the account object's options (unlocked, so it leaves its
// own lock alone). Answers what run answered, or 429 locked while the address is locked and for the attempt that
// locks it.
/** @param {ServerEnv} env @param {string} email @param {(options: { unlocked?: boolean }) => Promise<any>} run */
export async function guarded(env, email, run) {
  if (!env.REGISTRY) return run({});
  const address = await lockHash(env, email);
  const registry = lockObject(env, address);
  const attempt = await registry.lockAttempt(address, LOCK_RULES);
  if (attempt.result === 'locked') return locked(attempt.retryAfter);
  const result = await run({ unlocked: true });
  // Anything but a right or a wrong secret, such as an error, stays running and counts as wrong after a minute.
  if (result?.status !== 200 && result?.status !== 401) return result;
  const settled = await registry.lockSettle(address, attempt.ticket, result.status === 200, LOCK_RULES);
  return settled.result === 'locked' ? locked(settled.retryAfter) : result;
}

// The same answer the account object gives while it is locked (account.js, locked).
function locked(/** @type {number} */ retryAfter) {
  const body = { error: 'locked', message: 'Too many failed attempts. Try again later.' };
  return { status: 429, body, headers: { 'retry-after': String(retryAfter) } };
}
