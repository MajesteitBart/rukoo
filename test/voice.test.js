'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

describe("Bridge protocol", () => {
  const fs = require('fs');
  const path = require('path');
  const { validate, validateSplitResult, validateDiscovery, negotiate, replayPlan, PROTOCOL } = require('../src/main/voice/protocol');
  const { bridgePath } = require('../src/main/voice/paths');

  const VECTORS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'voice', 'fixtures', 'protocol-vectors.json'), 'utf8'));

  test('the vectors describe the version Rukoo speaks', () => {
    assert.equal(VECTORS.protocol, PROTOCOL);
  });

  test('every valid message is accepted from its sender', () => {
    assert.ok(VECTORS.valid.length > 20);
    for (const v of VECTORS.valid) {
      const res = validate(v.from, v.message);
      assert.equal(res.ok, true, `${v.name}: ${res.reason}`);
    }
  });

  test('every invalid message is refused for the reason the vector gives', () => {
    for (const v of VECTORS.invalid) {
      const res = validate(v.from, v.message);
      assert.deepEqual({ ok: res.ok, reason: res.reason }, { ok: false, reason: v.reason }, v.name);
    }
  });

  test('speakers.split and speakers.diarize results match the shared splitResults vectors', () => {
    for (const v of VECTORS.splitResults.valid) {
      const res = validateSplitResult(v.result);
      assert.equal(res.ok, true, `${v.name}: ${res.reason}`);
      assert.equal(Object.values(res.result).includes(null), false, `${v.name} omits nulls`);
    }
    for (const v of VECTORS.splitResults.invalid) {
      const res = validateSplitResult(v.result);
      assert.deepEqual({ ok: res.ok, reason: res.reason }, { ok: false, reason: v.reason }, v.name);
    }
  });

  test('discovery files are checked by the same rules', () => {
    for (const v of VECTORS.discovery.valid) assert.equal(validateDiscovery(v.file).ok, true, v.name);
    for (const v of VECTORS.discovery.invalid) assert.deepEqual(validateDiscovery(v.file), { ok: false, reason: v.reason }, v.name);
  });

  test('every path vector, with the separators of its platform', () => {
    for (const v of VECTORS.paths) {
      assert.equal(bridgePath(v.side, v.platform, (name) => v.env[name]), v.expected, v.name);
    }
  });

  test('negotiation picks the highest shared version, or none', () => {
    for (const v of VECTORS.negotiation) assert.equal(negotiate(v.rukoo, v.voice), v.expected, v.name);
  });

  test('the replay plan matches the table', () => {
    for (const v of VECTORS.replay) {
      assert.deepEqual(replayPlan(v.hello.instance, v.hello.after, v.voice.instance, v.voice.head, v.voice.oldest), v.expected, v.name);
    }
  });
});

