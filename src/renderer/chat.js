import { t, getLocale, shortcutLabel } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, $, hue, initials, toast, showMenu, sideMenuPlace, fileSize } from './ui.js';
import { sortRooms, dmTitle, displayName, roomBadge, modeBadge as badgeFor } from './chat-model.js';
import { mountView } from './chat-view.js';
import * as D from './chat-dialogs.js';
import { forgetSeen } from './chat-agent-seen.js';

const SAVED = 'rukoo.chat.open';
const WEB = window.mail?.platform === 'web';
const WS_ID = /^w_[A-Za-z0-9_-]{22}$/, ROOM_ID = /^c_[A-Za-z0-9_-]{22}$/;
const RECONNECT_BANNER_MS = 10000, DIRECTORY_WAIT = 300;
export const CH = {
  state: null, known: false, ws: null, view: null, rooms: new Map(), members: new Map(), blocks: new Set(), openId: null, generation: 0, open: false,
  gone: null, goneRoom: null, preview: null, wasOnline: false, connectingSince: null, lostShown: false
};
export const ACTIONS = {
  newMessage: () => D.newMessage(), addChannel: (anchor) => channelMenu(anchor), browse: () => D.browseChannels(), workspaceItems: () => D.workspaceItems(), block: (member) => D.blockMember(member)
};
export const THREAD = { open: null };
let ctx = null, view = null, directoryTimer = null, bannerTimer = null, takingJoin = false, joinRetry = null;
let loading = null, routing = 0, dialogsDrewFrom = null;
const leaving = new Set(), goingAway = new Set();
function readSaved() { try { const raw = JSON.parse(localStorage.getItem(SAVED) || '{}'); return raw && typeof raw === 'object' ? raw : {}; } catch (_) { return {}; } }
function saveOpen(ws, room) {
  if (!WS_ID.test(ws || '') || !ROOM_ID.test(room || '')) return;
  try {
    const all = readSaved();
    all[ws] = room;
    const keep = new Set((CH.state?.workspaces || []).map((w) => w.id));
    for (const key of Object.keys(all)) if (!keep.has(key) && key !== ws) delete all[key];
    localStorage.setItem(SAVED, JSON.stringify(all));
  } catch (_) {}
}
const fmt = (n) => (n > 99 ? '99+' : String(n));
const listFormat = () => new Intl.ListFormat(getLocale(), { type: 'conjunction', style: 'long' });
const collator = () => new Intl.Collator(getLocale(), { sensitivity: 'base', numeric: true });
const summary = (id = CH.ws) => (CH.state?.workspaces || []).find((w) => w.id === id) || null;
const refreshChatState = () => api('chatState').then(applyState).catch(() => {});
let capsFor = { state: undefined, set: new Set() };
export function caps() {
  const s = CH.state;
  if (capsFor.state !== s) capsFor = { state: s, set: new Set(s && Array.isArray(s.capabilities) ? s.capabilities.filter((x) => typeof x === 'string') : []) };
  return capsFor.set;
}
const fileLimit = () => { const n = Number(CH.state?.files?.maxBytes ?? CH.state?.limits?.fileBytes); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const myRole = () => CH.view?.me?.role || summary()?.role || 'member';
const isGuest = () => myRole() === 'guest';
const me = () => CH.view?.me?.id || null;
export function roomName(room) {
  if (!room) return '';
  if (room.kind === 'dm') return dmTitle(room, CH.members, me(), listFormat(), t);
  return String(room.name || '');
}
function ordered() { return sortRooms([...CH.rooms.values()], collator(), { open: CH.openId }); }
function inOrder() { const { channels, dms } = ordered(); const guest = isGuest(); return [...channels, ...dms.filter((r) => !guest || r.closedReason)]; }
function memberAvatar(id, cls = 'ch-av-18') {
  const m = CH.members.get(id);
  const text = m && m.state === 'deleted' ? '?' : initials({ name: displayName(m, t) });
  return `<span class="avatar ${cls}${m && m.kind === 'agent' ? ' is-agent' : ''}" style="--h:${hue(id || '')}" aria-hidden="true">${esc(text)}</span>`;
}
function tileHtml(w, { dot = false } = {}) {
  const mark = w.status === 'quarantined' ? '<i class="ch-ws-dot is-warn"></i>' : dot ? '<i class="ch-ws-dot"></i>' : '';
  return `<span class="ch-ws-tile" style="--h:${hue(w.id)}" aria-hidden="true">${esc(initials({ name: w.name }))}${mark}</span>`;
}
export function hostNote() {
  const s = CH.state || {};
  const operator = (s.operator && s.operator.name) || s.host || '';
  const where = ['eu', 'us', 'fedramp'].includes(s.jurisdiction) ? t(`settings.rukoo.where.${s.jurisdiction}`) : '';
  let lead = `<strong class="ch-host-reads">${esc(t('chat.host.reads'))}</strong>`;
  if (caps().has('agents')) lead += ` ${esc(t('chat.host.agents'))}`;
  const meta = [`${t('chat.host.lineNoLocation', { operator, host: s.host || '' })}${where ? ` ${where}.` : ''}`];
  if (s.retention && s.retention.contentDays) meta.push(t('chat.host.retention', { count: s.retention.contentDays }));
  return `<div class="note ch-host"><p class="ch-host-lead">${lead}</p><p class="ch-host-meta">${esc(meta.join(' '))}</p></div>`;
}
export function chatErrorText(err, context = {}) {
  const code = err && err.code;
  const host = context.host || CH.state?.host || '';
  const workspace = context.workspace || summary()?.name || '';
  switch (code) {
    case 'network': return t('chat.errors.network', { host });
    case 'signed_out': return t('chat.errors.signedOut');
    case 'upgrade_required': return WEB ? t('chat.errors.webUpgrade', { host }) : t('chat.errors.upgrade', { host });
    case 'rate_limited':
      return err.limit === 'uploads' ? t('chat.errors.uploadsLimit') : err.limit === 'dailyDms' ? t('chat.errors.dailyDms') : t('chat.errors.rateLimited', { count: Math.max(1, Number(err.retryAfter) || 1) });
    case 'reaction_limit': return t('chat.errors.reactionLimit');
    case 'files_off': return t('chat.errors.filesOff', { host });
    case 'files_web': return t('chat.errors.webFilesElsewhere', { host });
    case 'too_large': { const max = fileLimit(); return max ? t('chat.errors.fileTooLargeSize', { size: fileSize(max) }) : t('chat.errors.fileTooLarge'); }
    case 'unreadable': return WEB ? t('chat.errors.webFileUnreadable') : t('chat.errors.fileUnreadable');
    case 'file_gone': return t('chat.errors.fileGone');
    case 'file_changed': return t('chat.errors.fileChanged');
    case 'files_unavailable': return t('chat.errors.filesUnavailable');
    case 'invalid_state': return t('chat.errors.uploadGone');
    case 'expired': return t('chat.errors.fileExpired');
    case 'not_found': return err.scope === 'workspace' ? t('chat.errors.goneWorkspace') : err.scope === 'conversation' ? t('chat.errors.goneConversation') : t('chat.errors.notFound');
    case 'forbidden': return t('chat.errors.forbidden');
    case 'cosign_required': return t('chat.channel.addGuestNeedsAdmin');
    case 'workspace_limit': return t('chat.errors.workspaceLimit', { host });
    case 'workspaces_full': return t('chat.errors.workspacesFull', { host });
    case 'workspace_account_scope': return t('chat.errors.accountScope');
    case 'dm_unavailable': return t('chat.errors.dmUnavailable');
    case 'blocked': return t('chat.errors.blocked', { name: displayName(CH.members.get(err.member), t) });
    case 'name_taken': return t('chat.errors.nameTaken');
    case 'last_owner': return t('chat.errors.lastOwner');
    case 'last_manager': return t('chat.errors.lastManager');
    case 'members_remain': return t('chat.errors.membersRemain');
    case 'archived': return t('chat.errors.archived');
    case 'invite_gone': return t('chat.errors.inviteGone');
    case 'quota': {
      const by = { members: 'quotaMembers', conversations: 'quotaConversations', invites: 'quotaInvites', bytes: 'quotaBytes', files: 'quotaFiles' }[err.limit];
      return t(`chat.errors.${by || 'quota'}`, { workspace });
    }
    case 'invalid': return ['name', 'displayName'].includes(err.field) ? t('chat.errors.invalidName') : t('chat.errors.invalid');
    case 'bad_link': return t('chat.join.badLink');
    case 'other_server': return t('chat.join.otherHost', { host: context.linkHost || '', own: host });
    case 'not_saved': return WEB ? t('chat.errors.webNotSaved') : t('chat.errors.notSaved');
    case 'paused': return t('chat.errors.paused', { workspace });
    case 'agent_limit': return t('chat.errors.agentLimit', { workspace });
    case 'agent_in_dm': return t('chat.errors.agentInDm');
    case 'agent_not_manager': return t('chat.errors.agentNotManager');
    case 'agent_block': return t('chat.errors.agentBlock');
    case 'agent_role': return t('chat.errors.agentRole');
    case 'sponsor_not_in_channel': return t('chat.errors.agentSponsorNotInChannel');
    default: return t('chat.errors.failed');
  }
}
export function init(context) {
  ctx = context;
  D.bindDialogs({
    CH, ctx, errorText: chatErrorText, hostNote, summary, me, myRole, isGuest, roomName, memberAvatar, tileHtml: (w) => tileHtml(w), selectWorkspace, openRoom, openDefault,
    previewChannel, expectLeave: (id) => leaving.add(id), cancelLeave: (id) => leaving.delete(id), afterLeave, expectGone: (ws) => goingAway.add(ws),
    cancelGone: (ws) => goingAway.delete(ws), firstWorkspace, reload: reloadView, refreshState: refreshChatState, caps,
    lastName: () => (CH.ws ? api('chatView', CH.ws).then((v) => String(v?.me?.name || '').trim(), () => '') : Promise.resolve('')),
    setBlocks: (blocks, from = null) => {
      if (from && (from.ws !== CH.ws || from.generation !== CH.generation)) return;
      if (Array.isArray(blocks)) CH.blocks = new Set(blocks.map((b) => b.member));
      redrawSide();
      const open = CH.openId && CH.rooms.get(CH.openId);
      if (view && open) view.roomChanged(open);
    }
  });
  document.addEventListener('rukoo:settings-closed', () => maybeTakeJoin());
  document.addEventListener('rukoo:setup-closed', () => maybeTakeJoin());
  api('chatState').then(applyState).catch(() => { CH.known = true; ctx.chatAvailability?.(); });
}
export const isOpen = () => CH.open;
export const known = () => CH.known;
export const available = () => Boolean(CH.state && CH.state.available);
export const signedIn = () => Boolean(CH.state && CH.state.signedIn);
export const host = () => (CH.state && CH.state.host) || '';
export const refreshState = () => refreshChatState();
export function show() {
  CH.open = true;
  ensureView();
  renderPane();
  if (CH.ws && CH.view && !CH.openId && !CH.goneRoom && !CH.preview) openDefault();
  else if (CH.openId && CH.view && !upgradeNeeded()) view.open(CH.ws, CH.openId, { refresh: true });
  maybeTakeJoin();
}
export function hide() { CH.open = false; api('chatClose').catch(() => {}); view?.hide(); }
export function relocalize() { if (!view) return; view.relocalize(); renderPane(); }
export function onEvent(p) {
  switch (p.kind) {
    case 'state': if (p.state) applyState(p.state); return;
    case 'rooms':
      if (p.ws !== CH.ws) return;
      for (const r of Array.isArray(p.rooms) ? p.rooms : []) if (r && r.id) CH.rooms.set(r.id, r);
      for (const id of Array.isArray(p.removed) ? p.removed : []) CH.rooms.delete(id);
      if (CH.openId && CH.rooms.has(CH.openId)) view?.roomChanged(CH.rooms.get(CH.openId));
      redrawSide();
      if (CH.open && !CH.openId && !CH.goneRoom && !CH.gone && !CH.preview && CH.view && !routing) openDefault(); else renderPane();
      return;
    case 'directory':
      if (p.ws !== CH.ws) return;
      clearTimeout(directoryTimer);
      directoryTimer = setTimeout(() => reloadView(), DIRECTORY_WAIT);
      return;
    case 'events': case 'redacted': case 'pending': case 'sent': case 'updated': case 'staged': if (p.ws === CH.ws) view?.onEvent(p); return;
    case 'evicted':
      if (p.ws !== CH.ws) return;
      if (leaving.has(p.conversation)) {
        CH.rooms.delete(p.conversation);
        if (p.conversation === CH.openId) { CH.openId = null; openDefault(); } else redrawSide();
      } else if (p.conversation === CH.openId) roomGone(p.conversation); else { CH.rooms.delete(p.conversation); redrawSide(); }
      return;
    case 'removed':
      if (goingAway.has(p.ws)) { goingAway.delete(p.ws); refreshChatState(); return; }
      workspaceGone(p.ws);
      return;
    default:
  }
}
function afterLeave(id) {
  CH.rooms.delete(id);
  if (CH.openId === id) { CH.openId = null; openDefault(); } else redrawSide();
  setTimeout(() => leaving.delete(id), 10000);
}
function roomGone(id) {
  if (id !== CH.openId) return;
  const room = CH.rooms.get(id) || null;
  CH.goneRoom = { room };
  CH.openId = null;
  CH.rooms.delete(id);
  view?.goneConversation(roomName(room));
  redrawSide();
}
function workspaceGone(ws) {
  if (!ws || ws !== CH.ws || CH.gone) return;
  CH.gone = { name: summary(ws)?.name || CH.view?.ws?.name || '' };
  CH.generation++;
  CH.rooms.clear();
  CH.members.clear();
  CH.blocks.clear();
  Object.assign(CH, { openId: null, goneRoom: null, preview: null, view: null });
  if (CH.open) view?.goneWorkspace(CH.gone.name);
  redrawSide();
}
function goneError(err, ws, c) {
  if (!err || err.code !== 'not_found') return false;
  if (err.scope === 'workspace' && ws === CH.ws) { workspaceGone(ws); return true; }
  if (err.scope === 'conversation' && ws === CH.ws && c && c === CH.openId) { roomGone(c); return true; }
  return false;
}
export function onKey(e) {
  if (!CH.open) return false;
  const typing = e.target && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    const list = inOrder();
    if (!list.length) return true;
    const i = list.findIndex((r) => r.id === CH.openId);
    const next = list[i < 0 ? 0 : (i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length];
    if (next) openRoom(next.id);
    return true;
  }
  if (e.key === 'Escape' && e.shiftKey && !typing) { view?.markRead(); return true; }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') { if (CH.ws && CH.view && !isGuest()) ACTIONS.newMessage(); return true; }
  return view ? view.onKey(e, { typing }) : false;
}
function keepSideFocus() {
  const el = document.activeElement;
  if (!el || !el.closest || !el.closest('.sidebar .sidebar-main')) return;
  let selector = null;
  if (el.dataset.chOpen) selector = `[data-ch-open="${CSS.escape(el.dataset.chOpen)}"]`;
  else if (el.dataset.chSide) selector = `[data-ch-side="${CSS.escape(el.dataset.chSide)}"]`;
  else if (el.dataset.action) selector = `[data-action="${CSS.escape(el.dataset.action)}"]`;
  if (!selector) return;
  queueMicrotask(() => {
    if (document.contains(el)) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    $(`.sidebar .sidebar-main ${selector}`)?.focus({ preventScroll: true });
  });
}
let shownRoom = null;
function keepSideScroll() {
  const nav = $('.sidebar .ch-nav');
  const top = nav ? nav.scrollTop : 0;
  queueMicrotask(() => {
    const next = $('.sidebar .ch-nav');
    if (!next) return;
    if (nav && next !== nav) next.scrollTop = top;
    if (!CH.openId) shownRoom = null;
    if (!CH.openId || (nav && CH.openId === shownRoom)) return;
    const row = next.querySelector(`[data-ch-open="${CSS.escape(CH.openId)}"]`);
    if (!row) return;
    shownRoom = CH.openId;
    for (const box of [next, $('.sidebar')]) {
      const r = row.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      if (r.top < b.top + 8) box.scrollTop -= b.top + 8 - r.top; else if (r.bottom > b.bottom - 8) box.scrollTop += r.bottom - (b.bottom - 8);
    }
  });
}
const navItem = (side, icon, label) => `<button class="nav-item ch-row-quiet" data-ch-side="${side}" title="${esc(label)}"><span class="ic">${icons[icon]}</span><span class="label">${esc(label)}</span></button>`;
// The workspace you're in, for the switcher: its tile, name and your role on the host. Null until there is one.
export function workspaceRow() {
  const s = CH.state;
  const list = (s && s.workspaces) || [];
  if (!s || !s.available || !s.storage || !s.signedIn || !list.length || CH.gone) return null;
  const w = summary() || list[0];
  const othersAsk = list.some((x) => x.id !== w.id && (x.attention > 0 || x.unread));
  const role = t(`chat.roles.${['owner', 'admin', 'member', 'guest'].includes(w.role) ? w.role : 'member'}`);
  return { tile: tileHtml(w, { dot: othersAsk }), name: w.name, sub: t('chat.workspace.sub', { role, host: s.host }), title: `${w.name} · ${t('chat.workspace.switch')}` };
}
// The desktop app shows the switcher at the sidebar's foot and on its section rail ({ switcher: false }); the browser
// app keeps it at the top of the sidebar.
export function sidebarHtml({ switcher = true } = {}) {
  keepSideFocus();
  keepSideScroll();
  const fill = '<div class="ch-side-fill" aria-hidden="true"></div>';
  const s = CH.state;
  if (!s || !s.available || !s.storage || !s.signedIn) return fill;
  const list = s.workspaces || [];
  if (!list.length || CH.gone) {
    if (!list.length && s.connection === 'connecting') return fill;
    return `<nav class="nav ch-nav" aria-label="${esc(t('chat.sidebar.label'))}"> ${navItem('make', 'plus', t('chat.workspace.make'))} ${navItem('join', 'link', t('chat.workspace.join'))} </nav>`;
  }
  const row = workspaceRow();
  const sw = switcher ? `<button class="account-switch ch-ws-switch" data-ch-side="workspaces" aria-haspopup="menu" title="${esc(row.title)}">${row.tile}<span class="who"><span class="name">${esc(row.name)}</span><span class="email">${esc(row.sub)}</span></span><span class="chev">${icons.chevronUpDown}</span></button>` : '';
  if (!CH.view) return sw + fill;
  const full = !isGuest();
  // The desktop sidebar names the shortcut on the button; in a browser Ctrl+N is the browser's own.
  const key = switcher ? '' : `<kbd class="side-kbd" aria-hidden="true">${esc(shortcutLabel('Ctrl+N'))}</kbd>`;
  const compose = full && ACTIONS.newMessage ? `<button class="btn compose-btn" data-ch-side="new-message" title="${esc(t('chat.sidebar.newMessageShortcut'))}">${icons.compose}<span>${esc(t('chat.sidebar.newMessage'))}</span>${key}</button>` : '';
  const { channels, dms } = ordered();
  const shownDms = full ? dms : dms.filter((r) => r.closedReason);
  const addChannel = full && ACTIONS.addChannel ? `<button class="icon-btn xs" data-ch-side="channel-add" aria-haspopup="menu" title="${esc(t('chat.sidebar.addChannel'))}">${icons.plus}</button>` : '';
  const addDm = full && ACTIONS.newMessage ? `<button class="icon-btn xs" data-ch-side="dm-add" title="${esc(t('chat.sidebar.newMessage'))}">${icons.plus}</button>` : '';
  const browse = full && ACTIONS.browse ? navItem('browse', 'search', t('chat.sidebar.browse')) : '';
  const empty = (key) => `<p class="ch-side-empty">${esc(t(key))}</p>`;
  const channelRows = channels.length ? channels.map(roomRow).join('') : empty('chat.sidebar.noChannels');
  const dmSection = full || shownDms.length ? `<div class="nav-section"><span>${esc(t('chat.sidebar.direct'))}</span>${addDm}</div>${shownDms.length ? shownDms.map(roomRow).join('') : empty('chat.sidebar.noDirect')}` : '';
  return `${sw}${compose}<nav class="nav ch-nav${compose ? '' : ' no-compose'}" aria-label="${esc(t('chat.sidebar.label'))}">
    <div class="nav-section"><span>${esc(t('chat.sidebar.channels'))}</span>${addChannel}</div>${channelRows}${browse}${dmSection} </nav>${appsCardHtml()}`;
}
// Rukoo's other apps (RUK-234): settings.chatAppsTip is '' before the first workspace, 'show' after and 'done' once hidden.
const APPS = { android: 'https://rukoo.io/download/android', voice: 'https://github.com/MajesteitBart/rukoo/releases/tag/voice-v0.2.0' };
function appsCardHtml() {
  if (WEB || ctx.S.data?.settings?.chatAppsTip !== 'show' || !(CH.state?.workspaces || []).length) return '';
  const row = (id, icon, title, body) =>
    `<button class="ch-apps-row" data-ch-side="apps-${id}" title="${esc(APPS[id])}"><span class="ch-apps-ic" aria-hidden="true">${icons[icon]}</span><span class="ch-apps-text"><span class="ch-apps-name">${esc(title)}</span><span class="ch-apps-desc">${esc(body)}</span></span><span class="ch-apps-out" aria-hidden="true">${icons.popOut}</span></button>`;
  return `<section class="ch-apps" aria-labelledby="ch-apps-title">
    <div class="ch-apps-head"><h2 id="ch-apps-title">${esc(t('chat.apps.title'))}</h2><button class="icon-btn xs" data-ch-side="apps-hide" title="${esc(t('chat.apps.dismiss'))}" aria-label="${esc(t('chat.apps.dismiss'))}">${icons.close}</button></div>
    ${row('android', 'phone', t('chat.apps.android'), t('chat.apps.androidBody'))} ${row('voice', 'mic', t('chat.apps.voice'), t('chat.apps.voiceBody'))} </section>`;
}
function firstWorkspace() {
  if (!WEB && ctx.S.data?.settings && !ctx.S.data.settings.chatAppsTip) {
    ctx.S.data.settings.chatAppsTip = 'show';
    api('updateSettings', { chatAppsTip: 'show' }).catch(() => {});
    redrawSide();
  }
}
function hideApps() {
  if (ctx.S.data?.settings) ctx.S.data.settings.chatAppsTip = 'done';
  api('updateSettings', { chatAppsTip: 'done' }).catch(() => {});
  redrawSide();
  document.querySelector('.sidebar .ch-ws-switch')?.focus();
}
function roomRow(room) {
  const name = roomName(room);
  const b = roomBadge(room);
  const closed = room.kind === 'dm' && Boolean(room.closedReason);
  const active = room.id === CH.openId;
  const cls = ['nav-item', 'ch-row', active && 'active', b.bold && 'is-unread', room.muted && 'is-muted', closed && 'is-closed'].filter(Boolean).join(' ');
  let label = name;
  if (room.muted) label = t('chat.sidebar.rowMuted', { name });
  else if (closed) label = t('chat.sidebar.rowClosed', { name });
  else if (b.pill && room.kind === 'channel') label = t('chat.sidebar.rowMentions', { name, count: b.pill });
  else if (b.pill || b.count) label = t('chat.sidebar.rowUnread', { name, count: b.pill || b.count });
  const badge = closed
    ? `<span class="ch-tag ch-row-tag" aria-hidden="true">${esc(t('chat.sidebar.closedTag'))}</span>`
    : b.pill ? `<span class="ch-badge" aria-hidden="true">${fmt(b.pill)}</span>` : b.count ? `<span class="count strong" aria-hidden="true">${fmt(b.count)}</span>` : '';
  let icon;
  if (room.kind === 'channel') {
    const glyph = room.archived ? icons.archive : room.visibility === 'private' ? icons.lock : icons.hash;
    icon = `<span class="ic ch-ic" style="--h:${hue(room.id)}">${glyph}<b>${esc(([...name][0] || '#').toUpperCase())}</b></span>`;
  } else {
    const others = (room.participants || []).filter((id) => id !== me());
    icon = others.length > 1
      ? `<span class="ic"><span class="ch-av-group">${memberAvatar(others[0], 'ch-av-14')}${memberAvatar(others[1], 'ch-av-14')}</span></span>`
      : `<span class="ic">${memberAvatar(others[0] || me())}</span>`;
  }
  return `<button class="${cls}" data-ch-open="${esc(room.id)}" title="${esc(name)}" aria-label="${esc(label)}"${active ? ' aria-current="page"' : ''}>${icon}<span class="label">${esc(name)}</span>${badge}</button>`;
}
export function sidebarClick(btn, e = null) {
  if (btn.dataset.chOpen) { openRoom(btn.dataset.chOpen, { focus: Boolean(e) && e.detail === 0 }); return true; }
  switch (btn.dataset.chSide) {
    case 'workspaces': workspaceMenu(btn); return true;
    case 'make': D.makeWorkspace(); return true;
    case 'join': D.joinWorkspace(); return true;
    case 'new-message': case 'dm-add': ACTIONS.newMessage?.(); return true;
    case 'channel-add': ACTIONS.addChannel?.(btn); return true;
    case 'browse': ACTIONS.browse?.(); return true;
    case 'apps-android': case 'apps-voice': api('openExternal', APPS[btn.dataset.chSide.slice(5)]).catch(() => {}); return true;
    case 'apps-hide': hideApps(); return true;
    default: return false;
  }
}
export function footStatus() {
  const s = CH.state;
  if (!s || !s.signedIn) return { cls: '', text: t('chat.status.signedOut'), title: '' };
  const w = summary();
  if (w && w.status === 'quarantined') return { cls: 'error', text: t('chat.status.stopped'), title: pausedText(w.name) };
  if (w && w.status === 'upgrade') return WEB ? { cls: 'error', text: t('chat.status.webUpdate'), title: t('chat.errors.webUpgrade', { host: s.host }) }
    : { cls: 'error', text: t('chat.status.update'), title: t('chat.errors.upgrade', { host: s.host }) };
  if (w && w.status === 'loading') return { cls: 'busy', text: t('chat.status.catchingUp'), title: '' };
  if (s.connection === 'online') return { cls: 'ok', text: t('chat.status.connected'), title: t('chat.status.connectedTitle', { host: s.host }) };
  if (s.connection === 'connecting') return { cls: 'busy', text: t(CH.wasOnline ? 'chat.status.reconnecting' : 'chat.status.connecting'), title: '' };
  return { cls: '', text: t('chat.status.offline'), title: s.connection === 'offline' ? t('chat.errors.network', { host: s.host }) : '' };
}
export function modeBadge() { const s = CH.state; if (!s || !s.signedIn || !s.available) return null; return badgeFor({ attention: s.attention, unread: s.unread }); }
export function reconnect() {
  const s = CH.state;
  if (!s || !s.signedIn) return ctx.openSettings('rukoo');
  return api('chatSync', CH.ws || undefined).then(applyState).catch((err) => toast(chatErrorText(err), 5000));
}
export async function openConversation(ws, c, seq = null) {
  if (!WS_ID.test(ws || '') || !ROOM_ID.test(c || '')) return;
  if (!summary(ws)) return;
  CH.gone = null;
  routing++;
  try {
    if (ws !== CH.ws) { await selectWorkspace(ws, { openFirst: false }); if (CH.ws !== ws) return; }
    await viewReady();
    if (CH.ws !== ws) return;
  } finally { routing--; }
  if (!CH.rooms.has(c)) { toast(t('chat.errors.goneConversation'), 5000); return openDefault(); }
  openRoom(c, { at: Number.isSafeInteger(seq) && seq > 0 ? seq : null });
}
function applyState(state, { openFirst = true } = {}) {
  if (!state || typeof state !== 'object') return;
  const wasAvailable = available();
  const wasSignedIn = signedIn();
  const first = !CH.known;
  const roleBefore = { ws: CH.ws, role: summary()?.role || null };
  CH.state = state;
  CH.known = true;
  trackConnection();
  if (!state.signedIn || !state.available) {
    if (!state.signedIn) forgetSeen();
    if (CH.ws) switchTo(null);
    CH.gone = null;
    CH.wasOnline = false;
  } else if (!CH.gone) {
    const list = state.workspaces || [];
    const has = (id) => id && list.some((w) => w.id === id);
    const want = has(state.selected) ? state.selected : has(CH.ws) ? CH.ws : list[0]?.id || null;
    if (want !== CH.ws) { switchTo(want, { openFirst }); if (want && want !== state.selected) api('chatSelect', want).catch(() => {}); }
  }
  stateRole(roleBefore);
  if (first || available() !== wasAvailable || signedIn() !== wasSignedIn) ctx.chatAvailability?.(); else ctx.renderModeSwitch?.();
  redrawSide();
  renderPane();
  maybeTakeJoin();
  noticeLostUnsent(state);
}
function stateRole(before) {
  const role = summary()?.role || null;
  const me = CH.view?.me;
  if (!me || !role || CH.ws !== before.ws || role === before.role || role === me.role) return;
  CH.view = { ...CH.view, me: { ...me, role } };
  roleChanged();
}
function roleChanged() {
  if (isGuest()) forgetSeen(CH.ws);
  dialogsDrewFrom = directoryDrawn();
  D.directoryChanged();
  if (CH.openId) view?.roomChanged(CH.rooms.get(CH.openId), { directory: true });
}
function noticeLostUnsent(state) {
  const count = Number(state.lostUnsent) || 0;
  if (count <= 0) { CH.lostShown = false; return; }
  if (CH.lostShown) return;
  CH.lostShown = true;
  const elsewhere = WEB ? Number(state.lostUnsentElsewhere) || 0 : 0;
  toast(t(elsewhere > 0 ? 'chat.webLostUnsentSignedOut' : 'chat.lostUnsent', { count }), 8000);
  if (elsewhere <= 0) return void refreshChatState();
  api('webLostUnsentShown', elsewhere) .then(() => api('chatState'))
    .then((next) => { if (next && Number(next.lostUnsentElsewhere) > 0) CH.lostShown = false; applyState(next); })
    .catch(() => {});
}
function trackConnection() {
  const c = CH.state?.connection;
  if (c === 'online') CH.wasOnline = true;
  if (c === 'connecting' && CH.wasOnline) {
    if (!CH.connectingSince) { CH.connectingSince = Date.now(); clearTimeout(bannerTimer); bannerTimer = setTimeout(() => renderPane(), RECONNECT_BANNER_MS + 50); }
  } else { CH.connectingSince = null; clearTimeout(bannerTimer); }
}
function switchTo(ws, { openFirst = true } = {}) {
  CH.generation++;
  clearTimeout(directoryTimer);
  Object.assign(CH, { ws, view: null, rooms: new Map(), members: new Map(), blocks: new Set(), openId: null, goneRoom: null, preview: null });
  view?.close();
  if (!ws) return;
  const gen = CH.generation;
  const ready = reloadView();
  if (openFirst) { ready.then(() => { if (gen === CH.generation && CH.open && CH.ws === ws && !CH.openId && !CH.goneRoom && !routing) openDefault(); }); }
}
function viewReady() {
  if (CH.view || !CH.ws) return Promise.resolve();
  if (loading && loading.gen === CH.generation) return loading.promise;
  return reloadView();
}
function reloadView() {
  const promise = loadView();
  const entry = { gen: CH.generation, promise };
  loading = entry;
  const done = () => { if (loading === entry) loading = null; };
  promise.then(done, done);
  return promise;
}
async function loadView() {
  const ws = CH.ws;
  const gen = CH.generation;
  if (!ws) return;
  let v;
  try { v = await api('chatView', ws); } catch (err) {
    if (gen !== CH.generation) return;
    if (!goneError(err, ws) && err && err.code === 'not_found') renderPane();
    return;
  }
  if (gen !== CH.generation || CH.ws !== ws || !v) return;
  CH.view = { ws: v.ws, me: v.me, membersMore: Boolean(v.membersMore), channels: v.channels || [] };
  if (isGuest()) forgetSeen(ws);
  CH.rooms = new Map((v.rooms || []).map((r) => [r.id, r]));
  CH.members = new Map((v.members || []).map((m) => [m.id, m]));
  CH.blocks = new Set((v.blocks || []).map((b) => b.member));
  if (CH.preview) CH.preview = CH.view.channels.find((c) => c.id === CH.preview.id) || CH.preview;
  if (CH.openId && !CH.rooms.has(CH.openId)) CH.openId = null;
  if (CH.openId) view?.roomChanged(CH.rooms.get(CH.openId), { directory: true });
  redrawSide();
  renderPane();
  const drawn = directoryDrawn();
  if (drawn !== dialogsDrewFrom) { dialogsDrewFrom = drawn; D.directoryChanged(); }
}
function directoryDrawn() {
  const me = CH.view?.me;
  return JSON.stringify([CH.generation, me ? [me.id, me.name, me.role] : null, Boolean(CH.view?.membersMore),
    [...CH.members.values()].map((m) => [m.id, m.name, m.role, m.state, m.kind || '', m.agent ? JSON.stringify(m.agent) : '']),
    (CH.view?.channels || []).map((c) => [c.id, c.name, c.joined, c.members, c.visibility, c.archived]),
    [...CH.blocks].sort(), [...CH.rooms.values()].map((r) => `${r.id}:${r.closedReason || ''}`).sort()]);
}
export async function selectWorkspace(ws, { openFirst = true } = {}) {
  if (!ws) return;
  CH.gone = null;
  try {
    const state = await api('chatSelect', ws);
    applyState(state, { openFirst: false });
    if (CH.ws !== ws) switchTo(ws, { openFirst: false });
    await viewReady();
    if (CH.ws !== ws) return;
    if (openFirst && CH.open && !CH.openId && !CH.goneRoom) openDefault();
  } catch (err) { toast(chatErrorText(err), 5000); }
}
function openDefault() {
  CH.preview = null;
  if (!CH.open || !CH.ws || !CH.view || ctx?.listOnly?.()) return renderPane();
  const saved = readSaved()[CH.ws];
  const list = inOrder();
  const pick = (saved && CH.rooms.has(saved) && list.some((r) => r.id === saved) ? saved : null) || list[0]?.id || null;
  if (pick) return openRoom(pick);
  CH.openId = null;
  renderPane();
}
export function openRoom(id, { at = null, focus = false } = {}) {
  if (!CH.rooms.has(id)) return;
  ensureView();
  CH.goneRoom = null;
  CH.preview = null;
  CH.openId = id;
  saveOpen(CH.ws, id);
  redrawSide();
  renderPane();
  if (upgradeNeeded()) return;
  view.open(CH.ws, id, { at, focus });
}
const upgradeNeeded = () => summary()?.status === 'upgrade';
function redrawSide() {
  if (!ctx || !(ctx.sidebarReady ? ctx.sidebarReady() : ctx.windowRuns?.())) return;
  if (ctx.chatMode?.() && document.querySelector('.sidebar-main')) ctx.renderSidebar(); else ctx.renderModeSwitch?.();
}
function ensureView() {
  if (view) return;
  const section = $('.chat');
  if (!section) return;
  view = mountView(section, {
    state: () => CH.state, me, myRole, caps, fileLimit, members: () => CH.members, blocks: () => CH.blocks, room: (id) => CH.rooms.get(id) || null, roomName,
    workspaceName: () => summary()?.name || '', active: () => CH.open && Boolean(ctx.chatMode?.()), errorText: (err) => chatErrorText(err), roomItems,
    showMembers: (room) => D.channelMembers(room), workspaceStatus: () => summary()?.status || null, full: () => !isGuest(), startDm,
    unblock: (member) => D.unblockMember(member), leaveDm: (room) => D.leaveConversation(room),
    canBlock: () => typeof ACTIONS.block === 'function' && !isGuest(), block: (member) => (typeof ACTIONS.block === 'function' ? ACTIONS.block(member) : undefined),
    goneOk: () => { CH.goneRoom = null; openDefault(); },
    goneWorkspaceOk: () => {
      CH.gone = null;
      const next = (CH.state?.workspaces || [])[0];
      if (next) selectWorkspace(next.id); else { switchTo(null); redrawSide(); renderPane(); }
    },
    roomOpened: (room) => { if (room && room.id) CH.rooms.set(room.id, room); },
    goneError, signIn: () => ctx.openSettings('rukoo-signin'), signUp: () => ctx.openSettings('rukoo-signup'),
    joinSignedOut: WEB ? null : () => ctx.openChatSetup('link'),
    makeWorkspace: () => D.makeWorkspace(), joinWorkspace: () => D.joinWorkspace(), browse: () => (isGuest() ? null : ACTIONS.browse()), canBrowse: () => !isGuest(),
    joinPreview, checkUpdates: () => api('updatesOpen').catch(() => {}), startOver, syncNow: reconnect
  });
  THREAD.open = (root, opts) => view.openThread(root, opts);
}
async function startDm(others) {
  const ws = CH.ws;
  if (!ws || !others.length) return;
  try {
    const res = await api('chatStartDm', ws, others);
    if (ws !== CH.ws || !res || !res.room || !res.room.id) return;
    CH.rooms.set(res.room.id, res.room);
    openRoom(res.room.id);
  } catch (err) { if (!goneError(err, ws)) toast(chatErrorText(err), 5000); }
}
function roomItems(room) {
  const top = [], bottom = [];
  if (!room) return { top, bottom };
  const admin = ['owner', 'admin'].includes(myRole());
  const members = () => D.channelMembers(room);
  if (room.kind === 'channel') {
    const manager = room.role === 'manager' && !room.archived;
    if (manager) top.push({ icon: 'userPlus', label: t('chat.head.addPeople'), action: () => D.channelMembers(room, { add: true }) });
    else if (D.sponsorsHere(room)) top.push({ icon: 'userPlus', label: t('chat.channel.addAgents'), action: () => D.channelMembers(room, { add: true }) });
    top.push({ icon: 'people', label: t('chat.head.membersButton'), action: members });
    if (manager) top.push({ icon: 'edit', label: t('chat.head.rename'), action: () => D.renameChannel(room) });
    bottom.push({ icon: 'leave', label: t('chat.head.leave'), action: () => D.leaveChannel(room) });
    if (!room.archived && (room.role === 'manager' || admin)) bottom.push({ separator: true }, { icon: 'archive', label: t('chat.head.archive'), danger: true, action: () => D.archiveChannel(room) });
    return { top, bottom };
  }
  const others = (room.participants || []).filter((id) => id !== me());
  if (others.length > 1) top.push({ icon: 'people', label: t('chat.head.membersButton'), action: members });
  bottom.push({ icon: 'leave', label: room.closedReason ? t('chat.input.removeFromList') : t('chat.head.leaveDm'), action: () => D.leaveConversation(room) });
  const other = others.length === 1 ? CH.members.get(others[0]) : null;
  if (!isGuest() && other && other.state === 'active' && other.role !== 'guest' && !CH.blocks.has(other.id)) {
    bottom.push({ icon: 'ban', label: t('chat.head.block', { name: displayName(other, t) }), action: () => D.blockMember(other.id) });
  }
  return { top, bottom };
}
function channelMenu(anchor) {
  const items = [{ icon: 'plus', label: t('chat.sidebar.makeChannel'), action: () => D.makeChannel() }, { icon: 'search', label: t('chat.sidebar.browse'), action: () => D.browseChannels() }];
  showMenu(anchor, items, { align: 'left' });
}
function previewChannel(channel) {
  if (!channel || !CH.ws) return;
  if (CH.rooms.has(channel.id)) return openRoom(channel.id);
  ensureView();
  CH.goneRoom = null;
  CH.openId = null;
  CH.preview = channel;
  redrawSide();
  renderPane();
}
async function joinPreview(channel) {
  const ws = CH.ws;
  if (!ws || !channel) return;
  try {
    await api('chatJoinChannel', ws, channel.id);
    for (let i = 0; i < 80 && ws === CH.ws && !CH.rooms.has(channel.id); i++) await new Promise((r) => setTimeout(r, 100));
    if (ws !== CH.ws) return;
    if (!CH.rooms.has(channel.id)) await reloadView();
    if (CH.rooms.has(channel.id)) openRoom(channel.id);
  } catch (err) { if (!goneError(err, ws)) toast(chatErrorText(err), 5000); }
}
function renderPane() {
  if (!CH.open) return;
  ensureView();
  if (!view) return;
  const s = CH.state;
  if (CH.gone) return view.goneWorkspace(CH.gone.name);
  let kind = null;
  if (!s) kind = 'loading';
  else if (!s.storage) kind = 'storage';
  else if (!s.signedIn) kind = 'signedOut';
  else if (!(s.workspaces || []).length) kind = s.connection === 'connecting' ? 'loading' : 'noWorkspace';
  else {
    const w = summary();
    if (w && w.status === 'upgrade') kind = 'upgrade';
    else if (!CH.view) kind = 'loading';
    else if (CH.goneRoom) kind = 'goneRoom';
    else if (!CH.openId && CH.preview) kind = 'preview'; else if (!CH.openId) kind = w && w.status === 'loading' && !CH.rooms.size ? 'loading' : 'pick';
  }
  if (kind === 'goneRoom') view.goneConversation(roomName(CH.goneRoom.room), { focus: false });
  else if (kind === 'preview') view.preview(CH.preview, { join: () => joinPreview(CH.preview) });
  else if (kind) view.showState(kind, { inviteSignups: Boolean(s && s.inviteSignups), invitation: Boolean(s && s.invitation) });
  view.setBanner(bannerFor());
  view.stateChanged();
}
const pausedText = (workspace) => (WEB ? t('chat.banner.webPaused', { workspace }) : t('chat.banner.paused', { workspace }));
function bannerFor() {
  const s = CH.state;
  if (!s || !s.signedIn) return null;
  const w = summary();
  const tryNow = { label: t('chat.banner.tryNow'), run: () => reconnect() };
  if (w && w.status === 'quarantined') return { icon: 'warning', text: pausedText(w.name), action: { label: t('chat.banner.startOver'), run: () => startOver() } };
  if (s.connection === 'offline') return { icon: 'info', text: t('chat.banner.offline', { host: s.host || '' }), action: tryNow };
  if (s.connection === 'connecting' && CH.connectingSince && Date.now() - CH.connectingSince >= RECONNECT_BANNER_MS) return { icon: 'sync', text: t('chat.banner.reconnecting', { host: s.host }), action: tryNow };
  return null;
}
function startOver() { if (!CH.ws) return; api('chatReload', CH.ws).then(applyState).catch((err) => toast(chatErrorText(err), 5000)); }
function workspaceMenu(anchor) {
  const items = [{ heading: t('chat.workspace.menuHeading') }];
  for (const w of CH.state?.workspaces || []) items.push({ icon: tileHtml(w), label: w.name, current: w.id === CH.ws, hint: w.attention ? fmt(w.attention) : '', action: () => selectWorkspace(w.id) });
  const { top, bottom } = ACTIONS.workspaceItems();
  if (top.length) items.push({ separator: true }, ...top);
  items.push({ separator: true }, { icon: 'plus', label: t('chat.workspace.make'), action: () => D.makeWorkspace() }, { icon: 'link', label: t('chat.workspace.join'), action: () => D.joinWorkspace() });
  if (bottom.length) items.push({ separator: true }, ...bottom);
  showMenu(anchor, items, sideMenuPlace(anchor));
}
export const makeWorkspace = () => D.makeWorkspace();
export const openJoin = (link = '') => D.joinWorkspace(link);
export const offerPendingJoin = () => maybeTakeJoin();
function maybeTakeJoin() {
  clearTimeout(joinRetry);
  joinRetry = null;
  if (takingJoin || !CH.state || !CH.state.pendingJoin || !CH.state.signedIn || !CH.state.available) return;
  if (document.querySelector('#overlays .page')) return;
  if (document.querySelector('.scrim')) { joinRetry = setTimeout(maybeTakeJoin, 400); return; }
  if (!CH.open) return void ctx.showChatForJoin?.();
  takingJoin = true;
  api('chatTakePendingJoin') .then(async (r) => {
      if (!r || !r.link) return null;
      try { const joined = await D.joinWorkspace(r.link); if (!joined) api('chatDropPendingJoin').catch(() => {}); return joined; } finally {
        if (WEB) api('webForgetInvitation', r.link).catch(() => {});
      }
    })
    .catch(() => {})
    .finally(() => { takingJoin = false; });
}
