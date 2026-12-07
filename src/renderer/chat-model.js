// Team chat as rows and labels. Pure: no DOM and no window.mail, so the node tests can load it (test/chat-model.test.js).
// The text functions it takes (t, a collator, a list format) come from the caller, so the language is the caller's.
import { mentionsMember, validMentions } from './chat-text.js';

export const GROUP_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const isMessage = (e) => Boolean(e) && e.kind === 'message.posted';
const asMap = (members) => (members instanceof Map ? members : new Map((members || []).filter(Boolean).map((m) => [m.id, m])));
const asSet = (v) => (v instanceof Set ? v : new Set(v || []));
const conjunction = () => new Intl.ListFormat(undefined, { type: 'conjunction' });
// One row per seq: a page loaded twice must not show a message twice.
const bySeq = (events) => (events || []).filter((e) => e && Number.isSafeInteger(e.seq)).slice().sort((a, b) => a.seq - b.seq).filter((e, i, list) => i === 0 || list[i - 1].seq !== e.seq);
const pad2 = (n) => String(n).padStart(2, '0');
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const startOfDay = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const daysAgo = (ms, now) => Math.round((startOfDay(now) - startOfDay(ms)) / DAY_MS);
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function sysKind(e) {
  const member = e.data && e.data.member;
  const other = member && member !== e.actor;
  switch (e.kind) {
    case 'channel.created': return 'created';
    case 'channel.renamed': return 'renamed';
    case 'channel.archived': return 'archived';
    case 'member.joined': return other ? 'added' : 'joined';
    case 'member.left': return other ? 'removedBy' : 'left';
    case 'dm.started': return 'dmStarted';
    default: return null;
  }
}
const memberSig = (m) => (m ? `${m.name ?? ''}\u0001${m.state ?? ''}\u0001${m.role ?? ''}\u0001${m.kind === 'agent' ? 'agent' : ''}` : '');
const listOf = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const actorIds = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
function richSig(attachments, previews, reactions, members) {
  if (!attachments.length && !previews.length && !reactions.length) return '';
  const files = attachments.map((f) => [f.id, f.name, f.type, f.size, f.width ?? '', f.height ?? ''].join(':')).join(' ');
  const cards = previews.map((p) => [p.url, p.title, p.description, p.site, p.image ? p.image.id : '', p.video ? 1 : 0].join(':')).join(' ');
  const reacts = reactions.map((r) => `${r.emoji}=${actorIds(r.actors).map((a) => `${a}/${members.get(a)?.name ?? ''}`).join(',')}`).join(' ');
  return [files, cards, reacts].join('\u0002');
}
export function replyCounts(events, { me = null } = {}) {
  const out = new Map();
  for (const e of bySeq(events)) {
    if (!isMessage(e) || !e.root) continue;
    let s = out.get(e.root);
    if (!s) out.set(e.root, (s = { count: 0, lastAt: null, newest: 0, newestOther: 0, others: [], actors: [] }));
    s.count++;
    s.newest = e.seq;
    if (e.actor !== me) { s.newestOther = e.seq; if (!e.redacted) s.others.push(e.seq); }
    s.lastAt = e.at;
    if (!e.redacted) s.actors = [e.actor, ...s.actors.filter((a) => a !== e.actor)].slice(0, 3);
  }
  return out;
}
// Replies new on this visit (issue #376): by someone else, not removed, after readAtOpen, and not among those its thread
// showed in view (seen: Map rootId -> Set of seqs). Nothing of this is stored or synced.
const newIn = (s, root, readAtOpen, seen) => {
  if (readAtOpen == null || !s) return [];
  const shown = seen && seen.get(root);
  return s.others.filter((seq) => seq > readAtOpen && !(shown && shown.has(seq)));
};
export function repliesInView(items, root, view, { settled = true } = {}) {
  if (!settled || !view) return [];
  const height = view.bottom - view.top;
  const out = [];
  for (const i of items || []) {
    if (!i || i.root !== root || !Number.isSafeInteger(i.seq)) continue;
    const size = i.bottom - i.top;
    const part = Math.min(i.bottom, view.bottom) - Math.max(i.top, view.top);
    if (size > 0 && part >= Math.min(size, height) / 2) out.push(i.seq);
  }
  return out;
}
export function newReplies(events, { me = null, readAtOpen = null, seen = null } = {}) {
  if (readAtOpen == null) return [];
  const out = [];
  for (const [root, s] of replyCounts(events, { me })) {
    const fresh = newIn(s, root, readAtOpen, seen);
    if (fresh.length) out.push({ root, count: fresh.length, oldest: fresh[0] });
  }
  return out.sort((a, b) => a.oldest - b.oldest);
}
// The rows of a conversation's log, or of a thread with opts.root: intro, floor, day, new, sys, msg and thread (a
// thread whose first message has no row: gone when retention took it, else unsent replies to one further up). A reply
// shows only in its thread (issue #376); its root carries the summary (replies), unsent ones included. Every row has a
// stable key and a sig of what its DOM depends on, so the view rebuilds only rows whose sig changed.
export function timeline(events, opts = {}) {
  const { me = null, readAtOpen = null, pending = [], root = null, floor = 1, hasOlder = false, blocked = new Set(), intro = null, groupMs = GROUP_MS, now = Date.now(), sentLocal = null, seen = null } = opts;
  const members = asMap(opts.members);
  const list = bySeq(events);
  const messages = new Map(list.filter(isMessage).map((e) => [e.id, e]));
  const counts = replyCounts(list, { me });
  const shown = root ? list.filter((e) => isMessage(e) && (e.id === root || e.root === root)) : list.filter((e) => !(isMessage(e) && e.root));
  const committed = new Set(sentLocal ? [...sentLocal].filter(([id]) => messages.has(id)).map(([, local]) => local) : []);
  const waiting = (pending || []).filter((p) => p && p.local && !committed.has(p.local) && (root ? p.root === root : !p.root)).slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const unsent = new Map();
  if (!root) {
    for (const p of pending || []) {
      if (!p || !p.local || !p.root || committed.has(p.local)) continue;
      const u = unsent.get(p.root) || { count: 0, failed: false };
      u.count++;
      if (p.state === 'held' || p.state === 'failed') u.failed = true;
      unsent.set(p.root, u);
    }
  }
  const summaryOf = (rootId) => {
    const s = counts.get(rootId);
    const u = unsent.get(rootId);
    if (!s && !u) return null;
    const base = s || { count: 0, lastAt: null, newest: 0, newestOther: 0, others: [], actors: [] };
    return { ...base, hasNew: newIn(s, rootId, readAtOpen, seen).length > 0, unsent: u ? u.count : 0, failed: Boolean(u && u.failed) };
  };
  const repliesSig = (r, members) => (r ? [r.count, r.hasNew ? 1 : 0, r.lastAt ?? '', r.unsent, r.failed ? 1 : 0, r.actors.map((a) => `${a}=${members.get(a)?.name ?? ''}`).join(' ')].join(',') : '');
  const orphans = [];
  if (!root) {
    for (const id of new Set([...counts.keys(), ...unsent.keys()])) {
      if (messages.has(id)) continue;
      const gone = !hasOlder && floor > 1;
      if (!gone && !unsent.has(id)) continue;
      const replies = summaryOf(id);
      const first = counts.get(id) ? Math.min(...list.filter((e) => isMessage(e) && e.root === id).map((e) => e.seq)) : Infinity;
      orphans.push({ type: 'thread', key: `thread:${id}`, root: id, gone, replies, first, sig: ['thread', gone ? 1 : 0, repliesSig(replies, members)].join('\u0001') });
    }
    orphans.sort((a, b) => a.first - b.first || (a.root < b.root ? -1 : 1));
    for (const o of orphans) delete o.first;
  }
  const rows = [];
  if (!root && !hasOlder) {
    if (!(floor > 1)) {
      const people = intro ? [intro.actor, ...(Array.isArray(intro.people) ? intro.people : [])].filter(Boolean) : [];
      rows.push({ type: 'intro', key: 'intro', intro, sig: ['intro', JSON.stringify(intro ?? null), ...people.map((id) => memberSig(members.get(id)))].join('\u0001') });
    } else rows.push({ type: 'floor', key: 'floor', floor, sig: 'floor' });
  }
  for (const o of orphans) if (o.gone) rows.push(o);
  let lastDay = null;
  let lastAt = -Infinity;
  const days = new Set();
  let prev = null; // the last message row, while a group can continue
  let newPlaced = false;
  const mentionNames = (text, mentions) => validMentions(text, mentions).map((m) => members.get(m.actor)?.name ?? '').join('\u0002');
  const dayBefore = (at) => {
    const day = dayKey(at);
    if (day === lastDay || days.has(day)) return;
    const ago = daysAgo(at, now);
    rows.push({ type: 'day', key: `day:${day}`, at: startOfDay(at), sig: `day\u0001${ago >= 0 && ago < 7 ? ago : 'date'}` });
    days.add(day);
    lastDay = day;
    prev = null;
  };
  const add = (item, isPending) => {
    const at = isPending ? item.createdAt || 0 : item.at;
    const sys = !isPending && !isMessage(item) ? sysKind(item) : null;
    if (!isPending && !isMessage(item) && !sys) return;
    dayBefore(isPending ? Math.max(at, lastAt) : at);
    if (Number.isFinite(at)) lastAt = Math.max(lastAt, at);
    if (sys) {
      const data = item.data || {};
      const subject = data.member || null;
      rows.push({ type: 'sys', key: item.id, sig: ['sys', sys, memberSig(members.get(item.actor)), memberSig(subject && members.get(subject)), data.name ?? ''].join('\u0001'), seq: item.seq, id: item.id, actor: item.actor, at, sys, member: subject, name: data.name ?? null, visibility: data.visibility ?? null });
      prev = null;
      return;
    }
    const actor = isPending ? me : item.actor;
    if (!root && !isPending && !newPlaced && readAtOpen != null && actor !== me && item.seq > readAtOpen) {
      rows.push({ type: 'new', key: 'new', sig: 'new' });
      newPlaced = true;
      prev = null;
    }
    const threadOf = item.root || null;
    const removed = !isPending && Boolean(item.redacted || item.text == null);
    const head = !(prev && prev.actor === actor && at >= prev.at && at - prev.at < groupMs && !prev.removed && !removed && prev.root === threadOf);
    const isBlocked = blocked.has(actor);
    const text = removed ? null : item.text;
    const mentions = removed ? [] : item.mentions || [];
    const attachments = removed ? [] : listOf(item.attachments);
    const previews = removed || isPending ? [] : listOf(item.previews);
    const reactions = removed || isPending ? [] : listOf(item.reactions);
    const mentionsMe = !removed && actor !== me && mentionsMember(text, mentions, me, { blocked: isBlocked });
    const author = members.get(actor) || null;
    const row = {
      type: 'msg', key: isPending ? `local:${item.local}` : sentLocal?.has(item.id) ? `local:${sentLocal.get(item.id)}` : item.id, seq: isPending ? null : item.seq, id: isPending ? null : item.id,
      local: isPending ? item.local : (sentLocal?.get(item.id) ?? null), actor, author, at, root: threadOf, head, text, mentions, attachments, previews, reactions, removed, mentionsMe, blocked: isBlocked,
      pending: isPending ? item.state : null, reason: isPending ? (item.reason ?? null) : null, nextAt: isPending ? (item.nextAt ?? null) : null, replies: null
    };
    if (!threadOf && !isPending) row.replies = summaryOf(item.id);
    row.sig = [row.type, row.seq ?? '', head ? 1 : 0, removed ? 1 : 0, mentionsMe ? 1 : 0, isBlocked ? 1 : 0, row.pending ?? '', row.reason ?? '', row.nextAt ?? '', memberSig(author), removed ? '' : mentionNames(text, mentions), repliesSig(row.replies, members), richSig(attachments, previews, reactions, members)].join('\u0001');
    rows.push(row);
    prev = row;
  };
  for (const e of shown) add(e, false);
  for (const o of orphans) { if (o.gone) continue; rows.push(o); prev = null; }
  for (const p of waiting) add(p, true);
  return rows;
}
export function sortRooms(rooms, collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }), { open = null } = {}) {
  const list = (rooms || []).filter(Boolean);
  const name = (r) => String(r.name ?? '');
  const last = (r) => (Number.isFinite(r.lastAt) ? r.lastAt : 0);
  const channels = list.filter((r) => r.kind === 'channel' && (!r.archived || r.id === open)).sort((a, b) => collator.compare(name(a), name(b)) || byId(a, b));
  const dms = list.filter((r) => r.kind === 'dm').sort((a, b) => (a.closedReason ? 1 : 0) - (b.closedReason ? 1 : 0) || last(b) - last(a) || byId(a, b));
  return { channels, dms };
}
export function displayName(member, t) {
  if (!member) return t('chat.log.formerMember');
  if (member.state === 'deleted') return t('chat.log.deletedMember');
  return String(member.name || '').trim() || t('chat.log.formerMember');
}
export function memberTag(member, t) {
  if (!member || member.state === 'deleted') return null;
  if (member.state === 'left' || member.state === 'removed') return t('chat.log.formerMember');
  if (isAgent(member)) return t('chat.roles.agent');
  if (member.role === 'guest') return t('chat.roles.guest');
  return null;
}
export const isAgent = (member) => Boolean(member) && member.kind === 'agent';
export const isPerson = (member) => Boolean(member) && member.kind !== 'agent';
export const AGENT_ANSWERS = ['everyone', 'sponsor', 'members'];
export const AGENT_CHOSEN_MAX = 50;
export function agentAnswers(agent, viewer) {
  const s = agent && agent.agent;
  if (!s) return true;
  if (viewer && s.sponsor === viewer) return true;
  if (s.answers === 'everyone') return true;
  if (s.answers === 'members') return Array.isArray(s.members) && s.members.includes(viewer);
  return false;
}
// "Answers everyone", "Answers only Olga, Bart and 3 others", sponsor first. Someone the directory doesn't hold isn't
// named; with nobody left the line says "the person who made it", never "Former member".
export function agentAnswersText(agent, { members, t, listFormat = conjunction() } = {}) {
  const s = agent && (agent.agent || agent);
  if (!s || !s.answers) return null;
  if (s.answers === 'everyone') return t('chat.agents.answersEveryone');
  const map = asMap(members);
  const chosen = s.answers === 'members' && Array.isArray(s.members) ? s.members : [];
  const names = [s.sponsor, ...chosen].filter((id, i, all) => id && all.indexOf(id) === i && map.has(id)).map((id) => displayName(map.get(id), t));
  if (!names.length) return t('chat.agents.answersSponsorGone');
  if (names.length <= 3) return t('chat.agents.answersOnly', { names: listFormat.format(names) });
  return t('chat.agents.answersMore', { names: names.slice(0, 2).join(', '), count: names.length - 2 });
}
export function agentNote(agent, opts = {}) {
  const s = agent && (agent.agent || (agent.answers ? agent : null));
  if (!s) return null;
  const { t } = opts;
  const sponsor = s.sponsor ? asMap(opts.members).get(s.sponsor) : null;
  return [sponsor ? t('chat.agents.madeBy', { name: displayName(sponsor, t) }) : '', agentAnswersText(s, opts) || '', s.agents ? t('chat.agents.answersAgents') : ''].filter(Boolean).join(' · ') || null;
}
export const agentFormAnswers = (agent = null) => (agent && AGENT_ANSWERS.includes(agent.answers) ? agent.answers : 'sponsor');
export function agentFormReady({ answers, chosen = 0 } = {}) {
  if (!AGENT_ANSWERS.includes(answers)) return false;
  return answers !== 'members' || (chosen > 0 && chosen <= AGENT_CHOSEN_MAX);
}
export const agentMentionNote = (agent, viewer, opts = {}) => (!isAgent(agent) || agentAnswers(agent, viewer) ? null : agentAnswersText(agent, opts));
// Managers add any active agent; its sponsor adds it to a workspace channel. A private channel takes an agent only while
// its sponsor is in it (inside: the channel's member IDs; the server's 409 sponsor_not_in_channel). Never archived or a DM.
export function canAddAgent(agent, room, viewer, inside = null) {
  if (!isAgent(agent) || agent.state !== 'active' || !room || room.kind !== 'channel' || room.archived) return false;
  const sponsor = agent.agent?.sponsor ?? null;
  if (room.visibility !== 'workspace' && (!sponsor || !asSet(inside).has(sponsor))) return false;
  if (room.role === 'manager') return true;
  return Boolean(viewer) && sponsor === viewer && room.visibility === 'workspace';
}
export function canRemoveAgent(agent, room, viewer) {
  if (!isAgent(agent) || !room || room.kind !== 'channel') return false;
  return room.role === 'manager' || (Boolean(viewer) && agent.agent?.sponsor === viewer);
}
export const canManageAgent = (agent, viewer, myRole) => Boolean(agent) && (['owner', 'admin'].includes(myRole) || (Boolean(viewer) && sponsorOf(agent) === viewer));
export const canRenewAgentKey = (agent, viewer) => Boolean(agent) && Boolean(viewer) && sponsorOf(agent) === viewer;
const sponsorOf = (agent) => (agent.agent ? agent.agent.sponsor : agent.sponsor) ?? null;
export function dmTitle(room, members, me, listFormat = conjunction(), t) {
  const map = asMap(members);
  const others = [...new Set((room && room.participants) || [])].filter((id) => id !== me);
  if (!others.length) return displayName(map.get(me), t);
  const names = others.map((id) => displayName(map.get(id), t));
  if (names.length === 1) return names[0];
  if (names.length <= 3) return listFormat.format(names);
  return `${names.slice(0, 2).join(', ')}${t('reader.recipients.others', { count: names.length - 2 })}`;
}
export const attention = (room) => (!room || room.muted ? 0 : Math.max(0, (room.kind === 'dm' ? room.unread : room.mentions) || 0));
// { attention, pill, count, bold, dim }: pill a DM's unread or a channel's mentions, count a channel's unread without
// mentions. Muted rows are never bold and show no number; muted and closed rows are dimmed.
export function roomBadge(room) {
  const muted = Boolean(room && room.muted);
  const closed = Boolean(room && room.kind === 'dm' && room.closedReason);
  const unread = Math.max(0, (room && room.unread) || 0);
  const mentions = Math.max(0, (room && room.mentions) || 0);
  const badge = { attention: attention(room), pill: null, count: null, bold: false, dim: muted || closed };
  if (!room || muted) return badge;
  if (room.kind === 'dm') {
    if (unread) badge.pill = unread;
  } else if (mentions) badge.pill = mentions; else if (unread) badge.count = unread;
  badge.bold = unread > 0;
  return badge;
}
export function totals(rooms) {
  let sum = 0;
  let unread = false;
  for (const r of rooms || []) { sum += attention(r); if (r && !r.muted && r.unread > 0) unread = true; }
  return { attention: Math.min(100, sum), unread };
}
export function modeBadge({ attention: n = 0, unread = false } = {}) {
  if (n > 0) return { count: n, text: n > 99 ? '99+' : String(n) };
  return unread ? { dot: true } : null;
}
// Your own anywhere, any in a channel you manage, or one written by an agent you made (also once it was removed). Never a pending send or one already removed. event: an event or a timeline row.
export function canRemove(event, me, room, members = null) {
  if (!event) return false;
  const message = event.kind ? event.kind === 'message.posted' : event.type === 'msg';
  if (!message || event.redacted || event.removed || event.pending || event.seq == null) return false;
  if (me && event.actor === me) return true;
  if (room && room.kind === 'channel' && room.role === 'manager') return true;
  return sponsorsAuthor(event, me, members);
}
export function sponsorsAuthor(event, me, members) {
  if (!event || !me || !members) return false;
  const author = asMap(members).get(event.actor);
  return isAgent(author) && author.agent?.sponsor === me;
}
export const SUCCESSOR_SEARCH_FROM = 6;
export function onlyOwner(myRole, me, members, membersMore = false) {
  const map = asMap(members);
  if (myRole !== 'owner' || membersMore || !map.size) return false;
  return ![...map.values()].some((m) => m.id !== me && m.state === 'active' && m.role === 'owner');
}
export const sharedManaged = (rooms) => [...(rooms || [])].filter((r) => r.kind === 'channel' && !r.archived && r.role === 'manager' && r.members > 1);
export function soleManager(roomMembers, me) {
  const list = roomMembers || [];
  return list.some((m) => m.member !== me) && !list.some((m) => m.member !== me && m.role === 'manager');
}
export function mayTakeAgents(room, members, me) {
  if (!room || room.kind !== 'channel' || !(room.visibility === 'private' || room.members <= 1)) return false;
  if (room.agents !== undefined && !(room.agents > 0)) return false;
  return [...asMap(members).values()].some((m) => isAgent(m) && m.state === 'active' && Boolean(me) && m.agent?.sponsor === me);
}
export function agentsLeavingWith(room, roomMembers, members, me, collator, t, { others = false } = {}) {
  if (!mayTakeAgents(room, members, me)) return [];
  const open = room.visibility !== 'private';
  if (open && others) return [];
  if (!roomMembers) return null;
  const map = asMap(members);
  if (open && roomMembers.some((m) => m.member !== me && !isAgent(map.get(m.member)))) return [];
  return [...new Set(roomMembers.map((m) => m.member))].map((id) => map.get(id)).filter((m) => isAgent(m) && m.state === 'active' && m.agent?.sponsor === me).sort((a, b) => collator.compare(displayName(a, t), displayName(b, t)));
}
export function leavingAgentsText(agents, { t, listFormat = conjunction() } = {}) {
  if (agents === null) return t('chat.channel.leaveAgentsUnknown');
  if (!agents || !agents.length) return null;
  if (agents.length > 3) return t('chat.channel.leaveAgentsMany', { count: agents.length });
  if (agents.length === 1) return t('chat.channel.leaveAgent', { name: displayName(agents[0], t) });
  return t('chat.channel.leaveAgents', { names: listFormat.format(agents.map((m) => displayName(m, t))) });
}
export function successors(ids, members, me, collator, t) { // Active full members other than you, by name. Never an agent.
  const map = asMap(members);
  return [...new Set(ids || [])].filter((id) => id !== me && map.get(id)?.state === 'active' && map.get(id)?.role !== 'guest' && !isAgent(map.get(id))).sort((a, b) => collator.compare(displayName(map.get(a), t), displayName(map.get(b), t)));
}
export function handOverReady(channels, picks) {
  const pick = (id) => (picks instanceof Map ? picks.get(id) : picks?.[id]);
  return channels.length > 0 && channels.every((c) => Array.isArray(c.people) && c.people.includes(pick(c.id)));
}
// ---------- closed conversations and the people pickers (contract 3.12) ----------
// { key (after chat.input.), blocked, startNew } or null. startNew only when every other one is an active full member
// nobody here blocked, as the server refuses anything else. A block from the other side keeps the neutral line.
export function closedBar(room, { me = null, members, blocks, full = true, collator = new Intl.Collator(undefined, { sensitivity: 'base' }), t } = {}) {
  if (!room || room.kind !== 'dm' || !room.closedReason) return null;
  const map = asMap(members);
  const mine = asSet(blocks);
  const others = [...new Set(room.participants || [])].filter((id) => id !== me);
  const blocked = others.filter((id) => mine.has(id)).sort((a, b) => collator.compare(displayName(map.get(a), t), displayName(map.get(b), t)))[0] || null;
  const key = blocked ? 'closedYouBlocked' : room.closedReason === 'left' ? 'closedLeft' : room.closedReason === 'ineligible' ? 'closedIneligible' : 'closedBlocked';
  const startNew = Boolean(full) && others.length > 0 && others.every((id) => {
    const m = map.get(id);
    return m && m.state === 'active' && m.role !== 'guest' && !mine.has(id);
  });
  return { key, blocked, startNew };
}
export function dmPicker(people, { me = null, blocks, picked = [], query = '', matches = () => true, membersMore = false } = {}) {
  const mine = asSet(blocks);
  const others = (people || []).filter((m) => m && m.id !== me && m.state === 'active' && !isAgent(m));
  const searching = Boolean(String(query || '').trim());
  const fits = (m) => !searching || matches(m);
  const full = others.filter((m) => m.role !== 'guest');
  const pick = full.filter((m) => !mine.has(m.id) && !picked.includes(m.id) && fits(m));
  const blocked = full.filter((m) => mine.has(m.id) && fits(m));
  const guests = searching || !full.length ? others.filter((m) => m.role === 'guest' && fits(m)) : [];
  let empty = null;
  if (!pick.length && !blocked.length && !guests.length) { if (searching) empty = 'none'; else if (!others.length) empty = membersMore ? 'none' : 'nobody'; }
  return { pick, blocked, guests, empty };
}
// agentsOnly: the person may add only their own agents, so the list never speaks for the people.
export function addPeopleEmpty({ rows = 0, candidates = 0, others = 0, query = '', agentsOnly = false } = {}) {
  if (rows > 0) return null;
  if (String(query || '').trim() && candidates > 0) return 'none';
  if (agentsOnly) return 'agents';
  return others > 0 ? 'everyone' : 'nobody';
}
export function inviteChannelList(names, t) {
  const tags = (names || []).map((n) => `#${n}`);
  if (tags.length <= 1) return tags[0] || '';
  if (tags.length <= 3) return t('chat.invite.listAnd', { list: tags.slice(0, -1).join(', '), last: tags[tags.length - 1] });
  return t('chat.invite.listMore', { list: tags.slice(0, 3).join(', '), count: tags.length - 3 });
}
export function inviteGrant(role, names, date, t) {
  const channels = inviteChannelList(names, t);
  if (role === 'guest') return t('chat.invite.readyGuest', { channels, date });
  return channels ? t('chat.invite.readyMemberIn', { channels, date }) : t('chat.invite.readyMember', { date });
}
export function inviteRowChannels(names, total, t) {
  const tags = (names || []).filter(Boolean).map((n) => `#${n}`);
  const count = Math.max(Number(total) || 0, tags.length);
  if (!tags.length) return t('chat.invite.channelCount', { count });
  const rest = count - Math.min(tags.length, 2);
  const shown = tags.slice(0, 2).join(', ');
  return rest > 0 ? t('chat.invite.namesMore', { names: shown, count: rest }) : shown;
}
export const REACTION_LIMIT = 20; // ---------- reactions, files and link cards (contract 3.1, 3.5, 3.6) ---------- A message holds at most this many distinct emoji (contract 2.4).
export function applyReaction(reactions, emoji, actor, on) {
  const list = listOf(reactions).map((r) => ({ emoji: r.emoji, actors: actorIds(r.actors) }));
  const group = list.find((r) => r.emoji === emoji);
  if (on) {
    if (!group) list.push({ emoji, actors: [actor] }); else if (!group.actors.includes(actor)) group.actors.push(actor);
    return list;
  }
  if (!group || !group.actors.includes(actor)) return list;
  group.actors = group.actors.filter((a) => a !== actor);
  return list.filter((r) => r.actors.length);
}
export const reacted = (reactions, emoji, me) => listOf(reactions).some((r) => r.emoji === emoji && actorIds(r.actors).includes(me));
export function reactionNames(group, { me = null, members, t, max = 8 } = {}) {
  const map = asMap(members);
  const actors = actorIds(group && group.actors);
  return { names: actors.slice(0, max).map((a) => (a === me ? t('chat.react.you') : displayName(map.get(a), t))), more: Math.max(0, actors.length - max) };
}
export const VIEWABLE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']); // The image types Chromium shows (contract 3.6).
export const isImage = (f) => Boolean(f) && VIEWABLE.has(String(f.type || '').toLowerCase()) && f.width > 0 && f.height > 0;
export function fileLayout(attachments) {
  const list = listOf(attachments);
  const all = list.filter(isImage);
  return { images: all.slice(0, 4), allImages: all, more: Math.max(0, all.length - 4), files: list.filter((f) => !isImage(f)) };
}
export function fitBox(width, height, max = 360, maxH = 280) { // Its aspect ratio within max by maxH, never larger than the image itself.
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!(w > 0 && h > 0)) return { width: max, height: Math.round((max * 3) / 4) };
  const scale = Math.min(1, max / w, maxH / h);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}
