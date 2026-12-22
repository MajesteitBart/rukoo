'use strict';
// Rukoo's side of Rukoo Voice. close() never stops a meeting. Capture hiding fails closed: a start protects, then waits one composition (voice/PROTOCOL.md).
const path = require('path');
const { EventEmitter } = require('events');
const { VoiceStore } = require('./store');
const { VoiceBridge, VoiceError } = require('./bridge');
const { isMeetingId, TITLE_MAX, LABEL_MAX, SCREENS, MEDIA_READ_MAX, RUKOO_MESSAGE_MAX, validateMediaOpen, validateSplitResult } = require('./protocol');
const { candidateEvents, suggest, compareSpeakers, WINDOW_MS } = require('./speakers');
const { bridgePathHere } = require('./paths');
const PROTECT_DELAY_MS = 100, PROTECT_RETRY_MS = 1000, EMIT_MS = 150, EVENT_ID_MAX = 4000;
const STARTING_HOLD_MS = 10000; // How long a meeting.starting keeps the windows hidden by itself, until the meeting's state arrives.
const PROTECTED_TIMEOUT_MS = 2000; // meeting.protected answers quickly or not at all: Voice stops waiting for it after 500 ms.
const SCREEN_STATES = ['off', 'starting', 'recording', 'paused', 'locked', 'stopped'];
const ENDED_STATES = ['processing', 'done', 'failed'];
const MONITOR_MAX = 64, MONITOR_NAME_MAX = 200, CLIP_PATH_MAX = 4096;
const MEDIA_TIMEOUT_MS = 10000;
const SPLIT_POLL_MS = 1000; // speakers.split polls: Voice wants at most one command a second (voice/PROTOCOL.md).
const AUDIO_CLIP_MAX_MS = 30000;
const AUDIO_CLIP_BYTES_MAX = Math.ceil((AUDIO_CLIP_MAX_MS / 1000) * 32000) + 4096; // A clip's WAV: 16 kHz mono 16-bit with its 44-byte header, plus room.
const AUDIO_PREPARE_MS = 30000;
const SPLIT_REASONS = new Set(['cpu', 'runtime', 'model', 'audio', 'key', 'consent', 'config']);
const DIARIZE_TRACKS = ['call', 'mic'];
const LABEL_NAME_MAX = 128;
const PULL_EVERY_MS = 60000;
const DATA_AFTER_MS = 1500, DATA_RETRY_MS = 30000;
const TRANSIENT = new Set(['offline', 'timeout']);
const RUN_EVENTS = new Set(['speaker', 'speaker.removed', 'passage', 'passage.removed']); // Per-track counts tell a run from an old result with no generation.
const LOCAL_DIARIZERS = new Set(['nemotron', 'sortformer']); // Labelling on this computer (src/renderer/meeting.js); others upload the audio and cost money.
const DELTA_FLAGS = { speaker: 'speakers', names: 'speakers', notes: 'notes', mic: 'mic', call: 'call', snapshot: 'all', removed: 'all', micView: 'all', data: 'all' };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const unref = (t) => { if (t.unref) t.unref(); return t; };
// At most max code points, never half of one: Voice can't read a lone surrogate and would not answer at all.
function clipChars(s, max) { return Array.from(s.replace(/[\uD800-\uDBFF]$/, '').toWellFormed()).slice(0, max).join(''); }
function summary(e, now = Date.now()) {
  const end = e.endedAt || (e.state === 'recording' || e.state === 'paused' ? now : null);
  return {
    id: e.id, title: e.title, startedAt: e.startedAt, endedAt: e.endedAt, state: e.state, reason: e.reason, tracks: e.tracks, screen: e.screen, initialScreen: e.initialScreen ?? e.screen,
    startedBy: e.startedBy, eventId: e.eventId, removed: e.removed, media: e.media || null, duration: e.startedAt && end ? Math.max(0, end - e.startedAt) : null, rev: e.rev
  };
}
// others: voices besides the user's. A name Rukoo filled in for a 1:1 is a guess once a second voice turns up (autoCheck).
function speakerView(s, others = 1) {
  return { id: s.id, track: s.track, label: s.label, name: s.name, address: s.address, from: s.from, you: s.you === true, letter: s.letter || null, autoCheck: s.from === 'auto' && others > 1 };
}
const runningJob = (res) => ({ state: 'running', at: res.at, end: Math.max(res.at, res.end), stage: res.stage || null });
const count = (v) => Number.isInteger(v) && v >= 0;
const badReply = (what) => new VoiceError('failed', `Rukoo Voice sent ${what} Rukoo can't read.`);
const labelName = (v) => (typeof v === 'string' && v.trim() ? Array.from(v.trim()).slice(0, LABEL_NAME_MAX).join('') : null);
function checkLabelling(r, what, { none = false } = {}) {
  const checked = validateSplitResult(r);
  if (!checked.ok || (checked.result.state === 'none' && !none)) throw badReply(what);
  const res = checked.result; if (res.state === 'none') return { state: 'none' }; if (res.state === 'running') return runningJob(res);
  return { state: 'done', voices: res.voices, engine: labelName(res.engine), model: labelName(res.model), generation: res.generation || null };
}
const checkSplit = (r) => checkLabelling(r, 'a split');
const checkDiarize = (r) => checkLabelling(r, 'a speaker labelling');
const checkDiarizeStatus = (r) => checkLabelling(r, 'a speaker labelling', { none: true });
function jobError(err) {
  const code = (err && err.code) || 'failed'; return { state: 'error', code, reason: err && SPLIT_REASONS.has(err.reason) ? err.reason : null };
}
function checkClips(result) {
  if (!result || !Array.isArray(result.clips)) throw badReply('a clip list');
  return { clips: result.clips.map((c) => {
      const ok = c && typeof c.path === 'string' && c.path.length <= CLIP_PATH_MAX && path.isAbsolute(c.path) && /\.mp4$/i.test(c.path) && count(c.start) && count(c.end) && c.end >= c.start && count(c.width) && count(c.height) && count(c.bytes);
      if (!ok) throw badReply('a clip');
      return { path: c.path, start: c.start, end: c.end, width: c.width, height: c.height, bytes: c.bytes };
  }) };
}
function checkScreen(result) {
  const r = result || {};
  const monitorId = (v) => typeof v === 'string' && v.length > 0 && Array.from(v).length <= MONITOR_MAX;
  if (!SCREENS.includes(r.screen) || !SCREEN_STATES.includes(r.state) || typeof r.video !== 'boolean' || typeof r.frames !== 'boolean' || !(r.monitor === null || monitorId(r.monitor)) || !Array.isArray(r.monitors)) throw badReply('a screen recording');
  const monitors = r.monitors.map((m) => {
    if (!m || !monitorId(m.id) || typeof m.name !== 'string' || !count(m.width) || !count(m.height) || typeof m.primary !== 'boolean') throw badReply('a monitor');
    return { id: m.id, name: Array.from(m.name).slice(0, MONITOR_NAME_MAX).join(''), width: m.width, height: m.height, primary: m.primary };
  });
  return { screen: r.screen, state: r.state, video: r.video, frames: r.frames, monitor: r.monitor, monitors };
}
class VoiceService extends EventEmitter {
  constructor({ // protect(on) hides or shows every window, and returns false or throws when a window didn't take it.
    dataDir, discovery = null, appVersion = '', hide = () => true, protect = () => {}, calendars = null, WebSocket, bridge = {}, protectDelayMs = PROTECT_DELAY_MS, protectRetryMs = PROTECT_RETRY_MS,
    startingHoldMs = STARTING_HOLD_MS, emitMs = EMIT_MS, mediaTimeoutMs = MEDIA_TIMEOUT_MS, dataAfterMs = DATA_AFTER_MS, now = Date.now, log = () => {}, deviceName
  } = {}) {
    super();
    this.store = new VoiceStore({ dataDir, now, log, ...(deviceName === undefined ? {} : { deviceName }) });
    this.store.onOwnChange = () => this.dataSoon();
    // dataRefused: an older Voice doesn't take documents, so Rukoo stops sending until the next connection.
    Object.assign(this, { dataAfterMs, dataTimer: null, dataRefused: false }); this.store.onDamaged = () => this.recoverDamaged();
    this.bridge = new VoiceBridge({ file: discovery, clientVersion: appVersion, cursor: () => this.store.cursor(), WebSocket, log, ...bridge });
    Object.assign(this, { hide, protect, calendars, protectDelayMs, protectRetryMs, protectRetry: null, startingHoldMs, emitMs, mediaTimeoutMs, now, log, starting: 0, rolling: 0, rollingRelease: null });
    Object.assign(this, { holds: new Map(), screenHolds: new Set(), heldOver: 0, startScreen: null, screenKnown: new Map(), screenUncertain: null, screenGeneration: 0 });
    // clipChain: clip.get goes one at a time on a connection, as a cut can take 4 s and would hold up the heartbeat.
    Object.assign(this, { clipChain: null, protectedNow: null, lastRecording: null, deltas: new Map(), pieceVersions: new Map(), deltaTimer: null, waiting: new Set() });
    // unfinished: labellings the connection cut short, so asking again follows Voice's run instead of paying for a second.
    Object.assign(this, { splits: new Map(), diarizes: new Map(), unfinished: new Map(), runEvents: new Map(), welcomes: 0, closed: false });
  }
  init() {
    this.store.load(); this.lastRecording = this.store.status().recording; this.bridge.on('state', () => this.emit('state', this.state()));
    this.bridge.on('rolling', (request) => this.onRolling(request));
    this.bridge.on('closed', () => {
      this.clipChain = null;
      // Keep windows hidden through Voice's next one-second capture check.
      if (this.rolling) {
        clearTimeout(this.rollingRelease);
        this.rollingRelease = setTimeout(() => this.onRolling(0), 2000);
      }
    });
    this.bridge.on('welcome', (msg) => this.onWelcome(msg));
    this.bridge.on('event', (ev) => this.onEvent(ev)); this.bridge.on('status', (status) => { if (this.store.setStatus(status)) this.statusChanged(); });
    this.refreshProtection(); this.bridge.start(); return this; // The last status heard may be a recording: protect before any window shows.
  }
  state() {
    const s = this.bridge.state(); const status = this.store.status();
    return { status: s.status, reason: s.reason, voiceVersion: s.voiceVersion, protocol: s.protocol, older: s.older, recording: status.recording, dictating: status.dictating, screenDefault: status.screenDefault, diarization: status.diarization };
  }
  recording() { return this.store.status().recording; }
  // Whether a meeting may record the screen now (main holds back notifications); only a mode known for this meeting says no.
  // The rolling history doesn't count: it can be on all day, stays on this computer and holds other apps' notifications too.
  screenRecording() {
    if (this.starting > 0) return true;
    const id = this.recording(); if (!id) return false;
    if (!this.connected || this.screenUncertain === id) return true; // Another connected Rukoo can enable capture while this one is down.
    if (this.screenKnown.has(id)) return this.screenKnown.get(id) !== 'off';
    const e = this.store.entry(id); if (e && e.startedAt !== null) return e.screen !== 'off' && !this.store.screenDropped(id);
    const asked = this.startScreen && this.startScreen.id === id ? this.startScreen.screen : null; return asked !== 'off';
  }
  get connected() { return this.bridge.connected; }
  shouldProtect() { return Boolean(this.hide()) && (Boolean(this.rolling) || Boolean(this.recording()) || this.starting > 0); }
  // This hold is connection-local. It never creates a meeting or enters the store.
  async onRolling(request) {
    clearTimeout(this.rollingRelease); this.rollingRelease = null;
    this.rolling = request;
    if (!this.refreshProtection() || !request) return;
    if (this.shouldProtect()) await delay(this.protectDelayMs);
    if (this.rolling === request && this.connected && (!this.shouldProtect() || this.protectedNow)) {
      this.bridge.sendRaw({ type: 'rolling', request });
    }
  }
  refreshProtection() {
    clearTimeout(this.protectRetry); this.protectRetry = null; const on = this.shouldProtect(); if (on === this.protectedNow) return true;
    let ok = false;
    try {
      ok = this.protect(on) !== false; if (!ok) this.log('voice', `${on ? 'hiding' : 'showing'} the windows failed`);
    } catch (err) { this.log('voice', `protecting the windows failed: ${err.message}`); }
    if (ok) { this.protectedNow = on; return true; } this.protectedNow = null;
    if (!this.closed) {
      this.protectRetry = unref(setTimeout(() => {
        this.protectRetry = null; if (this.refreshProtection()) this.emit('state', this.state());
      }, this.protectRetryMs));
    }
    return false;
  }
  statusChanged() {
    const recording = this.recording(); if (recording !== this.lastRecording) { this.lastRecording = recording; this.emit('recording', recording); }
    this.refreshProtection(); this.emit('state', this.state());
  }
  onWelcome(msg) {
    this.welcomes += 1; this.clipChain = null; const { reset, gap } = this.store.welcome(msg); this.screenKnown.clear();
    const id = this.recording(); this.screenUncertain = msg.protocol >= 2 ? id : null;
    if (id && msg.protocol >= 2) {
      const generation = ++this.screenGeneration; this.screenInfo(id).then((info) => {
        if (this.recording() === id && generation === this.screenGeneration) this.screenKnown.set(id, info.screen);
        if (generation === this.screenGeneration && this.screenUncertain === id) this.screenUncertain = null;
        this.statusChanged();
      }).catch((err) => {
        if (generation === this.screenGeneration && ['not_found', 'not_recording', 'not_available'].includes(err.code) && this.screenUncertain === id) this.screenUncertain = null;
      });
    }
    this.statusChanged(); this.endHeldOver(); this.dataRefused = false; this.dataSoon(0); this.resumeDiarizes();
    if (reset) this.emit('meeting', { kind: 'list' });
    if (gap || this.store.damaged.size) this.refetch(gap).catch(() => {}); // Missed events may hold a meeting.removed: ask for every meeting.
  }
  // One refetch of the damaged meetings at a time, on the next turn so the read that found the damage finishes first.
  recoverDamaged() {
    if (!this.connected || !this.store.damaged.size) return;
    if (this.recovering) { this.recoverAgain = true; return; } this.recovering = true;
    setImmediate(() => {
      this.refetch(false).catch(() => {}).finally(() => {
        this.recovering = false; if (this.recoverAgain) { this.recoverAgain = false; this.recoverDamaged(); }
      });
    });
  }
  async refetch(gap) {
    const ids = new Set(this.store.damaged); if (gap) for (const e of this.store.list()) if (!e.removed) ids.add(e.id);
    for (const id of ids) {
      if (!this.connected) return;
      const before = this.revOf(id); const waiting = { id, events: [] }; this.waiting.add(waiting);
      try {
        const snap = await this.bridge.command('meeting.get', { meeting: id });
        const change = this.store.applySnapshot(id, snap, waiting.events); if (change) this.note(change, before);
      } catch (err) {
        if (err.code === 'not_found' && this.store.remove(id)) this.note({ meeting: id, kind: 'removed' }, before);
      } finally { this.waiting.delete(waiting); }
    }
    this.statusChanged(); this.emit('meeting', { kind: 'list' });
  }
  revOf(id) { const e = id ? this.store.entry(id) : null; return e ? e.rev : 0; }
  onEvent(ev) {
    const before = this.revOf(ev.meeting); const was = this.store.status(); let change = null;
    try {
      const track = ev.meeting && RUN_EVENTS.has(ev.event) ? this.store.eventTrack(ev) : null; // Read first: a removal takes its track with it.
      change = this.store.apply(ev); for (const w of this.waiting) if (w.id === ev.meeting) w.events.push(ev);
      if (change && track) { const key = `${ev.meeting}:${track}`; this.runEvents.set(key, (this.runEvents.get(key) || 0) + 1); }
    } catch (err) { this.log('voice', `applying ${ev.event} failed: ${err.message}`); }
    const live = !this.store.isReplay(ev.seq); // A meeting.starting in the replay is history: Voice stopped waiting for it long ago.
    if (ev.event === 'meeting.starting' && live) { this.startedByVoice(ev.meeting); this.onStarting(ev.meeting, ev.data.request).catch(() => {}); }
    // The meeting's state takes over the start hold; a live screen change keeps its own hold until capture starts.
    if (ev.event === 'meeting.state' && live) this.releaseStarting(ev.meeting, !ENDED_STATES.includes(ev.data.state));
    if (ev.event === 'meeting.state' && this.splits.get(ev.meeting)?.code === 'busy') this.splitChanged(ev.meeting, null);
    if (ev.event === 'meeting.state' && this.diarizes.get(ev.meeting)?.code === 'busy') this.callChanged(ev.meeting, null);
    const screenChange = ev.event === 'mark' && (ev.data.kind === 'screen_mode' || (ev.data.track === 'screen' && ['dropped', 'video_dropped'].includes(ev.data.kind)));
    if (screenChange && live) {
      this.screenGeneration += 1; if (this.screenUncertain === ev.meeting) this.screenUncertain = null;
      this.screenKnown.set(ev.meeting, this.store.entry(ev.meeting)?.screen || 'off');
      if (this.store.entry(ev.meeting)?.screen !== 'off') this.releaseStarting(ev.meeting);
    }
    const now = this.store.status(); const moved = now.recording !== was.recording || now.dictating !== was.dictating;
    if (!change) { if (moved) this.statusChanged(); return; }
    if (moved || screenChange || change.kind === 'status' || ev.event === 'meeting.state' || ev.event === 'meeting.removed') this.statusChanged();
    if (change.meeting) this.note(change, before);
    if (ev.event === 'speaker' || ev.event === 'speaker.removed') this.autoName(ev.meeting); // One voice left on a 1:1's call takes the guest's name (#362).
  }
  note(change, before) {
    const id = change.meeting; let d = this.deltas.get(id);
    if (!d) {
      d = { from: before, passages: new Set(), removed: new Set(), marks: new Set(), frames: new Set(), speakers: false, notes: false, mic: false, call: false, all: false };
      this.deltas.set(id, d);
    }
    if (change.kind === 'passage') { d.passages.add(change.id); d.removed.delete(change.id); }
    else if (change.kind === 'passage.removed') { d.passages.delete(change.id); d.removed.add(change.id); }
    else if (change.kind === 'mark') d.marks.add(change.id);
    else if (change.kind === 'frame') d.frames.add(change.id);
    else if (Object.hasOwn(DELTA_FLAGS, change.kind)) d[DELTA_FLAGS[change.kind]] = true;
    if (!this.deltaTimer && !this.closed) this.deltaTimer = unref(setTimeout(() => this.flushDeltas(), this.emitMs));
  }
  flushDeltas() {
    clearTimeout(this.deltaTimer); this.deltaTimer = null; const list = [...this.deltas]; this.deltas.clear();
    for (const [id, d] of list) {
      const full = this.store.meeting(id);
      if (!full) { this.pieceVersions.delete(id); this.emit('meeting', { kind: 'removed', id, purge: this.isDeleted(id) }); continue; }
      const payload = { kind: 'meeting', id, from: d.from, rev: full.rev, meeting: summary(full.meeting, this.now()) };
      if (d.all) { this.rememberPieces(id, full.pieces); payload.refetch = true; } else {
        if (d.passages.size || d.removed.size) {
          const previous = this.pieceVersions.get(id); const pieces = full.pieces;
          if ((previous?.size || 0) !== pieces.length || pieces.some((p) => {
            const old = previous?.get(p.id); return !old || old.changed !== p.changed || old.under !== p.under || old.speaker !== p.speaker;
          })) {
            payload.pieces = pieces;
            const current = this.rememberPieces(id, pieces); // A changed correction boundary can hide or reveal an unchanged passage.
            for (const pid of previous?.keys() || []) if (!current.has(pid)) d.passages.add(pid);
            for (const pid of current.keys()) if (!previous?.has(pid)) d.removed.add(pid);
          }
        }
        if (d.passages.size) payload.passages = full.passages.filter((p) => d.passages.has(p.id));
        if (d.removed.size) payload.removedPassages = [...d.removed];
        if (d.marks.size) payload.marks = full.marks.filter((k) => d.marks.has(k.id));
        if (d.frames.size) payload.frames = full.frames.filter((f) => d.frames.has(f.id));
        if (d.speakers) payload.speakers = this.speakers(id);
        if (d.notes) { payload.notes = full.notes; payload.notesOther = full.notesOther; }
        if (d.mic || d.speakers) payload.mic = this.micState(id);
        if (d.call || d.speakers) payload.call = this.callState(id);
      }
      this.emit('meeting', payload);
    }
  }
  rememberPieces(id, pieces) {
    const versions = new Map(pieces.map(({ id, changed, under, speaker }) => [id, { changed, under, speaker }]));
    this.pieceVersions.set(id, versions); return versions;
  }
  list() { return this.store.list().map((e) => summary(e, this.now())); }
  get(id) {
    const full = this.store.meeting(id); if (!full) return null; if (!this.pieceVersions.has(id)) this.rememberPieces(id, full.pieces);
    this.finishSplit(id, full);
    return {
      meeting: summary(full.meeting, this.now()), speakers: this.speakers(id), passages: full.passages, pieces: full.pieces, marks: full.marks, frames: full.frames, notes: full.notes,
      notesOther: full.notesOther, event: this.eventSummary(full.meeting.eventId), mic: this.micState(id), call: this.callState(id), rev: full.rev
    };
  }
  meeting(id) { return this.store.meeting(id); }
  isDeleted(id) { return this.store.index.deleted[id] === true; }
  defaultMeeting() {
    const rec = this.recording(); if (rec && this.store.entry(rec)) return rec;
    const newest = this.store.list().find((e) => !e.removed); return newest ? newest.id : null;
  }
  freshCount(id, since = 0) { const full = this.store.meeting(id); return full ? full.passages.filter((p) => p.changed > since).length : 0; }
  pull() {
    if (!this.connected) return false;
    const now = this.now(); if (this.pulledAt && now - this.pulledAt < PULL_EVERY_MS) return false;
    this.pulledAt = now; this.bridge.command('sync.pull', {}).catch(() => {}); return true;
  }
  dataSoon(ms = this.dataAfterMs) {
    if (this.dataTimer || this.closed) return; this.dataTimer = unref(setTimeout(() => { this.dataTimer = null; this.sendData().catch(() => {}); }, ms));
  }
  async sendData() {
    if (!this.connected || this.dataRefused) return; let retry = false;
    for (const { id, rev } of this.store.unsentData()) {
      const data = this.store.dataDoc(id, RUKOO_MESSAGE_MAX - 1024);
      if (!data) { this.store.dataTaken(id, rev); continue; }
      try {
        await this.bridge.command('meeting.data.set', { meeting: id, data }); this.store.dataTaken(id, rev);
      } catch (err) {
        if (err.code === 'unknown_command') { this.dataRefused = true; return; }
        if (err.code === 'not_found' || err.code === 'bad_request') {
          if (err.code === 'bad_request') this.log('voice', `meeting.data.set for ${id} refused: ${err.message}`);
          this.store.dataTaken(id, rev);
        } else retry = true;
        if (!this.connected) return;
      }
    }
    if (this.store.unsentData().length) this.dataSoon(retry ? DATA_RETRY_MS : this.dataAfterMs);
  }
  requireMeeting(id) { const entry = this.store.entry(id); if (!entry || entry.removed) throw new VoiceError('not_found', 'No such meeting.'); }
  mustConnect() { if (!this.connected) throw new VoiceError('offline', 'Rukoo Voice is not running or not connected.'); }
  async start(opts = {}) {
    this.mustConnect(); const args = {};
    const title = typeof opts.title === 'string' ? clipChars(opts.title.trim(), TITLE_MAX) : ''; if (title) args.title = title;
    if (typeof opts.screen === 'string') args.screen = opts.screen; if (Array.isArray(opts.tracks) && opts.tracks.length) args.tracks = opts.tracks;
    const eventId = typeof opts.eventId === 'string' && opts.eventId ? opts.eventId.slice(0, EVENT_ID_MAX) : null;
    if (eventId) args.context = { calendarEvent: eventId };
    this.starting += 1;
    try {
      if (this.shouldProtect()) { this.refreshProtection(); await delay(this.protectDelayMs); }
      const result = await this.bridge.command('meeting.start', args);
      const id = result && isMeetingId(result.meeting) ? result.meeting : null;
      if (id) {
        this.startScreen = { id, screen: SCREENS.includes(args.screen) ? args.screen : null };
        if (this.store.setStatus({ ...this.store.status(), recording: id })) this.statusChanged(); // Events may lag: protect as recording now.
        if (eventId) {
          const before = this.revOf(id); this.store.ensureEntry(id); this.store.setEvent(id, eventId);
          this.note({ meeting: id, kind: 'meeting' }, before);
        }
      }
      return { meetingId: id };
    } finally { this.starting -= 1; this.refreshProtection(); }
  }
  async controlMeeting(action, id) { this.mustConnect(); await this.bridge.command('meeting.' + action, { meeting: id }); return true; }
  async stop(id) { return this.controlMeeting('stop', id); }
  rename(id, title) {
    if (typeof title !== 'string' || !title.trim() || Array.from(title.trim()).length > TITLE_MAX) throw new VoiceError('bad_request', 'Give the meeting a title of 1 to 200 characters.');
    if (!this.change(id, 'meeting', () => this.store.setTitle(id, title))) throw new VoiceError('not_found', 'No such meeting.');
    return this.get(id).meeting;
  }
  async delete(id) {
    this.mustConnect(); const e = this.store.entry(id);
    if (this.recording() === id || (e && ['recording', 'paused', 'processing'].includes(e.state))) throw new VoiceError('busy', 'Stop the meeting and let it finish saving before deleting it.');
    // A meeting already gone from Voice can still have Rukoo-owned notes to erase.
    try { await this.bridge.command('meeting.delete', { meeting: id }, { timeoutMs: 60000 }); } catch (err) { if (err.code !== 'not_found') throw err; }
    const before = this.revOf(id); this.store.remove(id, { purge: true }); this.store.flush();
    this.note({ meeting: id, kind: 'removed' }, before); return true;
  }
  async retry(id) {
    this.mustConnect(); const e = this.store.entry(id);
    if (!e || e.removed) throw new VoiceError('not_found', 'No such meeting.');
    await this.bridge.command('meeting.retry', { meeting: id }); return true;
  }
  async pause(id) { return this.controlMeeting('pause', id); }
  async resume(id) { return this.controlMeeting('resume', id); }
  async mark(id, label = null) {
    this.mustConnect(); const args = { meeting: id };
    const text = typeof label === 'string' ? clipChars(label.trim(), LABEL_MAX) : ''; if (text) args.label = text;
    return this.bridge.command('meeting.mark', args);
  }
  async frame(id, at) {
    this.mustConnect(); const res = await this.bridge.command('frame.get', { meeting: id, at }); const before = this.revOf(id);
    const change = this.store.frameText(id, res && res.frame); if (change) this.note(change, before);
    return res;
  }
  async prefetchFrames(id) {
    this.mustConnect();
    try {
      await this.bridge.command('media.prefetch', { meeting: id, kind: 'frames' }); return true;
    } catch (err) { if (err.code === 'unknown_command' || err.code === 'not_found') return false; throw err; }
  }
  async keepMedia(id, keep) {
    this.requireMeeting(id); this.mustConnect(); const args = { meeting: id }; if (typeof keep === 'boolean') args.keep = keep;
    let r;
    try {
      r = await this.bridge.command('media.keep', args);
    } catch (err) { if (err.code === 'unknown_command' || err.code === 'not_available') return null; throw err; }
    const valid = r && typeof r.keep === 'boolean' && count(r.have) && count(r.total) && r.total >= r.have;
    if (!valid) throw badReply('how a meeting\'s media stands'); this.change(id, 'meeting', () => this.store.setMedia(id, r));
    return { keep: r.keep, have: r.have, total: r.total, stalled: r.stalled === true };
  }
  async clip(id, start, end) {
    this.mustConnect(); const prev = this.clipChain || Promise.resolve();
    const mine = prev.then(() => { this.mustConnect(); return this.bridge.command('clip.get', { meeting: id, start, end }); });
    const settled = mine.then(() => {}, () => {}); this.clipChain = settled; // The next clip waits for this one whatever its answer.
    settled.then(() => { if (this.clipChain === settled) this.clipChain = null; }); return checkClips(await mine);
  }
  async screenInfo(id) { this.mustConnect(); return checkScreen(await this.bridge.command('screen.get', { meeting: id })); }
  async selectMonitor(id, monitor) {
    this.mustConnect(); const res = await this.bridge.command('screen.select', { meeting: id, monitor });
    if (!res || typeof res.monitor !== 'string' || !res.monitor) throw badReply('a monitor'); return res.monitor;
  }
  async setScreen(id, screen, monitor = null) {
    this.mustConnect(); if (!SCREENS.includes(screen)) throw new VoiceError('bad_request', 'Choose off, frames or video.');
    const generation = ++this.screenGeneration; this.starting += 1;
    try {
      if (screen !== 'off' && this.shouldProtect()) {
        if (!this.refreshProtection()) throw new VoiceError('failed', 'Rukoo could not hide its windows.'); await delay(this.protectDelayMs);
      }
      const result = await this.bridge.command('screen.set', { meeting: id, screen, ...(monitor ? { monitor } : {}) }, { timeoutMs: 20000 });
      if (!result || !SCREENS.includes(result.screen)) throw badReply('a screen mode');
      if (generation === this.screenGeneration) { this.screenKnown.set(id, result.screen); if (this.screenUncertain === id) this.screenUncertain = null; }
      return result;
    } finally { this.endStarting(); this.emit('state', this.state()); }
  }
  // Voice records audio from meeting.starting on: the meeting records, as far as protection goes, until Voice says otherwise.
  startedByVoice(id) {
    const e = this.store.entry(id); if (e && ENDED_STATES.includes(e.state)) return;
    this.store.setStatus({ ...this.store.status(), recording: id });
  }
  // The ack goes only after every window is hidden; a live screen change needs the current request's ack.
  async onStarting(id, request = null) {
    this.starting += 1;
    try {
      if (this.shouldProtect()) {
        if (!this.refreshProtection()) return;
        await delay(this.protectDelayMs); if (this.shouldProtect() && this.protectedNow !== true) return;
      }
      await this.bridge.command('meeting.protected', { meeting: id, ...(request ? { request } : {}) }, { timeoutMs: PROTECTED_TIMEOUT_MS });
    } finally { this.holdStarting(id, this.startingHoldMs, Boolean(request)); }
  }
  // A live screen change waits for a screen mode, since audio can keep recording while the screen is off.
  holdStarting(id, ms = this.startingHoldMs, screenChange = false) {
    const e = this.store.entry(id);
    if (this.closed || (this.recording() === id && (!screenChange || e?.screen !== 'off')) || (e && ENDED_STATES.includes(e.state))) return this.endStarting();
    let timers = this.holds.get(id); if (!timers) { timers = new Set(); this.holds.set(id, timers); }
    const timer = unref(setTimeout(() => {
      timers.delete(timer); this.screenHolds.delete(timer); if (!timers.size) this.holds.delete(id);
      if (this.connected || this.closed) this.endStarting(); // Offline nothing can say whether Voice still records: hold until the next welcome.
      else this.heldOver += 1;
    }, ms));
    timers.add(timer); if (screenChange) this.screenHolds.add(timer);
  }
  releaseStarting(id, keepScreen = false) {
    const timers = this.holds.get(id); if (!timers) return;
    for (const timer of [...timers]) {
      if (keepScreen && this.screenHolds.has(timer)) continue;
      clearTimeout(timer); timers.delete(timer); this.screenHolds.delete(timer); this.endStarting();
    }
    if (!timers.size) this.holds.delete(id);
  }
  endStarting() { this.starting = Math.max(0, this.starting - 1); if (!this.closed) this.refreshProtection(); }
  endHeldOver() { for (; this.heldOver > 0; this.heldOver -= 1) this.endStarting(); }
  async mediaOpen({ meeting, kind, start, end, piece }) {
    this.mustConnect(); const args = { meeting, kind, start }; if (Number.isInteger(end)) args.end = end;
    if (piece === true) args.piece = true; return this.bridge.command('media.open', args, { timeoutMs: this.mediaTimeoutMs });
  }
  async mediaRead(media, offset, length) {
    this.mustConnect(); return this.bridge.command('media.read', { media, offset, length }, { timeoutMs: this.mediaTimeoutMs });
  }
  change(id, kind, fn) { const before = this.revOf(id); const out = fn(); if (out) this.note({ meeting: id, kind }, before); return out; }
  setSpeaker(id, speakerId, value, from = 'user') {
    const s = this.store.meeting(id)?.speakers.find((x) => x.id === speakerId);
    if (s && s.you && value !== null) throw new VoiceError('bad_request', "The user's own voice takes no name.");
    if (!this.change(id, 'names', () => this.store.setName(id, speakerId, value === null ? null : { ...value, from: from === 'agent' ? 'agent' : 'user' }))) throw new VoiceError('not_found', 'No such meeting or speaker.');
    return this.speakers(id);
  }
  saveNotes(id, text, rev) {
    const before = this.revOf(id); const out = this.store.saveNotes(id, text, rev);
    if (!out) throw new VoiceError('not_found', 'No such meeting.');
    if (!out.conflict && !out.tooLong) this.note({ meeting: id, kind: 'notes' }, before); return out;
  }
  resolveNotes(id, action) {
    if (action !== 'use' && action !== 'dismiss') throw new VoiceError('bad_request', 'Use or dismiss the other notes.');
    const before = this.revOf(id); const out = this.store.resolveNotes(id, action);
    if (!out) throw new VoiceError('not_found', 'No such meeting or no other notes.');
    this.note({ meeting: id, kind: 'notes' }, before); return out;
  }
  correct(id, passageId, text) {
    const hid = this.store.hidesPieces(id, passageId); // A correction over pieces a split cut changes which rows show: the renderer refetches.
    if (!this.change(id, 'passage', () => this.store.correct(id, passageId, text))) throw new VoiceError('not_found', 'No such meeting or passage.');
    if (hid || this.store.hidesPieces(id, passageId)) this.note({ meeting: id, kind: 'micView' }, this.revOf(id));
    const d = this.deltas.get(id); if (d) d.passages.add(passageId);
    return true;
  }
  setEvent(id, eventId) {
    if (!this.change(id, 'meeting', () => this.store.setEvent(id, eventId))) throw new VoiceError('not_found', 'No such meeting.');
    this.autoName(id); return this.speakers(id);
  }
  speakers(id) {
    const full = this.store.meeting(id); if (!full) return [];
    const { suggestions } = suggest(full.speakers, this.calendarEvent(full.meeting.eventId)); const others = full.speakers.filter((s) => !s.you).length;
    return [...full.speakers].sort(compareSpeakers).map((s) => ({ ...speakerView(s, others), suggestions: suggestions[s.id] || [] }));
  }
  micState(id) {
    const full = this.store.meeting(id); if (!full) return null;
    const job = this.splits.get(id) || null; const state = job ? job.state : full.mic.voices !== null ? 'done' : 'none';
    return { ...full.mic, state, at: job && job.at, end: job && job.end, stage: job?.stage || null, code: job?.code || null, reason: job?.reason || null };
  }
  trackChanged(id, kind, jobs, job) {
    if (job) jobs.set(id, job); else jobs.delete(id);
    this.note({ meeting: id, kind }, this.revOf(id));
  }
  splitChanged(id, job) { this.trackChanged(id, 'mic', this.splits, job); }
  // confirm: only the result of a split Rukoo saw, so the user's join stays. One mic split at a time: a cut-short mic labelling ends here.
  splitMic(id, { confirm = false } = {}) {
    this.requireMeeting(id); const running = this.splits.get(id); if (running && running.state === 'running') return this.micState(id);
    this.mustConnect();
    this.unfinished.delete(`${id}:mic`); this.splitChanged(id, { state: 'running', at: 0, end: 0, stage: null });
    (async () => {
      for (;;) {
        const link = this.welcomes;
        const r = checkSplit(await this.bridge.command('speakers.split', { meeting: id, track: 'mic' }));
        if (this.closed) return;
        if (r.state === 'done') {
          this.change(id, 'micView', () => this.store.setSplit(id, r.voices, { keepJoined: confirm, engine: r.engine, model: r.model, generation: r.generation }));
          return this.splitChanged(id, null);
        }
        this.splitChanged(id, r); await delay(SPLIT_POLL_MS); if (this.closed) return;
        // A Voice that started again lost the split: with a cloud service the user's Try again decides, not another upload.
        if (this.welcomes !== link && this.cloudDiarizer()) throw new VoiceError('offline', 'Rukoo Voice started again.');
      }
    })().catch((err) => {
      if (this.closed) return;
      const job = jobError(err);
      this.log('voice', `speakers.split for ${id} stopped: ${job.code}${job.reason ? ` (${job.reason})` : ''}`); this.splitChanged(id, job);
    });
    return this.micState(id);
  }
  callState(id) {
    const full = this.store.meeting(id); if (!full) return null;
    const job = this.diarizes.get(id) || null; const c = full.call; const state = job ? job.state : c.voices !== null ? 'done' : 'none';
    return { state, at: job && job.at, end: job && job.end, stage: job?.stage || null, voices: c.voices, engine: c.engine, model: c.model, code: job?.code || null, reason: job?.reason || null };
  }
  callChanged(id, job) { this.trackChanged(id, 'call', this.diarizes, job); }
  // A cloud run costs money: after a drop, asking again first asks speakers.status (never starts a run); a welcome (auto) leaves an error.
  diarize(id, track, { force = false, auto = false } = {}) {
    this.requireMeeting(id); if (!DIARIZE_TRACKS.includes(track)) throw new VoiceError('bad_request', 'Choose the call or the microphone.');
    const mic = track === 'mic'; const jobs = mic ? this.splits : this.diarizes;
    const state = () => (mic ? this.micState(id) : this.callState(id));
    const changed = (job) => (mic ? this.splitChanged(id, job) : this.callChanged(id, job));
    const was = jobs.get(id) || null; if (was && was.state === 'running') return state();
    this.mustConnect();
    if (!this.store.status().diarization) { changed({ state: 'error', code: 'unknown_command', reason: null }); return state(); }
    const key = `${id}:${track}`; const resumed = this.unfinished.get(key) || null;
    const run = resumed || { id, track, force: force === true, started: false, ...this.labelMark(id, track) };
    this.unfinished.set(key, run); changed({ state: 'running', at: 0, end: 0, stage: null });
    const finish = (r) => {
      this.unfinished.delete(key); const result = { engine: r.engine, model: r.model, generation: r.generation };
      if (mic) this.change(id, 'micView', () => this.store.setSplit(id, r.voices, { keepJoined: false, ...result }));
      else this.change(id, 'call', () => this.store.setCallDiarized(id, { voices: r.voices, ...result }));
      changed(null);
    };
    const leave = (keep = false) => {
      if (!keep) this.unfinished.delete(key); changed(was && TRANSIENT.has(was.code) ? was : { state: 'error', code: 'offline', reason: null });
    };
    const ended = () => { this.unfinished.delete(key); changed({ state: 'error', code: 'failed', reason: null }); };
    (async () => {
      let command = resumed ? 'speakers.status' : 'speakers.diarize';
      let args = { meeting: id, track, ...(!resumed && run.force ? { force: true } : {}) };
      let probe = false; let attached = false; let unattended = auto; let link = this.welcomes;
      for (let first = true; ; first = false) {
        if (!first) {
          await delay(SPLIT_POLL_MS); if (this.closed) return;
          // The connection came back while this waited: Voice may have lost the run, so ask how it stands.
          if (this.welcomes !== link) { command = 'speakers.status'; args = { meeting: id, track }; probe = attached = false; unattended = true; }
        }
        link = this.welcomes; let r;
        try {
          const reply = await this.bridge.command(command, args);
          r = command === 'speakers.status' ? checkDiarizeStatus(reply) : checkDiarize(reply);
        } catch (err) {
          if (command !== 'speakers.status' || !err || err.code !== 'unknown_command' || this.closed) throw err;
          if (unattended && this.cloudDiarizer()) return leave(true);
          command = 'speakers.diarize'; args = { meeting: id, track }; probe = !run.started; continue;
        }
        if (this.closed) return;
        if (r.state === 'running') {
          run.started = true; probe = false; if (command === 'speakers.status') attached = true;
          changed(r); args = { meeting: id, track }; continue;
        }
        if (r.state === 'none') {
          if (attached) return ended();
          if (unattended) return leave();
          Object.assign(run, { force: run.force || force === true, started: false, beforeEvents: this.trackEvents(id, track) });
          command = 'speakers.diarize'; args = { meeting: id, track, ...(run.force ? { force: true } : {}) }; continue;
        }
        if ((command === 'speakers.diarize' && !probe) || this.isRunResult(run, r)) return finish(r);
        if (attached) return ended(); // The result the track had before.
        if (unattended) return leave();
        Object.assign(run, { started: false, beforeEvents: this.trackEvents(id, track) });
        command = 'speakers.diarize'; args = { meeting: id, track, force: true }; probe = false;
      }
    })().catch((err) => {
      if (this.closed) return;
      const job = jobError(err); if (!TRANSIENT.has(job.code)) this.unfinished.delete(key);
      this.log('voice', `speakers.diarize of the ${track} for ${id} stopped: ${job.code}${job.reason ? ` (${job.reason})` : ''}`); changed(job);
    });
    return state();
  }
  labelMark(id, track) {
    const l = this.store.labelling(id, track); const prior = Boolean(l && l.voices !== null);
    return { hadPrior: prior, beforeGeneration: prior ? l.generation : null, beforeEngine: prior ? l.engine : null, beforeModel: prior ? l.model : null, beforeEvents: this.trackEvents(id, track) };
  }
  trackEvents(id, track) { return this.runEvents.get(`${id}:${track}`) || 0; }
  isRunResult(run, r) {
    if (!run.force || !run.hadPrior) return true;
    // Voice counts the track's completed labellings: another generation is a new result, also one that changed no voice.
    if (r.generation !== null && run.beforeGeneration !== null) return r.generation !== run.beforeGeneration;
    if (run.started) return true; if (this.trackEvents(run.id, run.track) !== run.beforeEvents) return true;
    return (run.beforeEngine !== null || run.beforeModel !== null) && (r.engine !== run.beforeEngine || r.model !== run.beforeModel);
  }
  cloudDiarizer() {
    const dz = this.store.status().diarization; const provider = dz && typeof dz.provider === 'string' ? dz.provider.trim().toLowerCase() : '';
    return Boolean(provider) && !LOCAL_DIARIZERS.has(provider);
  }
  // After a reconnect a labelling the connection cut short asks how it went, without a second upload.
  resumeDiarizes() {
    for (const [jobs, changed] of [[this.diarizes, (id) => this.callChanged(id, null)], [this.splits, (id) => this.splitChanged(id, null)]]) {
      for (const [id, job] of [...jobs]) if (job.state === 'error' && ((job.code === 'not_available' && job.reason === 'audio') || job.code === 'unknown_command')) changed(id);
    }
    if (!this.store.status().diarization) return;
    for (const run of [...this.unfinished.values()]) {
      const job = (run.track === 'mic' ? this.splits : this.diarizes).get(run.id);
      if (!job || job.state !== 'error' || !TRANSIENT.has(job.code)) continue;
      try { this.diarize(run.id, run.track, { auto: true }); } catch (_) { this.unfinished.delete(`${run.id}:${run.track}`); }
    }
  }
  // A split Rukoo never heard finish: asking again makes Voice send what is missing and answer done.
  finishSplit(id, full) {
    const job = this.splits.get(id); if (!full.mic.split || full.mic.voices !== null || (job && job.state === 'running') || !this.connected) return;
    if (!['done', 'failed'].includes(full.meeting.state) || full.meeting.removed) return;
    try { this.splitMic(id, { confirm: true }); } catch (_) {}
  }
  setYou(id, speakerId) {
    if (!this.change(id, 'micView', () => this.store.setYou(id, speakerId))) throw new VoiceError('not_found', 'No such meeting or voice at the microphone.');
    return this.micState(id);
  }
  joinMic(id, joined) {
    if (!this.change(id, 'micView', () => this.store.setJoined(id, joined))) throw new VoiceError('not_found', 'No such meeting.');
    return this.micState(id);
  }
  async audioClip(id, start, end, piece = false) {
    this.requireMeeting(id);
    if (!count(start) || !count(end) || end <= start || end - start > AUDIO_CLIP_MAX_MS) throw new VoiceError('bad_request', 'A clip is 30 s at most.');
    this.mustConnect(); const until = this.now() + AUDIO_PREPARE_MS; let r;
    for (let wait = 250; ; wait = Math.min(1000, wait * 2)) {
      const opened = validateMediaOpen(await this.mediaOpen({ meeting: id, kind: 'audio', start, end, piece }));
      if (!opened.ok) throw badReply('a media file');
      r = opened.result; if (r.ready) break;
      if (this.now() > until) throw new VoiceError('timeout', 'Rukoo Voice took too long to prepare the clip.'); await delay(wait);
    }
    if (r.type !== 'audio/wav' || !count(r.size) || r.size > AUDIO_CLIP_BYTES_MAX) throw badReply('a clip');
    const parts = []; let offset = 0;
    while (offset < r.size) {
      const piece = await this.mediaRead(r.media, offset, Math.min(MEDIA_READ_MAX, r.size - offset));
      const data = piece && typeof piece.data === 'string' ? Buffer.from(piece.data, 'base64') : null;
      if (!data || piece.offset !== offset) throw badReply('a piece of a clip'); if (!data.length) break;
      parts.push(data); offset += data.length;
    }
    const stop = r.end > start && r.end <= end ? r.end : end; const more = piece && r.more && stop < end;
    return { type: 'audio/wav', data: Buffer.concat(parts).toString('base64'), start: r.start, end: stop, more };
  }
  // The calendar events this meeting can be: the person picks one, Rukoo never does.
  async events(id) {
    const e = this.store.entry(id); if (!e || !this.calendars || !Number.isFinite(e.startedAt)) return { events: [], failed: [] };
    const { events, failed } = await this.calendars.read({ start: e.startedAt - WINDOW_MS, end: e.startedAt + WINDOW_MS });
    return {
      events: candidateEvents(events, e.startedAt).map((x) => ({ id: x.id, title: x.title || '', start: x.start, end: x.end, accountId: x.accountId || null, video: Boolean(x.meeting), attendees: Array.isArray(x.attendees) ? x.attendees.length : 0 })),
      failed: (failed || []).map((f) => ({ accountId: f.accountId, email: f.email, code: f.code }))
    };
  }
  calendarEvent(eventId) {
    if (!eventId || !this.calendars || typeof this.calendars.event !== 'function') return null;
    try { return this.calendars.event(eventId); } catch (_) { return null; }
  }
  eventSummary(eventId) {
    const e = this.calendarEvent(eventId);
    return e ? { id: e.id, title: e.title || '', start: e.start, end: e.end, video: Boolean(e.meeting) } : eventId ? { id: eventId, missing: true } : null;
  }
  autoName(id) {
    const full = this.store.meeting(id); if (!full || !full.meeting.eventId) return;
    const { auto } = suggest(full.speakers, this.calendarEvent(full.meeting.eventId));
    for (const [speakerId, person] of Object.entries(auto)) {
      const s = full.speakers.find((x) => x.id === speakerId);
      if (s && !s.name) this.change(id, 'names', () => this.store.setName(id, speakerId, { name: person.name, address: person.address, from: 'auto' }));
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true; clearTimeout(this.rollingRelease); clearTimeout(this.deltaTimer); clearTimeout(this.protectRetry); clearTimeout(this.dataTimer);
    this.deltaTimer = this.protectRetry = this.dataTimer = null;
    for (const timers of this.holds.values()) for (const timer of timers) clearTimeout(timer);
    this.holds.clear(); this.screenHolds.clear(); this.bridge.close(); this.store.close();
  }
}
module.exports = { VoiceService, VoiceError, bridgePathHere, summary };
