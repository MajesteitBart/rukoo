'use strict';

// Rukoo's real bridge client against Voice's real bridge server (the voice-bridge `serve` example).
// Needs only Node 22+ built-ins (no npm packages) so the Voice CI job can run it without `npm ci`.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const readline = require('readline');
const { spawn, spawnSync } = require('child_process');
const { VoiceBridge } = require('../src/main/voice/bridge');
const { VoiceStore } = require('../src/main/voice/store');
const { tempDir } = require('./tmp');

const VOICE = path.join(__dirname, '..', 'voice');
const FAST = { backoffMs: [50], pollMs: 50, heartbeatMs: 0, commandTimeoutMs: 15000 };
const WAIT_MS = 20000;

async function until(check, what, ms = WAIT_MS) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

function serveExe() {
  if (process.env.RUKOO_VOICE_SERVE_EXE) return process.env.RUKOO_VOICE_SERVE_EXE;
  const built = spawnSync('cargo', ['build', '-p', 'voice-bridge', '--example', 'serve', '--message-format=json'], {
    cwd: VOICE,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  assert.equal(built.status, 0, `cargo build failed:\n${built.stderr}`);
  for (const line of built.stdout.split('\n')) {
    let msg;
    try { msg = JSON.parse(line); } catch (_) { continue; }
    if (msg.reason === 'compiler-artifact' && msg.target && msg.target.name === 'serve' && msg.executable) return msg.executable;
  }
  throw new Error('cargo built no serve example');
}

class Serve {
  constructor(exe, discovery, data) {
    this.child = spawn(exe, [discovery, data], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    this.lines = [];
    this.waiting = [];
    readline.createInterface({ input: this.child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      const next = this.waiting.shift();
      if (next) next(msg);
      else this.lines.push(msg);
    });
    this.exited = new Promise((resolve) => this.child.on('exit', (code) => resolve(code)));
  }
  next() {
    if (this.lines.length) return Promise.resolve(this.lines.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('serve did not answer')), WAIT_MS);
      this.waiting.push((msg) => { clearTimeout(timer); resolve(msg); });
    });
  }
  async send(request) {
    this.child.stdin.write(`${JSON.stringify(request)}\n`);
    const answer = await this.next();
    assert.equal(answer.ok, true, JSON.stringify(answer));
    return answer;
  }
  kill() { if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill(); }
}

function connect(t, file, store, cursor = () => store.cursor()) {
  const r = { events: [], invalid: [], welcomes: [] };
  r.bridge = new VoiceBridge({ file, clientVersion: '9.9.9', cursor, ...FAST });
  r.bridge.on('welcome', (msg) => { r.welcomes.push(msg); store.welcome(msg); });
  r.bridge.on('event', (ev) => { r.events.push(ev); store.apply(ev); });
  r.bridge.on('invalid', (bad) => r.invalid.push(bad));
  r.bridge.start();
  t.after(() => r.bridge.close());
  return r;
}

describe('Native bridge interoperability', () => {
  test('stream a native Voice meeting into the desktop store and resume from its cursor', {
    skip: process.env.RUKOO_VOICE_INTEROP === '1' ? false : 'set RUKOO_VOICE_INTEROP=1 to run the native Voice bridge',
    timeout: 600000
  }, async (t) => {
    const dir = tempDir('rukoo-voice-interop-');
    const file = path.join(dir, 'bridge.json');
    const voice = new Serve(serveExe(), file, path.join(dir, 'voice-data'));
    t.after(() => voice.kill());
    const ready = await voice.next();
    assert.equal(ready.ready, true);
    const { meeting, head } = await voice.send({ op: 'script' });
    const store = new VoiceStore({ dataDir: path.join(dir, 'store') });
    t.after(() => store.close());
    const initial = connect(t, file, store);
    await until(() => initial.events.length === head, 'full native replay');
    assert.equal(initial.welcomes[0].instance, ready.instance);
    assert.deepEqual(initial.events.map((event) => event.seq), Array.from({ length: head }, (_, i) => i + 1));
    const snapshot = await initial.bridge.command('meeting.get', { meeting });
    assert.equal(snapshot.meeting.id, meeting);
    assert.equal(store.applySnapshot(meeting, snapshot), null);
    initial.bridge.close();
    const live = await voice.send({ op: 'passage', meeting, start: 20000, text: 'After reconnect' });
    const resumed = connect(t, file, store);
    await until(() => resumed.events.some((e) => e.seq === live.seq), 'incremental replay');
    assert.deepEqual(resumed.events.map((e) => e.seq), [live.seq]);
    assert.deepEqual(resumed.invalid, []);
    assert.deepEqual(initial.invalid, []);
  });
});
