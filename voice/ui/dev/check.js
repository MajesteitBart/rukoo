// Behavior checks for the pill and Settings against their mocks: what a user does, and what the app would receive.
// Development only. Runs the repository's Electron through Playwright, off-screen and without taking focus.
//   node voice/ui/dev/check.js [text]
// With text, only the checks whose name contains it run.
'use strict';

const { _electron: electron } = require('@playwright/test');
const assert = require('node:assert/strict');
const path = require('path');
const { start } = require('./serve.js');

const checks = [];
const check = (name, run) => checks.push({ name, run });

// ---------- Settings ----------

check('a switch saves at once and shows the new state', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&theme=dark');
  const row = page.locator('[data-a="toggle:dictation.readyChime"]');
  assert.equal(await row.getAttribute('aria-checked'), 'false');
  await row.click();
  assert.equal(await row.getAttribute('aria-checked'), 'true');
  assert.equal((await mockState()).config.dictation.readyChime, true);
});

check('a key list greys out the other keys in use and saves the choice', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&theme=dark');
  await page.click('[data-a="choose:dictation.hotkey"]');
  assert.equal(await page.locator('.radio-row', { hasText: 'Right Ctrl' }).isDisabled(), true, 'the rewrite key is taken');
  await page.locator('.radio-row', { hasText: 'F13' }).click();
  assert.equal((await mockState()).config.dictation.hotkey, 'f13');
  await page.waitForSelector('[data-a="choose:dictation.hotkey"] .value:text("F13")');
  assert.match(await page.locator('[data-section="status"]').innerText(), /Hold F13 to dictate/);
});

check('a Mac key list shows Mac names and only the keys a Mac has', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&platform=macos');
  assert.match(await page.locator('[data-section="status"]').innerText(), /Hold Right Option to dictate\. Hold Right Command to change selected text\./);
  await page.click('[data-a="choose:dictation.hotkey"]');
  const labels = await page.locator('.radio-row .rl').allInnerTexts();
  // Only the keys every Mac keyboard has, a MacBook's included (#360).
  assert.deepEqual(labels, ['Right Option', 'Right Command', 'Right Shift']);
  assert.equal(await page.locator('.radio-row', { hasText: 'Right Command' }).isDisabled(), true, 'the rewrite key is taken');
  await page.locator('.radio-row', { hasText: 'Right Shift' }).click();
  assert.equal((await mockState()).config.dictation.hotkey, 'right shift');
});

check('a Mac stop key list has no F13 to F15 and still shows a stored one as the current choice', async ({ open, page, mockState }) => {
  const stopKeys = async () => {
    await page.click('[data-a="choose:meetings.stopKey"]');
    const rows = page.locator('.radio-row');
    const labels = await rows.locator('.rl').allInnerTexts();
    const checked = await page.locator('.radio-row[aria-checked="true"] .rl').innerText();
    return { labels, checked };
  };
  await open('settings.html?mock=1&lang=en&platform=macos');
  let list = await stopKeys();
  assert.deepEqual(list.labels, ['Off', 'Right Option', 'Right Command', 'Right Shift']);
  assert.equal(list.checked, 'Off');
  await page.keyboard.press('Escape');
  // A stop key saved by an earlier Voice, or from an extended keyboard, stays and shows in its place.
  await page.evaluate(() => window.__settingsMockEdit((state) => (state.config.meetings.stopKey = 'f13')));
  await page.waitForSelector('[data-a="choose:meetings.stopKey"] .value:text("F13")');
  list = await stopKeys();
  assert.deepEqual(list.labels, ['Off', 'Right Option', 'Right Command', 'Right Shift', 'F13']);
  assert.equal(list.checked, 'F13');
  await page.locator('.radio-row', { hasText: 'Right Shift' }).click();
  assert.equal((await mockState()).config.meetings.stopKey, 'right shift');
  list = await stopKeys();
  assert.deepEqual(list.labels, ['Off', 'Right Option', 'Right Command', 'Right Shift'], 'F13 goes once another key is chosen');
  await page.keyboard.press('Escape');
  // Windows keeps every key Ownkey had.
  await open('settings.html?mock=1&lang=en');
  list = await stopKeys();
  assert.deepEqual(list.labels, ['Off', 'Right Alt', 'Right Ctrl', 'Right Shift', 'F13', 'F14', 'F15', 'Pause', 'Scroll Lock']);
});

check('the rewrite key sits beside the dictation key and agrees with the Rewriting page', async ({ open, page, mockState }) => {
  for (const [platform, before, after] of [
    ['', 'Right Ctrl', 'F14'],
    ['&platform=macos', 'Right Command', 'Right Shift']
  ]) {
    await open(`settings.html?mock=1&lang=en${platform}`);
    const rows = page.locator('[data-section="dictation"] .row');
    assert.match(await rows.nth(0).innerText(), /Dictation key/);
    assert.match(await rows.nth(1).innerText(), new RegExp(`Rewrite key[\\s\\S]*${before}`), 'the second row of Dictation is the rewrite key');
    // The same picker the dictation key has.
    await page.click('[data-section="dictation"] [data-a="choose:dictation.rewriteHotkey"]');
    assert.equal(await page.locator('#dialog-title').innerText(), 'Rewrite key');
    assert.equal(await page.locator('.radio-row', { hasText: platform ? 'Right Option' : 'Right Alt' }).isDisabled(), true, 'the dictation key is taken');
    await page.locator('.radio-row', { hasText: after }).click();
    const value = (await mockState()).config.dictation.rewriteHotkey;
    assert.equal(value, after.toLowerCase());
    await page.waitForSelector(`[data-section="dictation"] [data-a="choose:dictation.rewriteHotkey"] .value:text("${after}")`);
    // The Rewriting page shows the same key, and a change there shows here.
    await page.click('[data-a="go:rewriting"]');
    await page.waitForSelector(`[data-a="choose:dictation.rewriteHotkey"] .value:text("${after}")`);
    await page.click('[data-a="choose:dictation.rewriteHotkey"]');
    await page.locator('.radio-row', { hasText: 'Off' }).click();
    await page.waitForSelector('[data-a="choose:dictation.rewriteHotkey"] .value:text("Off")');
    await page.click('[data-a="back"]');
    await page.waitForSelector('[data-section="dictation"] [data-a="choose:dictation.rewriteHotkey"] .value:text("Off")');
  }
});

check('the Permissions group shows each macOS state and opens its pane', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en');
  assert.equal(await page.locator('#group-permissions').count(), 0, 'no permission rows on Windows');
  await open('settings.html?mock=1&lang=en&platform=macos');
  const section = page.locator('[data-section="permissions"]');
  assert.match(
    await section.innerText(),
    /Microphone[\s\S]*System Audio Recording Only[\s\S]*Input Monitoring[\s\S]*Device Control and Data Access[\s\S]*Screen & System Audio Recording/,
    'the English rows use the macOS 27 pane names'
  );
  const rows = section.locator('.row');
  assert.equal(await rows.count(), 5);
  assert.match(await rows.nth(0).innerText(), /Records your voice for dictation and meetings\.[\s\S]*On/, 'the microphone is on');
  assert.match(await rows.nth(1).innerText(), /Unknown/, 'the system audio section has no preflight');
  assert.match(await rows.nth(2).innerText(), /Off/, 'Input Monitoring is off');
  assert.match(
    await rows.nth(2).innerText(),
    /Rukoo Voice reads the dictation key without it/,
    'the row says Voice does not need Input Monitoring'
  );
  assert.doesNotMatch(await rows.nth(2).innerText(), /switch on Input Monitoring/, 'and never asks for it');
  assert.match(await rows.nth(3).innerText(), /On/, 'device control and data access is on');
  assert.match(await rows.nth(4).innerText(), /Not asked yet/, 'screen recording is not an error');
  await rows.nth(3).locator('[data-a="permission:accessibility"]').click();
  assert.ok(
    (await calls()).some(([command, args]) => command === 'settings_open_permission' && args.permission === 'accessibility'),
    'the app opens the Device Control and Data Access pane'
  );
  // The action sentence names the same pane the row does.
  await open('settings.html?mock=1&lang=en&platform=macos&permissions=denied');
  const english = await page.locator('[data-section="permissions"]').innerText();
  assert.match(
    english,
    /switch on Device Control and Data Access; if Rukoo Voice is already switched on there, remove it with the minus button and add it again\./,
    'the English off note names the macOS 27 pane'
  );
  // Dutch keeps the group and the action sentence whole, and names the panes as macOS 27 does.
  await open('settings.html?mock=1&lang=nl&platform=macos&permissions=denied');
  const dutch = await page.locator('[data-section="permissions"]').innerText();
  assert.match(dutch, /Machtigingen[\s\S]*Microfoon[\s\S]*minknop en voeg het opnieuw toe/);
  assert.match(
    dutch,
    /Microfoon[\s\S]*Alleen systeemaudio-opname[\s\S]*Invoer vastleggen[\s\S]*Apparaatbeheer en gegevenstoegang[\s\S]*Scherm- en systeemaudio-opname/,
    'the Dutch rows use the macOS 27 pane names'
  );
});

check('Settings reads the permissions again when its window gains focus', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&platform=macos&permissions=mixed');
  const accessibility = page.locator('[data-section="permissions"] .row').nth(3);
  assert.match(await accessibility.innerText(), /On/);
  const seq = (await mockState()).seq;
  // The user switched it off in System Settings. No state event comes: only focus tells the page.
  await page.evaluate(() => window.__settingsMockEdit((s) => (s.permissions.accessibility = 'denied'), { emit: false }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => document.querySelector('[data-section="permissions"] .row:nth-child(4)').innerText.includes('remove it with the minus button'));
  assert.equal((await mockState()).seq, seq, 'the app did not have to send a state');
});


check('Escape goes back one page, and the back button too', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=dictionary');
  assert.equal(await page.locator('h1').innerText(), 'Dictionary');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('h1').innerText(), 'Rukoo Voice');
  await page.click('[data-a="go:rukoo"]');
  await page.click('[data-a="back"]');
  assert.equal(await page.locator('h1').innerText(), 'Rukoo Voice');
});

check('text being typed survives the download progress redrawing its card', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=transcription&scenario=fresh');
  await page.click('[data-a="model:orukeet:download"]');
  const minutes = page.locator('[data-field="local.idleMinutes"]');
  await minutes.click();
  await minutes.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  for (const key of ['4', '5']) {
    await page.keyboard.type(key);
    await page.waitForTimeout(450);
  }
  // The card redrew at least twice in the meantime (the mock ticks every 300 ms).
  assert.equal(await minutes.inputValue(), '45');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.field), 'local.idleMinutes');
});

check('changing the provider brings that provider\'s key and asks for consent again', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&scenario=cloud');
  const keyLine = () => page.locator('[data-form="meetings"] .key-saved').innerText();
  assert.match(await keyLine(), /Uses your Mistral key/);
  assert.equal(await page.locator('[data-field="meetings.apiKey"]').count(), 0, 'no key field: the key is on API keys');
  const consent = page.locator('[data-field="meetings.consent"]');
  assert.equal(await consent.isChecked(), false);
  await consent.check();
  await page.selectOption('[data-field="meetings.provider"]', 'google');
  assert.match(await keyLine(), /No Google key yet/, "Mistral's key isn't offered for Google");
  await page.selectOption('[data-field="meetings.provider"]', 'openai');
  assert.match(await keyLine(), /Uses your OpenAI key/, "OpenAI's own key, from API keys");
  assert.equal(await page.inputValue('[data-field="meetings.endpoint"]'), 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(await page.inputValue('[data-field="meetings.model"]'), '');
  assert.equal(await page.locator('[data-field="meetings.consent"]').isChecked(), false, 'consent was for another provider');
  assert.match(await page.locator('.consent').innerText(), /api\.openai\.com/);
  await page.selectOption('[data-field="meetings.provider"]', 'orukeet');
  assert.equal(await page.locator('.consent').count(), 0, 'Orukeet keeps the audio here');
  assert.equal((await mockState()).config.meetings.provider, 'mistral', 'nothing saved without Save');
});

check('consent is saved per provider and host, and the top page stops waiting', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&scenario=cloud');
  await page.locator('[data-field="meetings.consent"]').check();
  await page.click('[data-a="save:meetings"]');
  await page.waitForSelector('.form-status.ok');
  assert.deepEqual((await mockState()).config.meetings.consent, { provider: 'mistral', host: 'api.mistral.ai', mode: 'windows' });
  const save = await page.evaluate(() => window.__lastSave);
  assert.equal(save.apiKey, null, 'the saved key is kept, never sent back');
  await page.fill('[data-field="meetings.endpoint"]', 'https://eu.api.mistral.ai/v1/audio/transcriptions');
  await page.locator('[data-field="meetings.endpoint"]').blur();
  assert.equal(await page.locator('[data-field="meetings.consent"]').isChecked(), false, 'another host asks again');
  await page.keyboard.press('Escape');
  assert.doesNotMatch(await page.locator('[data-section="meetings"]').innerText(), /Waiting for your consent/);
});

check('Save refuses a cloud provider without a model, with Ownkey\'s message', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=transcription');
  // Mistral fills in the model Voice ships; OpenAI has none to fill in.
  await page.selectOption('[data-field="transcription.provider"]', 'mistral');
  assert.equal(await page.inputValue('[data-field="transcription.model"]'), 'voxtral-mini-latest');
  await page.selectOption('[data-field="transcription.provider"]', 'openai');
  await page.click('[data-a="save:transcription"]');
  assert.match(await page.locator('.form-status').innerText(), /Choose an audio endpoint and model before saving\./);
});

check('a key entered once on API keys serves every feature on that provider', async ({ open, page, mockState, calls }) => {
  await open('settings.html?mock=1&lang=en&page=keys&scenario=nokey');
  assert.equal(await page.locator('h1').innerText(), 'API keys');
  // The provider dictation and rewriting wait for opens with its field.
  const field = page.locator('[data-field="key.mistral"]');
  assert.equal(await field.count(), 1);
  assert.match(await page.locator('[data-section="features"]').innerText(), /Dictation[\s\S]*Add an API key[\s\S]*Rewriting[\s\S]*Add an API key/);
  await page.click('[data-a="key-save:mistral"]');
  assert.match(await page.locator('[data-form="key-mistral"] .form-status').innerText(), /Paste a key first/);
  await field.fill('sk-test-shared-1');
  await field.press('Enter');
  await page.waitForSelector('[data-a="key-remove:mistral"]');
  const sent = (await calls()).filter(([, args]) => JSON.stringify(args).includes('sk-test-shared-1'));
  assert.deepEqual(sent, [['settings_save_key', { provider: 'mistral', key: 'sk-test-shared-1' }]], 'the key goes out once, to settings_save_key');
  assert.equal(await page.locator('[data-field="key.mistral"]').count(), 0, 'the field goes');
  assert.ok(!(await page.content()).includes('sk-test-shared-1'), 'the key is nowhere on the page');
  const state = await mockState();
  assert.equal(state.config.apiKeys.mistral.saved, true);
  assert.equal(state.config.transcription.keySaved && state.config.rewriting.keySaved, true);
  await page.waitForFunction(() => !document.querySelector('[data-section="features"]').innerText.includes('Add an API key'));
  // The form says where the key is, and has no field of its own.
  await page.click('[data-a="go:transcription"]');
  assert.match(await page.locator('[data-form="transcription"] .key-saved').innerText(), /Uses your Mistral key/);
  assert.equal(await page.locator('[data-field="transcription.apiKey"]').count(), 0);
  await page.click('[data-a="save:transcription"]');
  await page.waitForSelector('.form-status.ok');
  assert.equal((await page.evaluate(() => window.__lastSave)).apiKey, null, 'the form never sends the key');
});

check('a form without its key links to API keys, and the top page says what waits', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&scenario=nokey');
  const keysRow = page.locator('[data-section="status"] [data-a="go:keys"]', { hasText: 'API keys' });
  assert.match(await keysRow.innerText(), /API keys[\s\S]*Add a key for dictation and rewriting/);
  assert.match(await page.locator('[data-section="dictation"]').innerText(), /Waiting for a Mistral key/);
  // The Dictation status row, which says "Add an API key", opens API keys too.
  const status = page.locator('[data-section="status"] .row').first();
  assert.equal(await status.getAttribute('data-a'), 'go:keys');
  await open('settings.html?mock=1&lang=en&page=transcription&scenario=nokey');
  assert.match(await page.locator('[data-form="transcription"] .key-saved').innerText(), /No Mistral key yet/);
  await page.click('[data-form="transcription"] [data-a="go:keys"]');
  assert.equal(await page.locator('h1').innerText(), 'API keys');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('h1').innerText(), 'Transcription');
  // In Dutch too.
  await open('settings.html?mock=1&lang=nl&page=transcription&scenario=nokey');
  assert.match(await page.locator('[data-form="transcription"] .key-saved').innerText(), /Nog geen sleutel van Mistral/);
});

check('on a fresh install, saving a Mistral key makes dictation work in the same step', async ({ open, page, mockState, calls }) => {
  await open('settings.html?mock=1&lang=en&page=keys&scenario=fresh');
  // Orukeet isn't downloaded and there's no key: nothing to offer yet. Rewriting waits for Mistral, whose field is open,
  // with the offer to use Mistral for dictation too, ticked.
  assert.equal(await page.locator('[data-a^="key-use:"]').count(), 0);
  const offer = page.locator('[data-also="mistral"]');
  assert.equal(await offer.isChecked(), true);
  assert.match(await page.locator('[data-form="key-mistral"]').innerText(), /Use Mistral for dictation too[\s\S]*voxtral-mini-latest/);
  await page.fill('[data-field="key.mistral"]', 'sk-test-fix');
  await page.click('[data-a="key-save:mistral"]');
  await page.waitForFunction(() => window.__settingsMockState().dictation.status === 'ready');
  const save = (await calls()).filter(([command]) => command === 'settings_save_provider').pop()[1].save;
  assert.deepEqual(
    { target: save.target, provider: save.provider, model: save.model, apiKey: save.apiKey },
    { target: 'transcription', provider: 'mistral', model: 'voxtral-mini-latest', apiKey: null }
  );
  assert.equal((await mockState()).dictation.status, 'ready');
  // Meeting audio goes nowhere without consent (decision 10): the disclosure comes first.
  const saves = async () => (await calls()).filter(([command]) => command === 'settings_save_provider').length;
  const before = await saves();
  await page.click('[data-a="key-use:meetings:mistral"]');
  await page.waitForSelector('.dialog .facts');
  assert.match(await page.locator('.dialog').innerText(), /api\.mistral\.ai/);
  await page.keyboard.press('Escape');
  assert.equal(await saves(), before, 'Cancel sends nothing');
  assert.equal((await mockState()).config.meetings.provider, 'orukeet');
  await page.click('[data-a="key-use:meetings:mistral"]');
  await page.click('.dialog .buttons .btn.primary');
  await page.waitForFunction(() => !document.querySelector('[data-a="key-use:meetings:mistral"]'));
  const meetings = (await mockState()).config.meetings;
  assert.deepEqual([meetings.provider, meetings.consent], ['mistral', { provider: 'mistral', host: 'api.mistral.ai', mode: 'windows' }]);
});

