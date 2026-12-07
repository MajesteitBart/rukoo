// End-to-end tests for the meeting view: the real app with the demo account, the fake agents (SEM_AGENT_FAKE=1) and a
// fake Rukoo Voice (test/fixtures/voice-server.js), paired through <SEM_DATA_DIR>/voice-bridge.json as voice/PROTOCOL.md
// says for a test profile. Nothing here reaches an installed Voice. Screenshots for review go to tmp/e2e-shots/meeting
// in the checkout, which Git ignores; each run replaces them.
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { tempDir, removeDir } = require('../tmp');
const { closeApp } = require('./close');
const { END_OF_LINE, END_OF_TEXT } = require('./keys');
const { FakeVoice, startVoiceServer, syntheticMedia, DEFAULTS, DIARIZATION } = require('../fixtures/voice-server');

const ROOT = path.join(__dirname, '..', '..');
const SHOTS = path.join(ROOT, 'tmp', 'e2e-shots', 'meeting');
// Electron hides windows from capture only on Windows and macOS (main.js protectWindows).
const CAN_HIDE = process.platform === 'win32' || process.platform === 'darwin';

let app;
let win;
let dataDir;
let voice;

// extra: more environment, such as SEM_VOICE_PLATFORM=darwin for a Rukoo that talks to Voice as on a Mac.
async function launch(size = [1500, 950], extra = {}) {
  // Media links live 4 s instead of 5 minutes, so a test sees one expire.
  const env = { ...process.env, SEM_DATA_DIR: dataDir, SEM_HIDDEN: '1', SEM_AGENT_FAKE: '1', SEM_AGENT_FAKE_SCALE: '0.5', SEM_MEDIA_LINK_TTL_MS: '4000', ...extra };
  delete env.ELECTRON_RUN_AS_NODE;
  // The pairing goes through the profile, never a path from the shell that started the tests.
  delete env.RUKOO_VOICE_BRIDGE;
  app = await electron.launch({ args: ['.'], cwd: ROOT, env });
  win = await app.firstWindow();
  await expect.poll(() => app.evaluate(() => Boolean(global.__semVoice))).toBe(true);
  await setSize(...size);
}

// Links the meeting on screen to a calendar event from the Link button beside "Calendar event", as a person does.
// Rukoo never links a meeting Voice starts by itself (#362).
async function linkTo(title) {
  await win.locator('.meeting [data-mt="event"]').click();
  await win.locator('.menu button', { hasText: title }).click();
  await expect(win.locator('.meeting .mt-event-title')).toHaveText(title, { timeout: 10000 });
}

const setSize = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);

// A window size and zoom the page has taken in before the test goes on. A Linux window manager applies them after
// setSize() and setZoomFactor() have returned, and Rukoo closes an open menu on every resize event (ui.js). A late one
// can close the Screen menu while it still says Loading (#313).
async function resizeTo(width, height, zoom = 1) {
  await setSize(width, height);
  await app.evaluate(({ BrowserWindow }, zoom) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(zoom), zoom);
  const taken = async () => {
    const { size, content, zoomFactor } = await app.evaluate(({ BrowserWindow }) => {
      const x = BrowserWindow.getAllWindows()[0];
      return { size: x.getSize(), content: x.getContentSize(), zoomFactor: x.webContents.getZoomFactor() };
    });
    if (size[0] !== width || size[1] !== height || Math.abs(zoomFactor - zoom) > 0.001) return false;
    const [w, h] = content;
    return win.evaluate(([w, h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1, [w / zoom, h / zoom]);
  };
  await expect.poll(taken).toBe(true);
  await win.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

const connected = () => app.evaluate(() => global.__semVoice.connected);
const isProtected = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isContentProtected()));
// What Rukoo last asked of each window (protectWindows in main.js), after watchProtection(); null for a window it
// asked nothing yet. For a Mac, where the window may not report what it was asked (#327, #329).
const askedProtection = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => (typeof w.__askedProtection === 'boolean' ? w.__askedProtection : null)));
const watchProtection = () =>
  app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) {
      const set = w.setContentProtection.bind(w);
      w.setContentProtection = (on) => {
        w.__askedProtection = on;
        return set(on);
      };
    }
  });

// ---------- demo screen frames ----------

// A small PNG encoder, so the fake Voice can send frame images without a file in the repository.
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function png(width, height, paint) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) raw.set(paint(x, y), y * stride + 1 + x * 3);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
// A demo slide in one accent colour: a title band, three lines of "text" and a bar chart. Nothing real.
function slide([r, g, b], bars) {
  const inside = (x, y, x0, y0, x1, y1) => x >= x0 && x < x1 && y >= y0 && y < y1;
  return png(480, 270, (x, y) => {
    if (y < 48) return [r, g, b];
    if (inside(x, y, 32, 78, 290, 90) || inside(x, y, 32, 108, 250, 120) || inside(x, y, 32, 138, 270, 150)) return [96, 102, 116];
    for (let i = 0; i < bars.length; i++) if (inside(x, y, 320 + i * 34, 230 - bars[i], 344 + i * 34, 230)) return [r, g, b];
    if (inside(x, y, 312, 230, 456, 232)) return [190, 194, 204];
    return [250, 250, 252];
  });
}
const SLIDES = [slide([52, 92, 196], [40, 70, 110, 150]), slide([24, 140, 104], [120, 90, 60, 100]), slide([196, 98, 40], [60, 140, 80, 120])];
const frameId = (at) => `f-${String(at).padStart(9, '0')}`;

// Voice 0.1 has no pause handler in the fixture; these answer as Voice does.
function voiceHandlers(v) {
  v.handlers['screen.get'] = function (args) {
    const started = this.events.find((e) => e.event === 'meeting.started' && e.meeting === args.meeting)?.data;
    const mode = this.events.filter((e) => e.event === 'mark' && e.meeting === args.meeting && e.data.kind === 'screen_mode').at(-1)?.data.label || started?.screen || 'off';
    return { screen: mode, state: mode === 'off' ? 'off' : 'recording', frames: mode !== 'off', video: mode === 'video', monitor: 'demo', monitors: [{ id: 'demo', name: 'Demo monitor', width: 1920, height: 1080, primary: true }] };
  };
  v.handlers['screen.set'] = function (args) {
    const at = this.events.filter((e) => e.meeting === args.meeting).reduce((at, e) => Math.max(at, e.data.at || e.data.end || 0), 0) + 1000;
    this.append('mark', args.meeting, { id: `screen-mode-${at}`, kind: 'screen_mode', at, until: null, track: 'screen', detail: 'user', label: args.screen });
    return { screen: args.screen };
  };
  v.handlers['meeting.pause'] = function (args) {
    if (this.status.recording !== args.meeting) return { error: { code: 'not_recording', message: 'Not recording.' } };
    this.append('meeting.state', args.meeting, { state: 'paused', at: 5000 });
    return {};
  };
  v.handlers['meeting.resume'] = function (args) {
    if (this.status.recording !== args.meeting) return { error: { code: 'not_recording', message: 'Not recording.' } };
    this.append('meeting.state', args.meeting, { state: 'recording', at: 6000 });
    return {};
  };
  // The frame at or before at, as Voice answers frame.get, with a demo slide for its image.
  v.handlers['frame.get'] = function (args) {
    const frames = this.events.filter((e) => e.event === 'frame' && e.meeting === args.meeting).map((e) => e.data);
    const f = frames.filter((x) => x.at <= args.at).sort((a, b) => b.at - a.at)[0];
    if (!f) return { error: { code: 'not_found', message: 'No frame at or before that time.' } };
    const n = frames.sort((a, b) => a.at - b.at).indexOf(f);
    return { frame: f, image: { type: 'image/png', data: SLIDES[n % SLIDES.length] } };
  };
}

test.beforeEach(async () => {
  dataDir = tempDir('rukoo-meeting-e2e-');
  voice = await startVoiceServer({ file: path.join(dataDir, 'voice-bridge.json') });
  voiceHandlers(voice);
  voice.writeDiscovery();
  await launch();
  await win.waitForSelector('.provider-grid');
  await win.click('[data-s="demo"]');
  await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
  await expect.poll(connected, { timeout: 10000 }).toBe(true);
});

test.afterEach(async () => {
  await closeApp(app);
  await voice.close();
  removeDir(dataDir);
});

// ---------- a scripted meeting ----------

const pid = (track, start) => `${track}-${String(start).padStart(9, '0')}`;

const MIC = { id: 'mic', track: 'mic', label: 'You' };
const CALL_1 = { id: 'call-1', track: 'call', label: 'Speaker 1' };
// A call voice as Voice's speaker labels send it: call-N, "Speaker N".
const callVoice = (n) => ({ id: `call-${n}`, track: 'call', label: `Speaker ${n}` });

// A meeting Voice starts on its own, as from its pill: the events Voice sends. screen: what it records of the screen.
// speakers: the voices it sends at the start; without speaker labels that is you and the whole call as one voice.
// Rukoo doesn't link it to a calendar event; a test that needs one calls linkTo().
function voiceStarts({ title = '', startedAt = Date.now(), context = null, screen = 'off', speakers = [MIC, CALL_1] } = {}) {
  const id = voice.meetingId();
  voice.append('meeting.started', id, { title, startedAt, tracks: ['mic', 'call'], screen, startedBy: 'voice', context });
  voice.append('meeting.state', id, { state: 'recording', at: 0 });
  // A status keeps the fields it had, the speaker labelling among them, as Voice's does.
  voice.append('status', null, { ...voice.status, recording: id, dictating: false });
  for (const s of speakers) voice.append('speaker', id, s);
  return id;
}

// One passage. push: false keeps it in Voice's log without sending it, as while Rukoo is away.
function say(id, track, start, text, { push = true, ...more } = {}) {
  return voice.append('passage', id, { id: pid(track, start), track, speaker: track === 'mic' ? 'mic' : 'call-1', start, end: start + 3000, text, revision: 1, dictation: false, language: 'en', ...more }, { push });
}

// A moment the screen changed, with the text Voice read on it.
function frameAt(id, at, text, { width = 1920, height = 1080, push = true } = {}) {
  return voice.append('frame', id, { id: frameId(at), at, width, height, text }, { push });
}

// The at of every frame.get Rukoo sent, in order.
const frameGets = () => voice.commands.filter((c) => c.command === 'frame.get').map((c) => c.args.at);

// The stand-up the demo calendar has every weekday at 09:30: today's while it isn't long past, else the next one.
function standupAt(now = new Date()) {
  const d = new Date(now);
  d.setHours(9, 30, 0, 0);
  const weekday = (x) => x.getDay() >= 1 && x.getDay() <= 5;
  if (!(weekday(d) && now.getHours() < 15)) {
    do d.setDate(d.getDate() + 1);
    while (!weekday(d));
  }
  return d.getTime();
}

// One minute into the demo calendar's "Quarterly planning follow-up", a 1:1 with Joris on next week's Thursday at
// 11:00: the same arithmetic as the demo's seed(). Always days ahead, so no other demo event is within reach of it.
function followUpAt(now = new Date()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 10);
  d.setHours(11, 1, 0, 0);
  return d.getTime();
}

const view = () => win.locator('.meeting');
const rows = () => win.locator('.meeting .mt-transcript .mt-passage');
const frame = (at) => win.locator(`.meeting .mt-frame[data-id="${frameId(at)}"]`);
const menu = () => win.locator('.menu');
const indicator = () => win.locator('.titlebar [data-meeting-indicator]');
const person = (id) => win.locator(`.meeting .mt-person[data-speaker="${id}"]`);
const pane = () => win.locator('.agentpane');
const transcript = () => win.locator('.agentpane .ap-transcript');
const input = () => win.locator('.agentpane .bui-pb__ta');
const chip = (label) => win.locator('.agentpane .bui-sugg__chip', { hasText: label });
const settled = () => pane().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

async function openMeetings() {
  await win.keyboard.press('Control+3');
  await expect(view()).toBeVisible();
  await expect(win.locator('[data-mode="meeting"]')).toHaveAttribute('aria-selected', 'true');
}

async function setTheme(theme) {
  await win.evaluate((t) => window.mail.call('updateSettings', { theme: t }), theme);
  await expect(win.locator('html')).toHaveClass(theme === 'light' ? /light/ : /^(?!.*light).*$/);
}

async function setLanguage(language) {
  await win.evaluate((l) => window.mail.call('updateSettings', { language: l }), language);
  await expect(win.locator('html')).toHaveAttribute('lang', language);
  await expect(win.locator('.titlebar-modes [data-mode="mail"] .mode-label')).toHaveText(language === 'nl' ? 'E-mail' : 'Mail');
}

async function shot(name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  // Let the last change paint before capturing the view.
  await win.waitForTimeout(400);
  await win.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

// ---------- tests ----------

test('rename keeps a local title across restart, validates length, and deletion keeps the chat', async () => {
  const id = voiceStarts({ title: 'Launch review' });
  say(id, 'call', 1000, 'We agreed to ship on Thursday.');
  await openMeetings();
  await win.keyboard.press('Control+j');
  await chip('Catch me up').click();
  await expect(transcript().locator('.bui-ub')).toHaveText('Catch me up');
  await expect(transcript().locator('[data-type="assistant"]').last()).toBeVisible();
  await win.keyboard.press('Control+j');
  await view().locator('[data-mt="rename"]').click();
  const title = () => view().locator('.mt-title-input');
  await title().fill('Cancelled title');
  await win.keyboard.press('Escape');
  await expect(view().locator('h1')).toHaveText('Launch review');
  await view().locator('[data-mt="rename"]').click();
  await title().fill('x'.repeat(201));
  await win.keyboard.press('Enter');
  await expect(title()).toBeVisible();
  await expect(win.locator('#toast')).toHaveText('Use a title of 1 to 200 characters.');
  await title().fill('Thursday launch');
  await win.keyboard.press('Enter');
  await expect(view().locator('h1')).toHaveText('Thursday launch');
  await expect(win.locator('.sidebar [data-mt-open]', { hasText: 'Thursday launch' })).toBeVisible();
  await view().locator('[data-mt="more"]').click();
  await expect(menu().getByText('Delete meeting')).toHaveCount(0);
  await win.keyboard.press('Escape');
  voice.append('meeting.state', id, { state: 'done', at: 5000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false });
  await expect(view().locator('[data-mt="stop"]')).toHaveCount(0);
  await closeApp(app);
  await launch();
  await expect.poll(connected).toBe(true);
  await openMeetings();
  await expect(view().locator('h1')).toHaveText('Thursday launch');
  const row = win.locator('.sidebar [data-mt-open]', { hasText: 'Thursday launch' });
  await row.click({ button: 'right' });
  await menu().getByText('Rename meeting', { exact: true }).click();
  await expect(title()).toBeFocused();
  await win.keyboard.press('Escape');
  await view().locator('[data-mt="more"]').click();
  await menu().getByText('Delete meeting', { exact: true }).click();
  await expect(win.locator('.dialog')).toContainText('Thursday launch');
  await expect(win.locator('.dialog')).toContainText('audio');
  await shot('meeting-delete-confirmation');
  await win.locator('.dialog .buttons button').first().click();
  await expect(view().locator('h1')).toHaveText('Thursday launch');
  await view().locator('[data-mt="more"]').click();
  await menu().getByText('Delete meeting', { exact: true }).click();
  await win.locator('.dialog .buttons .danger').click();
  await expect.poll(() => voice.commands.filter((c) => c.command === 'meeting.delete').length).toBe(1);
  await expect(win.locator('.sidebar [data-mt-open]')).toHaveCount(0);
  const retained = await app.evaluate(() => global.__semAgents.list().filter((c) => c.meeting));
  expect(retained).toHaveLength(1);
  expect(retained[0].meeting).toEqual({ id, title: 'Thursday launch', deleted: true });
  await win.keyboard.press('Control+j');
  await expect(pane().locator('.bui-entity__sub')).toHaveText('Meeting deleted');
  await shot('deleted-meeting-chat');
  await win.keyboard.press('Control+j');
  await closeApp(app);
  await launch();
  await expect.poll(connected).toBe(true);
  await openMeetings();
  await expect(win.locator('.sidebar [data-mt-open]')).toHaveCount(0);
});

test('screenshots: meeting rename, deletion and live screen menu in both languages and themes', async () => {
  const id = voiceStarts({ title: 'Thursday launch', screen: 'off' });
  say(id, 'call', 1000, 'The launch checklist is ready.');
  await openMeetings();
  for (const language of ['en', 'nl']) {
    await setLanguage(language);
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      await view().locator('[data-mt="rename"]').click();
      await view().locator('.mt-title-input').fill(language === 'en' ? 'Thursday launch planning' : 'Planning lancering donderdag');
      await shot(`rename-${theme}-${language}`);
      await win.keyboard.press('Escape');
      await view().locator('[data-mt="screen"]').click();
      await expect(menu().locator('button').first()).toHaveAttribute('aria-checked', 'true');
      await shot(`live-screen-off-${theme}-${language}`);
      await win.keyboard.press('Escape');
    }
  }
  await setLanguage('en');
  await setSize(980, 760);
  for (const zoom of [0.8, 2]) {
    await app.evaluate(({ BrowserWindow }, zoom) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(zoom), zoom);
    await view().locator('[data-mt="rename"]').click();
    await expect(view().locator('.mt-title-input')).toBeFocused();
    const bounds = await view().locator('.mt-title-input').evaluate((el) => ({ right: el.getBoundingClientRect().right, width: innerWidth }));
    expect(bounds.right).toBeLessThanOrEqual(bounds.width);
    // Electron's DevTools page screenshot can crop at non-default zoom; capture the whole window.
    await win.waitForTimeout(400);
    const bytes = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(path.join(SHOTS, `rename-narrow-zoom-${zoom}.png`), Buffer.from(bytes, 'base64'));
    await win.keyboard.press('Escape');
    await view().locator('[data-mt="screen"]').click();
    await expect(menu().locator('button').first()).toHaveAttribute('aria-checked', 'true');
    await win.keyboard.press('Escape');
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await setSize(1500, 950);
  voice.append('meeting.state', id, { state: 'done', at: 5000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false });
  await expect(view().locator('[data-mt="stop"]')).toHaveCount(0);
  for (const language of ['en', 'nl']) {
    await setLanguage(language);
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      await view().locator('[data-mt="more"]').click();
      await menu().getByText(language === 'en' ? 'Delete meeting' : 'Meeting verwijderen', { exact: true }).click();
      await shot(`delete-${theme}-${language}`);
      await win.keyboard.press('Escape');
    }
  }
});

test('screen modes can be enabled from an audio-only meeting, turned off and resumed while paused', async () => {
  const id = voiceStarts({ title: 'Weekly planning', screen: 'off' });
  await openMeetings();
  const state = () => app.evaluate(() => global.__semVoice.screenRecording());
  await expect.poll(state).toBe(false);
  for (const [mode, label] of [['frames', 'Frames'], ['off', 'Off'], ['video', 'Video']]) {
    await view().locator('[data-mt="screen"]').click();
    await menu().getByText(label, { exact: true }).click();
    await expect.poll(() => voice.commands.filter((c) => c.command === 'screen.set').at(-1)?.args.screen).toBe(mode);
    await expect.poll(state).toBe(mode !== 'off');
    if (mode === 'off') {
      await view().locator('[data-mt="pause"]').click();
      await expect(view().locator('[data-mt="resume"]')).toBeVisible();
    }
  }
  await expect(view().locator('.mt-mark .mt-line')).toHaveText(['Screen recording on · Frames', 'Screen recording off', 'Screen recording on · Video']);
  const saved = await win.evaluate((id) => window.mail.call('meetingGet', id), id);
  expect(saved.meeting.initialScreen).toBe('off');
  expect(saved.meeting.screen).toBe('video');
});

