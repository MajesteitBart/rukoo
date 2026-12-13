'use strict';
// Shared limits, identities, error codes and UTF-8 mention ranges on the team chat wire.
const { t } = require('../../i18n');
const { AccountError } = require('../account/client');
const ID = (prefix) => new RegExp(`^${prefix}_[A-Za-z0-9_-]{22}$`);
const WORKSPACE_ID = ID('w'), CONVERSATION_ID = ID('c'), MEMBER_ID = ID('u'), EVENT_ID = ID('e'), GRANT_ID = ID('g'), INVITE_ID = ID('i'), FILE_ID = ID('f');
const LOCAL_ID = /^[A-Za-z0-9_-]{22}$/, SHA256 = /^[0-9a-f]{64}$/, SECRET = /^[A-Za-z0-9_-]{43}$/, GENERATION = /^[A-Za-z0-9_-]{22}$/;
const RGI_EMOJI = /^\p{RGI_Emoji}$/v; // one fully qualified RGI emoji, as the server checks a reaction (rich contract 2.4)
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/, CURSOR = /^[A-Za-z0-9_-]{1,400}$/; // the server refuses a longer cursor
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, EVENT_KIND = /^[a-z]+(\.[a-z_]+)+$/;
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
const NAME_LENGTH = 80, TEXT_BYTES = 16384, MENTIONS_MAX = 32, DRAFT_BYTES = 4 * TEXT_BYTES, DRAFT_MENTIONS = 100; // a draft may hold more than Send takes
const LINK_LENGTH = 2000, INVITE_CHANNELS = 20, INVITE_EXPIRY = [86400, 259200, 604800], DM_OTHERS = 7;
// What one answer may hold: rooms and evictions together, removed IDs per room, inline events, events per page.
const FEED_ROWS = 100, REMOVED_IDS = 64, INLINE_EVENTS = 20, EVENTS_PAGE = 100, BADGE_CAP = 100;
const NAME_UNITS = 200; // the server keeps names to 80 code points; this leaves room and refuses nonsense
const MEMBERS_MAX = 20000, CHANNELS_MAX = 10000, BLOCKS_MAX = 10000, INVITES_MAX = 1000, WORKSPACES_MAX = 200;
const ATTACHMENTS_MAX = 10, PREVIEWS_MAX = 3, REACTIONS_MAX = 20, EMOJI_BYTES = 64, FILE_NAME = 255, FILE_TYPE = 127, IMAGE_SIDE = 65535, URL_LENGTH = 4096;
const PREVIEW_TITLE = 402, PREVIEW_DESCRIPTION = 1002, PREVIEW_SITE = 202;
const MEMBER_ROLES = ['owner', 'admin', 'member', 'guest'], MEMBER_STATES = ['active', 'left', 'removed', 'deleted'], ROOM_ROLES = ['manager', 'member'];
const CLOSED_REASONS = ['left', 'ineligible', 'closed'], SCOPES = ['account', 'workspace', 'conversation'];
const LIMITS = ['members', 'conversations', 'invites', 'bytes', 'dailyDms', 'fileBytes', 'files', 'uploads', 'agents'];
const AGENT_ANSWERS = ['everyone', 'sponsor', 'members'], AGENT_CHOSEN = 50, AGENT_KEY = /^rka_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;
const AGENT_CHOSEN_WIRE = 200, TIME_MAX = 8.64e15; // room for a server with a higher limit than this version's
const encoder = new TextEncoder(), utf8Length = (text) => encoder.encode(text).length;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// The text key of each code the renderer tells apart (contract 3.15).
const KEYS = { network: 'chat.errors.network', signed_out: 'chat.errors.signedOut', upgrade_required: 'chat.errors.upgrade',
  rate_limited: 'chat.errors.rateLimited', not_found: 'chat.errors.notFound', forbidden: 'chat.errors.forbidden',
  cosign_required: 'chat.channel.addGuestNeedsAdmin', workspace_limit: 'chat.errors.workspaceLimit', workspaces_full: 'chat.errors.workspacesFull',
  workspace_account_scope: 'chat.errors.accountScope', dm_unavailable: 'chat.errors.dmUnavailable', blocked: 'chat.errors.blocked',
  name_taken: 'chat.errors.nameTaken', last_owner: 'chat.errors.lastOwner', last_manager: 'chat.errors.lastManager',
  members_remain: 'chat.errors.membersRemain', archived: 'chat.errors.archived', invite_gone: 'chat.errors.inviteGone', quota: 'chat.errors.quota',
  invalid: 'chat.errors.invalid', bad_link: 'chat.join.badLink', other_server: 'chat.join.otherHost', not_saved: 'chat.errors.notSaved',
  paused: 'chat.errors.paused', server: 'chat.errors.failed', operation_conflict: 'chat.errors.operationConflict', submission_expired: 'chat.errors.failed',
  stale_grant: 'chat.errors.failed', stale_generation: 'chat.errors.failed', history_regressed: 'chat.errors.failed', reset_required: 'chat.errors.failed',
  reaction_limit: 'chat.errors.reactionLimit', files_off: 'chat.errors.filesOff', too_large: 'chat.errors.fileTooLarge',
  files_unavailable: 'chat.errors.filesUnavailable', invalid_state: 'chat.errors.failed', expired: 'chat.errors.failed',
  unreadable: 'chat.errors.fileUnreadable', file_gone: 'chat.errors.fileGone', file_changed: 'chat.errors.fileChanged', agent_limit: 'chat.errors.agentLimit',
  agent_in_dm: 'chat.errors.agentInDm', agent_not_manager: 'chat.errors.agentNotManager', agent_block: 'chat.errors.agentBlock',
  agent_role: 'chat.errors.agentRole', sponsor_not_in_channel: 'chat.errors.agentSponsorNotInChannel' };
