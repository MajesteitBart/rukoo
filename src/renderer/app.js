import { t, tShortcut, setLanguage, localize, shortcutLabel, getLocale } from './i18n.js';
import { visibleModes, modeFor, withMode } from './modes.js';
import { modeShownNow } from './mode-check.js';
import { icons } from './icons.js';
import {
  api,
  esc,
  $,
  $$,
  listTime,
  groupLabel,
  longDate,
  readerDate,
  hhmm,
  numericDate,
  fileSize,
  person,
  formatAddress,
  avatar,
  hue,
  initials,
  cleanPreview,
  toast,
  dropToast,
  dropTaggedToast,
  showingToast,
  runToastAction,
  showMenu,
  closeMenu,
  menuOpen,
  confirmDialog,
  choiceDialog,
  applyTheme,
  onSystemThemeChange,
  isLight,
  afterDrag
} from './ui.js';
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
// The availability panel registers itself with the calendar; applyBooking puts the booking page on the calendar.
import { applyBooking } from './calendar-free.js';
import { splitNewMail, addToToast, newMailToastFor } from './new-mail.js';
import { report, reportError, handled } from './diag.js';

// Sidebar entries. `drop` marks a folder role that accepts dragged messages.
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
  { id: 'all', get label() { return t('mailbox.filters.all'); } },
  { id: 'unread', get label() { return t('mailbox.filters.unread'); } },
  { id: 'starred', get label() { return t('mailbox.filters.starred'); } },
  { id: 'attachments', get label() { return t('mailbox.filters.attachments'); } }
];
const LIST_MIN = 300;
const LIST_MAX = 640;
const SIDEBAR_W = 236;
const RAIL_W = 60;
// The chat panel docks beside the reader in wide windows and slides over it in narrower ones.
const AGENT_MIN = 320;
const AGENT_MAX = 560;
// The breakpoints in styles.css, asked the way the CSS asks them. At a fractional zoom the window can be 1239.4 CSS px
// wide: the CSS docks the panel there, while window.innerWidth, a whole number, says 1239 (#47).
const OVERLAY_QUERY = matchMedia('(max-width: 1239px)');
const NARROW_QUERY = matchMedia('(max-width: 860px)');

// The window's width in whole CSS px, rounded down, for the sums that leave the reader its 420 px. window.innerWidth
// can round up (1252.8 px gives 1253), which would take a fraction of a pixel from the reader. A media query sees the
// exact width and, unlike measuring an element, costs no layout while the window is being resized.
function viewWidth() {
  const w = window.innerWidth;
  return matchMedia(`(min-width: ${w}px)`).matches ? w : w - 1;
}

export const S = {
  data: null,
  scope: 'all',
  view: 'inbox',
  folder: null,
  query: '',
  searchScope: 'view',
  filter: 'all',
  list: [],
  counts: null,
  selectedId: null,
  // The open email a quick filter keeps showing until another opens, also after Back in a narrow window, though it no
  // longer matches: one opened while unread, which opening reads, and one whose flag the user changed under the filter
  // for it (keepOpen), such as one unstarred under Starred. keptFlags: the flags it is kept for, 'unread' and 'starred'.
  keptId: null,
  keptFlags: new Set(),
  checked: new Set(),
  anchorId: null,
  // The keyboard position, shown as a focus ring: where Shift+arrows grow a selection from, the email the select key
  // adds or removes, and where Ctrl+arrows move to without opening anything. selectedId stays the message on screen.
  cursorId: null,
  // The selection was made with the select key (keymap.js toggleSelect). Until it is cleared, the step keys move the
  // focus ring and keep it, as in Gmail.
  picking: false,
  message: null,
  // The email the reading pane let go of when the rows on screen left it out (reconcileReader), { id, subject, known }:
  // the empty pane names it and offers it again. outside: the open email's id when it was opened outside the rows on
  // purpose, such as with Show it anyway, a related email or from the chat panel, or unstarred under the Starred view
  // (setStarred); a banner says so, and it stays open.
  dropped: null,
  outside: null,
  // What main was asked for the list (refreshOnce), and the open email with what main was asked when it last listed
  // it, { id, key }: an email main stops listing for the same ask moved or was deleted, and one a new search, folder
  // or account leaves out is named in the empty pane (reconcileReader).
  listedFor: '',
  held: null,
  loading: false,
  expanded: false,
  details: false,
  attachmentsOpen: true,
  // Stacks of mail from one sender that the user unfolded.
  openStacks: new Set(),
  // The related emails under the open email, { id, list }, from main's related(); and the email whose related emails
  // all show, past the first few.
  related: null,
  relatedAll: null,
  // Open the newest message after the next load (at start and on a folder switch).
  autoOpen: true,
  // The inline editor in the reading pane, when one is open.
  composer: null,
  // Inbox categories from main (categories/), and the tab on screen: a category id, or null for all of the inbox.
  categories: null,
  category: null,
  // Mail older than the cache keeps. olderMore: how many older emails Load older can bring into the list on screen;
  // loadingOlder: the list it is loading for (olderKey()). server: the server search under a search's results,
  // { key, query, state: 'searching', 'done' or 'failed', more, error }; null while nothing is searched.
  olderMore: 0,
  loadingOlder: null,
  server: null
};

// Layout preferences live in the renderer; they only matter to this window. mode: 'mail', 'calendar', 'meeting' or
// 'chat'.
const prefs = { listWidth: 400, sidebarCollapsed: false, agentOpen: false, agentWidth: 380, sidebarWithAgent: false, mode: 'mail', relatedOpen: true, ...readPrefs() };
// The modes that show: team chat is a mode only while the server has it (chat.available(), contract 5.2), and Settings >
// General > Tabs can turn any of them off (settings.hiddenModes, modes.js). A hidden mode is gone from this window: no
// tab, shortcut, badge or way in. Its accounts, data and sync stay, so it comes back as it was.
// Mail, Calendar and Meet need a mail account; without one, Chat is the mode that stays (modes.js usable).
const BASE_MODES = ['mail', 'calendar', 'meeting'];
const hiddenModes = () => (S.data && S.data.settings.hiddenModes) || [];
const hasMail = () => Boolean(S.data && S.data.accounts.length);
const shownModes = () => visibleModes(hiddenModes(), chat.available(), hasMail());
const modeShown = (mode) => shownModes().includes(mode);
// Chat saved as the mode waits for chat's state, which says whether it is there; the window starts in Mail meanwhile
// and switches once it knows (restoreChat). standIn: the mode it waits in, which is another one while Mail is hidden.
let chatWanted = prefs.mode === 'chat';
if (!BASE_MODES.includes(prefs.mode)) prefs.mode = 'mail';
let standIn = chatWanted ? prefs.mode : null;
const calendarMode = () => prefs.mode === 'calendar';
const meetingMode = () => prefs.mode === 'meeting';
const chatMode = () => prefs.mode === 'chat';
function readPrefs() {
  try {
    return JSON.parse(localStorage.getItem('rukoo.layout') || '{}');
  } catch (_) {
    return {};
  }
}
function savePrefs() {
  localStorage.setItem('rukoo.layout', JSON.stringify(prefs));
}

const root = document.documentElement;

// ---------- data ----------

let renderedLanguage = null;
let refreshTimer = null;
let pending = null;
let again = false;
// Passes that failed in a row, and the try that follows one. A failed pass is tried again after RETRY_MS[failures - 1],
// and then every 10 seconds: a failure that passes, such as main being busy, heals by itself, and one that comes back
// every time costs a list from main every 10 seconds. The log gets the first failure, one that says something else,
// and every REPORT_EVERY-th after that.
let failures = 0;
let lastFailure = '';
let retryTimer = null;
const RETRY_MS = [1000, 2000, 5000, 10000];
const REPORT_EVERY = 30;

export function scheduleRefresh(ms = 60) {
  clearTimeout(refreshTimer);
  // The pass reports its own failure (refreshFailed); the timer has no one to hand it to.
  refreshTimer = setTimeout(() => refresh().catch(() => {}), ms);
}

// Coalesces overlapping refreshes: a call during a running refresh triggers exactly one more pass. That pass also
// runs when the one before it failed, since it was asked for with newer data in mind. The promise rejects with the
// last pass's error, which is in the log already.
export function refresh() {
  if (pending) {
    again = true;
    return pending;
  }
  clearTimeout(retryTimer);
  pending = (async () => {
    let error = null;
    do {
      again = false;
      try {
        await refreshOnce();
        error = null;
      } catch (err) {
        error = err;
        refreshFailed(err);
      }
    } while (again);
    if (error) throw error;
    if (failures) {
      report('refresh', { reason: 'recovered', failures });
      failures = 0;
      lastFailure = '';
    }
  })().finally(() => {
    pending = null;
  });
  return pending;
}

// A pass that failed left the list as it was: it goes in the log, and is tried again in a moment.
function refreshFailed(err) {
  failures++;
  const message = String((err && err.message) || err);
  if (failures === 1 || message !== lastFailure || failures % REPORT_EVERY === 0) {
    console.error('Refreshing the window failed:', err);
    reportError('refresh', err, { failures });
  } else handled(err);
  lastFailure = message;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => refresh().catch(() => {}), RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
}

function searchingAll() {
  return Boolean(S.query.trim()) && S.searchScope !== 'view';
}

// The .ics files main has opened and this window has yet to show (inviteFiles in main.js). Only once the first state
// is in, so the card is in the user's language. While Calendar is hidden nothing waits: the notice's Turn on opens
// them at once, and without it the person opens the file again later.
async function takeInviteFiles() {
  if (!S.data) return;
  const tokens = await api('inviteFiles').catch(() => []);
  if (!tokens.length) return;
  const open = () => {
    for (const token of tokens) openInviteFile(token, { openEvent: openCalendarEvent, calendarOn: () => modeShown('calendar') });
  };
  whenModeShown('calendar', open);
}

// Open in calendar on an invitation's card, and an event a meeting was recorded for.
function openCalendarEvent(id, start) {
  if (!modeShown('calendar')) return modeOffNotice('calendar', { run: () => openCalendarEvent(id, start) });
  setMode('calendar');
  calendar.openEvent(id, Number.isFinite(start) ? start : undefined);
}

// ---------- modes that show (Settings > General > Tabs) ----------

const MODE_OFF = {
  mail: 'settings.modes.offMail',
  'mail-open': 'settings.modes.offMailOpen',
  calendar: 'settings.modes.offCalendar',
  meeting: 'settings.modes.offMeeting',
  chat: 'settings.modes.offChat'
};

// The user asked for something of a hidden mode (an email link, an email from the chat panel or the sorting panel, a
// calendar file, a meeting, a team chat invitation): a notice says the mode is off, with a button that turns it on and
// then does what they asked for (run). Nothing asks for an account on its behalf. what: the notice's wording, when it
// isn't the mode's own ('mail-open' for an email to show).
// onGone: when the notice goes without Turn on.
function modeOffNotice(mode, { run = null, what = mode, onGone = null } = {}) {
  if (!MODE_OFF[what]) return onGone && onGone();
  toast(t(MODE_OFF[what]), { tag: `mode-off:${mode}`, onGone, action: { label: t('settings.modes.turnOn'), shortcut: false, run: () => turnModeOn(mode, run) } });
}

// run() now while mode shows, else after the notice's Turn on.
function whenModeShown(mode, run, what = mode) {
  if (modeShown(mode)) return run();
  modeOffNotice(mode, { run, what });
}

// Whether mode still shows, in this window and as main has it now: asked after an await, before something of that
// mode opens, is marked read or shows a notice. The window's own copy of the setting follows main a moment later.
async function stillShown(mode) {
  return modeShown(mode) && (await modeShownNow(mode)) && modeShown(mode);
}

// An email asked for while Mail is off, such as from the sorting panel: the notice's Turn on opens it as it is then,
// found by an identity a uid given out again can't point elsewhere with (engine.js messageIdentity). Gone by then, a
// notice says so and nothing opens.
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
    // From the list as the tabs show it, like the Tabs page's switches (modes.js withMode).
    await api('updateSettings', { hiddenModes: withMode(hiddenModes(), mode, false, chat.available(), hasMail()) });
  } catch (err) {
    return toast(err.message, 5000);
  }
  await refresh().catch(() => {});
  if (!modeShown(mode)) return;
  if (windowRuns()) setMode(mode);
  if (run) run();
}

// A way in from outside the window that main turned down because its mode is hidden (main.js offerHiddenMode). An
// email link comes with its id: Turn on starts that email after all.
async function takeModeOff() {
  if (!S.data) return;
  const off = await api('takeModeOff').catch(() => null);
  if (!off || !off.mode) return;
  const run = off.mailto ? () => api('openHeldMailto', off.mailto).catch((err) => toast(err.message, 5000)) : null;
  // A notice that goes without Turn on lets main forget the link, recipients and text included.
  const onGone = off.mailto ? () => api('dropHeldMailto', off.mailto).catch(() => {}) : null;
  modeOffNotice(off.mode, { run, onGone });
}

// A mode that no longer shows, turned off in Settings or Chat gone from the server: the window leaves it for the
// first one that does. Before the window is drawn it just starts there.
function leaveHiddenMode() {
  const next = modeFor(prefs.mode, hiddenModes(), chat.available(), hasMail());
  if (next === prefs.mode) return;
  if (standIn === prefs.mode) standIn = next;
  if (!$('#app .shell')) {
    prefs.mode = next;
    savePrefs();
    return;
  }
  switchMode(next);
}

// What changed with the modes since the last pass. A mode that went takes its in-window notices along: the new-mail
// toast, a chat alert, booking news and a notice that it is off. Others that draw a mode's controls, such as an
// invitation's card and the composer's calendar button, hear it through rukoo:modes-changed.
const MODE_TOASTS = {
  mail: (tag) => tag === 'mode:mail',
  calendar: (tag) => tag === 'mode:calendar',
  meeting: () => false,
  chat: (tag) => tag.startsWith('chat:')
};
let modesShown = null;
function modesChanged() {
  const now = shownModes();
  if (modesShown && now.join(',') === modesShown.join(',')) return;
  const gone = (modesShown || []).filter((m) => !now.includes(m));
  modesShown = now;
  document.body.classList.toggle('hides-mail', !modeShown('mail'));
  document.body.classList.toggle('hides-calendar', !modeShown('calendar'));
  document.body.classList.toggle('hides-meeting', !modeShown('meeting'));
  document.body.classList.toggle('hides-chat', !modeShown('chat'));
  for (const m of gone) dropTaggedToast(MODE_TOASTS[m]);
  // The reading pane goes with Mail: an email being written there moves to a compose window, as its pop-out does.
  if (gone.includes('mail')) S.composer?.popOut();
  // A notice that a mode is off goes once it is on again.
  dropTaggedToast((tag) => tag.startsWith('mode-off:') && now.includes(tag.slice(9)));
  S.composer?.modesChanged(S.data);
  document.dispatchEvent(new CustomEvent('rukoo:modes-changed'));
}

async function refreshOnce() {
  const data = await api('state');
  const first = !S.data;
  // With Mail, Calendar and Meet all hidden, Chat is the only mode: the first pass waits for chat's state, so the
  // window starts there instead of in Mail for a moment.
  if (first && !chat.known() && BASE_MODES.every((m) => (data.settings.hiddenModes || []).includes(m))) await chat.refreshState();
  S.data = data;
  // A default account changed in Settings or a compose window: the editor's link beside From follows it.
  S.composer?.accountsChanged(data);
  const languageChanged = renderedLanguage !== data.settings.language;
  setLanguage(data.settings.language);
  renderedLanguage = data.settings.language;
  localize();
  // The theme goes on before anything is drawn again, so a theme and a language picked in one Settings visit redraw
  // the mail and the editor's quote once, in the theme the page now has. A theme alone lands here after
  // main's 'theme' event redrew with the old one. The empty reading pane redraws too: its lines are in the language.
  const wasLight = isLight();
  applyTheme(data.settings.theme);
  if (languageChanged || isLight() !== wasLight) {
    renderReader();
    S.composer?.retheme(data);
  }
  if (first) takeInviteFiles();
  // In the user's language, now that it is set.
  if (first) takeUndoNotices();
  if (languageChanged) {
    agentPanel?.relocalize();
    calendar.relocalize();
    meeting.relocalize();
    chat.relocalize();
  }
  // With one account, "Alle accounts" would just repeat it; show the account itself.
  if (data.accounts.length === 1) S.scope = data.accounts[0].id;
  else if (!data.accounts.some((a) => a.id === S.scope)) S.scope = 'all';
  if (S.searchScope === 'account' && S.scope === 'all') S.searchScope = 'all';
  const query = searchingAll()
    ? { scope: S.searchScope === 'all' ? 'all' : S.scope, view: 'everything', query: S.query }
    : { scope: S.scope, view: S.view, folder: S.folder, query: S.query };
  const [list, counts, categories, older] = await Promise.all([
    api('list', query),
    api('counts', S.scope),
    api('categoriesState').catch(() => S.categories),
    api('olderState', query).catch(() => ({ more: 0, server: 0 }))
  ]);
  const key = JSON.stringify(query);
  S.list = list;
  S.listedFor = key;
  S.counts = counts;
  S.categories = categories;
  S.olderMore = older.more;
  planServerSearch(query, older.server);
  setCategories(categories);
  setKeymap(data.settings.keymap);
  if (S.updates === undefined) S.updates = await api('updatesState').catch(() => null);
  const ids = new Set(S.list.map((m) => m.id));
  for (const id of S.checked) if (!ids.has(id)) S.checked.delete(id);
  // A mode turned off in Settings, here or in another window, goes at once.
  leaveHiddenMode();
  modesChanged();
  renderShell();
  // After the shell, which holds the reading pane; the newest email that opens below makes way for the editor.
  if (first) takeSendFailures();
  if (first) takeModeOff();
  if (first) takeMailSetup();
  if (!data.accounts.length) return noMailAccount();
  renderSearch();
  renderSidebar();
  renderList();
  reconcileReader();
  if (S.checked.size > 1) renderReader();
  else renderReaderNav();
  retryAfterSync();
  autoOpen();
  // "What's new" opens once for everyone, on the first start of a version that has one.
  if (!S.whatsNewAsked) {
    S.whatsNewAsked = true;
    api('whatsNewState')
      .then((w) => w && w.show && showWhatsNew())
      .catch(() => {});
  }
  // Account names and colours show in the calendar too.
  if (calendarMode()) {
    if (calendar.isOpen()) calendar.reload();
    else calendar.show();
  }
  if (meetingMode() && !meeting.isOpen()) meeting.show();
  if (chatMode() && !chat.isOpen()) chat.show();
  restoreChat();
  // Chat's state may have come before the mailbox did: a pending join opens Chat now (chat.js maybeTakeJoin).
  chat.offerPendingJoin();
}

// Chat was the mode when the window last closed: once chat's state says it is there, and the mailbox is up, the window
// goes back to it. Without it the window stays in Mail. Once only: after that the user picks the mode.
function restoreChat() {
  if (!chatWanted || !S.data || !S.data.accounts.length || !chat.known()) return;
  chatWanted = false;
  const waited = standIn;
  standIn = null;
  if (modeShown('chat') && prefs.mode === waited) setMode('chat');
}

// Chat's state changed whether it is there or signed in (chat.js): the tabs gain or lose Chat, and a window in Chat
// mode without it goes to the first mode that shows. Without a mail account, a Rukoo account alone opens Chat
// (noMailAccount).
function chatAvailability() {
  setupChatChanged();
  if (!S.data) return;
  modesChanged();
  if (!S.data.accounts.length) return noMailAccount();
  if (!modeShown(prefs.mode)) leaveHiddenMode();
  else renderSidebar();
  restoreChat();
}

// Team chat without a mail account (RUK-234): signed in to a Rukoo account whose server has team chat, with Chat not
// turned off in Settings. The window runs in Chat; Mail, Calendar and Meetings open the setup page to add a mail
// account first (setMode).
const chatOnly = () => Boolean(S.data && !S.data.accounts.length && chat.known() && chat.available() && chat.signedIn() && modeShown('chat'));
// The window runs: with a mail account, or with Chat alone. The first-run page covers it otherwise.
const windowRuns = () => Boolean(S.data && (S.data.accounts.length || chatOnly()));

let setupAfterSettings = false;

// No mail account: Chat with a Rukoo account, else the first-run setup page. The window waits for chat's state before
// it picks, so a restart in Chat doesn't show the setup page first.
function noMailAccount() {
  if (!chat.known()) return;
  // The title bar's classes follow (chat-only, no-accounts).
  if (S.data) renderShell();
  if (!chatOnly()) {
    // Signed out in Settings: the first-run page waits until Settings closes, so one page at a time takes Escape.
    if (document.querySelector('#overlays .page.settings')) {
      if (!setupAfterSettings) {
        setupAfterSettings = true;
        document.addEventListener(
          'rukoo:settings-closed',
          () => {
            setupAfterSettings = false;
            noMailAccount();
          },
          { once: true }
        );
      }
      return;
    }
    if (!document.querySelector('.page.setup')) openSetup(ctx, { first: true });
    return;
  }
  // A setup page the person opened to add mail stays; the first-run one makes way. The setup wizard someone is going
  // through stays too, and the window waits for its end to pick Chat (setup.js closeSetup).
  if (!closeSetup({ firstOnly: true })) return;
  chatWanted = false;
  if (!chatMode()) {
    const was = prefs.mode;
    prefs.mode = 'chat';
    savePrefs();
    if (was === 'calendar') calendar.hide();
    if (was === 'meeting') meeting.hide();
    renderShell();
  }
  renderSidebar();
  if (!chat.isOpen()) chat.show();
}

// Set up email in a compose window that has no account to write from (main.js composeSetup), which brought this window
// forward or made it anew. Main holds the request until this window takes it: when told and after the first state. A
// window made anew waits for chat's state first, which decides between the first-run page and Chat (noMailAccount).
async function takeMailSetup() {
  if (!S.data || !(await api('takeMailSetup').catch(() => false))) return;
  if (!chat.known()) await chat.refreshState();
  setUpMailFromCompose();
}

// The page that adds a mail account. A setup page that is open already stays as it is, with what was typed in it. Open
// Settings stays too, and the page opens once it closes, so one page at a time takes Escape. In Chat without a mail
// account the page opens over Chat, and Mail opens once the account is added.
let mailSetupAfterSettings = false;
function setUpMailFromCompose() {
  if (!S.data || S.data.accounts.length || document.querySelector('.page.setup')) return;
  if (document.querySelector('#overlays .page.settings')) {
    if (!mailSetupAfterSettings) {
      mailSetupAfterSettings = true;
      document.addEventListener(
        'rukoo:settings-closed',
        () => {
          mailSetupAfterSettings = false;
          setUpMailFromCompose();
        },
        { once: true }
      );
    }
    return;
  }
  if (chatOnly()) openSetup(ctx, { added: () => modeShown('mail') && setMode('mail') });
  else noMailAccount();
}

// After a sign-up or sign-in from the setup page's team chat steps: Chat, with the Join dialog when a link came along.
async function enterChat() {
  await chat.refreshState();
  await refresh().catch(() => {});
  if (S.data && S.data.accounts.length && modeShown('chat')) setMode('chat');
}

// ---------- older mail ----------

// The list on screen, as Load older takes it.
function olderKey() {
  return JSON.stringify([S.scope, S.view, S.folder || null]);
}

// Under a search's results Rukoo also searches the server for older mail than it keeps, once the typing stops, when
// the folders searched have any (onServer, from olderState). query is the request the list on screen came from, which
// the search follows (server-search.js). A search with another text, scope or folder starts again; a result for one
// that is no longer on screen is dropped.
let serverTimer = null;
function planServerSearch(query, onServer) {
  const next = planSearch(S.server, query, onServer);
  if (next === S.server) return;
  clearTimeout(serverTimer);
  S.server = next;
  if (next) serverTimer = setTimeout(() => searchServer(next.key), 450);
}

// Main searches a few folders per account at a time (engine.searchServer()), so this asks for the next ones until none
// are left, and the list shows what the folders searched so far found meanwhile. A search no longer on screen stops.
async function searchServer(key) {
  const s = S.server;
  if (!s || s.key !== key) return;
  let more = 0;
  const errors = [];
  for (let resume = false; ; resume = true) {
    let res;
    try {
      res = await api('searchServer', { ...s.query, resume });
    } catch (err) {
      res = { errors: [err.message] };
    }
    if (S.server !== s) return;
    more += res.more || 0;
    errors.push(...(res.errors || []));
    if (!res.remaining) break;
    await refresh().catch(() => {});
    if (S.server !== s) return;
  }
  S.server = { ...s, state: errors.length ? 'failed' : 'done', more, error: errors.join('\n') };
  refresh();
}

function retryServerSearch() {
  if (!S.server) return;
  S.server = { ...S.server, state: 'searching' };
  renderList();
  searchServer(S.server.key);
}

async function loadOlder() {
  if (S.loadingOlder) return;
  const key = olderKey();
  const focused = document.activeElement && document.activeElement.closest('.list-older');
  S.loadingOlder = key;
  renderList();
  try {
    await api('loadOlder', { scope: S.scope, view: S.view, folder: S.folder });
  } catch (err) {
    toast(t('mailbox.older.loadFailed', { error: err.message }), 6000);
  }
  S.loadingOlder = null;
  await refresh();
  // The button is drawn again; the keyboard stays on it, or on the list once everything is in.
  if (focused && olderKey() === key) ($('.list-older .btn') || $('.list-scroll'))?.focus();
}

