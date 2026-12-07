#!/usr/bin/env node
// Makes the tests that skip themselves visible in a CI job: `log_skip` appends `<crate> <test>: <reason>` to RUKOO_VOICE_SKIP_LOG.
//   node voice/scripts/skip-log.mjs init|report   init names an empty file in GITHUB_ENV; report prints one ::warning:: per line and a count
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const NAME = 'RUKOO_VOICE_SKIP_LOG';
const escape = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
function init(env) {
  const file = join(env.RUNNER_TEMP || tmpdir(), 'voice-skips.log');
  rmSync(file, { force: true });
  console.log(`${NAME}=${file}`);
  if (env.GITHUB_ENV) appendFileSync(env.GITHUB_ENV, `${NAME}=${file}\n`);
}
function report(env) {
  const file = env[NAME];
  if (!file) return ['no skip log is set (RUKOO_VOICE_SKIP_LOG), so skipped tests are not counted'];
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '') : [];
  const count = lines.length === 0 ? 'No test skipped itself.' : `${lines.length} test${lines.length === 1 ? '' : 's'} skipped themselves and libtest reports them as passed.`;
  return [...lines.map((line) => `::warning title=Test skipped::${escape(line)}`), count];
}
const command = process.argv[2];
if (command === 'init') init(process.env);
else if (command === 'report') for (const line of report(process.env)) console.log(line);
else {
  console.error('usage: skip-log.mjs init|report');
  process.exit(2);
}
