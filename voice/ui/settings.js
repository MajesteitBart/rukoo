// Rukoo Voice Settings: Rukoo's Settings pattern, a single column of grouped cards where a row changes a value in
// place or opens a sub-page. The app owns every value; this page renders settings_state() and the
// settings://state events and sends changes back (voice/ui/API.md). Secrets never come back to this page: a saved API
// key or bucket secret is only a "Key saved" flag. The one exception is the encryption key's recovery code, which
// lives only in its own dialog while that is open. A provider's API key is entered once, on the API keys page, and
// every feature that uses the provider uses it; the provider forms only say whether there is one.

import { loadCatalogs, setLanguage, language, t, tHtml, esc, localize, list, bytes, dateTime, languageName } from './lib/i18n.js';
import { connect, invoke, listen, params, mocked } from './lib/bridge.js';
import { icons } from './lib/icons.js';

// Parts of Settings that come with a feature: the engine lists them in state.features (voice/ui/API.md).
// ?later=1 shows every part in mock mode, for design review.
const LATER = mocked && params.get('later') === '1';
const feature = (name) => LATER || state?.features?.[name] === true;

const HOTKEYS = ['right alt', 'right ctrl', 'right shift', 'f13', 'f14', 'f15', 'pause', 'scroll lock'];
// The keys every Mac keyboard has, a MacBook's included: Right Option, Right Command and Right Shift.
// Right Control and F13 to F15 exist only on extended and PC keyboards, and Pause and Scroll Lock
// not at all. Right Option is the same key as Right Alt, so it keeps that name in the config and
// gets a Mac label here. Same list as MACOS_HOTKEYS in voice-core's config.rs.
const MAC_HOTKEYS = ['right alt', 'right command', 'right shift'];
// Every key Voice knows, in the order a key list shows them. A stored key the list doesn't offer, such
// as F13 from an extended keyboard, still shows as the current choice in its place.
const KEY_ORDER = ['right alt', 'right command', 'right ctrl', 'right shift', 'f13', 'f14', 'f15', 'pause', 'scroll lock'];
const KEY_NAMES = {
  'right alt': 'settings.keys.rightAlt',
  'right ctrl': 'settings.keys.rightCtrl',
  'right shift': 'settings.keys.rightShift',
  pause: 'settings.keys.pause',
  'scroll lock': 'settings.keys.scrollLock'
};
// macOS names, as System Settings and the keyboard print them, and the Mac's own key.
const MAC_KEY_NAMES = {
  'right alt': 'settings.keys.rightOption',
  'right command': 'settings.keys.rightCommand',
  'right ctrl': 'settings.keys.rightControl'
};
// The keys a choice can't share, with the hint that says who has it.
const KEY_ROLES = {
  'dictation.hotkey': 'settings.keys.usedDictation',
  'dictation.rewriteHotkey': 'settings.keys.usedRewrite',
  'meetings.stopKey': 'settings.keys.usedStop'
};
const KEY_TITLES = {
  'dictation.hotkey': 'settings.dictation.key',
  'dictation.rewriteHotkey': 'settings.rewriting.key',
  'meetings.stopKey': 'settings.meetings.stopKey'
};

const SPOKEN_LANGUAGES = ['auto', 'en', 'nl', 'de', 'fr', 'es', 'it', 'pt', 'pl', 'ja', 'zh'];
const UI_LANGUAGES = [
  ['en', 'English'],
  ['nl', 'Nederlands']
];
const THEMES = [
  ['system', 'common.system'],
  ['light', 'settings.theme.light'],
  ['dark', 'settings.theme.dark']
];
const EDGES = [
  ['bottom', 'settings.pill.bottom'],
  ['top', 'settings.pill.top']
];
const RETENTION = [
  ['days7', 'settings.retention.days7'],
  ['keep', 'settings.retention.keep'],
  ['after_transcription', 'settings.retention.afterTranscription']
];
const TONES = [
  ['auto', 'settings.tone.auto'],
  ['professional', 'settings.tone.professional'],
  ['casual', 'settings.tone.casual'],
  ['friendly', 'settings.tone.friendly'],
  ['concise', 'settings.tone.concise']
];
const SCREEN = [
  ['off', 'common.off'],
  ['frames', 'settings.meetings.screenFrames'],
  ['video', 'settings.meetings.screenVideo']
];
// How long the bucket keeps a meeting's media; the text stays (storage.sync.retention, API.md).
const SYNC_RETENTION = [
  ['keep', 'settings.sync.retentionKeep'],
  ['days365', 'settings.sync.retentionYear'],
  ['days90', 'settings.sync.retention90']
];
// How much of this computer the media that came back from the bucket may use (storage.sync.cache, API.md).
const SYNC_CACHE = [
  ['gb2', 'settings.sync.cache2'],
  ['gb5', 'settings.sync.cache5'],
  ['gb20', 'settings.sync.cache20']
];
// Test connection's codes, also lastError.code, to their text. Written out in full: the i18n test can't see keys
// built at run time.
const SYNC_ERRORS = {
  endpoint: 'settings.sync.error.endpoint',
  network: 'settings.sync.error.network',
  auth: 'settings.sync.error.auth',
  bucket: 'settings.sync.error.bucket',
  clock: 'settings.sync.error.clock',
  permission: 'settings.sync.error.permission',
  no_secret: 'settings.sync.error.noSecret',
  key_denied: 'settings.sync.error.keyDenied',
  failed: 'settings.sync.error.failed'
};
const KEY_ERRORS = {
  invalid_value: 'settings.sync.keyInvalid',
  key_in_use: 'settings.sync.keyInUse',
  recording_screen: 'settings.sync.keyScreen'
};
// A change to any of these pauses uploads until Test connection passes again; the switch stays (API.md).
const SYNC_FIELDS = ['service', 'endpoint', 'region', 'bucket', 'prefix', 'accessKeyId'];
const SYNC_ENDPOINTS = { upcloud: 'https://….upcloudobjects.com', r2: 'https://….r2.cloudflarestorage.com', other: 'https://' };

// Ownkey's filler lists (text_cleanup.py); the real cleanup runs in the app, these only describe each switch.
const FILLER_WORDS = {
  en: ['uh', 'uhh', 'um', 'umm', 'uhm', 'erm', 'er', 'mhm'],
  nl: ['uh', 'uhm', 'eh', 'ehm', 'euh', 'euhm', 'hm'],
  de: ['äh', 'ähm', 'ehm', 'hm', 'mh'],
  fr: ['euh', 'heu', 'hum'],
  es: ['eh', 'em', 'ehm', 'este']
};
const FILLER_SAMPLE = 'Um, I think, uh, we should ehm ship it on Tuesday. Er is nog één ding.';

const BRANDS = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', mistral: 'Mistral', ollama: 'Ollama', openrouter: 'OpenRouter' };
const ORUKEET_MODEL = 'orukeet-onnx-int8';
// Ownkey never asks before sending to these hosts: they are this computer.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
const PROVIDER_FORMS = ['transcription', 'rewriting', 'meetings'];
// Each provider form's feature: its name as a title, its name inside a sentence, and its page. Written out in full for
// the i18n test.
const FEATURES = {
  transcription: { title: 'settings.groups.dictation', name: 'settings.keys.feature.transcription', page: 'transcription' },
  rewriting: { title: 'settings.dictation.rewriting', name: 'settings.keys.feature.rewriting', page: 'rewriting' },
  meetings: { title: 'settings.meetingTranscription.title', name: 'settings.keys.feature.meetings', page: 'meetingTranscription' }
};
// A feature's state on the API keys page, to its text.
const FEATURE_STATES = {
  ready: ['ok', 'settings.status.ready'],
  loadingModel: ['busy', 'settings.status.loadingModel'],
  modelMissing: ['bad', 'settings.status.modelMissing'],
  noKey: ['bad', 'settings.status.noKey'],
  noMic: ['bad', 'settings.status.noMic'],
  consent: ['busy', 'settings.keys.state.consent'],
  off: ['off', 'common.off']
};
// Why speaker labels are off, by the engine's reason code (API.md, SpeakersState).
const SPEAKER_REASONS = {
  off: 'settings.speakers.reason.off',
  platform: 'settings.speakers.reason.platform',
  cpu: 'settings.speakers.reason.cpu',
  runtime: 'settings.speakers.reason.runtime',
  notPublished: 'settings.speakers.reason.notPublished',
  runtimeFailed: 'settings.speakers.reason.runtimeFailed',
  model: 'settings.speakers.reason.model',
  modelDamaged: 'settings.speakers.reason.modelDamaged',
  key: 'settings.speakers.reason.key',
  consent: 'settings.speakers.reason.consent'
};
// The same codes when pyannoteAI would label: its API key, its agreement, or its endpoint and model (API.md,
// SpeakersState).
const PYANNOTE_REASONS = {
  key: 'settings.diarization.reason.key',
  consent: 'settings.diarization.reason.consent',
  config: 'settings.diarization.reason.config'
};
// Nemotron's reasons for post-meeting diarization that would otherwise speak about live labels.
const POST_REASONS = {
  cpu: 'settings.diarization.reason.cpu',
  notPublished: 'settings.diarization.reason.notPublished'
};
// The speaker diarization providers (API.md, providers.diarization), with pyannoteAI's defaults for a state that
// doesn't list them.
const DIARIZATION_LABELS = { nemotron: 'settings.diarization.nemotron', pyannote: 'settings.diarization.pyannote' };
const PYANNOTE_DEFAULTS = {
  id: 'pyannote',
  local: false,
  endpoint: 'https://api.pyannote.ai/v1',
  models: ['precision-3', 'precision-2', 'community-1'],
  defaultModel: 'precision-3',
  liveModel: 'live-1'
};
// Who labels the speakers, as the Speaker labels row names it. Product names, the same in every language.
const ENGINE_NAMES = { mistral: 'Mistral Realtime', nemotron: 'Nemotron', pyannote: 'pyannoteAI' };
// Test connection's codes for pyannoteAI, which settings_test_diarization shares with settings_list_models.
const DIARIZATION_TEST_ERRORS = {
  auth: 'settings.diarization.testError.auth',
  network: 'settings.diarization.testError.network',
  timeout: 'settings.diarization.testError.timeout',
  provider: 'settings.diarization.testError.provider',
  config: 'settings.diarization.testError.config'
};
// pyannoteAI never needs an agreement for a server on this computer (API.md, SpeakersState.consent).
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
// How a processor feature reads in Settings. The app names them lower case, as the settings state
// documents; Windows has the x86-64 features, macOS the arm64 ones.
const CPU_FEATURE_NAMES = { avx2: 'AVX2', fma: 'FMA', f16c: 'F16C', bmi2: 'BMI2', neon: 'NEON', dotprod: 'DotProd', fp16: 'FP16' };
const PAGES = ['main', 'keys', 'transcription', 'dictionary', 'fillers', 'rewriting', 'meetingTranscription', 'speakers', 'storage', 'rukoo', 'import'];
const GROUP_ANCHORS = ['status', 'dictation', 'meetings', 'general', 'permissions', 'about'];

// macOS privacy permissions, in the order System Settings groups them. The names are the ones
// System Settings on macOS 27 shows, the same in both catalogs: macOS 26 and earlier said
// "Accessibility", "Screen Recording" and "System Audio Recording". Each row says why Voice needs
// it, or, for Input Monitoring, that it doesn't: Voice reads the dictation key by polling key
// state, which needs no grant (voice/ui/API.md, SettingsState.permissions).
const PERMISSIONS = [
  ['microphone', 'settings.permissions.microphone', 'settings.permissions.microphoneWhy'],
  ['systemAudio', 'settings.permissions.systemAudio', 'settings.permissions.systemAudioWhy'],
  ['inputMonitoring', 'settings.permissions.inputMonitoring', 'settings.permissions.inputMonitoringWhy'],
  ['accessibility', 'settings.permissions.accessibility', 'settings.permissions.accessibilityWhy'],
  ['screenRecording', 'settings.permissions.screenRecording', 'settings.permissions.screenRecordingWhy']
];

const page = document.getElementById('page');

let state = null;
let stack = ['main'];
let rendered = new Map();
const drafts = {};
const formStatus = {};
const modelLists = {};
let preview = { text: '', for: '' };
let dictionary = { correcting: false, error: '' };
let tokenDone = false;
let importStatus = null;
let idleError = false;
// Bucket sync: the last Test connection on this page (for the fields and secret it ran with), whether the saved
// secret's field is open for a new one, the settings_set and secret calls still running (a test waits for them), the
// connection fields whose value the app refused and which still show it, and the close function of an open key dialog.
let syncTest = null;
let syncTestRun = 0;
let secretVersion = 0;
let syncReplacing = false;
// API keys: the providers whose key field is open for a new key, and the last save or removal on that page per provider.
const keyEditing = new Set();
const keyStatus = {};
const syncPending = new Set();
const syncRefused = new Set();
let keyDialog = null;
// pyannoteAI's Test connection: the last result, for the endpoint and typed key it ran with, and a counter that drops
// an answer a newer test replaced.
let diarizationTest = null;
let diarizationTestRun = 0;
// API keys: whether the offer under a key field to use that provider for dictation too is ticked, by "<provider>".
const keyAlso = {};

// ---------- small helpers ----------

const current = () => stack[stack.length - 1];

function getPath(object, key) {
  return key.split('.').reduce((value, part) => (value == null ? undefined : value[part]), object);
}

function setPath(object, key, value) {
  const parts = key.split('.');
  const last = parts.pop();
  const target = parts.reduce((value, part) => (value[part] ??= {}), object);
  target[last] = value;
}

const macos = () => state?.platform === 'macos';
const hotkeyList = () => (macos() ? MAC_HOTKEYS : HOTKEYS);
const keyName = (key) => {
  if (key === 'off' || !key) return t('common.off');
  const name = macos() ? MAC_KEY_NAMES[key] || KEY_NAMES[key] : KEY_NAMES[key];
  return name ? t(name) : key.toUpperCase();
};
const kbd = (key) => `<kbd>${esc(keyName(key))}</kbd>`;
const labelOf = (pairs, value) => {
  const found = pairs.find(([v]) => v === value);
  return found ? t(found[1]) : String(value ?? '');
};

function providerLabel(id, target) {
  if (id === 'custom') return t('settings.provider.custom');
  if (id === 'orukeet') return t(target === 'meetings' ? 'settings.provider.orukeetMeetings' : 'settings.provider.orukeet');
  return BRANDS[id] || id;
}

function hostOf(endpoint) {
  try {
    return new URL(endpoint).hostname.toLowerCase();
  } catch {
    return '';
  }
}

const cut = (text, n = 180) => (text && text.length > n ? `${text.slice(0, n - 1)}…` : text || '');

function status(tone, text) {
  return `<span class="status" data-tone="${tone}"><span class="dot"></span><span>${esc(text)}</span></span>`;
}

// A settings row. With `action` it is a button; otherwise a static row that may hold its own controls in `side`.
function row({ title, desc, descHtml, value, valueClass = '', action, toggle, lead = '', side = '', cls = '', disabled = false, below = '' }) {
  const text = `<div class="text"><div class="title">${esc(title)}</div>${
    descHtml ? `<div class="desc">${descHtml}</div>` : desc ? `<div class="desc">${esc(desc)}</div>` : ''
  }${value ? `<div class="value ${valueClass}">${esc(value)}</div>` : ''}${below}</div>`;
  const sw = toggle === undefined ? '' : `<span class="switch ${toggle ? 'on' : ''}" aria-hidden="true"></span>`;
  if (!action) return `<div class="row static ${cls}">${lead}${text}${side}</div>`;
  const role = toggle === undefined ? '' : `role="switch" aria-checked="${toggle}"`;
  return `<button class="row ${cls}" data-a="${esc(action)}" ${role} ${disabled ? 'disabled' : ''}>${lead}${text}${side}${sw}</button>`;
}

const groupTitle = (title, id = '') => `<div class="settings-group-title" ${id ? `id="group-${id}"` : ''}>${esc(title || '')}</div>`;
const card = (body, cls = '') => `<div class="card ${cls}">${body}</div>`;
// `cls` adds a class, such as `intro` for privacy copy that reads at the decision size (settings.css).
const paragraph = (text, cls = '') => `<p class="settings-text${cls ? ` ${cls}` : ''}">${esc(text)}</p>`;
const section = (id, html) => ({ id, html });

// ---------- derived values ----------

function dictionaryCount() {
  const { vocabulary, corrections } = state.config.dictionary;
  if (!vocabulary.length && !corrections.length) return '';
  return `${t('settings.dictionary.words', { count: vocabulary.length })} · ${t('settings.dictionary.corrections', { count: corrections.length })}`;
}

// The rewrite key's row, on the main page beside the dictation key and on the Rewriting page.
function rewriteKeyRow() {
  return row({
    title: t('settings.rewriting.key'),
    desc: t('settings.rewriting.keyHelp'),
    value: keyName(state.config.dictation.rewriteHotkey),
    action: 'choose:dictation.rewriteHotkey'
  });
}

function rewritingValue() {
  const { auto } = state.config.rewriting;
  const edits = state.config.dictation.rewriteHotkey !== 'off';
  if (auto && edits) return t('settings.rewriting.valueBoth');
  if (auto) return t('settings.rewriting.valuePolish');
  if (edits) return t('settings.rewriting.valueEdits');
  return t('common.off');
}

function dictationStatus() {
  switch (state.dictation.status) {
    case 'ready':
      return status('ok', t('settings.status.ready'));
    case 'loadingModel':
      return status('busy', t('settings.status.loadingModel'));
    case 'modelMissing':
      return status('bad', t('settings.status.modelMissing'));
    case 'noKey':
      return status('bad', t('settings.status.noKey'));
    default:
      return status('bad', t('settings.status.noMic'));
  }
}

function rukooStatus() {
  switch (state.rukoo.state) {
    case 'connected':
      return status('ok', t('settings.rukoo.connected'));
    case 'rukooOutdated':
      return status('busy', t('settings.rukoo.rukooOutdated'));
    case 'voiceOutdated':
      return status('busy', t('settings.rukoo.voiceOutdated'));
    case 'refused':
      return status('bad', t('settings.rukoo.refused'));
    default:
      return status('off', t('settings.rukoo.notRunning'));
  }
}

function updatesValue() {
  switch (state.updates.state) {
    case 'checking':
      return t('settings.updates.checking');
    case 'available':
      return t('settings.updates.available', { version: state.updates.version });
    case 'upToDate':
      return t('settings.updates.upToDate');
    case 'failed':
      return t('settings.updates.failed');
    default:
      return '';
  }
}

// The keys Voice listens on that the running Ownkey answers too. Voice never stops Ownkey; it only says so.
function ownkeyConflicts() {
  if (!state.ownkey.running) return [];
  const ours = Object.keys(KEY_ROLES).map((role) => getPath(state.config, role));
  return [...new Set(ours.filter((key) => key && key !== 'off' && state.ownkey.keys.includes(key)))];
}

function consentNeeded(provider, endpoint) {
  if (provider === 'orukeet') return false;
  const host = hostOf(endpoint);
  return !host || !LOCAL_HOSTS.has(host);
}

// Whether this is a realtime model (API.md, providers.audio[].streamingPrefix). It streams meetings and does nothing
// else, so the engine refuses it for dictation and rewriting.
function streams(provider, model) {
  const prefix = state.providers.audio.find((p) => p.id === provider)?.streamingPrefix;
  return Boolean(prefix) && String(model || '').trim().startsWith(prefix);
}

// Whether a model's name is a realtime model's, whatever the provider: an OpenAI-compatible proxy can list Mistral's
// ids too, and the engine refuses such a name for dictation and rewriting from any provider (API.md,
// settings_save_provider).
function realtimeName(model) {
  const id = String(model || '').trim();
  return state.providers.audio.some((p) => p.streamingPrefix && id.startsWith(p.streamingPrefix));
}

// How meeting audio goes to the provider: `stream` for a realtime model, else recorded windows. An agreement covers
// one of the two.
function consentMode(provider, model) {
  return streams(provider, model) ? 'stream' : 'windows';
}

function savedConsentFor(provider, endpoint, model) {
  const consent = state.config.meetings.consent;
  return !!consent && consent.provider === provider && consent.host === hostOf(endpoint) && (consent.mode || 'windows') === consentMode(provider, model);
}

function meetingsWaitForConsent() {
  const m = state.config.meetings;
  return consentNeeded(m.provider, m.endpoint) && !savedConsentFor(m.provider, m.endpoint, m.model);
}

// ---------- API keys ----------

// Providers whose key is entered once, on the API keys page (API.md, providers.keys). A custom server keeps a key per
// form, and Orukeet needs none.
const sharesKey = (provider) => (state.providers.keys || []).includes(provider);
const keySavedFor = (provider) => Boolean(state.config.apiKeys?.[provider]?.saved);

