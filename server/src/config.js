// @ts-check
// Settings read from the Worker's environment, shared by the routes and the objects. Every Durable Object namespace
// goes through the configured jurisdiction: an object is found per jurisdiction, so one looked up without it would
// seem not to exist.

import { hmac, toBase64url } from './bytes.js';
import { fileStore } from './filestore.js';
import { HttpError } from './input.js';
import { mailer, text } from './mail.js';

export const JURISDICTIONS = ['eu', 'us', 'fedramp'];
const SIGNUP_MODES = ['open', 'verified', 'invite', 'closed'];
// A shorter pepper is easier to guess, and with it the account name of any address.
const PEPPER_MIN = 16;
export const ACCOUNT_NAME = /^[A-Za-z0-9_-]{43}$/;
// The fewest days EXPIRE_UNUSED_DAYS counts as: an account is checked no sooner than a day after its sign-up day, so
// a request from that day, such as a booking page being published, is long finished by then.
export const EXPIRE_MIN_DAYS = 2;

// A setting as trimmed lowercase text.
export function lower(/** @type {unknown} */ value) {
  return String(value ?? '').trim().toLowerCase();
}

// The entries of a comma-separated setting, trimmed, without empty ones.
export function list(/** @type {unknown} */ value) {
  return String(value || '').split(',').map((entry) => entry.trim()).filter(Boolean);
}

// A keyed hash made with PEPPER, so a copy of the storage doesn't give away what it was made of.
export async function pepperHash(/** @type {ServerEnv} */ env, /** @type {string} */ value) {
  return toBase64url(await hmac(env.PEPPER, value));
}

export function configProblem(/** @type {ServerEnv} */ env) {
  if (typeof env.PEPPER !== 'string' || env.PEPPER.length < PEPPER_MIN) {
    return `This server has no PEPPER secret. Set a random one of at least ${PEPPER_MIN} characters with: npx wrangler secret put PEPPER`;
  }
  if (lower(env.JURISDICTION) && !jurisdiction(env)) {
    return 'The JURISDICTION variable must be eu, us, fedramp or empty. Fix it in wrangler.jsonc and deploy again.';
  }
  return null;
}

export function checkConfig(/** @type {ServerEnv} */ env) {
  const problem = configProblem(env);
  if (problem) throw new HttpError(500, 'not_configured', problem);
}

export function jurisdiction(/** @type {ServerEnv} */ env) {
  const where = lower(env.JURISDICTION);
  return JURISDICTIONS.includes(where) ? where : null;
}

// The named object in a namespace, in the jurisdiction. binding is any: the classes' RPC types are too deep for tsc.
function object(/** @type {ServerEnv} */ env, /** @type {any} */ binding, /** @type {string} */ name) {
  const where = jurisdiction(env);
  const ns = where ? binding.jurisdiction(where) : binding;
  return ns.get(ns.idFromName(name));
}

// The routing name of an address's account object. It never changes for an address: that is how the account is found.
export async function accountName(/** @type {ServerEnv} */ env, /** @type {string} */ email) {
  return pepperHash(env, `account\n${email}`);
}

// The account object with a routing name. Callers check the name's shape first.
export function accountObject(/** @type {ServerEnv} */ env, /** @type {string} */ name) {
  return object(env, env.ACCOUNTS, name);
}

// The booking page object for a handle. A handle that was never claimed leaves its object empty.
export function bookingObject(/** @type {ServerEnv} */ env, /** @type {string} */ handle) {
  return object(env, env.BOOKINGS, `booking\n${handle}`);
}

export function registryObject(/** @type {ServerEnv} */ env) {
  return env.REGISTRY ? object(env, env.REGISTRY, 'registry') : null;
}

// The registry object that keeps the sign-in lock of an address (lock.js): one of 64, by the first character of the
// lock's hash, so a flood of attempts spreads over these and leaves the server's own registry, which keeps the counts
// and the emailed codes, to everyone else. Same class, so no migration of their own.
export function lockObject(/** @type {ServerEnv} */ env, /** @type {string} */ address) {
  return env.REGISTRY ? object(env, env.REGISTRY, `lock\n${address.slice(0, 1)}`) : null;
}

