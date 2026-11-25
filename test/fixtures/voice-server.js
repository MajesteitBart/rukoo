'use strict';

// A fake Rukoo Voice for the bridge tests: the WebSocket side of voice/PROTOCOL.md, written by hand (Node has a
// WebSocket client but no server, and the repo has no ws dependency). It does the upgrade, frames text, ping and
// close, keeps an event log with sequence numbers, plans the replay like Voice does and answers commands. Tests
// script it: append events, remove old ones for a gap, change the instance, keep a command unanswered, cut a
// connection halfway through a message, or leave a stale discovery file behind. media.open and media.read serve
// synthetic media (syntheticMedia below), byte for byte what Voice's serve example serves. speakers.diarize follows a
// script a test sets in `diarize`.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { validate, replayPlan, PROTOCOL } = require('../../src/main/voice/protocol');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const b64u = (bytes) => crypto.randomBytes(bytes).toString('base64url');
// The speaker labelling a fake Voice's Settings chose (status.diarization), unless a test picks another or none.
const DIARIZATION = { provider: 'nemotron', model: 'nemotron-3-diarization', ready: true };
// How much meeting time a labelling's progress counts through (speakers.diarize's running answers).
const DIARIZE_SPAN_MS = 60000;

function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

// One client connection: reads masked frames, writes plain ones.
class Peer {
  constructor(server, socket) {
    this.server = server;
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.hello = null;
    this.closed = false;
    socket.on('data', (chunk) => this.read(chunk));
    socket.on('close', () => {
      this.closed = true;
      server.peers.delete(this);
    });
    socket.on('error', () => {});
  }

  read(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      let len = b1 & 0x7f;
      let at = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        len = Number(this.buffer.readBigUInt64BE(2));
        at = 10;
      }
      const masked = (b1 & 0x80) !== 0;
      const need = at + (masked ? 4 : 0) + len;
      if (this.buffer.length < need) return;
      const mask = masked ? this.buffer.subarray(at, at + 4) : null;
      const payload = Buffer.from(this.buffer.subarray(at + (masked ? 4 : 0), need));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      this.buffer = this.buffer.subarray(need);
      this.onFrame(b0 & 0x80, b0 & 0x0f, payload);
    }
  }

  onFrame(fin, opcode, payload) {
    if (opcode === 0x8) {
      if (!this.closed) this.socket.end(frame(0x8, payload.subarray(0, 2)));
      this.closed = true;
      return;
    }
    if (opcode === 0x9) return this.socket.write(frame(0xa, payload));
    if (opcode === 0xa) return;
    this.fragments.push(payload);
    if (!fin) return;
    const text = Buffer.concat(this.fragments).toString('utf8');
    this.fragments = [];
    this.server.onText(this, text);
  }

  send(message) {
    if (this.closed) return;
    this.socket.write(frame(0x1, Buffer.from(JSON.stringify(message), 'utf8')));
  }

  close(code, reason = '') {
    if (this.closed) return;
    this.closed = true;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    this.socket.end(frame(0x8, body));
  }

  // The connection dies halfway through a message: half a frame, then nothing.
  cut(message) {
    const whole = frame(0x1, Buffer.from(JSON.stringify(message), 'utf8'));
    this.closed = true;
    this.socket.write(whole.subarray(0, Math.max(3, Math.floor(whole.length / 2))), () => this.socket.destroy());
  }
}

