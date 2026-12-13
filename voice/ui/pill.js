// The pill renders the app's snapshots and nothing else: the Rust state machine decides the phase, the holds and
// when to hide (voice/ui/API.md). One snapshot is one complete state, so a stale piece of the previous one never flashes.
import { loadCatalogs, setLanguage, t } from './lib/i18n.js';
import { connect, invoke, listen } from './lib/bridge.js';
import { pillIcon } from './lib/icons.js';

const PHASES = new Set(['hidden', 'arming', 'listening', 'transcribing', 'rewriting', 'inserted', 'rewrote', 'nothingHeard', 'warning', 'error', 'meeting']);
const MEETING_STATES = new Set(['recording', 'paused', 'processing', 'done', 'failed']);
const SCREENS = new Set(['off', 'frames', 'video']);
const ERROR_NOTICES = new Set([
  'pill.error.selectText', 'pill.error.selectionTooLong', 'pill.error.offline', 'pill.error.noKey', 'pill.error.auth', 'pill.error.timeout',
  'pill.error.mic', 'pill.error.model', 'pill.error.modelMissing', 'pill.error.blocked', 'pill.error.accessibility', 'pill.error.generic'
]);
// A meeting notice's glyph and tone. The screen ones are orange when Voice stopped recording part of the screen.
const MEETING_NOTICES = {
  'pill.micLost': ['mic', 'orange'], 'pill.micBack': ['mic', 'green'], 'pill.callSilent': ['info', 'orange'],
  'pill.videoDropped.disk': ['screen', 'orange'], 'pill.videoDropped.encoder': ['screen', 'orange'], 'pill.videoDropped.device': ['screen', 'orange'],
  'pill.framesDropped.disk': ['screen', 'orange'], 'pill.screenFailed': ['screen', 'orange'], 'pill.screenPermission': ['screen', 'orange'],
  'pill.screenStopped': ['screen', 'orange'], 'pill.screenChangeFailed': ['screen', 'orange'], 'pill.screenMoved': ['screen', 'text2']
};
const NOTICES = new Set([...ERROR_NOTICES, ...Object.keys(MEETING_NOTICES), 'pill.noAudio', 'pill.loadingModel', 'pill.selectTextBox', 'pill.meetingFailed']);
// The Mac's longer notices need 260 px; elsewhere a label stays at 220 px, so the meeting buttons always fit.
const LABEL_MAX = /^Mac/.test(navigator.platform) ? 260 : 220;
const EXIT_MS = 140, LABEL_OUT_MS = 140, STOP_PADDING = 20;
// Ownkey's waveform (overlay-ui brand-waveform.tsx): rest heights, phase offsets and the level filter.
const BAR_REST = [0.4, 0.75, 1, 0.65, 0.45], BAR_PHASES = [0.0, 2.1, 4.4, 1.3, 3.2], WORK_SCALES = [0.38, 0.62, 0.96, 0.62, 0.38];
const SOUND_LEVEL = 0.05, ATTACK_MS = 90, RELEASE_MS = 160, QUIET_HOLD_MS = 250, REDUCED_STEP_MS = 250;
const stage = document.getElementById('stage');
const measurer = document.getElementById('measure');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let snapshot = null, receivedAt = 0, pill = null, level = 0, lastLayout = '', layoutQueued = false;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function isSnapshot(s) {
  if (!isObject(s) || !Number.isInteger(s.seq) || typeof s.visible !== 'boolean' || !PHASES.has(s.phase)) return false;
  if ((s.activity !== 'dictate' && s.activity !== 'rewrite') || (s.edge !== 'bottom' && s.edge !== 'top')) return false;
  if ((s.theme !== 'light' && s.theme !== 'dark') || typeof s.locale !== 'string') return false;
  if (s.notice != null && !(isObject(s.notice) && typeof s.notice.key === 'string')) return false;
  if (s.words != null && !Number.isInteger(s.words)) return false;
  const m = s.meeting;
  if (m == null) return true;
  if (!isObject(m) || !MEETING_STATES.has(m.state) || !Number.isFinite(m.atMs)) return false;
  if (['compact', 'confirmStop', 'stopEnabled', 'rukooConnected'].some((flag) => typeof m[flag] !== 'boolean')) return false;
  return (m.screen == null || SCREENS.has(m.screen)) && (m.screenSwitch == null || typeof m.screenSwitch === 'boolean');
}
function apply(next) {
  if (next == null) return;
  if (!isSnapshot(next)) return console.warn('pill: ignored a snapshot with an unexpected shape', next);
  if (snapshot && next.seq <= snapshot.seq) return;
  const themeChanged = !snapshot || snapshot.theme !== next.theme;
  snapshot = next; receivedAt = performance.now();
  if (themeChanged) applyTheme(next.theme);
  setLanguage(next.locale);
  stage.classList.toggle('edge-top', next.edge === 'top');
  render();
  // After the first frame that painted this snapshot; the app's watchdog repairs a window that never paints (#13).
  const { seq } = next;
  requestAnimationFrame(() => requestAnimationFrame(() => invoke('pill_ack', { seq }).catch(() => {})));
}
function applyTheme(theme) {
  const root = document.documentElement;
  root.classList.add('theme-switching');
  root.classList.toggle('light', theme === 'light');
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
}

