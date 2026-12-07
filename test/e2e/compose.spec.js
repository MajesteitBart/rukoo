'use strict';
const { test, expect, launchElectron, firstWindow, chooseDemo, writeSettings, closeApp, english, kill } = require('./helpers');

test.describe("Message and draft windows", () => {
  const fs = require('fs');
  const path = require('path');
  const { seed } = require('../../src/main/demo');
  let app;
  let win;
  let dataDir;

  test.beforeEach(async ({ profile }) => {
    dataDir = profile;
    // Keep the existing Dutch interaction suite as coverage for the supported Dutch locale.
    writeSettings(dataDir, { language: 'nl' });
    // A demo account made in Dutch gets Dutch sample mail. These tests name the English sample mail, so the profile
    // starts with it, like a profile made in English and then switched to Dutch.
    fs.writeFileSync(path.join(dataDir, 'data', 'demo-server.json'), JSON.stringify(seed(Date.now(), 'en')));
    app = await launchElectron(dataDir);
    win = await firstWindow(app, [1500, 950]);
    await chooseDemo(win);
  });

  test.afterEach(() => closeApp(app));
  const item = (text) => win.locator('.item', { hasText: text }).first();

  async function composer(trigger) {
    await trigger();
    await win.waitForSelector('.composer .editor');
    return win;
  }

  const composerGone = () => expect(win.locator('.composer')).toHaveCount(0, { timeout: 10000 });

  test('compose and send to self delivers to the inbox and Verzonden', async () => {
    const c = await composer(() => win.click('[data-action="compose"]'));
    await expect(c.locator('.composer .from-static')).toContainText('demo@example.com');
    await c.fill('[data-rinput="to"]', 'demo@example.com');
    await c.keyboard.press('Enter');
    await expect(c.locator('[data-rfield="to"] .recipient')).toHaveCount(1);
    await c.fill('[data-field="subject"]', 'Hello from Windows');
    await c.click('.editor');
    await c.keyboard.type('This is a test.');
    await c.click('[data-c="send"]');
    await composerGone();
    await expect(win.locator('#toast')).toContainText('verzonden');
    await expect(item('Hello from Windows')).toBeVisible({ timeout: 10000 });
    await item('Hello from Windows').click();
    await expect(win.frameLocator('.mail-frame').locator('body')).toContainText('This is a test.');
    await expect(win.frameLocator('.mail-frame').locator('body')).not.toContainText('Verzonden vanaf mijn pc');
    await win.click('[data-view="sent"]');
    await expect(item('Hello from Windows')).toBeVisible();
  });

  test('the shared editor formats text and inserts links inline and in a compose window, then reopens the saved draft', async () => {
    await composer(() => win.click('[data-action="compose"]'));
    await win.locator('.composer [data-field="subject"]').fill('Shared editor draft');
    const format = async (page, text, command, href) => {
      const editor = page.locator('.composer .editor');
      await editor.fill(text);
      await editor.press('ControlOrMeta+a');
      await page.locator(`.float-bar [data-cmd="${command}"]`).click();
      await editor.press('ControlOrMeta+k');
      await page.locator('.link-pop [data-f="url"]').fill(href);
      await page.locator('.link-pop [data-a="apply"]').click();
      await expect(editor.locator('a')).toHaveAttribute('href', href);
      expect(await editor.locator('*').evaluateAll((els, command) => els.some((el) => command === 'bold' ? Number(getComputedStyle(el).fontWeight) >= 600 : getComputedStyle(el).fontStyle === 'italic'), command)).toBe(true);
    };
    await format(win, 'Inline formatting', 'bold', 'https://example.com/inline');
    const [popup] = await Promise.all([app.waitForEvent('window'), win.click('[data-c="popout"]')]);
    await popup.waitForSelector('.composer .editor');
    await expect(popup.locator('.editor a')).toHaveAttribute('href', 'https://example.com/inline');
    await format(popup, 'Window formatting', 'italic', 'https://example.com/window');
    await popup.locator('.editor').press('Control+s');
    await expect(popup.locator('.composer')).toHaveAttribute('data-dirty', 'false');
    await popup.close();
    await win.click('[data-view="drafts"]');
    await item('Shared editor draft').click();
    await win.locator('[data-reader="edit"]').click();
    await expect(win.locator('.composer .editor a')).toHaveAttribute('href', 'https://example.com/window');
    expect(await win.locator('.composer .editor *').evaluateAll((els) => els.some((el) => getComputedStyle(el).fontStyle === 'italic'))).toBe(true);
  });

  test('a reopened draft keeps its attachment', async () => {
    await item('Sanne de Vries').click();
    const c = await composer(() => win.click('[data-reader="forward"]'));
    await c.fill('[data-rinput="to"]', 'joris@example.com');
    // Enter commits the address; Escape would first close the suggestions.
    await c.keyboard.press('Enter');
    await expect(c.locator('[data-rfield="to"] .recipient')).toHaveCount(1);
    await c.keyboard.press('Escape');
    await c.click('.scrim .buttons button:text-is("Opslaan")');
    await composerGone();
    await win.click('[data-view="drafts"]');
    await item('Fwd: Call on Thursday').click();
    const again = await composer(() => win.click('[data-reader="edit"]'));
    await expect(again.locator('.compose-attachments')).toContainText('Proposal-v3.pdf');
  });
});

