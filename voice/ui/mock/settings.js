// Mock of the app's side of Settings for settings.html?mock=1 (design work, dev/check.js, screenshots); never used inside the app. Paths, keys and buckets are made up.
// Query: scenario=fresh|busy|cloud|failed|dev|nokey|ownkey|cleared|ollama|proxy, platform=macos, permissions=, later=1, features=, speakers=, meetingModel=,
// diarization=, diarizationTest=, sync=, eventFirst=1, noEncoder=1, noOcr=1, screenUnavailable=1, theme=, lang=. Test connection: pyannoteAI accepts only "pk-ok";
// bucket "fail" fails, "shared" has another key. An API key "fail" fails to save.
const MB = 1_000_000, MIN = 60_000, NOW = Date.UTC(2026, 9, 30, 15, 42);
const ZERO_CODE = `RKV1-${Array(11).fill('00000').join('-')}`;
const REALTIME = 'voxtral-mini-transcribe-realtime', REALTIME_MODEL = 'voxtral-mini-transcribe-realtime-3';
const PYANNOTE_ENDPOINT = 'https://api.pyannote.ai/v1', PYANNOTE_MODELS = ['precision-3', 'precision-2', 'community-1'], PYANNOTE_GOOD_KEY = 'pk-ok';
const MISTRAL_AUDIO = 'https://api.mistral.ai/v1/audio/transcriptions', OPENAI_AUDIO = 'https://api.openai.com/v1/audio/transcriptions';
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent';
const LOCAL = 'C:\\Users\\you\\AppData\\Local', MAC_DATA = '/Users/you/Library/Application Support/Rukoo Voice';
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/, LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];
const DPAPI_ERROR = 'Windows could not open master-key.bin (DPAPI error 0x8009000B).';
// The providers whose key is on the API keys page, and the hosts each one's key may go to (API.md, providers.keys and providers.keyHosts).
const KEY_HOSTS = { openai: ['api.openai.com'], anthropic: ['api.anthropic.com'], google: ['generativelanguage.googleapis.com'], mistral: ['api.mistral.ai'],
  ollama: ['ollama.com'], openrouter: ['openrouter.ai'] };
