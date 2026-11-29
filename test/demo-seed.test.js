'use strict';

// The demo account's sample mail and calendar in English and in Dutch: a new demo profile gets the words of the
// language Rukoo shows, and both languages make the same mailbox and calendar. A profile that has its demo files keeps
// them in whatever language they were made.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ICAL = require('ical.js');
const { tempDir } = require('./tmp');
const i18n = require('../src/i18n');
const { DemoAccount, seed } = require('../src/main/demo');
const { TEXT } = require('../src/main/demo-text');
const calendarDemo = require('../src/main/calendar/demo');
const calendarText = require('../src/main/calendar/demo-text');
const { presetsFor } = require('../src/main/categories/rules');
const { mailSignals } = require('../src/main/categories/signals');

const NOW = new Date(2026, 10, 25, 16, 0).getTime();
const ZONE = 'Europe/Amsterdam';
const ACCOUNT = { id: 'd1', type: 'demo', email: 'demo@example.com', name: 'Demo User' };

test.afterEach(() => i18n.setLanguage('en'));

const subjects = (state) => Object.fromEntries(Object.entries(state.boxes).map(([p, box]) => [p, box.messages.map((m) => m.subject)]));
const attachments = (state) => Object.values(state.boxes).flatMap((box) => box.messages.flatMap((m) => (m.attachments || []).map((a) => a.filename)));
// What a message is apart from its words: where it sits, who, when, flags, thread, attachments and the kind of body.
const shape = (state) =>
  Object.values(state.boxes).map((box) =>
    box.messages.map((m) => ({
      uid: m.uid,
      from: m.from.address,
      to: m.to.map((a) => [a.name, a.address]).filter(([, address]) => address !== 'demo@example.com'),
      cc: m.cc,
      date: m.date,
      flags: m.flags,
      messageId: m.messageId,
      inReplyTo: m.inReplyTo,
      references: m.references,
      headers: m.headers,
      html: Boolean(m.html),
      text: Boolean(m.text),
      attachments: (m.attachments || []).map((a) => [a.contentType, a.content, a.encoding])
    }))
  );
// The categories the rules give each inbox message, as the cache's summary of it would get them.
const presets = (state) =>
  state.boxes.INBOX.messages.map((m) => presetsFor({ subject: m.subject, from: m.from, to: m.to, signals: mailSignals(m.headers) }, { own: ['demo@example.com'] }));

// The keys of a text table all the way down, with array lengths, so two languages can be compared.
const keysOf = (value) =>
  Array.isArray(value) ? value.map(keysOf) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, keysOf(value[k])])) : typeof value;

// A seeded calendar object without its words, its stamps and its random UIDs. A reminder repeats the event's title.
function bare(data) {
  const root = ICAL.Component.fromString(data);
  for (const event of root.getAllSubcomponents('vevent')) {
    for (const name of ['summary', 'location', 'description', 'dtstamp', 'created', 'last-modified']) event.removeAllProperties(name);
    if (/^[0-9a-f-]{36}$/.test(String(event.getFirstPropertyValue('uid')))) event.removeAllProperties('uid');
    for (const alarm of event.getAllSubcomponents('valarm')) for (const name of ['uid', 'description']) alarm.removeAllProperties(name);
  }
  return root.toString();
}
const field = (data, name) => {
  const event = ICAL.Component.fromString(data).getFirstSubcomponent('vevent');
  return event.getFirstPropertyValue(name) || '';
};

