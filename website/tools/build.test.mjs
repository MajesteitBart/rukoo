import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { buildApp, references } from './build-app.mjs';

const website = path.resolve(import.meta.dirname, '..');
async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rukoo-build-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('builds the real shell with its catalogs, executable bundles, SQLite and generated emoji data', async t => {
  const out = await temp(t);
  await buildApp({ out, log() {} });
  const read = file => fs.readFile(path.join(out, file), 'utf8');
  const html = await read('index.html');
  assert.equal(html, await fs.readFile(path.join(website, '../src/web/index.html'), 'utf8'));
  for (const asset of references(html)) await fs.access(path.join(out, asset));
  assert.match(html, /<script src="web\/bridge\.js"><\/script>\s*<script type="module" src="web-shell\.js"><\/script>/);
  assert.deepEqual((await fs.readdir(path.join(out, 'i18n'))).sort(), ['en.js', 'index.js', 'nl.js']);
  assert.ok(!(await fs.readdir(out)).includes('agent-gallery.js'));
  for (const bundle of ['web/bridge.js', 'web/argon2-worker.js']) {
    const code = await read(bundle);
    new vm.Script(code, { filename: bundle });
    assert.doesNotMatch(code, /\brequire\(["'](?:fs|path|node:sqlite|crypto|http|https)["']\)/);
  }
  const wasm = await fs.readFile(path.join(out, 'web/sql-wasm.wasm'));
  assert.ok(WebAssembly.validate(wasm));
  const data = [];
  for (const lang of ['en', 'nl']) {
    const source = await read(`emoji/data-${lang}.js`);
    const module = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
    assert.ok(module.groups.length > 1);
    assert.match(module.emoji, /😀/u);
    data.push(module.emoji);
  }
  assert.notEqual(data[0], data[1]);
  assert.match(await read('emoji/LICENSE'), /MIT License/);
});

test('the changelog builder renders published entries newest first and escapes image alt text once', async t => {
  const cwd = await temp(t);
  const entries = path.join(cwd, 'content/changelog'), images = path.join(cwd, 'site/img/changelog');
  await fs.mkdir(entries, { recursive: true });
  await fs.mkdir(images, { recursive: true });
  await fs.writeFile(path.join(images, 'sizes.json'), JSON.stringify({ screen: { w: 200, h: 100, widths: [200] } }));
  for (const [major, draft] of [[1, false], [2, false], [3, true]]) {
    const front = [`title: Release ${major}`, 'description: Changes', `date: "2026-01-0${major}"`, `version: "${major}.0.0"`,
      `release: https://github.com/MajesteitBart/rukoo/releases/tag/v${major}.0.0`, `draft: ${draft}`];
    const entry = ['---', ...front, '---', '', "![What’s new & changed](/img/changelog/screen.png)", '', '*The screen*'].join('\n');
    await fs.writeFile(path.join(entries, `release-${major}.mdx`), entry);
  }
  const build = () => execFileSync(process.execPath, [path.join(website, 'tools/build-changelog.mjs')], { cwd, stdio: 'pipe' });
  build();
  const html = await fs.readFile(path.join(cwd, 'site/changelog/index.html'), 'utf8');
  assert.deepEqual([...html.matchAll(/<h2><a [^>]+>(Release \d)<\/a>/g)].map(m => m[1]), ['Release 2', 'Release 1']);
  assert.match(html, /alt="What’s new &amp; changed"/);
  assert.match(html, /<figcaption>The screen<\/figcaption>/);
  await fs.appendFile(path.join(entries, 'release-1.mdx'), '\n<b>raw markup</b>');
  assert.throws(build, /raw HTML is not allowed/);
});