// The row at the end of the list. Without a search: Load older, while the server has more of the folders listed.
// Under a search: how the search of older mail on the server went.
function olderHtml() {
  if (S.query.trim()) {
    const s = S.server;
    if (!s) return '';
    if (s.state === 'searching') return `<div class="list-older"><span class="spinner"></span><span class="t">${esc(t('mailbox.older.searching'))}</span></div>`;
    if (s.state === 'failed') {
      return `<div class="list-older failed"><span class="t">${esc(t('mailbox.older.failed', { error: s.error }))}</span><button class="btn secondary sm" data-action="older-retry" data-i18n="common.actions.retry">${esc(t('common.actions.retry'))}</button></div>`;
    }
    const n = rows().filter((m) => m.older).length;
    const more = s.more ? `<span class="h">${esc(t('mailbox.older.more', { count: s.more }))}</span>` : '';
    return `<div class="list-older"><span class="t">${esc(n ? t('mailbox.older.found', { count: n }) : t('mailbox.older.none'))}</span>${more}</div>`;
  }
  if (!S.olderMore || S.view === 'saved') return '';
  // While it loads, the spinner takes the icon's place, so the button keeps its width; its name says it is loading.
  const loading = S.loadingOlder === olderKey();
  const busy = loading ? ` disabled aria-busy="true" aria-label="${esc(t('mailbox.older.loading'))}"` : '';
  return `<div class="list-older"><button class="btn secondary sm" data-action="older-load"${busy}><span class="ic">${loading ? '<span class="spinner"></span>' : icons.down}</span>${esc(t('mailbox.older.load'))}</button><span class="h">${esc(t('mailbox.older.available', { count: S.olderMore }))}</span></div>`;
}

// Show the newest message instead of an empty reading pane. It stays unread until you open it yourself.
function autoOpen() {
  if (!S.autoOpen) return;
  S.autoOpen = false;
  if (S.composer || S.selectedId || S.checked.size || S.query.trim() || NARROW_QUERY.matches) return;
  // The newest message, whatever order the list is sorted in; a stack it is folded into opens with it.
  const newest = rows().reduce((a, b) => (!a || b.date > a.date ? b : a), null);
  if (newest) openMessage(newest.id, { auto: true });
}

function account(id) {
  return S.data.accounts.find((a) => a.id === id);
}

function scopedAccounts() {
  return S.scope === 'all' ? S.data.accounts : [account(S.scope)].filter(Boolean);
}

function viewLabel() {
  if (S.view === 'folder') {
    const acc = account(S.scope);
    const f = acc && acc.folders.find((x) => x.path === S.folder);
    return f ? f.name : S.folder;
  }
  return LABELS[S.view]?.() || t('mailbox.folders.inbox');
}

function folderName(m) {
  const acc = account(m.accountId);
  const f = acc && acc.folders.find((x) => x.path === m.folder);
  return f ? f.name : m.folder;
}

// The shortest label that still tells the accounts apart: "gmail", "gmail.com", the name before the @, or the address.
let labelCache = { key: '', labels: {} };
function accountLabel(acc) {
  const accounts = S.data.accounts;
  const key = accounts.map((a) => a.email).join(',');
  if (labelCache.key !== key) {
    const unique = (list) => new Set(list.map((x) => x.toLowerCase())).size === list.length;
    const domain = (a) => a.email.split('@')[1] || a.email;
    const candidates = [
      accounts.map((a) => domain(a).replace(/\.[^.]+$/, '')),
      accounts.map(domain),
      accounts.map((a) => a.email.split('@')[0]),
      accounts.map((a) => a.email)
    ];
    const pick = candidates.find(unique) || candidates[3];
    labelCache = { key, labels: Object.fromEntries(accounts.map((a, i) => [a.id, pick[i]])) };
  }
  return labelCache.labels[acc.id] || acc.email;
}

// Inbox categories show as tabs in the inbox, while categories are on and nothing is searched.
const categoriesOn = () => Boolean(S.categories && S.categories.enabled && S.categories.categories.length) && S.view === 'inbox' && !S.query.trim();
const categoryOf = (id) => (S.categories && S.categories.categories.find((c) => c.id === id)) || null;
// An email's category in a list that mixes them: Inbox itself, a search, or a view built from the inbox such as
// VIPs. Not in a category's own tab, whose header says it already.
const rowCategory = (m) => (m.category && S.categories && S.categories.enabled && !(categoriesOn() && categoryOf(S.category)) ? categoryOf(m.category) : null);


// The categories Inbox itself leaves out: their Show in Inbox switch is off.
const hiddenCategories = () => new Set(((S.categories && S.categories.categories) || []).filter((c) => c.inbox === false).map((c) => c.id));

// The list in the category tab on screen. Inbox itself leaves out the categories set not to show there.
function categoryRows() {
  if (!categoriesOn()) return S.list;
  if (categoryOf(S.category)) return S.list.filter((m) => m.category === S.category);
  const hidden = hiddenCategories();
  return hidden.size ? S.list.filter((m) => !hidden.has(m.category)) : S.list;
}

// The reading pane shows an email while the rows on screen hold it: the folder or category tab, narrowed by the search
// and the quick filter. One that leaves them leaves the reading pane too, so the toolbar never acts on an email the
// list doesn't show. When a search, the quick filter or the category tab leaves it out, the pane names it
// and can show it anyway (dropReader). So it does when a new search, folder or account leaves it out, as after a
// search found an older email on the server and is cleared. Only one main stops listing for the same ask moved, was
// deleted elsewhere or saved anew as a draft, and the pane is just empty then. An email the user unstars or marks read
// under the quick filter for it stays (keepOpen), and one unstarred under the Starred view stays under the banner
// (setStarred), as does one whose sender leaves the VIPs under the VIP view (vipToggled). An email opened outside the
// rows on purpose stays under its banner, which goes once the rows hold it; one main listed before goes from the pane
// once main's copy of the mailbox no longer has it (outsideGone).
// The email the pane named opens again when the rows hold it again, as after the search is cleared or once the
// server's part of a search finds it; a narrow window, which shows one pane at a time, stays on the list. The editor
// stays where it is.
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
      if (gone) closeReader();
      else dropReader();
    } else if (shown) {
      S.outside = null;
      $('.reader .reader-outside')?.remove();
    } else if (!listed && S.held && S.held.id === id) outsideGone(id);
    return;
  }
  const d = S.dropped;
  if (d && !S.checked.size && !NARROW_QUERY.matches && inRows(d.id)) openMessage(d.id, { auto: true });
}

function inRows(id) {
  return rows().some((m) => m.id === id);
}

// An email under the banner that main listed before and lists no more, such as one unstarred under Starred, may also
// have been moved or deleted elsewhere. Main's copy of the mailbox says whether it is still there (messageIdentity);
// gone, the pane lets it go, as it does for an email in the rows.
async function outsideGone(id) {
  const ident = await api('mailIdentity', id).catch(() => undefined);
  if (ident === null && S.selectedId === id && S.outside === id && !S.composer) closeReader();
}

// The open email leaves the reading pane, which names it instead, with Show it anyway (renderReader). An email still
// loading, which the pane can't name yet, leaves the plain empty pane.
function dropReader() {
  const id = S.selectedId;
  const known = S.message && S.message.id === id ? S.message : S.list.find((x) => x.id === id);
  S.dropped = id && known ? { id, subject: known.subject || '', known } : null;
  S.selectedId = null;
  S.message = null;
  S.outside = null;
  S.expanded = false;
  renderShell();
  renderReader();
  syncRowClasses();
  agentViewChanged();
}

// Show it anyway: the email the reading pane let go of, under the banner that says the rows leave it out. The search,
// quick filter and category tab stay as they are (keepView). The redraw takes the button away, so the keyboard goes to
// the banner's Back to results.
async function showDropped() {
  const d = S.dropped;
  if (!d) return;
  clearChecks();
  await openMessage(d.id, { known: d.known, keepView: true });
  if (S.selectedId === d.id) ($('.reader [data-reader="back-to-results"]') || $('.reader .reader-scroll'))?.focus({ preventScroll: true });
}

// The open email a quick filter keeps showing though it no longer matches (keptId).
const kept = (m, flag) => m.id === S.keptId && S.keptFlags.has(flag);

// The open email the user unstars or marks read, from the reader, its row or a shortcut, stays under the Unread or
// Starred filter that was on when the flag changed, until another opens (letGo). One changed under another filter
// isn't kept, so a filter picked later leaves it out.
function keepOpen(list, flag) {
  const id = S.selectedId;
  if (!id || !list.some((m) => m.id === id)) return;
  if (S.keptId !== id) {
    S.keptId = id;
    S.keptFlags = new Set();
  }
  S.keptFlags.add(flag);
}

// The kept email starred or marked unread again matches its filter by itself, so it is kept for that flag no more: a
// later change under another filter then leaves it out (keepOpen).
function letKept(list, flag) {
  if (S.keptId && list.some((m) => m.id === S.keptId)) S.keptFlags.delete(flag);
}

// A row the list holds only because it was kept: it no longer matches the quick filter.
const keptOnly = (m) => (S.filter === 'unread' && !m.unread) || (S.filter === 'starred' && !m.starred);

// The list as shown: the category tab's list narrowed by the quick filter.
function rows() {
  const list = categoryRows();
  switch (S.filter) {
    case 'unread':
      return list.filter((m) => m.unread || kept(m, 'unread'));
    case 'starred':
      return list.filter((m) => m.starred || kept(m, 'starred'));
    case 'attachments':
      return list.filter((m) => m.hasAttachments);
    default:
      return list;
  }
}

function byId(id) {
  return S.list.find((x) => x.id === id) || (S.message && S.message.id === id ? S.message : null);
}

function checkedMessages() {
  return S.list.filter((m) => S.checked.has(m.id));
}

// What an action applies to: the checked messages, or else the message on screen.
function targets() {
  if (S.checked.size) return checkedMessages();
  // While the editor fills the reading pane, there is no message on screen to act on.
  if (S.composer) return [];
  const m = S.message && (byId(S.message.id) || S.message);
  return m && m.id ? [m] : [];
}

function cursor() {
  return S.cursorId && visibleRows().some((m) => m.id === S.cursorId) ? S.cursorId : S.selectedId;
}

// ---------- shell ----------

function agentDocked() {
  return Boolean(prefs.agentOpen) && !OVERLAY_QUERY.matches;
}

// Docked, the panel gives way so the list keeps its minimum and the reader its 420 px (4 px: the workspace's
// two borders and the two dividers). The chosen width comes back when the window is wider again.
function agentWidth() {
  let max = AGENT_MAX;
  if (agentDocked()) max = Math.min(max, viewWidth() - (sidebarCollapsed() ? RAIL_W : SIDEBAR_W) - LIST_MIN - 420 - 4);
  return Math.round(Math.max(AGENT_MIN, Math.min(max, Number(prefs.agentWidth) || 380)));
}

// With the chat open the folders shrink to the rail, so the screen shows three columns instead of four.
// The rail button can bring them back for as long as the chat is open; below 1440 px a docked chat
// needs the room, so the rail stays.
function sidebarCollapsed() {
  const width = viewWidth();
  if (width < 1100) return true;
  if (prefs.agentOpen) return !prefs.sidebarWithAgent || (agentDocked() && width < 1440);
  return prefs.sidebarCollapsed;
}

function listWidth() {
  // The docked chat plus its handle and the workspace's right edge. The 2 px after it: the workspace's left
  // edge and the divider between the list and the reader.
  const agent = agentDocked() ? agentWidth() + 2 : 0;
  const max = Math.max(LIST_MIN, Math.min(LIST_MAX, viewWidth() - (sidebarCollapsed() ? RAIL_W : SIDEBAR_W) - agent - 2 - 420));
  return Math.round(Math.max(LIST_MIN, Math.min(max, prefs.listWidth)));
}

function renderShell() {
  const app = $('#app');
  if (!app.querySelector('.shell')) {
    app.innerHTML = `<div class="shell">
      <aside class="sidebar" data-i18n-aria-label="mailbox.layout.folders" aria-label="${esc(t('mailbox.layout.folders'))}"><div class="sidebar-main"></div></aside>
      <div class="workspace">
        <section class="calendar" data-i18n-aria-label="calendar.title" aria-label="${esc(t('calendar.title'))}"></section>
        <section class="meeting" data-i18n-aria-label="meeting.title" aria-label="${esc(t('meeting.title'))}" data-tab="transcript"></section>
        <section class="chat" data-i18n-aria-label="chat.view.label" aria-label="${esc(t('chat.view.label'))}" data-thread="closed"></section>
        <section class="listpane" data-i18n-aria-label="mailbox.layout.messages" aria-label="${esc(t('mailbox.layout.messages'))}">
          <div class="list-head"></div>
          <div class="list-tools"></div>
          <button class="new-pill" data-action="new-mail" hidden></button>
          <div class="list-scroll" tabindex="0" role="listbox" aria-multiselectable="true" data-i18n-aria-label="mailbox.layout.messages" aria-label="${esc(t('mailbox.layout.messages'))}"></div>
        </section>
        <div class="divider" role="separator" aria-orientation="vertical" data-i18n-aria-label="mailbox.layout.listWidth" aria-label="${esc(t('mailbox.layout.listWidth'))}" tabindex="0"></div>
        <section class="reader" data-i18n-aria-label="mailbox.layout.message" aria-label="${esc(t('mailbox.layout.message'))}"></section>
      </div>
      <div class="agent-divider" role="separator" aria-orientation="vertical" data-i18n-aria-label="agent.panel.width" aria-label="${esc(t('agent.panel.width'))}" tabindex="0"></div>
      <aside class="agentpane bui" data-i18n-aria-label="agent.panel.label" aria-label="${esc(t('agent.panel.label'))}"></aside>
    </div>`;
    // The agent chip opens the chat panel: the agent's monogram and name in a track like the mode tabs', with its state
    // (renderAgentChip). While Rukoo Voice records a meeting, its clock is a segment of the same track, before the chip,
    // in every mode (meeting.js).
    $('.titlebar-actions').innerHTML = `<div class="agent-track">${meeting.indicatorHtml()}<span class="agent-sep" aria-hidden="true"></span><button type="button" class="agent-chip" data-agent-toggle aria-pressed="false"><span class="agent-av" aria-hidden="true"><span class="agent-mono"></span><span class="agent-ring"></span></span><span class="agent-name"></span><span class="agent-time" aria-hidden="true" hidden></span><span class="agent-news" aria-hidden="true"></span></button></div>`;
    $('.titlebar-actions [data-agent-toggle]').addEventListener('click', () => toggleAgent());
    renderAgentChip();
    $('.titlebar-actions [data-meeting-indicator]').addEventListener('click', (e) => openMeeting(e.currentTarget.dataset.meetingIndicator));
    meeting.renderIndicator();
    bindModeTabs();
    bindSidebar();
    bindList();
    bindDivider();
    bindAgentDivider();
    bindReader();
    renderReader();
    loadAgentPanel();
  }
  const shell = app.querySelector('.shell');
  const collapsed = sidebarCollapsed();
  shell.classList.toggle('collapsed', collapsed);
  shell.classList.toggle('expanded', S.expanded);
  // In a narrow window the reading pane takes the list's place. A selection made with the select key keeps the list,
  // so the focus ring stays in view while it grows.
  shell.classList.toggle('has-message', Boolean(S.selectedId) || (S.checked.size > 1 && !S.picking) || Boolean(S.composer));
  shell.classList.toggle('compact', S.data?.settings.density === 'compact');
  shell.classList.toggle('selecting', S.checked.size > 0);
  shell.classList.toggle('agent-open', Boolean(prefs.agentOpen));
  shell.classList.toggle('calendar-mode', calendarMode());
  document.body.classList.toggle('calendar-mode', calendarMode());
  shell.classList.toggle('meeting-mode', meetingMode());
  document.body.classList.toggle('meeting-mode', meetingMode());
  shell.classList.toggle('chat-mode', chatMode());
  document.body.classList.toggle('chat-mode', chatMode());
  // The sidebar holds folders, calendars, meetings or team chat's conversations; its name for screen readers follows,
  // also after a language change.
  const side = shell.querySelector('.sidebar');
  const sideLabel = calendarMode() ? 'calendar.sidebar.calendars' : meetingMode() ? 'meeting.sidebar.label' : chatMode() ? 'chat.sidebar.label' : 'mailbox.layout.folders';
  side.dataset.i18nAriaLabel = sideLabel;
  side.setAttribute('aria-label', t(sideLabel));
  root.style.setProperty('--sidebar-w', `${collapsed ? RAIL_W : SIDEBAR_W}px`);
  root.style.setProperty('--list-w', `${listWidth()}px`);
  root.style.setProperty('--agent-w', `${agentWidth()}px`);
  for (const b of $$('[data-agent-toggle]')) {
    b.classList.toggle('on', Boolean(prefs.agentOpen));
    b.setAttribute('aria-pressed', String(Boolean(prefs.agentOpen)));
  }
  // News shows on the chip only while the panel is closed.
  renderAgentChip();
  // Chat with a Rukoo account alone keeps the mode tabs, which lead to adding mail, and leaves out the mail search.
  document.body.classList.toggle('no-accounts', !S.data?.accounts.length && !chatOnly());
  document.body.classList.toggle('chat-only', chatOnly());
  document.body.classList.toggle('collapsed-sidebar', collapsed);
}

// ---------- chat panel ----------

// The panel loads on its own, so a fault in it can never keep the mailbox from opening. Main holds the agent
// events it must not miss until the panel says it listens (see agents/gate.js).
let agentPanel = null;
function loadAgentPanel() {
  import('./agent/panel.js')
    .then((m) => {
      agentPanel = m.mountAgentPanel(ctx);
    })
    .catch((err) => console.error('The chat panel did not load:', err));
}

// focus: move the keyboard to the chat input (Ctrl+J and the title bar button do).
function setAgentOpen(open, { focus = false } = {}) {
  const rail = sidebarCollapsed();
  prefs.agentOpen = Boolean(open);
  savePrefs();
  renderShell();
  // The folders become a rail while the chat is open; the rail button's label follows.
  if (sidebarCollapsed() !== rail) renderSidebar();
  if (prefs.agentOpen) agentPanel?.opened({ focus });
  else {
    agentPanel?.closed();
    if ($('.agentpane')?.contains(document.activeElement)) document.activeElement.blur();
  }
}

// The title bar's agent chip, as the chat panel reports it (agent/panel.js renderHead, renderNews, renderBusy).
// agent: the agent the panel shows ({id, name}), null until the panel has loaded. news: 'unread' when an answer came in
// a chat you have not seen, 'waiting' when chats wait for your approval (waiting: how many), null for none; newsName:
// the agent of the newest. busy: {since, name} while an agent works on an answer.
const agentChip = { agent: null, news: null, waiting: 0, newsName: '', busy: null };
let agentClock = null;

function setAgentPresence(agent) {
  agentChip.agent = agent && agent.id ? { id: String(agent.id), name: String(agent.name || '') } : null;
  renderAgentChip();
}

function setAgentNews(tone, { count = 0, name = '' } = {}) {
  agentChip.news = tone === 'unread' || tone === 'waiting' ? tone : null;
  agentChip.waiting = Math.max(0, Number(count) || 0);
  agentChip.newsName = String(name || '');
  renderAgentChip();
}

function setAgentBusy(busy) {
  agentChip.busy = busy && Number(busy.since) ? { since: Number(busy.since), name: String(busy.name || '') } : null;
  renderAgentChip();
}

// Whole seconds while it works, as the panel's thinking line counts them ("12s").
const busyTime = (since) => `${Math.max(0, Math.floor((Date.now() - since) / 1000))}s`;

// Closed: the agent's name with an accent dot for an answer you have not seen, or an orange count of the chats that
// wait for you, as the mode tabs show news. Open: the chip takes the panel's surface and the bell in the panel counts
// the news instead. Working, open or closed: a ring spins around the monogram, with the seconds after the name.
function renderAgentChip() {
  const b = $('.titlebar-actions [data-agent-toggle]');
  if (!b) return;
  const agent = agentChip.agent;
  const name = agent ? agent.name : '';
  b.classList.toggle('is-ready', Boolean(agent));
  const av = b.querySelector('.agent-av');
  av.style.setProperty('--h', String(hue(agent ? agent.id : '')));
  b.querySelector('.agent-mono').textContent = ([...name][0] || '').toUpperCase();
  b.querySelector('.agent-name').textContent = name;
  const news = prefs.agentOpen ? null : agentChip.news;
  b.classList.toggle('has-news', Boolean(news));
  if (news) b.dataset.news = news;
  else delete b.dataset.news;
  const mark = b.querySelector('.agent-news');
  const count = agentChip.waiting > 99 ? '99+' : String(agentChip.waiting || 1);
  mark.className = news === 'waiting' ? 'agent-news mode-badge' : news === 'unread' ? 'agent-news mode-dot' : 'agent-news';
  mark.textContent = news === 'waiting' ? count : '';
  const busy = agentChip.busy;
  b.classList.toggle('is-working', Boolean(busy));
  const time = b.querySelector('.agent-time');
  time.hidden = !busy;
  time.textContent = busy ? busyTime(busy.since) : '';
  // The seconds tick without a redraw, so the ring keeps turning and the label stays as it is for a screen reader.
  if (busy && !agentClock) {
    agentClock = setInterval(() => {
      const el = agentChip.busy && $('.titlebar-actions [data-agent-toggle] .agent-time');
      if (el) el.textContent = busyTime(agentChip.busy.since);
    }, 1000);
  } else if (!busy && agentClock) {
    clearInterval(agentClock);
    agentClock = null;
  }
  // What a click does and what goes on: news first, as it waits for you, then the work.
  const who = agentChip.newsName || name;
  const label = !agent
    ? t('agent.panel.label')
    : news === 'waiting'
      ? agentChip.waiting > 1
        ? tShortcut('agent.panel.toggleWaitingMany', { count: agentChip.waiting })
        : tShortcut('agent.panel.toggleWaiting', { name: who })
      : news === 'unread'
        ? tShortcut('agent.panel.toggleUnread', { name: who })
        : busy
          ? tShortcut('agent.panel.toggleWorking', { name: busy.name || name })
          : tShortcut('agent.panel.toggle', { name });
  b.title = label;
  b.setAttribute('aria-label', label);
}

function toggleAgent() {
  setAgentOpen(!prefs.agentOpen, { focus: !prefs.agentOpen });
}

// "Add to chat" in the message and bulk menus: the emails go with the message being written in the chat, as when they
// are dragged onto it, and the menus make that a keyboard path too. The chat opens first when it is closed.
function addToChatItem(list) {
  if (!agentPanel) return null;
  return {
    icon: 'sparkle',
    get label() {
      return t('agent.panel.addToChat');
    },
    action: () => {
      if (!prefs.agentOpen) setAgentOpen(true);
      // An open panel follows the email on screen only after agentViewChanged's wait; it follows now, so the emails
      // go to the chat it is about to show, not the one before.
      else agentPanel.sync();
      return agentPanel.addEmails(list.map((m) => m.id));
    }
  };
}

// Main keeps track of what is on screen so agents can see it too; the panel follows the open email.
let viewTimer = null;
function agentViewChanged() {
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => {
    // In Chat mode the agent learns only that: no email, meeting or conversation (contract 5.2, 5.11).
    if (chatMode()) {
      api('agentView', { mode: 'chat', meetingId: null, openMessageId: null, checkedIds: [], scope: S.scope, view: S.view, folder: S.folder, composer: null }).catch(() => {});
      agentPanel?.sync();
      return;
    }
    const c = S.composer;
    api('agentView', {
      mode: meetingMode() ? 'meeting' : calendarMode() ? 'calendar' : 'mail',
      meetingId: meeting.current()?.id || null,
      openMessageId: S.selectedId || null,
      checkedIds: [...S.checked].slice(0, 50),
      scope: S.scope,
      view: S.view,
      folder: S.folder,
      composer: c ? { mode: c.opts.mode, replyToId: c.opts.mode !== 'draft' ? c.opts.id || null : null, draftId: c.draftId || null } : null
    }).catch(() => {});
    agentPanel?.sync();
  }, 150);
}

function bindAgentDivider() {
  const div = $('.agent-divider');
  const set = (w) => {
    prefs.agentWidth = Math.round(w);
    root.style.setProperty('--agent-w', `${agentWidth()}px`);
    root.style.setProperty('--list-w', `${listWidth()}px`);
  };
  div.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    div.setPointerCapture(e.pointerId);
    div.classList.add('dragging');
    const right = $('.shell').getBoundingClientRect().right;
    const move = (ev) => set(right - ev.clientX);
    const up = () => {
      div.classList.remove('dragging');
      div.removeEventListener('pointermove', move);
      div.removeEventListener('pointerup', up);
      prefs.agentWidth = agentWidth();
      savePrefs();
      renderShell();
    };
    div.addEventListener('pointermove', move);
    div.addEventListener('pointerup', up);
  });
  div.addEventListener('dblclick', () => {
    set(380);
    savePrefs();
    renderShell();
  });
  div.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    set(agentWidth() + (e.key === 'ArrowLeft' ? 24 : -24));
    prefs.agentWidth = agentWidth();
    savePrefs();
    renderShell();
  });
}