// Whether a request for this provider to this endpoint may carry the provider's key from API keys: only over HTTPS to
// one of the provider's own hosts (API.md, providers.keyHosts), on the default port. A form pointed at any other server,
// such as Ollama on this computer or a proxy, keeps a key of its own for that server.
function sharedKeyApplies(provider, endpoint) {
  if (!sharesKey(provider)) return false;
  try {
    const url = new URL(String(endpoint || '').trim());
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (url.port === '' || url.port === '443') &&
      (state.providers.keyHosts?.[provider] || []).includes(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

// The server a key a form keeps belongs to: scheme, host and port.
function serverOf(endpoint) {
  try {
    const url = new URL(String(endpoint || '').trim());
    return `${url.protocol}//${url.hostname.toLowerCase()}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
  } catch {
    return '';
  }
}

// Whether Voice refuses this provider without a key: voice-core's provider_requires_key. Ollama needs one only at
// ollama.com.
function keyNeeded(provider, endpoint) {
  if (provider === 'custom' || provider === 'orukeet') return false;
  if (provider === 'ollama') return hostOf(endpoint) === 'ollama.com';
  return true;
}

// Rewriting runs only with auto-rewrite or the rewrite key; dictation and meeting transcription always may.
const rewritingUsed = () => state.config.rewriting.auto || state.config.dictation.rewriteHotkey !== 'off';
const featureUsed = (target) => target !== 'rewriting' || rewritingUsed();

// A feature whose provider needs a key it doesn't have.
function waitsForKey(target) {
  const c = state.config[target];
  return keyNeeded(c.provider, c.endpoint) && !c.keySaved;
}

// The features that use a provider's key from API keys now, by their saved settings: on that provider, at one of its
// own hosts.
const featuresOn = (provider) =>
  PROVIDER_FORMS.filter((target) => state.config[target].provider === provider && sharedKeyApplies(provider, state.config[target].endpoint));

// Whether a feature sends its provider's key from API keys, or would as soon as there is one. A feature with its own key
// from before, or without a key while the provider has one (an older Voice removed it), doesn't (API.md, ownKey).
function followsSharedKey(target) {
  const c = state.config[target];
  return !c.ownKey && c.keySaved === keySavedFor(c.provider);
}

// The offer under a key field, on a first setup only (API.md, dictation.firstSetup): no key saved anywhere yet, and
// dictation still on its first-run default, Orukeet, whose model isn't here, so it can't work. This provider ships a
// dictation model, so saving the key can switch dictation to it in the same step. An established profile never gets it
// and keeps the explicit "Use Mistral" button. Rewriting starts on Mistral, so a Mistral key is enough there; meeting
// transcription never switches without its consent (decision 10).
function dictationCanTakeKey() {
  return state.config.transcription.provider === 'orukeet' && state.dictation.status === 'modelMissing';
}
function keyOffer(id) {
  return state.dictation.firstSetup === true && dictationCanTakeKey() && Boolean(defaultModel('transcription', id));
}

// Whether a feature's missing key is one for API keys: its endpoint is its provider's own host. A key for a proxy or
// another server goes in the feature's own form, which is where the way to it leads.
const keyFromApiKeys = (target) => sharedKeyApplies(state.config[target].provider, state.config[target].endpoint);
const featureNames = (targets) => list(targets.map((target) => t(FEATURES[target].name)));

// Whether a feature works now, as the API keys page and its one-click fix see it.
function featureState(target) {
  const c = state.config[target];
  if (target === 'transcription') return state.dictation.status;
  if (target === 'rewriting' && !rewritingUsed()) return 'off';
  if (c.provider === 'orukeet') return state.models.orukeet.stage === 'installed' ? 'ready' : 'modelMissing';
  if (waitsForKey(target)) return 'noKey';
  if (target === 'meetings' && meetingsWaitForConsent()) return 'consent';
  return 'ready';
}

// The model a form fills in when the user picks a provider, where Voice ships one (API.md, defaultModel).
function defaultModel(target, provider) {
  const kind = target === 'rewriting' ? 'rewrite' : 'audio';
  return state.providers[kind].find((p) => p.id === provider)?.defaultModel || '';
}

// A provider with a saved key and a model Voice ships that would make a feature work which doesn't now. The API keys
// page offers it as one click, so a key entered once is enough to dictate.
function keyFix(target) {
  if (!['modelMissing', 'noKey'].includes(featureState(target))) return null;
  const current = state.config[target].provider;
  return (state.providers.keys || []).find((id) => id !== current && keySavedFor(id) && defaultModel(target, id)) || null;
}

// The sentence for a speaker label reason code (API.md, SpeakersState). `engine` is who would label: pyannoteAI's
// key, consent and config are about its own settings, Mistral's about the meeting provider's. `post` is a reason of
// post-meeting diarization, whose sentences don't speak about live labels.
function reasonText(reason, engine, { post = false } = {}) {
  const s = state.speakers || {};
  const key =
    (engine === 'pyannote' && PYANNOTE_REASONS[reason]) ||
    (reason === 'key' && !keyFromApiKeys('meetings') && 'settings.speakers.reason.keyForm') ||
    (post && POST_REASONS[reason]) ||
    SPEAKER_REASONS[reason];
  if (!key) return t('settings.meetings.speakersUnavailable');
  const missing = (s.missing?.length ? s.missing : Object.keys(s.cpu || {}).filter((name) => s.cpu[name] === false)).map((name) => CPU_FEATURE_NAMES[name] || name.toUpperCase());
  return t(key, { missing: list(missing), provider: providerLabel(state.config.meetings.provider, 'meetings') });
}

// The sentence that says why new meetings get no speaker labels, or null when they're ready.
function speakersReason() {
  const s = state.speakers;
  if (!s || s.ready) return null;
  return reasonText(s.reason, s.engine);
}

// The Meetings card's row: who labels new meetings, Unavailable with the reason, "Manual · <provider>" when the live
// switch is off but a finished meeting can still be diarized by hand, or Off.
function speakersRow() {
  const s = state.speakers || {};
  const on = state.config.meetings.liveSpeakers;
  const ready = Boolean(s.ready);
  const post = s.postMeetingEngine || savedDiarization('provider');
  const value = on
    ? ready
      ? ENGINE_NAMES[s.engine] || t('common.on')
      : t('settings.meetings.speakersUnavailable')
    : s.postMeetingReady
      ? t('settings.diarization.manualValue', { provider: ENGINE_NAMES[post] || post })
      : t('common.off');
  return row({ title: t('settings.meetings.speakers'), desc: on && !ready ? speakersReason() : '', value, action: 'go:speakers' });
}

// ---------- speaker diarization ----------

const pyannoteInfo = () => state.providers.diarization?.find((p) => p.id === 'pyannote') || PYANNOTE_DEFAULTS;
const diarizationIds = () => state.providers.diarization?.map((p) => p.id) || ['nemotron', 'pyannote'];
// The pyannoteAI endpoint in the form; an empty field means the default, as Save sends it.
const pyannoteEndpoint = () => String(formValue('diarization', 'endpoint')).trim() || pyannoteInfo().endpoint;
// pyannoteAI's model ids are product names: precision-3 reads Precision-3.
const pyannoteModelName = (id) => (id ? id.charAt(0).toUpperCase() + id.slice(1) : '');

// A saved diarization setting, as the form shows it. pyannoteAI without a saved endpoint or model has its defaults,
// as the engine fills them in (API.md, config.meetings.diarization*).
function savedDiarization(name) {
  const m = state.config.meetings;
  const provider = m.diarizationProvider || 'nemotron';
  const cloud = provider === 'pyannote';
  switch (name) {
    case 'provider':
      return provider;
    case 'endpoint':
      return m.diarizationEndpoint || (cloud ? pyannoteInfo().endpoint : '');
    case 'model':
      return m.diarizationModel || (cloud ? pyannoteInfo().defaultModel : '');
    default:
      return '';
  }
}

// Whether the meeting transcription labels speakers itself: Mistral's realtime models do, in the stream they
// transcribe. formBuiltIn follows the Meeting transcription form as it is typed, for the line under its Model field
// only. Everything in the speaker diarization section follows the saved settings, which state.speakers describes:
// the live switch saves at once onto the saved engine, so a model typed and not saved must never change what the
// switch, the audio route, the status or the agreement say (transcriptionPending says so instead).
const formBuiltIn = () => streams(formValue('meetings', 'provider'), String(formValue('meetings', 'model')).trim());
const savedBuiltIn = () =>
  typeof state.speakers?.builtIn === 'boolean' ? state.speakers.builtIn : streams(state.config.meetings.provider, state.config.meetings.model);

// Whether meeting transcription with this provider and endpoint stays on this computer: Orukeet, or a server at
// localhost.
const transcriptionLocal = (provider, endpoint) => !consentNeeded(provider, provider === 'orukeet' ? '' : String(endpoint || '').trim());

// Whether the Meeting transcription form holds a change Save hasn't applied that the speaker diarization section
// depends on: another provider (the audio route names it), whether transcription stays on this computer, or whether
// the model labels speakers itself. The section keeps showing the saved settings, with a note to save the form.
function transcriptionPending() {
  if (!drafts.meetings) return false;
  const m = state.config.meetings;
  const provider = formValue('meetings', 'provider');
  return (
    provider !== m.provider ||
    transcriptionLocal(provider, formValue('meetings', 'endpoint')) !== transcriptionLocal(m.provider, m.endpoint) ||
    formBuiltIn() !== streams(m.provider, m.model)
  );
}

function diarizationConsentNeeded(provider, endpoint) {
  if (provider !== 'pyannote') return false;
  const host = hostOf(endpoint);
  return !host || !LOOPBACK_HOSTS.has(host);
}

// The live switch while the diarization form has an unsaved provider or pyannoteAI server: it waits in the draft and
// Save applies both together (API.md, settings_save_provider `liveSpeakers`), because saving it at once would apply it
// to the saved provider, such as streaming to a saved pyannoteAI while the form shows Nemotron (toggleLive). null when
// nothing is staged.
const stagedLive = () => (typeof drafts.diarization?.liveSpeakers === 'boolean' ? drafts.diarization.liveSpeakers : null);
// The switch as the form shows it: staged, or saved.
const formLive = () => stagedLive() ?? Boolean(state.config.meetings.liveSpeakers);
// The switch waits for Save with a value other than the saved one.
const liveUnsaved = () => stagedLive() !== null && stagedLive() !== Boolean(state.config.meetings.liveSpeakers);
const diarizationProviderPending = () => formValue('diarization', 'provider') !== savedDiarization('provider');

// What a pyannoteAI agreement must cover for the settings Save would leave: `stream` while new meetings label live
// (the switch as the form shows it) and the transcription has no diarization of its own, else `batch`, uploads of
// finished meetings only. The engine stores the same mode when Save sends consent, after it applies `liveSpeakers`
// (API.md, settings_save_provider).
const diarizationConsentMode = () => (formLive() && !savedBuiltIn() ? 'stream' : 'batch');

// A stream agreement covers uploads too; a batch agreement covers only uploads.
function savedDiarizationConsent(endpoint, mode) {
  const c = state.config.meetings.diarizationConsent;
  if (!c || c.provider !== 'pyannote' || c.host !== hostOf(endpoint)) return false;
  return mode === 'stream' ? c.mode === 'stream' : c.mode === 'batch' || c.mode === 'stream';
}

// What a ticked box is for: the host and the way of sending.
const diarizationConsentKey = (endpoint, mode) => `pyannote|${hostOf(endpoint)}|${mode}`;

function diarizationConsentValue(endpoint, mode) {
  return diarizationConsentChange(endpoint, mode) ?? savedDiarizationConsent(endpoint, mode);
}

// The checkbox as the user set it for this host and way of sending, or null when they didn't touch it.
function diarizationConsentChange(endpoint, mode) {
  const d = drafts.diarization;
  return d && d.consentFor === diarizationConsentKey(endpoint, mode) && typeof d.consent === 'boolean' ? d.consent : null;
}

// Whether the form shows "Key saved": the saved key goes with the saved provider and host only (API.md,
// settings_save_provider).
function diarizationKeyShown() {
  const m = state.config.meetings;
  return (
    Boolean(m.diarizationKeySaved) &&
    formValue('diarization', 'provider') === 'pyannote' &&
    savedDiarization('provider') === 'pyannote' &&
    hostOf(pyannoteEndpoint()) === hostOf(savedDiarization('endpoint')) &&
    !drafts.diarization?.replacingKey
  );
}

// An endpoint as the engine saves it: trimmed, without a trailing slash, the default when empty.
const sameEndpoint = (a, b) => String(a || '').trim().replace(/\/+$/, '') === String(b || '').trim().replace(/\/+$/, '');

// Whether the diarization form holds something Save hasn't applied: another provider, a staged live switch, a typed
// key, another endpoint or model, or a changed agreement. Back asks before it discards that.
function diarizationDirty() {
  const d = drafts.diarization;
  if (!d) return false;
  if (diarizationProviderPending() || liveUnsaved() || String(d.apiKey || '').trim()) return true;
  if (formValue('diarization', 'provider') !== 'pyannote') return false;
  const endpoint = pyannoteEndpoint();
  if (!sameEndpoint(endpoint, savedDiarization('endpoint'))) return true;
  if ((formValue('diarization', 'model') || pyannoteInfo().defaultModel) !== savedDiarization('model')) return true;
  const mode = diarizationConsentMode();
  const change = diarizationConsentChange(endpoint, mode);
  return change !== null && change !== savedDiarizationConsent(endpoint, mode);
}

// Where each operation sends the audio: transcription by the saved meeting provider; speaker labels by the saved
// transcription itself (built in), or by the diarization provider during meetings or when the user starts it, as this
// card's form and its Save would leave it. An unsaved Meeting transcription form changes nothing here until its own
// Save (transcriptionPending). Shown at the provider choice whenever any audio leaves this computer, so a local promise
// for one operation is never read as covering the other.
function audioRoute() {
  const m = state.config.meetings;
  const localText = transcriptionLocal(m.provider, m.endpoint);
  const localLabels = formValue('diarization', 'provider') !== 'pyannote' || !diarizationConsentNeeded('pyannote', pyannoteEndpoint());
  if (localText && localLabels) return '';
  const builtIn = savedBuiltIn();
  const live = formLive();
  const name = providerLabel(m.provider, 'meetings');
  const text = localText
    ? t('settings.diarization.route.textLocal')
    : builtIn && live
      ? t('settings.diarization.route.textBuiltIn', { provider: name })
      : t('settings.diarization.route.textCloud', { provider: name });
  const labels = localLabels
    ? t(builtIn ? 'settings.diarization.route.labelsLocalManual' : 'settings.diarization.route.labelsLocal')
    : t(live && !builtIn ? 'settings.diarization.route.labelsStream' : 'settings.diarization.route.labelsUpload');
  return `<p class="route">${icons.info}<span>${esc(text)} ${esc(labels)}</span></p>`;
}

// Settings > Meeting transcription and Settings > Speaker labels: whether the saved transcription labels speakers
// itself, then the provider that labels them otherwise, or after a meeting. Two sections, so a status change redraws
// its own card and never the form someone types in.
function diarizationSections() {
  const builtIn = savedBuiltIn();
  const pending = transcriptionPending();
  const callout = builtIn ? builtInCard(pending) : card(noBuiltInRow(pending), 'decision');
  const provider = builtIn
    ? groupTitle(t('settings.diarization.post')) + paragraph(t('settings.diarization.postIntro')) + card(diarizationCard({ live: false }), 'diarization-card decision')
    : groupTitle('') + card(diarizationCard({ live: true }), 'diarization-card decision');
  return [section('diarization', groupTitle(t('settings.diarization.title')) + callout), section('diarization-provider', provider)];
}

// The note under a callout: the speaker settings follow the saved transcription until the form above is saved.
const notes = (...texts) => texts.filter(Boolean).map((text) => `<div class="desc note">${icons.info}<span>${esc(text)}</span></div>`).join('');

// Mistral's realtime model labels the call itself; its switch is the live switch, and its status says whether new
// meetings get labels: the meeting key and the stream agreement come from Meeting transcription. A switch staged with
// an unsaved diarization provider waits for that form's Save (toggleLive). `pending`: the Meeting transcription form
// above has a change Save hasn't applied (transcriptionPending).
function builtInCard(pending) {
  const s = state.speakers || {};
  const on = formLive();
  const staged = liveUnsaved();
  const pill = staged
    ? status('off', t('settings.diarization.notSaved'))
    : !on
      ? status('off', t('common.off'))
      : s.ready
        ? status('ok', t('common.on'))
        : status('bad', t('settings.meetings.speakersUnavailable'));
  const stopped = !staged && (s.live || []).some((entry) => entry.state === 'failed');
  return card(
    row({
      lead: `<span class="lead ok top">${icons.check}</span>`,
      title: t('settings.diarization.builtIn'),
      desc: t('settings.diarization.builtInHelp'),
      below: notes(
        pending && t('settings.diarization.unsaved'),
        staged ? t('settings.diarization.notSavedBuiltIn') : on && !s.ready ? speakersReason() : ''
      ),
      side: pill,
      cls: 'diarization-callout'
    }) +
      row({ title: t('settings.diarization.live'), desc: t('settings.diarization.liveHelpBuiltIn'), toggle: on, action: 'toggle:meetings.liveSpeakers' }) +
      (stopped ? row({ lead: `<span class="lead warn top">${icons.warning}</span>`, title: t('settings.speakers.stopped') }) : ''),
    'decision'
  );
}

function noBuiltInRow(pending) {
  return row({
    lead: `<span class="lead top">${icons.info}</span>`,
    title: t('settings.diarization.none'),
    desc: t(pending ? 'settings.diarization.noneHelpSaved' : 'settings.diarization.noneHelp'),
    below: notes(pending && t('settings.diarization.unsaved')),
    cls: 'diarization-callout'
  });
}

// The diarization provider's card. With `live`, the saved transcription has no diarization of its own, so this
// provider also labels new meetings while they record when the switch is on; otherwise it only diarizes finished
// meetings, which the user starts in Rukoo Mail. The route right above the switch already says where the audio goes,
// so the switch's help then says only what it does and when; without a route, it names the provider and where.
function diarizationCard({ live }) {
  const provider = formValue('diarization', 'provider');
  const saved = savedDiarization('provider');
  const cloud = provider === 'pyannote';
  const on = formLive();
  const route = audioRoute();
  const options = diarizationIds()
    .map((id) => `<option value="${esc(id)}" ${id === provider ? 'selected' : ''}>${esc(DIARIZATION_LABELS[id] ? t(DIARIZATION_LABELS[id]) : id)}</option>`)
    .join('');
  const select = `<div class="form" data-form="diarization-provider"><label>${esc(t('settings.diarization.provider'))}<select data-field="diarization.provider">${options}</select>
    <span class="field-help">${esc(t(cloud ? 'settings.diarization.pyannoteHelp' : 'settings.diarization.nemotronHelp'))}</span></label>${route}</div>`;
  const liveRow = live
    ? row({
        title: t('settings.diarization.live'),
        desc: route ? t('settings.diarization.liveHelpRoute') : t(cloud ? 'settings.diarization.liveHelpPyannote' : 'settings.diarization.liveHelpNemotron'),
        toggle: on,
        action: 'toggle:meetings.liveSpeakers'
      })
    : '';
  const pending = provider !== saved;
  const body = cloud ? pyannoteSettings() : nemotronSettings(pending);
  return select + liveRow + diarizationStatus({ live, pending: pending || liveUnsaved(), provider, providerPending: pending, card: live }) + body;
}

// The status of the chosen provider. A provider or switch chosen and not saved has none yet: the row says what Save
// will do, with the switch as the form shows it. With `live`, it is whether new meetings get labels, or with the
// switch off whether a finished meeting can be diarized by hand; otherwise only the latter. `card` is whether this
// card holds the live switch.
function diarizationStatus({ live, pending, provider, providerPending = pending, card: liveCard = live }) {
  const s = state.speakers || {};
  const name = ENGINE_NAMES[provider] || provider;
  let pill;
  let text;
  let reason = null;
  if (pending) {
    pill = status('off', t('settings.diarization.notSaved'));
    const on = formLive();
    text = !liveCard
      ? t('settings.diarization.notSavedHelp', { provider: name })
      : providerPending
        ? t(on ? 'settings.diarization.notSavedLive' : 'settings.diarization.notSavedManual', { provider: name })
        : t(on ? 'settings.diarization.notSavedLiveOn' : 'settings.diarization.notSavedLiveOff');
  } else if (live && state.config.meetings.liveSpeakers) {
    pill = s.ready ? status('ok', t('common.on')) : status('bad', t('settings.meetings.speakersUnavailable'));
    reason = s.ready ? null : s.reason;
    text = s.ready ? t(provider === 'pyannote' ? 'settings.diarization.readyPyannote' : 'settings.speakers.ready') : reasonText(s.reason, s.engine);
  } else {
    const ready = Boolean(s.postMeetingReady);
    reason = ready ? null : s.postMeetingReason;
    pill = ready ? status(live ? 'off' : 'ok', t(live ? 'settings.diarization.manual' : 'settings.diarization.ready')) : status(live ? 'off' : 'bad', t(live ? 'common.off' : 'settings.meetings.speakersUnavailable'));
    text = ready ? t(live ? 'settings.diarization.manualReady' : 'settings.diarization.readyPost') : reasonText(s.postMeetingReason, s.postMeetingEngine || provider, { post: true });
  }
  const details =
    reason && s.detail && SPEAKER_DETAILS.has(reason)
      ? `<div class="desc"><button class="link-btn" data-a="speakers-details:${esc(reason)}">${esc(t('common.errorDetails'))}</button></div>`
      : '';
  const stopped = live && !pending && (s.live || []).some((entry) => entry.state === 'failed');
  return (
    row({ title: t('settings.speakers.status'), desc: text, below: details, side: pill, cls: 'diarization-status' }) +
    (stopped ? row({ lead: `<span class="lead warn top">${icons.warning}</span>`, title: t('settings.speakers.stopped') }) : '')
  );
}

// Nemotron on this computer: its model files, GPU acceleration and licence. A platform whose runtime isn't published
// can't use the model yet, so neither its files nor a download are offered there: the row would ask for 107 MB the
// Mac can't run. The reasons in state.speakers describe Nemotron only while it is the saved provider; with pyannoteAI
// saved, `localSupported` says whether this computer could run Nemotron at all. Choosing Nemotron in place of a saved
// pyannoteAI waits for Save, which removes pyannoteAI's key; the saved Nemotron has nothing to save, so Save shows only
// for the switch and its result.
function nemotronSettings(pending) {
  const s = state.speakers || {};
  const usable =
    s.postMeetingEngine === 'pyannote' ? s.localSupported !== false : s.reason !== 'notPublished' && s.postMeetingReason !== 'notPublished';
  const canLocal = s.localSupported !== undefined ? Boolean(s.localSupported) : usable && s.reason !== 'platform' && s.reason !== 'cpu';
  const keyDropped = pending && state.config.meetings.diarizationKeySaved ? t('settings.diarization.keyDropped') : '';
  // Save also carries a switch staged with the provider (toggleLive).
  const save = pending || liveUnsaved() || formStatus.diarization ? `<div class="form">${diarizationActions(keyDropped)}</div>` : '';
  return (
    (usable ? modelRows(state.models.nemotron) : '') +
    (canLocal ? speakersGpuRow(s) : '') +
    save +
    `<div class="card-foot">${esc(t('settings.speakers.licence'))} <button class="link-btn" data-a="link:nemotron">${icons.link}${esc(t('settings.model.page'))}</button></div>`
  );
}

// GPU acceleration for new local speaker workers. The ids tie the checkbox to its title and help, and to the note on a
// runtime without a GPU backend, so a screen reader reads all of them.
function speakersGpuRow(s) {
  const gpuOn = Boolean(state.config.meetings.speakersGpu);
  const gpuCpuOnly = gpuOn && Boolean(s.runtime) && s.runtime.gpu === false;
  return `<label class="row check-row"><input type="checkbox" data-field="meetings.speakersGpu"
      aria-labelledby="speakers-gpu-title" aria-describedby="speakers-gpu-help${gpuCpuOnly ? ' speakers-gpu-note' : ''}" ${gpuOn ? 'checked' : ''}>
      <span class="text"><span class="title" id="speakers-gpu-title">${esc(t('settings.speakers.gpu'))}</span>
      <span class="desc" id="speakers-gpu-help">${esc(t('settings.speakers.gpuHelp'))}</span>${
        gpuCpuOnly ? `<span class="desc note" id="speakers-gpu-note">${icons.info}<span>${esc(t('settings.speakers.gpuCpuOnly'))}</span></span>` : ''
      }</span></label>`;
}

// pyannoteAI: the API key, the endpoint with Test connection, the post-meeting model and the cloud audio agreement,
// saved together with Save. The key never goes through settings_set: it goes to settings_save_provider and then shows
// as Key saved, as the other providers' keys do.
function pyannoteSettings() {
  const info = pyannoteInfo();
  const endpoint = pyannoteEndpoint();
  const model = formValue('diarization', 'model') || info.defaultModel;
  const key = diarizationKeyShown()
    ? `<div class="field"><span>${esc(t('settings.provider.apiKey'))}</span><div class="key-saved"><span>${icons.check}${esc(t('settings.provider.keySaved'))}</span>
        <button class="btn sm secondary" data-a="replace-key:diarization">${esc(t('common.replace'))}</button>
        <button class="btn sm secondary danger" data-a="remove-key:diarization">${esc(t('settings.diarization.removeKey'))}</button></div></div>`
    : `<label>${esc(t('settings.provider.apiKey'))}<input type="password" data-field="diarization.apiKey" autocomplete="off" spellcheck="false" placeholder="${esc(
        t('settings.provider.keyPlaceholder')
      )}" /></label>`;
  const models = (info.models || PYANNOTE_DEFAULTS.models)
    .map((id) => {
      const name = pyannoteModelName(id);
      const label = id === info.defaultModel ? t('settings.diarization.recommended', { model: name }) : name;
      return `<option value="${esc(id)}" ${id === model ? 'selected' : ''}>${esc(label)}</option>`;
    })
    .join('');
  const live = info.liveModel ? `<span class="field-help">${esc(t('settings.diarization.modelHelp', { live: pyannoteModelName(info.liveModel) }))}</span>` : '';
  return `<div class="form" data-form="diarization">${key}
    <label>${esc(t('settings.provider.endpoint'))}<input type="text" inputmode="url" data-field="diarization.endpoint" spellcheck="false" autocomplete="off" placeholder="${esc(
      info.endpoint
    )}" /></label>
    ${diarizationTestLine()}
    <label>${esc(t('settings.diarization.model'))}<select data-field="diarization.model">${models}</select>${live}</label>
    ${pyannoteConsentBlock(endpoint)}
    ${diarizationActions()}</div>`;
}

// Test connection and its result. A result counts only for the endpoint and typed key it ran with.
function diarizationTestLine() {
  const test = currentDiarizationTest();
  const host = hostOf(pyannoteEndpoint()) || '–';
  const result =
    test?.kind === 'testing'
      ? `<span class="form-status grow">${esc(t('settings.diarization.testing'))}</span>`
      : test?.kind === 'ok'
        ? `<span class="form-status grow ok">${icons.check}<span>${esc(t('settings.diarization.testOk'))}</span></span>`
        : test?.kind === 'failed'
          ? `<span class="form-status grow bad" role="alert"><span>${esc(t(DIARIZATION_TEST_ERRORS[test.code] || 'settings.diarization.testError.failed', { host }))}${
              test.message ? ` <button class="link-btn" data-a="diarization-test-details">${esc(t('common.errorDetails'))}</button>` : ''
            }</span></span>`
          : '<span class="form-status grow"></span>';
  return `<div class="form-actions start"><button class="btn sm secondary" data-a="diarization-test" ${diarizationTestDisabled() ? 'disabled' : ''}>${esc(
    t('settings.diarization.test')
  )}</button>${result}</div>`;
}

const diarizationTestFor = () => `${pyannoteEndpoint()}|${String(drafts.diarization?.apiKey || '').trim()}`;
const currentDiarizationTest = () => (diarizationTest && diarizationTest.for === diarizationTestFor() ? diarizationTest : null);
// A test needs a key: one typed, or the saved one for this host.
const diarizationTestDisabled = () =>
  currentDiarizationTest()?.kind === 'testing' || (!String(drafts.diarization?.apiKey || '').trim() && !diarizationKeyShown());

// Decision 10 for pyannoteAI: what goes where and for how long, with a checkbox. The agreement is saved as {provider,
// host, mode}; a `batch` agreement covers uploads of finished meetings, and a `stream` one also the call audio while a
// meeting records, so turning live labels on asks again.
function pyannoteConsentBlock(endpoint) {
  if (!diarizationConsentNeeded('pyannote', endpoint)) return '';
  const host = hostOf(endpoint);
  const mode = diarizationConsentMode();
  const stream = mode === 'stream';
  const checked = diarizationConsentValue(endpoint, mode);
  const model = pyannoteModelName(formValue('diarization', 'model') || pyannoteInfo().defaultModel);
  // Agreed to uploads only, and live labels are on now: say why the box is empty again.
  const renew = stream && !checked && savedDiarizationConsent(endpoint, 'batch');
  return `<div class="consent" data-mode="${mode}">
    <h3>${esc(t('settings.diarization.consent.title'))}</h3>
    <p>${esc(t(stream ? 'settings.diarization.consent.introStream' : 'settings.diarization.consent.introBatch'))}</p>
    <dl class="facts">
      <dt>${esc(t('settings.consent.provider'))}</dt><dd>${esc(`pyannoteAI · ${model}`)}</dd>
      <dt>${esc(t('settings.consent.server'))}</dt><dd class="mono">${esc(host || '–')}</dd>
      <dt>${esc(t('settings.consent.sent'))}</dt><dd>${esc(t(stream ? 'settings.diarization.consent.sentValueStream' : 'settings.diarization.consent.sentValue'))}</dd>
      <dt>${esc(t('settings.consent.notSent'))}</dt><dd>${esc(t('settings.diarization.consent.notSentValue'))}</dd>
      <dt>${esc(t('settings.consent.kept'))}</dt><dd>${esc(t('settings.diarization.consent.keptValue'))}</dd>
    </dl>
    ${renew ? `<p class="consent-note">${icons.info}<span>${esc(t('settings.diarization.consent.renew'))}</span></p>` : ''}
    <label class="check-row"><input type="checkbox" data-field="diarization.consent" ${checked ? 'checked' : ''} ${host ? '' : 'disabled'} />
      <span>${esc(t(stream ? 'settings.diarization.consent.agreeStream' : 'settings.diarization.consent.agree', { host: host || '–' }))}</span></label>
    <span class="field-help">${esc(
      checked
        ? t(stream ? 'settings.diarization.consent.again' : 'settings.diarization.consent.againBatch')
        : t(renew ? 'settings.diarization.consent.waitingRenew' : 'settings.diarization.consent.waiting')
    )}</span>
  </div>`;
}

// Save with its result, or before a save `note`, what saving does beside the button.
function diarizationActions(note = '') {
  const fs = formStatus.diarization;
  const statusHtml = !fs
    ? note
      ? `<span class="form-status grow">${esc(note)}</span>`
      : ''
    : `<span class="form-status ${fs.kind === 'saved' ? 'ok' : fs.kind === 'failed' ? 'bad' : ''}">${esc(fs.message)}${
        fs.detail ? ` <button class="link-btn" data-a="details:diarization">${esc(t('common.errorDetails'))}</button>` : ''
      }</span>`;
  return `<div class="form-actions">${statusHtml}<button class="btn primary" data-a="save:diarization" ${fs?.kind === 'saving' ? 'disabled' : ''}>${esc(
    t('common.save')
  )}</button></div>`;
}

// A permission's state, calm: "Not asked yet" and "Unknown" are not errors.
function permissionStatus(value) {
  switch (value) {
    case 'granted':
      return status('ok', t('settings.permissions.state.on'));
    case 'notAsked':
      return status('off', t('settings.permissions.state.notAsked'));
    case 'unknown':
      return status('off', t('settings.permissions.state.unknown'));
    default:
      return status('off', t('settings.permissions.state.off'));
  }
}

// Settings > Permissions, on macOS only. macOS ties a grant to the app's signature, and an ad-hoc
// signed Voice gets a new one with every update, so an update drops them while System Settings
// keeps showing the old entry switched on. The state comes from the preflight calls, and the row
// says what to do when it is off.
function permissionsCard() {
  const permissions = state.permissions || {};
  return card(
    PERMISSIONS.map(([id, name, why]) => {
      const value = permissions[id] || 'unknown';
      // Voice reads the dictation key without Input Monitoring. The row stays for the other
      // software that asks for it, but it never tells the user to switch it on for Voice.
      const needed = id !== 'inputMonitoring';
      const note = !needed
        ? ''
        : value === 'denied'
          ? t('settings.permissions.denied', { name: t(name) })
          : value === 'notAsked'
            ? t('settings.permissions.notAskedHelp')
            : id === 'systemAudio' && value !== 'granted' && state.callSound === 'silent'
              ? t('settings.permissions.systemAudioSilent')
              : id === 'systemAudio' && value === 'unknown'
                ? t('settings.permissions.systemAudioUnknown')
                : '';
      return row({
        title: t(name),
        desc: t(why),
        below: note ? `<div class="desc note">${icons.info}<span>${esc(note)}</span></div>` : '',
        side: `<div class="side">${permissionStatus(value)}<button class="btn sm secondary" data-a="permission:${id}">${esc(
          t('settings.permissions.open')
        )}</button></div>`
      });
    }).join('')
  );
}

// ---------- pages ----------

function mainPage() {
  const c = state.config;
  const conflicts = ownkeyConflicts();
  const keysHtml =
    c.dictation.rewriteHotkey === 'off'
      ? tHtml('settings.status.dictationHelpNoRewrite', { key: kbd(c.dictation.hotkey) })
      : tHtml('settings.status.dictationHelp', { key: kbd(c.dictation.hotkey), rewriteKey: kbd(c.dictation.rewriteHotkey) });
  const ready = state.dictation.status === 'ready' || state.dictation.status === 'loadingModel';
  const firstConflictRole = Object.keys(KEY_ROLES).find((role) => conflicts.includes(getPath(c, role)));

  // The API keys row: the providers with a key, or which features wait for one. The Dictation row above already has
  // the red "Add an API key", so this row says which features wait, with a warning icon instead of a second pill.
  const waiting = PROVIDER_FORMS.filter((target) => featureUsed(target) && waitsForKey(target) && keyFromApiKeys(target));
  const savedKeys = (state.providers.keys || []).filter(keySavedFor).map((id) => providerLabel(id));
  const keysRow = row({
    lead: waiting.length ? `<span class="lead warn top">${icons.warning}</span>` : '',
    title: t('settings.keys.title'),
    desc: waiting.length ? t('settings.keys.addFor', { features: featureNames(waiting) }) : '',
    value: waiting.length ? '' : savedKeys.length ? list(savedKeys) : t('settings.keys.none'),
    action: 'go:keys'
  });
  const statusCard = card(
    row({
      title: t('settings.status.dictation'),
      descHtml: keysHtml,
      side: dictationStatus(),
      action: ready ? null : state.dictation.status === 'noKey' && keyFromApiKeys('transcription') ? 'go:keys' : 'go:transcription'
    }) +
      keysRow +
      row({ title: t('settings.status.rukoo'), side: rukooStatus(), action: 'go:rukoo' }) +
      (conflicts.length
        ? row({
            lead: `<span class="lead warn top">${icons.warning}</span>`,
            title: t('settings.status.ownkey'),
            desc: t('settings.status.ownkeyHelp', { keys: list(conflicts.map(keyName)) }),
            action: `choose:${firstConflictRole}`
          })
        : '')
  );

  // Both keys sit together here, each with the same picker. The Rewriting page shows the rewrite key's row too:
  // one setting, one picker, so the two rows can't disagree.
  const dictationCard = card(
    row({ title: t('settings.dictation.key'), desc: t('settings.dictation.keyHelp'), value: keyName(c.dictation.hotkey), action: 'choose:dictation.hotkey' }) +
      rewriteKeyRow() +
      row({ title: t('settings.dictation.paste'), desc: t('settings.dictation.pasteHelp'), toggle: c.dictation.pasteMode, action: 'toggle:dictation.pasteMode' }) +
      row({ title: t('settings.dictation.chime'), desc: t('settings.dictation.chimeHelp'), toggle: c.dictation.readyChime, action: 'toggle:dictation.readyChime' }) +
      row({
        title: t('settings.dictation.login'),
        desc: state.devMode ? t('settings.dictation.loginDev') : t('settings.dictation.loginHelp'),
        toggle: !state.devMode && c.dictation.startAtLogin,
        action: 'toggle:dictation.startAtLogin',
        disabled: state.devMode
      }) +
      row({ title: t('settings.pill.edge'), value: labelOf(EDGES, c.ui.pillEdge), action: 'choose:ui.pillEdge' }) +
      row({ title: t('settings.pill.hide'), desc: t('settings.pill.hideHelp'), toggle: c.ui.hidePillFromCapture, action: 'toggle:ui.hidePillFromCapture' }) +
      row({ title: t('settings.dictation.transcription'), value: providerLabel(c.transcription.provider, 'transcription'), action: 'go:transcription' }) +
      row({ title: t('settings.dictation.dictionary'), desc: dictionaryCount(), action: 'go:dictionary' }) +
      row({ title: t('settings.dictation.fillers'), value: t(c.fillers.enabled ? 'common.on' : 'common.off'), action: 'go:fillers' }) +
      row({
        title: t('settings.dictation.rewriting'),
        desc:
          rewritingUsed() && waitsForKey('rewriting')
            ? keyFromApiKeys('rewriting')
              ? t('settings.keys.waiting', { provider: providerLabel(c.rewriting.provider, 'rewriting') })
              : t('settings.keys.waitingServer', { host: hostOf(c.rewriting.endpoint) })
            : '',
        value: rewritingValue(),
        action: 'go:rewriting'
      })
  );

  // state.screen is null until the screen process answered its probe. A Windows that can't capture disables the
  // choice; a computer without a hardware encoder or an OCR language records less than the choice says.
  const screen = state.screen;
  const screenOff = screen?.available === false;
  const screenNotes = screenOff
    ? [t('settings.meetings.screenUnavailable')]
    : [screen?.hardwareEncoder === null ? t('settings.meetings.screenNoEncoder') : '', Array.isArray(screen?.ocr) && !screen.ocr.length ? t('settings.meetings.screenNoOcr') : ''].filter(Boolean);
  const screenRow = feature('screen')
    ? row({
        title: t('settings.meetings.screen'),
        desc: t('settings.meetings.screenHelp'),
        below: screenNotes.map((note) => `<div class="desc note">${icons.info}<span>${esc(note)}</span></div>`).join(''),
        side: segmented('meetings.screen', SCREEN, c.meetings.screen, t('settings.meetings.screen'), { disabled: screenOff })
      })
    : '';
  const meetingsCard = card(
    screenRow +
      row({
        title: t('settings.meetings.transcription'),
        desc: waitsForKey('meetings')
          ? keyFromApiKeys('meetings')
            ? t('settings.keys.waitingMeetings', { provider: providerLabel(c.meetings.provider, 'meetings') })
            : t('settings.keys.waitingServerMeetings', { host: hostOf(c.meetings.endpoint) })
          : meetingsWaitForConsent()
            ? t('settings.meetings.consentWaiting')
            : '',
        value: providerLabel(c.meetings.provider, 'meetings'),
        action: 'go:meetingTranscription'
      }) +
      row({ title: t('settings.meetings.retention'), desc: t('settings.meetings.retentionHelp'), value: labelOf(RETENTION, c.meetings.retention), action: 'choose:meetings.retention' }) +
      row({ title: t('settings.meetings.stopKey'), desc: t('settings.meetings.stopKeyHelp'), value: keyName(c.meetings.stopKey), action: 'choose:meetings.stopKey' }) +
      (feature('speakers') ? speakersRow() : '') +
      row({
        title: t('settings.meetings.storage'),
        value: t('settings.meetings.storageValue', { free: bytes(state.storage.freeBytes), size: bytes(state.storage.usedBytes) }),
        action: 'go:storage'
      })
  );

  const generalCard = card(
    row({
      title: t('settings.general.language'),
      value: c.ui.language === 'system' ? t('common.system') : UI_LANGUAGES.find(([code]) => code === c.ui.language)?.[1] || c.ui.language,
      action: 'choose:ui.language'
    }) + row({ title: t('settings.general.theme'), value: labelOf(THEMES, c.ui.theme), action: 'choose:ui.theme' })
  );

  const aboutCard = card(
    row({ title: t('settings.updates.title'), desc: t('settings.updates.help'), toggle: c.updates.check, action: 'toggle:updates.check' }) +
      row({ title: t('settings.updates.checkNow'), value: updatesValue(), action: 'updates-check', disabled: state.updates.state === 'checking' }) +
      row({
        title: t('settings.about.import'),
        value: state.ownkey.lastImport ? t('settings.about.importedOn', { date: dateTime(state.ownkey.lastImport) }) : t('settings.about.notImported'),
        action: 'go:import'
      }) +
      row({ title: t('settings.about.logs'), action: 'open:logs' }) +
      row({ title: t('settings.about.licenses'), action: 'licenses' }) +
      row({ title: t('settings.about.version'), desc: state.devMode ? t('settings.about.dev') : '', side: `<span class="tail selectable">${esc(state.version)}</span>` })
  );

  return {
    title: t('settings.main.title'),
    sections: [
      section('status', groupTitle('', 'status') + statusCard),
      section('dictation', groupTitle(t('settings.groups.dictation'), 'dictation') + dictationCard),
      section('meetings', groupTitle(t('settings.groups.meetings'), 'meetings') + meetingsCard),
      section('general', groupTitle(t('settings.groups.general'), 'general') + generalCard),
      ...(macos()
        ? [section('permissions', groupTitle(t('settings.groups.permissions'), 'permissions') + paragraph(t('settings.permissions.intro')) + permissionsCard())]
        : []),
      section('about', groupTitle(t('settings.groups.about'), 'about') + aboutCard)
    ]
  };
}

function segmented(key, options, value, label, { disabled = false } = {}) {
  const index = Math.max(0, options.findIndex(([v]) => v === value));
  const off = disabled ? 'disabled' : '';
  return `<div class="segmented ${disabled ? 'is-disabled' : ''}" role="tablist" aria-label="${esc(label)}" ${disabled ? 'aria-disabled="true"' : ''} style="--n:${options.length};--i:${index}">
    <span class="seg-thumb" aria-hidden="true"></span>${options
      .map(([v, labelKey]) => `<button role="tab" aria-selected="${v === value}" data-a="seg:${esc(key)}:${esc(v)}" ${off}>${esc(t(labelKey))}</button>`)
      .join('')}</div>`;
}

function transcriptionPage() {
  const provider = formValue('transcription', 'provider');
  const sections = [
    section('intro', paragraph(t('settings.transcription.intro'), 'intro')),
    section('form', groupTitle(t('settings.transcription.speechToText')) + card(providerForm('transcription')))
  ];
  if (provider === 'orukeet') sections.push(section('orukeet', groupTitle(t('settings.orukeet.title')) + orukeetCard()));
  return { title: t('settings.dictation.transcription'), sections };
}

// The provider form, for transcription, rewriting and meeting transcription. Ownkey's rules: changing the provider
// clears the key, sets the provider's first endpoint and clears the model, because "Credentials are
// provider-specific. Never carry a key into a newly selected provider where it could be sent accidentally."
function providerForm(target) {
  const saved = state.config[target];
  const d = drafts[target] || {};
  const provider = formValue(target, 'provider');
  const local = provider === 'orukeet';
  const ids = providerIds(target);
  // A key the form keeps belongs to its provider at its server: another provider or server starts without one.
  const sameServer = provider === saved.provider && serverOf(formValue(target, 'endpoint')) === serverOf(saved.endpoint);
  const keySaved = saved.keySaved && sameServer && !d.replacingKey;
  const presets = presetEndpoints(target, provider);
  const models = modelLists[target];
  // Only the meetings form offers realtime models; the other two would refuse them on Save.
  const offered = (models?.list || []).filter((id) => target === 'meetings' || !realtimeName(id));
  const fs = formStatus[target];

  const options = ids.map((id) => `<option value="${esc(id)}" ${id === provider ? 'selected' : ''}>${esc(providerLabel(id, target))}</option>`).join('');
  let fields = `<label>${esc(t('settings.provider.provider'))}<select data-field="${target}.provider">${options}</select></label>`;

  if (!local) {
    const keyOptional = provider === 'custom' || provider === 'ollama';
    // A provider's own key never goes to another server; say so where the form asks for that server's key.
    const otherServer = !keyOptional && sharesKey(provider) && !sharedKeyApplies(provider, formValue(target, 'endpoint'));
    const key = sharedKeyApplies(provider, formValue(target, 'endpoint'))
      ? sharedKeyField(target, provider)
      : keySaved
        ? `<div class="field"><span>${esc(t('settings.provider.apiKey'))}</span><div class="key-saved"><span>${icons.check}${esc(t('settings.provider.keySaved'))}</span>
          <button class="btn sm secondary" data-a="replace-key:${target}">${esc(t('common.replace'))}</button>
          <button class="btn sm secondary danger" data-a="remove-key:${target}">${esc(t('common.remove'))}</button></div></div>`
        : `<label>${esc(t('settings.provider.apiKey'))}<input type="password" data-field="${target}.apiKey" autocomplete="off" spellcheck="false" placeholder="${esc(
            t('settings.provider.keyPlaceholder')
          )}" />${keyOptional ? `<span class="field-help">${esc(t('settings.provider.keyOptional'))}</span>` : ''}${
            otherServer ? `<span class="field-help">${esc(t('settings.keys.formOtherServer', { provider: providerLabel(provider, target) }))}</span>` : ''
          }</label>`;
    const modelHelp = !models
      ? ''
      : models.status === 'failed'
        ? `<span class="field-help bad">${esc(t('settings.provider.modelsFailed', { error: models.error }))}</span>`
        : models.status === 'done'
          ? `<span class="field-help">${esc(offered.length ? t('settings.provider.modelsFound', { count: offered.length }) : t('settings.provider.noModels', { provider: providerLabel(provider, target) }))}</span>`
          : '';
    fields += `${key}
      <label>${esc(t('settings.provider.endpoint'))}<input type="text" inputmode="url" list="endpoints-${target}" data-field="${target}.endpoint" spellcheck="false" autocomplete="off" />
        <datalist id="endpoints-${target}">${presets.map((url) => `<option value="${esc(url)}"></option>`).join('')}</datalist></label>
      <label>${esc(t('settings.provider.model'))}<div class="with-btn"><input type="text" list="models-${target}" data-field="${target}.model" spellcheck="false" autocomplete="off" placeholder="${esc(
        t('settings.provider.modelPlaceholder')
      )}" /><button class="btn secondary" data-a="refresh:${target}" ${models?.status === 'loading' ? 'disabled' : ''}>${esc(
        models?.status === 'loading' ? t('common.loading') : t('common.refresh')
      )}</button></div>
        <datalist id="models-${target}">${offered.map((id) => `<option value="${esc(id)}"></option>`).join('')}</datalist>${modelHelp}</label>${
          target === 'meetings' && feature('speakers') ? builtInLine() : ''
        }`;
  }

  if (target === 'transcription') {
    const options = SPOKEN_LANGUAGES.map(
      (code) => `<option value="${code}">${esc(code === 'auto' ? t('settings.transcription.languageAuto') : languageName(code))}</option>`
    ).join('');
    fields += `<label>${esc(t('settings.transcription.language'))}<select data-field="transcription.language" ${local ? 'disabled' : ''}>${options}</select>
      <span class="field-help">${esc(local ? t('settings.transcription.languageOrukeet') : t('settings.transcription.languageHelp'))}</span></label>`;
  }

  if (target === 'meetings') fields += consentBlock(provider, formValue('meetings', 'endpoint'), String(formValue('meetings', 'model')).trim());

  const statusHtml = !fs
    ? ''
    : `<span class="form-status ${fs.kind === 'saved' ? 'ok' : fs.kind === 'failed' || fs.kind === 'invalid' ? 'bad' : ''}">${esc(fs.message)}${
        fs.detail ? ` <button class="link-btn" data-a="details:${target}">${esc(t('common.errorDetails'))}</button>` : ''
      }</span>`;
  const busy = fs && (fs.kind === 'saving' || fs.kind === 'loading');
  fields += `<div class="form-actions">${statusHtml}<button class="btn primary" data-a="save:${target}" ${busy ? 'disabled' : ''}>${esc(t('common.save'))}</button></div>`;
  return `<div class="form" data-form="${target}">${fields}</div>`;
}

// Whether the model typed above labels speakers itself, right under the model field, so the answer stays beside what
// changes it. It follows the field as it is typed (the input handler redraws), before Save. The Speaker diarization
// section below keeps to the saved settings until then (transcriptionPending).
function builtInLine() {
  const builtIn = formBuiltIn();
  return `<p class="builtin-line" data-built-in="${builtIn}" role="status">${builtIn ? icons.check : icons.info}<span>${esc(
    t(builtIn ? 'settings.diarization.builtIn' : 'settings.diarization.none')
  )}</span></p>`;
}

// A provider form's key, for a provider whose key is on the API keys page: whether there is one, with the way there. A
// feature that kept another key from before says so, and can switch to the one key.
function sharedKeyField(target, provider) {
  const saved = state.config[target];
  const name = providerLabel(provider, target);
  // The form's provider at the saved server: the feature's own key, or its missing one, is what it sends there.
  const here = provider === saved.provider && sharedKeyApplies(provider, saved.endpoint);
  const has = keySavedFor(provider);
  let line;
  let button;
  if (here && saved.ownKey) {
    line = `<span>${icons.check}${esc(t('settings.keys.formOwn', { provider: name }))}</span>`;
    button = has ? `<button class="btn sm secondary" data-a="remove-key:${target}">${esc(t('settings.keys.useShared', { provider: name }))}</button>` : '';
  } else if (here && has && !saved.keySaved) {
    line = `<span class="missing">${icons.warning}${esc(t('settings.keys.formNotUsing', { provider: name }))}</span>`;
    button = `<button class="btn sm secondary" data-a="remove-key:${target}">${esc(t('settings.keys.useShared', { provider: name }))}</button>`;
  } else if (has) {
    line = `<span>${icons.check}${esc(t('settings.keys.formSaved', { provider: name }))}</span>`;
    button = `<button class="btn sm secondary" data-a="go:keys">${esc(t('settings.keys.title'))}</button>`;
  } else {
    line = `<span class="missing">${icons.warning}${esc(t('settings.keys.formMissing', { provider: name }))}</span>`;
    button = `<button class="btn sm secondary" data-a="go:keys">${esc(t('settings.keys.add'))}</button>`;
  }
  return `<div class="field"><span>${esc(t('settings.provider.apiKey'))}</span><div class="key-saved">${line}${button}</div></div>`;
}

// Decision 10: a cloud provider for meetings shows what goes where, with a checkbox. Consent is saved as
// {provider, host, mode}, so another provider, server or way of sending asks again. A realtime model streams the
// meeting, which the disclosure says. Without consent a meeting still records and its transcription waits.
function consentBlock(provider, endpoint, model) {
  if (!consentNeeded(provider, endpoint)) return '';
  const host = hostOf(endpoint);
  const name = providerLabel(provider, 'meetings');
  const stream = consentMode(provider, model) === 'stream';
  const checked = consentValue(provider, endpoint, model);
  return `<div class="consent">
    <h3>${esc(t('settings.consent.title', { provider: name }))}</h3>
    ${consentFacts(provider, endpoint, model)}
    <label class="check-row"><input type="checkbox" data-field="meetings.consent" ${checked ? 'checked' : ''} ${host ? '' : 'disabled'} />
      <span>${esc(
        stream ? t('settings.consent.agreeStream', { provider: name, host: host || '–' }) : t('settings.consent.agree', { provider: name, host: host || '–' })
      )}</span></label>
    <span class="field-help">${esc(checked ? t('settings.consent.again') : t('settings.consent.waiting'))}</span>
  </div>`;
}

// What goes where, for the consent box in the form and the API keys page's dialog.
function consentFacts(provider, endpoint, model) {
  const host = hostOf(endpoint);
  const name = providerLabel(provider, 'meetings');
  const stream = consentMode(provider, model) === 'stream';
  return `<p>${esc(stream ? t('settings.consent.introStream', { provider: name }) : t('settings.consent.intro', { provider: name }))}</p>
    <dl class="facts">
      <dt>${esc(t('settings.consent.provider'))}</dt><dd>${esc(model ? `${name} · ${model}` : name)}</dd>
      <dt>${esc(t('settings.consent.server'))}</dt><dd class="mono">${esc(host || '–')}</dd>
      <dt>${esc(t('settings.consent.sent'))}</dt><dd>${esc(stream ? t('settings.consent.sentValueStream') : t('settings.consent.sentValue'))}</dd>
      <dt>${esc(t('settings.consent.notSent'))}</dt><dd>${esc(t('settings.consent.notSentValue'))}</dd>
      <dt>${esc(t('settings.consent.kept'))}</dt><dd>${esc(t('settings.consent.keptValue'))}</dd>
    </dl>`;
}

// What a ticked box is for: the provider, the host and the way of sending.
const consentKey = (provider, endpoint, model) => `${provider}|${hostOf(endpoint)}|${consentMode(provider, model)}`;

function consentValue(provider, endpoint, model) {
  const d = drafts.meetings;
  if (d && d.consentFor === consentKey(provider, endpoint, model) && typeof d.consent === 'boolean') return d.consent;
  return savedConsentFor(provider, endpoint, model);
}

function providerIds(target) {
  const kind = target === 'rewriting' ? 'rewrite' : 'audio';
  const ids = state.providers[kind].map((p) => p.id);
  // For meetings, Orukeet comes first: it is the default and transcribes on this computer.
  return target === 'meetings' ? ['orukeet', ...ids.filter((id) => id !== 'orukeet')] : ids;
}

function presetEndpoints(target, provider) {
  const kind = target === 'rewriting' ? 'rewrite' : 'audio';
  return state.providers[kind].find((p) => p.id === provider)?.endpoints || [];
}

const MODEL_STAGES = { downloading: 'settings.model.downloading', verifying: 'settings.model.verifying', extracting: 'settings.model.extracting' };
const MODEL_ACTIVE = {
  loaded: 'settings.model.state.loaded',
  unloaded: 'settings.model.state.unloaded',
  loading: 'settings.model.state.loading',
  error: 'settings.model.state.error'
};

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
  // Nemotron is never chosen or loaded like Orukeet; the status card above it says whether it labels.
  if (m.id === 'nemotron') return { tone: 'off', text: t('settings.speakers.modelInstalled') };
  return { tone: 'off', text: t('settings.model.installed') };
}

// A model's files, status and actions. "Remove download" only appears for a model in Voice's own folder: Voice
// never deletes anything in Ownkey's folders (architecture.md decision 13).
function modelRows(m) {
  const s = modelStatus(m);
  const busy = Boolean(MODEL_STAGES[m.stage]);
  const progress = busy && Number.isFinite(m.percent) ? `<div class="progress" role="progressbar" aria-valuenow="${Math.round(m.percent)}" aria-valuemin="0" aria-valuemax="100"><span style="--p:${m.percent}"></span></div>` : '';
  // The pill says what state the model is in; the error itself goes on its own line, cut at 180 characters as in
  // Ownkey, with all of it behind Error details.
  const failure = s.tone === 'bad' && m.error ? `<div class="desc">${esc(cut(m.error))}</div>` : '';
  const files = row({
    title: t('settings.model.files'),
    descHtml: m.path ? `<span class="mono selectable">${esc(m.path)}</span>` : '',
    below: progress + failure,
    side: `<span class="model-status">${status(s.tone, s.text)}</span>`
  });
  const actions = [];
  if (busy) actions.push(`<button class="btn sm secondary" data-a="model:${m.id}:cancel">${esc(t('settings.model.cancel'))}</button>`);
  else if (m.stage === 'missing' || m.stage === 'failed') actions.push(`<button class="btn sm primary" data-a="model:${m.id}:download">${icons.download}${esc(t('settings.model.download'))}</button>`);
  if (!busy && m.removable && !m.active && m.stage === 'installed') actions.push(`<button class="btn sm secondary danger" data-a="model:${m.id}:remove">${esc(t('settings.model.remove'))}</button>`);
  if (m.error) actions.push(`<button class="link-btn" data-a="model:${m.id}:details">${esc(t('common.errorDetails'))}</button>`);
  if (m.location === 'ownkey') actions.push(`<span class="model-note">${esc(t('settings.model.inOwnkey'))}</span>`);
  return files + (actions.length ? `<div class="model-actions">${actions.join('')}</div>` : '');
}

function orukeetCard() {
  const m = state.models.orukeet;
  const folder = state.config.local.modelFolder;
  const folderRow = row({
    title: t('settings.model.folder'),
    desc: t('settings.model.folderHelp'),
    below: folder ? `<div class="value plain mono selectable">${esc(folder)}</div>` : `<div class="value plain">${esc(t('settings.model.folderAuto'))}</div>`,
    side: `<div class="side">${folder ? `<button class="btn sm secondary" data-a="folder-reset:models">${esc(t('settings.model.folderReset'))}</button>` : ''}<button class="btn sm secondary" data-a="folder:models">${esc(t('common.browse'))}</button></div>`
  });
  const idleRow = row({
    title: t('settings.model.idle'),
    desc: idleError ? '' : t('settings.model.idleHelp'),
    below: idleError ? `<div class="desc field-error">${esc(t('settings.model.idleInvalid'))}</div>` : '',
    side: `<span class="with-unit"><input class="input" type="number" min="0" max="1440" step="1" data-field="local.idleMinutes" aria-label="${esc(
      t('settings.model.idle')
    )}" /><span>${esc(t('settings.model.minutes'))}</span></span>`
  });
  const foot = `<div class="card-foot">${esc(t('settings.orukeet.licence'))} <button class="link-btn" data-a="link:orukeet">${icons.link}${esc(t('settings.model.page'))}</button></div>`;
  return card(`<p class="settings-text card-text">${esc(t('settings.orukeet.about'))}</p>${modelRows(m)}${folderRow}${idleRow}${foot}`, 'model-card');
}

function dictionaryPage() {
  const { vocabulary, corrections } = state.config.dictionary;
  const correcting = dictionary.correcting;
  const entries = [
    ...vocabulary.map((word) => ({ kind: 'word', sort: word.toLowerCase(), word })),
    ...corrections.map((c) => ({ kind: 'fix', sort: c.to.toLowerCase(), from: c.from, to: c.to }))
  ].sort((a, b) => a.sort.localeCompare(b.sort, language()));
  const fields = correcting
    ? `<label>${esc(t('settings.dictionary.from'))}<input type="text" data-field="dict.from" spellcheck="false" autocomplete="off" /></label>
       <span class="dict-arrow" aria-hidden="true">→</span>
       <label>${esc(t('settings.dictionary.to'))}<input type="text" data-field="dict.to" spellcheck="false" autocomplete="off" /></label>`
    : `<label>${esc(t('settings.dictionary.word'))}<input type="text" data-field="dict.word" spellcheck="false" autocomplete="off" placeholder="${esc(
        t('settings.dictionary.wordPlaceholder')
      )}" /></label>`;
  const add = `<div class="form"><div class="dict-form">${fields}<button class="btn primary" data-a="dict-add">${esc(
    t(correcting ? 'settings.dictionary.addCorrection' : 'settings.dictionary.addWord')
  )}</button></div>${dictionary.error ? `<span class="field-help bad" role="alert">${esc(dictionary.error)}</span>` : ''}</div>`;
  const rows = entries.length
    ? entries
        .map((e) => {
          const label = e.kind === 'word' ? e.word : e.from;
          const title =
            e.kind === 'word'
              ? esc(e.word)
              : `<span>${esc(e.from)}</span><span class="arrow" aria-hidden="true">→</span><span class="to">${esc(e.to)}</span>`;
          return `<div class="row static dict-row"><div class="text"><div class="title">${title}</div></div>
            <span class="tag">${esc(t(e.kind === 'word' ? 'settings.dictionary.hint' : 'settings.dictionary.fix'))}</span>
            <button class="icon-btn sm" data-a="dict-remove:${e.kind}:${esc(encodeURIComponent(label))}" title="${esc(
              t('settings.dictionary.removeEntry', { entry: label })
            )}" aria-label="${esc(t('settings.dictionary.removeEntry', { entry: label }))}">${icons.trash}</button></div>`;
        })
        .join('')
    : `<p class="settings-text card-text">${esc(t('settings.dictionary.empty'))}</p>`;
  return {
    title: t('settings.dictation.dictionary'),
    sections: [
      section('intro', paragraph(t('settings.dictionary.intro'))),
      section(
        'list',
        groupTitle(dictionaryCount() || t('settings.dictionary.vocabulary')) +
          card(row({ title: t('settings.dictionary.correct'), desc: t('settings.dictionary.correctHelp'), toggle: correcting, action: 'dict-mode' }) + add + rows)
      ),
      section('how', groupTitle(t('settings.dictionary.how')) + paragraph(t('settings.dictionary.howWords')) + paragraph(t('settings.dictionary.howCorrections')))
    ]
  };
}

function fillersPage() {
  const f = state.config.fillers;
  const languages = Object.keys(FILLER_WORDS)
    .map((code) =>
      row({
        title: languageName(code),
        desc: FILLER_WORDS[code].join(', '),
        toggle: f.languages.includes(code),
        action: `filler-language:${code}`,
        disabled: !f.enabled
      })
    )
    .join('');
  return {
    title: t('settings.dictation.fillers'),
    sections: [
      section('intro', paragraph(t('settings.fillers.intro'))),
      section('main', groupTitle('') + card(row({ title: t('settings.fillers.remove'), desc: t('settings.fillers.removeHelp'), toggle: f.enabled, action: 'toggle:fillers.enabled' }))),
      section('languages', groupTitle(t('settings.fillers.languages')) + card(languages)),
      section(
        'custom',
        groupTitle('') +
          card(`<div class="form"><label>${esc(t('settings.fillers.custom'))}<input type="text" data-field="fillers.custom" spellcheck="false" autocomplete="off" placeholder="${esc(
            t('settings.fillers.customPlaceholder')
          )}" /><span class="field-help">${esc(t('settings.fillers.customHelp'))}</span></label></div>`)
      ),
      section(
        'preview',
        groupTitle(t('settings.fillers.preview')) +
          card(
            row({ title: t('settings.fillers.heard'), below: `<div class="preview-line heard">${esc(FILLER_SAMPLE)}</div>` }) +
              row({ title: t('settings.fillers.typed'), below: `<div class="preview-line typed">${esc(preview.text || FILLER_SAMPLE)}</div>` })
          )
      )
    ]
  };
}

function rewritingPage() {
  const r = state.config.rewriting;
  return {
    title: t('settings.dictation.rewriting'),
    sections: [
      section('intro', paragraph(t('settings.rewriting.intro'))),
      section('form', groupTitle(t('settings.rewriting.textModel')) + `<p class="settings-text">${esc(t('settings.rewriting.textModelHelp'))}</p>` + card(providerForm('rewriting'))),
      section(
        'polish',
        groupTitle(t('settings.rewriting.polish')) +
          card(
            row({ title: t('settings.rewriting.auto'), desc: t('settings.rewriting.autoHelp'), toggle: r.auto, action: 'toggle:rewriting.auto' }) +
              row({ title: t('settings.rewriting.tone'), value: labelOf(TONES, r.tone), action: 'choose:rewriting.tone' }) +
              row({ title: t('settings.rewriting.formatting'), desc: t('settings.rewriting.formattingHelp'), toggle: r.formatting, action: 'toggle:rewriting.formatting' }) +
              `<div class="form"><label>${esc(t('settings.rewriting.instructions'))}<input type="text" data-field="rewriting.instructions" autocomplete="off" placeholder="${esc(
                t('settings.rewriting.instructionsPlaceholder')
              )}" /></label></div>`
          )
      ),
      section(
        'edits',
        groupTitle(t('settings.rewriting.voiceEdits')) + card(rewriteKeyRow())
      )
    ]
  };
}

// The meeting provider's form, with Orukeet's download when meetings use it, then speaker diarization right under it:
// whether the model in the form labels speakers itself, and the provider that does it otherwise or after a meeting.
function meetingTranscriptionPage() {
  const sections = [section('intro', paragraph(t('settings.meetingTranscription.intro'), 'intro')), section('form', groupTitle('') + card(providerForm('meetings')))];
  // Meetings on Orukeet need the model too: its download is here as well as under Transcription.
  if (formValue('meetings', 'provider') === 'orukeet') sections.push(section('orukeet', groupTitle(t('settings.orukeet.title')) + orukeetCard()));
  if (feature('speakers')) sections.push(...diarizationSections());
  return { title: t('settings.meetingTranscription.title'), sections };
}

// Settings > API keys: one key per provider, for every feature that uses it. The providers the features use come
// first; below them, each feature with its provider and whether it works, which opens its page. A feature that doesn't
// work while a saved key would fix it offers that in one click.
function keysPage() {
  const ids = state.providers.keys || [];
  const used = ids.filter((id) => featuresOn(id).length);
  const other = ids.filter((id) => !used.includes(id));
  // One filled Save on the page: the field the user opened last, else the first one that opened by itself.
  const open = [...used, ...other].filter(keyFieldOpen);
  const primary = [...keyEditing].filter((id) => open.includes(id)).pop() || open[0];
  const rows = (list) => list.map((id) => keyRows(id, id === primary)).join('');
  const sections = [section('intro', paragraph(t('settings.keys.intro')))];
  if (used.length) sections.push(section('used', groupTitle(t('settings.keys.inUse')) + card(rows(used))));
  sections.push(section('other', groupTitle(t(used.length ? 'settings.keys.other' : 'settings.keys.providers')) + card(rows(other))));
  sections.push(
    section(
      'features',
      groupTitle(t('settings.keys.features')) + paragraph(t('settings.keys.featuresHelp')) + card(PROVIDER_FORMS.map(featureRow).join(''))
    )
  );
  return { title: t('settings.keys.title'), sections };
}

// A provider's key field is open while the user enters a key, and by itself for a provider a feature uses without a
// key, because that's the one thing to do there.
function keyFieldOpen(id) {
  const waiting = featuresOn(id).some((target) => featureUsed(target) && waitsForKey(target));
  return keyEditing.has(id) || (!keySavedFor(id) && waiting);
}

// One provider: its key, what uses it, and its field while it's open.
function keyRows(id, primary) {
  const name = providerLabel(id);
  const saved = keySavedFor(id);
  const users = featuresOn(id);
  const editing = keyFieldOpen(id);
  const ks = keyStatus[id];
  // "Used for" names the features that send this key; one with another key, or none, has its own note below.
  const sending = users.filter(followsSharedKey);
  const desc = [sending.length ? t('settings.keys.usedFor', { features: featureNames(sending) }) : t('settings.keys.notUsed')];
  if (id === 'ollama') desc.push(t('settings.keys.ollama'));
  const side = editing
    ? ''
    : saved
      ? `<div class="side">${status('ok', t('settings.provider.keySaved'))}<button class="btn sm secondary" data-a="key-edit:${id}">${esc(
          t('common.replace')
        )}</button><button class="btn sm secondary danger" data-a="key-remove:${id}">${esc(t('common.remove'))}</button></div>`
      : `<div class="side"><button class="btn sm secondary" data-a="key-edit:${id}">${icons.plus}${esc(t('settings.keys.add'))}</button></div>`;
  const note =
    ks?.kind === 'saved'
      ? `<div class="desc note ok">${icons.check}<span>${esc(t('settings.provider.saved'))}</span></div>`
      : '';
  let html = row({ title: name, desc: desc.join(' '), below: note, side, cls: 'key-row' });
  if (editing) {
    const failed = ks?.kind === 'failed' || ks?.kind === 'invalid';
    const message = failed
      ? `<span class="form-status bad">${esc(ks.message)}${
          ks.detail ? ` <button class="link-btn" data-a="key-details:${id}">${esc(t('common.errorDetails'))}</button>` : ''
        }</span>`
      : '';
    const cancel = saved || keyEditing.has(id) ? `<button class="btn secondary" data-a="key-cancel:${id}">${esc(t('common.cancel'))}</button>` : '';
    // Dictation that can't work yet switches to this provider in the same step, unless the box is cleared.
    const offer = keyOffer(id)
      ? `<label class="check-row key-also"><input type="checkbox" data-also="${id}" ${keyAlso[id] !== false ? 'checked' : ''} /><span>${esc(
          t('settings.keys.alsoUse', { provider: name })
        )}</span></label><span class="field-help">${esc(t('settings.keys.alsoUseHelp', { model: defaultModel('transcription', id) }))}</span>`
      : '';
    html += `<div class="form key-form" data-form="key-${id}"><label>${esc(t('settings.keys.keyFor', { provider: name }))}<input type="password" data-field="key.${id}" autocomplete="off" spellcheck="false" placeholder="${esc(
      t('settings.provider.keyPlaceholder')
    )}" ${failed ? 'aria-invalid="true"' : ''} /></label>${offer}<div class="form-actions">${message}${cancel}<button class="btn ${primary ? 'primary' : 'secondary'}" data-a="key-save:${id}" ${
      ks?.kind === 'saving' ? 'disabled' : ''
    }>${esc(t('common.save'))}</button></div></div>`;
  }
  // A feature that kept another key for this provider from before keys were shared, or whose key an older Voice
  // removed: it keeps doing that until the user switches it to the key above.
  for (const target of users.filter((target) => !followsSharedKey(target))) {
    const own = state.config[target].ownKey;
    html += row({
      lead: `<span class="lead warn top">${icons.info}</span>`,
      title: t(own ? 'settings.keys.ownKey' : 'settings.keys.notUsing', { feature: t(FEATURES[target].title), provider: name }),
      desc: t(own ? 'settings.keys.ownKeyHelp' : 'settings.keys.notUsingHelp'),
      side: saved ? `<div class="side"><button class="btn sm secondary" data-a="remove-key:${target}">${esc(t('settings.keys.useThis'))}</button></div>` : '',
      cls: 'key-own'
    });
  }
  return html;
}

// A feature on the API keys page: its provider and model, whether it works, and the way to its page.
function featureRow(target) {
  const c = state.config[target];
  const [tone, text] = FEATURE_STATES[featureState(target)] || FEATURE_STATES.ready;
  const provider = providerLabel(c.provider, target);
  const model = c.provider === 'orukeet' ? '' : c.model;
  const fix = keyFix(target);
  const html = row({
    title: t(FEATURES[target].title),
    value: model ? `${provider} · ${model}` : provider,
    side: status(tone, t(text)),
    action: `go:${FEATURES[target].page}`
  });
  if (!fix) return html;
  return `${html}<div class="card-actions"><button class="btn sm secondary" data-a="key-use:${target}:${fix}">${esc(
    t('settings.keys.use', { provider: providerLabel(fix) })
  )}</button><span class="card-actions-note">${esc(t('settings.keys.useHelp', { provider: providerLabel(fix), model: defaultModel(target, fix) }))}</span></div>`;
}

// The reasons whose error text Error details shows.
const SPEAKER_DETAILS = new Set(['runtimeFailed', 'modelDamaged']);

// The Speaker labels page shows the speaker diarization of Meeting transcription, with a way there: the meeting model
// decides whether speakers come built in.
function speakersPage() {
  const m = state.config.meetings;
  const model = m.provider === 'orukeet' ? '' : m.model;
  return {
    title: t('settings.meetings.speakers'),
    sections: [
      section(
        'transcription',
        groupTitle('') +
          card(
            row({
              title: t('settings.meetingTranscription.title'),
              desc: t('settings.diarization.linkHelp'),
              value: [providerLabel(m.provider, 'meetings'), model].filter(Boolean).join(' · '),
              action: 'go:meetingTranscription'
            })
          )
      ),
      ...diarizationSections()
    ]
  };
}

function storagePage() {
  const s = state.storage;
  const folderRow = row({
    title: t('settings.storage.folder'),
    descHtml: `<span class="mono selectable">${esc(s.folder)}</span>`,
    below: `<div class="desc">${esc(t('settings.storage.usage', { size: bytes(s.usedBytes), free: bytes(s.freeBytes) }))}</div>`,
    // Voice 0.1 keeps meetings in its data folder, so there is no Browse here (API.md, settings_choose_folder).
    side: `<div class="side"><button class="btn sm secondary" data-a="open:recordings">${esc(t('common.openFolder'))}</button></div>`
  });
  const sections = [section('local', groupTitle(t('settings.storage.local')) + card(folderRow) + (feature('screen') ? paragraph(t('settings.storage.disk')) : ''))];
  if (feature('sync')) sections.push(...syncSections());
  else if (state.config.storage.sync?.enabled) sections.push(section('sync', groupTitle(t('settings.sync.inBucket')) + syncUnavailableCard()));
  return { title: t('settings.meetings.storage'), sections };
}

// The sync store didn't open (locked, damaged, or from a newer Voice) while the switch is on: nothing uploads and
// retention keeps every meeting's media. The switch stays here, because turning it off is the way to let that media go
// (API.md, sync.available).
function syncUnavailableCard() {
  const error = state.sync?.lastError;
  const details = error?.message ? ` <button class="link-btn" data-a="sync-details:unavailable">${esc(t('common.errorDetails'))}</button>` : '';
  return card(
    row({ title: t('settings.sync.title'), toggle: true, action: 'toggle:storage.sync.enabled', cls: 'sync-switch' }) +
      `<div class="sync-status">${status('bad', t('settings.sync.unavailable'))}<p class="sync-note">${esc(t('settings.sync.unavailableHeld'))}${details}</p></div>`
  );
}

// ---------- bucket sync ----------

// Settings > Storage, in your bucket: the switch and what the bucket is doing, the connection, what leaves this
// computer, the encryption key, and how long the bucket keeps media. Five sections, so a new waiting count redraws
// only the first card and never the form someone is typing in. The engine refuses to turn sync on until the current
// fields and secret passed Test connection. When one of them changes while sync is on, uploads pause until a test
// passes again, and the switch and retention's hold stay as they were (API.md).
function syncSections() {
  const check = `<span class="lead">${icons.check}</span>`;
  return [
    section('sync', groupTitle(t('settings.sync.inBucket')) + syncSwitchCard()),
    section('sync-connection', groupTitle('') + syncConnectionCard()),
    section('sync-privacy', groupTitle('') + card(row({ title: t('settings.sync.encrypted'), lead: check }) + row({ title: t('settings.sync.videoAfter'), lead: check }))),
    section('sync-key', groupTitle('') + syncKeyCard()),
    section('sync-bucket', groupTitle('') + syncBucketCard())
  ];
}

// The switch turns on only for the fields on screen. While one of them shows a value the app refused, sync would start
// with the saved value instead, so it waits; turning sync off never does.
function syncSwitchCard() {
  const sync = state.config.storage.sync;
  const refused = !sync.enabled && syncRefused.size > 0;
  const waits = (!sync.tested && !sync.enabled) || refused;
  const desc = refused
    ? t('settings.sync.refused')
    : waits
      ? t('settings.sync.needsTest')
      : sync.enabled
        ? t('settings.sync.help')
        : `${t('settings.sync.help')} ${t('settings.sync.backfill')}`;
  const lines = syncStatus();
  return card(
    row({ title: t('settings.sync.title'), desc, toggle: sync.enabled, action: 'toggle:storage.sync.enabled', disabled: waits, cls: 'sync-switch' }) +
      (lines ? `<div class="sync-status">${lines}</div>` : '')
  );
}

// What the bucket is doing, while sync is on, and what never reached it in any state. While uploads can't go, the count
// of files still waiting shows too: those are what the 10 GB floor could cost.
function syncStatus() {
  const s = state.sync;
  if (!s) return '';
  const note = (html, cls = '') => `<p class="sync-note ${cls}">${html}</p>`;
  const details = (which) => ` <button class="link-btn" data-a="sync-details:${which}">${esc(t('common.errorDetails'))}</button>`;
  const waiting = () => (s.waiting > 0 ? note(esc(t('settings.sync.waiting', { count: s.waiting })), 'quiet') : '');
  const parts = [];
  if (state.config.storage.sync.enabled) {
    switch (s.state) {
      case 'idle':
        parts.push(status('ok', t('settings.sync.upToDate')));
        if (s.lastUpload) parts.push(note(esc(t('settings.sync.lastUpload', { time: dateTime(s.lastUpload) })), 'quiet'));
        break;
      case 'uploading':
        parts.push(status('busy', t('settings.sync.waiting', { count: s.waiting })));
        break;
      case 'live':
        parts.push(status('busy', t('settings.sync.live')), note(esc(t('settings.sync.waiting', { count: s.waiting })), 'quiet'));
        break;
      case 'retrying':
        parts.push(status('busy', t('settings.sync.retrying')), waiting());
        if (s.oldestWaiting) parts.push(note(esc(t('settings.sync.waitingSince', { time: dateTime(s.oldestWaiting) })) + (s.lastError?.message ? details('last') : ''), 'quiet'));
        parts.push(note(esc(t('settings.sync.keptLocal'))));
        break;
      case 'failing': {
        // "The test failed." would say the wrong thing about an upload, so `failed` gets Error details only.
        const reason = s.lastError?.code !== 'failed' && SYNC_ERRORS[s.lastError?.code];
        parts.push(status('bad', t('settings.sync.stopped')));
        if (reason || s.lastError?.message) parts.push(note((reason ? esc(t(reason)) : '') + (s.lastError?.message ? details('last') : '')));
        parts.push(waiting(), note(esc(t('settings.sync.keptLocal'))));
        break;
      }
      case 'unlocking':
        // Only a Mac reports this: it waits for the keychain dialog.
        parts.push(status('busy', t('settings.sync.unlocking')), waiting());
        break;
      case 'key':
        // macOS refused the keychain item: the key is fine, so the way out is to allow Voice, not to enter the key.
        if (s.lastError?.code === 'key_denied') {
          parts.push(
            status('bad', t('settings.sync.keyDenied')),
            `<button class="btn sm secondary" data-a="sync-key-retry">${esc(t('common.tryAgain'))}</button>`,
            note(details('last').trim()),
            waiting(),
            note(esc(t('settings.sync.keptLocal')))
          );
          break;
        }
        parts.push(status('bad', t('settings.sync.keyUnreadable')), `<button class="btn sm secondary" data-a="sync-key-use">${esc(t('settings.sync.keyUse'))}</button>`);
        break;
      case 'paused':
        parts.push(status('bad', t('settings.sync.paused')), waiting(), note(esc(t('settings.sync.keptLocal'))));
        break;
    }
  }
  if (s.lost > 0) parts.push(note(`${icons.warning}<span>${esc(t('settings.sync.lostLocal', { count: s.lost }))}</span>`, 'warn'));
  return parts.join('');
}

// The fields save on blur through settings_set. The secret never does: it goes to settings_sync_save_secret and
// then shows as Key saved, like a provider's API key. A field whose value the app refused is marked, and Test connection
// waits until a value saves there: the test would run with the saved value, not the one on screen.
function syncConnectionCard() {
  const sync = state.config.storage.sync;
  const service = formValue('storage', 'sync.service') || 'upcloud';
  const field = (name, label, placeholder = '', extra = '') =>
    `<label>${esc(t(label))}<input type="text" data-field="storage.sync.${name}" spellcheck="false" autocomplete="off" ${extra} ${
      placeholder ? `placeholder="${esc(placeholder)}"` : ''
    } ${syncRefused.has(`sync.${name}`) ? 'aria-invalid="true"' : ''} /></label>`;
  const services = [
    ['upcloud', 'UpCloud Managed Object Storage'],
    ['r2', 'Cloudflare R2'],
    ['other', t('settings.sync.other')]
  ];
  const secret =
    sync.secretSaved && !syncReplacing
      ? `<div class="field"><span>${esc(t('settings.sync.secretKey'))}</span><div class="key-saved"><span>${icons.check}${esc(t('settings.provider.keySaved'))}</span>
          <button class="btn sm secondary" data-a="sync-secret-replace">${esc(t('common.replace'))}</button>
          <button class="btn sm secondary danger" data-a="sync-secret-remove">${esc(t('common.remove'))}</button></div></div>`
      : `<label>${esc(t('settings.sync.secretKey'))}<input type="password" data-field="storage.sync.secret" autocomplete="off" spellcheck="false" /></label>`;
  const test = currentSyncTest();
  const statusHtml =
    test?.kind === 'testing'
      ? `<span class="form-status grow">${esc(t('settings.sync.testing'))}</span>`
      : test?.kind === 'ok'
        ? `<span class="form-status grow ok">${icons.check}<span>${esc(t('settings.sync.testOk'))}</span></span>`
        : test?.kind === 'failed'
          ? `<span class="form-status grow bad"><span>${esc(t(SYNC_ERRORS[test.code] || 'settings.sync.error.failed'))}${
              test.message ? ` <button class="link-btn" data-a="sync-details:test">${esc(t('common.errorDetails'))}</button>` : ''
            }</span></span>`
          : syncRefused.size
            ? `<span class="form-status grow bad"><span>${esc(t('settings.sync.refused'))}</span></span>`
            : '<span class="form-status grow"></span>';
  const otherKeys = test?.kind === 'ok' && test.otherKeys > 0 ? `<span class="field-help">${esc(t('settings.sync.otherKeys'))}</span>` : '';
  return card(`<div class="form" data-form="sync">
    <label>${esc(t('settings.sync.service'))}<select data-field="storage.sync.service">${services.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select></label>
    ${field('endpoint', 'settings.sync.endpoint', SYNC_ENDPOINTS[service], 'inputmode="url"')}${field('region', 'settings.sync.region', service === 'r2' ? 'auto' : '')}
    ${field('bucket', 'settings.sync.bucket')}${field('prefix', 'settings.sync.prefix')}${field('accessKeyId', 'settings.sync.accessKey')}
    ${secret}${otherKeys}
    <div class="form-actions">${statusHtml}<button class="btn primary" data-a="sync-test" ${test?.kind === 'testing' || !sync.secretSaved || syncRefused.size ? 'disabled' : ''}>${esc(
      t('settings.sync.test')
    )}</button></div></div>`);
}

// A test result counts only for the fields and the secret it ran with. Those are the saved fields, so none shows while
// a field holds a value the app refused.
const syncConnectionKey = () => JSON.stringify([...SYNC_FIELDS.map((name) => state.config.storage.sync[name] ?? ''), secretVersion]);
const currentSyncTest = () => (syncTest && !syncRefused.size && syncTest.for === syncConnectionKey() ? syncTest : null);

function syncKeyCard() {
  const s = state.sync || {};
  const key = s.key || {};
  const saved = key.exported
    ? `<div class="desc">${esc(t('settings.sync.keySaved', { id: key.id || '–' }))}</div>`
    : `<div class="desc key-note">${esc(t('settings.sync.keyNotSaved'))}</div>`;
  // A bucket with meetings under another key: on a new computer, that is the key to bring over.
  const other = s.otherKeys > 0 ? `<div class="desc">${esc(t('settings.sync.otherKeys'))}</div>` : '';
  return card(
    row({ title: t('settings.sync.recovery'), desc: t('settings.sync.recoveryHelp'), below: saved + other }) +
      `<div class="card-actions"><button class="btn sm ${key.exported ? 'secondary' : 'primary'}" data-a="sync-key-show" ${s.state === 'key' || s.state === 'unlocking' ? 'disabled' : ''}>${esc(
        t('settings.sync.keyShow')
      )}</button><button class="btn sm secondary" data-a="sync-key-use">${esc(t('settings.sync.keyUse'))}</button></div>`
  );
}

function syncBucketCard() {
  const sync = state.config.storage.sync;
  const retention = row({
    title: t('settings.sync.retention'),
    desc: t('settings.sync.retentionHelp'),
    side: segmented('storage.sync.retention', SYNC_RETENTION, sync.retention || 'keep', t('settings.sync.retention'))
  });
  return card(retention + cacheRow(sync) + pullRow(state.sync) + restoreRow(state.sync?.restore || {}));
}

// Media fetched back from the bucket, for a meeting from another computer or a link: how much this computer keeps of
// it, and how much it uses now. Meetings kept on this computer in Rukoo don't count.
function cacheRow(sync) {
  return row({
    title: t('settings.sync.cache'),
    desc: t('settings.sync.cacheHelp', { size: bytes(state.storage.cacheBytes ?? 0) }),
    side: segmented('storage.sync.cache', SYNC_CACHE, sync.cache || 'gb5', t('settings.sync.cache'))
  });
}

// Meetings from the user's other computers: they come by themselves once they finished.
function pullRow(s) {
  if (!s || s.state === 'off' || !s.pull) return '';
  const p = s.pull;
  const failed = p.error && !p.running;
  const line = p.running
    ? t('settings.sync.pullRunning')
    : failed
      ? t('settings.sync.pullFailed')
      : p.at
        ? t('settings.sync.pullAt', { time: dateTime(p.at) })
        : '';
  const details = failed ? ` <button class="link-btn" data-a="sync-details:pull">${esc(t('common.errorDetails'))}</button>` : '';
  // As a restore that stopped says it.
  const below = !line ? '' : failed ? `<div class="desc field-error">${esc(line)}${details}</div>` : `<p class="sync-note quiet">${esc(line)}</p>`;
  return row({ title: t('settings.sync.pull'), desc: t('settings.sync.pullHelp'), below });
}

// Meetings in the bucket that aren't on this computer, and the restore once it started.
function restoreRow(r) {
  const details = r.error ? ` <button class="link-btn" data-a="sync-details:restore">${esc(t('common.errorDetails'))}</button>` : '';
  if (r.state === 'restoring') {
    const percent = r.total ? (100 * r.done) / r.total : 0;
    return row({
      title: t('settings.sync.restoring', { done: r.done ?? 0, total: r.total ?? 0 }),
      below: `<div class="progress" role="progressbar" aria-valuenow="${Math.round(percent)}" aria-valuemin="0" aria-valuemax="100"><span style="--p:${percent}"></span></div>`
    });
  }
  const failed = r.state === 'failed' ? `<div class="desc field-error">${esc(t('settings.sync.restoreFailed'))}${details}</div>` : '';
  if (r.available > 0) {
    return row({
      title: t('settings.sync.restoreAvailable', { count: r.available }),
      desc: t('settings.sync.restoreHelp'),
      below: failed,
      side: `<button class="btn sm primary" data-a="sync-restore">${esc(t('settings.sync.restore'))}</button>`
    });
  }
  if (r.state === 'failed') return row({ lead: `<span class="lead warn">${icons.warning}</span>`, title: t('settings.sync.restoreFailed'), descHtml: details.trim() });
  if (r.state === 'done') return row({ lead: `<span class="lead ok">${icons.check}</span>`, title: t('settings.sync.restored') });
  return '';
}

function rukooPage() {
  const r = state.rukoo;
  const help = {
    connected: r.clientVersion ? t('settings.rukoo.version', { version: r.clientVersion, protocol: r.protocol }) : '',
    notRunning: t('settings.rukoo.notRunningHelp'),
    rukooOutdated: t('settings.rukoo.rukooOutdatedHelp'),
    voiceOutdated: t('settings.rukoo.voiceOutdatedHelp'),
    refused: t('settings.rukoo.refusedHelp')
  }[r.state];
  const connection = card(
    row({ title: t('settings.status.rukoo'), desc: help, side: rukooStatus() }) +
      row({ title: t('settings.rukoo.address'), side: `<span class="tail mono selectable">${esc(r.port ? `127.0.0.1:${r.port}` : '–')}</span>` }) +
      row({
        title: t('settings.rukoo.file'),
        descHtml: `<span class="mono selectable">${esc(r.discoveryPath)}</span>`,
        side: `<button class="btn sm secondary" data-a="open:bridge">${esc(t('common.openFolder'))}</button>`
      }) +
      (r.state === 'connected' ? row({ title: t('settings.rukoo.behind'), side: `<span class="tail">${esc(String(r.behind ?? 0))}</span>` }) : '')
  );
  const token = card(
    row({
      title: t('settings.rukoo.token'),
      desc: tokenDone ? t('settings.rukoo.newTokenDone') : t('settings.rukoo.newTokenHelp'),
      side: `<button class="btn sm secondary" data-a="new-token">${esc(t('settings.rukoo.newToken'))}</button>`
    })
  );
  return {
    title: t('settings.status.rukoo'),
    sections: [
      section('connection', groupTitle(t('settings.rukoo.connection')) + connection + paragraph(t('settings.rukoo.about'))),
      section('token', groupTitle('') + token)
    ]
  };
}

function importPage() {
  const o = state.ownkey;
  const report = o.report;
  const modelList = o.models.length ? list(o.models.map((m) => `${m.name} (${bytes(m.sizeBytes)})`)) : t('settings.import.noModels');
  const found = card(
    row({
      title: t('settings.import.config'),
      descHtml: o.configFound ? tHtml('settings.import.found', { path: `<span class="mono selectable">${esc(o.configPath)}</span>` }) : esc(t('settings.import.notFound'))
    }) +
      row({ title: t('settings.import.last'), side: `<span class="tail">${esc(o.lastImport ? dateTime(o.lastImport) : t('settings.import.never'))}</span>` }) +
      row({ title: t('settings.import.models'), desc: `${modelList}. ${o.models.length ? t('settings.import.modelsHelp') : ''}`.trim() })
  );
  const sections = [section('found', groupTitle('') + found)];
  if (report) {
    const area = (title, value, extra) =>
      row({ title, descHtml: value ? esc(value) + (extra ? `<br>${esc(extra)}` : '') : esc(t('settings.import.notSet')) });
    const providerLine = (p, target) => (p ? [providerLabel(p.provider, target), p.model].filter(Boolean).join(' · ') : '');
    const keyLine = (p) => (p?.keyImported ? t('settings.import.keyImported', { provider: providerLabel(p.provider) }) : '');
    const rows =
      area(t('settings.import.keys'), report.hotkeys && t('settings.import.keysValue', { key: keyName(report.hotkeys.dictation), rewriteKey: keyName(report.hotkeys.rewrite) })) +
      area(t('settings.dictation.transcription'), providerLine(report.transcription, 'transcription'), keyLine(report.transcription)) +
      area(t('settings.dictation.rewriting'), providerLine(report.rewriting, 'rewriting'), keyLine(report.rewriting)) +
      area(
        t('settings.dictation.dictionary'),
        report.dictionary &&
          `${t('settings.dictionary.words', { count: report.dictionary.words })} · ${t('settings.dictionary.corrections', { count: report.dictionary.corrections })}`
      ) +
      area(
        t('settings.dictation.fillers'),
        report.fillers && (report.fillers.enabled ? t('settings.import.fillersOn', { languages: list(report.fillers.languages.map(languageName)) }) : t('common.off'))
      ) +
      area(
        t('settings.groups.meetings'),
        report.meetings && `${providerLabel(report.meetings.provider, 'meetings')} · ${t('settings.import.retention', { retention: labelOf(RETENTION, report.meetings.retention) })}`,
        report.meetings && report.meetings.provider !== 'orukeet' ? t(report.meetings.consent ? 'settings.import.consentKept' : 'settings.import.consentAsk') : ''
      );
    sections.push(section('report', groupTitle(t('settings.import.tookOver')) + card(rows)));
    if (report.skipped?.includes('summaries')) {
      sections.push(
        section('skipped', groupTitle(t('settings.about.notImported')) + card(row({ title: t('settings.import.summaries'), desc: t('settings.import.summariesWhy') })))
      );
    }
  }
  const failed = importStatus?.kind === 'failed' ? `<span class="field-error">${esc(t('settings.import.failed', { error: importStatus.message }))}</span>` : '';
  const action = `<div class="page-actions"><p>${esc(state.devMode ? t('settings.import.dev') : t('settings.import.readOnly'))}${failed ? `<br>${failed}` : ''}</p>
    <button class="btn primary" data-a="import" ${state.devMode || !o.configFound || importStatus?.kind === 'running' ? 'disabled' : ''}>${esc(
      t(o.lastImport ? 'settings.import.again' : 'settings.import.run')
    )}</button></div>`;
  sections.push(section('action', action));
  return { title: t('settings.about.import'), sections };
}

const PAGE_BUILDERS = {
  main: mainPage,
  keys: keysPage,
  transcription: transcriptionPage,
  dictionary: dictionaryPage,
  fillers: fillersPage,
  rewriting: rewritingPage,
  meetingTranscription: meetingTranscriptionPage,
  speakers: speakersPage,
  storage: storagePage,
  rukoo: rukooPage,
  import: importPage
};

// ---------- rendering ----------

// A redraw between a button's mousedown and its click puts a new button in its place, and Chromium drops the click.
// It happens when a field saves because the press took the focus from it: the bucket name fixed after a failed Test
// connection, then Test clicked, would only clear the old result. While a button is pressed, redraws wait until its
// click has gone out.
let pressing = false;
let redrawAfterPress = null;
document.addEventListener('pointerdown', (e) => (pressing = Boolean(e.target.closest?.('button, [data-a]'))), true);
function pressDone() {
  if (!pressing) return;
  pressing = false;
  if (!redrawAfterPress) return;
  const wanted = redrawAfterPress;
  redrawAfterPress = null;
  // A task later, so after the click this press makes.
  setTimeout(() => render(wanted));
}
document.addEventListener('pointerup', pressDone, true);
document.addEventListener('pointercancel', pressDone, true);
window.addEventListener('blur', pressDone);

// Builds the current page. A full render replaces everything; an update replaces only the sections whose markup
// changed, so a download's progress doesn't reset the form next to it. Typed text isn't part of the markup: it
// lives in drafts and fill() puts it back, so it survives any re-render.
function render({ full = false } = {}) {
  if (!state) return;
  if (pressing) {
    redrawAfterPress = { full: full || Boolean(redrawAfterPress?.full) };
    return;
  }
  const view = PAGE_BUILDERS[current()]();
  const top = current() === 'main';
  if (full || !page.querySelector('.page-inner') || page.dataset.view !== current()) {
    page.dataset.view = current();
    page.innerHTML = `<div class="page-bar ${top ? 'top' : ''}">${
      top ? '' : `<button class="icon-btn" data-a="back" title="${esc(t('common.back'))}" aria-label="${esc(t('common.back'))}">${icons.back}</button>`
    }<h1>${esc(view.title)}</h1></div><div class="page-scroll"><div class="page-inner">${view.sections
      .map((s) => `<section data-section="${s.id}">${s.html}</section>`)
      .join('')}</div></div>`;
    rendered = new Map(view.sections.map((s) => [s.id, s.html]));
    fill(page);
    return;
  }
  page.querySelector('.page-bar h1').textContent = view.title;
  const inner = page.querySelector('.page-inner');
  const ids = view.sections.map((s) => s.id);
  // A section that appears or disappears, such as the Orukeet card, rebuilds the list in order.
  if (ids.join() !== [...rendered.keys()].join()) {
    const keep = captureFocus();
    inner.innerHTML = view.sections.map((s) => `<section data-section="${s.id}">${s.html}</section>`).join('');
    rendered = new Map(view.sections.map((s) => [s.id, s.html]));
    fill(inner);
    restoreFocus(keep);
    return;
  }
  for (const s of view.sections) {
    if (rendered.get(s.id) === s.html) continue;
    const node = inner.querySelector(`[data-section="${s.id}"]`);
    const keep = node.contains(document.activeElement) ? captureFocus() : null;
    node.innerHTML = s.html;
    rendered.set(s.id, s.html);
    fill(node);
    if (keep) restoreFocus(keep);
  }
}

function captureFocus() {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const selector = el.dataset.field ? `[data-field="${el.dataset.field}"]` : el.dataset.a ? `[data-a="${el.dataset.a}"]` : null;
  if (!selector) return null;
  let selection = null;
  try {
    selection = el.selectionStart != null ? [el.selectionStart, el.selectionEnd] : null;
  } catch {
    selection = null;
  }
  return { selector, selection };
}

function restoreFocus(keep) {
  if (!keep) return;
  const el = page.querySelector(keep.selector);
  if (!el) return;
  el.focus({ preventScroll: true });
  if (keep.selection) {
    try {
      el.setSelectionRange(...keep.selection);
    } catch {
      // number inputs have no selection
    }
  }
}

// The value a form field shows: the user's draft while they edit, otherwise the app's value.
function formValue(form, name) {
  const draft = drafts[form]?.[name];
  if (draft !== undefined) return draft;
  if (PROVIDER_FORMS.includes(form)) {
    if (name === 'apiKey') return '';
    return state.config[form][name] ?? '';
  }
  if (form === 'diarization') return savedDiarization(name);
  if (form === 'dict') return '';
  return getPath(state.config, `${form}.${name}`) ?? '';
}

function fill(root) {
  for (const el of root.querySelectorAll('[data-field]')) {
    const [form, ...rest] = el.dataset.field.split('.');
    const name = rest.join('.');
    if (el.type === 'checkbox') continue;
    const value = formValue(form, name);
    if (el.value !== String(value)) el.value = String(value);
  }
}

// ---------- changing values ----------

// Saves one value, showing it at once and rolling it back when the app refuses it. Resolves to whether it saved.
async function setValue(key, value) {
  const before = getPath(state.config, key);
  setPath(state.config, key, value);
  render();
  try {
    await invoke('settings_set', { key, value });
    return true;
  } catch (error) {
    setPath(state.config, key, before);
    render();
    const message =
      error?.code === 'same_key'
        ? t('settings.rewriting.sameKey')
        : error?.code === 'needs_test'
          ? t('settings.sync.needsTest')
          : error?.code === 'invalid_value' && key === 'storage.sync.endpoint'
            ? t('settings.sync.error.endpoint')
            : t('settings.errors.failed');
    await showError(message, error?.message);
    return false;
  }
}

async function choose({ title, options, current: value, note }) {
  return dialog({
    title,
    body: `${note ? `<p class="note">${esc(note)}</p>` : ''}<div class="choices" role="radiogroup">${options
      .map(
        (o, i) =>
          `<button class="radio-row" role="radio" aria-checked="${o.value === value}" data-i="${i}" ${o.disabled ? 'disabled' : ''}><span class="radio ${
            o.value === value ? 'on' : ''
          }"></span><span class="rt"><span class="rl">${esc(o.label)}</span>${o.hint ? `<span class="rh">${esc(o.hint)}</span>` : ''}</span></button>`
      )
      .join('')}</div>`,
    buttons: [{ label: t('common.cancel'), value: null }],
    onRender(body, done) {
      body.querySelectorAll('.radio-row').forEach((b) => b.addEventListener('click', () => done(options[Number(b.dataset.i)].value)));
      (body.querySelector('.radio.on')?.parentElement || body.querySelector('.radio-row:not(:disabled)'))?.focus();
    }
  });
}

// A key list greys out the keys another Voice key already uses, instead of Ownkey's silent switch to Off, and says
// which keys the running Ownkey answers too.
async function keyChoice(role) {
  const c = state.config;
  const taken = Object.fromEntries(
    Object.keys(KEY_ROLES)
      .filter((other) => other !== role)
      .map((other) => [getPath(c, other), KEY_ROLES[other]])
      .filter(([key]) => key && key !== 'off')
  );
  const ownkeyKeys = state.ownkey.running ? state.ownkey.keys : [];
  const current = getPath(c, role);
  const offered = hotkeyList();
  const listed = KEY_ORDER.filter((key) => offered.includes(key) || key === current);
  const keys = role === 'dictation.hotkey' ? listed : ['off', ...listed];
  const options = keys.map((key) => ({
    value: key,
    label: keyName(key),
    disabled: Boolean(taken[key]),
    hint: taken[key] ? t(taken[key]) : ownkeyKeys.includes(key) ? t('settings.keys.ownkey') : ''
  }));
  const value = await choose({ title: t(KEY_TITLES[role]), options, current, note: state.devMode && !macos() ? t('settings.keys.dev') : '' });
  if (value != null && value !== current) setValue(role, value);
}

async function pairChoice(key, title, pairs) {
  const value = await choose({ title, options: pairs.map(([v, label]) => ({ value: v, label: t(label) })), current: getPath(state.config, key) });
  if (value != null && value !== getPath(state.config, key)) setValue(key, value);
}

const CHOICES = {
  'dictation.hotkey': () => keyChoice('dictation.hotkey'),
  'dictation.rewriteHotkey': () => keyChoice('dictation.rewriteHotkey'),
  'meetings.stopKey': () => keyChoice('meetings.stopKey'),
  'ui.pillEdge': () => pairChoice('ui.pillEdge', t('settings.pill.edge'), EDGES),
  'meetings.retention': () => pairChoice('meetings.retention', t('settings.meetings.retention'), RETENTION),
  'rewriting.tone': () => pairChoice('rewriting.tone', t('settings.rewriting.tone'), TONES),
  'ui.theme': () => pairChoice('ui.theme', t('settings.general.theme'), THEMES),
  'ui.language': async () => {
    const options = [{ value: 'system', label: t('common.system') }, ...UI_LANGUAGES.map(([value, label]) => ({ value, label }))];
    const value = await choose({ title: t('settings.general.language'), options, current: state.config.ui.language });
    if (value != null && value !== state.config.ui.language) setValue('ui.language', value);
  }
};

function draft(form) {
  return (drafts[form] ??= {});
}

function providerChanged(target, provider) {
  const d = draft(target);
  d.provider = provider;
  d.apiKey = '';
  d.replacingKey = false;
  d.endpoint = provider === 'orukeet' ? '' : presetEndpoints(target, provider)[0] || '';
  d.model = provider === 'orukeet' ? ORUKEET_MODEL : defaultModel(target, provider);
  delete modelLists[target];
  delete formStatus[target];
  render();
}

function validateProvider(target, values) {
  if (values.provider === 'orukeet') return null;
  if (values.endpoint && values.model) return null;
  return { rewriting: 'settings.provider.needRewrite', meetings: 'settings.provider.needMeeting' }[target] || 'settings.provider.needAudio';
}

async function saveProvider(target) {
  const saved = state.config[target];
  const d = drafts[target] || {};
  const provider = formValue(target, 'provider');
  const local = provider === 'orukeet';
  const values = {
    target,
    provider,
    endpoint: local ? '' : String(formValue(target, 'endpoint')).trim(),
    model: local ? ORUKEET_MODEL : String(formValue(target, 'model')).trim()
  };
  const problem = validateProvider(target, values);
  if (problem) {
    formStatus[target] = { kind: 'invalid', message: t(problem) };
    render();
    return;
  }
  // null keeps the saved key, "" saves none, text replaces it. The app never keeps a key across providers.
  const typed = String(d.apiKey || '').trim();
  const sameServer = provider === saved.provider && serverOf(values.endpoint) === serverOf(saved.endpoint);
  // A provider's own host gets its key from API keys: null. Any other server's key is the form's, kept only for the same
  // provider at the same server.
  values.apiKey = local ? '' : sharedKeyApplies(provider, values.endpoint) ? null : typed ? typed : saved.keySaved && sameServer ? null : '';
  if (target === 'transcription') values.language = local ? 'auto' : formValue('transcription', 'language') || 'auto';
  if (target === 'meetings') values.consent = consentNeeded(provider, values.endpoint) ? consentValue(provider, values.endpoint, values.model) : false;
  formStatus[target] = { kind: local ? 'loading' : 'saving', message: t(local ? 'settings.provider.loadingOrukeet' : 'settings.provider.saving') };
  render();
  try {
    await invoke('settings_save_provider', { save: values });
    delete drafts[target];
    formStatus[target] = { kind: 'saved', message: t('settings.provider.saved') };
  } catch (error) {
    formStatus[target] = { kind: 'failed', message: t('settings.provider.failed'), detail: error?.message || String(error) };
  }
  render();
}

// Saves a provider's key from the API keys page. It goes to the app once and never comes back; the field empties.
async function saveKey(id) {
  const key = String(drafts.key?.[id] || '').trim();
  if (!key) {
    keyStatus[id] = { kind: 'invalid', message: t('settings.keys.empty') };
    render();
    return focusField(`key.${id}`);
  }
  // Read before the save changes the state: whether dictation switches to this provider in the same step.
  const alsoDictation = keyOffer(id) && keyAlso[id] !== false;
  const following = featuresOn(id).filter(followsSharedKey);
  keyStatus[id] = { kind: 'saving' };
  render();
  try {
    await invoke('settings_save_key', { provider: id, key });
    if (drafts.key && String(drafts.key[id] || '').trim() === key) delete drafts.key[id];
    keyEditing.delete(id);
    delete keyAlso[id];
    keyStatus[id] = { kind: 'saved' };
    // The app's state says so too; this shows it at once. A feature with its own key keeps it.
    state.config.apiKeys[id] = { saved: true };
    for (const target of following) state.config[target].keySaved = true;
  } catch (error) {
    keyStatus[id] = { kind: 'failed', message: t('settings.provider.failed'), detail: error?.message || String(error) };
    return render();
  }
  render();
  // The state may have moved on while the key saved, such as Orukeet's download finishing: switch only while dictation
  // still can't work.
  if (alsoDictation && dictationCanTakeKey()) await useProvider('transcription', id);
}

// Removes a provider's key for every feature that uses it. While a feature uses it, Voice asks first.
async function removeKey(id) {
  // Only the features that send this key lose it; one with its own key keeps that, and the dialog says so.
  const users = featuresOn(id).filter((target) => followsSharedKey(target) && state.config[target].keySaved);
  const keeping = featuresOn(id).filter((target) => state.config[target].ownKey);
  if (users.length) {
    const ok = await dialog({
      title: t('settings.keys.removeTitle', { provider: providerLabel(id) }),
      body: `<p>${esc(t('settings.keys.removeBody', { features: featureNames(users) }))}${
        keeping.length ? ` ${esc(t('settings.keys.removeKeeps', { features: featureNames(keeping) }))}` : ''
      }</p>`,
      buttons: [
        { label: t('common.cancel'), value: false },
        { label: t('common.remove'), value: true, primary: true, danger: true }
      ]
    });
    if (!ok) return;
  }
  try {
    await invoke('settings_remove_key', { target: id });
    delete keyStatus[id];
    state.config.apiKeys[id] = { saved: false };
    for (const target of users) state.config[target].keySaved = false;
    render();
  } catch (error) {
    await showError(t('settings.errors.failed'), error?.message);
  }
}

// The one-click fix on the API keys page: a feature that doesn't work switches to a provider with a saved key and the
// model Voice ships for it. Meeting audio still goes nowhere without consent (decision 10): the disclosure comes
// first, and its button is the agreement.
async function useProvider(target, provider, button) {
  const kind = target === 'rewriting' ? 'rewrite' : 'audio';
  const endpoint = state.providers[kind].find((p) => p.id === provider)?.endpoints?.[0] || '';
  const model = defaultModel(target, provider);
  const save = { target, provider, endpoint, model, apiKey: null };
  if (target === 'transcription') save.language = state.config.transcription.language || 'auto';
  if (target === 'meetings') {
    if (consentNeeded(provider, endpoint)) {
      const name = providerLabel(provider, 'meetings');
      const host = hostOf(endpoint);
      const stream = consentMode(provider, model) === 'stream';
      const agreed = await dialog({
        title: t('settings.consent.title', { provider: name }),
        body: `<div class="consent in-dialog">${consentFacts(provider, endpoint, model)}</div>`,
        buttons: [
          { label: t('common.cancel'), value: false },
          { label: t(stream ? 'settings.consent.agreeStream' : 'settings.consent.agree', { provider: name, host }), value: true, primary: true }
        ]
      });
      if (!agreed) return;
    }
    save.consent = consentNeeded(provider, endpoint);
  }
  if (button) button.disabled = true;
  try {
    await invoke('settings_save_provider', { save });
  } catch (error) {
    if (button) button.disabled = false;
    await showError(t('settings.provider.failed'), error?.message);
  }
}

// Ownkey's rule for Refresh: a list that arrives after the provider, endpoint or key changed is dropped.
async function refreshModels(target) {
  const provider = formValue(target, 'provider');
  const endpoint = String(formValue(target, 'endpoint')).trim();
  const typedFor = (p, ep) => (sharedKeyApplies(p, ep) ? '' : String(drafts[target]?.apiKey || '').trim());
  const typed = typedFor(provider, endpoint);
  const asked = `${provider}|${endpoint}|${typed}`;
  modelLists[target] = { status: 'loading', list: modelLists[target]?.list || [], for: asked };
  render();
  const still = () => {
    const p = formValue(target, 'provider');
    const ep = String(formValue(target, 'endpoint')).trim();
    return modelLists[target]?.for === asked && `${p}|${ep}|${typedFor(p, ep)}` === asked;
  };
  try {
    const models = await invoke('settings_list_models', { request: { target, provider, endpoint, apiKey: typed || null } });
    if (!still()) return;
    modelLists[target] = { status: 'done', list: models, for: asked };
  } catch (error) {
    if (!still()) return;
    modelLists[target] = { status: 'failed', list: [], error: error?.message || String(error), for: asked };
  }
  render();
}

// Another diarization provider in the form: as in the other provider forms, the key stays with the provider it was
// for. Choosing the saved provider again shows its saved settings; pyannoteAI otherwise starts from its defaults.
// A switch staged in the draft stays staged: the user set it, and Save applies it with whichever provider they keep.
function diarizationProviderChanged(provider) {
  const info = pyannoteInfo();
  const live = stagedLive();
  drafts.diarization =
    provider === savedDiarization('provider')
      ? {}
      : { provider, apiKey: '', endpoint: provider === 'pyannote' ? info.endpoint : '', model: provider === 'pyannote' ? info.defaultModel : '' };
  if (live !== null) drafts.diarization.liveSpeakers = live;
  delete formStatus.diarization;
  diarizationTest = null;
  render();
}

// The live switch, from either card. With an unsaved provider in the diarization form, or another pyannoteAI server
// (where the audio would go changed), or a switch staged already, it waits in the draft for that form's Save
// (stagedLive). Otherwise it saves at once, as other switches do; turning it on with a saved pyannoteAI that has an
// agreement for uploads only then shows the agreement it needs. An unsaved Meeting transcription form stages nothing:
// the switch, its help and the route describe the saved transcription's engine, which is the one it turns on.
function toggleLive() {
  const otherServer = formValue('diarization', 'provider') === 'pyannote' && hostOf(pyannoteEndpoint()) !== hostOf(savedDiarization('endpoint'));
  if (diarizationProviderPending() || otherServer || stagedLive() !== null) {
    draft('diarization').liveSpeakers = !formLive();
    delete formStatus.diarization;
    render();
    return null;
  }
  return setValue('meetings.liveSpeakers', !state.config.meetings.liveSpeakers);
}

// One Save for the diarization form (API.md, settings_save_provider with target "diarization"). Nemotron keeps
// nothing but its name, so its endpoint, model and key go out empty. For pyannoteAI, null keeps the saved key, which
// the app keeps only for the same provider and host. The agreement goes out only when the user changed its checkbox:
// true asks the app to store the agreement the settings need, false takes it back, and null keeps what is stored, so
// saving another field never takes back an agreement for uploads while the box asks for streaming. A live switch
// staged with the provider goes out as `liveSpeakers`, which the app applies before it works out the agreement's mode;
// null leaves the saved switch alone.
async function saveDiarization() {
  const provider = formValue('diarization', 'provider');
  const cloud = provider === 'pyannote';
  const m = state.config.meetings;
  const values = { target: 'diarization', provider, endpoint: '', model: '', apiKey: '', consent: false, liveSpeakers: stagedLive() };
  if (cloud) {
    values.endpoint = pyannoteEndpoint();
    values.model = formValue('diarization', 'model') || pyannoteInfo().defaultModel;
    const typed = String(drafts.diarization?.apiKey || '').trim();
    values.apiKey = typed ? typed : m.diarizationKeySaved && savedDiarization('provider') === 'pyannote' ? null : '';
    values.consent = diarizationConsentNeeded(provider, values.endpoint) ? diarizationConsentChange(values.endpoint, diarizationConsentMode()) : null;
  }
  formStatus.diarization = { kind: 'saving', message: t('settings.provider.saving') };
  render();
  try {
    await invoke('settings_save_provider', { save: values });
    delete drafts.diarization;
    formStatus.diarization = { kind: 'saved', message: t('settings.provider.saved') };
  } catch (error) {
    formStatus.diarization = { kind: 'failed', message: t('settings.provider.failed'), detail: error?.message || String(error) };
  }
  render();
}

// Test connection for pyannoteAI, with the endpoint in the form and the typed key, or the saved key when none is
// typed. An answer for an endpoint or key that changed meanwhile isn't shown (currentDiarizationTest).
async function testDiarization() {
  const endpoint = pyannoteEndpoint();
  const typed = String(drafts.diarization?.apiKey || '').trim();
  const asked = diarizationTestFor();
  const run = ++diarizationTestRun;
  diarizationTest = { kind: 'testing', for: asked };
  render();
  let result;
  try {
    await invoke('settings_test_diarization', { endpoint, apiKey: typed || null });
    result = { kind: 'ok', for: asked };
  } catch (error) {
    result = { kind: 'failed', for: asked, code: error?.code, message: error?.message || String(error) };
  }
  if (run !== diarizationTestRun) return;
  diarizationTest = result;
  render();
}

// Test connection turns on with the first character of a key and off when the field is emptied again. In place, not
// through the markup: a redraw while the key is typed would take the focused field out of the page.
function diarizationTestButton() {
  const test = page.querySelector('[data-a="diarization-test"]');
  if (test) test.disabled = diarizationTestDisabled();
}

function normalize(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

// Ownkey's dictionary rules: whitespace collapsed, and an entry with the same word or misspelling, ignoring case,
// is replaced rather than duplicated.
function addEntry() {
  const { vocabulary, corrections } = state.config.dictionary;
  const d = draft('dict');
  if (dictionary.correcting) {
    const from = normalize(d.from);
    const to = normalize(d.to);
    if (!from || !to) return dictionaryError('settings.dictionary.needBoth');
    if (from === to) return dictionaryError('settings.dictionary.identical');
    const next = corrections.filter((c) => c.from.toLowerCase() !== from.toLowerCase()).concat({ from, to });
    d.from = '';
    d.to = '';
    dictionary.error = '';
    setValue('dictionary.corrections', next).then(() => focusField('dict.from'));
  } else {
    const word = normalize(d.word);
    if (!word) return dictionaryError('settings.dictionary.needWord');
    const next = vocabulary.filter((w) => w.toLowerCase() !== word.toLowerCase()).concat(word);
    d.word = '';
    dictionary.error = '';
    setValue('dictionary.vocabulary', next).then(() => focusField('dict.word'));
  }
}

function dictionaryError(key) {
  dictionary.error = t(key);
  render();
}

function removeEntry(kind, value) {
  const { vocabulary, corrections } = state.config.dictionary;
  if (kind === 'word') setValue('dictionary.vocabulary', vocabulary.filter((w) => w !== value));
  else setValue('dictionary.corrections', corrections.filter((c) => c.from !== value));
}

function focusField(field) {
  page.querySelector(`[data-field="${field}"]`)?.focus();
}

let previewTimer = 0;
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const f = state.config.fillers;
    const custom = formValue('fillers', 'custom');
    const asked = JSON.stringify([f.enabled, f.languages, custom]);
    try {
      const text = await invoke('settings_clean_preview', { preview: { text: FILLER_SAMPLE, enabled: f.enabled, languages: f.languages, custom } });
      if (asked !== JSON.stringify([state.config.fillers.enabled, state.config.fillers.languages, formValue('fillers', 'custom')])) return;
      preview = { text, for: asked };
      render();
    } catch {
      // The preview is a nicety; the saved setting is what counts.
    }
  }, 150);
}

// ---------- actions ----------

async function act(action, button) {
  const [name, ...rest] = action.split(':');
  const arg = rest.join(':');
  switch (name) {
    case 'back':
      return back();
    case 'go':
      return go(arg);
    case 'toggle':
      if (arg === 'meetings.liveSpeakers') return toggleLive();
      if (arg === 'fillers.enabled') schedulePreview();
      if (arg === 'storage.sync.enabled' && !state.config.storage.sync.enabled) return turnSyncOn();
      return setValue(arg, !getPath(state.config, arg));
    case 'choose':
      return CHOICES[arg]?.();
    case 'seg': {
      const at = arg.lastIndexOf(':');
      return setValue(arg.slice(0, at), arg.slice(at + 1));
    }
    case 'filler-language': {
      const languages = state.config.fillers.languages;
      const next = languages.includes(arg) ? languages.filter((code) => code !== arg) : [...languages, arg];
      schedulePreview();
      return setValue('fillers.languages', next);
    }
    case 'save':
      return arg === 'diarization' ? saveDiarization() : saveProvider(arg);
    case 'refresh':
      return refreshModels(arg);
    case 'replace-key':
      draft(arg).replacingKey = true;
      render();
      return focusField(`${arg}.apiKey`);
    case 'remove-key':
      // pyannoteAI's key sits in a form with its own Save, and removing it doesn't wait for that Save: say so first.
      if (arg === 'diarization') {
        const ok = await dialog({
          title: t('settings.diarization.removeKeyTitle'),
          body: `<p>${esc(t('settings.diarization.removeKeyBody'))}</p>`,
          buttons: [
            { label: t('common.cancel'), value: false },
            { label: t('settings.diarization.removeKey'), value: true, primary: true, danger: true }
          ]
        });
        if (!ok) return;
      }
      // A custom server's key goes; a feature with another key from before uses the one on the API keys page.
      try {
        await invoke('settings_remove_key', { target: arg });
        if (arg === 'diarization') state.config.meetings.diarizationKeySaved = false;
        else {
          const c = state.config[arg];
          if (sharedKeyApplies(c.provider, c.endpoint)) Object.assign(c, { keySaved: keySavedFor(c.provider), ownKey: false });
          else c.keySaved = false;
        }
        render();
      } catch (error) {
        await showError(t('settings.errors.failed'), error?.message);
      }
      return;
    case 'key-edit':
      keyEditing.add(arg);
      delete keyStatus[arg];
      render();
      return focusField(`key.${arg}`);
    case 'key-cancel':
      keyEditing.delete(arg);
      delete keyStatus[arg];
      delete drafts.key?.[arg];
      return render();
    case 'key-save':
      return saveKey(arg);
    case 'key-remove':
      return removeKey(arg);
    case 'key-details':
      return showError(keyStatus[arg]?.message || '', keyStatus[arg]?.detail);
    case 'key-use': {
      const [target, provider] = arg.split(':');
      return useProvider(target, provider, button);
    }
    case 'details':
      return showError(formStatus[arg]?.message || '', formStatus[arg]?.detail);
    case 'speakers-details': {
      // The reason the row showed, live or post-meeting, with the engine's error behind it.
      const s = state.speakers || {};
      const post = arg && arg !== s.reason;
      return showError(reasonText(arg || s.reason, post ? s.postMeetingEngine : s.engine, { post }), s.detail);
    }
    case 'diarization-test':
      return testDiarization();
    case 'diarization-test-details': {
      const host = hostOf(pyannoteEndpoint()) || '–';
      return showError(t(DIARIZATION_TEST_ERRORS[diarizationTest?.code] || 'settings.diarization.testError.failed', { host }), diarizationTest?.message);
    }
    case 'model': {
      const [id, what] = arg.split(':');
      const m = state.models[id];
      if (what === 'details') return showError(modelStatus(m).text, m.error);
      if (what === 'remove') {
        const ok = await dialog({
          title: t('settings.model.removeTitle', { model: m.name }),
          body: `<p>${esc(t('settings.model.removeBody'))}</p>`,
          buttons: [
            { label: t('common.cancel'), value: false },
            { label: t('settings.model.remove'), value: true, primary: true, danger: true }
          ]
        });
        if (!ok) return;
      }
      try {
        await invoke('settings_model', { model: id, action: what });
      } catch (error) {
        await showError(t('settings.errors.failed'), error?.message);
      }
      return;
    }
    case 'folder':
      try {
        await invoke('settings_choose_folder', { purpose: arg });
      } catch (error) {
        await showError(t('settings.errors.failed'), error?.message);
      }
      return;
    case 'folder-reset':
      return setValue('local.modelFolder', '');
    case 'open':
      return invoke('settings_open_folder', { folder: arg }).catch((error) => showError(t('settings.errors.failed'), error?.message));
    case 'link':
      return invoke('settings_open_link', { link: arg }).catch(() => {});
    case 'permission':
      return invoke('settings_open_permission', { permission: arg }).catch((error) =>
        showError(t('settings.permissions.openFailed'), error?.message || String(error))
      );
    case 'dict-mode':
      dictionary = { correcting: !dictionary.correcting, error: '' };
      render();
      return focusField(dictionary.correcting ? 'dict.from' : 'dict.word');
    case 'dict-add':
      return addEntry();
    case 'dict-remove': {
      const [kind, value] = arg.split(':');
      return removeEntry(kind, decodeURIComponent(value));
    }
    case 'updates-check':
      state.updates = { ...state.updates, state: 'checking' };
      render();
      try {
        state.updates = await invoke('settings_check_updates');
      } catch {
        state.updates = { state: 'failed', version: null };
      }
      return render();
    case 'new-token':
      button.disabled = true;
      try {
        await invoke('settings_new_token');
        tokenDone = true;
      } catch (error) {
        await showError(t('settings.errors.failed'), error?.message);
      }
      return render();
    case 'import':
      return runImport();
    case 'licenses':
      return licensesDialog();
    case 'sync-test':
      return testSync();
    case 'sync-details': {
      if (arg === 'test') return showError(t(SYNC_ERRORS[syncTest?.code] || 'settings.sync.error.failed'), syncTest?.message);
      if (arg === 'restore') return showError(t('settings.sync.restoreFailed'), state.sync?.restore?.error);
      if (arg === 'pull') return showError(t('settings.sync.pullFailed'), state.sync?.pull?.error);
      if (arg === 'unavailable') return showError(t('settings.sync.unavailable'), state.sync?.lastError?.message);
      // As in the status line, `failed` says "Uploads stopped." rather than "The test failed.".
      const last = state.sync?.lastError;
      return showError(t((last?.code !== 'failed' && SYNC_ERRORS[last?.code]) || 'settings.sync.stopped'), last?.message);
    }
    case 'sync-secret-replace':
      syncReplacing = true;
      dropSyncTest();
      render();
      return focusField('storage.sync.secret');
    case 'sync-secret-remove':
      button.disabled = true;
      try {
        await trackSync(invoke('settings_remove_key', { target: 'sync' }));
        secretVersion += 1;
        dropSyncTest();
        Object.assign(state.config.storage.sync, { secretSaved: false, tested: false });
      } catch (error) {
        await showError(t('settings.errors.failed'), error?.message);
      }
      return render();
    case 'sync-key-show':
      return keyFlow('show');
    case 'sync-key-use':
      return keyFlow('use');
    case 'sync-key-retry':
      // The app reads the key again on its own thread; sync.state says unlocking until the system hands it over.
      button.disabled = true;
      try {
        await invoke('settings_sync_key', { action: 'retry' });
      } catch (error) {
        button.disabled = false;
        await showError(t('settings.errors.failed'), error?.message);
      }
      return;
    case 'sync-restore':
      // Progress arrives in sync.restore; the button goes with the next state.
      button.disabled = true;
      try {
        await invoke('settings_sync_restore', { action: 'start' });
      } catch (error) {
        button.disabled = false;
        await showError(t('settings.sync.restoreFailed'), error?.message);
      }
      return null;
  }
  return null;
}

// ---------- bucket sync: secret and Test connection ----------

// Remembers a settings_set or secret call for the storage.sync fields, so Test connection and turning sync on run after
// it: a press on either blurs the field first, and they must see the value that was just typed. Each call settles to
// whether it saved, so they don't run when it didn't (syncSaved).
function trackSync(promise) {
  const settled = promise.then(
    (saved) => saved !== false,
    () => false
  );
  syncPending.add(settled);
  settled.then(() => syncPending.delete(settled));
  return promise;
}

// Waits for the storage.sync calls still running. Resolves to whether each saved and no field shows a refused value.
async function syncSaved() {
  const saved = await Promise.all([...syncPending]);
  return saved.every(Boolean) && !syncRefused.size;
}

// Turning sync on, which waits for the fields being saved (see trackSync).
async function turnSyncOn() {
  if (!(await syncSaved())) return render();
  return setValue('storage.sync.enabled', true);
}

// The bucket's secret goes to settings_sync_save_secret when its field loses focus, never through settings_set. The
// page keeps no copy: the field and its draft are emptied before the call, also when the call fails.
function saveSyncSecret(input) {
  const secret = input.value.trim();
  input.value = '';
  if (drafts.storage) delete drafts.storage['sync.secret'];
  if (!secret) return null;
  return trackSync(
    (async () => {
      try {
        await invoke('settings_sync_save_secret', { secret });
        secretVersion += 1;
        syncReplacing = false;
        Object.assign(state.config.storage.sync, { secretSaved: true, tested: false });
        render();
        return true;
      } catch (error) {
        // Test connection goes back to waiting for a secret. Not before the call: this runs from the field's change
        // event, and a click on Test that took the focus must still land on the button it pressed.
        syncTestButton();
        await showError(t('settings.errors.failed'), error?.message);
        return false;
      }
    })()
  );
}

// Test connection turns on with the first character of a secret and off when its field is emptied again: clicking Test
// takes the focus from the field, which saves the secret, and the test waits for that save (testSync). In place, not
// through the markup: a redraw while the secret is typed would take the focused field out of the page, and Chromium
// then commits it as on blur, half-typed.
function syncTestButton() {
  const test = page.querySelector('[data-a="sync-test"]');
  const typed = page.querySelector('[data-field="storage.sync.secret"]')?.value.trim();
  if (test) test.disabled = currentSyncTest()?.kind === 'testing' || syncRefused.size > 0 || (!state.config.storage.sync.secretSaved && !typed);
}

// The secret is being replaced or removed, so a test still running is about the old one. Its answer would also redraw
// the card under the new secret's field while it is typed (see syncTestButton), so it is dropped when it comes.
function dropSyncTest() {
  syncTestRun += 1;
  syncTest = null;
}

async function testSync() {
  if (syncRefused.size) return;
  const run = ++syncTestRun;
  syncTest = { kind: 'testing', for: syncConnectionKey() };
  render();
  const saved = await syncSaved();
  if (run !== syncTestRun) return;
  // A value the pressed button saved was refused: the test would run with the saved one, which the form doesn't show.
  if (!saved) {
    syncTest = null;
    render();
    return;
  }
  const asked = syncConnectionKey();
  syncTest = { kind: 'testing', for: asked };
  render();
  let result;
  try {
    const report = await invoke('settings_sync_test');
    result = { kind: 'ok', for: asked, otherKeys: report?.otherKeys ?? 0 };
    // The app marked these fields as tested before it answered; its state says so too.
    if (asked === syncConnectionKey()) state.config.storage.sync.tested = true;
  } catch (error) {
    result = { kind: 'failed', for: asked, code: error?.code, message: error?.message || String(error) };
  }
  // A test that started after this one has the say.
  if (run !== syncTestRun) return;
  syncTest = result;
  render();
}

// ---------- bucket sync: the encryption key ----------

// The recovery code never shows in a screen recording or a screen share (RUK-110 D18). While a key dialog is open,
// the Settings window is hidden from capture (settings_protect); a meeting that starts recording the screen closes
// the dialog; and the code lives only in the dialog's DOM, which is emptied when it closes. Copy goes through the
// app, which keeps the code out of clipboard history and the cloud clipboard; the web clipboard API would put it in
// both, so the page never touches it (dev/check.js checks).
async function keyFlow(kind) {
  if (keyDialog) return;
  const title = t(kind === 'show' ? 'settings.sync.keyTitle' : 'settings.sync.keyUse');
  if (state.sync?.screenRecording) return notice(title, t('settings.sync.keyScreen'));
  // Taken before the first await, so a second click can't open another dialog.
  keyDialog = () => {};
  try {
    await invoke('settings_protect', { on: true });
  } catch (error) {
    keyDialog = null;
    return showError(t('settings.sync.keyProtect'), error?.message);
  }
  let outcome = null;
  try {
    outcome = kind === 'show' ? await showKeyDialog() : await useKeyDialog();
  } finally {
    keyDialog = null;
    await invoke('settings_protect', { on: false }).catch(() => {});
  }
  if (outcome === 'screen') return notice(title, t('settings.sync.keyScreen'));
  if (outcome?.error) return showError(outcome.message, outcome.error.message);
  return null;
}

async function showKeyDialog() {
  let code;
  try {
    ({ code } = await invoke('settings_sync_key', { action: 'show' }));
  } catch (error) {
    if (error?.code === 'recording_screen') return 'screen';
    if (error?.code === 'key_denied') return { error, message: t('settings.sync.keyDenied') };
    // Without a key, show makes one, so its failure isn't an unreadable key; "use your saved key" would mislead.
    return { error, message: t(state.sync?.key?.exists ? 'settings.sync.keyUnreadable' : 'settings.errors.failed') };
  }
  if (state.sync?.screenRecording) return 'screen';
  const value = await dialog({
    title: t('settings.sync.keyTitle'),
    body: `<code class="recovery-key"></code>
      <div class="recovery-actions"><button class="btn sm secondary" data-copy>${icons.copy}<span>${esc(t('settings.sync.keyCopy'))}</span></button>
        <span class="dialog-error" role="alert" hidden></span></div>
      <p>${esc(t('settings.sync.keyHelp'))}</p>`,
    buttons: [
      { label: t('common.close'), value: null },
      { label: t('settings.sync.keyDone'), value: 'saved', primary: true }
    ],
    wipe: true,
    onRender(body, done) {
      keyDialog = () => done('screen');
      // The state may have said so while the code was on its way.
      if (state.sync?.screenRecording) return done('screen');
      // The code goes in as text, with a line break allowed only after each group's dash.
      const box = body.querySelector('.recovery-key');
      const groups = String(code).split('-');
      groups.forEach((group, i) => {
        if (i < groups.length - 1) box.append(`${group}-`, document.createElement('wbr'));
        else box.append(group);
      });
      code = null;
      const copy = body.querySelector('[data-copy]');
      const problem = body.querySelector('.dialog-error');
      copy.addEventListener('click', async () => {
        copy.disabled = true;
        try {
          await invoke('settings_sync_key_copy');
          copy.innerHTML = `${icons.check}<span>${esc(t('settings.sync.keyCopied'))}</span>`;
          problem.hidden = true;
        } catch {
          problem.textContent = t('settings.sync.keyCopyFailed');
          problem.hidden = false;
        }
        copy.disabled = false;
      });
    }
  });
  code = null;
  if (value === 'saved') {
    try {
      await invoke('settings_sync_key', { action: 'saved' });
      state.sync.key = { ...state.sync.key, exported: true };
      render();
    } catch (error) {
      await showError(t('settings.errors.failed'), error?.message);
    }
  }
  return value === 'screen' ? 'screen' : null;
}

async function useKeyDialog() {
  const value = await dialog({
    title: t('settings.sync.keyUse'),
    body: `<p>${esc(t('settings.sync.keyUseHelp'))}</p>
      <textarea class="recovery-input" rows="3" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="${esc(t('settings.sync.keyUse'))}"></textarea>
      <p class="dialog-error" role="alert" hidden></p>`,
    buttons: [
      { label: t('common.cancel'), value: null },
      { label: t('settings.sync.keyUseButton'), primary: true, run: importKey }
    ],
    wipe: true,
    onRender(body, done) {
      keyDialog = () => done('screen');
      if (state.sync?.screenRecording) return done('screen');
      body.querySelector('textarea').focus();
    }
  });
  if (value && typeof value === 'object') {
    state.sync.key = { exists: true, id: value.id ?? state.sync.key?.id ?? null, exported: true };
    render();
  }
  return value === 'screen' ? 'screen' : null;
}

// "Use this key": the dialog stays open on a code the app refuses and says why.
async function importKey(done, button) {
  const scrim = button.closest('.scrim');
  const input = scrim.querySelector('.recovery-input');
  const problem = scrim.querySelector('.dialog-error');
  const refuse = (key) => {
    problem.textContent = t(key);
    problem.hidden = false;
    input.focus();
  };
  const code = input.value.trim();
  if (!code) return refuse('settings.sync.keyInvalid');
  button.disabled = true;
  try {
    const answer = await invoke('settings_sync_key', { action: 'import', code });
    return done(answer || {});
  } catch (error) {
    // A meeting records the screen: the dialog closes, as it does when the state says so first.
    if (error?.code === 'recording_screen') return done('screen');
    button.disabled = false;
    return refuse(KEY_ERRORS[error?.code] || 'settings.errors.failed');
  }
}

function notice(title, message) {
  return dialog({ title, body: `<p>${esc(message)}</p>`, buttons: [{ label: t('common.close'), value: true, primary: true }] });
}

async function runImport() {
  if (state.ownkey.lastImport) {
    const ok = await dialog({
      title: t('settings.import.confirmTitle'),
      body: `<p>${esc(t('settings.import.confirmBody'))}</p><p>${esc(t('settings.import.readOnly'))}</p>`,
      buttons: [
        { label: t('common.cancel'), value: false },
        { label: t('settings.import.again'), value: true, primary: true }
      ]
    });
    if (!ok) return;
  }
  importStatus = { kind: 'running' };
  render();
  try {
    await invoke('settings_import_ownkey');
    importStatus = null;
  } catch (error) {
    importStatus = { kind: 'failed', message: error?.message || String(error) };
  }
  render();
}

function licensesDialog() {
  const items = [
    esc(t('settings.licenses.inter')),
    `${esc(t('settings.licenses.orukeet'))} <button class="link-btn" data-link="orukeet">${icons.link}huggingface.co/oruk/orukeet</button>`,
    feature('speakers') ? `${esc(t('settings.licenses.nemotron'))} <button class="link-btn" data-link="nemotron">${icons.link}huggingface.co/nvidia</button>` : '',
    esc(t('settings.licenses.beautifulUi'))
  ].filter(Boolean);
  return dialog({
    title: t('settings.about.licenses'),
    body: `<ul class="license-list">${items.map((item) => `<li>${item}</li>`).join('')}</ul>`,
    buttons: [{ label: t('common.close'), value: true, primary: true }],
    onRender(body) {
      body.querySelectorAll('[data-link]').forEach((b) => b.addEventListener('click', () => invoke('settings_open_link', { link: b.dataset.link }).catch(() => {})));
    }
  });
}

function showError(message, detail) {
  return dialog({
    title: t('common.errorDetails'),
    body: `${message ? `<p>${esc(message)}</p>` : ''}${detail ? `<div class="detail">${esc(detail)}</div>` : ''}`,
    buttons: [{ label: t('common.close'), value: true, primary: true }]
  });
}

// Rukoo's dialog: a scrim, Escape and a click outside cancel, Tab stays inside. A button with `run` doesn't close the
// dialog; run(done, button) decides. `wipe` empties the dialog's DOM when it closes, for what mustn't linger.
function dialog({ title, body, buttons, onRender, wipe = false }) {
  return new Promise((resolve) => {
    const before = document.activeElement;
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
      <h2 id="dialog-title">${esc(title)}</h2><div class="dialog-body">${body}</div>
      <div class="buttons">${buttons
        .map((b, i) => `<button class="btn ${b.primary ? 'primary' : 'secondary'} ${b.danger && !b.primary ? 'danger' : ''}" data-i="${i}">${esc(b.label)}</button>`)
        .join('')}</div></div>`;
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
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(null);
      }
      if (e.key === 'Tab') {
        const items = [...scrim.querySelectorAll('button, input, select, textarea')].filter((x) => !x.disabled);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    scrim.addEventListener('mousedown', (e) => e.target === scrim && done(null));
    scrim.querySelectorAll('.buttons button').forEach((b) =>
      b.addEventListener('click', () => {
        const button = buttons[Number(b.dataset.i)];
        if (button.run) button.run(done, b);
        else done(button.value);
      })
    );
    document.body.append(scrim);
    if (onRender) onRender(scrim.querySelector('.dialog-body'), done);
    if (!scrim.contains(document.activeElement)) scrim.querySelector('.buttons .btn.primary, .buttons .btn:last-child')?.focus();
  });
}

