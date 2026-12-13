'use strict';
const { test, expect, launchElectron, firstWindow, chooseDemo, closeApp } = require('./helpers');

test('booking settings publish a handle and link for the demo calendar', async ({ profile }) => {
  const { startRealServer, realServerAvailable } = require('../fixtures/real-server');
  test.skip(!realServerAvailable() && !process.env.CI && !process.env.RUKOO_REQUIRE_REAL_SERVER, 'Install server dependencies for the booking journey');
  const server = await startRealServer({ vars: { SIGNUPS: 'open' } });
  let app;
  try {
    app = await launchElectron(profile, { keyring: true, env: { RUKOO_ACCOUNT_SERVER: server.url } });
    const win = await firstWindow(app, [1400, 950]);
    await chooseDemo(win);
    await win.click('[data-action="settings"]');
    const page = win.locator('.page.settings');
    await page.locator('[data-section="calendar"]').click();
    await page.locator('[data-a="booking-open"]').click();
    await page.locator('[data-a="booking-account:rukoo-signup"]').click();
    const signup = page.locator('[data-form="rukoo-signup"]');
    for (const [field, value] of Object.entries({ email: 'host@example.com', password: 'a long enough password', repeat: 'a long enough password' })) {
      await signup.locator('[name="' + field + '"]').fill(value);
    }
    await signup.locator('[name="understand"]').check();
    await signup.locator('button[type=submit]').click();
    await win.getByRole('button', { name: 'I saved it' }).click({ timeout: 20000 });
    const setup = page.locator('[data-form="booking-setup"]');
    await setup.locator('[name="handle"]').fill('demo-user');
    await expect(setup.locator('[data-handle-status]')).toHaveText('Available');
    await setup.locator('button[type=submit]').click();
    await expect(page.locator('.booking-url')).toHaveText(server.url + '/meet/demo-user', { timeout: 20000 });
    expect(await win.evaluate(() => window.mail.call('bookingState').then(state => state.status))).toBe('on');
  } finally {
    try { await closeApp(app); } finally { await server.close(); }
  }
});


const MARGIN = 60000;

async function clearOfMidnight() {
  const now = Date.now();
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const left = midnight.getTime() - now;
  if (left >= MARGIN) return;
  const wait = left + 1000;
  test.setTimeout(test.info().timeout + wait);
  await new Promise((resolve) => setTimeout(resolve, wait));
}

