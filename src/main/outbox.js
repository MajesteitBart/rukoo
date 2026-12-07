'use strict';
// Undo send (#104): an email waits here before it goes; main journals what waits (held.json), so a crash loses none (#256).
const crypto = require('crypto');
class Outbox {
  constructor({ send, sent = () => {}, failed = () => {}, changed = () => {}, timers = { setTimeout, clearTimeout }, now = Date.now }) {
    Object.assign(this, { sendMail: send, afterSent: sent, afterFailed: failed, onChange: changed, timers, now, entries: new Map() });
  }
  journal() { return [...this.entries.values()].map(({ id, restore, origin, state }) => ({ id, restore, origin, state })); }
  // The journal is a safety net: the outbox goes on without it.
  changed() { try { this.onChange(this.journal()); } catch (_) {} }
  get size() { return this.entries.size; }
  left() { return [...this.entries.values()].map(({ id, payload, restore, origin, state }) => ({ id, payload, restore, origin, state })); }
  queue({ payload, restore = null, origin = 'main', ms }) {
    const id = crypto.randomUUID();
    const entry = { id, payload, restore, origin, until: this.now() + ms, state: 'waiting', timer: null, done: null };
    entry.timer = this.timers.setTimeout(() => this.go(entry), ms);
    this.entries.set(id, entry);
    this.changed();
    return { id, until: entry.until };
  }
  waiting() { return [...this.entries.values()].filter((e) => e.state === 'waiting').length; }
  pause() {
    for (const entry of this.entries.values()) {
      if (entry.state === 'waiting' && entry.left === undefined) { this.timers.clearTimeout(entry.timer); entry.left = Math.max(0, entry.until - this.now()); }
    }
  }
  resume(min = 0) {
    const out = [];
    for (const entry of this.entries.values()) {
      if (entry.state !== 'waiting' || entry.left === undefined) continue;
      const ms = Math.max(entry.left, min);
      delete entry.left;
      entry.until = this.now() + ms;
      entry.timer = this.timers.setTimeout(() => this.go(entry), ms);
      out.push({ id: entry.id, ms, until: entry.until });
    }
    return out;
  }
  undo(id) {
    const entry = this.entries.get(id);
    if (!entry || entry.state !== 'waiting') return null;
    this.timers.clearTimeout(entry.timer);
    this.entries.delete(id);
    this.changed();
    return { payload: entry.payload, restore: entry.restore, origin: entry.origin };
  }
  flush() {
    for (const entry of this.entries.values()) { if (entry.state === 'waiting') { this.timers.clearTimeout(entry.timer); this.go(entry); } }
    return Promise.all([...this.entries.values()].map((entry) => entry.done)).then(() => {});
  }
  go(entry) {
    if (entry.state !== 'waiting') return entry.done;
    entry.state = 'sending';
    this.changed();
    entry.done = Promise.resolve().then(() => this.sendMail(entry.payload)).then(() => this.afterSent(entry), (err) => this.afterFailed(entry, err))
      .catch(() => {}).finally(() => { this.entries.delete(entry.id); this.changed(); });
    return entry.done;
  }
}
function askBeforeQuit(outbox, ask) {
  const count = outbox.waiting();
  if (!count) return null;
  outbox.pause();
  if (ask(count) === 1) return 'stay';
  outbox.resume(0);
  return 'send';
}
// Refused emails kept for the main window's page until it acks their editor; one nobody claims within ms goes elsewhere.
class Handoff {
  constructor({ elsewhere, ms, timers = { setTimeout, clearTimeout } }) { Object.assign(this, { elsewhere, ms, timers, held: new Map() }); }
  get size() { return this.held.size; }
  list() { return [...this.held.values()].map((h) => h.item); }
  waiting() { return [...this.held.values()].filter((h) => !h.claimed).map((h) => h.item); }
  hold(item) {
    this.drop(item.id);
    const held = { item, timer: null, claimed: false };
    this.held.set(item.id, held);
    this.arm(held);
  }
  claim(id) {
    const held = this.held.get(id);
    if (!held || held.claimed) return false;
    held.claimed = true;
    this.timers.clearTimeout(held.timer);
    return true;
  }
  unclaim() { for (const held of this.held.values()) { if (held.claimed) { held.claimed = false; this.arm(held); } } }
  ack(id) { return Boolean(this.drop(id)); }
  release(id) { const held = this.drop(id); if (held) this.elsewhere([held.item]); return Boolean(held); }
  letGo() { const items = [...this.held.keys()].map((id) => this.drop(id).item); if (items.length) this.elsewhere(items); }
  arm(held) { held.timer = this.timers.setTimeout(() => { if (this.held.get(held.item.id) === held && !held.claimed) this.release(held.item.id); }, this.ms); }
  drop(id) {
    const held = this.held.get(id);
    if (!held) return null;
    this.timers.clearTimeout(held.timer);
    this.held.delete(id);
    return held;
  }
}
function savedToDrafts(restore, id) {
  const r = restore && typeof restore === 'object' ? restore : {};
  return { ...r, state: { ...(r.state && typeof r.state === 'object' ? r.state : {}), draftId: id || null, pendingRemap: true } };
}
module.exports = { Outbox, Handoff, savedToDrafts, askBeforeQuit };
