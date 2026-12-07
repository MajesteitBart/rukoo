'use strict';
// stream for the browser build: Transform and pipeline, as files.js's transfer() uses them for a download.
const EventEmitter = require('./events');
const passOn = (chunk, _encoding, done) => done(null, chunk);
const nothing = (chunk) => chunk === undefined || chunk === null;
class Transform extends EventEmitter {
  constructor(options = {}) {
    super();
    Object.assign(this, { transformChunk: typeof options.transform === 'function' ? options.transform : passOn, destroyed: false });
  }
  run(chunk) {
    return new Promise((resolve, reject) => this.transformChunk.call(this, chunk, 'buffer', (err, output) => (err ? reject(err) : resolve(output))));
  }
  destroy(err) {
    if (this.destroyed) return this;
    this.destroyed = true;
    Promise.resolve().then(() => { if (err && this.listenerCount('error')) this.emit('error', err); this.emit('close'); });
    return this;
  }
}
// Any error destroys all the streams and reaches the callback, once, as Node's pipeline does.
function pipeline(...streams) {
  const callback = typeof streams[streams.length - 1] === 'function' ? streams.pop() : null;
  if (streams.length < 2) throw new TypeError('pipeline needs a source and a destination');
  const [source, dest, transforms] = [streams[0], streams[streams.length - 1], streams.slice(1, -1)];
  let settled = false;
  let failWith = null;
  const failed = new Promise((_, reject) => (failWith = reject));
  failed.catch(() => {});
  const finish = (err) => {
    if (settled) return;
    settled = true;
    for (const s of err ? streams : []) { try { if (typeof s.destroy === 'function') s.destroy(); } catch (_) {} } // Gone already.
    if (callback) callback(err || undefined);
  };
  // A destination or transform that fails by itself (a full store, a destroy from elsewhere) ends the pipeline.
  for (const s of [...transforms, dest]) if (typeof s.on === 'function') s.on('error', (err) => failWith(err));
  (async () => {
    const iterator = source[Symbol.asyncIterator]();
    for (;;) {
      const step = await Promise.race([iterator.next(), failed]);
      if (step.done) break;
      let chunk = step.value;
      for (const t of transforms) {
        chunk = await Promise.race([t.run(chunk), failed]);
        if (nothing(chunk)) break;
      }
      if (!nothing(chunk)) dest.write(chunk);
    }
    await Promise.race([new Promise((resolve) => { dest.once('finish', resolve); dest.end(); }), failed]);
  })().then(() => finish(null), (err) => finish(err || new Error('pipeline failed')));
  return dest;
}
module.exports = { Transform, pipeline };
