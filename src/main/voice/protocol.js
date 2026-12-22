// @ts-check
'use strict';

// The bridge protocol with Rukoo Voice, version 2: voice/PROTOCOL.md is the contract, and
// voice/fixtures/protocol-vectors.json holds the examples both sides test against. Pure, no Electron.
//
// validate() implements "Checking messages". A message that breaks a rule is dropped; the result names the field,
// as the fixture's "reason" does, so both sides can be held to the same examples. The message types are in
// src/contracts/voice-protocol.d.ts.

/** @typedef {import('../../contracts/voice-protocol').Untrusted} Untrusted */
/** @typedef {(fields: Untrusted) => void} Rule */

const PROTOCOL = 2;
const MIN_PROTOCOL = 1;

// Voice sends at most 8 MiB in one message, Rukoo at most 1 MiB.
const VOICE_MESSAGE_MAX = 8 * 1024 * 1024;
const RUKOO_MESSAGE_MAX = 1024 * 1024;
const DISCOVERY_MAX = 4096;
const CONTEXT_MAX = 16 * 1024;
const TITLE_MAX = 200;
// A mark's label, like a title. PROTOCOL.md leaves it open; the shared vectors settle it.
const LABEL_MAX = 200;

const MEETING_ID = /^m-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const INSTANCE = /^[A-Za-z0-9_-]{22}$/;

/** @type {import('../../contracts/voice-protocol').Track[]} */
const TRACKS = ['mic', 'call'];
/** @type {import('../../contracts/voice-protocol').Screen[]} */
const SCREENS = ['off', 'frames', 'video'];
/** @type {import('../../contracts/voice-protocol').MeetingState[]} */
const STATES = ['recording', 'paused', 'processing', 'done', 'failed'];
const ENDED = new Set(['processing', 'done', 'failed']);
const WITH_REASON = new Set(['processing', 'failed']);
/** @type {import('../../contracts/voice-protocol').MarkTrack[]} */
const MARK_TRACKS = ['mic', 'call', 'screen'];
const MEETING_EVENTS = new Set(['meeting.started', 'meeting.starting', 'meeting.state', 'speaker', 'speaker.removed', 'passage', 'passage.removed', 'mark', 'frame', 'meeting.removed', 'meeting.data']);
/** @type {import('../../contracts/voice-protocol').ErrorCode[]} */
const ERROR_CODES = ['bad_request', 'unknown_command', 'not_found', 'not_recording', 'busy', 'not_available', 'failed'];

// media.open and media.read: what Voice prepares, its ids, the longest range and the most bytes one read returns.
/** @type {import('../../contracts/voice-protocol').MediaKind[]} */
const MEDIA_KINDS = ['audio', 'frame', 'video'];
// What media.prefetch fetches ahead.
/** @type {import('../../contracts/voice-protocol').PrefetchKind[]} */
const PREFETCH_KINDS = ['frames'];
const MEDIA_ID = /^md-[A-Za-z0-9_-]{22}$/;
const REPLAY_PIN = /^[0-9a-f]{64}$/;
const MEDIA_SPAN_MAX = 3600000;
const MEDIA_READ_MAX = 1024 * 1024;
// The tracks speakers.split splits. speakers.diarize labels the voices of either track (TRACKS).
/** @type {import('../../contracts/voice-protocol').SplitTrack[]} */
const SPLIT_TRACKS = ['mic'];
// status.diarization: the speaker labelling Voice's Settings chose, as its provider and model name.
const DIARIZATION_PROVIDER_MAX = 64;
const DIARIZATION_MODEL_MAX = 128;
// sync.settings.*: the bucket's settings with its secret and the recovery code. Each field is text of at most this
// many characters; the required ones aren't blank.
/** @type {import('../../contracts/voice-protocol').SyncField[]} */
const SYNC_FIELDS = ['service', 'endpoint', 'region', 'bucket', 'prefix', 'accessKeyId', 'urlStyle', 'retention', 'secret', 'key'];
const SYNC_REQUIRED = new Set(['bucket', 'accessKeyId', 'secret', 'key']);
const SYNC_FIELD_MAX = 1024;

