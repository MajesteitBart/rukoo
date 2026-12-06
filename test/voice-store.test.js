'use strict';

// What Rukoo keeps of Rukoo Voice's meetings: events applied once or twice give the same store, revisions only go up,
// a removed meeting takes its transcript but not the user's notes, damaged files are kept aside, and saves wait a
// moment but are all written when Rukoo quits.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./tmp');
const { VoiceStore, NOTES_MAX } = require('../src/main/voice/store');
const { suggest, candidateEvents, attendeeCandidates, compareSpeakers, speakerOrder } = require('../src/main/voice/speakers');

const M = 'm-20261030-171203-4f2a';
const OTHER = 'm-20261030-090000-00ff';
let seq = 0;
const ev = (event, meeting, data) => ({ type: 'event', seq: ++seq, event, ...(meeting ? { meeting } : {}), createdAt: 1793000000000, data });
const started = (meeting = M, extra = {}) => ev('meeting.started', meeting, { title: 'Weekly with Anna', startedAt: 1793000000000, tracks: ['mic', 'call'], screen: 'off', startedBy: 'rukoo', context: { calendarEvent: 'acc:cal:evt' }, ...extra });
const passage = (track, start, text, revision = 1, extra = {}) =>
  ev('passage', M, { id: `${track}-${String(start).padStart(9, '0')}`, track, speaker: track === 'mic' ? 'mic' : 'call-1', start, end: start + 1500, text, revision, dictation: false, language: 'en', ...extra });

function store(dir = tempDir('rukoo-voice-store-'), opts = {}) {
  return new VoiceStore({ dataDir: dir, saveMs: 20, now: () => 1793000500000, ...opts }).load();
}

test('a renamed meeting keeps its title across Voice replay, snapshots and restart', () => {
  const dir = tempDir('rukoo-meeting-title-');
  const s = store(dir);
  s.apply(started());
  const snapshot = { ...s.meeting(M), head: 10 };
  assert.equal(s.setTitle(M, '  Design review 🚀  '), true);
  assert.equal(s.setTitle(M, ' '), false);
  assert.equal(s.setTitle(M, 'a'.repeat(201)), false);
  s.apply(started());
  s.applySnapshot(M, snapshot);
  assert.equal(s.meeting(M).meeting.title, 'Design review 🚀');
  assert.equal(s.list()[0].title, 'Design review 🚀');
  s.close();
  const restarted = store(dir);
  assert.equal(restarted.meeting(M).meeting.title, 'Design review 🚀');
  restarted.close();
});

test('a user deletion removes owned data permanently and ignores stale Voice data', () => {
  const dir = tempDir('rukoo-meeting-delete-');
  const s = store(dir);
  for (const event of script()) s.apply(event);
  s.saveNotes(M, 'Private notes to remove', 0);
  s.setTitle(M, 'Private meeting title');
  const snapshot = { ...s.meeting(M), head: 10 };
  s.flush();
  assert.equal(s.remove(M, { purge: true }), true);
  s.flush();
  assert.equal(s.meeting(M), null);
  assert.equal(s.list().length, 0);
  assert.equal(fs.existsSync(s.meetingFile(M)), false);
  assert.equal(fs.readFileSync(s.file, 'utf8').includes('Private'), false);
  s.close();
  const restarted = store(dir);
  restarted.apply(started());
  restarted.applySnapshot(M, snapshot);
  assert.equal(restarted.meeting(M), null);
  restarted.close();
});

test('oversized notes leave the saved text and revision untouched, including after restart', () => {
  const dir = tempDir('rukoo-notes-limit-');
  const s = store(dir);
  s.apply(started());
  const original = '_'.repeat(60000) + '\nEnd marker';
  assert.deepEqual(s.saveNotes(M, original, 0), { rev: 1 });
  const before = s.meeting(M).notes;
  assert.deepEqual(s.saveNotes(M, original.replace(/_/g, '\\_') + ' revised', 1), { tooLong: true, maxLength: NOTES_MAX, rev: 1 });
  assert.deepEqual(s.meeting(M).notes, before);
  s.close();
  const again = store(dir);
  assert.deepEqual(again.meeting(M).notes, before);
  assert.deepEqual(again.saveNotes(M, 'x'.repeat(NOTES_MAX), 1), { rev: 2 });
  assert.equal(again.meeting(M).notes.text.length, NOTES_MAX);
  again.close();
});

function script() {
  return [
    started(),
    ev('meeting.state', M, { state: 'recording', at: 0 }),
    ev('speaker', M, { id: 'mic', track: 'mic', label: 'You' }),
    ev('speaker', M, { id: 'call-1', track: 'call', label: 'Speaker 1' }),
    passage('call', 65320, "Let's move the launch to Thursday."),
    passage('mic', 70000, 'Works for me.'),
    passage('call', 65320, "Let's move the launch to Thursday morning.", 2),
    ev('mark', M, { id: 'k-3', kind: 'gap', at: 120400, until: 126900, track: 'mic', detail: 'device', label: null }),
    ev('passage.removed', M, { id: 'mic-000070000' }),
    ev('meeting.state', M, { state: 'processing', at: 3605120, endedAt: 1793003605120, reason: 'user' })
  ];
}

const shape = (s) => {
  const m = s.meeting(M);
  return JSON.stringify({ meeting: { ...m.meeting, rev: 0 }, speakers: m.speakers, passages: m.passages.map(({ changed, added, ...p }) => p), marks: m.marks.map(({ changed, ...k }) => k) });
};

test('applying the same events twice gives the same meeting', () => {
  const once = store();
  const events = script();
  for (const e of events) once.apply(e);
  const twice = store();
  for (const e of [...events, ...events]) twice.apply(e);
  assert.equal(shape(twice), shape(once));
  const m = once.meeting(M);
  assert.equal(m.meeting.title, 'Weekly with Anna');
  assert.equal(m.meeting.state, 'processing');
  assert.equal(m.meeting.endedAt, 1793003605120);
  assert.equal(m.meeting.eventId, 'acc:cal:evt', 'the calendar event Rukoo started it from');
  assert.deepEqual(m.passages.map((p) => [p.id, p.text, p.revision]), [['call-000065320', "Let's move the launch to Thursday morning.", 2]]);
  assert.deepEqual(m.marks.map((k) => k.id), ['k-3']);
  assert.equal(once.cursor().after, events.at(-1).seq);
  // A repeat changes nothing, so it reports nothing.
  assert.equal(twice.apply(events[4]), null);
});

test('an older revision that arrives late does not replace a newer one, and a passage keeps when it was first seen', () => {
  const s = store();
  s.apply(started());
  s.apply(passage('call', 1000, 'Better.', 3));
  const first = s.meeting(M).passages[0];
  assert.equal(s.apply(passage('call', 1000, 'Worse.', 2)), null);
  s.apply(passage('call', 1000, 'Best.', 4));
  const p = s.meeting(M).passages[0];
  assert.equal(p.text, 'Best.');
  assert.equal(p.added, first.added);
  assert.ok(p.changed > first.changed);
});

test('recording follows the status and the meeting state, and an ended meeting no longer records', () => {
  const s = store();
  s.apply(started());
  s.apply(ev('meeting.state', M, { state: 'recording', at: 0 }));
  assert.equal(s.status().recording, M, 'known the moment Voice says the meeting records');
  s.apply(ev('status', null, { recording: M, dictating: true }));
  assert.deepEqual(s.status(), { recording: M, dictating: true, screenDefault: null, diarization: null });
  s.apply(ev('meeting.state', M, { state: 'done', at: 5000, endedAt: 1793000005000 }));
  assert.equal(s.status().recording, null);
});

test("a removed meeting takes its transcript and Rukoo's names and corrections, but keeps the user's notes", () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  for (const e of script().slice(0, 6)) s.apply(e);
  s.apply(started(OTHER, { title: 'Without notes' }));
  assert.equal(s.setName(M, 'call-1', { name: 'Anna', address: 'anna@example.com' }), true);
  assert.equal(s.correct(M, 'call-000065320', 'Move the launch to Thursday.'), true);
  assert.deepEqual(s.saveNotes(M, 'Launch on Thursday.', 0), { rev: 1 });
  s.flush();
  assert.ok(fs.existsSync(path.join(dir, 'meetings', `${OTHER}.json`)) || !s.meeting(OTHER).passages.length);
  s.apply(ev('meeting.removed', M, {}));
  s.apply(ev('meeting.removed', OTHER, {}));
  s.close();
  const again = store(dir);
  assert.equal(again.meeting(OTHER), null);
  assert.equal(fs.existsSync(path.join(dir, 'meetings', `${OTHER}.json`)), false);
  const kept = again.meeting(M);
  assert.equal(kept.meeting.removed, true);
  assert.deepEqual(kept.passages, []);
  assert.deepEqual(kept.speakers, []);
  assert.equal(kept.notes.text, 'Launch on Thursday.');
});

test('names, notes and corrections are Rukoo\'s and survive a restart; notes refuse a save from a stale editor', () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  const events = script().slice(0, 5);
  for (const e of events) s.apply(e);
  assert.equal(s.setName(M, 'call-1', { name: '  Anna de Vries ', address: 'anna@example.com', from: 'calendar' }), true);
  assert.equal(s.setName(M, 'nobody', { name: 'X' }), false, 'only a speaker Voice named');
  assert.deepEqual(s.saveNotes(M, 'First', 0), { rev: 1 });
  assert.deepEqual(s.saveNotes(M, 'Stale', 0), { conflict: true, rev: 1, text: 'First' });
  assert.deepEqual(s.saveNotes(M, 'Second', 1), { rev: 2 });
  const before = s.meeting(M).passages[0].changed;
  assert.equal(s.correct(M, 'call-000065320', 'Move it to Thursday.'), true);
  assert.equal(s.correct(M, 'call-999999999', 'x'), false);
  const p = s.meeting(M).passages[0];
  assert.ok(p.changed > before, 'a correction counts as a change for the agent');
  assert.deepEqual([p.text, p.original, p.corrected], ['Move it to Thursday.', "Let's move the launch to Thursday.", true]);
  s.close();
  const again = store(dir);
  const m = again.meeting(M);
  assert.deepEqual(m.speakers.find((x) => x.id === 'call-1'), { id: 'call-1', track: 'call', label: 'Speaker 1', you: false, letter: null, name: 'Anna de Vries', address: 'anna@example.com', from: 'calendar' });
  assert.equal(m.notes.text, 'Second');
  assert.equal(m.passages[0].text, 'Move it to Thursday.');
  assert.equal(again.cursor().after, events.at(-1).seq);
  // Voice's newer revision keeps the user's correction; null goes back to what Voice recognized.
  again.apply(passage('call', 65320, 'Voice heard it again.', 2));
  assert.equal(again.meeting(M).passages[0].text, 'Move it to Thursday.');
  again.correct(M, 'call-000065320', null);
  assert.equal(again.meeting(M).passages[0].text, 'Voice heard it again.');
});