// The object of one workspace (workspace.js). An id nobody made leaves its object empty.
export function workspaceObject(/** @type {ServerEnv} */ env, /** @type {string} */ id) {
  return object(env, env.WORKSPACES, `workspace\n${id}`);
}

// Team chat is off until the operator turns it on, the last step of a rollout: every route must already run a build
// that knows workspaces (WORKSPACES.md, Conventions).
export function workspacesOn(/** @type {ServerEnv} */ env) {
  return Boolean(env.WORKSPACES) && lower(env.WORKSPACE_MODE) === 'on';
}

// What a workspace may hold. contentBytes, all its message text, stays well under what one Durable Object stores (10 GB
// paid, 1 GB free). fileBytes is the largest file; filesBytes all its files in the bucket, apart from contentBytes.
export function workspaceLimits(/** @type {ServerEnv} */ env) {
  return {
    max: positive(env.MAX_WORKSPACES, 100),
    perAccount: positive(env.MAX_WORKSPACES_PER_ACCOUNT, 3),
    memberships: positive(env.MAX_WORKSPACE_MEMBERSHIPS, 50),
    members: positive(env.WORKSPACE_MEMBERS, 100),
    sockets: positive(env.WORKSPACE_SOCKETS, 200),
    conversations: positive(env.WORKSPACE_CONVERSATIONS, 8192),
    textBytes: 16384,
    contentBytes: positive(env.WORKSPACE_BYTES, 1073741824),
    retentionDays: positive(env.WORKSPACE_RETENTION_DAYS, 90),
    fileBytes: positive(env.WORKSPACE_FILE_BYTES, 26214400),
    filesBytes: positive(env.WORKSPACE_FILES_BYTES, 5368709120)
  };
}

// Agents (WORKSPACES.md, Agents in channels): active agents per workspace, 20 unless set and 0 or "off" for none;
// depth, the longest chain of agents answering agents; replies, per agent per hour.
export function agentLimits(/** @type {ServerEnv} */ env) {
  const raw = lower(env.WORKSPACE_AGENTS);
  const off = raw === '0' || raw === 'off' || raw === 'false';
  return {
    agents: off ? 0 : positive(raw, 20),
    depth: positive(env.WORKSPACE_AGENT_DEPTH, 3),
    replies: positive(env.WORKSPACE_AGENT_REPLIES, 120)
  };
}

export function agentsOn(/** @type {ServerEnv} */ env) {
  return workspacesOn(env) && agentLimits(env).agents > 0;
}

// The one address workspaces on this server are known by, or null for each request's own.
export function workspaceOrigin(/** @type {ServerEnv} */ env) {
  return originOf(env.WORKSPACE_ORIGIN);
}

// Files need a store: the WORKSPACE_FILES bucket or an S3-compatible one (filestore.js).
export function filesOn(/** @type {ServerEnv} */ env) {
  return fileStore(env) !== null;
}

// Which store holds the files, for the privacy statement: null, { store: 'r2' }, or { store: 's3', provider, place }.
export function filesStorage(/** @type {ServerEnv} */ env) {
  const store = fileStore(env);
  if (!store) return null;
  if (store.kind === 'r2') return { store: 'r2' };
  return { store: 's3', provider: text(env.WORKSPACE_FILES_S3_PROVIDER), place: text(env.WORKSPACE_FILES_S3_PLACE) };
}

// Where upload and download links point: WORKSPACE_FILES_ORIGIN, else the workspace's own address.
export function filesOrigin(/** @type {ServerEnv} */ env, /** @type {URL} */ url) {
  return originOf(env.WORKSPACE_FILES_ORIGIN) ?? workspaceOrigin(env) ?? url.origin;
}

// WEB_APP "on": Rukoo in the browser runs on the website in front of this server, which needs team chat.
export function webAppOn(/** @type {ServerEnv} */ env) {
  return workspacesOn(env) && lower(env.WEB_APP) === 'on';
}

export function previewsOn(/** @type {ServerEnv} */ env) {
  return lower(env.WORKSPACE_PREVIEWS) !== 'off';
}

