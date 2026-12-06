'use strict';

// A single disk writer for the process. Posting the batch snapshots its objects before new Voice events arrive.
// The worker also does the JSON encoding, which can take several milliseconds for a long recording.
const fs = require('node:fs/promises');
const path = require('node:path');
const { Worker, parentPort, workerData } = require('node:worker_threads');

const QUEUED = 0, WRITING = 1, FINISHED = 2, CANCELLED = 3, ABORTED = 4;
const FLUSH_WAIT_MS = 2000;
let writer;
let idleTimer;
let nextId = 0;
const jobs = new Map();
const states = new Map();

async function writeBatch(id, writes, state) {
  let failure = null;
  for (const { file, data, required, fallbackCursor } of writes) {
    if (Atomics.load(state, 0) !== WRITING) return;
    const tmp = `${file}.w${id}.tmp`;
    try {
      if (data === null) {
        if (Atomics.load(state, 0) !== WRITING) return;
        await fs.rm(file, { force: true });
      } else {
        const snapshot = failure && fallbackCursor ? { ...data, ...fallbackCursor } : data;
        await fs.mkdir(path.dirname(file), { recursive: true });
        if (Atomics.load(state, 0) !== WRITING) return;
        await fs.writeFile(tmp, JSON.stringify(snapshot));
        if (Atomics.load(state, 0) !== WRITING) {
          await fs.rm(tmp, { force: true }).catch(() => {});
          return;
        }
        await fs.rename(tmp, file);
      }
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      // The unsent marker must precede all changes. A locked meeting file can wait while other meetings save.
      if (required) throw err;
      failure ??= err;
    }
  }
  if (failure) throw failure;
}

if (workerData === 'voice-store-writer') {
  let activeState = null;
  const queue = [];
  let draining = false;
  process.on('exit', () => {
    if (!activeState) return;
    Atomics.store(activeState, 0, ABORTED);
    Atomics.notify(activeState, 0);
    activeState = null;
  });
  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (queue.length) {
        const { id, writes, state } = queue.shift();
        if (Atomics.compareExchange(state, 0, QUEUED, WRITING) !== QUEUED) continue;
        activeState = state;
        let error = null;
        try {
          await writeBatch(id, writes, state);
        } catch (err) {
          error = err.message;
        } finally {
          activeState = null;
          const ended = Atomics.compareExchange(state, 0, WRITING, FINISHED);
          Atomics.notify(state, 0);
          if (ended === WRITING) parentPort.postMessage({ id, error });
        }
      }
    } finally {
      draining = false;
    }
  }
  parentPort.on('message', (job) => {
    queue.push(job);
    drain();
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

function failActive(active, reason) {
  if (writer !== active) return;
  clearTimeout(idleTimer);
  writer = null;
  for (const state of states.values()) {
    Atomics.store(state, 0, ABORTED);
    Atomics.notify(state, 0);
  }
  states.clear();
  const pending = [...jobs.values()];
  jobs.clear();
  for (const finish of pending) finish(reason);
}

function submit(writes, done) {
  clearTimeout(idleTimer);
  if (!writer) {
    const active = new Worker(__filename, { workerData: 'voice-store-writer' });
    writer = active;
    writer.on('message', ({ id, error }) => {
      const job = jobs.get(id);
      jobs.delete(id);
      states.delete(id);
      job?.(error);
      releaseWhenIdle();
    });
    writer.on('error', (err) => failActive(active, err.message));
    writer.on('exit', (code) => failActive(active, `store writer exited (${code})`));
    writer.unref();
  }
  const active = writer;
  const id = ++nextId;
  const state = new Int32Array(new SharedArrayBuffer(4));
  jobs.set(id, done);
  states.set(id, state);
  active.postMessage({ id, writes, state });
  // A synchronous flush takes ownership of all dirty files. Cancel a queued batch, or wait until its last
  // filesystem operation completes. Bound the wait so a dead worker cannot hang quit or deletion, mark an
  // unfinished batch ABORTED so it stops publishing files before termination finishes, and report whether
  // the worker cleanly released the files before the synchronous fallback runs.
  return () => {
    jobs.delete(id);
    states.delete(id);
    let settled = true;
    const prev = Atomics.compareExchange(state, 0, QUEUED, CANCELLED);
    if (prev === WRITING) {
      Atomics.wait(state, 0, WRITING, FLUSH_WAIT_MS);
      const after = Atomics.compareExchange(state, 0, WRITING, ABORTED);
      if (after !== FINISHED) {
        settled = false;
        failActive(active, after === ABORTED ? 'store writer exited during flush' : 'store writer timed out');
        if (after === WRITING) active.terminate().catch(() => {});
      }
    } else if (prev !== QUEUED && prev !== FINISHED) {
      settled = false;
      failActive(active, 'store writer exited before flush');
    }
    releaseWhenIdle();
    return settled;
  };
}

module.exports = { submit };
