'use strict';
const { t } = require('../i18n');
const { ImapFlow } = require('imapflow');
const { hasCapability, canUseFlag } = require('imapflow/lib/tools.js');
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const util = require('./mailutil');
const { SIGNAL_HEADERS, headerMap, mailSignals } = require('./categories/signals');
const { appPasswordProvider } = require('./providers');

const PREVIEW_BYTES = 4096;
const STORED = ['messageId', 'inReplyTo', 'subject', 'from', 'to', 'cc', 'replyTo', 'date', 'preview', 'hasAttachments', 'size'];
const SET_CHARS = 4000; // well under the 8000 octets a server must take for a command line (RFC 7162, section 4)
const TURN = 100; // emails per mailbox lock in a batch, so the user's other commands get their go between turns
const UIDNEXT_FRESH_MS = 60000;
const AUTO_SENT_HOSTS = /(gmail\.com|googlemail\.com|office365\.com|outlook\.com)$/i; // SMTP already files a Sent copy
const NETWORK = [[/ENOTFOUND|EAI_AGAIN/i, 'host', () => t('errors.connection.host')], [/ECONNREFUSED/i, 'refused', () => t('errors.connection.refused')],
  [/ETIMEDOUT|timeout/i, 'timeout', () => t('errors.connection.timeout')], [/certificate|self.signed|CERT_/i, 'certificate', () => t('errors.connection.certificate')]];
const FLAG_STORES = [['unread', true, 'messageFlagsRemove', '\\Seen'], ['unread', false, 'messageFlagsAdd', '\\Seen'], ['starred', true, 'messageFlagsAdd', '\\Flagged'],
  ['starred', false, 'messageFlagsRemove', '\\Flagged'], ['answered', true, 'messageFlagsAdd', '\\Answered']];
