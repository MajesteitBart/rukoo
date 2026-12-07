// A development tmp/voice-dev/Rukoo Voice Dev.app (nl.bvdm.rukoo.voice.dev), signed ad-hoc and started with `open` so
// macOS gives the permissions to the app; `--help` lists the options and voice/AGENTS.md describes the rebuild rules.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { until } from './lib/acceptance.mjs';
import { alive, copyOf, iconChange, iconStamp, openArgs, processTable, runningFrom, runOrFail, terminate } from './lib/dev-app.mjs';
import { ENTITLEMENTS, codesignArgs, signBundle } from './lib/macos-sign.mjs';
import { sha256File } from './lib/nemo-runtime.mjs';
import { APP, CRATES, HELPERS, PROGRAM, ROOT, VOICE, cargoBuild, cliArgs, parseFlags, runMain, workspaceVersion } from './lib/workspace.mjs';
const DEV = path.join(ROOT, 'tmp', 'voice-dev');
const APP_NAME = 'Rukoo Voice Dev';
const BUNDLE = path.join(DEV, `${APP_NAME}.app`);
const BUNDLE_ID = 'nl.bvdm.rukoo.voice.dev';
const CONTENTS = path.join(BUNDLE, 'Contents');
const MACOS = path.join(CONTENTS, 'MacOS');
const RESOURCES = path.join(CONTENTS, 'Resources');
const STAMP = path.join(DEV, 'build-stamp.json');
const PIDS = path.join(DEV, 'pids.json');
const APP_TEMPLATE = path.join(APP, 'macos', 'Info.dev.plist');
const ICONS = path.join(APP, 'icons');
const PROGRAMS = [PROGRAM, ...HELPERS];
const EXES = PROGRAMS.map((name) => path.join(MACOS, name));
const MAIN_EXE = EXES[0];
// The helpers that end with the app; the recorder and the screen process outlive it (voice/RECORDING.md).
const WORKERS = ['rukoo-voice-local', 'rukoo-voice-speakers'].map((name) => path.join(MACOS, name));
const TCC_SERVICES = ['Microphone', 'AudioCapture', 'ListenEvent', 'Accessibility', 'ScreenCapture'];
const TCC_PANES = [
  'Privacy & Security > Microphone: dictation and the microphone side of a meeting',
  'Privacy & Security > Screen & System Audio Recording > System Audio Recording Only: the other side of a meeting',
  'Privacy & Security > Screen & System Audio Recording: a meeting that records the screen',
  'Privacy & Security > Device Control and Data Access (Accessibility before macOS 27): typing into another app and reading the selection',
];
const APP_FLAGS = new Set(['--dev-hooks', '--self-test']);
const DATA_DEFAULT = path.join(DEV, 'data');
const BRIDGE_DEFAULT = path.join(DEV, 'bridge.json');
const ICON_MARKER = '\t<!-- scripts/dev-app-macos.mjs puts CFBundleIconFile here when voice-app/icons has an .icns. -->\n';
const STOP_GRACE_MS = 5000;
const USAGE = `Usage: node voice/scripts/dev-app-macos.mjs [options] [-- <app flag> ...]

Builds and runs tmp/voice-dev/${APP_NAME}.app (${BUNDLE_ID}) on macOS arm64.

Options:
  --release              build the release programs instead of the debug ones
  --data <folder>        the app's data folder (default ${path.relative(ROOT, DATA_DEFAULT)})
  --bridge <file>        the discovery file (default ${path.relative(ROOT, BRIDGE_DEFAULT)})
  --rebuild              rebuild and sign the bundle even when nothing changed
  --no-open              build and sign only
  --stop                 stop the app and the helpers running from this bundle, by pid, a
                         recording meeting included
  -h, --help             this text

App flags, passed to the bundle:
  --fake-engine[=<scenario>]  --dev-hooks <folder>  --self-test <folder>
Anything after -- is passed to the app unchanged.`;
const ARGS = cliArgs('dev-app-macos', USAGE, (argv) => {
  const out = { release: false, rebuild: false, noOpen: false, stop: false, help: false, data: DATA_DEFAULT, bridge: BRIDGE_DEFAULT, forward: [] };
  const raw = [];
  const set = (name) => () => { out[name] = true; };
  const folderFlag = ({ key, value, arg, take }) => {
    if (value === null) raw.push(key, take());
    else if (value === '') throw new Error(`${key}= needs a folder`);
    else raw.push(arg);
  };
  parseFlags(argv, {
    '-h': set('help'), '--help': set('help'), '--release': set('release'), '--rebuild': set('rebuild'), '--no-open': set('noOpen'), '--stop': set('stop'),
    '--data': ({ take }) => { out.data = path.resolve(take()); },
    '--bridge': ({ take }) => { out.bridge = path.resolve(take()); },
    '--fake-engine': ({ value }) => {
      if (value === '') throw new Error('--fake-engine= needs a scenario');
      raw.push(value === null ? '--fake-engine' : `--fake-engine=${value}`);
    },
    '--dev-hooks': folderFlag, '--self-test': folderFlag,
  }, (arg) => `unknown option ${arg}; app flags go behind --`, (rest) => raw.push(...rest));
  out.forward = passThrough(raw);
  if (out.stop && out.forward.length) throw new Error('--stop takes no app flags');
  return out;
});
// An app started with `open` runs in another working directory, so its folder flags become absolute.
function passThrough(raw) {
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const arg = raw[i];
    const eq = arg.indexOf('=');
    const key = eq > 0 ? arg.slice(0, eq) : arg;
    if (!APP_FLAGS.has(key)) {
      out.push(arg);
    } else if (eq > 0) {
      const folder = arg.slice(eq + 1);
      if (!folder) throw new Error(`${key}= needs a folder`);
      out.push(`${key}=${path.resolve(folder)}`);
    } else {
      const folder = raw[++i];
      if (!folder) throw new Error(`${key} needs a folder`);
      out.push(key, path.resolve(folder));
    }
  }
  return out;
}
const PROFILE = ARGS.release ? 'release' : 'debug';
const { data: DATA, bridge: BRIDGE } = ARGS;
const processes = (exe) => runningFrom(processTable(), [exe]);
const sha256Text = (text) => crypto.createHash('sha256').update(text).digest('hex');
const isLeftover = (name) => name.startsWith('.') && name.endsWith('.new');
const leftBehind = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(isLeftover) : []);
function build() {
  return cargoBuild({
    profile: PROFILE, shown: CRATES, programs: PROGRAMS, sherpa: 'uses the sherpa-onnx archive in',
    cargo: () => {
      const out = spawnSync('cargo', ['build', ...(ARGS.release ? ['--release'] : []), ...CRATES.flatMap((crate) => ['-p', crate])], { cwd: VOICE, stdio: 'inherit' });
      if (out.error) {
        const hint = out.error.code === 'ENOENT' ? ' Rust is in ~/.cargo/bin, which is not always on PATH.' : '';
        throw new Error(`couldn't run cargo: ${out.error.message}.${hint}`);
      }
      if (out.status !== 0) throw new Error(`cargo build failed with exit code ${out.status}`);
    },
  });
}
function bundleIcon() {
  if (!fs.existsSync(ICONS)) return null;
  const names = fs.readdirSync(ICONS).filter((name) => name.endsWith('.icns')).sort();
  if (!names.length) return null;
  return names.includes('icon.icns') ? 'icon.icns' : names[0];
}
function renderPlist(version, icon) {
  const template = fs.readFileSync(APP_TEMPLATE, 'utf8');
  if (!template.includes('__VERSION__')) throw new Error(`${APP_TEMPLATE} has no __VERSION__ to fill in`);
  if (!template.includes(ICON_MARKER)) throw new Error(`${APP_TEMPLATE} has no line where CFBundleIconFile goes`);
  const iconKeys = icon ? `\t<key>CFBundleIconFile</key>\n\t<string>${icon}</string>\n` : '';
  return template.replaceAll('__VERSION__', version).replace(ICON_MARKER, iconKeys);
}
function inputs(bin, version, plist, icon) {
  return {
    version, profile: PROFILE, plist: sha256Text(plist), icon: iconStamp(ICONS, icon),
    entitlements: Object.fromEntries(Object.entries(ENTITLEMENTS).map(([kind, { file }]) => [kind, sha256File(file)])),
    built: Object.fromEntries(PROGRAMS.map((name) => [name, sha256File(path.join(bin, name))])),
  };
}
function readStamp() {
  try { return JSON.parse(fs.readFileSync(STAMP, 'utf8')); } catch (_) { return null; }
}
// macOS ties permissions to the code signature, so the bundle is rebuilt only for these reasons; none keeps the grants.
function differences(stamp, want) {
  if (!stamp) return ['no earlier build'];
  const out = [];
  for (const key of ['version', 'profile']) if (stamp[key] !== want[key]) out.push(`the ${key} changed from ${stamp[key]} to ${want[key]}`);
  if (stamp.plist !== want.plist) out.push('the rendered Info.plist changed');
  const icon = iconChange(stamp.icon, want.icon);
  if (icon) out.push(icon);
  for (const [kind, { file }] of Object.entries(ENTITLEMENTS)) {
    if (stamp.entitlements?.[kind] !== want.entitlements[kind]) out.push(`${path.basename(file)} changed`);
  }
  for (const name of PROGRAMS) {
    if (stamp.built?.[name] !== want.built[name]) out.push(`${name} changed`);
    const copied = path.join(MACOS, name);
    if (!fs.existsSync(copied)) out.push(`${name} is missing from the bundle`);
    else if (sha256File(copied) !== stamp.signed?.[name]) out.push(`${name} in the bundle isn't the one that was signed`);
  }
  if (!fs.existsSync(path.join(CONTENTS, 'Info.plist'))) out.push('the bundle has no Info.plist');
  return out;
}
// Written next to its place and renamed over it, so a copy that still runs keeps its old, validly signed file.
function replaceFile(dest, mode, write) {
  const temp = path.join(path.dirname(dest), `.${path.basename(dest)}.new`);
  write(temp);
  fs.chmodSync(temp, mode);
  fs.renameSync(temp, dest);
}
function rebuild(bin, plist, icon) {
  const dirs = [CONTENTS, MACOS, RESOURCES];
  fs.mkdirSync(MACOS, { recursive: true });
  fs.mkdirSync(RESOURCES, { recursive: true });
  // A temporary file a run left behind would sit inside the bundle and break its seal.
  for (const dir of dirs) for (const name of leftBehind(dir)) fs.rmSync(path.join(dir, name));
  for (const name of PROGRAMS) replaceFile(path.join(MACOS, name), 0o755, (temp) => fs.copyFileSync(path.join(bin, name), temp));
  replaceFile(path.join(CONTENTS, 'Info.plist'), 0o644, (temp) => fs.writeFileSync(temp, plist));
  for (const old of fs.readdirSync(RESOURCES).filter((name) => name.endsWith('.icns'))) {
    if (old !== icon) fs.rmSync(path.join(RESOURCES, old));
  }
  if (icon) replaceFile(path.join(RESOURCES, icon), 0o644, (temp) => fs.copyFileSync(path.join(ICONS, icon), temp));
  else console.log(`voice-app/icons has no .icns, so ${APP_NAME}.app gets no icon and shows the generic one`);
  for (const dir of dirs) {
    const stray = leftBehind(dir);
    if (stray.length) throw new Error(`a temporary file was left in ${dir}: ${stray.join(', ')}`);
  }
  signBundle(BUNDLE, `${APP_NAME}.app`, BUNDLE_ID, (target, entitlements, identifier) => {
    runOrFail('codesign', codesignArgs(target, { entitlements, identifier }), `codesign failed for ${target}`);
  });
  runOrFail('codesign', ['--verify', '--deep', '--strict', BUNDLE], 'codesign --verify --deep --strict failed');
  console.log('codesign --verify --deep --strict passes');
}
function writeStamp(want) {
  const signed = Object.fromEntries(PROGRAMS.map((name) => [name, sha256File(path.join(MACOS, name))]));
  fs.writeFileSync(STAMP, `${JSON.stringify({ ...want, signed, at: new Date().toISOString() }, null, 2)}\n`);
}
// A new build starts without the earlier build's grants; only the dev bundle's own entries are cleared.
function resetPermissions() {
  console.log(`clearing the permission entries of ${BUNDLE_ID} from earlier builds`);
  for (const service of TCC_SERVICES) {
    const out = spawnSync('tccutil', ['reset', service, BUNDLE_ID], { encoding: 'utf8' });
    const said = `${out.stdout ?? ''}${out.stderr ?? ''}`.trim().replace(/\s*\n\s*/g, ' ');
    if (out.status === 0) console.log(`  ${service}: cleared`);
    else if (/No such bundle identifier/i.test(said)) console.log(`  ${service}: nothing recorded for ${BUNDLE_ID} yet`);
    else console.log(`  ${service}: tccutil said "${said || `exit ${out.status}`}"; carrying on with the rest`);
  }
  console.log('switch these on again in System Settings when the app asks for them:');
  for (const pane of TCC_PANES) console.log(`  ${pane}`);
}
function recordedApp() {
  try {
    const app = Number(JSON.parse(fs.readFileSync(PIDS, 'utf8')).app);
    return Number.isInteger(app) && app > 0 ? app : null;
  } catch (_) { return null; }
}
function forgetPids() {
  try { fs.rmSync(PIDS); } catch (_) { /* nothing was recorded for this bundle */ }
}
// Before a rebuild, the copy this script started (its recorded pid while that runs this bundle's app) and its speech and
// speaker workers stop; other copies, and this copy's recorder and screen process, keep running.
async function stopEarlierRun() {
  const app = recordedApp();
  if (!app || !alive(app)) return;
  const copy = copyOf(processTable(), app, MAIN_EXE, WORKERS);
  if (!copy.length) return;
  console.log(`stopping the copy from the earlier build before replacing the bundle, by pid: ${copy.join(', ')}`);
  await terminate(copy, { graceMs: STOP_GRACE_MS });
  forgetPids();
}
async function startApp() {
  const before = processes(MAIN_EXE);
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(path.dirname(BRIDGE), { recursive: true });
  if (before.length) console.log(`another copy from this bundle runs as pid ${before.join(', ')}; starting one next to it`);
  const args = openArgs({ bundle: BUNDLE, data: DATA, bridge: BRIDGE, forward: ARGS.forward, dumpEmptyDictation: process.env.RUKOO_VOICE_DUMP_EMPTY_DICTATION });
  console.log(`opening ${BUNDLE}`);
  runOrFail('open', args, 'open failed');
  const pid = await until(`the app from ${BUNDLE} to start`, () => processes(MAIN_EXE).find((one) => !before.includes(one)), 20_000, 100);
  const record = { bundle: BUNDLE, bundleId: BUNDLE_ID, startedAt: new Date().toISOString(), app: pid, data: DATA, bridge: BRIDGE, args: ARGS.forward, executables: EXES };
  fs.writeFileSync(PIDS, `${JSON.stringify(record, null, 2)}\n`);
  const lines = [`${APP_NAME} runs as pid ${pid}`, `  data folder ${DATA}`, `  discovery file ${BRIDGE}`, `  log ${path.join(DATA, 'logs', 'app.log')}`];
  for (const line of [...lines, 'stop it with node voice/scripts/dev-app-macos.mjs --stop']) console.log(line);
}
async function stopApp() {
  const targets = runningFrom(processTable(), EXES);
  if (targets.length) {
    console.log(`stopping ${targets.length} process(es) from ${BUNDLE} by pid: ${targets.join(', ')}`);
    await terminate(targets, { graceMs: STOP_GRACE_MS });
    console.log('stopped');
  } else {
    console.log(`nothing runs from ${BUNDLE}`);
  }
  forgetPids();
}
async function main() {
  if (ARGS.help) return console.log(USAGE);
  if (process.platform !== 'darwin') {
    throw new Error(`this builds a macOS app and runs on macOS only; this is ${process.platform}. Start a development copy with cargo and RUKOO_VOICE_DATA_DIR instead.`);
  }
  if (process.arch !== 'arm64') throw new Error(`Rukoo Voice builds for Apple Silicon only; this is ${process.arch}.`);
  if (ARGS.stop) return stopApp();
  fs.mkdirSync(DEV, { recursive: true });
  const bin = build();
  const version = workspaceVersion();
  const icon = bundleIcon();
  const plist = renderPlist(version, icon);
  const want = inputs(bin, version, plist, icon);
  const stamp = readStamp();
  const reasons = differences(stamp, want);
  if (ARGS.rebuild) reasons.unshift('--rebuild');
  if (!reasons.length) {
    console.log(`${BUNDLE} is unchanged since ${stamp.at}: skipping the copy and the signing, so its permissions stay`);
  } else {
    console.log(`rebuilding ${BUNDLE}: ${reasons.join('; ')}`);
    await stopEarlierRun();
    rebuild(bin, plist, icon);
    writeStamp(want);
    resetPermissions();
  }
  if (ARGS.noOpen) return console.log(`bundle ready: ${BUNDLE}`);
  await startApp();
}
runMain('dev-app-macos', main);
