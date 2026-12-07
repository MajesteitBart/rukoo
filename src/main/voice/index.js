'use strict';

// Rukoo's side of Rukoo Voice: the bridge to Voice, the store of what Rukoo keeps, and the API main.js and the agent's
// tools call. main.js makes one VoiceService after the calendars and hands it to the agent hub as deps.voice.
//
// Voice keeps recording when Rukoo quits, so close() never stops a meeting.
//
// Hiding Rukoo from screen capture fails closed: while Rukoo believes a meeting records, protect(true) holds, also
// when the socket drops, until Voice says the meeting ended or the user turns the setting off. A start from Rukoo
// protects first and waits for the next desktop composition before it asks Voice to start, because protection lags
// one composition behind setContentProtection. A meeting Voice starts itself says meeting.starting before Voice
// captures the screen: Rukoo protects the same way, waits, and answers meeting.protected (voice/PROTOCOL.md). From
// that event on the meeting records as far as Rukoo knows, as after a start from Rukoo, so a connection that drops
// before Voice's status arrives keeps the windows hidden.
//
// On a Mac, content protection doesn't keep Rukoo out of a ScreenCaptureKit recording. There Voice's screen process
// leaves Rukoo's process out, from the hello's pid, unless Rukoo says it wants its windows in: hideWindows in the
// hello, and windows.hide after each welcome and whenever the user changes the setting. A Voice from before
// windows.hide answers unknown_command and always leaves Rukoo out; alwaysHidden in state() says so. A Voice that knows
// it says in its status which Rukoo its screen recording keeps in, as the screen process confirmed (inRecording), and
// whether a screen process an older Voice started can't keep Rukoo in (meetingHidden).

const path = require('path');
const { EventEmitter } = require('events');
const { VoiceStore } = require('./store');
const { VoiceBridge, VoiceError } = require('./bridge');
const { isMeetingId, TITLE_MAX, LABEL_MAX, SCREENS, MEDIA_READ_MAX, RUKOO_MESSAGE_MAX, validateMediaOpen, validateSplitResult } = require('./protocol');
const { candidateEvents, suggest, compareSpeakers, WINDOW_MS } = require('./speakers');
const { bridgePathHere } = require('./paths');

const PROTECT_DELAY_MS = 100;
// How often Rukoo tries again to hide or show its windows after a window didn't take it.
const PROTECT_RETRY_MS = 1000;
const EMIT_MS = 150;
const EVENT_ID_MAX = 4000;
// How long a meeting.starting keeps the windows hidden by itself, besides the status it sets: until the meeting's
// state arrives, or this long.
const STARTING_HOLD_MS = 10000;
// meeting.protected answers quickly or not at all: Voice stops waiting for it after 500 ms.
const PROTECTED_TIMEOUT_MS = 2000;
const SCREEN_STATES = ['off', 'starting', 'recording', 'paused', 'locked', 'stopped'];
const ENDED_STATES = ['processing', 'done', 'failed'];
const MONITOR_MAX = 64;
const MONITOR_NAME_MAX = 200;
const CLIP_PATH_MAX = 4096;
// media.open and media.read: the bridge's own 10 s, kept as an option of its own so tests can shorten it. Either can
// wait behind another command Voice runs on the same connection, such as a clip.get of up to 4 s.
const MEDIA_TIMEOUT_MS = 10000;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// At most max characters, counted as the protocol counts them (code points), and never half of one. Voice can't read
// a lone surrogate, so a command that carries one gets no answer at all. A cut in UTF-16 units before this one can
// leave half an emoji at the end: that half goes.
function clipChars(s, max) {
  return Array.from(s.replace(/[\uD800-\uDBFF]$/, '').toWellFormed())
    .slice(0, max)
    .join('');
}

// What the meeting list and a delta say about a meeting.
function summary(e, now = Date.now()) {
  const end = e.endedAt || (e.state === 'recording' || e.state === 'paused' ? now : null);
  return {
    id: e.id,
    title: e.title,
    startedAt: e.startedAt,
    endedAt: e.endedAt,
    state: e.state,
    reason: e.reason,
    tracks: e.tracks,
    screen: e.screen,
    initialScreen: e.initialScreen ?? e.screen,
    startedBy: e.startedBy,
    eventId: e.eventId,
    removed: e.removed,
    media: e.media || null,
    duration: e.startedAt && end ? Math.max(0, end - e.startedAt) : null,
    rev: e.rev
  };
}

// others: how many voices the meeting has besides the user's. A name Rukoo filled in for a 1:1 is a guess once a
// second voice turns up, so the People card asks the user to check it (autoCheck) rather than dropping a probably
// right name. letter: a voice at the user's microphone after a split, A, B, … (store.js micView).
function speakerView(s, others = 1) {
  return { id: s.id, track: s.track, label: s.label, name: s.name, address: s.address, from: s.from, you: s.you === true, letter: s.letter || null, autoCheck: s.from === 'auto' && others > 1 };
}

// speakers.split polls: Voice wants at most one command a second (voice/PROTOCOL.md).
const SPLIT_POLL_MS = 1000;
// A clip in the People card's player: a few seconds of one voice, at most this long.
const AUDIO_CLIP_MAX_MS = 30000;
// A clip's WAV: 16 kHz mono 16-bit with its 44-byte header, plus room.
const AUDIO_CLIP_BYTES_MAX = Math.ceil((AUDIO_CLIP_MAX_MS / 1000) * 32000) + 4096;
// How long Rukoo waits for Voice to prepare a clip, for instance while it fetches the audio back from the bucket.
const AUDIO_PREPARE_MS = 30000;
// Why Voice can't split or label voices (not_available's reason): its speaker model, runtime or processor support is
// missing, the audio is gone, or the service its Settings chose lacks an API key, the user's consent to send it audio,
// or settings that work.
const SPLIT_REASONS = new Set(['cpu', 'runtime', 'model', 'audio', 'key', 'consent', 'config']);
// The tracks speakers.diarize labels.
const DIARIZE_TRACKS = ['call', 'mic'];
// An engine or model name in speakers.diarize's answer, at most this long.
const LABEL_NAME_MAX = 128;
// Opening the meetings asks Voice to look for meetings from the other computers at most this often.
const PULL_EVERY_MS = 60000;
// What Rukoo owns of a meeting goes to Voice this long after the last change, so typing sends one document.
const DATA_AFTER_MS = 1500;
// A document Voice couldn't take goes again this much later.
const DATA_RETRY_MS = 30000;

// A running answer as the People card follows it: {state: 'running', at, end, stage}. stage: where a cloud labelling
// stands (uploading, queued, running), or null when Voice measures its progress in at and end, as Nemotron does.
const runningJob = (res) => ({ state: 'running', at: res.at, end: Math.max(res.at, res.end), stage: res.stage || null });

const count = (v) => Number.isInteger(v) && v >= 0;
const badReply = (what) => new VoiceError('failed', `Rukoo Voice sent ${what} Rukoo can't read.`);
const labelName = (v) => (typeof v === 'string' && v.trim() ? Array.from(v.trim()).slice(0, LABEL_NAME_MAX).join('') : null);

// A speakers.split, speakers.diarize or speakers.status answer, checked: {state: 'running', at, end, stage}, {state:
// 'done', voices, engine, model, generation} with null for what Voice left out, or {state: 'none'}, which only
// speakers.status may answer (none: true).
function checkLabelling(r, what, { none = false } = {}) {
  const checked = validateSplitResult(r);
  if (!checked.ok || (checked.result.state === 'none' && !none)) throw badReply(what);
  const res = checked.result;
  if (res.state === 'none') return { state: 'none' };
  if (res.state === 'running') return runningJob(res);
  return { state: 'done', voices: res.voices, engine: labelName(res.engine), model: labelName(res.model), generation: res.generation || null };
}
// speakers.split's answer: running or done.
const checkSplit = (r) => checkLabelling(r, 'a split');
// speakers.diarize's answer: running or done.
const checkDiarize = (r) => checkLabelling(r, 'a speaker labelling');
// speakers.status's answer: running, done or none.
const checkDiarizeStatus = (r) => checkLabelling(r, 'a speaker labelling', { none: true });

// A labelling that stopped because the connection dropped or Voice didn't answer in time: Voice may still be running
// it, or have finished it meanwhile.
const TRANSIENT = new Set(['offline', 'timeout']);
// The events a labelling sends before its done (voice/PROTOCOL.md): Rukoo counts them by meeting and track to tell a
// run Voice did from a stored result it only answered with, when Voice names no generation.
const RUN_EVENTS = new Set(['speaker', 'speaker.removed', 'passage', 'passage.removed']);
// The speaker labelling services that run on this computer, as the People card names them (src/renderer/meeting.js).
// Any other uploads the meeting's audio and costs money.
const LOCAL_DIARIZERS = new Set(['nemotron', 'sortformer']);

