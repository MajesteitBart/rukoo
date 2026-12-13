import { t, getLocale } from './i18n.js';
import { esc, $, hhmm } from './ui.js';

export const DAY = 86400000;
export const UPCOMING_DAYS = 30;
export const NARROW = 560;
export const prefs = { view: 'week', visible: {}, dismissed: {}, calendar: null, ...readPrefs() };
function readPrefs() { try { return JSON.parse(localStorage.getItem('rukoo.calendar') || '{}'); } catch (_) { return {}; } }
export const savePrefs = () => localStorage.setItem('rukoo.calendar', JSON.stringify(prefs));
export const C = {
  open: false, date: startOfDay(Date.now()), data: null, pop: null, popIndex: 0, upcomingDays: UPCOMING_DAYS, scroll: true, swallow: false,
  today: startOfDay(Date.now()), mini: null, miniFocus: null, drag: null, search: null, panel: null, highlight: null, notices: {}, booking: null
};
export let ctx = null;
export const setContext = (context) => { ctx = context; };
export const hooks = { reload: () => {}, openRequest: null, cancelBooking: null, panels: {} };
const CALENDAR_DEFAULTS = { // ---------- calendar settings ---------- settings.calendar as main keeps it (contracts d), every field filled in, also before main keeps it at all.
  visible: {}, availability: {}, colors: {}, weekStart: null, weekends: true, workDays: [1, 2, 3, 4, 5], workStart: '09:00', workEnd: '17:00',
  duration: 60, reminder: 10, notify: true, notifiedUpgrade: false
};
const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
export function calSettings() {
  const saved = ctx?.S?.data?.settings?.calendar;
  if (!isMap(saved)) return CALENDAR_DEFAULTS;
  const out = { ...CALENDAR_DEFAULTS, ...saved };
  for (const k of ['visible', 'availability', 'colors']) if (!isMap(out[k])) out[k] = {};
  if (!Array.isArray(out.workDays)) out.workDays = CALENDAR_DEFAULTS.workDays;
  return out;
}
export function setCalSettings(saved) { if (isMap(saved) && ctx?.S?.data?.settings) ctx.S.data.settings.calendar = saved; }
export function clockMinutes(text, fallback = 0) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || ''));
  return m ? Math.min(1440, Number(m[1]) * 60 + Number(m[2])) : fallback;
}
export function startOfDay(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
export function addDays(ts, n) { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime(); }
export function setViewDate(day) { C.date = startOfDay(day); C.today = startOfDay(Date.now()); }
const chosenStart = (d) => (d === 0 || d === 1 || d === 6 ? d : null);
function localeFirstDay() {
  try {
    const locale = new Intl.Locale(getLocale());
    const info = typeof locale.getWeekInfo === 'function' ? locale.getWeekInfo() : locale.weekInfo;
    return info && info.firstDay ? info.firstDay % 7 : 1;
  } catch (_) { return 1; }
}
function weekFrom(ts, first) { const day = startOfDay(ts); return addDays(day, -((new Date(day).getDay() - first + 7) % 7)); }
export const firstWeekday = () => chosenStart(calSettings().weekStart) ?? localeFirstDay();
export const weekStart = (ts) => weekFrom(ts, firstWeekday());
export const monthStart = (ts) => new Date(new Date(ts).getFullYear(), new Date(ts).getMonth(), 1).getTime();
export function addMonths(ts, n) {
  const d = new Date(ts);
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
  return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last)).getTime();
}
export function shownDays(start, count = 7) {
  const all = Array.from({ length: count }, (_, i) => addDays(start, i));
  if (calSettings().weekends !== false) return all;
  const workweek = all.filter((d) => ![0, 6].includes(new Date(d).getDay()));
  return workweek.length ? workweek : all;
}
export const dayIndex = (ts, from) => Math.round((startOfDay(ts) - from) / DAY);
export const minutes = (ts) => new Date(ts).getHours() * 60 + new Date(ts).getMinutes();
export const fmt = (ts, options) => new Intl.DateTimeFormat(getLocale(), options).format(new Date(ts));
export const cap = (s) => s.replace(/^./, (c) => c.toUpperCase());
export const pad = (n) => String(n).padStart(2, '0');
export const dateValue = (ts) => `${new Date(ts).getFullYear()}-${pad(new Date(ts).getMonth() + 1)}-${pad(new Date(ts).getDate())}`;
export const timeValue = (ts) => `${pad(new Date(ts).getHours())}:${pad(new Date(ts).getMinutes())}`;
export function parseLocal(date, time = '00:00') {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  return new Date(y, m - 1, d, h || 0, min || 0).getTime();
}
export const keptInstant = (ms, date, time) => (Number.isFinite(ms) && dateValue(ms) === date && timeValue(ms) === time ? ms : parseLocal(date, time));
export const inlineDay = (ts) => fmt(ts, { weekday: 'long', day: 'numeric', month: 'long' });
export const longDay = (ts) => cap(inlineDay(ts));
export function whenText(e) {
  if (e.allDay) { const last = addDays(e.end, -1); return startOfDay(last) === startOfDay(e.start) ? longDay(e.start) : `${longDay(e.start)} – ${longDay(last)}`; }
  if (startOfDay(e.start) === startOfDay(e.end - 1)) return `${longDay(e.start)}, ${hhmm(e.start)} – ${hhmm(e.end)}`;
  return `${longDay(e.start)}, ${hhmm(e.start)} – ${longDay(e.end)}, ${hhmm(e.end)}`;
}
export const key = (accountId, calendarId) => `${accountId}\n${calendarId}`;
export const accounts = () => (C.data && C.data.accounts) || [];
export const account = (id) => accounts().find((a) => a.id === id);
export const calendarOf = (e) => account(e.accountId)?.calendars.find((c) => c.id === e.calendarId) || null;
export const titleOf = (e) => e.title || t('calendar.event.noTitle');
export const colorOf = (id) => (/^#[0-9a-f]{3,8}$/i.test(account(id)?.color || '') ? account(id).color : 'var(--accent)');
const HEX = /^#[0-9a-f]{6}$/i;
export function calendarColor(accountId, cal) {
  const picked = cal ? calSettings().colors[key(accountId, cal.id)] : null;
  return HEX.test(picked || '') ? picked : ownColor(accountId, cal);
}
export const eventColor = (e) => calendarColor(e.accountId, calendarOf(e));
export function ownColor(accountId, cal) {
  if (cal && HEX.test(cal.defaultColor || '')) return cal.defaultColor;
  if (cal && HEX.test(cal.providerColor || '')) return cal.providerColor;
  return colorOf(accountId);
}
export function isVisible(accountId, cal) { // Settings keeps the eye toggle (contracts d); older localStorage choices still count for calendars Settings lacks.
  const k = key(accountId, cal.id);
  const chosen = calSettings().visible;
  if (Object.hasOwn(chosen, k)) return chosen[k] !== false;
  if (Object.hasOwn(prefs.visible, k)) return prefs.visible[k] !== false;
  return typeof cal.visible === 'boolean' ? cal.visible : cal.selected !== false;
}
export function countsForAvailability(accountId, cal) {
  const k = key(accountId, cal.id);
  const chosen = calSettings().availability;
  if (Object.hasOwn(chosen, k)) return chosen[k] === true;
  if (typeof cal.availability === 'boolean') return cal.availability;
  return Boolean(cal.writable && (cal.primary || cal.owned));
}
export function eventInput(e, changes = {}) { // The full calendarUpdate input from an event with some fields changed, so a change never blanks another field.
  const v = {
    accountId: e.accountId, calendarId: e.calendarId, title: e.title || '', location: e.location || '', description: e.description || '',
    allDay: Boolean(e.allDay), start: e.start, end: e.end, ...changes
  };
  if (v.allDay) Object.assign(v, { startDate: dateValue(v.start), endDate: dateValue(v.end) }); else { delete v.startDate; delete v.endDate; }
  return v;
}
const allEvents = () => (C.data && C.data.events) || [];
export const events = () => allEvents().filter((e) => calendarOf(e) && isVisible(e.accountId, calendarOf(e)));
export const byId = (id) => allEvents().find((e) => e.id === id) || null;
export function shownView() {
  if (prefs.view !== 'week') return prefs.view;
  const width = ($('.calendar .cal-body') || $('.calendar'))?.clientWidth || 0;
  return width && width < NARROW ? 'day' : 'week';
}
export function range(view = shownView()) {
  if (view === 'day') return { start: C.date, end: addDays(C.date, 1) };
  if (view === 'week') return { start: weekStart(C.date), end: addDays(weekStart(C.date), 7) };
  if (view === 'month') {
    const first = monthStart(C.date);
    const start = weekStart(first);
    const last = addDays(monthStart(addMonths(first, 1)), -1);
    return { start, end: addDays(start, 7 * (Math.floor(dayIndex(last, start) / 7) + 1)) };
  }
  const start = startOfDay(Date.now());
  return { start, end: addDays(start, C.upcomingDays) };
}
export const linkify = (text) => esc(text).replace(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)]/g, (url) => `<a href="#" data-href="${url}">${url}</a>`);
export function duration(ms) {
  const total = Math.round(ms / 60000);
  const parts = { hours: Math.floor(total / 60), minutes: total % 60 };
  if (!parts.hours) delete parts.hours;
  if (!parts.minutes && parts.hours) delete parts.minutes;
  try {
    return new Intl.DurationFormat(getLocale(), { style: 'short' }).format(parts);
  } catch (_) { return `${parts.hours ? `${parts.hours} h ` : ''}${parts.minutes ? `${parts.minutes} min` : ''}`.trim(); }
}
export function fromNow(ms) {
  const minutesAway = Math.max(1, Math.round(ms / 60000));
  const rtf = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto', style: 'short' });
  return minutesAway < 60 ? rtf.format(minutesAway, 'minute') : rtf.format(Math.round(minutesAway / 60), 'hour');
}
export const FREE_LENGTHS = [15, 30, 45, 60, 90];
export const FREE_RANGES = ['days7', 'week', 'next', 'days14'];
export const pcZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) { return 'UTC'; } };
export function freeRange(kind, calendar, now = Date.now()) {
  const today = startOfDay(now);
  const week = weekFrom(now, chosenStart(calendar?.weekStart) ?? localeFirstDay());
  if (kind === 'next') return { start: addDays(week, 7), end: addDays(week, 14) };
  if (kind === 'days7') return { start: now, end: addDays(today, 7) };
  if (kind === 'days14') return { start: now, end: addDays(today, 14) };
  return { start: now, end: addDays(week, 7) };
}
export function zoneOptions(selected, extra = [], { plain = false } = {}) {
  let all;
  try { all = Intl.supportedValuesOf('timeZone'); } catch (_) { all = []; }
  const here = pcZone();
  const first = [here, ...extra.filter((z) => z && z !== here)];
  const rest = all.filter((z) => !first.includes(z));
  if (selected && !first.includes(selected) && !rest.includes(selected)) first.push(selected);
  const option = (z) => `<option value="${esc(z)}"${z === selected ? ' selected' : ''}>${esc(z === here && !plain ? t('calendar.free.zoneHere', { zone: z }) : z.replace(/_/g, ' '))}</option>`;
  return `${first.map(option).join('')}<option disabled>──────────</option>${rest.map(option).join('')}`;
}
