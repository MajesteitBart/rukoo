'use strict';
const { test, expect, launchElectron, closeApp, firstWindow, chooseDemo } = require('./helpers');

test('all eight settings sections open and the selected theme takes effect', async ({ desktop: { win } }) => {
  await win.click('[data-action="settings"]');
  const sections = ['general', 'accounts', 'mail', 'calendar', 'meetings', 'agents', 'notifications', 'about'];
  const tabs = win.locator('.settings [data-section]');
  expect(await tabs.evaluateAll(items => items.map(item => item.dataset.section))).toEqual(sections);
  for (const id of sections) {
    const tab = win.locator('[data-section="' + id + '"]');
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(win.locator('[data-pane="' + id + '"]')).toBeVisible();
  }
  await win.click('[data-section="general"]');
  for (const theme of ['Light', 'Dark']) {
    await win.click('[data-a="theme"]');
    await win.locator('.radio-row', { hasText: theme }).click();
    await expect.poll(() => win.locator('html').evaluate(el => el.classList.contains('light'))).toBe(theme === 'Light');
  }
});

test.describe("First run", () => {
  const path = require('path');
  const { startAccountServer } = require('../fixtures/account-server');
  const { startVoiceServer } = require('../fixtures/voice-server');
  let app;
  let win;
  let dataDir;
  let server;
  let voice;

  async function launch(accountServer = server.url) {
    app = await launchElectron(dataDir, {
      keyring: true,
      env: { SEM_ONBOARDING: '1', RUKOO_ACCOUNT_SERVER: accountServer, RUKOO_VOICE_BRIDGE: undefined }
    });
    win = await app.firstWindow();
    await app.evaluate(({ BrowserWindow, shell }) => {
      BrowserWindow.getAllWindows()[0].setSize(1300, 900);
      // Downloads and guides would open in the browser; here they are only noted.
      global.__opened = [];
      shell.openExternal = async (url) => global.__opened.push(url);
    });
    await expect(wizard()).toBeVisible({ timeout: 15000 });
  }

  test.beforeEach(async ({ profile }) => {
    server = await startAccountServer();
    dataDir = profile;
    // Voice's discovery file goes here once a test starts the fake Voice; until then Voice isn't running.
    voice = await startVoiceServer({ file: path.join(dataDir, 'voice-bridge.json') });
  });

  test.afterEach(async () => {
    await closeApp(app);
    await voice.close();
    await server.close();
  });
  const wizard = () => win.locator('.page.setup.wizard');

  const h1 = () => wizard().locator('.wz-content h1');
  const rail = () => wizard().locator('.wz-rail .wz-step-label');

  const primary = () => wizard().locator('.wz-foot .btn.primary');
  const card = (id) => wizard().locator(`[data-wz="module"][data-v="${id}"]`);

  const call = (method, ...args) => win.evaluate(([m, a]) => window.mail.call(m, ...a), [method, args]);

  test('meetings alone, Install later and no mail account still end in an open Rukoo', async () => {
    test.setTimeout(90000);
    await launch();
    await wizard().locator('.wz-welcome [data-wz="next"]').click();
    for (const id of ['mail', 'calendar', 'agent']) await card(id).click();
    await card('meeting').click();
    // Meet runs on a mail account, so the Email step stays, without the inbox choice and with the Mail tab hidden.
    await expect(rail()).toHaveText(['Welcome', "What you'll use", 'Email', 'Rukoo Voice', 'Ready']);
    await primary().click();
    await expect(h1()).toHaveText('Connect your email');
    await expect(wizard().locator('.wz-lead')).toHaveText('Calendar and meetings run on an email account. Pick where yours lives; the Mail tab stays hidden.');
    await expect(wizard().locator('[data-wz="inbox"]')).toHaveCount(0);
    await wizard().locator('[data-wz="skip"]').click();

    await expect(h1()).toHaveText('Install Rukoo Voice');
    if (process.platform === 'linux') {
      // Voice doesn't run on Linux yet: the step says so and goes on; there is nothing to install later.
      await expect(wizard().locator('.wz-linux')).toContainText('Rukoo Voice records on Windows and on Apple silicon Macs for now.');
      await expect(wizard().locator('[data-wz="later"]')).toHaveCount(0);
      await primary().click();
    } else {
      await wizard().locator('[data-wz="later"]').click();
    }

    await expect(h1()).toHaveText("You're ready");
    await expect(wizard().locator('.wz-recap .mtset-pill')).toHaveText(process.platform === 'linux' ? 'Not available on Linux yet' : 'Install later');
    // No mail account: Rukoo can't open on its own yet, so the step offers sample data and the Email step.
    await expect(wizard().locator('.wz-ready-note')).toContainText('Rukoo opens with an email account or team chat.');
    await expect(wizard().locator('[data-wz="finish"]')).toHaveText('Open with sample data');
    await wizard().locator('[data-wz="connect-email"]').click();
    await expect(h1()).toHaveText('Connect your email');
    await expect(wizard().locator('.wz-lead')).toHaveText('Pick where your mail lives. You sign in on the next screen.');
    await expect.poll(() => call('state').then((s) => s.settings.hiddenModes)).toEqual(['calendar', 'chat']);
    await wizard().locator('.wz-rail [data-v="ready"]').click();
    await expect(h1()).toHaveText("You're ready");
    await wizard().locator('[data-wz="finish"]').click();
    await expect(win.locator('.page.setup')).toHaveCount(0, { timeout: 15000 });
    await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
    expect(await app.evaluate(() => global.__semEngine.accounts.map((a) => a.type))).toEqual(['demo']);
  });
});