check('the offer can be cleared, and the feature row offers the key later', async ({ open, page, mockState, calls }) => {
  await open('settings.html?mock=1&lang=en&page=keys&scenario=fresh');
  await page.locator('[data-also="mistral"]').uncheck();
  await page.fill('[data-field="key.mistral"]', 'sk-test-no-offer');
  await page.click('[data-a="key-save:mistral"]');
  await page.waitForSelector('[data-a="key-use:transcription:mistral"]');
  assert.ok(!(await calls()).some(([command]) => command === 'settings_save_provider'), 'dictation stays on Orukeet');
  assert.equal((await mockState()).config.transcription.provider, 'orukeet');
  await page.click('[data-a="key-use:transcription:mistral"]');
  await page.waitForFunction(() => window.__settingsMockState().config.transcription.provider === 'mistral');
  // Meetings never get the offer: their key form has none for them, and their row asks for consent (checked above).
  await open('settings.html?mock=1&lang=en&page=keys&scenario=nokey');
  assert.equal(await page.locator('[data-also]').count(), 0, 'dictation on Mistral needs no offer');
});

check('an established profile never gets the ticked dictation offer', async ({ open, page, mockState, calls }) => {
  // The reviewer's case: Orukeet was installed and a Mistral key saved; then the model went away.
  await open('settings.html?mock=1&lang=en&page=keys');
  await page.evaluate(() =>
    window.__settingsMockEdit((s) => {
      Object.assign(s.models.orukeet, { stage: 'missing', location: null, path: null, active: null });
      s.dictation.status = 'modelMissing';
    })
  );
  await page.waitForSelector('[data-a="key-use:transcription:mistral"]');
  await page.click('[data-a="key-edit:mistral"]');
  assert.equal(await page.locator('[data-also]').count(), 0, 'no offer when replacing a key');
  await page.fill('[data-field="key.mistral"]', 'sk-test-replace');
  await page.click('[data-a="key-save:mistral"]');
  await page.waitForSelector('[data-a="key-remove:mistral"]');
  await page.waitForTimeout(200);
  assert.ok(!(await calls()).some(([command]) => command === 'settings_save_provider'), 'dictation isn\'t switched');
  assert.equal((await mockState()).config.transcription.provider, 'orukeet');
  // The explicit button stays.
  assert.equal(await page.locator('[data-a="key-use:transcription:mistral"]').count(), 1);
});

check('the offer is checked again before it switches dictation', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en&page=keys&scenario=fresh');
  assert.equal(await page.locator('[data-also="mistral"]').isChecked(), true);
  await page.evaluate(() => (window.__settingsMockSlow.settings_save_key = 400));
  await page.fill('[data-field="key.mistral"]', 'sk-test-recheck');
  await page.click('[data-a="key-save:mistral"]');
  // Orukeet's download finishes while the key saves: dictation works on its own now.
  await page.evaluate(() =>
    window.__settingsMockEdit((s) => {
      Object.assign(s.models.orukeet, { stage: 'installed', location: 'voice', active: 'unloaded' });
      s.dictation.status = 'ready';
    })
  );
  await page.waitForSelector('[data-a="key-remove:mistral"]');
  await page.waitForTimeout(200);
  assert.ok(!(await calls()).some(([command]) => command === 'settings_save_provider'));
});

check('a missing key for a proxy leads to the feature\'s form, not API keys', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&scenario=proxy');
  const status = page.locator('[data-section="status"] .row').first();
  assert.equal(await status.getAttribute('data-a'), 'go:transcription');
  const keysRow = page.locator('[data-section="status"] [data-a="go:keys"]', { hasText: 'API keys' });
  assert.doesNotMatch(await keysRow.innerText(), /dictation/);
  await status.click();
  assert.equal(await page.locator('h1').innerText(), 'Transcription');
  assert.equal(await page.locator('[data-field="transcription.apiKey"]').count(), 1);
  assert.match(await page.locator('[data-form="transcription"]').innerText(), /This isn't Mistral's own server/);
  await open('settings.html?mock=1&lang=en&scenario=proxy&page=keys');
  assert.match(await page.locator('[data-section="used"]').innerText(), /Mistral\s*Used for rewriting\./);
});

check('a provider\'s key never goes to another server', async ({ open, page, mockState, calls }) => {
  // Rewriting on Ollama at this computer, with its own key, and an Ollama cloud key on API keys.
  await open('settings.html?mock=1&lang=en&page=keys&scenario=ollama');
  assert.match(await page.locator('[data-section="other"]').innerText(), /Ollama\s*Not used yet/);
  await page.click('[data-a="go:rewriting"]');
  // The form keeps the local server's key as its own, with Replace and Remove.
  assert.equal(await page.locator('[data-form="rewriting"] [data-a="replace-key:rewriting"]').count(), 1);
  assert.doesNotMatch(await page.locator('[data-form="rewriting"]').innerText(), /Uses your Ollama key/);
  // At ollama.com the cloud key applies.
  await page.fill('[data-field="rewriting.endpoint"]', 'https://ollama.com/api/chat');
  await page.locator('[data-field="rewriting.endpoint"]').blur();
  assert.match(await page.locator('[data-form="rewriting"] .key-saved').innerText(), /Uses your Ollama key/);
  // Model refresh at a server that isn't the provider's own sends no key of its own: the app decides, and gets null.
  await open('settings.html?mock=1&lang=en&page=transcription&scenario=cloud');
  await page.fill('[data-field="transcription.endpoint"]', 'https://proxy.example.com/v1/audio/transcriptions');
  await page.locator('[data-field="transcription.endpoint"]').blur();
  const form = page.locator('[data-form="transcription"]');
  assert.equal(await page.locator('[data-field="transcription.apiKey"]').count(), 1, 'the proxy gets a key field of its own');
  assert.match(await form.innerText(), /This isn't OpenAI's own server/);
  await page.click('[data-a="save:transcription"]');
  await page.waitForSelector('.form-status.ok');
  assert.equal((await page.evaluate(() => window.__lastSave)).apiKey, '', "OpenAI's key isn't kept for the proxy");
  assert.equal((await mockState()).config.transcription.keySaved, false);
});

check('saving or removing a key on API keys leaves an own key alone', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=keys&scenario=ownkey');
  await page.click('[data-a="key-edit:mistral"]');
  await page.fill('[data-field="key.mistral"]', 'sk-test-new');
  await page.click('[data-a="key-save:mistral"]');
  await page.waitForSelector('[data-a="key-remove:mistral"]');
  let state = await mockState();
  assert.deepEqual([state.config.rewriting.ownKey, state.config.meetings.ownKey], [true, true]);
  assert.equal(await page.locator('.key-own').count(), 2);
  assert.match(await page.locator('.key-own').first().innerText(), /Saving or removing the key above doesn't change it/);
  // The dialog names only the feature that sends this key.
  await page.click('[data-a="key-remove:mistral"]');
  const text = await page.locator('.dialog').innerText();
  assert.match(text, /for dictation until you add a key again\./);
  assert.match(text, /Own keys stay as they are: rewriting and meeting transcription\./);
  await page.click('.dialog .buttons .btn.primary');
  await page.waitForFunction(() => !window.__settingsMockState().config.apiKeys.mistral.saved);
  state = await mockState();
  assert.deepEqual(
    [state.config.transcription.keySaved, state.config.rewriting.keySaved, state.config.meetings.keySaved],
    [false, true, true]
  );
});

check('a key an older Voice removed stays removed until the feature is switched back', async ({ open, page, mockState, calls }) => {
  await open('settings.html?mock=1&lang=en&page=keys&scenario=cleared');
  assert.match(await page.locator('.key-own').innerText(), /Rewriting doesn't use the Mistral key/);
  await page.click('[data-a="key-edit:mistral"]');
  await page.fill('[data-field="key.mistral"]', 'sk-test-again');
  await page.click('[data-a="key-save:mistral"]');
  await page.waitForSelector('[data-a="key-remove:mistral"]');
  assert.equal((await mockState()).config.rewriting.keySaved, false, 'a new key doesn\'t bring it back');
  await page.click('[data-a="go:rewriting"]');
  assert.match(await page.locator('[data-form="rewriting"] .key-saved').innerText(), /Doesn't use your Mistral key/);
  await page.click('[data-form="rewriting"] [data-a="remove-key:rewriting"]');
  await page.waitForFunction(() => window.__settingsMockState().config.rewriting.keySaved);
  assert.ok((await calls()).some(([command, args]) => command === 'settings_remove_key' && args.target === 'rewriting'));
});

check('the app can move an open Settings window to API keys', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=transcription');
  await page.evaluate(() => window.__settingsMockOpenPage('keys'));
  await page.waitForSelector('h1:text("API keys")');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('h1').innerText(), 'Transcription', 'back returns to where the user was');
  // A group goes to the top page; an unknown page changes nothing.
  await page.evaluate(() => window.__settingsMockOpenPage('nonsense'));
  assert.equal(await page.locator('h1').innerText(), 'Transcription');
  await page.evaluate(() => window.__settingsMockOpenPage('meetings'));
  await page.waitForSelector('h1:text("Rukoo Voice")');
  // With an unsaved diarization change, group navigation asks once and stops if the user keeps editing.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=orukeet&diarization=pyannote-nokey');
  await page.fill('[data-field="diarization.apiKey"]', 'pk-unsaved');
  await page.evaluate(() => window.__settingsMockOpenPage('meetings'));
  await page.waitForSelector('.scrim .dialog');
  assert.equal(await page.locator('.scrim .dialog').count(), 1);
  await page.click('.scrim .dialog button:has-text("Keep editing")');
  await page.waitForSelector('.scrim', { state: 'detached' });
  assert.equal(await page.locator('h1').innerText(), 'Meeting transcription');
});

check('switching from a proxy endpoint to the provider host clears the proxy draft key before Refresh', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en&page=transcription');
  await page.selectOption('[data-field="transcription.provider"]', 'openai');
  await page.fill('[data-field="transcription.endpoint"]', 'https://proxy-a.example/v1/audio/transcriptions');
  await page.locator('[data-field="transcription.endpoint"]').blur();
  await page.fill('[data-field="transcription.apiKey"]', 'sk-proxy-a');
  // Switching to another proxy clears both the draft and the visible password field.
  await page.fill('[data-field="transcription.endpoint"]', 'https://proxy-b.example/v1/audio/transcriptions');
  await page.locator('[data-field="transcription.endpoint"]').blur();
  assert.equal(await page.inputValue('[data-field="transcription.apiKey"]'), '', 'visible key clears on host change');
  await page.fill('[data-field="transcription.apiKey"]', 'sk-proxy-secret');
  await page.fill('[data-field="transcription.endpoint"]', 'https://api.openai.com/v1/audio/transcriptions');
  await page.locator('[data-field="transcription.endpoint"]').blur();
  await page.click('[data-a="refresh:transcription"]');
  await page.waitForFunction(() => window.__settingsMockCalls.some(([cmd]) => cmd === 'settings_list_models'));
  const refresh = (await calls()).find(([cmd]) => cmd === 'settings_list_models')[1].request;
  assert.equal(refresh.endpoint, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(refresh.apiKey, null, 'proxy draft key must not be sent to OpenAI');
});

check('a Mistral realtime proxy without a key directs Speaker labels to Meeting transcription', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&speakers=mistral');
  await page.fill('[data-field="meetings.endpoint"]', 'https://proxy.example/v1/audio/transcriptions');
  await page.locator('[data-field="meetings.endpoint"]').blur();
  await page.locator('[data-field="meetings.consent"]').check();
  await page.click('[data-a="save:meetings"]');
  await page.waitForSelector('.form-status.ok');
  await page.click('[data-a="back"]');
  await page.waitForSelector('h1:text("Rukoo Voice")');
  await page.click('[data-a="go:speakers"]');
  await page.waitForSelector('h1:text("Speaker labels")');
  const body = await page.locator('.page-inner').innerText();
  assert.match(body, /Add it in Meeting transcription\./);
  assert.doesNotMatch(body, /Add it in API keys\./);
});

check('removing a key a feature uses asks first, and removes it for every feature', async ({ open, page, mockState, calls }) => {
  await open('settings.html?mock=1&lang=en&page=keys');
  await page.click('[data-a="key-remove:mistral"]');
  assert.match(await page.locator('.dialog').innerText(), /Remove the Mistral key\?[\s\S]*rewriting/);
  await page.keyboard.press('Escape');
  assert.ok(!(await calls()).some(([command]) => command === 'settings_remove_key'));
  await page.click('[data-a="key-remove:mistral"]');
  await page.click('.dialog .buttons .btn.primary');
  await page.waitForSelector('[data-field="key.mistral"]');
  assert.ok((await calls()).some(([command, args]) => command === 'settings_remove_key' && args.target === 'mistral'));
  assert.equal((await mockState()).config.rewriting.keySaved, false);
  // A provider no feature uses goes without asking.
  await page.click('[data-a="key-edit:openai"]');
  await page.fill('[data-field="key.openai"]', 'sk-test-openai');
  await page.click('[data-a="key-save:openai"]');
  await page.waitForSelector('[data-a="key-remove:openai"]');
  await page.click('[data-a="key-remove:openai"]');
  await page.waitForSelector('[data-a="key-edit:openai"]');
  assert.equal(await page.locator('.dialog').count(), 0);
});

check('the API keys page has one filled Save, on the field opened last', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=keys&scenario=fresh');
  // Rewriting waits for Mistral, so its field is open by itself.
  assert.equal(await page.locator('.btn.primary').count(), 1);
  assert.equal(await page.locator('.btn.primary').getAttribute('data-a'), 'key-save:mistral');
  await page.click('[data-a="key-edit:openai"]');
  assert.equal(await page.locator('.btn.primary').count(), 1);
  assert.equal(await page.locator('.btn.primary').getAttribute('data-a'), 'key-save:openai');
  await page.click('[data-a="key-cancel:openai"]');
  assert.equal(await page.locator('.btn.primary').getAttribute('data-a'), 'key-save:mistral');
});

check('a feature with another key from before can switch to the one key', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en&page=keys&scenario=ownkey');
  assert.equal(await page.locator('.key-own').count(), 2);
  assert.match(await page.locator('.key-own').first().innerText(), /Rewriting still uses another Mistral key from before/);
  await page.click('.key-own [data-a="remove-key:meetings"]');
  await page.waitForFunction(() => document.querySelectorAll('.key-own').length === 1);
  assert.ok((await calls()).some(([command, args]) => command === 'settings_remove_key' && args.target === 'meetings'));
  await page.click('[data-a="go:rewriting"]');
  assert.match(await page.locator('[data-form="rewriting"] .key-saved').innerText(), /Uses another Mistral key from before/);
});

check('a custom server keeps its key in its own form', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=transcription');
  await page.selectOption('[data-field="transcription.provider"]', 'custom');
  await page.fill('[data-field="transcription.apiKey"]', 'server-key');
  await page.fill('[data-field="transcription.model"]', 'whisper');
  await page.click('[data-a="save:transcription"]');
  await page.waitForSelector('.form-status.ok');
  assert.equal((await page.evaluate(() => window.__lastSave)).apiKey, 'server-key');
});

check('a model list that arrives after the endpoint changed is dropped', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=rewriting');
  await page.click('[data-a="refresh:rewriting"]');
  await page.fill('[data-field="rewriting.endpoint"]', 'http://localhost:9999/v1/chat/completions');
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('[data-form="rewriting"] .field-help').count(), 0);
  assert.equal(await page.locator('#models-rewriting option').count(), 0);
});

check('the dictionary follows Ownkey\'s rules', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=dictionary');
  await page.fill('[data-field="dict.word"]', '  rukoo  ');
  await page.press('[data-field="dict.word"]', 'Enter');
  const words = (await mockState()).config.dictionary.vocabulary;
  assert.deepEqual(words.filter((w) => w.toLowerCase() === 'rukoo'), ['rukoo'], 'replaced case-insensitively, not duplicated');
  await page.click('[data-a="dict-mode"]');
  await page.fill('[data-field="dict.from"]', 'Same');
  await page.fill('[data-field="dict.to"]', 'Same');
  await page.click('[data-a="dict-add"]');
  assert.match(await page.locator('[role="alert"]').innerText(), /The two spellings are identical\./);
  await page.click('[data-a^="dict-remove:fix:rocco"]');
  assert.equal((await mockState()).config.dictionary.corrections.some((c) => c.from === 'rocco'), false);
});

check('a model in Ownkey\'s folder offers no Remove download', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=transcription');
  assert.equal(await page.locator('[data-a="model:orukeet:remove"]').count(), 0);
  assert.match(await page.locator('.model-card').innerText(), /Shared with Ownkey\. Remove it in Ownkey\./);
});

check('Storage opens the recordings folder and offers no Browse that 0.1 would refuse', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=storage');
  assert.equal(await page.locator('[data-a="open:recordings"]').count(), 1);
  assert.equal(await page.locator('[data-a="folder:recordings"]').count(), 0);
  // The mock answers as the engine does.
  const refused = await page.evaluate(async () => {
    const { invoke } = await import('./lib/bridge.js');
    return invoke('settings_choose_folder', { purpose: 'recordings' }).then(
      () => null,
      (error) => error?.code
    );
  });
  assert.equal(refused, 'invalid_value');
});

check('a Settings state that isn\'t newer than the shown one is dropped', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&theme=dark');
  const row = page.locator('[data-a="toggle:dictation.readyChime"]');
  assert.equal(await row.getAttribute('aria-checked'), 'false');
  const shown = await mockState();
  const stale = structuredClone(shown);
  stale.config.dictation.readyChime = true;
  await page.evaluate((next) => window.__settingsMockSend(next), stale);
  await page.waitForTimeout(150);
  assert.equal(await row.getAttribute('aria-checked'), 'false', 'same seq: built before the shown state');
  await page.evaluate((next) => window.__settingsMockSend({ ...next, seq: next.seq + 1 }), stale);
  await page.waitForSelector('[data-a="toggle:dictation.readyChime"][aria-checked="true"]');
});

check('a change whose event arrives before the first settings_state answer stays on screen', async ({ open, page, mockState }) => {
  // The mock's first answer is the state from before the change, with the lower seq.
  await open('settings.html?mock=1&lang=en&theme=dark&eventFirst=1');
  await page.waitForTimeout(300);
  const app = await mockState();
  assert.equal(app.config.dictation.readyChime, true);
  assert.equal(await page.locator('[data-a="toggle:dictation.readyChime"]').getAttribute('aria-checked'), 'true', 'the older answer came back');
});

check('a development copy can\'t import or start at login', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&scenario=dev');
  assert.equal(await page.locator('[data-a="toggle:dictation.startAtLogin"]').isDisabled(), true);
  await page.click('[data-a="go:import"]');
  assert.equal(await page.locator('[data-a="import"]').isDisabled(), true);
  assert.match(await page.locator('.page-actions').innerText(), /--import-ownkey <copy>/);
});

check('a development copy starts on F13 and F14 on Windows and on the installed keys on a Mac', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&scenario=dev');
  assert.match(await page.locator('[data-section="status"]').innerText(), /Hold F13 to dictate/);
  await page.click('[data-a="choose:dictation.hotkey"]');
  assert.match(await page.locator('body').innerText(), /Development copies start with F13 and F14/);
  await open('settings.html?mock=1&lang=en&scenario=dev&platform=macos');
  assert.match(await page.locator('[data-section="status"]').innerText(), /Hold Right Option to dictate\. Hold Right Command to change selected text\./);
  await page.click('[data-a="choose:dictation.hotkey"]');
  assert.doesNotMatch(await page.locator('body').innerText(), /Development copies start with F13/);
});

