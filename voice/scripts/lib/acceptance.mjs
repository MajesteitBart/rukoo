// Process, report, Voice data folder and bucket helpers shared by the Voice acceptance runs (live-meeting.mjs, bucket-check.mjs).
import { spawnSync } from 'node:child_process'; import crypto from 'node:crypto'; import fs from 'node:fs';
import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { setTimeout as sleep } from 'node:timers/promises';
export { sleep }; const HERE = path.dirname(fileURLToPath(import.meta.url));
export async function until(what, fn, ms = 60000, every = 250) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn(); if (value) return value;
    if (Date.now() > end) throw new Error(`timed out after ${ms / 1000} s waiting for ${what}`);
    await sleep(every);
  }
}
export function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}
export function killPid(pid) { try { process.kill(pid, 'SIGKILL'); return true; } catch (_) { return false; } }
export async function readDb(file, query, ...params) {
  const { DatabaseSync } = await import('node:sqlite'); const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(query).all(...params); } finally { db.close(); }
}
export function sapiSpeech(file, { parts, lead = 0 }) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'speak.ps1'), '-Out', file, '-Parts', parts.join('|'), '-Lead', String(lead)];
  const out = spawnSync('powershell.exe', args, { encoding: 'utf8', windowsHide: true });
  if (out.status !== 0 || !fs.existsSync(file)) throw new Error(`SAPI failed: ${out.stderr}`);
  return fs.statSync(file).size;
}
export function devHook(name, directory, redact = String) {
  let nextId = 0;
  return async (cmd, args = {}, ms = 60000) => {
    const dir = directory(); const id = ++nextId; fs.mkdirSync(dir, { recursive: true });
    const staging = path.join(dir, `request-${id}.tmp`); fs.writeFileSync(staging, JSON.stringify({ id, cmd, ...args })); fs.renameSync(staging, path.join(dir, 'request.json'));
    const reply = path.join(dir, `reply-${id}.json`); await until(`${name}'s answer to ${cmd}`, () => fs.existsSync(reply), ms, 100);
    const answer = JSON.parse(fs.readFileSync(reply, 'utf8'));
    // A reply can hold a recovery code: removed as soon as it is read.
    fs.rmSync(reply, { force: true }); if (!answer.ok) throw new Error(`${cmd}: ${redact(answer.error)}`);
    return answer.result;
  };
}
export function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return null; } }
// A live recorder can leave a partial last line; the next poll sees it whole.
export function readJournal(file) {
  let contents; try { contents = fs.readFileSync(file, 'utf8'); } catch { return []; } const entries = [];
  for (const line of contents.split('\n')) {
    if (!line) continue;
    try { const entry = JSON.parse(line); if (entry) entries.push(entry); } catch { /* partial line */ }
  }
  return entries;
}
export function walkFiles(dir, fn) {
  for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, fn);
    else fn(full);
  }
}
// Which files under dir hold a needle, by file and needle number. Unreadable files fail the scan unless `locked` collects them.
export function secretHolders(root, dir, needles, locked) {
  const found = [];
  const look = (full) => {
    let bytes;
    try { bytes = fs.readFileSync(full); } catch (err) {
      if (locked && (err.code === 'EBUSY' || err.code === 'EPERM')) return locked.push(path.relative(root, full));
      throw err;
    }
    needles.forEach((n, i) => { if (n && bytes.includes(Buffer.from(n, 'utf8'))) found.push(`${path.relative(root, full)} holds needle ${i + 1}`); });
  };
  if (fs.existsSync(dir) && fs.statSync(dir).isFile()) look(dir);
  else walkFiles(dir, look);
  return found;
}
export const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
export function sameFile(a, b) { try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch (_) { return false; } }
export function reporter(report, redact = null) {
  const r = { failed: 0, skipped: 0 };
  r.check = (name, ok, detail = null) => {
    const shown = redact && detail !== null ? JSON.parse(redact(JSON.stringify(detail))) : detail; report.checks.push({ name, ok: Boolean(ok), detail: shown });
    if (!ok) r.failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${shown ? `: ${typeof shown === 'string' ? shown : JSON.stringify(shown)}` : ''}`); return ok;
  };
  r.skip = (name, reason) => { report.checks.push({ name, skipped: true, reason }); r.skipped += 1; console.log(`skip ${name}: ${reason}`); return false; };
  r.note = (text) => { const shown = redact ? redact(text) : text; report.notes.push(shown); console.log(`     ${shown}`); }; return r;
}
const STATES = "SELECT data FROM events WHERE event = 'meeting.state' AND meeting = ? ORDER BY seq";
export function voiceFiles(data) {
  const dir = (id, ...rest) => path.join(data(), 'meetings', id, ...rest);
  return {
    dir, recorderOf: (id) => readJson(dir(id, 'recorder.json')), screenOf: (id) => readJson(dir(id, 'screen', 'screen.json')),
    timeline: (id) => readJournal(dir(id, 'timeline.jsonl')), journal: (id) => readJournal(dir(id, 'screen', 'journal.jsonl')),
    states: async (id) => (await readDb(path.join(data(), 'bridge.db'), STATES, id)).map((row) => JSON.parse(row.data).state),
    queueRows: (id) => readDb(path.join(data(), 'sync', 'queue.db'), 'SELECT path, kind, size, object, state FROM files WHERE meeting = ? ORDER BY id', id),
    syncConfig: () => { const cfg = JSON.parse(fs.readFileSync(path.join(data(), 'config.json'), 'utf8')); return cfg.extra?.storage_sync || cfg.storage_sync || {}; }
  };
}
export async function stopLeftovers(data, stop, note) {
  const meetings = path.join(data, 'meetings');
  for (const id of fs.existsSync(meetings) ? fs.readdirSync(meetings) : []) {
    const dir = path.join(meetings, id);
    for (const [what, info] of [['recorder', readJson(path.join(dir, 'recorder.json'))], ['screen process', readJson(path.join(dir, 'screen', 'screen.json'))]]) {
      if (info && alive(info.pid)) {
        await stop(info.pid); note(`stopped a ${what} that was still running: ${info.pid}`);
      }
    }
  }
}
export const answering = (hook, pid, what, ms) => until(what, async () => { try { return (await hook('status', {}, 5000)).pid === pid; } catch (_) { return false; } }, ms, 1000);
export const storageHooks = (hook) => ({
  syncHook: (action, more = {}, ms) => hook('sync', { action, ...more }, ms), setting: (key, value) => hook('settings', { key, value }),
  syncStatus: () => hook('sync', { action: 'status' })
});
export async function connectStorage({ setting, syncHook }, fields, secret, testMs) {
  for (const [key, value] of Object.entries(fields)) await setting(`storage.sync.${key}`, value);
  await syncHook('secret', { secret }); const t = Date.now(); const tested = await syncHook('test', {}, testMs);
  const ms = Date.now() - t; await setting('storage.sync.enabled', true); return { tested, ms };
}
export function syncedFiles(meetingDir, rows) {
  const byKind = {};
  for (const r of rows) byKind[`${r.kind}:${r.state}`] = (byKind[`${r.kind}:${r.state}`] || 0) + 1;
  const listed = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
  const onDisk = (sub, ext) => listed(path.join(meetingDir, sub)).filter((n) => n.endsWith(ext)).map((n) => `${sub}/${n}`);
  const up = (p) => rows.some((r) => r.path === p && r.state === 'done'); const segments = [...onDisk('audio/mic', '.wav'), ...onDisk('audio/call', '.wav')];
  const screenFiles = [...onDisk('screen/frames', '.jpg'), ...onDisk('screen/video', '.mp4'), 'screen/journal.jsonl'];
  const never = rows.filter((r) => r.path.startsWith('screen/clips/') || r.path === 'screen/screen.json' || r.path.endsWith('.tmp')).map((r) => r.path);
  return { byKind, segments, notUp: segments.filter((p) => !up(p)), screenFiles, screenNotUp: screenFiles.filter((p) => !up(p)), never };
}
export function checkEncrypted(dir, forbid, redact = (text) => text) {
  const args = [path.join(HERE, '..', 'check-encrypted.mjs'), dir, '--json', ...forbid.flatMap((t) => ['--forbid', t])];
  const enc = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true }); let result;
  try { result = JSON.parse(enc.stdout); } catch (_) { result = { error: redact(enc.stderr) }; } return { status: enc.status, result };
}
