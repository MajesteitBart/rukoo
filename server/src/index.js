// The Rukoo account server (PROTOCOL.md; README.md for running your own). This Worker checks each request and hands it
// to its account's Durable Object. There is no table of accounts or sessions: an account's object is named by a hash of
// its address with PEPPER, and a session token starts with that name, so only that object knows whether the account or
// the session exists. Booking pages live in owner.js (/v1/booking) and meet.js (BOOKING_ORIGIN, or /meet).

import pkg from '../package.json' with { type: 'json' };
import { hmac, sameBytes, sha256, toBase64url, utf8 } from './bytes.js';
import { codePurposes, codesInfo, emailCodeField, requestCode, settleCode, signupCode, unlocked } from './codes.js';
import { ACCOUNT_NAME, accountName, accountObject, agentsOn, blockedHandles, bookingFormerRoots } from './config.js';
import { bookingObject, bookingRoot, bookingTimes, checkConfig, config, expiryDays, filesStorage } from './config.js';
import { fontDir, limitRate, list, positive, previewsOn, registryObject, webAppOn } from './config.js';
import { workspaceLimits, workspaceOrigin, workspacesOn } from './config.js';
import { NOINDEX, READ_CORS, html, json, redirect, send } from './http.js';
import * as input from './input.js';
import { HttpError, invalid } from './input.js';
import { joinPage } from './join.js';
import { guarded } from './lock.js';
import { lostPage } from './lost.js';
import { meet } from './meet.js';
import * as owner from './owner.js';
import { page } from './page.js';
import { privacy, privacyLanguage } from './privacy.js';
import { DOMAIN_LIMIT, checkAlert, registrableDomain, untilTomorrow, verifiedSignup } from './signups.js';
import { endpointInput, pushOn } from './webpush.js';
import { isPage } from './web.js';
import { inviteSignups, signupInvite, workspaceInfo, workspaces } from './workspaces.js';

export { Account } from './account.js';
export { Booking } from './booking.js';
export { Registry } from './registry.js';
export { Workspace } from './workspace.js';

const TOKEN = /^Bearer ([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]{43}$/i;

// The optional parts of the protocol this server offers (PROTOCOL.md, GET /v1/info).
export const FEATURES = ['booking'];

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, ctx);
    } catch (err) {
      if (err instanceof HttpError) {
        return json(err.status, { error: err.code, message: err.message, ...err.extra }, err.headers);
      }
      // Only the error itself is logged: never a body, a token or an address.
      console.error('Request failed:', err?.stack || err);
      return json(500, { error: 'server', message: 'Something went wrong on the server.' });
    }
  }
};

async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const { pathname: path } = url;
  const method = request.method;
  const reading = method === 'GET' || method === 'HEAD';
  const lang = () => privacyLanguage(url, request.headers.get('accept-language'));
  if (path === '/' && reading) return html(page(config(env, url)), method);
  if (path === '/privacy' && reading) return html(privacy(statement(env, url), lang()), method);
  // Where a workspace invitation link points (join.js), before the booking pages so a former root never redirects it.
  // With team chat off, or at the root of a BOOKING_ORIGIN that isn't WORKSPACE_ORIGIN, it stays the booking pages'.
  const root = bookingRoot(env);
  const home = workspaceOrigin(env);
  const bookingHere = root === url.origin && home !== null && home !== url.origin;
  if (path === '/join' && reading && workspacesOn(env) && !bookingHere) {
    const cfg = { ...config(env, url), host: url.host, inviteSignups: inviteSignups(env) };
    const response = html(joinPage(cfg, lang()), method);
    // Tells the site Worker in front this is the invitation page, for the web app (website/cloudflare/web-app.js).
    response.headers.set('x-rukoo-workspace-invite', '1');
    response.headers.set('referrer-policy', 'no-referrer');
    for (const [name, value] of Object.entries(NOINDEX)) response.headers.set(name, value);
    return response;
  }
  if (path === '/v1/info' && method === 'GET') return json(200, await info(env, url));
  const account = path === '/v1' || path.startsWith('/v1/');
  if (path === '/meet' || path.startsWith('/meet/')) return root ? toRoot(request, root, url) : meet(request, env, url);
  // At the root of BOOKING_ORIGIN every other path is a booking page's, /mcp, /booker.js, /llms.txt, an icon or a font.
  if (root === url.origin && !account) return meet(request, env, url);
  // Where the pages lived before: reads of their addresses redirect to the new root and other reads get a 404 of their
  // own (lost.js). Posts, keyed reads and the manage page with its assets are answered here: a form's post stays on its
  // origin (form-action 'self'), and clients drop Authorization on a redirect to another origin.
  if (root && !account && bookingFormerRoots(env).has(url.origin)) {
    if (!reading || request.headers.has('authorization') || MANAGE_PATH.test(path) || PAGE_ASSET.test(path)) {
      return meet(request, env, url);
    }
    if (await movedBookingPath(env, method, path)) return toRoot(request, root, url, path);
    return lostPage({ bookingHost: new URL(root).host, fonts: fontDir(env, url) }, method);
  }
  if (!account) throw notFound();

  checkConfig(env);

  // Team chat: workspaces, channels and messages (workspaces.js).
  if (path === '/v1/workspaces' || path.startsWith('/v1/workspaces/')) return workspaces(request, env, url, ctx);
  const route = ROUTES.get(`${method} ${path}`);
  if (route) return route(request, env, url, ctx);
  for (const [verb, pattern, run] of PATH_ROUTES) {
    const match = method === verb && path.match(pattern);
    if (match) return run(request, env, match[1]);
  }
  throw notFound();
}