test('saves wait a moment, and closing writes everything at once', async () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir, { saveMs: 60000 });
  const events = script().slice(0, 5);
  for (const e of events) s.apply(e);
  assert.equal(fs.existsSync(path.join(dir, 'voice.json')), false, 'not yet');
  s.close();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8')).lastSeq, events.at(-1).seq);
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'meetings', `${M}.json`), 'utf8')).passages['call-000065320']);
  const quick = store(tempDir('rukoo-voice-store-'), { saveMs: 10 });
  quick.apply(started());
  for (let i = 0; i < 200 && !fs.existsSync(quick.file); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(fs.existsSync(quick.file));
  quick.close();
});

test('events arriving during a periodic save reach disk with their matching cursor', async () => {
  const s = store(tempDir('rukoo-voice-periodic-'), { saveMs: 10 });
  try {
    s.apply(started());
    s.apply(passage('mic', 1000, 'First revision'));
    s.save();
    const later = passage('mic', 1000, 'Second revision', 2);
    s.apply(later);
    s.save();
    for (let i = 0; i < 200 && s.savedCursor.lastSeq !== later.seq; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(JSON.parse(fs.readFileSync(s.file)).lastSeq, later.seq);
    assert.equal(JSON.parse(fs.readFileSync(s.meetingFile(M))).passages['mic-000001000'].text, 'Second revision');
  } finally { s.close(); }
});

test('a failed periodic write saves other meetings but holds back the replay cursor', async () => {
  const s = store(tempDir('rukoo-voice-retry-'), { saveMs: 60000 });
  try {
    s.apply(started());
    s.flush();
    const cursor = s.savedCursor.lastSeq;
    fs.rmSync(s.meetingFile(M), { force: true });
    fs.mkdirSync(s.meetingFile(M), { recursive: true });
    s.apply(passage('mic', 1000, 'Locked'));
    s.apply(started(OTHER));
    s.apply(ev('mark', OTHER, { id: 'm1', kind: 'note', at: 1000 }));
    let failed = false;
    s.log = () => { failed = true; };
    s.save();
    for (let i = 0; i < 200 && !failed; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(failed, true);
    assert.ok(JSON.parse(fs.readFileSync(s.meetingFile(OTHER))).marks.m1);
    assert.equal(JSON.parse(fs.readFileSync(s.file)).lastSeq, cursor);
    fs.rmdirSync(s.meetingFile(M));
    s.flush();
    assert.equal(JSON.parse(fs.readFileSync(s.file)).lastSeq, s.cursor().after);
  } finally { s.close(); }
});

test('a shutdown flush supersedes an in-flight save, including a removed meeting', async () => {
  const s = store(tempDir('rukoo-voice-flush-'), { saveMs: 60000 });
  s.apply(started());
  s.apply(passage('mic', 1000, 'First revision'));
  s.save();
  s.apply(passage('mic', 1000, 'Last revision', 2));
  s.save();
  s.flush();
  assert.equal(JSON.parse(fs.readFileSync(s.meetingFile(M))).passages['mic-000001000'].text, 'Last revision');
  s.apply(passage('mic', 2000, 'Another passage'));
  s.save();
  s.remove(M, { purge: true });
  s.close();
  await new Promise((resolve) => setTimeout(resolve, 75));
  assert.equal(fs.existsSync(s.meetingFile(M)), false);
  assert.equal(JSON.parse(fs.readFileSync(s.file)).deleted[M], true);
});

test("a replay of an older meeting's states leaves the meeting the welcome says records alone", () => {
  const s = store();
  const history = [
    started(OTHER),
    ev('meeting.state', OTHER, { state: 'recording', at: 0 }),
    ev('meeting.state', OTHER, { state: 'done', at: 60000, endedAt: 1793000060000 }),
    started(M),
    ev('meeting.state', M, { state: 'recording', at: 0 })
  ];
  // Rukoo connects while M records, and Voice replays everything it keeps from the oldest event on.
  s.welcome({ instance: 'Vb3kQ9m2X7pL1sR4tY8wZQ', replay: 'full', oldest: history[0].seq, head: history.at(-1).seq, status: { recording: M, dictating: false } });
  const seen = [];
  for (const e of history) {
    s.apply(e);
    seen.push(s.status().recording);
  }
  assert.deepEqual(seen, [M, M, M, M, M]);
  assert.equal(s.entry(OTHER).state, 'done');
  // After the head, an event says what happens now.
  s.apply(ev('meeting.state', M, { state: 'processing', at: 90000, endedAt: 1793000090000, reason: 'user' }));
  assert.equal(s.status().recording, null);
});

test("a meeting file that can't be written keeps the cursor on disk behind its events until it can", () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir, { saveMs: 60000 });
  const first = script().slice(0, 5);
  for (const e of first) s.apply(e);
  s.flush();
  const saved = first.at(-1).seq;
  const file = path.join(dir, 'meetings', `${M}.json`);
  // A folder in the file's place makes the next write of the meeting fail, as a file another program holds would.
  fs.rmSync(file);
  fs.mkdirSync(file);
  const later = passage('mic', 90000, 'This passage never reaches the disk at first.');
  s.apply(later);
  s.flush();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8')).lastSeq, saved, 'the cursor on disk stays behind');
  assert.equal(store(dir).cursor().after, saved, 'after a restart Voice replays the passage again');
  fs.rmSync(file, { recursive: true });
  s.flush();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8')).lastSeq, later.seq);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).passages['mic-000090000']);
  s.close();
});

test('a damaged voice.json or meeting file is kept aside, never overwritten, and Voice is asked for the meeting again', () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  for (const e of script().slice(0, 5)) s.apply(e);
  s.close();
  fs.writeFileSync(path.join(dir, 'meetings', `${M}.json`), '{"passages": {"call-');
  const again = store(dir);
  const m = again.meeting(M);
  assert.deepEqual(m.passages, [], 'the damaged cache starts empty');
  assert.ok(again.damaged.has(M), 'so the service asks Voice for it');
  assert.equal(fs.readdirSync(path.join(dir, 'meetings')).filter((n) => n.startsWith(`${M}.json.bad-`)).length, 1);
  fs.writeFileSync(path.join(dir, 'voice.json'), 'not json');
  const third = store(dir);
  assert.deepEqual(third.list(), []);
  assert.equal(third.cursor().after, 0);
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('voice.json.bad-')).length, 1);
  third.apply(started());
  third.close();
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith('voice.json.bad-')).length, 1, 'the kept copy stays');
});

test("with voice.json lost, a meeting's next change still counts above every change in its own file", () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  const events = script().slice(0, 6);
  for (const e of events) s.apply(e);
  s.close();
  let last = s;
  for (const [n, damage] of [[1, '{not json'], [2, null]]) {
    // What a meeting chat's cursor can hold after the agent read it all.
    const top = Math.max(...last.meeting(M).passages.map((p) => p.changed));
    if (damage) fs.writeFileSync(path.join(dir, 'voice.json'), damage);
    else fs.rmSync(path.join(dir, 'voice.json'));
    const again = store(dir);
    assert.equal(again.cursor().after, 0, 'Voice replays everything');
    for (const e of events) again.apply(e);
    again.apply(passage('call', 90000 + n * 1000, `Said after loss ${n}.`));
    const p = again.meeting(M).passages.find((x) => x.text === `Said after loss ${n}.`);
    assert.ok(p.changed > top, `${p.changed} > ${top}`);
    again.close();
    last = again;
  }
});

test("a snapshot doesn't undo the meeting's events past its head that Rukoo applied before the snapshot came", () => {
  const s = store();
  const at = (e, n) => ({ ...e, seq: n });
  const later = [
    at(passage('call', 4000, 'After the head.'), 4),
    at(ev('mark', M, { id: 'k-9', kind: 'user', at: 4500, until: null, track: null, detail: null, label: null }), 5),
    at(ev('meeting.state', M, { state: 'processing', at: 5000, endedAt: 1793000005000, reason: 'user' }), 6)
  ];
  s.apply(at(started(), 1));
  s.apply(at(passage('call', 1000, 'Before the head.'), 2));
  for (const e of later) s.apply(e);
  s.correct(M, 'call-000004000', 'After the head, corrected.');
  const snap = {
    meeting: { id: M, title: 'Weekly with Anna', startedAt: 1793000000000, tracks: ['mic', 'call'], screen: 'off', startedBy: 'rukoo', context: null, state: 'recording', endedAt: null },
    speakers: [],
    passages: [{ ...passage('call', 1000, 'Before the head.').data }],
    marks: [],
    head: 3
  };
  assert.ok(s.applySnapshot(M, snap, [at(passage('call', 1000, 'Before the head.'), 2), ...later]));
  const m = s.meeting(M);
  assert.deepEqual(m.passages.map((p) => p.text), ['Before the head.', 'After the head, corrected.']);
  assert.deepEqual(m.marks.map((k) => k.id), ['k-9']);
  assert.equal(m.meeting.state, 'processing');
  // With every event at or before its head, the snapshot is the whole meeting.
  assert.ok(s.applySnapshot(M, { ...snap, head: 6 }, later));
  assert.deepEqual(s.meeting(M).passages.map((p) => p.text), ['Before the head.']);
  assert.equal(s.meeting(M).meeting.state, 'recording');
  // A meeting Voice removed after the snapshot stays removed.
  s.apply(at(ev('meeting.removed', M, {}), 7));
  assert.equal(s.applySnapshot(M, snap, [at(ev('meeting.removed', M, {}), 7)]), null);
  assert.equal(s.meeting(M), null);
});

test('welcome: another instance resets the cursor, a gap or full replay goes back to before the oldest event', () => {
  const s = store();
  const base = { type: 'welcome', protocol: 1, voiceVersion: '0.1.0', head: 40, status: { recording: null, dictating: false } };
  assert.deepEqual(s.welcome({ ...base, instance: 'Vb3kQ9m2X7pL1sR4tY8wZQ', oldest: 1, replay: 'full' }), { reset: false, gap: false });
  s.apply({ ...started(), seq: 30 });
  assert.equal(s.cursor().after, 30);
  assert.deepEqual(s.welcome({ ...base, instance: 'Vb3kQ9m2X7pL1sR4tY8wZQ', oldest: 1, replay: 'partial' }), { reset: false, gap: false });
  assert.equal(s.cursor().after, 30);
  assert.deepEqual(s.welcome({ ...base, instance: 'Vb3kQ9m2X7pL1sR4tY8wZQ', oldest: 35, replay: 'gap' }), { reset: false, gap: true });
  assert.equal(s.cursor().after, 34);
  assert.deepEqual(s.welcome({ ...base, instance: 'AAAAAAAAAAAAAAAAAAAAAA', head: 3, oldest: 1, replay: 'full' }), { reset: true, gap: false });
  assert.deepEqual(s.cursor(), { instance: 'AAAAAAAAAAAAAAAAAAAAAA', after: 0 });
  assert.ok(s.meeting(M), 'the meetings Rukoo has stay');
});

test('a replay whose numbers skip, because Voice keeps only the newest status, applies and moves the cursor', () => {
  const s = store();
  // The welcome's status is Voice's status at the head, the same as the newest status event, 9.
  s.welcome({ type: 'welcome', protocol: 1, voiceVersion: '0.1.0', instance: 'Vb3kQ9m2X7pL1sR4tY8wZQ', head: 9, oldest: 3, replay: 'full', status: { recording: null, dictating: true } });
  assert.equal(s.cursor().after, 2);
  // Status events 1, 2, 4, 5, 6 and 8 were replaced by 9.
  s.apply({ ...started(), seq: 3 });
  s.apply({ ...passage('call', 1000, 'First.'), seq: 7 });
  s.apply({ ...ev('status', null, { recording: null, dictating: true }), seq: 9 });
  assert.equal(s.cursor().after, 9);
  assert.deepEqual(s.status(), { recording: null, dictating: true, screenDefault: null, diarization: null });
  assert.deepEqual(s.meeting(M).passages.map((p) => p.text), ['First.']);
});