const KEY_PROVIDERS = Object.keys(KEY_HOSTS), KEY_FORMS = ['transcription', 'rewriting', 'meetings'];
const urlOf = (endpoint) => { try { return new URL(String(endpoint || '').trim()); } catch { return null; } };
// As voice-core's shared_key_applies: HTTPS to one of the provider's own hosts, on the default port.
function keyApplies(provider, endpoint) {
  const url = urlOf(endpoint);
  return !!url && url.protocol === 'https:' && !url.username && (url.port === '' || url.port === '443') && (KEY_HOSTS[provider] || []).includes(url.hostname);
}
const serverOf = (endpoint) => { const url = urlOf(endpoint); return url ? `${url.protocol}//${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}` : ''; };
const PROVIDERS = {
  keys: KEY_PROVIDERS, keyHosts: KEY_HOSTS,
  audio: [['openai', OPENAI_AUDIO], ['google', GEMINI], ['mistral', MISTRAL_AUDIO, REALTIME, 'voxtral-mini-latest'], ['custom', 'http://localhost:1234/v1/audio/transcriptions'],
    ['orukeet']].map(([id, endpoint, streamingPrefix = null, defaultModel = null]) => ({ id, endpoints: endpoint ? [endpoint] : [], streamingPrefix, defaultModel })),
  rewrite: Object.entries({
    openai: ['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/chat/completions'], anthropic: ['https://api.anthropic.com/v1/messages'], google: [GEMINI],
    mistral: ['https://api.mistral.ai/v1/chat/completions'], ollama: ['http://localhost:11434/api/chat', 'https://ollama.com/api/chat'],
    openrouter: ['https://openrouter.ai/api/v1/chat/completions'], custom: ['http://localhost:1234/v1/chat/completions']
  }).map(([id, endpoints]) => ({ id, endpoints, defaultModel: id === 'mistral' ? 'mistral-small-latest' : null })),
  diarization: [
    { id: 'nemotron', local: true, endpoint: '', models: [], defaultModel: '', liveModel: null },
    { id: 'pyannote', local: false, endpoint: PYANNOTE_ENDPOINT, models: PYANNOTE_MODELS, defaultModel: 'precision-3', liveModel: 'live-1' }
  ]
};
const MODELS = {
  mistral: ['voxtral-mini-latest', 'voxtral-small-latest', REALTIME_MODEL, 'mistral-small-latest', 'mistral-medium-latest'],
  openai: ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1', 'gpt-5.5-mini'], google: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  anthropic: ['claude-haiku-4-5', 'claude-sonnet-4-5'], openrouter: ['mistralai/mistral-small', 'openai/gpt-4o-mini'], ollama: ['llama3.2:3b', 'qwen2.5:7b'],
  custom: ['voxtral-mini-latest', REALTIME_MODEL]
};
const FILLERS = { en: 'uh uhh um umm uhm erm er mhm', nl: 'uh uhm eh ehm euh euhm hm', de: 'äh ähm ehm hm mh', fr: 'euh heu hum', es: 'eh em ehm este' };
const PROTECTED = { en: [], nl: ['er', 'este'], de: ['um', 'er', 'este'], fr: ['este'], es: ['er'] };
function clean(text, { enabled, languages, custom }) {
  if (!enabled) return text;
  const protectedWords = new Set(languages.flatMap((code) => PROTECTED[code] || []));
  const words = new Set(languages.flatMap((code) => FILLERS[code]?.split(' ') || []).filter((word) => !protectedWords.has(word)));
  for (const word of String(custom || '').split(/[,\n]/)) if (word.trim()) words.add(word.trim().toLowerCase());
  if (!words.size) return text;
  const alternatives = [...words].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const out = text.replace(new RegExp(`(^|[\\s,])(?:${alternatives})(?=[\\s,.!?]|$)[,]?`, 'giu'), '$1')
    .replace(/\s{2,}/g, ' ').replace(/\s+([,.!?])/g, '$1').replace(/^[\s,]+/, '').replace(/,\s*,/g, ',');
  return out.replace(/(^|[.!?]\s+)(\p{Ll})/gu, (_, lead, c) => lead + c.toUpperCase());
}
const folderOf = (id) => (id === 'nemotron' ? 'nemotron-3-diarization' : 'orukeet-onnx-int8');
const ORUKEET = { provider: 'orukeet', endpoint: '', model: 'orukeet-onnx-int8' };
const NEMOTRON = { diarizationProvider: 'nemotron', diarizationEndpoint: '', diarizationModel: '', diarizationKeySaved: false, diarizationConsent: null };
function baseState() {
  const model = (id, name, mb, active) => ({ id, name, sizeBytes: mb * MB, stage: 'installed', percent: null, location: 'ownkey',
    path: `${LOCAL}\\Ownkey\\models\\${folderOf(id)}`, removable: false, active, error: null });
  return {
    seq: 1, version: '0.1.0', devMode: false, platform: 'windows', features: { screen: false, speakers: false, sync: false }, theme: 'dark', locale: 'en',
    config: {
      rolling: { onLaunch: false, keep: 'hours24' },
      dictation: { hotkey: 'right alt', rewriteHotkey: 'right ctrl', pasteMode: true, readyChime: false, startAtLogin: true },
      transcription: { ...ORUKEET, language: 'auto', keySaved: false, ownKey: false }, local: { modelFolder: '', idleMinutes: 20 },
      dictionary: { vocabulary: ['Rukoo', 'Orukeet', 'Hermes', 'bvdm.ai', 'Keendoc'], corrections: [{ from: 'rocco', to: 'Rukoo' }, { from: 'own key', to: 'Ownkey' }] },
      fillers: { enabled: true, languages: ['en', 'nl'], custom: '' }, rewriting: { provider: 'mistral', endpoint: 'https://api.mistral.ai/v1/chat/completions',
        model: 'mistral-small-latest', keySaved: true, ownKey: false, auto: false, tone: 'auto', formatting: true, instructions: '' },
      meetings: { ...ORUKEET, keySaved: false, ownKey: false, consent: null, retention: 'days7', stopKey: 'off', screen: 'off', speakersGpu: false, liveSpeakers: true,
        ...NEMOTRON },
      ui: { language: 'system', theme: 'system', pillEdge: 'bottom', hidePillFromCapture: true }, updates: { check: false },
      // Rewriting's Mistral key, which every feature on Mistral uses.
      apiKeys: Object.fromEntries(KEY_PROVIDERS.map((id) => [id, { saved: id === 'mistral' }])),
      storage: { sync: { enabled: false, service: 'upcloud', endpoint: '', region: '', bucket: '', prefix: '', accessKeyId: '', retention: 'keep', cache: 'gb5',
        secretSaved: false, tested: false, secret: '' } }
    },
    providers: PROVIDERS, dictation: { status: 'ready' },
    rukoo: { state: 'connected', clientVersion: '2.2.0', protocol: 1, port: 49821, discoveryPath: `${LOCAL}\\Rukoo Voice\\bridge.json`, behind: 0 },
    models: { orukeet: model('orukeet', 'Orukeet', 487, 'loaded'), nemotron: model('nemotron', 'Nemotron 3 Diarization', 107, null) },
    speakers: null,
    storage: { folder: `${LOCAL}\\Rukoo Voice\\meetings`, usedBytes: 2.4e9, freeBytes: 182e9, cacheBytes: 0 },
    rolling: { on: false, state: 'off', bytes: 0, meeting: false, clips: false, folder: LOCAL + '\\Rukoo Voice\\Clips' },
    screen: { available: true, hardwareEncoder: 'NVIDIA H.264 Encoder MFT', ocr: ['nl-NL', 'en-US'], monitors: 2 }, updates: { state: 'idle', version: null },
    ownkey: {
      running: false, keys: ['right alt', 'right ctrl'], configFound: true, configPath: '%APPDATA%\\Ownkey\\config.json', lastImport: NOW - 3 * 86_400_000,
      models: [{ id: 'orukeet', name: 'Orukeet', sizeBytes: 487 * MB }, { id: 'nemotron', name: 'Nemotron', sizeBytes: 107 * MB }],
      report: {
        hotkeys: { dictation: 'right alt', rewrite: 'right ctrl' }, transcription: { provider: 'orukeet', model: 'orukeet-onnx-int8', keyImported: false },
        rewriting: { provider: 'mistral', model: 'mistral-small-latest', keyImported: true }, dictionary: { words: 5, corrections: 2 },
        fillers: { enabled: true, languages: ['en', 'nl'] }, meetings: { provider: 'orukeet', keyImported: false, retention: 'days7', consent: false }, skipped: ['summaries']
      }
    },
    sync: {
      available: false, state: 'off', waiting: 0, waitingBytes: 0, oldestWaiting: null, lastUpload: null, lastError: null, failingSince: null, lost: 0,
      screenRecording: false, key: { exists: false, id: null, exported: false }, restore: { state: 'idle', available: 0, done: 0, total: 0, error: null }, otherKeys: 0,
      pull: { at: null, running: false, error: null }
    }
  };
}
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
function merge(target, patch) {
  for (const [key, value] of Object.entries(patch || {})) target[key] = isPlain(value) && isPlain(target[key]) ? merge(target[key], value) : structuredClone(value);
  return target;
}
const FRESH = { config: { dictionary: { vocabulary: [], corrections: [] }, rewriting: { keySaved: false }, apiKeys: { mistral: { saved: false } } },
  dictation: { status: 'modelMissing' }, rukoo: { state: 'notRunning', clientVersion: null, protocol: null, behind: null },
  models: { orukeet: { stage: 'missing', location: null, path: null, active: null } }, ownkey: { lastImport: null, report: null, models: [] } };
const MISTRAL_DICTATION = { provider: 'mistral', endpoint: MISTRAL_AUDIO, model: 'voxtral-mini-latest', keySaved: true, ownKey: false };
// A config from before keys were shared: everything on Mistral, rewriting and meetings each with another key than dictation's.
const OWN_KEYS = { config: { transcription: MISTRAL_DICTATION, rewriting: { ownKey: true },
  meetings: { ...MISTRAL_DICTATION, ownKey: true, consent: { provider: 'mistral', host: 'api.mistral.ai', mode: 'windows' } } }, models: { orukeet: { active: null } } };
