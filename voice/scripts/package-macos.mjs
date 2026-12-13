// A release Rukoo Voice.app, a DMG, a zip and their checksums for macOS on Apple Silicon, the counterpart of package.ps1.
// `node voice/scripts/package-macos.mjs --help` lists the options; voice/AGENTS.md describes the runtime, signing and checks.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNotices, licenseTexts, MACOS } from './notices.mjs';
import { notarize, redact, run } from './lib/run.mjs';
import { AD_HOC, HARDENED, NEMO_DYLIBS, codesign, entitlementsFor, entitlementsOf, helperId, isAdHocHardened, signBundle, signatureInfo } from './lib/macos-sign.mjs';
import { sha256File, NEMO_TARGET, archiveUrlProblem, pinnedFolderProblem, readRuntimeManifest } from './lib/nemo-runtime.mjs';
import { APP, HELPERS, PROGRAM, VOICE, cargoBuild, cliArgs, crateOf, parseFlags, runMain, targetDir, workspaceVersion } from './lib/workspace.mjs';
const APP_NAME = 'Rukoo Voice';
const BUNDLE = `${APP_NAME}.app`;
const BUNDLE_ID = 'nl.bvdm.rukoo.voice';
// The CLI voice/crates/voice-app/tauri.macos.conf.json was written against, the version package.ps1 pins.
const TAURI_CLI = '2.12.4';
const NEMO_FOLDER = 'nemo_speech';
const NEMO_MANIFEST = path.join(VOICE, 'nemo-runtime', 'manifest-macos.json');
const NOTICES_MACOS = path.join(VOICE, 'THIRD_PARTY_NOTICES-macos.md');
const USAGE = `Usage: node voice/scripts/package-macos.mjs [--developer-id]
       node voice/scripts/package-macos.mjs --nemo-dir <folder> [--developer-id]
       node voice/scripts/package-macos.mjs --no-speakers [--developer-id]
       node voice/scripts/package-macos.mjs --runtime-only [--runtime-manifest <manifest>]

Builds ${BUNDLE}, a DMG, a zip and SHA256SUMS.txt in voice/target/package, ad-hoc signed with
hardened runtime and not notarized.

Options:
  --nemo-dir <folder>  a local NeMo runtime (the six dylibs, runtime.json and licenses/) to ship in
                       Contents/Resources/${NEMO_FOLDER} instead of the archive the manifest pins
  --runtime-manifest <manifest>  take the runtime pins from <manifest> instead of
                       voice/nemo-runtime/manifest-macos.json, for a test package of a runtime that isn't
                       published yet; the programs compile it in, as package.ps1's -RuntimeManifest
  --runtime-only       download and check the runtime, then stop without building anything
  --no-speakers        package without speaker labels, for testing only; says so loudly
  --developer-id       sign with APPLE_SIGNING_IDENTITY and notarize with APPLE_ID, APPLE_PASSWORD
                       and APPLE_TEAM_ID instead of ad-hoc; refused with a pinned runtime archive,
                       whose ad-hoc hashes a Developer ID signature would not match
  -h, --help           this text`;
