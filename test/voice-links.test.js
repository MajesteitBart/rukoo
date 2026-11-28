'use strict';

// Where Rukoo sends people for Rukoo Voice (src/renderer/voice-links.js): the Meet view's empty state, the line under
// Record and Settings > Meetings use these links and lines.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const en = require('../src/i18n/en');
const nl = require('../src/i18n/nl');

const source = fs.readFileSync(path.join(__dirname, '../src/renderer/voice-links.js'), 'utf8');
const links = import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const redirects = fs.readFileSync(path.join(__dirname, '../website/site/_redirects'), 'utf8');

test('Windows gets the Voice installer, a Mac the disk image, and other systems no download', async () => {
  const { voiceDownload } = await links;
  assert.equal(voiceDownload('win32'), 'https://rukoo.io/download/voice-installer');
  assert.equal(voiceDownload('darwin'), 'https://rukoo.io/download/voice-mac-dmg');
  for (const platform of ['linux', 'freebsd', '', undefined, 'constructor', '__proto__']) assert.equal(voiceDownload(platform), null, String(platform));
});

test('every Voice download is an address rukoo.io redirects', async () => {
  const { VOICE_DOWNLOADS } = await links;
  assert.deepEqual(Object.keys(VOICE_DOWNLOADS).sort(), ['darwin', 'win32']);
  for (const [platform, href] of Object.entries(VOICE_DOWNLOADS)) {
    const url = new URL(href);
    assert.equal(url.origin, 'https://rukoo.io', platform);
    assert.match(redirects, new RegExp(`^${url.pathname}\\s+https://github\\.com/MajesteitBart/rukoo/releases/download/voice-v`, 'm'), `${platform}: ${url.pathname} is in site/_redirects`);
  }
});

test('each Voice state that needs the user offers its next steps, with a download only where Voice has one', async () => {
  const { voiceSteps } = await links;
  const actions = (v, platform) => voiceSteps(v, platform).map((s) => s.action);
  const absent = { status: 'absent', older: null };
  assert.deepEqual(actions(absent, 'win32'), ['get', 'check']);
  assert.deepEqual(actions(absent, 'darwin'), ['get', 'check']);
  assert.deepEqual(actions(absent, 'linux'), ['check']);
  assert.deepEqual(actions(null, 'win32'), ['get', 'check'], 'before main answers, as absent');
  // Voice newer than Rukoo: Rukoo's update check, as the one filled button. Checking again would find the same Voice.
  const newer = voiceSteps({ status: 'incompatible', older: 'rukoo' }, 'win32');
  assert.deepEqual(newer.map((s) => [s.action, s.key, Boolean(s.primary)]), [['updates', 'meeting.voice.checkUpdates', true]]);
  // Voice older than Rukoo, or a mismatch Voice only said at the handshake (older null): update Voice.
  for (const older of ['voice', null]) {
    assert.deepEqual(voiceSteps({ status: 'incompatible', older }, 'darwin').map((s) => [s.action, s.key]), [['get', 'meeting.voice.updateVoiceAction'], ['check', 'meeting.voice.checkAgain']]);
    assert.deepEqual(actions({ status: 'incompatible', older }, 'linux'), ['check']);
  }
  assert.deepEqual(actions({ status: 'insecure' }, 'win32'), ['check']);
  for (const status of ['connected', 'connecting']) assert.deepEqual(actions({ status }, 'win32'), [], status);
  // At most one filled button, and every label is in both catalogs.
  for (const v of [absent, { status: 'incompatible', older: 'rukoo' }, { status: 'incompatible', older: 'voice' }, { status: 'insecure' }]) {
    const steps = voiceSteps(v, 'win32');
    assert.ok(steps.filter((s) => s.primary).length <= 1, v.status);
    for (const s of steps) {
      assert.ok(en[s.key] && en[s.key].message, s.key);
      assert.equal(typeof nl[s.key], 'string', s.key);
    }
  }
});

test('the line about opening Voice names the place on each system, in English and Dutch', async () => {
  const { voiceOpenHint } = await links;
  assert.equal(voiceOpenHint('win32'), 'meeting.empty.openWindows');
  assert.equal(voiceOpenHint('darwin'), 'meeting.empty.openMac');
  assert.equal(voiceOpenHint('linux'), 'meeting.empty.openOther');
  for (const key of ['meeting.empty.openWindows', 'meeting.empty.openMac', 'meeting.empty.openOther']) {
    assert.ok(en[key] && en[key].message, key);
    assert.equal(typeof nl[key], 'string', key);
  }
  assert.match(en['meeting.empty.openWindows'].message, /Start menu/);
  assert.match(nl['meeting.empty.openWindows'], /Startmenu/);
});
