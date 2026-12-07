'use strict'; // Hermes Runs API: a run per turn, one Hermes session per chat. Node's fetch on purpose: ./net.js refuses Tailscale's 100.64.0.0/10.
const crypto = require('crypto');
const { SseParser, readSse } = require('./sse');
const { runAdapterTurn, AgentError, clip, logger, echoFree, approvalTitle } = require('./proc');
const { untag } = require('./context');
const { cachedStatus, jsonAnswer, CONNECT_TIMEOUT, describe, networkError, readCapped, httpError, serverBase, serverEndpoint } = require('./http');
const SILENCE = 45000; // Hermes sends a keepalive comment every 10 s, so this much silence means the connection is gone.
const ERROR_BODY_MS = 2000; // A server that answers 5xx and then trickles its body must not hold the turn.
const RECONNECTS = 5, STOP_WAIT = 10000, POLL_EVERY = 3000, POLL_MISSES = 20, STOP_RETRY = 30000, QUIT_ANSWER_MS = 1000, STEER_WAIT = 30000;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MAX_MODELS = 300, SKILLS_PER_TURN = 3, SKILL_BODY_MAX = 16000, MAX_PER_PROVIDER = 60;
const aborted = (turn) => Boolean(turn.signal && turn.signal.aborted);
const runPath = (state, suffix = '') => `/v1/runs/${encodeURIComponent(state.runId)}${suffix}`;
function splitModel(value) {
  const text = String(value || '').trim();
  const at = text.indexOf('::');
  if (at > 0 && /^[A-Za-z0-9_.:-]{2,80}$/.test(text.slice(0, at)) && text.slice(at + 2).trim()) return { provider: text.slice(0, at), model: text.slice(at + 2).trim() };
  return { provider: '', model: text };
}
function serverName(health) {
  const h = health && typeof health === 'object' ? health : {};
  const server = h.server && typeof h.server === 'object' ? h.server : null;
  if (server && typeof server.name === 'string' && /^[\w .-]{1,40}$/.test(server.name.trim())) {
    const version = typeof server.version === 'string' && /^[\w.+-]{1,40}$/.test(server.version) ? server.version : '';
    return version ? `${server.name.trim()} ${version}` : server.name.trim();
  }
  return typeof h.version === 'string' && h.version ? `Hermes ${h.version}` : 'Hermes';
}
const CHOICES = { once: { id: 'once', label: 'Allow once', kind: 'primary' }, session: { id: 'session', label: 'Allow for this turn', kind: 'default' },
  always: { id: 'always', label: 'Always allow', kind: 'default' }, deny: { id: 'deny', label: 'Deny', kind: 'danger' } };