describe("Reconnect and replay", () => {
  const path = require('path');
  const { tempDir } = require('./tmp');
  const { startVoiceServer } = require('./fixtures/voice-server');
  const { VoiceService } = require('../src/main/voice');

  const M1 = 'm-20261030-090000-0a1b';

  const FAST = { backoffMs: [30], pollMs: 50, heartbeatMs: 0 };

  async function until(check, what, ms = 5000) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await check();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  const started = (title, at = Date.now()) => ({ title, startedAt: at, tracks: ['mic', 'call'], screen: 'off', startedBy: 'voice', context: null });

  const passage = (track, start, text, revision = 1, extra = {}) => ({ id: `${track}-${String(start).padStart(9, '0')}`, track, speaker: track === 'mic' ? 'mic' : 'call-1', start, end: start + 2000, text, revision, dictation: false, language: 'en', ...extra });

  async function setup(t, opts = {}) {
    const dir = tempDir('rukoo-voice-bridge-');
    const file = path.join(dir, 'voice-bridge.json');
    const voice = await startVoiceServer({ file, ...opts });
    t.after(() => voice.close());
    return { dir, file, voice };
  }

  function service(t, dir, file, extra = {}) {
    const protects = [];
    const s = new VoiceService({
      dataDir: path.join(dir, 'data'),
      discovery: file,
      appVersion: '9.9.9',
      hide: () => true,
      protect: (on) => protects.push({ on, at: Date.now() }),
      bridge: FAST,
      emitMs: 10,
      ...extra
    });
    s.protects = protects;
    t.after(() => s.close());
    return s;
  }

  test('rolling video protects windows and suppresses notifications without a meeting', async (t) => {
    const { dir, file, voice } = await setup(t);
    voice.writeDiscovery();
    const s = service(t, dir, file, { protectDelayMs: 5 }).init();
    await until(() => s.connected, 'welcome');
    const peer = [...voice.peers][0];
    const sent = [], send = s.bridge.sendRaw.bind(s.bridge);
    s.bridge.sendRaw = (msg) => { sent.push(msg); return send(msg); };
    assert.equal(voice.hellos.at(-1).protectReplay, true);
    peer.send({ type: 'rolling', request: 17 });
    await until(() => sent.some((m) => m.type === 'rolling' && m.request === 17), 'protection ack');
    assert.equal(s.protects.at(-1).on, true);
    assert.equal(s.screenRecording(), true);
    assert.equal(s.recording(), null);
    peer.send({ type: 'rolling', request: 0 });
    await until(() => !s.screenRecording(), 'release');
    assert.equal(s.protects.at(-1).on, false);
  });

  test('after a restart Rukoo asks for what came after the last event it applied, and gets only that', async (t) => {
    const { dir, file, voice } = await setup(t);
    voice.writeDiscovery();
    voice.append('meeting.started', M1, started('Weekly'));
    voice.append('passage', M1, passage('call', 1000, 'First.'));
    const first = service(t, dir, file).init();
    await until(() => first.store.cursor().after === 2, 'the first replay');
    first.close();
    assert.equal(first.bridge.connected, false);
    // Voice records on while Rukoo is closed.
    voice.append('passage', M1, passage('call', 4000, 'Second.'));
    voice.append('passage', M1, passage('call', 1000, 'First, again.', 2));
    const second = service(t, dir, file).init();
    await until(() => second.store.cursor().after === 4, 'the second replay');
    const hello = voice.hellos.at(-1);
    assert.equal(hello.instance, voice.instance);
    assert.equal(hello.after, 2);
    const m = second.get(M1);
    assert.deepEqual(m.passages.map((p) => [p.text, p.revision]), [['First, again.', 2], ['Second.', 1]]);
    assert.equal(m.meeting.title, 'Weekly');
  });

  test('a connection cut halfway through a message comes back, and the replay brings that message once', async (t) => {
    const { dir, file, voice } = await setup(t);
    voice.writeDiscovery();
    voice.append('meeting.started', M1, started('Cut'));
    const s = service(t, dir, file).init();
    await until(() => s.store.cursor().after === 1, 'the first event');
    const pending = s.bridge.command('status.get', {}, { timeoutMs: 5000 });
    voice.silent.add('status.get');
    const e = voice.append('passage', M1, passage('call', 2000, 'Halfway.'), { push: false });
    voice.drop(e);
    const err = await pending.then(() => null, (x) => x);
    assert.equal(err.code, 'offline', 'a command waiting on the dropped socket fails at once');
    await until(() => s.store.cursor().after === e.seq && s.bridge.connected, 'the replay');
    assert.equal(voice.hellos.at(-1).after, 1);
    assert.deepEqual(s.get(M1).passages.map((p) => p.text), ['Halfway.']);
  });
});