const bars = (motion, tone) => ({ kind: 'bars', motion, tone });
const glyph = (name, size, tone) => ({ kind: 'icon', name, size, tone });
const text = (value, tone = 'text') => ({ text: value, tone });
const noticeOf = (s) => (s.notice?.key && NOTICES.has(s.notice.key) ? s.notice.key : null);
// A notice's own values, such as the monitor's name in pill.screenMoved. They reach the page only as textContent.
function noticeArgs(s) {
  const args = isObject(s.notice?.args) ? s.notice.args : {};
  return Object.fromEntries(Object.entries(args).filter(([, value]) => typeof value === 'string' || Number.isFinite(value)));
}
function viewOf(s) {
  const notice = noticeOf(s);
  const view = { indicator: { kind: 'none' }, label: null, time: null, screen: null, stop: null, error: false, dev: s.dev === true };
  const show = (indicator, key, tone, params) => Object.assign(view, { indicator, label: text(t(key, params), tone) });
  switch (s.phase) {
    case 'arming': show(bars('ripple', 'muted'), 'pill.arming'); break;
    case 'listening':
      if (notice === 'pill.noAudio') show(bars('breathe', 'orange'), 'pill.noAudio', 'muted');
      else show(bars('listen', 'orange'), s.activity === 'rewrite' ? 'pill.listeningEdit' : 'pill.listening');
      break;
    case 'warning': show(glyph('info', 14, 'orange'), notice && !ERROR_NOTICES.has(notice) ? notice : 'pill.selectTextBox'); break;
    case 'transcribing': show(bars('work', 'orange'), notice === 'pill.loadingModel' ? 'pill.loadingModel' : 'pill.transcribing'); break;
    case 'rewriting': show(bars('work', 'orange'), 'pill.rewriting'); break;
    case 'inserted': show(glyph('check', 16, 'green'), 'pill.inserted', 'text', { count: s.words ?? 0 }); break;
    case 'rewrote': show(glyph('check', 16, 'green'), 'pill.rewrote'); break;
    // Differs from Ownkey on purpose: an empty capture showed the green Done check although nothing was typed.
    case 'nothingHeard': view.label = text(t('pill.nothingHeard'), 'muted'); break;
    case 'error': show(glyph('x', 14, 'red'), ERROR_NOTICES.has(notice) ? notice : 'pill.error.generic', 'error'); break;
    case 'meeting': meetingView(s.meeting, notice, view, noticeArgs(s), show); break;
  }
  view.error = view.label?.tone === 'error';
  return view;
}
function meetingView(m, notice, view, args, show) {
  if (m.state === 'processing') return show(bars('work', 'muted'), 'pill.meeting.saving');
  if (m.state === 'failed') return show(glyph('x', 14, 'red'), 'pill.meetingFailed', 'error');
  const paused = m.state === 'paused';
  // The monitor button shows even when capture is off, so an audio-only meeting can start screen recording.
  Object.assign(view, { time: { paused }, stop: m.stopEnabled ? { confirm: m.confirmStop } : null, screen: m.screenSwitch === true ? {} : null });
  const [icon, tone] = MEETING_NOTICES[notice] || [];
  if (icon) show(glyph(icon, 14, tone), notice, 'text', icon !== 'screen' ? undefined : notice === 'pill.screenMoved' ? { name: String(args.name ?? '') } : args);
  // Paused never compacts, so a paused meeting isn't forgotten.
  else if (paused) show(glyph('pause', 12, 'text2'), 'pill.meeting.paused');
  else Object.assign(view, { indicator: { kind: 'dot' }, label: m.compact ? null : text(t('pill.meeting.recording')) });
}
const shown = (s) => s.visible && s.phase !== 'hidden' && !(s.phase === 'meeting' && (!s.meeting || s.meeting.state === 'done'));