for (const [language, theme, zoom] of [['en', 'dark', 0.8], ['en', 'light', 1], ['nl', 'dark', 1], ['nl', 'light', 2]]) {
  test(`screen controls follow Voice after monitor changes and can turn Off after disconnection: ${language} ${theme}`, async () => {
    const first = { id: 'demo-first', name: 'Demo display 1', width: 1920, height: 1080, primary: true };
    const second = { id: 'demo-second', name: 'Demo display 2', width: 1920, height: 1080, primary: false };
    let info = { screen: 'frames', state: 'recording', video: false, frames: true, monitor: first.id, monitors: [first, second] };
    voice.handlers['screen.get'] = () => info;
    const changeMode = voice.handlers['screen.set'];
    voice.handlers['screen.set'] = function (args) {
      if (args.monitor && !info.monitors.some((m) => m.id === args.monitor)) return { error: { code: 'unknown_monitor', message: 'That monitor was disconnected.' } };
      const result = args.screen === info.screen ? { screen: args.screen } : changeMode.call(this, args);
      info = { ...info, screen: args.screen, state: args.screen === 'off' ? 'off' : 'recording', frames: args.screen !== 'off', video: args.screen === 'video', monitor: args.monitor || info.monitor };
      return result;
    };
    const id = voiceStarts({ title: 'Monitor disconnect demo', screen: 'frames' });
    say(id, 'call', 1000, 'The presentation can move to the remaining display.');
    await openMeetings();
    await setLanguage(language);
    await setTheme(theme);
    await resizeTo(1060, 860, zoom);
    const openScreen = () => view().locator('[data-mt="screen"]').click();
    const monitorRow = (m) => menu().locator('button', { hasText: m.name });
    const lastChange = () => voice.commands.filter((c) => c.command === 'screen.set').at(-1)?.args;
    const recording = () => app.evaluate(() => global.__semVoice.screenRecording());
    const capture = async (suffix) => {
      fs.mkdirSync(SHOTS, { recursive: true });
      await win.waitForTimeout(400);
      const bytes = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'));
      fs.writeFileSync(path.join(SHOTS, `screen-monitor-${suffix}-${theme}-${language}.png`), Buffer.from(bytes, 'base64'));
    };

    await openScreen();
    await monitorRow(second).click();
    await expect.poll(lastChange).toEqual({ meeting: id, screen: 'frames', monitor: second.id });

    // Voice's pill selects another display while the old cached selection is still connected.
    info = { ...info, monitor: first.id };
    await openScreen();
    await expect(monitorRow(first)).toHaveAttribute('aria-checked', 'true');
    await expect(monitorRow(second)).toHaveAttribute('aria-checked', 'false');
    await menu().getByText('Video', { exact: true }).click();
    await expect.poll(lastChange).toEqual({ meeting: id, screen: 'video', monitor: first.id });
    await expect.poll(() => info.screen).toBe('video');

    // The cached display disappears; mode changes must use Voice's remaining display.
    info = { ...info, monitors: [first] };
    await openScreen();
    await expect(monitorRow(first)).toHaveAttribute('aria-checked', 'true');
    await expect(monitorRow(second)).toHaveCount(0);
    await capture('fallback');
    await menu().getByText(language === 'nl' ? 'Beelden' : 'Frames', { exact: true }).click();
    await expect.poll(lastChange).toEqual({ meeting: id, screen: 'frames', monitor: first.id });
    await expect.poll(() => info.screen).toBe('frames');

    // Unplug the active display after opening the menu. Off must not depend on its old ID.
    await openScreen();
    info = { ...info, monitor: second.id, monitors: [second] };
    await menu().getByText(language === 'nl' ? 'Uit' : 'Off', { exact: true }).click();
    await expect.poll(lastChange).toEqual({ meeting: id, screen: 'off' });
    await expect.poll(recording).toBe(false);
    await openScreen();
    await expect(menu().getByRole('menuitemcheckbox', { name: language === 'nl' ? 'Uit' : 'Off', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(monitorRow(second)).toHaveAttribute('aria-checked', 'true');
    await capture('off');
    await win.keyboard.press('Escape');
    info = { ...info, monitor: null, monitors: [first, second] };
    await openScreen();
    await expect(monitorRow(first)).toHaveAttribute('aria-checked', 'false');
    await expect(monitorRow(second)).toHaveAttribute('aria-checked', 'false');
  });
}

test('the Screen menu fills in when a new line redraws the header while Voice is still answering', async () => {
  const display = { id: 'demo-second', name: 'Demo display 2', width: 1920, height: 1080, primary: false };
  const id = voiceStarts({ title: 'Redraw demo', screen: 'frames' });
  await openMeetings();
  // Voice holds its answer to screen.get until the header has been drawn again.
  voice.silent.add('screen.get');
  const asks = () => voice.commands.filter((c) => c.command === 'screen.get');
  await view().locator('[data-mt="screen"]').evaluate((b) => (b.dataset.before = '1'));
  await view().locator('[data-mt="screen"]').click();
  await expect.poll(() => asks().length).toBe(1);
  say(id, 'call', 1000, 'A new line redraws the header.');
  await expect(rows()).toHaveCount(1);
  await expect(view().locator('[data-mt="screen"][data-before]')).toHaveCount(0);
  voice.silent.delete('screen.get');
  const reply = { type: 'reply', id: asks()[0].id, ok: true, result: { screen: 'frames', state: 'recording', frames: true, video: false, monitor: display.id, monitors: [display] } };
  for (const p of voice.peers) if (p.hello) p.send(reply);
  await expect(menu().locator('button', { hasText: display.name })).toHaveAttribute('aria-checked', 'true');
  await shot('screen-menu-after-redraw');
});

test('a failed transcript is transcribed again from the header or the sidebar menu, and Voice says when it cannot', async () => {
  const id = voiceStarts({ title: 'Model mix-up' });
  say(id, 'call', 1000, 'Shall we look at the roadmap first?');
  const reason = 'API error 400: Invalid model: voxtral-small-latest';
  voice.append('meeting.state', id, { state: 'failed', at: 5000, endedAt: Date.now(), reason });
  voice.append('status', null, { recording: null, dictating: false });
  await openMeetings();
  const state = () => view().locator('.mt-head .mt-state');
  const retry = () => view().locator('[data-mt="retry"]');
  await expect(state()).toHaveText('Transcript incomplete');
  await expect(state()).toHaveAttribute('title', reason);
  await expect(retry()).toHaveText('Transcribe again');
  for (const theme of ['dark', 'light']) {
    for (const language of ['en', 'nl']) {
      await setTheme(theme);
      await setLanguage(language);
      if (language === 'nl') await expect(retry()).toHaveText('Opnieuw uitschrijven');
      await shot(`meeting-retry-${theme}-${language}`);
    }
  }
  await setLanguage('en');
  await setTheme('dark');
  await resizeTo(760, 900);
  await expect(retry()).toBeVisible();
  await shot('meeting-retry-narrow');
  await resizeTo(1500, 950);

  // What an older Voice, a meeting without its audio and Voice's Settings refuse is said in Rukoo's words.
  const refusals = [
    [{ code: 'unknown_command', message: 'meeting.retry' }, 'Update Rukoo Voice to transcribe a meeting again.'],
    [{ code: 'not_available', message: 'gone', reason: 'audio' }, "The audio of this meeting is no longer on this computer, so Rukoo Voice can't transcribe it again."],
    [{ code: 'not_available', message: 'consent', reason: 'settings' }, "Rukoo Voice can't transcribe now. Check Meetings › Transcription in Rukoo Voice's Settings."],
    [{ code: 'busy', message: 'diarizing', meeting: id }, "Rukoo Voice is still busy with this meeting, for example identifying its speakers. Transcribe it again once that's done."]
  ];
  for (const [error, text] of refusals) {
    voice.handlers['meeting.retry'] = () => ({ error });
    await retry().click();
    await expect(win.locator('#toast')).toHaveText(text);
    await expect(state()).toHaveText('Transcript incomplete');
  }
  delete voice.handlers['meeting.retry'];
  await retry().click();
  // The fake Voice sends processing with the reason retry, and done a moment later.
  await expect(state()).toHaveText('Finishing the transcript');
  await expect(retry()).toHaveCount(0);
  await shot('meeting-retry-processing');
  await expect(state()).toHaveCount(0);
  expect(voice.commands.filter((c) => c.command === 'meeting.retry').map((c) => c.args)).toEqual(Array(5).fill({ meeting: id }));

  // The sidebar's menu offers it for a failed meeting only, and the state survives a restart.
  const other = voiceStarts({ title: 'Second try' });
  voice.append('meeting.state', other, { state: 'failed', at: 3000, endedAt: Date.now(), reason });
  voice.append('status', null, { recording: null, dictating: false });
  await win.locator('.sidebar [data-mt-open]', { hasText: 'Model mix-up' }).click({ button: 'right' });
  await expect(menu().getByText('Transcribe again')).toHaveCount(0);
  await win.keyboard.press('Escape');
  await closeApp(app);
  await launch();
  await expect.poll(connected).toBe(true);
  await openMeetings();
  await win.locator('.sidebar [data-mt-open]', { hasText: 'Second try' }).click();
  await expect(state()).toHaveText('Transcript incomplete');
  await win.locator('.sidebar [data-mt-open]', { hasText: 'Second try' }).click({ button: 'right' });
  await menu().getByText('Transcribe again', { exact: true }).click();
  await expect(state()).toHaveText('Finishing the transcript');
  await expect(state()).toHaveCount(0);
});

test('older Voice hides live screen controls and an unsupported deletion keeps the meeting and notes', async () => {
  const id = voiceStarts({ title: 'Retained notes', screen: 'off' });
  await openMeetings();
  await view().locator('.mt-notes-input').fill('Keep these decisions.');
  await expect.poll(async () => (await win.evaluate((id) => window.mail.call('meetingGet', id), id)).notes.text).toBe('Keep these decisions.');
  voice.protocol = 1;
  voice.writeDiscovery();
  voice.drop();
  await expect.poll(() => app.evaluate(() => global.__semVoice.state().protocol)).toBe(1);
  await expect(view().locator('[data-mt="screen"]')).toHaveCount(0);
  voice.append('meeting.state', id, { state: 'done', at: 5000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false });
  voice.handlers['meeting.delete'] = () => ({ error: { code: 'unknown_command', message: 'Unknown command.' } });
  await expect(view().locator('[data-mt="stop"]')).toHaveCount(0);
  await view().locator('[data-mt="more"]').click();
  await menu().getByText('Delete meeting', { exact: true }).click();
  await win.locator('.dialog .buttons .danger').click();
  await expect(win.locator('#toast')).toHaveText('Update Rukoo Voice to delete meetings.');
  await expect(view().locator('h1')).toHaveText('Retained notes');
  expect((await win.evaluate((id) => window.mail.call('meetingGet', id), id)).notes.text).toBe('Keep these decisions.');
});

test('notes another computer changed at the same time wait beside these until the user picks', async () => {
  test.setTimeout(90000);
  const id = voiceStarts({ title: 'Planning' });
  say(id, 'call', 1000, 'Thursday works for me.');
  voice.append('meeting.state', id, { state: 'done', at: 5000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false });
  await openMeetings();
  const notes = () => view().locator('.mt-notes-input');
  await notes().fill('Agreed: launch Friday.');
  await notes().blur();
  await expect.poll(async () => (await win.evaluate((id) => window.mail.call('meetingGet', id), id)).notes.text).toBe('Agreed: launch Friday.');
  // Voice keeps it for the user's other computers.
  await expect.poll(() => (voice.dataSets || []).map((s) => s.data.fields.notes && s.data.fields.notes.v).at(-1)).toBe('Agreed: launch Friday.');
  // The desktop wrote other notes a moment earlier, from none of these.
  const desktop = 'b'.repeat(32);
  voice.append('meeting.data', id, { writer: 'a'.repeat(32), data: { v: 1, device: desktop, name: 'Desktop', fields: { notes: { v: 'Agreed: launch Thursday. Anna owns QA.', at: Date.now() - 60000, by: desktop, base: 0 } } } });
  const bar = view().locator('.mt-notes-other');
  await expect(bar).toBeVisible();
  await expect(bar).toContainText('These notes also changed on Desktop');
  await expect(notes()).toHaveText('Agreed: launch Friday.');
  for (const language of ['en', 'nl']) {
    await setLanguage(language);
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      await bar.locator('[data-mt="notes-other-show"]').click();
      await expect(bar.locator('.mt-notes-other-preview')).toContainText('Anna owns QA');
      // Drawn again, the bar keeps the keyboard where it was.
      await expect(bar.locator('[data-mt="notes-other-show"]')).toBeFocused();
      await shot(`notes-other-${theme}-${language}`);
      await bar.locator('[data-mt="notes-other-show"]').click();
      await expect(bar.locator('.mt-notes-other-preview')).toHaveCount(0);
    }
  }
  await setLanguage('en');
  await bar.locator('[data-mt="notes-other-use"]').click();
  await expect(notes()).toHaveText('Agreed: launch Thursday. Anna owns QA.');
  // Using it is a change of its own, which goes to the other computers too.
  await expect.poll(() => voice.dataSets.at(-1).data.fields.notes.v).toBe('Agreed: launch Thursday. Anna owns QA.');
  // The notes it replaced wait in the bar: the same button takes them back.
  await expect(bar).toContainText('The notes you replaced');
  await shot('notes-other-replaced-light-en');
  await bar.locator('[data-mt="notes-other-use"]').click();
  await expect(notes()).toHaveText('Agreed: launch Friday.');
  await bar.locator('[data-mt="notes-other-dismiss"]').click();
  await expect(bar).toBeHidden();
  // A rename on another computer that came later shows here.
  voice.append('meeting.data', id, { writer: 'a'.repeat(32), data: { v: 1, device: desktop, name: 'Desktop', fields: { title: { v: 'Launch planning', at: Date.now() + 1000, by: desktop } } } });
  await expect(view().locator('h1')).toHaveText('Launch planning');
});

test('similar screen frames fold across speech, open as a strip, and the Frames switch persists after restart', async () => {
  const id = voiceStarts({ title: 'Launch review', screen: 'frames' });
  say(id, 'call', 1000, 'We can ship on Thursday.');
  frameAt(id, 2000, 'Google Meet\nLaunch review\nSanne Joris Bart');
  say(id, 'mic', 4000, 'I will tell support.');
  frameAt(id, 5000, 'Google Meet\nLaunch review\nSanne Joris Bart');
  frameAt(id, 8000, 'Google Meet\nLaunch review\nSanne Joris Bart');
  frameAt(id, 10000, 'Release checklist\nDocumentation\nSupport training');
  await openMeetings();
  await expect(win.locator('.mt-transcript > .mt-frame')).toHaveCount(2);
  await expect(frame(2000).locator('.mt-frame-count')).toHaveText('+2');
  // A later frame updates the original group's count without adding another transcript row.
  frameAt(id, 11000, 'Release checklist\nDocumentation\nSupport training');
  await expect(frame(10000).locator('.mt-frame-count')).toHaveText('+1');
  await frame(2000).locator('.mt-frame-count').focus();
  await win.keyboard.press('Enter');
  await expect(frame(2000).locator('.mt-frame-strip')).toBeVisible();
  await expect(frame(5000)).toHaveClass(/has-image/);
  await expect(frame(8000)).toHaveClass(/has-image/);
  const existing = await frame(5000).locator('.mt-shot img').elementHandle();
  const otherGroup = await frame(10000).elementHandle();
  frameAt(id, 9000, 'Google Meet\nLaunch review\nSanne Joris Bart');
  await expect(frame(2000).locator('.mt-frame-count')).toHaveText('+3');
  await expect(frame(2000).locator('.mt-frame-count')).toBeFocused();
  expect(await existing.evaluate((img) => img.isConnected && img.hasAttribute('src'))).toBe(true);
  expect(await otherGroup.evaluate((row) => row.isConnected)).toBe(true);
  await shot('folded-frames-strip');
  // The transcript's switch is Frames with the image icon; the header's Screen recording menu is another control.
  const frames = view().locator('[data-mt="show-frames"]');
  await expect(frames).toHaveText('Frames');
  await expect(frames).toHaveAttribute('role', 'switch');
  await expect(frames).toHaveAttribute('aria-checked', 'true');
  await expect(view().locator('.mt-head [data-mt="screen"]')).toHaveText('Screen recording');
  await frames.click();
  await expect(frames).toHaveAttribute('aria-checked', 'false');
  await expect(frames.locator('.switch')).not.toHaveClass(/\bon\b/);
  await expect(view().locator('.mt-frame')).toHaveCount(0);
  await expect(rows()).toHaveCount(2);
  expect(await app.evaluate((_e, id) => global.__semVoice.get(id).frames.length, id)).toBe(6);
  await closeApp(app);
  await launch();
  await expect(view().locator('.mt-title')).toHaveText('Launch review');
  await expect(view().locator('[data-mt="show-frames"]')).toHaveAttribute('aria-checked', 'false');
  await expect(view().locator('.mt-frame')).toHaveCount(0);
  await view().locator('[data-mt="show-frames"]').click();
  await expect(win.locator('.mt-transcript > .mt-frame')).toHaveCount(2);
});

test('splitting an open folded frame strip keeps keyboard focus on the focused thumbnail', async () => {
  const id = voiceStarts({ title: 'Focus split', screen: 'frames' });
  frameAt(id, 2000, 'Google Meet\nFocus split\nSanne Joris Bart');
  frameAt(id, 5000, 'Google Meet\nFocus split\nSanne Joris Bart');
  frameAt(id, 8000, 'Google Meet\nFocus split\nSanne Joris Bart');
  frameAt(id, 9000, 'Google Meet\nFocus split\nSanne Joris Bart');
  await openMeetings();
  await expect(frame(2000).locator('.mt-frame-count')).toHaveText('+3');
  await frame(2000).locator('.mt-frame-count').click();
  await expect(frame(2000).locator('.mt-frame-strip')).toBeVisible();
  await expect(frame(5000)).toHaveClass(/has-image/);
  // Settle any pending initial delta batch so the split goes through incremental updateRows().
  await win.waitForTimeout(250);
  const existing = await frame(5000).locator('.mt-shot img').elementHandle();
  const retainedThumb = frame(5000).locator('.mt-shot');
  await retainedThumb.focus();
  await expect(retainedThumb).toBeFocused();
  // An out-of-order frame between 5000 and 8000 splits 8000 and 9000 out of the open strip.
  frameAt(id, 6000, 'Quarterly budget\nTargets\nHiring plan');
  await expect(frame(2000).locator('.mt-frame-count')).toHaveText('+1');
  await expect(retainedThumb).toBeFocused();
  expect(await existing.evaluate((img) => img.isConnected && img.hasAttribute('src'))).toBe(true);
  // Focusing a thumbnail that itself splits into a new row restores focus on that frame's button.
  await frame(8000).locator('.mt-frame-count').click();
  await expect(frame(8000).locator('.mt-frame-strip')).toBeVisible();
  await frame(9000).locator('.mt-shot').focus();
  await expect(frame(9000).locator('.mt-shot')).toBeFocused();
  frameAt(id, 8500, 'Launch milestones\nChecklist\nOwners');
  await expect(win.locator('.mt-transcript > .mt-frame')).toHaveCount(5);
  await expect(frame(9000).locator('.mt-shot')).toBeFocused();
  // Focusing Show text stays on Show text when its frame row redraws, instead of jumping to the thumbnail.
  const showText = frame(6000).locator('.mt-frame-toggle');
  await showText.focus();
  await expect(showText).toBeFocused();
  await win.evaluate(() => {
    const row = document.querySelector('.meeting .mt-frame[data-id="f-000006000"]');
    if (row) row.dataset.redrawProbe = '1';
  });
  // Trigger a redraw of frame 6000 via an adjacent frame folding onto 6000's predecessor / row update.
  frameAt(id, 5500, 'Quarterly budget\nTargets\nHiring plan');
  // Frame 6000 now folds into frame 5500's CLOSED strip: focus must move to 5500's visible +1 toggle, not body.
  await expect(frame(5500).locator('.mt-frame-count')).toHaveText('+1');
  await expect(frame(5500).locator('.mt-frame-count')).toBeFocused();
  // Focus Show text on 5500, and force a full renderTranscript redraw via speaker update.
  const toggle5500 = frame(5500).locator('.mt-frame-toggle').first();
  await toggle5500.focus();
  await expect(toggle5500).toBeFocused();
  voice.append('speaker', id, { id: 'call-1', track: 'call', label: 'Speaker 1' });
  await expect(toggle5500).toBeFocused();
});

test('notes share composer formatting, save Markdown and survive a restart, with full width notes and layout captures', async () => {
  test.setTimeout(120000);
  // The mail editor sets Chromium's document-wide CSS formatting flag; notes must reset it.
  await win.locator('[data-action="compose"]').click();
  await win.locator('.composer [data-c="close"]').click();
  const id = voiceStarts({ title: 'Launch review', screen: 'frames' });
  say(id, 'call', 1000, 'The release moves to Thursday.');
  say(id, 'mic', 5000, 'Support needs the checklist by Monday.');
  frameAt(id, 2500, 'Launch review\nRelease checklist\nSupport on Monday');
  frameAt(id, 5500, 'Launch review\nRelease checklist\nSupport on Monday');
  await openMeetings();
  const notes = () => view().locator('.mt-notes-input');
  await notes().fill('Launch decisions');
  await notes().press('ControlOrMeta+a');
  await view().locator('[data-cmd="formatBlock"]').click();
  await expect(notes().locator('h2')).toHaveText('Launch decisions');
  await notes().press(END_OF_LINE);
  await notes().press('Enter');
  await notes().press('ControlOrMeta+b');
  await win.keyboard.type('Thursday');
  await notes().press('ControlOrMeta+b');
  await notes().press('Enter');
  await view().locator('[data-cmd="insertUnorderedList"]').click();
  await win.keyboard.type('Tell support on Monday');
  await notes().press('Enter');
  await win.keyboard.type('Publish the checklist');
  await notes().press('ControlOrMeta+k');
  await win.locator('.link-pop [data-f="url"]').fill('https://example.com/checklist');
  await win.locator('.link-pop [data-f="url"]').press('Enter');
  await notes().blur();
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  const stored = await app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id);
  expect(stored).toContain('## Launch decisions');
  expect(stored).toContain('**Thursday**');
  expect(stored).toContain('- Tell support on Monday');
  expect(stored).toContain('https://example.com/checklist');
  const result = await app.evaluate((_e, id) => global.__semAgents.callTool({ agent: 'claude', remote: false }, 'read_meeting_notes', { meeting_id: id }), id);
  expect(result.isError).toBeFalsy();
  expect(JSON.stringify(result.structuredContent)).toContain('## Launch decisions');
  // Compare a wide side editor with the full width Notes tab using the same populated meeting.
  for (const language of ['en', 'nl']) for (const theme of ['dark', 'light']) {
    await setLanguage(language);
    await setTheme(theme);
    await view().locator('[data-mt-tab="transcript"]').click();
    await shot(`notes-side-${theme}-${language}`);
    await view().locator('[data-mt-tab="notes"]').click();
    await expect(view().locator('.mt-transcript-pane')).toBeHidden();
    await shot(`notes-tab-${theme}-${language}`);
  }
  await setSize(860, 900);
  for (const language of ['en', 'nl']) for (const theme of ['dark', 'light']) {
    await setLanguage(language);
    await setTheme(theme);
    await shot(`notes-narrow-${theme}-${language}`);
    await view().locator('[data-mt-tab="transcript"]').click();
    await shot(`folded-frames-narrow-${theme}-${language}`);
    await view().locator('[data-mt-tab="notes"]').click();
  }
  await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === 'window').setZoomFactor(2));
  await win.waitForTimeout(400);
  // Electron's native capture includes the full window at non-default zoom; CDP can crop it to CSS pixels.
  fs.writeFileSync(path.join(SHOTS, 'notes-narrow-zoom-200.png'), Buffer.from(await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64')), 'base64'));
  await expect(notes()).toBeInViewport();
  expect(await notes().evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === 'window').setZoomFactor(0.8));
  await setSize(1500, 950);
  await win.waitForTimeout(400);
  fs.writeFileSync(path.join(SHOTS, 'notes-wide-zoom-80.png'), Buffer.from(await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64')), 'base64'));
  await closeApp(app);
  await launch();
  await expect(view().locator('.mt-title')).toHaveText('Launch review');
  await expect(notes().locator('h2')).toHaveText('Launch decisions');
  await expect(notes().locator('b, strong')).toHaveText('Thursday');
  await expect(notes().locator('li')).toHaveCount(2);
  await expect(notes().locator('a')).toHaveAttribute('href', 'https://example.com/checklist');
  expect(await app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id)).toBe(stored);
});

test('notes link typed and pasted addresses as mail does, save them as Markdown links and keep them across a restart', async () => {
  const id = voiceStarts({ title: 'Links in notes' });
  await openMeetings();
  const notes = () => view().locator('.mt-notes-input');
  const links = () => notes().evaluate((el) => [...el.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent]));
  const stored = () => app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id);
  await notes().click();
  await win.keyboard.type('Agenda at www.example.com ');
  await expect.poll(links).toEqual([['https://www.example.com', 'www.example.com']]);
  // An address pasted over selected words links them.
  await win.keyboard.type('and the plan');
  await notes().evaluate((el) => {
    const text = [...el.querySelectorAll('*'), el].flatMap((n) => [...n.childNodes]).find((n) => n.nodeType === Node.TEXT_NODE && n.data.includes('the plan'));
    const range = document.createRange();
    range.setStart(text, text.data.indexOf('the plan'));
    range.setEnd(text, text.data.indexOf('the plan') + 8);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await app.evaluate(({ clipboard, ClipboardItem }) => clipboard.write([new ClipboardItem({ 'text/plain': 'https://example.com/plan' })]));
  await win.keyboard.press('ControlOrMeta+v');
  await expect.poll(links).toEqual([
    ['https://www.example.com', 'www.example.com'],
    ['https://example.com/plan', 'the plan']
  ]);
  await win.keyboard.press('ControlOrMeta+z');
  await expect.poll(links).toEqual([['https://www.example.com', 'www.example.com']]);
  await notes().blur();
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  expect(await stored()).toBe('Agenda at [www.example.com](<https://www.example.com>) and the plan');

  // The bubble under a link works here too: Remove keeps the text.
  await notes().locator('a').click();
  await expect(win.locator('.meeting .link-bubble')).toBeVisible();
  await expect(win.locator('.meeting .link-bubble .link-go-url')).toHaveText('https://www.example.com');
  await win.keyboard.press('ControlOrMeta+k');
  await win.locator('.meeting .link-pop [data-f="text"]').fill('the agenda');
  await win.locator('.meeting .link-pop [data-f="text"]').press('Enter');
  await expect.poll(links).toEqual([['https://www.example.com', 'the agenda']]);
  await notes().blur();
  await expect.poll(stored).toBe('Agenda at [the agenda](<https://www.example.com>) and the plan');

  await closeApp(app);
  await launch();
  await expect(view().locator('.mt-title')).toHaveText('Links in notes');
  await expect.poll(links).toEqual([['https://www.example.com', 'the agenda']]);
  await notes().locator('a').click();
  await win.locator('.meeting .link-bubble [data-a="remove"]').click();
  await expect.poll(links).toEqual([]);
  await expect(notes()).toHaveText('Agenda at the agenda and the plan');
});

test('notes Markdown round trips editor structures and sanitizes pasted controls and links', async () => {
  const result = await win.evaluate(async () => {
    const { notesToMarkdown, markdownToNotes } = await import('./notes-markdown.js');
    const source = '<h2>Decisions</h2><div><b>Ship</b> on <i>Thursday</i>.</div><ul><li>Support<ul><li>Training</li></ul></li><li><a href="https://example.com/plan?q=a&amp;b=c">Plan</a></li></ul><div><u>Underlined</u> and *literal* [brackets] &lt;angle&gt;</div><pre><code>x &lt; y</code></pre>';
    const editor = document.createElement('div');
    editor.innerHTML = source;
    const markdown = notesToMarkdown(editor);
    editor.innerHTML = markdownToNotes(markdown);
    const again = notesToMarkdown(editor);
    const nested = editor.querySelector('li ul li')?.textContent;
    editor.innerHTML = '<div onclick="alert(1)">Safe<script>alert(1)</script><a href="javascript:alert(1)">label</a><img src="https://example.com/track"><button data-mt="stop">Stop</button></div>';
    const clean = markdownToNotes(notesToMarkdown(editor));
    const variants = [
      '<div><b>Bold <i>and italic</i></b></div>',
      '<div><code>a ` b</code></div><pre><code>```example```</code></pre>',
      '<div>Literal `ticks`</div>',
      '<ol><li>First<br>More on the first item</li><li>Second</li></ol>',
      '<div>1. Literal numbering</div><div># Literal heading</div><div></div><div>Last line</div>',
      '<div><a href="https://example.com"><code>a*b</code> and literal * [brackets]</a></div>',
      '<div><u><code>value</code> and literal * [brackets]</u></div>',
      '<div><b>First<br>Second</b></div>',
      '<div><i>First<br>Second</i></div>',
      '<div><s>First<br>Second</s></div>',
      '<div><u>First<br>Second</u></div>',
      '<div><a href="https://example.com">First<br>Second</a></div>',
      '<div><b><u>First<br><br>Second</u></b></div>',
      '<div><code>First\nSecond</code></div>',
      '<div>a <code>  </code> b</div>',
      '<h2>First<br>Second</h2>',
      '<ul><li>First<br><br>Second</li><li>Third</li></ul>',
      '<ol><li>First<br><br>Second</li><li>Third</li></ol>',
      '<ul><li>Parent<ul><li>Nested<br><br>Continuation</li></ul>Back at parent</li><li>Sibling</li></ul>'
    ].map((html) => {
      editor.innerHTML = html;
      const first = notesToMarkdown(editor);
      editor.innerHTML = markdownToNotes(first);
      return [first, notesToMarkdown(editor)];
    });
    const blocks = ['First<div>Second</div>', 'First<p>Second</p>', '<div>First</div><div>Second</div>', 'First<div><br></div><div>Third</div>'].map((html) => {
      editor.innerHTML = html;
      return notesToMarkdown(editor);
    });
    const labels = ['[a\\*b](https://example.com)', '[a\\*b](<https://example.com>)', '<u>a\\*b</u>'].map((text) => {
      editor.innerHTML = markdownToNotes(text);
      return editor.textContent;
    });
    return { markdown, again, nested, clean, variants, blocks, labels };
  });
  expect(result.again).toBe(result.markdown);
  expect(result.nested).toBe('Training');
  expect(result.clean).toBe('<div>Safelabel</div>');
  for (const [first, second] of result.variants) expect(second).toBe(first);
  expect(result.blocks).toEqual(['First\nSecond', 'First\nSecond', 'First\nSecond', 'First\n\nThird']);
  expect(result.labels).toEqual(['a*b', 'a*b', 'a*b']);
});

test('notes link addresses with backticks and backslashes keep them when the notes are read back', async ({}, testInfo) => {
  const result = await win.evaluate(async () => {
    const { notesToMarkdown, markdownToNotes } = await import('./notes-markdown.js');
    const editor = document.createElement('div');
    // [address, code after it on the line]
    const cases = [
      ['https://a.example/`x`', 'npm start'],
      ['https://a.example/a\\*b\\_c', 'npm start'],
      ['https://a.example/q?a=``1``&b=2', 'npm start'],
      ['https://a.example/`x', ''],
      // A lone backtick with code after it on the line, and a backslash at the end of the address.
      ['https://a.example/`x', 'npm start'],
      ['https://a.example/x\\', 'npm start'],
      ['https://a.example/x\\', '']
    ];
    const links = cases.map(([href, code]) => {
      editor.innerHTML = `<div>See <a></a> and ${code ? `<code>${code}</code>` : 'more'} after</div>`;
      const a = editor.querySelector('a');
      a.setAttribute('href', href);
      a.textContent = href;
      const markdown = notesToMarkdown(editor);
      editor.innerHTML = markdownToNotes(markdown);
      return { href, read: editor.querySelector('a')?.getAttribute('href'), text: editor.textContent, want: `See ${href} and ${code || 'more'} after`, code: editor.querySelector('code')?.textContent || '', wantCode: code, again: notesToMarkdown(editor) === markdown };
    });
    // Link syntax inside a code span stays code, also when it looks like an address that runs past the code.
    editor.innerHTML = markdownToNotes('`[x](<https://a.example/>)` and [y](<https://b.example/`z`>)');
    const code = [editor.querySelector('code')?.textContent, [...editor.querySelectorAll('a')].map((a) => a.getAttribute('href'))];
    editor.innerHTML = '<div><code>[x](&lt;https://a.example/</code>&gt;) after</div>';
    const crossing = notesToMarkdown(editor);
    editor.innerHTML = markdownToNotes(crossing);
    const crossed = [editor.innerHTML, notesToMarkdown(editor) === crossing];
    // A NUL in the Markdown can't pose as one of the reader's own placeholders.
    editor.innerHTML = markdownToNotes('[t](<https://a.example/\u00000\u0000>)');
    const nul = [...editor.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent]);
    return { links, code, crossed, nul };
  });
  for (const link of result.links) {
    expect(link.read, link.href).toBe(link.href);
    expect(link.text, link.href).toBe(link.want);
    expect(link.code, link.href).toBe(link.wantCode);
    expect(link.again, link.href).toBe(true);
  }
  expect(result.code).toEqual(['[x](<https://a.example/>)', ['https://b.example/`z`']]);
  expect(result.crossed).toEqual(['<div><code>[x](&lt;https://a.example/</code>&gt;) after</div>', true]);
  expect(result.nul).toEqual([['https://a.example/0', 't']]);

  const id = voiceStarts({ title: 'Release links' });
  const markdown = 'See [the agenda](<https://example.com/`agenda>) and `npm start`.\nOpen [the archive](<https://example.com/archive\\>).';
  await expect.poll(() => app.evaluate((_e, id) => Boolean(global.__semVoice.get(id)), id)).toBe(true);
  await win.evaluate(({ id, markdown }) => window.mail.call('meetingSaveNotes', id, markdown, 0), { id, markdown });
  await openMeetings();
  const notes = view().locator('.mt-notes-input');
  const agenda = notes.getByRole('link', { name: 'the agenda' });
  await expect(agenda).toHaveAttribute('href', 'https://example.com/`agenda');
  await expect(notes.getByRole('link', { name: 'the archive' })).toHaveAttribute('href', 'https://example.com/archive\\');
  await expect(notes.locator('code')).toHaveText('npm start');
  await agenda.click();
  await expect(view().locator('.link-bubble .link-go-url')).toHaveText('https://example.com/`agenda');
  await win.screenshot({ path: testInfo.outputPath('notes-links-after-reopening.png'), animations: 'disabled' });
});

