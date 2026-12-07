// The setup page. On first run it is the setup wizard (RUK-314): Welcome, then the modules someone will use, then only
// the steps those bring (Email, Calendar, Rukoo account, Agent, Rukoo Voice) and a recap. Everywhere else, such as Add
// account, it is the plain provider grid. Both use the same sign-in forms: the provider's, Google's browser sign-in
// and team chat's link and account forms.
import { t, languages, getLanguage, getLocale, setLanguage, localize } from './i18n.js';
import { icons, providerLogos } from './icons.js';
import { api, applyTheme, brandLogo, esc, $, toast } from './ui.js';
import { showRecoveryKey } from './rukoo-account.js';
import { codeStep, codesFor } from './email-code.js';
import { setUpCategories } from './whats-new.js';
import { DEFAULT_MODULES, MODULES, stepsOf, hiddenFor, previewModes, needsMail, osOf, VOICE_DOWNLOADS, voiceCard, canOpen } from './setup-plan.js';

// The provider tiles, in the order of the grid and of the wizard's Email step.
const ORDER = ['google', 'office365', 'outlook', 'yahoo', 'exchange', 'other'];
const MIN_PASSWORD = 12;
// The help center's guide to signing in to Google with your own OAuth client.
const GOOGLE_GUIDE = 'https://help.rukoo.io/mail/google-sign-in/';

// The setup page on screen: { page, first, close, chatChanged, busy }, or null.
let current = null;
// The code step of each team chat account form drawn, made at its first submit (submitChatAccount).
const chatSteps = new WeakMap();

// Whether the first-run page is the setup wizard (main's setupWizardState): always for people, and for hidden test
// windows that ask for it. Asked once.
let wizardWanted = null;
const wizardOn = () => (wizardWanted ||= api('setupWizardState').then((s) => Boolean(s && s.show), () => false));

// Closes the setup page; firstOnly: only the first-run one, which a Rukoo account alone makes way for (app.js). A
// wizard someone has started keeps its place: it opens Rukoo itself from its last step. False when that wizard stays,
// so the window behind leaves its mode alone until then.
export function closeSetup({ firstOnly = false } = {}) {
  if (!current || (firstOnly && !current.first)) return true;
  if (firstOnly && current.busy()) return false;
  current.close();
  return true;
}

// Team chat's state changed: the grid's way in to team chat comes or goes with it, and so does the wizard's Team chat.
export function setupChatChanged() {
  current?.chatChanged();
}

