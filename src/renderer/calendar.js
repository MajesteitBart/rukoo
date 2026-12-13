import { t, getLocale, shortcutLabel } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, $, $$, hhmm, avatar, toast, segmented, setSegmented, showMenu, closeMenu, dialog, KEEP_OPEN, runToastAction } from './ui.js';
import { h } from './dom.js';
import {
  DAY, UPCOMING_DAYS, NARROW, prefs, savePrefs, C, ctx, setContext, hooks, calSettings, setCalSettings, clockMinutes, startOfDay, setViewDate, addDays,
  monthStart, addMonths, shownDays, weekStart, dayIndex, minutes, fmt, cap, pad, dateValue, parseLocal, longDay, whenText, key, accounts, account,
  calendarOf, titleOf, calendarColor, eventColor, ownColor, isVisible, countsForAvailability, eventInput, events, byId, shownView, range, duration, fromNow
} from './calendar-shared.js';
import { newEvent, editEvent, removeEvent, openPop, closePop, followScroll, notifyGuests, seriesChoice } from './calendar-event.js';

const HOUR = 56;
const MIN_EVENT = 20;
const SNAP = 15;
const SLOP = 4;
const TOUCH_SLOP = 8;
const LONG_PRESS = 300;
const PANEL_W = 340;
const MONTH_HEAD = 26;
const MONTH_ROW = 22;
const px = (m) => (m * HOUR) / 60;
const PALETTE = [
  { value: '#ff5d73', get label() { return t('calendar.colors.red'); } }, { value: '#ff8a3d', get label() { return t('calendar.colors.orange'); } },
  { value: '#f5c542', get label() { return t('calendar.colors.yellow'); } }, { value: '#9fcf4a', get label() { return t('calendar.colors.lime'); } },
  { value: '#3fbf72', get label() { return t('calendar.colors.green'); } }, { value: '#2fd6c0', get label() { return t('calendar.colors.turquoise'); } },
  { value: '#5ec2ff', get label() { return t('calendar.colors.lightBlue'); } }, { value: '#4a7dff', get label() { return t('calendar.colors.blue'); } },
  { value: '#8a72f0', get label() { return t('calendar.colors.indigo'); } }, { value: '#c56cf0', get label() { return t('calendar.colors.purple'); } },
  { value: '#f06cb4', get label() { return t('calendar.colors.pink'); } }, { value: '#8a90a0', get label() { return t('calendar.colors.grey'); } }
];
hooks.reload = reload;
export { newEvent };
let loadTimer = null;
let loadSeq = 0;
const deferred = { load: false, render: false };
const defer = (what) => Boolean(C.drag) && (deferred[what] = true);
const saveView = (view) => { prefs.view = view; savePrefs(); };
export function reload(ms = 60) { if (!C.open) return; clearTimeout(loadTimer); loadTimer = setTimeout(load, ms); }
function loadRange() {
  const r = range();
  const m = miniRange(miniMonth());
  const [start, end] = [Math.min(r.start, m.start), Math.max(r.end, m.end)];
  return end - start <= 120 * DAY ? { start, end } : r;
}
async function load() {
  clearTimeout(loadTimer);
  if (defer('load')) return;
  const seq = ++loadSeq;
  try {
    const data = await api('calendarView', loadRange());
    if (seq !== loadSeq || !C.open || defer('load')) return;
    C.data = data;
    render();
    renderSide();
  } catch (err) { toast(err.message, 5000); }
}
export function init(context) { setContext(context); migrateVisible(); }
export function isOpen() { return C.open; }
function followToday() {
  const today = startOfDay(Date.now());
  if (today === C.today) return false;
  if (C.date === C.today) Object.assign(C, { date: today, mini: null, miniFocus: null });
  C.today = today;
  return true;
}
export function show() {
  Object.assign(C, { open: true, scroll: true });
  followToday();
  bind();
  if (!C.data) render();
  load();
  upgradeNotice();
}
export function hide() { C.open = false; abandonDrag(); closePop(); }
export function relocalize() {
  const el = $('.calendar');
  if (el) el.innerHTML = '';
  closePop();
  if (C.open) render();
}
export function syncAccounts() {
  return accounts().filter((a) => a.state !== 'reconnect').map((a) => ({ email: a.email, syncing: a.loading, error: a.state === 'error' && a.error ? a.error.message : null, lastSync: a.syncedAt }));
}
export async function syncNow() { // Sync now also fetches the booking page's news while the page is on (contracts k).
  toast(t('mailbox.sync.syncing'));
  const error = await api('calendarSync', null).then(() => null, (err) => err);
  if (C.booking?.status === 'on') api('bookingSync').catch(() => {});
  if (error) toast(error.message, 5000); else toast(t('mailbox.sync.done'));
}
async function migrateVisible() { // The eye toggles move once from localStorage to Settings (contracts d); until main keeps them, the next start retries.
  if (prefs.visibleMigrated || !Object.keys(prefs.visible || {}).length) return;
  try {
    const saved = (await api('state'))?.settings?.calendar;
    if (!saved || Object.keys(saved.visible || {}).length) return;
    setCalSettings(await api('calendarSettings', { visible: Object.fromEntries(Object.entries(prefs.visible).filter(([, v]) => typeof v === 'boolean')) }));
    prefs.visibleMigrated = true;
    savePrefs();
  } catch (_) {}
}
let upgradeChecked = false;
function upgradeNotice() {
  const s = ctx.S.data?.settings?.calendar;
  if (upgradeChecked || !s) return;
  upgradeChecked = true;
  if (!s.notify || s.notifiedUpgrade) return;
  const done = () => { setNotices('reminders', []); api('calendarSettings', { notifiedUpgrade: true }).then(setCalSettings).catch(() => {}); };
  const openSettings = () => { done(); ctx.openSettings('calendar'); };
  setNotices('reminders', [
    {
      id: 'remindersNew',
      tone: 'info',
      get title() { return t('calendar.notices.remindersTitle'); },
      get text() { return t('calendar.notices.remindersNew'); },
      actions: [
        { get label() { return t('calendar.notices.dismiss'); }, run: done },
        { get label() { return t('calendar.notices.openSettings'); }, primary: true, run: openSettings }
      ]
    }
  ]);
}
export async function openEvent(id, start) {
  if (typeof id !== 'string' || !id) return;
  closePop();
  if (C.search) Object.assign(C, { search: null, scroll: true });
  if (Number.isFinite(start)) {
    setViewDate(start);
    C.mini = null;
    const r = range('upcoming');
    if (prefs.view === 'upcoming' && (start < r.start || start >= r.end)) saveView('day');
  }
  if (!C.open) return;
  await load();
  let e = byId(id);
  if (!e) {
    e = await api('calendarEvent', id).catch(() => null);
    if (!e) return toast(t('calendar.nav.notFound'), 5000);
    if (C.data) C.data.events.push(e);
  }
  const anchor = $(`.calendar [data-ev="${CSS.escape(id)}"]`);
  anchor?.scrollIntoView({ block: 'nearest' });
  openPop(e, anchor || $('.calendar .cal-title'), { focus: true });
}
export function openDay(start) { if (Number.isFinite(start)) pickDay(start); }
export async function openRequest(bookingId) {
  const req = pendingRequests().find((r) => r.id === bookingId);
  if (req) {
    setViewDate(req.start);
    C.mini = null;
    if (prefs.view === 'upcoming') saveView('day');
    if (C.open) await load();
  }
  const anchor = $(`.calendar [data-request="${CSS.escape(String(bookingId))}"]`) || $('.calendar .cal-title');
  if (hooks.openRequest && anchor) hooks.openRequest(String(bookingId), anchor);
}
export function setHighlight(intervals) {
  C.highlight = Array.isArray(intervals) ? intervals.filter((i) => Array.isArray(i) && i[1] > i[0]) : null;
  if (C.open) render();
}
export function setNotices(source, list) {
  if (Array.isArray(list) && list.length) C.notices[String(source)] = list; else delete C.notices[String(source)];
  if (C.open) render();
}
export function setBooking(state) {
  C.booking = state && typeof state === 'object' ? state : null;
  if (C.open) render();
  if (ctx?.S?.data) renderSide();
}
export function requestCount() { return pendingRequests().length; }
function pendingRequests() {
  const list = C.booking && Array.isArray(C.booking.requests) ? C.booking.requests : [];
  return list.filter((r) => r && r.status === 'pending' && Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start);
}
const isBooked = (e) => // Booked through the page while it is on, for a booking it still has (contracts k); an older bookingId is a plain event.
  Boolean(e.bookingId && C.booking && C.booking.status === 'on' && Array.isArray(C.booking.bookings) && C.booking.bookings.some((b) => b && b.id === e.bookingId));
