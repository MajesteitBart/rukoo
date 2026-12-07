// Runs both Workers locally with isolated storage, the real site assets, and headless Chromium.
import assert from 'node:assert/strict';
import { randomBytes, webcrypto } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { expect as baseExpect } from 'playwright/test';
import { buildApp } from '../../tools/build-app.mjs';
import { memoryStorage } from '../../tools/web-test-kit.mjs';

const WEBSITE = fileURLToPath(new URL('../../', import.meta.url));
const ROOT = path.resolve(WEBSITE, '..');
const require = createRequire(import.meta.url);
const { argon2id } = require('hash-wasm');
const { createAccountService, SESSION_KEY } = require('../../../src/web/account/service.js');
const { connectRealServer, parseJsonc, INVITE, startMailSink, writeMailEntry, MAIL_KEY, MAIL_FROM } = require('../../../test/fixtures/real-server.js');
const i18n = require('../../../src/i18n/index.js');

export const PASSWORD = 'a long enough password 1';
export const expect = baseExpect.configure({ timeout: 20000 });
export const tr = (lang, key, params) => i18n.translate(lang, key, params);
export const NO_CATCHUP = { catchupFocused: 30 * 60000, catchupAway: 30 * 60000 };
const VERIFY = process.env.RUKOO_WEB_VERIFY ? path.resolve(process.env.RUKOO_WEB_VERIFY) : null;

let built = null;
function buildOnce() {
  const prebuilt = process.env.RUKOO_WEB_PREBUILT === '1' && existsSync(path.join(WEBSITE, 'site', 'app', 'index.html'));
  built ||= prebuilt ? Promise.resolve() : buildApp({ log: () => {} });
  return built;
}

function serverConfig({ files, sink }) {
  const config = parseJsonc(readFileSync(path.join(ROOT, 'server', 'wrangler.jsonc'), 'utf8'));
  delete config.ratelimits;
  delete config.env;
  delete config.$schema;
  config.rules = (config.rules || []).map((rule) => ({ ...rule, fallthrough: false }));
  if (files) config.r2_buckets = [{ binding: 'WORKSPACE_FILES', bucket_name: 'rukoo-workspace-files-browser-test' }];
  else delete config.r2_buckets;
  const dir = path.join(ROOT, 'server', '.wrangler', 'browser-tests');
  mkdirSync(dir, { recursive: true });
  config.main = sink ? writeMailEntry(dir, sink) : path.join(ROOT, 'server', 'src', 'index.js');
  const file = path.join(dir, `wrangler${files ? '.files' : ''}${sink ? '.mail' : ''}.json`);
  writeFileSync(file, JSON.stringify(config));
  return path.relative(ROOT, file).split(path.sep).join('/');
}

export async function startWorkers({ workspaceMode = 'on', files = false, signups = 'invite', mail = false } = {}) {
  await buildOnce();
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';
  process.env.WRANGLER_SEND_METRICS = 'false';
  const { createTestHarness } = createRequire(path.join(ROOT, 'server', 'package.json'))('wrangler');
  const pages = files ? await require(path.join(ROOT, 'server', 'test', 'fixtures', 'preview-pages.cjs')).startPreviewServer() : null;
  const sink = mail ? await startMailSink() : null;
  const harness = createTestHarness({
    root: ROOT,
    workers: [
      { configPath: 'website/wrangler.jsonc' },
      {
        configPath: serverConfig({ files, sink: sink?.origin }),
        vars: {
          JURISDICTION: '',
          SIGNUPS: signups,
          INVITE_USES: 0,
          OPERATOR_NAME: 'Rukoo test server',
          WORKSPACE_MODE: workspaceMode,
          WORKSPACE_PREVIEW_HOSTS: pages ? pages.host : '',
          ...(sink ? { MAIL_FROM } : {})
        },
        secrets: { PEPPER: randomBytes(32).toString('base64'), INVITE_CODES: INVITE, ...(sink ? { RESEND_API_KEY: MAIL_KEY } : {}) }
      }
    ]
  });
  let browser = null;
  const close = async () => {
    await browser?.close().catch(() => {});
    await harness.close().catch(() => {});
    await pages?.close();
    await sink?.close();
  };
  try {
    const { origin } = (await harness.listen()).url;
    browser = await chromium.launch({ headless: true });
    return { origin, browser, seed: connectRealServer(origin, { previews: pages ? pages.origin : null }), mail: sink, close };
  } catch (err) {
    await close();
    throw err;
  }
}

