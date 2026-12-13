import { setLanguage, t } from './i18n.js';
import { watchErrors } from './diag.js';

watchErrors();
const doc = document.documentElement;
doc.dataset.platform = window.mail.platform; // Native window controls must have space before the first interface is drawn.
const overlay = navigator.windowControlsOverlay;
function placeWindowControls() { if (overlay?.getTitlebarAreaRect().x > 0) doc.dataset.controls = 'left'; else delete doc.dataset.controls; }
overlay?.addEventListener('geometrychange', placeWindowControls);
placeWindowControls();
if (overlay) {
  let scrims = null;
  const dimWhileDialog = () => {
    const now = document.querySelectorAll('body > .scrim:not(.ch-viewer)').length;
    if (now === scrims) return;
    scrims = now;
    window.mail.call('dimTitleBar', now).catch(() => {});
  };
  new MutationObserver(dimWhileDialog).observe(document.body, { childList: true });
  dimWhileDialog();
}
try {
  const { settings } = await window.mail.call('state');
  setLanguage(settings.language);
  if (window.mail.platform === 'darwin') doc.style.setProperty('--mac-titlebar-inset', `${86 / ((settings.zoomLevel || 100) / 100)}px`);
  const composing = document.body.classList.contains('compose-window');
  if (composing) { document.title = t('composer.titles.new'); document.getElementById('compose-title').textContent = document.title; }
  await import(composing ? './compose.js' : './app.js');
} catch (error) { const toast = document.getElementById('toast'); toast.textContent = error.message; toast.classList.add('show'); }