describe("Durable meeting state", () => {
  const fs = require('fs');
  const path = require('path');
  const { tempDir } = require('./tmp');
  const { VoiceStore } = require('../src/main/voice/store');

  const M = 'm-20261030-171203-4f2a';

  const OTHER = 'm-20261030-090000-00ff';

  let seq = 0;

  const ev = (event, meeting, data) => ({ type: 'event', seq: ++seq, event, ...(meeting ? { meeting } : {}), createdAt: 1793000000000, data });

  const started = (meeting = M, extra = {}) => ev('meeting.started', meeting, { title: 'Weekly with Anna', startedAt: 1793000000000, tracks: ['mic', 'call'], screen: 'off', startedBy: 'rukoo', context: { calendarEvent: 'acc:cal:evt' }, ...extra });

  const passage = (track, start, text, revision = 1, extra = {}) =>
    ev('passage', M, { id: `${track}-${String(start).padStart(9, '0')}`, track, speaker: track === 'mic' ? 'mic' : 'call-1', start, end: start + 1500, text, revision, dictation: false, language: 'en', ...extra });

  function store(dir = tempDir('rukoo-voice-store-'), opts = {}) {
    return new VoiceStore({ dataDir: dir, saveMs: 20, now: () => 1793000500000, ...opts }).load();
  }

  test('a renamed meeting keeps its title across Voice replay, snapshots and restart', () => {
    const dir = tempDir('rukoo-meeting-title-');
    const s = store(dir);
    s.apply(started());
    const snapshot = { ...s.meeting(M), head: 10 };
    assert.equal(s.setTitle(M, '  Design review 🚀  '), true);
    assert.equal(s.setTitle(M, ' '), false);
    assert.equal(s.setTitle(M, 'a'.repeat(201)), false);
    s.apply(started());
    s.applySnapshot(M, snapshot);
    assert.equal(s.meeting(M).meeting.title, 'Design review 🚀');
    assert.equal(s.list()[0].title, 'Design review 🚀');
    s.close();
    const restarted = store(dir);
    assert.equal(restarted.meeting(M).meeting.title, 'Design review 🚀');
    restarted.close();
  });

  test('a failed periodic write saves other meetings but holds back the replay cursor', async () => {
    const s = store(tempDir('rukoo-voice-retry-'), { saveMs: 60000 });
    try {
      s.apply(started());
      s.flush();
      const cursor = s.savedCursor.lastSeq;
      fs.rmSync(s.meetingFile(M), { force: true });
      fs.mkdirSync(s.meetingFile(M), { recursive: true });
      s.apply(passage('mic', 1000, 'Locked'));
      s.apply(started(OTHER));
      s.apply(ev('mark', OTHER, { id: 'm1', kind: 'note', at: 1000 }));
      let failed = false;
      s.log = () => { failed = true; };
      s.save();
      for (let i = 0; i < 200 && !failed; i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(failed, true);
      assert.ok(JSON.parse(fs.readFileSync(s.meetingFile(OTHER))).marks.m1);
      assert.equal(JSON.parse(fs.readFileSync(s.file)).lastSeq, cursor);
      fs.rmdirSync(s.meetingFile(M));
      s.flush();
      assert.equal(JSON.parse(fs.readFileSync(s.file)).lastSeq, s.cursor().after);
    } finally { s.close(); }
  });

  test('a shutdown flush supersedes an in-flight save, including a removed meeting', async () => {
    const s = store(tempDir('rukoo-voice-flush-'), { saveMs: 60000 });
    s.apply(started());
    s.apply(passage('mic', 1000, 'First revision'));
    s.save();
    s.apply(passage('mic', 1000, 'Last revision', 2));
    s.save();
    s.flush();
    assert.equal(JSON.parse(fs.readFileSync(s.meetingFile(M))).passages['mic-000001000'].text, 'Last revision');
    s.apply(passage('mic', 2000, 'Another passage'));
    s.save();
    s.remove(M, { purge: true });
    s.close();
    await new Promise((resolve) => setTimeout(resolve, 75));
    assert.equal(fs.existsSync(s.meetingFile(M)), false);
    assert.equal(JSON.parse(fs.readFileSync(s.file)).deleted[M], true);
  });

  test('store-writer serializes overlapping batches so the newest snapshot stays on disk', async () => {
    const { submit } = require('../src/main/voice/store-writer');
    const dir = tempDir('rukoo-store-writer-serial-');
    const target = path.join(dir, 'index.json');
    const filler = path.join(dir, 'filler.json');
    const big = 'x'.repeat(256 * 1024);
    for (let round = 0; round < 5; round++) {
      const order = [];
      const first = new Promise((resolve, reject) => {
        submit(
          [
            { file: filler, data: { round, pad: big } },
            { file: target, data: { round, version: 'older' } }
          ],
          (err) => (err ? reject(new Error(err)) : (order.push('first'), resolve()))
        );
      });
      const second = new Promise((resolve, reject) => {
        submit(
          [{ file: target, data: { round, version: 'newer' } }],
          (err) => (err ? reject(new Error(err)) : (order.push('second'), resolve()))
        );
      });
      await Promise.all([first, second]);
      assert.deepEqual(order, ['first', 'second']);
      assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), { round, version: 'newer' });
    }
  });
});

