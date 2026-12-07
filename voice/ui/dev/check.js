// Behavior checks for the pill and Settings against their mocks: what a user does, and what the app would receive. Development only;
// runs the repository's Electron through Playwright (serve.js), off-screen and without taking focus.
//   node voice/ui/dev/check.js [text]   (with text, only the checks whose name contains it run)
'use strict';
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { launch } = require('./serve.js');
const { equal: eq, notEqual: differ, deepEqual: same, match: like, doesNotMatch: unlike, ok } = assert;
const checks = [];
const check = (name, run) => checks.push({ name, run });
let session, page;
const open = async (url) => {
  const pill = url.startsWith('pill'); await session.size(...(pill ? [384, 100] : [760, 680])); await page.goto(session.base + url);
  if (pill) return page.waitForSelector('.pill');
  await page.waitForSelector('.page-inner .card'); await page.evaluate(() => { window.__lastSave = null; });
};
const go = (lang, query) => open(`settings.html?mock=1&lang=${lang}${query ? `&${query}` : ''}`), en = (query) => go('en', query), nl = (query) => go('nl', query);
const diarized = (name, model, diarization, lang = 'en') => go(lang, `page=${name}&meetingModel=${model}&diarization=${diarization}`);
const storage = (sync, lang = 'en') => go(lang, `page=storage&sync=${sync}`), pill = (mock, lang = 'en') => open(`pill.html?mock=${mock}&lang=${lang}`);
const loc = (target) => (typeof target === 'string' ? page.locator(target) : target);
const text = (target) => loc(target).innerText(), texts = (target) => loc(target).allInnerTexts(), count = (target) => loc(target).count();
const attr = (target, name) => loc(target).getAttribute(name), disabled = (target) => loc(target).isDisabled(), checked = (target) => loc(target).isChecked();
const value = (target) => (typeof target === 'string' ? page.inputValue(target) : target.inputValue());
const click = (selector, options) => page.click(selector, options), wait = (selector, options) => page.waitForSelector(selector, options);
const gone = (selector) => wait(selector, { state: 'detached' }), until = (fn, arg, options) => page.waitForFunction(fn, arg, options), pause = (ms) => page.waitForTimeout(ms);
const key = (name) => page.keyboard.press(name), esc = () => key('Escape'), type = (keys) => page.keyboard.type(keys), fill = (selector, content) => page.fill(selector, content);
const field = (name) => `[data-field="${name}"]`, pick = (name, option) => page.selectOption(field(name), option), tick = (selector) => page.locator(selector).check();
const radio = (label) => page.locator('.radio-row', { hasText: label }), button = (label) => page.locator('.dialog .buttons .btn', { hasText: label });
const inPage = (fn, arg) => page.evaluate(fn, arg), mockState = () => inPage(() => window.__settingsMockState()), config = async () => (await mockState()).config;
const calls = () => inPage(() => window.__settingsMockCalls), anyCall = async (match) => (await calls()).some(match);
const sentWith = (log, needle) => log.filter(([, args]) => JSON.stringify(args).includes(needle)).map(([command]) => command);
const lastSave = () => inPage(() => window.__lastSave), focused = () => inPage(() => document.activeElement?.dataset.field);
const isProtected = () => inPage(() => window.__settingsMockProtected()), dialogText = () => text('.dialog'), pillLayout = () => inPage(() => window.__pillLayout);
const edit = (setting, to, options) => inPage(([setting, to, options]) => window.__settingsMockEdit((s) => {
  const keys = setting.split('.'); const last = keys.pop(); keys.reduce((object, name) => object[name], s)[last] = to;
}, options), [setting, to, options]);
const emit = (...events) => inPage((events) => events.forEach(([event, payload]) => window.__pillMock.emit(event, payload)), events);
const bridge = (command, args) => inPage(([command, args]) => import('./lib/bridge.js').then(({ invoke }) => invoke(command, args)), [command, args]);
const refusal = (command, args) =>
  inPage(([command, args]) => import('./lib/bridge.js').then(({ invoke }) => invoke(command, args).then(() => null, (error) => error?.code)), [command, args]);
const blurFill = async (name, content) => { const input = page.locator(field(name)); await input.fill(content); await input.blur(); };
// A mouse press, as a user does: it takes the focus from the field being edited, which saves it, before the click lands. page.click() focuses first.
const press = async (selector) => {
  const target = page.locator(selector); await target.scrollIntoViewIfNeeded(); const box = await target.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};
const saveDiarization = async () => { await click('[data-a="save:diarization"]'); await wait(`${CARD} .form-status.ok`); return lastSave(); };
const liveOff = () => until(() => window.__settingsMockState().config.meetings.liveSpeakers === false);
const syncShows = (pattern) => until((source) => new RegExp(source).test(document.querySelector('[data-section="sync"]').innerText), pattern.source);
const SELECT_ALL = process.platform === 'darwin' ? 'Meta+A' : 'Control+A', QUIET = { emit: false }, MT = 'meetingTranscription';
const CHIME = '[data-a="toggle:dictation.readyChime"]', HOTKEY = '[data-a="choose:dictation.hotkey"]', STOPKEY = '[data-a="choose:meetings.stopKey"]';
const REWRITE = '[data-a="choose:dictation.rewriteHotkey"]', STATUS = '[data-section="status"]', PERMISSIONS = '[data-section="permissions"]', BACK = '[data-a="back"]';
const SCREEN = '[data-a^="seg:meetings.screen:"]', SPEAKERS_ROW = '[data-a="go:speakers"]', GO_MT = '[data-a="go:meetingTranscription"]', GPU_NOTE = '#speakers-gpu-note';
const DETAILS = '[data-a^="speakers-details"]', TOGGLE_LIVE = '[data-a="toggle:meetings.liveSpeakers"]', GPU = '[data-field="meetings.speakersGpu"]';
const DIAR = '[data-section="diarization"]', CARD = '[data-section="diarization-provider"]', CONSENT = `${CARD} .consent`, LIVE = `${CARD} ${TOGGLE_LIVE}`;
const ROUTE = `${CARD} .route`, CARD_STATUS = `${CARD} .diarization-status`, BUILTIN = '[data-form="meetings"] .builtin-line', PROVIDER = '[data-field="diarization.provider"]';
const DCONSENT = '[data-field="diarization.consent"]', MCONSENT = '[data-field="meetings.consent"]', SAVE_MEETINGS = '[data-a="save:meetings"]';
const MEETINGS_OK = '[data-form="meetings"] .form-status.ok', REMOVE_KEY = '[data-a="remove-key:diarization"]', DTEST = '[data-a="diarization-test"]';
const BUTTONS = '.dialog .buttons .btn', PRIMARY = '.dialog .buttons .btn.primary', LABEL = '.label:not(.out)';
const SYNC = '[data-section="sync"]', CONN = '[data-section="sync-connection"]', BUCKET = '[data-section="sync-bucket"]', SYNC_TOGGLE = '[data-a="toggle:storage.sync.enabled"]';
const TEST = '[data-a="sync-test"]', TEST_OK = `${CONN} .form-status.ok`, TEST_BAD = `${CONN} .form-status.bad`, KEY_SAVED = `${CONN} .key-saved`;
const SECRET = '[data-field="storage.sync.secret"]', REPLACE = '[data-a="sync-secret-replace"]', KEY_SHOW = '[data-a="sync-key-show"]', KEY_USE = '[data-a="sync-key-use"]';
const KEY_SAVED_DESC = '[data-section="sync-key"] .desc:text("Saved. Key 0f1e2d3c")';
const FEATURES = '[data-section="features"]', KEYS_ROW = () => page.locator(`${STATUS} [data-a="go:keys"]`, { hasText: 'API keys' });
const MAC_STATUS = /Hold Right Option to dictate\. Hold Right Command to change selected text\./;
const STOP_SCREEN = /Stop the meeting's screen recording/;
const PYANNOTE_API = 'https://api.pyannote.ai/v1';
const STREAM_AGREEMENT = { provider: 'pyannote', host: 'api.pyannote.ai', mode: 'stream' }, BATCH_AGREEMENT = { ...STREAM_AGREEMENT, mode: 'batch' };
const NEMOTRON_SAVE = { target: 'diarization', provider: 'nemotron', endpoint: '', model: '', apiKey: '', consent: false };
const PYANNOTE_SAVE = { target: 'diarization', provider: 'pyannote', endpoint: PYANNOTE_API, model: 'precision-3', apiKey: 'pk-ok', consent: true };
const SAVES = ['settings_set', 'settings_save_provider'];
const LOCAL_STREAM = 'Transcription stays on this computer. Speaker labels stream call audio to pyannoteAI.';
const MISTRAL_STREAM = 'Transcription goes to Mistral. Speaker labels stream call audio to pyannoteAI.';
const MISTRAL_LOCAL = 'Transcription goes to Mistral. Speaker labels stay on this computer.';
const PENDING = 'Speaker labels follow the saved transcription. Save the meeting transcription above to apply its changes.';
const ZERO_CODE = `RKV1-${Array(11).fill('00000').join('-')}`;
const CONNECTION = { endpoint: 'https://example.upcloudobjects.com', region: 'europe-1', bucket: 'my-meetings', accessKeyId: 'example-access-key' };
const SPEAKER_TEXT = {
  off: 'Off during meetings. Diarize a finished meeting by hand in Rukoo Mail.', platform: 'Speaker labels work on Windows only in this version.',
  cpu: 'This processor lacks BMI2, which speaker labels need. Meetings label the whole call as one speaker.',
  runtime: 'The speaker label runtime is missing from this installation. Reinstall Rukoo Voice.',
  notPublished: "Speaker labels aren't available on macOS yet. Meetings label the whole call as one speaker.",
  runtimeFailed: "The speaker label runtime couldn't start. Voice tries again after a restart.", model: 'Download the speaker model to label speakers.',
  modelDamaged: 'The speaker model is damaged. Remove it and download it again.',
  key: 'Transcription and labels wait for a Mistral API key. Add it in API keys.',
  consent: 'Transcription and labels wait until you agree to stream meeting audio to Mistral.'
};
check('a switch saves at once and shows the new state', async () => { await en('theme=dark'); const row = page.locator(CHIME); eq(await attr(row, 'aria-checked'), 'false');
  await row.click(); eq(await attr(row, 'aria-checked'), 'true'); eq((await config()).dictation.readyChime, true); });
check('a key list greys out the other keys in use and saves the choice', async () => { await en('theme=dark'); await click(HOTKEY);
  eq(await disabled(radio('Right Ctrl')), true, 'the rewrite key is taken'); await radio('F13').click(); eq((await config()).dictation.hotkey, 'f13');
  await wait(`${HOTKEY} .value:text("F13")`); like(await text(STATUS), /Hold F13 to dictate/); });
check('a Mac key list shows Mac names and only the keys a Mac has', async () => { await en('platform=macos'); like(await text(STATUS), MAC_STATUS); await click(HOTKEY);
  same(await texts('.radio-row .rl'), ['Right Option', 'Right Command', 'Right Shift']); eq(await disabled(radio('Right Command')), true, 'the rewrite key is taken');
  await radio('Right Shift').click(); eq((await config()).dictation.hotkey, 'right shift'); });
check('a Mac stop key list has no F13 to F15 and still shows a stored one as the current choice', async () => {
  const stopKeys = async () => { await click(STOPKEY); return { labels: await texts('.radio-row .rl'), checked: await text('.radio-row[aria-checked="true"] .rl') }; };
  const mac = ['Off', 'Right Option', 'Right Command', 'Right Shift']; await en('platform=macos'); let list = await stopKeys(); same(list.labels, mac); eq(list.checked, 'Off');
  await esc(); await edit('config.meetings.stopKey', 'f13'); await wait(`${STOPKEY} .value:text("F13")`); list = await stopKeys(); same(list.labels, [...mac, 'F13']);
  eq(list.checked, 'F13'); await radio('Right Shift').click(); eq((await config()).meetings.stopKey, 'right shift'); list = await stopKeys();
  same(list.labels, mac, 'F13 goes once another key is chosen'); await esc(); await en(); list = await stopKeys();
  same(list.labels, ['Off', 'Right Alt', 'Right Ctrl', 'Right Shift', 'F13', 'F14', 'F15', 'Pause', 'Scroll Lock']); });
check('the rewrite key sits beside the dictation key and agrees with the Rewriting page', async () => {
  for (const [platform, before, after] of [['', 'Right Ctrl', 'F14'], ['platform=macos', 'Right Command', 'Right Shift']]) {
    await en(platform); const rows = page.locator('[data-section="dictation"] .row'); const rewrite = `[data-section="dictation"] ${REWRITE}`;
    like(await text(rows.nth(0)), /Dictation key/); like(await text(rows.nth(1)), new RegExp(`Rewrite key[\\s\\S]*${before}`), 'the second row of Dictation is the rewrite key');
    await click(rewrite); eq(await text('#dialog-title'), 'Rewrite key'); eq(await disabled(radio(platform ? 'Right Option' : 'Right Alt')), true, 'the dictation key is taken');
    await radio(after).click(); eq((await config()).dictation.rewriteHotkey, after.toLowerCase()); await wait(`${rewrite} .value:text("${after}")`);
    await click('[data-a="go:rewriting"]'); await wait(`${REWRITE} .value:text("${after}")`); await click(REWRITE); await radio('Off').click();
    await wait(`${REWRITE} .value:text("Off")`); await click(BACK); await wait(`${rewrite} .value:text("Off")`); } });
