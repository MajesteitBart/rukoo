'use strict';
const { test, expect, launchElectron, firstWindow, chooseDemo, writeSettings, closeApp, afterListRedraw, english } = require('./helpers');

english('with the sidebar folded the list title opens the views, folders and accounts, and New message sits beside it', async ({ desktop: { app, win } }) => {
  const shell = win.locator('.shell'); const head = win.locator('.list-head');
  const trigger = head.locator('[data-action="view-menu"]'); const newMessage = head.locator('[data-action="compose"]');
  const menu = win.locator('.menu');
  const row = (name) => menu.locator('button').filter({ has: win.locator('.ml').getByText(name, { exact: true }) });

  // Beside the sidebar the title is a plain heading, and New message stays in the sidebar.
  await expect(head.locator('h1')).toHaveText('Inbox');
  await expect(trigger).toHaveCount(0);
  await expect(newMessage).toHaveCount(0);
  const indent = (el) => el.evaluate((node) => node.getBoundingClientRect().left - node.closest('.listpane').getBoundingClientRect().left);
  const plain = await indent(head.locator('h1'));

  // Folded, the title opens a menu, with its name where the plain heading had it, and New message sits before Sync.
  // The sidebar glides shut first, and the workspace with it; the nav card ends as its 60px rail.
  await win.locator('.sidebar-head [data-action="collapse"]').click();
  await expect(shell).toHaveClass(/\bcollapsed\b/);
  await expect.poll(async () => (await win.locator('.nav-shell').boundingBox()).width).toBe(60);
  await expect(trigger).toBeVisible();
  await expect(head.locator('h1')).toHaveText('Inbox');
  await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
  await expect(trigger).toHaveAttribute('title', 'Folders');
  expect(Math.abs((await indent(trigger.locator('.list-title-text'))) - plain)).toBeLessThanOrEqual(0.5);
  expect(await head.locator('.icon-btn').evaluateAll((els) => els.map((el) => el.dataset.action))).toEqual(['compose', 'sync', 'list-more']);

  // The menu holds the sidebar's views with the current one marked, then the account's own folders.
  await trigger.click();
  await expect(menu).toBeVisible();
  for (const name of ['Inbox', 'Starred', 'Drafts', 'Sent', 'Invoices', 'Travel']) await expect(row(name)).toHaveCount(1);
  await expect(row('Inbox')).toHaveAttribute('aria-current', 'true');
  await expect(menu.locator('.menu-heading')).toHaveText(['Folders']);
  const box = await menu.boundingBox(); const at = await trigger.boundingBox();
  expect(Math.abs(box.x - at.x)).toBeLessThanOrEqual(1);

  // Escape gives the focus back to the title; Tab goes back to it and on to New message.
  await win.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await win.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await win.keyboard.press('Tab');
  await expect(menu).toHaveCount(0);
  await expect(newMessage).toBeFocused();

  // A view and a folder switch the list while the sidebar stays folded; the menu marks the new place.
  await trigger.click();
  await row('Drafts').click();
  await expect(head.locator('h1')).toHaveText('Drafts');
  await expect(shell).toHaveClass(/\bcollapsed\b/);
  await expect(win.locator('.list-scroll')).toBeFocused();
  await trigger.click();
  await expect(row('Drafts')).toHaveAttribute('aria-current', 'true');
  await row('Invoices').click();
  await expect(head.locator('h1')).toHaveText('Invoices');

  // Searching, the title names the results and opens nothing.
  await win.locator('#search').fill('Thursday');
  await expect(head.locator('h1')).toHaveText('Search results');
  await expect(trigger).toHaveCount(0);
  await win.click('[data-action="search-clear"]');
  await expect(trigger).toBeVisible();

  // New message opens the composer.
  await newMessage.click();
  await expect(win.locator('.composer .editor')).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(win.locator('.composer')).toHaveCount(0, { timeout: 10000 });

  // With a second account the menu lists the accounts too, and switches between them.
  await app.evaluate(async () => {
    const engine = global.__semEngine; const first = engine.accounts[0];
    await engine.finishAdd({ ...first, id: 'second-demo', email: 'work@example.com', label: 'work@example.com', name: 'Work', color: '#e0a03c', createdAt: Date.now() });
  });
  await expect(trigger).toHaveAttribute('title', 'Folders and accounts');
  await trigger.click();
  await expect(menu.locator('.menu-heading')).toHaveText(['Folders', 'Accounts']);
  await expect(menu.locator('.ms', { hasText: 'work@example.com' })).toHaveCount(1);
  await row('All accounts').click();
  await expect(head.locator('h1')).toHaveText('Inbox');
  await expect(head.locator('.sub')).toContainText('All accounts');
  await trigger.click();
  await expect(row('All accounts')).toHaveAttribute('aria-current', 'true');
  await expect(menu.locator('.menu-heading')).toHaveText(['Accounts']);
  await win.keyboard.press('Escape');

  // Expanded again, the title is plain and New message leaves the head.
  await win.locator('.mode-rail [data-action="collapse"]').click();
  await expect(shell).not.toHaveClass(/\bcollapsed\b/);
  await expect(trigger).toHaveCount(0);
  await expect(newMessage).toHaveCount(0);
});