const bookingMark = (e) => (isBooked(e) ? `<span class="cal-mark" title="${esc(t('calendar.requests.booked'))}">${icons.booking}</span>` : '');
export function openPanel(name, { focus = false } = {}) {
  if (!hooks.panels[name]) return;
  if (C.panel && C.panel !== name) closePanel();
  C.panel = name;
  closePop();
  if ($('.calendar .cal-head')) mountPanel();
  render();
  if (focus) $('.calendar .cal-panel-body')?.querySelector('button, input, select, textarea, [tabindex="0"]')?.focus();
}
export function closePanel({ refocus = false } = {}) {
  if (!C.panel) return;
  const panel = hooks.panels[C.panel];
  C.panel = null;
  try { panel?.close(); } catch (err) { console.error(err); }
  const host = $('.calendar .cal-panel');
  if (host) Object.assign(host, { hidden: true, innerHTML: '' });
  C.highlight = null;
  render();
  if (refocus) $('.calendar [data-cal-panel]')?.focus();
}
function mountPanel() {
  const host = $('.calendar .cal-panel');
  const panel = C.panel && hooks.panels[C.panel];
  if (!host || !panel) return;
  host.hidden = false;
  host.innerHTML = `<div class="cal-panel-head"><h2>${esc(panel.title())}</h2>
    <button class="icon-btn sm" data-cal="panel-close" title="${esc(t('common.actions.close'))}">${icons.close}</button></div> <div class="cal-panel-body"></div>`;
  layoutPanel();
  try { panel.render(host.querySelector('.cal-panel-body')); } catch (err) { console.error(err); }
}
function layoutPanel() { const host = $('.calendar .cal-panel'); if (host && C.panel) host.classList.toggle('sheet', $('.calendar').clientWidth - PANEL_W < NARROW); }
function renderSide() { ctx.renderSidebar(); }
function keepSideFocus() {
  const el = document.activeElement;
  if (!el || !el.closest || !el.closest('.sidebar .sidebar-main')) return;
  let selector = null;
  if (el.closest('.cal-mini')) selector = el.dataset.mini ? `[data-mini="${el.dataset.mini}"]` : '.cal-mini [data-mini-day][tabindex="0"]';
  else if (el.dataset.calToggle) selector = `[data-cal-toggle="${CSS.escape(el.dataset.calToggle)}"]`;
  else if (el.dataset.calMenu) selector = `[data-cal-menu="${CSS.escape(el.dataset.calMenu)}"]`;
  if (!selector) return;
  queueMicrotask(() => {
    if (document.contains(el) || (document.activeElement && document.activeElement !== document.body)) return;
    $(`.sidebar ${selector}`)?.focus({ preventScroll: true });
  });
}
function calendarRowHtml(a, cal) {
  const on = isVisible(a.id, cal);
  const k = esc(key(a.id, cal.id));
  return `<div class="cal-side-row"><button class="nav-item cal-toggle" role="checkbox" aria-checked="${on}" data-cal-toggle="${k}" title="${esc(cal.name)}"><span class="ic"><span class="cal-check ${on ? 'on' : ''}" style="--c:${calendarColor(a.id, cal)}">${icons.check}</span></span><span class="label">${esc(cal.name)}</span></button><button class="icon-btn xs cal-side-more" data-cal-menu="${k}" aria-haspopup="menu" title="${esc(t('calendar.sidebar.options', { name: cal.name }))}">${icons.more}</button></div>`;
}
function accountSideHtml(a) {
  const head = `<div class="nav-section" title="${esc(a.email)}"><span>${esc(a.email)}</span></div>`;
  if (a.state !== 'reconnect') return head + a.calendars.map((cal) => calendarRowHtml(a, cal)).join('');
  return `${head}<button class="nav-item" data-cal-reconnect="${esc(a.id)}" title="${esc(t('calendar.connect.action'))}"><span class="ic">${icons.plus}</span><span class="label">${esc(t('calendar.connect.action'))}</span></button>`;
}
export function sidebarHtml() {
  keepSideFocus();
  return `<button class="btn compose-btn" data-cal="new" title="${esc(t('calendar.event.newShortcut'))}">${icons.calendarPlus}<span>${esc(t('calendar.event.new'))}</span><kbd class="side-kbd" aria-hidden="true">${esc(shortcutLabel('Ctrl+N'))}</kbd></button> ${sideMiniHtml()}
    <nav class="nav" aria-label="${esc(t('calendar.sidebar.calendars'))}">${accounts().map(accountSideHtml).join('')}</nav>`;
}
export function sidebarClick(btn) {
  if (btn.dataset.cal === 'new') newEvent();
  else if (btn.dataset.miniDay) pickDay(Number(btn.dataset.miniDay));
  else if (btn.dataset.mini) {
    C.mini = addMonths(miniMonth(), btn.dataset.mini === 'next' ? 1 : -1);
    C.miniFocus = null;
    drawSideMini(`[data-mini="${btn.dataset.mini}"]`);
    reload();
  } else if (btn.dataset.calMenu) calendarMenu(btn.dataset.calMenu, btn);
  else if (btn.dataset.calToggle) toggleCalendar(btn.dataset.calToggle); else if (btn.dataset.calReconnect) reconnect(btn.dataset.calReconnect); else return false;
  return true;
}
function calendarAt(k) { const [accountId, calendarId] = k.split('\n'); return [accountId, account(accountId)?.calendars.find((c) => c.id === calendarId)]; }
function toggleCalendar(k) {
  const [accountId, cal] = calendarAt(k);
  if (!cal) return;
  const on = !isVisible(accountId, cal);
  prefs.visible[k] = on;
  savePrefs();
  const saved = ctx.S.data?.settings?.calendar;
  if (saved && typeof saved === 'object') saved.visible = { ...(saved.visible || {}), [k]: on };
  api('calendarSettings', { visible: { [k]: on } }).then(setCalSettings).catch(() => {});
  closePop();
  render();
  renderSide();
}
async function reconnect(accountId) {
  if (!ctx.S.data.googleAvailable) return toast(t('errors.google.notConfigured'), 6000);
  toast(t('setup.google.waitToast'), 60000);
  try {
    await api('googleReauth', accountId);
    delete prefs.dismissed[accountId];
    savePrefs();
    toast(t('setup.google.signedIn'));
  } catch (err) { toast(err.message, 6000); }
  reload(0);
}
function calendarMenu(k, anchor, at = null) {
  const [accountId, cal] = calendarAt(k);
  if (!cal) return;
  const picked = /^#[0-9a-f]{6}$/i.test(calSettings().colors[k] || '');
  const color = calendarColor(accountId, cal).toLowerCase();
  const counts = countsForAvailability(accountId, cal);
  const button = anchor && anchor.dataset.calMenu ? anchor : null;
  button?.setAttribute('aria-expanded', 'true');
  const shared = cal.owned === false && !cal.primary;
  const items = [
    { heading: cal.name },
    { separator: true },
    { icon: `<span class="cal-dot" style="--c:${ownColor(accountId, cal)}"></span>`, label: t('calendar.colors.default'), disabled: !picked, action: () => saveCalendarSettings({ colors: { [k]: null } }, k) },
    { separator: true },
    { label: t('calendar.sidebar.availability'), sub: shared ? t('calendar.sidebar.availabilityShared') : undefined, checked: counts, action: () => saveCalendarSettings({ availability: { [k]: !counts } }, k) }
  ];
  showMenu(anchor, items, at ? { at } : { align: 'left' });
  const menu = $('.menu');
  if (!menu) return;
  if (shared) menu.querySelector('[role="menuitemcheckbox"]')?.classList.add('cal-menu-note');
  const swatches = h('div', {
    class: 'cal-swatches',
    role: 'group',
    'aria-label': t('calendar.colors.heading'),
    html: PALETTE.map((c) => `<button class="cal-swatch-btn" role="menuitemradio" aria-checked="${c.value === color}" data-color="${c.value}" style="--c:${c.value}" title="${esc(c.label)}" aria-label="${esc(c.label)}">${c.value === color ? icons.check : ''}</button>`).join('')
  });
  menu.querySelector('.menu-heading')?.after(swatches);
  placeMenu(menu, anchor, at);
  swatches.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-color]');
    if (!b) return;
    ev.stopPropagation();
    closeMenu();
    saveCalendarSettings({ colors: { [k]: b.dataset.color } }, k);
  });
  swatches.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    const all = [...swatches.querySelectorAll('button')];
    const i = all.indexOf(document.activeElement);
    if (i < 0) return;
    ev.preventDefault();
    all[(i + (ev.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length].focus();
  });
  (swatches.querySelector('[aria-checked="true"]') || swatches.querySelector('button'))?.focus();
  const observer = new MutationObserver(() => { if (document.contains(menu)) return; observer.disconnect(); button?.removeAttribute('aria-expanded'); });
  observer.observe(document.body, { childList: true });
}
function placeMenu(menu, anchor, at) {
  menu.classList.remove('scrolls');
  menu.style.maxHeight = '';
  const height = menu.offsetHeight;
  const room = window.innerHeight - 8;
  const r = at ? null : anchor.getBoundingClientRect();
  let top = at ? at.y : r.bottom + 4;
  let above = false;
  if (top + height > room) { const flipped = at ? at.y - height : r.top - height - 6; above = flipped >= 8; top = above ? flipped : Math.max(8, room - height); }
  menu.style.top = `${top}px`;
  menu.style.transformOrigin = `${above ? 'bottom' : 'top'} left`;
  if (top + height <= room) return;
  menu.style.maxHeight = `${room - top}px`;
  menu.classList.add('scrolls');
}
async function saveCalendarSettings(patch, k = null) {
  try { setCalSettings(await api('calendarSettings', patch)); } catch (err) { toast(err.message, 5000); return false; }
  render();
  renderSide();
  if (k && !document.activeElement?.closest?.('.calendar, .menu, .scrim')) $(`.sidebar [data-cal-toggle="${CSS.escape(k)}"]`)?.focus({ preventScroll: true });
  return true;
}
const miniMonth = () => C.mini ?? monthStart(C.date);
const miniRange = (month) => ({ start: weekStart(month), end: addDays(weekStart(month), 42) });
function eventDays(start, end) {
  const out = new Set();
  for (const e of events()) {
    if (e.end <= e.start) out.add(startOfDay(e.start)); else for (let d = Math.max(startOfDay(e.start), start); d < Math.min(e.end, end); d = addDays(d, 1)) out.add(d);
  }
  return out;
}
function miniHtml({ month, focus, selected = null, span = null, dots = null, nav = true }) {
  const { start } = miniRange(month);
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const today = startOfDay(Date.now());
  const m = new Date(month).getMonth();
  const title = cap(fmt(month, { month: 'long', year: 'numeric' }));
  const names = days.slice(0, 7).map((d) => `<span class="cal-mini-dow" aria-hidden="true">${esc(fmt(d, { weekday: 'narrow' }))}</span>`).join('');
  const cells = days.map((d) => {
    const cls = [new Date(d).getMonth() !== m ? 'out' : '', d === today ? 'today' : '', d === selected ? 'sel' : '', span && d >= span.start && d < span.end ? 'span' : '', dots && dots.has(d) ? 'dot' : ''].filter(Boolean).join(' ');
    return `<button class="cal-mini-day ${cls}" data-mini-day="${d}" tabindex="${d === focus ? 0 : -1}" aria-label="${esc(longDay(d))}" ${d === today ? 'aria-current="date"' : ''}>${esc(fmt(d, { day: 'numeric' }))}</button>`;
  }).join('');
  const arrows = nav ? `<button class="icon-btn xs" data-mini="prev" title="${esc(t('calendar.mini.prev'))}">${icons.chevronLeft}</button><button class="icon-btn xs" data-mini="next" title="${esc(t('calendar.mini.next'))}">${icons.chevronRight}</button>` : '';
  return `<div class="cal-mini-head"><span class="cal-mini-title">${esc(title)}</span>${arrows}</div> <div class="cal-mini-grid" role="group" aria-label="${esc(title)}">${names}${cells}</div>`;
}
function miniFocus(month, selected) {
  const { start, end } = miniRange(month);
  if (C.miniFocus >= start && C.miniFocus < end) return C.miniFocus;
  return selected >= month && selected < monthStart(addMonths(month, 1)) ? selected : month;
}
function sideMiniHtml() {
  const month = miniMonth();
  const { start, end } = miniRange(month);
  const view = shownView();
  const selected = view === 'upcoming' ? null : C.date;
  const span = view === 'day' || view === 'week' ? range(view) : null;
  return `<div class="cal-mini" data-cal-mini>${miniHtml({ month, focus: miniFocus(month, selected), selected, span, dots: eventDays(start, end) })}</div>`;
}
function drawSideMini(focus = null) {
  const box = $('.sidebar .cal-mini');
  if (!box) return;
  box.innerHTML = h('div', { html: sideMiniHtml() }).firstElementChild.innerHTML;
  if (focus) box.querySelector(focus)?.focus({ preventScroll: true });
}
const MINI_STEPS = {
  ArrowLeft: (d) => addDays(d, -1), ArrowRight: (d) => addDays(d, 1), ArrowUp: (d) => addDays(d, -7), ArrowDown: (d) => addDays(d, 7),
  PageUp: (d) => addMonths(d, -1), PageDown: (d) => addMonths(d, 1), Home: (d) => weekStart(d), End: (d) => addDays(weekStart(d), 6)
};
const miniStep = (ev, day) => (Object.hasOwn(MINI_STEPS, ev.key) ? MINI_STEPS[ev.key](day) : null);
function sideMiniKey(ev) {
  const next = miniStep(ev, Number(ev.target.dataset.miniDay));
  if (next === null) return false;
  const month = monthStart(next);
  const moved = month !== miniMonth();
  C.miniFocus = next;
  if (moved) C.mini = month;
  drawSideMini(`[data-mini-day="${next}"]`);
  if (moved) reload();
  return true;
}
function pickDay(day) {
  closePop();
  C.search = null;
  setViewDate(day);
  Object.assign(C, { mini: null, miniFocus: C.date, scroll: true });
  if (prefs.view === 'upcoming') return setView('day');
  load();
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
async function goToDate() {
  closePop();
  let month = monthStart(C.date);
  let focus = C.date;
  const validate = (scrim) => {
    const v = scrim.querySelector('[name="date"]').value;
    if (DATE_RE.test(v)) return parseLocal(v);
    scrim.querySelector('[data-error]').textContent = t('calendar.goto.invalid');
    return KEEP_OPEN;
  };
  const picked = await dialog({
    title: t('calendar.goto.title'),
    buttons: [{ label: t('common.actions.cancel'), value: null }, { label: t('calendar.goto.show'), primary: true, value: validate }],
    render(body, done) {
      body.innerHTML = `<div class="form cal-goto"> <label>${esc(t('calendar.goto.date'))}<input type="date" name="date" value="${dateValue(C.date)}"/></label>
        <div class="cal-mini"></div><div class="error" data-error></div></div>`;
      const input = body.querySelector('[name="date"]');
      const box = body.querySelector('.cal-mini');
      const draw = (focusIt = false) => {
        box.innerHTML = miniHtml({ month, focus, selected: C.date, dots: null });
        if (focusIt) box.querySelector('[tabindex="0"]')?.focus();
      };
      draw();
      box.addEventListener('click', (ev) => {
        const b = ev.target.closest('button');
        if (!b) return;
        if (b.dataset.miniDay) return done(Number(b.dataset.miniDay));
        month = addMonths(month, b.dataset.mini === 'next' ? 1 : -1);
        focus = month;
        draw();
        box.querySelector(`[data-mini="${b.dataset.mini}"]`)?.focus();
      });
      box.addEventListener('keydown', (ev) => {
        if (!ev.target.dataset.miniDay) return;
        const next = miniStep(ev, Number(ev.target.dataset.miniDay));
        if (next === null) return;
        ev.preventDefault();
        [focus, month] = [next, monthStart(next)];
        input.value = dateValue(next);
        draw(true);
      });
      input.addEventListener('change', () => {
        if (!DATE_RE.test(input.value)) return;
        focus = parseLocal(input.value);
        month = monthStart(focus);
        draw();
      });
      input.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter') return;
        ev.preventDefault();
        body.closest('.dialog').querySelector('.buttons button.primary')?.click();
      });
    }
  });
  if (picked !== null && picked !== undefined) pickDay(picked);
}
function headTitle(view, r) {
  if (view === 'day') return cap(fmt(r.start, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
  if (view === 'month') return cap(fmt(monthStart(C.date), { month: 'long', year: 'numeric' }));
  if (view !== 'week') return t('calendar.views.upcoming');
  const days = shownDays(r.start);
  return cap(new Intl.DateTimeFormat(getLocale(), { month: 'long', year: 'numeric' }).formatRange(new Date(days[0]), new Date(days[days.length - 1])));
}
function headHtml(view) {
  const step = view === 'day' ? 'day' : view === 'month' ? 'month' : 'week';
  const nav = view === 'upcoming' ? '' : `<button class="tbtn" data-cal="today" title="${esc(t('calendar.nav.todayShortcut'))}">${esc(t('calendar.nav.today'))}</button>
        <button class="icon-btn sm" data-cal="prev" title="${esc(t(`calendar.nav.prev.${step}`))}">${icons.chevronLeft}</button>
        <button class="icon-btn sm" data-cal="next" title="${esc(t(`calendar.nav.next.${step}`))}">${icons.chevronRight}</button>`;
  const busy = accounts().some((a) => a.loading);
  return `<div class="cal-nav">${nav}</div>
    <h1 class="cal-heading"><button class="cal-title" data-cal="goto" aria-haspopup="dialog" title="${esc(t('calendar.goto.shortcut'))}">${esc(headTitle(view, range(view)))}</button></h1>
    <span class="cal-busy" ${busy ? '' : 'hidden'} title="${esc(t('mailbox.sync.syncing'))}"><span class="spinner"></span></span>`;
}
function searchFieldHtml() {
  return `<div class="cal-search" role="search"> <span class="s-ic">${icons.search}</span>
    <input type="search" name="cal-search" autocomplete="off" spellcheck="false" placeholder="${esc(t('calendar.search.placeholder'))}" aria-label="${esc(t('calendar.search.placeholder'))}" value="${esc(C.search.query)}"/>
    <button class="icon-btn xs" data-cal="search-close" title="${esc(t('calendar.search.close'))}">${icons.close}</button></div>`;
}
function viewSwitch() {
  const options = [
    { value: 'day', label: t('calendar.views.day'), title: t('calendar.views.dayShortcut') },
    { value: 'week', label: t('calendar.views.week'), title: t('calendar.views.weekShortcut') },
    { value: 'month', label: t('calendar.views.month'), title: t('calendar.views.monthShortcut') },
    { value: 'upcoming', label: t('calendar.views.upcoming'), title: t('calendar.views.upcomingShortcut') }
  ];
  return segmented({ name: 'cal-view', label: t('calendar.views.label'), value: prefs.view, options });
}
function accountNoticeHtml(a) {
  if (a.state === 'reconnect') {
    const text = a.error ? a.error.message : t('calendar.connect.help');
    return `<div class="cal-notice" role="status"><span class="ic">${icons.calendar}</span>
          <div class="text"><div class="t">${esc(t('calendar.connect.title', { email: a.email }))}</div><div class="d">${esc(text)}</div></div>
          <button class="btn sm" data-cal-dismiss="${esc(a.id)}">${esc(t('calendar.connect.later'))}</button>
          <button class="btn sm primary" data-cal-reconnect="${esc(a.id)}">${esc(t('calendar.connect.action'))}</button></div>`;
  }
  const cloud = a.error && a.error.url ? `<button class="btn sm" data-href="${esc(a.error.url)}">${esc(t('calendar.errors.openCloud'))}</button>` : '';
  const open = cloud || (a.kind === 'caldav' ? `<button class="btn sm" data-cal-server="${esc(a.id)}">${esc(t('calendar.errors.serverSettings'))}</button>` : '');
  return `<div class="cal-notice error" role="status"><span class="ic">${icons.info}</span>
        <div class="text"><div class="t">${esc(a.email)}</div><div class="d">${esc(a.error ? a.error.message : '')}</div></div>
        ${open}<button class="btn sm secondary" data-cal-retry="${esc(a.id)}">${esc(t('common.actions.retry'))}</button></div>`;
}
function otherNoticeHtml(n, source, i) {
  const tone = n.tone === 'error' ? 'error' : n.tone === 'warn' ? 'warn' : '';
  const actions = (n.actions || []).map((a, j) => `<button class="btn sm ${a.primary ? 'primary' : ''}" data-cal-notice="${esc(source)}" data-i="${i}" data-j="${j}">${esc(a.label)}</button>`).join('');
  return `<div class="cal-notice ${tone}" role="status"><span class="ic">${tone ? icons.info : icons.bell}</span>
          <div class="text"><div class="t">${esc(n.title)}</div><div class="d">${esc(n.text)}</div></div>${actions}</div>`;
}
function noticesHtml() {
  const canSignIn = Boolean(ctx.S.data && ctx.S.data.googleAvailable);
  const own = accounts().filter((a) => (a.state === 'reconnect' && canSignIn && !prefs.dismissed[a.id]) || a.state === 'error').map(accountNoticeHtml).join('');
  return own + Object.entries(C.notices).flatMap(([source, list]) => list.map((n, i) => otherNoticeHtml(n, source, i))).join('');
}
function render() {
  if (defer('render')) return;
  const el = $('.calendar');
  if (!el) return;
  if (!el.querySelector('.cal-head')) {
    el.innerHTML = `<div class="cal-head"><div class="cal-head-main"></div><span class="spacer"></span> <div class="cal-head-side"><div class="cal-tools">
          <button class="icon-btn" data-cal="search" aria-pressed="false" title="${esc(t('calendar.search.open'))}">${icons.search}</button>
          <button class="icon-btn" data-cal-panel="free" aria-pressed="false" hidden>${icons.clock}</button> </div>${viewSwitch()}
        <button class="icon-btn" data-cal="sync" title="${esc(t('calendar.sync.shortcut'))}">${icons.sync}</button></div></div> <div class="cal-notices"></div>
      <div class="cal-main"><div class="cal-body"></div><aside class="cal-panel" hidden></aside></div>`;
    if (C.panel) mountPanel();
  }
  layoutPanel();
  const view = shownView();
  renderHead(el, view);
  el.querySelector('.cal-notices').innerHTML = noticesHtml();
  renderBody(view);
}
const setPressed = (button, on) => { button.classList.toggle('on', on); button.setAttribute('aria-pressed', String(on)); };
function renderHead(el, view) {
  const head = el.querySelector('.cal-head');
  const main = head.querySelector('.cal-head-main');
  head.classList.toggle('searching', Boolean(C.search));
  if (!C.search) main.innerHTML = headHtml(view);
  else if (!main.querySelector('.cal-search')) { main.innerHTML = searchFieldHtml(); bindSearchField(main.querySelector('input')); }
  setSegmented(head.querySelector('.segmented'), prefs.view);
  setPressed(head.querySelector('[data-cal="search"]'), Boolean(C.search));
  const button = head.querySelector('[data-cal-panel="free"]');
  const panel = hooks.panels.free;
  button.hidden = !panel;
  if (!panel) return;
  button.title = t('calendar.nav.panelShortcut', { title: panel.title() });
  button.setAttribute('aria-label', panel.title());
  setPressed(button, C.panel === 'free');
}
function renderBody(view = shownView()) {
  const body = $('.calendar .cal-body');
  if (!body) return;
  const kind = C.search ? 'search' : view;
  const old = body.querySelector('.cal-scroll');
  const top = old && body.dataset.kind === kind ? old.scrollTop : 0;
  if (body.dataset.kind !== kind && kind !== 'search') C.scroll = true;
  body.dataset.kind = kind;
  const focused = body.contains(document.activeElement) ? document.activeElement.dataset.ev || document.activeElement.dataset.searchEv : null;
  if (C.search) body.innerHTML = searchHtml();
  else if (!accounts().length && C.data) body.innerHTML = `<div class="empty">${icons.calendar}<div class="t">${esc(t('calendar.empty.title'))}</div><div class="h">${esc(t('calendar.empty.help'))}</div></div>`;
  else body.innerHTML = view === 'upcoming' ? listHtml() : view === 'month' ? monthHtml(body) : gridHtml(view);
  const scroll = body.querySelector('.cal-scroll');
  if (scroll) {
    scroll.scrollTop = C.scroll && !C.search ? workingDayTop(view, scroll.clientHeight) : top;
    scroll.addEventListener('scroll', () => followScroll(scroll), { passive: true });
  }
  if (!C.search) C.scroll = false;
  if (focused) body.querySelector(`[data-ev="${CSS.escape(focused)}"], [data-search-ev="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  if (!C.pop) return;
  const e = byId(C.pop);
  const places = e ? body.querySelectorAll(`[data-ev="${CSS.escape(e.id)}"]`) : [];
  const anchor = places[C.popIndex] || places[0];
  if (e && anchor) openPop(e, anchor, { focus: false }); else closePop();
}
function workingDayTop(view, height) {
  if (view !== 'day' && view !== 'week') return 0;
  const r = range(view);
  const now = Date.now();
  const start = px(Math.max(0, clockMinutes(calSettings().workStart, 540) - 90));
  const nowTop = px(minutes(now));
  const top = now >= r.start && now < r.end && nowTop > start + height - 16 ? nowTop - height * 0.66 : start;
  return Math.max(0, Math.min(top, 24 * HOUR - height));
}
const stateClass = (e) => (e.response === 'needsAction' ? 'needs' : e.response === 'tentative' ? 'maybe' : e.response === 'declined' ? 'declined' : '');
function ariaLabel(e) {
  const parts = [titleOf(e), whenText(e), calendarOf(e)?.name || ''];
  if (e.response && e.response !== 'accepted') parts.push(t(`calendar.response.${e.response}`));
  if (isBooked(e)) parts.push(t('calendar.requests.booked'));
  return parts.filter(Boolean).join(', ');
}
function requestLabel(r) {
  const when = whenText({ start: r.start, end: r.end, allDay: false });
  const name = r.guest && r.guest.name ? r.guest.name : '';
  return name ? t('calendar.requests.ariaNamed', { name, when }) : t('calendar.requests.aria', { when });
}
const requestName = (r) => (r.guest && r.guest.name) || r.typeTitle || '';
const timeSpan = (start, end) => `${hhmm(start)} – ${hhmm(end)}`;
const inAllDayRow = (e) => e.allDay || e.end - e.start >= DAY;
function spanLayout(list, columns, order) {
  const rows = [];
  const placed = [];
  const index = columns.map((d) => dayIndex(d, columns[0]));
  for (const e of [...list].sort(order)) {
    const a = dayIndex(e.start, columns[0]);
    const b = dayIndex(Math.max(e.start, e.end - 1), columns[0]);
    const from = index.findIndex((i) => i >= a);
    const to = index.findLastIndex((i) => i <= b);
    if (from < 0 || to < from) continue;
    let row = rows.findIndex((taken) => taken.every(([x, y]) => to < x || from > y));
    if (row < 0) row = rows.push([]) - 1;
    rows[row].push([from, to]);
    placed.push({ e, from, to, row });
  }
  return { placed, rows: rows.length };
}
const byStart = (a, b) => a.start - b.start || b.end - b.start - (a.end - a.start);
const dayPart = (start, end, day, next) => ({ top: start <= day ? 0 : minutes(start), bottom: end >= next ? 1440 : minutes(end) });
const contClass = (e, columns, from, to) => `${e.start < columns[from] ? 'cont-l' : ''} ${e.end > addDays(columns[to], 1) ? 'cont-r' : ''}`;
function gridHtml(view) {
  const r = range(view);
  const columns = view === 'day' ? [r.start] : shownDays(r.start);
  const last = addDays(columns[columns.length - 1], 1);
  const list = events();
  const today = startOfDay(Date.now());
  const head = columns.map((d) => `<button class="cal-dayhead ${d === today ? 'today' : ''}" data-cal-day="${d}" title="${esc(longDay(d))}"><span class="dow">${esc(fmt(d, { weekday: 'short' }))}</span><span class="dom">${esc(fmt(d, { day: 'numeric' }))}</span></button>`).join('');
  const { placed, rows } = spanLayout(list.filter(inAllDayRow), columns, byStart);
  const chips = placed.map(({ e, from, to, row }) => {
    const cls = `${stateClass(e)} ${contClass(e, columns, from, to)} ${e.canEdit ? 'drag' : ''}`;
    return `<button class="cal-chip ${cls}" data-ev="${esc(e.id)}" style="grid-column:${from + 2} / span ${to - from + 1};grid-row:${row + 1};--c:${eventColor(e)}" aria-label="${esc(ariaLabel(e))}">${bookingMark(e)}<span class="t">${esc(e.allDay ? titleOf(e) : `${hhmm(e.start)} ${titleOf(e)}`)}</span></button>`;
  }).join('');
  const cells = columns.map((d, i) => `<div class="cal-allday-cell" data-cal-allday="${d}" style="grid-column:${i + 2};grid-row:1 / span ${Math.max(rows, 1)}"></div>`).join('');
  const hours = Array.from({ length: 23 }, (_, i) => `<div class="cal-hour" style="top:${(i + 1) * HOUR}px"><span>${esc(hhmm(new Date(2000, 0, 1, i + 1).getTime()))}</span></div>`).join('');
  const timed = list.filter((e) => !inAllDayRow(e));
  const requests = pendingRequests().filter((q) => q.start < last && q.end > columns[0]);
  const work = workHours();
  const cols = columns.map((d) => {
    const blocks = layoutDay(segments(timed, d).concat(requestSegments(requests, d))).map((s) => (s.req ? requestHtml(s) : eventHtml(s))).join('');
    const now = d === today ? `<div class="cal-now" style="top:${px(minutes(Date.now()))}px"></div>` : '';
    return `<div class="cal-col ${d === today ? 'today' : ''}" data-cal-col="${d}">${offHtml(d, work)}${highlightHtml(d)}${blocks}${now}</div>`;
  }).join('');
  return `<div class="cal-grid-wrap" style="--days:${columns.length}"> <div class="cal-days"><div class="cal-gutter"></div>${head}</div>
    <div class="cal-allday" style="--rows:${Math.max(rows, 1)}"><div class="cal-gutter cal-allday-label">${esc(t('calendar.event.allDay'))}</div>${cells}${chips}</div>
    <div class="cal-scroll"><div class="cal-grid" style="height:${24 * HOUR}px"><div class="cal-hours">${hours}</div>${cols}</div></div> </div>`;
}
function workHours() {
  const s = calSettings();
  const start = clockMinutes(s.workStart, 540);
  const end = clockMinutes(s.workEnd, 1020);
  return { days: new Set(s.workDays), start, end: end > start ? end : 1440 };
}
function offHtml(day, work) {
  if (!work.days.has(new Date(day).getDay())) return `<div class="cal-off" style="top:0;height:${px(1440)}px"></div>`;
  let out = '';
  if (work.start > 0) out += `<div class="cal-off" style="top:0;height:${px(work.start)}px"></div>`;
  if (work.end < 1440) out += `<div class="cal-off" style="top:${px(work.end)}px;height:${px(1440 - work.end)}px"></div>`;
  return out;
}
function highlightHtml(day) {
  if (!C.highlight) return '';
  const next = addDays(day, 1);
  return C.highlight .filter(([s, e]) => s < next && e > day) .map(([s, e]) => dayPart(s, e, day, next))
    .map(({ top, bottom }) => `<div class="cal-hl" style="top:${px(top)}px;height:${px(bottom - top)}px"></div>`)
    .join('');
}
function segments(list, day, req = false) {
  const next = addDays(day, 1);
  return list .filter((x) => x.start < next && x.end > day) .map((x) => {
      const { top, bottom } = dayPart(x.start, x.end, day, next);
      return req ? { req: x, top, bottom: Math.max(bottom, top) } : { e: x, top, bottom: Math.max(bottom, top), endsHere: x.end <= next };
    });
}
const requestSegments = (list, day) => segments(list, day, true);
function layoutDay(segs) {
  const minMinutes = (MIN_EVENT * 60) / HOUR;
  for (const s of segs) s.end = Math.max(s.bottom, s.top + minMinutes);
  segs.sort((a, b) => a.top - b.top || b.end - a.end);
  const clusters = [];
  let reach = -1;
  for (const s of segs) { if (!clusters.length || s.top >= reach) clusters.push([]); clusters.at(-1).push(s); reach = Math.max(reach, s.end); }
  for (const cluster of clusters) {
    const columns = [];
    for (const s of cluster) {
      let col = columns.findIndex((end) => end <= s.top);
      if (col < 0) col = columns.push(0) - 1;
      columns[col] = s.end;
      s.col = col;
    }
    for (const s of cluster) {
      Object.assign(s, { cols: columns.length, span: 1 });
      while (s.col + s.span < s.cols && !cluster.some((o) => o.col === s.col + s.span && o.top < s.end && o.end > s.top)) s.span++;
    }
  }
  return segs;
}
function blockBox(s) {
  const top = px(s.top) + 1;
  const height = Math.max(px(s.bottom - s.top), MIN_EVENT) - 3;
  return { height, style: `top:${top}px;height:${height}px;left:calc(${(s.col / s.cols) * 100}% + 3px);width:calc(${(s.span / s.cols) * 100}% - 6px)` };
}
function eventHtml(s) {
  const e = s.e;
  const { height, style } = blockBox(s);
  const short = height < 42;
  const time = short ? `<span class="w">${esc(hhmm(e.start))}</span>` : `<span class="w">${icons.clock}<span>${esc(timeSpan(e.start, e.end))}</span></span>`;
  const handle = e.canEdit && s.endsHere ? '<span class="cal-resize" aria-hidden="true"></span>' : '';
  return `<button class="cal-ev ${stateClass(e)} ${short ? 'short' : ''} ${e.canEdit ? 'drag' : ''}" data-ev="${esc(e.id)}" style="${style};--c:${eventColor(e)}" aria-label="${esc(ariaLabel(e))}">
    <span class="t">${bookingMark(e)}${esc(titleOf(e))}</span>${time}${!short && e.location && height >= 59 ? `<span class="w"><span>${esc(e.location)}</span></span>` : ''}${handle}</button>`;
}
function requestHtml(s) {
  const r = s.req;
  const { height, style } = blockBox(s);
  const short = height < 42;
  const time = short ? '' : `<span class="w"><span>${esc(timeSpan(r.start, r.end))}</span></span>`;
  return `<button class="cal-ev cal-req ${short ? 'short' : ''}" data-request="${esc(r.id)}" style="${style}" aria-label="${esc(requestLabel(r))}">
    <span class="t"><span class="tag">${esc(t('calendar.requests.label'))}</span>${esc(requestName(r))}</span>${time}</button>`;
}
// ---------- month ---------- Long events take a week's top rows, then booking requests (never hidden behind "+N more"), then the rest by start.
const isLong = (e) => e.allDay || e.end - e.start >= DAY || startOfDay(e.start) !== startOfDay(Math.max(e.start, e.end - 1));
const monthOrder = (a, b) => Number(isLong(b)) - Number(isLong(a)) || Number(Boolean(b.req)) - Number(Boolean(a.req)) || byStart(a, b);
function monthHtml(body) {
  const r = range('month');
  const weeks = Math.max(1, Math.round(dayIndex(r.end, r.start) / 7));
  const names = shownDays(r.start).map((d) => `<div class="cal-mname">${esc(fmt(d, { weekday: 'short' }))}</div>`).join('');
  const height = body.clientHeight || 0;
  const fit = height ? Math.max(1, Math.floor(((height - 40) / weeks - MONTH_HEAD - 4) / MONTH_ROW)) : 3;
  const list = events();
  const requests = pendingRequests().map((req) => ({ start: req.start, end: req.end, req }));
  const month = new Date(monthStart(C.date)).getMonth();
  let rows = '';
  for (let w = 0; w < weeks; w++) rows += monthWeekHtml(shownDays(addDays(r.start, w * 7)), list, requests, fit, month);
  return `<div class="cal-month" style="--days:${shownDays(r.start).length};--weeks:${weeks}"> <div class="cal-mnames">${names}</div><div class="cal-mgrid">${rows}</div></div>`;
}
const spanColumns = (p) => Array.from({ length: p.to - p.from + 1 }, (_, i) => p.from + i);
function monthWeekHtml(columns, list, requests, fit, month) {
  const today = startOfDay(Date.now());
  const first = columns[0];
  const end = addDays(columns[columns.length - 1], 1);
  const items = list.concat(requests).filter((e) => (e.start < end && e.end > first) || (e.start === e.end && e.start >= first && e.start < end));
  const { placed } = spanLayout(items, columns, monthOrder);
  const over = new Set(placed.filter((p) => p.row >= fit).flatMap(spanColumns));
  const visible = (p) => p.row < fit - 1 || (p.row === fit - 1 && !spanColumns(p).some((c) => over.has(c)));
  const hidden = columns.map(() => 0);
  let chips = '';
  for (const p of placed) { if (visible(p)) chips += monthChipHtml(p, columns); else for (const c of spanColumns(p)) hidden[c]++; }
  let cells = '';
  let numbers = '';
  columns.forEach((d, i) => {
    const out = new Date(d).getMonth() !== month;
    const label = new Date(d).getDate() === 1 ? fmt(d, { day: 'numeric', month: 'short' }) : fmt(d, { day: 'numeric' });
    cells += `<div class="cal-mcell ${out ? 'out' : ''}" data-cal-mday="${d}" style="grid-column:${i + 1}"></div>`;
    numbers += `<button class="cal-mnum ${out ? 'out' : ''} ${d === today ? 'today' : ''}" data-cal-day="${d}" style="grid-column:${i + 1}" title="${esc(longDay(d))}" aria-label="${esc(longDay(d))}">${esc(label)}</button>`;
  });
  const more = columns.map((d, i) => (hidden[i] ? `<button class="cal-mmore" data-cal-more="${d}" style="grid-column:${i + 1};grid-row:${fit + 1}" aria-label="${esc(t('calendar.month.moreLabel', { count: hidden[i], date: longDay(d) }))}">${esc(t('calendar.month.more', { count: hidden[i] }))}</button>` : '')).join('');
  return `<div class="cal-mweek" style="--rows:${fit}">${cells}${numbers}${chips}${more}</div>`;
}
function monthChipHtml({ e, from, to, row }, columns) {
  const place = `grid-column:${from + 1} / span ${to - from + 1};grid-row:${row + 2}`;
  if (e.req) {
    const r = e.req;
    return `<button class="cal-mchip timed cal-req" data-request="${esc(r.id)}" style="${place}" aria-label="${esc(requestLabel(r))}"><span class="tag">${esc(t('calendar.requests.label'))}</span><span class="w">${esc(hhmm(r.start))}</span><span class="t">${esc(requestName(r))}</span></button>`;
  }
  const cls = `${stateClass(e)} ${e.canEdit ? 'drag' : ''}`;
  if (isLong(e)) {
    const text = e.allDay ? titleOf(e) : `${hhmm(e.start)} ${titleOf(e)}`;
    return `<button class="cal-mchip ${cls} span ${contClass(e, columns, from, to)}" data-ev="${esc(e.id)}" style="${place};--c:${eventColor(e)}" aria-label="${esc(ariaLabel(e))}">${bookingMark(e)}<span class="t">${esc(text)}</span></button>`;
  }
  return `<button class="cal-mchip timed ${cls}" data-ev="${esc(e.id)}" style="${place};--c:${eventColor(e)}" aria-label="${esc(ariaLabel(e))}"><span class="cal-dot"></span><span class="w">${esc(hhmm(e.start))}</span>${bookingMark(e)}<span class="t">${esc(titleOf(e))}</span></button>`;
}
const dayHeadHtml = (d, sub) => `<section class="cal-list-day"><h2><span>${esc(dayLabel(d))}</span><span class="sub">${esc(sub)}</span></h2>`;
function listHtml() {
  const r = range('upcoming');
  const list = events();
  const requests = pendingRequests();
  const now = Date.now();
  const today = startOfDay(now);
  let out = '';
  for (let d = r.start; d < r.end; d = addDays(d, 1)) {
    const next = addDays(d, 1);
    const day = list.filter((e) => e.start < next && e.end > d && (d !== today || e.end > now || e.allDay)).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
    const asked = requests.filter((q) => q.start >= d && q.start < next);
    if (!day.length && !asked.length) continue;
    out += `${dayHeadHtml(d, fmt(d, { day: 'numeric', month: 'long' }))}${day.map((e) => rowHtml(e, d, next)).concat(asked.map(requestRowHtml)).join('')}</section>`;
  }
  if (!out) out = `<div class="empty">${icons.calendar}<div class="t">${esc(t('calendar.empty.upcoming', { count: C.upcomingDays }))}</div></div>`;
  return `<div class="cal-scroll cal-list"><div class="cal-list-inner">${out}<button class="btn secondary sm cal-more" data-cal="more">${esc(t('calendar.views.more'))}</button></div></div>`;
}
function dayLabel(d) {
  const today = startOfDay(Date.now());
  if (d === today) return t('common.dates.today');
  if (d === addDays(today, 1)) return t('calendar.dates.tomorrow');
  return cap(fmt(d, { weekday: 'long' }));
}
function peopleHtml(e) {
  const people = (e.attendees || []).filter((a) => !a.self);
  if (!people.length) return '';
  const names = people.map((a) => a.name || a.address).join(', ');
  return `<span class="cal-people" title="${esc(names)}">${people.slice(0, 3).map((a) => avatar(a)).join('')}${people.length > 3 ? `<span class="cal-people-more">+${people.length - 3}</span>` : ''}</span>`;
}
function rowTime(e, day, next) {
  if (e.allDay || (e.start <= day && e.end >= next)) return t('calendar.event.allDay');
  if (e.start < day) return t('calendar.event.until', { time: hhmm(e.end) });
  if (e.end > next) return t('calendar.event.from', { time: hhmm(e.start) });
  return timeSpan(e.start, e.end);
}
function rowDetail(e, day, next) {
  const now = Date.now();
  const today = day === startOfDay(now);
  if (!e.allDay && today && e.start <= now && e.end > now) return `<span class="rel now">${esc(t('calendar.event.now'))}</span>`;
  if (!e.allDay && today && e.start > now) return `<span class="rel">${esc(fromNow(e.start - now))}</span>`;
  if (!e.allDay && e.start >= day && e.end <= next) return `<span class="rel">${esc(duration(e.end - e.start))}</span>`;
  return '';
}
function rowHtml(e, day, next, { search = false } = {}) {
  const meta = [
    e.location ? `<span class="m">${icons.pin}<span>${esc(e.location)}</span></span>` : '',
    e.meeting ? `<span class="m">${icons.video}<span>${esc(t('calendar.event.videoCall'))}</span></span>` : '',
    `<span class="m">${icons.calendar}<span>${esc(calendarOf(e)?.name || '')}</span></span>`
  ].join('');
  const target = search ? `data-search-ev="${esc(e.id)}" data-start="${e.start}"` : `data-ev="${esc(e.id)}"`;
  return `<button class="cal-row ${stateClass(e)}" ${target} style="--c:${eventColor(e)}" aria-label="${esc(ariaLabel(e))}">
    <span class="cal-row-time"><span>${esc(rowTime(e, day, next))}</span>${rowDetail(e, day, next)}</span><span class="cal-dot"></span>
    <span class="cal-row-main"><span class="cal-row-title">${bookingMark(e)}${esc(titleOf(e))}</span><span class="cal-row-sub">${meta}</span></span>
    ${e.response === 'needsAction' ? `<span class="cal-pill">${esc(t('calendar.event.invitation'))}</span>` : ''}${peopleHtml(e)}</button>`;
}
function requestRowHtml(r) {
  return `<button class="cal-row cal-req" data-request="${esc(r.id)}" aria-label="${esc(requestLabel(r))}">
    <span class="cal-row-time"><span>${esc(timeSpan(r.start, r.end))}</span><span class="rel">${esc(duration(r.end - r.start))}</span></span><span class="cal-dot"></span>
    <span class="cal-row-main"><span class="cal-row-title"><span class="tag">${esc(t('calendar.requests.label'))}</span>${esc((r.guest && r.guest.name) || '')}</span><span class="cal-row-sub"><span class="m"><span>${esc(r.typeTitle || '')}</span></span></span></span></button>`;
}
let searchTimer = null;
function openSearch() {
  closePop();
  if (!C.search) C.search = { query: '', results: null, failed: [], busy: false, seq: 0 };
  render();
  const input = $('.calendar .cal-search input');
  input?.focus();
  input?.select();
}
function closeSearch(refocus = false) {
  if (!C.search) return;
  clearTimeout(searchTimer);
  Object.assign(C, { search: null, scroll: true });
  render();
  if (refocus) $('.calendar [data-cal="search"]')?.focus();
}
function bindSearchField(input) {
  input.addEventListener('input', () => {
    if (!C.search) return;
    C.search.query = input.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 250);
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      clearTimeout(searchTimer);
      runSearch();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closeSearch(true);
    } else if (ev.key === 'ArrowDown') {
      const first = $('.calendar [data-search-ev]');
      if (!first) return;
      ev.preventDefault();
      first.focus();
    }
  });
}
async function runSearch() {
  const s = C.search;
  if (!s) return;
  const query = s.query.trim();
  const seq = ++s.seq;
  if (!query) { Object.assign(s, { results: null, busy: false }); return renderBody(); }
  s.busy = true;
  renderBody();
  const result = await api('calendarSearch', query).catch(() => ({ events: localSearch(query), failed: [] }));
  if (C.search !== s || seq !== s.seq) return;
  s.results = Array.isArray(result?.events) ? result.events : [];
  s.failed = Array.isArray(result?.failed) ? result.failed : [];
  s.busy = false;
  renderBody();
}
function localSearch(query) {
  const q = query.toLowerCase();
  const has = (v) => String(v || '').toLowerCase().includes(q);
  const matches = (e) => has(e.title) || has(e.location) || has(e.description) || (e.attendees || []).some((a) => has(a.name) || has(a.address));
  return ((C.data && C.data.events) || []).filter(matches).sort((a, b) => a.start - b.start);
}
const searchEmpty = (inner) => `<div class="cal-scroll cal-list"><div class="empty">${inner}</div></div>`;
function searchHtml() {
  const s = C.search;
  if (!s.query.trim()) return searchEmpty(`${icons.search}<div class="h">${esc(t('calendar.search.hint'))}</div>`);
  if (!s.results) return searchEmpty(`<span class="spinner"></span><div class="h">${esc(t('calendar.search.searching'))}</div>`);
  const list = s.results.filter((e) => !calendarOf(e) || isVisible(e.accountId, calendarOf(e)));
  const failed = s.failed.map((f) => `<p class="cal-search-failed">${icons.info}<span>${esc(t('calendar.search.failed', { email: f.email || '' }))}</span></p>`).join('');
  const thisYear = new Date().getFullYear();
  let out = '';
  for (const [d, group] of [...Map.groupBy(list, (e) => startOfDay(e.start))].sort((a, b) => a[0] - b[0])) {
    const sub = fmt(d, new Date(d).getFullYear() === thisYear ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' });
    out += `${dayHeadHtml(d, sub)}${group.map((e) => rowHtml(e, d, addDays(d, 1), { search: true })).join('')}</section>`;
  }
  const count = `<div class="cal-search-count" role="status">${esc(list.length ? t('calendar.search.results', { count: list.length }) : t('calendar.search.empty', { query: s.query.trim() }))}</div>`;
  return `<div class="cal-scroll cal-list"><div class="cal-list-inner">${count}${failed}${out}</div></div>`;
}
window.addEventListener('resize', () => { closePop(); if (C.open) reload(); });
let swallowNext = false;
function swallowClick() { swallowNext = true; setTimeout(() => (swallowNext = false), 0); }
const dragListeners = () => [['pointermove', onPointerMove], ['pointerup', onPointerUp], ['pointercancel', onPointerCancel], ['blur', onLostPointer]];
function gestureAt(ev) {
  const evEl = ev.target.closest('[data-ev]');
  const colEl = ev.target.closest('[data-cal-col]');
  if (!evEl) {
    if (colEl) return { kind: 'create', col: Number(colEl.dataset.calCol) };
    return ev.target.closest('[data-cal-allday], [data-cal-mday]') ? { kind: 'span', day: dayAt(ev.clientX, ev.clientY) } : null;
  }
  const e = byId(evEl.dataset.ev);
  if (!e || !e.canEdit) return null;
  const col = evEl.closest('[data-cal-col]');
  if (col) return { kind: ev.target.closest('.cal-resize') ? 'resize' : 'move', e, col: Number(col.dataset.calCol) };
  return evEl.closest('.cal-allday, .cal-month') ? { kind: 'days', e, day: dayAt(ev.clientX, ev.clientY) } : null;
}
function onPointerDown(ev) {
  if (C.drag || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
  if (ev.target.closest('.cal-panel, .cal-head, .cal-notices, .cal-mnum, .cal-mmore, [data-request], .cal-dayhead, .cal-list')) return;
  const g = gestureAt(ev);
  if (!g || ((g.kind === 'days' || g.kind === 'span') && g.day === null)) return;
  const target = ev.target.closest('[data-ev], [data-cal-col], [data-cal-allday], [data-cal-mday]');
  Object.assign(g, { pointer: ev.pointerId, touch: ev.pointerType === 'touch', target, x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY, active: false });
  C.drag = g;
  if (g.touch) g.timer = setTimeout(() => startDrag(g), LONG_PRESS);
  for (const [type, fn] of dragListeners()) window.addEventListener(type, fn);
}
function stopListening() { for (const [type, fn] of dragListeners()) window.removeEventListener(type, fn); }
function onLostPointer() { if (C.drag && !C.drag.saving) abandonDrag(); }
function onPointerMove(ev) {
  const g = C.drag;
  if (!g || ev.pointerId !== g.pointer || g.saving) return;
  if (ev.pointerType !== 'touch' && !(ev.buttons & 1)) return abandonDrag();
  if (g.cancelled) return;
  g.x = ev.clientX;
  g.y = ev.clientY;
  if (!g.active) {
    const dist = Math.hypot(g.x - g.x0, g.y - g.y0);
    if (g.touch) { if (dist > TOUCH_SLOP) abandonDrag(); return; }
    if (dist < SLOP) return;
    startDrag(g);
  }
  ev.preventDefault();
  update(g);
  autoScroll(g);
}
function onPointerUp(ev) {
  const g = C.drag;
  if (!g || ev.pointerId !== g.pointer) return;
  stopListening();
  clearTimeout(g.timer);
  if (!g.active) { C.drag = null; return flushDeferred(); }
  swallowClick();
  if (g.cancelled) return endDrag();
  finish(g);
}
function onPointerCancel(ev) { const g = C.drag; if (g && ev.pointerId === g.pointer && !g.saving) abandonDrag(); }
function startDrag(g) {
  if (C.drag !== g || g.active || g.cancelled) return;
  clearTimeout(g.timer);
  g.active = true;
  closePop();
  closeMenu();
  $('.calendar').classList.add('dragging', `drag-${g.kind}`);
  try {
    g.target?.setPointerCapture(g.pointer);
    const lost = (ev) => {
      if (ev.target !== g.target) return;
      g.target.removeEventListener('lostpointercapture', lost);
      if (C.drag === g) onLostPointer();
    };
    g.target?.addEventListener('lostpointercapture', lost);
  } catch (_) {} // The pointer is gone already.
  if (g.col !== undefined) g.m0 = pointerMinutes(g.col, g.y0);
  if (g.e) for (const x of $$(`.calendar [data-ev="${CSS.escape(g.e.id)}"]`)) x.classList.add('drag-src');
  update(g);
}
function pointerMinutes(day, y) {
  const col = $(`.calendar .cal-col[data-cal-col="${day}"]`) || $('.calendar .cal-col');
  return col ? Math.max(0, Math.min(1440, ((y - col.getBoundingClientRect().top) / HOUR) * 60)) : 0;
}
function nearest(els, x, y, value) {
  let best = null;
  let distance = Infinity;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    const dy = y === null ? 0 : y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    const d = Math.hypot(dx, dy);
    if (d < distance) [distance, best] = [d, value(el)];
  }
  return best;
}
const columnAt = (x) => nearest($$('.calendar .cal-col'), x, null, (col) => Number(col.dataset.calCol));
const dayCells = () => $$('.calendar [data-cal-allday], .calendar [data-cal-mday]');
const cellDay = (cell) => Number(cell.dataset.calAllday || cell.dataset.calMday);
const dayAt = (x, y) => nearest(dayCells(), x, y, cellDay);
const atMinutes = (day, m) => new Date(new Date(day).getFullYear(), new Date(day).getMonth(), new Date(day).getDate(), 0, m).getTime();
function shift(ts, days, mins) { const d = new Date(ts); d.setDate(d.getDate() + days); d.setMinutes(d.getMinutes() + mins); return d.getTime(); }
const snap = (m) => Math.round(m / SNAP) * SNAP;
function update(g) {
  if (g.kind === 'create') {
    const a = Math.floor(g.m0 / SNAP) * SNAP;
    const b = Math.min(1440 - SNAP, Math.floor(pointerMinutes(g.col, g.y) / SNAP) * SNAP);
    const [s, e] = b >= a ? [a, b + SNAP] : [b, a + SNAP];
    g.start = atMinutes(g.col, s);
    g.end = atMinutes(g.col, Math.min(1440, e));
    drawGhost(g, '', 'var(--accent)');
  } else if (g.kind === 'move') {
    const target = shownView() === 'day' ? g.col : columnAt(g.x) ?? g.col;
    g.start = shift(g.e.start, dayIndex(target, g.col), snap(pointerMinutes(target, g.y) - g.m0));
    g.end = g.start + (g.e.end - g.e.start);
    drawGhost(g, titleOf(g.e), eventColor(g.e));
  } else if (g.kind === 'resize') {
    g.start = g.e.start;
    g.end = Math.max(shift(g.e.end, 0, snap(pointerMinutes(g.col, g.y) - g.m0)), g.e.start + SNAP * 60000);
    drawGhost(g, titleOf(g.e), eventColor(g.e));
  } else if (g.kind === 'days') {
    const n = dayIndex(dayAt(g.x, g.y) ?? g.day, g.day);
    g.start = addDays(g.e.start, n);
    g.end = addDays(g.e.end, n);
    markDays(startOfDay(g.start), startOfDay(Math.max(g.start, g.end - 1)), eventColor(g.e));
  } else if (g.kind === 'span') {
    const target = dayAt(g.x, g.y) ?? g.day;
    const [a, b] = target >= g.day ? [g.day, target] : [target, g.day];
    g.start = a;
    g.end = addDays(b, 1);
    markDays(a, b, 'var(--accent)');
  }
}
function drawGhost(g, title, color) {
  for (const x of $$('.calendar .cal-ghost')) x.remove();
  g.ghost = null;
  for (const col of $$('.calendar .cal-col')) {
    const day = Number(col.dataset.calCol);
    const next = addDays(day, 1);
    if (g.start >= next || g.end <= day) continue;
    const { top, bottom } = dayPart(g.start, g.end, day, next);
    const height = Math.max(px(bottom - top), MIN_EVENT) - 3;
    const ghost = h('div', {
      class: `cal-ev cal-ghost ${height < 42 ? 'short' : ''} ${g.kind === 'create' ? 'new' : ''}`,
      style: `top:${px(top) + 1}px;height:${height}px;left:3px;right:3px;--c:${color}`,
      html: `${title ? `<span class="t">${esc(title)}</span>` : ''}<span class="w">${esc(timeSpan(g.start, g.end))}</span>`
    });
    col.appendChild(ghost);
    g.ghost = g.ghost || ghost;
  }
}
function markDays(a, b, color) {
  for (const cell of dayCells()) { const on = cellDay(cell) >= a && cellDay(cell) <= b; cell.classList.toggle('drop', on); if (on) cell.style.setProperty('--c', color); }
}
let scrollFrame = 0;
function autoScroll(g) {
  if (!['create', 'move', 'resize'].includes(g.kind) || scrollFrame) return;
  const scroller = $('.calendar .cal-scroll');
  if (!scroller) return;
  const speed = () => {
    const r = scroller.getBoundingClientRect();
    if (g.y < r.top + 28) return -Math.min(16, (r.top + 28 - g.y) / 2);
    if (g.y > r.bottom - 28) return Math.min(16, (g.y - (r.bottom - 28)) / 2);
    return 0;
  };
  const step = () => {
    scrollFrame = 0;
    if (C.drag !== g || !g.active || g.saving || g.cancelled) return;
    const v = speed();
    if (!v) return;
    scroller.scrollTop += v;
    update(g);
    scrollFrame = requestAnimationFrame(step);
  };
  if (speed()) scrollFrame = requestAnimationFrame(step);
}
function stopScrolling() { cancelAnimationFrame(scrollFrame); scrollFrame = 0; }
function clearDragMarks() {
  stopScrolling();
  $('.calendar')?.classList.remove('dragging', 'drag-create', 'drag-move', 'drag-resize', 'drag-days', 'drag-span');
  for (const x of $$('.calendar .cal-ghost')) x.remove();
  for (const x of $$('.calendar .drag-src')) x.classList.remove('drag-src');
  for (const x of $$('.calendar .drop')) { x.classList.remove('drop'); x.style.removeProperty('--c'); }
}
function flushDeferred(force = false) {
  const { load: l, render: r } = deferred;
  deferred.load = deferred.render = false;
  if (r || force || l) render();
  if (l) load();
}
function endDrag() {
  const g = C.drag;
  C.drag = null;
  if (g) clearTimeout(g.timer);
  stopListening();
  clearDragMarks();
  flushDeferred(true);
}
function cancelDrag() {
  const g = C.drag;
  if (!g || !g.active || g.saving || g.cancelled) return false;
  g.cancelled = true;
  clearDragMarks();
  return true;
}
function abandonDrag() {
  const g = C.drag;
  if (!g || g.saving) return;
  C.drag = null;
  clearTimeout(g.timer);
  stopListening();
  clearDragMarks();
  flushDeferred(g.active);
}
async function finish(g) {
  g.saving = true;
  stopScrolling();
  if (g.kind === 'create' || g.kind === 'span') {
    const anchor = g.ghost || $('.calendar .drop');
    try { await newEvent({ start: g.start, end: g.end, allDay: g.kind === 'span', anchor }); } finally { endDrag(); }
    return;
  }
  if (g.start === g.e.start && g.end === g.e.end) return endDrag();
  await saveChange(g.e, { start: g.start, end: g.end }, g.kind === 'resize' ? 'resize' : 'move');
}
function replaceEvent(id, fresh) { const list = C.data && C.data.events; const i = list ? list.findIndex((x) => x.id === id) : -1; if (i >= 0 && fresh) list[i] = fresh; }
async function saveChange(e, next, what) {
  let scope = 'one';
  if (e.seriesId || e.recurring) {
    scope = await seriesChoice(t(what === 'resize' ? 'calendar.drag.seriesResize' : 'calendar.drag.seriesMove'), e);
    if (!scope) return endDrag();
  }
  const notify = await notifyGuests(e, 'update');
  if (notify === null) return endDrag();
  const before = { start: e.start, end: e.end, allDay: e.allDay };
  let saved;
  try {
    saved = await api('calendarUpdate', e.id, eventInput(e, next), { notify, etag: e.etag, scope });
  } catch (err) { endDrag(); toast(err.message, 5000); return reload(0); }
  replaceEvent(e.id, saved || { ...e, ...next });
  endDrag();
  reload(0);
  const label = t(what === 'resize' ? 'calendar.drag.resized' : 'calendar.drag.moved');
  // Undo puts back the one event it got back, with the same choice about the guests (contracts k).
  if (saved && scope === 'one') toast(label, { action: { label: t('common.actions.undo'), run: () => undoChange(saved, before, notify) } }); else toast(label);
}
async function undoChange(saved, before, notify) {
  try {
    const back = await api('calendarUpdate', saved.id, eventInput(saved, before), { notify, etag: saved.etag, scope: 'one' });
    if (!C.drag) { replaceEvent(saved.id, back); render(); }
    toast(t('calendar.drag.undone'));
  } catch (err) { toast(err.message, 5000); }
  reload(0);
}
function setView(view) {
  if (!['day', 'week', 'month', 'upcoming'].includes(view)) return;
  saveView(view);
  closePop();
  Object.assign(C, { search: null, mini: null, scroll: true });
  if (view === 'upcoming') C.upcomingDays = UPCOMING_DAYS;
  setSegmented($('.calendar .cal-head .segmented'), view);
  load();
}
function step(dir) {
  const view = shownView();
  if (view === 'upcoming') return;
  closePop();
  setViewDate(view === 'month' ? addMonths(C.date, dir) : addDays(C.date, dir * (view === 'day' ? 1 : 7)));
  C.mini = null;
  load();
}
function goToday() { closePop(); setViewDate(Date.now()); Object.assign(C, { mini: null, miniFocus: null, scroll: true }); load(); }
function togglePanel(name, focus) { if (C.panel === name) closePanel({ refocus: true }); else openPanel(name, { focus }); }
const CAL_ACTIONS = {
  today: goToday,
  prev: () => step(-1),
  next: () => step(1),
  sync: syncNow,
  goto: goToDate,
  search: () => (C.search ? closeSearch(true) : openSearch()),
  'search-close': () => closeSearch(true),
  'panel-close': () => closePanel({ refocus: true }),
  more: () => { C.upcomingDays = Math.min(C.upcomingDays + UPCOMING_DAYS, 12 * UPCOMING_DAYS); return load(); }
};
function onClick(ev) {
  if (ev.target.closest('.cal-panel-body')) return;
  const target = ev.target.closest('button, a, [data-cal-col], [data-cal-allday]');
  const swallow = C.swallow;
  C.swallow = false;
  if (!target) return;
  const d = target.dataset;
  if (d.href) { ev.preventDefault(); return void api('openExternal', d.href); }
  if (d.calView) return setView(d.calView);
  if (d.calPanel) return togglePanel(d.calPanel, ev.detail === 0);
  if (Object.hasOwn(CAL_ACTIONS, d.cal)) return CAL_ACTIONS[d.cal]();
  if (d.calNotice) return C.notices[d.calNotice]?.[Number(d.i)]?.actions?.[Number(d.j)]?.run();
  if (d.calReconnect) return reconnect(d.calReconnect);
  if (d.calDismiss) { prefs.dismissed[d.calDismiss] = true; savePrefs(); return render(); }
  if (d.calRetry) return void api('calendarSync', d.calRetry).catch((err) => toast(err.message, 5000));
  if (d.calServer) return ctx.openSettings('server', { id: d.calServer });
  if (d.calDay || d.calMore) { setViewDate(Number(d.calDay || d.calMore)); return setView('day'); }
  if (d.searchEv) return openEvent(d.searchEv, Number(d.start));
  if (d.request) return hooks.openRequest?.(d.request, target);
  if (d.ev) {
    const e = byId(d.ev);
    if (!e) return;
    if (C.pop === e.id) return closePop();
    return openPop(e, target, { focus: ev.detail === 0 });
  }
  if (swallow) return;
  if (d.calAllday) return newEvent({ start: Number(d.calAllday), allDay: true });
  if (!d.calCol) return;
  const half = Math.max(0, Math.min(47, Math.floor(((ev.clientY - target.getBoundingClientRect().top) / HOUR) * 2)));
  const start = parseLocal(dateValue(Number(d.calCol)), `${pad(Math.floor(half / 2))}:${half % 2 ? '30' : '00'}`);
  return newEvent({ start, end: start + (Number(calSettings().duration) || 60) * 60000 });
}
let bound = false;
function bind() {
  if (bound) return;
  const el = $('.calendar');
  if (!el) return;
  bound = true;
  const swallowListener = (ev) => {
    if (!swallowNext) return;
    swallowNext = false;
    C.swallow = false;
    ev.stopPropagation();
    ev.preventDefault();
  };
  el.addEventListener('click', swallowListener, true);
  el.addEventListener('click', onClick);
  el.addEventListener('dblclick', (ev) => {
    const cell = ev.target.closest('button') ? null : ev.target.closest('[data-cal-mday]');
    if (cell) newEvent({ start: Number(cell.dataset.calMday), allDay: true });
  });
  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('touchmove', (ev) => C.drag && C.drag.active && ev.preventDefault(), { passive: false });
  el.addEventListener('contextmenu', (ev) => C.drag && ev.preventDefault());
  $('.sidebar')?.addEventListener('contextmenu', (ev) => {
    const row = ev.target.closest('[data-cal-toggle]');
    if (!row || !$('.shell.calendar-mode')) return;
    ev.preventDefault();
    const r = row.getBoundingClientRect();
    const onRow = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
    calendarMenu(row.dataset.calToggle, row, onRow ? { x: ev.clientX, y: ev.clientY } : null);
  });
}
export function onKey(ev) { // The calendar's keys; true when the key was its own. Mail keys don't reach a hidden mailbox.
  const key = ev.key.toLowerCase();
  const ctrl = ev.ctrlKey || ev.metaKey;
  const e = C.pop && byId(C.pop);
  const typing = ev.target && (ev.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName));
  const handled = (fn) => (fn(), true);
  if (ev.key === 'Escape' && C.drag && cancelDrag()) return true;
  if (ev.key === 'Escape' && C.pop) return handled(() => closePop(true));
  if (typing) return false;
  if (ev.key === 'Escape' && C.panel && ev.target.closest?.('.cal-panel')) return handled(() => closePanel({ refocus: true }));
  if (ev.key === 'Escape' && C.search) return handled(() => closeSearch(true));
  if (!ctrl && !ev.altKey && ev.target.dataset?.miniDay && ev.target.closest?.('.sidebar .cal-mini') && sideMiniKey(ev)) return true;
  if (e && !ctrl && ((ev.key === 'Delete' && e.canDelete) || (key === 'e' && e.canEdit))) return handled(() => (ev.key === 'Delete' ? removeEvent(e) : editEvent(e)));
  if ((ctrl && key === 'n' && !ev.shiftKey) || (!ctrl && !ev.altKey && (key === 'n' || key === 'c'))) return handled(() => newEvent());
  if (ev.key === 'F5') return handled(() => syncNow());
  if (ctrl && key === 'z' && !ev.shiftKey && !ev.altKey) return runToastAction();
  if (ctrl || ev.altKey) return false;
  const inControl = ev.target.closest?.('[role="tablist"], .cal-pop, .cal-mini, .cal-panel, .menu');
  if (key === 't') goToday();
  else if ((ev.key === 'ArrowLeft' && !inControl) || key === 'k') step(-1);
  else if ((ev.key === 'ArrowRight' && !inControl) || key === 'j') step(1);
  else if (key === 'd') setView('day');
  else if (key === 'w') setView('week');
  else if (key === 'm') setView('month');
  else if (key === 'u') setView('upcoming');
  else if (key === 'g') goToDate();
  else if (ev.key === '/') openSearch(); else if (key === 'a' && hooks.panels.free) togglePanel('free', true); else return false;
  return true;
}
setInterval(() => {
  if (!C.open) return;
  if (followToday()) return reload(0);
  if (shownView() === 'upcoming' && !C.search) render();
  const line = $('.calendar .cal-now');
  if (line) line.style.top = `${px(minutes(Date.now()))}px`;
}, 30000);