class FakeVoice {
  // file: where the discovery file goes. instance and token: fixed values, or fresh ones. diarization: the speaker
  // labelling the status names, or null for an older Voice's status without it.
  constructor({ file, instance = b64u(16), token = b64u(32), protocol = PROTOCOL, minProtocol = 1, helloTimeoutMs = 5000, diarization = DIARIZATION } = {}) {
    this.file = file;
    this.instance = instance;
    this.token = token;
    this.protocol = protocol;
    this.minProtocol = minProtocol;
    this.helloTimeoutMs = helloTimeoutMs;
    this.events = [];
    this.head = 0;
    this.status = { recording: null, dictating: false, ...(diarization ? { diarization: { ...diarization } } : {}) };
    this.peers = new Set();
    this.hellos = [];
    this.commands = [];
    this.upgrades = [];
    // Commands left unanswered, for timeouts. handlers: replies a test sets per command.
    this.silent = new Set();
    this.handlers = {};
    // Bucket sync as sync.settings.get and sync.settings.set see it: the settings, or null while sync is off; the
    // refusal a set answers with while a test sets one; how long a set takes. A test refuses a get with a handler.
    this.syncSettings = null;
    this.syncRefusal = null;
    this.syncSetMs = 0;
    this.server = null;
    this.port = null;
    this.nextMeeting = 0;
    // media.open's files by id ({ file, ready }) and their ids by arguments.
    this.media = new Map();
    this.mediaIds = new Map();
    // media.keep: each meeting's { keep, have, total, stalled }; a meeting without one has all its media here.
    this.keeps = new Map();
    // media.open with piece: audio ends at the next multiple of this many ms, as a segment from the bucket would; 0
    // gives the whole range, as for audio on this computer.
    this.pieceMs = 0;
    // Where the recorded audio ends, in meeting ms: media.open cuts an audio range to it, as Voice does, and answers
    // not_found from there on. null: the audio runs on past every range.
    this.audioEndMs = null;
    // speakers.diarize's script: {steps, voices, engine, model, events, error, stages}. steps: how many answers say
    // running before done (a test can lower it while one runs). events(meeting, track): what Voice sends before it
    // answers done, such as speaker, passage and speaker.removed events, called once per run with the fake as this.
    // error: the error every answer gives, {code, reason?, message?}. stages: a cloud service's stages, such as
    // ['uploading', 'queued', 'running']: each running answer says the next one (the last one repeats) with at and end
    // 0, as Voice's pyannoteAI adapter does, and steps defaults to their number. Left out: done with one voice after
    // one running answer that measures its progress, as Nemotron does.
    this.diarize = null;
    // speakers.split's script, the same shape, for a Voice that splits the microphone; null: an older Voice that
    // doesn't know speakers.split, unless a test sets a handler.
    this.split = null;
    // The runs by command, meeting and track: {polls, done, answer}. Voice keeps them in memory: restart() drops them.
    this.diarizeJobs = new Map();
    // The stored result of each command's track, by the same key, as Voice keeps it on disk across a restart:
    // {voices, engine, model, generation}.
    this.labels = new Map();
    // Each track's completed labellings so far, by `${meeting}:${track}`: a done answer names the count as its
    // generation, unless namesGeneration is false for an older Voice that names none.
    this.generations = new Map();
    this.namesGeneration = true;
  }

  // Voice quits and starts again: the runs it held in memory are gone, the stored results stay, and the connections
  // drop. The discovery file stays, so Rukoo connects again at once unless the test removes it first.
  restart() {
    this.diarizeJobs.clear();
    this.drop();
  }

