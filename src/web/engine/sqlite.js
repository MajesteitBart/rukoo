'use strict';
/*! sql.js 1.15.2 (https://github.com/sql-js/sql.js) | MIT license | Copyright (c) 2017 sql.js authors
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright
 * notice and this permission notice shall be included in all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 * WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS
 * OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
// node:sqlite's DatabaseSync over sql.js, in memory, so store.js runs unchanged. sql.js reports only an error's message, so errcode is
// read back from it: a PRIMARY KEY violation reads as 2067 (UNIQUE) where node says 1555, with the same primary code 19.
const initSqlJs = require('sql.js/dist/sql-wasm-browser.js');
let SQL = null;
let loading = null;
async function instantiate(url, imports) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`sql.js: ${url} answered ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) throw new Error(`sql.js: ${url} is not WebAssembly`);
  return WebAssembly.instantiate(bytes, imports);
}
// Left to itself, sql.js aborts on a failed fetch with a second, unhandled rejection and console errors. Through instantiateWasm a
// failure (a 404, a CSP without 'wasm-unsafe-eval') is this one rejection; sql.js then waits for an instance that never comes.
function startSqlJs(options) {
  if (options.wasmBinary || typeof options.instantiateWasm === 'function' || typeof options.locateFile !== 'function') return initSqlJs(options);
  let fail;
  const failed = new Promise((_, reject) => (fail = reject));
  const url = options.locateFile('sql-wasm-browser.wasm', '');
  const instantiateWasm = (imports, done) => { instantiate(url, imports).then((result) => done(result.instance), fail); return {}; };
  return Promise.race([initSqlJs({ ...options, instantiateWasm }), failed]);
}
// source: an initialised sql.js module, or initSqlJs's options ({ locateFile } or { wasmBinary }).
function init(source = {}) {
  if (SQL) return Promise.resolve(SQL);
  if (!loading) {
    loading = (async () => {
      const module = source && typeof source.Database === 'function' ? source : await startSqlJs(source || {});
      if (!module || typeof module.Database !== 'function') throw new Error('sql.js did not load');
      return (SQL = module);
    })();
    loading.catch(() => { loading = null; }); // A failed load can be tried again.
  }
  return loading;
}
const ready = () => Boolean(SQL);
// sqlite3_errstr() of each primary result code: node:sqlite's errstr, and sqlite3_errmsg()'s text when it has no more specific one.
const ERRSTR = { 1: 'SQL logic error', 3: 'access permission denied', 4: 'query aborted', 5: 'database is locked', 6: 'database table is locked',
  7: 'out of memory', 8: 'attempt to write a readonly database', 9: 'interrupted', 10: 'disk I/O error', 11: 'database disk image is malformed',
  12: 'unknown operation', 13: 'database or disk is full', 14: 'unable to open database file', 15: 'locking protocol', 17: 'database schema has changed',
  18: 'string or blob too big', 19: 'constraint failed', 20: 'datatype mismatch', 21: 'bad parameter or other API misuse',
  22: 'large file support is disabled', 23: 'authorization denied', 25: 'column index out of range', 26: 'file is not a database',
  27: 'notification message', 28: 'warning message' };
// Messages sqlite3_errmsg() words itself, with their extended codes. Anything else, such as a syntax error, is SQLITE_ERROR.
const SPECIFIC = [[/^UNIQUE constraint failed/, 2067], [/^NOT NULL constraint failed/, 1299], [/^CHECK constraint failed/, 275],
  [/^FOREIGN KEY constraint failed/, 787], [/^abort due to ROLLBACK/, 516], [/^malformed database schema/, 11], [/^database table is locked/, 6],
  [/^not authorized/, 23]];
const BY_ERRSTR = new Map(Object.entries(ERRSTR).map(([code, text]) => [text, Number(code)]));
function errcodeOf(message) {
  const text = String(message || '');
  if (BY_ERRSTR.has(text)) return BY_ERRSTR.get(text);
  for (const [re, code] of SPECIFIC) if (re.test(text)) return code;
  return 1;
}
function sqliteError(message) {
  const errcode = errcodeOf(message);
  return Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode, errstr: ERRSTR[errcode & 0xff] || ERRSTR[1] });
}
const invalidState = (message) => Object.assign(new Error(message), { code: 'ERR_INVALID_STATE' });
const invalidArg = (message) => Object.assign(new TypeError(message), { code: 'ERR_INVALID_ARG_TYPE' });
// What sql.js threw (a plain Error with SQLite's message, or a string for its own misuse checks) as node:sqlite would have thrown it.
function mapError(raw) {
  if (raw && (raw.code === 'ERR_SQLITE_ERROR' || raw.code === 'ERR_INVALID_STATE' || raw.code === 'ERR_INVALID_ARG_TYPE')) return raw;
  if (typeof raw === 'string') {
    if (raw === 'Database closed') return invalidState('database is not open');
    // node:sqlite says this for a finalized statement, and also for SQL that holds no statement at all.
    if (raw === 'Statement closed' || raw === 'Nothing to prepare') return invalidState('statement has been finalized');
    if (raw.startsWith('Wrong API use')) return invalidArg(raw);
    return sqliteError(raw);
  }
  if (raw instanceof Error && Object.getPrototypeOf(raw) === Error.prototype) return sqliteError(raw.message);
  return raw; // A WebAssembly trap or a bug of ours: as it is.
}
function mapped(fn) { try { return fn(); } catch (err) { throw mapError(err); } }
const isNamed = (v) => v !== null && typeof v === 'object' && !ArrayBuffer.isView(v) && !(v instanceof ArrayBuffer);
function bindable(value, index) {
  if (value === null || typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'bigint') {
    // sql.js reads integers back as doubles, so only a safe integer survives the round trip.
    if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
    throw invalidArg(`The web SQLite adapter can't bind ${value} to SQLite parameter ${index}: it reads integers back as doubles.`);
  }
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw invalidArg(`Provided value cannot be bound to SQLite parameter ${index}.`);
}
function parameters(args) {
  if (!args.length || !isNamed(args[0])) return args.map((value, i) => bindable(value, i + 1));
  if (args.length > 1) throw invalidArg('The web SQLite adapter binds named or anonymous parameters, not both in one call.');
  const out = {};
  for (const [key, value] of Object.entries(args[0])) {
    const v = bindable(value, key);
    for (const prefix of /^[:@$]/.test(key) ? [''] : [':', '@', '$']) out[prefix + key] = v;
  }
  return out;
}
function rowOf(names, values) {
  const row = Object.create(null); // node:sqlite's rows have no prototype.
  for (let i = 0; i < names.length; i++) row[names[i]] = values[i];
  return row;
}
class StatementSync {
  constructor(database, statement, sql) { Object.assign(this, { database, statement, sql }); }
  get sourceSQL() { return this.sql; }
  // The statement is reset before and after, as node:sqlite does, so no read stays open between calls.
  call(args, fn) {
    this.database.check();
    const statement = this.statement;
    try {
      statement.reset();
      const params = parameters(args);
      if (Array.isArray(params) ? params.length : Object.keys(params).length) statement.bind(params);
      return fn(statement);
    } catch (err) {
      throw mapError(err);
    } finally {
      try { statement.reset(); } catch (_) {} // Finalized by close() meanwhile; the error above, if any, is the one that counts.
    }
  }
  all(...args) {
    return this.call(args, (statement) => {
      const rows = [];
      let names = null;
      while (statement.step()) rows.push(rowOf((names ||= statement.getColumnNames()), statement.get()));
      return rows;
    });
  }
  get(...args) { return this.call(args, (statement) => (statement.step() ? rowOf(statement.getColumnNames(), statement.get()) : undefined)); }
  run(...args) {
    return this.call(args, (statement) => {
      while (statement.step()) {} // A statement with RETURNING yields rows; run() goes through them, as node's does.
      return { changes: this.database.db.getRowsModified(), lastInsertRowid: this.database.lastRowid() };
    });
  }
}
class DatabaseSync {
  constructor(location = ':memory:', options = {}) {
    Object.assign(this, { location: String(location), options: options || {}, db: null, rowid: null, statements: new Map() });
    if (this.options.open !== false) this.open();
  }
  get isOpen() { return Boolean(this.db); }
  open() {
    if (this.db) throw invalidState('database is already open');
    if (!SQL) throw new Error('sql.js is not loaded: await init() from src/web/engine/sqlite.js before opening a database');
    try {
      this.db = new SQL.Database();
      // store.js turns WAL on; in exclusive locking mode SQLite keeps the WAL index on its heap and never maps a -shm file, which
      // Emscripten's file system only emulates.
      this.db.run('PRAGMA locking_mode = EXCLUSIVE');
      if (this.options.enableForeignKeyConstraints !== false) this.db.run('PRAGMA foreign_keys = ON');
    } catch (err) {
      this.db = null;
      throw mapError(err);
    }
  }
  check() { if (!this.db) throw invalidState('database is not open'); }
  exec(sql) { this.check(); mapped(() => this.db.run(String(sql))); }
  // sql.js holds each statement in WebAssembly memory until the database closes, so the same text reuses one. Sharing is safe: call()
  // resets it before and after, all synchronously.
  prepare(sql) {
    this.check();
    const text = String(sql);
    if (!this.statements.has(text)) this.statements.set(text, mapped(() => new StatementSync(this, this.db.prepare(text), text)));
    return this.statements.get(text);
  }
  // sqlite3_last_insert_rowid(), which sql.js doesn't export.
  lastRowid() {
    this.rowid ||= this.db.prepare('SELECT last_insert_rowid() AS id');
    try { return this.rowid.step() ? this.rowid.get()[0] : 0; } finally { this.rowid.reset(); }
  }
  close() {
    this.check();
    const db = this.db;
    Object.assign(this, { db: null, rowid: null, statements: new Map() });
    mapped(() => db.close());
  }
}
module.exports = { init, ready, DatabaseSync, StatementSync, errcodeOf };