test.describe("Calendar navigation and events", () => {
  let app;
  let win;
  let dataDir;

  async function launch() {
    // A Google OAuth client makes the reconnect notice appear; nothing here signs in.
    app = await launchElectron(dataDir, {
      env: { SEM_GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com', SEM_GOOGLE_CLIENT_SECRET: 'test-secret' }
    });
    win = await firstWindow(app, [1500, 950]);
  }

  test.beforeEach(async ({ profile }) => {
    await clearOfMidnight();
    dataDir = profile;
    await launch();
    await chooseDemo(win);
  });

  test.afterEach(async () => {
    await closeApp(app);
  });
  const event = (title) => win.locator('.calendar [data-ev]', { hasText: title }).first();

  const card = () => win.locator('.cal-pop');

  async function openCalendar() {
    await win.click('[data-mode="calendar"]');
    await expect(win.locator('.calendar')).toBeVisible();
    await expect(event('Roadmap review')).toBeVisible({ timeout: 10000 });
  }

  test('switches between mail and calendar, by the sidebar and by Ctrl+1 and Ctrl+2', async () => {
    await openCalendar();
    await expect(win.locator('.listpane')).toBeHidden();
    await expect(win.locator('[data-mode="calendar"]')).toHaveAttribute('aria-selected', 'true');
    // Screen readers hear what the sidebar holds now.
    await expect(win.locator('.sidebar')).toHaveAttribute('aria-label', 'Calendars');
    await expect(win.locator('.sidebar .cal-toggle')).toHaveCount(3);
    await expect(win.locator('.cal-dayhead')).toHaveCount(7);
    await expect(win.locator('.cal-dayhead.today')).toHaveCount(1);

    await win.keyboard.press('Control+1');
    await expect(win.locator('.listpane')).toBeVisible();
    await expect(win.locator('.sidebar')).toHaveAttribute('aria-label', 'Folders');
    await expect(win.locator('.calendar')).toBeHidden();
    await win.keyboard.press('Control+2');
    await expect(win.locator('.calendar')).toBeVisible();

    // The mode survives a restart of the window.
    await win.reload();
    await expect(win.locator('.calendar')).toBeVisible({ timeout: 10000 });
    await expect(event('Roadmap review')).toBeVisible();
  });

  test('answers an invitation from its card', async () => {
    await openCalendar();
    const invite = event('Quarterly planning');
    await expect(invite).toHaveClass(/needs/);
    await invite.click();
    await expect(card().locator('h2')).toHaveText('Quarterly planning');
    await expect(card()).toContainText('3 guests');
    await expect(card()).toContainText('Joris Bakker');
    // The answers as one segmented choice, nothing chosen yet, and no status until there is an answer.
    await expect(card().getByRole('radiogroup', { name: 'Going?' }).getByRole('radio')).toHaveText(['Yes', 'Maybe', 'No']);
    await expect(card().locator('.rsvp-pill')).toHaveCount(0);
    await card().locator('[data-rsvp="accepted"]').click();
    await expect(win.locator('#toast')).toHaveText('Invitation accepted');
    await expect(card().locator('[data-rsvp="accepted"]')).toHaveAttribute('aria-checked', 'true');
    await expect(card().locator('.cal-rsvp .rsvp-pill')).toHaveText('Going');
    await expect(card().locator('.cal-rsvp .rsvp-note')).toHaveText('This event is in your calendar, which sends your answer to the organizer.');
    await expect(invite).not.toHaveClass(/needs/);
    await win.keyboard.press('Escape');
    await expect(card()).toHaveCount(0);

    // A series asks whether the answer is for this one event or all of them.
    await event('Stand-up').click();
    await card().locator('[data-rsvp="declined"]').click();
    await win.locator('.radio-row', { hasText: 'All events in the series' }).click();
    await expect(win.locator('#toast')).toHaveText('Invitation declined');
    await win.keyboard.press('Escape');
    await expect(win.locator('.calendar .cal-ev.declined', { hasText: 'Stand-up' })).toHaveCount(5);
  });

  test('creates, edits and deletes an event', async () => {
    await openCalendar();
    await win.click('[data-cal="new"]');
    await win.fill('.cal-form [name="title"]', 'Gym class');
    await win.fill('.cal-form [name="startTime"]', '18:00');
    await win.locator('.cal-form [name="startTime"]').dispatchEvent('change');
    // Moving the start moves the end along: the event keeps its hour.
    await expect(win.locator('.cal-form [name="endTime"]')).toHaveValue('19:00');
    await win.fill('.cal-form [name="location"]', 'Sportcentrum');
    await win.click('.dialog .buttons button.primary');
    await expect(win.locator('#toast')).toHaveText('Event created');
    await expect(event('Gym class')).toContainText('18:00 – 19:00');

    await event('Gym class').click();
    await card().locator('[data-pop="edit"]').click();
    await expect(win.locator('.cal-form [name="title"]')).toHaveValue('Gym class');
    await win.fill('.cal-form [name="title"]', 'Yoga class');
    await win.fill('.cal-form [name="endTime"]', '17:00');
    await win.click('.dialog .buttons button.primary');
    await expect(win.locator('.cal-form .error')).toHaveText('The event ends before it starts.');
    await win.fill('.cal-form [name="endTime"]', '19:30');
    await win.keyboard.press('Enter');
    await expect(event('Yoga class')).toContainText('18:00 – 19:30');
    await expect(event('Gym class')).toHaveCount(0);

    await event('Yoga class').click();
    await win.keyboard.press('Delete');
    await win.locator('.dialog .buttons button.danger').click();
    await expect(win.locator('#toast')).toHaveText('Event deleted');
    await expect(event('Yoga class')).toHaveCount(0);
    // A new event starts at the next half hour. From 23:30 on a Sunday that is in next week, where the calendar went to
    // show it; Today brings back the week with the demo's events.
    await win.click('[data-cal="today"]');

    // An event with guests in the demo account changes without asking to email them: nobody gets those emails.
    await event('Roadmap review').click();
    await card().locator('[data-pop="edit"]').click();
    await win.fill('.cal-form [name="title"]', 'Roadmap review (moved)');
    await win.click('.dialog .buttons button.primary');
    await expect(event('Roadmap review (moved)')).toBeVisible();
    await expect(win.locator('.dialog')).toHaveCount(0);

    // A one-day all-day event turned into a timed one becomes nine to ten instead of ending where it starts.
    await win.locator('.cal-allday-cell').first().click();
    // A click or drag on the grid opens the quick popover (calendar-event.js); More options opens the dialog with its times.
    await win.locator('.cal-quick [data-quick="more"]').click();
    await expect(win.locator('.cal-form [name="allDay"]')).toBeChecked();
    await win.fill('.cal-form [name="title"]', 'Workshop prep');
    await win.uncheck('.cal-form [name="allDay"]');
    await expect(win.locator('.cal-form [name="startTime"]')).toHaveValue('09:00');
    await expect(win.locator('.cal-form [name="endTime"]')).toHaveValue('10:00');
    await expect(win.locator('.cal-form [name="endDate"]')).toHaveValue(await win.locator('.cal-form [name="startDate"]').inputValue());
    await win.click('.dialog .buttons button.primary');
    await expect(win.locator('.cal-form')).toHaveCount(0);
    await expect(event('Workshop prep')).toContainText('09:00 – 10:00');

    // An empty spot in the grid starts an event at that half hour.
    await win.locator('.cal-scroll').evaluate((el) => (el.scrollTop = 0));
    const col = win.locator('.cal-col').nth(2);
    const box = await col.boundingBox();
    await win.mouse.click(box.x + 20, box.y + 6 * 56 + 30);
    // A click or drag on the grid opens the quick popover (calendar-event.js); More options opens the dialog with its times.
    await win.locator('.cal-quick [data-quick="more"]').click();
    await expect(win.locator('.cal-form [name="startTime"]')).toHaveValue('06:30');
    await expect(win.locator('.cal-form [name="endTime"]')).toHaveValue('07:30');
    await win.keyboard.press('Escape');
    await expect(win.locator('.cal-form')).toHaveCount(0);
  });

  test('hides a calendar, switches views and moves through the weeks by keyboard', async () => {
    await openCalendar();
    const work = win.locator('.sidebar .cal-toggle', { hasText: 'Work' });
    await work.click();
    await expect(work).toHaveAttribute('aria-checked', 'false');
    await expect(event('Quarterly planning')).toHaveCount(0);
    await expect(event('Lunch with Sanne')).toBeVisible();
    await work.click();
    await expect(event('Quarterly planning')).toBeVisible();
    const title = win.locator('.cal-title');
    const thisWeek = await win.locator('.cal-dayhead').first().getAttribute('data-cal-day');
    // The keyboard leaves the sidebar: a click on the empty corner above the hours (the title opens Go to date).
    await win.locator('.cal-days .cal-gutter').click();
    await win.keyboard.press('ArrowRight');
    await expect(win.locator('.cal-dayhead').first()).not.toHaveAttribute('data-cal-day', thisWeek);
    await expect(event('KL1691 Amsterdam to Lisbon')).toBeVisible();
    await win.keyboard.press('t');
    await expect(win.locator('.cal-dayhead').first()).toHaveAttribute('data-cal-day', thisWeek);

    await win.keyboard.press('d');
    await expect(win.locator('.cal-dayhead')).toHaveCount(1);
    await expect(win.locator('[data-cal-view="day"]')).toHaveAttribute('aria-selected', 'true');
    await win.keyboard.press('u');
    await expect(title).toHaveText('Upcoming');
    await expect(win.locator('.cal-list-day').first()).toBeVisible();
    const flight = win.locator('.cal-row', { hasText: 'KL1691 Amsterdam to Lisbon' });
    await expect(flight).toBeVisible();
    // A row hangs from its first line: the time and the title start at the same height.
    const tops = await flight.evaluate((row) => [row.querySelector('.cal-row-time > span').getBoundingClientRect().top, row.querySelector('.cal-row-title').getBoundingClientRect().top]);
    expect(Math.abs(tops[0] - tops[1])).toBeLessThan(1);
    await expect(flight.locator('.cal-row-time .rel')).toHaveText('2 hrs, 40 mins');
    await expect(flight.locator('.cal-row-sub')).toContainText('Amsterdam Airport Schiphol');
    // The stand-up's guests besides the user show as faces.
    await expect(win.locator('.cal-row', { hasText: 'Stand-up' }).first().locator('.cal-people .avatar')).toHaveCount(2);
    await win.click('[data-cal-view="week"]');
    await expect(win.locator('.cal-dayhead')).toHaveCount(7);

    await win.keyboard.press('n');
    await expect(win.locator('.cal-form')).toBeVisible();
    await win.keyboard.press('Escape');
  });
});

test.describe("Month view", () => {
  let app;
  let win;
  let dataDir;

  async function launch() {
    app = await launchElectron(dataDir);
    win = await firstWindow(app, [1500, 950]);
  }

  test.beforeEach(async ({ profile }) => {
    await clearOfMidnight();
    dataDir = profile;
    await launch();
    await chooseDemo(win);
  });

  test.afterEach(async () => {
    await closeApp(app);
  });
  const event = (title) => win.locator('.calendar [data-ev]', { hasText: title }).first();

  const remindersNotice = () => win.locator('.cal-notice', { hasText: 'Rukoo now reminds you of events' });

  async function openCalendar({ keepNotice = false } = {}) {
    await win.click('[data-mode="calendar"]');
    await expect(win.locator('.calendar')).toBeVisible();
    await expect(event('Roadmap review')).toBeVisible({ timeout: 10000 });
    if (!keepNotice && (await remindersNotice().count())) {
      await remindersNotice().locator('button', { hasText: 'Got it' }).click();
      await expect(remindersNotice()).toHaveCount(0);
    }
  }

  const shiftDays = (ms, n) => win.evaluate(([ms, n]) => {
    const d = new Date(ms);
    d.setDate(d.getDate() + n);
    return d.getTime();
  }, [ms, n]);

  const timeOn = (day, h, m = 0) => win.evaluate(([day, h, m]) => {
    const d = new Date(day);
    d.setHours(h, m, 0, 0);
    return d.getTime();
  }, [day, h, m]);
  const today = () => win.evaluate(() => new Date().setHours(0, 0, 0, 0));

  const demoAccount = () => win.evaluate(() => document.querySelector('.sidebar [data-cal-toggle]').dataset.calToggle.split('\n')[0]);

  test('the month view shows whole weeks, steps by month, and a full day says how many more it has', async () => {
    await openCalendar();
    await win.keyboard.press('m');
    await expect(win.locator('[data-cal-view="month"]')).toHaveAttribute('aria-selected', 'true');
    const thisMonth = await win.evaluate(() => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(new Date()));
    await expect(win.locator('.cal-title')).toHaveText(thisMonth);
    const weeks = await win.locator('.cal-mweek').count();
    expect(weeks).toBeGreaterThanOrEqual(4);
    expect(weeks).toBeLessThanOrEqual(6);
    await expect(win.locator('.cal-mname')).toHaveCount(7);
    await expect(win.locator('.cal-mchip', { hasText: 'Roadmap review' })).toBeVisible();
    // The offsite runs over several days as one bar.
    await expect(win.locator('.cal-mchip.span', { hasText: 'Team offsite' }).first()).toBeVisible();

    await win.click('[data-cal="next"]');
    const nextMonth = await win.evaluate(() => {
      const d = new Date();
      return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(new Date(d.getFullYear(), d.getMonth() + 1, 1));
    });
    await expect(win.locator('.cal-title')).toHaveText(nextMonth);
    await win.keyboard.press('k');
    await expect(win.locator('.cal-title')).toHaveText(thisMonth);

    // Eight more events today: the day can't show them all.
    const day = await today();
    const accountId = await demoAccount();
    for (let i = 0; i < 8; i++) {
      const start = await timeOn(day, 6 + i);
      await win.evaluate(([accountId, start, i]) => window.mail.call('calendarCreate', { accountId, calendarId: 'personal', title: `Extra ${i}`, allDay: false, start, end: start + 1800000 }), [accountId, start, i]);
    }
    const more = win.locator(`.cal-mmore[data-cal-more="${day}"]`);
    await expect(more).toBeVisible({ timeout: 10000 });
    const hidden = Number((await more.textContent()).match(/\d+/)[0]);
    expect(await more.textContent()).toBe(`+${hidden} more`);
    // What shows plus what the button counts is every event of the day.
    const shown = await win.evaluate((day) => {
      const cell = document.querySelector(`.cal-mcell[data-cal-mday="${day}"]`);
      const week = cell.closest('.cal-mweek');
      const column = Number(cell.style.gridColumnStart) - 1;
      return [...week.querySelectorAll('.cal-mchip')].filter((chip) => {
        const [from, span] = chip.style.gridColumn.split('/').map((s) => Number(s.replace(/\D/g, '')) || 1);
        return column >= from - 1 && column <= from - 1 + span - 1;
      }).length;
    }, day);
    await more.click();
    await expect(win.locator('[data-cal-view="day"]')).toHaveAttribute('aria-selected', 'true');
    await expect(win.locator('.cal-dayhead')).toHaveCount(1);
    await expect(win.locator('.cal-dayhead')).toHaveAttribute('data-cal-day', String(day));
    const all = (await win.locator('.cal-col [data-ev]').count()) + (await win.locator('.cal-allday [data-ev]').count());
    expect(shown + hidden).toBe(all);

    // A day's number opens that day too.
    await win.keyboard.press('m');
    const other = await shiftDays(day, 1);
    await win.locator(`.cal-mnum[data-cal-day="${other}"]`).click();
    await expect(win.locator('.cal-dayhead')).toHaveAttribute('data-cal-day', String(other));
  });
});

test.describe("Recurring events", () => {
  let app;
  let win;

  test.beforeEach(async () => { await clearOfMidnight(); });

  test.beforeEach(async ({ desktop }) => { ({ app, win } = desktop); });
  const event = (title) => win.locator('.calendar [data-ev]', { hasText: title }).first();

  const card = () => win.locator('.cal-pop');
  const form = () => win.locator('.dialog .cal-form');

  const save = () => win.click('.dialog .buttons button.primary');
  const remindersNotice = () => win.locator('.cal-notice', { hasText: 'Rukoo now reminds you of events' });

  async function openCalendar() {
    await win.click('[data-mode="calendar"]');
    await expect(win.locator('.calendar')).toBeVisible();
    await expect(event('Roadmap review')).toBeVisible({ timeout: 10000 });
    if (await remindersNotice().count()) {
      await remindersNotice().locator('button', { hasText: 'Got it' }).click();
      await expect(remindersNotice()).toHaveCount(0);
    }
  }

  const stored = () =>
    win.evaluate(() => {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7);
      return window.mail.call('calendarView', { start: d.getTime(), end: d.getTime() + 49 * 86400000 }).then((v) => v.events);
    });
  const storedAll = async (title) => (await stored()).filter((e) => e.title === title).sort((a, b) => a.start - b.start);

  const dateText = (ms) =>
    win.evaluate((ms) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }, ms);

  const timeOn = (day, h, m = 0) =>
    win.evaluate(([day, h, m]) => {
      const d = new Date(day);
      d.setHours(h, m, 0, 0);
      return d.getTime();
    }, [day, h, m]);

  const shiftDays = (ms, n) =>
    win.evaluate(([ms, n]) => {
      const d = new Date(ms);
      d.setDate(d.getDate() + n);
      return d.getTime();
    }, [ms, n]);
  const column = (n) => win.locator('.cal-col').nth(n);

  const scrollGrid = (hour) => win.locator('.cal-scroll').evaluate((el, top) => (el.scrollTop = top), hour * 56);

  async function set(name, value) {
    await win.fill(`.cal-form [name="${name}"]`, value);
    await win.locator(`.cal-form [name="${name}"]`).dispatchEvent('change');
  }

  async function openMore() {
    const toggle = win.locator('.cal-form [data-extras]');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(win.locator('.cal-form .cal-extras-body')).not.toHaveAttribute('inert', '');
  }

  async function watchCalls() {
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      const original = ipcMain._invokeHandlers.get('mail:call');
      global.__calls = [];
      global.__booking = [];
      global.__details = {};
      global.__fail = {};
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.ipc.removeHandler('mail:call');
        w.webContents.ipc.handle('mail:call', async (event, method, args) => {
          global.__calls.push([method, JSON.parse(JSON.stringify(args || []))]);
          const fail = global.__fail[method];
          if (fail) {
            delete global.__fail[method];
            await new Promise((done) => setTimeout(done, fail.delay));
            return { ok: false, error: fail.error };
          }
          if (method === 'bookingAction') {
            global.__booking.push(args);
            return { ok: true, result: null };
          }
          if (method === 'bookingDetails') return { ok: true, result: global.__details[args[0]] || null };
          return original(event, method, args);
        });
      }
    });
  }

  const callsTo = (method) => app.evaluate(({}, method) => global.__calls.filter(([m]) => m === method).map(([, args]) => args), method);

  test('a weekly series from the repeat presets; a change to this and following, then to all events', async () => {
    await openCalendar();
    await watchCalls();
    const thursday = await column(3).evaluate((el) => Number(el.dataset.calCol));
    await win.click('[data-cal="new"]');
    await form().locator('[name="title"]').fill('Weekly sync');
    await set('startDate', await dateText(thursday));
    await set('startTime', '17:30');
    await openMore();
    const repeat = form().locator('[name="repeat"]');
    // The presets follow the start date.
    await expect(repeat.locator('option[value="weekly"]')).toHaveText('Weekly on Thursday');
    await expect(repeat.locator('option[value="none"]')).toHaveText('Does not repeat');
    await repeat.selectOption('weekly');
    await expect(form().locator('[data-extras-sum]')).toHaveText('Weekly on Thursday');
    await save();
    await expect(form()).toHaveCount(0);
    await expect.poll(async () => (await storedAll('Weekly sync')).length).toBeGreaterThanOrEqual(5);
    const first = (await storedAll('Weekly sync'))[0];
    expect(first.start).toBe(await timeOn(thursday, 17, 30));
    // The rule names the week's first day (Monday in English), as the editor always writes it. The calendar may
    // leave out WKST=MO, Monday being the default.
    expect((await callsTo('calendarCreate'))[0][0].recurrence).toBe('FREQ=WEEKLY;BYDAY=TH;WKST=MO');
    const series = await win.evaluate((id) => window.mail.call('calendarSeries', id), first.id);
    expect(series.rule).toMatch(/^FREQ=WEEKLY;BYDAY=TH(;WKST=MO)?$/);

    // Two weeks on: this and following.
    await win.locator('.cal-days .cal-gutter').click();
    await win.keyboard.press('j');
    await win.keyboard.press('j');
    await scrollGrid(16);
    await event('Weekly sync').click();
    await card().locator('[data-pop="edit"]').click();
    await expect(form().locator('.note')).toHaveText('This event repeats. When you save, you choose which events change.');
    // The rule shows as its preset once the series is read.
    await openMore();
    await expect(form().locator('[name="repeat"]')).toHaveValue('weekly');
    await form().locator('[name="title"]').fill('Weekly sync (new room)');
    await save();
    const choice = win.locator('.dialog .radio-row');
    await expect(choice).toHaveText(['This event', 'This and following events', 'All events in the series']);
    await choice.filter({ hasText: 'This and following events' }).click();
    await expect(form()).toHaveCount(0);
    await expect.poll(async () => (await storedAll('Weekly sync (new room)')).length).toBeGreaterThanOrEqual(3);
    const before = await storedAll('Weekly sync');
    expect(before.map((e) => e.start)).toEqual([await timeOn(thursday, 17, 30), await timeOn(await shiftDays(thursday, 7), 17, 30)]);
    expect((await storedAll('Weekly sync (new room)'))[0].start).toBe(await timeOn(await shiftDays(thursday, 14), 17, 30));
    // The rule wasn't touched, so it wasn't sent; the series' version came from calendarSeries.
    const [, input, opts] = (await callsTo('calendarUpdate')).pop();
    expect(input.title).toBe('Weekly sync (new room)');
    expect('recurrence' in input).toBe(false);
    expect(opts.scope).toBe('following');
    expect(await callsTo('calendarSeries')).not.toHaveLength(0);

    // A new rule is for the series: this and following, or all, never this one event.
    await event('Weekly sync (new room)').click();
    await card().locator('[data-pop="edit"]').click();
    await openMore();
    await expect(form().locator('[name="repeat"]')).toHaveValue('weekly');
    await form().locator('[name="repeat"]').selectOption('daily');
    await save();
    await expect(choice).toHaveText(['This and following events', 'All events in the series']);
    await win.locator('.dialog .buttons button', { hasText: 'Cancel' }).last().click();
    // Cancelling the question goes back to the dialog with what was chosen.
    await expect(form().locator('[name="repeat"]')).toHaveValue('daily');
    await win.keyboard.press('Escape');

    // Back to this week: all events of the first half.
    await win.keyboard.press('t');
    await scrollGrid(16);
    await event('Weekly sync').click();
    await card().locator('[data-pop="edit"]').click();
    await form().locator('[name="location"]').fill('Room 2.04');
    await save();
    await choice.filter({ hasText: 'All events in the series' }).click();
    await expect(form()).toHaveCount(0);
    await expect.poll(async () => (await storedAll('Weekly sync')).map((e) => e.location)).toEqual(['Room 2.04', 'Room 2.04']);
    expect((await storedAll('Weekly sync (new room)')).every((e) => e.location === '')).toBe(true);
  });
});

