'use strict';

const { tempDir, removeDir } = require('../tmp');
const { AccountService } = require('../../src/main/account');

const PASSWORD = 'a long enough password';
const secrets = {
  encrypt: (s) => `plain:${Buffer.from(s).toString('base64')}`,
  decrypt: (s) => Buffer.from(String(s).slice(6), 'base64').toString()
};

function accountDevice(t, url, name = 'desk', { platform = 'linux', dir } = {}) {
  const dataDir = dir ?? tempDir('rukoo-account-');
  const account = new AccountService({ dataDir, secrets, defaultServer: url, deviceName: name, platform }).init();
  t.after(() => {
    try {
      account.close();
    } finally {
      if (!dir) removeDir(dataDir);
    }
  });
  return account;
}

module.exports = { PASSWORD, secrets, accountDevice };