check('Screen recording shows for a Voice that has it, and saves the choice', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en');
  assert.equal(await page.locator('[data-a^="seg:meetings.screen:"]').count(), 0, 'no screen feature, no row');
  await open('settings.html?mock=1&lang=en&page=storage');
  assert.doesNotMatch(await page.locator('.page').innerText(), /drops the video first/);
  await open('settings.html?mock=1&lang=en&features=screen');
  const row = page.locator('.row', { has: page.locator('[data-a^="seg:meetings.screen:"]') });
  assert.match(await row.innerText(), /Screen recording/);
  assert.equal(await row.locator('.note').count(), 0, 'this computer records everything');
  await page.click('[data-a="seg:meetings.screen:video"]');
  assert.equal((await mockState()).config.meetings.screen, 'video');
  await page.waitForSelector('[data-a="seg:meetings.screen:video"][aria-selected="true"]');
  await open('settings.html?mock=1&lang=en&page=storage&features=screen');
  assert.match(await page.locator('.page').innerText(), /When the disk fills up, Voice drops the video first, then the frames, and never the audio\./);
});

check('Screen recording says what this computer can\'t record, and is off where Windows can\'t capture', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&noEncoder=1&noOcr=1');
  const notes = page.locator('.row .note');
  assert.deepEqual(await notes.allInnerTexts(), [
    'This computer has no hardware video encoder, so Video records frames only.',
    'Windows has no text recognition language installed, so frames are saved without their text.'
  ]);
  await open('settings.html?mock=1&lang=nl&noEncoder=1&noOcr=1');
  assert.deepEqual(await notes.allInnerTexts(), [
    'Deze computer heeft geen hardware-video-encoder, dus Video neemt alleen beelden op.',
    'Windows heeft geen taal voor tekstherkenning, dus beelden worden zonder tekst bewaard.'
  ]);
  await open('settings.html?mock=1&lang=en&screenUnavailable=1');
  assert.deepEqual(await notes.allInnerTexts(), ['Screen recording needs Windows 10 version 2004 or later.']);
  assert.equal(await page.locator('[data-a="seg:meetings.screen:frames"]').isDisabled(), true);
  await page.locator('[data-a="seg:meetings.screen:frames"]').click({ force: true });
  assert.equal((await mockState()).config.meetings.screen, 'off', 'a disabled choice saves nothing');
});

// ---------- speaker labels ----------

const SPEAKER_TEXT = {
  off: 'Off during meetings. Diarize a finished meeting by hand in Rukoo Mail.',
  platform: 'Speaker labels work on Windows only in this version.',
  cpu: 'This processor lacks BMI2, which speaker labels need. Meetings label the whole call as one speaker.',
  runtime: 'The speaker label runtime is missing from this installation. Reinstall Rukoo Voice.',
  notPublished: "Speaker labels aren't available on macOS yet. Meetings label the whole call as one speaker.",
  runtimeFailed: "The speaker label runtime couldn't start. Voice tries again after a restart.",
  model: 'Download the speaker model to label speakers.',
  modelDamaged: 'The speaker model is damaged. Remove it and download it again.',
  key: 'Transcription and labels wait for a Mistral API key. Add it in API keys.',
  consent: 'Transcription and labels wait until you agree to stream meeting audio to Mistral.'
};

check('the Speaker labels row shows only with the feature, and says why labels are off', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=meetings');
  assert.equal(await page.locator('[data-a="go:speakers"]').count(), 0, 'no speakers feature, no row');
  await open('settings.html?mock=1&lang=en&page=meetings&speakers=ready');
  assert.match(await page.locator('[data-a="go:speakers"]').innerText(), /Speaker labels\s+Nemotron/);
  await open('settings.html?mock=1&lang=en&page=meetings&speakers=cpu');
  const text = await page.locator('[data-a="go:speakers"]').innerText();
  assert.match(text, /Unavailable/);
  assert.ok(text.includes(SPEAKER_TEXT.cpu), text);
  // The switch off still lets a finished meeting be diarized by hand.
  await open('settings.html?mock=1&lang=en&page=meetings&speakers=off');
  assert.match(await page.locator('[data-a="go:speakers"]').innerText(), /Speaker labels\s+Manual · Nemotron/);
  // Off when nothing can diarize: the switch off and no model.
  await open('settings.html?mock=1&lang=en&page=meetings&speakers=model');
  await page.evaluate(() => window.__settingsMockEdit((s) => (s.config.meetings.liveSpeakers = false)));
  await page.waitForSelector('[data-a="go:speakers"] .value:text-is("Off")');
});

check('the Speaker labels row names who labels, and Manual when the switch is off', async ({ open, page }) => {
  const value = () => page.locator('[data-a="go:speakers"] .value').innerText();
  for (const [query, en, nl] of [
    ['meetingModel=realtime&diarization=nemotron', 'Mistral Realtime', 'Mistral Realtime'],
    ['meetingModel=batch&diarization=nemotron', 'Nemotron', 'Nemotron'],
    ['meetingModel=batch&diarization=pyannote', 'pyannoteAI', 'pyannoteAI'],
    ['meetingModel=orukeet&diarization=pyannote-nokey', 'Unavailable', 'Niet beschikbaar']
  ]) {
    await open(`settings.html?mock=1&lang=en&page=meetings&${query}`);
    assert.equal(await value(), en, query);
    await open(`settings.html?mock=1&lang=nl&page=meetings&${query}`);
    assert.equal(await value(), nl, query);
  }
  for (const [diarization, en, nl] of [
    ['pyannote', 'Manual · pyannoteAI', 'Handmatig · pyannoteAI'],
    ['nemotron', 'Manual · Nemotron', 'Handmatig · Nemotron']
  ]) {
    for (const [lang, text] of [
      ['en', en],
      ['nl', nl]
    ]) {
      await open(`settings.html?mock=1&lang=${lang}&page=meetings&meetingModel=batch&diarization=${diarization}`);
      await page.click('[data-a="go:speakers"]');
      await page.click('[data-section="diarization-provider"] [data-a="toggle:meetings.liveSpeakers"]');
      await page.click('[data-a="back"]');
      await page.waitForSelector(`[data-a="go:speakers"] .value:text-is("${text}")`);
    }
  }
});

check('a Voice with screen recording and speaker labels shows both rows, each from its own feature', async ({ open, page }) => {
  const rows = async () => ({
    screen: await page.locator('[data-a^="seg:meetings.screen:"]').count(),
    speakers: await page.locator('[data-a="go:speakers"]').count()
  });
  await open('settings.html?mock=1&lang=en&page=meetings&features=screen,speakers');
  assert.deepEqual(await rows(), { screen: 3, speakers: 1 });
  assert.match(await page.locator('[data-a="go:speakers"]').innerText(), /Speaker labels/);
  await open('settings.html?mock=1&lang=en&page=meetings&features=screen');
  assert.deepEqual(await rows(), { screen: 3, speakers: 0 }, 'screen alone');
  await open('settings.html?mock=1&lang=en&page=meetings&features=speakers');
  assert.deepEqual(await rows(), { screen: 0, speakers: 1 }, 'speakers alone');
});

check('every reason labels are off shows its text on the Speaker labels page', async ({ open, page }) => {
  for (const [reason, text] of Object.entries(SPEAKER_TEXT)) {
    await open(`settings.html?mock=1&lang=en&page=speakers&speakers=${reason}`);
    // Mistral's reasons show where Mistral labels, in the built-in callout; Nemotron's in the provider's status row.
    const where = ['key', 'consent'].includes(reason) ? '[data-section="diarization"]' : '[data-section="diarization-provider"] .diarization-status';
    const status = await page.locator(where).innerText();
    assert.ok(status.includes(text), `${reason}: ${status}`);
    assert.match(status, reason === 'off' ? /\bManual\b/ : /Unavailable/, reason);
  }
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=ready');
  assert.match(await page.locator('.diarization-status').innerText(), /Ready\. New meetings label each voice on the call\.[\s\S]*On/);
  assert.equal(await page.inputValue('[data-field="diarization.provider"]'), 'nemotron');
});

check('a platform that cannot run the model is not offered its download', async ({ open, page }) => {
  // macOS has no published speaker runtime: a download would fetch 107 MB that cannot run here.
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=notPublished');
  const card = page.locator('[data-section="diarization-provider"]');
  assert.match(await card.locator('.diarization-status').innerText(), /aren't available on macOS yet/);
  assert.equal(await card.locator('[data-a="model:nemotron:download"]').count(), 0, 'no Download');
  assert.equal(await card.locator('[data-a="model:nemotron:remove"]').count(), 0);
  assert.doesNotMatch(await card.innerText(), /Model files/, 'no model row');
  assert.doesNotMatch(await card.innerText(), /107 MB download/);
  // The rest of the card stays useful: the switch is there, and it applies to new meetings.
  assert.equal(await card.locator('[data-a="toggle:meetings.liveSpeakers"]').count(), 1);
  // With pyannoteAI saved, choosing Nemotron there offers no download either: pyannoteAI's reasons say nothing of it.
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=notPublished&diarization=pyannote');
  await page.selectOption('[data-field="diarization.provider"]', 'nemotron');
  await page.waitForSelector(`${DIARIZATION_PROVIDER} :text("Not saved")`);
  assert.equal(await card.locator('[data-a="model:nemotron:download"]').count(), 0, 'no Download for an unsaved Nemotron');
  assert.doesNotMatch(await card.innerText(), /Model files/);
  // A platform where labels can run keeps its download, also when the model is missing, and also before Save.
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=model');
  assert.equal(await page.locator('[data-a="model:nemotron:download"]').count(), 1);
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=model&diarization=pyannote');
  await page.selectOption('[data-field="diarization.provider"]', 'nemotron');
  await page.waitForSelector(`${DIARIZATION_PROVIDER} :text("Not saved")`);
  assert.equal(await page.locator('[data-a="model:nemotron:download"]').count(), 1);
});

check('a Mac mock shows Mac folders and no Ownkey', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=ready');
  const windows = await page.locator('[data-section="diarization-provider"]').innerText();
  assert.match(windows, /C:\\Users\\you\\AppData\\Local\\Ownkey\\models\\nemotron-3-diarization/);
  assert.match(windows, /Shared with Ownkey\. Remove it in Ownkey\./);
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=ready&platform=macos');
  const mac = await page.locator('[data-section="diarization-provider"]').innerText();
  assert.match(mac, /\/Users\/you\/Library\/Application Support\/Rukoo Voice\/models\/nemotron-3-diarization/);
  assert.doesNotMatch(mac, /Ownkey/);
  assert.match(mac, /Remove download/);
  // The rest of the Mac page follows: a Mac's meetings folder, and no Ownkey anywhere.
  await open('settings.html?mock=1&lang=en&page=storage&platform=macos');
  assert.doesNotMatch(await page.locator('body').innerText(), /Ownkey/);
});

check('speaker GPU acceleration saves by keyboard, notes CPU-only runtime, and hides where unsupported', async ({ open, page, mockState }) => {
  for (const [lang, label, cpuNote] of [
    ['en', 'GPU acceleration', /CPU runtime only/],
    ['nl', 'GPU-versnelling', /alleen de CPU-runtime/]
  ]) {
    await open(`settings.html?mock=1&lang=${lang}&page=speakers&speakers=ready`);
    const checkbox = page.getByRole('checkbox', { name: label, exact: true });
    assert.equal(await checkbox.isChecked(), false);
    assert.equal(await page.locator('#speakers-gpu-note').count(), 0);
    await checkbox.press('Space');
    assert.equal((await mockState()).config.meetings.speakersGpu, true);
    assert.equal(await checkbox.isChecked(), true);
    assert.match(await page.locator('#speakers-gpu-note').innerText(), cpuNote);
  }
  for (const reason of ['notPublished', 'platform', 'cpu']) {
    await open(`settings.html?mock=1&lang=en&page=speakers&speakers=${reason}`);
    assert.equal(await page.locator('[data-field="meetings.speakersGpu"]').count(), 0, reason);
  }
  // Turning live labels off on an unsupported CPU keeps the GPU checkbox hidden.
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=cpu');
  await page.click('[data-a="toggle:meetings.liveSpeakers"]');
  await page.waitForSelector('.diarization-status :text("This processor lacks BMI2, which Nemotron needs.")');
  assert.equal(await page.locator('[data-field="meetings.speakersGpu"]').count(), 0);
});

check('the switch stays usable without the model and applies to new meetings', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=model');
  const toggle = page.locator('[data-a="toggle:meetings.liveSpeakers"]');
  assert.equal(await toggle.isDisabled(), false);
  assert.match(await toggle.innerText(), /Applies to meetings you start from now on\./);
  await toggle.click();
  assert.equal((await mockState()).config.meetings.liveSpeakers, false);
  // Off, and nothing to diarize a finished meeting with either until the model is there.
  await page.waitForSelector('.diarization-status :text("Download the speaker model to label speakers.")');
  assert.equal(await page.locator('.diarization-status .status').innerText(), 'Off');
  // Downloading the model makes labels ready once the switch is on again.
  await toggle.click();
  await page.click('[data-a="model:nemotron:download"]');
  await page.waitForSelector('.diarization-status :text("Ready. New meetings label each voice on the call.")', { timeout: 10000 });
  assert.equal((await mockState()).models.nemotron.removable, true);
  // Nemotron has no loaded state, so its files never read "Not active" next to a ready status.
  assert.equal(await page.locator('[data-section="diarization-provider"] .model-status').innerText(), 'Installed');
});

check('Error details shows why the runtime failed or the model is damaged', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=runtimeFailed');
  await page.click('[data-a^="speakers-details"]');
  assert.match(await page.locator('.dialog').innerText(), /couldn't start/);
  assert.match(await page.locator('.dialog .detail').innerText(), /nemo_speech_asr_c\.dll/);
  await page.keyboard.press('Escape');
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=modelDamaged');
  await page.click('[data-a^="speakers-details"]');
  assert.match(await page.locator('.dialog .detail').innerText(), /Checksum mismatch/);
  await page.keyboard.press('Escape');
  // A reason without an error text has no Error details.
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=runtime');
  assert.equal(await page.locator('[data-a^="speakers-details"]').count(), 0);
});

check('Mistral labels a streamed meeting, and a stopped meeting is called out', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=mistral');
  const status = await page.locator('[data-section="diarization"]').innerText();
  assert.match(status, /Built-in speaker diarization[\s\S]*Mistral Realtime tells the voices on the call apart[\s\S]*\bOn\b/);
  await page.click('[data-a="go:meetingTranscription"]');
  assert.equal(await page.locator('h1').innerText(), 'Meeting transcription');
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=stopped');
  assert.match(await page.locator('[data-section="diarization-provider"]').innerText(), /Speaker labels stopped for the current meeting\. Recording and transcription go on\./);
});

check('removing the Mistral key turns Mistral labels off and points to API keys', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=speakers&speakers=mistral');
  assert.match(await page.locator('[data-section="diarization"] .diarization-callout').innerText(), /\bOn\b/);
  await page.click('[data-a="go:meetingTranscription"]');
  // The form's key line leads to the one place the key is.
  await page.click('[data-form="meetings"] [data-a="go:keys"]');
  await page.click('[data-a="key-remove:mistral"]');
  await page.click('.dialog .buttons .btn.primary');
  await page.waitForSelector('[data-field="key.mistral"]');
  const state = await mockState();
  assert.equal(state.config.meetings.keySaved, false);
  assert.equal(state.config.meetings.consent?.mode, 'stream', 'the agreement stays');
  assert.equal(state.speakers.reason, 'key');
  await page.click('[data-a="back"]');
  assert.match(await page.locator('[data-form="meetings"] .key-saved').innerText(), /No Mistral key yet/);
  await page.click('[data-a="back"]');
  const status = await page.locator('[data-section="diarization"]').innerText();
  assert.ok(status.includes(SPEAKER_TEXT.key), status);
  assert.match(status, /Unavailable/);
  await page.click('[data-a="back"]');
  const row = await page.locator('[data-a="go:speakers"]').innerText();
  assert.ok(row.includes(SPEAKER_TEXT.key), row);
});

// ---------- speaker diarization ----------

const DIARIZATION = '[data-section="diarization"]';
const DIARIZATION_PROVIDER = '[data-section="diarization-provider"]';
const PYANNOTE_CONSENT = `${DIARIZATION_PROVIDER} .consent`;
const savedDiarization = async (page) => {
  await page.click('[data-a="save:diarization"]');
  await page.waitForSelector(`${DIARIZATION_PROVIDER} .form-status.ok`);
  return page.evaluate(() => window.__lastSave);
};

check('Meeting transcription says whether the meeting model labels speakers itself', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription');
  assert.equal(await page.locator(DIARIZATION).count(), 0, 'no speakers feature, no section');
  // Mistral's realtime model labels the call itself; the provider below only works on finished meetings.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=realtime&diarization=nemotron');
  const sections = await page.locator('section').evaluateAll((nodes) => nodes.map((node) => node.dataset.section));
  assert.deepEqual(sections, ['intro', 'form', 'diarization', 'diarization-provider'], 'speaker diarization comes right after the form');
  const builtIn = await page.locator(DIARIZATION).innerText();
  assert.match(builtIn, /Speaker diarization[\s\S]*Built-in speaker diarization[\s\S]*Identify speakers during meetings/);
  assert.equal(await page.locator(`${DIARIZATION} [data-a="toggle:meetings.liveSpeakers"]`).count(), 1);
  const post = await page.locator(DIARIZATION_PROVIDER).innerText();
  assert.match(post, /Post-meeting diarization[\s\S]*never runs by itself[\s\S]*Diarization provider/);
  assert.equal(await page.locator(`${DIARIZATION_PROVIDER} [data-a="toggle:meetings.liveSpeakers"]`).count(), 0, 'one live switch');
  assert.match(await page.locator('.diarization-status').innerText(), /Ready to diarize finished meetings/);
  // A batch model and Orukeet don't, so the provider labels during meetings too. Under Mistral's batch model the route
  // right above the switch already says where the audio goes, so the switch says only what it does and when; with
  // Orukeet nothing leaves the computer, no route shows, and the switch names Nemotron and where it runs.
  for (const [model, help] of [
    ['batch', /^Identify speakers during meetings\s+Labels the voices while a meeting records\. Applies to meetings you start from now on\.$/],
    ['orukeet', /Nemotron labels the voices on this computer while a meeting records\./]
  ]) {
    await open(`settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=${model}&diarization=nemotron`);
    assert.match(await page.locator(DIARIZATION).innerText(), /No built-in speaker diarization[\s\S]*doesn't tell voices apart/, model);
    assert.doesNotMatch(await page.locator(DIARIZATION_PROVIDER).innerText(), /Post-meeting diarization/, model);
    const toggle = page.locator(`${DIARIZATION_PROVIDER} [data-a="toggle:meetings.liveSpeakers"]`);
    assert.match((await toggle.innerText()).trim(), help, model);
    assert.match(await page.locator(DIARIZATION_PROVIDER).innerText(), /Nemotron \(on this computer\)/);
  }
});

