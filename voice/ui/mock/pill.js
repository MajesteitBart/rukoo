// Mock of the app's side of the pill, for pill.html?mock=<state in STATES>|dictation|meeting|cycle&theme=light|dark&lang=en|nl&edge=bottom|top&dev=1; never used inside the app.
// backdrop=1 draws a document behind the pill; hit=1 outlines where the app would put the stop and monitor windows.
const MINUTE = 60_000;
const meeting = (patch) => ({ state: 'recording', atMs: 12 * MINUTE + 4000, screen: 'off', compact: false, confirmStop: false, stopEnabled: true, rukooConnected: true, ...patch });
const meet = (notice, patch, extra) => ({ phase: 'meeting', notice, meeting: meeting(patch), ...extra });
const error = (notice, activity) => ({ phase: 'error', notice, activity });
const switchable = (screen) => ({ screen, screenSwitch: true });
export const STATES = {
  arming: { phase: 'arming' }, listening: { phase: 'listening' }, 'listening-sound': { phase: 'listening', level: true },
  'listening-edit': { phase: 'listening', activity: 'rewrite', level: true }, 'no-audio': { phase: 'listening', notice: 'pill.noAudio' },
  warning: { phase: 'warning', notice: 'pill.selectTextBox', level: true }, transcribing: { phase: 'transcribing' },
  'loading-model': { phase: 'transcribing', notice: 'pill.loadingModel' }, rewriting: { phase: 'rewriting', activity: 'rewrite' },
  inserted: { phase: 'inserted', words: 12 }, 'inserted-one': { phase: 'inserted', words: 1 }, rewrote: { phase: 'rewrote', activity: 'rewrite' },
  'nothing-heard': { phase: 'nothingHeard' }, 'error-offline': error('pill.error.offline'), 'error-no-key': error('pill.error.noKey'),
  'error-auth': error('pill.error.auth'), 'error-timeout': error('pill.error.timeout'), 'error-mic': error('pill.error.mic'), 'error-model': error('pill.error.model'),
  'error-model-missing': error('pill.error.modelMissing'), 'error-blocked': error('pill.error.blocked'), 'error-accessibility': error('pill.error.accessibility'),
  'error-select-text': error('pill.error.selectText', 'rewrite'), 'error-selection-too-long': error('pill.error.selectionTooLong', 'rewrite'),
  'error-generic': error('pill.error.generic'), 'meeting-recording': meet(), 'meeting-compact': meet(null, { compact: true }),
  'meeting-long': meet(null, { atMs: 62 * MINUTE + 31_000 }), 'meeting-paused': meet(null, { state: 'paused', atMs: 47 * MINUTE + 12_000 }),
  'meeting-confirm': meet(null, { confirmStop: true, compact: true }), 'meeting-hover': meet(null, { compact: true }, { pointer: { hover: true, pressed: false } }),
  'meeting-saving': meet(null, { state: 'processing', stopEnabled: false }), 'meeting-failed': meet('pill.meetingFailed', { state: 'failed', stopEnabled: false }),
  'meeting-mic-lost': meet('pill.micLost'), 'meeting-mic-back': meet('pill.micBack'), 'meeting-video-dropped': meet('pill.videoDropped.disk', switchable('video')),
  'meeting-video-dropped-encoder': meet('pill.videoDropped.encoder', switchable('video')), 'meeting-video-dropped-device': meet('pill.videoDropped.device', switchable('frames')),
  'meeting-frames-dropped': meet('pill.framesDropped.disk', { screen: 'frames' }), 'meeting-screen-failed': meet('pill.screenFailed', { screen: 'frames' }),
  'meeting-screen-permission': meet('pill.screenPermission', { screen: 'off' }), 'meeting-screen-stopped': meet('pill.screenStopped', { screen: 'off' }),
  'meeting-call-silent': meet('pill.callSilent'), 'meeting-screen-moved': meet('pill.screenMoved', switchable('frames'), { args: { name: 'DELL U2720Q' } }),
  'meeting-screen-button': meet(null, switchable('frames')), 'meeting-screen-off': meet(null, switchable('off')),
  'meeting-screen-change-failed': meet('pill.screenChangeFailed', switchable('off')),
  'meeting-screen-hover': meet(null, { ...switchable('video'), compact: true }, { pointer: { hover: true, pressed: false, target: 'screen' } }),
  'meeting-dictating': { phase: 'listening', level: true, meeting: meeting({ stopEnabled: false, compact: true }) },
  hidden: { phase: 'hidden', visible: false }
};
// A null entry starts the timeline again.
const DICTATION = [[0, 'arming'], [60, 'listening'], [700, 'listening-sound'], [3200, 'transcribing'], [4300, 'inserted'], [5000, 'hidden'], [6200, null]];
const MEETING = [[0, 'meeting-recording'], [4000, 'meeting-compact'], [6000, 'meeting-confirm'], [7600, 'meeting-saving'], [9800, 'hidden'], [11000, null]];
export function createMock(params) {
  const handlers = new Map();
  const emit = (name, payload) => (handlers.get(name) || []).forEach((handler) => handler(payload));
  const mode = params.get('mock') && params.get('mock') !== '1' ? params.get('mock') : 'listening';
  const base = { theme: params.get('theme') === 'light' ? 'light' : 'dark', locale: params.get('lang') === 'nl' ? 'nl' : 'en',
    edge: params.get('edge') === 'top' ? 'top' : 'bottom', dev: params.get('dev') === '1' };
  if (params.get('backdrop') === '1') document.documentElement.classList.add('backdrop');
  let seq = 0, current = null, levelOn = false, confirmTimer = 0;
  function snapshotFor(name) {
    const state = STATES[name] || STATES.listening;
    levelOn = !!state.level;
    return { seq: ++seq, visible: state.visible !== false, phase: state.phase, activity: state.activity || 'dictate',
      notice: state.notice ? { key: state.notice, args: { ...(state.args || {}) } } : null, words: state.words ?? null,
      meeting: state.meeting ? { ...state.meeting } : null, ...base };
  }
  const pointerAfter = (name, ms) => { const pointer = STATES[name]?.pointer; if (pointer) setTimeout(() => emit('pill://pointer', pointer), ms); };
  const show = (name) => { current = snapshotFor(name); emit('pill://snapshot', current); pointerAfter(name, 50); };
  const play = (timeline) => { const run = () => timeline.forEach(([at, name]) => setTimeout(() => (name ? show(name) : run()), at)); run(); };
  const started = performance.now();
  setInterval(() => {
    if (!levelOn) return;
    const s = (performance.now() - started) / 1000;
    const phrase = Math.max(0, Math.sin(s * 0.9) * 0.6 + 0.5);
    emit('pill://level', { level: Math.max(0, Math.min(1, phrase * (0.55 + 0.45 * Math.sin(s * 31) * Math.sin(s * 11.7)))) });
  }, 20);
  const targetOf = (e) => (e.target.closest?.('.stop') ? 'stop' : e.target.closest?.('.screen-btn') ? 'screen' : null);
  for (const [type, hover, pressed] of [['pointerover', true, false], ['pointerout', false, false], ['pointerdown', true, true]])
    document.addEventListener(type, (e) => targetOf(e) && emit('pill://pointer', { hover, pressed, target: targetOf(e) }));
  const screenMenu = { opened: 0 };
  const update = (patch) => { current = { ...current, seq: ++seq, meeting: { ...current.meeting, ...patch } }; emit('pill://snapshot', current); };
  document.addEventListener('pointerup', (e) => {
    const target = targetOf(e);
    if (!target || !current?.meeting) return;
    emit('pill://pointer', { hover: true, pressed: false, target });
    if (target === 'screen') { screenMenu.opened += 1; return; }
    clearTimeout(confirmTimer);
    if (current.meeting.confirmStop) { show('meeting-saving'); setTimeout(() => show('hidden'), 2200); return; }
    update({ confirmStop: true, compact: true });
    confirmTimer = setTimeout(() => update({ confirmStop: false }), 3000);
  });
  window.__pillMock = { emit, screenMenu };
  const hits = {};
  function drawHit(layout) {
    if (params.get('hit') !== '1') return;
    for (const name of ['button', 'screenButton']) {
      hits[name] ||= document.body.appendChild(Object.assign(document.createElement('div'), { className: 'hit-debug' }));
      const b = layout[name];
      hits[name].hidden = !b;
      if (b) Object.assign(hits[name].style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.width}px`, height: `${b.height}px` });
    }
  }
  const commands = {
    pill_snapshot: () => current,
    pill_ack: () => null,
    pill_layout: ({ layout }) => { window.__pillLayout = layout; drawHit(layout); return null; }
  };
  const names = Object.keys(STATES);
  const timelines = { dictation: DICTATION, meeting: MEETING, cycle: [...names.map((name, i) => [i * 1800, name]), [names.length * 1800, null]] };
  if (Object.hasOwn(timelines, mode)) play(timelines[mode]);
  else { current = snapshotFor(mode); pointerAfter(mode, 400); }
  return {
    invoke: async (command, args) => {
      if (!(command in commands)) throw new Error(`mock: unknown command ${command}`);
      return commands[command](args);
    },
    listen: async (name, handler) => {
      handlers.set(name, [...(handlers.get(name) || []), handler]);
      return () => handlers.set(name, (handlers.get(name) || []).filter((h) => h !== handler));
    }
  };
}
