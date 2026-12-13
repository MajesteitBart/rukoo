'use strict';
// Connection, timeout, cancellation and stream decoding shared by the Chat Completions adapters (openai.js, openclaw.js).
const { SseParser, readSse } = require('./sse');
const { AgentError, clip, logger, runAdapterTurn } = require('./proc');
const { cachedStatus, jsonAnswer, CONNECT_TIMEOUT, describe, networkError, readCapped, errorText, httpError, serverBase, serverEndpoint } = require('./http');
class ChatCompletionsAdapter {
  constructor({ id, config, hub, log, timing }, protocol) {
    Object.assign(this, { id, protocol, timing: { silence: 30 * 60 * 1000, errorBody: 2000, ...timing }, config: typeof config === 'function' ? config : () => config || {} });
    Object.assign(this, { hub: hub || null, log: logger(log), checking: null, cache: null, cachedCheck: 0, checks: 0, running: new Set() });
  }
  async request(method, path, { server, timeout = CONNECT_TIMEOUT } = {}) {
    const { url, key } = server || this.settings();
    const { host } = serverBase(url);
    try {
      return await jsonAnswer(await fetch(serverEndpoint(url, path), { method, headers: this.headers(key), redirect: 'error', signal: AbortSignal.timeout(timeout) }));
    } catch (err) { throw networkError(err, host, timeout); }
  }
  async status({ force = false } = {}) {
    const s = this.settings();
    if (!s.enabled) return { state: 'disabled', detail: '' };
    const missing = this.missing(s);
    if (missing) return { state: 'unconfigured', detail: missing };
    return cachedStatus(this, this.statusKey(s), force, () => this.check(s));
  }
  ready(s = this.settings()) {
    if (!s.enabled) throw new AgentError('disabled', this.protocol.displayName(s) + ' is turned off');
    const missing = this.missing(s);
    if (missing) throw new AgentError('not-configured', missing);
    serverBase(s.url);
  }
  invalidate() { this.cache = null; this.cachedCheck = this.checks; }
  configChanged() { this.invalidate(); }
  async skills() { this.ready(); return []; }
  async runTurn(turn) { return runAdapterTurn(this, turn, this.protocol.name, describe); }
  async stream(turn, url, headers, body, read) {
    const { host } = serverBase(url);
    const controller = new AbortController();
    const entry = { controller };
    this.running.add(entry);
    const onAbort = () => controller.abort();
    if (turn.signal) turn.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), this.protocol.headersTimeout);
    try {
      let res;
      try {
        res = await fetch(serverEndpoint(url, '/v1/chat/completions'), { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: controller.signal });
      } catch (err) {
        if (turn.signal && turn.signal.aborted) return { status: 'stopped' };
        if (controller.signal.reason && controller.signal.reason.name === 'TimeoutError') throw new AgentError('offline', `No answer from ${host} within ${this.protocol.headersTimeout / 1000} s`);
        throw networkError(err, host);
      } finally { clearTimeout(timer); }
      if (!res.ok) throw await this.failed(res);
      if (typeof turn.accepted === 'function') turn.accepted();
      return await read(res, controller);
    } finally { if (turn.signal) turn.signal.removeEventListener('abort', onAbort); this.running.delete(entry); }
  }
  async failed(res) {
    const text = await readCapped(res, this.timing.errorBody);
    let data = text;
    try { data = JSON.parse(text); } catch {}
    const specific = this.responseError(res.status, data);
    if (specific) return specific;
    const error = httpError({ status: res.status, data });
    return res.status === 503 || res.status === 502 || res.status === 504 ? new AgentError('offline', error.detail) : error;
  }
  async readStream(turn, res, controller, state, name) {
    const parser = new SseParser((frame) => this.onFrame(turn, state, frame));
    let outcome;
    try { outcome = await readSse(res.body, parser, { idleMs: this.timing.silence, signal: controller.signal }); } catch (err) {
      if (turn.signal && turn.signal.aborted) return { status: 'stopped' };
      throw new AgentError('offline', `The connection to ${name} broke off: ${clip(describe(err), 160)}`);
    }
    if (turn.signal && turn.signal.aborted) return { status: 'stopped' };
    if (state.error) { turn.emit({ type: 'error', code: state.error.code, detail: state.error.detail }); return { status: 'error', error: state.error }; }
    if (outcome === 'idle') throw new AgentError('timeout', `${name} sent nothing for ${Math.round(this.timing.silence / 60000)} minutes; Rukoo closed the connection${this.protocol.idleSuffix}`);
    if (state.done || state.finished) return { status: 'done' };
    throw new AgentError('offline', `The connection to ${name} closed before the answer was complete`);
  }
  onFrame(turn, state, frame) {
    const raw = frame.data.trim();
    if (raw === '[DONE]') { state.done = true; return; }
    let data;
    try { data = JSON.parse(raw); } catch { return; }
    if (!data || typeof data !== 'object') return;
    if (data.error) {
      const detail = clip(errorText(data) || this.protocol.streamError, 200);
      state.error = { code: /\b429\b|rate.?limit/i.test(detail) ? 'rate-limited' : 'unknown', detail: this.streamDetail(detail) };
      return;
    }
    const choice = Array.isArray(data.choices) ? data.choices[0] : null;
    if (!choice) return;
    const delta = choice.delta && typeof choice.delta.content === 'string' ? choice.delta.content : '';
    const text = delta && (state.text ? delta : delta.replace(/^\s+/, ''));
    if (text) { state.text = typeof state.text === 'string' ? state.text + text : true; turn.emit({ type: 'text', delta: text }); }
    if (choice.finish_reason) state.finished = true;
  }
  async dispose() { for (const entry of this.running) entry.controller.abort(); this.running.clear(); }
}
module.exports = { ChatCompletionsAdapter };