test.describe("Inbox and message actions", () => {
  const fs = require('fs');
  const path = require('path');
  const { seed } = require('../../src/main/demo');
  let app;
  let win;
  let dataDir;

  test.beforeEach(async ({ profile }) => {
    dataDir = profile;
    // Keep the existing Dutch interaction suite as coverage for the supported Dutch locale.
    writeSettings(dataDir, { language: 'nl' });
    // A demo account made in Dutch gets Dutch sample mail. These tests name the English sample mail, so the profile
    // starts with it, like a profile made in English and then switched to Dutch.
    fs.writeFileSync(path.join(dataDir, 'data', 'demo-server.json'), JSON.stringify(seed(Date.now(), 'en')));
    app = await launchElectron(dataDir);
    win = await firstWindow(app, [1500, 950]);
    await chooseDemo(win);
  });

  test.afterEach(() => closeApp(app));
  const item = (text) => win.locator('.item', { hasText: text }).first();

  async function composer(trigger) {
    await trigger();
    await win.waitForSelector('.composer .editor');
    return win;
  }

  const composerGone = () => expect(win.locator('.composer')).toHaveCount(0, { timeout: 10000 });

  test('first run shows the demo inbox with the newest message open, still unread', async () => {
    await expect(win.locator('.list-title h1')).toHaveText('Postvak IN');
    await expect(win.locator('.list-title .sub')).toContainText('demo@example.com');
    await expect(win.locator('.reader-subject')).toHaveText('Traffic fines in 2027: what you will pay');
    await expect(item('ANWB Newsletter')).toHaveClass(/unread/);
    await expect(win.locator('.nav-item.active .count')).toHaveText('7');
    await expect(win.locator('.group-head').first()).toContainText('Vandaag');
    await expect(win.locator('.sync-status')).toContainText('bijgewerkt');
  });

  test('opening a message renders it and marks it read', async () => {
    await item('ANWB Newsletter').click();
    await expect(win.frameLocator('.mail-frame').locator('h1')).toContainText('low sun');
    await expect(item('ANWB Newsletter')).not.toHaveClass(/unread/);
    await expect(item('ANWB Newsletter')).toHaveClass(/selected/);
    await expect(win.locator('.nav-item.active .count')).toHaveText('6');
    await expect(win.locator('.msg-from')).toContainText('newsletter@anwb.nl');
    await expect(win.locator('.to-summary')).toHaveText('aan mij');
    await win.click('[data-reader="next"]');
    await expect(win.locator('.reader-subject')).toContainText('music industry');
  });

  test('the reader displays incoming HTML with scripts and forms disabled', async () => {
    await app.evaluate(async () => {
      const engine = global.__semEngine;
      const mail = ['From: Demo <sender@example.test>', 'To: demo@example.com',
        'Subject: Reader sandbox check', 'Content-Type: text/html; charset=utf-8', '',
        '<p>Meeting agenda</p><form><input name="reply"></form>'].join('\r\n');
      await engine.session(engine.accounts[0]).append('INBOX', Buffer.from(mail));
      await engine.syncAll();
    });
    await item('Reader sandbox check').click();
    const frame = win.frameLocator('.mail-frame');
    await expect(frame.getByText('Meeting agenda')).toBeVisible();
    await expect(frame.locator('form')).toHaveCount(0);
    const permissions = (await win.locator('.mail-frame').getAttribute('sandbox')).split(/\s+/);
    expect(permissions).not.toContain('allow-scripts');
    expect(permissions).not.toContain('allow-forms');
  });

  test('every email has its own row until stacks are turned on, and then unread mail still does', async () => {
    // By default, the four emails in a row from Vandebron No Reply each have a row.
    for (const subject of ['Your password has changed', 'Your sign-in details have been updated', 'How to change your My Vandebron password', 'Failed sign-in attempt'])
      await expect(item(subject)).toBeVisible();
    await expect(win.locator('.stack-btn')).toHaveCount(0);

    await win.click('[data-action="settings"]');
    await win.click('[data-section="mail"]');
    await expect(win.locator('[data-a="toggle:stackSenders"] .title')).toHaveText('Gelezen mail per afzender groeperen');
    await win.click('[data-a="toggle:stackSenders"]');
    await expect(win.locator('[data-a="toggle:stackSenders"] .switch')).toHaveClass(/on/);
    await win.click('[data-a="back"]');

    // The unread one keeps its row; the three read ones after it fold into one.
    await expect(item('Your password has changed').locator('.stack-btn')).toHaveCount(0);
    const head = item('Your sign-in details have been updated');
    await expect(head.locator('.stack-btn')).toHaveText('+2');
    await expect(win.locator('.item', { hasText: 'Failed sign-in attempt' })).toHaveCount(0);
    await head.locator('.stack-btn').click();
    await expect(item('Failed sign-in attempt')).toBeVisible();
    await head.locator('.stack-btn').click();
    await expect(win.locator('.item', { hasText: 'Failed sign-in attempt' })).toHaveCount(0);

    // Mail marked unread leaves the stack, so the stack can't hide it.
    await win.evaluate(async () => {
      const list = await window.mail.call('list', { scope: 'all', view: 'inbox' });
      const m = list.find((x) => x.subject.startsWith('Failed sign-in attempt'));
      await window.mail.call('setFlags', m.id, { unread: true });
    });
    await expect(item('Failed sign-in attempt')).toBeVisible();
    await expect(win.locator('.stack-btn')).toHaveCount(0);
  });

  test('related emails under the open email open the rest of the conversation', async () => {
    await item('Call on Thursday').click();
    const related = win.locator('.reader .related');
    await expect(related.locator('.rel-toggle')).toHaveText('1 gerelateerde e-mail');
    const answer = related.locator('.rel');
    await expect(answer.locator('.rel-who')).toHaveText('Jij');
    await expect(answer.locator('.rel-text')).toContainText('Thursday at 10:00 works for me');
    await expect(answer.locator('.pill')).toHaveText('Verzonden');

    // The answer is in Sent, which the list doesn't show; it opens in the reading pane all the same.
    await answer.click();
    await expect(win.locator('.reader-subject')).toHaveText('Re: Call on Thursday');
    await expect(win.locator('.list-scroll .item.selected')).toHaveCount(0);
    const back = related.locator('.rel', { hasText: 'Sanne de Vries' });
    await expect(back.locator('.pill')).toHaveText('Postvak IN');
    await back.click();
    await expect(win.locator('.reader-subject')).toHaveText('Call on Thursday');
    await expect(item('Call on Thursday')).toHaveClass(/selected/);

    // Folded away, the list stays folded for the next email too.
    await related.locator('.rel-toggle').click();
    await expect(related).toHaveClass(/closed/);
    await expect(related.locator('.rel-toggle')).toHaveAttribute('aria-expanded', 'false');
    await item('Re: Dinner on Saturday').click();
    await expect(win.locator('.reader-subject')).toHaveText('Re: Dinner on Saturday');
    await expect(related).toHaveClass(/closed/);
    await related.locator('.rel-toggle').click();
    await expect(related.locator('.rel')).toContainText('Saturday works for me too');

    // Mail without a conversation has no section.
    await item('Bencompare').click();
    await expect(win.locator('.reader-subject')).toHaveText('Sign in to Bencompare');
    await expect(related).toHaveCount(0);

    // Opening a related email lets go of a checked one, so Delete removes the email on screen.
    await item('Call on Thursday').click();
    await item('Call on Thursday').locator('[data-check]').click();
    await expect(item('Call on Thursday')).toHaveClass(/checked/);
    await related.locator('.rel').click();
    await expect(win.locator('.reader-subject')).toHaveText('Re: Call on Thursday');
    await expect(win.locator('.list-scroll .item.checked')).toHaveCount(0);
    await win.keyboard.press('Delete');
    const inTrash = () => win.evaluate(async () => (await window.mail.call('list', { scope: 'all', view: 'trash' })).map((m) => m.subject));
    await expect.poll(inTrash).toContain('Re: Call on Thursday');
    expect(await inTrash()).not.toContain('Call on Thursday');
    await expect(item('Call on Thursday')).toBeVisible();

    // A long conversation shows four rows, and the rest on request with the keyboard on the first new row.
    await app.evaluate(() => {
      const engine = global.__semEngine;
      engine.related = (id) => engine.listMessages({ view: 'inbox' }).filter((m) => m.id !== id).slice(0, 7);
    });
    await item('Call on Thursday').click();
    await expect(related.locator('.rel-toggle')).toHaveText('7 gerelateerde e-mails');
    await expect(related.locator('.rel')).toHaveCount(4);
    await related.locator('.rel-more').click();
    await expect(related.locator('.rel')).toHaveCount(7);
    await expect(related.locator('.rel').nth(4)).toBeFocused();
    await expect(related.locator('.rel-more')).toHaveCount(0);
  });

  test('delete moves to Prullenbak and can be undone', async () => {
    await item('Bencompare').click();
    await win.click('[data-reader="delete"]');
    await expect(win.locator('#toast')).toContainText('Prullenbak');
    await expect(win.locator('.item', { hasText: 'Bencompare' })).toHaveCount(0);
    await win.click('#toast button:has-text("Ongedaan maken")');
    await expect(win.locator('#toast')).toContainText('Teruggezet');
    await expect(item('Bencompare')).toBeVisible();
    await expect(win.locator('.reader-subject')).toHaveText('Sign in to Bencompare');
    await win.click('[data-reader="delete"]');
    await win.click('[data-view="trash"]');
    await expect(item('Bencompare')).toBeVisible();
  });

  test('archive from the toolbar, undo with Ctrl+Z', async () => {
    await item('Bencompare').click();
    await win.click('[data-reader="archive"]');
    await expect(win.locator('#toast')).toContainText('Archief');
    await expect(win.locator('.item', { hasText: 'Bencompare' })).toHaveCount(0);
    await win.locator('.list-scroll').focus();
    await win.keyboard.press('Control+z');
    await expect(item('Bencompare')).toBeVisible();
  });

  test('a reopened draft cannot restyle or cover the app', async () => {
    const state = await win.evaluate(() => window.mail.call('state'));
    await win.evaluate(
      (accountId) =>
        window.mail.call('saveDraft', {
          accountId,
          to: ['a@example.com'],
          subject: 'Malicious draft',
          html: '<sty<style></style>le>body{display:none}</style><div class="page scrim" style="position:fixed;inset:0;background:red">X</div><p>text</p>'
        }),
      state.accounts[0].id
    );
    await win.click('[data-view="drafts"]');
    await item('Malicious draft').click();
    await expect(win.locator('[data-reader="edit"]')).toBeVisible();
    const c = await composer(() => win.click('[data-reader="edit"]'));
    await expect(c.locator('.compose .editor')).toContainText('text');
    await expect(c.locator('.compose .editor style')).toHaveCount(0);
    await expect(c.locator('.compose .editor .scrim')).toHaveCount(0);
    const fixed = await c.locator('.compose .editor div').first().evaluate((el) => getComputedStyle(el).position);
    expect(fixed).not.toBe('fixed');
    await expect(c.locator('.sidebar')).toBeVisible();
    await expect(c.locator('[data-c="send"]')).toBeVisible();
  });

  test('search filters the list; Escape clears it', async () => {
    await win.fill('#search', 'password');
    await expect(win.locator('.item')).toHaveCount(3);
    await expect(win.locator('.list-title h1')).toHaveText('Zoekresultaten');
    await win.keyboard.press('Escape');
    await expect(win.locator('.list-title h1')).toHaveText('Postvak IN');
  });

  test('keyboard: arrows navigate, Ctrl+N composes, Escape closes', async () => {
    await win.locator('.list-scroll').focus();
    await win.keyboard.press('ArrowDown');
    await expect(win.locator('.reader-subject')).toContainText('music industry');
    await win.keyboard.press('ArrowUp');
    await expect(win.locator('.reader-subject')).toHaveText('Traffic fines in 2027: what you will pay');
    await win.keyboard.press('Shift+ArrowDown');
    await expect(win.locator('.sel-count')).toHaveText('2 geselecteerd');
    await win.keyboard.press('Escape');
    await expect(win.locator('.list-tools.selecting')).toHaveCount(0);
    await composer(() => win.keyboard.press('Control+n'));
    await win.keyboard.press('Escape');
    await composerGone();
  });
});

