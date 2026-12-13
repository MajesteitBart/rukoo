'use strict';
// Smoke-tests one agent adapter live, outside Electron: node scripts/agent-smoke.js clark|claude|codex|openclaw [--all] [--allow]
// Starts Rukoo's MCP server behind a hub stand-in with one tool, get_context (a fixed demo email), runs one turn and prints every adapter event.
// --all adds a memory turn, an approval turn (a file write, denied unless --allow) and a stopped turn. Clark and OpenClaw can't reach this MCP
// server, so for them it checks streaming, two-turn session continuity and stop. Clark: RUKOO_CLARK_KEY or ~/.rukoo-dev/clark.key, RUKOO_CLARK_URL.
// Claude: CLAUDE_CONFIG_DIR. OpenClaw: RUKOO_OPENCLAW_TOKEN or ~/.rukoo-dev/openclaw.token, RUKOO_OPENCLAW_URL, RUKOO_OPENCLAW_AGENT; the gateway
// needs gateway.http.endpoints.chatCompletions.enabled, and its session stays. The Hermes session, Claude transcript and Codex thread are deleted.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AGENTS = ['clark', 'claude', 'codex', 'openclaw'];
const agent = process.argv[2];
const ALL = process.argv.includes('--all'); const ALLOW = process.argv.includes('--allow');
if (!AGENTS.includes(agent)) { console.error('usage: node scripts/agent-smoke.js clark|claude|codex|openclaw [--all] [--allow]'); process.exit(2); }
const ROOT = path.join(__dirname, '..');
const WORKSPACE = path.join(os.tmpdir(), 'rukoo-agent-smoke', 'workspace');
fs.mkdirSync(WORKSPACE, { recursive: true });
const DEMO_EMAIL = { id: 'demo:INBOX:42', messageId: '<call-thursday@example.com>', account: 'demo@rukoo.app', folder: 'INBOX',
  from: { name: 'Sanne de Vries', address: 'sanne@example.com' }, to: [{ name: 'Demo', address: 'demo@rukoo.app' }], date: '2026-10-06T09:12:00.000Z',
  subject: 'Call on Thursday about the proposal',
  text: 'Hi,\n\nCan we have a call on Thursday at 10:00 about the proposal? Let me know if that works.\n\nSanne' };