test('the English demo mail keeps its folders, subjects and attachments', () => {
  const state = seed(NOW, 'en');
  assert.deepEqual(subjects(state), {
    INBOX: [
      'You have a new message',
      'Re: Dinner on Saturday',
      'Your parcel is on its way',
      'Your travel summary for September',
      'Call on Thursday',
      '5 more exposures ready to review',
      'You updated some of your Google Account details',
      'Sign in to Bencompare',
      'Failed sign-in attempt on your My Vandebron account',
      'How to change your My Vandebron password',
      'Your sign-in details have been updated',
      'Your password has changed',
      'Here is another copy of your contract',
      'Here is another copy of your contract',
      'The music industry can\'t agree on AI',
      'Traffic fines in 2027: what you will pay'
    ],
    Sent: ['Question about my contract', 'Dinner on Saturday', 'Re: Call on Thursday'],
    Drafts: ['Notes', 'Holiday ideas', 'Quote request'],
    Trash: ['Last chance: 50% off'],
    Junk: [],
    Archive: [],
    Invoices: ['Your invoice for October'],
    Travel: ['Your booking to Lisbon']
  });
  assert.deepEqual(attachments(state), ['Proposal-v3.pdf', 'Contract-confirmation.pdf', 'Contract-confirmation.pdf', 'Invoice-October.pdf']);
  const anwb = state.boxes.INBOX.messages.at(-1);
  assert.equal(anwb.from.name, 'ANWB Newsletter');
  assert.match(anwb.html, /<html lang="en">/);
  assert.match(anwb.html, />View email in browser</);
  assert.match(anwb.html, /You are receiving this email because you subscribed\. <a href="https:\/\/example\.com\/unsubscribe" style="color:#777">Unsubscribe<\/a>/);
  assert.equal(state.boxes.Sent.messages[0].from.name, 'Demo User');
  assert.equal(state.language, 'en');
  // A language Rukoo doesn't have gets the English mail.
  assert.deepEqual(seed(NOW, 'fr'), state);
});

test('a Dutch demo mailbox has Dutch folders, subjects and bodies, and the same mail as the English one', () => {
  const en = seed(NOW, 'en');
  const nl = seed(NOW, 'nl');
  assert.deepEqual(Object.keys(nl.boxes), ['INBOX', 'Sent', 'Drafts', 'Trash', 'Junk', 'Archive', 'Facturen', 'Reizen']);
  const said = subjects(nl);
  assert.deepEqual(said.Facturen, ['Je factuur van oktober']);
  assert.deepEqual(said.Reizen, ['Je boeking naar Lissabon']);
  assert.deepEqual(said.Sent, ['Vraag over mijn contract', 'Etentje op zaterdag', 'Re: Bellen op donderdag']);
  assert.deepEqual(said.Drafts, ['Aantekeningen', 'Vakantie-ideeën', 'Offerteaanvraag']);
  assert.ok(said.INBOX.includes('Bellen op donderdag'));
  assert.ok(said.INBOX.includes('Je pakket is onderweg'));
  // No subject is left in English.
  const enSubjects = new Set(Object.values(subjects(en)).flat());
  for (const subject of Object.values(said).flat()) assert.ok(!enSubjects.has(subject), `"${subject}" is English`);
  const call = nl.boxes.INBOX.messages.find((m) => m.subject === 'Bellen op donderdag');
  assert.equal(call.text, 'Hoi!\n\nZullen we donderdag om 10:00 bellen over het voorstel? De nieuwste versie zit in de bijlage.\n\nGroet,\nSanne');
  assert.deepEqual(attachments(nl), ['Voorstel-v3.pdf', 'Contractbevestiging.pdf', 'Contractbevestiging.pdf', 'Factuur-oktober.pdf']);
  assert.equal(nl.boxes.Sent.messages[0].from.name, 'Demo Gebruiker');

  // The newsletters are Dutch around their content too, and keep their unsubscribe header.
  const anwb = nl.boxes.INBOX.messages.at(-1);
  assert.equal(anwb.from.name, 'ANWB Nieuwsbrief');
  assert.match(anwb.html, /<html lang="nl">/);
  assert.match(anwb.html, />Bekijk deze e-mail in je browser</);
  assert.match(anwb.html, />Lees meer</);
  assert.match(anwb.html, /Je ontvangt deze e-mail omdat je je hebt aangemeld\. <a href="https:\/\/example\.com\/unsubscribe" style="color:#777">Afmelden<\/a>/);
  assert.doesNotMatch(anwb.html, /Read more|View email in browser|Unsubscribe</);
  assert.ok(anwb.headers['List-Unsubscribe']);
  assert.equal(nl.boxes.INBOX.messages[0].from.name, 'Belastingdienst');

  assert.equal(nl.language, 'nl');

  // The same mailbox: senders, dates, flags, threads and attachments, and the same categories.
  assert.equal(nl.nextUid, en.nextUid);
  assert.deepEqual(shape(nl), shape(en));
  assert.deepEqual(presets(nl), presets(en));
});