// ---------- search (in the title bar) ----------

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
      <kbd class="search-kbd">${esc(shortcutLabel('Ctrl+E'))}</kbd>`;
    const input = box.querySelector('input');
    input.addEventListener('input', () => {
      S.query = input.value;
      box.classList.toggle('has-text', Boolean(input.value));
      scheduleRefresh(120);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (input.value) clearSearch();
        else $('.list-scroll').focus();
      }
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
      showMenu(
        e.currentTarget,
        [
          { heading: t('mailbox.search.in') },
          ...options.map((o) => ({
            label: o === 'view' ? t('mailbox.search.folderNamed', { folder: viewLabel() }) : searchScopeLabel(o),
            checked: S.searchScope === o,
            action: () => {
              S.searchScope = o;
              refresh();
              input.focus();
            }
          }))
        ],
        { align: 'right' }
      );
    });
    // A press anywhere on the field, its magnifier included, puts the cursor in it. The smallest title bar can leave
    // the field narrower than its input, which it then cuts off.
    box.addEventListener('mousedown', (e) => {
      if (e.target === input || e.target.closest('.search-scope')) return;
      e.preventDefault();
      input.focus();
    });
  }
  const input = box.querySelector('input');
  box.title = `${t('mailbox.search.label')} (${shortcutLabel('Ctrl+E')})`;
  input.placeholder = S.searchScope === 'view' ? t('mailbox.search.placeholder', { scope: viewLabel() }) : t('mailbox.search.placeholder', { scope: searchScopeLabel().toLowerCase() });
  box.querySelector('.search-scope span').textContent = searchScopeLabel();
  if (document.activeElement !== input && input.value !== S.query) input.value = S.query;
  box.classList.toggle('has-text', Boolean(S.query));
}

function focusSearch() {
  const input = $('#search');
  if (!input) return;
  input.focus();
  input.select();
}

function clearSearch() {
  S.query = '';
  const input = $('#search');
  if (input) input.value = '';
  $('.titlebar-search')?.classList.remove('has-text');
  refresh();
}

// ---------- sidebar ----------

// The sidebar's sync line, for the mail accounts in scope or, in the calendar, the calendar accounts.
function syncStatus(accounts = calendarMode() ? calendar.syncAccounts() : scopedAccounts()) {
  if (accounts.some((a) => a.syncing)) return { cls: 'busy', text: t('mailbox.sync.syncing'), title: '' };
  const failed = accounts.find((a) => a.error);
  if (failed) return { cls: 'error', text: t('mailbox.sync.failed'), title: `${failed.email}: ${failed.error}` };
  const times = accounts.map((a) => a.lastSync).filter(Boolean);
  if (!times.length) return { cls: '', text: t('mailbox.sync.never'), title: '' };
  const syncedAt = Math.min(...times);
  const minutes = Math.floor((Date.now() - syncedAt) / 60000);
  const today = new Date(syncedAt).toDateString() === new Date().toDateString();
  const text =
    minutes < 1 ? t('mailbox.sync.justNow') : minutes < 60 ? t('mailbox.sync.minutesAgo', { count: minutes }) : today ? t('mailbox.sync.time', { time: hhmm(syncedAt) }) : t('mailbox.sync.date', { date: numericDate(syncedAt) });
  return { cls: 'ok', text, title: t('mailbox.sync.tooltip', { date: numericDate(syncedAt), time: hhmm(syncedAt) }) };
}

// Keeps "5 min geleden" current without re-rendering the sidebar.
setInterval(() => {
  const el = $('.sync-status');
  if (!el || !S.data) return;
  const status = meetingMode() ? meeting.footStatus() : chatMode() ? chat.footStatus() : syncStatus();
  el.className = `sync-status ${status.cls}`;
  el.title = status.title;
  el.querySelector('.t').textContent = status.text;
}, 30000);

function accountAvatar(acc) {
  return `<span class="avatar acc" style="--acc:${esc(acc.color || '#6f9cf2')}" aria-hidden="true">${esc((acc.name || acc.email).trim()[0] || '?').toUpperCase()}</span>`;
}

// Mail, Calendar and Meetings as tabs in the title bar, beside the logo, and Chat while the server has team chat. The
// title bar spans the sidebar and the workspace, which a mode replaces together, and it has room for a label on every
// tab and for more of them. The tabs stay in place while the rest redraws, so their highlight can glide.
function renderModeSwitch() {
  const box = $('.titlebar-modes');
  if (!box || !S.data) return;
  const shown = shownModes();
  // One mode left: no tabs, since there is nothing to switch to.
  if (shown.length < 2) {
    if (box.childElementCount) box.innerHTML = '';
    box.style.minWidth = '';
    return;
  }
  const options = [
    { value: 'mail', label: t('calendar.mode.mail'), title: t('calendar.mode.mailShortcut'), icon: 'unread' },
    { value: 'calendar', label: t('calendar.mode.calendar'), title: t('calendar.mode.calendarShortcut'), icon: 'calendar' },
    { value: 'meeting', label: t('meeting.mode.label'), title: t('meeting.mode.shortcut'), icon: 'mic' },
    { value: 'chat', label: t('chat.mode.label'), title: t('chat.mode.shortcut'), icon: 'chat' }
  ].filter((o) => shown.includes(o.value));
  const withChat = shown.includes('chat');
  // The tabs' name lists what they choose between: the usual ones while none is turned off, else the tab names.
  const all = BASE_MODES.every((m) => shown.includes(m));
  const name = all ? t(withChat ? 'chat.mode.switchLabel' : 'calendar.mode.label') : new Intl.ListFormat(getLocale(), { type: 'disjunction' }).format(options.map((o) => o.label));
  const shape = `${S.data.settings.language}|${shown.join(',')}`;
  let el = box.querySelector('.mode-tabs');
  const kept = Boolean(el) && el.dataset.shape === shape;
  if (kept) {
    for (const b of el.querySelectorAll('[role="tab"]')) b.setAttribute('aria-selected', String(b.dataset.mode === prefs.mode));
  } else {
    box.innerHTML = `<div class="mode-tabs" role="tablist" aria-label="${esc(name)}">
      <span class="mode-thumb" aria-hidden="true"></span>${options
        .map(
          (o) =>
            `<button role="tab" aria-selected="${o.value === prefs.mode}" data-mode="${esc(o.value)}" title="${esc(o.title)}"><span class="mode-ic">${icons[o.icon]}</span><span class="mode-label">${esc(o.label)}</span></button>`
        )
        .join('')}</div>`;
    el = box.querySelector('.mode-tabs');
    el.dataset.shape = shape;
    watchModeTabs(el);
  }
  renderModeBadges(box);
  // The highlight glides when the same tabs get another choice; new tabs, and a badge that came or went, place it.
  placeModeThumb(kept && el.dataset.on !== prefs.mode);
  el.dataset.on = prefs.mode;
}

function renderModeBadges(box) {
  // Booking requests that wait for an answer: a count on the Calendar tab, also while the mailbox shows.
  const count = calendar.requestCount();
  tabBadge(box.querySelector('[data-mode="calendar"]'), count ? { text: count > 99 ? '99+' : String(count), label: t('calendar.mode.calendarRequests', { count }) } : null);
  // Team chat (contract 3.10): a count of what asks for you, else a dot for anything unread.
  const chatTab = box.querySelector('[data-mode="chat"]');
  if (chatTab) {
    const b = chat.modeBadge();
    tabBadge(chatTab, b && b.count ? { text: b.text, label: t('chat.mode.badgeCount', { count: b.count }), cls: 'is-mention' } : b && b.dot ? { dot: true, label: t('chat.mode.badgeUnread') } : null);
  }
}

// A tab's badge: { text, label, cls } for a count pill, { dot, label } for a dot, or null for none. label names the
// tab with its badge for screen readers.
function tabBadge(tab, badge) {
  if (!tab) return;
  let pill = tab.querySelector('.mode-badge');
  let dot = tab.querySelector('.mode-dot');
  if (!badge) {
    pill?.remove();
    dot?.remove();
    tab.removeAttribute('aria-label');
    return;
  }
  if (badge.dot) {
    pill?.remove();
    if (!dot) {
      dot = document.createElement('span');
      dot.className = 'mode-dot';
      dot.setAttribute('aria-hidden', 'true');
      tab.appendChild(dot);
    }
  } else {
    dot?.remove();
    if (!pill) {
      pill = document.createElement('span');
      pill.setAttribute('aria-hidden', 'true');
      tab.appendChild(pill);
    }
    pill.className = `mode-badge ${badge.cls || ''}`.trim();
    pill.textContent = badge.text;
  }
  tab.setAttribute('aria-label', badge.label);
}

// The fill behind the chosen tab: --x and --w on the tabs. The chosen tab opens its icon and the one before folds its
// own, so the tabs change width while the fill moves. The fill goes straight to where the chosen tab settles,
// measured on a copy of the tabs that has no transition running. glide: slide there, for another choice among the same
// tabs; without it the fill is put there, as when a count, the language or the window's width changed a tab's size. A
// measurement that changes nothing leaves a glide under way alone.
// The same copy, with every count at its widest, gives the room the tabs keep, so a count that comes or goes doesn't
// move the search beside them.
function placeModeThumb(glide = false) {
  const tabs = $('.titlebar-modes .mode-tabs');
  // Hidden behind a page such as Settings, the tabs have no size: the next measurement places the fill.
  if (!tabs || !tabs.offsetWidth) return;
  const copy = tabs.cloneNode(true);
  copy.classList.add('is-measure');
  copy.removeAttribute('role');
  copy.setAttribute('aria-hidden', 'true');
  tabs.after(copy);
  const on = copy.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
  const left = copy.getBoundingClientRect().left;
  for (const tab of copy.querySelectorAll('[data-mode="calendar"], [data-mode="chat"]')) {
    tab.querySelector('.mode-dot')?.remove();
    const count = tab.querySelector('.mode-badge') || tab.appendChild(document.createElement('span'));
    count.className = 'mode-badge';
    count.textContent = '99+';
  }
  const widest = `${copy.getBoundingClientRect().width}px`;
  copy.remove();
  if (tabs.parentElement.style.minWidth !== widest) tabs.parentElement.style.minWidth = widest;
  if (!on || !on.width) return;
  const place = `${(on.left - left).toFixed(2)}|${on.width.toFixed(2)}`;
  if (tabs.dataset.place === place) return;
  tabs.dataset.place = place;
  tabs.classList.toggle('glides', glide);
  tabs.style.setProperty('--x', `${on.left - left}px`);
  tabs.style.setProperty('--w', `${on.width}px`);
}

// The tabs sit in the title bar, outside the shell, so they are bound once and outlive it.
let modeTabsBound = false;
function bindModeTabs() {
  if (modeTabsBound) return;
  modeTabsBound = true;
  const box = $('.titlebar-modes');
  box.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-mode]');
    if (tab) setMode(tab.dataset.mode);
  });
}

// Places the fill again when the tabs change size: a narrow window turns them into icons, a page such as Settings
// hides them. It watches the tabs themselves, since their box keeps its room whatever they measure.
let modeTabsResize = null;
function watchModeTabs(tabs) {
  modeTabsResize ||= new ResizeObserver(() => placeModeThumb());
  modeTabsResize.disconnect();
  modeTabsResize.observe(tabs);
}

// The tabs, the shortcuts and the ways in from other places. A mode that doesn't show (modeShown) can't be chosen.
function setMode(mode) {
  if (mode === prefs.mode || !modeShown(mode)) return;
  // Chat with a Rukoo account alone: the other modes need a mail account, which the setup page adds; Mail opens on it,
  // when it shows. The page also offers to turn Mail, Calendar and Meet off instead.
  if (chatOnly() && mode !== 'chat') {
    openSetup(ctx, { added: () => setMode(modeShown('mail') ? 'mail' : mode), offerChatOnly: true });
    return;
  }
  switchMode(mode);
}

function switchMode(mode) {
  const was = prefs.mode;
  prefs.mode = mode;
  savePrefs();
  closeMenu();
  renderShell();
  renderSidebar();
  if (was === 'calendar') calendar.hide();
  if (was === 'meeting') meeting.hide();
  if (was === 'chat') chat.hide();
  if (mode === 'calendar') calendar.show();
  else if (mode === 'meeting') meeting.show();
  else if (mode === 'chat') chat.show();
  else {
    renderList();
    $('.list-scroll')?.focus();
  }
  // The chat panel follows the meeting on screen in meeting mode, and the email everywhere else.
  agentViewChanged();
}

// The meeting view on one meeting: from the title bar's indicator, a calendar card or a new recording.
function openMeeting(id) {
  if (!id || !S.data || !S.data.accounts.length) return;
  if (!modeShown('meeting')) return modeOffNotice('meeting', { run: () => openMeeting(id) });
  setMode('meeting');
  meeting.open(id);
}

// A newer Rukoo on GitHub: a small button above the line over the sync status. Where this install updates itself
// (main's installer.js) it shows once the download is done and restarts into the new version; while it downloads
// there is no button. Elsewhere, and when the download failed, it opens the release page.
function updateButton() {
  const u = S.updates && S.updates.available;
  if (!u) return '';
  const install = S.updates.install && S.updates.install.version === u.version ? S.updates.install : null;
  if (install && install.status === 'ready') {
    return `<button class="update-btn" data-action="update-install" title="${esc(t('updates.button.restartTitle', { version: u.version }))}">${icons.sync}<span>${esc(t('updates.button.restart'))}</span></button>`;
  }
  if (S.updates.install && (!install || install.status !== 'failed') && u.feed) return '';
  return `<button class="update-btn" data-action="update" title="${esc(t('updates.button.title', { version: u.version }))}">${icons.download}<span>${esc(t('updates.button.label', { version: u.version }))}</span></button>`;
}

function sidebarFoot() {
  const status = meetingMode() ? meeting.footStatus() : chatMode() ? chat.footStatus() : syncStatus();
  return `${updateButton()}${sortStatusHtml()}<div class="sidebar-foot">
      <button class="sync-status ${status.cls}" data-action="sync" title="${esc(status.title)}"><span class="dot"></span><span class="t">${esc(status.text)}</span></button>
      <button class="icon-btn" data-action="settings" data-i18n-title="settings.title.short" title="${esc(t('settings.title.short'))}">${icons.settings}</button>
      <button class="icon-btn" data-action="collapse" title="${sidebarCollapsed() ? t('mailbox.sidebar.expand') : t('mailbox.sidebar.collapse')}">${icons.panelLeft}</button>
    </div>`;
}

// While an email is dragged, the sidebar isn't drawn again: that would take the folder row under the pointer off the
// page, and the drop with it. A redraw asked for meanwhile happens when the drag is over.
let mailDrag = false;
let sidebarStale = false;

function startMailDrag() {
  mailDrag = true;
  document.body.classList.add('dragging-mail');
  afterDrag(endMailDrag);
}

function endMailDrag() {
  if (!mailDrag) return;
  mailDrag = false;
  document.body.classList.remove('dragging-mail');
  $$('.nav-item.drop-target').forEach((x) => x.classList.remove('drop-target'));
  if (sidebarStale) renderSidebar();
}

function renderSidebar() {
  if (mailDrag) {
    sidebarStale = true;
    return;
  }
  sidebarStale = false;
  renderModeSwitch();
  if (calendarMode()) {
    $('.sidebar-main').innerHTML = calendar.sidebarHtml() + sidebarFoot();
    return;
  }
  if (meetingMode()) {
    $('.sidebar-main').innerHTML = meeting.sidebarHtml() + sidebarFoot();
    return;
  }
  if (chatMode()) {
    $('.sidebar-main').innerHTML = chat.sidebarHtml() + sidebarFoot();
    return;
  }
  const el = $('.sidebar-main');
  const counts = S.counts;
  const current = account(S.scope);
  const accounts = S.data.accounts;
  const hidden = new Set(S.data.settings.hiddenViews || []);
  const roles = new Set(scopedAccounts().flatMap((a) => a.folders.map((f) => f.role)));
  const fmt = (n) => (n > 999 ? '999+' : String(n));
  const countHtml = (v, n) => {
    if (!v.count || !n) return '';
    return `<span class="count ${v.count}" aria-label="${esc(t(v.id === 'drafts' ? 'mailbox.sidebar.draftCount' : 'mailbox.sidebar.unreadCount', { count: n }))}">${fmt(n)}</span>`;
  };

  const views = VIEWS.filter((v) => !hidden.has(v.id) && (!v.role || roles.has(v.id)));
  // Inbox categories sit under Inbox, each with its unread count while the inbox is open. A category Inbox doesn't
  // show gets a crossed-out eye.
  const subs = S.categories && S.categories.enabled ? S.categories.categories : [];
  const subRows = () =>
    subs
      .map((c) => {
        const on = S.view === 'inbox' && S.category === c.id;
        const n = S.view === 'inbox' ? S.list.filter((m) => m.unread && m.category === c.id).length : 0;
        const off = c.inbox === false;
        const mark = off ? `<span class="cat-off" role="img" aria-label="${esc(t('mailbox.categories.hidden'))}">${icons.eyeOff}</span>` : '';
        return `<button class="nav-item nav-sub ${on ? 'active' : ''}" data-view="inbox" data-category="${esc(c.id)}" style="--cat:${esc(c.color)}" title="${esc(off ? t('mailbox.categories.hiddenTitle', { name: c.name }) : c.name)}"><span class="ic"><span class="cdot"></span></span><span class="label">${esc(c.name)}</span>${mark}${n ? `<span class="count">${n}</span>` : ''}</button>`;
      })
      .join('');
  const viewRows = views
    .map((v) => {
      const active = S.view === v.id && !(v.id === 'inbox' && subs.length && S.category);
      return `<button class="nav-item ${active ? 'active' : ''}" data-view="${v.id}" ${v.drop ? `data-drop-role="${v.drop}"` : ''} title="${esc(v.label)}" ${
        active ? 'aria-current="page"' : ''
      }><span class="ic">${icons[v.icon]}</span><span class="label">${esc(v.label)}</span>${countHtml(v, counts.views[v.id] || 0)}</button>${v.id === 'inbox' ? subRows() : ''}`;
    })
    .join('');

  // Your own folders get a colour of their own, and a letter in the collapsed rail.
  let folderRows = '';
  if (current) {
    const user = current.folders.filter((f) => !f.role && !hidden.has(`folder:${f.path}`));
    folderRows =
      `<div class="nav-section"><span data-i18n="mailbox.layout.folders">${esc(t('mailbox.layout.folders'))}</span><button class="icon-btn xs" data-action="new-folder" data-i18n-title="mailbox.folders.new" title="${esc(t('mailbox.folders.new'))}">${icons.plus}</button></div>` +
      user
        .map((f) => {
          const active = S.view === 'folder' && S.folder === f.path;
          const n = counts.folders[f.path] || 0;
          return `<button class="nav-item ${active ? 'active' : ''}" data-folder="${esc(f.path)}" data-drop-path="${esc(f.path)}" title="${esc(f.name)}" ${
            active ? 'aria-current="page"' : ''
          }><span class="ic fdot" style="--h:${hue(f.name)}"><i></i><b>${esc(initials({ name: f.name }).slice(0, 1))}</b></span><span class="label">${esc(f.name)}</span>${
            n ? `<span class="count muted">${fmt(n)}</span>` : ''
          }</button>`;
        })
        .join('');
  }

  const who = current
    ? `${accountAvatar(current)}<span class="who"><span class="name">${esc(current.name || current.email.split('@')[0])}</span><span class="email">${esc(current.email)}</span></span>`
    : `<span class="avatar acc all" aria-hidden="true">${icons.inbox}</span><span class="who"><span class="name" data-i18n="mailbox.search.allAccounts">${esc(t('mailbox.search.allAccounts'))}</span><span class="email">${esc(t('mailbox.sidebar.accountCount', { count: accounts.length }))}</span></span>`;

  el.innerHTML = `
    <button class="account-switch" data-action="accounts" aria-haspopup="menu" title="${esc(current ? current.email : t('mailbox.search.allAccounts'))}">${who}<span class="chev">${icons.chevronUpDown}</span></button>
    <button class="btn compose-btn" data-action="compose" title="${esc(tip(t('composer.titles.new'), 'compose'))}">${icons.compose}<span data-i18n="composer.titles.new">${esc(t('composer.titles.new'))}</span></button>
    <nav class="nav" data-i18n-aria-label="mailbox.layout.folders" aria-label="${esc(t('mailbox.layout.folders'))}">${viewRows}${folderRows}</nav>
    ${sidebarFoot()}`;
}

function accountMenu(anchor) {
  const accounts = S.data.accounts;
  const counts = S.counts.accounts || {};
  // Each account by the display name set in Settings, with its address underneath; the address alone without a name.
  const items = accounts.map((a) => {
    const name = (a.name || '').trim();
    return {
      icon: accountAvatar(a),
      label: name || a.email,
      sub: name && name.toLowerCase() !== a.email.toLowerCase() ? a.email : '',
      hint: counts[a.id] ? String(counts[a.id]) : '',
      current: S.scope === a.id,
      action: () => switchScope(a.id)
    };
  });
  if (accounts.length > 1) {
    items.push({ icon: 'inbox', get label() { return t('mailbox.search.allAccounts'); }, hint: S.counts.all ? String(S.counts.all) : '', current: S.scope === 'all', action: () => switchScope('all') });
  }
  items.push({ separator: true });
  items.push({ icon: 'plus', get label() { return t('settings.accounts.add'); }, action: () => openSetup(ctx, { first: false }) });
  items.push({ icon: 'settings', get label() { return t('settings.accounts.overview'); }, action: () => openSettings(ctx) });
  showMenu(anchor, items, { align: 'left' });
}

function switchScope(scope) {
  S.scope = scope;
  if (S.view === 'folder') {
    S.view = 'inbox';
    S.folder = null;
  }
  changeView();
}

function bindSidebar() {
  const el = $('.sidebar');
  el.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (calendarMode() && calendar.sidebarClick(t)) return;
    if (meetingMode() && meeting.sidebarClick(t)) return;
    if (chatMode() && chat.sidebarClick(t, e)) return;
    switch (t.dataset.action) {
      case 'accounts':
        return accountMenu(t);
      case 'compose':
        return compose({ mode: 'new' });
      case 'settings':
        return openSettings(ctx);
      case 'sync':
        // In meeting mode the line says how Rukoo Voice is; Settings has the details.
        if (meetingMode()) return openSettings(ctx, { view: 'meetings' });
        // In Chat mode it syncs the workspace, or opens the Rukoo account while signed out.
        if (chatMode()) return chat.reconnect();
        return calendarMode() ? calendar.syncNow() : syncNow();
      case 'collapse':
        if (prefs.agentOpen) prefs.sidebarWithAgent = sidebarCollapsed();
        else prefs.sidebarCollapsed = !sidebarCollapsed();
        savePrefs();
        renderShell();
        return renderSidebar();
      case 'new-folder':
        return newFolder();
      case 'update':
        return api('updatesOpen');
      case 'update-install':
        return api('updatesInstall');
      case 'sort-activity':
        return toggleSortPanel(t);
    }
    if (t.dataset.view) {
      // Inbox shows all of it, apart from categories it doesn't show; a category under it shows that category.
      if (t.dataset.view === 'inbox') S.category = t.dataset.category || null;
      // A search shows no categories, so a category picked during one ends the search (changeView) first.
      if (t.dataset.category && S.view === 'inbox' && !S.query.trim()) {
        clearChecks();
        S.filter = 'all';
        renderSidebar();
        renderList();
        return reconcileReader();
      }
      S.view = t.dataset.view;
      S.folder = null;
      return changeView();
    }
    if (t.dataset.folder) {
      S.view = 'folder';
      S.folder = t.dataset.folder;
      changeView();
      api('openFolder', S.scope, S.folder).catch((err) => toast(err.message));
    }
  });

  // Messages dragged from the list can be dropped on folders. Taken on dragenter as well as dragover, as in the chat
  // panel (agent/panel.js): Chromium refuses a drop when the last update before it was a dragenter nobody took.
  const target = (e) => e.target.closest('[data-drop-role], [data-drop-path]');
  const accept = (e) => {
    const t = target(e);
    if (!t || !e.dataTransfer.types.includes('application/x-rukoo-ids')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    $$('.nav-item.drop-target').forEach((x) => x !== t && x.classList.remove('drop-target'));
    t.classList.add('drop-target');
  };
  el.addEventListener('dragenter', accept);
  el.addEventListener('dragover', accept);
  el.addEventListener('dragleave', (e) => {
    const t = target(e);
    if (t && !t.contains(e.relatedTarget)) t.classList.remove('drop-target');
  });
  el.addEventListener('drop', (e) => {
    const t = target(e);
    $$('.nav-item.drop-target').forEach((x) => x.classList.remove('drop-target'));
    if (!t) return;
    e.preventDefault();
    let ids = [];
    try {
      ids = JSON.parse(e.dataTransfer.getData('application/x-rukoo-ids'));
    } catch (_) {
      return;
    }
    const list = ids.map(byId).filter(Boolean);
    const label = t.querySelector('.label')?.textContent || '';
    if (t.dataset.dropRole === 'trash') return removeMessages(list);
    if (t.dataset.dropRole) return moveMessages(list, { role: t.dataset.dropRole }, label);
    moveMessages(list, { path: t.dataset.dropPath, accountId: S.scope }, label);
  });
}

function changeView() {
  S.query = '';
  S.filter = 'all';
  S.keptId = null;
  S.checked.clear();
  S.picking = false;
  newRows.clear();
  S.autoOpen = true;
  // A message from the previous folder would look like it belongs to this one, and so would the email the empty
  // reading pane names; the newest email opens instead (autoOpen).
  if (S.selectedId || S.dropped) closeReader();
  const input = $('#search');
  if (input) input.value = '';
  $('.list-scroll')?.scrollTo(0, 0);
  refresh();
}

async function newFolder() {
  const name = await promptDialog(t('mailbox.folders.new'), '', { placeholder: t('mailbox.folders.name') });
  if (!name || !name.trim()) return;
  try {
    const path = await api('createFolder', S.scope, name);
    toast(t('mailbox.folders.created', { name: name.trim() }));
    S.view = 'folder';
    S.folder = path;
    changeView();
  } catch (err) {
    toast(err.message, 5000);
  }
}

// ---------- list ----------

function senderLine(m) {
  if (m.role === 'sent' || m.role === 'drafts') {
    const names = (m.to || []).map(person).filter(Boolean);
    return names.length ? t('mailbox.list.sentTo', { recipients: names.join(', ') }) : t('mailbox.message.noRecipient');
  }
  return person(m.from) || t('mailbox.message.unknownSender');
}

// A search that found nothing in the cache while the server is still searched: the list waits for the server's answer.
function waitingForServer() {
  return Boolean(S.query.trim() && S.server && S.server.state === 'searching' && !rows().length);
}

function listTitle() {
  if (S.query.trim()) {
    const query = S.query.trim();
    const scope = S.searchScope === 'view' ? viewLabel() : searchScopeLabel().toLowerCase();
    // Without a count until the server answers, which would otherwise say 0 above "Searching older mail".
    const sub = waitingForServer() ? t('mailbox.search.summaryWaiting', { query, scope }) : t('mailbox.search.summary', { count: rows().length, query, scope });
    return { title: t('mailbox.search.results'), sub };
  }
  const acc = account(S.scope);
  const unread = S.view === 'inbox' || S.view === 'folder' || S.view === 'vip' || S.view === 'junk' || S.view === 'archive' ? categoryRows().filter((m) => m.unread).length : 0;
  const where = acc ? acc.email : t('mailbox.search.allAccounts');
  // A category under Inbox: its name, with the inbox it belongs to.
  const cat = categoriesOn() && categoryOf(S.category);
  if (cat) {
    const n = categoryRows().filter((m) => m.unread).length;
    return { title: cat.name, sub: n ? t('mailbox.list.unreadSummary', { count: n, scope: where }) : where, color: cat.color };
  }
  // The inbox count in the sidebar adds the unread mail older than the messages the list holds; name it apart here,
  // where the list's own unread mail is counted.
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

// The HTML each toolbar was last drawn with. A redraw with nothing new, such as the second one after a language change
// or a sync that found no mail, keeps the buttons: the focused one stays focused, and Escape in an open menu can go
// back to the button that opened it.
const drawn = new WeakMap();
function drawHtml(el, html) {
  if (drawn.get(el) === html) return;
  el.innerHTML = html;
  drawn.set(el, html);
}

function renderListHead() {
  const head = $('.list-head');
  const { title, sub, hint, color } = listTitle();
  // A category's tab wears its color, so it can't be taken for Inbox itself.
  head.classList.toggle('cat-head', Boolean(color));
  if (color) head.style.setProperty('--cat', color);
  else head.style.removeProperty('--cat');
  drawHtml(head, `<div class="list-title"><h1>${esc(title)}</h1><div class="sub"${hint ? ` title="${esc(hint)}"` : ''}>${esc(sub)}</div></div>
    ${S.query.trim() ? `<button class="tbtn" data-action="search-clear" data-i18n-title="mailbox.search.clearShortcut" title="${esc(t('mailbox.search.clearShortcut'))}">${icons.close}<span data-i18n="common.actions.clear">${esc(t('common.actions.clear'))}</span></button>` : ''}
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
      <span class="sel-count">${esc(t('mailbox.selection.count', { count: n }))}</span>
      <span class="spacer"></span>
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
  const list = categoryRows();
  const n = (id) => {
    if (id === 'unread') return list.filter((m) => m.unread).length;
    if (id === 'starred') return list.filter((m) => m.starred).length;
    if (id === 'attachments') return list.filter((m) => m.hasAttachments).length;
    return 0;
  };
  drawHtml(tools, `<div class="filters" role="tablist" data-i18n-aria-label="mailbox.filters.label" aria-label="${esc(t('mailbox.filters.label'))}">${FILTERS.map((f) => {
    const c = n(f.id);
    return `<button class="filter ${S.filter === f.id ? 'active' : ''}" role="tab" aria-selected="${S.filter === f.id}" data-filter="${f.id}">${esc(f.label)}${c ? `<span class="n">${c}</span>` : ''}</button>`;
  }).join('')}</div>`);
}