test("a snapshot replaces the lists with Voice's current ones and leaves out what doesn't pass the protocol's checks", () => {
  const s = store();
  for (const e of script().slice(0, 6)) s.apply(e);
  const change = s.applySnapshot(M, {
    meeting: { id: M, title: 'Renamed', startedAt: 1793000000000, tracks: ['mic', 'call'], screen: 'off', startedBy: 'rukoo', context: null, state: 'done', endedAt: 1793003605120 },
    speakers: [{ id: 'call-1', track: 'call', label: 'Speaker 1' }, { id: 'room-1', track: 'room', label: 'Bad' }],
    passages: [{ id: 'call-000065320', track: 'call', speaker: 'call-1', start: 65320, end: 70000, text: 'Settled.', revision: 2, dictation: false, language: 'en' }, { id: 'call-000000001', track: 'call', speaker: null, start: 5, end: 6, text: 'id mismatch', revision: 1, dictation: false, language: null }],
    marks: [],
    head: 99
  });
  assert.equal(change.kind, 'snapshot');
  const m = s.meeting(M);
  assert.equal(m.meeting.title, 'Renamed');
  assert.equal(m.meeting.state, 'done');
  assert.deepEqual(m.speakers.map((x) => x.id), ['call-1']);
  assert.deepEqual(m.passages.map((p) => p.text), ['Settled.']);
});

test('ids that are not meeting ids never reach the file system', () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  assert.equal(s.meeting('../voice'), null);
  assert.equal(s.data('..\\..\\x', true), null);
  assert.equal(s.saveNotes('../x', 'y', 0), null);
  assert.equal(fs.existsSync(path.join(dir, 'meetings')), false);
});

test('speaker names from the calendar: the matching event, the guests to offer, and a name of its own only in a 1:1', () => {
  const at = Date.UTC(2026, 9, 30, 9, 31);
  const standup = { id: 'e1', start: Date.UTC(2026, 9, 30, 9, 30), end: Date.UTC(2026, 9, 30, 9, 45), meeting: 'https://meet.example.com/standup', attendees: [{ name: 'Demo User', address: 'demo@example.com', response: 'accepted', self: true }, { name: 'Joris', address: 'joris@example.com', response: 'tentative' }, { name: 'Sanne', address: 'sanne@example.com', response: 'accepted' }, { name: 'Piet', address: 'piet@example.com', response: 'declined' }] };
  const lunch = { id: 'e2', start: Date.UTC(2026, 9, 30, 9, 0), end: Date.UTC(2026, 9, 30, 10, 0), attendees: [] };
  const allDay = { id: 'e3', allDay: true, start: Date.UTC(2026, 9, 30), end: Date.UTC(2026, 9, 31) };
  const declined = { id: 'e4', start: at, end: at + 1800000, response: 'declined', meeting: 'x', attendees: [{ address: 'a@b.c' }] };
  const far = { id: 'e5', start: at + 3600000, end: at + 7200000 };
  assert.deepEqual(candidateEvents([lunch, allDay, declined, far, standup], at).map((e) => e.id), ['e1', 'e2']);
  assert.deepEqual(attendeeCandidates(standup).map((a) => a.name), ['Sanne', 'Joris']);
  const speakers = [{ id: 'mic', track: 'mic' }, { id: 'call-1', track: 'call' }];
  assert.deepEqual(suggest(speakers, standup).auto, {}, 'two guests: the user picks');
  const oneOnOne = { ...standup, attendees: [standup.attendees[0], standup.attendees[2]] };
  assert.equal(suggest(speakers, oneOnOne).auto['call-1'].name, 'Sanne');
  assert.deepEqual(suggest([...speakers, { id: 'call-2', track: 'call' }], oneOnOne).auto, {}, 'two voices: the user picks');
});

const frameEv = (at, text, extra = {}) => ev('frame', M, { id: `f-${String(at).padStart(9, '0')}`, at, width: 1920, height: 1080, text, ...extra });

test('a frame sent twice is one change, and it takes a tick like a passage', () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  s.apply(started(M, { screen: 'frames' }));
  s.apply(passage('call', 1000, 'Before the slide.'));
  const tickBefore = s.meeting(M).passages[0].changed;
  const first = frameEv(412000, 'Q3 roadmap');
  assert.deepEqual(s.apply(first), { meeting: M, kind: 'frame', id: 'f-000412000' });
  assert.equal(s.apply({ ...first, seq: ++seq }), null, 'Voice sends a frame again with the same id');
  const f = s.meeting(M).frames[0];
  assert.deepEqual({ ...f, changed: undefined }, { id: 'f-000412000', at: 412000, width: 1920, height: 1080, text: 'Q3 roadmap', changed: undefined });
  assert.ok(f.changed > tickBefore, `${f.changed} > ${tickBefore}`);
  s.apply(passage('call', 420000, 'After the slide.'));
  assert.ok(s.meeting(M).passages[1].changed > f.changed);
  s.apply(frameEv(430000, 'The newest change is a frame'));
  const top = s.meeting(M).frames.at(-1).changed;
  // After a restart without voice.json the meeting's next change still counts above that frame's tick.
  s.close();
  fs.rmSync(path.join(dir, 'voice.json'));
  const again = store(dir);
  again.apply(passage('call', 500000, 'Said after the restart.'));
  const p = again.meeting(M).passages.find((x) => x.start === 500000);
  assert.ok(p.changed > top, `${p.changed} > ${top}`);
});

test("a snapshot replaces the frames, keeps the newer ones, and keeps the text Rukoo had for a frame it left without", () => {
  const s = store();
  const at = (e, n) => ({ ...e, seq: n });
  s.apply(at(started(M, { screen: 'frames' }), 1));
  s.apply(at(frameEv(10000, 'Agenda'), 2));
  s.apply(at(frameEv(20000, 'Gone from Voice'), 3));
  const newer = at(frameEv(40000, 'After the head'), 9);
  s.apply(newer);
  const newerTick = s.meeting(M).frames.find((f) => f.id === 'f-000040000').changed;
  const snap = {
    meeting: { id: M, title: 'Weekly with Anna', startedAt: 1793000000000, tracks: ['mic', 'call'], screen: 'frames', startedBy: 'rukoo', context: null, state: 'recording', endedAt: null },
    speakers: [],
    passages: [],
    marks: [],
    frames: [
      { id: 'f-000010000', at: 10000, width: 1920, height: 1080, text: '', textOmitted: true },
      { id: 'f-000030000', at: 30000, width: 1920, height: 1080, text: '', textOmitted: true },
      { id: 'f-000035000', at: 35000, width: 2560, height: 1440, text: 'Slide 2' },
      { id: 'bad', at: -1, width: 1, height: 1, text: '' }
    ],
    head: 8
  };
  assert.equal(s.applySnapshot(M, snap, [newer]).kind, 'snapshot');
  const frames = s.meeting(M).frames;
  assert.deepEqual(
    frames.map((f) => [f.id, f.text, f.textOmitted === true]),
    [
      ['f-000010000', 'Agenda', false],
      ['f-000030000', '', true],
      ['f-000035000', 'Slide 2', false],
      ['f-000040000', 'After the head', false]
    ]
  );
  // Not a new change: a meeting chat that read it doesn't hear of it again.
  assert.equal(frames[3].changed, newerTick, 'the frame newer than the snapshot keeps its tick');
  // frame.get brings the text later; it moves the meeting's rev for the renderer, but not the frame's tick.
  const rev = s.meeting(M).rev;
  const tick = frames[1].changed;
  assert.deepEqual(s.frameText(M, { id: 'f-000030000', at: 30000, width: 1920, height: 1080, text: 'Budget' }), { meeting: M, kind: 'frame', id: 'f-000030000' });
  const filled = s.meeting(M).frames[1];
  assert.deepEqual([filled.text, filled.textOmitted, filled.changed], ['Budget', undefined, tick]);
  assert.ok(s.meeting(M).rev > rev);
  assert.equal(s.frameText(M, { id: 'f-000030000', text: 'Again' }), null, 'only a frame without its text');
  assert.equal(s.frameText(M, null), null);
  // A second snapshot that leaves the text out again keeps it, and an older Voice's snapshot keeps every frame.
  s.applySnapshot(M, { ...snap, head: 9 });
  assert.equal(s.meeting(M).frames.find((f) => f.id === 'f-000030000').text, 'Budget');
  assert.deepEqual(s.meeting(M).frames.map((f) => f.id), ['f-000010000', 'f-000030000', 'f-000035000'], 'gone after the head that covers it');
  const { frames: _, ...older } = snap;
  s.applySnapshot(M, { ...older, head: 10 });
  assert.equal(s.meeting(M).frames.length, 3);
});

test("Voice's screen default is kept with the status, and anything but a screen mode reads as unknown", () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  assert.deepEqual(s.status(), { recording: null, dictating: false, screenDefault: null, diarization: null });
  assert.equal(s.setStatus({ recording: null, dictating: false, screenDefault: 'frames' }), true, 'a new default alone is a change');
  assert.equal(s.setStatus({ recording: null, dictating: false, screenDefault: 'frames' }), false);
  assert.equal(s.status().screenDefault, 'frames');
  // A recording keeps the default it had.
  s.apply(started());
  s.apply(ev('meeting.state', M, { state: 'recording', at: 0 }));
  assert.deepEqual(s.status(), { recording: M, dictating: false, screenDefault: 'frames', diarization: null });
  s.close();
  assert.equal(store(dir).status().screenDefault, 'frames', 'saved in voice.json');
  const odd = store();
  odd.setStatus({ recording: null, dictating: false, screenDefault: '4k' });
  assert.equal(odd.status().screenDefault, null);
  // An older Voice says nothing about it.
  odd.welcome({ type: 'welcome', protocol: 1, voiceVersion: '0.1.0', instance: 'Vb3kQ9m2X7pL1sR4tY8wZQ', head: 1, oldest: 1, replay: 'full', status: { recording: null, dictating: false } });
  assert.equal(odd.status().screenDefault, null);
  assert.equal(odd.isReplay(1), true);
  assert.equal(odd.isReplay(2), false);
  assert.equal(odd.isReplay(undefined), false);
});

