'use strict';
// New-mail notifications by category: a muted category sends none, an email Jev is about to sort waits for it, at most
// HOLD. A batch notifies as one (AT_ONCE one by one, then a count), so answered emails wait for slower ones in their batch.
const { t } = require('../../i18n');
const HOLD = 20000;
const AT_ONCE = 3;
const single = (m) => ({ id: m.id, title: m.from.name || m.from.address, body: [m.subject, m.preview].filter(Boolean).join('\n').slice(0, 180) });
const counted = (count) => ({ id: null, title: 'Rukoo Mail', body: t('native.notifications.newCount', { count }) });
function mailNotices(messages) {
  const list = messages.slice(0, AT_ONCE).map(single);
  if (messages.length > list.length) list.push(counted(messages.length));
  return list;
}

class MailNotices {
  // batches: those with emails waiting for Jev, { held, waiting, shown, count, timer }; byKey: waiting { batch, m, key }.
  constructor({ categories, show, hold = HOLD }) {
    Object.assign(this, { categories, show, hold, batches: new Set(), byKey: new Map() });
    this.answered = (key) => this.recheck([...(this.byKey.get(key) || [])]);
    this.reconsider = () => this.recheck([...this.byKey.values()].flatMap((set) => [...set]));
    categories.on('sorted', this.answered);
    categories.on('reconsider', this.reconsider);
  }
  add(messages) {
    const ctx = this.categories.noticeContext();
    if (!ctx.muted.size) return this.notify(messages);
    const now = [];
    const batch = { held: [], waiting: new Set(), shown: 0, count: 0, timer: null };
    for (const m of messages) {
      const { what, key } = this.categories.notice(m, { ctx });
      if (what === 'show') now.push(m);
      if (what !== 'wait') continue;
      batch.held.push(m);
      const entry = { batch, m, key };
      batch.waiting.add(entry);
      this.byKey.set(key, (this.byKey.get(key) || new Set()).add(entry));
    }
    if (!batch.held.length) return this.notify(now);
    const list = now.slice(0, AT_ONCE).map(single);
    if (list.length) this.show(list, now);
    Object.assign(batch, { shown: list.length, count: now.length });
    batch.timer = setTimeout(() => this.release(batch), this.hold);
    if (batch.timer.unref) batch.timer.unref();
    this.batches.add(batch);
  }
  // Waiting emails Jev may no longer have to answer for; a batch goes once none of it waits.
  recheck(entries) {
    if (!entries.length) return;
    const ctx = this.categories.noticeContext();
    const done = new Set();
    for (const entry of entries) {
      if (this.categories.notice(entry.m, { ctx }).what === 'wait') continue;
      this.drop(entry);
      if (!entry.batch.waiting.size) done.add(entry.batch);
    }
    for (const batch of done) this.release(batch, ctx);
  }
  drop(entry) {
    entry.batch.waiting.delete(entry);
    const same = this.byKey.get(entry.key);
    if (same && same.delete(entry) && !same.size) this.byKey.delete(entry.key);
  }
  // The rest of a batch by the category each email has now: what is left of AT_ONCE, and the count for the batch.
  release(batch, ctx = this.categories.noticeContext()) {
    if (!this.batches.delete(batch)) return;
    clearTimeout(batch.timer);
    for (const entry of [...batch.waiting]) this.drop(entry);
    const shows = batch.held.filter((m) => this.categories.notice(m, { jev: false, ctx }).what === 'show');
    const list = shows.slice(0, AT_ONCE - batch.shown).map(single);
    const count = batch.count + shows.length;
    if (count > batch.shown + list.length) list.push(counted(count));
    if (list.length) this.show(list, shows);
  }
  notify(messages) { if (messages.length) this.show(mailNotices(messages), messages); }
  close() {
    for (const batch of this.batches) clearTimeout(batch.timer);
    this.batches.clear();
    this.byKey.clear();
    this.categories.off('sorted', this.answered);
    this.categories.off('reconsider', this.reconsider);
  }
}

module.exports = { MailNotices, mailNotices, HOLD };
