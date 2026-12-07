// Mock of the app's side of Settings, for settings.html?mock=1. Not used inside the app. Paths and versions are
// made up; no real profile is read.
//
// settings.html?mock=1&page=<page>&theme=light|dark&lang=en|nl&scenario=<scenario>&later=1&features=<list>&sync=<sync>&eventFirst=1&platform=macos&permissions=<state>
//   <scenario>: default (set up, imported, Orukeet loaded), fresh (first start), busy (download running, Ownkey on
//   the same keys, Rukoo outdated), cloud (cloud meeting transcription without consent), failed (errors), dev
//   (development copy), nokey (dictation and rewriting on Mistral without a key, Orukeet not downloaded), ownkey
//   (everything on Mistral, rewriting and meetings with another key each from before keys were shared), cleared
//   (everything on Mistral, rewriting's key removed in an older Voice), ollama (rewriting with Ollama on this computer and
//   its own key, an Ollama cloud key on API keys), proxy (dictation on Mistral through a proxy without its key).
//   platform=macos shows the macOS Permissions group and the Mac key names; permissions=granted, denied, notAsked
//   or mixed (the default) picks the states the five rows show. System audio stays unknown, as it has no
//   public preflight.
//   later=1 turns every feature in state.features on; features=screen,speakers,sync turns on the ones listed.
//   speakers=ready|off|platform|cpu|runtime|runtimeFailed|model|modelDamaged|key|consent|mistral|stopped: Speaker labels
//   in that state, with the feature on.
//   meetingModel=realtime|batch|orukeet: the meeting model, Mistral's realtime model (speaker diarization built in),
//   Mistral's batch model or Orukeet (none built in), with the feature on.
//   diarization=nemotron|pyannote|pyannote-nokey|pyannote-noconsent|pyannote-batch: the diarization provider, with
//   the feature on: Nemotron; pyannoteAI with a key and the agreement the settings need; without a key; without an
//   agreement; with an agreement for uploads only. diarizationTest=network|timeout|provider makes Test connection fail
//   that way; otherwise it passes for the key "pk-ok", which a saved key is, and refuses any other.
//   <sync> turns the sync feature on and sets bucket sync: fresh (the default: nothing filled in), tested (filled in
//   and tested, still off), on (up to date), live (a meeting uploads), retrying (the bucket can't be reached), failing
//   (the bucket refuses, three files lost), paused (a new secret or field waits for Test connection, with files still
//   waiting), unavailable (the switch is on but the sync store didn't open), key (the encryption key can't be opened),
//   key-denied (macOS refused Voice the keychain item, with Try again), unlocking (waiting for the system to open the
//   key, the keychain dialog on macOS), restore (two meetings to restore), restore-failed (a restore that stopped),
//   pulled, pulling and pull-failed (the last look for meetings from the other computers), cached (media fetched back
//   from the bucket close to its limit).
//   1 means on. Test connection fails for the bucket "fail" and finds another key in the bucket "shared".
//   eventFirst=1: the first settings_state answers with the state from before a change whose event arrives first,
//   as the app can (for dev/check.js).
//   features=<comma list>: the features this Voice shows (screen, speakers, sync); later=1 turns on all of them.
//   noEncoder=1, noOcr=1, screenUnavailable=1: a computer without a hardware video encoder, without an OCR language,
//   or whose Windows can't capture the screen. Each turns on the screen feature too.

const MB = 1_000_000;
const MIN = 60_000;
const NOW = Date.UTC(2026, 9, 30, 15, 42);
// settings_sync_key's code in the mock is zeros, never a key: 11 groups of 5, as voice-sync writes them.
const ZERO_CODE = `RKV1-${Array(11).fill('00000').join('-')}`;

// Mistral's realtime models stream meetings.
const REALTIME = 'voxtral-mini-transcribe-realtime';
const REALTIME_MODEL = 'voxtral-mini-transcribe-realtime-3';

// pyannoteAI, as voice-core's speakers::pyannote has it.
const PYANNOTE_ENDPOINT = 'https://api.pyannote.ai/v1';
const PYANNOTE_MODELS = ['precision-3', 'precision-2', 'community-1'];
// The providers whose key is on the API keys page (API.md, providers.keys).
const KEY_PROVIDERS = ['openai', 'anthropic', 'google', 'mistral', 'ollama', 'openrouter'];
const KEY_FORMS = ['transcription', 'rewriting', 'meetings'];

