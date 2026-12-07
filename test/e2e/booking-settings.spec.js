// Settings > Booking page in the real app, against the in-memory account server with its booking routes: signed out
// it leads to an account and back, one screen turns the page on, and then the meeting types, the hours, requests
// and bookings are handled from the page. The demo account is the destination calendar.
const { test, expect, _electron: electron } = require('@playwright/test');
const path = require('path');
const { tempDir, removeDir } = require('../tmp');
const { closeApp } = require('./close');
const { startAccountServer } = require('../fixtures/account-server');

let app;
let win;
let dataDir;
let server;

const PASSWORD = 'a long enough password';
const HANDLE = 'demo-user';
const DAY = 86400000;

// Rukoo on this test's profile and account server; a second launch is a restart.
async function launch() {
  const env = { ...process.env, SEM_DATA_DIR: dataDir, SEM_HIDDEN: '1', RUKOO_ACCOUNT_SERVER: server.url };
  delete env.ELECTRON_RUN_AS_NODE;
  // The session is stored with safeStorage, which needs the real keyring on Linux (see the IMAP tests).
  const entry = process.platform === 'linux' ? path.join(__dirname, '..', 'fixtures', 'linux-keyring-app.js') : '.';
  app = await electron.launch({ args: [entry], cwd: path.join(__dirname, '..', '..'), env });
  win = await app.firstWindow();
  await app.evaluate(({ BrowserWindow, shell }) => {
    BrowserWindow.getAllWindows()[0].setSize(1400, 950);
    // Preview page opens the browser; here it only notes the address.
    shell.openExternal = async (url) => {
      global.__opened = url;
    };
  });
}

test.beforeEach(async () => {
  server = await startAccountServer();
  dataDir = tempDir('rukoo-booking-e2e-');
  await launch();
  await win.waitForSelector('.provider-grid');
  await win.click('[data-s="demo"]');
  await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
});

test.afterEach(async () => {
  await closeApp(app);
  removeDir(dataDir);
  await server.close();
});

const page = () => win.locator('.page.settings');
const call = (method, ...args) => win.evaluate(([m, a]) => window.mail.call(m, ...a), [method, args]);
const booking = () => call('bookingState');
const published = () => server.pages.get(HANDLE);

async function openBookingPage() {
  await win.evaluate(() => document.querySelector('[data-action="settings"]').click());
  await page().locator('[data-section="calendar"]').click();
  await page().locator('[data-a="booking-open"]').click();
  await expect(page().locator('h1')).toHaveText('Booking page');
}

// Signed up and the page on, through main, with one of the demo account's calendars (personal unless said) as the
// destination.
async function pageOn({ handle = HANDLE, timeZone = 'Europe/Amsterdam', calendar = 'personal' } = {}) {
  await call('accountSignUp', { email: 'host@example.com', password: PASSWORD, invite: '' });
  const accountId = (await call('state')).accounts[0].id;
  const state = await call('bookingEnable', { handle, name: 'Demo Host', timeZone, destination: `${accountId}\n${calendar}` });
  expect(state.status).toBe('on');
  return state;
}

// 10:00 on a weekday at least three days ahead, in this computer's zone.
function slot(days = 3, hour = 10) {
  const d = new Date(Date.now() + days * DAY);
  while ([0, 6].includes(d.getDay())) d.setDate(d.getDate() + 1);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
}

