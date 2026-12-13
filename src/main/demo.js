'use strict';
const { readJson, writeJson } = require('./json-file');
const { simpleParser } = require('mailparser');
const MailComposer = require('nodemailer/lib/mail-composer');
const { t, getLanguage } = require('../i18n');
const util = require('./mailutil');
const { mailSignals } = require('./categories/signals');
const { demoText, demoLanguage } = require('./demo-text');

const DEMO_EMAIL = 'demo@example.com';
// The folders with a role; the seed adds two named in its language, createFolder the ones the user makes.
const FOLDERS = [
  { path: 'INBOX', name: 'INBOX', role: 'inbox' }, { path: 'Sent', name: 'Sent', role: 'sent' }, { path: 'Drafts', name: 'Drafts', role: 'drafts' },
  { path: 'Trash', name: 'Trash', role: 'trash' }, { path: 'Junk', name: 'Junk', role: 'junk' }, { path: 'Archive', name: 'Archive', role: 'archive' }
];
const ROLE_PATHS = new Set(FOLDERS.map((f) => f.path));
// [patch field, value, Set method, flag], as ImapAccount.setFlagsMany applies them.
const FLAG_STEPS = [['unread', true, 'delete', '\\Seen'], ['unread', false, 'add', '\\Seen'], ['starred', true, 'add', '\\Flagged'],
  ['starred', false, 'delete', '\\Flagged'], ['answered', true, 'add', '\\Answered']];
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF').toString('base64');
const rebuilt = () => Object.assign(new Error('De map is op de server opnieuw opgebouwd.'), { code: 'UIDVALIDITY', unsent: true });

