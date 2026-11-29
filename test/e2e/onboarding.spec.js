// The first-run setup wizard (RUK-314) in the real app with a throwaway profile: the modules decide the steps and the
// tabs (settings.hiddenModes), a mail account is added through the provider's own form, the agent and its permission
// level are saved, Rukoo Voice's card follows the fake Voice from waiting to needs-an-update to connected without a
// restart, and every way out ends in an open Rukoo: Open Rukoo, sample data, Install later and the Rukoo account.
// The mail server is a stand-in that accepts any sign-in. The account server is the in-memory one, which has no team
// chat; the Team chat case runs against the real server from server/ (test/fixtures/real-server.js).
const { test, expect, _electron: electron } = require('@playwright/test');
const path = require('path');
const { tempDir, removeDir } = require('../tmp');
const { closeApp } = require('./close');
const { startAccountServer } = require('../fixtures/account-server');
const { startVoiceServer } = require('../fixtures/voice-server');
const { startRealServer, realServerAvailable } = require('../fixtures/real-server');

const ROOT = path.join(__dirname, '..', '..');
const PASSWORD = 'a long enough password';

let app;
let win;
let dataDir;
let server;
let voice;

async function launch(accountServer = server.url) {
  const env = { ...process.env, SEM_DATA_DIR: dataDir, SEM_HIDDEN: '1', SEM_ONBOARDING: '1', RUKOO_ACCOUNT_SERVER: accountServer };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.RUKOO_VOICE_BRIDGE;
  // Adding an account stores its password with safeStorage, which needs the real keyring on Linux (see the IMAP tests).
  const entry = process.platform === 'linux' ? path.join(__dirname, '..', 'fixtures', 'linux-keyring-app.js') : '.';
  app = await electron.launch({ args: [entry], cwd: ROOT, env });
  win = await app.firstWindow();
  await app.evaluate(({ BrowserWindow, shell }) => {
    BrowserWindow.getAllWindows()[0].setSize(1300, 900);
    // Downloads and guides would open in the browser; here they are only noted.
    global.__opened = [];
    shell.openExternal = async (url) => global.__opened.push(url);
  });
  await expect(wizard()).toBeVisible({ timeout: 15000 });
}

test.beforeEach(async () => {
  server = await startAccountServer();
  dataDir = tempDir('rukoo-onboarding-e2e-');
  // Voice's discovery file goes here once a test starts the fake Voice; until then Voice isn't running.
  voice = await startVoiceServer({ file: path.join(dataDir, 'voice-bridge.json') });
});

test.afterEach(async () => {
  await closeApp(app);
  await voice.close();
  removeDir(dataDir);
  await server.close();
});

const wizard = () => win.locator('.page.setup.wizard');
const h1 = () => wizard().locator('.wz-content h1');
const rail = () => wizard().locator('.wz-rail .wz-step-label');
const primary = () => wizard().locator('.wz-foot .btn.primary');
const card = (id) => wizard().locator(`[data-wz="module"][data-v="${id}"]`);
const choice = (key, value) => wizard().locator(`[data-wz="${key}"][data-v="${value}"]`);
const call = (method, ...args) => win.evaluate(([m, a]) => window.mail.call(m, ...a), [method, args]);
const opened = () => app.evaluate(() => global.__opened);

// Mail servers that accept the sign-in and have no mail.
const stubMail = () =>
  app.evaluate(() => {
    const engine = global.__semEngine;
    const session = engine.session.bind(engine);
    engine.session = (acc) => {
      if (acc.type !== 'imap') return session(acc);
      if (!engine.sessions.has(acc.id)) engine.sessions.set(acc.id, { verify: async () => {}, listFolders: async () => [], close: async () => {} });
      return engine.sessions.get(acc.id);
    };
  });