test('signed out, the page leads to a new account and back to the setup, which checks the handle and turns the page on', async () => {
  await openBookingPage();
  await expect(page().locator('.settings-text').first()).toContainText('It runs on your Rukoo account');
  await page().locator('[data-a="booking-account:rukoo-signup"]').click();
  const form = page().locator('form[data-form="rukoo-signup"]');
  await form.locator('[name="email"]').fill('host@example.com');
  await form.locator('[name="password"]').fill(PASSWORD);
  await form.locator('[name="repeat"]').fill(PASSWORD);
  await form.locator('[name="understand"]').check();
  await form.locator('button[type=submit]').click();
  await win.locator('.scrim .buttons button', { hasText: 'I saved it' }).click({ timeout: 20000 });

  // Back on the booking page, now the setup: the handle comes from the default account's name and is free.
  await expect(page().locator('h1')).toHaveText('Booking page');
  const setup = page().locator('form[data-form="booking-setup"]');
  await expect(setup).toBeVisible();
  await expect(setup.locator('[name="handle"]')).toHaveValue(HANDLE);
  await expect(setup.locator('[data-handle-status]')).toHaveText('Available');
  // The address before the handle, as the server reports it: this one keeps its pages under /meet.
  await expect(setup.locator('.booking-handle-base')).toHaveText(`${server.url.replace(/^https?:\/\//, '')}/meet/`);
  await expect(setup.locator('[name="name"]')).toHaveValue('Demo User');
  await expect(setup.locator('[data-destination-note]')).toHaveText("This calendar sends no invitations. Guests only get the booking page's confirmation.");
  // The handle is checked as it is typed.
  await setup.locator('[name="handle"]').fill('ab');
  await expect(setup.locator('[data-handle-status]')).toHaveText('3 to 32 lowercase letters, digits or hyphens.');
  await setup.locator('[name="handle"]').fill('api');
  await expect(setup.locator('[data-handle-status]')).toHaveText('This name is reserved');
  // Turning on with a bad handle marks the field and asks nothing of the server.
  await setup.locator('button[type=submit]').click();
  await expect(setup.locator('[name="handle"]')).toHaveAttribute('aria-invalid', 'true');
  await expect(setup.locator('[data-error]')).toHaveText('This name is reserved');
  expect(server.pages.size).toBe(0);

  await setup.locator('[name="handle"]').fill(HANDLE);
  await expect(setup.locator('[data-handle-status]')).toHaveText('Available');
  // Work doesn't count for this page.
  await setup.locator('.booking-cal', { hasText: 'Work' }).locator('input').uncheck();
  await setup.locator('button[type=submit]').click();

  // On: a card that points to the link card below it and offers the signature, and the link card with the link and
  // the two things to do with it, each once.
  const done = page().locator('.booking-done');
  await expect(done).toBeVisible({ timeout: 20000 });
  await expect(done.locator('.booking-done-line')).toHaveText('Share the link below, or put it in your signature.');
  await expect(done.locator('.booking-url, [data-a="booking-copy"], [data-a="booking-preview"]')).toHaveCount(0);
  const link = page().locator('.booking-link-row');
  const url = `${server.url}/meet/${HANDLE}`;
  await expect(link.locator('.booking-url')).toHaveText(url);
  await expect(page().locator('.booking-url')).toHaveCount(1);
  expect(published().enabled).toBe(true);
  expect(published().profile.name).toBe('Demo User');
  const accountId = (await call('state')).accounts[0].id;
  expect((await call('state')).settings.calendar.availability[`${accountId}\nwork`]).toBe(false);

  await link.locator('[data-a="booking-copy"]').click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(url);
  await link.locator('[data-a="booking-preview"]').click();
  await expect.poll(() => app.evaluate(() => global.__opened)).toBe(url);
  await done.locator('[data-a="booking-signature"]').click();
  await expect(done.locator('.booking-added')).toHaveText('In your signature');
  await expect(done.locator('.booking-done-line')).toHaveText('Share the link below.');
  expect((await call('state')).settings.bookingFooter).toBe(true);

  // Back on the overview's Calendar & booking section, the row says the page is on.
  await page().locator('[data-a="back"]').click();
  await expect(page().locator('[data-a="booking-open"] .desc')).toHaveText(`On · ${url.replace(/^https?:\/\//, '')}`);
});

test('a handle the server refuses is said on the setup screen, which keeps what was typed', async () => {
  await call('accountSignUp', { email: 'host@example.com', password: PASSWORD, invite: '' });
  server.fail = ({ route }) => (route === 'PUT /v1/booking' ? [409, { error: 'handle_taken', message: 'taken' }] : null);
  // A server whose pages live at the root of their own address, as meet.rukoo.io's do.
  server.bookingOrigin = 'https://book.example';
  await openBookingPage();
  const setup = page().locator('form[data-form="booking-setup"]');
  await expect(setup.locator('.booking-handle-base')).toHaveText('book.example/');
  await setup.locator('[name="name"]').fill('Demo Host');
  await setup.locator('button[type=submit]').click();
  await expect(setup.locator('[data-error]')).not.toHaveText('', { timeout: 15000 });
  await expect(setup.locator('[name="name"]')).toHaveValue('Demo Host');
  expect((await booking()).status).toBe('off');
});

