import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { expect, makeAccount, message, openPage, openRoom, send, shot, signIn, startWorkers, tr } from './harness.mjs';

const { png } = createRequire(import.meta.url)('../../../server/test/fixtures/preview-pages.cjs');
let env, owner, reader, ws;
before(async () => {
  env = await startWorkers({ files: true });
  owner = await makeAccount(env.origin, { email: 'owner@example.test' });
  reader = await env.seed.seedAccount();
  ws = await env.seed.seedWorkspace(owner);
  await env.seed.seedMember(ws, reader, 'Piet');
});
after(() => env?.close());
async function room(t) {
  const { page, context } = await openPage(env.browser, { url: `${env.origin}/app/` });
  t.after(() => context.close());
  await signIn(page, owner);
  await openRoom(page, 'general');
  return page;
}
async function stored(messageId) {
  const url = `/v1/workspaces/${ws.id}/conversations/${ws.general}/events`;
  return (await env.seed.call('GET', url, { token: reader.token })).body.events.find(e => e.id === messageId);
}

test('a picked image reaches another member intact and downloads from the viewer', async t => {
  const page = await room(t), image = png(80, 60, [50, 100, 200]);
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.ch-main [data-ch-compose="attach"]').click();
  await (await chooser).setFiles({ name: 'plan.png', mimeType: 'image/png', buffer: image });
  await expect(page.locator('.ch-tray-item.is-ready')).toHaveCount(1);
  await send(page, 'Review this plan');
  const row = message(page, 'Review this plan');
  const [file] = (await stored(await row.getAttribute('data-id'))).attachments;
  assert.deepEqual([file.name, file.type, file.width, file.height], ['plan.png', 'image/png', 80, 60]);
  assert.deepEqual((await env.seed.download(reader, ws.id, ws.general, file.id)).bytes, image);
  const tile = row.locator('.ch-media .ch-img');
  await expect(tile).toHaveClass(/is-loaded/);
  await tile.click();
  const viewer = page.locator('.ch-viewer');
  await expect(viewer.locator('.ch-viewer-name')).toHaveText('plan.png');
  await expect(viewer.locator('.ch-viewer-stage')).toHaveClass(/is-loaded/);
  await shot(page, 'file-viewer');
  const [download] = await Promise.all([page.waitForEvent('download'), viewer.locator('[data-viewer="save"]').click()]);
  assert.equal(download.suggestedFilename(), 'plan.png');
  assert.deepEqual(await readFile(await download.path()), image);
});

test('Markdown, emoji reactions and link previews are visible to the other member', async t => {
  const page = await room(t);
  const url = await env.seed.previewPage({ title: 'Quarterly plan', description: 'Review the draft.' });
  await env.seed.post(reader, ws.id, ws.general, `**Quarterly review** ${url}`);
  const row = message(page, 'Quarterly review');
  await expect(row.locator('.ch-text strong')).toHaveText('Quarterly review');
  await expect(row.locator('.ch-card-title')).toHaveText('Quarterly plan');
  await expect(row.locator('.ch-card-x')).toHaveCount(0);
  await row.hover();
  await row.locator('[data-ch-tool="react"]').click();
  await expect(page.locator('.ch-emoji-cell').first()).toBeVisible();
  await page.keyboard.type('thumbs up');
  await page.keyboard.press('Enter');
  await expect(row.locator('.ch-react')).toHaveAttribute('aria-pressed', 'true');
  const id = await row.getAttribute('data-id');
  await expect.poll(async () => (await stored(id)).reactions).toMatchObject([{ emoji: '👍', actors: [ws.me.id] }]);
});

test('an agent added through the dialog replies to a channel mention in its thread', async t => {
  const page = await room(t), dialog = page.locator('.scrim .dialog').last();
  await page.locator('.ch-ws-switch').click();
  await page.locator('.menu [role^="menuitem"]', { hasText: tr('en', 'chat.workspace.agents') }).first().click();
  await dialog.locator('[data-add-agent]').click();
  await dialog.locator('[name="name"]').fill('Clark');
  await dialog.locator('[name="answers"][value="everyone"]').check();
  await dialog.locator('.buttons button').last().click();
  await expect(dialog.locator('h2')).toHaveText(tr('en', 'chat.agents.keyTitle', { name: 'Clark' }));
  const config = JSON.parse(await dialog.locator('[name="config"]').inputValue());
  assert.match(config.key, /^rka_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
  await expect(dialog.locator('[name="join"]')).toBeChecked();
  await page.context().grantPermissions(['clipboard-write'], { origin: env.origin });
  await dialog.locator('[data-copy-config]').click();
  await dialog.locator('.buttons button').last().click();
  await expect(dialog.locator('[data-agents] .ch-person-name')).toHaveText('Clark');
  await dialog.locator('.buttons button').last().click();
  await page.locator('.ch-main .ch-input').click();
  await page.keyboard.type('@Cla');
  await expect(page.locator('.ch-suggest [role="option"] .mention-tag')).toHaveText('Agent');
  await page.keyboard.press('Enter');
  await page.keyboard.type('review the draft');
  await page.keyboard.press('Enter');
  const asked = message(page, 'review the draft');
  await expect(asked).toHaveAttribute('data-seq', /^\d+$/);
  await env.seed.agentReply(config.key, ws.id, ws.general, { trigger: await asked.getAttribute('data-id'), text: 'I reviewed the draft.' });
  await asked.locator('.ch-replies').click();
  const reply = message(page, 'I reviewed the draft.', '.ch-thread-log');
  await expect(reply.locator('.ch-name')).toHaveText('Clark');
  await expect(reply.locator('.ch-tag')).toHaveText('Agent');
});
