'use strict';

// A single disk writer for the process. Posting the batch snapshots its objects before new Voice events arrive.
// The worker also does the JSON encoding, which can take several milliseconds for a long recording.
const fs = require('node:fs/promises');
const path = require('node:path');
const { Worker, parentPort, workerData } = require('node:worker_threads');

const QUEUED = 0, WRITING = 1, FINISHED = 2, CANCELLED = 3;
let writer;
let idleTimer;
let nextId = 0;
const jobs = new Map();

async function writeBatch(writes) {
  let failure = null;
  for (const { file, data, required, fallbackCursor } of writes) {
    try {
      if (data === null) await fs.rm(file, { force: true });
      else {
        const snapshot = failure && fallbackCursor ? { ...data, ...fallbackCursor } : data;
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file + '.tmp', JSON.stringify(snapshot));
        await fs.rename(file + '.tmp', file);
      }
    } catch (err) {
      // The unsent marker must precede all changes. A locked meeting file can wait while other meetings save.
      if (required) throw err;
      failure ??= err;
    }
  }
  if (failure) throw failure;
}

if (workerData === 'voice-store-writer') {
  parentPort.on('message', async ({ id, writes, state }) => {
    if (Atomics.compareExchange(state, 0, QUEUED, WRITING) !== QUEUED) return;
    let error = null;
    try {
      await writeBatch(writes);
    } catch (err) {
      error = err.message;
    } finally {
      Atomics.store(state, 0, FINISHED);
      Atomics.notify(state, 0);
      parentPort.postMessage({ id, error });
    }
  });
}

// An idle mail client need not keep a worker isolate after the recording or initial profile save.
function releaseWhenIdle() {
  if (jobs.size || !writer) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const idle = writer;
    writer = null;
    idle.terminate().catch(() => {});
  }, 30000);
  idleTimer.unref();
}

function submit(writes, done) {
  clearTimeout(idleTimer);
  if (!writer) {
    const active = new Worker(__filename, { workerData: 'voice-store-writer' });
    writer = active;
    writer.on('message', ({ id, error }) => {
      const job = jobs.get(id);
      jobs.delete(id);
      job?.(error);
      releaseWhenIdle();
    });
    writer.on('error', (err) => {
      if (writer !== active) return;
      clearTimeout(idleTimer);
      writer = null;
      const pending = [...jobs.values()];
      jobs.clear();
      for (const finish of pending) finish(err.message);
    });
    writer.unref();
  }
  const id = ++nextId;
  const state = new Int32Array(new SharedArrayBuffer(4));
  writer.postMessage({ id, writes, state });
  jobs.set(id, done);
  // A synchronous flush takes ownership of all dirty files. Cancel a queued batch, or wait until its last
  // filesystem operation completes. The main thread never waits here during normal recording.
  return () => {
    jobs.delete(id);
    if (Atomics.compareExchange(state, 0, QUEUED, CANCELLED) === WRITING) Atomics.wait(state, 0, WRITING);
    releaseWhenIdle();
  };
}

module.exports = { submit };