// A message broke a rule; reason names the field.
class Invalid extends Error {
  /** @param {string} reason */
  constructor(reason) {
    super(`invalid ${reason}`);
    this.reason = reason;
  }
}

/** @type {(v: unknown) => v is Untrusted} */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
/** @type {(o: Untrusted, k: string) => boolean} */
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
// An optional field that is null counts as left out, as Voice reads it (voice/fixtures/protocol-vectors.json).
/** @type {(o: Untrusted, k: string) => boolean} */
const given = (o, k) => has(o, k) && o[k] !== null;

/**
 * @param {unknown} ok
 * @param {string} reason
 * @returns {asserts ok}
 */
function check(ok, reason) {
  if (!ok) throw new Invalid(reason);
}

// "Integers are JSON numbers without a fraction."
/**
 * @param {Untrusted} o
 * @param {string} k
 * @returns {number}
 */
function int(o, k, min = 0) {
  check(has(o, k) && Number.isInteger(o[k]) && o[k] >= min, k);
  return o[k];
}

// Lengths count characters (code points), as Voice counts them, not UTF-16 units: an emoji is one character. Counts
// no further than one past `upTo`, so a long passage isn't walked for a short limit.
/**
 * @param {string} s
 * @param {number} upTo
 */
function chars(s, upTo) {
  let n = 0;
  for (const _ of s) if (++n > upTo) break;
  return n;
}

/**
 * @overload
 * @param {Untrusted} o
 * @param {string} k
 * @param {{ min?: number, max?: number, nullable: true }} rule
 * @returns {string | null}
 */
/**
 * @overload
 * @param {Untrusted} o
 * @param {string} k
 * @param {{ min?: number, max?: number, nullable?: false }} [rule]
 * @returns {string}
 */
/**
 * @param {Untrusted} o
 * @param {string} k
 * @param {{ min?: number, max?: number, nullable?: boolean }} [rule]
 * @returns {string | null}
 */
function str(o, k, { min = 0, max = Infinity, nullable = false } = {}) {
  if (nullable && has(o, k) && o[k] === null) return null;
  check(has(o, k) && typeof o[k] === 'string', k);
  const s = o[k];
  check((min === 0 || chars(s, min) >= min) && (max === Infinity || chars(s, max) <= max), k);
  return o[k];
}

/**
 * @template {string} T
 * @overload
 * @param {Untrusted} o
 * @param {string} k
 * @param {readonly T[]} values
 * @param {{ nullable: true }} rule
 * @returns {T | null}
 */
/**
 * @template {string} T
 * @overload
 * @param {Untrusted} o
 * @param {string} k
 * @param {readonly T[]} values
 * @param {{ nullable?: false }} [rule]
 * @returns {T}
 */
/**
 * @template {string} T
 * @param {Untrusted} o
 * @param {string} k
 * @param {readonly T[]} values
 * @param {{ nullable?: boolean }} [rule]
 * @returns {T | null}
 */
function oneOf(o, k, values, { nullable = false } = {}) {
  if (nullable && has(o, k) && o[k] === null) return null;
  check(has(o, k) && values.includes(o[k]), k);
  return o[k];
}

/**
 * @overload
 * @param {Untrusted} o
 * @param {string} k
 * @param {RegExp} re
 * @param {{ nullable: true }} rule
 * @returns {string | null}
 */
/**
 * @overload
 * @param {Untrusted} o
 * @param {string} k
 * @param {RegExp} re
 * @param {{ nullable?: false }} [rule]
 * @returns {string}
 */
/**
 * @param {Untrusted} o
 * @param {string} k
 * @param {RegExp} re
 * @param {{ nullable?: boolean }} [rule]
 * @returns {string | null}
 */
function pattern(o, k, re, { nullable = false } = {}) {
  if (nullable && has(o, k) && o[k] === null) return null;
  check(has(o, k) && typeof o[k] === 'string' && re.test(o[k]), k);
  return o[k];
}

/**
 * @param {Untrusted} o
 * @param {string} k
 * @returns {boolean}
 */
