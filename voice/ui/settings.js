// Rukoo Voice Settings: grouped cards whose rows change a value in place or open a sub-page. Renders settings_state() and the
// settings://state events and sends changes back (voice/ui/API.md); a saved secret only ever comes back as a "Key saved" flag.
// A provider's API key is entered once, on the API keys page, and every feature on that provider uses it; the provider forms only say whether there is one.
// ?page=<page> or settings://page opens a sub-page, ?page=<group> scrolls the top page to that group.
import { loadCatalogs, setLanguage, language, t, tHtml, esc, localize, list, bytes, dateTime, languageName } from './lib/i18n.js';
import { connect, invoke, listen, params, mocked } from './lib/bridge.js';
import { icons } from './lib/icons.js';
const LATER = mocked && params.get('later') === '1';
const feature = (name) => LATER || state?.features?.[name] === true;
const HOTKEYS = ['right alt', 'right ctrl', 'right shift', 'f13', 'f14', 'f15', 'pause', 'scroll lock'];
const MAC_HOTKEYS = ['right alt', 'right command', 'right shift'];
const KEY_ORDER = ['right alt', 'right command', 'right ctrl', 'right shift', 'f13', 'f14', 'f15', 'pause', 'scroll lock'];
const KEY_NAMES = { 'right alt': 'settings.keys.rightAlt', 'right ctrl': 'settings.keys.rightCtrl', 'right shift': 'settings.keys.rightShift', pause: 'settings.keys.pause',
  'scroll lock': 'settings.keys.scrollLock' };
const MAC_KEY_NAMES = { 'right alt': 'settings.keys.rightOption', 'right command': 'settings.keys.rightCommand', 'right ctrl': 'settings.keys.rightControl' };
const KEY_ROLES = { 'dictation.hotkey': 'settings.keys.usedDictation', 'dictation.rewriteHotkey': 'settings.keys.usedRewrite', 'meetings.stopKey': 'settings.keys.usedStop' };
const KEY_TITLES = { 'dictation.hotkey': 'settings.dictation.key', 'dictation.rewriteHotkey': 'settings.rewriting.key', 'meetings.stopKey': 'settings.meetings.stopKey' };
const SPOKEN_LANGUAGES = ['auto', 'en', 'nl', 'de', 'fr', 'es', 'it', 'pt', 'pl', 'ja', 'zh'];
const UI_LANGUAGES = [['en', 'English'], ['nl', 'Nederlands']];
const THEMES = [['system', 'common.system'], ['light', 'settings.theme.light'], ['dark', 'settings.theme.dark']];
const EDGES = [['bottom', 'settings.pill.bottom'], ['top', 'settings.pill.top']];
const RETENTION = [['days7', 'settings.retention.days7'], ['keep', 'settings.retention.keep'], ['after_transcription', 'settings.retention.afterTranscription']];
const TONES = [['auto', 'settings.tone.auto'], ['professional', 'settings.tone.professional'], ['casual', 'settings.tone.casual'], ['friendly', 'settings.tone.friendly'],
  ['concise', 'settings.tone.concise']];
const SCREEN = [['off', 'common.off'], ['frames', 'settings.meetings.screenFrames'], ['video', 'settings.meetings.screenVideo']];
const SYNC_RETENTION = [['keep', 'settings.sync.retentionKeep'], ['days365', 'settings.sync.retentionYear'], ['days90', 'settings.sync.retention90']];
const SYNC_CACHE = [['gb2', 'settings.sync.cache2'], ['gb5', 'settings.sync.cache5'], ['gb20', 'settings.sync.cache20']];
const SYNC_ERRORS = { endpoint: 'settings.sync.error.endpoint', network: 'settings.sync.error.network', auth: 'settings.sync.error.auth', bucket: 'settings.sync.error.bucket',
  clock: 'settings.sync.error.clock', permission: 'settings.sync.error.permission', no_secret: 'settings.sync.error.noSecret',
  key_denied: 'settings.sync.error.keyDenied', failed: 'settings.sync.error.failed' };
const KEY_ERRORS = { invalid_value: 'settings.sync.keyInvalid', key_in_use: 'settings.sync.keyInUse', recording_screen: 'settings.sync.keyScreen' };
const SYNC_FIELDS = ['service', 'endpoint', 'region', 'bucket', 'prefix', 'accessKeyId'];
const SYNC_ENDPOINTS = { upcloud: 'https://….upcloudobjects.com', r2: 'https://….r2.cloudflarestorage.com', other: 'https://' };
const FILLER_WORDS = { en: ['uh', 'uhh', 'um', 'umm', 'uhm', 'erm', 'er', 'mhm'], nl: ['uh', 'uhm', 'eh', 'ehm', 'euh', 'euhm', 'hm'], de: ['äh', 'ähm', 'ehm', 'hm', 'mh'],
  fr: ['euh', 'heu', 'hum'], es: ['eh', 'em', 'ehm', 'este'] };
const FILLER_SAMPLE = 'Um, I think, uh, we should ehm ship it on Tuesday. Er is nog één ding.';
const BRANDS = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', mistral: 'Mistral', ollama: 'Ollama', openrouter: 'OpenRouter' };
const ORUKEET_MODEL = 'orukeet-onnx-int8';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const PROVIDER_FORMS = ['transcription', 'rewriting', 'meetings'];
// Each provider form's feature: its title, its name inside a sentence and its page. Written out in full for the i18n test.
const FEATURES = {
  transcription: { title: 'settings.groups.dictation', name: 'settings.keys.feature.transcription', page: 'transcription' },
  rewriting: { title: 'settings.dictation.rewriting', name: 'settings.keys.feature.rewriting', page: 'rewriting' },
  meetings: { title: 'settings.meetingTranscription.title', name: 'settings.keys.feature.meetings', page: 'meetingTranscription' }
};
const SPEAKER_REASONS = {
  off: 'settings.speakers.reason.off', platform: 'settings.speakers.reason.platform', cpu: 'settings.speakers.reason.cpu', runtime: 'settings.speakers.reason.runtime',
  notPublished: 'settings.speakers.reason.notPublished', runtimeFailed: 'settings.speakers.reason.runtimeFailed', model: 'settings.speakers.reason.model',
  modelDamaged: 'settings.speakers.reason.modelDamaged', key: 'settings.speakers.reason.key', consent: 'settings.speakers.reason.consent'
};
const PYANNOTE_REASONS = { key: 'settings.diarization.reason.key', consent: 'settings.diarization.reason.consent', config: 'settings.diarization.reason.config' };
const POST_REASONS = { cpu: 'settings.diarization.reason.cpu', notPublished: 'settings.diarization.reason.notPublished' };
const SPEAKER_DETAILS = new Set(['runtimeFailed', 'modelDamaged']);
const DIARIZATION_LABELS = { nemotron: 'settings.diarization.nemotron', pyannote: 'settings.diarization.pyannote' };
const PYANNOTE_DEFAULTS = {
  id: 'pyannote', local: false, endpoint: 'https://api.pyannote.ai/v1', models: ['precision-3', 'precision-2', 'community-1'], defaultModel: 'precision-3', liveModel: 'live-1'
};
const ENGINE_NAMES = { mistral: 'Mistral Realtime', nemotron: 'Nemotron', pyannote: 'pyannoteAI' };
const DIARIZATION_TEST_ERRORS = { auth: 'settings.diarization.testError.auth', network: 'settings.diarization.testError.network', timeout: 'settings.diarization.testError.timeout',
  provider: 'settings.diarization.testError.provider', config: 'settings.diarization.testError.config' };
const CPU_FEATURE_NAMES = { avx2: 'AVX2', fma: 'FMA', f16c: 'F16C', bmi2: 'BMI2', neon: 'NEON', dotprod: 'DotProd', fp16: 'FP16' };
const PAGES = ['main', 'keys', 'transcription', 'dictionary', 'fillers', 'rewriting', 'meetingTranscription', 'speakers', 'storage', 'rukoo', 'import'];
const GROUP_ANCHORS = ['status', 'rolling', 'dictation', 'meetings', 'general', 'permissions', 'about'];
const PERMISSIONS = [['microphone', 'settings.permissions.microphone', 'settings.permissions.microphoneWhy'],
  ['systemAudio', 'settings.permissions.systemAudio', 'settings.permissions.systemAudioWhy'],
  ['inputMonitoring', 'settings.permissions.inputMonitoring', 'settings.permissions.inputMonitoringWhy'],
  ['accessibility', 'settings.permissions.accessibility', 'settings.permissions.accessibilityWhy'],
  ['screenRecording', 'settings.permissions.screenRecording', 'settings.permissions.screenRecordingWhy']];
const PERMISSION_STATES = {
  granted: ['ok', 'settings.permissions.state.on'], notAsked: ['off', 'settings.permissions.state.notAsked'], unknown: ['off', 'settings.permissions.state.unknown']
};
const DICTATION_STATUS = { ready: ['ok', 'settings.status.ready'], loadingModel: ['busy', 'settings.status.loadingModel'], modelMissing: ['bad', 'settings.status.modelMissing'],
  noKey: ['bad', 'settings.status.noKey'] };
// A feature's state on the API keys page, to its text.
const FEATURE_STATES = { ...DICTATION_STATUS, noMic: ['bad', 'settings.status.noMic'], consent: ['busy', 'settings.keys.state.consent'], off: ['off', 'common.off'] };
const RUKOO_STATUS = {
  connected: ['ok', 'settings.rukoo.connected'], rukooOutdated: ['busy', 'settings.rukoo.rukooOutdated'], voiceOutdated: ['busy', 'settings.rukoo.voiceOutdated'],
  refused: ['bad', 'settings.rukoo.refused']
};
const UPDATE_LABELS = { checking: 'settings.updates.checking', available: 'settings.updates.available', upToDate: 'settings.updates.upToDate', failed: 'settings.updates.failed' };
const MODEL_STAGES = { downloading: 'settings.model.downloading', verifying: 'settings.model.verifying', extracting: 'settings.model.extracting' };
const MODEL_ACTIVE = {
  loaded: 'settings.model.state.loaded', unloaded: 'settings.model.state.unloaded', loading: 'settings.model.state.loading', error: 'settings.model.state.error'
};
const PAIR_CHOICES = {
  'ui.pillEdge': ['settings.pill.edge', EDGES], 'meetings.retention': ['settings.meetings.retention', RETENTION], 'rewriting.tone': ['settings.rewriting.tone', TONES],
  'ui.theme': ['settings.general.theme', THEMES]
};
const page = document.getElementById('page');
let state = null, stack = ['main'], rendered = new Map(), pressing = false, redrawAfterPress = null, previewTimer = 0;
let preview = { text: '', for: '' }, dictionary = { correcting: false, error: '' }, tokenDone = false, importStatus = null, idleError = false;
let syncTest = null, syncTestRun = 0, secretVersion = 0, syncReplacing = false, keyDialog = null, diarizationTest = null, diarizationTestRun = 0;
const drafts = {}, formStatus = {}, modelLists = {}, syncPending = new Set(), syncRefused = new Set();
// API keys: the providers whose key field the user opened, the last save per provider, and whether the dictation offer under a field is ticked.
const keyEditing = new Set();
let keyStatus = {}, keyAlso = {};
const current = () => stack[stack.length - 1];
const getPath = (object, key) => key.split('.').reduce((value, part) => (value == null ? undefined : value[part]), object);
function setPath(object, key, value) { const parts = key.split('.'), last = parts.pop(); parts.reduce((target, part) => (target[part] ??= {}), object)[last] = value; }
const splitField = (field) => [field.split('.')[0], field.split('.').slice(1).join('.')];
const draft = (form) => (drafts[form] ??= {});
const macos = () => state?.platform === 'macos';
function keyName(key) {
  const name = macos() ? MAC_KEY_NAMES[key] || KEY_NAMES[key] : KEY_NAMES[key];
  return key === 'off' || !key ? t('common.off') : name ? t(name) : key.toUpperCase();
}
const kbd = (key) => `<kbd>${esc(keyName(key))}</kbd>`;
const labelOf = (pairs, value) => { const found = pairs.find(([v]) => v === value); return found ? t(found[1]) : String(value ?? ''); };
const providerLabel = (id, target) => (id === 'custom' ? t('settings.provider.custom')
  : id === 'orukeet' ? t(target === 'meetings' ? 'settings.provider.orukeetMeetings' : 'settings.provider.orukeet') : BRANDS[id] || id);
function hostOf(endpoint) { try { return new URL(endpoint).hostname.toLowerCase(); } catch { return ''; } }
const remoteHost = (endpoint, near) => { const host = hostOf(endpoint); return !host || !near.has(host); };
const cut = (text, n = 180) => (text && text.length > n ? `${text.slice(0, n - 1)}…` : text || '');
const errorText = (error) => error?.message || String(error);
const failedTest = (asked, error) => ({ kind: 'failed', for: asked, code: error?.code, message: errorText(error) });
const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const focusField = (field) => page.querySelector(`[data-field="${field}"]`)?.focus();
const status = (tone, text) => `<span class="status" data-tone="${tone}"><span class="dot"></span><span>${esc(text)}</span></span>`;
function statusOf(table, value, fallback) { const [tone, key] = Object.hasOwn(table, value) ? table[value] : fallback; return status(tone, t(key)); }
function row({ title, desc, descHtml, value, valueClass = '', action, toggle, lead = '', side = '', cls = '', disabled = false, below = '' }) {
  const text = `<div class="text"><div class="title">${esc(title)}</div>${descHtml ? `<div class="desc">${descHtml}</div>` : desc ? `<div class="desc">${esc(desc)}</div>` : ''}${
    value ? `<div class="value ${valueClass}">${esc(value)}</div>` : ''}${below}</div>`;
  if (!action) return `<div class="row static ${cls}">${lead}${text}${side}</div>`;
  const sw = toggle === undefined ? '' : `<span class="switch ${toggle ? 'on' : ''}" aria-hidden="true"></span>`;
  const role = toggle === undefined ? '' : `role="switch" aria-checked="${toggle}"`;
  return `<button class="row ${cls}" data-a="${esc(action)}" ${role} ${disabled ? 'disabled' : ''}>${lead}${text}${side}${sw}</button>`;
}
const toggleRow = (key, title, desc) => row({ title: t(title), desc: desc ? t(desc) : '', toggle: getPath(state.config, key), action: `toggle:${key}` });
const chooseRow = (key, title, value, desc) => row({ title: t(title), desc: desc ? t(desc) : '', value, action: `choose:${key}` });
const groupTitle = (title, id = '') => `<div class="settings-group-title" ${id ? `id="group-${id}"` : ''}>${esc(title || '')}</div>`;
const card = (body, cls = '') => `<div class="card ${cls}">${body}</div>`;
const paragraph = (text, cls = '') => `<p class="settings-text${cls ? ` ${cls}` : ''}">${esc(text)}</p>`;
const section = (id, html) => ({ id, html });
const notes = (...texts) => texts.filter(Boolean).map((text) => `<div class="desc note">${icons.info}<span>${esc(text)}</span></div>`).join('');
const leadIcon = (cls, icon) => `<span class="lead${cls ? ` ${cls}` : ''}">${icons[icon]}</span>`;
const smallBtn = (action, label, cls = 'secondary', icon = '') => `<button class="btn sm ${cls}" data-a="${action}">${icon}${esc(label)}</button>`;
const detailsBtn = (action) => `<button class="link-btn" data-a="${action}">${esc(t('common.errorDetails'))}</button>`;
const syncDetails = (which) => ` ${detailsBtn(`sync-details:${which}`)}`;
const mono = (text) => `<span class="mono selectable">${esc(text)}</span>`;
const tail = (text, cls = '') => `<span class="tail${cls ? ` ${cls}` : ''}">${esc(text)}</span>`;
const progressBar = (percent) =>
  `<div class="progress" role="progressbar" aria-valuenow="${Math.round(percent)}" aria-valuemin="0" aria-valuemax="100"><span style="--p:${percent}"></span></div>`;
