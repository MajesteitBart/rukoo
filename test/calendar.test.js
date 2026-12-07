'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

describe("Calendar store and Google transport", () => {
  const path = require('path');
  const { tempDir } = require('./tmp');
  const { DemoCalendar } = require('../src/main/calendar/demo');
  const { fakeCalendar, monday, at, iso, day } = require('./fixtures/google-calendar');

  const fs = require('fs');
  const { Engine } = require('../src/main/engine');
  const { Calendars } = require('../src/main/calendar');
  const { CALENDAR_SCOPES } = require('../src/main/google');

  function setup(fake, { scopes = CALENDAR_SCOPES, extra = [] } = {}) {
    const dataDir = tempDir('sem-cal-');
    fs.writeFileSync(
      path.join(dataDir, 'accounts.json'),
      JSON.stringify([{ id: 'g1', type: 'imap', provider: 'google', auth: 'oauth2', email: 'me@example.com', color: '#4a7dff', secret: 'rt', scopes: ['https://mail.google.com/', ...scopes] }, ...extra])
    );
    const google = { available: () => true, refresh: async () => ({ accessToken: 'token-1', expiresAt: Date.now() + 3600000 }) };
    const engine = new Engine({ dataDir, google }).init();
    const calendars = new Calendars({ engine, fetchImpl: fake.fetchImpl });
    return { engine, calendars, dataDir };
  }

  async function settle(calendars) {
    for (let i = 0; i < 5; i++) await Promise.all([...calendars.queues.values()]);
  }

  const DAY = 86400000;

  test('a view fetches its weeks once, with expanded recurring events, and later only the missing weeks', async () => {
    const m = monday();
    const fake = fakeCalendar({
      events: [
        { id: 'e1', summary: 'Planning', start: { dateTime: iso(at(m, 1, 14)), timeZone: 'Europe/Amsterdam' }, end: { dateTime: iso(at(m, 1, 15, 30)) } },
        { id: 'e2', summary: 'Offsite', start: { date: day(at(m, 3, 0)) }, end: { date: day(at(m, 5, 0)) } },
        { id: 'e3', summary: 'Office', eventType: 'workingLocation', start: { date: day(at(m, 2, 0)) }, end: { date: day(at(m, 3, 0)) } },
        { id: 'far', summary: 'Next month', start: { dateTime: iso(at(m, 30, 9)) }, end: { dateTime: iso(at(m, 30, 10)) } }
      ]
    });
    // Not a colour Rukoo takes.
    fake.calendars.find((c) => c.id === 'team@example.com').backgroundColor = 'teal';
    const { calendars } = setup(fake);
    const week = { start: m, end: m + 7 * DAY };
    const first = calendars.view(week);
    assert.equal(first.accounts[0].loading, true);
    assert.deepEqual(first.events, []);
    await settle(calendars);

    const second = calendars.view(week);
    assert.equal(second.accounts[0].loading, false);
    // Team comes without selected, which Google means as switched off in Google Calendar. Each calendar keeps the colour
    // it has in Google Calendar; one Google gives in another form leaves it without, and it takes the palette's colour
    // for its place: the third calendar, two steps on from the account's blue.
    assert.deepEqual(second.accounts[0].calendars.map((c) => [c.name, c.writable, c.selected, c.providerColor, c.defaultColor, c.color]), [
      ['me@example.com', true, true, '#9fe1e7', '#9fe1e7', '#9fe1e7'],
      ['Holidays', false, false, '#16a765', '#16a765', '#16a765'],
      ['Team', true, false, null, '#c56cf0', '#c56cf0']
    ]);
    const titles = second.events.map((e) => e.title).sort();
    assert.deepEqual(titles, ['Offsite', 'Planning'], 'working locations are left out');
    const offsite = second.events.find((e) => e.title === 'Offsite');
    assert.equal(offsite.allDay, true);
    assert.equal(offsite.start, at(m, 3, 0).getTime(), 'all-day events start at local midnight');
    assert.equal(offsite.endDate, day(at(m, 5, 0)));

    const lists = fake.requests.filter((r) => r.path.endsWith('/events'));
    assert.equal(lists.length, 3, 'one list per calendar; free/busy-only calendars are skipped');
    assert.equal(lists[0].query.singleEvents, 'true');
    assert.equal(lists[0].query.orderBy, 'startTime');
    // Two weeks around the view, and two days more on each side for calendars in another time zone.
    assert.equal(Date.parse(lists[0].query.timeMin), m - 16 * DAY);
    assert.equal(Date.parse(lists[0].query.timeMax), m + 23 * DAY);

    // Next week lies inside the fetched stretch: no request.
    fake.requests.length = 0;
    calendars.view({ start: m + 7 * DAY, end: m + 14 * DAY });
    await settle(calendars);
    assert.equal(fake.requests.length, 0);

    // A month ahead: only the weeks after the cached stretch are fetched, and the calendars are not listed again.
    calendars.view({ start: m + 28 * DAY, end: m + 35 * DAY });
    await settle(calendars);
    assert.ok(fake.requests.every((r) => r.path.endsWith('/events')));
    assert.ok(fake.requests.every((r) => Date.parse(r.query.timeMin) === m + 19 * DAY));
    const later = calendars.view({ start: m + 28 * DAY, end: m + 35 * DAY });
    assert.deepEqual(later.events.map((e) => e.title), ['Next month']);
  });

  test('a change or deletion made on an older version than Google has is refused, and the cache gets the latest one', async () => {
    const m = monday();
    const mine = { organizer: { email: 'me@example.com', self: true } };
    const fake = fakeCalendar({
      events: [
        { id: 'p1', summary: 'Planning', location: 'Room 1', start: { dateTime: iso(at(m, 1, 9)) }, end: { dateTime: iso(at(m, 1, 10)) }, ...mine },
        { id: 'p2', summary: 'Retro', start: { dateTime: iso(at(m, 2, 9)) }, end: { dateTime: iso(at(m, 2, 10)) }, ...mine }
      ]
    });
    const { calendars } = setup(fake);
    const week = { start: m, end: m + 7 * DAY };
    calendars.view(week);
    await settle(calendars);
    const opened = calendars.view(week).events.find((e) => e.eventId === 'p1');
    assert.equal(opened.etag, '"1"');

    // Someone moves the meeting to another room in Google Calendar while the dialog is open.
    Object.assign(fake.store.find((e) => e.id === 'p1'), { location: 'Room 2', etag: '"9"' });
    const input = { title: 'Planning (moved)', location: 'Room 1', description: '', allDay: false, start: opened.start, end: opened.end };
    await assert.rejects(calendars.update(opened.id, input, { etag: opened.etag }), (err) => err.code === 'changed');
    assert.equal(fake.requests.filter((r) => r.method === 'PATCH').pop().ifMatch, '"1"');
    assert.deepEqual([fake.store.find((e) => e.id === 'p1').summary, fake.store.find((e) => e.id === 'p1').location], ['Planning', 'Room 2'], 'Google keeps the other change');
    const latest = calendars.view(week).events.find((e) => e.eventId === 'p1');
    assert.deepEqual([latest.location, latest.etag], ['Room 2', '"9"'], 'the cache has the version from Google now');

    // Saved again on that version, the change goes through.
    const saved = await calendars.update(latest.id, { ...input, location: 'Room 2' }, { etag: latest.etag });
    assert.deepEqual([saved.title, saved.location], ['Planning (moved)', 'Room 2']);

    // A deletion on an older version is refused as well, and nothing is deleted.
    const retro = calendars.view(week).events.find((e) => e.eventId === 'p2');
    fake.store.find((e) => e.id === 'p2').etag = '"12"';
    await assert.rejects(calendars.remove(retro.id, { etag: retro.etag }), (err) => err.code === 'changed');
    assert.ok(fake.store.some((e) => e.id === 'p2'));
    assert.equal(calendars.view(week).events.find((e) => e.eventId === 'p2').etag, '"12"');
  });

  test('the demo calendar seeds a week of sample events and keeps changes', async () => {
    const file = path.join(tempDir('sem-dc-'), 'demo-calendar.json');
    const demo = new DemoCalendar(file, { name: 'Demo User' });
    const cals = await demo.calendars();
    assert.deepEqual(cals.map((c) => [c.id, c.writable]), [['personal', true], ['work', true], ['birthdays', false]]);
    const m = monday();
    const work = await demo.events(cals[1], m, m + 7 * DAY);
    const invite = work.find((e) => e.title === 'Quarterly planning');
    assert.equal(invite.response, 'needsAction');
    assert.equal(work.filter((e) => e.seriesId === 'standup').length, 5);

    await demo.respond(cals[1], invite, 'accepted');
    const made = await demo.create(cals[0], { title: 'Gym', location: '', description: '', allDay: false, start: m + DAY, end: m + DAY + 3600000 });
    await demo.update(cals[0], made, { title: 'Gym class', location: 'Downtown', description: '', allDay: false, start: m + DAY, end: m + DAY + 3600000 });
    const standup = work.find((e) => e.seriesId === 'standup');
    await demo.remove(cals[1], standup, { series: true });
    // A Save tried again with the same id changes the event it made.
    await demo.create(cals[0], { id: 'retry12345', title: 'Swim', location: '', description: '', allDay: false, start: m + 2 * DAY, end: m + 2 * DAY + 3600000 });
    await demo.create(cals[0], { id: 'retry12345', title: 'Swim lesson', location: '', description: '', allDay: false, start: m + 2 * DAY, end: m + 2 * DAY + 3600000 });
    assert.deepEqual((await demo.events(cals[0], m, m + 7 * DAY)).filter((e) => e.eventId === 'retry12345').map((e) => e.title), ['Swim lesson']);

    const again = new DemoCalendar(file, { name: 'Demo User' });
    const personal = await again.events(cals[0], m, m + 7 * DAY);
    assert.equal(personal.find((e) => e.eventId === made.eventId).title, 'Gym class');
    const workAgain = await again.events(cals[1], m - 14 * DAY, m + 42 * DAY);
    assert.equal(workAgain.find((e) => e.title === 'Quarterly planning').response, 'accepted');
    assert.equal(workAgain.filter((e) => e.seriesId === 'standup').length, 0);
  });
});

