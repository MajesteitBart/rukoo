import { t, tShortcut, setLanguage, localize, shortcutLabel, getLocale } from './i18n.js';
import { visibleModes, modeFor, withMode } from './modes.js';
import { modeShownNow } from './mode-check.js';
import { icons } from './icons.js';
import { api, esc, $, $$, listTime, groupLabel, longDate, readerDate, hhmm, numericDate, fileSize, person, formatAddress, avatar, hue, initials, cleanPreview } from './ui.js';
import { toast, dropToast, dropTaggedToast, showingToast, runToastAction, showMenu, sideMenuPlace, closeMenu, menuOpen, confirmDialog, choiceDialog, applyTheme, onSystemThemeChange, isLight, afterDrag } from './ui.js';
import { fillFrame } from './mailframe.js';
import { mountComposer } from './composer.js';
import { openSettings, promptDialog } from './settings.js';
import { openSetup, closeSetup, setupChatChanged } from './setup.js';
import { openWhatsNew } from './whats-new.js';
import { actionFor, keyLabel, tip, setKeymap } from './keymap.js';
import { initSortActivity, setActivity, setCategories, sortStatusHtml, toggleSortPanel, sortPanelOpen } from './sort-activity.js';
import { planServerSearch as planSearch } from './server-search.js';
import * as calendar from './calendar.js';
import * as meeting from './meeting.js';
import * as chat from './chat.js';
import { mountInvite, openInviteFile } from './invite.js';
import { applyBooking } from './calendar-free.js';
import { splitNewMail, addToToast, newMailToastFor } from './new-mail.js';
import { report, reportError, handled } from './diag.js';
const VIEWS = [
  { id: 'inbox', get label() { return t('mailbox.folders.inbox'); }, icon: 'inbox', count: 'strong', drop: 'inbox' },
  { id: 'vip', get label() { return t('mailbox.folders.vip'); }, icon: 'vip', count: 'muted' },
  { id: 'starred', get label() { return t('mailbox.folders.starred'); }, icon: 'star' },
  { id: 'drafts', get label() { return t('mailbox.folders.drafts'); }, icon: 'drafts', count: 'muted' },
  { id: 'sent', get label() { return t('mailbox.folders.sent'); }, icon: 'sent' },
  { id: 'archive', get label() { return t('mailbox.folders.archive'); }, icon: 'archive', role: true, drop: 'archive' },
  { id: 'junk', get label() { return t('mailbox.folders.junk'); }, icon: 'junk', role: true, count: 'muted', drop: 'junk' },
  { id: 'trash', get label() { return t('mailbox.folders.trash'); }, icon: 'trash', drop: 'trash' },
  { id: 'saved', get label() { return t('mailbox.folders.saved'); }, icon: 'saved' }
];
const LABELS = Object.fromEntries(VIEWS.map((v) => [v.id, () => v.label]));
const FILTERS = [
  { id: 'all', get label() { return t('mailbox.filters.all'); } }, { id: 'unread', get label() { return t('mailbox.filters.unread'); } },
  { id: 'starred', get label() { return t('mailbox.filters.starred'); } }, { id: 'attachments', get label() { return t('mailbox.filters.attachments'); } }
];
const LIST_MIN = 300, LIST_MAX = 640, SIDEBAR_W = 236, AGENT_MIN = 320, AGENT_MAX = 560;
/* The floating navigation card at the window's left (styles.css .nav-shell): the 52px section rail inside a 4px inset,
 * then the sidebar. Around the cards the window keeps an 8px margin, and 8px between the nav card and the main column,
 * so the room the nav takes from the list and the reader is its card plus 24px. A section tab is 40px with a 4px gap. */
