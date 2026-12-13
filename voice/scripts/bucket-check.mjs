// The by-hand check of bucket sync against a real, throwaway S3 bucket (spec-RUK-110 6.4, item 1); voice/AGENTS.md lists its steps.
//   node voice/scripts/bucket-check.mjs [--minutes=3]
// Windows, development build. Bucket from RUKOO_VOICE_SYNC_TEST_{ENDPOINT,REGION,BUCKET,ACCESS_KEY_ID,SECRET_ACCESS_KEY,SERVICE}, never printed.
import { alive, answering, checkEncrypted, connectStorage, devHook, killPid, reporter, sameFile, sapiSpeech, secretHolders } from './lib/acceptance.mjs';
import { sha, sleep, stopLeftovers, storageHooks, syncedFiles, until, voiceFiles } from './lib/acceptance.mjs'; import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process'; import crypto from 'node:crypto'; import fs from 'node:fs';
import path from 'node:path'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url); const ARGS = process.argv.slice(2);
for (const arg of ARGS) { if (!/^--minutes=\d+(\.\d+)?$/.test(arg)) { console.error(`unknown argument ${arg}`); process.exit(2); } }
const MINUTES = Number((ARGS.find((a) => a.startsWith('--minutes=')) || '--minutes=3').slice('--minutes='.length));
const ENV_KEYS = ['ENDPOINT', 'REGION', 'BUCKET', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'];
const BUCKET = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[`RUKOO_VOICE_SYNC_TEST_${k}`] || '']));
const SERVICE = process.env.RUKOO_VOICE_SYNC_TEST_SERVICE || 'upcloud'; const missing = ENV_KEYS.filter((k) => !BUCKET[k]);
if (missing.length) { console.error(`set ${missing.map((k) => `RUKOO_VOICE_SYNC_TEST_${k}`).join(', ')}`); process.exit(2); }
const PREFIX = `rukoo-voice-check-${crypto.randomBytes(6).toString('hex')}`; const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VOICE = path.join(ROOT, 'voice'); const RUN = path.join(ROOT, 'tmp', 'bucket-check', new Date().toISOString().replace(/[:.]/g, '-'));
const TARGET = process.env.CARGO_TARGET_DIR ? path.resolve(process.env.CARGO_TARGET_DIR) : path.join(VOICE, 'target');
const [EXE, BUCKET_EXE, SCREEN_EXE] = ['rukoo-voice.exe', path.join('examples', 'bucket.exe'), 'rukoo-voice-screen.exe'].map((f) => path.join(TARGET, 'debug', f));
const SYNTHETIC_SCREEN = 'synthetic:1920x1080,change-every=10000,text=Slide'; const TITLE = 'Bucket check';
const YOU = ['Good morning everyone, thanks for joining the launch review.', 'The budget for the Thursday launch is approved.', 'Please send the slides to Maria before Friday.'];
const THEM = ['Thanks, the invoice from Amsterdam arrived yesterday.', 'The deadline for the warehouse contract is next Tuesday.']; const SECRETS = { code: null };
// Every bucket detail as a message could show it, longest first: the values, and the endpoint's host on its own.
const SENSITIVE = (() => {
  const values = [BUCKET.SECRET_ACCESS_KEY, BUCKET.ACCESS_KEY_ID, BUCKET.ENDPOINT, BUCKET.BUCKET];
  try { values.push(new URL(BUCKET.ENDPOINT).host, new URL(BUCKET.ENDPOINT).hostname); } catch (_) {}
  return values.filter((v) => v && v.length >= 3).sort((a, b) => b.length - a.length);
})();
const redact = (text) => [...SENSITIVE, SECRETS.code].filter(Boolean).reduce((out, value) => out.split(value).join('<hidden>'), String(text));
const report = { started: new Date().toISOString(), service: SERVICE, minutes: MINUTES, checks: [], notes: [], measurements: {} }; const R = reporter(report, redact);
const { check, note } = R; const started = { voice: [] };
function voiceAt(name) {
  const dir = path.join(RUN, name);
  const v = { name, data: path.join(dir, 'data'), hooks: path.join(dir, 'hooks'), bridge: path.join(dir, 'bridge', 'voice-bridge.json'), child: null, runs: 0 };
  v.hook = devHook(name, () => v.hooks, redact); return Object.assign(v, storageHooks(v.hook), voiceFiles(() => v.data));
}
function startVoice(v) {
  fs.mkdirSync(path.dirname(v.bridge), { recursive: true }); const file = path.join(v.data, 'config.json');
  if (!fs.existsSync(file)) { fs.mkdirSync(v.data, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ meetings_screen: 'video' })); }
  // Voice never sees the test variables: the bucket reaches it through Settings only.
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('RUKOO_VOICE_SYNC_TEST_')) delete env[key];
  for (const key of ['ELECTRON_RUN_AS_NODE', 'RUKOO_VOICE_LOCAL_EXE', 'RUKOO_VOICE_TEST_MONITOR']) delete env[key];
  Object.assign(env, { RUKOO_VOICE_TEST_SCREEN: SYNTHETIC_SCREEN, RUKOO_VOICE_DATA_DIR: v.data, RUKOO_VOICE_BRIDGE: v.bridge });
  env.RUKOO_VOICE_TEST_SOURCES = `mic=file:${path.join(RUN, 'you.wav')},loop,call=file:${path.join(RUN, 'them.wav')},loop`; v.runs += 1;
  const log = fs.openSync(path.join(RUN, `${v.name}-${v.runs}.log`), 'a');
  v.child = spawn(EXE, ['--dev-hooks', v.hooks], { cwd: VOICE, env, stdio: ['ignore', log, log], windowsHide: true }); started.voice.push(v.child.pid);
  console.log(`started ${v.name} (run ${v.runs}), pid ${v.child.pid}`);
}
const ready = (v) => answering(v.hook, v.child.pid, `${v.name} to answer`, 90000);
const connect = (v) => connectStorage(v, { service: SERVICE, endpoint: BUCKET.ENDPOINT, region: BUCKET.REGION, bucket: BUCKET.BUCKET, prefix: PREFIX,
  accessKeyId: BUCKET.ACCESS_KEY_ID }, BUCKET.SECRET_ACCESS_KEY, 180000);