// What the privacy statement covers: team chat, link previews, files and agents only as this server runs them, the
// browser app with WEB_APP, codes by email for the purposes sent, and EXPIRE_UNUSED_DAYS while it is set.
function statement(env, url) {
  const limits = workspaceLimits(env);
  const storage = filesStorage(env);
  const chat = workspacesOn(env)
    ? {
        retentionDays: limits.retentionDays,
        inviteSignups: inviteSignups(env),
        previews: previewsOn(env),
        files: storage ? { ...storage, maxBytes: limits.fileBytes, workspaceBytes: limits.filesBytes } : null,
        agents: agentsOn(env),
        push: pushOn(env)
      }
    : null;
  return { ...config(env, url), chat, web: webAppOn(env), codes: codePurposes(env), expireDays: expiryDays(env) };
}

// The body fields of the account routes. A route lists them in the order they are checked, which decides the problem
// a body with several gets told of.
const FIELDS = {
  kdf: (body) => input.kdf(body.kdf),
  salt: (body) => input.key(body.salt, 'salt', 16),
  authKey: (body) => input.key(body.authKey, 'authKey', 32),
  newAuthKey: (body) => input.key(body.newAuthKey, 'newAuthKey', 32),
  recoveryAuth: (body) => input.key(body.recoveryAuth, 'recoveryAuth', 32),
  wrappedKey: (body) => input.sealed(body.wrappedKey, 'wrappedKey'),
  recoveryWrappedKey: (body) => input.sealed(body.recoveryWrappedKey, 'recoveryWrappedKey'),
  device: (body) => input.device(body.device)
};

function fields(body, names) {
  return Object.fromEntries(names.map((name) => [name, FIELDS[name](body)]));
}

async function prelogin(request, env) {
  await limitRate(request, env.RATE_LIMITER);
  const body = await input.readJson(request);
  const email = input.email(body.email);
  const result = await stub(env, await accountName(env, email)).prelogin();
  if (result.body) return send(result);
  // An address without an account gets the default parameters and a salt that is the same on every call, so this
  // answer can't tell anyone whether an account exists.
  const salt = (await hmac(env.PEPPER, `salt\n${email}`)).slice(0, 16);
  return json(200, { kdf: input.DEFAULT_KDF, salt: toBase64url(salt) });
}

async function signup(request, env, ctx) {
  await limitRate(request, env.RATE_LIMITER);
  const body = await input.readJson(request);
  const url = new URL(request.url);
  const mode = config(env, url).signups;
  if (mode === 'closed') throw new HttpError(403, 'signups_closed', 'This server does not take new accounts.');
  // Invite codes work on invite and verified servers alike and need no emailed code: the operator hands them out.
  const invited = mode === 'invite' || mode === 'verified';
  let invite = invited ? await validInvite(env, body.invite) : null;
  let uses = inviteUses(env);
  let workspaceInvite = false;
  // Without one, an open invitation into a workspace here does, for one account (WORKSPACES.md).
  if (invited && !invite) {
    invite = await signupInvite(env, body.workspaceInvite);
    uses = 1;
    workspaceInvite = Boolean(invite);
  }
  if (mode === 'invite' && !invite) {
    const message = 'This server takes new accounts by invitation. The invite code is missing or wrong.';
    throw new HttpError(403, 'invite_required', message);
  }
  const names = ['kdf', 'salt', 'authKey', 'wrappedKey', 'recoveryAuth', 'recoveryWrappedKey', 'device'];
  const values = { email: input.newAddress(input.email(body.email)), ...fields(body, names) };
  // Without the operator's code, a verified server needs an emailed one (codes.js), also with a workspace invitation,
  // which shows nothing about the address. It is held for this sign-up, used up once the account exists and given back
  // when it fails, and the sign-up counts toward its domain's day (signups.js).
  const needsCode = mode === 'verified' && (!invite || workspaceInvite);
  const verified = needsCode ? await verifiedSignup(env, values.email) : null;
  const code = needsCode ? await signupCode(env, values.email, body.emailCode) : null;
  let result;
  try {
    result = await makeAccount(env, values, invite, uses, workspaceInvite, verified);
  } finally {
    if (code) await settleCode(env, code, result?.status === 201 ? 'used' : 'keep');
  }
  // After the answer, so the alert never stands between the account and its device. capped: its domain's last today.
  if (result.status === 201) {
    checkAlert(env, ctx, url.host, result.capped ? registrableDomain(values.email) : null);
  }
  return send(result);
}

