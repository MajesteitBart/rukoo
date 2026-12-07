import { t, getLocale } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, toast, showMenu, closeMenu, menuOpen, dialog, confirmDialog, KEEP_OPEN, segmented, setSegmented } from './ui.js';
import { fold, sleep, cancelButton, closeButton, showError, clearErrors, setBusy, enterSubmits, copyText } from './dom.js';
import {
  displayName, onlyOwner, sharedManaged, soleManager, successors, handOverReady, SUCCESSOR_SEARCH_FROM, dmPicker, addPeopleEmpty, inviteGrant, inviteRowChannels, isAgent, isPerson, agentAnswersText,
  agentNote, agentFormAnswers, agentFormReady, AGENT_CHOSEN_MAX, canAddAgent, canRemoveAgent, canManageAgent, canRenewAgentKey, mayTakeAgents, agentsLeavingWith, leavingAgentsText
} from './chat-model.js';
import { runnerChoices, askedRunnerChoices, runnerConfig, runnerText, runnerEnv, agentSeenText, sinceText, runStateText, ranElsewhere, useName, agentCopies, copiedSettings, PLACEHOLDER_BACKEND, OWN_PROGRAM, RUNNER_COMMAND, RUNNER_URL, KEY_MASK, keepsTools } from './chat-agents.js';
import { seenOf, loadSeen, rememberAgents, forgetSeen } from './chat-agent-seen.js';
import { loadRuns, runsNow, runOf, onRuns } from './chat-agent-runs.js';
let K = null; // Team chat's dialogs (desktop-ui 6). chat.js passes them what they need through bindDialogs(kit); this module never imports chat.js.
export function bindDialogs(kit) { K = kit; }
// ---------- helpers ---------- 1 to 80 characters on one line, as the server takes names (contract 3.16).
export const nameOk = (s) => { const v = String(s || '').trim(); return v.length > 0 && [...v].length <= 80 && !/[\r\n]/.test(v); };
const collator = () => new Intl.Collator(getLocale(), { sensitivity: 'base', numeric: true });
const dateTime = (ms) => (Number.isFinite(ms) ? new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms)) : '');
const nameOf = (id) => displayName(K.CH.members.get(id), t);
const isAdmin = () => ['owner', 'admin'].includes(K.myRole());
const wsName = () => K.summary()?.name || K.CH.view?.ws?.name || '';
const roleText = (role) => t(`chat.roles.${['owner', 'admin', 'member', 'guest', 'manager'].includes(role) ? role : 'member'}`);
const activeMembers = () => [...K.CH.members.values()].filter((m) => m.state === 'active');
const channelIcon = (c) => (c.archived ? icons.archive : c.visibility === 'private' ? icons.lock : icons.hash);
const agentsOn = () => Boolean(K.caps && K.caps().has('agents'));
export const sponsorsHere = (room) =>
  agentsOn() && Boolean(room) && room.kind === 'channel' && !room.archived && room.visibility === 'workspace' && activeMembers().some((m) => isAgent(m) && m.agent?.sponsor === K.me());
