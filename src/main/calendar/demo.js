'use strict';
// The demo account's calendar: sample events kept as iCalendar objects in a local JSON file; the guests are made up.
const { readJson, writeJson } = require('../json-file');
const path = require('path');
const crypto = require('crypto');
const ICAL = require('ical.js');
const { calendarError, dayKey } = require('./google');
const { pcZone } = require('./zone');
const ics = require('./ics');
const { t, getLanguage } = require('../../i18n');
const { demoText } = require('./demo-text');
const ME = { name: 'Demo User', address: 'demo@example.com' };
const SANNE = { name: 'Sanne de Vries', address: 'sanne@example.com' };
const JORIS = { name: 'Joris Bakker', address: 'joris@example.com' };
const VERSION = 2;
// The demo's meeting links lead nowhere, but show as links to a video call.
const VIDEO = new RegExp(`${ics.VIDEO.source}|^https://meet\\.example\\.com/\\S*$`, 'i');
const CALENDARS = [{ id: 'personal', primary: true, writable: true, owned: true }, { id: 'work', name: 'Work', primary: false, writable: true, owned: true },
  { id: 'birthdays', name: 'Birthdays', primary: false, writable: false, owned: false }];
const me = () => new Set([ME.address]);
const notFound = () => calendarError('not_found', t('errors.calendar.notFound'));
function found(hit) { if (!hit) throw notFound(); return hit; }
function people(comp, organizer, list, url = null) {
  const add = (name, who, params) => {
    const p = new ICAL.Property(name); p.setValue(`mailto:${who.address}`);
    for (const [k, v] of Object.entries(params)) p.setParameter(k, v);
    comp.addProperty(p);
  };
  add('organizer', organizer, { cn: organizer.name });
  for (const [p, partstat] of list) add('attendee', p, { cn: p.name, partstat });
  if (url) comp.updatePropertyWithValue('url', url);
}
function seed(now = Date.now(), zone = pcZone(), language = getLanguage()) {
  const words = demoText(language); const say = words.events;
  const monday = new Date(now); monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const day = (n) => { const d = new Date(monday); d.setDate(d.getDate() + n); return d; };
  const at = (n, h, m = 0) => day(n).setHours(h, m, 0, 0); const date = (n) => dayKey(day(n));
  const objects = [];
  const add = (calendarId, input, { uid = crypto.randomUUID(), more = null } = {}) => {
    let obj = ics.newObject({ location: '', description: '', allDay: false, ...input }, { uid, zone });
    if (more) { obj = ics.parseObject(ics.serialize(obj)); more(obj.master, obj); }
    objects.push({ calendarId, uid, data: ics.serialize(obj) });
  };
  const meeting = (organizer, list, url) => ({ more: (comp) => people(comp, organizer, list, url) });
  const ctx = (calendarId, uid) => ({ cal: { id: calendarId, writable: true }, href: uid, etag: null, me: me(), local: true });
  const standup = { uid: 'standup', ...meeting(SANNE, [[SANNE, 'ACCEPTED'], [ME, 'ACCEPTED'], [JORIS, 'ACCEPTED']], 'https://meet.example.com/standup') };
  add('work', { ...say.standup, start: at(-14, 9, 30), end: at(-14, 9, 45), recurrence: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=40' }, standup);
  add('work', { ...say.kickoff, start: at(-6, 13), end: at(-6, 14, 30) }); add('personal', { ...say.dinner, start: at(-4, 19), end: at(-4, 21, 30) });
  const piano = { ...say.piano, start: at(-13, 18, 30), end: at(-13, 19, 15), recurrence: 'FREQ=WEEKLY;BYDAY=TU', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 60 }] } };
  add('personal', piano, { uid: 'piano', more: (comp, obj) => {
    ics.excludeOccurrence(obj, ics.utcStamp(at(-6, 18, 30))); const rid = ics.utcStamp(at(8, 18, 30));
    const occurrence = ics.pick(obj, ctx('personal', 'piano'), rid);
    ics.edit(obj, occurrence, { ...occurrence, start: at(9, 19), end: at(9, 19, 45) }, { rid, scope: 'one', me: me(), organizer: ME, zone });
  } });
  add('work', { ...say.review, start: at(0, 11), end: at(0, 12) }, meeting(ME, [[ME, 'ACCEPTED'], [JORIS, 'ACCEPTED']]));
  add('work', { ...say.planning, start: at(1, 14), end: at(1, 15, 30) }, meeting(JORIS, [[JORIS, 'ACCEPTED'], [ME, 'NEEDS-ACTION'], [SANNE, 'ACCEPTED']], 'https://meet.example.com/quarterly-planning'));
  add('work', { ...say.design, start: at(2, 10), end: at(2, 11, 30) }, meeting(ME, [[ME, 'ACCEPTED'], [SANNE, 'TENTATIVE']]));
  add('personal', { ...say.vandebron, start: at(2, 10, 30), end: at(2, 11) }); add('personal', { ...say.lunch, start: at(2, 12, 30), end: at(2, 13, 30) });
  add('personal', { ...say.dentist, start: at(3, 8, 30), end: at(3, 9, 15) });
  add('work', { ...say.contract, start: at(3, 16), end: at(3, 17) }, meeting(JORIS, [[JORIS, 'ACCEPTED'], [ME, 'TENTATIVE']]));
  add('work', { ...say.vendor, start: at(4, 15), end: at(4, 16) }, meeting(JORIS, [[JORIS, 'ACCEPTED'], [ME, 'DECLINED'], [SANNE, 'ACCEPTED']]));
  add('work', { ...say.offsite, allDay: true, startDate: date(3), endDate: date(5), busy: true });
  add('birthdays', { title: SANNE.name, allDay: true, startDate: date(5), endDate: date(6) });
  add('personal', { ...say.flight, start: at(8, 7, 15), end: at(8, 9, 55) });
  add('work', { ...say.followUp, start: at(10, 11), end: at(10, 11, 30) }, meeting(ME, [[ME, 'ACCEPTED'], [JORIS, 'NEEDS-ACTION']]));
  return { v: VERSION, objects, names: words.calendars };
}
class DemoCalendar {
  constructor(file, account) { Object.assign(this, { file, account, state: null }); }
  load() {
    if (this.state) return this.state;
    this.state = readJson(this.file, null);
    if (!this.state || this.state.v !== VERSION || !Array.isArray(this.state.objects)) {
      this.state = seed(Date.now(), pcZone(), this.mailLanguage()); this.persist();
    }
    return this.state;
  }
  // The demo mail's language (demo-server.json), so its events match; older mail is English, no mail the UI language.
  mailLanguage() {
    const mail = readJson(path.join(path.dirname(this.file), 'demo-server.json'), undefined);
    return mail === undefined ? getLanguage() : mail?.language || 'en';
  }
  persist() { writeJson(this.file, this.state); }
  ctx(cal, uid) { return { cal, href: uid, etag: null, me: me(), local: true, video: VIDEO }; }
  entry(calendarId, uid) { return found(this.load().objects.find((o) => o.calendarId === calendarId && o.uid === uid)); }
  store(calendarId, uid, obj) {
    const state = this.load(); const data = ics.serialize(obj);
    const hit = state.objects.find((o) => o.calendarId === calendarId && o.uid === uid);
    if (hit) hit.data = data;
    else state.objects.push({ calendarId, uid, data });
    return ics.parseObject(data);
  }
  async calendars() {
    const names = this.load().names || {};
    return CALENDARS.map((c) => ({ id: c.id, name: names[c.id] || c.name || this.account.name || ME.name, primary: c.primary, writable: c.writable,
      selected: true, timeZone: null, color: null, conference: false, defaultReminders: [], owned: c.owned, invites: 'none' }));
  }
  async events(cal, start, end) {
    const out = [];
    for (const o of this.load().objects) if (o.calendarId === cal.id) out.push(...ics.expand(ics.parseObject(o.data), this.ctx(cal, o.uid), start, end));
    return out;
  }
  async get(cal, eventId) {
    const { href, rid } = ics.splitId(eventId);
    return found(ics.pick(ics.parseObject(this.entry(cal.id, href).data), this.ctx(cal, href), rid));
  }
  async create(cal, input, { bookingId = null, uid = null } = {}) {
    const name = input.id || (uid && !uid.includes('#') ? uid : null) || crypto.randomUUID();
    const obj = ics.newObject(input, { uid: name, zone: pcZone(), bookingId, me: me(), organizer: ME }); const saved = this.store(cal.id, name, obj);
    this.persist(); return ics.pick(saved, this.ctx(cal, name), ics.firstRid(saved));
  }
  async update(cal, event, input, { scope = 'one' } = {}) {
    const { href, rid } = ics.splitId(event.eventId); const obj = ics.parseObject(this.entry(cal.id, href).data);
    const plan = ics.edit(obj, event, input, { rid, scope, me: me(), organizer: ME, zone: pcZone(), newUid: `${href}-R${rid}` });
    let out;
    if (plan.next) {
      const uid = String(plan.next.master.getFirstPropertyValue('uid'));
      out = ics.pick(this.store(cal.id, uid, plan.next), this.ctx(cal, uid), plan.nextRid); this.store(cal.id, href, obj);
    } else out = ics.pick(this.store(cal.id, href, obj), this.ctx(cal, href), plan.rid);
    this.persist();
    if (!out && !(rid && scope !== 'one')) throw notFound();
    return out;
  }
  async remove(cal, event, { scope = null, series = false } = {}) {
    const { href, rid } = ics.splitId(event.eventId);
    const which = scope === 'following' || scope === 'all' || scope === 'one' ? scope : series ? 'all' : 'one';
    const state = this.load(); const hit = this.entry(cal.id, href);
    let empty = !rid || which === 'all';
    if (!empty) {
      const obj = ics.parseObject(hit.data); empty = which === 'following' ? ics.truncate(obj, rid) : ics.excludeOccurrence(obj, rid);
      if (!empty) this.store(cal.id, href, obj);
    }
    if (empty) state.objects = state.objects.filter((o) => o !== hit);
    this.persist();
  }
  async respond(cal, event, response, { series = false } = {}) {
    const { href, rid } = ics.splitId(event.eventId); const obj = ics.parseObject(this.entry(cal.id, href).data);
    if (!ics.respond(obj, rid, response, { me: me(), series })) throw calendarError('not_invited', t('errors.calendar.notInvited'));
    this.store(cal.id, href, obj); this.persist();
  }
  async series(cal, event) {
    const { href } = ics.splitId(event.eventId); return { ...ics.seriesInfo(ics.parseObject(this.entry(cal.id, href).data)), etag: null };
  }
  async move(cal, event, toCal) {
    const { href, rid } = ics.splitId(event.eventId); const hit = this.entry(cal.id, href);
    if (this.load().objects.some((o) => o.calendarId === toCal.id && o.uid === href)) throw calendarError('refused', t('errors.calendar.cannotMove'));
    hit.calendarId = toCal.id; this.persist();
    const obj = ics.parseObject(hit.data);
    return ics.pick(obj, this.ctx(toCal, href), rid) || ics.pick(obj, this.ctx(toCal, href), ics.firstRid(obj));
  }
}
module.exports = { DemoCalendar, seed };