async function makeAccount(env, values, invite, uses, workspaceInvite, verified) {
  const name = await accountName(env, values.email);
  // A place under MAX_ACCOUNTS first, given back when the sign-up fails; counted: the hour and day it counted in.
  const registry = registryObject(env);
  let counted = null;
  let capped = false;
  if (registry) {
    const place = await registry.reserve(positive(env.MAX_ACCOUNTS, 0), invite, uses, workspaceInvite, verified);
    if (place.result === 'full') throw new HttpError(403, 'signups_closed', 'This server has no room for new accounts.');
    if (place.result === 'used') throw new HttpError(403, 'invite_required', 'This invite code has been used.');
    if (place.result === 'domain') {
      throw new HttpError(429, 'rate_limited', DOMAIN_LIMIT, { 'retry-after': String(untilTomorrow()) }, { limit: 'domain' });
    }
    counted = place.counted;
    capped = place.capped === true;
  }
  let result;
  try {
    result = await stub(env, name).signup(name, values, limits(env), { expireDays: expiryDays(env) });
  } finally {
    if (registry && (!result || result.status !== 201)) await registry.release(invite, verified, counted);
  }
  // send() leaves capped out of the answer.
  return { ...result, capped };
}

// Sign-in and recovery: call runs the attempt on the account object. An emailed code for unlock lets it past the
// address's lock (codes.js); without one it runs under that lock (lock.js).
function signIn(names, call, keep = false) {
  return async (request, env) => {
    await limitRate(request, env.RATE_LIMITER);
    const body = await input.readJson(request);
    const email = input.email(body.email);
    const values = fields(body, names);
    const code = emailCodeField(body.emailCode);
    const name = await accountName(env, email);
    const account = stub(env, name);
    const attempt = (options) => call(account, values, options, name, env);
    return send(code ? await unlocked(env, email, code, attempt, keep) : await guarded(env, email, attempt));
  };
}

const login = signIn(['authKey', 'device'], (account, values, options, name, env) =>
  account.login(name, values, limits(env), options)
);
// The code stays for recover/finish, which uses it up.
const recoverStart = signIn(['recoveryAuth'], (account, values, options) => account.recoverStart(values, options), true);
const recoverFinish = signIn(
  ['recoveryAuth', 'kdf', 'salt', 'authKey', 'wrappedKey', 'device'],
  (account, values, options, name, env) => account.recoverFinish(name, values, limits(env), options)
);

// A signed-in route: run gets the account object the bearer token points at and the token.
function signedIn(run) {
  return async (request, env, url) => {
    const { stub, token } = session(request, env);
    return send(await run(stub, token, request, env, url));
  };
}

// A signed-in route whose JSON body holds fields for the account object's method of that name.
function withFields(method, names) {
  return signedIn(async (stub, token, request) => stub[method](token, fields(await input.readJson(request), names)));
}

// The booking page goes with the account. handleKey (optional): the device's key to take the handle back with an
// account made again later, as not every sign-up proves the address (PROTOCOL.md, Handles).
async function deleteAccount(request, env) {
  const { stub, token } = session(request, env);
  const body = await input.readJson(request);
  const handleKey = body.handleKey == null ? null : input.key(body.handleKey, 'handleKey', 32);
  const result = await stub.deleteAccount(token, { authKey: input.key(body.authKey, 'authKey', 32) });
  if (result.status === 204) {
    await registryObject(env)?.release();
    await owner.wipeAfterDelete(env, token, result.handle, handleKey ? toBase64url(await sha256(handleKey)) : null);
  }
  return send(result);
}