// Rows folding out of the list (see letGo). Each renders the list once it is gone. leavingSince: when the newest of
// them started; past LEAVE_STUCK_MS the list stops waiting for them, so a timer that never ran can't hold it.
const leaving = new Set();
const LEAVE_MS = 320;
const LEAVE_STUCK_MS = 3 * LEAVE_MS;
let leavingSince = 0;

function renderList() {
  // Re-rendering mid-drag would detach the row being swiped; render once the gesture ends, or once it is clear that
  // its end isn't coming (swipeHeld).
  if (swipeHeld()) {
    holdRender();
    return;
  }
  // Likewise for a row that is folding away.
  if (leaving.size) {
    if (Date.now() - leavingSince < LEAVE_STUCK_MS) return;
    leaving.clear();
  }
  renderShell();
  renderListHead();
  // A selection only holds emails the tab shows; one moved to another category leaves it.
  let pruned = false;
  if (categoriesOn() && S.checked.size) {
    const shown = new Set(categoryRows().map((m) => m.id));
    for (const id of S.checked) if (!shown.has(id)) pruned = S.checked.delete(id) || pruned;
  }
  renderListTools();
  const scroll = $('.list-scroll');
  scroll.innerHTML = listHtml();
  syncActiveRow(scroll);
  renderShell();
  updateNewPill();
  // The reader showed the selection; it follows what is left of it, as after a move or delete.
  if (pruned) {
    if (S.checked.size > 1 || $('.reader .multi')) renderReader();
    agentViewChanged();
  }
}

// With stacks on in Settings, three or more read messages in a row from one sender in one account, on the same day,
// fold into one row. Unread mail keeps a row of its own, so a stack never hides new mail.
function stackKey(m) {
  if (m.role === 'sent' || m.role === 'drafts' || m.unread) return null;
  const address = ((m.from && m.from.address) || '').toLowerCase();
  return address ? `${m.accountId}|${address}` : null;
}

function stackLayout() {
  const list = rows();
  // heads: a stack's first row, by its id; headOf: the first row of the stack an email is folded into.
  const out = { heads: new Map(), hidden: new Set(), members: new Set(), headOf: new Map() };
  const byDate = S.data.settings.sort === 'date-desc' || S.data.settings.sort === 'date-asc';
  if (!S.data.settings.stackSenders || !byDate || S.query.trim()) return out;
  for (let i = 0; i < list.length; ) {
    const key = stackKey(list[i]);
    const day = groupLabel(list[i].date);
    let j = i + 1;
    if (key) while (j < list.length && stackKey(list[j]) === key && groupLabel(list[j].date) === day) j++;
    const rest = list.slice(i + 1, j);
    if (key && rest.length >= 2) {
      const id = `${day}|${key}`;
      // A selected message inside a stack keeps it open, so the selection never hides.
      const forced = rest.some((m) => m.id === S.selectedId || S.checked.has(m.id));
      const open = forced || S.openStacks.has(id);
      out.heads.set(list[i].id, { id, count: rest.length + 1, open, forced, ids: rest.map((m) => m.id) });
      for (const m of rest) {
        (open ? out.members : out.hidden).add(m.id);
        out.headOf.set(m.id, list[i].id);
      }
    }
    i = j;
  }
  return out;
}

// → opens the stack at the cursor and ← closes it, from its first row or from an email inside it, which then hands
// the cursor to the first row. A row outside a stack leaves the arrows alone. They act in the list, or with nothing
// focused, so they still scroll the open email and resize the dividers. A stack with checked emails inside stays open,
// as it does on screen.
function stackArrow(e) {
  if (e.target !== document.body && !e.target.closest?.('.list-scroll')) return false;
  const at = cursor();
  const layout = stackLayout();
  const headId = layout.heads.has(at) ? at : layout.headOf.get(at);
  const stack = headId && layout.heads.get(headId);
  if (!stack) return false;
  if (e.key === 'ArrowRight') {
    if (stack.open) return false;
    S.openStacks.add(stack.id);
    renderList();
    return true;
  }
  if (!stack.open || stack.ids.some((id) => S.checked.has(id))) return false;
  const fold = () => {
    S.openStacks.delete(stack.id);
    S.cursorId = headId;
    renderList();
    revealRow(headId);
  };
  // The open email keeps its stack open, so the first row opens in its place. With the editor in the reading pane
  // that waits until the editor has let go.
  if (stack.ids.includes(S.selectedId)) {
    const opening = openMessage(headId);
    if (S.selectedId !== headId) {
      opening.then(() => S.selectedId === headId && fold());
      return true;
    }
  }
  fold();
  return true;
}

// The rows on screen, in order: the list without the folded stack members.
function visibleRows() {
  const { hidden } = stackLayout();
  return rows().filter((m) => !hidden.has(m.id));
}