// ---------- navigation ----------

function go(name, { anchor } = {}) {
  if (!PAGE_BUILDERS[name]) return;
  if (name !== current()) stack.push(name);
  dictionary.error = '';
  render({ full: true });
  page.classList.remove('entering');
  void page.offsetWidth;
  page.classList.add('entering');
  if (anchor) page.querySelector(`#group-${anchor}`)?.scrollIntoView({ block: 'start' });
}

async function back() {
  if (stack.length > 1) {
    // Meeting transcription and Speaker labels show the same diarization form, so going back from one to the other
    // keeps it; going anywhere else discards it, and asks first when it holds changes Save hasn't applied, such as
    // another provider with the live switch staged.
    const pages = ['meetingTranscription', 'speakers'];
    const dropDiarization = pages.includes(current()) && !pages.includes(stack[stack.length - 2]);
    if (dropDiarization && diarizationDirty()) {
      const discard = await dialog({
        title: t('settings.diarization.leaveTitle'),
        body: `<p>${esc(t('settings.diarization.leaveBody'))}</p>`,
        buttons: [
          { label: t('settings.diarization.discard'), value: true, danger: true },
          { label: t('settings.diarization.keepEditing'), value: false, primary: true }
        ]
      });
      if (!discard) return;
    }
    // Leaving a provider form without Save discards it, like Ownkey's Cancel.
    const leaving = stack.pop();
    const form = { transcription: 'transcription', rewriting: 'rewriting', meetingTranscription: 'meetings' }[leaving];
    if (form) {
      delete drafts[form];
      delete formStatus[form];
      delete modelLists[form];
    }
    if (dropDiarization) {
      delete drafts.diarization;
      delete formStatus.diarization;
      diarizationTest = null;
    }
    // A key typed on the API keys page and not saved goes with the page.
    if (leaving === 'keys') {
      delete drafts.key;
      keyEditing.clear();
      for (const id of Object.keys(keyAlso)) delete keyAlso[id];
      for (const id of Object.keys(keyStatus)) delete keyStatus[id];
    }
    // Leaving Storage starts its forms afresh next time. A field focused as the page goes still saves, as on blur.
    if (leaving === 'storage') {
      delete drafts.storage;
      syncRefused.clear();
      syncReplacing = false;
      syncTest = null;
    }
    render({ full: true });
    return;
  }
  invoke('settings_close').catch(() => {});
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.querySelector('.scrim')) {
    e.preventDefault();
    back();
  }
  if (e.key === 'Enter' && e.target.matches?.('[data-field^="dict."]')) {
    e.preventDefault();
    addEntry();
  }
  if (e.key === 'Enter' && e.target.matches?.('[data-field^="key."]')) {
    e.preventDefault();
    saveKey(e.target.dataset.field.slice('key.'.length));
  }
});