// Why a split or labelling stopped, for the People card: {state: 'error', code, reason}.
function jobError(err) {
  const code = (err && err.code) || 'failed';
  return { state: 'error', code, reason: err && SPLIT_REASONS.has(err.reason) ? err.reason : null };
}

// clip.get's answer, checked (voice/PROTOCOL.md "Commands"): each clip an MP4 file on this computer.
function checkClips(result) {
  if (!result || !Array.isArray(result.clips)) throw badReply('a clip list');
  return {
    clips: result.clips.map((c) => {
      const ok =
        c && typeof c.path === 'string' && c.path.length <= CLIP_PATH_MAX && path.isAbsolute(c.path) && /\.mp4$/i.test(c.path) && count(c.start) && count(c.end) && c.end >= c.start && count(c.width) && count(c.height) && count(c.bytes);
      if (!ok) throw badReply('a clip');
      return { path: c.path, start: c.start, end: c.end, width: c.width, height: c.height, bytes: c.bytes };
    })
  };
}

// screen.get's answer, checked: the screen recording and the monitors it can move to, left to right.
function checkScreen(result) {
  const r = result || {};
  const monitorId = (v) => typeof v === 'string' && v.length > 0 && Array.from(v).length <= MONITOR_MAX;
  if (!SCREENS.includes(r.screen) || !SCREEN_STATES.includes(r.state) || typeof r.video !== 'boolean' || typeof r.frames !== 'boolean' || !(r.monitor === null || monitorId(r.monitor)) || !Array.isArray(r.monitors)) {
    throw badReply('a screen recording');
  }
  const monitors = r.monitors.map((m) => {
    if (!m || !monitorId(m.id) || typeof m.name !== 'string' || !count(m.width) || !count(m.height) || typeof m.primary !== 'boolean') throw badReply('a monitor');
    return { id: m.id, name: Array.from(m.name).slice(0, MONITOR_NAME_MAX).join(''), width: m.width, height: m.height, primary: m.primary };
  });
  return { screen: r.screen, state: r.state, video: r.video, frames: r.frames, monitor: r.monitor, monitors };
}

class VoiceService extends EventEmitter {
  // discovery: the discovery file (paths.bridgePathHere), or null for a profile that never looks for Voice.
  // hide(): whether the user wants Rukoo hidden from screen capture during a meeting. protect(on): hides or shows
  // every window, and returns false or throws when a window didn't take it. calendars, engine: for the linked event
  // and the names of its guests. mediaTimeoutMs: how long media.open and media.read may take, shorter in tests.
  constructor({ dataDir, discovery = null, appVersion = '', hide = () => true, protect = () => {}, calendars = null, WebSocket, bridge = {}, protectDelayMs = PROTECT_DELAY_MS, protectRetryMs = PROTECT_RETRY_MS, startingHoldMs = STARTING_HOLD_MS, emitMs = EMIT_MS, mediaTimeoutMs = MEDIA_TIMEOUT_MS, dataAfterMs = DATA_AFTER_MS, now = Date.now, log = () => {}, deviceName } = {}) {
    super();
    this.store = new VoiceStore({ dataDir, now, log, ...(deviceName === undefined ? {} : { deviceName }) });
    // A change the user made to a meeting goes to Voice, which keeps it in the user's bucket for their other computers.
    this.store.onOwnChange = () => this.dataSoon();
    this.dataAfterMs = dataAfterMs;
    this.dataTimer = null;
    // An older Voice doesn't take documents: Rukoo stops sending until the next connection.
    this.dataRefused = false;
    // A meeting file found damaged when a meeting is read: Voice sends the meeting again while it is connected.
    this.store.onDamaged = () => this.recoverDamaged();
    this.bridge = new VoiceBridge({ file: discovery, clientVersion: appVersion, cursor: () => this.store.cursor(), hideWindows: () => this.hide(), WebSocket, log, ...bridge });
    this.hide = hide;
    this.protect = protect;
    this.calendars = calendars;
    this.protectDelayMs = protectDelayMs;
    this.protectRetryMs = protectRetryMs;
    this.protectRetry = null;
    this.startingHoldMs = startingHoldMs;
    this.emitMs = emitMs;
    this.mediaTimeoutMs = mediaTimeoutMs;
    this.now = now;
    this.log = log;
    this.starting = 0;
    // The meeting.starting holds still counting in starting, by meeting id: their timers. heldOver: how many of them
    // ran out of time while the connection was down, and still count until the next welcome.
    this.holds = new Map();
    this.screenHolds = new Set();
    this.heldOver = 0;
    // The screen the last start from Rukoo asked for, until Voice's meeting.started says what it records.
    this.startScreen = null;
    this.screenKnown = new Map();
    this.screenUncertain = null;
    this.screenGeneration = 0;
    // clip.get goes one at a time on a connection (voice/PROTOCOL.md): Voice runs a connection's commands in turn, and
    // a cut can take 4 s, so a second one in the queue would hold up the heartbeat behind both.
    this.clipChain = null;
    this.protectedNow = null;
    this.lastRecording = null;
    this.deltas = new Map();
    this.pieceVersions = new Map();
    this.deltaTimer = null;
    // The meetings whose meeting.get is on its way, each with the events for it applied meanwhile (refetch()).
    this.waiting = new Set();
    // The microphone splits Rukoo follows, by meeting (splitMic): {state: 'running', at, end} or {state: 'error', code,
    // reason}. A finished split lives in the store.
    this.splits = new Map();
    // The labellings of the call's voices Rukoo follows, by meeting (diarize): the same shapes. A finished one lives in
    // the store. A labelling of the microphone counts as a split.
    this.diarizes = new Map();
    // The labellings (diarize) whose connection dropped or timed out before their done, by `${meeting}:${track}`, so
    // asking again follows the run Voice may still do instead of paying for a second one: {force, started, hadPrior,
    // beforeGeneration, beforeEngine, beforeModel, beforeEvents}. force: the first command carried it. started: Voice
    // answered running. hadPrior: the track had a result before. The before fields: that result's generation, engine
    // and model, and the track's run events (runEvents) when the forced command went.
    this.unfinished = new Map();
    // How many speaker and passage events changed each track while Rukoo ran, by `${meeting}:${track}`.
    this.runEvents = new Map();
    // How many welcomes came: a poll that sees it move knows the connection dropped and came back while it waited.
    this.welcomes = 0;
    // The connected Voice leaves Rukoo out of its screen recordings whatever the setting says: a Mac Voice that
    // answered windows.hide with unknown_command.
    this.alwaysHidden = false;
    // rukooWindows from Voice's newest status ({ shown, canShow }), or null when it sent none.
    this.windows = null;
    this.closed = false;
  }

  init() {
    this.store.load();
    this.lastRecording = this.store.status().recording;
    this.bridge.on('state', () => this.emit('state', this.state()));
    // A new connection has nothing in flight: its clips don't wait for the old one's.
    this.bridge.on('closed', () => {
      this.clipChain = null;
    });
    this.bridge.on('welcome', (msg) => this.onWelcome(msg));
    this.bridge.on('event', (ev) => this.onEvent(ev));
    this.bridge.on('status', (status) => {
      const windows = this.setWindows(status);
      if (this.store.setStatus(status)) this.statusChanged();
      else if (windows) this.emit('state', this.state());
    });
    // The last thing Rukoo heard may be that a meeting records: protect before any window shows.
    this.refreshProtection();
    this.bridge.start();
    return this;
  }

  // ---------- state ----------

  state() {
    const s = this.bridge.state();
    const status = this.store.status();
    // What a connected Mac Voice says its screen recording does with this Rukoo's windows. null when it says nothing.
    const windows = s.status === 'connected' && this.bridge.platform === 'darwin' ? this.windows : null;
    return {
      status: s.status,
      reason: s.reason,
      voiceVersion: s.voiceVersion,
      protocol: s.protocol,
      older: s.older,
      recording: status.recording,
      dictating: status.dictating,
      screenDefault: status.screenDefault,
      // The speaker labelling Voice's Settings chose, {provider, model, ready}, or null from an older Voice.
      diarization: status.diarization,
      alwaysHidden: s.status === 'connected' && this.alwaysHidden,
      inRecording: windows ? windows.shown.includes(this.bridge.pid) : null,
      meetingHidden: Boolean(windows && windows.canShow === false),
      // The switch, and whether a meeting may record the screen now: with inRecording, the header and Settings
      // tell a confirmed state from one Voice is still applying.
      wantHidden: Boolean(this.hide()),
      recordsScreen: this.screenRecording()
    };
  }

  // Keeps rukooWindows from a status of Voice. Returns whether it changed.
  setWindows(status) {
    const w = status && status.rukooWindows;
    const next = w && Array.isArray(w.shown) ? { shown: [...w.shown], canShow: w.canShow !== false } : null;
    if (JSON.stringify(next) === JSON.stringify(this.windows)) return false;
    this.windows = next;
    return true;
  }

