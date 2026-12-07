#!/usr/bin/env node
// Fetches what the speaker label tests need on macOS into --out, checking each file's size and SHA-256: the NeMo runtime (--runtime, or a local
// build checked with --nemo-dir), the Nemotron model (--model) and the AMI excerpt (--ami), all three without a switch; speaker-assets.ps1 on Windows.
// Usage:
//   node voice/scripts/speaker-assets.mjs --out tmp/speaker-assets
//   node voice/scripts/speaker-assets.mjs --out tmp/speaker-assets --nemo-dir tmp/nemo/nemo_speech
//   node voice/scripts/speaker-assets.mjs --out tmp/speaker-assets --model --ami
//
// Node's standard library only; a zip is unpacked with ditto and every file is checked against
// the manifest afterwards.

import { spawnSync } from 'node:child_process';
import { sha256File } from './lib/nemo-runtime.mjs';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// The pin of ModelSpec::nemotron(); voice-core's tests/models.rs and voice-speakers' tests/assets.rs read these three lines as written.
const NEMOTRON_URL =
  'https://huggingface.co/nvidia/Nemotron-3-Diarization/resolve/f667ed73aee57d40cc39428eb768b4fd87a0a29e/Nemotron-3-Diarization.q8_0.gguf';
const NEMOTRON_SIZE = 107012128;
const NEMOTRON_SHA256 = '08456d9e22cd9a323c0364d98375f3746d6e68507ebb705cd46438c534c7a3a1';
const VOICE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VALUES = new Map([['--out', 'out'], ['--nemo-dir', 'nemoDir']]);
const SWITCHES = new Map([['--runtime', 'runtime'], ['--model', 'model'], ['--ami', 'ami'], ['-h', 'help'], ['--help', 'help']]);
function parse(argv) {
  const options = { out: null, nemoDir: null, runtime: false, model: false, ami: false };
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    if (VALUES.has(name)) {
      if (i + 1 >= argv.length) throw new Error(`${name} needs a value`);
      options[VALUES.get(name)] = argv[(i += 1)];
    } else if (SWITCHES.has(name)) options[SWITCHES.get(name)] = true;
    else throw new Error(`unknown argument ${name}`);
  }
  if (!options.help && !options.out) throw new Error('--out is required');
  if (!options.runtime && !options.model && !options.ami && !options.help) Object.assign(options, { runtime: true, model: true, ami: true });
  return options;
}
function usage() {
  const text = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const start = text.indexOf('// Usage:');
  return text.slice(start, text.indexOf('\n\n', start)).split('\n').map((line) => line.replace(/^\/\/ ?/, '')).join('\n'); // up to the header's blank line
}
const pinned = (path, size, sha256) => existsSync(path) && statSync(path).isFile() && statSync(path).size === size && sha256File(path) === sha256.toLowerCase();
async function fetchPinned(url, path, size, sha256) {
  const name = basename(path);
  if (pinned(path, size, sha256)) return console.log(`  ${name} is there`);
  mkdirSync(dirname(path), { recursive: true });
  const part = `${path}.part`;
  for (let attempt = 1; ; attempt += 1) {
    console.log(`  ${name}: downloading ${size.toLocaleString('en')} bytes`);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
      writeFileSync(part, Buffer.from(await response.arrayBuffer()));
      break;
    } catch (error) {
      if (attempt >= 3) throw new Error(`could not download ${url}: ${error.message}`);
      await new Promise((done) => setTimeout(done, 5000 * attempt));
    }
  }
  const reject = (what) => {
    rmSync(part, { force: true });
    throw new Error(`${url} has ${what}`);
  };
  const got = statSync(part).size;
  if (got !== size) reject(`${got} bytes instead of ${size}`);
  const hash = sha256File(part);
  if (hash !== sha256.toLowerCase()) reject(`SHA-256 ${hash} instead of ${sha256}`);
  rmSync(path, { force: true });
  renameSync(part, path);
}
function listFiles(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(join(dir, entry.name), name) : [name];
  });
}
function runtimeProblem(manifest, target, dir) {
  const runtimePath = join(dir, 'runtime.json');
  if (!existsSync(runtimePath)) return 'runtime.json is missing';
  let runtime;
  try {
    runtime = JSON.parse(readFileSync(runtimePath, 'utf8'));
  } catch (error) {
    return `runtime.json is not JSON: ${error.message}`;
  }
  if (runtime.name !== manifest.name || runtime.commit !== manifest.commit) return `runtime.json describes ${runtime.name}`;
  if (runtime.target && runtime.target !== target.key) return `runtime.json is a ${runtime.target} build`;
  const files = target.pinned && target.pinned.length ? target.pinned : runtime.files;
  if (!Array.isArray(files) || files.length === 0) return 'runtime.json lists no files';
  const expected = new Set(['runtime.json']);
  for (const file of files) {
    expected.add(file.path);
    if (!pinned(join(dir, file.path), file.size, file.sha256)) return `${file.path} is missing or differs`;
  }
  const extra = listFiles(dir).filter((path) => !expected.has(path));
  return extra.length ? `it also holds ${extra.join(', ')}` : null;
}
function unpack(zip, destination) {
  const result = spawnSync('ditto', ['-x', '-k', zip, destination], { stdio: 'inherit' });
  if (result.error) throw new Error(`could not run ditto: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`ditto exited with ${result.status}`);
}
async function main() {
  const options = parse(process.argv.slice(2));
  if (options.help) return console.log(usage());
  const out = resolve(options.out);
  mkdirSync(out, { recursive: true });
  const variables = [];
  const key = process.platform === 'darwin' && process.arch === 'arm64' ? 'macos-aarch64' : null;
  let manifest = null;
  let target = null;
  if (options.runtime || options.nemoDir) {
    if (!key) {
      throw new Error(`this script fetches the macOS NeMo runtime, which runs on Apple Silicon, not on ${process.platform}/${process.arch}; on Windows use speaker-assets.ps1`);
    }
    manifest = JSON.parse(readFileSync(join(VOICE, 'nemo-runtime', 'manifest-macos.json'), 'utf8'));
    if (manifest.format !== 1 || manifest.target !== key) throw new Error(`voice/nemo-runtime/manifest-macos.json isn't the ${key} manifest`);
    target = { key, pinned: manifest.files ?? [], archive: manifest.archive ?? null };
  }
  if (options.nemoDir) {
    const dir = resolve(options.nemoDir);
    console.log(`Runtime in ${dir}`);
    const problem = runtimeProblem(manifest, target, dir);
    if (problem) throw new Error(`${dir} is not the runtime the manifest pins: ${problem}`);
    console.log(`  ${target.pinned.length || listFiles(dir).length - 1} files checked`);
    variables.push(['RUKOO_VOICE_TEST_NEMO_DIR', dir]);
  } else if (options.runtime) {
    console.log(`Runtime ${manifest.name} (${key})`);
    if (!target.archive) {
      console.log('  not published yet: voice/nemo-runtime/manifest-macos.json has no archive, so the runtime is skipped. ' +
        'Point --nemo-dir at a local build instead (voice/nemo-runtime/README.md).');
    } else {
      const dir = join(out, 'nemo_speech');
      const { url, size, sha256 } = target.archive;
      const zip = join(out, url.slice(url.lastIndexOf('/') + 1));
      if (existsSync(dir) && runtimeProblem(manifest, target, dir) === null) console.log('  nemo_speech is there');
      else {
        await fetchPinned(url, zip, size, sha256);
        const staging = `${dir}.staging`;
        rmSync(staging, { recursive: true, force: true });
        unpack(zip, staging);
        const problem = runtimeProblem(manifest, target, staging);
        if (problem) {
          rmSync(staging, { recursive: true, force: true });
          throw new Error(`the runtime archive doesn't match voice/nemo-runtime/manifest-macos.json: ${problem}`);
        }
        rmSync(dir, { recursive: true, force: true });
        renameSync(staging, dir);
        console.log('  nemo_speech checked');
      }
      variables.push(['RUKOO_VOICE_TEST_NEMO_DIR', dir]);
    }
  }
  if (options.model) {
    console.log('Nemotron 3 Diarization');
    const gguf = join(out, 'nemotron', 'Nemotron-3-Diarization.q8_0.gguf');
    await fetchPinned(NEMOTRON_URL, gguf, NEMOTRON_SIZE, NEMOTRON_SHA256);
    variables.push(['RUKOO_VOICE_TEST_NEMOTRON', gguf]);
  }
  if (options.ami) {
    const fixtures = JSON.parse(readFileSync(join(VOICE, 'fixtures', 'ami', 'manifest.json'), 'utf8'));
    console.log('AMI meeting excerpt');
    const dir = join(out, 'ami');
    for (const file of fixtures.files) await fetchPinned(`${fixtures.source}${file.name}`, join(dir, file.name), file.size, file.sha256);
    variables.push(['RUKOO_VOICE_TEST_AMI', dir]);
  }
  console.log('');
  for (const [name, value] of variables) console.log(`${name}=${value}`);
}
main().catch((error) => {
  console.error(`speaker-assets: ${error.message}`);
  process.exitCode = 1;
});