function uidChunks(uids) {
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const chunks = [];
  let chunk = { set: '', uids: [] };
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    const part = i === j ? String(sorted[i]) : `${sorted[i]}:${sorted[j]}`;
    if (chunk.set && chunk.set.length + 1 + part.length > SET_CHARS) { chunks.push(chunk); chunk = { set: '', uids: [] }; }
    chunk.set = chunk.set ? `${chunk.set},${part}` : part;
    chunk.uids.push(...sorted.slice(i, j + 1));
    i = j + 1;
  }
  if (chunk.set) chunks.push(chunk);
  return chunks;
}
const uidSets = (uids) => uidChunks(uids).map((c) => c.set);
// refused: read back as unchanged. unknown: no proof either way, so the engine syncs first. unsent: no command went out.
const refusal = (key, extra = {}) => Object.assign(new Error(t(key)), { refused: true, ...extra });
const uncertain = (key, extra = {}) => Object.assign(new Error(t(key)), { unknown: true, ...extra });
const unsent = (key) => Object.assign(new Error(t(key)), { unsent: true });
const closedError = () => new Error(t('errors.connection.closed'));
const has = (client, capability) => Boolean(client.capabilities) && hasCapability({ capabilities: client.capabilities, enabled: client.enabled || new Set() }, capability);
const canMove = (client) => !client.capabilities || has(client, 'MOVE');
const modseqs = (client) => Boolean(client.enabled && client.enabled.has('CONDSTORE') && client.mailbox && !client.mailbox.noModseq);
const flagState = (flags) => ({ unread: !flags.has('\\Seen'), starred: flags.has('\\Flagged'), answered: flags.has('\\Answered') });
const failedAs = (client, err) => (client.usable !== false && err && err.responseStatus ? 'no' : 'lost'); // NO/BAD, or no answer
const line = () => ({ client: null, busy: false, idle: Promise.resolve(), queue: { now: [], later: [] } });
const errorText = (err) => String((err && (err.responseText || err.response || err.message)) || err);
async function folderState(client, path) {
  if (client.usable === false) return null;
  try {
    const s = await client.status(path, { uidNext: true, uidValidity: true });
    return !s || s.uidNext == null || s.uidValidity == null ? null : { validity: String(s.uidValidity), next: Number(s.uidNext) };
  } catch (_) { return null; }
}
// Map uid → { flags, modseq }, or null. An EXPUNGE during the read proves nothing, so it reads once more.
async function readMany(client, uids) {
  if (client.usable === false) return null;
  const want = new Set(uids.map(Number));
  for (let attempt = 0; attempt < 2; attempt++) {
    let expunged = false;
    const onExpunge = () => (expunged = true);
    if (typeof client.on === 'function') client.on('expunge', onExpunge);
    const out = new Map();
    try {
      for (const set of uidSets([...want])) {
        for (const m of (await client.fetchAll(set, { uid: true, flags: true }, { uid: true })) || []) {
          const uid = Number(m && m.uid);
          if (want.has(uid) && m.flags) out.set(uid, { flags: m.flags, modseq: m.modseq != null ? String(m.modseq) : null });
        }
      }
    } catch (_) { return null; } finally { if (typeof client.off === 'function') client.off('expunge', onExpunge); }
    if (client.usable === false) return null;
    if (!expunged) return out;
  }
  return null;
}
function fetchLine(untagged) {
  const list = (untagged && untagged.attributes && untagged.attributes[1]) || [];
  const out = { uid: null, modseq: null };
  for (let i = 0; i + 1 < list.length; i += 2) {
    const key = String((list[i] && list[i].value) || '').toUpperCase();
    const value = list[i + 1];
    if (key === 'UID') out.uid = Number(value && value.value);
    else if (key === 'MODSEQ' && Array.isArray(value) && value[0] && /^\d+$/.test(String(value[0].value))) out.modseq = String(value[0].value);
  }
  return out;
}
function answerCode(response) {
  const section = response && response.attributes && response.attributes[0] && response.attributes[0].section;
  return section && section[0] && typeof section[0].value === 'string' ? section[0].value.toUpperCase() : '';
}
// By hand: imapflow reports a MODIFIED store as success and puts UNCHANGEDSINCE after the flags (RFC 7162 3.1.3 has it
// before). modseq only when exactly one FETCH can be of this email and names its UID: other sessions' changes come as FETCH too.
async function storeDeleted(client, uid, op, since = null) {
  if (op === '+' && !canUseFlag(client.mailbox, '\\Deleted')) return { status: 'no' };
  const attributes = [{ type: 'SEQUENCE', value: String(uid) }];
  if (since != null) attributes.push([{ type: 'ATOM', value: 'UNCHANGEDSINCE' }, { type: 'ATOM', value: String(since) }]);
  attributes.push({ type: 'ATOM', value: `${op}FLAGS` }, [{ type: 'ATOM', value: '\\Deleted' }]);
  let modseq = null, lines = 0, named = 0;
  const onFetch = async (untagged) => {
    const line = fetchLine(untagged);
    if (line.uid !== Number(uid) && Number.isInteger(line.uid)) return;
    lines++;
    if (line.uid === Number(uid)) { named++; modseq = line.modseq; }
  };
  try {
    const response = await client.exec('UID STORE', attributes, { untagged: { FETCH: onFetch } });
    const code = answerCode(response.response);
    response.next();
    return code === 'MODIFIED' ? { status: 'modified' } : { status: 'ok', modseq: lines === 1 && named === 1 ? modseq : null };
  } catch (err) { return { status: failedAs(client, err) }; }
}
// Only UID EXPUNGE (UIDPLUS): a plain EXPUNGE removes every email marked \Deleted, also by other apps.
async function expungeOne(client, uid) {
  try { (await client.exec('UID EXPUNGE', [{ type: 'SEQUENCE', value: String(uid) }])).next(); return 'ok'; } catch (err) { return failedAs(client, err); }
}
// When the EXPUNGE fails, \Deleted comes off only when MODSEQs prove this STORE set it: another app may have set it.
async function deleteOne(client, uid, before) {
  const since = before && before.modseq && !before.flags.has('\\Deleted') ? before.modseq : null;
  let set = await storeDeleted(client, uid, '+', since);
  const mine = since != null && set.status === 'ok' ? set.modseq : null;
  if (set.status === 'modified') set = await storeDeleted(client, uid, '+');
  if (set.status !== 'ok') return set.status === 'lost' ? 'lost' : 'store';
  const expunged = await expungeOne(client, uid);
  if (expunged !== 'no') return expunged === 'ok' ? 'deleted' : 'lost';
  if (mine && (await storeDeleted(client, uid, '-', mine)).status === 'lost') return 'lost';
  return 'expunge';
}
function authFailed(err) {
  if (!err || err.oauth) return false;
  if (err.authenticationFailed || err.code === 'EAUTH') return true;
  return /AUTHENTICATIONFAILED|Invalid credentials|authentication failed|535|Username and Password not accepted|Application-specific password required/i.test(errorText(err));
}
function friendlyError(err, account = null) {
  const msg = errorText(err);
  if (err && err.oauth) return msg;
  if (authFailed(err)) {
    const provider = appPasswordProvider(account);
    if (provider === 'google') return t('errors.connection.googleAppPassword');
    if (provider === 'yahoo') return t('errors.connection.yahooAppPassword');
    return t('errors.connection.auth');
  }
  const hit = NETWORK.find(([re]) => re.test(msg));
  return hit ? hit[2]() : msg;
}
function errorCode(err) {
  if (!err) return null;
  if (err.oauth) return 'oauth';
  if (authFailed(err)) return 'auth';
  const code = typeof err.code === 'string' ? err.code : '';
  const msg = `${errorText(err)} ${code}`;
  const hit = NETWORK.find(([re]) => re.test(msg));
  return hit ? hit[1] : /^[A-Za-z][A-Za-z0-9_]{1,30}$/.test(code) ? code : 'other';
}
async function unseenBelow(client, first) {
  if (!first) return null;
  if (first === 1) return 0;
  try {
    const found = await client.search({ seen: false, uid: `1:${first - 1}` }, { uid: true, returnOptions: ['COUNT'] });
    return Array.isArray(found) ? found.length : found && Number.isInteger(found.count) ? found.count : null;
  } catch (_) { return null; }
}
async function flagsOf(client, uids) {
  try {
    const out = [];
    for await (const m of client.fetch(uids.join(','), { uid: true, flags: true }, { uid: true })) out.push({ uid: m.uid, ...flagState(m.flags || new Set()) });
    return out;
  } catch (_) { return null; }
}
async function searchUids(client, criteria, query, { gmail = true } = {}) {
  if (gmail && client.capabilities && client.capabilities.has('X-GM-EXT-1')) {
    try { const found = await client.search({ ...criteria, gmraw: query }, { uid: true }); if (Array.isArray(found)) return found; } catch (_) {}
  }
  const found = await client.search({ ...criteria, or: [{ subject: query }, { from: query }, { to: query }, { cc: query }] }, { uid: true });
  if (!Array.isArray(found)) throw new Error(t('errors.search.refused'));
  return found;
}
async function describe(client, rows, { known = new Map(), signals = false, references = false, tabs = null } = {}) {
  // A non-numeric cached date came from an unreadable Date header: describe it again to get INTERNALDATE.
  const cached = (uid, prior = known.get(uid)) => Boolean(prior) && STORED.every((k) => k in prior) && Number.isFinite(prior.date);
  const fetchInto = async (map, set, query, value = (m) => m) => { for await (const m of client.fetch(set, { uid: true, ...query }, { uid: true })) map.set(m.uid, value(m)); };
  const fresh = rows.filter((m) => !cached(m.uid)).map((m) => m.uid);
  const details = new Map();
  if (fresh.length) {
    await fetchInto(details, fresh.join(','), { envelope: true, bodyStructure: true, internalDate: true, size: true });
    // imapflow silently skips a FETCH it can't parse (over 25 levels of parentheses): ask those without the structure.
    const missing = fresh.filter((uid) => !details.has(uid));
    if (missing.length) await fetchInto(details, missing.join(','), { envelope: true, internalDate: true, size: true });
  }
  const previews = new Map();
  const byPart = new Map();
  for (const m of details.values()) {
    const node = util.findPreviewPart(m.bodyStructure);
    if (node) byPart.set(util.partKey(node), [...(byPart.get(util.partKey(node)) || []), { uid: m.uid, node }]);
  }
  for (const [key, items] of byPart) {
    const nodes = new Map(items.map((i) => [i.uid, i.node]));
    for await (const m of client.fetch(items.map((i) => i.uid).join(','), { uid: true, bodyParts: [{ key, maxLength: PREVIEW_BYTES }] }, { uid: true })) {
      const node = nodes.get(m.uid);
      const buf = m.bodyParts && m.bodyParts.values().next().value;
      if (!buf || !node) continue;
      const effective = m.binaryParts && m.binaryParts.size > 0 ? { ...node, encoding: '7bit' } : node;
      try { previews.set(m.uid, util.previewFromPart(buf, effective)); } catch (_) { previews.set(m.uid, ''); }
    }
  }
  const kinds = new Map();
  const refs = new Map();
  if (signals) {
    const need = rows.filter((r) => details.has(r.uid) || !(known.get(r.uid) || {}).signals).map((r) => r.uid);
    if (need.length) await fetchInto(kinds, need.join(','), { headers: SIGNAL_HEADERS }, (m) => mailSignals(m.headers));
  }
  if (references) { // new messages, and once for caches from before Rukoo kept References
    const need = rows.filter((r) => details.has(r.uid) || !Array.isArray((known.get(r.uid) || {}).references)).map((r) => r.uid);
    for (const set of uidSets(need)) await fetchInto(refs, set, { headers: ['references'] }, (m) => util.referenceIds(headerMap(m.headers).references));
  }
  const extra = (uid, prior) => {
    const kind = kinds.get(uid) || (prior && prior.signals);
    const named = refs.get(uid) || (prior && prior.references);
    const tab = tabs ? tabs.get(uid) || 'primary' : prior && prior.gmailTab;
    return { ...(kind ? { signals: kind } : {}), ...(Array.isArray(named) ? { references: named } : {}), ...(tab ? { gmailTab: tab } : {}) };
  };
  const messages = [];
  for (const row of rows) {
    const state = flagState(row.flags || new Set());
    const m = details.get(row.uid);
    const prior = known.get(row.uid);
    if (!m && cached(row.uid)) messages.push({ uid: row.uid, ...Object.fromEntries(STORED.map((k) => [k, prior[k]])), ...state, ...extra(row.uid, prior) });
    if (!m) continue;
    const env = m.envelope || {};
    messages.push({
      uid: m.uid, messageId: env.messageId || null, inReplyTo: env.inReplyTo || null, subject: env.subject || '',
      from: util.addressFromEnvelope(env.from)[0] || { name: '', address: '' }, to: util.addressFromEnvelope(env.to),
      cc: util.addressFromEnvelope(env.cc), replyTo: util.addressFromEnvelope(env.replyTo),
      date: util.validTime(env.date, m.internalDate) ?? Date.now(), // an unparseable Date header: when the server got it
      preview: previews.has(m.uid) ? previews.get(m.uid) : prior ? prior.preview || '' : '',
      ...state, hasAttachments: util.hasAttachments(m.bodyStructure), size: m.size || 0, ...extra(m.uid, prior)
    });
  }
  return messages;
}
const inMailbox = (path, options, work) => async (client) => {
  const lock = await client.getMailboxLock(path, options);
  try { return await work(client); } finally { lock.release(); }
};
async function logoutOrClose(client) {
  try { await client.logout(); } catch (_) { client.close(); }
}

