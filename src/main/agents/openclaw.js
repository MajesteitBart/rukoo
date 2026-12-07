'use strict';
// OpenClaw through its gateway's Chat Completions endpoint (docs.openclaw.ai/gateway/openai-http-api, v2026.10.5).
const crypto = require('crypto');
const { ChatCompletionsAdapter } = require('./chat-completions');
const { AgentError } = require('./proc');
const { networkError, httpError, errorText } = require('./http');
const DEFAULT_AGENT = 'default'; const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PROTOCOL = { name: 'openclaw', headersTimeout: 30000, displayName: () => 'OpenClaw', streamError: 'OpenClaw reported an error', idleSuffix: ', which stops the run' };
const RESTORE = '. Restore the session in OpenClaw’s Control UI, or start a new chat.';
const text = (v) => String(v || '').trim();
class OpenClawAdapter extends ChatCompletionsAdapter {
  constructor({ id = 'openclaw', ...options } = {}) { super({ id, ...options }, PROTOCOL); }
  settings() {
    const c = this.config() || {};
    const agent = text(c.agent);
    return { enabled: c.enabled !== false, name: 'OpenClaw', url: text(c.url), key: text(c.key), agent: AGENT_ID.test(agent) ? agent : '', model: text(c.model) };
  }
  missing(s) { return !s.url ? 'No gateway URL' : s.key ? '' : 'No gateway token'; }
  statusKey(s) { return [s.url, s.agent, crypto.createHash('sha256').update(s.key).digest('hex')].join('\0'); }
  headers(key) { return { Accept: 'application/json', Authorization: 'Bearer ' + key }; }
  async models() { this.ready(); return { models: [], efforts: [], custom: [] }; }
  async check(s) {
    try {
      const res = await this.request('GET', '/v1/models', { server: s });
      if (res.status === 401 || res.status === 403) return { state: 'unauthorized', detail: 'The gateway refused the token' };
      if (res.status === 404) return { state: 'unknown', detail: endpointOff().detail };
      if (!res.ok) return { state: res.status >= 500 || res.status === 429 ? 'offline' : 'unknown', detail: httpError(res).detail };
      const list = res.data && Array.isArray(res.data.data) ? res.data.data : null;
      if (!list) return { state: 'unknown', detail: 'The server at this address is not an OpenClaw gateway' };
      const agent = s.agent || DEFAULT_AGENT;
      const ids = new Set(list.map((m) => (m && typeof m.id === 'string' ? m.id.toLowerCase() : '')));
      if (s.agent && !ids.has(`openclaw/${agent.toLowerCase()}`)) return { state: 'unknown', detail: `The gateway has no agent "${agent}"` };
      return { state: 'ready', detail: `OpenClaw gateway, agent ${agent}` };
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
    // A chat keeps the agent and session it started with.
    const agent = AGENT_ID.test(String(known.agent || '')) ? known.agent : s.agent || DEFAULT_AGENT;
    const user = typeof known.sessionUser === 'string' && known.sessionUser ? known.sessionUser : `rukoo:${conversation.id || crypto.randomUUID()}`;
    if (known.agent !== agent || known.sessionUser !== user) turn.setProvider({ agent, sessionUser: user });
    const messages = [...(turn.instructions ? [{ role: 'system', content: turn.instructions }] : []), { role: 'user', content: turn.input }];
    const body = { model: `openclaw/${agent}`, user, stream: true, messages };
    const headers = { Accept: 'text/event-stream', 'Content-Type': 'application/json', Authorization: `Bearer ${s.key}` };
    const model = text(turn.model) || s.model;
    if (model) headers['x-openclaw-model'] = model;
    return this.stream(turn, s.url, headers, body, (res, controller) => this.follow(turn, res, controller));
  }
  responseError(status, data) {
    if (status === 404) return endpointOff();
    return status === 409 ? new AgentError('unknown', `${errorText(data) || 'OpenClaw archived this chat’s session'}${RESTORE}`) : null;
  }
  streamDetail(detail) { return /archiv/i.test(detail) ? `${detail}${RESTORE}` : detail; }
  async follow(turn, res, controller) { return this.readStream(turn, res, controller, { done: false, finished: false, error: null, text: false }, 'OpenClaw'); }
}
function endpointOff() {
  return new AgentError('not-configured', 'The gateway has no Chat Completions endpoint. Turn on gateway.http.endpoints.chatCompletions.enabled in the OpenClaw config');
}
module.exports = { OpenClawAdapter };
