import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import * as esbuild from 'esbuild';
import { webBuildOptions } from '../../src/web/build-options.mjs';
import { memoryStorage, require, root, websiteDir } from './web-test-kit.mjs';

const { createJoin } = require('../../src/web/join.js');
const server = 'https://rukoo.example';
const workspace = 'w_' + 'W'.repeat(22), secret = 's'.repeat(43);

test('an invitation leaves the address bar, survives reload in its tab, and can be claimed once', () => {
  const storage = memoryStorage(), replaced = [];
  const open = (hash, store = storage) => createJoin({
    location: { origin: server, pathname: '/app/', search: '?lang=nl', hash }, storage: store,
    history: { replaceState: (_, __, path) => replaced.push(path) }
  });
  const first = open(`#w=${workspace}&i=${secret}`);
  assert.equal(first.found.link, `${server}/join#w=${workspace}&i=${secret}`);
  assert.deepEqual(replaced, ['/app/?lang=nl']);
  assert.equal(open('', memoryStorage()).peek(), null);
  assert.deepEqual(open('').take(), first.found);
  assert.equal(open('').peek(), null);
  assert.equal(open('#w=incomplete&i=bad').found, null);
  assert.deepEqual(replaced, ['/app/?lang=nl', '/app/?lang=nl']);
});

test('the built bridge installs a frozen web API even when the browser lacks a required feature', async () => {
  const [bridge] = webBuildOptions({ root, websiteDir, outdir: websiteDir });
  const built = await esbuild.build({ ...bridge, write: false, logLevel: 'silent' });
  const script = built.outputFiles.find(file => file.path.endsWith('bridge.js')).text;
  const context = vm.createContext({ TextEncoder, TextDecoder, URL, console: { warn() {} } });
  vm.runInContext('delete String.prototype.isWellFormed', context);
  vm.runInContext(script, context);
  const mail = context.mail;
  assert.equal(Object.isFrozen(mail), true);
  assert.deepEqual(Object.keys(mail).sort(), ['call', 'invoke', 'on', 'pathForFile', 'platform']);
  assert.equal(mail.platform, 'web');
  assert.equal((await mail.invoke('chatState')).code, 'browser_old');
  await assert.rejects(mail.call('chatState'), /browser|Rukoo/i);
});