page.addEventListener('click', (e) => {
  const target = e.target.closest('[data-a]');
  if (!target || target.disabled || !page.contains(target)) return;
  act(target.dataset.a, target);
});

page.addEventListener('input', (e) => {
  const field = e.target.dataset?.field;
  if (!field) return;
  const [form, ...rest] = field.split('.');
  const name = rest.join('.');
  if (e.target.type === 'checkbox') return;
  if (PROVIDER_FORMS.includes(form) && name === 'endpoint' && serverOf(formValue(form, 'endpoint')) !== serverOf(e.target.value)) {
    const d = draft(form);
    d.apiKey = '';
    d.replacingKey = false;
    const keyInput = page.querySelector(`[data-field="${form}.apiKey"]`);
    if (keyInput) keyInput.value = '';
  }
  draft(form)[name] = e.target.value;
  if (form === 'local' && name === 'idleMinutes') {
    const minutes = Number(e.target.value);
    const bad = e.target.value === '' || !Number.isFinite(minutes) || minutes < 0 || minutes > 1440;
    if (bad !== idleError) {
      idleError = bad;
      render();
    }
  }
  if (form === 'fillers' && name === 'custom') schedulePreview();
  if (field === 'storage.sync.secret') syncTestButton();
  if (field === 'diarization.apiKey' || field === 'diarization.endpoint') diarizationTestButton();
  // Whether the model labels speakers itself follows the model as it is typed. Only the sections whose markup changed
  // redraw, and the field being typed in keeps its text and focus.
  if (field === 'meetings.model' && feature('speakers') && current() === 'meetingTranscription') render();
  if (form === 'key' && keyStatus[name] && keyStatus[name].kind !== 'saving') {
    delete keyStatus[name];
    e.target.removeAttribute('aria-invalid');
    const status = e.target.closest('.form')?.querySelector('.form-status');
    status?.remove();
  }
});