  recording() {
    return this.store.status().recording;
  }

  // Whether Voice may record the screen now, as far as Rukoo knows: main holds back notifications then, so they stay
  // out of the frames. Also while a start is on its way. Only a mode known for the recording meeting lets them show:
  // what its meeting.started says, or before that the screen a start from Rukoo asked for. Voice's default doesn't
  // count, because the meeting may have started with another one, as when Rukoo connects to a meeting it has no
  // meeting.started for yet. Not after a dropped mark on the screen track, which says the screen recording stopped
  // for good.
  screenRecording() {
    if (this.starting > 0) return true;
    const id = this.recording();
    if (!id) return false;
    // Another connected Rukoo can enable capture while this connection is down.
    if (!this.connected || this.screenUncertain === id) return true;
    if (this.screenKnown.has(id)) return this.screenKnown.get(id) !== 'off';
    const e = this.store.entry(id);
    if (e && e.startedAt !== null) return e.screen !== 'off' && !this.store.screenDropped(id);
    const asked = this.startScreen && this.startScreen.id === id ? this.startScreen.screen : null;
    return asked !== 'off';
  }

  get connected() {
    return this.bridge.connected;
  }

  shouldProtect() {
    return Boolean(this.hide()) && (Boolean(this.recording()) || this.starting > 0);
  }

  // main calls it when the user changes the setting: the windows follow at once, and on a Mac Voice hears it too, so a
  // meeting that records the screen leaves Rukoo out or keeps it in from now on.
  hideChanged() {
    this.refreshProtection();
    this.sendWindowsHide();
  }

  // Tells a Mac Voice whether the user wants Rukoo's windows out of its screen recording. Elsewhere Voice can't leave
  // a process out, so Rukoo says nothing. After a welcome it also finds out whether Voice can keep Rukoo in at all.
  sendWindowsHide() {
    if (this.bridge.platform !== 'darwin' || !this.connected) return;
    const hide = Boolean(this.hide());
    this.bridge
      .command('windows.hide', { hide })
      .then(() => this.setAlwaysHidden(false))
      .catch((err) => {
        if (err.code === 'unknown_command') this.setAlwaysHidden(true);
        else this.log('voice', `windows.hide failed: ${err.message}`);
      });
  }

  setAlwaysHidden(on) {
    if (this.alwaysHidden === on) return;
    this.alwaysHidden = on;
    this.emit('state', this.state());
  }

  // Also for main when the user changes the setting. Returns whether the windows are as they should be. protect(on)
  // fails by throwing or by returning false when a window didn't take it: then Rukoo doesn't know what the windows
  // show, confirms nothing to Voice, and tries again every protectRetryMs until it works.
  refreshProtection() {
    clearTimeout(this.protectRetry);
    this.protectRetry = null;
    const on = this.shouldProtect();
    if (on === this.protectedNow) return true;
    let ok = false;
    try {
      ok = this.protect(on) !== false;
      if (!ok) this.log('voice', `${on ? 'hiding' : 'showing'} the windows failed`);
    } catch (err) {
      this.log('voice', `protecting the windows failed: ${err.message}`);
    }
    if (ok) {
      this.protectedNow = on;
      return true;
    }
    this.protectedNow = null;
    if (!this.closed) {
      this.protectRetry = setTimeout(() => {
        this.protectRetry = null;
        // main reports the windows hidden only once they are.
        if (this.refreshProtection()) this.emit('state', this.state());
      }, this.protectRetryMs);
      if (this.protectRetry.unref) this.protectRetry.unref();
    }
    return false;
  }

  statusChanged() {
    const recording = this.recording();
    if (recording !== this.lastRecording) {
      this.lastRecording = recording;
      this.emit('recording', recording);
    }
    this.refreshProtection();
    this.emit('state', this.state());
  }

  // ---------- from Voice ----------

  onWelcome(msg) {
    this.welcomes += 1;
    this.clipChain = null;
    // A new connection, maybe to another Voice: what it does with Rukoo's windows comes from its answer and its status.
    this.alwaysHidden = false;
    this.setWindows(msg.status);
    this.sendWindowsHide();
    const { reset, gap } = this.store.welcome(msg);
    this.screenKnown.clear();
    const id = this.recording();
    this.screenUncertain = msg.protocol >= 2 ? id : null;
    if (id && msg.protocol >= 2) {
      const generation = ++this.screenGeneration;
      this.screenInfo(id).then((info) => {
        if (this.recording() === id && generation === this.screenGeneration) this.screenKnown.set(id, info.screen);
        if (generation === this.screenGeneration && this.screenUncertain === id) this.screenUncertain = null;
        this.statusChanged();
      }).catch((err) => {
        if (generation === this.screenGeneration && ['not_found', 'not_recording', 'not_available'].includes(err.code) && this.screenUncertain === id) this.screenUncertain = null;
      });
    }
    this.statusChanged();
    this.endHeldOver();
    this.dataRefused = false;
    this.dataSoon(0);
    this.resumeDiarizes();
    if (reset) this.emit('meeting', { kind: 'list' });
    // Voice already deleted events Rukoo missed: ask for every meeting Rukoo has. A done meeting can't change, but
    // Voice may have deleted it meanwhile, and its meeting.removed may be among the events Rukoo missed.
    if (gap || this.store.damaged.size) this.refetch(gap).catch(() => {});
  }

  // One refetch of the damaged meetings at a time. Damage found while one runs is fetched when it ends. It starts on
  // the next turn, so the read that found the damage finishes first.
  recoverDamaged() {
    if (!this.connected || !this.store.damaged.size) return;
    if (this.recovering) {
      this.recoverAgain = true;
      return;
    }
    this.recovering = true;
    setImmediate(() => {
      this.refetch(false)
        .catch(() => {})
        .finally(() => {
          this.recovering = false;
          if (this.recoverAgain) {
            this.recoverAgain = false;
            this.recoverDamaged();
          }
        });
    });
  }

  async refetch(gap) {
    const ids = new Set(this.store.damaged);
    if (gap) for (const e of this.store.list()) if (!e.removed) ids.add(e.id);
    for (const id of ids) {
      if (!this.connected) return;
      const before = this.revOf(id);
      // The meeting's events that arrive before the answer: those past its head are newer than the snapshot.
      const waiting = { id, events: [] };
      this.waiting.add(waiting);
      try {
        const snap = await this.bridge.command('meeting.get', { meeting: id });
        const change = this.store.applySnapshot(id, snap, waiting.events);
        if (change) this.note(change, before);
      } catch (err) {
        // Voice doesn't have it any more: as if it said meeting.removed.
        if (err.code === 'not_found' && this.store.remove(id)) this.note({ meeting: id, kind: 'removed' }, before);
      } finally {
        this.waiting.delete(waiting);
      }
    }
    this.statusChanged();
    this.emit('meeting', { kind: 'list' });
  }

  revOf(id) {
    const e = id ? this.store.entry(id) : null;
    return e ? e.rev : 0;
  }

  onEvent(ev) {
    const before = this.revOf(ev.meeting);
    const was = this.store.status();
    // A live status says what the screen recording does with Rukoo's windows now; one in the replay is history.
    const windows = ev.event === 'status' && !this.store.isReplay(ev.seq) && this.setWindows(ev.data);
    let change = null;
    try {
      // Read before the event applies: a removal takes the voice or passage, and with it the track it was on.
      const track = ev.meeting && RUN_EVENTS.has(ev.event) ? this.store.eventTrack(ev) : null;
      change = this.store.apply(ev);
      for (const w of this.waiting) if (w.id === ev.meeting) w.events.push(ev);
      if (change && track) {
        const key = `${ev.meeting}:${track}`;
        this.runEvents.set(key, (this.runEvents.get(key) || 0) + 1);
      }
    } catch (err) {
      this.log('voice', `applying ${ev.event} failed: ${err.message}`);
    }
    const live = !this.store.isReplay(ev.seq);
    // A meeting.starting in the replay is history: Voice stopped waiting for it long ago.
    if (ev.event === 'meeting.starting' && live) {
      this.startedByVoice(ev.meeting);
      this.onStarting(ev.meeting, ev.data.request).catch(() => {});
    }
    // The meeting's state takes over the initial start hold. A live screen change still needs
    // its own hold until capture starts, even if another client pauses or resumes the audio.
    if (ev.event === 'meeting.state' && live) this.releaseStarting(ev.meeting, !ENDED_STATES.includes(ev.data.state));
    // Voice refused a split because the meeting still recorded or processed: once its state moves on, the user can ask
    // again, and the People card shows Split into voices.
    if (ev.event === 'meeting.state' && this.splits.get(ev.meeting)?.code === 'busy') this.splitChanged(ev.meeting, null);
    if (ev.event === 'meeting.state' && this.diarizes.get(ev.meeting)?.code === 'busy') this.callChanged(ev.meeting, null);
    const screenChange = ev.event === 'mark' && (ev.data.kind === 'screen_mode' || (ev.data.track === 'screen' && ['dropped', 'video_dropped'].includes(ev.data.kind)));
    if (screenChange && live) {
      this.screenGeneration += 1;
      if (this.screenUncertain === ev.meeting) this.screenUncertain = null;
      this.screenKnown.set(ev.meeting, this.store.entry(ev.meeting)?.screen || 'off');
      if (this.store.entry(ev.meeting)?.screen !== 'off') this.releaseStarting(ev.meeting);
    }
    // meeting.started already marks the entry recording, so the meeting.state that follows can change only the
    // status: protection and the windows must still hear that a meeting records.
    const now = this.store.status();
    const moved = now.recording !== was.recording || now.dictating !== was.dictating;
    if (!change) {
      if (moved) this.statusChanged();
      else if (windows) this.emit('state', this.state());
      return;
    }
    if (moved || screenChange || change.kind === 'status' || ev.event === 'meeting.state' || ev.event === 'meeting.removed') this.statusChanged();
    else if (windows) this.emit('state', this.state());
    if (change.meeting) this.note(change, before);
    // A meeting Voice starts on its own stays without a calendar event: a guess from the time can put a recording on
    // the wrong meeting (#362). The person links one from the meeting view; a start from an event card links that one.
    // A labelling that leaves one voice on the call of a 1:1 gives it the guest's name too.
    if (ev.event === 'speaker' || ev.event === 'speaker.removed') this.autoName(ev.meeting);
  }