test.describe("Availability", () => {

  let app;
  let win;
  let dataDir;

  async function launch() {
    app = await launchElectron(dataDir);
    win = await firstWindow(app, [1500, 950]);
  }

  test.beforeEach(async ({ profile }) => {
    dataDir = profile;
    await launch();
    await chooseDemo(win);
  });

  test.afterEach(async () => {
    await closeApp(app);
  });
  const panel = () => win.locator('.calendar .cal-panel');

  const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());

  async function openCalendar() {
    await win.click('[data-mode="calendar"]');
    await expect(win.locator('.calendar [data-ev]').first()).toBeVisible({ timeout: 10000 });
  }

  async function openPanel() {
    await win.click('[data-cal-panel="free"]');
    await expect(panel().locator('h2')).toHaveText('Availability');
    // Every period has its label, the composer's default first.
    await expect(panel().locator('[data-free="range"] option')).toHaveText(['Next 7 days', 'This week', 'Next week', 'Next 14 days']);
    await panel().locator('[data-free="range"]').selectOption('days14');
    await expect(panel().locator('.free-slot').first()).toBeVisible({ timeout: 10000 });
    await expect(panel().locator('.free-days')).not.toHaveClass(/busy/);
  }

  const panelTimes = () =>
    panel()
      .locator('.free-day')
      .evaluateAll((days) => days.map((d) => [...d.querySelectorAll('.free-time')].map((x) => x.textContent.replace(/\s/g, '')).join(',')));

  test('the panel lists open time from main by day, shows it on the grid and copies it as text', async () => {
    await openCalendar();
    await openPanel();
    // The demo account's own calendars count; the read-only birthdays don't.
    const counted = await win.evaluate(() => window.mail.call('calendarList').then((list) => list.flatMap((a) => a.calendars).filter((c) => c.availability).length));
    expect(counted).toBe(2);
    await expect(panel().locator('[data-free-act="checked"]')).toHaveText('Checked: 2 calendars');
    await panel().locator('[data-free-act="checked"]').click();
    await expect(panel().locator('.free-checked li')).toHaveCount(3);
    await expect(panel().locator('.free-checked')).toContainText('Work');
    await expect(panel().locator('.free-checked')).not.toContainText('Birthdays');

    // Copy as text: main's lines and the zone, which are the same times the panel shows.
    await panel().locator('[data-free-act="copy"]').click();
    await expect(win.locator('#toast')).toHaveText('Open times copied');
    const text = await clipboard();
    const lines = text.split('\n');
    const zone = await win.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(lines.pop()).toBe(`Times in ${zone}`);
    expect(lines.length).toBeGreaterThan(2);
    // Today's first open time starts now, so a minute can tick over between the panel's read and the copy's.
    const fromNow = (list) => list.map((l, i) => (i === 0 ? l.replace(/^\d{1,2}:\d{2}/, '') : l));
    expect(fromNow(lines.map((l) => l.replace(/^[^:]*: /, '').replace(/\s/g, '')))).toEqual(fromNow(await panelTimes()));

    // A click on an open time takes the grid to that day, where the open time shows in green.
    const first = panel().locator('.free-slot').first();
    const day = new Date(Number(await first.getAttribute('data-free-day')));
    day.setHours(0, 0, 0, 0);
    await first.click();
    await expect(win.locator(`.cal-col[data-cal-col="${day.getTime()}"] .cal-hl`).first()).toBeVisible();
    // Closing the panel takes the highlight away.
    await panel().locator('[data-cal="panel-close"]').click();
    await expect(win.locator('.cal-hl')).toHaveCount(0);
  });
});