test('blank list continuations and long escaped notes survive editing and restart without loss', async () => {
  test.setTimeout(120000);
  const id = voiceStarts({ title: 'Notes at their limits' });
  await openMeetings();
  const notes = () => view().locator('.mt-notes-input');
  await notes().evaluate((el) => {
    el.innerHTML = '<ol><li>First<br><br>Second</li><li>Third</li></ol>';
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  await setLanguage('nl');
  await expect(notes().locator('ol')).toHaveCount(1);
  await expect(notes().locator('li')).toHaveCount(2);
  expect(await notes().locator('li').first().innerText()).toBe('First\n\nSecond');
  await shot('notes-blank-list-preserved');
  // Valid persisted Markdown can expand beyond the mail sanitizer's 200 KB HTML budget.
  const original = '&'.repeat(50000) + '\nEnd marker';
  await app.evaluate((_e, { id, original }) => {
    const v = global.__semVoice;
    v.saveNotes(id, original, v.get(id).notes.rev);
  }, { id, original });
  await expect.poll(() => notes().evaluate((el) => el.textContent.length)).toBe(50010);
  expect(await notes().evaluate((el) => el.textContent.endsWith('End marker'))).toBe(true);
  await notes().press(END_OF_TEXT);
  await win.keyboard.type(' revised');
  await notes().blur();
  const expected = original + ' revised';
  await expect.poll(() => app.evaluate((_e, { id, expected }) => global.__semVoice.get(id).notes.text === expected, { id, expected })).toBe(true);
  await closeApp(app);
  await launch();
  await expect(view().locator('.mt-title')).toHaveText('Notes at their limits');
  expect(await notes().evaluate((el) => el.textContent.length)).toBe(50018);
  expect(await notes().evaluate((el) => el.textContent.endsWith('End marker revised'))).toBe(true);
});

test('notes sanitize complete valid content while mail keeps its default HTML budget', async () => {
  const result = await win.evaluate(async () => {
    const { notesToMarkdown, markdownToNotes } = await import('./notes-markdown.js');
    const { sanitizeAgentHtml } = await import('./agent/richtext.js');
    const editor = document.createElement('div');
    const cases = ['&'.repeat(50000) + '\nEnd marker', '"'.repeat(99990) + '\nLast line'];
    const complete = cases.map((text) => {
      editor.innerHTML = markdownToNotes(text);
      return notesToMarkdown(editor) === text;
    });
    const html = '<div>' + '&amp;'.repeat(50000) + '<script>alert(1)</script><a href="javascript:alert(1)">End marker</a></div>';
    editor.innerHTML = html;
    const serialized = notesToMarkdown(editor);
    return { complete, serializedLength: serialized.length, tail: serialized.slice(-10), defaultTail: sanitizeAgentHtml(html).includes('End marker'), unsafe: serialized.includes('alert') };
  });
  expect(result.complete).toEqual([true, true]);
  expect(result.serializedLength).toBe(50010);
  expect(result.tail).toBe('End marker');
  expect(result.defaultTail).toBe(false);
  expect(result.unsafe).toBe(false);
});

test('escaped notes over the storage limit keep their saved original and a recoverable editor draft', async () => {
  test.setTimeout(120000);
  const id = voiceStarts({ title: 'Oversized notes' });
  const other = voice.meetingId();
  voice.append('meeting.started', other, { title: 'Another meeting', startedAt: Date.now() - 3600000, tracks: ['mic', 'call'], screen: 'off', startedBy: 'voice', context: null });
  voice.append('meeting.state', other, { state: 'done', at: 1000, endedAt: Date.now() - 3599000 });
  await openMeetings();
  const notes = () => view().locator('.mt-notes-input');
  const original = '_'.repeat(60000) + '\nEnd marker';
  await app.evaluate((_e, { id, original }) => global.__semVoice.saveNotes(id, original, 0), { id, original });
  await expect.poll(() => notes().evaluate((el) => el.textContent.length)).toBe(60010);
  await notes().press(END_OF_TEXT);
  await win.keyboard.type(' revised');
  await notes().blur();
  await expect(view().locator('.mt-notes-status')).toHaveText('Not saved: shorten the notes');
  expect(await app.evaluate((_e, { id, original }) => global.__semVoice.get(id).notes.text === original && global.__semVoice.get(id).notes.rev === 1, { id, original })).toBe(true);
  // A permanently rejected draft must not prevent another meeting's notes from saving.
  await win.locator('.sidebar [data-mt-open]', { hasText: 'Another meeting' }).click();
  await notes().fill('These notes can save.');
  await notes().blur();
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  await win.locator('.sidebar [data-mt-open]', { hasText: 'Oversized notes' }).click();
  expect(await notes().evaluate((el) => el.textContent.endsWith('End marker revised'))).toBe(true);
  await expect(view().locator('.mt-notes-status')).toHaveText('Not saved: shorten the notes');
  for (const language of ['en', 'nl']) for (const theme of ['dark', 'light']) {
    await setLanguage(language);
    await setTheme(theme);
    await view().locator('[data-mt-tab="notes"]').click();
    await setSize(860, 900);
    await shot(`notes-too-long-${theme}-${language}`);
  }
  await closeApp(app);
  await launch();
  await expect(view().locator('.mt-title')).toHaveText('Oversized notes');
  expect(await notes().evaluate((el) => el.textContent.endsWith('End marker'))).toBe(true);
  expect(await app.evaluate((_e, { id, original }) => global.__semVoice.get(id).notes.text === original, { id, original })).toBe(true);
  await notes().fill('Short enough.');
  await notes().blur();
  await expect.poll(() => app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id)).toBe('Short enough.');
});

test('soft breaks preserve note formatting and linked labels after restart', async () => {
  const id = voiceStarts({ title: 'Soft breaks in notes' });
  await openMeetings();
  const notes = () => view().locator('.mt-notes-input');
  await notes().fill('First bold line');
  await notes().press('ControlOrMeta+a');
  await notes().press('ControlOrMeta+b');
  await notes().press(END_OF_LINE);
  await notes().press('Shift+Enter');
  await win.keyboard.type('Second bold line');
  await notes().blur();
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  const typed = await app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id);
  expect(typed).toBe('**First bold line**\n**Second bold line**');
  await notes().evaluate((el) => {
    el.insertAdjacentHTML('beforeend', '<div><u>First underlined line<br>Second underlined line</u></div><div><a href="https://example.com">First linked line<br>Second linked line</a></div>');
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  await closeApp(app);
  await launch();
  await expect(view().locator('.mt-title')).toHaveText('Soft breaks in notes');
  await expect(notes().locator('b, strong')).toHaveText(['First bold line', 'Second bold line']);
  await expect(notes().locator('u')).toHaveText(['First underlined line', 'Second underlined line']);
  await expect(notes().locator('a')).toHaveText(['First linked line', 'Second linked line']);
  await expect(notes()).not.toContainText('**');
  await shot('notes-soft-breaks-reopened');
});

test('typed note lines and formatted link labels survive saving, view changes and restart', async () => {
  test.setTimeout(120000);
  const id = voiceStarts({ title: 'Notes preservation' });
  say(id, 'call', 1000, 'Please keep each decision on its own line.');
  await openMeetings();
  const notes = () => view().locator('.mt-notes-input');
  await notes().fill('First decision');
  await notes().press('End');
  await notes().press('Enter');
  await win.keyboard.type('Second decision');
  await notes().blur();
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  await expect.poll(() => app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id)).toBe('First decision\nSecond decision');
  await notes().evaluate((el) => {
    el.insertAdjacentHTML('beforeend', '<div><a href="https://example.com"><code>plan</code> * [review]</a></div><div><u>Keep * and [brackets]</u></div>');
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  const stored = await app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id);
  for (const language of ['en', 'nl']) for (const theme of ['dark', 'light']) {
    await setLanguage(language);
    await setTheme(theme);
    await expect(notes().locator('a')).toHaveText('plan * [review]');
    await expect(notes().locator('a code')).toHaveText('plan');
    await expect(notes().locator('u')).toHaveText('Keep * and [brackets]');
    await shot(`notes-preserved-${theme}-${language}`);
  }
  await closeApp(app);
  await launch();
  await expect(view().locator('.mt-title')).toHaveText('Notes preservation');
  expect(await notes().innerText()).toContain('First decision\nSecond decision');
  await expect(notes().locator('a')).toHaveText('plan * [review]');
  await expect(notes().locator('u')).toHaveText('Keep * and [brackets]');
  expect(await app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id)).toBe(stored);
});

test('records the Stand-up from its card: Rukoo hides first, the transcript streams in, and Stop ends it', async () => {
  // The card offers recording from 15 minutes before an event until it ends, so the window's clock is set to five
  // minutes before the Stand-up. Voice's clock follows it, so the meeting's own clock reads right.
  const standup = standupAt();
  const offset = standup - 5 * 60 * 1000 - Date.now();
  await win.clock.install({ time: new Date(standup - 5 * 60 * 1000) });
  voice.handlers['meeting.start'] = function (args) {
    const id = this.meetingId();
    this.append('meeting.started', id, { title: args.title || '', startedAt: Date.now() + offset, tracks: ['mic', 'call'], screen: 'off', startedBy: 'rukoo', context: args.context || null });
    this.append('meeting.state', id, { state: 'recording', at: 0 });
    this.append('status', null, { recording: id, dictating: false });
    return { meeting: id };
  };
  voice.handlers['meeting.stop'] = function (args) {
    if (this.status.recording !== args.meeting) return { error: { code: 'not_recording', message: 'Not recording.' } };
    this.append('meeting.state', args.meeting, { state: 'processing', at: 15000, endedAt: Date.now() + offset, reason: 'rukoo' });
    this.append('status', null, { recording: null, dictating: false });
    return {};
  };
  // Every window's protection, at the moment Rukoo sends meeting.start.
  await app.evaluate(({ BrowserWindow }) => {
    const v = global.__semVoice;
    const command = v.bridge.command.bind(v.bridge);
    global.__protectedAtStart = null;
    v.bridge.command = (name, args) => {
      if (name === 'meeting.start') global.__protectedAtStart = BrowserWindow.getAllWindows().map((w) => w.isContentProtected());
      return command(name, args);
    };
  });
  await watchProtection();

  await win.keyboard.press('Control+2');
  await win.locator('[data-cal-view="day"]').click();
  await win.locator('[data-cal="today"]').click();
  await win.locator('.calendar [data-ev]', { hasText: 'Stand-up' }).first().click();
  const card = win.locator('.cal-pop');
  await expect(card.locator('h2')).toHaveText('Stand-up');
  await expect(card.locator('[data-pop="record"]')).toHaveText('Record with Rukoo Voice');
  await shot('card-record');
  await card.locator('[data-pop="record"]').click();

  // The meeting opens in its own mode, with the event linked and the guests to name the call after.
  await expect(win.locator('[data-mode="meeting"]')).toHaveAttribute('aria-selected', 'true');
  await expect(view().locator('.mt-title')).toHaveText('Stand-up');
  await expect(view().locator('.mt-state')).toHaveText('Recording');
  await expect(view().locator('.mt-event-title')).toHaveText('Stand-up');
  const start = voice.commands.find((c) => c.command === 'meeting.start');
  expect(start.args.title).toBe('Stand-up');
  expect(start.args.context.calendarEvent).toMatch(/standup/);
  if (CAN_HIDE) {
    expect(await app.evaluate(() => global.__protectedAtStart)).toEqual([true]);
    expect(await isProtected()).toEqual([true]);
    await expect(view().locator('.mt-hidden')).toBeVisible();
  }
  await expect(indicator()).toBeVisible();
  await expect(indicator().locator('.rec-time')).toHaveText(/^\d:\d\d$/);
  // The clock is in the tooltip as well, for the smallest title bar, which leaves it out of the button.
  await expect(indicator()).toHaveAttribute('title', /\n\d:\d\d(\n|$)/);
  const id = start && voice.status.recording;

  // Passages arrive while Voice records, in time order, with the voice's name once per stretch.
  voice.append('speaker', id, { id: 'mic', track: 'mic', label: 'You' });
  voice.append('speaker', id, { id: 'call-1', track: 'call', label: 'Speaker 1' });
  say(id, 'call', 2000, 'Morning all. Quick round: what did everyone do yesterday?');
  await expect(rows()).toHaveCount(1);
  await expect(rows().first().locator('.mt-name')).toHaveText('Speaker 1');
  say(id, 'mic', 6000, 'I finished the pricing page and sent it to Joris.');
  say(id, 'call', 10000, 'Thanks. Joris, can you review it before lunch?');
  say(id, 'call', 13500, 'Sure, I will have comments by twelve.');
  await expect(rows()).toHaveCount(4);
  await expect(rows().nth(1).locator('.mt-name')).toHaveText('You');
  await expect(rows().nth(3)).toHaveClass(/cont/);
  // A later revision replaces the passage in place.
  say(id, 'call', 2000, 'Morning, all. Quick round: what did everyone do yesterday?', { revision: 2 });
  await expect(rows().first().locator('.mt-text')).toHaveText('Morning, all. Quick round: what did everyone do yesterday?');
  await expect(rows()).toHaveCount(4);
  await expect(view().locator('.mt-live')).toHaveText('Listening…');

  // The indicator shows in Mail too, and brings the meeting back.
  await win.keyboard.press('Control+1');
  await expect(view()).toBeHidden();
  await expect(indicator()).toBeVisible();
  await indicator().click();
  await expect(view().locator('.mt-title')).toHaveText('Stand-up');

  // Pause and Resume, then Stop in two steps.
  await view().locator('[data-mt="pause"]').click();
  await expect(view().locator('.mt-state')).toHaveText('Paused');
  await expect(indicator()).toHaveClass(/is-paused/);
  await view().locator('[data-mt="resume"]').click();
  await expect(view().locator('.mt-state')).toHaveText('Recording');
  await view().locator('[data-mt="stop"]').click();
  await expect(view().locator('[data-mt="stop"]')).toHaveText('Stop recording?');
  expect(voice.commands.some((c) => c.command === 'meeting.stop')).toBe(false);
  await view().locator('[data-mt="stop"]').click();
  await expect(view().locator('.mt-state')).toHaveText('Finishing the transcript');
  expect(voice.commands.find((c) => c.command === 'meeting.stop').args.meeting).toBe(id);
  await expect(indicator()).toBeHidden();
  // Rukoo asks every window to show in recordings again. A Mac may keep the window hidden anyway: on macOS 27.2.1
  // isContentProtected() still returned true after the stop (#327), and Rukoo Voice leaves Rukoo out of its
  // recordings on a Mac whatever the setting (#329). So on a Mac the test checks what Rukoo asked; on Windows, what
  // the window took.
  if (process.platform === 'darwin') await expect.poll(askedProtection).toEqual([false]);
  else if (CAN_HIDE) await expect.poll(isProtected).toEqual([false]);
  voice.append('meeting.state', id, { state: 'done', at: 16000, endedAt: Date.now() + offset });
  await expect(view().locator('.mt-state')).toHaveCount(0);
  await expect(view().locator('[data-mt="stop"]')).toHaveCount(0);
});

test('lines that arrive while Calendar is open show when the meeting view comes back', async () => {
  const id = voiceStarts({ title: 'Planning' });
  await openMeetings();
  await expect(view().locator('.mt-title')).toHaveText('Planning');
  say(id, 'call', 2000, 'Shall we go through the roadmap?');
  await expect(rows()).toHaveCount(1);

  // Voice goes on recording while another mode shows; the meeting ends before the view comes back.
  await win.keyboard.press('Control+2');
  await expect(view()).toBeHidden();
  say(id, 'mic', 6000, 'Yes, the export comes first.');
  say(id, 'call', 10000, 'Then billing in March.');
  voice.append('meeting.state', id, { state: 'processing', at: 14000, endedAt: Date.now(), reason: 'user' });
  voice.append('status', null, { recording: null, dictating: false });
  await expect(indicator()).toBeHidden();
  // Main has them and sent its batch; a call to main after it comes back once the batch reached the hidden view.
  await expect.poll(() => app.evaluate((_, id) => {
    const v = global.__semVoice;
    const m = v.store.meeting(id);
    return Boolean(m && m.passages.length === 3 && m.meeting.state === 'processing' && !v.deltaTimer);
  }, id)).toBe(true);
  await win.evaluate(() => window.mail.call('voiceState'));

  await win.keyboard.press('Control+3');
  await expect(rows()).toHaveCount(3);
  await expect(rows().nth(1).locator('.mt-text')).toHaveText('Yes, the export comes first.');
  await expect(rows().nth(2).locator('.mt-text')).toHaveText('Then billing in March.');
  await expect(view().locator('.mt-live')).toHaveText('Rukoo Voice is finishing the transcript…');

  // What arrives after that goes on in place, as before.
  say(id, 'mic', 13000, 'Agreed.');
  await expect(rows()).toHaveCount(4);
  await expect(rows().nth(3).locator('.mt-text')).toHaveText('Agreed.');

  // A snapshot/refetch update (such as synced data from another computer) while hidden also redraws on return.
  await win.keyboard.press('Control+2');
  await expect(view()).toBeHidden();
  say(id, 'call', 16000, 'Sending the recap now.');
  const desktop = 'b'.repeat(32);
  voice.append('meeting.data', id, { writer: 'a'.repeat(32), data: { v: 1, device: desktop, name: 'Desktop', fields: { notes: { v: 'Follow up Friday.', at: Date.now() + 1000, by: desktop, base: 0 } } } });
  await expect.poll(() => app.evaluate((_, id) => {
    const v = global.__semVoice;
    const m = v.store.meeting(id);
    return Boolean(m && m.passages.length === 5 && m.notes?.text === 'Follow up Friday.' && !v.deltaTimer);
  }, id)).toBe(true);
  // First roundtrip waits for the refetch delta to reach the hidden view; second waits for its meetingGet to finish while still hidden.
  await win.evaluate(() => window.mail.call('voiceState'));
  await win.evaluate(() => window.mail.call('voiceState'));
  await win.keyboard.press('Control+3');
  await expect(rows()).toHaveCount(5);
  await expect(rows().nth(4).locator('.mt-text')).toHaveText('Sending the recap now.');
  await expect(view().locator('.mt-notes-input')).toHaveText('Follow up Friday.');
});

test('a meeting Rukoo Voice starts during the Stand-up stays unlinked until you link it, hides Rukoo, and the names picked from its guests survive a restart', async () => {
  test.setTimeout(120000);
  await openMeetings();
  await expect(view().locator('.mt-empty .t')).toHaveText('Record a meeting');
  const id = voiceStarts({ startedAt: standupAt() + 60 * 1000 });
  say(id, 'call', 1500, 'Shall we start? Joris is still on his way.');
  say(id, 'mic', 5200, 'Yes, let us go through the launch first.');

  // The view opens the new recording. The Stand-up is the one event around its start, but Rukoo doesn't guess
  // (#362): the meeting is named after its start and the call keeps Voice's label.
  await expect(view().locator('.mt-state')).toHaveText('Recording');
  await expect(view().locator('.mt-event-box .mt-quiet')).toHaveText('Not linked to an event');
  await expect(view().locator('[data-mt="event"]')).toHaveText('Link');
  await expect(view().locator('.mt-title')).toHaveText('Meeting at 09:31');
  await expect(person('call-1').locator('.mt-person-name')).toHaveText('Speaker 1');
  await win.waitForTimeout(1000);
  expect(await app.evaluate((_e, id) => global.__semVoice.get(id).meeting.eventId, id)).toBe(null);
  await expect(view().locator('.mt-event-title')).toHaveCount(0);

  // The person links it: Link offers the events around the start.
  await view().locator('[data-mt="event"]').click();
  await expect(win.locator('.menu .menu-heading')).toHaveText('Events around the start');
  await win.locator('.menu button', { hasText: 'Stand-up' }).click();
  await expect(view().locator('.mt-event-title')).toHaveText('Stand-up', { timeout: 10000 });
  await expect(view().locator('.mt-title')).toHaveText('Stand-up');
  if (CAN_HIDE) await expect.poll(isProtected).toEqual([true]);
  await expect(indicator()).toBeVisible();

  // Two guests can be the voice on the call, so Rukoo asks instead of guessing.
  await expect(person('call-1').locator('.mt-person-name')).toHaveText('Speaker 1');
  await expect(person('call-1').locator('.mt-person-sub')).toHaveText('Choose who this is');
  await person('call-1').click();
  const menu = win.locator('.menu');
  await expect(menu.locator('.menu-heading')).toHaveText('Guests of Stand-up');
  await expect(menu.locator('button')).toHaveText([/Sanne de Vries/, /Joris Bakker/, /Someone else/]);
  await menu.locator('button', { hasText: 'Sanne de Vries' }).click();
  await expect(person('call-1').locator('.mt-person-name')).toHaveText('Sanne de Vries');
  await expect(person('call-1').locator('.mt-person-sub')).toHaveText('sanne@example.com');
  await expect(rows().first().locator('.mt-name')).toHaveText('Sanne de Vries');
  await expect(rows().nth(1).locator('.mt-name')).toHaveText('You');

  // A correction and notes are Rukoo's own too.
  await rows().first().locator('.mt-text').dblclick();
  await view().locator('.mt-edit').fill('Shall we start? Joris is on his way.');
  await view().locator('.mt-edit').press('Enter');
  await expect(rows().first().locator('.mt-text')).toHaveText('Shall we start? Joris is on his way.');
  await expect(rows().first().locator('.mt-corrected')).toHaveText('Corrected by you');
  await view().locator('.mt-notes-input').fill('Launch first, then pricing.');
  await view().locator('.mt-notes-input').blur();
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  // The keyboard path: the transcript is one tab stop, arrows move, Enter corrects and Escape leaves it as it was.
  await view().locator('.mt-transcript').focus();
  await win.keyboard.press('ArrowDown');
  await expect(rows().first()).toBeFocused();
  await win.keyboard.press('ArrowDown');
  await expect(rows().nth(1)).toBeFocused();
  await win.keyboard.press('Enter');
  await expect(view().locator('.mt-edit')).toBeFocused();
  await win.keyboard.type(' Typed, then dropped.');
  await win.keyboard.press('Escape');
  await expect(rows().nth(1).locator('.mt-text')).toHaveText('Yes, let us go through the launch first.');
  await expect(rows().nth(1)).toBeFocused();

  await closeApp(app);
  await launch();
  await expect(view().locator('.mt-title')).toHaveText('Stand-up', { timeout: 20000 });
  await expect(person('call-1').locator('.mt-person-name')).toHaveText('Sanne de Vries');
  await expect(rows().first().locator('.mt-name')).toHaveText('Sanne de Vries');
  await expect(rows().first().locator('.mt-text')).toHaveText('Shall we start? Joris is on his way.');
  await expect(view().locator('.mt-notes-input')).toHaveText('Launch first, then pricing.');
  // Voice still records: after the restart Rukoo hides again and shows the clock.
  await expect.poll(connected, { timeout: 10000 }).toBe(true);
  if (CAN_HIDE) await expect.poll(isProtected).toEqual([true]);
  await expect(indicator()).toBeVisible();
});

test('three voices on the call keep their names', async () => {
  test.setTimeout(180000);
  await openMeetings();
  // With speaker labels Voice sends a call voice right before its first passage: at the start there is only you.
  const id = voiceStarts({ startedAt: standupAt() + 60 * 1000, speakers: [MIC] });
  await linkTo('Stand-up');
  voice.append('speaker', id, callVoice(1));
  say(id, 'call', 1500, 'Shall we start with the numbers?');
  say(id, 'mic', 4000, 'Yes, go ahead.');
  // Numbers follow the order Voice first heard each voice, but call-10's first passage can arrive before call-2's.
  voice.append('speaker', id, callVoice(10));
  say(id, 'call', 7000, 'Sorry, I joined late.', { speaker: 'call-10' });
  voice.append('speaker', id, callVoice(2));
  say(id, 'call', 10000, 'The numbers are in.', { speaker: 'call-2' });
  const names = () => view().locator('.mt-people .mt-person-name');
  await expect(names()).toHaveText(['You', 'Speaker 1', 'Speaker 2', 'Speaker 10']);
  // An unnamed voice's monogram is its number: Speaker 1 and Speaker 10 would both be "S1".
  await expect(view().locator('.mt-people button.mt-person .mt-av')).toHaveText(['1', '2', '10']);
  await expect(rows()).toHaveCount(4);
  await expect(person('call-1').locator('.mt-person-sub')).toHaveText('Choose who this is');

  // call-2 gets a name from the Stand-up's guests.
  const menu = win.locator('.menu');
  await person('call-2').click();
  await expect(menu.locator('button')).toHaveText([/Sanne de Vries/, /Joris Bakker/, /Someone else/]);
  await menu.locator('button', { hasText: 'Sanne de Vries' }).click();
  await expect(person('call-2').locator('.mt-person-name')).toHaveText('Sanne de Vries');
  await expect(rows().nth(3).locator('.mt-name')).toHaveText('Sanne de Vries');

  // Another voice's picker offers Sanne after Joris, marked, and she can still be picked.
  const sanne = menu.locator('button', { hasText: 'Sanne de Vries' });
  await person('call-10').click();
  await expect(menu.locator('button')).toHaveText([/Joris Bakker/, /Sanne de Vries/, /Someone else/]);
  await expect(sanne.locator('.ms')).toHaveText('Already chosen for Sanne de Vries');
  await expect(sanne).toBeEnabled();
  await expect(menu.locator('button', { hasText: 'Joris Bakker' }).locator('.ms')).toHaveText('joris@example.com');
  await win.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // A passage Voice couldn't place yet shows Someone; its revision with the voice takes Sanne's name.
  say(id, 'call', 14000, "Okay, let's look at them.", { speaker: null });
  await expect(rows()).toHaveCount(5);
  await expect(rows().nth(4).locator('.mt-name')).toHaveText('Someone');
  say(id, 'call', 14000, "Okay, let's look at them.", { speaker: 'call-2', revision: 2 });
  await expect(rows().nth(4).locator('.mt-name')).toHaveText('Sanne de Vries');
  await expect(rows()).toHaveCount(5);

  // The People card and call-10's open picker, in both themes and languages, wide and narrow.
  for (const [width, height, size] of [[1500, 950, 'wide'], [760, 900, 'narrow']]) {
    await setSize(width, height);
    for (const language of ['en', 'nl']) {
      await setLanguage(language);
      for (const theme of ['dark', 'light']) {
        await setTheme(theme);
        if (size === 'narrow') await view().locator('[data-mt-tab="people"]').click();
        await expect(person('call-10')).toBeVisible();
        if (language === 'nl') await expect(names()).toHaveText(['Jij', 'Spreker 1', 'Sanne de Vries', 'Spreker 10']);
        await shot(`speakers-${size}-${theme}-${language}`);
        await person('call-10').click();
        await expect(sanne.locator('.ms')).toHaveText(language === 'nl' ? 'Al gekozen voor Sanne de Vries' : 'Already chosen for Sanne de Vries');
        await shot(`speakers-menu-${size}-${theme}-${language}`);
        await win.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
      }
    }
  }
  await setLanguage('en');

  // After a restart the names are still on their voices.
  await closeApp(app);
  await launch();
  await expect(view().locator('.mt-title')).toHaveText('Stand-up', { timeout: 20000 });
  await expect(names()).toHaveText(['You', 'Speaker 1', 'Sanne de Vries', 'Speaker 10']);
  await expect(rows()).toHaveCount(5);
  await expect(rows().nth(3).locator('.mt-name')).toHaveText('Sanne de Vries');
  await expect(rows().nth(4).locator('.mt-name')).toHaveText('Sanne de Vries');
  await expect(rows().nth(2).locator('.mt-name')).toHaveText('Speaker 10');
});

const hear = (speaker) => win.locator(`.meeting [data-mt="hear"][data-speaker="${speaker}"]`);
const player = () => win.locator('.meeting .mt-player');
const playButton = () => player().locator('[data-mt="clip-play"]');
const peopleNames = () => win.locator('.meeting .mt-people .mt-person-name');
// The audio media.open stretches Rukoo asked Voice for, as [start, end].
const audioAsked = () => voice.commands.filter((c) => c.command === 'media.open' && c.args.kind === 'audio').map((c) => [c.args.start, c.args.end]);

test('each voice has a player: it plays a clip of that voice, steps through its clips, and Assign moves on to the next voice', async () => {
  test.setTimeout(240000);
  await openMeetings();
  const id = voiceStarts({ startedAt: standupAt() + 60 * 1000, speakers: [MIC] });
  await linkTo('Stand-up');
  voice.append('speaker', id, callVoice(1));
  say(id, 'call', 1000, 'Shall we start with the numbers?');
  say(id, 'mic', 4500, 'Yes, go ahead.');
  voice.append('speaker', id, callVoice(2));
  say(id, 'call', 8000, 'The numbers are in.', { speaker: 'call-2' });
  say(id, 'call', 12000, 'Can someone pull the churn figures?');
  await expect(rows()).toHaveCount(4);

  // Your microphone is one voice that anyone next to you speaks into, until it is split after the meeting.
  await expect(view().locator('.mt-people .mt-group')).toHaveText(['At your microphone', 'On the call']);
  await expect(person('mic').locator('.mt-person-sub')).toHaveText('You and anyone next to you');
  await expect(view().locator('.mt-split')).toContainText('Once the meeting has ended');
  await expect(view().locator('[data-mt="hear-each"]')).toHaveCount(0);

  // While Voice records, a clip shows its words and plays nothing: Voice would record it as call audio.
  await hear('call-1').click();
  await expect(player()).toContainText('Shall we start with the numbers?');
  await expect(playButton()).toBeDisabled();
  await expect(player().locator('.mt-pnote')).toContainText('Clips play after Stop');
  await expect(player().locator('.mt-pcount')).toHaveText('1 of 2');
  await expect(rows().nth(0)).toHaveClass(/is-clip/);
  await player().locator('[data-mt="clip-next"]').click();
  await expect(player()).toContainText('Can someone pull the churn figures?');
  await expect(rows().nth(3)).toHaveClass(/is-clip/);
  await expect(rows().nth(0)).not.toHaveClass(/is-clip/);
  await shot('voices-recording-en');
  expect(audioAsked()).toEqual([]);

  // The meeting ends: the same player plays, from a WAV Voice cuts for the passage.
  voice.append('meeting.state', id, { state: 'done', at: 16000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false });
  await expect(playButton()).toBeEnabled({ timeout: 10000 });
  await expect(view().locator('[data-mt="hear-each"]')).toBeVisible();
  await playButton().click();
  await expect(playButton()).toHaveAttribute('aria-label', 'Pause', { timeout: 10000 });
  expect(audioAsked()).toContainEqual([12000, 15000]);
  // The window really plays the WAV Voice cut.
  const playing = () => win.evaluate(() => [...document.querySelectorAll('audio.mt-clip-audio')].map((a) => ({ paused: a.paused, wav: a.src.startsWith('data:audio/wav;base64,') })));
  await expect.poll(playing).toEqual([{ paused: false, wav: true }]);
  await expect(rows().nth(3)).toHaveClass(/is-playing/);
  await expect(hear('call-1')).toHaveAttribute('aria-pressed', 'true');
  // While it plays, the first clip of the next voice without a name, where Assign goes, comes ahead of time.
  await expect.poll(audioAsked).toContainEqual([8000, 11000]);

  // The keyboard works inside the player: Left takes the previous clip and plays it, Space pauses.
  await player().locator('[data-mt="assign"]').focus();
  await win.keyboard.press('ArrowLeft');
  await expect(player()).toContainText('Shall we start with the numbers?');
  await expect(playButton()).toHaveAttribute('aria-label', 'Pause', { timeout: 10000 });
  expect(audioAsked()).toContainEqual([1000, 4000]);
  await win.keyboard.press(' ');
  await expect(playButton()).toHaveAttribute('aria-label', 'Play');
  await expect(menu()).toHaveCount(0);

  // Captures of the player while a clip plays, wide and narrow, in both themes and languages.
  await playButton().click();
  for (const [width, height, size] of [[1500, 950, 'wide'], [760, 900, 'narrow']]) {
    await resizeTo(width, height);
    for (const language of ['en', 'nl']) {
      await setLanguage(language);
      for (const theme of ['dark', 'light']) {
        await setTheme(theme);
        if (size === 'narrow') await view().locator('[data-mt-tab="people"]').click();
        await expect(player()).toBeVisible();
        await shot(`voices-player-${size}-${theme}-${language}`);
      }
    }
  }
  await resizeTo(1500, 950);
  await setLanguage('en');
  await setTheme('dark');

  // Assign names the voice from the Stand-up's guests, and the player moves on to the next voice without a name.
  await player().locator('[data-mt="assign"]').click();
  await expect(menu().locator('button')).toHaveText([/Sanne de Vries/, /Joris Bakker/, /Someone else/]);
  await shot('voices-assign-dark-en');
  await menu().locator('button', { hasText: 'Joris Bakker' }).click();
  await expect(person('call-1').locator('.mt-person-name')).toHaveText('Joris Bakker');
  await expect(rows().nth(0).locator('.mt-name')).toHaveText('Joris Bakker');
  await expect(player()).toHaveAttribute('data-player', 'call-2');
  await expect(player()).toContainText('The numbers are in.');
  await expect(playButton()).toBeFocused();
  await expect(rows().nth(2)).toHaveClass(/is-clip/);
  // Escape closes the player and goes back to the voice's play button.
  await win.keyboard.press('Escape');
  await expect(player()).toHaveCount(0);
  await expect(hear('call-2')).toBeFocused();
  // Hear each voice opens the first voice still without a name, and plays it.
  await view().locator('[data-mt="hear-each"]').click();
  await expect(player()).toHaveAttribute('data-player', 'call-2');
  await expect(playButton()).toHaveAttribute('aria-label', 'Pause', { timeout: 10000 });
  // Another meeting starts recording: the clip stops, because Voice records everything this computer plays, and the
  // finished meeting's player says why it waits.
  const other = voice.meetingId();
  voice.append('meeting.started', other, { title: 'Next call', startedAt: Date.now(), tracks: ['mic', 'call'], screen: 'off', startedBy: 'voice', context: null });
  voice.append('meeting.state', other, { state: 'recording', at: 0 });
  voice.append('status', null, { recording: other, dictating: false });
  await expect(view().locator('.mt-title')).toHaveText('Next call', { timeout: 10000 });
  await expect.poll(() => win.evaluate(() => [...document.querySelectorAll('audio.mt-clip-audio')].map((a) => a.paused))).toEqual([true]);
  await win.locator(`.sidebar [data-mt-open="${id}"]`).click();
  await hear('call-2').click();
  await expect(player().locator('.mt-pnote')).toContainText('Clips play when no meeting records.');
  await expect(playButton()).toBeDisabled();
  voice.append('meeting.state', other, { state: 'done', at: 3000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false });
  await expect(playButton()).toBeEnabled({ timeout: 10000 });
  // Without Voice, the player says the clips need it.
  await voice.close();
  await expect(player().locator('.mt-pnote')).toContainText('Clips play while Rukoo Voice runs.', { timeout: 15000 });
  await expect(playButton()).toBeDisabled();
});

test('the microphone splits into the voices of the people next to you, who can be named, be you, or be one voice again', async () => {
  test.setTimeout(240000);
  await openMeetings();
  const id = voiceStarts({ startedAt: standupAt() + 60 * 1000, speakers: [MIC] });
  await linkTo('Stand-up');
  voice.append('speaker', id, callVoice(1));
  say(id, 'call', 1000, 'Can someone pull the churn figures before Thursday?');
  say(id, 'mic', 4500, 'I can do that, I have the export open already.');
  say(id, 'mic', 9000, 'Thanks. Then the launch checklist.');
  say(id, 'mic', 13000, 'One of the two labels is mine.');
  voice.append('meeting.state', id, { state: 'done', at: 17000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false });
  await expect(rows()).toHaveCount(4);
  const split = () => view().locator('.mt-split');
  await expect(split().locator('[data-mt="split"]')).toBeEnabled({ timeout: 10000 });
  await expect(split()).toContainText('When someone next to you spoke too');
  // Before the split the microphone's player plays all of it.
  await hear('mic').click();
  await expect(player()).toContainText('I can do that');
  await expect(player().locator('.mt-pcount')).toHaveText('1 of 3');
  await expect(player().locator('[data-mt="assign"]')).toHaveCount(0);
  await win.keyboard.press('Escape');
  await shot('split-before-en');

  // A Voice that doesn't know the command: Rukoo says to update it, and can ask again.
  await split().locator('[data-mt="split"]').click();
  await expect(split()).toContainText('Update Rukoo Voice to split your microphone into voices.');

  // Voice labels the microphone: twice "running", then the new voice and the passages that moved, then done.
  let asked = 0;
  voice.handlers['speakers.split'] = function (args) {
    asked += 1;
    if (args.track !== 'mic') return { error: { code: 'bad_request', message: 'mic only' } };
    if (asked < 3) return { state: 'running', at: asked * 6000, end: 17000 };
    if (asked === 3) {
      this.append('speaker', args.meeting, { id: 'mic-2', track: 'mic', label: 'Microphone 2' });
      this.append('passage', args.meeting, { id: pid('mic', 4500), track: 'mic', speaker: 'mic-2', start: 4500, end: 7500, text: 'I can do that, I have the export open already.', revision: 2, dictation: false, language: 'en' });
      // A passage two voices shared is cut where the voice changes: its first piece keeps the id, the rest is new.
      this.append('passage', args.meeting, { id: pid('mic', 13000), track: 'mic', speaker: 'mic-2', start: 13000, end: 15000, text: 'One of the two labels is mine.', revision: 2, dictation: false, language: 'en' });
      this.append('passage', args.meeting, { id: pid('mic', 15000), track: 'mic', speaker: 'mic', start: 15000, end: 16000, text: 'Good, thanks.', revision: 1, dictation: false, language: 'en' });
    }
    return { state: 'done', voices: 2 };
  };
  await split().locator('[data-mt="split"]').click();
  await expect(split()).toContainText(/Telling the voices apart… \d+%/);
  await shot('split-running-en');
  await expect(peopleNames()).toHaveText(['You', 'Speaker A', 'Speaker 1'], { timeout: 15000 });
  await expect(split()).toHaveCount(0);
  await expect(rows().nth(1).locator('.mt-name')).toHaveText('Speaker A');
  await expect(rows().nth(2).locator('.mt-name')).toHaveText('You');
  await expect(rows().nth(3).locator('.mt-name')).toHaveText('Speaker A');
  await expect(rows()).toHaveCount(5);
  await expect(rows().nth(3).locator('.mt-text')).toHaveText('One of the two labels is mine.');
  await expect(rows().nth(4).locator('.mt-name')).toHaveText('You');
  await expect(rows().nth(4).locator('.mt-text')).toHaveText('Good, thanks.');
  await expect(person('mic').locator('.mt-person-sub')).toHaveCount(0);
  expect(voice.commands.filter((c) => c.command === 'speakers.split').every((c) => c.args.track === 'mic' && c.args.meeting === id)).toBe(true);

  // Speaker A is someone at your microphone: hear them, then name them from the Stand-up's guests.
  await hear('mic-2').click();
  await expect(player().locator('.mt-pcount')).toHaveText('1 of 2');
  await player().locator('[data-mt="assign"]').click();
  await expect(menu().locator('button')).toHaveText([/This is me/, /Sanne de Vries/, /Joris Bakker/, /Someone else/]);
  await win.keyboard.press('Escape');
  for (const language of ['en', 'nl']) {
    await setLanguage(language);
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      if (!(await player().count())) await hear('mic-2').click();
      await player().locator('[data-mt="assign"]').click();
      await expect(menu().locator('button').first()).toHaveText(language === 'nl' ? 'Dit ben ik' : 'This is me');
      await shot(`split-voices-${theme}-${language}`);
      await win.keyboard.press('Escape');
      await expect(menu()).toHaveCount(0);
    }
  }
  await setLanguage('en');
  await setTheme('dark');
  await person('mic-2').click();
  await menu().locator('button', { hasText: 'Joris Bakker' }).click();
  await expect(rows().nth(1).locator('.mt-name')).toHaveText('Joris Bakker');

  // "This is me": the user was the other voice. Their name goes, and the microphone's first voice gets the letter.
  await person('mic-2').click();
  await menu().locator('button', { hasText: 'This is me' }).click();
  await expect(peopleNames()).toHaveText(['You', 'Speaker A', 'Speaker 1']);
  await expect(person('mic-2').locator('.mt-person-name')).toHaveText('You');
  await expect(rows().nth(1).locator('.mt-name')).toHaveText('You');
  await expect(rows().nth(2).locator('.mt-name')).toHaveText('Speaker A');
  await person('mic').click();
  await menu().locator('button', { hasText: 'This is me' }).click();
  await expect(person('mic').locator('.mt-person-name')).toHaveText('You');

  // Show as one voice: everything at the microphone is the user's again, and the voices can come back.
  await person('mic').click();
  await menu().locator('button', { hasText: 'Show as one voice' }).click();
  await expect(peopleNames()).toHaveText(['You', 'Speaker 1']);
  await expect(rows().nth(1).locator('.mt-name')).toHaveText('You');
  await expect(rows().nth(3).locator('.mt-name')).toHaveText('You');
  await expect(split().locator('[data-mt="unjoin"]')).toBeVisible();

  // After a restart the microphone is still one voice, and Voice isn't asked again to show the voices.
  const asks = asked;
  await closeApp(app);
  await launch();
  await expect(view().locator('.mt-title')).toHaveText('Stand-up', { timeout: 20000 });
  await expect(peopleNames()).toHaveText(['You', 'Speaker 1']);
  await split().locator('[data-mt="unjoin"]').click();
  await expect(peopleNames()).toHaveText(['You', 'Speaker A', 'Speaker 1']);
  await expect(rows().nth(1).locator('.mt-name')).toHaveText('Speaker A');
  expect(asked).toBe(asks);
});