test.describe("Links and images", () => {
  const fs = require('fs');
  const path = require('path');
  let app;
  let win;
  const NATURAL = { width: 800, height: 400 };

  test.beforeEach(async ({ desktop }) => {
    ({ app, win } = desktop);
    const { dataDir } = desktop;
    // The file picker answers with a picture made here, without opening.
    const file = path.join(dataDir, 'picture.png');
    const png = await app.evaluate(({ nativeImage }, { width, height }) => {
      const pixels = Buffer.alloc(width * height * 4);
      for (let i = 0; i < pixels.length; i += 4) pixels.writeUInt32BE(i % (width * 4) < width * 2 ? 0x3366ccff : 0xcc8833ff, i);
      return nativeImage.createFromBitmap(pixels, { width, height }).toPNG().toString('base64');
    }, NATURAL);
    fs.writeFileSync(file, Buffer.from(png, 'base64'));
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, file);
  });
  const editor = (page) => page.locator('.editor');

  const image = (page) => page.locator('.editor img');
  const action = (page, name) => page.locator(`.img-bubble [data-a="${name}"]`);

  const size = (page) => image(page).evaluate((img) => ({ attr: img.getAttribute('width'), shown: Math.round(img.getBoundingClientRect().width), ratio: Math.round((img.getBoundingClientRect().width / img.getBoundingClientRect().height) * 10) / 10 }));

  async function insertImage(page) {
    await page.click('.editor');
    await page.keyboard.type('Above the picture.');
    await page.keyboard.press('Enter');
    await page.click('[data-c="image"]');
    await expect(image(page)).toHaveCount(1);
    await expect.poll(() => image(page).evaluate((img) => img.naturalWidth)).toBe(NATURAL.width);
  }

  english('a draft keeps the size of its image when it is saved, closed and opened again, and the reader shows it at that size', async () => {
    await win.click('[data-action="compose"]');
    await win.waitForSelector('.composer .editor');
    await win.locator('.composer [data-field="subject"]').fill('A sized picture');
    await insertImage(win);
    await image(win).click();
    await action(win, 'small').click();
    await expect.poll(() => size(win)).toEqual({ attr: '200', shown: 200, ratio: 2 });
    await win.keyboard.press('ControlOrMeta+s');
    await expect(win.locator('.composer')).toHaveAttribute('data-dirty', 'false');
    await win.locator('.composer [data-c="close"]').click();
    await expect(win.locator('.composer')).toHaveCount(0);

    await win.click('[data-view="drafts"]');
    await win.locator('.item', { hasText: 'A sized picture' }).first().click();
    // The reader shows it at that size too.
    const shown = win.frameLocator('.mail-frame').locator('img');
    await expect.poll(() => shown.evaluate((img) => Math.round(img.getBoundingClientRect().width))).toBe(200);
    await win.locator('[data-reader="edit"]').click();
    await win.waitForSelector('.composer .editor');
    await expect.poll(() => size(win)).toEqual({ attr: '200', shown: 200, ratio: 2 });
    // The reopened image sizes like a new one.
    await image(win).click();
    await expect(action(win, 'small')).toHaveAttribute('aria-pressed', 'true');
    await action(win, 'fit').click();
    await expect.poll(() => size(win)).toEqual({ attr: '560', shown: 560, ratio: 2 });
    const stored = await editor(win).evaluate((e) => e.innerHTML);
    expect(stored).not.toMatch(/img-frame|img-handle|img-bubble/);
  });
});

