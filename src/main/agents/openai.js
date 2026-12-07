'use strict';
// A custom agent on an OpenAI-compatible Chat Completions server. With history on, Rukoo keeps and resends earlier turns.
const crypto = require('crypto');
const { ChatCompletionsAdapter } = require('./chat-completions');
const { AgentError } = require('./proc');
const { networkError, httpError } = require('./http');
const MAX_MODELS = 300; const HISTORY_MAX = 200000; // the earlier turns kept per chat, in characters
const PROTOCOL = { name: 'openai', headersTimeout: 60000, displayName: (s) => s.name, streamError: 'The server reported an error', idleSuffix: '' };
const text = (v) => String(v || '').trim();
class OpenAiAdapter extends ChatCompletionsAdapter {
  constructor(options = {}) { super(options, PROTOCOL); }
  settings() {
    const c = this.config() || {};
    return { enabled: c.enabled !== false, name: text(c.name) || 'Agent', url: text(c.url), key: text(c.key), model: text(c.model), history: c.history !== false };
  }
  missing(s) { return s.url ? '' : 'No server URL'; }
  statusKey(s) { return [s.url, crypto.createHash('sha256').update(s.key).digest('hex')].join('\0'); }
  headers(key, extra = {}) { return { Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...extra }; }
  async models() {
    const s = this.settings();
    this.ready(s);
    const res = await this.request('GET', '/v1/models', { server: s });
    if (res.status === 404) return { models: [], efforts: [], custom: [] };
    if (!res.ok) throw httpError(res);
    const models = [];
    for (const m of res.data && Array.isArray(res.data.data) ? res.data.data : []) {
      if (models.length >= MAX_MODELS) break;
      const id = m && typeof m.id === 'string' ? m.id.trim() : '';
      if (id && id.length <= 150 && !models.some((x) => x.id === id)) models.push({ id, label: id, efforts: [] });
    }
    return { models, efforts: [], custom: [] };
  }
  async check(s) {
    try {
      const res = await this.request('GET', '/v1/models', { server: s });
      if (res.status === 401 || res.status === 403) return { state: 'unauthorized', detail: 'The server refused the key' };
      if (res.status === 404) return { state: 'ready', detail: 'The server lists no models' };
      if (!res.ok) return { state: res.status >= 500 || res.status === 429 ? 'offline' : 'unknown', detail: httpError(res).detail };
      const list = res.data && Array.isArray(res.data.data) ? res.data.data : null;
      if (!list) return { state: 'unknown', detail: 'The server at this address is not OpenAI-compatible' };
      return { state: 'ready', detail: `OpenAI-compatible, ${list.length} model${list.length === 1 ? '' : 's'}` };
    } catch (err) {
      const e = err instanceof AgentError ? err : networkError(err, '');
      return { state: e.code === 'not-configured' ? 'unconfigured' : 'offline', detail: e.detail };
    }
  }
  async turn(turn) {
    const s = this.settings();
    this.ready(s);
    if (turn.signal && turn.signal.aborted) return { status: 'stopped' };
    const conversation = turn.conversation || {};
    const known = conversation.provider || {};
    const user = typeof known.sessionUser === 'string' && known.sessionUser ? known.sessionUser : `rukoo:${conversation.id || crypto.randomUUID()}`;
    if (known.sessionUser !== user) turn.setProvider({ sessionUser: user });
    const history = s.history ? cleanHistory(known.history) : [];
    const messages = [...(turn.instructions ? [{ role: 'system', content: turn.instructions }] : []), ...history, { role: 'user', content: turn.input }];
    const body = { model: text(turn.model) || s.model || 'default', user, stream: true, messages };
    const headers = this.headers(s.key, { Accept: 'text/event-stream', 'Content-Type': 'application/json' });
    return this.stream(turn, s.url, headers, body, async (res, controller) => {
      const state = { done: false, finished: false, error: null, text: '' };
      // The server had the message, so it goes into the history however the turn ends.
      const keep = (complete) => {
        if (!s.history) return;
        const answer = complete || !state.text ? state.text : `${state.text}\n\n[This answer was cut off here.]`;
        turn.setProvider({ history: trimHistory([...history, { role: 'user', content: turn.input }, ...(answer ? [{ role: 'assistant', content: answer }] : [])]) });
      };
      let result;
      try { result = await this.follow(turn, res, controller, state, s.name); } catch (err) { keep(false); throw err; }
      keep(result.status === 'done');
      return result;
    });
  }
  responseError(status, data) { return status === 404 ? new AgentError('not-configured', 'The server has no /v1/chat/completions endpoint') : null; }
  streamDetail(detail) { return detail; }
  async follow(turn, res, controller, state, name) { return this.readStream(turn, res, controller, state, name); }
}
function cleanHistory(list) {
  return (Array.isArray(list) ? list : []).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').map((m) => ({ role: m.role, content: m.content }));
}
function trimHistory(list) {
  const out = cleanHistory(list);
  let size = out.reduce((n, m) => n + m.content.length, 0);
  while (out.length > 2 && size > HISTORY_MAX) size -= out.splice(0, out[1] && out[1].role === 'assistant' ? 2 : 1).reduce((n, m) => n + m.content.length, 0);
  return out;
}
module.exports = { OpenAiAdapter, trimHistory, HISTORY_MAX };
