'use strict';
// fs for the browser build, over the files in memory (shims/vfs.js). The chat cache lives in sqlite.js, so no chat.db file is ever found.
const EventEmitter = require('./events');
const path = require('./path');
const vfs = require('./vfs');
const promises = require('./fs-promises');
const { Buffer } = require('./buffer');
// A read stream's chunk, larger than Node's 64 KiB: each is a Blob read. ZEROS: what a read stream reports an upload's progress with.
const CHUNK = 1024 * 1024;
const ZEROS = new Buffer(CHUNK);
const later = (fn) => Promise.resolve().then(fn);
const existsSync = (name) => vfs.kind(name) !== null;
const mkdirSync = (name) => void vfs.mkdir(name);
function rmSync(name, { force = false, recursive = false } = {}) {
  if (!vfs.remove(name, { recursive }) && !force) throw vfs.error('ENOENT', path.normalize(String(name)), 'rm');
}
const readdirSync = (name) => vfs.list(name);
const writeFileSync = (name, data) => void vfs.put(name, data);
class FileStream extends EventEmitter {
  constructor(name) {
    super();
    Object.assign(this, { path: path.normalize(String(name)), closed: false, destroyed: false });
  }
  destroy(err) {
    if (this.destroyed) return this;
    this.destroyed = true;
    later(() => { if (err && this.listenerCount('error')) this.emit('error', err); this.closed = true; this.emit('close'); });
    return this;
  }
}
// Bytes start to end (inclusive, as Node's options). A missing file fails as Node's: an 'error' event, or a throw from the iterator.
class ReadStream extends FileStream {
  constructor(name, { start = 0, end = Infinity } = {}) {
    super(name);
    this.blob = vfs.get(this.path);
    this.start = Math.max(0, start);
    this.stop = this.blob ? Math.min(this.blob.size, end === Infinity ? Infinity : end + 1) : 0;
    if (!this.blob) later(() => this.fail(vfs.error('ENOENT', this.path, 'open')));
  }
  fail(err) {
    if (!this.destroyed) { this.destroy(); if (this.listenerCount('error')) this.emit('error', err); }
  }
  async *[Symbol.asyncIterator]() {
    if (!this.blob) throw vfs.error('ENOENT', this.path, 'open');
    try {
      for (let at = this.start; at < this.stop && !this.destroyed; at += CHUNK) {
        const part = await this.blob.slice(at, Math.min(at + CHUNK, this.stop)).arrayBuffer();
        if (this.destroyed) return;
        yield new Buffer(part);
      }
    } finally {
      this.destroy();
    }
  }
  // shims/http.js takes the bytes as one Blob, which the browser uploads itself; 'data' then reports what went once the server answered,
  // as chunks of zeros, which files.js only counts.
  pipe(dest) {
    if (!this.blob) return dest;
    if (typeof dest.sendBlob === 'function') {
      dest.sendBlob(this.blob.slice(this.start, this.stop), (sent) => {
        for (let left = sent; left > 0 && !this.destroyed; left -= CHUNK) this.emit('data', ZEROS.subarray(0, Math.min(left, CHUNK)));
      });
      return dest;
    }
    (async () => {
      for await (const chunk of this) { this.emit('data', chunk); dest.write(chunk); }
      dest.end();
    })().catch((err) => this.fail(err));
    return dest;
  }
}
// The file exists, with all its chunks, only once end() is called. Events as Node's: 'finish', then 'close'.
class WriteStream extends FileStream {
  constructor(name) {
    super(name);
    Object.assign(this, { chunks: [], bytesWritten: 0, writable: true });
  }
  write(chunk, encoding, cb) {
    const done = typeof encoding === 'function' ? encoding : cb;
    if (!this.writable) {
      const err = Object.assign(new Error('write after end'), { code: 'ERR_STREAM_WRITE_AFTER_END' });
      later(() => (done ? done(err) : this.emit('error', err)));
      return false;
    }
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined) : chunk;
    this.chunks.push(bytes);
    this.bytesWritten += bytes.length;
    if (done) later(() => done(null));
    return true;
  }
  end(chunk, encoding, cb) {
    const done = [chunk, encoding, cb].find((x) => typeof x === 'function');
    if (chunk !== undefined && typeof chunk !== 'function') this.write(chunk, typeof encoding === 'string' ? encoding : undefined);
    if (!this.writable) return this;
    this.writable = false;
    try { vfs.put(this.path, new Blob(this.chunks)); } catch (err) { return this.destroy(err); } finally { this.chunks = null; }
    later(() => {
      this.emit('finish');
      if (done) done();
      Object.assign(this, { destroyed: true, closed: true });
      this.emit('close');
    });
    return this;
  }
  destroy(err) {
    if (!this.destroyed) Object.assign(this, { writable: false, chunks: null });
    return super.destroy(err);
  }
}
const createReadStream = (name, options) => new ReadStream(name, options);
const createWriteStream = (name) => new WriteStream(name);
module.exports = { existsSync, mkdirSync, rmSync, readdirSync, writeFileSync, createReadStream, createWriteStream, ReadStream, WriteStream, promises };
