'use strict';

const { test: base, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, removeDir } = require('../tmp');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '../..');
const keyringEntry = path.join(__dirname, '../fixtures/linux-keyring-app.js');

function launchElectron(profile, { args = [], env: overrides, keyring, executablePath, visible } = {}) {
  if (!profile || !path.isAbsolute(profile)) throw new Error('Electron tests need an isolated profile');
  const env = { ...process.env, SEM_HIDDEN: '1', ...overrides };
  for (const [key, value] of Object.entries(overrides || {})) {
    if (value === undefined) delete env[key];
  }
  env.SEM_DATA_DIR = profile;
  delete env.ELECTRON_RUN_AS_NODE;
  if (visible) delete env.SEM_HIDDEN;
  const entry = keyring && process.platform === 'linux' ? keyringEntry : '.';
  return electron.launch({ executablePath, args: executablePath ? args : [entry, ...args], cwd: root, env });
}

async function firstWindow(app, size) {
  const win = await app.firstWindow();
  if (size) {
    await app.evaluate(({ BrowserWindow }, [w, h]) => {
      const b = BrowserWindow.getAllWindows()[0];
      b.setSize(w, h);
      if (!b.isVisible()) b.once('show', () => b.setSize(w, h));
    }, size);
  }
  return win;
}

function writeSettings(profile, settings) {
  const data = path.join(profile, 'data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify(settings));
}

async function chooseDemo(win) {
  await win.click('[data-s="demo"]');
  await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
}

async function setTheme(win, theme) {
  await win.evaluate((theme) => window.mail.call('updateSettings', { theme }), theme);
  if (theme === 'light') await expect(win.locator('html')).toHaveClass(/\blight\b/);
  else await expect(win.locator('html')).not.toHaveClass(/\blight\b/);
}

async function settledBox(locator) {
  let last;
  await expect.poll(async () => {
    const box = await locator.boundingBox();
    const stable = box && last && ['x', 'y', 'width', 'height'].every((k) => Math.abs(box[k] - last[k]) < 0.5);
    last = box;
    return Boolean(stable);
  }, { intervals: [80], timeout: 2500, message: 'element has a stable bounding box' }).toBe(true);
  return last;
}

const test = base.extend({
  profile: async ({}, use) => {
    const dir = tempDir('rukoo-e2e-');
    try {
      await use(dir);
    } finally {
      removeDir(dir);
    }
  },
  desktopOptions: [{}, { option: true }],
  desktop: async ({ profile, desktopOptions }, use) => {
    const { settings, size = [1500, 950], demo = true, ...options } = desktopOptions;
    if (settings) writeSettings(profile, settings);
    const app = await launchElectron(profile, options);
    try {
      const win = await firstWindow(app, size);
      if (demo) await chooseDemo(win);
      await use({ app, win, dataDir: profile });
    } finally {
      await closeApp(app);
    }
  }
});


// A quit gets its own deadline. A failed quit only terminates this launch.
function kill(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode) return;
  if (process.platform === 'win32') {
    execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { proc.kill('SIGKILL'); }
  }
}

async function closeApp(app) {
  if (!app || app.process().exitCode !== null) return;
  const ms = process.platform === 'win32' ? 45000 : 15000;
  const info = test.info();
  if (info.timeout) info.setTimeout(info.timeout + ms + 1000);
  let timer;
  const shutdown = async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
    await app.close();
  };
  try {
    await Promise.race([shutdown(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Electron did not finish quitting')), ms);
    })]);
  } catch (error) {
    if (app.process().exitCode === null && !app.process().signalCode) {
      kill(app.process());
      throw error;
    }
  } finally { clearTimeout(timer); }
}
async function afterListRedraw(win, trigger) {
  const previous = await win.evaluateHandle(() => document.querySelector('.list-scroll')?.firstElementChild ?? null);
  try {
    await trigger();
    await win.waitForFunction((node) => !node?.isConnected, previous);
  } finally {
    await previous.dispose();
  }
}

const english = test.extend({ desktopOptions: { settings: { language: 'en' } } });

const { startRealServer, realServerAvailable } = require('../fixtures/real-server');

const PASSWORD = 'a long enough password';

const UNAVAILABLE = 'run npm ci in server/ to test chat against the real server';

function skipWithoutServer() {
  const required = Boolean(process.env.CI) || process.env.RUKOO_REQUIRE_REAL_SERVER === '1';
  test.skip(!realServerAvailable() && !required, UNAVAILABLE);
}