test('a voice whose words a correction hides after a split can still be heard, and other clips leave its speech out', async () => {
  test.setTimeout(120000);
  await openMeetings();
  const id = voiceStarts({ startedAt: standupAt() + 60 * 1000, speakers: [MIC] });
  await linkTo('Stand-up');
  voice.append('speaker', id, callVoice(1));
  say(id, 'mic', 1000, 'Thanks, Pieter. I can do that.', { end: 6000 });
  say(id, 'call', 4500, 'Great. Then the launch checklist.', { end: 9000 });
  voice.append('meeting.state', id, { state: 'done', at: 10000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false });
  await expect(rows()).toHaveCount(2);
  // The user corrects their passage, then splits the microphone: someone next to them said its second half.
  await rows().first().locator('.mt-text').dblclick();
  await view().locator('.mt-edit').fill('Thanks, Pieter! I can do that.');
  await view().locator('.mt-edit').press('Enter');
  await expect(rows().first().locator('.mt-corrected')).toHaveText('Corrected by you');
  voice.handlers['speakers.split'] = function (args) {
    this.append('speaker', args.meeting, { id: 'mic-2', track: 'mic', label: 'Microphone 2' });
    this.append('passage', args.meeting, { id: pid('mic', 1000), track: 'mic', speaker: 'mic', start: 1000, end: 3000, text: 'Thanks, Pieter.', revision: 2, dictation: false, language: 'en' });
    this.append('passage', args.meeting, { id: pid('mic', 3000), track: 'mic', speaker: 'mic-2', start: 3000, end: 6000, text: 'I can do that.', revision: 1, dictation: false, language: 'en' });
    return { state: 'done', voices: 2 };
  };
  await view().locator('.mt-split [data-mt="split"]').click({ timeout: 10000 });
  await expect(peopleNames()).toHaveText(['You', 'Speaker A', 'Speaker 1'], { timeout: 15000 });
  // The correction stays whole, so Speaker A's words show only inside it.
  await expect(rows()).toHaveCount(2);
  await expect(rows().first().locator('.mt-text')).toHaveText('Thanks, Pieter! I can do that.');

  // Speaker A can still be heard: the clip plays their own words where nobody else speaks, and marks the correction.
  await hear('mic-2').click();
  await expect(player()).toContainText('I can do that.');
  await expect(player().locator('.mt-pcount')).toHaveText('1 of 1');
  await expect(playButton()).toHaveAttribute('aria-label', 'Pause', { timeout: 10000 });
  expect(audioAsked()).toContainEqual([3000, 4500]);
  await expect(rows().first()).toHaveClass(/is-clip/);
  await shot('voices-hidden-piece-en');

  // Speaker 1 talked over Speaker A: their clip starts where Speaker A stopped.
  await hear('call-1').click();
  await expect(player()).toContainText('Then the launch checklist.');
  await expect(playButton()).toHaveAttribute('aria-label', 'Pause', { timeout: 10000 });
  expect(audioAsked()).toContainEqual([6000, 9000]);
});

// ---------- identifying the speakers on the call after the meeting (speakers.diarize) ----------

const callRow = () => view().locator('.mt-people .mt-callrow');
const identify = () => callRow().locator('[data-mt="diarize-call"]');
// The speakers.diarize commands Rukoo sent, as their arguments.
const diarizeAsked = () => voice.commands.filter((c) => c.command === 'speakers.diarize').map((c) => c.args);
// A passage as Voice sends it again after labelling the call: the next revision, with the voice it found.
const relabel = (id, start, end, text, speaker, revision = 2) => voice.append('passage', id, { id: pid('call', start), track: 'call', speaker, start, end, text, revision, dictation: false, language: 'en' });
// Voice finished the meeting: its state, and its status without a recording, which keeps the speaker labelling.
function finish(id, at = 20000) {
  voice.append('meeting.state', id, { state: 'done', at, endedAt: Date.now() });
  voice.append('status', null, { ...voice.status, recording: null, dictating: false });
}

test('Identify speakers on a finished call names the model, shows its progress, then the new voices in the People card and the transcript, and offers to run it again', async () => {
  test.setTimeout(240000);
  await openMeetings();
  const id = voiceStarts({ title: 'Roadmap sync' });
  say(id, 'call', 1000, 'Shall we look at the roadmap?');
  say(id, 'mic', 4500, 'Yes, I have it open.');
  say(id, 'call', 8000, 'I think the third quarter is too full.');
  say(id, 'call', 12000, 'Agreed, move the export to the fourth. That works for me.', { end: 16000 });
  await expect(rows()).toHaveCount(4);

  // While Voice records, the row says when it can run, quietly and without a button.
  await expect(view().locator('.mt-people .mt-group')).toHaveText(['At your microphone', 'On the call']);
  await expect(callRow()).toContainText('Identify speakers');
  await expect(callRow()).toContainText('Available once the meeting finishes');
  await expect(identify()).toHaveCount(0);

  finish(id);
  await expect(identify()).toBeEnabled({ timeout: 10000 });
  await expect(identify()).toContainText('Identify speakers');
  await expect(identify()).toContainText('Uses Nemotron');
  // Another model chosen in Voice's Settings shows at once, and a cloud service says the call's audio goes to it.
  voice.append('status', null, { ...voice.status, diarization: { provider: 'pyannoteai', model: 'precision-3', ready: true } });
  await expect(identify()).toContainText('Sends call audio to pyannoteAI · precision-3');
  await shot('diarize-identify-en');

  // Voice labels the call: running three times, then the new voice, the passages that moved and one it cut, then done.
  voice.diarize = {
    steps: 3,
    voices: 2,
    engine: 'pyannoteai',
    model: 'precision-3',
    events(meeting) {
      this.append('speaker', meeting, callVoice(2));
      relabel(meeting, 8000, 11000, 'I think the third quarter is too full.', 'call-2');
      relabel(meeting, 12000, 14000, 'Agreed, move the export to the fourth.', 'call-1');
      this.append('passage', meeting, { id: pid('call', 14000), track: 'call', speaker: 'call-2', start: 14000, end: 16000, text: 'That works for me.', revision: 1, dictation: false, language: 'en' });
    }
  };
  // By keyboard: the row keeps the focus while its button gives way to the progress. This script measures its progress
  // in at and end, as an older Voice's pyannoteAI adapter does; a cloud service shows where it is, never a percentage
  // (Nemotron's measured percentage shows at the microphone's split).
  await identify().focus();
  await win.keyboard.press('Enter');
  await expect(callRow().locator('[aria-live="polite"]')).toHaveText(/^(Identifying speakers…|Uploading call audio to pyannoteAI…)$/);
  await expect(callRow()).toBeFocused();
  await expect(callRow().locator('[aria-live="polite"]')).toHaveText('Identifying speakers on pyannoteAI…', { timeout: 5000 });
  await expect(callRow().locator('[aria-live="polite"]')).not.toContainText('%');
  await shot('diarize-running-en');

  await expect(peopleNames()).toHaveText(['You', 'Speaker 1', 'Speaker 2'], { timeout: 15000 });
  await expect(rows()).toHaveCount(5);
  await expect(rows().nth(2).locator('.mt-name')).toHaveText('Speaker 2');
  await expect(rows().nth(3).locator('.mt-name')).toHaveText('Speaker 1');
  await expect(rows().nth(3).locator('.mt-text')).toHaveText('Agreed, move the export to the fourth.');
  await expect(rows().nth(4).locator('.mt-name')).toHaveText('Speaker 2');
  await expect(rows().nth(4).locator('.mt-text')).toHaveText('That works for me.');
  await expect(identify()).toContainText('Re-identify speakers', { timeout: 10000 });
  await expect(identify()).toContainText('Sends call audio to pyannoteAI · precision-3. Speaker labels may change; your notes and edits stay.');
  // force goes with the first command only; the polls ask how it goes.
  const asked = diarizeAsked();
  expect(asked[0]).toEqual({ meeting: id, track: 'call', force: true });
  expect(asked.length).toBe(4);
  expect(asked.slice(1).every((a) => a.meeting === id && a.track === 'call' && !('force' in a))).toBe(true);

  // Wide and narrow, in both themes and languages.
  for (const [width, height, size] of [[1500, 950, 'wide'], [760, 900, 'narrow']]) {
    await resizeTo(width, height);
    for (const language of ['en', 'nl']) {
      await setLanguage(language);
      for (const theme of ['dark', 'light']) {
        await setTheme(theme);
        if (size === 'narrow') await view().locator('[data-mt-tab="people"]').click();
        await expect(identify()).toContainText(language === 'nl' ? 'Sprekers opnieuw herkennen' : 'Re-identify speakers');
        await expect(identify()).toContainText(
          language === 'nl'
            ? 'Stuurt gespreksaudio naar pyannoteAI · precision-3. Sprekerlabels kunnen veranderen; je notities en correcties blijven.'
            : 'Sends call audio to pyannoteAI · precision-3. Speaker labels may change; your notes and edits stay.'
        );
        // Nothing in the row runs past the card.
        const fits = await callRow().evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll('.mt-split-label, .mt-split-hint')].every((x) => x.scrollWidth <= x.clientWidth + 1));
        expect(fits).toBe(true);
        await shot(`diarize-done-${size}-${theme}-${language}`);
      }
    }
  }
  await resizeTo(1500, 950);
  await setLanguage('en');
  await setTheme('dark');

  // What the labelling found stays across a restart.
  await closeApp(app);
  await launch();
  await expect.poll(connected, { timeout: 10000 }).toBe(true);
  await openMeetings();
  await expect(peopleNames()).toHaveText(['You', 'Speaker 1', 'Speaker 2'], { timeout: 20000 });
  await expect(identify()).toContainText('Re-identify speakers');
});

