import { t, getLocale } from './i18n.js';
import { icons } from './icons.js';
import { api, dateFormat, hhmm, longDate, listTime, groupLabel, hue, initials, showMenu, toast, confirmDialog, dialog, esc } from './ui.js';
import { h } from './agent/bui.js';
import { timeline, newReplies, repliesInView, displayName, memberTag, canRemove, closedBar, applyReaction, reacted, canMessageAuthor, canBlockAuthor, isAgent, agentMentionNote, sponsorsAuthor } from './chat-model.js';
import { toParts, appendToDraft } from './chat-text.js';
import { plainText } from './chat-markdown.js';
import { mountChatInput } from './chat-input.js';
import { agentSeenText } from './chat-agents.js';
import { seenOf, needsAsk, refreshSeen, forgetSeen } from './chat-agent-seen.js';
import { runOf } from './chat-agent-runs.js';
import { draftSlotKey, draftWritten } from './chat-drafts.js';
import { textEl as richText, filesEl, cardsEl, reactionsEl, openViewer, closeViewer, openEmojiPicker, closeEmojiPicker, busyCard, dragHasFiles } from './chat-rich.js';

// Team chat's pane: the open conversation's header, banner, log, composer and bars, the thread panel and the pane's
// states. chat.js decides what shows; this module draws it. Rows come from chat-model.js timeline() and are kept by
// key: a row is built again only when its sig changed, so the scroll position holds. People's text reaches the DOM
// only through h()'s text prop and text nodes, never as HTML.
const STICK_PX = 80;
const OLDER_PX = 400;
const READ_DELAY = 1000; // A read report goes this long after the last change (contract 3.9, READ_REPORT_DELAY).
const TARGET_MS = 2000;
const ANNOUNCE_CHARS = 120;
const RECENT_MESSAGES = 50;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const WEB = window.mail?.platform === 'web';
const behavior = () => (reduced() ? 'auto' : 'smooth');
function svg(name) { const tpl = document.createElement('template'); tpl.innerHTML = icons[name] || ''; return tpl.content.firstElementChild; }
function avatarEl(id, name, { cls = 'ch-av', deleted = false, agent = false } = {}) {
  const el = h('span', { class: `avatar ${cls}${agent ? ' is-agent' : ''}`, 'aria-hidden': 'true', text: deleted ? '?' : initials({ name }) });
  el.style.setProperty('--h', String(hue(id || '')));
  return el;
}
const isTime = (at) => Number.isFinite(at) && Number.isFinite(new Date(at).getTime());
const timeEl = (at, cls = 'ch-time') => h('time', { class: cls, datetime: isTime(at) ? new Date(at).toISOString() : '', title: longDate(at), text: hhmm(at) });
const dayOf = (at) => (isTime(at) ? dateFormat(at, 'fullDate') : '');
const clockTime = (at) => (isTime(at) ? dateFormat(at, 'seconds') : '');
const firstChars = (text, n) => {
  const chars = [...String(text || '').replace(/\s+/g, ' ').trim()];
  return chars.length > n ? `${chars.slice(0, n).join('')}…` : chars.join('');
};
const bySeq = (a, b) => a.seq - b.seq;
const spinner = (label) => h('span', { class: 'spinner', role: 'status', 'aria-label': label });
const retryBtn = (props) => h('button', { type: 'button', class: 'btn secondary sm', text: t('common.actions.retry'), ...props });
const titleRow = (ic, name) => h('div', { class: 'ch-title-row' }, ic, h('h1', { class: 'ch-title sel', title: name, text: name }));
const titlesEl = (row, meta) => h('div', { class: 'ch-titles' }, row, h('div', { class: 'ch-meta', text: meta }));
function summaryOf(text, files) {
  let plain = '';
  try { plain = plainText(String(text || '')).trim(); } catch (_) { plain = String(text || '').trim(); }
  if (plain) return plain;
  const n = Array.isArray(files) ? files.length : 0;
  return !n ? '' : n === 1 ? t('chat.notify.sentFile') : t('chat.notify.sentFiles', { count: n });
}
function copyText(text) { if (text) navigator.clipboard.writeText(text).then(() => toast(t('chat.msg.copied')), () => {}); }
export function mountView(section, H) {
  section.textContent = '';
  const main = h('div', { class: 'ch-main' });
  const head = h('header', { class: 'ch-head', hidden: true });
  const banner = h('div', { class: 'ch-banner', role: 'status', hidden: true });
  const scroll = h('div', { class: 'ch-scroll', tabindex: '-1' });
  const older = h('div', { class: 'ch-older' });
  const log = h('ol', { class: 'ch-log' });
  scroll.append(older, log);
  const jump = (props) => h('button', { type: 'button', hidden: true, ...props });
  const jumpUp = jump({ class: 'ch-jump is-up', 'data-ch': 'jump-unread' });
  const jumpDown = jump({ class: 'ch-jump is-down', 'data-ch': 'jump-latest' });
  const jumpThread = jump({ class: 'ch-jump is-thread', 'data-ch': 'jump-thread' });
  const drop = h('div', { class: 'ch-drop', 'aria-hidden': 'true', hidden: true }, h('div', { class: 'ch-drop-box' }, svg('clip'), h('span', { class: 'ch-drop-text' })));
  const area = h('div', { class: 'ch-log-area', hidden: true }, scroll, jumpUp, jumpThread, jumpDown);
  const compose = h('div', { class: 'ch-compose', hidden: true });
  const empty = h('div', { class: 'ch-empty', hidden: true });
  const announce = h('div', { class: 'ch-announce', 'aria-live': 'polite' });
  main.append(head, banner, area, compose, empty, announce);
  // The thread panel (desktop-ui 5.7): classes of its own (ch-thread-*), so a selector for the log never finds it.
  const tBack = h('button', { type: 'button', class: 'icon-btn sm ch-thread-back', 'data-ch': 'thread-back' }, svg('back'));
  const tTitle = h('h2', { class: 'ch-thread-title' });
  const tMeta = h('div', { class: 'ch-thread-meta' });
  const tClose = h('button', { type: 'button', class: 'icon-btn sm ch-thread-close', 'data-ch': 'thread-close' }, svg('close'));
  const tHead = h('header', { class: 'ch-thread-head' }, tBack, h('div', { class: 'ch-thread-titles' }, tTitle, tMeta), tClose);
  const tOlder = h('div', { class: 'ch-thread-older' });
  const tNote = h('div', { class: 'ch-thread-note', hidden: true });
  const tLog = h('ol', { class: 'ch-thread-log' });
  const tScroll = h('div', { class: 'ch-thread-scroll', tabindex: '-1' }, tOlder, tNote, tLog);
  const tCompose = h('div', { class: 'ch-thread-compose' });
  const thread = h('aside', { class: 'ch-thread', hidden: true }, tHead, tScroll, tCompose);
  section.append(main, thread, drop);
  let mode = null;
  let stateKey = null;
  let bannerKey = null;
  let token = 0;
  let V = blank();
  let input = null;
  let T = null;
  let memberCache = null;
  let drawnConnection = null;
  let drawnCaps = null;
  const roomDialogs = new Set();
  const optimistic = new Map();
  function blank() {
    return { ws: null, c: null, room: null, events: [], lo: null, hi: null, floor: 1, hasOlder: false, readAtOpen: null, at: null, complete: true, pending: [], sentLocal: new Map(), loaded: false, opening: false, openError: null, older: 'idle', visible: new Set(), readBest: 0, readSent: 0, readTimer: null, unseen: 0, seen: new Map(), threads: [], nodes: new Map(), rows: new Map(), focusKey: null, targetTimer: null, paused: false };
  }
  const members = () => H.members();
  const nameOf = (id) => displayName(members().get(id), t);
  const memberAv = (id, cls, withAgent = true) => avatarEl(id, nameOf(id), { cls, deleted: members().get(id)?.state === 'deleted', agent: withAgent && isAgent(members().get(id)) });
  const roomLabel = (room) => (!room ? '' : room.kind === 'dm' ? H.roomName(room) : `#${room.name || ''}`);
  const inputs = () => [input, T?.input].filter(Boolean);
  const failToast = (ws, c) => (err) => { if (!H.goneError(err, ws, c)) toast(H.errorText(err), 5000); };
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const seq = e.target.dataset.top !== undefined ? 0 : Number(e.target.dataset.seq);
        if (!Number.isSafeInteger(seq) || (!seq && e.target.dataset.top === undefined)) continue;
        const tall = e.rootBounds && e.intersectionRect.height >= e.rootBounds.height * 0.9;
        if (e.isIntersecting && (e.intersectionRatio >= 0.9 || tall)) V.visible.add(seq); else V.visible.delete(seq);
      }
      considerRead();
    },
    { root: scroll, threshold: [0, 0.25, 0.5, 0.75, 0.9, 1] }
  );
  const unobscured = () => H.active() && document.hasFocus() && document.visibilityState !== 'hidden' && !document.querySelector('#overlays .page, .scrim');
  // The thread itself reports nothing (contract 3.9), and one over the log covers it.
  const canRead = () => mode === 'room' && V.loaded && V.c && unobscured() && !(T && getComputedStyle(thread).position === 'absolute');
  function readThrough(seq) { // Replies have no row (issue #376), so a row read in view reads on up to the next row with a seq or the newest event.
    let next = Infinity;
    for (const li of log.querySelectorAll('li[data-seq]')) { const s = Number(li.dataset.seq); if (s > seq && s < next) next = s; }
    if (next !== Infinity) return next - 1;
    let top = seq;
    for (const e of V.events) if (e.seq > top) top = e.seq;
    return Number.isSafeInteger(V.hi) ? Math.max(top, V.hi) : top;
  }
  function considerRead() {
    if (!canRead() || V.paused || (V.room && V.room.readingPaused) || !V.visible.size) return;
    let best = 0;
    for (const s of V.visible) if (s >= best) best = s;
    best = readThrough(best);
    if (best <= V.readBest) return;
    V.readBest = best;
    clearTimeout(V.readTimer);
    const at = token;
    V.readTimer = setTimeout(() => flushRead(at), READ_DELAY);
  }
  function flushRead(at) {
    if (at !== token || V.readBest <= V.readSent) return;
    const seq = V.readBest;
    const before = V.readSent;
    V.readSent = seq;
    api('chatRead', V.ws, V.c, seq).catch(() => { if (at === token && V.readSent === seq) V.readSent = before; });
  }
  const threadInSight = unobscured;
  const recheck = () => setTimeout(() => { considerRead(); threadShown(); }, 0);
  window.addEventListener('focus', recheck);
  document.addEventListener('visibilitychange', recheck);
  document.addEventListener('click', recheck, true);
  document.addEventListener('keyup', recheck, true);
  function markRead() {
    if (mode !== 'room' || !V.c) return;
    const top = V.room?.head || 0;
    V.paused = false;
    V.readBest = Math.max(V.readBest, top);
    V.readSent = Math.max(V.readSent, top);
    clearTimeout(V.readTimer);
    const { ws, c } = V;
    api('chatMarkRead', ws, c).catch(failToast(ws, c));
  }
  function showRoom(on) {
    head.hidden = area.hidden = compose.hidden = !on;
    empty.hidden = on;
    banner.hidden = !bannerKey || mode === null;
    if (!on) jumpUp.hidden = jumpDown.hidden = true;
  }
  function dropRoom() {
    for (const close of [...roomDialogs]) close();
    roomDialogs.clear();
    closeThread({ restoreFocus: false });
    main.classList.remove('is-preview');
    if (input) input.dispose();
    input = null;
    compose.textContent = '';
    memberCache = null;
    optimistic.clear();
    closeEmojiPicker({ refocus: false });
    closeViewer({ refocus: false });
    hideDrop();
    clearTimeout(V.readTimer);
    clearTimeout(V.targetTimer);
    for (const li of V.nodes.values()) io.unobserve(li);
    log.textContent = older.textContent = head.textContent = announce.textContent = '';
    older.className = 'ch-older';
    V = blank();
  }
  function emptyBox({ icon = 'chat', title, body = '', hint = '', busy = false, actions = [] }) {
    empty.textContent = '';
    empty.classList.toggle('is-busy', busy);
    if (busy) { empty.setAttribute('aria-busy', 'true'); empty.setAttribute('aria-label', title); empty.append(h('span', { class: 'spinner' })); return; }
    empty.removeAttribute('aria-busy');
    empty.removeAttribute('aria-label');
    if (icon) empty.append(svg(icon));
    empty.append(h('h2', { class: 'ch-empty-title', text: title }));
    if (body) empty.append(h('p', { class: 'ch-empty-body', text: body }));
    if (actions.length) empty.append(h('div', { class: 'ch-empty-actions' }, actions.map((a) => h('button', { type: 'button', class: `btn ${a.primary ? 'primary' : 'secondary'}`, 'data-ch-empty': a.id, text: a.label, onClick: a.run }))));
    if (hint) empty.append(h('p', { class: 'ch-empty-hint', text: hint }));
  }
  function showState(kind, opts = {}) {
    const key = `${kind}|${getLocale()}|${opts.inviteSignups ? 1 : 0}|${opts.invitation ? 1 : 0}|${H.workspaceName()}|${H.state()?.host || ''}`;
    if (mode === 'state' && key === stateKey) return;
    if (V.c || mode === 'preview') dropRoom();
    token++;
    mode = 'state';
    stateKey = key;
    showRoom(false);
    const host = H.state()?.host || '';
    switch (kind) {
      case 'loading': return emptyBox({ title: t('chat.empty.loading'), busy: true });
      case 'signedOut': {
        const invited = WEB && Boolean(opts.invitation); // From an invitation link the page most likely has a newcomer; desktop offers joinSignedOut instead (RUK-234).
        return emptyBox({ title: t('chat.empty.signedOutTitle'), body: invited ? t('chat.empty.webInvitedBody', { host }) : t('chat.empty.signedOutBody', { host }),
          hint: invited ? t('chat.empty.webInvitedHint') : opts.inviteSignups && !H.joinSignedOut ? t('chat.empty.inviteHint') : '',
          actions: [
            { id: 'sign-up', label: t('chat.empty.signUpAction'), primary: invited, run: () => H.signUp() },
            ...(H.joinSignedOut ? [{ id: 'join', label: t('chat.workspace.join'), run: () => H.joinSignedOut() }] : []),
            { id: 'sign-in', label: t('chat.empty.signInAction'), primary: !invited, run: () => H.signIn() }
          ]
        });
      }
      case 'storage': return emptyBox({ icon: 'warning', title: t('chat.empty.storageTitle'), body: WEB ? t('chat.empty.webStorageBody') : t('chat.empty.storageBody') });
      case 'upgrade':
        return emptyBox({ icon: WEB ? 'sync' : 'download', title: WEB ? t('chat.empty.webUpgradeTitle') : t('chat.empty.upgradeTitle'), body: WEB ? t('chat.empty.webUpgradeBody', { host }) : t('chat.empty.upgradeBody', { host }),
          actions: [{ id: 'updates', label: WEB ? t('chat.empty.webUpgradeAction') : t('chat.empty.upgradeAction'), run: () => H.checkUpdates() }]
        });
      case 'noWorkspace':
        return emptyBox({ title: t('chat.empty.noWorkspaceTitle'), body: t('chat.empty.noWorkspaceBody'),
          actions: [{ id: 'join', label: t('chat.workspace.join'), run: () => H.joinWorkspace() }, { id: 'make', label: t('chat.workspace.make'), primary: true, run: () => H.makeWorkspace() }]
        });
      case 'pick':
      default:
        return emptyBox({ icon: 'hash', title: t('chat.empty.pickTitle'), body: t('chat.empty.pickBody'), actions: H.browse && (!H.canBrowse || H.canBrowse()) ? [{ id: 'browse', label: t('chat.sidebar.browse'), run: () => H.browse() }] : [] });
    }
  }
  function preview(channel, { join }) {
    const name = channel.name || '';
    const key = `preview|${channel.id}|${name}|${channel.members}|${channel.visibility}|${getLocale()}`;
    if (mode === 'preview' && stateKey === key) return;
    dropRoom();
    token++;
    mode = 'preview';
    stateKey = key;
    main.classList.add('is-preview');
    head.hidden = false;
    area.hidden = true;
    banner.hidden = !bannerKey;
    jumpUp.hidden = jumpDown.hidden = true;
    empty.hidden = compose.hidden = false;
    const ic = h('span', { class: 'ch-head-ic', 'aria-hidden': 'true' }, svg(channel.visibility === 'private' ? 'lock' : 'hash'));
    const meta = [t('chat.head.members', { count: channel.members || 0 }), channel.visibility === 'private' ? t('chat.head.private') : ''].filter(Boolean).join(' · ');
    head.append(titlesEl(titleRow(ic, name), meta));
    emptyBox({ icon: 'hash', title: t('chat.channel.previewTitle', { name }), body: t('chat.channel.previewBody', { name }) });
    input = mountChatInput(compose, { placeholder: '', members: () => Promise.resolve([]), recent: () => [], onSend: () => Promise.resolve(true), onEscape: () => false });
    input.setBar({ icon: 'hash', text: t('chat.input.notJoined', { name }), actions: [{ id: 'join', label: t('chat.input.join', { name }), primary: true, run: () => join() }] });
  }
  function goneState(key, box) {
    if (mode === 'state' && stateKey === key) return false;
    dropRoom();
    token++;
    mode = 'state';
    stateKey = key;
    showRoom(false);
    emptyBox({ icon: 'leave', ...box });
    return true;
  }
  function goneConversation(name, { focus = true } = {}) {
    const label = name || (V.room ? H.roomName(V.room) : '');
    const drawn = goneState(`goneRoom|${label}|${getLocale()}`, { title: label ? t('chat.gone.conversationTitle', { name: label }) : t('chat.errors.goneConversation'), body: WEB ? t('chat.gone.webConversationBody') : t('chat.gone.conversationBody'),
      actions: [{ id: 'gone-ok', label: t('common.actions.ok'), primary: true, run: () => H.goneOk() }]
    });
    if (drawn && focus) empty.querySelector('button')?.focus();
  }
  function goneWorkspace(name) {
    goneState(`gone|${name}|${getLocale()}`, { title: t('chat.gone.workspaceTitle', { workspace: name }), body: WEB ? t('chat.gone.webWorkspaceBody') : t('chat.gone.workspaceBody'),
      actions: [{ id: 'gone-ok', label: t('common.actions.ok'), primary: true, run: () => H.goneWorkspaceOk() }]
    });
  }
  function setBanner(b) { // It shows over a state too, where its Start over is the way back (contract 3.6).
    const key = b ? `${b.icon}|${b.text}|${b.action ? b.action.label : ''}` : null;
    if (key === bannerKey) return;
    bannerKey = key;
    banner.textContent = '';
    banner.hidden = !b || mode === null;
    if (!b) return;
    banner.append(svg(b.icon || 'info'), h('span', { class: 'ch-banner-text', text: b.text }));
    if (b.action) banner.append(h('button', { type: 'button', class: 'link-btn', 'data-ch-banner': '', text: b.action.label, onClick: () => b.action.run() }));
  }
  const redrawKeep = () => { render({ position: 'keep' }); renderThread({ position: 'keep' }); };
  function stateChanged() {
    if (mode !== 'room') return;
    updateBars();
    const caps = [...H.caps()].sort().join(',');
    if (caps !== drawnCaps) {
      drawnCaps = caps;
      for (const i of inputs()) i.refreshCaps();
      redrawKeep();
    }
    const connection = H.state()?.connection || null;
    if (connection === drawnConnection) return;
    drawnConnection = connection;
    if (V.pending.length) redrawKeep();
  }
  function renderHead() {
    head.textContent = '';
    const room = V.room;
    if (!room) return;
    const name = H.roomName(room);
    const dm = room.kind === 'dm';
    const ic = h('span', { class: 'ch-head-ic', 'aria-hidden': 'true' });
    if (dm) ic.append(memberAv((room.participants || []).filter((id) => id !== H.me())[0] || H.me(), 'ch-av-24', false));
    else ic.append(svg(room.archived ? 'archive' : room.visibility === 'private' ? 'lock' : 'hash'));
    const row = titleRow(ic, name);
    if (room.muted) row.append(h('span', { class: 'ch-head-muted', role: 'img', 'aria-label': t('chat.sidebar.rowMuted', { name }), title: t('chat.sidebar.rowMuted', { name }) }, svg('mute')));
    const meta = dm ? t('chat.head.direct', { host: H.state()?.host || '' }) : [t('chat.head.members', { count: room.members || 0 }), room.agents > 0 ? t('chat.head.agents', { count: room.agents }) : '', room.visibility === 'private' ? t('chat.head.private') : ''].filter(Boolean).join(' · ');
    const actions = h('div', { class: 'ch-actions' });
    if (!dm || (room.participants || []).length > 2) {
      const label = `${t('chat.head.membersButton')}, ${t('chat.head.members', { count: room.members || 0 })}`;
      actions.append(h('button', { type: 'button', class: 'tbtn ch-members-btn', 'data-ch': 'members', title: t('chat.head.membersButton'), 'aria-label': label }, svg('people'), h('span', { class: 'ch-members-n', text: String(room.members || 0) })));
    }
    actions.append(h('button', { type: 'button', class: 'icon-btn sm', 'data-ch': 'more', 'aria-haspopup': 'menu', 'aria-label': t('chat.head.more'), title: t('chat.head.more') }, svg('more')));
    head.append(titlesEl(row, meta), actions);
    log.setAttribute('aria-label', t('chat.log.label', { name }));
  }
  function moreMenu(anchor) {
    const room = V.room;
    if (!room) return;
    const name = H.roomName(room);
    const extra = H.roomItems ? H.roomItems(room) : { top: [], bottom: [] };
    const items = [...extra.top, { separator: true }];
    if ((room.unread || 0) > 0 || (room.mentions || 0) > 0) items.push({ icon: 'check', label: t('chat.head.markRead'), shortcut: 'Shift+Esc', action: () => markRead() });
    items.push(room.muted ? { icon: 'bell', label: t('chat.head.unmute'), action: () => mute(false, name) } : { icon: 'mute', label: t('chat.head.mute'), action: () => mute(true, name) });
    if (extra.bottom.length) items.push({ separator: true }, ...extra.bottom);
    showMenu(anchor, items, { align: 'right' });
  }
  function mute(on, name) {
    const { ws, c } = V;
    api('chatMute', ws, c, on).then(() => (on ? toast(t('chat.mute.done', { name }), 5000) : toast(t('chat.mute.undone', { name })))).catch(failToast(ws, c));
  }
  const placeholderFor = (room) => (room && room.kind === 'dm' ? t('chat.input.placeholderDirect', { name: H.roomName(room) }) : t('chat.input.placeholderChannel', { name: (room && room.name) || '' }));
  function mentionCandidates() {
    const key = `${V.ws}|${V.c}`;
    if (!memberCache || memberCache.key !== key) {
      const entry = { key, promise: null };
      entry.promise = api('chatRoomMembers', V.ws, V.c).then(
        (r) => ((r && r.members) || []).map((m) => m.member),
        () => { if (memberCache === entry) memberCache = null; return null; }
      );
      memberCache = entry;
    }
    const ws = V.ws;
    if (H.myRole() === 'guest') forgetSeen(ws);
    else if ([...members().values()].some(isAgent) && needsAsk(ws)) {
      refreshSeen(ws).then((seen) => {
        if (!seen || V.ws !== ws) return;
        for (const i of inputs()) i.refreshMembers();
      });
    }
    return memberCache.promise.then((ids) => {
      const dir = members();
      const me = H.me();
      const list = ids ? ids.map((id) => dir.get(id)).filter(Boolean) : [...dir.values()];
      const listFormat = new Intl.ListFormat(getLocale(), { type: 'conjunction' });
      const full = H.myRole() !== 'guest';
      const seenText = (id) => (full ? agentSeenText(seenOf(ws, id), { t, locale: getLocale() }) : '');
      const note = (m) => [agentMentionNote(m, me, { members: dir, t, listFormat }), seenText(m.id)].filter(Boolean).join(' · ') || null;
      return list.filter((m) => m.id !== me && (!m.state || m.state === 'active')).map((m) => (isAgent(m) ? { ...m, note: note(m) } : m));
    });
  }
  function membersChanged() { memberCache = null; for (const i of inputs()) i.refreshMembers(); }
  function recentAuthors() {
    const out = [];
    const me = H.me();
    const msgs = V.events.filter((e) => e.kind === 'message.posted');
    for (let i = msgs.length - 1; i >= Math.max(0, msgs.length - RECENT_MESSAGES); i--) { const a = msgs[i].actor; if (a !== me && !out.includes(a)) out.push(a); }
    return out;
  }
  function barFor(room, { main = true } = {}) {
    if (!room) return null;
    if (H.workspaceStatus && H.workspaceStatus() === 'quarantined') return { icon: 'warning', text: t('chat.input.paused', { workspace: H.workspaceName() }) };
    if (room.kind === 'channel' && room.archived) return { icon: 'archive', text: t('chat.input.archived', { name: room.name || '' }) };
    const closed = closedBar(room, { me: H.me(), members: members(), blocks: H.blocks(), full: H.full ? H.full() : false, collator: new Intl.Collator(getLocale(), { sensitivity: 'base' }), t });
    if (!closed) return null;
    const actions = [];
    if (main) {
      const others = (room.participants || []).filter((id) => id !== H.me());
      if (closed.blocked && H.unblock) actions.push({ id: 'unblock', label: t('chat.block.unblock'), run: () => H.unblock(closed.blocked) });
      else if (closed.startNew) actions.push({ id: 'new-conversation', label: t('chat.input.newConversation'), run: () => H.startDm(others) });
      actions.push({ id: 'remove-from-list', label: t('chat.input.removeFromList'), run: () => H.leaveDm(room) });
    }
    const name = closed.blocked ? displayName(members().get(closed.blocked), t) : '';
    return { icon: 'lock', text: t(`chat.input.${closed.key}`, { name }), actions };
  }
  function updateBars() { if (input && V.room) input.setBar(barFor(V.room)); if (T && T.input) T.input.setBar(threadBar()); }
  function filesFor(ws, c, root) {
    return {
      enabled: () => H.caps().has('files'),
      pick: () => api('chatPickFiles'),
      stage: (source) => api('chatStage', ws, c, root, source),
      unstage: (stage) => api('chatUnstage', stage),
      retry: (stage) => api('chatRetryStage', stage),
      redact: (stage) => api('chatRedactStaged', stage),
      errorText: (code, err) => H.errorText(err && err.code ? err : { code: code || null }),
      maxBytes: () => H.fileLimit()
    };
  }
  function composer(el, ws, c, root, placeholder, onEscape) {
    const target = mountChatInput(el, { placeholder, members: () => mentionCandidates(), recent: () => recentAuthors(), onSend: (wire) => sendMessage(wire, root), onEscape, onDraft: (draft) => api('chatSaveDraft', ws, c, root, draft).catch(() => {}), draftKey: draftSlotKey(ws, c, root), files: filesFor(ws, c, root) });
    if (H.caps().has('files')) api('chatStaged', ws, c, root).then((list) => Array.isArray(list) && target.setStaged(list), () => {});
    return target;
  }
  function applyDraft(target, draft) { // The draft's files first, so the text loads as the draft it is (contract 3.5).
    if ((Array.isArray(draft.attachments) && draft.attachments.length) || draft.expired) target.setDraftFiles(draft.attachments || [], draft.expired);
    target.setParts(toParts(draft.text, draft.mentions));
  }
  function mountComposer() {
    if (input) input.dispose();
    compose.textContent = '';
    input = composer(compose, V.ws, V.c, null, placeholderFor(V.room), () => (focusLog(), true));
    updateBars();
  }
  function sendMessage(wire, root) {
    const { ws, c } = V;
    const body = { text: wire.text, mentions: wire.mentions, root };
    if (wire.attachments && wire.attachments.length) body.attachments = wire.attachments;
    return api('chatSend', ws, c, body).then(
      (res) => {
        const p = res && res.pending;
        if (p) watchSilentAgents(ws, p.local, wire.mentions);
        if (!p || V.ws !== ws || V.c !== c || V.pending.some((x) => x.local === p.local)) return true;
        V.pending = [...V.pending, p];
        render({ position: root ? 'keep' : 'bottom' });
        if (T && root === T.root) renderThread({ position: 'bottom' });
        return true;
      },
      (err) => { if (H.goneError(err, ws, c)) return true; toast(H.errorText(err), 5000); throw err; }
    );
  }
  const silentWatch = new Map();
  function watchSilentAgents(ws, local, mentions) {
    if (H.myRole() === 'guest') return;
    const dir = members();
    const agents = [...new Set((mentions || []).map((m) => m && m.actor))].filter((id) => isAgent(dir.get(id)));
    if (!agents.length) return;
    if ([...V.sentLocal.values()].includes(local)) noteSilentAgents(ws, agents); else silentWatch.set(local, { ws, agents });
  }
  function noteSilentAgents(ws, agents) {
    refreshSeen(ws, { fresh: true }).then((seen) => {
      if (V.ws !== ws || H.myRole() === 'guest') return;
      const silent = seen ? agents.find((id) => seen.has(id) && seen.get(id) === null) : null;
      if (silent) return toast(t('chat.agents.notConnectedSent', { name: displayName(members().get(silent), t) }), 6000);
      const run = agents.map((id) => runOf(ws, id)).find((r) => r && ['stopped', 'refused', 'error', 'changed'].includes(r.phase));
      if (run) toast(t(run.phase === 'refused' ? 'chat.agents.refusedHereSent' : 'chat.agents.stoppedHereSent', { name: displayName(members().get(run.agent), t) }), 6000);
    });
  }
  const go = (li) => { if (!li) return; li.focus({ preventScroll: true }); li.scrollIntoView({ block: 'nearest' }); };
  function focusLog() {
    const li = log.querySelector('li.ch-msg[tabindex="0"]') || [...log.querySelectorAll('li.ch-msg')].pop();
    if (li) go(li); else scroll.focus({ preventScroll: true });
  }
  async function open(ws, c, { at = null, focus = false } = {}) {
    const my = ++token;
    const keepScroll = V.c === c && V.ws === ws && mode === 'room' && at == null ? scroll.scrollTop : null;
    dropRoom();
    mode = 'room';
    stateKey = null;
    Object.assign(V, { ws, c, room: H.room(c), opening: true });
    drawnConnection = H.state()?.connection || null;
    drawnCaps = [...H.caps()].sort().join(',');
    showRoom(true);
    renderHead();
    renderOlder();
    mountComposer();
    if (focus) input.focus();
    let rv;
    try {
      rv = await api('chatOpen', ws, c, at != null ? { at } : {});
    } catch (err) {
      if (my !== token) return;
      V.opening = false;
      if (H.goneError(err, ws, c)) return;
      V.openError = err;
      renderOlder();
      return;
    }
    if (my !== token) return;
    V.opening = false;
    V.room = rv.room;
    H.roomOpened(rv.room);
    V.events = (rv.events || []).slice().sort(bySeq);
    Object.assign(V, { lo: rv.lo, hi: rv.hi, floor: rv.room.floor || 1, hasOlder: Boolean(rv.hasOlder), readAtOpen: rv.readAtOpen });
    V.readBest = V.readSent = rv.room.read || 0;
    V.at = rv.at;
    V.complete = rv.complete !== false;
    V.pending = rv.pending || [];
    V.loaded = V.events.length > 0 || rv.hi !== null;
    renderHead();
    if (input) { input.setPlaceholder(placeholderFor(V.room)); if (rv.draft && !input.parts().length) applyDraft(input, rv.draft); }
    updateBars();
    if (!V.loaded) return renderOlder();
    render({ position: at != null ? 'at' : keepScroll !== null ? 'restore' : 'open', restore: keepScroll });
  }
  function merge(events) {
    const map = new Map(V.events.map((e) => [e.seq, e]));
    for (const e of events) if (e && Number.isSafeInteger(e.seq)) map.set(e.seq, e);
    V.events = [...map.values()].sort(bySeq);
  }
  function patchEvents(fn) {
    let changed = false;
    V.events = V.events.map((e) => { const next = fn(e); if (next !== e) changed = true; return next; });
    return changed;
  }
  function patchThread(fn) {
    let changed = false;
    for (const [seq, e] of T.ev) {
      const next = fn(e);
      if (next === e) continue;
      T.ev.set(seq, next);
      changed = true;
    }
    return changed;
  }
  const inThread = (e) => Boolean(T) && e && e.kind === 'message.posted' && (e.id === T.root || e.root === T.root);
  const threadReplies = () => (T ? [...T.ev.values()].filter((e) => e.kind === 'message.posted' && e.root === T.root).length : 0);
  const threadAtEnd = () => tScroll.scrollHeight - tScroll.scrollTop - tScroll.clientHeight < STICK_PX;
  const followLog = () => render({ position: atBottom() ? 'bottom' : 'keep' });
  const followThread = () => T && renderThread({ position: threadAtEnd() ? 'bottom' : 'keep' });
  function onEvent(p) {
    if (mode !== 'room' || p.ws !== V.ws || p.conversation !== V.c) return;
    if (p.kind === 'updated') {
      // Cached messages changed their reactions or link cards (contract 4.4), which also settles a reaction put in first.
      const list = (Array.isArray(p.events) ? p.events : []).filter((e) => e && Number.isSafeInteger(e.seq));
      const bySeqMap = new Map(list.map((e) => [e.seq, e]));
      const changed = patchEvents((e) => (bySeqMap.has(e.seq) ? { ...e, ...bySeqMap.get(e.seq) } : e));
      for (const e of list) optimistic.delete(e.id);
      if (changed) followLog();
      if (T) {
        let mine = false;
        for (const e of list) {
          const old = T.ev.get(e.seq);
          if (!old) continue;
          T.ev.set(e.seq, { ...old, ...e });
          mine = true;
        }
        if (mine) followThread();
      }
      return;
    }
    if (p.kind === 'staged') {
      const root = p.root || null;
      const target = root ? (T && T.root === root ? T.input : null) : input;
      if (target) target.setStaged(Array.isArray(p.staged) ? p.staged : []);
      return;
    }
    if (p.kind === 'events') {
      const wasLoaded = V.loaded;
      const stick = !wasLoaded || atBottom();
      const hiBefore = V.hi || 0;
      const list = Array.isArray(p.events) ? p.events : [];
      if (p.replace) {
        V.events = list.slice().sort(bySeq);
        V.hasOlder = p.lo !== null && p.lo > (p.floor || 1);
        if (V.older === 'failed') V.older = 'idle';
      } else merge(list);
      V.lo = V.events.length ? V.events[0].seq : p.lo;
      V.hi = p.hi;
      let floored = false;
      if (p.replace) V.floor = p.floor || 1; else floored = applyFloor(p.floor);
      if (p.replace || list.some((e) => e.kind === 'member.joined' || e.kind === 'member.left')) membersChanged();
      V.room = { ...V.room, head: p.head, floor: p.floor };
      V.loaded = true;
      V.opening = false;
      // A reply shows only in its thread: it neither fades in nor counts toward Latest in the log (issue #376).
      const arrivals = wasLoaded && !p.replace ? list.filter((e) => e.kind === 'message.posted' && !e.root && e.seq > hiBefore) : [];
      render({ position: !wasLoaded || p.replace ? 'open' : stick ? 'bottom' : 'keep', arrivals });
      if (T) {
        const mine = list.filter(inThread);
        if (p.replace) {
          T.ev = new Map(mine.map((e) => [e.seq, e]));
          renderThread({ position: 'keep' });
          loadThread();
        } else if (mine.length || floored) {
          const end = threadAtEnd();
          for (const e of mine) T.ev.set(e.seq, e);
          renderThread({ position: end ? 'bottom' : 'keep' });
        }
      }
      return;
    }
    if (p.kind === 'redacted') {
      const ids = new Set(Array.isArray(p.ids) ? p.ids : []);
      const gone = (e) => ({ ...e, text: null, mentions: [], redacted: true });
      if (patchEvents((e) => (!ids.has(e.id) || e.redacted ? e : gone(e)))) render({ position: 'keep' });
      if (T) {
        const mine = patchThread((e) => (!ids.has(e.id) || e.redacted ? e : gone(e)));
        if (ids.has(T.root) && !threadReplies() && !V.pending.some((x) => x.root === T.root)) closeThread(); else if (mine) renderThread({ position: 'keep' });
      }
      return;
    }
    if (p.kind === 'pending') {
      const known = new Set(V.pending.map((x) => x.local));
      V.pending = Array.isArray(p.pending) ? p.pending : [];
      const added = V.pending.filter((x) => !known.has(x.local));
      render({ position: added.some((x) => !x.root) ? 'bottom' : 'keep' });
      if (T) renderThread({ position: added.some((x) => x.root === T.root) ? 'bottom' : 'keep' });
      return;
    }
    if (p.kind === 'sent') {
      if (p.messageId && p.local) {
        V.sentLocal.set(p.messageId, p.local);
        const watched = silentWatch.get(p.local);
        if (watched) { silentWatch.delete(p.local); noteSilentAgents(watched.ws, watched.agents); }
        const item = V.pending.find((x) => x.local === p.local);
        if (item && Number.isSafeInteger(p.seq) && !V.events.some((e) => e.seq === p.seq || e.id === p.messageId)) {
          const ev = { seq: p.seq, id: p.messageId, kind: 'message.posted', actor: H.me(), at: Date.now(), root: item.root || null, text: item.text, mentions: item.mentions || [], attachments: item.attachments || [], previews: [], reactions: [], redacted: false, data: {} };
          merge([ev]);
          if (inThread(ev)) T.ev.set(ev.seq, ev);
        }
      }
      followLog();
      followThread();
    }
  }
  function roomChanged(room, { directory = false } = {}) {
    if (mode !== 'room' || !room || room.id !== V.c) return;
    // Marked unread, here or on another device (contract 3.2): main moved the read position back and holds the reads.
    const marked = Number.isSafeInteger(room.readMark) && room.readMark > ((V.room && V.room.readMark) || 0) && Number.isSafeInteger(room.read);
    const archived = Boolean(room.archived) !== Boolean(V.room && V.room.archived);
    V.room = { ...V.room, ...room };
    if (marked) { clearTimeout(V.readTimer); V.readBest = V.readSent = V.readAtOpen = room.read; V.seen.clear(); }
    const floored = applyFloor(room.floor);
    renderHead();
    if (directory) membersChanged();
    if (input) input.setPlaceholder(placeholderFor(V.room));
    updateBars();
    if (T) renderThreadHead();
    if ((directory || floored || marked || archived) && V.loaded) redrawKeep(); else updateJumps();
  }
  function applyFloor(floor) {
    if (!Number.isSafeInteger(floor) || floor <= V.floor) return false;
    V.floor = floor;
    V.events = V.events.filter((e) => e.seq >= floor);
    V.lo = V.events.length ? V.events[0].seq : V.lo === null ? null : Math.max(V.lo, floor);
    if (V.lo === null || V.lo <= floor) V.hasOlder = false;
    for (const seq of [...V.visible]) if (seq < floor) V.visible.delete(seq);
    if (T) {
      const root = threadRoot();
      if (root && root.seq < floor) T.expired = true;
      for (const seq of [...T.ev.keys()]) if (seq < floor) T.ev.delete(seq);
    }
    return true;
  }
  const atBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < STICK_PX;
  function introOf() {
    const first = V.events.find((e) => e.kind === 'channel.created' || e.kind === 'dm.started');
    const room = V.room || {};
    const s = H.state() || {};
    const people = room.kind === 'dm' ? (room.participants || []).filter((id) => id !== H.me()) : [];
    return { actor: first ? first.actor : null, at: first ? first.at : null, people, look: [H.roomName(room), room.kind || '', room.visibility || '', room.archived ? 'archived' : '', (s.operator && s.operator.name) || '', s.host || '', H.workspaceName()] };
  }
  function lookOf(row) {
    switch (row.pending) {
      case 'queued': {
        if (row.reason === 'lookup') return 'sending';
        const connection = H.state()?.connection;
        return (row.nextAt || 0) > 0 || (connection && connection !== 'online') ? 'waiting' : 'sending';
      }
      case 'waiting': return 'turn';
      case 'held': return row.reason === 'unknown' ? 'unknown' : 'stale';
      case 'failed': return 'failed';
      default: return 'sending';
    }
  }
  function withLooks(rows) { // The connection changes a pending row's look, and the server's capabilities a message's tools (contract 5.2).
    const caps = [...H.caps()].sort().join(',');
    for (const r of rows) { if (r.pending) r.sig += `\u0001${lookOf(r)}`; if (r.type === 'msg') r.sig += `\u0001${caps}`; }
    return rows;
  }
  function render({ position = 'keep', arrivals = [], restore = null } = {}) {
    if (mode !== 'room' || !V.loaded) return;
    const heightBefore = scroll.scrollHeight;
    const topBefore = scroll.scrollTop;
    const rows = withLooks(timeline(V.events, { me: H.me(), members: members(), readAtOpen: V.readAtOpen, pending: V.pending, floor: V.floor, hasOlder: V.hasOlder, blocked: H.blocks(), intro: introOf(), now: Date.now(), sentLocal: V.sentLocal, seen: V.seen }));
    V.rows = new Map(rows.map((r) => [r.key, r]));
    V.threads = newReplies(V.events, { me: H.me(), readAtOpen: V.readAtOpen, seen: V.seen });
    V.nodes = reconcile(log, V.nodes, rows, { observe: true, fresh: new Set(arrivals.map((e) => e.id)), focusKey: V.focusKey, thread: false });
    for (const seq of [...V.visible]) if (seq ? !log.querySelector(`li[data-seq="${seq}"]`) : !log.querySelector('li[data-top]')) V.visible.delete(seq);
    renderOlder();
    if (position === 'open') positionOpen();
    else if (position === 'at') positionAt();
    else if (position === 'bottom') toBottom(false);
    else if (position === 'anchor') scroll.scrollTop = topBefore + (scroll.scrollHeight - heightBefore);
    else if (position === 'restore' && restore !== null) scroll.scrollTop = restore;
    if (arrivals.length) {
      const others = arrivals.filter((e) => e.actor !== H.me());
      if (position === 'keep' && others.length) V.unseen += others.length;
      announceArrivals(others);
    }
    updateJumps();
    considerRead();
    maybeOlder();
  }
  function reconcile(list, old, rows, { observe = false, fresh = new Set(), focusKey = null, thread: threaded = false } = {}) {
    const active = document.activeElement;
    const focused = active && list.contains(active) ? active.closest('li')?.dataset.key : null;
    const control = focused && active !== active.closest('li') ? controlKey(active) : null;
    const next = new Map();
    for (const row of rows) {
      let li = old.get(row.key);
      if (!li || li.dataset.sig !== row.sig) {
        li = build(row, { thread: threaded });
        li.dataset.key = row.key;
        li.dataset.sig = row.sig;
        if (fresh.has(row.id) && !reduced()) li.classList.add('is-arriving');
        if (observe && (li.dataset.seq || li.dataset.top !== undefined)) io.observe(li);
      }
      next.set(row.key, li);
    }
    let cursor = list.firstChild;
    for (const li of next.values()) { if (li === cursor) cursor = cursor.nextSibling; else list.insertBefore(li, cursor); }
    for (const [key, li] of old) {
      if (next.get(key) === li) continue;
      if (observe) io.unobserve(li);
      li.remove();
    }
    const msgs = [...list.querySelectorAll('li.ch-msg')];
    rove(list, (focused && next.get(focused)) || (focusKey && next.get(focusKey)) || msgs[msgs.length - 1] || null);
    const now = focused && next.get(focused);
    if (now && !now.contains(document.activeElement)) ((control ? now.querySelector(control) : null) || now).focus({ preventScroll: true });
    return next;
  }
  function rove(list, keep) {
    for (const li of list.querySelectorAll('li.ch-msg')) {
      const on = li === keep;
      li.tabIndex = on ? 0 : -1;
      for (const b of li.querySelectorAll('[data-roving]')) b.tabIndex = on ? 0 : -1;
    }
  }
  function controlKey(el) {
    const c = el.closest('[data-ch-tool], [data-emoji], .ch-react-add, [data-file], .ch-card-title, .ch-card-x, .ch-replies');
    if (!c) return null;
    if (c.dataset.chTool) return `[data-ch-tool="${CSS.escape(c.dataset.chTool)}"]`;
    if (c.dataset.emoji) return `.ch-react[data-emoji="${CSS.escape(c.dataset.emoji)}"]`;
    if (c.classList.contains('ch-react-add')) return '.ch-react-add';
    if (c.dataset.file) return `[data-file="${CSS.escape(c.dataset.file)}"]${c.classList.contains('ch-file') ? ` .${[...el.classList].find((x) => x.startsWith('ch-file-')) || 'ch-file-main'}` : ''}`;
    if (c.classList.contains('ch-card-title')) return '.ch-card-title';
    if (c.classList.contains('ch-card-x')) return '.ch-card-x';
    return '.ch-replies';
  }
  const separator = (props, label, text = label) => h('li', { ...props, role: 'separator', 'aria-label': label }, h('span', { text }));
  function build(row, ctx) {
    switch (row.type) {
      case 'day': return separator({ class: 'ch-day' }, groupLabel(row.at));
      case 'new': return separator({ class: 'ch-new' }, t('chat.log.newLabel'), t('chat.log.new'));
      case 'floor': {
        const days = H.state()?.retention?.contentDays;
        return h('li', { class: 'ch-floor', 'data-top': '' }, days ? h('span', { text: t('chat.log.retentionFloor', { count: days }) }) : null);
      }
      case 'tdiv': return separator({ class: 'ch-day ch-thread-div' }, t('chat.log.replies', { count: row.count }));
      case 'intro': return buildIntro(row);
      case 'sys': return buildSys(row);
      case 'thread': return buildThreadRow(row);
      default: return buildMessage(row, ctx);
    }
  }
  function buildThreadRow(row) {
    const li = h('li', { class: 'ch-msg is-thread-row', tabindex: '-1' });
    li.dataset.thread = row.root;
    li.append(h('span', { class: 'ch-thread-row-ic', 'aria-hidden': 'true' }, svg(row.gone ? 'info' : 'thread')), h('div', { class: 'ch-body' }, h('div', { class: 'ch-removed' }, h('span', { text: row.gone ? t('chat.log.rootGone') : t('chat.log.rootEarlier') })), repliesEl(row)));
    return li;
  }
  function buildIntro(row) {
    const room = V.room || {};
    const li = h('li', { class: 'ch-intro', 'data-top': '' });
    const name = H.roomName(room);
    const ic = h('span', { class: 'ch-intro-ic', 'aria-hidden': 'true' });
    if (room.kind === 'dm') {
      const others = (room.participants || []).filter((id) => id !== H.me()).slice(0, 3);
      for (const id of others.length ? others : [H.me()]) ic.append(memberAv(id, 'ch-av-40'));
      li.append(ic, h('h2', { class: 'ch-intro-title', text: t('chat.log.startDirect', { names: name }) }), h('p', { class: 'ch-intro-line', text: t('chat.log.hostNote', { host: H.state()?.host || '' }) }));
      return li;
    }
    const archived = Boolean(room.archived); // An archived channel says so in place of who can join it, as the bar under the log does (RUK-311).
    const priv = room.visibility === 'private';
    ic.append(svg(archived ? 'archive' : priv ? 'lock' : 'hash'));
    li.append(ic, h('h2', { class: 'ch-intro-title', text: t(archived ? 'chat.log.startArchived' : 'chat.log.startChannel', { name }) }));
    const intro = row.intro;
    const lines = [];
    if (intro && intro.actor) lines.push(t('chat.log.startChannelBy', { name: nameOf(intro.actor), date: dayOf(intro.at) }));
    const s = H.state() || {};
    const host = (s.operator && s.operator.name) || s.host || '';
    if (archived) lines.push(priv ? t('chat.log.startArchivedPrivate', { host }) : t('chat.log.startArchivedRead'));
    else lines.push(priv ? t('chat.log.startPrivate', { host }) : t('chat.log.startPublic', { workspace: H.workspaceName() }));
    li.append(h('p', { class: 'ch-intro-line', text: lines.join(' ') }));
    return li;
  }
  const SYS_ICONS = { created: 'hash', renamed: 'edit', archived: 'archive', joined: 'person', added: 'person', left: 'leave', removedBy: 'leave', dmStarted: 'chat' };
  function sysText(row) {
    const actor = nameOf(row.actor);
    const member = row.member ? nameOf(row.member) : actor;
    switch (row.sys) {
      case 'created': return t('chat.sys.created', { actor, name: row.name || '' });
      case 'renamed': return t('chat.sys.renamed', { actor, name: row.name || '' });
      case 'archived': return t('chat.sys.archived', { actor });
      case 'joined': return t('chat.sys.joined', { name: member });
      case 'added': return t('chat.sys.added', { actor, name: member });
      case 'left': return t('chat.sys.left', { name: member });
      case 'removedBy': return t('chat.sys.removedBy', { actor, name: member });
      default: return t('chat.sys.dmStarted', { actor });
    }
  }
  const buildSys = (row) => h('li', { class: 'ch-sys', 'data-id': row.id }, h('span', { class: 'ch-sys-ic', 'aria-hidden': 'true' }, svg(SYS_ICONS[row.sys] || 'info')), h('span', { class: 'ch-sys-text', text: sysText(row) }), timeEl(row.at, 'ch-time'));
  const viewUrl = (ws, c) => (file) => api('chatFile', ws, c, file.id, 'view');
  function fileAction(ws, c, file, action, card) {
    const run = () => api('chatFile', ws, c, file.id, action);
    return busyCard(card, run).then((res) => { if (action === 'save' && res === true) toast(t('chat.files.saved', { name: file.name || '' })); }, failToast(ws, c));
  }
  function filesOf(row) {
    const { ws, c } = V;
    return filesEl(row.attachments, { pending: Boolean(row.pending), url: viewUrl(ws, c),
      onView: (images, i) => openViewer(images, i, { url: viewUrl(ws, c), onOpen: (f) => fileAction(ws, c, f, 'open', null), onSave: (f) => fileAction(ws, c, f, 'save', null) }),
      onOpen: (f, card) => fileAction(ws, c, f, 'open', card), onSave: (f, card) => fileAction(ws, c, f, 'save', card) });
  }
  function cardsOf(row) {
    const { ws, c } = V;
    const own = (row.actor === H.me() || sponsorsAuthor(row, H.me(), members())) && !row.pending && Boolean(row.id);
    return cardsEl(row.previews, { canRemove: own, url: viewUrl(ws, c),
      onRemove: (url, card) => { card.hidden = true; api('chatRemovePreview', ws, c, row.id, url).catch((err) => { card.hidden = false; failToast(ws, c)(err); }); }
    });
  }
  function reactionsNow(id) {
    const e = V.events.find((x) => x.id === id) || (T ? [...T.ev.values()].find((x) => x.id === id) : null);
    return e ? e.reactions || [] : [];
  }
  function patchReactions(id, reactions) {
    const patch = (e) => (e.id === id ? { ...e, reactions } : e);
    const hit = patchEvents(patch);
    const threadHit = Boolean(T) && patchThread(patch);
    if (hit) followLog();
    if (threadHit) renderThread({ position: 'keep' });
  }
  function react(id, emoji, on) {
    if (!id || !H.caps().has('reactions')) return;
    const { ws, c } = V;
    const before = reactionsNow(id);
    if (!optimistic.has(id)) optimistic.set(id, before);
    patchReactions(id, applyReaction(before, emoji, H.me(), on));
    api('chatReact', ws, c, id, emoji, on).catch((err) => {
      if (V.ws !== ws || V.c !== c) return;
      const was = optimistic.get(id);
      optimistic.delete(id);
      if (was) patchReactions(id, was);
      failToast(ws, c)(err);
    });
  }
  function reactPicker(id, anchor) {
    if (!id || !H.caps().has('reactions')) return;
    const li = anchor.closest('li.ch-msg');
    if (li) li.classList.add('has-popup');
    openEmojiPicker({ anchor, label: t('chat.react.picker'), onClose: () => li && li.classList.remove('has-popup'), onPick: (char) => react(id, char, !reacted(reactionsNow(id), char, H.me())) });
  }
  const reactionsOf = (row) => reactionsEl(row.reactions, { me: H.me(), members: members(), canAdd: true, onToggle: (emoji, on) => react(row.id, emoji, on), onAdd: (button) => reactPicker(row.id, button) });
  async function markUnread(row) {
    const { ws, c } = V;
    let res;
    try { res = await api('chatMarkUnread', ws, c, row.id); } catch (err) { failToast(ws, c)(err); return; }
    if (mode !== 'room' || V.ws !== ws || V.c !== c) return;
    V.paused = true;
    clearTimeout(V.readTimer);
    V.readBest = V.readSent = V.readAtOpen = res && Number.isSafeInteger(res.read) ? res.read : Math.max(0, (row.seq || 1) - 1);
    V.seen.clear();
    render({ position: 'keep' });
    toast(t('chat.msg.markedUnread'));
  }
  function repliesEl(row) {
    const r = row.replies;
    const count = r.count ? t(r.hasNew ? 'chat.log.repliesUnread' : 'chat.log.replies', { count: r.count }) : '';
    const unsent = r.unsent ? t('chat.log.repliesUnsent', { count: r.unsent }) : '';
    const last = r.count && Number.isFinite(r.lastAt) ? t('chat.log.lastReply', { time: listTime(r.lastAt) }) : '';
    const cls = ['ch-replies', r.hasNew && 'has-new', r.failed && 'has-failed'].filter(Boolean).join(' ');
    const btn = h('button', { type: 'button', class: cls, 'data-ch': 'thread', 'data-root': row.id || row.root, 'data-roving': '', tabindex: '-1', 'aria-label': [count, unsent, last].filter(Boolean).join(', ') });
    if (r.actors.length) btn.append(h('span', { class: 'ch-replies-av', 'aria-hidden': 'true' }, r.actors.map((id) => memberAv(id, 'ch-av-16'))));
    if (r.hasNew) btn.append(h('i', { class: 'ch-replies-dot', 'aria-hidden': 'true' }));
    const parts = [];
    if (count) parts.push(h('span', { class: 'ch-replies-n', text: t('chat.log.replies', { count: r.count }) }));
    if (unsent) parts.push(h('span', { class: 'ch-replies-unsent' }, r.failed ? svg('warning') : null, h('span', { text: unsent })));
    if (last) parts.push(h('span', { class: 'ch-replies-at', text: last }));
    parts.forEach((part, i) => { if (i) btn.append(h('span', { class: 'ch-replies-sep', 'aria-hidden': 'true', text: '·' })); btn.append(part); });
    return btn;
  }
  function reasonText(reason) {
    switch (reason) {
      case 'conflict': return t('chat.errors.operationConflict');
      case 'archived': return V.room && V.room.kind === 'dm' ? t('chat.input.closedBlocked') : t('chat.errors.archived');
      case 'quota': return H.errorText({ code: 'quota' });
      case 'mentions': return t('chat.errors.mentions');
      case 'root_removed': return t('chat.errors.rootRemoved');
      case 'no_access': return t('chat.errors.goneConversation');
      case 'files': return t('chat.errors.filesUnavailable');
      default: return t('chat.errors.invalid');
    }
  }
  function stateLine(row) {
    const look = lookOf(row);
    const line = h('div', { class: `ch-state is-${look}` });
    const say = (text) => h('span', { class: 'ch-state-text', text });
    const act = (id, label) => h('button', { type: 'button', class: 'link-btn', 'data-ch-act': id, 'data-local': row.local, text: label });
    const discard = () => act('discard', t('chat.msg.discard'));
    switch (look) {
      case 'waiting': {
        const later = (row.nextAt || 0) > Date.now() ? ` · ${t('chat.msg.retryAt', { time: clockTime(row.nextAt) })}` : '';
        line.append(svg('clock'), say(`${t('chat.msg.waiting')}${later}`));
        break;
      }
      case 'turn': line.append(svg('clock'), say(t('chat.msg.waitingTurn'))); break;
      case 'stale': line.append(svg('warning'), say(t('chat.msg.staleGrant')), act('send', t('chat.msg.send')), discard()); break;
      case 'unknown': line.append(svg('warning'), say(t('chat.msg.unknown')), act('send-again', t('chat.msg.sendAgain')), discard()); break;
      case 'failed':
        line.append(svg('warning'), say(t('chat.msg.failed', { reason: reasonText(row.reason) })));
        if (row.reason === 'quota') line.append(act('retry', t('chat.msg.retry')));
        if (row.reason === 'mentions') line.append(act('without-mentions', t('chat.msg.sendWithoutMentions')));
        if (['conflict', 'archived', 'files', 'root_removed'].includes(row.reason) && row.text) line.append(act('copy', t('chat.msg.copy')));
        line.append(discard());
        break;
      default: line.append(h('span', { class: 'spinner', 'aria-hidden': 'true' }), say(t('chat.msg.sending')));
    }
    return line;
  }
  function menuItems(row, threaded) {
    if (row.pending || !row.id) return [];
    const items = [];
    const root = row.root || row.id;
    if (!threaded && (!row.removed || (row.replies && (row.replies.count || row.replies.unsent)))) items.push({ icon: 'thread', label: t('chat.msg.reply'), action: () => openThread(root) });
    if (!row.removed && row.text) items.push({ icon: 'copy', label: t('chat.msg.copy'), action: () => copyText(row.text) });
    if (!row.removed && H.caps().has('unread')) items.push({ icon: 'markUnread', label: t('chat.msg.markUnread'), action: () => markUnread(row) });
    if (!row.removed && H.startDm && canMessageAuthor(row, { me: H.me(), myRole: H.myRole(), members: members(), blocks: H.blocks() })) items.push({ icon: 'chat', label: t('chat.msg.messageAuthor', { name: nameOf(row.actor) }), action: () => H.startDm([row.actor]) });
    if (H.canBlock && H.canBlock() && canBlockAuthor(row, { me: H.me(), members: members(), blocks: H.blocks() })) items.push({ separator: true }, { icon: 'ban', label: t('chat.head.block', { name: nameOf(row.actor) }), action: () => H.block(row.actor) });
    if (canRemove(row, H.me(), V.room, members())) items.push({ separator: true }, { icon: 'trash', label: t('chat.msg.remove'), danger: true, action: () => removeMessage(row) });
    return items;
  }
  function toolsEl(row, threaded) {
    if (row.pending || row.removed || !row.id) return null;
    const tool = (id, icon, label, popup) => h('button', { type: 'button', class: 'ch-tool', 'data-ch-tool': id, 'data-roving': '', tabindex: '-1', 'aria-label': label, title: label, 'aria-haspopup': popup }, svg(icon));
    const bar = h('div', { class: 'ch-tools', role: 'toolbar', 'aria-label': t('chat.msg.actions') });
    if (H.caps().has('reactions') && (row.reactions || []).length < 20) bar.append(tool('react', 'smilePlus', t('chat.react.add'), 'dialog'));
    if (!threaded) bar.append(tool('reply', 'thread', t('chat.msg.reply')));
    bar.append(tool('menu', 'more', t('chat.msg.more'), 'menu'));
    return bar;
  }
  function buildMessage(row, ctx = {}) {
    const threaded = Boolean(ctx.thread);
    const author = row.author;
    const name = displayName(author, t);
    const cls = ['ch-msg', row.head ? 'is-head' : 'is-cont', row.removed && 'is-removed', row.mentionsMe && 'mentions-me', row.pending && 'is-pending', (row.pending === 'held' || row.pending === 'failed') && 'is-failed'].filter(Boolean).join(' ');
    const li = h('li', { class: cls, tabindex: '-1' });
    if (row.seq != null) li.dataset.seq = String(row.seq);
    if (row.id) li.dataset.id = row.id;
    if (row.local) li.dataset.local = row.local;
    if (row.root) li.dataset.root = row.root;
    if (row.pending) li.dataset.state = row.pending;
    li.append(row.head ? avatarEl(row.actor, name, { deleted: Boolean(author && author.state === 'deleted'), agent: isAgent(author) }) : timeEl(row.at, 'ch-time is-gutter'));
    const body = h('div', { class: 'ch-body' });
    if (row.head) {
      const tag = memberTag(author, t);
      body.append(h('div', { class: 'ch-line' }, h('span', { class: 'ch-name', text: name }), tag ? h('span', { class: 'ch-tag', text: tag }) : null, timeEl(row.at)));
    } else body.append(h('span', { class: 'ch-vh', text: t('chat.msg.sender', { name, time: hhmm(row.at) }) }));
    if (row.removed) body.append(h('div', { class: 'ch-removed' }, svg('trash'), h('span', { text: t('chat.log.removed') })));
    else {
      if (row.text) body.append(richText(row.text, row.mentions, { me: H.me(), blocked: row.blocked, nameOf }));
      if (row.attachments && row.attachments.length) body.append(filesOf(row));
      const cards = row.previews && row.previews.length ? cardsOf(row) : null;
      if (cards) body.append(cards);
      if (row.reactions && row.reactions.length && !row.pending && H.caps().has('reactions')) body.append(reactionsOf(row));
    }
    if (!threaded && row.replies && (row.replies.count || row.replies.unsent)) body.append(repliesEl(row));
    if (row.pending) body.append(stateLine(row));
    if (row.mentionsMe) li.setAttribute('aria-description', t('chat.msg.mentionsYou'));
    li.append(body);
    const tools = toolsEl(row, threaded);
    if (tools) li.prepend(tools);
    return li;
  }
  async function removeMessage(row) {
    const { room, ws, c } = V;
    const first = summaryOf(row.text, row.attachments).split('\n').find((line) => line.trim()) || '';
    const quote = first.length > 120 ? `${first.slice(0, 119).trimEnd()}…` : first;
    const said = [t(row.actor === H.me() ? 'chat.remove.body' : 'chat.remove.bodyOther', { name: roomLabel(room), author: nameOf(row.actor) })];
    if (row.replies && row.replies.count) said.push(t('chat.remove.replies'));
    let close = null;
    const ok = await dialog({
      title: t('chat.remove.title'),
      body: `${quote ? `<p class="ch-remove-quote">${esc(t('chat.remove.quote', { text: quote }))}</p>` : ''}<p>${esc(said.join(' '))}</p>`,
      buttons: [{ label: t('common.actions.cancel'), value: false }, { label: t('chat.remove.confirm'), value: true, danger: true }],
      render: (_, done) => { close = () => done(false); roomDialogs.add(close); }
    });
    roomDialogs.delete(close);
    if (!ok || mode !== 'room' || V.ws !== ws || V.c !== c) return;
    await api('chatRedact', ws, c, row.id).catch(failToast(ws, c));
  }
  async function pendingAction(id, local) { // An unsent message's actions (contract 3.8 "Resend modes"): Send again asks first, because the first may have arrived.
    const p = V.pending.find((x) => x.local === local);
    if (!p) return;
    const { ws, c } = V;
    if (id === 'discard' || id === 'without-mentions') silentWatch.delete(local);
    try {
      if (id === 'discard') {
        await api('chatDiscard', local);
        toast(t('chat.msg.discarded'), { action: { label: t('common.actions.undo'), run: () => restoreDiscarded(p, ws, c) } });
      } else if (id === 'send') await api('chatResend', local, { mode: 'send' });
      else if (id === 'retry') await api('chatResend', local, { mode: 'retry' });
      else if (id === 'without-mentions') await api('chatResend', local, { mode: 'withoutMentions' });
      else if (id === 'copy') copyText(p.text);
      else if (id === 'send-again' && (await confirmDialog(t('chat.msg.sendAgainTitle'), t('chat.msg.sendAgainBody'), t('chat.msg.sendAgain')))) await api('chatResend', local, { mode: 'send' });
    } catch (err) { failToast(ws, c)(err); }
  }
  async function restoreDiscarded(p, ws, c) {
    const parts = toParts(p.text, p.mentions);
    const shown = () => mode === 'room' && V.ws === ws && V.c === c;
    if (!shown()) {
      const root = p.root || null;
      let kept;
      try {
        kept = await api('chatDraft', ws, c, root);
      } catch (_) {
        return; // The room is gone or the session ended: there is no draft left to put it in.
      }
      if (!shown()) {
        const merged = appendToDraft(kept, p.text, p.mentions);
        draftWritten(draftSlotKey(ws, c, root), toParts(merged.text, merged.mentions));
        api('chatSaveDraft', ws, c, root, merged).catch(() => {});
        return;
      }
    }
    if (p.root && (!T || T.root !== p.root)) openThread(p.root);
    const target = p.root ? T && T.input : input;
    if (!target) return;
    const had = target.parts();
    target.setParts(had.length ? [...had, '\n', ...parts] : parts, { dirty: true });
    target.focus();
  }
  function rowOf(li) {
    if (!li) return null;
    if (tLog.contains(li)) return T ? T.rows.get(li.dataset.key) || null : null;
    return V.rows.get(li.dataset.key) || null;
  }
  function messageMenu(li, at = null) {
    const row = rowOf(li);
    if (!row) return false;
    const items = menuItems(row, tLog.contains(li));
    if (!items.length) return false;
    const r = at ? null : li.getBoundingClientRect();
    showMenu(li, items, { at: at || { x: r.left + 48, y: Math.min(r.bottom, r.top + 24) } });
    return true;
  }
  function renderOlder() {
    older.textContent = '';
    const reserve = mode === 'room' && (V.opening || !V.loaded || V.hasOlder || V.older !== 'idle' || V.openError);
    older.className = `ch-older${reserve ? ' is-reserved' : ''}${!V.loaded ? ' is-opening' : ''}`;
    if (V.openError) older.append(h('span', { class: 'ch-older-text', text: H.errorText(V.openError) }), retryBtn({ onClick: () => open(V.ws, V.c) }));
    else if (!V.loaded) older.append(spinner(t('chat.empty.loading')));
    else if (V.older === 'loading') older.append(spinner(t('chat.log.loadingOlder')));
    else if (V.older === 'failed') {
      older.append(h('span', { class: 'ch-older-text', text: t('chat.log.olderFailed') }), retryBtn({ onClick: () => { V.older = 'idle'; loadOlder(); } }));
    }
  }
  function maybeOlder() { if (mode === 'room' && V.loaded && V.hasOlder && V.older === 'idle' && V.lo != null && scroll.scrollTop < OLDER_PX) loadOlder(); }
  async function loadOlder() {
    if (V.older === 'loading' || V.lo == null) return;
    const my = token;
    V.older = 'loading';
    renderOlder();
    const { ws, c } = V;
    const failed = () => { V.older = 'failed'; renderOlder(); };
    let res;
    try { res = await api('chatOlder', ws, c, V.lo); } catch (err) { if (my !== token || H.goneError(err, ws, c)) return; return failed(); }
    if (my !== token) return;
    if (!(res.events || []).length && res.hasOlder) return failed();
    V.older = 'idle';
    merge(res.events || []);
    V.lo = V.events.length ? Math.min(V.events[0].seq, res.lo ?? Infinity) : res.lo;
    V.hasOlder = Boolean(res.hasOlder);
    render({ position: 'anchor' });
  }
  function toBottom(smooth) {
    if (smooth) scroll.scrollTo({ top: scroll.scrollHeight, behavior: behavior() }); else scroll.scrollTop = scroll.scrollHeight;
    V.unseen = 0;
  }
  const newTop = (divider) => Math.max(0, divider.offsetTop - scroll.clientHeight / 3);
  function positionOpen() { const divider = log.querySelector('li.ch-new'); if (divider) scroll.scrollTop = newTop(divider); else toBottom(false); }
  function positionAt() { // When the open didn't reach the message (contract 3.7), go to the event it opened at, unmarked and with no thread.
    const at = V.at;
    if (!V.complete && (at === null || at === V.hi)) return toBottom(false);
    const reply = V.complete ? V.events.find((e) => e.seq === at && e.kind === 'message.posted' && e.root) : null;
    if (reply) {
      const top = replyLine(reply.root)?.closest('li');
      if (top) top.scrollIntoView({ block: 'center' }); else positionOpen();
      openThread(reply.root, { seq: at });
      return;
    }
    const rows = [...log.querySelectorAll('li[data-seq]')];
    const target = rows.find((li) => Number(li.dataset.seq) === at) || rows.find((li) => Number(li.dataset.seq) >= at) || rows[rows.length - 1];
    if (!target) return positionOpen();
    target.scrollIntoView({ block: 'center' });
    if (!V.complete) return;
    target.classList.add('is-target');
    clearTimeout(V.targetTimer);
    V.targetTimer = setTimeout(() => target.classList.remove('is-target'), TARGET_MS);
  }
  function toNew() { const divider = log.querySelector('li.ch-new'); if (divider) scroll.scrollTo({ top: newTop(divider), behavior: behavior() }); }
  function pill(el, icon, text, label) {
    if (el.dataset.text !== text) {
      el.textContent = '';
      el.append(svg(icon), h('span', { text }));
      el.dataset.text = text;
      if (label) el.setAttribute('aria-label', label);
    }
    el.hidden = false;
  }
  function updateJumps() {
    if (mode !== 'room' || !V.loaded) { jumpUp.hidden = jumpDown.hidden = jumpThread.hidden = true; return; }
    updateThreadPill();
    if (atBottom()) V.unseen = 0;
    if (V.unseen > 0) {
      const text = t('chat.log.latestCount', { count: V.unseen });
      pill(jumpDown, 'down', text, `${t('chat.log.latest')}, ${text}`);
    } else jumpDown.hidden = true;
    const divider = log.querySelector('li.ch-new');
    const unread = V.room?.unread || 0;
    if (divider && unread > 0 && divider.offsetTop + divider.offsetHeight < scroll.scrollTop) pill(jumpUp, 'up', t('chat.log.jumpUnread', { count: unread }));
    else jumpUp.hidden = true;
  }
  const replyLine = (root) => log.querySelector(`.ch-replies[data-root="${CSS.escape(root)}"]`);
  function lineInView(root) {
    const el = replyLine(root);
    if (!el) return false;
    const box = el.getBoundingClientRect();
    const view = scroll.getBoundingClientRect();
    return box.height > 0 && box.top >= view.top && box.bottom <= view.bottom;
  }
  const pillThreads = () => V.threads.filter((x) => !lineInView(x.root));
  function updateThreadPill() {
    const list = pillThreads();
    if (!list.length) { jumpThread.hidden = true; return; }
    const count = list.reduce((n, x) => n + x.count, 0);
    const text = list.length === 1 ? t('chat.log.threadNew', { count }) : t('chat.log.threadsNew', { count, threads: list.length });
    pill(jumpThread, 'thread', text, `${text}, ${t('chat.log.threadNewOpen')}`);
  }
  function toThreadReply() { const first = pillThreads()[0]; if (first) openThread(first.root, { seq: first.oldest }); }
  function announceArrivals(list) {
    if (!list.length || !document.hasFocus()) return;
    const e = list[list.length - 1];
    announce.textContent = t('chat.msg.announce', { name: nameOf(e.actor), text: firstChars(summaryOf(e.text, e.attachments), ANNOUNCE_CHARS) });
  }
  const labelBtn = (b, label) => { b.setAttribute('aria-label', label); b.title = label; };
  function renderThreadHead() {
    const room = V.room;
    if (!T || !room) return;
    tTitle.textContent = t('chat.thread.label');
    tMeta.textContent = room.kind === 'dm' ? t('chat.thread.inDirect', { names: H.roomName(room) }) : t('chat.thread.inChannel', { name: room.name || '' });
    labelBtn(tBack, t('chat.thread.back', { name: roomLabel(room) }));
    labelBtn(tClose, t('chat.thread.close'));
    thread.setAttribute('aria-label', t('chat.thread.label'));
    tLog.setAttribute('aria-label', `${t('chat.thread.label')}, ${tMeta.textContent}`);
  }
  const threadRoot = () => (T ? [...T.ev.values()].find((e) => e.id === T.root) || null : null);
  function threadBar() { // A removed root takes the thread's composer (contract 3.13); the closed DM's actions sit under the log.
    const root = threadRoot();
    if (root && (root.redacted || root.text == null)) return { icon: 'trash', text: t('chat.thread.rootRemoved') };
    return barFor(V.room, { main: false });
  }
  function threadRows() {
    const rows = withLooks(timeline([...T.ev.values()].sort(bySeq), { me: H.me(), members: members(), pending: V.pending, root: T.root, blocked: H.blocks(), now: Date.now(), sentLocal: V.sentLocal, hasOlder: true }));
    const count = threadReplies();
    if (!count && rows.some((r) => r.pending)) return rows;
    const at = rows.findIndex((r) => r.id === T.root);
    rows.splice(at >= 0 ? at + 1 : 0, 0, { type: 'tdiv', key: 'tdiv', count, sig: `tdiv\u0001${count}\u0001${getLocale()}` });
    return rows;
  }
  function renderThreadNotes() {
    tOlder.textContent = tNote.textContent = '';
    const root = threadRoot();
    const busy = T.loading && !root && !threadReplies();
    tOlder.className = `ch-thread-older${busy || T.error ? ' is-reserved' : ''}`;
    if (busy) tOlder.append(spinner(t('chat.thread.loading')));
    else if (T.error) tOlder.append(h('span', { class: 'ch-thread-older-text', text: t('chat.thread.failed') }), retryBtn({ 'data-ch': 'thread-retry' }));
    else if (!root) {
      const days = H.state()?.retention?.contentDays;
      if (T.expired && days) tNote.append(svg('info'), h('span', { text: t('chat.thread.rootExpired', { count: days }) }));
      else if (!T.complete || T.expired) {
        tNote.append(svg('info'), h('span', { text: WEB ? t('chat.thread.webPartial') : t('chat.thread.partial') }));
        if (!T.expired) tNote.append(h('button', { type: 'button', class: 'link-btn', 'data-ch': 'thread-earlier', text: t('chat.thread.loadEarlier'), disabled: T.loading }));
      }
    }
    tNote.hidden = !tNote.childNodes.length;
  }
  function renderThread({ position = 'keep', restore = null } = {}) {
    if (!T || mode !== 'room') return;
    renderThreadHead();
    const heightBefore = tScroll.scrollHeight;
    const topBefore = tScroll.scrollTop;
    const rows = threadRows();
    T.rows = new Map(rows.map((r) => [r.key, r]));
    T.nodes = reconcile(tLog, T.nodes, rows, { focusKey: T.focusKey, thread: true });
    renderThreadNotes();
    if (T.input) T.input.setBar(threadBar());
    if (position === 'bottom') tScroll.scrollTop = tScroll.scrollHeight;
    else if (position === 'anchor') tScroll.scrollTop = topBefore + (tScroll.scrollHeight - heightBefore);
    else if (position === 'restore' && restore !== null) tScroll.scrollTop = restore; else if (position === 'at') threadAt();
    threadShown();
  }
  function threadShown() {
    if (!T || thread.hidden || !threadInSight()) return;
    const items = [];
    for (const li of tLog.querySelectorAll('li.ch-msg[data-seq]')) {
      const row = T.rows.get(li.dataset.key);
      if (!row) continue;
      const box = li.getBoundingClientRect();
      items.push({ root: row.root, seq: Number(li.dataset.seq), top: box.top, bottom: box.bottom });
    }
    const seqs = repliesInView(items, T.root, tScroll.getBoundingClientRect(), { settled: T.settled });
    let set = V.seen.get(T.root);
    const fresh = seqs.filter((seq) => !(set && set.has(seq)));
    if (!fresh.length) return;
    if (!set) V.seen.set(T.root, (set = new Set()));
    for (const seq of fresh) set.add(seq);
    render({ position: 'keep' });
  }
  function threadAt() {
    if (!T) return;
    const li = T.seq ? tLog.querySelector(`li[data-seq="${T.seq}"]`) : null;
    if (!li) { tScroll.scrollTop = tScroll.scrollHeight; if (!T.loading) T.settled = true; return; }
    T.settled = true;
    li.scrollIntoView({ block: li.offsetHeight > tScroll.clientHeight ? 'start' : 'center' });
    li.classList.add('is-target');
    clearTimeout(T.targetTimer);
    T.targetTimer = setTimeout(() => li.classList.remove('is-target'), TARGET_MS);
  }
  async function loadThread({ earlier = false } = {}) {
    if (!T) return;
    const my = ++T.token;
    const root = T.root;
    const { ws, c } = V;
    T.loading = true;
    T.error = null;
    renderThreadNotes();
    let tv;
    try {
      tv = await api('chatThread', ws, c, root);
    } catch (err) {
      if (!T || T.token !== my || T.root !== root) return;
      T.loading = false;
      if (H.goneError(err, ws, c)) return;
      T.error = err;
      renderThreadNotes();
      return;
    }
    if (!T || T.token !== my || T.root !== root || V.c !== c) return;
    T.loading = false;
    if (tv.root) T.ev.set(tv.root.seq, tv.root);
    for (const e of tv.replies || []) T.ev.set(e.seq, e);
    T.complete = Boolean(tv.complete);
    T.expired = Boolean(tv.expired);
    if (!T.draftDone) { T.draftDone = true; if (tv.draft && T.input && !T.input.parts().length) applyDraft(T.input, tv.draft); }
    if (tv.root && tv.root.redacted && !threadReplies() && !V.pending.some((x) => x.root === root)) return closeThread();
    renderThread({ position: earlier ? 'anchor' : T.seq ? 'at' : 'bottom' });
    T.seq = null;
  }
  function openThread(rootId, { seq = null } = {}) {
    if (mode !== 'room' || !rootId || !V.c) return;
    if (T && T.root === rootId) {
      if (seq) { T.seq = seq; threadAt(); }
      T.input?.focus();
      return;
    }
    closeThread({ restoreFocus: false });
    T = { root: rootId, seq, settled: !seq, ev: new Map(), nodes: new Map(), rows: new Map(), complete: true, expired: false, loading: true, error: null, token: 0, input: null, focusKey: null, targetTimer: null, draftDone: false };
    for (const e of V.events) if (inThread(e)) T.ev.set(e.seq, e);
    section.dataset.thread = 'open';
    thread.hidden = false;
    thread.classList.remove('is-entering');
    void thread.offsetWidth;
    if (!reduced()) thread.classList.add('is-entering');
    tCompose.textContent = '';
    T.input = composer(tCompose, V.ws, V.c, rootId, t('chat.input.placeholderThread'), () => (closeThread(), true));
    renderThread({ position: seq ? 'at' : 'bottom' });
    syncCover();
    T.input.focus();
    if (!thread.contains(document.activeElement)) (getComputedStyle(tClose).display === 'none' ? tBack : tClose).focus({ preventScroll: true });
    loadThread();
  }
  function syncCover() {
    const covered = Boolean(T) && !thread.hidden && getComputedStyle(thread).position === 'absolute';
    if (main.inert !== covered) main.inert = covered;
  }
  new ResizeObserver(() => syncCover()).observe(section);
  function closeThread({ restoreFocus = true } = {}) {
    section.dataset.thread = 'closed';
    thread.hidden = true;
    thread.classList.remove('is-entering');
    if (!T) return;
    const root = T.root;
    const hadFocus = thread.contains(document.activeElement);
    if (T.input) T.input.dispose();
    clearTimeout(T.targetTimer);
    T = null;
    syncCover();
    tLog.textContent = tNote.textContent = tOlder.textContent = '';
    tOlder.className = 'ch-thread-older';
    tCompose.textContent = '';
    if (!restoreFocus || mode !== 'room') return;
    const li = replyLine(root)?.closest('li.ch-msg') || log.querySelector(`li.ch-msg[data-id="${CSS.escape(root)}"]`);
    if (li) {
      rove(log, li);
      V.focusKey = li.dataset.key;
      go(li);
    } else if (hadFocus) input ? input.focus() : scroll.focus({ preventScroll: true });
    considerRead();
  }
  const perFrame = (el, fn) => {
    let frame = 0;
    el.addEventListener('scroll', () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; fn(); });
    }, { passive: true });
  };
  perFrame(tScroll, () => threadShown());
  perFrame(scroll, () => { updateJumps(); maybeOlder(); });
  const trackFocus = (list, state) => list.addEventListener('focusin', (e) => {
    const li = e.target.closest('li.ch-msg');
    const s = state();
    if (!li || !s || (s.focusKey === li.dataset.key && li.tabIndex === 0)) return;
    s.focusKey = li.dataset.key;
    rove(list, li);
  });
  trackFocus(log, () => V);
  trackFocus(tLog, () => T);
  section.addEventListener('click', (e) => {
    const tool = e.target.closest('[data-ch-tool]');
    if (tool && section.contains(tool)) {
      const li = tool.closest('li.ch-msg');
      const row = rowOf(li);
      if (!row) return;
      const kind = tool.dataset.chTool;
      if (kind === 'reply') openThread(row.root || row.id);
      else if (kind === 'copy') copyText(row.text);
      else if (kind === 'react') reactPicker(row.id, tool); else { const r = tool.getBoundingClientRect(); messageMenu(li, { x: r.left, y: r.bottom + 4 }); }
      return;
    }
    const act = e.target.closest('[data-ch-act]');
    if (act && section.contains(act)) return void pendingAction(act.dataset.chAct, act.dataset.local);
    const b = e.target.closest('[data-ch]');
    if (!b || !section.contains(b)) return;
    switch (b.dataset.ch) {
      case 'thread': return openThread(b.dataset.root);
      case 'thread-close':
      case 'thread-back': return closeThread();
      case 'thread-earlier': return loadThread({ earlier: true });
      case 'thread-retry': return loadThread();
      case 'members': return H.showMembers(V.room);
      case 'more': return moreMenu(b);
      case 'jump-latest': return toBottom(true);
      case 'jump-unread': return toNew();
      case 'jump-thread': return toThreadReply();
      default:
    }
  });
  function dropTarget(e) {
    if (mode !== 'room' || !V.c || !H.caps().has('files')) return null;
    const over = T && !thread.hidden && thread.contains(e.target);
    const target = over ? T.input : input;
    return !target || !target.bar.hidden ? null : { target, over };
  }
  function showDrop(e) {
    const d = dropTarget(e);
    if (!d) return hideDrop();
    const box = (d.over ? thread : main).getBoundingClientRect();
    const host = section.getBoundingClientRect();
    Object.assign(drop.style, { left: `${box.left - host.left}px`, top: `${box.top - host.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const text = d.over ? t('chat.files.dropThread') : t('chat.files.dropHere', { name: V.room ? roomLabel(V.room) : '' });
    const label = drop.querySelector('.ch-drop-text');
    if (label.textContent !== text) label.textContent = text;
    drop.hidden = false;
    return d;
  }
  function hideDrop() { drop.hidden = true; }
  section.addEventListener('dragenter', (e) => { if (!dragHasFiles(e) || !dropTarget(e)) return; e.preventDefault(); showDrop(e); });
  section.addEventListener('dragover', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault(); // The window never opens a file dropped on the chat, also where it can't take one.
    e.dataTransfer.dropEffect = showDrop(e) ? 'copy' : 'none';
  });
  section.addEventListener('dragleave', (e) => { if (!e.relatedTarget || !section.contains(e.relatedTarget)) hideDrop(); });
  section.addEventListener('drop', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    hideDrop();
    const d = dropTarget(e);
    if (d) d.target.attachFiles([...e.dataTransfer.files]);
  });
  section.addEventListener('contextmenu', (e) => {
    const li = e.target.closest('li.ch-msg');
    if (!li || !section.contains(li) || e.target.closest('a')) return;
    if (messageMenu(li, { x: e.clientX, y: e.clientY })) e.preventDefault();
  });
  function onKey(e, { typing }) {
    if (mode !== 'room') return false;
    if (e.key === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.altKey && !typing && T) { closeThread(); return true; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return false;
    const inMain = scroll.contains(e.target) || e.target === scroll;
    if (!inMain && !(tScroll.contains(e.target) || e.target === tScroll)) return false;
    const list = inMain ? log : tLog;
    const area = inMain ? scroll : tScroll;
    const rows = [...list.querySelectorAll('li.ch-msg')];
    const current = e.target.closest?.('li.ch-msg');
    const i = current ? rows.indexOf(current) : -1;
    const composerOf = () => (inMain ? input : T && T.input);
    if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') { if (current) messageMenu(current); return true; }
    switch (e.key) {
      case 'ArrowDown': go(rows[i < 0 ? rows.length - 1 : Math.min(rows.length - 1, i + 1)]); return true;
      case 'ArrowUp': go(rows[i < 0 ? rows.length - 1 : Math.max(0, i - 1)]); return true;
      case 'Home': go(rows[0]); if (inMain) maybeOlder(); return true;
      case 'End': go(rows[rows.length - 1]); return true;
      case 'PageDown':
      case 'PageUp': area.scrollBy({ top: (e.key === 'PageDown' ? 1 : -1) * area.clientHeight * 0.9, behavior: behavior() }); return true;
      case 'Enter':
        if (inMain && current && e.target === current && current.querySelector('.ch-replies')) { openThread(current.dataset.id || current.dataset.thread); return true; }
        return false;
      case 'Escape': if (e.shiftKey) return false; composerOf()?.focus(); return true;
      default: {
        const target = composerOf();
        if (target && e.key.length === 1 && e.key !== ' ' && target.input && !target.input.closest('[hidden]')) target.focus();
        return false;
      }
    }
  }
  return {
    open, onEvent, roomChanged, showState, goneConversation, goneWorkspace, setBanner, stateChanged, markRead, onKey, openThread, closeThread, preview,
    hide() {
      clearTimeout(V.readTimer);
      for (const i of inputs()) i.flush();
      token++;
      mode = null;
      V.loaded = false;
    },
    close() {
      if (V.c) api('chatClose').catch(() => {});
      dropRoom();
      token++;
      mode = null;
      stateKey = null;
      showRoom(false);
    },
    relocalize() {
      stateKey = bannerKey = null;
      if (mode !== 'room') return;
      renderHead();
      if (input) input.setPlaceholder(placeholderFor(V.room));
      updateBars();
      const top = scroll.scrollTop;
      for (const li of V.nodes.values()) io.unobserve(li);
      log.textContent = '';
      V.nodes = new Map();
      render({ position: 'restore', restore: top });
      if (!T) return;
      if (T.input) T.input.setPlaceholder(t('chat.input.placeholderThread'));
      const threadTop = tScroll.scrollTop;
      tLog.textContent = '';
      T.nodes = new Map();
      renderThread({ position: 'restore', restore: threadTop });
    },
    elements: { section, main, head, banner, scroll, log, compose, thread },
    current: () => (mode === 'room' ? { ws: V.ws, c: V.c, room: V.room } : null)
  };
}