function el(tag, className, attributes = {}) {
  const node = document.createElement(tag);
  node.className = className;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}
function render() {
  if (!shown(snapshot)) return hide();
  // A new state during the exit wins: the leaving pill goes at once and a fresh one pops in.
  if (pill?.leaving) drop(pill);
  const first = !pill;
  if (first) pill = create();
  const view = viewOf(snapshot);
  pill.view = view;
  pill.root.classList.toggle('is-error', view.error);
  setIndicator(view.indicator);
  setLabel(view.label, first);
  setTime(view.time);
  pill.dev.hidden = !view.dev;
  pill.dev.textContent = t('pill.dev');
  setButton(pill.screen, !!view.screen, 'pill.screenButton');
  setButton(pill.stop, !!view.stop, 'pill.stopButton');
  pill.stopLabel.textContent = t('pill.meeting.confirmStop');
  if (view.stop) {
    pill.stop.classList.toggle('confirm', view.stop.confirm);
    setWidth(pill.stop, view.stop.confirm ? confirmWidth() : 28, first);
  }
  pill.root.classList.toggle('has-stop', !!view.stop);
  pill.root.classList.toggle('has-screen', !!view.screen);
  syncLevelLoop();
  queueLayout();
}
function create() {
  const root = el('div', 'pill');
  // The stop and monitor buttons are pictures of buttons: the app puts native windows over them for the clicks.
  const parts = {
    ind: el('span', 'ind none'),
    slot: el('span', 'label-slot', { role: 'status', 'aria-live': 'polite' }),
    time: el('span', 'time', { 'aria-hidden': 'true', hidden: '' }),
    dev: el('span', 'dev', { hidden: '' }),
    screen: el('span', 'screen-btn', { role: 'img', hidden: '' }),
    stop: el('span', 'stop', { role: 'img', hidden: '' })
  };
  parts.screen.innerHTML = pillIcon('monitor', 15);
  parts.stop.innerHTML = `<span class="stop-ic">${pillIcon('stop', 10)}</span>`;
  const stopLabel = parts.stop.appendChild(el('span', 'stop-label'));
  root.append(...Object.values(parts));
  root.addEventListener('animationend', queueLayout);
  root.addEventListener('transitionend', queueLayout);
  stage.replaceChildren(root);
  const observer = new ResizeObserver(queueLayout);
  for (const node of [root, parts.stop, parts.screen]) observer.observe(node);
  return { root, ...parts, stopLabel, observer, indicatorKey: '', labelKey: null, leaving: false, timer: 0, view: null };
}
function drop(current) { current.observer.disconnect(); current.root.remove(); pill = null; }
function hide() {
  if (!pill || pill.leaving) return;
  const current = pill;
  current.leaving = true;
  clearTimeout(current.timer);
  current.root.classList.add('leaving');
  queueLayout();
  syncLevelLoop();
  setTimeout(() => { if (pill === current) drop(current); }, EXIT_MS);
}
function setIndicator(ind) {
  const key = JSON.stringify(ind);
  if (key === pill.indicatorKey) return;
  const before = pill.indicatorKey ? JSON.parse(pill.indicatorKey) : null;
  pill.indicatorKey = key;
  const node = pill.ind;
  node.className = `ind ${ind.kind === 'none' ? 'none' : ''} ${ind.tone ? `tone-${ind.tone}` : ''}`;
  node.style.setProperty('--w', `${ind.kind === 'bars' ? 24 : ind.kind === 'icon' ? ind.size : 12}px`);
  // Bars stay the same elements from Starting through Transcribing, so only their motion and color change.
  if (ind.kind === 'bars' && before?.kind === 'bars') {
    node.firstElementChild.className = `bars ${ind.motion}`;
    return resetBars();
  }
  if (ind.kind === 'bars') {
    const group = el('span', `bars ${ind.motion}`);
    BAR_REST.forEach((rest, i) => {
      const bar = group.appendChild(el('span', 'bar'));
      for (const [name, value] of [['--rest', rest], ['--i', i], ['--phase', BAR_PHASES[i]]]) bar.style.setProperty(name, String(value));
    });
    node.replaceChildren(group);
  } else if (ind.kind === 'icon') {
    node.innerHTML = pillIcon(ind.name, ind.size);
    if (ind.name === 'check') node.firstElementChild.classList.add('check');
  } else node.replaceChildren(...(ind.kind === 'dot' ? [el('span', 'rec-dot')] : []));
}
function measure(value) {
  measurer.textContent = value;
  return Math.min(LABEL_MAX, Math.ceil(measurer.getBoundingClientRect().width) + 1);
}
const confirmWidth = () => measure(t('pill.meeting.confirmStop')) + STOP_PADDING;
// The first width of an appearance comes with the pill's own entry, without a transition.
function setWidth(node, width, first) {
  if (first) node.style.transition = 'none';
  node.style.width = `${width}px`;
  if (first) { void node.offsetWidth; node.style.transition = ''; }
}
function setLabel(label, first) {
  const key = label ? `${label.tone}|${label.text}` : '';
  if (key === pill.labelKey) return;
  pill.labelKey = key;
  const slot = pill.slot;
  for (const old of slot.querySelectorAll('.label:not(.out)')) {
    old.classList.remove('in'); old.classList.add('out');
    setTimeout(() => old.remove(), LABEL_OUT_MS);
  }
  const width = label ? measure(label.text) : 0;
  if (label) {
    const span = slot.appendChild(el('span', `label ${label.tone === 'text' ? '' : label.tone} ${first ? '' : 'in'}`));
    span.textContent = label.text;
    span.style.width = `${width}px`;
  }
  pill.root.classList.toggle('compact', !label);
  setWidth(slot, width, first);
}
// Labels measured before Inter loaded come out short; measure again once it has.
function remeasure() {
  if (!pill || !pill.view) return;
  const label = pill.slot.querySelector('.label:not(.out)');
  if (label && pill.view.label) label.style.width = pill.slot.style.width = `${measure(pill.view.label.text)}px`;
  if (pill.view.stop?.confirm) pill.stop.style.width = `${confirmWidth()}px`;
}
function setButton(node, on, labelKey) {
  node.hidden = !on;
  node.setAttribute('aria-label', t(labelKey));
  if (!on) node.classList.remove('confirm', 'hover', 'pressed');
}

