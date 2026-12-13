// Codes sent by email (PROTOCOL.md, POST /v1/email-code): proof that someone reads an address's mail, for a verified
// sign-up (purpose signup) or to sign in or recover while other people's failed attempts lock the account (unlock).
//
// Each email holds two codes. The six digits count only with the challenge only the asking device got back, and wrong
// tries count against that challenge alone, so nobody can use up the tries of a code someone else asked for. The long
// code works alone on any device for a day: it can't be guessed, so it needs no limit on tries, and it lets the owner
// in with any email they got. The registry keeps only hashes, those of the address and the six digits made with
// PEPPER. Asking answers the same, just as fast, whether or not the address has an account: mail goes after the answer.

import { fromBase64url, randomBytes, sha256, toBase64url, utf8 } from './bytes.js';
import { accountName, accountObject, emailCodesOn, limit, limitRate, pepperHash } from './config.js';
import { positive, registryObject, signups } from './config.js';
import { codeMail } from './code-text.js';
import { json } from './http.js';
import * as input from './input.js';
import { HttpError, invalid } from './input.js';
import { sendMail, text } from './mail.js';
import { language } from './privacy.js';
import { verifiedSignup } from './signups.js';

export const PURPOSES = ['signup', 'unlock'];
export const DIGITS = 6;
// How long the six digits and the long code work, and the wrong tries each code gets, also of the secret sent with it.
export const CODE_TTL = 10 * 60 * 1000;
export const TOKEN_TTL = 24 * 60 * 60 * 1000;
export const ATTEMPTS = 5;
// To one address, for each purpose: at least a minute apart, at most five in an hour and ten in a day.
export const CODE_RULES = { ttl: CODE_TTL, tokenTtl: TOKEN_TTL, gap: 60 * 1000, hourly: 5, daily: 10 };
// Sign-up emails per hour (EMAIL_CODES_PER_HOUR) and per UTC day (SIGNUP_EMAILS_PER_DAY). Anyone can make the server
// send them, so the day's cap keeps them from using up the quota unlock emails need (README.md, mail limits).
const PER_HOUR = 100;
const SIGNUP_PER_DAY = 300;
// Unlock emails beyond one to an address with no long code left count toward ten a day per mailbox and toward
// UNLOCK_EMAILS_PER_DAY; a stranger who spends them still leaves the owner a long code (Registry.chargeUnlock).
const UNLOCK_PER_DAY = 1000;

// What this server sends codes for: unlock wherever it sends mail, and signup too when sign-ups are verified.
export function codePurposes(env) {
  if (!emailCodesOn(env)) return [];
  return signups(env) === 'verified' ? [...PURPOSES] : ['unlock'];
}

// emailCodes in GET /v1/info, or null where the server sends no codes.
export function codesInfo(env) {
  const purposes = codePurposes(env);
  return purposes.length > 0 ? { purposes, digits: DIGITS, expiresIn: CODE_TTL / 1000, tokenExpiresIn: TOKEN_TTL / 1000 } : null;
}

// POST /v1/email-code. max: MAX_ACCOUNTS, so a full server sends no sign-up codes.
export async function requestCode(request, env, ctx, max) {
  await limitRate(request, env.RATE_LIMITER);
  const body = await input.readJson(request);
  const email = input.email(body.email);
  if (!PURPOSES.includes(body.purpose)) throw invalid('purpose must be signup or unlock.', 'purpose');
  const purpose = body.purpose;
  const purposes = codePurposes(env);
  if (purposes.length === 0) throw new HttpError(503, 'mail_unavailable', 'This server does not send codes by email.');
  if (!purposes.includes(purpose)) throw invalid('This server does not use codes to make accounts.', 'purpose');
  const signup = purpose === 'signup';
  if (signup) input.newAddress(email);
  const lang = language(body.lang, request.headers.get('accept-language'));
  const challenge = toBase64url(randomBytes(32));
  const token = toBase64url(randomBytes(32));
  const code = newCode();
  const entry = {
    ...(await codeHashes(env, email, purpose, challenge, code)),
    token: await plainHash(token),
    sends: await sendsHash(env, email, purpose)
  };
  // A sign-up code for a domain that made its accounts for today goes nowhere (silent) with the usual answer: a 429
  // would tell anyone that someone at the domain made accounts today, which for a one-person domain tells who.
  const rules = { ...CODE_RULES, max: signup ? max : 0, domain: signup ? await verifiedSignup(env, email) : null };
  const registry = registryObject(env);
  const issued = await registry.issueCode(entry, rules);
  if (issued.result === 'full') throw new HttpError(403, 'signups_closed', 'This server has no room for new accounts.');
  if (issued.result !== 'ok') {
    const retry = { 'retry-after': String(issued.retryAfter) };
    throw new HttpError(429, 'rate_limited', 'This address got too many codes. Try again later.', retry);
  }
  if (issued.silent) {
    // Counted as sent, or anyone filling the shared counters would see this domain is full.
    const counted = registry.chargeMail('signup', ...signupLimits(env));
    ctx.waitUntil(counted.catch((err) => console.error('Counting a held-back sign-up email failed:', err?.stack || err)));
  } else {
    const message = { email, purpose, code, token, lang, host: new URL(request.url).host, id: entry.challenge };
    ctx.waitUntil(deliver(env, message).catch((err) => console.error('Sending a code failed:', err?.stack || err)));
  }
  return json(202, { challenge, expiresIn: CODE_TTL / 1000 });
}