test.describe("Inbox categories", () => {

  let app;
  let win;
  let dataDir;

  async function launch() {
    // No account server: categories work without one, on this computer.
    app = await launchElectron(dataDir, { keyring: true, env: { RUKOO_ACCOUNT_SERVER: 'http://127.0.0.1:9' } });
    win = await firstWindow(app, [1500, 950]);
  }

  test.beforeEach(async ({ profile }) => {
    dataDir = profile;
    await launch();
    await chooseDemo(win);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 950));
  });

  test.afterEach(async () => {
    await closeApp(app);
  });
  const settings = () => win.locator('.page.settings');

  const tabs = () => win.locator('.nav-item.nav-sub .label');
  const inboxRow = () => win.locator('.nav-item[data-view="inbox"]:not(.nav-sub)');

  async function turnOn() {
    await win.click('[data-action="settings"]');
    // Settings opens on General; Inbox categories is in the Mail section.
    await settings().locator('[data-section="mail"]').click();
    await expect(settings().locator('[data-a="categories"] .value')).toHaveText('Off');
    await settings().locator('[data-a="categories"]').click();
    await expect(settings().locator('h1')).toHaveText('Inbox categories');
    await settings().locator('[data-a="cat-toggle"]').click();
    await expect(settings().locator('.cat-row')).toHaveCount(5);
  }

  async function closeSettings() {
    while (await settings().count()) await settings().locator('[data-a="back"]').click();
  }

  test('turning categories on puts them under Inbox, and each shows its mail', async () => {
    await expect(win.locator('.nav-item.nav-sub')).toHaveCount(0);
    await turnOn();
    await expect(settings().locator('.settings-text').first()).toContainText('These stay on this computer');
    await closeSettings();

    await expect(tabs()).toHaveText(['Needs you', 'To read', 'Money', 'Updates', 'Promotions']);
    await win.locator('.nav-item.nav-sub', { hasText: 'Promotions' }).click();
    await expect(win.locator('.nav-item.nav-sub.active')).toContainText('Promotions');
    await expect(win.locator('.list-title h1')).toHaveText('Promotions');
    const promotions = win.locator('.list-scroll .item');
    await expect(promotions.filter({ hasText: 'ANWB Newsletter' })).toHaveCount(1);
    await expect(promotions.filter({ hasText: 'Forward Future' })).toHaveCount(1);
    await expect(promotions.filter({ hasText: 'Sanne de Vries' })).toHaveCount(0);

    // A selection stays with its category: switching clears it, so no action reaches emails out of sight.
    await win.locator('.list-scroll .item', { hasText: 'Forward Future' }).click({ modifiers: ['ControlOrMeta'] });
    await expect(win.locator('.list-tools.selecting')).toBeVisible();
    await win.locator('.nav-item.nav-sub', { hasText: 'To read' }).click();
    await expect(win.locator('.list-tools.selecting')).toHaveCount(0);
    await expect(win.locator('.list-scroll .empty')).toContainText('Nothing in To read');
    await inboxRow().click();
    await expect(win.locator('.list-scroll .item').filter({ hasText: 'Sanne de Vries' })).toHaveCount(1);

    // A category picked during a search ends the search and shows that category's mail.
    await win.fill('#search', 'contract');
    await expect(win.locator('.list-scroll .item').filter({ hasText: 'ANWB Newsletter' })).toHaveCount(0);
    await win.locator('.nav-item.nav-sub', { hasText: 'Promotions' }).click();
    await expect(win.locator('#search')).toHaveValue('');
    await expect(win.locator('.list-title h1')).toHaveText('Promotions');
    await expect(win.locator('.list-scroll .item').filter({ hasText: 'ANWB Newsletter' })).toHaveCount(1);
    await expect(win.locator('.list-scroll .item').filter({ hasText: 'Sanne de Vries' })).toHaveCount(0);

    // Nothing moved on the server: the demo inbox holds the same messages.
    const inbox = await win.evaluate(() => window.mail.call('list', { scope: 'all', view: 'inbox' }).then((l) => l.length));
    expect(inbox).toBeGreaterThan(10);
  });

  test('an email moves to another category, and its sender follows on request', async () => {
    await turnOn();
    await closeSettings();
    await win.locator('.nav-item.nav-sub', { hasText: 'Promotions' }).click();
    await win.locator('.list-scroll .item', { hasText: 'ANWB Newsletter' }).click({ button: 'right' });
    await win.locator('.menu button', { hasText: 'Move to category' }).click();
    await win.locator('.scrim .radio-row', { hasText: 'To read' }).click();
    await expect(win.locator('#toast')).toContainText('Moved to To read');
    await expect(win.locator('.list-scroll .item', { hasText: 'ANWB Newsletter' })).toHaveCount(0);
    // Ctrl+Z undoes things elsewhere; it doesn't send the sender's future mail there too.
    await win.locator('.list-scroll').focus();
    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await expect(win.locator('#toast')).toContainText('Moved to To read');
    await expect(win.locator('#toast')).toHaveClass(/show/);
    await win.locator('#toast button', { hasText: 'Also future mail' }).click();
    await expect(win.locator('#toast')).toContainText('Mail from ANWB Newsletter goes to To read from now on');

    await win.locator('.nav-item.nav-sub', { hasText: 'To read' }).click();
    await expect(win.locator('.list-scroll .item', { hasText: 'ANWB Newsletter' })).toHaveCount(1);

    // Several selected and moved away: the selection doesn't keep them out of sight.
    await win.locator('.nav-item.nav-sub', { hasText: 'Promotions' }).click();
    await win.locator('.list-scroll .item', { hasText: 'Forward Future' }).click({ modifiers: ['ControlOrMeta'] });
    await win.locator('[data-bulk="more"]').click();
    await win.locator('.menu button', { hasText: 'Move to category' }).click();
    await win.locator('.scrim .radio-row', { hasText: 'Updates' }).click();
    await expect(win.locator('.list-scroll .item', { hasText: 'Forward Future' })).toHaveCount(0);
    await expect(win.locator('.list-tools.selecting')).toHaveCount(0);
    await win.locator('.nav-item.nav-sub', { hasText: 'To read' }).click();

    await win.click('[data-action="settings"]');
    await settings().locator('[data-section="mail"]').click();
    await settings().locator('[data-a="categories"]').click();
    const rule = settings().locator('.row', { hasText: 'newsletter@anwb.nl' });
    await expect(rule).toContainText('Goes to To read');
    await rule.click();
    await win.locator('.scrim .buttons button', { hasText: 'Delete' }).click();
    await expect(settings().locator('.row', { hasText: 'newsletter@anwb.nl' })).toHaveCount(0);
  });
});