const pad = (n) => String(n).padStart(2, '0');
function clock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
// The meeting clock keeps running while paused (PROTOCOL.md); the app resends the snapshot every minute against drift.
const elapsed = () => snapshot.meeting.atMs + (performance.now() - receivedAt);
function setTime(time) {
  const node = pill.time;
  clearTimeout(pill.timer);
  node.hidden = !time;
  if (!time) return;
  node.classList.toggle('paused', time.paused);
  const tick = () => {
    if (!pill || pill.time !== node || !pill.view?.time) return;
    const ms = elapsed();
    node.textContent = clock(ms);
    pill.timer = setTimeout(tick, 1000 - (ms % 1000) + 5);
  };
  tick();
}

const restValues = () => BAR_REST.map(() => 0.35);
let loop = 0, stepTimer = 0, stepKind = '', workPhase = 0, values = restValues(), lastFrame = 0, quietSince = 0;
const liveBars = (motion) => (pill && !pill.leaving ? pill.ind.querySelector(`.bars.${motion}`) : null);
function resetBars() {
  values = restValues(); lastFrame = 0; workPhase = 0;
  for (const bar of pill.ind.querySelectorAll('.bar')) bar.style.transform = '';
  pill.ind.querySelector('.bars')?.classList.remove('sound');
}
function stopStepTimer() { clearInterval(stepTimer); stepTimer = 0; stepKind = ''; }
function syncLevelLoop() {
  const kind = liveBars('listen') ? 'listen' : liveBars('work') ? 'work' : '';
  if (kind === 'listen' && !reduced.matches) {
    stopStepTimer();
    if (!loop) loop = requestAnimationFrame(frame);
    return;
  }
  cancelAnimationFrame(loop); loop = 0;
  const stepping = kind === 'work' && reduced.matches ? '' : kind;
  if (stepping && stepping === stepKind) return;
  stopStepTimer();
  if (!stepping) return;
  const run = stepping === 'work' ? stepWork : step;
  stepKind = stepping;
  stepTimer = setInterval(run, REDUCED_STEP_MS);
  run();
}
// Ownkey's level formula: eased = level^0.8, a small per-bar wobble, and a one-pole filter that rises in 90ms and
// falls in 160ms. Brief dips under the threshold between words don't drop the bars back to breathing.
function frame(now) {
  loop = 0;
  const group = liveBars('listen');
  if (!group) return;
  const loud = level >= SOUND_LEVEL;
  if (loud) quietSince = 0;
  else if (!quietSince) quietSince = now;
  const sound = loud || now - quietSince < QUIET_HOLD_MS;
  if (sound !== group.classList.contains('sound')) {
    group.classList.toggle('sound', sound);
    if (sound) values = restValues();
    else for (const bar of group.children) bar.style.transform = '';
  }
  if (sound) {
    const dt = Math.min(64, lastFrame ? now - lastFrame : 16);
    const eased = Math.pow(clamp(level, 0, 1), 0.8);
    const seconds = now / 1000;
    [...group.children].forEach((bar, i) => {
      const target = (0.35 + 0.65 * eased) * (1 + 0.14 * eased * Math.sin(seconds * 7.3 + BAR_PHASES[i]));
      const tau = target > values[i] ? ATTACK_MS : RELEASE_MS;
      values[i] = clamp(values[i] + (target - values[i]) * (1 - Math.exp(-dt / tau)), 0.2, 1.12);
      bar.style.transform = `scaleY(${values[i].toFixed(3)})`;
    });
  }
  lastFrame = now;
  loop = requestAnimationFrame(frame);
}
// Reduced motion: three steps without interpolation, so the user still sees whether the microphone hears anything.
function step() {
  const group = liveBars('listen');
  if (!group) return;
  group.classList.add('sound');
  const scale = level < SOUND_LEVEL ? 0.35 : level < 0.4 ? 0.6 : 1;
  for (const bar of group.children) bar.style.transform = `scaleY(${scale})`;
}
// Working states step at 4 Hz instead of the display rate, so the compositor doesn't wake on every frame.
function stepWork() {
  const group = liveBars('work');
  if (!group) return;
  const n = WORK_SCALES.length;
  [...group.children].forEach((bar, i) => (bar.style.transform = `scaleY(${WORK_SCALES[(i + workPhase) % n]})`));
  workPhase = (workPhase + 1) % n;
}
reduced.addEventListener('change', () => { if (pill) resetBars(); syncLevelLoop(); });

