'use strict';
// Normalize server responses in full before applying any part to the local cache.
const { WORKSPACE_ID, CONVERSATION_ID, MEMBER_ID, EVENT_ID, GRANT_ID, INVITE_ID, FILE_ID, SHA256, SECRET, GENERATION, KEY_ID, CURSOR, UUID_V7, EVENT_KIND,
  TEXT_BYTES, INVITE_CHANNELS, DM_OTHERS, FEED_ROWS, REMOVED_IDS, INLINE_EVENTS, EVENTS_PAGE, BADGE_CAP, NAME_UNITS, MEMBERS_MAX, CHANNELS_MAX,
  BLOCKS_MAX, INVITES_MAX, WORKSPACES_MAX, ATTACHMENTS_MAX, PREVIEWS_MAX, REACTIONS_MAX, EMOJI_BYTES, FILE_NAME, FILE_TYPE, IMAGE_SIDE, URL_LENGTH,
  PREVIEW_TITLE, PREVIEW_DESCRIPTION, PREVIEW_SITE, MEMBER_ROLES, MEMBER_STATES, ROOM_ROLES, CLOSED_REASONS, AGENT_KEY, AGENT_CHOSEN_WIRE,
  utf8Length, ChatError, mentionRule, TIME_MAX, isObject } = require('./wire-types');
const OMIT = Symbol('omit'); // what an absent optional field reads as: null, absence and defaults differ on this wire, for older servers too
const refused = (where) => new ChatError('server', { where });
const rule = (accept) => (value, where) => { if (!accept(value)) throw refused(where); return value; };
const object = rule(isObject), bool = rule((v) => typeof v === 'boolean');
const integer = (min = 0, max = Number.MAX_SAFE_INTEGER) => rule((v) => Number.isSafeInteger(v) && v >= min && v <= max);
const string = (max = NAME_UNITS, min = 0) => rule((v) => typeof v === 'string' && v.length >= min && v.length <= max && v.isWellFormed());
const matches = (regex) => rule((v) => typeof v === 'string' && regex.test(v)), oneOf = (choices) => rule((v) => choices.includes(v));
const nullable = (read) => (v, path) => v === null ? null : read(v, path), optional = (read) => (v, path) => v == null ? OMIT : read(v, path);
const absent = (read, fallback = OMIT) => (v, path) => v === undefined ? fallback : read(v, path), maybe = (read) => absent(nullable(read), null);
const orEmpty = (read) => (v, path) => v === undefined ? [] : read(v, path);
const shape = (fields, entries = Object.entries(fields)) => (value, path) => {
  object(value, path);
  const out = {};
  for (const [name, read] of entries) {
    const field = read(value[name], `${path}.${name}`);
    if (field !== OMIT) out[name] = field;
  }
  return out;
};
const array = (read, max, { min = 0, uniqueBy } = {}) => (v, path) => {
  if (!Array.isArray(v) || v.length < min || v.length > max) throw refused(path);
  const rows = v.map((item, i) => read(item, `${path}[${i}]`));
  if (uniqueBy && new Set(rows.map(uniqueBy)).size !== rows.length) throw refused(path);
  return rows;
};
const ids = (read, max, min) => array(read, max, { min, uniqueBy: (id) => id });
const directory = (read, max, key = 'id') => array(read, max, { uniqueBy: (row) => row[key] });
const row = (name, fields, read = shape(fields)) => (v, where = name) => read(v, where), answer = (name, fields, read = shape(fields)) => (v) => read(v, name);
// Checks that v and its named nested fields are objects first, so the refusal names the outermost one.
const objects = (name, nested, read) => (v) => {
  object(v, name);
  for (const key of nested) object(v[key], `${name}.${key}`);
  return read(v);
};
const workspaceId = matches(WORKSPACE_ID), memberId = matches(MEMBER_ID), eventId = matches(EVENT_ID), roomId = matches(CONVERSATION_ID), fileId = matches(FILE_ID);
const count = integer(), positive = integer(1), time = integer(0, TIME_MAX), badge = integer(0, BADGE_CAP), orZero = absent(count, 0);
const roomRole = oneOf(ROOM_ROLES), memberRole = oneOf(MEMBER_ROLES), inviteRole = oneOf(['member', 'guest']);
const title = string(NAME_UNITS, 1), channelVisibility = oneOf(['workspace', 'private']), participants = ids(memberId, DM_OTHERS + 1, 2);
const webUrl = rule((v) => typeof v === 'string' && v.length <= URL_LENGTH && v.isWellFormed() && /^https?:\/\/\S+$/i.test(v));
const emoji = rule((v) => typeof v === 'string' && v.length > 0 && v.isWellFormed() && utf8Length(v) <= EMOJI_BYTES);
const roomCounts = shape({ grant: matches(GRANT_ID), role: roomRole, members: orZero, agents: orZero, head: count, floor: count, lastAt: maybe(time),
  read: count, unread: badge, mentions: badge, removed: orEmpty(ids(eventId, REMOVED_IDS)), removedMore: absent(bool, false), readMark: orZero });
