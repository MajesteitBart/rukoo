'use strict';
const { writeJson } = require('../json-file');
// Voice's bucket settings as one sealed record of the Rukoo account (voicesync, docs/meetings.md). share: this computer writes its bucket there;
// follow: a newer one is used here unasked. voice-share.json keeps both per account; Voice's settings stay in memory. A wait's work belongs to its session.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { syncSettingsResult, SYNC_FIELDS } = require('./protocol');
const COLLECTION = 'voicesync';
const KEY = 'bucket';
const FILE = 'voice-share.json';
const EVERY_MS = 5 * 60 * 1000;
const SET_TIMEOUT_MS = 5 * 60 * 1000; // sync.settings.set tests the bucket before it answers, which can take minutes; the next look tells whether it worked.
const UNSURE_MS = 5 * 60 * 1000; // How long a use whose answer was lost may still show up in Voice's settings (a bucket request can take 120 s).
const RETRY_MS = [60 * 1000, 60 * 60 * 1000]; // Waits before a use that may pass is tried again; one refused for good waits for a new record.
const FOR_GOOD_REASONS = new Set(['key_in_use', 'settings']);
const FOR_GOOD_CODES = new Set(['bad_request', 'not_available', 'unknown_command']);
const AGAIN_MS = 15 * 1000; // While Voice applies another computer's settings (reason applying) they are half old, half new: look again later.
const DEVICE_MAX = 100;
const digest = (settings) => (settings ? crypto.createHash('sha256').update(JSON.stringify(SYNC_FIELDS.map((k) => settings[k]))).digest('base64url') : null);
const errorOf = (action, err) => ({ action, code: String((err && err.code) || 'failed').slice(0, 40), reason: err && typeof err.reason === 'string' ? err.reason.slice(0, 40) : null });
const unref = (t) => { if (t.unref) t.unref(); return t; };
class VoiceShare extends EventEmitter {
  constructor({ account, voice, dataDir, everyMs = EVERY_MS, setTimeoutMs = SET_TIMEOUT_MS, unsureMs = UNSURE_MS, retryMs = RETRY_MS, againMs = AGAIN_MS, now = Date.now, log = () => {} }) {
    super();
    Object.assign(this, { account, voice, file: path.join(dataDir, FILE), everyMs, setTimeoutMs, unsureMs, retryMs, againMs, now, log, prefs: {} });
    // here: Voice's settings as it last said them, undefined until asked, null while sync is off there.
    Object.assign(this, { here: undefined, supported: null, busy: null, error: null, appliedAt: null });
    Object.assign(this, { failedFor: null, retry: null, retryTimer: null, againTimer: null });
    this.unsure = null; // A use whose answer never came: Voice may still be at it, so Rukoo neither resends it nor takes it for the user's.
    // Looks, shares and uses run one at a time; pending: a look waiting in the queue, which a later request joins.
    Object.assign(this, { queue: Promise.resolve(), pending: null, timer: null });
  }
  init() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (saved && typeof saved === 'object') this.prefs = saved;
    } catch (_) { this.prefs = {}; }
    this.account.on('records', ({ collections } = {}) => { if (Array.isArray(collections) && collections.includes(COLLECTION)) this.check(); });
    this.account.on('status', () => this.onAccount()); this.voice.bridge.on('welcome', () => { this.supported = null; this.check(); });
    this.voice.bridge.on('closed', () => { this.here = undefined; this.changed(); });
    this.timer = unref(setInterval(() => this.check(), this.everyMs)); this.onAccount(); return this;
  }
  close() { clearInterval(this.timer); clearTimeout(this.retryTimer); clearTimeout(this.againTimer); }
  state() {
    const record = this.record(); const signedIn = this.account.signedIn; const connected = this.voice.connected;
    // Never this computer's own bucket, also after Voice here stopped syncing to it.
    const differs = Boolean(record) && this.here !== undefined && digest(record.settings) !== digest(this.here) && digest(record.settings) !== this.prefs.wrote;
    const follow = Boolean(this.prefs.follow);
    return {
      signedIn, connected, supported: this.supported, syncHere: this.here === undefined ? null : Boolean(this.here), share: Boolean(this.prefs.share), follow,
      // Hidden while Rukoo uses the other computer's bucket by itself, unless that failed.
      offer: signedIn && connected && differs && (!follow || Boolean(this.error)) ? { device: record.device, bucket: record.settings.bucket, at: record.at } : null,
      busy: this.busy, error: this.error, appliedAt: this.appliedAt
    };
  }
  changed() { this.emit('changed', this.state()); }
  record() {
    if (!this.account.signedIn) return null;
    const v = this.account.getSealed(COLLECTION, KEY); if (!v || typeof v !== 'object') return null;
    let settings; try { settings = syncSettingsResult({ settings: v.settings }); } catch (_) { return null; }
    if (!settings) return null;
    return { settings, at: Number.isFinite(v.at) ? v.at : 0, device: typeof v.device === 'string' ? v.device.slice(0, DEVICE_MAX) : '' };
  }
  // The choices belong to the account they were made in: signed out, or in another account, they start over.
  onAccount() {
    const acct = this.account.acct;
    if (this.prefs.acct !== acct) {
      this.prefs = acct ? { acct } : {}; Object.assign(this, { error: null, failedFor: null, retry: null, unsure: null });
      this.save();
    }
    if (acct) this.check(); else this.changed();
  }
  save() { try { writeJson(this.file, this.prefs); } catch (err) { this.log('share', `voice-share.json wasn't saved: ${err.message}`); } }
  setPrefs(patch) { this.prefs = { ...this.prefs, ...patch }; this.save(); }
  session() { return this.account.session; }
  live(session) { return Boolean(session) && this.account.session === session; }
  write(settings) {
    this.account.putSealed(COLLECTION, KEY, { settings, at: this.now(), device: this.account.deviceName }); this.setPrefs({ wrote: digest(settings) });
  }
  async read() {
    try {
      const here = syncSettingsResult(await this.voice.bridge.command('sync.settings.get', {}));
      this.supported = true; this.here = here; return here;
    } catch (err) { if (err && err.code === 'unknown_command') this.supported = false; throw err; }
  }
  serial(fn) { const run = this.queue.then(fn, fn); this.queue = run.catch(() => {}); return run; }
  check() {
    if (this.pending) return this.pending;
    this.pending = this.serial(() => { this.pending = null; return this.step(); }); return this.pending;
  }
  async step() {
    if (!this.account.signedIn || !this.voice.connected || this.supported === false) return this.changed();
    const session = this.session(); let here;
    try { here = await this.read(); } catch (err) {
      // A meeting records the screen (busy) or Voice went away: the next look tries again, soon while Voice is applying.
      if (err && err.code === 'busy' && err.reason === 'applying') this.lookAgain(); return this.changed();
    }
    if (!this.live(session)) return this.changed();
    const mine = digest(here); const unsure = this.unsure;
    if (unsure && (!this.live(unsure.session) || this.now() >= unsure.until)) this.unsure = null;
    else if (unsure && unsure.digest === mine) { this.unsure = null; this.used(here, 'its answer was lost on the way'); }
    // seen, the last bucket synced to here, stays while sync is off, so a bucket that changed meanwhile counts once it is back.
    const movedHere = Boolean(this.prefs.seen) && this.prefs.seen !== mine;
    if (mine && mine !== this.prefs.seen) this.setPrefs({ seen: mine });
    const record = this.record(); const theirs = record && digest(record.settings);
    // Voice here moved away from the account's bucket on purpose: Rukoo stops following it, and offers it again.
    if (movedHere && this.prefs.follow && !this.prefs.share) this.setPrefs({ follow: false });
    // Shared again only after the settings changed here: a record another computer removed stays removed until then.
    if (this.prefs.share && here && movedHere) this.write(here);
    else if (this.prefs.follow && record && theirs !== mine && !movedHere && this.failedFor !== theirs && !this.waiting(theirs) && !this.maybeUsing(theirs)) {
      await this.apply(record, { auto: true, session }); return;
    }
    this.changed();
  }
  waiting(theirs) { return Boolean(this.retry) && this.retry.digest === theirs && this.now() < this.retry.until; }
  maybeUsing(theirs) { return Boolean(this.unsure) && this.unsure.digest === theirs; }
  used(settings, how) {
    Object.assign(this, { here: settings, unsure: null, failedFor: null, retry: null, error: null, appliedAt: this.now() });
    this.setPrefs({ follow: true, seen: digest(settings) });
    this.log('share', `uses the bucket of another computer now${how ? ` (${how})` : ''}`);
  }
  async apply(record, { auto = false, session } = {}) {
    if (!this.live(session)) return false;
    const theirs = digest(record.settings); this.busy = 'applying'; this.error = null; this.changed();
    try {
      await this.voice.bridge.command('sync.settings.set', { settings: record.settings }, { timeoutMs: this.setTimeoutMs });
      if (!this.live(session)) { this.here = record.settings; return false; }
      this.used(record.settings, null); return true;
    } catch (err) {
      if (!this.live(session)) return false;
      this.error = errorOf('use', err); const { code, reason } = this.error;
      // Voice may still finish what Rukoo stopped waiting for.
      if (code === 'offline' || code === 'timeout') this.unsure = { digest: theirs, session, until: this.now() + this.unsureMs };
      if (auto && (FOR_GOOD_REASONS.has(reason) || FOR_GOOD_CODES.has(code))) this.failedFor = theirs;
      else if (auto) this.later(theirs);
      this.log('share', `the bucket of another computer wasn't used: ${code}${reason ? ` (${reason})` : ''}`); return false;
    } finally { this.busy = null; this.changed(); }
  }
  // The timer makes the try due when it fires: a timer can fire a little before this.now() reaches until.
  later(theirs) {
    const tries = this.retry && this.retry.digest === theirs ? this.retry.tries + 1 : 1;
    const [first, most] = this.retryMs; const wait = Math.min(first * 2 ** (tries - 1), most);
    const retry = { digest: theirs, tries, until: this.now() + wait }; this.retry = retry; clearTimeout(this.retryTimer);
    this.retryTimer = unref(setTimeout(() => { if (this.retry === retry) retry.until = Math.min(retry.until, this.now()); this.check(); }, wait));
  }
  lookAgain() {
    if (this.againTimer) return; this.againTimer = unref(setTimeout(() => { this.againTimer = null; this.check(); }, this.againMs));
  }
  setShare(on) {
    if (!this.account.signedIn) return Promise.reject(Object.assign(new Error('signed_out'), { code: 'signed_out' }));
    const session = this.session(); return this.serial(() => this.share(on, session));
  }
  async share(on, session) {
    if (!this.live(session)) return this.state();
    if (!on) { this.setPrefs({ share: false }); this.account.remove(COLLECTION, KEY); this.error = null; this.changed(); return this.state(); }
    this.busy = 'sharing'; this.error = null; this.changed();
    try {
      const here = await this.read(); if (!this.live(session)) return this.state();
      if (!here) throw Object.assign(new Error('sync is off'), { code: 'sync_off' });
      this.write(here); this.setPrefs({ share: true, seen: digest(here) });
    } catch (err) {
      if (!this.live(session)) return this.state(); this.error = errorOf('share', err);
    } finally { this.busy = null; this.changed(); }
    return this.state();
  }
  use() {
    const session = this.session(); return this.serial(async () => {
      const record = this.live(session) ? this.record() : null; if (record) await this.apply(record, { session });
      return this.state();
    });
  }
}
module.exports = { VoiceShare, COLLECTION, KEY };
