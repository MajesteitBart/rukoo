import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { expect, openPage, shot, startWorkers, tr } from './harness.mjs';

let env;
before(async () => { env = await startWorkers({ workspaceMode: 'off' }); });
after(() => env?.close());

test('a server without team chat shows the chat-off state, in English and in Dutch', async () => {
  for (const [locale, lang] of [['en-GB', 'en'], ['nl-NL', 'nl']]) {
    const { page, context } = await openPage(env.browser, { url: `${env.origin}/app/`, locale });
    const gate = page.locator('.web-gate');
    await expect(gate.locator('.ch-empty-title')).toHaveText(tr(lang, 'chat.web.offTitle'));
    await expect(gate.locator('.ch-empty-body')).toHaveText(tr(lang, 'chat.web.offBody', { host: new URL(env.origin).host }));
    await expect(gate.locator('[data-gate="settings"]')).toHaveText(tr(lang, 'chat.web.settings'));
    await expect(page.locator('.sidebar .sync-status .t')).toHaveText(tr(lang, 'chat.web.statusOff'));
    await expect(page.locator('section.chat')).toBeHidden();
    await shot(page, `off-chat-off-${lang}`);
    await context.close();
  }
  const join = await fetch(`${env.origin}/join`, { redirect: 'manual' });
  await join.body?.cancel();
  assert.notEqual(join.status, 302);
  assert.equal(join.headers.get('x-rukoo-workspace-invite'), null);
});

test('a browser too old for team chat says so in its language, with nothing on the page that could not work', async () => {
  const { page, context } = await openPage(env.browser, { locale: 'nl-NL' });
  await context.addInitScript(() => {
    const Native = RegExp;
    window.RegExp = new Proxy(Native, {
      construct(target, args) {
        if (String(args[1] || '').includes('v')) throw new SyntaxError(`Invalid flags supplied to RegExp constructor '${args[1]}'`);
        return Reflect.construct(target, args);
      }
    });
  });
  await page.goto(`${env.origin}/app/`);
  const gate = page.locator('.web-gate');
  await expect(gate.locator('.ch-empty-title')).toHaveText(tr('nl', 'chat.web.oldTitle'));
  await expect(gate.locator('.ch-empty-body')).toHaveText(tr('nl', 'chat.web.oldBody'));
  await expect(gate.locator('[data-gate]')).toHaveCount(0);
  await expect(page.locator('.sidebar .sync-status .t')).toHaveText(tr('nl', 'chat.web.statusFailed'));
  await expect(page.locator('[data-web="settings"]:visible, .web-foot-settings:visible')).toHaveCount(0);
  await expect(page.locator('#toast.show')).toHaveCount(0);
  await shot(page, 'off-old-browser-nl');
  await context.close();
});