const NAV_SHELL_W = 60, NAV_CHROME = NAV_SHELL_W + 24, MODE_TAB_STEP = 44, CARD_GAP = 8;
const OVERLAY_QUERY = matchMedia('(max-width: 1239px)'); // The styles.css breakpoints, asked as the CSS asks them: at a fractional zoom innerWidth rounds (#47).
const NARROW_QUERY = matchMedia('(max-width: 860px)');
function viewWidth() { const w = window.innerWidth; return matchMedia(`(min-width: ${w}px)`).matches ? w : w - 1; }
export const S = {
  data: null, scope: 'all', view: 'inbox', folder: null, query: '', searchScope: 'view', filter: 'all', list: [], counts: null, selectedId: null,
  keptId: null, keptFlags: new Set(), checked: new Set(), anchorId: null, cursorId: null, picking: false, message: null, dropped: null, outside: null,
  listedFor: '', held: null, loading: false, expanded: false, details: false, attachmentsOpen: true, openStacks: new Set(), related: null, relatedAll: null,
  autoOpen: true, composer: null, categories: null, category: null, olderMore: 0, loadingOlder: null, server: null
};
const prefs = { listWidth: 400, sidebarCollapsed: false, agentOpen: false, agentWidth: 380, sidebarWithAgent: false, mode: 'mail', relatedOpen: true, ...readPrefs() };
const BASE_MODES = ['mail', 'calendar', 'meeting'];
const hiddenModes = () => (S.data && S.data.settings.hiddenModes) || [];
const hasMail = () => Boolean(S.data && S.data.accounts.length);
const shownModes = () => visibleModes(hiddenModes(), chat.available(), hasMail());
const modeShown = (mode) => shownModes().includes(mode);
let chatWanted = prefs.mode === 'chat';
if (!BASE_MODES.includes(prefs.mode)) prefs.mode = 'mail';
let standIn = chatWanted ? prefs.mode : null;
const calendarMode = () => prefs.mode === 'calendar';
const meetingMode = () => prefs.mode === 'meeting';
const chatMode = () => prefs.mode === 'chat';
function readPrefs() { try { return JSON.parse(localStorage.getItem('rukoo.layout') || '{}'); } catch (_) { return {}; } }
function savePrefs() { localStorage.setItem('rukoo.layout', JSON.stringify(prefs)); }
const root = document.documentElement;
let renderedLanguage = null, refreshTimer = null, pending = null, again = false;
let failures = 0, lastFailure = '', retryTimer = null;
const RETRY_MS = [1000, 2000, 5000, 10000], REPORT_EVERY = 30;
export function scheduleRefresh(ms = 60) { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => refresh().catch(() => {}), ms); }
export function refresh() {
  if (pending) { again = true; return pending; }
  clearTimeout(retryTimer);
  pending = (async () => {
    let error = null;
    do {
      again = false;
      try { await refreshOnce(); error = null; } catch (err) { error = err; refreshFailed(err); }
    } while (again);
    if (error) throw error;
    if (failures) { report('refresh', { reason: 'recovered', failures }); failures = 0; lastFailure = ''; }
  })().finally(() => { pending = null; });
  return pending;
}
function refreshFailed(err) {
  failures++;
  const message = String((err && err.message) || err);
  if (failures === 1 || message !== lastFailure || failures % REPORT_EVERY === 0) {
    console.error('Refreshing the window failed:', err); reportError('refresh', err, { failures });
  } else handled(err);
  lastFailure = message; clearTimeout(retryTimer);
  retryTimer = setTimeout(() => refresh().catch(() => {}), RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
}
const searchingAll = () => Boolean(S.query.trim()) && S.searchScope !== 'view';
async function takeInviteFiles() {
  if (!S.data) return;
  const tokens = await api('inviteFiles').catch(() => []);
  if (!tokens.length) return;
  whenModeShown('calendar', () => { for (const token of tokens) openInviteFile(token, { openEvent: openCalendarEvent, calendarOn: () => modeShown('calendar') }); });
}
function openCalendarEvent(id, start) {
  if (!modeShown('calendar')) return modeOffNotice('calendar', { run: () => openCalendarEvent(id, start) });
  setMode('calendar'); calendar.openEvent(id, Number.isFinite(start) ? start : undefined);
}
const MODE_OFF = { mail: 'settings.modes.offMail', 'mail-open': 'settings.modes.offMailOpen', calendar: 'settings.modes.offCalendar', meeting: 'settings.modes.offMeeting', chat: 'settings.modes.offChat' };
function modeOffNotice(mode, { run = null, what = mode, onGone = null } = {}) {
  if (!MODE_OFF[what]) return onGone && onGone();
  toast(t(MODE_OFF[what]), { tag: `mode-off:${mode}`, onGone, action: { label: t('settings.modes.turnOn'), shortcut: false, run: () => turnModeOn(mode, run) } });
}
function whenModeShown(mode, run, what = mode) { if (modeShown(mode)) return run(); modeOffNotice(mode, { run, what }); }
async function stillShown(mode) { return modeShown(mode) && (await modeShownNow(mode)) && modeShown(mode); }
async function offerMail(id, open) {
  const ident = await api('mailIdentity', id).catch(() => null);
  modeOffNotice('mail', { what: 'mail-open', run: async () => {
    const now = ident ? await resolveMail(ident) : null;
    if (!now) return toast(t('settings.modes.goneMail'));
    return open(now);
  } });
}
const resolveMail = (ident) => api('mailResolve', ident).catch(() => null);
async function turnModeOn(mode, run = null) {
  try {
    await api('updateSettings', { hiddenModes: withMode(hiddenModes(), mode, false, chat.available(), hasMail()) });
  } catch (err) { return toast(err.message, 5000); }
  await refresh().catch(() => {});
  if (!modeShown(mode)) return;
  if (windowRuns()) setMode(mode);
  if (run) run();
}
async function takeModeOff() {
  if (!S.data) return;
  const off = await api('takeModeOff').catch(() => null);
  if (!off || !off.mode) return;
  const run = off.mailto ? () => api('openHeldMailto', off.mailto).catch((err) => toast(err.message, 5000)) : null;
  const onGone = off.mailto ? () => api('dropHeldMailto', off.mailto).catch(() => {}) : null;
  modeOffNotice(off.mode, { run, onGone });
}
function leaveHiddenMode() {
  const next = modeFor(prefs.mode, hiddenModes(), chat.available(), hasMail());
  if (next === prefs.mode) return;
  if (standIn === prefs.mode) standIn = next;
  if (!$('#app .shell')) { prefs.mode = next; savePrefs(); return; }
  switchMode(next);
}
const MODE_TOASTS = { mail: (tag) => tag === 'mode:mail', calendar: (tag) => tag === 'mode:calendar', meeting: () => false, chat: (tag) => tag.startsWith('chat:') };
let modesShown = null;
function modesChanged() {
  const now = shownModes();
  if (modesShown && now.join(',') === modesShown.join(',')) return;
  const gone = (modesShown || []).filter((m) => !now.includes(m));
  modesShown = now; document.body.classList.toggle('hides-mail', !modeShown('mail'));
  document.body.classList.toggle('hides-calendar', !modeShown('calendar'));
  document.body.classList.toggle('hides-meeting', !modeShown('meeting')); document.body.classList.toggle('hides-chat', !modeShown('chat'));
  for (const m of gone) dropTaggedToast(MODE_TOASTS[m]);
  if (gone.includes('mail')) S.composer?.popOut();
  dropTaggedToast((tag) => tag.startsWith('mode-off:') && now.includes(tag.slice(9)));
  S.composer?.modesChanged(S.data); document.dispatchEvent(new CustomEvent('rukoo:modes-changed'));
}
async function refreshOnce() {
  const data = await api('state'); const first = !S.data;
  if (first && !chat.known() && BASE_MODES.every((m) => (data.settings.hiddenModes || []).includes(m))) await chat.refreshState();
  S.data = data; S.composer?.accountsChanged(data);
  const languageChanged = renderedLanguage !== data.settings.language;
  setLanguage(data.settings.language); renderedLanguage = data.settings.language; localize();
  const wasLight = isLight();
  applyTheme(data.settings.theme);
  if (languageChanged || isLight() !== wasLight) { renderReader(); S.composer?.retheme(data); }
  if (first) { takeInviteFiles(); takeUndoNotices(); }
  if (languageChanged) { agentPanel?.relocalize(); calendar.relocalize(); meeting.relocalize(); chat.relocalize(); }
  if (data.accounts.length === 1) S.scope = data.accounts[0].id; else if (!data.accounts.some((a) => a.id === S.scope)) S.scope = 'all';
  if (S.searchScope === 'account' && S.scope === 'all') S.searchScope = 'all';
  const query = searchingAll() ? { scope: S.searchScope === 'all' ? 'all' : S.scope, view: 'everything', query: S.query } : { scope: S.scope, view: S.view, folder: S.folder, query: S.query };
  const [list, counts, categories, older] = await Promise.all([
    api('list', query), api('counts', S.scope), api('categoriesState').catch(() => S.categories), api('olderState', query).catch(() => ({ more: 0, server: 0 }))
  ]);
  const key = JSON.stringify(query);
  S.list = list; S.listedFor = key; S.counts = counts; S.categories = categories; S.olderMore = older.more;
  planServerSearch(query, older.server); setCategories(categories); setKeymap(data.settings.keymap);
  if (S.updates === undefined) S.updates = await api('updatesState').catch(() => null);
  const ids = new Set(S.list.map((m) => m.id));
  for (const id of S.checked) if (!ids.has(id)) S.checked.delete(id);
  leaveHiddenMode(); modesChanged(); renderShell();
  if (first) { takeSendFailures(); takeModeOff(); takeMailSetup(); }
  if (!data.accounts.length) return noMailAccount();
  closeSetup({ firstOnly: true });
  renderSearch(); renderSidebar(); renderList(); reconcileReader();
  if (S.checked.size > 1) renderReader(); else renderReaderNav();
  retryAfterSync(); autoOpen();
  if (!S.whatsNewAsked) { S.whatsNewAsked = true; api('whatsNewState').then((w) => w && w.show && showWhatsNew()).catch(() => {}); }
  if (calendarMode()) { if (calendar.isOpen()) calendar.reload(); else calendar.show(); }
  if (meetingMode() && !meeting.isOpen()) meeting.show();
  if (chatMode() && !chat.isOpen()) chat.show();
  restoreChat(); chat.offerPendingJoin();
}
function restoreChat() {
  if (!chatWanted || !S.data || !S.data.accounts.length || !chat.known()) return;
  chatWanted = false;
  const waited = standIn;
  standIn = null;
  if (modeShown('chat') && prefs.mode === waited) setMode('chat');
}
function chatAvailability() {
  setupChatChanged();
  if (!S.data) return;
  modesChanged();
  if (!S.data.accounts.length) return noMailAccount();
  if (!modeShown(prefs.mode)) leaveHiddenMode(); else renderSidebar();
  restoreChat();
}
const chatOnly = () => Boolean(S.data && !S.data.accounts.length && chat.known() && chat.available() && chat.signedIn() && modeShown('chat'));
const windowRuns = () => Boolean(S.data && (S.data.accounts.length || chatOnly()));
const afterSettings = (flag, fn) => {
  if (!document.querySelector('#overlays .page.settings')) return false;
  if (!afterSettings[flag]) {
    afterSettings[flag] = true;
    document.addEventListener('rukoo:settings-closed', () => { afterSettings[flag] = false; fn(); }, { once: true });
  }
  return true;
};
function noMailAccount() {
  if (!chat.known()) return;
  if (S.data) renderShell();
  if (!chatOnly()) { if (afterSettings('setup', noMailAccount)) return; if (!document.querySelector('.page.setup')) openSetup(ctx, { first: true }); return; }
  if (!closeSetup({ firstOnly: true })) return;
  chatWanted = false;
  if (!chatMode()) {
    const was = prefs.mode;
    prefs.mode = 'chat'; savePrefs();
    if (was === 'calendar') calendar.hide();
    if (was === 'meeting') meeting.hide();
    renderShell();
  }
  renderSidebar();
  if (!chat.isOpen()) chat.show();
}
async function takeMailSetup() {
  if (!S.data || !(await api('takeMailSetup').catch(() => false))) return;
  if (!chat.known()) await chat.refreshState();
  setUpMailFromCompose();
}
function setUpMailFromCompose() {
  if (!S.data || S.data.accounts.length || document.querySelector('.page.setup')) return;
  if (afterSettings('mailSetup', setUpMailFromCompose)) return;
  if (chatOnly()) openSetup(ctx, { added: () => modeShown('mail') && setMode('mail') }); else noMailAccount();
}
async function enterChat() { await chat.refreshState(); await refresh().catch(() => {}); if (S.data && S.data.accounts.length && modeShown('chat')) setMode('chat'); }
const olderKey = () => JSON.stringify([S.scope, S.view, S.folder || null]);
let serverTimer = null;
function planServerSearch(query, onServer) {
  const next = planSearch(S.server, query, onServer);
  if (next === S.server) return;
  clearTimeout(serverTimer); S.server = next;
  if (next) serverTimer = setTimeout(() => searchServer(next.key), 450);
}
async function searchServer(key) {
  const s = S.server;
  if (!s || s.key !== key) return;
  let more = 0; const errors = [];
  for (let resume = false; ; resume = true) {
    let res;
    try { res = await api('searchServer', { ...s.query, resume }); } catch (err) { res = { errors: [err.message] }; }
    if (S.server !== s) return;
    more += res.more || 0; errors.push(...(res.errors || []));
    if (!res.remaining) break;
    await refresh().catch(() => {});
    if (S.server !== s) return;
  }
  S.server = { ...s, state: errors.length ? 'failed' : 'done', more, error: errors.join('\n') }; refresh();
}
function retryServerSearch() { if (!S.server) return; S.server = { ...S.server, state: 'searching' }; renderList(); searchServer(S.server.key); }
async function loadOlder() {
  if (S.loadingOlder) return;
  const key = olderKey(); const focused = document.activeElement && document.activeElement.closest('.list-older');
  S.loadingOlder = key; renderList();
  try { await api('loadOlder', { scope: S.scope, view: S.view, folder: S.folder }); } catch (err) { toast(t('mailbox.older.loadFailed', { error: err.message }), 6000); }
  S.loadingOlder = null; await refresh();
  if (focused && olderKey() === key) ($('.list-older .btn') || $('.list-scroll'))?.focus();
}
function olderHtml() {
  if (S.query.trim()) {
    const s = S.server;
    if (!s) return '';
    if (s.state === 'searching') return `<div class="list-older"><span class="spinner"></span><span class="t">${esc(t('mailbox.older.searching'))}</span></div>`;
    if (s.state === 'failed') return `<div class="list-older failed"><span class="t">${esc(t('mailbox.older.failed', { error: s.error }))}</span><button class="btn secondary sm" data-action="older-retry" data-i18n="common.actions.retry">${esc(t('common.actions.retry'))}</button></div>`;
    const n = rows().filter((m) => m.older).length;
    const more = s.more ? `<span class="h">${esc(t('mailbox.older.more', { count: s.more }))}</span>` : '';
    return `<div class="list-older"><span class="t">${esc(n ? t('mailbox.older.found', { count: n }) : t('mailbox.older.none'))}</span>${more}</div>`;
  }
  if (!S.olderMore || S.view === 'saved') return '';
  const loading = S.loadingOlder === olderKey();
  const busy = loading ? ` disabled aria-busy="true" aria-label="${esc(t('mailbox.older.loading'))}"` : '';
  return `<div class="list-older"><button class="btn secondary sm" data-action="older-load"${busy}><span class="ic">${loading ? '<span class="spinner"></span>' : icons.down}</span>${esc(t('mailbox.older.load'))}</button><span class="h">${esc(t('mailbox.older.available', { count: S.olderMore }))}</span></div>`;
}
function autoOpen() {
  if (!S.autoOpen) return;
  S.autoOpen = false;
  if (S.composer || S.selectedId || S.checked.size || S.query.trim() || NARROW_QUERY.matches) return;
  const newest = rows().reduce((a, b) => (!a || b.date > a.date ? b : a), null);
  if (newest) openMessage(newest.id, { auto: true });
}
const account = (id) => S.data.accounts.find((a) => a.id === id);
const scopedAccounts = () => (S.scope === 'all' ? S.data.accounts : [account(S.scope)].filter(Boolean));
function folderLabel(accountId, path) { const f = account(accountId)?.folders.find((x) => x.path === path); return f ? f.name : path; }
function viewLabel() { if (S.view === 'folder') return folderLabel(S.scope, S.folder); return LABELS[S.view]?.() || t('mailbox.folders.inbox'); }
const folderName = (m) => folderLabel(m.accountId, m.folder);
let labelCache = { key: '', labels: {} };
function accountLabel(acc) {
  const accounts = S.data.accounts;
  const key = accounts.map((a) => a.email).join(',');
  if (labelCache.key !== key) {
    const unique = (list) => new Set(list.map((x) => x.toLowerCase())).size === list.length;
    const domain = (a) => a.email.split('@')[1] || a.email;
    const candidates = [accounts.map((a) => domain(a).replace(/\.[^.]+$/, '')), accounts.map(domain), accounts.map((a) => a.email.split('@')[0]), accounts.map((a) => a.email)];
    const pick = candidates.find(unique) || candidates[3];
    labelCache = { key, labels: Object.fromEntries(accounts.map((a, i) => [a.id, pick[i]])) };
  }
  return labelCache.labels[acc.id] || acc.email;
}
const categoriesOn = () => Boolean(S.categories && S.categories.enabled && S.categories.categories.length) && S.view === 'inbox' && !S.query.trim();
const categoryOf = (id) => (S.categories && S.categories.categories.find((c) => c.id === id)) || null;
const rowCategory = (m) => (m.category && S.categories && S.categories.enabled && !(categoriesOn() && categoryOf(S.category)) ? categoryOf(m.category) : null);
const hiddenCategories = () => new Set(((S.categories && S.categories.categories) || []).filter((c) => c.inbox === false).map((c) => c.id));
function categoryRows() {
  if (!categoriesOn()) return S.list;
  if (categoryOf(S.category)) return S.list.filter((m) => m.category === S.category);
  const hidden = hiddenCategories();
  return hidden.size ? S.list.filter((m) => !hidden.has(m.category)) : S.list;
}
function reconcileReader() {
  if (S.composer) return;
  if (S.selectedId) {
    const id = S.selectedId;
    const listed = S.list.some((m) => m.id === id);
    const gone = !listed && S.held && S.held.id === id && S.held.key === S.listedFor;
    if (listed) S.held = { id, key: S.listedFor };
    const shown = inRows(id);
    if (S.outside !== id) {
      if (shown) return;
      if (gone) closeReader(); else dropReader();
    } else if (shown) { S.outside = null; $('.reader .reader-outside')?.remove(); } else if (!listed && S.held && S.held.id === id) outsideGone(id);
    return;
  }
  const d = S.dropped;
  if (d && !S.checked.size && !NARROW_QUERY.matches && inRows(d.id)) openMessage(d.id, { auto: true });
}
const inRows = (id) => rows().some((m) => m.id === id);
async function outsideGone(id) {
  const ident = await api('mailIdentity', id).catch(() => undefined);
  if (ident === null && S.selectedId === id && S.outside === id && !S.composer) closeReader();
}
function dropReader() {
  const id = S.selectedId;
  const known = S.message && S.message.id === id ? S.message : S.list.find((x) => x.id === id);
  emptyReader(id && known ? { id, subject: known.subject || '', known } : null);
}
async function showDropped() {
  const d = S.dropped;
  if (!d) return;
  clearChecks(); await openMessage(d.id, { known: d.known, keepView: true });
  if (S.selectedId === d.id) ($('.reader [data-reader="back-to-results"]') || $('.reader .reader-scroll'))?.focus({ preventScroll: true });
}
const kept = (m, flag) => m.id === S.keptId && S.keptFlags.has(flag);
function keepOpen(list, flag) {
  const id = S.selectedId;
  if (!id || !list.some((m) => m.id === id)) return;
  if (S.keptId !== id) { S.keptId = id; S.keptFlags = new Set(); }
  S.keptFlags.add(flag);
}
function letKept(list, flag) { if (S.keptId && list.some((m) => m.id === S.keptId)) S.keptFlags.delete(flag); }
const keptOnly = (m) => (S.filter === 'unread' && !m.unread) || (S.filter === 'starred' && !m.starred);
function rows() {
  const list = categoryRows();
  if (S.filter === 'unread') return list.filter((m) => m.unread || kept(m, 'unread'));
  if (S.filter === 'starred') return list.filter((m) => m.starred || kept(m, 'starred'));
  if (S.filter === 'attachments') return list.filter((m) => m.hasAttachments);
  return list;
}
const byId = (id) => S.list.find((x) => x.id === id) || (S.message && S.message.id === id ? S.message : null);
const checkedMessages = () => S.list.filter((m) => S.checked.has(m.id));
function targets() {
  if (S.checked.size) return checkedMessages();
  if (S.composer) return [];
  const m = S.message && (byId(S.message.id) || S.message);
  return m && m.id ? [m] : [];
}
const cursor = () => (S.cursorId && visibleRows().some((m) => m.id === S.cursorId) ? S.cursorId : S.selectedId);
const agentDocked = () => Boolean(prefs.agentOpen) && !OVERLAY_QUERY.matches;
// The rail shows in every window that runs, with the section tabs once two sections show. The CSS hides it on
// Settings and setup.
const modeRailShown = () => windowRuns();
const navChromeWidth = () => (modeRailShown() ? NAV_CHROME : 0);
// Folded, the sidebar takes no room: the rail keeps the sections, and Expand, at the window's edge. While the window is
// too narrow to give it room, Expand opens it over the workspace instead (sidebarPeek).
const sidebarWidth = () => (sidebarCollapsed() ? 0 : SIDEBAR_W);
let sidebarPeek = false;
let headFolded = null; // The fold the list's head was drawn for (renderListHead).
function agentWidth() {
  let max = AGENT_MAX;
  if (agentDocked()) max = Math.min(max, viewWidth() - navChromeWidth() - sidebarWidth() - CARD_GAP - LIST_MIN - 420 - 4);
  return Math.round(Math.max(AGENT_MIN, Math.min(max, Number(prefs.agentWidth) || 380)));
}
function sidebarCollapsed() {
  const width = viewWidth();
  if (width < 1100) return true;
  if (prefs.agentOpen) return !prefs.sidebarWithAgent || (agentDocked() && width < 1440);
  return prefs.sidebarCollapsed;
}
function listWidth() {
  const agent = agentDocked() ? agentWidth() + CARD_GAP : 0;
  const max = Math.max(LIST_MIN, Math.min(LIST_MAX, viewWidth() - navChromeWidth() - sidebarWidth() - agent - 2 - 420));
  return Math.round(Math.max(LIST_MIN, Math.min(max, prefs.listWidth)));
}
function renderShell() {
  const app = $('#app');
  if (!app.querySelector('.shell')) {
    app.innerHTML = `<div class="shell app-shell"> <div class="nav-shell"> <nav class="mode-rail" hidden><div class="mode-rail-brand" aria-hidden="true"><img class="brand-dark" src="assets/rukoo-icon-dark.svg" alt="" /><img class="brand-light" src="assets/rukoo-icon.svg" alt="" /></div><div class="mode-rail-top"></div><div class="mode-rail-foot"></div></nav>
      <aside class="sidebar" data-i18n-aria-label="mailbox.layout.folders" aria-label="${esc(t('mailbox.layout.folders'))}"><div class="sidebar-body"><div class="sidebar-head"></div><div class="sidebar-main"></div><div class="sidebar-foot-row"></div></div></aside> </div>
      <div class="workspace"> <section class="calendar" data-i18n-aria-label="calendar.title" aria-label="${esc(t('calendar.title'))}"></section>
        <section class="meeting" data-i18n-aria-label="meeting.title" aria-label="${esc(t('meeting.title'))}" data-tab="transcript"></section>
        <section class="chat" data-i18n-aria-label="chat.view.label" aria-label="${esc(t('chat.view.label'))}" data-thread="closed"></section>
        <section class="listpane" data-i18n-aria-label="mailbox.layout.messages" aria-label="${esc(t('mailbox.layout.messages'))}"> <div class="list-head"></div> <div class="list-tools"></div>
          <button class="new-pill" data-action="new-mail" hidden></button>
          <div class="list-scroll" tabindex="0" role="listbox" aria-multiselectable="true" data-i18n-aria-label="mailbox.layout.messages" aria-label="${esc(t('mailbox.layout.messages'))}"></div>
        </section>
        <div class="divider" role="separator" aria-orientation="vertical" data-i18n-aria-label="mailbox.layout.listWidth" aria-label="${esc(t('mailbox.layout.listWidth'))}" tabindex="0"></div>
        <section class="reader" data-i18n-aria-label="mailbox.layout.message" aria-label="${esc(t('mailbox.layout.message'))}"></section> </div>
      <div class="agent-divider" role="separator" aria-orientation="vertical" data-i18n-aria-label="agent.panel.width" aria-label="${esc(t('agent.panel.width'))}" tabindex="0"></div>
      <aside class="agentpane bui" data-i18n-aria-label="agent.panel.label" aria-label="${esc(t('agent.panel.label'))}"></aside> </div>`;
    $('.titlebar-actions').innerHTML = `<div class="agent-track">${meeting.indicatorHtml()}<span class="agent-sep" aria-hidden="true"></span><button type="button" class="agent-chip" data-agent-toggle aria-pressed="false"><span class="agent-av" aria-hidden="true"><span class="agent-mono"></span><span class="agent-ring"></span></span><span class="agent-name"></span><span class="agent-time" aria-hidden="true" hidden></span><span class="agent-news" aria-hidden="true"></span></button></div>`;
    $('.titlebar-actions [data-agent-toggle]').addEventListener('click', () => toggleAgent());
    renderAgentChip();
    $('.titlebar-actions [data-meeting-indicator]').addEventListener('click', (e) => openMeeting(e.currentTarget.dataset.meetingIndicator));
    meeting.renderIndicator(); bindModeTabs(); bindSidebar(); bindList(); bindDivider(); bindAgentDivider(); bindReader(); renderReader();
    loadAgentPanel();
  }
  const shell = app.querySelector('.shell'); const collapsed = sidebarCollapsed();
  if (!collapsed) sidebarPeek = false;
  const folded = collapsed && !sidebarPeek; // Out of sight. Peeking, it shows over the workspace and takes no room.
  shell.classList.toggle('collapsed', folded); shell.classList.toggle('peek', collapsed && sidebarPeek); shell.classList.toggle('expanded', S.expanded);
  shell.classList.toggle('has-message', Boolean(S.selectedId) || (S.checked.size > 1 && !S.picking) || Boolean(S.composer));
  shell.classList.toggle('compact', S.data?.settings.density === 'compact'); shell.classList.toggle('selecting', S.checked.size > 0);
  shell.classList.toggle('agent-open', Boolean(prefs.agentOpen)); shell.classList.toggle('calendar-mode', calendarMode());
  document.body.classList.toggle('calendar-mode', calendarMode()); shell.classList.toggle('meeting-mode', meetingMode());
  document.body.classList.toggle('meeting-mode', meetingMode()); shell.classList.toggle('chat-mode', chatMode());
  document.body.classList.toggle('chat-mode', chatMode());
  const side = shell.querySelector('.sidebar');
  const sideLabel = calendarMode() ? 'calendar.sidebar.calendars' : meetingMode() ? 'meeting.sidebar.label' : chatMode() ? 'chat.sidebar.label' : 'mailbox.layout.folders';
  side.dataset.i18nAriaLabel = sideLabel; side.setAttribute('aria-label', t(sideLabel)); syncModeRail();
  root.style.setProperty('--sidebar-w', `${sidebarWidth()}px`); root.style.setProperty('--list-w', `${listWidth()}px`);
  root.style.setProperty('--agent-w', `${agentWidth()}px`); syncNavWidth();
  for (const b of $$('[data-agent-toggle]')) { b.classList.toggle('on', Boolean(prefs.agentOpen)); b.setAttribute('aria-pressed', String(Boolean(prefs.agentOpen))); }
  renderAgentChip(); document.body.classList.toggle('no-accounts', !S.data?.accounts.length && !chatOnly());
  document.body.classList.toggle('chat-only', chatOnly()); document.body.classList.toggle('collapsed-sidebar', folded);
  renderRailFoot(); // Expand comes and goes with the fold, which a narrower window can force.
  if (S.data && headFolded !== null && headFolded !== folded) renderListHead(); // So do the title's menu and New message.
}
let agentPanel = null; // ---------- chat panel ---------- The panel loads on its own, so a fault in it never keeps the mailbox from opening (agents/gate.js).
function loadAgentPanel() {
  import('./agent/panel.js').then((m) => { agentPanel = m.mountAgentPanel(ctx); }).catch((err) => console.error('The chat panel did not load:', err));
}
function setAgentOpen(open, { focus = false } = {}) {
  const rail = sidebarCollapsed();
  prefs.agentOpen = Boolean(open); savePrefs(); renderShell();
  if (sidebarCollapsed() !== rail) renderSidebar();
  if (prefs.agentOpen) agentPanel?.opened({ focus }); else { agentPanel?.closed(); if ($('.agentpane')?.contains(document.activeElement)) document.activeElement.blur(); }
}
const agentChip = { agent: null, news: null, waiting: 0, newsName: '', busy: null };
let agentClock = null;
function setAgentPresence(agent) { agentChip.agent = agent && agent.id ? { id: String(agent.id), name: String(agent.name || '') } : null; renderAgentChip(); }
function setAgentNews(tone, { count = 0, name = '' } = {}) {
  agentChip.news = tone === 'unread' || tone === 'waiting' ? tone : null; agentChip.waiting = Math.max(0, Number(count) || 0);
  agentChip.newsName = String(name || ''); renderAgentChip();
}
function setAgentBusy(busy) { agentChip.busy = busy && Number(busy.since) ? { since: Number(busy.since), name: String(busy.name || '') } : null; renderAgentChip(); }
const busyTime = (since) => `${Math.max(0, Math.floor((Date.now() - since) / 1000))}s`;
function renderAgentChip() {
  const b = $('.titlebar-actions [data-agent-toggle]');
  if (!b) return;
  const agent = agentChip.agent; const name = agent ? agent.name : '';
  b.classList.toggle('is-ready', Boolean(agent)); b.querySelector('.agent-av').style.setProperty('--h', String(hue(agent ? agent.id : '')));
  b.querySelector('.agent-mono').textContent = ([...name][0] || '').toUpperCase(); b.querySelector('.agent-name').textContent = name;
  const news = prefs.agentOpen ? null : agentChip.news;
  b.classList.toggle('has-news', Boolean(news));
  if (news) b.dataset.news = news; else delete b.dataset.news;
  const mark = b.querySelector('.agent-news'); const count = agentChip.waiting > 99 ? '99+' : String(agentChip.waiting || 1);
  mark.className = news === 'waiting' ? 'agent-news mode-badge' : news === 'unread' ? 'agent-news mode-dot' : 'agent-news';
  mark.textContent = news === 'waiting' ? count : '';
  const busy = agentChip.busy;
  b.classList.toggle('is-working', Boolean(busy));
  const time = b.querySelector('.agent-time');
  time.hidden = !busy; time.textContent = busy ? busyTime(busy.since) : '';
  if (busy && !agentClock) {
    agentClock = setInterval(() => {
      const el = agentChip.busy && $('.titlebar-actions [data-agent-toggle] .agent-time');
      if (el) el.textContent = busyTime(agentChip.busy.since);
    }, 1000);
  } else if (!busy && agentClock) { clearInterval(agentClock); agentClock = null; }
  const who = agentChip.newsName || name;
  const label = !agent ? t('agent.panel.label')
    : news === 'waiting' ? (agentChip.waiting > 1 ? tShortcut('agent.panel.toggleWaitingMany', { count: agentChip.waiting }) : tShortcut('agent.panel.toggleWaiting', { name: who }))
    : news === 'unread' ? tShortcut('agent.panel.toggleUnread', { name: who })
    : busy ? tShortcut('agent.panel.toggleWorking', { name: busy.name || name }) : tShortcut('agent.panel.toggle', { name });
  b.title = label; b.setAttribute('aria-label', label);
}
const toggleAgent = () => setAgentOpen(!prefs.agentOpen, { focus: !prefs.agentOpen });
function addToChatItem(list) {
  if (!agentPanel) return null;
  return { icon: 'sparkle', get label() { return t('agent.panel.addToChat'); }, action: () => {
    if (!prefs.agentOpen) setAgentOpen(true); else agentPanel.sync();
    return agentPanel.addEmails(list.map((m) => m.id));
  } };
}
let viewTimer = null;
function agentViewChanged() {
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => {
    if (chatMode()) { // In Chat mode the agent learns only that (contract 5.2, 5.11).
      api('agentView', { mode: 'chat', meetingId: null, openMessageId: null, checkedIds: [], scope: S.scope, view: S.view, folder: S.folder, composer: null }).catch(() => {});
      agentPanel?.sync();
      return;
    }
    const c = S.composer;
    api('agentView', {
      mode: meetingMode() ? 'meeting' : calendarMode() ? 'calendar' : 'mail', meetingId: meeting.current()?.id || null, openMessageId: S.selectedId || null,
      checkedIds: [...S.checked].slice(0, 50), scope: S.scope, view: S.view, folder: S.folder,
      composer: c ? { mode: c.opts.mode, replyToId: c.opts.mode !== 'draft' ? c.opts.id || null : null, draftId: c.draftId || null } : null
    }).catch(() => {});
    agentPanel?.sync();
  }, 150);
}
function bindResize(div, { set, origin, reset, arrow, settle }) {
  div.addEventListener('pointerdown', (e) => {
    e.preventDefault(); div.setPointerCapture(e.pointerId); div.classList.add('dragging');
    const width = origin();
    const move = (ev) => set(width(ev.clientX));
    const up = () => { div.classList.remove('dragging'); div.removeEventListener('pointermove', move); div.removeEventListener('pointerup', up); settle('up'); };
    div.addEventListener('pointermove', move); div.addEventListener('pointerup', up);
  });
  div.addEventListener('dblclick', () => { set(reset); settle('reset'); });
  div.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); set(arrow(e.key)); settle('key');
  });
}
function bindAgentDivider() {
  bindResize($('.agent-divider'), {
    set: (w) => { prefs.agentWidth = Math.round(w); root.style.setProperty('--agent-w', `${agentWidth()}px`); root.style.setProperty('--list-w', `${listWidth()}px`); },
    // The panel's right edge, inside the window's margin; the handle is the 8px gap before the panel, so the panel
    // starts half of it after the pointer.
    origin: () => { const right = $('.agentpane').getBoundingClientRect().right; const half = $('.agent-divider').offsetWidth / 2; return (x) => right - x - half; },
    reset: 380,
    arrow: (key) => agentWidth() + (key === 'ArrowLeft' ? 24 : -24),
    settle: (kind) => { if (kind !== 'reset') prefs.agentWidth = agentWidth(); savePrefs(); renderShell(); }
  });
}
function searchScopeLabel(scope = S.searchScope) {
  if (scope === 'account') return t('mailbox.search.account');
  if (scope === 'all') return S.data.accounts.length > 1 ? t('mailbox.search.allAccounts') : t('mailbox.search.allFolders');
  return t('mailbox.search.folder');
}
function renderSearch() {
  const box = $('.titlebar-search');
  if (!box.querySelector('input')) {
    box.innerHTML = `<span class="s-ic">${icons.search}</span>
      <input id="search" type="search" autocomplete="off" spellcheck="false" data-i18n-aria-label="mailbox.search.label" aria-label="${esc(t('mailbox.search.label'))}"/>
      <button class="search-scope" data-action="search-scope" data-i18n-title="mailbox.search.scope" title="${esc(t('mailbox.search.scope'))}" aria-haspopup="menu"><span></span>${icons.chevronDown}</button>
      <kbd class="search-kbd" aria-hidden="true"></kbd>`;
    const input = box.querySelector('input');
    input.addEventListener('input', () => { S.query = input.value; box.classList.toggle('has-text', Boolean(input.value)); scheduleRefresh(120); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (input.value) clearSearch(); else $('.list-scroll').focus(); }
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        const first = visibleRows()[0];
        if (first) openMessage(first.id);
        $('.list-scroll').focus();
      }
    });
    box.querySelector('.search-scope').addEventListener('click', (e) => {
      const multi = S.data.accounts.length > 1;
      const options = ['view', multi && S.scope !== 'all' ? 'account' : null, 'all'].filter(Boolean);
      showMenu(e.currentTarget, [
        { heading: t('mailbox.search.in') },
        ...options.map((o) => ({
          label: o === 'view' ? t('mailbox.search.folderNamed', { folder: viewLabel() }) : searchScopeLabel(o),
          checked: S.searchScope === o,
          action: () => { S.searchScope = o; refresh(); input.focus(); }
        }))
      ], { align: 'right' });
    });
    box.addEventListener('mousedown', (e) => { if (e.target === input || e.target.closest('.search-scope')) return; e.preventDefault(); input.focus(); });
  }
  const input = box.querySelector('input');
  // The shortcut the chosen key scheme gives Search (Settings > Keyboard): in the tooltip, and as a key in the field
  // while it is empty.
  const key = keyLabel('search'); const kbd = box.querySelector('.search-kbd');
  box.title = key ? `${t('mailbox.search.label')} (${key})` : t('mailbox.search.label');
  if (kbd.textContent !== key) kbd.textContent = key;
  kbd.hidden = !key;
  input.placeholder = S.searchScope === 'view' ? t('mailbox.search.placeholder', { scope: viewLabel() }) : t('mailbox.search.placeholder', { scope: searchScopeLabel().toLowerCase() });
  box.querySelector('.search-scope span').textContent = searchScopeLabel();
  if (document.activeElement !== input && input.value !== S.query) input.value = S.query;
  box.classList.toggle('has-text', Boolean(S.query));
}
function focusSearch() { const input = $('#search'); if (!input) return; input.focus(); input.select(); }
function clearSearch() {
  S.query = '';
  const input = $('#search');
  if (input) input.value = '';
  $('.titlebar-search')?.classList.remove('has-text'); refresh();
}
function syncStatus(accounts = calendarMode() ? calendar.syncAccounts() : scopedAccounts()) {
  if (accounts.some((a) => a.syncing)) return { cls: 'busy', text: t('mailbox.sync.syncing'), title: '' };
  const failed = accounts.find((a) => a.error);
  if (failed) return { cls: 'error', text: t('mailbox.sync.failed'), title: `${failed.email}: ${failed.error}` };
  const times = accounts.map((a) => a.lastSync).filter(Boolean);
  if (!times.length) return { cls: '', text: t('mailbox.sync.never'), title: '' };
  const syncedAt = Math.min(...times); const minutes = Math.floor((Date.now() - syncedAt) / 60000);
  const today = new Date(syncedAt).toDateString() === new Date().toDateString();
  const text = minutes < 1 ? t('mailbox.sync.justNow') : minutes < 60 ? t('mailbox.sync.minutesAgo', { count: minutes }) : today ? t('mailbox.sync.time', { time: hhmm(syncedAt) }) : t('mailbox.sync.date', { date: numericDate(syncedAt) });
  return { cls: 'ok', text, title: t('mailbox.sync.tooltip', { date: numericDate(syncedAt), time: hhmm(syncedAt) }) };
}
const footStatus = () => (meetingMode() ? meeting.footStatus() : chatMode() ? chat.footStatus() : syncStatus());
setInterval(() => { if (S.data) renderRailFoot(); }, 30000); // "Updated 2 minutes ago" moves on.
const accountAvatar = (acc) => `<span class="avatar acc" style="--acc:${esc(acc.color || '#6f9cf2')}" aria-hidden="true">${esc((acc.name || acc.email).trim()[0] || '?').toUpperCase()}</span>`;
/* The rail at the window's left edge (styles.css .mode-rail). At its top the sections, Mail, Calendar, Meet and Chat,
 * as icon tabs. Each tab keeps its name for screen readers and shows it in a popover beside it on hover or keyboard
 * focus, with its shortcut and what waits there. The order and Ctrl+1 to 4 match the keyboard handler below. At its foot
 * what belongs to the whole window (renderRailFoot): an update, Jev's sorting, Expand while the sidebar is folded, the
 * sync status, Settings and the account, each with the same popover. */
const MODE_TABS = [
  { value: 'mail', n: 1, icon: 'modeMail', label: () => t('calendar.mode.mail') },
  { value: 'calendar', n: 2, icon: 'modeCalendar', label: () => t('calendar.mode.calendar') },
  { value: 'meeting', n: 3, icon: 'modeMeeting', label: () => t('meeting.mode.label') },
  { value: 'chat', n: 4, icon: 'modeChat', label: () => t('chat.mode.label') }
];
const currentMode = () => (calendarMode() ? 'calendar' : meetingMode() ? 'meeting' : chatMode() ? 'chat' : 'mail');
// Whether the rail shows, in a window that runs. The CSS also hides it on Settings and setup.
function syncModeRail() {
  const shown = modeRailShown(); const rail = $('.mode-rail');
  document.body.classList.toggle('has-mode-rail', shown); syncNavWidth();
  if (!rail || rail.hidden === !shown) return false;
  rail.hidden = !shown;
  return true;
}
/* The nav card's width (styles.css .nav-shell): the rail, and the sidebar while it takes room. The title bar's search
 * and the chat panel over a narrow window start 16px after it. When it changes, the sidebar glides open or shut, and
 * the title bar follows it for as long (body.nav-moving); otherwise the bar keeps still, as when Settings closes. A
 * peeking sidebar floats over the workspace and leaves the card's room as it was. */