test.describe("Signature", () => {
  let app;
  let win;

  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  const SIGNATURE =
    `<table cellpadding="0"><tr><td style="padding-right:10px"><img src="${PNG}" alt="Logo" width="32" height="32"></td>` +
    '<td><b style="color:#1c2340">Demo Sender</b><br><span style="color:#6b7280">Customer success</span><br>' +
    '<a href="https://example.com/team">example.com/team</a></td></tr></table>';

  test.beforeEach(async ({ desktop }) => { ({ app, win } = desktop); });
  const item = (text) => win.locator('.item', { hasText: text }).first();

  async function setSettings(patch) {
    await win.evaluate((p) => window.mail.call('updateSettings', p), patch);
    await win.reload();
    await expect(win.locator('.item').first()).toBeVisible({ timeout: 15000 });
  }

  const setSignature = (html) => setSettings({ signatureHtml: html });

  async function expectSignature(editor) {
    const sig = editor.locator('.signature');
    await expect(sig.locator('b')).toHaveText('Demo Sender');
    await expect(sig.locator('b')).toHaveCSS('color', 'rgb(28, 35, 64)');
    await expect(sig.locator('a[href="https://example.com/team"]')).toHaveText('example.com/team');
    await expect(sig.locator('img[alt="Logo"]')).toHaveAttribute('src', /^data:image\/png;base64,/);
    expect(await sig.locator('img').evaluate((img) => img.complete && img.naturalWidth)).toBe(1);
  }

  test('the signature is formatted in new mail, replies, forwards and the compose window', async () => {
    await setSignature(SIGNATURE);
    const editor = win.locator('.composer .editor');
    await win.click('[data-action="compose"]');
    await expectSignature(editor);
    await win.keyboard.press('Escape');
    await expect(win.locator('.composer')).toHaveCount(0);

    await item('Sanne de Vries').click();
    await win.click('[data-reader="reply"]');
    await expectSignature(editor);
    await win.keyboard.press('Escape');
    await win.click('[data-reader="forward"]');
    await expectSignature(editor);
    const [popped] = await Promise.all([app.waitForEvent('window'), win.click('[data-c="popout"]')]);
    await popped.waitForSelector('.compose .editor');
    await expectSignature(popped.locator('.compose .editor'));
  });
});

