'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

describe("Window chrome and email links", () => {
  const { titleBar, windowChrome, MailtoQueue } = require('../src/main/desktop');

  test('Mac windows reserve native traffic lights and do not request unsupported title overlays', () => {
    const bar = { color: '#000000', height: 40 };
    assert.deepEqual(windowChrome('darwin', bar), { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 13 } });
    for (const platform of ['win32', 'linux']) assert.equal(windowChrome(platform, bar).titleBarOverlay, bar);
  });

  test('the native window buttons are as tall as the title bar at every zoom, and stop above the compose window border', () => {
    const heights = (opts) => [80, 90, 100, 110, 125, 150, 175, 200].map((zoom) => titleBar(true, zoom, opts).height);
    assert.deepEqual(heights(), [32, 36, 40, 44, 50, 60, 70, 80]);
    assert.deepEqual(heights({ compose: true }), [31, 35, 39, 42, 48, 58, 68, 78]);
    for (const [zoom, compose] of [[80, true], [100, true], [150, true], [200, true], [125, true], [110, true]]) {
      const bar = titleBar(true, zoom, { compose });
      // The border is the bar's last CSS pixel: from 39 to 40 CSS px, times the zoom in screen pixels.
      assert.ok(bar.height <= (39 * zoom) / 100, `${zoom}%: the buttons end at or above the border`);
      assert.ok(bar.height > (38 * zoom) / 100, `${zoom}%: and less than a CSS pixel above it`);
    }
    assert.deepEqual(titleBar(true), { color: '#0f1013', symbolColor: '#e6e8ee', height: 40 });
    assert.deepEqual(titleBar(false), { color: '#eef0f3', symbolColor: '#1a1c22', height: 40 });
  });

  test('email URLs arriving before ready are queued once and later URLs open immediately', () => {
    const opened = [];
    const queue = new MailtoQueue((url) => opened.push(url));
    assert.equal(queue.accept('https://example.com'), false);
    assert.equal(queue.accept(null), false);
    assert.equal(queue.accept('mailto:first@example.com'), true);
    queue.accept('mailto:second@example.com?subject=Hello');
    assert.deepEqual(opened, []);
    queue.start();
    queue.start();
    queue.accept('mailto:third@example.com');
    assert.deepEqual(opened, ['mailto:first@example.com', 'mailto:second@example.com?subject=Hello', 'mailto:third@example.com']);
  });
});

