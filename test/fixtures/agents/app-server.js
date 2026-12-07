'use strict';

const fs = require('fs');
const crypto = require('crypto');

const log = process.env.FAKE_CODEX_LOG;
const note = (entry) => log && fs.appendFileSync(log, JSON.stringify(entry) + '\n');
note({ argv: process.argv.slice(2), pid: process.pid, env: { RUKOO_MCP_TOKEN: process.env.RUKOO_MCP_TOKEN || null, ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE || null } });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const notify = (method, params) => send({ method, params });
async function runTurn(threadId, turnId, text) {
  const base = { threadId, turnId };
  const item = (type, fields) => ({ type, id: `${type}_${crypto.randomBytes(3).toString('hex')}`, ...fields });
  const started = (it) => notify('item/started', { item: it, ...base, startedAtMs: Date.now() });
  const completed = (it) => notify('item/completed', { item: it, ...base, completedAtMs: Date.now() });
  const finish = (status, error = null) => {
    notify('thread/status/changed', { threadId, status: { type: 'idle' } });
    notify('turn/completed', { threadId, turn: { id: turnId, items: [], itemsView: 'summary', status, error, startedAt: 1, completedAt: 2, durationMs: 1000 } });
  };
  const answer = async (parts) => {
    const msg = item('agentMessage', { text: '', phase: 'final_answer', memoryCitation: null, delivery: null, questions: null });
    started(msg);
    for (const delta of parts) notify('item/agentMessage/delta', { ...base, itemId: msg.id, delta });
    completed({ ...msg, text: parts.join('') });
  };
  notify('thread/status/changed', { threadId, status: { type: 'active', activeFlags: [] } });
  notify('turn/started', { threadId, turn: { id: turnId, items: [], status: 'inProgress', error: null } });
  // The turn's own message, as 0.165 reports it (without a clientId, when turn/start gave none).
  const own = item('userMessage', { content: [{ type: 'text', text, text_elements: [] }], clientId: null });
  started(own);
  completed(own);
  // Default: commentary, a reasoning summary, Rukoo's get_context over MCP, then the answer.
  const commentary = item('agentMessage', { text: '', phase: 'commentary' });
  started(commentary);
  notify('item/agentMessage/delta', { ...base, itemId: commentary.id, delta: 'I’ll check ' });
  notify('item/agentMessage/delta', { ...base, itemId: commentary.id, delta: 'the email.' });
  completed({ ...commentary, text: 'I’ll check the email.' });
  const reasoning = item('reasoning', { summary: [], content: [] });
  started(reasoning);
  notify('item/reasoning/summaryPartAdded', { ...base, itemId: reasoning.id, summaryIndex: 0 });
  notify('item/reasoning/summaryTextDelta', { ...base, itemId: reasoning.id, delta: '**Reading**', summaryIndex: 0 });
  completed({ ...reasoning, summary: ['**Reading**'] });
  const call = item('mcpToolCall', { server: 'rukoo', tool: 'get_context', status: 'inProgress', arguments: { conversation_id: 'c_1' }, result: null, error: null, durationMs: null });
  started(call);
  completed({ ...call, status: 'completed', result: { content: [{ type: 'text', text: '{}' }], structuredContent: null, _meta: null }, durationMs: 2 });
  const search = item('webSearch', { query: 'rukoo mail', action: { type: 'search', query: 'rukoo mail' }, results: null });
  started(search);
  completed(search);
  notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total: { totalTokens: 20 }, last: { totalTokens: 20, inputTokens: 15, outputTokens: 5 } } });
  await answer(['Hel', 'lo ', 'één ✓']);
  finish('completed');
}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  note({ in: request });
  const { id, method, params } = request;
  if (id === undefined) return;
  if (method === 'initialize') return send({ id, result: { userAgent: 'test' } });
  if (method === 'thread/start') return send({ id, result: { thread: { id: crypto.randomUUID(), turns: [] } } });
  if (method === 'turn/start') {
    const turnId = crypto.randomUUID();
    send({ id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } });
    return runTurn(params.threadId, turnId, params.input[0].text);
  }
  send({ id, error: { code: -32601, message: method } });
});