async function revoke(request, env, id) {
  const { stub, token } = session(request, env);
  if (!/^[A-Za-z0-9_-]{22}$/.test(id)) throw invalid('That is not a device id.');
  return send(await stub.revoke(token, id));
}

// A session's push endpoint for team chat's wakes (webpush.js; WORKSPACES.md, Push wakes). The session is checked
// first, with its own allowance of registrations, then the address against the push services this server posts to,
// and the account checks the session again where it writes. A failure of the account object, which a client can't
// tell from an outage, answers 503 so the device tries again; 400 is only for an endpoint that is wrong or not allowed.
async function putPushEndpoint(request, env) {
  if (!pushOn(env)) throw notFound();
  const { stub, token } = session(request, env);
  const allowed = await retryable(() => stub.checkWakeSession(token));
  if (allowed.status !== 204) return send(allowed);
  const fields = await endpointInput(await input.readJson(request), env);
  return send(await retryable(() => stub.setWakeEndpoint(token, fields)));
}

// Taking an endpoint back works whatever the settings, so a device can still remove one after the operator turned push
// wakes or team chat off.
async function deletePushEndpoint(request, env) {
  const { stub, token } = session(request, env);
  return send(await retryable(() => stub.clearWakeEndpoint(token)));
}

async function retryable(call) {
  try {
    return await call();
  } catch (err) {
    console.error('A push endpoint request failed:', err?.message || err);
    throw new HttpError(503, 'unavailable', 'The server could not save this right now. Try again shortly.', { 'retry-after': '30' });
  }
}

// The account routes by method and path, after the workspace routes.
const ROUTES = new Map(
  Object.entries({
    'POST /v1/prelogin': prelogin,
    'POST /v1/email-code': (request, env, url, ctx) => requestCode(request, env, ctx, positive(env.MAX_ACCOUNTS, 0)),
    'POST /v1/signup': (request, env, url, ctx) => signup(request, env, ctx),
    'POST /v1/login': login,
    'POST /v1/recover/start': recoverStart,
    'POST /v1/recover/finish': recoverFinish,
    'POST /v1/logout': signedIn((stub, token) => stub.logout(token)),
    'GET /v1/account': signedIn((stub, token, request, env) => stub.account(token, limits(env))),
    'POST /v1/password': withFields('changePassword', ['authKey', 'kdf', 'salt', 'newAuthKey', 'wrappedKey']),
    // Only checks the password, on the session's own lock (PROTOCOL.md, POST /v1/password/check).
    'POST /v1/password/check': withFields('checkPassword', ['authKey']),
    'POST /v1/recovery': withFields('replaceRecovery', ['authKey', 'recoveryAuth', 'recoveryWrappedKey']),
    'PUT /v1/push-endpoint': putPushEndpoint,
    'DELETE /v1/push-endpoint': deletePushEndpoint,
    'DELETE /v1/account': deleteAccount,
    'GET /v1/records': signedIn((stub, token, request, env, url) => {
      const { since, limit } = input.pullQuery(url);
      return stub.pull(token, since, limit);
    }),
    'POST /v1/records': signedIn(async (stub, token, request, env) => {
      await limitRate(request, env.PUSH_LIMITER);
      const body = await input.readPushJson(request);
      return stub.push(token, input.records(body.records), limits(env));
    }),
    'GET /v1/booking': (request, env, url) => owner.getBooking(request, env, url),
    'PUT /v1/booking': (request, env, url) => owner.putBooking(request, env, url),
    'DELETE /v1/booking': (request, env) => owner.deleteBooking(request, env),
    'GET /v1/booking/bookings': (request, env, url) => owner.listBookings(request, env, url)
  })
);

// The account routes with an id in the path: method, path and handler.
const PATH_ROUTES = [
  ['DELETE', /^\/v1\/devices\/([^/]+)$/, revoke],
  ['GET', /^\/v1\/booking\/handles\/([^/]+)$/, (request, env, handle) => owner.checkHandle(request, env, handle)],
  ['POST', /^\/v1\/booking\/bookings\/([^/]+)$/, (request, env, id) => owner.bookingAction(request, env, id)]
];

// The account object a bearer token points at. Only the token's shape is checked here; the object knows the session.
function session(request, env) {
  const match = (request.headers.get('authorization') || '').match(TOKEN);
  if (!match) throw new HttpError(401, 'unauthorized', 'Sign in first.');
  return { stub: stub(env, match[1]), token: match[0].slice('Bearer '.length) };
}