describe("Speaker scoring", () => {
  const fs = require('fs');
  const path = require('path');
  const { pathToFileURL } = require('url');

  const ROOT = path.join(__dirname, '..');

  const VECTORS = JSON.parse(fs.readFileSync(path.join(ROOT, 'voice', 'fixtures', 'speaker-score-vectors.json'), 'utf8'));

  const scorer = () => import(pathToFileURL(path.join(ROOT, 'voice', 'scripts', 'lib', 'speaker-score.mjs')).href);

  test('the scorer passes every vector', async () => {
    const { accuracy } = await scorer();
    assert.ok(VECTORS.cases.length >= 5);
    for (const c of VECTORS.cases) {
      const got = accuracy(c.passages, c.reference);
      assert.ok(Math.abs(got - c.accuracy) < 1e-9, `${c.name}: ${got} instead of ${c.accuracy}`);
    }
  });
});

describe("Meeting settings", () => {
  const { PASSWORD, secrets } = require('./fixtures/account-client');
  const path = require('path');
  const { tempDir } = require('./tmp');
  const { startVoiceServer } = require('./fixtures/voice-server');
  const { startAccountServer } = require('./fixtures/account-server');
  const { AccountService } = require('../src/main/account');
  const { VoiceService } = require('../src/main/voice');
  const { VoiceShare } = require('../src/main/voice/share');

  const EMAIL = 'share@example.com';

  const FAST = { backoffMs: [30], pollMs: 50, heartbeatMs: 0 };

  const BUCKET = {
    service: 'other',
    endpoint: 'http://127.0.0.1:9000',
    region: 'us-east-1',
    bucket: 'test',
    prefix: '',
    accessKeyId: 'test',
    urlStyle: 'path',
    retention: 'keep',
    secret: 'test-secret-4711',
    key: 'RKV1-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF-GGGGG-HHHHH-JJJJJ-KKKKK-MMMMM'
  };

  async function until(check, what, ms = 5000) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await check();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  async function computer(t, srv, name, syncSettings, options = {}) {
    const dir = tempDir('rukoo-voice-share-');
    const file = path.join(dir, 'voice-bridge.json');
    const fake = await startVoiceServer({ file });
    fake.syncSettings = syncSettings;
    fake.writeDiscovery();
    t.after(() => fake.close());
    const account = new AccountService({ dataDir: path.join(dir, 'data'), secrets, defaultServer: srv.url, deviceName: name, platform: 'linux' }).init();
    t.after(() => account.close());
    const voice = new VoiceService({ dataDir: path.join(dir, 'data'), discovery: file, appVersion: '9.9.9', bridge: FAST, emitMs: 10 }).init();
    t.after(() => voice.close());
    const share = new VoiceShare({ account, voice, dataDir: path.join(dir, 'data'), ...options }).init();
    t.after(() => share.close());
    await until(() => voice.connected, `${name} connects to Voice`);
    return { dir, fake, account, voice, share };
  }

  async function server(t) {
    const srv = await startAccountServer();
    t.after(() => srv.close());
    return srv;
  }

  const sets = (c) => c.fake.commands.filter((m) => m.command === 'sync.settings.set');

  test('another computer uses the bucket one computer shares, and follows it after that', async (t) => {
    const srv = await server(t);
    const desk = await computer(t, srv, 'Desk', { ...BUCKET });
    const laptop = await computer(t, srv, 'Laptop', null);
    await desk.account.signUp({ email: EMAIL, password: PASSWORD });
    await laptop.account.signIn({ email: EMAIL, password: PASSWORD });

    // Off by default: nothing goes into the account.
    await desk.share.check();
    assert.deepEqual(
      { share: desk.share.state().share, syncHere: desk.share.state().syncHere, offer: desk.share.state().offer },
      { share: false, syncHere: true, offer: null }
    );
    assert.equal(desk.account.get('voicesync', 'bucket'), undefined);

    // On: the bucket, its secret and its key go into the account, sealed by the account on the way.
    const on = await desk.share.setShare(true);
    assert.equal(on.share, true);
    assert.equal(on.error, null);
    const record = desk.account.getSealed('voicesync', 'bucket');
    assert.deepEqual(record.settings, BUCKET);
    assert.equal(record.device, 'Desk');
    await desk.account.sync();
    const stored = [...srv.accounts.get(EMAIL).records.values()];
    assert.ok(stored.length > 0);
    for (const r of stored) assert.ok(!Buffer.from(r.data || '', 'base64url').toString('latin1').includes(BUCKET.secret), 'the server holds sealed bytes only');

    // The laptop's Voice syncs nowhere: it offers the desk's bucket, naming the computer and the bucket only.
    await laptop.account.sync();
    await until(() => laptop.share.state().offer, 'the offer');
    const offered = laptop.share.state();
    assert.deepEqual(offered.offer && { device: offered.offer.device, bucket: offered.offer.bucket }, { device: 'Desk', bucket: 'test' });
    assert.ok(!JSON.stringify(offered).includes(BUCKET.secret) && !JSON.stringify(offered).includes(BUCKET.key), 'the renderer never gets the secret or the key');

    // Use it here too: Voice takes the settings, and the offer goes.
    const used = await laptop.share.use();
    assert.equal(used.error, null, JSON.stringify(used));
    assert.equal(used.follow, true);
    assert.equal(used.offer, null);
    assert.deepEqual(laptop.fake.syncSettings, BUCKET);
    assert.equal(sets(laptop).length, 1);

    // A new secret on the desk reaches the laptop's Voice by itself.
    desk.fake.syncSettings = { ...BUCKET, secret: 'a-new-secret' };
    await desk.share.check();
    assert.equal(desk.account.getSealed('voicesync', 'bucket').settings.secret, 'a-new-secret');
    await desk.account.sync();
    await laptop.account.sync();
    await until(() => laptop.fake.syncSettings.secret === 'a-new-secret', 'the new secret on the laptop');
    assert.equal(laptop.share.state().offer, null);

    // Nothing changed: no command goes to Voice again.
    const before = sets(laptop).length;
    await laptop.share.check();
    assert.equal(sets(laptop).length, before);

    // Off on the desk: the record goes from the account.
    await desk.share.setShare(false);
    assert.equal(desk.account.get('voicesync', 'bucket'), undefined);
    await desk.account.sync();
    await laptop.account.sync();
    await until(() => laptop.account.get('voicesync', 'bucket') === undefined, 'the record gone on the laptop');
  });
});

