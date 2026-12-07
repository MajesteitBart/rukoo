// @ts-check
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { defineConfig } = require('@playwright/test');

if (!fs.existsSync(path.join(__dirname, 'src/renderer/emoji/data-en.js'))) {
  execFileSync(process.execPath, [path.join(__dirname, 'scripts/emoji-data.js')], { stdio: 'inherit' });
}

module.exports = defineConfig({
  testDir: './test/e2e',
  timeout: 60000,
  workers: 1,
  reporter: 'list'
});
