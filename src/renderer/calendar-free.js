import { t, getLocale } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, toast } from './ui.js';
import { C, ctx, hooks, prefs, savePrefs, setViewDate, cap, duration, calSettings, account, FREE_LENGTHS, FREE_RANGES, pcZone, freeRange, zoneOptions } from './calendar-shared.js';
import { setHighlight, setBooking, setNotices, openEvent, openRequest } from './calendar.js';

const saved = prefs.free && typeof prefs.free === 'object' ? prefs.free : {};
const F = {
  length: FREE_LENGTHS.includes(saved.length) ? saved.length : 30,
  range: FREE_RANGES.includes(saved.range) ? saved.range : 'week',
  hours: ['booking', 'working', 'any'].includes(saved.hours) ? saved.hours : null,
  zone: typeof saved.zone === 'string' ? saved.zone : null,
  host: null, result: null, error: null, busy: false, seq: 0, showChecked: false, timer: null
};
const bookingOn = () => Boolean(C.booking && C.booking.status === 'on');
const bookingUrl = () => (bookingOn() && C.booking.url) || ctx?.S?.data?.bookingUrl || null;
const hoursNow = () => (F.hours === 'booking' && !bookingOn() ? 'working' : F.hours || (bookingOn() ? 'booking' : 'working'));
const zoneNow = () => F.zone || pcZone();
const isOpen = () => C.panel === 'free' && F.host && F.host.isConnected;
const bookingZone = () => (bookingOn() && C.booking.settings && C.booking.settings.timeZone) || null;
const canBlock = () => Boolean(bookingZone() && zoneNow() === bookingZone());
const zoneName = (zone) => zone.replace(/_/g, ' ');
function remember() { prefs.free = { length: F.length, range: F.range, hours: F.hours, zone: F.zone }; savePrefs(); }
const formatter = (zone, options) => new Intl.DateTimeFormat(getLocale(), { timeZone: zone, ...options });
function dateKey(ms, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
const clock = (ms, zone) => formatter(zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
const dayTitle = (ms, zone) => cap(formatter(zone, { weekday: 'long', day: 'numeric', month: 'long' }).format(ms));
function nextMidnight(ms, zone) {
  const key = dateKey(ms, zone);
  let [lo, hi] = [ms, ms + 26 * 3600000];
  while (hi - lo > 60000) { const mid = lo + Math.floor((hi - lo) / 2); if (dateKey(mid, zone) === key) lo = mid; else hi = mid; }
  return Math.floor(hi / 60000) * 60000;
}
function days(windows, zone) {
  const out = new Map();
  for (const [start, end] of windows) {
    for (let s = start; s < end; ) {
      const midnight = nextMidnight(s, zone);
      const e = Math.min(end, midnight);
      const key = dateKey(s, zone);
      if (!out.has(key)) out.set(key, { key, start: s, items: [] });
      out.get(key).items.push([s, e, e === midnight]);
      s = e;
    }
  }
  return [...out.values()];
}
const zoneHelp = () => (zoneNow() === pcZone() ? t('calendar.free.zoneHelpHere') : t('calendar.free.zoneHelpOther', { zone: zoneName(pcZone()) }));
const drawZoneHelp = () => { const help = F.host && F.host.querySelector('#free-zone-help'); if (help) help.textContent = zoneHelp(); };
const options = (list, current) => list.map(([v, label]) => `<option value="${v}"${v === current ? ' selected' : ''}>${esc(label)}</option>`).join('');
const linkBtn = (act, label, extra = '') => `<button class="link-btn${extra}" data-free-act="${act}">${esc(label)}</button>`;
const note = (cls, text, role = 'status') => `<div class="free-note ${cls}" role="${role}">${text}</div>`;
function controlsHtml() {
  const lengthButtons = FREE_LENGTHS.map((n) => `<button role="radio" aria-checked="${n === F.length}" data-free-length="${n}" title="${esc(duration(n * 60000))}">${n}</button>`).join('');
  const rangeLabel = { days7: t('calendar.free.range7'), week: t('calendar.free.rangeThisWeek'), next: t('calendar.free.rangeNextWeek'), days14: t('calendar.free.range14') };
  const hourOptions = [bookingOn() ? ['booking', t('calendar.free.hoursBooking')] : null, ['working', t('calendar.free.hoursWorking')], ['any', t('calendar.free.hoursAny')]];
  return `<div class="free-form"> <span class="free-label" id="free-length">${esc(t('calendar.free.length'))}</span>
      <div class="free-lengths" role="radiogroup" aria-labelledby="free-length">${lengthButtons}<span class="free-unit" aria-hidden="true">min</span></div>
      <label class="free-label" for="free-range">${esc(t('calendar.free.range'))}</label>
      <select id="free-range" data-free="range">${options(FREE_RANGES.map((r) => [r, rangeLabel[r]]), F.range)}</select>
      <label class="free-label" for="free-hours">${esc(t('calendar.free.hours'))}</label> <select id="free-hours" data-free="hours">${options(hourOptions.filter(Boolean), hoursNow())}</select>
      <label class="free-label" for="free-zone">${esc(t('calendar.free.zone'))}</label>
      <select id="free-zone" data-free="zone" aria-describedby="free-zone-help">${zoneOptions(zoneNow(), bookingZone() ? [bookingZone()] : [], { plain: true })}</select>
      <span class="free-help" id="free-zone-help">${esc(zoneHelp())}</span> </div> <div class="free-result" aria-live="polite"></div>`;
}
function checkedHtml(r) {
  const n = r.checked.length;
  const change = linkBtn('settings', t('calendar.free.checkedChange'));
  if (!n && !r.failed.length) return note('warn', `${esc(t('calendar.free.checkedNone'))} ${change}`);
  const list = F.showChecked
    ? `<ul class="free-checked">${r.checked.map((c) => `<li><span class="free-cal">${esc(c.name)}</span><span class="free-cal-mail">${esc(c.email)}</span></li>`).join('')} <li>${change}</li></ul>`
    : '';
  return `<button class="link-btn free-checked-toggle" data-free-act="checked" aria-expanded="${F.showChecked}">${esc(t('calendar.free.checked', { count: n }))}${icons.chevronDown}</button>${list}`;
}
function dayHtml(d, zone, allDay, blockable) {
  const allDays = allDay.map((a) => `<li class="free-allday">${esc(t('calendar.free.allDay', { title: a.title || t('calendar.event.noTitle') }))}</li>`).join('');
  const slots = d.items.map(([s, e, toMidnight]) => `<li><button class="free-slot" data-free-day="${s}" title="${esc(t('calendar.free.show'))}"><span class="free-time">${esc(clock(s, zone))} – ${esc(toMidnight ? '24:00' : clock(e, zone))}</span><span class="free-len">${esc(duration(e - s))}</span></button></li>`).join('');
  const block = blockable ? `<button class="link-btn free-block" data-free-block="${esc(d.key)}" data-free-at="${d.start}" aria-label="${esc(t('calendar.free.blockLabel', { date: dayTitle(d.start, zone) }))}">${esc(t('calendar.free.block'))}</button>` : '';
  return `<section class="free-day"><div class="free-day-head"><h3>${esc(dayTitle(d.start, zone))}</h3>${block}</div><ul>${allDays}${slots}</ul></section>`;
}
function resultHtml() {
  const r = F.result;
  if (F.error) return note('error', esc(F.error), 'alert');
  if (!r) return `<div class="free-loading"><span class="spinner"></span>${esc(t('calendar.free.loading'))}</div>`;
  const zone = r.timeZone || zoneNow();
  const failed = r.failed.map((f) => note('warn', esc(t('calendar.free.failed', { email: f.email })))).join('');
  const url = bookingUrl();
  const actions = `<div class="free-actions"> <button class="btn sm secondary" data-free-act="copy" ${r.lines.length ? '' : 'disabled'}>${icons.notes}${esc(t('calendar.free.copyText'))}</button>
      ${url ? `<button class="btn sm secondary" data-free-act="link">${icons.link}${esc(t('calendar.free.copyLink'))}</button>` : ''} </div>`;
  const list = days(r.windows, zone);
  const blockable = canBlock() && zone === bookingZone();
  const body = list.length
    ? list.map((d) => dayHtml(d, zone, r.allDay.filter((a) => a.startDate <= d.key && d.key < a.endDate), blockable)).join('')
    : `<p class="free-empty">${esc(t('calendar.free.empty', { length: duration(F.length * 60000) }))}</p>`;
  const zoneNote = list.length && bookingZone() && !canBlock() ? `<p class="free-zone-note">${esc(t('calendar.free.blockZone'))} ${linkBtn('booking-zone', t('calendar.free.blockZoneAction', { zone: zoneName(bookingZone()) }))}</p>` : '';
  return `<div class="free-status">${checkedHtml(r)}${failed}</div>${actions}<div class="free-days ${F.busy ? 'busy' : ''}">${body}${zoneNote}</div>`;
}
function drawResult() {
  const box = F.host && F.host.querySelector('.free-result');
  if (!box) return;
  const focused = box.contains(document.activeElement) ? document.activeElement : null;
  const keep = focused && (focused.dataset.freeAct || focused.dataset.freeBlock || focused.dataset.freeDay);
  box.innerHTML = resultHtml();
  if (keep) box.querySelector(`[data-free-act="${CSS.escape(keep)}"], [data-free-block="${CSS.escape(keep)}"], [data-free-day="${CSS.escape(keep)}"]`)?.focus({ preventScroll: true });
}
async function refresh() {
  if (!isOpen()) return;
  clearTimeout(F.timer);
  const seq = ++F.seq;
  F.busy = true;
  drawResult();
  const range = freeRange(F.range, calSettings());
  try {
    const result = await api('calendarFree', { start: range.start, end: range.end, length: F.length, hours: hoursNow(), timeZone: zoneNow() });
    if (seq !== F.seq || !isOpen()) return;
    [F.result, F.error] = [result, null];
    setHighlight(result.windows);
  } catch (err) { if (seq !== F.seq || !isOpen()) return; [F.result, F.error] = [null, err.message]; setHighlight(null); }
  F.busy = false;
  drawResult();
}
const refreshSoon = (ms = 400) => { clearTimeout(F.timer); F.timer = setTimeout(refresh, ms); };
const listeners = () => [['click', onClick], ['change', onChange], ['keydown', onKeydown]];
function render(host) {
  if (F.host && F.host !== host) close();
  F.host = host;
  host.classList.add('free-panel');
  host.innerHTML = controlsHtml();
  if (!host.dataset.freeBound) { host.dataset.freeBound = '1'; for (const [type, fn] of listeners()) host.addEventListener(type, fn); }
  drawResult();
  refresh();
}
function close() {
  clearTimeout(F.timer);
  F.seq++;
  if (F.host) { for (const [type, fn] of listeners()) F.host.removeEventListener(type, fn); delete F.host.dataset.freeBound; }
  Object.assign(F, { host: null, result: null, error: null, busy: false });
}
function onChange(ev) {
  const what = ev.target.dataset.free;
  if (!what) return;
  if (what === 'range') F.range = ev.target.value;
  if (what === 'hours') F.hours = ev.target.value;
  if (what === 'zone') { F.zone = ev.target.value === pcZone() ? null : ev.target.value; drawZoneHelp(); }
  remember();
  refresh();
}
function setLength(n) {
  F.length = n;
  remember();
  F.host.querySelectorAll('[data-free-length]').forEach((b) => b.setAttribute('aria-checked', String(Number(b.dataset.freeLength) === n)));
  refresh();
}
function onKeydown(ev) {
  const b = ev.target.closest && ev.target.closest('[data-free-length]');
  if (!b || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(ev.key)) return;
  ev.preventDefault();
  const i = FREE_LENGTHS.indexOf(Number(b.dataset.freeLength));
  const next = FREE_LENGTHS[(i + (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 1) + FREE_LENGTHS.length) % FREE_LENGTHS.length];
  setLength(next);
  F.host.querySelector(`[data-free-length="${next}"]`)?.focus();
}
async function copy(text, done) { try { await navigator.clipboard.writeText(text); toast(done); } catch (err) { toast(err.message, 5000); } }
async function saveOverride(date, value) {
  try { applyBooking(await api('bookingSave', { overrides: { [date]: value } })); return true; } catch (err) { toast(err.message, 6000); return false; }
}
async function blockDay(date, at) {
  if (!canBlock()) return;
  const before = C.booking?.settings?.overrides ? C.booking.settings.overrides[date] : undefined;
  const label = Number.isFinite(at) ? dayTitle(at, zoneNow()) : date;
  if (!(await saveOverride(date, []))) return;
  refresh();
  toast(t('calendar.free.blocked', { date: label }), {
    action: { label: t('common.actions.undo'), run: async () => { await saveOverride(date, Array.isArray(before) ? before : null); refresh(); } }
  });
}
function onClick(ev) {
  const b = ev.target.closest('button');
  if (!b || !F.host.contains(b)) return;
  if (b.dataset.freeLength) return setLength(Number(b.dataset.freeLength));
  if (b.dataset.freeBlock) return blockDay(b.dataset.freeBlock, Number(b.dataset.freeAt));
  if (b.dataset.freeDay) {
    setViewDate(Number(b.dataset.freeDay));
    C.mini = null;
    C.scroll = true;
    if (prefs.view === 'upcoming' || prefs.view === 'month') { prefs.view = 'week'; savePrefs(); }
    hooks.reload(0);
    return;
  }
  const act = b.dataset.freeAct;
  if (act === 'copy') {
    const r = F.result;
    if (r && r.lines.length) copy([...r.lines, t('calendar.free.zoneLine', { zone: r.timeZone })].join('\n'), t('calendar.free.copied'));
  } else if (act === 'link') {
    const url = bookingUrl();
    if (url) copy(url, t('calendar.free.linkCopied'));
  } else if (act === 'checked') {
    F.showChecked = !F.showChecked;
    drawResult();
  } else if (act === 'settings') ctx.openSettings('calendar');
  else if (act === 'booking-zone') {
    const zone = bookingZone();
    if (!zone) return;
    F.zone = zone === pcZone() ? null : zone;
    remember();
    const select = F.host.querySelector('[data-free="zone"]');
    if (select) select.value = zone;
    drawZoneHelp();
    select?.focus();
    refresh();
  }
}
hooks.panels.free = { title: () => t('calendar.free.title'), render, close };
window.mail.on(({ type }) => { if (type === 'calendar' && isOpen()) refreshSoon(); });
async function reconnect(accountId) {
  const google = account(accountId)?.kind === 'google' || ctx.S.data?.accounts.find((a) => a.id === accountId)?.provider === 'google';
  if (!google) return ctx.openSettings('server', { id: accountId });
  if (!ctx.S.data.googleAvailable) return toast(t('errors.google.notConfigured'), 6000);
  toast(t('setup.google.waitToast'), 60000);
  try { await api('googleReauth', accountId); toast(t('setup.google.signedIn')); } catch (err) { toast(err.message, 6000); }
}
function calendarNotice(n, state) { // A booking notice from main as a calendar notice; each button does what contracts k says.
  const item = [...(state.bookings || []), ...(state.requests || [])].find((b) => b.id === n.bookingId);
  const act = async (fn) => {
    try { const next = await fn(); if (next && typeof next === 'object' && next.status) applyBooking(next); } catch (err) { toast(err.message, 6000); }
  };
  const run = (action) => {
    if (action === 'takeover') return act(() => api('bookingTakeover'));
    if (action === 'video') return ctx.openSettings('video');
    if (action === 'reconnect') return n.accountId ? reconnect(n.accountId) : null;
    if (action === 'open') return item && item.eventId ? openEvent(item.eventId, item.start) : n.bookingId ? openRequest(n.bookingId) : null;
    if (action === 'cancel') return item && hooks.cancelBooking ? hooks.cancelBooking({ allDay: false, start: item.start, end: item.end }, item) : null;
    if (action === 'keep' || action === 'dismiss') return act(() => api('bookingAction', n.id, action));
    return null;
  };
  return {
    id: `booking:${n.id}`,
    tone: n.tone === 'error' || n.tone === 'warn' ? n.tone : 'info',
    title: String(n.title || ''),
    text: String(n.text || ''),
    actions: (n.actions || []).map((a, i, list) => ({ label: String(a.label || ''), primary: i === list.length - 1 && a.action !== 'dismiss', run: () => run(a.action) }))
  };
}
export function applyBooking(state) {
  const s = state && typeof state === 'object' ? state : null;
  setBooking(s);
  setNotices('booking', s && Array.isArray(s.notices) ? s.notices.map((n) => calendarNotice(n, s)) : []);
  if (ctx?.S?.data) ctx.S.data.bookingUrl = s && s.status === 'on' ? s.url || null : null;
  if (!isOpen()) return;
  const hours = F.host.querySelector('[data-free="hours"]');
  if (hours && Boolean(hours.querySelector('option[value="booking"]')) !== bookingOn()) { F.host.innerHTML = controlsHtml(); refresh(); } else drawResult();
}
