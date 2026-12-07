'use strict';

const fs = require('fs');
const crypto = require('crypto');

const args = process.argv.slice(2);
const log = process.env.FAKE_CLAUDE_LOG;
const note = (entry) => log && fs.appendFileSync(log, JSON.stringify(entry) + '\n');
note({ argv: args, env: { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR || null, CLAUDECODE: process.env.CLAUDECODE || null, ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE || null }, cwd: process.cwd() });

const flag = (name) => {
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = args.indexOf(`--${name}`);
  return i === -1 ? null : args[i + 1];
};
const resume = flag('resume');
const sessionId = resume || flag('session-id') || crypto.randomUUID();
const out = message => process.stdout.write(JSON.stringify({ ...message, session_id: sessionId, uuid: crypto.randomUUID() }) + '\n');

const stream = (event) => out({ type: 'stream_event', event, parent_tool_use_id: null });
const init = () => out({ type: 'system', subtype: 'init', cwd: process.cwd(), tools: ['Bash', 'mcp__rukoo__get_context'], mcp_servers: [{ name: 'rukoo', status: 'connected' }], model: 'claude-opus-5-5', permissionMode: 'default', apiKeySource: 'none', claude_code_version: '2.1.291' });
const result = (fields = {}) => out({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1, duration_ms: 10, stop_reason: 'end_turn', total_cost_usd: 0.01, usage: { input_tokens: 3, output_tokens: 5 }, terminal_reason: 'completed', ...fields });

async function textBlock(index, parts, delay = 0) {
  stream({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
  for (const text of parts) {
    stream({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
  }
  stream({ type: 'content_block_stop', index });
  return true;
}

async function hello() {
  stream({ type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [] } });
  stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
  stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Checking the email.' } });
  stream({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'abc' } });
  stream({ type: 'content_block_stop', index: 0 });
  stream({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_ctx', name: 'mcp__rukoo__get_context', input: {} } });
  stream({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"conversation_id":"c_1"}' } });
  stream({ type: 'content_block_stop', index: 1 });
  out({ type: 'assistant', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_ctx', name: 'mcp__rukoo__get_context', input: { conversation_id: 'c_1' } }] }, parent_tool_use_id: null });
  stream({ type: 'message_delta', delta: { stop_reason: 'tool_use' } });
  stream({ type: 'message_stop' });
  out({ type: 'user', message: { role: 'user', content: [{ tool_use_id: 'toolu_ctx', type: 'tool_result', content: [{ type: 'text', text: '{"open_message":null}' }] }] }, parent_tool_use_id: null });
  // A subagent's own stream must not reach the transcript.
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'SUBAGENT' } }, parent_tool_use_id: 'toolu_task' });
  stream({ type: 'message_start', message: { id: 'msg_2', role: 'assistant', content: [] } });
  await textBlock(0, ['Hel', 'lo ', 'één ✓']);
  out({ type: 'assistant', message: { id: 'msg_2', role: 'assistant', content: [{ type: 'text', text: 'Hello één ✓' }] }, parent_tool_use_id: null });
  stream({ type: 'message_stop' });
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' } });
  result({ result: 'Hello één ✓' });
}

require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
  note({ stdin: line });
  const message = JSON.parse(line);
  if (message.type !== 'user') return;
  init();
  await hello();
});
