import { t } from './i18n.js';
import { api, esc } from './ui.js';

const GAP = 60;
const COUNTDOWN = 90;
export const codesFor = (info, purpose) =>
  Boolean(info && Array.isArray(info.features) && info.features.includes('email-codes') && info.emailCodes && Array.isArray(info.emailCodes.purposes) && info.emailCodes.purposes.includes(purpose));
const sameAddress = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
export function waitText(seconds) {
  const s = Math.max(1, Math.ceil(Number(seconds) || GAP));
  if (s < 60) return t('settings.rukoo.code.waitSeconds', { count: s });
  if (s < 3600) return t('settings.rukoo.code.waitMinutes', { count: Math.ceil(s / 60) });
  return t('settings.rukoo.code.waitHours', { count: Math.ceil(s / 3600) });
}
export function codeErrorText(ex) {
  const code = ex && ex.code;
  if (code === 'code_wrong') {
    const left = Number(ex.attemptsLeft);
    return Number.isFinite(left) && left > 0 ? t('settings.rukoo.code.wrong', { count: left }) : t('settings.rukoo.code.wrongLast');
  }
  if (['code_expired', 'code_format', 'code_in_use', 'code_required', 'mail_unavailable'].includes(code)) return t(`account.errors.${code}`);
  return null;
}
export function codeStep({ host, before = null, purpose, emailField, errorEl, compact = false, onChange = null }) {
  let el = null;
  let sentTo = null;
  let until = 0;
  let timer = null;
  let requests = 0;
  let delivered = true;
  const state = () => (el ? { email: sentTo, sent: delivered, until } : null);
  const changed = () => onChange && onChange(state());
  const input = () => el && el.querySelector('[name="emailCode"]');
  const resendButton = () => el && el.querySelector('[data-code-resend]');
  const active = () => Boolean(el && el.isConnected);
  const value = () => (input() ? String(input().value || '').trim() : '');
  const focus = () => input() && input().focus();
  const stopTimer = () => { clearInterval(timer); timer = null; };
  function showError(text, action = null) {
    errorEl.textContent = text || '';
    if (!action) return;
    const btn = document.createElement('button');
    Object.assign(btn, { type: 'button', className: 'link-btn code-offer', textContent: action.label });
    btn.dataset.codeOffer = '';
    btn.addEventListener('click', () => { btn.disabled = true; action.run(); });
    errorEl.append(' ', btn);
  }
  const stay = (text) => (showError(text), focus(), { done: false });
  function tick() {
    const btn = resendButton();
    if (!btn || !el.isConnected) return stopTimer();
    const left = Math.ceil((until - Date.now()) / 1000);
    btn.disabled = left > 0;
    btn.textContent = left > 0 && left <= COUNTDOWN ? t('settings.rukoo.code.resendIn', { count: left }) : t('settings.rukoo.code.resend');
    if (left <= 0) stopTimer();
  }
  function wait(seconds) { until = Date.now() + Math.max(1, seconds) * 1000; clearInterval(timer); timer = setInterval(tick, 1000); tick(); }
  function draw(email, { sent = true } = {}) {
    delivered = sent;
    const help = esc(t('settings.rukoo.code.help'));
    const field = compact
      ? `<input class="wn-input wide" name="emailCode" type="text" placeholder="${esc(t('settings.rukoo.code.label'))}" aria-label="${esc(t('settings.rukoo.code.label'))}" autocomplete="one-time-code" spellcheck="false" maxlength="200">
         <span class="code-help wide">${help}</span>`
      : `<label>${esc(t('settings.rukoo.code.label'))}<input type="text" name="emailCode" autocomplete="one-time-code" spellcheck="false" maxlength="200"/>
           <span class="field-help">${help}</span></label>`;
    const html = `<div class="code-step${compact ? ' wide compact' : ''}" data-code-step data-purpose="${esc(purpose)}">
        <p class="code-sent" data-code-sent>${esc(t(sent ? 'settings.rukoo.code.sent' : 'settings.rukoo.code.notSent', { email }))}</p> ${field}
        <div class="code-actions"><button type="button" class="link-btn" data-code-resend>${esc(t('settings.rukoo.code.resend'))}</button></div> </div>`;
    if (el) el.remove();
    const tpl = document.createElement('template');
    tpl.innerHTML = html.trim();
    el = tpl.content.firstElementChild;
    host.insertBefore(el, before && before.parentNode === host ? before : null);
    resendButton().addEventListener('click', () => resend());
  }
  async function send(email, { note = '' } = {}) {
    const asked = ++requests;
    const current = () => asked === requests && (!emailField || sameAddress(emailField.value, email));
    const btn = resendButton();
    if (btn) btn.disabled = true;
    try {
      const res = await api('accountEmailCode', { email, purpose });
      if (!current()) return false;
      const address = (res && res.email) || String(email || '').trim().toLowerCase();
      const again = active() && sameAddress(sentTo, address);
      sentTo = address;
      if (!again) draw(address); else { delivered = true; el.querySelector('[data-code-sent]').textContent = t('settings.rukoo.code.resent', { email: address }); }
      showError(note);
      wait(GAP);
      changed();
      focus();
      return true;
    } catch (ex) {
      if (!current()) return false;
      if (ex && ex.code === 'rate_limited') {
        const seconds = Number(ex.waitSeconds) || Number(ex.retryAfter) || GAP;
        if (!active() || !sameAddress(sentTo, email)) { sentTo = String(email || '').trim().toLowerCase(); draw(sentTo, { sent: false }); }
        wait(seconds);
        changed();
        showError(waitText(seconds));
        focus();
      } else {
        showError(codeErrorText(ex) || (ex && ex.message) || '');
        if (btn && !timer) btn.disabled = false;
      }
      return false;
    }
  }
  const resend = () => (sentTo ? send(sentTo) : Promise.resolve(false));
  const snapshot = () => (active() ? state() : null);
  function restore({ email, sent = true, until: resendAt = 0 }) {
    sentTo = email;
    draw(email, { sent });
    if (resendAt > Date.now()) wait((resendAt - Date.now()) / 1000);
  }
  function reset() {
    requests += 1;
    stopTimer();
    const had = Boolean(el);
    el?.remove();
    el = sentTo = null;
    if (had) changed();
  }
  async function submit(email, run, { invited = false } = {}) {
    if (purpose === 'signup' && active() && !value() && !invited) return stay(t('settings.rukoo.code.missing'));
    const shown = active();
    try {
      return { done: true, result: await run(shown ? value() : '') };
    } catch (ex) {
      const code = ex && ex.code;
      if (purpose === 'signup' && code === 'code_required') {
        if (shown && sameAddress(sentTo, email)) return stay(t('settings.rukoo.code.inviteWrong'));
        await send(email, { note: invited ? t('settings.rukoo.code.inviteFailed', { email }) : '' });
        return { done: false };
      }
      if (purpose === 'unlock' && code === 'locked' && shown) return stay(t('settings.rukoo.code.missing'));
      if (purpose === 'unlock' && code === 'locked' && !shown) {
        const status = await api('accountStatus').catch(() => null);
        if (codesFor(status && status.info, 'unlock')) {
          const address = () => (emailField ? emailField.value : email);
          showError(t('settings.rukoo.code.locked'), { label: t('settings.rukoo.code.emailMe'), run: () => send(address()) });
          return { done: false };
        }
      }
      const text = shown ? codeErrorText(ex) : null;
      if (text) return stay(text);
      throw ex;
    }
  }
  emailField?.addEventListener('input', () => { if (el && !sameAddress(emailField.value, sentTo)) reset(); });
  return { get active() { return active(); }, get email() { return sentTo; }, value, focus, send, submit, snapshot, restore, reset };
}