describe("Tray and saved bounds", () => {
  const { EventEmitter } = require('events');
  const fs = require('fs');
  const path = require('path');
  const { tempDir } = require('./tmp');
  const i18n = require('../src/i18n');
  const { traySizes } = require('../src/main/tray');
  const { WindowState } = require('../src/main/windowstate');
  const { Engine } = require('../src/main/engine');

  test.beforeEach(() => i18n.setLanguage('en'));

  test('the macOS menu bar icon is 18 points with a 2x copy; the Windows and Linux icon stays 16 px times the scaling', () => {
    for (const scaleFactor of [1, 1.5, 2]) {
      assert.deepEqual(traySizes('darwin', scaleFactor), [{ scaleFactor: 1, size: 18 }, { scaleFactor: 2, size: 36 }]);
    }
    for (const platform of ['win32', 'linux']) {
      assert.deepEqual(traySizes(platform, 1), [{ scaleFactor: 1, size: 16 }]);
      assert.deepEqual(traySizes(platform, 1.25), [{ scaleFactor: 1, size: 20 }]);
      assert.deepEqual(traySizes(platform, 1.5), [{ scaleFactor: 1, size: 24 }]);
      assert.deepEqual(traySizes(platform, 2), [{ scaleFactor: 1, size: 32 }]);
    }
  });

  test('tray defaults suit the platform; both settings are saved and normalized', async () => {
    const dir = tempDir('rukoo-tray-');
    try {
      const engine = new Engine({ dataDir: dir }).init();
      assert.equal(engine.settings.closeToTray, process.platform === 'win32');
      assert.equal(engine.settings.minimizeToTray, false);
      engine.updateSettings({ closeToTray: false, minimizeToTray: true });
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
      assert.equal(saved.closeToTray, false);
      assert.equal(saved.minimizeToTray, true);
      const again = new Engine({ dataDir: dir }).init();
      assert.equal(again.settings.closeToTray, false);
      assert.equal(again.settings.minimizeToTray, true);
      // Invalid values fall back to the platform default.
      fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ closeToTray: 'no', minimizeToTray: 'yes' }));
      const edited = new Engine({ dataDir: dir }).init();
      assert.equal(edited.settings.closeToTray, process.platform === 'win32');
      assert.equal(edited.settings.minimizeToTray, false);
      await Promise.all([engine.close(), again.close(), edited.close()]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  class FakeWindow extends EventEmitter {
    constructor(bounds) {
      super();
      this.bounds = bounds;
      this.minimized = false;
    }
    isDestroyed() {
      return false;
    }
    isMinimized() {
      return this.minimized;
    }
    isMaximized() {
      return false;
    }
    getBounds() {
      return { ...this.bounds };
    }
  }

  test('the window bounds are saved when the window hides, not only when it closes', () => {
    const dir = tempDir('rukoo-tray-');
    const file = path.join(dir, 'window-state.json');
    try {
      const state = new WindowState(file);
      const win = new FakeWindow({ x: 100, y: 80, width: 1200, height: 800 });
      state.track('main', win);
      win.emit('hide');
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).main, { x: 100, y: 80, width: 1200, height: 800, maximized: false });
      // Minimized to the tray, a window reports no useful bounds: the ones saved before stay.
      win.bounds = { x: -32000, y: -32000, width: 160, height: 28 };
      win.minimized = true;
      win.emit('hide');
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).main, { x: 100, y: 80, width: 1200, height: 800, maximized: false });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Update channels", () => {
  const http = require('http');
  const { UpdateChecker, newest } = require('../src/main/updates');

  const release = (tag, extra = {}) => ({ tag_name: tag, name: tag, html_url: `https://github.com/MajesteitBart/rukoo/releases/tag/${tag}`, draft: false, prerelease: false, ...extra });

  test('the newest published release above this version is offered, and nothing else', () => {
    const list = [release('v2.0.0'), release('v2.2.0', { draft: true }), release('v2.1.0'), release('v2.1.0-rc.1', { prerelease: true }), release('v1.6.0')];
    assert.deepEqual(newest(list, '2.0.0'), { version: '2.1.0', name: 'v2.1.0', url: 'https://github.com/MajesteitBart/rukoo/releases/tag/v2.1.0', prerelease: false, feed: null });
    assert.equal(newest(list, '2.1.0'), null, 'a draft is never offered');
    assert.equal(newest([release('v3.0.0', { html_url: 'https://evil.example/download' })], '2.0.0'), null, 'only GitHub pages open');
    assert.equal(newest('not a list', '2.0.0'), null);
  });

  async function fakeGitHub(t, body, status = 200) {
    const seen = [];
    const server = http.createServer((req, res) => {
      seen.push(req.headers);
      res.writeHead(status, { 'content-type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    return { url: `http://127.0.0.1:${server.address().port}/releases`, seen };
  }

  test('a check finds a newer release and says so once', async (t) => {
    const gh = await fakeGitHub(t, [release('v2.1.0'), release('v2.0.0')]);
    const checker = new UpdateChecker({ current: '2.0.0', url: gh.url });
    const events = [];
    checker.on('changed', (s) => events.push(s));
    const state = await checker.check();
    assert.equal(state.available.version, '2.1.0');
    assert.ok(state.checkedAt);
    await checker.check();
    assert.equal(events.length, 1, 'the same release again is no news');
    assert.match(gh.seen[0]['user-agent'], /^Rukoo\/2\.0\.0$/);
  });

  const nightly = (tag) => release(tag, { prerelease: true });

  test('stable offers releases only; nightly also nightlies and release candidates', () => {
    const list = [release('v2.1.0'), nightly('v2.1.1-nightly.20261031.57'), nightly('v2.1.1-nightly.20261101.58'), nightly('v2.2.0-rc.1'), release('v2.3.0-rc.2')];
    assert.equal(newest(list, '2.1.0'), null, 'a stable install sees no pre-release, marked or not');
    assert.equal(newest(list, '2.1.0', { channel: 'nightly' }).version, '2.3.0-rc.2');
    assert.equal(newest(list.slice(0, 3), '2.1.0', { channel: 'nightly' }).version, '2.1.1-nightly.20261101.58', 'the newest nightly, by date and run');
    assert.equal(newest(list.slice(0, 3), '2.1.1-nightly.20261101.58', { channel: 'nightly' }), null);
    assert.equal(newest([...list.slice(0, 3), release('v2.1.1')], '2.1.1-nightly.20261101.58', { channel: 'nightly' }).version, '2.1.1', 'the release a nightly led up to');
    assert.equal(newest(list.slice(0, 3), '2.1.1-nightly.20261101.58', { channel: 'stable' }), null, 'back on stable, nothing older installs');
  });

  test("Rukoo Voice's releases (voice-v tags) are never offered as a Rukoo update, on either channel", () => {
    const voice = [release('voice-v9.9.9'), nightly('voice-v9.9.10-nightly.20261101.3'), release('voice-v0.1.0')];
    assert.equal(newest(voice, '2.1.2'), null);
    assert.equal(newest(voice, '2.1.2', { channel: 'nightly' }), null);
    assert.equal(newest([...voice, release('v2.2.0')], '2.1.2').version, '2.2.0', "Rukoo's own release still is");
    assert.equal(newest([release('voice-v3.0.0'), release('v2.2.0')], '2.1.2', { channel: 'nightly' }).version, '2.2.0');
  });
});

describe("Launch at login", () => {
  const path = require('path');
  const { LoginItem, loginTarget, memoryLogin, HIDDEN_FLAG, UNINSTALLER, APP_ID } = require('../src/main/loginitem');

  const WIN_EXE = 'C:\\Users\\Sanne\\AppData\\Local\\Programs\\rukoo-mail\\Rukoo Mail.exe';

  const ALL_USERS_EXE = 'C:\\Program Files\\Rukoo Mail\\Rukoo Mail.exe';

  const MAC_EXE = '/Applications/Rukoo Mail.app/Contents/MacOS/Rukoo Mail';

  const installedHere = (exe) => (file) => file === path.join(path.dirname(exe), UNINSTALLER);

  test('only an installed copy registers: never a run from source, a test profile, the portable app, an unpacked build or Linux', () => {
    const win = { platform: 'win32', packaged: true, execPath: WIN_EXE, exists: installedHere(WIN_EXE) };
    assert.deepEqual(loginTarget({ ...win, env: {} }), { exe: WIN_EXE }, 'the installer put its uninstaller beside it');
    assert.equal(loginTarget({ ...win, packaged: false, env: {} }), null, 'npm start runs Electron itself');
    assert.equal(loginTarget({ ...win, env: { SEM_DATA_DIR: 'C:\\tmp\\profile' } }), null, 'a development or test profile');
    assert.equal(loginTarget({ ...win, env: { SEM_HIDDEN: '1' } }), null, 'a test run');
    assert.equal(loginTarget({ ...win, env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Apps', PORTABLE_EXECUTABLE_FILE: 'D:\\Apps\\Rukoo.exe' } }), null, 'the portable app runs from a temporary copy');
    assert.equal(loginTarget({ ...win, env: {}, exists: () => false }), null, 'win-unpacked has no uninstaller');

    const mac = { platform: 'darwin', packaged: true, execPath: MAC_EXE, env: {} };
    assert.deepEqual(loginTarget({ ...mac, inApplications: () => true }), { exe: MAC_EXE });
    assert.equal(loginTarget({ ...mac, inApplications: () => false }), null, 'from the disk image or Downloads');
    assert.equal(
      loginTarget({
        ...mac,
        inApplications: () => {
          throw new Error('not a Mac');
        }
      }),
      null
    );
    assert.equal(loginTarget({ ...mac, packaged: false, inApplications: () => true }), null, 'a run from source');

    // Linux desktops start what their own startup settings hold; Rukoo writes nothing there.
    assert.equal(loginTarget({ platform: 'linux', packaged: true, execPath: '/opt/Rukoo Mail/rukoo-mail', env: { APPIMAGE: '/home/sanne/Rukoo.AppImage' }, exists: () => true }), null);
    assert.equal(loginTarget({ platform: 'freebsd', packaged: true, env: {} }), null);
  });

  for (const exe of [WIN_EXE, ALL_USERS_EXE]) {
    test(`Windows, ${exe}: on after Rukoo turns it on, off after Startup apps turns it off, on again from Rukoo`, () => {
      const system = memoryLogin({ platform: 'win32', execPath: exe });
      const item = new LoginItem({ platform: 'win32', target: { exe }, system });
      assert.deepEqual(item.status(), { available: true, on: false, approval: false, platform: 'win32' }, 'off by default');

      assert.equal(item.set(true).on, true);
      // The Run value Electron writes: the program quoted, then the flag.
      assert.equal(system.state.run[APP_ID], `"${exe}" ${HIDDEN_FLAG}`);
      assert.equal(system.get(item.options()).openAtLogin, true, 'the older openAtLogin check agrees');

      // Windows Settings > Apps > Startup turns it off: the Run value stays, StartupApproved says disabled.
      system.off();
      assert.equal(item.status().on, false);
      // Turning it on again here approves it again.
      assert.equal(item.set(true).on, true);
      assert.equal(system.state.approved[APP_ID], undefined);

      assert.equal(item.set(false).on, false);
      assert.deepEqual(system.state.run, {});
      assert.deepEqual(system.calls.at(-2), ['set', { openAtLogin: false, path: `"${exe}"`, args: [HIDDEN_FLAG], enabled: false }]);
    });
  }
});

describe("First-run setup", () => {
  const fs = require('fs');
  const path = require('path');

  const dataUrl = (source) => `data:text/javascript,${encodeURIComponent(source).replace(/'/g, '%27')}`;

  async function load() {
    const modes = dataUrl(fs.readFileSync(path.join(__dirname, '../src/renderer/modes.js'), 'utf8'));
    const source = fs.readFileSync(path.join(__dirname, '../src/renderer/setup-plan.js'), 'utf8').replace("'./modes.js'", `'${modes}'`);
    return import(dataUrl(source));
  }

  const choice = (on) => Object.fromEntries(['mail', 'calendar', 'meeting', 'chat', 'agent'].map((m) => [m, on.includes(m)]));

  test('the default choice sets up mail, calendar and an agent, and a new profile starts there', async () => {
    const plan = await load();
    assert.deepEqual(plan.DEFAULT_MODULES, choice(['mail', 'calendar', 'agent']));
    assert.deepEqual(plan.stepsOf({ modules: plan.DEFAULT_MODULES }), ['welcome', 'modules', 'mail', 'calendar', 'agent', 'ready']);
    assert.deepEqual(plan.stepsOf(), plan.stepsOf({ modules: plan.DEFAULT_MODULES }));
  });

  test('each module brings its own steps, and only those', async () => {
    const { stepsOf } = await load();
    assert.deepEqual(stepsOf({ modules: choice(['mail', 'calendar', 'meeting', 'chat', 'agent']) }), ['welcome', 'modules', 'mail', 'calendar', 'account', 'agent', 'voice', 'ready']);
    // Team chat alone needs no email account; it needs a Rukoo account.
    assert.deepEqual(stepsOf({ modules: choice(['chat']) }), ['welcome', 'modules', 'account', 'ready']);
    // Meetings run on a mail account like Calendar does (modes.js usable), so they bring the Email step without Mail.
    assert.deepEqual(stepsOf({ modules: choice(['meeting']) }), ['welcome', 'modules', 'mail', 'voice', 'ready']);
    assert.deepEqual(stepsOf({ modules: choice(['calendar']) }), ['welcome', 'modules', 'mail', 'calendar', 'ready']);
    assert.deepEqual(stepsOf({ modules: choice(['agent']) }), ['welcome', 'modules', 'agent', 'ready']);
    assert.deepEqual(stepsOf({ modules: choice([]) }), ['welcome', 'modules', 'ready']);
  });

  test('the tabs left out become settings.hiddenModes, and leaving out every tab hides none', async () => {
    const { hiddenFor, previewModes } = await load();
    assert.deepEqual(hiddenFor(choice(['mail', 'calendar', 'agent'])), ['meeting', 'chat']);
    assert.deepEqual(hiddenFor(choice(['mail', 'calendar', 'meeting', 'chat'])), []);
    assert.deepEqual(hiddenFor(choice(['chat', 'agent'])), ['mail', 'calendar', 'meeting']);
    // One mode always shows: with no tab chosen it is Mail, which the setting keeps on instead of turning all four on.
    assert.deepEqual(hiddenFor(choice(['agent'])), ['calendar', 'meeting', 'chat']);
    assert.deepEqual(hiddenFor(choice([])), ['calendar', 'meeting', 'chat']);
    assert.deepEqual(previewModes(choice(['mail', 'meeting', 'chat', 'agent'])), ['mail', 'meeting', 'chat']);
    // A server without team chat never shows its tab, so the preview leaves it out too.
    assert.deepEqual(previewModes(choice(['mail', 'chat']), false), ['mail']);
  });

  test('the Voice step\'s card follows each bridge state and never blocks on a missing Voice', async () => {
    const { voiceCard, canOpen } = await load();
    assert.equal(voiceCard(null), 'waiting');
    assert.equal(voiceCard({ status: 'absent', reason: 'missing' }), 'waiting');
    assert.equal(voiceCard({ status: 'connecting' }), 'connecting');
    assert.equal(voiceCard({ status: 'connected', voiceVersion: '0.2.0' }), 'connected');
    assert.equal(voiceCard({ status: 'incompatible', older: 'rukoo' }), 'update-rukoo');
    assert.equal(voiceCard({ status: 'incompatible', older: 'voice' }), 'update-voice');
    assert.equal(voiceCard({ status: 'incompatible', older: null }), 'update-voice');
    assert.equal(voiceCard({ status: 'insecure' }), 'insecure');
    assert.equal(canOpen({ hasMail: true }), true);
    assert.equal(canOpen({ chatOnly: true }), true);
    assert.equal(canOpen({}), false);
  });
});