test('three voices on the call keep their names by id, through a snapshot, a restart and a passage that gets its voice later', () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  s.apply(started());
  for (const [id, track, label] of [['mic', 'mic', 'You'], ['call-1', 'call', 'Speaker 1'], ['call-10', 'call', 'Speaker 10'], ['call-2', 'call', 'Speaker 2']]) s.apply(ev('speaker', M, { id, track, label }));
  s.setName(M, 'call-1', { name: 'Anna de Vries', address: 'anna@example.com', from: 'calendar' });
  s.setName(M, 'call-2', { name: 'Sanne de Vries', address: 'sanne@example.com', from: 'user' });
  s.apply(passage('call', 101000, "Okay, let's look at the numbers.", 1, { speaker: null }));
  const names = (x) => Object.fromEntries(x.meeting(M).speakers.map((v) => [v.id, v.name]));
  const whose = (x) => {
    const m = x.meeting(M);
    const p = m.passages.find((q) => q.id === 'call-000101000');
    return p.speaker === null ? null : m.speakers.find((v) => v.id === p.speaker).name;
  };
  assert.equal(whose(s), null, 'Voice does not know yet');
  // Voice settles the speaker: the same passage, a new revision.
  s.apply(passage('call', 101000, "Okay, let's look at the numbers.", 2, { speaker: 'call-2' }));
  assert.equal(whose(s), 'Sanne de Vries');
  // A snapshot lists the speakers in another order; the names stay on their ids.
  s.applySnapshot(M, {
    meeting: { id: M, title: 'Weekly with Anna', startedAt: 1793000000000, tracks: ['mic', 'call'], screen: 'off', startedBy: 'rukoo', context: null, state: 'recording', endedAt: null },
    speakers: [{ id: 'call-2', track: 'call', label: 'Speaker 2' }, { id: 'call-10', track: 'call', label: 'Speaker 10' }, { id: 'mic', track: 'mic', label: 'You' }, { id: 'call-1', track: 'call', label: 'Speaker 1' }],
    passages: [{ ...passage('call', 101000, "Okay, let's look at the numbers.", 2, { speaker: 'call-2' }).data }],
    marks: [],
    head: 99
  });
  assert.deepEqual(names(s), { 'call-2': 'Sanne de Vries', 'call-10': null, mic: null, 'call-1': 'Anna de Vries' });
  assert.equal(whose(s), 'Sanne de Vries');
  s.close();
  const again = store(dir);
  assert.deepEqual(names(again), { 'call-2': 'Sanne de Vries', 'call-10': null, mic: null, 'call-1': 'Anna de Vries' });
  assert.equal(whose(again), 'Sanne de Vries');
});

test('the order of speakers: the microphone, then the call by number, so call-2 comes before call-10', () => {
  const list = [{ id: 'call-10', track: 'call' }, { id: 'call-2', track: 'call' }, { id: 'mic', track: 'mic' }, { id: 'call-x', track: 'call' }, { id: 'call-1', track: 'call' }];
  assert.deepEqual([...list].sort(compareSpeakers).map((x) => x.id), ['mic', 'call-1', 'call-2', 'call-10', 'call-x']);
  assert.equal(speakerOrder('call-10'), 10);
  assert.equal(speakerOrder('call-01'), Infinity, 'not a number Voice gives');
  // After a split the microphone's voices are mic, mic-2, mic-3: the user first, then the people next to them.
  assert.equal(speakerOrder('mic'), 1);
  assert.equal(speakerOrder('mic-3'), 3);
  const split = [{ id: 'call-1', track: 'call' }, { id: 'mic-3', track: 'mic' }, { id: 'mic', track: 'mic' }, { id: 'mic-2', track: 'mic', you: true }];
  assert.deepEqual([...split].sort(compareSpeakers).map((x) => x.id), ['mic-2', 'mic', 'mic-3', 'call-1']);
});

test('a split microphone: the user is mic until they pick another voice, the others get letters, and joining shows one voice again', () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  const at = (_n, event, data) => ev(event, M, data);
  s.apply(at(1, 'meeting.started', { title: 'Planning', startedAt: 1793000000000, tracks: ['mic', 'call'], screen: 'off', startedBy: 'voice', context: null }));
  s.apply(at(2, 'speaker', { id: 'mic', track: 'mic', label: 'You' }));
  s.apply(at(3, 'passage', { id: 'mic-000001000', track: 'mic', speaker: 'mic', start: 1000, end: 2000, text: 'Shall we start?', revision: 1, dictation: false, language: 'en' }));
  s.apply(at(4, 'passage', { id: 'mic-000003000', track: 'mic', speaker: 'mic', start: 3000, end: 4000, text: 'I have the export open.', revision: 1, dictation: false, language: 'en' }));
  // Before the split the microphone is one voice, the user's.
  let m = s.meeting(M);
  assert.deepEqual(m.mic, { you: 'mic', joined: false, split: false, voices: null });
  assert.deepEqual(m.speakers.map((x) => [x.id, x.you, x.letter]), [['mic', true, null]]);
  // Voice splits it: Pieter's words move to mic-2.
  s.apply(at(5, 'speaker', { id: 'mic-2', track: 'mic', label: 'Microphone 2' }));
  s.apply(at(6, 'passage', { id: 'mic-000003000', track: 'mic', speaker: 'mic-2', start: 3000, end: 4000, text: 'I have the export open.', revision: 2, dictation: false, language: 'en' }));
  assert.equal(s.setSplit(M, 2), true);
  m = s.meeting(M);
  assert.deepEqual(m.mic, { you: 'mic', joined: false, split: true, voices: 2 });
  assert.deepEqual(m.speakers.map((x) => [x.id, x.you, x.letter]), [['mic', true, null], ['mic-2', false, 'A']]);
  assert.deepEqual(m.passages.map((p) => p.speaker), ['mic', 'mic-2']);
  // The other voice can have a name; the user's can't keep one.
  assert.equal(s.setName(M, 'mic-2', { name: 'Pieter Smit', address: 'pieter@example.com', from: 'user' }), true);
  // "This is me": mic-2 becomes the user, and mic gets the letter.
  assert.equal(s.setYou(M, 'mic-2'), true);
  m = s.meeting(M);
  assert.deepEqual(m.speakers.map((x) => [x.id, x.you, x.letter, x.name]), [['mic', false, 'A', null], ['mic-2', true, null, null]]);
  assert.equal(s.setYou(M, 'call-1'), false, 'only a voice at the microphone');
  assert.equal(s.setYou(M, 'mic'), true);
  // Joined, the microphone is one voice again, and its passages are the user's; the split stays known.
  assert.equal(s.setJoined(M, true), true);
  m = s.meeting(M);
  assert.deepEqual(m.mic, { you: 'mic', joined: true, split: true, voices: 2 });
  assert.deepEqual(m.speakers.map((x) => x.id), ['mic']);
  assert.deepEqual(m.passages.map((p) => p.speaker), ['mic', 'mic']);
  s.close();
  // All of it survives a restart, and splitting again shows the voices.
  const again = store(dir);
  assert.deepEqual(again.meeting(M).mic, { you: 'mic', joined: true, split: true, voices: 2 });
  assert.equal(again.setSplit(M, 2), true);
  assert.deepEqual(again.meeting(M).passages.map((p) => p.speaker), ['mic', 'mic-2']);
  again.close();
});

test('with three voices on the call, a guest one of them already has is marked for the others and offered last', () => {
  const standup = { id: 'e1', start: 0, end: 900000, meeting: 'x', attendees: [{ name: 'Demo User', address: 'demo@example.com', response: 'accepted', self: true }, { name: 'Joris Bakker', address: 'joris@example.com', response: 'tentative' }, { name: 'Sanne de Vries', address: 'sanne@example.com', response: 'accepted' }] };
  const speakers = [
    { id: 'call-10', track: 'call', name: null, address: null },
    { id: 'mic', track: 'mic', name: null, address: null },
    { id: 'call-2', track: 'call', name: 'Sanne de Vries', address: 'sanne@example.com' },
    { id: 'call-1', track: 'call', name: null, address: null }
  ];
  const offered = (out, id) => out.suggestions[id].map((c) => [c.name, c.takenBy]);
  const out = suggest(speakers, standup);
  assert.deepEqual(Object.keys(out.suggestions), ['call-1', 'call-2', 'call-10'], 'the call only, in order');
  assert.deepEqual(offered(out, 'call-1'), [['Joris Bakker', []], ['Sanne de Vries', ['call-2']]]);
  assert.deepEqual(offered(out, 'call-10'), [['Joris Bakker', []], ['Sanne de Vries', ['call-2']]]);
  assert.deepEqual(offered(out, 'call-2'), [['Sanne de Vries', []], ['Joris Bakker', []]], 'its own name is not taken from itself');
  assert.deepEqual(out.auto, {});
  // A typed name without an address matches by name; addresses match whatever their case.
  const typed = suggest([{ id: 'call-1', track: 'call', name: 'joris bakker', address: null }, { id: 'call-2', track: 'call', name: 'S. de Vries', address: 'SANNE@example.com' }, { id: 'call-3', track: 'call', name: null }], standup);
  assert.deepEqual(offered(typed, 'call-3'), [['Sanne de Vries', ['call-2']], ['Joris Bakker', ['call-1']]]);
  // One guest and three voices: nobody gets a name by itself.
  const oneOnOne = { ...standup, attendees: [standup.attendees[0], standup.attendees[2]] };
  assert.deepEqual(suggest(speakers.map((x) => ({ ...x, name: null, address: null })), oneOnOne).auto, {}, 'three voices: the user picks');
});

test('after a split, dictation follows the voice that is the user, and a corrected passage the split cuts stays whole', () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  s.apply(ev('meeting.started', M, { title: 'Planning', startedAt: 1793000000000, tracks: ['mic', 'call'], screen: 'off', startedBy: 'voice', context: null }));
  s.apply(ev('speaker', M, { id: 'mic', track: 'mic', label: 'You' }));
  s.apply(passage('mic', 1000, 'Note to self: send the deck.', 1, { dictation: true }));
  s.apply(passage('mic', 5000, 'I can do that. Thanks, Pieter.', 1, { end: 9000 }));
  // The user fixes the second passage before anyone splits the microphone.
  assert.equal(s.correct(M, 'mic-000005000', 'I can do that. Thanks, Pieter!'), true);
  // The split cuts it: Pieter said the first half, the user the rest.
  s.apply(ev('speaker', M, { id: 'mic-2', track: 'mic', label: 'Microphone 2' }));
  s.apply(ev('passage', M, { id: 'mic-000005000', track: 'mic', speaker: 'mic-2', start: 5000, end: 6500, text: 'I can do that.', revision: 2, dictation: false, language: 'en' }));
  s.apply(ev('passage', M, { id: 'mic-000006500', track: 'mic', speaker: 'mic', start: 6500, end: 9000, text: 'Thanks, Pieter.', revision: 1, dictation: false, language: 'en' }));
  s.setSplit(M, 2);
  let m = s.meeting(M);
  // The correction covers both pieces: it stays whole on the first, and the second doesn't show its words again.
  assert.deepEqual(
    m.passages.map((p) => [p.id, p.speaker, p.text, p.end]),
    [
      // The first piece keeps its own end: the player plays what that voice said.
      ['mic-000001000', 'mic', 'Note to self: send the deck.', 2500],
      ['mic-000005000', 'mic-2', 'I can do that. Thanks, Pieter!', 6500]
    ]
  );
  assert.equal(s.hidesPieces(M, 'mic-000005000'), true);
  // The hidden piece is still the user's speech for the player, with its own words, under the correction.
  assert.deepEqual(
    m.pieces.map((p) => [p.id, p.speaker, p.text, p.start, p.end, p.under]),
    [['mic-000006500', 'mic', 'Thanks, Pieter.', 6500, 9000, 'mic-000005000']]
  );
  // Editing the correction again keeps what it covered.
  s.correct(M, 'mic-000005000', 'I can do that. Thanks a lot, Pieter!');
  assert.deepEqual(s.meeting(M).passages.map((p) => p.id), ['mic-000001000', 'mic-000005000']);
  // "This is me" on mic-2: the dictation goes with the user.
  s.setYou(M, 'mic-2');
  m = s.meeting(M);
  assert.equal(m.passages[0].speaker, 'mic-2');
  assert.equal(m.pieces[0].speaker, 'mic');
  // Going back to Voice's text shows the pieces again.
  s.correct(M, 'mic-000005000', null);
  assert.equal(s.hidesPieces(M, 'mic-000005000'), false);
  assert.deepEqual(s.meeting(M).passages.map((p) => p.id), ['mic-000001000', 'mic-000005000', 'mic-000006500']);
  assert.deepEqual(s.meeting(M).pieces, []);
  s.close();
});