test('meeting types and available hours are edited on the page and published', async () => {
  await pageOn();
  await openBookingPage();
  const types = page().locator('[data-a^="booking-type:"]:not([data-a="booking-type:new"])');
  await expect(types.first().locator('.title')).toHaveText('30 minute meeting');
  await expect(types.first().locator('.desc')).toHaveText('30 mins');

  // The first type: another title and length, a private phone number with a public label, approval needed.
  await types.first().click();
  const form = page().locator('form[data-form="booking-type"]');
  await expect(form.locator('[name="slug"]')).toHaveValue('30min');
  await form.locator('[name="title"]').fill('Intro call');
  // An existing type keeps its link name when the title changes.
  await expect(form.locator('[name="slug"]')).toHaveValue('30min');
  // One length, 45 minutes, in place of 30: there is no default to pick.
  await form.locator('[name="durations"][value="45"]').check();
  await form.locator('[name="durations"][value="30"]').uncheck();
  await expect(form.locator('[data-default-length]')).toBeHidden();
  await expect(form.locator('[data-location]')).toBeHidden();
  await form.locator('[name="locationKind"]').selectOption('phone');
  await expect(form.locator('[data-location]')).toBeVisible();
  await form.locator('[name="locationValue"]').fill('+31 6 1234 5678');
  await form.locator('[name="locationLabel"]').fill('Phone call');
  // Minimum notice is in sight; approval is under More options.
  await form.locator('[name="minNotice"]').selectOption('1440');
  await form.locator('.booking-more summary').click();
  await form.locator('[name="confirm"]').check();
  await form.locator('button[type=submit]').click();
  await expect(page().locator('h1')).toHaveText('Booking page');
  await expect(types.first().locator('.title')).toHaveText('Intro call');
  await expect(types.first().locator('.desc')).toHaveText('45 mins · Phone call · 1 day notice · Needs your approval');
  const saved = (await booking()).settings.types[0];
  expect(saved).toMatchObject({ slug: '30min', title: 'Intro call', duration: 45, minNotice: 1440, confirm: true, location: { kind: 'phone', value: '+31 6 1234 5678', label: 'Phone call', public: false } });
  // Published without the private number.
  await expect.poll(() => published().profile.types[0].duration).toBe(45);
  expect(published().profile.types[0].location).toEqual({ kind: 'phone', label: 'Phone call' });
  expect(published().profile.types[0].confirm).toBe(true);

  // A second type: its link name follows the title; then it goes again.
  await page().locator('[data-a="booking-type:new"]').click();
  await expect(page().locator('h1')).toHaveText('New meeting type');
  await form.locator('[name="title"]').fill('Quick chat');
  await expect(form.locator('[name="slug"]')).toHaveValue('quick-chat');
  await expect(form.locator('[data-slug-url]')).toHaveText(`${server.url}/meet/${HANDLE}/quick-chat`);
  await form.locator('[name="durations"][value="15"]').check();
  await form.locator('[name="durations"][value="30"]').uncheck();
  await form.locator('button[type=submit]').click();
  await expect(types).toHaveCount(2);
  await expect.poll(() => published().profile.types.map((x) => x.slug)).toEqual(['30min', 'quick-chat']);
  // A link name another type has is refused on the field.
  await types.nth(1).click();
  await form.locator('[name="slug"]').fill('30min');
  await form.locator('button[type=submit]').click();
  await expect(form.locator('[name="slug"]')).toHaveAttribute('aria-invalid', 'true');
  await expect(form.locator('[data-error]')).toHaveText('Another meeting type already uses this name.');
  await form.locator('[data-a="booking-type-delete"]').click();
  await win.locator('.scrim .buttons button', { hasText: 'Delete' }).click();
  await expect(types).toHaveCount(1);
  await expect.poll(() => published().profile.types.length).toBe(1);

  // Hours of its own: Monday mornings and afternoons, Wednesday off, and one date blocked.
  await page().locator('[data-a="booking-hours"]').click();
  await expect(page().locator('h1')).toHaveText('Available hours');
  await page().locator('[data-a="booking-hours-custom"]').click();
  const monday = page().locator('.booking-day', { hasText: 'Monday' });
  await monday.locator('[data-range="w1:0:1"]').fill('12:00');
  await monday.locator('[data-a="booking-range-add:w1"]').click();
  await monday.locator('[data-range="w1:1:0"]').fill('14:00');
  await monday.locator('[data-range="w1:1:1"]').fill('16:00');
  await page().locator('.booking-day', { hasText: 'Wednesday' }).locator('[data-a="booking-range-del:w3:0"]').click();
  await expect(page().locator('.booking-day', { hasText: 'Wednesday' })).toContainText('Unavailable');
  // Tuesday runs to midnight: another range goes before it, not after.
  const tuesday = page().locator('.booking-day', { hasText: 'Tuesday' });
  await tuesday.locator('[data-range="w2:0:1"]').fill('00:00');
  await tuesday.locator('[data-a="booking-range-add:w2"]').click();
  await expect(tuesday.locator('[data-range="w2:0:0"]')).toHaveValue('08:00');
  await expect(tuesday.locator('[data-range="w2:0:1"]')).toHaveValue('09:00');
  await expect(tuesday.locator('[data-range="w2:1:1"]')).toHaveValue('00:00');
  const blocked = new Date(slot(8));
  const date = `${blocked.getFullYear()}-${String(blocked.getMonth() + 1).padStart(2, '0')}-${String(blocked.getDate()).padStart(2, '0')}`;
  await page().locator('[data-a="booking-override-add"]').click();
  await win.locator('.scrim [name="date"]').fill(date);
  await win.locator('.scrim .buttons button', { hasText: 'Add' }).click();
  await expect(page().locator('.booking-blocked')).toHaveText('Blocked');
  // Overlapping hours are refused before anything is saved.
  await monday.locator('[data-range="w1:1:0"]').fill('11:00');
  await page().locator('form[data-form="booking-hours"] button[type=submit]').click();
  await expect(page().locator('form[data-form="booking-hours"] [data-error]')).toContainText("ranges on one day can't overlap");
  await monday.locator('[data-range="w1:1:0"]').fill('14:00');
  await page().locator('form[data-form="booking-hours"] button[type=submit]').click();
  await expect(page().locator('h1')).toHaveText('Booking page');
  await expect(page().locator('[data-a="booking-hours"] .value')).toHaveText('Own schedule · 1 date with other hours');
  const s = (await booking()).settings;
  expect(s.hours.custom).toBe(true);
  expect(s.hours.weekly[1]).toEqual([['09:00', '12:00'], ['14:00', '16:00']]);
  expect(s.hours.weekly[2]).toEqual([['08:00', '09:00'], ['09:00', '24:00']]);
  expect(s.hours.weekly[3]).toEqual([]);
  expect(s.overrides[date]).toEqual([]);
  // The published open time has nothing on the blocked date.
  const from = new Date(`${date}T00:00:00`).getTime();
  await expect.poll(() => published().windows.default.some(([a, b]) => a < from + DAY && b > from)).toBe(false);
});

