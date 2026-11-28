// The reading pane and the rows on screen: an email that a search, a quick filter or the folder leaves out
// leaves the reading pane, which names it and can show it anyway under a banner. One opened outside the rows on
// purpose, such as a related email, keeps its banner. The empty list says where a search looked and for what.
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { tempDir, removeDir } = require('../tmp');
const { closeApp } = require('./close');

let app;
let win;
let dataDir;

test.beforeEach(async () => {
  dataDir = tempDir('sem-e2e-');
  fs.mkdirSync(path.join(dataDir, 'data'));
  fs.writeFileSync(path.join(dataDir, 'data', 'settings.json'), JSON.stringify({ language: 'en' }));
  const env = { ...process.env, SEM_DATA_DIR: dataDir, SEM_HIDDEN: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: ['.'], cwd: path.join(__dirname, '..', '..'), env });
  win = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 950));
  await win.waitForSelector('.provider-grid');
  await win.click('[data-s="demo"]');
  await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
});

test.afterEach(async () => {
  await closeApp(app);
  removeDir(dataDir);
});

const item = (text) => win.locator('.list-scroll .item', { hasText: text }).first();
const subject = () => win.locator('.reader-subject');
const dropped = () => win.locator('.reader .reader-dropped');
const banner = () => win.locator('.reader .reader-outside');
const empty = () => win.locator('.list-scroll .empty');
// The list is fetched again, as after a sync, and the window has had time to draw it.
async function refreshed() {
  await app.evaluate(() => global.__semEngine.emit('updated'));
  await win.waitForTimeout(500);
}
// The demo inbox keeps its newest 6 emails instead of 300, so a search finds the older ones on the server
// (app.spec.js smallWindow).
async function smallWindow() {
  await app.evaluate(async () => {
    const engine = global.__semEngine;
    while (engine.syncs.size) await new Promise((r) => setTimeout(r, 50));
    engine.limits = { ...engine.limits, inbox: 6, default: 2, batch: 6, extra: 8 };
    await engine.syncAccount(engine.accounts[0].id);
  });
  await expect(win.locator('.list-scroll .item')).toHaveCount(6);
}
// Main's method answers ms later (app.spec.js slowDown).
const slowDown = (method, ms) =>
  app.evaluate(
    (_, [method, ms]) => {
      const engine = global.__semEngine;
      const orig = engine[method].bind(engine);
      engine[method] = async (...args) => {
        await new Promise((r) => setTimeout(r, ms));
        return orig(...args);
      };
    },
    [method, ms]
  );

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

test('an email shown anyway loses its banner once the search holds it, and clears again when it leaves', async () => {
  await item('Call on Thursday').click();
  await win.fill('#search', 'quarterly zeppelin');
  await dropped().getByRole('button', { name: 'Show it anyway' }).click();
  await expect(banner()).toBeVisible();

  await win.fill('#search', 'Thursday');
  await expect(item('Call on Thursday')).toHaveClass(/selected/);
  await expect(banner()).toHaveCount(0);
  await expect(subject()).toHaveText('Call on Thursday');

  // The banner was for that one time: left out again, it leaves the reader again.
  await win.fill('#search', 'zeppelin');
  await expect(dropped().locator('.h')).toContainText('"Call on Thursday"');
  await expect(subject()).toHaveCount(0);
});

test('a quick filter that leaves the open email out clears the reader, and All shows it again', async () => {
  await item('Call on Thursday').click();
  await expect(subject()).toHaveText('Call on Thursday');
  await win.click('[data-filter="starred"]');
  await expect(win.locator('.list-scroll .item')).toHaveCount(2);
  await expect(dropped().locator('.h')).toContainText('"Call on Thursday"');
  await expect(win.locator('.reader-bar')).toHaveCount(0);
  await win.click('[data-filter="all"]');
  await expect(subject()).toHaveText('Call on Thursday');
  await expect(banner()).toHaveCount(0);

  // A folder without a starred email: the list and the reader both show nothing to act on.
  await win.click('[data-folder="Invoices"]');
  await item('Ziggo').click();
  await expect(subject()).toHaveText('Your invoice for October');
  await win.click('[data-filter="starred"]');
  await expect(empty().locator('.t')).toHaveText('No emails match this filter');
  await expect(dropped().locator('.h')).toContainText('"Your invoice for October"');
  await expect(win.locator('[data-reader="delete"]')).toHaveCount(0);
});