async function startServer(options = {}) {
  return startRealServer(options);
}

async function emulateFocus(win) {
  try {
    const cdp = await win.context().newCDPSession(win);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    return true;
  } catch (_) {
    return false;
  }
}

async function launch(server, { dataDir, env: extra = {}, focus = true, size = [1400, 950] } = {}) {
  const app = await launchElectron(dataDir, {
    keyring: true,
    env: { SEM_CHAT_FAST: '1', RUKOO_ACCOUNT_SERVER: server.url, ...extra }
  });
  const win = await firstWindow(app, size);
  if (focus) await emulateFocus(win);
  await win.waitForFunction(() => document.querySelector('.provider-grid, .item'), null, { timeout: 30000 });
  if (await win.locator('.provider-grid').count()) {
    await win.click('[data-s="demo"]');
    await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
  }
  return { app, win };
}

async function signIn(win, person) {
  await win.evaluate((p) => window.mail.call('accountSignIn', p), { email: person.email, password: person.password });
  await expect.poll(() => win.evaluate(() => window.mail.call('accountStatus').then((s) => Boolean(s.signedIn))), { timeout: 15000 }).toBe(true);
}

async function openChat(win) {
  const seg = win.locator('.titlebar-modes [data-mode="chat"]');
  await expect(seg).toBeVisible({ timeout: 15000 });
  await seg.click();
  await expect(seg).toHaveAttribute('aria-selected', 'true');
  await expect(win.locator('section.chat')).toBeVisible();
}

async function twoPeople(server, { workspace = 'Acme' } = {}) {
  return server.seedTeam({ name: workspace, displayName: 'Olga Owner', password: PASSWORD });
}

async function serverRead(server, person, wsId, conversation) {
  let cursor = null;
  let read = null;
  for (;;) {
    const route = `/v1/workspaces/${wsId}/changes${cursor ? `?after=${encodeURIComponent(cursor)}` : ''}`;
    const page = await server.call('GET', route, { token: person.token });
    if (page.status !== 200) throw new Error(`feed: ${page.status} ${page.text}`);
    const room = page.body.changes.find((c) => c.conversation === conversation);
    if (room) read = room.read;
    cursor = page.body.next;
    if (!page.body.more) break;
  }
  return read;
}

const roomRow = (win, name) => win.locator(`.sidebar .ch-row[title="${name}"]`);

const composer = (win, { thread = false } = {}) => win.locator(thread ? 'section.chat .ch-thread .ch-input' : 'section.chat .ch-main .ch-input');

async function serverEvents(server, person, wsId, conversation) {
  const out = [];
  let after = 0;
  for (;;) {
    const page = await server.call('GET', `/v1/workspaces/${wsId}/conversations/${conversation}/events?after=${after}&limit=100`, { token: person.token });
    if (page.status !== 200) throw new Error(`events: ${page.status} ${page.text}`);
    const events = page.body.events || [];
    out.push(...events);
    if (events.length < 100) break;
    after = events[events.length - 1].seq;
  }
  return out;
}

async function serverMessages(server, person, wsId, conversation, text = null) {
  const events = await serverEvents(server, person, wsId, conversation);
  return events.filter((e) => e.kind === 'message.posted' && (text === null || e.text === text));
}

async function connected(win) {
  await expect(win.locator('.sidebar .sync-status .t')).toHaveText('Connected', { timeout: 20000 });
}

async function directoryIn(app, win) {
  await expect
    .poll(() => app.evaluate(() => global.__semChat.debugState().workspaces.every((w) => w.syncedAt && !w.syncing && !w.stale.members && !w.stale.channels && !w.stale.blocks)), { timeout: 15000 })
    .toBe(true);
  const loaded = async () => {
    const shown = await win.evaluate(async () => {
      const { CH } = await import('./chat.js');
      return CH.view ? { ws: CH.ws, me: CH.view.me?.id || null, more: CH.view.membersMore, members: [...CH.members.values()].map((m) => `${m.id} ${m.role} ${m.state}`).sort() } : null;
    });
    if (!shown) return false;
    const main = await app.evaluate((_, ws) => {
      const v = global.__semChat.view(ws);
      return { ws, me: v.me?.id || null, more: v.membersMore, members: v.members.map((m) => `${m.id} ${m.role} ${m.state}`).sort() };
    }, shown.ws);
    return JSON.stringify(main) === JSON.stringify(shown);
  };
  await expect.poll(loaded, { timeout: 15000 }).toBe(true);
}

const dialogBox = (win) => win.locator('.scrim .dialog').last();