test('free time, notice and limits are open in a section of their own, show on the row when changed and stay after a restart', async () => {
  await pageOn();
  await openBookingPage();
  const types = () => page().locator('[data-a^="booking-type:"]:not([data-a="booking-type:new"])');
  const form = () => page().locator('form[data-form="booking-type"]');
  await expect(types().first().locator('.desc')).toHaveText('30 mins');

  // The editor opens with When guests can book open; More options is folded and holds only approval and hiding.
  await types().first().click();
  const when = form().locator('[data-section="when"]');
  await expect(when).toHaveAttribute('open', '');
  await expect(when.locator('summary')).toHaveText('When guests can book');
  for (const name of ['bufferBefore', 'bufferAfter', 'minNotice', 'horizon', 'slotInterval', 'dailyLimit']) await expect(when.locator(`[name="${name}"]`)).toBeVisible();
  await expect(when.locator('#booking-buffer-help')).toHaveText("Keeps time free around each booking, so guests can't book right next to your other meetings.");
  await expect(when.locator('[name="bufferBefore"]')).toHaveAttribute('aria-describedby', 'booking-buffer-help');
  const more = form().locator('[data-section="more"]');
  await expect(more).not.toHaveAttribute('open', '');
  expect(await more.locator('input, select, textarea').evaluateAll((els) => els.map((el) => el.name))).toEqual(['confirm', 'hidden']);

  await when.locator('[name="bufferBefore"]').selectOption('10');
  await when.locator('[name="bufferAfter"]').selectOption('15');
  await when.locator('[name="minNotice"]').selectOption('0');
  await when.locator('[name="horizon"]').selectOption('60');
  await when.locator('[name="slotInterval"]').selectOption('15');
  await when.locator('[name="dailyLimit"]').selectOption('3');
  await form().locator('button[type=submit]').click();
  await expect(page().locator('h1')).toHaveText('Booking page');
  await expect(types().first().locator('.desc')).toHaveText('30 mins · 10 mins free time before · 15 mins free time after · No minimum notice · Up to 60 days ahead · Start times every 15 mins · At most 3 a day');
  const saved = { bufferBefore: 10, bufferAfter: 15, minNotice: 0, horizon: 60, slotInterval: 15, dailyLimit: 3 };
  expect((await booking()).settings.types[0]).toMatchObject(saved);
  await expect.poll(() => published().profile.types[0].dailyLimit).toBe(3);
  expect(published().profile.types[0]).toMatchObject(saved);

  // Reopened, the editor has what was saved. The same free time on both sides is one phrase on the row.
  await types().first().click();
  await expect(form().locator('[name="bufferAfter"]')).toHaveValue('15');
  await expect(form().locator('[name="minNotice"]')).toHaveValue('0');
  await form().locator('[name="bufferBefore"]').selectOption('15');
  await form().locator('button[type=submit]').click();
  const desc = '30 mins · 15 mins free time before and after · No minimum notice · Up to 60 days ahead · Start times every 15 mins · At most 3 a day';
  await expect(types().first().locator('.desc')).toHaveText(desc);
  // A new type at the defaults shows only its length.
  await page().locator('[data-a="booking-type:new"]').click();
  await form().locator('[name="title"]').fill('Quick chat');
  await form().locator('button[type=submit]').click();
  await expect(types()).toHaveCount(2);
  await expect(types().nth(1).locator('.desc')).toHaveText('30 mins');

  // After a restart the row and the editor still have them.
  await closeApp(app);
  await launch();
  await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
  await openBookingPage();
  await expect(types().first().locator('.desc')).toHaveText(desc);
  await types().first().click();
  await expect(form().locator('[data-section="when"]')).toHaveAttribute('open', '');
  for (const [name, value] of Object.entries({ ...saved, bufferBefore: 15 })) await expect(form().locator(`[name="${name}"]`)).toHaveValue(String(value));
});