test('the open email unstarred under Starred stays open under the banner, and starred again it is back in the results', async () => {
  await win.click('.nav-item[data-view="starred"]');
  await item('5 more exposures ready to review').click();
  await expect(subject()).toHaveText('5 more exposures ready to review');
  await win.click('.reader [data-reader="star"]');
  await expect(win.locator('.reader .reader-star.on')).toHaveCount(0);
  // Starred lists it no more, which the banner says at once; its row leaves with the next list.
  await expect(banner()).toContainText('Not in these results. Actions here apply to this email only.');
  await refreshed();
  await expect(win.locator('.list-scroll .item', { hasText: '5 more exposures' })).toHaveCount(0);
  await expect(subject()).toHaveText('5 more exposures ready to review');
  await expect(banner()).toBeVisible();
  await expect(dropped()).toHaveCount(0);
  await expect(win.locator('.reader-bar [data-reader="delete"]')).toBeVisible();

  // Starred again from the reader: Starred lists it again, its row is the open one, and the banner goes.
  await win.click('.reader [data-reader="star"]');
  await expect(win.locator('.reader .reader-star.on')).toHaveCount(1);
  await refreshed();
  await expect(item('5 more exposures ready to review')).toHaveClass(/selected/);
  await expect(banner()).toHaveCount(0);
  await expect(subject()).toHaveText('5 more exposures ready to review');
});

test('an email under the banner that is deleted elsewhere leaves the reading pane', async () => {
  await win.click('.nav-item[data-view="starred"]');
  await item('5 more exposures ready to review').click();
  const id = await item('5 more exposures ready to review').getAttribute('data-id');
  await win.click('.reader [data-reader="star"]');
  await expect(banner()).toBeVisible();
  await refreshed();
  await expect(subject()).toHaveText('5 more exposures ready to review');
  // Another device deletes it: main's copy of the mailbox has it no more, and the toolbar goes with the email.
  await app.evaluate((_e, id) => global.__semEngine.remove(id), id);
  await refreshed();
  await expect(subject()).toHaveCount(0);
  await expect(banner()).toHaveCount(0);
  await expect(win.locator('.reader-bar [data-reader="delete"]')).toHaveCount(0);
});

test('an email starred again under All is no longer kept by the Starred filter after it is unstarred there', async () => {
  await win.click('.list-tools [data-filter="starred"]');
  await item('5 more exposures ready to review').click();
  await win.click('.reader [data-reader="star"]');
  await expect(item('5 more exposures ready to review')).toBeVisible();
  // Under All: starred again, then unstarred again. The Starred filter picked after leaves it out.
  await win.click('.list-tools [data-filter="all"]');
  await win.click('.reader [data-reader="star"]');
  await expect(win.locator('.reader .reader-star.on')).toHaveCount(1);
  await win.click('.reader [data-reader="star"]');
  await expect(win.locator('.reader .reader-star.on')).toHaveCount(0);
  await win.click('.list-tools [data-filter="starred"]');
  await expect(win.locator('.list-scroll .item', { hasText: '5 more exposures' })).toHaveCount(0);
  await expect(subject()).toHaveCount(0);
  await expect(dropped()).toContainText('5 more exposures ready to review');
});

