import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { memoryStorage } from './web-test-kit.mjs';

const source = readFileSync(new URL('../../src/renderer/web-apps.js', import.meta.url), 'utf8');
const { LINKS, desktopLinks, steps, dismiss, dismissed } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

test('the setup offers download links for the device and each local download has a redirect', () => {
  const platforms = { windows: ['installer'], mac: ['macArm', 'macIntel'], linux: ['deb', 'appImage'], android: [], ios: [], other: [] };
  for (const [platform, keys] of Object.entries(platforms)) {
    assert.deepEqual(desktopLinks(platform).map(link => link.href), [...keys, 'all'].map(key => LINKS[key]), platform);
  }
  const [desktop, phone, voice] = steps('windows');
  assert.deepEqual([desktop.id, phone.id, voice.id], ['desktop', 'phone', 'voice']);
  assert.deepEqual([phone, voice].map(step => step.links[0].href), [LINKS.android, LINKS.voice]);
  const redirects = readFileSync(new URL('../site/_redirects', import.meta.url), 'utf8');
  for (const { hostname, pathname } of Object.values(LINKS).map(href => new URL(href))) {
    if (hostname === 'rukoo.io' && pathname.startsWith('/download/')) assert.match(redirects, new RegExp(`^${pathname}\\s+https://`, 'm'));
  }
});

test('the download notice remembers dismissal and works when storage is unavailable', () => {
  const storage = memoryStorage();
  assert.equal(dismissed(storage), false);
  dismiss(storage);
  assert.equal(dismissed(storage), true);
  assert.doesNotThrow(() => dismiss(null));
  assert.equal(dismissed(null), false);
});