test('a meeting type offers several durations with a default, published and kept after a restart', async () => {
  await pageOn();
  await openBookingPage();
  const types = () => page().locator('[data-a^="booking-type:"]:not([data-a="booking-type:new"])');
  const form = () => page().locator('form[data-form="booking-type"]');
  const box = (m) => form().locator(`[name="durations"][value="${m}"]`);
  const checked = () => form().locator('[name="durations"]').evaluateAll((els) => els.filter((el) => el.checked).map((el) => Number(el.value)));
  await types().first().click();
  await expect(form().locator('.booking-lengths legend')).toHaveText('Available durations');
  expect(await checked()).toEqual([30]);
  // With one length there is no default to pick, and that one can't go.
  await expect(form().locator('[data-default-length]')).toBeHidden();
  await box(30).click();
  await expect(box(30)).toBeChecked();
  await expect(form().locator('[data-error]')).toHaveText('Pick at least one duration.');

  // 15 minutes and an hour too: Default duration lists the three with 30 still picked, and the title Rukoo gave the
  // type follows, as its 30 minutes no longer cover it.
  await box(15).check();
  await box(60).check();
  await expect(form().locator('[data-error]')).toHaveText('');
  const choice = form().locator('[name="duration"]');
  await expect(choice).toBeVisible();
  await expect(choice.locator('option')).toHaveText(['15 mins', '30 mins', '1 hr']);
  await expect(choice).toHaveValue('30');
  await expect(form().locator('[name="title"]')).toHaveValue('Meeting');
  // A default that goes moves to the nearest length left.
  await choice.selectOption('60');
  await box(60).uncheck();
  await expect(choice).toHaveValue('30');
  await box(60).check();
  await choice.selectOption('60');
  await form().locator('button[type=submit]').click();
  await expect(page().locator('h1')).toHaveText('Booking page');
  await expect(types().first().locator('.title')).toHaveText('Meeting');
  await expect(types().first().locator('.desc')).toHaveText('15 mins, 30 mins or 1 hr');
  expect((await booking()).settings.types[0]).toMatchObject({ title: 'Meeting', duration: 60, durations: [15, 30, 60] });
  await expect.poll(() => published().profile.types[0].durations).toEqual([15, 30, 60]);
  expect(published().profile.types[0]).toMatchObject({ duration: 60, slotInterval: null });

  // After a restart the editor has them; back to one length, the default goes and the title names that length.
  await closeApp(app);
  await launch();
  await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
  await openBookingPage();
  await expect(types().first().locator('.desc')).toHaveText('15 mins, 30 mins or 1 hr');
  await types().first().click();
  expect(await checked()).toEqual([15, 30, 60]);
  await expect(form().locator('[name="duration"]')).toHaveValue('60');
  await box(15).uncheck();
  await box(30).uncheck();
  await expect(form().locator('[data-default-length]')).toBeHidden();
  await expect(form().locator('[name="title"]')).toHaveValue('60 minute meeting');
  await form().locator('button[type=submit]').click();
  await expect(types().first().locator('.title')).toHaveText('60 minute meeting');
  await expect.poll(() => published().profile.types[0].durations).toEqual([60]);
  expect(published().profile.types[0]).toMatchObject({ duration: 60, slotInterval: 60 });
});

test('requests are accepted or declined and bookings cancelled from the page; guest text stays text', async () => {
  await pageOn();
  const first = await server.book({ handle: HANDLE, type: '30min', start: slot(3, 10), guest: { name: '<b>Ann</b> Example', notes: '<img src=x onerror="window.__pwned=1">', via: 'Calendar helper' }, status: 'pending' });
  const second = await server.book({ handle: HANDLE, type: '30min', start: slot(4, 11), guest: { name: 'Bob Example' }, status: 'pending' });
  await call('bookingSync');
  await openBookingPage();
  const requests = page().locator('.booking-list').first();
  await expect(requests.locator('.booking-item')).toHaveCount(2);
  const ann = requests.locator('.booking-item').first();
  await expect(ann.locator('.booking-guest')).toHaveText('<b>Ann</b> Example');
  await expect(ann.locator('.booking-notes')).toHaveText('<img src=x onerror="window.__pwned=1">');
  await expect(ann).toContainText('via Calendar helper');
  await expect(page().locator('.booking-list b, .booking-list img')).toHaveCount(0);

  await ann.locator('[data-a^="booking-accept:"]').click();
  await expect(win.locator('#toast')).toHaveText('Request accepted', { timeout: 15000 });
  expect(published().bookings.get(first.id).status).toBe('confirmed');
  await expect(page().locator('.booking-item', { hasText: 'Ann' }).locator('[data-a^="booking-cancel:"]')).toBeVisible();

  await page().locator('.booking-item', { hasText: 'Bob Example' }).locator('[data-a^="booking-decline:"]').click();
  await win.locator('.scrim textarea').fill('Sorry, that week is full.');
  await win.locator('.scrim .buttons button', { hasText: 'Decline' }).click();
  await expect(win.locator('#toast')).toHaveText('Request declined', { timeout: 15000 });
  expect(published().bookings.get(second.id).status).toBe('declined');
  expect(published().bookings.get(second.id).message).toBe('Sorry, that week is full.');

  await page().locator('.booking-item', { hasText: 'Ann' }).locator('[data-a^="booking-cancel:"]').click();
  await expect(win.locator('.scrim [name="check"]')).toBeChecked();
  await win.locator('.scrim .buttons button', { hasText: 'Cancel booking' }).click();
  await expect(win.locator('#toast')).toHaveText('Booking cancelled', { timeout: 15000 });
  expect(published().bookings.get(first.id)).toMatchObject({ status: 'cancelled', reason: 'host_cancelled' });
  await expect(page().locator('.booking-empty')).toHaveText('No bookings yet.');
  expect(await win.evaluate(() => window.__pwned)).toBeUndefined();
});