page.addEventListener('change', (e) => {
  if (e.target.dataset?.also) {
    keyAlso[e.target.dataset.also] = e.target.checked;
    return;
  }
  const field = e.target.dataset?.field;
  if (!field) return;
  const [form, ...rest] = field.split('.');
  const name = rest.join('.');
  if (field === 'meetings.speakersGpu') return setValue(field, e.target.checked);
  // The diarization form saves as a whole with its Save; nothing in it goes through settings_set, its key least of all.
  if (form === 'diarization') {
    if (name === 'provider') return diarizationProviderChanged(e.target.value);
    const d = draft('diarization');
    if (name === 'consent') {
      d.consent = e.target.checked;
      d.consentFor = diarizationConsentKey(pyannoteEndpoint(), diarizationConsentMode());
    } else if (name === 'apiKey') {
      // Stays in the draft until Save or Test connection. A redraw here would drop the click that took the focus.
      d.apiKey = e.target.value;
      return;
    } else d[name] = e.target.value;
    delete formStatus.diarization;
    // The agreement and Key saved follow the endpoint's host.
    return render();
  }
  if (field === 'meetings.consent') {
    const d = draft('meetings');
    d.consent = e.target.checked;
    d.consentFor = consentKey(formValue('meetings', 'provider'), formValue('meetings', 'endpoint'), formValue('meetings', 'model'));
    render();
    return;
  }
  // Fields that save on their own when they lose focus.
  const key = `${form}.${name}`;
  // The bucket secret never goes through settings_set.
  if (key === 'storage.sync.secret') return saveSyncSecret(e.target);
  if (key.startsWith('storage.sync.')) {
    const value = e.target.value;
    delete drafts[form]?.[name];
    // A refused value, such as an http:// endpoint, stays in the field to be fixed. Test connection and turning sync on
    // wait until a value saves there (syncConnectionCard).
    return trackSync(
      setValue(key, value).then((ok) => {
        if (ok) syncRefused.delete(name);
        else {
          draft(form)[name] = value;
          syncRefused.add(name);
        }
        render();
        return ok;
      })
    );
  }
  if (key === 'fillers.custom' || key === 'rewriting.instructions') {
    const value = e.target.value;
    delete drafts[form]?.[name];
    return setValue(key, value);
  }
  if (PROVIDER_FORMS.includes(form)) {
    if (name === 'provider') return providerChanged(form, e.target.value);
    draft(form)[name] = e.target.value;
    delete formStatus[form];
    // The consent text names the endpoint's host, so it follows the endpoint.
    return render();
  }
  if (key === 'local.idleMinutes') {
    if (idleError) return;
    delete drafts.local;
    return setValue(key, Math.round(Number(e.target.value)));
  }
});