check('each local promise covers its own operation, and the audio route shows at the choice', async ({ open, page }) => {
  const route = () => page.locator(`${DIARIZATION_PROVIDER} .route`);
  // Orukeet transcribes here while pyannoteAI labels live: the intro speaks of transcription only, and the route says
  // the call audio streams, on Meeting transcription and on Speaker labels.
  for (const name of ['meetingTranscription', 'speakers']) {
    await open(`settings.html?mock=1&lang=en&page=${name}&meetingModel=orukeet&diarization=pyannote`);
    assert.equal(await route().innerText(), 'Transcription stays on this computer. Speaker labels stream call audio to pyannoteAI.', name);
  }
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=orukeet&diarization=pyannote');
  const intro = await page.locator('[data-section="intro"]').innerText();
  assert.match(intro, /Orukeet transcribes meetings on this computer\./);
  assert.doesNotMatch(intro, /keeps the audio/);
  // Live labels off: only the meetings the user diarizes go, the track they choose.
  await page.click(`${DIARIZATION_PROVIDER} [data-a="toggle:meetings.liveSpeakers"]`);
  await page.waitForSelector(`${DIARIZATION_PROVIDER} .route:has-text("Manual speaker labeling uploads the chosen track to pyannoteAI.")`);
  assert.equal(await route().innerText(), 'Transcription stays on this computer. Manual speaker labeling uploads the chosen track to pyannoteAI.');
  // Cloud transcription with Nemotron: Nemotron's help speaks of speaker labels only.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=nemotron');
  assert.equal(await route().innerText(), 'Transcription goes to Mistral. Speaker labels stay on this computer.');
  const help = await page.locator(`${DIARIZATION_PROVIDER} .field-help`).first().innerText();
  assert.match(help, /^Nemotron identifies speakers on this computer\./);
  assert.doesNotMatch(help, /never leaves this computer/);
  // Mistral Realtime labels in its own stream; pyannoteAI only gets the meetings the user diarizes.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=realtime&diarization=pyannote');
  assert.equal(await route().innerText(), 'Transcription and live speaker labels go to Mistral. Manual speaker labeling uploads the chosen track to pyannoteAI.');
  // Nothing leaves the computer: no route line.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=orukeet&diarization=nemotron');
  assert.equal(await route().count(), 0);
  // The route follows the form before Save: pyannoteAI chosen and not saved.
  await page.selectOption('[data-field="diarization.provider"]', 'pyannote');
  assert.equal(await route().innerText(), 'Transcription stays on this computer. Speaker labels stream call audio to pyannoteAI.');
  // Dutch.
  await open('settings.html?mock=1&lang=nl&page=speakers&meetingModel=orukeet&diarization=pyannote');
  assert.equal(await route().innerText(), 'De transcriptie blijft op deze computer. Voor sprekerlabels gaat de gespreksaudio als stream naar pyannoteAI.');
  await open('settings.html?mock=1&lang=nl&page=meetingTranscription&meetingModel=batch&diarization=nemotron');
  assert.equal(await route().innerText(), 'De transcriptie gaat naar Mistral. Sprekerlabels blijven op deze computer.');
  assert.match(await page.locator('[data-section="intro"]').innerText(), /Orukeet transcribeert vergaderingen op deze computer\./);
  assert.match(await page.locator(`${DIARIZATION_PROVIDER} .field-help`).first().innerText(), /^Nemotron herkent sprekers op deze computer\./);
});

check('the line under Model follows the model while it is typed; speaker diarization keeps to the saved transcription', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=nemotron');
  const model = page.locator('[data-field="meetings.model"]');
  const callout = () => page.locator(`${DIARIZATION} .diarization-callout`).innerText();
  const pending = /Speaker labels follow the saved transcription\. Save the meeting transcription above to apply its changes\./;
  // The answer shows right under the Model field, which it follows.
  const line = page.locator('[data-form="meetings"] .builtin-line');
  assert.equal(await line.innerText(), 'No built-in speaker diarization');
  assert.equal(
    await page.evaluate(() => document.querySelector('[data-field="meetings.model"]').closest('label').nextElementSibling?.classList.contains('builtin-line')),
    true,
    'the line follows the Model field directly'
  );
  assert.doesNotMatch(await callout(), pending);
  await model.click();
  await model.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await page.keyboard.type('voxtral-mini-transcribe-realtime-3');
  await page.waitForSelector('[data-form="meetings"] .builtin-line[data-built-in="true"]');
  assert.equal(await line.innerText(), 'Built-in speaker diarization');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.field), 'meetings.model', 'typing goes on in the field');
  assert.equal(await model.inputValue(), 'voxtral-mini-transcribe-realtime-3');
  // Below, the saved batch model still decides: no built-in callout or switch, and a note that Save applies the change.
  // Its help names the saved model, so it isn't read as the one just typed.
  assert.match(await callout(), /^No built-in speaker diarization\s+The saved transcription model doesn't tell voices apart\./);
  assert.match(await callout(), pending);
  assert.equal(await page.locator(`${DIARIZATION} [data-a="toggle:meetings.liveSpeakers"]`).count(), 0, 'no built-in switch before Save');
  assert.equal(await page.locator(LIVE).count(), 1, "the saved provider's switch stays");
  assert.equal((await mockState()).config.meetings.model, 'voxtral-mini-latest', 'nothing saved');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('x');
  assert.equal(await line.innerText(), 'Built-in speaker diarization', 'still the realtime prefix');
  // The saved model typed again: nothing waits, and the note goes.
  await model.fill('voxtral-mini-latest');
  await page.waitForSelector('[data-form="meetings"] .builtin-line[data-built-in="false"]');
  assert.doesNotMatch(await callout(), pending);
  assert.match(await callout(), /This transcription model doesn't tell voices apart\./);
  // Orukeet picked and not saved: it never labels speakers itself and transcribes here, yet the route below still
  // names the saved Mistral until the form is saved.
  await page.selectOption('[data-field="meetings.provider"]', 'orukeet');
  await page.waitForSelector(`${DIARIZATION} .note:has-text("Speaker labels follow the saved transcription.")`);
  assert.equal(await line.count(), 0, 'Orukeet has no Model field');
  assert.equal(await page.locator(`${DIARIZATION_PROVIDER} .route`).innerText(), 'Transcription goes to Mistral. Speaker labels stay on this computer.');
  // Saved, the state agrees: the built-in callout with its switch, and the note goes.
  await page.selectOption('[data-field="meetings.provider"]', 'mistral');
  await page.fill('[data-field="meetings.model"]', 'voxtral-mini-transcribe-realtime-3');
  assert.match(await callout(), /^No built-in speaker diarization[\s\S]*Speaker labels follow the saved transcription/);
  await page.locator('[data-field="meetings.consent"]').check();
  await page.click('[data-a="save:meetings"]');
  await page.waitForSelector('[data-form="meetings"] .form-status.ok');
  assert.equal((await mockState()).speakers.builtIn, true);
  await page.waitForSelector(`${DIARIZATION} [data-a="toggle:meetings.liveSpeakers"]`);
  assert.match(await callout(), /^Built-in speaker diarization/);
  assert.doesNotMatch(await page.locator(DIARIZATION).innerText(), pending);
  // Dutch.
  await open('settings.html?mock=1&lang=nl&page=meetingTranscription&meetingModel=batch&diarization=nemotron');
  await page.fill('[data-field="meetings.model"]', 'voxtral-mini-transcribe-realtime-3');
  await page.waitForSelector('[data-form="meetings"] .builtin-line[data-built-in="true"]');
  assert.equal(await page.locator('[data-form="meetings"] .builtin-line').innerText(), 'Ingebouwde sprekerherkenning');
  assert.match(
    await callout(),
    /^Geen ingebouwde sprekerherkenning[\s\S]*Sprekerlabels volgen de opgeslagen transcriptie\. Sla de vergadertranscriptie hierboven op om de wijzigingen toe te passen\./
  );
});

check('the diarization provider switches between Nemotron and pyannoteAI, saved with Save', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=nemotron');
  const card = page.locator(DIARIZATION_PROVIDER);
  assert.equal(await card.locator('[data-field="meetings.speakersGpu"]').count(), 1);
  assert.equal(await card.locator('[data-a="save:diarization"]').count(), 0, 'nothing to save for the saved Nemotron');
  await page.selectOption('[data-field="diarization.provider"]', 'pyannote');
  assert.equal(await card.locator('[data-field="meetings.speakersGpu"]').count(), 0, "Nemotron's settings go");
  assert.equal(await page.inputValue('[data-field="diarization.apiKey"]'), '');
  assert.equal(await page.inputValue('[data-field="diarization.endpoint"]'), 'https://api.pyannote.ai/v1');
  assert.equal(await page.inputValue('[data-field="diarization.model"]'), 'precision-3');
  assert.match(await card.locator('[data-field="diarization.model"]').innerText(), /Precision-3 \(recommended\)[\s\S]*Precision-2[\s\S]*Community-1/);
  assert.match(await card.innerText(), /Live-1 model/);
  assert.match(await card.locator('.diarization-status').innerText(), /Save to use pyannoteAI and identify speakers during meetings\.[\s\S]*Not saved/);
  // The route says where the audio goes, once: the switch right under it says what it does and when.
  assert.equal(await card.locator('.route').innerText(), 'Transcription goes to Mistral. Speaker labels stream call audio to pyannoteAI.');
  const liveHelp = await card.locator(`[data-a="toggle:meetings.liveSpeakers"]`).innerText();
  assert.match(liveHelp, /Labels the voices while a meeting records\. Applies to meetings you start from now on\./);
  assert.doesNotMatch(liveHelp, /pyannoteAI/, 'the destination shows once, in the route');
  assert.equal((await mockState()).config.meetings.diarizationProvider, 'nemotron', 'nothing saved yet');
  // Back to the saved provider shows its settings again.
  await page.selectOption('[data-field="diarization.provider"]', 'nemotron');
  assert.equal(await card.locator('[data-field="meetings.speakersGpu"]').count(), 1);
  assert.doesNotMatch(await card.innerText(), /Not saved/);
  // pyannoteAI with a key and the agreement, saved.
  await page.selectOption('[data-field="diarization.provider"]', 'pyannote');
  await page.fill('[data-field="diarization.apiKey"]', 'pk-ok');
  await page.locator('[data-field="diarization.consent"]').check();
  assert.deepEqual(await savedDiarization(page), {
    target: 'diarization',
    provider: 'pyannote',
    endpoint: 'https://api.pyannote.ai/v1',
    model: 'precision-3',
    apiKey: 'pk-ok',
    consent: true,
    liveSpeakers: null
  });
  let state = await mockState();
  assert.equal(state.config.meetings.diarizationProvider, 'pyannote');
  assert.equal(state.config.meetings.diarizationKeySaved, true);
  assert.equal(state.speakers.engine, 'pyannote');
  assert.equal(await card.locator('.key-saved').count(), 1, 'the key shows as Key saved');
  assert.match(await card.locator('.diarization-status').innerText(), /Ready\. New meetings get speaker labels from pyannoteAI\./);
  // Nemotron again: Save says it removes the key, and sends nothing of pyannoteAI's.
  await page.selectOption('[data-field="diarization.provider"]', 'nemotron');
  assert.match(await card.innerText(), /Saving removes the pyannoteAI API key from this computer\./);
  assert.deepEqual(await savedDiarization(page), { target: 'diarization', provider: 'nemotron', endpoint: '', model: '', apiKey: '', consent: false, liveSpeakers: null });
  state = await mockState();
  assert.deepEqual([state.config.meetings.diarizationProvider, state.config.meetings.diarizationKeySaved], ['nemotron', false]);
});

check('the live switch and GPU acceleration save at once from the diarization card', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=orukeet&diarization=nemotron');
  const card = page.locator(DIARIZATION_PROVIDER);
  const toggle = card.locator('[data-a="toggle:meetings.liveSpeakers"]');
  assert.equal(await toggle.getAttribute('role'), 'switch');
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  await toggle.click();
  assert.equal((await mockState()).config.meetings.liveSpeakers, false);
  await page.waitForSelector(`${DIARIZATION_PROVIDER} [data-a="toggle:meetings.liveSpeakers"][aria-checked="false"]`);
  assert.match(await card.locator('.diarization-status').innerText(), /Off during meetings\. Diarize a finished meeting by hand in Rukoo Mail\.[\s\S]*Manual/);
  // The GPU checkbox is the one Speaker labels had: its title, help and CPU-only note tied to it.
  const checkbox = page.getByRole('checkbox', { name: 'GPU acceleration', exact: true });
  assert.equal(await checkbox.getAttribute('data-field'), 'meetings.speakersGpu');
  assert.equal(await checkbox.getAttribute('aria-labelledby'), 'speakers-gpu-title');
  assert.equal(await checkbox.getAttribute('aria-describedby'), 'speakers-gpu-help');
  await checkbox.focus();
  await checkbox.press('Space');
  assert.equal((await mockState()).config.meetings.speakersGpu, true);
  await page.waitForSelector('#speakers-gpu-note');
  assert.equal(await checkbox.getAttribute('aria-describedby'), 'speakers-gpu-help speakers-gpu-note');
  assert.match(await page.locator('#speakers-gpu-note').innerText(), /CPU runtime only/);
  assert.ok(!(await page.evaluate(() => window.__settingsMockCalls)).some(([command, args]) => command === 'settings_save_provider' || (command === 'settings_set' && !['meetings.liveSpeakers', 'meetings.speakersGpu'].includes(args.key))));
});

const LIVE = `${DIARIZATION_PROVIDER} [data-a="toggle:meetings.liveSpeakers"]`;

check('with another provider chosen, the live switch waits for Save and never turns on the saved cloud provider', async ({ open, page, mockState, calls }) => {
  // Draft-switch regression: pyannoteAI saved with a streaming agreement, live labels off.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=orukeet&diarization=pyannote');
  const card = page.locator(DIARIZATION_PROVIDER);
  await page.click(LIVE);
  await page.waitForFunction(() => window.__settingsMockState().config.meetings.liveSpeakers === false);
  assert.deepEqual((await mockState()).config.meetings.diarizationConsent, { provider: 'pyannote', host: 'api.pyannote.ai', mode: 'stream' });
  // Nemotron chosen and not saved, then the switch on.
  await page.selectOption('[data-field="diarization.provider"]', 'nemotron');
  const before = (await calls()).length;
  await page.click(LIVE);
  await page.waitForSelector(`${LIVE}[aria-checked="true"]`);
  let state = await mockState();
  assert.deepEqual(
    { provider: state.config.meetings.diarizationProvider, live: state.config.meetings.liveSpeakers, engine: state.speakers.engine, ready: state.speakers.ready },
    { provider: 'pyannote', live: false, engine: 'pyannote', ready: false },
    'the saved settings still label nothing live and stream nothing'
  );
  assert.ok(!(await calls()).slice(before).some(([command]) => ['settings_set', 'settings_save_provider'].includes(command)), 'nothing went to the app');
  // The page shows the staged switch, what Save will do, and the Save that does it.
  assert.match(await page.locator(LIVE).innerText(), /Nemotron labels the voices on this computer/);
  assert.match(await card.locator('.diarization-status').innerText(), /Save to use Nemotron and identify speakers during meetings\.[\s\S]*Not saved/);
  assert.equal(await card.locator('[data-a="save:diarization"]').count(), 1);
  // Back to the saved pyannoteAI, the switch stays as set and still waits: its agreement asks to stream.
  await page.selectOption('[data-field="diarization.provider"]', 'pyannote');
  assert.equal(await page.locator(LIVE).getAttribute('aria-checked'), 'true');
  assert.match(await card.locator('.diarization-status').innerText(), /Save to identify speakers during meetings\.[\s\S]*Not saved/);
  assert.equal(await card.locator('.consent').getAttribute('data-mode'), 'stream');
  assert.equal((await mockState()).config.meetings.liveSpeakers, false);
  // Nemotron again, and Save applies the provider and the switch together.
  await page.selectOption('[data-field="diarization.provider"]', 'nemotron');
  assert.equal(await page.locator(LIVE).getAttribute('aria-checked'), 'true');
  assert.deepEqual(await savedDiarization(page), {
    target: 'diarization',
    provider: 'nemotron',
    endpoint: '',
    model: '',
    apiKey: '',
    consent: false,
    liveSpeakers: true
  });
  state = await mockState();
  assert.deepEqual(
    { provider: state.config.meetings.diarizationProvider, live: state.config.meetings.liveSpeakers, engine: state.speakers.engine, agreement: state.config.meetings.diarizationConsent },
    { provider: 'nemotron', live: true, engine: 'nemotron', agreement: null }
  );
  assert.doesNotMatch(await card.locator('.diarization-status').innerText(), /Not saved/);
  assert.equal(await page.locator(LIVE).getAttribute('aria-checked'), 'true');
  // With nothing else unsaved, the switch saves at once again.
  await page.click(LIVE);
  await page.waitForFunction(() => window.__settingsMockState().config.meetings.liveSpeakers === false);
});

check('turning live labels off for an unsaved pyannoteAI asks for uploads only, and Save stores that with the switch', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=orukeet&diarization=nemotron');
  assert.equal((await mockState()).config.meetings.liveSpeakers, true);
  const consent = page.locator(PYANNOTE_CONSENT);
  await page.selectOption('[data-field="diarization.provider"]', 'pyannote');
  assert.equal(await consent.getAttribute('data-mode'), 'stream', 'live labels on: the box asks to stream');
  await page.click(LIVE);
  await page.waitForSelector(`${LIVE}[aria-checked="false"]`);
  assert.equal((await mockState()).config.meetings.liveSpeakers, true, 'the saved Nemotron keeps labelling live');
  assert.equal(await consent.getAttribute('data-mode'), 'batch');
  assert.match(await consent.innerText(), /Nothing is sent while meetings record/);
  assert.match(await consent.innerText(), /Upload recordings I choose to diarize to pyannoteAI at api\.pyannote\.ai/);
  assert.doesNotMatch(await consent.innerText(), /Stream call audio/);
  assert.match(await page.locator('.diarization-status').innerText(), /Save to use pyannoteAI, with speaker labels off during meetings\.[\s\S]*Not saved/);
  await page.fill('[data-field="diarization.apiKey"]', 'pk-ok');
  await page.locator('[data-field="diarization.consent"]').check();
  assert.deepEqual(await savedDiarization(page), {
    target: 'diarization',
    provider: 'pyannote',
    endpoint: 'https://api.pyannote.ai/v1',
    model: 'precision-3',
    apiKey: 'pk-ok',
    consent: true,
    liveSpeakers: false
  });
  const state = await mockState();
  assert.equal(state.config.meetings.diarizationProvider, 'pyannote');
  assert.equal(state.config.meetings.liveSpeakers, false);
  assert.deepEqual(state.config.meetings.diarizationConsent, { provider: 'pyannote', host: 'api.pyannote.ai', mode: 'batch' });
  assert.equal(state.speakers.postMeetingReady, true);
  assert.equal(state.speakers.reason, 'off');
  // Another pyannoteAI server typed and not saved: the switch waits for Save too, since the audio would go elsewhere.
  await page.fill('[data-field="diarization.endpoint"]', 'https://eu.pyannote.example/v1');
  await page.locator('[data-field="diarization.endpoint"]').blur();
  await page.click(LIVE);
  await page.waitForSelector(`${LIVE}[aria-checked="true"]`);
  assert.equal((await mockState()).config.meetings.liveSpeakers, false, 'nothing streams to the saved server');
  assert.match(await page.locator('.diarization-status').innerText(), /Save to identify speakers during meetings\.[\s\S]*Not saved/);
  assert.equal(await consent.getAttribute('data-mode'), 'stream');
  assert.match(await consent.innerText(), /eu\.pyannote\.example/);
  // A refused save keeps the saved switch.
  await page.evaluate(() =>
    import('./lib/bridge.js').then(({ invoke }) =>
      invoke('settings_save_provider', { save: { target: 'diarization', provider: 'pyannote', endpoint: 'http://example.com', model: '', apiKey: null, consent: null, liveSpeakers: true } }).catch(() => null)
    )
  );
  assert.equal((await mockState()).config.meetings.liveSpeakers, false);
});