// For tests only: "host:port" pairs the link fetcher may reach although the address rules refuse them.
export function previewHosts(/** @type {ServerEnv} */ env) {
  return new Set(list(env.WORKSPACE_PREVIEW_HOSTS).map((entry) => entry.toLowerCase()));
}

// The host names of this server's own addresses, which a link card never fetches, on any port.
export function ownHosts(/** @type {ServerEnv} */ env, /** @type {URL} */ url) {
  const hosts = new Set([url.hostname.toLowerCase()]);
  for (const value of [env.WORKSPACE_ORIGIN, env.WORKSPACE_FILES_ORIGIN, env.BOOKING_ORIGIN]) {
    const origin = originOf(value);
    if (origin) hosts.add(new URL(origin).hostname.toLowerCase());
  }
  return hosts;
}

// Missing means invite, the default. Anything unrecognized means closed, so a typo never opens a private server, and
// verified falls back to invite where codes can't be sent, so losing the mail key never opens it.
export function signups(/** @type {ServerEnv} */ env) {
  if (env.SIGNUPS === undefined) return 'invite';
  const mode = lower(env.SIGNUPS);
  if (mode === 'verified' && !emailCodesOn(env)) return 'invite';
  return SIGNUP_MODES.includes(mode) ? mode : 'closed';
}

// Codes by email need a way to send mail and the registry, which keeps them.
export function emailCodesOn(/** @type {ServerEnv} */ env) {
  return Boolean(env.REGISTRY) && mailer(env) !== null;
}

// Whether a workspace invitation may stand in for an invite code at sign-up; only "off" turns it off.
export function workspaceSignups(/** @type {ServerEnv} */ env) {
  return lower(env.WORKSPACE_SIGNUPS) !== 'off';
}

// Without a PRIVACY_URL of its own, the server points to the statement it serves itself (privacy.js).
export function config(/** @type {ServerEnv} */ env, /** @type {URL} */ url) {
  return {
    operator: {
      name: text(env.OPERATOR_NAME),
      url: text(env.OPERATOR_URL),
      contact: text(env.OPERATOR_CONTACT),
      privacy: text(env.PRIVACY_URL) || `${url.origin}/privacy`
    },
    jurisdiction: jurisdiction(env),
    signups: signups(env)
  };
}

export function positive(/** @type {unknown} */ value, /** @type {number} */ fallback) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

// A count setting that takes 0 too, for none or off: a whole number, or the fallback when it is unset or isn't one.
export function limit(/** @type {unknown} */ value, /** @type {number} */ fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
}

// Days after which an account that was never used is deleted (account.js, expireUnused); 0, also when unset, for never.
export function expiryDays(/** @type {ServerEnv} */ env) {
  const days = limit(/** @type {{ EXPIRE_UNUSED_DAYS?: unknown }} */ (env).EXPIRE_UNUSED_DAYS, 0);
  return days > 0 ? Math.max(days, EXPIRE_MIN_DAYS) : 0;
}

// An http(s) address as an origin, or null when it is empty or isn't one.
function originOf(/** @type {unknown} */ value) {
  const address = text(value);
  if (!address) return null;
  try {
    const { protocol, origin } = new URL(address);
    return protocol === 'https:' || protocol === 'http:' ? origin : null;
  } catch {
    return null;
  }
}

function originList(/** @type {unknown} */ value) {
  return new Set(list(value).map(originOf).filter(Boolean));
}

// BOOKING_ORIGIN as an origin, or null. With one, booking pages live at its root and /meet redirects there from every
// address; without one they live under /meet everywhere. A broken setting counts as none.
export function bookingRoot(/** @type {ServerEnv} */ env) {
  return originOf(env.BOOKING_ORIGIN);
}

// Origins booking pages used to live at, whose /meet/<handle> links still name the same pages (the MCP link argument).
export function bookingAliases(/** @type {ServerEnv} */ env) {
  return originList(env.BOOKING_ALIASES);
}