function bool(o, k) {
  check(has(o, k) && typeof o[k] === 'boolean', k);
  return o[k];
}

/**
 * @param {Untrusted} o
 * @returns {import('../../contracts/voice-protocol').Track[]}
 */
function tracks(o, k = 'tracks') {
  const v = o[k];
  check(Array.isArray(v) && v.length > 0 && v.every((t) => TRACKS.includes(t)) && new Set(v).size === v.length, k);
  return v;
}

/** @param {Untrusted} o */
function diarization(o) {
  check(isObj(o.diarization), 'diarization');
  const d = o.diarization;
  check(typeof d.provider === 'string' && chars(d.provider, 1) >= 1 && chars(d.provider, DIARIZATION_PROVIDER_MAX) <= DIARIZATION_PROVIDER_MAX, 'diarization');
  check(typeof d.model === 'string' && chars(d.model, DIARIZATION_MODEL_MAX) <= DIARIZATION_MODEL_MAX, 'diarization');
  check(typeof d.ready === 'boolean', 'diarization');
}

/** @param {Untrusted} o */
function status(o) {
  pattern(o, 'recording', MEETING_ID, { nullable: true });
  bool(o, 'dictating');
  // The screen a meeting gets when meeting.start leaves it out. An older Voice leaves it out.
  if (given(o, 'screenDefault')) oneOf(o, 'screenDefault', SCREENS);
  // The speaker labelling Voice uses now. An older Voice leaves it out; null counts as left out.
  if (given(o, 'diarization')) diarization(o);
}

// status.diarization as Rukoo keeps it: {provider, model, ready}, or null when Voice didn't say or said something
// that doesn't pass the checks. For a status.get answer too, which no check reads on its way in.
/**
 * @param {unknown} v
 * @returns {import('../../contracts/voice-protocol').Diarization | null}
 */
function diarizationOf(v) {
  if (!isObj(v)) return null;
  try {
    diarization({ diarization: v });
  } catch (err) {
    if (err instanceof Invalid) return null;
    throw err;
  }
  return { provider: v.provider, model: v.model, ready: v.ready };
}

// ---------- messages from Rukoo ----------

/** @param {Untrusted} m */
function hello(m) {
  int(m, 'protocol', 1);
  pattern(m, 'token', TOKEN);
  str(m, 'client', { min: 1, max: 64 });
  pattern(m, 'instance', INSTANCE, { nullable: true });
  int(m, 'after', 0);
  if (given(m, 'clientVersion')) str(m, 'clientVersion');
  if (given(m, 'protectReplay')) bool(m, 'protectReplay');
  if (given(m, 'commandsOnly')) bool(m, 'commandsOnly');
  // Rukoo's process id, so Voice can leave its windows out of a screen recording.
  if (given(m, 'pid')) int(m, 'pid', 1);
}

// sync.settings.set's settings, and the settings in sync.settings.get's result.
/** @param {Untrusted} o */
function syncSettings(o) {
  for (const k of SYNC_FIELDS) {
    str(o, k, { max: SYNC_FIELD_MAX });
    if (SYNC_REQUIRED.has(k)) check(o[k].trim() !== '', k);
  }
}

// sync.settings.get's result: the settings, or null while sync is off on that computer. Throws Invalid.
/**
 * @param {unknown} result
 * @returns {import('../../contracts/voice-protocol').SyncSettings | null}
 */
function syncSettingsResult(result) {
  check(isObj(result) && has(result, 'settings'), 'settings');
  if (result.settings === null) return null;
  check(isObj(result.settings), 'settings');
  syncSettings(result.settings);
  const out = /** @type {import('../../contracts/voice-protocol').SyncSettings} */ ({});
  for (const k of SYNC_FIELDS) out[k] = result.settings[k];
  return out;
}

