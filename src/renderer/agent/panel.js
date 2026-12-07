import { t, getLocale } from '../i18n.js';
import { icons } from '../icons.js';
import { api, $, toast, listTime, person, hue, fileSize } from '../ui.js';
import { h } from '../dom.js';
import * as B from './bui.js';
import { shortcutList, shortcutByKey, actionsFor, commandsFor, skillCommands, MEETING_ACTIONS, meetingActionByKey } from './actions.js';
import { replyEnvelope } from '../composer.js';
import { expired } from './expired.js';
import { BLOCKED, readyAgents, startDraft, followDraft, keepDraft, pickDraft, sendTarget, overLimit } from './pick.js';

const AGENTS = ['clark', 'claude', 'codex', 'openclaw'];
const PRODUCTS = { clark: 'Hermes Agent', claude: 'Claude Code', codex: 'Codex', openclaw: 'OpenClaw' };
const STATES = ['starting', 'ready', 'offline', 'unconfigured', 'disabled', 'missing', 'unauthorized', 'removed', 'unknown'];
const CODES = new Set(['offline', 'unauthorized', 'not-configured', 'not-installed', 'disabled', 'removed', 'spawn-failed', 'busy', 'window', 'timeout', 'protocol', 'rate-limited', 'stopped', 'unknown']);
const RUKOO_TOOLS = {
  get_context: 'mail', read_message: 'mail', search_mail: 'search', write_draft: 'draft', get_draft: 'draft', show_plan: 'plan', show_sources: 'sources',
  propose_action: 'approval', mail_action: 'approval', read_attachment: 'file', read_chat_file: 'file', read_skill: 'file', list_events: 'calendar',
  find_free_time: 'calendar', create_event: 'calendar', get_booking_link: 'link', read_meeting_transcript: 'meeting', search_meetings: 'search',
  read_meeting_notes: 'meeting', get_meeting_frame: 'meeting', get_meeting_clip: 'meeting', get_meeting_media_link: 'meeting', name_meeting_speaker: 'meeting'
};
const CHOICES = new Set(['allow', 'deny', 'once', 'session', 'always', 'approve', 'decline', 'accept', 'acceptForSession', 'cancel']);
let choiceKeys = null;
function choiceKey(label) {
  if (!choiceKeys) {
    const en = (globalThis.RukooLocales && globalThis.RukooLocales.en) || {};
    choiceKeys = new Map();
    for (const id of CHOICES) { const entry = en[`agent.choices.${id}`]; if (typeof entry === 'string') choiceKeys.set(entry.toLowerCase(), `agent.choices.${id}`); }
  }
  return choiceKeys.get(String(label || '').trim().toLowerCase()) || null;
}
const APPROVAL_TITLES = new Set(['command', 'readFile', 'changeFiles', 'web', 'permissions']);
const APPROVAL_FIELDS = new Set(['command', 'folder', 'file', 'path', 'url', 'query', 'pattern', 'content', 'before', 'after', 'diff', 'reason']);
const DRAFT_MODES = { reply: 'reply', reply_all: 'replyAll', replyAll: 'replyAll', forward: 'forward', new: 'new' };
const sameMessageId = (a, b) => Boolean(a && b) && String(a).replace(/[<>\s]/g, '').toLowerCase() === String(b).replace(/[<>\s]/g, '').toLowerCase();
const hasKey = (key) => Boolean(globalThis.RukooLocales && globalThis.RukooLocales.en && globalThis.RukooLocales.en[key]);
const MAIL_RESULTS = new Set(['archive', 'trash', 'move', 'mark_read', 'mark_unread', 'star', 'unstar', 'undo']);
const elOf = (x) => (x instanceof Node ? x : x && x.el);
const UNSAFE_TAG = /<\/?unsafe_content(?:\s(?:"[^"]*"|[^">])*)?>/gi;
const untag = (v) => (typeof v === 'string' ? v.replace(UNSAFE_TAG, '') : v);
const rukooTool = (name) => String(name || '').replace(/^(mcp__rukoo__|mcp_rukoo_|rukoo[._:])/i, '');
const CARD_TOOLS = new Set(['write_draft', 'show_plan', 'show_sources', 'propose_action', 'mail_action', 'create_event']);
const cardToolDone = (item) => item.status === 'done' && CARD_TOOLS.has(rukooTool(item.name)) && (item.rukoo || rukooTool(item.name) !== item.name);
const fromOf = (m) => (m.from ? { name: m.from.name || '', address: m.from.address || '' } : null);
const errorDetail = (err) => ({ code: 'unknown', detail: String((err && err.message) || err) });
function toolKind(item) {
  const tool = rukooTool(item.name);
  if (RUKOO_TOOLS[tool]) return RUKOO_TOOLS[tool];
  const n = String(item.name || '').toLowerCase();
  if (/bash|shell|powershell|terminal|command|exec/.test(n) || /^ran a command/i.test(item.label || '')) return 'command';
  if (/web|fetch|browse|url/.test(n)) return 'web';
  if (/read|write|edit|file|glob|grep|patch/.test(n)) return 'file';
  if (/mail/.test(n)) return 'mail';
  return /search/.test(n) ? 'search' : 'tool';
}
const GENERIC_TOOLS = [
  [/^(bash|terminal|shell|powershell|command|commandexecution|exec(_command)?|run_command|local_shell)$/i, 'command'], [/^(execute_code|code_execution)$/i, 'code'],
  [/^(websearch|web_search|websearchtool|search_web|x_search)$/i, 'webSearch'], [/^(webfetch|web_fetch|web_extract|fetch_url)$/i, 'webPage'], [/^browser/i, 'browser'],
  [/^(read|read_file|view|cat|notebookread)$/i, 'readFile'], [/^(write|edit|multiedit|filechange|apply_patch|write_file|patch|notebookedit)$/i, 'changeFiles'],
  [/^(task|agent|delegate_task|subagent.*|collabagenttoolcall)$/i, 'subagent'], [/^(glob|grep|ls|search_files)$/i, 'findFiles'], [/^(todowrite|todo)$/i, 'todo'],
  [/^(toolsearch|tool_describe|tools_list)$/i, 'lookupTools'], [/^(memory|honcho_.+|mem0_.+)$/i, 'memory'], [/^(skill|skill_view|skills_list|skill_manage)$/i, 'skill'],
  [/^session_search$/i, 'pastChats'], [/^cronjob$/i, 'schedule'], [/^send_message$/i, 'sendMessage'], [/^(image_generate|imagegeneration)$/i, 'image'],
  [/^(vision_analyze|imageview)$/i, 'vision']
];
function mcpLabel(name) {
  const m = /^mcp__([^_].*?)__(.+)$/.exec(name) || /^mcp_([a-z0-9-]+)_(.+)$/i.exec(name);
  if (!m) return null;
  const server = m[1];
  let tool = m[2];
  if (tool.toLowerCase().startsWith(`${server.toLowerCase()}_`)) tool = tool.slice(server.length + 1);
  return `${server.replace(/_/g, ' ')}: ${tool.replace(/_/g, ' ')}`;
}
function toolProps(item, { email = true } = {}) {
  const tool = rukooTool(item.name);
  const name = String(item.name || '');
  const tense = item.status === 'running' ? 'running.' : '';
  const generic = GENERIC_TOOLS.find(([re]) => re.test(name));
  let label;
  if (RUKOO_TOOLS[tool] && (item.rukoo || tool !== item.name)) label = t(`agent.tools.${tense}${tool === 'get_context' && !email ? 'get_context_view' : tool}`);
  else if (generic) label = t(`agent.tools.${tense}generic.${generic[1]}`);
  else label = mcpLabel(name) || (item.label && item.label !== name ? item.label : name.replace(/_/g, ' ').trim()) || t(`agent.tools.${tense}unknown`);
  return { ...item, label, kind: toolKind(item) };
}
function describeError(err, name) {
  const source = err && err.code ? err : err && err.error && err.error.code ? err.error : null;
  let code = source ? source.code : null;
  let detail = source ? String(source.detail || '') : String((err && err.message) || err || '');
  const m = !code && detail.match(/^([a-z-]+)(?::\s*([\s\S]*))?$/);
  if (m && CODES.has(m[1])) [code, detail] = [m[1], m[2] || ''];
  if (!CODES.has(code)) return { code: null, text: detail || t('agent.errors.unknown', { name }), detail: '' };
  return { code, text: t(`agent.errors.${code}`, { name }), detail };
}
export function mountAgentPanel(ctx) {
  const { S } = ctx;
  const pane = $('.agentpane');
  const P = {
    config: null, status: null, unavailable: false,
    next: { agent: 'clark', hold: 'auto' }, checking: null, conv: null, emailId: null, emailKey: undefined, detached: false, related: null, keepFor: null,
    keepMeeting: null, skills: [], shortcuts: shortcutList(null), ownSkills: {}, loadingSkills: new Set(), attach: { files: [], emails: [] }, adding: [], picks: [],
    leftOut: null, draft: { model: null, effort: null }, models: {}, loadingModels: new Set(), sessions: [], watching: undefined
  };
  pane.innerHTML = `
    <header class="ap-head"> <span class="ap-mono" aria-hidden="true"></span> <div class="ap-who">
        <div class="ap-line"><span class="ap-agent"></span><span class="ap-dot" data-state="starting"></span></div> <div class="ap-title"></div> </div>
      <button class="icon-btn sm ap-bell" data-ap="history" aria-haspopup="menu">${icons.bell}<span class="ap-count" aria-hidden="true" hidden></span></button>
      <button class="icon-btn sm" data-ap="new">${icons.plus}</button> <button class="icon-btn sm" data-ap="close">${icons.close}</button> </header> <div class="ap-body">
      <div class="ap-scroll" tabindex="-1"><div class="ap-transcript" role="log"></div></div> <button class="ap-jump" data-ap="jump" hidden>${icons.down}</button>
      <div class="ap-drop" aria-hidden="true"><span class="ap-drop-label"></span></div> </div> <div class="ap-foot"></div>`;
  const head = { mono: $('.ap-mono', pane), agent: $('.ap-agent', pane), dot: $('.ap-dot', pane), title: $('.ap-title', pane) };
  const scroller = $('.ap-scroll', pane);
  const transcript = $('.ap-transcript', pane);
  transcript.addEventListener('copy', (e) => B.copySkills(e));
  const jump = $('[data-ap="jump"]', pane);
  const foot = $('.ap-foot', pane);
  const currentAgent = () => (P.conv ? P.conv.agent : P.next.agent);
  const customOf = (id) => (P.config && Array.isArray(P.config.custom) && P.config.custom.find((x) => x.id === id)) || null;
  const agentIds = () => [...AGENTS, ...((P.config && P.config.custom) || []).map((x) => x.id)];
  const knownNames = new Map();
  const productOf = (id) => (customOf(id) ? t(`settings.agents.preset.${customOf(id).preset || 'runs'}`) : PRODUCTS[id]);
  const agentName = (id) => {
    if (/^cx_[a-z0-9]{10}$/.test(String(id || ''))) return (customOf(id) || {}).name || knownNames.get(id) || t('settings.agents.removedAgent');
    return id === 'clark' ? (P.config && P.config.clark && P.config.clark.name) || 'Hermes' : id === 'claude' ? 'Claude' : id === 'codex' ? 'Codex' : id === 'openclaw' ? 'OpenClaw' : String(id || '');
  };
  const stateOf = (id) => {
    if (!P.unavailable && P.config && !agentIds().includes(id)) return 'removed';
    const s = P.unavailable ? 'unknown' : P.status && P.status[id] ? P.status[id].state : 'starting';
    return STATES.includes(s) ? s : 'unknown';
  };
  const dotOf = (state) => (state === 'ready' ? 'ready' : state === 'offline' || state === 'unauthorized' ? 'offline' : state === 'starting' ? 'starting' : 'unconfigured');
  const canSteer = (id) => !(P.status && P.status[id] && P.status[id].steer === false);
  const statusText = (id) => t(`agent.status.${stateOf(id)}`);
  const blockedState = (state) => P.unavailable || BLOCKED.has(state);
  const agentRows = () => {
    const id = currentAgent();
    const ids = agentIds();
    return [...ids, ...(ids.includes(id) ? [] : [id])].map((x) => ({ id: x, name: agentName(x), label: agentName(x), tag: productOf(x) || '', status: dotOf(stateOf(x)), checked: x === id }));
  };
  async function loadAgents() {
    try {
      const config = await api('agentConfig');
      P.config = config;
      P.shortcuts = shortcutList(config.shortcuts);
      P.unavailable = false;
      for (const x of config.custom || []) knownNames.set(x.id, x.name);
      followRule();
    } catch (err) { if (!P.config) P.unavailable = true; }
    redrawAgents();
    if (P.unavailable) return;
    if (ctx.agentOpen()) loadModels();
    try { P.status = await api('agentStatus'); } catch (_) {}
    followRule();
    redrawAgents();
  }
  const rule = () => (P.config && !P.unavailable ? { defaultAgent: P.config.defaultAgent, agents: agentIds(), status: P.status } : null);
  const freshChoice = () => ({ model: null, effort: null, permission: P.draft.permission || null });
  function setDraft(next) { if (next.agent !== P.next.agent) P.draft = freshChoice(); P.next = next; }
  const followRule = () => setDraft(followDraft(P.next, rule(), draftWritten()));
  function freshDraft() { setDraft(startDraft(rule(), P.next.agent)); noteWritten(); }
  const inputHolds = () => Boolean(chat && (chat.getValue().trim() || hasAttachments() || holding()));
  const draftWritten = () => !P.conv && inputHolds();
  function noteWritten() { if (P.next.hold === 'auto' && draftWritten()) P.next = keepDraft(P.next); }
  function redrawAgents() { renderHead(); refreshComposer(); if (!P.conv) renderEmpty(); }
  const agentMono = (id, size) => B.monogram({ label: [...agentName(id)][0] || '?', size, hue: hue(id) });
  function renderHead() {
    const id = currentAgent();
    const name = agentName(id);
    head.mono.replaceChildren(elOf(agentMono(id, 24)));
    head.agent.textContent = name;
    head.dot.dataset.state = dotOf(stateOf(id));
    head.dot.title = statusText(id);
    head.title.textContent = P.conv ? P.conv.title || t('agent.panel.newChat') : P.unavailable ? t('agent.status.unavailable') : statusText(id);
    head.title.title = head.title.textContent;
    ctx.agentPresence?.({ id, name });
    renderBusy();
  }
  function localizeChrome() {
    for (const [action, key] of [['new', 'agent.panel.new'], ['close', 'agent.panel.close'], ['jump', 'agent.panel.jump']]) {
      const b = $(`[data-ap="${action}"]`, pane);
      b.title = t(key);
      b.setAttribute('aria-label', t(key));
    }
    renderNews();
    transcript.setAttribute('aria-label', t('agent.panel.transcript'));
    $('.ap-drop-label', pane).textContent = t('agent.panel.dropHere');
  }
  let chat = null;
  const contextEmail = () => (P.conv ? P.conv.message : P.detached ? null : currentEmail());
  const contextMeeting = () => (P.conv ? P.conv.meeting || null : currentMeeting());
  const meetingCommands = () => (contextMeeting() ? MEETING_ACTIONS.map((a) => ({ name: a.key, label: a.label, description: a.description, icon: a.icon })) : []);
  const slashEmail = () => (contextEmail() && currentEmail() && currentEmail().id === contextEmail().id ? currentEmail() : contextEmail());
  const commands = () => [...meetingCommands(), ...commandsFor(slashEmail(), P.shortcuts), ...skillCommands(P.skills, P.shortcuts)];
  let skillsLoading = null, skillsAgain = false;
  function loadSkills() {
    if (skillsLoading) { skillsAgain = true; return skillsLoading; }
    skillsLoading = api('agentSkills') .then((list) => { P.skills = Array.isArray(list) ? list : []; if (chat) chat.setCommands(commands()); }) .catch(() => {})
      .finally(() => { skillsLoading = null; if (skillsAgain) { skillsAgain = false; loadSkills(); } });
    return skillsLoading;
  }
  const placeholder = () => {
    const name = agentName(currentAgent());
    if (contextMeeting()) return t('agent.panel.placeholderMeeting', { name });
    return contextEmail() ? t('agent.panel.placeholderEmail', { name }) : t('agent.panel.placeholder', { name });
  };
  const newerOpen = () => {
    const open = currentEmail();
    const conv = P.conv;
    if (!conv || !conv.message || !open || open.id === conv.message.id) return null;
    const entry = (conv.continued || []).find((e) => e.id === open.id || sameMessageId(e.messageId, open.messageId));
    return entry ? { m: open, pending: Boolean(entry.pending) } : null;
  };
  const contextState = () => {
    const meeting = contextMeeting();
    if (meeting) return { meeting };
    const m = contextEmail();
    if (m) return { m, fixed: Boolean(P.conv), newer: newerOpen() };
    const open = !P.conv && P.detached ? currentEmail() : null;
    return open ? { m: open, add: true } : null;
  };
  const contextKey = (s) =>
    s && s.meeting ? ['meeting', s.meeting.id, s.meeting.title || '', s.meeting.deleted === true].join('\n') : s ? [s.add ? 'add' : s.fixed ? 'fixed' : 'open', s.m.id, s.m.subject, person(s.m.from), s.newer ? `${s.newer.m.id}\n${s.newer.m.subject}\n${s.newer.pending}` : ''].join('\n') : '';
  const badge = (icon) => h('span', { class: 'bui-entity__badge', 'aria-hidden': 'true' }, B.icon(icon, 10, 2.2));
  const noSubject = (m) => m.subject || t('mailbox.message.noSubject');
  const contextChip = (s) => {
    if (!s) return null;
    if (s.meeting) return elOf(B.entityChip({ label: s.meeting.title || t('meeting.untitledNoTime'), sub: t(s.meeting.deleted ? 'agent.panel.meetingDeleted' : 'agent.panel.meetingChip'), monogram: badge('mic') }));
    const m = s.m;
    if (s.add) return elOf(B.addChip({ label: t('agent.panel.addContext'), title: noSubject(m), onClick: () => attach() }));
    const from = person(m.from);
    const own = elOf(B.entityChip({ label: noSubject(m), sub: from, monogram: { label: from || '?', hue: hue((m.from && m.from.address) || from) }, onRemove: s.fixed ? null : () => detach(), removeLabel: t('agent.panel.removeContext') }));
    if (!s.newer) return own;
    const newer = elOf(B.entityChip({ label: noSubject(s.newer.m), sub: t('agent.panel.newerMessage'), monogram: badge('mail') }));
    const name = agentName(P.conv.agent);
    const note = newer.querySelector('.bui-entity__sub');
    if (note) note.title = s.newer.pending ? t('agent.panel.newerPending', { name }) : t('agent.panel.newerSent', { name });
    const both = document.createDocumentFragment();
    both.append(own, newer);
    return both;
  };
  let shownContext = null;
  function showContext() {
    const s = contextState();
    if (contextKey(s) === shownContext) return;
    shownContext = contextKey(s);
    chat.setContext(contextChip(s));
  }
  function buildComposer() {
    const value = chat ? chat.getValue() : '';
    if (chat) chat.el.remove();
    const context = contextState();
    shownContext = contextKey(context);
    const labels = {
      send: t('agent.panel.send'), stop: t('agent.panel.stop'), agent: t('agent.panel.pickAgent'), removeContext: t('agent.panel.removeContext'),
      noMatches: t('agent.panel.noMatches'), skillsLoading: t('agent.panel.skillsLoading'), noSkills: t('agent.panel.noSkills'),
      skill: (name) => t('agent.panel.skillChip', { name }), attach: t('agent.panel.attach'), steer: t('agent.panel.steer'), queue: t('agent.panel.queue'),
      steerHint: (name) => t('agent.panel.steerHint', { name }), queueHint: (name) => t('agent.panel.queueHint', { name }),
      cantSteer: (name) => t('agent.panel.cantSteer', { name }), sendOptions: t('agent.panel.sendOptions')
    };
    chat = B.chatComposer({ placeholder: placeholder(), labels, agents: agentRows(), agentId: currentAgent(), commands: commands(), context: contextChip(context) }, {
      onSend: (text, mode) => submit(text, mode), onStop: () => P.conv && api('agentStop', P.conv.id).catch((err) => showError(err)),
      onAgent: (id) => pickAgent(id), onPick: (kind, id) => pickChoice(kind, id), onCommand: (name) => runAction(name), onSlash: () => loadSkills(),
      onDollar: () => loadOwnSkills(currentAgent(), true), onRemoveContext: () => detach(), onAttach: () => pickFiles(), onFiles: (list) => addFiles(list),
      onChange: () => noteWritten()
    });
    foot.append(chat.el);
    if (value) chat.setValue(value);
    showAttachments();
    showOwnSkills();
  }
  const FILE_MAX = 10 * 1024 * 1024, MAX_FILES = 10, MAX_EMAILS = 10;
  const FILE_ICONS = { pdf: 'file-text', text: 'file-text', image: 'image', file: 'file' };
  const fileChip = (f, onRemove) => elOf(B.attachmentChip({ label: f.name, sub: fileSize(f.size), icon: FILE_ICONS[f.kind] || 'file', onRemove, removeLabel: t('agent.panel.removeAttachment', { name: f.name }) }));
  const emailChip = (m, onRemove) => elOf(B.attachmentChip({ label: noSubject(m), sub: person(m.from), icon: 'mail', onRemove, removeLabel: t('agent.panel.removeAttachment', { name: noSubject(m) }) }));
  const pendingChip = (f) => elOf(B.attachmentChip({ label: f.name, sub: fileSize(f.size), icon: 'file', pending: true, busy: t('agent.files.adding', { name: f.name }) }));
  const sentChips = (x) => [...(x.files || []).map((f) => fileChip(f, null)), ...(x.emails || []).map((m) => emailChip(m, null))];
  const staged = (r) => ({ id: r.id, name: r.name, size: r.size, kind: r.kind });
  const dropFile = (id) => api('agentDropFile', id).catch(() => {});
  const fileRoom = () => MAX_FILES - P.attach.files.length - P.adding.length;
  const hasEmail = (list, m) => list.some((x) => sameEmail(x, m));
  function showAttachments() {
    if (!chat) return;
    const { files, emails } = P.attach;
    chat.setAttachments([...files.map((f) => fileChip(f, () => removeFile(f.id))), ...P.adding.map(pendingChip), ...emails.map((m) => emailChip(m, () => removeEmail(m.id)))]);
    refreshHolding();
  }
  const holding = () => P.adding.length > 0 || P.picks.length > 0;
  function refreshHolding() { if (chat) chat.setHolding(holding(), t('agent.panel.waitFiles')); noteWritten(); }
  function removeFile(id) { P.attach.files = P.attach.files.filter((f) => f.id !== id); dropFile(id); showAttachments(); }
  function removeEmail(id) { P.attach.emails = P.attach.emails.filter((m) => m.id !== id); showAttachments(); }
  function refusals(list) { const lines = list.filter(Boolean); if (lines.length) toast(lines.join(' '), 6000); }
  const tooMany = () => toast(t('agent.files.tooMany', { count: MAX_FILES }), 6000);
  const tooManyEmails = () => toast(t('agent.files.tooManyEmails', { count: MAX_EMAILS }), 6000);
  const REFUSALS = { blocked: 'agent.files.blocked', 'too-big': 'agent.files.tooBig', full: 'agent.files.full', folder: 'agent.files.folder' };
  function sortFiles(results, place) {
    const notes = [];
    let full = false;
    for (const r of (Array.isArray(results) ? results : []).filter(Boolean)) {
      if (r.error === 'too-many') full = true;
      else if (r.error) notes.push(t(REFUSALS[r.error] || 'agent.files.unreadable', { name: r.name })); else if (place(staged(r)) === false) full = true;
    }
    if (full) notes.push(t('agent.files.tooMany', { count: MAX_FILES }));
    return notes;
  }
  function takeFiles(results, { line = false } = {}) {
    const notes = sortFiles(results, (f) => {
      if (P.attach.files.length < MAX_FILES) return void P.attach.files.push(f);
      if (line) leaveBack({ files: [f], emails: [] }); else dropFile(f.id);
      return false;
    });
    showAttachments();
    refusals(notes);
  }
  async function pickFiles() {
    const pick = {};
    P.picks.push(pick);
    refreshHolding();
    let results = null;
    try { results = await api('agentPickFiles', Math.max(0, fileRoom())); } catch (err) { showError(err); }
    const here = P.picks.includes(pick);
    const left = Boolean(P.leftOut && P.leftOut.picks.includes(pick));
    P.picks = P.picks.filter((x) => x !== pick);
    if (P.leftOut) P.leftOut.picks = P.leftOut.picks.filter((x) => x !== pick);
    if (results && here) takeFiles(results, { line: Boolean(pick.putBack) }); else if (results) landElsewhere(results, left); else showLeftOut();
    refreshHolding();
    chat.focus();
  }
  function landElsewhere(results, left) { refusals(sortFiles(results, (f) => void (left && P.leftOut ? P.leftOut.files.push(f) : dropFile(f.id)))); showLeftOut(); }
  async function addFiles(list) {
    const results = [];
    const going = [];
    let room = fileRoom();
    for (const { file, folder } of list) {
      const error = folder ? 'folder' : file.size > FILE_MAX ? 'too-big' : room <= 0 ? 'too-many' : null;
      if (error) results.push({ name: file.name, error });
      else { room--; going.push({ file, pending: { name: file.name, size: file.size }, at: results.push(null) - 1 }); }
    }
    P.adding.push(...going.map((g) => g.pending));
    showAttachments();
    for (const g of going) {
      try {
        results[g.at] = await api('agentAddFile', { name: g.file.name, data: new Uint8Array(await g.file.arrayBuffer()) });
      } catch (_) { results[g.at] = { name: g.file.name, error: 'unreadable' }; }
    }
    const lost = [];
    for (const g of going) {
      const r = results[g.at];
      if (P.adding.includes(g.pending) || !r || r.error) continue;
      results[g.at] = null;
      if (P.leftOut && P.leftOut.adding.includes(g.pending)) P.leftOut.files.push(staged(r)); else lost.push(r.id);
    }
    for (const id of lost) dropFile(id);
    const ours = (p) => going.some((g) => g.pending === p);
    if (P.leftOut) P.leftOut.adding = P.leftOut.adding.filter((p) => !ours(p));
    P.adding = P.adding.filter((p) => !ours(p));
    takeFiles(results);
    showLeftOut();
  }
  function leaveOut() {
    const { files, emails } = P.attach;
    if (!files.length && !emails.length && !P.adding.length && !P.picks.length) return;
    letGoLeftOut();
    Object.assign(P, { leftOut: { files, emails, adding: P.adding, picks: P.picks }, attach: { files: [], emails: [] }, adding: [], picks: [] });
    showAttachments();
    showLeftOut();
  }
  function leaveBack({ files, emails }) {
    if (!files.length && !emails.length) return;
    const left = P.leftOut || { files: [], emails: [], adding: [], picks: [] };
    left.files = [...files, ...left.files];
    left.emails = [...emails, ...left.emails.filter((m) => !hasEmail(emails, m))];
    P.leftOut = left;
    showLeftOut();
  }
  function letGoLeftOut() {
    const left = P.leftOut;
    if (!left) return;
    P.leftOut = null;
    for (const f of left.files) dropFile(f.id);
    showLeftOut();
  }
  function putBack() {
    const left = P.leftOut;
    if (!left) return;
    const room = Math.max(0, fileRoom());
    const files = left.files.slice(0, room);
    const emails = [];
    const restEmails = [];
    for (const m of left.emails) {
      if (inChat(m) || hasEmail(P.attach.emails, m) || hasEmail(emails, m)) continue;
      if (emails.length + P.attach.emails.length < MAX_EMAILS) emails.push(m); else restEmails.push(m);
    }
    P.attach = { files: [...files, ...P.attach.files], emails: [...emails, ...P.attach.emails] };
    let free = room - files.length;
    const adding = left.adding.slice(0, Math.max(0, free));
    free -= adding.length;
    const picks = free > 0 ? left.picks : [];
    for (const pick of picks) pick.putBack = true;
    P.adding = [...adding, ...P.adding];
    P.picks = [...picks, ...P.picks];
    const rest = { files: left.files.slice(room), emails: restEmails, adding: left.adding.slice(adding.length), picks: free > 0 ? [] : left.picks };
    P.leftOut = rest.files.length || rest.emails.length || rest.adding.length || rest.picks.length ? rest : null;
    if (rest.files.length || rest.adding.length) tooMany(); else if (rest.emails.length) tooManyEmails();
    showAttachments();
    showLeftOut();
    chat.focus();
  }
  let leftOutEl = null, leftOutLine = null, shownLeftOut = '';
  function dropLeftOutLine() { leftOutEl?.remove(); leftOutEl = null; leftOutLine = null; }
  function showLeftOut() {
    const left = P.leftOut;
    const files = left ? left.files.length + left.adding.length : 0;
    const emails = left ? left.emails.length : 0;
    if (!files && !emails) { if (left && !left.picks.length) P.leftOut = null; dropLeftOutLine(); shownLeftOut = ''; return; }
    const text = files && emails ? t('agent.panel.leftOutBoth', { count: files + emails }) : files ? t('agent.panel.leftOutFiles', { count: files }) : t('agent.panel.leftOutEmails', { count: emails });
    if (leftOutEl && foot.contains(leftOutEl) && text === shownLeftOut) return;
    shownLeftOut = text;
    const item = { text, tone: 'info', icon: 'clip', undo: true };
    if (leftOutLine && leftOutEl && foot.contains(leftOutEl)) return leftOutLine.update(item);
    leftOutEl?.remove();
    leftOutLine = B.noticeLine(item, { labels: { undo: t('agent.panel.putBack') }, onUndo: () => putBack() });
    leftOutEl = h('div', { class: 'ap-leftout', role: 'status' }, elOf(leftOutLine));
    foot.prepend(leftOutEl);
  }
  const sameEmail = (a, b) => a.id === b.id || sameMessageId(a.messageId, b.messageId);
  const inChat = (m) => Boolean(contextEmail() && sameEmail(contextEmail(), m)) || Boolean(P.conv && (P.conv.continued || []).some((e) => sameEmail(e, m)));
  function addEmails(ids) {
    let full = false;
    let added = 0;
    let had = 0;
    for (const id of Array.isArray(ids) ? ids : []) {
      const m = ctx.messageById(id);
      if (!m) continue;
      if (inChat(m) || hasEmail(P.attach.emails, m)) had++;
      else if (P.attach.emails.length >= MAX_EMAILS) full = true;
      else { P.attach.emails.push({ id: m.id, messageId: m.messageId || null, subject: m.subject || '', from: fromOf(m) }); added++; }
    }
    showAttachments();
    if (full) tooManyEmails();
    return { added, had };
  }
  const hasAttachments = () => P.attach.files.length > 0 || P.attach.emails.length > 0;
  function setupNote(id, state) {
    const name = agentName(id);
    const note = h('span', { class: 'ap-setup' }, h('span', { text: P.unavailable ? t('agent.status.unavailable') : t(`agent.setup.${state}`, { name }) }));
    if (!P.unavailable && state !== 'removed') note.append(h('button', { type: 'button', class: 'link-btn', dataset: { ap: 'setup' }, text: t('agent.panel.setUp', { name }), title: t('agent.panel.setUp', { name }) }));
    return note;
  }
  function refreshComposer() {
    if (!chat) return;
    const id = currentAgent();
    chat.setAgents(agentRows(), id);
    showContext();
    chat.setCommands(commands());
    showOwnSkills();
    chat.setRunning(Boolean(P.conv && P.conv.status === 'running'));
    chat.setSteer(canSteer(id));
    chat.setPlaceholder(placeholder());
    const state = stateOf(id);
    const blocked = blockedState(state);
    chat.setDisabled(blocked, blocked ? setupNote(id, state) : null, !P.unavailable && state === 'removed');
    refreshPickers();
    showQueue();
  }
  const choiceOf = () => { const c = P.conv || P.draft; return { model: c.model || null, effort: c.effort || null, permission: c.permission || null }; };
  const effortName = (e) => (hasKey(`agent.effort.${e}`) ? t(`agent.effort.${e}`) : String(e));
  const METER = { minimal: 0, low: 0.15, medium: 0.35, high: 0.55, xhigh: 0.75, max: 0.9, ultra: 1 };
  const modelEntry = (list, id) => (list && id ? list.models.find((m) => m.id === id) || null : null);
  const modelName = (list, id) => (modelEntry(list, id) ? modelEntry(list, id).label : String(id).split('::').pop());
  const shortModel = (name) => String(name).split('/').pop().replace(/-(?:20\d{6}|latest)$/i, '') || String(name);
  const effortsOf = (list, model) => (!list ? [] : !model ? list.efforts || [] : modelEntry(list, model) ? modelEntry(list, model).efforts : list.custom || []);
  async function loadOwnSkills(id = currentAgent(), refresh = false) {
    if (P.unavailable || !agentIds().includes(id) || P.loadingSkills.has(id)) return;
    P.loadingSkills.add(id);
    if (id === currentAgent()) showOwnSkills();
    try {
      P.ownSkills[id] = await api('agentOwnSkills', id, { refresh });
    } catch (err) { P.ownSkills[id] ||= { skills: [], error: errorDetail(err) }; } finally { P.loadingSkills.delete(id); }
    if (id === currentAgent()) showOwnSkills();
  }
  function showOwnSkills() {
    if (!chat) return;
    const id = currentAgent();
    const name = agentName(id);
    const entry = P.ownSkills[id] || null;
    if (!entry && !P.unavailable && !P.loadingSkills.has(id)) loadOwnSkills(id);
    const items = entry && Array.isArray(entry.skills) ? entry.skills : [];
    const failed = entry && entry.error && !items.length ? describeError(entry.error, name) : null;
    const error = failed ? (failed.code ? failed.text : t('agent.panel.skillsFailed', { name })) : '';
    chat.setSkills({ items, loading: (!entry && !P.unavailable) || (P.loadingSkills.has(id) && !items.length), error, heading: t('agent.panel.skillsOf', { name }) });
    redrawSkillText();
  }
  const convSkills = () => { const entry = P.conv ? P.ownSkills[P.conv.agent] : null; return entry && Array.isArray(entry.skills) ? entry.skills : null; };
  const chatSkills = (item) => (item.action !== 'skill' && convSkills()) || [];
  let shownSkillText = '';
  function redrawSkillText() {
    const skills = convSkills();
    const key = `${P.conv ? P.conv.id : ''} ${skills ? skills.map((k) => k.name).join() : ''}`;
    if (key === shownSkillText) return;
    shownSkillText = key;
    for (const view of views.values()) view.skills?.();
  }
  async function loadModels(id = currentAgent(), refresh = false) {
    if (P.unavailable || !agentIds().includes(id)) return;
    P.loadingModels.add(id);
    try {
      P.models[id] = await api('agentModels', id, { refresh });
    } catch (err) { P.models[id] ||= { models: [], efforts: [], custom: [], defaultModel: '', error: errorDetail(err) }; } finally { P.loadingModels.delete(id); }
    if (id === currentAgent()) refreshPickers();
  }
  function modelItems() {
    const list = P.models[currentAgent()] || null;
    const { model } = choiceOf();
    const fallback = list && (list.defaultModel || (list.models.find((m) => m.isDefault) || {}).id);
    const items = [{ heading: t('agent.model.title') }, { id: '', label: t('agent.model.default'), tag: fallback ? modelName(list, fallback) : '', checked: !model }];
    const rows = list ? [...list.models] : [];
    if (model && !rows.some((m) => m.id === model)) rows.push({ id: model, label: modelName(list, model) });
    let group = null;
    for (const m of rows) {
      const name = m.route ? t('agent.model.routes') : m.group || '';
      if (name !== group) items.push(name ? { heading: name } : { separator: true });
      group = name;
      items.push({ id: m.id, label: m.label, tag: m.tag || '', title: m.id, checked: m.id === model });
    }
    if (!list && P.loadingModels.has(currentAgent())) items.push({ id: '', label: t('agent.model.loading'), disabled: true });
    else if (list && list.error) items.push({ separator: true }, { id: '', label: t('agent.model.failed'), title: list.error.detail || '', disabled: true });
    return items;
  }
  function effortItems() {
    const list = P.models[currentAgent()] || null;
    const { model, effort } = choiceOf();
    const levels = [...effortsOf(list, model)];
    if (effort && !levels.includes(effort)) levels.push(effort);
    const own = modelEntry(list, model || (list && list.defaultModel));
    const items = [{ heading: t('agent.effort.title') }, { id: '', label: t('agent.effort.default'), tag: own && own.defaultEffort ? effortName(own.defaultEffort) : '', checked: !effort }];
    if (levels.length) items.push({ separator: true });
    for (const e of levels) items.push({ id: e, label: effortName(e), checked: e === effort });
    return items;
  }
  const PERMISSIONS = ['ask', 'auto', 'full'];
  const PERMISSION_ICONS = { ask: 'shield', auto: 'shield-half', full: 'shield-off' };
  const defaultPermission = () => (P.config && PERMISSIONS.includes(P.config.permission) ? P.config.permission : 'ask');
  const BOUND_AGENTS = new Set(['claude', 'codex']);
  const capped = (level) => !BOUND_AGENTS.has(currentAgent()) && PERMISSIONS.indexOf(level) > PERMISSIONS.indexOf(defaultPermission());
  const ownPermission = () => (choiceOf().permission && !capped(choiceOf().permission) ? choiceOf().permission : null);
  const permissionOf = () => ownPermission() || defaultPermission();
  const permissionName = (level) => t(`agent.permission.${level}`);
  const permissionItems = () => [
    { heading: t('agent.permission.title') },
    { id: '', label: t('agent.permission.default'), tag: permissionName(defaultPermission()), checked: !ownPermission() },
    { separator: true },
    ...PERMISSIONS.map((level) => {
      const off = capped(level);
      const sub = off ? t('agent.permission.onlyInSettings', { name: agentName(currentAgent()) }) : t(`agent.permission.${level}Hint`);
      return { id: level, label: permissionName(level), sub, icon: PERMISSION_ICONS[level], checked: level === ownPermission(), disabled: off };
    })
  ];
  function refreshPickers() {
    if (!chat) return;
    const id = currentAgent();
    const blocked = P.unavailable || BLOCKED.has(stateOf(id));
    const list = P.models[id] || null;
    if (!list && !blocked && !P.loadingModels.has(id) && ctx.agentOpen()) loadModels(id);
    const { model, effort } = choiceOf();
    const shown = model || (list && list.defaultModel) || '';
    const fullText = shown ? modelName(list, shown) : t('agent.model.defaultButton');
    chat.setPicker('model', { text: shown ? shortModel(fullText) : fullText, label: t('agent.model.button', { model: fullText }), items: modelItems, hidden: blocked });
    const effortLabel = t('agent.effort.button', { effort: effort ? effortName(effort) : t('agent.effort.default') });
    chat.setPicker('effort', { text: effort ? effortName(effort) : '', label: effortLabel, items: effortItems, hidden: blocked || (!effort && !effortsOf(list, model).length), meter: effort && effort in METER ? METER[effort] : null });
    const level = permissionOf();
    const text = level === 'full' ? t('agent.permission.fullShort') : permissionName(level);
    chat.setPicker('permission', { text, label: t('agent.permission.button', { level: permissionName(level) }), items: permissionItems, hidden: blocked, icon: PERMISSION_ICONS[level], tone: level === 'full' ? 'warn' : '' });
  }
  function pickChoice(kind, value) {
    const list = P.models[currentAgent()] || null;
    const next = { ...choiceOf(), [kind]: value || null };
    if (kind === 'model' && next.effort && list && !list.error && !effortsOf(list, next.model).includes(next.effort)) next.effort = null;
    if (!P.conv) { P.draft = next; return refreshPickers(); }
    const conv = P.conv;
    const same = (c) => c && P.conv && P.conv.id === c.id;
    Object.assign(conv, next);
    refreshPickers();
    api('agentSetChoice', conv.id, kind === 'permission' ? { permission: next.permission } : next)
      .then((saved) => { if (!saved || !same(conv)) return; Object.assign(P.conv, saved); refreshPickers(); })
      .catch((err) => {
        showError(err);
        api('agentGet', conv.id) .then((c) => {
            if (!same(c)) return;
            Object.assign(P.conv, { model: c.model || null, effort: c.effort || null, permission: c.permission || null });
            refreshPickers();
          })
          .catch(() => {});
      });
  }
  function currentEmail() {
    if ((ctx.meetingMode && ctx.meetingMode()) || (ctx.calendarMode && ctx.calendarMode()) || (ctx.chatMode && ctx.chatMode())) return null;
    const m = S.message;
    return m && m.id && m.id === S.selectedId && !m.error && m.role !== 'drafts' ? m : null;
  }
  const emailKey = (m) => (m ? `${m.id}|${m.html === null || m.html === undefined ? '' : 'full'}` : '');
  const viewKey = (m) => (ctx.chatMode?.() ? 'chat:' : emailKey(m));
  const messageRef = (m) => ({ id: m.id, messageId: m.messageId || null, accountId: m.accountId || null, subject: m.subject || '', from: fromOf(m), date: m.date || null, unsubscribe: Boolean(m.unsubscribe) });
  let turn = 0, lookups = 0, started = 0; // turn: race guard for what the panel shows. lookups: automatic chat searches. started: chats the user started here.
  let looking = Promise.resolve();
  const currentMeeting = () => (ctx.currentMeeting ? ctx.currentMeeting() : null);
  function lookupMatchesView(look) {
    if (look !== lookups) return false;
    const key = ctx.meetingMode?.() ? `meeting:${currentMeeting()?.id || ''}` : viewKey(currentEmail());
    if (key === P.emailKey) return true;
    P.emailKey = undefined;
    return false;
  }
  function sync() {
    const before = P.emailKey;
    const run = ctx.meetingMode && ctx.meetingMode() ? syncMeeting() : syncEmail();
    if (P.emailKey !== before) looking = run.catch(() => {});
    return run;
  }
  const findQuery = (m) => ({ id: m.id, messageId: m.messageId || null, accountId: m.accountId || null });
  function lookedEmpty() { if (inputHolds()) setDraft({ agent: currentAgent(), hold: 'kept' }); showEmpty(); }
  async function syncEmail() {
    if (!ctx.agentOpen()) return;
    const m = currentEmail();
    const key = viewKey(m);
    if (key === P.emailKey) return;
    const look = ++lookups;
    const otherEmail = (m ? m.id : null) !== P.emailId;
    P.emailKey = key;
    P.emailId = m ? m.id : null;
    if (P.keepFor && S.selectedId !== P.keepFor) P.keepFor = null;
    if (otherEmail) Object.assign(P, { detached: false, related: null, draft: { model: null, effort: null } });
    if (!m || P.keepFor || (P.detached && !otherEmail)) { if (!P.conv) renderEmpty(); return refreshComposer(); }
    const mine = ++turn;
    const current = () => lookupMatchesView(look);
    const began = started;
    let related = null;
    const found = await api('agentFindFor', findQuery(m)).catch(() => null);
    if (mine !== turn || !current()) return;
    if (!(found && found.id)) related = await api('agentRelatedFor', { ...findQuery(m), inReplyTo: m.inReplyTo || null, references: m.references || [], date: m.date || null }).catch(() => null);
    if (mine !== turn || !current()) return;
    if (started !== began && (!P.conv || (P.conv.message && P.conv.message.id === m.id))) return refreshComposer();
    if (found && found.id) return P.conv && P.conv.id === found.id ? refreshComposer() : openConversation(found.id, current);
    P.related = related && related.id ? { ...related, for: m.id } : null;
    if (P.conv && !otherEmail && P.conv.message && P.conv.message.id === m.id) return refreshComposer();
    lookedEmpty();
  }
  async function syncMeeting() {
    if (!ctx.agentOpen()) return;
    const m = currentMeeting();
    const key = m ? `meeting:${m.id}` : 'meeting:';
    if (key === P.emailKey) return refreshComposer();
    const look = ++lookups;
    Object.assign(P, { emailKey: key, emailId: null, keepFor: null, detached: false, related: null, draft: { model: null, effort: null } });
    if (!m) { if (!P.conv) renderEmpty(); return refreshComposer(); }
    const kept = P.keepMeeting === m.id && P.conv && P.conv.meeting && P.conv.meeting.id === m.id;
    P.keepMeeting = null;
    if (kept) return refreshComposer();
    const mine = ++turn;
    const current = () => lookupMatchesView(look);
    const began = started;
    const found = await api('agentFindForMeeting', m.id).catch(() => null);
    if (mine !== turn || !current()) return;
    if (started !== began && (!P.conv || (P.conv.meeting && P.conv.meeting.id === m.id))) return refreshComposer();
    if (found && found.id) return P.conv && P.conv.id === found.id ? refreshComposer() : openConversation(found.id, current);
    if (P.conv && P.conv.meeting && P.conv.meeting.id === m.id) return refreshComposer();
    lookedEmpty();
  }
  async function openConversation(id, currentContext = null) {
    const mine = ++turn;
    const current = () => mine === turn && (!currentContext || currentContext());
    let conv = null;
    try { conv = await api('agentGet', id); } catch (err) { if (current()) showError(err); return; }
    if (current() && conv) showConversation(conv);
  }
  function showConversation(conv) {
    P.conv = { ...conv, items: (conv.items || []).map((i) => ({ ...i })) };
    renderHead();
    renderTranscript();
    refreshComposer();
    watch();
  }
  function showEmpty() {
    turn++;
    P.conv = null;
    renderHead();
    renderEmpty();
    refreshComposer();
    watch();
  }
  function detach() { if (P.conv) return; P.detached = true; showEmpty(); chat.focus(); }
  function attach() { P.detached = false; showEmpty(); chat.focus(); }
  let continuing = false;
  async function continueChat(offer) {
    const m = currentEmail();
    if (!m || continuing) return;
    continuing = true;
    const mine = ++turn;
    let conv = null;
    try { conv = await api('agentContinue', offer.id, messageRef(m)); } catch (err) { showError(err); } finally { continuing = false; }
    if (mine !== turn || !conv) return;
    Object.assign(P, { related: null, detached: false, draft: { model: null, effort: null } });
    showConversation(conv);
    chat.focus();
  }
  function pickAgent(id) {
    if (!agentIds().includes(id) || (P.conv && P.conv.agent === id)) return;
    const next = pickDraft(P.next, id, P.conv ? P.conv.agent : null);
    if (id !== currentAgent()) P.draft = freshChoice();
    setDraft(next);
    if (P.conv && P.conv.agent !== id) return showEmpty();
    renderHead();
    if (!P.conv) renderEmpty();
    refreshComposer();
  }
  async function ensureConversation(sent) {
    if (sent.conv) return sent.conv;
    started++;
    const conv = await api('agentCreate', { agent: sent.agent, ...sent.create });
    P.draft = { model: null, effort: null };
    showConversation(conv);
    freshDraft();
    return conv.id;
  }
  function capture() {
    const target = sendTarget({ shown: chat ? chat.shownAgent() : null, conv: P.conv, draft: P.next });
    if (!target || target.conv) return target;
    const meeting = contextMeeting();
    const m = meeting ? null : contextEmail();
    const ref = meeting ? { id: meeting.id, title: meeting.title || '', eventId: meeting.eventId || null } : null;
    target.create = { message: m ? messageRef(m) : null, meeting: ref, model: P.draft.model, effort: P.draft.effort, permission: ownPermission() };
    return target;
  }
  let sending = false;
  let newChats = 0;
  const missingOf = (why) => {
    const m = /^(file|email)-missing: (\[[\s\S]*\])$/.exec(why);
    if (!m) return null;
    try { const ids = JSON.parse(m[2]); return Array.isArray(ids) ? { kind: m[1], ids: ids.map(String) } : null; } catch (_) { return null; }
  };
  function send(text, action = null, skill = null, mode = null) {
    const body = String(text || '').trim();
    if (sending || holding() || (!body && !action && !skill && !hasAttachments())) return false;
    const over = action || skill ? 0 : overLimit(body);
    if (over) { toast(t('agent.panel.tooLong', { count: over, shown: over.toLocaleString(getLocale()) }), 6000); return false; }
    const sent = capture();
    if (!sent) { redrawAgents(); return false; }
    sending = true;
    clearTurnError();
    if (!sent.conv) setDraft(keepDraft(P.next));
    const attached = P.attach;
    P.attach = { files: [], emails: [] };
    showAttachments();
    const busy = Boolean(P.conv && P.conv.status === 'running');
    const context = { leftOut: P.leftOut, newChats };
    deliver(sent, { body, action, skill, attached, context, mode: busy ? (action || skill ? 'queue' : mode || 'steer') : null }).finally(() => (sending = false));
    return true;
  }
  async function deliver(sent, { body, action, skill, attached, context = {}, mode = null }) {
    const restore = () => {
      if (context.newChats !== undefined && context.newChats !== newChats) return leaveBack(attached);
      P.attach = { files: [...attached.files, ...P.attach.files], emails: [...attached.emails, ...P.attach.emails] };
      showAttachments();
    };
    const giveBack = () => {
      if (action || skill || !chat || !body) return;
      if (chat.getValue().trim()) chat.prepend(`${body}\n\n`); else chat.setValue(body);
    };
    try {
      const id = await ensureConversation(sent);
      const message = action ? { text: action.prompt, action: action.action, display: action.label } : skill ? { skill } : { text: body };
      await api('agentSend', id, { ...message, files: attached.files.map((f) => f.id), emails: attached.emails.map((m) => m.id), ...(mode ? { mode } : {}) });
      if (context.leftOut && P.leftOut === context.leftOut) letGoLeftOut();
      follow(true);
    } catch (err) {
      const why = String((err && err.message) || '');
      const gone = missingOf(why);
      if (gone && gone.kind === 'file') {
        attached.files = attached.files.filter((f) => !gone.ids.includes(f.id));
        toast(t('agent.files.gone', { count: gone.ids.length }), 6000);
      } else if (gone) { attached.emails = attached.emails.filter((m) => !gone.ids.includes(m.id)); toast(t('agent.files.emailGone'), 6000); }
      restore();
      if (gone) return giveBack();
      if (skill && /skill-missing/.test(why)) { toast(t('agent.panel.skillMissing', { name: skill }), 6000); loadSkills(); return; }
      giveBack();
      showError(err, sent.agent);
      noteWritten();
      if (/^removed\b/.test(why)) loadAgents();
    }
  }
  function runAction(name) {
    if (holding()) { toast(t('agent.panel.waitFiles')); return false; }
    const meetingAction = contextMeeting() ? meetingActionByKey(name) : null;
    if (meetingAction) return send(meetingAction.label, meetingAction);
    const action = shortcutByKey(P.shortcuts, name);
    if (action) { if (!action.needsEmail || contextEmail()) return send(action.label, action); toast(t('agent.panel.needsEmail')); return false; }
    const skill = P.skills.find((s) => s.name === name);
    return skill ? send(`/${skill.name}`, null, skill.name) : false;
  }
  function submit(text, mode = null) {
    const m = /^\/([\w-]+)$/.exec(String(text || '').trim());
    const cmd = m && commands().find((c) => String(c.name).toLowerCase() === m[1].toLowerCase());
    return cmd ? runAction(cmd.name) : send(text, null, null, mode);
  }
  function showError(err, agent = currentAgent()) { const { text, detail } = describeError(err, agentName(agent)); toast(detail ? `${text} (${detail})` : text, 6000); }
  const views = new Map();
  let toolRun = null, pendingEl = null, turnErrorEl = null, queueEl = null, shownQueue = null;
  const waitsFor = new Map();
  function resetTranscript() { views.clear(); waitsFor.clear(); toolRun = pendingEl = turnErrorEl = queueEl = shownQueue = null; }
  function renderTranscript() {
    resetTranscript();
    transcript.replaceChildren();
    pane.classList.remove('is-empty');
    for (const item of P.conv.items) addItem(item);
    showPending();
    showQueue();
    follow(true);
  }
  const queueShown = () => queueEl && queueEl.parentNode === transcript;
  const place = (el) => transcript.insertBefore(el, queueShown() ? queueEl : null);
  function wrap(el, item) {
    const box = h('div', { class: 'ap-item' }, el);
    box.dataset.type = item.type;
    box.dataset.id = item.id;
    if (item.interim) box.classList.add('is-interim');
    return box;
  }
  function newRun(item) { const group = B.toolGroup(); const box = wrap(elOf(group), item); place(box); return { group, box, ids: [], chips: new Map() }; }
  function waiting(item) { const view = waitsFor.get(item.id) && views.get(waitsFor.get(item.id)); return Boolean(view && view.item.status !== 'approved'); }
  function drawRun(run) {
    const runs = [];
    for (const id of run.ids) {
      const view = views.get(id);
      if (!view || cardToolDone(view.item) || waiting(view.item)) continue;
      const props = toolProps(view.item, { email: Boolean(P.conv && P.conv.message) });
      const status = view.item.status || 'done';
      const last = runs[runs.length - 1];
      if (last && last.label === props.label && last.status === status && last.kind === props.kind) last.items.push(view.item);
      else runs.push({ key: id, label: props.label, status, kind: props.kind, rukoo: Boolean(view.item.rukoo), items: [view.item] });
    }
    const keep = new Map();
    const list = runs.map((r) => {
      const props = { label: r.label, status: r.status, kind: r.kind, rukoo: r.rukoo, count: r.items.length, detail: r.items.map((i) => i.detail).filter(Boolean).join('\n') };
      let chip = run.chips.get(r.key);
      if (chip) chip.update(props); else chip = B.toolChip(props);
      chip.el.dataset.id = r.key;
      keep.set(r.key, chip);
      return chip;
    });
    run.chips = keep;
    run.group.set(list);
    run.box.hidden = !list.length;
  }
  function addItem(item) {
    if (item.type === 'tool') {
      if (!toolRun) toolRun = newRun(item);
      const run = toolRun;
      run.ids.push(item.id);
      views.set(item.id, { item, run, update: () => drawRun(run) });
      return drawRun(run);
    }
    toolRun = null;
    const view = buildView(item);
    if (!view) return;
    place(wrap(view.el, item));
    views.set(item.id, { item, ...view });
    if (item.type === 'approval') linkApproval(item);
  }
  const redrawToolRun = (toolId) => { const view = views.get(toolId); if (view && view.run) drawRun(view.run); };
  function linkApproval(item) {
    if (item.kind !== 'runtime' || !P.conv) return;
    const items = P.conv.items;
    const prev = items[items.findIndex((x) => x.id === item.id) - 1];
    if (!prev || prev.type !== 'tool') return;
    if (prev.status !== 'running' && !(prev.endedAt && item.at && prev.endedAt >= item.at)) return;
    waitsFor.set(prev.id, item.id);
    redrawToolRun(prev.id);
  }
  function approvalChanged(approvalId) { for (const [toolId, id] of waitsFor) if (id === approvalId) redrawToolRun(toolId); }
  function buildView(item) {
    switch (item.type) {
      case 'user': {
        const labels = { approved: t('agent.items.youApproved'), declined: t('agent.items.youDeclined'), skill: (name) => t('agent.panel.skillChip', { name }) };
        const el = elOf(B.userBubble({ text: item.text || '', action: item.action || null, attachments: sentChips(item), labels, skills: chatSkills(item) }));
        const skills = () => el.querySelector('.bui-ub')?.replaceChildren(...B.skillText(item.text || '', chatSkills(item), labels));
        return { el, skills };
      }
      case 'assistant': {
        const s = B.streamText({ interim: Boolean(item.interim) });
        let shown = item.text || '';
        let finished = false;
        const finish = (i) => { if (finished || i.status === 'streaming') return; finished = true; s.finish(); };
        s.set(shown);
        finish(item);
        const el = elOf(s);
        return {
          el,
          delta: (text) => { shown += text; s.append(text); },
          update: (next) => {
            if ((next.text || '') !== shown) s.set((shown = next.text || ''));
            finish(next);
            el.parentElement?.classList.toggle('is-stopped', next.status === 'stopped');
          }
        };
      }
      case 'thinking': {
        const view = B.thinking({ labels: { thinking: t('agent.items.thinking'), thoughtFor: (seconds) => t('agent.items.thoughtFor', { count: Math.max(1, Math.round(seconds)) }) }, startedAt: item.startedAt || item.at });
        const show = (i) => view.update({ text: i.text || '', status: i.status, endedAt: i.endedAt || null });
        show(item);
        return { el: elOf(view), update: show, delta: () => show(views.get(item.id).item) };
      }
      case 'approval': {
        const labels = {
          approved: t('agent.items.approved'), denied: t('agent.items.denied'), expired: t('agent.items.expired'), waiting: t('agent.items.waiting'),
          showAll: t('agent.approval.showAll'), showLess: t('agent.approval.showLess'), truncated: (count) => t('agent.approval.truncated', { count, shown: count.toLocaleString(getLocale()) })
        };
        const card = B.approvalCard(localizeApproval(item), { labels, onChoose: (choiceId) => decide(item.id, choiceId) });
        return { el: elOf(card), update: (next) => { card.update(localizeApproval(next)); approvalChanged(next.id); } };
      }
      case 'plan': {
        const shownTask = (task) => ({ ...task, title: untag(task.title), detail: untag(task.detail), system: untag(task.system), owner: untag(task.owner), due: untag(task.due) });
        const titled = (i) => ({ ...i, title: untag(i.title) || t('agent.items.plan'), tasks: Array.isArray(i.tasks) ? i.tasks.map(shownTask) : i.tasks });
        const statuses = Object.fromEntries(['proposed', 'todo', 'running', 'done', 'failed', 'skipped'].map((s) => [s, t(`agent.plan.${s}`)]));
        const rows = B.taskRows(titled(item), { labels: { statuses }, onOpen: (url) => openUrl(url) });
        return { el: elOf(rows), update: (next) => rows.update(titled(next)) };
      }
      case 'sources': {
        const titled = (i) => ({ ...i, title: i.title || t('agent.items.sources') });
        const cards = B.contextCards(titled(item), { labels: { email: t('agent.items.emailSource') }, onOpen: (source) => openSource(source) });
        return { el: elOf(cards), update: (next) => cards.update(titled(next)) };
      }
      case 'draft': {
        const labels = (i) => ({ title: t(`agent.draft.${DRAFT_MODES[i.mode] || 'reply'}`), show: t('agent.draft.show'), undo: t('common.actions.undo'), undone: t('agent.draft.undone'), cannotUndo: t('agent.draft.cannotUndo') });
        const card = B.draftCard({ ...item, canUndo: canUndoDraft(item) }, { labels: labels(item), onAction: (id) => draftAction(views.get(item.id).item, id) });
        return { el: elOf(card), update: (next) => card.update({ ...next, canUndo: canUndoDraft(next) }) };
      }
      case 'notice': return noticeView(item, () => undoNotice(item.id));
      default: return null;
    }
  }
  function localizeApproval(item) {
    const name = agentName(agentIds().includes(item.source) ? item.source : P.conv ? P.conv.agent : currentAgent());
    if (item.kind === 'calendar' && item.calendar && typeof item.calendar === 'object') { const card = localizeEvent(item, name); if (card) return card; }
    const tool = item.tool && typeof item.tool === 'object' ? item.tool : null;
    const shown = item.kind === 'proposal' ? untag : (v) => v;
    let title = shown(item.title);
    if (tool && APPROVAL_TITLES.has(tool.kind)) title = t(`agent.approval.${tool.kind}`, { name });
    else if (tool && tool.kind === 'mcp' && (tool.server || tool.tool)) title = t('agent.approval.tool', { name, tool: [tool.server, tool.tool].filter(Boolean).join(' · ') });
    else if (tool && tool.name) title = t('agent.approval.tool', { name, tool: mcpLabel(tool.name) || tool.name });
    const fields = (item.fields || []).map((input) => {
      const f = { ...input, label: shown(input.label), value: shown(input.value) };
      if (APPROVAL_FIELDS.has(f.key)) return { ...f, label: t(`agent.approval.field.${f.key}`) };
      const raw = String(f.label || '');
      return /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(raw) ? { ...f, label: (raw[0].toUpperCase() + raw.slice(1)).replace(/_/g, ' ') } : f;
    });
    const itemDetail = shown(item.detail);
    const detail = itemDetail && fields.some((f) => String(f.value || '').trim() === String(itemDetail).trim()) ? '' : itemDetail;
    const choices = (item.choices || []).map((c) => {
      const key = item.kind === 'runtime' && CHOICES.has(c.id) ? `agent.choices.${c.id}` : choiceKey(c.label);
      return key ? { ...c, label: t(key) } : c;
    });
    return { ...item, title, detail, fields, choices };
  }
  function localizeEvent(item, name) {
    const spec = item.calendar;
    const when = eventWhen(spec);
    if (!when) return null;
    const field = (label, value) => ({ label, value: String(value ?? '') });
    const guests = Array.isArray(spec.guests) ? spec.guests : [];
    const fields = [field(t('agent.approval.calendarFieldTitle'), spec.title), field(t('agent.approval.calendarFieldWhen'), when)];
    fields.push(field(t('agent.approval.calendarFieldCalendar'), spec.account ? `${spec.calendar} (${spec.account})` : spec.calendar));
    if (guests.length) fields.push(field(t('agent.approval.calendarFieldGuests'), guests.map((g) => (g.name ? `${g.name} <${g.address}>` : g.address)).join(', ')));
    if (spec.meet) fields.push(field(t('agent.approval.calendarFieldVideo'), 'Google Meet'));
    if (spec.location) fields.push(field(t('agent.approval.calendarFieldLocation'), spec.location));
    if (spec.description) fields.push(field(t('agent.approval.calendarFieldDescription'), spec.description));
    return {
      ...item,
      title: item.status && item.status !== 'pending' ? t('agent.approval.calendarDecided', { title: String(spec.title || '') }) : t('agent.approval.calendarTitle', { name }),
      detail: guests.length && spec.account ? t('agent.approval.calendarInvites', { address: spec.account }) : '',
      fields,
      choices: (item.choices || []).map((c) => (c.id === 'approve' ? { ...c, label: t('agent.approval.calendarCreate') } : c.id === 'decline' ? { ...c, label: t('agent.choices.cancel') } : c))
    };
  }
  function eventWhen(spec) {
    const day = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' };
    try {
      if (spec.allDay) {
        const f = new Intl.DateTimeFormat(getLocale(), { ...day, timeZone: 'UTC' });
        const first = Date.parse(`${spec.startDate}T00:00:00Z`);
        const last = Date.parse(`${spec.endDate}T00:00:00Z`) - 86400000;
        if (!Number.isFinite(first) || !Number.isFinite(last)) return '';
        return t('agent.approval.calendarAllDay', { days: last > first ? f.formatRange(first, last) : f.format(first) });
      }
      if (!Number.isFinite(spec.start) || !Number.isFinite(spec.end)) return '';
      const zone = spec.timeZone && spec.timeZone !== Intl.DateTimeFormat().resolvedOptions().timeZone ? spec.timeZone : undefined;
      const text = new Intl.DateTimeFormat(getLocale(), { ...day, hour: '2-digit', minute: '2-digit', timeZone: zone }).formatRange(spec.start, spec.end);
      return zone ? `${text} (${zone})` : text;
    } catch { return ''; }
  }
  function localizeNotice(item) {
    const cal = item.calendar;
    if (cal && typeof cal.title === 'string' && (cal.action === 'created' || cal.action === 'failed')) {
      if (cal.action === 'failed') return { ...item, text: t('agent.calendar.failed', { title: cal.title }) };
      const guests = Number(cal.guests) || 0;
      return { ...item, text: guests > 0 ? t('agent.calendar.createdInvited', { title: cal.title, count: guests }) : t('agent.calendar.created', { title: cal.title }) };
    }
    const name = () => agentName(P.conv ? P.conv.agent : currentAgent());
    if (item.code && hasKey(`agent.notices.${item.code}`)) {
      const params = ['kept-approval', 'approval-too-long', 'auto-approved'].includes(item.code) ? { title: String((item.params && item.params.title) || '') } : {};
      return { ...item, text: t(`agent.notices.${item.code}`, { name: name(), ...params }) };
    }
    if (item.code && (CODES.has(item.code) || item.tone === 'error')) return { ...item, text: describeError({ code: item.code }, name()).text };
    const m = item.mail;
    if (m && m.action === 'unsubscribe_email' && m.mailed > 0 && m.mailed === m.count && !m.failed) {
      return { ...item, text: m.mailed === 1 && m.to ? t('agent.mail.unsubscribeEmailOne', { address: m.to }) : t('agent.mail.unsubscribeEmailMany', { count: m.mailed }) };
    }
    if (m && m.action === 'unsubscribe_page' && m.opened > 0 && m.opened === m.count && !m.failed) {
      return { ...item, text: m.opened === 1 && m.sender ? t('agent.mail.unsubscribePageOne', { name: m.sender }) : t('agent.mail.unsubscribePageMany', { count: m.opened }) };
    }
    if (m && MAIL_RESULTS.has(m.action) && m.count > 0 && !m.failed && (m.action !== 'move' || m.folder)) return { ...item, text: t(`agent.mail.${m.action}`, { count: m.count, folder: m.folder || '' }) };
    return item;
  }
  function noticeView(item, onUndo) {
    const line = B.noticeLine(localizeNotice(item), { labels: { undo: t('common.actions.undo') }, onUndo });
    const detail = h('div', { class: 'ap-detail' });
    const el = h('div', null, elOf(line), detail);
    const show = (i) => { detail.textContent = i.tone === 'error' ? String(i.detail || '') : ''; detail.hidden = !detail.textContent; };
    show(item);
    return { el, update: (next) => { line.update(localizeNotice(next)); show(next); } };
  }
  function upsertItem(item) {
    const items = P.conv.items;
    const i = items.findIndex((x) => x.id === item.id);
    if (i >= 0) items[i] = item; else items.push(item);
    const view = views.get(item.id);
    if (view) { view.item = item; view.update?.(item); } else addItem(item);
    showPending();
    follow();
  }
  function showPending() {
    const last = P.conv && P.conv.items[P.conv.items.length - 1];
    const want = Boolean(P.conv && P.conv.status === 'running' && (!last || last.type === 'user'));
    if (want && !pendingEl) place((pendingEl = h('div', { class: 'ap-item ap-pending' }, elOf(B.shimmer(t('agent.items.working', { name: agentName(P.conv.agent) }))))));
    else if (!want && pendingEl) { pendingEl.remove(); pendingEl = null; }
    const end = queueShown() ? queueEl.previousElementSibling : transcript.lastElementChild;
    if (pendingEl && pendingEl !== end) place(pendingEl);
  }
  function showTurnError(error) {
    const last = P.conv.items[P.conv.items.length - 1];
    if (last && last.type === 'notice' && last.tone === 'error') return;
    clearTurnError();
    const item = { id: 'turn-error', type: 'notice', text: '', detail: error.detail || '', tone: 'error', code: error.code || 'unknown', undo: null };
    turnErrorEl = wrap(noticeView(item, null).el, item);
    place(turnErrorEl);
    follow();
  }
  function showQueue() {
    if (!P.conv) return;
    const queue = Array.isArray(P.conv.queue) ? P.conv.queue : [];
    const running = P.conv.status === 'running';
    const steer = canSteer(P.conv.agent);
    const key = JSON.stringify([queue.map((e) => [e.id, e.state, e.fallback, e.text]), running, steer, getLocale()]);
    if (key === shownQueue && (queue.length ? queueShown() : !queueEl)) return;
    shownQueue = key;
    if (!queue.length) { queueEl?.remove(); queueEl = null; return; }
    const name = agentName(P.conv.agent);
    const box = h('div', { class: 'ap-item ap-queue', role: 'list', 'aria-label': t('agent.queue.list') });
    for (const e of queue) {
      const steering = e.state === 'steering';
      const tone = steering ? 'steering' : running ? 'queued' : 'held';
      const status = steering ? t('agent.panel.steerHint', { name }) : !running ? t('agent.queue.held') : e.fallback ? t('agent.queue.fallback', { name }) : t('agent.panel.queueHint', { name });
      const actions = [];
      if (!steering) {
        if (!running || (steer && !e.action && !e.startsSkill)) actions.push({ id: 'send', label: running ? t('agent.queue.steerNow') : t('agent.queue.sendNow'), icon: 'send', onClick: () => sendQueued(e) });
        if (!e.action || e.action === 'skill') actions.push({ id: 'edit', label: t('agent.queue.edit'), icon: 'pen', onClick: () => editQueued(e) });
        actions.push({ id: 'remove', label: t('agent.queue.remove'), icon: 'x', onClick: () => removeQueued(e) });
      }
      const el = elOf(B.queuedBubble({ text: e.text || '', attachments: sentChips(e), skills: chatSkills(e), status, tone, actions, labels: { skill: (n) => t('agent.panel.skillChip', { name: n }) } }));
      el.setAttribute('role', 'listitem');
      el.dataset.id = e.id;
      box.append(el);
    }
    const had = queueEl && queueEl.contains(document.activeElement) ? document.activeElement : null;
    const focus = had ? { id: had.closest('[data-id]')?.dataset.id, action: had.dataset.action } : null;
    if (queueShown()) queueEl.replaceWith(box); else transcript.append(box);
    queueEl = box;
    if (focus) box.querySelector(`[data-id="${CSS.escape(focus.id || '')}"] [data-action="${CSS.escape(focus.action || '')}"]`)?.focus();
    follow();
  }
  const queueFailed = (err) => { shownQueue = null; showQueue(); return showError(err); };
  function sendQueued(e) { if (!P.conv) return; clearTurnError(); api('agentSendQueued', P.conv.id, e.id).then(() => follow(true)).catch(queueFailed); }
  function removeQueued(e) { if (!P.conv) return; api('agentUnqueue', P.conv.id, e.id).catch(queueFailed); chat.focus(); }
  async function editQueued(e) {
    if (!P.conv) return;
    const files = (e.files || []).length;
    const emails = (e.emails || []).filter((m) => !P.attach.emails.some((x) => sameEmail(x, m))).length;
    if (files > fileRoom() || emails > MAX_EMAILS - P.attach.emails.length) {
      shownQueue = null;
      showQueue();
      toast(t('agent.queue.editFull', { files: MAX_FILES, emails: MAX_EMAILS }), 6000);
      return;
    }
    let back;
    try { back = await api('agentUnqueue', P.conv.id, e.id, { restage: true }); } catch (err) { return queueFailed(err); }
    if (!chat) return;
    const [typed, text] = [chat.getValue(), String(back.text || '')];
    chat.setValue(typed.trim() ? (text ? `${text}\n\n${typed}` : typed) : text);
    for (const m of back.emails || []) if (P.attach.emails.length < MAX_EMAILS && !P.attach.emails.some((x) => sameEmail(x, m))) P.attach.emails.push(m);
    takeFiles(back.files || []);
    chat.focus();
  }
  function clearTurnError() { turnErrorEl?.remove(); turnErrorEl = null; }
  function emptyActions(id, { blocked, offline, removed }) {
    if (P.unavailable || (!blocked && !offline)) return [];
    const name = agentName(id);
    const others = readyAgents({ agents: agentIds(), status: P.status, except: id, limit: blocked ? 2 : 1 });
    const actions = others.map((other) => ({ id: `chat:${other}`, label: t('agent.empty.chatWith', { name: agentName(other) }) }));
    if (removed) return actions.map((a, i) => (i === actions.length - 1 ? { ...a, kind: 'primary' } : a));
    if (blocked) return [...actions, { id: 'setup', label: t('agent.panel.setUp', { name }), kind: 'primary' }];
    const checking = P.checking === id;
    return [...actions, { id: 'setup', label: t('agent.empty.checkSettings') }, { id: 'retry', label: checking ? t('agent.empty.checking') : t('agent.empty.tryAgain'), kind: 'primary', busy: checking }];
  }
  function onEmptyAction(id, action) {
    if (action === 'setup') return setUp(id);
    if (action === 'retry') return checkAgain(id);
    if (!action.startsWith('chat:')) return;
    pickAgent(action.slice(5));
    chat.focus();
  }
  const setUp = (id) => ctx.openSettings('agents', { id, state: stateOf(id) });
  async function checkAgain(id) {
    if (P.checking) return;
    P.checking = id;
    if (!P.conv) renderEmpty();
    try { await api('agentTest', id); } catch (_) {}
    P.checking = null;
    if (!P.conv) renderEmpty();
  }
  function emptyFocus() {
    const el = document.activeElement;
    return el && transcript.contains(el) && el.closest('.ap-empty .bui-rec__foot') && el.dataset.action ? el.dataset.action : null;
  }
  function restoreEmptyFocus(action) {
    if (!action) return;
    const buttons = [...transcript.querySelectorAll('.ap-empty .bui-rec__foot .bui-btn')];
    const target = buttons.find((b) => b.dataset.action === action) || buttons[buttons.length - 1];
    if (target) target.focus({ preventScroll: true }); else if (chat) chat.focus();
  }
  function renderEmpty() {
    if (P.conv) return;
    const focused = emptyFocus();
    resetTranscript();
    pane.classList.add('is-empty');
    const id = currentAgent();
    const name = agentName(id);
    const m = contextEmail();
    const meeting = contextMeeting();
    const calendar = ctx.calendarMode?.();
    const teamChat = !meeting && Boolean(ctx.chatMode?.());
    const leftOut = !m && P.detached && Boolean(currentEmail());
    const state = stateOf(id);
    const box = h('div', { class: 'ap-empty' });
    const blocked = P.unavailable || BLOCKED.has(state);
    const removed = !P.unavailable && state === 'removed';
    const offline = !blocked && state === 'offline';
    const meetingsOff = Boolean(S.data && S.data.settings && S.data.settings.meetingAgentsCanRead === false);
    const titleKey = removed ? 'removedTitle' : blocked ? 'setupTitle' : offline ? 'offlineTitle' : meeting ? 'titleMeeting' : teamChat ? 'titleChat' : calendar ? 'titleCalendar' : m ? 'title' : 'titleNoEmail';
    const title = t(`agent.empty.${titleKey}`, { name });
    const kept = blocked && !P.unavailable && draftWritten();
    let body;
    if (removed) body = t('agent.empty.removedBody', { name });
    else if (blocked) body = kept ? t('agent.empty.setupBodyDraft', { name }) : t('agent.empty.setupBody', { name });
    else if (offline) body = t('agent.empty.offlineBody', { name });
    else if (meeting) body = meetingsOff ? t('agent.empty.bodyMeetingOff') : t('agent.empty.bodyMeeting');
    else if (teamChat) body = t('agent.empty.bodyChat');
    else if (calendar) body = t('agent.empty.bodyCalendar');
    else if (m) body = t('agent.empty.body', { name }); else body = leftOut ? t('agent.empty.bodyLeftOut') : t('agent.empty.bodyNoEmail', { name });
    box.append(elOf(B.recommendationCard({ title, body, actions: emptyActions(id, { blocked, offline, removed }) }, (action) => onEmptyAction(id, action))));
    if (!blocked && !offline) {
      const list = meeting ? MEETING_ACTIONS : actionsFor(m, P.shortcuts);
      const row = elOf(B.suggestionChips(list.map((a) => ({ id: a.key, label: a.label, icon: a.icon })), (key) => runAction(key)));
      row.classList.add('ap-actions');
      if (!meeting) row.append(elOf(B.suggestionEdit({ label: t('agent.panel.editShortcuts'), index: list.length, onClick: () => ctx.openSettings('shortcuts') })));
      box.append(row);
    }
    const offer = P.related;
    const open = currentEmail();
    if (offer && open && offer.for === open.id) {
      const sub = `${agentName(offer.agent)} · ${listTime(offer.updatedAt)}`;
      box.append(elOf(B.offerRow({ label: t('agent.panel.continueChat'), sub, monogram: agentMono(offer.agent, 20), title: offer.title || null, onClick: () => continueChat(offer) })));
    }
    transcript.replaceChildren(box);
    jump.hidden = true;
    restoreEmptyFocus(focused);
  }
  function decide(itemId, choiceId) { if (P.conv) api('agentDecide', P.conv.id, itemId, choiceId).catch((err) => showError(err)); }
  function openUrl(url) { if (url) api('openAgentLink', String(url)).catch((err) => showError(err)); }
  let locating = false;
  const mailOff = () => Boolean(ctx.modeShown) && !ctx.modeShown('mail');
  const mailStillOn = async () => !mailOff() && (!ctx.stillShown || (await ctx.stillShown('mail')));
  const openMail = (id) => { P.keepFor = id; return ctx.openMessage(id); };
  async function openSource(source) {
    if (source && source.messageId) {
      if (mailOff()) return ctx.whenModeShown('mail', () => openSource(source), 'mail-open');
      if (locating) return;
      let id = source.messageId;
      locating = true;
      const query = { id: source.messageId, messageHeader: source.messageHeader || null, accountId: source.accountId || null };
      try { id = (await api('agentLocate', query)) || null; } catch (_) {} finally { locating = false; }
      if (!id) return toast(t('agent.panel.sourceGone'));
      if (!(await mailStillOn())) return ctx.modeOffNotice('mail', { what: 'mail-open', run: () => openSource(source) });
      return openMail(id);
    }
    if (source && source.url) openUrl(source.url);
  }
  const writes = new Map();
  let writeCount = 0;
  const composerOf = (writeKey) => String(writeKey || '').split(':')[0];
  const openComposerFor = (item) => { const c = S.composer; return c && item.composerKey && c.key === composerOf(item.composerKey) ? c : null; };
  const canUndoDraft = (item) => { const c = openComposerFor(item); return Boolean(c && !item.undone && c.canUndoAgent(item.composerKey)); };
  function refreshDrafts() {
    if (!P.conv) return;
    for (const item of P.conv.items) if (item.type === 'draft') views.get(item.id)?.update?.(views.get(item.id).item);
  }
  function composerClosed(c) {
    if (!c || !c.key) return;
    const was = c.opts && c.opts.mode === 'draft' ? c.opts.id : null;
    api('agentKeepDraft', c.key, c.savedDraftId || null, was).catch(() => {});
    refreshDrafts();
  }
  async function currentItem(cid, itemId) {
    if (P.conv && P.conv.id === cid) { const view = views.get(itemId); if (view && view.item) return view.item; }
    const conv = await api('agentGet', cid).catch(() => null);
    return ((conv && conv.items) || []).find((x) => x.id === itemId && x.type === 'draft') || null;
  }
  async function showDraftLater(item) {
    const cid = P.conv && P.conv.id;
    const [draftIdent, refIdent] = await Promise.all([item.draftId, item.messageRef].map((id) => (id && ctx.mailIdentity ? ctx.mailIdentity(id) : null)));
    ctx.modeOffNotice('mail', {
      what: 'mail-open',
      run: async () => {
        const fresh = cid ? await currentItem(cid, item.id) : null;
        if (!fresh) return toast(t('agent.draft.gone'));
        const c = openComposerFor(fresh);
        if (c) return c.focus();
        if (fresh.draftId) {
          const id = fresh.draftId === item.draftId && draftIdent ? await ctx.resolveMail(draftIdent) : fresh.draftId;
          return id ? ctx.compose({ mode: 'draft', id }) : toast(t('settings.modes.goneMail'));
        }
        if (fresh.messageRef) { const id = refIdent ? await ctx.resolveMail(refIdent) : null; return id ? openMail(id) : toast(t('settings.modes.goneMail')); }
        return toast(t('agent.draft.gone'));
      }
    });
  }
  function draftAction(item, action) {
    const c = openComposerFor(item);
    if (action === 'show') {
      if (mailOff()) return showDraftLater(item);
      if (c) return c.focus();
      if (item.draftId) return ctx.compose({ mode: 'draft', id: item.draftId });
      return item.messageRef ? openMail(item.messageRef) : toast(t('agent.draft.gone'));
    }
    if (action !== 'undo') return;
    if (c && c.canUndoAgent(item.composerKey)) return void c.undoAgent(item.composerKey);
    refreshDrafts();
    return toast(t('agent.draft.gone'));
  }
  document.addEventListener('agent-undo', async (e) => {
    const ids = new Set(((e.detail && e.detail.writeIds) || []).map(String));
    if (!ids.size) return refreshDrafts();
    const byConversation = new Map();
    for (const key of ids) { const cid = writes.get(key) || (P.conv && P.conv.id); if (cid) byConversation.set(cid, [...(byConversation.get(cid) || []), key]); }
    for (const [cid, keys] of byConversation) {
      let items = P.conv && P.conv.id === cid ? P.conv.items : null;
      if (!items) items = await api('agentGet', cid).then((conv) => (conv && conv.items) || [], () => []);
      for (const item of items) {
        if (item.type !== 'draft' || item.undone || !keys.includes(String(item.composerKey))) continue;
        if (P.conv && P.conv.id === cid) {
          const view = views.get(item.id);
          item.undone = true;
          if (view) { view.item = { ...view.item, undone: true }; view.update?.(view.item); }
        }
        api('agentPatchItem', cid, item.id, { undone: true }).catch(() => {});
      }
    }
    refreshDrafts();
  });
  function undoNotice(itemId) { if (P.conv) api('agentUndo', P.conv.id, itemId).then(() => ctx.refresh()).catch((err) => showError(err)); }
  const onScreen = (id) => ctx.agentOpen() && Boolean(P.conv) && P.conv.id === id;
  const news = () => P.sessions.filter((s) => (s.unread || s.waiting) && !onScreen(s.id));
  function renderNews() {
    const list = news();
    const bell = $('[data-ap="history"]', pane);
    const count = $('.ap-count', bell);
    const tone = list.some((s) => s.waiting) ? 'waiting' : 'unread';
    bell.classList.toggle('has-news', list.length > 0);
    bell.dataset.tone = tone;
    count.hidden = !list.length;
    count.textContent = list.length > 99 ? '99+' : String(list.length);
    const label = list.length ? t('agent.panel.historyNews', { count: list.length }) : t('agent.panel.history');
    bell.title = label;
    bell.setAttribute('aria-label', label);
    const waiting = list.filter((s) => s.waiting);
    const newest = (waiting.length ? waiting : list)[0];
    ctx.agentNews?.(list.length ? tone : null, { count: waiting.length, name: newest ? agentName(newest.agent) : '' });
    renderBusy();
  }
  function renderBusy() {
    const agent = currentAgent();
    const running = P.sessions.filter((s) => s.agent === agent && s.status === 'running' && !s.waiting && Number(s.runningSince));
    const own = P.conv ? running.find((s) => s.id === P.conv.id) : null;
    const s = own || running.reduce((a, b) => (!a || b.runningSince > a.runningSince ? b : a), null);
    ctx.agentBusy?.(s ? { since: Number(s.runningSince), name: agentName(s.agent) } : null);
  }
  function watch() {
    const id = ctx.agentOpen() && P.conv ? P.conv.id : null;
    if (id !== P.watching) { P.watching = id; api('agentWatch', id).catch(() => {}); }
    const shown = id && P.sessions.find((s) => s.id === id);
    if (shown) shown.unread = null;
    renderNews();
  }
  let sessionsTimer = null, chatsMenu = null;
  function loadSessions() {
    clearTimeout(sessionsTimer);
    sessionsTimer = setTimeout(async () => {
      try { P.sessions = await api('agentList'); } catch (_) { return; }
      renderNews();
      chatsMenu?.update(chatItems());
    }, 120);
  }
  const chatState = (s) => (s.waiting ? 'waiting' : s.status === 'running' ? 'running' : s.unread === 'error' ? 'error' : s.unread ? 'unread' : 'none');
  const STATE_TEXT = { waiting: 'agent.items.waiting', running: 'agent.panel.chatWorking', unread: 'agent.panel.chatReady', error: 'agent.panel.chatFailed' };
  const plain = (text) => String(text || '').replace(/^\s*(?:[-*+>]|#{1,6}|\d+[.)])\s+/, '').replace(/\*\*|__|`/g, '');
  const chatGroup = (s) => (s.message ? `m:${s.emailKey || s.message.id}` : s.meeting ? `t:${s.meeting.id}` : 'other');
  function chatItems() {
    const groups = new Map();
    for (const s of P.sessions) {
      const key = chatGroup(s);
      if (!groups.has(key)) groups.set(key, { key, first: s, rows: [] });
      const state = chatState(s);
      const answer = plain('answer' in s ? s.answer : s.preview);
      const what = state === 'unread' && answer ? answer : STATE_TEXT[state] ? t(STATE_TEXT[state]) : answer;
      const label = s.request || s.title || t('agent.panel.newChat');
      const sub = what ? `${agentName(s.agent)} · ${what}` : agentName(s.agent);
      groups.get(key).rows.push({ id: s.id, label, tag: listTime(s.lastAt || s.updatedAt), sub, title: s.request || s.title || null, status: state, statusLabel: state === 'unread' && answer ? t('agent.panel.chatReady') : '', checked: Boolean(P.conv && s.id === P.conv.id) });
    }
    const items = [];
    for (const g of groups.values()) {
      const s = g.first;
      const heading = s.message
        ? t('agent.panel.historyFrom', { title: s.message.subject || t('mailbox.message.noSubject') })
        : s.meeting ? t('agent.panel.historyFrom', { title: s.meeting.title || t('meeting.untitledNoTime') }) : groups.size > 1 ? t('agent.panel.historyOther') : '';
      if (items.length) items.push({ separator: true });
      if (heading) items.push({ heading });
      items.push(...g.rows);
    }
    if (!items.length) items.push({ id: '', label: t('agent.panel.noHistory'), tag: '', disabled: true });
    return items;
  }
  async function showChats(anchor) {
    try { P.sessions = await api('agentList'); } catch (err) { return showError(err); }
    renderNews();
    chatsMenu = B.glideMenu({ items: chatItems(), anchor, align: 'right', width: Math.min(300, window.innerWidth - 16), onPick: (id) => id && openChat(id) });
  }
  const keepChat = () => (P.keepFor = currentEmail() ? currentEmail().id : S.selectedId || null);
  async function openChat(id) {
    keepChat();
    const before = S.selectedId;
    await openConversation(id);
    const conv = P.conv;
    if (!conv || conv.id !== id) return;
    if (conv.meeting && conv.meeting.id) {
      Object.assign(P, { keepFor: null, keepMeeting: conv.meeting.id });
      if (ctx.openMeeting) ctx.openMeeting(conv.meeting.id);
      return;
    }
    const refs = [...(conv.continued || [])].reverse().concat(conv.message ? [conv.message] : []);
    if (!refs.length || mailOff()) return;
    let target = null;
    for (const ref of refs) {
      target = await api('agentLocate', { id: ref.id, messageHeader: ref.messageId || null, accountId: ref.accountId || null }).catch(() => null);
      if (target) break;
    }
    const mailOn = await mailStillOn();
    if (!mailOn || !P.conv || P.conv.id !== id || S.selectedId !== before) return;
    if (!target) return toast(t('agent.panel.sourceGone'));
    if (target !== S.selectedId) openMail(target);
  }
  let stick = true, frame = 0;
  scroller.addEventListener('scroll', () => { stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48; if (stick) jump.hidden = true; }, { passive: true });
  function follow(force = false) {
    if (force) stick = true;
    if (!stick) { if (P.conv) jump.hidden = false; return; }
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; scroller.scrollTop = scroller.scrollHeight; jump.hidden = true; });
  }
  pane.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ap]');
    if (!b || !pane.contains(b)) return;
    switch (b.dataset.ap) {
      case 'history': return showChats(b);
      case 'new':
        P.detached = false;
        P.draft = { model: null, effort: null };
        P.conv = null;
        newChats++;
        leaveOut();
        freshDraft();
        showEmpty();
        return chat.focus();
      case 'close': return ctx.closeAgent();
      case 'jump': scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' }); stick = true; jump.hidden = true; return;
      case 'setup': return setUp(currentAgent());
    }
  });
  const MAIL_IDS = 'application/x-rukoo-ids';
  const dragged = (e) => {
    const types = [...((e.dataTransfer && e.dataTransfer.types) || [])];
    return types.includes(MAIL_IDS) ? 'mail' : types.includes('Files') ? 'files' : null;
  };
  const droppable = () => Boolean(chat) && !chat.el.classList.contains('is-disabled');
  // Taken on dragenter as well as dragover: when the element under the pointer changes on the last update before the
  // drop, Chromium sends a dragenter and no dragover, and a dragenter left alone refuses the drop.
  const accept = (e) => {
    if (!dragged(e) || !droppable()) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    pane.classList.add('is-drop');
  };
  pane.addEventListener('dragenter', accept);
  pane.addEventListener('dragover', accept);
  pane.addEventListener('dragleave', (e) => { if (!e.relatedTarget || !pane.contains(e.relatedTarget)) pane.classList.remove('is-drop'); });
  pane.addEventListener('drop', (e) => {
    pane.classList.remove('is-drop');
    const kind = dragged(e);
    if (!kind || !droppable()) return;
    e.preventDefault();
    if (kind === 'mail') {
      let ids = [];
      try { ids = JSON.parse(e.dataTransfer.getData(MAIL_IDS)); } catch (_) { return; }
      addEmails(ids);
      return chat.focus();
    }
    const items = [...(e.dataTransfer.items || [])].filter((i) => i.kind === 'file');
    const list = [...e.dataTransfer.files].map((file, i) => {
      const entry = items[i] && typeof items[i].webkitGetAsEntry === 'function' ? items[i].webkitGetAsEntry() : null;
      return { file, folder: Boolean(entry && entry.isDirectory) };
    });
    addFiles(list).then(() => chat.focus());
  });
  document.addEventListener('dragend', () => pane.classList.remove('is-drop'));
  document.addEventListener('drop', () => pane.classList.remove('is-drop'));
  pane.addEventListener('keydown', (e) => { if (e.key !== 'Escape' || e.defaultPrevented || !ctx.agentOverlay()) return; e.preventDefault(); ctx.closeAgent(); });
  const showsConv = (id) => Boolean(P.conv) && P.conv.id === id;
  function onConversation(conv) {
    loadSessions();
    if (conv.removed) { if (showsConv(conv.id)) showEmpty(); return; }
    if (!showsConv(conv.id)) return;
    if (Array.isArray(conv.items)) { const ids = new Set(conv.items.map((i) => i.id)); if (P.conv.items.some((i) => !ids.has(i.id))) return showConversation(conv); }
    Object.assign(P.conv, conv, { items: P.conv.items });
    if (Array.isArray(conv.items)) for (const item of conv.items) upsertItem({ ...item });
    renderHead();
    showQueue();
    return refreshComposer();
  }
  function onItem({ conversationId, item }) {
    if (item.type === 'approval' && item.status === 'pending' && (!ctx.agentOpen() || !showsConv(conversationId))) {
      toast(t('agent.panel.needsYou'), { action: { label: t('agent.panel.show'), shortcut: false, run: () => reveal(conversationId) } });
    }
    if (item.type === 'approval' || item.type === 'user' || item.type === 'assistant') loadSessions();
    if (!showsConv(conversationId)) return;
    if (item.type === 'user' && !P.conv.title && item.text) { P.conv.title = String(item.text).replace(/\s+/g, ' ').trim().slice(0, 80); renderHead(); }
    upsertItem({ ...item });
  }
  function onTrim({ conversationId, itemIds }) {
    if (!showsConv(conversationId) || !Array.isArray(itemIds)) return;
    const gone = new Set(itemIds);
    P.conv.items = P.conv.items.filter((i) => !gone.has(i.id));
    const runs = new Set();
    for (const id of gone) {
      const view = views.get(id);
      if (!view) continue;
      views.delete(id);
      waitsFor.delete(id);
      if (view.run) {
        view.run.ids = view.run.ids.filter((x) => x !== id);
        runs.add(view.run);
      } else transcript.querySelector(`.ap-item[data-id="${CSS.escape(id)}"]`)?.remove();
    }
    for (const run of runs) {
      drawRun(run);
      if (run.ids.length) continue;
      run.box.remove();
      if (toolRun === run) toolRun = null;
    }
  }
  function onDelta({ conversationId, itemId, text }) {
    const view = showsConv(conversationId) && views.get(itemId);
    if (!view) return;
    view.item.text = (view.item.text || '') + text;
    view.delta?.(text);
    follow();
  }
  function onStatus({ conversationId, status, error }) {
    loadSessions();
    if (!showsConv(conversationId)) return;
    P.conv.status = status;
    chat.setRunning(status === 'running');
    if (status === 'running') clearTurnError();
    showPending();
    if (status === 'error' && error) showTurnError(error);
    showQueue();
  }
  // The chat opens before the panel does: opened first, the panel would tell main the chat it showed last is on screen,
  // and main would mark its answer read (#79). keepChat() goes first so the catch-up with the email leaves the chat alone.
  async function reveal(conversationId) {
    try { if (conversationId) { keepChat(); await openConversation(conversationId); } } finally { ctx.revealAgent(); }
  }
  async function headerOf(id, args) {
    if (args.targetMessageId) return args.targetMessageId;
    if (S.message && S.message.id === id && S.message.messageId) return S.message.messageId;
    return api('get', id).then((m) => (m && m.messageId) || null, () => null);
  }
  async function fits(d, id, mode, args, mine, theirs) {
    if (!id) return d.mode === 'new' && (mine || !theirs);
    if (d.mode === 'draft') return (mode === 'reply' || mode === 'replyAll') && Boolean(d.inReplyTo) && sameMessageId(d.inReplyTo, await headerOf(id, args));
    return d.messageRef === id && d.mode === mode;
  }
  const busyError = (text) => Object.assign(new Error(text), { code: 'busy' });
  const busy = () => busyError('The user is writing another email in the composer.');
  async function writeDraft(args, attempt = 0) {
    let mode = DRAFT_MODES[args.mode] || (args.messageId ? 'reply' : 'new');
    const id = mode === 'new' ? null : args.messageId || null;
    if (!id) mode = 'new';
    const cid = args.conversationId ? String(args.conversationId) : null;
    const conv = P.conv && P.conv.id === cid ? P.conv : null;
    const name = String(args.agentName || agentName(conv ? conv.agent : currentAgent()));
    const isBackground = () => !(P.conv && P.conv.id === cid) || !ctx.agentOpen() || P.conv.origin === 'external';
    const background = isBackground();
    const blocked = () => {
      if (background) toast(t('agent.panel.draftBlocked', { name }), { action: { label: t('agent.panel.show'), shortcut: false, run: () => reveal(cid) } });
      return busy();
    };
    const again = () => { if (attempt < 2) return writeDraft(args, attempt + 1); throw busy(); };
    let c = S.composer;
    let envelope = null;
    if (c) {
      const d = c.getDraft();
      const mine = Boolean(d.agent && (cid && d.agent.conversationId ? d.agent.conversationId === cid : d.agent.name === name));
      const typing = Object.values(d.pendingRecipients || {}).some(Boolean);
      const theirs = typing || (d.agent ? Boolean(d.agent.edited) : Boolean(d.userEdited || d.mode === 'draft'));
      const fit = await fits(d, id, mode, args, mine, theirs);
      // A reopened draft keeps no record of reply or reply-all: a private reply never keeps the old Cc.
      if (fit && d.mode === 'draft' && (mode === 'reply' || mode === 'replyAll') && (args.to === undefined || args.cc === undefined)) {
        const m = await api('get', id).catch(() => null);
        const acc = m && ((S.data && S.data.accounts) || []).find((a) => a.id === m.accountId);
        if (!m || !acc) throw busyError('The email this draft answers could not be loaded.');
        envelope = replyEnvelope(acc, m, mode);
      }
      const now = S.composer === c ? c.getDraft() : null;
      const pending = (x) => JSON.stringify(x.pendingRecipients || {});
      if (!now || now.revision !== d.revision || pending(now) !== pending(d) || isBackground() !== background) return again();
      if (background && theirs) throw blocked(); // A chat not on screen leaves the user's words alone, and never replaces what is open.
      if (!fit) { if (background || ((d.dirty || theirs) && !mine)) throw blocked(); c = envelope = null; }
    }
    if (!c) {
      c = await ctx.compose({ mode, id, focus: false, still: () => isBackground() === background });
      if (isBackground() !== background) return again();
      if (!c || c !== S.composer) throw busyError('The composer did not open.');
    }
    const writeKey = `${c.key}:${++writeCount}`;
    const content = { html: args.html, text: args.html == null ? args.text : undefined };
    if (envelope) Object.assign(content, { to: envelope.to, cc: envelope.cc });
    for (const field of ['to', 'cc', 'bcc', 'subject']) if (args[field] !== undefined) content[field] = args[field];
    c.setContent(content, { mode: 'replace', by: { name, conversationId: cid }, writeId: writeKey });
    if (cid) writes.set(writeKey, cid);
    refreshDrafts();
    const d = c.getDraft();
    return { ok: true, draft: { key: writeKey, mode: d.mode, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, text: d.text } };
  }
  async function bridge(request) {
    if (expired(request)) return;
    const { requestId, action, args } = request;
    let ok = true;
    let result = null;
    try {
      if (action === 'writeDraft') result = await writeDraft(args || {});
      else if (action === 'getDraft') result = S.composer ? S.composer.getDraft() : null;
      else if (action === 'openMessage') { P.keepFor = args && args.messageId; await ctx.openMessage(args.messageId); result = { ok: true }; }
      else throw Object.assign(new Error(`Unknown request: ${action}`), { code: 'protocol' });
    } catch (err) { ok = false; result = { code: (err && err.code) || 'unknown', detail: String((err && err.message) || err).slice(0, 300) }; }
    api('agentUiReply', requestId, ok, result).catch(() => {});
  }
  const onEvent = ({ type, payload }) => {
    if (type !== 'agent' || !payload) return;
    switch (payload.kind) {
      case 'conversation': return payload.conversation && onConversation(payload.conversation);
      case 'item': return payload.item && onItem(payload);
      case 'delta': return onDelta(payload);
      case 'trim': return onTrim(payload);
      case 'status': return onStatus(payload);
      case 'agents': P.status = payload.status || P.status; return loadAgents();
      case 'ui': return bridge(payload);
      case 'reveal': return reveal(payload.conversationId);
    }
  };
  window.mail.on(onEvent);
  api('agentPanelReady').catch(() => {});
  localizeChrome();
  renderHead();
  buildComposer();
  renderEmpty();
  refreshComposer();
  loadAgents();
  loadSkills();
  watch();
  loadSessions();
  if (ctx.agentOpen()) sync();
  return {
    opened({ focus = false } = {}) {
      sync().catch(() => {}).then(() => watch());
      loadSkills();
      loadModels(currentAgent(), true);
      loadOwnSkills(currentAgent());
      if (focus) chat.focus();
      follow(true);
    },
    closed() { watch(); },
    sync() { refreshDrafts(); return sync(); },
    composerClosed,
    async addEmails(ids) {
      await looking;
      if (!droppable()) return false;
      const { added, had } = addEmails(ids);
      if (!added && had) toast(t('agent.panel.inChatAlready', { count: had }));
      chat.focus();
      return true;
    },
    inputFocused: () => Boolean(chat && chat.el.contains(document.activeElement) && (document.activeElement.isContentEditable || /^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName))),
    inputAvailable: () => Boolean(chat && !chat.el.classList.contains('is-disabled')),
    inputValue: () => (chat ? chat.getValue() : ''),
    relocalize() {
      localizeChrome();
      buildComposer();
      dropLeftOutLine();
      showLeftOut();
      renderHead();
      if (P.conv) renderTranscript(); else renderEmpty();
      refreshComposer();
    }
  };
}
