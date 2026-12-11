'use strict';
const { test, expect, closeApp, PASSWORD, skipWithoutServer, startServer, launch, signIn, openChat, twoPeople, serverRead, roomRow, dialogBox, menuItem, serverGet, expectBodyFits, serverDms, composer, serverMessages, connected, messageRow, hoverTool, png, pdf, pickNext, pasteFile, tray, serverMessage, workspaceMenu, roomMenu, directoryIn, launchElectron } = require('./helpers');

test.describe('Team chat', () => {
  skipWithoutServer();
  let server, app, win, dataDir;
  test.beforeAll(async () => { server = await startServer(); });
  test.afterAll(() => server?.close());
  test.beforeEach(({ profile }) => { dataDir = profile; });
  test.afterEach(async () => { await closeApp(app); app = null; });

  test.describe("Workspace conversations", () => {

    const pane = () => win.locator('section.chat');
    const log = () => win.locator('section.chat .ch-log');

    const message = (text) => log().locator('li.ch-msg').filter({ has: win.locator('.ch-text', { hasText: text }) });
    const threadLog = () => win.locator('section.chat .ch-thread .ch-thread-log');

    async function closeSettings() {
      for (let i = 0; i < 6 && (await win.locator('.page.settings').count()); i++) await win.keyboard.press('Escape');
      await expect(win.locator('.page.settings')).toHaveCount(0);
    }

    test('first run through the UI: sign up with the invite code, make a workspace, see general', async () => {
      ({ app, win } = await launch(server, { dataDir }));
      await win.click('[data-action="settings"]');
      const page = win.locator('.page.settings');
      await page.locator('[data-section="accounts"]').click();
      await page.locator('[data-a="rukoo"]').click();
      await page.locator('[data-a="rukoo-go:rukoo-signup"]').click();
      const form = page.locator('form[data-form="rukoo-signup"]');
      await form.locator('[name="email"]').fill(`first-run-${Date.now()}@example.com`);
      await form.locator('[name="password"]').fill(PASSWORD);
      await form.locator('[name="repeat"]').fill(PASSWORD);
      await form.locator('[name="invite"]').fill(server.inviteCode);
      await form.locator('[name="understand"]').check();
      await form.locator('button[type=submit]').click();
      const key = win.locator('.scrim .dialog');
      await expect(key.locator('h2')).toHaveText('Save your recovery key', { timeout: 20000 });
      await key.locator('.buttons button').last().click();
      await closeSettings();

      await openChat(win);
      await expect(pane().locator('.ch-empty-title')).toHaveText('No workspace yet', { timeout: 15000 });
      await pane().locator('[data-ch-empty="make"]').click();
      const dialog = win.locator('.scrim .dialog');
      await expect(dialog.locator('h2')).toHaveText('Make a workspace');
      await expect(dialog.locator('.ch-host')).toContainText('Test operator');
      await dialog.locator('[name="name"]').fill('');
      await dialog.locator('[name="displayName"]').fill('Bart');
      await dialog.locator('.buttons button').last().click();
      await expect(dialog.locator('[data-error="name"]')).toHaveText('Use 1 to 80 characters.');
      await dialog.locator('[name="name"]').fill('Acme');
      await dialog.locator('.buttons button').last().click();
      await expect(win.locator('.scrim')).toHaveCount(0, { timeout: 15000 });

      await expect(roomRow(win, 'general')).toBeVisible({ timeout: 15000 });
      await expect(roomRow(win, 'general')).toHaveAttribute('aria-current', 'page');
      await expect(pane().locator('.ch-title')).toHaveText('general');
      await expect(log().locator('.ch-intro-title')).toHaveText('This is the start of #general');
      await expect(win.locator('.sidebar .ch-ws-switch .name')).toHaveText('Acme');
      await expect(win.locator('.sidebar .ch-ws-switch .email')).toContainText('Owner');
    });

    test('replies stay in their thread, and the first message sums them up, with a dot for new ones, also as they come in', async () => {
      const { olga, bart, ws } = await twoPeople(server);
      const root = await server.post(olga, ws.id, ws.general, 'Plan for Friday: lunch at noon');
      await server.post(olga, ws.id, ws.general, 'I can bring snacks', { root: root.messageId });
      await server.post(bart, ws.id, ws.general, 'Count me in', { root: root.messageId });
      const monday = await server.post(olga, ws.id, ws.general, 'Also, the office is closed on Monday');
      await server.read(bart, ws.id, ws.general, monday.seq);
      ({ app, win } = await launch(server, { dataDir }));
      await signIn(win, bart);
      await openChat(win);
      const top = message('Plan for Friday');
      await expect(top).toBeVisible({ timeout: 15000 });
      const summary = top.locator('.ch-replies');
      await expect(summary.locator('.ch-replies-n')).toHaveText('2 replies');
      await expect(summary.locator('.ch-replies-av .avatar')).toHaveCount(2);
      await expect(summary.locator('.ch-replies-at')).toContainText('Last reply');
      // Bart had read them all: no dot.
      await expect(summary).not.toHaveClass(/has-new/);
      await expect(message('I can bring snacks')).toHaveCount(0);
      await expect(message('Count me in')).toHaveCount(0);
      await expect(log().locator('li.ch-msg')).toHaveCount(2);
      await expect(win.locator('section.chat .ch-main .ch-context')).toHaveCount(0);
      await expect(win.locator('.mode-rail .sync-status .t')).toHaveText('Connected', { timeout: 15000 });

      // Olga answers again: the count and the time of the last reply follow at once, with the dot for something new, and
      // the log doesn't move or count it as a new message below.
      const noon = await server.post(olga, ws.id, ws.general, 'Noon works', { root: root.messageId });
      await expect(summary.locator('.ch-replies-n')).toHaveText('3 replies', { timeout: 5000 });
      await expect(summary).toHaveClass(/has-new/);
      await expect(summary).toHaveAttribute('aria-label', /3 replies, some new/);
      await expect(message('Noon works')).toHaveCount(0);
      await expect(log().locator('li.ch-msg').last().locator('.ch-text')).toHaveText('Also, the office is closed on Monday');
      await expect(pane().locator('.ch-jump.is-down')).toBeHidden();
      // The first message is in view, so no pill points at it.
      await expect(pane().locator('.ch-jump.is-thread')).toBeHidden();
      // Reading the conversation reads the reply too, here and on the server (it has no row of its own to read).
      await expect.poll(() => serverRead(server, bart, ws.id, ws.general), { timeout: 15000 }).toBeGreaterThanOrEqual(noon.seq);
      await expect(roomRow(win, 'general')).not.toHaveClass(/is-unread/);
      // The dot stays for this visit, as the New line does; the thread shows the replies, and then it goes.
      await expect(summary).toHaveClass(/has-new/);
      await summary.click();
      await expect(threadLog().locator('li.ch-msg .ch-text')).toHaveText(['Plan for Friday: lunch at noon', 'I can bring snacks', 'Count me in', 'Noon works'], { timeout: 15000 });
      await expect(summary).not.toHaveClass(/has-new/);
    });
  });

  test.describe("Channels", () => {

    const pane = () => win.locator('section.chat');
    const title = () => pane().locator('.ch-main .ch-title');

    async function ready(person) {
      ({ app, win } = await launch(server, { dataDir }));
      await signIn(win, person);
      await openChat(win);
      await expect(roomRow(win, 'general')).toBeVisible({ timeout: 15000 });
    }

    async function makeChannel(name, { visibility = 'workspace' } = {}) {
      await win.locator('.sidebar [data-ch-side="channel-add"]').click();
      await menuItem(win, 'Make a channel').click();
      const dialog = dialogBox(win);
      await expect(dialog.locator('h2')).toHaveText('Make a channel');
      await dialog.locator('[name="name"]').fill(name);
      if (visibility === 'private') await dialog.locator('[name="visibility"][value="private"]').check();
      await dialog.locator('.buttons button').last().click();
      return dialog;
    }

    test("making a visible and a private channel; the private one asks who to add and stays out of Olga's directory", async () => {
      const { olga, bart, ws } = await twoPeople(server);
      await ready(bart);
      const dialog = await makeChannel('roadmap');
      await expect(win.locator('.scrim')).toHaveCount(0, { timeout: 15000 });
      await expect(title()).toHaveText('roadmap', { timeout: 15000 });
      await expect(roomRow(win, 'roadmap')).toHaveAttribute('aria-current', 'page');
      await expect(pane().locator('.ch-main .ch-meta')).toHaveText('1 member');

      // The same name again is refused under the field, and the dialog stays.
      await makeChannel('Roadmap');
      await expect(dialog.locator('[data-error="name"]')).toHaveText("There's already a channel with that name.", { timeout: 15000 });
      await dialog.locator('.buttons button').first().click();
      await expect(win.locator('.scrim')).toHaveCount(0);

      // A private channel opens on Add people, since nobody else is in it yet.
      await makeChannel('secret plans', { visibility: 'private' });
      await expect(title()).toHaveText('secret plans', { timeout: 15000 });
      await expect(pane().locator('.ch-main .ch-meta')).toHaveText('1 member · Private');
      const members = dialogBox(win);
      await expect(members.locator('h2')).toHaveText('Members of #secret plans', { timeout: 15000 });
      await expect(members.locator('.ch-sub')).toHaveText('Add people to #secret plans');
      await expect(members.locator('[data-pick] .ch-check-row', { hasText: 'Olga Owner' })).toBeVisible();
      await members.locator('.buttons button').last().click();
      await expect(win.locator('.scrim')).toHaveCount(0);
      // Its intro says who can read it: the people added, and the host, by its operator's name.
      await expect(pane().locator('.ch-main .ch-intro-title')).toHaveText('This is the start of #secret plans', { timeout: 15000 });
      await expect(pane().locator('.ch-main .ch-intro-line')).toContainText('Only people who are added, and Test operator, which hosts this workspace, can read it.');

      // Olga's directory has roadmap and not the private channel.
      const { channels } = await serverGet(server, olga, ws.id, '/channels');
      expect(channels.map((c) => c.name).sort()).toEqual(['general', 'roadmap']);
    });
  });

  test.describe("Direct messages", () => {

    const pane = () => win.locator('section.chat');
    const title = () => pane().locator('.ch-main .ch-title');

    async function ready(person, opts = {}) {
      ({ app, win } = await launch(server, { dataDir, ...opts }));
      await signIn(win, person);
      await openChat(win);
      await expect(roomRow(win, 'general')).toBeVisible({ timeout: 15000 });
    }

    async function threePeople() {
      const people = await twoPeople(server);
      const sanne = await server.seedAccount();
      const sanneMe = await server.seedMember(people.ws, sanne, 'Sanne');
      return { ...people, sanne, sanneMe };
    }

    test('New message starts a conversation with one person and with a group of three', async () => {
      const { olga, bart, ws, bartMe, sanneMe } = await threePeople();
      await ready(bart);

      await win.locator('.sidebar [data-ch-side="new-message"]').click();
      const dialog = dialogBox(win);
      await expect(dialog.locator('h2')).toHaveText('New message');
      await expect(dialog.locator('.ch-host')).toContainText('can read direct messages');
      const primary = dialog.locator('.buttons button').last();
      await expect(primary).toHaveText('Start conversation');
      await expect(primary).toBeDisabled();
      // Everyone else who is a full member, and nobody else: not Bart himself.
      await expect(dialog.locator('.ch-new-row .ch-person-name')).toHaveText(['Olga Owner', 'Sanne']);
      await expectBodyFits(dialog, '[name="to"]');
      await dialog.locator('[name="to"]').fill('olg');
      await expect(dialog.locator('.ch-new-row .ch-person-name')).toHaveText(['Olga Owner']);
      await win.keyboard.press('Enter');
      await expect(dialog.locator('.ch-to-chip .ch-to-name')).toHaveText(['Olga Owner']);
      await primary.click();
      await expect(win.locator('.scrim')).toHaveCount(0, { timeout: 15000 });
      await expect(title()).toHaveText('Olga Owner', { timeout: 15000 });
      await expect(roomRow(win, 'Olga Owner')).toHaveAttribute('aria-current', 'page');
      const one = (await serverDms(server, olga, ws.id)).find((d) => d.participants.length === 2);
      expect(one.participants.sort()).toEqual([ws.me.id, bartMe.id].sort());

      // Ctrl+N, two people, and Backspace takes the last one off again.
      await pane().locator('.ch-main .ch-input').click();
      await win.keyboard.press('Control+n');
      await expect(dialog.locator('h2')).toHaveText('New message');
      await dialog.locator('.ch-new-row', { hasText: 'Olga Owner' }).click();
      await dialog.locator('[name="to"]').fill('san');
      await win.keyboard.press('Enter');
      await expect(dialog.locator('.ch-to-chip .ch-to-name')).toHaveText(['Olga Owner', 'Sanne']);
      await win.keyboard.press('Backspace');
      await expect(dialog.locator('.ch-to-chip .ch-to-name')).toHaveText(['Olga Owner']);
      // With only Olga picked, her conversation exists: the button opens it.
      await expect(primary).toHaveText('Open conversation');
      await dialog.locator('.ch-new-row', { hasText: 'Sanne' }).click();
      await expect(primary).toHaveText('Start conversation');
      await primary.click();
      await expect(win.locator('.scrim')).toHaveCount(0, { timeout: 15000 });
      await expect(title()).toContainText('Olga Owner', { timeout: 15000 });
      await expect(title()).toContainText('Sanne');
      await expect(pane().locator('.ch-main [data-ch="members"]')).toBeVisible();
      const group = (await serverDms(server, olga, ws.id)).find((d) => d.participants.length === 3);
      expect(group.participants.sort()).toEqual([ws.me.id, bartMe.id, sanneMe.id].sort());
      expect(await win.locator('.sidebar .nav-section span').allTextContents()).toEqual(['Channels', 'Direct messages']);
    });
  });

  test.describe("Mention someone", () => {
    const path = require('path');
    const vectors = require(path.join(__dirname, '..', 'fixtures', 'chat-vectors.json'));

    const pane = () => win.locator('section.chat');
    const log = () => win.locator('section.chat .ch-main .ch-log');

    const message = (list, text) => list.locator('li.ch-msg').filter({ has: win.locator('.ch-text', { hasText: text }) });

    async function ready(person) {
      await signIn(win, person);
      await openChat(win);
      await expect(pane().locator('.ch-title')).toHaveText('general', { timeout: 15000 });
      await connected(win);
      await directoryIn(app, win);
    }

    async function write(text, { thread = false, send = true } = {}) {
      const input = composer(win, { thread });
      await input.click();
      await win.keyboard.type(text);
      if (send) await win.keyboard.press('Enter');
    }

    test('mentions of Zoë and Joël picked from the list reach the server with the byte ranges the vectors predict', async () => {
      const { olga, bart, ws } = await twoPeople(server);
      const zoe = await server.seedMember(ws, await server.seedAccount(), 'Zoë');
      const joel = await server.seedMember(ws, await server.seedAccount(), 'Joël');
      ({ app, win } = await launch(server, { dataDir }));
      await ready(bart);
      const picker = win.locator('.ch-suggest');
      await write('Hoi @Zo', { send: false });
      await expect(picker.locator('[role="option"] .mention-name').first()).toHaveText('Zoë', { timeout: 10000 });
      await expect(composer(win)).toHaveAttribute('aria-activedescendant', /.+/);
      await win.keyboard.press('Enter');
      await expect(picker).toHaveCount(0);
      await expect(composer(win).locator(`.ch-chip[data-member="${zoe.id}"]`)).toHaveText('@Zoë');
      await win.keyboard.type('en @Jo');
      await expect(picker.locator('[role="option"] .mention-name')).toHaveText(['Joël']);
      await win.keyboard.press('Tab');
      // The "!" takes the place of the space that came with the chip.
      await win.keyboard.type('!');
      const vector = vectors.mentions.find((v) => v.name === 'two names with accents');
      await expect(composer(win)).toHaveJSProperty('value', vector.text);
      await win.keyboard.press('Enter');
      const sent = message(log(), 'Hoi');
      await expect(sent).toHaveAttribute('data-seq', /^\d+$/, { timeout: 15000 });
      await expect(sent.locator('.ch-mention')).toHaveText(['@Zoë', '@Joël']);
      let stored;
      await expect
        .poll(async () => {
          stored = (await serverMessages(server, olga, ws.id, ws.general, vector.text))[0];
          return Boolean(stored);
        }, { timeout: 15000 })
        .toBe(true);
      const actors = [zoe.id, joel.id];
      expect(stored.mentions).toEqual(vector.bytes.map((m, i) => ({ actor: actors[i], start: m.start, end: m.end })));
    });
  });

  test.describe("Files, emoji and reactions", () => {
    const fs = require('fs');
    const path = require('path');
    const pane = () => win.locator('section.chat');

    const log = () => win.locator('section.chat .ch-main .ch-log');
    const message = (text) => messageRow(win, text);

    async function ready(person) {
      await signIn(win, person);
      await openChat(win);
      await expect(pane().locator('.ch-title')).toHaveText('general', { timeout: 15000 });
      await connected(win);
      await directoryIn(app, win);
    }

    async function write(text, { send = true } = {}) {
      await composer(win).click();
      await win.keyboard.type(text);
      if (send) await win.keyboard.press('Enter');
    }

    async function sentId(row) {
      await expect(row).toHaveAttribute('data-seq', /^\d+$/, { timeout: 15000 });
      return row.getAttribute('data-id');
    }

    test('a reaction from the hover bar shows as a chip, Olga’s arrives live, and a click takes yours back', async ({}, testInfo) => {
      const { olga, bart, ws, bartMe } = await twoPeople(server);
      const posted = await server.post(olga, ws.id, ws.general, 'Lunch at noon?');
      ({ app, win } = await launch(server, { dataDir }));
      await ready(bart);
      const row = message('Lunch at noon?');
      await expect(row).toBeVisible({ timeout: 15000 });

      // React on the hover bar opens the picker; a search and Enter pick the first match.
      await (await hoverTool(row, 'react')).click();
      const picker = win.locator('.ch-emoji');
      await expect(picker).toBeVisible();
      await expect(picker.locator('.ch-emoji-search')).toBeFocused();
      await expect(picker.locator('.ch-emoji-cell').first()).toBeVisible({ timeout: 10000 });
      await win.keyboard.type('thumbs up');
      await expect(picker.locator('.ch-emoji-head')).toHaveText('Search results');

      await win.keyboard.press('Enter');
      await expect(picker).toHaveCount(0);
      const thumbs = row.locator('.ch-react[data-emoji="👍"]');
      await expect(thumbs).toBeVisible();
      await expect(thumbs.locator('.ch-react-n')).toHaveText('1');
      await expect(thumbs).toHaveAttribute('aria-pressed', 'true');
      await expect(thumbs).toHaveAttribute('title', 'You reacted with 👍');
      await expect
        .poll(async () => (await serverMessage(server, olga, ws.id, ws.general, posted.messageId))?.reactions, { timeout: 15000 })
        .toEqual([{ emoji: '👍', actors: [bartMe.id] }]);

      // Olga's reactions arrive live: a new emoji makes a chip of its own, the same one counts up.
      await server.react(olga, ws.id, ws.general, posted.messageId, '🎉', true);
      const party = row.locator('.ch-react[data-emoji="🎉"]');
      await expect(party.locator('.ch-react-n')).toHaveText('1', { timeout: 15000 });
      await expect(party).toHaveAttribute('aria-pressed', 'false');
      await server.react(olga, ws.id, ws.general, posted.messageId, '👍', true);
      await expect(thumbs.locator('.ch-react-n')).toHaveText('2', { timeout: 15000 });
      await expect(thumbs).toHaveAttribute('title', 'You and Olga Owner reacted with 👍');
      await expect(row.locator('.ch-react')).toHaveCount(2);

      // A click on your chip takes your reaction back; Olga's stays.
      await thumbs.click();
      await expect(thumbs.locator('.ch-react-n')).toHaveText('1');
      await expect(thumbs).toHaveAttribute('aria-pressed', 'false');
      const sorted = (list) => (list || []).map((g) => `${g.emoji}=${g.actors.join(',')}`).sort();
      await expect
        .poll(async () => sorted((await serverMessage(server, olga, ws.id, ws.general, posted.messageId))?.reactions), { timeout: 15000 })
        .toEqual(sorted([
          { emoji: '👍', actors: [ws.me.id] },
          { emoji: '🎉', actors: [ws.me.id] }
        ]));

      // By keyboard: Tab from the focused row reaches its hover bar, and Escape closes the picker again.
      await row.focus();
      await win.keyboard.press('Tab');
      await expect(win.locator('section.chat .ch-main li.ch-msg:focus-within .ch-tools')).toBeVisible();
      const focused = await win.evaluate(() => document.activeElement?.closest('li.ch-msg')?.dataset.id || null);
      expect(focused).toBe(posted.messageId);
      await row.locator('[data-ch-tool="react"]').focus();
      await win.keyboard.press('Enter');
      await expect(picker).toBeVisible();
      await win.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
    });

    test('files from the picker and the clipboard upload in the tray, go with the message, and an image opens in the viewer', async ({}, testInfo) => {
      const { olga, bart, ws } = await twoPeople(server);
      ({ app, win } = await launch(server, { dataDir }));
      await ready(bart);
      const files = path.join(dataDir, 'attach');
      fs.mkdirSync(files, { recursive: true });
      const photo = path.join(files, 'photo.png');
      const plan = path.join(files, 'plan.pdf');
      fs.writeFileSync(photo, png(320, 200));
      fs.writeFileSync(plan, pdf('Plan'));

      // The picker path: Attach, then main's dialog answers with the two files.
      await pickNext(app, [photo, plan]);
      await pane().locator('.ch-main [data-ch-compose="attach"]').click();
      const items = tray(win).locator('.ch-tray-item');
      await expect(items).toHaveCount(2, { timeout: 15000 });
      await expect(tray(win).locator('.ch-tray-item.is-ready')).toHaveCount(2, { timeout: 20000 });
      await expect(tray(win).locator('.ch-tray-item.is-image img')).toHaveCount(1);
      await expect(tray(win).locator('.ch-tray-item.is-file .ch-file-name')).toHaveText('plan.pdf');
      await write('Here are the files', { send: false });

      await expect(pane().locator('.ch-main .ch-send')).toBeEnabled();
      await win.keyboard.press('Enter');
      await expect(tray(win)).toBeHidden();
      const row = message('Here are the files');
      const id = await sentId(row);
      await expect(row.locator('.ch-media .ch-img')).toHaveCount(1);
      await expect(row.locator('.ch-file .ch-file-name')).toHaveText('plan.pdf');
      await expect(row.locator('.ch-img')).toHaveClass(/is-loaded/, { timeout: 15000 });
      await expect.poll(async () => (await serverMessage(server, olga, ws.id, ws.general, id))?.attachments?.map((f) => f.name), { timeout: 15000 }).toEqual(['photo.png', 'plan.pdf']);
      const sent = await serverMessage(server, olga, ws.id, ws.general, id);
      expect(sent.attachments[0]).toMatchObject({ type: 'image/png', width: 320, height: 200 });

      // The clipboard: a pasted image with no text is a message of its own.
      await pasteFile(win, { name: 'pasted.png', type: 'image/png', bytes: png(64, 48, [31, 157, 92]) });
      await expect(tray(win).locator('.ch-tray-item.is-ready')).toHaveCount(1, { timeout: 20000 });
      await composer(win).focus();
      await win.keyboard.press('Enter');
      await expect(tray(win)).toBeHidden();
      await expect.poll(async () => (await serverMessages(server, olga, ws.id, ws.general)).filter((e) => (e.attachments || []).some((f) => f.name === 'pasted.png')).length, { timeout: 15000 }).toBe(1);
      await expect(log().locator('li.ch-msg .ch-img')).toHaveCount(2, { timeout: 15000 });

      // The viewer: the image at fit size, its name, Open and Save; Escape closes it.
      await row.locator('.ch-img').click();
      const viewer = win.locator('.ch-viewer');
      await expect(viewer).toBeVisible();
      await expect(viewer.locator('.ch-viewer-name')).toHaveText('photo.png');
      await expect(viewer.locator('.ch-viewer-stage')).toHaveClass(/is-loaded/, { timeout: 15000 });
      await expect(viewer.locator('[data-viewer="open"]')).toBeVisible();
      await expect(viewer.locator('[data-viewer="save"]')).toBeVisible();

      await win.keyboard.press('Escape');
      await expect(viewer).toHaveCount(0);
    });
  });

  test.describe("Channel agents", () => {
    const fs = require('fs');
    const path = require('path');
    const pane = () => win.locator('section.chat');

    const toast = () => win.locator('#toast');
    const picker = () => win.locator('.ch-suggest');

    let saves = 0;

    async function saveConfig(step) {
      const open = await step
        .locator('[data-elsewhere]')
        .evaluate((d) => d.open)
        .catch(() => true);
      if (!open) await step.locator('[data-elsewhere] summary').click();
      const file = path.join(dataDir, `saved-${++saves}.json`);
      await app.evaluate((_e, f) => {
        global.__semAgentRunAnswer = 'save';
        global.__semAgentRunSaveTo = f;
        global.__semAgentRunAsked = [];
      }, file);
      await app.evaluate(({ clipboard }) => clipboard.writeText(''));
      await step.locator('[data-copy-config]').click();
      await expect(toast()).toHaveText('Config saved');
      const asked = await app.evaluate(() => global.__semAgentRunAsked);
      expect(asked.map((q) => q.kind)).toEqual(['export']);
      expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('');
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }

    async function ready(person, { fake = false } = {}) {
      ({ app, win } = await launch(server, { dataDir, env: fake ? { SEM_AGENT_FAKE: '1' } : {} }));
      await signIn(win, person);
      await openChat(win);
      await expect(roomRow(win, 'general')).toBeVisible({ timeout: 15000 });
      await connected(win);
      await directoryIn(app, win);
    }

    test('the key step starts on the ready default agent and adds the new agent to the channel on screen, where it shows as not connected until its runner reaches the server', async () => {
      const { bart, ws } = await twoPeople(server);
      await ready(bart, { fake: true });
      await win.evaluate(() => window.mail.call('agentUpdateConfig', { defaultAgent: 'codex' }));

      await workspaceMenu(win, 'Agents');
      const list = dialogBox(win);
      await expect(list.locator('[data-agents] .ch-agents-none')).toHaveText('No agents yet.', { timeout: 15000 });
      await list.locator('[data-add-agent]').click();
      const form = dialogBox(win);
      await form.locator('[name="name"]').fill('Helper');
      await form.locator('[name="answers"][value="everyone"]').check();
      await form.locator('.buttons button').last().click();
      const step = dialogBox(win);
      await expect(step.locator('h2')).toHaveText('Connect Helper', { timeout: 15000 });
      // The default agent comes first among the ready ones.
      await expect(step.locator('[name="use"] option')).toHaveText(['Codex', 'OpenClaw', 'Claude Code', 'A program of my own']);
      await step.locator('[data-elsewhere] summary').click();
      expect(JSON.parse(await step.locator('[name="config"]').inputValue()).backend).toEqual({ type: 'codex' });
      await expect(step.locator('.ch-agent-join .ch-check-label')).toHaveText('Add Helper to #general');
      await expect(step.locator('[name="join"]')).toBeChecked();
      const { key } = await saveConfig(step);
      await step.locator('.buttons button').last().click();
      await expect(list.locator('[data-agent-row]', { hasText: 'Helper' }).locator('.ch-agent-meta')).toHaveText('Made by Bart · Answers everyone · Not connected yet', { timeout: 15000 });
      await list.locator('.buttons button').last().click();
      await expect(win.locator('.scrim')).toHaveCount(0);

      // Done added Helper to general, as the channel says.
      await expect(pane().locator('.ch-main .ch-meta')).toHaveText('2 members · 1 agent', { timeout: 15000 });
      await expect(pane().locator('.ch-main')).toContainText('Bart added Helper');
      // The mention list says its runner never connected.
      await composer(win).click();
      await win.keyboard.type('@Hel');
      await expect(picker().locator('[role="option"] .mention-note')).toHaveText(['Not connected yet'], { timeout: 15000 });
      await win.keyboard.press('Escape');
      await win.keyboard.press('Control+A');
      await win.keyboard.press('Backspace');
      // Its runner reaches the server with the key: the channel's Members says when.
      expect((await server.agentCall(key, 'GET', `/v1/workspaces/${ws.id}/agents/me`)).status).toBe(200);
      await roomMenu(win, 'Members');
      await expect(dialogBox(win).locator('[data-people] .ch-agent-meta')).toHaveText('Made by Bart · Answers everyone · Last active 1 minute ago', { timeout: 15000 });
    });
  });
});

