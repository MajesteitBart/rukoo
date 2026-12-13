'use strict';
// Invitations in email and .ics files: answered through a calendar of the user's that can, else by email as an iTIP REPLY (RFC 6047) kept in invitations.json
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { t } = require('../../i18n');
const { readInvite, replyText, MAX_TEXT } = require('./invite');
const RESPONSES = new Set(['accepted', 'tentative', 'declined']);
const KEEP = 500;
const FILES = 20;
const keyOf = (inv, who) => `${inv.uid}\n${Number.isFinite(inv.rid) ? inv.rid : ''}\n${who || ''}`; // one meeting may invite several of the user's addresses
const fail = (key) => Object.assign(new Error(t(key)), { code: 'invite' });
class Invitations {
  constructor({ engine, calendars, dataDir }) {
    this.engine = engine; this.calendars = calendars;
    this.file = path.join(dataDir, 'invitations.json'); this.files = new Map(); // .ics files opened with Rukoo, by token, the latest few
    this.memory = null;
  }
  load() {
    if (this.memory) return this.memory;
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.memory = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch { this.memory = {}; }
    return this.memory;
  }
  remember(inv, who, patch) { // responseSequence: the SEQUENCE answered by email, so an update asks again
    const all = this.load(); const key = keyOf(inv, who);
    all[key] = { ...(all[key] || {}), ...patch, at: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > KEEP) for (const k of keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - KEEP)) delete all[k];
    fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(all));
  }
  openText(text, name = '', accountId = null) { // accountId: the account an attachment came with, else the one whose address the file invites; returns a token
    const s = String(text || ''); const inv = readInvite(s, { me: this.engine.ownAddresses() });
    if (!inv) throw fail('errors.invite.unreadable');
    const token = crypto.randomUUID(); const owner = this.engine.accounts.find((a) => a.id === accountId) || this.accountFor(inv.me);
    this.files.set(token, { text: s, name: String(name || ''), accountId: owner ? owner.id : null });
    while (this.files.size > FILES) this.files.delete(this.files.keys().next().value);
    return token;
  }
  openFile(file) {
    const stat = fs.statSync(file); if (!stat.isFile() || stat.size > MAX_TEXT) throw fail('errors.invite.unreadable');
    return this.openText(fs.readFileSync(file, 'utf8'), path.basename(file));
  }
  accountFor(address) {
    if (!address) return null;
    const a = String(address).toLowerCase();
    return this.engine.accounts.find((acc) => this.engine.identities(acc).some((i) => i.address.toLowerCase() === a)) || null;
  }
  async source(source) {
    const s = source && typeof source === 'object' ? source : {};
    if (typeof s.id === 'string' && s.id) {
      const src = await this.engine.inviteSource(s.id); if (!src) throw fail('errors.invite.unreadable');
      return { ...src, name: '' };
    }
    const file = typeof s.file === 'string' ? this.files.get(s.file) : null; if (!file) throw fail('errors.invite.unreadable');
    return { text: file.text, method: null, accountId: file.accountId, name: file.name };
  }
  async read(source) { // who: the address the invitation lists, or the account's own for an invitation sent to a list
    const src = await this.source(source);
    const inv = readInvite(src.text, { me: this.engine.ownAddresses(src.accountId), method: src.method });
    if (!inv) throw fail('errors.invite.unreadable');
    const acc = this.engine.accounts.find((a) => a.id === src.accountId) || this.accountFor(inv.me);
    const own = acc ? this.engine.identity(acc, null) : null;
    const who = String(inv.me || (own ? own.address : '')).toLowerCase() || null;
    return { src, inv, acc, who };
  }
  find(inv, acc, who) {
    const organizer = inv.organizer ? inv.organizer.address : null;
    return this.calendars.findInvite({ uid: inv.uid, start: inv.start, end: inv.end, rid: inv.rid, accountId: acc ? acc.id : null, me: who, organizer }).catch(() => null);
  }
  async state(source) {
    const { src, inv, acc, who } = await this.read(source);
    const event = await this.find(inv, acc, who); const kept = this.load()[keyOf(inv, who)] || {};
    return { invite: inv, name: src.name, event, answered: kept.response && kept.responseSequence >= inv.sequence ? kept.response : null,
      added: kept.added || null, account: acc ? { id: acc.id, email: acc.email } : null };
  }
  async answer(source, response) {
    if (!RESPONSES.has(response)) throw fail('errors.calendar.invalidResponse');
    const { src, inv, acc, who } = await this.read(source);
    if (inv.method !== 'REQUEST' || inv.cancelled || (inv.organizer && inv.organizer.self)) throw fail('errors.invite.notAnswerable');
    const event = await this.find(inv, acc, who);
    if (event && event.canRespond) {
      await this.calendars.respond(event.id, response, { series: inv.series && !Number.isFinite(inv.rid) });
      return { via: 'calendar', event: this.calendars.event(event.id) || { ...event, response } };
    }
    if (!inv.organizer || !inv.organizer.address) throw fail('errors.invite.noOrganizer');
    if (!acc) throw fail('errors.invite.noAccount');
    const from = (inv.me && this.engine.identity(acc, inv.me)) || this.engine.identity(acc, null); const name = from.name || acc.name || from.address;
    const title = inv.title || t('calendar.event.noTitle'); const content = replyText(src.text, { address: who || from.address, name, response });
    await this.engine.send(
      { accountId: acc.id, from: from.address, to: [{ name: inv.organizer.name || '', address: inv.organizer.address }], subject: t(`invite.reply.subject.${response}`, { title }), text: t(`invite.reply.body.${response}`, { name, title }) },
      { icalEvent: { method: 'REPLY', content } }
    );
    this.remember(inv, who, { response, responseSequence: inv.sequence });
    return { via: 'email', to: inv.organizer.address };
  }
  async add(source, { accountId, calendarId }) {
    const { inv, who } = await this.read(source);
    if (inv.cancelled) throw fail('errors.invite.cancelled');
    if (inv.irregular && !Number.isFinite(inv.rid)) throw fail('errors.invite.irregular'); // its rule alone would differ
    const input = { accountId, calendarId, title: inv.title, location: inv.location, description: inv.description, allDay: inv.allDay,
      ...(inv.allDay ? { startDate: inv.startDate, endDate: inv.endDate } : { start: inv.start, end: inv.end }),
      ...(inv.timeZone ? { timeZone: inv.timeZone } : {}), ...(inv.rule && !Number.isFinite(inv.rid) ? { recurrence: inv.rule } : {}) };
    const made = await this.calendars.create(input);
    this.remember(inv, who, { added: { id: made.id, start: made.start } });
    return made;
  }
}
module.exports = { Invitations };