/** @type {Record<string, Rule | undefined>} */
const COMMAND_ARGS = {
  'meeting.start': (a) => {
    if (given(a, 'title')) str(a, 'title', { max: TITLE_MAX });
    if (given(a, 'tracks')) tracks(a);
    if (given(a, 'screen')) oneOf(a, 'screen', SCREENS);
    // 16 KiB of compact JSON in UTF-8, as Voice measures it.
    if (given(a, 'context')) check(isObj(a.context) && Buffer.byteLength(JSON.stringify(a.context), 'utf8') <= CONTEXT_MAX, 'context');
  },
  'meeting.stop': (a) => pattern(a, 'meeting', MEETING_ID),
  'meeting.delete': (a) => pattern(a, 'meeting', MEETING_ID),
  'meeting.retry': (a) => pattern(a, 'meeting', MEETING_ID),
  'meeting.pause': (a) => pattern(a, 'meeting', MEETING_ID),
  'meeting.resume': (a) => pattern(a, 'meeting', MEETING_ID),
  'meeting.mark': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    if (given(a, 'label')) str(a, 'label', { max: LABEL_MAX });
  },
  'meeting.list': (a) => {
    if (given(a, 'limit')) int(a, 'limit', 1);
  },
  'meeting.get': (a) => pattern(a, 'meeting', MEETING_ID),
  'frame.get': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    int(a, 'at', 0);
  },
  'status.get': () => {},
  'sync.pull': () => {},
  'sync.settings.get': () => {},
  'sync.settings.set': (a) => {
    check(isObj(a.settings), 'settings');
    syncSettings(a.settings);
  },
  'clip.get': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    const start = int(a, 'start', 0);
    const end = int(a, 'end', 0);
    check(end >= start, 'end');
  },
  'meeting.protected': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    if (given(a, 'request')) str(a, 'request', { min: 1, max: 64 });
  },
  'screen.set': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    oneOf(a, 'screen', SCREENS);
    if (given(a, 'monitor')) str(a, 'monitor', { min: 1, max: 64 });
  },
  'screen.get': (a) => pattern(a, 'meeting', MEETING_ID),
  'screen.select': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    str(a, 'monitor', { min: 1, max: 64 });
  },
  'media.open': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    oneOf(a, 'kind', MEDIA_KINDS);
    int(a, 'start', 0);
    if (given(a, 'end')) {
      int(a, 'end', 0);
      check(a.end >= a.start && a.end - a.start <= MEDIA_SPAN_MAX, 'end');
    }
    if (given(a, 'piece')) bool(a, 'piece');
  },
  'media.read': (a) => {
    pattern(a, 'media', MEDIA_ID);
    int(a, 'offset', 0);
    int(a, 'length', 1);
    check(a.length <= MEDIA_READ_MAX, 'length');
  },
  'replay.freeze': (a) => check(int(a, 'seconds', 1) <= 300, 'seconds'),
  'replay.frame': (a) => {
    pattern(a, 'pin', REPLAY_PIN);
    check(int(a, 'index') < 300, 'index');
  },
  'replay.text': (a) => {
    pattern(a, 'pin', REPLAY_PIN);
    check(int(a, 'start') < 300, 'start');
  },
  'replay.release': (a) => pattern(a, 'pin', REPLAY_PIN),
  // What Rukoo owns of a meeting, for Voice to keep in the user's bucket.
  'meeting.data.set': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    check(isObj(a.data), 'data');
  },
  // Only the microphone splits: the call's voices are labelled while it records.
  'speakers.split': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    oneOf(a, 'track', SPLIT_TRACKS);
  },
  // Labels a finished meeting's voices on either track with the model Voice's Settings chose. force: run again over
  // labels the track already has.
  'speakers.diarize': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    oneOf(a, 'track', TRACKS);
    if (given(a, 'force')) bool(a, 'force');
  },
  // How a track's labelling stands, read only: it never starts a run or uploads audio.
  'speakers.status': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    oneOf(a, 'track', TRACKS);
  },
  // Only frame images are fetched ahead.
  'media.prefetch': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    oneOf(a, 'kind', PREFETCH_KINDS);
  },
  'media.keep': (a) => {
    pattern(a, 'meeting', MEETING_ID);
    if (given(a, 'keep')) bool(a, 'keep');
  }
};

/**
 * @param {Untrusted} m
 * @returns {Untrusted}
 */
