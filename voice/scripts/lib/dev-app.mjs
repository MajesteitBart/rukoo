// The parts of voice/scripts/dev-app-macos.mjs that run commands, build `open`'s arguments, find and stop processes by pid
// and fingerprint the icon, kept apart so a test can run them on processes it started itself.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { alive, sleep } from './acceptance.mjs';
import { sha256File } from './nemo-runtime.mjs';
export { alive };
export function runOrFail(file, args, what) {
  const out = spawnSync(file, args, { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(`${what}: ${(out.stderr || '').trim() || `exit ${out.status}`}`);
  return out;
}
// An app started with `open` doesn't inherit the shell's environment, so its variables go in as `--env`.
export function openArgs({ bundle, data, bridge, forward = [], dumpEmptyDictation }) {
  const args = ['-n', '--env', `RUKOO_VOICE_DATA_DIR=${data}`, '--env', `RUKOO_VOICE_BRIDGE=${bridge}`];
  if (dumpEmptyDictation !== undefined) args.push('--env', `RUKOO_VOICE_DUMP_EMPTY_DICTATION=${dumpEmptyDictation}`);
  args.push(bundle);
  if (forward.length) args.push('--args', ...forward);
  return args;
}
// `ps` on macOS reports the full executable path in comm, so a match never matches a process name or another Voice.
export function processTable() {
  return runOrFail('ps', ['-ww', '-axo', 'pid=,ppid=,comm='], 'ps failed').stdout
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/.exec(line))
    .filter(Boolean)
    .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), exe: path.resolve(match[3]) }))
    .filter((row) => row.pid !== process.pid);
}
export function runningFrom(table, exes) {
  const wanted = new Set(exes.map((exe) => path.resolve(exe)));
  return table.filter((row) => wanted.has(row.exe)).map((row) => row.pid);
}
// One copy of the app: its pid while it still runs `exe`, and its children that run one of `workers`.
export function copyOf(table, app, exe, workers) {
  const own = table.find((row) => row.pid === app);
  if (!own || own.exe !== path.resolve(exe)) return [];
  return [app, ...runningFrom(table.filter((row) => row.ppid === app), workers)];
}
function signal(pid, name) {
  try {
    process.kill(pid, name);
  } catch (_) { /* already gone */ }
}
export async function terminate(pids, { graceMs = 5000, log = console.log } = {}) {
  for (const pid of pids) signal(pid, 'SIGTERM');
  const end = Date.now() + graceMs;
  let left = pids.filter(alive);
  while (left.length && Date.now() < end) {
    await sleep(100);
    left = left.filter(alive);
  }
  if (!left.length) return;
  log(`still running after ${graceMs / 1000} s, sending SIGKILL to ${left.join(', ')}`);
  for (const pid of left) signal(pid, 'SIGKILL');
  await sleep(500);
  left = left.filter(alive);
  if (left.length) throw new Error(`still running after SIGKILL: ${left.join(', ')}`);
}
export function iconStamp(dir, name) {
  return name ? { name, sha256: sha256File(path.join(dir, name)) } : null;
}
// Why the icon makes a rebuild, or null. A stamp from before the hash kept the name alone, which counts as a change.
export function iconChange(stamped, want) {
  const name = (icon) => (typeof icon === 'string' ? icon : icon?.name ?? null);
  if (!want) return stamped ? 'the icon went away' : null;
  if (name(stamped) !== want.name) return `the icon is now ${want.name}`;
  if (typeof stamped === 'string' || stamped.sha256 !== want.sha256) return `${want.name} changed`;
  return null;
}