const roomKinds = oneOf(['channel', 'dm']), channelFields = shape({ name: title, visibility: channelVisibility, archived: bool });
const directFields = shape({ name: (v, path) => { if (v != null && v !== '') throw refused(path); return null; }, visibility: oneOf(['dm']), archived: bool });
const directMembers = shape({ participants, startedBy: nullable(memberId), closedReason: nullable(oneOf(CLOSED_REASONS)) });
function checkRoom(v, where = 'room') {
  object(v, where);
  const kind = roomKinds(v.kind, `${where}.kind`), dm = kind === 'dm';
  const room = { conversation: roomId(v.conversation, `${where}.conversation`), kind, ...(dm ? directFields : channelFields)(v, where) };
  Object.assign(room, { participants: null, startedBy: null, closedReason: null }, roomCounts(v, where));
  if (room.read > room.head) throw refused(`${where}.read`);
  if (dm) Object.assign(room, directMembers(v, where));
  if (dm && room.archived !== (room.closedReason !== null)) throw refused(`${where}.closedReason`);
  return room;
}
const fileInfo = { name: string(FILE_NAME * 2, 1), type: string(FILE_TYPE, 1), size: positive }, imageSide = optional(integer(1, IMAGE_SIDE));
const checkFile = row('file', { id: fileId, ...fileInfo, width: imageSide, height: imageSide }), checkFiles = directory(checkFile, ATTACHMENTS_MAX);
const checkLinkPreview = row('preview', { url: webUrl, title: string(PREVIEW_TITLE, 1), description: absent(string(PREVIEW_DESCRIPTION), ''),
  site: absent(string(PREVIEW_SITE), ''), image: maybe(checkFile), video: absent(bool, false) });
const previews = array(checkLinkPreview, PREVIEWS_MAX), reactions = directory(shape({ emoji, actors: ids(memberId, MEMBERS_MAX, 1) }), REACTIONS_MAX, 'emoji');
const target = { target: eventId, targetSeq: positive }, reaction = shape({ ...target, emoji }), membership = shape({ member: memberId });
const eventFields = { 'message.redacted': shape(target), 'message.previewed': shape({ ...target, previews }), 'reaction.added': reaction,
  'reaction.removed': reaction, 'channel.created': shape({ name: title, visibility: channelVisibility }), 'channel.renamed': shape({ name: title }),
  'member.joined': membership, 'member.left': membership, 'dm.started': shape({ members: participants }) };
const eventHead = shape({ seq: positive, id: eventId }), eventActor = shape({ actor: memberId, at: time });
const eventKind = rule((v) => typeof v === 'string' && v.length <= 40 && EVENT_KIND.test(v)), messageRoot = shape({ root: optional(eventId) });
const messageTail = shape({ previews: orEmpty(previews), reactions: orEmpty(reactions), trigger: optional(eventId),
  depth: optional(integer(1, 1000)), origin: optional(memberId) });
