'use strict'; // Desktop reminders: every 30 seconds, and on wake or unlock, shows what reminders.js says fell due since the last check.
const path = require('path');
const { t, getLocale } = require('../../i18n');
const { due, readRange, loadState, saveState, since, unfired, record } = require('./reminders');
const { calendarKey } = require('./index');
const MINUTE = 60000;
const TICK = 30 * 1000;
const READ_EVERY = 15 * MINUTE;
const LOOK_BACK = 15 * MINUTE; // a read that brings an event after its reminder time still reminds of it
const REREAD_AFTER = 2000; // a burst of local changes reads the account once
const MAX_LINES = 4;
const SAVE_EVERY = 5 * MINUTE; // reminders.json when nothing showed; a reminder that shows is written at once
const keyOf = (e) => calendarKey(e.accountId, e.calendarId);
function splice(list, accountId, start, end, events) { // the account's events in [start, end) replaced by fresher ones; one with the same id wherever it was
  const ids = new Set(events.map((e) => e.id));
  return list.filter((e) => e.accountId !== accountId || (!ids.has(e.id) && (e.end <= start || e.start >= end))).concat(events);
}
function later(runner, accountId, job) {
  const timer = setTimeout(() => { runner.rereads.delete(accountId); job().catch(() => {}); }, REREAD_AFTER);
  if (timer.unref) timer.unref(); runner.rereads.set(accountId, timer);
}
class ReminderRunner {
  // notify(list): shows the reminders (main.js). powerMonitor: Electron's, or null. now: the clock, for tests.
  constructor({ calendars, engine, dataDir, notify, powerMonitor = null, now = Date.now }) {
    Object.assign(this, { calendars, engine, file: path.join(dataDir, 'reminders.json'), notify, powerMonitor, now });
    Object.assign(this, { state: null, events: [], readAt: 0, range: null, timer: null, rereads: new Map(), running: null, listeners: [], savedAt: null });
  }
  start() {
    if (this.timer) return;
    this.state = loadState(this.file);
    this.timer = setInterval(() => this.tick().catch(() => {}), TICK); if (this.timer.unref) this.timer.unref();
    const on = (emitter, event, fn) => {
      if (!emitter || typeof emitter.on !== 'function') return;
      emitter.on(event, fn); this.listeners.push(() => emitter.removeListener(event, fn));
    };
    const wake = () => this.tick().catch(() => {}); // after sleep the interval may not have run for hours
    on(this.powerMonitor, 'resume', wake); on(this.powerMonitor, 'unlock-screen', wake);
    on(this.calendars, 'changed', (c) => this.changed(c));
    on(this.calendars, 'synced', (s) => { // a read of several accounts may still be waiting on another provider: apply the newer cache after it
      if (!s) return;
      if (this.running) this.running.then(() => this.timer && this.synced(s.accountId)).catch(() => {});
      else this.synced(s.accountId);
    });
    this.tick().catch(() => {});
  }
  stop() {
    clearInterval(this.timer); this.timer = null;
    for (const timer of this.rereads.values()) clearTimeout(timer);
    this.rereads.clear();
    for (const off of this.listeners.splice(0)) off();
    this.flush();
  }
  flush() {
    if (!this.state) return;
    try { saveState(this.file, this.state); this.savedAt = this.now(); } catch (_) {} // a full disk: at worst a reminder shows again
  }
  async read() {
    const now = this.now(); const range = readRange({ to: now + READ_EVERY, now });
    const { events, failed } = await this.calendars.read({ start: range.start, end: range.end, lastKnown: true });
    const failedIds = new Set(failed.map((f) => f.accountId)); // an unreadable account keeps the events it had; one not read yet reminds from the cache
    const had = new Set(this.events.filter((e) => failedIds.has(e.accountId)).map((e) => e.accountId));
    this.events = [...events.filter((e) => !had.has(e.accountId)), ...this.events.filter((e) => had.has(e.accountId))];
    this.readAt = now; this.range = range;
  }
  synced(accountId) { // a sync covers the calendar view, which may be narrower than the reminder horizon: the rest is read again
    if (!this.range) return;
    const fresh = typeof this.calendars.syncedEvents === 'function' ? this.calendars.syncedEvents(accountId, this.range) : null;
    if (fresh) this.events = splice(this.events, accountId, fresh.start, fresh.end, fresh.events);
    const { start: needStart, end: needEnd } = this.range; if (needStart >= needEnd) return;
    const gaps = !fresh || fresh.end <= needStart || fresh.start >= needEnd ? [{ start: needStart, end: needEnd }]
      : [fresh.start > needStart && { start: needStart, end: fresh.start }, fresh.end < needEnd && { start: fresh.end, end: needEnd }].filter(Boolean);
    if (gaps.length && !this.rereads.has(accountId)) this.rereadGaps(accountId, gaps);
  }
  rereadGaps(accountId, gaps) {
    if (!accountId || !this.timer || !gaps.length) return;
    later(this, accountId, () => this.readAccountRanges(accountId, gaps));
  }
  async readAccountRanges(accountId, ranges) {
    while (this.running) await this.running.catch(() => {});
    const acc = this.calendars.list().find((a) => a.id === accountId);
    if (!acc || !acc.calendars.length || !this.timer || !this.range) return;
    const calendars = acc.calendars.map((c) => calendarKey(acc.id, c.id));
    for (const r of ranges) {
      const { events, failed } = await this.calendars.read({ start: r.start, end: r.end, calendars, maxAgeMs: 0 });
      while (this.running) await this.running.catch(() => {}); // a periodic read that ran meanwhile goes first, so its older snapshot can't erase this slice
      if (!this.timer || !this.range) return;
      if (!failed.length) this.events = splice(this.events, accountId, r.start, r.end, events);
    }
  }
  reread(accountId) {
    if (!accountId || !this.timer) return;
    clearTimeout(this.rereads.get(accountId));
    later(this, accountId, () => this.readAccount(accountId));
  }
  async readAccount(accountId) {
    while (this.running) await this.running.catch(() => {});
    const acc = this.calendars.list().find((a) => a.id === accountId);
    if (!acc || !acc.calendars.length || !this.timer || !this.range) return;
    const range = readRange({ to: this.now() + READ_EVERY, now: this.now() });
    const { events, failed } = await this.calendars.read({ start: range.start, end: range.end, calendars: acc.calendars.map((c) => calendarKey(acc.id, c.id)), maxAgeMs: 0 });
    while (this.running) await this.running.catch(() => {});
    if (!this.timer || !this.range || failed.length) return;
    this.events = [...this.events.filter((e) => e.accountId !== accountId), ...events];
  }
  changed(c) {
    if (!c) return;
    const gone = new Set([c.previous && c.previous.id, c.event && c.event.id].filter(Boolean));
    this.events = this.events.filter((e) => !gone.has(e.id));
    if (c.event && c.kind !== 'remove') this.events.push(c.event);
    this.reread(c.accountId);
  }
  tick() {
    if (this.running) return this.running;
    this.running = this.check().finally(() => { this.running = null; });
    return this.running;
  }
  async check() {
    if (!this.state) this.state = loadState(this.file);
    let now = this.now();
    if (!this.range || now - this.readAt >= READ_EVERY || now + TICK > this.range.end) { await this.read().catch(() => {}); now = this.now(); }
    const settings = (this.engine.settings && this.engine.settings.calendar) || {}; const cals = new Map();
    for (const acc of this.calendars.list()) for (const c of acc.calendars) cals.set(calendarKey(acc.id, c.id), c);
    const last = Number.isFinite(this.state.lastCheck) && this.state.lastCheck <= now; const from = last ? since(this.state, now) - LOOK_BACK : now;
    const fallback = Number.isFinite(settings.reminder) ? settings.reminder : null;
    const list = unfired(due(this.events, { from, to: now, now, fallback, isShown: (e) => Boolean(cals.get(keyOf(e)) && cals.get(keyOf(e)).visible), calendarOf: (e) => cals.get(keyOf(e)) || null }), this.state);
    if (list.length && settings.notify !== false) { try { this.notify(list); } catch (_) {} }
    this.state = record(this.state, list, now); // turned off they count as shown too, so turning them on again brings no pile of old ones
    if (list.length || this.savedAt === null || now - this.savedAt >= SAVE_EVERY || now < this.savedAt) this.flush();
    return list;
  }
}
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
function dayWord(ms, now) {
  if (sameDay(ms, now)) return t('reminders.today');
  const tomorrow = new Date(now); tomorrow.setDate(tomorrow.getDate() + 1);
  if (sameDay(ms, tomorrow.getTime())) return t('reminders.tomorrow');
  return new Intl.DateTimeFormat(getLocale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(ms);
}
const timeText = (ms) => new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit' }).format(ms);
function whenText(d, now) {
  if (d.allDay) return t('reminders.allDay', { day: dayWord(d.start, now) });
  if (d.late > 0) return t('reminders.started', { count: d.late });
  const minutes = Math.ceil((d.start - now) / MINUTE);
  if (minutes <= 0) return t('reminders.now');
  if (minutes <= 60) return t('reminders.in', { count: minutes });
  return t('reminders.at', { day: dayWord(d.start, now), time: timeText(d.start) });
}
function reminderNotice(list, now = Date.now()) { // one notification for one check's reminders; open: what a click opens
  const seen = new Set(); const events = list.filter((d) => !seen.has(d.id) && seen.add(d.id));
  const first = events[0]; const open = { id: first.id, start: first.start };
  const title = (d) => (d.title && d.title.trim()) || t('reminders.untitled');
  if (events.length === 1) {
    const lines = [whenText(first, now), ...(first.location ? [first.location] : []), ...(first.meeting ? [t('reminders.join')] : [])];
    return { title: title(first), body: lines.join('\n'), open };
  }
  const lines = events.slice(0, MAX_LINES).map((d) => `${whenText(d, now)}: ${title(d)}`);
  if (events.length > MAX_LINES) lines.push(t('reminders.more', { count: events.length - MAX_LINES }));
  return { title: t('reminders.many', { count: events.length }), body: lines.join('\n'), open };
}
module.exports = { ReminderRunner, reminderNotice, TICK, READ_EVERY };