const GET_CONTEXT = {
  name: 'get_context', title: 'Get context', description: 'What the user sees in Rukoo Mail right now: the open email and the conversation.',
  inputSchema: { type: 'object', properties: { conversation_id: { type: 'string' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } };
const t0 = Date.now();
const stamp = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`.padStart(8);
const say = (...args) => console.log(stamp(), ...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (value, max = 160) => { const s = typeof value === 'string' ? value : JSON.stringify(value); return s.length > max ? s.slice(0, max) + '…' : s; };
class HubStandIn {
  tokens = new Map();
  threads = new Map();
  calls = [];
  hash(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }
  issueToken({ agent: who, conversationId }) {
    const token = crypto.randomBytes(32).toString('base64url');
    this.tokens.set(this.hash(token), { agent: who, conversationId: conversationId || null, remote: false }); return token;
  }
  revokeToken(token) { this.tokens.delete(this.hash(token)); }
  identify(token) { return token ? this.tokens.get(this.hash(token)) || null : null; }
  mapThread(threadId, conversationId) { this.threads.set(threadId, conversationId); }
  expireApproval(conversationId, itemId) { say('hub.expireApproval', conversationId, itemId); }
  listTools() { return [GET_CONTEXT]; }
  async callTool(identity, name, args, meta) {
    const bare = String(name).replace(/^mcp__rukoo__|^mcp_rukoo_/, ''); this.calls.push({ identity, name, args, meta });
    say(`MCP tools/call ${name} from ${identity.agent}`, short(args), meta && meta.threadId ? `threadId=${meta.threadId}` : '');
    if (bare !== 'get_context') return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
    const result = { conversation_id: args.conversation_id || identity.conversationId || (meta && this.threads.get(meta.threadId)) || null,
      agent: identity.agent, today: new Date().toISOString().slice(0, 10), open_message: DEMO_EMAIL, composer: null };
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
  }
}
async function startMcp(hub) {
  const { McpServer } = require(path.join(ROOT, 'src', 'main', 'agents', 'mcp.js'));
  const server = new McpServer({ hub, version: 'smoke', log: (...a) => say('mcp:', ...a) });
  const port = await server.listen({ host: '127.0.0.1', port: 0 }); return { port, close: () => server.close(), kind: 'src/main/agents/mcp.js' };
}
function instructions(name) {
  try {
    return require(path.join(ROOT, 'src', 'main', 'agents', 'context.js')).instructions({ agent, agentName: name });
  } catch {
    return 'You are working inside Rukoo Mail, the user\'s desktop email client. Rukoo gives you an MCP server called "rukoo". Keep answers short.';
  }
}
function remoteKey(variable, filename, what) {
  const file = path.join(os.homedir(), '.rukoo-dev', filename);
  const key = (process.env[variable] || (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')).trim();
  if (!key) throw new Error(`No ${what}: set ${variable} or create ${file}`); return key;
}
function makeAdapter(hub) {
  const log = (...args) => say('log:', ...args.map((a) => (a instanceof Error ? a.message : a))); const common = { enabled: true, model: '' };
  const settings = {
    clark: () => ({ ...common, name: 'Clark', url: process.env.RUKOO_CLARK_URL || 'http://100.91.52.84:8642', key: remoteKey('RUKOO_CLARK_KEY', 'clark.key', 'Clark key') }),
    openclaw: () => ({ ...common, url: process.env.RUKOO_OPENCLAW_URL || 'http://127.0.0.1:18789',
      key: remoteKey('RUKOO_OPENCLAW_TOKEN', 'openclaw.token', 'gateway token'), agent: process.env.RUKOO_OPENCLAW_AGENT || '' }),
    claude: () => ({ ...common, exe: '', configDir: process.env.CLAUDE_CONFIG_DIR || '', access: 'ask' }),
    codex: () => ({ ...common, exe: '', access: 'ask' }) };
  const adapters = { clark: ['hermes', 'HermesAdapter', 'Clark'], openclaw: ['openclaw', 'OpenClawAdapter', 'OpenClaw'],
    claude: ['claude', 'ClaudeAdapter', 'Claude'], codex: ['codex', 'CodexAdapter', 'Codex'] };
  const [file, type, name] = adapters[agent]; const Adapter = require(path.join(ROOT, 'src', 'main', 'agents', file))[type];
  const config = settings[agent]();
  return { adapter: new Adapter({ id: agent, config: () => config, hub, log, ...(agent !== 'openclaw' ? { paths: { workspace: WORKSPACE } } : {}) }), name };
}
// Runs one turn and prints its events. stopAfter: abort once that many text characters arrived.
async function runTurn({ adapter, hub, conversation, mcpPort, name }, input, { stopAfter = 0 } = {}) {
  const controller = new AbortController(); const stats = { text: '', events: {}, approvals: 0, tools: [] };
  let line = ''; const flush = () => { if (line) say(`  text  ${JSON.stringify(line)}`); line = ''; };
  const token = conversation.token || (conversation.token = hub.issueToken({ agent, conversationId: conversation.id }));
  const turn = {
    id: `t_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`, conversation, input, instructions: instructions(name),
    mcp: { url: `http://127.0.0.1:${mcpPort}/mcp`, token }, signal: controller.signal,
    emit(event) {
      stats.events[event.type] = (stats.events[event.type] || 0) + 1;
      if (event.type === 'text') {
        stats.text += event.delta; line += event.delta;
        if (line.includes('\n') || line.length > 100) flush();
        if (stopAfter && stats.text.length >= stopAfter && !controller.signal.aborted) {
          flush(); say('  -> stopping the turn (turn.signal.abort())');
          controller.abort();
        }
        return;
      }
      flush();
      if (event.type === 'thinking') return say(event.delta ? `  thinking ${JSON.stringify(short(event.delta, 120))}` : '  thinking (started)');
      if (event.type === 'tool-start') stats.tools.push(event.name);
      if (event.type === 'usage') return say(`  usage ${short(event, 200)}`);
      say(`  ${event.type}`, short({ ...event, type: undefined }, 220));
    },
    approve(request) {
      flush(); stats.approvals++;
      say('  approval', short(request, 400));
      const choice = request.choices.find((c) => c.kind === (ALLOW ? 'primary' : 'danger')).id; say(`  -> answering ${choice}`);
      const promise = new Promise((resolve) => setTimeout(() => resolve(choice), 300));
      promise.itemId = `i_smoke_${stats.approvals}`; return promise;
    },
    setProvider(patch) { Object.assign(conversation.provider, patch); say('  setProvider', short(patch)); }
  };
  say(`turn: ${JSON.stringify(short(input, 120))}`); const started = Date.now();
  const result = await adapter.runTurn(turn); flush();
  say(`result ${JSON.stringify(result)} in ${((Date.now() - started) / 1000).toFixed(1)} s; events ${JSON.stringify(stats.events)}`);
  return { result, ...stats };
}
async function cleanup({ adapter, conversation }) {
  const provider = conversation.provider;
  if (agent === 'clark' && provider.sessionId) {
    const res = await adapter.request('DELETE', `/api/sessions/${encodeURIComponent(provider.sessionId)}`).catch((err) => ({ status: err.message }));
    say(`cleanup: deleted Hermes session ${provider.sessionId}: HTTP ${res.status}`);
  }
  if (agent === 'claude' && provider.sessionId) {
    await adapter.dispose(); await sleep(1500);
    const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    const project = path.join(configDir, 'projects', WORKSPACE.replace(/[^A-Za-z0-9]/g, '-'));
    for (const entry of [`${provider.sessionId}.jsonl`, provider.sessionId]) {
      const file = path.join(project, entry); if (!fs.existsSync(file)) continue;
      fs.rmSync(file, { recursive: true, force: true }); say(`cleanup: removed ${file}`);
    }
    try { if (fs.existsSync(project) && fs.readdirSync(project).length === 0) fs.rmdirSync(project); } catch {}
  }
  if (agent === 'codex' && provider.threadId) {
    // thread/delete hangs while the thread is loaded in the process that ran it; a fresh app-server deletes it quickly.
    await adapter.dispose(); await sleep(1000);
    const server = await adapter.ensureServer(await adapter.exe(), { mcp: {} });
    const res = await server.request('thread/delete', { threadId: provider.threadId }, 60000).then(() => 'ok', (err) => err.message);
    say(`cleanup: thread/delete ${provider.threadId}: ${res}`);
  }
}
async function main() {
  const hub = new HubStandIn(); const mcp = await startMcp(hub);
  const { adapter, name } = makeAdapter(hub); say(`${agent}: MCP server (${mcp.kind}) on 127.0.0.1:${mcp.port}`);
  say(`status: ${JSON.stringify(await adapter.status())}`);
  const conversation = { id: `c_smoke_${Date.now().toString(36)}`, agent, title: 'Rukoo smoke test', provider: {}, items: [], notes: [], message: null };
  const ctx = { adapter, hub, conversation, mcpPort: mcp.port, name }; const turn = (input, options) => runTurn(ctx, input, options);
  const done = (t) => t.result.status === 'done'; const checks = [];
  const check = (label, ok, extra = '') => { checks.push({ label, ok }); say(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ' ' + extra : ''}`); };
  try {
    if (agent === 'clark' || agent === 'openclaw') {
      const t1 = await turn('This is a short test from Rukoo. Remember the word mango. Reply with just OK.');
      check('turn 1 streams and completes', done(t1) && t1.text.length > 0);
      if (agent === 'clark') check('turn 1 created a Hermes session', Boolean(conversation.provider.sessionId), conversation.provider.sessionId);
      else check('turn 1 keyed an OpenClaw session', Boolean(conversation.provider.sessionUser), `${conversation.provider.agent} ${conversation.provider.sessionUser}`);
      const t2 = await turn('Which word did I ask you to remember? Reply with just that word.');
      check('turn 2 remembers turn 1 (same session)', done(t2) && /mango/i.test(t2.text), JSON.stringify(t2.text.trim()));
      const t3 = await turn('Count from 1 to 300 in English words, one number per line. Do not use any tools.', { stopAfter: 40 });
      check('turn 3 stops when asked', t3.result.status === 'stopped');
    } else {
      const t1 = await turn('Call the rukoo get_context tool, then reply with the email subject in five words or fewer.');
      check('turn 1 completes', done(t1));
      check('turn 1 called rukoo get_context over MCP', hub.calls.some((c) => /get_context$/.test(c.name)));
      check('turn 1 answer names the subject', /thursday|proposal|call/i.test(t1.text), JSON.stringify(t1.text.trim()));
      if (agent === 'codex') check('Codex tool call carried the mapped thread id', hub.calls.some((c) => c.meta && hub.threads.get(c.meta.threadId) === conversation.id));
      if (ALL) {
        const t2 = await turn('Which subject did you just report? Repeat it exactly, nothing else.');
        check('turn 2 remembers turn 1', done(t2) && /thursday|proposal|call/i.test(t2.text), JSON.stringify(t2.text.trim()));
        const t3 = await turn('Use a shell command to create a file named rukoo-smoke.txt containing the word hi in the current folder. If you are not allowed, say so in one sentence.');
        check('turn 3 asked for approval through Rukoo', t3.approvals > 0 && t3.result.status !== 'error', `(${t3.approvals} card(s), ${ALLOW ? 'allowed' : 'denied'})`);
        const t4 = await turn('Write the numbers from 1 to 300 in English words, one per line. Do not use any tools.', { stopAfter: 40 });
        check('turn 4 stops when asked', t4.result.status === 'stopped');
        const t5 = await turn('Reply with just the word "back".'); check('turn 5 works after the stop', done(t5) && /back/i.test(t5.text));
      }
    }
  } finally {
    await cleanup(ctx).catch((err) => say('cleanup failed:', err.message));
    await adapter.dispose(); await mcp.close();
    try { fs.rmSync(path.join(WORKSPACE, 'rukoo-smoke.txt'), { force: true }); } catch {}
  }
  const failed = checks.filter((c) => !c.ok); say(failed.length ? `${failed.length} of ${checks.length} checks failed` : `all ${checks.length} checks passed`);
  process.exitCode = failed.length ? 1 : 0;
}
main().catch((err) => { console.error(err); process.exit(1); });