function checkEvent(v, where = 'event') {
  object(v, where);
  const kind = eventKind(v.kind, `${where}.kind`), event = { ...eventHead(v, where), kind, ...eventActor(v, where) };
  if (kind !== 'message.posted') return Object.assign(event, eventFields[kind]?.(v, where)); // unknown kinds still advance the feed: envelope only
  Object.assign(event, messageRoot(v, where));
  if (v.redacted === true ? v.text !== undefined || v.mentions !== undefined : ![undefined, false].includes(v.redacted)) throw refused(`${where}.redacted`);
  if (v.redacted === true) return { ...event, redacted: true };
  const attachments = orEmpty(checkFiles)(v.attachments, `${where}.attachments`), { text, mentions = [] } = v;
  if (typeof text !== 'string' || !text.isWellFormed() || (!text && !attachments.length) || utf8Length(text) > TEXT_BYTES) throw refused(`${where}.text`);
  if (mentionRule(text, mentions)) throw refused(`${where}.mentions`);
  return { ...event, text, mentions: mentions.map(({ actor, start, end }) => ({ actor, start, end })), attachments, ...messageTail(v, where) };
}
const eventList = (max) => (v, path) => {
  let last = 0;
  return array((value, at) => {
    const event = checkEvent(value, at);
    if (event.seq <= last) throw refused(`${at}.seq`);
    last = event.seq;
    return event;
  }, max)(v, path);
};
const feedRows = answer('changes', { changes: array(checkRoom, FEED_ROWS), evictions: ids(roomId, FEED_ROWS) });
const feedDirectory = shape({ members: bool, channels: bool, blocks: absent(bool, false) });
const feedTail = answer('changes', { inlineEvents: orEmpty(eventList(INLINE_EVENTS)), directory: feedDirectory, next: matches(CURSOR), more: bool });
function checkChanges(v) {
  const { changes, evictions } = feedRows(v);
  if (changes.length + evictions.length > FEED_ROWS || new Set(changes.map((r) => r.conversation)).size !== changes.length) throw refused('changes.changes');
  object(v.directory, 'changes.directory');
  return { changes, evictions, ...feedTail(v) };
}
const checkEvents = answer('events', { events: eventList(EVENTS_PAGE), head: count, floor: count, more: absent(bool, false) });
const memberHead = shape({ id: memberId, kind: string(20, 1), name: string(), role: memberRole, state: oneOf(MEMBER_STATES), joinedAt: time });
const agentAnswers = matches(/^[a-z][a-z_]{0,19}$/), chosen = ids(memberId, AGENT_CHOSEN_WIRE);
const agentSettings = shape({ sponsor: maybe(memberId), answers: agentAnswers, members: (v, path) => v == null ? [] : chosen(v, path),
  agents: absent(bool, false) });
function checkAgentSettings(v, where) { agentAnswers(object(v, where).answers, `${where}.answers`); return agentSettings(v, where); }
function checkMember(v, where = 'member') {
  const out = memberHead(v, where);
  if (out.kind === 'agent' && v.agent != null) out.agent = checkAgentSettings(v.agent, `${where}.agent`);
  return out;
}
const namedAgent = shape({ id: memberId, name: title }), agentTimes = shape({ lastSeen: maybe(time), createdAt: time });
function checkAgentRow(v, where) { const settings = checkAgentSettings(v, where); return { ...namedAgent(v, where), ...settings, ...agentTimes(v, where) }; }
const checkAgents = answer('agents', { agents: directory(checkAgentRow, MEMBERS_MAX) }), agentAnswer = answer('agent', { agent: checkAgentRow });
function checkAgentAnswer(v, { key = false } = {}) {
  const out = agentAnswer(v);
  if (key && (typeof v.key !== 'string' || !AGENT_KEY.test(v.key) || v.key.slice(4, 26) !== out.agent.id.slice(2))) throw refused('agent.key');
  return key ? { ...out, key: v.key } : out;
}
const namedWorkspace = { id: workspaceId, name: title };
const workspaceRow = shape({ ...namedWorkspace, createdAt: time, generation: matches(GENERATION), keyId: matches(KEY_ID), time,
  limits: shape({ members: count, conversations: count, textBytes: count, fileBytes: absent(count), filesBytes: absent(count) }),
  retention: shape({ contentDays: count, feedDays: count }) });