function listHtml() {
  const list = rows();
  if (!list.length) {
    const scoped = scopedAccounts();
    const syncing = scoped.some((a) => a.syncing);
    const failed = scoped.find((a) => a.error);
    // The title, a line under it and a way out, as text: each goes through esc() below.
    let icon = icons.mailOpen;
    let msg = t('mailbox.empty.folder');
    let hint = '';
    let action = '';
    // Nothing in the cache yet, while the server is searched: that answer is the one to wait for.
    if (waitingForServer()) {
      return `<div class="empty"><span class="spinner"></span><div class="h">${esc(t('mailbox.older.searching'))}</div></div>`;
    }
    const query = S.query.trim();
    // A search whose matches the quick filter hides all says so, with Show all, as without a search.
    if (query && (S.filter === 'all' || !categoryRows().length)) {
      // Where it searched and for what. A search of this folder can go on in all of them.
      icon = icons.search;
      if (S.searchScope === 'view') {
        msg = t('mailbox.empty.searchIn', { folder: viewLabel() });
        hint = t('mailbox.empty.searchQuery', { folder: viewLabel(), query });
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
      icon = icons.saved;
      msg = t('mailbox.empty.saved');
      hint = t('mailbox.empty.savedHint');
    } else if (syncing) msg = t('mailbox.empty.syncing');
    const error = failed && !syncing ? `<p class="error">${esc(failed.email)}: ${esc(failed.error)}</p>` : '';
    // A failed server search says so; a filter that finds nothing can still load older mail.
    const older = !query || (S.server && S.server.state === 'failed') ? olderHtml() : '';
    return `<div class="empty">${icon}<div class="t">${esc(msg)}</div>${hint ? `<div class="h">${esc(hint)}</div>` : ''}${action}${error}</div>${older}`;
  }
  const byDate = S.data.settings.sort === 'date-desc' || S.data.settings.sort === 'date-asc';
  const opts = {
    multi: S.data.accounts.length > 1 && (S.scope === 'all' || searchingAll()),
    showFolder: searchingAll() || S.view === 'starred'
  };
  const layout = stackLayout();
  let out = '';
  let label = null;
  for (const m of list) {
    if (layout.hidden.has(m.id)) continue;
    const l = byDate ? groupLabel(m.date) : null;
    if (l !== label) {
      label = l;
      if (l) out += `<div class="group-head" role="presentation">${esc(l)}</div>`;
    }
    out += itemHtml(m, { ...opts, stack: layout.heads.get(m.id), stacked: layout.members.has(m.id) });
  }
  wantLogos(list);
  return out + olderHtml();
}

function itemHtml(m, { multi, showFolder, stack, stacked }) {
  const acc = multi && account(m.accountId);
  const cat = rowCategory(m);
  const draft = m.role === 'drafts';
  const pills = [
    m.vip ? `<span class="pill vip" data-i18n="mailbox.message.vip">${esc(t('mailbox.message.vip'))}</span>` : '',
    showFolder ? `<span class="pill">${esc(folderName(m))}</span>` : '',
    cat ? `<span class="pill cat" style="--cat:${esc(cat.color)}" title="${esc(cat.name)}">${esc(cat.name)}</span>` : ''
  ].join('');
  // With several accounts in one list, the account is a dot in its color on the sender's picture, so it can't be
  // taken for a category's label.
  const accDot = acc
    ? `<span class="acc-dot" style="--acc:${esc(acc.color)}" role="img" title="${esc(acc.email)}" aria-label="${esc(t('mailbox.message.account', { account: accountLabel(acc) }))}"></span>`
    : '';
  const swipe = swipeHtml(m);
  const quickStar = (S.data.settings.quickActions || []).includes('star');
  const selected = S.selectedId === m.id;
  const checked = S.checked.has(m.id);
  const atCursor = (S.cursorId || S.selectedId) === m.id;
  const who = m.role === 'sent' || draft ? (m.to || [])[0] : m.from;
  const preview = cleanPreview(m.preview);
  // A folded stack shows a pile and the count of the emails under it; the arrow keys open and close it (stackArrow).
  const stackLabel = stack && (stack.open ? t('mailbox.message.collapse') : t('mailbox.message.stack', { count: stack.count - 1, sender: person(m.from) }));
  const stackBtn = stack
    ? stack.open
      ? stack.forced
        ? ''
        : `<button class="stack-btn open" data-stack="${esc(stack.id)}" tabindex="-1" title="${esc(`${stackLabel} (←)`)}" aria-label="${esc(stackLabel)}" aria-expanded="true">${icons.up}</button>`
      : `<button class="stack-btn" data-stack="${esc(stack.id)}" tabindex="-1" title="${esc(`${stackLabel} (→)`)}" aria-label="${esc(stackLabel)}" aria-expanded="false">${icons.stack}<span>+${stack.count - 1}</span></button>`
    : '';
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
          <span class="flags">${pills}${
            m.role === 'saved' || (quickStar && !m.starred)
              ? ''
              : `<button class="star-btn ${m.starred ? 'on' : ''}" data-star tabindex="-1" title="${m.starred ? t('mailbox.actions.unstar') : t('mailbox.actions.addStar')}">${m.starred ? icons.starFilled : icons.star}</button>`
          }</span>
        </div>
        <div class="preview">${esc(preview)}</div>
      </div>
    </div>
  </div>`;
}

// ---------- sender logos ----------

// address -> data url, or null when there is none (people, or nothing found).
const logos = new Map();
const logoQueue = new Set();
let logoTimer = null;

function senderAvatar(who, cls = '') {
  const address = ((who && who.address) || '').toLowerCase();
  const logo = address && logos.get(address);
  if (logo) return `<span class="avatar logo ${cls}" data-addr="${esc(address)}" aria-hidden="true"><img src="${logo}" alt=""></span>`;
  return avatar(who || { name: '?' }, cls).replace('<span class="avatar', `<span data-addr="${esc(address)}" class="avatar`);
}

function wantLogos(list) {
  if (S.data.settings.senderLogos === false) return;
  for (const m of list) {
    const who = m.role === 'sent' || m.role === 'drafts' ? (m.to || [])[0] : m.from;
    const address = ((who && who.address) || '').toLowerCase();
    if (address && !logos.has(address)) logoQueue.add(address);
  }
  if (logoQueue.size && !logoTimer) logoTimer = setTimeout(fetchLogos, 30);
}

// One request per sender, so a slow site does not hold up the others; each logo appears when it arrives.
function fetchLogos() {
  logoTimer = null;
  for (const address of logoQueue) {
    logoQueue.delete(address);
    logos.set(address, null);
    api('senderLogos', [address])
      .then((found) => {
        const url = found && found[address];
        if (!url) return;
        logos.set(address, url);
        for (const el of $$(`.avatar[data-addr="${CSS.escape(address)}"]:not(.logo)`)) {
          el.classList.add('logo');
          el.innerHTML = `<img src="${url}" alt="">`;
        }
      })
      .catch(() => {});
  }
}

function syncActiveRow(scroll) {
  if (!scroll) return;
  const active = scroll.querySelector('.item.cursor');
  if (active) scroll.setAttribute('aria-activedescendant', active.id);
  else scroll.removeAttribute('aria-activedescendant');
}

function syncRowClasses() {
  const scroll = $('.list-scroll');
  // A selection inside a folded stack unfolds it.
  if (S.selectedId && !$(`.list-scroll .item[data-id="${CSS.escape(S.selectedId)}"]`) && rows().some((m) => m.id === S.selectedId)) {
    const top = scroll ? scroll.scrollTop : 0;
    scroll.innerHTML = listHtml();
    scroll.scrollTop = top;
  }
  const at = cursor();
  for (const el of $$('.list-scroll .item')) {
    const id = el.dataset.id;
    const selected = id === S.selectedId;
    const checked = S.checked.has(id);
    el.classList.toggle('selected', selected);
    el.classList.toggle('checked', checked);
    el.classList.toggle('cursor', id === at);
    el.setAttribute('aria-selected', String(S.checked.size ? checked : selected));
    const box = el.querySelector('.check');
    box?.classList.toggle('on', checked);
    box?.setAttribute('aria-checked', String(checked));
  }
  syncActiveRow(scroll);
}

function revealRow(id) {
  $(`.list-scroll .item[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
}

// The message a quick filter kept (keptId) leaves once another opens. Its row, and a day heading it leaves empty,
// fold away before the list redraws without them:
//     0ms  the row fades out where it is
//   110ms  its height closes and the rows below move up
//   320ms  the list redraws
function letGo(id) {
  const m = S.list.find((x) => x.id === id);
  if (!m || !keptOnly(m)) return;
  const wrap = $(`.list-scroll .item-wrap[data-id="${CSS.escape(id)}"]`);
  if (!wrap || matchMedia('(prefers-reduced-motion: reduce)').matches) return renderList();
  const els = [wrap];
  const head = wrap.previousElementSibling;
  const next = wrap.nextElementSibling;
  if (head?.classList.contains('group-head') && (!next || next.classList.contains('group-head'))) els.push(head);
  // From the newest row's start: rows opened one after another each get their whole fold.
  leavingSince = Date.now();
  leaving.add(id);
  for (const el of els) {
    const { paddingTop, paddingBottom } = getComputedStyle(el);
    const height = `${el.offsetHeight}px`;
    el.style.overflow = 'hidden';
    el.style.pointerEvents = 'none';
    el.animate(
      [
        { height, paddingTop, paddingBottom, opacity: 1, easing: 'cubic-bezier(0, 0, 0.2, 1)' },
        { height, paddingTop, paddingBottom, opacity: 0, offset: 110 / LEAVE_MS, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' },
        { height: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 }
      ],
      { duration: LEAVE_MS, fill: 'forwards' }
    );
  }
  // A timer, not the animation's promise: it also fires when a redraw took the row away mid-animation.
  setTimeout(() => {
    leaving.delete(id);
    renderList();
  }, LEAVE_MS);
}

function selectionChanged() {
  syncRowClasses();
  renderListTools();
  renderShell();
  // The reader shows the selection while it holds several messages, and the open message otherwise.
  if (S.checked.size > 1 || $('.reader .multi')) renderReader();
  agentViewChanged();
}

function toggleCheck(id) {
  // The first Ctrl+click keeps the open message in the selection, like Explorer and Outlook.
  if (!S.checked.size && S.selectedId && S.selectedId !== id && rows().some((m) => m.id === S.selectedId)) S.checked.add(S.selectedId);
  if (S.checked.has(id)) S.checked.delete(id);
  else S.checked.add(id);
  S.anchorId = id;
  S.cursorId = id;
  selectionChanged();
}

function checkRange(toId) {
  const list = visibleRows();
  const from = list.findIndex((m) => m.id === (S.anchorId || S.selectedId));
  const to = list.findIndex((m) => m.id === toId);
  if (to < 0) return;
  const [a, b] = from < 0 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
  S.checked = new Set(list.slice(a, b + 1).map((m) => m.id));
  S.cursorId = toId;
  selectionChanged();
}

// The select key: adds or removes the email at the focus ring, and only that one, also when another email is open.
// An email in a group keeps the group open, also once it leaves the selection, so the ring doesn't fold away with it.
function toggleAtCursor() {
  const visible = visibleRows();
  const at = cursor() || visible[0]?.id;
  if (!at || !visible.some((m) => m.id === at)) return false;
  const layout = stackLayout();
  const head = layout.headOf.get(at);
  if (head) S.openStacks.add(layout.heads.get(head).id);
  if (S.checked.has(at)) S.checked.delete(at);
  else S.checked.add(at);
  S.anchorId = at;
  S.cursorId = at;
  S.picking = true;
  selectionChanged();
  revealRow(at);
  return true;
}

// The focus ring shows while the keyboard works the list, until the pointer comes back. take: the list takes the
// focus from wherever it is, so the ring can show.
function keyboardInList(take = false) {
  const list = $('.list-scroll');
  if (!list) return false;
  if (take && !list.getClientRects().length) {
    if (S.composer) return false;
    if (S.expanded) {
      S.expanded = false;
      renderShell();
      renderReader();
    }
    // A narrow window shows one pane at a time. Return to the list at the same message.
    if (!list.getClientRects().length) {
      S.cursorId = cursor();
      S.picking = true;
      closeReader();
    }
    if (!list.getClientRects().length) return false;
  }
  list.classList.add('kbd');
  if (document.activeElement === document.body || (take && !list.contains(document.activeElement))) list.focus({ preventScroll: true });
  return true;
}

function clearChecks() {
  S.picking = false;
  if (!S.checked.size) return false;
  S.checked.clear();
  S.cursorId = S.selectedId;
  selectionChanged();
  return true;
}

function bindList() {
  const pane = $('.listpane');
  const scroll = $('.list-scroll');
  pane.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn && btn.dataset.action) return listAction(btn.dataset.action, btn);
    if (btn && btn.dataset.filter) {
      S.filter = btn.dataset.filter;
      // Checked emails the filter hides leave the selection, so Delete and the rest act only on rows on screen.
      const shown = new Set(rows().map((m) => m.id));
      const hidden = [...S.checked].filter((id) => !shown.has(id));
      for (const id of hidden) S.checked.delete(id);
      if (hidden.length && !S.checked.size) {
        S.picking = false;
        S.cursorId = S.selectedId;
      }
      renderList();
      // The open email follows the filter: it leaves the reading pane when the filter leaves it out, and comes back.
      reconcileReader();
      if (hidden.length) selectionChanged();
      return renderReaderNav();
    }
    if (btn && btn.dataset.quick) {
      const m = byId(btn.closest('.item-wrap')?.dataset.id);
      if (m) rowAction(btn.dataset.quick, m);
      return;
    }
    if (btn && btn.dataset.bulk) return bulkAction(btn.dataset.bulk, btn);
    if (btn && btn.dataset.stack) {
      const id = btn.dataset.stack;
      if (S.openStacks.has(id)) S.openStacks.delete(id);
      else S.openStacks.add(id);
      return renderList();
    }
    const item = e.target.closest('.item');
    if (!item || swipeState.moved) return;
    const id = item.dataset.id;
    if (btn && btn.hasAttribute('data-star')) {
      const m = byId(id);
      if (m) setStarred([m], !m.starred);
      return;
    }
    if (btn && btn.hasAttribute('data-check')) return toggleCheck(id);
    if (e.ctrlKey || e.metaKey) return toggleCheck(id);
    if (e.shiftKey) return checkRange(id);
    clearChecks();
    S.anchorId = id;
    openMessage(id);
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
    if (S.checked.size > 1 && S.checked.has(id)) return showMenu(null, bulkMenu(checkedMessages()), { at: { x: e.clientX, y: e.clientY } });
    const m = byId(id);
    if (m) showMenu(null, messageMenu(m), { at: { x: e.clientX, y: e.clientY } });
  });
  pane.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.item');
    if (!item) return;
    const id = item.dataset.id;
    const ids = S.checked.has(id) ? [...S.checked] : [id];
    e.dataTransfer.setData('application/x-rukoo-ids', JSON.stringify(ids));
    // Moved onto a folder, or added to a chat message in the panel.
    e.dataTransfer.effectAllowed = 'copyMove';
    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.textContent = ids.length === 1 ? (byId(id)?.subject || t('mailbox.drag.one')).slice(0, 60) : t('mailbox.drag.messages', { count: ids.length });
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, -12, -8);
    setTimeout(() => ghost.remove(), 0);
    startMailDrag();
  });
  scroll.addEventListener('pointerdown', () => scroll.classList.remove('kbd'));
  scroll.addEventListener('scroll', () => newRows.size && updateNewPill(), { passive: true });
  bindSwipe(pane);
}

function listAction(action, btn) {
  switch (action) {
    case 'new-mail':
      return showNewRows();
    case 'sync':
      return syncNow();
    case 'search-clear':
      return clearSearch();
    case 'search-everywhere':
      S.searchScope = S.data.accounts.length > 1 && S.scope !== 'all' ? 'account' : 'all';
      return refresh();
    case 'older-load':
      return loadOlder();
    case 'older-retry':
      return retryServerSearch();
    case 'check-all': {
      const list = rows();
      const all = list.every((m) => S.checked.has(m.id));
      S.checked = all ? new Set() : new Set(list.map((m) => m.id));
      return selectionChanged();
    }
    case 'list-more': {
      const compact = S.data.settings.density === 'compact';
      return showMenu(btn, [
        { icon: 'mailOpen', get label() { return t('mailbox.actions.readAll'); }, shortcut: keyLabel('readAll'), action: markAllRead },
        { icon: 'sync', get label() { return t('mailbox.actions.sync'); }, shortcut: keyLabel('sync'), action: syncNow },
        { separator: true },
        { get label() { return t('mailbox.actions.compact'); }, checked: compact, action: () => setDensity(compact ? 'standard' : 'compact') },
        { icon: 'chevronUpDown', get label() { return t('mailbox.sort.menu'); }, action: chooseSort },
        S.view === 'trash' || S.view === 'junk' ? { separator: true } : null,
        S.view === 'trash' || S.view === 'junk' ? { icon: 'trash', label: t('mailbox.emptyFolder.action', { folder: viewLabel() }), action: emptyCurrent, danger: true } : null,
        { separator: true },
        { icon: 'settings', get label() { return t('settings.title.short'); }, action: () => openSettings(ctx) }
      ]);
    }
  }
}

async function setDensity(density) {
  await api('updateSettings', { density });
  refresh();
}

// Marks what the list shows read: the folder, account or category tab, narrowed by a quick filter or a search, with
// the emails folded into stacks. Undo, in the notice or with Ctrl+Z, marks the same emails unread again. When the
// server refuses some, the notice that says so keeps an Undo for the ones it did mark.
async function markAllRead() {
  const list = rows().filter((m) => m.unread && m.role !== 'saved');
  if (!list.length) return toast(t('mailbox.actions.alreadyRead'));
  let undone = false;
  const offerUndo = (message, ids) => {
    const run = () => {
      undone = true;
      setUnread(ids.map((id) => byId(id) || list.find((m) => m.id === id)), true);
    };
    toast(message, { action: { get label() { return t('common.actions.undo'); }, run } });
  };
  offerUndo(t('mailbox.actions.readCount', { count: list.length }), list.map((m) => m.id));
  const { done, error } = await setUnread(list, false, { quiet: true });
  if (!error) return;
  if (!done.length || undone) return toast(error);
  offerUndo(t('mailbox.actions.readSome', { count: done.length, total: list.length, error }), done);
}

export async function syncNow() {
  toast(t('mailbox.sync.syncing'));
  try {
    await api('sync', S.scope === 'all' ? null : S.scope);
    toast(t('mailbox.sync.done'));
  } catch (err) {
    toast(err.message, 5000);
  }
}

async function chooseSort() {
  const v = await choiceDialog(
    t('mailbox.sort.title'),
    [
      { get label() { return t('mailbox.sort.newest'); }, value: 'date-desc' },
      { get label() { return t('mailbox.sort.oldest'); }, value: 'date-asc' },
      { get label() { return t('mailbox.sort.unread'); }, value: 'unread' },
      { get label() { return t('mailbox.sort.sender'); }, value: 'sender' }
    ],
    S.data.settings.sort
  );
  if (v) {
    await api('updateSettings', { sort: v });
    refresh();
  }
}

async function emptyCurrent() {
  const accounts = scopedAccounts();
  const role = S.view;
  const what =
    role === 'trash'
      ? t('mailbox.emptyFolder.permanent')
      : t('mailbox.emptyFolder.trash');
  const ok = await confirmDialog(t('mailbox.emptyFolder.title', { folder: viewLabel() }), what, t('mailbox.emptyFolder.confirm'), true);
  if (!ok) return;
  const tally = outcomes();
  let total = 0;
  let trashed = 0;
  let deleted = 0;
  for (const a of accounts) {
    const f = a.folders.find((x) => x.role === role);
    if (!f) continue;
    const result = await api('emptyFolder', a.id, f.path);
    total += result.total;
    trashed += result.trashed;
    deleted += result.deleted;
    tally.add(result);
  }
  if (!tally.failed && !(trashed && deleted)) {
    return toast(trashed ? t('mailbox.delete.movedCount', { count: trashed }) : t('mailbox.delete.deletedCount', { count: deleted }));
  }
  toast(tally.notice(gone(trashed, deleted), total), tally.failed ? 5000 : undefined);
}

// What happened to the emails of one action, for its notice. fail(r) counts an email that didn't go, from a batch's
// answer for it ({ error, code }) or a thrown error: one that stayed, as the server turned it down, or one nobody can
// place until its folders have synced (code 'uncertain', engine.js notMoved), with the first reason for each. An Undo
// whose folder was rebuilt (code 'rebuilt', engine.js undoAll) counts as one nobody can place, and its reason is
// given. add() takes those counts from emptyFolder.
function outcomes() {
  const n = { stayed: 0, unsure: 0 };
  const reasons = { stayed: null, unsure: null, rebuilt: null };
  return {
    fail(r) {
      const code = r && r.code;
      const kind = code === 'uncertain' || code === 'rebuilt' ? 'unsure' : 'stayed';
      const text = (r && (r.error || r.message)) || null;
      n[kind]++;
      reasons[kind] ||= text;
      if (code === 'rebuilt') reasons.rebuilt ||= text;
    },
    add(result) {
      for (const kind of ['stayed', 'unsure']) {
        n[kind] += result[kind] || 0;
        reasons[kind] ||= (result.reasons && result.reasons[kind]) || null;
      }
    },
    get failed() {
      return n.stayed + n.unsure;
    },
    // done: a sentence for each way emails went (gone(), mailbox.outcome.*), then one for those that didn't, then the
    // server's reason for those that stayed and the reason a rebuilt folder gives. Each count is of one outcome only,
    // so the notice holds for any mix. One email: just its reason.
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

// The sentences for emails moved to Trash and deleted for good, for outcomes().notice().
function gone(trashed, deleted) {
  const out = [];
  if (trashed) out.push(t('mailbox.outcome.trashed', { count: trashed }));
  if (deleted) out.push(t('mailbox.outcome.deleted', { count: deleted }));
  return out;
}

// ---------- swipe (touch and pen only; a mouse drags messages to folders) ----------

// The touch or pen swipe on a row: the row, where it started, how far it went, and when its pointer last went down or
// moved (at). A list update waits for the swipe to end (renderPending, since heldSince), so the row under the finger
// stays where it is. The end doesn't always come: a pointerup the window never got, a row that left the page. So the
// swipe also lets go when another pointer goes down, the window loses focus, the row loses its pointer capture or
// leaves the page, when its pointer moves with no button down or did nothing for SWIPE_STALE_MS, and when a list update
// has waited SWIPE_HOLD_MAX_MS for it however much the pointer moves; the list then draws what it held back.
const swipeState = { el: null, startX: 0, startY: 0, dx: 0, moved: false, id: null, pointer: null, at: 0, renderPending: false, heldSince: 0, timer: null };
const SWIPE_TRIGGER = 110;
const SWIPE_STALE_MS = 3000;
const SWIPE_HOLD_MAX_MS = 10000;
// A list update held back this long goes in the log, with how the swipe ended (diag.js).
const SWIPE_LOG_MS = 3000;

// Whether a swipe holds the list now. One whose end isn't coming lets go here, and the caller draws.
function swipeHeld() {
  const st = swipeState;
  if (!st.el) return false;
  const now = Date.now();
  const how = !st.el.isConnected ? 'detached' : now - st.at >= SWIPE_STALE_MS ? 'stale' : st.renderPending && now - st.heldSince >= SWIPE_HOLD_MAX_MS ? 'held' : null;
  if (!how) return true;
  dropSwipe(how, false);
  return false;
}

// A list update waits for the swipe, and looks again when the swipe would go stale or the wait would be too long.
function holdRender() {
  const st = swipeState;
  if (!st.renderPending) {
    st.renderPending = true;
    st.heldSince = Date.now();
  }
  clearTimeout(st.timer);
  const due = Math.min(st.at + SWIPE_STALE_MS, st.heldSince + SWIPE_HOLD_MAX_MS);
  st.timer = setTimeout(() => st.renderPending && renderList(), Math.max(0, due - Date.now()) + 20);
}

// The swipe is over. What it held back draws now, unless the caller draws it. how: 'end' for its pointerup or
// pointercancel; anything else is a swipe that was let go (dropSwipe), which the log hears of.
function endSwipe(how, draw = true) {
  const st = swipeState;
  st.el = null;
  clearTimeout(st.timer);
  if (!st.renderPending) return;
  st.renderPending = false;
  const held = Date.now() - st.heldSince;
  if (how !== 'end' || held >= SWIPE_LOG_MS) report('list', { reason: `swipe-${how}`, ms: held });
  if (draw) renderList();
}

// Lets go of a swipe whose end didn't come: its row goes back in place.
function dropSwipe(how, draw = true) {
  const el = swipeState.el;
  if (!el) return;
  el.style.transition = '';
  el.style.transform = '';
  el.parentElement?.querySelectorAll('.swipe-bg').forEach((b) => (b.style.opacity = 0));
  swipeState.moved = false;
  endSwipe(how, draw);
}

function bindSwipe(pane) {
  // Before the row's own pointerdown below: a pointer going down means the last swipe's pointer isn't anymore.
  window.addEventListener('pointerdown', () => dropSwipe('pointer'), true);
  window.addEventListener('blur', () => dropSwipe('blur'));
  // Only the row's own capture, which it takes once the swipe moves: a touch starts with the capture on the element
  // under the finger (the sender, the subject), and moving it to the row fires lostpointercapture there.
  pane.addEventListener('lostpointercapture', (e) => {
    if (swipeState.el && e.pointerId === swipeState.pointer && e.target === swipeState.el) dropSwipe('capture');
  });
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
    // No button down: the pointer came up where the window didn't hear it, such as a pen that went back to hovering.
    if (e.buttons === 0) return dropSwipe('released');
    st.at = Date.now();
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    if (!st.moved) {
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      st.moved = true;
      try {
        st.el.setPointerCapture(e.pointerId);
      } catch (_) {
        // Pointer already released; the move still works without capture.
      }
      st.el.style.transition = 'none';
    }
    st.dx = dx;
    st.el.style.transform = `translateX(${dx}px)`;
    const wrap = st.el.parentElement;
    const strength = Math.min(1, Math.abs(dx) / SWIPE_TRIGGER);
    const right = wrap.querySelector('.swipe-bg.right');
    const left = wrap.querySelector('.swipe-bg.left');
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
    // The action behind the row on the side it went to, if it went far enough (Settings > Swipe and quick actions).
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
    // Swallow the click that follows a drag.
    setTimeout(() => (st.moved = false), 0);
  };
  // Listen on window: a drag released over the reader must still end the swipe.
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

// ---------- divider ----------

function bindDivider() {
  const div = $('.divider');
  const set = (w) => {
    prefs.listWidth = Math.round(w);
    root.style.setProperty('--list-w', `${listWidth()}px`);
  };
  div.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    div.setPointerCapture(e.pointerId);
    div.classList.add('dragging');
    const left = $('.listpane').getBoundingClientRect().left;
    const move = (ev) => set(ev.clientX - left);
    const up = () => {
      div.classList.remove('dragging');
      div.removeEventListener('pointermove', move);
      div.removeEventListener('pointerup', up);
      prefs.listWidth = listWidth();
      savePrefs();
    };
    div.addEventListener('pointermove', move);
    div.addEventListener('pointerup', up);
  });
  div.addEventListener('dblclick', () => {
    set(400);
    savePrefs();
  });
  div.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    set(listWidth() + (e.key === 'ArrowRight' ? 24 : -24));
    savePrefs();
  });
}

// ---------- actions ----------

// One call for all of them: main changes its cache at once, so a sync or redraw halfway can't show some as they were.
// Resolves with the ids the server took (done) and its first refusal (error), which shows in a notice unless the
// caller reports it itself (quiet).
async function flagMany(list, flags, quiet) {
  const res = await api('setFlagsMany', list.map((m) => m.id), flags).catch((err) => ({ done: [], error: err.message }));
  if (res.error && !quiet) toast(res.error);
  return res;
}

async function setUnread(list, unread, { quiet = false } = {}) {
  list = list.filter((m) => m.role !== 'saved');
  if (!list.length) return { done: [], error: null };
  for (const m of list) m.unread = unread;
  if (!unread && S.filter === 'unread') keepOpen(list, 'unread');
  else if (unread) letKept(list, 'unread');
  renderList();
  return flagMany(list, { unread }, quiet);
}

// A sender added to or taken off the VIPs (on): their emails' VIP mark follows at once, so the reader's badge and the
// menus offer the right action before the list comes again. Taken off, their emails leave the VIP view; the open one
// stays, under the banner that says it isn't in these results, as an email unstarred under Starred does. Added again,
// main lists it again and the banner goes (reconcileReader).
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
  for (const m of list) {
    m.starred = starred;
    if (S.message && S.message.id === m.id) S.message.starred = starred;
  }
  if (!starred && S.filter === 'starred') keepOpen(list, 'starred');
  else if (starred) letKept(list, 'starred');
  // Main lists the open email under the Starred view no more once it is unstarred, and its row leaves with the next
  // list. The email stays open under the banner that says it isn't in these results, so the toolbar acts on it
  // knowingly; starred again, main lists it again and the banner goes (reconcileReader).
  if (!starred && S.view === 'starred' && !searchingAll() && list.some((m) => m.id === S.selectedId)) S.outside = S.selectedId;
  renderList();
  if (S.message && list.some((m) => m.id === S.message.id)) renderReader();
  await flagMany(list, { starred });
}

// The shortcut that marks as read (or unread), or the scheme's toggle when it has one for both.
function readKey(read) {
  return keyLabel(read ? 'read' : 'unread') ? (read ? 'read' : 'unread') : 'toggleRead';
}

function canArchive(m) {
  const acc = account(m.accountId);
  return Boolean(acc && acc.archive && m.role !== 'archive' && m.role !== 'saved' && m.role !== 'drafts');
}

// ---------- row actions: swipes and the buttons on a row under the mouse (Settings > Swipe and quick actions) ----------

const ROW_COLORS = { read: '#2f6fe0', archive: '#1f9d5c', delete: '#d9474b', star: '#d99a00', move: '#7a5af5', category: '#0e9aa7' };

function rowActionAvailable(action, m) {
  if (m.role === 'saved') return action === 'delete';
  if (m.role === 'drafts') return action === 'delete' || action === 'star';
  if (action === 'archive') return canArchive(m);
  if (action === 'category') return Boolean(m.category) && categoriesOn();
  return true;
}

// How an action shows on a row: icon, a short label for a swipe, and a label with its shortcut for a tooltip.
function rowActionLook(action, m) {
  switch (action) {
    case 'read':
      return { icon: m.unread ? icons.mailOpen : icons.markUnread, short: m.unread ? t('mailbox.message.read') : t('mailbox.filters.unread'), title: m.unread ? tip(t('mailbox.actions.read'), readKey(true)) : tip(t('mailbox.actions.unread'), readKey(false)) };
    case 'archive':
      return { icon: icons.archive, short: t('common.actions.archive'), title: tip(t('common.actions.archive'), 'archive') };
    case 'delete':
      return { icon: icons.trash, short: t('common.actions.delete'), title: tip(t('common.actions.delete'), 'delete') };
    case 'star':
      return { icon: m.starred ? icons.starFilled : icons.star, short: m.starred ? t('mailbox.actions.unstar') : t('mailbox.actions.star'), title: tip(m.starred ? t('mailbox.actions.unstar') : t('mailbox.actions.addStar'), 'star') };
    case 'move':
      return { icon: icons.move, short: t('common.actions.move'), title: tip(t('common.actions.move'), 'move') };
    case 'category':
      return { icon: icons.tabs, short: t('mailbox.categories.move'), title: tip(t('mailbox.categories.move'), 'category') };
  }
  return null;
}

function rowAction(action, m) {
  switch (action) {
    case 'read':
      return setUnread([m], !m.unread);
    case 'archive':
      return archiveMessages([m]);
    case 'delete':
      return removeMessages([m]);
    case 'star':
      return setStarred([m], !m.starred);
    case 'move':
      return moveWithPicker([m]);
    case 'category':
      return moveToCategory([m]);
  }
}

// The buttons that cover the time on a row under the mouse.
function quickHtml(m) {
  const acts = (S.data.settings.quickActions || []).filter((a) => rowActionAvailable(a, m));
  if (!acts.length) return '';
  return `<span class="quick">${acts
    .map((a) => {
      const look = rowActionLook(a, m);
      return `<button class="quick-btn ${a === 'star' && m.starred ? 'on' : ''}" data-quick="${a}" tabindex="-1" title="${esc(look.title)}" aria-label="${esc(look.title)}">${look.icon}</button>`;
    })
    .join('')}</span>`;
}

// The color and label behind a row while it is swiped, for each direction that does something.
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

// Takes messages out of the list right away and opens the next one if the open message left.
function detach(list) {
  const ids = new Set(list.map((m) => m.id));
  const visible = visibleRows();
  let next = null;
  const wasOpen = ids.has(S.selectedId);
  if (wasOpen) {
    const i = visible.findIndex((x) => x.id === S.selectedId);
    next = visible.slice(i + 1).find((x) => !ids.has(x.id)) || visible.slice(0, Math.max(0, i)).reverse().find((x) => !ids.has(x.id)) || null;
  }
  S.list = S.list.filter((x) => !ids.has(x.id));
  for (const id of ids) S.checked.delete(id);
  if (wasOpen) {
    if (next) openMessage(next.id);
    else closeReader();
  }
  renderList();
  if (!wasOpen && S.checked.size < 2 && $('.reader .multi')) renderReader();
  return wasOpen;
}

// ms: how long the notice shows when none of ids can be undone.
async function offerUndo(ids, message, reopen, ms) {
  const can = await Promise.all(ids.map((id) => api('canUndo', id).catch(() => false)));
  const undoable = ids.filter((_, i) => can[i]);
  if (!undoable.length) return toast(message, ms);
  toast(message, { action: { get label() { return t('common.actions.undo'); }, run: () => undoMoves(undoable, reopen) } });
}

// When the server turns some of them down, the notice says why and offers Undo again for those: they stay where
// they were moved, and the engine keeps their Undo while its time lasts.
async function undoMoves(ids, reopen) {
  const restored = [];
  const failed = [];
  const tally = outcomes();
  // One batch per folder to the server (engine.js undoMany).
  for (const r of await batch('undoMany', ids)) {
    if (r.error) {
      failed.push(r.id);
      tally.fail(r);
    } else restored.push(r.restored);
  }
  await refresh();
  const back = restored.filter(Boolean);
  // auto: it comes back as it was, an email left unread included.
  if (reopen && back.length === 1) openMessage(back[0], { auto: true });
  if (failed.length) {
    const done = restored.length ? [t('mailbox.outcome.restored', { count: restored.length })] : [];
    return offerUndo(failed, tally.notice(done, ids.length), reopen, 5000);
  }
  if (back.length) toast(back.length === 1 ? t('mailbox.undo.restored') : t('mailbox.undo.restoredCount', { count: back.length }));
}

// A move, delete or Undo of many emails (moveMany, removeMany, undoMany in main.js): an answer per email, { id, ... }
// or { id, error, code }. A call that fails as a whole leaves each email's result unknown.
async function batch(method, ids, ...args) {
  try {
    return await api(method, ids, ...args);
  } catch (err) {
    return ids.map((id) => ({ id, error: err.message, code: err.code || 'uncertain' }));
  }
}

// Puts the list right after emails came back: refused by the server, or kept at the no-Trash question. The email that
// was open (open) opens again, unless another has been opened since detach() showed shown. It opens as automatically
// opened email does, so one the user left unread stays unread.
async function showBack(back, open, shown) {
  await refresh().catch(() => {});
  if (open && back.includes(open) && S.selectedId === shown && S.list.some((x) => x.id === open)) openMessage(open, { auto: true });
}

export async function removeMessages(list) {
  list = list.filter(Boolean);
  if (!list.length) return;
  const permanent = list.filter((m) => m.role === 'trash' || m.role === 'saved');
  if (permanent.length) {
    const ok = await confirmDialog(
      t('mailbox.delete.title'),
      permanent.length === 1 ? t('mailbox.delete.one') : t('mailbox.delete.permanentCount', { count: permanent.length }),
      t('common.actions.delete'),
      true
    );
    if (!ok) return renderList();
  }
  const open = S.selectedId;
  const reopen = detach(list);
  const shown = S.selectedId;
  const moved = [];
  const confirm = [];
  const back = [];
  let deleted = 0;
  let total = list.length;
  // The emails that didn't go are back in the engine's list, and the notice at the end says why. One batch per
  // folder to the server (engine.js removeMany); an answer per email.
  const tally = outcomes();
  const byId = new Map(list.map((m) => [m.id, m]));
  for (const r of await batch('removeMany', list.map((m) => m.id))) {
    if (r.error) {
      back.push(r.id);
      tally.fail(r);
    } else if (r.where === 'trash') moved.push(r.id);
    else if (r.where === 'confirm') confirm.push(byId.get(r.id));
    else deleted++;
  }
  if (confirm.length) {
    const ok = await confirmDialog(
      t('mailbox.delete.title'),
      confirm.length === 1
        ? t('mailbox.delete.noTrash')
        : t('mailbox.delete.noTrashCount', { count: confirm.length }),
      t('common.actions.delete'),
      true
    );
    if (ok) {
      for (const r of await batch('removeMany', confirm.map((m) => m.id), { force: true })) {
        if (r.error) {
          back.push(r.id);
          tally.fail(r);
        } else deleted++;
      }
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
  // Undo moves the emails that went to Trash back; the rest are back already, or gone for good.
  if (moved.length) offerUndo(moved, message, reopen, ms);
  else toast(message, ms);
}

function destination(m, target) {
  const acc = account(m.accountId);
  if (!acc) return null;
  if (target.path) return m.accountId === target.accountId ? target.path : null;
  if (target.role === 'archive') return acc.archive;
  return (acc.folders.find((f) => f.role === target.role) || {}).path || null;
}

async function moveMessages(list, target, label) {
  const plan = list
    .filter((m) => m && m.role !== 'saved')
    .map((m) => ({ m, path: destination(m, target) }))
    .filter((p) => p.path && p.path !== p.m.folder);
  if (!plan.length) return toast(target.role === 'archive' ? t('mailbox.move.noArchive') : t('mailbox.move.alreadyThere'));
  const open = S.selectedId;
  const reopen = detach(plan.map((p) => p.m));
  const shown = S.selectedId;
  const moved = [];
  const back = [];
  // As in removeMessages(): one batch per account and destination.
  const tally = outcomes();
  const batches = new Map();
  for (const { m, path } of plan) {
    const key = `${m.accountId}
${path}`;
    if (!batches.has(key)) batches.set(key, { path, ids: [] });
    batches.get(key).ids.push(m.id);
  }
  for (const { path, ids } of batches.values()) {
    for (const r of await batch('moveMany', ids, path)) {
      if (r.error) {
        back.push(r.id);
        tally.fail(r);
      } else moved.push(r.id);
    }
  }
  if (back.length) showBack(back, reopen && open, shown);
  if (tally.failed) {
    const done = moved.length ? [t('mailbox.outcome.moved', { count: moved.length, folder: label })] : [];
    return offerUndo(moved, tally.notice(done, plan.length), reopen, 5000);
  }
  offerUndo(moved, moved.length === 1 ? t('mailbox.move.one', { folder: label }) : t('mailbox.move.count', { count: moved.length, folder: label }), reopen);
}

function archiveMessages(list) {
  return moveMessages(list, { role: 'archive' }, t('mailbox.folders.archive'));
}

async function pickFolder(list) {
  const accountIds = [...new Set(list.map((m) => m.accountId))];
  const here = new Set(list.map((m) => m.folder));
  let options;
  if (accountIds.length === 1) {
    const acc = account(accountIds[0]);
    options = acc.folders
      .filter((f) => f.role !== 'drafts' && f.role !== 'sent' && !(here.size === 1 && here.has(f.path)))
      .map((f) => ({ label: f.name, value: f.role ? { role: f.role, label: f.name } : { path: f.path, accountId: acc.id, label: f.name } }));
  } else {
    options = ['inbox', 'archive', 'junk', 'trash'].map((role) => ({ label: LABELS[role](), value: { role, label: LABELS[role]() } }));
  }
  return choiceDialog(list.length === 1 ? t('mailbox.move.title') : t('mailbox.move.countTitle', { count: list.length }), options, null);
}

// Puts emails in another inbox category. Nothing changes on the mail server; the toast offers to do the same for
// their senders' later mail.
async function moveToCategory(list) {
  list = list.filter((m) => m && m.category);
  if (!list.length || !S.categories) return;
  const options = S.categories.categories.map((c) => ({ value: c.id, label: c.name }));
  const same = list.every((m) => m.category === list[0].category);
  const id = await choiceDialog(t('mailbox.categories.pick'), options, same ? list[0].category : null);
  if (!id) return;
  const ids = list.map((m) => m.id);
  try {
    await api('categoriesMove', ids, id, {});
  } catch (err) {
    return toast(err.message, 5000);
  }
  const name = (categoryOf(id) || {}).name || '';
  const senders = new Set(list.map((m) => String((m.from && m.from.address) || '').toLowerCase()).filter(Boolean));
  toast(t('mailbox.categories.moved', { name }), {
    action: {
      label: t('mailbox.categories.always'),
      // Ctrl+Z after a move means undo, which this isn't.
      shortcut: false,
      run: async () => {
        try {
          await api('categoriesMove', ids, id, { sender: true });
        } catch (err) {
          return toast(err.message, 5000);
        }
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
    case 'read':
      return setUnread(list, false);
    case 'unread':
      return setUnread(list, true);
    case 'star':
      return setStarred(list, !list.every((m) => m.starred));
    case 'move':
      return moveWithPicker(list);
    case 'archive':
      return archiveMessages(list);
    case 'delete':
      return removeMessages(list);
    case 'clear':
      return clearChecks();
    case 'more':
      return showMenu(btn, bulkMenu(list));
  }
}

function bulkMenu(list) {
  const anyUnread = list.some((m) => m.unread);
  const canArchive = list.some((m) => account(m.accountId)?.archive && m.role !== 'archive');
  return [
    { icon: anyUnread ? 'mailOpen' : 'markUnread', label: anyUnread ? t('mailbox.actions.read') : t('mailbox.actions.unread'), shortcut: keyLabel(readKey(anyUnread)), action: () => setUnread(list, !anyUnread) },
    { icon: 'star', label: list.every((m) => m.starred) ? t('mailbox.actions.unstar') : t('mailbox.actions.addStar'), shortcut: keyLabel('star'), action: () => setStarred(list, !list.every((m) => m.starred)) },
    addToChatItem(list),
    { separator: true },
    { icon: 'move', get label() { return t('mailbox.actions.moveMenu'); }, shortcut: keyLabel('move'), action: () => moveWithPicker(list) },
    list.some((m) => m.category) ? { icon: 'tabs', get label() { return t('mailbox.categories.move'); }, shortcut: keyLabel('category'), action: () => moveToCategory(list) } : null,
    canArchive ? { icon: 'archive', get label() { return t('common.actions.archive'); }, shortcut: keyLabel('archive'), action: () => archiveMessages(list) } : null,
    { separator: true },
    { icon: 'trash', label: t('mailbox.delete.countAction', { count: list.length }), shortcut: keyLabel('delete'), action: () => removeMessages(list), danger: true }
  ];
}

function messageMenu(m) {
  const saved = m.role === 'saved';
  const draft = m.role === 'drafts';
  const acc = account(m.accountId);
  const canArchive = Boolean(acc && acc.archive && m.role !== 'archive' && !saved && !draft);
  return [
    draft ? { icon: 'edit', get label() { return t('composer.actions.editDraft'); }, shortcut: 'Enter', action: () => compose({ mode: 'draft', id: m.id }) } : null,
    draft ? null : { icon: 'reply', get label() { return t('composer.titles.reply'); }, shortcut: keyLabel('reply'), action: () => compose({ mode: 'reply', id: m.id }) },
    draft ? null : { icon: 'replyAll', get label() { return t('composer.titles.replyAll'); }, shortcut: keyLabel('replyAll'), action: () => compose({ mode: 'replyAll', id: m.id }) },
    draft ? null : { icon: 'forward', get label() { return t('composer.titles.forward'); }, shortcut: keyLabel('forward'), action: () => compose({ mode: 'forward', id: m.id }) },
    addToChatItem([m]),
    { separator: true },
    saved ? null : { icon: m.unread ? 'mailOpen' : 'markUnread', label: m.unread ? t('mailbox.actions.read') : t('mailbox.actions.unread'), shortcut: keyLabel(readKey(m.unread)), action: () => setUnread([m], !m.unread) },
    saved ? null : { icon: 'star', label: m.starred ? t('mailbox.actions.unstar') : t('mailbox.actions.addStar'), shortcut: keyLabel('star'), action: () => setStarred([m], !m.starred) },
    saved ? null : { icon: 'move', get label() { return t('mailbox.actions.moveMenu'); }, shortcut: keyLabel('move'), action: () => moveWithPicker([m]) },
    m.category ? { icon: 'tabs', get label() { return t('mailbox.categories.move'); }, shortcut: keyLabel('category'), action: () => moveToCategory([m]) } : null,
    canArchive ? { icon: 'archive', get label() { return t('common.actions.archive'); }, shortcut: keyLabel('archive'), action: () => archiveMessages([m]) } : null,
    { separator: true },
    {
      icon: 'vip',
      label: m.vip ? t('mailbox.vip.remove') : t('mailbox.vip.add'),
      action: async () => {
        const on = await api('toggleVip', m.from.address);
        vipToggled(m.from.address, on);
        toast(on ? t('mailbox.vip.addedSender', { sender: person(m.from) }) : t('mailbox.vip.removedSender', { sender: person(m.from) }));
      }
    },
    saved || m.role === 'sent' || draft
      ? null
      : {
          icon: 'ban',
          get label() { return t('mailbox.spam.add'); },
          action: async () => {
            const ok = await confirmDialog(t('mailbox.spam.confirm'), t('mailbox.spam.confirmHelp', { address: m.from.address }), t('common.actions.add'));
            if (!ok) return;
            if (S.selectedId === m.id) closeReader();
            try {
              await api('markSpam', m.id);
              toast(t('mailbox.spam.added'));
            } catch (err) {
              toast(err.message, 5000);
            }
          }
        },
    saved
      ? null
      : {
          icon: 'saved',
          get label() { return t('mailbox.saved.save'); },
          action: async () => {
            await api('saveToDevice', m.id);
            toast(t('mailbox.saved.saved'));
          }
        },
    {
      icon: 'export',
      get label() { return t('mailbox.export.action'); },
      action: async () => {
        const p = await api('exportEml', m.id).catch((err) => toast(err.message));
        if (p) toast(t('mailbox.export.done'));
      }
    },
    { icon: 'print', get label() { return t('mailbox.actions.print'); }, shortcut: keyLabel('print'), action: () => printMessage(m.id) },
    { separator: true },
    { icon: 'trash', get label() { return t('common.actions.delete'); }, shortcut: keyLabel('delete'), action: () => removeMessages([m]), danger: true }
  ];
}

async function printMessage(id) {
  // The reader's copy, unless it is still waiting for its inline pictures.
  const full = S.message && S.message.id === id && S.message.html != null && !S.message.partial ? S.message : await api('get', id);
  const head = `<h2 style="font:600 20px Segoe UI,sans-serif;margin:0 0 8px">${esc(full.subject)}</h2>
    <div style="font:13px Segoe UI,sans-serif;color:#444;margin-bottom:16px">${esc(t('reader.headers.from'))}: ${esc(formatAddress(full.from))}<br>${esc(t('reader.headers.to'))}: ${esc(full.to.map(formatAddress).join(', '))}<br>${esc(t('reader.headers.date'))}: ${esc(longDate(full.date))}</div><hr>`;
  await api('print', `<!doctype html><meta charset="utf-8"><body style="margin:24px">${head}${full.html}</body>`);
}

// Writing happens in the reading pane; the pop-out button moves it to a window of its own.
// Each request to write (or to open a message) takes a number; a request that a newer one overtook
// while it waited stops, so a slow reply can never replace the message you started after it.
// still: the caller's check after each wait that its reason to write holds (the agent panel: whether its chat is
// still on screen); without it the request stops. claim: asked once the reading pane is free, right before the editor
// takes its place; false stops the request (a refused email that opened elsewhere meanwhile, reopenRefused).
let composeTurn = 0;

async function compose(opts) {
  if (!S.data || !S.data.accounts.length) return;
  const turn = ++composeTurn;
  if (opts.mode === 'draft' && S.composer && S.composer.draftId === opts.id) return S.composer.focus();
  // A draft that is open in a compose window stays there.
  if (opts.mode === 'draft' && (await api('draftWindow', opts.id).catch(() => false))) return;
  if (turn !== composeTurn) return;
  const accountId = S.scope !== 'all' ? S.scope : null;
  const { still, claim, ...rest } = opts;
  // An editor that opens again after Undo send brings its own mode, account and the email it answers.
  const restore = rest.restore || null;
  const full = restore ? { accountId, ...restoreOpts(restore), restore, sendError: rest.sendError || null } : { accountId, ...rest };
  const holds = () => !still || still();
  let message = restore ? restore.original || null : null;
  if (full.id && !restore) {
    // A reply or forward reads the whole message. One the reader shows partly comes in now, in the user's turn, while
    // the button for it in the reader shows that it waits (#244); the keyboard and the menus get the same.
    const open = S.message && S.message.id === full.id && S.message.partial ? S.message : null;
    const get = () => api('get', full.id);
    try {
      message = await (open ? whileBusy(open, full.mode === 'draft' ? 'edit' : full.mode, get) : get());
    } catch (err) {
      if (turn === composeTurn) toast(err.message, 5000);
      return;
    }
    // It is on disk now, so the reader behind the editor completes too, and shows it whole once the editor closes.
    if (open) completeMessage(open.id);
    if (turn !== composeTurn) return;
  }
  if (!holds()) return;
  // Whatever is being written now is kept as a draft before the new message takes its place.
  if (S.composer && !(await S.composer.leave())) return;
  if (turn !== composeTurn || S.composer || !holds()) return;
  if (claim && (!(await claim()) || turn !== composeTurn || S.composer || !holds())) return;
  const host = $('.reader');
  host.innerHTML = '';
  S.expanded = false;
  let mounted = null;
  S.composer = mounted = mountComposer(host, {
    data: S.data,
    opts: full,
    message,
    inline: true,
    onDone: () => {
      S.composer = null;
      // The chat's draft cards remember which stored draft this composer left behind.
      agentPanel?.composerClosed(mounted);
      // An email that left the list while the editor was open doesn't come back with the reading pane.
      reconcileReader();
      renderShell();
      renderReader();
      agentViewChanged();
    },
    onPopOut: (o) => api('openCompose', { accountId, ...o }).catch((err) => toast(err.message, 5000))
  });
  renderShell();
  agentViewChanged();
  return S.composer;
}

// The mode, email and account an editor that opens again had (composer.js undoState).
function restoreOpts(restore) {
  const o = restore.opts && typeof restore.opts === 'object' ? restore.opts : {};
  return { mode: typeof o.mode === 'string' ? o.mode : 'new', id: typeof o.id === 'string' ? o.id : null, ...(typeof o.accountId === 'string' ? { accountId: o.accountId } : {}) };
}

// ---------- undo send ----------

// After Send, while the email waits in main's outbox (Settings > General > Undo send). Undo, or Ctrl+Z, takes it back;
// a newer notice takes this one's place, and the email then goes when its time is up. "Email sent" follows from
// main ('send-done'). undoNotice: the email whose notice shows, and its action. The notice counts down to until, the
// time main's outbox sends the email (main and this page read the same system clock), and goes then, also with the
// pointer on it, so Undo is never offered after the email left. ms, the wait main gave, stands in without until.
let undoNotice = null;
function offerUndoSend({ id, ms, until }) {
  const end = Number.isFinite(until) ? until : Date.now() + (Number(ms) || 0);
  const left = end - Date.now();
  // Heard of only after its time: the email is on its way, and 'send-done' says when it went.
  if (left <= 0) return;
  const action = { get label() { return t('common.actions.undo'); }, run: () => undoSend(id) };
  undoNotice = { id, action };
  const countdown = { until: end, label: (count) => t('composer.undoSend.secondsLeft', { count }) };
  toast(t('composer.undoSend.queued'), { ms: left, action, countdown });
}

// The emails Don't quit kept waiting (askQuitWithHeldMail in main.js). Their clocks stand still until this page asks
// for their notices, so none runs out before its Undo shows: asked when told ('send-paused'), and once the first
// state is drawn, for a main window that was still loading or was made anew after the last window closed.
async function takeUndoNotices() {
  if (!S.data) return;
  for (const notice of await api('undoNotices').catch(() => [])) offerUndoSend(notice);
}

// An email that waited went. A newer email's notice keeps its Undo instead of making way for "Email sent".
function waitedMailSent({ id }) {
  if (undoNotice && undoNotice.id !== id && showingToast(undoNotice.action)) return;
  toast(t('composer.status.sent'));
}

// The emails the server refused after their wait, which main holds for this window until their editors are open
// (refused in main.js): asked for when told ('send-failed'), and once the first state is drawn, so a window that was
// still loading when an email failed opens it too. Each one's notice goes, and its editor opens again with the error:
// the first in the reading pane, any others in compose windows (main opens those), so none of them pushes another
// out. Main lets each go only once it is open, so the ones this page dies before opening still open elsewhere. One
// round at a time: a second 'send-failed' asks after the first round, and finds only what is new.
let takingFailures = Promise.resolve();
function takeSendFailures() {
  takingFailures = takingFailures.then(takeSendFailuresNow, takeSendFailuresNow);
  return takingFailures;
}

async function takeSendFailuresNow() {
  if (!S.data || !$('.reader')) return;
  const list = await api('sendFailures').catch(() => []);
  for (const [i, { id, restore, error }] of list.entries()) {
    if (!restore || typeof restore !== 'object') continue;
    if (undoNotice && undoNotice.id === id) dropToast(undoNotice.action);
    if (i === 0) await reopenRefused(id, restore, String(error || ''));
    else await api('openRefused', id).catch((err) => toast(err.message, 5000));
  }
}

// A refused email back in the reading pane. It is claimed only once the pane is free, after the editor there saved
// its text, so main still has it if this page dies during that save, and the pane leaves it alone when main opened
// it elsewhere meanwhile. Main lets it go once the editor is open; when the pane can't take it, main opens it in a
// compose window.
async function reopenRefused(id, restore, sendError) {
  // With Mail hidden there is no reading pane on screen: main opens it in a compose window.
  if (!modeShown('mail')) return api('openRefused', id).catch((err) => toast(err.message, 5000));
  setMode('mail');
  const claim = () => api('claimRefused', id).catch(() => false);
  const editor = await compose({ restore, sendError, claim }).catch(() => null);
  if (editor) await api('refusedOpened', id).catch(() => {});
  else await api('openRefused', id).catch((err) => toast(err.message, 5000));
}

async function undoSend(id) {
  let res;
  try {
    res = await api('undoSend', id);
  } catch (err) {
    return toast(err.message, 5000);
  }
  if (!res || res.late) return toast(t('composer.undoSend.late'));
  // An email written in a compose window opens in a new one; main did that.
  if (res.restore) await reopenComposer(res.restore);
  toast(t('composer.undoSend.undone'));
}

// The editor of an email that waited, back in the reading pane. When the pane can't take it (its own editor is busy
// asking or saving), it opens in a compose window, so the email is never lost. sendError: why the server refused it.
async function reopenComposer(restore, sendError = null) {
  setMode('mail');
  // With Mail hidden there is no reading pane on screen: a compose window takes it.
  const editor = modeShown('mail') ? await compose({ restore, sendError }).catch(() => null) : null;
  if (editor) return;
  await api('openCompose', { ...restoreOpts(restore), restore, sendError }).catch((err) => toast(err.message, 5000));
}

// ---------- reader ----------

// auto: shown without being asked for (the newest message on load); it stays unread. known: the message as a related
// email under another one, for one the list doesn't have, such as a reply in Sent; it opens and is read like a row.
// keepView: the search, quick filter and category tab stay as they are, and one they leave out opens under the banner,
// as with Show it anyway and a related email.
export async function openMessage(id, { auto = false, known = null, keepView = false } = {}) {
  // With Mail turned off nothing opens an email in the hidden reader (Settings > General > Tabs).
  if (!auto && !modeShown('mail')) return;
  // Opening a message cancels a reply or forward that is still loading.
  const turn = ++composeTurn;
  if (S.composer && !(await S.composer.leave())) return;
  if (turn !== composeTurn) return;
  const listed = S.list.find((x) => x.id === id);
  const m = listed || (known && known.id === id ? known : null);
  // An inbox email the list leaves out, from a notification or the agent, opens in its own category, so its row is
  // on screen and the reading pane keeps it (reconcileReader).
  if (!keepView && listed && categoriesOn() && !categoryRows().includes(m) && categoryOf(m.category)) {
    S.category = m.category;
    S.filter = 'all';
    clearChecks();
    renderSidebar();
    renderList();
  }
  const left = S.keptId && S.keptId !== id ? S.keptId : null;
  if (S.keptId !== id) {
    S.keptId = m && m.unread ? id : null;
    S.keptFlags = new Set(S.keptId ? ['unread'] : []);
  }
  if (listed) S.held = { id, key: S.listedFor };
  S.selectedId = id;
  S.anchorId = id;
  S.cursorId = id;
  // One the rows on screen leave out, such as a related email, one from the chat panel or Show it anyway, opens under
  // a banner and stays open when the list is drawn again (reconcileReader).
  S.dropped = null;
  S.outside = inRows(id) ? null : id;
  S.details = false;
  S.loading = true;
  S.message = m ? { ...m, html: null, attachments: [] } : S.message;
  syncRowClasses();
  if (left) letGo(left);
  revealRow(id);
  renderShell();
  renderReader();
  agentViewChanged();
  try {
    const full = await api('get', id, { fast: true });
    if (S.selectedId !== id) return;
    // The related emails come with the message, so the reading pane draws once. They need its References.
    const related = await api('related', id, full.references || []).catch(() => []);
    if (S.selectedId !== id) return;
    S.message = full;
    S.related = { id, list: related };
  } catch (err) {
    if (S.selectedId !== id) return;
    S.message = { ...(m || {}), error: err.message };
  } finally {
    if (S.selectedId === id) S.loading = false;
  }
  renderReader();
  // Again with the full message: the panel needs its Message-ID and whether it can unsubscribe.
  agentViewChanged();
  // Mail turned off while the email loaded: it stays unread.
  if (m && m.unread && m.role !== 'drafts' && !auto && (await stillShown('mail')) && S.selectedId === id) setUnread([m], false);
  if (S.message && S.message.id === id && S.message.partial) completeMessage(id);
}

// A large message shows its text before its attachments are in (engine.js readableSource). Once the whole message is
// on disk it is read again: the attachments get their exact sizes and thumbnails, and inline pictures that didn't come
// with the text appear. One that came in but couldn't be kept, on a full disk, is read whole once more in the user's
// turn, as the reader reads any message it can't keep. kept is what downloaded said, when the caller already asked.
// The email itself only redraws when it changed, and keeps its scroll position then.
async function completeMessage(id, kept) {
  const still = () => S.selectedId === id && S.message && S.message.id === id && S.message.partial;
  // null when the download failed: the reader keeps what it shows and says so (downloadFailed).
  if (kept === undefined) kept = await api('downloaded', id).catch(() => null);
  if (!still()) return;
  if (kept == null) return downloadFailed(id);
  const full = await (kept ? api('get', id, { fast: true }) : api('get', id)).catch(() => null);
  if (!still()) return;
  if (!full || full.partial) return downloadFailed(id);
  const before = S.message;
  // With the flags the reader shows, which a star or read change on its way may set ahead of main.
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
  // A note about an earlier failure goes.
  showDownloadNote();
  loadPreviews(S.message);
}

// Buttons in the reader that wait for a partly shown message to come in whole, by message id and key: an attachment's
// index, 'all' for Save all, or the reader action it runs (reply, replyAll, forward, edit, unsubscribe,
// retry-download). Each shows a spinner for its icon, also when the reader draws again meanwhile. A count, since Reply
// clicked twice waits twice.
const busyButtons = new Map();
const BUSY_ICONS = { reply: 'reply', replyAll: 'replyAll', forward: 'forward', edit: 'edit', unsubscribe: 'unsubscribe', 'retry-download': 'sync' };
const busy = (id, key) => busyButtons.has(`${id}|${key}`);
// The button's icon: the spinner while it waits.
const busyIcon = (id, key) => (busy(id, key) ? '<span class="spinner"></span>' : icons[BUSY_ICONS[key] || 'download']);

function busyButton(id, key, on) {
  const k = `${id}|${key}`;
  const n = (busyButtons.get(k) || 0) + (on ? 1 : -1);
  if (n > 0) busyButtons.set(k, n);
  else busyButtons.delete(k);
  if (!S.message || S.message.id !== id) return;
  const btn = key === 'all' ? $('.reader [data-reader="save-all"]') : typeof key === 'number' ? $(`.reader [data-save-att="${key}"]`) : $(`.reader [data-reader="${key}"]`);
  if (!btn) return;
  btn.setAttribute('aria-busy', String(busy(id, key)));
  const icon = document.createElement('template');
  icon.innerHTML = busyIcon(id, key);
  btn.querySelector('svg, .spinner')?.replaceWith(icon.content);
}

// Runs work, for which message m's button key waits: after a moment, so a quick answer doesn't flash, the button shows
// a spinner until the work is done.
async function whileBusy(m, key, work) {
  let shown = false;
  const timer = setTimeout(() => {
    shown = true;
    busyButton(m.id, key, true);
  }, 100);
  try {
    return await work();
  } finally {
    clearTimeout(timer);
    if (shown) busyButton(m.id, key, false);
  }
}

// An attachment of a message whose text came first is only there once the whole message is: that comes in the user's
// turn now, while the button shows it waits. The reader then completes too, also when the background download had
// failed; when this download fails as well, the reader says so (downloadFailed).
async function wholeMessage(m, key) {
  if (!m.partial) return;
  let kept;
  try {
    kept = await whileBusy(m, key, () => api('downloaded', m.id, { now: true }));
  } catch (err) {
    downloadFailed(m.id);
    throw err;
  }
  if (S.message && S.message.id === m.id && S.message.partial) completeMessage(m.id, kept);
}

// The whole message didn't come in, offline for example (#244). A quiet note under the attachment cards says so, with
// Retry, which downloads it in the user's turn (wholeMessage). The first sync of its account that goes through after
// that tries once more by itself (retryAfterSync). downloadFailed: when it failed, as that sync's time is compared.
function downloadFailed(id) {
  if (!S.message || S.message.id !== id || !S.message.partial) return;
  S.message.downloadFailed = Date.now();
  showDownloadNote();
}

function downloadNoteHtml(m) {
  if (!m.partial || !m.downloadFailed) return '';
  return `<div class="download-note" role="status"><span data-i18n="reader.attachments.downloadFailed">${esc(t('reader.attachments.downloadFailed'))}</span><button class="link-btn" data-reader="retry-download" aria-busy="${busy(m.id, 'retry-download')}">${busyIcon(m.id, 'retry-download')}<span data-i18n="common.actions.retry">${esc(t('common.actions.retry'))}</span></button></div>`;
}

// Draws the note, takes it away or redraws it, without drawing the email again: after the attachment cards, or where
// they would be.
function showDownloadNote() {
  const m = S.message;
  const reader = $('.reader');
  if (!m || !reader || S.composer || S.checked.size > 1) return;
  const html = downloadNoteHtml(m);
  const el = reader.querySelector('.download-note');
  if (el) {
    if (html) el.outerHTML = html;
    else el.remove();
    return;
  }
  if (!html) return;
  (reader.querySelector('.atts') || reader.querySelector('.invite-slot') || reader.querySelector('.msg-head'))?.insertAdjacentHTML('afterend', html);
}

// With each new state: a message whose download failed tries once more after a sync of its account went through, which
// says the server answers again. A failure then waits for the next such sync.
function retryAfterSync() {
  const m = S.message;
  if (!m || !m.partial || !m.downloadFailed || m.retrying || !S.data) return;
  const acc = S.data.accounts.find((a) => a.id === m.accountId);
  if (!acc || acc.error || acc.syncing || !(acc.lastSync > m.downloadFailed)) return;
  m.retrying = true;
  completeMessage(m.id).finally(() => (m.retrying = false));
}

export function closeReader() {
  S.selectedId = null;
  S.message = null;
  S.dropped = null;
  S.outside = null;
  S.expanded = false;
  renderShell();
  renderReader();
  syncRowClasses();
  agentViewChanged();
}

function renderReaderNav() {
  const list = visibleRows();
  const i = list.findIndex((x) => x.id === S.selectedId);
  const up = $('[data-reader="prev"]');
  const down = $('[data-reader="next"]');
  if (up) up.disabled = i <= 0;
  if (down) down.disabled = i < 0 || i >= list.length - 1;
}

function attachmentKind(name) {
  const ext = (String(name).match(/\.([a-z0-9]{1,5})$/i) || [])[1]?.toLowerCase() || '';
  const kinds = {
    pdf: 'pdf',
    doc: 'doc', docx: 'doc', odt: 'doc', rtf: 'doc', txt: 'doc',
    xls: 'sheet', xlsx: 'sheet', csv: 'sheet', ods: 'sheet',
    ppt: 'slides', pptx: 'slides', key: 'slides',
    png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', heic: 'image', svg: 'image',
    zip: 'archive', rar: 'archive', '7z': 'archive', gz: 'archive',
    ics: 'cal', eml: 'mail', msg: 'mail'
  };
  return { ext: ext ? ext.toUpperCase().slice(0, 4) : 'FILE', kind: kinds[ext] || 'other' };
}

function ownAddresses() {
  return new Set(S.data.accounts.flatMap((a) => [a.email, ...a.identities.map((i) => i.address)]).map((x) => String(x).toLowerCase()));
}

// "aan mij, Joris Bakker"; the chevron opens the full header.
function recipientsHtml(m) {
  const own = ownAddresses();
  const all = [...(m.to || []), ...(m.cc || []), ...(m.bcc || [])];
  const names = all.map((a) => (own.has(String(a.address).toLowerCase()) ? t('reader.recipients.me') : person(a)));
  const unique = [...new Set(names)];
  const shown = unique.slice(0, 3).join(', ') + (unique.length > 3 ? t('reader.recipients.others', { count: unique.length - 3 }) : '');
  return `<button class="to-summary" data-reader="details" aria-expanded="${S.details}" title="${esc(t(S.details ? 'reader.details.hide' : 'reader.details.show'))}">${
    all.length ? t('reader.recipients.summary', { recipients: esc(shown) }) : t('reader.recipients.unknown')
  }${icons.chevronDown}</button>`;
}

function detailsHtml(m) {
  if (!S.details) return '';
  const people = (list) =>
    (list || [])
      .map((a) => `<button class="person" data-person="${esc(a.address)}" data-name="${esc(a.name || '')}">${esc(formatAddress(a))}</button>`)
      .join(', ');
  const from = m.from || {};
  const replyTo = (m.replyTo || []).filter((a) => String(a.address).toLowerCase() !== String(from.address || '').toLowerCase());
  const row = (k, v) => (v ? `<span class="k">${k}</span><span class="v">${v}</span>` : '');
  return `<div class="details">
    ${row(t('reader.headers.from'), people([from]))}
    ${row(t('reader.headers.to'), people(m.to))}
    ${row(t('reader.headers.cc'), people(m.cc))}
    ${row(t('reader.headers.bcc'), people(m.bcc))}
    ${row(t('reader.headers.replyTo'), people(replyTo))}
    ${row(t('reader.headers.date'), esc(longDate(m.date)))}
  </div>`;
}

const previews = new Map();

// One attachment is just its card; several get a header with a save-all action. Images show a thumbnail.
function attachmentsHtml(m) {
  // An invitation's calendar part shows as its card (invite.js).
  const list = (m.attachments || []).filter((a) => !(a.calendar && m.invite));
  if (!list.length) return '';
  const total = list.reduce((n, a) => n + (a.size || 0), 0);
  const open = list.length === 1 || S.attachmentsOpen;
  // The download icon, or a spinner while the button waits for its message (wholeMessage).
  const save = (a) =>
    `<button class="icon-btn sm" data-save-att="${a.index}" aria-busy="${busy(m.id, a.index)}" data-i18n-title="common.actions.save" title="${esc(t('common.actions.save'))}">${busyIcon(m.id, a.index)}</button>`;
  const card = (a) => {
    const { ext, kind } = attachmentKind(a.filename);
    const thumb = previews.get(`${m.id}|${a.index}`);
    if (kind === 'image') {
      return `<div class="att image" data-preview="${a.index}">
        <button class="att-open" data-open-att="${a.index}" title="${esc(t('reader.attachments.open', { filename: a.filename }))}"><span class="thumb">${thumb ? `<img src="${thumb}" alt="">` : `<span class="ftype image">${esc(ext)}</span>`}</span>
        <span class="att-text"><span class="att-name">${esc(a.filename)}</span><span class="att-size">${fileSize(a.size)}</span></span></button>
        ${save(a)}
      </div>`;
    }
    return `<div class="att">
      <button class="att-open" data-open-att="${a.index}" title="${esc(t('reader.attachments.open', { filename: a.filename }))}"><span class="ftype ${kind}">${esc(ext)}</span><span class="att-text"><span class="att-name">${esc(a.filename)}</span><span class="att-size">${fileSize(a.size)}</span></span></button>
      ${save(a)}
    </div>`;
  };
  const head =
    list.length > 1
      ? `<div class="atts-head">
          <button class="atts-toggle" data-reader="toggle-atts" aria-expanded="${open}">${icons.chevronDown}<span>${esc(t('reader.attachments.count', { count: list.length }))}</span><span class="atts-size">${fileSize(total)}</span></button>
          <button class="link-btn" data-reader="save-all" aria-busy="${busy(m.id, 'all')}">${busyIcon(m.id, 'all')}<span data-i18n="reader.attachments.saveAll">${esc(t('reader.attachments.saveAll'))}</span></button>
        </div>`
      : '';
  return `<section class="atts ${open ? '' : 'closed'}" data-i18n-aria-label="mailbox.filters.attachments" aria-label="${esc(t('mailbox.filters.attachments'))}">${head}${open ? `<div class="atts-list">${list.map(card).join('')}</div>` : ''}</section>`;
}

// A subject without Re: and Fwd:, the way main compares subjects (mailutil.js baseSubject).
function baseSubject(subject) {
  let s = String(subject || '').trim();
  for (let prev = null; prev !== s; ) {
    prev = s;
    s = s.replace(/^(?:re|fwd?|fw|antw|aw|doorst)(?:\s*\[\d+\])?\s*:\s*/i, '').trim();
  }
  return s.toLowerCase().replace(/\s+/g, ' ');
}

// How many related emails show before "Show all".
const RELATED_SHOWN = 4;

// The rest of the conversation under the open email, newest first (engine.js related), so the list itself stays one
// row per email. A row names the sender and what the email says; its subject when that differs from this one's, and
// its folder or account when that isn't this one's. A click opens it.
function relatedHtml(m) {
  const list = S.related && S.related.id === m.id ? S.related.list : [];
  if (!list.length) return '';
  const open = prefs.relatedOpen !== false;
  const all = S.relatedAll === m.id || list.length <= RELATED_SHOWN + 1;
  const own = ownAddresses();
  const topic = baseSubject(m.subject);
  const row = (r) => {
    const who = own.has(String((r.from && r.from.address) || '').toLowerCase()) ? t('reader.related.you') : person(r.from) || t('mailbox.message.unknownSender');
    const text = (baseSubject(r.subject) === topic && cleanPreview(r.preview)) || r.subject || t('mailbox.message.noSubject');
    const acc = r.accountId !== m.accountId && account(r.accountId);
    const where = acc ? accountLabel(acc) : r.folder !== m.folder ? folderName(r) : '';
    const draft = r.role === 'drafts' ? `<span class="draft-tag" data-i18n="composer.titles.draft">${esc(t('composer.titles.draft'))}</span>` : '';
    return `<button class="rel ${r.unread ? 'unread' : ''}" data-related="${esc(r.id)}" title="${esc(r.subject || t('mailbox.message.noSubject'))}">
      <span class="rel-dot" aria-hidden="true"></span>
      <span class="rel-who">${draft}${esc(who)}</span>
      <span class="rel-text">${esc(text)}</span>
      ${where ? `<span class="pill">${esc(where)}</span>` : ''}
      <time class="rel-date">${listTime(r.date)}</time>
    </button>`;
  };
  const more = all
    ? ''
    : `<button class="link-btn rel-more" data-reader="related-all">${esc(t('reader.related.showAll', { count: list.length }))}</button>`;
  return `<section class="related ${open ? '' : 'closed'}" data-i18n-aria-label="reader.related.label" aria-label="${esc(t('reader.related.label'))}">
    <div class="rel-head"><button class="rel-toggle" data-reader="toggle-related" aria-expanded="${open}">${icons.chevronDown}<span>${esc(t('reader.related.count', { count: list.length }))}</span></button></div>
    <div class="rel-body" ${open ? '' : 'inert'}><div class="rel-clip"><div class="rel-list">${(all ? list : list.slice(0, RELATED_SHOWN)).map(row).join('')}</div>${more}</div></div>
  </section>`;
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
  const draft = m.role === 'drafts';
  const saved = m.role === 'saved';
  const acc = account(m.accountId);
  const canArchive = Boolean(acc && acc.archive && m.role !== 'archive' && !saved && !draft);
  const nav = `<span class="bar-subject" aria-hidden="true">${esc(m.subject || '')}</span>
    <span class="spacer"></span>
    <button class="icon-btn" data-reader="prev" data-i18n-title="reader.navigation.previous" title="${esc(t('reader.navigation.previous'))}">${icons.up}</button>
    <button class="icon-btn" data-reader="next" data-i18n-title="reader.navigation.next" title="${esc(t('reader.navigation.next'))}">${icons.down}</button>
    <button class="icon-btn wide-only" data-reader="expand" title="${S.expanded ? t('reader.navigation.showList') : t('reader.navigation.expand')}">${S.expanded ? icons.collapse : icons.expand}</button>`;
  const back = `<button class="icon-btn narrow-only" data-reader="back" data-i18n-title="reader.navigation.back" title="${esc(t('reader.navigation.back'))}">${icons.back}</button>`;
  // Reply, Reply all, Forward and Edit wait for a partly shown message to come in whole (compose), with a spinner.
  const waits = (key) => `aria-busy="${busy(m.id, key)}"`;
  if (draft) {
    return `<div class="reader-bar" role="toolbar" data-i18n-aria-label="reader.actions.label" aria-label="${esc(t('reader.actions.label'))}">${back}
      <button class="tbtn primary" data-reader="edit" ${waits('edit')} data-i18n-title="reader.actions.editDraftShortcut" title="${esc(t('reader.actions.editDraftShortcut'))}">${busyIcon(m.id, 'edit')}<span data-i18n="reader.actions.edit">${esc(t('reader.actions.edit'))}</span></button>
      <button class="icon-btn" data-reader="delete" title="${esc(tip(t('common.actions.delete'), 'delete'))}">${icons.trash}</button>
      ${nav}</div>`;
  }
  return `<div class="reader-bar" role="toolbar" data-i18n-aria-label="reader.actions.label" aria-label="${esc(t('reader.actions.label'))}">${back}
    <button class="tbtn" data-reader="reply" ${waits('reply')} title="${esc(tip(t('composer.titles.reply'), 'reply'))}">${busyIcon(m.id, 'reply')}<span data-i18n="composer.titles.reply">${esc(t('composer.titles.reply'))}</span></button>
    <button class="icon-btn" data-reader="replyAll" ${waits('replyAll')} title="${esc(tip(t('composer.titles.replyAll'), 'replyAll'))}">${busyIcon(m.id, 'replyAll')}</button>
    <button class="icon-btn" data-reader="forward" ${waits('forward')} title="${esc(tip(t('composer.titles.forward'), 'forward'))}">${busyIcon(m.id, 'forward')}</button>
    <span class="bar-sep"></span>
    ${canArchive ? `<button class="icon-btn" data-reader="archive" title="${esc(tip(t('common.actions.archive'), 'archive'))}">${icons.archive}</button>` : ''}
    <button class="icon-btn" data-reader="delete" title="${esc(tip(t('common.actions.delete'), 'delete'))}">${icons.trash}</button>
    ${saved ? '' : `<button class="icon-btn" data-reader="move" title="${esc(tip(t('common.actions.move'), 'move'))}">${icons.move}</button>`}
    ${saved ? '' : `<button class="icon-btn" data-reader="unread" title="${esc(tip(t('mailbox.actions.unread'), readKey(false)))}">${icons.markUnread}</button>`}
    <button class="icon-btn" data-reader="more" data-i18n-title="reader.actions.more" title="${esc(t('reader.actions.more'))}" aria-haspopup="menu">${icons.more}</button>
    ${nav}</div>`;
}

// The invitation card in the reader: aborted when the reader draws again, so the card stops listening once it is gone.
let readerInvite = null;

function renderReader() {
  const el = $('.reader');
  readerInvite?.abort();
  readerInvite = null;
  if (!el || S.composer) return;
  el.classList.remove('scrolled');
  if (S.checked.size > 1) {
    const list = checkedMessages();
    const canArchive = list.some((m) => account(m.accountId)?.archive && m.role !== 'archive');
    el.innerHTML = `<div class="reader-empty multi">
      <div class="stack" aria-hidden="true"><span></span><span></span><span></span></div>
      <div class="t">${esc(t('mailbox.selection.summary', { count: list.length }))}</div>
      <div class="multi-actions">
        <button class="tbtn" data-bulk="${list.some((m) => m.unread) ? 'read' : 'unread'}">${list.some((m) => m.unread) ? icons.mailOpen : icons.markUnread}<span>${list.some((m) => m.unread) ? t('mailbox.message.read') : t('mailbox.filters.unread')}</span></button>
        <button class="tbtn" data-bulk="move">${icons.move}<span data-i18n="common.actions.move">${esc(t('common.actions.move'))}</span></button>
        ${canArchive ? `<button class="tbtn" data-bulk="archive">${icons.archive}<span data-i18n="common.actions.archive">${esc(t('common.actions.archive'))}</span></button>` : ''}
        <button class="tbtn danger" data-bulk="delete">${icons.trash}<span data-i18n="common.actions.delete">${esc(t('common.actions.delete'))}</span></button>
      </div>
      <button class="link-btn" data-bulk="clear" data-i18n="mailbox.selection.clear">${esc(t('mailbox.selection.clear'))}</button>
    </div>`;
    return;
  }
  const m = S.message;
  // The email the rows on screen left out (reconcileReader): the pane says which, without its actions, and can show it.
  if (!m && S.dropped) {
    const subject = S.dropped.subject || t('mailbox.message.noSubject');
    el.innerHTML = `<div class="reader-empty reader-dropped">
      ${icons.mailOpen}
      <div class="t" data-i18n="mailbox.reader.cleared">${esc(t('mailbox.reader.cleared'))}</div>
      <p class="h">${esc(t('mailbox.reader.clearedText', { subject }))}</p>
      <button class="link-btn" data-reader="show-anyway" data-i18n="mailbox.reader.showAnyway">${esc(t('mailbox.reader.showAnyway'))}</button>
    </div>`;
    return;
  }
  if (!m) {
    el.innerHTML = `<div class="reader-empty">
      ${icons.mailOpen}
      <div class="t" data-i18n="reader.empty.title">${esc(t('reader.empty.title'))}</div>
      <div class="keys"><span><kbd>${esc(shortcutLabel('Ctrl+N'))}</kbd> ${esc(t('composer.titles.new'))}</span><span><kbd>${esc(shortcutLabel('Ctrl+E'))}</kbd> ${esc(t('mailbox.search.label'))}</span><span><kbd>↑</kbd><kbd>↓</kbd> ${esc(t('reader.empty.browse'))}</span></div>
    </div>`;
    return;
  }
  const draft = m.role === 'drafts';
  const from = m.from || {};
  const body = m.error
    ? `<p class="error">${esc(m.error)}</p>`
    : S.loading || m.html === null || m.html === undefined
      ? '<div class="loading-bar"></div>'
      : `<iframe class="mail-frame" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" data-i18n-title="reader.content.label" title="${esc(t('reader.content.label'))}"></iframe>`;
  const unsubscribe =
    m.unsubscribe && !draft ? `<button class="chip-btn" data-reader="unsubscribe" aria-busy="${busy(m.id, 'unsubscribe')}" data-i18n-title="reader.unsubscribe.tooltip" title="${esc(t('reader.unsubscribe.tooltip'))}">${busyIcon(m.id, 'unsubscribe')}<span data-i18n="reader.unsubscribe.action">${esc(t('reader.unsubscribe.action'))}</span></button>` : '';
  // Opened outside the rows on screen: the banner says the toolbar acts on this email alone, with the way back. Its
  // line is a status, so a screen reader reads it when the email opens.
  const outside =
    S.outside === m.id
      ? `<div class="reader-outside">${icons.info}<p role="status"><b data-i18n="mailbox.reader.outsideView">${esc(t('mailbox.reader.outsideView'))}</b> <span data-i18n="mailbox.reader.outsideViewText">${esc(t('mailbox.reader.outsideViewText'))}</span></p>
          <button class="tbtn" data-reader="back-to-results" data-i18n="mailbox.reader.backToResults">${esc(t('mailbox.reader.backToResults'))}</button></div>`
      : '';
  el.innerHTML = `${outside}${readerBar(m)}
    <div class="reader-scroll" tabindex="-1">
      <article class="message">
        <header class="msg-head">
          <div class="subject-row">
            <h2 class="reader-subject">${esc(m.subject || t('mailbox.message.noSubject'))}</h2>
            ${m.role === 'saved' || draft ? '' : `<button class="icon-btn reader-star ${m.starred ? 'on' : ''}" data-reader="star" title="${m.starred ? t('mailbox.actions.unstar') : t('mailbox.actions.addStar')}">${m.starred ? icons.starFilled : icons.star}</button>`}
          </div>
          <div class="msg-from">
            ${senderAvatar(draft ? (m.to || [])[0] || from : from, 'lg')}
            <div class="who">
              <div class="from-line">${
                draft
                  ? `<span class="draft-tag" data-i18n="composer.titles.draft">${esc(t('composer.titles.draft'))}</span>`
                  : `<button class="person from-name" data-person="${esc(from.address || '')}" data-name="${esc(from.name || '')}" title="${esc(from.address || '')}">${esc(person(from) || t('mailbox.message.unknownSender'))}</button>${
                      from.name ? `<span class="addr">${esc(from.address)}</span>` : ''
                    }${m.vip ? `<span class="pill vip" data-i18n="mailbox.message.vip">${esc(t('mailbox.message.vip'))}</span>` : ''}`
              }</div>
              ${recipientsHtml(m)}
            </div>
            <div class="msg-side">${unsubscribe}<time class="reader-date" title="${esc(longDate(m.date))}">${esc(readerDate(m.date))}</time></div>
          </div>
          ${detailsHtml(m)}
        </header>
        ${m.invite ? '<div class="invite-slot"></div>' : ''}
        ${attachmentsHtml(m)}${downloadNoteHtml(m)}
        <div class="related-slot">${relatedHtml(m)}</div>
        ${body}
      </article>
    </div>`;
  renderReaderNav();
  const scroll = el.querySelector('.reader-scroll');
  scroll.addEventListener('scroll', () => el.classList.toggle('scrolled', scroll.scrollTop > 56), { passive: true });
  const frame = el.querySelector('.mail-frame');
  if (frame && m.html !== null && m.html !== undefined) {
    const s = S.data?.settings || {};
    fillFrame(frame, m, { light: isLight(), darkEmails: s.darkEmails !== false, fitContent: s.fitContent !== false });
  }
  // A partly shown message gets its thumbnails once the whole message is in (completeMessage).
  if (!S.loading && !m.partial) loadPreviews(m);
  const slot = el.querySelector('.invite-slot');
  // With Calendar off the card shows the invitation as text, without its calendar actions, until Calendar is on again.
  if (slot) {
    readerInvite = new AbortController();
    mountInvite(slot, { id: m.id }, m.invite, { openEvent: openCalendarEvent, calendarOn: () => modeShown('calendar'), signal: readerInvite.signal }).catch(() => {});
  }
  wantLogos([m]);
}

async function unsubscribe(m) {
  const sender = person(m.from) || t('reader.unsubscribe.unknownSender');
  const ok = await confirmDialog(
    t('reader.unsubscribe.title', { sender: sender }),
    m.unsubscribe.oneClick || m.unsubscribe.url
      ? t('reader.unsubscribe.linkHelp')
      : t('reader.unsubscribe.mailHelp'),
    t('reader.unsubscribe.action')
  );
  if (!ok) return;
  try {
    // Main reads the whole message for its unsubscribe header, which for a partly shown one comes in first.
    const go = () => api('unsubscribe', m.id);
    const res = await (m.partial ? whileBusy(m, 'unsubscribe', go) : go());
    if (res.done) toast(t('reader.unsubscribe.done', { sender: sender }));
    else if (res.opened) toast(t('reader.unsubscribe.opened'));
    else if (res.message) {
      const m = res.message;
      compose({ mode: 'new', to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject || t('reader.unsubscribe.subject'), body: m.body });
    }
  } catch (err) {
    toast(err.message, 5000);
  }
}

function personMenu(btn) {
  const address = btn.dataset.person;
  if (!address) return;
  const name = btn.dataset.name;
  const vip = (S.data.settings.vips || []).includes(address.toLowerCase());
  showMenu(
    btn,
    [
      { heading: name ? `${name} <${address}>` : address },
      { icon: 'compose', get label() { return t('composer.titles.new'); }, action: () => compose({ mode: 'new', to: [{ name, address }] }) },
      {
        icon: 'link',
        get label() { return t('reader.address.copy'); },
        action: async () => {
          await navigator.clipboard.writeText(address).catch(() => {});
          toast(t('reader.address.copied'));
        }
      },
      {
        icon: 'vip',
        label: vip ? t('mailbox.vip.remove') : t('mailbox.vip.add'),
        action: async () => {
          const on = await api('toggleVip', address);
          vipToggled(address, on);
          toast(on ? t('mailbox.vip.added') : t('mailbox.vip.removed'));
        }
      }
    ],
    { align: 'left' }
  );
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
      // Like a click on a row: a checked email would otherwise stay the target of Delete and the other actions. The
      // results on screen stay; one they leave out opens under the banner.
      clearChecks();
      return openMessage(btn.dataset.related, { known, keepView: true });
    }
    const item = byId(m.id) || m;
    if (btn.dataset.person !== undefined) return personMenu(btn);
    if (btn.dataset.openAtt) {
      const index = Number(btn.dataset.openAtt);
      return wholeMessage(m, index)
        .then(() => api('openAttachment', m.id, index))
        .catch((err) => toast(err.message));
    }
    if (btn.dataset.saveAtt) {
      const index = Number(btn.dataset.saveAtt);
      const p = await wholeMessage(m, index)
        .then(() => api('saveAttachment', m.id, index))
        .catch((err) => toast(err.message));
      if (p) toast(t('reader.attachments.savedOne'));
      return;
    }
    switch (btn.dataset.reader) {
      case 'back':
        return closeReader();
      // The banner over an email the rows leave out: the pane names it again, and the keyboard goes to the list.
      case 'back-to-results':
        dropReader();
        $('.list-scroll')?.focus({ preventScroll: true });
        return;
      case 'expand':
        S.expanded = !S.expanded;
        renderShell();
        return renderReader();
      case 'prev':
      case 'next':
        return step(btn.dataset.reader === 'next' ? 1 : -1);
      case 'star':
        return setStarred([item], !item.starred);
      case 'unread':
        setUnread([item], true);
        toast(t('mailbox.actions.markedUnread'));
        return;
      case 'details':
        S.details = !S.details;
        return renderReader();
      case 'unsubscribe':
        return unsubscribe(m);
      case 'retry-download':
        return wholeMessage(m, 'retry-download').catch((err) => toast(err.message, 5000));
      case 'toggle-atts':
        S.attachmentsOpen = !S.attachmentsOpen;
        return renderReader();
      // In place, so the email under it doesn't redraw; the list folds away with its header.
      case 'toggle-related': {
        prefs.relatedOpen = prefs.relatedOpen === false;
        savePrefs();
        const section = btn.closest('.related');
        section.classList.toggle('closed', !prefs.relatedOpen);
        section.querySelector('.rel-body').inert = !prefs.relatedOpen;
        btn.setAttribute('aria-expanded', String(prefs.relatedOpen));
        return;
      }
      case 'related-all': {
        S.relatedAll = m.id;
        const slot = $('.reader .related-slot');
        slot.innerHTML = relatedHtml(m);
        // The keyboard goes on to the first row that just appeared.
        slot.querySelectorAll('.rel')[RELATED_SHOWN]?.focus();
        return;
      }
      case 'save-all': {
        const n = await wholeMessage(m, 'all')
          .then(() => api('saveAllAttachments', m.id))
          .catch((err) => toast(err.message, 5000));
        if (n) toast(t('reader.attachments.savedCount', { count: n }));
        return;
      }
      case 'edit':
        return compose({ mode: 'draft', id: m.id });
      case 'reply':
      case 'replyAll':
      case 'forward':
        if (m.error) return;
        return compose({ mode: btn.dataset.reader, id: m.id });
      case 'archive':
        return archiveMessages([item]);
      case 'move':
        return moveWithPicker([item]);
      case 'delete':
        return removeMessages([item]);
      case 'more':
        return showMenu(btn, messageMenu(item));
    }
  });
}