const cardFoot = (key, link) => `<div class="card-foot">${esc(t(key))} <button class="link-btn" data-a="link:${link}">${icons.link}${esc(t('settings.model.page'))}</button></div>`;
const datalist = (id, values) => `<datalist id="${id}">${values.map((value) => `<option value="${esc(value)}"></option>`).join('')}</datalist>`;
const option = (value, label, selected) => `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
const stoppedRow = () => row({ lead: leadIcon('warn top', 'warning'), title: t('settings.speakers.stopped') });
const liveFailed = (s) => (s.live || []).some((entry) => entry.state === 'failed');
const keySavedField = (label, replace, remove, removeLabel = t('common.remove')) => `<div class="field"><span>${esc(label)}</span><div class="key-saved"><span>${icons.check}${
  esc(t('settings.provider.keySaved'))}</span> ${smallBtn(replace, t('common.replace'))} ${smallBtn(remove, removeLabel, 'secondary danger')}</div></div>`;
const keyInput = (form, help = '') => `<label>${esc(t('settings.provider.apiKey'))}<input type="password" data-field="${form}.apiKey" autocomplete="off" spellcheck="false"
  placeholder="${esc(t('settings.provider.keyPlaceholder'))}" />${help}</label>`;
const testLine = (test, { testing, ok, failed, details, role = '', idle = '' }) => test?.kind === 'testing' ? `<span class="form-status grow">${esc(t(testing))}</span>`
  : test?.kind === 'ok' ? `<span class="form-status grow ok">${icons.check}<span>${esc(t(ok))}</span></span>`
  : test?.kind === 'failed' ? `<span class="form-status grow bad"${role}><span>${esc(failed)}${test.message ? ` ${detailsBtn(details)}` : ''}</span></span>`
  : idle || '<span class="form-status grow"></span>';
function saveActions(target, note = '') {
  const fs = formStatus[target], tone = fs?.kind === 'saved' ? 'ok' : fs?.kind === 'failed' || fs?.kind === 'invalid' ? 'bad' : '';
  const statusHtml = fs ? `<span class="form-status ${tone}">${esc(fs.message)}${fs.detail ? ` ${detailsBtn(`details:${target}`)}` : ''}</span>`
    : note ? `<span class="form-status grow">${esc(note)}</span>` : '';
  return `<div class="form-actions">${statusHtml}<button class="btn primary" data-a="save:${target}" ${fs?.kind === 'saving' || fs?.kind === 'loading' ? 'disabled' : ''}>${
    esc(t('common.save'))}</button></div>`;
}
// What goes where, for a consent box and the dialog of the API keys page's one-click fix.
function consentFacts(o) {
  const facts = [['settings.consent.provider', o.provider], ['settings.consent.server', o.host || '–', 'mono'], ['settings.consent.sent', o.sent],
    ['settings.consent.notSent', o.notSent], ['settings.consent.kept', o.kept]];
  return `<p>${esc(o.intro)}</p> <dl class="facts"> ${
    facts.map(([key, value, cls]) => `<dt>${esc(t(key))}</dt><dd${cls ? ` class="${cls}"` : ''}>${esc(value)}</dd>`).join(' ')} </dl>`;
}
function consentHtml(o) {
  return `<div class="consent"${o.mode ? ` data-mode="${o.mode}"` : ''}> <h3>${esc(o.title)}</h3> ${consentFacts(o)} ${o.renew || ''}
    <label class="check-row"><input type="checkbox" data-field="${o.field}" ${o.checked ? 'checked' : ''} ${o.host ? '' : 'disabled'} /> <span>${esc(o.agree)}</span></label>
    <span class="field-help">${esc(o.help)}</span> </div>`;
}
const countLine = (words, corrections) => `${t('settings.dictionary.words', { count: words })} · ${t('settings.dictionary.corrections', { count: corrections })}`;
function dictionaryCount() {
  const { vocabulary, corrections } = state.config.dictionary;
  return !vocabulary.length && !corrections.length ? '' : countLine(vocabulary.length, corrections.length);
}
const rewriteKeyRow = () => chooseRow('dictation.rewriteHotkey', 'settings.rewriting.key', keyName(state.config.dictation.rewriteHotkey), 'settings.rewriting.keyHelp');
function rewritingValue() {
  const auto = state.config.rewriting.auto, edits = state.config.dictation.rewriteHotkey !== 'off';
  return t(auto && edits ? 'settings.rewriting.valueBoth' : auto ? 'settings.rewriting.valuePolish' : edits ? 'settings.rewriting.valueEdits' : 'common.off');
}
const dictationStatus = () => statusOf(DICTATION_STATUS, state.dictation.status, ['bad', 'settings.status.noMic']);
const rukooStatus = () => statusOf(RUKOO_STATUS, state.rukoo.state, ['off', 'settings.rukoo.notRunning']);
const updatesValue = () => (Object.hasOwn(UPDATE_LABELS, state.updates.state) ? t(UPDATE_LABELS[state.updates.state], { version: state.updates.version }) : '');
function ownkeyConflicts() {
  if (!state.ownkey.running) return [];
  const ours = Object.keys(KEY_ROLES).map((role) => getPath(state.config, role));
  return [...new Set(ours.filter((key) => key && key !== 'off' && state.ownkey.keys.includes(key)))];
}
const consentNeeded = (provider, endpoint) => provider !== 'orukeet' && remoteHost(endpoint, LOCAL_HOSTS);
const diarizationConsentNeeded = (provider, endpoint) => provider === 'pyannote' && remoteHost(endpoint, LOOPBACK_HOSTS);
function streams(provider, model) {
  const prefix = state.providers.audio.find((p) => p.id === provider)?.streamingPrefix;
  return Boolean(prefix) && String(model || '').trim().startsWith(prefix);
}
const realtimeName = (model) => state.providers.audio.some((p) => p.streamingPrefix && String(model || '').trim().startsWith(p.streamingPrefix));
const consentMode = (provider, model) => (streams(provider, model) ? 'stream' : 'windows');
function savedConsentFor(provider, endpoint, model) {
  const consent = state.config.meetings.consent;
  return !!consent && consent.provider === provider && consent.host === hostOf(endpoint) && (consent.mode || 'windows') === consentMode(provider, model);
}
const meetingsWaitForConsent = () => { const m = state.config.meetings; return consentNeeded(m.provider, m.endpoint) && !savedConsentFor(m.provider, m.endpoint, m.model); };
const draftConsent = (form, key) => { const d = drafts[form]; return d && d.consentFor === key && typeof d.consent === 'boolean' ? d.consent : null; };
const consentKey = (provider, endpoint, model) => `${provider}|${hostOf(endpoint)}|${consentMode(provider, model)}`;
const consentValue = (provider, endpoint, model) => draftConsent('meetings', consentKey(provider, endpoint, model)) ?? savedConsentFor(provider, endpoint, model);
// API keys (API.md, providers.keys): one key per provider, sent only over HTTPS to the provider's own hosts (providers.keyHosts) on the default port. A custom
// server keeps a key per form, Orukeet needs none, and a form pointed at another server, such as Ollama on this computer or a proxy, keeps that server's key.
const sharesKey = (provider) => (state.providers.keys || []).includes(provider);
const keySavedFor = (provider) => Boolean(state.config.apiKeys?.[provider]?.saved);
function urlOf(endpoint) { try { return new URL(String(endpoint || '').trim()); } catch { return null; } }
function sharedKeyApplies(provider, endpoint) {
  const url = sharesKey(provider) ? urlOf(endpoint) : null;
  return !!url && url.protocol === 'https:' && !url.username && !url.password && (url.port === '' || url.port === '443') &&
    (state.providers.keyHosts?.[provider] || []).includes(url.hostname.toLowerCase());
}
// The server a key a form keeps belongs to: scheme, host and port.
function serverOf(endpoint) {
  const url = urlOf(endpoint);
  return url ? `${url.protocol}//${url.hostname.toLowerCase()}:${url.port || (url.protocol === 'https:' ? '443' : '80')}` : '';
}
// Whether Voice refuses this provider without a key (voice-core's provider_requires_key); Ollama needs one only at ollama.com.
const keyNeeded = (provider, endpoint) => !['custom', 'orukeet'].includes(provider) && (provider !== 'ollama' || hostOf(endpoint) === 'ollama.com');
// Rewriting runs only with auto-rewrite or the rewrite key; dictation and meeting transcription always may.
const rewritingUsed = () => state.config.rewriting.auto || state.config.dictation.rewriteHotkey !== 'off';
const featureUsed = (target) => target !== 'rewriting' || rewritingUsed();
const waitsForKey = (target) => { const c = state.config[target]; return keyNeeded(c.provider, c.endpoint) && !c.keySaved; };
// The features that use a provider's key from API keys, by their saved settings: on that provider, at one of its own hosts.
const featuresOn = (provider) => PROVIDER_FORMS.filter((target) => state.config[target].provider === provider && sharedKeyApplies(provider, state.config[target].endpoint));
// A feature with its own key from before, or without a key while its provider has one (an older Voice removed it), doesn't follow API keys (API.md, ownKey).
const followsSharedKey = (target) => { const c = state.config[target]; return !c.ownKey && c.keySaved === keySavedFor(c.provider); };
// A missing key belongs on API keys when the feature's endpoint is its provider's own host; a proxy's or another server's key goes in the feature's form.
const keyFromApiKeys = (target) => sharedKeyApplies(state.config[target].provider, state.config[target].endpoint);
const featureNames = (targets) => list(targets.map((target) => t(FEATURES[target].name)));
// The offer under a key field, on a first setup only (API.md, dictation.firstSetup): dictation is still on Orukeet, whose model isn't here, and this provider
// ships a dictation model, so saving the key can switch dictation in the same step. An established profile keeps the explicit "Use Mistral" button, and
// meeting transcription never switches without its consent (decision 10).
const dictationCanTakeKey = () => state.config.transcription.provider === 'orukeet' && state.dictation.status === 'modelMissing';
const keyOffer = (id) => state.dictation.firstSetup === true && dictationCanTakeKey() && Boolean(defaultModel('transcription', id));
// Whether a feature works now, as the API keys page and its one-click fix see it.
function featureState(target) {
  const c = state.config[target];
  if (target === 'transcription') return state.dictation.status;
  if (target === 'rewriting' && !rewritingUsed()) return 'off';
  if (c.provider === 'orukeet') return state.models.orukeet.stage === 'installed' ? 'ready' : 'modelMissing';
  return waitsForKey(target) ? 'noKey' : target === 'meetings' && meetingsWaitForConsent() ? 'consent' : 'ready';
}
// The model a form fills in when the user picks a provider, where Voice ships one (API.md, defaultModel).
const defaultModel = (target, provider) => providerKind(target).find((p) => p.id === provider)?.defaultModel || '';
// A provider with a saved key and a model Voice ships that would make a feature work which doesn't now: API keys offers it as one click.
function keyFix(target) {
  if (!['modelMissing', 'noKey'].includes(featureState(target))) return null;
  return (state.providers.keys || []).find((id) => id !== state.config[target].provider && keySavedFor(id) && defaultModel(target, id)) || null;
}
function reasonText(reason, engine, { post = false } = {}) {
  const s = state.speakers || {};
  const key = (engine === 'pyannote' && PYANNOTE_REASONS[reason]) || (reason === 'key' && !keyFromApiKeys('meetings') && 'settings.speakers.reason.keyForm') ||
    (post && POST_REASONS[reason]) || SPEAKER_REASONS[reason];
  if (!key) return t('settings.meetings.speakersUnavailable');
  const missing = (s.missing?.length ? s.missing : Object.keys(s.cpu || {}).filter((name) => s.cpu[name] === false)).map((name) => CPU_FEATURE_NAMES[name] || name.toUpperCase());
  return t(key, { missing: list(missing), provider: providerLabel(state.config.meetings.provider, 'meetings') });
}
const speakersReason = () => (!state.speakers || state.speakers.ready ? null : reasonText(state.speakers.reason, state.speakers.engine));
function speakersRow() {
  const s = state.speakers || {}, on = state.config.meetings.liveSpeakers, ready = Boolean(s.ready), post = s.postMeetingEngine || savedDiarization('provider');
  const value = on ? (ready ? ENGINE_NAMES[s.engine] || t('common.on') : t('settings.meetings.speakersUnavailable'))
    : s.postMeetingReady ? t('settings.diarization.manualValue', { provider: ENGINE_NAMES[post] || post }) : t('common.off');
  return row({ title: t('settings.meetings.speakers'), desc: on && !ready ? speakersReason() : '', value, action: 'go:speakers' });
}
const pyannoteInfo = () => state.providers.diarization?.find((p) => p.id === 'pyannote') || PYANNOTE_DEFAULTS;
const diarizationIds = () => state.providers.diarization?.map((p) => p.id) || ['nemotron', 'pyannote'];
const pyannoteEndpoint = () => String(formValue('diarization', 'endpoint')).trim() || pyannoteInfo().endpoint;
const pyannoteModelName = (id) => (id ? id.charAt(0).toUpperCase() + id.slice(1) : '');
function savedDiarization(name) {
  const m = state.config.meetings, provider = m.diarizationProvider || 'nemotron', cloud = provider === 'pyannote';
  return name === 'provider' ? provider : name === 'endpoint' ? m.diarizationEndpoint || (cloud ? pyannoteInfo().endpoint : '')
    : name === 'model' ? m.diarizationModel || (cloud ? pyannoteInfo().defaultModel : '') : '';
}
const formBuiltIn = () => streams(formValue('meetings', 'provider'), String(formValue('meetings', 'model')).trim());
const savedBuiltIn = () => (typeof state.speakers?.builtIn === 'boolean' ? state.speakers.builtIn : streams(state.config.meetings.provider, state.config.meetings.model));
const transcriptionLocal = (provider, endpoint) => !consentNeeded(provider, provider === 'orukeet' ? '' : String(endpoint || '').trim());
function transcriptionPending() {
  if (!drafts.meetings) return false;
  const m = state.config.meetings, provider = formValue('meetings', 'provider');
  return provider !== m.provider || transcriptionLocal(provider, formValue('meetings', 'endpoint')) !== transcriptionLocal(m.provider, m.endpoint) ||
    formBuiltIn() !== streams(m.provider, m.model);
}
const stagedLive = () => (typeof drafts.diarization?.liveSpeakers === 'boolean' ? drafts.diarization.liveSpeakers : null);
const formLive = () => stagedLive() ?? Boolean(state.config.meetings.liveSpeakers);
const liveUnsaved = () => stagedLive() !== null && stagedLive() !== Boolean(state.config.meetings.liveSpeakers);
const diarizationProviderPending = () => formValue('diarization', 'provider') !== savedDiarization('provider');
const diarizationConsentMode = () => (formLive() && !savedBuiltIn() ? 'stream' : 'batch');
function savedDiarizationConsent(endpoint, mode) {
  const c = state.config.meetings.diarizationConsent;
  if (!c || c.provider !== 'pyannote' || c.host !== hostOf(endpoint)) return false;
  return mode === 'stream' ? c.mode === 'stream' : c.mode === 'batch' || c.mode === 'stream';
}
const diarizationConsentKey = (endpoint, mode) => `pyannote|${hostOf(endpoint)}|${mode}`;
const diarizationConsentChange = (endpoint, mode) => draftConsent('diarization', diarizationConsentKey(endpoint, mode));
const diarizationConsentValue = (endpoint, mode) => diarizationConsentChange(endpoint, mode) ?? savedDiarizationConsent(endpoint, mode);
function diarizationKeyShown() {
  return Boolean(state.config.meetings.diarizationKeySaved) && formValue('diarization', 'provider') === 'pyannote' && savedDiarization('provider') === 'pyannote' &&
    hostOf(pyannoteEndpoint()) === hostOf(savedDiarization('endpoint')) && !drafts.diarization?.replacingKey;
}
const sameEndpoint = (a, b) => String(a || '').trim().replace(/\/+$/, '') === String(b || '').trim().replace(/\/+$/, '');
function diarizationDirty() {
  const d = drafts.diarization;
  if (!d) return false;
  if (diarizationProviderPending() || liveUnsaved() || String(d.apiKey || '').trim()) return true;
  if (formValue('diarization', 'provider') !== 'pyannote') return false;
  const endpoint = pyannoteEndpoint(), mode = diarizationConsentMode(), change = diarizationConsentChange(endpoint, mode);
  if (!sameEndpoint(endpoint, savedDiarization('endpoint')) || (formValue('diarization', 'model') || pyannoteInfo().defaultModel) !== savedDiarization('model')) return true;
  return change !== null && change !== savedDiarizationConsent(endpoint, mode);
}
function audioRoute() {
  const m = state.config.meetings, localText = transcriptionLocal(m.provider, m.endpoint);
  const localLabels = formValue('diarization', 'provider') !== 'pyannote' || !diarizationConsentNeeded('pyannote', pyannoteEndpoint());
  if (localText && localLabels) return '';
  const builtIn = savedBuiltIn(), live = formLive(), name = providerLabel(m.provider, 'meetings');
  const text = localText ? t('settings.diarization.route.textLocal')
    : builtIn && live ? t('settings.diarization.route.textBuiltIn', { provider: name }) : t('settings.diarization.route.textCloud', { provider: name });
  const labels = localLabels ? t(builtIn ? 'settings.diarization.route.labelsLocalManual' : 'settings.diarization.route.labelsLocal')
    : t(live && !builtIn ? 'settings.diarization.route.labelsStream' : 'settings.diarization.route.labelsUpload');
  return `<p class="route">${icons.info}<span>${esc(text)} ${esc(labels)}</span></p>`;
}
function diarizationSections() {
  const builtIn = savedBuiltIn(), pending = transcriptionPending(), unsaved = pending && t('settings.diarization.unsaved');
  const callout = builtIn ? builtInCard(unsaved) : card(row({ lead: leadIcon('top', 'info'), title: t('settings.diarization.none'),
    desc: t(pending ? 'settings.diarization.noneHelpSaved' : 'settings.diarization.noneHelp'), below: notes(unsaved), cls: 'diarization-callout' }), 'decision');
  const provider = builtIn
    ? groupTitle(t('settings.diarization.post')) + paragraph(t('settings.diarization.postIntro')) + card(diarizationCard(false), 'diarization-card decision')
    : groupTitle('') + card(diarizationCard(true), 'diarization-card decision');
  return [section('diarization', groupTitle(t('settings.diarization.title')) + callout), section('diarization-provider', provider)];
}
function builtInCard(unsaved) {
  const s = state.speakers || {}, on = formLive(), staged = liveUnsaved();
  const pill = staged ? status('off', t('settings.diarization.notSaved')) : !on ? status('off', t('common.off'))
    : s.ready ? status('ok', t('common.on')) : status('bad', t('settings.meetings.speakersUnavailable'));
  const below = notes(unsaved, staged ? t('settings.diarization.notSavedBuiltIn') : on && !s.ready ? speakersReason() : '');
  const callout = row({ lead: leadIcon('ok top', 'check'), title: t('settings.diarization.builtIn'), desc: t('settings.diarization.builtInHelp'), below, side: pill,
    cls: 'diarization-callout' });
  return card(callout + row({ title: t('settings.diarization.live'), desc: t('settings.diarization.liveHelpBuiltIn'), toggle: on, action: 'toggle:meetings.liveSpeakers' }) +
    (!staged && liveFailed(s) ? stoppedRow() : ''), 'decision');
}
function diarizationCard(live) {
  const provider = formValue('diarization', 'provider'), cloud = provider === 'pyannote', route = audioRoute(), pending = provider !== savedDiarization('provider');
  const options = diarizationIds().map((id) => option(id, DIARIZATION_LABELS[id] ? t(DIARIZATION_LABELS[id]) : id, id === provider)).join('');
  const select = `<div class="form" data-form="diarization-provider"><label>${esc(t('settings.diarization.provider'))}<select data-field="diarization.provider">${options}</select>
    <span class="field-help">${esc(t(cloud ? 'settings.diarization.pyannoteHelp' : 'settings.diarization.nemotronHelp'))}</span></label>${route}</div>`;
  const help = route ? t('settings.diarization.liveHelpRoute') : t(cloud ? 'settings.diarization.liveHelpPyannote' : 'settings.diarization.liveHelpNemotron');
  const liveRow = live ? row({ title: t('settings.diarization.live'), desc: help, toggle: formLive(), action: 'toggle:meetings.liveSpeakers' }) : '';
  return select + liveRow + diarizationStatus(live, provider, pending) + (cloud ? pyannoteSettings() : nemotronSettings(pending));
}
function diarizationStatus(live, provider, providerPending) {
  const s = state.speakers || {}, name = ENGINE_NAMES[provider] || provider, pending = providerPending || liveUnsaved();
  let pill, text, reason = null;
  if (pending) {
    const on = formLive();
    pill = status('off', t('settings.diarization.notSaved'));
    text = !live ? t('settings.diarization.notSavedHelp', { provider: name })
      : providerPending ? t(on ? 'settings.diarization.notSavedLive' : 'settings.diarization.notSavedManual', { provider: name })
      : t(on ? 'settings.diarization.notSavedLiveOn' : 'settings.diarization.notSavedLiveOff');
  } else if (live && state.config.meetings.liveSpeakers) {
    pill = s.ready ? status('ok', t('common.on')) : status('bad', t('settings.meetings.speakersUnavailable'));
    reason = s.ready ? null : s.reason;
    text = s.ready ? t(provider === 'pyannote' ? 'settings.diarization.readyPyannote' : 'settings.speakers.ready') : reasonText(s.reason, s.engine);
  } else {
    const ready = Boolean(s.postMeetingReady);
    reason = ready ? null : s.postMeetingReason;
    pill = ready ? status(live ? 'off' : 'ok', t(live ? 'settings.diarization.manual' : 'settings.diarization.ready'))
      : status(live ? 'off' : 'bad', t(live ? 'common.off' : 'settings.meetings.speakersUnavailable'));
    text = ready ? t(live ? 'settings.diarization.manualReady' : 'settings.diarization.readyPost')
      : reasonText(s.postMeetingReason, s.postMeetingEngine || provider, { post: true });
  }
  const details = reason && s.detail && SPEAKER_DETAILS.has(reason) ? `<div class="desc">${detailsBtn(`speakers-details:${esc(reason)}`)}</div>` : '';
  return row({ title: t('settings.speakers.status'), desc: text, below: details, side: pill, cls: 'diarization-status' }) + (live && !pending && liveFailed(s) ? stoppedRow() : '');
}
function nemotronSettings(pending) {
  const s = state.speakers || {};
  const usable = s.postMeetingEngine === 'pyannote' ? s.localSupported !== false : s.reason !== 'notPublished' && s.postMeetingReason !== 'notPublished';
  const canLocal = s.localSupported !== undefined ? Boolean(s.localSupported) : usable && s.reason !== 'platform' && s.reason !== 'cpu';
  const keyDropped = pending && state.config.meetings.diarizationKeySaved ? t('settings.diarization.keyDropped') : '';
  const save = pending || liveUnsaved() || formStatus.diarization ? `<div class="form">${saveActions('diarization', keyDropped)}</div>` : '';
  return (usable ? modelRows(state.models.nemotron) : '') + (canLocal ? speakersGpuRow(s) : '') + save + cardFoot('settings.speakers.licence', 'nemotron');
}
function speakersGpuRow(s) {
  const gpuOn = Boolean(state.config.meetings.speakersGpu), gpuCpuOnly = gpuOn && Boolean(s.runtime) && s.runtime.gpu === false;
  return `<label class="row check-row"><input type="checkbox" data-field="meetings.speakersGpu" aria-labelledby="speakers-gpu-title"
    aria-describedby="speakers-gpu-help${gpuCpuOnly ? ' speakers-gpu-note' : ''}" ${gpuOn ? 'checked' : ''}> <span class="text"><span class="title" id="speakers-gpu-title">${
    esc(t('settings.speakers.gpu'))}</span> <span class="desc" id="speakers-gpu-help">${esc(t('settings.speakers.gpuHelp'))}</span>${
    gpuCpuOnly ? `<span class="desc note" id="speakers-gpu-note">${icons.info}<span>${esc(t('settings.speakers.gpuCpuOnly'))}</span></span>` : ''}</span></label>`;
}
function pyannoteSettings() {
  const info = pyannoteInfo(), model = formValue('diarization', 'model') || info.defaultModel;
  const key = diarizationKeyShown()
    ? keySavedField(t('settings.provider.apiKey'), 'replace-key:diarization', 'remove-key:diarization', t('settings.diarization.removeKey')) : keyInput('diarization');
  const models = (info.models || PYANNOTE_DEFAULTS.models)
    .map((id) => option(id, id === info.defaultModel ? t('settings.diarization.recommended', { model: pyannoteModelName(id) }) : pyannoteModelName(id), id === model)).join('');
  const live = info.liveModel ? `<span class="field-help">${esc(t('settings.diarization.modelHelp', { live: pyannoteModelName(info.liveModel) }))}</span>` : '';
  return `<div class="form" data-form="diarization">${key}
    <label>${esc(t('settings.provider.endpoint'))}<input type="text" inputmode="url" data-field="diarization.endpoint" spellcheck="false" autocomplete="off"
      placeholder="${esc(info.endpoint)}" /></label>
    ${diarizationTestLine()}
    <label>${esc(t('settings.diarization.model'))}<select data-field="diarization.model">${models}</select>${live}</label>
    ${pyannoteConsentBlock(pyannoteEndpoint())}
    ${saveActions('diarization')}</div>`;
}
const diarizationTestError = (code) => t(DIARIZATION_TEST_ERRORS[code] || 'settings.diarization.testError.failed', { host: hostOf(pyannoteEndpoint()) || '–' });
const diarizationTestFor = () => `${pyannoteEndpoint()}|${String(drafts.diarization?.apiKey || '').trim()}`;
const currentDiarizationTest = () => (diarizationTest && diarizationTest.for === diarizationTestFor() ? diarizationTest : null);
const diarizationTestDisabled = () => currentDiarizationTest()?.kind === 'testing' || (!String(drafts.diarization?.apiKey || '').trim() && !diarizationKeyShown());
function diarizationTestLine() {
  const test = currentDiarizationTest(), failed = diarizationTestError(test?.code);
  const result = testLine(test, { testing: 'settings.diarization.testing', ok: 'settings.diarization.testOk', failed, details: 'diarization-test-details', role: ' role="alert"' });
  return `<div class="form-actions start"><button class="btn sm secondary" data-a="diarization-test" ${diarizationTestDisabled() ? 'disabled' : ''}>${
    esc(t('settings.diarization.test'))}</button>${result}</div>`;
}
function pyannoteConsentBlock(endpoint) {
  if (!diarizationConsentNeeded('pyannote', endpoint)) return '';
  const host = hostOf(endpoint), mode = diarizationConsentMode(), stream = mode === 'stream', checked = diarizationConsentValue(endpoint, mode);
  const renew = stream && !checked && savedDiarizationConsent(endpoint, 'batch');
  return consentHtml({
    field: 'diarization.consent', mode, host, checked, title: t('settings.diarization.consent.title'),
    intro: t(stream ? 'settings.diarization.consent.introStream' : 'settings.diarization.consent.introBatch'),
    provider: `pyannoteAI · ${pyannoteModelName(formValue('diarization', 'model') || pyannoteInfo().defaultModel)}`,
    sent: t(stream ? 'settings.diarization.consent.sentValueStream' : 'settings.diarization.consent.sentValue'),
    notSent: t('settings.diarization.consent.notSentValue'), kept: t('settings.diarization.consent.keptValue'),
    renew: renew ? `<p class="consent-note">${icons.info}<span>${esc(t('settings.diarization.consent.renew'))}</span></p>` : '',
    agree: t(stream ? 'settings.diarization.consent.agreeStream' : 'settings.diarization.consent.agree', { host: host || '–' }),
    help: checked ? t(stream ? 'settings.diarization.consent.again' : 'settings.diarization.consent.againBatch')
      : t(renew ? 'settings.diarization.consent.waitingRenew' : 'settings.diarization.consent.waiting')
  });
}
function permissionsCard() {
  const permissions = state.permissions || {};
  return card(PERMISSIONS.map(([id, name, why]) => {
    const value = permissions[id] || 'unknown';
    const note = id === 'inputMonitoring' ? '' : value === 'denied' ? t('settings.permissions.denied', { name: t(name) })
      : value === 'notAsked' ? t('settings.permissions.notAskedHelp')
      : id === 'systemAudio' && value !== 'granted' && state.callSound === 'silent' ? t('settings.permissions.systemAudioSilent')
      : id === 'systemAudio' && value === 'unknown' ? t('settings.permissions.systemAudioUnknown') : '';
    return row({ title: t(name), desc: t(why), below: notes(note), side: `<div class="side">${statusOf(PERMISSION_STATES, value, ['off', 'settings.permissions.state.off'])}${
      smallBtn(`permission:${id}`, t('settings.permissions.open'))}</div>` });
  }).join(''));
}
let rollingBusy = '', rollingSaved = '', rollingError = '';
const ROLLING_KEEP = [['hour1', 'settings.rolling.hour1'], ['hours8', 'settings.rolling.hours8'], ['hours24', 'settings.rolling.hours24'], ['days7', 'settings.rolling.days7']];
const ROLLING_STATES = { recording: ['ok', 'settings.rolling.active'], waiting: ['off', 'settings.rolling.waiting'], disk: ['warn', 'settings.rolling.disk'] };
const ROLLING_ERRORS = { protection: 'settings.rolling.protection', nothing_recorded: 'settings.rolling.nothing', no_video: 'settings.rolling.noVideo' };
const ROLLING_FAILED = { save: 'settings.rolling.saveFailed', clear: 'settings.rolling.clearFailed' };
function rollingCard() {
  const { on, meeting, clips, folder, bytes: used } = state.rolling;
  const unavailable = !on && state.screen?.available === false;
  const help = meeting ? (on ? 'paused' : 'meeting') : unavailable ? 'unavailable' : 'help';
  const control = row({ title: t('settings.rolling.title'), desc: t('settings.rolling.' + help),
    toggle: on, action: 'rolling:toggle', disabled: (meeting && !on) || unavailable || Boolean(rollingBusy),
    side: rollingBusy === 'start' ? status('busy', t('settings.rolling.starting')) : on && !meeting ? statusOf(ROLLING_STATES, state.rolling.state, ROLLING_STATES.waiting) : '',
    below: rollingError ? notes(t(rollingError)) : '' });
  const startup = toggleRow('rolling.onLaunch', 'settings.rolling.onLaunch', 'settings.rolling.launchHelp');
  const keep = row({ title: t('settings.rolling.keep'), desc: t('settings.rolling.keepHelp', { size: bytes(used || 0) }),
    side: segmented('rolling.keep', ROLLING_KEEP, state.config.rolling.keep, t('settings.rolling.keep')) });
  const save = row({ title: t(rollingSaved ? 'settings.rolling.saved' : 'settings.rolling.local'), desc: rollingSaved || t('settings.rolling.saveHelp'),
    side: smallBtn('rolling:save', t(rollingBusy === 'save' ? 'settings.rolling.saving' : 'settings.rolling.save'), 'primary') });
  const destination = row({ title: t('settings.rolling.folder'),
    side: '<div class="side">' + (clips ? smallBtn('open:clips', t('common.openFolder')) : '') +
      smallBtn('folder:clips', t('common.browse')) + '</div>',
    below: '<div class="value plain mono selectable">' + esc(folder) + '</div>' });
  const clear = row({ title: t('settings.rolling.clear'), desc: t('settings.rolling.clearHelp'), side: smallBtn('rolling:clear', t('common.remove')) });
  return card(control + startup + keep + (on || used || rollingSaved ? save : '') + destination + (used ? clear : ''));
}
async function rollingAction(arg) {
  if (rollingBusy) return;
  const action = arg === 'toggle' ? state.rolling.on ? 'stop' : 'start' : arg;
  if (action === 'clear' && !(await confirmRemoval(t('settings.rolling.clearTitle'), t('settings.rolling.clearHelp'), t('common.remove')))) return;
  rollingBusy = action; rollingError = ''; rollingSaved = ''; render();
  try {
    rollingSaved = await invoke('settings_rolling', { action });
  } catch (error) {
    rollingError = ROLLING_ERRORS[error?.code] || ROLLING_FAILED[action] || 'settings.rolling.failed';
    if (action === 'start' && state.rolling.meeting) rollingError = '';
  } finally { rollingBusy = ''; render(); }
}