test.describe("Appearance and language", () => {
  const { tempDir, removeDir } = require('../tmp');
  let app;
  let win;
  let profile;

  async function launch() {
    app = await launchElectron(profile);
    win = await firstWindow(app, [1500, 950]);
  }

  test.beforeEach(async () => {
    profile = tempDir('rukoo-i18n-e2e-');
    await launch();
    await expect(win.locator('.provider-grid')).toBeVisible();
  });

  test.afterEach(async () => {
    await closeApp(app);
    removeDir(profile);
  });

  async function demo() {
    await win.click('[data-s="demo"]');
    await expect(win.locator('.list-title h1')).toHaveText('Inbox');
  }

  async function language(name) {
    await win.click('[data-action="settings"]');
    await win.click('[data-a="language"]');
    await win.getByRole('radio', { name, exact: true }).click();
    await expect(win.locator('.page.settings h1')).toHaveText(name === 'Nederlands' ? 'Instellingen' : 'Settings');
    await win.click('.page.settings [data-a="back"]');
  }

  test('mailbox, reader, menus, folder visibility, and persisted settings switch languages', async () => {
    await demo();
    await expect(win.locator('.group-head').first()).toContainText('Today');
    await expect(win.locator('.to-summary')).toHaveText('to me');
    const subject = await win.locator('.reader-subject').textContent();
    await language('Nederlands');
    await expect(win.locator('.list-title h1')).toHaveText('Postvak IN');
    await expect(win.locator('.to-summary')).toHaveText('aan mij');
    await expect(win.locator('.reader-subject')).toHaveText(subject);
    await win.click('[data-action="settings"]');
    await win.click('[data-section="mail"]');
    await win.click('[data-a="folders"]');
    await expect(win.locator('.page.settings')).toContainText('Opgeslagen e-mails');
    await win.click('.page.settings [data-a="back"]');
    await win.click('.page.settings [data-a="back"]');
    await win.reload();
    await expect(win.locator('.list-title h1')).toHaveText('Postvak IN');
    await language('English');
    await expect(win.locator('.list-title h1')).toHaveText('Inbox');
    await expect(win.locator('.sidebar')).toHaveAttribute('aria-label', 'Folders');
    await win.click('[data-action="settings"]');
    await win.click('[data-section="mail"]');
    await win.click('[data-a="folders"]');
    await expect(win.locator('.page.settings')).toContainText('Saved emails');
  });
});

