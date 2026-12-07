import { t, getLocale } from './i18n.js';
import { icons } from './icons.js';
import { hue, initials, toast, fileSize, dialog, esc } from './ui.js';
import { h } from './agent/bui.js';
import { toWire, sendProblem, byteLength, hasAgentKey, withoutAgentKeys } from './chat-text.js';
import { mentionToken, rankMembers } from './mention-match.js';
import { draftSlotKey, attachDraft, detachDraft, draftWritten, sendStarted, sendSettled } from './chat-drafts.js';
import { stagedState, draftFiles } from './chat-model.js';
import { format as formatText, formatForKey, emojiToken, emojiCode } from './chat-format.js';
import { formatBarEl, mountTray, openEmojiPicker, emojiData, withTone, closeEmojiPicker, pickerOpen } from './chat-rich.js';

// Team chat's composer (contract 3.16, 3.17, 5.5). The input holds text nodes and chips (span.ch-chip) only: settle() turns anything else into text.
const DRAFT_DELAY = 500, PICK_LIMIT = 8, HISTORY_MAX = 100, HISTORY_MERGE_MS = 1000;
const HISTORY_MERGING = new Set(['insertText', 'deleteContentBackward', 'deleteContentForward']);
const TIGHT = /^[,.:;!?)]/;
function svg(name) { const tpl = document.createElement('template'); tpl.innerHTML = icons[name] || ''; return tpl.content.firstElementChild; }
const partText = (p) => (typeof p === 'string' ? p : p.label);
const partsText = (parts) => parts.map(partText).join('');
const partLength = (p) => partText(p).length;
const endsWithBreak = (parts) => typeof parts[parts.length - 1] === 'string' && parts[parts.length - 1].endsWith('\n');
function pushPart(out, p) {
  if (typeof p !== 'string') { if (p && p.member && p.label) out.push({ member: p.member, label: p.label }); return; }
  if (!p) return;
  if (typeof out[out.length - 1] === 'string') out[out.length - 1] += p; else out.push(p);
}
function mergedParts(list) { const out = []; for (const p of list) pushPart(out, p); return out; }
const sameParts = (a, b) => a.length === b.length && a.every((p, i) => (typeof p === 'string' ? p === b[i] : typeof b[i] !== 'string' && b[i].member === p.member && b[i].label === p.label));
function cutParts(parts, from, to) {
  const out = [];
  let at = 0;
  for (const p of parts) {
    const len = partLength(p);
    if (typeof p === 'string') {
      const a = Math.max(from, at);
      const b = Math.min(to, at + len);
      if (b > a) out.push(p.slice(a - at, b - at));
    } else if (at >= from && at + len <= to) out.push(p);
    at += len;
  }
  return out;
}
const spliceParts = (parts, start, end, insert) => mergedParts([...cutParts(parts, 0, start), ...insert, ...cutParts(parts, end, Infinity)]);
const normalize = (s) => (typeof s.toWellFormed === 'function' ? s.toWellFormed() : s).replace(/ /g, ' ').replace(/\r\n?/g, '\n');
export function draftOf(parts, files = []) {
  let text = '', bytes = 0;
  const mentions = [];
  for (const p of parts) {
    const s = typeof p === 'string' ? normalize(p) : p.label;
    const n = byteLength(s);
    if (typeof p !== 'string') mentions.push({ actor: p.member, start: bytes, end: bytes + n });
    text += s;
    bytes += n;
  }
  if (!text.trim() && !files.length) return null;
  return files.length ? { text: text.trim() ? text : '', mentions: text.trim() ? mentions : [], attachments: files } : { text, mentions };
}
const draftKey = (d) => (d ? JSON.stringify(d) : '');
const FORMAT_BAR = 'rukoo.chat.formatBar';
function formatBarShown() { try { return localStorage.getItem(FORMAT_BAR) === '1'; } catch (_) { return false; } }
function rememberFormatBar(on) { try { localStorage.setItem(FORMAT_BAR, on ? '1' : '0'); } catch (_) {} }
const fileOf = (s) => ({ id: s.file, name: s.name, type: s.type, size: s.size, ...(s.width ? { width: s.width, height: s.height } : {}), expiresAt: s.expiresAt ?? null, ...(s.agentKey === true ? { agentKey: true } : {}) });
const stagedOfDraft = (f) => ({ stage: `draft:${f.id}`, name: f.name, type: f.type, size: f.size, width: f.width || 0, height: f.height || 0, state: 'ready', loaded: f.size, file: f.id, error: null, thumb: null, expiresAt: f.expiresAt ?? null, agentKey: f.agentKey === true, fromDraft: true });
export function mountChatInput(container, opts = {}) {
  let members = opts.members || (() => []);
  const files = opts.files || null;
  const listId = `ch-suggest-${Math.random().toString(36).slice(2)}`;
  const input = h('div', { class: 'ch-input sel is-empty', contenteditable: 'plaintext-only', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'true', 'aria-haspopup': 'listbox', 'aria-autocomplete': 'list' });
  const limit = h('span', { class: 'ch-limit', role: 'status', hidden: true });
  const send = h('button', { type: 'button', class: 'ch-send', disabled: true }, svg('send'));
  const tool = (id, icon, label) => h('button', { type: 'button', class: 'ch-tb', 'data-ch-compose': id, 'aria-label': label, title: label }, svg(icon));
  const [mentionB, attachB] = [tool('mention', 'at', t('chat.input.mention')), tool('attach', 'clip', t('chat.input.attach'))];
  const [emojiB, formatB] = [tool('emoji', 'smile', t('chat.input.emoji')), tool('format', 'textFormat', t('chat.input.formatting'))];
  emojiB.setAttribute('aria-haspopup', 'dialog');
  emojiB.setAttribute('aria-expanded', 'false');
  const tools = h('div', { class: 'ch-box-tools', role: 'toolbar', 'aria-label': t('chat.input.tools') }, mentionB, attachB, emojiB, formatB);
  let fmt = formatBarEl((kind) => applyFormat(kind));
  fmt.hidden = true;
  const tray = mountTray({ onRemove: (stage) => removeStaged(stage), onRetry: (stage) => retryStaged(stage), errorText: (code) => (files && files.errorText ? files.errorText(code) : t('chat.files.failed')) });
  const box = h('div', { class: 'ch-box' }, tray.el, fmt, input, h('div', { class: 'ch-box-row' }, tools, limit, send));
  const bar = h('div', { class: 'ch-bar', hidden: true });
  container.append(box, bar);
  const state = { caret: 0, composing: false, barKey: null, disposed: false, askingKey: false, sendWhenReady: null, picking: 0 };
  let staged = [], draftOnly = [];
  const sending = new Set();
  const shownStaged = () => [...staged.filter((s) => !sending.has(s.stage)), ...draftOnly.filter((d) => !sending.has(d.stage) && !staged.some((s) => s.file === d.file))];
  const readyFiles = () => stagedState(shownStaged(), false).ready.map(fileOf);
  const fileError = (err) => (files && files.errorText ? files.errorText(err && err.code, err) : t('chat.files.failed'));
  let dismissed = null, spaceAfter = null, pick = null, pickSeq = 0;
  let draftTimer = null, savedDraft = '', loadedKey = '';
  const slotKey = opts.draftKey || draftSlotKey(null, listId, null);
  const history = { list: [{ parts: [], caret: 0 }], at: 0, type: '', last: 0, from: null };
  function setPlaceholder(placeholder, label = placeholder) {
    input.dataset.placeholder = placeholder || '';
    input.setAttribute('aria-label', label || placeholder || '');
    if (placeholder) input.setAttribute('aria-placeholder', placeholder);
    send.setAttribute('aria-label', t('chat.input.send'));
    send.title = t('chat.input.send');
    const labels = [[mentionB, 'chat.input.mention'], [attachB, 'chat.input.attach'], [emojiB, 'chat.input.emoji'], [formatB, 'chat.input.formatting']];
    for (const [b, key] of labels) { b.setAttribute('aria-label', t(key)); b.title = t(key); }
    tools.setAttribute('aria-label', t('chat.input.tools'));
    if (labelled === getLocale()) return;
    labelled = getLocale();
    const next = formatBarEl((kind) => applyFormat(kind));
    next.hidden = fmt.hidden;
    fmt.replaceWith(next);
    fmt = next;
    tray.relabel();
  }
  let labelled = getLocale();
  setPlaceholder(opts.placeholder || '', opts.label || opts.placeholder || '');
  const isChip = (n) => n.nodeType === 1 && n.classList.contains('ch-chip');
  function partsOf(node, out = []) {
    let first = true, block = false;
    for (const n of node.childNodes) {
      const isBlock = n.nodeType === 1 && (n.nodeName === 'DIV' || n.nodeName === 'P');
      if ((isBlock && !first) || (block && !isBlock)) pushPart(out, '\n');
      if (n.nodeType === 3) pushPart(out, n.data);
      else if (isChip(n)) pushPart(out, { member: n.dataset.member, label: n.textContent });
      else if (n.nodeName === 'BR' && n !== node.lastChild) pushPart(out, '\n'); else if (n.nodeType === 1 && n.nodeName !== 'BR') partsOf(n, out);
      first = false;
      block = isBlock;
    }
    return out;
  }
  function current() {
    const parts = partsOf(input);
    const last = input.lastChild;
    if (last && last.nodeType === 3 && last.data.endsWith('\n') && endsWithBreak(parts)) {
      parts[parts.length - 1] = parts[parts.length - 1].slice(0, -1);
      return mergedParts(parts);
    }
    return parts;
  }
  const value = () => partsText(current());
  Object.defineProperty(input, 'value', { get: value }); // Read like a textarea's, for the Electron tests.
  const canonical = () => [...input.childNodes].every((n) => n.nodeType === 3 || isChip(n));
  function offsetAt(node, offset) { const r = document.createRange(); r.setStart(input, 0); r.setEnd(node, offset); return partsText(partsOf(r.cloneContents())).length; }
  function selection() {
    const sel = document.getSelection();
    const len = value().length;
    if (sel && sel.rangeCount && input.contains(sel.anchorNode) && input.contains(sel.focusNode)) {
      const anchor = Math.min(offsetAt(sel.anchorNode, sel.anchorOffset), len);
      const focus = Math.min(offsetAt(sel.focusNode, sel.focusOffset), len);
      state.caret = Math.min(anchor, focus);
      state.selEnd = Math.max(anchor, focus);
      return { start: state.caret, end: state.selEnd, anchor, focus };
    }
    const at = Math.min(state.caret, len);
    const end = Math.max(at, Math.min(state.selEnd ?? at, len));
    return { start: at, end, anchor: at, focus: end };
  }
  function pointAt(at) {
    let left = at;
    const nodes = input.childNodes;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const len = n.nodeType === 3 ? n.data.length : isChip(n) ? n.textContent.length : 0;
      if (left <= len) return n.nodeType === 3 ? [n, left] : [input, left === 0 ? i : i + 1];
      left -= len;
    }
    return [input, nodes.length];
  }
  const placeSelection = (anchor, focus = anchor) => document.getSelection().setBaseAndExtent(...pointAt(anchor), ...pointAt(focus));
  const chipEl = (p) => h('span', { class: 'ch-chip', contenteditable: 'false', 'data-member': p.member, text: p.label });
  function render(parts, anchor, focus = anchor) {
    const sel = document.getSelection();
    const mine = document.activeElement === input || Boolean(sel && sel.rangeCount && input.contains(sel.anchorNode));
    const nodes = parts.map((p) => (typeof p === 'string' ? document.createTextNode(p) : chipEl(p)));
    if (endsWithBreak(parts)) nodes[nodes.length - 1].appendData('\n');
    input.replaceChildren(...nodes);
    const len = partsText(parts).length;
    const clamp = (x) => Math.max(0, Math.min(x, len));
    state.caret = Math.min(clamp(anchor), clamp(focus));
    if (mine) placeSelection(clamp(anchor), clamp(focus));
    input.classList.toggle('is-empty', !parts.length);
  }
  function record(type = '') {
    const snap = { parts: current(), caret: selection().start };
    const top = history.list[history.at];
    const from = history.from;
    history.from = null;
    if (sameParts(top.parts, snap.parts)) return void (top.caret = snap.caret);
    const now = Date.now();
    const merge = HISTORY_MERGING.has(type) && type === history.type && from === top.caret && now - history.last < HISTORY_MERGE_MS && history.at > 0;
    history.list.length = history.at + 1;
    if (merge) history.list[history.at] = snap;
    else { history.list.push(snap); history.at += 1; if (history.list.length > HISTORY_MAX) { history.list.shift(); history.at -= 1; } }
    history.type = type;
    history.last = now;
  }
  function resetHistory() { Object.assign(history, { list: [{ parts: current(), caret: state.caret }], at: 0, type: '' }); }
  function undo(step) {
    const i = history.at + step;
    if (i < 0 || i >= history.list.length) return;
    Object.assign(history, { at: i, type: '' });
    render(history.list[i].parts, history.list[i].caret);
    changed();
  }
  function settle(type) {
    if (!canonical()) { const { anchor, focus } = selection(); render(current(), anchor, focus); } else input.classList.toggle('is-empty', !current().length);
    record(type);
  }
  function insert(list, type) {
    const { start, end } = selection();
    render(spliceParts(current(), start, end, list), start + list.map(partText).join('').length);
    record(type);
    changed();
  }
  function replaceRange(start, end, text, type) { render(spliceParts(current(), start, end, [text]), start + text.length); record(type); }
  function updateSend() {
    const wire = toWire(current());
    const problem = sendProblem(wire);
    const fs = stagedState(shownStaged(), Boolean(wire.text));
    const text = problem === 'tooLong' ? t('chat.input.tooLong') : problem === 'tooManyMentions' ? t('chat.input.tooManyMentions') : '';
    if (limit.textContent !== text) limit.textContent = text;
    limit.hidden = !text;
    send.disabled = Boolean(problem && !(problem === 'empty' && fs.ready.length)) || !fs.canSend;
    send.title = fs.busy.length ? t('chat.input.sendWaitsFiles') : t('chat.input.send');
    input.classList.toggle('is-empty', !current().length);
  }
  function scheduleDraft() { clearTimeout(draftTimer); draftTimer = setTimeout(flushDraft, DRAFT_DELAY); }
  function flushDraft() {
    clearTimeout(draftTimer);
    draftTimer = null;
    const parts = current();
    const d = draftOf(parts, readyFiles());
    if (draftKey(d) === savedDraft) return;
    writeDraft(d ? parts : null);
  }
  function writeDraft(parts) {
    const d = parts ? draftOf(parts, readyFiles()) : null;
    savedDraft = draftKey(d);
    draftWritten(slotKey, d && d.text ? parts : null);
    if (opts.onDraft) opts.onDraft(d);
  }
  function changed() { updateSend(); scheduleDraft(); updatePicker(); keepOrDropSend(); }
  function submit({ keyChecked = false } = {}) { // The input empties at once; chat-drafts.js sendSettled reconciles the answer, so a refused text is never lost.
    if (state.composing || state.disposed || state.askingKey) return;
    const parts = current();
    const wire = toWire(parts);
    const fs = stagedState(shownStaged(), Boolean(wire.text));
    const problem = sendProblem(wire);
    if ((problem && !(problem === 'empty' && fs.ready.length)) || !fs.canSend) return updateSend();
    state.sendWhenReady = null;
    if (!keyChecked) {
      const inFiles = fs.ready.filter((s) => s.agentKey === true);
      const inText = hasAgentKey(wire.text);
      if (inText || inFiles.length) return void askAboutKey(inText, inFiles);
    }
    wire.attachments = fs.ids;
    const took = fs.ready.map((s) => s.stage);
    for (const s of took) sending.add(s);
    const fromDraft = draftOnly;
    draftOnly = [];
    tray.set(shownStaged());
    const caret = selection().start;
    closePicker();
    render([], 0);
    resetHistory();
    spaceAfter = null;
    clearTimeout(draftTimer);
    draftTimer = null;
    savedDraft = loadedKey = '';
    updateSend();
    const ticket = sendStarted(slotKey, { from: live, caret });
    const save = (p) => opts.onDraft && opts.onDraft(p ? draftOf(mergedParts(p), readyFiles()) : null);
    Promise.resolve() .then(() => opts.onSend && opts.onSend(wire)) .then(() => {
        sendSettled(ticket, true, parts, save);
        setTimeout(() => { for (const s of took) if (!staged.some((x) => x.stage === s)) sending.delete(s); }, 0);
      }, () => {
        for (const s of took) sending.delete(s);
        if (!state.disposed) { draftOnly = [...fromDraft, ...draftOnly]; tray.set(shownStaged()); updateSend(); }
        sendSettled(ticket, false, parts, save);
      });
  }
  async function askAboutKey(inText, inFiles) {
    state.askingKey = true;
    let choice = null;
    try { choice = await keyDialog(inText, inFiles.map((s) => s.name)); } finally { state.askingKey = false; }
    if (state.disposed) return;
    if (choice === 'send') return submit({ keyChecked: true });
    if (choice !== 'remove') return input.focus({ preventScroll: true });
    if (inText) { render(withoutAgentKeys(current()), selection().start); record('keyRemoved'); changed(); }
    if (!inFiles.length) return submit();
    state.sendWhenReady = keyOutDraft(new Set(inFiles.map((s) => s.stage)));
    let failed = null;
    for (const s of inFiles) {
      if (!files || !files.redact || !staged.some((x) => x.stage === s.stage)) { failed = { file: s, err: { code: 'file_gone' } }; break; }
      try {
        const next = await files.redact(s.stage);
        if (state.disposed) return;
        if (next && next.stage) staged = staged.map((x) => (x.stage === next.stage ? next : x));
      } catch (err) { failed = { file: s, err }; break; }
    }
    if (state.disposed) return;
    tray.set(shownStaged());
    updateSend();
    if (failed) {
      state.sendWhenReady = null;
      const code = failed.err && failed.err.code;
      const file = `“${failed.file.name}”`;
      toast(code === 'file_gone' ? t('chat.input.keyFileGone', { file }) : code === 'file_changed' ? t('chat.input.keyFileChanged', { file }) : fileError(failed.err), 8000);
      return input.focus({ preventScroll: true });
    }
    toast(t('chat.input.keyOutWaiting'), 5000);
    sendIfReady();
  }
  const fileKeys = (redacted) => shownStaged().map((s) => (redacted.has(s.stage) || !s.file ? `s:${s.stage}` : `f:${s.file}`)).sort().join('\n');
  const keyOutDraft = (redacted) => ({ parts: JSON.stringify(current()), files: fileKeys(redacted), redacted });
  const draftHolds = (p) => Boolean(p) && p.parts === JSON.stringify(current()) && p.files === fileKeys(p.redacted);
  function dropSend() { if (!state.sendWhenReady || state.disposed) return; state.sendWhenReady = null; toast(t('chat.input.keyOutStopped'), 6000); }
  function keepOrDropSend() { if (state.sendWhenReady && !draftHolds(state.sendWhenReady)) dropSend(); }
  function sendIfReady() {
    if (!state.sendWhenReady || state.disposed || state.picking) return;
    if (!draftHolds(state.sendWhenReady)) return keepOrDropSend();
    const shown = shownStaged();
    const fs = stagedState(shown, Boolean(toWire(current()).text));
    if (fs.failed.length) return void (state.sendWhenReady = null);
    if (fs.busy.length) return;
    const { redacted } = state.sendWhenReady;
    if (shown.some((s) => redacted.has(s.stage) && (s.state !== 'ready' || s.agentKey === true))) return;
    submit();
  }
  function keyDialog(inText, names) {
    const list = names.map((n) => `“${n}”`).join(', ');
    const where = inText && names.length ? t('chat.input.keyInBoth', { files: list, count: names.length }) : inText ? t('chat.input.keyInText') : t('chat.input.keyInFiles', { files: list, count: names.length });
    const buttons = [{ label: t('common.actions.cancel'), value: null }, { label: t('chat.input.keySendAnyway'), value: 'send' }, { label: t('chat.input.keyRemove'), value: 'remove', primary: true }];
    return dialog({ title: t('chat.input.keyTitle'), body: `<p>${esc(where)}</p><p>${esc(t('chat.input.keyBody'))}</p>`, buttons });
  }
  const filesOn = () => Boolean(files) && files.enabled();
  const showTray = () => { tray.set(shownStaged()); updateSend(); };
  function setStaged(list) {
    if (state.disposed) return;
    const before = draftKey(draftOf([], readyFiles()));
    staged = (Array.isArray(list) ? list : []).filter((s) => s && s.stage);
    for (const s of [...sending]) if (!s.startsWith('draft:') && !staged.some((x) => x.stage === s)) sending.delete(s);
    draftOnly = draftOnly.filter((d) => !staged.some((s) => s.file === d.file));
    showTray();
    if (draftKey(draftOf([], readyFiles())) !== before) scheduleDraft();
    keepOrDropSend();
    sendIfReady();
  }
  function setDraftFiles(list, dropped = 0) {
    if (state.disposed) return;
    const { kept, expired } = draftFiles(list);
    draftOnly = kept.filter((f) => !staged.some((s) => s.file === f.id)).map(stagedOfDraft);
    showTray();
    const gone = expired + (Number(dropped) || 0);
    if (gone) toast(t('chat.files.draftExpired', { count: gone }), 6000);
    if (expired) scheduleDraft();
  }
  async function attachFiles(list) {
    if (!filesOn() || state.disposed) return;
    const max = files.maxBytes ? files.maxBytes() : null;
    const room = Math.max(0, 10 - shownStaged().length);
    const take = [...(list || [])].slice(0, room);
    if ((list || []).length > room) toast(t('chat.files.tooMany', { count: 10 }), 5000);
    for (const f of take) {
      const size = Number(f.size) || 0;
      if (max && size > max) { toast(t('chat.files.tooLarge', { name: f.name || '', size: fileSize(max) }), 6000); continue; }
      dropSend();
      let source;
      try {
        source = f.path ? { path: f.path } : { name: f.name || 'file', type: f.type || 'application/octet-stream', bytes: new Uint8Array(await f.arrayBuffer()) };
      } catch (_) { toast(t('chat.files.unreadable', { name: f.name || '' }), 5000); continue; }
      if (state.disposed) return;
      try {
        const s = await files.stage(source);
        if (s && s.stage && !staged.some((x) => x.stage === s.stage)) { staged = [...staged, s]; showTray(); keepOrDropSend(); }
      } catch (err) { toast(fileError(err), 6000); }
    }
  }
  function removeStaged(stage) {
    const i = shownStaged().findIndex((s) => s.stage === stage);
    if (stage.startsWith('draft:')) draftOnly = draftOnly.filter((d) => d.stage !== stage);
    else { staged = staged.filter((s) => s.stage !== stage); if (files) Promise.resolve(files.unstage(stage)).catch(() => {}); }
    showTray();
    scheduleDraft();
    keepOrDropSend();
    const next = tray.el.querySelectorAll('.ch-tray-x')[Math.min(i, shownStaged().length - 1)];
    if (next) next.focus({ preventScroll: true }); else input.focus({ preventScroll: true });
  }
  async function retryStaged(stage) {
    if (!files) return;
    try {
      const s = await files.retry(stage);
      if (s && s.stage) { staged = staged.map((x) => (x.stage === s.stage ? s : x)); showTray(); }
    } catch (err) { toast(fileError(err), 6000); }
  }
  async function pickFiles() {
    if (!filesOn()) return;
    state.picking += 1;
    try {
      let list;
      try { list = (await files.pick()) || []; } catch (err) { toast(fileError(err), 6000); return; }
      if (!list.length) return;
      input.focus({ preventScroll: true });
      await attachFiles(list);
    } finally { state.picking -= 1; sendIfReady(); }
  }
  function refreshCaps() { attachB.hidden = !filesOn(); }
  function applyFormat(kind) {
    if (state.disposed || !bar.hidden) return;
    if (document.activeElement !== input) {
      input.focus({ preventScroll: true });
      placeSelection(Math.min(state.caret, value().length), Math.min(state.selEnd ?? state.caret, value().length));
    }
    const sel = selection();
    const parts = current();
    const res = formatText(kind, partsText(parts), sel.start, sel.end);
    if (!res) return;
    let next = parts;
    for (const e of res.edits) next = spliceParts(next, e.at, e.at + (e.del || 0), e.ins ? [e.ins] : []);
    render(next, res.start, res.end);
    record('format');
    changed();
  }
  function toggleFormatBar(on = fmt.hidden) {
    fmt.hidden = !on;
    formatB.setAttribute('aria-pressed', String(on));
    formatB.classList.toggle('on', on);
    rememberFormatBar(on);
  }
  function insertAt(text, sel) {
    if (state.disposed) return;
    input.focus({ preventScroll: true });
    const len = value().length;
    replaceRange(Math.min(sel.start, len), Math.min(sel.end, len), text, 'emoji');
    changed();
  }
  function openEmoji() {
    if (!bar.hidden) return;
    const sel = selection();
    openEmojiPicker({ anchor: emojiB, label: t('chat.emoji.composerLabel'), onPick: (char) => insertAt(char, sel) });
  }
  function startMention() {
    if (!bar.hidden) return;
    input.focus({ preventScroll: true });
    const { start, end } = selection();
    const before = value().slice(0, start);
    replaceRange(start, end, before && !/\s$/.test(before) ? ' @' : '@', 'insertText');
    changed();
  }
  mentionB.addEventListener('mousedown', (e) => e.preventDefault());
  formatB.addEventListener('mousedown', (e) => e.preventDefault());
  mentionB.addEventListener('click', () => startMention());
  attachB.addEventListener('click', () => pickFiles());
  emojiB.addEventListener('click', () => openEmoji());
  formatB.addEventListener('click', () => { toggleFormatBar(); input.focus({ preventScroll: true }); });
  toggleFormatBar(formatBarShown());
  refreshCaps();
  const live = {
    takeBack(sent, ticket) {
      const since = current();
      if (loadedKey && loadedKey === draftKey(draftOf(sent)) && partsText(since).startsWith(partsText(sent))) return;
      const back = since.length ? mergedParts([...sent, '\n', ...since]) : mergedParts(sent);
      render(back, since.length || !ticket || ticket.from !== live ? partsText(back).length : ticket.caret);
      resetHistory();
      changed();
    },
    dropSent(sent) {
      const key = draftKey(draftOf(sent));
      if (!key || savedDraft !== key) return;
      savedDraft = '';
      if (draftKey(draftOf(current())) === key) setParts([]); else scheduleDraft();
    }
  };
  attachDraft(slotKey, live);
  function deleteChip(forward) {
    const { start, end } = selection();
    if (start !== end) return false;
    const parts = current();
    let at = 0;
    for (const p of parts) {
      const len = partLength(p);
      if (typeof p !== 'string' && ((!forward && at + len === start) || (forward && at === start))) {
        render(spliceParts(parts, at, at + len, []), at);
        record('chip');
        changed();
        return true;
      }
      at += len;
    }
    return false;
  }
  function caretNode() {
    const sel = document.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const node = sel.anchorNode;
    return node && node.nodeType === 3 && node.parentNode === input ? { node, offset: sel.anchorOffset } : null;
  }
  function caretToken() {
    const c = caretNode();
    if (!c) return null;
    const prev = c.node.previousSibling;
    const before = prev ? (prev.nodeType === 3 ? prev.data : prev.textContent || '').slice(-1) : '';
    const tok = mentionToken(c.node.data.slice(0, c.offset), before);
    return tok ? { kind: 'mention', node: c.node, start: tok.start, end: c.offset, query: tok.query, at: offsetAt(c.node, tok.start) } : null;
  }
  function emojiCaret() {
    const c = caretNode();
    const tok = c && emojiToken(c.node.data.slice(0, c.offset));
    return tok ? { kind: 'emoji', node: c.node, start: tok.start, end: c.offset, query: tok.query, at: offsetAt(c.node, tok.start) } : null;
  }
  const anyToken = () => caretToken() || emojiCaret();
  let emojiLoaded = null;
  let tone = 0;
  function tryShortcode() {
    if (!emojiLoaded) return false;
    const c = caretNode();
    if (!c) return false;
    const tok = emojiCode(c.node.data.slice(0, c.offset));
    const e = tok && emojiLoaded.byShortcode(tok.code);
    if (!e) return false;
    replaceRange(offsetAt(c.node, tok.start), offsetAt(c.node, c.offset), withTone(e, tone), 'emoji');
    return true;
  }
  function closePicker() {
    pickSeq++;
    if (!pick) return;
    pick.box.remove();
    pick = null;
    input.removeAttribute('aria-controls');
    input.removeAttribute('aria-activedescendant');
    input.setAttribute('aria-expanded', 'false');
  }
  const optionId = (i) => `${listId}-${i}`;
  function setActive(i) {
    if (!pick) return;
    pick.active = i;
    const list = pick.list;
    list.querySelectorAll('[role="option"]').forEach((el, j) => {
      el.classList.toggle('active', j === i);
      el.setAttribute('aria-selected', String(j === i));
      if (j !== i) return;
      if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop;
      else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight;
    });
    if (pick.hits.length) input.setAttribute('aria-activedescendant', optionId(i)); else input.removeAttribute('aria-activedescendant');
  }
  function screenRoom() {
    const titlebar = document.querySelector('.titlebar');
    return { top: Math.max(8, titlebar ? titlebar.getBoundingClientRect().bottom + 4 : 0), bottom: window.innerHeight - 8 };
  }
  function place() { // Clear of the whole card (RUK-310), or at the @ when the card leaves no room for one whole option; kept there for this @.
    if (!pick) return;
    const tok = pick.kind === 'emoji' ? emojiCaret() : caretToken();
    if (!tok) return closePicker();
    const r = document.createRange();
    r.setStart(tok.node, tok.start);
    r.setEnd(tok.node, Math.min(tok.start + 1, tok.node.length));
    const at = r.getBoundingClientRect();
    const view = input.getBoundingClientRect();
    if (at.bottom < view.top || at.top > view.bottom) return closePicker();
    const { box: el } = pick;
    const width = Math.min(320, window.innerWidth - 16);
    el.style.width = `${width}px`;
    el.style.left = `${Math.max(8, Math.min(at.left - 10, window.innerWidth - width - 8))}px`;
    el.style.maxHeight = '';
    const full = el.offsetHeight;
    const edge = screenRoom();
    const first = pick.list.firstElementChild;
    const one = Math.min(full, edge.bottom - edge.top, (first ? first.offsetHeight : 0) + full - pick.list.offsetHeight);
    const roomAround = (rect) => ({ above: rect.top - 6 - edge.top, below: edge.bottom - (rect.bottom + 6) });
    const card = box.getBoundingClientRect();
    const cardAt = `${Math.round(card.top)}:${Math.round(card.bottom)}`;
    const byCard = roomAround(card);
    const kept = pick.anchor && pick.anchor.at === pick.at && pick.anchor.card === cardAt ? pick.anchor.caret : null;
    const caret = kept ?? Math.max(byCard.above, byCard.below) < one;
    pick.anchor = { at: pick.at, card: cardAt, caret };
    const anchor = caret ? at : card;
    const room = caret ? roomAround(at) : byCard;
    const down = room.below >= room.above;
    const height = Math.min(full, Math.max(one, down ? room.below : room.above));
    el.style.maxHeight = `${height}px`;
    el.style.top = `${Math.max(edge.top, down ? Math.min(anchor.bottom + 6, edge.bottom - height) : anchor.top - 6 - height)}px`;
    el.style.transformOrigin = down ? 'top left' : 'bottom left';
  }
  const cardSize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => pick && place()) : null;
  cardSize?.observe(box);
  function drawPicker(tok, hits, kind = 'mention') {
    const was = pick && pick.hits[pick.active] ? pick.hits[pick.active].id : null;
    if (!pick) {
      const el = h('div', { class: `suggest mention-suggest ch-suggest${kind === 'emoji' ? ' is-emoji' : ''}` });
      const list = h('div', { class: 'mention-list', role: 'listbox', id: listId });
      el.append(list);
      el.addEventListener('mousedown', (e) => e.preventDefault());
      const optionOf = (e) => { const o = e.target.closest('[role="option"]'); return o && pick && o.dataset.i !== undefined ? Number(o.dataset.i) : null; };
      list.addEventListener('click', (e) => { const i = optionOf(e); if (i !== null && pick.hits[i]) choose(pick.hits[i]); });
      list.addEventListener('mousemove', (e) => { const i = optionOf(e); if (i !== null && i !== pick.active) setActive(i); });
      document.body.append(el);
      pick = { box: el, list, at: tok.at, hits, active: 0, kind };
      input.setAttribute('aria-controls', listId);
      input.setAttribute('aria-expanded', 'true');
    }
    pick.at = tok.at;
    pick.hits = hits;
    pick.list.setAttribute('aria-label', kind === 'emoji' ? t('chat.emoji.completion') : t('chat.mentions.label'));
    pick.list.textContent = '';
    if (kind === 'emoji') {
      hits.forEach((hit, i) => {
        const code = hit.emoji.shortcodes && hit.emoji.shortcodes[0] ? `:${hit.emoji.shortcodes[0]}:` : '';
        pick.list.append(h('div', { role: 'option', id: optionId(i), 'data-i': String(i), 'aria-selected': 'false', 'aria-label': hit.emoji.label || hit.char },
          h('span', { class: 'ch-suggest-emoji', 'aria-hidden': 'true', text: hit.char }),
          h('span', { class: 'mention-who' }, h('span', { class: 'mention-name', text: code || hit.emoji.label || '' })),
          code ? h('span', { class: 'mention-tag ch-suggest-label', text: hit.emoji.label || '' }) : null));
      });
    } else {
      if (!hits.length) pick.list.append(h('div', { class: 'ch-suggest-none', role: 'option', 'aria-disabled': 'true', 'aria-selected': 'false', text: t('chat.mentions.none') }));
      hits.forEach((m, i) => {
        const agent = m.kind === 'agent';
        const av = h('span', { class: `avatar mention-avatar${agent ? ' is-agent' : ''}`, 'aria-hidden': 'true', text: initials({ name: m.name }) });
        av.style.setProperty('--h', String(hue(m.id)));
        const who = h('span', { class: 'mention-who' }, h('span', { class: 'mention-name', text: m.name }));
        if (agent && m.note) who.append(h('span', { class: 'mention-note', text: m.note }));
        const o = h('div', { role: 'option', id: optionId(i), 'data-i': String(i), 'data-member': m.id, 'aria-selected': 'false' }, av, who);
        if (agent) o.append(h('span', { class: 'mention-tag', text: t('chat.roles.agent') }));
        else if (m.role === 'guest') o.append(h('span', { class: 'mention-tag', text: t('chat.roles.guest') }));
        pick.list.append(o);
      });
    }
    const keep = was ? hits.findIndex((m) => m.id === was) : -1;
    setActive(keep >= 0 ? keep : 0);
    place();
  }
  async function updatePicker() {
    const tok = state.composing || !bar.hidden ? null : anyToken();
    if (!tok) dismissed = null;
    if (!tok || tok.at === dismissed) return closePicker();
    if (pick && pick.kind !== tok.kind) closePicker();
    if (tok.kind === 'emoji') return updateEmojiPicker(tok);
    const mine = ++pickSeq;
    let list = [];
    try { list = (await members()) || []; } catch (_) { list = []; }
    if (mine !== pickSeq || state.disposed) return;
    const now = caretToken();
    if (!now || now.at !== tok.at) return closePicker();
    drawPicker(now, rankMembers({ query: now.query, members: list, recent: opts.recent ? opts.recent() : [], limit: PICK_LIMIT }));
  }
  async function updateEmojiPicker(tok) {
    const mine = ++pickSeq;
    let res;
    try { res = await emojiData(); } catch (_) { return closePicker(); }
    if (mine !== pickSeq || state.disposed) return;
    emojiLoaded = res.data;
    try { tone = Math.max(0, Math.min(5, Number(res.recent.skinTone()) || 0)); } catch (_) { tone = 0; }
    const now = emojiCaret();
    if (!now || now.at !== tok.at) return closePicker();
    const hits = (res.data.search(now.query, PICK_LIMIT) || []).map((e) => ({ id: e.char, emoji: e, char: withTone(e, tone), recent: res.recent }));
    if (!hits.length) return closePicker();
    drawPicker(now, hits, 'emoji');
  }
  const choose = (hit) => (pick && pick.kind === 'emoji' ? chooseEmoji(hit) : chooseMember(hit));
  function chooseEmoji(hit) {
    const tok = emojiCaret();
    closePicker();
    if (!tok || !hit) return;
    const start = tok.at;
    const end = offsetAt(tok.node, tok.end);
    render(spliceParts(current(), start, end, [hit.char]), start + hit.char.length);
    try { hit.recent.useEmoji(hit.char); } catch (_) {}
    record('emoji');
    updateSend();
    scheduleDraft();
  }
  function chooseMember(member) {
    const tok = caretToken();
    closePicker();
    if (!tok || !member) return;
    const start = tok.at;
    const end = offsetAt(tok.node, tok.end);
    const parts = current();
    const label = `@${String(member.name || '').trim()}`;
    const spaced = /^\s/.test(partsText(parts).slice(end));
    render(spliceParts(parts, start, end, spaced ? [{ member: member.id, label }] : [{ member: member.id, label }, ' ']), start + label.length + 1);
    spaceAfter = spaced ? null : start + label.length + 1;
    record('pick');
    updateSend();
    scheduleDraft();
  }
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  input.addEventListener('compositionstart', () => { state.composing = true; closePicker(); });
  input.addEventListener('compositionend', () => { state.composing = false; settle('insertText'); changed(); });
  input.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') { e.preventDefault(); return undo(e.inputType === 'historyUndo' ? -1 : 1); }
    const { start, end } = selection();
    history.from = start === end ? start : null;
    const s = spaceAfter;
    spaceAfter = null;
    if (s === null || e.inputType !== 'insertText' || !TIGHT.test(e.data || '') || start !== end || start !== s) return;
    const parts = current();
    if (partsText(parts)[s - 1] !== ' ') return;
    e.preventDefault();
    render(spliceParts(parts, s - 1, s, [e.data]), s - 1 + e.data.length);
    record('insertText');
    changed();
  });
  input.addEventListener('input', (e) => {
    if (state.composing || e.isComposing) return;
    settle(e.inputType);
    if (e.inputType === 'insertText' && e.data === ':') tryShortcode();
    changed();
  });
  input.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData ? e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n') : '';
    if (text) return insert([text], 'paste');
    const list = e.clipboardData ? [...e.clipboardData.files] : [];
    if (list.length && filesOn()) attachFiles(list);
  });
  input.addEventListener('drop', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === 'z' || key === 'y')) { e.preventDefault(); return undo(key === 'y' || e.shiftKey ? 1 : -1); }
    const kind = formatForKey(e);
    if (kind) { stop(e); return applyFormat(kind); }
    if (pick) {
      const n = pick.hits.length;
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) { stop(e); return setActive((pick.active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n); }
      if (((e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) || (e.key === 'Tab' && !e.shiftKey)) && n) {
        stop(e);
        return void choose(pick.hits[pick.active]);
      }
      if (e.key === 'Escape') { stop(e); dismissed = pick.at; return closePicker(); }
    }
    if (e.key === 'Enter' && !e.altKey) { stop(e); if (e.shiftKey && !e.ctrlKey && !e.metaKey) insert(['\n'], 'insertLineBreak'); else submit(); return; }
    if (e.key === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.altKey) { if (opts.onEscape && opts.onEscape()) stop(e); return; }
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.metaKey && deleteChip(e.key === 'Delete')) e.preventDefault();
  });
  input.addEventListener('blur', () => { selection(); closePicker(); });
  input.addEventListener('click', () => updatePicker());
  const onSelection = () => {
    if (!pick || document.activeElement !== input) return;
    const tok = pick.kind === 'emoji' ? emojiCaret() : caretToken();
    if (!tok || tok.at !== pick.at) return closePicker();
    updatePicker();
  };
  document.addEventListener('selectionchange', onSelection);
  const onResize = () => closePicker();
  window.addEventListener('resize', onResize);
  const onUnload = () => { if (draftTimer) flushDraft(); };
  window.addEventListener('beforeunload', onUnload);
  input.addEventListener('scroll', () => place(), { passive: true });
  send.addEventListener('click', () => { submit(); input.focus({ preventScroll: true }); });
  function setParts(parts, { dirty = false } = {}) {
    const list = mergedParts(parts || []);
    render(list, partsText(list).length);
    resetHistory();
    if (dirty) scheduleDraft(); else { loadedKey = draftKey(draftOf(list)); savedDraft = draftKey(draftOf(list, readyFiles())); }
    updateSend();
  }
  function setBar(b) {
    const key = b ? JSON.stringify([b.icon, b.text, (b.actions || []).map((a) => [a.id, a.label])]) : null;
    if (key === state.barKey) return;
    const hadFocus = box.contains(document.activeElement) || bar.contains(document.activeElement);
    state.barKey = key;
    closePicker();
    bar.textContent = '';
    box.hidden = Boolean(b);
    bar.hidden = !b;
    if (!b) { if (hadFocus) input.focus({ preventScroll: true }); return; }
    bar.append(h('span', { class: 'ch-bar-ic', 'aria-hidden': 'true' }, svg(b.icon || 'info')), h('span', { class: 'ch-bar-text', role: 'status', text: b.text }));
    if (b.actions && b.actions.length) {
      const row = h('span', { class: 'ch-bar-actions' });
      for (const a of b.actions) row.append(h('button', { type: 'button', class: `btn ${a.primary ? 'primary' : 'secondary'} sm`, 'data-ch-bar': a.id, text: a.label, onClick: () => a.run() }));
      bar.append(row);
    }
    if (hadFocus) (bar.querySelector('button') || null)?.focus({ preventScroll: true });
  }
  if (opts.parts && opts.parts.length) setParts(opts.parts); else updateSend();
  return {
    el: box, input, bar, parts: current, setParts, setBar, setPlaceholder, setStaged, setDraftFiles, attachFiles, refreshCaps, flush: flushDraft,
    focus() {
      if (!bar.hidden) return bar.querySelector('button')?.focus({ preventScroll: true });
      if (document.activeElement === input) return;
      input.focus({ preventScroll: true });
      placeSelection(Math.min(state.caret, value().length));
    },
    hasFocus: () => document.activeElement === input,
    staged: () => shownStaged(),
    setMembers(fn) { members = typeof fn === 'function' ? fn : () => fn || []; },
    refreshMembers() { if (pick && !state.disposed) updatePicker(); },
    dispose() {
      if (state.disposed) return;
      if (draftTimer) flushDraft();
      state.disposed = true;
      detachDraft(slotKey, live);
      cardSize?.disconnect();
      closePicker();
      if (pickerOpen()) closeEmojiPicker({ refocus: false });
      document.removeEventListener('selectionchange', onSelection);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('beforeunload', onUnload);
      box.remove();
      bar.remove();
    }
  };
}