test('the steps follow the modules, the tabs are saved, mail connects, Voice connects live and Rukoo opens', async () => {
  test.setTimeout(150000);
  await launch();
  await stubMail();
  await expect(h1()).toHaveText('Welcome to Rukoo');
  await expect(rail()).toHaveText(['Welcome', "What you'll use", 'Email', 'Calendar', 'Agent', 'Ready']);

  // Language and theme apply at once, before anything else.
  await choice('language', 'nl').click();
  await expect(h1()).toHaveText('Welkom bij Rukoo');
  await expect(win.locator('html')).toHaveAttribute('lang', 'nl');
  await choice('language', 'en').click();
  await expect(h1()).toHaveText('Welcome to Rukoo');
  await choice('theme', 'light').click();
  await expect(win.locator('html')).toHaveClass(/light/);
  await expect.poll(() => call('state').then((s) => s.settings.theme)).toBe('light');
  await choice('theme', 'dark').click();
  await expect(win.locator('html')).not.toHaveClass(/light/);

  // What you'll use: the cards change the title bar preview and the steps together.
  await wizard().locator('.wz-welcome [data-wz="next"]').click();
  await expect(h1()).toHaveText('What will you use Rukoo for?');
  for (const id of ['mail', 'calendar', 'agent']) await expect(card(id)).toHaveAttribute('aria-checked', 'true');
  for (const id of ['meeting', 'chat']) await expect(card(id)).toHaveAttribute('aria-checked', 'false');
  const tabs = wizard().locator('.wz-preview .wz-tab');
  await expect(tabs).toHaveText(['Mail', 'Calendar']);
  await card('meeting').click();
  await expect(tabs).toHaveText(['Mail', 'Calendar', 'Meet']);
  await expect(rail()).toHaveText(['Welcome', "What you'll use", 'Email', 'Calendar', 'Agent', 'Rukoo Voice', 'Ready']);
  // The in-memory account server has no team chat: the card says so and can't be picked.
  await expect(card('chat')).toBeDisabled();
  await expect(card('chat')).toContainText('Not on your Rukoo server');
  // With nothing chosen, Continue waits and the line under the preview says why.
  for (const id of ['mail', 'calendar', 'meeting', 'agent']) await card(id).click();
  await expect(primary()).toBeDisabled();
  await expect(wizard().locator('.wz-hint')).toHaveText('Pick at least one to continue.');
  for (const id of ['mail', 'calendar', 'meeting', 'agent']) await card(id).click();
  await primary().click();
  // The choice is Settings > General > Tabs: Team chat stays hidden.
  await expect.poll(() => call('state').then((s) => s.settings.hiddenModes)).toEqual(['chat']);

  // Email: six plain providers, then the provider's own form with the address carried over.
  await expect(h1()).toHaveText('Connect your email');
  await expect(wizard().locator('.wz-prov')).toHaveText(['Google', 'Microsoft 365', 'Outlook.com', 'Yahoo', 'Exchange', 'Other server']);
  await expect(wizard().locator('.wz-content')).not.toContainText(/OAuth|client/i);
  await primary().click();
  await expect(wizard().locator('.wz-error')).toHaveText('Pick where your mail lives, or skip this step.');
  await choice('provider', 'other').click();
  await expect(wizard().locator('.wz-hint')).toHaveText('Rukoo fills in the servers from your address. You can check them under Manual setup.');
  await wizard().locator('[name="wzEmail"]').fill('me@example.com');
  await expect(choice('inbox', 'categories')).toHaveAttribute('aria-checked', 'true');
  await expect(choice('sorting', 'rules')).toHaveAttribute('aria-checked', 'true');
  // Jev needs a TypeSafe key before the step goes on.
  await choice('sorting', 'jev').click();
  await primary().click();
  await expect(wizard().locator('.wz-error')).toHaveText('Enter your TypeSafe key, or choose Rules only.');
  await choice('sorting', 'rules').click();
  await primary().click();
  await expect(h1()).toHaveText('Connect your mail server');
  const form = wizard().locator('form#wz-form');
  await expect(form.locator('[name=email]')).toHaveValue('me@example.com');
  await expect(form.locator('[name=password]')).toBeFocused();
  await expect(primary()).toHaveText('Sign in');
  await form.locator('[name=password]').fill('secret');
  await primary().click();
  await expect(h1()).toHaveText('Calendar and booking', { timeout: 15000 });
  expect(await app.evaluate(() => global.__semEngine.accounts.map((a) => a.email))).toEqual(['me@example.com']);
  // The wizard stays over the window: its Email step shows the account now.
  await wizard().locator('.wz-rail [data-v="mail"]').click();
  await expect(wizard().locator('.wz-added')).toContainText('Connected: me@example.com');
  await primary().click();

  // Calendar: a password account brings no calendar by itself, so CalDAV needs its server's address.
  await expect(choice('calSource', 'account')).toContainText('This email account brings no calendar by itself.');
  await expect(choice('calSource', 'caldav')).toBeEnabled();
  await choice('calSource', 'caldav').click();
  await expect(wizard().locator('[name="wzCaldav"]')).toBeFocused();
  await primary().click();
  await expect(wizard().locator('.wz-error')).toHaveText("Enter the calendar server's address, or choose From your email account.");
  await choice('calSource', 'account').click();
  // A booking page brings the Rukoo account step; calendar only takes it away again.
  await choice('booking', 'on').click();
  await expect(rail()).toHaveText(['Welcome', "What you'll use", 'Email', 'Calendar', 'Rukoo account', 'Agent', 'Rukoo Voice', 'Ready']);
  await choice('booking', 'off').click();
  await expect(rail()).toHaveText(['Welcome', "What you'll use", 'Email', 'Calendar', 'Agent', 'Rukoo Voice', 'Ready']);
  await primary().click();

  // Agent: Claude Code and Codex say whether this computer has them; the choice and its level are saved.
  await expect(h1()).toHaveText('Connect your agent');
  await expect(choice('agent', 'claude').locator('.mtset-pill')).toHaveText(/^(Found|Not found)$/, { timeout: 15000 });
  await choice('agent', 'codex').click();
  await choice('autonomy', 'auto').click();
  await primary().click();
  await expect(h1()).toHaveText('Install Rukoo Voice');
  const agents = await call('agentConfig');
  expect([agents.defaultAgent, agents.permission]).toEqual(['codex', 'auto']);

  // Rukoo Voice: the Windows instructions and download, and a card that waits for Voice.
  await choice('os', 'windows').click();
  await expect(wizard().locator('.wz-steps li')).toHaveCount(3);
  await expect(wizard().locator('.wz-steps')).toContainText('Run anyway');
  await wizard().locator('.wz-dl .btn').click();
  await wizard().locator('.wz-dl .link-btn').click();
  expect((await opened()).slice(-2)).toEqual(['https://rukoo.io/download/voice-installer', 'https://rukoo.io/download/voice-portable']);
  await choice('os', 'mac').click();
  await expect(wizard().locator('.wz-steps li')).toHaveCount(4);
  await expect(wizard().locator('.wz-steps')).toContainText('Open Anyway');
  await choice('os', 'windows').click();
  const conn = wizard().locator('.wz-conn');
  await expect(conn).toHaveAttribute('data-voice', 'waiting');
  await expect(conn).toContainText('Waiting for Rukoo Voice');
  await expect(wizard().locator('[data-wz="later"]')).toHaveText('Install later');
  // A Voice newer than this Rukoo: the card says which side needs the update, without a restart.
  voice.writeDiscovery({ protocol: 3, minProtocol: 3 });
  await expect(conn).toHaveAttribute('data-voice', 'update-rukoo', { timeout: 20000 });
  await expect(conn).toContainText('Rukoo needs an update');
  await expect(conn.locator('[data-wz="check-updates"]')).toBeVisible();
  // A Voice that fits: connected, the install steps fold away and the privacy switches show inline.
  voice.writeDiscovery();
  await expect(conn).toHaveAttribute('data-voice', 'connected', { timeout: 20000 });
  await expect(conn.locator('.mtset-pill')).toHaveText('Connected, version 0.1.0');
  await expect(wizard().locator('.wz-steps')).toHaveCount(0);
  await expect(wizard().locator('[data-wz="later"]')).toHaveCount(0);
  const agentsRead = conn.locator('[data-wz="agents-read"]');
  await expect(agentsRead).toHaveAttribute('aria-checked', 'true');
  await agentsRead.click();
  await expect.poll(() => call('state').then((s) => s.settings.meetingAgentsCanRead)).toBe(false);
  await expect(conn.locator('[data-wz="hide"]')).toHaveCount(['win32', 'darwin'].includes(process.platform) ? 1 : 0);
  await primary().click();

  // Ready: the recap, then Open Rukoo sets up the categories and opens the window with the tabs chosen.
  await expect(h1()).toHaveText("You're ready");
  const recap = wizard().locator('.wz-recap');
  await expect(recap.locator('.row .title')).toHaveText(['Tabs', 'Email', 'Calendar', 'Agent', 'Rukoo Voice']);
  await expect(recap).toContainText('me@example.com');
  await expect(recap).toContainText('Inbox categories, rules only');
  await expect(recap).toContainText('Codex');
  await expect(recap).toContainText('Asks before sending or deleting.');
  await expect(recap.locator('.mtset-pill')).toHaveText('Connected, version 0.1.0');
  await expect(recap).toContainText('No calendar server yet');
  // A choice made afterwards that brings a step: the rail doesn't jump over that step to Ready.
  await wizard().locator('.wz-rail [data-v="calendar"]').click();
  await choice('booking', 'on').click();
  await expect(wizard().locator('.wz-rail [data-v="account"]')).toBeDisabled();
  await expect(wizard().locator('.wz-rail [data-v="ready"]')).toBeDisabled();
  await choice('booking', 'off').click();
  await expect(wizard().locator('.wz-rail [data-v="ready"]')).toBeEnabled();
  // Skipping the Agent step on a second visit keeps what the first one saved, and Ready says so.
  await wizard().locator('.wz-rail [data-v="agent"]').click();
  await choice('agent', 'claude').click();
  await wizard().locator('[data-wz="skip"]').click();
  expect((await call('agentConfig')).defaultAgent).toBe('codex');
  await wizard().locator('.wz-rail [data-v="ready"]').click();
  await expect(h1()).toHaveText("You're ready");
  await expect(recap).toContainText('Codex');
  expect(await call('categoriesState').then((s) => s.enabled)).toBe(false);
  await wizard().locator('[data-wz="finish"]').click();
  await expect(win.locator('.page.setup')).toHaveCount(0, { timeout: 15000 });
  await expect.poll(() => call('categoriesState').then((s) => s.enabled)).toBe(true);
  await expect(win.locator('.titlebar-modes [role="tab"] .mode-label')).toHaveText(['Mail', 'Calendar', 'Meet']);
  // The 2.1 guide doesn't ask again for what the wizard set up.
  expect(await call('state').then((s) => s.settings.whatsNewSeen)).toBe('2.1.0');
});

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