function command(m) {
  str(m, 'id', { min: 1, max: 64 });
  str(m, 'command', { min: 1 });
  if (!given(m, 'args')) m = { ...m, args: {} };
  check(isObj(m.args), 'args');
  const args = COMMAND_ARGS[m.command];
  if (args) args(m.args);
  return m;
}

// ---------- messages from Voice ----------

/** @param {Untrusted} m */
function welcome(m) {
  int(m, 'protocol', 1);
  str(m, 'voiceVersion');
  pattern(m, 'instance', INSTANCE);
  int(m, 'head', 0);
  int(m, 'oldest', 0);
  oneOf(m, 'replay', ['partial', 'full', 'gap']);
  if (given(m, 'commandsOnly')) bool(m, 'commandsOnly');
  check(isObj(m.status), 'status');
  status(m.status);
}

/** @param {Untrusted} m */
function errorMessage(m) {
  str(m, 'code', { min: 1 });
  str(m, 'message');
}

/** @type {Record<string, Rule | undefined>} */
const EVENT_DATA = {
  status,
  'meeting.started': (d) => {
    str(d, 'title');
    int(d, 'startedAt', 0);
    tracks(d);
    oneOf(d, 'screen', SCREENS);
    oneOf(d, 'startedBy', ['voice', 'rukoo']);
    check(has(d, 'context') && (d.context === null || isObj(d.context)), 'context');
  },
  'meeting.starting': (d) => {
    oneOf(d, 'screen', SCREENS);
    if (given(d, 'request')) str(d, 'request', { min: 1, max: 64 });
  },
  'meeting.state': (d) => {
    const state = oneOf(d, 'state', STATES);
    int(d, 'at', 0);
    if (ENDED.has(state) || given(d, 'endedAt')) int(d, 'endedAt', 0);
    if (WITH_REASON.has(state)) str(d, 'reason', { min: 1 });
    else if (given(d, 'reason')) str(d, 'reason');
  },
  speaker: (d) => {
    str(d, 'id', { min: 1 });
    oneOf(d, 'track', TRACKS);
    str(d, 'label');
  },
  // A voice a new labelling of its track no longer has.
  'speaker.removed': (d) => str(d, 'id', { min: 1 }),
  passage: (d) => {
    str(d, 'id', { min: 1 });
    const track = oneOf(d, 'track', TRACKS);
    str(d, 'speaker', { nullable: true, min: 1 });
    const start = int(d, 'start', 0);
    const end = int(d, 'end', 0);
    check(end >= start, 'end');
    check(d.id === `${track}-${String(start).padStart(9, '0')}`, 'id');
    str(d, 'text');
    int(d, 'revision', 1);
    bool(d, 'dictation');
    str(d, 'language', { nullable: true });
  },
  'passage.removed': (d) => str(d, 'id', { min: 1 }),
  mark: (d) => {
    str(d, 'id', { min: 1 });
    str(d, 'kind', { min: 1 });
    const at = int(d, 'at', 0);
    if (d.until !== null) check(Number.isInteger(d.until) && d.until >= at, 'until');
    oneOf(d, 'track', MARK_TRACKS, { nullable: true });
    str(d, 'detail', { nullable: true });
    str(d, 'label', { nullable: true });
  },
  frame: (d) => {
    str(d, 'id', { min: 1 });
    int(d, 'at', 0);
    int(d, 'width', 0);
    int(d, 'height', 0);
    str(d, 'text');
  },
  'meeting.removed': (d) => { if (d.reason != null) str(d, 'reason', { min: 1, max: 64 }); },
  // What Rukoo owns of the meeting, as a computer's Rukoo last gave it: `writer` names whose copy it is.
  'meeting.data': (d) => {
    str(d, 'writer', { min: 1, max: 64 });
    check(isObj(d.data), 'data');
  }
};

/** @param {Untrusted} m */
function event(m) {
  int(m, 'seq', 1);
  str(m, 'event', { min: 1 });
  int(m, 'createdAt', 0);
  check(isObj(m.data), 'data');
  if (MEETING_EVENTS.has(m.event) || given(m, 'meeting')) pattern(m, 'meeting', MEETING_ID);
  const data = EVENT_DATA[m.event];
  if (data) data(m.data);
}