function mainPage() {
  const c = state.config, d = c.dictation, conflicts = ownkeyConflicts(), ready = state.dictation.status === 'ready' || state.dictation.status === 'loadingModel';
  const keysHtml = d.rewriteHotkey === 'off' ? tHtml('settings.status.dictationHelpNoRewrite', { key: kbd(d.hotkey) })
    : tHtml('settings.status.dictationHelp', { key: kbd(d.hotkey), rewriteKey: kbd(d.rewriteHotkey) });
  const conflictRow = !conflicts.length ? '' : row({ lead: leadIcon('warn top', 'warning'), title: t('settings.status.ownkey'),
    desc: t('settings.status.ownkeyHelp', { keys: list(conflicts.map(keyName)) }), action: `choose:${Object.keys(KEY_ROLES).find((role) => conflicts.includes(getPath(c, role)))}`
  });
  // The API keys row: the providers with a key, or the features that wait for one. The Dictation row above already says "Add an API key", so this row
  // names the features that wait, with a warning icon instead of a second pill. A key for a proxy belongs in the feature's own form.
  const waiting = PROVIDER_FORMS.filter((target) => featureUsed(target) && waitsForKey(target) && keyFromApiKeys(target));
  const savedKeys = (state.providers.keys || []).filter(keySavedFor).map((id) => providerLabel(id));
  const keysRow = row({ lead: waiting.length ? leadIcon('warn top', 'warning') : '', title: t('settings.keys.title'),
    desc: waiting.length ? t('settings.keys.addFor', { features: featureNames(waiting) }) : '',
    value: waiting.length ? '' : savedKeys.length ? list(savedKeys) : t('settings.keys.none'), action: 'go:keys' });
  const dictationAction = ready ? null : state.dictation.status === 'noKey' && keyFromApiKeys('transcription') ? 'go:keys' : 'go:transcription';
  const statusCard = card(row({ title: t('settings.status.dictation'), descHtml: keysHtml, side: dictationStatus(), action: dictationAction }) + keysRow +
    row({ title: t('settings.status.rukoo'), side: rukooStatus(), action: 'go:rukoo' }) + conflictRow);
  const waitingText = (target, key, serverKey) => (keyFromApiKeys(target) ? t(key, { provider: providerLabel(c[target].provider, target) })
    : t(serverKey, { host: hostOf(c[target].endpoint) }));
  const rewritingDesc = rewritingUsed() && waitsForKey('rewriting') ? waitingText('rewriting', 'settings.keys.waiting', 'settings.keys.waitingServer') : '';
  const meetingsDesc = waitsForKey('meetings') ? waitingText('meetings', 'settings.keys.waitingMeetings', 'settings.keys.waitingServerMeetings')
    : meetingsWaitForConsent() ? t('settings.meetings.consentWaiting') : '';
  const dictationCard = card(chooseRow('dictation.hotkey', 'settings.dictation.key', keyName(d.hotkey), 'settings.dictation.keyHelp') + rewriteKeyRow() +
    toggleRow('dictation.pasteMode', 'settings.dictation.paste', 'settings.dictation.pasteHelp') +
    toggleRow('dictation.readyChime', 'settings.dictation.chime', 'settings.dictation.chimeHelp') +
    row({ title: t('settings.dictation.login'), desc: state.devMode ? t('settings.dictation.loginDev') : t('settings.dictation.loginHelp'),
      toggle: !state.devMode && d.startAtLogin, action: 'toggle:dictation.startAtLogin', disabled: state.devMode }) +
    chooseRow('ui.pillEdge', 'settings.pill.edge', labelOf(EDGES, c.ui.pillEdge)) + toggleRow('ui.hidePillFromCapture', 'settings.pill.hide', 'settings.pill.hideHelp') +
    row({ title: t('settings.dictation.transcription'), value: providerLabel(c.transcription.provider, 'transcription'), action: 'go:transcription' }) +
    row({ title: t('settings.dictation.dictionary'), desc: dictionaryCount(), action: 'go:dictionary' }) +
    row({ title: t('settings.dictation.fillers'), value: t(c.fillers.enabled ? 'common.on' : 'common.off'), action: 'go:fillers' }) +
    row({ title: t('settings.dictation.rewriting'), desc: rewritingDesc, value: rewritingValue(), action: 'go:rewriting' }));
  const screen = state.screen, screenOff = screen?.available === false;
  const screenNotes = screenOff ? [t('settings.meetings.screenUnavailable')]
    : [screen?.hardwareEncoder === null ? t('settings.meetings.screenNoEncoder') : '', Array.isArray(screen?.ocr) && !screen.ocr.length ? t('settings.meetings.screenNoOcr') : ''];
  const screenRow = !feature('screen') ? '' : row({ title: t('settings.meetings.screen'), desc: t('settings.meetings.screenHelp'), below: notes(...screenNotes),
    side: segmented('meetings.screen', SCREEN, c.meetings.screen, t('settings.meetings.screen'), { disabled: screenOff }) });
  const storageValue = t('settings.meetings.storageValue', { free: bytes(state.storage.freeBytes), size: bytes(state.storage.usedBytes) });
  const meetingsCard = card(screenRow + row({ title: t('settings.meetings.transcription'), desc: meetingsDesc,
    value: providerLabel(c.meetings.provider, 'meetings'), action: 'go:meetingTranscription' }) +
    chooseRow('meetings.retention', 'settings.meetings.retention', labelOf(RETENTION, c.meetings.retention), 'settings.meetings.retentionHelp') +
    chooseRow('meetings.stopKey', 'settings.meetings.stopKey', keyName(c.meetings.stopKey), 'settings.meetings.stopKeyHelp') + (feature('speakers') ? speakersRow() : '') +
    row({ title: t('settings.meetings.storage'), value: storageValue, action: 'go:storage' }));
  const uiLanguage = c.ui.language === 'system' ? t('common.system') : UI_LANGUAGES.find(([code]) => code === c.ui.language)?.[1] || c.ui.language;
  const generalCard = card(chooseRow('ui.language', 'settings.general.language', uiLanguage) + chooseRow('ui.theme', 'settings.general.theme', labelOf(THEMES, c.ui.theme)));
  const imported = state.ownkey.lastImport ? t('settings.about.importedOn', { date: dateTime(state.ownkey.lastImport) }) : t('settings.about.notImported');
  const aboutCard = card(toggleRow('updates.check', 'settings.updates.title', 'settings.updates.help') +
    row({ title: t('settings.updates.checkNow'), value: updatesValue(), action: 'updates-check', disabled: state.updates.state === 'checking' }) +
    row({ title: t('settings.about.import'), value: imported, action: 'go:import' }) +
    row({ title: t('settings.about.logs'), action: 'open:logs' }) + row({ title: t('settings.about.licenses'), action: 'licenses' }) +
    row({ title: t('settings.about.version'), desc: state.devMode ? t('settings.about.dev') : '', side: tail(state.version, 'selectable') }));
  const group = (id, title, html) => section(id, groupTitle(title, id) + html);
  return { title: t('settings.main.title'), sections: [group('status', '', statusCard),
    ...(state.platform === 'windows' && state.rolling ? [group('rolling', t('settings.rolling.group'), rollingCard())] : []),
    group('dictation', t('settings.groups.dictation'), dictationCard),
    group('meetings', t('settings.groups.meetings'), meetingsCard), group('general', t('settings.groups.general'), generalCard),
    ...(macos() ? [group('permissions', t('settings.groups.permissions'), paragraph(t('settings.permissions.intro')) + permissionsCard())] : []),
    group('about', t('settings.groups.about'), aboutCard)] };
}
function segmented(key, options, value, label, { disabled = false } = {}) {
  const index = Math.max(0, options.findIndex(([v]) => v === value));
  return `<div class="segmented ${disabled ? 'is-disabled' : ''}" role="tablist" aria-label="${esc(label)}" ${disabled ? 'aria-disabled="true"' : ''}
    style="--n:${options.length};--i:${index}">
    <span class="seg-thumb" aria-hidden="true"></span>${options.map(([v, labelKey]) =>
    `<button role="tab" aria-selected="${v === value}" data-a="seg:${esc(key)}:${esc(v)}" ${disabled ? 'disabled' : ''}>${esc(t(labelKey))}</button>`).join('')}</div>`;
}
function transcriptionPage() {
  const sections = [section('intro', paragraph(t('settings.transcription.intro'), 'intro')),
    section('form', groupTitle(t('settings.transcription.speechToText')) + card(providerForm('transcription')))];
  if (formValue('transcription', 'provider') === 'orukeet') sections.push(section('orukeet', groupTitle(t('settings.orukeet.title')) + orukeetCard()));
  return { title: t('settings.dictation.transcription'), sections };
}
function providerForm(target) {
  const saved = state.config[target], d = drafts[target] || {}, provider = formValue(target, 'provider'), local = provider === 'orukeet', models = modelLists[target];
  const offered = (models?.list || []).filter((id) => target === 'meetings' || !realtimeName(id));
  const options = providerIds(target).map((id) => option(id, providerLabel(id, target), id === provider)).join('');
  let fields = `<label>${esc(t('settings.provider.provider'))}<select data-field="${target}.provider">${options}</select></label>`;
  if (!local) {
    const endpoint = formValue(target, 'endpoint'), optional = provider === 'custom' || provider === 'ollama';
    // A provider's own key never goes to another server; the form says so where it asks for that server's key.
    const keyHelp = optional ? `<span class="field-help">${esc(t('settings.provider.keyOptional'))}</span>`
      : sharesKey(provider) ? `<span class="field-help">${esc(t('settings.keys.formOtherServer', { provider: providerLabel(provider, target) }))}</span>` : '';
    // A key the form keeps belongs to its provider at its server: another provider or server starts without one.
    const keeps = saved.keySaved && provider === saved.provider && serverOf(endpoint) === serverOf(saved.endpoint) && !d.replacingKey;
    const key = sharedKeyApplies(provider, endpoint) ? sharedKeyField(target, provider)
      : keeps ? keySavedField(t('settings.provider.apiKey'), `replace-key:${target}`, `remove-key:${target}`) : keyInput(target, keyHelp);
    const found = offered.length ? t('settings.provider.modelsFound', { count: offered.length }) : t('settings.provider.noModels', { provider: providerLabel(provider, target) });
    const modelHelp = !models ? '' : models.status === 'failed' ? `<span class="field-help bad">${esc(t('settings.provider.modelsFailed', { error: models.error }))}</span>`
      : models.status === 'done' ? `<span class="field-help">${esc(found)}</span>` : '';
    const loading = models?.status === 'loading';
    fields += `${key}
      <label>${esc(t('settings.provider.endpoint'))}<input type="text" inputmode="url" list="endpoints-${target}" data-field="${target}.endpoint" spellcheck="false"
        autocomplete="off" /> ${datalist(`endpoints-${target}`, presetEndpoints(target, provider))}</label>
      <label>${esc(t('settings.provider.model'))}<div class="with-btn"><input type="text" list="models-${target}" data-field="${target}.model" spellcheck="false" autocomplete="off"
        placeholder="${esc(t('settings.provider.modelPlaceholder'))}" /><button class="btn secondary" data-a="refresh:${target}" ${loading ? 'disabled' : ''}>${
        esc(loading ? t('common.loading') : t('common.refresh'))}</button></div>
        ${datalist(`models-${target}`, offered)}${modelHelp}</label>${target === 'meetings' && feature('speakers') ? builtInLine() : ''}`;
  }
  if (target === 'transcription') {
    const languages = SPOKEN_LANGUAGES.map((code) => `<option value="${code}">${esc(code === 'auto' ? t('settings.transcription.languageAuto') : languageName(code))}</option>`);
    fields += `<label>${esc(t('settings.transcription.language'))}<select data-field="transcription.language" ${local ? 'disabled' : ''}>${languages.join('')}</select>
      <span class="field-help">${esc(local ? t('settings.transcription.languageOrukeet') : t('settings.transcription.languageHelp'))}</span></label>`;
  }
  if (target === 'meetings') fields += consentBlock(provider, formValue('meetings', 'endpoint'), String(formValue('meetings', 'model')).trim());
  return `<div class="form" data-form="${target}">${fields}${saveActions(target)}</div>`;
}
// A provider form's key when it is on the API keys page: whether there is one, with the way there. A feature that kept another key from before, or none
// while its provider has one, says so and can switch to the one key.
function sharedKeyField(target, provider) {
  const saved = state.config[target], name = providerLabel(provider, target), has = keySavedFor(provider);
  // The form's provider at the saved server: the feature's own key, or its missing one, is what it sends there.
  const here = provider === saved.provider && sharedKeyApplies(provider, saved.endpoint);
  const line = (key, ok) => `<span${ok ? '' : ' class="missing"'}>${ok ? icons.check : icons.warning}${esc(t(key, { provider: name }))}</span>`;
  const useShared = smallBtn(`remove-key:${target}`, t('settings.keys.useShared', { provider: name }));
  const [shown, button] = here && saved.ownKey ? [line('settings.keys.formOwn', true), has ? useShared : '']
    : here && has && !saved.keySaved ? [line('settings.keys.formNotUsing', false), useShared]
    : has ? [line('settings.keys.formSaved', true), smallBtn('go:keys', t('settings.keys.title'))]
    : [line('settings.keys.formMissing', false), smallBtn('go:keys', t('settings.keys.add'))];
  return `<div class="field"><span>${esc(t('settings.provider.apiKey'))}</span><div class="key-saved">${shown}${button}</div></div>`;
}
function builtInLine() {
  const builtIn = formBuiltIn();
  return `<p class="builtin-line" data-built-in="${builtIn}" role="status">${builtIn ? icons.check : icons.info}<span>${
    esc(t(builtIn ? 'settings.diarization.builtIn' : 'settings.diarization.none'))}</span></p>`;
}
// Decision 10's disclosure for meeting audio, for the form's consent box and the dialog of the API keys page's one-click fix.
function meetingConsent(provider, endpoint, model) {
  const host = hostOf(endpoint), name = providerLabel(provider, 'meetings'), stream = consentMode(provider, model) === 'stream';
  return {
    host, title: t('settings.consent.title', { provider: name }),
    intro: stream ? t('settings.consent.introStream', { provider: name }) : t('settings.consent.intro', { provider: name }),
    provider: model ? `${name} · ${model}` : name, sent: stream ? t('settings.consent.sentValueStream') : t('settings.consent.sentValue'),
    notSent: t('settings.consent.notSentValue'), kept: t('settings.consent.keptValue'),
    agree: stream ? t('settings.consent.agreeStream', { provider: name, host: host || '–' }) : t('settings.consent.agree', { provider: name, host: host || '–' })
  };
}
function consentBlock(provider, endpoint, model) {
  if (!consentNeeded(provider, endpoint)) return '';
  const checked = consentValue(provider, endpoint, model);
  return consentHtml({ ...meetingConsent(provider, endpoint, model), field: 'meetings.consent', checked,
    help: checked ? t('settings.consent.again') : t('settings.consent.waiting') });
}
const providerKind = (target) => state.providers[target === 'rewriting' ? 'rewrite' : 'audio'];
function providerIds(target) {
  const ids = providerKind(target).map((p) => p.id);
  return target === 'meetings' ? ['orukeet', ...ids.filter((id) => id !== 'orukeet')] : ids;
}
const presetEndpoints = (target, provider) => providerKind(target).find((p) => p.id === provider)?.endpoints || [];
function modelStatus(m) {
  if (MODEL_STAGES[m.stage]) {
    const stage = t(MODEL_STAGES[m.stage]);
    return { tone: 'busy', text: Number.isFinite(m.percent) ? t('settings.model.progress', { stage, percent: Math.round(m.percent) }) : stage };
  }
  if (m.stage === 'failed') return { tone: 'bad', text: t('settings.model.failed') };
  if (m.stage === 'missing') return { tone: 'off', text: t('settings.model.missing', { size: bytes(m.sizeBytes) }) };
  if (m.stage === 'unavailable') return { tone: 'bad', text: t('settings.model.unavailable') };
  if (m.active === 'error') return { tone: 'bad', text: t('settings.model.loadFailed') };
  if (m.active === 'loading') return { tone: 'busy', text: t('settings.model.loading') };
  if (m.active) return { tone: m.active === 'loaded' ? 'ok' : 'off', text: t('settings.model.active', { state: t(MODEL_ACTIVE[m.active]) }) };
  return { tone: 'off', text: t(m.id === 'nemotron' ? 'settings.speakers.modelInstalled' : 'settings.model.installed') };
}
function modelRows(m) {
  const s = modelStatus(m), busy = Boolean(MODEL_STAGES[m.stage]);
  const failure = s.tone === 'bad' && m.error ? `<div class="desc">${esc(cut(m.error))}</div>` : '';
  const files = row({ title: t('settings.model.files'), descHtml: m.path ? mono(m.path) : '', below: (busy && Number.isFinite(m.percent) ? progressBar(m.percent) : '') + failure,
    side: `<span class="model-status">${status(s.tone, s.text)}</span>` });
  const actions = [];
  if (busy) actions.push(smallBtn(`model:${m.id}:cancel`, t('settings.model.cancel')));
  else if (m.stage === 'missing' || m.stage === 'failed') actions.push(smallBtn(`model:${m.id}:download`, t('settings.model.download'), 'primary', icons.download));
  if (!busy && m.removable && !m.active && m.stage === 'installed') actions.push(smallBtn(`model:${m.id}:remove`, t('settings.model.remove'), 'secondary danger'));
  if (m.error) actions.push(detailsBtn(`model:${m.id}:details`));
  if (m.location === 'ownkey') actions.push(`<span class="model-note">${esc(t('settings.model.inOwnkey'))}</span>`);
  return files + (actions.length ? `<div class="model-actions">${actions.join('')}</div>` : '');
}
function orukeetCard() {
  const folder = state.config.local.modelFolder;
  const folderRow = row({ title: t('settings.model.folder'), desc: t('settings.model.folderHelp'),
    below: folder ? `<div class="value plain mono selectable">${esc(folder)}</div>` : `<div class="value plain">${esc(t('settings.model.folderAuto'))}</div>`,
    side: `<div class="side">${folder ? smallBtn('folder-reset:models', t('settings.model.folderReset')) : ''}${smallBtn('folder:models', t('common.browse'))}</div>` });
  const idleRow = row({ title: t('settings.model.idle'), desc: idleError ? '' : t('settings.model.idleHelp'),
    below: idleError ? `<div class="desc field-error">${esc(t('settings.model.idleInvalid'))}</div>` : '',
    side: `<span class="with-unit"><input class="input" type="number" min="0" max="1440" step="1" data-field="local.idleMinutes"
      aria-label="${esc(t('settings.model.idle'))}" /><span>${esc(t('settings.model.minutes'))}</span></span>` });
  const about = paragraph(t('settings.orukeet.about'), 'card-text');
  return card(`${about}${modelRows(state.models.orukeet)}${folderRow}${idleRow}${cardFoot('settings.orukeet.licence', 'orukeet')}`, 'model-card');
}
function dictionaryPage() {
  const { vocabulary, corrections } = state.config.dictionary, correcting = dictionary.correcting;
  const entries = [...vocabulary.map((word) => ({ kind: 'word', sort: word.toLowerCase(), word })),
    ...corrections.map((c) => ({ kind: 'fix', sort: c.to.toLowerCase(), from: c.from, to: c.to }))].sort((a, b) => a.sort.localeCompare(b.sort, language()));
  const input = (name, label, extra = '') => `<label>${esc(t(label))}<input type="text" data-field="dict.${name}" spellcheck="false" autocomplete="off"${extra} /></label>`;
  const fields = correcting ? `${input('from', 'settings.dictionary.from')} <span class="dict-arrow" aria-hidden="true">→</span> ${input('to', 'settings.dictionary.to')}`
    : input('word', 'settings.dictionary.word', ` placeholder="${esc(t('settings.dictionary.wordPlaceholder'))}"`);
  const add = `<div class="form"><div class="dict-form">${fields}<button class="btn primary" data-a="dict-add">${
    esc(t(correcting ? 'settings.dictionary.addCorrection' : 'settings.dictionary.addWord'))}</button></div>${
    dictionary.error ? `<span class="field-help bad" role="alert">${esc(dictionary.error)}</span>` : ''}</div>`;
  const rows = !entries.length ? paragraph(t('settings.dictionary.empty'), 'card-text') : entries.map((e) => {
    const label = e.kind === 'word' ? e.word : e.from, remove = esc(t('settings.dictionary.removeEntry', { entry: label }));
    const title = e.kind === 'word' ? esc(e.word) : `<span>${esc(e.from)}</span><span class="arrow" aria-hidden="true">→</span><span class="to">${esc(e.to)}</span>`;
    return `<div class="row static dict-row"><div class="text"><div class="title">${title}</div></div>
      <span class="tag">${esc(t(e.kind === 'word' ? 'settings.dictionary.hint' : 'settings.dictionary.fix'))}</span>
      <button class="icon-btn sm" data-a="dict-remove:${e.kind}:${esc(encodeURIComponent(label))}" title="${remove}" aria-label="${remove}">${icons.trash}</button></div>`;
  }).join('');
  const mode = row({ title: t('settings.dictionary.correct'), desc: t('settings.dictionary.correctHelp'), toggle: correcting, action: 'dict-mode' });
  return { title: t('settings.dictation.dictionary'), sections: [section('intro', paragraph(t('settings.dictionary.intro'))),
    section('list', groupTitle(dictionaryCount() || t('settings.dictionary.vocabulary')) + card(mode + add + rows)),
    section('how', groupTitle(t('settings.dictionary.how')) + paragraph(t('settings.dictionary.howWords')) + paragraph(t('settings.dictionary.howCorrections')))] };
}
function fillersPage() {
  const f = state.config.fillers;
  const languages = Object.keys(FILLER_WORDS).map((code) => row({ title: languageName(code), desc: FILLER_WORDS[code].join(', '), toggle: f.languages.includes(code),
    action: `filler-language:${code}`, disabled: !f.enabled })).join('');
  const custom = `<div class="form"><label>${esc(t('settings.fillers.custom'))}<input type="text" data-field="fillers.custom" spellcheck="false" autocomplete="off"
    placeholder="${esc(t('settings.fillers.customPlaceholder'))}" /><span class="field-help">${esc(t('settings.fillers.customHelp'))}</span></label></div>`;
  const line = (title, cls, text) => row({ title: t(title), below: `<div class="preview-line ${cls}">${esc(text)}</div>` });
  return { title: t('settings.dictation.fillers'), sections: [section('intro', paragraph(t('settings.fillers.intro'))),
    section('main', groupTitle('') + card(toggleRow('fillers.enabled', 'settings.fillers.remove', 'settings.fillers.removeHelp'))),
    section('languages', groupTitle(t('settings.fillers.languages')) + card(languages)), section('custom', groupTitle('') + card(custom)),
    section('preview', groupTitle(t('settings.fillers.preview')) + card(line('settings.fillers.heard', 'heard', FILLER_SAMPLE) +
      line('settings.fillers.typed', 'typed', preview.text || FILLER_SAMPLE)))] };
}
function rewritingPage() {
  const r = state.config.rewriting;
  const instructions = `<div class="form"><label>${esc(t('settings.rewriting.instructions'))}<input type="text" data-field="rewriting.instructions" autocomplete="off"
    placeholder="${esc(t('settings.rewriting.instructionsPlaceholder'))}" /></label></div>`;
  return { title: t('settings.dictation.rewriting'), sections: [section('intro', paragraph(t('settings.rewriting.intro'))),
    section('form', groupTitle(t('settings.rewriting.textModel')) + paragraph(t('settings.rewriting.textModelHelp')) + card(providerForm('rewriting'))),
    section('polish', groupTitle(t('settings.rewriting.polish')) + card(toggleRow('rewriting.auto', 'settings.rewriting.auto', 'settings.rewriting.autoHelp') +
      chooseRow('rewriting.tone', 'settings.rewriting.tone', labelOf(TONES, r.tone)) +
      toggleRow('rewriting.formatting', 'settings.rewriting.formatting', 'settings.rewriting.formattingHelp') + instructions)),
    section('edits', groupTitle(t('settings.rewriting.voiceEdits')) + card(rewriteKeyRow()))] };
}
// The meeting provider's form, with Orukeet's download when meetings use it, then speaker diarization right under it.
function meetingTranscriptionPage() {
  const sections = [section('intro', paragraph(t('settings.meetingTranscription.intro'), 'intro')), section('form', groupTitle('') + card(providerForm('meetings')))];
  if (formValue('meetings', 'provider') === 'orukeet') sections.push(section('orukeet', groupTitle(t('settings.orukeet.title')) + orukeetCard()));
  if (feature('speakers')) sections.push(...diarizationSections());
  return { title: t('settings.meetingTranscription.title'), sections };
}
// Settings > API keys: one key per provider, for every feature that uses it. The providers the features use come first; below them each feature with its
// provider and whether it works, which opens its page. A feature that doesn't work while a saved key would fix it offers that in one click.
function keysPage() {
  const ids = state.providers.keys || [], used = ids.filter((id) => featuresOn(id).length), other = ids.filter((id) => !used.includes(id));
  // One filled Save on the page: the field the user opened last, else the first one that opened by itself.
  const open = [...used, ...other].filter(keyFieldOpen), primary = [...keyEditing].filter((id) => open.includes(id)).pop() || open[0];
  const rows = (list) => card(list.map((id) => keyRows(id, id === primary)).join(''));
  return { title: t('settings.keys.title'), sections: [section('intro', paragraph(t('settings.keys.intro'))),
    ...(used.length ? [section('used', groupTitle(t('settings.keys.inUse')) + rows(used))] : []),
    section('other', groupTitle(t(used.length ? 'settings.keys.other' : 'settings.keys.providers')) + rows(other)),
    section('features', groupTitle(t('settings.keys.features')) + paragraph(t('settings.keys.featuresHelp')) + card(PROVIDER_FORMS.map(featureRow).join('')))] };
}
// A provider's key field is open while the user enters a key, and by itself for a provider a feature uses without a key: the one thing to do there.
const keyFieldOpen = (id) => keyEditing.has(id) || (!keySavedFor(id) && featuresOn(id).some((target) => featureUsed(target) && waitsForKey(target)));
// One provider: its key, the features that send it, its field while that's open, and a row for each feature that keeps another key or none.
function keyRows(id, primary) {
  const name = providerLabel(id), saved = keySavedFor(id), users = featuresOn(id), sending = users.filter(followsSharedKey), editing = keyFieldOpen(id);
  const desc = [sending.length ? t('settings.keys.usedFor', { features: featureNames(sending) }) : t('settings.keys.notUsed'), id === 'ollama' ? t('settings.keys.ollama') : ''];
  const side = editing ? '' : `<div class="side">${saved ? `${status('ok', t('settings.provider.keySaved'))}${smallBtn(`key-edit:${id}`, t('common.replace'))}${
    smallBtn(`key-remove:${id}`, t('common.remove'), 'secondary danger')}` : smallBtn(`key-edit:${id}`, t('settings.keys.add'), 'secondary', icons.plus)}</div>`;
  const note = keyStatus[id]?.kind === 'saved' ? `<div class="desc note ok">${icons.check}<span>${esc(t('settings.provider.saved'))}</span></div>` : '';
  let html = row({ title: name, desc: desc.filter(Boolean).join(' '), below: note, side, cls: 'key-row' }) + (editing ? keyForm(id, primary) : '');
  // A feature that kept another key from before keys were shared, or whose key an older Voice removed, does so until the user switches it to the key above.
  for (const target of users.filter((target) => !followsSharedKey(target))) {
    const own = state.config[target].ownKey;
    html += row({ lead: leadIcon('warn top', 'info'), title: t(own ? 'settings.keys.ownKey' : 'settings.keys.notUsing', { feature: t(FEATURES[target].title), provider: name }),
      desc: t(own ? 'settings.keys.ownKeyHelp' : 'settings.keys.notUsingHelp'), cls: 'key-own',
      side: saved ? `<div class="side">${smallBtn(`remove-key:${target}`, t('settings.keys.useThis'))}</div>` : '' });
  }
  return html;
}
function keyForm(id, primary) {
  const name = providerLabel(id), ks = keyStatus[id], failed = ks?.kind === 'failed' || ks?.kind === 'invalid';
  const message = failed ? `<span class="form-status bad">${esc(ks.message)}${ks.detail ? ` ${detailsBtn(`key-details:${id}`)}` : ''}</span>` : '';
  const cancel = keySavedFor(id) || keyEditing.has(id) ? `<button class="btn secondary" data-a="key-cancel:${id}">${esc(t('common.cancel'))}</button>` : '';
  // Dictation that can't work yet switches to this provider in the same step, unless the box is cleared.
  const offer = !keyOffer(id) ? '' : `<label class="check-row key-also"><input type="checkbox" data-also="${id}" ${keyAlso[id] !== false ? 'checked' : ''} /><span>${
    esc(t('settings.keys.alsoUse', { provider: name }))}</span></label><span class="field-help">${
    esc(t('settings.keys.alsoUseHelp', { model: defaultModel('transcription', id) }))}</span>`;
  return `<div class="form key-form" data-form="key-${id}"><label>${esc(t('settings.keys.keyFor', { provider: name }))}<input type="password" data-field="key.${id}"
    autocomplete="off" spellcheck="false" placeholder="${esc(t('settings.provider.keyPlaceholder'))}" ${failed ? 'aria-invalid="true"' : ''} /></label>${offer}
    <div class="form-actions">${message}${cancel}<button class="btn ${primary ? 'primary' : 'secondary'}" data-a="key-save:${id}" ${ks?.kind === 'saving' ? 'disabled' : ''}>${
    esc(t('common.save'))}</button></div></div>`;
}
// A feature on the API keys page: its provider and model, whether it works, the way to its page, and the one-click fix when a saved key would make it work.
function featureRow(target) {
  const c = state.config[target], [tone, text] = FEATURE_STATES[featureState(target)] || FEATURE_STATES.ready, fix = keyFix(target);
  const html = row({ title: t(FEATURES[target].title), value: [providerLabel(c.provider, target), c.provider === 'orukeet' ? '' : c.model].filter(Boolean).join(' · '),
    side: status(tone, t(text)), action: `go:${FEATURES[target].page}` });
  if (!fix) return html;
  const provider = providerLabel(fix);
  return `${html}<div class="card-actions">${smallBtn(`key-use:${target}:${fix}`, t('settings.keys.use', { provider }))}<span class="card-actions-note">${
    esc(t('settings.keys.useHelp', { provider, model: defaultModel(target, fix) }))}</span></div>`;
}
function speakersPage() {
  const m = state.config.meetings, model = m.provider === 'orukeet' ? '' : m.model;
  const link = row({ title: t('settings.meetingTranscription.title'), desc: t('settings.diarization.linkHelp'),
    value: [providerLabel(m.provider, 'meetings'), model].filter(Boolean).join(' · '), action: 'go:meetingTranscription' });
  return { title: t('settings.meetings.speakers'), sections: [section('transcription', groupTitle('') + card(link)), ...diarizationSections()] };
}
function storagePage() {
  const s = state.storage;
  const folderRow = row({ title: t('settings.storage.folder'), descHtml: mono(s.folder),
    below: `<div class="desc">${esc(t('settings.storage.usage', { size: bytes(s.usedBytes), free: bytes(s.freeBytes) }))}</div>`,
    side: `<div class="side">${smallBtn('open:recordings', t('common.openFolder'))}</div>` });
  const sections = [section('local', groupTitle(t('settings.storage.local')) + card(folderRow) + (feature('screen') ? paragraph(t('settings.storage.disk')) : ''))];
  if (feature('sync')) sections.push(...syncSections());
  else if (state.config.storage.sync?.enabled) sections.push(section('sync', groupTitle(t('settings.sync.inBucket')) + syncUnavailableCard()));
  return { title: t('settings.meetings.storage'), sections };
}
function syncUnavailableCard() {
  const details = state.sync?.lastError?.message ? syncDetails('unavailable') : '';
  return card(row({ title: t('settings.sync.title'), toggle: true, action: 'toggle:storage.sync.enabled', cls: 'sync-switch' }) +
    `<div class="sync-status">${status('bad', t('settings.sync.unavailable'))}<p class="sync-note">${esc(t('settings.sync.unavailableHeld'))}${details}</p></div>`);
}
function syncSections() {
  const check = leadIcon('', 'check');
  return [section('sync', groupTitle(t('settings.sync.inBucket')) + syncSwitchCard()), section('sync-connection', groupTitle('') + syncConnectionCard()),
    section('sync-privacy', groupTitle('') + card(row({ title: t('settings.sync.encrypted'), lead: check }) + row({ title: t('settings.sync.videoAfter'), lead: check }))),
    section('sync-key', groupTitle('') + syncKeyCard()), section('sync-bucket', groupTitle('') + syncBucketCard())];
}
function syncSwitchCard() {
  const sync = state.config.storage.sync, refused = !sync.enabled && syncRefused.size > 0, waits = (!sync.tested && !sync.enabled) || refused, lines = syncStatus();
  const desc = refused ? t('settings.sync.refused') : waits ? t('settings.sync.needsTest')
    : sync.enabled ? t('settings.sync.help') : `${t('settings.sync.help')} ${t('settings.sync.backfill')}`;
  return card(row({ title: t('settings.sync.title'), desc, toggle: sync.enabled, action: 'toggle:storage.sync.enabled', disabled: waits, cls: 'sync-switch' }) +
    (lines ? `<div class="sync-status">${lines}</div>` : ''));
}
function syncStatus() {
  const s = state.sync;
  if (!s) return '';
  const note = (html, cls = '') => `<p class="sync-note ${cls}">${html}</p>`, quiet = (text) => note(esc(text), 'quiet'), kept = () => note(esc(t('settings.sync.keptLocal')));
  const waiting = () => (s.waiting > 0 ? quiet(t('settings.sync.waiting', { count: s.waiting })) : ''), last = s.lastError?.message ? syncDetails('last') : '';
  const lines = {
    idle: () => [status('ok', t('settings.sync.upToDate')), s.lastUpload ? quiet(t('settings.sync.lastUpload', { time: dateTime(s.lastUpload) })) : ''],
    uploading: () => [status('busy', t('settings.sync.waiting', { count: s.waiting }))],
    live: () => [status('busy', t('settings.sync.live')), quiet(t('settings.sync.waiting', { count: s.waiting }))],
    retrying: () => [status('busy', t('settings.sync.retrying')), waiting(),
      s.oldestWaiting ? note(esc(t('settings.sync.waitingSince', { time: dateTime(s.oldestWaiting) })) + last, 'quiet') : '', kept()],
    failing: () => {
      const reason = s.lastError?.code !== 'failed' && SYNC_ERRORS[s.lastError?.code];
      return [status('bad', t('settings.sync.stopped')), reason || last ? note((reason ? esc(t(reason)) : '') + last) : '', waiting(), kept()];
    },
    unlocking: () => [status('busy', t('settings.sync.unlocking')), waiting()],
    key: () => (s.lastError?.code === 'key_denied'
      ? [status('bad', t('settings.sync.keyDenied')), smallBtn('sync-key-retry', t('common.tryAgain')), note(detailsBtn('sync-details:last')), waiting(), kept()]
      : [status('bad', t('settings.sync.keyUnreadable')), smallBtn('sync-key-use', t('settings.sync.keyUse'))]),
    paused: () => [status('bad', t('settings.sync.paused')), waiting(), kept()]
  };
  const parts = state.config.storage.sync.enabled && Object.hasOwn(lines, s.state) ? lines[s.state]() : [];
  if (s.lost > 0) parts.push(note(`${icons.warning}<span>${esc(t('settings.sync.lostLocal', { count: s.lost }))}</span>`, 'warn'));
  return parts.join('');
}
const syncError = (code) => t(SYNC_ERRORS[code] || 'settings.sync.error.failed');
function syncConnectionCard() {
  const sync = state.config.storage.sync, service = formValue('storage', 'sync.service') || 'upcloud', test = currentSyncTest();
  const field = (name, label, placeholder = '', extra = '') => `<label>${esc(t(label))}<input type="text" data-field="storage.sync.${name}" spellcheck="false" autocomplete="off" ${
    extra} ${placeholder ? `placeholder="${esc(placeholder)}"` : ''} ${syncRefused.has(`sync.${name}`) ? 'aria-invalid="true"' : ''} /></label>`;
  const services = [['upcloud', 'UpCloud Managed Object Storage'], ['r2', 'Cloudflare R2'], ['other', t('settings.sync.other')]]
    .map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
  const secret = sync.secretSaved && !syncReplacing ? keySavedField(t('settings.sync.secretKey'), 'sync-secret-replace', 'sync-secret-remove')
    : `<label>${esc(t('settings.sync.secretKey'))}<input type="password" data-field="storage.sync.secret" autocomplete="off" spellcheck="false" /></label>`;
  const statusHtml = testLine(test, { testing: 'settings.sync.testing', ok: 'settings.sync.testOk', failed: syncError(test?.code), details: 'sync-details:test',
    idle: syncRefused.size ? `<span class="form-status grow bad"><span>${esc(t('settings.sync.refused'))}</span></span>` : '' });
  const otherKeys = test?.kind === 'ok' && test.otherKeys > 0 ? `<span class="field-help">${esc(t('settings.sync.otherKeys'))}</span>` : '';
  return card(`<div class="form" data-form="sync">
    <label>${esc(t('settings.sync.service'))}<select data-field="storage.sync.service">${services}</select></label>
    ${field('endpoint', 'settings.sync.endpoint', SYNC_ENDPOINTS[service], 'inputmode="url"')}${field('region', 'settings.sync.region', service === 'r2' ? 'auto' : '')}
    ${field('bucket', 'settings.sync.bucket')}${field('prefix', 'settings.sync.prefix')}${field('accessKeyId', 'settings.sync.accessKey')}
    ${secret}${otherKeys}
    <div class="form-actions">${statusHtml}<button class="btn primary" data-a="sync-test" ${test?.kind === 'testing' || !sync.secretSaved || syncRefused.size ? 'disabled' : ''}>${
      esc(t('settings.sync.test'))}</button></div></div>`);
}
const syncConnectionKey = () => JSON.stringify([...SYNC_FIELDS.map((name) => state.config.storage.sync[name] ?? ''), secretVersion]);
const currentSyncTest = () => (syncTest && !syncRefused.size && syncTest.for === syncConnectionKey() ? syncTest : null);
function syncKeyCard() {
  const s = state.sync || {}, key = s.key || {}, other = s.otherKeys > 0 ? `<div class="desc">${esc(t('settings.sync.otherKeys'))}</div>` : '';
  const saved = key.exported ? `<div class="desc">${esc(t('settings.sync.keySaved', { id: key.id || '–' }))}</div>`
    : `<div class="desc key-note">${esc(t('settings.sync.keyNotSaved'))}</div>`;
  return card(row({ title: t('settings.sync.recovery'), desc: t('settings.sync.recoveryHelp'), below: saved + other }) + `<div class="card-actions"><button class="btn sm ${
    key.exported ? 'secondary' : 'primary'}" data-a="sync-key-show" ${s.state === 'key' || s.state === 'unlocking' ? 'disabled' : ''}>${esc(t('settings.sync.keyShow'))}</button>${
    smallBtn('sync-key-use', t('settings.sync.keyUse'))}</div>`);
}
function syncBucketCard() {
  const sync = state.config.storage.sync;
  return card(row({ title: t('settings.sync.retention'), desc: t('settings.sync.retentionHelp'),
    side: segmented('storage.sync.retention', SYNC_RETENTION, sync.retention || 'keep', t('settings.sync.retention')) }) +
    row({ title: t('settings.sync.cache'), desc: t('settings.sync.cacheHelp', { size: bytes(state.storage.cacheBytes ?? 0) }),
      side: segmented('storage.sync.cache', SYNC_CACHE, sync.cache || 'gb5', t('settings.sync.cache')) }) + pullRow(state.sync) + restoreRow(state.sync?.restore || {}));
}
function pullRow(s) {
  if (!s || s.state === 'off' || !s.pull) return '';
  const p = s.pull, failed = p.error && !p.running;
  const line = p.running ? t('settings.sync.pullRunning') : failed ? t('settings.sync.pullFailed') : p.at ? t('settings.sync.pullAt', { time: dateTime(p.at) }) : '';
  const below = !line ? '' : failed ? `<div class="desc field-error">${esc(line)}${syncDetails('pull')}</div>` : `<p class="sync-note quiet">${esc(line)}</p>`;
  return row({ title: t('settings.sync.pull'), desc: t('settings.sync.pullHelp'), below });
}
function restoreRow(r) {
  const details = r.error ? syncDetails('restore') : '';
  if (r.state === 'restoring') {
    return row({ title: t('settings.sync.restoring', { done: r.done ?? 0, total: r.total ?? 0 }), below: progressBar(r.total ? (100 * r.done) / r.total : 0) });
  }
  if (r.available > 0) {
    const below = r.state === 'failed' ? `<div class="desc field-error">${esc(t('settings.sync.restoreFailed'))}${details}</div>` : '';
    return row({ title: t('settings.sync.restoreAvailable', { count: r.available }), desc: t('settings.sync.restoreHelp'), below,
      side: smallBtn('sync-restore', t('settings.sync.restore'), 'primary') });
  }
  if (r.state === 'failed') return row({ lead: leadIcon('warn', 'warning'), title: t('settings.sync.restoreFailed'), descHtml: details.trim() });
  return r.state === 'done' ? row({ lead: leadIcon('ok', 'check'), title: t('settings.sync.restored') }) : '';
}
function rukooPage() {
  const r = state.rukoo;
  const help = { connected: r.clientVersion ? t('settings.rukoo.version', { version: r.clientVersion, protocol: r.protocol }) : '', notRunning: t('settings.rukoo.notRunningHelp'),
    rukooOutdated: t('settings.rukoo.rukooOutdatedHelp'), voiceOutdated: t('settings.rukoo.voiceOutdatedHelp'), refused: t('settings.rukoo.refusedHelp') }[r.state];
  const connection = card(row({ title: t('settings.status.rukoo'), desc: help, side: rukooStatus() }) +
    row({ title: t('settings.rukoo.address'), side: tail(r.port ? `127.0.0.1:${r.port}` : '–', 'mono selectable') }) +
    row({ title: t('settings.rukoo.file'), descHtml: mono(r.discoveryPath), side: smallBtn('open:bridge', t('common.openFolder')) }) +
    (r.state === 'connected' ? row({ title: t('settings.rukoo.behind'), side: tail(String(r.behind ?? 0)) }) : ''));
  const token = card(row({ title: t('settings.rukoo.token'), desc: tokenDone ? t('settings.rukoo.newTokenDone') : t('settings.rukoo.newTokenHelp'),
    side: smallBtn('new-token', t('settings.rukoo.newToken')) }));
  return { title: t('settings.status.rukoo'), sections: [section('connection', groupTitle(t('settings.rukoo.connection')) + connection + paragraph(t('settings.rukoo.about'))),
    section('token', groupTitle('') + token)] };
}
function importPage() {
  const o = state.ownkey, report = o.report;
  const modelList = o.models.length ? list(o.models.map((m) => `${m.name} (${bytes(m.sizeBytes)})`)) : t('settings.import.noModels');
  const found = card(row({ title: t('settings.import.config'),
    descHtml: o.configFound ? tHtml('settings.import.found', { path: mono(o.configPath) }) : esc(t('settings.import.notFound')) }) +
    row({ title: t('settings.import.last'), side: tail(o.lastImport ? dateTime(o.lastImport) : t('settings.import.never')) }) +
    row({ title: t('settings.import.models'), desc: `${modelList}. ${o.models.length ? t('settings.import.modelsHelp') : ''}`.trim() }));
  const sections = [section('found', groupTitle('') + found)];
  if (report) {
    const area = (title, value, extra) => row({ title, descHtml: value ? esc(value) + (extra ? `<br>${esc(extra)}` : '') : esc(t('settings.import.notSet')) });
    const providerLine = (p, target) => (p ? [providerLabel(p.provider, target), p.model].filter(Boolean).join(' · ') : '');
    const keyLine = (p) => (p?.keyImported ? t('settings.import.keyImported', { provider: providerLabel(p.provider) }) : '');
    const { meetings: m, fillers: f, hotkeys: k } = report;
    const rows = area(t('settings.import.keys'), k && t('settings.import.keysValue', { key: keyName(k.dictation), rewriteKey: keyName(k.rewrite) })) +
      area(t('settings.dictation.transcription'), providerLine(report.transcription, 'transcription'), keyLine(report.transcription)) +
      area(t('settings.dictation.rewriting'), providerLine(report.rewriting, 'rewriting'), keyLine(report.rewriting)) +
      area(t('settings.dictation.dictionary'), report.dictionary && countLine(report.dictionary.words, report.dictionary.corrections)) +
      area(t('settings.dictation.fillers'), f && (f.enabled ? t('settings.import.fillersOn', { languages: list(f.languages.map(languageName)) }) : t('common.off'))) +
      area(t('settings.groups.meetings'), m && `${providerLabel(m.provider, 'meetings')} · ${t('settings.import.retention', { retention: labelOf(RETENTION, m.retention) })}`,
        m && m.provider !== 'orukeet' ? t(m.consent ? 'settings.import.consentKept' : 'settings.import.consentAsk') : '');
    sections.push(section('report', groupTitle(t('settings.import.tookOver')) + card(rows)));
    const skipped = row({ title: t('settings.import.summaries'), desc: t('settings.import.summariesWhy') });
    if (report.skipped?.includes('summaries')) sections.push(section('skipped', groupTitle(t('settings.about.notImported')) + card(skipped)));
  }
  const failed = importStatus?.kind === 'failed' ? `<span class="field-error">${esc(t('settings.import.failed', { error: importStatus.message }))}</span>` : '';
  sections.push(section('action', `<div class="page-actions"><p>${esc(state.devMode ? t('settings.import.dev') : t('settings.import.readOnly'))}${failed ? `<br>${failed}` : ''}</p>
    <button class="btn primary" data-a="import" ${state.devMode || !o.configFound || importStatus?.kind === 'running' ? 'disabled' : ''}>${
      esc(t(o.lastImport ? 'settings.import.again' : 'settings.import.run'))}</button></div>`));
  return { title: t('settings.about.import'), sections };
}
const PAGE_BUILDERS = {
  main: mainPage, keys: keysPage, transcription: transcriptionPage, dictionary: dictionaryPage, fillers: fillersPage, rewriting: rewritingPage,
  meetingTranscription: meetingTranscriptionPage, speakers: speakersPage, storage: storagePage, rukoo: rukooPage, import: importPage
};
// While a button is pressed, redraws wait until its click has gone out: Chromium drops a click whose button was replaced.
document.addEventListener('pointerdown', (e) => (pressing = Boolean(e.target.closest?.('button, [data-a]'))), true);
function pressDone() {
  if (!pressing) return;
  const wanted = redrawAfterPress;
  pressing = false; redrawAfterPress = null;
  if (wanted) setTimeout(() => render(wanted));
}
document.addEventListener('pointerup', pressDone, true);
document.addEventListener('pointercancel', pressDone, true);
window.addEventListener('blur', pressDone);
function render({ full = false } = {}) {
  if (!state) return;
  if (pressing) { redrawAfterPress = { full: full || Boolean(redrawAfterPress?.full) }; return; }
  const view = PAGE_BUILDERS[current()](), top = current() === 'main', inner = page.querySelector('.page-inner');
  const sectionsHtml = () => view.sections.map((s) => `<section data-section="${s.id}">${s.html}</section>`).join('');
  const remember = () => (rendered = new Map(view.sections.map((s) => [s.id, s.html])));
  if (full || !inner || page.dataset.view !== current()) {
    page.dataset.view = current();
    page.innerHTML = `<div class="page-bar ${top ? 'top' : ''}">${top ? '' : `<button class="icon-btn" data-a="back" title="${esc(t('common.back'))}" aria-label="${
      esc(t('common.back'))}">${icons.back}</button>`}<h1>${esc(view.title)}</h1></div><div class="page-scroll"><div class="page-inner">${sectionsHtml()}</div></div>`;
    remember(); return fill(page);
  }
  page.querySelector('.page-bar h1').textContent = view.title;
  if (view.sections.map((s) => s.id).join() !== [...rendered.keys()].join()) {
    const keep = captureFocus();
    inner.innerHTML = sectionsHtml(); remember(); fill(inner);
    return restoreFocus(keep);
  }
  for (const s of view.sections) {
    if (rendered.get(s.id) === s.html) continue;
    const node = inner.querySelector(`[data-section="${s.id}"]`), keep = node.contains(document.activeElement) ? captureFocus() : null;
    node.innerHTML = s.html; rendered.set(s.id, s.html); fill(node); restoreFocus(keep);
  }
}
function captureFocus() {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const selector = el.dataset.field ? `[data-field="${el.dataset.field}"]` : el.dataset.a ? `[data-a="${el.dataset.a}"]` : null;
  if (!selector) return null;
  let selection = null;
  try { if (el.selectionStart != null) selection = [el.selectionStart, el.selectionEnd]; } catch {}
  return { selector, selection };
}
function restoreFocus(keep) {
  const el = keep && page.querySelector(keep.selector);
  if (!el) return;
  el.focus({ preventScroll: true });
  try { if (keep.selection) el.setSelectionRange(...keep.selection); } catch {}
}
function formValue(form, name) {
  const value = drafts[form]?.[name];
  if (value !== undefined) return value;
  if (PROVIDER_FORMS.includes(form)) return name === 'apiKey' ? '' : state.config[form][name] ?? '';
  if (form === 'diarization') return savedDiarization(name);
  return form === 'dict' ? '' : getPath(state.config, `${form}.${name}`) ?? '';
}
function fill(root) {
  for (const el of root.querySelectorAll('[data-field]')) {
    if (el.type === 'checkbox') continue;
    const value = String(formValue(...splitField(el.dataset.field)));
    if (el.value !== value) el.value = value;
  }
}
async function attempt(call, key = 'settings.errors.failed', before = null) {
  try { await call(); return true; } catch (error) { before?.(); await showError(t(key), error?.message); return false; }
}
async function setValue(key, value) {
  const before = getPath(state.config, key);
  setPath(state.config, key, value); render();
  try { await invoke('settings_set', { key, value }); return true; } catch (error) {
    const code = error?.code;
    setPath(state.config, key, before); render();
    await showError(t(code === 'same_key' ? 'settings.rewriting.sameKey' : code === 'needs_test' ? 'settings.sync.needsTest'
      : code === 'invalid_value' && key === 'storage.sync.endpoint' ? 'settings.sync.error.endpoint' : 'settings.errors.failed'), error?.message);
    return false;
  }
}
async function choose({ title, options, current: value, note }) {
  const choice = (o, i) => `<button class="radio-row" role="radio" aria-checked="${o.value === value}" data-i="${i}" ${o.disabled ? 'disabled' : ''}><span class="radio ${
    o.value === value ? 'on' : ''}"></span><span class="rt"><span class="rl">${esc(o.label)}</span>${o.hint ? `<span class="rh">${esc(o.hint)}</span>` : ''}</span></button>`;
  return dialog({
    title, body: `${note ? `<p class="note">${esc(note)}</p>` : ''}<div class="choices" role="radiogroup">${options.map(choice).join('')}</div>`,
    buttons: [{ label: t('common.cancel'), value: null }],
    onRender(body, done) {
      body.querySelectorAll('.radio-row').forEach((b) => b.addEventListener('click', () => done(options[Number(b.dataset.i)].value)));
      (body.querySelector('.radio.on')?.parentElement || body.querySelector('.radio-row:not(:disabled)'))?.focus();
    }
  });
}
async function keyChoice(role) {
  const c = state.config, current = getPath(c, role), offered = macos() ? MAC_HOTKEYS : HOTKEYS, ownkeyKeys = state.ownkey.running ? state.ownkey.keys : [];
  const taken = Object.fromEntries(Object.keys(KEY_ROLES).filter((other) => other !== role).map((other) => [getPath(c, other), KEY_ROLES[other]])
    .filter(([key]) => key && key !== 'off'));
  const listed = KEY_ORDER.filter((key) => offered.includes(key) || key === current);
  const options = (role === 'dictation.hotkey' ? listed : ['off', ...listed]).map((key) => ({
    value: key, label: keyName(key), disabled: Boolean(taken[key]), hint: taken[key] ? t(taken[key]) : ownkeyKeys.includes(key) ? t('settings.keys.ownkey') : ''
  }));
  const value = await choose({ title: t(KEY_TITLES[role]), options, current, note: state.devMode && !macos() ? t('settings.keys.dev') : '' });
  if (value != null && value !== current) setValue(role, value);
}
async function pick(key, title, options) {
  const value = await choose({ title, options, current: getPath(state.config, key) });
  if (value != null && value !== getPath(state.config, key)) setValue(key, value);
}
function chooseValue(key) {
  if (Object.hasOwn(KEY_ROLES, key)) return keyChoice(key);
  if (Object.hasOwn(PAIR_CHOICES, key)) return pick(key, t(PAIR_CHOICES[key][0]), PAIR_CHOICES[key][1].map(([value, label]) => ({ value, label: t(label) })));
  if (key !== 'ui.language') return undefined;
  return pick(key, t('settings.general.language'), [{ value: 'system', label: t('common.system') }, ...UI_LANGUAGES.map(([value, label]) => ({ value, label }))]);
}
function clearForm(form, withDraft = true) { if (withDraft) delete drafts[form]; delete formStatus[form]; delete modelLists[form]; }
function providerChanged(target, provider) {
  const local = provider === 'orukeet';
  Object.assign(draft(target), { provider, apiKey: '', replacingKey: false, endpoint: local ? '' : presetEndpoints(target, provider)[0] || '',
    model: local ? ORUKEET_MODEL : defaultModel(target, provider) });
  clearForm(target, false); render();
}
async function submitProvider(target, values) {
  render();
  try {
    await invoke('settings_save_provider', { save: values });
    delete drafts[target];
    formStatus[target] = { kind: 'saved', message: t('settings.provider.saved') };
  } catch (error) { formStatus[target] = { kind: 'failed', message: t('settings.provider.failed'), detail: errorText(error) }; }
  render();
}
async function saveProvider(target) {
  const saved = state.config[target], d = drafts[target] || {}, provider = formValue(target, 'provider'), local = provider === 'orukeet';
  const values = { target, provider, endpoint: local ? '' : String(formValue(target, 'endpoint')).trim() };
  values.model = local ? ORUKEET_MODEL : String(formValue(target, 'model')).trim();
  if (!local && !(values.endpoint && values.model)) {
    const problem = { rewriting: 'settings.provider.needRewrite', meetings: 'settings.provider.needMeeting' }[target] || 'settings.provider.needAudio';
    formStatus[target] = { kind: 'invalid', message: t(problem) }; return render();
  }
  // A provider's own host gets its key from API keys: null. Any other server's key is the form's, kept (null) only for the same provider at the same server.
  const sameServer = provider === saved.provider && serverOf(values.endpoint) === serverOf(saved.endpoint);
  values.apiKey = local ? '' : sharedKeyApplies(provider, values.endpoint) ? null : String(d.apiKey || '').trim() || (saved.keySaved && sameServer ? null : '');
  if (target === 'transcription') values.language = local ? 'auto' : formValue('transcription', 'language') || 'auto';
  if (target === 'meetings') values.consent = consentNeeded(provider, values.endpoint) ? consentValue(provider, values.endpoint, values.model) : false;
  formStatus[target] = { kind: local ? 'loading' : 'saving', message: t(local ? 'settings.provider.loadingOrukeet' : 'settings.provider.saving') };
  return submitProvider(target, values);
}
// Saves a provider's key from the API keys page. It goes to the app once and never comes back; the field empties.
async function saveKey(id) {
  const key = String(drafts.key?.[id] || '').trim();
  if (!key) { keyStatus[id] = { kind: 'invalid', message: t('settings.keys.empty') }; render(); return focusField(`key.${id}`); }
  // Read before the save changes the state: whether dictation switches to this provider in the same step, and which features follow the key.
  const alsoDictation = keyOffer(id) && keyAlso[id] !== false, following = featuresOn(id).filter(followsSharedKey);
  keyStatus[id] = { kind: 'saving' }; render();
  try { await invoke('settings_save_key', { provider: id, key }); } catch (error) {
    keyStatus[id] = { kind: 'failed', message: t('settings.provider.failed'), detail: errorText(error) }; return render();
  }
  if (String(drafts.key?.[id] || '').trim() === key) delete drafts.key[id];
  keyEditing.delete(id); delete keyAlso[id]; keyStatus[id] = { kind: 'saved' };
  // The app's state says so too; this shows it at once. A feature with its own key keeps it.
  state.config.apiKeys = { ...state.config.apiKeys, [id]: { saved: true } };
  for (const target of following) state.config[target].keySaved = true;
  render();
  // The state may have moved on while the key saved, such as Orukeet's download finishing: switch only while dictation still can't work.
  if (alsoDictation && dictationCanTakeKey()) await useProvider('transcription', id);
}
// Removes a provider's key for every feature that sends it, asking first while one does. A feature with its own key keeps that, and the dialog says so.
async function removeKey(id) {
  const users = featuresOn(id).filter((target) => followsSharedKey(target) && state.config[target].keySaved);
  const keeping = featuresOn(id).filter((target) => state.config[target].ownKey);
  const body = [t('settings.keys.removeBody', { features: featureNames(users) }), keeping.length ? t('settings.keys.removeKeeps', { features: featureNames(keeping) }) : ''];
  if (users.length && !(await confirmRemoval(t('settings.keys.removeTitle', { provider: providerLabel(id) }), body.filter(Boolean).join(' '), t('common.remove')))) return;
  await attempt(async () => {
    await invoke('settings_remove_key', { target: id });
    delete keyStatus[id];
    state.config.apiKeys = { ...state.config.apiKeys, [id]: { saved: false } };
    for (const target of users) state.config[target].keySaved = false;
    render();
  });
}
// The one-click fix on API keys: a feature that doesn't work switches to a provider with a saved key and the model Voice ships for it. Meeting audio
// still goes nowhere without consent (decision 10): the disclosure comes first, and its button is the agreement.
async function useProvider(target, provider, button) {
  const endpoint = presetEndpoints(target, provider)[0] || '', model = defaultModel(target, provider), save = { target, provider, endpoint, model, apiKey: null };
  if (target === 'transcription') save.language = state.config.transcription.language || 'auto';
  if (target === 'meetings') save.consent = consentNeeded(provider, endpoint);
  if (save.consent) {
    const m = meetingConsent(provider, endpoint, model);
    const agreed = await dialog({ title: m.title, body: `<div class="consent in-dialog">${consentFacts(m)}</div>`,
      buttons: [{ label: t('common.cancel'), value: false }, { label: m.agree, value: true, primary: true }] });
    if (!agreed) return;
  }
  if (button) button.disabled = true;
  await attempt(() => invoke('settings_save_provider', { save }), 'settings.provider.failed', () => button && (button.disabled = false));
}
async function refreshModels(target) {
  // A key typed in the form belongs to its server: at the provider's own host the app sends the key from API keys, so the form sends none.
  const ask = () => {
    const provider = formValue(target, 'provider'), endpoint = String(formValue(target, 'endpoint')).trim();
    return { provider, endpoint, typed: sharedKeyApplies(provider, endpoint) ? '' : String(drafts[target]?.apiKey || '').trim() };
  };
  const request = () => { const r = ask(); return `${r.provider}|${r.endpoint}|${r.typed}`; };
  const { provider, endpoint, typed } = ask(), asked = request();
  modelLists[target] = { status: 'loading', list: modelLists[target]?.list || [], for: asked }; render();
  let next;
  try {
    next = { status: 'done', list: await invoke('settings_list_models', { request: { target, provider, endpoint, apiKey: typed || null } }), for: asked };
  } catch (error) {
    next = { status: 'failed', list: [], error: errorText(error), for: asked };
  }
  if (modelLists[target]?.for !== asked || request() !== asked) return;
  modelLists[target] = next; render();
}
function diarizationProviderChanged(provider) {
  const info = pyannoteInfo(), live = stagedLive(), cloud = provider === 'pyannote';
  drafts.diarization = provider === savedDiarization('provider') ? {} : { provider, apiKey: '', endpoint: cloud ? info.endpoint : '', model: cloud ? info.defaultModel : '' };
  if (live !== null) drafts.diarization.liveSpeakers = live;
  delete formStatus.diarization; diarizationTest = null; render();
}
function toggleLive() {
  const otherServer = formValue('diarization', 'provider') === 'pyannote' && hostOf(pyannoteEndpoint()) !== hostOf(savedDiarization('endpoint'));
  if (!diarizationProviderPending() && !otherServer && stagedLive() === null) return setValue('meetings.liveSpeakers', !state.config.meetings.liveSpeakers);
  draft('diarization').liveSpeakers = !formLive(); delete formStatus.diarization; render();
  return null;
}
async function saveDiarization() {
  const provider = formValue('diarization', 'provider');
  const values = { target: 'diarization', provider, endpoint: '', model: '', apiKey: '', consent: false, liveSpeakers: stagedLive() };
  if (provider === 'pyannote') {
    values.endpoint = pyannoteEndpoint();
    values.model = formValue('diarization', 'model') || pyannoteInfo().defaultModel;
    values.apiKey = String(drafts.diarization?.apiKey || '').trim() || (state.config.meetings.diarizationKeySaved && savedDiarization('provider') === 'pyannote' ? null : '');
    values.consent = diarizationConsentNeeded(provider, values.endpoint) ? diarizationConsentChange(values.endpoint, diarizationConsentMode()) : null;
  }
  formStatus.diarization = { kind: 'saving', message: t('settings.provider.saving') };
  return submitProvider('diarization', values);
}
async function testDiarization() {
  const endpoint = pyannoteEndpoint(), typed = String(drafts.diarization?.apiKey || '').trim(), asked = diarizationTestFor(), run = ++diarizationTestRun;
  diarizationTest = { kind: 'testing', for: asked }; render();
  let result = { kind: 'ok', for: asked };
  try { await invoke('settings_test_diarization', { endpoint, apiKey: typed || null }); } catch (error) { result = failedTest(asked, error); }
  if (run !== diarizationTestRun) return;
  diarizationTest = result; render();
}
function setDisabled(action, disabled) { const button = page.querySelector(`[data-a="${action}"]`); if (button) button.disabled = disabled(); }
const diarizationTestButton = () => setDisabled('diarization-test', diarizationTestDisabled);
function addEntry() {
  const { vocabulary, corrections } = state.config.dictionary, d = draft('dict');
  if (dictionary.correcting) {
    const from = normalize(d.from), to = normalize(d.to);
    if (!from || !to) return dictionaryError('settings.dictionary.needBoth');
    if (from === to) return dictionaryError('settings.dictionary.identical');
    d.from = d.to = dictionary.error = '';
    setValue('dictionary.corrections', corrections.filter((c) => c.from.toLowerCase() !== from.toLowerCase()).concat({ from, to })).then(() => focusField('dict.from'));
  } else {
    const word = normalize(d.word);
    if (!word) return dictionaryError('settings.dictionary.needWord');
    d.word = dictionary.error = '';
    setValue('dictionary.vocabulary', vocabulary.filter((w) => w.toLowerCase() !== word.toLowerCase()).concat(word)).then(() => focusField('dict.word'));
  }
}
function dictionaryError(key) { dictionary.error = t(key); render(); }
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const f = state.config.fillers, custom = formValue('fillers', 'custom'), asked = JSON.stringify([f.enabled, f.languages, custom]);
    try {
      const text = await invoke('settings_clean_preview', { preview: { text: FILLER_SAMPLE, enabled: f.enabled, languages: f.languages, custom } });
      if (asked !== JSON.stringify([state.config.fillers.enabled, state.config.fillers.languages, formValue('fillers', 'custom')])) return;
      preview = { text, for: asked }; render();
    } catch {}
  }, 150);
}
function busyButton(button, call, key) { button.disabled = true; return attempt(call, key, () => (button.disabled = false)); }
const ACTIONS = {
  back, import: runImport, licenses: licensesDialog, 'dict-add': addEntry, 'diarization-test': testDiarization, 'sync-test': testSync,
  go: (arg) => go(arg), choose: (arg) => chooseValue(arg), refresh: (arg) => refreshModels(arg), link: (arg) => openLink(arg),
  save: (arg) => (arg === 'diarization' ? saveDiarization() : saveProvider(arg)),
  details: (arg) => showError(formStatus[arg]?.message || '', formStatus[arg]?.detail),
  'folder-reset': () => setValue('local.modelFolder', ''), 'sync-key-show': () => keyFlow('show'), 'sync-key-use': () => keyFlow('use'),
  toggle: (arg) => {
    if (arg === 'meetings.liveSpeakers') return toggleLive();
    if (arg === 'fillers.enabled') schedulePreview();
    if (arg === 'storage.sync.enabled' && !state.config.storage.sync.enabled) return turnSyncOn();
    return setValue(arg, !getPath(state.config, arg));
  },
  seg: (arg) => setValue(arg.slice(0, arg.lastIndexOf(':')), arg.slice(arg.lastIndexOf(':') + 1)),
  'filler-language': (arg) => {
    const languages = state.config.fillers.languages;
    schedulePreview(); return setValue('fillers.languages', languages.includes(arg) ? languages.filter((code) => code !== arg) : [...languages, arg]);
  },
  'replace-key': (arg) => { draft(arg).replacingKey = true; render(); return focusField(`${arg}.apiKey`); },
  'remove-key': async (arg) => {
    const title = t('settings.diarization.removeKeyTitle'), body = t('settings.diarization.removeKeyBody');
    if (arg === 'diarization' && !(await confirmRemoval(title, body, t('settings.diarization.removeKey')))) return;
    await attempt(async () => {
      await invoke('settings_remove_key', { target: arg });
      // A custom server's key goes; a feature with another key from before sends the one on API keys from then on.
      const c = state.config[arg];
      if (arg === 'diarization') state.config.meetings.diarizationKeySaved = false;
      else Object.assign(c, sharedKeyApplies(c.provider, c.endpoint) ? { keySaved: keySavedFor(c.provider), ownKey: false } : { keySaved: false });
      render();
    });
  },
  'key-edit': (arg) => { keyEditing.add(arg); delete keyStatus[arg]; render(); return focusField(`key.${arg}`); },
  'key-cancel': (arg) => { keyEditing.delete(arg); delete keyStatus[arg]; delete drafts.key?.[arg]; render(); },
  'key-save': (arg) => saveKey(arg), 'key-remove': (arg) => removeKey(arg),
  'key-details': (arg) => showError(keyStatus[arg]?.message || '', keyStatus[arg]?.detail),
  'key-use': (arg, button) => { const [target, provider] = arg.split(':'); return useProvider(target, provider, button); },
  'speakers-details': (arg) => {
    const s = state.speakers || {}, post = arg && arg !== s.reason;
    return showError(reasonText(arg || s.reason, post ? s.postMeetingEngine : s.engine, { post }), s.detail);
  },
  'diarization-test-details': () => showError(diarizationTestError(diarizationTest?.code), diarizationTest?.message),
  model: async (arg) => {
    const [id, what] = arg.split(':'), m = state.models[id];
    if (what === 'details') return showError(modelStatus(m).text, m.error);
    if (what === 'remove' && !(await confirmRemoval(t('settings.model.removeTitle', { model: m.name }), t('settings.model.removeBody'), t('settings.model.remove')))) return;
    await attempt(() => invoke('settings_model', { model: id, action: what }));
  },
  rolling: rollingAction,
  folder: (arg) => attempt(() => invoke('settings_choose_folder', { purpose: arg })),
  open: (arg) => attempt(() => invoke('settings_open_folder', { folder: arg })),
  permission: (arg) => invoke('settings_open_permission', { permission: arg }).catch((error) => showError(t('settings.permissions.openFailed'), errorText(error))),
  'dict-mode': () => { dictionary = { correcting: !dictionary.correcting, error: '' }; render(); return focusField(dictionary.correcting ? 'dict.from' : 'dict.word'); },
  'dict-remove': (arg) => {
    const [kind, encoded] = arg.split(':'), value = decodeURIComponent(encoded), { vocabulary, corrections } = state.config.dictionary;
    if (kind === 'word') return setValue('dictionary.vocabulary', vocabulary.filter((w) => w !== value));
    return setValue('dictionary.corrections', corrections.filter((c) => c.from !== value));
  },
  'updates-check': async () => {
    state.updates = { ...state.updates, state: 'checking' }; render();
    try { state.updates = await invoke('settings_check_updates'); } catch { state.updates = { state: 'failed', version: null }; }
    render();
  },
  'new-token': async (arg, button) => { button.disabled = true; if (await attempt(() => invoke('settings_new_token'))) tokenDone = true; render(); },
  'sync-details': (arg) => {
    const s = state.sync, last = s?.lastError;
    if (arg === 'test') return showError(syncError(syncTest?.code), syncTest?.message);
    if (arg === 'restore') return showError(t('settings.sync.restoreFailed'), s?.restore?.error);
    if (arg === 'pull') return showError(t('settings.sync.pullFailed'), s?.pull?.error);
    if (arg === 'unavailable') return showError(t('settings.sync.unavailable'), last?.message);
    return showError(t((last?.code !== 'failed' && SYNC_ERRORS[last?.code]) || 'settings.sync.stopped'), last?.message);
  },
  'sync-secret-replace': () => { syncReplacing = true; dropSyncTest(); render(); return focusField('storage.sync.secret'); },
  'sync-secret-remove': async (arg, button) => {
    button.disabled = true;
    await attempt(async () => {
      await trackSync(invoke('settings_remove_key', { target: 'sync' }));
      secretVersion += 1; dropSyncTest();
      Object.assign(state.config.storage.sync, { secretSaved: false, tested: false });
    });
    render();
  },
  'sync-key-retry': (arg, button) => busyButton(button, () => invoke('settings_sync_key', { action: 'retry' }), 'settings.errors.failed'),
  'sync-restore': (arg, button) => busyButton(button, () => invoke('settings_sync_restore', { action: 'start' }), 'settings.sync.restoreFailed')
};
async function act(action, button) {
  const [name, ...rest] = action.split(':');
  return Object.hasOwn(ACTIONS, name) ? ACTIONS[name](rest.join(':'), button) : null;
}
const openLink = (link) => invoke('settings_open_link', { link }).catch(() => {});
function trackSync(promise) {
  const settled = promise.then((saved) => saved !== false, () => false);
  syncPending.add(settled);
  settled.then(() => syncPending.delete(settled));
  return promise;
}
const syncSaved = async () => (await Promise.all([...syncPending])).every(Boolean) && !syncRefused.size;
const turnSyncOn = async () => ((await syncSaved()) ? setValue('storage.sync.enabled', true) : render());
function saveSyncSecret(input) {
  const secret = input.value.trim();
  input.value = '';
  if (drafts.storage) delete drafts.storage['sync.secret'];
  if (!secret) return null;
  return trackSync(attempt(async () => {
    await invoke('settings_sync_save_secret', { secret });
    secretVersion += 1; syncReplacing = false;
    Object.assign(state.config.storage.sync, { secretSaved: true, tested: false });
    render();
  }, 'settings.errors.failed', syncTestButton));
}
function syncTestButton() {
  const typed = page.querySelector('[data-field="storage.sync.secret"]')?.value.trim();
  setDisabled('sync-test', () => currentSyncTest()?.kind === 'testing' || syncRefused.size > 0 || (!state.config.storage.sync.secretSaved && !typed));
}
function dropSyncTest() { syncTestRun += 1; syncTest = null; }
async function testSync() {
  if (syncRefused.size) return;
  const run = ++syncTestRun;
  syncTest = { kind: 'testing', for: syncConnectionKey() }; render();
  const saved = await syncSaved();
  if (run !== syncTestRun) return;
  if (!saved) { syncTest = null; render(); return; }
  const asked = syncConnectionKey();
  syncTest = { kind: 'testing', for: asked }; render();
  let result;
  try {
    const report = await invoke('settings_sync_test');
    result = { kind: 'ok', for: asked, otherKeys: report?.otherKeys ?? 0 };
    if (asked === syncConnectionKey()) state.config.storage.sync.tested = true;
  } catch (error) { result = failedTest(asked, error); }
  if (run !== syncTestRun) return;
  syncTest = result; render();
}
// The recovery code never shows in a screen recording (RUK-110 D18): Settings is hidden from capture while a key dialog is open, a meeting
// that starts recording the screen closes it, its DOM is wiped on close, and Copy goes through the app, never the web clipboard.
async function keyFlow(kind) {
  if (keyDialog) return;
  const title = t(kind === 'show' ? 'settings.sync.keyTitle' : 'settings.sync.keyUse');
  if (state.sync?.screenRecording) return notice(title, t('settings.sync.keyScreen'));
  keyDialog = () => {};
  try { await invoke('settings_protect', { on: true }); } catch (error) { keyDialog = null; return showError(t('settings.sync.keyProtect'), error?.message); }
  let outcome = null;
  try { outcome = kind === 'show' ? await showKeyDialog() : await useKeyDialog(); } finally { keyDialog = null; await invoke('settings_protect', { on: false }).catch(() => {}); }
  if (outcome === 'screen') return notice(title, t('settings.sync.keyScreen'));
  if (outcome?.error) return showError(outcome.message, outcome.error.message);
  return null;
}
function guardKeyDialog(done) {
  keyDialog = () => done('screen');
  if (state.sync?.screenRecording) { done('screen'); return false; }
  return true;
}
async function showKeyDialog() {
  let code;
  try {
    ({ code } = await invoke('settings_sync_key', { action: 'show' }));
  } catch (error) {
    if (error?.code === 'recording_screen') return 'screen';
    if (error?.code === 'key_denied') return { error, message: t('settings.sync.keyDenied') };
    return { error, message: t(state.sync?.key?.exists ? 'settings.sync.keyUnreadable' : 'settings.errors.failed') };
  }
  if (state.sync?.screenRecording) return 'screen';
  const value = await dialog({
    title: t('settings.sync.keyTitle'),
    body: `<code class="recovery-key"></code>
      <div class="recovery-actions"><button class="btn sm secondary" data-copy>${icons.copy}<span>${esc(t('settings.sync.keyCopy'))}</span></button>
        <span class="dialog-error" role="alert" hidden></span></div>
      <p>${esc(t('settings.sync.keyHelp'))}</p>`,
    buttons: [{ label: t('common.close'), value: null }, { label: t('settings.sync.keyDone'), value: 'saved', primary: true }],
    wipe: true,
    onRender(body, done) {
      if (!guardKeyDialog(done)) return;
      const box = body.querySelector('.recovery-key'), groups = String(code).split('-');
      groups.forEach((group, i) => (i < groups.length - 1 ? box.append(`${group}-`, document.createElement('wbr')) : box.append(group)));
      code = null;
      const copy = body.querySelector('[data-copy]'), problem = body.querySelector('.dialog-error');
      copy.addEventListener('click', async () => {
        copy.disabled = true;
        try {
          await invoke('settings_sync_key_copy');
          copy.innerHTML = `${icons.check}<span>${esc(t('settings.sync.keyCopied'))}</span>`;
          problem.hidden = true;
        } catch { problem.textContent = t('settings.sync.keyCopyFailed'); problem.hidden = false; }
        copy.disabled = false;
      });
    }
  });
  code = null;
  if (value === 'saved') {
    await attempt(async () => {
      await invoke('settings_sync_key', { action: 'saved' });
      state.sync.key = { ...state.sync.key, exported: true }; render();
    });
  }
  return value === 'screen' ? 'screen' : null;
}
async function useKeyDialog() {
  const value = await dialog({
    title: t('settings.sync.keyUse'),
    body: `<p>${esc(t('settings.sync.keyUseHelp'))}</p>
      <textarea class="recovery-input" rows="3" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="${esc(t('settings.sync.keyUse'))}"></textarea>
      <p class="dialog-error" role="alert" hidden></p>`,
    buttons: [{ label: t('common.cancel'), value: null }, { label: t('settings.sync.keyUseButton'), primary: true, run: importKey }],
    wipe: true,
    onRender(body, done) {
      if (guardKeyDialog(done)) body.querySelector('textarea').focus();
    }
  });
  if (value && typeof value === 'object') {
    state.sync.key = { exists: true, id: value.id ?? state.sync.key?.id ?? null, exported: true }; render();
  }
  return value === 'screen' ? 'screen' : null;
}
async function importKey(done, button) {
  const scrim = button.closest('.scrim'), input = scrim.querySelector('.recovery-input'), problem = scrim.querySelector('.dialog-error');
  const refuse = (key) => { problem.textContent = t(key); problem.hidden = false; input.focus(); };
  const code = input.value.trim();
  if (!code) return refuse('settings.sync.keyInvalid');
  button.disabled = true;
  try { return done((await invoke('settings_sync_key', { action: 'import', code })) || {}); } catch (error) {
    if (error?.code === 'recording_screen') return done('screen');
    button.disabled = false;
    return refuse(KEY_ERRORS[error?.code] || 'settings.errors.failed');
  }
}
const closeButtons = () => [{ label: t('common.close'), value: true, primary: true }];
const ask = (title, message, buttons) => dialog({ title, body: `<p>${esc(message)}</p>`, buttons });
const confirmRemoval = (title, message, label) => ask(title, message, [{ label: t('common.cancel'), value: false }, { label, value: true, primary: true, danger: true }]);
const notice = (title, message) => ask(title, message, closeButtons());
async function runImport() {
  if (state.ownkey.lastImport) {
    const ok = await dialog({ title: t('settings.import.confirmTitle'), body: `<p>${esc(t('settings.import.confirmBody'))}</p><p>${esc(t('settings.import.readOnly'))}</p>`,
      buttons: [{ label: t('common.cancel'), value: false }, { label: t('settings.import.again'), value: true, primary: true }] });
    if (!ok) return;
  }
  importStatus = { kind: 'running' }; render();
  try { await invoke('settings_import_ownkey'); importStatus = null; } catch (error) { importStatus = { kind: 'failed', message: errorText(error) }; }
  render();
}
function licensesDialog() {
  const link = (key, id, text) => `${esc(t(key))} <button class="link-btn" data-link="${id}">${icons.link}${text}</button>`;
  const items = [esc(t('settings.licenses.inter')), link('settings.licenses.orukeet', 'orukeet', 'huggingface.co/oruk/orukeet'),
    feature('speakers') ? link('settings.licenses.nemotron', 'nemotron', 'huggingface.co/nvidia') : '', esc(t('settings.licenses.beautifulUi'))].filter(Boolean);
  return dialog({
    title: t('settings.about.licenses'), body: `<ul class="license-list">${items.map((item) => `<li>${item}</li>`).join('')}</ul>`, buttons: closeButtons(),
    onRender: (body) => body.querySelectorAll('[data-link]').forEach((b) => b.addEventListener('click', () => openLink(b.dataset.link)))
  });
}
function showError(message, detail) {
  const body = `${message ? `<p>${esc(message)}</p>` : ''}${detail ? `<div class="detail">${esc(detail)}</div>` : ''}`;
  return dialog({ title: t('common.errorDetails'), body, buttons: closeButtons() });
}
// A button with `run` doesn't close the dialog; run(done, button) decides. `wipe` empties the dialog's DOM when it closes.
function dialog({ title, body, buttons, onRender, wipe = false }) {
  return new Promise((resolve) => {
    const before = document.activeElement, scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
      <h2 id="dialog-title">${esc(title)}</h2><div class="dialog-body">${body}</div>
      <div class="buttons">${buttons.map((b, i) => `<button class="btn ${b.primary ? 'primary' : 'secondary'} ${b.danger && !b.primary ? 'danger' : ''}" data-i="${i}">${
        esc(b.label)}</button>`).join('')}</div></div>`;
    let closed = false;
    const done = (value) => {
      if (closed) return;
      closed = true;
      if (wipe) scrim.replaceChildren();
      scrim.remove();
      document.removeEventListener('keydown', onKey, true);
      if (before && document.contains(before)) before.focus();
      resolve(value);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); done(null); }
      if (e.key !== 'Tab') return;
      const items = [...scrim.querySelectorAll('button, input, select, textarea')].filter((x) => !x.disabled);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    scrim.addEventListener('mousedown', (e) => e.target === scrim && done(null));
    scrim.querySelectorAll('.buttons button').forEach((b) => b.addEventListener('click', () => {
      const button = buttons[Number(b.dataset.i)];
      if (button.run) button.run(done, b);
      else done(button.value);
    }));
    document.body.append(scrim);
    onRender?.(scrim.querySelector('.dialog-body'), done);
    if (!scrim.contains(document.activeElement)) scrim.querySelector('.buttons .btn.primary, .buttons .btn:last-child')?.focus();
  });
}
function go(name) {
  if (!PAGE_BUILDERS[name]) return;
  if (name !== current()) stack.push(name);
  dictionary.error = ''; render({ full: true });
  page.classList.remove('entering'); void page.offsetWidth; page.classList.add('entering');
}
async function back() {
  if (stack.length <= 1) { invoke('settings_close').catch(() => {}); return; }
  const pages = ['meetingTranscription', 'speakers'], dropDiarization = pages.includes(current()) && !pages.includes(stack[stack.length - 2]);
  if (dropDiarization && diarizationDirty()) {
    const discard = await ask(t('settings.diarization.leaveTitle'), t('settings.diarization.leaveBody'),
      [{ label: t('settings.diarization.discard'), value: true, danger: true }, { label: t('settings.diarization.keepEditing'), value: false, primary: true }]);
    if (!discard) return;
  }
  const leaving = stack.pop(), form = { transcription: 'transcription', rewriting: 'rewriting', meetingTranscription: 'meetings' }[leaving];
  if (form) clearForm(form);
  if (dropDiarization) { clearForm('diarization'); diarizationTest = null; }
  if (leaving === 'storage') { delete drafts.storage; syncRefused.clear(); syncReplacing = false; syncTest = null; }
  // A key typed on API keys and not saved goes with the page.
  if (leaving === 'keys') { delete drafts.key; keyEditing.clear(); keyStatus = {}; keyAlso = {}; }
  render({ full: true });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.querySelector('.scrim')) { e.preventDefault(); back(); }
  if (e.key === 'Enter' && e.target.matches?.('[data-field^="dict."]')) { e.preventDefault(); addEntry(); }
  if (e.key === 'Enter' && e.target.matches?.('[data-field^="key."]')) { e.preventDefault(); saveKey(e.target.dataset.field.slice('key.'.length)); }
});
page.addEventListener('click', (e) => {
  const target = e.target.closest('[data-a]');
  if (target && !target.disabled && page.contains(target)) act(target.dataset.a, target);
});
page.addEventListener('input', (e) => {
  const field = e.target.dataset?.field;
  if (!field || e.target.type === 'checkbox') return;
  const [form, name] = splitField(field), minutes = Number(e.target.value);
  // A key typed for one server never goes to another: moving the endpoint to another server empties it, on screen too.
  if (PROVIDER_FORMS.includes(form) && name === 'endpoint' && serverOf(formValue(form, 'endpoint')) !== serverOf(e.target.value)) {
    Object.assign(draft(form), { apiKey: '', replacingKey: false });
    const keyField = page.querySelector(`[data-field="${form}.apiKey"]`);
    if (keyField) keyField.value = '';
  }
  draft(form)[name] = e.target.value;
  if (form === 'key' && keyStatus[name] && keyStatus[name].kind !== 'saving') {
    delete keyStatus[name]; e.target.removeAttribute('aria-invalid'); e.target.closest('.form')?.querySelector('.form-status')?.remove();
  }
  const bad = field === 'local.idleMinutes' ? e.target.value === '' || !Number.isFinite(minutes) || minutes < 0 || minutes > 1440 : idleError;
  if (bad !== idleError) { idleError = bad; render(); }
  if (field === 'fillers.custom') schedulePreview();
  if (field === 'storage.sync.secret') syncTestButton();
  if (field === 'diarization.apiKey' || field === 'diarization.endpoint') diarizationTestButton();
  if (field === 'meetings.model' && feature('speakers') && current() === 'meetingTranscription') render();
});
page.addEventListener('change', (e) => {
  if (e.target.dataset?.also) { keyAlso[e.target.dataset.also] = e.target.checked; return; }
  const field = e.target.dataset?.field;
  if (!field) return;
  const [form, name] = splitField(field), value = e.target.value;
  if (field === 'meetings.speakersGpu') return setValue(field, e.target.checked);
  if (form === 'diarization') {
    if (name === 'provider') return diarizationProviderChanged(value);
    const d = draft('diarization');
    if (name === 'apiKey') { d.apiKey = value; return; }
    if (name === 'consent') Object.assign(d, { consent: e.target.checked, consentFor: diarizationConsentKey(pyannoteEndpoint(), diarizationConsentMode()) });
    else d[name] = value;
    delete formStatus.diarization;
    return render();
  }
  if (field === 'meetings.consent') {
    const consentFor = consentKey(formValue('meetings', 'provider'), formValue('meetings', 'endpoint'), formValue('meetings', 'model'));
    Object.assign(draft('meetings'), { consent: e.target.checked, consentFor });
    return render();
  }
  if (field === 'storage.sync.secret') return saveSyncSecret(e.target);
  if (field.startsWith('storage.sync.')) {
    delete drafts[form]?.[name];
    return trackSync(setValue(field, value).then((ok) => {
      if (ok) syncRefused.delete(name);
      else { draft(form)[name] = value; syncRefused.add(name); }
      render();
      return ok;
    }));
  }
  if (field === 'fillers.custom' || field === 'rewriting.instructions') { delete drafts[form]?.[name]; return setValue(field, value); }
  if (PROVIDER_FORMS.includes(form)) {
    if (name === 'provider') return providerChanged(form, value);
    draft(form)[name] = value; delete formStatus[form];
    return render();
  }
  if (field !== 'local.idleMinutes' || idleError) return;
  delete drafts.local;
  return setValue(field, Math.round(Number(value)));
});
function applyState(next, { first = false } = {}) {
  if (!next || (state && next.seq <= state.seq)) return;
  const full = first || !state, relocalize = full || next.locale !== state.locale, retheme = full || next.theme !== state.theme, root = document.documentElement;
  if (next.rolling?.folder !== state?.rolling?.folder) { rollingSaved = ''; rollingError = ''; }
  if (next.rolling?.meeting) rollingError = '';
  state = next;
  if (retheme) {
    root.classList.add('theme-switching'); root.classList.toggle('light', next.theme === 'light');
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
  }
  if (relocalize) { setLanguage(next.locale); localize(document); }
  render({ full: relocalize });
  if (keyDialog && next.sync?.screenRecording) keyDialog();
}
async function refreshPermissions() {
  if (!state || !macos()) return;
  try {
    const next = await invoke('settings_state');
    if (!next?.permissions || !state || state.platform !== 'macos' || JSON.stringify(next.permissions) === JSON.stringify(state.permissions)) return;
    state.permissions = next.permissions; render();
  } catch {}
}
window.addEventListener('focus', refreshPermissions);
// Opens a sub-page, or the top page at a group: from ?page= when Settings opens, and from settings://page when the app brings an open window forward for
// a page, such as API keys after a dictation without a key (API.md). Back returns to where the user was; an unknown page changes nothing.
async function openAt(wanted) {
  if (wanted === 'meetingtranscription' || wanted === 'meeting-transcription') wanted = 'meetingTranscription';
  if (PAGES.includes(wanted) && wanted !== 'main') { if (current() !== wanted) go(wanted); return; }
  if (!GROUP_ANCHORS.includes(wanted) && wanted !== 'main') return;
  // Back may ask before it drops unsaved changes: stop where the user chose to keep editing.
  while (stack.length > 1) { const depth = stack.length; await back(); if (stack.length >= depth) return; }
  if (GROUP_ANCHORS.includes(wanted)) page.querySelector(`#group-${wanted}`)?.scrollIntoView({ block: 'start' });
}
async function start() {
  await connect('settings');
  await loadCatalogs();
  await listen('settings://state', (next) => applyState(next));
  await listen('settings://page', (payload) => state && openAt(payload?.page));
  applyState(await invoke('settings_state'), { first: true });
  const wanted = params.get('page');
  if (wanted) openAt(wanted);
  schedulePreview();
}
start().catch((error) => console.error('settings: failed to start', error));