// ---------- state from the app ----------

function applyState(next, { first = false } = {}) {
  // Each state has a seq of its own (API.md), so one that isn't newer is stale. That holds for the first
  // settings_state answer too: an event can arrive before it, with a newer state.
  if (!next || (state && next.seq <= state.seq)) return;
  // The first state shown, from either, draws the whole page.
  const full = first || !state;
  const relocalize = full || next.locale !== state.locale;
  const retheme = full || next.theme !== state.theme;
  state = next;
  if (retheme) {
    const root = document.documentElement;
    root.classList.add('theme-switching');
    root.classList.toggle('light', next.theme === 'light');
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
  }
  if (relocalize) {
    setLanguage(next.locale);
    localize(document);
  }
  render({ full: relocalize });
  // A meeting started recording the screen, from the pill, a key or Rukoo: a key dialog closes (RUK-110 D18).
  if (keyDialog && next.sync?.screenRecording) keyDialog();
}

// macOS permissions change in System Settings while Settings is open, so read them again when the
// window gets the focus. Only that part is taken from the answer: the app's settings events carry
// every other change in order.
async function refreshPermissions() {
  if (!state || !macos()) return;
  try {
    const next = await invoke('settings_state');
    if (!next?.permissions || !state || state.platform !== 'macos') return;
    if (JSON.stringify(next.permissions) === JSON.stringify(state.permissions)) return;
    state.permissions = next.permissions;
    render();
  } catch {
    // Settings keeps what it showed; the next state or focus tries again.
  }
}
window.addEventListener('focus', refreshPermissions);