test.describe("Visible modes", () => {
  const fs = require('fs');
  const path = require('path');
  let app;
  let win;
  let dataDir;

  async function launch(extra = {}) {
    app = await launchElectron(dataDir, { env: extra });
    win = await app.firstWindow();
    win.on('dialog', () => {});
    await app.evaluate(({ BrowserWindow, Notification }) => {
      BrowserWindow.getAllWindows()[0].setSize(1500, 950);
      // In the background, where new mail gets a desktop notification.
      BrowserWindow.getAllWindows()[0].isFocused = () => false;
      global.__shown = [];
      global.__closed = 0;
      Notification.prototype.show = function () {
        global.__shown.push(this);
      };
      Notification.prototype.close = function () {
        global.__closed += 1;
      };
    });
    await win.evaluate(() => {
      window.__badges = [];
      window.__newMail = [];
      window.__opened = [];
      window.mail.on(({ type, payload }) => {
        if (type === 'badge') window.__badges.push(payload);
        if (type === 'new-mail') window.__newMail.push(payload);
        if (type === 'open-message') window.__opened.push(payload);
      });
    });
  }

  async function start(settings = {}, extra = {}) {
    fs.mkdirSync(path.join(dataDir, 'data'), { recursive: true });
    // The tray, so its count and menu can be checked.
    fs.writeFileSync(path.join(dataDir, 'data', 'settings.json'), JSON.stringify({ closeToTray: true, ...settings }));
    await launch(extra);
    await chooseDemo(win);
  }

  test.beforeEach(({ profile }) => {
    dataDir = profile;
  });

  test.afterEach(async () => {
    await closeApp(app);
  });
  const shell = () => win.locator('#app .shell');

  const settingsPage = () => win.locator('.page.settings');
  const modeSwitch = (mode) => settingsPage().locator(`[data-a="mode:${mode}"]`);

  async function closeSettings() {
    while (await settingsPage().count()) await win.keyboard.press('Escape');
    await expect(settingsPage()).toHaveCount(0);
  }

  async function openTabsSettings() {
    await win.click('[data-action="settings"]');
    await settingsPage().locator('[data-a="tabs"]').click();
    await expect(modeSwitch('mail')).toBeVisible();
  }

  test('the last tab that shows stays on; a restart keeps the choice and starts in a mode that shows', async () => {
    await start();
    await openTabsSettings();
    await modeSwitch('mail').click();
    await expect(modeSwitch('mail').locator('.switch')).not.toHaveClass(/\bon\b/);
    await modeSwitch('calendar').click();
    await expect(modeSwitch('calendar').locator('.switch')).not.toHaveClass(/\bon\b/);
    // Meet is the only one left: its switch can't go off.
    await expect(modeSwitch('meeting')).toBeDisabled();
    await expect(modeSwitch('meeting')).toContainText('The only tab that shows');
    await modeSwitch('meeting').click({ force: true });
    await expect(modeSwitch('meeting').locator('.switch')).toHaveClass(/\bon\b/);
    expect(await app.evaluate(() => global.__semEngine.settings.hiddenModes)).toEqual(['mail', 'calendar']);
    await closeSettings();
    // One mode: no tabs at all, and the window is in it.
    await expect(win.locator('.titlebar-modes .mode-tabs')).toHaveCount(0);
    await expect(shell()).toHaveClass(/meeting-mode/);

    // The window was in Mail when it last closed; after the restart it starts in Meet.
    await win.evaluate(() => {
      const prefs = JSON.parse(localStorage.getItem('rukoo.layout') || '{}');
      localStorage.setItem('rukoo.layout', JSON.stringify({ ...prefs, mode: 'mail' }));
    });
    await closeApp(app);
    await launch();
    await expect(shell()).toHaveClass(/meeting-mode/, { timeout: 15000 });
    await expect(win.locator('.titlebar-modes .mode-tabs')).toHaveCount(0);
    await expect(win.locator('.list-scroll')).toBeHidden();

    // Calendar back on: two tabs again, in their order.
    await openTabsSettings();
    await expect(modeSwitch('meeting')).toBeDisabled();
    await modeSwitch('calendar').click();
    await expect(modeSwitch('meeting')).toBeEnabled();
    await closeSettings();
    await expect(win.locator('.titlebar-modes [role="tab"]')).toHaveText(['Calendar', 'Meet']);
    await win.keyboard.press('Control+2');
    await expect(shell()).toHaveClass(/calendar-mode/);
  });
});

test.describe("Tray and email links", () => {
  const fs = require('fs');
  const path = require('path');

  const LINK =
    'mailto:anna@example.com,%22Doe%2C%20Jane%22%20%3Cjane@example.com%3E?cc=joris@example.com&bcc=sanne@example.com&subject=1+1%3D2&body=First%20line%0D%0ASecond%20line';
  let app;
  let dataDir;

  async function launch(args = [], settings = {}) {
    fs.mkdirSync(path.join(dataDir, 'data'), { recursive: true });
    const file = path.join(dataDir, 'data', 'settings.json');
    const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    fs.writeFileSync(file, JSON.stringify({ ...current, ...settings }));
    app = await launchElectron(dataDir, { args });
    const win = await firstWindow(app, [1500, 950]);
    return win;
  }

  async function quit() {
    await closeApp(app);
    app = null;
  }

  async function withDemo() {
    const win = await launch();
    await chooseDemo(win);
    return win;
  }

  async function composeWindow() {
    let page = null;
    await expect.poll(() => (page = app.windows().find((p) => p.url().endsWith('compose.html')) || null)).not.toBeNull();
    page.on('dialog', () => {});
    return page;
  }

  async function expectFilled(compose) {
    await compose.waitForSelector('.compose .editor');
    await expect(compose.locator('[data-rfield="to"] .recipient')).toHaveText(['anna@example.com', 'Doe, Jane']);
    await expect(compose.locator('[data-rfield="cc"] .recipient')).toHaveText(['joris@example.com']);
    await expect(compose.locator('[data-rfield="bcc"] .recipient')).toHaveText(['sanne@example.com']);
    await expect(compose.locator('[data-field="subject"]')).toHaveValue('1+1=2');
    expect(await compose.locator('.editor').evaluate((e) => e.innerText.trim())).toBe('First line\nSecond line');
  }

  const mainVisible = () =>
    app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('index.html'));
      return Boolean(w && w.isVisible());
    });
  const startAgain = (args) => app.evaluate(({ app }, args) => app.emit('second-instance', {}, args, process.cwd()), args);

  test.beforeEach(({ profile }) => {
    dataDir = profile;
  });

  test.afterEach(async () => {
    await quit();
  });

  test('a link for a running Rukoo opens only its compose window, and a main window in the tray stays there', async () => {
    await withDemo();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    await startAgain(['Rukoo Mail.exe', '--', LINK]);
    await expectFilled(await composeWindow());
    expect(await mainVisible()).toBe(false);
    // Started again without a link, Rukoo shows its main window as before.
    await startAgain(['Rukoo Mail.exe']);
    await expect.poll(mainVisible).toBe(true);
  });
});