describe("CalDAV discovery and conditional writes", () => {
  const { caldavServer } = require('./fixtures/caldav-server');
  const { CalDavCalendar, discoverCalDav } = require('../src/main/calendar/caldav');

  const DAY = 86400000;

  const ME = 'me@example.com';

  const VTIMEZONE = [
    'BEGIN:VTIMEZONE',
    'TZID:Europe/Amsterdam',
    'BEGIN:DAYLIGHT',
    'TZOFFSETFROM:+0100',
    'TZOFFSETTO:+0200',
    'TZNAME:CEST',
    'DTSTART:19700329T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
    'END:DAYLIGHT',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0200',
    'TZOFFSETTO:+0100',
    'TZNAME:CET',
    'DTSTART:19701025T030000',
    'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
    'END:STANDARD',
    'END:VTIMEZONE'
  ];

  const ics = (...lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...lines.flat(), 'END:VCALENDAR', ''].join('\r\n');

  const vevent = (...lines) => ['BEGIN:VEVENT', 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'];

  const STANDUP = ics(
    VTIMEZONE,
    vevent('UID:standup', 'DTSTART;TZID=Europe/Amsterdam:20260316T093000', 'DTEND;TZID=Europe/Amsterdam:20260316T094500', 'RRULE:FREQ=WEEKLY;BYDAY=MO,TH', 'EXDATE;TZID=Europe/Amsterdam:20260326T093000', 'SUMMARY:Stand-up'),
    vevent('UID:standup', 'RECURRENCE-ID;TZID=Europe/Amsterdam:20260330T093000', 'DTSTART;TZID=Europe/Amsterdam:20260330T110000', 'DTEND;TZID=Europe/Amsterdam:20260330T111500', 'SUMMARY:Stand-up, later')
  );

  async function withServer(options, fn) {
    const server = await caldavServer(options);
    try {
      await fn(server);
    } finally {
      await server.close();
    }
  }

  function provider(server, { password = 'secret', invites = () => null, timeZone = () => 'Europe/Amsterdam' } = {}) {
    return new CalDavCalendar({ url: `${server.url}/`, credentials: () => ({ user: ME, password }), addresses: () => [ME], invites, timeZone });
  }

  async function homeCalendar(server) {
    const p = provider(server);
    p.home = server.home;
    const [home] = await p.calendars();
    return { p, home };
  }

  const WEEK = { start: Date.UTC(2026, 2, 23), end: Date.UTC(2026, 3, 1) };

  test('finds the calendars from the server address alone, through /.well-known/caldav and the principal', async () => {
    await withServer({}, async (server) => {
      const found = await discoverCalDav({ url: `${server.url}/`, user: ME, password: 'secret' });
      assert.deepEqual(found, { url: `${server.url}/`, home: server.home });
      assert.deepEqual(
        server.requests.filter((r) => r.method === 'PROPFIND').map((r) => r.path).slice(0, 3),
        ['/.well-known/caldav', '/dav/', '/dav/principals/me/']
      );

      const p = provider(server);
      p.home = found.home;
      const calendars = await p.calendars();
      // Task lists and the scheduling inbox aren't calendars for events; the first one Rukoo may write to is primary.
      // Each keeps the colour the server gives it, without the opacity Apple adds.
      assert.deepEqual(
        calendars.map((c) => ({ id: c.id, name: c.name, primary: c.primary, writable: c.writable, scheduling: c.scheduling, color: c.color })),
        [
          { id: server.calendarUrl('home'), name: 'Home', primary: true, writable: true, scheduling: false, color: '#2952a3' },
          { id: server.calendarUrl('shared'), name: 'Shared with me', primary: false, writable: false, scheduling: false, color: '#e6c800' }
        ]
      );
      assert.match(server.requests.filter((r) => r.method === 'PROPFIND').pop().body, /<a:calendar-color\/>/);
    });
  });

  test('changing one occurrence of a series writes it as an exception, on the version the user saw', async () => {
    await withServer({ objects: { 'home/standup.ics': STANDUP } }, async (server) => {
      const { p, home } = await homeCalendar(server);
      const [monday] = await p.events(home, WEEK.start, WEEK.start + DAY);
      const input = { title: 'Stand-up, longer', location: 'Room 2', description: '', allDay: false, start: monday.start, end: monday.start + 30 * 60000 };
      const changed = await p.update(home, monday, input, { etag: monday.etag });
      assert.equal(changed.eventId, monday.eventId);
      assert.equal(changed.title, 'Stand-up, longer');
      assert.equal(changed.end - changed.start, 30 * 60000);
      assert.notEqual(changed.etag, monday.etag);
      const put = server.requests.find((r) => r.method === 'PUT');
      assert.equal(put.ifMatch, monday.etag);
      const stored = server.object('home/standup.ics').data;
      // The exception names the occurrence in the series' own zone and keeps writing times in it.
      assert.match(stored, /RECURRENCE-ID;TZID=Europe\/Amsterdam:20260323T093000/);
      assert.match(stored, /DTSTART;TZID=Europe\/Amsterdam:20260323T093000/);
      assert.match(stored, /DTEND;TZID=Europe\/Amsterdam:20260323T100000/);
      assert.match(stored, /SEQUENCE:1/);
      // The rest of the series is untouched.
      const thursday = (await p.events(home, WEEK.start, WEEK.end)).find((e) => e.title === 'Stand-up, later');
      assert.ok(thursday);

      // A change made on the old version is refused.
      await assert.rejects(p.update(home, monday, input, { etag: monday.etag }), { code: 'changed' });
    });
  });

  test('a new event is written once: a Save tried again after a lost answer gives the first one the latest fields', async () => {
    await withServer({ etagOnPut: false }, async (server) => {
      const { p, home } = await homeCalendar(server);
      const input = { id: 'a1b2c3d4e5f6g7h8i9j0k1l2m3', title: 'Dentist', location: 'Main street 1', description: 'Bring the card', allDay: false, start: Date.UTC(2026, 2, 25, 7, 30), end: Date.UTC(2026, 2, 25, 8, 15) };
      const made = await p.create(home, input);
      assert.equal(made.eventId, `${server.calendarUrl('home')}a1b2c3d4e5f6g7h8i9j0k1l2m3.ics`);
      assert.equal(made.title, 'Dentist');
      assert.equal(made.start, input.start);
      assert.ok(made.canEdit);
      // The server didn't send the new version with the PUT, so Rukoo fetched it.
      assert.equal(made.etag, server.object('home/a1b2c3d4e5f6g7h8i9j0k1l2m3.ics').etag);
      const first = server.requests.find((r) => r.method === 'PUT');
      assert.equal(first.ifNoneMatch, '*');
      assert.match(first.body, /UID:a1b2c3d4e5f6g7h8i9j0k1l2m3/);
      // In the zone new events are written in, with its definition.
      assert.match(first.body, /DTSTART;TZID=Europe\/Amsterdam:20260325T083000/);
      assert.match(first.body, /BEGIN:VTIMEZONE\r\nTZID:Europe\/Amsterdam\r\n/);
      assert.match(first.body, /DESCRIPTION:Bring the card/);

      const again = await p.create(home, { ...input, title: 'Dentist, 2nd floor' });
      assert.equal(again.eventId, made.eventId);
      assert.equal(again.title, 'Dentist, 2nd floor');
      assert.deepEqual(server.names(), ['home/a1b2c3d4e5f6g7h8i9j0k1l2m3.ics']);

      // To all day, then gone.
      const allDay = await p.update(home, again, { ...input, allDay: true, startDate: '2026-03-26', endDate: '2026-03-27' }, { etag: again.etag });
      assert.deepEqual([allDay.allDay, allDay.startDate, allDay.endDate], [true, '2026-03-26', '2026-03-27']);
      assert.match(server.object('home/a1b2c3d4e5f6g7h8i9j0k1l2m3.ics').data, /DTSTART;VALUE=DATE:20260326/);
      await p.remove(home, allDay, { etag: allDay.etag });
      assert.deepEqual(server.names(), []);

      // A read-only calendar refuses.
      const shared = { id: server.calendarUrl('shared'), writable: true };
      await assert.rejects(p.create(shared, { ...input, id: 'zzzzzzzzzz' }), { code: 'read_only' });
    });
  });

  const unfold = (text) => String(text).replace(/\r\n[ \t]/g, '');
  const stored = (server, name) => unfold(server.object(name).data);
});

describe("iCalendar changes across clock changes", () => {
  const ics = require('../src/main/calendar/ics');

  const ME = 'me@example.com';

  const AMS = 'Europe/Amsterdam';

  const DAY = 86400000;

  const object = (...lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...lines.flat(), 'END:VCALENDAR', ''].join('\r\n');

  const vevent = (...lines) => ['BEGIN:VEVENT', 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'];

  const ctx = (extra = {}) => ({ cal: { id: 'cal', writable: true, invites: 'provider' }, href: 'obj', etag: null, me: new Set([ME]), ...extra });

  const unfold = (text) => String(text).replace(/\r\n[ \t]/g, '');

  const all = (obj, from, to) => ics.expand(obj, ctx(), from, to).sort((a, b) => a.start - b.start);

  const iso = (ms) => new Date(ms).toISOString();

  const input = (e, changes = {}) => ({ title: e.title, location: e.location, description: e.description, allDay: e.allDay, start: e.start, end: e.end, startDate: e.startDate || undefined, endDate: e.endDate || undefined, ...changes });

  function edit(text, rid, changes, scope = 'one', extra = {}) {
    const obj = ics.parseObject(text);
    const event = ics.pick(obj, ctx(), rid);
    const plan = ics.edit(obj, event, input(event, changes), { rid, scope, me: new Set([ME]), organizer: { address: ME, name: 'Me' }, zone: AMS, newUid: 'split', ...extra });
    return { ...plan, text: unfold(ics.serialize(obj)), obj: ics.parseObject(ics.serialize(obj)), next: plan.next ? ics.parseObject(ics.serialize(plan.next)) : null, event };
  }

  test('a time the clock shows twice is written in UTC; any other time in its zone', () => {
    const make = (start) => unfold(ics.serialize(ics.newObject({ title: 'Night', location: '', description: '', allDay: false, start, end: start + 3600000 }, { uid: 'n', zone: AMS })));
    // On 25 October 2026 Amsterdam shows 02:30 at 00:30 and again at 01:30 UTC.
    assert.match(make(Date.UTC(2026, 9, 25, 0, 30)), /DTSTART:20261025T003000Z\r\n/);
    assert.match(make(Date.UTC(2026, 9, 25, 1, 30)), /DTSTART:20261025T013000Z\r\n/);
    assert.match(make(Date.UTC(2026, 9, 25, 2, 30)), /DTSTART;TZID=Europe\/Amsterdam:20261025T033000\r\n/);
    for (const start of [Date.UTC(2026, 9, 25, 0, 30), Date.UTC(2026, 9, 25, 1, 30), Date.UTC(2026, 9, 25, 2, 30)]) {
      assert.equal(ics.pick(ics.parseObject(make(start)), ctx(), null).start, start);
    }
    // A series keeps its zone there, so the rule stays on its clock. Its first time is either of the two 02:30s,
    // depending on the reader (RFC 5545 says the first; ical.js takes the second); the next week's is 02:30 again.
    const weekly = unfold(ics.serialize(ics.newObject({ title: 'Night', location: '', description: '', allDay: false, start: Date.UTC(2026, 9, 25, 1, 30), end: Date.UTC(2026, 9, 25, 2, 30), recurrence: 'FREQ=WEEKLY;COUNT=2' }, { uid: 'w', zone: AMS })));
    assert.match(weekly, /DTSTART;TZID=Europe\/Amsterdam:20261025T023000\r\n/);
    const [first, second] = all(ics.parseObject(weekly), Date.UTC(2026, 9, 24), Date.UTC(2026, 10, 5)).map((e) => iso(e.start));
    assert.ok(['2026-10-25T00:30:00.000Z', '2026-10-25T01:30:00.000Z'].includes(first), first);
    assert.equal(second, '2026-11-01T01:30:00.000Z');
  });

  test('a change to every occurrence takes the rule along to the new day: weekday, nth weekday, day of the month and month', () => {
    const series = (rule, start) => object(vevent('UID:s', `DTSTART;TZID=Europe/Amsterdam:${start}`, `DTEND;TZID=Europe/Amsterdam:${start.slice(0, 9)}${String(Number(start.slice(9, 11)) + 1).padStart(2, '0')}${start.slice(11)}`, `RRULE:${rule}`, 'SUMMARY:S'));
    const cases = [
      // The 2nd Tuesday (10 March 2026) to the next day: the 2nd Wednesday.
      ['FREQ=MONTHLY;BYDAY=2TU', '20260310T090000', 'BYDAY=2WE'],
      // The last Friday (27 March) to the Thursday before it, still in the last seven days.
      ['FREQ=MONTHLY;BYDAY=-1FR', '20260327T090000', 'BYDAY=-1TH'],
      ['FREQ=MONTHLY;BYMONTHDAY=15', '20260315T090000', 'BYMONTHDAY=16'],
      ['FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=31', '20260331T090000', 'BYMONTH=4;BYMONTHDAY=1']
    ];
    for (const [rule, start, after] of cases) {
      const text = series(rule, start);
      const [first] = all(ics.parseObject(text), Date.UTC(2026, 2, 1), Date.UTC(2026, 3, 30));
      const rid = first.eventId.split('#')[1];
      const { text: out } = edit(text, rid, { start: first.start - (rule.includes('-1FR') ? DAY : -DAY), end: first.end - (rule.includes('-1FR') ? DAY : -DAY) }, 'all');
      assert.match(out, new RegExp(`RRULE:[^\\r]*${after}\\r\\n`), `${rule}\n${out}`);
    }
    // A rule that picks among its days can't tell what a move means.
    const setpos = series('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '20260331T090000');
    const [last] = all(ics.parseObject(setpos), Date.UTC(2026, 2, 1), Date.UTC(2026, 3, 1));
    assert.throws(() => edit(setpos, last.eventId.split('#')[1], { start: last.start - DAY, end: last.end - DAY }, 'all'), { code: 'refused' });
  });

  test('a timed series made all-day turns its excluded dates, changed occurrences and end into dates', () => {
    const text = object(
      vevent('UID:t', 'DTSTART;TZID=Europe/Amsterdam:20260302T090000', 'DTEND;TZID=Europe/Amsterdam:20260302T100000', 'RRULE:FREQ=WEEKLY;UNTIL=20260330T075959Z', 'EXDATE;TZID=Europe/Amsterdam:20260309T090000', 'SUMMARY:Retro'),
      vevent('UID:t', 'RECURRENCE-ID;TZID=Europe/Amsterdam:20260316T090000', 'DTSTART;TZID=Europe/Amsterdam:20260316T090000', 'DTEND;TZID=Europe/Amsterdam:20260316T100000', 'SUMMARY:Retro, longer')
    );
    const [first] = all(ics.parseObject(text), Date.UTC(2026, 2, 1), Date.UTC(2026, 3, 30));
    const { text: out, rid, obj } = edit(text, first.eventId.split('#')[1], { allDay: true, startDate: '2026-03-02', endDate: '2026-03-03' }, 'all');
    assert.match(out, /DTSTART;VALUE=DATE:20260302\r\n/);
    assert.match(out, /DTEND;VALUE=DATE:20260303\r\n/);
    assert.match(out, /RRULE:FREQ=WEEKLY;UNTIL=20260330\r\n/);
    assert.match(out, /EXDATE;VALUE=DATE:20260309\r\n/);
    assert.match(out, /RECURRENCE-ID;VALUE=DATE:20260316\r\n/);
    assert.doesNotMatch(out, /VTIMEZONE/);
    assert.equal(rid, '20260302');
    assert.deepEqual(all(obj, Date.UTC(2026, 1, 28), Date.UTC(2026, 3, 30)).map((e) => [e.startDate, e.title]), [['2026-03-02', 'Retro'], ['2026-03-16', 'Retro, longer'], ['2026-03-23', 'Retro'], ['2026-03-30', 'Retro']]);
  });
});

describe("Invitation routing", () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { Invitations } = require('../src/main/calendar/invitations');

  function ics({ method = 'REQUEST', uid = 'uid-1@example.com', status = 'CONFIRMED', organizer = 'daniel@example.com', sequence = 0, guests = ['sanne@example.com'] } = {}) {
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Test//EN',
      `METHOD:${method}`,
      'BEGIN:VEVENT',
      `UID:${uid}`,
      'DTSTAMP:20261029T120000Z',
      'DTSTART:20261103T090000Z',
      'DTEND:20261103T100000Z',
      'SUMMARY:Planning',
      `SEQUENCE:${sequence}`,
      `STATUS:${status}`,
      `ORGANIZER;CN=Daniel:mailto:${organizer}`,
      `ATTENDEE;CN=Daniel;PARTSTAT=ACCEPTED:mailto:${organizer}`,
      ...guests.map((g) => `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${g}`),
      'END:VEVENT',
      'END:VCALENDAR',
      ''
    ].join('\r\n');
  }

  const SANNE = { id: 'acc1', email: 'sanne@example.com', name: 'Sanne de Vries' };

  function fakeEngine(sources, accounts = [SANNE]) {
    const sent = [];
    return {
      sent,
      accounts,
      identities: (a) => [{ address: a.email, name: a.name }],
      identity: (a, address) => (!address || address.toLowerCase() === a.email ? { address: a.email, name: a.name } : null),
      ownAddresses: (id) => accounts.filter((a) => !id || a.id === id).map((a) => a.email),
      inviteSource: async (id) => sources[id] || null,
      send: async (payload, opts) => sent.push({ payload, opts })
    };
  }

  function fakeCalendars(found) {
    const calls = { respond: [], create: [], find: [] };
    return {
      calls,
      findInvite: async (query) => {
        calls.find.push(query);
        return found;
      },
      respond: async (id, response, opts) => calls.respond.push({ id, response, opts }),
      event: (id) => (found && found.id === id ? { ...found, response: calls.respond.at(-1).response } : null),
      create: async (input) => {
        calls.create.push(input);
        return { id: 'acc1:cal:new', start: input.start };
      }
    };
  }

  const dataDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rukoo-invites-'));

  test('an invitation in a calendar that can answer it is answered there, and no email goes out', async () => {
    const engine = fakeEngine({ m1: { text: ics(), method: 'REQUEST', accountId: 'acc1' } });
    const calendars = fakeCalendars({ id: 'acc1:primary:evt1', canRespond: true, response: 'needsAction' });
    const inv = new Invitations({ engine, calendars, dataDir: dataDir() });
    const state = await inv.state({ id: 'm1' });
    assert.equal(state.event.id, 'acc1:primary:evt1');
    assert.equal(state.invite.me, 'sanne@example.com');
    // Only this account's event, for this address, is the one to answer.
    assert.equal(calendars.calls.find[0].accountId, 'acc1');
    assert.equal(calendars.calls.find[0].me, 'sanne@example.com');
    assert.equal(calendars.calls.find[0].organizer, 'daniel@example.com');
    const res = await inv.answer({ id: 'm1' }, 'accepted');
    assert.equal(res.via, 'calendar');
    assert.deepEqual(calendars.calls.respond, [{ id: 'acc1:primary:evt1', response: 'accepted', opts: { series: false } }]);
    assert.equal(engine.sent.length, 0);
  });

  test('otherwise the answer goes to the organizer by email, from the account it came to, and is remembered', async () => {
    const dir = dataDir();
    const engine = fakeEngine({ m1: { text: ics(), method: 'REQUEST', accountId: 'acc1' } });
    const calendars = fakeCalendars(null);
    const inv = new Invitations({ engine, calendars, dataDir: dir });
    const res = await inv.answer({ id: 'm1' }, 'tentative');
    assert.deepEqual(res, { via: 'email', to: 'daniel@example.com' });
    const [{ payload, opts }] = engine.sent;
    assert.equal(payload.accountId, 'acc1');
    assert.equal(payload.from, 'sanne@example.com');
    assert.deepEqual(payload.to, [{ name: 'Daniel', address: 'daniel@example.com' }]);
    assert.equal(payload.subject, 'Tentatively accepted: Planning');
    assert.equal(opts.icalEvent.method, 'REPLY');
    assert.match(opts.icalEvent.content, /METHOD:REPLY/);
    assert.match(opts.icalEvent.content.replace(/\r\n /g, ''), /ATTENDEE;PARTSTAT=TENTATIVE:mailto:sanne@example.com/);
    assert.equal(calendars.calls.respond.length, 0);
    // A new run reads the answer back from data/invitations.json.
    const again = new Invitations({ engine, calendars, dataDir: dir });
    assert.equal((await again.state({ id: 'm1' })).answered, 'tentative');
  });
});

describe("Named time zones", () => {
  const { zonedParts, zonedInstant, addDays, weekday } = require('../src/main/calendar/zone');

  const HOUR = 3600000;

  const z = (iso) => Date.parse(iso);

  const clock = (ms, zone) => {
    const p = zonedParts(ms, zone);
    return `${p.date} ${p.time} ${p.offset}`;
  };

  const dayLength = (date, zone) => (zonedInstant(addDays(date, 1), '00:00', zone) - zonedInstant(date, '00:00', zone)) / HOUR;

  function roundTrip(zone, date) {
    const from = zonedInstant(addDays(date, -1), '00:00', zone);
    const to = zonedInstant(addDays(date, 2), '00:00', zone);
    for (let t = from; t < to; t += 15 * 60000) {
      const p = zonedParts(t, zone);
      const back = zonedInstant(p.date, p.time, zone);
      assert.ok(back <= t && t - back <= HOUR, `${zone} ${new Date(t).toISOString()} read back as ${new Date(back).toISOString()}`);
      const q = zonedParts(back, zone);
      assert.deepEqual([q.date, q.time], [p.date, p.time], `${zone} ${p.date} ${p.time}`);
    }
  }

  test('Europe/Amsterdam: the spring jump and the autumn repeat', () => {
    const zone = 'Europe/Amsterdam';
    assert.equal(clock(z('2026-03-29T00:59:00Z'), zone), '2026-03-29 01:59 60');
    assert.equal(clock(z('2026-03-29T01:00:00Z'), zone), '2026-03-29 03:00 120');
    // 02:00 to 02:59 doesn't exist; it moves forward by the hour.
    assert.equal(zonedInstant('2026-03-29', '02:00', zone), z('2026-03-29T01:00:00Z'));
    assert.equal(zonedInstant('2026-03-29', '02:30', zone), z('2026-03-29T01:30:00Z'));
    assert.equal(zonedInstant('2026-03-29', '03:00', zone), z('2026-03-29T01:00:00Z'));
    // 02:00 to 02:59 happens twice; the first one counts.
    assert.equal(clock(z('2026-10-25T00:30:00Z'), zone), '2026-10-25 02:30 120');
    assert.equal(clock(z('2026-10-25T01:30:00Z'), zone), '2026-10-25 02:30 60');
    assert.equal(zonedInstant('2026-10-25', '02:30', zone), z('2026-10-25T00:30:00Z'));
    assert.equal(zonedInstant('2026-10-25', '03:00', zone), z('2026-10-25T02:00:00Z'));
    assert.equal(dayLength('2026-03-29', zone), 23);
    assert.equal(dayLength('2026-10-25', zone), 25);
    assert.equal(dayLength('2026-06-01', zone), 24);
    roundTrip(zone, '2026-03-29');
    roundTrip(zone, '2026-10-25');
  });

  test('Australia/Lord_Howe: summer time moves the clock by half an hour', () => {
    const zone = 'Australia/Lord_Howe';
    assert.equal(clock(z('2026-07-01T00:00:00Z'), zone), '2026-07-01 10:30 630');
    // 4 October: 02:00 jumps to 02:30, so 02:15 becomes 02:45.
    assert.equal(zonedInstant('2026-10-04', '02:15', zone), z('2026-10-03T15:45:00Z'));
    assert.equal(clock(z('2026-10-03T15:45:00Z'), zone), '2026-10-04 02:45 660');
    // 5 April: 02:00 goes back to 01:30, so 01:45 happens twice.
    assert.equal(zonedInstant('2026-04-05', '01:45', zone), z('2026-04-04T14:45:00Z'));
    assert.equal(clock(z('2026-04-04T15:15:00Z'), zone), '2026-04-05 01:45 630');
    assert.equal(dayLength('2026-04-05', zone), 24.5);
    assert.equal(dayLength('2026-10-04', zone), 23.5);
    roundTrip(zone, '2026-04-05');
    roundTrip(zone, '2026-10-04');
  });

  test('dates step by calendar day, regardless of clock changes', () => {
    assert.equal(addDays('2026-03-28', 1), '2026-03-29');
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(addDays('2026-03-01', -1), '2026-02-28');
    assert.equal(addDays('2028-02-28', 1), '2028-02-29');
    assert.equal(addDays('2026-10-27', 0), '2026-10-27');
    assert.equal(addDays('2026-01-31', 365), '2027-01-31');
    assert.equal(weekday('2026-10-27'), 2);
    assert.equal(weekday('2026-10-25'), 0);
    assert.equal(weekday('2026-10-31'), 6);
    assert.equal(weekday('2028-02-29'), 2);
  });
});

describe("VTIMEZONE definitions", () => {
  const ICAL = require('ical.js');
  const { vtimezone, changes } = require('../src/main/calendar/vtimezone');
  const { zonedParts } = require('../src/main/calendar/zone');

  const NOW = Date.UTC(2026, 9, 27);

  const DAY = 86400000;

  const YEAR = 365.25 * DAY;

  function parse(tzid, opts) {
    const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', vtimezone(tzid, { now: NOW, ...opts }).toString(), 'END:VCALENDAR', ''].join('\r\n');
    return { text, zone: new ICAL.Component(ICAL.parse(text)).getTimeZoneByID(tzid) };
  }

  function readsBack(zone, tzid, ms) {
    const p = zonedParts(ms, tzid);
    const [year, month, day] = p.date.split('-').map(Number);
    const [hour, minute] = p.time.split(':').map(Number);
    const back = ICAL.Time.fromData({ year, month, day, hour, minute, second: 0 }, zone).toUnixTime() * 1000;
    if (back === ms) return true;
    const q = zonedParts(back, tzid);
    return q.date === p.date && q.time === p.time;
  }

  function moments(tzid, from) {
    const out = [];
    for (let t = from; t < from + YEAR; t += 3 * 3600000) out.push(t + 1800000);
    for (const c of changes(tzid, from, from + YEAR)) for (let d = -3; d <= 3; d++) out.push(c.at + d * 1800000);
    return out;
  }

  function checkYearsOut(tzid, opts = {}) {
    const { text, zone } = parse(tzid, { from: NOW, ...opts });
    for (const years of [1, 5, 15]) {
      const from = NOW + Math.round(years * YEAR);
      for (const ms of moments(tzid, from)) assert.ok(readsBack(zone, tzid, ms), `${tzid} at ${new Date(ms).toISOString()}\n${text}`);
    }
    return text;
  }

  const observances = (text) => [...text.matchAll(/BEGIN:(STANDARD|DAYLIGHT)\r\n([\s\S]*?)END:\1/g)].map((m) => ({ kind: m[1], body: m[2] }));

  test('a zone with a yearly clock change gets one DAYLIGHT and one STANDARD observance with a rule, right 1, 5 and 15 years out', () => {
    const rules = {
      'Europe/Amsterdam': ['FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU'],
      'America/New_York': ['FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'FREQ=YEARLY;BYMONTH=11;BYDAY=1SU'],
      // In the southern hemisphere summer time starts in October.
      'Australia/Sydney': ['FREQ=YEARLY;BYMONTH=10;BYDAY=1SU', 'FREQ=YEARLY;BYMONTH=4;BYDAY=1SU'],
      // Lord Howe Island moves its clocks by half an hour.
      'Australia/Lord_Howe': ['FREQ=YEARLY;BYMONTH=10;BYDAY=1SU', 'FREQ=YEARLY;BYMONTH=4;BYDAY=1SU']
    };
    for (const [tzid, [daylight, standard]] of Object.entries(rules)) {
      const text = checkYearsOut(tzid);
      const list = observances(text);
      assert.deepEqual(list.map((o) => o.kind), ['DAYLIGHT', 'STANDARD'], tzid);
      assert.match(list[0].body, new RegExp(`RRULE:${daylight}\\r\\n`), tzid);
      assert.match(list[1].body, new RegExp(`RRULE:${standard}\\r\\n`), tzid);
      assert.doesNotMatch(text, /RDATE/, tzid);
    }
    assert.match(observances(checkYearsOut('Australia/Lord_Howe'))[0].body, /TZOFFSETFROM:\+1030\r\nTZOFFSETTO:\+1100/);
  });

  test('a zone without clock changes gets a single STANDARD observance', () => {
    for (const [tzid, offset] of [['Asia/Kolkata', '+0530'], ['UTC', '+0000']]) {
      const text = checkYearsOut(tzid);
      const list = observances(text);
      assert.deepEqual(list.map((o) => o.kind), ['STANDARD'], tzid);
      assert.match(list[0].body, new RegExp(`TZOFFSETFROM:\\${offset}\\r\\nTZOFFSETTO:\\${offset}\\r\\n`));
      assert.doesNotMatch(text, /RRULE|RDATE/);
    }
  });
});