check('pyannoteAI\'s agreement follows the live switch: stream with it on, uploads only with it off', async ({ open, page, mockState }) => {
  // Live on, no model labelling itself: the box asks to stream and to upload.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=pyannote-noconsent');
  const consent = page.locator(PYANNOTE_CONSENT);
  assert.match(await consent.innerText(), /Stream call audio during meetings and upload recordings I choose to diarize to pyannoteAI at api\.pyannote\.ai/);
  assert.match(await consent.innerText(), /48 hours[\s\S]*24 hours[\s\S]*aren't stored and are processed in the EEA[\s\S]*never used to train models/);
  assert.match(await page.locator('.diarization-status').innerText(), /Agree to send meeting audio to pyannoteAI/);
  await page.locator('[data-field="diarization.consent"]').check();
  let save = await savedDiarization(page);
  assert.equal(save.consent, true);
  assert.equal(save.apiKey, null, 'the saved key stays and never comes back');
  assert.deepEqual((await mockState()).config.meetings.diarizationConsent, { provider: 'pyannote', host: 'api.pyannote.ai', mode: 'stream' });
  // A stream agreement covers uploads too, so turning the switch off asks nothing.
  await page.click(`${DIARIZATION_PROVIDER} [data-a="toggle:meetings.liveSpeakers"]`);
  await page.waitForSelector(`${PYANNOTE_CONSENT} :text("Upload recordings I choose to diarize to pyannoteAI at api.pyannote.ai")`);
  assert.equal(await page.locator('[data-field="diarization.consent"]').isChecked(), true);
  // Agreed with the switch off: uploads only.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=pyannote-noconsent');
  await page.click(`${DIARIZATION_PROVIDER} [data-a="toggle:meetings.liveSpeakers"]`);
  await page.waitForSelector(`${PYANNOTE_CONSENT} :text("Upload recordings I choose to diarize")`);
  assert.match(await page.locator(PYANNOTE_CONSENT).innerText(), /Nothing is sent while meetings record/);
  await page.locator('[data-field="diarization.consent"]').check();
  save = await savedDiarization(page);
  assert.equal(save.consent, true);
  assert.equal((await mockState()).config.meetings.diarizationConsent.mode, 'batch');
  // Turning live labels on then needs a new agreement, and the page says why the box is empty.
  await page.click(`${DIARIZATION_PROVIDER} [data-a="toggle:meetings.liveSpeakers"]`);
  await page.waitForSelector(`${PYANNOTE_CONSENT} :text("Your agreement covers uploads of finished meetings only.")`);
  assert.equal(await page.locator('[data-field="diarization.consent"]').isChecked(), false);
  assert.equal((await mockState()).speakers.reason, 'consent');
  assert.match(await page.locator('.diarization-status').innerText(), /Unavailable/);
  // The scenario for it shows the same.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=pyannote-batch');
  assert.match(await page.locator(PYANNOTE_CONSENT).innerText(), /Agree again to also stream call audio during meetings\./);
  // With Mistral's realtime model labelling live, pyannoteAI only works on finished meetings: uploads only.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=realtime&diarization=pyannote-noconsent');
  assert.match(await page.locator(PYANNOTE_CONSENT).innerText(), /Upload recordings I choose to diarize/);
  await page.locator('[data-field="diarization.consent"]').check();
  await savedDiarization(page);
  assert.equal((await mockState()).config.meetings.diarizationConsent.mode, 'batch');
});

check('a pyannoteAI Save with the agreement untouched keeps it, also an upload agreement while the box asks to stream', async ({ open, page, mockState }) => {
  // Agreed to uploads only, then live labels on: the box asks to stream and shows empty.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=pyannote-batch');
  const box = page.locator('[data-field="diarization.consent"]');
  assert.equal(await box.isChecked(), false);
  assert.match(await page.locator(PYANNOTE_CONSENT).innerText(), /Agree again to also stream call audio during meetings\./);
  // Another post-meeting model, saved without touching the box: the upload agreement stays.
  await page.selectOption('[data-field="diarization.model"]', 'precision-2');
  let save = await savedDiarization(page);
  assert.equal(save.consent, null, 'the untouched box sends nothing about the agreement');
  let state = await mockState();
  assert.equal(state.config.meetings.diarizationModel, 'precision-2');
  assert.deepEqual(state.config.meetings.diarizationConsent, { provider: 'pyannote', host: 'api.pyannote.ai', mode: 'batch' });
  assert.equal(state.speakers.postMeetingReady, true, 'finished meetings still diarize');
  assert.equal(state.speakers.reason, 'consent', 'live labels still wait for the streaming agreement');
  // The line under the box says uploads still go, never that no audio goes at all.
  assert.match(await page.locator(PYANNOTE_CONSENT).innerText(), /Finished meetings you diarize are still uploaded/);
  assert.doesNotMatch(await page.locator(PYANNOTE_CONSENT).innerText(), /no audio goes to pyannoteAI/);
  // Unticked on purpose, the agreement goes.
  await box.check();
  await box.uncheck();
  save = await savedDiarization(page);
  assert.equal(save.consent, false);
  state = await mockState();
  assert.equal(state.config.meetings.diarizationConsent, null);
  assert.equal(state.speakers.postMeetingReady, false);
  assert.equal(state.speakers.postMeetingReason, 'consent');
});

check('a streaming agreement stays when Save runs with live labels off, so turning them on asks nothing', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=pyannote');
  assert.deepEqual((await mockState()).config.meetings.diarizationConsent, { provider: 'pyannote', host: 'api.pyannote.ai', mode: 'stream' });
  await page.click(`${DIARIZATION_PROVIDER} [data-a="toggle:meetings.liveSpeakers"]`);
  await page.waitForSelector(`${PYANNOTE_CONSENT} :text("Upload recordings I choose to diarize")`);
  const box = page.locator('[data-field="diarization.consent"]');
  assert.equal(await box.isChecked(), true, 'the stream agreement covers uploads');
  // Ticked again and saved with the switch off: the app keeps the stream agreement that covers it.
  await box.uncheck();
  await box.check();
  const save = await savedDiarization(page);
  assert.equal(save.consent, true);
  assert.equal((await mockState()).config.meetings.diarizationConsent.mode, 'stream');
  // An empty model is Precision-3, as in the app.
  await page.evaluate(() =>
    import('./lib/bridge.js').then(({ invoke }) => invoke('settings_save_provider', {
      save: { target: 'diarization', provider: 'pyannote', endpoint: '', model: '', apiKey: null, consent: null }
    }))
  );
  const state = await mockState();
  assert.equal(state.config.meetings.diarizationModel, 'precision-3');
  assert.equal(state.config.meetings.diarizationConsent.mode, 'stream');
  // Live labels on again: the box stays ticked and labels are ready.
  await page.click(`${DIARIZATION_PROVIDER} [data-a="toggle:meetings.liveSpeakers"]`);
  await page.waitForSelector(`${PYANNOTE_CONSENT} :text("Stream call audio during meetings")`);
  assert.equal(await page.locator('[data-field="diarization.consent"]').isChecked(), true);
  assert.equal((await mockState()).speakers.reason, null);
});

check('the pyannoteAI key goes only to settings_save_provider and Test connection, never through settings_set', async ({ open, page, calls, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=orukeet&diarization=pyannote-nokey');
  const key = 'pk-secret-key-7';
  await page.fill('[data-field="diarization.apiKey"]', key);
  await page.locator('[data-field="diarization.apiKey"]').blur();
  await page.fill('[data-field="diarization.endpoint"]', 'https://api.pyannote.ai/v1');
  await page.locator('[data-field="diarization.endpoint"]').blur();
  await page.locator('[data-field="diarization.consent"]').check();
  await page.selectOption('[data-field="diarization.model"]', 'community-1');
  assert.equal(await page.inputValue('[data-field="diarization.apiKey"]'), key, 'the typed key survives the redraws');
  const save = await savedDiarization(page);
  assert.equal(save.apiKey, key);
  assert.equal(save.model, 'community-1');
  const log = await calls();
  assert.ok(!log.some(([command, args]) => command === 'settings_set' && JSON.stringify(args).includes(key)), 'settings_set never sees it');
  assert.deepEqual(
    log.filter(([, args]) => JSON.stringify(args).includes(key)).map(([command]) => command),
    ['settings_save_provider']
  );
  assert.equal(await page.locator(`${DIARIZATION_PROVIDER} .key-saved`).count(), 1);
  assert.ok(!(await page.content()).includes(key), 'the page keeps no copy');
  assert.equal((await mockState()).config.meetings.diarizationModel, 'community-1');
  // A key isn't kept for another server: Key saved goes once the endpoint's host changes.
  await page.fill('[data-field="diarization.endpoint"]', 'https://eu.pyannote.example/v1');
  await page.locator('[data-field="diarization.endpoint"]').blur();
  assert.equal(await page.locator(`${DIARIZATION_PROVIDER} .key-saved`).count(), 0);
  assert.match(await page.locator(PYANNOTE_CONSENT).innerText(), /eu\.pyannote\.example/);
  assert.equal(await page.locator('[data-field="diarization.consent"]').isChecked(), false, 'another server asks again');
});

check('Test connection says whether pyannoteAI takes the key, with Error details', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=orukeet&diarization=pyannote-nokey');
  const test = page.locator('[data-a="diarization-test"]');
  assert.equal(await test.isDisabled(), true, 'nothing to test without a key');
  await page.click('[data-field="diarization.apiKey"]');
  await page.keyboard.type('pk-ok');
  assert.equal(await test.isDisabled(), false, 'a typed key can be tested');
  await test.click();
  await page.waitForSelector(`${DIARIZATION_PROVIDER} .form-status.ok:has-text("pyannoteAI accepts this key")`);
  assert.deepEqual(
    (await calls()).filter(([command]) => command === 'settings_test_diarization').map(([, args]) => args),
    [{ endpoint: 'https://api.pyannote.ai/v1', apiKey: 'pk-ok' }]
  );
  // Another key: the old result no longer counts, and a refused key says so.
  await page.fill('[data-field="diarization.apiKey"]', 'pk-wrong');
  await test.click();
  await page.waitForSelector(`${DIARIZATION_PROVIDER} .form-status.bad`);
  assert.match(await page.locator(`${DIARIZATION_PROVIDER} .form-status.bad`).innerText(), /pyannoteAI doesn't accept this API key\./);
  await page.click('[data-a="diarization-test-details"]');
  assert.match(await dialogText(page), /HTTP 401/);
  await page.keyboard.press('Escape');
  // The saved key, without typing one; and a network failure names the host.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=orukeet&diarization=pyannote');
  assert.equal(await test.isDisabled(), false, 'the saved key can be tested');
  await test.click();
  await page.waitForSelector(`${DIARIZATION_PROVIDER} .form-status.ok`);
  assert.equal((await calls()).find(([command]) => command === 'settings_test_diarization')[1].apiKey, null);
  await page.evaluate(() => (window.__settingsMockDiarizationTest = 'network'));
  await test.click();
  await page.waitForSelector(`${DIARIZATION_PROVIDER} .form-status.bad`);
  assert.match(await page.locator(`${DIARIZATION_PROVIDER} .form-status.bad`).innerText(), /Voice can't reach api\.pyannote\.ai\./);
  await page.evaluate(() => (window.__settingsMockDiarizationTest = null));
  // Dutch.
  await open('settings.html?mock=1&lang=nl&page=meetingTranscription&meetingModel=orukeet&diarization=pyannote');
  await page.click('[data-a="diarization-test"]');
  await page.waitForSelector(`${DIARIZATION_PROVIDER} .form-status.ok:has-text("pyannoteAI accepteert deze sleutel")`);
});

check('Remove saved key asks first, then deletes the pyannoteAI key at once', async ({ open, page, calls, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=pyannote');
  const remove = page.locator('[data-a="remove-key:diarization"]');
  assert.equal(await remove.innerText(), 'Remove saved key');
  // Cancel keeps the key.
  await remove.click();
  await page.waitForSelector('.dialog');
  assert.equal(await page.locator('#dialog-title').innerText(), 'Remove the saved pyannoteAI key?');
  assert.match(await dialogText(page), /right away, without waiting for Save\. Cloud speaker labels stop until you add a new key\./);
  assert.deepEqual(await page.locator('.dialog .buttons .btn').allInnerTexts(), ['Cancel', 'Remove saved key']);
  await page.locator('.dialog .buttons .btn', { hasText: 'Cancel' }).click();
  await page.waitForSelector('.dialog', { state: 'detached' });
  assert.ok(!(await calls()).some(([command]) => command === 'settings_remove_key'), 'Cancel removes nothing');
  assert.equal((await mockState()).config.meetings.diarizationKeySaved, true);
  assert.equal(await page.locator(`${DIARIZATION_PROVIDER} .key-saved`).count(), 1);
  // Escape cancels too.
  await remove.click();
  await page.waitForSelector('.dialog');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.dialog', { state: 'detached' });
  assert.equal((await mockState()).config.meetings.diarizationKeySaved, true);
  // Confirmed, the key goes at once.
  await remove.click();
  await page.locator('.dialog .buttons .btn', { hasText: 'Remove saved key' }).click();
  await page.waitForSelector('[data-field="diarization.apiKey"]');
  assert.ok((await calls()).some(([command, args]) => command === 'settings_remove_key' && args.target === 'diarization'));
  const state = await mockState();
  assert.equal(state.config.meetings.diarizationKeySaved, false);
  assert.equal(state.speakers.reason, 'key');
  await page.waitForSelector('.diarization-status :text("Add a pyannoteAI API key to identify speakers.")');
  assert.equal(await page.locator('[data-a="diarization-test"]').isDisabled(), true);
  // Replace shows an empty field, focused.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=pyannote');
  await page.click('[data-a="replace-key:diarization"]');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.field), 'diarization.apiKey');
});

check('Speaker labels shows the same diarization settings and leads back to Meeting transcription', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=speakers&meetingModel=batch&diarization=pyannote');
  assert.equal(await page.locator('h1').innerText(), 'Speaker labels');
  const link = page.locator('[data-section="transcription"] [data-a="go:meetingTranscription"]');
  assert.match(await link.innerText(), /Meeting transcription[\s\S]*Mistral · voxtral-mini-latest/);
  assert.match(await page.locator(DIARIZATION).innerText(), /No built-in speaker diarization/);
  assert.equal(await page.inputValue('[data-field="diarization.provider"]'), 'pyannote');
  assert.equal(await page.locator(`${DIARIZATION_PROVIDER} .key-saved`).count(), 1);
  await link.click();
  assert.equal(await page.locator('h1').innerText(), 'Meeting transcription');
  assert.equal(await page.locator(DIARIZATION).count(), 1);
  await page.click('[data-a="back"]');
  assert.equal(await page.locator('h1').innerText(), 'Speaker labels');
  // Both pages show the same form: a provider chosen on one is still chosen after going to the other and back.
  await page.selectOption('[data-field="diarization.provider"]', 'nemotron');
  await link.click();
  assert.equal(await page.inputValue('[data-field="diarization.provider"]'), 'nemotron');
  await page.click('[data-a="back"]');
  assert.equal(await page.locator('.dialog').count(), 0, 'no question between the two pages');
  assert.equal(await page.inputValue('[data-field="diarization.provider"]'), 'nemotron');
});

check('Back asks before it discards unsaved speaker settings', async ({ open, page, mockState }) => {
  const leave = async () => {
    await page.click('[data-a="back"]');
    await page.waitForSelector('.dialog');
  };
  await open('settings.html?mock=1&lang=en&page=speakers&meetingModel=batch&diarization=pyannote');
  // Nothing changed: Back just goes.
  await page.click('[data-a="back"]');
  assert.equal(await page.locator('.dialog').count(), 0);
  assert.equal(await page.locator('h1').innerText(), 'Rukoo Voice');
  await page.click('[data-a="go:speakers"]');
  // Another provider with the switch staged: Keep editing stays with both.
  await page.selectOption('[data-field="diarization.provider"]', 'nemotron');
  await page.click(LIVE);
  await page.waitForSelector(`${LIVE}[aria-checked="false"]`);
  await leave();
  assert.equal(await page.locator('#dialog-title').innerText(), 'Discard speaker label changes?');
  assert.deepEqual(await page.locator('.dialog .buttons .btn').allInnerTexts(), ['Discard changes', 'Keep editing']);
  assert.equal(await page.evaluate(() => document.activeElement?.innerText), 'Keep editing', 'the safe choice has the focus');
  await page.locator('.dialog .buttons .btn', { hasText: 'Keep editing' }).click();
  await page.waitForSelector('.dialog', { state: 'detached' });
  assert.equal(await page.locator('h1').innerText(), 'Speaker labels');
  assert.equal(await page.inputValue('[data-field="diarization.provider"]'), 'nemotron');
  assert.equal(await page.locator(LIVE).getAttribute('aria-checked'), 'false');
  // Escape on the page asks the same, and Escape in the dialog keeps editing.
  await page.keyboard.press('Escape');
  await page.waitForSelector('.dialog');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.dialog', { state: 'detached' });
  assert.equal(await page.locator('h1').innerText(), 'Speaker labels');
  // Discard changes goes back, and the page shows the saved settings next time.
  await leave();
  await page.locator('.dialog .buttons .btn', { hasText: 'Discard changes' }).click();
  await page.waitForSelector('.dialog', { state: 'detached' });
  assert.equal(await page.locator('h1').innerText(), 'Rukoo Voice');
  let state = await mockState();
  assert.deepEqual([state.config.meetings.diarizationProvider, state.config.meetings.liveSpeakers], ['pyannote', true], 'nothing was saved');
  await page.click('[data-a="go:speakers"]');
  assert.equal(await page.inputValue('[data-field="diarization.provider"]'), 'pyannote');
  assert.equal(await page.locator(LIVE).getAttribute('aria-checked'), 'true');
  // A typed key and another model count as changes too, from Meeting transcription as well.
  await page.click('[data-a="back"]');
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=pyannote');
  await page.selectOption('[data-field="diarization.model"]', 'precision-2');
  await leave();
  await page.locator('.dialog .buttons .btn', { hasText: 'Discard changes' }).click();
  await page.waitForSelector('.dialog', { state: 'detached' });
  state = await mockState();
  assert.equal(state.config.meetings.diarizationModel, 'precision-3');
  // Dutch.
  await open('settings.html?mock=1&lang=nl&page=speakers&meetingModel=batch&diarization=pyannote');
  await page.selectOption('[data-field="diarization.provider"]', 'nemotron');
  await leave();
  assert.equal(await page.locator('#dialog-title').innerText(), 'Wijzigingen in sprekerherkenning weggooien?');
  assert.deepEqual(await page.locator('.dialog .buttons .btn').allInnerTexts(), ['Wijzigingen weggooien', 'Verder bewerken']);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-a="remove-key:diarization"]').count(), 0, 'Nemotron chosen: no pyannoteAI key in the form');
  await page.selectOption('[data-field="diarization.provider"]', 'pyannote');
  assert.equal(await page.locator('[data-a="remove-key:diarization"]').innerText(), 'Opgeslagen sleutel verwijderen');
});

