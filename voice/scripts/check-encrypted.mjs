// Checks that a folder of bucket objects (the fake S3's --dir or downloaded raw objects) holds nothing a storage provider could
// read, as voice-sync's `nothing_reaches_the_bucket_unencrypted` test does. Exits 0 when every object passes, 1 when one fails, 2 on bad arguments.
//   node voice/scripts/check-encrypted.mjs <folder> [--forbid <text>]... [--json]
import fs from 'node:fs';
import path from 'node:path';
const CHUNK = 4 << 20;
const CARRY = 64;
const KEY = /^(?:.*\/)?rkv1\/(?:[0-9a-f]{16}\/(?:index\/[0-9a-f]{32}|m\/[0-9a-f]{32}\/(?:manifest|o\/[0-9a-f]{32})))$/;
const KEY_WORDS = ['m-20', '.wav', '.jpg', '.mp4'];
const JFIF = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const [SQLITE, WAVEFMT, RIFF, FTYP] = ['SQLite format 3\0', 'WAVEfmt ', 'RIFF', 'ftyp'].map((text) => Buffer.from(text, 'latin1'));
function usage(message) {
  if (message) console.error(message);
  console.error('usage: node voice/scripts/check-encrypted.mjs <folder> [--forbid <text>]... [--json]');
  process.exit(2);
}
function parse(argv) {
  const opts = { folder: null, forbid: [], json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--forbid') opts.forbid.push(argv[++i] || usage('--forbid needs a text'));
    else if (a.startsWith('--')) usage(`unknown option ${a}`);
    else if (!opts.folder) opts.folder = a;
    else usage('one folder only');
  }
  if (!opts.folder) usage();
  return opts;
}
function walk(root) {
  const out = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push([path.relative(root, full).split(path.sep).join('/'), full]);
    }
  };
  visit(root);
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}
function* positions(buf, needle) {
  for (let at = buf.indexOf(needle); at >= 0; at = buf.indexOf(needle, at + 1)) yield at;
}
const printable = (b) => b >= 0x20 && b < 0x7f;
function signatures(buf, forbid) {
  const found = new Set();
  for (const at of positions(buf, WAVEFMT)) if (at >= 8 && buf.subarray(at - 8, at - 4).equals(RIFF)) found.add('a WAV header');
  if (buf.includes(JFIF)) found.add('a JPEG header');
  for (const at of positions(buf, FTYP)) if (at >= 4 && at + 8 <= buf.length && [...buf.subarray(at + 4, at + 8)].every(printable)) found.add('an MP4 box');
  if (buf.includes(SQLITE)) found.add('a SQLite header');
  for (const [i, text] of forbid.entries()) if (buf.includes(text)) found.add(`forbidden text ${i + 1}`);
  return found;
}
function checkObject(key, file, forbid) {
  const problems = [];
  if (!KEY.test(key)) problems.push('its key is not a sync object name');
  for (const word of KEY_WORDS) if (key.includes(word)) problems.push(`its key shows ${word}`);
  for (const [i, text] of forbid.entries()) if (key.includes(text.toString('utf8'))) problems.push(`its key holds forbidden text ${i + 1}`);
  const counts = new Float64Array(256);
  let size = 0;
  let carry = Buffer.alloc(0);
  const found = new Set();
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(CHUNK);
    for (let n; (n = fs.readSync(fd, chunk, 0, CHUNK, null)) !== 0; size += n) {
      const fresh = chunk.subarray(0, n);
      if (size === 0 && !(n >= 4 && fresh.subarray(0, 4).toString('latin1') === 'RKV1')) problems.push('it does not start with RKV1');
      for (let i = 0; i < n; i++) counts[fresh[i]]++;
      for (const s of signatures(Buffer.concat([carry, fresh]), forbid)) found.add(s);
      carry = Buffer.from(fresh.subarray(Math.max(0, n - CARRY)));
    }
  } finally {
    fs.closeSync(fd);
  }
  if (size === 0) problems.push('it is empty');
  for (const s of found) problems.push(`it holds ${s}`);
  const top = Math.max(0, ...counts);
  if (size > 4096 && top > size * 0.015) problems.push(`one byte value makes up ${((top / size) * 100).toFixed(2)} % of it`);
  return { key, size, problems };
}
function main() {
  const opts = parse(process.argv.slice(2));
  const objectsDir = path.join(opts.folder, 'objects');
  const root = fs.existsSync(objectsDir) && fs.statSync(objectsDir).isDirectory() ? objectsDir : opts.folder;
  if (!fs.existsSync(root)) usage(`${root} does not exist`);
  const forbid = opts.forbid.map((t) => Buffer.from(t, 'utf8'));
  const results = walk(root).map(([key, file]) => checkObject(key, file, forbid));
  const failed = results.filter((r) => r.problems.length);
  const summary = {
    folder: root, objects: results.length, bytes: results.reduce((n, r) => n + r.size, 0), largest: results.reduce((n, r) => Math.max(n, r.size), 0),
    failed: failed.map((r) => ({ key: r.key, problems: r.problems }))
  };
  if (opts.json) console.log(JSON.stringify(summary, null, 2));
  else {
    for (const r of failed) console.log(`FAIL ${r.key}: ${r.problems.join('; ')}`);
    console.log(`${summary.objects} objects, ${summary.bytes} bytes, ${failed.length} failed`);
  }
  if (results.length === 0) {
    console.error(`no objects in ${root}`);
    process.exit(1);
  }
  process.exit(failed.length ? 1 : 0);
}
main();