const checkWorkspaceRow = (v, path) => objects(path, ['limits', 'retention'], (w) => workspaceRow(w, path))(v);
const checkWorkspace = answer('workspace', { workspace: checkWorkspaceRow, me: checkMember });
const checkWorkspaces = answer('workspaces', { workspaces: directory(shape({ ...namedWorkspace, role: memberRole }), WORKSPACES_MAX) });
const checkMembers = answer('members', { members: directory(checkMember, MEMBERS_MAX), more: absent(bool, false) });
const channel = shape({ id: roomId, name: title, visibility: channelVisibility, archived: bool, joined: bool, role: nullable(roomRole), members: count });
const checkChannels = answer('channels', { channels: directory(channel, CHANNELS_MAX) }), checkChannel = answer('channel', { channel });
const checkRoomMember = row('roomMember', { member: memberId, role: roomRole }), checkBlock = row('block', { member: memberId, at: time });
const checkRoomMembers = answer('roomMembers', { members: array(checkRoomMember, MEMBERS_MAX) });
const checkBlocks = answer('blocks', { blocks: directory(checkBlock, BLOCKS_MAX, 'member') });
const dmKind = rule((room) => room.kind === 'dm'), checkDm = answer('dm', { dm: (v, where) => dmKind(checkRoom(v, where), `${where}.kind`) });
const invite = shape({ id: matches(INVITE_ID), role: inviteRole, channels: ids(roomId, INVITE_CHANNELS), channelCount: count, issuer: memberId,
  createdAt: time, expiresAt: time });
const checkInvite = answer('invite', { invite, secret: matches(SECRET) }), checkInvites = answer('invites', { invites: array(invite, INVITES_MAX) });
const checkPreview = objects('preview', ['workspace', 'issuer'], answer('preview', { workspace: shape(namedWorkspace), role: inviteRole, channels: count,
  issuer: shape({ name: string() }), expiresAt: count }));
const posted = { messageId: eventId, seq: positive }, checkPost = answer('post', { operationId: matches(UUID_V7), ...posted });
const checkOperation = answer('operation', { ...posted, visible: absent(bool, true) });
const checkRead = answer('read', { read: count }), checkUnread = answer('unread', { read: count, readMark: count });
function checkRedact(v) {
  if (object(v, 'redact').redacted !== true) throw refused('redact.redacted');
  return { messageId: eventId(v.messageId, 'redact.messageId'), redacted: true };
}
const checkMe = answer('me', { me: checkMember }), checkMemberAnswer = answer('member', { member: checkMember });
const checkTicket = answer('ticket', { ticket: string(1024, 1), expiresAt: count, protocol: string(64, 1) });
const checkReact = answer('react', { messageId: eventId, emoji, on: bool, changed: absent(bool, true) });
const checkReserve = objects('reserve', ['upload', 'put'],
  answer('reserve', { upload: shape({ id: fileId, expiresAt: time }), put: shape({ url: webUrl, expiresAt: time }) }));
function checkUploaded(v) {
  const upload = object(object(v, 'uploaded').upload, 'uploaded.upload');
  if (upload.ready !== true) throw refused('uploaded.upload.ready');
  return { upload: { id: fileId(upload.id, 'uploaded.upload.id'), ready: true } };
}
const checkDownload = answer('download', { url: webUrl, expiresAt: time, ...fileInfo, sha256: matches(SHA256) });
const checkPreviewsAnswer = answer('previews', { previews });
module.exports = { checkChanges, checkEvents, checkEvent, checkRoom, checkWorkspace, checkWorkspaces, checkMembers, checkChannels, checkChannel,
  checkRoomMembers, checkRoomMember, checkBlocks, checkBlock, checkDm, checkInvite, checkInvites, checkPreview, checkPost, checkOperation, checkRead,
  checkRedact, checkMe, checkMemberAnswer, checkAgents, checkAgentAnswer, checkTicket, checkFile, checkLinkPreview, checkReact, checkUnread, checkReserve,
  checkUploaded, checkDownload, checkPreviewsAnswer };
// Keep public validator names in stack traces when their implementation comes from a schema.
for (const [name, validate] of Object.entries(module.exports)) if (!validate.name) Object.defineProperty(validate, 'name', { value: name, configurable: true });