// A scenario is a patch, or a list of patches applied in turn.
const SCENARIOS = {
  fresh: FRESH,
  // The tester's start: Mistral chosen for dictation, no key anywhere yet, and no Orukeet on this computer.
  nokey: [FRESH, { config: { transcription: { ...MISTRAL_DICTATION, keySaved: false } }, dictation: { status: 'noKey' }, ownkey: { configFound: false } }],
  ownkey: OWN_KEYS,
  // An older Voice removed rewriting's key; the Mistral key stays for the others.
  cleared: [OWN_KEYS, { config: { rewriting: { keySaved: false, ownKey: false }, meetings: { ownKey: false } } }],
  // Ollama on this computer keeps its own key; the Ollama cloud key on API keys never goes there.
  ollama: { config: { rewriting: { provider: 'ollama', endpoint: 'http://localhost:11434/api/chat', model: 'llama3.2:3b', keySaved: true },
    apiKeys: { ollama: { saved: true } } } },
  // A key on API keys can't reach a proxy: its key goes in the form.
  proxy: { config: { transcription: { ...MISTRAL_DICTATION, endpoint: 'https://proxy.example.com/v1/audio/transcriptions', keySaved: false } }, dictation: { status: 'noKey' } },
  busy: { ownkey: { running: true }, dictation: { status: 'loadingModel' }, rukoo: { state: 'rukooOutdated', clientVersion: '2.1.2', protocol: null },
    config: { local: { modelFolder: 'D:\\Models\\Voice' } }, updates: { state: 'available', version: '0.2.0' },
    models: { orukeet: { stage: 'downloading', percent: 42, location: 'folder', path: 'D:\\Models\\Voice\\orukeet-onnx-int8', active: null, removable: false } } },
  cloud: { config: { transcription: { provider: 'openai', endpoint: OPENAI_AUDIO, model: 'gpt-4o-mini-transcribe', language: 'nl', keySaved: true }, rewriting: { auto: true },
    meetings: { provider: 'mistral', endpoint: MISTRAL_AUDIO, model: 'voxtral-mini-latest', keySaved: true, consent: null }, apiKeys: { openai: { saved: true } } },
    models: { orukeet: { active: null } },
    ownkey: { report: { meetings: { provider: 'mistral', keyImported: true, retention: 'keep', consent: false },
      transcription: { provider: 'openai', model: 'gpt-4o-mini-transcribe', keyImported: true } } } },
  failed: { dictation: { status: 'noKey' }, rukoo: { state: 'refused', clientVersion: null, protocol: null, behind: null }, config: { local: { modelFolder: '' } },
    updates: { state: 'failed', version: null }, models: { orukeet: { stage: 'failed', percent: null, location: null, path: null, active: null,
      error: 'Checksum mismatch for encoder.int8.onnx: expected 7f3a…c01e, got 0b9d…44a2. The download may be damaged; try again.' } } },
  dev: { devMode: true, version: '0.1.0-dev', config: { dictation: { hotkey: 'f13', rewriteHotkey: 'f14', startAtLogin: false } },
    rukoo: { discoveryPath: 'E:\\Development\\rukoo\\tmp\\voice-dev\\bridge.json' }, storage: { folder: 'E:\\Development\\rukoo\\tmp\\voice-dev\\meetings' },
    ownkey: { lastImport: null, report: null } }
};
const PERMISSIONS = { // microphone, inputMonitoring, accessibility, screenRecording
  granted: ['granted', 'granted', 'granted', 'granted'], denied: ['denied', 'denied', 'denied', 'denied'],
  notAsked: ['notAsked', 'denied', 'denied', 'denied'], mixed: ['granted', 'denied', 'granted', 'notAsked']
};
const SCREEN = { noEncoder: { hardwareEncoder: null }, noOcr: { ocr: [] }, screenUnavailable: { available: false, hardwareEncoder: null, ocr: [], monitors: 2 } };
const MISTRAL_MEETINGS = { provider: 'mistral', endpoint: MISTRAL_AUDIO, model: REALTIME_MODEL, keySaved: true };
const consentOf = (provider, mode) => ({ provider, host: `api.${provider}.ai`, mode });
const NO_MODEL = { models: { nemotron: { stage: 'missing', location: null, path: null, removable: false } } };
const SPEAKERS = {
  ready: {}, off: { meetings: { liveSpeakers: false } }, platform: { platform: 'linux', forced: { reason: 'platform' } }, runtime: { forced: { reason: 'runtime' } },
  cpu: { forced: { reason: 'cpu', missing: ['bmi2'], cpu: { avx2: true, fma: true, f16c: true, bmi2: false } } },
  notPublished: { ...NO_MODEL, platform: 'macos', forced: { reason: 'notPublished' } }, model: NO_MODEL,
  runtimeFailed: { forced: { reason: 'runtimeFailed',
    detail: 'LoadLibraryExW failed for C:\\Users\\you\\AppData\\Local\\Programs\\Rukoo Voice\\nemo_speech\\nemo_speech_asr_c.dll: The specified module could not be found. (os error 126)' } },
  modelDamaged: { forced: { reason: 'modelDamaged',
    detail: 'Checksum mismatch for Nemotron-3-Diarization.q8_0.gguf: expected 08456d9e…c7a3a1, got 5e01…9b2c. Remove the model and download it again.' } },
  // No Mistral key at all: one key serves every feature on Mistral.
  key: { meetings: { ...MISTRAL_MEETINGS, keySaved: false, consent: consentOf('mistral', 'stream') },
    config: { apiKeys: { mistral: { saved: false } }, rewriting: { keySaved: false } } },
  consent: { meetings: { ...MISTRAL_MEETINGS, consent: null } },
  mistral: { meetings: { ...MISTRAL_MEETINGS, consent: consentOf('mistral', 'stream') } },
  stopped: { forced: { live: [{ meeting: 'm-20261030-171203-4f2a', mode: 'nemotron', state: 'failed', speakers: 3, reason: null, workerPid: null }] } }
};
const MEETING_MODELS = {
  realtime: { meetings: { ...MISTRAL_MEETINGS, consent: consentOf('mistral', 'stream') } }, orukeet: { meetings: { ...ORUKEET, keySaved: false, consent: null } },
  batch: { meetings: { ...MISTRAL_MEETINGS, model: 'voxtral-mini-latest', consent: consentOf('mistral', 'windows') } }
};
// 'agreed' becomes the pyannoteAI agreement the settings need once the meeting model is known (diarizationConsentFor).
const PYANNOTE = { diarizationProvider: 'pyannote', diarizationEndpoint: PYANNOTE_ENDPOINT, diarizationModel: 'precision-3', diarizationKeySaved: true,
  diarizationConsent: 'agreed' };