check('an unsaved transcription choice never reaches the speaker route, also after the speaker form saves', async ({ open, page, mockState }) => {
  const cases = [
    {
      lang: 'en',
      mistral: 'Transcription goes to Mistral. Speaker labels stream call audio to pyannoteAI.',
      local: 'Transcription stays on this computer. Speaker labels stream call audio to pyannoteAI.',
      note: 'Speaker labels follow the saved transcription. Save the meeting transcription above to apply its changes.'
    },
    {
      lang: 'nl',
      mistral: 'De transcriptie gaat naar Mistral. Voor sprekerlabels gaat de gespreksaudio als stream naar pyannoteAI.',
      local: 'De transcriptie blijft op deze computer. Voor sprekerlabels gaat de gespreksaudio als stream naar pyannoteAI.',
      note: 'Sprekerlabels volgen de opgeslagen transcriptie. Sla de vergadertranscriptie hierboven op om de wijzigingen toe te passen.'
    }
  ];
  for (const { lang, mistral, local, note } of cases) {
    // Mistral's batch model and pyannoteAI labelling live, saved.
    await open(`settings.html?mock=1&lang=${lang}&page=meetingTranscription&meetingModel=batch&diarization=pyannote`);
    const route = page.locator(`${DIARIZATION_PROVIDER} .route`);
    assert.equal(await route.innerText(), mistral, lang);
    // Orukeet picked in the Meeting transcription form, not saved.
    await page.selectOption('[data-field="meetings.provider"]', 'orukeet');
    await page.waitForSelector(`${DIARIZATION} .note`);
    assert.ok((await page.locator(DIARIZATION).innerText()).includes(note), lang);
    assert.equal(await route.innerText(), mistral, `${lang}: the unsaved Orukeet changes nothing below`);
    // Another speaker model, saved with the speaker form's own Save.
    await page.selectOption('[data-field="diarization.model"]', 'precision-2');
    const save = await savedDiarization(page);
    assert.equal(save.model, 'precision-2');
    const state = await mockState();
    assert.deepEqual(
      [state.config.meetings.provider, state.config.meetings.model, state.config.meetings.diarizationModel],
      ['mistral', 'voxtral-mini-latest', 'precision-2'],
      `${lang}: only the speaker model was saved`
    );
    assert.equal(await route.innerText(), mistral, `${lang}: the route still names the saved Mistral after the speaker Save`);
    assert.doesNotMatch(await route.innerText(), /stays on this computer|blijft op deze computer/);
    assert.ok((await page.locator(DIARIZATION).innerText()).includes(note), `${lang}: the note stays until the transcription is saved`);
    assert.equal(await page.inputValue('[data-field="meetings.provider"]'), 'orukeet', 'the transcription draft waits for its own Save');
    // Saving the transcription applies Orukeet, and only then does the route say transcription stays here.
    await page.click('[data-a="save:meetings"]');
    await page.waitForSelector('[data-form="meetings"] .form-status.ok');
    await page.waitForFunction((text) => document.querySelector('[data-section="diarization-provider"] .route')?.innerText === text, local);
    assert.equal(await page.locator(`${DIARIZATION} .note`).count(), 0, `${lang}: nothing waits any more`);
  }
});

check('an unsaved realtime model shows Built-in under Model, while the live switch keeps to the saved pyannoteAI it turns on', async ({ open, page, mockState, calls }) => {
  // Mistral's batch model and pyannoteAI with a streaming agreement, live labels off, saved.
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&meetingModel=batch&diarization=pyannote');
  await page.click(LIVE);
  await page.waitForFunction(() => window.__settingsMockState().config.meetings.liveSpeakers === false);
  assert.deepEqual((await mockState()).config.meetings.diarizationConsent, { provider: 'pyannote', host: 'api.pyannote.ai', mode: 'stream' });
  // A Mistral Realtime model typed above, not saved.
  const before = (await calls()).length;
  const model = page.locator('[data-field="meetings.model"]');
  await model.click();
  await model.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await page.keyboard.type('voxtral-mini-transcribe-realtime-latest');
  await page.waitForSelector('[data-form="meetings"] .builtin-line[data-built-in="true"]');
  assert.equal(await page.locator('[data-form="meetings"] .builtin-line').innerText(), 'Built-in speaker diarization', 'the line under Model answers at once');
  // Below, the saved transcription decides: pyannoteAI labels, and its switch, off as saved, says what it does.
  assert.match(await page.locator(`${DIARIZATION} .diarization-callout`).innerText(), /^No built-in speaker diarization[\s\S]*Speaker labels follow the saved transcription\./);
  assert.equal(await page.locator(`${DIARIZATION} [data-a="toggle:meetings.liveSpeakers"]`).count(), 0, 'no Mistral switch before Save');
  const live = page.locator(LIVE);
  const route = page.locator(`${DIARIZATION_PROVIDER} .route`);
  const status = page.locator(`${DIARIZATION_PROVIDER} .diarization-status`);
  assert.equal(await live.getAttribute('aria-checked'), 'false');
  assert.doesNotMatch(await live.innerText(), /Mistral/);
  assert.match(await live.innerText(), /Labels the voices while a meeting records\./);
  assert.equal(await route.innerText(), 'Transcription goes to Mistral. Manual speaker labeling uploads the chosen track to pyannoteAI.');
  assert.match(await status.innerText(), /Off during meetings\.[\s\S]*Manual/);
  assert.equal(await page.locator(PYANNOTE_CONSENT).getAttribute('data-mode'), 'batch');
  assert.ok(!(await calls()).slice(before).some(([command]) => ['settings_set', 'settings_save_provider'].includes(command)), 'typing saves nothing');
  // The switch turns on what it describes: live labels from the saved pyannoteAI, which the route and status then name.
  await live.click();
  await page.waitForSelector(`${LIVE}[aria-checked="true"]`);
  assert.deepEqual(
    (await calls())
      .slice(before)
      .filter(([command]) => ['settings_set', 'settings_save_provider'].includes(command))
      .map(([command, args]) => [command, args.key, args.value]),
    [['settings_set', 'meetings.liveSpeakers', true]]
  );
  let state = await mockState();
  assert.deepEqual(
    { model: state.config.meetings.model, live: state.config.meetings.liveSpeakers, engine: state.speakers.engine, builtIn: state.speakers.builtIn, ready: state.speakers.ready },
    { model: 'voxtral-mini-latest', live: true, engine: 'pyannote', builtIn: false, ready: true },
    'the engine the switch described is the one that labels'
  );
  await page.waitForSelector(`${DIARIZATION_PROVIDER} .route:has-text("Speaker labels stream call audio to pyannoteAI.")`);
  assert.equal(await route.innerText(), 'Transcription goes to Mistral. Speaker labels stream call audio to pyannoteAI.');
  assert.match(await status.innerText(), /Ready\. New meetings get speaker labels from pyannoteAI\./);
  assert.doesNotMatch(await live.innerText(), /Mistral/);
  assert.equal(await model.inputValue(), 'voxtral-mini-transcribe-realtime-latest', 'the typed model waits for its own Save');
  // Saved, Mistral labels in its own stream: its switch, on, and pyannoteAI only for finished meetings.
  await page.locator('[data-field="meetings.consent"]').check();
  await page.click('[data-a="save:meetings"]');
  await page.waitForSelector('[data-form="meetings"] .form-status.ok');
  await page.waitForSelector(`${DIARIZATION} [data-a="toggle:meetings.liveSpeakers"][aria-checked="true"]`);
  state = await mockState();
  assert.deepEqual([state.speakers.engine, state.speakers.builtIn], ['mistral', true]);
  assert.match(await page.locator(DIARIZATION).innerText(), /Mistral labels the voices while it transcribes\./);
  assert.doesNotMatch(await page.locator(DIARIZATION).innerText(), /Speaker labels follow the saved transcription/);
  assert.equal(await page.locator(LIVE).count(), 0, 'one live switch');
  // Dutch: the same split.
  await open('settings.html?mock=1&lang=nl&page=meetingTranscription&meetingModel=batch&diarization=pyannote');
  await page.click(LIVE);
  await page.waitForFunction(() => window.__settingsMockState().config.meetings.liveSpeakers === false);
  await page.fill('[data-field="meetings.model"]', 'voxtral-mini-transcribe-realtime-latest');
  await page.waitForSelector('[data-form="meetings"] .builtin-line[data-built-in="true"]');
  assert.equal(await page.locator('[data-form="meetings"] .builtin-line').innerText(), 'Ingebouwde sprekerherkenning');
  assert.equal(await page.locator(LIVE).getAttribute('aria-checked'), 'false');
  assert.doesNotMatch(await page.locator(LIVE).innerText(), /Mistral/);
  assert.match(await page.locator(LIVE).innerText(), /Labelt de stemmen terwijl een vergadering wordt opgenomen\./);
  assert.match(await page.locator(DIARIZATION).innerText(), /Sprekerlabels volgen de opgeslagen transcriptie\./);
});

check("pyannoteAI's agreement names the one track a manual action uploads, apart from the live stream", async ({ open, page }) => {
  const sent = () => page.locator(`${PYANNOTE_CONSENT} .facts dd`).nth(2).innerText();
  const cases = [
    {
      lang: 'en',
      stream: 'Call audio streams while a meeting records. Manual speaker labeling uploads the call or microphone track you choose.',
      batch: 'The call or microphone track of the finished meeting you choose to diarize'
    },
    {
      lang: 'nl',
      stream: 'Gespreksaudio wordt gestreamd terwijl een vergadering wordt opgenomen. Sprekerherkenning die je zelf start, uploadt het gespreks- of microfoonspoor dat je kiest.',
      batch: 'Het gespreks- of microfoonspoor van een afgelopen vergadering dat je kiest voor sprekerherkenning'
    }
  ];
  for (const { lang, stream, batch } of cases) {
    await open(`settings.html?mock=1&lang=${lang}&page=meetingTranscription&meetingModel=batch&diarization=pyannote-noconsent`);
    assert.equal(await page.locator(PYANNOTE_CONSENT).getAttribute('data-mode'), 'stream');
    assert.equal(await sent(), stream, lang);
    await page.click(LIVE);
    await page.waitForSelector(`${PYANNOTE_CONSENT}[data-mode="batch"]`);
    assert.equal(await sent(), batch, lang);
    assert.doesNotMatch(await page.locator(PYANNOTE_CONSENT).innerText(), /call and microphone|gespreks- en microfoon/);
  }
});

check('speaker diarization reads complete in English and Dutch, in every state', async ({ open, page }) => {
  const english = /\b(Speaker diarization|Built-in|Post-meeting|Diarization provider|Test connection|Save|Ready|Manual|Not saved|recommended|Identify speakers)\b/;
  for (const meetingModel of ['realtime', 'batch']) {
    for (const diarization of ['nemotron', 'pyannote', 'pyannote-nokey', 'pyannote-noconsent', 'pyannote-batch']) {
      for (const name of ['meetingTranscription', 'speakers']) {
        await open(`settings.html?mock=1&lang=nl&page=${name}&meetingModel=${meetingModel}&diarization=${diarization}`);
        assert.equal(await page.locator(DIARIZATION_PROVIDER).count(), 1, `${name} ${meetingModel} ${diarization}`);
        const text = `${await page.locator(DIARIZATION).innerText()}\n${await page.locator(DIARIZATION_PROVIDER).innerText()}`;
        assert.ok(!english.test(text), `English in Dutch: ${name} ${meetingModel} ${diarization}: ${text.match(english)?.[0]}`);
        assert.match(text, /Sprekerherkenning/);
        await open(`settings.html?mock=1&lang=en&page=${name}&meetingModel=${meetingModel}&diarization=${diarization}`);
        assert.match(await page.locator(DIARIZATION).innerText(), /Speaker diarization/);
      }
    }
  }
  await open('settings.html?mock=1&lang=nl&page=meetingTranscription&meetingModel=batch&diarization=pyannote-noconsent');
  assert.match(await page.locator(PYANNOTE_CONSENT).innerText(), /Gespreksaudio streamen tijdens vergaderingen, en opnamen die ik kies voor sprekerherkenning uploaden naar pyannoteAI op api\.pyannote\.ai/);
});

check('a realtime model asks to stream, and a batch agreement doesn\'t cover it', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=meetingTranscription&scenario=cloud');
  assert.match(await page.locator('.consent').innerText(), /in short pieces/);
  await page.locator('[data-field="meetings.consent"]').check();
  await page.click('[data-a="save:meetings"]');
  await page.waitForSelector('.form-status.ok');
  assert.equal((await mockState()).config.meetings.consent.mode, 'windows');
  await page.fill('[data-field="meetings.model"]', 'voxtral-mini-transcribe-realtime-3');
  await page.locator('[data-field="meetings.model"]').blur();
  const consent = page.locator('.consent');
  assert.match(await consent.innerText(), /Voice streams the recorded tracks to Mistral/);
  assert.match(await consent.innerText(), /continuous stream, and clips of up to 15 seconds per voice/);
  assert.match(await consent.innerText(), /Stream meeting audio to Mistral at api\.mistral\.ai/);
  assert.equal(await page.locator('[data-field="meetings.consent"]').isChecked(), false, 'the batch agreement is for windows');
  await page.locator('[data-field="meetings.consent"]').check();
  await page.click('[data-a="save:meetings"]');
  await page.waitForSelector('.form-status.ok');
  assert.deepEqual((await mockState()).config.meetings.consent, { provider: 'mistral', host: 'api.mistral.ai', mode: 'stream' });
  // Dictation can't use a realtime model.
  const refused = await page.evaluate(async () => {
    const { invoke } = await import('./lib/bridge.js');
    const save = { target: 'transcription', provider: 'mistral', endpoint: 'https://api.mistral.ai/v1/audio/transcriptions', model: 'voxtral-mini-transcribe-realtime-3', apiKey: null };
    return invoke('settings_save_provider', { save }).then(
      () => null,
      (error) => error?.code
    );
  });
  assert.equal(refused, 'invalid_value');
});

check('only the meetings form offers realtime models', async ({ open, page }) => {
  const offered = async (form, provider = 'mistral') => {
    await open(`settings.html?mock=1&lang=en&page=${form === 'meetings' ? 'meetingTranscription' : form}`);
    await page.selectOption(`[data-field="${form}.provider"]`, provider);
    await page.click(`[data-a="refresh:${form}"]`);
    await page.waitForSelector(`[data-form="${form}"] .field-help:text-matches("models? found")`);
    return page.locator(`#models-${form} option`).evaluateAll((options) => options.map((o) => o.value));
  };
  const dictation = await offered('transcription');
  assert.ok(dictation.includes('voxtral-mini-latest'), dictation.join());
  assert.ok(!dictation.some((id) => id.startsWith('voxtral-mini-transcribe-realtime')), dictation.join());
  assert.ok(!(await offered('rewriting')).some((id) => id.startsWith('voxtral-mini-transcribe-realtime')));
  assert.ok((await offered('meetings')).includes('voxtral-mini-transcribe-realtime-3'));
  // The engine refuses the name from every provider, so a proxy that lists it doesn't get it offered for dictation.
  const proxied = await offered('transcription', 'custom');
  assert.ok(proxied.includes('voxtral-mini-latest'), proxied.join());
  assert.ok(!proxied.some((id) => id.startsWith('voxtral-mini-transcribe-realtime')), proxied.join());
});

check('Dutch is complete on every page', async ({ open, page }) => {
  for (const name of ['main', 'transcription', 'dictionary', 'fillers', 'rewriting', 'meetingTranscription', 'speakers', 'storage', 'rukoo', 'import']) {
    await open(`settings.html?mock=1&lang=nl&scenario=cloud&features=screen&speakers=cpu&page=${name}`);
    const text = await page.locator('.page').innerText();
    for (const english of ['Settings', 'Save', 'Transcription', 'Dictionary', 'Rewriting', 'Storage', 'Connection', 'Import from']) {
      assert.ok(!new RegExp(`\\b${english}\\b`).test(text), `"${english}" on the Dutch ${name} page`);
    }
  }
});

// ---------- Settings > Storage: bucket sync ----------

const ZERO_CODE = `RKV1-${Array(11).fill('00000').join('-')}`;
const blurFill = async (page, field, value) => {
  const input = page.locator(`[data-field="${field}"]`);
  await input.fill(value);
  await input.blur();
};
const protectedNow = (page) => page.evaluate(() => window.__settingsMockProtected());
const dialogText = (page) => page.locator('.dialog').innerText();
// Test connection pressed with the mouse, as a user does: the press takes the focus from the field being edited, which
// saves it, before the click lands. page.click() would focus the button first. Scrolling doesn't move the focus.
const press = async (page, selector) => {
  const target = page.locator(selector);
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};
const pressTest = (page) => press(page, '[data-a="sync-test"]');

check('the sync card shows only when the engine lists sync in features', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=storage');
  assert.equal(await page.locator('[data-section="sync"]').count(), 0);
  await open('settings.html?mock=1&lang=en&page=storage&features=sync');
  assert.equal(await page.locator('[data-section="sync"]').count(), 1);
  assert.equal(await page.locator('[data-section="sync-connection"] .form').count(), 1, 'the form shows while sync is off');
});

check('a sync store that didn\'t open says nothing uploads and leaves the switch to turn off', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=unavailable');
  const card = page.locator('[data-section="sync"]');
  assert.equal(await card.count(), 1, 'the switch stays reachable');
  assert.equal(await page.locator('[data-section="sync-connection"]').count(), 0, 'nothing else of sync shows');
  const text = await card.innerText();
  assert.match(text, /Voice can't open its list of uploads, so nothing uploads\./);
  assert.match(text, /keeps meeting audio on this computer/);
  await page.click('[data-a="sync-details:unavailable"]');
  assert.match(await dialogText(page), /from a newer Voice/);
  await page.keyboard.press('Escape');
  const toggle = '[data-a="toggle:storage.sync.enabled"]';
  assert.equal(await page.locator(toggle).getAttribute('aria-checked'), 'true');
  await page.click(toggle);
  await page.waitForFunction(() => !document.querySelector('[data-section="sync"]'));
  assert.equal((await mockState()).config.storage.sync.enabled, false);
});

check('the switch waits for a passed Test connection, and a changed bucket pauses uploads', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=fresh');
  const toggle = '[data-a="toggle:storage.sync.enabled"]';
  assert.equal(await page.locator(toggle).isDisabled(), true);
  assert.match(await page.locator('[data-section="sync"]').innerText(), /Test the connection before you turn sync on\./);
  assert.equal(await page.locator('[data-a="sync-test"]').isDisabled(), true, 'no secret saved yet');
  for (const [name, value] of [
    ['endpoint', 'https://example.upcloudobjects.com'],
    ['region', 'europe-1'],
    ['bucket', 'my-meetings'],
    ['accessKeyId', 'example-access-key']
  ])
    await blurFill(page, `storage.sync.${name}`, value);
  await blurFill(page, 'storage.sync.secret', 'test-secret-1');
  await page.waitForSelector('[data-section="sync-connection"] .key-saved');
  assert.equal(await page.locator(toggle).isDisabled(), true, 'still untested');
  await page.click('[data-a="sync-test"]');
  await page.waitForSelector('[data-section="sync-connection"] .form-status.ok');
  assert.match(await page.locator('[data-section="sync-connection"] .form-status').innerText(), /Connected to the bucket/);
  await page.waitForSelector(`${toggle}:not([disabled])`);
  assert.match(await page.locator('[data-section="sync"]').innerText(), /newest first/, 'says what turning it on uploads');
  await page.click(toggle);
  await page.waitForSelector(`${toggle}[aria-checked="true"]`);
  assert.equal((await mockState()).config.storage.sync.enabled, true);
  await page.waitForSelector('[data-section="sync"] .sync-status .status');
  // The switch stays on, so retention keeps holding what hasn't reached the bucket; uploads wait for a test.
  await blurFill(page, 'storage.sync.bucket', 'other-bucket');
  await page.waitForFunction(() => /Uploads paused\. Test the connection to go on\./.test(document.querySelector('[data-section="sync"]').innerText));
  assert.equal(await page.locator(toggle).getAttribute('aria-checked'), 'true');
  assert.equal(await page.locator(toggle).isDisabled(), false, 'the user can still turn it off');
  assert.equal(await page.locator('[data-section="sync-connection"] .form-status.ok').count(), 0, 'the old test no longer counts');
  assert.equal((await mockState()).config.storage.sync.enabled, true);
  // A passed test lets uploads go on without touching the switch.
  await page.click('[data-a="sync-test"]');
  await page.waitForSelector('[data-section="sync-connection"] .form-status.ok');
  await page.waitForFunction(() => !/Uploads paused/.test(document.querySelector('[data-section="sync"]').innerText));
  assert.notEqual((await mockState()).sync.state, 'paused');
});