  // ---------- deltas for the renderer ----------

  // A change to a meeting, sent to the renderer with the next batch. from: the meeting's rev before it, so the
  // renderer can tell it missed one and fetch the meeting again.
  note(change, before) {
    const id = change.meeting;
    let d = this.deltas.get(id);
    if (!d) {
      d = { from: before, passages: new Set(), removed: new Set(), marks: new Set(), frames: new Set(), speakers: false, notes: false, mic: false, call: false, all: false };
      this.deltas.set(id, d);
    }
    if (change.kind === 'passage') {
      d.passages.add(change.id);
      d.removed.delete(change.id);
    } else if (change.kind === 'passage.removed') {
      d.passages.delete(change.id);
      d.removed.add(change.id);
    } else if (change.kind === 'mark') d.marks.add(change.id);
    else if (change.kind === 'frame') d.frames.add(change.id);
    else if (change.kind === 'speaker' || change.kind === 'names') d.speakers = true;
    else if (change.kind === 'notes') d.notes = true;
    // How a split goes. A change to how the microphone shows (the user, joined) moves passages between voices.
    else if (change.kind === 'mic') d.mic = true;
    // How a labelling of the call's voices goes, or what the last one found.
    else if (change.kind === 'call') d.call = true;
    // Another computer's changes can touch the title, names, notes, the microphone and corrections at once.
    else if (change.kind === 'snapshot' || change.kind === 'removed' || change.kind === 'micView' || change.kind === 'data') d.all = true;
    if (!this.deltaTimer && !this.closed) {
      this.deltaTimer = setTimeout(() => this.flushDeltas(), this.emitMs);
      if (this.deltaTimer.unref) this.deltaTimer.unref();
    }
  }

  flushDeltas() {
    clearTimeout(this.deltaTimer);
    this.deltaTimer = null;
    const list = [...this.deltas];
    this.deltas.clear();
    for (const [id, d] of list) {
      const full = this.store.meeting(id);
      if (!full) {
        this.pieceVersions.delete(id);
        this.emit('meeting', { kind: 'removed', id, purge: this.isDeleted(id) });
        continue;
      }
      const payload = { kind: 'meeting', id, from: d.from, rev: full.rev, meeting: summary(full.meeting, this.now()) };
      if (d.all) {
        // A snapshot replaced the lists: the renderer fetches the meeting again.
        this.rememberPieces(id, full.pieces);
        payload.refetch = true;
      } else {
        if (d.passages.size || d.removed.size) {
          const previous = this.pieceVersions.get(id);
          const pieces = full.pieces;
          if ((previous?.size || 0) !== pieces.length || pieces.some((p) => {
            const old = previous?.get(p.id);
            return !old || old.changed !== p.changed || old.under !== p.under || old.speaker !== p.speaker;
          })) {
            payload.pieces = pieces;
            // A changed correction boundary can hide or reveal an otherwise unchanged passage.
            const current = this.rememberPieces(id, pieces);
            for (const pid of previous?.keys() || []) if (!current.has(pid)) d.passages.add(pid);
            for (const pid of current.keys()) if (!previous?.has(pid)) d.removed.add(pid);
          }
        }
        if (d.passages.size) payload.passages = full.passages.filter((p) => d.passages.has(p.id));
        if (d.removed.size) payload.removedPassages = [...d.removed];
        if (d.marks.size) payload.marks = full.marks.filter((k) => d.marks.has(k.id));
        if (d.frames.size) payload.frames = full.frames.filter((f) => d.frames.has(f.id));
        // With the guests of the linked event to pick from, as meetingGet gives them.
        if (d.speakers) payload.speakers = this.speakers(id);
        if (d.notes) {
          payload.notes = full.notes;
          payload.notesOther = full.notesOther;
        }
        // A new voice at the microphone can come from a split this Rukoo didn't ask for: the card's split row follows.
        if (d.mic || d.speakers) payload.mic = this.micState(id);
        // New or removed voices on the call can come from a labelling this Rukoo didn't ask for: the card's row follows.
        if (d.call || d.speakers) payload.call = this.callState(id);
      }
      this.emit('meeting', payload);
    }
  }

  rememberPieces(id, pieces) {
    const versions = new Map(pieces.map(({ id, changed, under, speaker }) => [id, { changed, under, speaker }]));
    this.pieceVersions.set(id, versions);
    return versions;
  }

  // ---------- the API for main and the tools ----------

  list() {
    return this.store.list().map((e) => summary(e, this.now()));
  }

  // Everything the meeting view shows. null for a meeting Rukoo doesn't have.
  get(id) {
    const full = this.store.meeting(id);
    if (!full) return null;
    if (!this.pieceVersions.has(id)) this.rememberPieces(id, full.pieces);
    this.finishSplit(id, full);
    return {
      meeting: summary(full.meeting, this.now()),
      // Each with the guests of the linked event the meeting view offers as names.
      speakers: this.speakers(id),
      passages: full.passages,
      pieces: full.pieces,
      marks: full.marks,
      frames: full.frames,
      notes: full.notes,
      notesOther: full.notesOther,
      event: this.eventSummary(full.meeting.eventId),
      mic: this.micState(id),
      call: this.callState(id),
      rev: full.rev
    };
  }

  // The raw store view, for the agent's tools.
  meeting(id) {
    return this.store.meeting(id);
  }

  isDeleted(id) {
    return this.store.index.deleted[id] === true;
  }

  // The meeting a tool means without an id: the one recording, else the newest.
  defaultMeeting() {
    const rec = this.recording();
    if (rec && this.store.entry(rec)) return rec;
    const newest = this.store.list().find((e) => !e.removed);
    return newest ? newest.id : null;
  }

  // How many passages changed after Rukoo's change number since (read_meeting_transcript's cursor).
  freshCount(id, since = 0) {
    const full = this.store.meeting(id);
    return full ? full.passages.filter((p) => p.changed > since).length : 0;
  }

  // Asks Voice to look in the bucket for meetings from the user's other computers, at most once a minute. What it
  // finds arrives as ordinary events. Voice without bucket sync, or an older Voice that doesn't know the command,
  // answers without bringing anything.
  pull() {
    if (!this.connected) return false;
    const now = this.now();
    if (this.pulledAt && now - this.pulledAt < PULL_EVERY_MS) return false;
    this.pulledAt = now;
    this.bridge.command('sync.pull', {}).catch(() => {});
    return true;
  }

  // ---------- what Rukoo owns, on the user's other computers ----------

  dataSoon(ms = this.dataAfterMs) {
    if (this.dataTimer || this.closed) return;
    this.dataTimer = setTimeout(() => {
      this.dataTimer = null;
      this.sendData().catch(() => {});
    }, ms);
    if (this.dataTimer.unref) this.dataTimer.unref();
  }

