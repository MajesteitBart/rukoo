// The formatting bar over selected text (composer.js placeFloatBar): above the selection, except where that would
// cross the top of the text and cover Subject, as on the first line of a reply. Then it goes below the
// selection. In the editor in the reading pane and in a compose window: the real app with a throwaway profile and the
// demo account.
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { tempDir, removeDir } = require('../tmp');
const { closeApp } = require('./close');

let app;
let win;
let dataDir;

test.beforeEach(async () => {
  dataDir = tempDir('rukoo-compose-floatbar-e2e-');
  fs.mkdirSync(path.join(dataDir, 'data'));
  fs.writeFileSync(path.join(dataDir, 'data', 'settings.json'), JSON.stringify({ language: 'en' }));
  const env = { ...process.env, SEM_DATA_DIR: dataDir, SEM_HIDDEN: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: ['.'], cwd: path.join(__dirname, '..', '..'), env });
  win = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 950));
  await win.waitForSelector('.provider-grid');
  await win.click('[data-s="demo"]');
  await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
});

test.afterEach(async () => {
  await closeApp(app);
  removeDir(dataDir);
});

const FIRST = 'Hi Sanne, Thursday at ten works for me.';
const LATER = 'I read the proposal and have two questions.';

// Selects words in the text with a DOM range, as a drag would, and gives back where the selection is on screen.
const select = (page, words) =>
  page.evaluate((words) => {
    const editor = document.querySelector('.composer .editor');
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && !node.textContent.includes(words)) node = walker.nextNode();
    const at = node.textContent.indexOf(words);
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + words.length);
    editor.focus();
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    const r = range.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, editorTop: editor.getBoundingClientRect().top };
  }, words);

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// Writes a first line and a few more, then checks the bar for a selection on the first line and on a later one.
async function checkBar(page) {
  const editor = page.locator('.composer .editor');
  await editor.click();
  // The caret at the start of the text: the reply's empty first line, above any signature.
  await page.evaluate(() => {
    const range = document.createRange();
    range.setStart(document.querySelector('.composer .editor').firstChild, 0);
    range.collapse(true);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.keyboard.type(FIRST);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
  await page.keyboard.type(LATER);
  const bar = page.locator('.composer .float-bar');
  const subject = page.locator('.composer .field:has(#subject)');

  // The first line: the bar would cover Subject above it, so it goes below the selection, inside the text.
  const first = await select(page, 'works for me');
  expect(first.top - first.editorTop).toBeLessThan(12);
  await expect(bar).toBeVisible();
  const below = await bar.boundingBox();
  expect(overlaps(below, await subject.boundingBox())).toBe(false);
  expect(below.y).toBeGreaterThanOrEqual(first.bottom);
  expect(below.y).toBeGreaterThanOrEqual(first.editorTop);
  // Inside the composer from side to side, as before.
  const box = await page.locator('.composer').boundingBox();
  expect(below.x).toBeGreaterThanOrEqual(box.x);
  expect(below.x + below.width).toBeLessThanOrEqual(box.x + box.width);

  // Lines further down have room above them: the bar stays above the selection there.
  const later = await select(page, 'two questions');
  await expect.poll(async () => (await bar.boundingBox()).y).toBeLessThan(later.top);
  const above = await bar.boundingBox();
  expect(above.y + above.height).toBeLessThanOrEqual(later.top);
  expect(above.y).toBeGreaterThanOrEqual(later.editorTop);
  expect(overlaps(above, await subject.boundingBox())).toBe(false);
}

test('a selection on the first line of a reply gets the formatting bar below it, clear of Subject', async () => {
  await win.locator('.item', { hasText: 'Sanne de Vries' }).first().click();
  await win.click('[data-reader="reply"]');
  await expect(win.locator('.composer [data-field="subject"]')).toHaveValue('Re: Call on Thursday');
  await checkBar(win);
});

test('in a compose window the formatting bar stays clear of Subject too', async () => {
  await win.locator('.item', { hasText: 'Sanne de Vries' }).first().click();
  await win.click('[data-reader="reply"]');
  await win.waitForSelector('.composer .editor');
  const [compose] = await Promise.all([app.waitForEvent('window'), win.click('.composer [data-c="popout"]')]);
  compose.on('dialog', () => {});
  await compose.waitForSelector('.composer .editor');
  await expect(compose.locator('.composer [data-field="subject"]')).toHaveValue('Re: Call on Thursday');
  await checkBar(compose);
});