check('the Permissions group shows each macOS state and opens its pane', async () => { await en(); eq(await count('#group-permissions'), 0, 'no permission rows on Windows');
  await en('platform=macos'); const section = page.locator(PERMISSIONS);
  like(await text(section), /Microphone[\s\S]*System Audio Recording Only[\s\S]*Input Monitoring[\s\S]*Device Control and Data Access[\s\S]*Screen & System Audio Recording/,
    'the English rows use the macOS 27 pane names');
  const rows = section.locator('.row'); eq(await count(rows), 5); like(await text(rows.nth(0)), /Records your voice for dictation and meetings\.[\s\S]*On/, 'the microphone is on');
  like(await text(rows.nth(1)), /Unknown/, 'the system audio section has no preflight'); like(await text(rows.nth(2)), /Off/, 'Input Monitoring is off');
  like(await text(rows.nth(2)), /Rukoo Voice reads the dictation key without it/, 'the row says Voice does not need Input Monitoring');
  unlike(await text(rows.nth(2)), /switch on Input Monitoring/, 'and never asks for it'); like(await text(rows.nth(3)), /On/, 'device control and data access is on');
  like(await text(rows.nth(4)), /Not asked yet/, 'screen recording is not an error'); await rows.nth(3).locator('[data-a="permission:accessibility"]').click();
  ok(await anyCall(([command, args]) => command === 'settings_open_permission' && args.permission === 'accessibility'), 'the app opens the Device Control and Data Access pane');
  await en('platform=macos&permissions=denied');
  like(await text(PERMISSIONS), /switch on Device Control and Data Access; if Rukoo Voice is already switched on there, remove it with the minus button and add it again\./,
    'the English off note names the macOS 27 pane');
  await nl('platform=macos&permissions=denied'); const dutch = await text(PERMISSIONS); like(dutch, /Machtigingen[\s\S]*Microfoon[\s\S]*minknop en voeg het opnieuw toe/);
  like(dutch, /Microfoon[\s\S]*Alleen systeemaudio-opname[\s\S]*Invoer vastleggen[\s\S]*Apparaatbeheer en gegevenstoegang[\s\S]*Scherm- en systeemaudio-opname/,
    'the Dutch rows use the macOS 27 pane names');
});
check('Settings reads the permissions again when its window gains focus', async () => { await en('platform=macos&permissions=mixed');
  like(await text(page.locator(`${PERMISSIONS} .row`).nth(3)), /On/); const seq = (await mockState()).seq; await edit('permissions.accessibility', 'denied', QUIET);
  await inPage(() => window.dispatchEvent(new Event('focus')));
  await until(() => document.querySelector('[data-section="permissions"] .row:nth-child(4)').innerText.includes('remove it with the minus button'));
  eq((await mockState()).seq, seq, 'the app did not have to send a state'); });
check('Escape goes back one page, and the back button too', async () => { await en('page=dictionary'); eq(await text('h1'), 'Dictionary'); await esc();
  eq(await text('h1'), 'Rukoo Voice'); await click('[data-a="go:rukoo"]'); await click(BACK); eq(await text('h1'), 'Rukoo Voice'); });
check('text being typed survives the download progress redrawing its card', async () => { await en('page=transcription&scenario=fresh');
  await click('[data-a="model:orukeet:download"]'); const minutes = page.locator(field('local.idleMinutes')); await minutes.click(); await minutes.press(SELECT_ALL);
  for (const digit of ['4', '5']) { await type(digit); await pause(450); } eq(await value(minutes), '45'); eq(await focused(), 'local.idleMinutes'); });
check('changing the provider brings that provider\'s key and asks for consent again', async () => { await en(`page=${MT}&scenario=cloud`);
  const keyLine = () => text('[data-form="meetings"] .key-saved'); like(await keyLine(), /Uses your Mistral key/);
  eq(await count(field('meetings.apiKey')), 0, 'no key field: the key is on API keys'); const consent = page.locator(MCONSENT); eq(await checked(consent), false);
  await consent.check(); await pick('meetings.provider', 'google'); like(await keyLine(), /No Google key yet/, "Mistral's key isn't offered for Google");
  await pick('meetings.provider', 'openai'); like(await keyLine(), /Uses your OpenAI key/, "OpenAI's own key, from API keys");
  eq(await value(field('meetings.endpoint')), 'https://api.openai.com/v1/audio/transcriptions'); eq(await value(field('meetings.model')), '');
  eq(await checked(MCONSENT), false, 'consent was for another provider'); like(await text('.consent'), /api\.openai\.com/); await pick('meetings.provider', 'orukeet');
  eq(await count('.consent'), 0, 'Orukeet keeps the audio here'); eq((await config()).meetings.provider, 'mistral', 'nothing saved without Save'); });
check('consent is saved per provider and host, and the top page stops waiting', async () => { await en(`page=${MT}&scenario=cloud`); await tick(MCONSENT);
  await click(SAVE_MEETINGS); await wait('.form-status.ok'); same((await config()).meetings.consent, { provider: 'mistral', host: 'api.mistral.ai', mode: 'windows' });
  eq((await lastSave()).apiKey, null, 'the saved key is kept, never sent back'); await blurFill('meetings.endpoint', 'https://eu.api.mistral.ai/v1/audio/transcriptions');
  eq(await checked(MCONSENT), false, 'another host asks again'); await esc(); unlike(await text('[data-section="meetings"]'), /Waiting for your consent/); });
check('Save refuses a cloud provider without a model, with Ownkey\'s message', async () => { await en('page=transcription');
  // Mistral fills in the model Voice ships; OpenAI has none to fill in.
  await pick('transcription.provider', 'mistral'); eq(await value(field('transcription.model')), 'voxtral-mini-latest'); await pick('transcription.provider', 'openai');
  await click('[data-a="save:transcription"]'); like(await text('.form-status'), /Choose an audio endpoint and model before saving\./); });
check('a key entered once on API keys serves every feature on that provider', async () => { await en('page=keys&scenario=nokey'); eq(await text('h1'), 'API keys');
  // The provider dictation and rewriting wait for opens with its field.
  const input = page.locator(field('key.mistral')); eq(await count(input), 1); like(await text(FEATURES), /Dictation[\s\S]*Add an API key[\s\S]*Rewriting[\s\S]*Add an API key/);
  await click('[data-a="key-save:mistral"]'); like(await text('[data-form="key-mistral"] .form-status'), /Paste a key first/);
  await input.fill('sk-test-shared-1'); await input.press('Enter'); await wait('[data-a="key-remove:mistral"]');
  same((await calls()).filter(([, args]) => JSON.stringify(args).includes('sk-test-shared-1')), [['settings_save_key', { provider: 'mistral', key: 'sk-test-shared-1' }]],
    'the key goes out once, to settings_save_key');
  eq(await count(field('key.mistral')), 0, 'the field goes'); ok(!(await page.content()).includes('sk-test-shared-1'), 'the key is nowhere on the page');
  const { apiKeys, transcription, rewriting } = await config(); eq(apiKeys.mistral.saved, true); eq(transcription.keySaved && rewriting.keySaved, true);
  await until(() => !document.querySelector('[data-section="features"]').innerText.includes('Add an API key'));
  // The form says where the key is, and has no field of its own.
  await click('[data-a="go:transcription"]'); like(await text('[data-form="transcription"] .key-saved'), /Uses your Mistral key/);
  eq(await count(field('transcription.apiKey')), 0); await click('[data-a="save:transcription"]'); await wait('.form-status.ok');
  eq((await lastSave()).apiKey, null, 'the form never sends the key'); });
check('a form without its key links to API keys, and the top page says what waits', async () => { await en('scenario=nokey');
  like(await text(KEYS_ROW()), /API keys[\s\S]*Add a key for dictation and rewriting/); like(await text('[data-section="dictation"]'), /Waiting for a Mistral key/);
  // The Dictation status row, which says "Add an API key", opens API keys too.
  eq(await attr(page.locator(`${STATUS} .row`).first(), 'data-a'), 'go:keys'); await en('page=transcription&scenario=nokey');
  like(await text('[data-form="transcription"] .key-saved'), /No Mistral key yet/); await click('[data-form="transcription"] [data-a="go:keys"]'); eq(await text('h1'), 'API keys');
  await esc(); eq(await text('h1'), 'Transcription'); await nl('page=transcription&scenario=nokey');
  like(await text('[data-form="transcription"] .key-saved'), /Nog geen sleutel van Mistral/, 'in Dutch too'); });
check('on a fresh install, saving a Mistral key makes dictation work in the same step', async () => { await en('page=keys&scenario=fresh');
  // Orukeet isn't downloaded and there's no key: nothing to offer yet. Rewriting waits for Mistral, whose field is open with the offer, ticked, to use
  // Mistral for dictation too.
  eq(await count('[data-a^="key-use:"]'), 0); eq(await checked('[data-also="mistral"]'), true);
  like(await text('[data-form="key-mistral"]'), /Use Mistral for dictation too[\s\S]*voxtral-mini-latest/); await fill(field('key.mistral'), 'sk-test-fix');
  await click('[data-a="key-save:mistral"]'); await until(() => window.__settingsMockState().dictation.status === 'ready');
  const save = (await calls()).filter(([command]) => command === 'settings_save_provider').pop()[1].save;
  same([save.target, save.provider, save.model, save.apiKey], ['transcription', 'mistral', 'voxtral-mini-latest', null]);
  // Meeting audio goes nowhere without consent (decision 10): the disclosure comes first.
  const saves = async () => (await calls()).filter(([command]) => command === 'settings_save_provider').length, before = await saves();
  await click('[data-a="key-use:meetings:mistral"]'); await wait('.dialog .facts'); like(await dialogText(), /api\.mistral\.ai/); await esc();
  eq(await saves(), before, 'Cancel sends nothing'); eq((await config()).meetings.provider, 'orukeet'); await click('[data-a="key-use:meetings:mistral"]'); await click(PRIMARY);
  await until(() => !document.querySelector('[data-a="key-use:meetings:mistral"]')); const { meetings } = await config();
  same([meetings.provider, meetings.consent], ['mistral', { provider: 'mistral', host: 'api.mistral.ai', mode: 'windows' }]); });
check('the offer can be cleared, and the feature row offers the key later', async () => { await en('page=keys&scenario=fresh');
  await page.locator('[data-also="mistral"]').uncheck(); await fill(field('key.mistral'), 'sk-test-no-offer'); await click('[data-a="key-save:mistral"]');
  await wait('[data-a="key-use:transcription:mistral"]'); ok(!(await anyCall(([command]) => command === 'settings_save_provider')), 'dictation stays on Orukeet');
  eq((await config()).transcription.provider, 'orukeet'); await click('[data-a="key-use:transcription:mistral"]');
  await until(() => window.__settingsMockState().config.transcription.provider === 'mistral'); await en('page=keys&scenario=nokey');
  eq(await count('[data-also]'), 0, 'dictation on Mistral needs no offer'); });
check('an established profile never gets the ticked dictation offer', async () => { await en('page=keys');
  // Orukeet was installed and a Mistral key saved; then the model went away.
  await inPage(() => window.__settingsMockEdit((s) => {
    Object.assign(s.models.orukeet, { stage: 'missing', location: null, path: null, active: null }); s.dictation.status = 'modelMissing'; }));
  await wait('[data-a="key-use:transcription:mistral"]'); await click('[data-a="key-edit:mistral"]'); eq(await count('[data-also]'), 0, 'no offer when replacing a key');
  await fill(field('key.mistral'), 'sk-test-replace'); await click('[data-a="key-save:mistral"]'); await wait('[data-a="key-remove:mistral"]'); await pause(200);
  ok(!(await anyCall(([command]) => command === 'settings_save_provider')), "dictation isn't switched"); eq((await config()).transcription.provider, 'orukeet');
  eq(await count('[data-a="key-use:transcription:mistral"]'), 1, 'the explicit button stays'); });
check('the offer is checked again before it switches dictation', async () => { await en('page=keys&scenario=fresh'); eq(await checked('[data-also="mistral"]'), true);
  await inPage(() => (window.__settingsMockSlow.settings_save_key = 400)); await fill(field('key.mistral'), 'sk-test-recheck'); await click('[data-a="key-save:mistral"]');
  // Orukeet's download finishes while the key saves: dictation works on its own now.
  await inPage(() => window.__settingsMockEdit((s) => {
    Object.assign(s.models.orukeet, { stage: 'installed', location: 'voice', active: 'unloaded' }); s.dictation.status = 'ready'; }));
  await wait('[data-a="key-remove:mistral"]'); await pause(200); ok(!(await anyCall(([command]) => command === 'settings_save_provider'))); });
check('a missing key for a proxy leads to the feature\'s form, not API keys', async () => { await en('scenario=proxy');
  const status = page.locator(`${STATUS} .row`).first(); eq(await attr(status, 'data-a'), 'go:transcription'); unlike(await text(KEYS_ROW()), /dictation/);
  await status.click(); eq(await text('h1'), 'Transcription'); eq(await count(field('transcription.apiKey')), 1);
  like(await text('[data-form="transcription"]'), /This isn't Mistral's own server/); await en('scenario=proxy&page=keys');
  like(await text('[data-section="used"]'), /Mistral\s*Used for rewriting\./); });
check('a provider\'s key never goes to another server', async () => {
  // Rewriting on Ollama at this computer, with its own key, and an Ollama cloud key on API keys.
  await en('page=keys&scenario=ollama'); like(await text('[data-section="other"]'), /Ollama\s*Not used yet/); await click('[data-a="go:rewriting"]');
  // The form keeps the local server's key as its own, with Replace and Remove. At ollama.com the cloud key applies.
  const form = '[data-form="rewriting"]'; eq(await count(`${form} [data-a="replace-key:rewriting"]`), 1); unlike(await text(form), /Uses your Ollama key/);
  await blurFill('rewriting.endpoint', 'https://ollama.com/api/chat'); like(await text(`${form} .key-saved`), /Uses your Ollama key/);
  // A proxy gets a key field of its own, and OpenAI's key isn't kept for it.
  await en('page=transcription&scenario=cloud'); await blurFill('transcription.endpoint', 'https://proxy.example.com/v1/audio/transcriptions');
  eq(await count(field('transcription.apiKey')), 1, 'the proxy gets a key field of its own'); like(await text('[data-form="transcription"]'), /This isn't OpenAI's own server/);
  await click('[data-a="save:transcription"]'); await wait('.form-status.ok'); eq((await lastSave()).apiKey, '', "OpenAI's key isn't kept for the proxy");
  eq((await config()).transcription.keySaved, false); });
