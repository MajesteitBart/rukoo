'use strict';
// The browser build's files, in memory as Blobs under '/'-separated names. A folder exists once mkdir made it or a file is under it.
const path = require('./path');
// name -> Blob; the folders mkdir made, which stay until rm takes them; fn({ type: 'put' | 'remove', path, blob }) for every change.
const files = new Map();
const dirs = new Set();
const watchers = new Set();
const norm = (name) => path.normalize(String(name));
function code(err, name, syscall) {
  const e = new Error(`${err}: no such file or directory, ${syscall} '${name}'`);
  return Object.assign(e, { code: err, errno: err === 'ENOENT' ? -2 : -1, syscall, path: name });
}
function notify(type, name, blob) {
  for (const fn of [...watchers]) {
    // A watcher's failure (a download the browser refused) doesn't undo the change.
    try { fn({ type, path: name, blob }); } catch (err) { console.error('[web] a file watcher failed', err); }
  }
}
const inside = (name, dir) => name.startsWith(dir === '/' ? '/' : `${dir}/`);
const isDir = (name) => dirs.has(name) || [...files.keys()].some((f) => inside(f, name)) || [...dirs].some((d) => inside(d, name));
function kind(name) { const n = norm(name); return files.has(n) ? 'file' : isDir(n) ? 'dir' : null; }
const get = (name) => files.get(norm(name)) || null;
function toBlob(data) {
  if (typeof Blob !== 'undefined' && data instanceof Blob) return data;
  if (typeof data === 'string' || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return new Blob([data]);
  throw new TypeError('The data must be a string, a Blob or bytes');
}
function put(name, data) {
  const n = norm(name);
  if (dirs.has(n)) throw code('EISDIR', n, 'open');
  const blob = toBlob(data);
  const before = files.get(n);
  files.set(n, blob);
  if (before) notify('remove', n, before);
  notify('put', n, blob);
  return blob;
}
function mkdir(name) {
  const n = norm(name);
  if (files.has(n)) throw code('EEXIST', n, 'mkdir');
  for (let d = n; d && d !== '.' && d !== '/'; d = path.dirname(d)) dirs.add(d);
}
function drop(name, blob = files.get(name)) {
  files.delete(name);
  notify('remove', name, blob);
}
// Returns whether something went.
function remove(name, { recursive = false } = {}) {
  const n = norm(name);
  if (files.get(n)) { drop(n); return true; }
  if (!isDir(n)) return false;
  const under = [...files.keys()].filter((f) => inside(f, n));
  if (!recursive && (under.length || [...dirs].some((d) => inside(d, n)))) throw code('ENOTEMPTY', n, 'rmdir');
  for (const f of under) drop(f);
  for (const d of [...dirs]) if (d === n || inside(d, n)) dirs.delete(d);
  return true;
}
function rename(from, to) {
  const [a, b] = [norm(from), norm(to)];
  const blob = files.get(a);
  if (!blob) throw code('ENOENT', a, 'rename');
  if (a !== b) { drop(a); put(b, blob); }
}
function list(name) {
  const n = norm(name);
  if (files.has(n)) throw code('ENOTDIR', n, 'scandir');
  if (!isDir(n)) throw code('ENOENT', n, 'scandir');
  const out = new Set();
  const cut = n === '/' ? 1 : n.length + 1;
  for (const f of [...files.keys(), ...dirs]) if (inside(f, n) && f.slice(cut)) out.add(f.slice(cut).split('/')[0]);
  return [...out];
}
function under(name) { const n = norm(name); return [...files.keys()].filter((f) => inside(f, n)); }
function watch(fn) { watchers.add(fn); return () => watchers.delete(fn); }
function reset() { files.clear(); dirs.clear(); }
module.exports = { get, put, mkdir, remove, rename, list, under, kind, watch, reset, error: code, size: () => files.size };