  // Each meeting whose document changed since Voice last took it goes to Voice (voice/PROTOCOL.md, meeting.data.set).
  async sendData() {
    if (!this.connected || this.dataRefused) return;
    let retry = false;
    for (const { id, rev } of this.store.unsentData()) {
      // Room for the command around the document.
      const data = this.store.dataDoc(id, RUKOO_MESSAGE_MAX - 1024);
      if (!data) {
        this.store.dataTaken(id, rev);
        continue;
      }
      try {
        await this.bridge.command('meeting.data.set', { meeting: id, data });
        this.store.dataTaken(id, rev);
      } catch (err) {
        if (err.code === 'unknown_command') {
          this.dataRefused = true;
          return;
        }
        // Voice doesn't have the meeting, or refused the document: it stays on this computer.
        if (err.code === 'not_found' || err.code === 'bad_request') {
          if (err.code === 'bad_request') this.log('voice', `meeting.data.set for ${id} refused: ${err.message}`);
          this.store.dataTaken(id, rev);
        }
        else retry = true;
        if (!this.connected) return;
      }
    }
    // Changes made while these went keep their place; a refused one goes again later.
    if (this.store.unsentData().length) this.dataSoon(retry ? DATA_RETRY_MS : this.dataAfterMs);
  }

  mustConnect() {
    if (!this.connected) throw new VoiceError('offline', 'Rukoo Voice is not running or not connected.');
  }

  // opts: {title, eventId, screen, tracks}, already checked by main. {meetingId}.
  async start(opts = {}) {
    this.mustConnect();
    const args = {};
    const title = typeof opts.title === 'string' ? clipChars(opts.title.trim(), TITLE_MAX) : '';
    if (title) args.title = title;
    if (typeof opts.screen === 'string') args.screen = opts.screen;
    if (Array.isArray(opts.tracks) && opts.tracks.length) args.tracks = opts.tracks;
    const eventId = typeof opts.eventId === 'string' && opts.eventId ? opts.eventId.slice(0, EVENT_ID_MAX) : null;
    if (eventId) args.context = { calendarEvent: eventId };
    this.starting += 1;
    try {
      if (this.shouldProtect()) {
        this.refreshProtection();
        await delay(this.protectDelayMs);
      }
      const result = await this.bridge.command('meeting.start', args);
      const id = result && isMeetingId(result.meeting) ? result.meeting : null;
      if (id) {
        this.startScreen = { id, screen: SCREENS.includes(args.screen) ? args.screen : null };
        // The events may still be on their way: the meeting records from now, as far as protection goes.
        if (this.store.setStatus({ ...this.store.status(), recording: id })) this.statusChanged();
        if (eventId) {
          const before = this.revOf(id);
          this.store.ensureEntry(id);
          this.store.setEvent(id, eventId);
          this.note({ meeting: id, kind: 'meeting' }, before);
        }
      }
      return { meetingId: id };
    } finally {
      this.starting -= 1;
      this.refreshProtection();
    }
  }

  async stop(id) {
    this.mustConnect();
    await this.bridge.command('meeting.stop', { meeting: id });
    return true;
  }

  rename(id, title) {
    if (typeof title !== 'string' || !title.trim() || Array.from(title.trim()).length > TITLE_MAX) throw new VoiceError('bad_request', 'Give the meeting a title of 1 to 200 characters.');
    if (!this.change(id, 'meeting', () => this.store.setTitle(id, title))) throw new VoiceError('not_found', 'No such meeting.');
    return this.get(id).meeting;
  }

  async delete(id) {
    this.mustConnect();
    const e = this.store.entry(id);
    if (this.recording() === id || (e && ['recording', 'paused', 'processing'].includes(e.state))) throw new VoiceError('busy', 'Stop the meeting and let it finish saving before deleting it.');
    try {
      await this.bridge.command('meeting.delete', { meeting: id }, { timeoutMs: 60000 });
    } catch (err) {
      // A meeting already gone from Voice can still have Rukoo-owned notes to erase.
      if (err.code !== 'not_found') throw err;
    }
    const before = this.revOf(id);
    this.store.remove(id, { purge: true });
    this.store.flush();
    this.note({ meeting: id, kind: 'removed' }, before);
    return true;
  }

  // Transcribes a failed meeting again (meeting.retry). Voice answers at once and sends processing, then done or
  // failed, which reach the store as for any meeting.
  async retry(id) {
    this.mustConnect();
    const e = this.store.entry(id);
    if (!e || e.removed) throw new VoiceError('not_found', 'No such meeting.');
    await this.bridge.command('meeting.retry', { meeting: id });
    return true;
  }

  async pause(id) {
    this.mustConnect();
    await this.bridge.command('meeting.pause', { meeting: id });
    return true;
  }

  async resume(id) {
    this.mustConnect();
    await this.bridge.command('meeting.resume', { meeting: id });
    return true;
  }

  async mark(id, label = null) {
    this.mustConnect();
    const args = { meeting: id };
    const text = typeof label === 'string' ? clipChars(label.trim(), LABEL_MAX) : '';
    if (text) args.label = text;
    return this.bridge.command('meeting.mark', args);
  }

  // The frame at or before at (meeting time in ms): {frame, image: {type, data}}, with pending while Voice fetches
  // the image back from the bucket and inBucket when the bucket has it but Voice can't reach it now. A frame Rukoo has
  // without its text (a snapshot left it out) gets the text from the answer, and the renderer hears of it with the
  // next delta.
  async frame(id, at) {
    this.mustConnect();
    const res = await this.bridge.command('frame.get', { meeting: id, at });
    const before = this.revOf(id);
    const change = this.store.frameText(id, res && res.frame);
    if (change) this.note(change, before);
    return res;
  }

  // media.prefetch: Voice fetches the meeting's frame images that aren't on this computer ahead, and finds which those
  // are itself. The meeting view asks each time it opens a meeting whose media is partly in the bucket, so work a
  // disconnect or the bucket cut short goes on. true once Voice took it; false from an older Voice
  // (unknown_command) or for a meeting it doesn't have.
  async prefetchFrames(id) {
    this.mustConnect();
    try {
      await this.bridge.command('media.prefetch', { meeting: id, kind: 'frames' });
      return true;
    } catch (err) {
      if (err.code === 'unknown_command' || err.code === 'not_found') return false;
      throw err;
    }
  }

  // media.keep: keep all of the meeting's media on this computer (keep true), let Voice's cache limit apply again
  // (false), or only ask how it stands (undefined). {keep, have, total, stalled}, also kept in the meeting's summary.
  // null from a Voice that can't: an older one, or one without bucket sync.
  async keepMedia(id, keep) {
    const e = this.store.entry(id);
    if (!e || e.removed) throw new VoiceError('not_found', 'No such meeting.');
    this.mustConnect();
    const args = { meeting: id };
    if (typeof keep === 'boolean') args.keep = keep;
    let r;
    try {
      r = await this.bridge.command('media.keep', args);
    } catch (err) {
      if (err.code === 'unknown_command' || err.code === 'not_available') return null;
      throw err;
    }
    const valid = r && typeof r.keep === 'boolean' && count(r.have) && count(r.total) && r.total >= r.have;
    if (!valid) throw badReply('how a meeting\'s media stands');
    this.change(id, 'meeting', () => this.store.setMedia(id, r));
    return { keep: r.keep, have: r.have, total: r.total, stalled: r.stalled === true };
  }

  // The meeting's video between start and end (ms), cut by Voice into MP4 files on this computer: {clips: [{path,
  // start, end, width, height, bytes}]}. clips is empty while Voice still cuts; the same call later gets the files.
  async clip(id, start, end) {
    this.mustConnect();
    const prev = this.clipChain || Promise.resolve();
    const mine = prev.then(() => {
      this.mustConnect();
      return this.bridge.command('clip.get', { meeting: id, start, end });
    });
    // The next clip waits for this one whatever its answer.
    const settled = mine.then(
      () => {},
      () => {}
    );
    this.clipChain = settled;
    settled.then(() => {
      if (this.clipChain === settled) this.clipChain = null;
    });
    return checkClips(await mine);
  }

  // The meeting's screen recording: {screen, state, video, frames, monitor, monitors: [{id, name, width, height,
  // primary}]}.
  async screenInfo(id) {
    this.mustConnect();
    return checkScreen(await this.bridge.command('screen.get', { meeting: id }));
  }

  // Moves the screen recording to another monitor of screenInfo's list; the id of the monitor it records now.
  async selectMonitor(id, monitor) {
    this.mustConnect();
    const res = await this.bridge.command('screen.select', { meeting: id, monitor });
    if (!res || typeof res.monitor !== 'string' || !res.monitor) throw badReply('a monitor');
    return res.monitor;
  }

  async setScreen(id, screen, monitor = null) {
    this.mustConnect();
    if (!SCREENS.includes(screen)) throw new VoiceError('bad_request', 'Choose off, frames or video.');
    const generation = ++this.screenGeneration;
    this.starting += 1;
    try {
      if (screen !== 'off' && this.shouldProtect()) {
        if (!this.refreshProtection()) throw new VoiceError('failed', 'Rukoo could not hide its windows.');
        await delay(this.protectDelayMs);
      }
      const result = await this.bridge.command('screen.set', { meeting: id, screen, ...(monitor ? { monitor } : {}) }, { timeoutMs: 20000 });
      if (!result || !SCREENS.includes(result.screen)) throw badReply('a screen mode');
      if (generation === this.screenGeneration) {
        this.screenKnown.set(id, result.screen);
        if (this.screenUncertain === id) this.screenUncertain = null;
      }
      return result;
    } finally {
      this.endStarting();
      this.emit('state', this.state());
    }
  }

