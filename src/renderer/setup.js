// The setup page: on first run the setup wizard (RUK-314), with only the steps the chosen modules bring; elsewhere, such
// as Add account, the plain provider grid. Both use the same sign-in forms: the provider's, Google's browser sign-in
// and team chat's link and account forms.
import { t, languages, getLanguage, getLocale, setLanguage, localize } from './i18n.js';
import { icons, providerLogos } from './icons.js';
import { api, applyTheme, brandLogo, esc, toast } from './ui.js';
import { showRecoveryKey } from './rukoo-account.js';
import { codeStep, codesFor } from './email-code.js';
import { setUpCategories } from './whats-new.js';
import { DEFAULT_MODULES, MODULES, stepsOf, hiddenFor, previewModes, needsMail, osOf, VOICE_DOWNLOADS, voiceCard, canOpen } from './setup-plan.js';

const ORDER = ['google', 'office365', 'outlook', 'yahoo', 'exchange', 'other'];
const MIN_PASSWORD = 12;
const GOOGLE_GUIDE = 'https://help.rukoo.io/mail/google-sign-in/';
const OS_NAME = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };
let current = null;
const chatSteps = new WeakMap();
let wizardWanted = null; // Whether the first-run page is the wizard (main's setupWizardState): always for people, and for hidden test windows that ask for it. Asked once.
const wizardOn = () => (wizardWanted ||= api('setupWizardState').then((s) => Boolean(s && s.show), () => false));
export function closeSetup({ firstOnly = false } = {}) {
  if (!current || (firstOnly && !current.first)) return true;
  if (firstOnly && current.busy()) return false;
  current.close();
  return true;
}
export function setupChatChanged() { current?.chatChanged(); }
export function openSetup(ctx, { first = false, chat = null, added = null, offerChatOnly = false } = {}) {
  if (current && current.first) first = true;
  current?.close({ quiet: true });
  document.querySelector('.page.setup')?.remove();
  const page = document.createElement('div');
  page.className = 'page setup';
  if (first) page.dataset.first = '1';
  document.getElementById('overlays').appendChild(page);
  let providers = ctx.S.data.providers;
  let chatLink = null;
  let wz = null;
  const cancelGoogle = () => api('googleCancel').catch(() => {});
  const close = ({ quiet = false } = {}) => {
    cancelGoogle();
    wz?.stop();
    page.remove();
    document.removeEventListener('keydown', onKey, true);
    if (current && current.page === page) current = null;
    if (!quiet) document.dispatchEvent(new Event('rukoo:setup-closed'));
  };
  const back = () => {
    if (wz) return wz.back();
    const step = page.querySelector('[data-chat-step]')?.dataset.chatStep;
    if (step === 'account' && chatLink) return showChatLink(chatLink.link);
    if (chat && step) return close();
    showGrid();
  };
  const onKey = (e) => {
    if (e.key !== 'Escape' || document.querySelector('.scrim')) return;
    e.stopPropagation();
    if (wz) return wz.escape();
    if (page.querySelector('.login')) back(); else if (!first) close();
  };
  document.addEventListener('keydown', onKey, true);
  current = { page, first, close, chatChanged: () => (wz ? wz.chatChanged() : renderChatOffer()), busy: () => Boolean(wz && wz.started()) };
  if (!ctx.chatOffer()) api('chatRetryInfo').catch(() => {});
  const submitOf = (form) => form.querySelector('button[type=submit]') || (form.id ? page.querySelector(`button[type="submit"][form="${form.id}"]`) : null);
  const spin = (btn, text) => { btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>${esc(text)}`; };
  const setPage = (markup) => (page.innerHTML = markup);
  const backButton = (s = 'grid') => `<button class="icon-btn setup-back" data-s="${s}" data-i18n-title="common.actions.back" title="${esc(t('common.actions.back'))}">${icons.back}</button>`;
  const loginHead = (logo, title, cls = 'logo') => `<div class="login-head"><span class="${cls}">${logo}</span><h2>${esc(title)}</h2></div>`;
  const chatHead = (title) => loginHead(icons.chat, title, 'logo setup-chat-logo');
  const showLoginPage = (backTo, head, body, step = '') => setPage(`${backButton(backTo)} <div class="setup-inner login"${step ? ` data-chat-step="${step}"` : ''}> ${head} ${body} </div>`);
  const actions = (left, right = '') => `<div class="actions"> ${left} <span></span> ${right} </div>`;
  const formId = (embedded) => (embedded ? 'id="wz-form"' : '');
  function renderChatOffer() { // Team chat without a mail account (RUK-234): on a server that has it, for someone not signed in to Rukoo yet.
    const box = page.querySelector('[data-setup-chat]');
    if (!box) return;
    const on = ctx.chatOffer();
    if (on === !box.hidden && box.childElementCount) return;
    box.hidden = !on;
    box.innerHTML = on
      ? `<span class="setup-chat-ic" aria-hidden="true">${icons.chat}</span> <div class="setup-chat-text"> <h2 id="setup-chat-title">${esc(t('setup.chat.title'))}</h2> <p>${esc(t('setup.chat.body'))}</p>
          <div class="setup-chat-actions"> <button class="btn secondary" data-s="chat-link">${icons.link}<span>${esc(t('chat.workspace.join'))}</span></button> <button class="link-btn" data-s="chat-account">${esc(t('setup.chat.account'))}</button> </div> </div>`
      : '';
  }
  const chatLinkForm = (value = '', { embedded = false } = {}) => `<form class="form" data-form="chat-link" autocomplete="off" ${formId(embedded)}> ${embedded ? '' : `<p class="setup-chat-lead">${esc(t('setup.chat.linkHelp'))}</p>`} <label>${esc(t('chat.join.link'))}<input type="text" name="link" spellcheck="false" placeholder="https://…/join#w=…" value="${esc(value)}"/></label>
      <div class="error" data-error></div> ${embedded ? '' : actions(`<button type="button" class="link-btn" data-s="chat-nolink">${esc(t('setup.chat.noLink'))}</button>`, `<button class="btn primary" type="submit">${esc(t('setup.chat.continue'))}</button>`)} </form>`;
  function showChatLink(value = '') {
    showLoginPage('chat-back', chatHead(t('setup.chat.linkTitle')), chatLinkForm(value), 'link');
    const field = page.querySelector('[name="link"]');
    field.focus();
    if (value) field.select();
  }
  async function checkChatLink(form) {
    const err = form.querySelector('[data-error]');
    const btn = submitOf(form);
    const field = form.querySelector('[name="link"]');
    const text = String(new FormData(form).get('link') || '').trim();
    err.textContent = '';
    if (!text) return (err.textContent = t('chat.join.badLink')), field.focus();
    btn.disabled = true;
    try {
      const checked = await api('chatCheckLink', text);
      if (wz) {
        btn.disabled = false;
        if (!wz.linkWanted(form)) return;
        chatLink = checked;
        return wz.linkChecked();
      }
      chatLink = checked;
      showChatAccount({ mode: 'signup' });
    } catch (ex) {
      if (!page.isConnected) return;
      btn.disabled = false;
      const own = ctx.chatHost();
      if (ex.code === 'other_server') err.textContent = t('setup.chat.otherServer', { host: linkHost(text) || '?', own });
      else err.textContent = ex.code === 'bad_link' || ex.code === 'invalid' ? t('chat.join.badLink') : ex.message;
      field.focus();
    }
  }
  async function accountServer() {
    const status = await api('accountStatus').catch(() => null);
    let info = status && status.info;
    if (!info && status && status.server) info = await api('accountServerInfo').catch(() => null);
    return { status, info };
  }
  function chatAccountForm({ mode = 'signup', server = {}, embedded = false } = {}) {
    const { status, info } = server;
    const signups = info && info.signups;
    const closed = signups === 'closed';
    const signIn = mode === 'signin' || closed;
    // On an invite-only server an invitation link stands in for the invite code where the server says so (contract 2.12).
    const linkIsCode = Boolean(chatLink && info && info.workspace && info.workspace.inviteSignups);
    const askCode = !signIn && signups === 'invite' && !linkIsCode;
    const host = ctx.chatHost() || hostOf(status && status.server);
    const lead = chatLink ? t('setup.chat.accountLeadLink', { host }) : t('setup.chat.accountLead', { host });
    const privacy = embedded
      ? ''
      : `<p class="setup-chat-lead setup-chat-privacy">${icons.lock}<span><b>${esc(t('whatsNew.account.e2e'))}</b> ${esc(t('setup.wizard.account.e2eText'))} <b>${esc(t('setup.wizard.account.chatTitle'))}</b> ${esc(t('setup.wizard.account.chatText'))}</span></p>`;
    const invite = !askCode
      ? ''
      : codesFor(info, 'signup')
        ? `<label>${esc(t('settings.rukoo.inviteOptional'))}<input type="text" name="invite" spellcheck="false" autocomplete="off" aria-describedby="setup-invite-help"/><span class="field-help" id="setup-invite-help">${esc(t('settings.rukoo.inviteOptionalHelp'))}</span></label>`
        : `<label>${esc(t('settings.rukoo.invite'))}<input type="text" name="invite" spellcheck="false" autocomplete="off"/></label>`;
    const toggle = closed ? '<span></span>' : `<button type="button" class="link-btn" data-s="${signIn ? 'chat-to-signup' : 'chat-to-signin'}">${esc(t(signIn ? 'setup.chat.toSignUp' : 'setup.chat.toSignIn'))}</button>`;
    return `<form class="form" data-form="${signIn ? 'chat-signin' : 'chat-signup'}" autocomplete="off" ${formId(embedded)}>
      ${!embedded || chatLink ? `<p class="setup-chat-lead">${esc(lead)}</p>` : ''} ${privacy} ${closed && mode !== 'signin' ? `<p class="setup-chat-lead">${esc(t('settings.rukoo.closed'))}</p>` : ''}
      <label>${esc(t('setup.fields.email'))}<input type="email" name="email" autocomplete="username" spellcheck="false" placeholder="${esc(t('setup.fields.emailExample'))}"/></label> <label>${esc(t('setup.fields.password'))}<input type="password" name="password" autocomplete="${signIn ? 'current-password' : 'new-password'}"/> ${signIn ? '' : `<span class="field-help">${esc(t('settings.rukoo.passwordHelp'))}</span>`}</label>
      ${signIn ? '' : `<label>${esc(t('settings.rukoo.repeat'))}<input type="password" name="repeat" autocomplete="new-password"/></label>`} ${invite}
      ${signIn ? '' : `<label class="inline"><input type="checkbox" name="understand"/> ${esc(t('settings.rukoo.understand'))}</label>`} <div class="error" data-error></div> ${embedded ? '' : actions(toggle, `<button class="btn primary" type="submit">${esc(signIn ? t('settings.rukoo.signIn') : t('settings.rukoo.create'))}</button>`)}
    </form>`;
  }
  async function showChatAccount({ mode = 'signup' } = {}) {
    const server = await accountServer();
    if (!page.isConnected) return;
    const signIn = mode === 'signin' || (server.info && server.info.signups === 'closed');
    showLoginPage('chat-back', chatHead(signIn ? t('setup.chat.signInTitle') : t('setup.chat.signUpTitle')), chatAccountForm({ mode, server }), 'account');
    page.querySelector('[name="email"]').focus();
  }
  async function submitChatAccount(form) {
    const f = new FormData(form);
    const err = form.querySelector('[data-error]');
    const btn = submitOf(form);
    const label = btn.textContent;
    const signIn = form.dataset.form === 'chat-signin';
    const email = String(f.get('email') || '').trim();
    const password = String(f.get('password') || '');
    const stop = (message, name) => { err.textContent = message; if (name) form.querySelector(`[name="${name}"]`)?.focus(); };
    const ready = () => { btn.disabled = false; btn.textContent = label; };
    err.textContent = '';
    if (!email) return stop(t('account.errors.invalid_email'), 'email');
    if (signIn && !password) return stop(t('account.errors.unauthorized'), 'password');
    if (!signIn) {
      if ([...password].length < MIN_PASSWORD) return stop(t('account.errors.weak_password'), 'password');
      if (password !== f.get('repeat')) return stop(t('settings.rukoo.mismatch'), 'repeat');
      if (f.get('understand') !== 'on') return stop(t('settings.rukoo.needUnderstand'), 'understand');
    }
    spin(btn, t('settings.rukoo.working'));
    const join = chatLink ? chatLink.link : '';
    if (!chatSteps.has(form)) chatSteps.set(form, codeStep({ host: form, before: err, purpose: signIn ? 'unlock' : 'signup', emailField: form.querySelector('[name="email"]'), errorEl: err }));
    const step = chatSteps.get(form);
    try {
      if (signIn) {
        const out = await step.submit(email, (emailCode) => api('accountSignIn', { email, password, join, emailCode }));
        if (!out.done) return ready();
        toast(t('settings.rukoo.signedIn'));
      } else {
        const invite = String(f.get('invite') || '').trim();
        const out = await step.submit(email, (emailCode) => api('accountSignUp', { email, password, invite, join, emailCode }), { invited: Boolean(invite) });
        if (!out.done) return ready();
        await showRecoveryKey(out.result.recoveryKey);
        toast(t('settings.rukoo.welcome'));
      }
    } catch (ex) { if (!page.isConnected) return; ready(); return stop(ex.message); }
    if (wz) return wz.accountDone({ email, joined: Boolean(join), form });
    close();
    await ctx.enterChat();
  }
  function showGrid() {
    const settings = first && ctx.settingsFromSetup && ctx.settingsFromSetup();
    const tiles = ORDER.map((id) => `<button class="provider" data-provider="${id}"><span class="logo">${providerLogos[id]}</span><span>${esc(providers.find((x) => x.id === id).label)}</span></button>`).join('');
    setPage(`
      ${first ? '' : backButton('close')}
      ${settings ? `<button class="icon-btn setup-settings" data-s="settings" data-i18n-title="settings.title.short" title="${esc(t('settings.title.short'))}" aria-label="${esc(t('settings.title.short'))}">${icons.settings}</button>` : ''}
      <div class="setup-inner"> ${first ? brandLogo('setup-logo') : ''} <h1 data-i18n="setup.title">${esc(t('setup.title'))}</h1>
        <label class="setup-language"><span>${esc(t('setup.language.label'))}</span> <select data-s="language" aria-label="${esc(t('setup.language.label'))}"> ${languages.map((language) => `<option value="${language.code}" ${language.code === getLanguage() ? 'selected' : ''}>${esc(language.name)}</option>`).join('')} </select> </label>
        <div class="provider-grid"> ${tiles} </div> <button class="setup-demo" data-s="demo" data-i18n="setup.demo.action">${esc(t('setup.demo.action'))}</button> ${offerChatOnly ? `<button class="setup-demo" style="margin-top:4px" data-s="chat-only" data-i18n="setup.chatOnly.action">${esc(t('setup.chatOnly.action'))}</button>` : ''} <section class="setup-chat" data-setup-chat aria-labelledby="setup-chat-title" hidden></section>
      </div>`);
    renderChatOffer();
  }
  const googleView = ({ embedded = false } = {}) => `<p class="note" data-i18n="setup.google.help">${esc(t('setup.google.help'))}</p> <div class="error" data-error style="margin-top:14px"></div>
      <div class="actions" style="margin-top:22px"> <button class="link-btn" data-s="password-mode" data-i18n="setup.google.passwordMode">${esc(t('setup.google.passwordMode'))}</button>
        ${embedded ? '' : `<button class="btn primary" data-s="google" data-i18n="setup.google.action">${esc(t('setup.google.action'))}</button>`} </div>
      <div class="google-wait" hidden> <span class="spinner" aria-hidden="true"></span> <span data-i18n="setup.google.wait">${esc(t('setup.google.wait'))}</span>
        <button class="link-btn" data-s="google-cancel" data-i18n="common.actions.cancel">${esc(t('common.actions.cancel'))}</button> </div>`;
  async function googleSignIn() {
    const btn = page.querySelector('[data-s="google"]');
    const wait = page.querySelector('.google-wait');
    const err = page.querySelector('[data-error]');
    btn.disabled = true;
    wait.hidden = false;
    err.textContent = '';
    try {
      done(await api('googleSignIn'), btn);
    } catch (ex) {
      if (!page.isConnected) return;
      if (!/geannuleerd|cancelled/i.test(ex.message)) err.textContent = ex.message;
      btn.disabled = false;
      wait.hidden = true;
    }
  }
  const appPasswordLink = (id) => `<button type="button" class="link-btn" data-s="app-password" data-app-password="${esc(id)}" data-i18n="setup.appPassword.create">${esc(t('setup.appPassword.create'))}${icons.popOut}</button>`;
  const appPasswordUrl = (id) => providers.find((x) => x.id === id)?.appPasswordUrl || null;
  const loginTitle = (id) => (id === 'other' ? t('setup.signIn.otherTitle') : t('setup.signIn.title', { provider: providers.find((x) => x.id === id).label }));
  const googleAdvanced = () => `<details class="setup-advanced"> <summary>${icons.chevronRight}<span data-i18n="setup.google.advanced">${esc(t('setup.google.advanced'))}</span></summary>
      <div class="setup-advanced-body"> <p data-i18n="setup.google.unavailable">${esc(t('setup.google.unavailable'))}</p> <p data-i18n="setup.google.importHelp">${esc(t('setup.google.importHelp'))}</p>
        <div class="setup-advanced-actions"> <button type="button" class="btn sm secondary" data-s="import-google" data-i18n="setup.google.import">${esc(t('setup.google.import'))}</button>
          <button type="button" class="link-btn" data-s="open-url" data-url="${esc(GOOGLE_GUIDE)}"><span data-i18n="setup.google.guide">${esc(t('setup.google.guide'))}</span>${icons.popOut}</button> </div> </div>
    </details>`;
  function loginForm(id, { email = '', embedded = false } = {}) {
    const p = providers.find((x) => x.id === id);
    const manual = p.manual;
    const appPassword = Boolean(p.appPasswordUrl);
    const passwordHint = appPassword ? 'setup.fields.appPasswordHint' : 'setup.fields.passwordHint';
    const server = (kind, key, label) => `<div class="two"><label data-i18n="${key}">${esc(label)}<input type="text" name="${kind}Host" value="${esc(p[kind].host)}"/></label>
              <label data-i18n="setup.fields.port">${esc(t('setup.fields.port'))}<input type="number" name="${kind}Port" value="${p[kind].port}"/></label>
              <label class="inline"><input type="checkbox" name="${kind}Secure" ${p[kind].secure ? 'checked' : ''}/> SSL/TLS</label></div>`;
    const caldav = id === 'google'
      ? ''
      : `<label data-i18n="settings.server.caldav">${esc(t('settings.server.caldav'))}<input type="text" name="caldavUrl" spellcheck="false" data-i18n-placeholder="settings.server.caldavPlaceholder" placeholder="${esc(t('settings.server.caldavPlaceholder'))}"/>
              <span class="field-help" data-i18n="settings.server.caldavHelp">${esc(t('settings.server.caldavHelp'))}</span></label>`;
    return `<form class="form" autocomplete="off" data-login="${esc(id)}" ${formId(embedded)}>
        <label data-i18n="setup.fields.email">${esc(t('setup.fields.email'))}<input type="email" name="email" required data-i18n-placeholder="setup.fields.emailExample" placeholder="${esc(t('setup.fields.emailExample'))}" spellcheck="false" value="${esc(email)}"/></label>
        ${appPassword ? `<div class="setup-callout">${icons.info}<div><p>${esc(p.note)}</p>${appPasswordLink(id)}</div></div>` : ''}
        <label data-i18n="setup.fields.password">${esc(t('setup.fields.password'))}<span class="pw"><input type="password" name="password" required data-i18n-placeholder="${passwordHint}" placeholder="${esc(t(passwordHint))}"/>
          <button type="button" class="icon-btn" data-s="pw" data-i18n-title="setup.fields.showPassword" title="${esc(t('setup.fields.showPassword'))}">${icons.eye}</button></span></label>
        ${appPassword ? '' : `<div class="note">${esc(p.note)}</div>`} <div class="manual" ${manual ? '' : 'hidden'}> <div class="form" style="padding:0">
            <label data-i18n="setup.fields.username">${esc(t('setup.fields.username'))}<input type="text" name="user" data-i18n-placeholder="setup.fields.usernameHint" placeholder="${esc(t('setup.fields.usernameHint'))}" spellcheck="false"/></label>
            ${server('imap', 'setup.fields.imap', t('setup.fields.imap'))} ${server('smtp', 'setup.fields.smtp', t('setup.fields.smtp'))} ${caldav} </div> </div>
        <div class="error" data-error></div> ${actions(`<button type="button" class="link-btn" data-s="manual" ${manual ? 'hidden' : ''}>${esc(t('setup.manual.action'))}</button>`, embedded ? '' : `<button class="btn primary" type="submit" data-i18n="setup.signIn.action">${esc(t('setup.signIn.action'))}</button>`)}
      </form> ${id === 'google' && !ctx.S.data.googleAvailable ? googleAdvanced() : ''}`;
  }
  function wireLogin(id) {
    const form = page.querySelector('form[data-login]');
    if (!form) return;
    const { email, imapHost, smtpHost } = form.elements;
    const suggest = () => {
      const domain = email.value.split('@')[1];
      if (!domain || (id !== 'other' && id !== 'exchange')) return;
      if (!imapHost.dataset.touched) imapHost.value = `imap.${domain}`;
      if (!smtpHost.dataset.touched) smtpHost.value = `smtp.${domain}`;
    };
    email.addEventListener('input', suggest);
    form.querySelectorAll('[name=imapHost],[name=smtpHost]').forEach((i) => i.addEventListener('input', () => (i.dataset.touched = '1')));
    if (!email.value) return email.focus();
    suggest();
    form.elements.password.focus();
  }
  function showLogin(id, { forcePassword = false } = {}) {
    if (id === 'google' && !forcePassword && ctx.S.data.googleAvailable) return showLoginPage('grid', loginHead(providerLogos.google, t('setup.google.title')), googleView());
    showLoginPage('grid', loginHead(providerLogos[id], loginTitle(id)), loginForm(id));
    wireLogin(id);
  }
  page.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    if (form.dataset.form === 'chat-link') return checkChatLink(form);
    if (form.dataset.form === 'chat-signup' || form.dataset.form === 'chat-signin') return submitChatAccount(form);
    if (!form.dataset.login) return;
    const id = form.dataset.login;
    const p = providers.find((x) => x.id === id);
    const f = new FormData(form);
    const err = form.querySelector('[data-error]');
    const btn = submitOf(form);
    const manualShown = !form.querySelector('.manual').hidden;
    const emailValue = String(f.get('email')).trim();
    const input = { provider: id, email: emailValue, password: f.get('password') };
    if (manualShown) {
      const user = String(f.get('user') || '').trim() || emailValue;
      for (const kind of ['imap', 'smtp']) input[kind] = { host: String(f.get(`${kind}Host`)).trim(), port: Number(f.get(`${kind}Port`)), secure: f.get(`${kind}Secure`) === 'on', user };
      const caldav = String(f.get('caldavUrl') || '').trim();
      if (caldav) input.caldav = { url: caldav };
    }
    spin(btn, t('setup.signIn.pending'));
    err.textContent = '';
    try {
      done(await api('addAccount', input), form);
    } catch (ex) {
      if (!page.isConnected) return;
      btn.disabled = false;
      btn.textContent = t('setup.signIn.action');
      const refused = ex.code === 'auth';
      if (refused && ex.appPasswordProvider && ex.appPasswordProvider === id && p && p.appPasswordUrl) err.textContent = t('setup.appPassword.refused', { provider: p.label });
      else {
        err.textContent = ex.message;
        if (refused && appPasswordUrl(ex.appPasswordProvider)) err.insertAdjacentHTML('beforeend', `<div>${appPasswordLink(ex.appPasswordProvider)}</div>`);
      }
      if (!manualShown && !refused && /IMAP|SMTP|server|Verbinding|time-out/i.test(ex.message)) { form.querySelector('.manual').hidden = false; form.querySelector('[data-s="manual"]').hidden = true; }
    }
  });
  page.addEventListener('change', async (e) => {
    if (e.target.dataset.s !== 'language') return;
    const select = e.target;
    select.disabled = true;
    try { await changeLanguage(select.value); showGrid(); await ctx.refresh(); } catch (error) { select.disabled = false; toast(error.message, 5000); }
  });
  async function changeLanguage(code) {
    await api('updateSettings', { language: code });
    ctx.S.data = await api('state');
    setLanguage(ctx.S.data.settings.language);
    providers = ctx.S.data.providers;
    localize();
  }
  async function done(acc, from = null) {
    if (wz) return wz.mailAdded(acc, from);
    close();
    toast(t('setup.account.added', { email: acc.email }));
    ctx.S.scope = 'all';
    ctx.S.view = 'inbox';
    await ctx.refresh();
    added?.();
  }
  const attempt = async (b, work) => {
    try { b.disabled = true; await work(); } catch (ex) { b.disabled = false; toast(ex.message, 5000); }
  };
  const chatAccount = (mode, dropLink = false) => { if (dropLink) chatLink = null; return showChatAccount({ mode }); };
  const clicks = {
    close: () => close(),
    settings: () => ctx.openSettings(),
    'chat-link': () => ((chatLink = null), showChatLink()),
    'chat-account': () => chatAccount('signup', true),
    'chat-nolink': () => chatAccount('signup', true),
    'chat-to-signin': () => chatAccount('signin'),
    'chat-to-signup': () => chatAccount('signup'),
    'chat-back': () => back(),
    grid: () => (cancelGoogle(), showGrid()),
    google: () => googleSignIn(),
    'google-cancel': () => api('googleCancel'),
    'password-mode': () => (cancelGoogle(), wz ? wz.googlePassword() : showLogin('google', { forcePassword: true })),
    'import-google': async () => {
      try {
        if (!(await api('googleImportClient'))) return;
        ctx.S.data = await api('state');
        toast(t('setup.google.ready'));
        if (wz) wz.googleReady(); else showLogin('google');
      } catch (ex) { toast(ex.message, 5000); }
    },
    'open-url': (b) => b.dataset.url && api('openExternal', b.dataset.url),
    'app-password': (b) => { const url = appPasswordUrl(b.dataset.appPassword); if (url) api('openExternal', url); },
    manual: (b) => { b.hidden = true; page.querySelector('.manual').hidden = false; },
    pw: (b) => {
      const input = b.previousElementSibling;
      input.type = input.type === 'password' ? 'text' : 'password';
      b.innerHTML = input.type === 'password' ? icons.eye : icons.eyeOff;
      b.dataset.i18nTitle = input.type === 'password' ? 'setup.fields.showPassword' : 'setup.fields.hidePassword';
      b.title = t(b.dataset.i18nTitle);
    },
    demo: (b) => (wz ? wz.sample(b) : attempt(b, async () => void done(await api('addAccount', { type: 'demo' })))),
    'chat-only': (b) =>
      attempt(b, async () => {
        await api('updateSettings', { hiddenModes: ['mail', 'calendar', 'meeting'] });
        close();
        await ctx.refresh();
        toast(t('setup.chatOnly.done'), 6000);
      })
  };
  page.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (wz && b.dataset.wz) return wz.click(b, e);
    if (b.dataset.provider) return showLogin(b.dataset.provider);
    if (Object.hasOwn(clicks, b.dataset.s)) return clicks[b.dataset.s](b);
  });
  function startWizard() {
    const settings = ctx.S.data.settings || {};
    // visited: the steps shown so far; the rail goes to one only when every step before it was shown too, so a step a
    // new choice brings is never jumped over. started: past Welcome, so the wizard keeps its place (closeSetup).
    // mailView: 'signin' while the provider's own form shows. googlePassword: Google's password form although browser
    // sign-in is there. accountWanted: "I have a Rukoo account" asked for the account step. chatThere: whether the
    // account server has team chat (null while unknown). agentSaved: what the Agent step saved in agents.json, for
    // Ready. found: agentStatus's state of Claude Code and Codex on this computer.
    const W = {
      step: 'welcome', visited: new Set(['welcome']), started: false, theme: ['light', 'dark'].includes(settings.theme) ? settings.theme : 'system', modules: { ...DEFAULT_MODULES },
      provider: null, email: '', mailView: 'pick', inbox: 'categories', sorting: 'rules', jevKey: '', added: null, googlePassword: false,
      calSource: 'account', caldavUrl: '', booking: false,
      account: 'create', accountWanted: false, server: null, signedIn: false, accountEmail: '', joined: false, chatThere: null,
      agent: 'claude', autonomy: 'ask', agentSaved: null, found: {}, foundAsked: false,
      voice: null, os: osOf(window.mail.platform), voiceLater: false, hide: settings.meetingHideWindow !== false, agentsRead: settings.meetingAgentsCanRead !== false,
      error: ''
    };
    let stopped = false;
    api('whatsNewDone').catch(() => {});
    const applyServer = (server) => {
      W.server = server;
      const status = server && server.status;
      W.signedIn = Boolean(status && status.signedIn);
      W.accountEmail = (status && status.email) || W.accountEmail;
      const info = server && server.info;
      if (info) W.chatThere = Boolean(Array.isArray(info.features) && info.features.includes('workspaces-v1') && info.workspace);
    };
    const refreshView = () => {
      const form = page.querySelector('#wz-form');
      const typing = form && (form.querySelector('.code-step') || [...form.elements].some((el) => el.value && !['checkbox', 'hidden', 'button', 'submit'].includes(el.type)));
      if (!typing) render();
    };
    accountServer().then((server) => {
      if (stopped) return;
      applyServer(server);
      if (['modules', 'account', 'ready'].includes(W.step)) refreshView();
    });
    const voiceChanged = (v) => { W.voice = v; if (W.step === 'voice' || W.step === 'ready') refreshView(); };
    api('voiceState').then((v) => !stopped && voiceChanged(v)).catch(() => {});
    const unsubscribe = window.mail.on(({ type, payload }) => { if (!stopped && type === 'meeting' && payload && payload.kind === 'state') voiceChanged(payload.state); });
    const steps = () => stepsOf({ modules: W.modules, booking: W.booking, accountWanted: W.accountWanted });
    const hasMail = () => Boolean(ctx.S.data.accounts.length);
    const chatOnly = () => Boolean(W.modules.chat && W.signedIn && W.chatThere !== false && !hasMail());
    const option = (key, value, chosen, title, hint, { extra = '', disabled = false, tag = '' } = {}) => {
      const on = value === chosen;
      return `<div class="wz-opt ${on ? 'on' : ''} ${disabled ? 'off' : ''}">
          <button type="button" class="wz-opt-head" role="radio" aria-checked="${on}" data-wz="${key}" data-v="${esc(value)}" ${disabled ? 'disabled' : ''}> <span class="radio ${on ? 'on' : ''}" aria-hidden="true"></span><span class="wz-opt-text"><span class="wz-opt-title">${esc(title)}${tag}</span><span class="wz-opt-hint">${esc(hint)}</span></span>
          </button> ${on && extra ? `<div class="wz-opt-extra">${extra}</div>` : ''} </div>`;
    };
    const seg = (key, label, options, value) => {
      const index = Math.max(0, options.findIndex((o) => o.value === value));
      const buttons = options.map((o) => `<button type="button" role="radio" aria-checked="${o.value === value}" data-wz="${key}" data-v="${esc(o.value)}"><span class="seg-label">${esc(o.label)}</span></button>`).join('');
      return `<div class="segmented wz-seg" role="radiogroup" aria-label="${esc(label)}" style="--n:${options.length};--i:${index}"> <span class="seg-thumb" aria-hidden="true"></span>${buttons}</div>`;
    };
    const pill = (tone, text) => `<span class="mtset-pill is-${tone}"><i aria-hidden="true"></i>${esc(text)}</span>`;
    const hint = (text) => `<p class="wz-hint">${icons.info}<span>${esc(text)}</span></p>`;
    const errorLine = () => `<p class="wz-error" role="alert" ${W.error ? '' : 'hidden'}>${esc(W.error)}</p>`;
    const listOf = (items) => { try { return new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(items); } catch (_) { return items.join(', '); } };
    const providerLabel = (id) => (providers.find((x) => x.id === id) || {}).label || '';
    const okRow = (title, desc) => `<div class="row static"><span class="wz-ok" aria-hidden="true">${icons.check}</span><div class="text"><div class="title">${esc(title)}</div><div class="desc">${esc(desc)}</div></div></div>`;
    const connectedText = (v) => (v.voiceVersion ? t('settings.meetings.statusConnectedVersion', { version: v.voiceVersion }) : t('settings.meetings.statusConnected'));
    const MODE_TAB = {
      mail: { label: () => t('calendar.mode.mail'), icon: 'unread' }, calendar: { label: () => t('calendar.mode.calendar'), icon: 'calendar' },
      meeting: { label: () => t('meeting.mode.label'), icon: 'mic' }, chat: { label: () => t('chat.mode.label'), icon: 'chat' }
    };
    const tabsHtml = (modes) => (modes.length ? `<span class="wz-tabs">${modes.map((m, i) => `<span class="wz-tab ${i === 0 ? 'on' : ''}">${icons[MODE_TAB[m].icon]}<span>${esc(MODE_TAB[m].label())}</span></span>`).join('')}</span>` : '');
    const STEP_LABEL = {
      welcome: 'setup.wizard.steps.welcome', modules: 'setup.wizard.steps.modules', mail: 'setup.wizard.steps.mail', calendar: 'setup.wizard.steps.calendar',
      account: 'setup.wizard.steps.account', agent: 'setup.wizard.steps.agent', voice: 'setup.wizard.steps.voice', ready: 'setup.wizard.steps.ready'
    };
    const views = {
      welcome() {
        const themes = [{ value: 'system', label: t('setup.wizard.welcome.themeSystem') }, { value: 'dark', label: t('settings.theme.dark') }, { value: 'light', label: t('settings.theme.light') }];
        return {
          head: false,
          body: `<div class="wz-welcome"> ${brandLogo('wz-logo')} <h1 class="wz-h wz-h-welcome">${esc(t('setup.wizard.welcome.title'))}</h1> <p class="wz-lead">${esc(t('setup.wizard.welcome.lead'))}</p>
              <div class="wz-pref"> <span id="wz-lang">${esc(t('setup.language.label'))}</span>${seg('language', t('setup.language.label'), languages.map((l) => ({ value: l.code, label: l.name })), getLanguage())} <span id="wz-theme">${esc(t('settings.general.theme'))}</span>${seg('theme', t('settings.general.theme'), themes, W.theme)} </div>
              <button type="button" class="btn primary wz-big" data-wz="next">${esc(t('setup.wizard.welcome.start'))}${icons.chevronRight}</button>
              <div class="wz-paths"> <button type="button" class="wz-quiet" data-s="demo">${icons.play}<span>${esc(t('setup.wizard.welcome.demo'))}</span></button> <button type="button" class="wz-quiet" data-wz="have-account">${icons.person}<span>${esc(t('setup.wizard.welcome.signIn'))}</span></button> </div>
              <ul class="wz-trust"> <li>${icons.code}<span>${esc(t('setup.wizard.welcome.openSource'))}</span></li> <li>${icons.unread}<span>${esc(t('setup.wizard.welcome.noAccount'))}</span></li> <li>${icons.settings}<span>${esc(t('setup.wizard.welcome.later'))}</span></li> </ul> </div>`,
          foot: false
        };
      },
      modules() {
        const ICON = { mail: 'unread', calendar: 'calendar', meeting: 'mic', chat: 'chat', agent: 'panelRight' };
        const cards = MODULES.map((id) => {
          const on = Boolean(W.modules[id]);
          const missing = id === 'chat' && W.chatThere === false;
          const needs = id === 'meeting' ? t('setup.wizard.modules.meeting.needs') : id === 'chat' ? t(missing ? 'setup.wizard.modules.chat.missing' : 'setup.wizard.modules.chat.needs') : '';
          return `<button type="button" class="wz-mod ${on ? 'on' : ''} ${id === 'agent' ? 'wide' : ''}" role="checkbox" aria-checked="${on}" data-wz="module" data-v="${id}" ${missing && !on ? 'disabled' : ''}>
              <span class="wz-mod-ic" aria-hidden="true">${icons[ICON[id]]}</span> <span class="wz-mod-text"><span class="wz-mod-title">${esc(t(`setup.wizard.modules.${id}.title`))}</span><span class="wz-mod-desc">${esc(t(`setup.wizard.modules.${id}.desc`))}</span>${needs ? `<span class="wz-needs">${esc(needs)}</span>` : ''}</span> <span class="wz-check" aria-hidden="true">${icons.check}</span> </button>`;
        }).join('');
        const none = !MODULES.some((id) => W.modules[id]);
        const tabs = previewModes(W.modules, W.chatThere);
        const search = tabs.some((m) => m === 'mail' || m === 'calendar') ? `<span class="wz-preview-search">${icons.search}<span>${esc(t('setup.wizard.modules.search'))}</span></span>` : '<span></span>';
        return {
          title: t('setup.wizard.modules.title'),
          lead: t('setup.wizard.modules.lead'),
          wide: true,
          body: `<div class="wz-mods">${cards}</div>
            <div class="wz-preview" aria-hidden="true"> <div class="wz-preview-cap"><span>${esc(t('setup.wizard.modules.preview'))}</span><span>${esc(t('setup.wizard.modules.previewSub'))}</span></div> <div class="wz-preview-bar"> <img class="wz-preview-icon brand-dark" src="assets/rukoo-icon-dark.svg" alt=""><img class="wz-preview-icon brand-light" src="assets/rukoo-icon.svg" alt=""> ${tabs.length > 1 ? tabsHtml(tabs) : '<span class="wz-tabs-empty"></span>'} ${search} <span class="wz-preview-agent">${icons.sparkle}</span> </div> </div>
            ${hint(none ? t('setup.wizard.modules.none') : t('setup.wizard.modules.hint'))}`,
          next: { disabled: none }
        };
      },
      mail() {
        if (W.mailView === 'signin' && W.provider) return signinView();
        const tabOn = W.modules.mail;
        const tiles = ORDER.map((id) => {
          const on = id === W.provider;
          return `<button type="button" class="wz-prov ${on ? 'on' : ''}" role="radio" aria-checked="${on}" data-wz="provider" data-v="${id}"><span class="wz-prov-logo">${providerLogos[id]}</span><span class="wz-prov-name">${esc(providerLabel(id))}</span></button>`;
        }).join('');
        const noteKey = W.provider === 'google' ? (ctx.S.data.googleAvailable ? 'setup.wizard.mail.notes.google' : 'setup.wizard.mail.notes.googlePassword') : W.provider ? `setup.wizard.mail.notes.${W.provider}` : null;
        const added = W.added ? `<div class="card wz-added">${okRow(t('setup.wizard.mail.connected', { email: W.added.email }), providerLabel(W.added.provider) || t('setup.demo.name'))}</div>` : '';
        const names = listOf(['needs-you', 'to-read', 'money', 'updates', 'promotions'].map((id) => t(`categories.presets.${id}.name`)));
        const jevExtra = `<div class="wz-jev"> <label>${esc(t('settings.categories.key'))}<input type="password" name="wzJevKey" autocomplete="off" spellcheck="false" value="${esc(W.jevKey)}"/></label>
            <p class="wz-small">${esc(t('settings.categories.jevShares'))}</p> </div>`;
        const sorting = `<div class="wz-sub" role="radiogroup" aria-label="${esc(t('setup.wizard.mail.sorting'))}"> ${option('sorting', 'rules', W.sorting, t('whatsNew.jev.rules'), t('setup.wizard.mail.rulesHint'))} ${option('sorting', 'jev', W.sorting, t('setup.wizard.mail.jev'), t('setup.wizard.mail.jevHint'), { extra: jevExtra })} </div>`;
        const inbox = tabOn
          ? `<h2 class="wz-label" id="wz-inbox">${esc(t('setup.wizard.mail.inbox'))}</h2> <div class="wz-opts two" role="radiogroup" aria-labelledby="wz-inbox"> ${option('inbox', 'classic', W.inbox, t('setup.wizard.mail.classic'), t('setup.wizard.mail.classicHint'))} ${option('inbox', 'categories', W.inbox, t('whatsNew.welcome.categoriesTitle'), t('setup.wizard.mail.categoriesHint', { names }))} </div> ${W.inbox === 'categories' ? sorting : ''}`
          : '';
        return {
          title: t('setup.wizard.mail.title'),
          lead: t(tabOn ? 'setup.wizard.mail.lead' : 'setup.wizard.mail.leadNoTab'),
          wide: true,
          body: W.added
            ? `${added}${inbox}${errorLine()}`
            : `<div class="wz-provs" role="radiogroup" aria-label="${esc(t('setup.wizard.mail.provider'))}">${tiles}</div>
              <label class="wz-field">${esc(t('setup.fields.email'))}<input type="email" name="wzEmail" spellcheck="false" autocomplete="off" placeholder="${esc(t('setup.fields.emailExample'))}" value="${esc(W.email)}"/></label>
              ${noteKey ? hint(t(noteKey)) : ''} ${errorLine()} ${inbox}`,
          skip: !W.added,
          next: { action: () => mailNext() }
        };
      },
      calendar() {
        const acc = W.added;
        const google = Boolean(acc && (acc.auth === 'oauth2' || acc.provider === 'google'));
        const canDav = Boolean(acc && acc.type === 'imap' && !google);
        if (!canDav && W.calSource === 'caldav') W.calSource = 'account';
        const accountHint = canDav && !(acc.caldav && acc.caldav.url) ? t('setup.wizard.calendar.accountNone') : t('setup.wizard.calendar.accountHint');
        const davHint = canDav ? t('setup.wizard.calendar.caldavHint') : google ? t('setup.wizard.calendar.caldavGoogle') : t('setup.wizard.calendar.caldavNoAccount');
        const field = `<label class="wz-field">${esc(t('settings.server.caldav'))}<input type="text" name="wzCaldav" spellcheck="false" placeholder="${esc(t('setup.wizard.calendar.caldavPlaceholder'))}" value="${esc(W.caldavUrl)}"/></label>`;
        const booking = W.booking ? 'on' : 'off';
        return {
          title: t('setup.wizard.calendar.title'),
          lead: t('setup.wizard.calendar.lead'),
          body: `<h2 class="wz-label wz-label-first" id="wz-cal-source">${esc(t('setup.wizard.calendar.source'))}</h2> <div class="wz-opts" role="radiogroup" aria-labelledby="wz-cal-source"> ${option('calSource', 'account', W.calSource, t('setup.wizard.calendar.account'), accountHint)} ${option('calSource', 'caldav', W.calSource, t('setup.wizard.calendar.caldav'), davHint, { extra: field, disabled: !canDav })} </div>
            <h2 class="wz-label" id="wz-cal-booking">${esc(t('settings.booking.title'))}</h2> <div class="wz-opts two" role="radiogroup" aria-labelledby="wz-cal-booking"> ${option('booking', 'off', booking, t('setup.wizard.calendar.bookingOff'), t('setup.wizard.calendar.bookingOffHint'))} ${option('booking', 'on', booking, t('setup.wizard.calendar.bookingOn'), t('setup.wizard.calendar.bookingOnHint'))} </div>
            ${errorLine()}`,
          skip: true,
          next: { action: async () => (await saveCalendar()) && go(1) }
        };
      },
      account() {
        const booking = W.modules.calendar && W.booking;
        const needs = [W.modules.chat && t('setup.wizard.account.needChat'), booking && t('setup.wizard.account.needBooking'), W.modules.mail && W.inbox === 'categories' && t('setup.wizard.account.needSync')].filter(Boolean);
        const privacy = `<div class="wz-privacy"> <span class="wz-privacy-ic" aria-hidden="true">${icons.lock}</span> <div> <p><b>${esc(t('whatsNew.account.e2e'))}</b> ${esc(t('setup.wizard.account.e2eText'))}</p> ${W.modules.chat ? `<p><b>${esc(t('setup.wizard.account.chatTitle'))}</b> ${esc(t('setup.wizard.account.chatText'))}</p>` : ''} ${booking ? `<p><b>${esc(t('setup.wizard.account.bookingTitle'))}</b> ${esc(t('setup.wizard.account.bookingText'))}</p>` : ''} </div> </div>`;
        const top = `${needs.length ? `<p class="wz-needs-row">${esc(t('setup.wizard.account.needs', { list: listOf(needs) }))}</p>` : ''}${privacy}`;
        const head = { title: t('setup.wizard.account.title'), lead: t('setup.wizard.account.lead') };
        if (W.signedIn) {
          const row = okRow(t('settings.rukoo.rowSignedIn', { email: W.accountEmail }), t(W.joined ? 'setup.wizard.account.joined' : 'setup.wizard.account.signedInHelp'));
          return { ...head, body: `${top}<div class="card">${row}</div>`, next: { action: () => go(1) } };
        }
        const server = W.server || {};
        const info = server.info;
        const closed = Boolean(info && info.signups === 'closed');
        if (W.account === 'link' && (!W.modules.chat || chatLink)) W.account = 'create';
        if (closed && W.account === 'create') W.account = 'signin';
        const signing = W.account === 'create' || W.account === 'signin';
        const form = W.account === 'link' ? chatLinkForm('', { embedded: true }) : signing ? chatAccountForm({ mode: W.account === 'signin' ? 'signin' : 'signup', server, embedded: true }) : '';
        const createHint = t(codesFor(info, 'signup') ? 'whatsNew.account.createHintCode' : info && info.signups === 'invite' ? 'whatsNew.account.createHint' : 'setup.wizard.account.createHint');
        const options = [
          W.modules.chat && !chatLink ? option('account', 'link', W.account, t('setup.wizard.account.link'), t('setup.wizard.account.linkHint'), { extra: form }) : '',
          option('account', 'create', W.account, t('whatsNew.account.create'), closed ? t('settings.rukoo.closed') : createHint, { extra: form, disabled: closed }),
          option('account', 'signin', W.account, t('whatsNew.account.signIn'), t('whatsNew.account.signInHint'), { extra: form }),
          option('account', 'local', W.account, t('setup.wizard.account.local'), t('setup.wizard.account.localHint'))
        ].join('');
        const next = W.account === 'create' ? t('settings.rukoo.create') : W.account === 'signin' ? t('settings.rukoo.signIn') : t('setup.wizard.next');
        return {
          ...head,
          body: `${top}<div class="wz-opts" role="radiogroup" aria-label="${esc(t('setup.wizard.account.title'))}">${options}</div>`,
          skip: true,
          next: W.account === 'local' ? { action: () => go(1) } : { label: next, submit: true }
        };
      },
      agent() {
        if (!W.foundAsked) askFound();
        const found = (id) => (W.found[id] === 'ready' ? ` ${pill('ok', t('setup.wizard.agent.found'))}` : W.found[id] === 'missing' ? ` ${pill('off', t('setup.wizard.agent.notFound'))}` : '');
        const card = (id, name, help) => option('agent', id, W.agent, name, help, { tag: found(id) });
        const local = (id) => t(W.found[id] === 'missing' ? 'setup.wizard.agent.install' : 'setup.wizard.agent.local');
        const autonomy = `<h2 class="wz-label" id="wz-autonomy">${esc(t('setup.wizard.agent.autonomy'))}</h2> <div class="wz-opts two" role="radiogroup" aria-labelledby="wz-autonomy"> ${option('autonomy', 'ask', W.autonomy, t('setup.wizard.agent.ask'), t('setup.wizard.agent.askHint'), { tag: ` <span class="wz-tag">${esc(t('setup.wizard.agent.recommended'))}</span>` })} ${option('autonomy', 'auto', W.autonomy, t('setup.wizard.agent.auto'), t('setup.wizard.agent.autoHint'))} </div> ${hint(t('setup.wizard.agent.full'))}`;
        return {
          title: t('setup.wizard.agent.title'),
          lead: t('setup.wizard.agent.lead'),
          wide: true,
          body: `<div class="wz-agent-groups" role="radiogroup" aria-label="${esc(t('setup.wizard.agent.title'))}"> <h2 class="wz-label wz-label-first">${esc(t('setup.wizard.agent.here'))}</h2> <div class="wz-opts two">${card('claude', 'Claude Code', local('claude'))}${card('codex', 'Codex', local('codex'))}</div> <h2 class="wz-label">${esc(t('setup.wizard.agent.server'))}</h2> <div class="wz-opts two">${card('clark', 'Hermes', t('setup.wizard.agent.serverHint'))}${card('openclaw', 'OpenClaw', t('setup.wizard.agent.serverHint'))}</div> <div class="wz-opts wz-gap">${option('agent', 'later', W.agent, t('setup.wizard.agent.later'), t('setup.wizard.agent.laterHint'))}</div> </div>
            ${W.agent === 'later' ? '' : autonomy} ${errorLine()}`,
          skip: true,
          next: { action: async () => (await saveAgent()) && go(1) }
        };
      },
      voice() {
        const card = voiceCard(W.voice);
        const connected = card === 'connected';
        const why = [['record', 'keeps'], ['lock', 'local'], ['mic', 'ptt'], ['link', 'connects']]
          .map(([ic, k]) => `<div class="wz-why-item"><span class="wz-why-ic" aria-hidden="true">${icons[ic]}</span><span><b>${esc(t(`setup.wizard.voice.why.${k}Title`))}</b>${esc(t(`setup.wizard.voice.why.${k}Text`))}</span></div>`)
          .join('');
        const here = osOf(window.mail.platform);
        const osSwitch = `<div class="wz-os">${seg('os', t('setup.wizard.voice.osLabel'), ['windows', 'mac', 'linux'].map((o) => ({ value: o, label: OS_NAME[o] })), W.os)} <span class="wz-os-here">${esc(t('setup.wizard.voice.thisComputer', { os: OS_NAME[here] }))}</span></div>`;
        let install = '';
        if (W.os === 'linux') install = `<div class="wz-linux">${icons.info}<p><b>${esc(t('setup.wizard.voice.linuxTitle'))}</b>${esc(t('setup.wizard.voice.linuxText'))}</p></div>`;
        else if (!connected) {
          const mac = W.os === 'mac';
          const os = mac ? 'mac' : 'win';
          const list = (mac ? [1, 2, 3, 4] : [1, 2, 3]).map((n) => `<li><span><b>${esc(t(`setup.wizard.voice.${os}${n}Title`))}</b> ${esc(t(`setup.wizard.voice.${os}${n}Text`))}</span></li>`).join('');
          const links = VOICE_DOWNLOADS[W.os];
          install = `<div class="wz-install"><ol class="wz-steps">${list}</ol><div class="wz-dl">
              <button type="button" class="btn secondary" data-wz="open" data-v="${esc(links.main)}">${icons.download}<span>${esc(t(mac ? 'setup.wizard.voice.downloadMac' : 'setup.wizard.voice.downloadWindows'))}</span></button>
              <button type="button" class="link-btn" data-wz="open" data-v="${esc(links.alt)}">${esc(t(mac ? 'setup.wizard.voice.zipMac' : 'setup.wizard.voice.zipWindows'))}${icons.popOut}</button>
              ${mac ? `<p class="wz-small">${esc(t('setup.wizard.voice.macRequires'))}</p>` : ''} <p class="wz-small wz-dl-note">${esc(t(mac ? 'setup.wizard.voice.macPermissions' : 'setup.wizard.voice.ownkey'))}</p> </div></div>`;
        }
        return {
          title: t('setup.wizard.voice.title'),
          lead: t('setup.wizard.voice.lead'),
          wide: true,
          body: `<div class="wz-why">${why}</div> ${connected ? '' : osSwitch} ${install} ${W.os === 'linux' && card === 'waiting' ? '' : connectionCard(card)}`,
          later: !connected && !(here === 'linux' && W.os === 'linux'),
          next: { action: () => go(1) }
        };
      },
      ready() {
        const row = (icon, title, value, sub = '') =>
          `<div class="row static"><span class="wz-recap-ic" aria-hidden="true">${icons[icon]}</span><div class="text"><div class="title">${esc(title)}</div>${sub ? `<div class="desc">${esc(sub)}</div>` : ''}</div><span class="wz-recap-val">${value}</span></div>`;
        const shown = previewModes(W.modules, W.chatThere);
        const r = [row('tabs', t('setup.wizard.ready.tabs'), shown.length ? tabsHtml(shown) : esc(t('setup.wizard.ready.noTabs')))];
        if (needsMail(W.modules)) {
          const acc = ctx.S.data.accounts[0] || W.added;
          const style = !W.modules.mail ? '' : W.inbox === 'classic' ? t('setup.wizard.mail.classic') : jevChosen() ? t('setup.wizard.ready.categoriesJev') : t('setup.wizard.ready.categoriesRules');
          r.push(row('unread', t('setup.wizard.ready.email'), esc(acc ? acc.email : t('setup.wizard.ready.notConnected')), style));
        }
        if (W.modules.calendar) {
          const acc = W.added;
          const dav = acc && acc.caldav && acc.caldav.url;
          const none = acc && acc.type === 'imap' && acc.auth !== 'oauth2' && acc.provider !== 'google' && !dav;
          const source = dav ? t('setup.wizard.ready.caldav', { host: hostOf(dav) || dav }) : none ? t('setup.wizard.ready.noCalendar') : t('setup.wizard.calendar.account');
          r.push(row('calendar', t('setup.wizard.ready.calendar'), esc(source), W.booking ? t('setup.wizard.ready.bookingOn') : t('setup.wizard.ready.bookingOff')));
        }
        if (steps().includes('account')) {
          const value = W.signedIn ? t('settings.rukoo.rowSignedIn', { email: W.accountEmail }) : t('setup.wizard.ready.accountNone');
          r.push(row('lock', t('setup.wizard.ready.account'), esc(value), W.signedIn && W.joined ? t('setup.wizard.account.joined') : ''));
        }
        if (W.modules.agent) {
          const NAMES = { claude: 'Claude Code', codex: 'Codex', clark: 'Hermes', openclaw: 'OpenClaw' };
          const saved = W.agentSaved;
          const sub = saved ? `${t(saved.autonomy === 'auto' ? 'setup.wizard.ready.agentAuto' : 'setup.wizard.ready.agentAsk')}${['clark', 'openclaw'].includes(saved.agent) ? ` ${t('setup.wizard.ready.agentServer')}` : ''}` : '';
          r.push(row('chat', t('setup.wizard.ready.agent'), esc(saved ? NAMES[saved.agent] : t('setup.wizard.agent.later')), sub));
        }
        if (W.modules.meeting) {
          const card = voiceCard(W.voice);
          const linux = osOf(window.mail.platform) === 'linux';
          let value;
          if (card === 'connected') value = pill('ok', connectedText(W.voice));
          else if (linux) value = pill('off', t('setup.wizard.ready.voiceLinux'));
          else if (W.voiceLater) value = pill('off', t('setup.wizard.ready.voiceLater'));
          else if (card === 'update-rukoo' || card === 'update-voice') value = pill('busy', t('settings.meetings.statusIncompatible'));
          else value = pill('off', t('setup.wizard.ready.voiceWaiting'));
          r.push(row('mic', t('setup.wizard.ready.voice'), value, W.voiceLater && card !== 'connected' && !linux ? t('setup.wizard.ready.voiceLaterHelp') : ''));
        }
        const actions = canOpen({ hasMail: hasMail(), chatOnly: chatOnly() })
          ? `<button type="button" class="btn primary wz-big" data-wz="finish">${esc(t('setup.wizard.ready.open'))}</button>`
          : `<p class="wz-hint wz-ready-note">${icons.info}<span>${esc(t('setup.wizard.ready.noAccount'))}</span></p> <div class="wz-ready-actions"> <button type="button" class="btn primary wz-big" data-wz="finish" data-v="sample">${esc(t('setup.wizard.ready.sample'))}</button> <button type="button" class="btn secondary wz-big" data-wz="connect-email">${esc(t('setup.wizard.ready.connectEmail'))}</button> </div>`;
        return { title: t('setup.wizard.ready.title'), lead: t('setup.wizard.ready.lead'), body: `<div class="card wz-recap">${r.join('')}</div><div class="wz-ready">${actions}</div>`, next: null };
      }
    };
    function connectionCard(card) {
      const v = W.voice || {};
      const top = (voice, ic, icon, text, end, extra = '') => `<div class="wz-conn" data-voice="${voice}" role="status">
            <div class="wz-conn-top"><span class="wz-conn-ic ${ic}" aria-hidden="true">${icon}</span><div class="text">${text}</div>${end}</div>${extra} </div>`;
      const say = (title, text) => `<b>${esc(title)}</b><span>${esc(text)}</span>`;
      if (card === 'connected') {
        const canHide = v.canHide !== false && ['win32', 'darwin'].includes(window.mail.platform);
        const sw = (key, on, title, help) =>
          `<button type="button" class="row wz-switch-row" role="switch" aria-checked="${on}" data-wz="${key}"><div class="text"><div class="title">${esc(title)}</div><div class="desc">${esc(help)}</div></div><span class="switch ${on ? 'on' : ''}" aria-hidden="true"></span></button>`;
        const helpHide = window.mail.platform === 'darwin' ? t('settings.meetings.hideHelpMac') : t('settings.meetings.hideHelpWindows');
        const rows = `
            <div class="wz-conn-rows"> ${canHide ? sw('hide', W.hide, t('settings.meetings.hide'), helpHide) : ''} ${sw('agents-read', W.agentsRead, t('settings.meetings.agents'), t('settings.meetings.agentsHelp'))} </div>`;
        return top('connected', 'ok', icons.check, `<b>${esc(t('setup.wizard.voice.connectedTitle'))}</b>`, pill('ok', connectedText(v)), rows);
      }
      if (card === 'update-rukoo' || card === 'update-voice') {
        const rukoo = card === 'update-rukoo';
        const action = rukoo
          ? `<button type="button" class="btn sm secondary" data-wz="check-updates">${esc(t('settings.updates.checkNow'))}</button>`
          : W.os !== 'linux' && VOICE_DOWNLOADS[W.os]
            ? `<button type="button" class="btn sm secondary" data-wz="open" data-v="${esc(VOICE_DOWNLOADS[W.os].main)}">${icons.download}<span>${esc(t('setup.wizard.voice.updateVoice'))}</span></button>`
            : '';
        const text = say(t(rukoo ? 'setup.wizard.voice.updateRukooTitle' : 'setup.wizard.voice.updateVoiceTitle'), t(rukoo ? 'meeting.voice.updateRukoo' : 'meeting.voice.updateVoice'));
        return top(card, 'busy', icons.sync, text, pill('busy', t('settings.meetings.statusIncompatible')), action ? `\n            <div class="wz-conn-actions">${action}</div>` : '');
      }
      if (card === 'insecure') return top('insecure', 'error', icons.warning, say(t('settings.meetings.statusInsecure'), t('meeting.voice.insecure')), pill('error', t('settings.meetings.statusInsecure')));
      const connecting = card === 'connecting';
      const text = say(t(connecting ? 'setup.wizard.voice.connectingTitle' : 'setup.wizard.voice.waitTitle'), t(connecting ? 'setup.wizard.voice.connectingText' : 'setup.wizard.voice.waitText'));
      const check = connecting ? ' ' : ` <button type="button" class="btn sm secondary" data-wz="voice-check">${icons.sync}<span>${esc(t('setup.wizard.voice.checkAgain'))}</span></button>`;
      return top(connecting ? 'connecting' : 'waiting', 'wait', '<span class="wz-spin"></span>', text, check);
    }
    function signinView() {
      const id = W.provider;
      const google = id === 'google' && ctx.S.data.googleAvailable && !W.googlePassword;
      return {
        head: `<div class="login-head wz-login-head"><span class="logo">${providerLogos[id]}</span><h1 class="wz-h">${esc(google ? t('setup.google.title') : loginTitle(id))}</h1></div>`,
        wide: false,
        body: `<div class="login wz-login">${google ? googleView({ embedded: true }) : loginForm(id, { email: W.email, embedded: true })}</div>`,
        skip: true,
        next: google ? { label: t('setup.google.action'), google: true } : { label: t('setup.signIn.action'), submit: true },
        mounted: () => (google ? null : wireLogin(id))
      };
    }
    const saveMail = () => (W.modules.mail && W.inbox === 'categories' && W.sorting === 'jev' && !W.jevKey.trim() ? fail(t('whatsNew.jev.needKey')) : true);
    function mailNext() {
      if (!saveMail()) return;
      if (W.added) return go(1);
      if (!W.provider) return fail(t('setup.wizard.mail.pickFirst'));
      Object.assign(W, { error: '', mailView: 'signin' });
      render({ focusFirst: true });
    }
    async function saveCalendar() {
      const url = W.caldavUrl.trim();
      if (W.calSource !== 'caldav' || !W.added) return true;
      if (!url) return fail(t('setup.wizard.calendar.caldavNeeded'));
      if (W.added.caldav && W.added.caldav.url === url) return true;
      const btn = page.querySelector('.wz-foot [data-wz="next"]');
      if (btn) btn.disabled = true;
      try {
        const saved = await api('updateAccount', W.added.id, { caldav: { url } });
        W.added = saved && saved.id ? saved : { ...W.added, caldav: { url } };
        toast(t('settings.server.saved'));
        return true;
      } catch (ex) { if (btn) btn.disabled = false; return fail(ex.message); }
    }
    async function saveAgent() {
      if (W.agent === 'later') return true;
      try { await api('agentUpdateConfig', { defaultAgent: W.agent, permission: W.autonomy }); } catch (ex) { return fail(ex.message); }
      W.agentSaved = { agent: W.agent, autonomy: W.autonomy };
      return true;
    }
    const SAVE = { mail: saveMail, calendar: saveCalendar, agent: saveAgent };
    const jevChosen = () => W.sorting === 'jev' && Boolean(W.jevKey.trim());
    function fail(message) {
      W.error = message;
      const line = page.querySelector('.wz-error');
      if (line) Object.assign(line, { textContent: message, hidden: !message }); else render();
      return false;
    }
    function askFound() {
      W.foundAsked = true;
      for (const id of ['claude', 'codex']) {
        api('agentStatus', id).then((s) => { W.found[id] = s && s.state; if (!stopped && W.step === 'agent') render(); }).catch(() => {});
      }
    }
    async function saveModules() {
      const hiddenModes = hiddenFor(W.modules);
      if (JSON.stringify(hiddenModes) === JSON.stringify(ctx.S.data.settings.hiddenModes || [])) return;
      await api('updateSettings', { hiddenModes });
      ctx.refresh().catch(() => {});
    }
    async function go(by) {
      const list = steps();
      const at = Math.max(0, list.indexOf(W.step));
      const target = typeof by === 'number' ? list[Math.min(list.length - 1, Math.max(0, at + by))] : by;
      if (!list.includes(target) || target === W.step) return;
      if (W.step === 'modules') await saveModules().catch((ex) => toast(ex.message, 5000));
      W.step = target;
      W.error = '';
      W.mailView = target === 'mail' && W.mailView === 'signin' && !W.added ? 'pick' : W.mailView;
      if (target !== 'welcome') W.started = true;
      W.visited.add(target);
      cancelGoogle();
      render({ entered: true });
    }
    function back() {
      if (W.step === 'mail' && W.mailView === 'signin') { cancelGoogle(); Object.assign(W, { mailView: 'pick', googlePassword: false, error: '' }); return render({ entered: true }); }
      if (W.step === 'account' && chatLink && !W.signedIn) { chatLink = null; W.account = 'link'; return render(); }
      go(-1);
    }
    const keepFields = () => Object.fromEntries([...page.querySelectorAll('.wz-content [name]')].map((el) => [el.name, el.type === 'checkbox' ? { checked: el.checked } : { value: el.value }]));
    function restoreFields(values) {
      for (const el of page.querySelectorAll('.wz-content [name]')) {
        const v = values[el.name];
        if (v && 'checked' in v) el.checked = v.checked; else if (v) el.value = v.value;
      }
    }
    let drawn = null;
    function render({ entered = false, focusFirst = false } = {}) {
      if (stopped || !page.isConnected) return;
      const sameStep = drawn === `${W.step}:${W.mailView}`;
      const kept = sameStep ? keepFields() : {};
      const active = document.activeElement && page.contains(document.activeElement) ? focusKey(document.activeElement) : null;
      const list = steps();
      if (!list.includes(W.step)) W.step = list[Math.min(list.length - 1, 1)];
      const view = views[W.step]();
      const at = list.indexOf(W.step);
      const open = (i) => i < at || list.slice(0, i + 1).every((s) => W.visited.has(s));
      const settings = ctx.settingsFromSetup && ctx.settingsFromSetup();
      page.classList.add('wizard');
      page.dataset.step = W.step;
      const rail = list
        .map((s, i) => `<li><button type="button" class="wz-step ${i === at ? 'cur' : i < at ? 'done' : ''}" data-wz="goto" data-v="${s}" ${i === at ? 'aria-current="step"' : ''} ${i !== at && open(i) ? '' : 'disabled'}>
              <span class="wz-ring" aria-hidden="true">${i < at ? icons.check : i + 1}</span><span class="wz-step-label">${esc(t(STEP_LABEL[s]))}</span></button></li>`)
        .join('');
      const head = view.head === false ? '' : view.head || `<h1 class="wz-h">${esc(view.title)}</h1>${view.lead ? `<p class="wz-lead">${esc(view.lead)}</p>` : ''}`;
      const next = view.next;
      const text = next && esc(next.label || t('setup.wizard.next'));
      const primary = !next
        ? ''
        : next.google
          ? `<button type="button" class="btn primary" data-s="google">${text}</button>`
          : next.submit
            ? `<button type="submit" class="btn primary" form="wz-form">${text}</button>`
            : `<button type="button" class="btn primary" data-wz="next" ${next.disabled ? 'disabled' : ''}>${text}</button>`;
      const quiet = view.later
        ? `<button type="button" class="wz-skip" data-wz="later">${esc(t('setup.wizard.voice.later'))}</button>`
        : view.skip ? `<button type="button" class="wz-skip" data-wz="skip">${esc(t('setup.wizard.skip'))}</button>` : '';
      const backBtn = at > 0 ? `<button type="button" class="btn ghost" data-wz="back">${icons.back}<span>${esc(t('common.actions.back'))}</span></button>` : '';
      const foot = view.foot === false ? '' : `<footer class="wz-foot"> ${backBtn} <span class="wz-grow"></span>${quiet}${primary} </footer>`;
      setPage(`
        <div class="wz"> <nav class="wz-rail" aria-label="${esc(t('setup.wizard.title'))}"> <ol>${rail}</ol> ${settings ? `<button type="button" class="wz-quiet wz-rail-settings" data-s="settings">${icons.settings}<span>${esc(t('settings.title.short'))}</span></button>` : ''} </nav> <div class="wz-main"> <div class="wz-scroll"> <div class="wz-content ${view.wide ? 'wide' : ''} ${entered ? 'enter' : ''}"> <p class="wz-kicker">${esc(t('setup.wizard.stepOf', { step: at + 1, count: list.length }))} · ${esc(t(STEP_LABEL[W.step]))}</p> ${head}${view.body} </div> </div> ${foot} </div> </div>`);
      drawn = `${W.step}:${W.mailView}`;
      if (sameStep) restoreFields(kept);
      view.mounted?.();
      if (entered) page.querySelector('.wz-scroll').scrollTop = 0;
      const content = page.querySelector('.wz-content');
      if ((entered || focusFirst) && !content.contains(document.activeElement)) {
        const fields = [...content.querySelectorAll('input:not([type=checkbox]):not([disabled])')];
        const field = focusFirst ? fields.find((f) => !f.value) || fields[0] : null;
        if (field) field.focus(); else focusStart();
      } else if (!entered && !focusFirst && active) page.querySelector(active)?.focus();
    }
    function focusStart() { const h = page.querySelector('.wz-content h1'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } }
    function focusKey(el) {
      if (el.dataset.wz) return `[data-wz="${el.dataset.wz}"]${el.dataset.v ? `[data-v="${CSS.escape(el.dataset.v)}"]` : ''}`;
      if (el.name) return `.wz-content [name="${CSS.escape(el.name)}"]`;
      if (el.dataset.s) return `[data-s="${el.dataset.s}"]`;
      return null;
    }
    async function finish(btn, { sample = false, quick = false } = {}) {
      btn.disabled = true;
      try {
        if (sample && !hasMail()) await api('addAccount', { type: 'demo' });
        if (sample && !W.modules.mail) { W.modules.mail = true; await saveModules(); }
        if (!quick && W.modules.mail && W.inbox === 'categories' && (hasMail() || sample)) {
          const cats = await api('categoriesState').catch(() => null);
          if (!(cats && cats.enabled)) await setUpCategories({ fixed: Boolean(cats && cats.categories && cats.categories.length), jev: jevChosen(), key: W.jevKey, jevWasOn: Boolean(cats && cats.jev && cats.jev.on) });
        }
      } catch (ex) { btn.disabled = false; return toast(ex.message, 6000); }
      const joined = W.joined;
      const firstTab = previewModes(W.modules, W.chatThere).find((m) => m !== 'chat');
      close();
      ctx.S.scope = 'all';
      ctx.S.view = 'inbox';
      await ctx.refresh();
      if (joined) await ctx.enterChat(); else if (firstTab && ctx.S.data.accounts.length) ctx.showMode?.(firstTab);
    }
    async function click(b) {
      const k = b.dataset.wz;
      const v = b.dataset.v;
      if (['provider', 'inbox', 'sorting', 'agent', 'autonomy', 'os'].includes(k)) { W[k] = v; if (k === 'provider' || k === 'sorting') W.error = ''; return render(); }
      switch (k) {
        case 'next': { const next = W.step === 'welcome' ? null : views[W.step]().next; return next && next.action ? next.action() : go(1); }
        case 'back': return back();
        case 'skip':
          W.error = '';
          if (W.step === 'mail') W.mailView = 'pick';
          if (W.step === 'calendar') Object.assign(W, { calSource: 'account', booking: false });
          if (W.step === 'agent' && W.agentSaved) Object.assign(W, W.agentSaved);
          return go(1);
        case 'goto': {
          const list = steps();
          if (list.indexOf(v) > list.indexOf(W.step) && SAVE[W.step] && !(await SAVE[W.step]())) return;
          if (W.step === 'mail') W.mailView = 'pick';
          return go(v);
        }
        case 'language':
          if (v === getLanguage()) return;
          try { await changeLanguage(v); render(); await ctx.refresh(); } catch (ex) { toast(ex.message, 5000); }
          return;
        case 'theme':
          W.theme = v;
          applyTheme(v);
          render();
          try { await api('updateSettings', { theme: v }); ctx.refresh().catch(() => {}); } catch (ex) { toast(ex.message, 5000); }
          return;
        case 'have-account': Object.assign(W, { accountWanted: true, account: 'signin' }); return go('account');
        case 'module': W.modules[v] = !W.modules[v]; return render();
        case 'calSource': Object.assign(W, { calSource: v, error: '' }); return render({ focusFirst: v === 'caldav' });
        case 'booking': W.booking = v === 'on'; return render();
        case 'account': if (v === 'local') chatLink = null; Object.assign(W, { account: v, error: '' }); return render({ focusFirst: v !== 'local' });
        case 'open': if (v) api('openExternal', v); return;
        case 'voice-check': b.disabled = true; W.voice = await api('voiceState').catch(() => W.voice); return render();
        case 'check-updates':
          b.disabled = true;
          try {
            const u = await api('updatesCheck');
            toast(u && u.available ? t('settings.updates.available', { version: u.available.version }) : t('settings.updates.upToDate'));
          } catch (ex) { toast(ex.message, 5000); }
          b.disabled = false;
          return;
        case 'hide':
        case 'agents-read': {
          const prop = k === 'hide' ? 'hide' : 'agentsRead';
          W[prop] = !W[prop];
          render();
          try { await api('updateSettings', { [k === 'hide' ? 'meetingHideWindow' : 'meetingAgentsCanRead']: W[prop] }); } catch (ex) { W[prop] = !W[prop]; render(); toast(ex.message, 5000); }
          return;
        }
        case 'later': W.voiceLater = true; return go(1);
        case 'connect-email': W.modules.mail = true; W.mailView = 'pick'; await saveModules().catch(() => {}); return go('mail');
        case 'finish': return finish(b, { sample: v === 'sample' });
      }
    }
    const typed = { wzEmail: (value) => (W.email = value.trim()), wzJevKey: (value) => (W.jevKey = value), wzCaldav: (value) => (W.caldavUrl = value) };
    page.addEventListener('input', (e) => {
      if (!wz || !Object.hasOwn(typed, e.target.name)) return;
      typed[e.target.name](e.target.value);
      if (W.error) fail('');
    });
    render();
    return {
      click,
      back,
      started: () => W.started,
      escape: () => W.step === 'mail' && W.mailView === 'signin' && back(),
      chatChanged: () => (W.step === 'modules' || W.step === 'account') && accountServer().then((server) => (applyServer(server), refreshView())),
      googlePassword: () => { W.googlePassword = true; render({ focusFirst: true }); },
      googleReady: () => { W.googlePassword = false; render(); },
      mailAdded: async (acc, from) => {
        const waiting = () => Boolean(from && from.isConnected) && W.step === 'mail' && W.mailView === 'signin';
        Object.assign(W, { added: acc, googlePassword: false });
        toast(t('setup.account.added', { email: acc.email }));
        ctx.S.scope = 'all';
        ctx.S.view = 'inbox';
        await ctx.refresh().catch(() => {});
        W.added = ctx.S.data.accounts.find((a) => a.id === acc.id) || acc;
        if (W.caldavUrl === '' && W.added.caldav) W.caldavUrl = W.added.caldav.url;
        if (!waiting()) return refreshView();
        W.mailView = 'pick';
        go(1);
      },
      linkWanted: (form) => Boolean(form && form.isConnected) && W.step === 'account' && W.account === 'link',
      linkChecked: () => { Object.assign(W, { account: 'create', error: '' }); render({ focusFirst: true }); },
      accountDone: async ({ email, joined, form }) => {
        Object.assign(W, { signedIn: true, accountEmail: email, joined });
        applyServer(await accountServer());
        if (form && form.isConnected && W.step === 'account') go(1); else refreshView();
      },
      sample: (btn) => finish(btn, { sample: true, quick: true }),
      stop: () => { stopped = true; unsubscribe(); }
    };
  }
  if (chat === 'link') showChatLink();
  else if (chat === 'account') showChatAccount({ mode: 'signup' });
  else if (!first) showGrid(); else wizardOn().then((on) => page.isConnected && (on ? (wz = startWizard()) : showGrid()));
}
function hostOf(url) { try { return new URL(url).host; } catch (_) { return ''; } }
function linkHost(text) {
  const s = String(text || '');
  const m = s.match(/https?:\/\/\S+/) || s.match(/[A-Za-z0-9.-]+(?::[0-9]+)?\/\S*join#\S*/);
  return m ? hostOf(/^https?:\/\//.test(m[0]) ? m[0] : `https://${m[0]}`) : '';
}
