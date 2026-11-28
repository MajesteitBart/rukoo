'use strict';

// The periods to look for free time in (src/renderer/calendar-shared.js freeRange), for the availability panel and
// the composer's Insert free times, with the PC's clock pinned to a zone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { zonedInstant, zonedParts } = require('../src/main/calendar/zone');

// A browser module in a CommonJS package: Node takes it as ESM from a data: URL, here without its imports. What it
// takes from i18n.js and ui.js is stubbed, and so is the window's storage its preferences load from; freeRange only
// asks the language for its first day of the week.
const source = fs.readFileSync(path.join(__dirname, '../src/renderer/calendar-shared.js'), 'utf8').replace(/^import .*;\r?\n/gm, '');
const stubs = [
  'const t = (key) => key;',
  "const getLocale = () => 'en-GB';",
  'const esc = (s) => String(s);',
  'const $ = () => null;',
  "const hhmm = () => '';",
  'const localStorage = { getItem: () => null, setItem: () => {} };',
  ''
].join('\n');
const shared = import(`data:text/javascript,${encodeURIComponent(stubs + source)}`);

// Runs fn with the PC in a zone; Node reads TZ again whenever it is set.
function inZone(zone, fn) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

// A period from a moment on the zone's clock, as 'YYYY-MM-DD HH:MM' on that clock.
async function period(kind, zone, date, time, calendar = { weekStart: 1 }) {
  const { freeRange } = await shared;
  return inZone(zone, () => {
    const now = zonedInstant(date, time, zone);
    const r = freeRange(kind, calendar, now);
    const at = (ms) => {
      const p = zonedParts(ms, zone);
      return `${p.date} ${p.time}`;
    };
    return { start: at(r.start), end: at(r.end), fromNow: r.start === now };
  });
}

test('Next 7 days comes first, the composer starts on it, and the others are still there', async () => {
  const { FREE_RANGES } = await shared;
  assert.deepEqual(FREE_RANGES, ['days7', 'week', 'next', 'days14']);
  const composer = fs.readFileSync(path.join(__dirname, '../src/renderer/composer.js'), 'utf8');
  assert.match(composer, /range: 'days7'/);
  // Every period has a label in both places that list them, so no option shows as undefined.
  for (const file of ['composer.js', 'calendar-free.js']) {
    const code = fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8');
    const labels = code.match(/const rangeLabel = \{([^}]*)\}/);
    assert.ok(labels, file);
    for (const kind of FREE_RANGES) assert.match(labels[1], new RegExp(`\\b${kind}:`), `${file} labels ${kind}`);
  }
});

test('Next 7 days runs from now to the midnight that ends the sixth day after today', async () => {
  // A Friday evening, when This week has almost nothing left.
  assert.deepEqual(await period('days7', 'Europe/Amsterdam', '2026-11-27', '18:30'), { start: '2026-11-27 18:30', end: '2026-12-04 00:00', fromNow: true });
  assert.deepEqual(await period('week', 'Europe/Amsterdam', '2026-11-27', '18:30'), { start: '2026-11-27 18:30', end: '2026-11-30 00:00', fromNow: true });
  // Just after midnight it still counts today as the first of the seven days.
  assert.deepEqual(await period('days7', 'Europe/Amsterdam', '2026-11-30', '00:05'), { start: '2026-11-30 00:05', end: '2026-12-07 00:00', fromNow: true });
  // Late in the evening too.
  assert.deepEqual(await period('days7', 'America/Los_Angeles', '2026-11-27', '23:59'), { start: '2026-11-27 23:59', end: '2026-12-04 00:00', fromNow: true });
});

test('Next 7 days ends at midnight on the clock across a clock change', async () => {
  // Amsterdam goes from summer to winter time on 25 October 2026; the end is midnight, not 23:00 or 01:00.
  assert.deepEqual(await period('days7', 'Europe/Amsterdam', '2026-10-22', '10:00'), { start: '2026-10-22 10:00', end: '2026-10-29 00:00', fromNow: true });
  // And from winter to summer time on 29 March 2026.
  assert.deepEqual(await period('days7', 'Europe/Amsterdam', '2026-03-26', '10:00'), { start: '2026-03-26 10:00', end: '2026-04-02 00:00', fromNow: true });
});

test('Next 7 days is the same whatever day the week starts on, and Next 14 days still ends a week later', async () => {
  for (const weekStart of [0, 1, 6]) {
    assert.deepEqual(await period('days7', 'UTC', '2026-11-25', '09:00', { weekStart }), { start: '2026-11-25 09:00', end: '2026-12-02 00:00', fromNow: true });
  }
  assert.deepEqual(await period('days14', 'UTC', '2026-11-25', '09:00'), { start: '2026-11-25 09:00', end: '2026-12-09 00:00', fromNow: true });
});