// Opens a sub-page, or the top page scrolled to a group (status, dictation, meetings, general, about). From
// ?page=<page> when Settings opens, and from settings://page when the app brings an open window forward for a page,
// such as API keys after a dictation without a key (API.md).
async function openAt(wanted) {
  if (wanted === 'meetingtranscription' || wanted === 'meeting-transcription') wanted = 'meetingTranscription';
  if (PAGES.includes(wanted) && wanted !== 'main') {
    if (current() !== wanted) go(wanted);
    return;
  }
  if (!GROUP_ANCHORS.includes(wanted) && wanted !== 'main') return;
  while (stack.length > 1) {
    const depth = stack.length;
    await back();
    if (stack.length >= depth) return;
  }
  if (GROUP_ANCHORS.includes(wanted)) page.querySelector(`#group-${wanted}`)?.scrollIntoView({ block: 'start' });
}

async function start() {
  await connect('settings');
  await loadCatalogs();
  await listen('settings://state', (next) => applyState(next));
  await listen('settings://page', (payload) => state && openAt(payload?.page));
  applyState(await invoke('settings_state'), { first: true });
  // The app uses ?page= to open Settings at the Ownkey import or at API keys, for example.
  const wanted = params.get('page');
  if (wanted) openAt(wanted);
  schedulePreview();
}

start().catch((error) => {
  console.error('settings: failed to start', error);
});
