'use strict';
// Alerts for DMs, mentions and replies to the person's own messages, and taking them back (team chat contract 3.10, #376).
// A silenced due room still gets notified = head, so turning alerts back on brings nothing old.
const wire = require('./wire');
const { t, getLocale } = require('../../i18n');
const BODY_CHARS = 120;
const LINES = 3;
const FETCH = 20;
const chatHidden = (svc, s) => (svc.chatHidden ? Boolean(svc.chatHidden()) : Array.isArray(s.hiddenModes) && s.hiddenModes.includes('chat'));
const alertsOn = (svc) => { const s = svc.settings(); return Boolean(s) && s.chatNotifications !== false && !chatHidden(svc, s); };
const roomKey = (ws, room) => `chat:${ws}:${room}`;
const summaryKey = (ws) => `chat:${ws}:summary`;
// DMs and channels with mentions first, then channels that may hold a reply, most recent activity first.
const DUE = `SELECT * FROM room WHERE ws = ? AND head > notified
               AND ((kind = 'dm' AND unread > 0) OR (kind <> 'dm' AND (mentions > 0 OR unread > 0)))
             ORDER BY CASE WHEN kind <> 'dm' AND COALESCE(mentions, 0) <= 0 THEN 1 ELSE 0 END, COALESCE(lastAt, 0) DESC, head DESC, id`;
const isDue = (room) => room.head > room.notified && (room.kind === 'dm' ? room.unread > 0 : room.mentions > 0 || room.unread > 0);
const repliesOnly = (room) => room.kind !== 'dm' && !(room.mentions > 0);
const looked = (room) => room.notified > Math.max(room.read, room.readLocal);
const readTo = (room) => Math.max(room.read, room.readLocal) >= room.notified;

function parseJson(text, fallback) {
  if (text === null || text === undefined) return fallback;
  if (typeof text !== 'string') return text;
  try { return JSON.parse(text); } catch (_) { return fallback; }
}

function displayName(member) {
  if (!member) return t('chat.log.formerMember');
  if (member.state === 'deleted') return t('chat.log.deletedMember');
  return String(member.name || '').trim() || t('chat.log.formerMember');
}