test('"I have a Rukoo account" makes or signs in to an account in the wizard, and sample data opens Rukoo at once', async () => {
  test.setTimeout(90000);
  await launch();
  await wizard().locator('[data-wz="have-account"]').click();
  await expect(h1()).toHaveText('Your Rukoo account');
  await expect(choice('account', 'signin')).toHaveAttribute('aria-checked', 'true');
  // The privacy note names what is end-to-end encrypted before anything is asked.
  await expect(wizard().locator('.wz-privacy')).toContainText('End-to-end encrypted. Rukoo encrypts your account data on this device');
  await expect(wizard().locator('.wz-privacy')).not.toContainText('Team chat works differently');
  await expect(primary()).toHaveText('Sign in');
  await choice('account', 'create').click();
  await expect(primary()).toHaveText('Create account');
  const form = wizard().locator('form#wz-form');
  await expect(form.locator('[name=email]')).toBeFocused();
  await form.locator('[name=email]').fill('new@example.com');
  await form.locator('[name=password]').fill(PASSWORD);
  await form.locator('[name=repeat]').fill(PASSWORD);
  await primary().click();
  await expect(form.locator('[data-error]')).toHaveText('Tick the box to confirm.');
  await form.locator('[name=understand]').check();
  await primary().click();
  // The recovery key shows once; after it the wizard goes on.
  const key = win.locator('.scrim [data-recovery-key]');
  await expect(key).toBeVisible({ timeout: 15000 });
  await win.locator('.scrim .buttons button', { hasText: 'I saved it' }).click();
  await expect(h1()).toHaveText('Connect your agent');
  expect(await call('accountStatus').then((s) => [s.signedIn, s.email])).toEqual([true, 'new@example.com']);
  await wizard().locator('.wz-rail [data-v="account"]').click();
  await expect(wizard().locator('.wz-content')).toContainText('Signed in as new@example.com');

  // Back on Welcome, sample data skips the rest: the demo account, and Rukoo opens.
  await wizard().locator('.wz-rail [data-v="welcome"]').click();
  await wizard().locator('[data-s="demo"]').click();
  await expect(win.locator('.page.setup')).toHaveCount(0, { timeout: 15000 });
  await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
});