export async function makeAccount(origin, { email, password = PASSWORD } = {}) {
  const storage = memoryStorage();
  const account = createAccountService({
    server: origin, fetch, storage, subtle: webcrypto.subtle, argon2: argon2id, userAgent: 'Rukoo browser test'
  });
  await account.accountSignUp({ email, password, invite: INVITE });
  return { email, password, token: JSON.parse(storage.getItem(SESSION_KEY)).token };
}

// Each unexpected browser error fails the journey that produced it.
const views = [];

export async function openPage(browser, { url, locale = 'en-GB', width = 1280, height = 800, colorScheme = 'light', phone = false, allow = [], timing = null } = {}) {
  const context = await browser.newContext({
    locale, viewport: { width, height }, colorScheme, deviceScaleFactor: 1,
    ...(phone ? { isMobile: true, hasTouch: true } : {})
  });
  await context.addInitScript((override) => {
    window.__rukooWebTest = override ? { chatFast: true, timing: override } : { chatFast: true };
  }, timing);
  const view = watch(context, await context.newPage(), allow);
  if (url) await view.page.goto(url);
  return view;
}

export async function openTab(view, url) {
  const tab = watch(view.context, await view.context.newPage(), []);
  await tab.page.goto(url);
  return tab;
}

function watch(context, page, allow) {
  page.setDefaultTimeout(20000);
  const view = { context, page, problems: [] };
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() !== 'error' || allow.some((re) => re.test(text))) return;
    view.problems.push(`console error: ${text} (${message.location().url || 'no location'})`);
  });
  page.on('pageerror', (err) => view.problems.push(`page error: ${err.message}`));
  views.push(view);
  return view;
}

afterEach(() => {
  assert.deepEqual(views.flatMap((view) => view.problems.splice(0)), [], 'console or page errors');
});

export async function recordRuns(page) {
  await page.waitForFunction(() => Boolean(window.__rukooWebTest && window.__rukooWebTest.engine));
  await page.evaluate(() => {
    const svc = window.__rukooWebTest.engine.svc;
    if (window.__rukooRuns) return;
    window.__rukooRuns = [];
    const sync = svc.sync;
    svc.sync = function (ws, why, ...rest) {
      window.__rukooRuns.push(String(why));
      return sync.call(this, ws, why, ...rest);
    };
  });
}
export const runs = (page) => page.evaluate(() => (window.__rukooRuns || []).slice());

