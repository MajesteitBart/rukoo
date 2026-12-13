// What voice/nemo-runtime/manifest-macos.json pins and how the macOS packaging checks it: which folder holds exactly the
// pinned files, where the pins come from and which archive URLs may be downloaded. voice-core checks the same pins.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export const NEMO_TARGET = 'macos-aarch64';
export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
export function listFiles(dir) {
  const found = [];
  const walk = (next, prefix) => {
    for (const entry of fs.readdirSync(next, { withFileTypes: true })) {
      const full = path.join(next, entry.name);
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, name);
      else if (entry.isFile()) found.push(name);
      else throw new Error(`${full} is not a regular file or a folder`);
    }
  };
  walk(dir, '');
  return found.sort();
}
export function readRuntimeManifest(file) {
  let pins;
  try {
    pins = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file} isn't a runtime manifest: ${error.message}`);
  }
  if (pins.format !== 1) throw new Error(`${file} is format ${pins.format}, not format 1`);
  if (pins.target !== NEMO_TARGET) throw new Error(`${file} pins no ${NEMO_TARGET} runtime`);
  return { path: file, pins, entry: pins };
}
// Why a runtime folder doesn't match the manifest, or null. The pinned list decides the hashes, not runtime.json's own.
export function pinnedFolderProblem(manifest, dir) {
  const runtimePath = path.join(dir, 'runtime.json');
  if (!fs.existsSync(runtimePath)) return 'runtime.json is missing';
  let runtime;
  try {
    runtime = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
  } catch (error) {
    return `runtime.json is not JSON: ${error.message}`;
  }
  if (runtime.name !== manifest.pins.name || runtime.commit !== manifest.pins.commit) return `runtime.json describes ${runtime.name} at ${runtime.commit}`;
  const expected = new Set(['runtime.json']);
  for (const file of manifest.entry.files) {
    expected.add(file.path);
    const full = path.join(dir, file.path);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return `${file.path} is missing`;
    if (fs.statSync(full).size !== file.size || sha256File(full) !== `${file.sha256}`.toLowerCase()) return `${file.path} differs from ${manifest.path}`;
  }
  const extra = listFiles(dir).filter((name) => !expected.has(name));
  return extra.length ? `it also holds ${extra.join(', ')}` : null;
}
// Why an archive URL can't be downloaded, or null: https: only, plus file: and http://127.0.0.1 for a --runtime-manifest.
export function archiveUrlProblem(url, { local = false, final = false } = {}) {
  if (url.protocol === 'https:') return null;
  if (local && (url.protocol === 'file:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))) return null;
  const allowed = local ? 'https:, or file: and http://127.0.0.1 for a --runtime-manifest test package' : 'https:';
  return `the runtime archive URL ${final ? 'redirects to' : 'is'} ${url.href}, but a ${local ? '--runtime-manifest' : 'committed manifest'} archive has to be ${allowed}`;
}
