'use strict';

// Rukoo Voice's pages reach the Rust app only through the commands voice/ui/API.md lists, and the mocks in
// voice/ui/mock/ answer the same commands for design work and dev/check.js. These checks keep the three in step: a
// command a page sends is documented and mocked, and a documented command is one a page sends.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ui = path.join(__dirname, '..', 'voice', 'ui');
const read = (file) => fs.readFileSync(path.join(ui, file), 'utf8');
const api = read('API.md');

// The commands a page sends with invoke('<name>', …).
const sent = (file) => new Set([...read(file).matchAll(/\binvoke\(\s*'([a-z_]+)'/g)].map((match) => match[1]));
// The commands a mock answers: the keys of its `commands` object, `name: (…) =>` or `name: async (…) =>`.
const mocked = (file) => new Set([...read(file).matchAll(/^\s{4}([a-z_]+):\s*(?:async\s*)?(?:\([^)]*\)|[a-z_]+)\s*=>/gm)].map((match) => match[1]));
const documented = new Set([...api.matchAll(/^### Command `([a-z_]+)`/gm)].map((match) => match[1]));

const PAGES = [
  ['pill.js', 'mock/pill.js'],
  ['settings.js', 'mock/settings.js']
];

test('every command a page sends is in API.md and answered by its mock', () => {
  for (const [page, mock] of PAGES) {
    const commands = sent(page);
    assert.ok(commands.size >= 3, `found too few commands in ${page}; did the scan break?`);
    const answered = mocked(mock);
    for (const command of commands) {
      assert.ok(documented.has(command), `${page} sends ${command}, which API.md doesn't list`);
      assert.ok(answered.has(command), `${page} sends ${command}, which ${mock} doesn't answer`);
    }
  }
});

test('every command API.md lists is one a page sends', () => {
  const all = new Set(PAGES.flatMap(([page]) => [...sent(page)]));
  for (const command of documented) assert.ok(all.has(command), `API.md lists ${command}, which no page sends`);
});

test('speaker diarization settings are documented where the page reads them', () => {
  const settings = read('settings.js');
  for (const field of ['diarizationProvider', 'diarizationEndpoint', 'diarizationModel', 'diarizationKeySaved', 'diarizationConsent']) {
    assert.ok(settings.includes(field), `settings.js no longer reads config.meetings.${field}`);
    assert.ok(api.includes(`\`${field}\``), `API.md doesn't describe config.meetings.${field}`);
  }
  for (const field of ['builtIn', 'postMeetingEngine', 'postMeetingReady', 'postMeetingReason', 'batchConsent']) {
    assert.ok(api.includes(`| \`${field}\` |`), `API.md's SpeakersState table lacks ${field}`);
  }
  assert.match(api, /\| `target` \| `transcription`, `rewriting`, `meetings` or `diarization` \|/);
  assert.match(api, /`settings_remove_key`[\s\S]*the pyannoteAI key for `diarization`/);
  // The key never goes through settings_set: the page has no data-field the generic save path would send for it.
  assert.doesNotMatch(settings, /settings_set[^\n]*diarization/);
});
