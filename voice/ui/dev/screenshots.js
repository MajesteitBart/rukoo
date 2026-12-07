// Screenshots of every pill state and every Settings page, in light and dark, English and Dutch, from the mocks; verification evidence
// for the GitHub issue that never goes into Git. Settings pages are captured at their full height, at 760 or 480 CSS pixels wide.
//   node voice/ui/dev/screenshots.js <outDir> [--scale 1.5] [--only pill|settings]
'use strict';
const fs = require('fs');
const path = require('path');
const { launch } = require('./serve.js');
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const out = path.resolve(args.find((arg, i) => !arg.startsWith('--') && !['--scale', '--only'].includes(args[i - 1])) || 'tmp/voice-ui-shots');
const scale = Number(option('--scale')) || 1.5;
const only = option('--only');
const THEMES = ['light', 'dark'];
const LANGS = ['en', 'nl'];
const PILL_STATES = [
  'arming', 'listening', 'listening-sound', 'listening-edit', 'no-audio', 'warning', 'transcribing', 'loading-model', 'rewriting', 'inserted', 'inserted-one', 'rewrote',
  'nothing-heard', 'error-offline', 'error-no-key', 'error-auth', 'error-timeout', 'error-mic', 'error-model', 'error-model-missing', 'error-blocked', 'error-accessibility',
  'error-select-text', 'error-selection-too-long', 'error-generic', 'meeting-recording', 'meeting-compact', 'meeting-long', 'meeting-paused', 'meeting-confirm', 'meeting-hover',
  'meeting-saving', 'meeting-failed', 'meeting-mic-lost', 'meeting-mic-back', 'meeting-video-dropped', 'meeting-video-dropped-encoder', 'meeting-video-dropped-device',
  'meeting-frames-dropped', 'meeting-screen-failed', 'meeting-screen-permission', 'meeting-screen-stopped', 'meeting-call-silent', 'meeting-screen-moved',
  'meeting-screen-button', 'meeting-screen-off', 'meeting-screen-change-failed', 'meeting-screen-hover', 'meeting-dictating'];