  async listen(port = 0) {
    this.server = http.createServer((req, res) => res.writeHead(404).end());
    this.server.on('upgrade', (req, socket) => this.upgrade(req, socket));
    await new Promise((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    this.port = this.server.address().port;
    return this;
  }

  upgrade(req, socket) {
    this.upgrades.push({ url: req.url, headers: req.headers });
    const origin = req.headers.origin;
    // Voice refuses any Origin: Rukoo's main process sends none, and a page can send "null" or file://.
    if (origin !== undefined) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    if (req.url !== '/bridge' || String(req.headers.upgrade).toLowerCase() !== 'websocket') {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const peer = new Peer(this, socket);
    if (this.peers.size >= 4) {
      peer.send({ type: 'error', code: 'too_many_clients', message: 'Four clients are already connected.' });
      peer.close(4004);
      return;
    }
    this.peers.add(peer);
    peer.timer = setTimeout(() => {
      if (peer.hello) return;
      peer.send({ type: 'error', code: 'hello_timeout', message: 'No hello.' });
      peer.close(4003);
    }, this.helloTimeoutMs);
  }

  onText(peer, text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch (_) {
      return;
    }
    if (!peer.hello) {
      clearTimeout(peer.timer);
      const res = validate('rukoo', message);
      if (!res.ok || message.type !== 'hello') {
        peer.send({ type: 'error', code: 'hello_timeout', message: 'hello comes first.' });
        return peer.close(4003);
      }
      this.hellos.push(message);
      if (message.token !== this.token) {
        peer.send({ type: 'error', code: 'bad_token', message: "The token doesn't match." });
        return peer.close(4001);
      }
      if (message.protocol < this.minProtocol || message.protocol > this.protocol) {
        peer.send({ type: 'error', code: 'unsupported_protocol', message: 'No.' });
        return peer.close(4002);
      }
      peer.hello = message;
      // A hello without hideWindows hides the windows of its pid, as an older Rukoo's did.
      peer.hideWindows = message.hideWindows !== false;
      const oldest = this.oldest();
      const plan = replayPlan(message.instance, message.after, this.instance, this.head, oldest);
      peer.send({ type: 'welcome', protocol: message.protocol, voiceVersion: '0.1.0', instance: this.instance, head: this.head, oldest, replay: plan.replay, status: this.status });
      for (const e of this.events) if (e.seq >= plan.from) peer.send(e);
      return;
    }
    if (message.type !== 'command') return;
    const res = validate('rukoo', message);
    if (!res.ok) {
      if (typeof message.id === 'string') peer.send({ type: 'reply', id: message.id, ok: false, error: { code: 'bad_request', message: res.reason } });
      return;
    }
    this.commands.push(res.message);
    if (this.silent.has(res.message.command)) return;
    const handler = this.handlers[res.message.command] || DEFAULTS[res.message.command];
    let out;
    try {
      out = handler ? handler.call(this, res.message.args, peer) : { error: { code: 'unknown_command', message: res.message.command } };
    } catch (err) {
      out = { error: { code: err.code || 'failed', message: err.message, ...(err.meeting ? { meeting: err.meeting } : {}) } };
    }
    const answer = (out) => {
      if (out && out.error) peer.send({ type: 'reply', id: res.message.id, ok: false, error: out.error });
      else peer.send({ type: 'reply', id: res.message.id, ok: true, result: out || {} });
    };
    // A handler may answer later, as sync.settings.set does while it tests the bucket.
    if (out && typeof out.then === 'function') out.then(answer, (err) => answer({ error: { code: err.code || 'failed', message: err.message } }));
    else answer(out);
  }

  oldest() {
    return this.events.length ? this.events[0].seq : this.head + 1;
  }

  // What a Mac Voice's screen process would leave out and keep in from the connected Rukoo clients: their pids, split
  // by hideWindows, with a pid that one connection hides and another shows hidden (Handle::rukoo_windows in
  // voice-bridge).
  rukooWindows() {
    const hidden = new Set();
    const shown = new Set();
    for (const p of this.peers) {
      if (!p.hello || p.closed || p.hello.client !== 'rukoo' || !Number.isInteger(p.hello.pid)) continue;
      (p.hideWindows ? hidden : shown).add(p.hello.pid);
    }
    for (const pid of hidden) shown.delete(pid);
    const sorted = (set) => [...set].sort((a, b) => a - b);
    return { hidden: sorted(hidden), shown: sorted(shown) };
  }

  // Stores an event and pushes it to every client that said hello.
  append(event, meeting, data, { push = true } = {}) {
    const e = { type: 'event', seq: ++this.head, event, ...(meeting ? { meeting } : {}), createdAt: Date.now(), data };
    this.events.push(e);
    if (event === 'status') this.status = data;
    // Voice's status is what its controller records now, so the welcome follows the meetings' states as Voice's does.
    if (event === 'meeting.state' && ['recording', 'paused'].includes(data.state)) this.status = { ...this.status, recording: meeting };
    else if (event === 'meeting.state' && this.status.recording === meeting) this.status = { ...this.status, recording: null };
    if (push) for (const p of this.peers) if (p.hello) p.send(e);
    return e;
  }

  // Drops stored events up to seq, as Voice does when it deletes a meeting: the next hello behind them is a gap.
  forget(upTo) {
    this.events = this.events.filter((e) => e.seq > upTo);
  }

  // A new data folder: a new instance and sequence numbers from 1.
  reset() {
    this.instance = b64u(16);
    this.events = [];
    this.head = 0;
  }

  meetingId() {
    const d = new Date(Date.UTC(2026, 9, 30, 9, 0, this.nextMeeting++));
    const stamp = d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    return `m-${stamp}-${crypto.randomBytes(2).toString('hex')}`;
  }

  // A snapshot of a meeting from the stored events, as meeting.get answers.
  snapshot(id) {
    const own = this.events.filter((e) => e.meeting === id);
    const started = own.find((e) => e.event === 'meeting.started');
    if (!started) return null;
    let state = { state: 'recording', at: 0 };
    const speakers = new Map();
    const passages = new Map();
    const marks = new Map();
    const frames = new Map();
    for (const e of own) {
      if (e.event === 'meeting.state') state = e.data;
      if (e.event === 'speaker') speakers.set(e.data.id, e.data);
      if (e.event === 'passage') passages.set(e.data.id, e.data);
      if (e.event === 'passage.removed') passages.delete(e.data.id);
      if (e.event === 'mark') marks.set(e.data.id, e.data);
      if (e.event === 'frame') frames.set(e.data.id, e.data);
    }
    return {
      meeting: { ...started.data, id, state: state.state, endedAt: state.endedAt || null },
      speakers: [...speakers.values()],
      passages: [...passages.values()],
      marks: [...marks.values()],
      frames: [...frames.values()].sort((a, b) => a.at - b.at),
      head: this.head
    };
  }

  discovery(overrides = {}) {
    return { protocol: this.protocol, minProtocol: this.minProtocol, port: this.port, token: this.token, pid: process.pid, instance: this.instance, voiceVersion: '0.1.0', startedAt: Date.now(), ...overrides };
  }

  // Written to a temporary name and renamed into place, as Voice does.
  writeDiscovery(overrides = {}) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.discovery(overrides)), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  removeDiscovery() {
    fs.rmSync(this.file, { force: true });
  }

  // Every connection dies; with message set, halfway through sending it.
  drop(message = null) {
    for (const p of [...this.peers]) {
      if (message) p.cut(message);
      else p.socket.destroy();
    }
    this.peers.clear();
  }

  // Voice quits: close code 1001 and the server stops.
  async close() {
    for (const p of [...this.peers]) p.close(1001);
    this.peers.clear();
    if (this.server) await new Promise((resolve) => this.server.close(() => resolve()));
    this.server = null;
  }
}

const DEFAULTS = {
  'status.get'() {
    return this.status;
  },
  // Voice looks in the bucket on its own; what it finds arrives as ordinary events.
  'sync.pull'() {
    return {};
  },
  'sync.settings.get'() {
    return { settings: this.syncSettings };
  },
  // Uses the settings as Voice's Settings would: a refusal leaves everything as it was.
  async 'sync.settings.set'(args) {
    if (this.syncSetMs) await new Promise((resolve) => setTimeout(resolve, this.syncSetMs));
    if (this.syncRefusal) return { error: this.syncRefusal };
    this.syncSettings = { ...args.settings };
    return {};
  },
  // Voice keeps what Rukoo owns of the meeting and gives it back as this computer's copy.
  'meeting.data.set'(args) {
    if (!this.snapshot(args.meeting)) return { error: { code: 'not_found', message: 'No such meeting.' } };
    this.dataSets = [...(this.dataSets || []), args];
    this.append('meeting.data', args.meeting, { writer: 'local', data: args.data });
    return {};
  },
  // Voice fetches the frame images in the background; nothing here to fetch.
  'media.prefetch'(args) {
    if (!this.snapshot(args.meeting)) return { error: { code: 'not_found', message: 'No such meeting.' } };
    return {};
  },
  // Keeping a meeting downloads nothing here: a kept meeting has all of its media at once, unless a test set keeps.
  'media.keep'(args) {
    if (!this.snapshot(args.meeting)) return { error: { code: 'not_found', message: 'No such meeting.' } };
    const now = this.keeps.get(args.meeting) || { keep: false, have: 1000000, total: 1000000, stalled: false };
    if (typeof args.keep === 'boolean') this.keeps.set(args.meeting, { ...now, keep: args.keep });
    return { ...now, ...(this.keeps.get(args.meeting) || {}) };
  },
  'meeting.get'(args) {
    const snap = this.snapshot(args.meeting);
    if (!snap) return { error: { code: 'not_found', message: 'No such meeting.' } };
    return snap;
  },
  'meeting.list'(args) {
    const ids = [...new Set(this.events.filter((e) => e.event === 'meeting.started').map((e) => e.meeting))].reverse();
    return { meetings: ids.slice(0, args.limit || 50).map((id) => this.snapshot(id).meeting) };
  },
  'meeting.start'(args) {
    if (this.status.recording) return { error: { code: 'busy', message: 'A meeting is already recording.', meeting: this.status.recording } };
    const id = this.meetingId();
    const startedAt = Date.now();
    const screen = args.screen || this.status.screenDefault || 'off';
    this.append('meeting.started', id, { title: args.title || '', startedAt, tracks: args.tracks || ['mic', 'call'], screen, startedBy: 'rukoo', context: args.context || null });
    this.append('meeting.state', id, { state: 'recording', at: 0 });
    // A status keeps the fields it had, screenDefault among them, as Voice's does.
    this.append('status', null, { ...this.status, recording: id, dictating: false });
    return { meeting: id };
  },
  'meeting.stop'(args) {
    if (this.status.recording !== args.meeting) return { error: { code: 'not_recording', message: 'Not recording.' } };
    this.append('meeting.state', args.meeting, { state: 'processing', at: 1000, endedAt: Date.now(), reason: 'rukoo' });
    this.append('status', null, { ...this.status, recording: null, dictating: false });
    return {};
  },
  'meeting.delete'(args) {
    const snap = this.snapshot(args.meeting);
    if (!snap) return { error: { code: 'not_found', message: 'No such meeting.' } };
    if (this.status.recording === args.meeting || ['recording', 'paused', 'processing'].includes(snap.meeting.state)) return { error: { code: 'busy', message: 'The meeting is still recording or saving.' } };
    this.events = this.events.filter((e) => e.meeting !== args.meeting);
    this.append('meeting.removed', args.meeting, { reason: 'user' });
    return {};
  },
  // Transcribes a failed meeting again: processing with the reason retry at once, done a moment later.
  'meeting.retry'(args) {
    const snap = this.snapshot(args.meeting);
    if (!snap) return { error: { code: 'not_found', message: 'No such meeting.' } };
    const last = this.events.filter((e) => e.meeting === args.meeting && e.event === 'meeting.state').pop();
    const { state, at = 0, endedAt = Date.now() } = (last && last.data) || snap.meeting;
    if (this.status.recording === args.meeting || state === 'recording' || state === 'paused') return { error: { code: 'busy', message: 'The meeting is still recording.', meeting: args.meeting } };
    if (state === 'done') return { error: { code: 'not_available', message: "The meeting's transcript is complete." } };
    if (state === 'failed') {
      this.append('meeting.state', args.meeting, { state: 'processing', at, endedAt, reason: 'retry' });
      setTimeout(() => this.append('meeting.state', args.meeting, { state: 'done', at, endedAt }), 1500);
    }
    return {};
  },
  'meeting.mark'(args) {
    if (this.status.recording !== args.meeting) return { error: { code: 'not_recording', message: 'Not recording.' } };
    const n = this.events.filter((e) => e.event === 'mark').length + 1;
    this.append('mark', args.meeting, { id: `k-${n}`, kind: 'user', at: 1000, until: null, track: null, detail: null, label: args.label || null });
    return { mark: `k-${n}`, at: 1000 };
  },
  'frame.get'() {
    return { error: { code: 'not_available', message: "The meeting didn't record the screen." } };
  },
  // The screen commands answer as for a meeting that records no screen; tests set handlers for the rest.
  'clip.get'() {
    return { error: { code: 'not_available', message: "The meeting didn't record video." } };
  },
  'meeting.protected'() {
    return {};
  },
  // This connection's hideWindows changes, as in Voice's bridge server.
  'windows.hide'(args, peer) {
    peer.hideWindows = args.hide;
    return {};
  },
  'screen.get'() {
    return { error: { code: 'not_available', message: 'The meeting records no screen.' } };
  },
  'screen.select'() {
    return { error: { code: 'not_available', message: 'The meeting records no screen.' } };
  },
  // The first media.open for new arguments answers ready: false and the next one ready: true, so every test goes
  // through Rukoo's polling. The same arguments keep their id; a frame ignores `end`.
  'media.open'(args) {
    if (!this.snapshot(args.meeting)) return { error: { code: 'not_found', message: 'No such meeting.' } };
    const audio = args.kind === 'audio' && Number.isInteger(args.end);
    if (audio && this.audioEndMs !== null && args.start >= this.audioEndMs) return { error: { code: 'not_found', message: 'Nothing was recorded at that time.' } };
    const end = audio && this.audioEndMs !== null ? Math.min(args.end, this.audioEndMs) : args.end;
    const boundary = audio && args.piece === true && this.pieceMs > 0 ? (Math.floor(args.start / this.pieceMs) + 1) * this.pieceMs : null;
    const cut = boundary !== null && boundary < end;
    const file = syntheticMedia(audio ? { ...args, end: cut ? boundary : end } : args);
    if (file.error) return file;
    const key = JSON.stringify([args.meeting, args.kind, args.start, args.kind === 'frame' || args.end === undefined ? null : args.end, args.piece === true]);
    const id = this.mediaIds.get(key);
    if (!id) {
      const media = `md-${b64u(16)}`;
      this.mediaIds.set(key, media);
      this.media.set(media, { file, ready: false });
      return { media, ready: false };
    }
    const prepared = this.media.get(id);
    prepared.ready = true;
    const answer = { media: id, ready: true, type: file.type, size: file.size, start: file.start, end: file.end };
    // more: the piece ended at a segment boundary and audio follows. When the asked range runs past the recording,
    // the file ends with the recording and more is left out, as a real Voice does.
    if (cut) answer.more = true;
    return answer;
  },
  'media.read'(args) {
    const prepared = this.media.get(args.media);
    if (!prepared) return { error: { code: 'not_found', message: 'There is no media with that id.' } };
    if (!prepared.ready) return { error: { code: 'bad_request', message: "The media isn't ready yet." } };
    return { offset: args.offset, data: prepared.file.bytes(args.offset, args.length).toString('base64') };
  },
  // Labels a finished meeting's track as the script in this.diarize says: running answers while it works, then the
  // script's events, then done. Asked again after done it answers done at once, as Voice does; force starts a new run.
  'speakers.diarize'(args) {
    return scripted.call(this, 'diarize', this.diarize, args);
  },
  // How the track's labelling stands, read only: the run Voice holds goes on (each answer counts as a poll, as time
  // would move it), and without one the stored result, or none. Never starts a run.
  'speakers.status'(args) {
    return scripted.call(this, 'diarize', this.diarize, args, { status: true });
  },
  // Splits the microphone as the script in this.split says, the same way, without force. Without a script, an older
  // Voice that doesn't know the command.
  'speakers.split'(args) {
    if (!this.split) return { error: { code: 'unknown_command', message: 'speakers.split' } };
    return scripted.call(this, 'split', this.split, args);
  }
};

// The plan a script (this.diarize, this.split) gives, with its defaults.
function planOf(script) {
  const plan = { steps: 1, voices: 1, engine: null, model: null, events: null, error: null, stages: null, ...(script || {}) };
  if (plan.stages && !(script && 'steps' in script)) plan.steps = plan.stages.length;
  return plan;
}

// One answer of a speakers.diarize or speakers.split run, with the fake as this. command: which of the two, whose
// done leaves out engine and model for speakers.split. status: speakers.status, which follows a run but never starts
// one. Without a run in memory, as after restart(), a command without force answers with the stored result.
function scripted(command, script, args, { status = false } = {}) {
  const plan = planOf(script);
  if (plan.error && !status) return { error: { message: "Voice can't label the voices.", ...plan.error } };
  const snap = this.snapshot(args.meeting);
  if (!snap) return { error: { code: 'not_found', message: 'No such meeting.' } };
  if (!['done', 'failed'].includes(snap.meeting.state)) return { error: { code: 'busy', message: 'The meeting is still recording or processing.', meeting: args.meeting } };
  const key = `${command}:${args.meeting}:${args.track}`;
  let job = this.diarizeJobs.get(key);
  const stored = this.labels.get(key);
  if (status && !job) return stored ? doneAnswer.call(this, command, stored) : { state: 'none' };
  if (status && plan.error) return { error: { message: "Voice can't label the voices.", ...plan.error } };
  if (!job && stored && args.force !== true) return doneAnswer.call(this, command, stored);
  if (!job || (args.force === true && job.done)) {
    job = { polls: 0, done: false };
    this.diarizeJobs.set(key, job);
  }
  if (!job.done && job.polls < plan.steps) {
    job.polls += 1;
    if (plan.stages) return { state: 'running', at: 0, end: 0, stage: plan.stages[Math.min(job.polls - 1, plan.stages.length - 1)] };
    return { state: 'running', at: Math.floor(((job.polls - 1) / plan.steps) * DIARIZE_SPAN_MS), end: DIARIZE_SPAN_MS };
  }
  if (!job.done) finishRun.call(this, job, plan, args.meeting, args.track, key);
  // The stored result: what the run found, also when a test changed the script since.
  return doneAnswer.call(this, command, job.answer);
}

// A done answer with a stored result; the generation unless this fake plays an older Voice.
function doneAnswer(command, { voices, engine, model, generation }) {
  const gen = this.namesGeneration ? { generation } : {};
  if (command === 'split') return { state: 'done', voices, ...gen };
  return { state: 'done', voices, ...(engine ? { engine } : {}), ...(model ? { model } : {}), ...gen };
}

function finishRun(job, plan, meeting, track, key) {
  const counted = `${meeting}:${track}`;
  const generation = (this.generations.get(counted) || 0) + 1;
  this.generations.set(counted, generation);
  job.done = true;
  job.answer = { voices: plan.voices, engine: plan.engine, model: plan.model, generation };
  this.labels.set(key, job.answer);
  if (plan.events) plan.events.call(this, meeting, track);
}

// Voice finishes the speakers.diarize run of a meeting's track on its own, as it does while no Rukoo is connected:
// the run's events go into the log, and the next command without force answers done with its result.
FakeVoice.prototype.finishDiarize = function (meeting, track) {
  const job = this.diarizeJobs.get(`diarize:${meeting}:${track}`);
  if (!job || job.done) throw new Error('no speakers.diarize run to finish');
  finishRun.call(this, job, planOf(this.diarize), meeting, track, `diarize:${meeting}:${track}`);
};

// ---------- synthetic media ----------

// voice/crates/voice-bridge/examples/serve.rs serves the same bytes, so test/voice-interop.test.js can compare them.
const SAMPLE_RATE = 16000;
const FRAME_LEN = 107;
const FRAME_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);

// The canonical 44-byte header for `samples` samples of 16 kHz mono 16-bit PCM, as Voice's segment_header writes it.
function wavHeader(samples) {
  const data = Math.min(samples, Math.floor((0xffffffff - 36) / 2)) * 2;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + data, 4);
  h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(SAMPLE_RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(data, 40);
  return h;
}

// The bytes of a file of `size` from `offset`, at most `length` of them; none past the end.
function piece(size, offset, length, byteAt) {
  const end = Math.min(offset + length, size);
  const from = Math.min(offset, end);
  const out = Buffer.alloc(end - from);
  for (let i = from; i < end; i++) out[i - from] = byteAt(i);
  return out;
}

// Sample k (from 0) of the audio is (k mod 64) * 512 - 16384, little-endian.
function sampleByte(i) {
  const k = Math.floor((i - 44) / 2);
  const sample = ((k % 64) * 512 - 16384) & 0xffff;
  return (i - 44) % 2 === 0 ? sample & 0xff : sample >> 8;
}

// The file media.open prepares for { kind, start, end }: { type, start, end, size, bytes(offset, length) }, or the
// { error } Voice answers.
// - audio: the WAV header for (end - start) * 16 samples, then the samples; size 44 + (end - start) * 32.
// - frame: 107 bytes, FF D8 FF E0 00 10 'JFIF' 00, zeros, FF D9, at `start` rounded down to a whole second.
// - video: not_available.
function syntheticMedia({ kind, start, end }) {
  if (kind === 'audio') {
    if (!Number.isInteger(end)) return { error: { code: 'bad_request', message: '`end` is required for audio.' } };
    const header = wavHeader((end - start) * 16);
    const size = 44 + (end - start) * 32;
    return { type: 'audio/wav', start, end, size, bytes: (offset, length) => piece(size, offset, length, (i) => (i < 44 ? header[i] : sampleByte(i))) };
  }
  if (kind === 'frame') {
    const at = Math.floor(start / 1000) * 1000;
    const byteAt = (i) => (i < FRAME_HEAD.length ? FRAME_HEAD[i] : i === FRAME_LEN - 2 ? 0xff : i === FRAME_LEN - 1 ? 0xd9 : 0);
    return { type: 'image/jpeg', start: at, end: at, size: FRAME_LEN, bytes: (offset, length) => piece(FRAME_LEN, offset, length, byteAt) };
  }
  return { error: { code: 'not_available', message: "This meeting didn't record video." } };
}

async function startVoiceServer(options) {
  return new FakeVoice(options).listen();
}

// DEFAULTS: what each command does unless a test sets its own handler, for a handler that changes some answers only.
module.exports = { FakeVoice, startVoiceServer, syntheticMedia, DEFAULTS, DIARIZATION };
