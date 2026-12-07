// The Rust crate list of voice/THIRD_PARTY_NOTICES-macos.md and the license texts the macOS package ships; package.ps1
// keeps the Windows list. --check exits 1 when the list differs from the lockfile, --update rewrites it.
//   node voice/scripts/notices.mjs --check | --update | --licenses <file> --nemo-dir <folder> [--nemo-label <text>]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CRATES, VOICE } from './lib/workspace.mjs';
export const NOTICES = path.join(VOICE, 'THIRD_PARTY_NOTICES-macos.md');
const INTER_LICENSE = path.join(VOICE, 'ui', 'fonts', 'Inter-LICENSE.txt');
export const MACOS = 'aarch64-apple-darwin';
const START = /<!-- rust-crates:start[^\n]*-->\n/;
const END = '<!-- rust-crates:end -->';
const LICENSE_NAME = /^(LICEN[CS]E|COPYING|COPYRIGHT|NOTICE|UNLICENSE)/;
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const readText = (file) => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trim();
// The output is parsed: CI's CARGO_TERM_COLOR=always would colour cargo tree's `(*)` even when piped, and --color wins.
function cargo(args) {
  const result = spawnSync('cargo', ['--color', 'never', ...args], { cwd: VOICE, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw new Error(`couldn't run cargo: ${result.error.message}. Rust is in ~/.cargo/bin, which is not always on PATH.`);
  if (result.status !== 0) throw new Error(`cargo ${args.join(' ')} failed with exit code ${result.status}: ${(result.stderr || '').trim()}`);
  return result.stdout;
}
// One spelling per license: Cargo accepts "MIT/Apache-2.0" and either order of a plain OR.
export function formatLicense(expression) {
  const e = expression.trim();
  if (e === '') return 'No license field (see the crate)';
  if (/\bAND\b|\(/.test(e)) return e;
  return [...new Set(e.split(/\s*\/\s*|\s+OR\s+/).filter((part) => part !== ''))].sort(compare).join(' OR ');
}
export function shippedCrates(target) {
  const out = cargo(['tree', '--locked', '-e', 'normal,no-proc-macro', '--target', target, ...CRATES.flatMap((name) => ['-p', name]), '--prefix', 'none', '-f', '{p}|{l}']);
  const crates = new Map();
  for (const raw of out.split('\n')) {
    const match = /^(\S+) v(\S+)(?: \((.+)\))?\|(.*)$/.exec(raw.replace(/ \(\*\)$/, '').trim());
    if (!match) continue;
    const [, name, version, source, license] = match;
    if (source && (source.startsWith('/') || /^[A-Za-z]:[\\/]/.test(source))) continue;
    if (source) throw new Error(`${name} ${version} comes from ${source}, not from the registry; the notices don't cover that`);
    crates.set(`${name} ${version}`, formatLicense(license));
  }
  if (crates.size === 0) throw new Error(`cargo tree listed no crates for ${target}`);
  return crates;
}
export function allCrates() {
  return [...shippedCrates(MACOS)].map(([key, license]) => ({ key, license })).sort((a, b) => compare(a.key, b.key));
}
export function crateBlock(crates) {
  let text = `\n${crates.length} crates.\n`;
  for (const license of [...new Set(crates.map((c) => c.license))].sort(compare)) {
    text += `\n### ${license}\n\n`;
    for (const crate of crates.filter((c) => c.license === license)) text += `- ${crate.key}\n`;
  }
  return `${text}\n`;
}
// The file with its generated part replaced, and whether that changed anything.
export function syncedNotices(crates) {
  const raw = fs.readFileSync(NOTICES, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const text = raw.replaceAll('\r\n', '\n');
  const start = START.exec(text);
  const end = start ? text.indexOf(END, start.index + start[0].length) : -1;
  if (!start || end < 0) throw new Error(`${NOTICES} has no rust-crates markers`);
  const updated = text.slice(0, start.index + start[0].length) + crateBlock(crates) + text.slice(end);
  return { text: updated.replaceAll('\n', eol), current: updated === text };
}
export function updateNotices() {
  const crates = allCrates();
  const { text, current } = syncedNotices(crates);
  if (!current) fs.writeFileSync(NOTICES, text);
  return { crates, changed: !current };
}
export function checkNotices() {
  const crates = allCrates();
  if (!syncedNotices(crates).current) {
    throw new Error(`The crate list in ${NOTICES} is out of date. Run node voice/scripts/notices.mjs --update and commit the change.`);
  }
  return crates;
}
function walk(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}
export function licenseTexts({ nemoDir, nemoLabel }) {
  const crates = shippedCrates(MACOS);
  const packages = new Map();
  const metadata = JSON.parse(cargo(['metadata', '--locked', '--format-version', '1', '--filter-platform', MACOS]));
  for (const pkg of metadata.packages) packages.set(`${pkg.name} ${pkg.version}`, pkg);
  let out = 'License files of the third-party code in Rukoo Voice. THIRD_PARTY_NOTICES.md summarizes them.\n';
  out += `\n==== Inter (voice/ui/fonts) ====\n\n${readText(INTER_LICENSE)}\n`;
  if (nemoDir) {
    const licenseDir = path.join(nemoDir, 'licenses');
    out += `\n==== NeMo-Speech.cpp and the libraries in its runtime (${nemoLabel}) ====\n`;
    const files = walk(licenseDir).map((file) => ({ file, name: path.relative(licenseDir, file).split(path.sep).join('/') }));
    for (const { file, name } of files.sort((a, b) => compare(a.name, b.name))) out += `\n-- ${name}\n\n${readText(file)}\n`;
  }
  for (const key of [...crates.keys()].sort(compare)) {
    const pkg = packages.get(key);
    if (!pkg) throw new Error(`cargo metadata has no package ${key}`);
    const dir = path.dirname(pkg.manifest_path);
    if (!fs.existsSync(dir)) throw new Error(`the source of ${key} isn't in ${dir}; run cargo fetch --locked`);
    const names = new Set(fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && LICENSE_NAME.test(entry.name)).map((entry) => entry.name));
    if (pkg.license_file && fs.existsSync(path.join(dir, pkg.license_file))) names.add(pkg.license_file);
    out += `\n==== ${key} (${crates.get(key)}) ====\n`;
    if (names.size === 0) out += `\nThe package has no license file. Its license is ${crates.get(key)}.\n`;
    for (const name of [...names].sort(compare)) out += `\n-- ${path.basename(name)}\n\n${readText(path.join(dir, name))}\n`;
  }
  return out;
}
function main(argv) {
  const flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`unexpected argument ${arg}`);
    const eq = arg.indexOf('=');
    if (eq > 0) flags.set(arg.slice(2, eq), arg.slice(eq + 1));
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags.set(arg.slice(2), argv[++i]);
    else flags.set(arg.slice(2), true);
  }
  if (flags.has('update')) {
    const { crates, changed } = updateNotices();
    console.log(`${changed ? 'Updated' : 'Already current:'} the crate list in ${NOTICES} (${crates.length} crates).`);
  } else if (flags.has('check')) {
    console.log(`THIRD_PARTY_NOTICES-macos.md is current (${checkNotices().length} crates).`);
  } else if (flags.has('licenses')) {
    const nemoDir = flags.get('nemo-dir');
    const text = licenseTexts({ nemoDir: typeof nemoDir === 'string' ? path.resolve(nemoDir) : null, nemoLabel: flags.get('nemo-label') || 'nemo_speech/licenses' });
    fs.writeFileSync(path.resolve(flags.get('licenses')), text);
  } else {
    throw new Error('usage: node voice/scripts/notices.mjs --check | --update | --licenses <file> [--nemo-dir <folder>]');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`notices: ${error.message}`);
    process.exitCode = 1;
  }
}
