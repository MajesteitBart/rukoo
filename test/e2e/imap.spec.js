// Signs in through the setup form with a disposable Ethereal IMAP/SMTP account (skips when offline).
const { test, expect, _electron: electron } = require('@playwright/test');
const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');
const { tempDir, removeDir } = require('../tmp');
const { closeApp } = require('./close');

test('sign in with "Other server" and read real IMAP mail', async () => {
  test.setTimeout(120000);
  let eth;
  try {
    eth = await nodemailer.createTestAccount();
  } catch (_) {
    test.skip(true, 'Ethereal not reachable');
  }
  // Seed one message so the inbox has something to show.
  const transport = nodemailer.createTransport({ ...eth.smtp, auth: { user: eth.user, pass: eth.pass } });
  await transport.sendMail({ from: eth.user, to: eth.user, subject: 'Welcome to your real inbox', text: 'This message arrived via SMTP.' });
  transport.close();

  const env = { ...process.env, SEM_DATA_DIR: tempDir('sem-e2e-imap-'), SEM_HIDDEN: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const entry = process.platform === 'linux' ? path.join(__dirname, '..', 'fixtures', 'linux-keyring-app.js') : '.';
  const app = await electron.launch({ args: [entry], cwd: path.join(__dirname, '..', '..'), env });
  try {
    if (process.platform === 'linux') {
      expect(await app.evaluate(({ app }) => app.getAppPath())).toBe(path.join(__dirname, '..', '..'));
      expect(await app.evaluate(({ safeStorage }) => safeStorage.getSelectedStorageBackend())).toBe('gnome_libsecret');
    }
    const win = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 950));
    await win.click('[data-provider="other"]');
    await expect(win.locator('.login-head h2')).toHaveText('Connect your mail server');

    await win.fill('[name=email]', eth.user);
    await win.fill('[name=password]', 'verkeerd');
    await win.click('[data-s="manual"]');
    await win.fill('[name=imapHost]', eth.imap.host);
    await win.fill('[name=imapPort]', String(eth.imap.port));
    await win.fill('[name=smtpHost]', eth.smtp.host);
    await win.fill('[name=smtpPort]', String(eth.smtp.port));
    await win.locator('[name=smtpSecure]').setChecked(eth.smtp.secure);
    await win.click('button[type=submit]');
    await expect(win.locator('[data-error]')).toContainText('Sign-in failed', { timeout: 30000 });

    await win.fill('[name=password]', eth.pass);
    await win.click('button[type=submit]');
    await expect(win.locator('.list-title .sub')).toContainText(eth.user, { timeout: 30000 });
    const row = win.locator('.item', { hasText: 'Welcome to your real inbox' });
    await expect(row).toBeVisible({ timeout: 30000 });
    await row.click();
    await expect(win.frameLocator('.mail-frame').locator('body')).toContainText('arrived via SMTP', { timeout: 30000 });
    await expect(win.locator('.sync-status')).toContainText(/updated/i);
  } finally {
    await closeApp(app);
    removeDir(env.SEM_DATA_DIR);
  }
});