test("Re-identify speakers runs the model Voice's Settings chose now over the call's voices, drops a voice it no longer hears, and keeps the user's names, corrections and notes", async () => {
  test.setTimeout(180000);
  await openMeetings();
  const id = voiceStarts({ startedAt: standupAt() + 60 * 1000, speakers: [MIC] });
  await linkTo('Stand-up');
  voice.append('speaker', id, callVoice(1));
  say(id, 'call', 1000, 'Shall we start with the numbers?');
  say(id, 'mic', 4500, 'Yes, go ahead.');
  voice.append('speaker', id, callVoice(2));
  say(id, 'call', 8000, 'The numbers are in.', { speaker: 'call-2' });
  voice.append('speaker', id, callVoice(3));
  say(id, 'call', 12000, 'And churn is down again.', { speaker: 'call-3' });
  finish(id);
  await expect(peopleNames()).toHaveText(['You', 'Speaker 1', 'Speaker 2', 'Speaker 3']);
  await expect(identify()).toContainText('Re-identify speakers', { timeout: 10000 });
  await expect(identify()).toContainText('Uses Nemotron. Speaker labels may change; your notes and edits stay.');

  // The user names two voices, corrects a passage and writes notes.
  await person('call-1').click();
  await menu().locator('button', { hasText: 'Sanne de Vries' }).click();
  await expect(person('call-1').locator('.mt-person-name')).toHaveText('Sanne de Vries');
  await person('call-3').click();
  await menu().locator('button', { hasText: 'Joris Bakker' }).click();
  await expect(person('call-3').locator('.mt-person-name')).toHaveText('Joris Bakker');
  await rows().first().locator('.mt-text').dblclick();
  await view().locator('.mt-edit').fill('Shall we start with the numbers? Joris is late.');
  await view().locator('.mt-edit').press('Enter');
  await expect(rows().first().locator('.mt-corrected')).toHaveText('Corrected by you');
  await view().locator('.mt-notes-input').fill('Numbers first, churn second.');
  await view().locator('.mt-notes-input').blur();
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  await shot('diarize-reidentify-before-en');

  // Another model hears Speaker 3's words as Speaker 2's: Voice moves the passage, then says call-3 is gone.
  voice.append('status', null, { ...voice.status, diarization: { provider: 'pyannoteai', model: 'precision-3', ready: true } });
  await expect(identify()).toContainText('Sends call audio to pyannoteAI · precision-3. Speaker labels may change; your notes and edits stay.');
  voice.diarize = {
    steps: 1,
    voices: 2,
    engine: 'pyannoteai',
    model: 'precision-3',
    events(meeting) {
      relabel(meeting, 12000, 15000, 'And churn is down again.', 'call-2');
      this.append('speaker.removed', meeting, { id: 'call-3' });
    }
  };
  await identify().click();
  await expect(peopleNames()).toHaveText(['You', 'Sanne de Vries', 'Speaker 2'], { timeout: 15000 });
  await expect(person('call-3')).toHaveCount(0);
  await expect(rows().nth(3).locator('.mt-name')).toHaveText('Speaker 2');
  await expect(rows().first().locator('.mt-text')).toHaveText('Shall we start with the numbers? Joris is late.');
  await expect(rows().first().locator('.mt-corrected')).toHaveText('Corrected by you');
  await expect(rows().first().locator('.mt-name')).toHaveText('Sanne de Vries');
  await expect(view().locator('.mt-notes-input')).toContainText('Numbers first, churn second.');
  await expect(identify()).toContainText('Re-identify speakers', { timeout: 10000 });
  expect(diarizeAsked()[0]).toEqual({ meeting: id, track: 'call', force: true });
  await shot('diarize-reidentify-after-en');
});

test("when Voice can't identify the speakers the row says why and Try again works; one voice offers Run again", async () => {
  test.setTimeout(180000);
  await openMeetings();
  const id = voiceStarts({ title: 'Vendor call' });
  say(id, 'call', 1000, 'Thanks for having us.');
  say(id, 'mic', 4500, 'Welcome, shall we start?');
  say(id, 'call', 8000, 'Sure, here is the proposal.');
  finish(id);
  // A service that isn't set up yet says so before the user asks.
  voice.append('status', null, { ...voice.status, diarization: { provider: 'pyannoteai', model: 'precision-3', ready: false } });
  await expect(identify()).toContainText("Sends call audio to pyannoteAI · precision-3. Set it up in Rukoo Voice's Settings first.", { timeout: 10000 });

  // No API key, then no consent to send the audio: each says where to fix it, in both languages, and Try again says
  // where the audio goes.
  voice.diarize = { error: { code: 'not_available', reason: 'key' } };
  await identify().click();
  await expect(callRow()).toContainText("Add the API key for speaker labels in Rukoo Voice's Settings.");
  await expect(callRow().locator('.link-btn[data-mt="diarize-call"]')).toHaveText('Try again');
  await expect(callRow().locator('.mt-split-hint')).toHaveText('Sends call audio to pyannoteAI · precision-3');
  const retry = await callRow().locator('.link-btn[data-mt="diarize-call"]').boundingBox();
  expect(retry.height).toBeGreaterThanOrEqual(44);
  await shot('diarize-error-key-en');
  await setLanguage('nl');
  await expect(callRow()).toContainText('Vul de API-sleutel voor sprekerlabels in bij de instellingen van Rukoo Voice.');
  await expect(callRow().locator('.link-btn[data-mt="diarize-call"]')).toHaveText('Opnieuw proberen');
  await expect(callRow().locator('.mt-split-hint')).toHaveText('Stuurt gespreksaudio naar pyannoteAI · precision-3');
  await shot('diarize-error-key-nl');
  await setLanguage('en');
  voice.diarize = { error: { code: 'not_available', reason: 'consent' } };
  await callRow().locator('.link-btn[data-mt="diarize-call"]').click();
  await expect(callRow()).toContainText('Allow Rukoo Voice to send audio for speaker labels in its Settings.');
  for (const theme of ['dark', 'light']) {
    await setTheme(theme);
    await shot(`diarize-error-consent-${theme}-en`);
  }
  await setTheme('dark');
  // An older Voice doesn't know the command.
  voice.diarize = { error: { code: 'unknown_command' } };
  await callRow().locator('.link-btn[data-mt="diarize-call"]').click();
  await expect(callRow()).toContainText('Update Rukoo Voice to identify the speakers on the call.');
  // The microphone's split names the same fixes.
  voice.handlers['speakers.split'] = () => ({ error: { code: 'not_available', message: 'No API key.', reason: 'key' } });
  await expect(view().locator('.mt-split [data-mt="split"]')).toContainText('When someone next to you spoke too. Sends microphone audio to pyannoteAI · precision-3.');
  await view().locator('.mt-split [data-mt="split"]').click();
  await expect(view().locator('.mt-split')).toContainText("Add the API key for speaker labels in Rukoo Voice's Settings.");
  await expect(view().locator('.mt-split .mt-split-hint')).toHaveText('Sends microphone audio to pyannoteAI · precision-3');
  await shot('split-error-key-en');

  // Set up now: Try again finds one voice, and Run again stays at hand and says where the audio goes.
  voice.append('status', null, { ...voice.status, diarization: { provider: 'pyannoteai', model: 'precision-3', ready: true } });
  voice.diarize = { steps: 1, voices: 1, engine: 'pyannoteai', model: 'precision-3' };
  await callRow().locator('.link-btn[data-mt="diarize-call"]').click();
  await expect(callRow()).toContainText('Only one voice heard on the call', { timeout: 10000 });
  await expect(callRow().locator('.link-btn[data-mt="diarize-call"]')).toHaveText('Run again');
  await expect(callRow().locator('.link-btn[data-mt="diarize-call"]')).toHaveAttribute('title', 'Run again with pyannoteAI · precision-3');
  await expect(callRow().locator('.mt-split-hint')).toHaveText('Sends call audio to pyannoteAI · precision-3');
  await shot('diarize-one-voice-en');
  await setLanguage('nl');
  await expect(callRow()).toContainText('Maar één stem gehoord in het gesprek');
  await expect(callRow().locator('.mt-split-hint')).toHaveText('Stuurt gespreksaudio naar pyannoteAI · precision-3');
  await shot('diarize-one-voice-nl');
  await setLanguage('en');

  // Run again with a model that hears two.
  voice.diarize = {
    steps: 1,
    voices: 2,
    events(meeting) {
      this.append('speaker', meeting, callVoice(2));
      relabel(meeting, 8000, 11000, 'Sure, here is the proposal.', 'call-2', 3);
    }
  };
  await callRow().locator('.link-btn[data-mt="diarize-call"]').click();
  await expect(peopleNames()).toHaveText(['You', 'Speaker 1', 'Speaker 2'], { timeout: 15000 });
  await expect(identify()).toContainText('Re-identify speakers');
  expect(diarizeAsked().filter((a) => a.force === true).length).toBe(5);

  // The recording is gone: no Try again that would fail the same way, but how to get it back, for both tracks.
  voice.diarize = { error: { code: 'not_available', reason: 'audio' } };
  await identify().click();
  await expect(callRow().locator('.mt-split-label')).toHaveText("The call's recording is no longer on this computer, so Rukoo Voice can't identify the speakers.");
  await expect(callRow().locator('.mt-split-hint')).toHaveText("If you have a backup copy, put it back in the meeting's folder in Rukoo Voice's data folder, then restart Rukoo Voice.");
  await expect(callRow().locator('button')).toHaveCount(0);
  voice.handlers['speakers.split'] = () => ({ error: { code: 'not_available', message: 'The audio is gone.', reason: 'audio' } });
  await view().locator('.mt-split [data-mt="split"]').click();
  await expect(view().locator('.mt-split .mt-split-label')).toHaveText("Your microphone's recording is no longer on this computer, so Rukoo Voice can't split it into voices.");
  await expect(view().locator('.mt-split button')).toHaveCount(0);
  await shot('diarize-no-audio-en');
  await setLanguage('nl');
  await expect(callRow().locator('.mt-split-label')).toHaveText('De opname van het gesprek staat niet meer op deze computer, dus Rukoo Voice kan de sprekers niet herkennen.');
  await expect(callRow().locator('.mt-split-hint')).toHaveText('Heb je een reservekopie? Zet die terug in de map van de meeting in de gegevensmap van Rukoo Voice en start Rukoo Voice daarna opnieuw.');
  await shot('diarize-no-audio-nl');
  await setLanguage('en');
  // Voice starts again with the recording back: Re-identify and Split into voices come back.
  const asked = diarizeAsked().length;
  voice.diarize = { steps: 0, voices: 2 };
  voice.drop();
  await expect(identify()).toContainText('Re-identify speakers', { timeout: 15000 });
  await expect(view().locator('.mt-split [data-mt="split"]')).toBeEnabled();
  expect(diarizeAsked().length).toBe(asked);

  // An older Voice names no speaker labelling: the row asks for an update, with nothing to click that it can't do.
  voice.append('status', null, { recording: null, dictating: false });
  await expect(callRow()).toContainText('Update Rukoo Voice to identify the speakers on the call.', { timeout: 10000 });
  await expect(identify()).toHaveCount(0);
  await shot('diarize-older-voice-en');
  expect(diarizeAsked().length).toBe(asked);
  voice.append('status', null, { recording: null, dictating: false, diarization: { provider: 'nemotron', model: '', ready: true } });
  await expect(identify()).toContainText('Uses Nemotron. Speaker labels may change; your notes and edits stay.', { timeout: 10000 });

  // Without Voice the button waits for it.
  await voice.close();
  await expect(identify()).toBeDisabled({ timeout: 15000 });
});