// extend: Shift grows or shrinks the selection. keep: only the focus ring moves; nothing opens and the selection stays.
function step(dir, { extend = false, keep = false } = {}) {
  const list = visibleRows();
  if (!list.length) return;
  const from = cursor();
  const i = list.findIndex((x) => x.id === from);
  const target = list[i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + dir))];
  if (!target) return;
  if (keep) {
    S.cursorId = target.id;
    syncRowClasses();
    revealRow(target.id);
    return;
  }
  if (extend) {
    // Grow or shrink the selection from its anchor; the message on screen does not change.
    S.picking = false;
    if (!S.checked.size && S.selectedId) S.checked.add(S.selectedId);
    const anchor = list.some((x) => x.id === S.anchorId) ? S.anchorId : from || target.id;
    S.anchorId = anchor;
    const a = list.findIndex((x) => x.id === anchor);
    const b = list.findIndex((x) => x.id === target.id);
    S.checked = new Set(list.slice(Math.min(a, b), Math.max(a, b) + 1).map((m) => m.id));
    S.cursorId = target.id;
    selectionChanged();
    revealRow(target.id);
    return;
  }
  clearChecks();
  if (target.id === S.selectedId) {
    S.cursorId = target.id;
    return syncRowClasses();
  }
  openMessage(target.id);
}