test.describe("Drop attachments", () => {
  let app;
  let win;

  test.beforeEach(async ({ desktop }) => { ({ app, win } = desktop); });

  const dropFiles = (page, files) =>
    page.evaluate((files) => {
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(new File([f.size ? new Uint8Array(f.size) : f.text], f.name, { type: 'text/plain' }));
      const composer = document.querySelector('.composer');
      composer.querySelector('.editor').dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
      composer.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, files);

  const sentAttachments = (subject) =>
    app.evaluate(async (_e, subject) => {
      const engine = global.__semEngine;
      const id = engine.accounts[0].id;
      await engine.syncAccount(id);
      const copy = engine.listMessages({ scope: id, view: 'sent' }).find((m) => m.subject === subject);
      if (!copy) return null;
      const full = await engine.getMessage(copy.id);
      return Promise.all(full.attachments.map(async (a) => [a.filename, (await engine.attachment(copy.id, a.index)).content.toString()]));
    }, subject);

  async function address(page, subject) {
    await page.locator('[data-rinput="to"]').fill('demo@example.com');
    await page.locator('[data-rinput="to"]').press('Enter');
    await page.locator('[data-field="subject"]').fill(subject);
  }

  test('a file without a path on disk dropped on the composer is attached and goes with the email, inline and in the compose window', async () => {
    await win.click('[data-action="compose"]');
    await win.waitForSelector('.composer .editor');
    await dropFiles(win, [{ name: 'note.txt', text: 'Notes from the call' }]);
    await expect(win.locator('.composer .att-chip .n')).toHaveText(['note.txt']);
    await expect(win.locator('.composer')).toHaveAttribute('data-dirty', 'true');
    await address(win, 'Dropped inline');
    await win.click('.composer [data-c="send"]');
    await expect(win.locator('.composer')).toHaveCount(0, { timeout: 10000 });
    await expect.poll(() => sentAttachments('Dropped inline')).toEqual([['note.txt', 'Notes from the call']]);
    const [compose] = await Promise.all([app.waitForEvent('window'), win.evaluate(() => window.mail.call('openCompose', { mode: 'new' }))]);
    await compose.waitForSelector('.compose .editor');
    await dropFiles(compose, [{ name: 'agenda.txt', text: 'Agenda for Thursday' }, { name: 'list.txt', text: 'Three items' }]);
    await expect(compose.locator('.att-chip .n')).toHaveText(['agenda.txt', 'list.txt']);
    await address(compose, 'Dropped in a window');
    await Promise.all([compose.waitForEvent('close'), compose.click('[data-c="send"]')]);
    await expect.poll(() => sentAttachments('Dropped in a window')).toEqual([
      ['agenda.txt', 'Agenda for Thursday'],
      ['list.txt', 'Three items']
    ]);
  });
});

test.describe("Mention a recipient", () => {
  const { tempDir, removeDir } = require('../tmp');
  let app;
  let win;
  let dataDir;

  async function launch(language = null) {
    dataDir = tempDir('sem-e2e-');
    if (language) {
      writeSettings(dataDir, { language });
    }
    app = await launchElectron(dataDir);
    win = await firstWindow(app, [1500, 950]);
    await chooseDemo(win);
  }

  test.afterEach(async () => {
    await closeApp(app);
    removeDir(dataDir);
  });
  const names = (page) => page.locator('.mention-suggest [role="option"] .mention-name');

  const chips = (page, field) => page.locator(`[data-rfield="${field}"] .recipient`);
  const mentions = (page) => page.locator('.composer .editor a.mention');

  async function newMessage() {
    await win.click('[data-action="compose"]');
    await win.waitForSelector('.composer .editor');
  }

  async function addRecipient(page, field, address, name) {
    if (field !== 'to') await page.click(`[data-c="${field}"]`);
    const input = page.locator(`[data-rinput="${field}"]`);
    await input.fill(address);
    await expect(page.locator(`[data-rfield="${field}"] .suggest [role="option"]`).first()).toContainText(address);
    await expect(input).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(chips(page, field).last()).toHaveText(name);
    await expect(input).toHaveValue('');
  }

  test('someone not on the email yet goes to Cc; Backspace takes the mention off and leaves them there', async () => {
    await launch();
    await newMessage();
    await addRecipient(win, 'to', 'joris@example.com', 'Joris Bakker');
    await win.click('.composer .editor');
    await win.keyboard.type('Hello @vande');
    await expect(names(win)).toHaveText(['Vandebron']);
    await expect(win.locator('.mention-suggest .mention-tag')).toHaveCount(0);
    await expect(win.locator('.mention-suggest .mention-hint')).toHaveText("People who aren't on the email yet go to Cc");
    await expect(win.locator('.mention-suggest [role="option"]').first()).toHaveAttribute('aria-label', 'Vandebron, support@vandebron.nl, Adds to Cc');
    // Tab picks, like Enter.
    await win.keyboard.press('Tab');
    await expect(mentions(win)).toHaveText(['@Vandebron']);
    await expect(win.locator('[data-rfield="cc"]')).toBeVisible();
    await expect(chips(win, 'cc')).toHaveText(['Vandebron']);
    await expect(win.locator('#toast')).toHaveText('Vandebron added to Cc');
    await expect(win.locator('.composer .editor')).toBeFocused();

    // Joris is in To: the mention goes in, the recipients stay.
    await win.keyboard.type('and @jor');
    await expect(win.locator('.mention-suggest .mention-tag')).toHaveText(['To']);
    await win.keyboard.press('Enter');
    await expect(mentions(win)).toHaveText(['@Vandebron', '@Joris Bakker']);
    await expect(chips(win, 'to')).toHaveText(['Joris Bakker']);
    await expect(chips(win, 'cc')).toHaveText(['Vandebron']);

    // The space after the mention, then the mention in one go. Ctrl+Z brings it back.
    await win.keyboard.press('Backspace');
    await win.keyboard.press('Backspace');
    await expect(mentions(win)).toHaveText(['@Vandebron']);
    await expect(chips(win, 'to')).toHaveText(['Joris Bakker']);
    await win.keyboard.press('ControlOrMeta+z');
    await expect(mentions(win)).toHaveText(['@Vandebron', '@Joris Bakker']);
    await expect(mentions(win).last()).toHaveAttribute('contenteditable', 'false');
  });
});

test.describe("Undo a send", () => {
  const fs = require('fs');
  const path = require('path');
  let app;
  let win;
  let dataDir;

  async function launch() {
    app = await launchElectron(dataDir, { env: { SEM_UNDO_SEND: '1' } });
    win = await firstWindow(app, [1500, 950]);
  }

  test.beforeEach(async ({ profile }) => {
    dataDir = profile;
    fs.mkdirSync(path.join(dataDir, 'data'));
    // 30 seconds, so no notice runs out while a test looks at it.
    fs.writeFileSync(path.join(dataDir, 'data', 'settings.json'), JSON.stringify({ language: 'en', undoSend: 30 }));
    await launch();
    await chooseDemo(win);
  });

  test.afterEach(async () => {
    // A test that stopped halfway may still answer Don't quit, which would keep the instance from closing.
    await app
      .evaluate(() => {
        global.__semQuitAnswer = 0;
      })
      .catch(() => {});
    await closeApp(app);
  });
  const item = (text) => win.locator('.item', { hasText: text }).first();

  const notice = () => win.locator('#toast');
  const composer = () => win.locator('.composer');

  const composerGone = () => expect(composer()).toHaveCount(0, { timeout: 10000 });
  const waiting = () => app.evaluate(() => global.__semOutbox.size);

  const sendWaiting = () => app.evaluate(() => global.__semOutbox.flush());

  const subjects = (view) =>
    app.evaluate(async (_e, view) => {
      const engine = global.__semEngine;
      const id = engine.accounts[0].id;
      await engine.syncAccount(id);
      return engine.listMessages({ scope: id, view }).map((m) => m.subject);
    }, view);

  async function newMessage(page, { to, subject, text }) {
    await page.click('[data-action="compose"]');
    const c = page.locator('.composer');
    await c.locator('[data-rinput="to"]').fill(to);
    await c.locator('[data-rinput="to"]').press('Enter');
    await c.locator('[data-field="subject"]').fill(subject);
    await c.locator('.editor').click();
    await page.keyboard.type(text);
    return c;
  }

  test('a held email keeps its draft until it goes, and Ctrl+Z takes it back too', async () => {
    const c = await newMessage(win, { to: 'demo@example.com', subject: 'Held, then sent', text: 'On its way after the notice.' });
    await win.keyboard.press('Control+s');
    await expect(c).toHaveAttribute('data-dirty', 'false');
    await c.locator('[data-c="send"]').click();
    await composerGone();
    await expect(notice()).toContainText('Email queued to send');
    expect(await subjects('drafts')).toContain('Held, then sent');

    // The keyboard path to the notice's Undo.
    await win.keyboard.press('Control+z');
    await expect(c.locator('[data-field="subject"]')).toHaveValue('Held, then sent');
    await expect(c.locator('.editor')).toContainText('On its way after the notice.');
    await expect(c.locator('[data-rfield="to"] .recipient')).toHaveText(['demo@example.com']);
    expect(await waiting()).toBe(0);

    await c.locator('[data-c="send"]').click();
    await composerGone();
    await expect(notice()).toContainText('Email queued to send');
    expect(await subjects('drafts')).toContain('Held, then sent');
    expect(await subjects('sent')).not.toContain('Held, then sent');
    await sendWaiting();
    await expect(notice()).toContainText('Email sent');
    await expect(notice().locator('button')).toHaveCount(0);
    expect(await subjects('sent')).toContain('Held, then sent');
    expect(await subjects('drafts')).not.toContain('Held, then sent');
    await expect(item('Held, then sent')).toBeVisible({ timeout: 10000 });
  });

  test('emails that wait when Rukoo is killed open again at the next start, unsent, with a note', async () => {
    const file = path.join(dataDir, 'data', 'held.json');
    const kept = () => JSON.parse(fs.readFileSync(file, 'utf8')).map((e) => [e.state, e.restore.state.subject]);
    // The first is on its way when Rukoo dies, so nobody knows whether it went; the second still waits.
    await app.evaluate(() => {
      global.__semEngine.send = () => new Promise(() => {});
    });
    await newMessage(win, { to: 'someone@example.com', subject: 'On its way', text: 'Maybe sent.' });
    await composer().locator('[data-c="send"]').click();
    await composerGone();
    await expect(notice()).toContainText('Email queued to send');
    expect(kept()).toEqual([['waiting', 'On its way']]);
    // On its way now; its send never ends, so the call doesn't wait for it.
    await app.evaluate(() => {
      global.__semOutbox.go([...global.__semOutbox.entries.values()][0]);
    });
    await newMessage(win, { to: 'someone@example.com', subject: 'Kept through a crash', text: 'Still here after the crash.' });
    await composer().locator('[data-c="send"]').click();
    await composerGone();
    expect(kept()).toEqual([
      ['sending', 'On its way'],
      ['waiting', 'Kept through a crash']
    ]);
    const exited = app.waitForEvent('close');
    kill(app.process());
    await exited;
    expect(fs.existsSync(file)).toBe(true);
    await launch();
    // Drafts can't be saved until the test says so, so no autosave (8 s) settles an email before the test looks.
    await app.evaluate(() => {
      const engine = global.__semEngine;
      const save = engine.saveDraft.bind(engine);
      engine.saveDraft = (payload) => (global.__allowSaves ? save(payload) : Promise.reject(new Error('No connection')));
    });
    await expect.poll(() => app.windows().length, { timeout: 15000 }).toBe(3);
    const editors = app.windows().filter((w) => w !== win);
    for (const w of editors) await w.waitForSelector('.composer .editor');
    const bySubject = async (subject) => {
      for (const w of editors) if ((await w.locator('[data-field="subject"]').inputValue()) === subject) return w;
      return null;
    };
    const waited = await bySubject('Kept through a crash');
    await expect(waited.locator('.dialog')).toContainText("Rukoo closed before this email was sent. Send it again when it's ready.");
    await waited.locator('.dialog .buttons button').click();
    await expect(waited.locator('.editor')).toContainText('Still here after the crash.');
    await expect(waited.locator('[data-rfield="to"] .recipient')).toHaveText(['someone@example.com']);
    const going = await bySubject('On its way');
    await expect(going.locator('.dialog')).toContainText('Check Sent before you send it again.');
    await going.locator('.dialog .buttons button').click();
    await expect(going.locator('.editor')).toContainText('Maybe sent.');
    // Opened, and sent by nobody: nothing waits or reached Sent. While their editors are only open, nothing else holds
    // them, so the profile keeps both.
    expect(await waiting()).toBe(0);
    const sent = await subjects('sent');
    expect(sent).not.toContain('Kept through a crash');
    expect(sent).not.toContain('On its way');
    expect(kept()).toEqual([
      ['sending', 'On its way'],
      ['waiting', 'Kept through a crash']
    ]);
    const ids = () => JSON.parse(fs.readFileSync(file, 'utf8')).map((e) => e.id);
    const [goingId, waitedId] = ids();

    // Sent again, it waits in the outbox under a new id, and its old record went in the same step. Undo takes it back.
    await Promise.all([waited.waitForEvent('close'), waited.click('[data-c="send"]')]);
    await expect(notice()).toContainText('Email queued to send');
    expect(kept()).toEqual([
      ['sending', 'On its way'],
      ['waiting', 'Kept through a crash']
    ]);
    expect(ids()[0]).toBe(goingId);
    expect(ids()[1]).not.toBe(waitedId);
    await Promise.all([app.waitForEvent('window'), notice().locator('button').click()]);
    expect(kept()).toEqual([['sending', 'On its way']]);
    // Saved to Drafts, the other one is safe there, and the file goes.
    await app.evaluate(() => (global.__allowSaves = true));
    await going.locator('.editor').click();
    await going.keyboard.press('Control+s');
    await expect.poll(() => fs.existsSync(file)).toBe(false);
    expect(await subjects('drafts')).toContain('On its way');
  });
});