const DIARIZATIONS = {
  nemotron: { meetings: NEMOTRON }, pyannote: { meetings: PYANNOTE }, 'pyannote-nokey': { meetings: { ...PYANNOTE, diarizationKeySaved: false } },
  'pyannote-noconsent': { meetings: { ...PYANNOTE, diarizationConsent: null } }, 'pyannote-batch': { meetings: { ...PYANNOTE, diarizationConsent: consentOf('pyannote', 'batch') } }
};
const FILLED = { service: 'upcloud', endpoint: 'https://example.upcloudobjects.com', region: 'europe-1', bucket: 'my-meetings', prefix: 'rukoo-voice',
  accessKeyId: 'example-access-key', secretSaved: true, tested: true };
const UNEXPORTED_KEY = { exists: true, id: '0f1e2d3c', exported: false };
const PULLED = { at: NOW - 4 * MIN, running: false, error: null };
const FAILING_SYNC = {
  state: 'failing', waiting: 41, waitingBytes: 39.2 * MB, oldestWaiting: NOW - 26 * 60 * MIN, lastUpload: NOW - 26 * 60 * MIN, failingSince: NOW - 26 * 60 * MIN, lost: 3,
  lastError: { at: NOW - 2 * MIN, code: 'auth', message: 'HTTP 403 from example.upcloudobjects.com: SignatureDoesNotMatch. The request signature we calculated does not match the signature you provided.' }
};
const SYNC_STATES = {
  on: {}, live: { state: 'live', waiting: 3, waitingBytes: 2.9 * MB, oldestWaiting: NOW - 40_000, lastUpload: NOW - 20_000 },
  retrying: { state: 'retrying', waiting: 14, waitingBytes: 13.4 * MB, oldestWaiting: NOW - 25 * MIN, lastUpload: NOW - 26 * MIN, failingSince: NOW - 25 * MIN, key: UNEXPORTED_KEY,
    lastError: { at: NOW - 30_000, code: 'network', message: 'Connection refused (os error 10061) connecting to example.upcloudobjects.com:443.' } },
  failing: FAILING_SYNC, paused: { ...FAILING_SYNC, state: 'paused', lost: 0 },
  unavailable: { available: false, state: 'paused', lastUpload: null, key: { exists: false, id: null, exported: false },
    lastError: { at: NOW - 3 * MIN, code: 'failed', message: 'queue.db has schema version 2, from a newer Voice' } },
  key: { state: 'key', key: UNEXPORTED_KEY },
  'key-denied': { state: 'key', waiting: 3, key: { ...UNEXPORTED_KEY, exists: false, exported: true },
    lastError: { at: NOW - MIN, code: 'key_denied', message: "macOS didn't allow Voice to read its encryption key in the login keychain (error -128). Choose Try again in Settings > Storage, then Always Allow when macOS asks." } },
  unlocking: { state: 'unlocking', lastError: null }, restore: { lastUpload: null, restore: { state: 'available', available: 2, done: 0, total: 0, error: null } },
  'restore-failed': { lastUpload: null,
    restore: { state: 'failed', available: 1, done: 1, total: 2, error: 'The disk has less room than Voice keeps free, so it stopped before "Weekly".' } },
  pulled: { pull: PULLED }, pulling: { pull: { ...PULLED, at: NOW - 6 * MIN, running: true } },
  'pull-failed': { pull: { ...PULLED, at: NOW - 9 * MIN, error: 'The bucket answered with 503 Service Unavailable.' } }, cached: { pull: PULLED }
};
// Returns whether this computer already uploaded with its own key, which makes it refuse to import another one.
function setupSync(state, name) {
  if (name === '1') name = 'on';
  const config = state.config.storage.sync;
  if (name === 'tested') Object.assign(config, FILLED);
  if (!Object.hasOwn(SYNC_STATES, name)) return false;
  Object.assign(config, FILLED, { enabled: true, tested: name !== 'paused' });
  Object.assign(state.sync, { state: 'idle', lastUpload: NOW - 4 * MIN, key: { ...UNEXPORTED_KEY, exported: true } }, structuredClone(SYNC_STATES[name]));
  if (name === 'unavailable') state.features.sync = false;
  if (name === 'cached') {
    config.cache = 'gb20';
    state.storage.cacheBytes = 18.4e9;
  }
  return ['on', 'live', 'retrying', 'failing', 'paused'].includes(name);
}
const SYNC_FIELDS = ['service', 'endpoint', 'region', 'bucket', 'prefix', 'accessKeyId'];
const SYNC_CHOICES = { service: ['service', ['upcloud', 'r2', 'other']], retention: ['retention', ['keep', 'days365', 'days90']], cache: ['cache limit', ['gb2', 'gb5', 'gb20']] };
const PARAM_PATCHES = [['speakers', SPEAKERS, 'ready'], ['meetingModel', MEETING_MODELS, 'orukeet'], ['diarization', DIARIZATIONS, 'nemotron']];
const RESTORABLE = [
  { id: 'm-20261020-093000-a1b2', title: 'Design review', startedAt: NOW - 10 * 1440 * MIN, duration: 2_700_000 },
  { id: 'm-20261023-140000-c3d4', title: 'Weekly', startedAt: NOW - 7 * 1440 * MIN, duration: 1_800_000 }
];
const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };
const secure = (url) => url.startsWith('https://') || LOOPBACK.test(url);
const pyannoteHost = (m) => hostOf(m.diarizationEndpoint || PYANNOTE_ENDPOINT);
const builtIn = (m) => m.provider === 'mistral' && String(m.model).startsWith(REALTIME);
const diarizationMode = (m) => (m.liveSpeakers && !builtIn(m) ? 'stream' : 'batch');
const diarizationConsentFor = (m) => ({ provider: 'pyannote', host: pyannoteHost(m), mode: diarizationMode(m) });
function diarizationConsentState(m, mode) {
  const host = pyannoteHost(m);
  if (m.diarizationProvider !== 'pyannote' || LOOPBACK_HOSTS.includes(host)) return { state: 'not_needed', mode: null, host: null };
  const c = m.diarizationConsent;
  const agreed = Boolean(c) && c.provider === 'pyannote' && c.host === host && (mode === 'stream' ? c.mode === 'stream' : ['batch', 'stream'].includes(c.mode));
  return { state: agreed ? 'granted' : 'required', mode, host };
}
function pyannoteReason(m, mode) {
  if (!m.diarizationKeySaved) return 'key';
  if (!secure(m.diarizationEndpoint || PYANNOTE_ENDPOINT) || !PYANNOTE_MODELS.includes(m.diarizationModel || 'precision-3')) return 'config';
  return diarizationConsentState(m, mode).state === 'required' ? 'consent' : null;
}
function speakersState(state, forced) {
  const m = state.config.meetings;
  const mistral = builtIn(m), cloud = m.diarizationProvider === 'pyannote', installed = state.models.nemotron.stage === 'installed';
  const streamConsent = m.consent?.provider === 'mistral' && m.consent.host === hostOf(m.endpoint) && m.consent.mode === 'stream';
  const nemotron = forced.reason || (installed ? null : 'model');
  const reason = !m.liveSpeakers ? 'off' : mistral ? (!m.keySaved ? 'key' : streamConsent ? null : 'consent') : cloud ? pyannoteReason(m, 'stream') : nemotron;
  const postMeetingReason = cloud ? pyannoteReason(m, 'batch') : nemotron;
  const both = [reason, postMeetingReason];
  return {
    engine: mistral ? 'mistral' : cloud ? 'pyannote' : 'nemotron', builtIn: mistral, ready: reason === null,
    localSupported: !['platform', 'cpu', 'notPublished'].includes(forced.reason), reason, detail: forced.detail && both.includes(forced.reason) ? forced.detail : null,
    missing: both.includes('cpu') ? forced.missing || [] : [], cpu: forced.cpu || { avx2: true, fma: true, f16c: true, bmi2: true, neon: false, dotprod: false, fp16: false },
    runtime: !forced.reason && installed ? { location: 'voice', commit: '97a15af', gpu: Boolean(forced.gpu) } : null, live: forced.live || [],
    postMeetingEngine: cloud ? 'pyannote' : 'nemotron', postMeetingReady: postMeetingReason === null, postMeetingReason,
    consent: diarizationConsentState(m, diarizationMode(m)), batchConsent: diarizationConsentState(m, 'batch')
  };
}
export function createMock(params) {
  const state = baseState();
  const forcedSpeakers = {};
  const apply = ({ forced, meetings, ...patch } = {}) => { merge(state, patch); merge(state.config.meetings, meetings); merge(forcedSpeakers, forced); };
  for (const patch of [].concat(SCENARIOS[params.get('scenario')])) apply(patch);
  if (params.get('platform') === 'macos') {
    const [microphone, inputMonitoring, accessibility, screenRecording] = PERMISSIONS[params.get('permissions')] || PERMISSIONS.mixed;
    apply({ platform: 'macos', config: { dictation: { hotkey: 'right alt', rewriteHotkey: 'right command' } },
      permissions: { microphone, systemAudio: 'unknown', inputMonitoring, accessibility, screenRecording }, callSound: null });
  }
  const listed = (params.get('features') || '').split(',').filter(Boolean);
  for (const name of Object.keys(state.features)) state.features[name] = params.get('later') === '1' || listed.includes(name);
  for (const [name, patch] of Object.entries(SCREEN)) if (params.get(name) === '1') merge(state.screen, patch);
  if (Object.keys(SCREEN).some((name) => params.get(name) === '1')) state.features.screen = true;
  for (const [name, table, fallback] of PARAM_PATCHES) if (params.get(name)) apply({ ...(table[params.get(name)] || table[fallback]), features: { speakers: true } });
  if (state.config.meetings.diarizationConsent === 'agreed') state.config.meetings.diarizationConsent = diarizationConsentFor(state.config.meetings);
  let pyannoteKey = state.config.meetings.diarizationKeySaved ? PYANNOTE_GOOD_KEY : '';
  state.speakers = speakersState(state, forcedSpeakers);
  if (state.platform === 'macos') {
    const moved = Object.values(state.models).filter((model) => model.location === 'ownkey');
    for (const model of moved) Object.assign(model, { location: 'voice', removable: true, path: `${MAC_DATA}/models/${folderOf(model.id)}` });
    apply({ storage: { folder: `${MAC_DATA}/meetings` }, rukoo: { discoveryPath: `${MAC_DATA}/bridge.json` } });
  }
  if (params.has('sync')) state.features.sync = true;
  state.sync.available = state.features.sync;
  let ownUploads = setupSync(state, params.get('sync'));
  const forced = { theme: params.get('theme'), locale: params.get('lang') };
  const handlers = [], pageHandlers = [], calls = [], slow = {};
  let downloadTimer = 0, syncTimer = 0, protectedWindow = false, eventFirst = params.get('eventFirst') === '1', dictationChosen = false;
  Object.assign(window, { __settingsMockCalls: calls, __settingsMockSlow: slow, __settingsMockProtected: () => protectedWindow });
  // For dev/check.js: the app bringing an open Settings window forward for a page (API.md, settings://page).
  window.__settingsMockOpenPage = (name) => pageHandlers.forEach((handler) => handler({ page: name }));
  const resolve = () => {
    const { theme, language } = state.config.ui;
    state.theme = theme !== 'system' ? theme : ['light', 'dark'].includes(forced.theme) ? forced.theme : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    state.locale = language !== 'system' ? language : ['nl', 'en'].includes(forced.locale) ? forced.locale : navigator.language.startsWith('nl') ? 'nl' : 'en';
  };
  resolve();
  // dictation.firstSetup as the engine works it out: dictation not chosen yet, still on Orukeet, and no key anywhere.
  const firstSetup = () => !dictationChosen && state.config.transcription.provider === 'orukeet' && !Object.values(state.config.apiKeys).some((k) => k.saved) &&
    !KEY_FORMS.some((target) => state.config[target].keySaved) && !state.config.meetings.diarizationKeySaved;
  const snapshot = () => { state.speakers = speakersState(state, forcedSpeakers); state.dictation.firstSetup = firstSetup(); return structuredClone(state); };
  const emit = () => { state.seq += 1; const copy = snapshot(); handlers.forEach((handler) => handler(copy)); };
  const changed = () => { emit(); return null; };
  window.__settingsMockState = snapshot;
  window.__settingsMockSend = (next) => handlers.forEach((handler) => handler(structuredClone(next)));
  window.__settingsMockEdit = (change, { emit: send = true } = {}) => { change(state); if (send) emit(); };
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const fail = (code, message) => { throw { code, message }; };
  const getPath = (key) => key.split('.').reduce((o, p) => o?.[p], state.config);
  const setPath = (key, value) => { const parts = key.split('.'); const last = parts.pop(); parts.reduce((o, p) => o[p], state.config)[last] = value; };
  function syncOn(on) {
    clearInterval(syncTimer);
    if (!on) { state.sync.state = 'off'; return; }
    if (!state.sync.key.exists) state.sync.key = { exists: true, id: '00000000', exported: false };
    Object.assign(state.sync, { state: 'uploading', waiting: 5, waitingBytes: 4.8 * MB, oldestWaiting: Date.now() });
    syncTimer = setInterval(() => {
      if (!state.config.storage.sync.enabled) return clearInterval(syncTimer);
      ownUploads = true;
      state.sync.waiting -= 1;
      Object.assign(state.sync, { waitingBytes: state.sync.waiting * 0.96 * MB, lastUpload: Date.now() });
      if (state.sync.waiting <= 0) { Object.assign(state.sync, { state: 'idle', waiting: 0, waitingBytes: 0, oldestWaiting: null }); clearInterval(syncTimer); }
      emit();
    }, 400);
  }
  function syncUntested() {
    state.config.storage.sync.tested = false;
    if (state.config.storage.sync.enabled) { clearInterval(syncTimer); state.sync.state = 'paused'; }
  }
  function download(id) {
    const m = state.models[id];
    Object.assign(m, { stage: 'downloading', percent: 0, error: null });
    emit();
    clearInterval(downloadTimer);
    downloadTimer = setInterval(() => {
      if (m.stage === 'downloading') m.percent = Math.min(100, m.percent + 7);
      if (m.stage === 'downloading' && m.percent >= 100) Object.assign(m, { stage: 'verifying', percent: null });
      else if (m.stage === 'verifying') Object.assign(m, { stage: 'extracting', percent: null });
      else if (m.stage === 'extracting') {
        Object.assign(m, { stage: 'installed', percent: null, location: 'voice', removable: true, path: `${LOCAL}\\Rukoo Voice\\models\\${folderOf(id)}` });
        if (id === 'orukeet' && state.config.transcription.provider === 'orukeet') { m.active = 'unloaded'; state.dictation.status = 'ready'; }
        clearInterval(downloadTimer);
      }
      emit();
    }, 300);
  }
  // Dictation's status as the engine works it out from the provider, its key and the model.
  function dictationStatus() {
    const tr = state.config.transcription;
    if (tr.provider === 'orukeet') return state.models.orukeet.stage === 'installed' ? 'ready' : 'modelMissing';
    const needsKey = tr.provider !== 'custom' && !(tr.provider === 'ollama' && hostOf(tr.endpoint) !== 'ollama.com');
    return needsKey && !tr.keySaved ? 'noKey' : 'ready';
  }
  // Saves or removes a provider's key on API keys, for the forms that follow it: on that provider at one of its own hosts, without an own key, and with a
  // key exactly when the provider had one.
  function sharedKey(provider, saved) {
    const was = state.config.apiKeys[provider].saved;
    state.config.apiKeys[provider] = { saved };
    for (const form of KEY_FORMS.map((target) => state.config[target]))
      if (form.provider === provider && keyApplies(provider, form.endpoint) && !form.ownKey && form.keySaved === was) form.keySaved = saved;
    state.dictation.status = dictationStatus();
  }
  function saveDiarization(save) {
    const m = state.config.meetings;
    if (![true, false, null, undefined].includes(save.consent)) fail('invalid_value', 'consent is true, false or null.');
    if (![true, false, null, undefined].includes(save.liveSpeakers)) fail('invalid_value', 'liveSpeakers is true, false or null.');
    const live = typeof save.liveSpeakers === 'boolean' ? save.liveSpeakers : m.liveSpeakers;
    if (save.provider === 'nemotron') {
      Object.assign(m, { diarizationProvider: 'nemotron', diarizationEndpoint: '', diarizationModel: '', diarizationKeySaved: false, liveSpeakers: live });
      pyannoteKey = '';
      if (save.consent !== true) m.diarizationConsent = null;
      return changed();
    }
    if (save.provider !== 'pyannote') fail('invalid_value', `Unknown diarization provider ${save.provider}.`);
    const endpoint = String(save.endpoint || '').trim().replace(/\/+$/, '') || PYANNOTE_ENDPOINT;
    if (!secure(endpoint)) fail('invalid_value', 'The pyannoteAI endpoint must start with https://, or http:// to this computer.');
    const model = String(save.model || '').trim().toLowerCase() || PYANNOTE_MODELS[0];
    if (!PYANNOTE_MODELS.includes(model)) fail('invalid_value', `pyannoteAI has no model ${model}.`);
    const same = m.diarizationProvider === 'pyannote' && pyannoteHost(m) === hostOf(endpoint);
    if (save.apiKey !== null) pyannoteKey = String(save.apiKey);
    else if (!same) pyannoteKey = '';
    Object.assign(m, { diarizationProvider: 'pyannote', diarizationEndpoint: endpoint, diarizationModel: model, diarizationKeySaved: Boolean(pyannoteKey), liveSpeakers: live });
    if (save.consent === false || (save.consent !== true && !same)) m.diarizationConsent = null;
    else if (save.consent === true && diarizationConsentState(m, diarizationMode(m)).state === 'required') m.diarizationConsent = diarizationConsentFor(m);
    return changed();
  }
  function setSync(field, value) {
    const sync = state.config.storage.sync;
    if (field === 'secret') fail('invalid_value', 'Save the secret with settings_sync_save_secret.');
    if (field === 'secretSaved' || field === 'tested') fail('invalid_value', `storage.sync.${field} is read-only.`);
    if (field === 'enabled' && value === true && !sync.tested) fail('needs_test', 'Test the connection before you turn sync on.');
    if (Object.hasOwn(SYNC_CHOICES, field) && !SYNC_CHOICES[field][1].includes(value)) fail('invalid_value', `Unknown ${SYNC_CHOICES[field][0]} ${value}.`);
    if (field === 'endpoint' && value && !secure(value)) fail('invalid_value', 'The endpoint must start with https://, or http:// to this computer.');
    if (SYNC_FIELDS.includes(field) && sync[field] !== value) syncUntested();
    sync[field] = value;
    if (field === 'enabled') syncOn(value === true);
    return changed();
  }
  const commands = {
    settings_state: async () => {
      const answer = snapshot();
      if (eventFirst) { eventFirst = false; state.config.dictation.readyChime = !state.config.dictation.readyChime; emit(); await wait(50); }
      return answer;
    },
    settings_rolling: ({ action }) => {
      const r = state.rolling;
      if (action === 'start' && r.meeting) fail('busy', 'Meeting in progress');
      if (action === 'save' && !r.bytes) fail('nothing_recorded', 'Nothing was recorded in the last 5 minutes.');
      if (action === 'start') Object.assign(r, { on: true, state: 'recording', bytes: 1.2e9, clips: true });
      if (action === 'stop') Object.assign(r, { on: false, state: 'off' });
      if (action === 'clear') r.bytes = 0;
      emit();
      return action === 'save' ? '2026-12-22_10-10-00_to_2026-12-22_10-15-00' : '';
    },
    settings_set: ({ key, value }) => {
      const roles = ['dictation.hotkey', 'dictation.rewriteHotkey', 'meetings.stopKey'];
      if (roles.includes(key) && value !== 'off' && roles.some((role) => role !== key && getPath(role) === value)) fail('same_key', `${value} is already in use`);
      if (key === 'dictation.startAtLogin' && state.devMode) fail('dev_mode', 'Autostart is never registered in development mode.');
      if (key.startsWith('storage.sync.')) return setSync(key.slice('storage.sync.'.length), value);
      setPath(key, value);
      if (key.startsWith('ui.')) resolve();
      return changed();
    },
    settings_save_provider: async ({ save }) => {
      window.__lastSave = structuredClone(save);
      await wait(save.provider === 'orukeet' ? 1200 : save.target === 'diarization' ? 300 : 500);
      if (save.target === 'diarization') return saveDiarization(save);
      if (save.provider !== 'orukeet' && (!save.endpoint || !save.model)) fail('need_endpoint_model', 'Choose an endpoint and model before saving.');
      if (save.provider !== 'orukeet' && save.model === 'fail') fail('failed', 'HTTP 401 from api.mistral.ai: Unauthorized. Check the API key.');
      const realtime = String(save.model).startsWith(REALTIME);
      if (save.target !== 'meetings' && realtime) fail('invalid_value', 'Realtime models work for meeting transcription only.');
      const target = state.config[save.target];
      // As the engine: a key the form keeps belongs to its provider at its server. At a provider's own host the form sends that provider's key from API keys,
      // and a key typed there becomes it; any other server's key is the form's.
      const same = target.provider === save.provider && serverOf(target.endpoint) === serverOf(save.endpoint);
      const shared = save.provider !== 'orukeet' && keyApplies(save.provider, save.endpoint);
      const keySaved = shared ? (same ? target.keySaved : state.config.apiKeys[save.provider].saved) : save.apiKey === null ? same && target.keySaved : Boolean(save.apiKey);
      Object.assign(target, { provider: save.provider, endpoint: save.endpoint, model: save.model, keySaved, ownKey: shared && same && Boolean(target.ownKey) });
      if (shared && save.apiKey) { sharedKey(save.provider, true); target.keySaved = true; }
      if (save.language) target.language = save.language;
      if (save.target === 'meetings') target.consent = save.consent ? { provider: save.provider, host: hostOf(save.endpoint), mode: realtime ? 'stream' : 'windows' } : null;
      if (save.target === 'transcription') {
        dictationChosen = true;
        const installed = state.models.orukeet.stage === 'installed';
        state.models.orukeet.active = save.provider === 'orukeet' && installed ? 'loaded' : null;
        state.dictation.status = save.provider === 'orukeet' ? (installed ? 'ready' : 'modelMissing') : target.keySaved ? 'ready' : 'noKey';
      }
      return changed();
    },
    settings_remove_key: ({ target }) => {
      if (target === 'sync') { state.config.storage.sync.secretSaved = false; syncUntested(); }
      else if (target === 'diarization') { state.config.meetings.diarizationKeySaved = false; pyannoteKey = ''; }
      else if (KEY_PROVIDERS.includes(target)) sharedKey(target, false);
      else if (KEY_FORMS.includes(target)) {
        // A feature drops the key it sends: a custom server's goes, and another one from before gives way to the key on API keys.
        const form = state.config[target];
        Object.assign(form, { keySaved: keyApplies(form.provider, form.endpoint) && state.config.apiKeys[form.provider].saved, ownKey: false });
        if (target === 'transcription') state.dictation.status = dictationStatus();
      } else fail('invalid_value', `Unknown key ${target}.`);
      return changed();
    },
    settings_save_key: ({ provider, key }) => {
      if (!KEY_PROVIDERS.includes(provider)) fail('invalid_value', `${provider} has no key in API keys.`);
      if (typeof key !== 'string' || !key.trim() || key.length > 1024 || /[\r\n]/.test(key)) fail('invalid_value', 'The key is one line of 1 to 1024 characters.');
      if (key.trim() === 'fail') fail('failed', "Voice couldn't save Settings: Access is denied. (os error 5)");
      sharedKey(provider, true);
      return changed();
    },
    settings_test_diarization: async ({ endpoint, apiKey }) => {
      await wait(400);
      const forcedCode = window.__settingsMockDiarizationTest || params.get('diarizationTest');
      const m = state.config.meetings;
      const url = String(endpoint || '').trim() || PYANNOTE_ENDPOINT;
      const host = hostOf(url);
      if (!secure(url)) fail('config', 'The pyannoteAI endpoint must start with https://, or http:// to this computer.');
      if (apiKey == null && (!m.diarizationKeySaved || m.diarizationProvider !== 'pyannote' || pyannoteHost(m) !== host)) fail('config', 'Enter the API key to test.');
      const forcedErrors = { network: `Connection refused (os error 10061) connecting to ${host}:443.`, timeout: `${host} didn't answer within 60 seconds.`,
        provider: 'pyannoteAI subscription or credits required.' };
      if (Object.keys(forcedErrors).includes(forcedCode)) fail(forcedCode, forcedErrors[forcedCode]);
      if ((apiKey == null ? pyannoteKey : apiKey) !== PYANNOTE_GOOD_KEY) fail('auth', `HTTP 401 from ${host}: Unauthorized. Check the API key.`);
      return { ok: true };
    },
    settings_list_models: async ({ request }) => {
      await wait(700);
      if (!request.endpoint) fail('config', 'Choose an endpoint first.');
      return MODELS[request.provider] || [];
    },
    settings_model: ({ model, action }) => {
      const m = state.models[model];
      if (action === 'download') download(model);
      if (action === 'cancel') { clearInterval(downloadTimer); Object.assign(m, { stage: 'missing', percent: null }); emit(); }
      if (action !== 'remove') return null;
      if (!m.removable) fail('not_removable', 'This model belongs to Ownkey; remove it in Ownkey.');
      const labelling = (forcedSpeakers.live || []).some((l) => l.mode === 'nemotron' && !['finished', 'failed', 'off'].includes(l.state));
      if (model === 'nemotron' && labelling) fail('busy', 'A meeting is labelling speakers with this model.');
      Object.assign(m, { stage: 'missing', location: null, path: null, removable: false });
      return changed();
    },
    settings_choose_folder: ({ purpose }) => {
      if (purpose === 'clips') {
        state.rolling.folder = 'D:\\Videos\\Replays'; state.rolling.clips = true;
        emit(); return state.rolling.folder;
      }
      if (purpose !== 'models') fail('invalid_value', "Meetings are kept in Voice's data folder in this version.");
      state.config.local.modelFolder = 'D:\\Models\\Voice';
      emit(); return 'D:\\Models\\Voice';
    },
    settings_open_folder: () => null,
    settings_open_link: () => null,
    settings_open_permission: () => null,
    settings_clean_preview: ({ preview }) => clean(preview.text, preview),
    settings_check_updates: async () => {
      await wait(900);
      state.updates = { state: 'upToDate', version: null };
      emit(); return structuredClone(state.updates);
    },
    settings_new_token: async () => { await wait(300); return null; },
    settings_import_ownkey: async () => {
      if (state.devMode) fail('dev_mode', 'In development, the import runs only with --import-ownkey <copy>.');
      await wait(600);
      state.ownkey.lastImport = Date.now();
      state.ownkey.report ||= baseState().ownkey.report;
      emit(); return structuredClone(state.ownkey.report);
    },
    settings_sync_test: async () => {
      await wait(600);
      const sync = state.config.storage.sync;
      if (!sync.secretSaved) fail('no_secret', 'No secret access key is saved for the bucket.');
      if (!sync.endpoint) fail('endpoint', 'The endpoint URL is empty.');
      if (!sync.bucket || sync.bucket === 'fail') fail('bucket', `HTTP 404 from ${hostOf(sync.endpoint)}: NoSuchBucket. The specified bucket does not exist.`);
      const paused = sync.enabled && !sync.tested;
      sync.tested = true;
      state.sync.otherKeys = sync.bucket === 'shared' ? 1 : 0;
      if (paused) syncOn(true);
      emit(); return { otherKeys: state.sync.otherKeys };
    },
    settings_sync_save_secret: ({ secret }) => {
      if (typeof secret !== 'string' || !secret || secret.length > 1024) fail('invalid_value', 'The secret is empty or longer than 1,024 characters.');
      state.config.storage.sync.secretSaved = true;
      syncUntested();
      return changed();
    },
    settings_sync_key: ({ action, code }) => {
      const key = state.sync.key;
      if ((action === 'show' || action === 'import') && state.sync.screenRecording) fail('recording_screen', 'A meeting records the screen.');
      if (action === 'show') {
        if (state.sync.state === 'key') fail('key', DPAPI_ERROR);
        if (!key.exists) state.sync.key = { exists: true, id: '00000000', exported: false };
        emit(); return { code: ZERO_CODE, id: state.sync.key.id };
      }
      if (action === 'saved') { key.exported = true; return changed(); }
      if (action === 'import') {
        if (!/^RKV1[0-9A-Z]{55}$/.test(String(code || '').toUpperCase().replace(/[\s-]/g, ''))) fail('invalid_value', "That isn't a recovery code.");
        if (ownUploads) fail('key_in_use', 'This computer uploaded meetings with its own key.');
        state.sync.key = { exists: true, id: '0f1e2d3c', exported: true };
        if (state.sync.state === 'key') state.sync.state = 'idle';
        emit(); return { id: state.sync.key.id };
      }
      if (action !== 'retry') return fail('invalid_value', `Unknown action ${action}.`);
      if (state.sync.state !== 'key' || state.sync.lastError?.code !== 'key_denied') return null;
      Object.assign(state.sync, { state: 'unlocking', lastError: null });
      emit();
      setTimeout(() => { Object.assign(state.sync, { state: 'idle', waiting: 0, key: { ...state.sync.key, exists: true } }); emit(); }, 300);
      return null;
    },
    settings_sync_key_copy: () => {
      if (!state.sync.key.exists) fail('not_found', 'There is no encryption key yet.');
      if (state.sync.state === 'key') fail('key', DPAPI_ERROR);
      return null;
    },
    settings_protect: ({ on }) => { protectedWindow = Boolean(on); return null; },
    settings_sync_restore: ({ action }) => {
      if (!state.config.storage.sync.enabled || !state.config.storage.sync.tested) fail('off', 'Sync is off.');
      if (action === 'list') return { meetings: structuredClone(RESTORABLE).slice(0, state.sync.restore.available) };
      if (action !== 'start') fail('invalid_value', `Unknown action ${action}.`);
      const total = state.sync.restore.available;
      state.sync.restore = { state: 'restoring', available: total, done: 0, total, error: null };
      emit();
      const timer = setInterval(() => {
        const r = state.sync.restore;
        r.done += 1;
        if (r.done >= r.total) { state.sync.restore = { state: 'done', available: 0, done: r.total, total: r.total, error: null }; clearInterval(timer); }
        emit();
      }, 500);
      return null;
    },
    settings_close: () => null
  };
  return {
    invoke: async (command, args = {}) => {
      calls.push([command, structuredClone(args)]);
      if (!(command in commands)) throw { code: 'unknown_command', message: `mock: unknown command ${command}` };
      if (slow[command]) await wait(slow[command]);
      return commands[command](args);
    },
    listen: async (name, handler) => {
      if (name === 'settings://state') handlers.push(handler);
      if (name === 'settings://page') pageHandlers.push(handler);
      return () => {};
    }
  };
}