// Whether the address has an account decides what goes out, so this runs after the answer: a code, a note that it has
// one, or nothing. What Resend refused is given back, and a code whose long code didn't go out lasts 10 minutes only.
async function deliver(env, { email, purpose, code, token, lang, host, id }) {
  const registry = registryObject(env);
  const exists = await accountObject(env, await accountName(env, email)).exists();
  const kind = purpose === 'signup' ? (exists ? 'exists' : 'signup') : exists ? 'unlock' : null;
  if (kind !== 'signup' && kind !== 'unlock') await registry.shortenCode(id);
  if (!kind) return;
  let slot = null;
  if (purpose === 'signup') {
    const charged = await registry.chargeMail('signup', ...signupLimits(env));
    if (!charged.ok) {
      await registry.shortenCode(id);
      const why =
        charged.limit === 'day' ? "today's are used up (SIGNUP_EMAILS_PER_DAY)" : "this hour's are used up (EMAIL_CODES_PER_HOUR)";
      console.error(`A sign-up email was not sent: ${why}.`);
      return;
    }
    slot = charged.slot;
  }
  let unlock = null;
  if (kind === 'unlock') {
    unlock = { box: await unlockHash(env, email), address: await addressHash(env, email) };
    const rules = { address: unlock.address, id, daily: CODE_RULES.daily, budget: unlockBudget(env), attempts: ATTEMPTS };
    const charged = await registry.chargeUnlock(unlock.box, rules);
    if (!charged.ok) {
      await registry.shortenCode(id);
      const why = charged.reason === 'budget' ? "today's are used up (UNLOCK_EMAILS_PER_DAY)" : 'its mailbox had ten today';
      console.error(`An unlock email was not sent: ${why}.`);
      return;
    }
    unlock.ticket = charged;
  }
  const codes = kind === 'exists' ? {} : { code, token };
  const mail = codeMail(kind, { ...codes, host, operator: text(env.OPERATOR_NAME), lang });
  const sent = await sendMail(env, { to: email, ...mail });
  // Resend took it, so the long code is in the mailbox, which the limits on unlock emails go by.
  if (sent === 'sent' && kind !== 'exists') await registry.markSent(id);
  // Refused for good: the code goes with the six digits, and what it counted comes back.
  if (sent === 'refused') {
    await registry.shortenCode(id);
    if (slot !== null) await registry.refundMail('signup', slot);
    if (unlock) await registry.refundUnlock(unlock.box, unlock.ticket, unlock.address);
  }
}

// UNLOCK_EMAILS_PER_DAY: unlock emails past each mailbox's first in a day, 0 for none.
export function unlockBudget(env) {
  return limit(env.UNLOCK_EMAILS_PER_DAY, UNLOCK_PER_DAY);
}

// SIGNUP_EMAILS_PER_DAY: the most emails sign-up code requests send in a day, codes and notes together, 0 for none.
export function signupEmailsPerDay(env) {
  return limit(env.SIGNUP_EMAILS_PER_DAY, SIGNUP_PER_DAY);
}

// The limits on sign-up emails per hour and per day, for Registry.chargeMail.
function signupLimits(env) {
  return [positive(env.EMAIL_CODES_PER_HOUR, PER_HOUR), signupEmailsPerDay(env)];
}

// emailCode in a sign-up, sign-in or recovery: null, { challenge, code } for the six digits (spaces and dashes left
// out, as people type them) or { token } for the long code.
export function emailCodeField(value) {
  if (value === undefined || value === null) return null;
  const fail = (message) => invalid(message, 'emailCode');
  if (!input.isObjectValue(value)) throw fail('emailCode must be an object with a challenge and a code, or a token.');
  if (value.token !== undefined) {
    const token = typeof value.token === 'string' ? value.token.trim() : '';
    if (fromBase64url(token)?.length !== 32) throw fail('emailCode.token must be 32 bytes in base64url.');
    return { token };
  }
  const challenge = typeof value.challenge === 'string' ? value.challenge : '';
  if (fromBase64url(challenge)?.length !== 32) throw fail('emailCode.challenge must be 32 bytes in base64url.');
  const code = typeof value.code === 'string' && value.code.length <= 32 ? value.code.replace(/[\s-]/g, '') : '';
  if (!/^[0-9]{6}$/.test(code)) throw fail(`emailCode.code must be ${DIGITS} digits.`);
  return { challenge, code };
}