test('the open email whose sender leaves the VIPs stays open under the banner in the VIP view', async () => {
  await win.evaluate(() => window.mail.call('toggleVip', 'sanne@example.com'));
  await win.click('.nav-item[data-view="vip"]');
  await item('Call on Thursday').click();
  await expect(subject()).toHaveText('Call on Thursday');
  await win.click('.reader .from-name');
  await win.locator('.menu button', { hasText: 'Remove from VIPs' }).click();
  await expect(win.locator('#toast')).toContainText('Removed from VIPs');
  // The VIP view lists Sanne's emails no more; the open one stays, under the banner, with its toolbar.
  await expect(banner()).toContainText('Not in these results.');
  await refreshed();
  await expect(win.locator('.list-scroll .item', { hasText: 'Call on Thursday' })).toHaveCount(0);
  await expect(subject()).toHaveText('Call on Thursday');
  await expect(banner()).toBeVisible();
  await expect(dropped()).toHaveCount(0);
  // The menus offer what the sender is now: adding them back, not removing them again.
  await win.click('.reader-bar [data-reader="more"]');
  await expect(win.locator('.menu button', { hasText: 'Add to VIPs' })).toHaveCount(1);
  await expect(win.locator('.menu button', { hasText: 'Remove from VIPs' })).toHaveCount(0);
  await win.keyboard.press('Escape');
});

test('the open email unstarred under the Starred filter keeps its row and stays open until another opens', async () => {
  await item('Re: Dinner on Saturday').click();
  await win.click('[data-filter="starred"]');
  await expect(win.locator('.list-scroll .item')).toHaveCount(2);
  await item('Re: Dinner on Saturday').locator('[data-star]').click();
  await refreshed();
  await expect(subject()).toHaveText('Re: Dinner on Saturday');
  await expect(item('Re: Dinner on Saturday')).toHaveClass(/selected/);
  await expect(dropped()).toHaveCount(0);
  await expect(banner()).toHaveCount(0);
  await expect(win.locator('.reader-bar [data-reader="delete"]')).toBeVisible();
  // The next email takes its place, and its row goes.
  await item('5 more exposures ready to review').click();
  await expect(subject()).toHaveText('5 more exposures ready to review');
  await expect(win.locator('.list-scroll .item', { hasText: 'Re: Dinner on Saturday' })).toHaveCount(0);
});

test('an email unstarred under All is left out by the Starred filter picked after, and the reader lets it go', async () => {
  await item('Re: Dinner on Saturday').click();
  await expect(subject()).toHaveText('Re: Dinner on Saturday');
  await win.click('.reader [data-reader="star"]');
  await expect(win.locator('.reader .reader-star.on')).toHaveCount(0);
  await refreshed();
  await win.click('[data-filter="starred"]');
  await expect(win.locator('.list-scroll .item')).toHaveCount(1);
  await expect(win.locator('.list-scroll .item', { hasText: 'Re: Dinner on Saturday' })).toHaveCount(0);
  await expect(subject()).toHaveCount(0);
  await expect(win.locator('.reader-bar')).toHaveCount(0);
  await expect(dropped().locator('.h')).toContainText('"Re: Dinner on Saturday"');
});

test('Show it anyway keeps the category tab on screen and opens the email under the banner', async () => {
  await win.evaluate(() => window.mail.call('categoriesSetEnabled', true));
  await expect(win.locator('.nav-item.nav-sub')).toHaveCount(5);
  await expect(item('ANWB Newsletter').locator('.pill.cat')).toHaveText('Promotions');
  await item('ANWB Newsletter').click();
  await expect(subject()).toBeVisible();
  const title = (await subject().textContent()).trim();

  await win.locator('.nav-item.nav-sub', { hasText: 'Needs you' }).click();
  await expect(win.locator('.list-title h1')).toHaveText('Needs you');
  await expect(dropped().locator('.h')).toContainText(`"${title}"`);
  await dropped().getByRole('button', { name: 'Show it anyway' }).click();
  await expect(subject()).toHaveText(title);
  await expect(banner()).toBeVisible();
  // The results stay as they were: Needs you, without the email's row.
  await expect(win.locator('.list-title h1')).toHaveText('Needs you');
  await expect(win.locator('.nav-item.nav-sub.active')).toContainText('Needs you');
  await expect(win.locator('.list-scroll .item', { hasText: 'ANWB Newsletter' })).toHaveCount(0);
  await refreshed();
  await expect(subject()).toHaveText(title);
  await expect(banner()).toBeVisible();
  await expect(win.locator('.list-title h1')).toHaveText('Needs you');
});

