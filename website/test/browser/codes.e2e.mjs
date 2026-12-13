import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, test } from 'node:test';
import { PASSWORD, expect, makeAccount, openPage, settings, shot, signIn, signUp, startWorkers, targets, tr } from './harness.mjs';

let env = null;
let olga = null;
let ws = null;
const allow = [/status of 40[39]|status of 429/];

before(async () => {
  env = await startWorkers({ signups: 'verified', mail: true });
  olga = await makeAccount(env.origin, { email: 'olga@example.test' });
  ws = await env.seed.seedWorkspace(olga, { name: 'Acme Studio', displayName: 'Olga Owner' });
});
after(() => env?.close());

test("an invitation link's sign-up asks for the emailed code, keeps the form, and joins with it", async () => {
  const { page: p } = await openPage(env.browser, { url: (await env.seed.createInvite(olga, ws.id)).link, allow });
  await p.locator('[data-ch-empty="sign-up"]').click();
  const email = 'maya@example.test';
  const asked = Date.now() - 1;
  const form = await signUp(p, email);
  await expect(form.locator('[data-code-sent]')).toHaveText(tr('en', 'settings.rukoo.code.sent', { email }));
  await expect(form.locator('input[name="password"]')).toHaveValue(PASSWORD);
  await expect(form.locator('input[name="understand"]')).toBeChecked();
  await expect(form.locator('[data-code-resend]')).toBeDisabled();
  await shot(p, 'codes-1-code-sent');
  const { code } = await env.mail.next(email, { after: asked });
  await form.locator('input[name="emailCode"]').fill(code === '000000' ? '111111' : '000000');
  await form.locator('button[type="submit"]').click();
  await expect(form.locator('[data-error]')).toHaveText(tr('en', 'settings.rukoo.code.wrong', { count: 4 }));
  await form.locator('input[name="emailCode"]').fill(code);
  await form.locator('button[type="submit"]').click();
  await p.locator('.scrim').getByRole('button', { name: tr('en', 'settings.rukoo.keySaved') }).click();
  await expect(settings(p)).toHaveCount(0);
  await expect(p.locator('.scrim .dialog .ch-join-ws')).toHaveText('Acme Studio');
});

test('a locked account offers a code by email and signs in with it, on a phone in Dutch', async () => {
  const person = await makeAccount(env.origin, { email: 'locked@example.test' });
  for (let i = 0; i < 10; i++) {
    const authKey = crypto.randomBytes(32).toString('base64url');
    const body = JSON.stringify({ email: person.email, authKey, device: { name: 'Stranger', platform: 'web' } });
    await fetch(`${env.origin}/v1/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  }
  const phone = { locale: 'nl-NL', colorScheme: 'dark', width: 390, height: 844, phone: true };
  const { page: p } = await openPage(env.browser, { url: `${env.origin}/app/`, ...phone, allow });
  const form = await signIn(p, person, { done: false });
  await expect(form.locator('[data-error]')).toContainText(tr('nl', 'settings.rukoo.code.locked'));
  await shot(p, 'codes-2-locked-phone');
  await targets(p, 'the locked sign-in');
  const asked = Date.now() - 1;
  await form.locator('[data-code-offer]').click();
  await expect(form.locator('[data-code-sent]')).toHaveText(tr('nl', 'settings.rukoo.code.sent', { email: person.email }));
  const mail = await env.mail.next(person.email, { after: asked });
  assert.match(mail.subject, /\S/);
  await form.locator('input[name="emailCode"]').fill(mail.token);
  await form.locator('button[type="submit"]').click();
  await expect(settings(p)).toHaveCount(0);
  await expect.poll(() => p.evaluate(() => window.mail.call('accountStatus').then((s) => s.signedIn))).toBe(true);
});
