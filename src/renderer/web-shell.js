import { setLanguage, localize, languages, t } from './i18n.js';
import { watchErrors } from './diag.js';
import { api, esc, $, toast, dropTaggedToast, applyTheme, onSystemThemeChange, dialog, choiceDialog, confirmDialog, menuOpen, closeMenu } from './ui.js';
import { icons } from './icons.js';
import { DISMISSED_KEY, noticeHtml, platformOf, dismissed as appsWereDismissed, dismiss as dismissApps } from './web-apps.js';

watchErrors();
const S = { data: { accounts: [], settings: {} } };
async function loadState() {
  const state = await api('state');
  S.data = { ...state, accounts: [], settings: state && state.settings ? state.settings : {} };
  return S.data;
}
function attempt(fn, fallback) { try { return fn(); } catch (_) { return fallback; } }
let oldBrowser = false;
try { await loadState(); } catch (err) { oldBrowser = err.code === 'browser_old'; if (!oldBrowser) toast(err.message, 8000); }
document.body.classList.toggle('web-old', oldBrowser);
if (S.data.settings.language || !oldBrowser) setLanguage(S.data.settings.language);
applyTheme(S.data.settings.theme);
let drawnLanguage = S.data.settings.language;
const chat = await import('./chat.js');
const { accountPages, ACCOUNT_VIEWS } = await import('./rukoo-account.js');
const root = document.documentElement;
const BASE_TITLE = document.title || 'Rukoo';
const SIDEBAR_W = 236, RAIL_W = 60;
const RAIL = matchMedia('(max-width: 1099.98px)');
const PHONE = matchMedia('(max-width: 700px)');
const GESTURE_MS = 4000;
const LAYOUT = 'rukoo.web.layout';
const prefs = { collapsed: attempt(() => Boolean(JSON.parse(localStorage.getItem(LAYOUT) || '{}')?.collapsed), false) };
const savePrefs = () => attempt(() => localStorage.setItem(LAYOUT, JSON.stringify(prefs)));
const app = $('#app');
app.innerHTML = `<div class="web-apps-slot" hidden></div> <div class="shell web-shell">
    <aside class="sidebar" data-i18n-aria-label="chat.sidebar.label" aria-label="${esc(t('chat.sidebar.label'))}"><div class="sidebar-main"></div></aside> <div class="workspace">
      <section class="chat" data-i18n-aria-label="chat.view.label" aria-label="${esc(t('chat.view.label'))}" data-thread="closed"></section>
      <section class="web-gate" data-i18n-aria-label="chat.view.label" aria-label="${esc(t('chat.view.label'))}" hidden></section> </div> </div>`;
