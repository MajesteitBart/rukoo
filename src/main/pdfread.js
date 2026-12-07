'use strict';
// Reads a PDF's text in a process of its own (pdfchild.js runs pdftext.js), one per PDF, so a hostile PDF built to hang or
// allocate without end can at worst use up TIMEOUT or RSS_MAX before it is killed. Electron forks a utility process, Node a child.
const path = require('path');
const TIMEOUT = 10000; // an ordinary thousand-page PDF reads in a fifth of a second, a hostile one ends in a second or two
const RSS_MAX = 768 * 1024 * 1024; // the whole process, Buffers included, enforced by a watchdog in pdfchild.js
const HEAP_MB = 512; // V8's heap within that, so a runaway heap ends in an out-of-memory exit before the cap
const AT_ONCE = 2;
// Agent reads (read_attachment, read_chat_file) keep their file while they wait; past these they fail at once as 'busy'.
const TOOL_WAITING = 4, TOOL_WAITING_BYTES = 32 * 1024 * 1024;
// A read still waiting after TURN_WAIT gets 'busy': a reader stays taken until its loader lets go, which a stalled disk delays.
const TURN_WAIT = 30000;
const CHILD = path.join(__dirname, 'pdfchild.js');
const failed = (why) => ({ text: '', pages: 0, truncated: false, encrypted: false, failed: why });
function spawn({ rssMax, reader }) {
  const args = [String(rssMax), ...(reader ? [reader] : [])], execArgv = [`--max-old-space-size=${HEAP_MB}`];
  const wrap = (child, send) => ({ send, onMessage: (fn) => child.on('message', fn), onExit: (fn) => child.on('exit', fn),
    stderr: child.stderr, kill: () => child.kill() });
  if (process.versions.electron && process.type === 'browser') {
    const { utilityProcess } = require('electron');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE; // inherited from Electron terminals, it keeps the utility process from starting as one
    const child = utilityProcess.fork(CHILD, args, { execArgv, env, stdio: ['ignore', 'ignore', 'pipe'], serviceName: 'Rukoo PDF reader' });
    return wrap(child, (msg) => child.postMessage(msg));
  }
  const { fork } = require('child_process');
  // execArgv in full: a fork would inherit the parent's, such as the test runner's.
  const child = fork(CHILD, args, { execArgv, serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
  return wrap(child, (msg) => child.send(msg));
}

class PdfReader {
  // timeout, rssMax, turnWait: the limits above. reader: another module for the child to read with, for tests.
  constructor({ timeout = TIMEOUT, rssMax = RSS_MAX, turnWait = TURN_WAIT, reader = null } = {}) {
    Object.assign(this, { opts: { timeout, rssMax, turnWait, reader }, queue: [], running: new Set(), stopped: false });
  }
  // source: the PDF's bytes, or a loader called once a reader is free, with a signal aborted when the file is no longer
  // needed. Resolves to pdftext's result with failed: null, or no text with failed 'timeout', 'memory', 'error', 'stopped'
  // or 'busy'; never rejects. signal: the turn or tool call it is for. tool: an agent asked for it, so TOOL_WAITING applies.
  read(source, { maxChars = 200000, signal = null, tool = false } = {}) {
    if (this.stopped || (signal && signal.aborted)) return Promise.resolve(failed('stopped'));
    const load = typeof source === 'function' ? source : null, buffer = load ? null : source, size = buffer ? buffer.length : 0;
    // It would wait: every reader is taken (next() keeps the queue empty otherwise).
    if (tool && this.running.size >= AT_ONCE) {
      const waiting = this.queue.filter((j) => j.tool), bytes = waiting.reduce((n, j) => n + j.size, size);
      if (waiting.length >= TOOL_WAITING || bytes > TOOL_WAITING_BYTES) return Promise.resolve(failed('busy'));
    }
    return new Promise((resolve) => {
      const job = { buffer, load, size, maxChars, signal, tool, resolve, run: null, done: false, wait: null };
      const drop = (why) => { this.queue = this.queue.filter((j) => j !== job); this.settle(job, failed(why)); };
      if (signal) {
        job.onAbort = () => (job.run ? job.run.finish(failed('stopped')) : drop('stopped'));
        signal.addEventListener('abort', job.onAbort, { once: true });
      }
      this.queue.push(job);
      this.next();
      if (!job.run && !job.done) job.wait = setTimeout(() => drop('busy'), this.opts.turnWait);
    });
  }
  settle(job, result) {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.wait);
    job.buffer = null;
    if (job.signal) job.signal.removeEventListener('abort', job.onAbort);
    job.resolve(result);
  }
  // A stopped turn aborts all its reads at once; the ones still queued then must not start a process first.
  next() {
    while (!this.stopped && this.running.size < AT_ONCE && this.queue.length) {
      const job = this.queue.shift();
      if (job.signal && job.signal.aborted) this.settle(job, failed('stopped'));
      else this.start(job);
    }
  }
  // The job holds a reader from here on, also while its loader reads the file, so at most AT_ONCE PDFs are in memory, and
  // TIMEOUT counts the loading too. A read that ends while its file loads stops the loader but keeps the reader until the
  // loader lets go: what it read so far is in memory until then.
  start(job) {
    clearTimeout(job.wait);
    const loading = job.load ? new AbortController() : null;
    let held = false, child = null, stderr = '', done = false;
    const release = () => { this.running.delete(run); this.next(); };
    const run = {
      finish: (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (loading) loading.abort();
        try { if (child) child.kill(); } catch (_) { /* gone already */ }
        this.settle(job, result);
        if (!held) release();
      }
    };
    job.run = run;
    this.running.add(run);
    const timer = setTimeout(() => run.finish(failed('timeout')), this.opts.timeout);
    const launch = (data) => {
      job.buffer = null;
      if (!data) return run.finish(failed('error'));
      try { child = spawn(this.opts); } catch (_) { return run.finish(failed('error')); }
      if (child.stderr) {
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (d) => { if (stderr.length < 2000) stderr += d; });
      }
      child.onMessage((msg) => run.finish(msg && typeof msg.text === 'string' ? { ...msg, failed: null } : failed('error')));
      // The watchdog, or V8 when the heap is full, says why on stderr just before the exit; it can come in after it.
      child.onExit(() => setTimeout(() => run.finish(failed(/over the memory cap|heap out of memory/i.test(stderr) ? 'memory' : 'error')), 100));
      try { child.send({ data, maxChars: job.maxChars }); } catch (_) { run.finish(failed('error')); }
    };
    if (!job.load) return launch(job.buffer);
    held = true;
    // The loader has let go of the file: loaded, failed, or stopped by the abort above.
    const loaded = (go) => { held = false; if (done) release(); else go(); };
    new Promise((resolve) => resolve(job.load(loading.signal))).then((data) => loaded(() => launch(data)), () => loaded(() => run.finish(failed('error'))));
  }
  // Rukoo is closing: no new reads, and those still running are ended now.
  dispose() {
    this.stopped = true;
    for (const job of this.queue.splice(0)) this.settle(job, failed('stopped'));
    for (const run of [...this.running]) run.finish(failed('stopped'));
  }
}

module.exports = { PdfReader, TIMEOUT, RSS_MAX, HEAP_MB, TURN_WAIT };