test.describe("Account codes", () => {
  const { tempDir, removeDir } = require('../tmp');
  skipWithoutServer();
  const PASSWORD = 'a long enough password';
  let app;
  let win;
  let dataDir;

  async function launch(serverUrl, { demo = true, size = [1400, 950] } = {}) {
    dataDir = tempDir('rukoo-codes-e2e-');
    app = await launchElectron(dataDir, { keyring: true, env: { SEM_CHAT_FAST: '1', RUKOO_ACCOUNT_SERVER: serverUrl } });
    win = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), size);
    await win.waitForSelector('.provider-grid');
    if (demo) {
      await win.click('[data-s="demo"]');
      await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
    }
  }

  async function finish() {
    await closeApp(app);
    app = null;
    removeDir(dataDir);
  }

  const page = () => win.locator('.page.settings');
  const shot = (testInfo, name) => win.screenshot({ path: testInfo.outputPath(`${name}.png`) });

  async function openForm(view) {
    await win.click('[data-action="settings"]');
    await page().locator('[data-section="accounts"]').click();
    await page().locator('[data-a="rukoo"]').click();
    await expect(page().locator('h1')).toHaveText(/Rukoo account|Rukoo-account/);
    await page().locator(`[data-a="rukoo-go:${view}"]`).click();
    return page().locator(`form[data-form="${view}"]`);
  }

  async function fillSignUp(form, email) {
    await form.locator('[name="email"]').fill(email);
    await form.locator('[name="password"]').fill(PASSWORD);
    await form.locator('[name="repeat"]').fill(PASSWORD);
    await form.locator('[name="understand"]').check();
  }

  test.describe('Settings', () => {
    let server;

    test.beforeEach(async () => {
      server = await startServer({ vars: { SIGNUPS: 'verified' }, mail: true });
      await launch(server.url);
      // Dark, whatever the system says, so the captures named dark are.
      await win.evaluate(() => window.mail.call('updateSettings', { theme: 'dark' }));
    });

    test.afterEach(async () => {
      await finish();
      await server.close();
    });

    test('a sign-up asks for the emailed code, keeps the form, refuses a wrong code and takes the right one', async ({}, testInfo) => {
      const form = await openForm('rukoo-signup');
      await expect(form.locator('label', { has: win.locator('[name="invite"]') })).toContainText('Invite code (optional)');
      await expect(form).toContainText('Without one, Rukoo emails you a code to check your address.');
      await fillSignUp(form, 'New@Example.com');
      await form.locator('button[type=submit]').click();
      const step = form.locator('[data-code-step]');
      await expect(step.locator('[data-code-sent]')).toHaveText('We sent a code to new@example.com.', { timeout: 15000 });
      await expect(form.locator('[name="emailCode"]')).toBeFocused();
      // Nothing typed before the step is lost.
      await expect(form.locator('[name="email"]')).toHaveValue('New@Example.com');
      await expect(form.locator('[name="password"]')).toHaveValue(PASSWORD);
      await expect(form.locator('[name="understand"]')).toBeChecked();
      await expect(step.locator('[data-code-resend]')).toBeDisabled();
      await expect(step.locator('[data-code-resend]')).toHaveText(/^New code in \d+ seconds?$/);

      await form.locator('button[type=submit]').click();
      await expect(form.locator('[data-error]')).toHaveText('Enter the code from the email.');
      const code = (await server.mail.next('new@example.com')).code;
      await form.locator('[name="emailCode"]').fill(code === '000000' ? '111111' : '000000');
      await form.locator('button[type=submit]').click();
      await expect(form.locator('[data-error]')).toHaveText('That code is wrong. You can try 4 more times.', { timeout: 15000 });

      await form.locator('[name="emailCode"]').fill('12 34');
      await form.locator('button[type=submit]').click();
      await expect(form.locator('[data-error]')).toHaveText('Enter the 6-digit code, or paste the long code from the email.', { timeout: 15000 });

      await form.locator('[name="emailCode"]').fill(code);
      await form.locator('button[type=submit]').click();
      const dialog = win.locator('.scrim .dialog');
      await expect(dialog.locator('h2')).toHaveText('Save your recovery key', { timeout: 20000 });
      await dialog.locator('.buttons button', { hasText: 'I saved it' }).click();
      await expect(page()).toContainText('new@example.com', { timeout: 15000 });

    });
  });
});