test('a search whose server part still runs clears the reader at once, and the email opens again once the server finds it', async () => {
  await smallWindow();
  await win.fill('#search', 'parcel');
  await item('Your parcel is on its way').click();
  await expect(subject()).toHaveText('Your parcel is on its way');

  // A new search lists what this computer keeps, which leaves the older email out, while the server is searched.
  await slowDown('searchServer', 1000);
  await win.fill('#search', 'your parcel');
  await expect(empty()).toContainText('Searching older mail on the server');
  await expect(dropped().locator('.h')).toHaveText('The email you had open, "Your parcel is on its way", isn\'t in these results.');
  await expect(subject()).toHaveCount(0);
  await expect(win.locator('.reader-bar')).toHaveCount(0);
  // The server finds it: it is in the results and the reader again, without a banner.
  await expect(item('Your parcel is on its way')).toHaveClass(/selected/);
  await expect(subject()).toHaveText('Your parcel is on its way');
  await expect(banner()).toHaveCount(0);
  await expect(dropped()).toHaveCount(0);

  // Typing on, the reader follows the rows each time.
  await win.locator('#search').press('x');
  await expect(dropped().locator('.h')).toContainText('"Your parcel is on its way"');
  await expect(win.locator('.reader-bar')).toHaveCount(0);
  await win.locator('#search').press('Backspace');
  await expect(item('Your parcel is on its way')).toHaveClass(/selected/);
  await expect(subject()).toHaveText('Your parcel is on its way');
  await expect(banner()).toHaveCount(0);
});

test('an older email found on the server and opened from the results is named once the search is cleared', async () => {
  await smallWindow();
  await win.fill('#search', 'parcel');
  await item('Your parcel is on its way').click();
  await expect(subject()).toHaveText('Your parcel is on its way');
  // The folder's list doesn't hold it, which doesn't make it gone.
  await win.click('[data-action="search-clear"]');
  await expect(win.locator('.list-scroll .item')).toHaveCount(6);
  await expect(dropped().locator('.h')).toHaveText('The email you had open, "Your parcel is on its way", isn\'t in these results.');
  await dropped().getByRole('button', { name: 'Show it anyway' }).click();
  await expect(subject()).toHaveText('Your parcel is on its way');
  await expect(banner()).toBeVisible();
  await expect(banner().getByRole('button', { name: 'Back to results' })).toBeFocused();
});

test('a search whose matches the Starred filter hides all says the filter does, with Show all', async () => {
  await win.fill('#search', 'Thursday');
  await expect(item('Call on Thursday')).toBeVisible();
  await win.click('[data-filter="starred"]');
  await expect(empty().locator('.t')).toHaveText('No emails match this filter');
  await expect(empty().locator('.h')).toHaveCount(0);
  await expect(empty().locator('[data-action="search-everywhere"]')).toHaveCount(0);
  await empty().getByRole('button', { name: 'Show all' }).click();
  await expect(item('Call on Thursday')).toBeVisible();
  await expect(win.locator('.filter.active')).toHaveAttribute('data-filter', 'all');
});

test('another folder after the reader named an email shows its own empty pane, or its newest email', async () => {
  await item('Call on Thursday').click();
  await win.fill('#search', 'quarterly zeppelin');
  await expect(dropped()).toBeVisible();
  await win.click('.nav-item[data-view="saved"]');
  await expect(empty().locator('.t')).toHaveText('Nothing saved yet');
  await expect(dropped()).toHaveCount(0);
  await expect(win.locator('.reader .reader-empty .t')).toHaveText('No email selected');

  // A folder that holds the email the pane named opens its newest email instead.
  await win.click('.nav-item[data-view="inbox"]');
  await item('Re: Dinner on Saturday').click();
  await win.fill('#search', 'quarterly zeppelin');
  await expect(dropped().locator('.h')).toContainText('"Re: Dinner on Saturday"');
  await win.click('.nav-item[data-view="starred"]');
  await expect(subject()).toHaveText('5 more exposures ready to review');
  await expect(dropped()).toHaveCount(0);
});