  // ---------- the start handshake of a meeting Voice started ----------

  // Voice records the audio when it says meeting.starting, and its status may still be on its way: the meeting
  // records from now, as far as protection and notifications go, as after a start from Rukoo. Only what Voice says
  // next lets go of that: its status, the meeting's end, or the status of the next welcome. The store keeps it, so
  // it also holds across a restart of Rukoo while Voice is out of reach.
  startedByVoice(id) {
    const e = this.store.entry(id);
    if (e && ENDED_STATES.includes(e.state)) return;
    this.store.setStatus({ ...this.store.status(), recording: id });
  }

  // Protection starts as soon as this event arrives. The ack goes only after every window is hidden.
  // Initial recording has Voice's bounded start wait; a live screen change requires the current request's ack
  // and leaves capture unchanged if it is missing. The hold bridges the ack and the subsequent state/mode event.
  async onStarting(id, request = null) {
    this.starting += 1;
    try {
      if (this.shouldProtect()) {
        if (!this.refreshProtection()) return;
        await delay(this.protectDelayMs);
        if (this.shouldProtect() && this.protectedNow !== true) return;
      }
      await this.bridge.command('meeting.protected', { meeting: id, ...(request ? { request } : {}) }, { timeoutMs: PROTECTED_TIMEOUT_MS });
    } finally {
      this.holdStarting(id, this.startingHoldMs, Boolean(request));
    }
  }

  // Keep one starting count until state takes over, or until the bounded hold expires. Live screen changes wait
  // for a screen mode rather than an audio state, since audio can keep recording while the screen is Off.
  holdStarting(id, ms = this.startingHoldMs, screenChange = false) {
    const e = this.store.entry(id);
    if (this.closed || (this.recording() === id && (!screenChange || e?.screen !== 'off')) || (e && ENDED_STATES.includes(e.state))) {
      this.endStarting();
      return;
    }
    let timers = this.holds.get(id);
    if (!timers) {
      timers = new Set();
      this.holds.set(id, timers);
    }
    const timer = setTimeout(() => {
      timers.delete(timer);
      this.screenHolds.delete(timer);
      if (!timers.size) this.holds.delete(id);
      // Without a connection nothing can say whether Voice still records: the hold lasts until the next welcome.
      if (this.connected || this.closed) this.endStarting();
      else this.heldOver += 1;
    }, ms);
    if (timer.unref) timer.unref();
    timers.add(timer);
    if (screenChange) this.screenHolds.add(timer);
  }

  releaseStarting(id, keepScreen = false) {
    const timers = this.holds.get(id);
    if (!timers) return;
    for (const timer of [...timers]) {
      if (keepScreen && this.screenHolds.has(timer)) continue;
      clearTimeout(timer);
      timers.delete(timer);
      this.screenHolds.delete(timer);
      this.endStarting();
    }
    if (!timers.size) this.holds.delete(id);
  }

  endStarting() {
    this.starting = Math.max(0, this.starting - 1);
    if (!this.closed) this.refreshProtection();
  }

  // The holds whose time ran out while the connection was down, once the welcome's status says what records.
  endHeldOver() {
    for (; this.heldOver > 0; this.heldOver -= 1) this.endStarting();
  }

  // media.open: { media, ready, type?, size?, start?, end? }. Voice answers at once; call again until ready is true.
  // start and end are meeting ms; end is left out for a frame.
  async mediaOpen({ meeting, kind, start, end, piece }) {
    this.mustConnect();
    const args = { meeting, kind, start };
    if (Number.isInteger(end)) args.end = end;
    if (piece === true) args.piece = true;
    return this.bridge.command('media.open', args, { timeoutMs: this.mediaTimeoutMs });
  }

  // media.read: { offset, data } with up to length bytes of a prepared file from offset, in base64.
  async mediaRead(media, offset, length) {
    this.mustConnect();
    return this.bridge.command('media.read', { media, offset, length }, { timeoutMs: this.mediaTimeoutMs });
  }

  // ---------- what Rukoo owns ----------

  change(id, kind, fn) {
    const before = this.revOf(id);
    const out = fn();
    if (out) this.note({ meeting: id, kind }, before);
    return out;
  }

  // from: who gave the name, the user in the People card or the agent (name_meeting_speaker). The user's own voice
  // takes no name.
  setSpeaker(id, speakerId, value, from = 'user') {
    const s = this.store.meeting(id)?.speakers.find((x) => x.id === speakerId);
    if (s && s.you && value !== null) throw new VoiceError('bad_request', "The user's own voice takes no name.");
    if (!this.change(id, 'names', () => this.store.setName(id, speakerId, value === null ? null : { ...value, from: from === 'agent' ? 'agent' : 'user' }))) throw new VoiceError('not_found', 'No such meeting or speaker.');
    return this.speakers(id);
  }

  saveNotes(id, text, rev) {
    const before = this.revOf(id);
    const out = this.store.saveNotes(id, text, rev);
    if (!out) throw new VoiceError('not_found', 'No such meeting.');
    if (!out.conflict && !out.tooLong) this.note({ meeting: id, kind: 'notes' }, before);
    return out;
  }

  // Notes another computer changed at the same time: 'use' them, or 'dismiss' them.
  resolveNotes(id, action) {
    if (action !== 'use' && action !== 'dismiss') throw new VoiceError('bad_request', 'Use or dismiss the other notes.');
    const before = this.revOf(id);
    const out = this.store.resolveNotes(id, action);
    if (!out) throw new VoiceError('not_found', 'No such meeting or no other notes.');
    this.note({ meeting: id, kind: 'notes' }, before);
    return out;
  }

  correct(id, passageId, text) {
    // A correction over pieces a split cut changes which rows show: the renderer fetches the meeting again.
    const hid = this.store.hidesPieces(id, passageId);
    if (!this.change(id, 'passage', () => this.store.correct(id, passageId, text))) throw new VoiceError('not_found', 'No such meeting or passage.');
    if (hid || this.store.hidesPieces(id, passageId)) this.note({ meeting: id, kind: 'micView' }, this.revOf(id));
    // The delta names the passage.
    const d = this.deltas.get(id);
    if (d) d.passages.add(passageId);
    return true;
  }

  // Links a calendar event (or none). The guests become the names offered for the voices on the call; a 1:1 gets
  // its name right away. Returns the speakers with their suggestions.
  setEvent(id, eventId) {
    if (!this.change(id, 'meeting', () => this.store.setEvent(id, eventId))) throw new VoiceError('not_found', 'No such meeting.');
    this.autoName(id);
    return this.speakers(id);
  }

  // In one order for the meeting view and meetingGet: the user, the other voices at the microphone, then call-1,
  // call-2, …, call-10 by number.
  speakers(id) {
    const full = this.store.meeting(id);
    if (!full) return [];
    const event = this.calendarEvent(full.meeting.eventId);
    const { suggestions } = suggest(full.speakers, event);
    const others = full.speakers.filter((s) => !s.you).length;
    return [...full.speakers].sort(compareSpeakers).map((s) => ({ ...speakerView(s, others), suggestions: suggestions[s.id] || [] }));
  }

  // ---------- the microphone's voices ----------

  // What the People card shows of the microphone: which voice is the user, whether it is split or joined, and the
  // split Voice is doing now or couldn't do: state none, running (at of end, or a cloud service's stage), done or
  // error (code, reason).
  micState(id) {
    const full = this.store.meeting(id);
    if (!full) return null;
    const job = this.splits.get(id) || null;
    const state = job ? job.state : full.mic.voices !== null ? 'done' : 'none';
    return { ...full.mic, state, at: job && job.at, end: job && job.end, stage: (job && job.stage) || null, code: (job && job.code) || null, reason: (job && job.reason) || null };
  }

  splitChanged(id, job) {
    if (job) this.splits.set(id, job);
    else this.splits.delete(id);
    this.note({ meeting: id, kind: 'mic' }, this.revOf(id));
  }