const shell = $('.shell', app);
const gateEl = $('.web-gate', app);
$('.titlebar').insertAdjacentHTML('afterbegin', `<button type="button" class="web-back" data-web="back" data-i18n-title="chat.web.backTitle" title="${esc(t('chat.web.backTitle'))}" data-i18n-aria-label="chat.web.backTitle" aria-label="${esc(t('chat.web.backTitle'))}">${icons.back}<span data-i18n="common.actions.back">${esc(t('common.actions.back'))}</span></button>`);
$('.titlebar-actions').innerHTML = `<button type="button" class="icon-btn web-bar-settings" data-web="settings" data-i18n-title="settings.title.short" title="${esc(t('settings.title.short'))}" data-i18n-aria-label="settings.title.short" aria-label="${esc(t('settings.title.short'))}">${icons.settings}</button>`;
$('.titlebar').addEventListener('click', (e) => {
  const web = e.target.closest('[data-web]')?.dataset.web;
  if (web === 'back') showList();
  if (web === 'settings') openPanel();
});
const server = { info: 'loading', host: location.host };
// As rukoo-account.js chatIn() and main's isAvailable() decide it (contract 3.1).
const chatIn = (info) => Boolean(info && Array.isArray(info.features) && info.features.includes('workspaces-v1') && info.workspace && Array.isArray(info.workspace.versions) && info.workspace.versions.includes(1));
const hostOf = (url) => attempt(() => new URL(url).host, '');
async function checkServer() {
  server.info = 'loading';
  update();
  const status = await api('accountStatus').catch(() => null);
  if (status && status.server) server.host = hostOf(status.server) || server.host;
  try { server.info = chatIn(await api('accountServerInfo')) ? 'on' : 'off'; } catch (_) { server.info = 'unreachable'; }
  update();
}
window.addEventListener('online', () => { if (server.info === 'unreachable') checkServer(); });
const signedIn = () => Boolean(chat.CH.state && chat.CH.state.signedIn);
const host = () => (chat.CH.state && chat.CH.state.host) || server.host;
const engineFailed = () => chat.known() && (!chat.CH.state || chat.CH.state.engineFailed === true);
function gateKind() {
  if (oldBrowser) return 'old';
  if (chat.available()) return null;
  if (engineFailed()) return 'failed';
  if (server.info === 'off' || server.info === 'unreachable') return server.info;
  return 'loading';
}
let gateDrawn = null;
function drawGate(kind) {
  const key = `${kind}|${drawnLanguage}|${host()}|${signedIn()}`;
  if (key === gateDrawn) return;
  gateDrawn = key;
  const box = (icon, title, body, actions) => `<div class="ch-empty">${icons[icon]} <h2 class="ch-empty-title">${esc(title)}</h2><p class="ch-empty-body">${esc(body)}</p>
      <div class="ch-empty-actions">${actions.map((a) => `<button type="button" class="btn ${a.primary ? 'primary' : 'secondary'}" data-gate="${a.id}">${esc(a.label)}</button>`).join('')}</div>
    </div>`;
  const settings = () => ({ id: 'settings', label: t('chat.web.settings') });
  if (kind === 'loading') gateEl.innerHTML = `<div class="ch-empty is-busy" aria-busy="true" aria-label="${esc(t('chat.empty.loading'))}"><span class="spinner"></span></div>`;
  else if (kind === 'off') gateEl.innerHTML = box('chat', t('chat.web.offTitle'), t('chat.web.offBody', { host: host() }), signedIn() ? [{ id: 'sign-out', label: t('chat.web.signOut') }, settings()] : [settings()]);
  else if (kind === 'unreachable') gateEl.innerHTML = box('warning', t('chat.web.unreachableTitle', { host: host() }), t('chat.web.unreachableBody'), [settings(), { id: 'retry', label: t('chat.web.tryAgain'), primary: true }]);
  else if (kind === 'old') gateEl.innerHTML = box('warning', t('chat.web.oldTitle'), t('chat.web.oldBody'), []);
  else gateEl.innerHTML = box('warning', t('chat.empty.storageTitle'), t('chat.empty.webStorageBody'), [settings(), { id: 'reload', label: t('chat.web.reload'), primary: true }]);
}
gateEl.addEventListener('click', async (e) => {
  const gate = e.target.closest('[data-gate]')?.dataset.gate;
  if (gate === 'settings') return openPanel();
  if (gate === 'retry') return checkServer();
  if (gate === 'reload') return location.reload();
  if (gate !== 'sign-out') return;
  let status;
  try { status = await api('accountStatus'); } catch (err) { return toast(err.message, 6000); }
  if (!status.signedIn) return;
  if (!(await confirmDialog(t('settings.rukoo.signOut'), t('settings.rukoo.webSignOutHelp'), t('settings.rukoo.signOut')))) return;
  try { await api('accountSignOut', { email: status.email }); toast(t('settings.rukoo.signedOut')); } catch (err) { toast(err.message, 6000); }
  return checkServer();
});
function gateStatus(kind) {
  if (kind === 'off') return { cls: '', text: t('chat.web.statusOff'), title: t('chat.web.offBody', { host: host() }) };
  if (kind === 'unreachable') return { cls: '', text: t('chat.status.offline'), title: t('chat.errors.network', { host: host() }) };
  if (kind === 'failed') return { cls: 'error', text: t('chat.web.statusFailed'), title: t('chat.empty.webStorageBody') };
  if (kind === 'old') return { cls: 'error', text: t('chat.web.statusFailed'), title: t('chat.web.oldBody') };
  return { cls: 'busy', text: t('chat.status.connecting'), title: '' };
}
const pane = { show: 'list', gesture: 0, ws: null, open: null, preview: null };
let panel = null;
const railForced = () => RAIL.matches && !PHONE.matches;
const collapsed = () => !PHONE.matches && (RAIL.matches || prefs.collapsed);
const listUsable = () => chat.available() && signedIn() && Boolean(chat.CH.ws) && !chat.CH.gone;
function layout() {
  const phone = PHONE.matches;
  const rail = collapsed();
  shell.classList.toggle('collapsed', rail);
  document.body.classList.toggle('collapsed-sidebar', rail);
  for (const el of [shell, document.body]) el.classList.toggle('web-phone', phone);
  root.style.setProperty('--sidebar-w', `${rail ? RAIL_W : SIDEBAR_W}px`);
  const which = !phone ? '' : listUsable() ? pane.show : 'main';
  shell.dataset.pane = which;
  document.body.dataset.webPane = which;
  document.body.classList.toggle('web-can-back', phone && listUsable() && pane.show === 'main');
  syncHistory();
  placeToast();
}
let parked = false;
function park() { if (parked || !PHONE.matches || pane.show !== 'list' || !chat.CH.openId) return; parked = true; api('chatClose').catch(() => {}); }
function showMain() { parked = false; if (PHONE.matches) pane.show = 'main'; layout(); }
function showList() { pane.show = 'list'; layout(); park(); }
for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, (e) => e.isTrusted && (pane.gesture = Date.now()), true);
const layers = [];
let traversing = false, traverseTimer = null, closing = false;
const depthOf = (state) => (state && state.rukooWeb && Number.isSafeInteger(state.depth) && state.depth > 0 ? state.depth : 0);
const threadShows = () => Boolean(shell.querySelector('.chat[data-thread="open"]'));
function wantedLayers() {
  const out = [];
  const phone = PHONE.matches;
  if (phone && listUsable() && pane.show === 'main') out.push('conversation', ...(threadShows() ? ['thread'] : []));
  for (let i = panel ? panel.depth() : 0; i > 0; i--) out.push('settings');
  if (phone) for (let i = document.querySelectorAll('.scrim').length; i > 0; i--) out.push('dialog');
  if (phone && menuOpen()) out.push('menu');
  return out;
}
function goBy(delta) {
  traversing = true;
  clearTimeout(traverseTimer);
  traverseTimer = setTimeout(() => { traversing = false; syncHistory(); }, 1000);
  history.go(delta);
}
function syncHistory() {
  if (traversing || closing) return;
  const want = wantedLayers();
  let same = 0;
  while (same < layers.length && layers[same] === want[same]) same++;
  if (same < layers.length) return goBy(-layers.splice(same).length);
  for (const layer of want.slice(same)) history.pushState({ rukooWeb: layer, depth: layers.push(layer) }, '');
}
function closeLayer(layer) {
  if (layer === 'menu') closeMenu({ refocus: true });
  else if (layer === 'dialog') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  else if (layer === 'settings') panel?.back();
  else if (layer === 'thread') shell.querySelector('.chat[data-thread="open"] .ch-thread-back')?.click(); else if (layer === 'conversation') showList();
}
window.addEventListener('popstate', (e) => {
  traversing = false;
  clearTimeout(traverseTimer);
  const depth = depthOf(e.state);
  if (depth > layers.length) return goBy(layers.length - depth);
  if (depth < layers.length) {
    const gone = layers.splice(depth).reverse();
    closing = true;
    try { for (const layer of gone) closeLayer(layer); } finally { closing = false; }
  }
  syncHistory();
});
if (depthOf(history.state) > 0) goBy(-depthOf(history.state));
const layerWatch = new MutationObserver(() => { syncHistory(); placeToast(); });
layerWatch.observe($('.chat', shell), { attributes: true, attributeFilter: ['data-thread'] });
layerWatch.observe(document.body, { childList: true });
const TOAST_GAP = 8, toastEl = $('#toast');
const composerSize = new ResizeObserver(() => placeToast());
const watchedComposers = new Set();
function bottomBar() {
  if (!PHONE.matches || panel) return null;
  const shown = (el) => (el && el.getClientRects().length && el.offsetHeight ? el : null);
  if (shell.dataset.pane === 'list') return shown(shell.querySelector('.sidebar-foot'));
  if (shell.dataset.pane !== 'main' || gateEl.hidden === false) return null;
  const el = shell.querySelector(threadShows() ? '.ch-thread:not([hidden]) .ch-thread-compose' : '.ch-main > .ch-compose');
  if (el && !watchedComposers.has(el)) { watchedComposers.add(el); composerSize.observe(el); }
  return shown(el);
}
function placeToast() {
  const bar = bottomBar();
  const lift = bar ? Math.ceil(document.documentElement.clientHeight - bar.getBoundingClientRect().top) : 0;
  if (lift > 0) root.style.setProperty('--web-toast-bottom', `${lift + TOAST_GAP}px`); else root.style.removeProperty('--web-toast-bottom');
}
window.addEventListener('resize', () => placeToast());
window.visualViewport?.addEventListener('resize', () => placeToast());
if (toastEl) new MutationObserver(() => toastEl.classList.contains('show') && placeToast()).observe(toastEl, { attributes: true, attributeFilter: ['class'] });
function followRoom() {
  const { ws, openId, preview } = chat.CH;
  const previewId = preview ? preview.id : null;
  const replaced = (openId && openId !== pane.open) || (previewId && previewId !== pane.preview);
  const sameWs = ws === pane.ws;
  Object.assign(pane, { ws, open: openId, preview: previewId });
  if (replaced && sameWs && Date.now() - pane.gesture < GESTURE_MS) showMain();
}
for (const query of [RAIL, PHONE]) query.addEventListener('change', () => { layout(); renderSidebar(); });
PHONE.addEventListener('change', () => {
  if (PHONE.matches) return park();
  if (!parked && chat.CH.openId) return;
  parked = false;
  if (chat.available()) chat.show();
});
const appsSlot = $('.web-apps-slot', app);
const appsStorage = attempt(() => window.localStorage, null);
let appsClosed = appsWereDismissed(appsStorage);
let appsDrawn = null;
function renderApps() {
  syncTyping();
  const show = !appsClosed && !gateKind() && signedIn();
  if (show && (!appsDrawn || appsDrawn.language !== drawnLanguage)) {
    appsSlot.innerHTML = noticeHtml({ t, esc, icons, platform: platformOf(navigator) });
    appsDrawn = { language: drawnLanguage };
  }
  if (appsSlot.hidden === !show) return;
  appsSlot.hidden = !show;
  placeToast();
}
function closeApps(byKeyboard = false) {
  appsClosed = true;
  const had = appsSlot.contains(document.activeElement);
  renderApps();
  const shown = (el) => el.offsetParent !== null && !el.closest('[inert]');
  if (had && byKeyboard) ([...shell.querySelectorAll('.chat .ch-input')].find(shown) || [...shell.querySelectorAll('.sidebar button')].find(shown))?.focus({ preventScroll: true });
}
appsSlot.addEventListener('click', (e) => { if (!e.target.closest('[data-web-apps="dismiss"]')) return; dismissApps(appsStorage); closeApps(e.detail === 0); });
window.addEventListener('storage', (e) => { if (e.key === DISMISSED_KEY && appsWereDismissed(appsStorage)) closeApps(); });
const typingIn = (el) => Boolean(el && el.closest && el.closest('.workspace .ch-input'));
function syncTyping(el = document.activeElement) { document.body.classList.toggle('web-typing', typingIn(el)); }
document.addEventListener('focusin', (e) => syncTyping(e.target));
document.addEventListener('focusout', (e) => syncTyping(e.relatedTarget));
function sidebarFoot(kind) {
  const status = kind ? gateStatus(kind) : chat.footStatus();
  const collapse = railForced() ? '' : `<button class="icon-btn web-foot-collapse" data-action="collapse" title="${esc(collapsed() ? t('mailbox.sidebar.expand') : t('mailbox.sidebar.collapse'))}">${icons.panelLeft}</button>`;
  return `<div class="sidebar-foot">
      <button class="sync-status ${status.cls}" data-action="sync" title="${esc(status.title)}"><span class="dot"></span><span class="t">${esc(status.text)}</span></button>
      <button class="icon-btn web-foot-settings" data-action="settings" data-i18n-title="settings.title.short" title="${esc(t('settings.title.short'))}">${icons.settings}</button> ${collapse} </div>`;
}
function renderSidebar() {
  const main = $('.sidebar-main', shell);
  if (!main) return;
  const kind = gateKind();
  showGate(kind);
  renderApps();
  main.innerHTML = (kind ? '<div class="ch-side-fill" aria-hidden="true"></div>' : chat.sidebarHtml()) + sidebarFoot(kind);
  followRoom();
  layout();
  updateBadge();
}
shell.querySelector('.sidebar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (chat.available() && chat.sidebarClick(b, e)) return void (b.dataset.chOpen && showMain());
  const action = b.dataset.action;
  if (action === 'settings') return openPanel();
  if (action === 'sync') {
    if (chat.available()) return chat.reconnect();
    if (engineFailed()) return location.reload();
    return server.info === 'unreachable' ? checkServer() : openPanel('rukoo');
  }
  if (action === 'collapse') { prefs.collapsed = !collapsed(); savePrefs(); renderSidebar(); }
});
function showGate(kind) {
  shell.classList.toggle('chat-mode', !kind);
  document.body.classList.toggle('chat-mode', !kind);
  gateEl.hidden = !kind;
  if (kind) drawGate(kind); else gateDrawn = null;
}
let shownAvailable = null;
function update() {
  renderSidebar();
  if (shownAvailable === chat.available()) return;
  shownAvailable = chat.available();
  if (panel && panel.view() === 'main') panel.render();
}
function updateBadge() { // chat.modeBadge() (contract 3.10) in the title while the tab is away, when the bridge leaves alerts to the title.
  const away = document.visibilityState === 'hidden' || !document.hasFocus();
  const b = away ? chat.modeBadge() : null;
  const title = b && b.count ? `(${b.text}) ${BASE_TITLE}` : b && b.dot ? `• ${BASE_TITLE}` : BASE_TITLE;
  if (document.title !== title) document.title = title;
}
document.addEventListener('visibilitychange', updateBadge);
window.addEventListener('focus', updateBadge);
window.addEventListener('blur', updateBadge);
const dragsFiles = (e) => Boolean(e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files'));
for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => {
  if (!dragsFiles(e) || e.defaultPrevented) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'none';
});
const THEMES = () => [{ value: 'system', label: t('settings.theme.system') }, { value: 'light', label: t('settings.theme.light') }, { value: 'dark', label: t('settings.theme.dark') }];
function promptDialog(title, value = '', { placeholder = '' } = {}) {
  return dialog({
    title,
    buttons: [{ label: t('common.actions.cancel'), value: null }, { label: t('common.actions.save'), value: (scrim) => scrim.querySelector('.form-input').value }],
    render: (body) => (body.innerHTML = `<div class="form" style="padding:0"><input class="form-input" type="text" value="${esc(value)}" placeholder="${esc(placeholder)}"/></div>`)
  });
}
function openPanel(view = null) {
  if (panel) return void (view && view !== panel.view() && panel.go(view));
  panel = settingsPanel(view);
  syncHistory();
  placeToast();
}
function settingsPanel(start) {
  const page = document.createElement('div');
  page.className = 'page settings web-settings';
  $('#overlays').appendChild(page);
  const stack = start ? ['main', start] : ['main'];
  const view = () => stack[stack.length - 1];
  const close = () => {
    if (!page.isConnected) return;
    page.remove();
    document.removeEventListener('keydown', onKey, true);
    unsubscribe();
    panel = null;
    document.dispatchEvent(new Event('rukoo:settings-closed'));
    (document.activeElement === document.body ? $('.web-foot-settings') : null)?.focus({ preventScroll: true });
    syncHistory();
    placeToast();
  };
  const back = () => {
    if (stack.length <= 1) return close();
    stack.pop();
    render();
    syncHistory();
  };
  const go = (name) => { stack.push(name); render(); syncHistory(); };
  const onKey = (e) => { if (e.key !== 'Escape' || document.querySelector('.scrim') || menuOpen()) return; e.stopPropagation(); back(); };
  document.addEventListener('keydown', onKey, true);
  const unsubscribe = window.mail.on(({ type, payload }) => { if (type === 'account') account.onStatus(payload); });
  const row = ({ title, desc, value, action, toggle, cls = '', lead = '' }) => `
    <button class="row ${cls}" ${action ? `data-a="${action}"` : ''}${toggle !== undefined ? ` role="switch" aria-checked="${Boolean(toggle)}"` : ''}> ${lead}
      <div class="text"><div class="title ${cls.includes('danger') ? 'danger' : ''}">${title}</div>
      ${desc ? `<div class="desc">${desc}</div>` : ''}${value ? `<div class="value">${value}</div>` : ''}</div>
      ${toggle !== undefined ? `<span class="switch ${toggle ? 'on' : ''}" aria-hidden="true"></span>` : ''} </button>`;
  const account = accountPages({ row, go, back: () => close(), close: () => close(), showChat: () => {}, rerender: () => render(), current: view, promptDialog });
  let notify = { supported: false, permission: 'unsupported' };
  function notificationRows(s) {
    if (!chat.available()) return '';
    const on = s.chatNotifications !== false;
    const permission = notify.permission;
    let desc = t('settings.general.chatNotificationsHelp');
    if (permission === 'unsupported') desc = t('settings.web.notificationsUnsupported');
    else if (permission === 'denied' && on) desc = t('settings.web.notificationsBlocked');
    const allow = on && permission === 'default' ? row({ title: esc(t('settings.web.notificationsAllow')), desc: esc(t('settings.web.notificationsAllowHelp')), action: 'notify-allow' }) : '';
    return row({ title: esc(t('settings.general.chatNotifications')), desc: esc(desc), action: 'toggle:chatNotifications', toggle: on }) + allow;
  }
  function mainPage() {
    const s = S.data.settings;
    const language = languages.find((l) => l.code === s.language)?.name || languages[0].name;
    const theme = THEMES().find((x) => x.value === (s.theme || 'system'))?.label || '';
    return `
      <div class="settings-group-title">${esc(t('settings.web.groupAccount'))}</div> <div class="card">${account.rowHtml()}</div>
      <div class="settings-group-title">${esc(t('settings.groups.general'))}</div> <div class="card">
        ${row({ title: esc(t('settings.general.language')), desc: esc(t('settings.general.languageHelp')), value: esc(language), action: 'language' })}
        ${row({ title: esc(t('settings.general.theme')), value: esc(theme), action: 'theme' })} ${notificationRows(s)} </div>`;
  }
  async function render() {
    const name = view();
    await account.prepare(name);
    if (name === 'main') notify = await api('notificationState').catch(() => ({ supported: false, permission: 'unsupported' }));
    if (!page.isConnected || view() !== name) return;
    let title = t('settings.title.short'), body = '';
    if (name === 'main') body = mainPage(); else if (ACCOUNT_VIEWS.includes(name)) ({ title, body } = account.view(name));
    const focused = page.contains(document.activeElement) ? document.activeElement.dataset.a : null;
    page.innerHTML = `
      <div class="page-bar"><button class="icon-btn" data-a="back" title="${esc(t('common.actions.back'))}" aria-label="${esc(t('common.actions.back'))}">${icons.back}</button><h1>${esc(title)}</h1></div>
      <div class="page-scroll"><div class="page-inner">${body}</div></div>`;
    if (focused) page.querySelector(`[data-a="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    account.fill(name);
  }
  const set = async (patch) => { try { await api('updateSettings', patch); } catch (err) { toast(err.message, 5000); } await settingsChanged(); };
  page.addEventListener('submit', (e) => { e.preventDefault(); if (String(e.target.dataset.form || '').startsWith('rukoo')) account.submit(e.target); });
  page.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    const s = S.data.settings;
    if (a === 'back') return back();
    if (a.startsWith('rukoo') && (await account.click(a))) return;
    if (a === 'language') {
      const value = await choiceDialog(t('settings.general.language'), languages.map((l) => ({ value: l.code, label: l.name })), s.language);
      if (value && value !== s.language) await set({ language: value });
    } else if (a === 'theme') {
      const value = await choiceDialog(t('settings.general.theme'), THEMES(), s.theme || 'system');
      if (value && value !== s.theme) await set({ theme: value });
    } else if (a === 'toggle:chatNotifications') {
      const on = s.chatNotifications === false;
      const asked = on && notify.permission === 'default' ? Notification.requestPermission().catch(() => {}) : null;
      await set({ chatNotifications: on });
      if (asked) await asked;
      return render();
    } else if (a === 'notify-allow') { if (notify.permission === 'default') await Notification.requestPermission().catch(() => {}); return render(); }
  });
  render();
  return { close, back, go, render, view, depth: () => stack.length, onStatus: (status) => account.onStatus(status) };
}
async function settingsChanged() {
  try { await loadState(); } catch (_) { return; }
  const s = S.data.settings;
  applyTheme(s.theme);
  if (s.language !== drawnLanguage) {
    drawnLanguage = s.language;
    setLanguage(s.language);
    localize();
    chat.relocalize();
    gateDrawn = null;
    update();
  }
  panel?.render();
}
function openChatNotice(target) {
  if (!chat.available()) return;
  panel?.close();
  chat.openConversation(target.ws, target.conversation, Number.isSafeInteger(target.seq) ? target.seq : null);
  pane.gesture = Date.now();
  showMain();
}
function chatToastAction(target) {
  if (!target || typeof target.ws !== 'string' || typeof target.conversation !== 'string') return undefined;
  return { label: t('chat.notify.open'), run: () => openChatNotice(target), shortcut: false };
}
window.mail.on(({ type, payload }) => {
  if (type === 'chat' && payload && typeof payload === 'object') { if (payload.kind === 'open') openChatNotice(payload); else chat.onEvent(payload); }
  if (type === 'chat-toast' && payload) toast(payload.body, { tag: payload.id, action: chatToastAction(payload.open) });
  if (type === 'chat-toast-hide') dropTaggedToast(payload);
  if (type === 'toast') toast(payload);
  if (type === 'language' || type === 'theme') settingsChanged();
});
onSystemThemeChange(() => applyTheme(S.data.settings.theme));
document.addEventListener('keydown', (e) => {
  if (menuOpen() || document.querySelector('.page, .scrim')) return;
  if (chat.available() && chat.onKey(e)) e.preventDefault();
});
const ctx = { S, openSettings: (view) => openPanel(view || null), chatMode: () => true, listOnly: () => PHONE.matches && pane.show === 'list', sidebarReady: () => Boolean($('.sidebar-main', shell)),
  renderSidebar: () => renderSidebar(), renderModeSwitch: () => updateBadge(), chatAvailability: () => update() };
layout();
chat.init(ctx);
chat.show();
update();
checkServer();