const drained = (v, what, ms = 600000) => until(`${what}: the queue to drain`, async () => {
  const s = await v.syncStatus(); if (s.state === 'failing' || s.state === 'key') throw new Error(`sync is ${s.state}: ${s.lastError ? s.lastError.code : 'no error'}`);
  return s.waiting === 0 && s.state === 'idle' && s;
}, ms, 2000);
function bucketSpawn(urlStyle, args, overrides = {}) {
  const env = { ...process.env, RUKOO_VOICE_SYNC_TEST_PREFIX: PREFIX, RUKOO_VOICE_SYNC_TEST_URL_STYLE: urlStyle };
  for (const [k, v] of Object.entries(overrides)) env[`RUKOO_VOICE_SYNC_TEST_${k}`] = v;
  return spawnSync(BUCKET_EXE, args, { env, encoding: 'utf8', windowsHide: true, timeout: 600000 });
}
function bucketRun(urlStyle, ...args) {
  const out = bucketSpawn(urlStyle, args); if (out.status !== 0) throw new Error(`bucket ${args[0]}: ${redact(out.stderr || out.error || out.status)}`);
  return JSON.parse(out.stdout);
}
function probeCode(urlStyle, overrides) {
  const out = bucketSpawn(urlStyle, ['probe'], overrides); if (out.status === 0) return 'ok';
  const m = /failed \(([a-z_]+)\)/.exec(out.stderr || ''); return m ? m[1] : `exit ${out.status}`;
}
async function bridgeTo(v) {
  const { VoiceBridge } = require(path.join(ROOT, 'src', 'main', 'voice', 'bridge.js'));
  const bridge = new VoiceBridge({ file: v.bridge, clientVersion: '0.0.0-bucket-check', backoffMs: [200], pollMs: 200, heartbeatMs: 0, commandTimeoutMs: 30000 }); bridge.start();
  await until(`the bridge to ${v.name}`, () => bridge.connected, 60000, 200); return bridge;
}
async function mediaBytes(bridge, args, ms = 300000) {
  const t = Date.now();
  const ready = await until('the media to be ready', async () => { const out = await bridge.command('media.open', args); return out.ready === true && out; }, ms, 500);
  const readyMs = Date.now() - t; const parts = [];
  for (let offset = 0; offset < ready.size; ) {
    const piece = await bridge.command('media.read', { media: ready.media, offset, length: 1 << 20 }); const bytes = Buffer.from(piece.data, 'base64');
    if (!bytes.length) throw new Error('media.read gave nothing');
    parts.push(bytes); offset += bytes.length;
  }
  return { bytes: Buffer.concat(parts), readyMs, totalMs: Date.now() - t };
}
const A = voiceAt('voice-a'); const B = voiceAt('voice-b'); let urlStyle = null;
const bridges = []; const since = (t) => `${Math.round((Date.now() - t) / 1000)} s`;
async function main() {
  if (process.platform !== 'win32') throw new Error('The check needs Windows: Voice records there only.');
  for (const exe of [EXE, BUCKET_EXE, SCREEN_EXE])
    if (!fs.existsSync(exe)) throw new Error(`${exe} is missing; build voice-app, voice-recorder, voice-local, voice-screen and voice-sync's bucket example first`);
  fs.mkdirSync(RUN, { recursive: true }); sapiSpeech(path.join(RUN, 'you.wav'), { parts: YOU }); sapiSpeech(path.join(RUN, 'them.wav'), { parts: THEM, lead: 1500 });
  startVoice(A); await ready(A); const off = await A.syncStatus();
  check('sync is off in a fresh data folder', off.state === 'off', { state: off.state });
  const { tested, ms: testMs } = await connect(A); urlStyle = A.syncConfig().urlStyle || 'path'; report.urlStyle = urlStyle;
  report.measurements.testConnectionMs = testMs; const on = await A.syncStatus();
  check('Test connection passed against the real bucket and sync is on', on.state !== 'off' && on.state !== 'paused' && on.state !== 'failing',
    { state: on.state, urlStyle, otherKeys: tested.otherKeys, testMs });
  const shown = await A.syncHook('key'); SECRETS.code = shown.code;
  check('Voice shows a recovery code for its key', typeof SECRETS.code === 'string' && SECRETS.code.startsWith('RKV1-'), { id: shown.id });
  const wrongSecret = probeCode(urlStyle, { SECRET_ACCESS_KEY: `${BUCKET.SECRET_ACCESS_KEY}x` });
  const noBucket = probeCode(urlStyle, { BUCKET: `rukoo-voice-missing-${crypto.randomBytes(6).toString('hex')}` }); report.errorCodes = { wrongSecret, noBucket };
  check('a wrong secret shows as auth and a missing bucket as bucket', wrongSecret === 'auth' && noBucket === 'bucket', { wrongSecret, noBucket });
  const multi = bucketRun(urlStyle, 'multipart'); report.measurements.multipart = multi;
  const multiOk = multi.parts === 3 && multi.listedMatch && multi.same && multi.size === 20971520
    && JSON.stringify(multi.listedSizes) === JSON.stringify([8388608, 8388608, 4194304]);
  check('a 20 MiB multipart upload goes up in three parts that ListParts lists, and reads back the same', multiOk, multi);
  const t0 = Date.now(); const id = (await A.hook('start_meeting')).meeting; report.meeting = 'started';
  const firstObjects = await until('objects in the bucket while it records', () => {
    const listed = bucketRun(urlStyle, 'list'); return listed.objects >= 3 && listed;
  }, 180000, 5000);
  const recording = A.timeline(id).every((l) => l.kind !== 'stop');
  check('audio objects reach the bucket while the meeting records', recording, { objects: firstObjects.objects, after: since(t0) });
  const liveFrames = await until('frames in the bucket while it records', async () => {
    const up = (await A.queueRows(id)).filter((r) => r.kind === 'frame' && r.state === 'done'); return up.length > 0 && up.length;
  }, 180000, 2000);
  check('screen frames reach the bucket while the meeting records', A.timeline(id).every((l) => l.kind !== 'stop'), { frames: liveFrames, after: since(t0) });
  const pending = await until('a file waiting to upload', async () => { const s = await A.syncStatus(); return s.waiting >= 1 && s; }, 120000, 250);
  const recorder = A.recorderOf(id); killPid(A.child.pid); await until('Voice to exit', () => !alive(A.child.pid), 15000);
  note(`Voice killed with ${pending.waiting} file(s) waiting to upload, state ${pending.state}`);
  await sleep(1500); check('the recorder outlives Voice', recorder && alive(recorder.pid), recorder && { pid: recorder.pid });
  startVoice(A); await ready(A);
  const reattached = await until('the reattached meeting', async () => { const s = await A.hook('status'); return s.tray.meeting === 'recording' && s; }, 60000, 500);
  check('the new Voice reattached to the running recorder', A.recorderOf(id)?.pid === recorder.pid && Boolean(reattached));
  await until('the meeting to reach its length', () => Date.now() - t0 >= MINUTES * 60000, MINUTES * 60000 + 60000, 1000);
  const videoBeforeStop = (await A.queueRows(id)).filter((r) => r.kind === 'video');
  check('no video goes up while the meeting records', videoBeforeStop.length === 0, { videoRows: videoBeforeStop.length });
  await A.hook('stop_meeting'); await until('done', async () => (await A.states(id)).at(-1) === 'done', 600000, 1000); const t1 = Date.now();
  const status = await drained(A, 'after the meeting');
  check('every file reached the bucket after done, the index too', status.waiting === 0, { state: status.state, afterDoneS: Math.round((Date.now() - t1) / 1000) });
  const { byKind, segments, notUp, screenFiles, screenNotUp, never } = syncedFiles(A.dir(id), await A.queueRows(id));
  const indexed = ['meeting', 'timeline', 'transcript', 'manifest'].every((k) => byKind[`${k}:done`]);
  check('each segment, meeting.json, the timeline and the transcript are in the bucket', segments.length > 0 && notUp.length === 0 && indexed,
    { segments: segments.length, notUp, rows: byKind });
  const screenOk = screenNotUp.length === 0 && never.length === 0 && byKind['video:done'] > 0 && byKind['frame:done'] > 0 && byKind['screen:done'] === 1;
  const count = (prefix) => screenFiles.filter((p) => p.startsWith(prefix)).length;
  check('every frame, every video file and the screen journal are in the bucket; clips and screen.json never', screenOk,
    { frames: count('screen/frames/'), videos: count('screen/video/'), notUp: screenNotUp, never });
  report.measurements.bucket = bucketRun(urlStyle, 'list');
  // Every raw object, checked for anything the provider could read; "Slide 2" is the synthetic screen's frame text.
  const objects = path.join(RUN, 'objects'); const dumped = bucketRun(urlStyle, 'dump', objects);
  const { status: encStatus, result } = checkEncrypted(objects, [id, TITLE, 'warehouse', 'Amsterdam', 'Slide 2'], redact);
  check('every raw object from the real bucket passes check-encrypted.mjs', encStatus === 0 && dumped.objects > 0,
    { objects: result.objects, bytes: result.bytes, failed: result.failed, error: result.error });
  const leaks = secretHolders(RUN, objects, [...SENSITIVE, SECRETS.code]);
  check('no object holds the secret, the access key, the bucket, the endpoint or the recovery code', leaks.length === 0, { leaks });
  const bridgeA = await bridgeTo(A); bridges.push(bridgeA); const args = { meeting: id, kind: 'audio', start: 0, end: 20000 };
  const local = await mediaBytes(bridgeA, args); const frames = A.journal(id).filter((l) => l.kind === 'frame');
  const frameArgs = { meeting: id, kind: 'frame', start: frames.length ? frames[Math.floor(frames.length / 2)].t : 0 };
  const videoArgs = { meeting: id, kind: 'video', start: 0, end: 60000 }; const localFrame = await mediaBytes(bridgeA, frameArgs);
  const localVideo = await mediaBytes(bridgeA, videoArgs);
  const mediaOk = localFrame.bytes[0] === 0xff && localFrame.bytes[1] === 0xd8 && localVideo.bytes.toString('latin1', 4, 8) === 'ftyp';
  check('a frame and a stretch of video come from Voice\'s own copy', mediaOk, { frame: localFrame.bytes.length, video: localVideo.bytes.length });
  bridgeA.close(); killPid(A.child.pid); await until('Voice A to exit', () => !alive(A.child.pid), 15000);
  startVoice(B); await ready(B); const imported = await B.syncHook('import', { code: SECRETS.code });
  await connect(B); const list = await B.syncHook('restore_list', {}, 180000);
  check('the second Voice lists the meeting in the bucket', list.meetings.some((m) => m.id === id), { listed: list.meetings.length, key: imported && imported.id });
  const r0 = Date.now(); await B.syncHook('restore_start');
  const done = await until('the restore', async () => { const s = await B.syncStatus(); return ['done', 'failed'].includes(s.restore.state) && s; }, 600000, 500);
  report.measurements.M6 = { meetings: list.meetings.length, seconds: +((Date.now() - r0) / 1000).toFixed(1) };
  check('the restore finished', done.restore.state === 'done', done.restore);
  const same = (f) => sameFile(A.dir(id, f), B.dir(id, f)); const restoredAudio = fs.existsSync(B.dir(id, 'audio'));
  check('meeting.json and the timeline come back byte for byte; audio stays in the bucket until needed', same('meeting.json') && same('timeline.jsonl') && !restoredAudio,
    { restoredAudio });
  const restoredMedia = ['frames', 'video'].filter((sub) => fs.existsSync(B.dir(id, 'screen', sub)));
  check('the screen journal comes back byte for byte; frames and video stay in the bucket until needed', same('screen/journal.jsonl') && restoredMedia.length === 0,
    { restoredMedia });
  const bridgeB = await bridgeTo(B); bridges.push(bridgeB); const fetched = await mediaBytes(bridgeB, args);
  report.measurements.audioFromBucket = { bytes: fetched.bytes.length, readyMs: fetched.readyMs, totalMs: fetched.totalMs };
  check("the meeting's audio comes back from the real bucket byte for byte", fetched.bytes.equals(local.bytes),
    { bytes: fetched.bytes.length, sha256Matches: sha(fetched.bytes) === sha(local.bytes), readyMs: fetched.readyMs });
  const fetchedFrame = await mediaBytes(bridgeB, frameArgs); const fetchedVideo = await mediaBytes(bridgeB, videoArgs);
  report.measurements.screenFromBucket = { frameBytes: fetchedFrame.bytes.length, frameReadyMs: fetchedFrame.readyMs, videoBytes: fetchedVideo.bytes.length,
    videoReadyMs: fetchedVideo.readyMs };
  check('the frame comes back from the real bucket byte for byte', fetchedFrame.bytes.equals(localFrame.bytes),
    { bytes: fetchedFrame.bytes.length, readyMs: fetchedFrame.readyMs });
  check('the video stretch is cut again from video fetched back from the real bucket, the same bytes', fetchedVideo.bytes.equals(localVideo.bytes),
    { bytes: fetchedVideo.bytes.length, readyMs: fetchedVideo.readyMs });
  bridgeB.close();
}
async function cleanup() {
  for (const b of bridges) try { b.close(); } catch (_) {}
  for (const pid of started.voice) if (alive(pid)) killPid(pid);
  for (const v of [A, B]) await stopLeftovers(v.data, killPid, note);
  await sleep(2000); report.leftRunning = started.voice.filter((pid) => alive(pid));
  // The run's bucket folder: emptied with the style Test connection chose, or both when it never passed.
  for (const style of urlStyle ? [urlStyle] : ['path', 'virtual']) {
    try {
      const emptied = bucketRun(style, 'empty'); const left = bucketRun(style, 'list');
      check('the run emptied its folder in the bucket', left.objects === 0, { deleted: emptied.deleted, failed: emptied.failed, left: left.objects });
      break;
    } catch (err) {
      note(`emptying the bucket folder with the ${style} style failed: ${err.message}`);
    }
  }
}
let error = null;
try {
  await main();
} catch (err) {
  error = err; check('the run finished', false, redact(err.message));
} finally {
  await cleanup(); const leakCheck = 'after every process stopped, no file of the run holds the secret or the recovery code';
  try {
    const leaks = secretHolders(RUN, RUN, [BUCKET.SECRET_ACCESS_KEY, SECRETS.code]); check(leakCheck, leaks.length === 0, { leaks });
  } catch (err) {
    check(leakCheck, false, redact(err.message));
  }
  const logs = fs.existsSync(RUN) ? fs.readdirSync(RUN).filter((f) => f.endsWith('.log')) : [];
  const named = logs.filter((f) => SENSITIVE.some((s) => fs.readFileSync(path.join(RUN, f), 'utf8').includes(s)));
  if (named.length) note(`${named.length} Voice log(s) named a bucket detail; they go with the run folder`);
  for (const entry of fs.existsSync(RUN) ? fs.readdirSync(RUN) : []) {
    try { fs.rmSync(path.join(RUN, entry), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); }
    catch (err) { check(`the run folder's ${entry} is deleted`, false, redact(err.message)); }
  }
  report.finished = new Date().toISOString(); report.failed = R.failed; fs.mkdirSync(RUN, { recursive: true });
  fs.writeFileSync(path.join(RUN, 'report.json'), redact(JSON.stringify(report, null, 2)));
  console.log(`\n${R.failed ? `${R.failed} check(s) failed` : 'every check passed'}; report: ${path.join(RUN, 'report.json')}`);
  if (error) console.error(redact(error.stack || error.message));
  process.exit(R.failed ? 1 : 0);
}