test('Team chat brings the account step, says the host can read it, and a bad invitation link says what to do', async () => {
  test.setTimeout(120000);
  // As the chat specs do: without server/node_modules this skips, except in CI or with RUKOO_REQUIRE_REAL_SERVER=1.
  test.skip(!realServerAvailable() && !process.env.CI && process.env.RUKOO_REQUIRE_REAL_SERVER !== '1', 'run npm ci in server/ to test team chat');
  const real = await startRealServer();
  try {
    await teamChat(real);
  } finally {
    await closeApp(app);
    app = null;
    await real.close();
  }
});

async function teamChat(real) {
  await launch(real.url);
  await wizard().locator('.wz-welcome [data-wz="next"]').click();
  // The real server has team chat, so the card can be picked.
  await expect(card('chat')).toBeEnabled();
  await expect(card('chat')).toContainText("A workspace's host can read its messages.");
  for (const id of ['mail', 'calendar', 'agent']) await card(id).click();
  await card('chat').click();
  await expect(rail()).toHaveText(['Welcome', "What you'll use", 'Rukoo account', 'Ready']);
  await primary().click();
  await expect(h1()).toHaveText('Your Rukoo account');
  await expect(wizard().locator('.wz-privacy')).toContainText('Team chat works differently: the host of a workspace can read its messages');
  await choice('account', 'link').click();
  const link = wizard().locator('form#wz-form [name="link"]');
  await expect(link).toBeFocused();
  await link.fill('see you on Monday');
  await primary().click();
  await expect(wizard().locator('form#wz-form [data-error]')).toHaveText("This isn't a Rukoo invitation link. Copy the whole link, or ask for a new one.");
  // Not now goes on, and Ready says Rukoo has nothing to open yet.
  await choice('account', 'local').click();
  await primary().click();
  await expect(h1()).toHaveText("You're ready");
  await expect(wizard().locator('.wz-recap')).toContainText('Not now: team chat and the booking page stay off');
  await expect(wizard().locator('[data-wz="finish"]')).toHaveText('Open with sample data');
  // Sample data is mail to look at: Mail comes back on with it, and Rukoo opens on the demo inbox.
  await wizard().locator('[data-wz="finish"]').click();
  await expect(win.locator('.page.setup')).toHaveCount(0, { timeout: 15000 });
  await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
  expect(await call('state').then((s) => s.settings.hiddenModes)).toEqual(['calendar', 'meeting']);
}

test('sample data on Welcome, after Mail was left out, still opens the demo inbox', async () => {
  test.setTimeout(90000);
  await launch();
  await wizard().locator('.wz-welcome [data-wz="next"]').click();
  // Calendar only: continuing saves the tabs with Mail hidden.
  for (const id of ['mail', 'agent']) await card(id).click();
  await primary().click();
  await expect.poll(() => call('state').then((s) => s.settings.hiddenModes)).toEqual(['mail', 'meeting', 'chat']);
  await wizard().locator('.wz-rail [data-v="welcome"]').click();
  await wizard().locator('[data-s="demo"]').click();
  await expect(win.locator('.page.setup')).toHaveCount(0, { timeout: 15000 });
  await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
  expect(await call('state').then((s) => s.settings.hiddenModes)).toEqual(['meeting', 'chat']);
  // Welcome came before the Email step, so no inbox categories were set up behind the person's back.
  expect(await call('categoriesState').then((s) => s.enabled)).toBe(false);
});