test('a pyannoteAI job shows its upload, queue and work as stages, never a percentage, on the call and at the microphone', async () => {
  test.setTimeout(180000);
  await openMeetings();
  const id = voiceStarts({ title: 'Cloud stages' });
  say(id, 'call', 1000, 'Shall we go through the launch plan?');
  say(id, 'mic', 4500, 'Yes, I have it here.');
  say(id, 'call', 8000, 'The beta opens on Monday.');
  finish(id);
  // Voice names pyannoteAI's service pyannote.
  voice.append('status', null, { ...voice.status, diarization: { provider: 'pyannote', model: 'precision-3', ready: true } });
  await expect(identify()).toContainText('Sends call audio to pyannoteAI · precision-3', { timeout: 10000 });
  await expect(view().locator('.mt-split [data-mt="split"]')).toContainText('When someone next to you spoke too. Sends microphone audio to pyannoteAI · precision-3.');

  // Every progress text the People card shows, as it changes. A change of language draws the card again, so the
  // observer watches the whole document.
  await win.evaluate(() => {
    const seen = (window.__progress = []);
    const note = () => {
      for (const el of document.querySelectorAll('.meeting .mt-people [aria-live="polite"]')) if (seen.at(-1) !== el.textContent) seen.push(el.textContent);
    };
    new MutationObserver(note).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  const progress = () => callRow().locator('[aria-live="polite"]');
  const split = () => view().locator('.mt-split');

  // Voice's pyannoteAI adapter: at and end stay 0, and the stage says where the job is.
  voice.diarize = {
    stages: ['uploading', 'uploading', 'queued', 'queued', 'queued', 'queued', 'running', 'running'],
    voices: 2,
    engine: 'pyannote',
    model: 'precision-3',
    events(meeting) {
      this.append('speaker', meeting, callVoice(2));
      relabel(meeting, 8000, 11000, 'The beta opens on Monday.', 'call-2');
    }
  };
  await identify().click();
  await expect(progress()).toHaveText('Uploading call audio to pyannoteAI…', { timeout: 5000 });
  await shot('diarize-cloud-uploading-en');
  await expect(progress()).toHaveText('Waiting for pyannoteAI…', { timeout: 5000 });
  await shot('diarize-cloud-queued-en');
  await setLanguage('nl');
  await expect(progress()).toHaveText('Wachten op pyannoteAI…');
  await shot('diarize-cloud-queued-nl');
  await setLanguage('en');
  await expect(progress()).toHaveText('Identifying speakers on pyannoteAI…', { timeout: 8000 });
  await expect(peopleNames()).toHaveText(['You', 'Speaker 1', 'Speaker 2'], { timeout: 15000 });
  await expect(identify()).toContainText('Re-identify speakers', { timeout: 10000 });

  // An older Voice's pyannoteAI adapter names no stage and reports 0 of the track's end while it uploads: no 0% at the
  // microphone either, and a later at reads as the service working. This split fails, and Try again says so in Dutch.
  let splitPolls = 0;
  voice.handlers['speakers.split'] = function () {
    splitPolls += 1;
    if (splitPolls <= 3) return { state: 'running', at: 0, end: 60000 };
    if (splitPolls <= 5) return { state: 'running', at: 30000, end: 60000 };
    return { error: { code: 'failed', message: 'The service failed.' } };
  };
  await split().locator('[data-mt="split"]').click();
  await expect(split().locator('[aria-live="polite"]')).toHaveText('Uploading microphone audio to pyannoteAI…', { timeout: 5000 });
  await expect(split().locator('[aria-live="polite"]')).toHaveText('Splitting voices on pyannoteAI…', { timeout: 5000 });
  await expect(split().locator('.link-btn[data-mt="split"]')).toHaveText('Try again', { timeout: 5000 });
  await setLanguage('nl');
  await expect(split().locator('.link-btn[data-mt="split"]')).toHaveText('Opnieuw proberen');
  await setLanguage('en');
  delete voice.handlers['speakers.split'];

  // The microphone's split names its own audio.
  voice.split = { stages: ['uploading', 'uploading', 'queued', 'queued', 'running', 'running'], voices: 1 };
  await split().locator('[data-mt="split"]').click();
  await expect(split().locator('[aria-live="polite"]')).toHaveText('Uploading microphone audio to pyannoteAI…', { timeout: 5000 });
  await expect(split().locator('[aria-live="polite"]')).toHaveText('Waiting for pyannoteAI…', { timeout: 5000 });
  await expect(split().locator('[aria-live="polite"]')).toHaveText('Splitting voices on pyannoteAI…', { timeout: 5000 });
  await shot('split-cloud-running-en');
  await expect(split()).toContainText('Rukoo Voice heard only you at your microphone.', { timeout: 10000 });

  // An older Voice's pyannoteAI adapter reports the end of the track while the job waits: no 99% for that either.
  let polls = 0;
  voice.handlers['speakers.diarize'] = function () {
    polls += 1;
    if (polls === 1) return { state: 'running', at: 0, end: 0 };
    if (polls <= 4) return { state: 'running', at: 60000, end: 60000 };
    return { state: 'done', voices: 2, engine: 'pyannote', model: 'precision-3' };
  };
  await identify().click();
  await expect(progress()).toHaveText('Identifying speakers on pyannoteAI…', { timeout: 5000 });
  await expect(identify()).toContainText('Re-identify speakers', { timeout: 15000 });

  // The same older adapter reports 0 of the track's end while it uploads the call: that reads as uploading, never 0%.
  let uploads = 0;
  voice.handlers['speakers.diarize'] = function () {
    uploads += 1;
    if (uploads <= 3) return { state: 'running', at: 0, end: 60000 };
    if (uploads <= 5) return { state: 'running', at: 30000, end: 60000 };
    return { state: 'done', voices: 2, engine: 'pyannote', model: 'precision-3' };
  };
  await identify().click();
  await expect(progress()).toHaveText('Uploading call audio to pyannoteAI…', { timeout: 5000 });
  await expect(progress()).toHaveText('Identifying speakers on pyannoteAI…', { timeout: 5000 });
  await expect(identify()).toContainText('Re-identify speakers', { timeout: 15000 });
  delete voice.handlers['speakers.diarize'];

  const seen = await win.evaluate(() => window.__progress);
  expect(seen.filter((x) => /%/.test(x))).toEqual([]);
  for (const text of ['Uploading call audio to pyannoteAI…', 'Waiting for pyannoteAI…', 'Identifying speakers on pyannoteAI…', 'Uploading microphone audio to pyannoteAI…', 'Splitting voices on pyannoteAI…']) {
    expect(seen).toContain(text);
  }

  // The card's actions and what they say are large enough to read and to hit.
  const sizes = await view().evaluate(() => {
    const all = (sel) => [...document.querySelectorAll(`.meeting .mt-people ${sel}`)];
    const font = (sel) => all(sel).map((el) => parseFloat(getComputedStyle(el).fontSize));
    const play = all('.mt-prow .mt-play')[0].getBoundingClientRect();
    return {
      groups: font('.mt-group'),
      text: font('.mt-split-label, .mt-split-hint'),
      rows: all('.mt-callrow, .mt-split, .mt-split-btn').map((el) => el.getBoundingClientRect().height),
      play: [play.width, play.height]
    };
  });
  expect(Math.min(...sizes.groups)).toBeGreaterThanOrEqual(12);
  expect(Math.min(...sizes.text)).toBeGreaterThanOrEqual(14);
  expect(Math.min(...sizes.rows)).toBeGreaterThanOrEqual(44);
  expect(sizes.play).toEqual([44, 44]);
});

test("a 1:1's guessed name stays when a second voice joins, and the People card asks to check it", async () => {
  await openMeetings();
  // The Stand-up as if only Sanne were invited: one voice on the call and one guest, so Rukoo fills in her name.
  await app.evaluate(() => {
    const v = global.__semVoice;
    const event = v.calendarEvent.bind(v);
    v.calendarEvent = (eventId) => {
      const e = event(eventId);
      return e && /standup/.test(e.id) ? { ...e, attendees: (e.attendees || []).filter((a) => a.self || /Sanne/.test(a.name || '')) } : e;
    };
  });
  const id = voiceStarts({ startedAt: standupAt() + 60 * 1000 });
  say(id, 'call', 1500, 'Hi, just the two of us today.');
  await linkTo('Stand-up');
  await expect(person('call-1').locator('.mt-person-name')).toHaveText('Sanne de Vries');
  await expect(person('call-1').locator('.mt-person-sub')).toHaveText('sanne@example.com');
  // Someone else joins the call: the guess stays, and the card asks to check it.
  voice.append('speaker', id, callVoice(2));
  say(id, 'call', 6000, 'Sorry, Joris here, I joined after all.', { speaker: 'call-2' });
  await expect(person('call-1').locator('.mt-person-sub')).toHaveText('Guessed from the invitation; check it');
  await expect(person('call-1').locator('.mt-person-sub')).toHaveClass(/is-check/);
  await expect(person('call-2').locator('.mt-person-name')).toHaveText('Speaker 2');
  for (const theme of ['dark', 'light']) {
    await setTheme(theme);
    await shot(`speakers-autocheck-${theme}-en`);
  }
  await setLanguage('nl');
  await expect(person('call-1').locator('.mt-person-sub')).toHaveText('Geraden uit de uitnodiging; controleer het');
  // The longer Dutch sentence wraps rather than losing "controleer het" to an ellipsis.
  expect(await person('call-1').locator('.mt-person-sub').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot('speakers-autocheck-light-nl');
  await setLanguage('en');
  // Picking the name confirms it.
  await person('call-1').click();
  await win.locator('.menu button', { hasText: 'Sanne de Vries' }).click();
  await expect(person('call-1').locator('.mt-person-sub')).toHaveText('sanne@example.com');
});

test("a meeting Voice starts during a 1:1 keeps Voice's label and no event until the person links it, and unlinking takes the event off again", async () => {
  await openMeetings();
  const names = () => view().locator('.mt-people .mt-person-name');
  const eventOf = (id) => app.evaluate((_e, id) => global.__semVoice.get(id).meeting.eventId || null, id);

  // The follow-up with Joris is the only event around this moment and Joris its only other guest: exactly the case
  // Rukoo used to link and name by itself. It doesn't any more (#362).
  const id = voiceStarts({ startedAt: followUpAt() });
  await expect(view().locator('.mt-state')).toHaveText('Recording');
  await expect(view().locator('.mt-title')).toHaveText('Meeting at 11:01');
  await expect(view().locator('.mt-event-box .mt-quiet')).toHaveText('Not linked to an event');
  await expect(names()).toHaveText(['You', 'Speaker 1']);
  await win.waitForTimeout(1000);
  expect(await eventOf(id)).toBe(null);
  await expect(names()).toHaveText(['You', 'Speaker 1']);

  // The person links it from the meeting view: the event names the meeting and its one guest the voice on the call.
  await linkTo('Quarterly planning follow-up');
  await expect(view().locator('.mt-title')).toHaveText('Quarterly planning follow-up');
  await expect(names()).toHaveText(['You', 'Joris Bakker']);
  expect(await eventOf(id)).toBeTruthy();

  // Unlink takes it off again.
  await view().locator('[data-mt="event"]').click();
  await menu().locator('button', { hasText: 'Unlink the event' }).click();
  await expect(view().locator('.mt-event-box .mt-quiet')).toHaveText('Not linked to an event');
  await expect(view().locator('.mt-title')).toHaveText('Meeting at 11:01');
  expect(await eventOf(id)).toBe(null);
});

test('the chat follows the meeting: the fake agent reads the transcript, and its second turn gets only what is new', async () => {
  // Leave an unrelated email selected before opening Meet, as in the reported context bug.
  await win.locator('.item').first().click();
  const id = voiceStarts({ title: 'Design review' });
  say(id, 'call', 1000, 'The new onboarding has three steps instead of five.');
  say(id, 'mic', 4500, 'Good. Can we keep the skip button?');
  say(id, 'call', 8000, 'Yes, it stays on every step.');
  await openMeetings();
  await expect(rows()).toHaveCount(3);
  await win.keyboard.press('Control+j');
  await expect(pane()).toBeVisible();
  await expect(win.locator('.agentpane .bui-rec__title')).toHaveText('What should Hermes do with this meeting?');
  await expect(win.locator('.agentpane .bui-entity__name')).toHaveText('Design review');
  await expect(win.locator('.agentpane .bui-sugg__chip')).toHaveText(['Catch me up', 'What did they ask me?', 'Write the notes', 'Draft the follow-up email']);
  await expect(input()).toHaveAttribute('data-placeholder', 'Ask Hermes about this meeting...');

  await chip('Catch me up').click();
  await expect(transcript().locator('.bui-ub')).toHaveText('Catch me up');
  const first = transcript().locator('[data-type="assistant"]').last();
  await expect(first).toContainText('From Design review, 3 lines', { timeout: 10000 });
  await expect(first).toContainText('The new onboarding has three steps instead of five.');
  await expect(transcript().locator('.bui-tool', { hasText: 'Read the meeting' })).toBeVisible();
  const chat = await app.evaluate(() => global.__semAgents.list()[0]);
  expect(chat.meeting).toEqual({ id, title: 'Design review' });
  const context = await app.evaluate((_e, cid) => global.__semAgents.callTool({ agent: 'clark', remote: false, conversationId: cid }, 'get_context', {}), chat.id);
  expect(context.structuredContent.meeting.id).toBe(id);
  expect(context.structuredContent.open_message).toBeNull();
  await shot('meeting-agent-context');

  say(id, 'mic', 12000, 'Then I will tell support on Monday.');
  say(id, 'call', 15500, 'Thanks, that is everything.');
  await expect(rows()).toHaveCount(5);
  await input().fill('What is new in the meeting?');
  await input().press('Enter');
  const second = transcript().locator('[data-type="assistant"]').last();
  await expect(second).toContainText('From Design review, 2 lines', { timeout: 10000 });
  await expect(second).toContainText('Then I will tell support on Monday.');
  await expect(second).not.toContainText('three steps instead of five');

  // In Mail the panel follows the email again; back in the meeting it finds this chat.
  await win.keyboard.press('Control+1');
  await expect(win.locator('.agentpane .bui-entity__name')).not.toHaveText('Design review');
  await win.keyboard.press('Control+3');
  await expect(transcript()).toContainText('From Design review, 2 lines');
});

test("an agent gets a link to the meeting's audio that stops working", async () => {
  const id = voiceStarts({ title: 'Design review', startedAt: Date.now() - 60 * 1000 });
  say(id, 'call', 1000, 'Can we hear that part again?');
  await openMeetings();
  await expect(rows()).toHaveCount(1);
  await win.keyboard.press('Control+j');
  await expect(pane()).toBeVisible();
  await input().fill('Get me a media link for the first seconds');
  await input().press('Enter');

  // The fake agent calls get_meeting_media_link for 0 to 5 s and answers with the link.
  await expect(transcript().locator('.bui-tool', { hasText: "Got a link to the meeting's audio or screen" })).toBeVisible({ timeout: 10000 });
  const answer = transcript().locator('[data-type="assistant"]').last();
  await expect(answer).toContainText('-audio-0-5.wav', { timeout: 10000 });
  const url = await answer.locator('a').first().getAttribute('href');
  expect(url.startsWith('http://127.0.0.1:')).toBe(true);
  expect(url).toMatch(/\/media\/v1\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}\/m-[0-9a-f-]+-audio-0-5\.wav$/);
  expect(url.endsWith(`/${id}-audio-0-5.wav`)).toBe(true);
  expect(voice.commands.find((c) => c.command === 'media.open').args).toEqual({ meeting: id, kind: 'audio', start: 0, end: 5000 });

  // Fetched from here, as an agent on this computer would: the mix Voice prepared, and a range of it.
  const audio = syntheticMedia({ kind: 'audio', start: 0, end: 5000 });
  const wav = audio.bytes(0, audio.size);
  const res = await fetch(url);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('audio/wav');
  expect(Buffer.from(await res.arrayBuffer()).equals(wav)).toBe(true);
  const head = await fetch(url, { headers: { range: 'bytes=0-43' } });
  expect(head.status).toBe(206);
  expect(Buffer.from(await head.arrayBuffer()).equals(wav.subarray(0, 44))).toBe(true);
  await setTheme('dark');
  await shot('media-link-dark');
  await setTheme('light');
  await shot('media-link-light');
  await setLanguage('nl');
  await expect(transcript().locator('.bui-tool', { hasText: 'Haalde een link naar geluid of scherm' })).toBeVisible();
  await shot('media-link-light-nl');
  await setTheme('dark');
  await shot('media-link-dark-nl');

  // Four seconds after it was made, the same link is refused.
  await expect.poll(async () => (await fetch(url)).status, { timeout: 10000, intervals: [500] }).toBe(410);
});

test('a dropped connection and a Rukoo Voice on a new port replay without showing anything twice', async () => {
  const id = voiceStarts({ title: 'Sync with Joris' });
  say(id, 'call', 1000, 'Can you hear me?');
  say(id, 'mic', 3000, 'Yes, loud and clear.');
  await openMeetings();
  await expect(rows()).toHaveCount(2);

  // The connection dies halfway through a passage: it comes back and the replay brings it once.
  const cut = say(id, 'call', 6000, 'Let me share my screen.', { push: false });
  voice.drop(cut);
  await expect(rows()).toHaveCount(3, { timeout: 15000 });

  // Voice restarts on another port with the same data folder; what it said meanwhile arrives once too.
  const old = voice;
  const next = new FakeVoice({ file: old.file, instance: old.instance, token: old.token });
  Object.assign(next, { events: old.events, head: old.head, status: old.status, nextMeeting: old.nextMeeting });
  voiceHandlers(next);
  await old.close();
  voice = next;
  say(id, 'mic', 9000, 'I can see it now.');
  say(id, 'call', 12000, 'Good, the dashboard is on the left.');
  await voice.listen();
  voice.writeDiscovery();
  await expect(rows()).toHaveCount(5, { timeout: 15000 });
  const keys = await rows().evaluateAll((els) => els.map((el) => el.dataset.key));
  expect(new Set(keys).size).toBe(5);
  await expect(rows().last().locator('.mt-text')).toHaveText('Good, the dashboard is on the left.');
  // The new Voice was asked only for what came after the last event Rukoo had.
  const hello = voice.hellos[voice.hellos.length - 1];
  expect(hello.instance).toBe(old.instance);
  expect(hello.after).toBeGreaterThan(0);
});

test('a meeting Rukoo Voice deletes keeps your notes, marked as deleted; one without notes leaves the list', async () => {
  const ended = (id, title, ago) => {
    voice.append('meeting.started', id, { title, startedAt: Date.now() - ago, tracks: ['mic', 'call'], screen: 'off', startedBy: 'voice', context: null });
    voice.append('meeting.state', id, { state: 'done', at: 60000, endedAt: Date.now() - ago + 60000 });
    say(id, 'call', 1000, `A line from ${title}.`);
  };
  const kept = voice.meetingId();
  const gone = voice.meetingId();
  ended(kept, 'Kept for its notes', 3 * 60 * 60 * 1000);
  ended(gone, 'Gone entirely', 2 * 60 * 60 * 1000);
  await openMeetings();
  const item = (title) => win.locator('.sidebar [data-mt-open]', { hasText: title });
  await expect(win.locator('.sidebar [data-mt-open]')).toHaveCount(2);
  await item('Kept for its notes').click();
  await expect(item('Kept for its notes')).toHaveClass(/active/);
  await expect(view().locator('.mt-title')).toHaveText('Kept for its notes');
  await expect(rows()).toHaveCount(1);
  await view().locator('.mt-notes-input').fill('Follow up with the supplier.');
  await view().locator('.mt-notes-input').blur();
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');

  voice.append('meeting.removed', kept, {});
  await expect(view().locator('.mt-state')).toHaveText('Deleted in Rukoo Voice');
  await expect(view().locator('.mt-notice')).toHaveText('Rukoo Voice deleted this meeting and its transcript. Your notes stay here.');
  await expect(rows()).toHaveCount(0);
  await expect(view().locator('.mt-notes-input')).toHaveText('Follow up with the supplier.');
  voice.append('meeting.removed', gone, {});
  await expect(item('Gone entirely')).toHaveCount(0);
  await expect(item('Kept for its notes')).toHaveCount(1);
});

test('notes typed while a save is still on its way are kept when another meeting opens', async () => {
  const ended = (id, title, ago) => {
    voice.append('meeting.started', id, { title, startedAt: Date.now() - ago, tracks: ['mic', 'call'], screen: 'off', startedBy: 'voice', context: null });
    voice.append('meeting.state', id, { state: 'done', at: 60000, endedAt: Date.now() - ago + 60000 });
    say(id, 'call', 1000, `A line from ${title}.`);
  };
  const first = voice.meetingId();
  const second = voice.meetingId();
  ended(first, 'First meeting', 3 * 60 * 60 * 1000);
  ended(second, 'Second meeting', 2 * 60 * 60 * 1000);
  await openMeetings();
  const item = (title) => win.locator('.sidebar [data-mt-open]', { hasText: title });
  await item('First meeting').click();
  await expect(view().locator('.mt-title')).toHaveText('First meeting');
  // Every save takes a while in main, so a second one has to wait for the first.
  await app.evaluate(() => {
    const v = global.__semVoice;
    const save = v.saveNotes.bind(v);
    v.saveNotes = (...args) => new Promise((resolve) => setTimeout(() => resolve(save(...args)), 800));
  });
  const input = view().locator('.mt-notes-input');
  await input.fill('First line.');
  await input.blur();
  await input.fill('First line. Second line.');
  await item('Second meeting').click();
  await expect(view().locator('.mt-title')).toHaveText('Second meeting');
  await expect.poll(() => app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, first), { timeout: 10000 }).toBe('First line. Second line.');
  await item('First meeting').click();
  await expect(view().locator('.mt-notes-input')).toHaveText('First line. Second line.');
});

// A Codex chat about one meeting is on screen when the person opens another meeting and types before main has looked.
// That meeting has no chat: the text stays under Codex, where it was typed, as it does for an email. It used to move to
// the default agent.
test('text typed while a meeting is looked up keeps the agent it was typed under when the meeting has no chat', async () => {
  const ended = (id, title, ago) => {
    voice.append('meeting.started', id, { title, startedAt: Date.now() - ago, tracks: ['mic', 'call'], screen: 'off', startedBy: 'voice', context: null });
    voice.append('meeting.state', id, { state: 'done', at: 60000, endedAt: Date.now() - ago + 60000 });
    say(id, 'call', 1000, `A line from ${title}.`);
  };
  const first = voice.meetingId();
  const second = voice.meetingId();
  ended(first, 'First meeting', 3 * 60 * 60 * 1000);
  ended(second, 'Second meeting', 2 * 60 * 60 * 1000);
  await openMeetings();
  const item = (title) => win.locator('.sidebar [data-mt-open]', { hasText: title });
  const head = () => win.locator('.agentpane .ap-agent');
  const chats = () => app.evaluate(() => global.__semAgents.list().map((c) => [c.agent, c.meeting && c.meeting.title, c.status]));
  await item('First meeting').click();
  await expect(view().locator('.mt-title')).toHaveText('First meeting');
  await win.keyboard.press('Control+j');
  await expect(pane()).toBeVisible();
  await win.click('.agentpane .bui-pb__modelbtn');
  await win.locator('.bui-menu .bui-menu__row').filter({ has: win.locator('.bui-menu__label', { hasText: /^Codex$/ }) }).click();
  await expect(head()).toHaveText('Codex');
  await input().fill('Hello Codex');
  await input().press('Enter');
  await expect.poll(chats, { timeout: 15000 }).toEqual([['codex', 'First meeting', 'idle']]);
  // Main's lookup of a meeting's chat waits until the test lets it answer.
  await app.evaluate(() => {
    const hub = global.__semAgents;
    const find = hub.findForMeeting.bind(hub);
    global.__lookup = new Promise((resolve) => (global.__answerLookup = resolve));
    hub.findForMeeting = (id) => global.__lookup.then(() => find(id));
  });
  await item('Second meeting').click();
  await expect(view().locator('.mt-title')).toHaveText('Second meeting');
  await expect(transcript().locator('.bui-ub')).toHaveText(['Hello Codex']);
  await input().fill('For Codex');
  await app.evaluate(() => global.__answerLookup());
  await expect(transcript().locator('.bui-ub')).toHaveCount(0);
  await expect(head()).toHaveText('Codex');
  expect(await input().evaluate((el) => el.value)).toBe('For Codex');
  await input().press('Enter');
  await expect.poll(() => app.evaluate(() => global.__semAgents.list().map((c) => [c.agent, c.meeting && c.meeting.title]).sort())).toEqual([
    ['codex', 'First meeting'],
    ['codex', 'Second meeting']
  ]);
});

// ---------- Rukoo Voice not there, too old or too new (RUK-308, RUK-309) ----------

// Where this system gets Rukoo Voice (src/renderer/voice-links.js), and the line that says where to open it. Voice has
// no Linux build, so CI's Linux run and ClarkBox see no download.
const VOICE_DOWNLOAD = { win32: 'https://rukoo.io/download/voice-installer', darwin: 'https://rukoo.io/download/voice-mac-dmg' }[process.platform] || null;
const OPEN_HINT = { win32: 'Open it from the Start menu, or install it first.', darwin: 'Open it from Applications, or install it first.' }[process.platform] || 'Rukoo Voice runs on Windows and on Macs with Apple silicon.';
const voiceStatus = () => app.evaluate(() => global.__semVoice.state().status);
// What Check again says once its few seconds pass without Voice (stillText in src/renderer/meeting-settings.js).
const STILL_ABSENT = "Rukoo Voice still isn't running. Rukoo connects by itself once you open it.";

// Voice stops and its connection file goes; main says so once its retry finds no file.
async function voiceGone() {
  await voice.close();
  voice.removeDiscovery();
  await expect.poll(connected).toBe(false);
  await expect.poll(voiceStatus, { timeout: 15000 }).toBe('absent');
}

// Links Rukoo opens in the browser, kept instead of opened.
const catchLinks = () =>
  app.evaluate(({ shell }) => {
    global.__opened = [];
    shell.openExternal = async (url) => global.__opened.push(url);
  });
const openedLinks = () => app.evaluate(() => global.__opened);

test('without Rukoo Voice the view says how to get it, Record waits with the reason, and Settings > Meetings & Voice has the same steps and both switches', async () => {
  test.setTimeout(60000);
  await voiceGone();
  await catchLinks();
  await openMeetings();
  const empty = view().locator('.mt-empty');
  await expect(empty.locator('.t')).toHaveText("Rukoo Voice isn't running");
  await expect(empty.locator('.mt-empty-body')).toHaveText(`Rukoo Voice records your microphone and the call. The transcript shows here as people speak, next to your agent. ${OPEN_HINT}`);
  await expect(win.locator('.sidebar .sync-status .t')).toHaveText('Voice not running');

  // Record waits for Voice, and says why under it as well as in its tooltip.
  const record = win.locator('.sidebar [data-mt-side="record"]');
  await expect(record).toBeDisabled();
  await expect(record).toHaveAttribute('title', 'Open Rukoo Voice to record.');
  await expect(win.locator('.sidebar [data-mt-side="record-menu"]')).toBeDisabled();
  await expect(win.locator('.sidebar .mt-record-why > span')).toHaveText('Open Rukoo Voice to record.');

  // Get Rukoo Voice opens this system's download, from the view and from under Record. Linux gets none.
  if (VOICE_DOWNLOAD) {
    await expect(empty.locator('.mt-steps .btn')).toHaveText(['Get Rukoo Voice', 'Check again']);
    await empty.locator('[data-mt="voice-get"]').click();
    await win.locator('.sidebar [data-mt-side="voice-get"]').click();
    await expect.poll(openedLinks).toEqual([VOICE_DOWNLOAD, VOICE_DOWNLOAD]);
  } else {
    await expect(empty.locator('.mt-steps .btn')).toHaveText(['Check again']);
    await expect(win.locator('.sidebar [data-mt-side="voice-get"]')).toHaveCount(0);
  }
  await shot('voice-absent');

  // Check again looks for a few seconds and shows that it does; the keyboard stays on it, and a toast says when Voice
  // still isn't there.
  const again = empty.locator('[data-mt="voice-check"]');
  await again.focus();
  await win.keyboard.press('Enter');
  await expect(again).toHaveText('Checking…');
  await expect(again).toHaveAttribute('aria-busy', 'true');
  await expect(again).toBeFocused();
  await expect(win.locator('#toast')).toHaveText(STILL_ABSENT, { timeout: 10000 });
  await expect(again).toHaveText('Check again');
  await expect(again).not.toHaveAttribute('aria-busy', 'true');
  await expect(again).toBeFocused();

  // The sidebar's status line opens Settings on its Meetings & Voice section, which offers the same steps.
  await win.locator('.sidebar .sync-status').click();
  const page = win.locator('.page.settings');
  await expect(page.locator('h1')).toHaveText('Settings');
  await expect(page.locator('[data-section="meetings"]')).toHaveAttribute('aria-selected', 'true');
  const pane = page.locator('[data-pane="meetings"]');
  await expect(pane).toBeVisible();
  await expect(pane.locator('.mtset-status .title')).toHaveText("Rukoo Voice isn't running");
  await expect(pane.locator('.mtset-steps .btn')).toHaveText(VOICE_DOWNLOAD ? ['Get Rukoo Voice', 'Check again'] : ['Check again']);
  if (VOICE_DOWNLOAD) {
    await pane.locator('[data-a="mtset-get"]').click();
    await expect.poll(openedLinks).toEqual([VOICE_DOWNLOAD, VOICE_DOWNLOAD, VOICE_DOWNLOAD]);
  } else {
    await expect(pane.locator('.mtset-status .desc')).toHaveText("Rukoo Voice runs on Windows and on Macs with Apple silicon, so this computer can't record meetings with it.");
  }
  const hide = pane.locator('[data-a="toggle:meetingHideWindow"]');
  const agents = pane.locator('[data-a="toggle:meetingAgentsCanRead"]');
  if (CAN_HIDE) {
    await expect(hide.locator('.switch')).toHaveClass(/on/);
    await hide.click();
    await expect(pane.locator('[data-a="toggle:meetingHideWindow"] .switch')).not.toHaveClass(/on/);
    expect(await win.evaluate(() => window.mail.call('state').then((s) => s.settings.meetingHideWindow))).toBe(false);
  } else {
    await expect(hide).toHaveCount(0);
  }
  await expect(agents.locator('.switch')).toHaveClass(/on/);
  await agents.click();
  await expect(pane.locator('[data-a="toggle:meetingAgentsCanRead"] .switch')).not.toHaveClass(/on/);
  expect(await win.evaluate(() => window.mail.call('state').then((s) => s.settings.meetingAgentsCanRead))).toBe(false);
  await shot('settings-meetings-off');

  // Check again has main look for Voice right away. With the bridge's own watcher and poll paused, only Check again
  // can find a Voice that started meanwhile. While Voice is still away, it says so.
  await app.evaluate(() => {
    const bridge = global.__semVoice.bridge;
    clearInterval(bridge.pollTimer);
    bridge.pollTimer = null;
    if (bridge.watcher) bridge.watcher.close();
    bridge.watcher = null;
  });
  const check = pane.locator('[data-a="mtset-check"]');
  await check.click();
  await expect(check).toHaveText('Checking…');
  await expect(check).toHaveText('Check again', { timeout: 10000 });
  await expect(win.locator('#toast')).toHaveText(STILL_ABSENT);
  voice = await startVoiceServer({ file: path.join(dataDir, 'voice-bridge.json') });
  voiceHandlers(voice);
  voice.writeDiscovery();
  await win.waitForTimeout(1500);
  await expect(pane.locator('.mtset-status .title')).toHaveText("Rukoo Voice isn't running");
  await check.click();
  // The open section follows main's state events, and the keyboard moves from the button to the status.
  await expect(pane.locator('.mtset-status .title')).toHaveText(/^Connected to Rukoo Voice/, { timeout: 15000 });
  await expect(pane.locator('[data-a="mtset-check"]')).toHaveCount(0);
  await expect(pane.locator('.mtset-status')).toBeFocused();
});

test('Check again stops looking once Rukoo Voice starts, and the keyboard lands on Record', async () => {
  await voiceGone();
  await openMeetings();
  const again = view().locator('[data-mt="voice-check"]');
  await again.focus();
  await win.keyboard.press('Enter');
  await expect(again).toHaveText('Checking…');
  // Voice starts while Rukoo looks.
  const next = new FakeVoice({ file: voice.file });
  voiceHandlers(next);
  voice = next;
  await voice.listen();
  voice.writeDiscovery();
  await expect(view().locator('.mt-empty .t')).toHaveText('Record a meeting', { timeout: 10000 });
  // Check again went with the connecting state; the keyboard waited for Record.
  await expect(view().locator('[data-mt="record"]')).toBeFocused();
  await expect(win.locator('.sidebar [data-mt-side="record"]')).toBeEnabled();
  await expect(win.locator('.sidebar .mt-record-why')).toHaveCount(0);
  await expect(win.locator('.sidebar .sync-status .t')).toHaveText('Voice connected');
  // Past the time Check again would have waited: it found Voice, so it says nothing.
  await win.waitForTimeout(6500);
  await expect(win.locator('#toast')).not.toHaveText(/still isn't running/);
});

test('a Voice newer than Rukoo says Update needed in the sidebar too and checks for updates; a connection file others can read says Not connected', async () => {
  test.setTimeout(60000);
  await voiceGone();
  voice.writeDiscovery({ protocol: 99, minProtocol: 99 });
  await expect.poll(voiceStatus).toBe('incompatible');
  await openMeetings();
  const empty = view().locator('.mt-empty');
  const newer = 'This Rukoo Voice is newer than Rukoo. Update Rukoo to record meetings.';
  await expect(empty.locator('.t')).toHaveText('Rukoo needs an update');
  await expect(empty.locator('.mt-empty-body')).toHaveText(newer);
  // The sidebar says what the view says, not "Voice not running" (RUK-308).
  const status = win.locator('.sidebar .sync-status');
  await expect(status.locator('.t')).toHaveText('Update needed');
  await expect(status).toHaveClass(/\bwarn\b/);
  await expect(status).toHaveAttribute('title', newer);
  await expect(win.locator('.sidebar [data-mt-side="record"]')).toBeDisabled();
  await expect(win.locator('.sidebar .mt-record-why > span')).toHaveText('Update Rukoo to record.');
  // Checking again would find the same Voice: the one step is Rukoo's update check.
  await expect(empty.locator('.mt-steps .btn')).toHaveText(['Check for updates']);
  await expect(empty.locator('[data-mt="voice-updates"]')).toHaveClass(/\bprimary\b/);
  await shot('voice-newer');

  // Check for updates runs Rukoo's own check. Tests have no GitHub: the checker answers as it would after finding 9.1.0.
  await app.evaluate(() => {
    const u = global.__semUpdates;
    global.__checks = 0;
    u.check = async () => {
      global.__checks++;
      u.available = { version: '9.1.0', name: 'v9.1.0', url: 'https://github.com/MajesteitBart/rukoo/releases/tag/v9.1.0', prerelease: false };
      u.checkedAt = Date.now();
      u.failed = false;
      u.emit('changed', u.state());
      return u.state();
    };
  });
  await empty.locator('[data-mt="voice-updates"]').click();
  await expect(win.locator('#toast')).toHaveText('Rukoo 9.1.0 is available');
  await expect(win.locator('.update-btn')).toHaveText('Update to 9.1.0');
  // From the keyboard too: the found update draws the sidebar again, and the keyboard stays on the link.
  const link = win.locator('.sidebar [data-mt-side="voice-updates"]');
  await link.focus();
  await win.keyboard.press('Enter');
  await expect.poll(() => app.evaluate(() => global.__checks)).toBe(2);
  await expect(link).not.toHaveAttribute('aria-busy', 'true');
  await expect(link).toBeFocused();
  await setLanguage('nl');
  await expect(status.locator('.t')).toHaveText('Update nodig');
  await expect(empty.locator('.t')).toHaveText('Rukoo moet worden bijgewerkt');
  await setLanguage('en');

  // Windows checks the file's access list instead of its mode bits.
  if (process.platform === 'win32') return;
  voice.removeDiscovery();
  await expect.poll(voiceStatus).toBe('absent');
  fs.writeFileSync(voice.file, JSON.stringify(voice.discovery()), { mode: 0o644 });
  fs.chmodSync(voice.file, 0o644);
  await expect.poll(voiceStatus).toBe('insecure');
  await expect(status.locator('.t')).toHaveText('Not connected');
  await expect(status).toHaveClass(/\berror\b/);
  await expect(empty.locator('.t')).toHaveText("Rukoo can't connect to Rukoo Voice");
  await expect(empty.locator('.mt-steps .btn')).toHaveText(['Check again']);
  await expect(win.locator('.sidebar .mt-record-why > span')).toHaveText('Start Rukoo Voice again to record.');
  await expect(win.locator('.sidebar .mt-record-why .link-btn')).toHaveCount(0);
  await shot('voice-insecure');
});

test("a meeting whose transcript failed says Voice's reason in its notice; a reason that is only a code says none", async () => {
  const fail = (title, reason) => {
    const id = voiceStarts({ title });
    say(id, 'call', 1000, 'Thanks for joining. Can everyone hear me?');
    voice.append('meeting.state', id, { state: 'processing', at: 9000, endedAt: Date.now(), reason: 'user' });
    voice.append('meeting.state', id, { state: 'failed', at: 9000, endedAt: Date.now(), reason });
    voice.append('status', null, { recording: null, dictating: false });
    return id;
  };
  const coded = fail('Older Voice', 'interrupted');
  fail('Customer call', '  The speech recognizer\n stopped answering  ');
  await openMeetings();
  await expect(view().locator('.mt-title')).toHaveText('Customer call');
  const notice = view().locator('.mt-notice');
  // One line, ending in a full stop, between the two sentences of the notice.
  await expect(notice).toHaveText("Part of this meeting wasn't transcribed: The speech recognizer stopped answering. The audio is still on your computer.");
  await expect(notice).toHaveClass(/\bis-failed\b/);
  await expect(view().locator('.mt-state.is-failed')).toHaveText('Transcript incomplete');
  await shot('meeting-failed');
  await setLanguage('nl');
  await expect(notice).toHaveText('Een deel van deze meeting is niet uitgeschreven: The speech recognizer stopped answering. De audio staat nog op je computer.');
  await setLanguage('en');

  await win.locator(`.sidebar [data-mt-open="${coded}"]`).click();
  await expect(view().locator('.mt-title')).toHaveText('Older Voice');
  await expect(notice).toHaveText("Rukoo Voice couldn't transcribe all of this meeting. The audio is still on your computer.");
});

// ---------- the screen (RUK-108) ----------

test('records with a screen choice from the Stand-up card, and the header says what Voice records of the screen', async () => {
  const standup = standupAt();
  await win.clock.install({ time: new Date(standup - 5 * 60 * 1000) });
  // Every window's protection, at the moment Rukoo sends meeting.start.
  await app.evaluate(({ BrowserWindow }) => {
    const v = global.__semVoice;
    const command = v.bridge.command.bind(v.bridge);
    global.__protectedAtStart = null;
    v.bridge.command = (name, args, opts) => {
      if (name === 'meeting.start') global.__protectedAtStart = BrowserWindow.getAllWindows().map((w) => w.isContentProtected());
      return command(name, args, opts);
    };
  });
  await win.keyboard.press('Control+2');
  await win.locator('[data-cal-view="day"]').click();
  await win.locator('[data-cal="today"]').click();
  await win.locator('.calendar [data-ev]', { hasText: 'Stand-up' }).first().click();
  const card = win.locator('.cal-pop');
  await expect(card.locator('[data-pop="record"]')).toHaveText('Record with Rukoo Voice');
  await card.locator('[data-pop="record-menu"]').click();
  // Voice didn't say what its own setting is, so the first choice names no mode.
  await expect(menu().locator('.menu-heading')).toHaveText('Choose what to record');
  await expect(menu().locator('button')).toHaveText(["Voice's default", 'Audio only', 'Audio and screen frames', 'Audio and screen video']);
  await expect(card).toBeVisible();
  await shot('card-record-menu');
  await menu().locator('button', { hasText: 'Audio and screen frames' }).click();
  await expect(card).toBeHidden();

  await expect(win.locator('[data-mode="meeting"]')).toHaveAttribute('aria-selected', 'true');
  await expect(view().locator('.mt-title')).toHaveText('Stand-up');
  const start = voice.commands.find((c) => c.command === 'meeting.start');
  expect(start.args.screen).toBe('frames');
  expect(start.args.context.calendarEvent).toMatch(/standup/);
  if (CAN_HIDE) expect(await app.evaluate(() => global.__protectedAtStart)).toEqual([true]);
  await expect(view().locator('.mt-screen')).toHaveText('Screen: frames');
  await expect(view().locator('[data-mt="screen"]')).toBeVisible();
  // Hidden from capture, Rukoo can't show in the frames.
  await expect(view().locator('.mt-visible')).toHaveCount(0);
});

test("Voice's default shows in the record menu, and Record itself leaves the choice to Voice", async () => {
  voice.handlers['meeting.start'] = function (args) {
    const id = this.meetingId();
    this.append('meeting.started', id, { title: args.title || '', startedAt: Date.now(), tracks: ['mic', 'call'], screen: args.screen || this.status.screenDefault || 'off', startedBy: 'rukoo', context: args.context || null });
    this.append('meeting.state', id, { state: 'recording', at: 0 });
    this.append('status', null, { recording: id, dictating: false, screenDefault: this.status.screenDefault });
    return { meeting: id };
  };
  voice.append('status', null, { recording: null, dictating: false, screenDefault: 'video' });
  await openMeetings();
  await expect(view().locator('.mt-empty .t')).toHaveText('Record a meeting');
  await view().locator('[data-mt="record-menu"]').click();
  await expect(menu().locator('button').first()).toHaveText("Voice's default (video)");
  await expect(menu().locator('button').first()).toHaveAttribute('aria-checked', 'true');
  await shot('empty-record-menu');
  await win.keyboard.press('Escape');
  await expect(menu()).toHaveCount(0);
  await expect(view().locator('[data-mt="record-menu"]')).toBeFocused();

  // The sidebar's arrow opens the same choice, under the whole button.
  await win.locator('.sidebar [data-mt-side="record-menu"]').click();
  await expect(menu().locator('button').first()).toHaveText("Voice's default (video)");
  const [split, box] = await Promise.all([win.locator('.sidebar .mt-record-split').boundingBox(), menu().boundingBox()]);
  expect(Math.abs(box.x - split.x)).toBeLessThan(2);
  await shot('sidebar-record-menu');
  await win.keyboard.press('Escape');

  await win.locator('.sidebar [data-mt-side="record"]').click();
  await expect.poll(() => voice.commands.filter((c) => c.command === 'meeting.start').length).toBe(1);
  expect(voice.commands.find((c) => c.command === 'meeting.start').args).not.toHaveProperty('screen');
  await expect(view().locator('.mt-screen')).toHaveText('Screen: video');
});

test('frames sit between the lines at their moments, load as they come into view, open to their text, and say why when Voice is gone', async () => {
  test.setTimeout(90000);
  voice.handlers['frame.get'] = ((own) =>
    function (args) {
      // Voice removed this frame's image with the meeting's audio: the frame keeps its text, without an image.
      if (args.at === 9000) return { frame: { id: 'f-000009000', at: 9000, width: 1920, height: 1080, text: 'Agenda' }, image: null };
      return own.call(this, args);
    })(voice.handlers['frame.get']);
  const id = voiceStarts({ title: 'Roadmap review', screen: 'frames' });
  for (let i = 0; i < 60; i++) say(id, i % 3 ? 'call' : 'mic', 2000 + i * 5000, `Line ${i + 1} of the roadmap review, about the launch and the pricing page.`);
  frameAt(id, 4000, 'Q3 roadmap\nLaunch in September\nPricing page first');
  frameAt(id, 9000, 'Agenda');
  frameAt(id, 152500, 'Support plan\nTell support on Monday');
  frameAt(id, 297500, 'Slide 4\nNext steps\nWrite the follow-up');
  await openMeetings();
  await expect(rows()).toHaveCount(60);

  // Each frame sits after what was said before it, and before the next line.
  const keys = await win.locator('.meeting .mt-transcript > li').evaluateAll((els) => els.map((el) => el.dataset.key));
  expect(keys.slice(0, 4)).toEqual([`p:${pid('mic', 2000)}`, `f:${frameId(4000)}`, `p:${pid('call', 7000)}`, `f:${frameId(9000)}`]);
  expect(keys.indexOf(`f:${frameId(297500)}`)).toBe(keys.indexOf(`p:${pid('call', 297000)}`) + 1);

  // The view opens at the end: only the frame there asks Voice for its image.
  await expect(frame(297500)).toHaveClass(/has-image/);
  await expect(frame(297500).locator('.mt-shot img')).toHaveAttribute('src', /^data:image\/png;base64,/);
  await expect(frame(297500).locator('.mt-shot img')).toHaveAttribute('alt', 'The screen at 4:57');
  expect(frameGets()).toEqual([297500]);

  // The first line shows; the rest opens with the toggle, and Enter on the row closes it again.
  await expect(frame(297500).locator('.mt-frame-line')).toHaveText('Slide 4');
  await expect(frame(297500).locator('.mt-frame-full')).toBeHidden();
  await frame(297500).locator('.mt-frame-toggle').click();
  await expect(frame(297500)).toHaveClass(/is-open/);
  await expect(frame(297500).locator('.mt-frame-full')).toBeVisible();
  await expect(frame(297500).locator('.mt-frame-full')).toHaveText('Next steps\nWrite the follow-up');
  // The row draws again as it opens, so measure within one poll: between two reads the image can be gone for a moment.
  // The row was the last one in view; the opened image scrolled into view instead of growing below it. It keeps the
  // frame's 16:9 shape at 360px high at most, so the lines around it stay on screen.
  const opened = async () => {
    const wide = await frame(297500).locator('.mt-shot').boundingBox();
    const port = await view().locator('.mt-scroll').boundingBox();
    const shape = wide && Math.abs(wide.width / wide.height - 16 / 9) < 0.03;
    return Boolean(wide && port && shape && wide.width > 300 && wide.height <= 361 && wide.y + wide.height <= port.y + port.height + 1);
  };
  await expect.poll(opened).toBe(true);
  await shot('frame-open');
  await frame(297500).focus();
  await win.keyboard.press('Enter');
  await expect(frame(297500)).not.toHaveClass(/is-open/);
  await expect(frame(297500).locator('.mt-frame-full')).toBeHidden();

  // A frame that arrives while the meeting records takes its place at once; without text it says so.
  frameAt(id, 299000, '');
  await expect(frame(299000)).toHaveCount(1);
  await expect(frame(299000).locator('.mt-frame-line')).toHaveText('No text read from the screen');
  await expect(frame(299000)).toHaveClass(/has-image/);

  // At the top: the first frame's image arrives, and the one Voice removed says so.
  await view().locator('.mt-scroll').evaluate((el) => (el.scrollTop = 0));
  await expect(frame(4000)).toHaveClass(/has-image/);
  await expect(frame(9000).locator('.mt-frame-note')).toHaveText('Rukoo Voice no longer has this image.');
  await expect(frame(9000).locator('.mt-frame-line')).toHaveText('Agenda');
  expect(frameGets()).not.toContain(152500);
  await shot('frame-gone');

  // Without Voice, images Rukoo has stay, the others say why they're missing, and the text is still there.
  await voice.close();
  voice.removeDiscovery();
  await expect.poll(connected).toBe(false);
  await frame(152500).scrollIntoViewIfNeeded();
  await expect(frame(152500).locator('.mt-frame-note')).toHaveText('The image shows while Rukoo Voice runs.');
  await expect(frame(152500).locator('.mt-frame-line')).toHaveText('Support plan');
  await expect(frame(152500)).not.toHaveClass(/has-image/);
  await expect(frame(4000)).toHaveClass(/has-image/);
  await shot('frames-offline');
});

test('an opened frame stays within reach of the lines around it: the image at 360px high at most, a screen full of text scrolling in its frame', async () => {
  const id = voiceStarts({ title: 'Contract review', screen: 'frames' });
  say(id, 'call', 1000, 'Let me share the contract.');
  const page = Array.from({ length: 40 }, (_, i) => `Clause ${i + 1}: the parties agree to the terms in this section.`);
  frameAt(id, 4000, ['Contract draft', ...page].join('\n'));
  say(id, 'mic', 6000, 'Clause 12 needs another look.');
  await setSize(1920, 1080);
  await openMeetings();
  await expect(frame(4000)).toHaveClass(/has-image/);
  await frame(4000).locator('.mt-shot').click();
  await expect(frame(4000)).toHaveClass(/is-open/);
  const text = frame(4000).locator('.mt-frame-full');
  await expect(text).toBeVisible();
  // Wide as the transcript is here, the image keeps its 16:9 shape at 360px high.
  const measure = () =>
    frame(4000).evaluate((row) => {
      const shot = row.querySelector('.mt-shot').getBoundingClientRect();
      const full = row.querySelector('.mt-frame-full');
      return { shot: [Math.round(shot.width), Math.round(shot.height)], text: full.clientHeight, scrolls: full.scrollHeight > full.clientHeight + 1, row: Math.round(row.getBoundingClientRect().height) };
    });
  await expect.poll(async () => (await measure()).shot).toEqual([640, 360]);
  const m = await measure();
  expect(m.text).toBeLessThanOrEqual(240);
  expect(m.scrolls).toBe(true);
  expect(m.row).toBeLessThan(720);
  // All of the text is there to select and copy, and the line after the frame is on screen with it.
  await expect(text).toContainText('Clause 40: the parties agree to the terms in this section.');
  await expect(rows().last()).toBeInViewport();
  await shot('frame-open-long-text');
  // The keys scroll the text, not the transcript's rows, and Space doesn't close the frame.
  await text.focus();
  await expect(text).toBeFocused();
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('ArrowDown');
  await expect.poll(() => text.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await win.keyboard.press('Space');
  await expect(frame(4000)).toHaveClass(/is-open/);
  await expect(text).toBeFocused();
});

test("the view keeps at most the cached frames' images, and a frame scrolled back to loads its image again", async () => {
  test.setTimeout(120000);
  const id = voiceStarts({ title: 'Long deck', screen: 'frames' });
  const ats = Array.from({ length: 75 }, (_, i) => 1000 + i * 4000);
  for (const [i, at] of ats.entries()) frameAt(id, at, `Slide ${i + 1}`);
  await openMeetings();
  const last = ats[ats.length - 1];
  await expect(frame(last)).toHaveClass(/has-image/);
  // Up to the top a step at a time, so each frame comes into view and loads.
  const scroll = view().locator('.mt-scroll');
  for (;;) {
    const top = await scroll.evaluate((el) => (el.scrollTop = Math.max(0, el.scrollTop - el.clientHeight / 2)));
    await expect
      .poll(() => win.locator('.meeting .mt-frame').evaluateAll((els, h) => els.filter((el) => { const b = el.getBoundingClientRect(); return b.bottom > 0 && b.top < h && !el.classList.contains('has-image'); }).length, 950))
      .toBe(0);
    if (top === 0) break;
  }
  await expect(frame(ats[0])).toHaveClass(/has-image/);
  // Every frame was loaded once, but the rows keep at most the cache's images and the ones near the view. Which
  // rows let go depends on the order the first images loaded in, so the test asks the page.
  expect(new Set(frameGets()).size).toBe(ats.length);
  const holding = await win.locator('.meeting .mt-frame.has-image').count();
  expect(holding).toBeLessThan(ats.length);
  expect(holding).toBeLessThanOrEqual(70);
  const released = await win.locator('.meeting .mt-frame:not(.has-image)').evaluateAll((els) => els.map((el) => Number(el.dataset.at)));
  expect(released.length).toBeGreaterThan(0);
  const back = released[released.length - 1];
  expect(await frame(back).locator('.mt-shot img').getAttribute('src')).toBeNull();
  // Scrolled back to, a released frame asks Voice again and shows its image.
  await frame(back).scrollIntoViewIfNeeded();
  await expect(frame(back)).toHaveClass(/has-image/);
  // Asked again at least once; a row near the edge of the view can leave the cache and come back more than once.
  expect(frameGets().filter((at) => at === back).length).toBeGreaterThanOrEqual(2);
});

// A meeting that finished on another computer and came through the bucket as text: its media is in the bucket.
function fromTheBucket({ title = 'Planning from the laptop', total = 48_000_000 } = {}) {
  const id = voice.meetingId();
  const startedAt = Date.now() - 2 * 3600 * 1000;
  voice.append('meeting.started', id, { title, startedAt, tracks: ['mic', 'call'], screen: 'frames', startedBy: 'voice', context: null });
  for (const s of [MIC, CALL_1]) voice.append('speaker', id, s);
  say(id, 'mic', 1000, 'Shall we look at the roadmap first?');
  frameAt(id, 4000, 'Q3 roadmap\nLaunch in September');
  say(id, 'call', 6000, 'Yes, the launch moved to September.');
  frameAt(id, 9000, 'Pricing page\nThree plans');
  say(id, 'call', 11000, 'And the pricing page goes first.');
  voice.append('meeting.state', id, { state: 'done', at: 15000, endedAt: startedAt + 15000 });
  voice.keeps.set(id, { keep: false, have: 0, total, stalled: false });
  return id;
}

test('a frame from the bucket shows that it loads, then its image; the bucket and Voice being away are said as such', async () => {
  test.setTimeout(90000);
  let pending = 3;
  voice.handlers['frame.get'] = ((own) =>
    function (args) {
      const res = own.call(this, args);
      // Voice fetches the first slide back from the bucket, and can't reach the bucket for the second.
      if (args.at >= 4000 && args.at < 9000 && pending-- > 0) return { frame: res.frame, image: null, pending: true };
      if (args.at >= 9000) return { frame: res.frame, image: null, inBucket: true };
      return res;
    })(voice.handlers['frame.get']);
  const id = fromTheBucket();
  await openMeetings();
  await expect(rows()).toHaveCount(3);
  await expect(frame(4000)).toHaveClass(/is-loading/);
  await expect(frame(4000).locator('.mt-frame-note')).toHaveText('Loading from your bucket…');
  await expect(frame(4000).locator('.mt-shot .spinner')).toHaveCount(1);
  await expect(frame(4000).locator('.mt-frame-line')).toHaveText('Q3 roadmap');
  await expect(frame(4000)).toHaveClass(/has-image/, { timeout: 15000 });
  await expect(frame(4000)).not.toHaveClass(/is-loading/);
  await expect(frame(4000).locator('.mt-frame-note')).toHaveCount(0);
  // Rukoo asked again until the image came, and asked Voice once to fetch the meeting's other frames ahead.
  expect(frameGets().filter((at) => at === 4000).length).toBe(4);
  expect(voice.commands.filter((c) => c.command === 'media.prefetch').map((c) => c.args)).toEqual([{ meeting: id, kind: 'frames' }]);
  await expect(frame(9000).locator('.mt-frame-note')).toHaveText('The image shows once Rukoo Voice can reach your bucket.');
  await expect(frame(9000).locator('.mt-frame-line')).toHaveText('Pricing page');

  // Without Voice, the transcript and the frames' text stay; the media says it is in the bucket.
  await voice.close();
  voice.removeDiscovery();
  await expect.poll(connected).toBe(false);
  await expect(frame(9000).locator('.mt-frame-note')).toHaveText('The image shows once Rukoo Voice can reach your bucket.');
  await expect(frame(4000)).toHaveClass(/has-image/);
  await hear('call-1').click();
  await expect(player().locator('.mt-pnote')).toHaveText('The audio is in your bucket. Clips play once Rukoo Voice can reach the bucket.');
  await expect(rows()).toHaveCount(3);
});

test('a frame Voice could not fetch from the bucket is asked for again while the meeting stays open, and opening the meeting asks Voice to fetch its frames ahead each time', async () => {
  test.setTimeout(120000);
  let down = true;
  voice.handlers['frame.get'] = ((own) =>
    function (args) {
      const res = own.call(this, args);
      // Voice is still fetching the first slide from the bucket, and can't reach the bucket for the second.
      if (args.at >= 4000 && args.at < 9000 && down) return { frame: res.frame, image: null, pending: true };
      if (args.at >= 9000 && down) return { frame: res.frame, image: null, inBucket: true };
      return res;
    })(voice.handlers['frame.get']);
  const id = fromTheBucket();
  const prefetches = () => voice.commands.filter((c) => c.command === 'media.prefetch').map((c) => c.args);
  await openMeetings();
  await expect(rows()).toHaveCount(3);
  // Opening the meeting asks Voice to fetch its frames ahead.
  await expect.poll(prefetches).toEqual([{ meeting: id, kind: 'frames' }]);
  await expect(frame(4000).locator('.mt-frame-note')).toHaveText('Loading from your bucket…');
  await expect(frame(9000).locator('.mt-frame-note')).toHaveText('The image shows once Rukoo Voice can reach your bucket.');
  // While the meeting stays open, Rukoo asks again: 5 s later, then waiting longer.
  const asked = () => frameGets().filter((at) => at === 9000).length;
  const polled = () => frameGets().filter((at) => at === 4000).length;
  const first = asked();
  await expect.poll(asked, { timeout: 10000 }).toBeGreaterThan(first);
  // Away from the meetings it stops asking, also for the image Voice is still fetching.
  await win.keyboard.press('Control+1');
  await expect(win.locator('[data-mode="mail"]')).toHaveAttribute('aria-selected', 'true');
  // An answer on its way when the view closed may still arrive.
  await win.waitForTimeout(1500);
  const away = asked();
  const awayPolled = polled();
  await win.waitForTimeout(12000);
  expect(asked()).toBe(away);
  expect(polled()).toBe(awayPolled);
  // Back with the bucket in reach, both images come without Voice reconnecting, and Voice is asked to fetch ahead again.
  down = false;
  await openMeetings();
  await expect(frame(4000)).toHaveClass(/has-image/, { timeout: 20000 });
  await expect(frame(4000).locator('.mt-frame-note')).toHaveCount(0);
  expect(polled()).toBeGreaterThan(awayPolled);
  await expect(frame(9000)).toHaveClass(/has-image/, { timeout: 20000 });
  await expect(frame(9000).locator('.mt-frame-note')).toHaveCount(0);
  await expect.poll(prefetches).toEqual([
    { meeting: id, kind: 'frames' },
    { meeting: id, kind: 'frames' }
  ]);
});

test('a passage from the bucket starts playing once its first piece is here, and plays on into the piece that came later', async () => {
  test.setTimeout(90000);
  fromTheBucket();
  // Voice ends a piece where a segment ends, each 7 s here, and the segment after 7 s is slow to come from the bucket.
  voice.pieceMs = 7000;
  let release = false;
  voice.handlers['media.open'] = ((own) =>
    function (args) {
      if (args.kind === 'audio' && args.piece === true && args.start === 7000 && !release) return { media: `md-${'A'.repeat(22)}`, ready: false };
      return own.call(this, args);
    })(DEFAULTS['media.open']);
  const pieces = () => voice.commands.filter((c) => c.command === 'media.open' && c.args.kind === 'audio' && c.args.piece === true).map((c) => [c.args.start, c.args.end]);
  // How long each WAV the window started playing lasts, in seconds.
  const played = () => win.evaluate(() => window.__played || []);
  await openMeetings();
  await expect(rows()).toHaveCount(3);
  await win.evaluate(() => {
    window.__played = [];
    document.addEventListener('playing', (e) => window.__played.push(Math.round(e.target.duration * 10) / 10), true);
  });
  // The voice's first passage, 6 to 9 s, plays its first second while the rest is still on its way.
  await hear('call-1').click();
  await expect.poll(played).toEqual([1]);
  expect(pieces()[0]).toEqual([6000, 9000]);
  await expect.poll(pieces).toContainEqual([7000, 9000]);
  // The first piece ended: the player waits for the rest, still in the same clip.
  await expect(playButton()).toHaveAttribute('aria-label', 'Pause');
  await expect(player().locator('.mt-pnote')).toHaveCount(0);
  // The rest comes and plays on.
  release = true;
  await expect.poll(played, { timeout: 20000 }).toEqual([1, 2]);
  await expect(playButton()).toHaveAttribute('aria-label', 'Play', { timeout: 15000 });
  expect(await played()).toEqual([1, 2]);
});

// The recording ends at 8 s, inside the passage of 6 to 9 s: Voice cuts the last piece's end to it and leaves more out.
// A newer Voice ends the first piece at the segment boundary at 7 s with more; an older one ignores piece and answers
// with all of it at once.
for (const [who, pieceMs, heard] of [
  ['this Voice', 7000, [1, 1]],
  ['an older Voice', 0, [2]]
]) {
  test(`a passage that runs past the recording plays the audio there is and stops, from ${who}`, async () => {
    test.setTimeout(60000);
    fromTheBucket();
    voice.pieceMs = pieceMs;
    voice.audioEndMs = 8000;
    const opens = () => voice.commands.filter((c) => c.command === 'media.open' && c.args.kind === 'audio' && c.args.piece === true).map((c) => c.args.start);
    const played = () => win.evaluate(() => window.__played || []);
    await openMeetings();
    await expect(rows()).toHaveCount(3);
    await win.evaluate(() => {
      window.__played = [];
      document.addEventListener('playing', (e) => window.__played.push(Math.round(e.target.duration * 10) / 10), true);
    });
    await hear('call-1').click();
    await expect.poll(played, { timeout: 20000 }).toEqual(heard);
    await expect(playButton()).toHaveAttribute('aria-label', 'Play', { timeout: 15000 });
    // Done where the audio ends: no piece asked from 8 s, where nothing was recorded, and no error.
    await expect(player().locator('.mt-pnote')).toHaveCount(0);
    expect(opens()).not.toContain(8000);
    expect([...new Set(opens())]).toEqual(pieceMs ? [6000, 7000] : [6000]);
    expect(await played()).toEqual(heard);
  });
}

test('Keep on this computer downloads a meeting from the bucket, shows how far it got, survives a restart and can be turned off', async () => {
  test.setTimeout(120000);
  const id = fromTheBucket();
  // Voice brings a quarter of the meeting each time Rukoo asks how far it got.
  voice.handlers['media.keep'] = function (args) {
    const now = this.keeps.get(args.meeting);
    if (typeof args.keep === 'boolean') now.keep = args.keep;
    else if (now.keep && !now.stalled) now.have = Math.min(now.total, now.have + 12_000_000);
    return { ...now };
  };
  await openMeetings();
  await expect(rows()).toHaveCount(3);
  await expect.poll(() => voice.commands.some((c) => c.command === 'media.keep' && c.args.meeting === id)).toBe(true);
  const keepItem = () => menu().getByRole('menuitemcheckbox', { name: /Keep on this computer/ });
  await view().locator('[data-mt="more"]').click();
  await expect(keepItem()).toHaveAttribute('aria-checked', 'false');
  await expect(keepItem()).toContainText('For use without a connection');
  await keepItem().click();
  expect(voice.commands.filter((c) => c.command === 'media.keep').pop().args).toEqual({ meeting: id, keep: true });
  await expect(view().locator('.mt-keep')).toContainText(/Downloading \S+ MB of 45\.8 MB/);
  await expect(view().locator('.mt-keep-bar')).toHaveAttribute('aria-valuenow', /^(25|50|75)$/);
  // Done: the line goes, and the menu has it checked, in the header and in the sidebar.
  await expect(view().locator('.mt-keep')).toHaveCount(0, { timeout: 15000 });
  await view().locator('[data-mt="more"]').click();
  await expect(keepItem()).toHaveAttribute('aria-checked', 'true');
  await win.keyboard.press('Escape');
  await win.locator(`[data-mt-open="${id}"]`).click({ button: 'right' });
  await expect(keepItem()).toHaveAttribute('aria-checked', 'true');
  await win.keyboard.press('Escape');

  // After a restart, a kept meeting whose media Voice can't reach says the download waits for the bucket.
  voice.keeps.set(id, { keep: true, have: 30_000_000, total: 48_000_000, stalled: true });
  await closeApp(app);
  await launch();
  await expect.poll(connected).toBe(true);
  await openMeetings();
  await expect(view().locator('.mt-keep')).toHaveText(/Download waits for your bucket/);

  // Turned off, the cache limit applies to it again.
  voice.keeps.set(id, { keep: true, have: 48_000_000, total: 48_000_000, stalled: false });
  await view().locator('[data-mt="more"]').click();
  await keepItem().click();
  expect(voice.commands.filter((c) => c.command === 'media.keep').pop().args).toEqual({ meeting: id, keep: false });
  await view().locator('[data-mt="more"]').click();
  await expect(keepItem()).toHaveAttribute('aria-checked', 'false');
  await win.keyboard.press('Escape');

  // A Voice that can't keep media offers nothing.
  voice.handlers['media.keep'] = () => ({ error: { code: 'unknown_command', message: 'media.keep' } });
  await closeApp(app);
  await launch();
  await expect.poll(connected).toBe(true);
  await openMeetings();
  await expect.poll(() => voice.commands.filter((c) => c.command === 'media.keep').length).toBeGreaterThan(0);
  await view().locator('[data-mt="more"]').click();
  await expect(menu()).toBeVisible();
  await expect(keepItem()).toHaveCount(0);
});

test('marks about the screen say what happened to it, apart from the audio', async () => {
  const id = voiceStarts({ title: 'Screen marks', screen: 'video' });
  say(id, 'call', 500, 'Let me share my screen.');
  const mark = (data) => voice.append('mark', id, { until: null, track: 'screen', label: null, ...data });
  mark({ id: 'dropped-video-a', kind: 'video_dropped', at: 900, detail: 'encoder' });
  mark({ id: 'dropped-video-b', kind: 'video_dropped', at: 60000, detail: 'disk' });
  mark({ id: 'gap-screen-000070000', kind: 'screen_gap', at: 70000, until: 130000, detail: 'locked' });
  mark({ id: 'monitor-000140000', kind: 'monitor', at: 140000, detail: 'user', label: 'DELL S3220DGF' });
  mark({ id: 'gap-screen-000180000', kind: 'screen_gap', at: 180000, until: 183000, detail: 'crash' });
  mark({ id: 'gap-screen-000200000', kind: 'screen_gap', at: 200000, until: 204000, detail: 'device' });
  mark({ id: 'monitor-000210000', kind: 'monitor', at: 210000, detail: 'lost', label: 'PHL 275V8' });
  mark({ id: 'gap-screen-000220000', kind: 'screen_gap', at: 220000, until: 225000, detail: 'monitor' });
  mark({ id: 'dropped-frames-a', kind: 'dropped', at: 240000, detail: 'disk' });
  mark({ id: 'dropped-video-c', kind: 'video_dropped', at: 245000, detail: 'device' });
  mark({ id: 'dropped-frames-b', kind: 'dropped', at: 250000, detail: 'device' });
  mark({ id: 'dropped-frames-c', kind: 'dropped', at: 260000, detail: 'crash' });
  await openMeetings();
  await expect(view().locator('.mt-mark .mt-line')).toHaveText([
    'Video stopped: no video encoder on this computer worked. Frames go on.',
    'Video stopped to keep recording audio: the disk is almost full. Frames go on.',
    /^Screen: not recorded for 1 min\w* while the computer was locked$/,
    'Screen recording moved to DELL S3220DGF',
    /^Screen: not recorded for 3 sec\w* while the screen recorder restarted$/,
    /^Screen: not recorded for 4 sec\w* while the graphics card restarted$/,
    'The recorded monitor went away; screen recording moved to PHL 275V8',
    /^Screen: not recorded for 5 sec\w* while no monitor was connected$/,
    'Screen recording stopped to keep recording audio: the disk is full',
    "Video stopped: the graphics card couldn't start the video again",
    "Screen recording stopped to keep recording audio: the graphics card couldn't start again",
    'Screen recording stopped: the screen recorder failed too often'
  ]);
  await expect(view().locator('.mt-mark.is-monitor svg')).toHaveCount(2);
  await expect(view().locator('.mt-mark.is-screen_gap')).toHaveCount(4);
  await expect(view().locator('.mt-mark.is-video_dropped')).toHaveCount(3);
  await shot('screen-marks-light-en');
  await setLanguage('nl');
  await setTheme('dark');
  await expect(view().locator('.mt-mark .mt-line').first()).toHaveText('Video gestopt: geen video-encoder op deze computer werkte. Schermbeelden gaan door.');
  await expect(view().locator('.mt-mark.is-video_dropped .mt-line').nth(2)).toHaveText('Video gestopt: de videokaart kon de video niet opnieuw starten');
  await expect(view().locator('.mt-mark.is-screen_gap .mt-line').last()).toHaveText(/^Scherm: 5 sec\S* niet opgenomen terwijl er geen beeldscherm was aangesloten$/);
  await expect(view().locator('.mt-mark .mt-line').last()).toHaveText('Schermopname gestopt: de schermopname viel te vaak uit');
  await shot('screen-marks-dark-nl');
});

// Only a Mac Voice sends this mark, so only macOS registers the case; its CI leg runs it by title.
if (process.platform === 'darwin') test('a silent call mark says where to switch System Audio Recording back on', async () => {
  const id = voiceStarts({ title: 'Silent call' });
  say(id, 'mic', 500, 'Can you hear me?');
  voice.append('mark', id, { id: 'silent-call-30', kind: 'silent', at: 30, until: null, track: 'call', detail: null, label: null });
  await openMeetings();
  await expect(view().locator('.mt-mark.is-silent .mt-line')).toHaveText(
    'Call audio: no sound from here while another app had its audio output open. If people were talking, macOS may not have let Rukoo Voice record it: check that Rukoo Voice is switched on under System Settings › Privacy & Security › Screen & System Audio Recording › System Audio Recording Only.'
  );
  await expect(view().locator('.mt-mark.is-silent svg')).toHaveCount(1);
  await shot('silent-call-light-en');
  await setLanguage('nl');
  await setTheme('dark');
  await expect(view().locator('.mt-mark.is-silent .mt-line')).toHaveText(/^Gespreksaudio: vanaf hier geen geluid/);
  await shot('silent-call-dark-nl');
});

test('frames and speaker labels in one meeting: each frame sits at its moment, and each voice keeps its row and its lines', async () => {
  // With speaker labels Voice sends a call voice right before its first passage; frames come between the passages.
  const id = voiceStarts({ title: 'Design review', screen: 'frames', speakers: [MIC] });
  await openMeetings();
  voice.append('speaker', id, callVoice(1));
  say(id, 'call', 1500, 'Here is the first design.');
  frameAt(id, 3000, 'Design A\nNavigation on the left');
  voice.append('speaker', id, callVoice(2));
  say(id, 'call', 5000, 'I prefer the second one.', { speaker: 'call-2' });
  say(id, 'mic', 8000, "Let's look at it.");
  frameAt(id, 9500, 'Design B\nNavigation on top');
  voice.append('speaker', id, callVoice(3));
  say(id, 'call', 11000, 'Same here.', { speaker: 'call-3' });
  await expect(view().locator('.mt-screen')).toHaveText('Screen: frames');
  await expect(view().locator('.mt-people .mt-person-name')).toHaveText(['You', 'Speaker 1', 'Speaker 2', 'Speaker 3']);
  await expect(rows()).toHaveCount(4);
  await expect(rows().locator('.mt-name')).toHaveText(['Speaker 1', 'Speaker 2', 'You', 'Speaker 3']);
  const keys = await win.locator('.meeting .mt-transcript > li').evaluateAll((els) => els.map((el) => el.dataset.key));
  expect(keys).toEqual([`p:${pid('call', 1500)}`, `f:${frameId(3000)}`, `p:${pid('call', 5000)}`, `p:${pid('mic', 8000)}`, `f:${frameId(9500)}`, `p:${pid('call', 11000)}`]);
  await expect(frame(9500).locator('.mt-frame-line')).toHaveText('Design B');
  // A passage Voice places later moves to its voice; the frames stay where they are.
  say(id, 'call', 13000, 'One more thing.', { speaker: null });
  frameAt(id, 14500, 'Design C');
  await expect(rows().nth(4).locator('.mt-name')).toHaveText('Someone');
  say(id, 'call', 13000, 'One more thing.', { speaker: 'call-2', revision: 2 });
  await expect(rows().nth(4).locator('.mt-name')).toHaveText('Speaker 2');
  await expect(frame(14500)).toHaveCount(1);
  const after = await win.locator('.meeting .mt-transcript > li').evaluateAll((els) => els.map((el) => el.dataset.key));
  expect(after.slice(-2)).toEqual([`p:${pid('call', 13000)}`, `f:${frameId(14500)}`]);
});

test('a meeting Rukoo Voice starts gets Rukoo hidden before Voice captures the screen; a replayed start asks nothing', async () => {
  const acks = [];
  voice.handlers['meeting.protected'] = function (args) {
    acks.push({ at: Date.now(), meeting: args.meeting });
    return {};
  };
  // When main first hides a window.
  await app.evaluate(({ BrowserWindow }) => {
    global.__protectedAt = null;
    for (const w of BrowserWindow.getAllWindows()) {
      const set = w.setContentProtection.bind(w);
      w.setContentProtection = (on) => {
        if (on && !global.__protectedAt) global.__protectedAt = Date.now();
        return set(on);
      };
    }
  });
  // Voice records the audio already and asks before its first frame. Its status hasn't said it records yet.
  const id = voice.meetingId();
  voice.append('meeting.started', id, { title: 'From the pill', startedAt: Date.now(), tracks: ['mic', 'call'], screen: 'frames', startedBy: 'voice', context: null });
  voice.append('meeting.state', id, { state: 'recording', at: 0 });
  voice.append('meeting.starting', id, { screen: 'frames' });
  await expect.poll(() => acks.length).toBe(1);
  expect(acks[0].meeting).toBe(id);
  if (CAN_HIDE) {
    expect(await isProtected()).toEqual([true]);
    const at = await app.evaluate(() => global.__protectedAt);
    expect(acks[0].at - at).toBeGreaterThanOrEqual(90);
  }

  // A start Rukoo missed comes back in the replay after a reconnect: that is history, so no second answer.
  const other = voice.meetingId();
  const missed = voice.append('meeting.starting', other, { screen: 'frames' }, { push: false });
  voice.drop(missed);
  await expect.poll(connected, { timeout: 15000 }).toBe(false);
  await expect.poll(connected, { timeout: 15000 }).toBe(true);
  await win.waitForTimeout(1500);
  expect(acks.length).toBe(1);
  expect(voice.commands.filter((c) => c.command === 'meeting.protected').length).toBe(1);
});

test("a window that doesn't take the protection: Rukoo confirms nothing to Voice, says it shows, and hides it once it can", async () => {
  test.skip(!CAN_HIDE, 'Electron hides windows from capture only on Windows and macOS');
  voice.handlers['meeting.protected'] = () => ({});
  // Every window refuses: setContentProtection does nothing, as when Windows doesn't take it.
  await app.evaluate(({ BrowserWindow }) => {
    global.__refuse = true;
    for (const w of BrowserWindow.getAllWindows()) {
      const set = w.setContentProtection.bind(w);
      w.setContentProtection = (on) => (global.__refuse ? undefined : set(on));
    }
  });
  const id = voice.meetingId();
  voice.append('meeting.started', id, { title: 'From the pill', startedAt: Date.now(), tracks: ['mic', 'call'], screen: 'frames', startedBy: 'voice', context: null });
  voice.append('meeting.state', id, { state: 'recording', at: 0 });
  voice.append('meeting.starting', id, { screen: 'frames' });
  await openMeetings();
  await expect(view().locator('.mt-visible')).toHaveText('Visible in screen recordings');
  // Voice stops waiting after 500 ms.
  await win.waitForTimeout(1000);
  expect(voice.commands.filter((c) => c.command === 'meeting.protected')).toEqual([]);
  expect(await isProtected()).toEqual([false]);
  expect((await win.evaluate(() => window.mail.call('voiceState'))).hidden).toBe(false);

  // The windows take it again: Rukoo's next try hides them, and the header says so.
  await app.evaluate(() => {
    global.__refuse = false;
  });
  await expect.poll(isProtected, { timeout: 5000 }).toEqual([true]);
  await expect(view().locator('.mt-hidden')).toBeVisible();
  await expect(view().locator('.mt-visible')).toHaveCount(0);
  expect((await win.evaluate(() => window.mail.call('voiceState'))).hidden).toBe(true);
  expect(voice.commands.filter((c) => c.command === 'meeting.protected')).toEqual([]);
});

// A Mac Voice leaves Rukoo out of its recording by process (#329). Rukoo tells it in the hello and after each welcome
// whether the user wants that, and again each time the switch changes, so it takes effect in a meeting that records.
// Linux runs it as a Mac Rukoo talks to Voice (SEM_VOICE_PLATFORM); what Voice's screen process makes of it is
// voice-screen's tests, and the frames themselves need a Mac.
test('on a Mac, turning hiding off and on during a meeting tells Voice each time, also after a reconnect and with an older Voice', async () => {
  test.setTimeout(90000);
  await closeApp(app);
  await launch(undefined, { SEM_VOICE_PLATFORM: 'darwin' });
  await expect.poll(connected, { timeout: 10000 }).toBe(true);
  const rukooPid = await app.evaluate(() => process.pid);
  const hides = () => voice.commands.filter((c) => c.command === 'windows.hide').map((c) => c.args.hide);
  const hello = () => voice.hellos[voice.hellos.length - 1];
  const setHide = (on) => win.evaluate((on) => window.mail.call('updateSettings', { meetingHideWindow: on }), on);
  const voiceState = () => win.evaluate(() => window.mail.call('voiceState'));

  // Hiding is on by default: the hello asks Voice to leave Rukoo's process out, and windows.hide says it again.
  expect(hello().pid).toBe(rukooPid);
  expect(hello().hideWindows).toBe(true);
  await expect.poll(hides).toEqual([true]);
  expect(voice.rukooWindows()).toEqual({ hidden: [rukooPid], shown: [] });

  // A meeting that records the screen. Turned off during it, Voice keeps Rukoo in the recording; on again, out. The
  // header follows what Voice's status says its screen process confirmed, not the switch.
  const id = voiceStarts({ title: 'Demo', screen: 'frames' });
  const confirm = (shown, canShow = true) => voice.append('status', null, { recording: id, dictating: false, rukooWindows: { shown, canShow } });
  confirm([]);
  await indicator().click();
  await expect(view().locator('.mt-title')).toHaveText('Demo');
  await expect(view().locator('.mt-hidden')).toHaveText('Hidden from screen recordings');
  await setHide(false);
  await expect.poll(hides).toEqual([true, false]);
  expect(voice.rukooWindows()).toEqual({ hidden: [], shown: [rukooPid] });
  expect((await voiceState()).alwaysHidden).toBe(false);
  // Not confirmed yet: Showing…, saying Voice is taking Rukoo in.
  await expect(view().locator('.mt-pending')).toHaveText('Showing in screen recordings…');
  await expect(view().locator('.mt-pending')).toHaveAttribute('title', /taking Rukoo's windows into this meeting's recording/);
  confirm([rukooPid]);
  await expect(view().locator('.mt-visible')).toHaveText('Visible in screen recordings');
  await expect(view().locator('.mt-hidden')).toHaveCount(0);
  await setHide(true);
  await expect.poll(hides).toEqual([true, false, true]);
  expect(voice.rukooWindows()).toEqual({ hidden: [rukooPid], shown: [] });
  // Hidden only once Voice confirms it: Hiding… until then.
  await expect(view().locator('.mt-pending')).toHaveText('Hiding from screen recordings…');
  await expect(view().locator('.mt-visible')).toHaveCount(0);
  confirm([]);
  await expect(view().locator('.mt-hidden')).toHaveText('Hidden from screen recordings');
  await expect(view().locator('.mt-visible')).toHaveCount(0);

  // Off, then the connection drops: the reconnect's hello says off, and so does the windows.hide after its welcome.
  await setHide(false);
  await expect.poll(hides).toEqual([true, false, true, false]);
  const hellos = voice.hellos.length;
  voice.drop();
  await expect.poll(() => voice.hellos.length, { timeout: 15000 }).toBe(hellos + 1);
  await expect.poll(connected, { timeout: 10000 }).toBe(true);
  expect(hello().hideWindows).toBe(false);
  await expect.poll(hides).toEqual([true, false, true, false, false]);
  expect(voice.rukooWindows()).toEqual({ hidden: [], shown: [rukooPid] });

  // The screen recorder of this meeting came from an older Voice and can't keep Rukoo in: the header and Settings say so.
  confirm([], false);
  await expect(view().locator('.mt-hidden')).toHaveAttribute('title', /started in an older Rukoo Voice/);
  expect((await voiceState()).meetingHidden).toBe(true);
  confirm([rukooPid]);
  await expect(view().locator('.mt-visible')).toHaveText('Visible in screen recordings');

  // Settings › Meetings & Voice says the same as the header: confirmed, then pending once the switch changes. Only
  // Voice's status changes between some of these lines, so the section redraws for what Voice confirms.
  await win.evaluate(() => document.querySelector('[data-action="settings"]').click());
  await win.click('.page.settings [data-section="meetings"]');
  await expect(win.locator('.page.settings [data-section="meetings"]')).toHaveAttribute('aria-selected', 'true');
  const now = win.locator('.page.settings [data-pane="meetings"] .mtset-now');
  await expect(now).toHaveText("Rukoo shows in this meeting's screen recording now.");
  await setHide(true);
  await expect(now).toHaveText("Hiding Rukoo from this meeting's screen recording…");
  confirm([]);
  await expect(now).toHaveText('Rukoo is hidden from screen recordings now, because a meeting is recording.');
  await setHide(false);
  await expect(now).toHaveText("Showing Rukoo in this meeting's screen recording…");
  confirm([rukooPid]);
  await expect(now).toHaveText("Rukoo shows in this meeting's screen recording now.");
  // The section is on the overview, so one Back closes Settings.
  await win.click('.page.settings [data-a="back"]');
  await expect(win.locator('.page.settings')).toHaveCount(0);

  // A Voice from before windows.hide leaves Rukoo out whatever the switch says, and Rukoo says so.
  voice.handlers['windows.hide'] = () => ({ error: { code: 'unknown_command', message: "Voice doesn't know the command `windows.hide`." } });
  voice.drop();
  await expect.poll(async () => (await voiceState()).alwaysHidden, { timeout: 15000 }).toBe(true);
  // Rukoo connects to a newer Voice again: it finds out again.
  const asked = hides().length;
  delete voice.handlers['windows.hide'];
  voice.drop();
  await expect.poll(() => hides().length, { timeout: 15000 }).toBe(asked + 1);
  await expect.poll(async () => (await voiceState()).alwaysHidden).toBe(false);
  expect((await voiceState()).status).toBe('connected');
  expect(voice.rukooWindows()).toEqual({ hidden: [], shown: [rukooPid] });
  voice.append('meeting.state', id, { state: 'done', at: 20000, endedAt: Date.now() });
});

test('the Screen button moves the recording to another monitor; a Voice that can\'t do that loses the button', async () => {
  const DISPLAY1 = '\\\\.\\DISPLAY1';
  const DISPLAY2 = '\\\\.\\DISPLAY2';
  const monitors = [
    { id: DISPLAY1, name: 'DELL S3220DGF', width: 2560, height: 1440, primary: true },
    { id: DISPLAY2, name: 'PHL 275V8', width: 1440, height: 2560, primary: false }
  ];
  let screen = { screen: 'frames', state: 'recording', video: false, frames: true, monitor: DISPLAY1, monitors };
  voice.handlers['screen.get'] = () => screen;
  voice.handlers['screen.set'] = (args) => ({ screen: args.screen });
  const id = voiceStarts({ title: 'Demo for the board', screen: 'frames' });
  say(id, 'call', 1000, 'Can you show the second screen?');
  await openMeetings();
  await view().locator('[data-mt="screen"]').click();
  await expect(menu().locator('.menu-heading')).toHaveText(['Screen recording', 'Record this monitor']);
  await expect(menu().locator('button')).toHaveText(['Off', 'Frames', 'Video', /DELL S3220DGF\s*2560 × 1440\s*Main display/, /PHL 275V8\s*1440 × 2560/]);
  await expect(menu().locator('button', { hasText: 'DELL S3220DGF' })).toHaveAttribute('aria-checked', 'true');
  await expect(menu().locator('button', { hasText: 'PHL 275V8' })).toHaveAttribute('aria-checked', 'false');
  await shot('screen-menu');
  await menu().locator('button', { hasText: 'PHL 275V8' }).click();
  await expect.poll(() => voice.commands.filter((c) => c.command === 'screen.set').map((c) => c.args)).toEqual([{ meeting: id, screen: 'frames', monitor: DISPLAY2 }]);
  voice.append('mark', id, { id: 'monitor-000015000', kind: 'monitor', at: 15000, until: null, track: 'screen', detail: 'user', label: 'PHL 275V8' });
  await expect(view().locator('.mt-mark .mt-line')).toHaveText(['Screen recording moved to PHL 275V8']);

  // Voice stopped recording the screen: the menu says so and offers nothing.
  screen = { ...screen, state: 'stopped', frames: false, monitor: null };
  await view().locator('[data-mt="screen"]').click();
  await expect(menu().locator('button', { hasText: 'Screen recording stopped' })).toBeDisabled();
  await expect(menu().locator('button', { hasText: 'PHL 275V8' })).toBeDisabled();
  await win.keyboard.press('Escape');

  // A Voice from before screen recording doesn't know screen.get: the button goes for that Voice.
  voice.handlers['screen.get'] = () => ({ error: { code: 'unknown_command', message: "Voice doesn't know the command `screen.get`." } });
  await view().locator('[data-mt="screen"]').click();
  await expect(win.locator('#toast')).toHaveText("This Rukoo Voice can't do that yet. Update Rukoo Voice.");
  await expect(view().locator('[data-mt="screen"]')).toHaveCount(0);
  await expect(view().locator('[data-mt="mark"]')).toBeVisible();
});

test('mail notifications wait while a meeting records the screen; the badge still counts', async () => {
  // Nothing reaches the desktop in a test, whatever happens.
  await app.evaluate(({ Notification }) => {
    global.__semShown = [];
    Notification.prototype.show = function () {
      global.__semShown.push(this.title);
    };
  });
  voiceStarts({ title: 'Screen share', screen: 'frames' });
  await expect.poll(() => app.evaluate(() => global.__semVoice.screenRecording())).toBe(true);
  const before = await app.evaluate(() => global.__semHeldNotices || 0);
  await app.evaluate(() => global.__semEngine.emit('new-mail', [{ id: 'demo:held-1', subject: 'Invoice for October', from: { name: 'Demo', address: 'demo@example.com' } }]));
  await expect.poll(() => app.evaluate(() => global.__semHeldNotices || 0)).toBe(before + 1);
  expect(await app.evaluate(() => global.__semShown)).toEqual([]);
});

test('the sound for new mail stays quiet while a meeting records, and plays again after it', async () => {
  await app.evaluate(({ Notification }) => {
    global.__semShown = [];
    Notification.prototype.show = function () {
      global.__semShown.push(this.title);
    };
  });
  // The sound is counted, never played, and the window's word from main is kept.
  await win.evaluate(() => {
    window.__coos = 0;
    HTMLMediaElement.prototype.play = function () {
      window.__coos++;
      return Promise.resolve();
    };
    window.__newMail = [];
    window.mail.on(({ type, payload }) => type === 'new-mail' && window.__newMail.push(payload));
  });
  await win.evaluate(() => window.mail.call('updateSettings', { newMailSound: true }));
  const mail = (id) => app.evaluate((_e, id) => global.__semEngine.emit('new-mail', [{ id, subject: 'Invoice for October', from: { name: 'Demo', address: 'demo@example.com' } }]), id);
  const heard = () => win.evaluate(() => window.__newMail.map((p) => p.sound));

  // A meeting without the screen: the mail shows as usual, without the sound, which its call track would record.
  const id = voiceStarts({ title: 'Weekly', screen: 'off' });
  await expect.poll(() => app.evaluate(() => global.__semVoice.recording())).toBe(id);
  expect(await app.evaluate(() => global.__semVoice.screenRecording())).toBe(false);
  await mail('demo:quiet-1');
  await expect.poll(heard).toEqual([false]);
  expect(await win.evaluate(() => window.__coos)).toBe(0);

  voice.append('meeting.state', id, { state: 'done', at: 5000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false });
  await expect.poll(() => app.evaluate(() => global.__semVoice.recording())).toBe(null);
  await mail('demo:quiet-2');
  await expect.poll(heard).toEqual([false, true]);
  await expect.poll(() => win.evaluate(() => window.__coos)).toBe(1);
});

test('screenshots: screen frames, the record and screen menus and the chips, in both themes and languages, wide and narrow', async () => {
  test.setTimeout(180000);
  voice.handlers['screen.get'] = () => ({
    screen: 'video',
    state: 'recording',
    video: true,
    frames: true,
    monitor: '\\\\.\\DISPLAY1',
    monitors: [
      { id: '\\\\.\\DISPLAY1', name: 'DELL S3220DGF', width: 2560, height: 1440, primary: true },
      { id: '\\\\.\\DISPLAY2', name: 'PHL 275V8', width: 1440, height: 2560, primary: false }
    ]
  });
  const id = voiceStarts({ title: 'Roadmap review', startedAt: Date.now() - 6 * 60 * 1000, screen: 'video' });
  say(id, 'call', 2100, 'Let me share the roadmap. Can everyone see it?');
  say(id, 'mic', 6400, 'Yes, the Q3 slide is up.');
  frameAt(id, 8000, 'Q3 roadmap\nLaunch in September\nPricing page first\nSupport plan in October');
  say(id, 'call', 12500, 'September is the launch. The pricing page goes first.');
  say(id, 'mic', 19000, 'Can we move support to October?');
  voice.append('mark', id, { id: 'monitor-000024000', kind: 'monitor', at: 24000, until: null, track: 'screen', detail: 'user', label: 'PHL 275V8' });
  frameAt(id, 25500, 'Support plan\nTell support on Monday\nTraining in week 41', { width: 1440, height: 2560 });
  say(id, 'call', 28000, 'Yes. I will tell support on Monday.');
  voice.append('mark', id, { id: 'dropped-video', kind: 'video_dropped', at: 33000, until: null, track: 'screen', detail: 'disk', label: null });
  frameAt(id, 36000, 'Next steps\nWrite the follow-up');
  say(id, 'mic', 38000, 'Agreed. I will write the follow-up.');
  await openMeetings();
  await expect(rows()).toHaveCount(6);
  for (const at of [8000, 25500, 36000]) await expect(frame(at)).toHaveClass(/has-image/);
  await frame(8000).locator('.mt-frame-toggle').click();

  for (const language of ['en', 'nl']) {
    await setLanguage(language);
    await frame(8000).locator('.mt-frame-toggle').waitFor();
    if (!(await frame(8000).getAttribute('class')).includes('is-open')) await frame(8000).locator('.mt-frame-toggle').click();
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      await shot(`frames-wide-${theme}-${language}`);
      await view().locator('[data-mt="screen"]').click();
      await expect(menu().locator('button')).toHaveCount(5);
      await shot(`screen-menu-${theme}-${language}`);
      await win.keyboard.press('Escape');
    }
  }
  await expect(view().locator('.mt-screen')).toHaveText('Scherm: beelden');

  // Narrow, with Rukoo visible in screen recordings: the chip warns.
  await win.evaluate(() => window.mail.call('updateSettings', { meetingHideWindow: false }));
  if (CAN_HIDE) await expect(view().locator('.mt-visible')).toHaveText('Zichtbaar in schermopnames');
  await setSize(700, 900);
  for (const language of ['nl', 'en']) {
    await setLanguage(language);
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      await shot(`frames-narrow-${theme}-${language}`);
    }
  }
  if (CAN_HIDE) await expect(view().locator('.mt-visible')).toHaveText('Visible in screen recordings');

  // The record menus, with nothing recording.
  voice.append('meeting.state', id, { state: 'done', at: 40000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false, screenDefault: 'frames' });
  await setSize(1500, 950);
  for (const [theme, language] of [
    ['dark', 'en'],
    ['light', 'nl']
  ]) {
    await setLanguage(language);
    await setTheme(theme);
    await win.locator('.sidebar [data-mt-side="record-menu"]').click();
    await expect(menu().locator('button')).toHaveCount(4);
    await shot(`record-menu-${theme}-${language}`);
    await win.keyboard.press('Escape');
  }
});

test('screenshots: a recording meeting in dark and light, English and Dutch, wide and narrow', async () => {
  test.setTimeout(150000);
  const id = voiceStarts({ title: 'Weekly planning', startedAt: Date.now() - 4 * 60 * 1000 });
  const lines = [
    ['call', 2100, 'Morning. Shall we start with the launch date?'],
    ['mic', 6200, 'Yes. I think Thursday still works if the copy is done by Tuesday.'],
    ['call', 11800, "The copy is close. I'll send the last screens tonight."],
    ['call', 15400, 'Can you check the pricing page before then?'],
    ['mic', 21000, 'I will. Let me note that.'],
    ['mic', 26000, 'Send Joris the pricing numbers', { dictation: true }],
    ['call', 41000, 'Then we move the launch to Thursday and tell support on Monday.'],
    ['mic', 47000, 'Agreed. I will write the follow-up.']
  ];
  for (const [track, start, text, more] of lines) say(id, track, start, text, more || {});
  voice.append('mark', id, { id: 'dict-26000', kind: 'dictation', at: 26000, until: 29500, track: 'mic', detail: null, label: null });
  voice.append('mark', id, { id: 'gap-mic-33000', kind: 'gap', at: 33000, until: 39000, track: 'mic', detail: 'device', label: null });
  voice.append('mark', id, { id: 'dev-mic-39000', kind: 'device', at: 39000, until: null, track: 'mic', detail: 'reconnected', label: 'Jabra Evolve2 65' });
  voice.append('mark', id, { id: 'k-1', kind: 'user', at: 44000, until: null, track: null, detail: null, label: null });
  await openMeetings();
  await expect(rows()).toHaveCount(8);
  // The dictation stretch shows as its tagged line; the gap and the device change as marks.
  await expect(rows().nth(5)).toHaveClass(/is-dict/);
  await expect(rows().nth(5).locator('.mt-tag')).toHaveText('Dictation');
  await expect(view().locator('.mt-mark')).toHaveText([/Microphone: no audio for .+, the device was gone/, /Microphone: Jabra Evolve2 65 is back/, /Marked/]);
  await view().locator('.mt-notes-input').fill('Launch moves to Thursday. Support hears on Monday.');
  await view().locator('.mt-notes-input').blur();
  await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
  await win.keyboard.press('Control+j');
  await expect(pane()).toBeVisible();
  await settled();

  for (const language of ['en', 'nl']) {
    await setLanguage(language);
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      await shot(`wide-${theme}-${language}`);
    }
  }
  await expect(view().locator('[data-mt="mark"]')).toHaveText('Markeren');

  // Narrow: the chat closed, the parts as tabs; then the chat over the meeting.
  await win.locator('.agentpane [data-ap="close"]').click();
  await expect(pane()).toBeHidden();
  await setSize(760, 900);
  await expect(view().locator('.mt-tabs')).toBeVisible();
  for (const theme of ['dark', 'light']) {
    await setTheme(theme);
    await view().locator('[data-mt-tab="transcript"]').click();
    await shot(`narrow-${theme}-nl-transcript`);
    await view().locator('[data-mt-tab="notes"]').click();
    await expect(view().locator('.mt-notes-input')).toBeVisible();
    await expect(view().locator('.mt-transcript-pane')).toBeHidden();
    await shot(`narrow-${theme}-nl-notes`);
    await view().locator('[data-mt-tab="people"]').click();
    await expect(person('call-1')).toBeVisible();
    await shot(`narrow-${theme}-nl-details`);
  }
  await setLanguage('en');
  await view().locator('[data-mt-tab="transcript"]').click();
  await shot('narrow-light-en-transcript');
  await win.keyboard.press('Control+j');
  await expect(pane()).toBeVisible();
  await settled();
  await shot('narrow-light-en-chat');
});

