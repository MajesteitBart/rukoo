import { t, setLanguage } from './i18n.js';
import { api, esc, toast, applyTheme, onSystemThemeChange } from './ui.js';
import { icons } from './icons.js';
import { mountComposer } from './composer.js';

function setTitle(text) { document.title = text; document.getElementById('compose-title').textContent = text; }
async function init() {
  const host = document.getElementById('app');
  const [data, opts] = await Promise.all([api('state'), api('composeInit')]);
  applyTheme(data.settings.theme);
  if (!opts) return api('composeClose');
  if (!data.accounts.length) {
    host.innerHTML = `<div class="compose-empty">
        ${icons.compose}
        <h1 class="t" data-compose-empty></h1>
        <p class="h"></p>
        <div class="compose-empty-actions">
          <button class="btn ghost" data-c="close"></button>
          <button class="btn primary" data-c="setup"></button>
        </div>
      </div>`;
    const label = () => {
      setTitle(t('composer.titles.new'));
      host.querySelector('[data-compose-empty]').textContent = t('composer.errors.noAccount');
      host.querySelector('.compose-empty .h').textContent = t('composer.errors.noAccountHelp');
      host.querySelector('[data-c="close"]').textContent = t('common.actions.close');
      host.querySelector('[data-c="setup"]').textContent = t('composer.actions.setUpEmail');
    };
    label();
    host.querySelector('[data-c="close"]').addEventListener('click', () => api('composeClose'));
    host.querySelector('[data-c="setup"]').addEventListener('click', () => api('composeSetup').catch((err) => toast(err.message, 5000)));
    host.querySelector('[data-c="setup"]').focus();
    const update = async () => {
      const next = await api('state');
      if (next.accounts.length) return location.reload();
      setLanguage(next.settings.language);
      applyTheme(next.settings.theme);
      label();
    };
    window.mail.on(({ type }) => (type === 'theme' || type === 'language') && update().catch(() => {}));
    onSystemThemeChange(() => update().catch(() => {}));
    // Only on focus: a click brings the focus at mousedown, and the button it pressed must still be there when the click lands.
    window.addEventListener('focus', () => api('state').then((next) => next.accounts.length && location.reload()).catch(() => {}));
    return;
  }
  let message = opts.restore ? opts.restore.original || null : null;
  if (opts.id && !opts.restore) {
    try {
      message = await api('get', opts.id);
    } catch (err) {
      host.innerHTML = `<div class="compose-error"><p class="error">${esc(err.message)}</p><button class="btn secondary" data-i18n="common.actions.close">${esc(t('common.actions.close'))}</button></div>`;
      host.querySelector('button').addEventListener('click', () => api('composeClose'));
      return;
    }
  }
  const editor = mountComposer(host, { data, opts, message, inline: false, onTitle: setTitle });
  const retheme = async () => { const next = await api('state'); setLanguage(next.settings.language); applyTheme(next.settings.theme); editor.retheme(next); };
  window.mail.on(({ type }) => (type === 'theme' || type === 'language') && retheme());
  window.mail.on(({ type }) => type === 'modes' && api('state').then((next) => editor.modesChanged(next)).catch(() => {}));
  onSystemThemeChange(retheme);
  window.addEventListener('focus', () => api('state').then((next) => editor.accountsChanged(next)).catch(() => {}));
}
init().catch((err) => toast(err.message, 6000));