const WEB = window.mail?.platform === 'web';
const listFormat = () => new Intl.ListFormat(getLocale(), { type: 'conjunction' });
const agentTag = () => `<span class="ch-tag ch-agent-tag">${esc(t('chat.roles.agent'))}</span>`;
const guestTag = () => `<span class="ch-tag">${esc(t('chat.roles.guest'))}</span>`;
const byName = (a, b) => collator().compare(displayName(a, t), displayName(b, t));
const agentLine = (m) => agentNote(m, { members: K.CH.members, t, listFormat: listFormat() });
const seesAgents = () => { if (agentsOn() && !K.isGuest()) return true; forgetSeen(K.CH.ws); return false; };
const seenLine = (id, lastSeen = seenOf(K.CH.ws, id)) => (seesAgents() ? agentSeenText(lastSeen, { t, locale: getLocale() }) : '');
const personName = (m, label) => {
  const note = isAgent(m) ? [agentLine(m), seenLine(m.id)].filter(Boolean).join(' · ') : null;
  return note ? `<span class="ch-agent-text"><span class="ch-person-name">${esc(label)}</span><span class="ch-agent-meta">${esc(note)}</span></span>` : `<span class="ch-person-name">${esc(label)}</span>`;
};
const errLine = (field = '') => `<p class="error" data-error="${field}" hidden></p>`;
const WAIT = '<li class="ch-invites-wait"><span class="spinner"></span></li>';
const NONE = () => `<li class="ch-browse-none">${esc(t('chat.new.none'))}</li>`;
const searchInput = (name, label = t('chat.members.search'), more = '') => `<input type="search" class="ch-search${more}" name="${name}" placeholder="${esc(label)}" aria-label="${esc(label)}" autocomplete="off" spellcheck="false"/>`;
const nameInput = (name, value, more = '') => `<input type="text" name="${name}" autocomplete="off" spellcheck="false" maxlength="200"${more} value="${esc(value)}"/>`;
const inviteButton = () => `<button type="button" class="btn secondary sm" data-invite>${icons.userPlus}<span>${esc(t('chat.workspace.invite'))}</span></button>`;
const moreButton = (attr, id, name) => {
  const label = esc(t('chat.members.more', { name }));
  return `<button type="button" class="icon-btn xs" ${attr}="${esc(id)}" aria-haspopup="menu" aria-label="${label}" title="${label}">${icons.more}</button>`;
};
const toastError = (err, out = null) => (toast(K.errorText(err), 5000), out);
const submitButton = (label, submit, more = {}) => ({ label, value: (scrim) => (submit(scrim), KEEP_OPEN), ...more });
const bodyOf = (scrim) => scrim.querySelector('.dialog-body');
const primaryOf = (scrim) => scrim?.querySelector('.buttons button:last-child');
const fieldOf = (err, fields) => (err && err.code === 'invalid' && fields.includes(err.field) ? err.field : err && err.code === 'name_taken' && fields.includes('name') ? 'name' : '');
async function busyCall(gate, scrim, call, fail = []) {
  const body = bodyOf(scrim);
  clearErrors(body);
  gate.busy = true;
  setBusy(scrim, true);
  try { await call(); } catch (err) {
    gate.busy = false;
    setBusy(scrim, false);
    if (typeof fail === 'function') fail(err, body); else showError(body, fieldOf(err, fail), K.errorText(err));
  }
}
async function confirmed(ws, ok, call, undo = () => {}) {
  if (!(await ok) || ws !== K.CH.ws) return false;
  try { await call(); return true; } catch (err) { undo(); return toastError(err, false); }
}
function showKept(scrim, button, kept) {
  button.classList.toggle('primary', !kept);
  button.classList.toggle('secondary', kept);
  scrim.querySelector('.dialog').classList.toggle('ch-quiet-close', !kept);
}
const askClose = (title, text, more = {}) => dialog({ title, body: `<p>${esc(text)}</p>`, buttons: [{ label: t('chat.invite.goBack'), value: false }, { label: t('common.actions.close'), value: true }], ...more });
function chatDialog(body) {
  const box = body.closest('.dialog');
  box.classList.add('ch-dialog');
  const check = () => {
    const over = body.scrollHeight - body.clientHeight;
    box.classList.toggle('is-scrollable', over > 1);
    box.classList.toggle('has-more', over - body.scrollTop > 1);
  };
  let queued = false;
  const soon = () => { if (queued) return; queued = true; requestAnimationFrame(() => ((queued = false), check())); };
  body.addEventListener('scroll', check, { passive: true });
  body.addEventListener('toggle', soon, true);
  new ResizeObserver(soon).observe(body);
  new MutationObserver(soon).observe(body, { childList: true, subtree: true, attributes: true, characterData: true });
  soon();
  return box;
}
const followers = new Set();
export function directoryChanged() {
  for (const redraw of [...followers]) { try { redraw(); } catch (err) { console.error(err); } }
}
function focusKey(el) {
  if (el.name) return /^(radio|checkbox)$/.test(el.type) ? `[name="${CSS.escape(el.name)}"][value="${CSS.escape(el.value)}"]` : `[name="${CSS.escape(el.name)}"]`;
  const data = [...el.attributes].find((a) => a.name.startsWith('data-'));
  return data ? `[${data.name}="${CSS.escape(data.value)}"]` : null;
}
function wsDialog(opts) {
  const gen = K.CH.generation;
  let timer = null, follow = null;
  return dialog({
    ...opts,
    render(body, done) {
      timer = setInterval(() => (!body.isConnected || (opts.stay ? !opts.stay() : K.CH.generation !== gen)) && done(null), 250);
      chatDialog(body);
      if (opts.quietClose) body.closest('.dialog').classList.add('ch-quiet-close');
      if (opts.cls) body.closest('.dialog').classList.add(...opts.cls.split(' '));
      if (opts.render) opts.render(body, done);
      if (!opts.redraw) return;
      follow = () => {
        if (K.CH.generation !== gen || !body.isConnected) return;
        const focused = body.contains(document.activeElement) ? document.activeElement : null;
        const key = focused && focusKey(focused);
        opts.redraw(body);
        if (key && !focused.isConnected) body.querySelector(key)?.focus();
      };
      followers.add(follow);
    }
  }).finally(() => { clearInterval(timer); followers.delete(follow); });
}
let dialogMenuKey = null;
function menuInDialog(anchor, items) {
  if (dialogMenuKey) window.removeEventListener('keydown', dialogMenuKey, true);
  showMenu(anchor, items, { align: 'right' });
  const onKey = (e) => {
    if (!menuOpen()) return stop();
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    stop();
    closeMenu({ refocus: true });
  };
  const stop = () => { window.removeEventListener('keydown', onKey, true); if (dialogMenuKey === onKey) dialogMenuKey = null; };
  dialogMenuKey = onKey;
  window.addEventListener('keydown', onKey, true);
}
async function waitForRoom(id, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (K.CH.rooms.has(id)) return true; await sleep(100); }
  await K.reload();
  return K.CH.rooms.has(id);
}
async function defaultName() { // The name of the last workspace (RUK-312), else the first mail account's, else the account address before the @.
  const last = await Promise.resolve(K.lastName ? K.lastName() : '').catch(() => '');
  if (nameOk(last)) return String(last).trim();
  const acc = K.ctx.S?.data?.accounts?.[0];
  if (acc && String(acc.name || '').trim()) return String(acc.name).trim();
  const status = await api('accountStatus').catch(() => null);
  return status && typeof status.email === 'string' ? status.email.split('@')[0] : '';
}
export async function makeWorkspace() {
  if (!K.CH.state || !K.CH.state.signedIn) return null;
  const yourName = await defaultName();
  let finish = null;
  const gate = { busy: false };
  const submit = (scrim) => {
    if (gate.busy) return;
    const body = bodyOf(scrim);
    const name = body.querySelector('[name="name"]').value.trim();
    const displayName = body.querySelector('[name="displayName"]').value.trim();
    if (!nameOk(name)) return showError(body, 'name', t('chat.errors.invalidName'));
    if (!nameOk(displayName)) return showError(body, 'displayName', t('chat.errors.invalidName'));
    return busyCall(gate, scrim, async () => {
      const made = await api('chatCreateWorkspace', { name, displayName });
      K.firstWorkspace?.();
      finish(made && made.ws);
    }, ['name', 'displayName']);
  };
  const ws = await dialog({ title: t('chat.make.title'), buttons: [cancelButton(), submitButton(t('chat.make.submit'), submit)],
    render(body, done) {
      finish = done;
      chatDialog(body);
      body.innerHTML = `<div class="form ch-form">
        <label>${esc(t('chat.make.name'))}<input type="text" name="name" autocomplete="off" spellcheck="false" maxlength="200" placeholder="${esc(t('chat.make.namePlaceholder'))}"/></label>${errLine('name')}
        <label>${esc(t('chat.make.yourName'))}${nameInput('displayName', yourName)}</label>${errLine('displayName')}${K.hostNote()}${errLine()}</div>`;
      enterSubmits(body, submit);
    }
  });
  if (ws) await K.selectWorkspace(ws);
  return ws || null;
}
const inviteGone = (err) => err && (err.code === 'invite_gone' || (err.code === 'not_found' && err.scope !== 'conversation'));
export async function joinWorkspace(link = '') {
  if (!K.CH.state || !K.CH.state.signedIn) return null;
  const yourName = await defaultName();
  const gate = { busy: false };
  let finish = null, preview = null, checked = '', elsewhere = false;
  const parts = (body) => ({ link: body.querySelector('[name="link"]'), checking: body.querySelector('[data-checking]'), card: body.querySelector('[data-preview]'), name: body.querySelector('[data-name]'), host: body.querySelector('[data-host]'), other: body.querySelector('[data-other]') });
  const buttons = (scrim) => [...scrim.querySelectorAll('.buttons button')];
  const reset = (scrim) => {
    const body = bodyOf(scrim);
    const p = parts(body);
    preview = null;
    checked = '';
    elsewhere = false;
    p.card.hidden = p.name.hidden = p.host.hidden = p.other.hidden = true;
    const [cancel, primary] = buttons(scrim);
    cancel.hidden = false;
    primary.textContent = t('chat.join.check');
    clearErrors(body);
  };
  const check = async (scrim) => {
    const body = bodyOf(scrim);
    const p = parts(body);
    const text = p.link.value.trim();
    if (!text) return showError(body, 'link', t('chat.join.badLink'));
    clearErrors(body);
    gate.busy = true;
    setBusy(scrim, true);
    p.checking.hidden = false;
    try {
      const card = await api('chatPreviewInvite', text);
      if (!scrim.isConnected || p.link.value.trim() !== text) return;
      preview = card;
      if (card.link && card.link !== text) p.link.value = card.link; // The field shows the link main read (contract 3.2), without a sentence around it or a full stop after it.
      checked = p.link.value.trim();
      drawCard(scrim, card);
    } catch (err) {
      if (!scrim.isConnected) return;
      const code = err && err.code;
      if (code === 'other_server') {
        elsewhere = true;
        p.other.textContent = t('chat.join.otherHost', { host: hostOf(text), own: K.CH.state?.host || '' });
        p.other.hidden = false;
        const [cancel, primary] = buttons(scrim);
        cancel.hidden = true;
        primary.textContent = t('common.actions.close');
      } else if (code === 'bad_link' || (code === 'invalid' && ['link', 'invite'].includes(err.field))) showError(body, 'link', t('chat.join.badLink'));
      else if (inviteGone(err)) showError(body, 'link', t('chat.errors.inviteGone')); else showError(body, '', K.errorText(err));
    } finally { gate.busy = false; if (scrim.isConnected) { setBusy(scrim, false); p.checking.hidden = true; } }
  };
  const drawCard = (scrim, card) => {
    const body = bodyOf(scrim);
    const p = parts(body);
    const name = card.workspace.name;
    const lines = card.already
      ? [t('chat.join.already', { name })]
      : [card.issuer && card.issuer.name ? t(card.role === 'guest' ? 'chat.join.invitedByGuest' : 'chat.join.invitedBy', { name: card.issuer.name }) : '', t('chat.join.channels', { count: Number(card.channels) || 0 }), Number.isFinite(card.expiresAt) ? t('chat.join.expires', { date: dateTime(card.expiresAt) }) : '', t('chat.join.history')].filter(Boolean);
    p.card.innerHTML = `<div class="ch-join-head">${K.tileHtml({ id: card.workspace.id, name })}<p class="ch-join-ws">${esc(name)}</p></div>${lines.map((l) => `<p>${esc(l)}</p>`).join('')}`;
    p.card.hidden = false;
    p.name.hidden = p.host.hidden = Boolean(card.already);
    const [, primary] = buttons(scrim);
    primary.textContent = card.already ? t('chat.join.open') : t('chat.join.submit', { name });
    if (card.already) return primary.focus();
    const input = body.querySelector('[name="name"]');
    input.focus();
    input.select();
  };
  const submit = (scrim) => {
    if (gate.busy) return;
    const body = bodyOf(scrim);
    if (elsewhere) return finish(null);
    const text = parts(body).link.value.trim();
    if (!preview || text !== checked) return check(scrim);
    if (preview.already) return finish({ ws: preview.workspace.id, already: true, name: preview.workspace.name });
    const name = body.querySelector('[name="name"]').value.trim();
    if (!nameOk(name)) return showError(body, 'name', t('chat.errors.invalidName'));
    return busyCall(gate, scrim, async () => {
      const joined = await api('chatJoin', { link: text, name });
      K.firstWorkspace?.();
      finish({ ...joined, name: preview.workspace.name });
    }, (err) => (inviteGone(err) ? showError(body, '', t('chat.errors.inviteGone')) : showError(body, fieldOf(err, ['name']), K.errorText(err))));
  };
  const joined = await dialog({ title: t('chat.join.title'), buttons: [cancelButton(), submitButton(t('chat.join.check'), submit)],
    render(body, done) {
      finish = done;
      chatDialog(body);
      body.innerHTML = `<div class="form ch-form">
        <label>${esc(t('chat.join.link'))}<input type="text" name="link" autocomplete="off" spellcheck="false" placeholder="https://…/join#w=…" value="${esc(link)}"/></label>${errLine('link')}
        <p class="ch-checking" data-checking hidden><span class="spinner"></span><span>${esc(t('chat.join.checking'))}</span></p>
        <div class="ch-join-preview" data-preview hidden></div><p class="note ch-other" data-other hidden></p>
        <label data-name hidden>${esc(t('chat.make.yourName'))}${nameInput('name', yourName)}</label>${errLine('name')}<div data-host hidden>${K.hostNote()}</div>${errLine()}</div>`;
      const scrim = body.closest('.scrim');
      const field = body.querySelector('[name="link"]');
      field.addEventListener('input', () => (preview || elsewhere || checked) && reset(scrim));
      field.addEventListener('paste', () => setTimeout(() => !gate.busy && field.value.trim() && check(scrim), 0));
      enterSubmits(body, submit);
      if (link) setTimeout(() => check(scrim), 0);
    }
  });
  if (joined && joined.ws) {
    if (joined.already) toast(t('chat.join.already', { name: K.summary(joined.ws)?.name || joined.name || '' }));
    await K.selectWorkspace(joined.ws);
  }
  return joined || null;
}
const hostOf = (text) => {
  const s = String(text || '');
  const m = s.match(/https?:\/\/\S+/) || s.match(/[A-Za-z0-9.-]+(?::[0-9]+)?\/\S*join#\S*/);
  if (!m) return '';
  try { return new URL(/^https?:\/\//.test(m[0]) ? m[0] : `https://${m[0]}`).host; } catch (_) { return ''; }
};
const channelName = (id) => K.CH.rooms.get(id)?.name || (K.CH.view?.channels || []).find((c) => c.id === id)?.name || '';
const NO_INVITES = () => `<li class="ch-invites-none">${esc(t('chat.invite.none'))}</li>`;
async function fillInvites(into, ws, { onWithdrawn = null } = {}) {
  into.setAttribute('aria-busy', 'true');
  into.innerHTML = WAIT;
  let list;
  try { list = (await api('chatInvites', ws)).invites || []; } catch (err) {
    into.removeAttribute('aria-busy');
    return void (into.innerHTML = `<li class="error">${esc(K.errorText(err))}</li>`);
  }
  into.removeAttribute('aria-busy');
  if (!list.length) return void (into.innerHTML = NO_INVITES());
  list.sort((a, b) => b.createdAt - a.createdAt);
  const meta = (i) => [inviteRowChannels((i.channels || []).map(channelName).filter(Boolean).sort(collator().compare), i.channelCount, t), t('chat.invite.until', { date: dateTime(i.expiresAt) }), t('chat.invite.by', { name: nameOf(i.issuer) })].join(' · ');
  into.innerHTML = list
    .map((i) => `<li class="ch-invite" data-invite="${esc(i.id)}"><span class="ch-invite-text"><span class="ch-invite-role">${esc(roleText(i.role))}</span><span class="ch-invite-meta">${esc(meta(i))}</span></span>
        <button type="button" class="link-btn danger" data-withdraw="${esc(i.id)}" data-busy-off>${esc(t('chat.invite.withdraw'))}</button></li>`)
    .join('');
  for (const b of into.querySelectorAll('[data-withdraw]')) {
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await api('chatWithdrawInvite', ws, b.dataset.withdraw);
        b.closest('li').remove();
        if (!into.querySelector('.ch-invite')) into.innerHTML = NO_INVITES();
        if (onWithdrawn) onWithdrawn(b.dataset.withdraw);
      } catch (err) { b.disabled = false; toastError(err); }
    });
  }
}
const lazyInvites = (det, ws, opts) => det.addEventListener('toggle', () => det.open && !det.dataset.loaded && ((det.dataset.loaded = '1'), fillInvites(det.querySelector('.ch-invites'), ws, opts)));
export async function invitePeople() {
  const ws = K.CH.ws;
  if (!ws || !isAdmin()) return null;
  const managed = [...K.CH.rooms.values()].filter((r) => r.kind === 'channel' && !r.archived && r.role === 'manager').sort((a, b) => collator().compare(a.name || '', b.name || ''));
  let role = 'member', link = null, inviteId = null, kept = false, busy = false, finish = null;
  const picked = (body) => [...body.querySelectorAll('input[name="channel"]:checked')].map((x) => x.value);
  const update = (scrim) => { // A guest needs a channel, and an invitation holds 20 at most (contract 3.16); with none to pick, Guest offers New channel.
    const body = bodyOf(scrim);
    const n = picked(body).length;
    const needs = role === 'guest' && n === 0;
    body.querySelector('[data-guest-need]').hidden = !needs || !managed.length;
    if (!managed.length) { body.querySelector('[data-none-member]').hidden = role === 'guest'; body.querySelector('[data-none-guest]').hidden = role !== 'guest'; }
    for (const box of body.querySelectorAll('input[name="channel"]')) box.disabled = !box.checked && n >= 20;
    if (!link) primaryOf(scrim).disabled = needs || busy;
  };
  const markKept = (scrim) => showKept(scrim, scrim.querySelector('[data-copy]'), kept);
  const keep = (scrim) => link && !kept && ((kept = true), markKept(scrim));
  const withdrawn = (scrim, id) => {
    if (!link || id !== inviteId) return;
    const out = scrim.querySelector('[data-step="made"]');
    out.querySelector('[name="link"]').disabled = true;
    out.querySelector('[data-copy]').disabled = true;
    out.querySelector('[data-once]').hidden = true;
    out.querySelector('[data-ready]').textContent = t('chat.invite.withdrawn');
    out.classList.add('ch-invite-withdrawn');
    kept = true;
    markKept(scrim);
  };
  const leaveOk = () => (busy ? false : !link || kept ? true : askClose(t('chat.invite.closeTitle'), t('chat.invite.closeBody')));
  const submit = async (scrim) => {
    if (busy) return;
    if (link) return void ((await leaveOk()) && finish(true));
    const body = bodyOf(scrim);
    const channels = picked(body);
    if (role === 'guest' && !channels.length) return update(scrim);
    const days = Number(body.querySelector('[name="expires"]').value) || 1;
    clearErrors(body);
    busy = true;
    setBusy(scrim, true);
    try {
      const made = await api('chatCreateInvite', ws, { role, channels, expiresIn: days * 86400 });
      if (!scrim.isConnected) return;
      link = made.link;
      inviteId = made.invite && made.invite.id;
      body.querySelector('[data-step="make"]').hidden = true;
      const out = body.querySelector('[data-step="made"]');
      out.hidden = false;
      const field = out.querySelector('[name="link"]');
      field.value = link;
      const names = channels.map((id) => managed.find((r) => r.id === id)?.name || channelName(id)).filter(Boolean);
      out.querySelector('[data-ready]').textContent = inviteGrant((made.invite && made.invite.role) || role, names, dateTime(made.invite && made.invite.expiresAt), t);
      const [cancel, primary] = scrim.querySelectorAll('.buttons button');
      cancel.hidden = true;
      primary.textContent = t('chat.invite.done');
      markKept(scrim);
      field.focus();
      field.select();
      fillInvites(body.querySelector('.ch-invites'), ws, { onWithdrawn: (id) => withdrawn(scrim, id) });
    } catch (err) { showError(body, '', K.errorText(err)); } finally { busy = false; if (scrim.isConnected) { setBusy(scrim, false); update(scrim); } }
  };
  return wsDialog({ title: t('chat.invite.title', { workspace: wsName() }), buttons: [cancelButton(), submitButton(t('chat.invite.make'), submit)],
    beforeClose: () => leaveOk(),
    render(body, done) {
      finish = done;
      const channelRows = managed.length
        ? managed.map((r) => `<label class="ch-check-row"><input type="checkbox" name="channel" value="${esc(r.id)}"/><span class="ch-check-ic" aria-hidden="true">${channelIcon(r)}</span><span class="ch-check-label">${esc(r.name || '')}</span></label>`).join('')
        : `<p class="field-help" data-none-member>${esc(t('chat.invite.channelsNone'))}</p><div class="ch-invite-none" data-none-guest hidden><p class="field-help">${esc(t('chat.invite.guestNoChannels'))}</p>
             <div><button type="button" class="btn secondary sm" data-new-channel>${icons.plus}<span>${esc(t('chat.invite.newChannel'))}</span></button></div></div>`;
      const days = [1, 3, 7].map((d) => `<option value="${d}">${esc(t('chat.invite.days', { count: d }))}</option>`).join('');
      body.innerHTML = `<div class="form ch-form" data-step="make">
          <div class="ch-field"><span class="ch-label">${esc(t('chat.invite.role'))}</span>${segmented({ name: 'role', label: t('chat.invite.role'), value: role, options: [{ value: 'member', label: t('chat.roles.member') }, { value: 'guest', label: t('chat.roles.guest') }] })}
            <span class="field-help" data-role-hint>${esc(t('chat.invite.memberHint'))}</span></div>
          <fieldset class="ch-field"><legend class="ch-label">${esc(t('chat.invite.channels'))}</legend><div class="ch-checks">${channelRows}</div>
            <p class="field-help ch-warn" data-guest-need hidden>${esc(t('chat.invite.guestNeedsChannel'))}</p></fieldset>
          <label>${esc(t('chat.invite.expires'))}<select name="expires">${days}</select></label>${errLine()}</div>
        <div class="form ch-form" data-step="made" hidden><label>${esc(t('chat.join.link'))}<input type="text" name="link" class="sel ch-link-field" readonly spellcheck="false"/></label><p class="field-help" data-ready></p>
          <div class="ch-invite-copy"><button type="button" class="btn primary sm" data-copy>${icons.copy}<span>${esc(t('chat.invite.copy'))}</span></button><span class="field-help" data-once>${esc(t('chat.invite.once'))}</span></div></div>
        <details class="ch-open-invites"><summary>${esc(t('chat.invite.open'))}</summary><ul class="ch-invites"></ul></details>`;
      const scrim = body.closest('.scrim');
      const seg = body.querySelector('.segmented');
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('[data-role]');
        if (!b) return;
        role = b.dataset.role;
        setSegmented(seg, role);
        body.querySelector('[data-role-hint]').textContent = t(role === 'guest' ? 'chat.invite.guestHint' : 'chat.invite.memberHint');
        update(scrim);
      });
      body.addEventListener('change', () => update(scrim));
      body.querySelector('[data-new-channel]')?.addEventListener('click', () => (done(null), makeChannel()));
      body.querySelector('[data-copy]').addEventListener('click', () => link && copyText(link).then((ok) => ok && (toast(t('chat.invite.copied')), keep(scrim))));
      body.querySelector('[name="link"]').addEventListener('copy', () => keep(scrim));
      lazyInvites(body.querySelector('.ch-open-invites'), ws, { onWithdrawn: (id) => withdrawn(scrim, id) });
      update(scrim);
      setTimeout(() => seg.querySelector('[aria-selected="true"]')?.focus(), 0);
    }
  });
}
const channelNameField = (value = '') => `<label>${esc(t('chat.channel.name'))}<span class="ch-hash-field"><span class="ch-hash" aria-hidden="true">#</span>${nameInput('name', value)}</span></label>${errLine('name')}`;
function nameDialog({ title, html, check, call, pick }) {
  let finish = null;
  const gate = { busy: false };
  const submit = (scrim) => {
    if (gate.busy) return;
    const body = bodyOf(scrim);
    const name = body.querySelector('[name="name"]').value.trim();
    if (!nameOk(name)) return showError(body, 'name', t('chat.errors.invalidName'));
    if (check(name)) return finish(null);
    return busyCall(gate, scrim, async () => finish(pick(await call(name))), ['name']);
  };
  return wsDialog({ title, buttons: [cancelButton(), submitButton(t('common.actions.save'), submit)],
    render(body, done) { finish = done; body.innerHTML = html; enterSubmits(body, submit); setTimeout(() => body.querySelector('[name="name"]')?.select(), 0); }
  });
}
export async function makeChannel() {
  const ws = K.CH.ws;
  if (!ws || K.isGuest()) return null;
  let finish = null;
  const gate = { busy: false };
  const submit = (scrim) => {
    if (gate.busy) return;
    const body = bodyOf(scrim);
    const name = body.querySelector('[name="name"]').value.trim();
    const visibility = body.querySelector('[name="visibility"]:checked')?.value === 'private' ? 'private' : 'workspace';
    if (!nameOk(name)) return showError(body, 'name', t('chat.errors.invalidName'));
    return busyCall(gate, scrim, async () => { const made = await api('chatCreateChannel', ws, { name, visibility }); finish(made && made.channel); }, ['name']);
  };
  const radio = (value, checked, icon, label, help) => `<label class="ch-radio-row"><input type="radio" name="visibility" value="${value}"${checked}/><span class="ch-radio-text"><span class="ch-radio-label">${icon}${esc(label)}</span><span class="field-help">${esc(help)}</span></span></label>`;
  const channel = await wsDialog({ title: t('chat.channel.makeTitle'), buttons: [cancelButton(), submitButton(t('chat.channel.make'), submit)],
    render(body, done) {
      finish = done;
      body.innerHTML = `<div class="form ch-form">${channelNameField()}<fieldset class="ch-field"><legend class="ch-label">${esc(t('chat.channel.who'))}</legend>
          ${radio('workspace', ' checked', icons.hash, t('chat.channel.public', { workspace: wsName() }), t('chat.channel.publicHint'))}${radio('private', '', icons.lock, t('chat.channel.private'), t('chat.channel.privateHint'))}
          <p class="field-help">${esc(t('chat.channel.fixed'))}</p></fieldset>${errLine()}</div>`;
      enterSubmits(body, submit);
    }
  });
  if (!channel || ws !== K.CH.ws) return null;
  if (await waitForRoom(channel.id)) { K.openRoom(channel.id); if (channel.visibility === 'private') await channelMembers(K.CH.rooms.get(channel.id), { add: true }); }
  return channel;
}
export async function browseChannels() {
  const ws = K.CH.ws;
  if (!ws || K.isGuest()) return null;
  let query = '', finish = null;
  const joining = new Set();
  const draw = (body) => {
    const list = (K.CH.view?.channels || []).slice().sort((a, b) => collator().compare(a.name, b.name));
    const q = fold(query.trim());
    const match = (c) => !q || fold(c.name).includes(q);
    const open = list.filter((c) => !c.archived && match(c));
    const archived = list.filter((c) => c.archived && c.joined && match(c));
    const row = (c) => {
      const meta = [t('chat.head.members', { count: c.members || 0 }), c.visibility === 'private' ? t('chat.head.private') : ''].filter(Boolean).join(' · ');
      const busy = joining.has(c.id) ? ' disabled aria-busy="true"' : '';
      const side = c.archived // Joined is a state, not a control: a check and a word, so it doesn't pass for a Join button that is off (RUK-312).
        ? ''
        : c.joined && K.CH.rooms.has(c.id)
          ? `<span class="ch-joined"><span class="ch-joined-ic" aria-hidden="true">${icons.check}</span><span>${esc(t('chat.channel.joined'))}</span></span>`
          : `<button type="button" class="btn secondary sm" data-join="${esc(c.id)}" data-busy-off${busy}>${esc(t('chat.channel.join'))}</button>`;
      return `<li class="ch-browse-row"><button type="button" class="ch-browse-open" data-open="${esc(c.id)}"><span class="ch-browse-ic" aria-hidden="true">${channelIcon(c)}</span><span class="ch-browse-text"><span class="ch-browse-name">${esc(c.name)}</span><span class="ch-browse-meta">${esc(meta)}</span></span></button>${side}</li>`;
    };
    body.querySelector('[data-list]').innerHTML = open.length ? open.map(row).join('') : `<li class="ch-browse-none">${esc(t('chat.channel.noneFound'))}</li>`;
    const arch = body.querySelector('[data-archived]');
    arch.hidden = !archived.length;
    const wasOpen = arch.open;
    arch.querySelector('summary').textContent = t('chat.channel.archivedSection', { count: archived.length });
    arch.querySelector('ul').innerHTML = archived.map(row).join('');
    arch.open = wasOpen;
  };
  const opened = async (id) => {
    const c = (K.CH.view?.channels || []).find((x) => x.id === id);
    if (!c) return;
    if (K.CH.rooms.has(id)) { finish(true); K.openRoom(id); } else if (!c.archived) { finish(true); K.previewChannel(c); }
  };
  const join = async (btn, body) => {
    const id = btn.dataset.join;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    joining.add(id);
    try {
      await api('chatJoinChannel', ws, id);
      const there = await waitForRoom(id);
      joining.delete(id);
      if (!there) return draw(body);
      finish(true);
      K.openRoom(id);
    } catch (err) {
      joining.delete(id);
      const now = body.querySelector(`[data-join="${CSS.escape(id)}"]`);
      if (now) { now.disabled = false; now.removeAttribute('aria-busy'); }
      showError(body, '', K.errorText(err));
    }
  };
  return wsDialog({ title: t('chat.channel.browseTitle', { workspace: wsName() }), wide: true, quietClose: true, buttons: [closeButton()],
    redraw: (body) => draw(body),
    render(body, done) {
      finish = done;
      body.innerHTML = `<div class="ch-dlg-tools">${searchInput('search', t('chat.channel.search'))}<button type="button" class="btn primary sm" data-make>${icons.plus}<span>${esc(t('chat.channel.makeTitle'))}</span></button></div>
        <ul class="ch-browse" data-list></ul><details class="ch-browse-archived" data-archived hidden><summary></summary><ul class="ch-browse"></ul></details>${errLine()}`;
      draw(body);
      const search = body.querySelector('[name="search"]');
      search.addEventListener('input', () => ((query = search.value), draw(body)));
      body.addEventListener('click', (e) => {
        const j = e.target.closest('[data-join]');
        if (j) return join(j, body);
        const o = e.target.closest('[data-open]');
        if (o) return opened(o.dataset.open);
        if (e.target.closest('[data-make]')) { done(true); makeChannel(); }
      });
    }
  });
}
export async function channelMembers(room, { add = false } = {}) {
  const ws = K.CH.ws;
  if (!ws || !room) return null;
  const channel = room.kind === 'channel';
  const manager = channel && room.role === 'manager' && !room.archived;
  const agentsOnly = channel && !manager; // A non-manager adds only their own agents: the picker is Add agents and never speaks for the people (as on Android).
  const addLabel = () => t(agentsOnly ? 'chat.channel.addAgents' : 'chat.head.addPeople');
  const addableAgents = () => {
    if (!channel || !list || !agentsOn()) return [];
    const inside = new Set(list.map((m) => m.member));
    return activeMembers().filter((m) => !inside.has(m.id) && canAddAgent(m, room, K.me(), inside)).sort(byName);
  };
  const canAdd = () => manager || addableAgents().length > 0;
  let list = null, query = '', picking = false, adding = false, body = null;
  const title = channel ? t('chat.channel.membersTitle', { name: room.name || '' }) : K.roomName(room);
  const load = async () => {
    const ul = body.querySelector('[data-people]');
    ul.setAttribute('aria-busy', 'true');
    ul.innerHTML = WAIT;
    try {
      list = ((await api('chatRoomMembers', ws, room.id)).members || []).slice();
      if (seesAgents() && list.some((m) => isAgent(K.CH.members.get(m.member)))) await loadSeen(ws, { maxAge: 0 });
    } catch (err) { ul.removeAttribute('aria-busy'); return void (ul.innerHTML = `<li class="error">${esc(K.errorText(err))}</li>`); }
    if (body.isConnected) draw();
  };
  const draw = () => {
    if (!body || !body.isConnected) return;
    body.querySelector('[data-view="list"]').hidden = picking;
    body.querySelector('[data-view="pick"]').hidden = !picking;
    const leaveButton = body.closest('.dialog')?.querySelector('.buttons button.left');
    if (leaveButton) leaveButton.hidden = picking;
    if (picking) return drawPicker();
    const ul = body.querySelector('[data-people]');
    ul.removeAttribute('aria-busy');
    if (!list) return;
    const addButton = body.querySelector('[data-add]');
    if (addButton) addButton.hidden = !canAdd();
    const q = fold(query.trim());
    const byId = new Map(list.map((m) => [m.member, m]));
    const ids = list.map((m) => m.member).sort((a, b) => collator().compare(nameOf(a), nameOf(b))).filter((id) => !q || fold(nameOf(id)).includes(q));
    const row = (id) => {
      const member = K.CH.members.get(id);
      const mine = id === K.me();
      const agent = isAgent(member);
      const tags = [agent ? agentTag() : member && member.role === 'guest' ? guestTag() : '', byId.get(id).role === 'manager' && channel ? `<span class="ch-pill">${esc(t('chat.roles.manager'))}</span>` : ''].join('');
      const menu = !mine && (manager || (agent && canRemoveAgent(member, room, K.me())));
      return `<li class="ch-person${agent ? ' ch-agent-row' : ''}">${K.memberAvatar(id, 'ch-av-24')}${personName(member, mine ? t('chat.members.you', { name: nameOf(id) }) : nameOf(id))}${tags}${menu ? moreButton('data-person', id, nameOf(id)) : ''}</li>`;
    };
    ul.innerHTML = ids.length ? ids.map(row).join('') : NONE();
  };
  const candidates = () => {
    const inside = new Set((list || []).map((m) => m.member));
    return { people: manager ? activeMembers().filter((m) => !inside.has(m.id) && isPerson(m)).sort(byName) : [], agents: addableAgents() };
  };
  const chosen = new Set();
  const pickBox = (m, more = '') => `<input type="checkbox" name="pick" value="${esc(m.id)}"${chosen.has(m.id) ? ' checked' : ''}${more}/>${K.memberAvatar(m.id, 'ch-av-24')}`;
  const drawPicker = () => {
    const ul = body.querySelector('[data-pick]');
    const query = body.querySelector('[name="pick-search"]').value.trim();
    const q = fold(query);
    const all = candidates();
    const offered = new Set([...all.people, ...all.agents].map((m) => m.id));
    for (const id of [...chosen]) if (!offered.has(id)) chosen.delete(id);
    const fits = (m) => !q || fold(displayName(m, t)).includes(q);
    const people = all.people.filter(fits);
    const agents = all.agents.filter(fits);
    const count = people.length + agents.length;
    const empty = addPeopleEmpty({ rows: count, candidates: all.people.length + all.agents.length, others: activeMembers().filter((m) => m.id !== K.me() && isPerson(m)).length, query, agentsOnly });
    const emptyText = () => (empty === 'agents' ? t('chat.agents.allIn', { name: room.name || '' }) : empty === 'everyone' ? t('chat.channel.addEveryone', { workspace: wsName(), name: room.name || '' }) : t('chat.new.nobody', { workspace: wsName() }));
    const personRow = (m) => {
      const locked = m.role === 'guest' && !isAdmin();
      return `<li><label class="ch-check-row${locked ? ' is-disabled' : ''}">${pickBox(m, locked ? ' disabled' : '')}<span class="ch-check-label">${esc(displayName(m, t))}</span>${m.role === 'guest' ? guestTag() : ''}${
        locked ? `<span class="field-help ch-check-note">${esc(t('chat.channel.addGuestNeedsAdmin'))}</span>` : ''
      }</label></li>`;
    };
    const agentRow = (m) => {
      const note = agentAnswersText(m, { members: K.CH.members, t, listFormat: listFormat() });
      return `<li data-kind="agent"><label class="ch-check-row ch-agent-pick">${pickBox(m)}<span class="ch-agent-text"><span class="ch-check-label">${esc(displayName(m, t))}</span>${note ? `<span class="field-help ch-agent-note">${esc(note)}</span>` : ''}</span></label></li>`;
    };
    const group = (title) => `<li class="ch-group" role="presentation"><span>${esc(title)}</span></li>`;
    const html = [
      people.length && agents.length ? group(t('chat.channel.peopleGroup')) : '',
      people.map(personRow).join(''),
      agents.length ? `${group(t('chat.roles.agents'))}<li class="field-help ch-agents-read" role="presentation">${esc(t('chat.host.agents'))}</li>` : '',
      agents.map(agentRow).join('')
    ].join('');
    ul.innerHTML = count ? html : empty === 'none' ? NONE() : `<li class="ch-browse-none ch-new-none" data-empty="${empty}"><span>${esc(emptyText())}</span>${isAdmin() && !agentsOnly ? inviteButton() : ''}</li>`;
    body.querySelector('[data-add-go]').disabled = !chosen.size || adding;
  };
  const addChosen = async () => {
    const ids = [...chosen];
    if (!ids.length) return;
    const btn = body.querySelector('[data-add-go]');
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    adding = true;
    const failed = [];
    let firstError = null;
    for (const id of ids) {
      try { await api('chatAddToChannel', ws, room.id, id); chosen.delete(id); } catch (err) { failed.push(nameOf(id)); firstError = firstError || err; }
    }
    adding = false;
    btn.removeAttribute('aria-busy');
    if (!body.isConnected) return;
    if (failed.length) {
      showError(body, 'pick', `${t('chat.channel.addFailed', { names: listFormat().format(failed) })} ${K.errorText(firstError)}`);
      await load();
      picking = true;
      return draw();
    }
    clearErrors(body);
    picking = false;
    await load();
  };
  const personMenu = (btn) => {
    const id = btn.dataset.person;
    const m = (list || []).find((x) => x.member === id);
    if (!m) return;
    const remove = { icon: 'leave', label: t('chat.channel.removeMember', { name: room.name || '' }), danger: true, action: () => removeOne(id) };
    if (isAgent(K.CH.members.get(id))) return menuInDialog(btn, [remove]);
    const role = m.role === 'manager' ? { icon: 'person', label: t('chat.channel.makeMember'), action: () => setRole(id, 'member') } : { icon: 'people', label: t('chat.channel.makeManager'), action: () => setRole(id, 'manager') };
    menuInDialog(btn, [role, { separator: true }, remove]);
  };
  const setRole = async (id, role, undoable = true) => {
    const before = (list || []).find((x) => x.member === id)?.role;
    try { await api('chatSetChannelRole', ws, room.id, id, role); } catch (err) {
      return void (body.isConnected ? showError(body, '', K.errorText(err)) : toastError(err));
    }
    if (body.isConnected) await load();
    if (undoable && before && before !== role) toast(t(role === 'manager' ? 'chat.channel.nowManager' : 'chat.channel.nowMember', { name: nameOf(id) }), { action: { label: t('common.actions.undo'), run: () => setRole(id, before, false) } });
  };
  const removeOne = async (id) => {
    const names = { member: nameOf(id), name: room.name || '' };
    if (!(await confirmDialog(t('chat.channel.removeTitle', names), t('chat.channel.removeBody', names), t('chat.members.removeConfirm'), true))) return;
    try { await api('chatRemoveFromChannel', ws, room.id, id); await load(); } catch (err) { showError(body, '', K.errorText(err)); }
  };
  const buttons = [closeButton()];
  if (channel) buttons.unshift({ get label() { return t('chat.head.leave'); }, value: 'leave', danger: true, left: true });
  const result = await wsDialog({ title, quietClose: true, buttons, redraw: () => list && draw(),
    render(b, done) {
      body = b;
      body.innerHTML = `<div data-view="list"><div class="ch-dlg-tools">${searchInput('search')}
            ${channel && !room.archived ? `<button type="button" class="btn secondary sm" data-add${manager ? '' : ' hidden'}>${icons.userPlus}<span>${esc(addLabel())}</span></button>` : ''}</div><ul class="ch-people" data-people></ul></div>
        <div data-view="pick" hidden><p class="ch-sub">${esc(t(agentsOnly ? 'chat.channel.addAgentsTitle' : 'chat.channel.addTitle', { name: room.name || '' }))}</p><div class="ch-dlg-tools">${searchInput('pick-search')}</div><ul class="ch-people ch-pick" data-pick></ul>${errLine('pick')}
          <div class="ch-dlg-foot"><button type="button" class="btn secondary sm" data-add-back>${esc(t('common.actions.back'))}</button><button type="button" class="btn primary sm" data-add-go disabled>${esc(t('common.actions.add'))}</button></div></div>${errLine()}`;
      body.querySelector('[name="search"]').addEventListener('input', (e) => ((query = e.target.value), draw()));
      body.querySelector('[name="pick-search"]').addEventListener('input', () => drawPicker());
      body.addEventListener('change', (e) => {
        if (e.target.name !== 'pick') return;
        if (e.target.checked) chosen.add(e.target.value); else chosen.delete(e.target.value);
        body.querySelector('[data-add-go]').disabled = !chosen.size || adding;
      });
      body.addEventListener('click', (e) => {
        const person = e.target.closest('[data-person]');
        if (person) return personMenu(person);
        const toPicker = Boolean(e.target.closest('[data-add]'));
        if (toPicker || e.target.closest('[data-add-back]')) {
          picking = toPicker;
          clearErrors(body);
          draw();
          if (toPicker) body.querySelector('[name="pick-search"]').focus();
          return;
        }
        if (e.target.closest('[data-add-go]')) addChosen();
        if (e.target.closest('[data-invite]')) { done(null); invitePeople(); }
      });
      picking = Boolean(add && (manager || sponsorsHere(room)));
      load().then(() => picking && body.querySelector('[name="pick-search"]')?.focus());
    }
  });
  if (result === 'leave') await leaveChannel(room);
  return result;
}
export async function renameChannel(room) {
  const ws = K.CH.ws;
  if (!ws || !room || room.kind !== 'channel') return null;
  return nameDialog({ title: t('chat.channel.renameTitle', { name: room.name || '' }),
    html: `<div class="form ch-form">${channelNameField(room.name || '')}${errLine()}</div>`,
    check: (name) => name === room.name,
    call: (name) => api('chatRenameChannel', ws, room.id, name),
    pick: (done) => done && done.channel
  });
}
export async function archiveChannel(room) {
  const ws = K.CH.ws;
  if (!ws || !room) return false;
  return confirmed(ws, confirmDialog(t('chat.channel.archiveTitle', { name: room.name || '' }), t('chat.channel.archiveBody'), t('chat.channel.archive'), true), () => api('chatArchiveChannel', ws, room.id));
}
async function roomMembersOrNull(ws, id) { try { const r = await api('chatRoomMembers', ws, id); return (r && r.members) || []; } catch { return null; } }
const successorsFrom = (roomMembers) => successors((roomMembers || []).map((m) => m.member), K.CH.members, K.me(), collator(), t);
const leavingAgentsLine = (room, roomMembers, others = false) => leavingAgentsText(agentsLeavingWith(room, roomMembers, K.CH.members, K.me(), collator(), t, { others }), { t, listFormat: listFormat() });
function successorPicker(people, group, label) {
  const search = people.length > SUCCESSOR_SEARCH_FROM ? searchInput(`${esc(group)}-search`, t('chat.members.search'), ' ch-successor-search') : '';
  const rows = people.map((id) => `<label class="ch-radio-row ch-person-pick" data-name="${esc(fold(nameOf(id)))}"><input type="radio" name="${esc(group)}" value="${esc(id)}"/>${K.memberAvatar(id, 'ch-av-24')}<span class="ch-check-label">${esc(nameOf(id))}</span></label>`).join('');
  return `${search}<div class="ch-successors" role="radiogroup" aria-label="${esc(label)}">${rows}<p class="field-help ch-successors-none"${people.length ? ' hidden' : ''}>${esc(t('chat.new.none'))}</p></div>`;
}
function filterPicker(field) {
  const box = field.nextElementSibling;
  if (!box) return;
  const q = fold(field.value.trim());
  let shown = 0;
  for (const row of box.querySelectorAll('.ch-person-pick')) { row.hidden = Boolean(q) && !row.dataset.name.includes(q); if (!row.hidden) shown++; }
  box.querySelector('.ch-successors-none').hidden = shown > 0;
}
const filterPickers = (body) => body.addEventListener('input', (e) => e.target.closest('.ch-successor-search') && filterPicker(e.target.closest('.ch-successor-search')));
function redrawPicker(box, html) {
  const picked = box.querySelector('input[type="radio"]:checked')?.value;
  const search = box.querySelector('.ch-successor-search');
  if (search) {
    const fresh = document.createElement('template');
    fresh.innerHTML = html;
    fresh.content.querySelector('.ch-successor-search')?.remove();
    const nodes = [...fresh.content.childNodes];
    const rows = Math.max(0, nodes.findIndex((n) => n.classList?.contains('ch-successors')));
    for (const n of [...box.childNodes]) if (n !== search) n.remove();
    search.before(...nodes.slice(0, rows));
    search.after(...nodes.slice(rows));
  } else box.innerHTML = html;
  const radio = [...box.querySelectorAll('input[type="radio"]')].find((r) => r.value === picked);
  if (radio) radio.checked = true;
  if (search) filterPicker(search);
}
export async function leaveChannel(room) {
  const ws = K.CH.ws;
  if (!ws || !room) return false;
  const managed = sharedManaged([room]).length > 0;
  let inside = null;
  if (managed || mayTakeAgents(room, K.CH.members, K.me())) {
    inside = await roomMembersOrNull(ws, room.id);
    if (ws !== K.CH.ws) return false;
    if (managed && inside && soleManager(inside, K.me())) { K.expectLeave(room.id); return chooseSuccessor(room, inside); }
  }
  const body = room.members <= 1 ? t('chat.channel.leaveBodyLast', { name: room.name || '' }) : room.visibility === 'private' ? t('chat.channel.leaveBodyPrivate') : t('chat.channel.leaveBodyPublic');
  const agents = leavingAgentsLine(room, inside);
  const ok = await confirmDialog(t('chat.channel.leaveTitle', { name: room.name || '' }), agents ? [body, agents] : body, t('chat.channel.leave'), true);
  if (!ok || ws !== K.CH.ws) return false;
  K.expectLeave(room.id);
  try { await api('chatLeaveChannel', ws, room.id, null); K.afterLeave(room.id); return true; } catch (err) {
    if (err && err.code === 'last_manager') return chooseSuccessor(room);
    K.cancelLeave(room.id);
    return toastError(err, false);
  }
}
async function chooseSuccessor(room, inside = null) {
  const ws = K.CH.ws;
  const gate = { busy: false };
  let finish = null, failed = false;
  const label = t('chat.channel.successorTitle', { name: room.name || '' });
  const pickOf = (body) => body.querySelector('[name="successor"]:checked');
  const fill = (body) => {
    const box = body.querySelector('[data-picker]');
    box.removeAttribute('aria-busy');
    box.className = 'ch-picker';
    redrawPicker(box, successorPicker(successorsFrom(inside), 'successor', label));
    const agents = body.querySelector('[data-agents]');
    const line = leavingAgentsLine(room, failed ? null : inside, true);
    agents.textContent = line || '';
    agents.hidden = !line;
    if (!gate.busy) primaryOf(body.closest('.scrim')).disabled = !pickOf(body);
  };
  const submit = (scrim) => {
    if (gate.busy) return;
    const pick = pickOf(bodyOf(scrim));
    if (!pick) return;
    return busyCall(gate, scrim, async () => { await api('chatLeaveChannel', ws, room.id, pick.value); finish(true); });
  };
  const done = await wsDialog({ title: label, buttons: [cancelButton(), submitButton(t('chat.channel.successorSubmit'), submit, { danger: true })],
    redraw: (body) => inside && fill(body),
    render(body, close) {
      finish = close;
      const scrim = body.closest('.scrim');
      primaryOf(scrim).disabled = true;
      body.addEventListener('change', () => !gate.busy && (primaryOf(scrim).disabled = !pickOf(body)));
      filterPickers(body);
      body.innerHTML = `<p>${esc(t('chat.channel.successorBody'))}</p><p data-agents hidden></p><div class="ch-picker ch-successors" data-picker aria-busy="true"><span class="spinner"></span></div>${errLine()}`;
      if (inside) return fill(body);
      api('chatRoomMembers', ws, room.id) .then((r) => ((inside = (r && r.members) || []), fill(body)))
        .catch((err) => { inside = []; failed = true; fill(body); showError(body, '', K.errorText(err)); });
    }
  });
  if (done) K.afterLeave(room.id); else K.cancelLeave(room.id);
  return Boolean(done);
}
const isOnlyOwner = () => onlyOwner(K.myRole(), K.me(), K.CH.members, K.CH.view?.membersMore);
const directoryKnown = () => K.CH.members.size > 0;
// Nobody else is in the workspace, as far as a loaded directory knows; agents don't count, deleting removes them too.
const nobodyElse = () => directoryKnown() && activeMembers().filter(isPerson).length <= 1;
async function soleManaged(ws) {
  const rooms = sharedManaged(K.CH.rooms.values());
  const loaded = await Promise.all(rooms.map((r) => roomMembersOrNull(ws, r.id)));
  if (loaded.some((m) => m === null)) return null;
  return rooms .map((r, i) => ({ r, inside: loaded[i] })) .filter(({ inside }) => soleManager(inside, K.me()))
    .map(({ r, inside }) => ({ id: r.id, name: r.name || '', room: r, inside, people: successorsFrom(inside) }))
    .sort((a, b) => collator().compare(a.name, b.name));
}
export async function leaveWorkspace() {
  const ws = K.CH.ws;
  const from = { ws, generation: K.CH.generation };
  if (!ws) return false;
  const name = wsName();
  if (isOnlyOwner()) return lastOwner();
  const mine = K.myRole() === 'owner' && !directoryKnown() ? [] : await soleManaged(ws);
  if (ws !== K.CH.ws) return false;
  if (mine && mine.length) return managersFirst(mine);
  const ok = await confirmDialog(t('chat.leave.title', { workspace: name }), t('chat.leave.body'), t('chat.leave.submit'), true);
  if (!ok || ws !== K.CH.ws) return false;
  K.expectGone(ws);
  try { await api('chatLeaveWorkspace', ws); await K.refreshState(); return true; } catch (err) {
    K.cancelGone(ws);
    const moved = () => from.ws !== K.CH.ws || from.generation !== K.CH.generation;
    if (err && err.code === 'last_manager') {
      if (moved()) return false;
      const named = await namedChannels(ws, err.channels || []);
      return moved() ? false : managersFirst(named);
    }
    if (err && err.code === 'last_owner') return moved() ? false : lastOwner();
    return toastError(err, false);
  }
}
async function namedChannels(ws, ids) {
  const rooms = [...new Set(ids)].map((id) => K.CH.rooms.get(id) || (K.CH.view?.channels || []).find((c) => c.id === id)).filter(Boolean);
  const loaded = await Promise.all(rooms.map((r) => roomMembersOrNull(ws, r.id)));
  return rooms.map((r, i) => ({ id: r.id, name: r.name || '', room: r, inside: loaded[i] || [], people: successorsFrom(loaded[i] || []) }));
}
async function managersFirst(channels) {
  const ws = K.CH.ws;
  const generation = K.CH.generation;
  const gate = { busy: false };
  let finish = null, again = null;
  const group = (c) => `successor-${c.id}`;
  const picks = (body) => Object.fromEntries(channels.map((c) => [c.id, body.querySelector(`[name="${group(c)}"]:checked`)?.value]));
  const section = (c) => `<h3 class="ch-handover-name"><span class="ch-browse-ic" aria-hidden="true">${channelIcon(c.room)}</span><span>${esc(c.name)}</span></h3>${successorPicker(c.people, group(c), t('chat.channel.successorTitle', { name: c.name }))}`;
  const ready = (body) => !gate.busy && (primaryOf(body.closest('.scrim')).disabled = !handOverReady(channels, picks(body)));
  const submit = (scrim) => {
    if (gate.busy) return;
    const chosen = picks(bodyOf(scrim));
    if (!handOverReady(channels, chosen)) return;
    return busyCall(gate, scrim, async () => {
      for (const c of channels) await api('chatSetChannelRole', ws, c.id, chosen[c.id], 'manager');
      K.expectGone(ws);
      try { await api('chatLeaveWorkspace', ws); } catch (err) { K.cancelGone(ws); throw err; }
      finish(true);
    }, (err, body) => (err && err.code === 'last_manager' ? ((again = err.channels || []), finish(null)) : showError(body, '', K.errorText(err))));
  };
  const done = await wsDialog({ title: t('chat.leave.title', { workspace: wsName() }),
    buttons: [cancelButton(), submitButton(t('chat.channel.successorSubmit'), submit, { danger: true })],
    redraw: (body) => {
      for (const c of channels) {
        c.people = successorsFrom(c.inside);
        const box = body.querySelector(`[data-channel="${c.id}"]`);
        if (box) redrawPicker(box, section(c));
      }
      ready(body);
    },
    render(body, close) {
      finish = close;
      body.innerHTML = `<p>${esc(t('chat.leave.managerFirst'))}</p><p>${esc(t('chat.leave.body'))}</p>${channels.map((c) => `<section class="ch-handover" data-channel="${esc(c.id)}">${section(c)}</section>`).join('')}${errLine()}`;
      filterPickers(body);
      primaryOf(body.closest('.scrim')).disabled = true;
      body.addEventListener('change', () => ready(body));
    }
  });
  if (done) { await K.refreshState(); return true; }
  const moved = () => ws !== K.CH.ws || generation !== K.CH.generation;
  if (!again || moved()) return false;
  const named = await namedChannels(ws, again);
  return moved() ? false : managersFirst(named);
}
async function lastOwner() {
  const alone = nobodyElse();
  const choice = await wsDialog({ title: t('chat.workspace.leave'),
    buttons: alone
      ? [{ get label() { return t('chat.workspace.delete'); }, value: 'delete', danger: true, left: true }, { get label() { return t('common.actions.ok'); }, value: null }]
      : [closeButton(), { get label() { return t('chat.workspace.members'); }, value: 'members' }],
    render: (body) => (body.innerHTML = `<p>${esc(t('chat.leave.lastOwner'))}</p>${alone ? `<p>${esc(t('chat.leave.deleteInstead', { workspace: wsName() }))}</p>` : ''}`)
  });
  if (choice === 'delete') return deleteWorkspace();
  if (choice === 'members') await workspaceMembers();
  return false;
}
export async function deleteWorkspace() {
  const ws = K.CH.ws;
  if (!ws || K.myRole() !== 'owner') return false;
  const name = wsName();
  return confirmed(ws, confirmDialog(t('chat.delete.title', { workspace: name }), t('chat.delete.body'), t('chat.delete.submit'), true), async () => {
    K.expectGone(ws);
    await api('chatDeleteWorkspace', ws);
    toast(t('chat.delete.done', { workspace: name }));
    await K.refreshState();
  }, () => K.cancelGone(ws));
}
export async function changeName() {
  const ws = K.CH.ws;
  if (!ws) return null;
  const current = K.CH.view?.me?.name || nameOf(K.me());
  const me = await nameDialog({ title: t('chat.name.title', { workspace: wsName() }),
    html: `<div class="form ch-form"><label>${esc(t('chat.make.yourName'))}${nameInput('name', current)}<span class="field-help">${esc(t('chat.name.hint'))}</span></label>${errLine('name')}${errLine()}</div>`,
    check: (name) => name === current,
    call: (name) => api('chatSetMyName', ws, name),
    pick: (res) => res && res.me
  });
  if (me) await K.reload();
  return me;
}
export async function blockMember(member) {
  const ws = K.CH.ws;
  const from = { ws, generation: K.CH.generation };
  if (!ws || !member || member === K.me()) return false;
  const name = nameOf(member);
  const ok = confirmDialog(t('chat.block.title', { name }), t('chat.block.body', { name, workspace: wsName() }), t('chat.block.confirm'), true).then((yes) => yes && from.generation === K.CH.generation);
  return confirmed(ws, ok, async () => { const res = await api('chatBlock', ws, member); K.setBlocks(res && res.blocks, from); toast(t('chat.block.done', { name })); });
}
export async function unblockMember(member) {
  const ws = K.CH.ws;
  const from = { ws, generation: K.CH.generation };
  if (!ws || !member) return false;
  const name = nameOf(member);
  try {
    const res = await api('chatUnblock', ws, member);
    K.setBlocks(res && res.blocks, from);
    toast(t('chat.block.unblocked', { name }));
    return true;
  } catch (err) { return toastError(err, false); }
}
async function messageMember(member) { const open = openDmFor([member]); return open ? K.openRoom(open.id) : startConversation([member]); }
const sameSet = (a, b) => {
  const x = [...new Set(a || [])].sort();
  const y = [...new Set(b || [])].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};
