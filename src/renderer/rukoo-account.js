// Settings > Rukoo account: signing up and in, the devices, and what the account stores and shares. The main
// process does all key work (src/main/account/); passwords go there once and never come back.
import { t } from './i18n.js';
import { api, esc, toast, dialog, confirmDialog, numericDate, hhmm, fileSize, KEEP_OPEN } from './ui.js';
import { cancelButton, copyText } from './dom.js';
import { codeStep, codesFor } from './email-code.js';

const PROTOCOL_URL = 'https://github.com/MajesteitBart/rukoo/blob/main/server/PROTOCOL.md';
const SELF_HOST_URL = 'https://github.com/MajesteitBart/rukoo/blob/main/server/README.md';
const MIN_PASSWORD = 12;
const FILL_AGAIN_AFTER = 15000;
export const ACCOUNT_VIEWS = ['rukoo', 'rukoo-signup', 'rukoo-signin', 'rukoo-recover', 'rukoo-privacy'];
const LIVE_VIEWS = ['main', 'rukoo', 'rukoo-privacy'];
const hostOf = (url) => { try { return new URL(url).host; } catch (_) { return url || ''; } };
const platformName = (p) => (['win32', 'darwin', 'linux', 'android', 'web'].includes(p) ? t(`settings.rukoo.platform.${p}`) : esc(p || ''));
const WEB = () => window.mail?.platform === 'web';
const whereText = (info) => {
  const j = info && info.hosting && info.hosting.jurisdiction;
  return t(`settings.rukoo.where.${['eu', 'us', 'fedramp'].includes(j) ? j : 'any'}`);
};
const staticRow = (title, desc = '') => `
  <div class="row static"><div class="text"><div class="title">${title}</div>${desc ? `<div class="desc">${desc}</div>` : ''}</div></div>`;
// Team chat on the server as main decides it (contract 3.1), and whether an invitation works as an invite code (2.12).
const chatIn = (info) => Boolean(info && Array.isArray(info.features) && info.features.includes('workspaces-v1') && info.workspace && Array.isArray(info.workspace.versions) && info.workspace.versions.includes(1));
const inviteSignups = (info) => chatIn(info) && Boolean(info.workspace.inviteSignups);
const chatState = () => api('chatState').catch(() => null); // What team chat says now (contract 4.6), or null where main has none.
const looksLikeLink = (text) => /^https?:\/\//i.test(String(text || '').trim());
const passwordLabel = (label, name, auto, help = '') =>
  `<label>${esc(label)}<input type="password" name="${name}" autocomplete="${auto}"/>${help ? `\n      <span class="field-help">${esc(help)}</span>` : ''}</label>`;