async function expectBodyFits(dialog, field) {
  await dialog.locator(field).focus();
  const fit = await dialog.locator('.dialog-body').evaluate((body, sel) => {
    const box = body.getBoundingClientRect();
    const kids = [...body.children].filter((k) => k.getClientRects().length).map((k) => k.getBoundingClientRect());
    return {
      sideways: body.scrollWidth - body.clientWidth,
      overflowX: getComputedStyle(body).overflowX,
      outside: kids.filter((k) => k.left < box.left - 0.5 || k.right > box.right + 0.5).length,
      haloRoom: [...body.children].find((k) => k.contains(body.querySelector(sel))).getBoundingClientRect().top - box.top
    };
  }, field);
  expect(fit.sideways, 'no sideways overflow').toBeLessThanOrEqual(0);
  expect(fit.overflowX, 'no sideways scrolling').toBe('hidden');
  expect(fit.outside, 'every list inside the body').toBe(0);
  expect(fit.haloRoom, 'room for the focus halo above the first field').toBeGreaterThanOrEqual(3);
}

const menuItem = (win, text) => win.locator('.menu [role^="menuitem"]', { hasText: text });

async function workspaceMenu(win, item) {
  await expect(win.locator('.sidebar .ch-nav .nav-section')).not.toHaveCount(0, { timeout: 15000 });
  await win.locator('.sidebar [data-ch-side="workspaces"]').click();
  if (item) await menuItem(win, item).first().click();
}

async function roomMenu(win, item) {
  await win.locator('section.chat .ch-head [data-ch="more"]').click();
  if (item) await menuItem(win, item).first().click();
}

async function serverDms(server, person, wsId) {
  const out = new Map();
  let cursor = null;
  for (;;) {
    const route = `/v1/workspaces/${wsId}/changes${cursor ? `?after=${encodeURIComponent(cursor)}` : ''}`;
    const page = await server.call('GET', route, { token: person.token });
    if (page.status !== 200) throw new Error(`feed: ${page.status} ${page.text}`);
    for (const c of page.body.changes) if (c.kind === 'dm') out.set(c.conversation, c);
    cursor = page.body.next;
    if (!page.body.more) break;
  }
  return [...out.values()];
}

async function serverGet(server, person, wsId, route) {
  const r = await server.call('GET', `/v1/workspaces/${wsId}${route}`, { token: person.token });
  if (r.status !== 200) throw new Error(`${route}: ${r.status} ${r.text}`);
  return r.body;
}

const messageRow = (win, text, { thread = false } = {}) =>
  win.locator(thread ? 'section.chat .ch-thread .ch-thread-log li.ch-msg' : 'section.chat .ch-main .ch-log li.ch-msg').filter({ has: win.locator('.ch-text', { hasText: text }) });

async function hoverTool(row, name) {
  await row.hover();
  const b = row.locator(`.ch-tools [data-ch-tool="${name}"]`);
  await expect(b).toBeVisible();
  return b;
}

const { png } = require('../../server/test/fixtures/preview-pages.cjs');

const pdf = (title = 'Test') => Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n% ${title}\ntrailer << /Root 1 0 R >>\n%%EOF\n`);

async function pickNext(app, paths) {
  await app.evaluate((_e, list) => {
    global.__semChatPick = list;
  }, paths);
}

async function pasteFile(win, { name, type, bytes }, { thread = false } = {}) {
  const input = composer(win, { thread });
  await input.focus();
  await input.evaluate(
    (el, f) => {
      const data = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([data], f.name, { type: f.type }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    { name, type, data: Buffer.from(bytes).toString('base64') }
  );
}

const tray = (win, { thread = false } = {}) => win.locator(thread ? 'section.chat .ch-thread .ch-tray' : 'section.chat .ch-main .ch-tray');

async function serverMessage(server, person, wsId, conversation, id) {
  return (await serverEvents(server, person, wsId, conversation)).find((e) => e.id === id) || null;
}

module.exports = {
  test, expect, launchElectron, firstWindow, chooseDemo, afterListRedraw, closeApp, writeSettings, english, kill, setTheme,
  PASSWORD, skipWithoutServer, startServer, launch, signIn, openChat, twoPeople, roomRow, roomMenu, workspaceMenu,
  serverRead, serverGet, serverDms, serverMessages, serverMessage, dialogBox, menuItem, expectBodyFits, connected,
  composer, messageRow, hoverTool, directoryIn, png, pdf, pickNext, pasteFile, tray
};