let navMoving = 0;
function syncNavWidth() {
  const width = `${modeRailShown() ? NAV_SHELL_W + (S.expanded ? 0 : sidebarWidth()) : 0}px`;
  const was = root.style.getPropertyValue('--nav-shell-w');
  if (was === width) return;
  if (was && was !== '0px' && width !== '0px') {
    document.body.classList.add('nav-moving'); clearTimeout(navMoving);
    navMoving = setTimeout(() => document.body.classList.remove('nav-moving'), 360);
  }
  root.style.setProperty('--nav-shell-w', width);
}
// Sets a container's markup only when it changed, so focus and a hover stay put; the focused control is found again
// by its action when the markup does change.
const railKey = (b) => (b.dataset.mode ? `[data-mode="${b.dataset.mode}"]` : b.dataset.action ? `[data-action="${b.dataset.action}"]` : b.dataset.chSide ? `[data-ch-side="${b.dataset.chSide}"]` : '');
const drawnHtml = new WeakMap();
function patchHtml(el, html) {
  if (!el || drawnHtml.get(el) === html) return false;
  const had = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) ? railKey(document.activeElement) : '';
  el.innerHTML = html; drawnHtml.set(el, html);
  if (had) el.querySelector(had)?.focus({ preventScroll: true });
  return true;
}
function renderModeSwitch() {
  const rail = $('.mode-rail');
  if (!rail || !S.data) return;
  if (syncModeRail()) { root.style.setProperty('--list-w', `${listWidth()}px`); root.style.setProperty('--agent-w', `${agentWidth()}px`); }
  if (rail.hidden) { hideModePop(); return; }
  const top = rail.querySelector('.mode-rail-top'); const shown = shownModes();
  // One section has no tabs: the rail keeps its foot.
  if (shown.length < 2) { if (top.childElementCount) { hideModePop(); top.innerHTML = ''; } } else renderModeTabs(top, shown);
  renderRailFoot();
  if (modePop.btn && modePopOpen()) { const b = modePop.btn.isConnected ? modePop.btn : rail.querySelector(railKey(modePop.btn) || ':not(*)'); if (b) showModePop(b); else hideModePop(); }
}
function renderModeTabs(top, shown) {
  const options = MODE_TABS.filter((o) => shown.includes(o.value)); const labels = options.map((o) => o.label());
  const withChat = shown.includes('chat');
  const all = BASE_MODES.every((m) => shown.includes(m));
  const name = all ? t(withChat ? 'chat.mode.switchLabel' : 'calendar.mode.label') : new Intl.ListFormat(getLocale(), { type: 'disjunction' }).format(labels);
  const shape = `${S.data.settings.language}|${shown.join(',')}`; let el = top.querySelector('.mode-tabs');
  if (!el || el.dataset.shape !== shape) {
    hideModePop();
    const mod = globalThis.mail?.platform === 'darwin' ? 'Meta' : 'Control';
    top.innerHTML = `<div class="mode-tabs" role="tablist" aria-orientation="vertical" aria-label="${esc(name)}"><span class="mode-thumb" aria-hidden="true"></span>${options.map((o, i) => `<button type="button" role="tab" data-mode="${esc(o.value)}" aria-keyshortcuts="${mod}+${o.n}"><span class="mode-ic" aria-hidden="true">${icons[o.icon]}</span><span class="sr-only mode-label">${esc(labels[i])}</span></button>`).join('')}</div>`;
    el = top.querySelector('.mode-tabs'); el.dataset.shape = shape;
  }
  // One Tab stop, on the chosen section; the arrow keys reach the others (bindModeTabs). The tile glides to it in CSS.
  const tabs = [...el.querySelectorAll('[role="tab"]')]; const on = tabs.findIndex((b) => b.dataset.mode === prefs.mode);
  tabs.forEach((b, i) => { b.setAttribute('aria-selected', String(i === on)); b.tabIndex = i === Math.max(0, on) ? 0 : -1; });
  el.style.setProperty('--y', `${Math.max(0, on) * MODE_TAB_STEP}px`); el.classList.toggle('no-thumb', on < 0);
  for (const tab of tabs) tabBadge(tab, modeBadge(tab.dataset.mode));
}
/* Who the window works as: in Chat the workspace (chat.js workspaceRow), elsewhere the mail account in view, or all of
 * them. The rail's foot shows it as a 32px tile and the sidebar's foot as a name and a line under it, level with the
 * tile; both open the same menu. */
function accountInfo() {
  if (chatMode()) {
    const w = chat.workspaceRow();
    if (w) return { attrs: 'data-ch-side="workspaces"', cls: 'ch-ws-switch', avatar: w.tile, name: w.name, sub: w.sub, title: w.title };
  }
  const accounts = S.data?.accounts || [];
  if (!accounts.length) return null;
  const current = account(S.scope);
  if (current) return { attrs: 'data-action="accounts"', avatar: accountAvatar(current), name: current.name || current.email.split('@')[0], sub: current.email, title: current.email };
  const all = t('mailbox.search.allAccounts');
  return { attrs: 'data-action="accounts"', avatar: allAccountsAvatar(), name: all, sub: t('mailbox.sidebar.accountCount', { count: accounts.length }), title: all };
}
const allAccountsAvatar = () => `<span class="avatar acc all" aria-hidden="true">${icons.inbox}</span>`;
// A newer version: Restart once it has downloaded, otherwise its download page (or nothing while it downloads).
function updateInfo() {
  const u = S.updates && S.updates.available;
  if (!u) return null;
  const install = S.updates.install && S.updates.install.version === u.version ? S.updates.install : null;
  if (install && install.status === 'ready') return { action: 'update-install', icon: 'sync', name: t('updates.button.restart'), note: t('updates.button.restartTitle', { version: u.version }) };
  if (S.updates.install && (!install || install.status !== 'failed') && u.feed) return null;
  return { action: 'update', icon: 'download', name: t('updates.button.label', { version: u.version }), note: t('updates.button.title', { version: u.version }) };
}
// A rail button carries its popover's text (showModePop) and no title, so there is one tooltip.
const popAttrs = (name, note = '') => `data-pop="${esc(name)}"${note ? ` data-pop-note="${esc(note)}"` : ''}`;
function renderRailFoot() {
  const foot = $('.mode-rail-foot');
  if (!foot || !S.data) return;
  const status = footStatus(); const acc = accountInfo(); const update = updateInfo();
  const folded = sidebarCollapsed() && !sidebarPeek; const expand = t('mailbox.sidebar.expand'); const settings = t('settings.title.short');
  const html = (update ? `<button type="button" class="rail-btn rail-update" data-action="${update.action}" aria-label="${esc(update.name)}" ${popAttrs(update.name, update.note)}>${icons[update.icon]}</button>` : '')
    + sortStatusHtml()
    + (folded ? `<button type="button" class="rail-btn" data-action="collapse" aria-expanded="false" aria-label="${esc(expand)}" ${popAttrs(expand)}>${icons.panelLeft}</button>` : '')
    + `<button type="button" class="rail-btn sync-status ${status.cls}" data-action="sync" ${popAttrs(status.text, status.title)}>${icons.sync}<span class="dot" aria-hidden="true"></span><span class="t sr-only">${esc(status.text)}</span></button>`
    + `<button type="button" class="rail-btn" data-action="settings" aria-label="${esc(settings)}" ${popAttrs(settings)}>${icons.settings}</button>`
    + (acc ? `<button type="button" class="rail-avatar" ${acc.attrs} aria-haspopup="menu" aria-label="${esc(acc.title)}" ${popAttrs(acc.name, acc.sub)}>${acc.avatar}</button>` : '');
  // Jev's sorting repaints its slot in place (sort-activity.js); the markup kept for comparison is the one drawn here.
  if (!patchHtml(foot, html)) return;
  if (modePop.btn && modePopOpen() && !modePop.btn.isConnected) { const b = foot.querySelector(railKey(modePop.btn) || ':not(*)'); if (b) showModePop(b); else hideModePop(); }
}
// The sidebar's head names the section and folds the sidebar; its foot is the account (accountInfo).
function renderSidebarFrame() {
  const name = MODE_TABS.find((o) => o.value === currentMode()).label(); const collapse = t('mailbox.sidebar.collapse');
  patchHtml($('.sidebar-head'), `<h2 class="sidebar-title">${esc(name)}</h2><button type="button" class="icon-btn sm" data-action="collapse" aria-expanded="true" title="${esc(collapse)}" aria-label="${esc(collapse)}">${icons.panelLeft}</button>`);
  const acc = accountInfo();
  patchHtml($('.sidebar-foot-row'), acc ? `<button type="button" class="sidebar-account${acc.cls ? ` ${acc.cls}` : ''}" ${acc.attrs} aria-haspopup="menu" title="${esc(acc.title)}"><span class="who"><span class="name">${esc(acc.name)}</span><span class="email">${esc(acc.sub)}</span></span><span class="more" aria-hidden="true">${icons.chevronUpDown}</span></button>` : '');
}
/* Folds the sidebar away, or brings it back. Where the window can't give it room, below 1100px or beside the docked
 * chat panel, it opens over the workspace instead (styles.css .shell.peek), until a choice in it, a press outside it or
 * Escape puts it away. The focus moves from the control that went to the one that took its place. */
function toggleSidebar() {
  const wasFolded = sidebarCollapsed() && !sidebarPeek;
  const refocus = document.activeElement instanceof Element && document.activeElement.matches('[data-action="collapse"]');
  if (sidebarPeek) sidebarPeek = false;
  else {
    const was = sidebarCollapsed();
    if (prefs.agentOpen) prefs.sidebarWithAgent = was; else prefs.sidebarCollapsed = !was;
    savePrefs();
    sidebarPeek = was && sidebarCollapsed();
  }
  renderShell(); renderSidebar();
  if (refocus) $(wasFolded ? '.sidebar-head [data-action="collapse"]' : '.mode-rail [data-action="collapse"]')?.focus();
}
function closePeek({ focus = false } = {}) {
  if (!sidebarPeek) return;
  sidebarPeek = false; renderShell(); renderRailFoot();
  if (focus) $('.mode-rail [data-action="collapse"]')?.focus();
}
// What waits in a section: booking requests on Calendar in orange, chat messages for you in accent or a dot for other
// unread chat. The tab shows the count on its corner, its accessible name says it, and the popover spells it out.
function modeBadge(mode) {
  if (mode === 'calendar') {
    const count = calendar.requestCount();
    return count ? { text: count > 99 ? '99+' : String(count), label: t('calendar.mode.calendarRequests', { count }), note: t('calendar.mode.requestsNote', { count }), tone: 'warn' } : null;
  }
  if (mode !== 'chat') return null;
  const b = chat.modeBadge();
  if (b && b.count) return { text: b.text, cls: 'is-mention', label: t('chat.mode.badgeCount', { count: b.count }), note: t('chat.mode.mentionsNote', { count: b.count }), tone: 'accent' };
  return b && b.dot ? { dot: true, label: t('chat.mode.badgeUnread'), note: t('chat.mode.unreadNote'), tone: 'accent' } : null;
}
function tabBadge(tab, badge) {
  if (!tab) return;
  let pill = tab.querySelector('.mode-badge'); let dot = tab.querySelector('.mode-dot');
  if (!badge) { pill?.remove(); dot?.remove(); tab.removeAttribute('aria-label'); return; }
  if (badge.dot) {
    pill?.remove();
    if (!dot) { dot = document.createElement('span'); dot.className = 'mode-dot'; dot.setAttribute('aria-hidden', 'true'); tab.appendChild(dot); }
  } else {
    dot?.remove();
    if (!pill) { pill = document.createElement('span'); pill.setAttribute('aria-hidden', 'true'); tab.appendChild(pill); }
    pill.className = `mode-badge ${badge.cls || ''}`.trim(); pill.textContent = badge.text;
  }
  tab.setAttribute('aria-label', badge.label);
}
/* The rail's popover (styles.css .mode-rail-pop), 8px right of the button and centred on it. A tab shows the section's
 * name, its shortcut and what waits there; a button at the foot shows its data-pop line and data-pop-note under it.
 * The pointer opens it after 60ms, so a pass over the rail on the way to the sidebar shows nothing; once it shows, it
 * follows the pointer from button to button at once. Keyboard focus opens it at once. A press, Escape, leaving the rail
 * or the focus leaving the button closes it. The buttons have no title, so no second tooltip. */
const modePop = { el: null, btn: null, timer: 0, leave: 0 };
const modePopOpen = () => Boolean(modePop.el && modePop.el.matches(':popover-open'));
const modeTabOf = (node) => (node instanceof Element ? node.closest('.mode-rail [role="tab"]') : null);
const railBtnOf = (node) => (node instanceof Element ? node.closest('.mode-rail button') : null);
function railPopHtml(btn) {
  const o = MODE_TABS.find((m) => m.value === btn.dataset.mode);
  if (o) {
    const badge = modeBadge(o.value);
    return `<span class="mode-rail-pop-row"><span class="mode-rail-pop-name">${esc(o.label())}</span><kbd>${esc(shortcutLabel(`Ctrl+${o.n}`))}</kbd></span>${badge ? `<span class="mode-rail-pop-note is-${badge.tone}"><i aria-hidden="true"></i>${esc(badge.note)}</span>` : ''}`;
  }
  // Jev's sorting repaints its line in place (sort-activity.js), so the popover reads it from the button.
  const sorting = btn.dataset.action === 'sort-activity';
  const name = sorting ? t('categories.activity.show') : btn.dataset.pop;
  const note = sorting ? [btn.querySelector('.t')?.textContent, btn.querySelector('.n')?.textContent].filter(Boolean).join(' · ') : btn.dataset.popNote;
  if (!name) return '';
  return `<span class="mode-rail-pop-row"><span class="mode-rail-pop-name">${esc(name)}</span></span>${note ? `<span class="mode-rail-pop-note">${esc(note)}</span>` : ''}`;
}
function showModePop(btn) {
  clearTimeout(modePop.timer); clearTimeout(modePop.leave); modePop.timer = modePop.leave = 0;
  const html = btn && btn.isConnected ? railPopHtml(btn) : '';
  if (!html) return hideModePop();
  if (!modePop.el) {
    modePop.el = document.createElement('div'); modePop.el.className = 'mode-rail-pop';
    modePop.el.setAttribute('popover', 'manual'); modePop.el.setAttribute('role', 'tooltip'); document.body.appendChild(modePop.el);
  }
  const pop = modePop.el;
  modePop.btn = btn;
  pop.innerHTML = html;
  if (!pop.matches(':popover-open')) pop.showPopover();
  const r = btn.getBoundingClientRect(); const h = pop.offsetHeight; // Its layout height: the entry animation scales it.
  pop.style.left = `${Math.round(r.right + 8)}px`;
  pop.style.top = `${Math.round(Math.max(8, Math.min(window.innerHeight - h - 8, r.top + (r.height - h) / 2)))}px`;
}
function hideModePop() {
  clearTimeout(modePop.timer); clearTimeout(modePop.leave); modePop.timer = modePop.leave = 0; modePop.btn = null;
  if (modePopOpen()) modePop.el.hidePopover();
}
// Back to the button the keyboard is on, if any, when the pointer leaves the buttons.
function settleModePop() {
  const btn = railBtnOf(document.activeElement);
  if (btn && btn.matches(':focus-visible')) showModePop(btn); else hideModePop();
}
// The rail's foot and the sidebar's controls that act on the whole window.
function windowAction(btn) {
  switch (btn.dataset.action) {
    case 'accounts': accountMenu(btn); return true;
    case 'settings': openSettings(ctx); return true;
    case 'sync':
      if (meetingMode()) openSettings(ctx, { view: 'meetings' });
      else if (chatMode()) chat.reconnect();
      else if (calendarMode()) calendar.syncNow(); else syncNow();
      return true;
    case 'collapse': toggleSidebar(); return true;
    case 'update': api('updatesOpen'); return true;
    case 'update-install': api('updatesInstall'); return true;
    case 'sort-activity': toggleSortPanel(btn); return true;
    default: return false;
  }
}
let modeTabsBound = false;
function bindModeTabs() {
  if (modeTabsBound) return;
  modeTabsBound = true;
  const rail = $('.mode-rail');
  rail.addEventListener('click', (e) => {
    const btn = railBtnOf(e.target);
    if (!btn) return;
    hideModePop();
    if (btn.dataset.mode) {
      // The chosen section again, with the sidebar folded: the sidebar comes back.
      if (btn.dataset.mode === prefs.mode && sidebarCollapsed()) return toggleSidebar();
      return setMode(btn.dataset.mode);
    }
    if (btn.dataset.chSide) { if (chatMode()) chat.sidebarClick(btn, e); return; }
    windowAction(btn);
  });
  rail.addEventListener('pointerdown', () => hideModePop());
  rail.addEventListener('pointerover', (e) => {
    const btn = railBtnOf(e.target);
    if (!btn || e.pointerType === 'touch') return;
    clearTimeout(modePop.leave); modePop.leave = 0;
    if (modePopOpen()) { if (btn !== modePop.btn) showModePop(btn); return; }
    clearTimeout(modePop.timer); modePop.timer = setTimeout(() => showModePop(btn), 60);
  });
  rail.addEventListener('pointerout', (e) => {
    if (!railBtnOf(e.target) || railBtnOf(e.relatedTarget)) return;
    clearTimeout(modePop.timer); modePop.timer = 0;
    if (!modePopOpen()) return;
    // The 4px between two buttons keeps it a moment, so gliding down the rail doesn't flicker; leaving the rail doesn't.
    if (e.relatedTarget instanceof Node && rail.contains(e.relatedTarget)) { clearTimeout(modePop.leave); modePop.leave = setTimeout(settleModePop, 90); } else settleModePop();
  });
  rail.addEventListener('focusin', (e) => { const btn = railBtnOf(e.target); if (btn && btn.matches(':focus-visible')) showModePop(btn); });
  rail.addEventListener('focusout', (e) => { if (!railBtnOf(e.relatedTarget) && modePop.btn === e.target) hideModePop(); });
  rail.addEventListener('keydown', (e) => {
    const btn = railBtnOf(e.target);
    if (!btn || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    // Enter and Space press the button; the section's own keys (the calendar's Enter) must not take them.
    if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); return; }
    const tab = modeTabOf(btn);
    if (!tab) return;
    const tabs = [...rail.querySelectorAll('[role="tab"]')]; const i = tabs.indexOf(tab); const n = tabs.length;
    const next = { ArrowDown: tabs[(i + 1) % n], ArrowUp: tabs[(i - 1 + n) % n], Home: tabs[0], End: tabs[n - 1] }[e.key];
    if (!next) return;
    e.preventDefault(); e.stopPropagation(); next.focus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (modePopOpen()) {
      hideModePop();
      if (railBtnOf(e.target)) { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    // Escape puts the peeking sidebar away, after any menu or dialog of its own.
    if (sidebarPeek && !menuOpen() && !sortPanelOpen() && !document.querySelector('.page, .scrim')) { e.preventDefault(); e.stopPropagation(); closePeek({ focus: true }); }
  }, true);
  // A press on the workspace, the chat panel or the title bar puts the peeking sidebar away.
  document.addEventListener('pointerdown', (e) => {
    if (sidebarPeek && e.target instanceof Element && e.target.closest('.workspace, .agentpane, .agent-divider, .titlebar')) closePeek();
  }, true);
  window.addEventListener('blur', () => hideModePop()); window.addEventListener('resize', () => hideModePop());
}
function setMode(mode) {
  if (mode === prefs.mode || !modeShown(mode)) return;
  if (chatOnly() && mode !== 'chat') { openSetup(ctx, { added: () => setMode(modeShown('mail') ? 'mail' : mode), offerChatOnly: true }); return; }
  switchMode(mode);
}
function switchMode(mode) {
  const was = prefs.mode;
  prefs.mode = mode; savePrefs(); closeMenu(); renderShell(); renderSidebar();
  if (was === 'calendar') calendar.hide();
  if (was === 'meeting') meeting.hide();
  if (was === 'chat') chat.hide();
  if (mode === 'calendar') calendar.show();
  else if (mode === 'meeting') meeting.show(); else if (mode === 'chat') chat.show(); else { renderList(); $('.list-scroll')?.focus(); }
  agentViewChanged();
}
function openMeeting(id) {
  if (!id || !S.data || !S.data.accounts.length) return;
  if (!modeShown('meeting')) return modeOffNotice('meeting', { run: () => openMeeting(id) });
  setMode('meeting'); meeting.open(id);
}
let mailDrag = false, sidebarStale = false;
function startMailDrag() { mailDrag = true; document.body.classList.add('dragging-mail'); afterDrag(endMailDrag); }
function endMailDrag() {
  if (!mailDrag) return;
  mailDrag = false; document.body.classList.remove('dragging-mail');
  $$('.nav-item.drop-target').forEach((x) => x.classList.remove('drop-target'));
  if (sidebarStale) renderSidebar();
}
/* What the sidebar lists, which the list's title menu lists too while the sidebar is folded (viewMenu): the views
 * nobody hid, with an account's own folders such as Archive only where an account in view has one, the inbox's
 * categories and the folders the account made itself. */
function mailViews() {
  const hidden = new Set(S.data.settings.hiddenViews || []);
  const roles = new Set(scopedAccounts().flatMap((a) => a.folders.map((f) => f.role)));
  return VIEWS.filter((v) => !hidden.has(v.id) && (!v.role || roles.has(v.id)));
}
const inboxCategories = () => (S.categories && S.categories.enabled ? S.categories.categories : []);
function userFolders(acc) {
  const hidden = new Set(S.data.settings.hiddenViews || []);
  return acc ? acc.folders.filter((f) => !f.role && !hidden.has(`folder:${f.path}`)) : [];
}
const categoryUnread = (c) => (S.view === 'inbox' ? S.list.filter((m) => m.unread && m.category === c.id).length : 0);
const viewCurrent = (id) => S.view === id && !(id === 'inbox' && inboxCategories().length && S.category);
const categoryCurrent = (c) => S.view === 'inbox' && S.category === c.id;
const folderCurrent = (path) => S.view === 'folder' && S.folder === path;
const countText = (n) => (n > 999 ? '999+' : String(n));
// A category of the inbox in view only filters the list; another view, category or folder loads its own.
function goToView(view, category = null) {
  if (view === 'inbox') S.category = category || null;
  if (category && S.view === 'inbox' && !S.query.trim()) {
    clearChecks(); S.filter = 'all'; renderSidebar(); renderList();
    return reconcileReader();
  }
  S.view = view; S.folder = null;
  return changeView();
}
function goToFolder(path) { S.view = 'folder'; S.folder = path; changeView(); api('openFolder', S.scope, path).catch((err) => toast(err.message)); }
/* The folded sidebar's views, folders and accounts, from the list's title (renderListHead), each with the sidebar's
 * icon, count and current mark. A choice puts the focus in the list, as a new section does (switchMode). */
function viewMenu(anchor) {
  const counts = S.counts || { views: {}, folders: {} };
  const then = (go) => () => { go(); $('.list-scroll')?.focus(); };
  const items = [];
  for (const v of mailViews()) {
    const n = (v.count && counts.views[v.id]) || 0;
    items.push({ icon: v.icon, label: v.label, hint: n ? countText(n) : '', current: viewCurrent(v.id), action: then(() => goToView(v.id)) });
    if (v.id !== 'inbox') continue;
    for (const c of inboxCategories()) {
      const unread = categoryUnread(c);
      items.push({ icon: `<span class="cdot" style="--cat:${esc(c.color)}"></span>`, label: c.name, hint: unread ? countText(unread) : '', current: categoryCurrent(c), action: then(() => goToView('inbox', c.id)) });
    }
  }
  const folders = userFolders(account(S.scope));
  if (folders.length) {
    items.push({ separator: true }, { heading: t('mailbox.layout.folders') });
    for (const f of folders) {
      const n = counts.folders[f.path] || 0;
      items.push({ icon: `<span class="fdot" style="--h:${hue(f.name)}"></span>`, label: f.name, hint: n ? countText(n) : '', current: folderCurrent(f.path), action: then(() => goToFolder(f.path)) });
    }
  }
  if (S.data.accounts.length > 1) {
    const accounts = [{ ...allAccountsItem(), icon: allAccountsAvatar() }, ...S.data.accounts.map(accountItem)];
    items.push({ separator: true }, { heading: t('mailbox.layout.accounts') }, ...accounts.map((a) => ({ ...a, action: then(a.action) })));
  }
  showMenu(anchor, items, { align: 'left' });
}
function renderSidebar() {
  if (mailDrag) { sidebarStale = true; return; }
  sidebarStale = false; renderModeSwitch(); renderSidebarFrame();
  const other = calendarMode() ? calendar : meetingMode() ? meeting : chatMode() ? chat : null;
  if (other) { $('.sidebar-main').innerHTML = other === chat ? chat.sidebarHtml({ switcher: false }) : other.sidebarHtml(); return; }
  const el = $('.sidebar-main'); const counts = S.counts; const current = account(S.scope);
  const countHtml = (v, n) => (!v.count || !n ? '' : `<span class="count ${v.count}" aria-label="${esc(t(v.id === 'drafts' ? 'mailbox.sidebar.draftCount' : 'mailbox.sidebar.unreadCount', { count: n }))}">${countText(n)}</span>`);
  const subs = inboxCategories();
  const subRows = () => subs.map((c) => {
    const on = categoryCurrent(c); const n = categoryUnread(c);
    const off = c.inbox === false;
    const mark = off ? `<span class="cat-off" role="img" aria-label="${esc(t('mailbox.categories.hidden'))}">${icons.eyeOff}</span>` : '';
    return `<button class="nav-item nav-sub ${on ? 'active' : ''}" data-view="inbox" data-category="${esc(c.id)}" style="--cat:${esc(c.color)}" title="${esc(off ? t('mailbox.categories.hiddenTitle', { name: c.name }) : c.name)}"><span class="ic"><span class="cdot"></span></span><span class="label">${esc(c.name)}</span>${mark}${n ? `<span class="count">${n}</span>` : ''}</button>`;
  }).join('');
  const viewRows = mailViews().map((v) => {
    const active = viewCurrent(v.id);
    return `<button class="nav-item ${active ? 'active' : ''}" data-view="${v.id}" ${v.drop ? `data-drop-role="${v.drop}"` : ''} title="${esc(v.label)}" ${active ? 'aria-current="page"' : ''}><span class="ic">${icons[v.icon]}</span><span class="label">${esc(v.label)}</span>${countHtml(v, counts.views[v.id] || 0)}</button>${v.id === 'inbox' ? subRows() : ''}`;
  }).join('');
  let folderRows = '';
  if (current) {
    folderRows = `<div class="nav-section"><span data-i18n="mailbox.layout.folders">${esc(t('mailbox.layout.folders'))}</span><button class="icon-btn xs" data-action="new-folder" data-i18n-title="mailbox.folders.new" title="${esc(t('mailbox.folders.new'))}">${icons.plus}</button></div>` + userFolders(current).map((f) => {
      const active = folderCurrent(f.path); const n = counts.folders[f.path] || 0;
      return `<button class="nav-item ${active ? 'active' : ''}" data-folder="${esc(f.path)}" data-drop-path="${esc(f.path)}" title="${esc(f.name)}" ${active ? 'aria-current="page"' : ''}><span class="ic fdot" style="--h:${hue(f.name)}"><i></i><b>${esc(initials({ name: f.name }).slice(0, 1))}</b></span><span class="label">${esc(f.name)}</span>${n ? `<span class="count muted">${countText(n)}</span>` : ''}</button>`;
    }).join('');
  }
  el.innerHTML = `
    <button class="btn compose-btn" data-action="compose" title="${esc(tip(t('composer.titles.new'), 'compose'))}">${icons.compose}<span data-i18n="composer.titles.new">${esc(t('composer.titles.new'))}</span>${keyLabel('compose') ? `<kbd class="side-kbd" aria-hidden="true">${esc(keyLabel('compose'))}</kbd>` : ''}</button>
    <nav class="nav" data-i18n-aria-label="mailbox.layout.folders" aria-label="${esc(t('mailbox.layout.folders'))}">${viewRows}${folderRows}</nav>`;
}
function accountItem(a) {
  const name = (a.name || '').trim(); const counts = S.counts?.accounts || {};
  return { icon: accountAvatar(a), label: name || a.email, sub: name && name.toLowerCase() !== a.email.toLowerCase() ? a.email : '', hint: counts[a.id] ? String(counts[a.id]) : '', current: S.scope === a.id, action: () => switchScope(a.id) };
}
const allAccountsItem = () => ({ icon: 'inbox', label: t('mailbox.search.allAccounts'), hint: S.counts?.all ? String(S.counts.all) : '', current: S.scope === 'all', action: () => switchScope('all') });
function accountMenu(anchor) {
  const accounts = S.data.accounts;
  const items = accounts.map(accountItem);
  if (accounts.length > 1) items.push(allAccountsItem());
  items.push({ separator: true });
  items.push({ icon: 'plus', get label() { return t('settings.accounts.add'); }, action: () => openSetup(ctx, { first: false }) });
  items.push({ icon: 'settings', get label() { return t('settings.accounts.overview'); }, action: () => openSettings(ctx) });
  showMenu(anchor, items, sideMenuPlace(anchor));
}
function switchScope(scope) { S.scope = scope; if (S.view === 'folder') { S.view = 'inbox'; S.folder = null; } changeView(); }
function bindSidebar() {
  const el = $('.sidebar');
  el.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (calendarMode() && calendar.sidebarClick(t)) return;
    if (meetingMode() && meeting.sidebarClick(t)) return;
    if (chatMode() && chat.sidebarClick(t, e)) return;
    if (windowAction(t)) return;
    if (t.dataset.action === 'compose') return compose({ mode: 'new' });
    if (t.dataset.action === 'new-folder') return newFolder();
    if (t.dataset.view) return goToView(t.dataset.view, t.dataset.category);
    if (t.dataset.folder) goToFolder(t.dataset.folder);
  });
  // A choice that leaves the sidebar, a view, a folder, a room, a meeting, a day or something new to write, puts the
  // peeking sidebar away once it has been made.
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (sidebarPeek && b && b.matches('[data-view], [data-folder], [data-ch-open], [data-mt-open], [data-mini-day], [data-action="compose"], [data-cal="new"], [data-ch-side="new-message"], [data-mt-side="record"]')) closePeek();
  });
  const target = (e) => e.target.closest('[data-drop-role], [data-drop-path]'); // Taken on dragenter as well as dragover: Chromium refuses a drop after an untaken dragenter (as in agent/panel.js).
  const accept = (e) => {
    const t = target(e);
    if (!t || !e.dataTransfer.types.includes('application/x-rukoo-ids')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    $$('.nav-item.drop-target').forEach((x) => x !== t && x.classList.remove('drop-target'));
    t.classList.add('drop-target');
  };
  el.addEventListener('dragenter', accept); el.addEventListener('dragover', accept);
  el.addEventListener('dragleave', (e) => { const t = target(e); if (t && !t.contains(e.relatedTarget)) t.classList.remove('drop-target'); });
  el.addEventListener('drop', (e) => {
    const t = target(e);
    $$('.nav-item.drop-target').forEach((x) => x.classList.remove('drop-target'));
    if (!t) return;
    e.preventDefault();
    let ids = [];
    try { ids = JSON.parse(e.dataTransfer.getData('application/x-rukoo-ids')); } catch (_) { return; }
    const list = ids.map(byId).filter(Boolean); const label = t.querySelector('.label')?.textContent || '';
    if (t.dataset.dropRole === 'trash') return removeMessages(list);
    if (t.dataset.dropRole) return moveMessages(list, { role: t.dataset.dropRole }, label);
    moveMessages(list, { path: t.dataset.dropPath, accountId: S.scope }, label);
  });
}
function changeView() {
  S.query = ''; S.filter = 'all'; S.keptId = null; S.checked.clear(); S.picking = false; newRows.clear(); S.autoOpen = true;
  if (S.selectedId || S.dropped) closeReader();
  const input = $('#search');
  if (input) input.value = '';
  $('.list-scroll')?.scrollTo(0, 0); refresh();
}
async function newFolder() {
  const name = await promptDialog(t('mailbox.folders.new'), '', { placeholder: t('mailbox.folders.name') });
  if (!name || !name.trim()) return;
  try {
    const path = await api('createFolder', S.scope, name);
    toast(t('mailbox.folders.created', { name: name.trim() })); S.view = 'folder'; S.folder = path; changeView();
  } catch (err) { toast(err.message, 5000); }
}
function senderLine(m) {
  if (m.role === 'sent' || m.role === 'drafts') {
    const names = (m.to || []).map(person).filter(Boolean);
    return names.length ? t('mailbox.list.sentTo', { recipients: names.join(', ') }) : t('mailbox.message.noRecipient');
  }
  return person(m.from) || t('mailbox.message.unknownSender');
}
const waitingForServer = () => Boolean(S.query.trim() && S.server && S.server.state === 'searching' && !rows().length);
function listTitle() {
  if (S.query.trim()) {
    const query = S.query.trim(); const scope = S.searchScope === 'view' ? viewLabel() : searchScopeLabel().toLowerCase();
    const sub = waitingForServer() ? t('mailbox.search.summaryWaiting', { query, scope }) : t('mailbox.search.summary', { count: rows().length, query, scope });
    return { title: t('mailbox.search.results'), sub };
  }
  const acc = account(S.scope);
  const unread = ['inbox', 'folder', 'vip', 'junk', 'archive'].includes(S.view) ? categoryRows().filter((m) => m.unread).length : 0;
  const where = acc ? acc.email : t('mailbox.search.allAccounts'); const cat = categoriesOn() && categoryOf(S.category);
  if (cat) {
    const n = categoryRows().filter((m) => m.unread).length;
    return { title: cat.name, sub: n ? t('mailbox.list.unreadSummary', { count: n, scope: where }) : where, color: cat.color };
  }
  const older = S.view === 'inbox' ? S.counts?.olderUnread || 0 : 0;
  if (older) {
    return {
      title: viewLabel(),
      sub: unread ? t('mailbox.list.unreadSummaryOlder', { count: unread, older, scope: where }) : t('mailbox.list.olderUnreadSummary', { older, scope: where }),
      hint: t('mailbox.list.olderUnreadHint', { count: older, kept: S.counts.inboxLimit })
    };
  }
  return { title: viewLabel(), sub: unread ? t('mailbox.list.unreadSummary', { count: unread, scope: where }) : where };
}
const drawn = new WeakMap();
function drawHtml(el, html) { if (drawn.get(el) === html) return; el.innerHTML = html; drawn.set(el, html); }
/* With the sidebar folded the title opens its views, folders and accounts (viewMenu), and New message sits before Sync.
 * Searching, the title names the results and stays plain. renderShell draws the head again when the fold changes. */
