import { t, setLanguage } from './i18n.js';
// The compose window: the editor from composer.js on its own, for mailto links and for messages
// popped out of the main window. It talks to the main process directly.
import { api, esc, toast, applyTheme, onSystemThemeChange } from './ui.js';
import { icons } from './icons.js';
import { mountComposer } from './composer.js';

// The window's title bar and the custom title in it.
function setTitle(text) {
  document.title = text;
  document.getElementById('compose-title').textContent = text;
}

async function init() {
  const host = document.getElementById('app');
  const [data, opts] = await Promise.all([api('state'), api('composeInit')]);
  applyTheme(data.settings.theme);
  if (!opts) return api('composeClose');
  // A mailto: link or the tray's New message before any account was added: say why there is no editor. It follows
  // the language and theme like the editor, and turns into the editor, with the link's fields, once an account exists.
  // Set up email brings the main window forward on the page that adds one; this window stays open meanwhile, so
  // coming back to it after the account was added finds the editor.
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
    // The words change in place for another language, so the buttons and the keyboard on them stay.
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
    // An account is added in the main window; coming back here finds it. Only that: a click into this window brings
    // the focus at mousedown, and the button it pressed has to be there still when the click lands.
    window.addEventListener('focus', () => api('state').then((next) => next.accounts.length && location.reload()).catch(() => {}));
    return;
  }
  // An editor that opens again after Undo send keeps the email it answers, which may have moved meanwhile.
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
  const editor = mountComposer(host, {
    data,
    opts,
    message,
    inline: false,
    onTitle: setTitle
  });
  const retheme = async () => {
    const next = await api('state');
    setLanguage(next.settings.language);
    applyTheme(next.settings.theme);
    editor.retheme(next);
  };
  window.mail.on(({ type }) => (type === 'theme' || type === 'language') && retheme());
  // Settings > General > Tabs changed in any window (main.js modesMaybeChanged): the calendar button and anything open
  // from it follow at once, without waiting for the focus.
  window.mail.on(({ type }) => type === 'modes' && api('state').then((next) => editor.modesChanged(next)).catch(() => {}));
  onSystemThemeChange(retheme);
  // Main's account updates reach only the main window. Coming back from it, the editor follows a default account
  // changed there.
  window.addEventListener('focus', () => api('state').then((next) => editor.accountsChanged(next)).catch(() => {}));
}

init().catch((err) => toast(err.message, 6000));