describe("Voice page contract", () => {
  const fs = require('fs');
  const path = require('path');

  const ui = path.join(__dirname, '..', 'voice', 'ui');

  const read = (file) => fs.readFileSync(path.join(ui, file), 'utf8');

  const api = read('API.md');

  const sent = (file) => new Set([...read(file).matchAll(/\binvoke\(\s*'([a-z_]+)'/g)].map((match) => match[1]));

  const mocked = (file) => new Set([...read(file).matchAll(/^\s{4}([a-z_]+):\s*(?:async\s*)?(?:\([^)]*\)|[a-z_]+)\s*=>/gm)].map((match) => match[1]));

  const documented = new Set([...api.matchAll(/^### Command `([a-z_]+)`/gm)].map((match) => match[1]));

  const PAGES = [
    ['pill.js', 'mock/pill.js'],
    ['settings.js', 'mock/settings.js']
  ];

  test('every command a page sends is in API.md and answered by its mock', () => {
    for (const [page, mock] of PAGES) {
      const commands = sent(page);
      assert.ok(commands.size >= 3, `found too few commands in ${page}; did the scan break?`);
      const answered = mocked(mock);
      for (const command of commands) {
        assert.ok(documented.has(command), `${page} sends ${command}, which API.md doesn't list`);
        assert.ok(answered.has(command), `${page} sends ${command}, which ${mock} doesn't answer`);
      }
    }
  });
});

describe("Voice translations", () => {
  const fs = require('fs');
  const path = require('path');

  const ui = path.join(__dirname, '..', 'voice', 'ui');

  const en = JSON.parse(fs.readFileSync(path.join(ui, 'i18n', 'en.json'), 'utf8'));

  const nl = JSON.parse(fs.readFileSync(path.join(ui, 'i18n', 'nl.json'), 'utf8'));

  const forms = (value) => (typeof value === 'string' ? [value] : Object.values(value));

  const parameters = (text) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort();

  function sources() {
    const files = [];
    for (const dir of ['', 'lib', 'mock']) {
      for (const name of fs.readdirSync(path.join(ui, dir))) {
        if (/\.(js|html)$/.test(name)) files.push(path.join(ui, dir, name));
      }
    }
    return files.map((file) => ({ file: path.relative(ui, file), text: fs.readFileSync(file, 'utf8') }));
  }

  const QUOTED_KEY = /(?<=['"`])((?:common|pill|settings|app)(?:\.[A-Za-z0-9]+)+)(?=['"`])/g;

  const FILE = /\.(?:css|js|html|json|woff2|txt|md)$/;

  function usedKeys() {
    const used = new Map();
    for (const { file, text } of sources()) {
      for (const [, key] of text.matchAll(QUOTED_KEY)) if (!FILE.test(key)) used.set(key, file);
      for (const [, key] of text.matchAll(/data-i18n(?:-[\w-]+)?="([^"]+)"/g)) used.set(key, file);
    }
    return used;
  }

  test('en.json and nl.json have the same keys', () => {
    assert.deepEqual(Object.keys(nl).sort(), Object.keys(en).sort());
    assert.ok(Object.keys(en).length > 100, 'en.json lost its strings');
  });

  test('translations keep every placeholder and plural form', () => {
    for (const [key, entry] of Object.entries(en)) {
      const source = forms(entry.message);
      for (const text of source) assert.deepEqual(parameters(text), parameters(source[0]), `Source parameters differ between forms: ${key}`);
      const dutch = nl[key];
      if (typeof entry.message === 'object') {
        assert.ok(entry.message.other, `Missing English plural fallback: ${key}`);
        assert.equal(typeof dutch, 'object', `Missing plural forms: nl.${key}`);
        assert.ok(dutch.other, `Missing plural fallback: nl.${key}`);
        for (const category of Object.keys(entry.message)) assert.ok(dutch[category], `Missing ${category}: nl.${key}`);
        assert.ok(parameters(source[0]).includes('count'), `A plural needs {count}: ${key}`);
      } else {
        assert.equal(typeof dutch, 'string', `Expected a string: nl.${key}`);
      }
      for (const text of forms(dutch)) {
        assert.ok(typeof text === 'string' && text.trim().length, `Empty translation: nl.${key}`);
        assert.deepEqual(parameters(text), parameters(source[0]), `Parameters: nl.${key}`);
      }
    }
  });

  test('every key the pages use exists in both catalogs', () => {
    const used = usedKeys();
    assert.ok(used.size > 100, 'found too few keys; did the scan break?');
    for (const [key, file] of used) {
      assert.ok(key in en, `${file} uses ${key}, which en.json lacks`);
      assert.ok(key in nl, `${file} uses ${key}, which nl.json lacks`);
    }
  });
});

describe('Meeting media links', () => {
  const crypto = require('crypto');
  const http = require('http');
  const { McpServer } = require('../src/main/agents/mcp');
  const { MediaLinks } = require('../src/main/agents/media');
  const { VoiceError } = require('../src/main/voice/bridge');

  const M = 'm-20261030-171203-4f2a';

  const TYPES = { audio: 'audio/wav', frame: 'image/jpeg', video: 'video/mp4' };

  function syntheticWav(start, end) {
    const samples = (end - start) * 16;
    const head = Buffer.alloc(44);
    head.write('RIFF', 0, 'latin1');
    head.writeUInt32LE(36 + samples * 2, 4);
    head.write('WAVEfmt ', 8, 'latin1');
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20);
    head.writeUInt16LE(1, 22);
    head.writeUInt32LE(16000, 24);
    head.writeUInt32LE(32000, 28);
    head.writeUInt16LE(2, 32);
    head.writeUInt16LE(16, 34);
    head.write('data', 36, 'latin1');
    head.writeUInt32LE(samples * 2, 40);
    const body = Buffer.alloc(samples * 2);
    for (let k = 0; k < samples; k++) body.writeInt16LE((k % 64) * 512 - 16384, k * 2);
    return Buffer.concat([head, body]);
  }

  const syntheticJpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]), Buffer.alloc(94), Buffer.from([0xff, 0xd9])]);

  class StubVoice {
    constructor() {
      this.connected = true;
      this.opens = [];
      this.reads = [];
      this.files = new Map();
      this.readyAfter = 1;
      this.extra = 0;
      this.openError = null;
      this.readHook = null;
    }

    async mediaOpen(args) {
      this.opens.push(args);
      if (!this.connected) throw new VoiceError('offline', 'Rukoo Voice is not connected.');
      if (this.openError) throw this.openError;
      const key = JSON.stringify(args);
      let f = this.files.get(key);
      if (!f) {
        const bytes = args.kind === 'frame' ? syntheticJpeg() : syntheticWav(args.start, args.end);
        f = { media: `md-${crypto.randomBytes(16).toString('base64url')}`, bytes: Buffer.concat([bytes, Buffer.alloc(this.extra)]), polls: 0 };
        this.files.set(key, f);
      }
      if (f.polls++ < this.readyAfter) return { media: f.media, ready: false };
      return { media: f.media, ready: true, type: TYPES[args.kind], size: f.bytes.length, start: args.start, end: args.end === undefined ? args.start : args.end };
    }

    async mediaRead(media, offset, length) {
      this.reads.push({ media, offset, length });
      if (this.readHook) await this.readHook(media, offset, length);
      if (!this.connected) throw new VoiceError('offline', 'Rukoo Voice is not connected.');
      const f = [...this.files.values()].find((x) => x.media === media);
      if (!f) throw new VoiceError('not_found', 'No prepared media with that id.');
      return { offset, data: f.bytes.subarray(offset, offset + length).toString('base64') };
    }
  }

  async function setup(t, options = {}) {
    const voice = new StubVoice();
    const state = { canRead: true, allowed: () => true, live: new Set(), skew: 0, voiceGone: false };
    const logs = [];
    const ports = { local: null, remote: null };
    const links = new MediaLinks({
      voice: () => (state.voiceGone ? null : voice),
      canRead: () => state.canRead,
      agentAllowed: (agent, remote) => state.allowed(agent, remote),
      tokenLive: (agent, remote, bind) => state.live.has(bind),
      endpoint: (remote) => ({ host: '127.0.0.1', port: remote ? ports.remote : ports.local }),
      now: () => Date.now() + state.skew,
      log: (...a) => logs.push(a.join(' ')),
      ...options
    });
    const server = new McpServer({ hub: { identify: () => null, mediaRequest: (entry, req, res, p) => links.handle(entry, req, res, p) } });
    ports.local = await server.listen({ host: '127.0.0.1', port: 0 });
    ports.remote = await server.listen({ host: '127.0.0.1', port: 0, remote: true });
    t.after(() => server.close());
    const issue = (over = {}) => links.issue({ agent: 'claude', remote: false, peer: '127.0.0.1', tokenHash: null, meeting: M, kind: 'audio', start: 0, end: 5000, ...over });
    return { voice, state, logs, links, ports, server, issue };
  }

  function get(url, { method = 'GET', headers = {}, port = null, host = null } = {}) {
    const u = new URL(url);
    return new Promise((resolve, reject) => {
      const req = http.request({ host: u.hostname, port: port || u.port, path: u.pathname, method, headers: { ...(host ? { host } : {}), ...headers }, agent: false }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', () => {});
        res.on('close', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), complete: res.complete }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  const tokenOf = (url) => /\/media\/v1\/([^/]+)\//.exec(url)[1];

  test('a link serves the whole file, HEAD and one range, after Voice prepared it', async (t) => {
    const { voice, issue, logs } = await setup(t);
    const link = issue();
    assert.match(link.url, new RegExp(`^http://127\\.0\\.0\\.1:\\d+/media/v1/[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]{43}/${M}-audio-0-5\\.wav$`));
    const want = syntheticWav(0, 5000);
    const full = await get(link.url);
    assert.equal(full.status, 200);
    assert.equal(full.headers['content-type'], 'audio/wav');
    assert.equal(full.headers['content-length'], String(want.length));
    assert.equal(full.headers['accept-ranges'], 'bytes');
    assert.equal(full.headers['cache-control'], 'no-store');
    assert.equal(full.headers['x-content-type-options'], 'nosniff');
    assert.equal(full.headers['referrer-policy'], 'no-referrer');
    assert.equal(full.headers['content-disposition'], `attachment; filename="${M}-audio-0-5.wav"`);
    assert.ok(full.body.equals(want), 'the bytes Voice has');
    assert.deepEqual(voice.opens.slice(0, 2), [
      { meeting: M, kind: 'audio', start: 0, end: 5000 },
      { meeting: M, kind: 'audio', start: 0, end: 5000 }
    ]);
    assert.deepEqual(voice.reads.map((r) => [r.offset, r.length]), [[0, want.length]]);

    const head = await get(link.url, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-length'], String(want.length));
    assert.equal(head.body.length, 0);
    assert.equal(voice.reads.length, 1, 'HEAD reads nothing');

    const first = await get(link.url, { headers: { range: 'bytes=0-43' } });
    assert.equal(first.status, 206);
    assert.equal(first.headers['content-range'], `bytes 0-43/${want.length}`);
    assert.ok(first.body.equals(want.subarray(0, 44)));
    const tail = await get(link.url, { headers: { range: 'bytes=-10' } });
    assert.equal(tail.status, 206);
    assert.ok(tail.body.equals(want.subarray(want.length - 10)));
    const past = await get(link.url, { headers: { range: `bytes=${want.length}-` } });
    assert.equal(past.status, 416);
    assert.equal(past.headers['content-range'], `bytes */${want.length}`);
    const several = await get(link.url, { headers: { range: 'bytes=0-1,4-5' } });
    assert.equal(several.status, 200);
    assert.equal(several.body.length, want.length);

    const frame = issue({ kind: 'frame', start: 412000, end: null });
    assert.ok(frame.url.endsWith(`/${M}-frame-412.jpg`));
    const jpeg = await get(frame.url);
    assert.equal(jpeg.status, 200);
    assert.equal(jpeg.headers['content-type'], 'image/jpeg');
    assert.ok(jpeg.body.equals(syntheticJpeg()));
    assert.deepEqual(voice.opens.at(-1), { meeting: M, kind: 'frame', start: 412000 }, 'no end for a frame');
    for (const line of logs) assert.ok(!line.includes(tokenOf(link.url).split('.')[1]), `the token is not logged: ${line}`);
  });
});