test.describe("Filtered messages", () => {

  let app;
  let win;

  test.use({ desktopOptions: { settings: { language: 'en' } } });

  test.beforeEach(async ({ desktop }) => { ({ app, win } = desktop); });
  const item = (text) => win.locator('.list-scroll .item', { hasText: text }).first();

  const subject = () => win.locator('.reader-subject');
  const dropped = () => win.locator('.reader .reader-dropped');

  const banner = () => win.locator('.reader .reader-outside');
  const empty = () => win.locator('.list-scroll .empty');

  const refreshed = () => afterListRedraw(win, () => app.evaluate(() => global.__semEngine.emit('updated')));

  test('a search that leaves the open email out clears the reader and names it; Show it anyway opens it under a banner', async () => {
    await item('Call on Thursday').click();
    await expect(subject()).toHaveText('Call on Thursday');
    await win.fill('#search', 'quarterly zeppelin');

    // The list says where it looked and for what, with the way to look further.
    await expect(empty().locator('.t')).toHaveText('No results in Inbox');
    await expect(empty().locator('.h')).toHaveText('Nothing in Inbox matches "quarterly zeppelin".');
    await expect(empty().locator('[data-action="search-everywhere"]')).toHaveText('Search all folders');
    // The reader agrees: no email, no toolbar, and the one it let go of by name.
    await expect(dropped().locator('.t')).toHaveText('No email open');
    await expect(dropped().locator('.h')).toHaveText('The email you had open, "Call on Thursday", isn\'t in these results.');
    await expect(subject()).toHaveCount(0);
    await expect(win.locator('.reader-bar')).toHaveCount(0);

    await dropped().getByRole('button', { name: 'Show it anyway' }).click();
    await expect(subject()).toHaveText('Call on Thursday');
    await expect(banner()).toContainText('Not in these results. Actions here apply to this email only.');
    // The button that was pressed is gone: the keyboard is on the banner, whose line is a status.
    await expect(banner().getByRole('button', { name: 'Back to results' })).toBeFocused();
    await expect(banner().getByRole('status')).toHaveText('Not in these results. Actions here apply to this email only.');
    await expect(win.locator('.reader-bar [data-reader="reply"]')).toBeVisible();
    // Asked for, it stays when the list is fetched again.
    await refreshed();
    await expect(subject()).toHaveText('Call on Thursday');
    await expect(banner()).toBeVisible();

    // Back to results names it again, with the keyboard in the list.
    await banner().getByRole('button', { name: 'Back to results' }).click();
    await expect(dropped().locator('.h')).toContainText('"Call on Thursday"');
    await expect(win.locator('.list-scroll')).toBeFocused();

    // With the search cleared the rows hold it again: it opens where it was, without a banner.
    await win.click('[data-action="search-clear"]');
    await expect(subject()).toHaveText('Call on Thursday');
    await expect(item('Call on Thursday')).toHaveClass(/selected/);
    await expect(banner()).toHaveCount(0);
    await expect(dropped()).toHaveCount(0);
  });
});