/** @param {Untrusted} m */
function reply(m) {
  str(m, 'id', { min: 1, max: 64 });
  bool(m, 'ok');
  if (m.ok) check(isObj(m.result), 'result');
  else {
    check(isObj(m.error), 'error');
    check(typeof m.error.code === 'string' && m.error.code !== '' && typeof m.error.message === 'string', 'error');
    check(!given(m.error, 'meeting') || (typeof m.error.meeting === 'string' && MEETING_ID.test(m.error.meeting)), 'error');
    // Why Voice can't, for the not_available of speakers.split and speakers.diarize: text when present.
    check(!given(m.error, 'reason') || typeof m.error.reason === 'string', 'error');
  }
}

/** @param {Untrusted} message */
function rolling(message) {
  check(int(message, 'request') <= 0xffffffff, 'request');
}

/** @type {Record<string, Record<string, (message: Untrusted) => Untrusted | void> | undefined>} */
const FROM = {
  rukoo: { hello, command, rolling },
  voice: { rolling, welcome, error: errorMessage, event, reply }
};

// from: who sent it, 'rukoo' or 'voice'. {ok: true, message} with a command's args defaulted to {}, or
// {ok: false, reason}.
/**
 * @param {string} from
 * @param {unknown} message
 * @returns {import('../../contracts/voice-protocol').Checked<'message', import('../../contracts/voice-protocol').RukooMessage | import('../../contracts/voice-protocol').VoiceMessage>}
 */
function validate(from, message) {
  try {
    check(isObj(message), 'type');
    const kinds = FROM[from];
    const kind = kinds && typeof message.type === 'string' && Object.prototype.hasOwnProperty.call(kinds, message.type) ? kinds[message.type] : null;
    check(kind, 'type');
    return { ok: true, message: /** @type {import('../../contracts/voice-protocol').RukooMessage | import('../../contracts/voice-protocol').VoiceMessage} */ (kind(message) || message) };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, reason: err.reason };
    throw err;
  }
}

// Where a cloud speaker labelling stands while it runs (a running result's stage): Voice uploads the track, waits in
// the service's queue, then the service labels it. Nemotron measures its progress in at and end and sends no stage.
/** @type {import('../../contracts/voice-protocol').SplitStage[]} */
const SPLIT_STAGES = ['uploading', 'queued', 'running'];

// A speakers.split, speakers.diarize or speakers.status reply's result, which a reply doesn't name, so the side that
// sent the command checks it: {ok: true, result} with optional null fields omitted, or {ok: false, reason}. Only
// speakers.status answers none (no run and no stored result for the track); the caller of the other two refuses it.
// generation: which completed labelling of the track a done result is, counting from 1, so a run that changed no
// voice can still be told apart from the result the track had before. An older Voice leaves it out.
/**
 * @param {unknown} result
 * @returns {import('../../contracts/voice-protocol').Checked<'result', import('../../contracts/voice-protocol').SplitResult>}
 */
function validateSplitResult(result) {
  try {
    check(isObj(result), 'result');
    const state = oneOf(result, 'state', ['running', 'done', 'none']);
    if (state === 'none') return { ok: true, result: { state } };
    if (state === 'running') {
      const at = int(result, 'at', 0);
      const end = int(result, 'end', 0);
      const stage = given(result, 'stage') ? oneOf(result, 'stage', SPLIT_STAGES) : null;
      return { ok: true, result: { state, at, end, ...(stage ? { stage } : {}) } };
    }
    const voices = int(result, 'voices', 1);
    /** @type {Extract<import('../../contracts/voice-protocol').SplitResult, { state: 'done' }>} */
    const out = { state, voices };
    if (given(result, 'engine')) out.engine = str(result, 'engine');
    if (given(result, 'model')) out.model = str(result, 'model');
    if (given(result, 'generation')) out.generation = int(result, 'generation', 1);
    return { ok: true, result: out };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, reason: err.reason };
    throw err;
  }
}

