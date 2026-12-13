// Shared by the tests of the browser app's code (tools/web-*.test.mjs): the repository's paths, a wait, storage in
// memory, and modules of the chat engine bundled as the browser build bundles them (src/web/build-options.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';
import { webEngineOptions, sqlWasm } from '../../src/web/build-options.mjs';

export const root = path.resolve(import.meta.dirname, '..', '..');
export const websiteDir = path.join(root, 'website');
export const require = createRequire(import.meta.url);
export const wasmBinary = fs.readFileSync(sqlWasm({ websiteDir }).from);

export async function until(check, ms = 15000, what = 'the condition') {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out after ${ms} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export function memoryStorage() {
  const map = new Map();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key)
  };
}

// esbuild with the engine's options (its stand-ins for Node), writing nothing.
export const buildEngine = (options) =>
  esbuild.build({ ...webEngineOptions({ root, websiteDir }), write: false, logLevel: 'silent', ...options });

// The modules ({ name: path from the repository }) bundled for the browser as CommonJS and loaded in this process,
// after the page's i18n, which the bundle reads instead of bundling its own; a bundled sqlite is started on sql.js.
export async function loadBundled(modules) {
  const entries = Object.entries(modules).map(([name, file]) => `${name}: require('${file}')`);
  const contents = `module.exports = { ${entries.join(', ')} };`;
  const result = await buildEngine({ stdin: { contents, resolveDir: root, sourcefile: 'entry.js' }, format: 'cjs' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rukoo-web-'));
  const file = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(file, result.outputFiles[0].text);
  globalThis.RukooI18n ??= require('../../src/i18n/index.js');
  try {
    const loaded = require(file);
    if (loaded.sqlite) await loaded.sqlite.init({ wasmBinary });
    return loaded;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