test("a booking's event gives the guest links to move and cancel, in the page's language, also for an accepted request", async () => {
  await pageOn();
  const direct = await server.book({ handle: HANDLE, type: '30min', start: slot(3, 10), guest: { name: 'Ann Example' } });
  const request = await server.book({ handle: HANDLE, type: '30min', start: slot(4, 11), guest: { name: 'Bob Example' }, status: 'pending' });
  await call('bookingSync');
  await call('bookingAction', request.id, 'accept');
  await call('bookingSave', { locale: 'nl' });
  const dutch = await server.book({ handle: HANDLE, type: '30min', start: slot(5, 10), guest: { name: 'Cleo Example' } });
  await call('bookingSync');

  const url = `${server.url}/meet/${HANDLE}`;
  const reschedule = (b) => `${url}/30min?reschedule=${b.id}&k=${b.manageKey}`;
  const manage = (b) => `${url}/booking/${b.id}?k=${b.manageKey}`;
  const { bookings } = await booking();
  const eventOf = (b) => bookings.find((x) => x.id === b.id).eventId;
  expect((await call('calendarEvent', eventOf(direct))).description).toBe(`Pick another time: ${reschedule(direct)}\nCancel booking: ${manage(direct)}`);
  expect((await call('calendarEvent', eventOf(request))).description).toBe(`Pick another time: ${reschedule(request)}\nCancel booking: ${manage(request)}`);
  expect((await call('calendarEvent', eventOf(dutch))).description).toBe(`Andere tijd kiezen: ${reschedule(dutch)}\nAfspraak annuleren: ${manage(dutch)}`);

  // On the event's card both are links, and Cancel booking's opens the whole address, key and all.
  const ev = await call('calendarEvent', eventOf(direct));
  await app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send('mail:event', { type: 'calendar-open', payload }), { id: ev.id, start: ev.start });
  const desc = win.locator('.cal-pop .cal-desc');
  await expect(desc).toContainText(`Pick another time: ${reschedule(direct)}`);
  await expect(desc.locator('[data-href]')).toHaveCount(2);
  await desc.locator('[data-href]').nth(1).click();
  await expect.poll(() => app.evaluate(() => global.__opened)).toBe(manage(direct));
  // Opening it cancelled nothing; that takes the page's Cancel booking.
  expect(published().bookings.get(direct.id).status).toBe('confirmed');
});