const ARGS = cliArgs('package-macos', USAGE, (argv) => {
  const out = { nemoDir: null, runtimeManifest: null, runtimeOnly: false, noSpeakers: false, developerId: false, help: false };
  const set = (name) => () => { out[name] = true; };
  parseFlags(argv, {
    '-h': set('help'), '--help': set('help'), '--runtime-only': set('runtimeOnly'), '--no-speakers': set('noSpeakers'), '--developer-id': set('developerId'),
    '--nemo-dir': ({ take }) => { out.nemoDir = path.resolve(take('--nemo-dir needs a folder')); },
    '--runtime-manifest': ({ take }) => { out.runtimeManifest = path.resolve(take('--runtime-manifest needs a file')); },
  }, (arg) => `unknown option ${arg}`);
  if (out.nemoDir && out.noSpeakers) throw new Error('--nemo-dir and --no-speakers contradict each other');
  if (out.runtimeOnly && out.noSpeakers) throw new Error('--runtime-only and --no-speakers contradict each other');
  if (out.runtimeOnly && out.nemoDir) throw new Error('--runtime-only checks the manifest\'s archive; drop --nemo-dir');
  return out;
});
const step = (text) => console.log(`\n${text}`);
const ok = (what, detail) => console.log(`  ${what}: ${detail}`);
const resources = (appDir, ...parts) => path.join(appDir, 'Contents', 'Resources', ...parts);
const verifyDeep = (target) => run('codesign', ['--verify', '--deep', '--strict', target]);
const warn = (...lines) => { console.warn(''); for (const line of lines) console.warn(`  ${line}`); };
function buildEnv() {
  const env = { ...process.env, MACOSX_DEPLOYMENT_TARGET: '15.0' };
  if (!env.SDKROOT) {
    const sdk = run('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { allowFailure: true });
    if (sdk.status === 0 && sdk.stdout.trim()) env.SDKROOT = sdk.stdout.trim();
  }
  return env;
}
function resolveRuntime(manifest) {
  if (ARGS.noSpeakers) {
    warn('WARNING: --no-speakers packages Voice without the NeMo runtime and without speaker labels.',
      'Every meeting will keep the whole call as one speaker. This package is for testing only.');
    return null;
  }
  if (ARGS.nemoDir) {
    const dir = ARGS.nemoDir;
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`${dir} isn't a folder`);
    const local = verifyRuntime(dir);
    if (local.target && local.target !== NEMO_TARGET) throw new Error(`${dir} holds the ${local.target} runtime; this package ships the ${NEMO_TARGET} one`);
    if (local.name !== manifest.pins.name || local.commit !== manifest.pins.commit) {
      throw new Error(`${dir} holds ${local.name} at ${local.commit}, not ${manifest.pins.name} at ${manifest.pins.commit}, which ${manifest.path} pins`);
    }
    return { dir, ...local, archive: null, manifestPath: manifest.path };
  }
  const archive = manifest.entry.archive;
  if (!archive) {
    throw new Error(`${manifest.path} names no ${NEMO_TARGET} archive, so the macOS NeMo runtime isn't published yet. Build one `
      + 'with voice/nemo-runtime/build-macos.sh, or pass --nemo-dir with a folder holding the six dylibs and '
      + 'runtime.json. For a test package without speaker labels, pass --no-speakers.');
  }
  const pinned = manifest.entry.files;
  if (!Array.isArray(pinned) || pinned.length === 0) throw new Error(`${manifest.path} names a ${NEMO_TARGET} archive but pins no files for it`);
  return downloadRuntime(manifest, archive, pinned);
}
async function downloadRuntime(manifest, archive, pinned) {
  const url = new URL(archive.url);
  const cache = path.join(targetDir(), 'nemo-runtime', manifest.pins.name);
  fs.mkdirSync(cache, { recursive: true });
  const zip = path.join(cache, path.basename(decodeURIComponent(url.pathname)));
  const size = Number(archive.size);
  const sha256 = `${archive.sha256}`.toLowerCase();
  if (fs.existsSync(zip) && fs.statSync(zip).size === size && sha256File(zip) === sha256) console.log(`  ${path.basename(zip)} is in ${cache}`);
  else await fetchArchive(url, zip, size, sha256);
  const folder = path.join(cache, NEMO_FOLDER);
  const staging = `${folder}.staging`;
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    fs.mkdirSync(staging, { recursive: true });
    run('ditto', ['-x', '-k', zip, staging]);
    const problem = pinnedFolderProblem(manifest, staging);
    if (problem) throw new Error(`the runtime archive ${url.href} doesn't match ${manifest.path}: ${problem}`);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.renameSync(staging, folder);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  console.log(`  ${manifest.pins.name}: ${pinned.length} files and runtime.json checked against ${manifest.path}`);
  return { dir: folder, name: manifest.pins.name, commit: manifest.pins.commit, target: NEMO_TARGET, files: pinned.length, archive, manifestPath: manifest.path };
}
async function fetchArchive(url, zip, size, sha256) {
  const local = Boolean(ARGS.runtimeManifest);
  const refused = archiveUrlProblem(url, { local });
  if (refused) throw new Error(refused);
  const part = `${zip}.part`;
  fs.rmSync(part, { force: true });
  if (url.protocol === 'file:') {
    fs.copyFileSync(fileURLToPath(url), part);
  } else {
    console.log(`  downloading ${url.href}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url.href} answered HTTP ${response.status} ${response.statusText}`);
    // A redirect is a download too: the URL it lands on has to pass the same rule.
    const redirected = archiveUrlProblem(new URL(response.url), { local, final: true });
    if (redirected) throw new Error(redirected);
    fs.writeFileSync(part, Buffer.from(await response.arrayBuffer()));
  }
  const gotSize = fs.statSync(part).size;
  const gotSha256 = sha256File(part);
  if (gotSize !== size || gotSha256 !== sha256) {
    fs.rmSync(part, { force: true });
    throw new Error(`the runtime archive ${url.href} has ${gotSize} bytes and SHA-256 ${gotSha256} instead of ${size} and ${sha256}`);
  }
  fs.rmSync(zip, { force: true });
  fs.renameSync(part, zip);
}
function verifyRuntime(dir) {
  const runtimePath = path.join(dir, 'runtime.json');
  if (!fs.existsSync(runtimePath)) throw new Error(`${dir} has no runtime.json`);
  let runtime;
  try {
    runtime = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
  } catch (error) {
    throw new Error(`${runtimePath} isn't JSON: ${error.message}`);
  }
  if (!runtime.commit) throw new Error(`${runtimePath} names no NeMo-Speech.cpp commit`);
  const missing = NEMO_DYLIBS.filter((name) => !fs.existsSync(path.join(dir, name)));
  if (missing.length) throw new Error(`${dir} is missing ${missing.join(', ')}`);
  const allowed = new Set([...NEMO_DYLIBS, 'runtime.json', 'licenses']);
  const unexpected = fs.readdirSync(dir).sort().filter((name) => !allowed.has(name));
  if (unexpected.length) throw new Error(`${dir} also holds ${unexpected.join(', ')}, which a runtime doesn't`);
  const licenses = path.join(dir, 'licenses');
  if (!fs.existsSync(licenses) || !fs.statSync(licenses).isDirectory() || fs.readdirSync(licenses).length === 0) throw new Error(`${dir} has no licenses folder`);
  if (!Array.isArray(runtime.files) || runtime.files.length === 0) throw new Error(`${runtimePath} lists no files`);
  for (const file of runtime.files) {
    const full = path.join(dir, file.path);
    if (!fs.existsSync(full)) throw new Error(`${file.path} is missing`);
    if (fs.statSync(full).size !== file.size) throw new Error(`${file.path} is not ${file.size} bytes`);
    if (sha256File(full) !== `${file.sha256}`.toLowerCase()) throw new Error(`${file.path} differs from runtime.json`);
  }
  return { name: runtime.name ?? 'nemo runtime', commit: runtime.commit, target: runtime.target ?? null, files: runtime.files.length };
}
// Tauri's externalBin wants each helper with the target triple on its source name and puts it in Contents/MacOS under the
// plain name. The list lives only in this package-time patch: tauri-build checks it when any voice-app build compiles.
function stageHelpers(release, out) {
  const staging = path.join(out, 'sidecars');
  fs.mkdirSync(staging, { recursive: true });
  const externalBin = HELPERS.map((name) => {
    run('ditto', [path.join(release, name), path.join(staging, `${name}-${MACOS}`)]);
    return path.join(staging, name);
  });
  const file = path.join(out, 'tauri.package.json');
  fs.writeFileSync(file, `${JSON.stringify({ bundle: { targets: ['app'], externalBin } }, null, 2)}\n`);
  return file;
}
// The runtime goes in Resources, where codesign doesn't take runtime.json and the licences for unsigned nested code.
function addRuntime(appDir, runtime, manifest) {
  const folder = resources(appDir, NEMO_FOLDER);
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  run('ditto', [runtime.dir, folder]);
  let against = 'runtime.json';
  if (runtime.archive) {
    const problem = pinnedFolderProblem(manifest, folder);
    if (problem) throw new Error(`the app's ${NEMO_FOLDER} doesn't match ${manifest.path}: ${problem}`);
    against = path.basename(manifest.path);
  } else {
    verifyRuntime(folder);
  }
  console.log(`  ${NEMO_FOLDER}: ${runtime.name} (${runtime.commit.slice(0, 7)}), ${runtime.files} files checked against ${against}`);
}
// The macOS notices replace the Windows THIRD_PARTY_NOTICES.md Tauri bundled, under the same name.
function addLicenseTexts(appDir, runtime) {
  fs.copyFileSync(NOTICES_MACOS, resources(appDir, 'THIRD_PARTY_NOTICES.md'));
  const texts = licenseTexts({ nemoDir: runtime ? runtime.dir : null, nemoLabel: `${NEMO_FOLDER}/licenses` });
  fs.writeFileSync(resources(appDir, 'THIRD_PARTY_LICENSES.txt'), texts);
  console.log(`  THIRD_PARTY_LICENSES.txt: ${(texts.length / 1024 / 1024).toFixed(1)} MB`);
}
function identity() {
  if (!ARGS.developerId) return '-';
  const missing = ['APPLE_SIGNING_IDENTITY', 'APPLE_ID', 'APPLE_PASSWORD', 'APPLE_TEAM_ID'].filter((name) => !process.env[name]);
  if (missing.length) {
    throw new Error(`--developer-id needs ${missing.join(', ')} in the environment. docs/development.md names the repository `
      + 'secrets MAC_CSC_LINK, MAC_CSC_KEY_PASSWORD, APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID; the '
      + 'identity is the Developer ID Application certificate from the P12.');
  }
  return process.env.APPLE_SIGNING_IDENTITY;
}
// Inside out: the dylibs first, unless pack-macos.mjs already gave one exactly this signature (its bytes stay pinned).
function signAll(appDir, runtime, signer) {
  for (const name of runtime ? NEMO_DYLIBS : []) {
    const file = resources(appDir, NEMO_FOLDER, name);
    if (signer === '-' && isAdHocHardened(file)) {
      console.log(`  ${name} already carries the packed ad-hoc hardened-runtime signature; left as it is`);
      continue;
    }
    codesign(file, { signer });
    console.log(`  signed ${name}`);
  }
  signBundle(appDir, BUNDLE, BUNDLE_ID, (target, entitlements, identifier) => codesign(target, { entitlements, identifier, signer }));
}
const plistValue = (file, key) => run('plutil', ['-extract', key, 'raw', '-o', '-', file]).stdout.replace(/\n$/, '');
function assertSignature(target, label, { signer, entitlements, identifier }) {
  const info = signatureInfo(target);
  if (signer === '-') {
    if (!AD_HOC.test(info)) throw new Error(`${label} is not ad-hoc signed`);
    if (!HARDENED.test(info)) throw new Error(`${label} doesn't have the hardened runtime flag`);
  } else if (!/^Authority=Developer ID Application/m.test(info)) {
    throw new Error(`${label} isn't signed by a Developer ID Application certificate`);
  }
  if (identifier) {
    const found = /^Identifier=(.+)$/m.exec(info);
    if (!found) throw new Error(`${label} has no identifier`);
    if (found[1] !== identifier) throw new Error(`${label} has identifier ${found[1]} instead of ${identifier}`);
  }
  const actual = entitlementsOf(target);
  const want = [...entitlements].sort();
  if (actual.join(',') !== want.join(',')) throw new Error(`${label} has entitlements [${actual.join(', ')}] instead of [${want.join(', ')}]`);
}
const USAGE_KEYS = ['NSMicrophoneUsageDescription', 'NSAudioCaptureUsageDescription'];
function assertPlist(appDir, version) {
  const plist = path.join(appDir, 'Contents', 'Info.plist');
  const expected = [
    ['CFBundleIdentifier', BUNDLE_ID], ['CFBundleExecutable', PROGRAM], ['CFBundleShortVersionString', version], ['CFBundleIconFile', 'icon.icns'],
    ['LSUIElement', 'true'], ['CFBundleDevelopmentRegion', 'en'], ['LSApplicationCategoryType', 'public.app-category.productivity'], ['LSMinimumSystemVersion', '15.0'],
  ];
  for (const [key, value] of expected) {
    const actual = plistValue(plist, key);
    if (actual !== value) throw new Error(`Info.plist has ${key} ${JSON.stringify(actual)} instead of ${JSON.stringify(value)}`);
  }
  const english = Object.fromEntries(USAGE_KEYS.map((key) => [key, plistValue(plist, key)]));
  for (const key of USAGE_KEYS) {
    if (!english[key] || !english[key].includes(APP_NAME)) throw new Error(`Info.plist ${key} is missing or doesn't name ${APP_NAME}`);
  }
  ok('Info.plist', `${expected.length} keys and both usage strings`);
  return english;
}
// plutil reads .strings files as plists.
function assertLocalizedStrings(appDir, english) {
  const values = {};
  for (const language of ['en', 'nl']) {
    const file = resources(appDir, `${language}.lproj`, 'InfoPlist.strings');
    if (!fs.existsSync(file)) throw new Error(`the bundle has no ${language}.lproj/InfoPlist.strings`);
    run('plutil', ['-lint', file]);
    values[language] = Object.fromEntries(USAGE_KEYS.map((key) => {
      const value = plistValue(file, key);
      if (!value) throw new Error(`${language}.lproj has no ${key}`);
      return [key, value];
    }));
  }
  for (const key of USAGE_KEYS) {
    if (values.en[key] !== english[key]) throw new Error(`en.lproj's ${key} differs from Info.plist`);
    if (values.nl[key] === values.en[key]) throw new Error(`nl.lproj's ${key} is not translated`);
  }
  ok('InfoPlist.strings', 'en and nl carry both usage strings, and nl differs from en');
}
function assertIcon(appDir) {
  const shipped = resources(appDir, 'icon.icns');
  if (!fs.existsSync(shipped)) throw new Error(`the bundle has no ${shipped}`);
  const source = path.join(APP, 'icons', 'icon.icns');
  if (sha256File(shipped) !== sha256File(source)) throw new Error(`${shipped} differs from ${source}`);
  ok('icon', 'Contents/Resources/icon.icns is voice-app/icons/icon.icns');
}
const importsOf = (file) => run('otool', ['-L', file]).stdout.split('\n').slice(1).map((line) => line.trim()).filter(Boolean)
  .map((line) => line.replace(/ \(compatibility version.*$/, ''));
function assertImports(file, label, localDylibs) {
  const imports = importsOf(file);
  const local = new Set((localDylibs ?? []).map((name) => `@loader_path/${name}`));
  const bad = imports.filter((entry) => !entry.startsWith('/usr/lib/') && !entry.startsWith('/System/Library/') && !local.has(entry));
  if (bad.length) throw new Error(`${label} imports ${bad.join(', ')}, which is not the system or a bundled dylib`);
  for (const entry of imports.filter((one) => one.startsWith('@loader_path/'))) {
    if (!fs.existsSync(path.join(path.dirname(file), entry.slice('@loader_path/'.length)))) throw new Error(`${label} imports ${entry}, which isn't next to it`);
  }
  return imports;
}
function assertMachO(file, label) {
  const described = run('file', ['-b', file]).stdout.trim();
  if (!described.includes('Mach-O 64-bit')) throw new Error(`${label} is not a 64-bit Mach-O file (${described})`);
  if (['x86_64', 'i386', 'arm64e'].some((arch) => described.includes(arch))) throw new Error(`${label} is not plain arm64 (${described})`);
  const arch = run('lipo', ['-info', file]).stdout.trim();
  if (!/is architecture: arm64$/.test(arch)) throw new Error(`${label} is not arm64 (${arch})`);
  const minos = /minos\s+(\S+)/.exec(run('vtool', ['-show-build', file]).stdout);
  if (!minos) throw new Error(`${label} has no minimum system version`);
  if (minos[1] !== '15.0') throw new Error(`${label} has minos ${minos[1]} instead of 15.0`);
  return described;
}
// package.ps1's "the screen process doesn't import Media Foundation": system frameworks such as ScreenCaptureKit are fine.
function assertScreenImports(file) {
  const imports = importsOf(file);
  const forbidden = imports.filter((entry) => /(AppKit|Cocoa|SwiftUI|WebKit)\.framework/.test(entry)
    || /\/(lib(avcodec|avformat|avutil|swscale|swresample|x264|x265|vpx|opencv)[^/]*)$/.test(entry)
    || entry.includes('/opt/homebrew/') || entry.includes('/usr/local/'));
  if (forbidden.length) throw new Error(`rukoo-voice-screen links ${forbidden.join(', ')}, which a headless helper shouldn't`);
  if (!imports.some((entry) => entry.startsWith('/usr/lib/libSystem'))) throw new Error('rukoo-voice-screen does not link libSystem');
  return imports.length;
}
function assertBundle(appDir, version, runtime, signer) {
  const macos = path.join(appDir, 'Contents', 'MacOS');
  const placements = fs.readdirSync(macos).sort();
  const expectedPlacements = [PROGRAM, ...HELPERS].sort();
  if (placements.join(',') !== expectedPlacements.join(',')) throw new Error(`Contents/MacOS holds ${placements.join(', ')} instead of ${expectedPlacements.join(', ')}`);
  for (const name of [PROGRAM, ...HELPERS]) {
    const file = path.join(macos, name);
    if ((fs.statSync(file).mode & 0o111) === 0) throw new Error(`${name} is not executable`);
    const described = assertMachO(file, name);
    const imports = assertImports(file, name, null);
    if (name === 'rukoo-voice-screen') assertScreenImports(file);
    ok(name, `${described.replace('Mach-O 64-bit ', '')}, ${imports.length} imports, minos 15.0`);
  }
  ok('helpers', 'next to the app in Contents/MacOS');
  assertLocalizedStrings(appDir, assertPlist(appDir, version));
  assertIcon(appDir);
  const appKeys = entitlementsFor(PROGRAM).keys;
  assertSignature(appDir, BUNDLE, { signer, entitlements: appKeys, identifier: BUNDLE_ID });
  ok('entitlements', `${APP_NAME}: ${appKeys.join(', ')}`);
  for (const name of HELPERS) {
    const entitlements = entitlementsFor(name)?.keys ?? [];
    assertSignature(path.join(macos, name), name, { signer, entitlements, identifier: helperId(BUNDLE_ID, name) });
    ok('entitlements', `${name}: ${entitlements.join(', ') || 'none'}`);
  }
  for (const name of ['THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_LICENSES.txt']) {
    const file = resources(appDir, name);
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) throw new Error(`Contents/Resources/${name} is missing or empty`);
  }
  if (fs.readFileSync(resources(appDir, 'THIRD_PARTY_NOTICES.md'), 'utf8') !== fs.readFileSync(NOTICES_MACOS, 'utf8')) {
    throw new Error('the THIRD_PARTY_NOTICES.md in the app differs from voice/THIRD_PARTY_NOTICES-macos.md');
  }
  ok('notices', 'THIRD_PARTY_NOTICES.md and THIRD_PARTY_LICENSES.txt in Contents/Resources');
  const folder = resources(appDir, NEMO_FOLDER);
  if (runtime) {
    const files = fs.readdirSync(folder).sort();
    if (files.join(',') !== [...NEMO_DYLIBS, 'licenses', 'runtime.json'].sort().join(',')) throw new Error(`Contents/Resources/${NEMO_FOLDER} holds ${files.join(', ')}`);
    for (const name of NEMO_DYLIBS) {
      const file = path.join(folder, name);
      assertMachO(file, name);
      assertImports(file, name, NEMO_DYLIBS);
      assertSignature(file, name, { signer, entitlements: [] });
    }
    ok(NEMO_FOLDER, `6 dylibs signed, arm64, minos 15.0, imports only the system and each other`);
  } else {
    if (fs.existsSync(folder)) throw new Error(`Contents/Resources/${NEMO_FOLDER} is there although --no-speakers was given`);
    ok('speaker labels', 'left out (--no-speakers)');
  }
  verifyDeep(appDir);
  ok('signature', 'codesign --verify --deep --strict passes');
}
// The DMG comes from hdiutil, not Tauri's DMG step, which drives Finder through AppleScript and needs a desktop.
function writeZipAndDmg(appDir, zip, dmg, out) {
  fs.rmSync(zip, { force: true });
  run('ditto', ['-c', '-k', '--keepParent', appDir, zip]);
  const stage = path.join(out, 'dmg');
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  run('ditto', [appDir, path.join(stage, BUNDLE)]);
  fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
  fs.rmSync(dmg, { force: true });
  run('hdiutil', ['create', '-volname', APP_NAME, '-srcfolder', stage, '-ov', '-format', 'UDZO', dmg]);
  fs.rmSync(stage, { recursive: true, force: true });
}
// ditto keeps the signature; a plain zip tool can drop resource forks and the code directory.
function checkZip(zip, out) {
  const folder = path.join(out, 'zip-check');
  fs.rmSync(folder, { recursive: true, force: true });
  try {
    run('ditto', ['-x', '-k', zip, folder]);
    const appDir = path.join(folder, BUNDLE);
    if (!fs.existsSync(appDir)) throw new Error(`the zip does not hold ${BUNDLE}`);
    verifyDeep(appDir);
    ok('zip', `unpacks to ${BUNDLE}, whose signature verifies`);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
function checkDmg(dmg, out) {
  const mount = path.join(out, 'dmg-check');
  fs.mkdirSync(mount, { recursive: true });
  let attached = false;
  try {
    run('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, dmg]);
    attached = true;
    const entries = fs.readdirSync(mount).sort();
    if (entries.join(',') !== ['Applications', BUNDLE].sort().join(',')) throw new Error(`the DMG holds ${entries.join(', ')} instead of ${BUNDLE} and an Applications link`);
    const link = fs.readlinkSync(path.join(mount, 'Applications'));
    if (link !== '/Applications') throw new Error(`the DMG's Applications link points at ${link}`);
    verifyDeep(path.join(mount, BUNDLE));
    ok('DMG', `holds ${BUNDLE} and an Applications link, and the app inside verifies`);
  } finally {
    if (attached) spawnSync('hdiutil', ['detach', mount, '-quiet'], { encoding: 'utf8' });
    fs.rmSync(mount, { recursive: true, force: true });
  }
}
const staple = (target) => run('xcrun', ['stapler', 'staple', target], { inherit: true });
async function main() {
  if (ARGS.help) return console.log(USAGE);
  if (process.platform !== 'darwin') throw new Error(`this packages a macOS app and runs on macOS only; this is ${process.platform}`);
  if (process.arch !== 'arm64') throw new Error(`Rukoo Voice ships for Apple Silicon only; this is ${process.arch}`);
  const manifest = readRuntimeManifest(ARGS.runtimeManifest ?? NEMO_MANIFEST);
  if (ARGS.runtimeManifest) {
    // As package.ps1's -RuntimeManifest: voice-core's build.rs compiles this manifest in.
    process.env.RUKOO_VOICE_NEMO_MANIFEST = manifest.path;
    warn(`WARNING: packaging the runtime of ${manifest.path} instead of ${NEMO_MANIFEST}. This package is for testing only.`);
  }
  if (ARGS.runtimeOnly) {
    step(`Checking the ${NEMO_TARGET} runtime of ${manifest.path}`);
    const runtime = await resolveRuntime(manifest);
    console.log(`\n  ${runtime.name} (${runtime.commit.slice(0, 7)}), ${runtime.files} files in ${runtime.dir}`);
    return console.log(`  archive SHA-256 ${runtime.archive.sha256}`);
  }
  if (ARGS.developerId && !ARGS.noSpeakers && !ARGS.nemoDir && manifest.entry.archive) {
    throw new Error('--developer-id signs the NeMo dylibs with the Developer ID, which changes their hashes, so the runtime could '
      + `never verify against the ad-hoc hashes ${manifest.path} pins: speaker labels would stay unavailable in the `
      + 'package. A notarized package needs a runtime signed with that identity and a manifest that pins those hashes. '
      + 'Package the pinned runtime ad-hoc, or pass --nemo-dir for a test package.');
  }
  const signer = identity();
  const version = workspaceVersion();
  const target = targetDir();
  const out = path.join(target, 'package');
  console.log(`Rukoo Voice ${version}${signer === '-' ? ', ad-hoc signed' : `, signed as ${signer}`}`);
  step('Checking THIRD_PARTY_NOTICES-macos.md');
  ok('notices', `THIRD_PARTY_NOTICES-macos.md lists the ${checkNotices().length} crates of the macOS build`);
  const runtime = await resolveRuntime(manifest);
  if (runtime && (runtime.dir === out || runtime.dir.startsWith(`${out}${path.sep}`))) {
    throw new Error(`the runtime folder ${runtime.dir} is inside ${out}, which this script empties; keep the runtime elsewhere`);
  }
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  step('Building the release programs');
  const env = buildEnv();
  const bin = cargoBuild({
    profile: 'release', shown: HELPERS, programs: HELPERS, sherpa: 'fetches sherpa-onnx into',
    cargo: () => run('cargo', ['build', '--release', '--locked', ...HELPERS.flatMap((name) => ['-p', crateOf(name)])], { cwd: VOICE, env, inherit: true }),
  });
  const patch = stageHelpers(bin, out);
  step(`Building ${BUNDLE} with Tauri`);
  console.log(`building the app with @tauri-apps/cli ${TAURI_CLI}`);
  run('npx', ['--yes', `@tauri-apps/cli@${TAURI_CLI}`, 'build', '--bundles', 'app', '--config', patch, '--ci'], { cwd: APP, env: buildEnv(), inherit: true });
  const builtApp = path.join(target, 'release', 'bundle', 'macos', BUNDLE);
  if (!fs.existsSync(builtApp)) throw new Error(`the bundler made no ${builtApp}`);
  const appDir = path.join(out, BUNDLE);
  fs.renameSync(builtApp, appDir);
  if (runtime) {
    step('Adding the NeMo runtime');
    addRuntime(appDir, runtime, manifest);
  }
  addLicenseTexts(appDir, runtime);
  step(`Signing ${signer === '-' ? 'ad-hoc with hardened runtime' : `as ${signer} with hardened runtime`}`);
  signAll(appDir, runtime, signer);
  // Signing is the only step that could change the pinned bytes, so an archive runtime must still match them here.
  if (runtime && runtime.archive) {
    const problem = pinnedFolderProblem(manifest, resources(appDir, NEMO_FOLDER));
    if (problem) {
      throw new Error(`the NeMo runtime in ${BUNDLE} no longer matches ${manifest.path} after signing: ${problem}. The package `
        + 'would carry speaker labels Voice cannot verify, so it was not written.');
    }
    ok(NEMO_FOLDER, 'still matches the manifest after signing');
  }
  step('Checking the bundle');
  assertBundle(appDir, version, runtime, signer);
  const stem = `Rukoo-Voice-${version}-arm64`;
  const dmg = path.join(out, `${stem}.dmg`);
  const zip = path.join(out, `${stem}.zip`);
  step('Writing the zip and the DMG');
  writeZipAndDmg(appDir, zip, dmg, out);
  checkZip(zip, out);
  checkDmg(dmg, out);
  // A ticket staples to the app and the DMG, not the zip: notarize the app through the zip, then remake both from it.
  if (ARGS.developerId) {
    step('Notarizing');
    notarize(zip);
    staple(appDir);
    step('Rebuilding the zip and the DMG from the stapled app');
    writeZipAndDmg(appDir, zip, dmg, out);
    notarize(dmg);
    staple(dmg);
  }
  const sums = path.join(out, 'SHA256SUMS.txt');
  fs.writeFileSync(sums, `${[dmg, zip].map((file) => `${sha256File(file)}  ${path.basename(file)}`).join('\n')}\n`);
  console.log(`\n${signer === '-' ? 'ad-hoc signed, not notarized' : 'Developer ID signed and notarized'}`);
  for (const file of [dmg, zip, sums]) console.log(`  ${(fs.statSync(file).size / 1024 / 1024).toFixed(1)} MB  ${file}`);
}
runMain('package-macos', main, redact);