// ---------- divider-free layout changes ----------

window.addEventListener('resize', () => {
  if (S.data) renderShell();
});

// ---------- keyboard ----------

function editing(e) {
  const t = e.target;
  return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}

document.addEventListener('keydown', (e) => {
  if (menuOpen()) return;
  if (document.querySelector('.page, .scrim')) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  // Ctrl+J works everywhere, the editor included: it opens the chat and puts you in its input,
  // or closes it again from an empty input. Without it, J would also step to the next message.
  if (ctrl && key === 'j' && !e.shiftKey && !e.altKey && S.data && S.data.accounts.length) {
    e.preventDefault();
    // While the agent is not set up the input is hidden, so there is nothing to focus: Ctrl+J just closes.
    if (prefs.agentOpen && agentPanel && (agentPanel.inputFocused() || !agentPanel.inputAvailable())) {
      if (!agentPanel.inputAvailable() || !agentPanel.inputValue().trim()) setAgentOpen(false);
      return;
    }
    return setAgentOpen(true, { focus: true });
  }
  if (e.target.closest && e.target.closest('.composer')) return;
  if (!windowRuns()) return;
  // Ctrl+1 and Ctrl+2 switch between Mail and Calendar, as in Outlook; Ctrl+3 opens the meetings and Ctrl+4 the chat,
  // while the server has team chat. Each keeps its number when another mode is hidden; a hidden one's does nothing.
  const keyMode = { 1: 'mail', 2: 'calendar', 3: 'meeting', 4: 'chat' }[e.key];
  if (ctrl && !e.shiftKey && !e.altKey && keyMode && modeShown(keyMode)) {
    e.preventDefault();
    return setMode(keyMode);
  }
  if (calendarMode()) {
    if (!e.target.closest?.('.agentpane, .bui-menu, .sort-panel') && calendar.onKey(e)) e.preventDefault();
    return;
  }
  if (meetingMode()) {
    if (!e.target.closest?.('.agentpane, .bui-menu') && meeting.onKey(e)) e.preventDefault();
    return;
  }
  if (chatMode()) {
    if (!e.target.closest?.('.agentpane, .bui-menu') && chat.onKey(e)) e.preventDefault();
    return;
  }
  // The rest follows the chosen keyboard scheme (keymap.js). Writing, searching and syncing work while typing too,
  // as long as their shortcut has a modifier; single keys never act in a text field.
  const typing = editing(e);
  let action = actionFor(e, { typing });
  // Shift with a step key extends the selection.
  if (!action && e.shiftKey) {
    const plain = actionFor({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: false }, { typing });
    if (plain === 'next' || plain === 'previous') action = plain;
  }
  if (action === 'compose' || action === 'search' || action === 'sync') {
    e.preventDefault();
    return action === 'compose' ? compose({ mode: 'new' }) : action === 'search' ? focusSearch() : syncNow();
  }
  // Keys in the chat panel stay there: Delete on one of its buttons must not delete the open email.
  // Its menus (agent picker, history) live on the body, outside the panel. The same goes for the sorting panel.
  if (e.target.closest?.('.agentpane, .bui-menu, .sort-panel')) return;
  if (typing) return;
  if (ctrl && key === 'z' && !e.shiftKey) {
    if (runToastAction()) e.preventDefault();
    return;
  }
  // Before Esc's own meaning: Shift+Esc marks the list read and leaves the selection and the editor as they are.
  if (action === 'readAll') {
    e.preventDefault();
    return markAllRead();
  }
  const list = targets();
  const m = S.composer ? null : S.message;
  if (e.key === 'Escape') {
    if (clearChecks()) return;
    if (S.composer) return S.composer.close();
    if (S.expanded) {
      S.expanded = false;
      renderShell();
      return renderReader();
    }
    if (S.query) return clearSearch();
    return;
  }
  // Enter opens the email at the focus ring, as a click on it would, when the ring shows on another email than the
  // open one. Without the ring (.kbd, gone with the pointer) Enter does what it always did.
  if (e.key === 'Enter' && !ctrl && !e.altKey && !e.shiftKey && e.target.matches?.('.list-scroll.kbd')) {
    const at = cursor();
    if (at && (at !== S.selectedId || S.checked.size) && visibleRows().some((x) => x.id === at)) {
      e.preventDefault();
      clearChecks();
      S.anchorId = at;
      return openMessage(at);
    }
  }
  if (e.key === 'Enter' && m && m.role === 'drafts' && !e.target.closest?.('button')) {
    e.preventDefault();
    return compose({ mode: 'draft', id: m.id });
  }
  if (action && shortcutAction(action, list, m, e) !== false) {
    e.preventDefault();
    return;
  }
  if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !ctrl && !e.altKey && !e.shiftKey && stackArrow(e)) {
    e.preventDefault();
    return;
  }
  if ((e.key === 'Home' || e.key === 'End') && e.target.closest?.('.list-scroll')) {
    e.preventDefault();
    const all = visibleRows();
    const target = e.key === 'Home' ? all[0] : all[all.length - 1];
    if (target) openMessage(target.id);
  }
});

