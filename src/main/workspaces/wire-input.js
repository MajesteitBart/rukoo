'use strict';
// Renderer arguments for workspace IPC (team chat contract 4.4).
const { WORKSPACE_ID, CONVERSATION_ID, MEMBER_ID, EVENT_ID, INVITE_ID, FILE_ID, LOCAL_ID, RGI_EMOJI, NAME_LENGTH, TEXT_BYTES, DRAFT_BYTES,
  DRAFT_MENTIONS, LINK_LENGTH, INVITE_CHANNELS, INVITE_EXPIRY, DM_OTHERS, NAME_UNITS, ATTACHMENTS_MAX, EMOJI_BYTES, FILE_NAME, FILE_TYPE, IMAGE_SIDE,
  URL_LENGTH, MEMBER_ROLES, ROOM_ROLES, AGENT_ANSWERS, AGENT_CHOSEN, utf8Length, ChatError, checkMentions, MIME, TIME_MAX, isObject } = require('./wire-types');
const invalid = (field) => new ChatError('invalid', { field }), given = (v) => v !== undefined && v !== null;
const ensure = (ok, v, field) => { if (!ok) throw invalid(field); return v; }, plain = (v, field) => ensure(isObject(v), v, field);
// Renderer names count Unicode code points after trimming. Bound raw UTF-16 input before walking it.
const trimmedName = (max, rawMax, forbidden) => function name(value, field = 'name') {
  if (typeof value !== 'string' || value.length > rawMax) throw invalid(field);
  const trimmed = value.trim();
  return ensure(trimmed && trimmed.isWellFormed() && [...trimmed].length <= max && !forbidden.test(trimmed), trimmed, field);
};
const name = trimmedName(NAME_LENGTH, NAME_UNITS * 4, /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u);
const fileName = trimmedName(FILE_NAME, FILE_NAME * 8, /[\p{Cc}/\\]/u);
const pattern = (re, field) => (v) => ensure(typeof v === 'string' && re.test(v), v, field);
const orNull = (check) => (v) => (v === null || v === undefined ? null : check(v));
const seqValue = (v, field, min) => ensure(Number.isSafeInteger(v) && v >= min, v, field);
function textOf(v, { field = 'text', maxBytes, allowEmpty }) {
  if (typeof v !== 'string' || !v.isWellFormed()) throw invalid(field);
  return ensure(!(utf8Length(v) > maxBytes || (!allowEmpty && v.trim() === '')), v, field);
}
const oneOfInput = (v, values, field) => ensure(values.includes(v), v, field);
const mimeType = (v, field = 'type') => ensure(typeof v === 'string' && v.length <= FILE_TYPE && MIME.test(v), v, field);
const sideOf = (v, field) => (v === undefined || v === null ? undefined : ensure(Number.isSafeInteger(v) && v >= 1 && v <= IMAGE_SIDE, v, field));
// A File object as the renderer hands it back in a draft; agentKey: true when main found an agent's key in it (files.js).
function fileObject(v, field = 'attachments') {
  const out = { id: pattern(FILE_ID, field)(plain(v, field).id), name: fileName(v.name, field), type: mimeType(v.type, field) };
  out.size = ensure(Number.isSafeInteger(v.size) && v.size >= 1, v.size, field);
  for (const side of ['width', 'height']) if (given(v[side])) out[side] = sideOf(v[side], field);
  if (given(v.expiresAt)) out.expiresAt = ensure(Number.isSafeInteger(v.expiresAt) && v.expiresAt >= 0 && v.expiresAt <= TIME_MAX, v.expiresAt, field);
  if (v.agentKey !== undefined && typeof v.agentKey !== 'boolean') throw invalid(field);
  if (v.agentKey === true) out.agentKey = true;
  return out;
}
function uniqueList(values, field, max, read, { min = 0, key } = {}) {
  if (!Array.isArray(values) || values.length < min || values.length > max) throw invalid(field);
  const out = values.map(read);
  return ensure(new Set(key ? out.map(key) : out).size === out.length, out, field);
}
const fileObjects = (v, field = 'attachments') => uniqueList(v ?? [], field, ATTACHMENTS_MAX, (f) => fileObject(f, field), { key: (f) => f.id });
const fileIds = (v, field = 'attachments') => uniqueList(v ?? [], field, ATTACHMENTS_MAX, pattern(FILE_ID, field));
const members = pattern(MEMBER_ID, 'members'), agentMembers = (v) => uniqueList(v ?? [], 'members', AGENT_CHOSEN, members);
const PATH_LENGTH = 32767; // the longest path chatStage takes: Windows' extended paths
const input = {
  ws: pattern(WORKSPACE_ID, 'ws'), conversation: pattern(CONVERSATION_ID, 'conversation'), member: pattern(MEMBER_ID, 'member'),
  message: pattern(EVENT_ID, 'message'), root: orNull(pattern(EVENT_ID, 'root')), invite: pattern(INVITE_ID, 'invite'), local: pattern(LOCAL_ID, 'local'),
  name, seq: (v, field = 'seq') => seqValue(v, field, 0), before: (v) => seqValue(v, 'before', 1), bool: (v, field) => ensure(typeof v === 'boolean', v, field),
  link: (v) => ensure(!(typeof v !== 'string' || v.trim() === '' || v.length > LINK_LENGTH), v, 'link'),
  send(v) {
    const attachments = fileIds(plain(v, 'input').attachments), text = textOf(v.text, { maxBytes: TEXT_BYTES, allowEmpty: attachments.length > 0 });
    return { text, mentions: checkMentions(text, v.mentions), root: input.root(v.root), attachments };
  },
  draft(v) {
    if (v === null || v === undefined) return null;
    const text = textOf(plain(v, 'draft').text, { maxBytes: DRAFT_BYTES, allowEmpty: true });
    return { text, mentions: checkMentions(text, v.mentions, { max: DRAFT_MENTIONS }), attachments: fileObjects(v.attachments) };
  },
  file: pattern(FILE_ID, 'file'), stage: pattern(LOCAL_ID, 'stage'),
  emoji: (v) => ensure(typeof v === 'string' && v.isWellFormed() && utf8Length(v) <= EMOJI_BYTES && RGI_EMOJI.test(v), v, 'emoji'),
  stageSource(v) {
    const { path } = plain(v, 'source'), bad = typeof path !== 'string' || !path || path.length > PATH_LENGTH || !path.isWellFormed() || path.includes('\0');
    if (path !== undefined) return { path: ensure(!bad, path, 'path') };
    if (!(v.bytes instanceof Uint8Array)) throw invalid('bytes');
    const type = v.type === undefined || v.type === null || v.type === '' ? null : mimeType(String(v.type).toLowerCase().split(';')[0].trim());
    return { name: fileName(v.name), type, bytes: v.bytes };
  },
  fileAction: (v) => oneOfInput(v, ['view', 'open', 'save'], 'action'),
  previewUrl: (v) => ensure(typeof v === 'string' && v.length <= URL_LENGTH && /^https?:\/\/\S+$/i.test(v), v, 'url'),
  openOptions(v) { return given(v) && given(plain(v, 'opts').at) ? { at: seqValue(v.at, 'at', 1) } : {}; },
  resendOptions: (v) => ({ mode: oneOfInput(plain(v, 'opts').mode, ['send', 'retry', 'withoutMentions'], 'mode') }),
  newWorkspace: (v) => ({ name: name(plain(v, 'input').name, 'name'), displayName: name(v.displayName, 'displayName') }),
  join: (v) => ({ link: input.link(plain(v, 'input').link), name: name(v.name, 'name') }),
  workspaceRole: (v) => oneOfInput(v, MEMBER_ROLES, 'role'), channelRole: (v) => oneOfInput(v, ROOM_ROLES, 'role'),
  newInvite(v) {
    const role = oneOfInput(plain(v, 'input').role, ['member', 'guest'], 'role');
    const channels = uniqueList(v.channels ?? [], 'channels', INVITE_CHANNELS, pattern(CONVERSATION_ID, 'channels'), { min: role === 'guest' ? 1 : 0 });
    return { role, channels, expiresIn: given(v.expiresIn) ? oneOfInput(v.expiresIn, INVITE_EXPIRY, 'expiresIn') : INVITE_EXPIRY[0] };
  },
  newChannel: (v) => ({ name: name(plain(v, 'input').name, 'name'), visibility: oneOfInput(v.visibility, ['workspace', 'private'], 'visibility') }),
  successor: orNull(pattern(MEMBER_ID, 'successor')),
  newAgent(v) {
    const answers = oneOfInput(plain(v, 'input').answers, AGENT_ANSWERS, 'answers');
    const out = { name: name(v.name, 'name'), answers, members: answers === 'members' ? agentMembers(v.members) : [] };
    return Object.assign(out, { agents: given(v.agents) ? input.bool(v.agents, 'agents') : false });
  },
  agentPatch(v) {
    const out = {};
    if (given(plain(v, 'input').name)) out.name = name(v.name, 'name');
    if (given(v.answers)) out.answers = oneOfInput(v.answers, AGENT_ANSWERS, 'answers');
    if (given(v.members)) out.members = agentMembers(v.members);
    if (given(v.agents)) out.agents = input.bool(v.agents, 'agents');
    return ensure(Object.keys(out).length, out, 'input');
  },
  dmMembers: (v) => uniqueList(v, 'members', DM_OTHERS, members, { min: 1 })
};
const ws = (v) => input.ws(v), c = (v) => input.conversation(v);
// Builders of argument checks, each a new function so the loop below can give it its method's name.
const none = () => () => [], W = () => (w) => [ws(w)], WC = () => (w, conv) => [ws(w), c(conv)], one = (check) => (x) => [check(x)];
const Wx = (check) => (w, x) => [ws(w), check(x)], WCx = (check) => (w, conv, x) => [ws(w), c(conv), check(x)], agent = pattern(MEMBER_ID, 'agent');
const ARGS = {
  chatState: none(), chatRetryInfo: none(), chatSelect: (w) => [orNull(ws)(w)], chatView: W(), chatSync: (w) => [orNull(ws)(w)], chatReload: W(),
  chatOpen: WCx(input.openOptions), chatClose: none(), chatOlder: WCx(input.before), chatThread: WCx(pattern(EVENT_ID, 'root')), chatRoomMembers: WC(),
  chatRead: WCx(input.seq), chatMarkRead: WC(), chatMute: WCx((v) => input.bool(v, 'muted')),
  chatSaveDraft: (w, conv, root, draft) => [ws(w), c(conv), input.root(root), input.draft(draft)], chatDraft: WCx(input.root), chatSend: WCx(input.send),
  chatResend: (local, opts) => [input.local(local), input.resendOptions(opts)], chatDiscard: one(input.local), chatRedact: WCx(input.message),
  chatCreateWorkspace: one(input.newWorkspace), chatPreviewInvite: one(input.link), chatJoin: one(input.join), chatTakePendingJoin: none(),
  chatDropPendingJoin: none(), chatCheckLink: one(input.link), chatLeaveWorkspace: W(), chatDeleteWorkspace: W(), chatSetMyName: Wx(name),
  chatSetRole: (w, member, role) => [ws(w), input.member(member), input.workspaceRole(role)], chatRemoveMember: Wx(input.member), chatInvites: W(),
  chatCreateInvite: Wx(input.newInvite), chatWithdrawInvite: Wx(input.invite), chatCreateChannel: Wx(input.newChannel), chatRenameChannel: WCx(name),
  chatArchiveChannel: WC(), chatJoinChannel: WC(), chatAddToChannel: WCx(input.member),
  chatSetChannelRole: (w, conv, member, role) => [ws(w), c(conv), input.member(member), input.channelRole(role)], chatRemoveFromChannel: WCx(input.member),
  chatLeaveChannel: WCx(input.successor), chatStartDm: Wx(input.dmMembers), chatLeaveDm: WC(), chatBlock: Wx(input.member), chatUnblock: Wx(input.member),
  chatAgents: W(), chatCreateAgent: Wx(input.newAgent), chatUpdateAgent: (w, a, x) => [ws(w), agent(a), input.agentPatch(x)], chatNewAgentKey: Wx(agent),
  chatRemoveAgent: Wx(agent), chatReact: (w, conv, message, emoji, on) => [ws(w), c(conv), input.message(message), input.emoji(emoji), input.bool(on, 'on')],
  chatMarkUnread: WCx(input.message), chatPickFiles: none(), chatStage: (w, conv, root, source) => [ws(w), c(conv), input.root(root), input.stageSource(source)],
  chatUnstage: one(input.stage), chatRetryStage: one(input.stage), chatRedactStaged: one(input.stage), chatStaged: WCx(input.root),
  chatFile: (w, conv, file, action) => [ws(w), c(conv), input.file(file), input.fileAction(action)],
  chatRemovePreview: (w, conv, message, url) => [ws(w), c(conv), input.message(message), input.previewUrl(url)]
};
for (const [method, check] of Object.entries(ARGS)) if (!check.name) Object.defineProperty(check, 'name', { value: method, configurable: true });
function checkArgs(method, args = []) {
  if (!Object.hasOwn(ARGS, method)) throw invalid('method'); // an unknown method is refused too, so none reaches the service without a check
  return ARGS[method](...args);
}
module.exports = { input, ARGS, checkArgs };