check('a new secret while uploads fail pauses them and keeps the switch on', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=failing');
  await page.click('[data-a="sync-secret-replace"]');
  await blurFill(page, 'storage.sync.secret', 'test-secret-7');
  await page.waitForSelector('[data-section="sync-connection"] .key-saved');
  await page.waitForFunction(() => /Uploads paused/.test(document.querySelector('[data-section="sync"]').innerText));
  const text = await page.locator('[data-section="sync"]').innerText();
  assert.match(text, /Uploads paused\. Test the connection to go on\.[\s\S]*41 files waiting[\s\S]*as long as 10 GB stay free/);
  const sync = (await mockState()).config.storage.sync;
  assert.deepEqual([sync.enabled, sync.tested, sync.secretSaved], [true, false, true]);
  assert.equal(await page.locator('[data-a="toggle:storage.sync.enabled"]').getAttribute('aria-checked'), 'true');
});

check('a switch the app refuses with needs_test rolls back and says why', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=tested');
  // The app no longer counts the test, and the page hasn't heard yet.
  await page.evaluate(() => window.__settingsMockEdit((s) => (s.config.storage.sync.tested = false), { emit: false }));
  await page.click('[data-a="toggle:storage.sync.enabled"]');
  await page.waitForSelector('.dialog');
  assert.match(await dialogText(page), /Test the connection before you turn sync on\./);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-a="toggle:storage.sync.enabled"]').getAttribute('aria-checked'), 'false');
});

check('the bucket secret goes to settings_sync_save_secret on blur and never through settings_set', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=fresh');
  await blurFill(page, 'storage.sync.secret', 'test-secret-2');
  await page.waitForSelector('[data-section="sync-connection"] .key-saved');
  const log = await calls();
  assert.ok(log.some(([command, args]) => command === 'settings_sync_save_secret' && args.secret === 'test-secret-2'));
  assert.ok(!log.some(([command, args]) => command === 'settings_set' && JSON.stringify(args).includes('test-secret-2')), 'settings_set never sees it');
  assert.ok(!log.some(([command, args]) => command === 'settings_set' && args.key === 'storage.sync.secret'));
  assert.ok(!(await page.content()).includes('test-secret-2'), 'the page keeps no copy');
  await page.click('[data-a="sync-secret-replace"]');
  assert.equal(await page.inputValue('[data-field="storage.sync.secret"]'), '', 'Replace shows an empty field');
  // Escape leaves the page and so the field: the secret is saved as on any blur, and the page keeps nothing.
  await page.fill('[data-field="storage.sync.secret"]', 'test-secret-3');
  await page.keyboard.press('Escape');
  await page.click('[data-a="go:storage"]');
  await page.waitForSelector('[data-section="sync-connection"] .key-saved');
  await page.click('[data-a="sync-secret-replace"]');
  assert.equal(await page.inputValue('[data-field="storage.sync.secret"]'), '');
  const sent = (await calls()).filter(([, args]) => JSON.stringify(args).includes('test-secret-3'));
  assert.deepEqual(
    sent.map(([command]) => command),
    ['settings_sync_save_secret'],
    'only settings_sync_save_secret sees it'
  );
  assert.ok(!(await page.content()).includes('test-secret-3'));
});

check('a test still running when the secret is replaced never saves it half-typed', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=on');
  // Its answer is about the old secret. Redrawing the card for it would take the focused field out of the page, which
  // Chromium commits as on blur: "test-" would be saved and the rest of the typing lost.
  await page.click('[data-a="sync-test"]');
  await page.click('[data-a="sync-secret-replace"]');
  await page.click('[data-field="storage.sync.secret"]');
  await page.keyboard.type('test-');
  await page.waitForTimeout(900); // the mock answers Test connection after 600 ms
  await page.keyboard.type('secret-5');
  assert.equal(await page.inputValue('[data-field="storage.sync.secret"]'), 'test-secret-5', 'the field kept its text and focus');
  assert.equal(await page.locator('[data-section="sync-connection"] .form-status.ok').count(), 0, 'the old secret\'s test is dropped');
  const saves = () => calls().then((log) => log.filter(([command]) => command === 'settings_sync_save_secret').map(([, args]) => args.secret));
  assert.deepEqual(await saves(), [], 'nothing saved before the field loses focus');
  await page.locator('[data-field="storage.sync.secret"]').blur();
  await page.waitForSelector('[data-section="sync-connection"] .key-saved');
  assert.deepEqual(await saves(), ['test-secret-5']);
});

check('Remove deletes the bucket secret and pauses uploads', async ({ open, page, calls, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=on');
  await page.click('[data-a="sync-secret-remove"]');
  await page.waitForSelector('[data-field="storage.sync.secret"]');
  assert.ok((await calls()).some(([command, args]) => command === 'settings_remove_key' && args.target === 'sync'));
  const sync = (await mockState()).config.storage.sync;
  assert.deepEqual([sync.secretSaved, sync.tested, sync.enabled], [false, false, true]);
  await page.waitForFunction(() => /Uploads paused/.test(document.querySelector('[data-section="sync"]').innerText));
  assert.equal(await page.locator('[data-a="sync-test"]').isDisabled(), true);
});

check('a failed Test connection says why, with Error details', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=tested');
  await blurFill(page, 'storage.sync.bucket', 'fail');
  await page.click('[data-a="sync-test"]');
  await page.waitForSelector('[data-section="sync-connection"] .form-status.bad');
  assert.match(await page.locator('[data-section="sync-connection"] .form-status').innerText(), /There's no bucket with this name at this endpoint\./);
  await page.click('[data-a="sync-details:test"]');
  assert.match(await dialogText(page), /NoSuchBucket/);
  await page.keyboard.press('Escape');
  // A bucket that holds another key's meetings says so.
  await blurFill(page, 'storage.sync.bucket', 'shared');
  await page.click('[data-a="sync-test"]');
  await page.waitForSelector('[data-section="sync-connection"] .form-status.ok');
  assert.match(await page.locator('[data-section="sync-connection"]').innerText(), /another encryption key/);
});

check('one click on Test connection right after typing the secret saves it, then tests', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=fresh');
  for (const [name, value] of [
    ['endpoint', 'https://example.upcloudobjects.com'],
    ['bucket', 'my-meetings'],
    ['accessKeyId', 'example-access-key']
  ])
    await blurFill(page, `storage.sync.${name}`, value);
  const test = page.locator('[data-a="sync-test"]');
  assert.equal(await test.isDisabled(), true, 'nothing to test without a secret');
  await page.click('[data-field="storage.sync.secret"]');
  await page.keyboard.type('test-secret-4');
  assert.equal(await test.isDisabled(), false, 'a typed secret can be tested');
  assert.equal(await page.inputValue('[data-field="storage.sync.secret"]'), 'test-secret-4', 'typing goes on after the button turns on');
  await pressTest(page);
  await page.waitForSelector('[data-section="sync-connection"] .form-status.ok');
  const order = (await calls()).map(([command]) => command).filter((command) => command.startsWith('settings_sync_'));
  assert.deepEqual(order, ['settings_sync_save_secret', 'settings_sync_test'], 'saved first, then tested, from one click');
  // Pasted in one go, with a state from the app redrawing the page while it sits in the field.
  await open('settings.html?mock=1&lang=en&page=storage&sync=fresh');
  await page.fill('[data-field="storage.sync.secret"]', 'test-secret-6');
  await page.evaluate(() => window.__settingsMockEdit((s) => (s.storage.usedBytes += 1_000_000)));
  await page.waitForTimeout(100);
  assert.equal(await page.inputValue('[data-field="storage.sync.secret"]'), 'test-secret-6');
  assert.equal(await test.isDisabled(), false);
  await pressTest(page);
  await page.waitForSelector('[data-section="sync-connection"] .form-status.bad');
  const sent = (await calls()).filter(([command]) => command.startsWith('settings_sync_'));
  assert.deepEqual(
    sent.map(([command, args]) => (command === 'settings_sync_save_secret' ? `${command}:${args.secret}` : command)),
    ['settings_sync_save_secret:test-secret-6', 'settings_sync_test']
  );
  // Typing and emptying the field again leaves nothing to test.
  await open('settings.html?mock=1&lang=en&page=storage&sync=fresh');
  await page.click('[data-field="storage.sync.secret"]');
  await page.keyboard.type('x');
  await page.keyboard.press('Backspace');
  assert.equal(await test.isDisabled(), true);
});

check('after a failed test, fixing a field and clicking Test once tests again', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=tested');
  await blurFill(page, 'storage.sync.bucket', 'fail');
  await page.click('[data-a="sync-test"]');
  await page.waitForSelector('[data-section="sync-connection"] .form-status.bad');
  // The press takes the focus from the field, which saves it and clears the old result; the click still counts.
  await page.click('[data-field="storage.sync.bucket"]');
  await page.keyboard.press('End');
  await page.keyboard.type('-fixed');
  await pressTest(page);
  await page.waitForSelector('[data-section="sync-connection"] .form-status.ok');
  const log =(await calls()).filter(([command, args]) => command === 'settings_sync_test' || args.key === 'storage.sync.bucket');
  assert.deepEqual(
    log.map(([command, args]) => (command === 'settings_set' ? args.value : command)),
    ['fail', 'settings_sync_test', 'fail-fixed', 'settings_sync_test'],
    'the fixed name saved, then tested'
  );
});

check('an http endpoint is refused with its own text and stays in the field', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=fresh');
  await blurFill(page, 'storage.sync.endpoint', 'http://example.com');
  await page.waitForSelector('.dialog');
  assert.match(await dialogText(page), /It starts with https:\/\//);
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('[data-field="storage.sync.endpoint"]'), 'http://example.com');
});