test.describe("Open at login", () => {
  const fs = require('fs');
  const path = require('path');
  const LINUX = process.platform === 'linux';

  const SHAPES = LINUX ? ['win32', 'darwin'] : [process.platform];
  const WIN_EXE = 'C:\\Program Files\\Rukoo Mail\\Rukoo Mail.exe';
  let app;
  let win;
  let dataDir;
  let running;

  async function launch({ shape, args = [], env: more = {}, early = null } = {}) {
    app = await launchElectron(dataDir, { args, env: { ...more, ...(shape ? { SEM_LOGIN_ITEM: shape } : {}) } });
    running = true;
    app.process().once('exit', () => (running = false));
    if (early) await early();
    win = await app.firstWindow();
  }

  function writeSettings(settings) {
    fs.mkdirSync(path.join(dataDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'data', 'settings.json'), JSON.stringify({ language: 'en', ...settings }));
  }

  async function demoProfile({ shape, open = true, settings = {}, env = {} } = {}) {
    writeSettings(settings);
    await launch({ shape, env });
    await chooseDemo(win);
    if (!open) await closeApp(app);
  }

  test.beforeEach(({ profile }) => {
    dataDir = profile;
  });

  test.afterEach(async () => {
    if (running) await closeApp(app);
  });
  const system = () => app.evaluate(() => global.__semLoginItem.system.state);

  const turnOffInSystem = () => app.evaluate(() => global.__semLoginItem.system.off());
  const row = () => win.locator('.settings [data-a="open-at-login"]');

  const isOn = () => expect(row().locator('.switch')).toHaveClass(/\bon\b/);
  const isOff = () => expect(row().locator('.switch')).not.toHaveClass(/\bon\b/);

  for (const shape of SHAPES) {
    const MAC = shape === 'darwin';

    test.describe(MAC ? 'a Mac login item' : 'a Windows login item', () => {
    test('the switch turns the login item on and off, starts off, and shows what the system has', async () => {
      await demoProfile({ shape });
      await win.click('[data-action="settings"]');
      await expect(row()).toContainText(MAC ? 'Open at login' : 'Open when you sign in');
      await expect(row()).toContainText('new mail and team chat notify you without opening Rukoo first');
      await isOff();

      await row().click();
      await isOn();
      await expect(row()).toBeFocused();
      if (MAC) {
        // The Mac registers the app bundle itself, without a path or arguments.
        expect((await system()).status).toBe('enabled');
        const sets = await app.evaluate(() => global.__semLoginItem.system.calls.filter(([c]) => c === 'set').map(([, s]) => s));
        expect(sets).toEqual([{ openAtLogin: true }]);
      } else {
        // The installed program, quoted for its spaces, started hidden.
        expect((await system()).run).toEqual({ 'nl.bvdm.rukoo-mail': `"${WIN_EXE}" --start-hidden` });
      }

      // Turned off in the system's own settings: coming back to Rukoo shows it.
      await turnOffInSystem();
      await win.evaluate(() => window.dispatchEvent(new Event('focus')));
      if (MAC) {
        // Still registered, waiting for approval: on, with the way out.
        await expect(row()).toContainText('or turn this off to cancel');
        await isOn();
        await row().click();
        await isOff();
        await expect(row()).not.toContainText('Login Items');
        expect((await system()).status).toBe('not-registered');
      } else {
        await isOff();
        // On again here approves it again, and off removes it.
        await row().click();
        await isOn();
        expect((await system()).approved).toEqual({});
        await row().click();
        await isOff();
        expect((await system()).run).toEqual({});
      }
    });
    });
  }
});