test('every sample email and event has its Dutch words, and the demo user is named as the demo account is', () => {
  assert.deepEqual(keysOf(TEXT.nl), keysOf(TEXT.en));
  assert.deepEqual(keysOf(calendarText.TEXT.nl), keysOf(calendarText.TEXT.en));
  for (const language of ['en', 'nl']) assert.equal(TEXT[language].me, i18n.translate(language, 'setup.demo.name'));
});

test('a new demo profile gets the language Rukoo shows; one with its mail keeps it', async () => {
  const dir = tempDir('rukoo-demo-seed-');
  try {
    i18n.setLanguage('nl');
    const fresh = new DemoAccount(ACCOUNT, path.join(dir, 'nl', 'demo-server.json'));
    const folders = await fresh.listFolders();
    assert.deepEqual(folders.map((f) => [f.path, f.role]), [['INBOX', 'inbox'], ['Sent', 'sent'], ['Drafts', 'drafts'], ['Trash', 'trash'], ['Junk', 'junk'], ['Archive', 'archive'], ['Facturen', null], ['Reizen', null]]);
    assert.equal((await fresh.syncFolder('Facturen')).messages[0].subject, 'Je factuur van oktober');
    assert.equal(JSON.parse(fs.readFileSync(fresh.file, 'utf8')).language, 'nl');
    // A folder the user makes comes after the seed's own.
    await fresh.createFolder('Projecten');
    assert.deepEqual((await new DemoAccount(ACCOUNT, fresh.file).listFolders()).slice(6).map((f) => f.name), ['Facturen', 'Reizen', 'Projecten']);

    // A profile whose demo mail was made in English, before or after this, keeps it in Dutch.
    const file = path.join(dir, 'en', 'demo-server.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...seed(NOW, 'en'), extraFolders: ['Receipts'] }));
    const before = fs.readFileSync(file, 'utf8');
    const kept = new DemoAccount(ACCOUNT, file);
    assert.deepEqual((await kept.listFolders()).slice(6).map((f) => f.name), ['Invoices', 'Travel', 'Receipts']);
    assert.equal((await kept.syncFolder('INBOX')).messages.at(-1).subject, 'Traffic fines in 2027: what you will pay');
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a Dutch demo calendar has Dutch titles and calendar names, and the same events as the English one', () => {
  const en = calendarDemo.seed(NOW, ZONE, 'en');
  const nl = calendarDemo.seed(NOW, ZONE, 'nl');
  assert.deepEqual(en.names, { work: 'Work', birthdays: 'Birthdays' });
  assert.deepEqual(nl.names, { work: 'Werk', birthdays: 'Verjaardagen' });
  assert.deepEqual(en.objects.map((o) => field(o.data, 'summary')), [
    'Stand-up',
    'Roadmap kickoff',
    'Dinner with Joris',
    'Piano lesson',
    'Roadmap review',
    'Quarterly planning',
    'Design review',
    'Call with Vandebron',
    'Lunch with Sanne',
    'Dentist',
    'Contract review',
    'Vendor demo',
    'Team offsite',
    'Sanne de Vries',
    'KL1691 Amsterdam to Lisbon',
    'Quarterly planning follow-up'
  ]);
  assert.deepEqual(nl.objects.map((o) => field(o.data, 'summary')), [
    'Stand-up',
    'Kick-off roadmap',
    'Eten met Joris',
    'Pianoles',
    'Roadmapbespreking',
    'Kwartaalplanning',
    'Designreview',
    'Bellen met Vandebron',
    'Lunch met Sanne',
    'Tandarts',
    'Contractbespreking',
    'Demo leverancier',
    'Teamheisessie',
    'Sanne de Vries',
    'KL1691 Amsterdam naar Lissabon',
    'Vervolg kwartaalplanning'
  ]);
  const planning = nl.objects.find((o) => field(o.data, 'summary') === 'Kwartaalplanning');
  assert.equal(field(planning.data, 'location'), 'Zaal 4.12');
  assert.match(field(planning.data, 'description'), /^Planning voor het volgende kwartaal\. Neem de cijfers van je team mee\./);
  // The same calendar: times, series, organisers, guests and answers.
  assert.deepEqual(nl.objects.map((o) => o.calendarId), en.objects.map((o) => o.calendarId));
  assert.deepEqual(nl.objects.map((o) => bare(o.data)), en.objects.map((o) => bare(o.data)));
  assert.equal(nl.v, en.v);
});

test('the demo calendar names its calendars in the language it was made in; an older file keeps English names', async () => {
  const dir = tempDir('rukoo-demo-cal-');
  try {
    i18n.setLanguage('nl');
    const fresh = new calendarDemo.DemoCalendar(path.join(dir, 'nl.json'), { name: 'Demo Gebruiker' });
    assert.deepEqual((await fresh.calendars()).map((c) => c.name), ['Demo Gebruiker', 'Werk', 'Verjaardagen']);

    // A calendar made in English, and one from before the names were kept, stay English in a Dutch Rukoo.
    const { names, ...older } = calendarDemo.seed(NOW, ZONE, 'en');
    for (const [name, state] of [['en.json', { ...older, names }], ['older.json', older]]) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, JSON.stringify(state));
      const kept = new calendarDemo.DemoCalendar(file, { name: 'Demo User' });
      const cals = await kept.calendars();
      assert.deepEqual(cals.map((c) => c.name), ['Demo User', 'Work', 'Birthdays']);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).objects.map((o) => o.data), state.objects.map((o) => o.data));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a demo calendar made after its mail takes the mail\'s language, not the one Rukoo shows by then', async () => {
  const dir = tempDir('rukoo-demo-pair-');
  const titles = (objects) => objects.map((o) => field(o.data, 'summary'));
  const english = titles(calendarDemo.seed(NOW, ZONE, 'en').objects);
  const dutch = titles(calendarDemo.seed(NOW, ZONE, 'nl').objects);
  // The mail syncs when the account is added; the calendar is made the first time something reads it.
  const pair = async (made, read, mail) => {
    const profile = path.join(dir, `${made}-${read}`);
    i18n.setLanguage(made);
    if (mail) {
      fs.mkdirSync(profile, { recursive: true });
      fs.writeFileSync(path.join(profile, 'demo-server.json'), JSON.stringify(mail));
    } else await new DemoAccount(ACCOUNT, path.join(profile, 'demo-server.json')).listFolders();
    i18n.setLanguage(read);
    const calendar = new calendarDemo.DemoCalendar(path.join(profile, 'demo-calendar.json'), ACCOUNT);
    return { names: (await calendar.calendars()).map((c) => c.name), titles: titles(calendar.load().objects) };
  };
  try {
    assert.deepEqual(await pair('en', 'nl'), { names: ['Demo User', 'Work', 'Birthdays'], titles: english });
    assert.deepEqual(await pair('nl', 'en'), { names: ['Demo User', 'Werk', 'Verjaardagen'], titles: dutch });
    // Mail from before the seed kept its language is English.
    const { language, ...older } = seed(NOW, 'en');
    assert.equal(language, 'en');
    assert.deepEqual(await pair('nl', 'nl', older), { names: ['Demo User', 'Work', 'Birthdays'], titles: english });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