test('a correction hides only the pieces a later split cut from it, also one made before Rukoo kept its span', () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  s.apply(ev('meeting.started', M, { title: 'Planning', startedAt: 1793000000000, tracks: ['mic', 'call'], screen: 'off', startedBy: 'voice', context: null }));
  s.apply(ev('speaker', M, { id: 'mic', track: 'mic', label: 'You' }));
  s.apply(passage('mic', 5000, 'I can do that. Thanks, Pieter.', 1, { end: 9000 }));
  // A passage that overlaps it from the start, as the protocol allows: not a piece of a cut.
  s.apply(passage('mic', 7000, 'Right.', 1, { end: 7600 }));
  s.correct(M, 'mic-000005000', 'I can do that. Thanks, Pieter!');
  s.close();
  // A profile from before Rukoo kept where a correction ended: the file has the correction only.
  const file = path.join(dir, 'meetings', `${M}.json`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete raw.correctedEnds;
  fs.writeFileSync(file, JSON.stringify(raw));
  const again = store(dir);
  again.apply(ev('speaker', M, { id: 'mic-2', track: 'mic', label: 'Microphone 2' }));
  again.apply(ev('passage', M, { id: 'mic-000005000', track: 'mic', speaker: 'mic-2', start: 5000, end: 6500, text: 'I can do that.', revision: 2, dictation: false, language: 'en' }));
  again.apply(ev('passage', M, { id: 'mic-000006500', track: 'mic', speaker: 'mic', start: 6500, end: 9000, text: 'Thanks, Pieter.', revision: 1, dictation: false, language: 'en' }));
  // The piece hides; the passage that was there before stays.
  assert.deepEqual(again.meeting(M).passages.map((p) => p.id), ['mic-000005000', 'mic-000007000']);
  again.close();
});

test("a passage Voice removes and sends again takes the place of a higher revision", () => {
  const s = store();
  s.apply(started());
  s.apply(passage('call', 65320, 'Stale words from this computer', 6));
  assert.equal(s.apply(passage('call', 65320, 'Older revision, ignored', 2)), null);
  // Newer text of the meeting from another computer (voice/PROTOCOL.md, passage.removed).
  s.apply(ev('passage.removed', M, { id: 'call-000065320' }));
  s.apply(passage('call', 65320, 'Let us move it to Friday.', 2));
  const p = s.meeting(M).passages[0];
  assert.equal(p.text, 'Let us move it to Friday.');
  assert.equal(p.revision, 2);
});

// ---------- what Rukoo owns, on the user's other computers ----------

// Two computers' stores of the same meeting, each with its own device and clock.
function twoComputers() {
  const clock = { a: 1793000600000, b: 1793000600000 };
  const a = store(tempDir('rukoo-data-a-'), { now: () => clock.a, deviceName: 'Laptop' });
  const b = store(tempDir('rukoo-data-b-'), { now: () => clock.b, deviceName: 'Desktop' });
  for (const s of [a, b]) {
    s.apply(started());
    s.apply(ev('speaker', M, { id: 'call-1', track: 'call', label: 'Speaker 1' }));
    s.apply(passage('mic', 0, 'Hello there'));
  }
  return { a, b, clock };
}

test("the user's changes carry a stamp and go into the meeting's document until Voice took them", () => {
  const { a, clock } = twoComputers();
  const changed = [];
  a.onOwnChange = (id) => changed.push(id);
  assert.equal(a.dataDoc(M), null);
  a.setTitle(M, 'Design review');
  clock.a += 1000;
  a.setName(M, 'call-1', { name: 'Anna', address: 'anna@example.com' });
  a.correct(M, 'mic-000000000', 'Hello, there');
  a.saveNotes(M, 'Ship on Thursday', 0);
  assert.equal(changed.length, 4);
  const doc = a.dataDoc(M);
  assert.equal(doc.v, 1);
  assert.match(doc.device, /^[0-9a-f]{32}$/);
  assert.equal(doc.name, 'Laptop');
  assert.deepEqual(Object.keys(doc.fields), ['correction:mic-000000000', 'name:call-1', 'notes', 'title']);
  assert.deepEqual(doc.fields.title, { v: 'Design review', at: 1793000600000, by: doc.device });
  assert.deepEqual(doc.fields['name:call-1'].v, { name: 'Anna', address: 'anna@example.com', from: 'user' });
  assert.equal(doc.fields.notes.base, 0);
  const unsent = a.unsentData();
  assert.deepEqual(unsent, [{ id: M, rev: 4 }]);
  a.dataTaken(M, 4);
  assert.deepEqual(a.unsentData(), []);
  // Voice's own changes aren't the user's: a passage or a split don't go into the document.
  a.apply(passage('mic', 0, 'Hello there.', 2));
  assert.deepEqual(a.unsentData(), []);
});

test("another computer's document comes in field by field, the later change winning, and twice changes nothing", () => {
  const { a, b, clock } = twoComputers();
  a.setTitle(M, 'From the laptop');
  a.setName(M, 'call-1', { name: 'Anna' });
  clock.b += 5000;
  b.setTitle(M, 'From the desktop');
  assert.deepEqual(b.applyData(M, a.dataDoc(M)), { meeting: M, kind: 'data' });
  // The desktop's title is newer; the laptop's name is new to it.
  assert.equal(b.meeting(M).meeting.title, 'From the desktop');
  assert.equal(b.meeting(M).speakers.find((s) => s.id === 'call-1').name, 'Anna');
  assert.equal(b.applyData(M, a.dataDoc(M)), null);
  assert.deepEqual(a.applyData(M, b.dataDoc(M)), { meeting: M, kind: 'data' });
  assert.equal(a.meeting(M).meeting.title, 'From the desktop');
  // Both say the same now, and taking it in sends nothing back.
  assert.deepEqual(a.dataDoc(M).fields, b.dataDoc(M).fields);
  assert.deepEqual(b.unsentData(), [{ id: M, rev: 1 }]);
  // A name taken away, a correction and the calendar link travel too.
  clock.a += 10000;
  a.setName(M, 'call-1', null);
  a.correct(M, 'mic-000000000', 'Hello, there!');
  a.setEvent(M, 'acc:cal:other');
  b.applyData(M, a.dataDoc(M));
  const m = b.meeting(M);
  assert.equal(m.speakers.find((s) => s.id === 'call-1').name, null);
  assert.equal(m.passages[0].text, 'Hello, there!');
  assert.equal(m.meeting.eventId, 'acc:cal:other');
  // Anything malformed is left out.
  assert.equal(b.applyData(M, { fields: { title: { v: 7, at: 1, by: 'x' }, 'nope:x': { v: 'y', at: 1, by: 'x' } } }), null);
  assert.equal(b.applyData(OTHER, a.dataDoc(M)), null);
});

test('notes changed on two computers at once keep both texts until the user picks', () => {
  const { a, b, clock } = twoComputers();
  a.saveNotes(M, 'Agreed: launch Thursday', 0);
  b.applyData(M, a.dataDoc(M));
  // Both write from the same notes before either hears of the other.
  clock.a += 1000;
  a.saveNotes(M, 'Agreed: launch Thursday. Anna owns QA', a.meeting(M).notes.rev);
  clock.b += 2000;
  b.saveNotes(M, 'Agreed: launch Friday', b.meeting(M).notes.rev);
  // The laptop's are older: the desktop keeps its own and the laptop's wait beside them.
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).notes.text, 'Agreed: launch Friday');
  assert.deepEqual(b.meeting(M).notesOther, { text: 'Agreed: launch Thursday. Anna owns QA', at: 1793000601000, device: 'Laptop', mine: false });
  // The desktop's are newer: the laptop takes them, and what it wrote waits beside them.
  a.applyData(M, b.dataDoc(M));
  assert.equal(a.meeting(M).notes.text, 'Agreed: launch Friday');
  assert.equal(a.meeting(M).notesOther.text, 'Agreed: launch Thursday. Anna owns QA');
  assert.equal(a.meeting(M).notesOther.mine, true);
  // Using the other text is a change of its own, written from the newest notes: no new conflict on the other side.
  clock.a += 5000;
  assert.deepEqual(a.resolveNotes(M, 'use'), { rev: a.meeting(M).notes.rev });
  assert.equal(a.meeting(M).notes.text, 'Agreed: launch Thursday. Anna owns QA');
  // The notes it replaced wait in their place: using them again switches back.
  const replaced = a.meeting(M).notesOther;
  assert.deepEqual({ ...replaced, at: undefined }, { text: 'Agreed: launch Friday', at: undefined, device: 'Desktop', replaced: true, mine: false });
  assert.ok(replaced.at > 0, 'when the desktop wrote them');
  a.resolveNotes(M, 'dismiss');
  assert.equal(a.meeting(M).notesOther, null);
  b.resolveNotes(M, 'dismiss');
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).notes.text, 'Agreed: launch Thursday. Anna owns QA');
  assert.equal(b.meeting(M).notesOther, null);
  // Notes written one after the other never conflict.
  clock.b += 5000;
  b.saveNotes(M, 'Final', b.meeting(M).notes.rev);
  a.applyData(M, b.dataDoc(M));
  assert.equal(a.meeting(M).notes.text, 'Final');
  assert.equal(a.meeting(M).notesOther, null);
});

test("a save from an editor that started before another computer's notes arrived keeps those notes too", () => {
  const { a, b, clock } = twoComputers();
  b.saveNotes(M, 'Draft', 0);
  const rev = b.meeting(M).notes.rev;
  clock.a += 1000;
  a.saveNotes(M, 'From the laptop', 0);
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).notes.text, 'From the laptop');
  // The desktop's editor saves what it had open, written from its own draft.
  clock.b += 3000;
  assert.deepEqual(b.saveNotes(M, 'Draft, finished', rev), { rev: b.meeting(M).notes.rev });
  assert.equal(b.meeting(M).notes.text, 'Draft, finished');
  assert.deepEqual(b.meeting(M).notesOther, { text: 'From the laptop', at: 1793000601000, device: 'Laptop', mine: false });
  // The laptop sees a change made without its notes, and keeps its own beside it.
  a.applyData(M, b.dataDoc(M));
  assert.equal(a.meeting(M).notes.text, 'Draft, finished');
  assert.equal(a.meeting(M).notesOther.text, 'From the laptop');
  // A save that crossed this editor's own earlier save is still just a conflict to retry.
  const current = b.meeting(M).notes.rev;
  b.saveNotes(M, 'Again', current);
  assert.equal(b.saveNotes(M, 'Older tab', current).conflict, true);
});