// The engines turn these into outbox rows and workspace states; they never reach the window (contract 3.15).
const INTERNAL = new Set(['operation_conflict', 'submission_expired', 'stale_grant', 'stale_generation', 'history_regressed', 'reset_required']);
const QUOTA_KEYS = { members: 'chat.errors.quotaMembers', conversations: 'chat.errors.quotaConversations', invites: 'chat.errors.quotaInvites',
  bytes: 'chat.errors.quotaBytes', files: 'chat.errors.quotaFiles' };
const NAME_FIELDS = new Set(['name', 'displayName']);
function errorKey(code, { scope, limit, field } = {}) {
  if (code === 'not_found' && scope === 'workspace') return 'chat.errors.goneWorkspace';
  if (code === 'not_found') return scope === 'conversation' ? 'chat.errors.goneConversation' : 'chat.errors.notFound';
  if (code === 'rate_limited' && ['dailyDms', 'uploads'].includes(limit)) return limit === 'uploads' ? 'chat.errors.uploadsLimit' : 'chat.errors.dailyDms';
  if (code === 'quota') return QUOTA_KEYS[limit] || 'chat.errors.quota';
  if (code === 'invalid' && NAME_FIELDS.has(field)) return 'chat.errors.invalidName';
  return KEYS[code] || KEYS.server;
}
// chat = true is what main.js's windowError() looks for to pass the code and its details to the renderer.
class ChatError extends Error {
  constructor(code, opts = {}) {
    const known = Object.hasOwn(KEYS, code) ? code : 'server', key = errorKey(known, opts);
    const params = { count: Number.isSafeInteger(opts.retryAfter) ? opts.retryAfter : 1, host: opts.host ?? '…', own: opts.own ?? '…' };
    Object.assign(params, { workspace: opts.workspace ?? '…', name: opts.name ?? '…' });
    let message;
    try { message = t(key, params); } catch (_) { message = known; }
    super(message, opts.cause ? { cause: opts.cause } : undefined);
    Object.assign(this, { name: 'ChatError', chat: true, code: known, status: Number.isSafeInteger(opts.status) ? opts.status : 0,
      field: typeof opts.field === 'string' ? opts.field.slice(0, 200) : null, scope: SCOPES.includes(opts.scope) ? opts.scope : null,
      retryAfter: Number.isSafeInteger(opts.retryAfter) ? Math.min(Math.max(opts.retryAfter, 1), 3600) : null,
      channels: Array.isArray(opts.channels) ? opts.channels.filter((c) => typeof c === 'string' && CONVERSATION_ID.test(c)).slice(0, 100) : null,
      member: typeof opts.member === 'string' && MEMBER_ID.test(opts.member) ? opts.member : null,
      limit: typeof opts.limit === 'string' && LIMITS.includes(opts.limit) ? opts.limit : null });
    if (typeof opts.where === 'string') this.where = opts.where; // such as 'changes[3].head', for logs and tests
  }
}
function chatError(err) {
  if (err instanceof ChatError) return err;
  if (!(err instanceof AccountError || (err && typeof err.code === 'string' && typeof err.status === 'number'))) return new ChatError('server', { cause: err });
  const details = err.details && typeof err.details === 'object' ? err.details : {};
  let code = err.code;
  if (code === 'unauthorized' || err.status === 401) code = 'signed_out';
  else if (code === 'too_large' && err.status !== 413) code = 'server'; // a 413 is a file over the server's limit; client.js's too_large an unreadable answer
  else if (!Object.hasOwn(KEYS, code)) code = 'server';
  const { field, scope, retryAfter, channels, member, limit } = details;
  return new ChatError(code, { status: err.status, field, scope, retryAfter, channels, member, limit, cause: err });
}
const isInternal = (code) => INTERNAL.has(code);
// The first rule of contract 3.17 that byte ranges break in text (as in test/fixtures/chat-vectors.json), or null.
function mentionRule(text, mentions, max = MENTIONS_MAX) {
  if (!Array.isArray(mentions)) return 'bad_shape';
  if (mentions.length > max) return 'too_many';
  const utf8 = Buffer.from(text, 'utf8'), between = (at) => at === utf8.length || (at < utf8.length && (utf8[at] & 0xc0) !== 0x80);
  let prev = null;
  for (const m of mentions) {
    if (!isObject(m) || !Number.isSafeInteger(m.start) || !Number.isSafeInteger(m.end) || m.start < 0 || m.end < 0) return 'bad_shape';
    if (typeof m.actor !== 'string' || !MEMBER_ID.test(m.actor)) return 'bad_actor';
    if (m.end <= m.start) return 'empty';
    if (m.end > utf8.length) return 'past_end';
    if (!between(m.start) || !between(m.end)) return 'split_character';
    if (prev && m.start < prev.start) return 'out_of_order';
    if (prev && m.start < prev.end) return 'overlap';
    prev = m;
  }
  return null;
}
function checkMentions(text, mentions, { max = MENTIONS_MAX, field = 'mentions' } = {}) {
  if (typeof text !== 'string') throw new ChatError('invalid', { field: 'text' });
  const list = mentions ?? [], rule = mentionRule(text, list, max);
  if (rule) throw new ChatError('invalid', { field, where: rule });
  return list.map((m) => ({ actor: m.actor, start: m.start, end: m.end }));
}
module.exports = { WORKSPACE_ID, CONVERSATION_ID, MEMBER_ID, EVENT_ID, GRANT_ID, INVITE_ID, FILE_ID, LOCAL_ID, SHA256, RGI_EMOJI, SECRET, GENERATION, KEY_ID,
  CURSOR, UUID_V7, EVENT_KIND, NAME_LENGTH, TEXT_BYTES, MENTIONS_MAX, DRAFT_BYTES, DRAFT_MENTIONS, LINK_LENGTH, INVITE_CHANNELS, INVITE_EXPIRY, DM_OTHERS,
  FEED_ROWS, REMOVED_IDS, INLINE_EVENTS, EVENTS_PAGE, BADGE_CAP, NAME_UNITS, MEMBERS_MAX, CHANNELS_MAX, BLOCKS_MAX, INVITES_MAX, WORKSPACES_MAX,
  ATTACHMENTS_MAX, PREVIEWS_MAX, REACTIONS_MAX, EMOJI_BYTES, FILE_NAME, FILE_TYPE, IMAGE_SIDE, URL_LENGTH, PREVIEW_TITLE, PREVIEW_DESCRIPTION, PREVIEW_SITE,
  MEMBER_ROLES, MEMBER_STATES, ROOM_ROLES, CLOSED_REASONS, AGENT_ANSWERS, AGENT_CHOSEN, AGENT_KEY, AGENT_CHOSEN_WIRE, utf8Length, errorKey, ChatError,
  chatError, isInternal, mentionRule, checkMentions, MIME, TIME_MAX, isObject };