// Claims a code for this one request and returns { id, claim } for settleCode. Wrong digits are 403 code_wrong with the
// tries left; an unknown, expired, used or spent code is 403 code_expired, and one in use 409 code_in_use.
export async function claimCode(env, email, purpose, emailCode) {
  const registry = registryObject(env);
  if (!registry) throw expired();
  const entry = emailCode.token
    ? { token: await plainHash(emailCode.token), address: await addressHash(env, email), purpose }
    : await codeHashes(env, email, purpose, emailCode.challenge, emailCode.code);
  const claimed = await registry.claimCode(entry, ATTEMPTS);
  if (claimed.result === 'ok') return { id: claimed.id, claim: claimed.claim };
  if (claimed.result === 'wrong') {
    throw new HttpError(403, 'code_wrong', 'The code is wrong.', {}, { attemptsLeft: claimed.attemptsLeft });
  }
  if (claimed.result === 'busy') {
    throw new HttpError(409, 'code_in_use', 'This code is being used by another request. Try again in a moment.');
  }
  throw expired();
}

// outcome: 'used', 'failed' (a wrong secret with the code) or 'keep'. The claim already counted a try, so a request
// that ends before it settles keeps it used.
export async function settleCode(env, held, outcome) {
  await registryObject(env)?.settleCode(held.id, held.claim, outcome, ATTEMPTS);
}

// For POST /v1/signup on a verified server, without an invite code or invitation that works: the claimed code.
export async function signupCode(env, email, value) {
  const emailCode = emailCodeField(value);
  if (!emailCode) {
    throw new HttpError(403, 'code_required', 'This server checks the email address first. Ask for a code and sign up with it.');
  }
  return claimCode(env, email, 'signup', emailCode);
}

// Runs a sign-in or recovery past the address's lock with a code for unlock, held for the whole call. A wrong secret
// or a call without an answer, which may have compared it, costs a try; success uses the code up, unless keep.
export async function unlocked(env, email, emailCode, run, keep = false) {
  const held = await claimCode(env, email, 'unlock', emailCode);
  let result = null;
  try {
    result = await run({ unlocked: true });
  } finally {
    await settleCode(env, held, result?.status === 200 ? (keep ? 'keep' : 'used') : 'failed');
  }
  return result;
}

function expired() {
  return new HttpError(403, 'code_expired', 'This code has expired or was used. Ask for a new one.');
}

// Six digits, each code as likely as any other.
function newCode() {
  const range = 10 ** DIGITS;
  const limit = 2 ** 32 - (2 ** 32 % range);
  for (;;) {
    const [n] = crypto.getRandomValues(new Uint32Array(1));
    if (n < limit) return String(n % range).padStart(DIGITS, '0');
  }
}

function addressHash(env, email) {
  return pepperHash(env, `email-code address\n${email}`);
}

// The mailbox an address reaches: without a +tag, and at Gmail (or googlemail.com) without dots, after fullwidth
// letters and dots become plain ones as mail systems read a domain. Only the limits per address use it.
export function mailbox(typed) {
  const email = typed.normalize('NFKC').toLowerCase().replace(/[。．｡]/g, '.');
  const at = email.lastIndexOf('@');
  let name = email.slice(0, at);
  let domain = email.slice(at + 1);
  const plus = name.indexOf('+');
  if (plus > 0) name = name.slice(0, plus);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') name = name.replaceAll('.', '') || name;
  return `${name}@${domain}`;
}

// What the limits per address count under: sign-up codes per mailbox, so one inbox's spellings share its ten a day,
// and unlock codes per address, or a stranger could use up an owner's by asking for spellings without an account.
function sendsHash(env, email, purpose) {
  return pepperHash(env, `email-code sends\n${purpose}\n${purpose === 'signup' ? mailbox(email) : email}`);
}

// What unlock emails that go out count under: the mailbox, so accounts at one mailbox share its ten a day.
function unlockHash(env, email) {
  return pepperHash(env, `email-code unlock mail\n${mailbox(email)}`);
}

async function plainHash(value) {
  return toBase64url(await sha256(utf8(value)));
}

async function codeHashes(env, email, purpose, challenge, code) {
  return {
    challenge: await plainHash(challenge),
    address: await addressHash(env, email),
    purpose,
    code: await pepperHash(env, `email-code\n${purpose}\n${challenge}\n${email}\n${code}`)
  };
}