export async function targets(page, label) {
  const small = await page.evaluate(() => {
    const out = [];
    const sel = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [contenteditable="true"]';
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    for (let el of document.querySelectorAll(sel)) {
      if (el.matches('.ch-text a, .ch-text *, .ch-card-title, .switch, .ch-input')) continue;
      if (el.matches('input[type="checkbox"], input[type="radio"]')) el = el.closest('label, .row, .radio-row') || el;
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
      const hit = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 0), vw - 1), Math.min(Math.max(r.top + r.height / 2, 0), vh - 1));
      if (!hit || !(hit === el || el.contains(hit))) continue;
      let w = r.width;
      let h = r.height;
      for (const pseudo of ['::before', '::after']) {
        const cs = getComputedStyle(el, pseudo);
        if (cs.content === 'none' || cs.position !== 'absolute') continue;
        const outside = (v) => (v.endsWith('px') ? Math.max(0, -parseFloat(v)) : 0);
        w = Math.max(w, r.width + outside(cs.left) + outside(cs.right));
        h = Math.max(h, r.height + outside(cs.top) + outside(cs.bottom));
      }
      if (w < 43.5 || h < 43.5) {
        const name = (el.getAttribute('aria-label') || el.title || el.textContent || el.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 30);
        out.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} ${Math.round(w)}x${Math.round(h)} "${name}"`);
      }
    }
    return out;
  });
  assert.deepEqual(small, [], `${label}: touch targets under 44px`);
}

export async function shot(page, name) {
  const overflow = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out = [];
    const se = document.scrollingElement;
    if (se.scrollWidth > vw + 1) out.push(`the page scrolls sideways: ${se.scrollWidth}px in ${vw}px`);
    const describe = (el) => `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`;
    for (const el of document.body.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.right <= vw + 1 || getComputedStyle(el).visibility === 'hidden') continue;
      let clipped = false;
      for (let a = el.parentElement; a && a !== document.documentElement && !clipped; a = a.parentElement) {
        clipped = getComputedStyle(a).overflowX !== 'visible' && a.getBoundingClientRect().right <= vw + 1;
      }
      if (!clipped) out.push(`${describe(el)} ends at ${Math.round(r.right)}px in ${vw}px`);
    }
    return out.slice(0, 10);
  });
  assert.deepEqual(overflow, [], `${name}: horizontal overflow`);
  if (!VERIFY) return;
  mkdirSync(VERIFY, { recursive: true });
  await page.evaluate(() => {
    const ending = document.getAnimations().filter((a) => a.effect && a.effect.getComputedTiming().endTime !== Infinity);
    return Promise.all(ending.map((a) => a.finished.catch(() => {})));
  });
  await page.screenshot({ path: path.join(VERIFY, `${name}.png`) });
}

export const settings = (page) => page.locator('#overlays .page.settings');

export async function signIn(page, { email, password = PASSWORD }, { done = true } = {}) {
  await page.locator('[data-ch-empty="sign-in"]').click();
  const form = page.locator('form[data-form="rukoo-signin"]');
  await form.locator('input[name="email"]').fill(email);
  await form.locator('input[name="password"]').fill(password);
  await form.locator('button[type="submit"]').click();
  if (!done) return form;
  await expect(settings(page)).toHaveCount(0);
  await expect(page.locator('.ch-ws-switch')).toBeVisible();
}

export async function signUp(page, email) {
  const form = page.locator('form[data-form="rukoo-signup"]');
  await form.locator('input[name="email"]').fill(email);
  await form.locator('input[name="password"]').fill(PASSWORD);
  await form.locator('input[name="repeat"]').fill(PASSWORD);
  await form.locator('input[name="understand"]').check();
  await form.locator('button[type="submit"]').click();
  return form;
}

export async function signOut(view) {
  const { page } = view;
  await page.locator(page.viewportSize().width <= 700 ? '.web-bar-settings' : '.web-foot-settings').click();
  await settings(page).locator('[data-a="rukoo"]').click();
  await settings(page).locator('[data-a="rukoo-signout"]').click();
  const before = view.problems.length;
  await page.locator('.scrim').getByRole('button', { name: tr('en', 'settings.rukoo.signOut') }).click();
  await expect(settings(page).locator('[data-a="rukoo-go:rukoo-signin"]')).toBeVisible();
  const raced = /status of 401 .*\/v1\/(account\b|workspaces\/w_[\w-]+\/)/;
  view.problems.push(...view.problems.splice(before).filter((problem) => !raced.test(problem)));
  await settings(page).locator('[data-a="back"]').click();
  await settings(page).locator('[data-a="back"]').click();
  await expect(settings(page)).toHaveCount(0);
}

export const row = (page, name) => page.locator('.sidebar .ch-row', { hasText: name });

export async function openRoom(page, name) {
  await row(page, name).first().click();
  await expect(page.locator('.ch-head .ch-title')).toHaveText(name);
}

export const message = (page, text, where = '.ch-log') => page.locator(`${where} .ch-msg`, { has: page.locator('.ch-text', { hasText: text }) });

export async function send(page, text, { compose = '.ch-compose', log = '.ch-log' } = {}) {
  await page.locator(`${compose} .ch-input`).click();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(message(page, text, log).and(page.locator('[data-seq]'))).toHaveCount(1);
}