test('the availability panel uses booking hours while the page is on and blocks a day as a date override', async () => {
  // The page in another zone than this computer's: its dates are days there, so the panel blocks days only when it
  // shows them in that zone.
  const here = await win.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const zone = here === 'America/Los_Angeles' ? 'Asia/Tokyo' : 'America/Los_Angeles';
  await pageOn({ timeZone: zone });
  await win.click('[data-mode="calendar"]');
  await expect(win.locator('.calendar [data-ev]').first()).toBeVisible({ timeout: 10000 });
  await win.click('[data-cal-panel="free"]');
  const panel = win.locator('.calendar .cal-panel');
  await expect(panel.locator('[data-free="hours"]')).toHaveValue('booking');
  await panel.locator('[data-free="range"]').selectOption('days14');
  await expect(panel.locator('.free-slot').first()).toBeVisible({ timeout: 10000 });
  await expect(panel.locator('[data-free-block]')).toHaveCount(0);
  const note = panel.locator('.free-zone-note');
  await expect(note).toContainText("Days on your booking page are blocked in its time zone. Show times in " + zone.replace(/_/g, ' '));
  await note.locator('[data-free-act="booking-zone"]').click();
  await expect(panel.locator('[data-free="zone"]')).toHaveValue(zone);
  await expect(panel.locator('#free-zone-help')).toHaveText(`This computer is on ${here.replace(/_/g, ' ')}`);
  await expect(note).toHaveCount(0);
  const block = panel.locator('[data-free-block]').first();
  await expect(block).toBeVisible({ timeout: 10000 });
  const date = await block.getAttribute('data-free-block');
  // The day blocked is the one the panel names, in the page's zone.
  const title = await block.evaluate((b) => b.closest('.free-day').querySelector('h3').textContent);
  await block.click();
  await expect.poll(async () => (await booking()).settings.overrides[date]).toEqual([]);
  await expect(panel.locator(`[data-free-block="${date}"]`)).toHaveCount(0);
  await expect(win.locator('#toast')).toContainText(`${title} is blocked on your booking page`);
  // Undo gives the day back.
  await win.locator('#toast button').click();
  await expect.poll(async () => (await booking()).settings.overrides[date]).toBeUndefined();
  await expect(panel.locator(`[data-free-block="${date}"]`)).toHaveCount(1);
  // Copy booking link puts the page's address on the clipboard.
  await panel.locator('[data-free-act="link"]').click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${server.url}/meet/${HANDLE}`);
});

test('turning the page off asks first, then shows the setup again with the same settings', async () => {
  // Bookings went to Work, not the default account's main calendar.
  await pageOn({ calendar: 'work' });
  const accountId = (await call('state')).accounts[0].id;
  await openBookingPage();
  await page().locator('[data-a="booking-off"]').click();
  await expect(win.locator('.scrim h2')).toHaveText('Turn off your booking page?');
  await win.locator('.scrim .buttons button', { hasText: 'Turn off' }).click();
  await expect(win.locator('#toast')).toHaveText('Your booking page is off', { timeout: 15000 });
  const setup = page().locator('form[data-form="booking-setup"]');
  await expect(setup).toBeVisible();
  await expect(page().locator('.settings-text').first()).toHaveText('Your booking page is off. Turn it on again with these settings, or change them first.');
  await expect(setup.locator('[name="handle"]')).toHaveValue(HANDLE);
  await expect(setup.locator('[name="name"]')).toHaveValue('Demo Host');
  await expect(setup.locator('[name="destination"]')).toHaveValue(`${accountId}\nwork`);
  expect((await booking()).status).toBe('off');
});

test('the page and the overview keep their place while the booking state comes in', async () => {
  await pageOn();
  for (let i = 0; i < 4; i++) await server.book({ handle: HANDLE, type: '30min', start: slot(3 + i, 10), guest: { name: `Guest ${i}` }, status: 'pending' });
  await call('bookingSync');
  await openBookingPage();
  await expect(page().locator('.booking-list').first().locator('.booking-item')).toHaveCount(4);
  const scroller = page().locator('.page-scroll');
  const top = () => scroller.evaluate((el) => el.scrollTop);
  await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const bottom = await top();
  expect(bottom).toBeGreaterThan(100);

  // A state that changes only the publish time, as main sends after a publish, draws nothing; the line is written in
  // place.
  const state = await booking();
  state.publishing.lastAt = Date.now() - 3 * 60000;
  await win.evaluate(() => (window.__hoursRow = document.querySelector('.page.settings [data-a="booking-hours"]')));
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].webContents.send('mail:event', { type: 'booking', payload: s }), state);
  await expect(page().locator('[data-booking-publish]')).toHaveText('Last updated from this computer: 3 minutes ago');
  expect(await win.evaluate(() => window.__hoursRow === document.querySelector('.page.settings [data-a="booking-hours"]'))).toBe(true);
  expect(await top()).toBe(bottom);
  // Under a minute ago is "just now", not Intl's "this minute" ("binnen een minuut" in Dutch).
  state.publishing.lastAt = Date.now() - 10000;
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].webContents.send('mail:event', { type: 'booking', payload: s }), state);
  await expect(page().locator('[data-booking-publish]')).toHaveText('Last updated from this computer: just now');

  // A new request is drawn, and the page stays where it was.
  await server.book({ handle: HANDLE, type: '30min', start: slot(9, 10), guest: { name: 'Eve Example' }, status: 'pending' });
  await call('bookingSync');
  await expect(page().locator('.booking-item', { hasText: 'Eve Example' })).toHaveCount(1);
  expect(await top()).toBe(bottom);
  // So does a switch near the bottom (clicked where it is: Playwright's click would scroll it into view first).
  await page().locator('[data-a="booking-footer"]').evaluate((el) => el.click());
  await expect.poll(async () => (await call('state')).settings.bookingFooter).toBe(true);
  await expect(page().locator('[data-a="booking-footer-text"]')).toBeVisible();
  expect(await top()).toBe(bottom);

  // The overview, with the page off: a state it doesn't show doesn't redraw it or move it.
  // The overview does redraw for main's 'updated' (a sync, a cache change, a setting): 80ms later, and then only once
  // its round trips to main are back, which under load can take well over 300ms. One that lands during the check
  // would replace the row although the booking state drew nothing (#258). So the check runs once the window has had
  // no 'updated' for a second, and runs again when one came in during it. The window starts listening before the page
  // goes off, and counts that moment as an 'updated': one just before it may still be on its way.
  await win.evaluate(() => {
    window.__updatedAt = [performance.now()];
    window.mail.on(({ type }) => type === 'updated' && window.__updatedAt.push(performance.now()));
    window.__bookingEvents = 0;
    window.mail.on(({ type }) => type === 'booking' && window.__bookingEvents++);
  });
  await call('bookingDisable');
  await page().locator('[data-a="back"]').click();
  await expect(page().locator('[data-a="booking-open"] .desc')).toHaveText('Let people and their AI assistants book time with you');
  // Back shows Calendar & booking, too short to scroll, so the check scrolls Mail, the longest section, in a lower
  // window. The booking row stays in the hidden Calendar & booking pane, where a redraw would still replace it.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 700));
  await page().locator('[data-section="mail"]').click();
  await expect(page().locator('[data-pane="mail"]')).toBeVisible();
  await expect.poll(async () => (await call('state')).accounts.every((a) => !a.syncing)).toBe(true);
  const quiet = () => win.evaluate(() => performance.now() - window.__updatedAt.at(-1));
  let checked = null;
  await expect(async () => {
    await expect.poll(quiet, { timeout: 10000 }).toBeGreaterThan(1000);
    // Each attempt scrolls again: a redraw in between may have moved the page.
    await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const overview = await top();
    expect(overview).toBeGreaterThan(100);
    const since = await win.evaluate(() => {
      window.__bookingRow = document.querySelector('.page.settings [data-a="booking-open"]');
      window.__bookingEvents = 0;
      return performance.now();
    });
    const off = await booking();
    off.busy = !off.busy;
    await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].webContents.send('mail:event', { type: 'booking', payload: s }), off);
    await expect.poll(() => win.evaluate(() => window.__bookingEvents)).toBe(1);
    await win.waitForTimeout(300);
    // Any 'updated' since the quiet wait counts, also one between that wait and the capture.
    const result = await win.evaluate((t) => ({
      same: window.__bookingRow === document.querySelector('.page.settings [data-a="booking-open"]'),
      updated: window.__updatedAt.some((at) => at >= t - 1000)
    }), since);
    if (result.updated) throw new Error("an 'updated' redraw overlapped the check; trying again");
    checked = { same: result.same, scrollTop: await top(), overview };
  }).toPass({ timeout: 30000 });
  // Outside the retries: a redraw by the booking state itself fails at once.
  expect(checked.same, 'the booking state redrew the overview').toBe(true);
  expect(checked.scrollTop).toBe(checked.overview);
});

test('in Dutch, a date inside a sentence keeps its lowercase weekday, a publish a moment ago is "zojuist", and a type row says what it changes', async () => {
  await pageOn();
  await server.book({ handle: HANDLE, type: '30min', start: slot(4, 10), guest: { name: 'Ann Example' }, status: 'pending' });
  await call('bookingSync');
  await win.evaluate(() => window.mail.call('updateSettings', { language: 'nl' }));
  await win.evaluate(() => document.querySelector('[data-action="settings"]').click());
  await page().locator('[data-section="calendar"]').click();
  await page().locator('[data-a="booking-open"]').click();
  await expect(page().locator('h1')).toHaveText('Afsprakenpagina');
  const ann = page().locator('.booking-item', { hasText: 'Ann Example' });
  await expect(ann).toContainText('wacht op je tot ');
  expect(await ann.textContent()).toMatch(/wacht op je tot (maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag) \d+ /);
  const state = await booking();
  state.publishing.lastAt = Date.now() - 10000;
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].webContents.send('mail:event', { type: 'booking', payload: s }), state);
  await expect(page().locator('[data-booking-publish]')).toHaveText('Laatst bijgewerkt vanaf deze computer: zojuist');
  // A meeting type's row names what it changes, and its editor opens on Wanneer gasten kunnen boeken.
  await call('bookingSave', { types: [{ ...state.settings.types[0], bufferAfter: 15, minNotice: 1440, dailyLimit: 1 }] });
  const type = page().locator('[data-a="booking-type:0"]');
  await expect(type.locator('.desc')).toHaveText('30 min · 15 min vrije tijd erna · Minimaal 1 dag van tevoren · Hooguit 1 per dag');
  await type.click();
  await expect(page().locator('[data-section="when"] summary')).toHaveText('Wanneer gasten kunnen boeken');
  await expect(page().locator('#booking-buffer-help')).toHaveText('Houdt tijd vrij rond elke afspraak, zodat gasten niet direct aansluitend op je andere afspraken kunnen boeken.');
});

test('a notice button acts on its own notice, named by id', async () => {
  await pageOn();
  const first = await server.book({ handle: HANDLE, type: '30min', start: slot(3, 10), guest: { name: 'Ann Example' } });
  const second = await server.book({ handle: HANDLE, type: '30min', start: slot(4, 11), guest: { name: 'Bob Example' } });
  await call('bookingSync');
  await server.guestCancel({ handle: HANDLE, id: first.id });
  await server.guestCancel({ handle: HANDLE, id: second.id });
  await call('bookingSync');
  await openBookingPage();
  const notices = page().locator('.booking-notice');
  await expect(notices).toHaveCount(2);
  const bob = page().locator(`[data-a="booking-notice:${encodeURIComponent(`guestCancelled:${second.id}`)}:dismiss"]`);
  await expect(bob).toHaveCount(1);
  await bob.click();
  await expect(notices).toHaveCount(1);
  const left = (await booking()).notices.map((n) => n.id);
  expect(left).toEqual([`guestCancelled:${first.id}`]);

  // An overlap notice's Cancel booking asks first, as the bookings list does.
  const third = await server.book({ handle: HANDLE, type: '30min', start: slot(5, 10), guest: { name: 'Cleo Example' } });
  await call('bookingSync');
  await app.evaluate(({}, id) => {
    const b = global.__semBooking;
    b.addNotice('overlap', b.file.rows[id], 'Cleo');
    b.changed();
  }, third.id);
  const cancel = page().locator(`[data-a="booking-notice:${encodeURIComponent(`overlap:${third.id}`)}:cancel"]`);
  await expect(cancel).toHaveCount(1);
  await cancel.click();
  await expect(win.locator('.scrim [name="check"]')).toBeChecked();
  expect(published().bookings.get(third.id).status).toBe('confirmed');
  await win.locator('.scrim .buttons button', { hasText: 'Cancel booking' }).click();
  await expect(win.locator('#toast')).toHaveText('Booking cancelled', { timeout: 15000 });
  expect(published().bookings.get(third.id)).toMatchObject({ status: 'cancelled', reason: 'host_cancelled' });
});