test('a related email outside the list opens under the banner and keeps it after the list is fetched again', async () => {
  await item('Call on Thursday').click();
  await win.locator('.reader .related .rel').click();
  await expect(subject()).toHaveText('Re: Call on Thursday');
  await expect(banner()).toBeVisible();
  await refreshed();
  await expect(subject()).toHaveText('Re: Call on Thursday');
  await expect(banner()).toBeVisible();

  await banner().getByRole('button', { name: 'Back to results' }).click();
  await expect(dropped().locator('.h')).toHaveText('The email you had open, "Re: Call on Thursday", isn\'t in these results.');
  await dropped().getByRole('button', { name: 'Show it anyway' }).click();
  await expect(subject()).toHaveText('Re: Call on Thursday');
  await expect(banner()).toBeVisible();
});

test('a search of all folders that finds nothing says so, and empty Saved emails says how to save one', async () => {
  await win.fill('#search', 'quarterly zeppelin');
  await expect(empty().locator('.t')).toHaveText('No results in Inbox');
  await empty().locator('[data-action="search-everywhere"]').click();
  await expect(empty().locator('.t')).toHaveText('No results in all folders');
  await expect(empty().locator('.h')).toHaveText('Nothing matches "quarterly zeppelin". Try another search term.');
  await expect(empty().locator('[data-action="search-everywhere"]')).toHaveCount(0);

  await win.click('[data-action="search-clear"]');
  await win.click('.nav-item[data-view="saved"]');
  await expect(empty().locator('.t')).toHaveText('Nothing saved yet');
  await expect(empty().locator('.h')).toHaveText('Save an email from its More menu to keep a copy here.');
});

test('the cleared reader and the empty search follow the language', async () => {
  await item('Call on Thursday').click();
  await win.fill('#search', 'quarterly zeppelin');
  await expect(dropped().locator('.t')).toHaveText('No email open');
  await win.evaluate(() => window.mail.call('updateSettings', { language: 'nl' }));
  await expect(dropped().locator('.t')).toHaveText('Geen e-mail open');
  await expect(dropped().locator('.h')).toHaveText('De e-mail die je open had, "Call on Thursday", staat niet in deze resultaten.');
  await expect(dropped().getByRole('button')).toHaveText('Toch tonen');
  await expect(empty().locator('.t')).toHaveText('Niets gevonden in Postvak IN');
  await expect(empty().locator('.h')).toHaveText('Niets in Postvak IN komt overeen met "quarterly zeppelin".');
  await dropped().getByRole('button', { name: 'Toch tonen' }).click();
  await expect(banner()).toContainText('Niet in deze resultaten. Wat je hier doet, geldt alleen voor deze e-mail.');
  await expect(banner().getByRole('button')).toHaveText('Terug naar resultaten');
});

test('in a narrow window a search that leaves the open email out goes back to the list, and stays there', async () => {
  await item('Call on Thursday').click();
  await expect(subject()).toHaveText('Call on Thursday');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 700));
  await expect(win.locator('.listpane')).toBeHidden();
  await win.fill('#search', 'quarterly zeppelin');
  await expect(win.locator('.listpane')).toBeVisible();
  await expect(empty().locator('.t')).toHaveText('No results in Inbox');
  await expect(win.locator('.shell')).not.toHaveClass(/has-message/);
  // One pane at a time: clearing the search shows the list, which the email doesn't cover again.
  await win.locator('#search').press('Escape');
  await expect(win.locator('.list-title h1')).toHaveText('Inbox');
  await expect(item('Call on Thursday')).toBeVisible();
  await expect(win.locator('.shell')).not.toHaveClass(/has-message/);
});
