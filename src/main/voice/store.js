'use strict';
const { writeJson: writeAtomic } = require('../json-file');
// voice.json (cursor, status, index) and meetings/<id>.json (Voice's cache plus Rukoo's own). An event applies idempotently; tick never restarts.
// Rukoo's own syncs as meeting.data (voice/PROTOCOL.md) with per-field stamps {at, by}: later wins; notes changed on two computers keep both (notesOther).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { validate, isMeetingId, diarizationOf, STATES, SCREENS } = require('./protocol');
const writer = require('./store-writer');
const { screenAt } = require('./screen');
const VERSION = 1, SAVE_MS = 400, RETRY_MS = 2000, DATA_VERSION = 1;
const NAME_MAX = 200, ADDRESS_MAX = 320, NOTES_MAX = 100000, CORRECTION_MAX = 20000, EVENT_ID_MAX = 4000, DEVICE_NAME_MAX = 100, LABEL_MAX = 128;
const ENDED = new Set(['processing', 'done', 'failed']);
const NAME_SOURCES = new Set(['calendar', 'user', 'auto', 'agent']);
const DATA_KEY = /^(?:title|event|notes|you|joined|name:[A-Za-z0-9_-]{1,64}|correction:[A-Za-z0-9_-]{1,64})$/;
const PART_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DEVICE = /^[0-9a-f]{32}$/;
const MIC_VOICE = /^mic(?:-[1-9]\d{0,2})?$/;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const int = (v, fallback = 0) => (Number.isInteger(v) && v >= 0 ? v : fallback);
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const screenDefault = (v) => (SCREENS.includes(v) ? v : null);
const emptyIndex = () => ({ version: VERSION, instance: null, lastSeq: 0, tick: 0, device: null, status: { recording: null, dictating: false, screenDefault: null, diarization: null }, meetings: {}, deleted: {}, unsent: {}, data: 1, catchUp: 0 });
const frameEntry = (d, changed, textOmitted = false) => ({ id: d.id, at: d.at, width: d.width, height: d.height, text: textOmitted ? '' : d.text, changed, ...(textOmitted ? { textOmitted: true } : {}) });
const emptyMic = () => ({ you: 'mic', joined: false, voices: null, engine: null, model: null, generation: null });
const emptyCall = () => ({ voices: null, engine: null, model: null, generation: null });
const labelText = (v) => (typeof v === 'string' && v ? Array.from(v).slice(0, LABEL_MAX).join('') : null);
const generationOf = (v) => (Number.isSafeInteger(v) && v >= 1 ? v : null);
const labelOf = (raw) => ({ voices: raw.voices, engine: labelText(raw.engine), model: labelText(raw.model), generation: generationOf(raw.generation) });
const normalizeCall = (raw) => (!isObj(raw) || !Number.isInteger(raw.voices) || raw.voices < 1 ? emptyCall() : labelOf(raw));
const emptyMeeting = (id) => ({ version: VERSION, id, speakers: {}, passages: {}, marks: {}, frames: {}, names: {}, notes: null, corrections: {}, correctedEnds: {}, mic: emptyMic(), call: emptyCall(), stamps: {}, notesOther: null, notesFrom: null, dataRev: 0, dataSent: 0 });
const notesRev = (m) => (m.notes ? m.notes.rev : 0);
const notesText = (m) => (m.notes ? m.notes.text : '');
const nameEntry = (v, name) => ({ name, address: text(v.address, ADDRESS_MAX).trim(), from: NAME_SOURCES.has(v.from) ? v.from : 'user' });
const changeOf = (id, kind, x) => ({ meeting: id, kind, id: x });
function stampOf(v) {
  if (!isObj(v) || !Number.isInteger(v.at) || v.at < 0 || typeof v.by !== 'string' || !v.by || v.by.length > 64) return null;
  return Number.isInteger(v.base) && v.base >= 0 ? { at: v.at, by: v.by, base: v.base } : { at: v.at, by: v.by };
}
const later = (a, b) => !b || a.at > b.at || (a.at === b.at && a.by > b.by); // On a tie the larger device id, so every computer picks the same one.
function notesOtherView(o, deviceName) { const { stamp, draftOf, ...view } = o; return { ...view, mine: o.device === deviceName }; }
function normalizeMic(raw) {
  const m = emptyMic(); if (!isObj(raw)) return m; if (typeof raw.you === 'string' && MIC_VOICE.test(raw.you)) m.you = raw.you;
  m.joined = raw.joined === true;
  if (Number.isInteger(raw.voices) && raw.voices >= 1) Object.assign(m, labelOf(raw));
  return m;
}
function micOrder(id) { const n = /^mic-([1-9]\d*)$/.exec(id); return id === 'mic' ? 1 : n ? Number(n[1]) : Infinity; }
function micView(m) {
  const ids = Object.values(m.speakers).filter((s) => s.track === 'mic').map((s) => s.id).sort((a, b) => micOrder(a) - micOrder(b));
  const split = ids.some((id) => id !== 'mic'); const you = split && ids.includes(m.mic.you) ? m.mic.you : 'mic';
  const joined = split && m.mic.joined; const letters = {};
  if (split && !joined) ids.filter((id) => id !== you).forEach((id, i) => (letters[id] = String.fromCharCode(65 + Math.min(i, 25))));
  return { you, joined, split, voices: m.mic.voices, letters };
}
function indexEntry(id, v = {}) {
  return {
    id, title: typeof v.title === 'string' ? v.title : '', ownTitle: typeof v.ownTitle === 'string' ? Array.from(v.ownTitle).slice(0, 200).join('') : null,
    startedAt: Number.isInteger(v.startedAt) ? v.startedAt : null, endedAt: Number.isInteger(v.endedAt) ? v.endedAt : null,
    state: STATES.includes(v.state) ? v.state : null, reason: typeof v.reason === 'string' ? v.reason : null, at: int(v.at, 0),
    tracks: Array.isArray(v.tracks) ? v.tracks.filter((t) => t === 'mic' || t === 'call') : [], screen: typeof v.screen === 'string' ? v.screen : 'off',
    currentScreen: SCREENS.includes(v.currentScreen) ? v.currentScreen : SCREENS.includes(v.screen) ? v.screen : 'off',
    startedBy: v.startedBy === 'rukoo' ? 'rukoo' : 'voice', context: isObj(v.context) ? v.context : null,
    eventId: typeof v.eventId === 'string' && v.eventId ? v.eventId.slice(0, EVENT_ID_MAX) : null, rev: int(v.rev, 0), removed: v.removed === true, media: mediaState(v.media)
  };
}
function mediaState(v) {
  if (!isObj(v) || typeof v.keep !== 'boolean' || !Number.isSafeInteger(v.have) || !Number.isSafeInteger(v.total) || v.have < 0 || v.total < v.have) return null;
  return { keep: v.keep, have: v.have, total: v.total, stalled: v.stalled === true };
}
function dropCorrection(m, pid) { delete m.corrections[pid]; delete m.correctedEnds[pid]; }
function normalizeMeeting(id, raw) {
  const m = emptyMeeting(id);
  const map = (o, keep) => { const out = {}; if (isObj(o)) for (const [k, v] of Object.entries(o)) if (isObj(v) && keep(v)) out[k] = v; return out; };
  m.speakers = map(raw.speakers, (v) => typeof v.id === 'string');
  m.passages = map(raw.passages, (v) => typeof v.id === 'string' && typeof v.text === 'string' && Number.isInteger(v.start));
  m.marks = map(raw.marks, (v) => typeof v.id === 'string' && Number.isInteger(v.at));
  m.frames = map(raw.frames, (v) => typeof v.id === 'string' && Number.isInteger(v.at));
  m.names = map(raw.names, (v) => typeof v.name === 'string');
  m.notes = isObj(raw.notes) && typeof raw.notes.text === 'string' ? { text: raw.notes.text, rev: int(raw.notes.rev, 0), updatedAt: int(raw.notes.updatedAt, 0) } : null;
  if (isObj(raw.corrections)) for (const [k, v] of Object.entries(raw.corrections)) if (typeof v === 'string') m.corrections[k] = v;
  if (isObj(raw.correctedEnds)) for (const [k, v] of Object.entries(raw.correctedEnds)) {
    if (!Object.hasOwn(m.corrections, k) || !isObj(v) || !Number.isInteger(v.end) || !Number.isInteger(v.at)) continue;
    m.correctedEnds[k] = { end: v.end, at: v.at };
    if (Array.isArray(v.keep)) m.correctedEnds[k].keep = v.keep.filter((x) => typeof x === 'string');
  }
  const newest = Object.values(m.passages).reduce((n, p) => Math.max(n, int(p.changed), int(p.added)), 0);
  for (const k of Object.keys(m.corrections)) if (!m.correctedEnds[k] && m.passages[k] && Number.isInteger(m.passages[k].end)) m.correctedEnds[k] = { end: m.passages[k].end, at: newest };
  m.mic = normalizeMic(raw.mic); m.call = normalizeCall(raw.call);
  if (isObj(raw.stamps)) for (const [k, v] of Object.entries(raw.stamps)) if (DATA_KEY.test(k) && stampOf(v)) m.stamps[k] = stampOf(v);
  const other = raw.notesOther;
  if (isObj(other) && typeof other.text === 'string') {
    m.notesOther = { text: text(other.text, NOTES_MAX), at: int(other.at, 0), device: text(other.device, DEVICE_NAME_MAX) };
    if (other.replaced === true) m.notesOther.replaced = true;
    if (stampOf(other.stamp)) m.notesOther.stamp = stampOf(other.stamp);
    if (typeof other.draftOf === 'string' && DEVICE.test(other.draftOf)) m.notesOther.draftOf = other.draftOf;
  }
  if (isObj(raw.notesDismissed) && Number.isInteger(raw.notesDismissed.at) && typeof raw.notesDismissed.text === 'string') m.notesDismissed = { at: raw.notesDismissed.at, text: text(raw.notesDismissed.text, NOTES_MAX) };
  if (isObj(raw.notesFrom) && Number.isInteger(raw.notesFrom.rev)) m.notesFrom = { rev: raw.notesFrom.rev, at: int(raw.notesFrom.at, 0), device: text(raw.notesFrom.device, DEVICE_NAME_MAX) };
  m.dataRev = int(raw.dataRev, 0); m.dataSent = Math.min(int(raw.dataSent, 0), m.dataRev); return m;
}
function owned(store, id) { const m = store.data(id); return m && store.index.meetings[id] ? m : null; }
const unref = (t) => { if (t.unref) t.unref(); return t; };
class VoiceStore {
  constructor({ dataDir, now = Date.now, saveMs = SAVE_MS, log = () => {}, deviceName = os.hostname() } = {}) {
    this.file = path.join(dataDir, 'voice.json'); this.dir = path.join(dataDir, 'meetings');
    Object.assign(this, { now, deviceName: text(deviceName, DEVICE_NAME_MAX), onOwnChange: null, saveMs, log, index: emptyIndex(), cache: new Map(), damaged: new Set() });
    Object.assign(this, { onDamaged: null, dirty: new Set(), indexDirty: false, timer: null, closed: false });
  }
  keepAside(file) { try { fs.renameSync(file, `${file}.bad-${this.now()}`); } catch (_) {} }
  readJson(file) {
    const aside = (what) => { this.log('store', `${path.basename(file)} ${what}; kept aside`); this.keepAside(file); return null; };
    let raw; try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return err.code === 'ENOENT' ? undefined : aside('is damaged'); }
    return isObj(raw) ? raw : aside('is not a store');
  }
  load() {
    const raw = this.readJson(this.file); const index = emptyIndex();
    if (raw && isObj(raw.meetings)) {
      Object.assign(index, { instance: typeof raw.instance === 'string' ? raw.instance : null, lastSeq: int(raw.lastSeq, 0), tick: int(raw.tick, 0) });
      index.device = typeof raw.device === 'string' && DEVICE.test(raw.device) ? raw.device : null;
      if (isObj(raw.deleted)) for (const [id, deleted] of Object.entries(raw.deleted)) if (isMeetingId(id) && deleted === true) index.deleted[id] = true;
      const st = isObj(raw.status) ? raw.status : {};
      index.status = { recording: isMeetingId(st.recording) ? st.recording : null, dictating: st.dictating === true, screenDefault: screenDefault(st.screenDefault), diarization: diarizationOf(st.diarization) };
      for (const [id, v] of Object.entries(raw.meetings)) if (isMeetingId(id) && isObj(v) && !index.deleted[id]) index.meetings[id] = indexEntry(id, v);
      if (isObj(raw.unsent)) for (const id of Object.keys(raw.unsent)) if (index.meetings[id]) index.unsent[id] = true;
      index.data = raw.data === 1 ? 1 : 0; index.catchUp = int(raw.catchUp, 0);
    } else if (raw) this.keepAside(this.file);
    if (!index.device) { index.device = crypto.randomBytes(16).toString('hex'); this.indexDirty = true; }
    this.index = index; if (!index.data) this.catchUpData();
    // The cursor on disk: Voice replays after it, so it only moves once every meeting file before it is written.
    this.savedCursor = { instance: index.instance, lastSeq: index.lastSeq }; if (this.indexDirty) this.scheduleSave();
    return this;
  }
  // Once, for a profile from before data sync: Voice replays everything and what the user changed gets an old stamp.
  catchUpData() {
    this.index.catchUp = Math.max(this.index.catchUp, this.index.lastSeq); this.index.lastSeq = 0;
    const seed = (m, key) => {
      if (m.stamps[key]) return false;
      m.stamps[key] = { at: key === 'notes' ? Math.max(1, m.notes.updatedAt) : 1, by: this.index.device }; return true;
    };
    const stamped = [];
    for (const [id, e] of Object.entries(this.index.meetings)) {
      const m = e.removed ? null : this.data(id); if (!m) continue;
      // A link from the meeting's start comes with Voice's meeting everywhere; one the user chose or removed is theirs.
      const fromStart = e.context && typeof e.context.calendarEvent === 'string' && e.context.calendarEvent ? e.context.calendarEvent.slice(0, EVENT_ID_MAX) : null;
      const keys = []; if (e.ownTitle) keys.push('title');
      if ((e.eventId || fromStart) && e.eventId !== fromStart) keys.push('event'); if (m.notes && m.notes.text.trim()) keys.push('notes');
      if (m.mic.you !== 'mic') keys.push('you'); if (m.mic.joined) keys.push('joined');
      for (const sid of Object.keys(m.names)) if (PART_ID.test(sid)) keys.push(`name:${sid}`);
      for (const pid of Object.keys(m.corrections)) if (PART_ID.test(pid)) keys.push(`correction:${pid}`);
      if (!keys.filter((key) => seed(m, key)).length) continue;
      m.dataRev += 1; this.index.unsent[id] = true; stamped.push([id, m]);
    }
    let failed = false;
    try { writeAtomic(this.file, this.index); } catch (err) { this.log('store', `saving voice.json failed: ${err.message}`); failed = true; }
    for (const [id, m] of stamped) {
      try {
        if (failed) throw new Error('voice.json is not saved'); writeAtomic(this.meetingFile(id), m);
      } catch (err) { this.log('store', `saving ${id} failed: ${err.message}`); this.dirty.add(id); failed = true; }
    }
    if (!failed) this.index.data = 1;
    this.indexDirty = true;
  }
  meetingFile(id) { return path.join(this.dir, `${id}.json`); }
  data(id, create = false) {
    if (!isMeetingId(id)) return null;
    let m = this.cache.get(id); if (m) return m;
    if (this.cache.has(id)) return create ? this.cache.set(id, emptyMeeting(id)).get(id) : null;
    const raw = this.readJson(this.meetingFile(id)); if (raw === null) { this.damaged.add(id); if (this.onDamaged) this.onDamaged(id); }
    if (!raw && !create && !this.index.meetings[id]) return null;
    m = raw ? normalizeMeeting(id, raw) : emptyMeeting(id); this.cache.set(id, m);
    let top = 0; // voice.json can be lost or older than this file while a chat's cursor holds its ticks: the next change must count as new.
    for (const v of [...Object.values(m.passages), ...Object.values(m.marks), ...Object.values(m.frames)]) top = Math.max(top, int(v.changed), int(v.added));
    if (top > this.index.tick) { this.index.tick = top; this.indexDirty = true; }
    return m;
  }
  scheduleSave() {
    if (this.timer || this.closed) return; this.timer = unref(setTimeout(() => { this.timer = null; this.save(); }, this.saveMs));
  }
  // Meetings first, then the index with the cursor; a meeting that fails to save holds the cursor back for the replay.
  save() {
    if (this.closed || this.pending || (!this.indexDirty && !this.dirty.size && !this.unsentDirty)) return;
    const ids = [...this.dirty]; const { unsentDirty: unsent, indexDirty } = this;
    const cursor = { instance: this.index.instance, lastSeq: this.index.lastSeq }; const cutoff = this.index.catchUp;
    const caughtUp = cutoff > 0 && cursor.lastSeq >= cutoff; const writes = [];
    if (unsent) writes.push({ file: this.file, required: true, data: { ...this.index, ...this.savedCursor } });
    for (const id of ids) writes.push({ file: this.meetingFile(id), data: this.cache.get(id) || null });
    if (indexDirty) writes.push({ file: this.file, data: { ...this.index, ...(caughtUp ? { catchUp: 0 } : {}) }, fallbackCursor: { ...this.savedCursor, catchUp: cutoff } });
    const restore = () => { for (const id of ids) this.dirty.add(id); this.indexDirty ||= indexDirty; this.unsentDirty ||= unsent; };
    this.dirty.clear(); this.unsentDirty = this.indexDirty = false;
    const finished = (error) => {
      this.pending = null;
      if (error) { this.log('store', 'saving meetings failed: ' + error); restore(); this.retrySave(); return; }
      if (indexDirty) {
        this.savedCursor = cursor; if (caughtUp && this.index.instance === cursor.instance && this.index.catchUp === cutoff) this.index.catchUp = 0;
      }
      if (this.dirty.size || this.indexDirty || this.unsentDirty) this.scheduleSave();
    };
    try {
      const settle = writer.submit(writes, finished); this.pending = () => { const settled = settle(); restore(); return settled; };
    } catch (err) { finished(err.message); }
  }
  saveSync({ holdCursor = false } = {}) {
    let failed = false;
    if (this.unsentDirty) {
      try {
        writeAtomic(this.file, { ...this.index, ...this.savedCursor }); this.unsentDirty = false;
      } catch (err) { this.log('store', `saving voice.json failed: ${err.message}`); this.retrySave(); return; }
    }
    for (const id of [...this.dirty]) {
      this.dirty.delete(id); const m = this.cache.get(id);
      try {
        if (m) writeAtomic(this.meetingFile(id), m);
        else fs.rmSync(this.meetingFile(id), { force: true });
      } catch (err) { this.log('store', `saving ${id} failed: ${err.message}`); this.dirty.add(id); failed = true; }
    }
    const keepCursor = failed || holdCursor;
    if (keepCursor || this.indexDirty) {
      const cursor = keepCursor ? this.savedCursor : { instance: this.index.instance, lastSeq: this.index.lastSeq };
      // The catch-up's cutoff goes once the cursor on disk is past it, never before: a restart replays from there.
      const caughtUp = this.index.catchUp && cursor.instance === this.index.instance && cursor.lastSeq >= this.index.catchUp;
      try {
        writeAtomic(this.file, { ...this.index, ...cursor, ...(caughtUp ? { catchUp: 0 } : {}) });
        this.savedCursor = cursor; if (caughtUp) this.index.catchUp = 0;
      } catch (err) { this.log('store', `saving voice.json failed: ${err.message}`); failed = true; }
      this.indexDirty = Boolean(keepCursor || failed);
    }
    if (keepCursor || failed) this.retrySave();
  }
  retrySave() {
    if (this.retryTimer || this.closed) return; this.retryTimer = unref(setTimeout(() => { this.retryTimer = null; this.save(); }, RETRY_MS));
  }
  flush() {
    clearTimeout(this.timer); this.timer = null; clearTimeout(this.retryTimer); this.retryTimer = null;
    const settled = this.pending ? this.pending() : true; this.pending = null; this.saveSync({ holdCursor: !settled });
  }
  close() { this.closed = true; this.flush(); }
  touchIndex() { this.indexDirty = true; this.scheduleSave(); }
  touchMeeting(id) { this.dirty.add(id); this.scheduleSave(); }
  nextTick() { this.index.tick += 1; this.indexDirty = true; return this.index.tick; }
  cursor() { return { instance: this.index.instance, after: this.index.lastSeq }; }
  // Another instance is another data folder whose numbers start again; a full or gap replay starts at oldest.
  welcome(msg) {
    const reset = this.index.instance !== null && this.index.instance !== msg.instance; if (reset) this.index.catchUp = 0;
    this.index.instance = msg.instance; if (msg.replay !== 'partial') this.index.lastSeq = Math.max(0, msg.oldest - 1);
    // The replay up to head is history: an older meeting's states in it must not move the status.
    this.replayHead = Number.isInteger(msg.head) ? msg.head : 0; this.setStatus(msg.status); this.touchIndex();
    return { reset, gap: msg.replay === 'gap' };
  }
  setStatus(status) {
    const recording = status && isMeetingId(status.recording) ? status.recording : null;
    const dictating = Boolean(status && status.dictating === true); const screen = screenDefault(status && status.screenDefault);
    const diarization = diarizationOf(status && status.diarization); const now = this.index.status;
    if (now.recording === recording && now.dictating === dictating && now.screenDefault === screen && JSON.stringify(now.diarization ?? null) === JSON.stringify(diarization)) return false;
    this.index.status = { recording, dictating, screenDefault: screen, diarization };
    this.touchIndex(); return true;
  }
  status() { const s = this.index.status; return { ...s, diarization: s.diarization ? { ...s.diarization } : null }; }
  isReplay(seq) { return Number.isInteger(seq) && seq <= (this.replayHead || 0); }
  ensureEntry(id) {
    let e = this.index.meetings[id]; if (!e) e = this.index.meetings[id] = indexEntry(id);
    if (e.removed) e.removed = false; return e;
  }
  apply(ev) {
    // Applied before this profile's first start with data sync: only meeting.data among them is new.
    const applied = this.index.catchUp > 0 && Number.isInteger(ev.seq) && ev.seq <= this.index.catchUp;
    if (Number.isInteger(ev.seq) && ev.seq > this.index.lastSeq) { this.index.lastSeq = ev.seq; this.touchIndex(); }
    if (applied && ev.event !== 'meeting.data') return null; const id = ev.meeting;
    if (id && this.index.deleted[id]) return null; // A user deletion is permanent: replays and snapshots in flight cannot put its data back.
    const d = ev.data;
    switch (ev.event) {
      case 'status': return !this.isReplay(ev.seq) && this.setStatus(d) ? { meeting: null, kind: 'status' } : null;
      case 'meeting.started': return this.started(id, d);
      case 'meeting.state': return this.stateChanged(id, d, !this.isReplay(ev.seq));
      case 'speaker': return this.speaker(id, d);
      case 'speaker.removed': return this.speakerRemoved(id, d.id);
      case 'passage': return this.passage(id, d);
      case 'passage.removed': return this.passageRemoved(id, d.id);
      case 'mark': return this.mark(id, d);
      case 'frame': return this.frame(id, d);
      case 'meeting.removed': return this.remove(id, { purge: d.reason === 'user' }) ? { meeting: id, kind: 'removed' } : null;
      case 'meeting.data': return this.applyData(id, d.data);
      default: return null;
    }
  }
  started(id, d) {
    const e = this.ensureEntry(id); const before = JSON.stringify(e);
    Object.assign(e, { title: d.title, startedAt: d.startedAt, tracks: d.tracks.slice(), screen: d.screen, startedBy: d.startedBy, context: d.context });
    e.currentScreen = screenAt(e, Object.values(this.data(id)?.marks || {})).screen;
    const linked = this.data(id)?.stamps.event; // A link the user changed or removed, anywhere, stays as they left it when Voice resends the start.
    if (!e.eventId && !linked && d.context && typeof d.context.calendarEvent === 'string' && d.context.calendarEvent) e.eventId = d.context.calendarEvent.slice(0, EVENT_ID_MAX);
    if (!e.state) e.state = 'recording'; return this.entryChanged(e, before);
  }
  stateChanged(id, d, live = true) {
    const e = this.ensureEntry(id); const before = JSON.stringify(e);
    Object.assign(e, { state: d.state, at: d.at, endedAt: ENDED.has(d.state) ? d.endedAt : null, reason: d.reason == null ? null : d.reason });
    // Fail closed: a meeting records the moment Voice says so, and one that ended no longer does, before any status event.
    if (live && (d.state === 'recording' || d.state === 'paused')) this.setStatus({ ...this.index.status, recording: id });
    else if (live && this.index.status.recording === id) this.setStatus({ ...this.index.status, recording: null });
    return this.entryChanged(e, before);
  }
  entryChanged(e, before) {
    if (JSON.stringify(e) === before) return null;
    e.rev = this.nextTick(); this.touchIndex(); return { meeting: e.id, kind: 'meeting' };
  }
  meetingChanged(id, tick = this.nextTick()) { this.ensureEntry(id).rev = tick; this.touchIndex(); this.touchMeeting(id); return tick; }
  speaker(id, d) {
    const m = this.data(id, true); const next = { id: d.id, track: d.track, label: d.label };
    if (JSON.stringify(m.speakers[d.id]) === JSON.stringify(next)) return null;
    m.speakers[d.id] = next; this.meetingChanged(id); return changeOf(id, 'speaker', d.id);
  }
  speakerRemoved(id, speakerId) {
    const m = this.data(id); if (!m || typeof speakerId !== 'string' || !Object.hasOwn(m.speakers, speakerId)) return null;
    delete m.speakers[speakerId]; delete m.names[speakerId]; if (m.mic.you === speakerId) m.mic.you = 'mic';
    this.meetingChanged(id); return changeOf(id, 'speaker', speakerId);
  }
  passage(id, d) {
    const m = this.data(id, true); const old = m.passages[d.id]; if (old && old.revision > d.revision) return null;
    const next = { id: d.id, track: d.track, speaker: d.speaker, start: d.start, end: d.end, text: d.text, revision: d.revision, dictation: d.dictation, language: d.language };
    if (old && JSON.stringify({ ...old, changed: undefined, added: undefined }) === JSON.stringify({ ...next, changed: undefined, added: undefined })) return null;
    const tick = this.nextTick(); m.passages[d.id] = { ...next, changed: tick, added: old ? old.added : tick };
    this.meetingChanged(id, tick); return changeOf(id, 'passage', d.id);
  }
  passageRemoved(id, passageId) {
    const m = this.data(id); if (!m || !m.passages[passageId]) return null;
    delete m.passages[passageId]; dropCorrection(m, passageId); this.meetingChanged(id); return changeOf(id, 'passage.removed', passageId);
  }
  mark(id, d) {
    const m = this.data(id, true); const old = m.marks[d.id];
    const next = { id: d.id, kind: d.kind, at: d.at, until: d.until, track: d.track, detail: d.detail, label: d.label };
    if (old && JSON.stringify({ ...old, changed: undefined }) === JSON.stringify({ ...next, changed: undefined })) return null;
    const tick = this.nextTick(); m.marks[d.id] = { ...next, changed: tick };
    if (d.kind === 'screen_mode' || (d.track === 'screen' && ['dropped', 'video_dropped'].includes(d.kind))) {
      const entry = this.ensureEntry(id); entry.currentScreen = screenAt(entry, Object.values(m.marks)).screen;
    }
    this.meetingChanged(id, tick); return changeOf(id, 'mark', d.id);
  }
  frame(id, d, textOmitted = false) {
    const m = this.data(id, true); const old = m.frames[d.id]; const next = frameEntry(d, 0, textOmitted);
    if (old && JSON.stringify({ ...old, changed: 0 }) === JSON.stringify(next)) return null;
    const tick = this.nextTick(); m.frames[d.id] = { ...next, changed: tick }; this.meetingChanged(id, tick);
    return changeOf(id, 'frame', d.id);
  }
  // The transcript never holds screen text, so the frame keeps its tick and only the meeting's rev moves.
  frameText(id, f) {
    const m = isObj(f) && typeof f.id === 'string' && typeof f.text === 'string' ? this.data(id) : null;
    const old = m && m.frames[f.id]; if (!old || !old.textOmitted) return null;
    m.frames[f.id] = { id: old.id, at: old.at, width: old.width, height: old.height, text: f.text, changed: old.changed };
    this.meetingChanged(id); return changeOf(id, 'frame', f.id);
  }
  // later: events applied while meeting.get's answer was on its way; those past head are newer and apply again on top.
  applySnapshot(id, snap, later = []) {
    if (this.index.deleted[id]) return null; if (!isMeetingId(id) || !isObj(snap)) return null;
    const head = Number.isInteger(snap.head) ? snap.head : Infinity; const newer = later.filter((ev) => ev.meeting === id && ev.seq > head);
    if (newer.some((ev) => ev.event === 'meeting.removed')) return null;
    const fresh = new Set(newer.filter((ev) => ev.event === 'passage' || ev.event === 'mark' || ev.event === 'frame').map((ev) => `${ev.event}:${ev.data.id}`));
    const ok = (event, data) => validate('voice', { type: 'event', seq: 1, event, meeting: id, createdAt: 0, data }).ok;
    const meeting = isObj(snap.meeting) ? snap.meeting : {}; const e = this.ensureEntry(id); const before = JSON.stringify(e);
    if (ok('meeting.started', meeting)) Object.assign(e, { title: meeting.title, startedAt: meeting.startedAt, tracks: meeting.tracks.slice(), screen: SCREENS.includes(meeting.initialScreen) ? meeting.initialScreen : meeting.screen, startedBy: meeting.startedBy, context: meeting.context });
    if (STATES.includes(meeting.state) && (!ENDED.has(meeting.state) || Number.isInteger(meeting.endedAt))) {
      const ended = ENDED.has(meeting.state);
      Object.assign(e, { state: meeting.state, at: Number.isInteger(meeting.at) ? meeting.at : e.at, endedAt: ended ? meeting.endedAt : null, reason: typeof meeting.reason === 'string' ? meeting.reason : ended ? e.reason : null });
      if (ended && this.index.status.recording === id) this.setStatus({ ...this.index.status, recording: null });
    }
    const changed = JSON.stringify(e) !== before; const m = this.data(id, true); const list = (v) => (Array.isArray(v) ? v : []);
    let touched = false; const speakers = {};
    for (const s of list(snap.speakers)) if (ok('speaker', s)) speakers[s.id] = { id: s.id, track: s.track, label: s.label };
    if (JSON.stringify(speakers) !== JSON.stringify(m.speakers)) { m.speakers = speakers; touched = true; }
    const sync = (kind, items, apply, drop) => {
      const keep = new Set();
      for (const x of items) { if (!ok(kind, x)) continue; keep.add(x.id); if (apply(x)) touched = true; }
      for (const xid of Object.keys(m[`${kind}s`])) if (!keep.has(xid) && !fresh.has(`${kind}:${xid}`)) { drop(xid); touched = true; }
    };
    sync('passage', list(snap.passages), (p) => this.passage(id, { ...p, revision: Math.max(p.revision, 1) }), (pid) => { delete m.passages[pid]; dropCorrection(m, pid); });
    sync('mark', list(snap.marks), (k) => this.mark(id, k), (kid) => delete m.marks[kid]);
    // An older Voice sends no frames: then the frames Rukoo has stay. A frame whose text was left out keeps the text Rukoo had.
    if (Array.isArray(snap.frames)) {
      sync('frame', snap.frames, (f) => {
        const old = m.frames[f.id]; const omitted = f.textOmitted === true;
        return !(omitted && old && !old.textOmitted) && this.frame(id, f, omitted);
      }, (fid) => delete m.frames[fid]);
    }
    e.currentScreen = SCREENS.includes(meeting.initialScreen) ? meeting.screen : screenAt(e, Object.values(m.marks)).screen;
    for (const ev of newer) if (this.apply(ev)) touched = true;
    this.damaged.delete(id); if (!changed && !touched) return null; this.meetingChanged(id); return { meeting: id, kind: 'snapshot' };
  }
  remove(id, { purge = false } = {}) {
    if (!isMeetingId(id)) return false;
    const e = this.index.meetings[id]; const m = this.data(id); if (purge) this.index.deleted[id] = true;
    delete this.index.unsent[id];
    if (!e && !m) { if (purge) this.touchIndex(); return purge; }
    if (this.index.status.recording === id) this.setStatus({ ...this.index.status, recording: null });
    if (!purge && m && m.notes && m.notes.text.trim()) {
      const kept = emptyMeeting(id); kept.notes = m.notes; this.cache.set(id, kept);
      const left = this.ensureEntry(id); left.removed = true; left.rev = this.nextTick();
    } else { this.cache.set(id, null); delete this.index.meetings[id]; } // save() deletes the file of a null cache entry.
    this.touchMeeting(id); this.touchIndex(); return true;
  }
  // Later than the field's last change, also within one millisecond or after the clock went back.
  stamp(id, key, extra = {}) {
    const m = this.data(id, true); if (!m) return; const prev = m.stamps[key];
    m.stamps[key] = { at: Math.max(this.now(), prev ? prev.at + 1 : 0), by: this.index.device, ...extra }; this.dataChanged(id, m);
  }
  dataChanged(id, m) {
    m.dataRev += 1; if (!this.index.unsent[id]) this.unsentDirty = true;
    this.index.unsent[id] = true; this.touchIndex(); this.touchMeeting(id); if (this.onOwnChange) this.onOwnChange(id);
  }
  setTitle(id, value) {
    const e = this.index.meetings[id]; if (!e || e.removed || typeof value !== 'string') return false;
    const title = value.trim(); if (!title || Array.from(title).length > 200) return false;
    const before = JSON.stringify(e); e.ownTitle = title; if (this.entryChanged(e, before)) this.stamp(id, 'title');
    return true;
  }
  setName(id, speakerId, value) {
    const m = owned(this, id); if (!m || typeof speakerId !== 'string' || !m.speakers[speakerId]) return false;
    const before = JSON.stringify(m.names[speakerId] || null); const name = value === null ? '' : text(value && value.name, NAME_MAX).trim();
    if (!name) delete m.names[speakerId]; else m.names[speakerId] = nameEntry(value, name);
    this.meetingChanged(id); if (JSON.stringify(m.names[speakerId] || null) !== before) this.stamp(id, `name:${speakerId}`);
    return true;
  }
  setYou(id, speakerId) {
    const m = owned(this, id); const s = m && typeof speakerId === 'string' ? m.speakers[speakerId] : null;
    if (!s || s.track !== 'mic') return false;
    const named = Boolean(m.names[speakerId]); m.mic.you = speakerId;
    delete m.names[speakerId]; this.meetingChanged(id); this.stamp(id, 'you'); if (named) this.stamp(id, `name:${speakerId}`);
    return true;
  }
  setJoined(id, joined) {
    const m = owned(this, id); if (!m) return false;
    m.mic.joined = joined === true; this.meetingChanged(id); this.stamp(id, 'joined'); return true;
  }
  setSplit(id, voices, { keepJoined = false, engine = null, model = null, generation = null } = {}) {
    const m = owned(this, id); if (!m || !Number.isInteger(voices) || voices < 1) return false;
    const joined = keepJoined && m.mic.joined; const next = labelOf({ voices, engine, model, generation });
    if (m.mic.joined === joined && Object.entries(next).every(([k, v]) => m.mic[k] === v)) return false;
    Object.assign(m.mic, next, { joined }); this.meetingChanged(id); return true;
  }
  setCallDiarized(id, { voices, engine = null, model = null, generation = null } = {}) {
    const m = owned(this, id); if (!m || !Number.isInteger(voices) || voices < 1) return false;
    const next = normalizeCall({ voices, engine, model, generation }); if (JSON.stringify(m.call) === JSON.stringify(next)) return false;
    m.call = next; this.meetingChanged(id); return true;
  }
  labelling(id, track) {
    const m = owned(this, id); if (!m) return null; const l = track === 'mic' ? m.mic : m.call;
    return { voices: l.voices, engine: l.engine, model: l.model, generation: l.generation };
  }
  eventTrack(ev) {
    const d = ev && ev.data; if (!isObj(d)) return null; if (ev.event === 'speaker' || ev.event === 'passage') return d.track;
    if ((ev.event !== 'speaker.removed' && ev.event !== 'passage.removed') || !isMeetingId(ev.meeting) || this.index.deleted[ev.meeting]) return null;
    const m = this.data(ev.meeting); const list = m && (ev.event === 'speaker.removed' ? m.speakers : m.passages);
    return list && typeof d.id === 'string' && Object.hasOwn(list, d.id) ? list[d.id].track : null;
  }
  saveNotes(id, value, rev) {
    const m = owned(this, id); if (!m) return null; const current = notesRev(m);
    const crossed = rev !== current && m.notesFrom && m.notesFrom.rev === current; // Notes from elsewhere crossed an older edit: both stay.
    if (rev !== current && !crossed) return { conflict: true, rev: current, text: notesText(m) };
    if (typeof value === 'string' && value.length > NOTES_MAX) return { tooLong: true, maxLength: NOTES_MAX, rev: current };
    const was = notesText(m); const next = text(value, NOTES_MAX);
    if (crossed && next !== was && was.trim()) m.notesOther = { text: was, at: m.notesFrom.at, device: m.notesFrom.device };
    m.notes = { text: next, rev: current + 1, updatedAt: this.now() }; m.notesFrom = null; this.meetingChanged(id);
    const s = m.stamps.notes; // base: the newest version from elsewhere these notes were written from, so another computer can tell a conflict.
    const base = crossed || !s ? 0 : s.by === this.index.device ? s.base || 0 : s.at;
    if (m.notes.text !== was) this.stamp(id, 'notes', { base }); return { rev: m.notes.rev };
  }
  resolveNotes(id, action) {
    const m = owned(this, id); if (!m || !m.notesOther) return null; const other = m.notesOther; m.notesOther = null;
    if (action === 'use') {
      const current = notesRev(m); const was = notesText(m); const wasAt = m.stamps.notes ? m.stamps.notes.at : 0;
      if (was.trim() && was !== other.text) m.notesOther = { text: was, at: wasAt, device: m.notesFrom ? m.notesFrom.device : this.deviceName, replaced: true };
      m.notes = { text: other.text, rev: current + 1, updatedAt: this.now() }; m.notesFrom = null;
      this.stamp(id, 'notes', { base: Math.max(wasAt, other.at) });
    } else {
      m.notesDismissed = { at: other.at, text: other.text };
      if (other.stamp) this.dataChanged(id, m); // This computer's own notes that lost stop going to the other computers.
      else this.touchMeeting(id);
    }
    this.meetingChanged(id); return { rev: notesRev(m) };
  }
  correct(id, passageId, value) {
    const m = this.data(id); if (!m || !m.passages[passageId]) return false; const tick = this.nextTick();
    if (value === null || value === undefined) dropCorrection(m, passageId);
    else {
      m.corrections[passageId] = text(value, CORRECTION_MAX); const was = m.correctedEnds[passageId];
      m.correctedEnds[passageId] = was ? { ...was, end: Math.max(was.end, m.passages[passageId].end) } : { end: m.passages[passageId].end, at: tick };
    }
    m.passages[passageId].changed = tick; this.meetingChanged(id, tick); this.stamp(id, `correction:${passageId}`); return true;
  }
  setEvent(id, eventId) {
    const e = this.index.meetings[id]; if (!e) return false; const was = e.eventId;
    e.eventId = typeof eventId === 'string' && eventId ? eventId.slice(0, EVENT_ID_MAX) : null;
    e.rev = this.nextTick(); this.touchIndex(); if (e.eventId !== was) this.stamp(id, 'event');
    return true;
  }
  setMedia(id, value) {
    const e = this.index.meetings[id]; const next = mediaState(value);
    if (!e || !next || JSON.stringify(e.media) === JSON.stringify(next)) return false;
    e.media = next; e.rev = this.nextTick(); this.touchIndex(); return true;
  }
  ownValue(id, m, key) {
    const e = this.index.meetings[id] || {}; if (key === 'title') return e.ownTitle ?? null;
    if (key === 'event') return e.eventId ?? null; if (key === 'notes') return notesText(m);
    if (key === 'you') return m.mic.you; if (key === 'joined') return m.mic.joined;
    if (key.startsWith('name:')) { const n = m.names[key.slice(5)]; return n ? { name: n.name, address: n.address, from: n.from } : null; }
    const pid = key.slice('correction:'.length); if (!Object.hasOwn(m.corrections, pid)) return null;
    // With the end it covers and the passages there before (keep), so a computer that split it hides the same pieces.
    const c = m.correctedEnds[pid]; if (!c) return m.corrections[pid]; const first = m.passages[pid];
    const keep = c.keep || (first ? Object.values(m.passages).filter((p) => p.id !== pid && p.track === first.track && p.start > first.start && p.start < c.end && int(p.added) <= c.at).map((p) => p.id).sort() : []);
    return keep.length ? { text: m.corrections[pid], end: c.end, keep } : { text: m.corrections[pid], end: c.end };
  }
  dataDoc(id, maxBytes = Infinity) { // A document over maxBytes (UTF-8) leaves out the oldest corrections.
    const m = owned(this, id); if (!m || !Object.keys(m.stamps).length) return null; const fields = {};
    for (const [key, s] of Object.entries(m.stamps).sort(([a], [b]) => (a < b ? -1 : 1))) fields[key] = { v: this.ownValue(id, m, key), ...s };
    const doc = { v: DATA_VERSION, device: this.index.device, name: this.deviceName, fields };
    const lost = m.notesOther && m.notesOther.stamp; if (lost) doc.draft = { v: m.notesOther.text, ...lost };
    let size = Buffer.byteLength(JSON.stringify(doc));
    if (size > maxBytes) {
      for (const k of Object.keys(fields).filter((k) => k.startsWith('correction:')).sort((a, b) => fields[a].at - fields[b].at)) {
        if (size <= maxBytes) break;
        size -= Buffer.byteLength(JSON.stringify({ [k]: fields[k] })) - 1; delete fields[k];
      }
      this.log('store', `${id}: its data is over what one message carries; the oldest corrections stay on this computer`);
    }
    return doc;
  }
  unsentData() {
    const out = [];
    for (const id of Object.keys(this.index.unsent)) {
      const m = this.index.meetings[id] ? this.data(id) : null;
      if (m && m.dataRev > m.dataSent) out.push({ id, rev: m.dataRev });
      else { delete this.index.unsent[id]; this.touchIndex(); }
    }
    return out;
  }
  dataTaken(id, rev) {
    const m = this.data(id); if (!m || !Number.isInteger(rev) || rev <= m.dataSent) return;
    m.dataSent = Math.min(rev, m.dataRev); if (m.dataSent >= m.dataRev) { delete this.index.unsent[id]; this.touchIndex(); }
    this.touchMeeting(id);
  }
  validValue(key, v) {
    if (key === 'title') return v === null || (typeof v === 'string' && v.trim() !== '' && Array.from(v.trim()).length <= 200);
    if (key === 'event') return v === null || (typeof v === 'string' && v.length <= EVENT_ID_MAX);
    if (key === 'notes') return typeof v === 'string' && v.length <= NOTES_MAX; if (key === 'you') return typeof v === 'string' && MIC_VOICE.test(v);
    if (key === 'joined') return typeof v === 'boolean';
    if (key.startsWith('name:')) return v === null || (isObj(v) && typeof v.name === 'string' && v.name.trim() !== '' && v.name.length <= NAME_MAX);
    const fits = (t) => typeof t === 'string' && t.length <= CORRECTION_MAX;
    const ids = (k) => k === undefined || (Array.isArray(k) && k.length <= 1000 && k.every((x) => typeof x === 'string' && PART_ID.test(x)));
    return v === null || fits(v) || (isObj(v) && fits(v.text) && Number.isInteger(v.end) && v.end >= 0 && ids(v.keep));
  }
  applyData(id, doc) {
    const m = isObj(doc) && isObj(doc.fields) && this.index.meetings[id] ? this.data(id, true) : null; if (!m) return null;
    const theirs = text(doc.name, DEVICE_NAME_MAX); let changed = false;
    for (const [key, f] of Object.entries(doc.fields)) {
      const s = DATA_KEY.test(key) && isObj(f) ? stampOf(f) : null; if (!s || !this.validValue(key, f.v)) continue;
      const mine = m.stamps[key]; if (mine && mine.at === s.at && mine.by === s.by) continue;
      const dismissed = key === 'notes' && m.notesDismissed && m.notesDismissed.at === s.at && m.notesDismissed.text === f.v;
      if (!later(s, mine)) {
        // Ours are newer, but theirs weren't written from them (an older version from the same computer was followed): both stay.
        if (key === 'notes' && !dismissed && s.by !== mine.by && s.at > (mine.base || 0) && f.v !== this.ownValue(id, m, key) && f.v.trim() && !(m.notesOther && m.notesOther.at === s.at) && !(m.notesOther && m.notesOther.stamp)) {
          m.notesOther = { text: f.v, at: s.at, device: theirs }; changed = true;
        }
        continue;
      }
      if (key === 'notes') {
        const ours = this.ownValue(id, m, key); // Theirs are newer but weren't written from ours: ours stay beside them until the user picks.
        const own = mine && mine.by === this.index.device; const keepsDraft = m.notesOther && m.notesOther.stamp && !own;
        if (mine && mine.by !== s.by && mine.at > (s.base || 0) && ours !== f.v && ours.trim() && !keepsDraft) {
          m.notesOther = { text: ours, at: mine.at, device: this.deviceName };
          if (mine.by === this.index.device) { m.notesOther.stamp = mine; this.dataChanged(id, m); }
        } else if (m.notesOther && m.notesOther.text === f.v) m.notesOther = null;
      }
      this.setOwnValue(id, m, key, f.v); m.stamps[key] = s;
      if (key === 'notes') m.notesFrom = { rev: m.notes.rev, at: s.at, device: theirs };
      changed = true;
    }
    // Notes that lost on the other computer, written there, wait here too until that computer picks.
    const sender = typeof doc.device === 'string' && DEVICE.test(doc.device) ? doc.device : null; const d = isObj(doc.draft) ? stampOf(doc.draft) : null;
    const draft = d && typeof doc.draft.v === 'string' && doc.draft.v.length <= NOTES_MAX && doc.draft.v.trim() ? doc.draft.v : null;
    const fromSender = m.notesOther && sender && m.notesOther.draftOf === sender;
    if (draft) {
      const dismissed = m.notesDismissed && m.notesDismissed.at === d.at && m.notesDismissed.text === draft;
      const shown = m.notesOther && m.notesOther.at === d.at && m.notesOther.text === draft;
      if (shown && !m.notesOther.draftOf && !m.notesOther.stamp) { m.notesOther.draftOf = sender; changed = true; }
      else if (!dismissed && !shown && draft !== this.ownValue(id, m, 'notes') && (!m.notesOther || fromSender)) {
        m.notesOther = { text: draft, at: d.at, device: theirs, draftOf: sender }; changed = true;
      }
    } else if (fromSender) { m.notesOther = null; changed = true; }
    if (!changed) return null;
    this.meetingChanged(id); return { meeting: id, kind: 'data' };
  }
  setOwnValue(id, m, key, v) {
    const e = this.index.meetings[id];
    if (key === 'title') { e.ownTitle = v === null ? null : v.trim(); this.touchIndex(); }
    else if (key === 'event') { e.eventId = v; this.touchIndex(); }
    else if (key === 'notes') m.notes = { text: v, rev: notesRev(m) + 1, updatedAt: this.now() };
    else if (key === 'you') m.mic.you = v;
    else if (key === 'joined') m.mic.joined = v;
    else if (key.startsWith('name:')) {
      const sid = key.slice(5);
      if (v === null) delete m.names[sid]; else m.names[sid] = nameEntry(v, text(v.name, NAME_MAX).trim());
    } else {
      const pid = key.slice('correction:'.length); const tick = this.nextTick();
      if (v === null) dropCorrection(m, pid);
      else {
        m.corrections[pid] = typeof v === 'string' ? v : v.text; const p = m.passages[pid];
        if (isObj(v)) m.correctedEnds[pid] = { end: p ? Math.max(v.end, p.end) : v.end, at: tick, keep: Array.isArray(v.keep) ? v.keep.slice() : [] };
        else if (p && !m.correctedEnds[pid]) m.correctedEnds[pid] = { end: p.end, at: tick };
      }
      if (m.passages[pid]) m.passages[pid].changed = tick;
    }
  }
  entry(id) {
    const e = isMeetingId(id) ? this.index.meetings[id] : null;
    return e ? { ...e, title: e.ownTitle ?? e.title, initialScreen: e.screen, screen: e.currentScreen } : null;
  }
  screenDropped(id) { const m = this.data(id); return Boolean(m) && Object.values(m.marks).some((k) => k.kind === 'dropped' && k.track === 'screen'); }
  list() {
    return Object.keys(this.index.meetings).map((id) => this.entry(id)).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0) || (a.id < b.id ? 1 : -1));
  }
  // A split can cut a corrected passage: later pieces the correction covers are hidden under it.
  covered(m) {
    const out = new Map();
    for (const [pid, c] of Object.entries(m.correctedEnds)) {
      const first = m.passages[pid]; if (!first || !Object.hasOwn(m.corrections, pid) || c.end <= first.end) continue;
      const piece = (p) => (c.keep ? !c.keep.includes(p.id) : int(p.added) > c.at);
      for (const p of Object.values(m.passages)) if (p.id !== pid && p.track === first.track && p.start >= first.end && p.start < c.end && piece(p)) out.set(p.id, pid);
    }
    return out;
  }
  hidesPieces(id, passageId) {
    const m = this.data(id); const c = m && m.correctedEnds[passageId]; const first = m && m.passages[passageId];
    return Boolean(c && first && Object.hasOwn(m.corrections, passageId) && c.end > first.end);
  }
  meeting(id) {
    const e = this.entry(id); if (!e) return null; const m = this.data(id) || emptyMeeting(id); const mic = micView(m);
    const speakers = Object.values(m.speakers).filter((s) => s.track !== 'mic' || !mic.joined || s.id === mic.you).map((s) => {
      const you = s.track === 'mic' && s.id === mic.you; const own = you ? null : m.names[s.id];
      return { ...s, you, letter: mic.letters[s.id] || null, name: own ? own.name : null, address: own ? own.address || null : null, from: own ? own.from : null };
    });
    const covered = this.covered(m);
    const voiced = (p) => (p.track === 'mic' && p.speaker !== null && (mic.joined || (p.dictation && p.speaker === 'mic')) ? { ...p, speaker: mic.you } : p);
    const byTime = (a, b) => a.start - b.start || (a.track < b.track ? -1 : 1);
    const passages = Object.values(m.passages).filter((p) => !covered.has(p.id)).map((p) => {
      const v = voiced(p);
      return Object.hasOwn(m.corrections, p.id) ? { ...v, text: m.corrections[p.id], original: p.text, corrected: true } : { ...v, corrected: false };
    }).sort(byTime);
    const pieces = Object.values(m.passages).filter((p) => covered.has(p.id)).map((p) => ({ ...voiced(p), under: covered.get(p.id) })).sort(byTime);
    return {
      meeting: { ...e }, speakers, passages, pieces, marks: Object.values(m.marks).sort((a, b) => a.at - b.at), frames: Object.values(m.frames).sort((a, b) => a.at - b.at),
      notes: m.notes ? { ...m.notes } : { text: '', rev: 0, updatedAt: null },
      notesOther: m.notesOther ? notesOtherView(m.notesOther, this.deviceName) : null,
      mic: { you: mic.you, joined: mic.joined, split: mic.split, voices: mic.voices }, call: { voices: m.call.voices, engine: m.call.engine, model: m.call.model }, rev: e.rev
    };
  }
}
module.exports = { VoiceStore, VERSION, NOTES_MAX, CORRECTION_MAX, NAME_MAX, ADDRESS_MAX };