function inviteField({ hidden, chatHelp, verified }) {
  const helps = [verified ? ['rukoo-invite-code-help', t('settings.rukoo.inviteOptionalHelp')] : null, chatHelp ? ['rukoo-invite-help', t('settings.rukoo.inviteChatHelp')] : null].filter(Boolean);
  const described = helps.length ? ` aria-describedby="${helps.map(([id]) => id).join(' ')}"` : '';
  const helpHtml = helps.map(([id, text]) => `<span class="field-help" id="${id}">${esc(text)}</span>`).join('');
  return `<label${hidden ? ' hidden data-invite-field' : ''}>${esc(t(verified ? 'settings.rukoo.inviteOptional' : 'settings.rukoo.invite'))}<input type="text" name="invite" spellcheck="false" autocomplete="off"${described}/>${helpHtml}</label>`;
}
export function showRecoveryKey(key) {
  return dialog({
    title: t('settings.rukoo.keyTitle'),
    wide: true,
    buttons: [{ get label() { return t('settings.rukoo.keySaved'); }, value: true }],
    render(body) {
      body.innerHTML = `<p>${esc(t('settings.rukoo.keyHelp'))}</p> <div class="recovery-key" data-recovery-key>${esc(key)}</div>
        <button type="button" class="btn sm secondary" data-copy>${esc(t('settings.rukoo.copy'))}</button>`;
      body.querySelector('[data-copy]').addEventListener('click', () => copyText(key).then((ok) => ok && toast(t('settings.rukoo.copied'))));
    }
  });
}
function passwordDialog(title, help, okLabel = t('settings.rukoo.continue'), danger = false, note = '') {
  const notes = (Array.isArray(note) ? note : [note]).filter(Boolean);
  return dialog({
    title,
    buttons: [
      cancelButton(),
      {
        label: okLabel,
        danger,
        value: (scrim) => { const input = scrim.querySelector('input[name="password"]'); if (!input.value) return input.focus(), KEEP_OPEN; return input.value; }
      }
    ],
    render(body) {
      body.innerHTML = `<div class="form" style="padding:0"> ${help ? `<p>${esc(help)}</p>` : ''} ${notes.map((n) => `<p data-note>${esc(n)}</p>`).join('')}
        ${passwordLabel(t('setup.fields.password'), 'password', 'current-password')}</div>`;
      body.querySelector('input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') body.closest('.dialog').querySelector('.buttons button:last-child').click();
      });
    }
  });
}
function changePasswordDialog() {
  return dialog({
    title: t('settings.rukoo.changePassword'),
    buttons: [
      cancelButton(),
      {
        get label() { return t('settings.rukoo.changePassword'); },
        value: (scrim) => {
          const field = (name) => scrim.querySelector(`[name="${name}"]`);
          const refuse = (name, text) => ((scrim.querySelector('[data-error]').textContent = text), field(name).focus(), KEEP_OPEN);
          const current = field('current').value;
          const next = field('next').value;
          if (!current) return field('current').focus(), KEEP_OPEN;
          if ([...next].length < MIN_PASSWORD) return refuse('next', t('account.errors.weak_password'));
          if (next !== field('repeat').value) return refuse('repeat', t('settings.rukoo.mismatch'));
          return { current, next };
        }
      }
    ],
    render(body) {
      body.innerHTML = `<div class="form" style="padding:0"> <p>${esc(t('settings.rukoo.changePasswordHelp'))}</p> ${passwordLabel(t('settings.rukoo.currentPassword'), 'current', 'current-password')}
        ${passwordLabel(t('settings.rukoo.newPassword'), 'next', 'new-password', t('settings.rukoo.passwordHelp'))} ${passwordLabel(t('settings.rukoo.repeat'), 'repeat', 'new-password')}
        <div class="error" data-error></div></div>`;
    }
  });
}
export function accountPages({ row, go, back, close = back, showChat = () => {}, rerender, current, promptDialog, jevOn = () => false }) {
  let status = null;
  let info = null;
  let infoFailed = false;
  let details = null;
  let detailsFailed = false;
  let generation = 0;
  let filled = { view: null, at: 0 };
  let drawnRow = null;
  const signedIn = () => Boolean(status && status.signedIn);
  const accountKey = (s) => (s && s.signedIn ? JSON.stringify([s.server || '', s.email || '', s.session || '']) : null);
  const rowShown = (s) => JSON.stringify(s ? [Boolean(s.signedIn), s.email || null, s.error || null, s.errorText || null, chatIn(s.info)] : null);
  const operatorOf = () => (info && info.operator && info.operator.name) || hostOf(status && status.server);
  function take(next) {
    const was = accountKey(status);
    status = next;
    if (was === accountKey(status)) return;
    generation += 1;
    [details, detailsFailed, filled] = [null, false, { view: null, at: 0 }];
  }
  async function prepare(view) {
    take(await api('accountStatus').catch(() => status));
    if (status && status.info) info = status.info;
    if (status && !status.server) info = null;
    if (view === 'rukoo-signup' && status && status.server && !info) { info = await api('accountServerInfo').catch(() => null); infoFailed = !info; }
  }
  function fill(view) {
    if (!status || !LIVE_VIEWS.includes(view) || (filled.view === view && Date.now() - filled.at < FILL_AGAIN_AFTER)) return;
    filled = { view, at: Date.now() };
    const jobs = [];
    if (status.server && view !== 'main') jobs.push(api('accountServerInfo').then((i) => ((info = i), (infoFailed = false))).catch(() => (infoFailed = true)));
    if (signedIn() && (view === 'rukoo' || view === 'rukoo-privacy')) {
      const asked = generation;
      const answer = api('accountDetails').then((d) => { if (generation === asked) [details, detailsFailed] = [d, false]; });
      jobs.push(answer.catch(() => { if (generation === asked) detailsFailed = true; }));
    }
    if (jobs.length) Promise.all(jobs).then(() => current() === view && rerender());
  }
  function onStatus(next) {
    take(next);
    if (next && next.info) info = next.info;
    const view = current();
    if (view === 'main') { if (rowShown(next) !== drawnRow) rerender(); } else if (LIVE_VIEWS.includes(view)) rerender();
  }
  const syncLine = () => {
    if (!status) return '';
    if (status.syncing) return esc(t('settings.rukoo.syncing'));
    if (status.error) return `<span class="error">${esc(status.errorText || '')}</span>`;
    const last = status.lastSync ? t('settings.account.lastSync', { date: numericDate(status.lastSync), time: hhmm(status.lastSync) }) : t('settings.rukoo.neverSynced');
    return esc(status.pending ? `${t('settings.rukoo.pending', { count: status.pending })} · ${last}` : last);
  };
  const serverRow = () => {
    const server = status && status.server;
    let desc = '';
    if (server && infoFailed && !info) desc = esc(t('settings.rukoo.serverUnreachable'));
    else if (server && info) desc = esc(`${t('settings.rukoo.serverRunBy', { operator: (info.operator && info.operator.name) || hostOf(server) })} · ${whereText(info)}`);
    const title = esc(server ? hostOf(server) : t('settings.rukoo.serverNone'));
    return WEB() ? staticRow(title, desc) : row({ title, desc, action: 'rukoo-server' });
  };
  function rowHtml() {
    drawnRow = rowShown(status);
    const title = signedIn() ? esc(status.email) : esc(t('settings.rukoo.rowSignIn'));
    const desc = signedIn() ? esc(t(WEB() ? 'settings.rukoo.webRowSignedInHelp' : 'settings.rukoo.rowSignedInHelp')) : esc(t(WEB() ? 'settings.rukoo.webRowSignedOut' : 'settings.rukoo.rowSignedOut'));
    const error = signedIn() && status.error ? ` · <span class="error">${esc(status.errorText || '')}</span>` : '';
    return row({ title, desc: desc + error, action: 'rukoo' });
  }
  const policyRow = (operator) => row({ title: esc(t('settings.rukoo.policy')), desc: esc(t('settings.rukoo.policyHelp', { operator })), action: 'rukoo-link:policy' });
  const privacyRow = () => row({ title: esc(t('settings.rukoo.privacy')), desc: esc(t('settings.rukoo.privacyHelp')), action: 'rukoo-go:rukoo-privacy' });
  const card = (rows, title = '') => `<div class="settings-group-title">${title}</div> <div class="card">${rows}</div>`;
  function webPolicyCard() {
    if (!WEB() || !(info && info.operator && info.operator.privacy)) return '';
    return card(policyRow(info.operator.name || hostOf(status && status.server)));
  }
  function signedOutPage() {
    return `
      <p class="settings-text">${esc(WEB() ? t('settings.rukoo.webIntro') : t('settings.rukoo.intro'))}</p>
      ${status && status.error === 'signed_out' ? `<p class="settings-text error">${esc(status.errorText || '')}</p>` : ''} ${card(serverRow(), esc(t('settings.rukoo.server')))}
      ${card(`${row({ title: esc(t('settings.rukoo.signUp')), action: 'rukoo-go:rukoo-signup' })}${row({ title: esc(t('settings.rukoo.signIn')), action: 'rukoo-go:rukoo-signin' })}${row({ title: esc(t('settings.rukoo.forgot')), action: 'rukoo-go:rukoo-recover' })}`)}
      ${WEB() ? webPolicyCard() : card(privacyRow())}`;
  }
  function devicesHtml() {
    if (detailsFailed && !details) return staticRow(esc(t('settings.rukoo.devicesUnavailable')));
    if (!details) return staticRow('<span class="spinner"></span>');
    const list = [...(details.devices || [])].sort((a, b) => Number(b.current) - Number(a.current) || (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
    return list .map((d) =>
        d.current
          ? staticRow(esc(d.name), `${esc(t('settings.rukoo.thisDevice'))} · ${platformName(d.platform)}`)
          : row({ title: esc(d.name), desc: `${esc(t('settings.rukoo.lastSeen', { date: numericDate(d.lastSeenAt || d.createdAt) }))} · ${platformName(d.platform)}`, action: `rukoo-device:${encodeURIComponent(d.id)}` })
      )
      .join('');
  }
  function signedInPage() {
    const by = info && info.operator && info.operator.name ? ` · ${t('settings.rukoo.serverRunBy', { operator: info.operator.name })}` : '';
    const web = WEB();
    const securityAndData = web
      ? ''
      : `${card(`${row({ title: esc(t('settings.rukoo.changePassword')), desc: esc(t('settings.rukoo.changePasswordHelp')), action: 'rukoo-password' })}${row({ title: esc(t('settings.rukoo.newKey')), desc: esc(t('settings.rukoo.newKeyHelp')), action: 'rukoo-newkey' })}`, esc(t('settings.rukoo.security')))}
      ${card(`${privacyRow()}${row({ title: esc(t('settings.rukoo.export')), desc: esc(t('settings.rukoo.exportHelp')), action: 'rukoo-export' })}`, esc(t('settings.rukoo.yourData')))}`;
    return `
      ${card(`${staticRow(esc(status.email), esc(hostOf(status.server) + by))}${web ? '' : row({ title: esc(t('settings.rukoo.syncNow')), desc: syncLine(), action: 'rukoo-sync' })}`, esc(t('settings.rukoo.account')))}
      ${card(devicesHtml(), esc(t('settings.rukoo.devices')))}
      ${securityAndData}
      ${card(`${row({ title: esc(t('settings.rukoo.signOut')), desc: esc(web ? t('settings.rukoo.webSignOutHelp') : t('settings.rukoo.signOutHelp')), action: 'rukoo-signout' })}${row({ title: esc(t('settings.rukoo.delete')), desc: esc(t('settings.rukoo.deleteHelp')), action: 'rukoo-delete', cls: 'danger' })}`)}`;
  }
  const passwordFields = (label) => `${passwordLabel(label, 'password', 'new-password', t('settings.rukoo.passwordHelp'))}
    ${passwordLabel(t('settings.rukoo.repeat'), 'repeat', 'new-password')}`;
  const submitRow = (label) => `<div class="error" data-error></div><div><button class="btn primary" type="submit">${esc(label)}</button></div>`;
  const emailField = () => `<label>${esc(t('setup.fields.email'))}<input type="email" name="email" autocomplete="username" spellcheck="false"/></label>`;
  function signUpPage() {
    if (info && info.signups === 'closed') return `<p class="settings-text">${esc(WEB() ? t('settings.rukoo.webClosed') : t('settings.rukoo.closed'))}</p>`;
    const invitation = WEB() && Boolean(status && status.invitation) && !(info && info.signups === 'invite' && !inviteSignups(info));
    return `<div class="card"><form class="form" data-form="rukoo-signup"> ${emailField()} ${passwordFields(t('setup.fields.password'))}
      ${invitation ? `<div class="field-help" data-invitation>${esc(t('settings.rukoo.webInvitation'))}</div>` : ''}
      ${info && info.signups === 'invite' ? inviteField({ hidden: invitation, chatHelp: inviteSignups(info), verified: codesFor(info, 'signup') }) : ''}
      <label class="inline"><input type="checkbox" name="understand"/> ${esc(t('settings.rukoo.understand'))}</label> ${submitRow(t('settings.rukoo.create'))} </form></div>${webPolicyCard()}`;
  }
  const signInPage = () => `<div class="card"><form class="form" data-form="rukoo-signin"> ${emailField()} ${passwordLabel(t('setup.fields.password'), 'password', 'current-password')}
      ${submitRow(t('settings.rukoo.signIn'))} </form></div>`;
  const recoverPage = () => `<p class="settings-text">${esc(t('settings.rukoo.recoverHelp'))}</p> <div class="card"><form class="form" data-form="rukoo-recover"> ${emailField()}
      <label>${esc(t('settings.rukoo.recoveryKeyField'))}<input type="text" name="recoveryKey" spellcheck="false" autocomplete="off" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"/></label>
      ${passwordFields(t('settings.rukoo.newPassword'))} ${submitRow(t('settings.rukoo.recoverSubmit'))} </form></div>`;
  function privacyPage() {
    const counts = (status && status.counts) || {};
    const corrections = (counts.override || 0) + (counts.sender || 0);
    const hosting = (info && info.hosting) || {};
    const country = hosting.country === 'US' ? t('settings.rukoo.country.US') : hosting.country || '';
    const unknown = esc(status && status.server ? t('settings.rukoo.serverUnreachable') : t('settings.rukoo.serverNone'));
    const usLaw = hosting.country === 'US' ? ` ${t('settings.rukoo.usLaw')}` : '';
    const sees = [t('settings.rukoo.see.email'), t('settings.rukoo.see.devices'), t('settings.rukoo.see.records'), t('settings.rukoo.see.ip')].map((s) => staticRow(esc(s))).join('');
    return `
      ${card(`${staticRow(esc(t('settings.rukoo.count.category', { count: counts.category || 0 })))}${staticRow(esc(t('settings.rukoo.count.classification', { count: counts.classification || 0 })))}${staticRow(esc(t('settings.rukoo.count.correction', { count: corrections })))}
        ${signedIn() && details && details.usage ? staticRow(esc(t('settings.rukoo.serverUsage', { size: fileSize(details.usage.bytes || 0) }))) : ''}`, esc(t(signedIn() ? 'settings.rukoo.stored' : 'settings.rukoo.storedLocal')))}
      <p class="settings-text">${esc(t('settings.rukoo.storedHelp'))}</p>
      ${card(`${sees}${staticRow(esc(t('settings.booking.privacyTitle')), esc(t('settings.booking.privacySee')))}`, esc(t('settings.rukoo.canSee')))}
      ${card(staticRow(esc(t('settings.rukoo.cantSeeHelp'))), esc(t('settings.rukoo.cantSee')))}
      ${card(`${info ? staticRow(esc(operatorOf()), esc(t('settings.rukoo.operatorHelp'))) : staticRow(unknown)}
        ${info && hosting.company ? staticRow(esc(hosting.company), esc(`${t('settings.rukoo.hostHelp', { country, where: whereText(info) })}${usLaw}`)) : ''}
        ${jevOn() ? staticRow(esc(t('settings.rukoo.typesafe')), esc(t('settings.rukoo.typesafeHelp'))) : ''}
        ${staticRow(esc(t('settings.rukoo.mailProviders')), esc(t('settings.rukoo.mailProvidersHelp')))}${staticRow(esc(t('settings.rukoo.nobodyElse')), esc(t('settings.rukoo.nobodyElseHelp')))}`, esc(t('settings.rukoo.services')))}
      ${card(`${info && info.operator && info.operator.privacy ? policyRow(operatorOf()) : ''}
        ${row({ title: esc(t('settings.rukoo.protocol')), desc: esc(t('settings.rukoo.protocolHelp')), action: 'rukoo-link:protocol' })}
        ${row({ title: esc(t('settings.rukoo.selfHost')), desc: esc(t('settings.rukoo.selfHostHelp')), action: 'rukoo-link:selfhost' })}`)}`;
  }
  function view(name) {
    if (name === 'rukoo') return { title: t('settings.rukoo.title'), body: signedIn() ? signedInPage() : signedOutPage() };
    if (name === 'rukoo-signup') return { title: t('settings.rukoo.signUp'), body: signUpPage() };
    if (name === 'rukoo-signin') return { title: t('settings.rukoo.signIn'), body: signInPage() };
    if (name === 'rukoo-recover') return { title: t('settings.rukoo.forgot'), body: recoverPage() };
    return { title: t('settings.rukoo.privacy'), body: privacyPage() };
  }
  const steps = new WeakMap();
  function stepOf(form) {
    if (!steps.has(form)) {
      const errorEl = form.querySelector('[data-error]');
      const purpose = form.dataset.form === 'rukoo-signup' ? 'signup' : 'unlock';
      steps.set(form, codeStep({ host: form, before: errorEl, purpose, emailField: form.querySelector('[name="email"]'), errorEl }));
    }
    return steps.get(form);
  }
  async function submit(form) {
    const f = new FormData(form);
    const err = form.querySelector('[data-error]');
    const btn = form.querySelector('button[type=submit]');
    const label = btn.textContent;
    const stop = (message, name) => { err.textContent = message; if (name) form.querySelector(`[name="${name}"]`).focus(); };
    const ready = () => { btn.disabled = false; btn.textContent = label; };
    err.textContent = '';
    const kind = form.dataset.form;
    const password = String(f.get('password') || '');
    if (kind !== 'rukoo-signin') {
      if ([...password].length < MIN_PASSWORD) return stop(t('account.errors.weak_password'), 'password');
      if (password !== f.get('repeat')) return stop(t('settings.rukoo.mismatch'), 'repeat');
    }
    if (kind === 'rukoo-signup' && f.get('understand') !== 'on') return stop(t('settings.rukoo.needUnderstand'), 'understand');
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span>${esc(t('settings.rukoo.working'))}`;
    try {
      const email = String(f.get('email') || '');
      const step = stepOf(form);
      const signedInToast = () => toast(WEB() ? t('settings.rukoo.webSignedIn') : t('settings.rukoo.signedIn'));
      if (kind === 'rukoo-signup') {
        const invite = String(f.get('invite') || '');
        const out = await step.submit(email, (emailCode) => api('accountSignUp', { email, password, invite, emailCode }), { invited: Boolean(invite.trim()) && !looksLikeLink(invite) });
        if (!out.done) return ready();
        await showRecoveryKey(out.result.recoveryKey);
        toast(WEB() ? t('settings.rukoo.webWelcome') : t('settings.rukoo.welcome'));
      } else if (kind === 'rukoo-signin') {
        const out = await step.submit(email, (emailCode) => api('accountSignIn', { email, password, emailCode }));
        if (!out.done) return ready();
        signedInToast();
      } else {
        const recoveryKey = String(f.get('recoveryKey') || '');
        const out = await step.submit(email, (emailCode) => api('accountRecover', { email, recoveryKey, password, emailCode }));
        if (!out.done) return ready();
        signedInToast();
      }
      take(await api('accountStatus').catch(() => status));
      filled = { view: null, at: 0 };
      // A sign-up with an invitation link left a pending join: Settings closes back to Chat, which opens the Join dialog with the link (contract 3.3, 5.10).
      const chat = kind === 'rukoo-signup' ? await chatState() : null;
      if (chat && chat.pendingJoin) { close(); showChat(); return; }
      back();
    } catch (ex) {
      const field = kind === 'rukoo-signup' && ex.code === 'invite_required' ? form.querySelector('[data-invite-field]') : null;
      const refused = Boolean(field) && !String(f.get('invite') || '').trim();
      if (field) { field.hidden = false; form.querySelector('[data-invitation]')?.remove(); }
      stop(refused ? t('settings.rukoo.webInvitationGone') : ex.message, field ? 'invite' : undefined);
      ready();
    }
  }
  const run = async (work, done) => {
    try {
      const res = await work();
      if (done) toast(done);
      return res;
    } catch (err) { toast(err.message, 6000); return null; } finally { filled = { view: null, at: 0 }; await prepare(); rerender(); }
  };
  async function click(a) {
    if (a === 'rukoo') return go('rukoo'), true;
    if (a.startsWith('rukoo-go:')) return go(a.slice(9)), true;
    if (a.startsWith('rukoo-link:')) {
      const which = a.slice(11);
      const url = which === 'policy' ? info && info.operator && info.operator.privacy : which === 'protocol' ? PROTOCOL_URL : SELF_HOST_URL;
      if (url) api('openExternal', url);
      return true;
    }
    if (a.startsWith('rukoo-device:')) {
      const id = decodeURIComponent(a.slice(13));
      const device = details && (details.devices || []).find((d) => d.id === id);
      const name = device ? device.name : id;
      const ok = await confirmDialog(t('settings.rukoo.removeDevice', { name }), t('settings.rukoo.removeDeviceHelp', { name }), t('settings.rukoo.removeDeviceAction'), true);
      if (ok) await run(() => api('accountRemoveDevice', id), t('settings.rukoo.deviceRemoved'));
      return true;
    }
    switch (a) {
      case 'rukoo-server': {
        const v = await promptDialog(t('settings.rukoo.serverPrompt'), (status && status.server) || '', { placeholder: 'https://' });
        if (v === null) return true;
        [info, infoFailed] = [null, false];
        await run(() => api('accountSetServer', v.trim()), t('settings.rukoo.serverSaved'));
        return true;
      }
      case 'rukoo-sync': await run(() => api('accountSync'), t('settings.rukoo.synced')); return true;
      case 'rukoo-password': {
        const v = await changePasswordDialog();
        if (v) await run(() => api('accountChangePassword', v.current, v.next), t('settings.rukoo.passwordChanged'));
        return true;
      }
      case 'rukoo-newkey': {
        const password = await passwordDialog(t('settings.rukoo.newKey'), t('settings.rukoo.newKeyHelp'));
        if (!password) return true;
        const res = await run(() => api('accountNewRecoveryKey', password));
        if (res) await showRecoveryKey(res.recoveryKey);
        return true;
      }
      case 'rukoo-export': { const file = await run(() => api('accountExport')); if (file) toast(t('settings.rukoo.exported')); return true; }
      case 'rukoo-signout': {
        // Unsent chat messages live in the chat cache, which goes with the session (contract 3.4); in a browser every
        // tab shares the session, so the other tabs' unsent messages (unsentElsewhere, src/web/host.js) go too.
        const chat = await chatState();
        const web = WEB();
        const count = chat ? (Number(chat.unsent) || 0) + (web ? Number(chat.unsentElsewhere) || 0 : 0) : 0;
        const unsent = count > 0 ? ` ${t(web ? 'settings.rukoo.webUnsentChat' : 'settings.rukoo.unsentChat', { count })}` : '';
        const expect = web ? [{ email: status && status.email }] : [];
        const ok = await confirmDialog(t('settings.rukoo.signOut'), `${web ? t('settings.rukoo.webSignOutHelp') : t('settings.rukoo.signOutHelp')}${unsent}`, t('settings.rukoo.signOut'));
        if (ok) await run(() => api('accountSignOut', ...expect), t('settings.rukoo.signedOut'));
        return true;
      }
      case 'rukoo-delete': {
        const chat = await chatState();
        const note = [chat && chat.available ? t('settings.rukoo.deleteChatNote') : '', WEB() ? t('settings.rukoo.webDeleteBooking') : ''];
        const expect = WEB() ? [{ email: status && status.email }] : [];
        const password = await passwordDialog(t('settings.rukoo.delete'), t('settings.rukoo.deleteHelp'), t('settings.rukoo.delete'), true, note);
        if (password) await run(() => api('accountDelete', password, ...expect), t('settings.rukoo.deleted'));
        return true;
      }
    }
    return false;
  }
  return { prepare, fill, onStatus, rowHtml, view, submit, click };
}