function stub(env, name) {
  if (!ACCOUNT_NAME.test(name)) throw new HttpError(401, 'unauthorized', 'Sign in first.');
  return accountObject(env, name);
}

// The hash of the invite code when it is one of INVITE_CODES, else null; the registry counts uses by it. Every code is
// compared, each through its hash, so the time shows neither the codes' lengths nor which one matched.
async function validInvite(env, invite) {
  if (typeof invite !== 'string' || !invite.trim()) return null;
  const given = await sha256(utf8(invite.trim()));
  let found = false;
  for (const code of list(env.INVITE_CODES)) {
    if (sameBytes(await sha256(utf8(code)), given)) found = true;
  }
  return found ? toBase64url(given) : null;
}

// How many accounts one invite code may make; 0 for any number. The default is one each.
function inviteUses(env) {
  if (env.INVITE_USES === undefined || env.INVITE_USES === '') return 1;
  const n = Number(env.INVITE_USES);
  return Number.isSafeInteger(n) && n >= 0 ? n : 1;
}

function limits(env) {
  const records = positive(env.MAX_RECORDS, 250000);
  return { records, bytes: positive(env.MAX_BYTES, 104857600), recordBytes: input.RECORD_BYTES, batch: input.BATCH };
}

// workspace and workspaces-v1 only with team chat on, emailCodes and email-codes only while codes go by email. A
// verified server says invite, so older apps still show the invite code field, which works there too; newer ones find
// signup in emailCodes.purposes.
async function info(env, url) {
  const { operator, jurisdiction: where, signups: mode } = config(env, url);
  const workspace = await workspaceInfo(env, url);
  const emailCodes = codesInfo(env);
  return {
    protocol: 1,
    version: pkg.version,
    operator,
    hosting: { provider: 'Cloudflare', company: 'Cloudflare, Inc.', country: 'US', jurisdiction: where },
    signups: mode === 'verified' ? 'invite' : mode,
    limits: limits(env),
    features: [...FEATURES, ...(workspace ? ['workspaces-v1'] : []), ...(emailCodes ? ['email-codes'] : [])],
    ...(emailCodes ? { emailCodes } : {}),
    ...(workspace ? { workspace } : {})
  };
}

function notFound() {
  return new HttpError(404, 'not_found', 'There is nothing here.');
}

// A guest's manage page or calendar file, /<handle>/booking/<id>[.ics].
const MANAGE_PATH = /^\/[^/]+\/booking\/[^/]+$/;
// The pages' script and icons: at the root of BOOKING_ORIGIN, else under /meet/assets/.
const ROOT_FILE = /^\/(?:booker\.js|favicon\.ico|favicon\.svg|apple-touch-icon\.png)$/;
// The pages' own script, icons and fonts at the root.
const PAGE_ASSET = /^\/(?:booker\.js|favicon\.ico|favicon\.svg|apple-touch-icon\.png|assets\/fonts\/[^/]+)$/;
// A page's JSON reads and llms.txt (meet.js), which answer for themselves at BOOKING_ORIGIN, a JSON 404 included.
const BOOKING_READ = /^\/(?:llms\.txt|api|api\/slots|api\/bookings\/[^/]+)$/;

// Whether a read on a former root names the booking pages: /mcp, /llms.txt, a handle's JSON reads and llms.txt, or a
// page, /<handle> or /<handle>/<type>, while that handle has a page or moved. The lookup is the page read's own.
async function movedBookingPath(env, method, path) {
  if (path === '/mcp' || path === '/llms.txt') return true;
  const match = path.match(/^\/([^/]+)(\/.*)?$/);
  if (!match || input.handleCheck(match[1], blockedHandles(env), true)) return false;
  const rest = match[2] ?? '';
  if (BOOKING_READ.test(rest)) return true;
  if (!isPage(method, rest)) return false;
  const view = await bookingObject(env, match[1]).view(bookingTimes(env));
  return view.state !== 'none';
}

// The same path and query at BOOKING_ORIGIN: 301 for reads, with CORS so a cross-site fetch can follow, and 308 for the
// rest, so a client sends its POST again. rest: the path under the pages.
function toRoot(request, root, url, rest = url.pathname.slice('/meet'.length)) {
  const file = url.pathname.slice('/meet/assets'.length);
  if (url.pathname.startsWith('/meet/assets/') && ROOT_FILE.test(file)) rest = file;
  const reading = request.method === 'GET' || request.method === 'HEAD';
  return redirect(reading ? 301 : 308, `${root}${rest || '/'}${url.search}`, reading ? READ_CORS : {});
}