// frame: the words around the content, in the seed's language (demo-text.js newsletter).
function newsletter({ brand, color, title, intro, items }, frame) {
  const blocks = items.map((i) => `<tr><td style="padding:16px 24px;border-top:1px solid #e6e6e6">
<h3 style="margin:0 0 6px;font:600 18px Arial,sans-serif;color:#111">${i.title}</h3>
<p style="margin:0;font:15px/1.5 Arial,sans-serif;color:#444">${i.text}</p>
<p style="margin:10px 0 0"><a href="https://example.com/${encodeURIComponent(i.title)}" style="color:${color};font:600 14px Arial,sans-serif">${frame.more}</a></p>
</td></tr>`).join('');
  return `<!doctype html><html lang="${frame.lang}"><body style="margin:0;background:#f2f2f2">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f2f2"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;max-width:600px">
<tr><td style="padding:14px 24px;text-align:right;font:12px Arial,sans-serif"><a href="https://example.com/browser" style="color:#3b78c4">${frame.browser}</a></td></tr>
<tr><td style="padding:20px 24px;background:${color};color:#fff;font:700 26px Arial,sans-serif">${brand}</td></tr>
<tr><td style="padding:24px"><h1 style="margin:0 0 8px;font:700 26px Arial,sans-serif;color:#111">${title}</h1>
<p style="margin:0;font:16px/1.5 Arial,sans-serif;color:#333">${intro}</p></td></tr>
${blocks}
<tr><td style="padding:20px 24px;background:#fafafa;font:12px Arial,sans-serif;color:#777">${frame.footer} <a href="https://example.com/unsubscribe" style="color:#777">${frame.unsubscribe}</a></td></tr>
</table></td></tr></table></body></html>`;
}
// Decoded sizes in bytes: the text, one attachment, and the whole message, which stands in for a server's size.
const textBytes = (m) => Buffer.byteLength(m.text || '') + Buffer.byteLength(m.html || '') + Buffer.byteLength((m.icalEvent && m.icalEvent.content) || '');
const attachmentBytes = (a) => (Buffer.isBuffer(a.content) ? a.content.length : Buffer.byteLength(String(a.content || ''), a.encoding === 'base64' ? 'base64' : 'utf8'));
const messageBytes = (m) => textBytes(m) + (m.attachments || []).reduce((n, a) => n + attachmentBytes(a), 0);
function seed(now = Date.now(), language = getLanguage()) {
  const words = demoText(language);
  const say = words.mail;
  const today = new Date(now);
  const at = (daysAgo, h, m) => {
    const d = new Date(today);
    d.setDate(d.getDate() - daysAgo);
    d.setHours(h, m, 0, 0);
    // Today's mail must lie in the past: before 15:00, the latest one's time, today is squeezed into the time since midnight.
    const midnight = new Date(now).setHours(0, 0, 0, 0);
    if (daysAgo > 0 || now >= midnight + 15 * 3600000) return d.getTime();
    return midnight + Math.floor(((h * 60 + m) / (15 * 60)) * (now - midnight));
  };
  const me = { name: words.me, address: DEMO_EMAIL };
  const person = (name, address) => ({ name, address });
  const file = (k) => ({ attachments: [{ filename: say[k].file, contentType: 'application/pdf', content: PDF, encoding: 'base64' }] });
  const plain = (from, k, date, unread, extra) => ({ from, subject: say[k].subject, date, text: say[k].text, unread, ...extra });
  const news = (from, k, date, brand, color, unread, extra) => ({ from, subject: say[k].subject, date, html: newsletter({ brand, color, ...say[k].letter }, words.newsletter), unread, ...extra });
  const lists = {
    INBOX: [
      news(person(say.anwb.from, 'newsletter@anwb.nl'), 'anwb', at(0, 14, 45), 'ANWB', '#0b5cad', true),
      news(person('Forward Future (Matthew Berman)', 'newsletter@forwardfuture.ai'), 'forward', at(0, 14, 6), 'Forward Future', '#111111', true),
      plain(person('Vandebron', 'support@vandebron.nl'), 'contract', at(0, 13, 0), true, file('contract')),
      plain(person('Vandebron', 'support@vandebron.nl'), 'contract', at(0, 12, 54), true, file('contract')),
      plain(person('Vandebron No Reply', 'noreply@vandebron.nl'), 'password', at(0, 12, 30), true),
      plain(person('Vandebron No Reply', 'noreply@vandebron.nl'), 'details', at(0, 12, 30), false),
      plain(person('Vandebron No Reply', 'noreply@vandebron.nl'), 'reset', at(0, 12, 29), false),
      plain(person('Vandebron No Reply', 'noreply@vandebron.nl'), 'failed', at(0, 12, 29), false),
      plain(person('Bencompare', 'info@bencompare.nl'), 'bencompare', at(0, 12, 28), false),
      news(person('Google', 'no-reply@accounts.google.com'), 'google', at(0, 11, 2), 'Google', '#1a73e8', true),
      news(person('Serus', 'alerts@serus.example'), 'serus', at(0, 10, 20), 'Serus', '#7b61ff', false, { starred: true }),
      plain(person('Sanne de Vries', 'sanne@example.com'), 'call', at(1, 16, 12), true, { key: 'call', to: [me], cc: [person('Joris Bakker', 'joris@example.com')], ...file('call') }),
      plain(person('NS', 'noreply@ns.nl'), 'ns', at(1, 9, 3), false),
      plain(person('bol', 'service@bol.com'), 'bol', at(2, 18, 40), false),
      plain(person('Joris Bakker', 'joris@example.com'), 'dinnerReply', at(3, 20, 15), false, { replyTo: 'dinner', to: [me], starred: true }),
      plain(person(say.tax.from, 'noreply@belastingdienst.example'), 'tax', at(9, 8, 0), false)
    ],
    Sent: [
      plain(me, 'callReply', at(1, 17, 2), false, { replyTo: 'call', to: [person('Sanne de Vries', 'sanne@example.com')] }),
      plain(me, 'dinner', at(3, 19, 50), false, { key: 'dinner', to: [person('Joris Bakker', 'joris@example.com')] }),
      plain(me, 'question', at(4, 10, 30), false, { to: [person('Vandebron', 'support@vandebron.nl')] })
    ],
    Drafts: [
      plain(me, 'quote', at(2, 11, 0), false, { to: [person('', 'info@example.com')] }),
      plain(me, 'holiday', at(5, 21, 0), false, { to: [] }),
      plain(me, 'notes', at(6, 9, 30), false, { to: [person('Sanne de Vries', 'sanne@example.com')] })
    ],
    Trash: [plain(person('Webshop', 'promo@webshop.example'), 'promo', at(4, 7, 0), false)], Junk: [], Archive: [],
    [words.folders.invoices]: [plain(person('Ziggo', 'billing@ziggo.example'), 'ziggo', at(5, 6, 0), false, file('ziggo'))],
    [words.folders.travel]: [plain(person('KLM', 'noreply@klm.example'), 'klm', at(12, 14, 0), false)]
  };
  const boxes = {};
  let uid = 1;
  // key names an email a reply (replyTo) answers, so the reply gets In-Reply-To and References like real mail.
  const keyed = new Map();
  const replies = [];
  for (const [pathName, list] of Object.entries(lists)) {
    const messages = list.map((m) => {
      const msg = {
        uid: uid++, from: m.from, to: m.to || [me], cc: m.cc || [], subject: m.subject, date: m.date, html: m.html || null, text: m.text || null, attachments: m.attachments || [],
        headers: m.html && m.html.includes('example.com/unsubscribe') ? { 'List-Unsubscribe': '<https://example.com/unsubscribe>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined,
        messageId: `<demo-${uid}@example.com>`, flags: [...(m.unread ? [] : ['\\Seen']), ...(m.starred ? ['\\Flagged'] : []), ...(pathName === 'Drafts' ? ['\\Draft'] : [])]
      };
      if (m.key) keyed.set(m.key, msg);
      if (m.replyTo) replies.push([msg, m.replyTo]);
      return msg;
    });
    // Uids grow with the date, as on a server where mail arrived in order; Message-IDs keep the order of the lists.
    const uids = messages.map((m) => m.uid);
    messages.sort((a, b) => a.date - b.date || b.uid - a.uid).forEach((m, i) => (m.uid = uids[i]));
    boxes[pathName] = { uidValidity: '1', uidNext: uid, messages };
  }
  for (const [msg, key] of replies) { msg.inReplyTo = keyed.get(key).messageId; msg.references = [msg.inReplyTo]; }
  return { boxes, nextUid: uid, language: demoLanguage(language) };
}

const flagState = (flags) => ({ unread: !flags.includes('\\Seen'), starred: flags.includes('\\Flagged'), answered: flags.includes('\\Answered') });
// A stored demo message in the cache's form, as ImapAccount's syncFolder gives it.
function describe(m) {
  return { uid: m.uid, messageId: m.messageId, inReplyTo: m.inReplyTo || null, subject: m.subject, from: m.from, to: m.to, cc: m.cc, replyTo: [], date: m.date,
    preview: util.makePreview(m.text || (m.html ? util.htmlToPlain(m.html) : '')), ...flagState(m.flags),
    hasAttachments: (m.attachments || []).some((a) => !a.cid), // inline pictures by Content-ID are part of the body
    size: messageBytes(m), signals: mailSignals(m.headers), references: util.referenceIds(m.references) };
}

class DemoAccount {
  constructor(account, file) { Object.assign(this, { account, file, state: null }); }
  // A profile without the file gets the sample mail in the current language; one with it keeps its mail.
  load() {
    if (this.state) return this.state;
    this.state = readJson(this.file, undefined);
    if (this.state === undefined) { this.state = seed(); this.persist(); }
    return this.state;
  }
  persist() { writeJson(this.file, this.state); }
  box(p) {
    const box = this.load().boxes[p];
    if (!box) throw new Error(`Map ${p} bestaat niet.`);
    return box;
  }
  // A folder whose state has readOnly (set by the Electron tests) refuses changes like a server's read-only shared folder.
  refuse(key, ...paths) { if (paths.some((p) => this.box(p).readOnly)) throw Object.assign(new Error(t(key)), { refused: true }); }
  find(p, uid) {
    const msg = this.box(p).messages.find((m) => m.uid === Number(uid));
    if (!msg) throw new Error('Bericht niet gevonden.');
    return msg;
  }
  async verify() {}
  // The folders with a role, then the seed's own, then the ones the user made, each in the order it came.
  async listFolders() {
    const state = this.load();
    const made = state.extraFolders || [];
    const seeded = Object.keys(state.boxes).filter((p) => !ROLE_PATHS.has(p) && !made.includes(p));
    return [...FOLDERS, ...[...seeded, ...made].map((name) => ({ path: name, name, role: null }))].map((f) => ({ ...f, delimiter: '/', specialUse: null }));
  }
  async createFolder(name) {
    const state = this.load();
    if (state.boxes[name]) throw new Error('Er is al een map met die naam.');
    state.boxes[name] = { uidValidity: '1', uidNext: 1, messages: [] };
    state.extraFolders = [...(state.extraFolders || []), name];
    this.persist();
    return name;
  }
  async syncFolder(p, { limit = 200, olderUnseen = false, uidValidity = null, keep = null } = {}) {
    const box = this.box(p);
    const size = typeof limit === 'function' ? limit() : limit;
    const list = box.messages.slice(-size);
    const older = box.messages.slice(0, Math.max(0, box.messages.length - size));
    const uids = keep && uidValidity && String(uidValidity) === String(box.uidValidity) ? new Set(typeof keep === 'function' ? keep() : keep) : null;
    const kept = uids ? older.filter((m) => uids.has(m.uid)) : [];
    return { uidValidity: box.uidValidity, exists: box.messages.length, ...(olderUnseen ? { olderUnseen: older.filter((m) => !m.flags.includes('\\Seen')).length } : {}),
      messages: list.map(describe), ...(uids && uids.size ? { kept: kept.map((m) => ({ uid: m.uid, ...flagState(m.flags) })) } : {}) };
  }
  async searchFolder(p, query, { below = null, limit = 50, criteria = {} } = {}) {
    const box = this.box(p);
    const q = String(query).toLowerCase();
    const has = (v) => String(v || '').toLowerCase().includes(q);
    const person = (a) => has(a && a.name) || has(a && a.address);
    const flagged = (m, flag, want) => want === undefined || m.flags.includes(flag) === want;
    const hits = box.messages.filter((m) => (!below || m.uid < below) && flagged(m, '\\Seen', criteria.seen) && flagged(m, '\\Flagged', criteria.flagged) &&
      (has(m.subject) || person(m.from) || [...(m.to || []), ...(m.cc || [])].some(person)));
    return { uidValidity: box.uidValidity, total: hits.length, messages: hits.slice(-limit).map(describe) };
  }
  async fetchSource(p, uid) { return this.build(this.find(p, uid)); }
  // As ImapAccount.fetchReadable: attachments emptied, inline pictures kept while they fit; null when the text is half or more.
  async fetchReadable(p, uid) {
    const m = this.find(p, uid);
    let kept = textBytes(m);
    let images = 0;
    const attachments = (m.attachments || []).map((a) => {
      const bytes = attachmentBytes(a);
      if (a.cid && /^image\//i.test(a.contentType || '') && images + bytes <= util.INLINE_IMAGES) { images += bytes; kept += bytes; return a; }
      return { ...a, content: '', headers: { ...(a.headers || {}), [util.OMITTED]: String(bytes) } };
    });
    if (kept * 2 >= messageBytes(m)) return null;
    return this.build(m, attachments);
  }
  build(m, attachments = m.attachments || []) {
    const node = new MailComposer({
      from: m.from, to: m.to, cc: m.cc, bcc: m.bcc || [], subject: m.subject, date: new Date(m.date), messageId: m.messageId, inReplyTo: m.inReplyTo || undefined,
      references: m.references || undefined, text: m.text || undefined, html: m.html || undefined, headers: m.headers || undefined, icalEvent: m.icalEvent || undefined,
      attachments: attachments.map((a) => ({ ...a }))
    }).compile();
    node.keepBcc = true; // like an IMAP server, the message as it was saved, Bcc included
    return node.build();
  }
  setFlags(p, uid, patch) { return this.setFlagsMany(p, [uid], patch); }
  // Like a server's UID STORE, it skips a uid the folder no longer has.
  async setFlagsMany(p, uids, { unread, starred, answered }) {
    this.refuse('errors.flags.refused', p);
    const want = new Set(uids.map(Number));
    const patch = { unread, starred, answered };
    for (const m of this.box(p).messages) {
      if (!want.has(m.uid)) continue;
      const set = new Set(m.flags);
      for (const [field, value, op, flag] of FLAG_STEPS) if (patch[field] === value) set[op](flag);
      m.flags = [...set];
    }
    this.persist();
  }
  async move(p, uid, destination, { expectUidValidity = null } = {}) {
    const src = this.box(p);
    const dest = this.box(destination);
    if (expectUidValidity && String(src.uidValidity) !== String(expectUidValidity)) throw rebuilt();
    this.refuse('errors.move.refused', p, destination);
    const idx = src.messages.findIndex((m) => m.uid === Number(uid));
    if (idx < 0) throw new Error('Bericht niet gevonden.');
    const [m] = src.messages.splice(idx, 1);
    m.uid = this.state.nextUid++;
    dest.messages.push(m);
    dest.messages.sort((a, b) => a.uid - b.uid);
    this.persist();
    return { uid: m.uid, uidValidity: String(dest.uidValidity) };
  }
  async deleteForever(p, uid) {
    this.refuse('errors.delete.refused', p);
    const box = this.box(p);
    box.messages = box.messages.filter((m) => m.uid !== Number(uid));
    this.persist();
  }
  // One email at a time through move() and deleteForever(), which the Electron tests replace to act out a server.
  async moveMany(p, uids, destination, { stopped = null, ...opts } = {}) { return this.each(uids, (uid) => this.move(p, uid, destination, opts), stopped); }
  async deleteMany(p, uids, { expectUidValidity = null, stopped = null } = {}) {
    const error = expectUidValidity && String(this.box(p).uidValidity) !== String(expectUidValidity) ? rebuilt() : null;
    if (error) return new Map(uids.map((uid) => [Number(uid), { error }]));
    return this.each(uids, async (uid) => (await this.deleteForever(p, uid)) || {}, stopped);
  }
  // stopped(): as for ImapAccount.inTurns, the rest of a batch is unsent once it says so.
  async each(uids, fn, stopped = null) {
    const out = new Map();
    for (const uid of uids) {
      if (stopped && stopped()) { out.set(Number(uid), { error: Object.assign(new Error(t('errors.connection.closed')), { unsent: true }) }); continue; }
      try { out.set(Number(uid), await fn(uid)); } catch (error) { out.set(Number(uid), { error }); }
    }
    return out;
  }
  async append(p, raw, flags = []) {
    // keepCidLinks: the html keeps pointing at its inline pictures by Content-ID, as a server stores it.
    const parsed = await simpleParser(raw, { keepCidLinks: true });
    const box = this.box(p);
    // An invitation's calendar part is kept as one; fetchSource rebuilds it with its invite.ics copy, so that isn't kept twice.
    const calendar = (parsed.attachments || []).find((a) => /^text\/calendar$/i.test(a.contentType) && a.contentDisposition !== 'attachment');
    const type = calendar && calendar.headers && typeof calendar.headers.get === 'function' ? calendar.headers.get('content-type') : null;
    const icalEvent = calendar ? { method: (type && type.params && type.params.method) || 'PUBLISH', content: calendar.content.toString('utf8') } : null;
    const kept = (parsed.attachments || []).filter((a) => a !== calendar && !(calendar && a.content.equals(calendar.content)));
    const m = {
      uid: this.load().nextUid++, from: util.addressFromParsed(parsed.from)[0] || { name: '', address: DEMO_EMAIL }, to: util.addressFromParsed(parsed.to),
      cc: util.addressFromParsed(parsed.cc), bcc: util.addressFromParsed(parsed.bcc), subject: parsed.subject || '', date: (parsed.date || new Date()).getTime(),
      html: parsed.html || null, text: parsed.text || null, inReplyTo: parsed.inReplyTo || null, references: parsed.references || null, ...(icalEvent ? { icalEvent } : {}),
      attachments: kept.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content.toString('base64'), encoding: 'base64',
        cid: a.contentId ? a.contentId.replace(/[<>]/g, '') : undefined })),
      messageId: parsed.messageId || `<demo-${Date.now()}@example.com>`, flags: [...flags]
    };
    box.messages.push(m);
    this.persist();
    return m.uid;
  }
  async send(mail) {
    const raw = await new MailComposer({ ...mail, attachDataUrls: true }).compile().build();
    const recipients = [...(mail.to || []), ...(mail.cc || []), ...(mail.bcc || [])].map((a) => String(a.address || a).toLowerCase());
    // Mail to the demo account itself lands in its inbox, like a real round trip.
    if (recipients.includes(DEMO_EMAIL)) await this.append('INBOX', raw, []);
    return raw;
  }
  savesSentCopy() { return false; }
  async close() {}
}

module.exports = { DemoAccount, DEMO_EMAIL, seed };
