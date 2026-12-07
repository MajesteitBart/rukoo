'use strict';
// One team chat agent's runner (integrations/agent-runner) in its own process, started by agent-runs.js: an Electron utility process, or a Node fork in
// tests. The first message { type: 'start', config, key, backendKey } carries everything; the keys stay in memory, never in the environment or on disk.
// Reports go back as { type: 'report', event }, codes only; stderr gets a time, a level and a code or count, never a message that could quote a server.
// Exit codes: 0 stopped, 1 config or startup problem, 2 the key stopped working, 3 the program is no longer the approved one. PDFs: main (pdfread.js).
const path = require('path');
const { Runner, normalizeConfig, DEFAULT_KEY_ENV } = require('../../integrations/agent-runner/runner.js');
const { KeyRefused, RukooError } = require('../../integrations/agent-runner/rukoo.js');
const port = process.parentPort || null;
let runner = null;
let started = false;
let stopping = false;
let exiting = false;
const lines = { info: 0, warn: 0, error: 0 };
// Main's PDF reader time (pdfread.js TIMEOUT) and its wait for a free reader (TURN_WAIT), with room to spare.
const PDF_WAIT = 45000;
const pdfWaits = new Map();
let pdfSeq = 0;
function post(msg) {
  try {
    if (port) port.postMessage(msg);
    else if (process.send && process.connected) process.send(msg);
  } catch (_) {} // Rukoo is gone; the exit follows.
}
const note = (level, what) => process.stderr.write(`${new Date().toISOString()} ${level} ${what}\n`);
function log(level, _message) {
  const l = Object.prototype.hasOwnProperty.call(lines, level) ? level : 'info';
  note(l, `log ${++lines[l]}`);
}
function errorEvent(err) {
  if (err instanceof RukooError) return { type: 'error', code: err.network ? 'offline' : 'http', ...(Number.isSafeInteger(err.status) && err.status ? { status: err.status } : {}) };
  return { type: 'error', code: err && (err.code === 'config' || err.code === 'server') ? err.code : 'runner' };
}
function reportError(err) { const event = errorEvent(err); note('error', event.code); post({ type: 'report', event }); }
function readPdf(bytes, { maxChars, signal } = {}) { // Never rejects: no answer within PDF_WAIT, or the runner's stop, is a PDF without text.
  return new Promise((resolve) => {
    const id = ++pdfSeq;
    let timer = null;
    const done = (result) => {
      if (!pdfWaits.has(id)) return;
      pdfWaits.delete(id);
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => done({ text: '', failed: 'stopped' });
    pdfWaits.set(id, done);
    if (signal && signal.aborted) return onAbort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => done({ text: '', failed: 'timeout' }), PDF_WAIT);
    post({ type: 'pdf', id, data: Buffer.from(bytes).toString('base64'), maxChars });
  });
}
function pdfAnswer(msg) {
  const done = pdfWaits.get(msg.id);
  if (!done) return;
  const r = msg.result && typeof msg.result === 'object' ? msg.result : {};
  done({ text: typeof r.text === 'string' ? r.text : '', truncated: r.truncated === true, partial: r.partial === true, encrypted: r.encrypted === true, failed: typeof r.failed === 'string' ? r.failed : null });
}
// A short wait first, so the last report reaches Rukoo before the process ends.
function exit(code) { if (exiting) return; exiting = true; setTimeout(() => process.exit(code), 50); }
function asConfigError(fn) { try { return fn(); } catch (err) { throw Object.assign(err, { code: 'config' }); } }
async function start({ config, key, backendKey }) {
  try {
    if (!config || typeof config !== 'object' || Array.isArray(config) || typeof config.state !== 'string') throw Object.assign(new Error('no config'), { code: 'config' });
    // The key goes in as the runner's own variable would, in an environment that exists only here.
    const cfg = asConfigError(() => normalizeConfig({ ...config, key: undefined, keyEnv: undefined }, { dir: path.dirname(config.state), name: 'agent', env: { [DEFAULT_KEY_ENV]: typeof key === 'string' ? key : '' } }));
    if (typeof backendKey === 'string' && backendKey && cfg.backend && typeof cfg.backend === 'object') cfg.backend = { ...cfg.backend, key: backendKey };
    runner = asConfigError(() => new Runner(cfg, { log, report: (event) => post({ type: 'report', event }), readPdf }));
  } catch (err) {
    reportError(err);
    return exit(1);
  }
  if (stopping) runner.stop();
  try {
    await runner.run();
    exit(0);
  } catch (err) {
    if (err instanceof KeyRefused) return exit(2);
    if (err && err.code === 'changed') { note('error', 'changed'); return exit(3); }
    reportError(err);
    exit(1);
  }
}
function stop() { stopping = true; if (runner) runner.stop(); else exit(0); }
function wake(seq) {
  const woke = () => post({ type: 'report', event: { type: 'woke', seq } });
  if (!runner || stopping) return woke();
  Promise.resolve(runner.pump()).then(woke, woke);
}
function onMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'start' && !started && !stopping) {
    started = true;
    start(msg);
  } else if (msg.type === 'stop') stop();
  else if (msg.type === 'wake') wake(Number.isSafeInteger(msg.seq) ? msg.seq : 0);
  else if (msg.type === 'pdf') pdfAnswer(msg);
}
if (port) port.on('message', (e) => onMessage(e && e.data));
else {
  process.on('message', onMessage);
  process.on('disconnect', stop); // Rukoo went: the runner stops.
}
// Without these, Node would print the error's text, which can quote a server or a backend.
const fatal = (what) => () => { note('error', what); process.exit(1); };
process.on('uncaughtException', fatal('uncaught'));
process.on('unhandledRejection', fatal('unhandled'));
process.on('SIGTERM', () => { if (stopping) process.exit(0); stop(); }); // A first SIGTERM stops it as a stop message does, a second ends it now.