test('stamps, the other notes and what Voice took survive a restart', () => {
  const dir = tempDir('rukoo-data-restart-');
  const s = store(dir, { deviceName: 'Laptop' });
  s.apply(started());
  s.saveNotes(M, 'Kept', 0);
  s.setTitle(M, 'Renamed');
  s.dataTaken(M, 1);
  const before = s.dataDoc(M);
  s.close();
  const again = store(dir, { deviceName: 'Laptop' });
  assert.deepEqual(again.dataDoc(M), before);
  assert.deepEqual(again.unsentData(), [{ id: M, rev: 2 }]);
  again.close();
});

test('a change Voice has yet to take is in voice.json before the meeting file that holds it', () => {
  const dir = tempDir('rukoo-data-order-');
  const s = store(dir);
  s.apply(started());
  s.flush();
  const order = [];
  const write = fs.writeFileSync;
  fs.writeFileSync = (file, ...rest) => {
    order.push(path.basename(String(file)));
    return write.call(fs, file, ...rest);
  };
  try {
    s.setTitle(M, 'Renamed');
    s.flush();
  } finally {
    fs.writeFileSync = write;
  }
  assert.deepEqual(order.slice(0, 2), ['voice.json.tmp', `${M}.json.tmp`]);
  // A crash right after the meeting file: the next start still sends it.
  const again = store(dir);
  assert.deepEqual(again.unsentData().map((u) => u.id), [M]);
  again.close();
});

test('a profile from before data sync replays once and stamps what the user changed then', () => {
  const dir = tempDir('rukoo-data-upgrade-');
  const s = store(dir, { deviceName: 'Laptop' });
  s.apply(started());
  s.apply(ev('speaker', M, { id: 'call-1', track: 'call', label: 'Speaker 1' }));
  s.apply(passage('mic', 0, 'Hello there'));
  s.setTitle(M, 'Old title');
  s.setName(M, 'call-1', { name: 'Anna' });
  s.correct(M, 'mic-000000000', 'Hello, there');
  s.saveNotes(M, 'Old notes', 0);
  s.close();
  // As an older Rukoo left it: no stamps, no data flag, and a cursor past Voice's events.
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8'));
  delete index.data;
  delete index.unsent;
  index.lastSeq = 500;
  fs.writeFileSync(path.join(dir, 'voice.json'), JSON.stringify(index));
  const file = path.join(dir, 'meetings', `${M}.json`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.stamps = {};
  raw.dataRev = 0;
  raw.dataSent = 0;
  fs.writeFileSync(file, JSON.stringify(raw));

  const again = store(dir, { deviceName: 'Laptop' });
  assert.equal(again.index.lastSeq, 0, 'Voice sends its events again');
  const doc = again.dataDoc(M);
  assert.deepEqual(Object.keys(doc.fields), ['correction:mic-000000000', 'name:call-1', 'notes', 'title']);
  assert.equal(doc.fields.title.at, 1, 'older than any change since');
  assert.equal(doc.fields.notes.at, raw.notes.updatedAt);
  assert.deepEqual(again.unsentData().map((u) => u.id), [M]);
  const replayed = started();
  again.apply(replayed);
  again.close();
  // Only once.
  const third = store(dir, { deviceName: 'Laptop' });
  assert.equal(third.index.lastSeq, replayed.seq);
  third.close();
});

test('notes saved twice here while another computer wrote its own still show both texts on both', () => {
  const { a, b, clock } = twoComputers();
  clock.b += 1000;
  b.saveNotes(M, 'From the desktop', 0);
  clock.a += 2000;
  a.saveNotes(M, 'From the laptop', 0);
  clock.a += 1000;
  a.saveNotes(M, 'From the laptop, longer', a.meeting(M).notes.rev);
  assert.equal(a.dataDoc(M).fields.notes.base, 0, 'a second save here keeps the base of the first');
  a.applyData(M, b.dataDoc(M));
  b.applyData(M, a.dataDoc(M));
  for (const s of [a, b]) {
    assert.equal(s.meeting(M).notes.text, 'From the laptop, longer');
    assert.equal(s.meeting(M).notesOther.text, 'From the desktop');
  }
});

test("notes that lose to newer ones before Voice took them still reach the other computer", () => {
  const { a, b, clock } = twoComputers();
  a.saveNotes(M, 'Written on the laptop', 0);
  clock.b += 5000;
  b.saveNotes(M, 'Written on the desktop', 0);
  // The laptop hears of the desktop's newer notes before it sent its own.
  a.applyData(M, b.dataDoc(M));
  assert.equal(a.meeting(M).notes.text, 'Written on the desktop');
  assert.equal(a.meeting(M).notesOther.text, 'Written on the laptop');
  assert.equal(a.dataDoc(M).fields.notes.v, 'Written on the desktop');
  assert.equal(a.dataDoc(M).draft.v, 'Written on the laptop', 'its own notes go along as a draft');
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).notes.text, 'Written on the desktop');
  assert.equal(b.meeting(M).notesOther.text, 'Written on the laptop');
  // An edit on the laptop meanwhile still travels as the notes.
  clock.a += 10000;
  a.saveNotes(M, 'Written on the desktop, and more', a.meeting(M).notes.rev);
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).notes.text, 'Written on the desktop, and more');
  assert.equal(b.meeting(M).notesOther.text, 'Written on the laptop');
  // Dismissed on the laptop, the draft goes on the desktop too.
  a.resolveNotes(M, 'dismiss');
  assert.equal(a.dataDoc(M).draft, undefined);
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).notesOther, null);
});

test('dismissed notes stay dismissed when the same document comes again', () => {
  const { a, b, clock } = twoComputers();
  clock.b += 1000;
  b.saveNotes(M, 'Desktop', 0);
  clock.a += 5000;
  a.saveNotes(M, 'Laptop', 0);
  a.applyData(M, b.dataDoc(M));
  assert.equal(a.meeting(M).notesOther.text, 'Desktop');
  a.resolveNotes(M, 'dismiss');
  assert.equal(a.applyData(M, b.dataDoc(M)), null);
  assert.equal(a.meeting(M).notesOther, null);
  // A later change on the desktop is new: it wins, and the laptop's own notes wait beside it.
  clock.b += 10000;
  b.saveNotes(M, 'Desktop again', b.meeting(M).notes.rev);
  a.applyData(M, b.dataDoc(M));
  assert.equal(a.meeting(M).notes.text, 'Desktop again');
  assert.equal(a.meeting(M).notesOther.text, 'Laptop');
});

test("a correction carries what it covered, so a computer that split the passage first hides the same pieces", () => {
  const { a, b } = twoComputers();
  for (const s of [a, b]) {
    s.apply(ev('speaker', M, { id: 'mic', track: 'mic', label: 'You' }));
    s.apply(passage('mic', 5000, 'I can do that. Thanks, Pieter.', 1, { end: 9000 }));
  }
  a.correct(M, 'mic-000005000', 'I can do that. Thanks, Pieter!');
  const split = (s) => {
    s.apply(ev('speaker', M, { id: 'mic-2', track: 'mic', label: 'Microphone 2' }));
    s.apply(ev('passage', M, { id: 'mic-000005000', track: 'mic', speaker: 'mic-2', start: 5000, end: 6500, text: 'I can do that.', revision: 2, dictation: false, language: 'en' }));
    s.apply(ev('passage', M, { id: 'mic-000006500', track: 'mic', speaker: 'mic', start: 6500, end: 9000, text: 'Thanks, Pieter.', revision: 1, dictation: false, language: 'en' }));
    s.setSplit(M, 2);
  };
  split(a);
  split(b);
  assert.deepEqual(a.dataDoc(M).fields['correction:mic-000005000'].v, { text: 'I can do that. Thanks, Pieter!', end: 9000 });
  b.applyData(M, a.dataDoc(M));
  const ids = (s) => s.meeting(M).passages.filter((p) => p.track === 'mic').map((p) => [p.id, p.text]);
  assert.deepEqual(ids(b), ids(a));
  assert.deepEqual(ids(b), [['mic-000000000', 'Hello there'], ['mic-000005000', 'I can do that. Thanks, Pieter!']]);
});

test('a document over what one message carries leaves out the oldest corrections, never the rest', () => {
  const { a, clock } = twoComputers();
  for (let i = 0; i < 70; i++) {
    const start = 10000 + i * 2000;
    a.apply(passage('call', start, `Line ${i}`));
    clock.a += 1;
    a.correct(M, `call-${String(start).padStart(9, '0')}`, `${'ä'.repeat(9000)} ${i}`);
  }
  clock.a += 1;
  a.setTitle(M, 'Kept title');
  const max = 1024 * 1024 - 1024;
  const doc = a.dataDoc(M, max);
  assert.ok(Buffer.byteLength(JSON.stringify(doc)) <= max);
  assert.equal(doc.fields.title.v, 'Kept title');
  const kept = Object.keys(doc.fields).filter((k) => k.startsWith('correction:'));
  assert.ok(kept.length > 0 && kept.length < 70);
  assert.ok(kept.includes(`correction:call-${String(10000 + 69 * 2000).padStart(9, '0')}`), 'the newest stays');
  assert.ok(!kept.includes('correction:call-000010000'), 'the oldest goes');
});

test('a link the user removed stays removed when Voice sends the start again', () => {
  const s = store();
  s.apply(started());
  assert.equal(s.meeting(M).meeting.eventId, 'acc:cal:evt');
  s.setEvent(M, null);
  s.apply(started());
  assert.equal(s.meeting(M).meeting.eventId, null);
  assert.equal(s.dataDoc(M).fields.event.v, null);
  s.close();
});

