'use strict'; // An invitation by email (iMIP, RFC 6047) or .ics file, and the iTIP REPLY (RFC 5546 3.2.3) that answers it by email.
const ICAL = require('ical.js');
const ics = require('./ics');
const DAY = 86400000;
const METHODS = new Set(['REQUEST', 'CANCEL', 'REPLY', 'PUBLISH', 'ADD', 'COUNTER', 'REFRESH', 'DECLINECOUNTER']);
const ANSWER = { accepted: 'ACCEPTED', tentative: 'TENTATIVE', declined: 'DECLINED' };
const MAX_TEXT = 1024 * 1024; // an .ics file or calendar part larger than this is no invitation anyone sends
const isCalendarType = (type) => /^(text\/calendar|application\/ics|text\/x-vcalendar)$/i.test(String(type || '').trim());
// Which of mailparser's attachments to read (the body's calendar part, listed as an attachment, or an .ics one) and which body parts to hide; null without one.
function calendarPart(attachments) {
  const parts = (attachments || []).map((a, index) => {
    const header = a.headers && typeof a.headers.get === 'function' ? a.headers.get('content-type') : null;
    const method = String((header && header.params && header.params.method) || '').toUpperCase() || null;
    return { index, method, calendar: isCalendarType(a.contentType) || /\.ics$/i.test(String(a.filename || '')), attached: a.contentDisposition === 'attachment' };
  });
  const found = parts.filter((p) => p.calendar); if (!found.length) return null;
  // The body's own part says which method it is (RFC 6047 2.4); Google adds the same object as invite.ics.
  const pick = found.find((p) => p.method) || found.find((p) => !p.attached) || found[0];
  return { index: pick.index, method: pick.method, hidden: found.filter((p) => !p.attached).map((p) => p.index) };
}
function parse(text) {
  const s = String(text || ''); if (!s.trim() || s.length > MAX_TEXT) return null;
  try { return ics.parseObject(s); } catch { return null; }
}
const startOf = (comp) => {
  const prop = comp.getFirstProperty('dtstart');
  return prop ? ics.instant(prop.getFirstValue(), prop.getParameter('tzid') || null) : NaN;
};
// ical.js reads values only when asked, so a broken one throws late: whatever throws makes it no invitation.
function readInvite(text, opts = {}) { try { return inviteOf(text, opts); } catch { return null; } }
function inviteOf(text, { me = [], method = null }) {
  const obj = parse(text); if (!obj) return null;
  const comp = [obj.master, ...obj.exceptions].filter(Boolean)[0]; // the event or series, or one occurrence on its own
  if (!comp) return null;
  const inner = String(obj.vcal.getFirstPropertyValue('method') || '').toUpperCase(); const m = String(method || inner || 'PUBLISH').toUpperCase();
  // Only its own STATUS cancels it: a series with one occurrence called off is still an invitation.
  const cancelled = m === 'CANCEL' || /^cancelled$/i.test(String(comp.getFirstPropertyValue('status') || ''));
  if (cancelled) comp.removeAllProperties('status'); // a cancelled event leaves expand() empty; the card still shows it from this component alone
  const shown = cancelled ? { vcal: obj.vcal, master: comp === obj.master ? comp : null, exceptions: comp === obj.master ? [] : [comp] } : obj;
  const mine = new Set(me.map((a) => String(a || '').toLowerCase()).filter(Boolean));
  const ctx = { cal: { id: 'invite', writable: false }, href: 'invite', etag: null, me: mine, local: true };
  const from = startOf(comp); if (!Number.isFinite(from)) return null;
  const list = ics.recurring(shown.master) ? ics.expand(shown, ctx, from - DAY, from + 366 * DAY) : ics.expand(shown, ctx, -Infinity, Infinity);
  const event = list[0] || null; if (!event) return null;
  const ridProp = comp.getFirstProperty('recurrence-id');
  const rid = ridProp ? ics.instant(ridProp.getFirstValue(), ridProp.getParameter('tzid') || null) : null;
  const self = (event.attendees || []).find((a) => a.self) || null;
  return {
    method: METHODS.has(m) ? m : 'PUBLISH', uid: event.uid, rid, // the occurrence an invitation to one occurrence is about (ms); null for the whole event
    sequence: Number(comp.getFirstPropertyValue('sequence')) || 0, series: ics.recurring(obj.master),
    rule: obj.master && obj.master.hasProperty('rrule') ? obj.master.getFirstPropertyValue('rrule').toString() : null,
    // A series with occurrences moved, changed or left out: a copy from its rule alone would differ from it.
    irregular: Boolean(ics.recurring(obj.master) && (obj.exceptions.length || obj.master.hasProperty('exdate') || obj.master.hasProperty('rdate'))),
    cancelled, title: event.title, location: event.location, description: event.description, allDay: event.allDay, start: event.start, end: event.end,
    startDate: event.startDate, endDate: event.endDate, timeZone: event.timeZone, meeting: event.meeting, organizer: event.organizer, attendees: event.attendees,
    me: self ? self.address : null, response: self ? self.response : null
  };
}
// The event's UID, SEQUENCE, RECURRENCE-ID, times and organizer as the invitation has them, with the user as the one guest.
function replyText(text, { address, name = '', response, now = Date.now() }) {
  const obj = parse(text); const status = ANSWER[response];
  if (!obj || !status || !address) throw new Error('invalid');
  const out = new ICAL.Component(['vcalendar', [], []]);
  out.addPropertyWithValue('prodid', ics.PRODID); out.addPropertyWithValue('version', '2.0');
  out.addPropertyWithValue('method', 'REPLY');
  // The zones its times name, so they read the same at the organizer's end.
  for (const zone of obj.vcal.getAllSubcomponents('vtimezone')) out.addSubcomponent(new ICAL.Component(ICAL.helpers.clone(zone.jCal, true)));
  const lower = String(address).toLowerCase();
  for (const comp of [obj.master, ...obj.exceptions].filter(Boolean)) {
    const ev = new ICAL.Component('vevent');
    for (const name of ['uid', 'sequence', 'recurrence-id', 'dtstart', 'dtend', 'duration', 'summary', 'organizer']) {
      const prop = comp.getFirstProperty(name);
      if (prop) ev.addProperty(new ICAL.Property(ICAL.helpers.clone(prop.jCal, true)));
    }
    ev.addPropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(now), true));
    const listed = comp.getAllProperties('attendee').find((p) => String(p.getFirstValue() || '').replace(/^mailto:/i, '').toLowerCase() === lower);
    const me = listed ? new ICAL.Property(ICAL.helpers.clone(listed.jCal, true)) : new ICAL.Property('attendee');
    if (!listed) { me.setValue(`mailto:${address}`); if (name) me.setParameter('cn', name); }
    me.setParameter('partstat', status); me.removeParameter('rsvp');
    ev.addProperty(me); out.addSubcomponent(ev);
  }
  return out.toString();
}
module.exports = { calendarPart, readInvite, replyText, isCalendarType, MAX_TEXT };