// What a shortcut does with the selected emails (list) or the open one (m); false when it doesn't apply here.
function shortcutAction(action, list, m, e) {
  const mail = m && m.role !== 'drafts';
  switch (action) {
    case 'reply':
    case 'replyAll':
    case 'forward':
      return mail ? compose({ mode: action, id: m.id }) : false;
    case 'print':
      return m ? printMessage(m.id) : false;
    case 'selectAll':
      S.checked = new Set(rows().map((x) => x.id));
      S.picking = false;
      return selectionChanged();
    case 'next':
    case 'previous':
      // Arrow keys in the open email scroll it.
      if (e.target.closest?.('.reader-scroll, .divider')) return false;
      keyboardInList();
      // After the select key, they move the focus ring and keep the selection.
      return step(action === 'next' ? 1 : -1, { extend: e.shiftKey, keep: !e.shiftKey && S.picking && S.checked.size > 0 });
    case 'focusNext':
    case 'focusPrevious':
      if (e.target.closest?.('.reader-scroll, .divider')) return false;
      if (!keyboardInList(true)) return false;
      return step(action === 'focusNext' ? 1 : -1, { keep: true });
    case 'toggleSelect':
      return keyboardInList(true) && toggleAtCursor();
  }
  if (!list.length) return false;
  switch (action) {
    case 'archive': {
      const can = list.filter((x) => canArchive(x));
      return can.length ? archiveMessages(can) : false;
    }
    case 'delete':
      return removeMessages(list);
    case 'read':
      return setUnread(list, false);
    case 'unread':
      return setUnread(list, true);
    case 'toggleRead':
      return setUnread(list, !list.some((x) => x.unread));
    case 'star':
      return setStarred(list, !list.every((x) => x.starred));
    case 'move':
      return moveWithPicker(list);
    case 'category': {
      const sorted = list.filter((x) => x.category);
      return sorted.length ? moveToCategory(sorted) : false;
    }
  }
  return false;
}

// ---------- taskbar badge ----------

function drawBadge(count) {
  if (!count) return api('setBadge', null, 0);
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  g.fillStyle = '#d6336c';
  g.beginPath();
  g.arc(16, 16, 16, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#fff';
  const label = count > 99 ? '99+' : String(count);
  g.font = `bold ${label.length > 2 ? 13 : label.length > 1 ? 17 : 20}px Segoe UI`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, 16, 17);
  return api('setBadge', c.toDataURL(), count);
}

// ---------- new mail ----------

// New mail main told this window about (main.js showMailNotices) whose rows are in the list on screen, until one of
// them has been in view. While the list is scrolled away from all of them, a pill at the top counts them.
const newRows = new Set();
// The emails the new-mail toast counts, and when it showed, so mail from the next account in the same sync adds to it.
let newToast = { mails: [], at: 0 };
const NEW_TOAST_MS = 8000;
let coo = null;

// Mail mode, with no Settings page over the list, and the list not behind the reader in a narrow window.
function listOnScreen() {
  const scroll = $('.list-scroll');
  return prefs.mode === 'mail' && !$('#overlays .page') && Boolean(scroll && scroll.getClientRects().length);
}

function updateNewPill() {
  const pill = $('.new-pill');
  if (!pill) return;
  if (newRows.size) {
    const shown = new Set(visibleRows().map((m) => m.id));
    for (const id of newRows) if (!shown.has(id)) newRows.delete(id);
  }
  const scroll = $('.list-scroll');
  const els = newRows.size && listOnScreen() ? $$('.list-scroll .item').filter((el) => newRows.has(el.dataset.id)) : [];
  if (!els.length) {
    pill.hidden = true;
    return;
  }
  const box = scroll.getBoundingClientRect();
  const rects = els.map((el) => el.getBoundingClientRect());
  if (rects.some((r) => r.bottom > box.top && r.top < box.bottom)) {
    newRows.clear();
    pill.hidden = true;
    return;
  }
  const up = rects[0].bottom <= box.top;
  drawHtml(pill, `${up ? icons.up : icons.down}<span>${esc(t('mailbox.newMail.count', { count: els.length }))}</span>`);
  pill.style.top = `${scroll.offsetTop + 8}px`;
  pill.hidden = false;
}

// The pill's click: the first new row comes into view, below the day heading that sticks to the top.
function showNewRows() {
  const scroll = $('.list-scroll');
  const el = $$('.list-scroll .item').find((x) => newRows.has(x.dataset.id));
  if (!el) return updateNewPill();
  const gap = ($('.list-scroll .group-head')?.offsetHeight || 0) + 4;
  const top = scroll.scrollTop + el.getBoundingClientRect().top - scroll.getBoundingClientRect().top - gap;
  scroll.focus({ preventScroll: true });
  scroll.scrollTo({ top: Math.max(0, top), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// A desktop notification's click, or the new-mail toast's Open: the email in Inbox.
async function openNotified(id) {
  if (!modeShown('mail')) return;
  setMode('mail');
  S.scope = 'all';
  S.view = 'inbox';
  S.folder = null;
  S.category = null;
  S.query = '';
  S.filter = 'all';
  // The email open before, or named in the empty reading pane, isn't the one asked for (changeView). An open editor
  // stays, and openMessage asks it to leave.
  if (!S.composer && ((S.selectedId && S.selectedId !== id) || S.dropped)) closeReader();
  S.dropped = null;
  await refresh();
  // Mail turned off meanwhile: nothing opens.
  if (await stillShown('mail')) openMessage(id);
}

// The new-mail toast's Show: Inbox as from the sidebar, or the category tab that holds the emails when Inbox leaves
// them out (newMailTab).
function showNotified(tab) {
  if (!modeShown('mail')) return;
  setMode('mail');
  S.scope = 'all';
  S.view = 'inbox';
  S.folder = null;
  S.category = categoryOf(tab) ? tab : null;
  changeView();
}

// While the window is in front, a toast stands in for the desktop notification for mail the list on screen doesn't
// show. It waits for an Undo that is up, and Ctrl+Z leaves it alone. Over Settings it only says so.
// mails: [{ id, from, subject, category }].
function newMailToast(mails) {
  const now = Date.now();
  const all = addToToast(now - newToast.at < NEW_TOAST_MS ? newToast.mails : [], mails);
  newToast = { mails: all, at: now };
  // Several emails go to Inbox, or to their category when Inbox doesn't show it.
  const { message, open, tab } = newMailToastFor(all, S.categories, t);
  // Tagged as Mail's, so turning Mail off takes it down (modesChanged).
  if ($('#overlays .page')) return toast(message, { wait: true, ms: 4000, tag: 'mode:mail' });
  // Once its button was used, the next new mail gets a toast of its own.
  const run = () => {
    newToast = { mails: [], at: 0 };
    return open ? openNotified(open) : showNotified(tab);
  };
  toast(message, { wait: true, tag: 'mode:mail', action: { label: t(open ? 'mailbox.newMail.open' : 'mailbox.newMail.show'), shortcut: false, run } });
}

// Settings > General's sound for new mail: the coo from rukoo.io, quietly. Main says when (newMailSound()).
function playCoo() {
  coo ||= Object.assign(new Audio('assets/coo.mp3'), { volume: 0.5 });
  coo.currentTime = 0;
  coo.play().catch(() => {});
}

// p: { mails: [{ id, from, subject, category }], toast, sound }. Rows in the list on screen are the cue themselves, or
// the pill points at them; for the rest of the batch a toast says so, when main says the window is in front with
// notifications on. One sync can bring both.
async function onNewMail(p) {
  const mails = p && Array.isArray(p.mails) ? p.mails.filter((m) => m && m.id) : [];
  // Main sends none while Mail is hidden; one that crossed the change stays quiet too.
  if (!mails.length || !modeShown('mail')) return;
  if (p.sound) playCoo();
  if (!S.data || !S.data.accounts.length) return;
  // A refresh that failed is tried again by itself (refreshFailed); the toast still says what came in meanwhile.
  await refresh().catch(() => {});
  // Mail turned off meanwhile: the window says nothing of it (modesChanged took Mail's notices down already).
  if (!(await stillShown('mail'))) return;
  const { here, elsewhere } = splitNewMail(mails, listOnScreen() ? new Set(rows().map((m) => m.id)) : new Set());
  if (here.length) {
    for (const m of here) newRows.add(m.id);
    updateNewPill();
  }
  if (elsewhere.length && p.toast) newMailToast(elsewhere);
}

// ---------- events from main ----------

// A click on a chat notification, or Open on its toast: Chat opens at that conversation and message (contract 5.7),
// and a reply's thread at the reply.
function openChatNotice(target) {
  // Nothing after Chat went off, also from a toast's Open that still showed.
  if (!windowRuns() || !modeShown('chat') || !chat.available()) return;
  setMode('chat');
  chat.openConversation(target.ws, target.conversation, Number.isSafeInteger(target.seq) ? target.seq : null);
}

// The Open button of a chat alert's toast, for an alert that says where it opens.
function chatToastAction(target) {
  if (!target || typeof target.ws !== 'string' || typeof target.conversation !== 'string') return undefined;
  return { label: t('chat.notify.open'), run: () => openChatNotice(target), shortcut: false };
}

window.mail.on(async ({ type, payload }) => {
  if (type === 'updated') scheduleRefresh();
  if (type === 'calendar') calendar.reload();
  // Rukoo Voice and its meetings (main.js voice block).
  if (type === 'meeting') meeting.onEvent(payload);
  // Team chat (workspaces/index.js, contract 4.5). A click on a chat notification comes as kind 'open': Chat opens at
  // that conversation and message (contract 5.7).
  if (type === 'chat' && payload && typeof payload === 'object') {
    if (payload.kind === 'open') openChatNotice(payload);
    else chat.onEvent(payload);
  }
  // A reminder or a booking notification was clicked: the calendar opens on that event or request, or on the day
  // when the notification names only its start.
  if (type === 'calendar-open' && payload && S.data && S.data.accounts.length && modeShown('calendar')) {
    setMode('calendar');
    if (typeof payload.request === 'string') calendar.openRequest(payload.request);
    else if (typeof payload.id === 'string') calendar.openEvent(payload.id, Number.isFinite(payload.start) ? payload.start : undefined);
    else if (Number.isFinite(payload.start)) calendar.openDay(payload.start);
  }
  // The booking page's state: requests and booked events on the grid, its notices above it, the link for the composer.
  // Its notices come translated from main, so a language change asks for them again.
  if (type === 'booking') applyBooking(payload);
  // An .ics file opened with Rukoo, or an .ics attachment: its card.
  if (type === 'invite-file') takeInviteFiles();
  // An email link opened with Rukoo while Mail is hidden (main.js offerHiddenMode).
  if (type === 'mode-off') takeModeOff();
  // Set up email in a compose window without an account (main.js composeSetup).
  if (type === 'mail-setup') takeMailSetup();
  if (type === 'language') api('bookingState').then(applyBooking).catch(() => {});
  if (type === 'categories') {
    S.categories = payload;
    setCategories(payload);
    renderSidebar();
    renderList();
  }
  if (type === 'categories-progress') setActivity(payload);
  if (type === 'updates') {
    S.updates = payload;
    renderSidebar();
  }
  if (type === 'language') await refresh();
  if (type === 'badge') drawBadge(payload);
  if (type === 'toast') toast(payload);
  // A mode's news while the window has focus, such as booking news for Calendar (main.js showBookingNotification):
  // tagged with its mode, so turning that mode off takes it down.
  if (type === 'mode-toast' && payload && modeShown(payload.mode)) toast(String(payload.body || ''), { tag: `mode:${payload.mode}` });
  // A chat alert while the window has focus, and the alert taken back (main.js showChatNotification). Its id starts
  // with chat:, which turning Chat off takes down (modesChanged). Its Open goes where a click on the notification
  // would, such as a reply's thread.
  if (type === 'chat-toast' && payload && modeShown('chat')) toast(payload.body, { tag: payload.id, action: chatToastAction(payload.open) });
  if (type === 'chat-toast-hide') dropTaggedToast(payload);
  // Undo send (main.js): an email waits after Send, Don't quit kept emails waiting, or the server refused one that
  // waited and its editor opens again.
  if (type === 'send-queued' && payload && typeof payload.id === 'string') offerUndoSend(payload);
  if (type === 'send-done' && payload) waitedMailSent(payload);
  if (type === 'send-paused') takeUndoNotices();
  if (type === 'send-failed') takeSendFailures();
  // A paired phone fetched the accounts and settings: said wherever the user is, since it sends secrets.
  if (type === 'agent' && payload && payload.kind === 'phone' && payload.event === 'exported') {
    toast(t('settings.phone.exported', { name: (payload.pairing && payload.pairing.name) || '' }), 6000);
  }
  if (type === 'theme') {
    applyTheme(S.data?.settings.theme);
    if (S.message) renderReader();
    S.composer?.retheme(S.data);
  }
  if (type === 'open-message') await openNotified(payload);
  if (type === 'new-mail') await onNewMail(payload);
});

onSystemThemeChange(() => {
  applyTheme(S.data?.settings.theme);
  if (S.message) renderReader();
  S.composer?.retheme(S.data);
});

// Back online: a signed-out GET /v1/info that failed at start goes again, so Chat and the setup page's team chat show.
window.addEventListener('online', () => api('chatRetryInfo').catch(() => {}));

// Closing the window with unsaved text in the editor: keep it open and ask first. Main hears the outcome, because
// a quit waits for it. A busy editor answers without asking, or with the question that is already open.
window.addEventListener('beforeunload', (e) => {
  const editor = S.composer;
  if (!editor || (!editor.isDirty() && !editor.isBusy())) return;
  e.preventDefault();
  e.returnValue = false;
  setTimeout(() => editor.close().then((done) => api('unloadAnswer', done)).catch(() => {}), 0);
});

// Scrollbars show while scrolling and fade after.
const scrolling = new WeakMap();
document.addEventListener(
  'scroll',
  (e) => {
    const el = e.target;
    if (!(el instanceof Element)) return;
    el.classList.add('is-scrolling');
    clearTimeout(scrolling.get(el));
    scrolling.set(el, setTimeout(() => {
      el.classList.remove('is-scrolling');
      scrolling.delete(el);
    }, 900));
  },
  true
);

// "What's new": after "Sort my inbox" the inbox shows its categories, and with Jev on, what Jev is doing.
function showWhatsNew() {
  return openWhatsNew().then(async (done) => {
    if (!done) return done;
    await refresh();
    if (S.categories && S.categories.enabled && S.categories.jev.on && !sortPanelOpen()) toggleSortPanel();
    return done;
  });
}

// An email from Jev's last decisions: the inbox, in the category it went to, with the email open. With Mail off the
// email stays as it is, unread too, until the notice's Turn on.
async function openSorted(id, category) {
  if (!modeShown('mail')) return offerMail(id, (now) => openSorted(now, category));
  const accountId = decodeURIComponent(String(id).split(':')[0]);
  if (S.scope !== 'all' && S.scope !== accountId) S.scope = S.data.accounts.length > 1 ? 'all' : accountId;
  if (prefs.mode !== 'mail') setMode('mail');
  S.view = 'inbox';
  S.folder = null;
  S.category = S.categories && S.categories.categories.some((c) => c.id === category) ? category : null;
  S.query = '';
  S.filter = 'all';
  S.checked.clear();
  S.picking = false;
  if (!S.composer && ((S.selectedId && S.selectedId !== id) || S.dropped)) closeReader();
  S.dropped = null;
  await refresh();
  // Mail turned off while the list loaded: the email stays as it is, and the notice offers it again.
  if (!(await stillShown('mail'))) return offerMail(id, (now) => openSorted(now, category));
  if (S.list.some((m) => m.id === id)) openMessage(id);
}

initSortActivity({ settings: () => openSettings(ctx, { view: 'categories' }), open: (id, category) => openSorted(id, category) });

// The notice for a team chat invitation that waits while Chat is hidden showed already in this window.
let joinNoticeShown = false;

// Context shared with the settings and setup pages and the chat panel.
export const ctx = {
  S,
  refresh,
  account,
  openMessage,
  closeReader,
  compose,
  // An email in the list, or the open one; the chat panel adds dragged emails by id.
  messageById: (id) => byId(id),
  openSetup: (opts) => openSetup(ctx, opts),
  openWhatsNew: () => showWhatsNew(),
  // view: open straight on one page, such as 'agents', or an account's 'server' page with { id }.
  openSettings: (view, opts = {}) => openSettings(ctx, { view, ...opts }),
  renderSidebar: () => renderSidebar(),
  revealAgent: () => setAgentOpen(true),
  closeAgent: () => setAgentOpen(false),
  agentOpen: () => Boolean(prefs.agentOpen),
  agentOverlay: () => Boolean(prefs.agentOpen) && OVERLAY_QUERY.matches,
  agentNews: (tone, more) => setAgentNews(tone, more),
  agentPresence: (agent) => setAgentPresence(agent),
  agentBusy: (busy) => setAgentBusy(busy),
  // For settings that change how mail is drawn: the open mail and the editor's quote.
  redrawMail: () => {
    if (S.message) renderReader();
    S.composer?.retheme(S.data);
  },
  // In calendar mode the chat panel leaves out the email that stays open behind the calendar.
  calendarMode: () => calendarMode(),
  // Rukoo Voice's meetings (meeting.js): the chat panel follows the one on screen in meeting mode, and a calendar
  // card records an event.
  meetingMode: () => meetingMode(),
  currentMeeting: () => (meetingMode() ? meeting.current() : null),
  openMeeting: (id) => openMeeting(id),
  voiceState: () => meeting.voiceState(),
  recordMeeting: (opts) => meeting.record(opts),
  // The arrow beside a card's Record: what Voice records of the screen. opts: {onPick(screen)} or {title, eventId}.
  recordMeetingMenu: (anchor, opts) => meeting.recordMenu(anchor, opts),
  openCalendarEvent: (id, start) => openCalendarEvent(id, start),
  agentSync: () => agentViewChanged(),
  // Team chat (chat.js): whether it is on screen, its badge on the Chat tab in every mode, and whether it is there.
  chatMode: () => chatMode(),
  renderModeSwitch: () => renderModeSwitch(),
  chatAvailability: () => chatAvailability(),
  windowRuns: () => windowRuns(),
  // A pending join (chat.js maybeTakeJoin): Chat opens for its Join dialog, from whatever mode the window is in. With
  // Chat hidden the join waits, and the window says why once; Turn on brings the dialog.
  showChatForJoin: () => {
    if (!windowRuns() || !chat.available() || chatMode()) return;
    if (modeShown('chat')) return setMode('chat');
    if (!joinNoticeShown) {
      joinNoticeShown = true;
      modeOffNotice('chat');
    }
  },
  // The setup page's way in to team chat (setup.js): whether to offer it, the server's host, and Chat after it. Not
  // while Chat is turned off, unless it is the mode that stays for want of a mail account (modes.js).
  chatOffer: () => chat.known() && chat.available() && !chat.signedIn() && modeShown('chat'),
  // Settings > General > Tabs (modes.js): whether a mode shows, and what the chat panel does with a click that needs
  // one, such as an email source: now, or after the notice's Turn on. what: the notice's wording.
  modeShown: (mode) => modeShown(mode),
  whenModeShown: (mode, run, what) => whenModeShown(mode, run, what),
  // After an await: whether the mode still shows (stillShown), and the notice when it doesn't, whose Turn on runs run.
  stillShown: (mode) => stillShown(mode),
  modeOffNotice: (mode, opts) => modeOffNotice(mode, opts),
  // An email kept while Mail is off by what can't point at another email, and its id at Turn on (offerMail).
  mailIdentity: (id) => api('mailIdentity', id).catch(() => null),
  resolveMail: (ident) => resolveMail(ident),
  // The setup page's way to Settings when it is the first-run one for a profile that has settings worth reaching: a
  // Rukoo account, or tabs turned off.
  settingsFromSetup: () => Boolean(S.data && (hiddenModes().length || (chat.known() && chat.signedIn()))),
  chatHost: () => chat.host(),
  enterChat: () => enterChat(),
  // The setup wizard's end (setup.js finish): the window opens on the first tab chosen, when it shows.
  showMode: (mode) => setMode(mode),
  // Chat's signed-out state: the same steps, on the setup page opened straight on them.
  openChatSetup: (step = 'link') => openSetup(ctx, { chat: step })
};

calendar.init(ctx);
meeting.init(ctx);
chat.init(ctx);
api('bookingState').then(applyBooking).catch(() => {});
refresh().catch((err) => toast(err.message, 6000));