// A profile as an older Rukoo left it: no stamps, no data flag, and its cursor at lastSeq.
function legacy(dir, lastSeq) {
  const indexFile = path.join(dir, 'voice.json');
  const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  delete index.data;
  delete index.unsent;
  delete index.catchUp;
  index.lastSeq = lastSeq;
  fs.writeFileSync(indexFile, JSON.stringify(index));
  const file = path.join(dir, 'meetings', `${M}.json`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.stamps = {};
  raw.dataRev = 0;
  raw.dataSent = 0;
  fs.writeFileSync(file, JSON.stringify(raw));
}

test('a catch-up that could not save a meeting runs again at the next start', () => {
  const dir = tempDir('rukoo-data-upgrade-retry-');
  const s = store(dir);
  s.apply(started());
  s.setTitle(M, 'Old title');
  s.close();
  legacy(dir, 40);
  // The meeting file can't be written for a moment: a folder holds the name it is written under first.
  const blocker = path.join(dir, 'meetings', `${M}.json.tmp`);
  fs.mkdirSync(blocker);
  const first = store(dir);
  assert.equal(first.index.data, 0, 'not caught up while a meeting is missing its stamps on disk');
  first.close();
  fs.rmSync(blocker, { recursive: true });
  const again = store(dir);
  assert.equal(again.index.data, 1);
  assert.equal(again.dataDoc(M).fields.title.v, 'Old title');
  assert.equal(again.index.catchUp, 40, 'the old cursor stays what it was');
  again.close();
});

test("the catch-up's replay applies only meeting.data up to the old cursor", () => {
  const dir = tempDir('rukoo-data-upgrade-replay-');
  const s = store(dir);
  const begin = started();
  s.apply(begin);
  const first = passage('call', 1000, 'First words');
  s.apply(first);
  s.correct(M, 'call-000001000', 'First words, corrected');
  s.close();
  legacy(dir, first.seq);
  const again = store(dir);
  // Voice replays from its oldest event: a removal Rukoo applied long ago doesn't undo what came after it.
  assert.equal(again.apply({ ...ev('passage.removed', M, { id: 'call-000001000' }), seq: 1 }), null);
  assert.equal(again.meeting(M).passages[0].text, 'First words, corrected');
  // meeting.data it skipped then applies now.
  const other = { v: 1, device: 'b'.repeat(32), name: 'Desktop', fields: { title: { v: 'From the desktop', at: 1793000900000, by: 'b'.repeat(32) } } };
  assert.deepEqual(again.apply({ ...ev('meeting.data', M, { writer: 'a'.repeat(32), data: other }), seq: 2 }), { meeting: M, kind: 'data' });
  assert.equal(again.meeting(M).meeting.title, 'From the desktop');
  // Past the old cursor, everything applies again.
  again.apply({ ...passage('call', 3000, 'New words'), seq: first.seq + 1 });
  assert.equal(again.meeting(M).passages.length, 2);
  // The cutoff goes only once the cursor on disk is past it.
  assert.equal(again.index.catchUp, first.seq);
  again.flush();
  assert.equal(again.index.catchUp, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8')).catchUp, 0);
  again.close();
});

test('a catch-up stopped after a meeting got its stamps still sends that meeting, under the same device', () => {
  const dir = tempDir('rukoo-data-upgrade-stop-');
  const s = store(dir);
  s.apply(started());
  s.setTitle(M, 'Old title');
  s.close();
  legacy(dir, 30);
  // The first start wrote voice.json, then stopped before it noted the catch-up done.
  const first = store(dir);
  const device = first.index.device;
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8'));
  assert.equal(index.device, device);
  assert.deepEqual(Object.keys(index.unsent), [M]);
  first.closed = true;
  fs.writeFileSync(path.join(dir, 'voice.json'), JSON.stringify({ ...index, data: 0 }));
  const again = store(dir);
  assert.equal(again.dataDoc(M).fields.title.by, device);
  assert.deepEqual(again.unsentData().map((u) => u.id), [M]);
  again.close();
});

test('a synced correction made before the split keeps a passage that overlapped it, also after an edit there', () => {
  const { a, b } = twoComputers();
  for (const s of [a, b]) {
    s.apply(ev('speaker', M, { id: 'mic', track: 'mic', label: 'You' }));
    s.apply(passage('mic', 5000, 'I can do that. Thanks, Pieter.', 1, { end: 9000 }));
    s.apply(passage('mic', 7000, 'Right.', 1, { end: 7600 }));
  }
  a.correct(M, 'mic-000005000', 'I can do that. Thanks, Pieter!');
  // Sent before either computer split the microphone.
  assert.deepEqual(a.dataDoc(M).fields['correction:mic-000005000'].v.keep, ['mic-000007000']);
  b.applyData(M, a.dataDoc(M));
  for (const s of [a, b]) {
    s.apply(ev('speaker', M, { id: 'mic-2', track: 'mic', label: 'Microphone 2' }));
    s.apply(ev('passage', M, { id: 'mic-000005000', track: 'mic', speaker: 'mic-2', start: 5000, end: 6500, text: 'I can do that.', revision: 2, dictation: false, language: 'en' }));
    s.apply(ev('passage', M, { id: 'mic-000006500', track: 'mic', speaker: 'mic', start: 6500, end: 9000, text: 'Thanks, Pieter.', revision: 1, dictation: false, language: 'en' }));
  }
  const mic = (s) => s.meeting(M).passages.filter((p) => p.track === 'mic').map((p) => p.id);
  assert.deepEqual(mic(b), ['mic-000000000', 'mic-000005000', 'mic-000007000']);
  assert.deepEqual(mic(b), mic(a));
  // Editing the correction on the computer that got it keeps what it covered.
  b.correct(M, 'mic-000005000', 'I can do that. Thanks a lot, Pieter!');
  assert.deepEqual(mic(b), ['mic-000000000', 'mic-000005000', 'mic-000007000']);
});

test('a draft first seen as losing notes goes when the computer that wrote it picks', () => {
  const { a, b, clock } = twoComputers();
  a.saveNotes(M, 'Laptop', 0);
  clock.b += 5000;
  b.saveNotes(M, 'Desktop', 0);
  // The desktop hears of the laptop's notes first: older, so they wait in its bar.
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).notesOther.text, 'Laptop');
  // The laptop takes the desktop's and offers its own as a draft; then it dismisses its own.
  a.applyData(M, b.dataDoc(M));
  b.applyData(M, a.dataDoc(M));
  a.resolveNotes(M, 'dismiss');
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).notesOther, null);
});

test('a link removed before the upgrade goes to the other computers as removed', () => {
  const dir = tempDir('rukoo-data-upgrade-unlink-');
  const s = store(dir);
  s.apply(started());
  s.setEvent(M, null);
  s.close();
  legacy(dir, 10);
  const again = store(dir);
  assert.equal(again.dataDoc(M).fields.event.v, null);
  again.apply(started());
  assert.equal(again.meeting(M).meeting.eventId, null);
  again.close();
});

test('a correction from another computer keeps a passage that overlapped it from the start, and its span when it comes first', () => {
  const { a, b } = twoComputers();
  for (const s of [a, b]) {
    s.apply(ev('speaker', M, { id: 'mic', track: 'mic', label: 'You' }));
    s.apply(passage('mic', 5000, 'I can do that. Thanks, Pieter.', 1, { end: 9000 }));
    s.apply(passage('mic', 7000, 'Right.', 1, { end: 7600 }));
  }
  a.correct(M, 'mic-000005000', 'I can do that. Thanks, Pieter!');
  for (const s of [a, b]) {
    s.apply(ev('speaker', M, { id: 'mic-2', track: 'mic', label: 'Microphone 2' }));
    s.apply(ev('passage', M, { id: 'mic-000005000', track: 'mic', speaker: 'mic-2', start: 5000, end: 6500, text: 'I can do that.', revision: 2, dictation: false, language: 'en' }));
    s.apply(ev('passage', M, { id: 'mic-000006500', track: 'mic', speaker: 'mic', start: 6500, end: 9000, text: 'Thanks, Pieter.', revision: 1, dictation: false, language: 'en' }));
  }
  assert.deepEqual(a.dataDoc(M).fields['correction:mic-000005000'].v, { text: 'I can do that. Thanks, Pieter!', end: 9000, keep: ['mic-000007000'] });
  b.applyData(M, a.dataDoc(M));
  const mic = (s) => s.meeting(M).passages.filter((p) => p.track === 'mic').map((p) => p.id);
  assert.deepEqual(mic(b), mic(a));
  assert.deepEqual(mic(b), ['mic-000000000', 'mic-000005000', 'mic-000007000']);

  // A computer that gets the correction before the passage itself still hides the pieces once they come.
  const c = store(tempDir('rukoo-data-c-'), { deviceName: 'Tablet' });
  c.apply(started());
  c.apply(ev('speaker', M, { id: 'mic', track: 'mic', label: 'You' }));
  c.applyData(M, a.dataDoc(M));
  c.apply(ev('passage', M, { id: 'mic-000005000', track: 'mic', speaker: 'mic-2', start: 5000, end: 6500, text: 'I can do that.', revision: 2, dictation: false, language: 'en' }));
  c.apply(ev('passage', M, { id: 'mic-000006500', track: 'mic', speaker: 'mic', start: 6500, end: 9000, text: 'Thanks, Pieter.', revision: 1, dictation: false, language: 'en' }));
  c.apply(passage('mic', 7000, 'Right.', 1, { end: 7600 }));
  assert.deepEqual(mic(c), ['mic-000005000', 'mic-000007000']);
  c.close();
});

test("a computer's later notes follow its earlier ones, and keep another computer's draft where it was", () => {
  const { a, b, clock } = twoComputers();
  b.saveNotes(M, 'Desktop draft', 0);
  clock.a += 5000;
  a.saveNotes(M, 'Laptop first', 0);
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).notesOther.text, 'Desktop draft');
  // The laptop goes on writing: on the desktop that is one version after another, not a conflict.
  clock.a += 5000;
  a.saveNotes(M, 'Laptop second', a.meeting(M).notes.rev);
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).notes.text, 'Laptop second');
  assert.equal(b.meeting(M).notesOther.text, 'Desktop draft');
  assert.equal(b.dataDoc(M).draft.v, 'Desktop draft');
  // Only the laptop writing: no conflict at all.
  const { a: x, b: y, clock: c } = twoComputers();
  x.saveNotes(M, 'One', 0);
  y.applyData(M, x.dataDoc(M));
  c.a += 1000;
  x.saveNotes(M, 'Two', x.meeting(M).notes.rev);
  y.applyData(M, x.dataDoc(M));
  assert.equal(y.meeting(M).notes.text, 'Two');
  assert.equal(y.meeting(M).notesOther, null);
});

test('two changes in one millisecond, or after the clock went back, still reach the other computer', () => {
  const { a, b, clock } = twoComputers();
  a.setTitle(M, 'First');
  b.applyData(M, a.dataDoc(M));
  a.setTitle(M, 'Second');
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).meeting.title, 'Second');
  clock.a -= 60000;
  a.setTitle(M, 'After the clock went back');
  b.applyData(M, a.dataDoc(M));
  assert.equal(b.meeting(M).meeting.title, 'After the clock went back');
});

// ---------- labelling the voices after a meeting (speakers.diarize) ----------

test('a voice a new labelling no longer has goes with its name; the other voices, their names and corrections stay', () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  for (const event of script()) s.apply(event);
  s.apply(ev('meeting.state', M, { state: 'done', at: 3605120, endedAt: 1793003605120 }));
  for (const n of [2, 3]) s.apply(ev('speaker', M, { id: `call-${n}`, track: 'call', label: `Speaker ${n}` }));
  s.setName(M, 'call-1', { name: 'Anna', address: 'anna@example.com' });
  s.setName(M, 'call-3', { name: 'Sanne', address: 'sanne@example.com' });
  s.correct(M, 'call-000065320', "Let's move the launch to Friday morning.");
  s.saveNotes(M, 'Launch moves.', 0);
  // Voice labels the call again: Sanne's stretch turns out to be Anna's, so call-3 goes.
  s.apply(passage('call', 90000, 'Shipping Friday then.', 1, { speaker: 'call-3' }));
  s.apply(passage('call', 90000, 'Shipping Friday then.', 2, { speaker: 'call-1' }));
  const rev = s.meeting(M).rev;
  assert.deepEqual(s.apply(ev('speaker.removed', M, { id: 'call-3' })), { meeting: M, kind: 'speaker', id: 'call-3' });
  const m = s.meeting(M);
  assert.ok(m.rev > rev, 'the renderer hears of it');
  assert.deepEqual(m.speakers.map((x) => [x.id, x.name]), [['mic', null], ['call-1', 'Anna'], ['call-2', null]]);
  assert.equal(s.data(M).names['call-3'], undefined, "the removed voice's name goes too");
  assert.equal(m.passages.find((p) => p.id === 'call-000065320').text, "Let's move the launch to Friday morning.", 'the correction stays');
  assert.equal(m.passages.find((p) => p.id === 'call-000090000').speaker, 'call-1');
  assert.equal(m.notes.text, 'Launch moves.');
  // Applying it again, for a voice Rukoo never had, or for a meeting it doesn't have, changes nothing.
  assert.equal(s.apply(ev('speaker.removed', M, { id: 'call-3' })), null);
  assert.equal(s.apply(ev('speaker.removed', M, { id: 'call-9' })), null);
  assert.equal(s.apply(ev('speaker.removed', OTHER, { id: 'call-1' })), null);
  s.close();
  const again = store(dir);
  assert.deepEqual(again.meeting(M).speakers.map((x) => x.id), ['mic', 'call-1', 'call-2'], 'kept across a restart');
  assert.equal(again.meeting(M).speakers.find((x) => x.id === 'call-1').name, 'Anna');
  again.close();
});