  // Asks Voice to tell apart the people who shared the microphone in a stopped meeting, and follows the split until
  // it is done. Returns the microphone's state at once; the People card hears the rest through deltas. Voice sends
  // the new voices and the passages that moved as events before it answers done.
  // confirm: Rukoo only asks for the result of a split it saw, so the user's "Show as one voice" stays.
  splitMic(id, { confirm = false } = {}) {
    const e = this.store.entry(id);
    if (!e || e.removed) throw new VoiceError('not_found', 'No such meeting.');
    const running = this.splits.get(id);
    if (running && running.state === 'running') return this.micState(id);
    this.mustConnect();
    // Voice runs one split of the microphone at a time, whichever command started it: this one follows a labelling of
    // the microphone the connection cut short, so that follow-up ends here.
    this.unfinished.delete(`${id}:mic`);
    this.splitChanged(id, { state: 'running', at: 0, end: 0, stage: null });
    (async () => {
      for (;;) {
        const link = this.welcomes;
        const r = checkSplit(await this.bridge.command('speakers.split', { meeting: id, track: 'mic' }));
        if (this.closed) return;
        if (r.state === 'done') {
          this.change(id, 'micView', () => this.store.setSplit(id, r.voices, { keepJoined: confirm, engine: r.engine, model: r.model, generation: r.generation }));
          return this.splitChanged(id, null);
        }
        this.splitChanged(id, r);
        await delay(SPLIT_POLL_MS);
        if (this.closed) return;
        // The connection dropped and came back meanwhile: a Voice that started again lost the split, and the next poll
        // would upload the microphone again. With a cloud service, the user's Try again decides.
        if (this.welcomes !== link && this.cloudDiarizer()) throw new VoiceError('offline', 'Rukoo Voice started again.');
      }
    })().catch((err) => {
      if (this.closed) return;
      const job = jobError(err);
      this.log('voice', `speakers.split for ${id} stopped: ${job.code}${job.reason ? ` (${job.reason})` : ''}`);
      this.splitChanged(id, job);
    });
    return this.micState(id);
  }

  // ---------- labelling the voices after the meeting ----------

  // What the People card shows under the call's voices: the labelling Voice is doing now or couldn't do, else what the
  // last one found. state none, running (at of end, or a cloud service's stage), done (voices, engine, model) or error
  // (code, reason).
  callState(id) {
    const full = this.store.meeting(id);
    if (!full) return null;
    const job = this.diarizes.get(id) || null;
    const c = full.call;
    const state = job ? job.state : c.voices !== null ? 'done' : 'none';
    return { state, at: job && job.at, end: job && job.end, stage: (job && job.stage) || null, voices: c.voices, engine: c.engine, model: c.model, code: (job && job.code) || null, reason: (job && job.reason) || null };
  }

  callChanged(id, job) {
    if (job) this.diarizes.set(id, job);
    else this.diarizes.delete(id);
    this.note({ meeting: id, kind: 'call' }, this.revOf(id));
  }

  // Asks Voice to label the voices of a finished meeting's track again with the model its Settings chose now
  // (speakers.diarize), and follows it until it is done. Returns the track's state at once (callState for the call,
  // micState for the microphone); the People card hears the rest through deltas. Voice sends the voices it found, the
  // passages that moved and the voices it no longer has (speaker.removed) as events before it answers done. force: run
  // again over labels the track already has; only the first command carries it, the polls that follow ask how it goes.
  // splitMic stays for the microphone: an older Voice knows only speakers.split, and its status leaves out diarization,
  // so nothing goes to it and the track says unknown_command.
  //
  // A pyannoteAI run uploads the track and costs money, so a dropped connection or a timeout never starts a second
  // one by itself. Asking again after one (the user's Try again, or the next welcome: auto) first asks speakers.status,
  // which never starts a run or uploads audio:
  // - running: Rukoo follows that run with speakers.status until it is done.
  // - done: Rukoo takes it when it is the run's result. A forced run over a result the track had before is told apart
  //   from that result by its generation, also when it changed no voice; from a Voice that names none, by run events on
  //   this track or another engine or model since the forced command went. The old result means the forced command
  //   never reached Voice: the welcome leaves the error for the user, whose Try again asks with force.
  // - none: Voice has no run and no result, because it started again and lost the run, or never got the command. The
  //   welcome leaves the error for the user, whose Try again starts the run.
  // An older Voice without speakers.status is asked without force instead, which follows a run it still has but starts
  // one when it lost it: with a cloud service the welcome leaves the error for the user rather than pay for that.
  diarize(id, track, { force = false, auto = false } = {}) {
    const e = this.store.entry(id);
    if (!e || e.removed) throw new VoiceError('not_found', 'No such meeting.');
    if (!DIARIZE_TRACKS.includes(track)) throw new VoiceError('bad_request', 'Choose the call or the microphone.');
    const mic = track === 'mic';
    const jobs = mic ? this.splits : this.diarizes;
    const state = () => (mic ? this.micState(id) : this.callState(id));
    const changed = (job) => (mic ? this.splitChanged(id, job) : this.callChanged(id, job));
    const was = jobs.get(id) || null;
    if (was && was.state === 'running') return state();
    this.mustConnect();
    if (!this.store.status().diarization) {
      changed({ state: 'error', code: 'unknown_command', reason: null });
      return state();
    }
    const key = `${id}:${track}`;
    const resumed = this.unfinished.get(key) || null;
    const run = resumed || { id, track, force: force === true, started: false, ...this.labelMark(id, track) };
    this.unfinished.set(key, run);
    changed({ state: 'running', at: 0, end: 0, stage: null });
    const finish = (r) => {
      this.unfinished.delete(key);
      const result = { engine: r.engine, model: r.model, generation: r.generation };
      if (mic) this.change(id, 'micView', () => this.store.setSplit(id, r.voices, { keepJoined: false, ...result }));
      else this.change(id, 'call', () => this.store.setCallDiarized(id, { voices: r.voices, ...result }));
      changed(null);
    };
    // A welcome found no run to follow: the connection's error stays for the user. keep: so does the follow-up, for
    // their Try again.
    const leave = (keep = false) => {
      if (!keep) this.unfinished.delete(key);
      changed(was && TRANSIENT.has(was.code) ? was : { state: 'error', code: 'offline', reason: null });
    };
    // A run Voice answered running for ended without a result of its own.
    const ended = () => {
      this.unfinished.delete(key);
      changed({ state: 'error', code: 'failed', reason: null });
    };
    (async () => {
      let command = resumed ? 'speakers.status' : 'speakers.diarize';
      let args = { meeting: id, track, ...(!resumed && run.force ? { force: true } : {}) };
      // probe: speakers.diarize without force asks an older Voice how a run goes that it may never have heard of.
      let probe = false;
      // attached: speakers.status answered running in this follow-up.
      let attached = false;
      // unattended: no user asked this time (a welcome, or a reconnect while a poll waited).
      let unattended = auto;
      let link = this.welcomes;
      for (let first = true; ; first = false) {
        if (!first) {
          await delay(SPLIT_POLL_MS);
          if (this.closed) return;
          // The connection dropped and came back while this waited, and the welcome passed a run it saw running. Voice
          // may have started again and lost the run, so a poll without force could start a second one: ask how it
          // stands, as a welcome does.
          if (this.welcomes !== link) {
            command = 'speakers.status';
            args = { meeting: id, track };
            probe = false;
            attached = false;
            unattended = true;
          }
        }
        link = this.welcomes;
        let r;
        try {
          const reply = await this.bridge.command(command, args);
          r = command === 'speakers.status' ? checkDiarizeStatus(reply) : checkDiarize(reply);
        } catch (err) {
          if (command !== 'speakers.status' || !err || err.code !== 'unknown_command' || this.closed) throw err;
          if (unattended && this.cloudDiarizer()) return leave(true);
          command = 'speakers.diarize';
          args = { meeting: id, track };
          probe = !run.started;
          continue;
        }
        if (this.closed) return;
        if (r.state === 'running') {
          run.started = true;
          probe = false;
          if (command === 'speakers.status') attached = true;
          changed(r);
          // Only the first command carries force: the polls ask how the run goes.
          args = { meeting: id, track };
          continue;
        }
        if (r.state === 'none') {
          if (attached) return ended();
          if (unattended) return leave();
          Object.assign(run, { force: run.force || force === true, started: false, beforeEvents: this.trackEvents(id, track) });
          command = 'speakers.diarize';
          args = { meeting: id, track, ...(run.force ? { force: true } : {}) };
          continue;
        }
        if ((command === 'speakers.diarize' && !probe) || this.isRunResult(run, r)) return finish(r);
        // The result the track had before.
        if (attached) return ended();
        if (unattended) return leave();
        Object.assign(run, { started: false, beforeEvents: this.trackEvents(id, track) });
        command = 'speakers.diarize';
        args = { meeting: id, track, force: true };
        probe = false;
      }
    })().catch((err) => {
      if (this.closed) return;
      const job = jobError(err);
      // Voice said why it can't: asking again starts a new run.
      if (!TRANSIENT.has(job.code)) this.unfinished.delete(key);
      this.log('voice', `speakers.diarize of the ${track} for ${id} stopped: ${job.code}${job.reason ? ` (${job.reason})` : ''}`);
      changed(job);
    });
    return state();
  }

  // What the track's stored result and run events are when a labelling starts, so a done answer after a dropped
  // connection can be told apart from that result: {hadPrior, beforeGeneration, beforeEngine, beforeModel,
  // beforeEvents}.
  labelMark(id, track) {
    const l = this.store.labelling(id, track);
    const prior = Boolean(l && l.voices !== null);
    return { hadPrior: prior, beforeGeneration: prior ? l.generation : null, beforeEngine: prior ? l.engine : null, beforeModel: prior ? l.model : null, beforeEvents: this.trackEvents(id, track) };
  }

