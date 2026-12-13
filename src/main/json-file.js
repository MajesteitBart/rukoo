'use strict';
const fs = require('fs');
const path = require('path');
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; } }
// A sibling temporary file, so readers see either complete version.
function writeAtomic(file, text, options) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, options);
  fs.renameSync(tmp, file);
}
function writeJson(file, data, options) { writeAtomic(file, JSON.stringify(data), options); }
module.exports = { readJson, writeJson, writeAtomic };