class ImapAccount {
  constructor(account, credentials) {
    Object.assign(this, { account, credentials, main: line(), reader: line(), oneConnection: false, closed: false, uidNexts: new Map() });
  }
  async auth(user) {
    const c = this.credentials;
    return c && typeof c === 'object' && c.accessToken ? { user, accessToken: await c.accessToken() } : { user, pass: c };
  }
  async imapOptions() {
    const { imap } = this.account;
    return { host: imap.host, port: Number(imap.port), secure: Boolean(imap.secure), auth: await this.auth(imap.user || this.account.email), logger: false, emitLogs: false,
      connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: 5 * 60 * 1000, tls: { rejectUnauthorized: !imap.allowInvalidCert } };
  }
  async transport() {
    const { smtp } = this.account;
    const auth = await this.auth(smtp.user || this.account.email);
    return nodemailer.createTransport({ host: smtp.host, port: Number(smtp.port), secure: Boolean(smtp.secure), requireTLS: !smtp.secure,
      auth: auth.accessToken ? { type: 'OAuth2', user: auth.user, accessToken: auth.accessToken } : auth, connectionTimeout: 20000, tls: { rejectUnauthorized: !smtp.allowInvalidCert } });
  }
  async connect(conn = this.main) {
    if (conn.client && conn.client.usable) return conn.client;
    const client = new ImapFlow(await this.imapOptions());
    const drop = () => { if (conn.client === client) conn.client = null; };
    client.on('error', drop).on('close', drop);
    try { await client.connect(); } catch (err) { client.close(); throw err; } // a rejected login can leave the socket open
    if (this.closed) { client.logout().catch(() => client.close()); throw closedError(); }
    conn.client = client;
    return client;
  }
  run(fn, { background = false } = {}) { return this.queue(this.main, fn, background); }
  read(fn) { return this.oneConnection ? this.run(fn) : this.queue(this.reader, fn, false); }
  queue(conn, fn, background) { return new Promise((resolve, reject) => { conn.queue[background ? 'later' : 'now'].push({ fn, resolve, reject }); this.drain(conn); }); }
  async drain(conn) {
    if (conn.busy) return;
    conn.busy = true;
    let done;
    conn.idle = new Promise((resolve) => (done = resolve));
    try {
      for (let task; (task = conn.queue.now.shift() || conn.queue.later.shift()); ) {
        if (this.closed) { task.reject(closedError()); continue; }
        let client;
        try { client = await this.connect(conn); } catch (err) { client = await this.oneAtATime(conn, task, err); if (!client) continue; }
        if (this.closed) { task.reject(closedError()); continue; } // closed while it connected
        try { task.resolve(await task.fn(client)); } catch (err) { if (conn.client && !conn.client.usable) conn.client = null; task.reject(err); }
      }
    } finally { conn.busy = false; done(); }
  }
  // A server taking one connection at a time refuses the second: from then on everything goes over main.
  async oneAtATime(conn, task, err) {
    const other = conn === this.reader ? this.main : this.reader;
    if (!other.client || !other.client.usable) { task.reject(err); return null; }
    this.oneConnection = true;
    const handOver = (waiting) => this.run(waiting.fn).then(waiting.resolve, waiting.reject);
    if (conn === this.reader) { [task, ...conn.queue.now.splice(0)].forEach(handOver); return null; }
    this.reader.queue.now.splice(0).forEach(handOver);
    await this.reader.idle;
    const reader = this.reader.client;
    this.reader.client = null;
    if (reader) await logoutOrClose(reader);
    if (this.closed) { task.reject(closedError()); return null; }
    try { return await this.connect(conn); } catch (again) { task.reject(again); return null; }
  }
  async verify() {
    const client = new ImapFlow(await this.imapOptions());
    client.on('error', () => {});
    try { await client.connect(); await client.logout(); } catch (err) { client.close(); throw this.verifyError('IMAP', err); }
    try { const transport = await this.transport(); await transport.verify(); transport.close(); } catch (err) { throw this.verifyError('SMTP', err); }
  }
  verifyError(server, err) {
    const auth = authFailed(err);
    const provider = auth ? appPasswordProvider(this.account) : null;
    const out = new Error(provider ? friendlyError(err, this.account) : `${server}: ${friendlyError(err, this.account)}`);
    if (auth) out.code = 'auth';
    if (provider) out.appPasswordProvider = provider;
    return out;
  }
  listFolders({ background = false } = {}) {
    return this.run(async (client) => (await client.list()).filter((f) => !(f.flags && f.flags.has && f.flags.has('\\Noselect'))).map((f) => {
      const folder = { path: f.path, name: f.name, delimiter: f.delimiter, specialUse: f.specialUse || null, flags: f.flags ? Array.from(f.flags) : [] };
      folder.role = util.folderRole(folder);
      delete folder.flags;
      return folder;
    }), { background });
  }
  createFolder(name) {
    return this.run(async (client) => {
      const prefix = (client.namespace && client.namespace.prefix) || '';
      const res = await client.mailboxCreate(prefix + name);
      return (res && res.path) || prefix + name;
    });
  }
  syncFolder(path, { limit = 200, known: knownIn = new Map(), uidValidity = null, background = false, signals = false, gmailTabs = false, olderUnseen = false, keep = null } = {}) {
    return this.run(inMailbox(path, { readOnly: true }, async (client) => {
      const box = client.mailbox;
      const same = Boolean(uidValidity) && String(box.uidValidity) === String(uidValidity);
      const known = same ? knownIn : new Map();
      const result = { uidValidity: String(box.uidValidity), exists: box.exists, messages: [] };
      if (!box.exists) return result;
      const size = typeof limit === 'function' ? limit() : limit;
      const start = Math.max(1, box.exists - size + 1);
      const rows = [];
      for await (const m of client.fetch(`${start}:*`, { uid: true, flags: true })) rows.push(m);
      const first = rows.length ? Math.min(...rows.map((r) => r.uid)) : null;
      // Gmail's tabs aren't folders but its search finds them, asked each sync as mail moves; the rest is Primary.
      let tabs = null;
      if (gmailTabs && rows.length && client.capabilities && client.capabilities.has('X-GM-EXT-1')) {
        tabs = new Map();
        try {
          for (const tab of ['promotions', 'social', 'updates', 'forums']) {
            for (const uid of (await client.search({ uid: `${first}:*`, gmraw: `category:${tab}` }, { uid: true })) || []) tabs.set(uid, tab);
          }
        } catch (_) { tabs = null; }
      }
      if (olderUnseen) result.olderUnseen = start === 1 ? 0 : await unseenBelow(client, first);
      result.messages = await describe(client, rows, { known, signals, references: true, tabs });
      const older = same && keep ? (typeof keep === 'function' ? keep() : keep).filter((uid) => !first || uid < first) : [];
      if (older.length) result.kept = await flagsOf(client, older);
      return result;
    }), { background });
  }
  searchFolder(path, query, { below = null, limit = 50, known: knownIn = new Map(), uidValidity = null, signals = false, criteria = {}, gmail = true } = {}) {
    return this.run(inMailbox(path, { readOnly: true }, async (client) => {
      const box = client.mailbox;
      const known = uidValidity && String(box.uidValidity) === String(uidValidity) ? knownIn : new Map();
      const result = { uidValidity: String(box.uidValidity), total: 0, messages: [] };
      if (!box.exists || below === 1) return result;
      const uids = await searchUids(client, { ...criteria, uid: below ? `1:${below - 1}` : '1:*' }, query, { gmail });
      result.total = uids.length;
      const newest = [...uids].sort((a, b) => b - a).slice(0, limit);
      if (!newest.length) return result;
      const rows = [];
      for await (const m of client.fetch(newest.join(','), { uid: true, flags: true }, { uid: true })) rows.push(m);
      result.messages = await describe(client, rows, { known, signals });
      return result;
    }));
  }
  // imapflow fetches with PEEK; a prefetch opens the folder read-write like setFlags, so imapflow needn't reopen it.
  fetchSource(path, uid, { background = false } = {}) {
    const fetch = inMailbox(path, background ? {} : { readOnly: true }, async (client) => {
      const msg = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      if (!msg || !msg.source) throw new Error(t('errors.message.serverMissing'));
      return msg.source;
    });
    return background ? this.run(fetch, { background }) : this.read(fetch);
  }
  fetchReadable(path, uid) {
    return this.read(inMailbox(path, { readOnly: true }, async (client) => {
      const head = await client.fetchOne(String(uid), { uid: true, bodyStructure: true, headers: true, size: true }, { uid: true });
      if (!head || !head.bodyStructure || !head.headers) throw new Error(t('errors.message.serverMissing'));
      const keys = util.readableParts(head.bodyStructure, head.size);
      if (!keys) return null;
      const msg = await client.fetchOne(String(uid), { uid: true, bodyParts: keys }, { uid: true });
      // Every part or nothing: a missing text part would read as an empty one.
      if (!msg || !msg.bodyParts || !keys.every((key) => Buffer.isBuffer(msg.bodyParts.get(key.toLowerCase())))) throw new Error(t('errors.message.serverMissing'));
      return util.skeletonSource(head.headers, head.bodyStructure, msg.bodyParts);
    }));
  }
  setFlags(path, uid, patch) { return this.setFlagsMany(path, [uid], patch); }
  setFlagsMany(path, uids, { unread, starred, answered }) {
    const want = { unread, starred, answered };
    return this.run(inMailbox(path, undefined, async (client) => {
      const stored = [];
      try {
        const opts = { uid: true };
        for (const { set, uids: named } of uidChunks(uids)) {
          for (const [flag, value, op, name] of FLAG_STORES) {
            if (want[flag] === value && (await client[op](set, [name], opts)) === false) throw new Error(t('errors.flags.refused'));
          }
          stored.push(...named);
        }
      } catch (err) { throw Object.assign(err instanceof Error ? err : new Error(String(err)), { stored }); }
    }));
  }
  // work adds a uid to sent before its command and records its result; one without a result goes to the next turn.
  async inTurns(path, uids, expectUidValidity, unknownKey, work, stopped = null) {
    const results = new Map();
    const giveUp = (rest) => { const error = unsent('errors.connection.closed'); for (const uid of rest) results.set(uid, { error }); };
    let todo = [...new Set(uids.map(Number))];
    while (todo.length) {
      if (stopped && stopped()) { giveUp(todo); break; }
      const turn = todo.slice(0, TURN);
      const sent = new Set();
      try {
        await this.run(inMailbox(path, undefined, async (client) => {
          if (expectUidValidity != null && String(client.mailbox.uidValidity) !== String(expectUidValidity)) throw Object.assign(new Error(t('errors.folder.rebuilt')), { code: 'UIDVALIDITY' });
          if (client.idling) await client.noop(); // a lock on the open folder doesn't end IDLE, which hand-sent STOREs would wait behind
          await work(client, turn, results, sent);
        }));
      } catch (err) {
        const failed = Object.assign(err instanceof Error ? err : new Error(String(err)), { unsent: true });
        for (const uid of todo) if (!results.has(uid)) results.set(uid, { error: sent.has(uid) ? uncertain(unknownKey) : failed });
        break;
      }
      const left = todo.filter((uid) => !results.has(uid));
      if (left.length === todo.length) { giveUp(left); break; } // the connection was gone from the start
      todo = left;
    }
    return results;
  }
  async destinationState(client, path) {
    const known = this.uidNexts.get(path);
    if (known && Date.now() - known.at < UIDNEXT_FRESH_MS) return known;
    return this.knowState(path, await folderState(client, path));
  }
  knowState(path, state) {
    if (!state) { this.uidNexts.delete(path); return null; }
    const known = { ...state, at: Date.now() };
    this.uidNexts.set(path, known);
    return known;
  }
  movedInto(path, known, to, uidValidity) {
    if (!to || !uidValidity) return this.knowState(path, null);
    return this.knowState(path, { validity: uidValidity, next: known && known.validity === uidValidity ? Math.max(known.next, to + 1) : to + 1 });
  }
  // A failed move is refused only when the email is still here by its UID and the destination's UIDNEXT didn't move: imapflow
  // answers false for NO, BAD and a lost connection alike, and a server may copy before a NO (RFC 6851 3.3).
  async moveTurn(client, turn, destination, results, sent, stopped = null) {
    const opts = { uid: true };
    const move = canMove(client);
    if (!move && !has(client, 'UIDPLUS')) { for (const uid of turn) results.set(uid, { error: unsent('errors.move.noUidExpunge') }); return; }
    const validity = String(client.mailbox.uidValidity);
    const before = !move && modseqs(client) ? await readMany(client, turn) : null;
    let known = await this.destinationState(client, destination);
    const failed = [];
    let open = []; // failures not yet shown to have added nothing to the destination; clean: those shown to
    const clean = new Set();
    for (const uid of turn) {
      if (client.usable === false || (stopped && stopped())) break;
      sent.add(uid);
      const res = await client[move ? 'messageMove' : 'messageCopy'](String(uid), destination, opts).catch(() => false);
      if (!res) { failed.push(uid); open.push(uid); continue; }
      const to = res.uidMap ? res.uidMap.get(uid) || null : null;
      const uidValidity = res.uidValidity != null ? String(res.uidValidity) : null;
      if (known && to === known.next && uidValidity === known.validity) for (const u of open) clean.add(u);
      open = [];
      known = this.movedInto(destination, known, to, uidValidity);
      if (!move && (await deleteOne(client, uid, before && before.get(uid))) !== 'deleted') results.set(uid, { error: Object.assign(new Error(t('errors.move.copied')), { copied: true }) });
      else results.set(uid, { uid: to, uidValidity });
    }
    if (open.length) {
      const now = await folderState(client, destination);
      if (known && now && now.validity === known.validity && now.next === known.next) for (const u of open) clean.add(u);
      this.knowState(destination, now);
    }
    if (!failed.length) return;
    const here = await readMany(client, failed);
    const same = Boolean(here) && Boolean(client.mailbox) && String(client.mailbox.uidValidity) === validity;
    for (const uid of failed) results.set(uid, { error: same && here.has(uid) && clean.has(uid) ? refusal('errors.move.refused') : uncertain('errors.move.unknown') });
  }
  moveMany(path, uids, destination, { expectUidValidity = null, stopped = null } = {}) {
    return this.inTurns(path, uids, expectUidValidity, 'errors.move.unknown', (client, turn, results, sent) => this.moveTurn(client, turn, destination, results, sent, stopped), stopped);
  }
  async move(path, uid, destination, opts = {}) {
    const r = (await this.moveMany(path, [uid], destination, opts)).get(Number(uid));
    if (r.error) throw r.error;
    return { uid: r.uid, uidValidity: r.uidValidity };
  }
  deleteMany(path, uids, { expectUidValidity = null, stopped = null } = {}) {
    return this.inTurns(path, uids, expectUidValidity, 'errors.delete.unknown', async (client, turn, results, sent) => {
      if (!has(client, 'UIDPLUS')) { for (const uid of turn) results.set(uid, { error: unsent('errors.delete.noUidExpunge') }); return; }
      const validity = String(client.mailbox.uidValidity);
      const before = modseqs(client) ? await readMany(client, turn) : null;
      const stage = new Map();
      for (const uid of turn) {
        if (client.usable === false || (stopped && stopped())) break;
        sent.add(uid);
        const left = await deleteOne(client, uid, before && before.get(uid));
        if (left === 'deleted') results.set(uid, {});
        else if (left === 'lost') results.set(uid, { error: uncertain('errors.delete.unknown') });
        else stage.set(uid, left);
      }
      if (!stage.size) return;
      const read = await readMany(client, [...stage.keys()]);
      // The uids name the same emails only in the folder generation the turn began with.
      const after = read && client.mailbox && String(client.mailbox.uidValidity) === validity ? read : null;
      for (const [uid, at] of stage) {
        const m = after && after.get(uid);
        if (!m) results.set(uid, { error: uncertain('errors.delete.unknown') });
        else if (m.flags.has('\\Deleted')) results.set(uid, { error: refusal('errors.delete.stillMarked', { marked: true, stage: at }) });
        else results.set(uid, { error: refusal('errors.delete.refused', { stage: at }) });
      }
    }, stopped);
  }
  async deleteForever(path, uid, opts = {}) {
    const r = (await this.deleteMany(path, [uid], opts)).get(Number(uid));
    if (r.error) throw r.error;
  }
  append(path, raw, flags = []) {
    return this.run(async (client) => { const res = await client.append(path, raw, flags); return res && res.uid ? res.uid : null; });
  }
  static async compose({ keepBcc = false, ...mail }) {
    const node = new MailComposer({ ...mail, attachDataUrls: true }).compile();
    node.keepBcc = keepBcc; // drafts keep their Bcc header; sent mail must not reveal it
    return node.build();
  }
  async send(mail) {
    const raw = await ImapAccount.compose(mail);
    const transporter = await this.transport();
    try {
      const recipients = [...(mail.to || []), ...(mail.cc || []), ...(mail.bcc || [])].map((a) => a.address || a);
      await transporter.sendMail({ envelope: { from: mail.from.address, to: recipients }, raw });
    } catch (err) { throw new Error(friendlyError(err)); } finally { transporter.close(); }
    return raw;
  }
  savesSentCopy() { return AUTO_SENT_HOSTS.test(this.account.smtp.host || ''); }
  async close() {
    this.closed = true;
    const clients = [this.main.client, this.reader.client].filter(Boolean);
    this.main.client = this.reader.client = null;
    await Promise.all(clients.map(logoutOrClose));
  }
}

module.exports = { ImapAccount, friendlyError, errorCode, uidSets };