  // How many speaker and passage events changed this meeting's track while Rukoo ran.
  trackEvents(id, track) {
    return this.runEvents.get(`${id}:${track}`) || 0;
  }

  // Whether a done answer in a follow-up is the result of the run Rukoo asked for, rather than the result the track had
  // before, which Voice answers with too when the forced command never reached it.
  isRunResult(run, r) {
    if (!run.force || !run.hadPrior) return true;
    // Voice counts the track's completed labellings: another generation is a new result, also one that changed no voice.
    if (r.generation !== null && run.beforeGeneration !== null) return r.generation !== run.beforeGeneration;
    // A Voice that names none and answered running did the run.
    if (run.started) return true;
    if (this.trackEvents(run.id, run.track) !== run.beforeEvents) return true;
    return (run.beforeEngine !== null || run.beforeModel !== null) && (r.engine !== run.beforeEngine || r.model !== run.beforeModel);
  }

  // Whether the speaker labelling Voice's Settings chose uploads the audio to a service, which costs money. A service
  // Rukoo doesn't know counts as one.
  cloudDiarizer() {
    const dz = this.store.status().diarization;
    const provider = dz && typeof dz.provider === 'string' ? dz.provider.trim().toLowerCase() : '';
    return Boolean(provider) && !LOCAL_DIARIZERS.has(provider);
  }

  // After a reconnect: each labelling the connection cut short asks Voice how it went (diarize, auto), so a run Voice
  // finished meanwhile comes in without a second upload, and nothing starts one by itself. The People card offers no
  // Try again for a recording that is gone or a Voice that needs an update, since asking again would give the same
  // answer; a Voice that started again, after the user put the recording back or updated it, can have its answer
  // change, so those errors clear here and the buttons come back.
  resumeDiarizes() {
    for (const [jobs, changed] of [[this.diarizes, (id) => this.callChanged(id, null)], [this.splits, (id) => this.splitChanged(id, null)]]) {
      for (const [id, job] of [...jobs]) {
        if (job.state === 'error' && ((job.code === 'not_available' && job.reason === 'audio') || job.code === 'unknown_command')) changed(id);
      }
    }
    if (!this.store.status().diarization) return;
    for (const run of [...this.unfinished.values()]) {
      const job = (run.track === 'mic' ? this.splits : this.diarizes).get(run.id);
      if (!job || job.state !== 'error' || !TRANSIENT.has(job.code)) continue;
      try {
        this.diarize(run.id, run.track, { auto: true });
      } catch (_) {
        // The meeting went meanwhile; nothing to follow.
        this.unfinished.delete(`${run.id}:${run.track}`);
      }
    }
  }

  // A microphone that shows voices of a split Rukoo never heard finish: Voice stopped, or Rukoo quit, between the
  // split's events and its done. Asking again makes Voice send what is missing and answer done (voice/PROTOCOL.md).
  // A failed try, such as Voice going away, is tried again the next time the meeting opens.
  finishSplit(id, full) {
    const job = this.splits.get(id);
    if (!full.mic.split || full.mic.voices !== null || (job && job.state === 'running') || !this.connected) return;
    if (!['done', 'failed'].includes(full.meeting.state) || full.meeting.removed) return;
    try {
      this.splitMic(id, { confirm: true });
    } catch (_) {
      // Voice went away meanwhile; the next time the meeting opens, Rukoo asks again.
    }
  }

  // Which voice at the microphone is the user, after a split.
  setYou(id, speakerId) {
    if (!this.change(id, 'micView', () => this.store.setYou(id, speakerId))) throw new VoiceError('not_found', 'No such meeting or voice at the microphone.');
    return this.micState(id);
  }

  // Shows the split microphone as one voice again, or as its voices.
  joinMic(id, joined) {
    if (!this.change(id, 'micView', () => this.store.setJoined(id, joined))) throw new VoiceError('not_found', 'No such meeting.');
    return this.micState(id);
  }

  // A few seconds of the meeting's audio, for the People card's player: {type, data (base64), start, end, more}. Voice
  // mixes the tracks (media.open); a clip is a stretch where one voice speaks. With piece, Voice may end the mix at a
  // segment boundary while the rest still comes from the bucket: end says where, more says audio follows, and the
  // player starts on it and asks for the rest from there.
  async audioClip(id, start, end, piece = false) {
    const e = this.store.entry(id);
    if (!e || e.removed) throw new VoiceError('not_found', 'No such meeting.');
    if (!count(start) || !count(end) || end <= start || end - start > AUDIO_CLIP_MAX_MS) throw new VoiceError('bad_request', 'A clip is 30 s at most.');
    this.mustConnect();
    const until = this.now() + AUDIO_PREPARE_MS;
    let r;
    for (let wait = 250; ; wait = Math.min(1000, wait * 2)) {
      const opened = validateMediaOpen(await this.mediaOpen({ meeting: id, kind: 'audio', start, end, piece }));
      if (!opened.ok) throw badReply('a media file');
      r = opened.result;
      if (r.ready) break;
      if (this.now() > until) throw new VoiceError('timeout', 'Rukoo Voice took too long to prepare the clip.');
      await delay(wait);
    }
    if (r.type !== 'audio/wav' || !count(r.size) || r.size > AUDIO_CLIP_BYTES_MAX) throw badReply('a clip');
    const parts = [];
    let offset = 0;
    while (offset < r.size) {
      const piece = await this.mediaRead(r.media, offset, Math.min(MEDIA_READ_MAX, r.size - offset));
      const data = piece && typeof piece.data === 'string' ? Buffer.from(piece.data, 'base64') : null;
      if (!data || piece.offset !== offset) throw badReply('a piece of a clip');
      if (!data.length) break;
      parts.push(data);
      offset += data.length;
    }
    const stop = r.end > start && r.end <= end ? r.end : end;
    // more: Voice ended a piece at a segment boundary and audio follows from stop. Without it this is all the audio
    // there is, also when the recording ends before end.
    const more = piece && r.more && stop < end;
    return { type: 'audio/wav', data: Buffer.concat(parts).toString('base64'), start: r.start, end: stop, more };
  }

  // The calendar events this meeting can be, nearest first, for the meeting view's Link and Change menu: the person
  // picks one, Rukoo never does. {events, failed}.
  async events(id) {
    const e = this.store.entry(id);
    if (!e || !this.calendars || !Number.isFinite(e.startedAt)) return { events: [], failed: [] };
    const { events, failed } = await this.calendars.read({ start: e.startedAt - WINDOW_MS, end: e.startedAt + WINDOW_MS });
    return {
      events: candidateEvents(events, e.startedAt).map((x) => ({ id: x.id, title: x.title || '', start: x.start, end: x.end, accountId: x.accountId || null, video: Boolean(x.meeting), attendees: Array.isArray(x.attendees) ? x.attendees.length : 0 })),
      failed: (failed || []).map((f) => ({ accountId: f.accountId, email: f.email, code: f.code }))
    };
  }

  calendarEvent(eventId) {
    if (!eventId || !this.calendars || typeof this.calendars.event !== 'function') return null;
    try {
      return this.calendars.event(eventId);
    } catch (_) {
      return null;
    }
  }

  eventSummary(eventId) {
    const e = this.calendarEvent(eventId);
    return e ? { id: e.id, title: e.title || '', start: e.start, end: e.end, video: Boolean(e.meeting) } : eventId ? { id: eventId, missing: true } : null;
  }

  // A 1:1 gets its name without asking: one voice on the call and one guest who can be it, and no name yet. When a
  // second voice turns up later the name stays, and speakerView marks it for the user to check.
  autoName(id) {
    const full = this.store.meeting(id);
    if (!full || !full.meeting.eventId) return;
    const { auto } = suggest(full.speakers, this.calendarEvent(full.meeting.eventId));
    for (const [speakerId, person] of Object.entries(auto)) {
      const s = full.speakers.find((x) => x.id === speakerId);
      if (s && !s.name) this.change(id, 'names', () => this.store.setName(id, speakerId, { name: person.name, address: person.address, from: 'auto' }));
    }
  }

  // Synchronous, for quit and the end of the Windows session: closes the socket and writes the store.
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deltaTimer);
    this.deltaTimer = null;
    clearTimeout(this.protectRetry);
    this.protectRetry = null;
    clearTimeout(this.dataTimer);
    this.dataTimer = null;
    for (const timers of this.holds.values()) for (const timer of timers) clearTimeout(timer);
    this.holds.clear();
    this.screenHolds.clear();
    this.bridge.close();
    this.store.close();
  }
}

module.exports = { VoiceService, VoiceError, bridgePathHere, summary };