// first: the first-run page, without a way back. chat: open straight on team chat's steps, 'link' or 'account', as
// Chat's signed-out state does; back closes the page then. added(): after a mail account was added here.
// offerChatOnly: opened from a mode tab by someone who uses team chat without a mail account, so the page also offers
// to turn Mail, Calendar and Meet off instead.
export function openSetup(ctx, { first = false, chat = null, added = null, offerChatOnly = false } = {}) {
  // Without a mail account and outside Chat, the page that replaces a first-run one is first-run too: nothing behind
  // it to go back to.
  if (current && current.first) first = true;
  // Replaced by this one: no setup-closed, the window stays covered.
  current?.close({ quiet: true });
  document.querySelector('.page.setup')?.remove();
  const page = document.createElement('div');
  page.className = 'page setup';
  if (first) page.dataset.first = '1';
  document.getElementById('overlays').appendChild(page);
  let providers = ctx.S.data.providers;
  // The invitation link the team chat steps carry to the account form: { link, host } as main read it.
  let chatLink = null;
  // The setup wizard on this page while it is the first-run one (startWizard), else null.
  let wz = null;

  const close = ({ quiet = false } = {}) => {
    api('googleCancel').catch(() => {});
    wz?.stop();
    page.remove();
    document.removeEventListener('keydown', onKey, true);
    if (current && current.page === page) current = null;
    // A pending join that waited for this page goes on (chat.js maybeTakeJoin).
    if (!quiet) document.dispatchEvent(new Event('rukoo:setup-closed'));
  };
  // One step back: the account form goes back to the link it carries, the rest to the grid; a page opened straight on
  // team chat closes from its first step.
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
    if (page.querySelector('.login')) back();
    else if (!first) close();
  };
  document.addEventListener('keydown', onKey, true);
  current = {
    page,
    first,
    close,
    chatChanged: () => (wz ? wz.chatChanged() : renderChatOffer()),
    busy: () => Boolean(wz && wz.started())
  };
  // A start without network left team chat hidden here: the page asks again, and the box shows once the server says so.
  if (!ctx.chatOffer()) api('chatRetryInfo').catch(() => {});

  // A form's submit button: its own, or the wizard's footer button that submits it from outside (form="wz-form").
  const submitOf = (form) => form.querySelector('button[type=submit]') || (form.id ? page.querySelector(`button[type="submit"][form="${form.id}"]`) : null);

  // Team chat without a mail account (RUK-234): on a server that has it, for someone not signed in to Rukoo yet.
  function renderChatOffer() {
    const box = page.querySelector('[data-setup-chat]');
    if (!box) return;
    const on = ctx.chatOffer();
    if (on === !box.hidden && box.childElementCount) return;
    box.hidden = !on;
    box.innerHTML = on
      ? `<span class="setup-chat-ic" aria-hidden="true">${icons.chat}</span>
        <div class="setup-chat-text">
          <h2 id="setup-chat-title">${esc(t('setup.chat.title'))}</h2>
          <p>${esc(t('setup.chat.body'))}</p>
          <div class="setup-chat-actions">
            <button class="btn secondary" data-s="chat-link">${icons.link}<span>${esc(t('chat.workspace.join'))}</span></button>
            <button class="link-btn" data-s="chat-account">${esc(t('setup.chat.account'))}</button>
          </div>
        </div>`
      : '';
  }

  const backButton = (s = 'grid') =>
    `<button class="icon-btn setup-back" data-s="${s}" data-i18n-title="common.actions.back" title="${esc(t('common.actions.back'))}">${icons.back}</button>`;
  const chatHead = (title) => `<div class="login-head"><span class="logo setup-chat-logo">${icons.chat}</span><h2>${esc(title)}</h2></div>`;

  // ---------- team chat's forms: the invitation link, then the Rukoo account ----------

  // The invitation link form. embedded: inside the wizard, whose footer button submits it and whose options say what
  // the link is for.
  function chatLinkForm(value = '', { embedded = false } = {}) {
    return `<form class="form" data-form="chat-link" autocomplete="off" ${embedded ? 'id="wz-form"' : ''}>
        ${embedded ? '' : `<p class="setup-chat-lead">${esc(t('setup.chat.linkHelp'))}</p>`}
        <label>${esc(t('chat.join.link'))}<input type="text" name="link" spellcheck="false" placeholder="https://…/join#w=…" value="${esc(value)}"/></label>
        <div class="error" data-error></div>
        ${
          embedded
            ? ''
            : `<div class="actions">
          <button type="button" class="link-btn" data-s="chat-nolink">${esc(t('setup.chat.noLink'))}</button>
          <span></span>
          <button class="btn primary" type="submit">${esc(t('setup.chat.continue'))}</button>
        </div>`
        }
      </form>`;
  }

  // Team chat, step 1: the invitation link a colleague sent, checked by main before an account exists.
  function showChatLink(value = '') {
    page.innerHTML = `
      ${backButton('chat-back')}
      <div class="setup-inner login" data-chat-step="link">
        ${chatHead(t('setup.chat.linkTitle'))}
        ${chatLinkForm(value)}
      </div>`;
    const field = page.querySelector('[name="link"]');
    field.focus();
    if (value) field.select();
  }

  async function checkChatLink(form) {
    const err = form.querySelector('[data-error]');
    const btn = submitOf(form);
    const text = String(new FormData(form).get('link') || '').trim();
    err.textContent = '';
    if (!text) {
      err.textContent = t('chat.join.badLink');
      return form.querySelector('[name="link"]').focus();
    }
    btn.disabled = true;
    try {
      const checked = await api('chatCheckLink', text);
      if (wz) {
        btn.disabled = false;
        // An answer for a form that is gone (another option, another step, or the link form drawn again) changes
        // nothing.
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
      else if (ex.code === 'bad_link' || ex.code === 'invalid') err.textContent = t('chat.join.badLink');
      else err.textContent = ex.message;
      form.querySelector('[name="link"]').focus();
    }
  }

  // What the account form needs from the server: whether it takes sign-ups, wants an invite code or mails a code, and
  // its host.
  async function accountServer() {
    const status = await api('accountStatus').catch(() => null);
    let info = status && status.info;
    if (!info && status && status.server) info = await api('accountServerInfo').catch(() => null);
    return { status, info };
  }

  // The Rukoo account form, to sign up or sign in. server: accountServer()'s answer. embedded: inside the wizard,
  // without the title, the lead the wizard's step says already, and the buttons its footer and options hold.
  function chatAccountForm({ mode = 'signup', server = {}, embedded = false } = {}) {
    const { status, info } = server;
    const signups = info && info.signups;
    const closed = signups === 'closed';
    const signIn = mode === 'signin' || closed;
    // On an invite-only server an invitation link stands in for the invite code where the server says so (contract
    // 2.12); without one, or where it doesn't, the form asks for the code.
    const linkIsCode = Boolean(chatLink && info && info.workspace && info.workspace.inviteSignups);
    const askCode = !signIn && signups === 'invite' && !linkIsCode;
    // A server that checks addresses takes the invite code as an alternative to a code sent by email.
    const verified = codesFor(info, 'signup');
    const host = ctx.chatHost() || hostOf(status && status.server);
    const lead = chatLink ? t('setup.chat.accountLeadLink', { host }) : t('setup.chat.accountLead', { host });
    const showLead = !embedded || chatLink;
    // Opened straight from Chat: what the server can read, as the wizard's account step says it above its options.
    const privacy = embedded
      ? ''
      : `<p class="setup-chat-lead setup-chat-privacy">${icons.lock}<span><b>${esc(t('whatsNew.account.e2e'))}</b> ${esc(t('setup.wizard.account.e2eText'))} <b>${esc(
          t('setup.wizard.account.chatTitle')
        )}</b> ${esc(t('setup.wizard.account.chatText'))}</span></p>`;
    return `<form class="form" data-form="${signIn ? 'chat-signin' : 'chat-signup'}" autocomplete="off" ${embedded ? 'id="wz-form"' : ''}>
        ${showLead ? `<p class="setup-chat-lead">${esc(lead)}</p>` : ''}
        ${privacy}
        ${closed && mode !== 'signin' ? `<p class="setup-chat-lead">${esc(t('settings.rukoo.closed'))}</p>` : ''}
        <label>${esc(t('setup.fields.email'))}<input type="email" name="email" autocomplete="username" spellcheck="false" placeholder="${esc(t('setup.fields.emailExample'))}"/></label>
        <label>${esc(t('setup.fields.password'))}<input type="password" name="password" autocomplete="${signIn ? 'current-password' : 'new-password'}"/>
          ${signIn ? '' : `<span class="field-help">${esc(t('settings.rukoo.passwordHelp'))}</span>`}</label>
        ${signIn ? '' : `<label>${esc(t('settings.rukoo.repeat'))}<input type="password" name="repeat" autocomplete="new-password"/></label>`}
        ${
          askCode
            ? verified
              ? `<label>${esc(t('settings.rukoo.inviteOptional'))}<input type="text" name="invite" spellcheck="false" autocomplete="off" aria-describedby="setup-invite-help"/><span class="field-help" id="setup-invite-help">${esc(t('settings.rukoo.inviteOptionalHelp'))}</span></label>`
              : `<label>${esc(t('settings.rukoo.invite'))}<input type="text" name="invite" spellcheck="false" autocomplete="off"/></label>`
            : ''
        }
        ${signIn ? '' : `<label class="inline"><input type="checkbox" name="understand"/> ${esc(t('settings.rukoo.understand'))}</label>`}
        <div class="error" data-error></div>
        ${
          embedded
            ? ''
            : `<div class="actions">
          ${
            closed
              ? '<span></span>'
              : `<button type="button" class="link-btn" data-s="${signIn ? 'chat-to-signup' : 'chat-to-signin'}">${esc(t(signIn ? 'setup.chat.toSignUp' : 'setup.chat.toSignIn'))}</button>`
          }
          <span></span>
          <button class="btn primary" type="submit">${esc(signIn ? t('settings.rukoo.signIn') : t('settings.rukoo.create'))}</button>
        </div>`
        }
      </form>`;
  }

  // Team chat, step 2: a Rukoo account, new or existing, which carries the link (main remembers it as a pending join,
  // which Chat opens as soon as it shows, also after a restart).
  async function showChatAccount({ mode = 'signup' } = {}) {
    const server = await accountServer();
    if (!page.isConnected) return;
    const signIn = mode === 'signin' || (server.info && server.info.signups === 'closed');
    page.innerHTML = `
      ${backButton('chat-back')}
      <div class="setup-inner login" data-chat-step="account">
        ${chatHead(signIn ? t('setup.chat.signInTitle') : t('setup.chat.signUpTitle'))}
        ${chatAccountForm({ mode, server })}
      </div>`;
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
    const stop = (message, name) => {
      err.textContent = message;
      if (name) form.querySelector(`[name="${name}"]`)?.focus();
    };
    err.textContent = '';
    if (!email) return stop(t('account.errors.invalid_email'), 'email');
    if (signIn && !password) return stop(t('account.errors.unauthorized'), 'password');
    if (!signIn) {
      if ([...password].length < MIN_PASSWORD) return stop(t('account.errors.weak_password'), 'password');
      if (password !== f.get('repeat')) return stop(t('settings.rukoo.mismatch'), 'repeat');
      if (f.get('understand') !== 'on') return stop(t('settings.rukoo.needUnderstand'), 'understand');
    }
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span>${esc(t('settings.rukoo.working'))}`;
    const join = chatLink ? chatLink.link : '';
    // The code step (email-code.js): a sign-up's on a server that checks addresses, a sign-in's for a locked account.
    let step = chatSteps.get(form);
    if (!step) {
      step = codeStep({ host: form, before: err, purpose: signIn ? 'unlock' : 'signup', emailField: form.querySelector('[name="email"]'), errorEl: err });
      chatSteps.set(form, step);
    }
    try {
      if (signIn) {
        const out = await step.submit(email, (emailCode) => api('accountSignIn', { email, password, join, emailCode }));
        if (!out.done) {
          btn.disabled = false;
          btn.textContent = label;
          return;
        }
        toast(t('settings.rukoo.signedIn'));
      } else {
        const invite = String(f.get('invite') || '').trim();
        const out = await step.submit(email, (emailCode) => api('accountSignUp', { email, password, invite, join, emailCode }), { invited: Boolean(invite) });
        if (!out.done) {
          btn.disabled = false;
          btn.textContent = label;
          return;
        }
        await showRecoveryKey(out.result.recoveryKey);
        toast(t('settings.rukoo.welcome'));
      }
    } catch (ex) {
      if (!page.isConnected) return;
      btn.disabled = false;
      btn.textContent = label;
      return stop(ex.message);
    }
    // In the wizard the steps go on; Chat opens with the rest of Rukoo at its end.
    if (wz) return wz.accountDone({ email, joined: Boolean(join), form });
    close();
    // Chat opens, and with a link its Join dialog (chat.js maybeTakeJoin).
    await ctx.enterChat();
  }

  // ---------- the provider grid, and the sign-in forms ----------

  function showGrid() {
    // The first-run page has no way back. When the profile has settings worth reaching (a Rukoo account, or tabs
    // turned off), Settings stays reachable from here, so nobody is left on this page without a way to Tabs.
    const settings = first && ctx.settingsFromSetup && ctx.settingsFromSetup();
    page.innerHTML = `
      ${first ? '' : `<button class="icon-btn setup-back" data-s="close" data-i18n-title="common.actions.back" title="${esc(t('common.actions.back'))}">${icons.back}</button>`}
      ${settings ? settingsButton() : ''}
      <div class="setup-inner">
        ${first ? brandLogo('setup-logo') : ''}
        <h1 data-i18n="setup.title">${esc(t('setup.title'))}</h1>
        <label class="setup-language"><span>${esc(t('setup.language.label'))}</span>
          <select data-s="language" aria-label="${esc(t('setup.language.label'))}">
            ${languages.map((language) => `<option value="${language.code}" ${language.code === getLanguage() ? 'selected' : ''}>${esc(language.name)}</option>`).join('')}
          </select>
        </label>
        <div class="provider-grid">
          ${ORDER.map((id) => {
            const p = providers.find((x) => x.id === id);
            return `<button class="provider" data-provider="${id}"><span class="logo">${providerLogos[id]}</span><span>${esc(p.label)}</span></button>`;
          }).join('')}
        </div>
        <button class="setup-demo" data-s="demo" data-i18n="setup.demo.action">${esc(t('setup.demo.action'))}</button>
        ${offerChatOnly ? `<button class="setup-demo" style="margin-top:4px" data-s="chat-only" data-i18n="setup.chatOnly.action">${esc(t('setup.chatOnly.action'))}</button>` : ''}
        <section class="setup-chat" data-setup-chat aria-labelledby="setup-chat-title" hidden></section>
      </div>`;
    renderChatOffer();
  }

  const settingsButton = () =>
    `<button class="icon-btn setup-settings" data-s="settings" data-i18n-title="settings.title.short" title="${esc(t('settings.title.short'))}" aria-label="${esc(t('settings.title.short'))}">${icons.settings}</button>`;

  // Google accounts sign in through the browser (OAuth); a password form stays available as fallback. The view, without
  // its head. embedded: inside the wizard, whose footer holds Sign in with Google.
  function googleView({ embedded = false } = {}) {
    return `<p class="note" data-i18n="setup.google.help">${esc(t('setup.google.help'))}</p>
        <div class="error" data-error style="margin-top:14px"></div>
        <div class="actions" style="margin-top:22px">
          <button class="link-btn" data-s="password-mode" data-i18n="setup.google.passwordMode">${esc(t('setup.google.passwordMode'))}</button>
          ${embedded ? '' : `<button class="btn primary" data-s="google" data-i18n="setup.google.action">${esc(t('setup.google.action'))}</button>`}
        </div>
        <div class="google-wait" hidden>
          <span class="spinner" aria-hidden="true"></span>
          <span data-i18n="setup.google.wait">${esc(t('setup.google.wait'))}</span>
          <button class="link-btn" data-s="google-cancel" data-i18n="common.actions.cancel">${esc(t('common.actions.cancel'))}</button>
        </div>`;
  }

  function showGoogle() {
    page.innerHTML = `
      ${backButton('grid')}
      <div class="setup-inner login">
        ${loginHead('google')}
        ${googleView()}
      </div>`;
  }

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

  // The link to a provider's app password page, for Google and Yahoo. id: the provider whose page it opens.
  const appPasswordLink = (id) =>
    `<button type="button" class="link-btn" data-s="app-password" data-app-password="${esc(id)}" data-i18n="setup.appPassword.create">${esc(t('setup.appPassword.create'))}${icons.popOut}</button>`;
  const appPasswordUrl = (id) => providers.find((x) => x.id === id)?.appPasswordUrl || null;

  // The form's title: the provider, or for Other server the mail server itself, since "Other" names no company.
  const loginTitle = (id) => (id === 'other' ? t('setup.signIn.otherTitle') : t('setup.signIn.title', { provider: providers.find((x) => x.id === id).label }));
  const loginHead = (id) =>
    `<div class="login-head"><span class="logo">${providerLogos[id]}</span><h2>${esc(id === 'google' && ctx.S.data.googleAvailable ? t('setup.google.title') : loginTitle(id))}</h2></div>`;

  // Under the Google password form when this copy of Rukoo has no Google OAuth client: closed, it names only what it
  // is for; open, why there is no browser sign-in and the way to add your own, with the guide.
  const googleAdvanced = () => `<details class="setup-advanced">
      <summary>${icons.chevronRight}<span data-i18n="setup.google.advanced">${esc(t('setup.google.advanced'))}</span></summary>
      <div class="setup-advanced-body">
        <p data-i18n="setup.google.unavailable">${esc(t('setup.google.unavailable'))}</p>
        <p data-i18n="setup.google.importHelp">${esc(t('setup.google.importHelp'))}</p>
        <div class="setup-advanced-actions">
          <button type="button" class="btn sm secondary" data-s="import-google" data-i18n="setup.google.import">${esc(t('setup.google.import'))}</button>
          <button type="button" class="link-btn" data-s="open-url" data-url="${esc(GOOGLE_GUIDE)}"><span data-i18n="setup.google.guide">${esc(t('setup.google.guide'))}</span>${icons.popOut}</button>
        </div>
      </div>
    </details>`;

  // The provider's sign-in form. email: the address the wizard's Email step had typed. embedded: inside the wizard,
  // whose footer button submits it.
  function loginForm(id, { email = '', embedded = false } = {}) {
    const p = providers.find((x) => x.id === id);
    const manual = p.manual;
    // Google and Yahoo turn a normal password down, so their note comes before the password field, with the link.
    const appPassword = Boolean(p.appPasswordUrl);
    const passwordHint = appPassword ? 'setup.fields.appPasswordHint' : 'setup.fields.passwordHint';
    return `<form class="form" autocomplete="off" data-login="${esc(id)}" ${embedded ? 'id="wz-form"' : ''}>
          <label data-i18n="setup.fields.email">${esc(t('setup.fields.email'))}<input type="email" name="email" required data-i18n-placeholder="setup.fields.emailExample" placeholder="${esc(t('setup.fields.emailExample'))}" spellcheck="false" value="${esc(email)}"/></label>
          ${appPassword ? `<div class="setup-callout">${icons.info}<div><p>${esc(p.note)}</p>${appPasswordLink(id)}</div></div>` : ''}
          <label data-i18n="setup.fields.password">${esc(t('setup.fields.password'))}<span class="pw"><input type="password" name="password" required data-i18n-placeholder="${passwordHint}" placeholder="${esc(t(passwordHint))}"/>
            <button type="button" class="icon-btn" data-s="pw" data-i18n-title="setup.fields.showPassword" title="${esc(t('setup.fields.showPassword'))}">${icons.eye}</button></span></label>
          ${appPassword ? '' : `<div class="note">${esc(p.note)}</div>`}
          <div class="manual" ${manual ? '' : 'hidden'}>
            <div class="form" style="padding:0">
              <label data-i18n="setup.fields.username">${esc(t('setup.fields.username'))}<input type="text" name="user" data-i18n-placeholder="setup.fields.usernameHint" placeholder="${esc(t('setup.fields.usernameHint'))}" spellcheck="false"/></label>
              <div class="two"><label data-i18n="setup.fields.imap">${esc(t('setup.fields.imap'))}<input type="text" name="imapHost" value="${esc(p.imap.host)}"/></label>
                <label data-i18n="setup.fields.port">${esc(t('setup.fields.port'))}<input type="number" name="imapPort" value="${p.imap.port}"/></label>
                <label class="inline"><input type="checkbox" name="imapSecure" ${p.imap.secure ? 'checked' : ''}/> SSL/TLS</label></div>
              <div class="two"><label data-i18n="setup.fields.smtp">${esc(t('setup.fields.smtp'))}<input type="text" name="smtpHost" value="${esc(p.smtp.host)}"/></label>
                <label data-i18n="setup.fields.port">${esc(t('setup.fields.port'))}<input type="number" name="smtpPort" value="${p.smtp.port}"/></label>
                <label class="inline"><input type="checkbox" name="smtpSecure" ${p.smtp.secure ? 'checked' : ''}/> SSL/TLS</label></div>
              ${
                // Google's calendar needs browser sign-in; it doesn't take an app password over CalDAV.
                id === 'google'
                  ? ''
                  : `<label data-i18n="settings.server.caldav">${esc(t('settings.server.caldav'))}<input type="text" name="caldavUrl" spellcheck="false" data-i18n-placeholder="settings.server.caldavPlaceholder" placeholder="${esc(t('settings.server.caldavPlaceholder'))}"/>
                <span class="field-help" data-i18n="settings.server.caldavHelp">${esc(t('settings.server.caldavHelp'))}</span></label>`
              }
            </div>
          </div>
          <div class="error" data-error></div>
          <div class="actions">
            <button type="button" class="link-btn" data-s="manual" ${manual ? 'hidden' : ''}>${esc(t('setup.manual.action'))}</button>
            <span></span>
            ${embedded ? '' : `<button class="btn primary" type="submit" data-i18n="setup.signIn.action">${esc(t('setup.signIn.action'))}</button>`}
          </div>
        </form>
        ${id === 'google' && !ctx.S.data.googleAvailable ? googleAdvanced() : ''}`;
  }

  // The form's own behaviour: for manual setups, servers suggested from the domain as the user types.
  function wireLogin(id) {
    const form = page.querySelector('form[data-login]');
    if (!form) return;
    const email = form.elements.email;
    const suggest = () => {
      const domain = email.value.split('@')[1];
      if (!domain || (id !== 'other' && id !== 'exchange')) return;
      if (!form.elements.imapHost.dataset.touched) form.elements.imapHost.value = `imap.${domain}`;
      if (!form.elements.smtpHost.dataset.touched) form.elements.smtpHost.value = `smtp.${domain}`;
    };
    email.addEventListener('input', suggest);
    form.querySelectorAll('[name=imapHost],[name=smtpHost]').forEach((i) => i.addEventListener('input', () => (i.dataset.touched = '1')));
    // An address the wizard brought along fills the servers in at once, and the password is next.
    if (email.value) {
      suggest();
      form.elements.password.focus();
    } else email.focus();
  }

  function showLogin(id, { forcePassword = false } = {}) {
    if (id === 'google' && !forcePassword && ctx.S.data.googleAvailable) return showGoogle();
    page.innerHTML = `
      ${backButton('grid')}
      <div class="setup-inner login">
        <div class="login-head"><span class="logo">${providerLogos[id]}</span><h2>${esc(loginTitle(id))}</h2></div>
        ${loginForm(id)}
      </div>`;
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
      input.imap = { host: String(f.get('imapHost')).trim(), port: Number(f.get('imapPort')), secure: f.get('imapSecure') === 'on', user };
      input.smtp = { host: String(f.get('smtpHost')).trim(), port: Number(f.get('smtpPort')), secure: f.get('smtpSecure') === 'on', user };
      const caldav = String(f.get('caldavUrl') || '').trim();
      if (caldav) input.caldav = { url: caldav };
    }
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span>${esc(t('setup.signIn.pending'))}`;
    err.textContent = '';
    try {
      const acc = await api('addAccount', input);
      done(acc, form);
    } catch (ex) {
      if (!page.isConnected) return;
      btn.disabled = false;
      btn.textContent = t('setup.signIn.action');
      const refused = ex.code === 'auth';
      // The tile's own note already says to use an app password and links to the page: one line is enough then.
      // Under another tile, such as Other server with a Gmail address, main's message names the provider and the
      // link follows it (main names the provider from the IMAP server).
      if (refused && ex.appPasswordProvider && ex.appPasswordProvider === id && p && p.appPasswordUrl) {
        err.textContent = t('setup.appPassword.refused', { provider: p.label });
      } else {
        err.textContent = ex.message;
        if (refused && appPasswordUrl(ex.appPasswordProvider)) err.insertAdjacentHTML('beforeend', `<div>${appPasswordLink(ex.appPasswordProvider)}</div>`);
      }
      // A failed automatic setup is usually a server issue; show the manual fields. A refused password is not.
      if (!manualShown && !refused && /IMAP|SMTP|server|Verbinding|time-out/i.test(ex.message)) {
        form.querySelector('.manual').hidden = false;
        form.querySelector('[data-s="manual"]').hidden = true;
      }
    }
  });

  page.addEventListener('change', async (e) => {
    if (e.target.dataset.s !== 'language') return;
    const select = e.target;
    select.disabled = true;
    try {
      await changeLanguage(select.value);
      showGrid();
      await ctx.refresh();
    } catch (error) {
      select.disabled = false;
      toast(error.message, 5000);
    }
  });

  // The interface language, saved and applied to this page and the window behind it.
  async function changeLanguage(code) {
    await api('updateSettings', { language: code });
    ctx.S.data = await api('state');
    setLanguage(ctx.S.data.settings.language);
    providers = ctx.S.data.providers;
    localize();
  }

  // from: the form or button that signed in, so the wizard can tell whether it still shows.
  async function done(acc, from = null) {
    if (wz) return wz.mailAdded(acc, from);
    close();
    toast(t('setup.account.added', { email: acc.email }));
    ctx.S.scope = 'all';
    ctx.S.view = 'inbox';
    await ctx.refresh();
    added?.();
  }

  page.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (wz && b.dataset.wz) return wz.click(b, e);
    if (b.dataset.provider) return showLogin(b.dataset.provider);
    switch (b.dataset.s) {
      case 'close':
        return close();
      // Settings opens over this page, which stays behind it.
      case 'settings':
        return ctx.openSettings();
      case 'chat-link':
        chatLink = null;
        return showChatLink();
      case 'chat-account':
      case 'chat-nolink':
        chatLink = null;
        return showChatAccount({ mode: 'signup' });
      case 'chat-to-signin':
        return showChatAccount({ mode: 'signin' });
      case 'chat-to-signup':
        return showChatAccount({ mode: 'signup' });
      case 'chat-back':
        return back();
      case 'grid':
        api('googleCancel').catch(() => {});
        return showGrid();
      case 'google':
        return googleSignIn();
      case 'google-cancel':
        return api('googleCancel');
      case 'password-mode':
        api('googleCancel').catch(() => {});
        if (wz) return wz.googlePassword();
        return showLogin('google', { forcePassword: true });
      case 'import-google':
        try {
          if (await api('googleImportClient')) {
            ctx.S.data = await api('state');
            toast(t('setup.google.ready'));
            // Browser sign-in is there now: the Google view takes the password form's place.
            if (wz) wz.googleReady();
            else showLogin('google');
          }
        } catch (ex) {
          toast(ex.message, 5000);
        }
        return;
      case 'open-url':
        if (b.dataset.url) api('openExternal', b.dataset.url);
        return;
      case 'app-password': {
        const url = appPasswordUrl(b.dataset.appPassword);
        if (url) api('openExternal', url);
        return;
      }
      case 'manual':
        b.hidden = true;
        page.querySelector('.manual').hidden = false;
        return;
      case 'pw': {
        const input = b.previousElementSibling;
        input.type = input.type === 'password' ? 'text' : 'password';
        b.innerHTML = input.type === 'password' ? icons.eye : icons.eyeOff;
        b.dataset.i18nTitle = input.type === 'password' ? 'setup.fields.showPassword' : 'setup.fields.hidePassword';
        b.title = t(b.dataset.i18nTitle);
        return;
      }
      case 'demo':
        // From the wizard's Welcome, sample data skips the rest: Rukoo opens on the demo inbox at once, the way the
        // Ready step's Open with sample data does.
        if (wz) return wz.sample(b);
        try {
          b.disabled = true;
          const acc = await api('addAccount', { type: 'demo' });
          done(acc);
        } catch (ex) {
          b.disabled = false;
          toast(ex.message, 5000);
        }
        return;
      // Team chat without a mail account: Mail, Calendar and Meet go (Settings > General > Tabs), so their tabs stop
      // leading here.
      case 'chat-only':
        try {
          b.disabled = true;
          await api('updateSettings', { hiddenModes: ['mail', 'calendar', 'meeting'] });
          close();
          await ctx.refresh();
          toast(t('setup.chatOnly.done'), 6000);
        } catch (ex) {
          b.disabled = false;
          toast(ex.message, 5000);
        }
    }
  });

  // ---------- the setup wizard (first run) ----------

  // The wizard draws itself whole for each change; inputs keep what was typed through W and through restoreFields.
  // Its forms are the ones above: the footer's primary button submits them (form="wz-form"), and their answers come
  // back through mailAdded, linkChecked and accountDone.
  function startWizard() {
    const settings = ctx.S.data.settings || {};
    const W = {
      step: 'welcome',
      // The steps shown so far. The rail goes to one only when every step before it was shown too, so a step that a
      // new choice brings is never jumped over.
      visited: new Set(['welcome']),
      // Past Welcome: the wizard keeps its place when a Rukoo account alone could open the window (closeSetup).
      started: false,
      theme: ['light', 'dark'].includes(settings.theme) ? settings.theme : 'system',
      modules: { ...DEFAULT_MODULES },
      // Email: the tile, the address typed beside it, and 'signin' while the provider's own form shows.
      provider: null,
      email: '',
      mailView: 'pick',
      inbox: 'categories',
      sorting: 'rules',
      jevKey: '',
      // The mail account added here, and whether Google's form is the password one although browser sign-in is there.
      added: null,
      googlePassword: false,
      calSource: 'account',
      caldavUrl: '',
      booking: false,
      // The Rukoo account step: the option chosen, and whether "I have a Rukoo account" asked for the step.
      account: 'create',
      accountWanted: false,
      server: null,
      signedIn: false,
      accountEmail: '',
      joined: false,
      // Whether the account server has team chat: true, false, or null while unknown.
      chatThere: null,
      agent: 'claude',
      autonomy: 'ask',
      // The agent and level saved in agents.json by the Agent step, or null: Ready shows these.
      agentSaved: null,
      // What agentStatus said of Claude Code and Codex on this computer: 'ready', 'missing' or another state.
      found: {},
      foundAsked: false,
      voice: null,
      os: osOf(window.mail.platform),
      voiceLater: false,
      hide: settings.meetingHideWindow !== false,
      agentsRead: settings.meetingAgentsCanRead !== false,
      // The step's error line.
      error: ''
    };
    let stopped = false;

    // A new profile makes the first-run choices here, so "What's new in Rukoo 2.1" doesn't ask for them again once
    // a mail account is in (whats-new.js).
    api('whatsNewDone').catch(() => {});
    const applyServer = (server) => {
      W.server = server;
      const status = server && server.status;
      W.signedIn = Boolean(status && status.signedIn);
      W.accountEmail = (status && status.email) || W.accountEmail;
      const info = server && server.info;
      if (info) W.chatThere = Boolean(Array.isArray(info.features) && info.features.includes('workspaces-v1') && info.workspace);
    };
    // A redraw that comes from main, not from the person: it leaves a form they are filling in alone, since the form
    // holds what was typed and the code step an account form shows once a code went out (email-code.js).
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
    api('voiceState')
      .then((v) => {
        if (stopped) return;
        W.voice = v;
        if (W.step === 'voice' || W.step === 'ready') refreshView();
      })
      .catch(() => {});
    // Rukoo Voice connecting, leaving or changing while the wizard shows (main's 'meeting' state event).
    const unsubscribe = window.mail.on(({ type, payload }) => {
      if (stopped || type !== 'meeting' || !payload || payload.kind !== 'state') return;
      W.voice = payload.state;
      if (W.step === 'voice' || W.step === 'ready') refreshView();
    });

    const steps = () => stepsOf({ modules: W.modules, booking: W.booking, accountWanted: W.accountWanted });
    const indexOf = (step) => steps().indexOf(step);
    const hasMail = () => Boolean(ctx.S.data.accounts.length);
    const chatOnly = () => Boolean(W.modules.chat && W.signedIn && W.chatThere !== false && !hasMail());

    // ----- pieces -----

    const radio = (on) => `<span class="radio ${on ? 'on' : ''}" aria-hidden="true"></span>`;
    // A choice in a group of cards: the radio, a title and its help. extra: what shows under the chosen one.
    const option = (key, value, chosen, title, hint, { extra = '', disabled = false, tag = '' } = {}) => {
      const on = value === chosen;
      return `<div class="wz-opt ${on ? 'on' : ''} ${disabled ? 'off' : ''}">
          <button type="button" class="wz-opt-head" role="radio" aria-checked="${on}" data-wz="${key}" data-v="${esc(value)}" ${disabled ? 'disabled' : ''}>
            ${radio(on)}<span class="wz-opt-text"><span class="wz-opt-title">${esc(title)}${tag}</span><span class="wz-opt-hint">${esc(hint)}</span></span>
          </button>
          ${on && extra ? `<div class="wz-opt-extra">${extra}</div>` : ''}
        </div>`;
    };
    // Choices side by side, as a pill with a thumb (Language, Theme, the Voice step's system).
    const seg = (key, label, options, value) => {
      const index = Math.max(0, options.findIndex((o) => o.value === value));
      return `<div class="segmented wz-seg" role="radiogroup" aria-label="${esc(label)}" style="--n:${options.length};--i:${index}">
          <span class="seg-thumb" aria-hidden="true"></span>${options
            .map((o) => `<button type="button" role="radio" aria-checked="${o.value === value}" data-wz="${key}" data-v="${esc(o.value)}"><span class="seg-label">${esc(o.label)}</span></button>`)
            .join('')}</div>`;
    };
    const pill = (tone, text) => `<span class="mtset-pill is-${tone}"><i aria-hidden="true"></i>${esc(text)}</span>`;
    const hint = (text) => `<p class="wz-hint">${icons.info}<span>${esc(text)}</span></p>`;
    const errorLine = () => `<p class="wz-error" role="alert" ${W.error ? '' : 'hidden'}>${esc(W.error)}</p>`;
    const listOf = (items) => {
      try {
        return new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(items);
      } catch (_) {
        return items.join(', ');
      }
    };
    const providerLabel = (id) => (providers.find((x) => x.id === id) || {}).label || '';
    const MODE_TAB = {
      mail: { label: () => t('calendar.mode.mail'), icon: 'unread' },
      calendar: { label: () => t('calendar.mode.calendar'), icon: 'calendar' },
      meeting: { label: () => t('meeting.mode.label'), icon: 'mic' },
      chat: { label: () => t('chat.mode.label'), icon: 'chat' }
    };
    // The title bar's tabs for the choice, as small pills.
    const tabsHtml = (modes) =>
      modes.length
        ? `<span class="wz-tabs">${modes.map((m, i) => `<span class="wz-tab ${i === 0 ? 'on' : ''}">${icons[MODE_TAB[m].icon]}<span>${esc(MODE_TAB[m].label())}</span></span>`).join('')}</span>`
        : '';

    // ----- the steps -----

    const STEP_LABEL = {
      welcome: 'setup.wizard.steps.welcome',
      modules: 'setup.wizard.steps.modules',
      mail: 'setup.wizard.steps.mail',
      calendar: 'setup.wizard.steps.calendar',
      account: 'setup.wizard.steps.account',
      agent: 'setup.wizard.steps.agent',
      voice: 'setup.wizard.steps.voice',
      ready: 'setup.wizard.steps.ready'
    };

    const views = {
      welcome() {
        const themes = [
          { value: 'system', label: t('setup.wizard.welcome.themeSystem') },
          { value: 'dark', label: t('settings.theme.dark') },
          { value: 'light', label: t('settings.theme.light') }
        ];
        return {
          head: false,
          body: `<div class="wz-welcome">
              ${brandLogo('wz-logo')}
              <h1 class="wz-h wz-h-welcome">${esc(t('setup.wizard.welcome.title'))}</h1>
              <p class="wz-lead">${esc(t('setup.wizard.welcome.lead'))}</p>
              <div class="wz-pref">
                <span id="wz-lang">${esc(t('setup.language.label'))}</span>${seg('language', t('setup.language.label'), languages.map((l) => ({ value: l.code, label: l.name })), getLanguage())}
                <span id="wz-theme">${esc(t('settings.general.theme'))}</span>${seg('theme', t('settings.general.theme'), themes, W.theme)}
              </div>
              <button type="button" class="btn primary wz-big" data-wz="next">${esc(t('setup.wizard.welcome.start'))}${icons.chevronRight}</button>
              <div class="wz-paths">
                <button type="button" class="wz-quiet" data-s="demo">${icons.play}<span>${esc(t('setup.wizard.welcome.demo'))}</span></button>
                <button type="button" class="wz-quiet" data-wz="have-account">${icons.person}<span>${esc(t('setup.wizard.welcome.signIn'))}</span></button>
              </div>
              <ul class="wz-trust">
                <li>${icons.code}<span>${esc(t('setup.wizard.welcome.openSource'))}</span></li>
                <li>${icons.unread}<span>${esc(t('setup.wizard.welcome.noAccount'))}</span></li>
                <li>${icons.settings}<span>${esc(t('setup.wizard.welcome.later'))}</span></li>
              </ul>
            </div>`,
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
              <span class="wz-mod-ic" aria-hidden="true">${icons[ICON[id]]}</span>
              <span class="wz-mod-text"><span class="wz-mod-title">${esc(t(`setup.wizard.modules.${id}.title`))}</span><span class="wz-mod-desc">${esc(t(`setup.wizard.modules.${id}.desc`))}</span>${
                needs ? `<span class="wz-needs">${esc(needs)}</span>` : ''
              }</span>
              <span class="wz-check" aria-hidden="true">${icons.check}</span>
            </button>`;
        }).join('');
        const none = !MODULES.some((id) => W.modules[id]);
        const tabs = previewModes(W.modules, W.chatThere);
        return {
          title: t('setup.wizard.modules.title'),
          lead: t('setup.wizard.modules.lead'),
          wide: true,
          body: `<div class="wz-mods">${cards}</div>
            <div class="wz-preview" aria-hidden="true">
              <div class="wz-preview-cap"><span>${esc(t('setup.wizard.modules.preview'))}</span><span>${esc(t('setup.wizard.modules.previewSub'))}</span></div>
              <div class="wz-preview-bar">
                <img class="wz-preview-icon brand-dark" src="assets/rukoo-icon-dark.svg" alt=""><img class="wz-preview-icon brand-light" src="assets/rukoo-icon.svg" alt="">
                ${tabs.length > 1 ? tabsHtml(tabs) : '<span class="wz-tabs-empty"></span>'}
                ${tabs.some((m) => m === 'mail' || m === 'calendar') ? `<span class="wz-preview-search">${icons.search}<span>${esc(t('setup.wizard.modules.search'))}</span></span>` : '<span></span>'}
                <span class="wz-preview-agent">${icons.sparkle}</span>
              </div>
            </div>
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
        const added = W.added
          ? `<div class="card wz-added"><div class="row static"><span class="wz-ok" aria-hidden="true">${icons.check}</span><div class="text"><div class="title">${esc(t('setup.wizard.mail.connected', { email: W.added.email }))}</div><div class="desc">${esc(providerLabel(W.added.provider) || t('setup.demo.name'))}</div></div></div></div>`
          : '';
        const names = listOf(['needs-you', 'to-read', 'money', 'updates', 'promotions'].map((id) => t(`categories.presets.${id}.name`)));
        const jevExtra = `<div class="wz-jev">
            <label>${esc(t('settings.categories.key'))}<input type="password" name="wzJevKey" autocomplete="off" spellcheck="false" value="${esc(W.jevKey)}"/></label>
            <p class="wz-small">${esc(t('settings.categories.jevShares'))}</p>
          </div>`;
        const sorting = `<div class="wz-sub" role="radiogroup" aria-label="${esc(t('setup.wizard.mail.sorting'))}">
            ${option('sorting', 'rules', W.sorting, t('whatsNew.jev.rules'), t('setup.wizard.mail.rulesHint'))}
            ${option('sorting', 'jev', W.sorting, t('setup.wizard.mail.jev'), t('setup.wizard.mail.jevHint'), { extra: jevExtra })}
          </div>`;
        const inbox = tabOn
          ? `<h2 class="wz-label" id="wz-inbox">${esc(t('setup.wizard.mail.inbox'))}</h2>
            <div class="wz-opts two" role="radiogroup" aria-labelledby="wz-inbox">
              ${option('inbox', 'classic', W.inbox, t('setup.wizard.mail.classic'), t('setup.wizard.mail.classicHint'))}
              ${option('inbox', 'categories', W.inbox, t('whatsNew.welcome.categoriesTitle'), t('setup.wizard.mail.categoriesHint', { names }))}
            </div>
            ${W.inbox === 'categories' ? sorting : ''}`
          : '';
        return {
          title: t('setup.wizard.mail.title'),
          lead: t(tabOn ? 'setup.wizard.mail.lead' : 'setup.wizard.mail.leadNoTab'),
          wide: true,
          body: W.added
            ? `${added}${inbox}${errorLine()}`
            : `<div class="wz-provs" role="radiogroup" aria-label="${esc(t('setup.wizard.mail.provider'))}">${tiles}</div>
              <label class="wz-field">${esc(t('setup.fields.email'))}<input type="email" name="wzEmail" spellcheck="false" autocomplete="off" placeholder="${esc(t('setup.fields.emailExample'))}" value="${esc(W.email)}"/></label>
              ${noteKey ? hint(t(noteKey)) : ''}
              ${errorLine()}
              ${inbox}`,
          skip: !W.added,
          next: { action: () => mailNext() }
        };
      },

      calendar() {
        const acc = W.added;
        // A calendar server signs in with the mail account's password, so it needs an account with one; Google's
        // calendar comes with Google sign-in instead.
        const google = Boolean(acc && (acc.auth === 'oauth2' || acc.provider === 'google'));
        const canDav = Boolean(acc && acc.type === 'imap' && !google);
        if (!canDav && W.calSource === 'caldav') W.calSource = 'account';
        // A password account brings no calendar by itself: only a CalDAV server does.
        const accountHint = canDav && !(acc.caldav && acc.caldav.url) ? t('setup.wizard.calendar.accountNone') : t('setup.wizard.calendar.accountHint');
        const davHint = canDav ? t('setup.wizard.calendar.caldavHint') : google ? t('setup.wizard.calendar.caldavGoogle') : t('setup.wizard.calendar.caldavNoAccount');
        const field = `<label class="wz-field">${esc(t('settings.server.caldav'))}<input type="text" name="wzCaldav" spellcheck="false" placeholder="${esc(t('setup.wizard.calendar.caldavPlaceholder'))}" value="${esc(W.caldavUrl)}"/></label>`;
        return {
          title: t('setup.wizard.calendar.title'),
          lead: t('setup.wizard.calendar.lead'),
          body: `<h2 class="wz-label wz-label-first" id="wz-cal-source">${esc(t('setup.wizard.calendar.source'))}</h2>
            <div class="wz-opts" role="radiogroup" aria-labelledby="wz-cal-source">
              ${option('calSource', 'account', W.calSource, t('setup.wizard.calendar.account'), accountHint)}
              ${option('calSource', 'caldav', W.calSource, t('setup.wizard.calendar.caldav'), davHint, { extra: field, disabled: !canDav })}
            </div>
            <h2 class="wz-label" id="wz-cal-booking">${esc(t('settings.booking.title'))}</h2>
            <div class="wz-opts two" role="radiogroup" aria-labelledby="wz-cal-booking">
              ${option('booking', 'off', W.booking ? 'on' : 'off', t('setup.wizard.calendar.bookingOff'), t('setup.wizard.calendar.bookingOffHint'))}
              ${option('booking', 'on', W.booking ? 'on' : 'off', t('setup.wizard.calendar.bookingOn'), t('setup.wizard.calendar.bookingOnHint'))}
            </div>
            ${errorLine()}`,
          skip: true,
          next: { action: async () => (await saveCalendar()) && go(1) }
        };
      },

      account() {
        const needs = [
          W.modules.chat && t('setup.wizard.account.needChat'),
          W.modules.calendar && W.booking && t('setup.wizard.account.needBooking'),
          W.modules.mail && W.inbox === 'categories' && t('setup.wizard.account.needSync')
        ].filter(Boolean);
        const privacy = `<div class="wz-privacy">
            <span class="wz-privacy-ic" aria-hidden="true">${icons.lock}</span>
            <div>
              <p><b>${esc(t('whatsNew.account.e2e'))}</b> ${esc(t('setup.wizard.account.e2eText'))}</p>
              ${W.modules.chat ? `<p><b>${esc(t('setup.wizard.account.chatTitle'))}</b> ${esc(t('setup.wizard.account.chatText'))}</p>` : ''}
              ${W.modules.calendar && W.booking ? `<p><b>${esc(t('setup.wizard.account.bookingTitle'))}</b> ${esc(t('setup.wizard.account.bookingText'))}</p>` : ''}
            </div>
          </div>`;
        const needsRow = needs.length ? `<p class="wz-needs-row">${esc(t('setup.wizard.account.needs', { list: listOf(needs) }))}</p>` : '';
        if (W.signedIn) {
          return {
            title: t('setup.wizard.account.title'),
            lead: t('setup.wizard.account.lead'),
            body: `${needsRow}${privacy}<div class="card"><div class="row static"><span class="wz-ok" aria-hidden="true">${icons.check}</span><div class="text"><div class="title">${esc(t('settings.rukoo.rowSignedIn', { email: W.accountEmail }))}</div><div class="desc">${esc(t(W.joined ? 'setup.wizard.account.joined' : 'setup.wizard.account.signedInHelp'))}</div></div></div></div>`,
            next: { action: () => go(1) }
          };
        }
        const server = W.server || {};
        const info = server.info;
        const closed = Boolean(info && info.signups === 'closed');
        if (W.account === 'link' && (!W.modules.chat || chatLink)) W.account = 'create';
        if (closed && W.account === 'create') W.account = 'signin';
        const form =
          W.account === 'link'
            ? chatLinkForm('', { embedded: true })
            : W.account === 'create' || W.account === 'signin'
              ? chatAccountForm({ mode: W.account === 'signin' ? 'signin' : 'signup', server, embedded: true })
              : '';
        const createHint = t(codesFor(info, 'signup') ? 'whatsNew.account.createHintCode' : info && info.signups === 'invite' ? 'whatsNew.account.createHint' : 'setup.wizard.account.createHint');
        const options = [
          W.modules.chat && !chatLink ? option('account', 'link', W.account, t('setup.wizard.account.link'), t('setup.wizard.account.linkHint'), { extra: form }) : '',
          option('account', 'create', W.account, t('whatsNew.account.create'), closed ? t('settings.rukoo.closed') : createHint, { extra: form, disabled: closed }),
          option('account', 'signin', W.account, t('whatsNew.account.signIn'), t('whatsNew.account.signInHint'), { extra: form }),
          option('account', 'local', W.account, t('setup.wizard.account.local'), t('setup.wizard.account.localHint'))
        ].join('');
        const label = W.account === 'create' ? t('settings.rukoo.create') : W.account === 'signin' ? t('settings.rukoo.signIn') : t('setup.wizard.next');
        return {
          title: t('setup.wizard.account.title'),
          lead: t('setup.wizard.account.lead'),
          body: `${needsRow}${privacy}<div class="wz-opts" role="radiogroup" aria-label="${esc(t('setup.wizard.account.title'))}">${options}</div>`,
          skip: true,
          next: W.account === 'local' ? { action: () => go(1) } : { label, submit: true }
        };
      },

      agent() {
        if (!W.foundAsked) askFound();
        const found = (id) => {
          const s = W.found[id];
          if (s === 'ready') return ` ${pill('ok', t('setup.wizard.agent.found'))}`;
          if (s === 'missing') return ` ${pill('off', t('setup.wizard.agent.notFound'))}`;
          return '';
        };
        const card = (id, name, help) => option('agent', id, W.agent, name, help, { tag: found(id) });
        const later = W.agent === 'later';
        return {
          title: t('setup.wizard.agent.title'),
          lead: t('setup.wizard.agent.lead'),
          wide: true,
          body: `<div class="wz-agent-groups" role="radiogroup" aria-label="${esc(t('setup.wizard.agent.title'))}">
              <h2 class="wz-label wz-label-first">${esc(t('setup.wizard.agent.here'))}</h2>
              <div class="wz-opts two">${card('claude', 'Claude Code', t(W.found.claude === 'missing' ? 'setup.wizard.agent.install' : 'setup.wizard.agent.local'))}${card('codex', 'Codex', t(W.found.codex === 'missing' ? 'setup.wizard.agent.install' : 'setup.wizard.agent.local'))}</div>
              <h2 class="wz-label">${esc(t('setup.wizard.agent.server'))}</h2>
              <div class="wz-opts two">${card('clark', 'Hermes', t('setup.wizard.agent.serverHint'))}${card('openclaw', 'OpenClaw', t('setup.wizard.agent.serverHint'))}</div>
              <div class="wz-opts wz-gap">${option('agent', 'later', W.agent, t('setup.wizard.agent.later'), t('setup.wizard.agent.laterHint'))}</div>
            </div>
            ${
              later
                ? ''
                : `<h2 class="wz-label" id="wz-autonomy">${esc(t('setup.wizard.agent.autonomy'))}</h2>
              <div class="wz-opts two" role="radiogroup" aria-labelledby="wz-autonomy">
                ${option('autonomy', 'ask', W.autonomy, t('setup.wizard.agent.ask'), t('setup.wizard.agent.askHint'), { tag: ` <span class="wz-tag">${esc(t('setup.wizard.agent.recommended'))}</span>` })}
                ${option('autonomy', 'auto', W.autonomy, t('setup.wizard.agent.auto'), t('setup.wizard.agent.autoHint'))}
              </div>
              ${hint(t('setup.wizard.agent.full'))}`
            }
            ${errorLine()}`,
          skip: true,
          next: { action: async () => (await saveAgent()) && go(1) }
        };
      },

      voice() {
        const card = voiceCard(W.voice);
        const connected = card === 'connected';
        const why = [
          ['record', 'keeps'],
          ['lock', 'local'],
          ['mic', 'ptt'],
          ['link', 'connects']
        ]
          .map(([ic, k]) => `<div class="wz-why-item"><span class="wz-why-ic" aria-hidden="true">${icons[ic]}</span><span><b>${esc(t(`setup.wizard.voice.why.${k}Title`))}</b>${esc(t(`setup.wizard.voice.why.${k}Text`))}</span></div>`)
          .join('');
        const here = osOf(window.mail.platform);
        const osSwitch = `<div class="wz-os">${seg('os', t('setup.wizard.voice.osLabel'), ['windows', 'mac', 'linux'].map((o) => ({ value: o, label: OS_NAME[o] })), W.os)}
            <span class="wz-os-here">${esc(t('setup.wizard.voice.thisComputer', { os: OS_NAME[here] }))}</span></div>`;
        let install = '';
        if (W.os === 'linux') {
          install = `<div class="wz-linux">${icons.info}<p><b>${esc(t('setup.wizard.voice.linuxTitle'))}</b>${esc(t('setup.wizard.voice.linuxText'))}</p></div>`;
        } else {
          const mac = W.os === 'mac';
          const list = (mac ? [1, 2, 3, 4] : [1, 2, 3]).map((n) => `<li><span><b>${esc(t(`setup.wizard.voice.${mac ? 'mac' : 'win'}${n}Title`))}</b> ${esc(t(`setup.wizard.voice.${mac ? 'mac' : 'win'}${n}Text`))}</span></li>`).join('');
          const links = VOICE_DOWNLOADS[W.os];
          const download = `<div class="wz-dl">
              <button type="button" class="btn secondary" data-wz="open" data-v="${esc(links.main)}">${icons.download}<span>${esc(t(mac ? 'setup.wizard.voice.downloadMac' : 'setup.wizard.voice.downloadWindows'))}</span></button>
              <button type="button" class="link-btn" data-wz="open" data-v="${esc(links.alt)}">${esc(t(mac ? 'setup.wizard.voice.zipMac' : 'setup.wizard.voice.zipWindows'))}${icons.popOut}</button>
              ${mac ? `<p class="wz-small">${esc(t('setup.wizard.voice.macRequires'))}</p>` : ''}
              <p class="wz-small wz-dl-note">${esc(t(mac ? 'setup.wizard.voice.macPermissions' : 'setup.wizard.voice.ownkey'))}</p>
            </div>`;
          install = connected ? '' : `<div class="wz-install"><ol class="wz-steps">${list}</ol>${download}</div>`;
        }
        return {
          title: t('setup.wizard.voice.title'),
          lead: t('setup.wizard.voice.lead'),
          wide: true,
          body: `<div class="wz-why">${why}</div>
            ${connected ? '' : osSwitch}
            ${install}
            ${W.os === 'linux' && card === 'waiting' ? '' : connectionCard(card)}`,
          later: !connected && !(here === 'linux' && W.os === 'linux'),
          next: { action: () => go(1) }
        };
      },

      ready() {
        const r = [];
        const row = (icon, title, value, sub = '') =>
          `<div class="row static"><span class="wz-recap-ic" aria-hidden="true">${icons[icon]}</span><div class="text"><div class="title">${esc(title)}</div>${sub ? `<div class="desc">${esc(sub)}</div>` : ''}</div><span class="wz-recap-val">${value}</span></div>`;
        const shown = previewModes(W.modules, W.chatThere);
        r.push(row('tabs', t('setup.wizard.ready.tabs'), shown.length ? tabsHtml(shown) : esc(t('setup.wizard.ready.noTabs'))));

        if (needsMail(W.modules)) {
          const acc = ctx.S.data.accounts[0] || W.added;
          const style = !W.modules.mail ? '' : W.inbox === 'classic' ? t('setup.wizard.mail.classic') : jevChosen() ? t('setup.wizard.ready.categoriesJev') : t('setup.wizard.ready.categoriesRules');
          r.push(row('unread', t('setup.wizard.ready.email'), esc(acc ? acc.email : t('setup.wizard.ready.notConnected')), style));
        }
        if (W.modules.calendar) {
          // What the account brings: a CalDAV server saved on it, its own calendar, or none yet.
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
          // What agents.json holds after the step: an agent skipped or set up later shows as later.
          const NAMES = { claude: 'Claude Code', codex: 'Codex', clark: 'Hermes', openclaw: 'OpenClaw' };
          const saved = W.agentSaved;
          const sub = saved ? `${t(saved.autonomy === 'auto' ? 'setup.wizard.ready.agentAuto' : 'setup.wizard.ready.agentAsk')}${['clark', 'openclaw'].includes(saved.agent) ? ` ${t('setup.wizard.ready.agentServer')}` : ''}` : '';
          r.push(row('chat', t('setup.wizard.ready.agent'), esc(saved ? NAMES[saved.agent] : t('setup.wizard.agent.later')), sub));
        }
        if (W.modules.meeting) {
          const card = voiceCard(W.voice);
          const linux = osOf(window.mail.platform) === 'linux';
          let value;
          if (card === 'connected') value = pill('ok', W.voice.voiceVersion ? t('settings.meetings.statusConnectedVersion', { version: W.voice.voiceVersion }) : t('settings.meetings.statusConnected'));
          else if (linux) value = pill('off', t('setup.wizard.ready.voiceLinux'));
          else if (W.voiceLater) value = pill('off', t('setup.wizard.ready.voiceLater'));
          else if (card === 'update-rukoo' || card === 'update-voice') value = pill('busy', t('settings.meetings.statusIncompatible'));
          else value = pill('off', t('setup.wizard.ready.voiceWaiting'));
          r.push(row('mic', t('setup.wizard.ready.voice'), value, W.voiceLater && card !== 'connected' && !linux ? t('setup.wizard.ready.voiceLaterHelp') : ''));
        }
        const open = canOpen({ hasMail: hasMail(), chatOnly: chatOnly() });
        const actions = open
          ? `<button type="button" class="btn primary wz-big" data-wz="finish">${esc(t('setup.wizard.ready.open'))}</button>`
          : `<p class="wz-hint wz-ready-note">${icons.info}<span>${esc(t('setup.wizard.ready.noAccount'))}</span></p>
            <div class="wz-ready-actions">
              <button type="button" class="btn primary wz-big" data-wz="finish" data-v="sample">${esc(t('setup.wizard.ready.sample'))}</button>
              <button type="button" class="btn secondary wz-big" data-wz="connect-email">${esc(t('setup.wizard.ready.connectEmail'))}</button>
            </div>`;
        return {
          title: t('setup.wizard.ready.title'),
          lead: t('setup.wizard.ready.lead'),
          body: `<div class="card wz-recap">${r.join('')}</div><div class="wz-ready">${actions}</div>`,
          next: null
        };
      }
    };

    const OS_NAME = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };

    // The Voice step's card, for main's voiceState (setup-plan.js voiceCard).
    function connectionCard(card) {
      const v = W.voice || {};
      if (card === 'connected') {
        const canHide = v.canHide !== false && ['win32', 'darwin'].includes(window.mail.platform);
        const sw = (key, on, title, help) =>
          `<button type="button" class="row wz-switch-row" role="switch" aria-checked="${on}" data-wz="${key}"><div class="text"><div class="title">${esc(title)}</div><div class="desc">${esc(help)}</div></div><span class="switch ${on ? 'on' : ''}" aria-hidden="true"></span></button>`;
        const helpHide = window.mail.platform === 'darwin' ? t('settings.meetings.hideHelpMac') : t('settings.meetings.hideHelpWindows');
        return `<div class="wz-conn" data-voice="connected" role="status">
            <div class="wz-conn-top"><span class="wz-conn-ic ok" aria-hidden="true">${icons.check}</span><div class="text"><b>${esc(t('setup.wizard.voice.connectedTitle'))}</b></div>${pill('ok', v.voiceVersion ? t('settings.meetings.statusConnectedVersion', { version: v.voiceVersion }) : t('settings.meetings.statusConnected'))}</div>
            <div class="wz-conn-rows">
              ${canHide ? sw('hide', W.hide, t('settings.meetings.hide'), helpHide) : ''}
              ${sw('agents-read', W.agentsRead, t('settings.meetings.agents'), t('settings.meetings.agentsHelp'))}
            </div>
          </div>`;
      }
      if (card === 'update-rukoo' || card === 'update-voice') {
        const rukoo = card === 'update-rukoo';
        const action = rukoo
          ? `<button type="button" class="btn sm secondary" data-wz="check-updates">${esc(t('settings.updates.checkNow'))}</button>`
          : W.os !== 'linux' && VOICE_DOWNLOADS[W.os]
            ? `<button type="button" class="btn sm secondary" data-wz="open" data-v="${esc(VOICE_DOWNLOADS[W.os].main)}">${icons.download}<span>${esc(t('setup.wizard.voice.updateVoice'))}</span></button>`
            : '';
        return `<div class="wz-conn" data-voice="${card}" role="status">
            <div class="wz-conn-top"><span class="wz-conn-ic busy" aria-hidden="true">${icons.sync}</span><div class="text"><b>${esc(t(rukoo ? 'setup.wizard.voice.updateRukooTitle' : 'setup.wizard.voice.updateVoiceTitle'))}</b><span>${esc(t(rukoo ? 'meeting.voice.updateRukoo' : 'meeting.voice.updateVoice'))}</span></div>${pill('busy', t('settings.meetings.statusIncompatible'))}</div>
            ${action ? `<div class="wz-conn-actions">${action}</div>` : ''}
          </div>`;
      }
      if (card === 'insecure') {
        return `<div class="wz-conn" data-voice="insecure" role="status">
            <div class="wz-conn-top"><span class="wz-conn-ic error" aria-hidden="true">${icons.warning}</span><div class="text"><b>${esc(t('settings.meetings.statusInsecure'))}</b><span>${esc(t('meeting.voice.insecure'))}</span></div>${pill('error', t('settings.meetings.statusInsecure'))}</div>
          </div>`;
      }
      const connecting = card === 'connecting';
      return `<div class="wz-conn" data-voice="${connecting ? 'connecting' : 'waiting'}" role="status">
          <div class="wz-conn-top"><span class="wz-conn-ic wait" aria-hidden="true"><span class="wz-spin"></span></span><div class="text"><b>${esc(t(connecting ? 'setup.wizard.voice.connectingTitle' : 'setup.wizard.voice.waitTitle'))}</b><span>${esc(t(connecting ? 'setup.wizard.voice.connectingText' : 'setup.wizard.voice.waitText'))}</span></div>
          ${connecting ? '' : `<button type="button" class="btn sm secondary" data-wz="voice-check">${icons.sync}<span>${esc(t('setup.wizard.voice.checkAgain'))}</span></button>`}</div>
        </div>`;
    }

    // The provider's own sign-in form, after the Email step's Continue: Google's browser sign-in, or the password form.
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

    // ----- moving between steps -----

    // Each step's own work before a later step: false when it found something to fix, which its error line says.
    // Continue runs it and goes on; the rail runs it too before it jumps ahead to a step reached before.
    function saveMail() {
      if (W.modules.mail && W.inbox === 'categories' && W.sorting === 'jev' && !W.jevKey.trim()) return fail(t('whatsNew.jev.needKey'));
      return true;
    }

    // The Email step's Continue: on to the provider's own form, or on to the next step once an account is in.
    function mailNext() {
      if (!saveMail()) return;
      if (W.added) return go(1);
      if (!W.provider) return fail(t('setup.wizard.mail.pickFirst'));
      W.error = '';
      W.mailView = 'signin';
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
      } catch (ex) {
        if (btn) btn.disabled = false;
        return fail(ex.message);
      }
    }

    async function saveAgent() {
      if (W.agent === 'later') return true;
      try {
        await api('agentUpdateConfig', { defaultAgent: W.agent, permission: W.autonomy });
        W.agentSaved = { agent: W.agent, autonomy: W.autonomy };
        return true;
      } catch (ex) {
        return fail(ex.message);
      }
    }

    const SAVE = { mail: saveMail, calendar: saveCalendar, agent: saveAgent };

    // Jev only with a key: without one main keeps it off, so the wizard doesn't ask for it either.
    const jevChosen = () => W.sorting === 'jev' && Boolean(W.jevKey.trim());

    function fail(message) {
      W.error = message;
      const line = page.querySelector('.wz-error');
      if (line) {
        line.textContent = message;
        line.hidden = !message;
      } else render();
      return false;
    }

    // Claude Code and Codex on this computer, as Settings > Agents sees them (agentStatus): the cards say found or not
    // found once main answers, and nothing before.
    function askFound() {
      W.foundAsked = true;
      for (const id of ['claude', 'codex']) {
        api('agentStatus', id)
          .then((s) => {
            W.found[id] = s && s.state;
            if (!stopped && W.step === 'agent') render();
          })
          .catch(() => {});
      }
    }

    // The tabs chosen go to Settings > General > Tabs as soon as the step is left, so the window behind follows.
    async function saveModules() {
      const hiddenModes = hiddenFor(W.modules);
      const was = JSON.stringify(ctx.S.data.settings.hiddenModes || []);
      if (JSON.stringify(hiddenModes) === was) return;
      await api('updateSettings', { hiddenModes });
      ctx.refresh().catch(() => {});
    }

    // To another step: by: +1 or -1, or a step's name.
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
      api('googleCancel').catch(() => {});
      render({ entered: true });
    }

    // The footer's Back: a provider's form goes back to the tiles, the rest to the step before.
    function back() {
      if (W.step === 'mail' && W.mailView === 'signin') {
        api('googleCancel').catch(() => {});
        W.mailView = 'pick';
        W.googlePassword = false;
        W.error = '';
        return render({ entered: true });
      }
      if (W.step === 'account' && chatLink && !W.signedIn) {
        chatLink = null;
        W.account = 'link';
        return render();
      }
      go(-1);
    }

    // Typed values survive a redraw: those of the same step's fields, by name.
    function keepFields() {
      const values = {};
      for (const el of page.querySelectorAll('.wz-content [name]')) {
        if (el.type === 'checkbox') values[el.name] = { checked: el.checked };
        else values[el.name] = { value: el.value };
      }
      return values;
    }
    function restoreFields(values) {
      for (const el of page.querySelectorAll('.wz-content [name]')) {
        const v = values[el.name];
        if (!v) continue;
        if ('checked' in v) el.checked = v.checked;
        else el.value = v.value;
      }
    }

    let drawn = null;
    // Draws the wizard. entered: a new step, which comes in with its animation and takes the focus. focusFirst: the
    // step's first field takes the focus. focus: a selector that had it.
    function render({ entered = false, focusFirst = false } = {}) {
      if (stopped || !page.isConnected) return;
      const sameStep = drawn === `${W.step}:${W.mailView}`;
      const kept = sameStep ? keepFields() : {};
      const active = document.activeElement && page.contains(document.activeElement) ? focusKey(document.activeElement) : null;
      const list = steps();
      if (!list.includes(W.step)) W.step = list[Math.min(list.length - 1, 1)];
      const view = views[W.step]();
      const at = list.indexOf(W.step);
      // A step the rail can go to: one before this, or a later one shown before with every step ahead of it.
      const open = (i) => i < at || list.slice(0, i + 1).every((s) => W.visited.has(s));
      const settings = ctx.settingsFromSetup && ctx.settingsFromSetup();
      page.classList.add('wizard');
      page.dataset.step = W.step;
      const rail = list
        .map((s, i) => {
          const state = i === at ? 'cur' : i < at ? 'done' : '';
          const can = i !== at && open(i);
          return `<li><button type="button" class="wz-step ${state}" data-wz="goto" data-v="${s}" ${i === at ? 'aria-current="step"' : ''} ${can ? '' : 'disabled'}>
              <span class="wz-ring" aria-hidden="true">${i < at ? icons.check : i + 1}</span><span class="wz-step-label">${esc(t(STEP_LABEL[s]))}</span></button></li>`;
        })
        .join('');
      const head =
        view.head === false ? '' : view.head || `<h1 class="wz-h">${esc(view.title)}</h1>${view.lead ? `<p class="wz-lead">${esc(view.lead)}</p>` : ''}`;
      const next = view.next;
      let primary = '';
      if (next) {
        const label = esc(next.label || t('setup.wizard.next'));
        if (next.google) primary = `<button type="button" class="btn primary" data-s="google">${label}</button>`;
        else if (next.submit) primary = `<button type="submit" class="btn primary" form="wz-form">${label}</button>`;
        else primary = `<button type="button" class="btn primary" data-wz="next" ${next.disabled ? 'disabled' : ''}>${label}</button>`;
      }
      const quiet = view.later
        ? `<button type="button" class="wz-skip" data-wz="later">${esc(t('setup.wizard.voice.later'))}</button>`
        : view.skip
          ? `<button type="button" class="wz-skip" data-wz="skip">${esc(t('setup.wizard.skip'))}</button>`
          : '';
      const foot =
        view.foot === false
          ? ''
          : `<footer class="wz-foot">
              ${at > 0 ? `<button type="button" class="btn ghost" data-wz="back">${icons.back}<span>${esc(t('common.actions.back'))}</span></button>` : ''}
              <span class="wz-grow"></span>${quiet}${primary}
            </footer>`;
      page.innerHTML = `
        <div class="wz">
          <nav class="wz-rail" aria-label="${esc(t('setup.wizard.title'))}">
            <ol>${rail}</ol>
            ${settings ? `<button type="button" class="wz-quiet wz-rail-settings" data-s="settings">${icons.settings}<span>${esc(t('settings.title.short'))}</span></button>` : ''}
          </nav>
          <div class="wz-main">
            <div class="wz-scroll">
              <div class="wz-content ${view.wide ? 'wide' : ''} ${entered ? 'enter' : ''}">
                <p class="wz-kicker">${esc(t('setup.wizard.stepOf', { step: at + 1, count: list.length }))} · ${esc(t(STEP_LABEL[W.step]))}</p>
                ${head}${view.body}
              </div>
            </div>
            ${foot}
          </div>
        </div>`;
      drawn = `${W.step}:${W.mailView}`;
      if (sameStep) restoreFields(kept);
      view.mounted?.();
      if (entered) page.querySelector('.wz-scroll').scrollTop = 0;
      const content = page.querySelector('.wz-content');
      if ((entered || focusFirst) && !content.contains(document.activeElement)) {
        const fields = [...content.querySelectorAll('input:not([type=checkbox]):not([disabled])')];
        const field = focusFirst ? fields.find((f) => !f.value) || fields[0] : null;
        if (field) field.focus();
        else focusStart();
      } else if (!entered && !focusFirst && active) {
        page.querySelector(active)?.focus();
      }
    }

    // After a step change the step's heading takes the focus, so a screen reader starts there and Tab goes on from it.
    function focusStart() {
      const h = page.querySelector('.wz-content h1');
      if (!h) return;
      h.tabIndex = -1;
      h.focus({ preventScroll: true });
    }

    // A selector for the element with the focus, to find its new copy after a redraw.
    function focusKey(el) {
      if (el.dataset.wz) return `[data-wz="${el.dataset.wz}"]${el.dataset.v ? `[data-v="${CSS.escape(el.dataset.v)}"]` : ''}`;
      if (el.name) return `.wz-content [name="${CSS.escape(el.name)}"]`;
      if (el.dataset.s) return `[data-s="${el.dataset.s}"]`;
      return null;
    }

    // Rukoo opens: the categories chosen on the Email step are set up now that there is mail to sort, and the window
    // goes to its first tab, or to Chat for a workspace the link joined. sample: with the demo account, for someone who
    // added no mail account.
    // quick: Welcome's sample data, before the Email step asked about categories, so none are set up.
    async function finish(btn, { sample = false, quick = false } = {}) {
      btn.disabled = true;
      try {
        if (sample && !hasMail()) await api('addAccount', { type: 'demo' });
        // Sample data is mail to look at: its tab shows, also where Mail was left out.
        if (sample && !W.modules.mail) {
          W.modules.mail = true;
          await saveModules();
        }
        if (!quick && W.modules.mail && W.inbox === 'categories' && (hasMail() || sample)) {
          const cats = await api('categoriesState').catch(() => null);
          if (!(cats && cats.enabled)) {
            await setUpCategories({
              fixed: Boolean(cats && cats.categories && cats.categories.length),
              jev: jevChosen(),
              key: W.jevKey,
              jevWasOn: Boolean(cats && cats.jev && cats.jev.on)
            });
          }
        }
      } catch (ex) {
        btn.disabled = false;
        return toast(ex.message, 6000);
      }
      const joined = W.joined;
      // The first tab chosen that runs on mail. While Mail was hidden the window may have gone to Chat, so it goes
      // back to the tab the preview showed first.
      const first = previewModes(W.modules, W.chatThere).find((m) => m !== 'chat');
      close();
      ctx.S.scope = 'all';
      ctx.S.view = 'inbox';
      await ctx.refresh();
      if (joined) await ctx.enterChat();
      else if (first && ctx.S.data.accounts.length) ctx.showMode?.(first);
    }

    async function click(b) {
      const k = b.dataset.wz;
      const v = b.dataset.v;
      switch (k) {
        case 'next': {
          const next = W.step === 'welcome' ? null : views[W.step]().next;
          if (next && next.action) return next.action();
          return go(1);
        }
        case 'back':
          return back();
        case 'skip':
          // Skip sets nothing up: the step's choices that weren't saved go back to "not now", so Ready says so.
          W.error = '';
          if (W.step === 'mail') W.mailView = 'pick';
          if (W.step === 'calendar') {
            W.calSource = 'account';
            W.booking = false;
          }
          // The Agent step shows what agents.json holds when it comes back.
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
          try {
            await changeLanguage(v);
            render();
            await ctx.refresh();
          } catch (ex) {
            toast(ex.message, 5000);
          }
          return;
        case 'theme':
          W.theme = v;
          applyTheme(v);
          render();
          try {
            await api('updateSettings', { theme: v });
            ctx.refresh().catch(() => {});
          } catch (ex) {
            toast(ex.message, 5000);
          }
          return;
        case 'have-account':
          W.accountWanted = true;
          W.account = 'signin';
          return go('account');
        case 'module':
          W.modules[v] = !W.modules[v];
          return render();
        case 'provider':
          W.provider = v;
          W.error = '';
          return render();
        case 'inbox':
          W.inbox = v;
          return render();
        case 'sorting':
          W.sorting = v;
          W.error = '';
          return render();
        case 'calSource':
          W.calSource = v;
          W.error = '';
          return render({ focusFirst: v === 'caldav' });
        case 'booking':
          W.booking = v === 'on';
          return render();
        case 'account':
          // Not now drops a link that was checked; signing in or making an account carries it.
          if (v === 'local') chatLink = null;
          W.account = v;
          W.error = '';
          return render({ focusFirst: v !== 'local' });
        case 'agent':
          W.agent = v;
          return render();
        case 'autonomy':
          W.autonomy = v;
          return render();
        case 'os':
          W.os = v;
          return render();
        case 'open':
          if (v) api('openExternal', v);
          return;
        case 'voice-check':
          b.disabled = true;
          W.voice = await api('voiceState').catch(() => W.voice);
          return render();
        case 'check-updates':
          b.disabled = true;
          try {
            const u = await api('updatesCheck');
            toast(u && u.available ? t('settings.updates.available', { version: u.available.version }) : t('settings.updates.upToDate'));
          } catch (ex) {
            toast(ex.message, 5000);
          }
          b.disabled = false;
          return;
        case 'hide':
        case 'agents-read': {
          const key = k === 'hide' ? 'meetingHideWindow' : 'meetingAgentsCanRead';
          const prop = k === 'hide' ? 'hide' : 'agentsRead';
          W[prop] = !W[prop];
          render();
          try {
            await api('updateSettings', { [key]: W[prop] });
          } catch (ex) {
            W[prop] = !W[prop];
            render();
            toast(ex.message, 5000);
          }
          return;
        }
        case 'later':
          W.voiceLater = true;
          return go(1);
        case 'connect-email':
          W.modules.mail = true;
          W.mailView = 'pick';
          await saveModules().catch(() => {});
          return go('mail');
        case 'finish':
          return finish(b, { sample: v === 'sample' });
      }
    }

    // What was typed into the wizard's own fields.
    page.addEventListener('input', (e) => {
      if (!wz) return;
      const el = e.target;
      if (el.name === 'wzEmail') W.email = el.value.trim();
      else if (el.name === 'wzJevKey') W.jevKey = el.value;
      else if (el.name === 'wzCaldav') W.caldavUrl = el.value;
      else return;
      if (W.error) fail('');
    });

    render();
    return {
      click,
      render: () => render(),
      back,
      started: () => W.started,
      // Escape steps back out of a provider's form; the wizard itself has nothing behind it to go back to.
      escape: () => {
        if (W.step === 'mail' && W.mailView === 'signin') back();
      },
      chatChanged: () => {
        if (W.step === 'modules' || W.step === 'account') accountServer().then((server) => (applyServer(server), refreshView()));
      },
      googlePassword: () => {
        W.googlePassword = true;
        render({ focusFirst: true });
      },
      googleReady: () => {
        W.googlePassword = false;
        render();
      },
      // A mail account came in through the provider's form: the window behind shows it, and the wizard goes on from
      // that form. When the person moved on while it signed in, the wizard stays where they are.
      mailAdded: async (acc, from) => {
        const waiting = () => Boolean(from && from.isConnected) && W.step === 'mail' && W.mailView === 'signin';
        W.added = acc;
        W.googlePassword = false;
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
      // Whether an invitation link's answer still counts: the form that asked still shows.
      linkWanted: (form) => Boolean(form && form.isConnected) && W.step === 'account' && W.account === 'link',
      // The invitation link checked out: the account form that carries it comes next.
      linkChecked: () => {
        W.account = 'create';
        W.error = '';
        render({ focusFirst: true });
      },
      accountDone: async ({ email, joined, form }) => {
        W.signedIn = true;
        W.accountEmail = email;
        W.joined = joined;
        applyServer(await accountServer());
        // Signed in from a form that is gone (the person moved on): the account is there, and the wizard stays where
        // they are.
        if (form && form.isConnected && W.step === 'account') go(1);
        else refreshView();
      },
      sample: (btn) => finish(btn, { sample: true, quick: true }),
      stop: () => {
        stopped = true;
        unsubscribe();
      }
    };
  }

  if (chat === 'link') showChatLink();
  else if (chat === 'account') showChatAccount({ mode: 'signup' });
  else if (!first) showGrid();
  else {
    // The first-run page: the wizard, or the plain grid where it is off (main's setupWizardState).
    wizardOn().then((on) => {
      if (!page.isConnected) return;
      if (on) wz = startWizard();
      else showGrid();
    });
  }
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch (_) {
    return '';
  }
}

// The host of the link in text, for the other-server message; a link pasted without https:// has one too.
function linkHost(text) {
  const s = String(text || '');
  const m = s.match(/https?:\/\/\S+/) || s.match(/[A-Za-z0-9.-]+(?::[0-9]+)?\/\S*join#\S*/);
  if (!m) return '';
  return hostOf(/^https?:\/\//.test(m[0]) ? m[0] : `https://${m[0]}`);
}
