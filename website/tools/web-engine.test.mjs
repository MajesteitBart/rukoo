import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { buildEngine, root } from './web-test-kit.mjs';

const rel = (file) => path.relative(root, path.resolve(root, file)).replaceAll('\\', '/');
const entryPoints = [path.join(root, 'src/web/engine/index.js')];
const engineBuild = await buildEngine({ absWorkingDir: root, entryPoints, format: 'iife', globalName: 'RukooWebEngine', metafile: true });
const engineText = engineBuild.outputFiles[0].text;

test('the engine bundles src/main/workspaces with nothing of Node left, and packages only from website/', async () => {
  const inputs = Object.keys(engineBuild.metafile.inputs).map(rel);
  // One source of truth: the desktop's files, storage and sync code are in the bundle, with the web's stand-ins.
  const own = ['files', 'store', 'sync', 'wire'].map(name => `src/main/workspaces/${name}.js`);
  const shims = ['fs', 'fs-promises', 'vfs', 'os', 'stream', 'http', 'path', 'events', 'crypto', 'buffer', 'i18n'];
  const stand = ['sqlite.js', 'websocket.js', 'shims/account-client.js', ...shims.map((s) => `shims/${s}.js`)];
  for (const file of [...own, 'src/main/files.js', ...stand.map((f) => `src/web/engine/${f}`)]) {
    assert.ok(inputs.includes(file), `${file} is bundled`);
  }
  // The catalogs come from the page's scripts, and Node's HTTP client never comes along.
  for (const file of ['src/i18n/index.js', 'src/i18n/en.js', 'src/i18n/nl.js', 'src/main/account/client.js']) {
    assert.ok(!inputs.includes(file), `${file} is not bundled`);
  }
  assert.ok(!engineText.includes('errors.invite.unreadable'), 'no catalog text in the bundle');
  const names = builtinModules.map((m) => m.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|');
  assert.equal(new RegExp(String.raw`\brequire\(\s*["'](?:node:)?(?:${names}|sqlite)["']\s*\)`).exec(engineText), null);
  assert.ok(!engineText.includes('Dynamic require of'), "no require esbuild couldn't bundle");
  assert.ok(!/\bprocess\.(env|platform)\b/.test(engineText), 'process.env.SEM_TRACE and process.platform are defined away');
  // A bare import comes from website/node_modules only, though hash-wasm is in the root's node_modules too.
  const contents = "require('hash-wasm'); require('sql.js/dist/sql-wasm-browser.js');";
  const stdin = { contents, resolveDir: path.join(root, 'src/web'), sourcefile: 'bare.js' };
  const bare = await buildEngine({ absWorkingDir: root, stdin, format: 'iife', metafile: true });
  const packages = [...inputs, ...Object.keys(bare.metafile.inputs).map(rel)].filter((f) => f.includes('node_modules/'));
  assert.ok(packages.some((f) => f.startsWith('website/node_modules/hash-wasm/')));
  assert.ok(packages.includes('website/node_modules/sql.js/dist/sql-wasm-browser.js'));
  assert.deepEqual(packages.filter((f) => !f.startsWith('website/node_modules/')), []);
  // A translation catalog is a classic script of the page: importing one fails the build.
  const catalog = { contents: "require('./src/i18n/en.js');", resolveDir: root, sourcefile: 'catalog.js' };
  await assert.rejects(buildEngine({ stdin: catalog, format: 'iife' }), /translation catalog/);
});