check('saving or removing a key on API keys leaves an own key alone', async () => { await en('page=keys&scenario=ownkey'); await click('[data-a="key-edit:mistral"]');
  await fill(field('key.mistral'), 'sk-test-new'); await click('[data-a="key-save:mistral"]'); await wait('[data-a="key-remove:mistral"]');
  let { transcription, rewriting, meetings } = await config(); same([rewriting.ownKey, meetings.ownKey], [true, true]); eq(await count('.key-own'), 2);
  like(await text(page.locator('.key-own').first()), /Saving or removing the key above doesn't change it/);
  // The dialog names only the feature that sends this key.
  await click('[data-a="key-remove:mistral"]'); const shown = await dialogText(); like(shown, /for dictation until you add a key again\./);
  like(shown, /Own keys stay as they are: rewriting and meeting transcription\./); await click(PRIMARY);
  await until(() => !window.__settingsMockState().config.apiKeys.mistral.saved); ({ transcription, rewriting, meetings } = await config());
  same([transcription.keySaved, rewriting.keySaved, meetings.keySaved], [false, true, true]); });
check('a key an older Voice removed stays removed until the feature is switched back', async () => { await en('page=keys&scenario=cleared');
  like(await text('.key-own'), /Rewriting doesn't use the Mistral key/); await click('[data-a="key-edit:mistral"]'); await fill(field('key.mistral'), 'sk-test-again');
  await click('[data-a="key-save:mistral"]'); await wait('[data-a="key-remove:mistral"]'); eq((await config()).rewriting.keySaved, false, "a new key doesn't bring it back");
  await click('[data-a="go:rewriting"]'); like(await text('[data-form="rewriting"] .key-saved'), /Doesn't use your Mistral key/);
  await click('[data-form="rewriting"] [data-a="remove-key:rewriting"]'); await until(() => window.__settingsMockState().config.rewriting.keySaved);
  ok(await anyCall(([command, args]) => command === 'settings_remove_key' && args.target === 'rewriting')); });
check('the app can move an open Settings window to API keys', async () => { const openPage = (name) => inPage((name) => window.__settingsMockOpenPage(name), name);
  await en('page=transcription'); await openPage('keys'); await wait('h1:text("API keys")'); await esc();
  eq(await text('h1'), 'Transcription', 'Back returns to where the user was');
  // A group goes to the top page; an unknown page changes nothing.
  await openPage('nonsense'); eq(await text('h1'), 'Transcription'); await openPage('meetings'); await wait('h1:text("Rukoo Voice")');
  // With an unsaved diarization change, the move asks once and stops when the user keeps editing.
  await diarized(MT, 'orukeet', 'pyannote-nokey'); await fill(field('diarization.apiKey'), 'pk-unsaved'); await openPage('meetings'); await wait('.scrim .dialog');
  eq(await count('.scrim .dialog'), 1); await click('.scrim .dialog button:has-text("Keep editing")'); await gone('.scrim'); eq(await text('h1'), 'Meeting transcription'); });
check('switching from a proxy endpoint to the provider host clears the proxy draft key before Refresh', async () => { await en('page=transcription');
  await pick('transcription.provider', 'openai'); await blurFill('transcription.endpoint', 'https://proxy-a.example/v1/audio/transcriptions');
  await fill(field('transcription.apiKey'), 'sk-proxy-a'); await blurFill('transcription.endpoint', 'https://proxy-b.example/v1/audio/transcriptions');
  eq(await value(field('transcription.apiKey')), '', 'another server empties the visible key'); await fill(field('transcription.apiKey'), 'sk-proxy-secret');
  await blurFill('transcription.endpoint', 'https://api.openai.com/v1/audio/transcriptions'); await click('[data-a="refresh:transcription"]');
  await until(() => window.__settingsMockCalls.some(([command]) => command === 'settings_list_models'));
  const { request } = (await calls()).find(([command]) => command === 'settings_list_models')[1];
  eq(request.endpoint, 'https://api.openai.com/v1/audio/transcriptions'); eq(request.apiKey, null, "the proxy's key never goes to OpenAI"); });
check('a Mistral realtime proxy without a key directs Speaker labels to Meeting transcription', async () => { await en(`page=${MT}&speakers=mistral`);
  await blurFill('meetings.endpoint', 'https://proxy.example/v1/audio/transcriptions'); await tick(MCONSENT); await click(SAVE_MEETINGS); await wait('.form-status.ok');
  await click(BACK); await wait('h1:text("Rukoo Voice")'); await click(SPEAKERS_ROW); await wait('h1:text("Speaker labels")'); const body = await text('.page-inner');
  like(body, /Add it in Meeting transcription\./); unlike(body, /Add it in API keys\./); });
check('removing a key a feature uses asks first, and removes it for every feature', async () => { await en('page=keys'); await click('[data-a="key-remove:mistral"]');
  like(await dialogText(), /Remove the Mistral key\?[\s\S]*rewriting/); await esc(); ok(!(await anyCall(([command]) => command === 'settings_remove_key')));
  await click('[data-a="key-remove:mistral"]'); await click(PRIMARY); await wait(field('key.mistral'));
  ok(await anyCall(([command, args]) => command === 'settings_remove_key' && args.target === 'mistral')); eq((await config()).rewriting.keySaved, false);
  // A provider no feature uses goes without asking.
  await click('[data-a="key-edit:openai"]'); await fill(field('key.openai'), 'sk-test-openai'); await click('[data-a="key-save:openai"]');
  await wait('[data-a="key-remove:openai"]'); await click('[data-a="key-remove:openai"]'); await wait('[data-a="key-edit:openai"]'); eq(await count('.dialog'), 0); });
check('the API keys page has one filled Save, on the field opened last', async () => { await en('page=keys&scenario=fresh'); const primary = page.locator('.btn.primary');
  // Rewriting waits for Mistral, so its field is open by itself.
  eq(await count(primary), 1); eq(await attr(primary, 'data-a'), 'key-save:mistral'); await click('[data-a="key-edit:openai"]'); eq(await count(primary), 1);
  eq(await attr(primary, 'data-a'), 'key-save:openai'); await click('[data-a="key-cancel:openai"]'); eq(await attr(primary, 'data-a'), 'key-save:mistral'); });
check('a feature with another key from before can switch to the one key', async () => { await en('page=keys&scenario=ownkey'); eq(await count('.key-own'), 2);
  like(await text(page.locator('.key-own').first()), /Rewriting still uses another Mistral key from before/); await click('.key-own [data-a="remove-key:meetings"]');
  await until(() => document.querySelectorAll('.key-own').length === 1); ok(await anyCall(([command, args]) => command === 'settings_remove_key' && args.target === 'meetings'));
  await click('[data-a="go:rewriting"]'); like(await text('[data-form="rewriting"] .key-saved'), /Uses another Mistral key from before/); });
check('a custom server keeps its key in its own form', async () => { await en('page=transcription'); await pick('transcription.provider', 'custom');
  await fill(field('transcription.apiKey'), 'server-key'); await fill(field('transcription.model'), 'whisper'); await click('[data-a="save:transcription"]');
  await wait('.form-status.ok'); eq((await lastSave()).apiKey, 'server-key'); });
check('a model list that arrives after the endpoint changed is dropped', async () => { await en('page=rewriting'); await click('[data-a="refresh:rewriting"]');
  await fill(field('rewriting.endpoint'), 'http://localhost:9999/v1/chat/completions'); await pause(1000); eq(await count('[data-form="rewriting"] .field-help'), 0);
  eq(await count('#models-rewriting option'), 0); });
check('the dictionary follows Ownkey\'s rules', async () => { await en('page=dictionary'); await fill(field('dict.word'), '  rukoo  ');
  await page.press(field('dict.word'), 'Enter');
  same((await config()).dictionary.vocabulary.filter((w) => w.toLowerCase() === 'rukoo'), ['rukoo'], 'replaced case-insensitively, not duplicated');
  await click('[data-a="dict-mode"]'); await fill(field('dict.from'), 'Same'); await fill(field('dict.to'), 'Same'); await click('[data-a="dict-add"]');
  like(await text('[role="alert"]'), /The two spellings are identical\./); await click('[data-a^="dict-remove:fix:rocco"]');
  eq((await config()).dictionary.corrections.some((c) => c.from === 'rocco'), false); });
check('a model in Ownkey\'s folder offers no Remove download', async () => { await en('page=transcription'); eq(await count('[data-a="model:orukeet:remove"]'), 0);
  like(await text('.model-card'), /Shared with Ownkey\. Remove it in Ownkey\./); });
check('Storage opens the recordings folder and offers no Browse that 0.1 would refuse', async () => { await en('page=storage'); eq(await count('[data-a="open:recordings"]'), 1);
  eq(await count('[data-a="folder:recordings"]'), 0); eq(await refusal('settings_choose_folder', { purpose: 'recordings' }), 'invalid_value'); });
check('a Settings state that isn\'t newer than the shown one is dropped', async () => { await en('theme=dark'); const row = page.locator(CHIME);
  eq(await attr(row, 'aria-checked'), 'false'); const stale = await mockState(); stale.config.dictation.readyChime = true;
  await inPage((next) => window.__settingsMockSend(next), stale); await pause(150); eq(await attr(row, 'aria-checked'), 'false', 'same seq: built before the shown state');
  await inPage((next) => window.__settingsMockSend({ ...next, seq: next.seq + 1 }), stale); await wait(`${CHIME}[aria-checked="true"]`); });
check('a change whose event arrives before the first settings_state answer stays on screen', async () => { await en('theme=dark&eventFirst=1'); await pause(300);
  eq((await config()).dictation.readyChime, true); eq(await attr(CHIME, 'aria-checked'), 'true', 'the older answer came back'); });
check('a development copy can\'t import or start at login', async () => { await en('scenario=dev'); eq(await disabled('[data-a="toggle:dictation.startAtLogin"]'), true);
  await click('[data-a="go:import"]'); eq(await disabled('[data-a="import"]'), true); like(await text('.page-actions'), /--import-ownkey <copy>/); });
check('a development copy starts on F13 and F14 on Windows and on the installed keys on a Mac', async () => { await en('scenario=dev');
  like(await text(STATUS), /Hold F13 to dictate/); await click(HOTKEY); like(await text('body'), /Development copies start with F13 and F14/);
  await en('scenario=dev&platform=macos'); like(await text(STATUS), MAC_STATUS); await click(HOTKEY); unlike(await text('body'), /Development copies start with F13/); });
check('Screen recording shows for a Voice that has it, and saves the choice', async () => { await en(); eq(await count(SCREEN), 0, 'no screen feature, no row');
  await en('page=storage'); unlike(await text('.page'), /drops the video first/); await en('features=screen'); const row = page.locator('.row', { has: page.locator(SCREEN) });
  like(await text(row), /Screen recording/); eq(await count(row.locator('.note')), 0, 'this computer records everything'); await click('[data-a="seg:meetings.screen:video"]');
  eq((await config()).meetings.screen, 'video'); await wait('[data-a="seg:meetings.screen:video"][aria-selected="true"]'); await en('page=storage&features=screen');
  like(await text('.page'), /When the disk fills up, Voice drops the video first, then the frames, and never the audio\./); });
check('Screen recording says what this computer can\'t record, and is off where Windows can\'t capture', async () => { await en('noEncoder=1&noOcr=1');
  const notes = page.locator('.row .note');
  same(await texts(notes), ['This computer has no hardware video encoder, so Video records frames only.',
    'Windows has no text recognition language installed, so frames are saved without their text.']);
  await nl('noEncoder=1&noOcr=1');
  same(await texts(notes), ['Deze computer heeft geen hardware-video-encoder, dus Video neemt alleen beelden op.',
    'Windows heeft geen taal voor tekstherkenning, dus beelden worden zonder tekst bewaard.']);
  await en('screenUnavailable=1'); same(await texts(notes), ['Screen recording needs Windows 10 version 2004 or later.']);
  const frames = page.locator('[data-a="seg:meetings.screen:frames"]'); eq(await disabled(frames), true); await frames.click({ force: true });
  eq((await config()).meetings.screen, 'off', 'a disabled choice saves nothing'); });
check('the Speaker labels row shows only with the feature, and says why labels are off', async () => { await en('page=meetings');
  eq(await count(SPEAKERS_ROW), 0, 'no speakers feature, no row'); await en('page=meetings&speakers=ready'); like(await text(SPEAKERS_ROW), /Speaker labels\s+Nemotron/);
  await en('page=meetings&speakers=cpu'); const row = await text(SPEAKERS_ROW); like(row, /Unavailable/); ok(row.includes(SPEAKER_TEXT.cpu), row);
  await en('page=meetings&speakers=off'); like(await text(SPEAKERS_ROW), /Speaker labels\s+Manual · Nemotron/); await en('page=meetings&speakers=model');
  await edit('config.meetings.liveSpeakers', false); await wait(`${SPEAKERS_ROW} .value:text-is("Off")`); });
check('the Speaker labels row names who labels, and Manual when the switch is off', async () => {
  const labelling = [['meetingModel=realtime&diarization=nemotron', 'Mistral Realtime', 'Mistral Realtime'], ['meetingModel=batch&diarization=nemotron', 'Nemotron', 'Nemotron'],
    ['meetingModel=batch&diarization=pyannote', 'pyannoteAI', 'pyannoteAI'], ['meetingModel=orukeet&diarization=pyannote-nokey', 'Unavailable', 'Niet beschikbaar']];
  const manual = [['pyannote', 'Manual · pyannoteAI', 'Handmatig · pyannoteAI'], ['nemotron', 'Manual · Nemotron', 'Handmatig · Nemotron']];
  for (const [query, english, dutch] of labelling)
    for (const [lang, label] of [['en', english], ['nl', dutch]]) { await go(lang, `page=meetings&${query}`); eq(await text(`${SPEAKERS_ROW} .value`), label, query); }
  for (const [diarization, english, dutch] of manual)
    for (const [lang, label] of [['en', english], ['nl', dutch]]) {
      await diarized('meetings', 'batch', diarization, lang); await click(SPEAKERS_ROW); await click(LIVE); await click(BACK);
      await wait(`${SPEAKERS_ROW} .value:text-is("${label}")`); } });
check('a Voice with screen recording and speaker labels shows both rows, each from its own feature', async () => {
  const rows = async () => ({ screen: await count(SCREEN), speakers: await count(SPEAKERS_ROW) }); await en('page=meetings&features=screen,speakers');
  same(await rows(), { screen: 3, speakers: 1 }); like(await text(SPEAKERS_ROW), /Speaker labels/); await en('page=meetings&features=screen');
  same(await rows(), { screen: 3, speakers: 0 }, 'screen alone'); await en('page=meetings&features=speakers'); same(await rows(), { screen: 0, speakers: 1 }, 'speakers alone'); });
check('every reason labels are off shows its text on the Speaker labels page', async () => {
  for (const [reason, reasonText] of Object.entries(SPEAKER_TEXT)) {
    await en(`page=speakers&speakers=${reason}`); const status = await text(['key', 'consent'].includes(reason) ? DIAR : CARD_STATUS);
    ok(status.includes(reasonText), `${reason}: ${status}`); like(status, reason === 'off' ? /\bManual\b/ : /Unavailable/, reason); }
  await en('page=speakers&speakers=ready'); like(await text('.diarization-status'), /Ready\. New meetings label each voice on the call\.[\s\S]*On/);
  eq(await value(PROVIDER), 'nemotron'); });
check('a platform that cannot run the model is not offered its download', async () => { const card = page.locator(CARD);
  for (const [scenario, downloadable] of [['notPublished', false], ['model', true]])
    for (const saved of ['nemotron', 'pyannote']) {
      await en(`page=speakers&speakers=${scenario}&diarization=${saved}`);
      if (saved === 'pyannote') { await pick('diarization.provider', 'nemotron'); await wait(`${CARD} :text("Not saved")`); }
      eq(await count(card.locator('[data-a="model:nemotron:download"]')), Number(downloadable)); if (downloadable) continue;
      unlike(await text(card), /Model files|107 MB download/); eq(await count(card.locator('[data-a="model:nemotron:remove"]')), 0); eq(await count(card.locator(TOGGLE_LIVE)), 1);
      if (saved === 'nemotron') like(await text(card.locator('.diarization-status')), /aren't available on macOS yet/); } });
check('a Mac mock shows Mac folders and no Ownkey', async () => { await en('page=speakers&speakers=ready'); const windows = await text(CARD);
  like(windows, /C:\\Users\\you\\AppData\\Local\\Ownkey\\models\\nemotron-3-diarization/); like(windows, /Shared with Ownkey\. Remove it in Ownkey\./);
  await en('page=speakers&speakers=ready&platform=macos'); const mac = await text(CARD);
  like(mac, /\/Users\/you\/Library\/Application Support\/Rukoo Voice\/models\/nemotron-3-diarization/); unlike(mac, /Ownkey/); like(mac, /Remove download/);
  await en('page=storage&platform=macos'); unlike(await text('body'), /Ownkey/); });
check('speaker GPU acceleration saves by keyboard, notes CPU-only runtime, and hides where unsupported', async () => {
  for (const [lang, label, cpuNote] of [['en', 'GPU acceleration', /CPU runtime only/], ['nl', 'GPU-versnelling', /alleen de CPU-runtime/]]) {
    await go(lang, 'page=speakers&speakers=ready'); const checkbox = page.getByRole('checkbox', { name: label, exact: true }); eq(await checked(checkbox), false);
    eq(await count(GPU_NOTE), 0); await checkbox.press('Space'); eq((await config()).meetings.speakersGpu, true); eq(await checked(checkbox), true);
    like(await text(GPU_NOTE), cpuNote); }
  for (const reason of ['notPublished', 'platform', 'cpu']) { await en(`page=speakers&speakers=${reason}`); eq(await count(GPU), 0, reason); }
  await en('page=speakers&speakers=cpu'); await click(TOGGLE_LIVE); await wait('.diarization-status :text("This processor lacks BMI2, which Nemotron needs.")');
  eq(await count(GPU), 0); });
check('the switch stays usable without the model and applies to new meetings', async () => { await en('page=speakers&speakers=model'); const toggle = page.locator(TOGGLE_LIVE);
  eq(await disabled(toggle), false); like(await text(toggle), /Applies to meetings you start from now on\./); await toggle.click();
  eq((await config()).meetings.liveSpeakers, false); await wait('.diarization-status :text("Download the speaker model to label speakers.")');
  eq(await text('.diarization-status .status'), 'Off'); await toggle.click(); await click('[data-a="model:nemotron:download"]');
  await wait('.diarization-status :text("Ready. New meetings label each voice on the call.")', { timeout: 10000 }); eq((await mockState()).models.nemotron.removable, true);
  eq(await text(`${CARD} .model-status`), 'Installed'); });
check('Error details shows why the runtime failed or the model is damaged', async () => { await en('page=speakers&speakers=runtimeFailed'); await click(DETAILS);
  like(await dialogText(), /couldn't start/); like(await text('.dialog .detail'), /nemo_speech_asr_c\.dll/); await esc(); await en('page=speakers&speakers=modelDamaged');
  await click(DETAILS); like(await text('.dialog .detail'), /Checksum mismatch/); await esc(); await en('page=speakers&speakers=runtime'); eq(await count(DETAILS), 0); });
check('Mistral labels a streamed meeting, and a stopped meeting is called out', async () => { await en('page=speakers&speakers=mistral');
  like(await text(DIAR), /Built-in speaker diarization[\s\S]*Mistral Realtime tells the voices on the call apart[\s\S]*\bOn\b/); await click(GO_MT);
  eq(await text('h1'), 'Meeting transcription'); await en('page=speakers&speakers=stopped');
  like(await text(CARD), /Speaker labels stopped for the current meeting\. Recording and transcription go on\./); });
check('removing the Mistral key turns Mistral labels off and points to API keys', async () => { await en('page=speakers&speakers=mistral');
  like(await text(`${DIAR} .diarization-callout`), /\bOn\b/); await click(GO_MT);
  // The form's key line leads to the one place the key is.
  await click('[data-form="meetings"] [data-a="go:keys"]'); await click('[data-a="key-remove:mistral"]'); await click(PRIMARY); await wait(field('key.mistral'));
  const state = await mockState(); eq(state.config.meetings.keySaved, false); eq(state.config.meetings.consent?.mode, 'stream', 'the agreement stays');
  eq(state.speakers.reason, 'key'); await click(BACK); like(await text('[data-form="meetings"] .key-saved'), /No Mistral key yet/); await click(BACK);
  const status = await text(DIAR); ok(status.includes(SPEAKER_TEXT.key), status); like(status, /Unavailable/); await click(BACK); const row = await text(SPEAKERS_ROW);
  ok(row.includes(SPEAKER_TEXT.key), row); });
check('Meeting transcription says whether the meeting model labels speakers itself', async () => { await en(`page=${MT}`);
  eq(await count(DIAR), 0, 'no speakers feature, no section'); await diarized(MT, 'realtime', 'nemotron');
  same(await page.locator('section').evaluateAll((nodes) => nodes.map((node) => node.dataset.section)), ['intro', 'form', 'diarization', 'diarization-provider'],
    'speaker diarization comes right after the form');
  like(await text(DIAR), /Speaker diarization[\s\S]*Built-in speaker diarization[\s\S]*Identify speakers during meetings/); eq(await count(`${DIAR} ${TOGGLE_LIVE}`), 1);
  like(await text(CARD), /Post-meeting diarization[\s\S]*never runs by itself[\s\S]*Diarization provider/); eq(await count(LIVE), 0, 'one live switch');
  like(await text('.diarization-status'), /Ready to diarize finished meetings/);
  const helps = [['batch', /^Identify speakers during meetings\s+Labels the voices while a meeting records\. Applies to meetings you start from now on\.$/],
    ['orukeet', /Nemotron labels the voices on this computer while a meeting records\./]];
  for (const [model, help] of helps) {
    await diarized(MT, model, 'nemotron'); like(await text(DIAR), /No built-in speaker diarization[\s\S]*doesn't tell voices apart/, model);
    unlike(await text(CARD), /Post-meeting diarization/, model); like((await text(LIVE)).trim(), help, model); like(await text(CARD), /Nemotron \(on this computer\)/); } });
check('each local promise covers its own operation, and the audio route shows at the choice', async () => {
  for (const name of [MT, 'speakers']) { await diarized(name, 'orukeet', 'pyannote'); eq(await text(ROUTE), LOCAL_STREAM, name); } await diarized(MT, 'orukeet', 'pyannote');
  const intro = await text('[data-section="intro"]'); like(intro, /Orukeet transcribes meetings on this computer\./); unlike(intro, /keeps the audio/); await click(LIVE);
  await wait(`${CARD} .route:has-text("Manual speaker labeling uploads the chosen track to pyannoteAI.")`);
  eq(await text(ROUTE), 'Transcription stays on this computer. Manual speaker labeling uploads the chosen track to pyannoteAI.'); await diarized(MT, 'batch', 'nemotron');
  eq(await text(ROUTE), MISTRAL_LOCAL); const help = await text(page.locator(`${CARD} .field-help`).first()); like(help, /^Nemotron identifies speakers on this computer\./);
  unlike(help, /never leaves this computer/); await diarized(MT, 'realtime', 'pyannote');
  eq(await text(ROUTE), 'Transcription and live speaker labels go to Mistral. Manual speaker labeling uploads the chosen track to pyannoteAI.');
  await diarized(MT, 'orukeet', 'nemotron'); eq(await count(ROUTE), 0); await pick('diarization.provider', 'pyannote'); eq(await text(ROUTE), LOCAL_STREAM);
  await diarized('speakers', 'orukeet', 'pyannote', 'nl');
  eq(await text(ROUTE), 'De transcriptie blijft op deze computer. Voor sprekerlabels gaat de gespreksaudio als stream naar pyannoteAI.');
  await diarized(MT, 'batch', 'nemotron', 'nl'); eq(await text(ROUTE), 'De transcriptie gaat naar Mistral. Sprekerlabels blijven op deze computer.');
  like(await text('[data-section="intro"]'), /Orukeet transcribeert vergaderingen op deze computer\./);
  like(await text(page.locator(`${CARD} .field-help`).first()), /^Nemotron herkent sprekers op deze computer\./); });
check('the line under Model follows the model while it is typed; speaker diarization keeps to the saved transcription', async () => { await diarized(MT, 'batch', 'nemotron');
  const model = page.locator(field('meetings.model')); const callout = () => text(`${DIAR} .diarization-callout`);
  const pending = /Speaker labels follow the saved transcription\. Save the meeting transcription above to apply its changes\./; const line = page.locator(BUILTIN);
  eq(await text(line), 'No built-in speaker diarization');
  eq(await inPage(() => document.querySelector('[data-field="meetings.model"]').closest('label').nextElementSibling?.classList.contains('builtin-line')), true,
    'the line follows the Model field directly');
  unlike(await callout(), pending); await model.click(); await model.press(SELECT_ALL); await type('voxtral-mini-transcribe-realtime-3');
  await wait(`${BUILTIN}[data-built-in="true"]`); eq(await text(line), 'Built-in speaker diarization'); eq(await focused(), 'meetings.model', 'typing goes on in the field');
  eq(await value(model), 'voxtral-mini-transcribe-realtime-3');
  like(await callout(), /^No built-in speaker diarization\s+The saved transcription model doesn't tell voices apart\./); like(await callout(), pending);
  eq(await count(`${DIAR} ${TOGGLE_LIVE}`), 0, 'no built-in switch before Save'); eq(await count(LIVE), 1, "the saved provider's switch stays");
  eq((await config()).meetings.model, 'voxtral-mini-latest', 'nothing saved'); await key('Backspace'); await key('Backspace'); await type('x');
  eq(await text(line), 'Built-in speaker diarization', 'still the realtime prefix'); await model.fill('voxtral-mini-latest'); await wait(`${BUILTIN}[data-built-in="false"]`);
  unlike(await callout(), pending); like(await callout(), /This transcription model doesn't tell voices apart\./); await pick('meetings.provider', 'orukeet');
  await wait(`${DIAR} .note:has-text("Speaker labels follow the saved transcription.")`); eq(await count(line), 0, 'Orukeet has no Model field');
  eq(await text(ROUTE), MISTRAL_LOCAL); await pick('meetings.provider', 'mistral'); await fill(field('meetings.model'), 'voxtral-mini-transcribe-realtime-3');
  like(await callout(), /^No built-in speaker diarization[\s\S]*Speaker labels follow the saved transcription/); await tick(MCONSENT); await click(SAVE_MEETINGS);
  await wait(MEETINGS_OK); eq((await mockState()).speakers.builtIn, true); await wait(`${DIAR} ${TOGGLE_LIVE}`); like(await callout(), /^Built-in speaker diarization/);
  unlike(await text(DIAR), pending); await diarized(MT, 'batch', 'nemotron', 'nl'); await fill(field('meetings.model'), 'voxtral-mini-transcribe-realtime-3');
  await wait(`${BUILTIN}[data-built-in="true"]`); eq(await text(BUILTIN), 'Ingebouwde sprekerherkenning');
  like(await callout(),
    /^Geen ingebouwde sprekerherkenning[\s\S]*Sprekerlabels volgen de opgeslagen transcriptie\. Sla de vergadertranscriptie hierboven op om de wijzigingen toe te passen\./);
});
check('the diarization provider switches between Nemotron and pyannoteAI, saved with Save', async () => { await diarized(MT, 'batch', 'nemotron'); const card = page.locator(CARD);
  const status = card.locator('.diarization-status'); eq(await count(card.locator(GPU)), 1);
  eq(await count(card.locator('[data-a="save:diarization"]')), 0, 'nothing to save for the saved Nemotron'); await pick('diarization.provider', 'pyannote');
  eq(await count(card.locator(GPU)), 0, "Nemotron's settings go"); eq(await value(field('diarization.apiKey')), ''); eq(await value(field('diarization.endpoint')), PYANNOTE_API);
  eq(await value(field('diarization.model')), 'precision-3');
  like(await text(card.locator(field('diarization.model'))), /Precision-3 \(recommended\)[\s\S]*Precision-2[\s\S]*Community-1/); like(await text(card), /Live-1 model/);
  like(await text(status), /Save to use pyannoteAI and identify speakers during meetings\.[\s\S]*Not saved/); eq(await text(card.locator('.route')), MISTRAL_STREAM);
  const liveHelp = await text(card.locator(TOGGLE_LIVE)); like(liveHelp, /Labels the voices while a meeting records\. Applies to meetings you start from now on\./);
  unlike(liveHelp, /pyannoteAI/, 'the destination shows once, in the route'); eq((await config()).meetings.diarizationProvider, 'nemotron', 'nothing saved yet');
  await pick('diarization.provider', 'nemotron'); eq(await count(card.locator(GPU)), 1); unlike(await text(card), /Not saved/); await pick('diarization.provider', 'pyannote');
  await fill(field('diarization.apiKey'), 'pk-ok'); await tick(DCONSENT); same(await saveDiarization(), { ...PYANNOTE_SAVE, liveSpeakers: null }); let state = await mockState();
  eq(state.config.meetings.diarizationProvider, 'pyannote'); eq(state.config.meetings.diarizationKeySaved, true); eq(state.speakers.engine, 'pyannote');
  eq(await count(card.locator('.key-saved')), 1, 'the key shows as Key saved'); like(await text(status), /Ready\. New meetings get speaker labels from pyannoteAI\./);
  await pick('diarization.provider', 'nemotron'); like(await text(card), /Saving removes the pyannoteAI API key from this computer\./);
  same(await saveDiarization(), { ...NEMOTRON_SAVE, liveSpeakers: null }); state = await mockState();
  same([state.config.meetings.diarizationProvider, state.config.meetings.diarizationKeySaved], ['nemotron', false]); });
check('the live switch and GPU acceleration save at once from the diarization card', async () => { await diarized(MT, 'orukeet', 'nemotron'); const toggle = page.locator(LIVE);
  eq(await attr(toggle, 'role'), 'switch'); eq(await attr(toggle, 'aria-checked'), 'true'); await toggle.click(); eq((await config()).meetings.liveSpeakers, false);
  await wait(`${LIVE}[aria-checked="false"]`); like(await text(CARD_STATUS), /Off during meetings\. Diarize a finished meeting by hand in Rukoo Mail\.[\s\S]*Manual/);
  const checkbox = page.getByRole('checkbox', { name: 'GPU acceleration', exact: true }); eq(await attr(checkbox, 'data-field'), 'meetings.speakersGpu');
  eq(await attr(checkbox, 'aria-labelledby'), 'speakers-gpu-title'); eq(await attr(checkbox, 'aria-describedby'), 'speakers-gpu-help'); await checkbox.focus();
  await checkbox.press('Space'); eq((await config()).meetings.speakersGpu, true); await wait(GPU_NOTE);
  eq(await attr(checkbox, 'aria-describedby'), 'speakers-gpu-help speakers-gpu-note'); like(await text(GPU_NOTE), /CPU runtime only/);
  ok(!(await anyCall(([command, args]) =>
    command === 'settings_save_provider' || (command === 'settings_set' && !['meetings.liveSpeakers', 'meetings.speakersGpu'].includes(args.key)))));
});
check('with another provider chosen, the live switch waits for Save and never turns on the saved cloud provider', async () => { await diarized(MT, 'orukeet', 'pyannote');
  const status = page.locator(CARD_STATUS); await click(LIVE); await liveOff(); same((await config()).meetings.diarizationConsent, STREAM_AGREEMENT);
  await pick('diarization.provider', 'nemotron'); const before = (await calls()).length; await click(LIVE); await wait(`${LIVE}[aria-checked="true"]`);
  let state = await mockState();
  same({ provider: state.config.meetings.diarizationProvider, live: state.config.meetings.liveSpeakers, engine: state.speakers.engine, ready: state.speakers.ready },
    { provider: 'pyannote', live: false, engine: 'pyannote', ready: false }, 'the saved settings still label nothing live and stream nothing');
  ok(!(await calls()).slice(before).some(([command]) => SAVES.includes(command)), 'nothing went to the app'); like(await text(LIVE), /Nemotron labels the voices on this computer/);
  like(await text(status), /Save to use Nemotron and identify speakers during meetings\.[\s\S]*Not saved/); eq(await count(`${CARD} [data-a="save:diarization"]`), 1);
  await pick('diarization.provider', 'pyannote'); eq(await attr(LIVE, 'aria-checked'), 'true');
  like(await text(status), /Save to identify speakers during meetings\.[\s\S]*Not saved/); eq(await attr(CONSENT, 'data-mode'), 'stream');
  eq((await config()).meetings.liveSpeakers, false); await pick('diarization.provider', 'nemotron'); eq(await attr(LIVE, 'aria-checked'), 'true');
  same(await saveDiarization(), { ...NEMOTRON_SAVE, liveSpeakers: true }); state = await mockState();
  same({ provider: state.config.meetings.diarizationProvider, live: state.config.meetings.liveSpeakers, engine: state.speakers.engine,
    agreement: state.config.meetings.diarizationConsent }, { provider: 'nemotron', live: true, engine: 'nemotron', agreement: null });
  unlike(await text(status), /Not saved/); eq(await attr(LIVE, 'aria-checked'), 'true'); await click(LIVE); await liveOff(); });
check('turning live labels off for an unsaved pyannoteAI asks for uploads only, and Save stores that with the switch', async () => { await diarized(MT, 'orukeet', 'nemotron');
  eq((await config()).meetings.liveSpeakers, true); const consent = page.locator(CONSENT); await pick('diarization.provider', 'pyannote');
  eq(await attr(consent, 'data-mode'), 'stream', 'live labels on: the box asks to stream'); await click(LIVE); await wait(`${LIVE}[aria-checked="false"]`);
  eq((await config()).meetings.liveSpeakers, true, 'the saved Nemotron keeps labelling live'); eq(await attr(consent, 'data-mode'), 'batch');
  like(await text(consent), /Nothing is sent while meetings record/); like(await text(consent), /Upload recordings I choose to diarize to pyannoteAI at api\.pyannote\.ai/);
  unlike(await text(consent), /Stream call audio/); like(await text('.diarization-status'), /Save to use pyannoteAI, with speaker labels off during meetings\.[\s\S]*Not saved/);
  await fill(field('diarization.apiKey'), 'pk-ok'); await tick(DCONSENT); same(await saveDiarization(), { ...PYANNOTE_SAVE, liveSpeakers: false }); const state = await mockState();
  eq(state.config.meetings.diarizationProvider, 'pyannote'); eq(state.config.meetings.liveSpeakers, false); same(state.config.meetings.diarizationConsent, BATCH_AGREEMENT);
  eq(state.speakers.postMeetingReady, true); eq(state.speakers.reason, 'off'); await blurFill('diarization.endpoint', 'https://eu.pyannote.example/v1'); await click(LIVE);
  await wait(`${LIVE}[aria-checked="true"]`); eq((await config()).meetings.liveSpeakers, false, 'nothing streams to the saved server');
  like(await text('.diarization-status'), /Save to identify speakers during meetings\.[\s\S]*Not saved/); eq(await attr(consent, 'data-mode'), 'stream');
  like(await text(consent), /eu\.pyannote\.example/);
  const save = { target: 'diarization', provider: 'pyannote', endpoint: 'http://example.com', model: '', apiKey: null, consent: null, liveSpeakers: true };
  await refusal('settings_save_provider', { save }); eq((await config()).meetings.liveSpeakers, false); });
check('pyannoteAI\'s agreement follows the live switch: stream with it on, uploads only with it off', async () => { await diarized(MT, 'batch', 'pyannote-noconsent');
  like(await text(CONSENT), /Stream call audio during meetings and upload recordings I choose to diarize to pyannoteAI at api\.pyannote\.ai/);
  like(await text(CONSENT), /48 hours[\s\S]*24 hours[\s\S]*aren't stored and are processed in the EEA[\s\S]*never used to train models/);
  like(await text('.diarization-status'), /Agree to send meeting audio to pyannoteAI/); await tick(DCONSENT); let save = await saveDiarization(); eq(save.consent, true);
  eq(save.apiKey, null, 'the saved key stays and never comes back'); same((await config()).meetings.diarizationConsent, STREAM_AGREEMENT); await click(LIVE);
  await wait(`${CONSENT} :text("Upload recordings I choose to diarize to pyannoteAI at api.pyannote.ai")`); eq(await checked(DCONSENT), true);
  await diarized(MT, 'batch', 'pyannote-noconsent'); await click(LIVE); await wait(`${CONSENT} :text("Upload recordings I choose to diarize")`);
  like(await text(CONSENT), /Nothing is sent while meetings record/); await tick(DCONSENT); save = await saveDiarization(); eq(save.consent, true);
  eq((await config()).meetings.diarizationConsent.mode, 'batch'); await click(LIVE); await wait(`${CONSENT} :text("Your agreement covers uploads of finished meetings only.")`);
  eq(await checked(DCONSENT), false); eq((await mockState()).speakers.reason, 'consent'); like(await text('.diarization-status'), /Unavailable/);
  await diarized(MT, 'batch', 'pyannote-batch'); like(await text(CONSENT), /Agree again to also stream call audio during meetings\./);
  await diarized(MT, 'realtime', 'pyannote-noconsent'); like(await text(CONSENT), /Upload recordings I choose to diarize/); await tick(DCONSENT); await saveDiarization();
  eq((await config()).meetings.diarizationConsent.mode, 'batch'); });
check('a pyannoteAI Save with the agreement untouched keeps it, also an upload agreement while the box asks to stream', async () => { await diarized(MT, 'batch', 'pyannote-batch');
  const box = page.locator(DCONSENT); eq(await checked(box), false); like(await text(CONSENT), /Agree again to also stream call audio during meetings\./);
  await pick('diarization.model', 'precision-2'); let save = await saveDiarization(); eq(save.consent, null, 'the untouched box sends nothing about the agreement');
  let state = await mockState(); eq(state.config.meetings.diarizationModel, 'precision-2'); same(state.config.meetings.diarizationConsent, BATCH_AGREEMENT);
  eq(state.speakers.postMeetingReady, true, 'finished meetings still diarize'); eq(state.speakers.reason, 'consent', 'live labels still wait for the streaming agreement');
  like(await text(CONSENT), /Finished meetings you diarize are still uploaded/); unlike(await text(CONSENT), /no audio goes to pyannoteAI/); await box.check(); await box.uncheck();
  save = await saveDiarization(); eq(save.consent, false); state = await mockState(); eq(state.config.meetings.diarizationConsent, null);
  eq(state.speakers.postMeetingReady, false); eq(state.speakers.postMeetingReason, 'consent'); });
check('a streaming agreement stays when Save runs with live labels off, so turning them on asks nothing', async () => { await diarized(MT, 'batch', 'pyannote');
  same((await config()).meetings.diarizationConsent, STREAM_AGREEMENT); await click(LIVE); await wait(`${CONSENT} :text("Upload recordings I choose to diarize")`);
  const box = page.locator(DCONSENT); eq(await checked(box), true, 'the stream agreement covers uploads'); await box.uncheck(); await box.check();
  eq((await saveDiarization()).consent, true); eq((await config()).meetings.diarizationConsent.mode, 'stream');
  await bridge('settings_save_provider', { save: { target: 'diarization', provider: 'pyannote', endpoint: '', model: '', apiKey: null, consent: null } });
  const state = await mockState(); eq(state.config.meetings.diarizationModel, 'precision-3'); eq(state.config.meetings.diarizationConsent.mode, 'stream'); await click(LIVE);
  await wait(`${CONSENT} :text("Stream call audio during meetings")`); eq(await checked(DCONSENT), true); eq((await mockState()).speakers.reason, null); });
check('the pyannoteAI key goes only to settings_save_provider and Test connection, never through settings_set', async () => { await diarized(MT, 'orukeet', 'pyannote-nokey');
  const secret = 'pk-secret-key-7'; await blurFill('diarization.apiKey', secret); await blurFill('diarization.endpoint', PYANNOTE_API); await tick(DCONSENT);
  await pick('diarization.model', 'community-1'); eq(await value(field('diarization.apiKey')), secret, 'the typed key survives the redraws'); const save = await saveDiarization();
  eq(save.apiKey, secret); eq(save.model, 'community-1'); const log = await calls();
  ok(!log.some(([command, args]) => command === 'settings_set' && JSON.stringify(args).includes(secret)), 'settings_set never sees it');
  same(sentWith(log, secret), ['settings_save_provider']); eq(await count(`${CARD} .key-saved`), 1); ok(!(await page.content()).includes(secret), 'the page keeps no copy');
  eq((await config()).meetings.diarizationModel, 'community-1'); await blurFill('diarization.endpoint', 'https://eu.pyannote.example/v1'); eq(await count(`${CARD} .key-saved`), 0);
  like(await text(CONSENT), /eu\.pyannote\.example/); eq(await checked(DCONSENT), false, 'another server asks again'); });
check('Test connection says whether pyannoteAI takes the key, with Error details', async () => { const test = page.locator(DTEST);
  const status = (result) => `${CARD} .form-status.${result}`; await diarized(MT, 'orukeet', 'pyannote-nokey'); eq(await disabled(test), true, 'nothing to test without a key');
  await click(field('diarization.apiKey')); await type('pk-ok'); eq(await disabled(test), false, 'a typed key can be tested'); await test.click();
  await wait(`${status('ok')}:has-text("pyannoteAI accepts this key")`);
  same((await calls()).filter(([command]) => command === 'settings_test_diarization').map(([, args]) => args), [{ endpoint: PYANNOTE_API, apiKey: 'pk-ok' }]);
  await fill(field('diarization.apiKey'), 'pk-wrong'); await test.click(); await wait(status('bad')); like(await text(status('bad')), /pyannoteAI doesn't accept this API key\./);
  await click('[data-a="diarization-test-details"]'); like(await dialogText(), /HTTP 401/); await esc(); await diarized(MT, 'orukeet', 'pyannote');
  eq(await disabled(test), false, 'the saved key can be tested'); await test.click(); await wait(status('ok'));
  eq((await calls()).find(([command]) => command === 'settings_test_diarization')[1].apiKey, null); await inPage(() => (window.__settingsMockDiarizationTest = 'network'));
  await test.click(); await wait(status('bad')); like(await text(status('bad')), /Voice can't reach api\.pyannote\.ai\./);
  await inPage(() => (window.__settingsMockDiarizationTest = null)); await diarized(MT, 'orukeet', 'pyannote', 'nl'); await click(DTEST);
  await wait(`${status('ok')}:has-text("pyannoteAI accepteert deze sleutel")`); });
check('Remove saved key asks first, then deletes the pyannoteAI key at once', async () => { await diarized(MT, 'batch', 'pyannote'); const remove = page.locator(REMOVE_KEY);
  eq(await text(remove), 'Remove saved key'); await remove.click(); await wait('.dialog'); eq(await text('#dialog-title'), 'Remove the saved pyannoteAI key?');
  like(await dialogText(), /right away, without waiting for Save\. Cloud speaker labels stop until you add a new key\./);
  same(await texts(BUTTONS), ['Cancel', 'Remove saved key']); await button('Cancel').click(); await gone('.dialog');
  ok(!(await anyCall(([command]) => command === 'settings_remove_key')), 'Cancel removes nothing'); eq((await config()).meetings.diarizationKeySaved, true);
  eq(await count(`${CARD} .key-saved`), 1); await remove.click(); await wait('.dialog'); await esc(); await gone('.dialog');
  eq((await config()).meetings.diarizationKeySaved, true); await remove.click(); await button('Remove saved key').click(); await wait(field('diarization.apiKey'));
  ok(await anyCall(([command, args]) => command === 'settings_remove_key' && args.target === 'diarization')); const state = await mockState();
  eq(state.config.meetings.diarizationKeySaved, false); eq(state.speakers.reason, 'key'); await wait('.diarization-status :text("Add a pyannoteAI API key to identify speakers.")');
  eq(await disabled(DTEST), true); await diarized(MT, 'batch', 'pyannote'); await click('[data-a="replace-key:diarization"]'); eq(await focused(), 'diarization.apiKey'); });
check('Speaker labels shows the same diarization settings and leads back to Meeting transcription', async () => { await diarized('speakers', 'batch', 'pyannote');
  eq(await text('h1'), 'Speaker labels'); const link = page.locator(`[data-section="transcription"] ${GO_MT}`);
  like(await text(link), /Meeting transcription[\s\S]*Mistral · voxtral-mini-latest/); like(await text(DIAR), /No built-in speaker diarization/);
  eq(await value(PROVIDER), 'pyannote'); eq(await count(`${CARD} .key-saved`), 1); await link.click(); eq(await text('h1'), 'Meeting transcription'); eq(await count(DIAR), 1);
  await click(BACK); eq(await text('h1'), 'Speaker labels'); await pick('diarization.provider', 'nemotron'); await link.click(); eq(await value(PROVIDER), 'nemotron');
  await click(BACK); eq(await count('.dialog'), 0, 'no question between the two pages'); eq(await value(PROVIDER), 'nemotron'); });
check('Back asks before it discards unsaved speaker settings', async () => { const leave = async () => { await click(BACK); await wait('.dialog'); };
  const discard = async () => { await leave(); await button('Discard changes').click(); await gone('.dialog'); }; await diarized('speakers', 'batch', 'pyannote');
  await click(BACK); eq(await count('.dialog'), 0); eq(await text('h1'), 'Rukoo Voice'); await click(SPEAKERS_ROW); await pick('diarization.provider', 'nemotron');
  await click(LIVE); await wait(`${LIVE}[aria-checked="false"]`); await leave(); eq(await text('#dialog-title'), 'Discard speaker label changes?');
  same(await texts(BUTTONS), ['Discard changes', 'Keep editing']); eq(await inPage(() => document.activeElement?.innerText), 'Keep editing', 'the safe choice has the focus');
  await button('Keep editing').click(); await gone('.dialog'); eq(await text('h1'), 'Speaker labels'); eq(await value(PROVIDER), 'nemotron');
  eq(await attr(LIVE, 'aria-checked'), 'false'); await esc(); await wait('.dialog'); await esc(); await gone('.dialog'); eq(await text('h1'), 'Speaker labels'); await discard();
  eq(await text('h1'), 'Rukoo Voice'); let state = await mockState();
  same([state.config.meetings.diarizationProvider, state.config.meetings.liveSpeakers], ['pyannote', true], 'nothing was saved'); await click(SPEAKERS_ROW);
  eq(await value(PROVIDER), 'pyannote'); eq(await attr(LIVE, 'aria-checked'), 'true'); await click(BACK); await diarized(MT, 'batch', 'pyannote');
  await pick('diarization.model', 'precision-2'); await discard(); state = await mockState(); eq(state.config.meetings.diarizationModel, 'precision-3');
  await diarized('speakers', 'batch', 'pyannote', 'nl'); await pick('diarization.provider', 'nemotron'); await leave();
  eq(await text('#dialog-title'), 'Wijzigingen in sprekerherkenning weggooien?'); same(await texts(BUTTONS), ['Wijzigingen weggooien', 'Verder bewerken']); await esc();
  eq(await count(REMOVE_KEY), 0, 'Nemotron chosen: no pyannoteAI key in the form'); await pick('diarization.provider', 'pyannote');
  eq(await text(REMOVE_KEY), 'Opgeslagen sleutel verwijderen'); });
check('an unsaved transcription choice never reaches the speaker route, also after the speaker form saves', async () => {
  const cases = [['en', MISTRAL_STREAM, LOCAL_STREAM, PENDING], ['nl',
    'De transcriptie gaat naar Mistral. Voor sprekerlabels gaat de gespreksaudio als stream naar pyannoteAI.',
    'De transcriptie blijft op deze computer. Voor sprekerlabels gaat de gespreksaudio als stream naar pyannoteAI.',
    'Sprekerlabels volgen de opgeslagen transcriptie. Sla de vergadertranscriptie hierboven op om de wijzigingen toe te passen.']];
  for (const [lang, mistral, local, note] of cases) {
    await diarized(MT, 'batch', 'pyannote', lang); const route = page.locator(ROUTE); eq(await text(route), mistral, lang); await pick('meetings.provider', 'orukeet');
    await wait(`${DIAR} .note`); ok((await text(DIAR)).includes(note), lang); eq(await text(route), mistral, `${lang}: the unsaved Orukeet changes nothing below`);
    await pick('diarization.model', 'precision-2'); eq((await saveDiarization()).model, 'precision-2'); const state = await mockState();
    same([state.config.meetings.provider, state.config.meetings.model, state.config.meetings.diarizationModel], ['mistral', 'voxtral-mini-latest', 'precision-2'],
      `${lang}: only the speaker model was saved`);
    eq(await text(route), mistral, `${lang}: the route still names the saved Mistral after the speaker Save`);
    unlike(await text(route), /stays on this computer|blijft op deze computer/); ok((await text(DIAR)).includes(note), `${lang}: the note stays until the transcription is saved`);
    eq(await value(field('meetings.provider')), 'orukeet', 'the transcription draft waits for its own Save'); await click(SAVE_MEETINGS); await wait(MEETINGS_OK);
    await until((expected) => document.querySelector('[data-section="diarization-provider"] .route')?.innerText === expected, local);
    eq(await count(`${DIAR} .note`), 0, `${lang}: nothing waits any more`); } });
check('an unsaved realtime model shows Built-in under Model, while the live switch keeps to the saved pyannoteAI it turns on', async () => {
  await diarized(MT, 'batch', 'pyannote'); await click(LIVE); await liveOff(); same((await config()).meetings.diarizationConsent, STREAM_AGREEMENT);
  const before = (await calls()).length; const saves = async () => (await calls()).slice(before).filter(([command]) => SAVES.includes(command));
  const model = page.locator(field('meetings.model')); const live = page.locator(LIVE); const route = page.locator(ROUTE); const status = page.locator(CARD_STATUS);
  await model.click(); await model.press(SELECT_ALL); await type('voxtral-mini-transcribe-realtime-latest'); await wait(`${BUILTIN}[data-built-in="true"]`);
  eq(await text(BUILTIN), 'Built-in speaker diarization', 'the line under Model answers at once');
  like(await text(`${DIAR} .diarization-callout`), /^No built-in speaker diarization[\s\S]*Speaker labels follow the saved transcription\./);
  eq(await count(`${DIAR} ${TOGGLE_LIVE}`), 0, 'no Mistral switch before Save'); eq(await attr(live, 'aria-checked'), 'false'); unlike(await text(live), /Mistral/);
  like(await text(live), /Labels the voices while a meeting records\./);
  eq(await text(route), 'Transcription goes to Mistral. Manual speaker labeling uploads the chosen track to pyannoteAI.');
  like(await text(status), /Off during meetings\.[\s\S]*Manual/); eq(await attr(CONSENT, 'data-mode'), 'batch'); ok(!(await saves()).length, 'typing saves nothing');
  await live.click(); await wait(`${LIVE}[aria-checked="true"]`);
  same((await saves()).map(([command, args]) => [command, args.key, args.value]), [['settings_set', 'meetings.liveSpeakers', true]]); let state = await mockState();
  same({ model: state.config.meetings.model, live: state.config.meetings.liveSpeakers, engine: state.speakers.engine, builtIn: state.speakers.builtIn,
    ready: state.speakers.ready }, { model: 'voxtral-mini-latest', live: true, engine: 'pyannote', builtIn: false, ready: true },
    'the engine the switch described is the one that labels');
  await wait(`${CARD} .route:has-text("Speaker labels stream call audio to pyannoteAI.")`); eq(await text(route), MISTRAL_STREAM);
  like(await text(status), /Ready\. New meetings get speaker labels from pyannoteAI\./); unlike(await text(live), /Mistral/);
  eq(await value(model), 'voxtral-mini-transcribe-realtime-latest', 'the typed model waits for its own Save'); await tick(MCONSENT); await click(SAVE_MEETINGS);
  await wait(MEETINGS_OK); await wait(`${DIAR} ${TOGGLE_LIVE}[aria-checked="true"]`); state = await mockState();
  same([state.speakers.engine, state.speakers.builtIn], ['mistral', true]); like(await text(DIAR), /Mistral labels the voices while it transcribes\./);
  unlike(await text(DIAR), /Speaker labels follow the saved transcription/); eq(await count(LIVE), 0, 'one live switch'); await diarized(MT, 'batch', 'pyannote', 'nl');
  await click(LIVE); await liveOff(); await fill(field('meetings.model'), 'voxtral-mini-transcribe-realtime-latest'); await wait(`${BUILTIN}[data-built-in="true"]`);
  eq(await text(BUILTIN), 'Ingebouwde sprekerherkenning'); eq(await attr(LIVE, 'aria-checked'), 'false'); unlike(await text(LIVE), /Mistral/);
  like(await text(LIVE), /Labelt de stemmen terwijl een vergadering wordt opgenomen\./); like(await text(DIAR), /Sprekerlabels volgen de opgeslagen transcriptie\./); });
check("pyannoteAI's agreement names the one track a manual action uploads, apart from the live stream", async () => {
  const sent = () => text(page.locator(`${CONSENT} .facts dd`).nth(2));
  const cases = [
    ['en', 'Call audio streams while a meeting records. Manual speaker labeling uploads the call or microphone track you choose.',
      'The call or microphone track of the finished meeting you choose to diarize'],
    ['nl', 'Gespreksaudio wordt gestreamd terwijl een vergadering wordt opgenomen. Sprekerherkenning die je zelf start, uploadt het gespreks- of microfoonspoor dat je kiest.',
      'Het gespreks- of microfoonspoor van een afgelopen vergadering dat je kiest voor sprekerherkenning']];
  for (const [lang, stream, batch] of cases) {
    await diarized(MT, 'batch', 'pyannote-noconsent', lang); eq(await attr(CONSENT, 'data-mode'), 'stream'); eq(await sent(), stream, lang); await click(LIVE);
    await wait(`${CONSENT}[data-mode="batch"]`); eq(await sent(), batch, lang); unlike(await text(CONSENT), /call and microphone|gespreks- en microfoon/); } });
check('speaker diarization reads complete in English and Dutch, in every state', async () => {
  const english = /\b(Speaker diarization|Built-in|Post-meeting|Diarization provider|Test connection|Save|Ready|Manual|Not saved|recommended|Identify speakers)\b/;
  for (const meetingModel of ['realtime', 'batch'])
    for (const diarization of ['nemotron', 'pyannote', 'pyannote-nokey', 'pyannote-noconsent', 'pyannote-batch'])
      for (const name of [MT, 'speakers']) {
        await diarized(name, meetingModel, diarization, 'nl'); eq(await count(CARD), 1, `${name} ${meetingModel} ${diarization}`);
        const shown = `${await text(DIAR)}\n${await text(CARD)}`;
        ok(!english.test(shown), `English in Dutch: ${name} ${meetingModel} ${diarization}: ${shown.match(english)?.[0]}`); like(shown, /Sprekerherkenning/);
        await diarized(name, meetingModel, diarization); like(await text(DIAR), /Speaker diarization/); }
  await diarized(MT, 'batch', 'pyannote-noconsent', 'nl');
  like(await text(CONSENT), /Gespreksaudio streamen tijdens vergaderingen, en opnamen die ik kies voor sprekerherkenning uploaden naar pyannoteAI op api\.pyannote\.ai/); });
check('a realtime model asks to stream, and a batch agreement doesn\'t cover it', async () => {
  const save = async () => { await tick(MCONSENT); await click(SAVE_MEETINGS); await wait('.form-status.ok'); }; await en(`page=${MT}&scenario=cloud`);
  like(await text('.consent'), /in short pieces/); await save(); eq((await config()).meetings.consent.mode, 'windows');
  await blurFill('meetings.model', 'voxtral-mini-transcribe-realtime-3'); const consent = page.locator('.consent');
  like(await text(consent), /Voice streams the recorded tracks to Mistral/); like(await text(consent), /continuous stream, and clips of up to 15 seconds per voice/);
  like(await text(consent), /Stream meeting audio to Mistral at api\.mistral\.ai/);
  eq(await checked(MCONSENT), false, 'the batch agreement is for windows'); await save();
  same((await config()).meetings.consent, { provider: 'mistral', host: 'api.mistral.ai', mode: 'stream' });
  const transcription = { target: 'transcription', provider: 'mistral', endpoint: 'https://api.mistral.ai/v1/audio/transcriptions', model: 'voxtral-mini-transcribe-realtime-3' };
  eq(await refusal('settings_save_provider', { save: { ...transcription, apiKey: null } }), 'invalid_value'); });
check('only the meetings form offers realtime models', async () => {
  const offered = async (form, provider = 'mistral') => {
    await en(`page=${form === 'meetings' ? MT : form}`); await pick(`${form}.provider`, provider); await click(`[data-a="refresh:${form}"]`);
    await wait(`[data-form="${form}"] .field-help:text-matches("models? found")`);
    return page.locator(`#models-${form} option`).evaluateAll((options) => options.map((o) => o.value));
  };
  const realtime = (ids) => ids.some((id) => id.startsWith('voxtral-mini-transcribe-realtime')); const dictation = await offered('transcription');
  ok(dictation.includes('voxtral-mini-latest'), dictation.join()); ok(!realtime(dictation), dictation.join()); ok(!realtime(await offered('rewriting')));
  ok((await offered('meetings')).includes('voxtral-mini-transcribe-realtime-3')); const proxied = await offered('transcription', 'custom');
  ok(proxied.includes('voxtral-mini-latest'), proxied.join()); ok(!realtime(proxied), proxied.join()); });
check('Dutch is complete on every page', async () => {
  for (const name of ['main', 'keys', 'transcription', 'dictionary', 'fillers', 'rewriting', MT, 'speakers', 'storage', 'rukoo', 'import']) {
    await nl(`scenario=cloud&features=screen&speakers=cpu&page=${name}`); const shown = await text('.page');
    for (const english of ['Settings', 'Save', 'Transcription', 'Dictionary', 'Rewriting', 'Storage', 'Connection', 'Import from'])
      ok(!new RegExp(`\\b${english}\\b`).test(shown), `"${english}" on the Dutch ${name} page`); } });
check('the sync card shows only when the engine lists sync in features', async () => { await en('page=storage'); eq(await count(SYNC), 0); await en('page=storage&features=sync');
  eq(await count(SYNC), 1); eq(await count(`${CONN} .form`), 1, 'the form shows while sync is off'); });
check('a sync store that didn\'t open says nothing uploads and leaves the switch to turn off', async () => { await storage('unavailable');
  eq(await count(SYNC), 1, 'the switch stays reachable'); eq(await count(CONN), 0, 'nothing else of sync shows'); const shown = await text(SYNC);
  like(shown, /Voice can't open its list of uploads, so nothing uploads\./); like(shown, /keeps meeting audio on this computer/);
  await click('[data-a="sync-details:unavailable"]'); like(await dialogText(), /from a newer Voice/); await esc(); eq(await attr(SYNC_TOGGLE, 'aria-checked'), 'true');
  await click(SYNC_TOGGLE); await until(() => !document.querySelector('[data-section="sync"]')); eq((await config()).storage.sync.enabled, false); });
check('the switch waits for a passed Test connection, and a changed bucket pauses uploads', async () => { await storage('fresh'); eq(await disabled(SYNC_TOGGLE), true);
  like(await text(SYNC), /Test the connection before you turn sync on\./); eq(await disabled(TEST), true, 'no secret saved yet');
  for (const name of ['endpoint', 'region', 'bucket', 'accessKeyId']) await blurFill(`storage.sync.${name}`, CONNECTION[name]);
  await blurFill('storage.sync.secret', 'test-secret-1'); await wait(KEY_SAVED); eq(await disabled(SYNC_TOGGLE), true, 'still untested'); await click(TEST); await wait(TEST_OK);
  like(await text(`${CONN} .form-status`), /Connected to the bucket/); await wait(`${SYNC_TOGGLE}:not([disabled])`);
  like(await text(SYNC), /newest first/, 'says what turning it on uploads'); await click(SYNC_TOGGLE); await wait(`${SYNC_TOGGLE}[aria-checked="true"]`);
  eq((await config()).storage.sync.enabled, true); await wait(`${SYNC} .sync-status .status`); await blurFill('storage.sync.bucket', 'other-bucket');
  await syncShows(/Uploads paused\. Test the connection to go on\./); eq(await attr(SYNC_TOGGLE, 'aria-checked'), 'true');
  eq(await disabled(SYNC_TOGGLE), false, 'the user can still turn it off'); eq(await count(TEST_OK), 0, 'the old test no longer counts');
  eq((await config()).storage.sync.enabled, true); await click(TEST); await wait(TEST_OK);
  await until(() => !/Uploads paused/.test(document.querySelector('[data-section="sync"]').innerText)); differ((await mockState()).sync.state, 'paused'); });
check('a new secret while uploads fail pauses them and keeps the switch on', async () => { await storage('failing'); await click(REPLACE);
  await blurFill('storage.sync.secret', 'test-secret-7'); await wait(KEY_SAVED); await syncShows(/Uploads paused/);
  like(await text(SYNC), /Uploads paused\. Test the connection to go on\.[\s\S]*41 files waiting[\s\S]*as long as 10 GB stay free/); const sync = (await config()).storage.sync;
  same([sync.enabled, sync.tested, sync.secretSaved], [true, false, true]); eq(await attr(SYNC_TOGGLE, 'aria-checked'), 'true'); });
check('a switch the app refuses with needs_test rolls back and says why', async () => { await storage('tested'); await edit('config.storage.sync.tested', false, QUIET);
  await click(SYNC_TOGGLE); await wait('.dialog'); like(await dialogText(), /Test the connection before you turn sync on\./); await esc();
  eq(await attr(SYNC_TOGGLE, 'aria-checked'), 'false'); });
check('the bucket secret goes to settings_sync_save_secret on blur and never through settings_set', async () => { await storage('fresh');
  await blurFill('storage.sync.secret', 'test-secret-2'); await wait(KEY_SAVED); const log = await calls();
  ok(log.some(([command, args]) => command === 'settings_sync_save_secret' && args.secret === 'test-secret-2'));
  ok(!log.some(([command, args]) => command === 'settings_set' && JSON.stringify(args).includes('test-secret-2')), 'settings_set never sees it');
  ok(!log.some(([command, args]) => command === 'settings_set' && args.key === 'storage.sync.secret'));
  ok(!(await page.content()).includes('test-secret-2'), 'the page keeps no copy'); await click(REPLACE); eq(await value(SECRET), '', 'Replace shows an empty field');
  await fill(SECRET, 'test-secret-3'); await esc(); await click('[data-a="go:storage"]'); await wait(KEY_SAVED); await click(REPLACE); eq(await value(SECRET), '');
  same(sentWith(await calls(), 'test-secret-3'), ['settings_sync_save_secret'], 'only settings_sync_save_secret sees it'); ok(!(await page.content()).includes('test-secret-3'));
});
check('a test still running when the secret is replaced never saves it half-typed', async () => { await storage('on'); await click(TEST); await click(REPLACE); await click(SECRET);
  await type('test-'); await pause(900); await type('secret-5'); eq(await value(SECRET), 'test-secret-5', 'the field kept its text and focus');
  eq(await count(TEST_OK), 0, 'the old secret\'s test is dropped');
  const saves = () => calls().then((log) => log.filter(([command]) => command === 'settings_sync_save_secret').map(([, args]) => args.secret));
  same(await saves(), [], 'nothing saved before the field loses focus'); await page.locator(SECRET).blur(); await wait(KEY_SAVED); same(await saves(), ['test-secret-5']); });
check('Remove deletes the bucket secret and pauses uploads', async () => { await storage('on'); await click('[data-a="sync-secret-remove"]'); await wait(SECRET);
  ok(await anyCall(([command, args]) => command === 'settings_remove_key' && args.target === 'sync')); const sync = (await config()).storage.sync;
  same([sync.secretSaved, sync.tested, sync.enabled], [false, false, true]); await syncShows(/Uploads paused/); eq(await disabled(TEST), true); });
check('a failed Test connection says why, with Error details', async () => { await storage('tested'); await blurFill('storage.sync.bucket', 'fail'); await click(TEST);
  await wait(TEST_BAD); like(await text(`${CONN} .form-status`), /There's no bucket with this name at this endpoint\./); await click('[data-a="sync-details:test"]');
  like(await dialogText(), /NoSuchBucket/); await esc(); await blurFill('storage.sync.bucket', 'shared'); await click(TEST); await wait(TEST_OK);
  like(await text(CONN), /another encryption key/); });
check('one click on Test connection right after typing the secret saves it, then tests', async () => {
  const synced = async () => (await calls()).filter(([command]) => command.startsWith('settings_sync_')); await storage('fresh');
  for (const name of ['endpoint', 'bucket', 'accessKeyId']) await blurFill(`storage.sync.${name}`, CONNECTION[name]); const test = page.locator(TEST);
  eq(await disabled(test), true, 'nothing to test without a secret'); await click(SECRET); await type('test-secret-4');
  eq(await disabled(test), false, 'a typed secret can be tested'); eq(await value(SECRET), 'test-secret-4', 'typing goes on after the button turns on'); await press(TEST);
  await wait(TEST_OK); same((await synced()).map(([command]) => command), ['settings_sync_save_secret', 'settings_sync_test'], 'saved first, then tested, from one click');
  await storage('fresh'); await fill(SECRET, 'test-secret-6'); await inPage(() => window.__settingsMockEdit((s) => (s.storage.usedBytes += 1_000_000))); await pause(100);
  eq(await value(SECRET), 'test-secret-6'); eq(await disabled(test), false); await press(TEST); await wait(TEST_BAD);
  same((await synced()).map(([command, args]) => (command === 'settings_sync_save_secret' ? `${command}:${args.secret}` : command)),
    ['settings_sync_save_secret:test-secret-6', 'settings_sync_test']);
  await storage('fresh'); await click(SECRET); await type('x'); await key('Backspace'); eq(await disabled(test), true); });
check('after a failed test, fixing a field and clicking Test once tests again', async () => { await storage('tested'); await blurFill('storage.sync.bucket', 'fail');
  await click(TEST); await wait(TEST_BAD); await click(field('storage.sync.bucket')); await key('End'); await type('-fixed'); await press(TEST); await wait(TEST_OK);
  const log = (await calls()).filter(([command, args]) => command === 'settings_sync_test' || args.key === 'storage.sync.bucket');
  same(log.map(([command, args]) => (command === 'settings_set' ? args.value : command)), ['fail', 'settings_sync_test', 'fail-fixed', 'settings_sync_test'],
    'the fixed name saved, then tested');
});
check('an http endpoint is refused with its own text and stays in the field', async () => { await storage('fresh'); await blurFill('storage.sync.endpoint', 'http://example.com');
  await wait('.dialog'); like(await dialogText(), /It starts with https:\/\//); await esc(); eq(await value(field('storage.sync.endpoint')), 'http://example.com'); });
check('a refused connection value blocks Test connection and the switch until a value saves', async () => { await storage('tested');
  const endpoint = field('storage.sync.endpoint'); const connection = page.locator(CONN); const sent = async (match) => (await calls()).filter(match).length;
  const tests = () => sent(([command]) => command === 'settings_sync_test');
  const switchesOn = () => sent(([command, args]) => command === 'settings_set' && args.key === 'storage.sync.enabled' && args.value === true);
  const blocked = async (why) => {
    eq(await count(connection.locator('.form-status.ok')), 0, `${why}: a passed test shows next to the refused endpoint`);
    eq(await disabled(TEST), true, `${why}: Test connection waits`); eq(await disabled(SYNC_TOGGLE), true, `${why}: the switch waits`);
    like(await text(connection.locator('.form-status')), /Voice didn't save the marked field\./, why); eq(await attr(endpoint, 'aria-invalid'), 'true', why);
  };
  const unblocked = async () => { await until(() => !document.querySelector('[data-a="sync-test"]').disabled); eq(await attr(endpoint, 'aria-invalid'), null); };
  const refused = async () => { await wait('.dialog'); await esc(); await pause(150); }; await click(TEST); await wait(TEST_OK);
  await blurFill('storage.sync.endpoint', 'http://example.com'); await refused(); await blocked('refused on blur'); eq(await value(endpoint), 'http://example.com');
  await blurFill('storage.sync.endpoint', 'https://fixed.example.com'); await unblocked(); await inPage(() => (window.__settingsMockSlow.settings_set = 300));
  for (const [target, ran] of [[TEST, tests], [SYNC_TOGGLE, switchesOn]]) {
    await click(TEST); await wait(TEST_OK); eq(await disabled(SYNC_TOGGLE), false, 'tested, so the switch can turn on'); const before = await ran(); await click(endpoint);
    await key('Control+A'); await type('http://typed.example.com'); await press(target); await refused(); eq(await ran(), before, `${target} ran with the saved endpoint`);
    await blocked(target); eq((await config()).storage.sync.enabled, false); await blurFill('storage.sync.endpoint', 'https://fixed.example.com'); await unblocked(); } });
check('the sync status says what the bucket is doing', async () => { const statusOf = async (sync) => { await storage(sync); return text(SYNC); };
  like(await statusOf('on'), /Everything is in the bucket[\s\S]*Last upload/);
  like(await statusOf('live'), /Audio and frames go up while the meeting records[\s\S]*3 files waiting/);
  like(await statusOf('retrying'), /Can't reach the bucket\. Voice keeps trying\.[\s\S]*14 files waiting[\s\S]*Waiting since[\s\S]*as long as 10 GB stay free/);
  const failing = await statusOf('failing');
  like(failing, /Uploads stopped\.[\s\S]*doesn't accept this access key and secret[\s\S]*41 files waiting[\s\S]*as long as 10 GB stay free/);
  like(failing, /removed 3 files before they reached the bucket/); await click('[data-a="sync-details:last"]'); like(await dialogText(), /SignatureDoesNotMatch/); await esc();
  like(await statusOf('key'), /can't open its encryption key/); eq(await count(`${SYNC} ${KEY_USE}`), 1);
  eq(await disabled(KEY_SHOW), true, 'an unreadable key has nothing to show'); await statusOf('tested'); eq(await count(`${SYNC} .sync-status`), 0, 'nothing while off');
  await storage('failing'); await edit('sync.lastError', { at: 1, code: 'failed', message: 'HTTP 500 from example.upcloudobjects.com.' });
  await until(() => !document.querySelector('[data-section="sync"]').innerText.includes('access key')); unlike(await text(SYNC), /The test failed/);
  await click('[data-a="sync-details:last"]'); like(await dialogText(), /Uploads stopped\.[\s\S]*HTTP 500/); unlike(await dialogText(), /The test failed/); });
check('Show key says what went wrong when the app can\'t give the key', async () => { await storage('on'); await edit('sync.state', 'key', QUIET); await click(KEY_SHOW);
  await wait('.dialog'); like(await dialogText(), /can't open its encryption key on this computer/); eq(await isProtected(), false); await esc(); await storage('fresh');
  await edit('sync.state', 'key', QUIET); await click(KEY_SHOW); await wait('.dialog'); unlike(await dialogText(), /saved key/);
  like(await dialogText(), /Couldn't change this setting\./); eq(await count('.recovery-key'), 0); eq(await isProtected(), false); });
check('the recovery key shows only in its protected dialog and leaves nothing behind', async () => { await storage('on');
  await inPage(() => {
    window.__clipboardUsed = false; const real = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, get() { window.__clipboardUsed = true; return real; } }); });
  eq(await isProtected(), false); await click(KEY_SHOW); await wait('.recovery-key'); eq(await isProtected(), true, 'hidden from capture while open'); const log = await calls();
  const protectAt = log.findIndex(([command, args]) => command === 'settings_protect' && args.on === true);
  const showAt = log.findIndex(([command, args]) => command === 'settings_sync_key' && args.action === 'show');
  ok(protectAt >= 0 && protectAt < showAt, 'protected before the code is asked for'); eq(await text('.recovery-key'), ZERO_CODE); await click('[data-copy]');
  await wait('[data-copy]:has-text("Copied")'); ok(await anyCall(([command]) => command === 'settings_sync_key_copy'));
  eq(await inPage(() => window.__clipboardUsed), false, 'never navigator.clipboard'); await esc(); eq(await count('.recovery-key'), 0);
  ok(!(await page.content()).includes('RKV1-'), 'no code in the DOM'); eq(await isProtected(), false, 'shown again after closing');
  ok(!(await anyCall(([command, args]) => command === 'settings_sync_key' && args.action === 'saved')), 'closing is not saving'); await storage('retrying');
  like(await text('[data-section="sync-key"]'), /You haven't saved it yet\./); await click(KEY_SHOW); await wait('.recovery-key'); await click(PRIMARY); await wait(KEY_SAVED_DESC);
  ok(await anyCall(([command, args]) => command === 'settings_sync_key' && args.action === 'saved')); eq(await count('.recovery-key'), 0); eq(await isProtected(), false); });
check('Settings never uses the web clipboard', async () => {
  unlike(fs.readFileSync(path.join(__dirname, '..', 'settings.js'), 'utf8'), /navigator\s*\.\s*clipboard|execCommand\(\s*['"]copy/); });
check('a meeting that starts recording the screen closes either key dialog', async () => {
  for (const [action, selector, title] of [['sync-key-show', '.recovery-key', 'Your encryption key'], ['sync-key-use', '.recovery-input', 'Use a key from another computer']]) {
    await storage('on'); await click(`[data-a="${action}"]`); await wait(selector); if (action === 'sync-key-use') await fill('.recovery-input', ZERO_CODE);
    eq(await isProtected(), true); await edit('sync.screenRecording', true); await gone(selector);
    ok(!(await page.content()).includes('RKV1-'), `${action}: no code left in the DOM`); eq(await count('.recovery-input'), 0);
    like(await dialogText(), new RegExp(`${title}[\\s\\S]*Stop the meeting's screen recording`)); eq(await isProtected(), false, `${action}: shown again`); await esc();
    await click(`[data-a="${action}"]`); await wait('.dialog'); eq(await count(selector), 0); like(await dialogText(), STOP_SCREEN); }
  await storage('on'); await edit('sync.screenRecording', true, QUIET); await click(KEY_SHOW); await wait('.dialog'); eq(await count('.recovery-key'), 0);
  like(await dialogText(), STOP_SCREEN); eq(await isProtected(), false); });
check('Use a key maps invalid_value, key_in_use and recording_screen, and takes a good key', async () => { await storage('on'); await click(KEY_USE); await wait('.recovery-input');
  eq(await page.getAttribute('.recovery-input', 'spellcheck'), 'false'); eq(await page.getAttribute('.recovery-input', 'autocomplete'), 'off');
  await fill('.recovery-input', 'hello'); await click(PRIMARY); await wait('.dialog-error:text("That isn\'t a Rukoo Voice key")'); await fill('.recovery-input', ZERO_CODE);
  await click(PRIMARY); await wait('.dialog-error:text("already uploaded meetings with its own key")'); eq(await count('.recovery-input'), 1, 'the dialog stays open on a refusal');
  await edit('sync.screenRecording', true, QUIET); await click(PRIMARY); await gone('.recovery-input'); like(await dialogText(), STOP_SCREEN); eq(await isProtected(), false);
  await storage('fresh'); await click(KEY_USE); await fill('.recovery-input', ZERO_CODE.toLowerCase()); await click(PRIMARY); await gone('.recovery-input');
  await wait(KEY_SAVED_DESC); ok(await anyCall(([command, args]) => command === 'settings_sync_key' && args.action === 'import')); eq(await isProtected(), false);
  eq(await count('.dialog'), 0); });
check('Restore brings the bucket\'s meetings back with progress', async () => { await storage('restore');
  like(await text(BUCKET), /2 meetings in your bucket aren't on this computer/); await click('[data-a="sync-restore"]'); await wait(`${BUCKET} .progress`);
  like(await text(BUCKET), /Restoring \d of 2/); await wait(`${BUCKET} .title:text("Restored")`, { timeout: 4000 }); await storage('restore-failed');
  like(await text(BUCKET), /Restoring stopped\./); await click('[data-a="sync-details:restore"]'); like(await dialogText(), /Weekly/); });
check('a refused keychain offers Try again, waits for the keychain, then is up to date', async () => {
  const cases = [['en', /didn't let Voice open its encryption key/, /Waiting for the keychain/], ['nl', /liet Voice de encryptiesleutel/, /Wacht op de sleutelhanger/]];
  for (const [lang, denied, waiting] of cases) {
    await go(lang, 'page=storage&platform=macos&sync=key-denied'); const section = page.locator(SYNC); like(await text(section), denied);
    eq(await count(section.locator(KEY_USE)), 0); eq(await disabled(KEY_SHOW), true); await click('[data-a="sync-key-retry"]'); await syncShows(waiting);
    await gone(`${SYNC} [data-a="sync-key-retry"]`); await until(() => !document.querySelector('[data-a="sync-key-show"]').disabled, null, { timeout: 4000 }); } });
check('waiting for the key names the keychain on a Mac', async () => { await en('page=storage&platform=macos&sync=unlocking');
  like(await text(SYNC), /Waiting for the keychain\. If macOS asks whether Voice may use it, choose Always Allow\./); await nl('page=storage&platform=macos&sync=unlocking');
  like(await text(SYNC), /Wacht op de sleutelhanger\./); });
for (const [name, sync, setting, choice] of [
  ['the bucket retention saves from its segmented control', 'on', 'retention', 'days90'],
  ['the fetched media limit saves from its segmented control and says what it uses', 'cached', 'cache', 'gb2']
])
  check(name, async () => {
    await storage(sync); const option = (to) => page.locator(`[data-a="seg:storage.sync.${setting}:${to}"]`);
    if (setting === 'cache') { eq(await attr(option('gb20'), 'aria-selected'), 'true'); like(await text(BUCKET), /use 18 GB now/); }
    await option(choice).click(); eq((await config()).storage.sync[setting], choice); eq(await attr(option(choice), 'aria-selected'), 'true'); });
check('Dutch is complete on the Storage page with sync, and in the key dialogs', async () => {
  const english = ['Sync to your bucket', 'In your bucket', 'Test connection', 'Secret access key', 'Key saved', 'Replace', 'Remove', 'Encrypted', 'Show key', 'Use a key',
    'Keep in the bucket', 'Forever', 'Fetched media on this computer', 'Everything is in the bucket', 'files waiting', 'Uploads stopped', 'keeps trying', 'Restore',
    'Waiting since', 'Last upload', 'saved it'];
  const noEnglish = (shown, where) => { for (const phrase of english) ok(!shown.includes(phrase), `"${phrase}" on the Dutch ${where}`); };
  for (const sync of ['fresh', 'tested', 'on', 'live', 'retrying', 'failing', 'key', 'restore', 'restore-failed']) {
    await storage(sync, 'nl'); noEnglish(await text('.page'), `storage page, sync=${sync}`); }
  await storage('on', 'nl'); await click(KEY_SHOW); await wait('.recovery-key'); noEnglish(await dialogText(), 'key dialog'); await esc(); await click(KEY_USE);
  await wait('.recovery-input'); noEnglish(await dialogText(), 'Use a key dialog'); });
check('the pill reports the stop button for the native window, and null without one', async () => { await pill('meeting-recording'); await pause(400);
  let layout = await pillLayout(); ok([28, 29].includes(layout.button.width), `width ${layout.button.width}`); eq(layout.button.height, 28);
  eq(layout.button.y, 28, '4px inside a 36px pill that starts 24px down');
  ok(layout.button.x + layout.button.width <= layout.pill.x + layout.pill.width - 3, 'inside the pill, 4px from its end'); await click('.stop'); await pause(400);
  layout = await pillLayout(); ok(layout.button.width > 40, 'the widened Stop? button is reported'); await pill('listening'); await pause(400);
  eq((await pillLayout()).button, null); });
check('the screen button sits before stop and opens its native menu even with capture Off', async () => { await pill('meeting-recording'); await pause(400);
  eq((await pillLayout()).screenButton, null, 'no screenSwitch, no monitor button'); await pill('meeting-screen-button'); await pause(400); const layout = await pillLayout();
  ok([28, 29].includes(layout.screenButton.width), `width ${layout.screenButton.width}`); eq(layout.screenButton.height, 28);
  eq(layout.screenButton.y, layout.button.y, 'on one line with stop');
  ok(layout.button.x - (layout.screenButton.x + layout.screenButton.width) <= 5, 'right before the stop button'); ok(layout.screenButton.x > layout.pill.x, 'inside the pill');
  eq(await attr('.screen-btn', 'aria-label'), 'Screen recording'); await emit(['pill://pointer', { hover: true, pressed: false, target: 'screen' }]);
  eq(await count('.screen-btn.hover'), 1); eq(await count('.stop.hover'), 0); await emit(['pill://pointer', { hover: true, pressed: false }]);
  eq(await count('.stop.hover'), 1, 'no target means the stop window, as before'); await click('.screen-btn'); eq(await inPage(() => window.__pillMock.screenMenu.opened), 1);
  await pill('meeting-screen-off', 'nl'); await pause(400); eq(await attr('.screen-btn', 'aria-label'), 'Schermopname'); ok((await pillLayout()).screenButton); });
check('the screen notices read right in both languages, with the screen glyph', async () => {
  const notices = {
    'meeting-video-dropped': ['Video stopped: disk almost full', 'Video gestopt: schijf bijna vol'],
    'meeting-video-dropped-encoder': ['Video stopped: no encoder', 'Video gestopt: geen encoder'],
    'meeting-video-dropped-device': ['Video stopped: graphics card', 'Video gestopt: videokaart'],
    'meeting-frames-dropped': ['Screen stopped: disk almost full', 'Scherm gestopt: schijf bijna vol'],
    'meeting-screen-failed': ['Screen recording stopped', 'Schermopname gestopt'], 'meeting-screen-permission': ['Screen Recording is off', 'Schermopname staat uit'],
    'meeting-screen-moved': ['Screen: DELL U2720Q', 'Scherm: DELL U2720Q']
  };
  for (const [state, labels] of Object.entries(notices))
    for (const [i, lang] of ['en', 'nl'].entries()) {
      await pill(state, lang); eq(await text(LABEL), labels[i], `${state} in ${lang}`); eq(await count('.ind [data-icon="screen"]'), 1, `${state} shows the screen glyph`); }
  eq(await count('.ind.tone-text2'), 1, 'a move is news, not a warning'); });
check('the silent-call notice reads right in both languages, with the info glyph in orange', async () => {
  for (const [lang, label] of [['en', 'No sound from the call'], ['nl', 'Geen geluid van het gesprek']]) {
    await pill('meeting-call-silent', lang); eq(await text(LABEL), label, `in ${lang}`); eq(await count('.ind [data-icon="info"]'), 1, `the info glyph in ${lang}`);
    eq(await count('.ind.tone-orange'), 1, `orange in ${lang}`); } });
check('a meeting snapshot with an unknown screen mode is ignored', async () => {
  const meeting = { state: 'recording', atMs: 1000, screen: '4k', screenSwitch: true, compact: false, confirmStop: false, stopEnabled: true, rukooConnected: true };
  await pill('meeting-recording');
  await emit(['pill://snapshot', { seq: 900, visible: true, phase: 'meeting', activity: 'dictate', notice: { key: 'pill.screenFailed', args: {} }, meeting,
    edge: 'bottom', theme: 'dark', locale: 'en' }]);
  await pause(300); eq(await text(LABEL), 'Recording'); });
check('two clicks stop a meeting; one only asks', async () => { await pill('meeting-recording'); await click('.stop'); await wait('.stop.confirm');
  eq(await text('.stop-label'), 'Stop?'); await click('.stop'); await wait('.label:text("Saving")'); });
check('a snapshot with the wrong shape is ignored, an older one too', async () => { await pill('listening');
  await emit(['pill://snapshot', { seq: 999, visible: true, phase: 'exploding' }],
    ['pill://snapshot', { seq: 0, visible: false, phase: 'hidden', activity: 'dictate', edge: 'bottom', theme: 'dark', locale: 'en' }]);
  await pause(300); eq(await text(LABEL), 'Listening'); });
check('an unknown notice falls back instead of breaking the pill', async () => { await pill('listening');
  await emit(['pill://snapshot', { seq: 50, visible: true, phase: 'error', activity: 'dictate', notice: { key: 'pill.error.fromTheFuture', args: {} }, edge: 'bottom',
    theme: 'dark', locale: 'en' }]);
  await wait('.label.error:text("Try again")'); });
check('the meeting clock ticks from atMs and shows hours from an hour on', async () => { await pill('meeting-long'); const first = await text('.time'); like(first, /^1:02:3\d$/);
  await pause(1200); differ(await text('.time'), first); });
check('recording indicators stay still while brief working states step at 4 Hz without infinite CSS animations', async () => {
  const looping = () => page.locator('.pill').evaluate((node) => node.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations === Infinity).length);
  const bars = () => page.$$eval('.bar', (nodes) => nodes.map((bar) => bar.style.transform).join(','));
  for (const state of ['meeting-recording', 'meeting-compact']) { await pill(state); await wait('.pill'); eq(await looping(), 0, state); }
  for (const state of ['transcribing', 'rewriting', 'meeting-saving']) {
    await pill(state); await wait(LABEL); eq(await looping(), 0, `${state} should not run a display-rate CSS loop`); const first = await bars(); await pause(350);
    differ(await bars(), first, `${state} should step for liveness`); } });
check('with reduced motion the level still shows, in three steps', async () => {
  const animations = () => page.$$eval('.bar', (nodes) => nodes.map((bar) => getComputedStyle(bar).animationName)); await page.emulateMedia({ reducedMotion: 'reduce' });
  try {
    await pill('listening-sound'); await pause(1500); const scales = await page.$$eval('.bar', (nodes) => nodes.map((bar) => bar.style.transform));
    ok(scales.every((s) => ['scaleY(0.35)', 'scaleY(0.6)', 'scaleY(1)'].includes(s)), scales.join());
    eq(await page.$eval('.bar', (bar) => getComputedStyle(bar).animationName), 'none');
    for (const state of ['arming', 'no-audio', 'transcribing']) { await pill(state); same([...new Set(await animations())], ['none'], `${state} still animates`); }
  } finally { await page.emulateMedia({ reducedMotion: null }); } });
const filter = process.argv[2]; const selected = filter ? checks.filter(({ name }) => name.includes(filter)) : checks;
async function main() {
  session = await launch(); ({ page } = session); let failed = 0;
  try {
    const errors = []; page.on('pageerror', (e) => errors.push(e.message)); await session.size(760, 680);
    for (const { name, run } of selected) {
      errors.length = 0;
      try { await run(); same(errors, [], 'page errors'); console.log(`ok   ${name}`); } catch (error) {
        failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').join('\n     ')}`);
      }
    }
  } finally { await session.close(); }
  console.log(`${selected.length - failed} of ${selected.length} checks passed`); process.exitCode = failed ? 1 : 0;
}
main().catch((error) => { console.error(error); process.exit(1); });
