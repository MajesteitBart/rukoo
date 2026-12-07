'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

describe("App bundles", () => {
  const fs = require('fs');
  const path = require('path');

  const ICNS = path.join(__dirname, '..', '..', 'voice', 'crates', 'voice-app', 'icons', 'icon.icns');

  const TYPES = [
    ['icp4', 16],
    ['icp5', 32],
    ['icp6', 64],
    ['ic07', 128],
    ['ic08', 256],
    ['ic09', 512],
    ['ic10', 1024],
    ['ic11', 32],
    ['ic12', 64],
    ['ic13', 256],
    ['ic14', 512],
  ];

  function entries(buf) {
    assert.equal(buf.subarray(0, 4).toString('latin1'), 'icns', 'the file does not start with icns');
    assert.equal(buf.readUInt32BE(4), buf.length, 'the header length is not the file length');
    const found = [];
    for (let offset = 8; offset < buf.length;) {
      assert.ok(offset + 8 <= buf.length, `an entry at ${offset} runs past the end`);
      const type = buf.subarray(offset, offset + 4).toString('latin1');
      const length = buf.readUInt32BE(offset + 4);
      assert.ok(length >= 8 && offset + length <= buf.length, `${type} runs past the end`);
      found.push({ type, body: buf.subarray(offset + 8, offset + length) });
      offset += length;
    }
    return found;
  }

  test('icon.icns holds every size macOS uses, and each PNG is that size', () => {
    const found = entries(fs.readFileSync(ICNS));
    assert.deepEqual(found.map((entry) => entry.type), TYPES.map(([type]) => type));
    for (const { type, body } of found) {
      const size = TYPES.find(([name]) => name === type)[1];
      assert.equal(body.subarray(1, 4).toString('latin1'), 'PNG', `${type} is not a PNG`);
      assert.equal(body.readUInt32BE(16), size, `${type} is not ${size} px wide`);
      assert.equal(body.readUInt32BE(20), size, `${type} is not ${size} px high`);
    }
    const sizes = [...new Set(found.map(({ type }) => TYPES.find(([name]) => name === type)[1]))];
    assert.deepEqual(sizes.sort((a, b) => a - b), [16, 32, 64, 128, 256, 512, 1024]);
  });
});

describe("Native permissions", () => {
  const path = require('path');
  const { tempDir } = require('../tmp');
  const { startVoiceServer } = require('../fixtures/voice-server');
  const { VoiceService } = require('../../src/main/voice');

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

  async function setup(t) {
    const dir = tempDir('rukoo-voice-permission-');
    const file = path.join(dir, 'voice-bridge.json');
    const voice = await startVoiceServer({ file });
    t.after(() => voice.close());
    return { dir, file, voice };
  }

  function service(t, dir, file) {
    const s = new VoiceService({
      dataDir: path.join(dir, 'data'),
      discovery: file,
      appVersion: '9.9.9',
      hide: () => true,
      protect: () => {},
      bridge: FAST,
      emitMs: 10
    });
    t.after(() => s.close());
    return s;
  }

  test('a screen refused for want of Screen Recording lets the notifications through, also after a reconnect', async (t) => {
    const { dir, file, voice } = await setup(t);
    voice.writeDiscovery();
    let asked = 0;
    voice.handlers['screen.get'] = () => {
      asked += 1;
      return { screen: 'off', state: 'off', video: false, frames: false, monitor: null, monitors: [] };
    };
    const s = service(t, dir, file).init();
    await until(() => s.connected, 'the connection');
    voice.append('meeting.started', M1, { title: 'Refused', startedAt: Date.now(), tracks: ['mic', 'call'], screen: 'frames', startedBy: 'voice', context: null });
    voice.append('meeting.state', M1, { state: 'recording', at: 0 });
    await until(() => s.recording() === M1, 'the recording');
    assert.equal(s.screenRecording(), true, 'a frames meeting holds the notifications back');

    voice.append('mark', M1, { id: 'dropped-frames', kind: 'dropped', at: 0, until: null, track: 'screen', detail: 'permission', label: null });
    await until(() => !s.screenRecording(), 'the drop to let the notifications through');

    // Voice goes and comes back while the meeting records: the welcome asks screen.get again, which says off.
    const before = asked;
    voice.drop();
    await until(() => !s.connected, 'the drop');
    await until(() => s.connected, 'the reconnect');
    await until(() => asked > before, 'screen.get after the reconnect');
    await until(() => !s.screenRecording(), 'the notifications to stay let through');
    assert.equal(s.recording(), M1, 'the audio still records');
  });
});

describe("Localisation of capture failures", () => {
  const path = require('path');
  const { tempDir } = require('../tmp');
  const { Engine } = require('../../src/main/engine');
  const { AgentHub } = require('../../src/main/agents/hub');
  const { untag } = require('../../src/main/agents/context');
  const { VoiceService } = require('../../src/main/voice');

  const M = 'm-20261030-171203-4f2a';

  const T0 = Date.now() - 10 * 60 * 1000;

  let seq = 0;

  const ev = (event, meeting, data) => ({ type: 'event', seq: ++seq, event, ...(meeting ? { meeting } : {}), createdAt: Date.now(), data });

  const startedEv = (id = M, extra = {}) => ev('meeting.started', id, { title: 'Weekly with Anna', startedAt: T0, tracks: ['mic', 'call'], screen: 'off', startedBy: 'voice', context: null, ...extra });

  async function setup(t) {
    const dir = tempDir('rukoo-meeting-tools-mac-');
    const engine = new Engine({ dataDir: dir }).init();
    const voice = new VoiceService({ dataDir: path.join(dir, 'voice'), discovery: null }).init();
    const hub = new AgentHub({ engine, dataDir: dir, deps: { appVersion: '1.0.0', tempDir: path.join(dir, 'agent-tmp'), voice }, adapters: {}, listen: false });
    await hub.start();
    t.after(async () => {
      await hub.dispose();
      voice.close();
      await engine.close();
    });
    const feed = (events) => events.forEach((e) => voice.onEvent(e));
    const call = (name, args = {}) => hub.callTool({ agent: 'claude', conversationId: null, remote: false }, name, args);
    return { feed, call };
  }

  const data = (res) => {
    assert.ok(!res.isError, res.content && res.content[0].text);
    return res.structuredContent;
  };

  test('the transcript says when the call held only silence while another app played', async (t) => {
    const { feed, call } = await setup(t);
    feed([
      startedEv(M),
      ev('mark', M, { id: 'silent-call-30', kind: 'silent', at: 30, until: null, track: 'call', detail: null, label: null })
    ]);
    const ended = await setup(t);
    ended.feed([
      startedEv(M),
      ev('mark', M, { id: 'silent-call-30', kind: 'silent', at: 30, until: null, track: 'call', detail: null, label: null }),
      ev('mark', M, { id: 'silent-call-30', kind: 'silent', at: 30, until: 61030, track: 'call', detail: null, label: null })
    ]);
    assert.deepEqual(untag(data(await ended.call('read_meeting_transcript', { meeting_id: M })).transcript).trim().split('\n'), [
      '[00:00:00] [No sound on the call audio for 61 s while another app had its audio output open; then it had sound]'
    ]);
    const res = data(await call('read_meeting_transcript', { meeting_id: M }));
    assert.deepEqual(untag(res.transcript).trim().split('\n'), [
      '[00:00:00] [No sound on the call audio from here while another app had its audio output open; if people were talking, the computer may not have let Rukoo Voice record it]'
    ]);
  });
});