// Strips common chat Markdown markers (rich contract 3.3) for one-line alerts; this is not the renderer's parser.
function plainText(text) {
  const escapes = [];
  let out = String(text || '').replace(/\\([\\`*_~[\]()#>\-+.!])/g, (_, ch) => `\uE002${escapes.push(ch) - 1}\uE003`);
  out = out.split('\n').filter((line) => !/^\s*```/.test(line))
    .map((line) => line.replace(/^\s{0,3}#{1,3}\s+/, '').replace(/^\s*(>\s?)+/, '').replace(/^\s*[-*+]\s+/, '')).join('\n');
  out = out.replace(/`([^`\n]+)`/g, '$1').replace(/\[([^\]\n]+)\]\((?:https?:|mailto:)[^)\s]+\)/g, '$1')
    .replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, '$1').replace(/(^|[^\p{L}\p{N}_])__(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])/gu, '$1$2')
    .replace(/~~(?=\S)([^\n]*?\S)~~/g, '$1').replace(/(^|[^*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, '$1$2')
    .replace(/(^|[^\p{L}\p{N}_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/gu, '$1$2');
  return out.replace(/\uE002(\d+)\uE003/g, (_, i) => escapes[Number(i)]);
}

function alertText(text, mentions, files = 0) {
  let out = String(text || '');
  const names = [];
  if (Array.isArray(mentions) && mentions.length && !wire.mentionRule(out, mentions)) {
    const bytes = Buffer.from(out, 'utf8');
    let at = 0;
    let built = '';
    for (const m of mentions) {
      built += bytes.subarray(at, m.start).toString('utf8');
      const part = bytes.subarray(m.start, m.end).toString('utf8');
      built += `\uE000${names.push(part.startsWith('@') ? part : `@${part}`) - 1}\uE001`;
      at = m.end;
    }
    out = built + bytes.subarray(at).toString('utf8');
  }
  out = plainText(out).replace(/\uE000(\d+)\uE001/g, (_, i) => names[Number(i)] ?? '');
  out = out.replace(/\s+/g, ' ').trim();
  if (!out && files > 0) out = files === 1 ? say('chat.notify.sentFile', {}, 'Sent a file')
    : say('chat.notify.sentFiles', { n: files, count: files }, `Sent ${files} files`);
  const chars = Array.from(out);
  return chars.length > BODY_CHARS ? `${chars.slice(0, BODY_CHARS).join('').trimEnd()}…` : out;
}
function say(key, params, fallback) { try { return t(key, params); } catch (_) { return fallback; } }

class Notifier {
  static METHODS = {};
  constructor(svc) { this.svc = svc; this.shown = new Map(); }
  async afterRun(ws) {
    const svc = this.svc;
    const store = svc.store;
    const row = store && store.getWs(ws);
    if (!row) return;
    const epoch = svc.epoch;
    const rev = svc.revision(ws);
    this.takeBackRead(ws);
    if (row.state !== 'ok' || row.fresh || !row.me) return;
    const due = store.all(DUE, ws);
    if (!due.length) return;
    const on = alertsOn(svc);
    const ctx = this.context(ws, row);
    let slots = svc.timing.notifyRooms;
    let fetches = svc.timing.notifyRooms;
    const rest = [];
    for (const { id } of due) {
      svc.guard(epoch);
      let room = store.getRoom(ws, id);
      if (!room || !isDue(room)) continue;
      if (!on || room.muted || svc.isOnScreen(ws, id)) { this.mark(ws, id, room.head); continue; }
      const only = repliesOnly(room);
      const after = Math.max(room.read, room.readLocal, room.notified);
      let messages = this.cachedMessages(ws, room, after, ctx);
      if (messages !== null && !messages.length) { this.mark(ws, id, room.head); continue; }
      // A channel looked at since it was last read loads no second page, unless it is open in an unfocused window.
      if (messages === null && only && looked(room) && !this.open(ws, id)) { this.mark(ws, id, room.head); continue; }
      // What may be a reply waits for a run with room for it, rather than going into the summary unseen.
      if (slots <= 0) { if (!only || messages !== null) rest.push(room); continue; }
      if (messages === null) {
        if (fetches <= 0) { if (!only) rest.push(room); continue; }
        fetches -= 1;
        const head = room.head;
        let page = null;
        try { page = await this.fetchPage(ws, room); } catch (err) { if (svc.isStale(err)) throw err; }
        svc.guard(epoch);
        // A page from before a reset or restore may hold removed messages.
        if (svc.revision(ws) !== rev) return;
        ctx.blocked = this.blocks(ws);
        if (!page) continue;
        room = store.getRoom(ws, id);
        if (!room || !isDue(room)) continue;
        if (room.muted || svc.isOnScreen(ws, id) || !alertsOn(svc)) { this.mark(ws, id, room.head); continue; }
        // The page covers up to the head it was asked for; what came after waits for the next run.
        room = { ...room, head: Math.min(room.head, head) };
        messages = this.pageMessages(ws, room, Math.max(room.read, room.readLocal, room.notified), page, ctx);
        if (messages === null && repliesOnly(room)) { this.mark(ws, id, room.head); continue; }
        if (messages === null) { rest.push(room); continue; }
        if (!messages.length) { this.mark(ws, id, room.head); continue; }
      }
      this.alert(ws, room, messages, ctx);
      slots -= 1;
    }
    if (rest.length) this.summarize(ws, rest, ctx);
  }
  open(ws, room) { const active = this.svc.active; return Boolean(active && active.ws === ws && active.room === room); }
  onRead(ws, room) {
    const store = this.svc.store;
    const row = store && store.getRoom(ws, room);
    if (!row || readTo(row)) this.takeBack(ws, room);
  }
  onRemoved(ws, room, ids) {
    if (!Array.isArray(ids) || !ids.length) return;
    const store = this.svc.store;
    const entry = this.shown.get(roomKey(ws, room));
    const noticed = new Set(store ? store.noticesForRoom(ws, room).map((n) => n.message) : []);
    if (ids.some((id) => noticed.has(id) || (entry && entry.messages && entry.messages.has(id)))) this.takeBack(ws, room);
  }
  onEvicted(ws, room) { this.takeBack(ws, room); }
  onReset(ws) { this.onWorkspaceGone(ws); }
  onWorkspaceGone(ws) {
    for (const [id, entry] of [...this.shown]) { if (entry.ws !== ws) continue; this.shown.delete(id); this.svc.hide(id); }
  }
  clear() { const ids = [...this.shown.keys()]; this.shown.clear(); for (const id of ids) this.svc.hide(id); }
  context(ws, row) {
    const store = this.svc.store;
    const members = new Map(store.listMembers(ws).map((m) => [m.id, m]));
    return { ws, me: row.me, members, blocked: this.blocks(ws), suffix: store.listWs().length > 1 ? row.name : null };
  }
  blocks(ws) { return new Set(this.svc.store.listBlocks(ws).map((b) => b.member)); }
  rootActor(ws, room, rootId, ctx) {
    if (ctx.roots && ctx.roots.has(rootId)) return ctx.roots.get(rootId);
    const row = this.svc.store.get(`SELECT actor FROM event WHERE ws = ? AND id = ? AND room = ? AND root IS NULL`, ws, rootId, room.id);
    return row ? row.actor : null;
  }
  qualifies(message, room, ctx) {
    if (message.actor === ctx.me || ctx.blocked.has(message.actor)) return false;
    if (typeof message.text !== 'string') return false;
    if (!message.text && !(Array.isArray(message.attachments) && message.attachments.length)) return false;
    if (room.kind === 'dm') return true;
    if (Array.isArray(message.mentions) && message.mentions.some((m) => m && m.actor === ctx.me)) return true;
    return Boolean(message.root) && this.rootActor(ctx.ws, room, message.root, ctx) === ctx.me;
  }
  cachedMessages(ws, room, after, ctx) {
    if (room.hi === null || room.hi === undefined || room.hi < room.head) return null;
    const rows = this.svc.store.all(
      `SELECT id, seq, actor, root, text, mentions, attachments FROM event
         WHERE ws = ? AND room = ? AND seq > ? AND seq <= ? AND kind = 'message.posted' AND redacted = 0 AND text IS NOT NULL
         ORDER BY seq`, ws, room.id, after, room.head)
      .map((r) => ({ ...r, mentions: parseJson(r.mentions, []), attachments: parseJson(r.attachments, []) })).filter((m) => this.qualifies(m, room, ctx));
    if (rows.length) return rows.slice(-LINES);
    return room.lo !== null && room.lo <= Math.max(after + 1, room.floor || 0) ? [] : null;
  }
  async fetchPage(ws, room) {
    return wire.checkEvents(await this.svc.call(ws, 'GET', `/conversations/${room.id}/events?before=${room.head + 1}&limit=${FETCH}`));
  }
  pageMessages(ws, room, after, page, ctx) {
    const store = this.svc.store;
    const roots = new Map(page.events.filter((e) => e.kind === 'message.posted' && !e.root).map((e) => [e.id, e.actor]));
    const shown = page.events
      .filter((e) => e.kind === 'message.posted' && !e.redacted && e.seq > after && e.seq <= room.head)
      .filter((e) => e.seq >= (room.floor || 0) && !store.hasTombstone(ws, e.id))
      .filter((e) => this.qualifies(e, room, { ...ctx, roots }))
      .slice(-LINES);
    if (shown.length) return shown;
    const reached = !page.more || (page.events.length > 0 && page.events[0].seq <= after + 1);
    return reached ? [] : null;
  }
  title(room, ctx) {
    let title;
    if (room.kind === 'dm') {
      const others = [...new Set(parseJson(room.participants, []))].filter((id) => id !== ctx.me);
      const names = others.map((id) => displayName(ctx.members.get(id)));
      if (!names.length) title = displayName(ctx.members.get(ctx.me));
      else if (names.length === 1) title = names[0];
      else if (names.length <= 3) title = new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(names);
      else title = `${names.slice(0, 2).join(', ')}${t('reader.recipients.others', { count: names.length - 2 })}`;
    } else title = `#${room.name}`;
    return ctx.suffix ? `${title} · ${ctx.suffix}` : title;
  }
  line(message, ctx) {
    const files = Array.isArray(message.attachments) ? message.attachments.length : 0;
    const said = { name: displayName(ctx.members.get(message.actor)), text: alertText(message.text, message.mentions, files) };
    return message.root ? say('chat.notify.reply', said, `${said.name} replied: ${said.text}`) : t('chat.notify.body', said);
  }
  mark(ws, room, head) {
    this.svc.store.run('UPDATE room SET notified = MAX(notified, ?) WHERE ws = ? AND id = ?', head, ws, room);
  }
  alert(ws, room, messages, ctx) {
    const svc = this.svc;
    const store = svc.store;
    const id = roomKey(ws, room.id);
    const newest = messages[messages.length - 1];
    store.tx(() => {
      this.mark(ws, room.id, room.head);
      store.deleteNotices(ws, room.id);
      store.addNotices(ws, room.id, messages.map((m) => ({ message: m.id, seq: m.seq })));
    });
    this.shown.set(id, { ws, room: room.id, messages: new Set(messages.map((m) => m.id)) });
    const title = this.title(room, ctx);
    svc.show({ id, title, body: messages.map((m) => this.line(m, ctx)).join('\n'), open: { ws, conversation: room.id, seq: newest.seq } });
  }
  summarize(ws, rooms, ctx) {
    const svc = this.svc;
    const id = summaryKey(ws);
    svc.store.tx(() => { for (const room of rooms) this.mark(ws, room.id, room.head); });
    const before = this.shown.get(id);
    const set = new Set(before ? before.rooms : []);
    for (const room of rooms) set.add(room.id);
    this.shown.set(id, { ws, rooms: set });
    const title = t('chat.notify.summaryTitle');
    svc.show({
      id,
      title: ctx.suffix ? `${title} · ${ctx.suffix}` : title,
      body: t('chat.notify.summaryBody', { count: set.size }),
      open: { ws, conversation: rooms[0].id, seq: rooms[0].head }
    });
  }
  takeBack(ws, room) {
    const svc = this.svc;
    const store = svc.store;
    const id = roomKey(ws, room);
    let had = this.shown.delete(id);
    if (store && store.getRoom(ws, room) && store.deleteNotices(ws, room).length) had = true;
    if (had) svc.hide(id);
    const sid = summaryKey(ws);
    const summary = this.shown.get(sid);
    if (summary && summary.rooms.delete(room) && summary.rooms.size === 0) { this.shown.delete(sid); svc.hide(sid); }
  }
  takeBackRead(ws) {
    const store = this.svc.store;
    const rooms = new Set(store.all('SELECT DISTINCT room FROM notice WHERE ws = ?', ws).map((r) => r.room));
    for (const entry of this.shown.values()) {
      if (entry.ws !== ws) continue;
      if (entry.room) rooms.add(entry.room);
      if (entry.rooms) for (const room of entry.rooms) rooms.add(room);
    }
    for (const room of rooms) { const row = store.getRoom(ws, room); if (!row || readTo(row)) this.takeBack(ws, room); }
  }
}
module.exports = { Notifier, alertText, plainText };
