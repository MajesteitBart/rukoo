'use strict';

// The first-run setup wizard's plan (src/renderer/setup-plan.js): the steps a choice of modules brings, the tabs it
// hides in settings.hiddenModes, Rukoo Voice's downloads and the Voice step's card for each bridge state.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// Quotes encoded too, so the URL can stand inside the quoted import below.
const dataUrl = (source) => `data:text/javascript,${encodeURIComponent(source).replace(/'/g, '%27')}`;

// Browser modules in a CommonJS package: Node takes them as ESM from data: URLs, with the import of modes.js pointed
// at its own data: URL.
async function load() {
  const modes = dataUrl(fs.readFileSync(path.join(__dirname, '../src/renderer/modes.js'), 'utf8'));
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/setup-plan.js'), 'utf8').replace("'./modes.js'", `'${modes}'`);
  return import(dataUrl(source));
}

const choice = (on) => Object.fromEntries(['mail', 'calendar', 'meeting', 'chat', 'agent'].map((m) => [m, on.includes(m)]));

test('the default choice sets up mail, calendar and an agent, and a new profile starts there', async () => {
  const plan = await load();
  assert.deepEqual(plan.DEFAULT_MODULES, choice(['mail', 'calendar', 'agent']));
  assert.deepEqual(plan.stepsOf({ modules: plan.DEFAULT_MODULES }), ['welcome', 'modules', 'mail', 'calendar', 'agent', 'ready']);
  assert.deepEqual(plan.stepsOf(), plan.stepsOf({ modules: plan.DEFAULT_MODULES }));
});

test('each module brings its own steps, and only those', async () => {
  const { stepsOf } = await load();
  assert.deepEqual(stepsOf({ modules: choice(['mail', 'calendar', 'meeting', 'chat', 'agent']) }), ['welcome', 'modules', 'mail', 'calendar', 'account', 'agent', 'voice', 'ready']);
  // Team chat alone needs no email account; it needs a Rukoo account.
  assert.deepEqual(stepsOf({ modules: choice(['chat']) }), ['welcome', 'modules', 'account', 'ready']);
  // Meetings run on a mail account like Calendar does (modes.js usable), so they bring the Email step without Mail.
  assert.deepEqual(stepsOf({ modules: choice(['meeting']) }), ['welcome', 'modules', 'mail', 'voice', 'ready']);
  assert.deepEqual(stepsOf({ modules: choice(['calendar']) }), ['welcome', 'modules', 'mail', 'calendar', 'ready']);
  assert.deepEqual(stepsOf({ modules: choice(['agent']) }), ['welcome', 'modules', 'agent', 'ready']);
  assert.deepEqual(stepsOf({ modules: choice([]) }), ['welcome', 'modules', 'ready']);
});

test('a booking page or "I have a Rukoo account" brings the account step', async () => {
  const { stepsOf } = await load();
  assert.deepEqual(stepsOf({ modules: choice(['mail', 'calendar']), booking: true }), ['welcome', 'modules', 'mail', 'calendar', 'account', 'ready']);
  // A booking page belongs to the calendar: without Calendar the choice left on it brings nothing.
  assert.deepEqual(stepsOf({ modules: choice(['mail']), booking: true }), ['welcome', 'modules', 'mail', 'ready']);
  assert.deepEqual(stepsOf({ modules: choice(['mail']), accountWanted: true }), ['welcome', 'modules', 'mail', 'account', 'ready']);
});

test('the tabs left out become settings.hiddenModes, and leaving out every tab hides none', async () => {
  const { hiddenFor, previewModes } = await load();
  assert.deepEqual(hiddenFor(choice(['mail', 'calendar', 'agent'])), ['meeting', 'chat']);
  assert.deepEqual(hiddenFor(choice(['mail', 'calendar', 'meeting', 'chat'])), []);
  assert.deepEqual(hiddenFor(choice(['chat', 'agent'])), ['mail', 'calendar', 'meeting']);
  // One mode always shows: with no tab chosen it is Mail, which the setting keeps on instead of turning all four on.
  assert.deepEqual(hiddenFor(choice(['agent'])), ['calendar', 'meeting', 'chat']);
  assert.deepEqual(hiddenFor(choice([])), ['calendar', 'meeting', 'chat']);
  assert.deepEqual(previewModes(choice(['mail', 'meeting', 'chat', 'agent'])), ['mail', 'meeting', 'chat']);
  // A server without team chat never shows its tab, so the preview leaves it out too.
  assert.deepEqual(previewModes(choice(['mail', 'chat']), false), ['mail']);
});

test('Rukoo Voice downloads are the rukoo.io redirects to its newest release, for this computer\'s system', async () => {
  const { VOICE_DOWNLOADS, osOf } = await load();
  assert.equal(osOf('win32'), 'windows');
  assert.equal(osOf('darwin'), 'mac');
  assert.equal(osOf('linux'), 'linux');
  const redirects = fs.readFileSync(path.join(__dirname, '../website/site/_redirects'), 'utf8');
  for (const os of ['windows', 'mac']) {
    for (const url of Object.values(VOICE_DOWNLOADS[os])) {
      const { pathname, origin } = new URL(url);
      assert.equal(origin, 'https://rukoo.io');
      assert.match(redirects, new RegExp(`^${pathname.replace(/[/-]/g, '\\$&')}\\s+https://github\\.com/MajesteitBart/rukoo/releases/download/voice-v`, 'm'), url);
    }
  }
  assert.equal(VOICE_DOWNLOADS.linux, undefined);
});

test('the Voice step\'s card follows each bridge state and never blocks on a missing Voice', async () => {
  const { voiceCard, canOpen } = await load();
  assert.equal(voiceCard(null), 'waiting');
  assert.equal(voiceCard({ status: 'absent', reason: 'missing' }), 'waiting');
  assert.equal(voiceCard({ status: 'connecting' }), 'connecting');
  assert.equal(voiceCard({ status: 'connected', voiceVersion: '0.2.0' }), 'connected');
  assert.equal(voiceCard({ status: 'incompatible', older: 'rukoo' }), 'update-rukoo');
  assert.equal(voiceCard({ status: 'incompatible', older: 'voice' }), 'update-voice');
  assert.equal(voiceCard({ status: 'incompatible', older: null }), 'update-voice');
  assert.equal(voiceCard({ status: 'insecure' }), 'insecure');
  assert.equal(canOpen({ hasMail: true }), true);
  assert.equal(canOpen({ chatOnly: true }), true);
  assert.equal(canOpen({}), false);
});