// A media.open reply's result, which a reply doesn't name, so the side that sent the command checks it: {ok: true,
// result} with more false when left out, or {ok: false, reason}. more is true when Voice ended a piece at a segment
// boundary and audio follows; an older Voice never sends it.
/**
 * @param {unknown} result
 * @returns {import('../../contracts/voice-protocol').Checked<'result', import('../../contracts/voice-protocol').MediaOpenResult>}
 */
function validateMediaOpen(result) {
  try {
    check(isObj(result), 'result');
    pattern(result, 'media', MEDIA_ID);
    if (!bool(result, 'ready')) return { ok: true, result: { media: result.media, ready: false } };
    str(result, 'type');
    int(result, 'size', 0);
    int(result, 'start', 0);
    int(result, 'end', 0);
    check(result.end >= result.start, 'end');
    if (given(result, 'more')) bool(result, 'more');
    return { ok: true, result: /** @type {import('../../contracts/voice-protocol').MediaOpenResult} */ ({ ...result, more: result.more === true }) };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, reason: err.reason };
    throw err;
  }
}

// The discovery file, parsed.
/**
 * @param {unknown} file
 * @returns {import('../../contracts/voice-protocol').Checked<'discovery', import('../../contracts/voice-protocol').Discovery>}
 */
function validateDiscovery(file) {
  try {
    check(isObj(file), 'file');
    const protocol = int(file, 'protocol', 1);
    const min = int(file, 'minProtocol', 1);
    check(min <= protocol, 'minProtocol');
    int(file, 'port', 1);
    check(file.port <= 65535, 'port');
    pattern(file, 'token', TOKEN);
    int(file, 'pid', 0);
    pattern(file, 'instance', INSTANCE);
    str(file, 'voiceVersion');
    int(file, 'startedAt', 0);
    return { ok: true, discovery: /** @type {import('../../contracts/voice-protocol').Discovery} */ (file) };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, reason: err.reason };
    throw err;
  }
}

// The highest version both ranges hold, or null. Ranges are [min, max].
/**
 * @param {[number, number]} rukoo
 * @param {[number, number]} voice
 * @returns {number | null}
 */
function negotiate(rukoo, voice) {
  const top = Math.min(rukoo[1], voice[1]);
  return top >= Math.max(rukoo[0], voice[0]) ? top : null;
}

// Which events Voice sends after welcome ("Connecting", the replay table). Voice's own logic; Rukoo's tests and the
// fake Voice use it.
/**
 * @param {string | null} helloInstance
 * @param {number} after
 * @param {string} instance
 * @param {number} head
 * @param {number} oldest
 * @returns {import('../../contracts/voice-protocol').ReplayPlan}
 */
function replayPlan(helloInstance, after, instance, head, oldest) {
  if (helloInstance !== instance || after > head) return { replay: 'full', from: oldest };
  if (after < oldest - 1) return { replay: 'gap', from: oldest };
  return { replay: 'partial', from: after + 1 };
}

/** @type {(v: unknown) => v is string} */
const isMeetingId = (v) => typeof v === 'string' && MEETING_ID.test(v);

module.exports = {
  PROTOCOL,
  MIN_PROTOCOL,
  VOICE_MESSAGE_MAX,
  RUKOO_MESSAGE_MAX,
  DISCOVERY_MAX,
  TITLE_MAX,
  LABEL_MAX,
  CONTEXT_MAX,
  TRACKS,
  SCREENS,
  STATES,
  ERROR_CODES,
  MEETING_EVENTS,
  MEDIA_KINDS,
  PREFETCH_KINDS,
  MEDIA_ID,
  MEDIA_SPAN_MAX,
  MEDIA_READ_MAX,
  SPLIT_TRACKS,
  SPLIT_STAGES,
  SYNC_FIELDS,
  Invalid,
  diarizationOf,
  syncSettingsResult,
  validate,
  validateSplitResult,
  validateMediaOpen,
  validateDiscovery,
  negotiate,
  replayPlan,
  isMeetingId
};