function queueLayout() {
  if (layoutQueued) return;
  layoutQueued = true;
  requestAnimationFrame(() => { layoutQueued = false; reportLayout(); });
}
function box(node) {
  const r = node.getBoundingClientRect();
  const x = Math.floor(r.left), y = Math.floor(r.top);
  return { x, y, width: Math.ceil(r.right) - x, height: Math.ceil(r.bottom) - y };
}
// Where the app puts its native stop and monitor windows, in CSS pixels from the window's top left; null hides one.
function reportLayout() {
  const live = pill && !pill.leaving;
  const layout = { pill: live ? box(pill.root) : null, button: live && pill.view?.stop ? box(pill.stop) : null, screenButton: live && pill.view?.screen ? box(pill.screen) : null };
  const key = JSON.stringify(layout);
  if (key === lastLayout) return;
  lastLayout = key;
  invoke('pill_layout', { layout: { seq: snapshot?.seq ?? 0, ...layout } }).catch(() => {});
}

async function start() {
  await connect('pill');
  await loadCatalogs();
  measurer.style.fontFamily = getComputedStyle(document.body).fontFamily;
  document.fonts.load('500 12.5px Inter').then(remeasure, () => {});
  document.fonts.addEventListener('loadingdone', remeasure);
  await listen('pill://snapshot', apply);
  await listen('pill://level', (payload) => { if (payload && Number.isFinite(payload.level)) level = clamp(payload.level, 0, 1); });
  // target names the native window the pointer is over; an app from before the monitor button sends none.
  await listen('pill://pointer', (payload) => {
    if (!pill || !payload) return;
    const node = payload.target === 'screen' ? pill.screen : pill.stop;
    node.classList.toggle('hover', payload.hover === true);
    node.classList.toggle('pressed', payload.pressed === true);
  });
  apply(await invoke('pill_snapshot'));
  // Push events drive the hidden pill. Recover a missed transition when the native window returns.
  const recover = () => invoke('pill_snapshot').then(apply, () => {});
  window.addEventListener('focus', recover);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) recover(); });
}
start().catch((error) => console.error('pill: failed to start', error));
