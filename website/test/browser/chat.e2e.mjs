import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NO_CATCHUP, PASSWORD, expect, makeAccount, message, openPage, openRoom, openTab,
  recordRuns, row, runs, send, shot, signIn, signOut, signUp, startWorkers, targets, tr } from './harness.mjs';

let env, owner, ws;
before(async () => {
  env = await startWorkers();
  owner = await makeAccount(env.origin, { email: 'owner@example.test' });
  ws = await env.seed.seedWorkspace(owner, { name: 'Acme Studio', displayName: 'Olga Owner' });
  await env.seed.post(owner, ws.id, ws.general, 'Morning all.');
});
after(() => env?.close());
const app = () => `${env.origin}/app/`;
async function arrivesLive(page, locator, act) {
  const before = (await runs(page)).length;
  await act();
  await expect(locator).toBeVisible({ timeout: 10000 });
  await expect.poll(async () => (await runs(page)).slice(before), { timeout: 10000 }).toContain('wake');
}

test('an invitation joins a new account, channel messages, DMs and threads arrive live, and history survives sign-in', async t => {
  const ownerView = await openPage(env.browser, { url: app(), timing: NO_CATCHUP });
  const member = await openPage(env.browser, { timing: NO_CATCHUP });
  t.after(() => Promise.all([ownerView.context.close(), member.context.close()]));
  const o = ownerView.page, m = member.page, maya = { email: 'maya@example.test', password: PASSWORD };
  await signIn(o, owner);
  await o.locator('.ch-ws-switch').click();
  await o.getByRole('menuitem', { name: tr('en', 'chat.workspace.invite') }).click();
  const dialog = o.locator('.scrim .dialog');
  await dialog.getByRole('button', { name: tr('en', 'chat.invite.make') }).click();
  const field = dialog.locator('[data-step="made"] input[name="link"]');
  await expect(field).toHaveValue(/\/join#w=w_[A-Za-z0-9_-]{22}&i=[A-Za-z0-9_-]+$/);
  const link = await field.inputValue();
  await ownerView.context.grantPermissions(['clipboard-write'], { origin: env.origin });
  await dialog.locator('[data-copy]').click();
  await dialog.getByRole('button', { name: tr('en', 'chat.invite.done') }).click();
  const landed = await m.goto(link);
  assert.equal(new URL(landed.request().redirectedFrom().url()).pathname, '/join');
  assert.equal(m.url(), app());
  await m.locator('[data-ch-empty="sign-up"]').click();
  await expect(m.locator('input[name="invite"]')).toBeHidden();
  await signUp(m, maya.email);
  await expect(m.locator('[data-recovery-key]')).toHaveText(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){7}$/);
  await m.getByRole('button', { name: tr('en', 'settings.rukoo.keySaved') }).click();
  const join = m.locator('.scrim .dialog');
  await expect(join.locator('.ch-join-ws')).toHaveText('Acme Studio');
  await join.locator('input[name="name"]').fill('Maya Member');
  await shot(m, 'invite-join');
  await join.getByRole('button', { name: tr('en', 'chat.join.submit', { name: 'Acme Studio' }) }).click();
  for (const p of [o, m]) {
    await openRoom(p, 'general');
    await expect(message(p, 'Morning all.')).toBeVisible();
    await recordRuns(p);
  }
  const contract = await m.evaluate(() => [window.mail.platform, Object.isFrozen(window.mail), typeof window.require,
    window.mail.pathForFile({ name: 'notes.txt' }), Object.keys(window.mail).sort()]);
  assert.deepEqual(contract, ['web', true, 'undefined', '', ['call', 'invoke', 'on', 'pathForFile', 'platform']]);
  await arrivesLive(o, message(o, 'Hello everyone'), () => send(m, 'Hello everyone'));
  await arrivesLive(m, message(m, 'Welcome, Maya'), () => send(o, 'Welcome, Maya'));

  await o.locator('[data-ch-side="new-message"]').click();
  await dialog.locator('input[name="to"]').fill('Maya');
  await dialog.locator('.ch-new-row[data-pick]', { hasText: 'Maya Member' }).click();
  await dialog.locator('.buttons button').last().click();
  await expect(o.locator('.ch-head .ch-title')).toHaveText('Maya Member');
  await arrivesLive(m, row(m, 'Olga Owner'), () => send(o, 'Ready for review?'));
  await openRoom(m, 'Olga Owner');
  await expect(message(m, 'Ready for review?')).toBeVisible();
  await arrivesLive(o, message(o, 'Yes, ready.'), () => send(m, 'Yes, ready.'));

  for (const p of [o, m]) await openRoom(p, 'general');
  const root = message(m, 'Welcome, Maya');
  await root.hover();
  await root.locator('[data-ch-tool="reply"]').click();
  const replies = message(o, 'Welcome, Maya').locator('.ch-replies');
  await arrivesLive(o, replies, () => send(m, 'Thanks for the invitation', { compose: '.ch-thread-compose', log: '.ch-thread-log' }));
  await replies.click();
  await expect(message(o, 'Thanks for the invitation', '.ch-thread-log')).toBeVisible();
  await shot(o, 'thread');
  await m.reload();
  await expect(message(m, 'Welcome, Maya').locator('.ch-replies')).toBeVisible();
  assert.equal(await m.evaluate(() => sessionStorage.getItem('rukoo.web.join')), null);
  const secondTab = await openTab(member, app());
  await expect(secondTab.page.locator('.ch-ws-switch')).toBeVisible();
  await signOut(member);
  await expect(secondTab.page.locator('[data-ch-empty="sign-in"]')).toBeVisible();
  await signIn(m, maya);
  await openRoom(m, 'Olga Owner');
  await expect(message(m, 'Yes, ready.')).toBeVisible();
});

test('a Dutch phone moves between the list and the room with the browser back gesture', async t => {
  const view = await openPage(env.browser, { locale: 'nl-NL', width: 390, height: 844, phone: true, colorScheme: 'dark', url: app() });
  t.after(() => view.context.close());
  const p = view.page;
  await expect(p.locator('html')).toHaveAttribute('lang', 'nl');
  await signIn(p, owner);
  await expect(p.locator('body')).toHaveAttribute('data-web-pane', 'list');
  await openRoom(p, 'general');
  await expect(message(p, 'Morning all.')).toBeVisible();
  await targets(p, 'the phone room');
  await shot(p, 'phone-room');
  await p.goBack({ waitUntil: 'commit', timeout: 5000 }).catch(() => {});
  await expect(p.locator('body')).toHaveAttribute('data-web-pane', 'list');
});