test('a voice at the microphone the user said was them gives "you" back to mic when a new split removes it', () => {
  const s = store();
  for (const event of script()) s.apply(event);
  s.apply(ev('speaker', M, { id: 'mic-2', track: 'mic', label: 'Microphone 2' }));
  assert.equal(s.setYou(M, 'mic-2'), true);
  assert.equal(s.meeting(M).mic.you, 'mic-2');
  s.apply(ev('speaker.removed', M, { id: 'mic-2' }));
  assert.equal(s.meeting(M).mic.you, 'mic');
  assert.equal(s.meeting(M).speakers.find((x) => x.id === 'mic').you, true);
});

test("Voice's speaker labelling is kept with the status; an older Voice's status, or one that doesn't pass the checks, reads as none", () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  const pyannote = { provider: 'pyannoteai', model: 'precision-3', ready: true };
  assert.equal(s.status().diarization, null);
  assert.equal(s.setStatus({ recording: null, dictating: false, diarization: pyannote }), true);
  assert.deepEqual(s.status().diarization, pyannote);
  assert.equal(s.setStatus({ recording: null, dictating: false, diarization: { ...pyannote } }), false, 'the same labelling is no change');
  assert.equal(s.setStatus({ recording: null, dictating: false, diarization: { ...pyannote, ready: false } }), true, 'whether it is ready is a change');
  // What status() gives can't change the store.
  s.status().diarization.model = 'changed';
  assert.equal(s.status().diarization.model, 'precision-3');
  // A recording keeps the labelling, as it keeps the screen default.
  s.setStatus({ recording: null, dictating: false, diarization: pyannote });
  s.apply(started());
  s.apply(ev('meeting.state', M, { state: 'recording', at: 0 }));
  assert.deepEqual(s.status(), { recording: M, dictating: false, screenDefault: null, diarization: pyannote });
  s.close();
  assert.deepEqual(store(dir).status().diarization, pyannote, 'saved in voice.json');

  const odd = store();
  const bad = [{ provider: '', model: 'm', ready: true }, { provider: 'p'.repeat(65), model: '', ready: true }, { provider: 'nemotron', model: 'm'.repeat(129), ready: true }, { provider: 'nemotron', model: 'x', ready: 'yes' }, { provider: 'nemotron', ready: true }, 'nemotron', ['nemotron']];
  for (const diarization of bad) {
    odd.setStatus({ recording: null, dictating: false, diarization: pyannote });
    odd.setStatus({ recording: null, dictating: false, diarization });
    assert.equal(odd.status().diarization, null, JSON.stringify(diarization));
  }
  // Limits count characters: 64 emoji fit a provider, and an empty model is allowed.
  odd.setStatus({ recording: null, dictating: false, diarization: { provider: '😀'.repeat(64), model: '', ready: false } });
  assert.equal(odd.status().diarization.provider, '😀'.repeat(64));
  // An older Voice says nothing about it: its welcome and status leave it out.
  odd.welcome({ type: 'welcome', protocol: 2, voiceVersion: '0.1.0', instance: 'Vb3kQ9m2X7pL1sR4tY8wZQ', head: 1, oldest: 1, replay: 'full', status: { recording: null, dictating: false } });
  assert.equal(odd.status().diarization, null);
  odd.welcome({ type: 'welcome', protocol: 2, voiceVersion: '0.2.0', instance: 'Vb3kQ9m2X7pL1sR4tY8wZQ', head: 1, oldest: 1, replay: 'full', status: { recording: null, dictating: false, diarization: { provider: 'nemotron', model: 'nemotron-3-diarization', ready: true } } });
  assert.equal(odd.status().diarization.provider, 'nemotron');
});

test('what Voice found when it labelled the call after the meeting is kept with the meeting; a meeting file from before has none', () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  for (const event of script()) s.apply(event);
  assert.deepEqual(s.meeting(M).call, { voices: null, engine: null, model: null });
  const rev = s.meeting(M).rev;
  assert.equal(s.setCallDiarized(M, { voices: 3, engine: 'pyannoteai', model: 'precision-3' }), true);
  assert.deepEqual(s.meeting(M).call, { voices: 3, engine: 'pyannoteai', model: 'precision-3' });
  assert.ok(s.meeting(M).rev > rev);
  assert.equal(s.setCallDiarized(M, { voices: 3, engine: 'pyannoteai', model: 'precision-3' }), false, 'the same answer again');
  // A run with another model replaces it; one without names keeps none.
  assert.equal(s.setCallDiarized(M, { voices: 2 }), true);
  assert.deepEqual(s.meeting(M).call, { voices: 2, engine: null, model: null });
  for (const voices of [0, -1, 1.5, '2', null]) assert.equal(s.setCallDiarized(M, { voices }), false, String(voices));
  assert.equal(s.setCallDiarized(OTHER, { voices: 2 }), false, 'a meeting Rukoo does not have');
  s.setCallDiarized(M, { voices: 2, engine: 'nemotron', model: 'nemotron-3-diarization' });
  s.close();
  const again = store(dir);
  assert.deepEqual(again.meeting(M).call, { voices: 2, engine: 'nemotron', model: 'nemotron-3-diarization' }, 'kept across a restart');
  again.close();
  // A meeting file written before Rukoo kept this, or with a damaged call, reads as never labelled.
  const file = path.join(dir, 'meetings', `${M}.json`);
  for (const call of [undefined, null, { voices: 0 }, { voices: 'x', engine: 5 }]) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (call === undefined) delete raw.call;
    else raw.call = call;
    fs.writeFileSync(file, JSON.stringify(raw));
    const old = store(dir);
    assert.deepEqual(old.meeting(M).call, { voices: null, engine: null, model: null }, JSON.stringify(call));
    old.close();
  }
});

test("each track keeps the generation of its last labelling, apart from the view, so a rerun that changed no voice still counts as new", () => {
  const dir = tempDir('rukoo-voice-store-');
  const s = store(dir);
  for (const event of script()) s.apply(event);
  const none = { voices: null, engine: null, model: null, generation: null };
  assert.deepEqual(s.labelling(M, 'call'), none);
  assert.deepEqual(s.labelling(M, 'mic'), none);
  assert.equal(s.labelling(OTHER, 'call'), null, 'a meeting Rukoo does not have');

  assert.equal(s.setCallDiarized(M, { voices: 2, engine: 'pyannote', model: 'precision-3', generation: 1 }), true);
  // The same voices from a rerun: only the generation moved, and that is a change.
  assert.equal(s.setCallDiarized(M, { voices: 2, engine: 'pyannote', model: 'precision-3', generation: 2 }), true);
  assert.equal(s.setCallDiarized(M, { voices: 2, engine: 'pyannote', model: 'precision-3', generation: 2 }), false, 'the same answer again');
  assert.deepEqual(s.labelling(M, 'call'), { voices: 2, engine: 'pyannote', model: 'precision-3', generation: 2 });
  assert.deepEqual(s.meeting(M).call, { voices: 2, engine: 'pyannote', model: 'precision-3' }, 'the view leaves the generation out');

  assert.equal(s.setSplit(M, 2, { engine: 'nemotron', generation: 1 }), true);
  assert.equal(s.setSplit(M, 2, { engine: 'nemotron', generation: 2 }), true);
  assert.equal(s.setSplit(M, 2, { engine: 'nemotron', generation: 2 }), false);
  assert.deepEqual(s.labelling(M, 'mic'), { voices: 2, engine: 'nemotron', model: null, generation: 2 });
  assert.deepEqual(s.meeting(M).mic, { you: 'mic', joined: false, split: false, voices: 2 });
  // A Voice that names no generation, or one that isn't a count from 1, leaves it unknown.
  for (const generation of [null, 0, -1, 1.5, '3']) {
    s.setCallDiarized(M, { voices: 3, generation });
    assert.equal(s.labelling(M, 'call').generation, null, JSON.stringify(generation));
  }
  s.setCallDiarized(M, { voices: 3, engine: 'pyannote', generation: 4 });
  s.close();
  const again = store(dir);
  assert.equal(again.labelling(M, 'call').generation, 4, 'kept across a restart');
  assert.equal(again.labelling(M, 'mic').generation, 2);
  again.close();
});

test("the track a speaker or passage event changes is known before it applies, also for a removal that names only the id", () => {
  const s = store();
  for (const event of script()) s.apply(event);
  const at = (event, data) => s.eventTrack(ev(event, M, data));
  assert.equal(at('speaker', { id: 'call-2', track: 'call', label: 'Speaker 2' }), 'call');
  assert.equal(at('passage', { id: 'mic-000001000', track: 'mic' }), 'mic');
  assert.equal(at('speaker.removed', { id: 'call-1' }), 'call');
  assert.equal(at('speaker.removed', { id: 'mic' }), 'mic');
  assert.equal(at('passage.removed', { id: 'call-000065320' }), 'call');
  assert.equal(at('speaker.removed', { id: 'call-9' }), null, 'a voice Rukoo does not have');
  assert.equal(at('passage.removed', { id: 'mic-000070000' }), null, 'a passage already gone');
  assert.equal(at('mark', { id: 'k-3' }), null);
  assert.equal(s.eventTrack(ev('speaker.removed', OTHER, { id: 'call-1' })), null, 'a meeting Rukoo does not have');
});

test('store-writer serializes overlapping batches so the newest snapshot stays on disk', async () => {
  const { submit } = require('../src/main/voice/store-writer');
  const dir = tempDir('rukoo-store-writer-serial-');
  const target = path.join(dir, 'index.json');
  const filler = path.join(dir, 'filler.json');
  const big = 'x'.repeat(256 * 1024);
  for (let round = 0; round < 5; round++) {
    const order = [];
    const first = new Promise((resolve, reject) => {
      submit(
        [
          { file: filler, data: { round, pad: big } },
          { file: target, data: { round, version: 'older' } }
        ],
        (err) => (err ? reject(new Error(err)) : (order.push('first'), resolve()))
      );
    });
    const second = new Promise((resolve, reject) => {
      submit(
        [{ file: target, data: { round, version: 'newer' } }],
        (err) => (err ? reject(new Error(err)) : (order.push('second'), resolve()))
      );
    });
    await Promise.all([first, second]);
    assert.deepEqual(order, ['first', 'second']);
    assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), { round, version: 'newer' });
  }
});