// Test connection and the switch both use the saved fields, so neither may run while a field shows a value the app
// refused: the page would say "Connected to the bucket", or sync would start, for an endpoint the form doesn't show.
check('a refused connection value blocks Test connection and the switch until a value saves', async ({ open, page, calls, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=tested');
  const endpoint = '[data-field="storage.sync.endpoint"]';
  const toggle = '[data-a="toggle:storage.sync.enabled"]';
  const connection = page.locator('[data-section="sync-connection"]');
  const sent = async (match) => (await calls()).filter(match).length;
  const tests = () => sent(([command]) => command === 'settings_sync_test');
  const switchesOn = () => sent(([command, args]) => command === 'settings_set' && args.key === 'storage.sync.enabled' && args.value === true);
  const blocked = async (why) => {
    assert.equal(await connection.locator('.form-status.ok').count(), 0, `${why}: a passed test shows next to the refused endpoint`);
    assert.equal(await page.locator('[data-a="sync-test"]').isDisabled(), true, `${why}: Test connection waits`);
    assert.equal(await page.locator(toggle).isDisabled(), true, `${why}: the switch waits`);
    assert.match(await connection.locator('.form-status').innerText(), /Voice didn't save the marked field\./, why);
    assert.equal(await page.locator(endpoint).getAttribute('aria-invalid'), 'true', why);
  };
  const unblocked = async () => {
    await page.waitForFunction(() => !document.querySelector('[data-a="sync-test"]').disabled);
    assert.equal(await page.locator(endpoint).getAttribute('aria-invalid'), null);
  };
  await page.click('[data-a="sync-test"]');
  await page.waitForSelector('[data-section="sync-connection"] .form-status.ok');

  // Refused when the field loses focus: the value stays to be fixed, and the passed test no longer shows.
  await blurFill(page, 'storage.sync.endpoint', 'http://example.com');
  await page.waitForSelector('.dialog');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await blocked('refused on blur');
  assert.equal(await page.inputValue(endpoint), 'http://example.com');
  await blurFill(page, 'storage.sync.endpoint', 'https://fixed.example.com');
  await unblocked();

  // Typed, then Test or the switch pressed at once while the app takes a moment to answer: the press saves the field,
  // the app refuses it, and the test or the switch that waited for that save doesn't run with the saved endpoint.
  await page.evaluate(() => (window.__settingsMockSlow.settings_set = 300));
  for (const [target, ran] of [
    ['[data-a="sync-test"]', tests],
    [toggle, switchesOn]
  ]) {
    await page.click('[data-a="sync-test"]');
    await page.waitForSelector('[data-section="sync-connection"] .form-status.ok');
    assert.equal(await page.locator(toggle).isDisabled(), false, 'tested, so the switch can turn on');
    const before = await ran();
    await page.click(endpoint);
    await page.keyboard.press('Control+A');
    await page.keyboard.type('http://typed.example.com');
    await press(page, target);
    await page.waitForSelector('.dialog');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    assert.equal(await ran(), before, `${target} ran with the saved endpoint`);
    await blocked(target);
    assert.equal((await mockState()).config.storage.sync.enabled, false);
    await blurFill(page, 'storage.sync.endpoint', 'https://fixed.example.com');
    await unblocked();
  }
});

check('the sync status says what the bucket is doing', async ({ open, page }) => {
  const statusOf = async (sync) => {
    await open(`settings.html?mock=1&lang=en&page=storage&sync=${sync}`);
    return page.locator('[data-section="sync"]').innerText();
  };
  assert.match(await statusOf('on'), /Everything is in the bucket[\s\S]*Last upload/);
  assert.match(await statusOf('live'), /Audio and frames go up while the meeting records[\s\S]*3 files waiting/);
  const retrying = await statusOf('retrying');
  assert.match(retrying, /Can't reach the bucket\. Voice keeps trying\.[\s\S]*14 files waiting[\s\S]*Waiting since[\s\S]*as long as 10 GB stay free/);
  const failing = await statusOf('failing');
  assert.match(failing, /Uploads stopped\.[\s\S]*doesn't accept this access key and secret[\s\S]*41 files waiting[\s\S]*as long as 10 GB stay free/);
  assert.match(failing, /removed 3 files before they reached the bucket/);
  await page.click('[data-a="sync-details:last"]');
  assert.match(await dialogText(page), /SignatureDoesNotMatch/);
  await page.keyboard.press('Escape');
  assert.match(await statusOf('key'), /can't open its encryption key/);
  assert.equal(await page.locator('[data-section="sync"] [data-a="sync-key-use"]').count(), 1);
  assert.equal(await page.locator('[data-a="sync-key-show"]').isDisabled(), true, 'an unreadable key has nothing to show');
  await statusOf('tested');
  assert.equal(await page.locator('[data-section="sync"] .sync-status').count(), 0, 'nothing while off');
  // An upload that failed for no known reason: Error details says uploads stopped, never "The test failed.".
  await open('settings.html?mock=1&lang=en&page=storage&sync=failing');
  await page.evaluate(() => window.__settingsMockEdit((s) => (s.sync.lastError = { at: 1, code: 'failed', message: 'HTTP 500 from example.upcloudobjects.com.' })));
  await page.waitForFunction(() => !document.querySelector('[data-section="sync"]').innerText.includes('access key'));
  assert.doesNotMatch(await page.locator('[data-section="sync"]').innerText(), /The test failed/);
  await page.click('[data-a="sync-details:last"]');
  assert.match(await dialogText(page), /Uploads stopped\.[\s\S]*HTTP 500/);
  assert.doesNotMatch(await dialogText(page), /The test failed/);
});

check('Show key says what went wrong when the app can\'t give the key', async ({ open, page }) => {
  // A key that exists but can't be opened, which the page hasn't heard about yet.
  await open('settings.html?mock=1&lang=en&page=storage&sync=on');
  await page.evaluate(() => window.__settingsMockEdit((s) => (s.sync.state = 'key'), { emit: false }));
  await page.click('[data-a="sync-key-show"]');
  await page.waitForSelector('.dialog');
  assert.match(await dialogText(page), /can't open its encryption key on this computer/);
  assert.equal(await protectedNow(page), false);
  await page.keyboard.press('Escape');
  // No key yet: Show makes one, so a failure isn't an unreadable key and asks for no saved key.
  await open('settings.html?mock=1&lang=en&page=storage&sync=fresh');
  await page.evaluate(() => window.__settingsMockEdit((s) => (s.sync.state = 'key'), { emit: false }));
  await page.click('[data-a="sync-key-show"]');
  await page.waitForSelector('.dialog');
  assert.doesNotMatch(await dialogText(page), /saved key/);
  assert.match(await dialogText(page), /Couldn't change this setting\./);
  assert.equal(await page.locator('.recovery-key').count(), 0);
  assert.equal(await protectedNow(page), false);
});

check('the recovery key shows only in its protected dialog and leaves nothing behind', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=on');
  // Any use of the web clipboard by the page is recorded.
  await page.evaluate(() => {
    window.__clipboardUsed = false;
    const real = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      get() {
        window.__clipboardUsed = true;
        return real;
      }
    });
  });
  assert.equal(await protectedNow(page), false);
  await page.click('[data-a="sync-key-show"]');
  await page.waitForSelector('.recovery-key');
  assert.equal(await protectedNow(page), true, 'hidden from capture while open');
  const log = await calls();
  const protectAt = log.findIndex(([command, args]) => command === 'settings_protect' && args.on === true);
  const showAt = log.findIndex(([command, args]) => command === 'settings_sync_key' && args.action === 'show');
  assert.ok(protectAt >= 0 && protectAt < showAt, 'protected before the code is asked for');
  assert.equal(await page.locator('.recovery-key').innerText(), ZERO_CODE);
  await page.click('[data-copy]');
  await page.waitForSelector('[data-copy]:has-text("Copied")');
  assert.ok((await calls()).some(([command]) => command === 'settings_sync_key_copy'));
  assert.equal(await page.evaluate(() => window.__clipboardUsed), false, 'never navigator.clipboard');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.recovery-key').count(), 0);
  assert.ok(!(await page.content()).includes('RKV1-'), 'no code in the DOM');
  assert.equal(await protectedNow(page), false, 'shown again after closing');
  assert.ok(!(await calls()).some(([command, args]) => command === 'settings_sync_key' && args.action === 'saved'), 'closing is not saving');
  // I saved it.
  await open('settings.html?mock=1&lang=en&page=storage&sync=retrying');
  assert.match(await page.locator('[data-section="sync-key"]').innerText(), /You haven't saved it yet\./);
  await page.click('[data-a="sync-key-show"]');
  await page.waitForSelector('.recovery-key');
  await page.click('.dialog .buttons .btn.primary');
  await page.waitForSelector('[data-section="sync-key"] .desc:text("Saved. Key 0f1e2d3c")');
  assert.ok((await calls()).some(([command, args]) => command === 'settings_sync_key' && args.action === 'saved'));
  assert.equal(await page.locator('.recovery-key').count(), 0);
  assert.equal(await protectedNow(page), false);
});

check('Settings never uses the web clipboard', async () => {
  const source = require('fs').readFileSync(path.join(__dirname, '..', 'settings.js'), 'utf8');
  assert.doesNotMatch(source, /navigator\s*\.\s*clipboard|execCommand\(\s*['"]copy/);
});

check('a meeting that starts recording the screen closes either key dialog', async ({ open, page }) => {
  for (const [button, selector, title] of [
    ['sync-key-show', '.recovery-key', 'Your encryption key'],
    ['sync-key-use', '.recovery-input', 'Use a key from another computer']
  ]) {
    await open('settings.html?mock=1&lang=en&page=storage&sync=on');
    await page.click(`[data-a="${button}"]`);
    await page.waitForSelector(selector);
    if (button === 'sync-key-use') await page.fill('.recovery-input', ZERO_CODE);
    assert.equal(await protectedNow(page), true);
    await page.evaluate(() => window.__settingsMockEdit((s) => (s.sync.screenRecording = true)));
    await page.waitForSelector(selector, { state: 'detached' });
    assert.ok(!(await page.content()).includes('RKV1-'), `${button}: no code left in the DOM`);
    assert.equal(await page.locator('.recovery-input').count(), 0);
    assert.match(await dialogText(page), new RegExp(`${title}[\\s\\S]*Stop the meeting's screen recording`));
    assert.equal(await protectedNow(page), false, `${button}: shown again`);
    await page.keyboard.press('Escape');
    // While it records, the dialog doesn't open at all.
    await page.click(`[data-a="${button}"]`);
    await page.waitForSelector('.dialog');
    assert.equal(await page.locator(selector).count(), 0);
    assert.match(await dialogText(page), /Stop the meeting's screen recording/);
  }
  // The app refuses Show key before the page has heard about the recording.
  await open('settings.html?mock=1&lang=en&page=storage&sync=on');
  await page.evaluate(() => window.__settingsMockEdit((s) => (s.sync.screenRecording = true), { emit: false }));
  await page.click('[data-a="sync-key-show"]');
  await page.waitForSelector('.dialog');
  assert.equal(await page.locator('.recovery-key').count(), 0);
  assert.match(await dialogText(page), /Stop the meeting's screen recording/);
  assert.equal(await protectedNow(page), false);
});

check('Use a key maps invalid_value, key_in_use and recording_screen, and takes a good key', async ({ open, page, calls }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=on');
  await page.click('[data-a="sync-key-use"]');
  await page.waitForSelector('.recovery-input');
  assert.equal(await page.getAttribute('.recovery-input', 'spellcheck'), 'false');
  assert.equal(await page.getAttribute('.recovery-input', 'autocomplete'), 'off');
  const use = '.dialog .buttons .btn.primary';
  await page.fill('.recovery-input', 'hello');
  await page.click(use);
  await page.waitForSelector('.dialog-error:text("That isn\'t a Rukoo Voice key")');
  await page.fill('.recovery-input', ZERO_CODE);
  await page.click(use);
  await page.waitForSelector('.dialog-error:text("already uploaded meetings with its own key")');
  assert.equal(await page.locator('.recovery-input').count(), 1, 'the dialog stays open on a refusal');
  await page.evaluate(() => window.__settingsMockEdit((s) => (s.sync.screenRecording = true), { emit: false }));
  await page.click(use);
  await page.waitForSelector('.recovery-input', { state: 'detached' });
  assert.match(await dialogText(page), /Stop the meeting's screen recording/);
  assert.equal(await protectedNow(page), false);
  // A computer that hasn't uploaded takes the key.
  await open('settings.html?mock=1&lang=en&page=storage&sync=fresh');
  await page.click('[data-a="sync-key-use"]');
  await page.fill('.recovery-input', ZERO_CODE.toLowerCase());
  await page.click(use);
  await page.waitForSelector('.recovery-input', { state: 'detached' });
  await page.waitForSelector('[data-section="sync-key"] .desc:text("Saved. Key 0f1e2d3c")');
  assert.ok((await calls()).some(([command, args]) => command === 'settings_sync_key' && args.action === 'import'));
  assert.equal(await protectedNow(page), false);
  assert.equal(await page.locator('.dialog').count(), 0);
});

check('Restore brings the bucket\'s meetings back with progress', async ({ open, page }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=restore');
  assert.match(await page.locator('[data-section="sync-bucket"]').innerText(), /2 meetings in your bucket aren't on this computer/);
  await page.click('[data-a="sync-restore"]');
  await page.waitForSelector('[data-section="sync-bucket"] .progress');
  assert.match(await page.locator('[data-section="sync-bucket"]').innerText(), /Restoring \d of 2/);
  await page.waitForSelector('[data-section="sync-bucket"] .title:text("Restored")', { timeout: 4000 });
  await open('settings.html?mock=1&lang=en&page=storage&sync=restore-failed');
  assert.match(await page.locator('[data-section="sync-bucket"]').innerText(), /Restoring stopped\./);
  await page.click('[data-a="sync-details:restore"]');
  assert.match(await dialogText(page), /Weekly/);
});

check('a refused keychain offers Try again, waits for the keychain, then is up to date', async ({ open, page }) => {
  for (const [lang, denied, waiting] of [
    ['en', /didn't let Voice open its encryption key/, /Waiting for the keychain/],
    ['nl', /liet Voice de encryptiesleutel/, /Wacht op de sleutelhanger/]
  ]) {
    await open(`settings.html?mock=1&lang=${lang}&page=storage&platform=macos&sync=key-denied`);
    const section = page.locator('[data-section="sync"]');
    assert.match(await section.innerText(), denied);
    // The key is fine, so nothing offers to replace it here and Show key waits.
    assert.equal(await section.locator('[data-a="sync-key-use"]').count(), 0);
    assert.equal(await page.locator('[data-a="sync-key-show"]').isDisabled(), true);
    await page.click('[data-a="sync-key-retry"]');
    await page.waitForFunction((re) => new RegExp(re).test(document.querySelector('[data-section="sync"]').innerText), waiting.source);
    await page.waitForSelector('[data-section="sync"] [data-a="sync-key-retry"]', { state: 'detached' });
    await page.waitForFunction(() => !document.querySelector('[data-a="sync-key-show"]').disabled, null, { timeout: 4000 });
  }
});

check('waiting for the key names the keychain on a Mac', async ({ open, page }) => {
  // Only a Mac reports unlocking: it waits for its keychain dialog, so its text says so.
  const section = page.locator('[data-section="sync"]');
  await open('settings.html?mock=1&lang=en&page=storage&platform=macos&sync=unlocking');
  assert.match(await section.innerText(), /Waiting for the keychain\. If macOS asks whether Voice may use it, choose Always Allow\./);
  await open('settings.html?mock=1&lang=nl&page=storage&platform=macos&sync=unlocking');
  assert.match(await section.innerText(), /Wacht op de sleutelhanger\./);
});

check('the bucket retention saves from its segmented control', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=on');
  await page.click('[data-a="seg:storage.sync.retention:days90"]');
  assert.equal((await mockState()).config.storage.sync.retention, 'days90');
  assert.equal(await page.locator('[data-a="seg:storage.sync.retention:days90"]').getAttribute('aria-selected'), 'true');
});

check('the fetched media limit saves from its segmented control and says what it uses', async ({ open, page, mockState }) => {
  await open('settings.html?mock=1&lang=en&page=storage&sync=cached');
  assert.equal(await page.locator('[data-a="seg:storage.sync.cache:gb20"]').getAttribute('aria-selected'), 'true');
  assert.match(await page.locator('[data-section="sync-bucket"]').innerText(), /use 18 GB now/);
  await page.click('[data-a="seg:storage.sync.cache:gb2"]');
  assert.equal((await mockState()).config.storage.sync.cache, 'gb2');
  assert.equal(await page.locator('[data-a="seg:storage.sync.cache:gb2"]').getAttribute('aria-selected'), 'true');
});

check('Dutch is complete on the Storage page with sync, and in the key dialogs', async ({ open, page }) => {
  const english = [
    'Sync to your bucket',
    'In your bucket',
    'Test connection',
    'Secret access key',
    'Key saved',
    'Replace',
    'Remove',
    'Encrypted',
    'Show key',
    'Use a key',
    'Keep in the bucket',
    'Forever',
    'Fetched media on this computer',
    'Everything is in the bucket',
    'files waiting',
    'Uploads stopped',
    'keeps trying',
    'Restore',
    'Waiting since',
    'Last upload',
    'saved it'
  ];
  const noEnglish = (text, where) => {
    for (const phrase of english) assert.ok(!text.includes(phrase), `"${phrase}" on the Dutch ${where}`);
  };
  for (const sync of ['fresh', 'tested', 'on', 'live', 'retrying', 'failing', 'key', 'restore', 'restore-failed']) {
    await open(`settings.html?mock=1&lang=nl&page=storage&sync=${sync}`);
    noEnglish(await page.locator('.page').innerText(), `storage page, sync=${sync}`);
  }
  await open('settings.html?mock=1&lang=nl&page=storage&sync=on');
  await page.click('[data-a="sync-key-show"]');
  await page.waitForSelector('.recovery-key');
  noEnglish(await dialogText(page), 'key dialog');
  await page.keyboard.press('Escape');
  await page.click('[data-a="sync-key-use"]');
  await page.waitForSelector('.recovery-input');
  noEnglish(await dialogText(page), 'Use a key dialog');
});

// ---------- the pill ----------

check('the pill reports the stop button for the native window, and null without one', async ({ open, page }) => {
  await open('pill.html?mock=meeting-recording&lang=en');
  await page.waitForTimeout(400);
  let layout = await page.evaluate(() => window.__pillLayout);
  // 28px, rounded outwards: the centred pill can start at a fractional x.
  assert.ok([28, 29].includes(layout.button.width), `width ${layout.button.width}`);
  assert.equal(layout.button.height, 28);
  assert.equal(layout.button.y, 28, '4px inside a 36px pill that starts 24px down');
  assert.ok(layout.button.x + layout.button.width <= layout.pill.x + layout.pill.width - 3, 'inside the pill, 4px from its end');
  await page.click('.stop');
  await page.waitForTimeout(400);
  layout = await page.evaluate(() => window.__pillLayout);
  assert.ok(layout.button.width > 40, 'the widened Stop? button is reported');
  await open('pill.html?mock=listening&lang=en');
  await page.waitForTimeout(400);
  layout = await page.evaluate(() => window.__pillLayout);
  assert.equal(layout.button, null);
});

check('the screen button sits before stop and opens its native menu even with capture Off', async ({ open, page }) => {
  await open('pill.html?mock=meeting-recording&lang=en');
  await page.waitForTimeout(400);
  assert.equal((await page.evaluate(() => window.__pillLayout)).screenButton, null, 'no screenSwitch, no monitor button');
  await open('pill.html?mock=meeting-screen-button&lang=en');
  await page.waitForTimeout(400);
  const layout = await page.evaluate(() => window.__pillLayout);
  assert.ok([28, 29].includes(layout.screenButton.width), `width ${layout.screenButton.width}`);
  assert.equal(layout.screenButton.height, 28);
  assert.equal(layout.screenButton.y, layout.button.y, 'on one line with stop');
  assert.ok(layout.button.x - (layout.screenButton.x + layout.screenButton.width) <= 5, 'right before the stop button');
  assert.ok(layout.screenButton.x > layout.pill.x, 'inside the pill');
  assert.equal(await page.locator('.screen-btn').getAttribute('aria-label'), 'Screen recording');
  // The pointer colours the button it is over, and only that one.
  await page.evaluate(() => window.__pillMock.emit('pill://pointer', { hover: true, pressed: false, target: 'screen' }));
  assert.equal(await page.locator('.screen-btn.hover').count(), 1);
  assert.equal(await page.locator('.stop.hover').count(), 0);
  await page.evaluate(() => window.__pillMock.emit('pill://pointer', { hover: true, pressed: false }));
  assert.equal(await page.locator('.stop.hover').count(), 1, 'no target means the stop window, as before');
  await page.click('.screen-btn');
  assert.equal(await page.evaluate(() => window.__pillMock.screenMenu.opened), 1);
  await open('pill.html?mock=meeting-screen-off&lang=nl');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.screen-btn').getAttribute('aria-label'), 'Schermopname');
  assert.ok((await page.evaluate(() => window.__pillLayout)).screenButton);
});

check('the screen notices read right in both languages, with the screen glyph', async ({ open, page }) => {
  const notices = {
    'meeting-video-dropped': ['Video stopped: disk almost full', 'Video gestopt: schijf bijna vol'],
    'meeting-video-dropped-encoder': ['Video stopped: no encoder', 'Video gestopt: geen encoder'],
    'meeting-video-dropped-device': ['Video stopped: graphics card', 'Video gestopt: videokaart'],
    'meeting-frames-dropped': ['Screen stopped: disk almost full', 'Scherm gestopt: schijf bijna vol'],
    'meeting-screen-failed': ['Screen recording stopped', 'Schermopname gestopt'],
    'meeting-screen-permission': ['Screen Recording is off', 'Schermopname staat uit'],
    'meeting-screen-moved': ['Screen: DELL U2720Q', 'Scherm: DELL U2720Q']
  };
  for (const [state, texts] of Object.entries(notices)) {
    for (const [i, lang] of ['en', 'nl'].entries()) {
      await open(`pill.html?mock=${state}&lang=${lang}`);
      assert.equal(await page.locator('.label:not(.out)').innerText(), texts[i], `${state} in ${lang}`);
      assert.equal(await page.locator('.ind [data-icon="screen"]').count(), 1, `${state} shows the screen glyph`);
    }
  }
  assert.equal(await page.locator('.ind.tone-text2').count(), 1, 'a move is news, not a warning');
});

check('the silent-call notice reads right in both languages, with the info glyph in orange', async ({ open, page }) => {
  for (const [lang, text] of [['en', 'No sound from the call'], ['nl', 'Geen geluid van het gesprek']]) {
    await open(`pill.html?mock=meeting-call-silent&lang=${lang}`);
    assert.equal(await page.locator('.label:not(.out)').innerText(), text, `in ${lang}`);
    assert.equal(await page.locator('.ind [data-icon="info"]').count(), 1, `the info glyph in ${lang}`);
    assert.equal(await page.locator('.ind.tone-orange').count(), 1, `orange in ${lang}`);
  }
});

check('a meeting snapshot with an unknown screen mode is ignored', async ({ open, page }) => {
  await open('pill.html?mock=meeting-recording&lang=en');
  await page.evaluate(() =>
    window.__pillMock.emit('pill://snapshot', {
      seq: 900,
      visible: true,
      phase: 'meeting',
      activity: 'dictate',
      notice: { key: 'pill.screenFailed', args: {} },
      meeting: { state: 'recording', atMs: 1000, screen: '4k', screenSwitch: true, compact: false, confirmStop: false, stopEnabled: true, rukooConnected: true },
      edge: 'bottom',
      theme: 'dark',
      locale: 'en'
    })
  );
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.label:not(.out)').innerText(), 'Recording');
});

check('two clicks stop a meeting; one only asks', async ({ open, page }) => {
  await open('pill.html?mock=meeting-recording&lang=en');
  await page.click('.stop');
  await page.waitForSelector('.stop.confirm');
  assert.equal(await page.locator('.stop-label').innerText(), 'Stop?');
  await page.click('.stop');
  await page.waitForSelector('.label:text("Saving")');
});

check('a snapshot with the wrong shape is ignored, an older one too', async ({ open, page }) => {
  await open('pill.html?mock=listening&lang=en');
  await page.evaluate(() => {
    window.__pillMock.emit('pill://snapshot', { seq: 999, visible: true, phase: 'exploding' });
    window.__pillMock.emit('pill://snapshot', { seq: 0, visible: false, phase: 'hidden', activity: 'dictate', edge: 'bottom', theme: 'dark', locale: 'en' });
  });
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.label:not(.out)').innerText(), 'Listening');
});

check('an unknown notice falls back instead of breaking the pill', async ({ open, page }) => {
  await open('pill.html?mock=listening&lang=en');
  await page.evaluate(() =>
    window.__pillMock.emit('pill://snapshot', { seq: 50, visible: true, phase: 'error', activity: 'dictate', notice: { key: 'pill.error.fromTheFuture', args: {} }, edge: 'bottom', theme: 'dark', locale: 'en' })
  );
  await page.waitForSelector('.label.error:text("Try again")');
});

check('the meeting clock ticks from atMs and shows hours from an hour on', async ({ open, page }) => {
  await open('pill.html?mock=meeting-long&lang=en');
  const first = await page.locator('.time').innerText();
  assert.match(first, /^1:02:3\d$/);
  await page.waitForTimeout(1200);
  assert.notEqual(await page.locator('.time').innerText(), first);
});

check('recording indicators stay still while brief working states step at 4 Hz without infinite CSS animations', async ({ open, page }) => {
  for (const state of ['meeting-recording', 'meeting-compact']) {
    await open('pill.html?mock=' + state + '&lang=en');
    await page.waitForSelector('.pill');
    const looping = await page.locator('.pill').evaluate((pill) =>
      pill.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations === Infinity).length
    );
    assert.equal(looping, 0, state);
  }
  for (const state of ['transcribing', 'rewriting', 'meeting-saving']) {
    await open('pill.html?mock=' + state + '&lang=en');
    await page.waitForSelector('.label:not(.out)');
    const looping = await page.locator('.pill').evaluate((pill) =>
      pill.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations === Infinity).length
    );
    assert.equal(looping, 0, `${state} should not run a display-rate CSS loop`);
    const first = await page.$$eval('.bar', (bars) => bars.map((bar) => bar.style.transform).join(','));
    await page.waitForTimeout(350);
    const second = await page.$$eval('.bar', (bars) => bars.map((bar) => bar.style.transform).join(','));
    assert.notEqual(second, first, `${state} should step for liveness`);
  }
});

check('with reduced motion the level still shows, in three steps', async ({ open, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  try {
    await open('pill.html?mock=listening-sound&lang=en');
    await page.waitForTimeout(1500);
    const scales = await page.$$eval('.bar', (bars) => bars.map((bar) => bar.style.transform));
    assert.ok(scales.every((s) => ['scaleY(0.35)', 'scaleY(0.6)', 'scaleY(1)'].includes(s)), scales.join());
    assert.equal(await page.$eval('.bar', (bar) => getComputedStyle(bar).animationName), 'none');
    // The other loops stop too, and their bars rest at their rest heights.
    for (const state of ['arming', 'no-audio', 'transcribing']) {
      await open(`pill.html?mock=${state}&lang=en`);
      const names = await page.$$eval('.bar', (bars) => bars.map((bar) => getComputedStyle(bar).animationName));
      assert.deepEqual([...new Set(names)], ['none'], `${state} still animates`);
    }
  } finally {
    await page.emulateMedia({ reducedMotion: null });
  }
});

// ---------- runner ----------

const filter = process.argv[2];
const selected = filter ? checks.filter(({ name }) => name.includes(filter)) : checks;

async function main() {
  const server = await start(0);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [path.join(__dirname, 'electron-main.js')], env });
  let failed = 0;
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 680));
    const open = async (url) => {
      const pill = url.startsWith('pill');
      await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), pill ? [384, 100] : [760, 680]);
      await page.goto(base + url);
      // Records what the page sent to settings_save_provider, as the app would receive it.
      if (!pill) {
        await page.waitForSelector('.page-inner .card');
        await page.evaluate(() => {
          window.__lastSave = null;
        });
      } else await page.waitForSelector('.pill');
    };
    const mockState = () => page.evaluate(() => window.__settingsMockState());
    // Every command the page sent the mock since it loaded: [command, args].
    const calls = () => page.evaluate(() => window.__settingsMockCalls);
    for (const { name, run } of selected) {
      errors.length = 0;
      try {
        await run({ open, page, mockState, calls });
        assert.deepEqual(errors, [], 'page errors');
        console.log(`ok   ${name}`);
      } catch (error) {
        failed += 1;
        console.log(`FAIL ${name}\n     ${String(error.message).split('\n').join('\n     ')}`);
      }
    }
  } finally {
    await app.close();
    server.close();
  }
  console.log(`${selected.length - failed} of ${selected.length} checks passed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