// The hosts each provider's key from API keys may go to (API.md, providers.keyHosts).
const KEY_HOSTS = {
  openai: ['api.openai.com'],
  anthropic: ['api.anthropic.com'],
  google: ['generativelanguage.googleapis.com'],
  mistral: ['api.mistral.ai'],
  ollama: ['ollama.com'],
  openrouter: ['openrouter.ai']
};
// As voice-core's shared_key_applies: HTTPS to one of the provider's own hosts, on the default port.
function keyApplies(provider, endpoint) {
  try {
    const url = new URL(String(endpoint || '').trim());
    return url.protocol === 'https:' && !url.username && (url.port === '' || url.port === '443') && (KEY_HOSTS[provider] || []).includes(url.hostname);
  } catch {
    return false;
  }
}
const serverOf = (endpoint) => {
  try {
    const url = new URL(String(endpoint || '').trim());
    return `${url.protocol}//${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
  } catch {
    return '';
  }
};

const PROVIDERS = {
  keys: KEY_PROVIDERS,
  keyHosts: KEY_HOSTS,
  audio: [
    { id: 'openai', endpoints: ['https://api.openai.com/v1/audio/transcriptions'], streamingPrefix: null },
    { id: 'google', endpoints: ['https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent'], streamingPrefix: null },
    { id: 'mistral', endpoints: ['https://api.mistral.ai/v1/audio/transcriptions'], streamingPrefix: REALTIME, defaultModel: 'voxtral-mini-latest' },
    { id: 'custom', endpoints: ['http://localhost:1234/v1/audio/transcriptions'], streamingPrefix: null },
    { id: 'orukeet', endpoints: [], streamingPrefix: null }
  ],
  rewrite: [
    { id: 'openai', endpoints: ['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/chat/completions'] },
    { id: 'anthropic', endpoints: ['https://api.anthropic.com/v1/messages'] },
    { id: 'google', endpoints: ['https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent'] },
    { id: 'mistral', endpoints: ['https://api.mistral.ai/v1/chat/completions'], defaultModel: 'mistral-small-latest' },
    { id: 'ollama', endpoints: ['http://localhost:11434/api/chat', 'https://ollama.com/api/chat'] },
    { id: 'openrouter', endpoints: ['https://openrouter.ai/api/v1/chat/completions'] },
    { id: 'custom', endpoints: ['http://localhost:1234/v1/chat/completions'] }
  ],
  diarization: [
    { id: 'nemotron', local: true, endpoint: '', models: [], defaultModel: '', liveModel: null },
    { id: 'pyannote', local: false, endpoint: PYANNOTE_ENDPOINT, models: PYANNOTE_MODELS, defaultModel: 'precision-3', liveModel: 'live-1' }
  ]
};

// The mock's working pyannoteAI key; Test connection refuses any other.
const PYANNOTE_GOOD_KEY = 'pk-ok';

const MODELS = {
  mistral: ['voxtral-mini-latest', 'voxtral-small-latest', REALTIME_MODEL, 'mistral-small-latest', 'mistral-medium-latest'],
  openai: ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1', 'gpt-5.5-mini'],
  google: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  anthropic: ['claude-haiku-4-5', 'claude-sonnet-4-5'],
  openrouter: ['mistralai/mistral-small', 'openai/gpt-4o-mini'],
  ollama: ['llama3.2:3b', 'qwen2.5:7b'],
  // An OpenAI-compatible proxy in front of Mistral lists Mistral's ids.
  custom: ['voxtral-mini-latest', REALTIME_MODEL]
};

// Ownkey's filler lists and protection table (text_cleanup.py), for a preview close to what the app returns.
const FILLERS = {
  en: ['uh', 'uhh', 'um', 'umm', 'uhm', 'erm', 'er', 'mhm'],
  nl: ['uh', 'uhm', 'eh', 'ehm', 'euh', 'euhm', 'hm'],
  de: ['äh', 'ähm', 'ehm', 'hm', 'mh'],
  fr: ['euh', 'heu', 'hum'],
  es: ['eh', 'em', 'ehm', 'este']
};
const PROTECTED = { en: [], nl: ['er', 'este'], de: ['um', 'er', 'este'], fr: ['este'], es: ['er'] };

function clean(text, { enabled, languages, custom }) {
  if (!enabled) return text;
  const protectedWords = new Set(languages.flatMap((code) => PROTECTED[code] || []));
  const words = new Set();
  for (const code of languages) for (const word of FILLERS[code] || []) if (!protectedWords.has(word)) words.add(word);
  for (const word of String(custom || '').split(/[,\n]/)) if (word.trim()) words.add(word.trim().toLowerCase());
  if (!words.size) return text;
  const alternatives = [...words].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  let out = text.replace(new RegExp(`(^|[\\s,])(?:${alternatives})(?=[\\s,.!?]|$)[,]?`, 'giu'), '$1');
  out = out.replace(/\s{2,}/g, ' ').replace(/\s+([,.!?])/g, '$1').replace(/^[\s,]+/, '').replace(/,\s*,/g, ',');
  return out.replace(/(^|[.!?]\s+)(\p{Ll})/gu, (_, lead, c) => lead + c.toUpperCase());
}

function baseState() {
  return {
    seq: 1,
    version: '0.1.0',
    devMode: false,
    platform: 'windows',
    features: { screen: false, speakers: false, sync: false },
    theme: 'dark',
    locale: 'en',
    config: {
      dictation: { hotkey: 'right alt', rewriteHotkey: 'right ctrl', pasteMode: true, readyChime: false, startAtLogin: true },
      transcription: { provider: 'orukeet', endpoint: '', model: 'orukeet-onnx-int8', language: 'auto', keySaved: false, ownKey: false },
      local: { modelFolder: '', idleMinutes: 20 },
      dictionary: {
        vocabulary: ['Rukoo', 'Orukeet', 'Hermes', 'bvdm.ai', 'Keendoc'],
        corrections: [
          { from: 'rocco', to: 'Rukoo' },
          { from: 'own key', to: 'Ownkey' }
        ]
      },
      fillers: { enabled: true, languages: ['en', 'nl'], custom: '' },
      rewriting: {
        provider: 'mistral',
        endpoint: 'https://api.mistral.ai/v1/chat/completions',
        model: 'mistral-small-latest',
        keySaved: true,
        ownKey: false,
        auto: false,
        tone: 'auto',
        formatting: true,
        instructions: ''
      },
      meetings: {
        provider: 'orukeet',
        endpoint: '',
        model: 'orukeet-onnx-int8',
        keySaved: false,
        ownKey: false,
        consent: null,
        retention: 'days7',
        stopKey: 'off',
        screen: 'off',
        speakersGpu: false,
        liveSpeakers: true,
        diarizationProvider: 'nemotron',
        diarizationEndpoint: '',
        diarizationModel: '',
        diarizationKeySaved: false,
        diarizationConsent: null
      },
      ui: { language: 'system', theme: 'system', pillEdge: 'bottom', hidePillFromCapture: true },
      updates: { check: false },
      // Rewriting's Mistral key, which every feature on Mistral uses.
      apiKeys: Object.fromEntries(KEY_PROVIDERS.map((id) => [id, { saved: id === 'mistral' }])),
      storage: {
        sync: { enabled: false, service: 'upcloud', endpoint: '', region: '', bucket: '', prefix: '', accessKeyId: '', retention: 'keep', cache: 'gb5', secretSaved: false, tested: false, secret: '' }
      }
    },
    providers: PROVIDERS,
    dictation: { status: 'ready' },
    rukoo: { state: 'connected', clientVersion: '2.2.0', protocol: 1, port: 49821, discoveryPath: 'C:\\Users\\you\\AppData\\Local\\Rukoo Voice\\bridge.json', behind: 0 },
    models: {
      orukeet: {
        id: 'orukeet',
        name: 'Orukeet',
        sizeBytes: 487 * MB,
        stage: 'installed',
        percent: null,
        location: 'ownkey',
        path: 'C:\\Users\\you\\AppData\\Local\\Ownkey\\models\\orukeet-onnx-int8',
        removable: false,
        active: 'loaded',
        error: null
      },
      nemotron: {
        id: 'nemotron',
        name: 'Nemotron 3 Diarization',
        sizeBytes: 107 * MB,
        stage: 'installed',
        percent: null,
        location: 'ownkey',
        path: 'C:\\Users\\you\\AppData\\Local\\Ownkey\\models\\nemotron-3-diarization',
        removable: false,
        active: null,
        error: null
      }
    },
    // Worked out from the rest on every state (speakersState below).
    speakers: null,
    storage: { folder: 'C:\\Users\\you\\AppData\\Local\\Rukoo Voice\\meetings', usedBytes: 2.4e9, freeBytes: 182e9, cacheBytes: 0 },
    screen: { available: true, hardwareEncoder: 'NVIDIA H.264 Encoder MFT', ocr: ['nl-NL', 'en-US'], monitors: 2 },
    updates: { state: 'idle', version: null },
    ownkey: {
      running: false,
      keys: ['right alt', 'right ctrl'],
      configFound: true,
      configPath: '%APPDATA%\\Ownkey\\config.json',
      lastImport: NOW - 3 * 86_400_000,
      models: [
        { id: 'orukeet', name: 'Orukeet', sizeBytes: 487 * MB },
        { id: 'nemotron', name: 'Nemotron', sizeBytes: 107 * MB }
      ],
      report: {
        hotkeys: { dictation: 'right alt', rewrite: 'right ctrl' },
        transcription: { provider: 'orukeet', model: 'orukeet-onnx-int8', keyImported: false },
        rewriting: { provider: 'mistral', model: 'mistral-small-latest', keyImported: true },
        dictionary: { words: 5, corrections: 2 },
        fillers: { enabled: true, languages: ['en', 'nl'] },
        meetings: { provider: 'orukeet', keyImported: false, retention: 'days7', consent: false },
        skipped: ['summaries']
      }
    },
    sync: {
      available: false,
      state: 'off',
      waiting: 0,
      waitingBytes: 0,
      oldestWaiting: null,
      lastUpload: null,
      lastError: null,
      failingSince: null,
      lost: 0,
      screenRecording: false,
      key: { exists: false, id: null, exported: false },
      restore: { state: 'idle', available: 0, done: 0, total: 0, error: null },
      otherKeys: 0,
      pull: { at: null, running: false, error: null }
    }
  };
}

// Made-up bucket details; nothing here is a real bucket or key.
const FILLED = {
  service: 'upcloud',
  endpoint: 'https://example.upcloudobjects.com',
  region: 'europe-1',
  bucket: 'my-meetings',
  prefix: 'rukoo-voice',
  accessKeyId: 'example-access-key',
  secretSaved: true,
  tested: true
};

// Each returns whether this computer has uploaded with its own key, which refuses another key (API.md).
const SYNC_SCENARIOS = {
  fresh: () => false,
  tested: (s) => {
    Object.assign(s.config.storage.sync, FILLED);
    return false;
  },
  on: (s) => {
    Object.assign(s.config.storage.sync, FILLED, { enabled: true });
    Object.assign(s.sync, { state: 'idle', lastUpload: NOW - 4 * MIN, key: { exists: true, id: '0f1e2d3c', exported: true } });
    return true;
  },
  live: (s) => {
    SYNC_SCENARIOS.on(s);
    Object.assign(s.sync, { state: 'live', waiting: 3, waitingBytes: 2.9 * MB, oldestWaiting: NOW - 40_000, lastUpload: NOW - 20_000 });
    return true;
  },
  retrying: (s) => {
    SYNC_SCENARIOS.on(s);
    Object.assign(s.sync, {
      state: 'retrying',
      waiting: 14,
      waitingBytes: 13.4 * MB,
      oldestWaiting: NOW - 25 * MIN,
      lastUpload: NOW - 26 * MIN,
      failingSince: NOW - 25 * MIN,
      lastError: { at: NOW - 30_000, code: 'network', message: 'Connection refused (os error 10061) connecting to example.upcloudobjects.com:443.' },
      key: { exists: true, id: '0f1e2d3c', exported: false }
    });
    return true;
  },
  failing: (s) => {
    SYNC_SCENARIOS.on(s);
    Object.assign(s.sync, {
      state: 'failing',
      waiting: 41,
      waitingBytes: 39.2 * MB,
      oldestWaiting: NOW - 26 * 60 * MIN,
      lastUpload: NOW - 26 * 60 * MIN,
      failingSince: NOW - 26 * 60 * MIN,
      lastError: {
        at: NOW - 2 * MIN,
        code: 'auth',
        message: 'HTTP 403 from example.upcloudobjects.com: SignatureDoesNotMatch. The request signature we calculated does not match the signature you provided.'
      },
      lost: 3
    });
    return true;
  },
  paused: (s) => {
    SYNC_SCENARIOS.failing(s);
    s.config.storage.sync.tested = false;
    Object.assign(s.sync, { state: 'paused', lost: 0 });
    return true;
  },
  // The sync store didn't open while the switch is on: the engine leaves sync out of features and says why.
  unavailable: (s) => {
    SYNC_SCENARIOS.on(s);
    s.features.sync = false;
    Object.assign(s.sync, {
      available: false,
      state: 'paused',
      lastUpload: null,
      lastError: { at: NOW - 3 * MIN, code: 'failed', message: 'queue.db has schema version 2, from a newer Voice' },
      key: { exists: false, id: null, exported: false }
    });
    return false;
  },
  key: (s) => {
    SYNC_SCENARIOS.on(s);
    Object.assign(s.sync, { state: 'key', key: { exists: true, id: '0f1e2d3c', exported: false } });
    return false;
  },
  'key-denied': (s) => {
    SYNC_SCENARIOS.on(s);
    Object.assign(s.sync, {
      state: 'key',
      waiting: 3,
      lastError: {
        at: NOW - MIN,
        code: 'key_denied',
        message: "macOS didn't allow Voice to read its encryption key in the login keychain (error -128). Choose Try again in Settings > Storage, then Always Allow when macOS asks."
      },
      key: { exists: false, id: '0f1e2d3c', exported: true }
    });
    return false;
  },
  unlocking: (s) => {
    SYNC_SCENARIOS.on(s);
    Object.assign(s.sync, { state: 'unlocking', lastError: null });
    return false;
  },
  restore: (s) => {
    SYNC_SCENARIOS.on(s);
    Object.assign(s.sync, { lastUpload: null, restore: { state: 'available', available: 2, done: 0, total: 0, error: null } });
    return false;
  },
  'restore-failed': (s) => {
    SYNC_SCENARIOS.restore(s);
    s.sync.restore = { state: 'failed', available: 1, done: 1, total: 2, error: 'The disk has less room than Voice keeps free, so it stopped before "Weekly".' };
    return false;
  },
  // Meetings from the other computers: the last look a few minutes ago, one running, one that stopped.
  pulled: (s) => {
    SYNC_SCENARIOS.on(s);
    s.sync.pull = { at: NOW - 4 * MIN, running: false, error: null };
    return false;
  },
  pulling: (s) => {
    SYNC_SCENARIOS.on(s);
    s.sync.pull = { at: NOW - 6 * MIN, running: true, error: null };
    return false;
  },
  'pull-failed': (s) => {
    SYNC_SCENARIOS.on(s);
    s.sync.pull = { at: NOW - 9 * MIN, running: false, error: 'The bucket answered with 503 Service Unavailable.' };
    return false;
  },
  // Media fetched back from the bucket close to a 20 GB limit.
  cached: (s) => {
    SYNC_SCENARIOS.pulled(s);
    s.config.storage.sync.cache = 'gb20';
    s.storage.cacheBytes = 18.4e9;
    return false;
  }
};
SYNC_SCENARIOS['1'] = SYNC_SCENARIOS.on;

const SYNC_FIELDS = ['service', 'endpoint', 'region', 'bucket', 'prefix', 'accessKeyId'];
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;

const SCENARIOS = {
  default: () => {},
  fresh: (s) => {
    s.config.transcription = { provider: 'orukeet', endpoint: '', model: 'orukeet-onnx-int8', language: 'auto', keySaved: false, ownKey: false };
    s.config.dictionary = { vocabulary: [], corrections: [] };
    s.config.rewriting.keySaved = false;
    s.config.apiKeys.mistral.saved = false;
    s.dictation.status = 'modelMissing';
    s.rukoo = { ...s.rukoo, state: 'notRunning', clientVersion: null, protocol: null, behind: null };
    Object.assign(s.models.orukeet, { stage: 'missing', location: null, path: null, active: null });
    s.ownkey = { ...s.ownkey, lastImport: null, report: null, models: [] };
  },
  busy: (s) => {
    s.ownkey.running = true;
    s.dictation.status = 'loadingModel';
    s.rukoo = { ...s.rukoo, state: 'rukooOutdated', clientVersion: '2.1.2', protocol: null };
    s.config.local.modelFolder = 'D:\\Models\\Voice';
    Object.assign(s.models.orukeet, { stage: 'downloading', percent: 42, location: 'folder', path: 'D:\\Models\\Voice\\orukeet-onnx-int8', active: null, removable: false });
    s.updates = { state: 'available', version: '0.2.0' };
  },
  cloud: (s) => {
    s.config.transcription = { provider: 'openai', endpoint: 'https://api.openai.com/v1/audio/transcriptions', model: 'gpt-4o-mini-transcribe', language: 'nl', keySaved: true, ownKey: false };
    s.config.meetings = { ...s.config.meetings, provider: 'mistral', endpoint: 'https://api.mistral.ai/v1/audio/transcriptions', model: 'voxtral-mini-latest', keySaved: true, consent: null };
    s.config.apiKeys.openai.saved = true;
    s.config.rewriting.auto = true;
    Object.assign(s.models.orukeet, { active: null });
    s.ownkey.report.meetings = { provider: 'mistral', keyImported: true, retention: 'keep', consent: false };
    s.ownkey.report.transcription = { provider: 'openai', model: 'gpt-4o-mini-transcribe', keyImported: true };
  },
  failed: (s) => {
    s.dictation.status = 'noKey';
    s.rukoo = { ...s.rukoo, state: 'refused', clientVersion: null, protocol: null, behind: null };
    s.config.local.modelFolder = '';
    Object.assign(s.models.orukeet, {
      stage: 'failed',
      percent: null,
      location: null,
      path: null,
      active: null,
      error: 'Checksum mismatch for encoder.int8.onnx: expected 7f3a…c01e, got 0b9d…44a2. The download may be damaged; try again.'
    });
    s.updates = { state: 'failed', version: null };
  },
  // The tester's start: Mistral chosen for dictation, no key anywhere yet, and no Orukeet on this computer.
  nokey: (s) => {
    SCENARIOS.fresh(s);
    s.config.transcription = { provider: 'mistral', endpoint: 'https://api.mistral.ai/v1/audio/transcriptions', model: 'voxtral-mini-latest', language: 'auto', keySaved: false, ownKey: false };
    s.dictation.status = 'noKey';
    s.ownkey = { ...s.ownkey, configFound: false };
  },
  // A config from before keys were shared: three Mistral keys, two of them different from dictation's.
  ownkey: (s) => {
    s.config.transcription = { provider: 'mistral', endpoint: 'https://api.mistral.ai/v1/audio/transcriptions', model: 'voxtral-mini-latest', language: 'auto', keySaved: true, ownKey: false };
    s.config.rewriting.ownKey = true;
    s.config.meetings = {
      ...s.config.meetings,
      provider: 'mistral',
      endpoint: 'https://api.mistral.ai/v1/audio/transcriptions',
      model: 'voxtral-mini-latest',
      keySaved: true,
      ownKey: true,
      consent: { provider: 'mistral', host: 'api.mistral.ai', mode: 'windows' }
    };
    Object.assign(s.models.orukeet, { active: null });
  },
  // An older Voice removed rewriting's key; the Mistral key stays for the others.
  cleared: (s) => {
    SCENARIOS.ownkey(s);
    s.config.rewriting = { ...s.config.rewriting, keySaved: false, ownKey: false };
    s.config.meetings.ownKey = false;
  },
  // Ollama on this computer keeps its own key; the Ollama cloud key on API keys never goes there.
  ollama: (s) => {
    s.config.rewriting = { ...s.config.rewriting, provider: 'ollama', endpoint: 'http://localhost:11434/api/chat', model: 'llama3.2:3b', keySaved: true, ownKey: false };
    s.config.apiKeys.ollama.saved = true;
  },
  // A key on API keys can't reach a proxy: its key goes in the form.
  proxy: (s) => {
    s.config.transcription = { provider: 'mistral', endpoint: 'https://proxy.example.com/v1/audio/transcriptions', model: 'voxtral-mini-latest', language: 'auto', keySaved: false, ownKey: false };
    s.dictation.status = 'noKey';
  },
  dev: (s) => {
    s.devMode = true;
    s.version = '0.1.0-dev';
    s.config.dictation = { ...s.config.dictation, hotkey: 'f13', rewriteHotkey: 'f14', startAtLogin: false };
    s.rukoo.discoveryPath = 'E:\\Development\\rukoo\\tmp\\voice-dev\\bridge.json';
    s.storage.folder = 'E:\\Development\\rukoo\\tmp\\voice-dev\\meetings';
    s.ownkey = { ...s.ownkey, lastImport: null, report: null };
  }
};

// Speaker labels, ?speakers=<name>. `forced` is what the engine would find wrong with this computer.
const MISTRAL_MEETINGS = { provider: 'mistral', endpoint: 'https://api.mistral.ai/v1/audio/transcriptions', model: REALTIME_MODEL, keySaved: true };
const SPEAKER_SCENARIOS = {
  ready: () => {},
  off: (s) => {
    s.config.meetings.liveSpeakers = false;
  },
  platform: (s, forced) => {
    s.platform = 'linux';
    forced.reason = 'platform';
  },
  cpu: (s, forced) => {
    Object.assign(forced, { reason: 'cpu', missing: ['bmi2'], cpu: { avx2: true, fma: true, f16c: true, bmi2: false } });
  },
  runtime: (s, forced) => {
    forced.reason = 'runtime';
  },
  // macOS has no published NeMo runtime: no folder to look for, so no reinstall either.
  notPublished: (s, forced) => {
    s.platform = 'macos';
    forced.reason = 'notPublished';
    // A Mac that never ran Ownkey has no model either, which is when the page must not offer to
    // download one it can't use.
    Object.assign(s.models.nemotron, { stage: 'missing', location: null, path: null, removable: false });
  },
  runtimeFailed: (s, forced) => {
    forced.reason = 'runtimeFailed';
    forced.detail = 'LoadLibraryExW failed for C:\\Users\\you\\AppData\\Local\\Programs\\Rukoo Voice\\nemo_speech\\nemo_speech_asr_c.dll: The specified module could not be found. (os error 126)';
  },
  model: (s) => {
    Object.assign(s.models.nemotron, { stage: 'missing', location: null, path: null, removable: false });
  },
  modelDamaged: (s, forced) => {
    forced.reason = 'modelDamaged';
    forced.detail = 'Checksum mismatch for Nemotron-3-Diarization.q8_0.gguf: expected 08456d9e…c7a3a1, got 5e01…9b2c. Remove the model and download it again.';
  },
  key: (s) => {
    Object.assign(s.config.meetings, MISTRAL_MEETINGS, { keySaved: false, consent: { provider: 'mistral', host: 'api.mistral.ai', mode: 'stream' } });
    // No Mistral key at all: one key serves every feature on Mistral.
    s.config.apiKeys.mistral.saved = false;
    s.config.rewriting.keySaved = false;
  },
  consent: (s) => {
    Object.assign(s.config.meetings, MISTRAL_MEETINGS, { consent: null });
  },
  mistral: (s) => {
    Object.assign(s.config.meetings, MISTRAL_MEETINGS, { consent: { provider: 'mistral', host: 'api.mistral.ai', mode: 'stream' } });
  },
  stopped: (s, forced) => {
    forced.live = [{ meeting: 'm-20261030-171203-4f2a', mode: 'nemotron', state: 'failed', speakers: 3, reason: null, workerPid: null }];
  }
};

// Speaker diarization, ?diarization=<name>: the provider that labels when the meeting model doesn't, and diarizes
// finished meetings. Each turns the speakers feature on. The pyannoteAI agreement is set once the meeting model is
// known (diarizationConsentFor), so it matches what the settings need.
const DIARIZATION_SCENARIOS = {
  nemotron: (m) => Object.assign(m, { diarizationProvider: 'nemotron', diarizationEndpoint: '', diarizationModel: '', diarizationKeySaved: false, diarizationConsent: null }),
  pyannote: (m) => Object.assign(m, { diarizationProvider: 'pyannote', diarizationEndpoint: PYANNOTE_ENDPOINT, diarizationModel: 'precision-3', diarizationKeySaved: true, diarizationConsent: 'agreed' }),
  'pyannote-nokey': (m) => Object.assign(DIARIZATION_SCENARIOS.pyannote(m), { diarizationKeySaved: false }),
  'pyannote-noconsent': (m) => Object.assign(DIARIZATION_SCENARIOS.pyannote(m), { diarizationConsent: null }),
  // Agreed to uploads of finished meetings only, while live labels are on: the stream waits for a new agreement.
  'pyannote-batch': (m) => Object.assign(DIARIZATION_SCENARIOS.pyannote(m), { diarizationConsent: { provider: 'pyannote', host: 'api.pyannote.ai', mode: 'batch' } })
};

// The meeting model, ?meetingModel=<name>: Mistral's realtime model, which labels speakers itself, Mistral's batch
// model, or Orukeet. Each with its key and agreement, and the speakers feature on.
const MEETING_MODELS = {
  realtime: (m) => Object.assign(m, MISTRAL_MEETINGS, { consent: { provider: 'mistral', host: 'api.mistral.ai', mode: 'stream' } }),
  batch: (m) =>
    Object.assign(m, MISTRAL_MEETINGS, { model: 'voxtral-mini-latest', consent: { provider: 'mistral', host: 'api.mistral.ai', mode: 'windows' } }),
  orukeet: (m) => Object.assign(m, { provider: 'orukeet', endpoint: '', model: 'orukeet-onnx-int8', keySaved: false, consent: null })
};

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];
const builtIn = (m) => m.provider === 'mistral' && String(m.model).startsWith(REALTIME);
// What a pyannoteAI agreement must cover for these settings: `stream` while new meetings label live with pyannoteAI,
// else `batch` (API.md, settings_save_provider).
const diarizationMode = (m) => (m.liveSpeakers && !builtIn(m) ? 'stream' : 'batch');
const diarizationConsentFor = (m) => ({ provider: 'pyannote', host: hostOf(m.diarizationEndpoint || PYANNOTE_ENDPOINT), mode: diarizationMode(m) });

// speakers.consent and speakers.batchConsent: whether pyannoteAI may get audio in `mode`. A stream agreement covers
// uploads too.
function diarizationConsentState(m, mode) {
  const host = hostOf(m.diarizationEndpoint || PYANNOTE_ENDPOINT);
  if (m.diarizationProvider !== 'pyannote' || LOOPBACK_HOSTS.includes(host)) return { state: 'not_needed', mode: null, host: null };
  const c = m.diarizationConsent;
  const agreed = Boolean(c) && c.provider === 'pyannote' && c.host === host && (mode === 'stream' ? c.mode === 'stream' : ['batch', 'stream'].includes(c.mode));
  return { state: agreed ? 'granted' : 'required', mode, host };
}

// Why pyannoteAI can't run in `mode`, or null: its key, then its endpoint and model, then the agreement.
function pyannoteReason(m, mode) {
  if (!m.diarizationKeySaved) return 'key';
  const endpoint = m.diarizationEndpoint || PYANNOTE_ENDPOINT;
  if ((!endpoint.startsWith('https://') && !LOOPBACK.test(endpoint)) || !PYANNOTE_MODELS.includes(m.diarizationModel || 'precision-3')) return 'config';
  return diarizationConsentState(m, mode).state === 'required' ? 'consent' : null;
}

// SettingsState.speakers as the engine works it out (API.md).
function speakersState(state, forced) {
  const m = state.config.meetings;
  const mistral = builtIn(m);
  const cloud = m.diarizationProvider === 'pyannote';
  const installed = state.models.nemotron.stage === 'installed';
  const streamConsent = m.consent?.provider === 'mistral' && m.consent.host === hostOf(m.endpoint) && m.consent.mode === 'stream';
  // Nemotron on this computer: null when it can run, else why not.
  const nemotron = forced.reason || (installed ? null : 'model');
  let reason = null;
  if (!m.liveSpeakers) reason = 'off';
  // The stream needs the meeting key before the agreement matters.
  else if (mistral) reason = !m.keySaved ? 'key' : streamConsent ? null : 'consent';
  else if (cloud) reason = pyannoteReason(m, 'stream');
  else reason = nemotron;
  const postMeetingReason = cloud ? pyannoteReason(m, 'batch') : nemotron;
  return {
    engine: mistral ? 'mistral' : cloud ? 'pyannote' : 'nemotron',
    builtIn: mistral,
    ready: reason === null,
    localSupported: !['platform', 'cpu', 'notPublished'].includes(forced.reason),
    reason,
    detail: forced.detail && [reason, postMeetingReason].includes(forced.reason) ? forced.detail : null,
    missing: [reason, postMeetingReason].includes('cpu') ? forced.missing || [] : [],
    cpu: forced.cpu || { avx2: true, fma: true, f16c: true, bmi2: true, neon: false, dotprod: false, fp16: false },
    runtime: !forced.reason && installed ? { location: 'voice', commit: '97a15af', gpu: Boolean(forced.gpu) } : null,
    live: forced.live || [],
    postMeetingEngine: cloud ? 'pyannote' : 'nemotron',
    postMeetingReady: postMeetingReason === null,
    postMeetingReason,
    consent: diarizationConsentState(m, diarizationMode(m)),
    batchConsent: diarizationConsentState(m, 'batch')
  };
}

// The folders a Mac shows: Voice's own data folder, and no Ownkey anywhere. Only a model that sat in Ownkey's
// folder moves, so one that is missing stays missing.
const MAC_DATA = '/Users/you/Library/Application Support/Rukoo Voice';
function macosFolders(state) {
  for (const model of Object.values(state.models)) {
    if (model.location !== 'ownkey') continue;
    model.location = 'voice';
    model.removable = true;
    model.path = `${MAC_DATA}/models/${model.id === 'nemotron' ? 'nemotron-3-diarization' : 'orukeet-onnx-int8'}`;
  }
  state.storage.folder = `${MAC_DATA}/meetings`;
  state.rukoo.discoveryPath = `${MAC_DATA}/bridge.json`;
}

export function createMock(params) {
  const state = baseState();
  (SCENARIOS[params.get('scenario')] || SCENARIOS.default)(state);
  // A Mac shows the Permissions group, Mac key names and only the keys a Mac keyboard has. A
  // development copy there starts on the same keys as an installed one; F13 and F14 stay for Windows.
  if (params.get('platform') === 'macos') {
    state.platform = 'macos';
    state.config.dictation.hotkey = 'right alt';
    state.config.dictation.rewriteHotkey = 'right command';
    const states = {
      granted: { microphone: 'granted', systemAudio: 'unknown', inputMonitoring: 'granted', accessibility: 'granted', screenRecording: 'granted' },
      denied: { microphone: 'denied', systemAudio: 'unknown', inputMonitoring: 'denied', accessibility: 'denied', screenRecording: 'denied' },
      notAsked: { microphone: 'notAsked', systemAudio: 'unknown', inputMonitoring: 'denied', accessibility: 'denied', screenRecording: 'denied' },
      mixed: { microphone: 'granted', systemAudio: 'unknown', inputMonitoring: 'denied', accessibility: 'granted', screenRecording: 'notAsked' }
    };
    // macOS permissions, from the preflight calls, and what the last call taught; other platforms
    // have neither key (API.md).
    state.permissions = states[params.get('permissions')] || states.mixed;
    state.callSound = null;
  }
  // state.features as the engine builds it: every part with later=1, else those listed; a scenario parameter of
  // a feature (screen's, &speakers=, &sync=) turns that feature on too.
  const later = params.get('later') === '1';
  const listed = (params.get('features') || '').split(',').filter(Boolean);
  for (const name of Object.keys(state.features)) state.features[name] = later || listed.includes(name);
  if (params.get('noEncoder') === '1') state.screen.hardwareEncoder = null;
  if (params.get('noOcr') === '1') state.screen.ocr = [];
  if (params.get('screenUnavailable') === '1') state.screen = { available: false, hardwareEncoder: null, ocr: [], monitors: 2 };
  if (['noEncoder', 'noOcr', 'screenUnavailable'].some((name) => params.get(name) === '1')) state.features.screen = true;
  const forcedSpeakers = {};
  const speakers = params.get('speakers');
  if (speakers) {
    (SPEAKER_SCENARIOS[speakers] || SPEAKER_SCENARIOS.ready)(state, forcedSpeakers);
    state.features.speakers = true;
  }
  const meetingModel = params.get('meetingModel');
  if (meetingModel) {
    (MEETING_MODELS[meetingModel] || MEETING_MODELS.orukeet)(state.config.meetings);
    state.features.speakers = true;
  }
  const diarization = params.get('diarization');
  if (diarization) {
    (DIARIZATION_SCENARIOS[diarization] || DIARIZATION_SCENARIOS.nemotron)(state.config.meetings);
    state.features.speakers = true;
  }
  if (state.config.meetings.diarizationConsent === 'agreed') state.config.meetings.diarizationConsent = diarizationConsentFor(state.config.meetings);
  // The saved pyannoteAI key, which the app keeps and never shows the page: Test connection with the saved key uses it.
  let pyannoteKey = state.config.meetings.diarizationKeySaved ? PYANNOTE_GOOD_KEY : '';
  state.speakers = speakersState(state, forcedSpeakers);
  // A Mac has never run Ownkey: the models are in Voice's own folder, and nothing there is shared with Ownkey.
  if (state.platform === 'macos') macosFolders(state);
  if (params.has('sync')) state.features.sync = true;
  state.sync.available = state.features.sync;
  let ownUploads = params.has('sync') ? (SYNC_SCENARIOS[params.get('sync')] || SYNC_SCENARIOS.fresh)(state) : false;
  const forced = { theme: params.get('theme'), locale: params.get('lang') };
  const handlers = [];
  // For dev/check.js: the app bringing an open Settings window forward for a page (API.md, settings://page).
  const pageHandlers = [];
  window.__settingsMockOpenPage = (page) => pageHandlers.forEach((handler) => handler({ page }));
  let downloadTimer = 0;
  let syncTimer = 0;
  let protectedWindow = false;
  let eventFirst = params.get('eventFirst') === '1';
  // For dev/check.js: every command the page sent, with its arguments, as the app would receive them.
  const calls = [];
  window.__settingsMockCalls = calls;
  // For dev/check.js: commands that answer only after this many ms, as the app's do after a round trip.
  const slow = {};
  window.__settingsMockSlow = slow;
  window.__settingsMockProtected = () => protectedWindow;

  const resolve = () => {
    const ui = state.config.ui;
    state.theme = ui.theme === 'system' ? (forced.theme === 'light' ? 'light' : forced.theme === 'dark' ? 'dark' : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : ui.theme;
    state.locale = ui.language === 'system' ? (forced.locale === 'nl' ? 'nl' : forced.locale === 'en' ? 'en' : navigator.language.startsWith('nl') ? 'nl' : 'en') : ui.language;
  };
  resolve();

  // dictation.firstSetup as the engine works it out: dictation not chosen yet, still on Orukeet, and no key anywhere.
  let dictationChosen = false;
  const firstSetup = () =>
    !dictationChosen &&
    state.config.transcription.provider === 'orukeet' &&
    !Object.values(state.config.apiKeys).some((k) => k.saved) &&
    !KEY_FORMS.some((target) => state.config[target].keySaved) &&
    !state.config.meetings.diarizationKeySaved;
  const snapshot = () => {
    state.speakers = speakersState(state, forcedSpeakers);
    state.dictation.firstSetup = firstSetup();
    return structuredClone(state);
  };
  // For dev/check.js: what the app would hold now.
  window.__settingsMockState = snapshot;
  const emit = () => {
    state.seq += 1;
    const copy = snapshot();
    handlers.forEach((handler) => handler(copy));
  };
  // For dev/check.js: sends a state exactly as given, seq included, as a misbehaving app would.
  window.__settingsMockSend = (next) => handlers.forEach((handler) => handler(structuredClone(next)));
  // For dev/check.js: changes what the app holds, such as a meeting that starts recording the screen, and sends the
  // new state unless { emit: false }, which leaves the page behind the app, as a race would.
  window.__settingsMockEdit = (change, { emit: send = true } = {}) => {
    change(state);
    if (send) emit();
  };
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  // Tauri rejects a failed command with the command's error value; API.md defines it as { code, message }.
  const fail = (code, message) => {
    throw { code, message };
  };
  const setPath = (key, value) => {
    const parts = key.split('.');
    const last = parts.pop();
    parts.reduce((o, p) => o[p], state.config)[last] = value;
  };
  const getPath = (key) => key.split('.').reduce((o, p) => o?.[p], state.config);
  const host = (url) => {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return '';
    }
  };

  // Sync turned on uploads what is on this computer, newest first, then is up to date.
  function syncOn(on) {
    clearInterval(syncTimer);
    if (!on) {
      state.sync.state = 'off';
      return;
    }
    if (!state.sync.key.exists) state.sync.key = { exists: true, id: '00000000', exported: false };
    Object.assign(state.sync, { state: 'uploading', waiting: 5, waitingBytes: 4.8 * MB, oldestWaiting: Date.now() });
    syncTimer = setInterval(() => {
      if (!state.config.storage.sync.enabled) return clearInterval(syncTimer);
      ownUploads = true;
      state.sync.waiting -= 1;
      state.sync.waitingBytes = state.sync.waiting * 0.96 * MB;
      state.sync.lastUpload = Date.now();
      if (state.sync.waiting <= 0) {
        Object.assign(state.sync, { state: 'idle', waiting: 0, waitingBytes: 0, oldestWaiting: null });
        clearInterval(syncTimer);
      }
      emit();
    }, 400);
  }

  // What the engine does when the connection changes: uploads pause until Test connection passes again. The switch
  // stays on, and so does retention's hold.
  function syncUntested() {
    state.config.storage.sync.tested = false;
    if (state.config.storage.sync.enabled) {
      clearInterval(syncTimer);
      state.sync.state = 'paused';
    }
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
        const folder = id === 'nemotron' ? 'nemotron-3-diarization' : 'orukeet-onnx-int8';
        Object.assign(m, { stage: 'installed', percent: null, location: 'voice', removable: true, path: `C:\\Users\\you\\AppData\\Local\\Rukoo Voice\\models\\${folder}` });
        if (id === 'orukeet' && state.config.transcription.provider === 'orukeet') {
          m.active = 'unloaded';
          state.dictation.status = 'ready';
        }
        clearInterval(downloadTimer);
      }
      emit();
    }, 300);
  }

  const commands = {
    settings_state: async () => {
      const answer = snapshot();
      if (eventFirst) {
        eventFirst = false;
        state.config.dictation.readyChime = !state.config.dictation.readyChime;
        emit();
        await wait(50);
      }
      return answer;
    },
    settings_set: ({ key, value }) => {
      const roles = ['dictation.hotkey', 'dictation.rewriteHotkey', 'meetings.stopKey'];
      if (roles.includes(key) && value !== 'off' && roles.some((role) => role !== key && getPath(role) === value)) fail('same_key', `${value} is already in use`);
      if (key === 'dictation.startAtLogin' && state.devMode) fail('dev_mode', 'Autostart is never registered in development mode.');
      if (key.startsWith('storage.sync.')) return setSync(key.slice('storage.sync.'.length), value);
      setPath(key, value);
      if (key.startsWith('ui.')) resolve();
      emit();
      return null;
    },
    settings_save_key: ({ provider, key }) => {
      if (!KEY_PROVIDERS.includes(provider)) fail('invalid_value', `${provider} has no key in API keys.`);
      if (typeof key !== 'string' || !key.trim() || key.length > 1024) fail('invalid_value', 'The key is 1 to 1024 characters.');
      if (key.trim() === 'fail') fail('failed', "Voice couldn't save Settings: Access is denied. (os error 5)");
      sharedKey(provider, true);
      emit();
      return null;
    },
    settings_save_provider: async ({ save }) => {
      window.__lastSave = structuredClone(save);
      await wait(save.provider === 'orukeet' ? 1200 : save.target === 'diarization' ? 300 : 500);
      if (save.target === 'diarization') return saveDiarization(save);
      if (save.provider !== 'orukeet' && (!save.endpoint || !save.model)) fail('need_endpoint_model', 'Choose an endpoint and model before saving.');
      if (save.provider !== 'orukeet' && save.model === 'fail') fail('failed', 'HTTP 401 from api.mistral.ai: Unauthorized. Check the API key.');
      if (save.target !== 'meetings' && String(save.model).startsWith(REALTIME)) fail('invalid_value', 'Realtime models work for meeting transcription only.');
      const target = state.config[save.target];
      // A key the form keeps belongs to its provider at its server; a provider's own key goes only to its own hosts.
      const sameProvider = target.provider === save.provider && serverOf(target.endpoint) === serverOf(save.endpoint);
      const shared = save.provider !== 'orukeet' && keyApplies(save.provider, save.endpoint);
      Object.assign(target, { provider: save.provider, endpoint: save.endpoint, model: save.model });
      // As the engine: a provider on the API keys page brings its key; a custom server's key is the form's.
      if (shared) {
        target.keySaved = sameProvider ? target.keySaved : state.config.apiKeys[save.provider].saved;
        target.ownKey = sameProvider && target.ownKey;
        if (save.apiKey) {
          sharedKey(save.provider, true);
          target.keySaved = true;
        }
      } else {
        target.keySaved = save.apiKey === null ? sameProvider && target.keySaved : Boolean(save.apiKey);
        target.ownKey = false;
      }
      if (save.language) target.language = save.language;
      if (save.target === 'meetings') {
        const mode = String(save.model).startsWith(REALTIME) ? 'stream' : 'windows';
        target.consent = save.consent ? { provider: save.provider, host: host(save.endpoint), mode } : null;
      }
      if (save.target === 'transcription') {
        dictationChosen = true;
        state.models.orukeet.active = save.provider === 'orukeet' && state.models.orukeet.stage === 'installed' ? 'loaded' : null;
        state.dictation.status =
          save.provider === 'orukeet' ? (state.models.orukeet.stage === 'installed' ? 'ready' : 'modelMissing') : target.keySaved ? 'ready' : 'noKey';
      }
      emit();
      return null;
    },
    settings_remove_key: ({ target }) => {
      if (target === 'sync') {
        state.config.storage.sync.secretSaved = false;
        syncUntested();
      } else if (target === 'diarization') {
        state.config.meetings.diarizationKeySaved = false;
        pyannoteKey = '';
      } else if (KEY_PROVIDERS.includes(target)) sharedKey(target, false);
      else if (KEY_FORMS.includes(target)) {
        // A feature drops the key it sends: a custom server's goes, another one from before gives way to API keys'.
        const form = state.config[target];
        form.keySaved = keyApplies(form.provider, form.endpoint) && state.config.apiKeys[form.provider].saved;
        form.ownKey = false;
        if (target === 'transcription') state.dictation.status = dictationStatus();
      } else fail('invalid_value', `Unknown key ${target}.`);
      emit();
      return null;
    },
    // pyannoteAI's GET /test with the key: the typed one, or with null the saved one for the saved host. "pk-ok" is
    // the one key the mock accepts. &diarizationTest=<code>, or window.__settingsMockDiarizationTest, makes every test
    // fail with that code (network, timeout, provider).
    settings_test_diarization: async ({ endpoint, apiKey }) => {
      await wait(400);
      const forcedCode = window.__settingsMockDiarizationTest || params.get('diarizationTest');
      const m = state.config.meetings;
      const url = String(endpoint || '').trim() || PYANNOTE_ENDPOINT;
      if (!url.startsWith('https://') && !LOOPBACK.test(url)) fail('config', 'The pyannoteAI endpoint must start with https://, or http:// to this computer.');
      let key = apiKey;
      if (key == null) {
        const sameHost = m.diarizationProvider === 'pyannote' && hostOf(m.diarizationEndpoint || PYANNOTE_ENDPOINT) === hostOf(url);
        if (!m.diarizationKeySaved || !sameHost) fail('config', 'Enter the API key to test.');
        key = pyannoteKey;
      }
      if (forcedCode === 'network') fail('network', `Connection refused (os error 10061) connecting to ${hostOf(url)}:443.`);
      if (forcedCode === 'timeout') fail('timeout', `${hostOf(url)} didn't answer within 60 seconds.`);
      if (forcedCode === 'provider') fail('provider', 'pyannoteAI subscription or credits required.');
      if (key !== PYANNOTE_GOOD_KEY) fail('auth', `HTTP 401 from ${hostOf(url)}: Unauthorized. Check the API key.`);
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
      if (action === 'cancel') {
        clearInterval(downloadTimer);
        Object.assign(m, { stage: 'missing', percent: null });
        emit();
      }
      if (action === 'remove') {
        if (!m.removable) fail('not_removable', 'This model belongs to Ownkey; remove it in Ownkey.');
        const labelling = (forcedSpeakers.live || []).some((l) => l.mode === 'nemotron' && !['finished', 'failed', 'off'].includes(l.state));
        if (model === 'nemotron' && labelling) fail('busy', 'A meeting is labelling speakers with this model.');
        Object.assign(m, { stage: 'missing', location: null, path: null, removable: false });
        emit();
      }
      return null;
    },
    settings_choose_folder: ({ purpose }) => {
      // As the engine: Voice 0.1 keeps meetings in its data folder.
      if (purpose !== 'models') fail('invalid_value', "Meetings are kept in Voice's data folder in this version.");
      state.config.local.modelFolder = 'D:\\Models\\Voice';
      emit();
      return 'D:\\Models\\Voice';
    },
    settings_open_folder: () => null,
    settings_open_link: () => null,
    settings_open_permission: () => null,
    settings_clean_preview: ({ preview }) => clean(preview.text, preview),
    settings_check_updates: async () => {
      await wait(900);
      state.updates = { state: 'upToDate', version: null };
      emit();
      return structuredClone(state.updates);
    },
    settings_new_token: async () => {
      await wait(300);
      return null;
    },
    settings_import_ownkey: async () => {
      if (state.devMode) fail('dev_mode', 'In development, the import runs only with --import-ownkey <copy>.');
      await wait(600);
      state.ownkey.lastImport = Date.now();
      state.ownkey.report ||= baseState().ownkey.report;
      emit();
      return structuredClone(state.ownkey.report);
    },
    settings_sync_test: async () => {
      await wait(600);
      const sync = state.config.storage.sync;
      if (!sync.secretSaved) fail('no_secret', 'No secret access key is saved for the bucket.');
      if (!sync.endpoint) fail('endpoint', 'The endpoint URL is empty.');
      if (!sync.bucket || sync.bucket === 'fail') fail('bucket', `HTTP 404 from ${host(sync.endpoint)}: NoSuchBucket. The specified bucket does not exist.`);
      const paused = sync.enabled && !sync.tested;
      sync.tested = true;
      state.sync.otherKeys = sync.bucket === 'shared' ? 1 : 0;
      if (paused) syncOn(true);
      emit();
      return { otherKeys: state.sync.otherKeys };
    },
    settings_sync_save_secret: ({ secret }) => {
      if (typeof secret !== 'string' || !secret || secret.length > 1024) fail('invalid_value', 'The secret is empty or longer than 1,024 characters.');
      state.config.storage.sync.secretSaved = true;
      syncUntested();
      emit();
      return null;
    },
    settings_sync_key: ({ action, code }) => {
      const key = state.sync.key;
      if ((action === 'show' || action === 'import') && state.sync.screenRecording) fail('recording_screen', 'A meeting records the screen.');
      if (action === 'show') {
        if (state.sync.state === 'key') fail('key', 'Windows could not open master-key.bin (DPAPI error 0x8009000B).');
        if (!key.exists) state.sync.key = { exists: true, id: '00000000', exported: false };
        emit();
        return { code: ZERO_CODE, id: state.sync.key.id };
      }
      if (action === 'saved') {
        key.exported = true;
        emit();
        return null;
      }
      if (action === 'import') {
        const letters = String(code || '').toUpperCase().replace(/[\s-]/g, '');
        if (!/^RKV1[0-9A-Z]{55}$/.test(letters)) fail('invalid_value', "That isn't a recovery code.");
        if (ownUploads) fail('key_in_use', 'This computer uploaded meetings with its own key.');
        state.sync.key = { exists: true, id: '0f1e2d3c', exported: true };
        if (state.sync.state === 'key') state.sync.state = 'idle';
        emit();
        return { id: state.sync.key.id };
      }
      if (action === 'retry') {
        // As if the user chose Always Allow at once: unlocking, then up to date.
        if (state.sync.state === 'key' && state.sync.lastError?.code === 'key_denied') {
          Object.assign(state.sync, { state: 'unlocking', lastError: null });
          emit();
          setTimeout(() => {
            Object.assign(state.sync, { state: 'idle', waiting: 0, key: { ...state.sync.key, exists: true } });
            emit();
          }, 300);
        }
        return null;
      }
      return fail('invalid_value', `Unknown action ${action}.`);
    },
    settings_sync_key_copy: () => {
      if (!state.sync.key.exists) fail('not_found', 'There is no encryption key yet.');
      if (state.sync.state === 'key') fail('key', 'Windows could not open master-key.bin (DPAPI error 0x8009000B).');
      return null;
    },
    settings_protect: ({ on }) => {
      protectedWindow = Boolean(on);
      return null;
    },
    settings_sync_restore: ({ action }) => {
      if (!state.config.storage.sync.enabled || !state.config.storage.sync.tested) fail('off', 'Sync is off.');
      if (action === 'list') {
        return {
          meetings: [
            { id: 'm-20261020-093000-a1b2', title: 'Design review', startedAt: NOW - 10 * 1440 * MIN, duration: 2_700_000 },
            { id: 'm-20261023-140000-c3d4', title: 'Weekly', startedAt: NOW - 7 * 1440 * MIN, duration: 1_800_000 }
          ].slice(0, state.sync.restore.available)
        };
      }
      if (action !== 'start') fail('invalid_value', `Unknown action ${action}.`);
      const total = state.sync.restore.available;
      state.sync.restore = { state: 'restoring', available: total, done: 0, total, error: null };
      emit();
      const timer = setInterval(() => {
        const r = state.sync.restore;
        r.done += 1;
        if (r.done >= r.total) {
          state.sync.restore = { state: 'done', available: 0, done: r.total, total: r.total, error: null };
          clearInterval(timer);
        }
        emit();
      }, 500);
      return null;
    },
    settings_close: () => null
  };

  // settings_save_provider for the diarization target, with the engine's rules (API.md): Nemotron saves empty
  // settings and no key; pyannoteAI checks its endpoint and model (empty means Precision-3), keeps the saved key for
  // the same provider and host only, and with `consent: true` stores the agreement these settings need unless the
  // stored one covers it already, as a stream agreement covers uploads. `false` clears the agreement; `null` keeps it
  // for the same provider and host, like the key. `liveSpeakers` true or false saves the live switch in the same
  // commit, before the agreement's mode is worked out; `null` or no `liveSpeakers` keeps it. A refused save changes
  // nothing, the switch included.
  function saveDiarization(save) {
    const m = state.config.meetings;
    if (![true, false, null, undefined].includes(save.consent)) fail('invalid_value', 'consent is true, false or null.');
    if (![true, false, null, undefined].includes(save.liveSpeakers)) fail('invalid_value', 'liveSpeakers is true, false or null.');
    const live = typeof save.liveSpeakers === 'boolean' ? save.liveSpeakers : m.liveSpeakers;
    if (save.provider === 'nemotron') {
      Object.assign(m, { diarizationProvider: 'nemotron', diarizationEndpoint: '', diarizationModel: '', diarizationKeySaved: false, liveSpeakers: live });
      pyannoteKey = '';
      if (save.consent !== true) m.diarizationConsent = null;
      emit();
      return null;
    }
    if (save.provider !== 'pyannote') fail('invalid_value', `Unknown diarization provider ${save.provider}.`);
    const endpoint = String(save.endpoint || '').trim().replace(/\/+$/, '') || PYANNOTE_ENDPOINT;
    if (!endpoint.startsWith('https://') && !LOOPBACK.test(endpoint)) fail('invalid_value', 'The pyannoteAI endpoint must start with https://, or http:// to this computer.');
    const model = String(save.model || '').trim().toLowerCase() || PYANNOTE_MODELS[0];
    if (!PYANNOTE_MODELS.includes(model)) fail('invalid_value', `pyannoteAI has no model ${model}.`);
    const same = m.diarizationProvider === 'pyannote' && hostOf(m.diarizationEndpoint || PYANNOTE_ENDPOINT) === hostOf(endpoint);
    if (save.apiKey === null) {
      if (!same) pyannoteKey = '';
    } else pyannoteKey = String(save.apiKey);
    Object.assign(m, { diarizationProvider: 'pyannote', diarizationEndpoint: endpoint, diarizationModel: model, diarizationKeySaved: Boolean(pyannoteKey), liveSpeakers: live });
    if (save.consent === false) m.diarizationConsent = null;
    else if (save.consent === true) {
      if (diarizationConsentState(m, diarizationMode(m)).state === 'required') m.diarizationConsent = diarizationConsentFor(m);
    } else if (!same) m.diarizationConsent = null;
    emit();
    return null;
  }

  // Dictation's status as the engine works it out from the provider, its key and the model.
  function dictationStatus() {
    const tr = state.config.transcription;
    if (tr.provider === 'orukeet') return state.models.orukeet.stage === 'installed' ? 'ready' : 'modelMissing';
    const needsKey = tr.provider !== 'custom' && !(tr.provider === 'ollama' && host(tr.endpoint) !== 'ollama.com');
    return needsKey && !tr.keySaved ? 'noKey' : 'ready';
  }

  // Saves or removes a provider's key on the API keys page, for the forms that follow it: on that provider at one of its
  // own hosts, without an own key, and with a key exactly when there was one.
  function sharedKey(provider, saved) {
    const was = state.config.apiKeys[provider].saved;
    state.config.apiKeys[provider] = { saved };
    for (const target of KEY_FORMS) {
      const form = state.config[target];
      if (form.provider === provider && keyApplies(provider, form.endpoint) && !form.ownKey && form.keySaved === was) form.keySaved = saved;
    }
    state.dictation.status = dictationStatus();
  }

  // settings_set for storage.sync.*, with the engine's rules (API.md).
  function setSync(field, value) {
    const sync = state.config.storage.sync;
    if (field === 'secret') fail('invalid_value', 'Save the secret with settings_sync_save_secret.');
    if (field === 'secretSaved' || field === 'tested') fail('invalid_value', `storage.sync.${field} is read-only.`);
    if (field === 'enabled' && value === true && !sync.tested) fail('needs_test', 'Test the connection before you turn sync on.');
    if (field === 'service' && !['upcloud', 'r2', 'other'].includes(value)) fail('invalid_value', `Unknown service ${value}.`);
    if (field === 'retention' && !['keep', 'days365', 'days90'].includes(value)) fail('invalid_value', `Unknown retention ${value}.`);
    if (field === 'cache' && !['gb2', 'gb5', 'gb20'].includes(value)) fail('invalid_value', `Unknown cache limit ${value}.`);
    if (field === 'endpoint' && value && !value.startsWith('https://') && !LOOPBACK.test(value)) fail('invalid_value', 'The endpoint must start with https://, or http:// to this computer.');
    if (SYNC_FIELDS.includes(field) && sync[field] !== value) syncUntested();
    sync[field] = value;
    if (field === 'enabled') syncOn(value === true);
    emit();
    return null;
  }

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