export function fileKind(file) {
  const type = String((file && file.type) || '').toLowerCase();
  const ext = (/\.([a-z0-9]{1,8})$/i.exec(String((file && file.name) || '')) || [])[1]?.toLowerCase() || '';
  if (type.startsWith('image/')) return 'image';
  if (type === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (/zip|x-7z|x-rar|x-tar|gzip/.test(type) || ['zip', '7z', 'rar', 'tar', 'gz', 'tgz'].includes(ext)) return 'archive';
  if (/spreadsheet|excel|csv/.test(type) || ['xls', 'xlsx', 'ods', 'csv', 'numbers'].includes(ext)) return 'sheet';
  if (/presentation|powerpoint/.test(type) || ['ppt', 'pptx', 'odp', 'key'].includes(ext)) return 'slides';
  if (/wordprocessing|msword|opendocument\.text|rtf/.test(type) || ['doc', 'docx', 'odt', 'rtf', 'pages'].includes(ext)) return 'doc';
  if (type.startsWith('text/') || ['txt', 'md', 'json', 'log'].includes(ext)) return 'text';
  return 'file';
}
export const cardImage = (preview) => (!preview || !preview.image ? 'none' : Number(preview.image.width) >= 400 ? 'below' : 'side');
export function stagedState(staged, hasText) { // The composer's staged files (contract 3.5): Send needs some text or a ready file, and nothing busy or failed.
  const list = listOf(staged);
  const ready = list.filter((s) => s.state === 'ready' && s.file);
  const busy = list.filter((s) => s.state === 'measuring' || s.state === 'uploading');
  const failed = list.filter((s) => s.state === 'failed');
  return { ready, busy, failed, ids: ready.map((s) => s.file), canSend: (Boolean(hasText) || ready.length > 0) && !busy.length && !failed.length };
}
export function draftFiles(files, now = Date.now()) { // Files whose expiresAt is past go (contract 3.5).
  const list = listOf(files).filter((f) => typeof f.id === 'string');
  const kept = list.filter((f) => !(Number.isFinite(f.expiresAt) && f.expiresAt <= now));
  return { kept, expired: list.length - kept.length };
}
// Someone else's message by an active full member you haven't blocked. Never an agent: agents aren't in DMs, and their sponsor or an admin removes them instead of blocking.
const otherPerson = (row, me, members, blocks) => {
  if (!row || !row.actor || row.actor === me) return false;
  const m = asMap(members).get(row.actor);
  return Boolean(m) && m.state === 'active' && m.role !== 'guest' && !isAgent(m) && !asSet(blocks).has(row.actor);
};
// Message {author} (contract 5.2) also needs you to be a full member.
export const canMessageAuthor = (row, { me = null, myRole = 'member', members, blocks } = {}) => Boolean(row) && !row.pending && myRole !== 'guest' && otherPerson(row, me, members, blocks);
export const canBlockAuthor = (row, { me = null, members, blocks } = {}) => otherPerson(row, me, members, blocks);