test('a meeting asked for while Meet is off opens after Turn on, that meeting and no other', async () => {
  const first = voiceStarts({ title: 'Launch review' });
  say(first, 'call', 1000, 'We agreed to ship on Thursday.');
  voice.append('meeting.state', first, { state: 'done', at: 5000, endedAt: Date.now() });
  voice.append('status', null, { recording: null, dictating: false });
  const second = voiceStarts({ title: 'Budget check' });
  say(second, 'call', 1000, 'The budget holds.');
  await openMeetings();
  await expect(win.locator('.sidebar [data-mt-open]', { hasText: 'Launch review' })).toBeVisible();
  await expect(view().locator('h1')).toHaveText('Budget check');
  await win.keyboard.press('Control+1');

  await win.evaluate(() => window.mail.call('updateSettings', { hiddenModes: ['meeting'] }));
  await expect(win.locator('[data-mode="meeting"]')).toHaveCount(0);
  // As a meeting's chat in the chat panel asks for it (panel.js openChat).
  await win.evaluate(async (id) => (await import('./app.js')).ctx.openMeeting(id), first);
  await expect(win.locator('#toast')).toContainText("Meet is turned off, so Rukoo can't show this meeting.");
  await win.locator('#toast button').click();
  await expect(win.locator('[data-mode="meeting"]')).toHaveAttribute('aria-selected', 'true');
  await expect(view().locator('h1')).toHaveText('Launch review');
});