const SETTINGS_PAGES = ['main', 'transcription', 'dictionary', 'fillers', 'rewriting', 'meetingTranscription', 'speakers', 'storage', 'rukoo', 'import'];
const MT = 'page=meetingTranscription&meetingModel=';
const SCENARIOS = [
  ...['fresh', 'busy', 'failed', 'dev'].map((scenario) => [`main-${scenario}`, `page=main&scenario=${scenario}`]), ['main-cloud', 'page=meetings&scenario=cloud'],
  ['transcription-missing', 'page=transcription&scenario=fresh'], ['transcription-downloading', 'page=transcription&scenario=busy'],
  ['transcription-failed', 'page=transcription&scenario=failed'], ['transcription-cloud', 'page=transcription&scenario=cloud'],
  ['meeting-transcription-consent', 'page=meetingTranscription&scenario=cloud'], ['dictionary-empty', 'page=dictionary&scenario=fresh'],
  ['rukoo-not-running', 'page=rukoo&scenario=fresh'], ['rukoo-outdated', 'page=rukoo&scenario=busy'], ['import-never', 'page=import&scenario=fresh'],
  ['import-dev', 'page=import&scenario=dev'], ['import-cloud', 'page=import&scenario=cloud'], ['main-screen', 'page=meetings&features=screen'],
  ['main-screen-limits', 'page=meetings&noEncoder=1&noOcr=1'], ['main-screen-unavailable', 'page=meetings&screenUnavailable=1'],
  ['storage-screen', 'page=storage&features=screen'], ['main-speakers-cpu', 'page=meetings&speakers=cpu'], ['permissions', 'page=permissions&platform=macos'],
  ['permissions-denied', 'page=permissions&platform=macos&permissions=denied'],
  ...['ready', 'off', 'cpu', 'model', 'modelDamaged', 'runtime', 'notPublished', 'runtimeFailed', 'platform', 'key', 'consent', 'mistral', 'stopped'].map((speakers) => [
    `speakers-${speakers}`, `page=speakers&speakers=${speakers}`]),
  ['meetingTranscription-stream', 'page=meetingTranscription&speakers=consent'], ['meetingTranscription-diarization-nemotron', `${MT}batch&diarization=nemotron`],
  ['meetingTranscription-diarization-pyannote', `${MT}batch&diarization=pyannote`],
  ['meetingTranscription-diarization-pyannote-nokey', `${MT}orukeet&diarization=pyannote-nokey`],
  ['meetingTranscription-diarization-pyannote-batch', `${MT}orukeet&diarization=pyannote-batch`],
  ['meetingTranscription-diarization-orukeet-pyannote', `${MT}orukeet&diarization=pyannote`], ['meetingTranscription-diarization-builtin', `${MT}realtime&diarization=nemotron`],
  ['meetingTranscription-diarization-builtin-pyannote', `${MT}realtime&diarization=pyannote`],
  ['speakers-diarization-nemotron', 'page=speakers&meetingModel=orukeet&diarization=nemotron'],
  ['speakers-diarization-pyannote', 'page=speakers&meetingModel=orukeet&diarization=pyannote'],
  ['speakers-diarization-builtin', 'page=speakers&meetingModel=realtime&diarization=nemotron'],
  ['main-speakers-pyannote', 'page=meetings&meetingModel=batch&diarization=pyannote'], ['later-main', 'page=meetings&later=1'], ['later-speakers', 'page=speakers&later=1'],
  ...['fresh', 'tested', 'on', 'live', 'retrying', 'failing', 'paused', 'unavailable', 'key', 'restore', 'restore-failed', 'pulled', 'pulling', 'pull-failed', 'cached'].map(
    (sync) => [`storage-sync-${sync}`, `page=storage&sync=${sync}`])
];
const NARROW = [
  ['main', 'page=main&scenario=busy'], ['main-screen-limits', 'page=meetings&noEncoder=1&noOcr=1'], ['permissions', 'page=permissions&platform=macos'],
  ['permissions-denied', 'page=permissions&platform=macos&permissions=denied'], ['transcription', 'page=transcription&scenario=busy'],
  ['meeting-transcription', 'page=meetingTranscription&scenario=cloud'], ['meeting-transcription-stream', 'page=meetingTranscription&speakers=consent'],
  ['meeting-transcription-diarization-nemotron', `${MT}batch&diarization=nemotron`], ['meeting-transcription-diarization-pyannote', `${MT}batch&diarization=pyannote-batch`],
  ['meeting-transcription-diarization-builtin', `${MT}realtime&diarization=pyannote`], ['meeting-transcription-diarization-orukeet-pyannote', `${MT}orukeet&diarization=pyannote`],
  ['speakers-diarization-pyannote', 'page=speakers&meetingModel=orukeet&diarization=pyannote-nokey'], ['speakers-cpu', 'page=speakers&speakers=cpu'],
  ['speakers-mistral', 'page=speakers&speakers=mistral'], ['dictionary', 'page=dictionary'], ['rukoo', 'page=rukoo'], ['import', 'page=import&scenario=cloud'],
  ['storage-sync-failing', 'page=storage&sync=failing'], ['storage-sync-key', 'page=storage&sync=key'], ['storage-sync-restore', 'page=storage&sync=restore']
];
const CARD = '.page-inner .card';
const HOTKEY = '[data-a="choose:dictation.hotkey"]';
const DIARIZATION = '[data-section="diarization-provider"]';
const LIVE = `${DIARIZATION} [data-a="toggle:meetings.liveSpeakers"]`;
const PROVIDER = '[data-field="diarization.provider"]';
const API_KEY = '[data-field="diarization.apiKey"]';
const TEST_KEY = '[data-a="diarization-test"]';
const REMOVE_KEY = '[data-a="remove-key:diarization"]';
const BACK = '[data-a="back"]';
const SPEAKERS_PYANNOTE = 'page=speakers&meetingModel=batch&diarization=pyannote';
async function main() {
  const { page, size, base, close } = await launch([`--force-device-scale-factor=${scale}`]);
  const problems = [], saved = [];
  try {
    page.on('pageerror', (e) => problems.push(`${page.url()}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && problems.push(`${page.url()}: ${m.text()}`));
    const shot = async (file, options = {}) => { fs.mkdirSync(path.dirname(file), { recursive: true }); await page.screenshot({ path: file, ...options }); saved.push(file); };
    const pause = (ms) => page.waitForTimeout(ms), wait = (selector, options) => page.waitForSelector(selector, options), click = (selector) => page.click(selector);
    const fill = (selector, value) => page.fill(selector, value), select = (selector, value) => page.selectOption(selector, value), esc = () => page.keyboard.press('Escape');
    const waitClick = async (selector) => { await wait(selector); await click(selector); };
    const liveOff = () => page.waitForFunction(() => window.__settingsMockState().config.meetings.liveSpeakers === false);
    const fitHeight = async (width = 760) => {
      const height = await page.evaluate((sel) => Math.ceil(document.querySelector(sel).scrollHeight), '.page-inner');
      await size(width, Math.min(4000, height + 52 + 4 + 48)); await pause(250);
    };
    const gallery = async (query, name, reducedMotion) => {
      await size(1240, 1000); if (reducedMotion) await page.emulateMedia({ reducedMotion });
      await page.goto(`${base}dev/gallery.html?${query}`); await pause(1800); await shot(path.join(out, 'pill', name), { fullPage: true });
    };
    const settings = async (file, query, width = 760) => {
      await size(width, 680); await page.goto(`${base}settings.html?mock=1&${query}`); await wait(CARD); await pause(500); await fitHeight(width); await shot(file);
    };
    const scope = (theme, lang, prefix = '') => {
      const capture = (name) => shot(path.join(out, 'settings', `${prefix}${theme}-${lang}`, `${name}.png`));
      const at = async (query, width) => { if (width) await size(width, 680); await page.goto(`${base}settings.html?mock=1&${query}&theme=${theme}&lang=${lang}`); };
      const fitted = async (name) => { await fitHeight(); await capture(name); };
      const dialog = async (selector, name, opened) => { await click(selector); if (opened) await wait(opened); await pause(300); await capture(name); await esc(); };
      return { at, capture, fitted, dialog };
    };
    if (only !== 'settings') {
      for (const theme of THEMES)
        for (const lang of LANGS) {
          const query = `theme=${theme}&lang=${lang}&backdrop=1`;
          await size(384, 100);
          for (const state of PILL_STATES) {
            await page.goto(`${base}pill.html?mock=${state}&${query}`); await wait('.pill'); await pause(650);
            await shot(path.join(out, 'pill', `${theme}-${lang}`, `${state}.png`));
          }
          for (const state of ['meeting-recording', 'meeting-confirm', 'meeting-screen-button']) {
            await page.goto(`${base}pill.html?mock=${state}&${query}&hit=1`); await pause(700); await shot(path.join(out, 'pill', `${theme}-${lang}`, `${state}-hit.png`));
          }
          await gallery(`theme=${theme}&lang=${lang}`, `gallery-${theme}-${lang}.png`);
        }
      await gallery('theme=dark&lang=en', 'gallery-dark-en-reduced-motion.png', 'reduce');
      await page.emulateMedia({ reducedMotion: null });
    }
    if (only !== 'pill') {
      for (const theme of THEMES)
        for (const lang of LANGS) {
          for (const [name, query] of [...SETTINGS_PAGES.map((name) => [name, `page=${name}`]), ...SCENARIOS])
            await settings(path.join(out, 'settings', `${theme}-${lang}`, `${name}.png`), `${query}&theme=${theme}&lang=${lang}`);
          const { at, dialog } = scope(theme, lang);
          await at('page=main&platform=macos', 760); await wait(HOTKEY); await dialog(HOTKEY, 'dictation-key-macos');
          await dialog('[data-a="choose:meetings.stopKey"]', 'stop-key-macos');
        }
      for (const [theme, lang] of [['dark', 'nl'], ['light', 'en'], ['light', 'nl']])
        for (const [name, query] of NARROW) await settings(path.join(out, 'settings', `narrow-${theme}-${lang}`, `${name}.png`), `${query}&theme=${theme}&lang=${lang}`, 480);
      for (const [theme, lang] of [['dark', 'en'], ['light', 'nl']]) {
        const { at, capture, fitted, dialog } = scope(theme, lang, 'dialogs-');
        await at('page=main&scenario=busy', 760); await wait(CARD); await dialog(HOTKEY, 'dictation-key');
        await dialog('[data-a="licenses"]', 'licenses');
        await at('page=speakers&speakers=runtimeFailed'); await wait('[data-a^="speakers-details"]'); await dialog('[data-a^="speakers-details"]', 'speakers-error-details');
        await at('page=import'); await wait(CARD); await dialog('[data-a="import"]', 'import-again');
        await at('page=rewriting'); await waitClick('[data-a="refresh:rewriting"]'); await pause(1000); await fill('[data-field="rewriting.model"]', 'fail');
        await click('[data-a="save:rewriting"]'); await pause(900); await fitted('rewriting-save-failed');
        await size(760, 680); await dialog('[data-a="details:rewriting"]', 'rewriting-error-details');
        await at('page=dictionary'); await waitClick('[data-a="dict-mode"]'); await fill('[data-field="dict.from"]', 'rukoo'); await click('[data-a="dict-add"]'); await pause(200);
        await capture('dictionary-error');
        await at(`${MT}orukeet&diarization=pyannote-nokey`, 760); await wait(API_KEY); await fill(API_KEY, 'pk-example'); await click(TEST_KEY);
        await wait(`${DIARIZATION} .form-status.bad`); await fitted('diarization-test-failed');
        await fill(API_KEY, 'pk-ok'); await click(TEST_KEY); await wait(`${DIARIZATION} .form-status.ok`); await capture('diarization-test-ok');
        await at(`${MT}orukeet&diarization=pyannote`, 760); await wait(PROVIDER); await select(PROVIDER, 'nemotron'); await pause(200);
        await fitted('diarization-nemotron-unsaved');
        await at(`${MT}orukeet&diarization=pyannote`, 760); await waitClick(LIVE); await liveOff(); await select(PROVIDER, 'nemotron'); await click(LIVE);
        await wait(`${LIVE}[aria-checked="true"]`); await fitted('diarization-live-staged');
        await size(760, 680); await dialog(BACK, 'diarization-leave', '.dialog');
        await at(SPEAKERS_PYANNOTE); await wait(REMOVE_KEY); await dialog(REMOVE_KEY, 'diarization-remove-key', '.dialog');
        await at(`${MT}batch&diarization=pyannote`); await wait('[data-form="meetings"] .builtin-line'); await pause(300); await capture('meeting-transcription-batch-viewport');
        await select('[data-field="meetings.provider"]', 'orukeet'); await select('[data-field="diarization.model"]', 'precision-2'); await click('[data-a="save:diarization"]');
        await wait(`${DIARIZATION} .form-status.ok`); await fitted('diarization-transcription-draft');
        await at(`${MT}batch&diarization=pyannote`, 760); await waitClick(LIVE); await liveOff();
        await fill('[data-field="meetings.model"]', 'voxtral-mini-transcribe-realtime-latest'); await wait('[data-form="meetings"] .builtin-line[data-built-in="true"]');
        await fitted('diarization-realtime-draft');
        await at(SPEAKERS_PYANNOTE, 480); await wait(REMOVE_KEY); await dialog(REMOVE_KEY, 'diarization-remove-key-narrow', '.dialog');
        await select(PROVIDER, 'nemotron'); await dialog(BACK, 'diarization-leave-narrow', '.dialog');
      }
      for (const theme of THEMES)
        for (const lang of LANGS) {
          const { at, capture, fitted, dialog } = scope(theme, lang, 'sync-');
          const storage = async (sync) => { await at(`page=storage&sync=${sync}`, 760); await wait('[data-section="sync"]'); };
          const test = async (bucket, result) => {
            await fill('[data-field="storage.sync.bucket"]', bucket); await page.locator('[data-field="storage.sync.bucket"]').blur();
            await click('[data-a="sync-test"]'); await wait(`.form-status.${result}`);
          };
          await storage('on'); await click('[data-a="sync-key-show"]'); await wait('.recovery-key'); await pause(300); await capture('key-show');
          await click('[data-copy]'); await pause(200); await capture('key-copied'); await esc();
          await click('[data-a="sync-key-use"]'); await wait('.recovery-input'); await pause(300); await capture('key-use');
          await fill('.recovery-input', 'RKV1-00000-00000-00000-00000-00000-00000-00000-00000-00000-00000-00000'); await click('.dialog .buttons .btn.primary');
          await wait('.dialog-error:not([hidden])'); await capture('key-use-in-use'); await esc();
          await click('[data-a="sync-key-show"]'); await wait('.recovery-key'); await page.evaluate(() => window.__settingsMockEdit((s) => (s.sync.screenRecording = true)));
          await wait('.recovery-key', { state: 'detached' }); await pause(300); await capture('key-closed-by-screen-recording');
          await storage('tested'); await test('fail', 'bad'); await fitted('test-failed');
          await size(760, 680); await dialog('[data-a="sync-details:test"]', 'test-failed-details');
          await test('shared', 'ok'); await fitted('test-other-keys');
        }
    }
  } finally { await close(); }
  console.log(`${saved.length} screenshots in ${out}`);
  if (problems.length) {
    console.log(`Page errors:\n${[...new Set(problems)].join('\n')}`);
    process.exitCode = 1;
  }
}
main().catch((error) => { console.error(error); process.exit(1); });