const openDmFor = (others) => [...K.CH.rooms.values()].find((r) => r.kind === 'dm' && !r.closedReason && sameSet(r.participants, [K.me(), ...others]));
async function startConversation(others) { // Start a DM and open it (contract 3.12): 201 and 200 alike. Errors reach a toast here; New message shows its own.
  const ws = K.CH.ws;
  try {
    const res = await api('chatStartDm', ws, others);
    if (ws !== K.CH.ws || !res || !res.room) return;
    K.CH.rooms.set(res.room.id, res.room);
    K.openRoom(res.room.id);
  } catch (err) { toastError(err); }
}
const ROLES = ['owner', 'admin', 'member', 'guest'];
export async function workspaceMembers() {
  const ws = K.CH.ws;
  if (!ws) return null;
  let query = '', body = null, closeDialog = null;
  const myRole = K.myRole();
  const full = myRole !== 'guest';
  const titles = { owner: 'chat.roles.owners', admin: 'chat.roles.admins', member: 'chat.roles.members', guest: 'chat.roles.guests', agent: 'chat.roles.agents' };
  const draw = () => {
    if (!body || !body.isConnected) return;
    const q = fold(query.trim());
    const list = activeMembers().filter((m) => !q || fold(displayName(m, t)).includes(q)).sort(byName);
    const groups = [...ROLES.map((role) => ({ role, people: list.filter((m) => m.role === role && !isAgent(m)) })), { role: 'agent', people: list.filter(isAgent) }].filter((g) => g.people.length);
    const row = (m) => {
      const mine = m.id === K.me();
      const agent = isAgent(m);
      return `<li class="ch-person${agent ? ' ch-agent-row' : ''}"${agent ? ' data-kind="agent"' : ''}>${K.memberAvatar(m.id, 'ch-av-24')}${personName(m, mine ? t('chat.members.you', { name: displayName(m, t) }) : displayName(m, t))}${
        K.CH.blocks.has(m.id) ? `<span class="ch-tag">${esc(t('chat.members.blocked'))}</span>` : ''
      }${!mine && menuFor(m).length ? moreButton('data-person', m.id, displayName(m, t)) : ''}</li>`;
    };
    body.querySelector('[data-people]').innerHTML = groups.length ? groups.map((g) => `<li class="ch-group" role="presentation"><span>${esc(t(titles[g.role]))}</span></li>${g.people.map(row).join('')}`).join('') : NONE();
  };
  const menuFor = (m) => {
    if (isAgent(m)) return full && agentsOn() ? agentMenu(agentFromDirectory(m), later) : [];
    const items = [];
    if (full && m.role !== 'guest' && !K.CH.blocks.has(m.id)) items.push({ icon: 'chat', label: t('chat.members.message'), action: () => close(() => messageMember(m.id)) });
    const choices = myRole === 'owner' ? ROLES : myRole === 'admin' && ['member', 'guest'].includes(m.role) ? ['member', 'guest'] : [];
    if (choices.length) items.push({ separator: true }, { heading: t('chat.members.changeRole') }, ...choices.map((role) => ({ label: roleText(role), checked: m.role === role, action: () => (m.role === role ? null : setRole(m, role)) })));
    if (full) items.push({ separator: true }, K.CH.blocks.has(m.id) ? { icon: 'ban', label: t('chat.block.unblock'), action: () => unblockMember(m.id).then(later) } : { icon: 'ban', label: t('chat.head.block', { name: displayName(m, t) }), action: () => blockMember(m.id).then(later) });
    if (myRole === 'owner' || (myRole === 'admin' && ['member', 'guest'].includes(m.role))) items.push({ separator: true }, { icon: 'leave', label: t('chat.members.remove'), danger: true, action: () => removeMember(m) });
    return items;
  };
  const close = (then) => { if (closeDialog) closeDialog(null); then(); };
  const later = () => { draw(); setTimeout(draw, 500); setTimeout(draw, 1500); };
  const setRole = async (m, role) => {
    const name = displayName(m, t);
    const before = m.role;
    if ((role === 'owner' || role === 'guest') && !(await confirmDialog(t(`chat.members.${role}Title`, { name }), t(`chat.members.${role}Body`, { name, workspace: wsName() }), t(`chat.members.${role}Confirm`), role === 'guest'))) return;
    if (!(await applyRole(m.id, role))) return;
    if (role === 'admin' || role === 'member') toast(t(role === 'admin' ? 'chat.members.nowAdmin' : 'chat.members.nowMember', { name }), { action: { label: t('common.actions.undo'), run: () => applyRole(m.id, before) } });
  };
  const applyRole = async (id, role) => {
    try { await api('chatSetRole', ws, id, role); await K.reload(); later(); return true; } catch (err) {
      if (body.isConnected) showError(body, '', K.errorText(err)); else toastError(err);
      return false;
    }
  };
  const removeMember = async (m) => {
    const name = displayName(m, t);
    if (!(await confirmDialog(t('chat.members.removeTitle', { name, workspace: wsName() }), t('chat.members.removeBody', { name }), t('chat.members.removeConfirm'), true))) return;
    try { await api('chatRemoveMember', ws, m.id); await K.reload(); later(); } catch (err) { showError(body, '', K.errorText(err)); }
  };
  return wsDialog({ title: t('chat.members.title', { workspace: wsName() }), wide: true, buttons: [closeButton()], redraw: () => draw(),
    render(b, done) {
      body = b;
      closeDialog = done;
      body.innerHTML = `<div class="ch-dlg-tools">${searchInput('search')}</div><ul class="ch-people" data-people></ul>${errLine()}`;
      body.querySelector('[name="search"]').addEventListener('input', (e) => ((query = e.target.value), draw()));
      body.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-person]');
        const m = btn && K.CH.members.get(btn.dataset.person);
        if (m) menuInDialog(btn, menuFor(m));
      });
      draw();
      if (seesAgents() && activeMembers().some(isAgent)) loadSeen(ws, { maxAge: 0 }).then(() => draw());
    }
  });
}
export async function workspaceSettings() {
  const ws = K.CH.ws;
  if (!ws) return null;
  let body = null, closeDialog = null;
  const unblocking = new Set();
  const html = () => {
    const me = K.CH.view?.me || { name: nameOf(K.me()), role: K.myRole() };
    const myRole = K.myRole();
    const limits = K.CH.state?.limits;
    const blocks = [...K.CH.blocks].sort((a, b) => collator().compare(nameOf(a), nameOf(b)));
    const alone = nobodyElse();
    const section = (part, title, inner) => `<section class="ch-set" data-part="${part}"><h3 class="ch-set-title">${esc(title)}</h3>${inner}</section>`;
    const help = (text) => `<p class="field-help ch-set-help">${esc(text)}</p>`;
    const row = (label, value, more = '') => `<div class="ch-set-row"><span class="ch-set-text"><span class="ch-set-label">${esc(label)}</span><span class="ch-set-value">${esc(value)}</span></span>${more}</div>`;
    const you = section('you', t('chat.settings.you'), row(t('chat.name.title', { workspace: wsName() }), me.name || '', `<button type="button" class="btn secondary sm" data-set="name">${esc(t('chat.workspace.yourName'))}</button>`) + row(t('chat.settings.role'), roleText(myRole)));
    const host = section('host', t('chat.settings.host'), `${K.hostNote()}${limits && limits.members ? help(t('chat.settings.limits', { members: limits.members })) : ''}`);
    const invites = isAdmin() ? section('invites', t('chat.settings.invitations'), `<details class="ch-open-invites"><summary>${esc(t('chat.invite.open'))}</summary><ul class="ch-invites"></ul></details><div><button type="button" class="btn secondary sm" data-set="invite">${icons.userPlus}<span>${esc(t('chat.workspace.invite'))}</span></button></div>`) : '';
    const blockRow = (id) => `<li class="ch-person">${K.memberAvatar(id, 'ch-av-24')}<span class="ch-person-name">${esc(nameOf(id))}</span><button type="button" class="btn secondary sm" data-unblock="${esc(id)}" data-busy-off${unblocking.has(id) ? ' disabled' : ''}>${esc(t('chat.block.unblock'))}</button></li>`;
    const blocked = myRole !== 'guest' || blocks.length ? section('blocked', t('chat.block.list'), blocks.length ? `<ul class="ch-people">${blocks.map(blockRow).join('')}</ul>` : help(t('chat.block.none'))) : '';
    const why = (id, text) => (text ? `<span class="field-help ch-set-why" id="${id}">${esc(text)}</span>` : ''); // Delete says to remove the others only when the directory shows them (RUK-312).
    const delWhy = alone ? '' : directoryKnown() ? t('chat.delete.onlyYou') : t('chat.delete.onlyMember');
    const del = myRole === 'owner' ? `<div class="ch-set-row ch-set-end"><button type="button" class="btn sm ch-danger-btn" data-set="delete"${alone ? '' : ' disabled aria-describedby="ch-delete-why"'}>${icons.trash}<span>${esc(t('chat.delete.submit'))}</span></button>${why('ch-delete-why', delWhy)}</div>` : '';
    const onlyOwnerNow = isOnlyOwner();
    const leave = `<section class="ch-set ch-set-leave" data-part="leave"><div class="ch-set-row ch-set-end"><button type="button" class="btn sm ch-danger-btn" data-set="leave"${onlyOwnerNow ? ' aria-describedby="ch-leave-why"' : ''}>${icons.leave}<span>${esc(t('chat.workspace.leave'))}</span></button>${why('ch-leave-why', onlyOwnerNow ? t('chat.leave.onlyOwnerHint') : '')}</div>${del}</section>`;
    return `${you}${host}${invites}${blocked}${leave}${errLine()}`;
  };
  const draw = () => {
    if (!body || !body.isConnected) return;
    const openInvites = body.querySelector('.ch-open-invites')?.open;
    body.innerHTML = html();
    const det = body.querySelector('.ch-open-invites');
    if (!det) return;
    lazyInvites(det, ws);
    if (openInvites) det.open = true;
  };
  const after = () => { draw(); setTimeout(draw, 500); };
  return wsDialog({ title: t('chat.workspace.settings'), wide: true, cls: 'ch-settings', buttons: [closeButton()],
    redraw: () => {
      const fresh = document.createElement('template');
      fresh.innerHTML = html();
      const was = [...body.children];
      const now = [...fresh.content.children];
      if (was.map((el) => el.dataset.part).join() !== now.map((el) => el.dataset.part).join()) return draw();
      was.forEach((el, i) => ['you', 'blocked', 'leave'].includes(el.dataset.part) && el.outerHTML !== now[i].outerHTML && el.replaceWith(now[i]));
    },
    render(b, done) {
      body = b;
      closeDialog = done;
      draw();
      body.addEventListener('click', async (e) => {
        const un = e.target.closest('[data-unblock]');
        if (un) {
          const id = un.dataset.unblock;
          un.disabled = true;
          unblocking.add(id);
          await unblockMember(id);
          unblocking.delete(id);
          return after();
        }
        const act = e.target.closest('[data-set]')?.dataset.set;
        if (act === 'name' || act === 'invite') { await (act === 'name' ? changeName() : invitePeople()); return after(); }
        if (act === 'delete' || act === 'leave') { closeDialog(null); return act === 'delete' ? deleteWorkspace() : leaveWorkspace(); }
      });
    }
  });
}
export function workspaceItems() {
  if (!K.CH.ws || !K.CH.view) return { top: [], bottom: [] };
  const top = [];
  if (isAdmin()) top.push({ icon: 'userPlus', label: t('chat.workspace.invite'), action: () => invitePeople() });
  top.push({ icon: 'people', label: t('chat.workspace.members'), action: () => workspaceMembers() });
  if (agentsOn() && !K.isGuest()) top.push({ icon: 'sparkle', label: t('chat.workspace.agents'), action: () => agentsDialog() });
  top.push({ icon: 'edit', label: t('chat.workspace.yourName'), action: () => changeName() }, { icon: 'settings', label: t('chat.workspace.settings'), action: () => workspaceSettings() });
  const bottom = [{ icon: 'leave', label: t('chat.workspace.leave'), sub: isOnlyOwner() ? t('chat.leave.onlyOwnerHint') : undefined, danger: true, action: () => leaveWorkspace() }];
  if (K.myRole() === 'owner' && nobodyElse()) bottom.push({ icon: 'trash', label: t('chat.workspace.delete'), danger: true, action: () => deleteWorkspace() });
  return { top, bottom };
}
const agentFromDirectory = (m) => ({ id: m.id, name: m.name, sponsor: m.agent?.sponsor ?? null, answers: m.agent?.answers ?? null, members: m.agent?.members ?? [], agents: Boolean(m.agent?.agents), lastSeen: null, createdAt: m.joinedAt });
function agentMenu(agent, then) {
  if (!canManageAgent(agent, K.me(), K.myRole())) return [];
  const items = [{ icon: 'edit', label: t('chat.agents.edit'), action: () => editAgent(agent).then(then) }];
  if (canRenewAgentKey(agent, K.me())) items.push({ icon: 'sync', label: t('chat.agents.newKey'), action: () => newAgentKey(agent).then(then) });
  items.push(...runItems(agent, then), { separator: true }, { icon: 'leave', label: t('chat.agents.remove'), danger: true, action: () => removeAgent(agent).then(then) });
  return items;
}
function runItems(agent, then) {
  if (WEB) return [];
  const run = runOf(K.CH.ws, agent.id);
  if (!run) return !runsNow().available || !canRenewAgentKey(agent, K.me()) ? [] : [{ icon: 'play', label: t('chat.agents.runHere'), action: () => newAgentKey(agent, { runHere: true }).then(then) }];
  const items = [];
  if (run.phase === 'changed' && !run.gone) items.push({ icon: 'play', label: t('chat.agents.runAgainHere'), action: () => startHere(agent).then(then) });
  else if (run.on && run.phase !== 'refused') items.push({ icon: 'stop', label: t('chat.agents.stopHere'), action: () => stopHere(agent).then(then) });
  else if (run.phase !== 'refused') items.push({ icon: 'play', label: t('chat.agents.startHere'), action: () => startHere(agent).then(then) });
  items.push({ icon: 'close', label: t('chat.agents.forgetHere'), action: () => forgetHere(agent).then(then) });
  return items;
}
function runErrorText(err, name, use = '') {
  const code = err && err.message;
  if (code === 'declined' || code === 'busy') return null;
  if (code === 'no_keyring') return t('chat.agents.noKeyring');
  if (code === 'no_key') return t('chat.agents.keyGone', { name });
  if (code === 'unknown_backend') return t('chat.agents.run.unknownUse');
  if (code === 'missing' && use) return t('chat.agents.run.missing', { use });
  if (code === 'changed') return t('chat.agents.runChanged', { name });
  if (code === 'unresolved') return t('chat.agents.run.unresolved', { use: use || name });
  if (code === 'plain_http') return t('chat.agents.run.plainHttp', { use: use || name });
  if (code === 'save_failed') return t('chat.agents.saveFailed');
  if (code === 'signed_out') return K.errorText(err);
  return t('chat.agents.runFailed', { name });
}
function runErrorToast(err, name, use) { const text = runErrorText(err, name, use); if (text) toast(text, 5000); }
async function runCall(agent, call, fallback) { try { return await call(); } catch (err) { runErrorToast(err, agent.name); return fallback; } }
async function startHere(agent) {
  const ws = K.CH.ws;
  const run = runOf(ws, agent.id);
  if (!ws || !run) return null;
  await loadSeen(ws, { maxAge: 0 });
  const seen = seenOf(ws, agent.id);
  if (ranElsewhere(seen, run)) {
    const ok = await confirmDialog(t('chat.agents.elsewhereTitle', { name: agent.name }), t('chat.agents.elsewhereBody', { name: agent.name, date: sinceText(seen, Date.now(), getLocale()) }), t('chat.agents.startAnyway'));
    if (!ok || ws !== K.CH.ws) return null;
  }
  return runCall(agent, () => api('agentRunStart', ws, agent.id, { name: agent.name }), null);
}
const stopHere = (agent) => runCall(agent, () => api('agentRunStop', K.CH.ws, agent.id), null);
async function forgetHere(agent) {
  const ws = K.CH.ws;
  const ok = await confirmDialog(t('chat.agents.forgetHereTitle', { name: agent.name }), t('chat.agents.forgetHereBody', { name: agent.name }), t('chat.agents.forgetHereConfirm'), true);
  if (!ok || ws !== K.CH.ws) return false;
  return runCall(agent, () => api('agentRunForget', ws, agent.id), false);
}
function runLine(run, names = null) {
  const state = runStateText(run, { t, use: useName(names, run.use), locale: getLocale() });
  return state ? `<span class="ch-agent-run" data-tone="${state.tone}"><span class="ch-run-dot" aria-hidden="true"></span><span class="ch-run-text">${esc(state.text)}</span></span>` : '';
}
export async function agentsDialog() {
  const ws = K.CH.ws;
  if (!ws || K.isGuest() || !agentsOn()) return null;
  let list = null, failed = null, body = null, loadedFor = '', names = null;
  const directoryIds = () => JSON.stringify(activeMembers().filter(isAgent).map((m) => [m.id, m.name, m.agent || null]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  if (!WEB) api('agentConfig').then((c) => ((names = c), draw()), () => {});
  const load = async () => {
    if (!body || !body.isConnected || K.CH.ws !== ws) return;
    loadedFor = directoryIds();
    try {
      const [res] = await Promise.all([api('chatAgents', ws), loadRuns()]);
      list = (res && res.agents) || [];
      if (!K.isGuest()) rememberAgents(ws, list);
      failed = null;
    } catch (err) { failed = err; }
    draw();
  };
  const meta = (a) => [agentLine(a), seenLine(a.id, a.lastSeen ?? null)].filter(Boolean).join(' · ');
  const here = (a) => { const run = WEB ? null : runOf(ws, a.id); return run ? runLine(run, names) : ''; };
  const intro = () => t(!WEB && runsNow().available ? 'chat.agents.introHere' : 'chat.agents.intro');
  const draw = () => {
    if (!body || !body.isConnected) return;
    body.querySelector('.ch-agents-intro').textContent = intro();
    const ul = body.querySelector('[data-agents]');
    if (!list) { ul.setAttribute('aria-busy', String(!failed)); return void (ul.innerHTML = failed ? `<li class="error">${esc(K.errorText(failed))}</li>` : WAIT); }
    ul.removeAttribute('aria-busy');
    const row = (a) => `<li class="ch-person ch-agent-row" data-agent-row="${esc(a.id)}">${K.memberAvatar(a.id, 'ch-av-24')}<span class="ch-agent-text"><span class="ch-person-name">${esc(a.name)}</span><span class="ch-agent-meta">${esc(meta(a))}</span>${here(a)}</span>${
        canManageAgent(a, K.me(), K.myRole()) ? moreButton('data-agent', a.id, a.name) : ''
      }</li>`;
    ul.innerHTML = list.length ? list.slice().sort((a, b) => collator().compare(a.name, b.name)).map(row).join('') : `<li class="ch-browse-none ch-agents-none">${esc(t('chat.agents.none'))}</li>`;
    if (failed) toastError(failed);
    failed = null;
  };
  const off = WEB ? () => {} : onRuns(() => draw());
  try {
    return await wsDialog({ title: t('chat.agents.title', { workspace: wsName() }), wide: true, quietClose: true, buttons: [closeButton()],
      redraw: () => (directoryIds() !== loadedFor ? load() : draw()),
      render(b) {
        body = b;
        body.innerHTML = `<p class="ch-agents-intro">${esc(intro())}</p>
        <div class="ch-dlg-tools ch-dlg-tools-end"><button type="button" class="btn primary sm" data-add-agent>${icons.plus}<span>${esc(t('chat.agents.add'))}</span></button></div>
        <ul class="ch-people ch-agents" data-agents aria-busy="true">${WAIT}</ul>${errLine()}`;
        body.addEventListener('click', async (e) => {
          const more = e.target.closest('[data-agent]');
          const a = more && (list || []).find((x) => x.id === more.dataset.agent);
          if (more) return void (a && menuInDialog(more, agentMenu(a, load)));
          if (!e.target.closest('[data-add-agent]')) return;
          await addAgent();
          return load();
        });
        load();
      }
    });
  } finally { off(); }
}
function askRunnerChoices() {
  if (WEB) return Promise.resolve(runnerChoices(null));
  return api('agentConfig').catch(() => null).then((config) => askedRunnerChoices(config, (id) => api('agentStatus', id)));
}
function channelToJoin(agent, ws) {
  if (!agent || ws !== K.CH.ws) return null;
  const room = K.CH.openId ? K.CH.rooms.get(K.CH.openId) : null;
  const candidate = { id: agent.id, kind: 'agent', state: 'active', agent: { sponsor: K.me() } };
  return room && canAddAgent(candidate, room, K.me(), new Set([K.me()])) ? room : null;
}
const keyHolds = (ws, session) => Boolean(K.CH.state?.signedIn) && K.CH.state.session === session && (K.CH.state.workspaces || []).some((w) => w.id === ws);
const keyLost = (agent) => toast(t('chat.agents.keyLost', { name: agent.name }), 8000);
export async function addAgent() {
  const ws = K.CH.ws;
  const server = K.CH.state?.server || '';
  const session = K.CH.state?.session;
  const choices = askRunnerChoices();
  const runs = WEB ? null : await loadRuns();
  const runsHere = Boolean(runs && runs.available);
  const copies = runsHere ? agentCopies(runs.runs, { ws, workspaces: K.CH.state?.workspaces || [] }) : [];
  const made = await agentForm(null, { runsHere, copies });
  if (made && (made.key || made.held)) {
    const picked = await choices;
    if (keyHolds(ws, session)) await showAgentKey(made, { ws, server, session, choices: picked, room: channelToJoin(made.agent, ws), use: made.copyUse || '' });
    else keyLost(made.agent);
  }
  return made ? made.agent : null;
}
export async function editAgent(agent) { const changed = await agentForm(agent); return changed ? changed.agent : null; }
export async function newAgentKey(agent, { runHere = false } = {}) {
  const ws = K.CH.ws;
  if (!ws || !agent) return null;
  const server = K.CH.state?.server || '';
  const session = K.CH.state?.session;
  const choices = askRunnerChoices();
  const here = WEB ? null : runOf(ws, agent.id);
  const ok = runHere
    ? await confirmDialog(t('chat.agents.runHereTitle', { name: agent.name }), t('chat.agents.runHereBody', { name: agent.name }), t('chat.agents.runHereConfirm'))
    : await confirmDialog(t('chat.agents.newKeyTitle', { name: agent.name }), t(here ? 'chat.agents.newKeyBodyHere' : 'chat.agents.newKeyBody', { name: agent.name }), t('chat.agents.newKeyConfirm'));
  if (!ok || ws !== K.CH.ws) return null;
  try {
    const made = await api('chatNewAgentKey', ws, agent.id);
    if (made && (made.key || made.held || made.runsHere)) {
      const picked = await choices;
      if (keyHolds(ws, session)) await showAgentKey(made, { ws, server, session, choices: picked }); else if (!made.runsHere) keyLost(made.agent || agent);
    }
    return made ? made.agent : null;
  } catch (err) { return toastError(err); }
}
export async function removeAgent(agent) {
  const ws = K.CH.ws;
  if (!ws || !agent) return false;
  const ok = confirmDialog(t('chat.agents.removeTitle', { name: agent.name }), t('chat.agents.removeBody', { name: agent.name }), t('chat.agents.removeConfirm'), true);
  return confirmed(ws, ok, async () => { await api('chatRemoveAgent', ws, agent.id); toast(t('chat.agents.removed', { name: agent.name })); });
}
async function agentForm(agent = null, { runsHere = false, copies = [] } = {}) {
  const ws = K.CH.ws;
  if (!ws || K.isGuest()) return null;
  const editing = Boolean(agent);
  const sponsor = editing ? agent.sponsor : K.me();
  const yours = sponsor === K.me();
  const chosen = new Set(editing && agent.answers === 'members' ? agent.members || [] : []);
  const gate = { busy: false };
  let answers = agentFormAnswers(agent), finish = null, inFlight = null, copied = null, loading = null, copyTurn = 0;
  const copyAgents = new Map();
  const canCopy = !editing && !WEB && copies.length > 0;
  const people = () => activeMembers().filter((m) => isPerson(m) && m.id !== sponsor).sort(byName);
  const sponsorName = () => nameOf(sponsor);
  const depth = Number.isSafeInteger(K.CH.state?.agents?.depth) && K.CH.state.agents.depth > 0 ? K.CH.state.agents.depth : null;
  const picked = () => { const live = new Set(people().map((m) => m.id)); return [...chosen].filter((id) => live.has(id)); };
  const ready = () => !loading && agentFormReady({ answers, chosen: picked().length });
  const showReady = (body) => {
    const primary = body.closest('.dialog')?.querySelector('.buttons button:last-child');
    if (primary && !gate.busy) primary.disabled = !ready();
  };
  const drawPeople = (body) => {
    const box = body.querySelector('[data-people-box]');
    box.hidden = answers !== 'members';
    if (box.hidden) return showReady(body);
    const q = fold(body.querySelector('[name="people-search"]').value.trim());
    const all = people();
    const rows = all.filter((m) => !q || fold(displayName(m, t)).includes(q));
    const full = chosen.size >= AGENT_CHOSEN_MAX;
    const row = (m) => {
      const on = chosen.has(m.id);
      return `<label class="ch-check-row"><input type="checkbox" name="person" value="${esc(m.id)}"${on ? ' checked' : ''}${!on && full ? ' disabled' : ''}/>${K.memberAvatar(m.id, 'ch-av-18')}<span class="ch-check-label">${esc(displayName(m, t))}</span>${m.role === 'guest' ? guestTag() : ''}</label>`;
    };
    body.querySelector('[data-people]').innerHTML = rows.length ? rows.map(row).join('') : `<p class="field-help">${esc(all.length ? t('chat.new.none') : t('chat.agents.nobodyToPick'))}</p>`;
    countPeople(body);
  };
  const countPeople = (body) => {
    const full = chosen.size >= AGENT_CHOSEN_MAX;
    for (const box of body.querySelectorAll('[name="person"]')) box.disabled = !box.checked && full;
    const count = picked().length;
    const line = body.querySelector('[data-people-count]');
    line.textContent = count ? t('chat.agents.chosenCount', { count }) : t('chat.agents.chosenNone');
    line.classList.toggle('ch-warn', !count);
    showReady(body);
  };
  const copyFrom = async (body, copy) => {
    const help = body.querySelector('[data-copy-help]');
    const turn = ++copyTurn;
    copied = copy;
    loading = null;
    if (!copy) { help.textContent = t('chat.agents.copyHelp'); help.classList.remove('ch-warn'); return showReady(body); }
    let found = copyAgents.get(copy.ws), read = false;
    if (found === undefined) {
      loading = copy;
      help.textContent = t('chat.agents.copyLoading', { name: copy.name || t('native.agentRuns.thisAgent'), workspace: copy.workspace });
      help.classList.remove('ch-warn');
      showReady(body);
      try { const res = await api('chatAgents', copy.ws); found = (res && res.agents) || []; read = true; } catch (_) { found = null; }
    }
    if (turn !== copyTurn || !body.isConnected) return;
    if (read) copyAgents.set(copy.ws, found);
    loading = null;
    const settings = copiedSettings(copy, (found || []).find((a) => a.id === copy.agent) || null);
    body.querySelector('[name="name"]').value = settings.name;
    answers = settings.answers;
    chosen.clear();
    for (const r of body.querySelectorAll('[name="answers"]')) r.checked = r.value === answers;
    body.querySelector('[name="agents"]').checked = settings.agents;
    drawPeople(body);
    const name = settings.name || copy.name;
    help.textContent = settings.unread ? t('chat.agents.copyUnread', { name, workspace: copy.workspace }) : settings.chosenDropped ? t('chat.agents.copyChosen', { name, workspace: copy.workspace }) : t('chat.agents.copyHelp');
    help.classList.toggle('ch-warn', settings.unread || settings.chosenDropped);
  };
  const submit = (scrim) => {
    if (gate.busy || !ready()) return;
    const source = editing ? null : copied;
    const withUse = (res) => (res ? { ...res, ...(source && source.use ? { copyUse: source.use } : {}) } : null);
    const body = bodyOf(scrim);
    const name = body.querySelector('[name="name"]').value.trim();
    if (!nameOk(name)) return showError(body, 'name', t('chat.errors.invalidName'));
    const fields = { name, answers, agents: body.querySelector('[name="agents"]').checked, ...(answers === 'members' ? { members: picked() } : {}) };
    return busyCall(gate, scrim, async () => {
      const call = editing ? api('chatUpdateAgent', ws, agent.id, fields) : api('chatCreateAgent', ws, fields);
      inFlight = call.then(withUse, () => null);
      finish(withUse(await call));
    }, (err) => (showReady(body), showError(body, fieldOf(err, ['name']), K.errorText(err))));
  };
  const option = (value, label, help) => `<label class="ch-radio-row"><input type="radio" name="answers" value="${value}"${answers === value ? ' checked' : ''}/><span class="ch-radio-text"><span class="ch-radio-label">${esc(label)}</span><span class="field-help">${esc(help)}</span></span></label>`;
  return wsDialog({ title: editing ? t('chat.agents.editTitle', { name: agent.name }) : t('chat.agents.addTitle'),
    buttons: [cancelButton(), submitButton(editing ? t('common.actions.save') : t('chat.agents.make'), submit)],
    redraw: (body) => drawPeople(body),
    render(body, done) {
      finish = done;
      const copyOptions = copies.map((c, i) => `<option value="${i}">${esc(t('chat.agents.copyOption', { name: c.name || t('native.agentRuns.thisAgent'), workspace: c.workspace }))}</option>`).join('');
      const copyField = canCopy ? `<label>${esc(t('chat.agents.copyLabel'))}<select name="copy" data-busy-off><option value="">${esc(t('chat.agents.copyNone'))}</option>${copyOptions}</select></label><p class="field-help" data-copy-help aria-live="polite">${esc(t('chat.agents.copyHelp'))}</p>` : '';
      const agentsHelp = depth ? t('chat.agents.answersAgentsHelp', { count: depth }) : t('chat.agents.answersAgentsHelpPlain');
      body.innerHTML = `<div class="form ch-form">${copyField}
        <label>${esc(t('chat.agents.name'))}${nameInput('name', editing ? agent.name : '', ` placeholder="${esc(t('chat.agents.namePlaceholder'))}"`)}</label>${errLine('name')}
        <fieldset class="ch-field"><legend class="ch-label">${esc(t('chat.agents.answers'))}</legend>${option('everyone', t('chat.agents.answersEveryoneOption'), t('chat.agents.answersEveryoneHelp'))}
          ${option('sponsor', yours ? t('chat.agents.answersMeOption') : t('chat.agents.answersSponsorOption', { name: sponsorName() }), t('chat.agents.answersOnlyHelp'))}
          ${option('members', t('chat.agents.answersChosenOption'), yours ? t('chat.agents.answersChosenHelp') : t('chat.agents.answersChosenSponsorHelp', { name: sponsorName() }))}
          <div class="ch-agent-people" data-people-box hidden>${searchInput('people-search')}<div class="ch-checks" data-people role="group" aria-label="${esc(t('chat.agents.answersChosenOption'))}"></div><p class="field-help" data-people-count></p></div></fieldset>
        <label class="ch-check-row ch-agent-toggle"><input type="checkbox" name="agents"${editing && agent.agents ? ' checked' : ''}/><span class="ch-radio-text"><span class="ch-radio-label">${esc(t('chat.agents.answersAgentsOption'))}</span><span class="field-help">${esc(agentsHelp)}</span></span></label>
        ${editing ? '' : `<p class="field-help ch-agent-runs">${esc(t(runsHere ? 'chat.agents.runsNoteHere' : WEB ? 'chat.agents.runsNote' : 'chat.agents.runsNoteSave'))}</p>`}${errLine()}</div>`;
      body.addEventListener('change', (e) => {
        const { name, value, checked } = e.target;
        if (name === 'copy') return void copyFrom(body, value === '' ? null : copies[Number(value)] || null);
        if (name === 'answers') { answers = value; drawPeople(body); } else if (name === 'person') {
          if (checked) chosen.add(value); else chosen.delete(value);
          countPeople(body);
        }
      });
      body.querySelector('[name="people-search"]').addEventListener('input', () => drawPeople(body));
      body.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing || !e.target.matches('[name="name"]')) return;
        e.preventDefault();
        submit(body.closest('.scrim'));
      });
      drawPeople(body);
      setTimeout(() => body.querySelector('[name="name"]')?.[editing ? 'select' : 'focus'](), 0);
    }
  }).then((value) => value || (inFlight ? inFlight : null));
}
// The key step, "Connect <name>". On the computer main holds the key and the window never gets it (src/main/agent-runs.js).
async function showAgentKey({ agent, key = null, held = false, runsHere = false, unsaved = false }, { ws = K.CH.ws, server = K.CH.state?.server || '', session = K.CH.state?.session, choices = [], room = null, use = '' } = {}) {
  if (!ws || !agent || !(key || held || runsHere)) return null;
  const desktop = !key && !WEB;
  const runs = desktop ? await loadRuns() : null;
  const canRun = Boolean(runs && runs.available);
  const before = desktop ? runOf(ws, agent.id) : null;
  const noneUsable = !choices.length;
  let pick = choices.length ? choices[0].id : OWN_PROGRAM;
  if (before && choices.some((c) => c.id === before.use)) pick = before.use; else if (use && choices.some((c) => c.id === use)) pick = use;
  let running = Boolean(runsHere && before && before.on);
  let kept = running || (desktop && runsHere);
  let join = Boolean(room);
  let mainHolds = desktop && held, stored = desktop && runsHere, gone = false, leaving = false, busy = false, lost = false;
  let off = () => {}, closeAsk = null, close = null;
  const holds = () => { if (keyHolds(ws, session)) return true; lost = true; closeAsk?.(true); return false; };
  const choice = () => choices.find((c) => c.id === pick) || null;
  const config = () => runnerConfig({ server, workspace: ws, key: desktop ? KEY_MASK : key || '', backend: choice()?.backend || PLACEHOLDER_BACKEND });
  const setLine = (line, text) => ((line.hidden = !text), (line.textContent = text));
  const drawConfig = (body) => {
    const field = body.querySelector('[name="config"]');
    const copy = body.querySelector('[data-copy-config]');
    const note = body.querySelector('[data-key-gone]');
    if (!field) return;
    const cfg = config();
    field.value = runnerText(cfg);
    field.scrollTop = 0;
    if (!copy.hasAttribute('aria-busy')) copy.disabled = desktop && !mainHolds;
    const keptHere = stored && !gone;
    setLine(note, !desktop ? '' : mainHolds ? t('chat.agents.keyHidden') : keptHere ? t('chat.agents.keyKeptHere', { name: agent.name }) : t('chat.agents.keyGone', { name: agent.name }));
    note.classList.toggle('ch-warn', desktop && !mainHolds && !keptHere);
    body.querySelector('.ch-agent-once').hidden = desktop && !mainHolds;
    const env = runnerEnv(cfg);
    const help = body.querySelector(canRun ? '[data-key-help]' : '[data-use-help]');
    const own = [noneUsable && !canRun ? t('chat.agents.noneUsable') : '', t('chat.agents.ownHelp', { command: PLACEHOLDER_BACKEND.command })].filter(Boolean).join(' ');
    setLine(help, pick === OWN_PROGRAM ? own : env.length ? t('chat.agents.keyEnv', { name: env[0] }) : '');
    help.classList.toggle('ch-warn', env.length > 0 && pick !== OWN_PROGRAM);
    const c = choice();
    const tools = body.querySelector('[data-tools]');
    tools.hidden = !keepsTools(c);
    tools.textContent = keepsTools(c) ? t('chat.agents.toolsWarning', { use: c.name, name: agent.name }) : '';
  };
  const drawRun = (body) => {
    const button = body.querySelector('[data-run]');
    if (!button) return;
    const own = pick === OWN_PROGRAM;
    const found = runOf(ws, agent.id);
    const run = found && room && join && found.channels === 0 ? { ...found, channels: null } : found;
    const state = running && run ? runStateText(run, { t, use: choices.find((c) => c.id === run.use)?.name || '', locale: getLocale() }) : null;
    button.hidden = Boolean(state);
    if (!button.hasAttribute('aria-busy')) button.disabled = own || (!mainHolds && !found);
    const line = body.querySelector('[data-run-state]');
    line.hidden = !state;
    if (state) { line.dataset.tone = state.tone; line.querySelector('.ch-run-text').textContent = state.text; }
    setLine(body.querySelector('[data-use-help]'), own ? [noneUsable ? t('chat.agents.noneUsable') : '', t('chat.agents.runOwnHelp')].filter(Boolean).join(' ') : '');
  };
  const redraw = (body) => (drawConfig(body), drawRun(body));
  const markKept = (scrim) => showKept(scrim, scrim.querySelector(canRun ? '[data-run]' : '[data-copy-config]'), kept);
  const keep = (scrim) => !kept && ((kept = true), markKept(scrim));
  const leaveOk = () => {
    if (kept) return true;
    const title = canRun ? t('chat.agents.closeRunTitle', { name: agent.name }) : t(desktop ? 'chat.agents.closeSaveTitle' : 'chat.agents.closeTitle');
    return askClose(title, t(desktop ? 'chat.agents.closeSaveBody' : 'chat.agents.closeBody'), { render: (_, done) => (closeAsk = done) }).finally(() => (closeAsk = null));
  };
  const finish = async (scrim) => {
    if (busy) return;
    busy = true;
    try {
      if (!leaving && !(await leaveOk())) return;
      if (lost) return;
      leaving = true;
      if (room && join) {
        const body = bodyOf(scrim);
        clearErrors(body);
        setBusy(scrim, true);
        try { await api('chatAddToChannel', ws, room.id, agent.id); } catch (err) {
          setBusy(scrim, false);
          return showError(body, 'join', `${t('chat.channel.addFailed', { names: agent.name })} ${K.errorText(err)} ${t('chat.agents.joinRetry', { name: agent.name })}`);
        }
      }
      close(true);
    } finally { busy = false; }
  };
  const refused = (body, err) => {
    if (err && err.message === 'no_key') { mainHolds = false; gone = true; }
    const text = runErrorText(err, agent.name, choice()?.name || '');
    if (text) showError(body, '', text);
  };
  const busyButton = async (body, button, call, then) => {
    clearErrors(body);
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try { await call(); } catch (err) { refused(body, err); } finally { button.removeAttribute('aria-busy'); then(); }
  };
  const start = (body) => {
    const scrim = body.closest('.scrim');
    return busyButton(body, body.querySelector('[data-run]'), async () => {
      await api('agentRunStart', ws, agent.id, { use: pick, name: agent.name });
      running = true;
      if (mainHolds) stored = true;
      mainHolds = false;
      keep(scrim);
    }, () => { drawRun(body); drawConfig(body); if (running) primaryOf(scrim)?.focus(); });
  };
  const exportConfig = (body) =>
    busyButton(body, body.querySelector('[data-copy-config]'), async () => {
      const res = await api('agentRunExport', ws, agent.id, { use: pick, name: agent.name });
      if (!res || !res.done) return;
      toast(t('chat.agents.configSaved'));
      keep(body.closest('.scrim'));
    }, () => redraw(body));
  const option = (value, label) => `<option value="${esc(value)}"${value === pick ? ' selected' : ''}>${esc(label)}</option>`;
  const useStep = `<li class="ch-agent-step"><label>${esc(t('chat.agents.useMine'))}<select name="use">${choices.map((c) => option(c.id, c.name)).join('')}${option(OWN_PROGRAM, t('chat.agents.useOwn'))}</select></label>
            <p class="field-help" data-use-help hidden></p><p class="field-help ch-agent-tools" data-tools hidden></p></li>`;
  const configHead = (cls) => `<div class="ch-agent-step-head"><span class="ch-label" id="ch-agent-config-label">${esc(t('chat.agents.config'))}</span><button type="button" class="btn ${cls} sm" data-copy-config>${desktop ? icons.download : icons.copy}<span>${esc(t(desktop ? 'chat.agents.saveConfig' : 'chat.agents.copyConfig'))}</span></button></div>
            <textarea name="config" class="sel ch-agent-config" aria-labelledby="ch-agent-config-label" readonly spellcheck="false" rows="9"></textarea><p class="ch-agent-once">${esc(t('chat.agents.keyOnce', { name: agent.name }))}</p><p class="field-help" data-key-gone hidden></p>`;
  const startRunner = `<span class="ch-label">${esc(t('chat.agents.runTitle'))}</span><p class="field-help">${esc(t('chat.agents.configRun'))}</p><code class="ch-agent-cmd sel">${esc(RUNNER_COMMAND)}</code>
            <button type="button" class="link-btn ch-agent-get" data-get-runner>${icons.popOut}<span>${esc(t('chat.agents.getRunner'))}</span></button>`;
  const steps = canRun
    ? `<ol class="ch-agent-steps">${useStep}<li class="ch-agent-step"><div class="ch-agent-run-row"><button type="button" class="btn primary sm" data-run>${icons.play}<span>${esc(t('chat.agents.runHere'))}</span></button>
              <p class="ch-agent-run" data-run-state role="status" hidden><span class="ch-run-dot" aria-hidden="true"></span><span class="ch-run-text"></span></p></div><p class="field-help">${esc(t('chat.agents.runHereHelp', { name: agent.name }))}</p></li></ol>${errLine()}
        <details class="ch-agent-elsewhere" data-elsewhere><summary>${esc(t('chat.agents.elsewhere'))}</summary><div class="ch-agent-elsewhere-body"><p class="field-help" data-key-help hidden></p>${configHead('secondary')}${startRunner}</div></details>`
    : `<ol class="ch-agent-steps">${useStep}<li class="ch-agent-step">${configHead('primary')}</li><li class="ch-agent-step">${startRunner}</li></ol>${errLine()}${desktop ? `<p class="field-help" data-no-keyring>${esc(t('chat.agents.noKeyring'))}</p>` : ''}`;
  const joinBox = room ? `<label class="ch-check-row ch-agent-join"><input type="checkbox" name="join" checked/><span class="ch-radio-text"><span class="ch-check-label">${esc(t('chat.agents.joinChannel', { name: agent.name, channel: room.name || '' }))}</span><span class="field-help">${esc(t('chat.host.agents'))}</span></span></label>${errLine('join')}` : '';
  try {
    await wsDialog({ title: t('chat.agents.keyTitle', { name: agent.name }), wide: true,
      stay: holds,
      buttons: [{ get label() { return t('chat.invite.done'); }, value: (scrim) => (finish(scrim), KEEP_OPEN) }],
      beforeClose: () => !busy && leaveOk(),
      render(body, done) {
        close = done;
        const scrim = body.closest('.scrim');
        body.innerHTML = `<div class="form ch-form ch-agent-key">${steps}${joinBox}</div>`;
        redraw(body);
        markKept(scrim);
        if (unsaved && mainHolds) showError(body, '', t('chat.agents.newKeyUnsaved', { name: agent.name }));
        const field = body.querySelector('[name="config"]');
        body.querySelector('[data-run]')?.addEventListener('click', () => start(body));
        if (canRun) off = onRuns(() => body.isConnected && drawRun(body));
        body.querySelector('[data-copy-config]').addEventListener('click', () => (desktop ? exportConfig(body) : void copyText(field.value).then((ok) => ok && (toast(t('chat.agents.configCopied')), keep(scrim)))));
        field.addEventListener('copy', () => !desktop && keep(scrim));
        const select = body.querySelector('[name="use"]');
        select.addEventListener('change', (e) => {
          pick = e.target.value;
          redraw(body);
          if (!running || pick === OWN_PROGRAM) return;
          api('agentRunStart', ws, agent.id, { use: pick, name: agent.name }).catch((err) => {
            const had = runOf(ws, agent.id);
            if (had && choices.some((c) => c.id === had.use)) { pick = had.use; select.value = pick; redraw(body); }
            refused(body, err);
          });
        });
        body.querySelector('[data-get-runner]').addEventListener('click', () => api('openExternal', RUNNER_URL).catch(() => {}));
        body.querySelector('[name="join"]')?.addEventListener('change', (e) => { join = e.target.checked; if (!join) clearErrors(body); drawRun(body); });
        field.setSelectionRange(0, 0);
        field.scrollTop = 0;
        setTimeout(() => (canRun ? (running ? primaryOf(scrim) : body.querySelector('[data-run]')) : body.querySelector('[data-copy-config]'))?.focus(), 0);
      }
    });
  } finally { off(); if (desktop) api('agentRunRelease', ws, agent.id).catch(() => {}); }
  if (lost && !kept) keyLost(agent);
  return null;
}
const PICK_MAX = 7;
export async function newMessage(prefill = []) {
  const ws = K.CH.ws;
  if (!ws || K.isGuest()) return null;
  const people = () => activeMembers().filter((m) => m.id !== K.me() && m.role !== 'guest' && !isAgent(m) && !K.CH.blocks.has(m.id)).sort(byName);
  const picked = prefill.filter((id) => people().some((m) => m.id === id)).slice(0, PICK_MAX);
  const gate = { busy: false };
  let active = 0, finish = null, body = null, scrim = null;
  const view = () => {
    const query = body.querySelector('[name="to"]').value.trim();
    const q = fold(query);
    return dmPicker(activeMembers().sort(byName), { me: K.me(), blocks: K.CH.blocks, picked, query, matches: (m) => fold(displayName(m, t)).includes(q), membersMore: K.CH.view?.membersMore });
  };
  const shown = () => view().pick;
  const input = () => body.querySelector('[name="to"]');
  const chip = (id) => {
    const name = nameOf(id);
    const label = esc(t('chat.new.removePerson', { name }));
    return `<span class="ch-to-chip">${K.memberAvatar(id, 'ch-av-16')}<span class="ch-to-name">${esc(name)}</span><button type="button" class="ch-to-x" data-unpick="${esc(id)}" aria-label="${label}" title="${label}">${icons.close}</button></span>`;
  };
  const drawChips = () => (body.querySelector('[data-chips]').innerHTML = picked.map(chip).join(''));
  const drawList = () => {
    const v = view();
    const rows = v.pick;
    const full = picked.length >= PICK_MAX;
    if (active >= rows.length) active = Math.max(0, rows.length - 1);
    const ul = body.querySelector('[data-list]');
    ul.innerHTML = rows
      .map((m, i) => `<li role="option" id="ch-new-opt-${i}" class="ch-new-row${i === active && !full ? ' is-active' : ''}" data-pick="${esc(m.id)}" aria-selected="${i === active && !full}"${full ? ' aria-disabled="true"' : ''}>${K.memberAvatar(m.id, 'ch-av-24')}<span class="ch-person-name">${esc(displayName(m, t))}</span></li>`)
      .join('');
    ul.hidden = !rows.length;
    const off = body.querySelector('[data-off]');
    off.innerHTML = [
      ...v.blocked.map((m) => `<li class="ch-new-row is-off" data-off-row="blocked">${K.memberAvatar(m.id, 'ch-av-24')}<span class="ch-person-name">${esc(t('chat.new.blockedRow', { name: displayName(m, t) }))}</span><button type="button" class="link-btn" data-unblock="${esc(m.id)}">${esc(t('chat.block.unblock'))}</button></li>`),
      ...v.guests.map((m) => `<li class="ch-new-row is-off" data-off-row="guest">${K.memberAvatar(m.id, 'ch-av-24')}<span class="ch-new-off-text"><span class="ch-person-name">${esc(displayName(m, t))}</span><span class="field-help">${esc(t('chat.new.guestRow'))}</span></span></li>`)
    ].join('');
    off.hidden = !off.children.length;
    const none = body.querySelector('[data-none]');
    none.hidden = !v.empty;
    if (v.empty === 'nobody') none.innerHTML = `<span>${esc(t('chat.new.nobody', { workspace: wsName() }))}</span>${isAdmin() ? inviteButton() : ''}`;
    else if (v.empty === 'none') none.textContent = t('chat.new.none');
    ul.classList.toggle('is-full', full);
    body.querySelector('[data-limit]').hidden = !full;
    if (rows.length && !full) input().setAttribute('aria-activedescendant', `ch-new-opt-${active}`); else input().removeAttribute('aria-activedescendant');
    drawButton();
  };
  const drawButton = () => {
    const primary = primaryOf(scrim);
    primary.textContent = picked.length && openDmFor(picked) ? t('chat.new.open') : t('chat.new.start');
    primary.disabled = !picked.length || gate.busy;
  };
  const redrawPicked = () => { clearErrors(body); drawChips(); drawList(); input().focus(); };
  const pick = (id) => { if (!id || picked.includes(id) || picked.length >= PICK_MAX) return; picked.push(id); input().value = ''; redrawPicked(); };
  const unpick = (id) => { const i = picked.indexOf(id); if (i < 0) return; picked.splice(i, 1); redrawPicked(); };
  const showFailure = (err) => {
    const line = body.querySelector('[data-error=""]');
    line.textContent = K.errorText(err);
    line.hidden = false;
    if (!(err && err.code === 'blocked' && err.member)) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'link-btn';
    b.textContent = t('chat.block.unblock');
    b.addEventListener('click', async () => (await unblockMember(err.member)) && (clearErrors(body), drawList()));
    line.append(' ', b);
  };
  const submit = () => {
    if (gate.busy || !picked.length) return;
    const existing = openDmFor(picked);
    if (existing) return finish({ room: existing });
    return busyCall(gate, scrim, async () => finish(await api('chatStartDm', ws, picked.slice())), (err) => (drawButton(), showFailure(err)));
  };
  const res = await wsDialog({ title: t('chat.new.title'), buttons: [cancelButton(), submitButton(t('chat.new.start'), submit)],
    redraw: () => {
      const was = body.querySelectorAll('[data-list] [data-pick]')[active]?.dataset.pick;
      drawChips();
      const at = shown().findIndex((m) => m.id === was);
      if (at >= 0) active = at;
      drawList();
    },
    render(b, done) {
      body = b;
      finish = done;
      scrim = body.closest('.scrim');
      body.innerHTML = `<div class="form ch-form"><div class="ch-to" data-to><span class="ch-to-label" id="ch-new-to">${esc(t('chat.new.to'))}</span><span class="ch-to-chips" data-chips></span>
            <input type="text" name="to" class="ch-to-input" role="combobox" aria-expanded="true" aria-controls="ch-new-list" aria-labelledby="ch-new-to" autocomplete="off" spellcheck="false" placeholder="${esc(t('chat.new.search', { workspace: wsName() }))}"/></div>
          <ul class="ch-new-list" id="ch-new-list" role="listbox" aria-labelledby="ch-new-to" data-list></ul><ul class="ch-new-list ch-new-off" data-off hidden></ul><div class="ch-browse-none ch-new-none" role="status" data-none hidden></div>
          <p class="field-help ch-warn" data-limit hidden>${esc(t('chat.new.limit'))}</p><p class="note ch-host">${esc(t('chat.new.hostNote', { host: K.CH.state?.host || '' }))}</p>${errLine()}</div>`;
      const field = input();
      field.addEventListener('input', () => ((active = 0), drawList()));
      field.addEventListener('keydown', (e) => {
        const rows = shown();
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!rows.length) return;
          active = (active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
          drawList();
          body.querySelector('.ch-new-row.is-active')?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          if (field.value.trim() && rows[active]) pick(rows[active].id);
          else if (!field.value.trim() && picked.length) submit(); else if (rows[active]) pick(rows[active].id);
        } else if (e.key === 'Backspace' && !field.value && picked.length) { e.preventDefault(); unpick(picked[picked.length - 1]); }
      });
      body.addEventListener('mousedown', (e) => e.target.closest('[data-pick]') && e.preventDefault());
      body.addEventListener('click', (e) => {
        const x = e.target.closest('[data-unpick]');
        if (x) return unpick(x.dataset.unpick);
        const row = e.target.closest('[data-pick]');
        if (row && row.getAttribute('aria-disabled') !== 'true') return pick(row.dataset.pick);
        const un = e.target.closest('[data-unblock]');
        if (un) {
          un.disabled = true;
          return unblockMember(un.dataset.unblock).then((ok) => {
            if (!body.isConnected) return;
            if (!ok) return void (un.disabled = false);
            clearErrors(body);
            drawList();
            field.focus();
          });
        }
        if (e.target.closest('[data-invite]')) { done(null); return invitePeople(); }
        if (e.target.closest('[data-to]')) field.focus();
      });
      drawChips();
      drawList();
    }
  });
  if (!res || !res.room || ws !== K.CH.ws) return null;
  K.CH.rooms.set(res.room.id, K.CH.rooms.get(res.room.id) || res.room);
  K.openRoom(res.room.id);
  return res.room;
}
export async function leaveConversation(room) {
  const ws = K.CH.ws;
  if (!ws || !room) return false;
  const names = listFormat().format([...new Set(room.participants || [])].filter((id) => id !== K.me()).map(nameOf));
  const ok = room.closedReason
    ? confirmDialog(t('chat.leaveDm.removeTitle'), t('chat.leaveDm.bodyClosed'), t('chat.leaveDm.removeSubmit'), true)
    : confirmDialog(t('chat.leaveDm.title'), t('chat.leaveDm.body', { names }), t('chat.leaveDm.submit'), true);
  return confirmed(ws, ok, async () => { K.expectLeave(room.id); await api('chatLeaveDm', ws, room.id); K.afterLeave(room.id); }, () => K.cancelLeave(room.id));
}