const sleep = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
});
const stamp = (data) => (data && typeof data.timestamp === 'number' && Number.isFinite(data.timestamp) ? data.timestamp : null);
const nextKey = (state, tool) => `${tool}#${(state.counters[tool] = (state.counters[tool] || 0) + 1)}`;
function configured(s) {
  if (!s.enabled) throw new AgentError('disabled', `${s.name} is turned off`);
  if (!s.url || !s.key) throw new AgentError('not-configured', !s.url ? 'No server URL' : 'No API key');
  return { url: s.url, key: s.key };
}
function missingText(streamed, segment, output, lost = false) {
  const out = String(output || '').replace(/^\s+/, '').trimEnd(), all = String(streamed || '').trimEnd(), seg = String(segment || '');
  if (!out || all.endsWith(out) || seg.startsWith(out)) return '';
  if (seg && out.startsWith(seg)) return out.slice(seg.length);
  if (!seg) return out;
  return lost ? `\n\n${out}` : ''; // After a lost stream, other text streamed last can be text from before a tool call the stream never reported.
}
class HermesAdapter {
  constructor({ id = 'clark', config, hub, log, paths, timing, custom = false } = {}) {
    this.id = id; this.custom = custom === true;
    this.timing = { backoff: 1000, pollEvery: POLL_EVERY, pollMisses: POLL_MISSES, stopRetry: STOP_RETRY, errorBody: ERROR_BODY_MS, quitAnswer: QUIT_ANSWER_MS, ...(timing || {}) };
    Object.assign(this, { config: typeof config === 'function' ? config : () => config || {}, hub: hub || null, log: logger(log), paths: paths || {}, cache: null, checking: null });
    Object.assign(this, { checks: 0, cachedCheck: 0, runs: new Map(), submitting: new Set(), unstopped: new Map(), steerCap: null });
  }
  canSteer() { return this.steerCap !== false; }
  async steer(turn, { id, input }) { // The steer goes to the run's id: this waits until Hermes took the run (Hermes' api_server_runs.py, October 2026).
    const end = Date.now() + STEER_WAIT; let state = null;
    for (;;) {
      state = [...this.runs.values()].find((s) => s.turn === turn) || null;
      if (state) break;
      if (aborted(turn) || (typeof turn.isOpen === 'function' && !turn.isOpen()) || Date.now() > end) return false;
      await sleep(50, turn.signal);
    }
    if (state.terminal || state.stopping) return false;
    const text = String(input || '').trim();
    const posting = (async () => { // The run can end before Hermes' answer comes in; follow() waits for it before it settles the run's steers.
      let res = null;
      try { res = await this.request('POST', runPath(state, '/steer'), { body: { input: text }, server: state.server }); } catch (err) {
        this.log(`hermes: steer failed: ${err.detail || describe(err)}`);
      }
      if (!res || !res.ok) { // No answer or a server error: Hermes may have taken it, so later run.steered events can't be paired.
        if (res && res.status === 404) this.steerCap = false;
        if (!res || res.status >= 500) state.pairLimit = Math.min(state.pairLimit, state.steers.length);
        return false;
      }
      state.steers.push({ id, text, taken: false }); this.markSteers(turn, state);
      return true;
    })();
    state.posting.add(posting);
    try { return await posting; } finally { state.posting.delete(posting); }
  }
  // A steered message counts as read on the model's next step after a tool call that ended after Hermes took it (run.steered).
  steerAccepted(turn, state, data) { state.accepts.push({ at: stamp(data), ended: false, read: false }); this.markSteers(turn, state); }
  toolEnded(state, data) {
    const at = stamp(data);
    for (const a of state.accepts) if (!a.ended && (a.at === null || at === null || at > a.at)) a.ended = true;
  }
  stepped(turn, state) {
    let any = false;
    for (const a of state.accepts) { if (!a.ended || a.read) continue; a.read = true; any = true; }
    if (any) this.markSteers(turn, state);
  }
  markSteers(turn, state) {
    const n = Math.min(state.steers.length, state.accepts.length, state.pairLimit);
    for (let i = 0; i < n; i++) {
      const s = state.steers[i];
      if (s.taken || !state.accepts[i].read) continue;
      s.taken = true; if (typeof turn.steered === 'function') turn.steered(s.id);
    }
  }
  settleSteers(turn, state, pending) { // pending_steer: accepted messages Hermes never delivered, joined by line breaks; no match leaves all uncounted unread.
    const held = typeof pending === 'string' ? pending.trim() : '';
    let unread = 0;
    if (held) {
      unread = -1;
      for (let n = state.steers.length; n > 0; n--) { if (state.steers.slice(-n).map((s) => s.text).join('\n') === held) { unread = n; break; } }
    }
    state.steers.forEach((s, i) => {
      const read = unread >= 0 ? i < state.steers.length - unread : false;
      if (s.taken || !read) return;
      s.taken = true; if (typeof turn.steered === 'function') turn.steered(s.id);
    });
  }
  settings() {
    const c = this.config() || {};
    return { enabled: c.enabled !== false, name: String(c.name || '').trim() || 'Hermes', url: String(c.url || '').trim(), key: String(c.key || '').trim(), model: String(c.model || '').trim() };
  }
  base(url = this.settings().url) { return serverBase(url); }
  endpoint(path, serverUrl) { return serverEndpoint(serverUrl === undefined ? this.settings().url : serverUrl, path); }
  async request(method, path, { body, headers, auth = true, timeout = CONNECT_TIMEOUT, signal, server } = {}) {
    const { key, url } = server || this.settings();
    const { host } = this.base(url);
    const h = { Accept: 'application/json', ...headers };
    if (auth) h.Authorization = `Bearer ${key}`;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const signals = [AbortSignal.timeout(timeout), ...(signal ? [signal] : [])];
    let res;
    try {
      res = await fetch(this.endpoint(path, url), { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.any(signals) });
    } catch (err) { if (signal && signal.aborted) throw new AgentError('stopped', 'Stopped'); throw networkError(err, host); }
    try { return await jsonAnswer(res); } catch (err) { throw networkError(err, host); }
  }
  invalidate() {
    this.cache = null;
    this.cachedCheck = this.checks; // A check that started before this answers about the old state: it must not fill the cache again.
  }
  configChanged() { this.invalidate(); }
  async models() {
    const s = this.settings();
    const server = configured(s);
    const [routes, options] = await Promise.allSettled([this.request('GET', '/v1/models', { server }),
      this.request('GET', '/api/model/options?include_unconfigured=false', { server, timeout: 15000 })]);
    const ok = (r) => r.status === 'fulfilled' && r.value.ok && r.value.data && typeof r.value.data === 'object';
    if (!ok(routes) && !ok(options)) {
      const answered = [routes, options].find((r) => r.status === 'fulfilled');
      if (answered) throw httpError(answered.value);
      throw networkError(routes.reason, this.base(s.url).host);
    }
    const models = [];
    const add = (m) => { if (models.length < MAX_MODELS && !models.some((x) => x.id === m.id)) models.push(m); };
    let current = null;
    if (ok(options)) {
      const d = options.value.data;
      for (const row of Array.isArray(d.providers) ? d.providers : []) {
        const slug = row && typeof row.slug === 'string' ? row.slug.trim() : '';
        if (!/^[A-Za-z0-9_.:-]{2,80}$/.test(slug)) continue;
        const caps = row.capabilities && typeof row.capabilities === 'object' ? row.capabilities : {};
        const featured = Array.isArray(row.featured_models) && row.featured_models.length ? row.featured_models : null;
        const entries = (featured || (Array.isArray(row.models) ? row.models : []))
          .map((m) => (typeof m === 'string' ? { id: m, label: m } : m && typeof m.id === 'string' ? { id: m.id, label: typeof m.label === 'string' && m.label.trim() ? m.label.trim() : m.id } : null))
          .filter((m) => m && m.id.trim() && m.id.length <= 150);
        for (const m of entries.slice(0, MAX_PER_PROVIDER)) add({ id: `${slug}::${m.id}`, label: m.label, group: String(row.name || slug), efforts: caps[m.id] && caps[m.id].reasoning === false ? [] : EFFORTS });
      }
      const model = typeof d.model === 'string' && d.model ? d.model : typeof d.current_model === 'string' ? d.current_model : '';
      const provider = typeof d.provider === 'string' && d.provider ? d.provider : typeof d.current_provider === 'string' ? d.current_provider : '';
      if (model) current = provider ? `${provider}::${model}` : model;
    }
    if (ok(routes)) {
      for (const m of Array.isArray(routes.value.data.data) ? routes.value.data.data : []) {
        if (m && typeof m.id === 'string' && m.id && m.parent) add({ id: m.id, label: m.id, tag: typeof m.root === 'string' && m.root !== m.id ? m.root : '', route: true, efforts: EFFORTS });
      }
    }
    const own = current && models.find((m) => m.id === current); if (own) own.isDefault = true;
    return { models, efforts: own ? own.efforts : EFFORTS, custom: EFFORTS };
  }
  async skills() {
    const res = await this.request('GET', '/v1/skills', { server: configured(this.settings()), timeout: 15000 });
    if (res.status === 404) return [];
    if (!res.ok) throw httpError(res);
    const list = res.data && Array.isArray(res.data.data) ? res.data.data : [];
    return list.map((k) => ({ name: k && k.name, description: (k && k.description) || '', scope: (k && typeof k.category === 'string' && k.category) || '' }));
  }
  async skillBlocks(turn, server) {
    const blocks = [];
    for (const { name } of (Array.isArray(turn.skills) ? turn.skills : []).slice(0, SKILLS_PER_TURN)) {
      let body = '';
      try {
        const res = await this.request('GET', `/v1/skills/${encodeURIComponent(name)}`, { server, signal: turn.signal });
        if (res.ok && res.data && typeof res.data.body === 'string') body = res.data.body.trim();
      } catch (err) { if (err instanceof AgentError && err.code === 'stopped') throw err; }
      const intro = `[The user invoked the "${name}" skill, so they want you to follow its instructions.`;
      blocks.push(body && body.length <= SKILL_BODY_MAX ? `${intro} The full skill content is loaded below.]\n\n${body}` : `${intro} Load it with skill_view (name "${name}") and follow it.]`);
    }
    return blocks;
  }
  async status({ force = false } = {}) {
    const s = this.settings();
    if (!s.enabled) return { state: 'disabled', detail: '' };
    if (!s.url) return { state: 'unconfigured', detail: 'No server URL' };
    if (!s.key) return { state: 'unconfigured', detail: 'No API key' };
    const key = s.url + '\0' + crypto.createHash('sha256').update(s.key).digest('hex');
    return cachedStatus(this, key, force, () => this.check());
  }
  async check() {
    try {
      const started = Date.now(); // Both checks together stay inside the hub's 12 s status deadline.
      const health = await this.request('GET', '/health', { auth: false });
      if (!health.ok) return { state: 'offline', detail: `Health check answered HTTP ${health.status}` };
      const caps = await this.request('GET', '/v1/capabilities', { timeout: Math.max(2000, 10000 - (Date.now() - started)) });
      if (caps.status === 401 || caps.status === 403) return { state: 'unauthorized', detail: 'The server refused the API key' };
      if (!caps.ok) return { state: 'unknown', detail: `Capabilities answered HTTP ${caps.status}` };
      const features = (caps.data && caps.data.features) || {};
      if (features.run_submission === false || features.run_events_sse === false) return { state: 'unknown', detail: 'This Hermes version has no Runs API' };
      this.steerCap = features.run_steer === true;
      return { state: 'ready', detail: serverName(health.data) };
    } catch (err) {
      const e = err instanceof AgentError ? err : networkError(err, '');
      return { state: e.code === 'not-configured' ? 'unconfigured' : 'offline', detail: e.detail };
    }
  }
  async runTurn(turn) { return runAdapterTurn(this, turn, 'hermes', describe); }
  async turn(turn) {
    const s = this.settings();
    const server = configured(s); // The whole turn talks to this server, so a changed URL or key cannot split a run between two.
    this.base();
    if (aborted(turn)) return { status: 'stopped' };
    const sessionId = await this.session(turn, server);
    if (aborted(turn)) return { status: 'stopped' };
    const skills = await this.skillBlocks(turn, server);
    if (aborted(turn)) return { status: 'stopped' };
    const body = { input: skills.length ? `${skills.join('\n\n')}\n\n${turn.input}` : turn.input, session_id: sessionId };
    if (turn.instructions) body.instructions = turn.instructions;
    const { provider, model } = splitModel(String(turn.model || '').trim() || s.model);
    if (model) body.model = model;
    if (provider) body.provider = provider;
    if (EFFORTS.includes(turn.effort)) body.model_options = { reasoning: { effort: turn.effort }, ...(this.custom ? { reasoning_effort: turn.effort } : {}) };
    const idem = String(turn.id || '').replace(/[^\x21-\x7e]/g, '').slice(0, 200) || crypto.randomUUID();
    const started = await this.submit(body, `rukoo-${idem}`, server, turn.signal); // A retried POST (lost response) must not start the same turn twice.
    const runId = started.data && started.data.run_id;
    if (!runId) throw new AgentError('protocol', 'The server did not return a run id');
    if (typeof turn.accepted === 'function') turn.accepted(); // Hermes has it: even a run stopped before its first event used up this turn's email and notes.
    this.invalidate();
    return this.follow(turn, runId, server);
  }
  // Retried with the same Idempotency-Key: a run Hermes took but Rukoo never heard of could not be followed or stopped. 429 is a refusal.
  async submit(body, key, server, signal) {
    const entry = { body, key, server, pending: null }; this.submitting.add(entry);
    try {
      let failure;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) {
          await sleep(this.timing.backoff * 2 ** (attempt - 1), signal);
          if (signal && signal.aborted) throw new AgentError('stopped', 'Stopped');
        }
        let res;
        try {
          entry.pending = this.request('POST', '/v1/runs', { body, headers: { 'Idempotency-Key': key }, timeout: 20000, server });
          res = await entry.pending;
        } catch (err) { if (!(err instanceof AgentError) || err.code !== 'offline') throw err; failure = err; continue; }
        if (res.status === 202 || res.status === 200) return res;
        failure = httpError(res);
        if (!(res.status >= 500 || res.status === 408)) throw failure;
      }
      throw failure;
    } finally { this.submitting.delete(entry); }
  }
  async stopSubmitted(entry) {
    const runOf = (res) => (res && (res.status === 200 || res.status === 202) && res.data && res.data.run_id) || null;
    let runId = null;
    if (entry.pending) {
      const late = new Promise((resolve) => setTimeout(resolve, this.timing.quitAnswer, null));
      runId = runOf(await Promise.race([entry.pending.catch(() => null), late]));
    }
    if (!runId) {
      try {
        runId = runOf(await this.request('POST', '/v1/runs', { body: entry.body, headers: { 'Idempotency-Key': entry.key }, timeout: 1500, server: entry.server }));
      } catch (err) { this.log(`hermes: asking for a run being started failed: ${err.detail || describe(err)}`); }
    }
    if (runId) await this.sendStop({ runId, server: entry.server }, 1500);
  }
  async session(turn, server) {
    const conversation = turn.conversation || {};
    const known = conversation.provider && conversation.provider.sessionId;
    if (known) {
      const res = await this.request('GET', `/api/sessions/${encodeURIComponent(known)}`, { signal: turn.signal, server });
      if (res.ok) return known;
      if (res.status !== 404) throw httpError(res);
      this.log(`hermes: session ${known} is gone, starting a new one`);
    }
    const title = clip(`Rukoo: ${conversation.title || 'Chat'}`, 100); // Hermes wants unique titles: a second chat about the same subject gets the chat id too.
    const titles = [title, clip(`${title.slice(0, 85)} (${String(conversation.id || '').slice(-6) || Date.now().toString(36)})`, 100), null];
    for (const t of titles) {
      const res = await this.request('POST', '/api/sessions', { body: t ? { title: t } : {}, signal: turn.signal, server });
      const id = res.ok && res.data && res.data.session && res.data.session.id;
      if (id) {
        turn.setProvider({ sessionId: id });
        if (known) {
          turn.emit({ type: 'notice', tone: 'info', code: 'new-session', text: `${this.settings().name} started a new session` });
          if (typeof turn.startOver === 'function') await turn.startOver();
        }
        return id;
      }
      if (res.status !== 400) throw httpError(res);
    }
    throw new AgentError('protocol', 'Could not create a Hermes session');
  }
  async follow(turn, runId, server = { url: this.settings().url, key: this.settings().key }) {
    const name = this.settings().name;
    const state = { runId, server, turn, steers: [], posting: new Set(), accepts: [], pairLimit: Infinity, lastSeq: -1, terminal: null,
      text: '', segment: '', counters: {}, open: {}, subagents: new Map(), approvals: new Map(), stopping: false, controller: new AbortController() };
    this.runs.set(runId, state);
    const onAbort = () => this.stopRun(state);
    if (turn.signal) { if (turn.signal.aborted) onAbort(); else turn.signal.addEventListener('abort', onAbort, { once: true }); }
    try {
      let failures = 0;
      while (!state.terminal && !state.controller.signal.aborted) {
        let outcome; const seen = state.lastSeq;
        try { outcome = await this.stream(turn, state, name); } catch (err) {
          if (err instanceof AgentError && err.code !== 'offline') throw err;
          outcome = 'error';
          this.log(`hermes: event stream for ${runId} failed: ${err.detail || describe(err)}`);
        }
        if (state.terminal || state.controller.signal.aborted) break;
        if (state.lastSeq > seen) failures = 0; // Five reconnects in a row without progress, not five over a long run.
        if (outcome === 'gone' || ++failures > RECONNECTS) {
          const res = await this.watch(state, name, outcome !== 'gone');
          if (res && res.status === 'running') { failures = 0; continue; }
          state.lost = true; state.terminal = res;
          break;
        }
        await sleep(Math.min(this.timing.backoff * 2 ** (failures - 1), 8 * this.timing.backoff), state.controller.signal);
      }
    } catch (err) {
      // Rukoo lets go of a run that may still be going: stop it first, so an approved action can't go on where Stop no longer reaches.
      if (!state.terminal && !state.stopping) { state.stopping = true; if (!(await this.sendStop(state))) this.keepStopping(state); }
      throw err;
    } finally {
      if (turn.signal) turn.signal.removeEventListener('abort', onAbort);
      clearTimeout(state.stopTimer);
      this.runs.delete(runId);
      if (state.terminal) this.settleStop(state);
    }
    for (const key of Object.values(state.open).flat()) turn.emit({ type: 'tool-end', key, error: false });
    const t = state.terminal;
    if (!t) return { status: 'stopped' };
    if (t.status !== 'stopped') { // A stop can drop what Hermes held without a trace, so only a run that ran its course settles its steers.
      if (state.posting.size) await Promise.allSettled([...state.posting]);
      if (state.steers.length) this.settleSteers(turn, state, t.pendingSteer);
    }
    if (t.status === 'done' && t.output) {
      const missing = missingText(state.text, state.segment, t.output, Boolean(state.lost));
      if (missing) turn.emit({ type: 'text', delta: missing });
    }
    if (t.status === 'error') turn.emit({ type: 'error', code: t.error.code, detail: t.error.detail });
    return t.status === 'error' ? { status: 'error', error: t.error } : { status: t.status };
  }
  async stream(turn, state, name) {
    const { key, url } = state.server;
    const { host } = this.base(url);
    const headers = { Authorization: `Bearer ${key}`, Accept: 'text/event-stream' };
    let path = runPath(state, '/events');
    if (state.lastSeq >= 0) { headers['Last-Event-ID'] = String(state.lastSeq); path += `?last_seq=${state.lastSeq}`; }
    const connect = new AbortController(); // Only connecting has a deadline; the stream itself stays open as long as the run takes.
    const timer = setTimeout(() => connect.abort(), CONNECT_TIMEOUT);
    let res;
    try {
      res = await fetch(this.endpoint(path, url), { headers, redirect: 'error', signal: AbortSignal.any([connect.signal, state.controller.signal]) });
    } catch (err) { if (state.controller.signal.aborted) return 'aborted'; throw networkError(err, host); } finally { clearTimeout(timer); }
    if (res.status === 404) { res.body?.cancel().catch(() => {}); return 'gone'; }
    if (!res.ok) {
      const text = await readCapped(res, this.timing.errorBody); // The connect deadline is over once the headers are in: the body gets its own.
      let data = text; try { data = JSON.parse(text); } catch {}
      const err = httpError({ status: res.status, data }); // A passing error says nothing about the run: like a dropped connection, it is tried again.
      if (res.status >= 500 || res.status === 408 || res.status === 429) throw new AgentError('offline', err.detail);
      throw err;
    }
    return readSse(res.body, new SseParser((frame) => this.onFrame(turn, state, name, frame)), { idleMs: SILENCE, signal: state.controller.signal });
  }
  async poll(state) {
    const res = await this.request('GET', runPath(state), { server: state.server });
    if (!res.ok || !res.data) return null;
    const d = res.data;
    const pendingSteer = typeof d.pending_steer === 'string' ? d.pending_steer : '';
    if (d.status === 'completed') return { status: 'done', output: d.output || '', pendingSteer };
    if (d.status === 'cancelled') return { status: 'stopped', pendingSteer };
    if (d.status === 'failed' || d.status === 'interrupted') return { status: 'error', error: this.failure(d), pendingSteer };
    if (['queued', 'running', 'waiting_for_approval', 'stopping'].includes(d.status)) return { status: 'running' };
    return null;
  }
  async watch(state, name, retry = false) { // Gives up only after stopping the run: an approved action must not go on where Stop no longer reaches it.
    let misses = 0;
    while (!state.controller.signal.aborted) {
      const res = await this.poll(state).catch(() => null);
      if (res && (res.status !== 'running' || retry)) return res;
      if (res) misses = 0;
      else if (++misses >= this.timing.pollMisses) {
        state.stopping = true;
        if (await this.sendStop(state)) throw new AgentError('offline', `Lost the connection to ${name} during the turn; Rukoo stopped the run`);
        this.keepStopping(state);
        throw new AgentError('offline', `Lost the connection to ${name} during the turn; Rukoo keeps asking it to stop the run`);
      }
      await sleep(this.timing.pollEvery, state.controller.signal);
    }
    return null;
  }
  failure(data) {
    const detail = clip(data.error || data.message || data.turn_exit_reason || 'The run failed', 200);
    if (/\b429\b|rate.?limit/i.test(detail)) return { code: 'rate-limited', detail };
    if (data.event === 'run.interrupted' || data.status === 'interrupted') return { code: 'offline', detail };
    return { code: 'unknown', detail };
  }
  onFrame(turn, state, name, frame) {
    let data; try { data = JSON.parse(frame.data); } catch { return; }
    if (!data || typeof data !== 'object') return;
    const seq = typeof data.seq === 'number' ? data.seq : frame.id !== null && /^\d+$/.test(frame.id) ? Number(frame.id) : null;
    if (seq !== null) { if (seq <= state.lastSeq) return; state.lastSeq = seq; } // A resumed stream replays from Last-Event-ID; never apply an event twice.
    const event = data.event || frame.event;
    try { this.onEvent(turn, state, name, event, data); } catch (err) { this.log(`hermes: could not handle ${event}`, err); }
  }
  onEvent(turn, state, name, event, data) {
    switch (event) {
      case 'message.delta':
      case 'assistant.delta': {
        this.stepped(turn, state);
        let delta = typeof data.delta === 'string' ? data.delta : '';
        if (!state.segment) delta = delta.replace(/^\s+/, '');
        if (!delta) return;
        state.segment += delta; state.text += delta;
        turn.emit({ type: 'text', delta }); return;
      }
      case 'message.interim':
      case 'assistant.commentary':
        this.stepped(turn, state);
        if (!data.already_streamed && typeof data.text === 'string' && data.text.trim()) {
          state.segment = '';
          turn.emit({ type: 'commentary', text: data.text.trim() });
        }
        return;
      case 'tool.started': {
        const tool = String(data.tool || data.tool_name || 'tool');
        const key = nextKey(state, tool);
        (state.open[tool] = state.open[tool] || []).push(key);
        state.segment = '';
        turn.emit({ type: 'tool-start', key, name: tool, detail: clip(untag(data.preview || ''), 200) }); return;
      }
      case 'tool.completed':
      case 'tool.failed': {
        const tool = String(data.tool || data.tool_name || 'tool');
        let key = state.open[tool] && state.open[tool].shift();
        if (!key) { key = nextKey(state, tool); turn.emit({ type: 'tool-start', key, name: tool, detail: '' }); }
        const error = event === 'tool.failed' || Boolean(data.error);
        const end = { type: 'tool-end', key, error };
        if (error && data.preview) end.detail = clip(data.preview, 200);
        state.segment = ''; turn.emit(end);
        this.toolEnded(state, data); return;
      }
      case 'subagent.start': {
        const n = (state.counters.subagent = (state.counters.subagent || 0) + 1);
        const id = data.subagent_id || data.delegation_id || `#${n}`;
        const key = `subagent:${id}`;
        state.subagents.set(String(id), key);
        state.segment = '';
        turn.emit({ type: 'tool-start', key, name: 'subagent', detail: clip(data.goal || data.preview || '', 200) }); return;
      }
      case 'subagent.complete': {
        let id = String(data.subagent_id || data.delegation_id || '');
        let key = state.subagents.get(id);
        if (!key) { const first = state.subagents.entries().next().value; if (!first) return; [id, key] = first; }
        state.subagents.delete(id);
        turn.emit({ type: 'tool-end', key, error: /fail|error/i.test(String(data.status || '')) }); return;
      }
      case 'approval.request':
        state.segment = '';
        this.approval(turn, state, name, data).catch((err) => this.log('hermes: approval failed', err)); return;
      case 'approval.responded': { const pending = state.approvals.get(String(data.request_id || '')); if (pending) this.expire(turn, pending); return; }
      case 'run.completed':
        state.terminal = { status: 'done', output: typeof data.output === 'string' ? data.output : '', pendingSteer: data.pending_steer };
        if (data.usage) turn.emit({ type: 'usage', ...data.usage }); return;
      case 'run.cancelled': state.terminal = { status: 'stopped', pendingSteer: data.pending_steer }; return;
      case 'run.failed':
      case 'run.interrupted': state.terminal = { status: 'error', error: this.failure(data), pendingSteer: data.pending_steer }; return;
      case 'error': state.terminal = { status: 'error', error: { code: 'unknown', detail: clip(data.message || 'Hermes reported an error', 200) } }; return;
      case 'run.steered': this.steerAccepted(turn, state, data); return;
      case 'reasoning.available': this.stepped(turn, state); return;
      default: return;
    }
  }
  async approval(turn, state, name, data) {
    const ids = Array.isArray(data.choices) && data.choices.length ? data.choices : ['once', 'deny'];
    const choices = ids.map((id) => CHOICES[String(id).toLowerCase()]).filter(Boolean);
    if (!choices.some((c) => c.id === 'deny')) choices.push(CHOICES.deny);
    const command = typeof data.command === 'string' ? data.command : '';
    let tool = { name: 'terminal', kind: 'command' };
    const fields = [];
    if (data.pattern_key === 'mcp_elicitation') {
      const m = /MCP tool '([^']+)' on (?:UNTRUSTED )?server '([^']+)'/i.exec(command);
      tool = m ? { name: `mcp__${m[2]}__${m[1]}`, kind: 'mcp', server: m[2], tool: m[1] } : { name: 'mcp', kind: 'other' };
      if (command) fields.push({ key: 'input', label: 'Tool', value: command });
    } else if (command) { fields.push({ key: 'command', label: 'Command', value: command }); }
    const requestId = String(data.request_id || '');
    const detail = clip(echoFree(typeof data.description === 'string' ? data.description : '', fields), 2000);
    const promise = turn.approve({ title: approvalTitle(name, tool, 'a tool'), detail, fields, tool, choices, key: requestId || null });
    const pending = { promise, requestId }; if (requestId) state.approvals.set(requestId, pending);
    let choice; try { choice = await promise; } finally { state.approvals.delete(requestId); }
    if (!choice || choice === 'cancel' || pending.expired || state.terminal) return;
    await this.answer(turn, state, requestId ? { choice, request_id: requestId } : { choice });
  }
  async answer(turn, state, body) {
    let failure;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await sleep(this.timing.backoff * 2 ** (attempt - 1), state.controller.signal);
      if (state.terminal || state.stopping || state.controller.signal.aborted) return; // Stop wins: a later answer would let the waiting command go on.
      let res;
      try {
        res = await this.request('POST', runPath(state, '/approval'), { body, server: state.server });
      } catch (err) { if (!(err instanceof AgentError) || err.code !== 'offline') throw err; failure = err; continue; }
      if (res.ok || res.status === 409) return;
      failure = httpError(res);
      if (!(res.status >= 500 || res.status === 408 || res.status === 429)) break;
    }
    if (state.terminal || state.stopping) return;
    turn.emit({ type: 'error', code: failure.code, detail: `${failure.detail ? `${failure.detail}. ` : ''}Your answer did not reach Hermes, so Rukoo is asking it to stop the run.` });
    this.stopRun(state);
  }
  expire(turn, pending) {
    pending.expired = true;
    const itemId = (pending.promise && pending.promise.itemId) || pending.requestId;
    const cid = turn.conversation && turn.conversation.id;
    if (itemId && cid && this.hub && typeof this.hub.expireApproval === 'function') this.hub.expireApproval(cid, itemId);
  }
  stopRun(state) {
    if (state.stopping) return;
    state.stopping = true;
    this.sendStop(state, CONNECT_TIMEOUT).then((taken) => { if (!taken && !state.terminal) this.keepStopping(state); });
    state.stopTimer = setTimeout(() => state.controller.abort(), STOP_WAIT);
  }
  async sendStop(state, timeout = 5000) { // true when Hermes took the stop or nothing is left to stop (200, 404, 409); anything else says nothing.
    try {
      const res = await this.request('POST', runPath(state, '/stop'), { timeout, server: state.server });
      if (res.ok || res.status === 404 || res.status === 409) return true;
      this.log(`hermes: stopping ${state.runId} failed: HTTP ${res.status}`);
    } catch (err) { this.log(`hermes: stopping ${state.runId} failed: ${err.detail || describe(err)}`); }
    return false;
  }
  keepStopping(state) {
    if (this.unstopped.has(state.runId)) return;
    this.unstopped.set(state.runId, state);
    let wait = this.timing.stopRetry;
    const schedule = () => {
      state.retryTimer = setTimeout(async () => {
        const taken = await this.sendStop(state);
        if (this.unstopped.get(state.runId) !== state) return;
        if (taken) return this.settleStop(state);
        wait = Math.min(wait * 2, 10 * this.timing.stopRetry); schedule();
      }, wait);
      if (state.retryTimer.unref) state.retryTimer.unref(); // Never what keeps the app (or a test run) from exiting.
    };
    schedule();
  }
  settleStop(state) { clearTimeout(state.retryTimer); if (this.unstopped.get(state.runId) === state) this.unstopped.delete(state.runId); }
  async dispose() {
    const runs = new Map([...this.unstopped, ...this.runs]);
    for (const state of this.unstopped.values()) clearTimeout(state.retryTimer);
    this.unstopped.clear(); this.runs.clear();
    const stops = [...runs.values()].map((state) => { state.stopping = true; state.controller.abort(); return this.sendStop(state, 2000); });
    for (const entry of this.submitting) stops.push(this.stopSubmitted(entry));
    this.submitting.clear();
    await Promise.all(stops);
  }
}
module.exports = { serverName, HermesAdapter, missingText, splitModel };