// Origins whose root held the booking pages before BOOKING_ORIGIN did. Reads of the pages there redirect to it, other
// reads get their own 404 (lost.js), and the rest is still answered there (index.js). None without a BOOKING_ORIGIN.
export function bookingFormerRoots(/** @type {ServerEnv} */ env) {
  const root = bookingRoot(env);
  if (!root) return new Set();
  const roots = originList(env.BOOKING_FORMER_ROOTS);
  roots.delete(root);
  return roots;
}

// The origin booking pages are shared under: BOOKING_ORIGIN, else the one the request came in on.
export function bookingOrigin(/** @type {ServerEnv} */ env, /** @type {URL} */ url) {
  return bookingRoot(env) ?? url.origin;
}

// The address every booking page's address starts with: https://meet.rukoo.io, or https://<this server>/meet.
export function bookingBase(/** @type {ServerEnv} */ env, /** @type {URL} */ url) {
  return bookingRoot(env) ?? `${url.origin}/meet`;
}

// The same as a path on this request's address: '' at the root of BOOKING_ORIGIN or of a former root, else '/meet'.
export function bookingPrefix(/** @type {ServerEnv} */ env, /** @type {URL} */ url) {
  return bookingRoot(env) === url.origin || bookingFormerRoots(env).has(url.origin) ? '' : '/meet';
}

// The pages' script: /booker.js at the root (/assets/ belongs to the website there), else /meet/assets/booker.js.
export function bookerPath(/** @type {ServerEnv} */ env, /** @type {URL} */ url) {
  const prefix = bookingPrefix(env, url);
  return prefix ? `${prefix}/assets/booker.js` : '/booker.js';
}

// The pages' fonts (fonts.js): /assets/fonts/ at the root, where the website has the same files, else under /meet.
export function fontDir(/** @type {ServerEnv} */ env, /** @type {URL} */ url) {
  return `${bookingPrefix(env, url)}/assets/fonts/`;
}

// The pages' icons (icons.js): the root itself, where browsers look for /favicon.ico, else /meet/assets/.
export function iconDir(/** @type {ServerEnv} */ env, /** @type {URL} */ url) {
  const prefix = bookingPrefix(env, url);
  return prefix ? `${prefix}/assets/` : '/';
}

// The origins a booking write may come from: the page's own, as served on either address.
export function bookingOrigins(/** @type {ServerEnv} */ env, /** @type {URL} */ url) {
  return new Set([url.origin, bookingOrigin(env, url)]);
}

// The operator's kill switch: handles listed here answer 404 and can't be claimed.
export function blockedHandles(/** @type {ServerEnv} */ env) {
  return list(env.BLOCKED_HANDLES).map((handle) => handle.toLowerCase());
}

// Hours after the last publish when every type needs the host's confirmation, and days after which no times show.
export function bookingTimes(/** @type {ServerEnv} */ env) {
  const hours = positive(env.BOOKING_STALE_HOURS, 24);
  const days = positive(env.BOOKING_DARK_DAYS, 7);
  return { staleMs: hours * 60 * 60 * 1000, darkMs: days * 24 * 60 * 60 * 1000 };
}

// The client's address, and the network it counts as: IPv6 clients usually have a whole /64 to pick addresses from.
export function clientAddress(/** @type {Request} */ request) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  return ip.includes(':') ? ipv6Prefix(ip) : ip;
}

// IPv4 per /24, IPv6 per /64: the unit the per-network daily cap counts.
export function clientNetwork(/** @type {Request} */ request) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (ip.includes(':')) return ipv6Prefix(ip);
  const parts = ip.split('.');
  return parts.length === 4 ? `${parts.slice(0, 3).join('.')}.0/24` : ip;
}

export function ipv6Prefix(/** @type {string} */ ip) {
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

// Limits a client address when the limiter binding exists. Without the binding there is no limit.
export async function limitRate(/** @type {Request} */ request, /** @type {RateLimit | undefined} */ limiter) {
  if (!limiter) return;
  const { success } = await limiter.limit({ key: clientAddress(request) });
  if (!success) throw new HttpError(429, 'rate_limited', 'Too many requests. Try again in a minute.', { 'retry-after': '60' });
}