function renderListHead() {
  const head = $('.list-head'); const { title, sub, hint, color } = listTitle();
  const searching = Boolean(S.query.trim()); const folded = sidebarCollapsed() && !sidebarPeek;
  headFolded = folded;
  head.classList.toggle('cat-head', Boolean(color));
  if (color) head.style.setProperty('--cat', color); else head.style.removeProperty('--cat');
  const menuTip = t(S.data.accounts.length > 1 ? 'mailbox.layout.foldersAndAccounts' : 'mailbox.layout.folders');
  const heading = folded && !searching
    ? `<h1 class="has-menu"><button type="button" class="list-title-btn" data-action="view-menu" aria-haspopup="menu" title="${esc(menuTip)}"><span class="list-title-text">${esc(title)}</span><span class="list-title-chev" aria-hidden="true">${icons.chevronDown}</span></button></h1>`
    : `<h1>${esc(title)}</h1>`;
  const newMessage = t('composer.titles.new');
  drawHtml(head, `<div class="list-title">${heading}<div class="sub"${hint ? ` title="${esc(hint)}"` : ''}>${esc(sub)}</div></div>
    ${searching ? `<button class="tbtn" data-action="search-clear" data-i18n-title="mailbox.search.clearShortcut" title="${esc(t('mailbox.search.clearShortcut'))}">${icons.close}<span data-i18n="common.actions.clear">${esc(t('common.actions.clear'))}</span></button>` : ''}
    ${folded ? `<button class="icon-btn list-compose-btn" data-action="compose" title="${esc(tip(newMessage, 'compose'))}" aria-label="${esc(newMessage)}">${icons.compose}</button>` : ''}
    <button class="icon-btn" data-action="sync" title="${esc(tip(t('mailbox.actions.sync'), 'sync'))}">${icons.sync}</button>
    <button class="icon-btn" data-action="list-more" data-i18n-title="common.actions.moreOptions" title="${esc(t('common.actions.moreOptions'))}" aria-haspopup="menu">${icons.more}</button>`);
}
function renderListTools() {
  const tools = $('.list-tools');
  if (S.checked.size) {
    const n = S.checked.size;
    const all = rows().length > 0 && rows().every((m) => S.checked.has(m.id));
    const list = checkedMessages();
    const anyUnread = list.some((m) => m.unread);
    const canArchive = list.some((m) => account(m.accountId)?.archive && m.role !== 'archive');
    tools.className = 'list-tools selecting';
    drawHtml(tools, `<button class="check ${all ? 'on' : 'some'}" data-action="check-all" title="${all ? t('mailbox.selection.none') : tip(t('mailbox.selection.all'), 'selectAll')}" role="checkbox" aria-checked="${all ? 'true' : 'mixed'}">${icons.check}</button>
      <span class="sel-count">${esc(t('mailbox.selection.count', { count: n }))}</span> <span class="spacer"></span>
      <button class="icon-btn" data-bulk="${anyUnread ? 'read' : 'unread'}" title="${esc(anyUnread ? tip(t('mailbox.actions.read'), readKey(true)) : tip(t('mailbox.actions.unread'), readKey(false)))}">${anyUnread ? icons.mailOpen : icons.markUnread}</button>
      <button class="icon-btn" data-bulk="star" data-i18n-title="mailbox.actions.star" title="${esc(t('mailbox.actions.star'))}">${icons.star}</button>
      <button class="icon-btn" data-bulk="move" title="${esc(tip(t('common.actions.move'), 'move'))}">${icons.move}</button>
      ${canArchive ? `<button class="icon-btn" data-bulk="archive" title="${esc(tip(t('common.actions.archive'), 'archive'))}">${icons.archive}</button>` : ''}
      <button class="icon-btn" data-bulk="delete" title="${esc(tip(t('common.actions.delete'), 'delete'))}">${icons.trash}</button>
      <button class="icon-btn" data-bulk="more" data-i18n-title="reader.actions.more" title="${esc(t('reader.actions.more'))}" aria-haspopup="menu">${icons.more}</button>
      <button class="icon-btn" data-bulk="clear" data-i18n-title="mailbox.selection.clearShortcut" title="${esc(t('mailbox.selection.clearShortcut'))}">${icons.close}</button>`);
    return;
  }
  tools.className = 'list-tools';
  const list = categoryRows(); const flag = { unread: 'unread', starred: 'starred', attachments: 'hasAttachments' };
  const n = (id) => (flag[id] ? list.filter((m) => m[flag[id]]).length : 0);
  drawHtml(tools, `<div class="filters" role="tablist" data-i18n-aria-label="mailbox.filters.label" aria-label="${esc(t('mailbox.filters.label'))}">${FILTERS.map((f) => {
    const c = n(f.id);
    return `<button class="filter ${S.filter === f.id ? 'active' : ''}" role="tab" aria-selected="${S.filter === f.id}" data-filter="${f.id}">${esc(f.label)}${c ? `<span class="n">${c}</span>` : ''}</button>`;
  }).join('')}</div>`);
}
const leaving = new Set(), LEAVE_MS = 320, LEAVE_STUCK_MS = 3 * LEAVE_MS;
let leavingSince = 0;
function renderList() {
  if (swipeHeld()) { holdRender(); return; }
  if (leaving.size) { if (Date.now() - leavingSince < LEAVE_STUCK_MS) return; leaving.clear(); }
  renderShell(); renderListHead();
  let pruned = false;
  if (categoriesOn() && S.checked.size) {
    const shown = new Set(categoryRows().map((m) => m.id));
    for (const id of S.checked) if (!shown.has(id)) pruned = S.checked.delete(id) || pruned;
  }
  renderListTools();
  const scroll = $('.list-scroll');
  scroll.innerHTML = listHtml(); syncActiveRow(scroll); renderShell(); updateNewPill();
  if (pruned) { if (S.checked.size > 1 || $('.reader .multi')) renderReader(); agentViewChanged(); }
}
function stackKey(m) {
  if (m.role === 'sent' || m.role === 'drafts' || m.unread) return null;
  const address = ((m.from && m.from.address) || '').toLowerCase();
  return address ? `${m.accountId}|${address}` : null;
}
const sortedByDate = () => S.data.settings.sort === 'date-desc' || S.data.settings.sort === 'date-asc';
function stackLayout() {
  const list = rows(); const out = { heads: new Map(), hidden: new Set(), members: new Set(), headOf: new Map() };
  if (!S.data.settings.stackSenders || !sortedByDate() || S.query.trim()) return out;
  for (let i = 0; i < list.length; ) {
    const key = stackKey(list[i]); const day = groupLabel(list[i].date); let j = i + 1;
    if (key) while (j < list.length && stackKey(list[j]) === key && groupLabel(list[j].date) === day) j++;
    const rest = list.slice(i + 1, j);
    if (key && rest.length >= 2) {
      const id = `${day}|${key}`;
      const forced = rest.some((m) => m.id === S.selectedId || S.checked.has(m.id));
      const open = forced || S.openStacks.has(id);
      out.heads.set(list[i].id, { id, count: rest.length + 1, open, forced, ids: rest.map((m) => m.id) });
      for (const m of rest) { (open ? out.members : out.hidden).add(m.id); out.headOf.set(m.id, list[i].id); }
    }
    i = j;
  }
  return out;
}
function stackArrow(e) {
  if (e.target !== document.body && !e.target.closest?.('.list-scroll')) return false;
  const at = cursor(); const layout = stackLayout(); const headId = layout.heads.has(at) ? at : layout.headOf.get(at);
  const stack = headId && layout.heads.get(headId);
  if (!stack) return false;
  if (e.key === 'ArrowRight') { if (stack.open) return false; S.openStacks.add(stack.id); renderList(); return true; }
  if (!stack.open || stack.ids.some((id) => S.checked.has(id))) return false;
  const fold = () => { S.openStacks.delete(stack.id); S.cursorId = headId; renderList(); revealRow(headId); };
  if (stack.ids.includes(S.selectedId)) {
    const opening = openMessage(headId);
    if (S.selectedId !== headId) { opening.then(() => S.selectedId === headId && fold()); return true; }
  }
  fold();
  return true;
}
function visibleRows() { const { hidden } = stackLayout(); return rows().filter((m) => !hidden.has(m.id)); }
function listHtml() {
  const list = rows();
  if (!list.length) {
    const scoped = scopedAccounts();
    const syncing = scoped.some((a) => a.syncing);
    const failed = scoped.find((a) => a.error);
    let icon = icons.mailOpen, msg = t('mailbox.empty.folder'), hint = '', action = '';
    if (waitingForServer()) return `<div class="empty"><span class="spinner"></span><div class="h">${esc(t('mailbox.older.searching'))}</div></div>`;
    const query = S.query.trim();
    if (query && (S.filter === 'all' || !categoryRows().length)) {
      icon = icons.search;
      if (S.searchScope === 'view') {
        msg = t('mailbox.empty.searchIn', { folder: viewLabel() }); hint = t('mailbox.empty.searchQuery', { folder: viewLabel(), query });
        action = `<button class="btn secondary sm" data-action="search-everywhere" data-i18n="mailbox.empty.searchAllAction">${esc(t('mailbox.empty.searchAllAction'))}</button>`;
      } else {
        msg = t('mailbox.empty.searchIn', { folder: searchScopeLabel().toLowerCase() });
        hint = t('mailbox.empty.searchAnywhere', { query });
      }
    } else if (S.filter === 'all' && categoriesOn() && categoryOf(S.category)) {
      msg = t('mailbox.categories.empty', { name: categoryOf(S.category).name });
    } else if (S.filter !== 'all') {
      msg = t('mailbox.empty.filter');
      action = `<button class="link-btn" data-filter="all" data-i18n="mailbox.empty.showAll">${esc(t('mailbox.empty.showAll'))}</button>`;
    } else if (S.view === 'saved') {
      icon = icons.saved; msg = t('mailbox.empty.saved'); hint = t('mailbox.empty.savedHint');
    } else if (syncing) msg = t('mailbox.empty.syncing');
    const error = failed && !syncing ? `<p class="error">${esc(failed.email)}: ${esc(failed.error)}</p>` : '';
    const older = !query || (S.server && S.server.state === 'failed') ? olderHtml() : '';
    return `<div class="empty">${icon}<div class="t">${esc(msg)}</div>${hint ? `<div class="h">${esc(hint)}</div>` : ''}${action}${error}</div>${older}`;
  }
  const byDate = sortedByDate();
  const opts = { multi: S.data.accounts.length > 1 && (S.scope === 'all' || searchingAll()), showFolder: searchingAll() || S.view === 'starred' };
  const layout = stackLayout(); let out = ''; let label = null;
  for (const m of list) {
    if (layout.hidden.has(m.id)) continue;
    const l = byDate ? groupLabel(m.date) : null;
    if (l !== label) { label = l; if (l) out += `<div class="group-head" role="presentation">${esc(l)}</div>`; }
    out += itemHtml(m, { ...opts, stack: layout.heads.get(m.id), stacked: layout.members.has(m.id) });
  }
  wantLogos(list);
  return out + olderHtml();
}
const rowPerson = (m) => (m.role === 'sent' || m.role === 'drafts' ? (m.to || [])[0] : m.from);
function itemHtml(m, { multi, showFolder, stack, stacked }) {
  const acc = multi && account(m.accountId); const cat = rowCategory(m); const draft = m.role === 'drafts';
  const pills = [
    m.vip ? `<span class="pill vip" data-i18n="mailbox.message.vip">${esc(t('mailbox.message.vip'))}</span>` : '',
    showFolder ? `<span class="pill">${esc(folderName(m))}</span>` : '',
    cat ? `<span class="pill cat" style="--cat:${esc(cat.color)}" title="${esc(cat.name)}">${esc(cat.name)}</span>` : ''
  ].join('');
  const accDot = acc ? `<span class="acc-dot" style="--acc:${esc(acc.color)}" role="img" title="${esc(acc.email)}" aria-label="${esc(t('mailbox.message.account', { account: accountLabel(acc) }))}"></span>` : '';
  const swipe = swipeHtml(m); const quickStar = (S.data.settings.quickActions || []).includes('star');
  const selected = S.selectedId === m.id; const checked = S.checked.has(m.id); const atCursor = (S.cursorId || S.selectedId) === m.id;
  const who = rowPerson(m); const preview = cleanPreview(m.preview);
  const stackLabel = stack && (stack.open ? t('mailbox.message.collapse') : t('mailbox.message.stack', { count: stack.count - 1, sender: person(m.from) }));
  const stackBtn = !stack ? '' : !stack.open
    ? `<button class="stack-btn" data-stack="${esc(stack.id)}" tabindex="-1" title="${esc(`${stackLabel} (→)`)}" aria-label="${esc(stackLabel)}" aria-expanded="false">${icons.stack}<span>+${stack.count - 1}</span></button>`
    : stack.forced ? '' : `<button class="stack-btn open" data-stack="${esc(stack.id)}" tabindex="-1" title="${esc(`${stackLabel} (←)`)}" aria-label="${esc(stackLabel)}" aria-expanded="true">${icons.up}</button>`;
  return `<div class="item-wrap ${stacked ? 'stacked' : ''} ${stack && !stack.open ? 'folded' : ''}" data-id="${esc(m.id)}">${swipe}
    <div class="item ${m.unread ? 'unread' : ''} ${selected ? 'selected' : ''} ${checked ? 'checked' : ''} ${atCursor ? 'cursor' : ''} ${stack && !stack.open ? 'folded' : ''}" id="mail-row-${encodeURIComponent(m.id)}" data-id="${esc(m.id)}" role="option" aria-selected="${S.checked.size ? checked : selected}" draggable="true">
      <span class="unread-dot" aria-hidden="true"></span>
      <div class="lead">${senderAvatar(who)}${accDot}<button class="check ${checked ? 'on' : ''}" data-check role="checkbox" aria-checked="${checked}" data-i18n-aria-label="mailbox.message.select" aria-label="${esc(t('mailbox.message.select'))}" title="${esc(tip(t('mailbox.message.select'), 'toggleSelect'))}" tabindex="-1">${icons.check}</button></div>
      <div class="body">
        <div class="line1">
          <span class="sender">${draft ? `<span class="draft-tag" data-i18n="composer.titles.draft">${esc(t('composer.titles.draft'))}</span>` : ''}${esc(senderLine(m))}</span>
          ${stackBtn}
          ${quickHtml(m)}<span class="meta">${m.answered ? `<span class="ic-ans" data-i18n-title="mailbox.message.replied" title="${esc(t('mailbox.message.replied'))}">${icons.reply}</span>` : ''}${m.hasAttachments ? `<span class="ic-att" data-i18n-title="mailbox.message.attachment" title="${esc(t('mailbox.message.attachment'))}">${icons.clip}</span>` : ''}<time>${listTime(m.date)}</time></span>
        </div>
        <div class="line2">
          <span class="subject">${esc(m.subject || t('mailbox.message.noSubject'))}</span><span class="sep"> - </span><span class="preview-inline">${esc(preview)}</span>
          <span class="flags">${pills}${m.role === 'saved' || (quickStar && !m.starred) ? '' : `<button class="star-btn ${m.starred ? 'on' : ''}" data-star tabindex="-1" title="${m.starred ? t('mailbox.actions.unstar') : t('mailbox.actions.addStar')}">${m.starred ? icons.starFilled : icons.star}</button>`}</span>
        </div>
        <div class="preview">${esc(preview)}</div>
      </div>
    </div>
  </div>`;
}
const logos = new Map(), logoQueue = new Set();
let logoTimer = null;
function senderAvatar(who, cls = '') {
  const address = ((who && who.address) || '').toLowerCase(); const logo = address && logos.get(address);
  if (logo) return `<span class="avatar logo ${cls}" data-addr="${esc(address)}" aria-hidden="true"><img src="${logo}" alt=""></span>`;
  return avatar(who || { name: '?' }, cls).replace('<span class="avatar', `<span data-addr="${esc(address)}" class="avatar`);
}
function wantLogos(list) {
  if (S.data.settings.senderLogos === false) return;
  for (const m of list) {
    const who = rowPerson(m); const address = ((who && who.address) || '').toLowerCase();
    if (address && !logos.has(address)) logoQueue.add(address);
  }
  if (logoQueue.size && !logoTimer) logoTimer = setTimeout(fetchLogos, 30);
}
function fetchLogos() {
  logoTimer = null;
  for (const address of logoQueue) {
    logoQueue.delete(address); logos.set(address, null);
    api('senderLogos', [address]).then((found) => {
      const url = found && found[address];
      if (!url) return;
      logos.set(address, url);
      for (const el of $$(`.avatar[data-addr="${CSS.escape(address)}"]:not(.logo)`)) { el.classList.add('logo'); el.innerHTML = `<img src="${url}" alt="">`; }
    }).catch(() => {});
  }
}
function syncActiveRow(scroll) {
  if (!scroll) return;
  const active = scroll.querySelector('.item.cursor');
  if (active) scroll.setAttribute('aria-activedescendant', active.id); else scroll.removeAttribute('aria-activedescendant');
}
function syncRowClasses() {
  const scroll = $('.list-scroll');
  if (S.selectedId && !$(`.list-scroll .item[data-id="${CSS.escape(S.selectedId)}"]`) && rows().some((m) => m.id === S.selectedId)) {
    const top = scroll ? scroll.scrollTop : 0;
    scroll.innerHTML = listHtml(); scroll.scrollTop = top;
  }
  const at = cursor();
  for (const el of $$('.list-scroll .item')) {
    const id = el.dataset.id; const selected = id === S.selectedId; const checked = S.checked.has(id);
    el.classList.toggle('selected', selected); el.classList.toggle('checked', checked); el.classList.toggle('cursor', id === at);
    el.setAttribute('aria-selected', String(S.checked.size ? checked : selected));
    const box = el.querySelector('.check');
    box?.classList.toggle('on', checked); box?.setAttribute('aria-checked', String(checked));
  }
  syncActiveRow(scroll);
}
const revealRow = (id) => $(`.list-scroll .item[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
function letGo(id) {
  const m = S.list.find((x) => x.id === id);
  if (!m || !keptOnly(m)) return;
  const wrap = $(`.list-scroll .item-wrap[data-id="${CSS.escape(id)}"]`);
  if (!wrap || matchMedia('(prefers-reduced-motion: reduce)').matches) return renderList();
  const els = [wrap]; const head = wrap.previousElementSibling; const next = wrap.nextElementSibling;
  if (head?.classList.contains('group-head') && (!next || next.classList.contains('group-head'))) els.push(head);
  leavingSince = Date.now(); leaving.add(id);
  for (const el of els) {
    const { paddingTop, paddingBottom } = getComputedStyle(el); const height = `${el.offsetHeight}px`;
    el.style.overflow = 'hidden'; el.style.pointerEvents = 'none';
    el.animate([
      { height, paddingTop, paddingBottom, opacity: 1, easing: 'cubic-bezier(0, 0, 0.2, 1)' },
      { height, paddingTop, paddingBottom, opacity: 0, offset: 110 / LEAVE_MS, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' },
      { height: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 }
    ], { duration: LEAVE_MS, fill: 'forwards' });
  }
  setTimeout(() => { leaving.delete(id); renderList(); }, LEAVE_MS);
}
function selectionChanged() {
  syncRowClasses(); renderListTools(); renderShell();
  if (S.checked.size > 1 || $('.reader .multi')) renderReader();
  agentViewChanged();
}
const flip = (set, id) => (set.has(id) ? set.delete(id) : set.add(id));
function toggleCheck(id) {
  if (!S.checked.size && S.selectedId && S.selectedId !== id && rows().some((m) => m.id === S.selectedId)) S.checked.add(S.selectedId);
  flip(S.checked, id); S.anchorId = id; S.cursorId = id; selectionChanged();
}
function checkRange(toId) {
  const list = visibleRows();
  const from = list.findIndex((m) => m.id === (S.anchorId || S.selectedId));
  const to = list.findIndex((m) => m.id === toId);
  if (to < 0) return;
  const [a, b] = from < 0 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
  S.checked = new Set(list.slice(a, b + 1).map((m) => m.id));
  S.cursorId = toId; selectionChanged();
}
function toggleAtCursor() {
  const visible = visibleRows(); const at = cursor() || visible[0]?.id;
  if (!at || !visible.some((m) => m.id === at)) return false;
  const layout = stackLayout(); const head = layout.headOf.get(at);
  if (head) S.openStacks.add(layout.heads.get(head).id);
  flip(S.checked, at); S.anchorId = at; S.cursorId = at; S.picking = true; selectionChanged(); revealRow(at);
  return true;
}
function keyboardInList(take = false) {
  const list = $('.list-scroll');
  if (!list) return false;
  if (take && !list.getClientRects().length) {
    if (S.composer) return false;
    if (S.expanded) { S.expanded = false; renderShell(); renderReader(); }
    if (!list.getClientRects().length) { S.cursorId = cursor(); S.picking = true; closeReader(); }
    if (!list.getClientRects().length) return false;
  }
  list.classList.add('kbd');
  if (document.activeElement === document.body || (take && !list.contains(document.activeElement))) list.focus({ preventScroll: true });
  return true;
}
function clearChecks() {
  S.picking = false;
  if (!S.checked.size) return false;
  S.checked.clear(); S.cursorId = S.selectedId; selectionChanged();
  return true;
}
const pointAt = (e) => ({ at: { x: e.clientX, y: e.clientY } });
function bindList() {
  const pane = $('.listpane'); const scroll = $('.list-scroll');
  pane.addEventListener('click', (e) => {
    const btn = e.target.closest('button'); const data = btn?.dataset || {};
    if (data.action) return listAction(data.action, btn);
    if (data.filter) {
      S.filter = data.filter;
      const shown = new Set(rows().map((m) => m.id));
      const hidden = [...S.checked].filter((id) => !shown.has(id));
      for (const id of hidden) S.checked.delete(id);
      if (hidden.length && !S.checked.size) { S.picking = false; S.cursorId = S.selectedId; }
      renderList(); reconcileReader();
      if (hidden.length) selectionChanged();
      return renderReaderNav();
    }
    if (data.quick) { const m = byId(btn.closest('.item-wrap')?.dataset.id); if (m) rowAction(data.quick, m); return; }
    if (data.bulk) return bulkAction(data.bulk, btn);
    if (data.stack) { flip(S.openStacks, data.stack); return renderList(); }
    const item = e.target.closest('.item');
    if (!item || swipeState.moved) return;
    const id = item.dataset.id;
    if (btn && btn.hasAttribute('data-star')) { const m = byId(id); if (m) setStarred([m], !m.starred); return; }
    if (btn && btn.hasAttribute('data-check')) return toggleCheck(id);
    if (e.ctrlKey || e.metaKey) return toggleCheck(id);
    if (e.shiftKey) return checkRange(id);
    clearChecks(); S.anchorId = id; openMessage(id);
  });
  pane.addEventListener('dblclick', (e) => {
    const item = e.target.closest('.item');
    if (!item || e.target.closest('button')) return;
    const m = byId(item.dataset.id);
    if (m && m.role === 'drafts') compose({ mode: 'draft', id: m.id });
  });
  pane.addEventListener('contextmenu', (e) => {
    const item = e.target.closest('.item');
    if (!item) return;
    e.preventDefault();
    const id = item.dataset.id;
    if (S.checked.size > 1 && S.checked.has(id)) return showMenu(null, bulkMenu(checkedMessages()), pointAt(e));
    const m = byId(id);
    if (m) showMenu(null, messageMenu(m), pointAt(e));
  });
  pane.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.item');
    if (!item) return;
    const id = item.dataset.id; const ids = S.checked.has(id) ? [...S.checked] : [id];
    e.dataTransfer.setData('application/x-rukoo-ids', JSON.stringify(ids)); e.dataTransfer.effectAllowed = 'copyMove';
    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.textContent = ids.length === 1 ? (byId(id)?.subject || t('mailbox.drag.one')).slice(0, 60) : t('mailbox.drag.messages', { count: ids.length });
    document.body.appendChild(ghost); e.dataTransfer.setDragImage(ghost, -12, -8);
    setTimeout(() => ghost.remove(), 0);
    startMailDrag();
  });
  scroll.addEventListener('pointerdown', () => scroll.classList.remove('kbd'));
  scroll.addEventListener('scroll', () => newRows.size && updateNewPill(), { passive: true });
  bindSwipe(pane);
}
function listAction(action, btn) {
  switch (action) {
    case 'new-mail': return showNewRows();
    case 'compose': return compose({ mode: 'new' });
    case 'view-menu': return viewMenu(btn);
    case 'sync': return syncNow();
    case 'search-clear': return clearSearch();
    case 'search-everywhere': S.searchScope = S.data.accounts.length > 1 && S.scope !== 'all' ? 'account' : 'all'; return refresh();
    case 'older-load': return loadOlder();
    case 'older-retry': return retryServerSearch();
    case 'check-all': {
      const list = rows();
      const all = list.every((m) => S.checked.has(m.id));
      S.checked = all ? new Set() : new Set(list.map((m) => m.id));
      return selectionChanged();
    }
    case 'list-more': {
      const compact = S.data.settings.density === 'compact'; const bin = S.view === 'trash' || S.view === 'junk';
      return showMenu(btn, [
        { icon: 'mailOpen', get label() { return t('mailbox.actions.readAll'); }, shortcut: keyLabel('readAll'), action: markAllRead },
        { icon: 'sync', get label() { return t('mailbox.actions.sync'); }, shortcut: keyLabel('sync'), action: syncNow },
        { separator: true },
        { get label() { return t('mailbox.actions.compact'); }, checked: compact, action: () => setDensity(compact ? 'standard' : 'compact') },
        { icon: 'chevronUpDown', get label() { return t('mailbox.sort.menu'); }, action: chooseSort },
        bin ? { separator: true } : null,
        bin ? { icon: 'trash', label: t('mailbox.emptyFolder.action', { folder: viewLabel() }), action: emptyCurrent, danger: true } : null,
        { separator: true },
        { icon: 'settings', get label() { return t('settings.title.short'); }, action: () => openSettings(ctx) }
      ]);
    }
  }
}
async function setDensity(density) { await api('updateSettings', { density }); refresh(); }
async function markAllRead() {
  const list = rows().filter((m) => m.unread && m.role !== 'saved');
  if (!list.length) return toast(t('mailbox.actions.alreadyRead'));
  let undone = false;
  const offerUndo = (message, ids) => {
    const run = () => { undone = true; setUnread(ids.map((id) => byId(id) || list.find((m) => m.id === id)), true); };
    toast(message, undoAction(run));
  };
  offerUndo(t('mailbox.actions.readCount', { count: list.length }), list.map((m) => m.id));
  const { done, error } = await setUnread(list, false, { quiet: true });
  if (!error) return;
  if (!done.length || undone) return toast(error);
  offerUndo(t('mailbox.actions.readSome', { count: done.length, total: list.length, error }), done);
}
export async function syncNow() {
  toast(t('mailbox.sync.syncing'));
  try { await api('sync', S.scope === 'all' ? null : S.scope); toast(t('mailbox.sync.done')); } catch (err) { toast(err.message, 5000); }
}
async function chooseSort() {
  const v = await choiceDialog(t('mailbox.sort.title'), [
    { get label() { return t('mailbox.sort.newest'); }, value: 'date-desc' }, { get label() { return t('mailbox.sort.oldest'); }, value: 'date-asc' },
    { get label() { return t('mailbox.sort.unread'); }, value: 'unread' }, { get label() { return t('mailbox.sort.sender'); }, value: 'sender' }
  ], S.data.settings.sort);
  if (v) { await api('updateSettings', { sort: v }); refresh(); }
}
async function emptyCurrent() {
  const accounts = scopedAccounts(); const role = S.view;
  const what = role === 'trash' ? t('mailbox.emptyFolder.permanent') : t('mailbox.emptyFolder.trash');
  const ok = await confirmDialog(t('mailbox.emptyFolder.title', { folder: viewLabel() }), what, t('mailbox.emptyFolder.confirm'), true);
  if (!ok) return;
  const tally = outcomes(); let total = 0, trashed = 0, deleted = 0;
  for (const a of accounts) {
    const f = a.folders.find((x) => x.role === role);
    if (!f) continue;
    const result = await api('emptyFolder', a.id, f.path);
    total += result.total; trashed += result.trashed; deleted += result.deleted; tally.add(result);
  }
  if (!tally.failed && !(trashed && deleted)) return toast(trashed ? t('mailbox.delete.movedCount', { count: trashed }) : t('mailbox.delete.deletedCount', { count: deleted }));
  toast(tally.notice(gone(trashed, deleted), total), tally.failed ? 5000 : undefined);
}
function outcomes() {
  const n = { stayed: 0, unsure: 0 }; const reasons = { stayed: null, unsure: null, rebuilt: null };
  return {
    fail(r) {
      const code = r && r.code; const kind = code === 'uncertain' || code === 'rebuilt' ? 'unsure' : 'stayed';
      const text = (r && (r.error || r.message)) || null;
      n[kind]++; reasons[kind] ||= text;
      if (code === 'rebuilt') reasons.rebuilt ||= text;
    },
    add(result) { for (const kind of ['stayed', 'unsure']) { n[kind] += result[kind] || 0; reasons[kind] ||= (result.reasons && result.reasons[kind]) || null; } },
    get failed() { return n.stayed + n.unsure; },
    notice(done, total) {
      if (total === 1 && this.failed) return reasons.unsure || reasons.stayed;
      const parts = [...done];
      if (n.stayed) parts.push(t('mailbox.outcome.stayed', { count: n.stayed }));
      if (n.unsure) parts.push(t('mailbox.outcome.unsure', { count: n.unsure }));
      if (n.stayed && reasons.stayed) parts.push(reasons.stayed);
      if (reasons.rebuilt) parts.push(reasons.rebuilt);
      return parts.join(' ');
    }
  };
}
function gone(trashed, deleted) {
  const out = [];
  if (trashed) out.push(t('mailbox.outcome.trashed', { count: trashed }));
  if (deleted) out.push(t('mailbox.outcome.deleted', { count: deleted }));
  return out;
}
const swipeState = { el: null, startX: 0, startY: 0, dx: 0, moved: false, id: null, pointer: null, at: 0, renderPending: false, heldSince: 0, timer: null };
const SWIPE_TRIGGER = 110, SWIPE_STALE_MS = 3000, SWIPE_HOLD_MAX_MS = 10000, SWIPE_LOG_MS = 3000;
function swipeHeld() {
  const st = swipeState;
  if (!st.el) return false;
  const now = Date.now();
  const how = !st.el.isConnected ? 'detached' : now - st.at >= SWIPE_STALE_MS ? 'stale' : st.renderPending && now - st.heldSince >= SWIPE_HOLD_MAX_MS ? 'held' : null;
  if (!how) return true;
  dropSwipe(how, false);
  return false;
}
function holdRender() {
  const st = swipeState;
  if (!st.renderPending) { st.renderPending = true; st.heldSince = Date.now(); }
  clearTimeout(st.timer);
  const due = Math.min(st.at + SWIPE_STALE_MS, st.heldSince + SWIPE_HOLD_MAX_MS);
  st.timer = setTimeout(() => st.renderPending && renderList(), Math.max(0, due - Date.now()) + 20);
}
function endSwipe(how, draw = true) {
  const st = swipeState;
  st.el = null; clearTimeout(st.timer);
  if (!st.renderPending) return;
  st.renderPending = false;
  const held = Date.now() - st.heldSince;
  if (how !== 'end' || held >= SWIPE_LOG_MS) report('list', { reason: `swipe-${how}`, ms: held });
  if (draw) renderList();
}
const hideSwipeBgs = (row) => row.parentElement?.querySelectorAll('.swipe-bg').forEach((b) => (b.style.opacity = 0));
function dropSwipe(how, draw = true) {
  const el = swipeState.el;
  if (!el) return;
  el.style.transition = ''; el.style.transform = ''; hideSwipeBgs(el); swipeState.moved = false; endSwipe(how, draw);
}
function bindSwipe(pane) {
  window.addEventListener('pointerdown', () => dropSwipe('pointer'), true);
  window.addEventListener('blur', () => dropSwipe('blur'));
  pane.addEventListener('lostpointercapture', (e) => { if (swipeState.el && e.pointerId === swipeState.pointer && e.target === swipeState.el) dropSwipe('capture'); });
  pane.addEventListener('pointerdown', (e) => {
    if (!S.data?.settings.swipeActions || e.pointerType === 'mouse' || e.button !== 0) return;
    if (S.data.settings.swipeLeft === 'none' && S.data.settings.swipeRight === 'none') return;
    const item = e.target.closest('.item');
    if (!item || e.target.closest('button')) return;
    Object.assign(swipeState, { el: item, startX: e.clientX, startY: e.clientY, dx: 0, moved: false, id: item.dataset.id, pointer: e.pointerId, at: Date.now() });
  });
  pane.addEventListener('pointermove', (e) => {
    const st = swipeState;
    if (!st.el || e.pointerId !== st.pointer) return;
    if (e.buttons === 0) return dropSwipe('released');
    st.at = Date.now();
    const dx = e.clientX - st.startX; const dy = e.clientY - st.startY;
    if (!st.moved) {
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      st.moved = true;
      try { st.el.setPointerCapture(e.pointerId); } catch (_) { /* already released; the move works without capture */ }
      st.el.style.transition = 'none';
    }
    st.dx = dx; st.el.style.transform = `translateX(${dx}px)`;
    const wrap = st.el.parentElement; const strength = Math.min(1, Math.abs(dx) / SWIPE_TRIGGER);
    const right = wrap.querySelector('.swipe-bg.right'); const left = wrap.querySelector('.swipe-bg.left');
    if (right) right.style.opacity = dx > 0 ? strength : 0;
    if (left) left.style.opacity = dx < 0 ? strength : 0;
  });
  const end = (e) => {
    const st = swipeState;
    if (!st.el || e.pointerId !== st.pointer) return;
    const { el, dx, id, moved } = st;
    st.el = null;
    if (!moved) return endSwipe('end');
    el.style.transition = 'transform 200ms cubic-bezier(0.2,0.8,0.2,1)';
    const m = byId(id);
    const bg = m && Math.abs(dx) >= SWIPE_TRIGGER && el.parentElement.querySelector(`.swipe-bg.${dx > 0 ? 'right' : 'left'}`);
    const action = bg && bg.dataset.swipe;
    if (action === 'archive' || action === 'delete') {
      el.style.transform = `translateX(${dx > 0 ? '' : '-'}110%)`;
      setTimeout(() => rowAction(action, m), 160);
    } else {
      el.style.transform = '';
      el.parentElement.querySelectorAll('.swipe-bg').forEach((b) => (b.style.opacity = 0));
      if (action) rowAction(action, m);
    }
    endSwipe('end');
    setTimeout(() => (st.moved = false), 0);
  };
  window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end); // On window: a drag released over the reader must still end the swipe.
}
function bindDivider() {
  bindResize($('.divider'), {
    set: (w) => { prefs.listWidth = Math.round(w); root.style.setProperty('--list-w', `${listWidth()}px`); },
    origin: () => { const left = $('.listpane').getBoundingClientRect().left; return (x) => x - left; },
    reset: 400,
    arrow: (key) => listWidth() + (key === 'ArrowRight' ? 24 : -24),
    settle: (kind) => { if (kind === 'up') prefs.listWidth = listWidth(); savePrefs(); }
  });
}
async function flagMany(list, flags, quiet) {
  const res = await api('setFlagsMany', list.map((m) => m.id), flags).catch((err) => ({ done: [], error: err.message }));
  if (res.error && !quiet) toast(res.error);
  return res;
}
async function setUnread(list, unread, { quiet = false } = {}) {
  list = list.filter((m) => m.role !== 'saved');
  if (!list.length) return { done: [], error: null };
  for (const m of list) m.unread = unread;
  if (!unread && S.filter === 'unread') keepOpen(list, 'unread'); else if (unread) letKept(list, 'unread');
  renderList();
  return flagMany(list, { unread }, quiet);
}
function vipToggled(address, on) {
  const a = String(address || '').toLowerCase();
  const from = (m) => String((m && m.from && m.from.address) || '').toLowerCase() === a;
  for (const m of S.list) if (from(m)) m.vip = on;
  const open = S.message && from(S.message) ? S.message : null;
  if (open) open.vip = on;
  if (!on && open && open.id === S.selectedId && S.view === 'vip' && !searchingAll()) S.outside = open.id;
  renderList();
  if (open) renderReader();
}
async function setStarred(list, starred) {
  list = list.filter((m) => m.role !== 'saved');
  if (!list.length) return;
  for (const m of list) { m.starred = starred; if (S.message && S.message.id === m.id) S.message.starred = starred; }
  if (!starred && S.filter === 'starred') keepOpen(list, 'starred'); else if (starred) letKept(list, 'starred');
  if (!starred && S.view === 'starred' && !searchingAll() && list.some((m) => m.id === S.selectedId)) S.outside = S.selectedId;
  renderList();
  if (S.message && list.some((m) => m.id === S.message.id)) renderReader();
  await flagMany(list, { starred });
}
const readKey = (read) => (keyLabel(read ? 'read' : 'unread') ? (read ? 'read' : 'unread') : 'toggleRead');
function canArchive(m) { const acc = account(m.accountId); return Boolean(acc && acc.archive && m.role !== 'archive' && m.role !== 'saved' && m.role !== 'drafts'); }
const ROW_COLORS = { read: '#2f6fe0', archive: '#1f9d5c', delete: '#d9474b', star: '#d99a00', move: '#7a5af5', category: '#0e9aa7' };
function rowActionAvailable(action, m) {
  if (m.role === 'saved') return action === 'delete';
  if (m.role === 'drafts') return action === 'delete' || action === 'star';
  if (action === 'archive') return canArchive(m);
  if (action === 'category') return Boolean(m.category) && categoriesOn();
  return true;
}
function rowActionLook(action, m) {
  switch (action) {
    case 'read': return { icon: m.unread ? icons.mailOpen : icons.markUnread, short: m.unread ? t('mailbox.message.read') : t('mailbox.filters.unread'), title: m.unread ? tip(t('mailbox.actions.read'), readKey(true)) : tip(t('mailbox.actions.unread'), readKey(false)) };
    case 'archive': return { icon: icons.archive, short: t('common.actions.archive'), title: tip(t('common.actions.archive'), 'archive') };
    case 'delete': return { icon: icons.trash, short: t('common.actions.delete'), title: tip(t('common.actions.delete'), 'delete') };
    case 'star': return { icon: m.starred ? icons.starFilled : icons.star, short: m.starred ? t('mailbox.actions.unstar') : t('mailbox.actions.star'), title: tip(m.starred ? t('mailbox.actions.unstar') : t('mailbox.actions.addStar'), 'star') };
    case 'move': return { icon: icons.move, short: t('common.actions.move'), title: tip(t('common.actions.move'), 'move') };
    case 'category': return { icon: icons.tabs, short: t('mailbox.categories.move'), title: tip(t('mailbox.categories.move'), 'category') };
  }
  return null;
}
function rowAction(action, m) {
  switch (action) {
    case 'read': return setUnread([m], !m.unread);
    case 'archive': return archiveMessages([m]);
    case 'delete': return removeMessages([m]);
    case 'star': return setStarred([m], !m.starred);
    case 'move': return moveWithPicker([m]);
    case 'category': return moveToCategory([m]);
  }
}
function quickHtml(m) {
  const acts = (S.data.settings.quickActions || []).filter((a) => rowActionAvailable(a, m));
  if (!acts.length) return '';
  return `<span class="quick">${acts.map((a) => {
    const look = rowActionLook(a, m);
    return `<button class="quick-btn ${a === 'star' && m.starred ? 'on' : ''}" data-quick="${a}" tabindex="-1" title="${esc(look.title)}" aria-label="${esc(look.title)}">${look.icon}</button>`;
  }).join('')}</span>`;
}
function swipeHtml(m) {
  const s = S.data.settings;
  if (!s.swipeActions) return '';
  const side = (dir, action) => {
    if (!action || action === 'none' || !rowActionAvailable(action, m)) return '';
    const look = rowActionLook(action, m);
    return `<div class="swipe-bg ${dir}" data-swipe="${action}" style="--sw:${ROW_COLORS[action]}">${look.icon}<span>${esc(look.short)}</span></div>`;
  };
  return side('right', s.swipeRight) + side('left', s.swipeLeft);
}
function detach(list) {
  const ids = new Set(list.map((m) => m.id));
  const visible = visibleRows(); let next = null; const wasOpen = ids.has(S.selectedId);
  if (wasOpen) {
    const i = visible.findIndex((x) => x.id === S.selectedId);
    next = visible.slice(i + 1).find((x) => !ids.has(x.id)) || visible.slice(0, Math.max(0, i)).reverse().find((x) => !ids.has(x.id)) || null;
  }
  S.list = S.list.filter((x) => !ids.has(x.id));
  for (const id of ids) S.checked.delete(id);
  if (wasOpen) { if (next) openMessage(next.id); else closeReader(); }
  renderList();
  if (!wasOpen && S.checked.size < 2 && $('.reader .multi')) renderReader();
  return wasOpen;
}
const undoAction = (run) => ({ action: { get label() { return t('common.actions.undo'); }, run } });
async function offerUndo(ids, message, reopen, ms) {
  const can = await Promise.all(ids.map((id) => api('canUndo', id).catch(() => false)));
  const undoable = ids.filter((_, i) => can[i]);
  if (!undoable.length) return toast(message, ms);
  toast(message, undoAction(() => undoMoves(undoable, reopen)));
}
async function undoMoves(ids, reopen) {
  const restored = []; const failed = []; const tally = outcomes();
  for (const r of await batch('undoMany', ids)) { if (r.error) { failed.push(r.id); tally.fail(r); } else restored.push(r.restored); }
  await refresh();
  const back = restored.filter(Boolean);
  if (reopen && back.length === 1) openMessage(back[0], { auto: true });
  if (failed.length) {
    const done = restored.length ? [t('mailbox.outcome.restored', { count: restored.length })] : [];
    return offerUndo(failed, tally.notice(done, ids.length), reopen, 5000);
  }
  if (back.length) toast(back.length === 1 ? t('mailbox.undo.restored') : t('mailbox.undo.restoredCount', { count: back.length }));
}
async function batch(method, ids, ...args) {
  try { return await api(method, ids, ...args); } catch (err) { return ids.map((id) => ({ id, error: err.message, code: err.code || 'uncertain' })); }
}
async function showBack(back, open, shown) {
  await refresh().catch(() => {});
  if (open && back.includes(open) && S.selectedId === shown && S.list.some((x) => x.id === open)) openMessage(open, { auto: true });
}
export async function removeMessages(list) {
  list = list.filter(Boolean);
  if (!list.length) return;
  const permanent = list.filter((m) => m.role === 'trash' || m.role === 'saved');
  if (permanent.length) {
    const ok = await confirmDialog(t('mailbox.delete.title'), permanent.length === 1 ? t('mailbox.delete.one') : t('mailbox.delete.permanentCount', { count: permanent.length }), t('common.actions.delete'), true);
    if (!ok) return renderList();
  }
  const open = S.selectedId; const reopen = detach(list); const shown = S.selectedId; const moved = []; const confirm = []; const back = [];
  let deleted = 0; let total = list.length; const tally = outcomes();
  const byId = new Map(list.map((m) => [m.id, m]));
  for (const r of await batch('removeMany', list.map((m) => m.id))) {
    if (r.error) {
      back.push(r.id); tally.fail(r);
    } else if (r.where === 'trash') moved.push(r.id); else if (r.where === 'confirm') confirm.push(byId.get(r.id)); else deleted++;
  }
  if (confirm.length) {
    const ok = await confirmDialog(t('mailbox.delete.title'), confirm.length === 1 ? t('mailbox.delete.noTrash') : t('mailbox.delete.noTrashCount', { count: confirm.length }), t('common.actions.delete'), true);
    if (ok) {
      for (const r of await batch('removeMany', confirm.map((m) => m.id), { force: true })) { if (r.error) { back.push(r.id); tally.fail(r); } else deleted++; }
    } else {
      total -= confirm.length;
      back.push(...confirm.map((m) => m.id));
    }
  }
  if (back.length) showBack(back, reopen && open, shown);
  let message;
  if (tally.failed || (moved.length && deleted)) message = tally.notice(gone(moved.length, deleted), total);
  else if (moved.length) message = moved.length === 1 ? t('mailbox.delete.movedOne') : t('mailbox.delete.movedCount', { count: moved.length });
  else if (deleted) message = deleted === 1 ? t('mailbox.delete.deletedOne') : t('mailbox.delete.deletedCount', { count: deleted });
  if (!message) return;
  const ms = tally.failed ? 5000 : undefined;
  if (moved.length) offerUndo(moved, message, reopen, ms); else toast(message, ms);
}
function destination(m, target) {
  const acc = account(m.accountId);
  if (!acc) return null;
  if (target.path) return m.accountId === target.accountId ? target.path : null;
  if (target.role === 'archive') return acc.archive;
  return (acc.folders.find((f) => f.role === target.role) || {}).path || null;
}
async function moveMessages(list, target, label) {
  const plan = list.filter((m) => m && m.role !== 'saved').map((m) => ({ m, path: destination(m, target) })).filter((p) => p.path && p.path !== p.m.folder);
  if (!plan.length) return toast(target.role === 'archive' ? t('mailbox.move.noArchive') : t('mailbox.move.alreadyThere'));
  const open = S.selectedId;
  const reopen = detach(plan.map((p) => p.m));
  const shown = S.selectedId; const moved = []; const back = []; const tally = outcomes(); const batches = new Map();
  for (const { m, path } of plan) { const key = `${m.accountId}\n${path}`; if (!batches.has(key)) batches.set(key, { path, ids: [] }); batches.get(key).ids.push(m.id); }
  for (const { path, ids } of batches.values()) {
    for (const r of await batch('moveMany', ids, path)) { if (r.error) { back.push(r.id); tally.fail(r); } else moved.push(r.id); }
  }
  if (back.length) showBack(back, reopen && open, shown);
  if (tally.failed) {
    const done = moved.length ? [t('mailbox.outcome.moved', { count: moved.length, folder: label })] : [];
    return offerUndo(moved, tally.notice(done, plan.length), reopen, 5000);
  }
  offerUndo(moved, moved.length === 1 ? t('mailbox.move.one', { folder: label }) : t('mailbox.move.count', { count: moved.length, folder: label }), reopen);
}
const archiveMessages = (list) => moveMessages(list, { role: 'archive' }, t('mailbox.folders.archive'));
async function pickFolder(list) {
  const accountIds = [...new Set(list.map((m) => m.accountId))];
  const here = new Set(list.map((m) => m.folder));
  let options;
  if (accountIds.length === 1) {
    const acc = account(accountIds[0]);
    options = acc.folders.filter((f) => f.role !== 'drafts' && f.role !== 'sent' && !(here.size === 1 && here.has(f.path)))
      .map((f) => ({ label: f.name, value: f.role ? { role: f.role, label: f.name } : { path: f.path, accountId: acc.id, label: f.name } }));
  } else options = ['inbox', 'archive', 'junk', 'trash'].map((role) => ({ label: LABELS[role](), value: { role, label: LABELS[role]() } }));
  return choiceDialog(list.length === 1 ? t('mailbox.move.title') : t('mailbox.move.countTitle', { count: list.length }), options, null);
}
async function moveToCategory(list) {
  list = list.filter((m) => m && m.category);
  if (!list.length || !S.categories) return;
  const options = S.categories.categories.map((c) => ({ value: c.id, label: c.name }));
  const same = list.every((m) => m.category === list[0].category);
  const id = await choiceDialog(t('mailbox.categories.pick'), options, same ? list[0].category : null);
  if (!id) return;
  const ids = list.map((m) => m.id);
  try { await api('categoriesMove', ids, id, {}); } catch (err) { return toast(err.message, 5000); }
  const name = (categoryOf(id) || {}).name || '';
  const senders = new Set(list.map((m) => String((m.from && m.from.address) || '').toLowerCase()).filter(Boolean));
  toast(t('mailbox.categories.moved', { name }), {
    action: {
      label: t('mailbox.categories.always'),
      shortcut: false,
      run: async () => {
        try { await api('categoriesMove', ids, id, { sender: true }); } catch (err) { return toast(err.message, 5000); }
        toast(senders.size === 1 ? t('mailbox.categories.alwaysDone', { sender: person(list[0].from), name }) : t('mailbox.categories.alwaysDoneMany', { count: senders.size, name }));
      }
    }
  });
}
async function moveWithPicker(list) {
  list = list.filter((m) => m && m.role !== 'saved');
  if (!list.length) return;
  const target = await pickFolder(list);
  if (!target) return;
  if (target.role === 'trash') return removeMessages(list);
  return moveMessages(list, target, target.label);
}
function bulkAction(action, btn) {
  const list = checkedMessages();
  switch (action) {
    case 'read': return setUnread(list, false);
    case 'unread': return setUnread(list, true);
    case 'star': return setStarred(list, !list.every((m) => m.starred));
    case 'move': return moveWithPicker(list);
    case 'archive': return archiveMessages(list);
    case 'delete': return removeMessages(list);
    case 'clear': return clearChecks();
    case 'more': return showMenu(btn, bulkMenu(list));
  }
}
const readItem = (list, unread, now = () => unread) => ({ icon: unread ? 'mailOpen' : 'markUnread', label: unread ? t('mailbox.actions.read') : t('mailbox.actions.unread'), shortcut: keyLabel(readKey(unread)), action: () => setUnread(list, !now()) });
const starItem = (list) => ({ icon: 'star', label: list.every((m) => m.starred) ? t('mailbox.actions.unstar') : t('mailbox.actions.addStar'), shortcut: keyLabel('star'), action: () => setStarred(list, !list.every((m) => m.starred)) });
const moveItem = (list) => ({ icon: 'move', get label() { return t('mailbox.actions.moveMenu'); }, shortcut: keyLabel('move'), action: () => moveWithPicker(list) });
const categoryItem = (list) => ({ icon: 'tabs', get label() { return t('mailbox.categories.move'); }, shortcut: keyLabel('category'), action: () => moveToCategory(list) });
const archiveItem = (list) => ({ icon: 'archive', get label() { return t('common.actions.archive'); }, shortcut: keyLabel('archive'), action: () => archiveMessages(list) });
function bulkMenu(list) {
  const anyUnread = list.some((m) => m.unread);
  const canArchive = list.some((m) => account(m.accountId)?.archive && m.role !== 'archive');
  return [
    readItem(list, anyUnread), starItem(list), addToChatItem(list), { separator: true },
    moveItem(list), list.some((m) => m.category) ? categoryItem(list) : null, canArchive ? archiveItem(list) : null, { separator: true },
    { icon: 'trash', label: t('mailbox.delete.countAction', { count: list.length }), shortcut: keyLabel('delete'), action: () => removeMessages(list), danger: true }
  ];
}
function messageMenu(m) {
  const saved = m.role === 'saved'; const draft = m.role === 'drafts'; const acc = account(m.accountId);
  const canArchive = Boolean(acc && acc.archive && m.role !== 'archive' && !saved && !draft);
  return [
    draft ? { icon: 'edit', get label() { return t('composer.actions.editDraft'); }, shortcut: 'Enter', action: () => compose({ mode: 'draft', id: m.id }) } : null,
    draft ? null : { icon: 'reply', get label() { return t('composer.titles.reply'); }, shortcut: keyLabel('reply'), action: () => compose({ mode: 'reply', id: m.id }) },
    draft ? null : { icon: 'replyAll', get label() { return t('composer.titles.replyAll'); }, shortcut: keyLabel('replyAll'), action: () => compose({ mode: 'replyAll', id: m.id }) },
    draft ? null : { icon: 'forward', get label() { return t('composer.titles.forward'); }, shortcut: keyLabel('forward'), action: () => compose({ mode: 'forward', id: m.id }) },
    addToChatItem([m]), { separator: true },
    saved ? null : readItem([m], m.unread, () => m.unread), saved ? null : starItem([m]), saved ? null : moveItem([m]),
    m.category ? categoryItem([m]) : null, canArchive ? archiveItem([m]) : null, { separator: true },
    {
      icon: 'vip',
      label: m.vip ? t('mailbox.vip.remove') : t('mailbox.vip.add'),
      action: async () => {
        const on = await api('toggleVip', m.from.address);
        vipToggled(m.from.address, on);
        toast(on ? t('mailbox.vip.addedSender', { sender: person(m.from) }) : t('mailbox.vip.removedSender', { sender: person(m.from) }));
      }
    },
    saved || m.role === 'sent' || draft ? null : {
      icon: 'ban',
      get label() { return t('mailbox.spam.add'); },
      action: async () => {
        const ok = await confirmDialog(t('mailbox.spam.confirm'), t('mailbox.spam.confirmHelp', { address: m.from.address }), t('common.actions.add'));
        if (!ok) return;
        if (S.selectedId === m.id) closeReader();
        try { await api('markSpam', m.id); toast(t('mailbox.spam.added')); } catch (err) { toast(err.message, 5000); }
      }
    },
    saved ? null : {
      icon: 'saved',
      get label() { return t('mailbox.saved.save'); },
      action: async () => { await api('saveToDevice', m.id); toast(t('mailbox.saved.saved')); }
    },
    {
      icon: 'export',
      get label() { return t('mailbox.export.action'); },
      action: async () => { const p = await api('exportEml', m.id).catch((err) => toast(err.message)); if (p) toast(t('mailbox.export.done')); }
    },
    { icon: 'print', get label() { return t('mailbox.actions.print'); }, shortcut: keyLabel('print'), action: () => printMessage(m.id) },
    { separator: true },
    { icon: 'trash', get label() { return t('common.actions.delete'); }, shortcut: keyLabel('delete'), action: () => removeMessages([m]), danger: true }
  ];
}
async function printMessage(id) {
  const full = S.message && S.message.id === id && S.message.html != null && !S.message.partial ? S.message : await api('get', id);
  const head = `<h2 style="font:600 20px Segoe UI,sans-serif;margin:0 0 8px">${esc(full.subject)}</h2>
    <div style="font:13px Segoe UI,sans-serif;color:#444;margin-bottom:16px">${esc(t('reader.headers.from'))}: ${esc(formatAddress(full.from))}<br>${esc(t('reader.headers.to'))}: ${esc(full.to.map(formatAddress).join(', '))}<br>${esc(t('reader.headers.date'))}: ${esc(longDate(full.date))}</div><hr>`;
  await api('print', `<!doctype html><meta charset="utf-8"><body style="margin:24px">${head}${full.html}</body>`);
}
let composeTurn = 0;
async function compose(opts) {
  if (!S.data || !S.data.accounts.length) return;
  const turn = ++composeTurn;
  if (opts.mode === 'draft' && S.composer && S.composer.draftId === opts.id) return S.composer.focus();
  if (opts.mode === 'draft' && (await api('draftWindow', opts.id).catch(() => false))) return;
  if (turn !== composeTurn) return;
  const accountId = S.scope !== 'all' ? S.scope : null; const { still, claim, ...rest } = opts; const restore = rest.restore || null;
  const full = restore ? { accountId, ...restoreOpts(restore), restore, sendError: rest.sendError || null } : { accountId, ...rest };
  const holds = () => !still || still();
  let message = restore ? restore.original || null : null;
  if (full.id && !restore) {
    const open = S.message && S.message.id === full.id && S.message.partial ? S.message : null;
    const get = () => api('get', full.id);
    try {
      message = await (open ? whileBusy(open, full.mode === 'draft' ? 'edit' : full.mode, get) : get());
    } catch (err) { if (turn === composeTurn) toast(err.message, 5000); return; }
    if (open) completeMessage(open.id);
    if (turn !== composeTurn) return;
  }
  if (!holds()) return;
  if (S.composer && !(await S.composer.leave())) return;
  if (turn !== composeTurn || S.composer || !holds()) return;
  if (claim && (!(await claim()) || turn !== composeTurn || S.composer || !holds())) return;
  const host = $('.reader');
  host.innerHTML = ''; S.expanded = false;
  let mounted = null;
  S.composer = mounted = mountComposer(host, {
    data: S.data,
    opts: full,
    message,
    inline: true,
    onDone: () => {
      S.composer = null; agentPanel?.composerClosed(mounted); reconcileReader(); renderShell(); renderReader(); agentViewChanged();
    },
    onPopOut: (o) => api('openCompose', { accountId, ...o }).catch((err) => toast(err.message, 5000))
  });
  renderShell(); agentViewChanged();
  return S.composer;
}
function restoreOpts(restore) {
  const o = restore.opts && typeof restore.opts === 'object' ? restore.opts : {};
  return { mode: typeof o.mode === 'string' ? o.mode : 'new', id: typeof o.id === 'string' ? o.id : null, ...(typeof o.accountId === 'string' ? { accountId: o.accountId } : {}) };
}
let undoNotice = null;
function offerUndoSend({ id, ms, until }) {
  const end = Number.isFinite(until) ? until : Date.now() + (Number(ms) || 0); const left = end - Date.now();
  if (left <= 0) return;
  const action = { get label() { return t('common.actions.undo'); }, run: () => undoSend(id) };
  undoNotice = { id, action };
  const countdown = { until: end, label: (count) => t('composer.undoSend.secondsLeft', { count }) };
  toast(t('composer.undoSend.queued'), { ms: left, action, countdown });
}
async function takeUndoNotices() { if (!S.data) return; for (const notice of await api('undoNotices').catch(() => [])) offerUndoSend(notice); }
function waitedMailSent({ id }) { if (undoNotice && undoNotice.id !== id && showingToast(undoNotice.action)) return; toast(t('composer.status.sent')); }
let takingFailures = Promise.resolve();
function takeSendFailures() { takingFailures = takingFailures.then(takeSendFailuresNow, takeSendFailuresNow); return takingFailures; }
async function takeSendFailuresNow() {
  if (!S.data || !$('.reader')) return;
  const list = await api('sendFailures').catch(() => []);
  for (const [i, { id, restore, error }] of list.entries()) {
    if (!restore || typeof restore !== 'object') continue;
    if (undoNotice && undoNotice.id === id) dropToast(undoNotice.action);
    if (i === 0) await reopenRefused(id, restore, String(error || '')); else await api('openRefused', id).catch((err) => toast(err.message, 5000));
  }
}
async function reopenRefused(id, restore, sendError) {
  if (!modeShown('mail')) return api('openRefused', id).catch((err) => toast(err.message, 5000));
  setMode('mail');
  const claim = () => api('claimRefused', id).catch(() => false);
  const editor = await compose({ restore, sendError, claim }).catch(() => null);
  if (editor) await api('refusedOpened', id).catch(() => {}); else await api('openRefused', id).catch((err) => toast(err.message, 5000));
}
async function undoSend(id) {
  let res;
  try { res = await api('undoSend', id); } catch (err) { return toast(err.message, 5000); }
  if (!res || res.late) return toast(t('composer.undoSend.late'));
  if (res.restore) await reopenComposer(res.restore);
  toast(t('composer.undoSend.undone'));
}
async function reopenComposer(restore, sendError = null) {
  setMode('mail');
  const editor = modeShown('mail') ? await compose({ restore, sendError }).catch(() => null) : null;
  if (editor) return;
  await api('openCompose', { ...restoreOpts(restore), restore, sendError }).catch((err) => toast(err.message, 5000));
}
export async function openMessage(id, { auto = false, known = null, keepView = false } = {}) {
  if (!auto && !modeShown('mail')) return;
  const turn = ++composeTurn;
  if (S.composer && !(await S.composer.leave())) return;
  if (turn !== composeTurn) return;
  const listed = S.list.find((x) => x.id === id);
  const m = listed || (known && known.id === id ? known : null);
  if (!keepView && listed && categoriesOn() && !categoryRows().includes(m) && categoryOf(m.category)) {
    S.category = m.category; S.filter = 'all'; clearChecks(); renderSidebar(); renderList();
  }
  const left = S.keptId && S.keptId !== id ? S.keptId : null;
  if (S.keptId !== id) { S.keptId = m && m.unread ? id : null; S.keptFlags = new Set(S.keptId ? ['unread'] : []); }
  if (listed) S.held = { id, key: S.listedFor };
  S.selectedId = id; S.anchorId = id; S.cursorId = id; S.dropped = null; S.outside = inRows(id) ? null : id; S.details = false;
  S.loading = true; S.message = m ? { ...m, html: null, attachments: [] } : S.message; syncRowClasses();
  if (left) letGo(left);
  revealRow(id); renderShell(); renderReader(); agentViewChanged();
  try {
    const full = await api('get', id, { fast: true });
    if (S.selectedId !== id) return;
    const related = await api('related', id, full.references || []).catch(() => []);
    if (S.selectedId !== id) return;
    S.message = full; S.related = { id, list: related };
  } catch (err) { if (S.selectedId !== id) return; S.message = { ...(m || {}), error: err.message }; } finally { if (S.selectedId === id) S.loading = false; }
  renderReader(); agentViewChanged();
  if (m && m.unread && m.role !== 'drafts' && !auto && (await stillShown('mail')) && S.selectedId === id) setUnread([m], false);
  if (S.message && S.message.id === id && S.message.partial) completeMessage(id);
}
async function completeMessage(id, kept) {
  const still = () => S.selectedId === id && S.message && S.message.id === id && S.message.partial;
  if (kept === undefined) kept = await api('downloaded', id).catch(() => null);
  if (!still()) return;
  if (kept == null) return downloadFailed(id);
  const full = await (kept ? api('get', id, { fast: true }) : api('get', id)).catch(() => null);
  if (!still()) return;
  if (!full || full.partial) return downloadFailed(id);
  const before = S.message;
  S.message = { ...full, unread: before.unread, starred: before.starred };
  if (S.composer || S.checked.size > 1) return;
  if (full.html !== before.html) {
    const top = $('.reader .reader-scroll')?.scrollTop || 0;
    renderReader();
    const scroll = $('.reader .reader-scroll');
    if (scroll) scroll.scrollTop = top;
    return;
  }
  const atts = $('.reader .atts');
  if (atts) atts.outerHTML = attachmentsHtml(S.message);
  showDownloadNote(); loadPreviews(S.message);
}
const busyButtons = new Map();
const BUSY_ICONS = { reply: 'reply', replyAll: 'replyAll', forward: 'forward', edit: 'edit', unsubscribe: 'unsubscribe', 'retry-download': 'sync' };
const busy = (id, key) => busyButtons.has(`${id}|${key}`);
const busyIcon = (id, key) => (busy(id, key) ? '<span class="spinner"></span>' : icons[BUSY_ICONS[key] || 'download']);
function busyButton(id, key, on) {
  const k = `${id}|${key}`; const n = (busyButtons.get(k) || 0) + (on ? 1 : -1);
  if (n > 0) busyButtons.set(k, n); else busyButtons.delete(k);
  if (!S.message || S.message.id !== id) return;
  const btn = key === 'all' ? $('.reader [data-reader="save-all"]') : typeof key === 'number' ? $(`.reader [data-save-att="${key}"]`) : $(`.reader [data-reader="${key}"]`);
  if (!btn) return;
  btn.setAttribute('aria-busy', String(busy(id, key)));
  const icon = document.createElement('template');
  icon.innerHTML = busyIcon(id, key); btn.querySelector('svg, .spinner')?.replaceWith(icon.content);
}
async function whileBusy(m, key, work) {
  let shown = false;
  const timer = setTimeout(() => { shown = true; busyButton(m.id, key, true); }, 100);
  try { return await work(); } finally { clearTimeout(timer); if (shown) busyButton(m.id, key, false); }
}
async function wholeMessage(m, key) {
  if (!m.partial) return;
  let kept;
  try { kept = await whileBusy(m, key, () => api('downloaded', m.id, { now: true })); } catch (err) { downloadFailed(m.id); throw err; }
  if (S.message && S.message.id === m.id && S.message.partial) completeMessage(m.id, kept);
}
function downloadFailed(id) { if (!S.message || S.message.id !== id || !S.message.partial) return; S.message.downloadFailed = Date.now(); showDownloadNote(); }
function downloadNoteHtml(m) {
  if (!m.partial || !m.downloadFailed) return '';
  return `<div class="download-note" role="status"><span data-i18n="reader.attachments.downloadFailed">${esc(t('reader.attachments.downloadFailed'))}</span><button class="link-btn" data-reader="retry-download" aria-busy="${busy(m.id, 'retry-download')}">${busyIcon(m.id, 'retry-download')}<span data-i18n="common.actions.retry">${esc(t('common.actions.retry'))}</span></button></div>`;
}
function showDownloadNote() {
  const m = S.message; const reader = $('.reader');
  if (!m || !reader || S.composer || S.checked.size > 1) return;
  const html = downloadNoteHtml(m); const el = reader.querySelector('.download-note');
  if (el) { if (html) el.outerHTML = html; else el.remove(); return; }
  if (!html) return;
  (reader.querySelector('.atts') || reader.querySelector('.invite-slot') || reader.querySelector('.msg-head'))?.insertAdjacentHTML('afterend', html);
}
function retryAfterSync() {
  const m = S.message;
  if (!m || !m.partial || !m.downloadFailed || m.retrying || !S.data) return;
  const acc = S.data.accounts.find((a) => a.id === m.accountId);
  if (!acc || acc.error || acc.syncing || !(acc.lastSync > m.downloadFailed)) return;
  m.retrying = true;
  completeMessage(m.id).finally(() => (m.retrying = false));
}
export function closeReader() { emptyReader(null); }
function emptyReader(dropped) {
  S.selectedId = null; S.message = null; S.dropped = dropped; S.outside = null; S.expanded = false; renderShell(); renderReader();
  syncRowClasses(); agentViewChanged();
}
function renderReaderNav() {
  const list = visibleRows();
  const i = list.findIndex((x) => x.id === S.selectedId);
  const up = $('[data-reader="prev"]'); const down = $('[data-reader="next"]');
  if (up) up.disabled = i <= 0;
  if (down) down.disabled = i < 0 || i >= list.length - 1;
}
const FILE_KINDS = {
  pdf: 'pdf', doc: 'doc', docx: 'doc', odt: 'doc', rtf: 'doc', txt: 'doc', xls: 'sheet', xlsx: 'sheet', csv: 'sheet', ods: 'sheet', ppt: 'slides', pptx: 'slides', key: 'slides',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', heic: 'image', svg: 'image', zip: 'archive', rar: 'archive', '7z': 'archive', gz: 'archive', ics: 'cal', eml: 'mail', msg: 'mail'
};
function attachmentKind(name) {
  const ext = (String(name).match(/\.([a-z0-9]{1,5})$/i) || [])[1]?.toLowerCase() || '';
  return { ext: ext ? ext.toUpperCase().slice(0, 4) : 'FILE', kind: FILE_KINDS[ext] || 'other' };
}
const ownAddresses = () => new Set(S.data.accounts.flatMap((a) => [a.email, ...a.identities.map((i) => i.address)]).map((x) => String(x).toLowerCase()));
function recipientsHtml(m) {
  const own = ownAddresses(); const all = [...(m.to || []), ...(m.cc || []), ...(m.bcc || [])];
  const names = all.map((a) => (own.has(String(a.address).toLowerCase()) ? t('reader.recipients.me') : person(a)));
  const unique = [...new Set(names)];
  const shown = unique.slice(0, 3).join(', ') + (unique.length > 3 ? t('reader.recipients.others', { count: unique.length - 3 }) : '');
  return `<button class="to-summary" data-reader="details" aria-expanded="${S.details}" title="${esc(t(S.details ? 'reader.details.hide' : 'reader.details.show'))}">${all.length ? t('reader.recipients.summary', { recipients: esc(shown) }) : t('reader.recipients.unknown')}${icons.chevronDown}</button>`;
}
function detailsHtml(m) {
  if (!S.details) return '';
  const people = (list) => (list || []).map((a) => `<button class="person" data-person="${esc(a.address)}" data-name="${esc(a.name || '')}">${esc(formatAddress(a))}</button>`).join(', ');
  const from = m.from || {};
  const replyTo = (m.replyTo || []).filter((a) => String(a.address).toLowerCase() !== String(from.address || '').toLowerCase());
  const row = (k, v) => (v ? `<span class="k">${k}</span><span class="v">${v}</span>` : '');
  return `<div class="details"> ${row(t('reader.headers.from'), people([from]))} ${row(t('reader.headers.to'), people(m.to))} ${row(t('reader.headers.cc'), people(m.cc))}
    ${row(t('reader.headers.bcc'), people(m.bcc))} ${row(t('reader.headers.replyTo'), people(replyTo))} ${row(t('reader.headers.date'), esc(longDate(m.date)))} </div>`;
}
const previews = new Map();
function attachmentsHtml(m) {
  const list = (m.attachments || []).filter((a) => !(a.calendar && m.invite));
  if (!list.length) return '';
  const total = list.reduce((n, a) => n + (a.size || 0), 0);
  const open = list.length === 1 || S.attachmentsOpen;
  const save = (a) => `<button class="icon-btn sm" data-save-att="${a.index}" aria-busy="${busy(m.id, a.index)}" data-i18n-title="common.actions.save" title="${esc(t('common.actions.save'))}">${busyIcon(m.id, a.index)}</button>`;
  const card = (a) => {
    const { ext, kind } = attachmentKind(a.filename); const thumb = previews.get(`${m.id}|${a.index}`);
    if (kind === 'image') {
      return `<div class="att image" data-preview="${a.index}">
        <button class="att-open" data-open-att="${a.index}" title="${esc(t('reader.attachments.open', { filename: a.filename }))}"><span class="thumb">${thumb ? `<img src="${thumb}" alt="">` : `<span class="ftype image">${esc(ext)}</span>`}</span>
        <span class="att-text"><span class="att-name">${esc(a.filename)}</span><span class="att-size">${fileSize(a.size)}</span></span></button> ${save(a)} </div>`;
    }
    return `<div class="att">
      <button class="att-open" data-open-att="${a.index}" title="${esc(t('reader.attachments.open', { filename: a.filename }))}"><span class="ftype ${kind}">${esc(ext)}</span><span class="att-text"><span class="att-name">${esc(a.filename)}</span><span class="att-size">${fileSize(a.size)}</span></span></button>
      ${save(a)} </div>`;
  };
  const head = list.length > 1
    ? `<div class="atts-head">
          <button class="atts-toggle" data-reader="toggle-atts" aria-expanded="${open}">${icons.chevronDown}<span>${esc(t('reader.attachments.count', { count: list.length }))}</span><span class="atts-size">${fileSize(total)}</span></button>
          <button class="link-btn" data-reader="save-all" aria-busy="${busy(m.id, 'all')}">${busyIcon(m.id, 'all')}<span data-i18n="reader.attachments.saveAll">${esc(t('reader.attachments.saveAll'))}</span></button>
        </div>`
    : '';
  return `<section class="atts ${open ? '' : 'closed'}" data-i18n-aria-label="mailbox.filters.attachments" aria-label="${esc(t('mailbox.filters.attachments'))}">${head}${open ? `<div class="atts-list">${list.map(card).join('')}</div>` : ''}</section>`;
}
function baseSubject(subject) {
  let s = String(subject || '').trim();
  for (let prev = null; prev !== s; ) { prev = s; s = s.replace(/^(?:re|fwd?|fw|antw|aw|doorst)(?:\s*\[\d+\])?\s*:\s*/i, '').trim(); }
  return s.toLowerCase().replace(/\s+/g, ' ');
}
const RELATED_SHOWN = 4;
function relatedHtml(m) {
  const list = S.related && S.related.id === m.id ? S.related.list : [];
  if (!list.length) return '';
  const open = prefs.relatedOpen !== false; const all = S.relatedAll === m.id || list.length <= RELATED_SHOWN + 1;
  const own = ownAddresses(); const topic = baseSubject(m.subject);
  const row = (r) => {
    const who = own.has(String((r.from && r.from.address) || '').toLowerCase()) ? t('reader.related.you') : person(r.from) || t('mailbox.message.unknownSender');
    const text = (baseSubject(r.subject) === topic && cleanPreview(r.preview)) || r.subject || t('mailbox.message.noSubject');
    const acc = r.accountId !== m.accountId && account(r.accountId);
    const where = acc ? accountLabel(acc) : r.folder !== m.folder ? folderName(r) : '';
    const draft = r.role === 'drafts' ? `<span class="draft-tag" data-i18n="composer.titles.draft">${esc(t('composer.titles.draft'))}</span>` : '';
    return `<button class="rel ${r.unread ? 'unread' : ''}" data-related="${esc(r.id)}" title="${esc(r.subject || t('mailbox.message.noSubject'))}"> <span class="rel-dot" aria-hidden="true"></span>
      <span class="rel-who">${draft}${esc(who)}</span> <span class="rel-text">${esc(text)}</span> ${where ? `<span class="pill">${esc(where)}</span>` : ''}
      <time class="rel-date">${listTime(r.date)}</time> </button>`;
  };
  const more = all ? '' : `<button class="link-btn rel-more" data-reader="related-all">${esc(t('reader.related.showAll', { count: list.length }))}</button>`;
  return `<section class="related ${open ? '' : 'closed'}" data-i18n-aria-label="reader.related.label" aria-label="${esc(t('reader.related.label'))}">
    <div class="rel-head"><button class="rel-toggle" data-reader="toggle-related" aria-expanded="${open}">${icons.chevronDown}<span>${esc(t('reader.related.count', { count: list.length }))}</span></button></div>
    <div class="rel-body" ${open ? '' : 'inert'}><div class="rel-clip"><div class="rel-list">${(all ? list : list.slice(0, RELATED_SHOWN)).map(row).join('')}</div>${more}</div></div> </section>`;
}
async function loadPreviews(m) {
  for (const a of m.attachments || []) {
    const key = `${m.id}|${a.index}`;
    if (attachmentKind(a.filename).kind !== 'image' || previews.has(key)) continue;
    previews.set(key, null);
    const url = await api('attachmentPreview', m.id, a.index).catch(() => null);
    previews.set(key, url);
    const el = url && S.message && S.message.id === m.id && $(`.att.image[data-preview="${a.index}"] .thumb`);
    if (el) el.innerHTML = `<img src="${url}" alt="">`;
  }
}
function readerBar(m) {
  const draft = m.role === 'drafts'; const saved = m.role === 'saved'; const acc = account(m.accountId);
  const canArchive = Boolean(acc && acc.archive && m.role !== 'archive' && !saved && !draft);
  const nav = `<span class="bar-subject" aria-hidden="true">${esc(m.subject || '')}</span> <span class="spacer"></span>
    <button class="icon-btn" data-reader="prev" data-i18n-title="reader.navigation.previous" title="${esc(t('reader.navigation.previous'))}">${icons.up}</button>
    <button class="icon-btn" data-reader="next" data-i18n-title="reader.navigation.next" title="${esc(t('reader.navigation.next'))}">${icons.down}</button>
    <button class="icon-btn wide-only" data-reader="expand" title="${S.expanded ? t('reader.navigation.showList') : t('reader.navigation.expand')}">${S.expanded ? icons.collapse : icons.expand}</button>`;
  const bar = `<div class="reader-bar" role="toolbar" data-i18n-aria-label="reader.actions.label" aria-label="${esc(t('reader.actions.label'))}"><button class="icon-btn narrow-only" data-reader="back" data-i18n-title="reader.navigation.back" title="${esc(t('reader.navigation.back'))}">${icons.back}</button>`;
  const del = `<button class="icon-btn" data-reader="delete" title="${esc(tip(t('common.actions.delete'), 'delete'))}">${icons.trash}</button>`;
  const waits = (key) => `aria-busy="${busy(m.id, key)}"`;
  if (draft) {
    return `${bar}
      <button class="tbtn primary" data-reader="edit" ${waits('edit')} data-i18n-title="reader.actions.editDraftShortcut" title="${esc(t('reader.actions.editDraftShortcut'))}">${busyIcon(m.id, 'edit')}<span data-i18n="reader.actions.edit">${esc(t('reader.actions.edit'))}</span></button>
      ${del} ${nav}</div>`;
  }
  return `${bar}
    <button class="tbtn" data-reader="reply" ${waits('reply')} title="${esc(tip(t('composer.titles.reply'), 'reply'))}">${busyIcon(m.id, 'reply')}<span data-i18n="composer.titles.reply">${esc(t('composer.titles.reply'))}</span></button>
    <button class="icon-btn" data-reader="replyAll" ${waits('replyAll')} title="${esc(tip(t('composer.titles.replyAll'), 'replyAll'))}">${busyIcon(m.id, 'replyAll')}</button>
    <button class="icon-btn" data-reader="forward" ${waits('forward')} title="${esc(tip(t('composer.titles.forward'), 'forward'))}">${busyIcon(m.id, 'forward')}</button>
    <span class="bar-sep"></span>
    ${canArchive ? `<button class="icon-btn" data-reader="archive" title="${esc(tip(t('common.actions.archive'), 'archive'))}">${icons.archive}</button>` : ''}
    ${del}
    ${saved ? '' : `<button class="icon-btn" data-reader="move" title="${esc(tip(t('common.actions.move'), 'move'))}">${icons.move}</button>`}
    ${saved ? '' : `<button class="icon-btn" data-reader="unread" title="${esc(tip(t('mailbox.actions.unread'), readKey(false)))}">${icons.markUnread}</button>`}
    <button class="icon-btn" data-reader="more" data-i18n-title="reader.actions.more" title="${esc(t('reader.actions.more'))}" aria-haspopup="menu">${icons.more}</button>
    ${nav}</div>`;
}
let readerInvite = null;
function renderReader() {
  const el = $('.reader');
  readerInvite?.abort(); readerInvite = null;
  if (!el || S.composer) return;
  el.classList.remove('scrolled');
  if (S.checked.size > 1) {
    const list = checkedMessages();
    const canArchive = list.some((m) => account(m.accountId)?.archive && m.role !== 'archive');
    const anyUnread = list.some((m) => m.unread);
    el.innerHTML = `<div class="reader-empty multi"> <div class="stack" aria-hidden="true"><span></span><span></span><span></span></div>
      <div class="t">${esc(t('mailbox.selection.summary', { count: list.length }))}</div> <div class="multi-actions">
        <button class="tbtn" data-bulk="${anyUnread ? 'read' : 'unread'}">${anyUnread ? icons.mailOpen : icons.markUnread}<span>${anyUnread ? t('mailbox.message.read') : t('mailbox.filters.unread')}</span></button>
        <button class="tbtn" data-bulk="move">${icons.move}<span data-i18n="common.actions.move">${esc(t('common.actions.move'))}</span></button>
        ${canArchive ? `<button class="tbtn" data-bulk="archive">${icons.archive}<span data-i18n="common.actions.archive">${esc(t('common.actions.archive'))}</span></button>` : ''}
        <button class="tbtn danger" data-bulk="delete">${icons.trash}<span data-i18n="common.actions.delete">${esc(t('common.actions.delete'))}</span></button> </div>
      <button class="link-btn" data-bulk="clear" data-i18n="mailbox.selection.clear">${esc(t('mailbox.selection.clear'))}</button> </div>`;
    return;
  }
  const m = S.message;
  if (!m && S.dropped) {
    const subject = S.dropped.subject || t('mailbox.message.noSubject');
    el.innerHTML = `<div class="reader-empty reader-dropped"> ${icons.mailOpen} <div class="t" data-i18n="mailbox.reader.cleared">${esc(t('mailbox.reader.cleared'))}</div>
      <p class="h">${esc(t('mailbox.reader.clearedText', { subject }))}</p>
      <button class="link-btn" data-reader="show-anyway" data-i18n="mailbox.reader.showAnyway">${esc(t('mailbox.reader.showAnyway'))}</button> </div>`;
    return;
  }
  if (!m) {
    el.innerHTML = `<div class="reader-empty"> ${icons.mailOpen} <div class="t" data-i18n="reader.empty.title">${esc(t('reader.empty.title'))}</div>
      <div class="keys"><span><kbd>${esc(shortcutLabel('Ctrl+N'))}</kbd> ${esc(t('composer.titles.new'))}</span><span><kbd>${esc(shortcutLabel('Ctrl+E'))}</kbd> ${esc(t('mailbox.search.label'))}</span><span><kbd>↑</kbd><kbd>↓</kbd> ${esc(t('reader.empty.browse'))}</span></div>
    </div>`;
    return;
  }
  const draft = m.role === 'drafts'; const from = m.from || {};
  const body = m.error ? `<p class="error">${esc(m.error)}</p>`
    : S.loading || m.html === null || m.html === undefined ? '<div class="loading-bar"></div>'
    : `<iframe class="mail-frame" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" data-i18n-title="reader.content.label" title="${esc(t('reader.content.label'))}"></iframe>`;
  const unsubscribe = m.unsubscribe && !draft ? `<button class="chip-btn" data-reader="unsubscribe" aria-busy="${busy(m.id, 'unsubscribe')}" data-i18n-title="reader.unsubscribe.tooltip" title="${esc(t('reader.unsubscribe.tooltip'))}">${busyIcon(m.id, 'unsubscribe')}<span data-i18n="reader.unsubscribe.action">${esc(t('reader.unsubscribe.action'))}</span></button>` : '';
  const outside = S.outside === m.id
    ? `<div class="reader-outside">${icons.info}<p role="status"><b data-i18n="mailbox.reader.outsideView">${esc(t('mailbox.reader.outsideView'))}</b> <span data-i18n="mailbox.reader.outsideViewText">${esc(t('mailbox.reader.outsideViewText'))}</span></p>
          <button class="tbtn" data-reader="back-to-results" data-i18n="mailbox.reader.backToResults">${esc(t('mailbox.reader.backToResults'))}</button></div>`
    : '';
  const fromLine = draft
    ? `<span class="draft-tag" data-i18n="composer.titles.draft">${esc(t('composer.titles.draft'))}</span>`
    : `<button class="person from-name" data-person="${esc(from.address || '')}" data-name="${esc(from.name || '')}" title="${esc(from.address || '')}">${esc(person(from) || t('mailbox.message.unknownSender'))}</button>${from.name ? `<span class="addr">${esc(from.address)}</span>` : ''}${m.vip ? `<span class="pill vip" data-i18n="mailbox.message.vip">${esc(t('mailbox.message.vip'))}</span>` : ''}`;
  el.innerHTML = `${outside}${readerBar(m)} <div class="reader-scroll" tabindex="-1"> <article class="message"> <header class="msg-head"> <div class="subject-row">
            <h2 class="reader-subject">${esc(m.subject || t('mailbox.message.noSubject'))}</h2>
            ${m.role === 'saved' || draft ? '' : `<button class="icon-btn reader-star ${m.starred ? 'on' : ''}" data-reader="star" title="${m.starred ? t('mailbox.actions.unstar') : t('mailbox.actions.addStar')}">${m.starred ? icons.starFilled : icons.star}</button>`}
          </div> <div class="msg-from"> ${senderAvatar(draft ? (m.to || [])[0] || from : from, 'lg')} <div class="who"> <div class="from-line">${fromLine}</div> ${recipientsHtml(m)} </div>
            <div class="msg-side">${unsubscribe}<time class="reader-date" title="${esc(longDate(m.date))}">${esc(readerDate(m.date))}</time></div> </div> ${detailsHtml(m)} </header>
        ${m.invite ? '<div class="invite-slot"></div>' : ''} ${attachmentsHtml(m)}${downloadNoteHtml(m)} <div class="related-slot">${relatedHtml(m)}</div> ${body} </article> </div>`;
  renderReaderNav();
  const scroll = el.querySelector('.reader-scroll');
  scroll.addEventListener('scroll', () => el.classList.toggle('scrolled', scroll.scrollTop > 56), { passive: true });
  const frame = el.querySelector('.mail-frame');
  if (frame && m.html !== null && m.html !== undefined) {
    const s = S.data?.settings || {};
    fillFrame(frame, m, { light: isLight(), darkEmails: s.darkEmails !== false, fitContent: s.fitContent !== false });
  }
  if (!S.loading && !m.partial) loadPreviews(m);
  const slot = el.querySelector('.invite-slot');
  if (slot) {
    readerInvite = new AbortController();
    mountInvite(slot, { id: m.id }, m.invite, { openEvent: openCalendarEvent, calendarOn: () => modeShown('calendar'), signal: readerInvite.signal }).catch(() => {});
  }
  wantLogos([m]);
}
async function unsubscribe(m) {
  const sender = person(m.from) || t('reader.unsubscribe.unknownSender');
  const ok = await confirmDialog(t('reader.unsubscribe.title', { sender: sender }), m.unsubscribe.oneClick || m.unsubscribe.url ? t('reader.unsubscribe.linkHelp') : t('reader.unsubscribe.mailHelp'), t('reader.unsubscribe.action'));
  if (!ok) return;
  try {
    const go = () => api('unsubscribe', m.id);
    const res = await (m.partial ? whileBusy(m, 'unsubscribe', go) : go());
    if (res.done) toast(t('reader.unsubscribe.done', { sender: sender }));
    else if (res.opened) toast(t('reader.unsubscribe.opened'));
    else if (res.message) {
      const m = res.message;
      compose({ mode: 'new', to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject || t('reader.unsubscribe.subject'), body: m.body });
    }
  } catch (err) { toast(err.message, 5000); }
}
function personMenu(btn) {
  const address = btn.dataset.person;
  if (!address) return;
  const name = btn.dataset.name; const vip = (S.data.settings.vips || []).includes(address.toLowerCase());
  showMenu(btn, [
    { heading: name ? `${name} <${address}>` : address },
    { icon: 'compose', get label() { return t('composer.titles.new'); }, action: () => compose({ mode: 'new', to: [{ name, address }] }) },
    {
      icon: 'link',
      get label() { return t('reader.address.copy'); },
      action: async () => { await navigator.clipboard.writeText(address).catch(() => {}); toast(t('reader.address.copied')); }
    },
    {
      icon: 'vip',
      label: vip ? t('mailbox.vip.remove') : t('mailbox.vip.add'),
      action: async () => { const on = await api('toggleVip', address); vipToggled(address, on); toast(on ? t('mailbox.vip.added') : t('mailbox.vip.removed')); }
    }
  ], { align: 'left' });
}
function bindReader() {
  $('.reader').addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.bulk) return bulkAction(btn.dataset.bulk, btn);
    if (btn.dataset.reader === 'show-anyway') return showDropped();
    const m = S.message;
    if (!m) return;
    if (btn.dataset.related) {
      const known = S.related && S.related.id === m.id ? S.related.list.find((r) => r.id === btn.dataset.related) : null;
      clearChecks();
      return openMessage(btn.dataset.related, { known, keepView: true });
    }
    const item = byId(m.id) || m;
    if (btn.dataset.person !== undefined) return personMenu(btn);
    if (btn.dataset.openAtt) {
      const index = Number(btn.dataset.openAtt);
      return wholeMessage(m, index).then(() => api('openAttachment', m.id, index)).catch((err) => toast(err.message));
    }
    if (btn.dataset.saveAtt) {
      const index = Number(btn.dataset.saveAtt);
      const p = await wholeMessage(m, index).then(() => api('saveAttachment', m.id, index)).catch((err) => toast(err.message));
      if (p) toast(t('reader.attachments.savedOne'));
      return;
    }
    switch (btn.dataset.reader) {
      case 'back': return closeReader();
      case 'back-to-results': dropReader(); $('.list-scroll')?.focus({ preventScroll: true }); return;
      case 'expand': S.expanded = !S.expanded; renderShell(); return renderReader();
      case 'prev':
      case 'next': return step(btn.dataset.reader === 'next' ? 1 : -1);
      case 'star': return setStarred([item], !item.starred);
      case 'unread': setUnread([item], true); toast(t('mailbox.actions.markedUnread')); return;
      case 'details': S.details = !S.details; return renderReader();
      case 'unsubscribe': return unsubscribe(m);
      case 'retry-download': return wholeMessage(m, 'retry-download').catch((err) => toast(err.message, 5000));
      case 'toggle-atts': S.attachmentsOpen = !S.attachmentsOpen; return renderReader();
      case 'toggle-related': {
        prefs.relatedOpen = prefs.relatedOpen === false; savePrefs();
        const section = btn.closest('.related');
        section.classList.toggle('closed', !prefs.relatedOpen); section.querySelector('.rel-body').inert = !prefs.relatedOpen;
        btn.setAttribute('aria-expanded', String(prefs.relatedOpen));
        return;
      }
      case 'related-all': {
        S.relatedAll = m.id;
        const slot = $('.reader .related-slot');
        slot.innerHTML = relatedHtml(m); slot.querySelectorAll('.rel')[RELATED_SHOWN]?.focus();
        return;
      }
      case 'save-all': {
        const n = await wholeMessage(m, 'all').then(() => api('saveAllAttachments', m.id)).catch((err) => toast(err.message, 5000));
        if (n) toast(t('reader.attachments.savedCount', { count: n }));
        return;
      }
      case 'edit': return compose({ mode: 'draft', id: m.id });
      case 'reply':
      case 'replyAll':
      case 'forward': if (m.error) return; return compose({ mode: btn.dataset.reader, id: m.id });
      case 'archive': return archiveMessages([item]);
      case 'move': return moveWithPicker([item]);
      case 'delete': return removeMessages([item]);
      case 'more': return showMenu(btn, messageMenu(item));
    }
  });
}
function step(dir, { extend = false, keep = false } = {}) {
  const list = visibleRows();
  if (!list.length) return;
  const from = cursor();
  const i = list.findIndex((x) => x.id === from);
  const target = list[i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + dir))];
  if (!target) return;
  if (keep) { S.cursorId = target.id; syncRowClasses(); revealRow(target.id); return; }
  if (extend) {
    S.picking = false;
    if (!S.checked.size && S.selectedId) S.checked.add(S.selectedId);
    const anchor = list.some((x) => x.id === S.anchorId) ? S.anchorId : from || target.id;
    S.anchorId = anchor;
    const a = list.findIndex((x) => x.id === anchor);
    const b = list.findIndex((x) => x.id === target.id);
    S.checked = new Set(list.slice(Math.min(a, b), Math.max(a, b) + 1).map((m) => m.id));
    S.cursorId = target.id; selectionChanged(); revealRow(target.id);
    return;
  }
  clearChecks();
  if (target.id === S.selectedId) { S.cursorId = target.id; return syncRowClasses(); }
  openMessage(target.id);
}
window.addEventListener('resize', () => { if (S.data) renderShell(); });
function editing(e) { const t = e.target; return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)); }
document.addEventListener('keydown', (e) => {
  if (menuOpen()) return;
  if (document.querySelector('.page, .scrim')) return;
  const ctrl = e.ctrlKey || e.metaKey; const key = e.key.toLowerCase();
  if (ctrl && key === 'j' && !e.shiftKey && !e.altKey && S.data && S.data.accounts.length) {
    e.preventDefault();
    if (prefs.agentOpen && agentPanel && (agentPanel.inputFocused() || !agentPanel.inputAvailable())) {
      if (!agentPanel.inputAvailable() || !agentPanel.inputValue().trim()) setAgentOpen(false);
      return;
    }
    return setAgentOpen(true, { focus: true });
  }
  if (e.target.closest && e.target.closest('.composer')) return;
  if (!windowRuns()) return;
  const keyMode = { 1: 'mail', 2: 'calendar', 3: 'meeting', 4: 'chat' }[e.key];
  if (ctrl && !e.shiftKey && !e.altKey && keyMode && modeShown(keyMode)) { e.preventDefault(); return setMode(keyMode); }
  const other = calendarMode() ? [calendar, '.agentpane, .bui-menu, .sort-panel'] : meetingMode() ? [meeting, '.agentpane, .bui-menu'] : chatMode() ? [chat, '.agentpane, .bui-menu'] : null;
  if (other) { if (!e.target.closest?.(other[1]) && other[0].onKey(e)) e.preventDefault(); return; }
  const typing = editing(e); let action = actionFor(e, { typing });
  if (!action && e.shiftKey) {
    const plain = actionFor({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: false }, { typing });
    if (plain === 'next' || plain === 'previous') action = plain;
  }
  if (action === 'compose' || action === 'search' || action === 'sync') {
    e.preventDefault();
    return action === 'compose' ? compose({ mode: 'new' }) : action === 'search' ? focusSearch() : syncNow();
  }
  if (e.target.closest?.('.agentpane, .bui-menu, .sort-panel')) return; // Keys in the chat panel, its body-level menus and the sorting panel stay there: Delete there must not delete the email.
  if (typing) return;
  if (ctrl && key === 'z' && !e.shiftKey) { if (runToastAction()) e.preventDefault(); return; }
  if (action === 'readAll') { e.preventDefault(); return markAllRead(); }
  const list = targets(); const m = S.composer ? null : S.message;
  if (e.key === 'Escape') {
    if (clearChecks()) return;
    if (S.composer) return S.composer.close();
    if (S.expanded) { S.expanded = false; renderShell(); return renderReader(); }
    if (S.query) return clearSearch();
    return;
  }
  if (e.key === 'Enter' && !ctrl && !e.altKey && !e.shiftKey && e.target.matches?.('.list-scroll.kbd')) {
    const at = cursor();
    if (at && (at !== S.selectedId || S.checked.size) && visibleRows().some((x) => x.id === at)) {
      e.preventDefault(); clearChecks(); S.anchorId = at;
      return openMessage(at);
    }
  }
  if (e.key === 'Enter' && m && m.role === 'drafts' && !e.target.closest?.('button')) { e.preventDefault(); return compose({ mode: 'draft', id: m.id }); }
  if (action && shortcutAction(action, list, m, e) !== false) { e.preventDefault(); return; }
  if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !ctrl && !e.altKey && !e.shiftKey && stackArrow(e)) { e.preventDefault(); return; }
  if ((e.key === 'Home' || e.key === 'End') && e.target.closest?.('.list-scroll')) {
    e.preventDefault();
    const all = visibleRows(); const target = e.key === 'Home' ? all[0] : all[all.length - 1];
    if (target) openMessage(target.id);
  }
});
function shortcutAction(action, list, m, e) {
  const mail = m && m.role !== 'drafts';
  switch (action) {
    case 'reply':
    case 'replyAll':
    case 'forward': return mail ? compose({ mode: action, id: m.id }) : false;
    case 'print': return m ? printMessage(m.id) : false;
    case 'selectAll': S.checked = new Set(rows().map((x) => x.id)); S.picking = false; return selectionChanged();
    case 'next':
    case 'previous':
      if (e.target.closest?.('.reader-scroll, .divider')) return false;
      keyboardInList();
      return step(action === 'next' ? 1 : -1, { extend: e.shiftKey, keep: !e.shiftKey && S.picking && S.checked.size > 0 });
    case 'focusNext':
    case 'focusPrevious':
      if (e.target.closest?.('.reader-scroll, .divider')) return false;
      if (!keyboardInList(true)) return false;
      return step(action === 'focusNext' ? 1 : -1, { keep: true });
    case 'toggleSelect': return keyboardInList(true) && toggleAtCursor();
  }
  if (!list.length) return false;
  switch (action) {
    case 'archive': { const can = list.filter((x) => canArchive(x)); return can.length ? archiveMessages(can) : false; }
    case 'delete': return removeMessages(list);
    case 'read': return setUnread(list, false);
    case 'unread': return setUnread(list, true);
    case 'toggleRead': return setUnread(list, !list.some((x) => x.unread));
    case 'star': return setStarred(list, !list.every((x) => x.starred));
    case 'move': return moveWithPicker(list);
    case 'category': { const sorted = list.filter((x) => x.category); return sorted.length ? moveToCategory(sorted) : false; }
  }
  return false;
}
function drawBadge(count) {
  if (!count) return api('setBadge', null, 0);
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  g.fillStyle = '#d6336c'; g.beginPath(); g.arc(16, 16, 16, 0, Math.PI * 2); g.fill(); g.fillStyle = '#fff';
  const label = count > 99 ? '99+' : String(count);
  g.font = `bold ${label.length > 2 ? 13 : label.length > 1 ? 17 : 20}px Segoe UI`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, 16, 17);
  return api('setBadge', c.toDataURL(), count);
}
const newRows = new Set(), NEW_TOAST_MS = 8000;
let newToast = { mails: [], at: 0 }, coo = null;
function listOnScreen() { const scroll = $('.list-scroll'); return prefs.mode === 'mail' && !$('#overlays .page') && Boolean(scroll && scroll.getClientRects().length); }
function updateNewPill() {
  const pill = $('.new-pill');
  if (!pill) return;
  if (newRows.size) { const shown = new Set(visibleRows().map((m) => m.id)); for (const id of newRows) if (!shown.has(id)) newRows.delete(id); }
  const scroll = $('.list-scroll');
  const els = newRows.size && listOnScreen() ? $$('.list-scroll .item').filter((el) => newRows.has(el.dataset.id)) : [];
  if (!els.length) { pill.hidden = true; return; }
  const box = scroll.getBoundingClientRect();
  const rects = els.map((el) => el.getBoundingClientRect());
  if (rects.some((r) => r.bottom > box.top && r.top < box.bottom)) { newRows.clear(); pill.hidden = true; return; }
  const up = rects[0].bottom <= box.top;
  drawHtml(pill, `${up ? icons.up : icons.down}<span>${esc(t('mailbox.newMail.count', { count: els.length }))}</span>`);
  pill.style.top = `${scroll.offsetTop + 8}px`; pill.hidden = false;
}
function showNewRows() {
  const scroll = $('.list-scroll');
  const el = $$('.list-scroll .item').find((x) => newRows.has(x.dataset.id));
  if (!el) return updateNewPill();
  const gap = ($('.list-scroll .group-head')?.offsetHeight || 0) + 4;
  const top = scroll.scrollTop + el.getBoundingClientRect().top - scroll.getBoundingClientRect().top - gap;
  scroll.focus({ preventScroll: true });
  scroll.scrollTo({ top: Math.max(0, top), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
function leaveFor(id) { if (!S.composer && ((S.selectedId && S.selectedId !== id) || S.dropped)) closeReader(); S.dropped = null; }
function toInbox() { setMode('mail'); S.scope = 'all'; S.view = 'inbox'; S.folder = null; }
async function openNotified(id) {
  if (!modeShown('mail')) return;
  toInbox(); S.category = null; S.query = ''; S.filter = 'all'; leaveFor(id); await refresh();
  if (await stillShown('mail')) openMessage(id);
}
function showNotified(tab) { if (!modeShown('mail')) return; toInbox(); S.category = categoryOf(tab) ? tab : null; changeView(); }
function newMailToast(mails) {
  const now = Date.now(); const all = addToToast(now - newToast.at < NEW_TOAST_MS ? newToast.mails : [], mails);
  newToast = { mails: all, at: now };
  const { message, open, tab } = newMailToastFor(all, S.categories, t);
  if ($('#overlays .page')) return toast(message, { wait: true, ms: 4000, tag: 'mode:mail' });
  const run = () => { newToast = { mails: [], at: 0 }; return open ? openNotified(open) : showNotified(tab); };
  toast(message, { wait: true, tag: 'mode:mail', action: { label: t(open ? 'mailbox.newMail.open' : 'mailbox.newMail.show'), shortcut: false, run } });
}
function playCoo() { coo ||= Object.assign(new Audio('assets/coo.mp3'), { volume: 0.5 }); coo.currentTime = 0; coo.play().catch(() => {}); }
async function onNewMail(p) {
  const mails = p && Array.isArray(p.mails) ? p.mails.filter((m) => m && m.id) : [];
  if (!mails.length || !modeShown('mail')) return;
  if (p.sound) playCoo();
  if (!S.data || !S.data.accounts.length) return;
  await refresh().catch(() => {});
  if (!(await stillShown('mail'))) return;
  const { here, elsewhere } = splitNewMail(mails, listOnScreen() ? new Set(rows().map((m) => m.id)) : new Set());
  if (here.length) { for (const m of here) newRows.add(m.id); updateNewPill(); }
  if (elsewhere.length && p.toast) newMailToast(elsewhere);
}
function openChatNotice(target) {
  if (!windowRuns() || !modeShown('chat') || !chat.available()) return;
  setMode('chat'); chat.openConversation(target.ws, target.conversation, Number.isSafeInteger(target.seq) ? target.seq : null);
}
function chatToastAction(target) {
  if (!target || typeof target.ws !== 'string' || typeof target.conversation !== 'string') return undefined;
  return { label: t('chat.notify.open'), run: () => openChatNotice(target), shortcut: false };
}
function redrawMail() { if (S.message) renderReader(); S.composer?.retheme(S.data); }
function rethemed() { applyTheme(S.data?.settings.theme); redrawMail(); }
window.mail.on(async ({ type, payload }) => {
  if (type === 'updated') scheduleRefresh();
  if (type === 'calendar') calendar.reload();
  if (type === 'meeting') meeting.onEvent(payload);
  if (type === 'chat' && payload && typeof payload === 'object') { if (payload.kind === 'open') openChatNotice(payload); else chat.onEvent(payload); }
  if (type === 'calendar-open' && payload && S.data && S.data.accounts.length && modeShown('calendar')) {
    setMode('calendar');
    if (typeof payload.request === 'string') calendar.openRequest(payload.request);
    else if (typeof payload.id === 'string') calendar.openEvent(payload.id, Number.isFinite(payload.start) ? payload.start : undefined);
    else if (Number.isFinite(payload.start)) calendar.openDay(payload.start);
  }
  if (type === 'booking') applyBooking(payload);
  if (type === 'invite-file') takeInviteFiles();
  if (type === 'mode-off') takeModeOff();
  if (type === 'mail-setup') takeMailSetup();
  if (type === 'language') api('bookingState').then(applyBooking).catch(() => {});
  if (type === 'categories') { S.categories = payload; setCategories(payload); renderSidebar(); renderList(); }
  if (type === 'categories-progress') setActivity(payload);
  if (type === 'updates') { S.updates = payload; renderSidebar(); }
  if (type === 'language') await refresh();
  if (type === 'badge') drawBadge(payload);
  if (type === 'toast') toast(payload);
  if (type === 'mode-toast' && payload && modeShown(payload.mode)) toast(String(payload.body || ''), { tag: `mode:${payload.mode}` });
  if (type === 'chat-toast' && payload && modeShown('chat')) toast(payload.body, { tag: payload.id, action: chatToastAction(payload.open) });
  if (type === 'chat-toast-hide') dropTaggedToast(payload);
  if (type === 'send-queued' && payload && typeof payload.id === 'string') offerUndoSend(payload);
  if (type === 'send-done' && payload) waitedMailSent(payload);
  if (type === 'send-paused') takeUndoNotices();
  if (type === 'send-failed') takeSendFailures();
  if (type === 'agent' && payload && payload.kind === 'phone' && payload.event === 'exported') toast(t('settings.phone.exported', { name: (payload.pairing && payload.pairing.name) || '' }), 6000);
  if (type === 'theme') rethemed();
  if (type === 'open-message') await openNotified(payload);
  if (type === 'new-mail') await onNewMail(payload);
});
onSystemThemeChange(() => rethemed());
window.addEventListener('online', () => api('chatRetryInfo').catch(() => {}));
window.addEventListener('beforeunload', (e) => {
  const editor = S.composer;
  if (!editor || (!editor.isDirty() && !editor.isBusy())) return;
  e.preventDefault(); e.returnValue = false;
  setTimeout(() => editor.close().then((done) => api('unloadAnswer', done)).catch(() => {}), 0);
});
const scrolling = new WeakMap();
document.addEventListener('scroll', (e) => {
  const el = e.target;
  if (!(el instanceof Element)) return;
  el.classList.add('is-scrolling'); clearTimeout(scrolling.get(el));
  scrolling.set(el, setTimeout(() => { el.classList.remove('is-scrolling'); scrolling.delete(el); }, 900));
}, true);
function showWhatsNew() {
  return openWhatsNew().then(async (done) => {
    if (!done) return done;
    await refresh();
    if (S.categories && S.categories.enabled && S.categories.jev.on && !sortPanelOpen()) toggleSortPanel();
    return done;
  });
}
async function openSorted(id, category) {
  if (!modeShown('mail')) return offerMail(id, (now) => openSorted(now, category));
  const accountId = decodeURIComponent(String(id).split(':')[0]);
  if (S.scope !== 'all' && S.scope !== accountId) S.scope = S.data.accounts.length > 1 ? 'all' : accountId;
  if (prefs.mode !== 'mail') setMode('mail');
  S.view = 'inbox'; S.folder = null;
  S.category = S.categories && S.categories.categories.some((c) => c.id === category) ? category : null;
  S.query = ''; S.filter = 'all'; S.checked.clear(); S.picking = false; leaveFor(id); await refresh();
  if (!(await stillShown('mail'))) return offerMail(id, (now) => openSorted(now, category));
  if (S.list.some((m) => m.id === id)) openMessage(id);
}
initSortActivity({ settings: () => openSettings(ctx, { view: 'categories' }), open: (id, category) => openSorted(id, category) });
let joinNoticeShown = false;
export const ctx = {
  S, refresh, account, openMessage, closeReader, compose,
  messageById: (id) => byId(id), openSetup: (opts) => openSetup(ctx, opts), openWhatsNew: () => showWhatsNew(),
  openSettings: (view, opts = {}) => openSettings(ctx, { view, ...opts }), renderSidebar: () => renderSidebar(),
  revealAgent: () => setAgentOpen(true), closeAgent: () => setAgentOpen(false), agentOpen: () => Boolean(prefs.agentOpen),
  agentOverlay: () => Boolean(prefs.agentOpen) && OVERLAY_QUERY.matches, agentNews: (tone, more) => setAgentNews(tone, more),
  agentPresence: (agent) => setAgentPresence(agent), agentBusy: (busy) => setAgentBusy(busy),
  redrawMail: () => redrawMail(),
  calendarMode: () => calendarMode(), meetingMode: () => meetingMode(), currentMeeting: () => (meetingMode() ? meeting.current() : null),
  openMeeting: (id) => openMeeting(id), voiceState: () => meeting.voiceState(), recordMeeting: (opts) => meeting.record(opts),
  recordMeetingMenu: (anchor, opts) => meeting.recordMenu(anchor, opts), openCalendarEvent: (id, start) => openCalendarEvent(id, start),
  agentSync: () => agentViewChanged(), chatMode: () => chatMode(), renderModeSwitch: () => renderModeSwitch(),
  chatAvailability: () => chatAvailability(), windowRuns: () => windowRuns(),
  showChatForJoin: () => {
    if (!windowRuns() || !chat.available() || chatMode()) return;
    if (modeShown('chat')) return setMode('chat');
    if (!joinNoticeShown) { joinNoticeShown = true; modeOffNotice('chat'); }
  },
  chatOffer: () => chat.known() && chat.available() && !chat.signedIn() && modeShown('chat'),
  modeShown: (mode) => modeShown(mode), whenModeShown: (mode, run, what) => whenModeShown(mode, run, what), stillShown: (mode) => stillShown(mode),
  modeOffNotice: (mode, opts) => modeOffNotice(mode, opts), mailIdentity: (id) => api('mailIdentity', id).catch(() => null), resolveMail: (ident) => resolveMail(ident),
  settingsFromSetup: () => Boolean(S.data && (hiddenModes().length || (chat.known() && chat.signedIn()))),
  chatHost: () => chat.host(), enterChat: () => enterChat(), showMode: (mode) => setMode(mode), openChatSetup: (step = 'link') => openSetup(ctx, { chat: step })
};
calendar.init(ctx);
meeting.init(ctx);
chat.init(ctx);
api('bookingState').then(applyBooking).catch(() => {});
refresh().catch((err) => toast(err.message, 6000));
