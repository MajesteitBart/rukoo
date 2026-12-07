import { t, languages, setLanguage, localize, getLocale } from './i18n.js';
import { icons } from './icons.js';
import { api, brandLogo, esc, toast, dialog, confirmDialog, choiceDialog, numericDate, hhmm, KEEP_OPEN } from './ui.js';
import { settingsRow, cancelButton, radioRows, wireRadios, sectionCard, sleep } from './dom.js';
import { icon as panelIcon } from './agent/bui.js';
import { setupTarget } from './agent/pick.js';
import { ACTIONS, shortcutList, storedShortcuts, SHORTCUT_ICONS, SHORTCUT_NAME, SHORTCUT_RESERVED, SHORTCUTS_MAX, SHORTCUT_LABEL_MAX, SHORTCUT_PROMPT_MAX } from './agent/actions.js';
import { signatureHtml, accountSignatureHtml, usesGeneralSignature } from './composer.js';
import { editSignature, signaturePreview } from './signature.js';
import { accountPages, ACCOUNT_VIEWS } from './rukoo-account.js';
import { categoryPages, CATEGORY_VIEWS } from './categories-settings.js';
import { calendarSettingsPages, CALENDAR_VIEWS } from './calendar-settings.js';
import { meetingSettingsPages } from './meeting-settings.js';
import { bookingPages, BOOKING_VIEWS } from './booking-settings.js';
import { videoPages, VIDEO_VIEWS } from './video-settings.js';
import { SCHEMES, ACTIONS as KEY_ACTIONS, bindings, display, keyLabel } from './keymap.js';
import { MODES, visibleModes, canHide, withMode } from './modes.js';

const SECTIONS = [
  { id: 'general', icon: 'settings', label: 'settings.sections.general' }, { id: 'accounts', icon: 'person', label: 'settings.sections.accounts' },
  { id: 'mail', icon: 'inbox', label: 'settings.sections.mail' }, { id: 'calendar', icon: 'calendar', label: 'settings.sections.calendar' },
  { id: 'meetings', icon: 'mic', label: 'settings.sections.meetings' }, { id: 'agents', icon: 'sparkle', label: 'settings.sections.agents' },
  { id: 'notifications', icon: 'bell', label: 'settings.sections.notifications' }, { id: 'about', icon: 'info', label: 'settings.sections.about' }
];
const PAGE_SECTIONS = { tabs: 'general', keyboard: 'general', account: 'accounts', server: 'accounts', aliases: 'accounts', signatures: 'mail', folders: 'mail', swipe: 'mail', spam: 'mail', vips: 'mail', meetings: 'meetings', agents: 'agents', shortcuts: 'agents', phone: 'agents' };
const IMMEDIATE = /^(agent-copy|acc-sync|acc-google|alias-gmail|notify-test|updates-check|updates-install|release-notes|rukoo-sync|rukoo-export|rukoo-link|booking-sync|cat-again)/;
const sectionOf = (view) => {
  if (PAGE_SECTIONS[view]) return PAGE_SECTIONS[view];
  if (ACCOUNT_VIEWS.includes(view)) return 'accounts';
  if (CATEGORY_VIEWS.includes(view)) return 'mail';
  if (CALENDAR_VIEWS.includes(view) || BOOKING_VIEWS.includes(view) || VIDEO_VIEWS.includes(view)) return 'calendar';
  return SECTIONS.some((x) => x.id === view) ? view : null;
};
const MODE_LABELS = { mail: 'calendar.mode.mail', calendar: 'calendar.mode.calendar', meeting: 'meeting.mode.label', chat: 'chat.mode.label' };
const SCHEME_NAMES = { rukoo: 'Rukoo', gmail: 'Gmail', outlook: 'Outlook', apple: 'Apple Mail', thunderbird: 'Thunderbird' };
const SWIPE = ['none', 'read', 'archive', 'delete', 'star', 'move', 'category'];
const QUICK = ['archive', 'read', 'delete', 'star', 'move', 'category'];
const opt = (value, label, hint) => {
  const o = { value, get label() { return t(label); } };
  if (hint) Object.defineProperty(o, 'hint', { get: () => t(hint), enumerable: true });
  return o;
};
const THEMES = [opt('system', 'settings.theme.system'), opt('light', 'settings.theme.light'), opt('dark', 'settings.theme.dark')];
const DENSITY = [opt('standard', 'settings.density.standard', 'settings.density.standardHint'), opt('compact', 'settings.density.compact', 'settings.density.compactHint')];
const BADGES = [opt('new', 'settings.badge.new'), opt('unread', 'settings.badge.unread'), opt('none', 'common.values.none')];
const INTERVALS = [opt(0, 'settings.sync.manual'), opt(1, 'settings.sync.minute'), opt(5, 'settings.sync.fiveMinutes'), opt(15, 'settings.sync.fifteenMinutes'), opt(30, 'settings.sync.thirtyMinutes'), opt(60, 'settings.sync.hour')];
const UNDO_SEND = [opt(0, 'settings.undoSend.off'), ...[5, 10, 20, 30].map((count) => ({ value: count, get label() { return t('settings.undoSend.seconds', { count }); } }))];
const releaseNotesUrl = (version) => `https://rukoo.io/changelog/${/^\d+\.\d+\.\d+$/.test(version || '') ? `#v${version.replace(/\./g, '-')}` : ''}`;
const CHANNELS = [opt('stable', 'settings.updates.stable', 'settings.updates.stableHint'), opt('nightly', 'settings.updates.nightly', 'settings.updates.nightlyHint')];
const COLORS = [
  opt('#2fd6c0', 'settings.colors.turquoise'), opt('#4a7dff', 'settings.colors.blue'), opt('#ff8a3d', 'settings.colors.orange'), opt('#c56cf0', 'settings.colors.purple'),
  opt('#f5c542', 'settings.colors.yellow'), opt('#ff5d73', 'settings.colors.red'), opt('#5ec2ff', 'settings.colors.lightBlue')
];
const hideableViews = () => [
  ['vip', t('mailbox.folders.vip')], ['starred', t('mailbox.folders.starred')], ['saved', t('mailbox.folders.saved')], ['drafts', t('mailbox.folders.drafts')],
  ['sent', t('mailbox.folders.sent')], ['trash', t('mailbox.folders.trash')], ['junk', t('mailbox.folders.junk')], ['archive', t('mailbox.folders.archive')]
];
const PICKS = {
  density: ['settings.general.density', DENSITY, 'density'], theme: ['settings.general.theme', THEMES, 'theme'], badge: ['settings.general.badge', BADGES, 'badge'],
  interval: ['settings.general.sync', INTERVALS, 'syncInterval', true], 'undo-send': ['settings.general.undoSend', UNDO_SEND, 'undoSend', true]
};
const PAGES = ['folders', 'tabs', 'spam', 'vips', 'keyboard', 'swipe', 'signatures'];
const labelOf = (list, value) => (list.find((x) => x.value === value) || list[0]).label;
const hostOf = (url) => { try { return new URL(url).host; } catch (_) { return url; } };
const AGENT_IDS = ['clark', 'claude', 'codex', 'openclaw'];
const AGENT_PRODUCTS = { clark: 'Hermes Agent', claude: 'Claude Code', codex: 'Codex', openclaw: 'OpenClaw' };
const AGENT_STATES = ['starting', 'ready', 'offline', 'unconfigured', 'disabled', 'missing', 'unauthorized', 'unknown'];
const ACCESS = [opt('ask', 'settings.agents.accessAsk', 'settings.agents.accessAskHint'), opt('full', 'settings.agents.accessFull', 'settings.agents.accessFullHint')];
const PERMISSION = [opt('ask', 'agent.permission.ask', 'settings.agents.permissionAskHint'), opt('auto', 'agent.permission.auto', 'settings.agents.permissionAutoHint'), opt('full', 'agent.permission.full', 'settings.agents.permissionFullHint')];
const isCustom = (id) => /^cx_[a-z0-9]{10}$/.test(String(id || ''));
const customOf = (config, id) => (config && Array.isArray(config.custom) && config.custom.find((x) => x.id === id)) || null;
const allAgentIds = (config) => [...AGENT_IDS, ...((config && config.custom) || []).map((x) => x.id)];
const agentConf = (config, id) => (isCustom(id) ? customOf(config, id) || {} : (config && config[id]) || {});
const agentPatch = (id, fields) => (isCustom(id) ? { custom: { [id]: fields } } : { [id]: fields });
const CUSTOM_PRESETS = ['booper', 'runs', 'openai'];
const productOf = (config, id) => (isCustom(id) ? t(`settings.agents.preset.${(customOf(config, id) || {}).preset || 'runs'}`) : AGENT_PRODUCTS[id]);
const agentName = (config, id) => {
  if (isCustom(id)) return (customOf(config, id) || {}).name || t('settings.agents.removedAgent');
  return id === 'clark' ? (config && config.clark && config.clark.name) || 'Hermes' : id === 'claude' ? 'Claude' : id === 'openclaw' ? 'OpenClaw' : 'Codex';
};
const agentStateOf = (status, id) => { const s = status && status[id] ? status[id].state : 'starting'; return AGENT_STATES.includes(s) ? s : 'unknown'; };
const agentDot = (state) => (state === 'ready' ? 'ready' : state === 'offline' || state === 'unauthorized' ? 'offline' : state === 'starting' ? 'starting' : 'unconfigured');
const shortcutWhen = (s) =>
  s.custom
    ? s.when === 'always' ? t('settings.shortcuts.whenAlways') : t('settings.shortcuts.whenEmail')
    : s.needsUnsubscribe ? t('settings.shortcuts.whenNewsletter') : s.needsEmail ? t('settings.shortcuts.whenEmail') : t('settings.shortcuts.whenNoEmail');
function shortcutDialog(s, list) {
  const fresh = !s;
  const custom = fresh || s.custom;
  let iconName = custom ? (s && s.icon) || 'sparkle' : s.icon;
  let when = custom ? (s && s.when) || 'email' : null;
  const buttons = [];
  if (s && s.custom) buttons.push({ get label() { return t('common.actions.delete'); }, value: 'delete', danger: true });
  if (s && !s.custom && (s.edited.label || s.edited.prompt)) buttons.push({ get label() { return t('settings.shortcuts.restore'); }, value: 'restore', left: true });
  buttons.push(cancelButton(), {
    get label() { return fresh ? t('common.actions.add') : t('common.actions.save'); },
    value: (scrim) => {
      const form = scrim.querySelector('.shortcut-form');
      const field = (name) => form.querySelector(`[name="${name}"]`);
      const fail = (name, message) => ((form.querySelector('[data-error]').textContent = message), field(name).focus(), KEEP_OPEN);
      const label = field('label').value.trim();
      const prompt = field('prompt').value.trim();
      if (!label) return fail('label', t('settings.shortcuts.needLabel'));
      if (!prompt) return fail('prompt', t('settings.shortcuts.needPrompt'));
      if (!custom) return { label, prompt };
      const key = field('key').value.trim().replace(/^\//, '').toLowerCase();
      if (!SHORTCUT_NAME.test(key) || key.length > 40) return fail('key', t('settings.shortcuts.badCommand'));
      if (SHORTCUT_RESERVED.has(key) || ACTIONS.some((a) => a.key === key) || list.some((x) => x.key === key && x !== s)) return fail('key', t('settings.shortcuts.takenCommand', { name: key }));
      return { label, prompt, key, icon: iconName, when };
    }
  });
  return dialog({
    title: fresh ? t('settings.shortcuts.newTitle') : t('settings.shortcuts.editTitle'),
    wide: true,
    buttons,
    render(body) {
      const iconButtons = SHORTCUT_ICONS.map((name) => `<button type="button" class="shortcut-icon" role="radio" data-icon="${name}" aria-checked="${name === iconName}" aria-label="${esc(name)}">${panelIcon(name, 15).outerHTML}</button>`).join('');
      const whenRows = radioRows('when', [{ value: 'email', label: t('settings.shortcuts.whenEmailOption') }, { value: 'always', label: t('settings.shortcuts.whenAlwaysOption') }], when);
      body.innerHTML = `<div class="form shortcut-form" style="padding:0">
        <label>${esc(t('settings.shortcuts.label'))}<input type="text" name="label" maxlength="${SHORTCUT_LABEL_MAX}" spellcheck="false" autocomplete="off" value="${esc(s ? s.label : '')}"/></label>
        <label>${esc(t('settings.shortcuts.command'))}<span class="shortcut-command"><span aria-hidden="true">/</span><input type="text" name="key" maxlength="40" spellcheck="false" autocomplete="off" value="${esc(s ? s.key : '')}" ${custom ? '' : 'disabled'} placeholder="${esc(t('settings.shortcuts.commandPlaceholder'))}"/></span>
          <span class="field-help">${esc(custom ? t('settings.shortcuts.commandHelp') : t('settings.shortcuts.commandFixed'))}</span></label>
        ${custom ? `<div class="shortcut-field"><span class="shortcut-field-label" id="shortcut-when">${esc(t('settings.shortcuts.when'))}</span>
          <div class="choices" role="radiogroup" aria-labelledby="shortcut-when">${whenRows}</div></div>
        <div class="shortcut-field"><span class="shortcut-field-label" id="shortcut-icon">${esc(t('settings.shortcuts.icon'))}</span>
          <div class="shortcut-icons" role="radiogroup" aria-labelledby="shortcut-icon">${iconButtons}</div></div>` : ''}
        <label>${esc(t('settings.shortcuts.prompt'))}<textarea name="prompt" rows="7" maxlength="${SHORTCUT_PROMPT_MAX}" spellcheck="false">${esc(s ? s.prompt : '')}</textarea>
          <span class="field-help">${esc(custom ? t('settings.shortcuts.promptHelp') : t('settings.shortcuts.promptHelpBuiltin'))}</span></label>
        <div class="error" data-error></div>
      </div>`;
      body.querySelector('.shortcut-form').addEventListener('input', () => (body.querySelector('[data-error]').textContent = ''));
      wireRadios(body, 'when', (value) => (when = value));
      wireRadios(body, 'icon', (value) => (iconName = value));
    }
  });
}
export function promptDialog(title, value = '', { multiline = false, placeholder = '' } = {}) {
  return dialog({
    title,
    buttons: [cancelButton(), { get label() { return t('common.actions.save'); }, value: (scrim) => scrim.querySelector('.form-input').value }],
    render(body) {
      const control = multiline ? `<textarea class="form-input" placeholder="${esc(placeholder)}">${esc(value)}</textarea>` : `<input class="form-input" type="text" value="${esc(value)}" placeholder="${esc(placeholder)}"/>`;
      body.innerHTML = `<div class="form" style="padding:0">${control}</div>`;
    }
  });
}
export function openSettings(ctx, { view, id = null, state = null, section: startSection = null } = {}) {
  const page = document.createElement('div');
  page.className = 'page settings';
  document.getElementById('overlays').appendChild(page);
  const start = view === 'meetings' ? null : view;
  const stack = !start ? ['main'] : start === 'server' ? ['main', 'account', 'server'] : ['main', start];
  const top = () => stack[stack.length - 1];
  let section = (startSection && sectionOf(startSection)) || (view && sectionOf(view)) || 'general';
  let params = id ? { id } : {};
  let revealing = start === 'agents' && id ? { id, state } : null;
  let updates = null;
  const download = () => {
    const install = updates && updates.install;
    return install && updates.available && install.version === updates.available.version ? install : null;
  };
  const updatesValue = () => {
    const d = download();
    if (d && d.status === 'downloading') return t('settings.updates.downloading', { version: d.version, percent: d.percent });
    if (d && d.status === 'ready') return t('settings.updates.ready', { version: d.version });
    if (updates && updates.available) return t('settings.updates.available', { version: updates.available.version });
    return updates && updates.checkedAt ? t('settings.updates.upToDate') : '';
  };
  const showUpdates = (state) => {
    const was = download() && download().status;
    updates = state;
    if ((download() && download().status) !== was) return render();
    const value = page.querySelector('[data-a="updates-check"] .value');
    if (value) value.textContent = updatesValue();
  };
  let pairWatch = null;
  const notices = { supported: null, test: null, testing: false }; // Whether the system allows notifications can't be asked, so the test is how to find out.
  let chatOn = false;
  let appVersion = null;
  const noticesDesc = () => {
    const r = notices.test;
    if (notices.testing) return t('settings.general.testNotificationSending');
    if ((r && r.result === 'unavailable') || notices.supported === false) return t('settings.general.notificationsUnavailable');
    if (r && r.result === 'sent') return t('settings.general.testNotificationSent');
    if (r && r.result === 'failed') return r.error ? t('settings.general.testNotificationFailedReason', { reason: r.error }) : t('settings.general.testNotificationFailed');
    return t('settings.general.testNotificationHelp');
  };
  const unsubscribe = window.mail.on(({ type, payload }) => {
    if (type === 'agent' && payload && payload.kind === 'phone') {
      if (pairWatch) pairWatch(payload);
      if ((top() === 'phone' || top() === 'main') && agentState) refreshPhone();
    }
    const view = top();
    if (type === 'updated' && (view === 'main' || view === 'account' || view === 'tabs')) setTimeout(render, 80);
    if (type === 'chat' && payload && payload.kind === 'state' && payload.state && (view === 'tabs' || view === 'main') && Boolean(payload.state.available) !== chatOn) setTimeout(render, 0);
    // Agent status changes only touch the status lines, never the fields you are typing in.
    if (type === 'agent' && payload && payload.kind === 'agents' && (view === 'agents' || view === 'main') && agentState) {
      agentState.status = payload.status || agentState.status;
      showAgentStatuses(view);
    }
    if (type === 'zoom') showZoom(payload);
    if (type === 'updates' && view === 'main') showUpdates(payload);
    if (type === 'account') account.onStatus(payload);
    if (type === 'categories') categoriesPage.onState(payload);
    if (type === 'booking') bookingPage.onState(payload);
    if (type === 'video') videoPage.onState(payload);
    if (type === 'categories-progress') categoriesPage.onActivity(payload);
    if (type === 'meeting' && payload && payload.kind === 'state') meetingPage.onState(payload.state);
  });
  const narrow = window.matchMedia('(max-width: 819.98px)');
  const onNarrow = () => page.querySelector('.settings-tabs')?.setAttribute('aria-orientation', narrow.matches ? 'horizontal' : 'vertical');
  narrow.addEventListener('change', onNarrow);
  const close = () => {
    unsubscribe();
    page.remove();
    narrow.removeEventListener('change', onNarrow);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('focus', showMailto);
    window.removeEventListener('focus', showLogin);
    document.dispatchEvent(new Event('rukoo:settings-closed'));
  };
  const showChat = async () => {
    for (let i = 0; i < 50; i++) {
      const tab = document.querySelector('.titlebar-modes [data-mode="chat"]');
      if (tab) return void (tab.getAttribute('aria-selected') !== 'true' && tab.click());
      await sleep(100);
    }
  };
  const back = () => { if (stack.length > 1) { stack.pop(); render(); } else close(); };
  const go = (name, p = {}) => { stack.push(name); params = p; render(); };
  const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.scrim')) { e.stopPropagation(); back(); } };
  document.addEventListener('keydown', onKey, true);
  const row = (o) => settingsRow(o, IMMEDIATE);
  const defaultBadge = () => `<span class="default-badge">${esc(t('settings.account.defaultBadge'))}</span>`;
  const accountAvatar = (a) => `<div class="avatar small" style="--accent:${esc(a.color)}">${esc((a.name || a.email).trim()[0] || '?').toUpperCase()}</div>`;
  const rerender = () => render();
  const current = () => top();
  const categoriesPage = categoryPages({ row, go, rerender, current });
  const account = accountPages({ row, go, back, close: () => close(), showChat: () => showChat(), rerender, current, promptDialog, jevOn: () => categoriesPage.jevOn() });
  const calendarPage = calendarSettingsPages({ row, go, rerender, current });
  const bookingPage = bookingPages({ row, go, back, rerender, current, promptDialog });
  const meetingPage = meetingSettingsPages({ row, rerender, current });
  const videoPage = videoPages({ row, go, rerender, current, promptDialog });
  const scrollKept = { key: null, top: 0 };
  const scrollKey = (view) => {
    if (!(view === 'main' || view === 'account' || view === 'signatures' || CALENDAR_VIEWS.includes(view) || BOOKING_VIEWS.includes(view))) return null;
    if (view === 'main') return `main:${section}`;
    return BOOKING_VIEWS.includes(view) ? bookingPage.screen() : `${view}:${params.id || ''}`;
  };
  function keepScroll(view) {
    const scroller = page.querySelector('.page-scroll');
    const key = scroller ? scrollKey(view) : null;
    if (key && key === scrollKept.key && scrollKept.top > 0) {
      const kept = scrollKept.top;
      scroller.scrollTop = kept;
      if (scroller.scrollTop < kept) requestAnimationFrame(() => scroller.isConnected && (scroller.scrollTop = kept));
    } else scrollKept.top = 0;
    scrollKept.key = key;
    const currentKey = () => (view === 'main' ? scrollKey('main') : key);
    if (key) scroller.addEventListener('scroll', () => scrollKept.key === currentKey() && (scrollKept.top = scroller.scrollTop), { passive: true });
  }
  function showSection(id, { focus = false } = {}) {
    if (!SECTIONS.some((x) => x.id === id) || !page.querySelector(`[data-pane="${id}"]`)) return;
    section = id;
    page.querySelectorAll('.settings-tab').forEach((tab) => {
      const on = tab.dataset.section === id;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    });
    page.querySelectorAll('.settings-pane').forEach((pane) => (pane.hidden = pane.dataset.pane !== id));
    const scroller = page.querySelector('.page-scroll');
    if (scroller) scroller.scrollTop = 0;
    scrollKept.key = scrollKey('main');
    scrollKept.top = 0;
    if (focus) page.querySelector(`[data-section="${id}"]`)?.focus();
  }
  page.addEventListener('keydown', (e) => {
    const tab = e.target.closest && e.target.closest('.settings-tab');
    if (!tab) return;
    const ids = SECTIONS.map((x) => x.id);
    const i = ids.indexOf(tab.dataset.section);
    const step = (narrow.matches ? { ArrowRight: 1, ArrowLeft: -1 } : { ArrowDown: 1, ArrowUp: -1 })[e.key];
    const next = step ? ids[(i + step + ids.length) % ids.length] : e.key === 'Home' ? ids[0] : e.key === 'End' ? ids[ids.length - 1] : null;
    if (!next) return;
    e.preventDefault();
    showSection(next, { focus: true });
  });
  const generalSignatureFields = (s) => {
    const html = signatureHtml(s.signature, s.signatureHtml);
    return { value: html ? '' : esc(t('common.values.none')), preview: html && signaturePreview(html) };
  };
  const accountSignatureFields = (a, s, own = '') => {
    if (usesGeneralSignature(a)) {
      const html = signatureHtml(s.signature, s.signatureHtml);
      return { value: esc(html ? t('settings.signature.usesGeneral') : t('settings.signature.generalValue', { signature: t('common.values.noneLower') })), preview: html && signaturePreview(html) };
    }
    const html = accountSignatureHtml(a, s);
    return { value: html ? own : esc(t('common.values.none')), preview: html && signaturePreview(html) };
  };
  const accountSignatureRow = (a, s, title = esc(t('settings.general.signature'))) => row({ title, ...accountSignatureFields(a, s), action: `acc-signature:${encodeURIComponent(a.id)}` });
  const zoomRow = (level) => `
    <div class="row static" data-zoom> <div class="text"><div class="title">${esc(t('settings.general.zoom'))}</div>
        <div class="desc">${esc(t(window.mail.platform === 'darwin' ? 'settings.general.macZoomHelp' : 'settings.general.zoomHelp'))}</div></div>
      <span class="value" data-zoom-value>${esc(t('settings.general.zoomValue', { percent: level }))}</span>
      <button class="btn sm secondary" data-a="zoom-reset" ${level === 100 ? 'disabled' : ''}>${esc(t('settings.general.zoomReset'))}</button> </div>`;
  const showZoom = (level) => {
    const value = page.querySelector('[data-zoom-value]');
    if (!value || typeof level !== 'number') return;
    value.textContent = t('settings.general.zoomValue', { percent: level });
    page.querySelector('[data-a="zoom-reset"]').disabled = level === 100;
  };
  let mailtoState = null;
  const mailtoKey = (kind) => {
    const platform = mailtoState?.platform || (mailtoState?.linux ? 'linux' : window.mail.platform);
    return `settings.general.${platform === 'darwin' ? 'mailtoMac' : platform === 'linux' ? 'mailtoLinux' : 'mailto'}${kind}`;
  };
  const mailtoValue = () => {
    if (!mailtoState) return '';
    if (!mailtoState.available) return t(mailtoKey('Unavailable'));
    if (mailtoState.rukoo) return t('settings.general.mailtoRukoo');
    return mailtoState.app ? t('settings.general.mailtoHandler', { app: mailtoState.app }) : t('settings.general.mailtoNone');
  };
  const mailtoDisabled = () => !mailtoState || !mailtoState.available || mailtoState.rukoo;
  const mailtoRow = () => `
    <div class="row static" data-mailto> <div class="text"><div class="title">${esc(t('settings.general.mailto'))}</div> <div class="desc" data-mailto-help>${esc(t(mailtoKey('Help')))}</div>
        <div class="value" data-mailto-value>${esc(mailtoValue())}</div></div>
      <button class="btn sm secondary" data-a="mailto-use" ${mailtoDisabled() ? 'disabled' : ''}>${esc(t('settings.general.mailtoUse'))}</button> </div>`;
  const showMailto = async () => {
    const next = await api('mailtoStatus').catch(() => null);
    if (!next) return;
    mailtoState = next;
    const value = page.querySelector('[data-mailto-value]');
    if (!value) return;
    value.textContent = mailtoValue();
    page.querySelector('[data-mailto-help]').textContent = t(mailtoKey('Help'));
    page.querySelector('[data-a="mailto-use"]').disabled = mailtoDisabled();
  };
  window.addEventListener('focus', showMailto);
  let loginState = null;
  const loadLogin = () => api('openAtLoginState').then((next) => (loginState = next)).catch(() => null);
  const loginPlatform = () => (loginState && loginState.platform) || window.mail.platform; // The wording follows the system main plays (loginState.platform), which a test can set.
  const loginKey = (kind) => `settings.general.openAtLogin${loginPlatform() === 'darwin' ? 'Mac' : ''}${kind}`;
  const loginRow = () => {
    const title = esc(t(loginKey('')));
    const help = esc(t(loginKey('Help')));
    if (loginState && !loginState.available) {
      const linux = loginPlatform() === 'linux';
      return `<div class="row static" data-login> <div class="text"><div class="title">${title}</div>${linux ? '' : `<div class="desc">${help}</div>`}
        <div class="value">${esc(t(linux ? 'settings.general.openAtLoginLinux' : loginKey('Unavailable')))}</div></div> </div>`;
    }
    const waiting = Boolean(loginState && loginState.approval);
    return row({ title, desc: waiting ? esc(t('settings.general.openAtLoginMacApproval')) : help, action: 'open-at-login', toggle: Boolean(loginState && (loginState.on || waiting)) });
  };
  const showLogin = async (opts) => {
    if (!(await loadLogin())) return;
    const old = page.querySelector('[data-a="open-at-login"], [data-login]');
    if (!old) return;
    const focused = (opts && opts.focus === true) || old === document.activeElement;
    old.outerHTML = loginRow();
    if (focused) page.querySelector('[data-a="open-at-login"]')?.focus({ preventScroll: true });
  };
  window.addEventListener('focus', showLogin);
  let agentState = null;
  let keyEditing = {};
  const loadAgents = () => api('agentConfig').then((config) => ({ config, status: (agentState && agentState.status) || null })).catch(() => null);
  const connectedIds = () => allAgentIds(agentState.config).filter((id) => agentConf(agentState.config, id).enabled !== false);
  const connectedDesc = () => {
    const names = connectedIds().map((id) => agentName(agentState.config, id));
    return names.length ? new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(names) : t('settings.agents.connectedOff');
  };
  const connectedValue = () => (agentState.status ? t('settings.agents.connectedReady', { count: connectedIds().filter((id) => agentStateOf(agentState.status, id) === 'ready').length }) : '');
  const showAgentStatuses = (view) => {
    if (!agentState) return;
    if (view === 'agents') allAgentIds(agentState.config).forEach((id) => showAgentStatus(id));
    if (view !== 'main') return;
    showDefaultAgent();
    const connected = page.querySelector('[data-a="agents"]');
    if (!connected) return;
    connected.querySelector('.desc').textContent = connectedDesc();
    const value = connectedValue();
    let el = connected.querySelector('.value');
    if (value && !el) { el = document.createElement('span'); el.className = 'value'; connected.querySelector('.text').after(el); }
    if (el) el.textContent = value;
  };
  const refreshAgentStatus = (view) =>
    api('agentStatus') .then((status) => { if (!agentState || top() !== view) return; agentState.status = status; showAgentStatuses(view); }) .catch(() => {});
  const nameSpan = (id) => `<span data-agent-name="${id}">${esc(agentName(agentState.config, id))}</span>`;
  const statusRow = (id) => {
    const key = id === 'clark' || id === 'openclaw' || isCustom(id) ? 'settings.agents.testConnection' : 'settings.agents.test';
    return `
    <div class="row static agent-status" data-agent-status="${id}"> <span class="agent-dot" aria-hidden="true"></span>
      <div class="text"><div class="title"></div><div class="desc agent-detail"></div></div> <button class="btn sm secondary" data-a="agent-test:${id}" data-i18n="${key}">${esc(t(key))}</button>
    </div>`;
  };
  function showAgentStatus(id, override) {
    const el = page.querySelector(`[data-agent-status="${id}"]`);
    if (!el || !agentState) return;
    const s = override || (agentState.status && agentState.status[id]) || {};
    const testing = Boolean(override && override.testing);
    const state = testing ? 'testing' : agentStateOf(agentState.status, id);
    el.querySelector('.agent-dot').dataset.state = testing ? 'starting' : agentDot(state);
    el.querySelector('.title').textContent = testing ? t('settings.agents.testing') : t(`agent.status.${state}`);
    el.querySelector('.agent-detail').textContent = testing ? '' : String(s.detail || '');
    el.querySelector('button').disabled = testing;
    if (id === agentState.config.defaultAgent) showDefaultAgent();
  }
  const defaultAgentText = () => {
    const c = agentState.config;
    const state = agentStateOf(agentState.status, c.defaultAgent);
    return state === 'starting' ? agentName(c, c.defaultAgent) : t('settings.agents.defaultValue', { name: agentName(c, c.defaultAgent), status: t(`agent.status.${state}`) });
  };
  function showDefaultAgent() { const el = page.querySelector('[data-agent-default]'); if (el && agentState) el.textContent = defaultAgentText(); }
  function revealAgent(id, shown) {
    const status = page.querySelector(`[data-agent-status="${CSS.escape(id)}"]`);
    const card = status && status.closest('.agent-card');
    if (!card) return;
    const title = card.previousElementSibling;
    (title && title.classList.contains('settings-group-title') ? title : card).scrollIntoView({ block: 'start' });
    const known = agentStateOf(agentState.status, id);
    const state = known === 'starting' && shown ? shown : known;
    const field = (name) => card.querySelector(`[data-agent-field="${CSS.escape(`${id}.${name}`)}"]`);
    const action = (name) => card.querySelector(`[data-a="${CSS.escape(`${name}:${id}`)}"]`);
    const controls = { url: field('url'), key: card.querySelector(`[data-agent-key="${CSS.escape(id)}"]`), exe: field('exe'), replace: action('agent-key-replace'), enabled: action('agent-enabled') };
    const fields = { replace: Boolean(controls.replace) };
    for (const k of ['url', 'key', 'exe']) if (controls[k]) fields[k] = { empty: !controls[k].value };
    controls[setupTarget({ state, enabled: agentConf(agentState.config, id).enabled !== false, fields })]?.focus({ preventScroll: true });
  }
  const agentField = (id, key, label, value, placeholder) =>
    `<label>${esc(label)}<input type="text" data-agent-field="${id}.${key}" value="${esc(value || '')}" placeholder="${esc(placeholder || '')}" spellcheck="false" autocomplete="off"/></label>`;
  const exeHint = (id, exe) => {
    const detail = String((agentState.status && agentState.status[id] && agentState.status[id].detail) || '');
    return agentState.config[id].detectedExe || (/[\\/].+\.exe$/i.test(detail) ? detail : '') || t('settings.agents.exeHint', { exe });
  };
  const KEY_TEXT = {
    clark: { label: 'settings.agents.key', placeholder: 'settings.agents.keyPlaceholder', saved: 'settings.agents.keySaved', save: 'settings.agents.keySave', show: 'settings.agents.keyShow', hide: 'settings.agents.keyHide', stored: 'settings.agents.keyStored' },
    openclaw: { label: 'settings.agents.token', placeholder: 'settings.agents.tokenPlaceholder', saved: 'settings.agents.tokenSaved', save: 'settings.agents.tokenSave', show: 'settings.agents.tokenShow', hide: 'settings.agents.tokenHide', stored: 'settings.agents.tokenStored' }
  };
  const keyText = (id) => KEY_TEXT[isCustom(id) ? 'clark' : id];
  const keyHtml = (id) => {
    const k = keyText(id);
    const saved = agentConf(agentState.config, id).hasKey;
    if (saved && !keyEditing[id]) {
      return `<div class="agent-key"><span class="agent-key-label">${esc(t(k.label))}</span> <span class="agent-key-saved">${icons.check}<span>${esc(t(k.saved))}</span></span>
        <button class="link-btn" data-a="agent-key-replace:${id}">${esc(t('settings.agents.keyReplace'))}</button></div>`;
    }
    return `<label>${esc(t(k.label))}<span class="pw"><input type="password" data-agent-key="${id}" autocomplete="off" spellcheck="false" placeholder="${esc(t(k.placeholder))}"/><button class="icon-btn sm" data-a="agent-key-reveal:${id}" title="${esc(t(k.show))}">${icons.eye}</button></span></label>
      <div class="agent-key-actions"><button class="btn sm" data-a="agent-key-save:${id}">${esc(t(k.save))}</button>${saved ? `<button class="link-btn" data-a="agent-key-cancel:${id}">${esc(t('common.actions.cancel'))}</button>` : ''}</div>`;
  };
  const showKey = (id) => (page.querySelector(`[data-agent-key-box="${id}"]`).innerHTML = keyHtml(id));
  const NOTE_KEYS = {
    mcpFailed: 'settings.agents.note.mcpFailed', localPortInUse: 'settings.agents.note.localPortInUse', listenFailed: 'settings.agents.note.listenFailed',
    listenFailedHost: 'settings.agents.note.listenFailedHost', remotePortInUse: 'settings.agents.note.remotePortInUse'
  };
  const remoteNote = (mcp) => { const key = mcp.note && NOTE_KEYS[mcp.note.code]; return key ? t(key, mcp.note) : ''; };
  const withNote = (url, note) => (note ? `${url}<span class="agent-note">${esc(note)}</span>` : url);
  const listenerLine = (path) => {
    const { mcp = {} } = agentState.config;
    if (!mcp.address) return esc(t('settings.agents.noAddress'));
    if (!mcp.remotePort) return esc(t('settings.agents.notListening', { address: mcp.address }));
    return esc(`http://${mcp.address}:${mcp.remotePort}${path}`);
  };
  const remoteDesc = () => {
    const { mcp = {}, clark = {} } = agentState.config;
    const url = mcp.address ? esc(`http://${mcp.address}:${mcp.remotePort || mcp.port || mcp.localPort}/mcp`) : esc(t('settings.agents.noAddress'));
    return withNote(url, mcp.remote && !clark.hasKey ? t('settings.agents.remoteNeedsKey', { name: agentName(agentState.config, 'clark') }) : remoteNote(mcp));
  };
  const openclawRemoteDesc = () => {
    const { mcp = {}, openclaw = {} } = agentState.config;
    if (!openclaw.remote) return esc(t('settings.agents.openclawRemoteHelp'));
    return withNote(listenerLine('/mcp'), !openclaw.hasKey ? t('settings.agents.openclawRemoteNeedsToken') : remoteNote(mcp));
  };
  const customRemoteDesc = (id) => {
    const { mcp = {} } = agentState.config;
    const x = customOf(agentState.config, id) || {};
    return x.remote ? withNote(listenerLine('/mcp'), remoteNote(mcp)) : esc(t('settings.agents.customRemoteHelp', { name: x.name || '' }));
  };
  const openclawCopyDesc = () => t(agentState.config.openclaw.remote ? 'settings.agents.copyOpenClawRemoteHelp' : 'settings.agents.copyOpenClawHelp');
  const showAddresses = () => {
    page.querySelectorAll('[data-custom-address]').forEach((el) => (el.innerHTML = customRemoteDesc(el.dataset.customAddress)));
    const fill = (sel, html) => { const el = page.querySelector(sel); if (el) el.innerHTML = html(); };
    fill('[data-agent-address]', remoteDesc);
    fill('[data-openclaw-address]', openclawRemoteDesc);
    const copy = page.querySelector('[data-a="agent-copy-openclaw"] .desc');
    if (copy) copy.textContent = openclawCopyDesc();
    fill('[data-phone-address]', phoneDesc);
  };
  const phoneDesc = () => {
    const { mcp = {}, phone = {} } = agentState.config;
    return phone.enabled ? withNote(listenerLine(''), remoteNote(mcp)) : esc(t('settings.phone.hostHelp'));
  };
  const phoneSeen = (p) => [p.lastSeenAt ? t('settings.phone.lastSeen', { date: numericDate(p.lastSeenAt), time: hhmm(p.lastSeenAt) }) : t('settings.phone.neverSeen'), p.exportOpen ? t('settings.phone.exportPending') : ''].filter(Boolean).join(' · ');
  const phoneConf = () => agentState.config.phone || { enabled: false, pairings: [] };
  const addLead = `<span class="add-ic">${icons.plus}</span>`;
  const phoneRows = () => {
    const phone = phoneConf();
    return `${row({ title: esc(t('settings.phone.host')), desc: `<span data-phone-address>${phoneDesc()}</span>`, action: 'agent-phone', toggle: Boolean(phone.enabled) })}
      ${(phone.pairings || []).map((p) => row({ title: esc(p.name), desc: esc(phoneSeen(p)), action: `agent-phone-manage:${esc(p.id)}`, lead: `<span class="phone-ic">${icons.phone}</span>`, cls: 'indent' })).join('')}
      ${row({ title: esc(t('settings.phone.pair')), desc: esc(t('settings.phone.pairHelp')), action: 'agent-phone-pair', lead: addLead, cls: 'indent' })}`;
  };
  const phoneValue = () => {
    const phone = phoneConf();
    const count = (phone.pairings || []).length;
    return !phone.enabled ? t('common.values.off') : count ? t('settings.phone.rowPaired', { count }) : t('common.values.on');
  };
  async function refreshPhone() {
    try { agentState.config = await api('agentConfig'); } catch (_) { return; }
    const card = page.querySelector('[data-phone-card]');
    if (card) card.innerHTML = phoneRows();
    const value = page.querySelector('[data-a="phone"] .value');
    if (value) value.textContent = phoneValue();
    showAddresses();
  }
  function pairDialog(shown) {
    let timer = null;
    return dialog({
      title: t('settings.phone.pairTitle'),
      buttons: [cancelButton()],
      render(body, done) {
        body.innerHTML = `<p>${esc(t('settings.phone.pairSteps'))}</p> <dl class="phone-pair"> <dt>${esc(t('settings.phone.address'))}</dt><dd class="phone-pair-address">${esc(shown.url)}</dd>
            <dt>${esc(t('settings.phone.code'))}</dt><dd class="phone-pair-code" data-phone-code>${esc(shown.code)}</dd> </dl> <p class="phone-pair-time" data-phone-time aria-live="polite"></p>
          ${shown.allowExport ? `<p class="phone-pair-note">${esc(t('settings.phone.pairExportNote'))}</p>` : ''}`;
        const time = body.querySelector('[data-phone-time]');
        const end = (text) => {
          clearInterval(timer);
          body.querySelector('[data-phone-code]').classList.add('gone');
          time.textContent = text;
          time.classList.add('ended');
          const button = body.parentElement.querySelector('.buttons button');
          if (button) button.textContent = t('common.actions.close');
        };
        const tick = () => {
          const left = shown.expiresAt - Date.now();
          if (left <= 0) return end(t('settings.phone.pairExpired'));
          time.textContent = t('settings.phone.pairExpires', { count: Math.ceil(left / 60000) });
        };
        timer = setInterval(tick, 1000);
        tick();
        pairWatch = (p) => {
          if (p.event === 'paired') done({ name: (p.pairing && p.pairing.name) || '' });
          else if (p.event === 'burned') end(t('settings.phone.pairBurned')); else if (p.event === 'expired') end(t('settings.phone.pairExpired'));
        };
      }
    }).finally(() => { clearInterval(timer); pairWatch = null; });
  }
  async function pairPhone() {
    const options = [{ value: 'export', label: t('settings.phone.pairWithExport'), hint: t('settings.phone.pairWithExportHint') }, { value: 'only', label: t('settings.phone.pairOnly'), hint: t('settings.phone.pairOnlyHint') }];
    const choice = await choiceDialog(t('settings.phone.pair'), options, null, { stacked: true });
    if (!choice) return;
    let shown;
    try {
      shown = await api('agentPhonePair', { allowExport: choice === 'export' });
    } catch (err) { await refreshPhone(); return toast(err.message === 'not-configured' ? t('settings.phone.noListener') : err.message, 6000); }
    await refreshPhone();
    const paired = await pairDialog(shown);
    if (paired) toast(t('settings.phone.paired', { name: paired.name }), 4000); else api('agentPhonePairCancel').catch(() => {});
    refreshPhone();
  }
  async function managePhone(id) {
    const p = ((agentState.config.phone && agentState.config.phone.pairings) || []).find((x) => x.id === id);
    if (!p) return;
    const choice = await choiceDialog(p.name, [{ value: 'export', label: t('settings.phone.exportAgain'), hint: t('settings.phone.pairWithExportHint') }, { value: 'remove', label: t('settings.phone.remove') }], null, { stacked: true });
    if (choice === 'export') {
      try { await api('agentPhoneAllowExport', id); toast(t('settings.phone.exportOpen'), 5000); } catch (err) { toast(err.message, 5000); }
      return refreshPhone();
    }
    if (choice !== 'remove') return;
    if (!(await confirmDialog(t('settings.phone.remove'), t('settings.phone.removeConfirm', { name: p.name }), t('settings.phone.removeOk'), true))) return;
    try { await api('agentPhoneUnpair', id); toast(t('settings.phone.removed', { name: p.name }), 4000); } catch (err) { toast(err.message, 5000); }
    return refreshPhone();
  }
  function agentsHtml() {
    const c = agentState.config;
    const accessRow = (id) => row({ title: t('settings.agents.access'), value: esc(labelOf(ACCESS, c[id].access)), action: `agent-access:${id}` });
    const head = (id) => `<div class="settings-group-title agent-group">${nameSpan(id)}${productOf(c, id) !== agentName(c, id) ? `<span class="agent-product">${esc(productOf(c, id))}</span>` : ''}</div>`;
    const keyBox = (id) => `<div class="agent-key-box" data-agent-key-box="${id}">${keyHtml(id)}</div>`;
    const model = (id, value, hint) => agentField(id, 'model', t('settings.agents.model'), value, hint);
    const card = (id, name, on, fields, rows, attrs = '') => `${head(id)} <div class="card agent-card"${attrs}> ${statusRow(id)}
        ${row({ title: t('settings.agents.enabled', { name }), action: `agent-enabled:${id}`, toggle: on })} <div class="form agent-form"> ${fields.join('\n          ')} </div>
        ${rows.join('\n        ')} </div>`;
    const customCard = (x) => {
      const id = x.id;
      const placeholder = x.preset === 'booper' ? 'http://100.64.0.1:8662' : x.protocol === 'openai' ? 'http://127.0.0.1:8000' : 'http://100.64.0.1:8642';
      const fields = [agentField(id, 'name', t('settings.agents.name'), x.name, t(`settings.agents.preset.${x.preset}`)), agentField(id, 'url', t('settings.agents.url'), x.url, placeholder), keyBox(id), model(id, x.model, t('settings.agents.optional'))];
      return card(id, nameSpan(id), x.enabled !== false, fields, [
        x.protocol === 'openai' ? row({ title: t('settings.agents.customHistory'), desc: esc(t('settings.agents.customHistoryHelp')), action: `agent-custom-history:${id}`, toggle: x.history !== false }) : '',
        row({ title: t('settings.agents.customRemote', { name: nameSpan(id) }), desc: `<span data-custom-address="${id}">${customRemoteDesc(id)}</span>`, action: `agent-custom-remote:${id}`, toggle: Boolean(x.remote) }),
        row({ title: t('settings.agents.customCopy', { name: nameSpan(id) }), desc: esc(t(x.preset === 'booper' ? 'settings.agents.copyBooperHelp' : 'settings.agents.copyCustomHelp', { name: x.name })), action: `agent-copy-custom:${id}` }),
        row({ title: t('settings.agents.customRemove', { name: nameSpan(id) }), action: `agent-custom-remove:${id}`, cls: 'danger' })
      ], ` data-custom-card="${id}"`);
    };
    return `
      <p class="settings-intro" data-i18n="settings.agents.help">${esc(t('settings.agents.help'))}</p> ${card('clark', nameSpan('clark'), c.clark.enabled !== false, [
        agentField('clark', 'name', t('settings.agents.name'), c.clark.name, 'Hermes'), agentField('clark', 'url', t('settings.agents.url'), c.clark.url, 'http://100.64.0.1:8642'), keyBox('clark'), model('clark', c.clark.model, t('settings.agents.optional'))
      ], [
        row({ title: t('settings.agents.remote', { name: nameSpan('clark') }), desc: `<span data-agent-address>${remoteDesc()}</span>`, action: 'agent-remote', toggle: Boolean(c.mcp && c.mcp.remote) }),
        row({ title: t('settings.agents.copySetup'), desc: t('settings.agents.copySetupHelp', { name: nameSpan('clark') }), action: 'agent-copy-setup' })
      ])} ${card('claude', 'Claude', c.claude.enabled !== false, [
        agentField('claude', 'exe', t('settings.agents.exe'), c.claude.exe, exeHint('claude', 'claude.exe')),
        agentField('claude', 'configDir', t('settings.agents.configDir'), c.claude.configDir, t('settings.agents.configDirHint')),
        model('claude', c.claude.model, t('settings.agents.modelHint', { example: 'opus' }))
      ], [accessRow('claude')])}
      ${card('codex', 'Codex', c.codex.enabled !== false, [agentField('codex', 'exe', t('settings.agents.exe'), c.codex.exe, exeHint('codex', 'codex.exe')), model('codex', c.codex.model, t('settings.agents.optional'))], [accessRow('codex')])}
      ${card('openclaw', 'OpenClaw', c.openclaw.enabled !== false, [
        agentField('openclaw', 'url', t('settings.agents.gatewayUrl'), c.openclaw.url, 'http://127.0.0.1:18789'), keyBox('openclaw'),
        agentField('openclaw', 'agent', t('settings.agents.openclawAgent'), c.openclaw.agent, t('settings.agents.openclawAgentHint')),
        model('openclaw', c.openclaw.model, t('settings.agents.modelHint', { example: 'openai/gpt-5.4' }))
      ], [
        row({ title: t('settings.agents.openclawRemote'), desc: `<span data-openclaw-address>${openclawRemoteDesc()}</span>`, action: 'agent-openclaw-remote', toggle: Boolean(c.openclaw.remote) }),
        row({ title: t('settings.agents.copyOpenClaw'), desc: esc(openclawCopyDesc()), action: 'agent-copy-openclaw' })
      ])} ${(c.custom || []).map(customCard).join('')} <div class="card agent-card">
        ${row({ title: esc(t('settings.agents.customAdd')), desc: esc(t('settings.agents.customAddHelp')), action: 'agent-custom-add', lead: addLead })} </div>`;
  }
  function agentsSectionHtml() {
    if (!agentState) return `<div class="card">${row({ title: esc(t('settings.agents.connected')), desc: esc(t('settings.agents.unavailable')), action: 'agents' })}</div>`;
    const c = agentState.config;
    const connected = connectedValue();
    return `
      <div class="settings-group-title">${esc(t('settings.groups.chats'))}</div> <div class="card">
        ${row({ title: t('settings.agents.default'), desc: t('settings.agents.defaultHelp'), value: `<span data-agent-default>${esc(defaultAgentText())}</span>`, action: 'agent-default' })}
        ${row({ title: t('settings.agents.permission'), desc: t('settings.agents.permissionHelp'), value: `<span data-agent-permission>${esc(labelOf(PERMISSION, c.permission))}</span>`, action: 'agent-permission' })}
        ${row({ title: t('settings.agents.shortcuts'), desc: t('settings.agents.shortcutsHelp'), action: 'agent-shortcuts' })} </div>
      <div class="settings-group-title">${esc(t('settings.groups.connections'))}</div> <div class="card">
        ${row({ title: esc(t('settings.agents.connected')), desc: esc(connectedDesc()), value: connected ? esc(connected) : '', action: 'agents' })}
        ${row({ title: esc(t('settings.phone.rowTitle')), desc: esc(t('settings.phone.rowHelp')), value: esc(phoneValue()), action: 'phone' })} </div>`;
  }
  const shortcuts = () => shortcutList(agentState && agentState.config.shortcuts);
  const shortcutRow = (s, i, list) => {
    const desc = [`/${esc(s.key)}`, esc(shortcutWhen(s)), !s.custom && (s.edited.label || s.edited.prompt) ? esc(t('settings.shortcuts.edited')) : ''].filter(Boolean).join(' · ');
    const labelled = (key) => `aria-label="${esc(t(key, { name: s.label }))}" title="${esc(t(key, { name: s.label }))}"`;
    return `<div class="row static shortcut-row ${s.hidden ? 'is-hidden' : ''}" data-shortcut="${esc(s.key)}">
      <button class="shortcut-main" data-a="sc-edit:${esc(s.key)}" title="${esc(t('settings.shortcuts.editTitle'))}"> <span class="shortcut-lead">${panelIcon(s.icon, 16).outerHTML}</span>
        <div class="text"><div class="title">${esc(s.label)}</div><div class="desc">${desc}</div></div> </button>
      <button class="icon-btn sm" data-a="sc-up:${esc(s.key)}" ${labelled('settings.shortcuts.moveUp')} ${i === 0 ? 'disabled' : ''}>${icons.up}</button>
      <button class="icon-btn sm" data-a="sc-down:${esc(s.key)}" ${labelled('settings.shortcuts.moveDown')} ${i === list.length - 1 ? 'disabled' : ''}>${icons.down}</button>
      <button class="shortcut-switch" data-a="sc-show:${esc(s.key)}" role="switch" aria-checked="${!s.hidden}" ${labelled('settings.shortcuts.show')}><span class="switch ${s.hidden ? '' : 'on'}"></span></button>
    </div>`;
  };
  const shortcutRows = () => {
    const list = shortcuts();
    return `${list.map((s, i) => shortcutRow(s, i, list)).join('')}
      ${row({ title: t('settings.shortcuts.add'), action: 'sc-add', lead: addLead, cls: 'indent' })}`;
  };
  const shortcutsHtml = () => `
      <p class="settings-intro">${esc(t('settings.shortcuts.help'))}</p> <div class="card shortcut-card" data-shortcuts>${shortcutRows()}</div> <div class="settings-group-title"></div>
      <div class="card">${row({ title: t('settings.shortcuts.reset'), desc: t('settings.shortcuts.resetHelp'), action: 'sc-reset' })}</div>`;
  const redrawShortcuts = () => { const card = page.querySelector('[data-shortcuts]'); if (card) card.innerHTML = shortcutRows(); return card; };
  async function saveShortcuts(list, focus) {
    if (!(await updateAgents({ shortcuts: storedShortcuts(list) }))) return false;
    const card = redrawShortcuts();
    if (!card) return true;
    if (focus) {
      let el = card.querySelector(`[data-a="${focus}"]`);
      if (el && el.disabled) el = card.querySelector(`[data-a="${focus.replace(/^sc-(up|down)/, (m, d) => `sc-${d === 'up' ? 'down' : 'up'}`)}"]`);
      el?.focus();
    }
    return true;
  }
  async function shortcutAction(action) {
    const [name, key] = action.split(':');
    const list = shortcuts();
    const i = list.findIndex((s) => s.key === key);
    const s = list[i];
    switch (name) {
      case 'sc-up':
      case 'sc-down': {
        const j = name === 'sc-up' ? i - 1 : i + 1;
        if (!s || j < 0 || j >= list.length) return;
        [list[i], list[j]] = [list[j], list[i]];
        return saveShortcuts(list, action);
      }
      case 'sc-show': if (!s) return; s.hidden = !s.hidden; return saveShortcuts(list, action);
      case 'sc-edit': {
        if (!s) return;
        const v = await shortcutDialog(s, list);
        if (!v) return;
        if (v === 'delete') list.splice(i, 1);
        else if (v === 'restore') s.edited = { label: '', prompt: '' };
        else if (s.custom) list[i] = { ...s, ...v, needsEmail: v.when === 'email', description: v.label };
        else s.edited = { label: v.label === s.defaultLabel ? '' : v.label, prompt: v.prompt === s.defaultPrompt ? '' : v.prompt };
        if (await saveShortcuts(list, v === 'delete' ? 'sc-add' : `sc-edit:${list[i] ? list[i].key : ''}`)) toast(t('settings.agents.saved'), 1400);
        return;
      }
      case 'sc-add': {
        if (list.length >= SHORTCUTS_MAX) return toast(t('settings.shortcuts.tooMany', { count: SHORTCUTS_MAX }), 5000);
        const v = await shortcutDialog(null, list);
        if (!v || typeof v !== 'object') return;
        list.push({ ...v, custom: true, hidden: false, needsEmail: v.when === 'email', description: v.label, action: 'shortcut' });
        if (await saveShortcuts(list, `sc-edit:${v.key}`)) toast(t('settings.shortcuts.added', { name: v.label }), 2400);
        return;
      }
      case 'sc-reset':
        if (!(await confirmDialog(t('settings.shortcuts.resetTitle'), t('settings.shortcuts.resetConfirm'), t('settings.shortcuts.resetOk')))) return;
        if (await updateAgents({ shortcuts: null })) { redrawShortcuts(); toast(t('settings.shortcuts.resetDone'), 2400); }
    }
  }
  async function updateAgents(patch) {
    try {
      await api('agentUpdateConfig', patch);
      agentState.config = await api('agentConfig');
      return true;
    } catch (err) { toast(err.message, 5000); return false; }
  }
  async function toggleAgent(b, patch, on, addresses = true) {
    if (!(await updateAgents(patch))) return;
    b.querySelector('.switch').classList.toggle('on', on(agentState.config));
    b.setAttribute('aria-checked', String(on(agentState.config)));
    if (addresses) showAddresses();
  }
  async function copySetup(work, done) { try { toast(...done(await work())); } catch (err) { toast(err.message, 5000); } }
  async function testAgent(id) {
    showAgentStatus(id, { testing: true });
    let result;
    try { result = await api('agentTest', id); } catch (err) { result = { state: 'unknown', detail: err.message }; }
    agentState.status = { ...(agentState.status || {}), [id]: result };
    showAgentStatus(id);
  }
  async function agentAction(action, b) {
    if (!agentState) return;
    const [name, id] = action.split(':');
    const c = agentState.config;
    const noListener = () => !(c.mcp && c.mcp.address && c.mcp.remotePort);
    switch (name) {
      case 'agent-shortcuts': return go('shortcuts');
      case 'agent-default': {
        const v = await choiceDialog(t('settings.agents.default'), allAgentIds(c).map((x) => ({ value: x, label: agentName(c, x), hint: productOf(c, x) })), c.defaultAgent);
        if (v && (await updateAgents({ defaultAgent: v }))) showDefaultAgent();
        return;
      }
      case 'agent-permission': {
        const v = await choiceDialog(t('settings.agents.permission'), PERMISSION, c.permission, { stacked: true });
        const el = v && (await updateAgents({ permission: v })) && page.querySelector('[data-agent-permission]');
        if (el) el.textContent = labelOf(PERMISSION, agentState.config.permission);
        return;
      }
      case 'agent-enabled':
        return toggleAgent(b, agentPatch(id, { enabled: agentConf(c, id).enabled === false }), (config) => agentConf(config, id).enabled !== false, isCustom(id));
      case 'agent-custom-add': {
        const options = CUSTOM_PRESETS.map((x) => ({ value: x, label: t(`settings.agents.preset.${x}`), hint: t(`settings.agents.presetHint.${x}`) }));
        const preset = await choiceDialog(t('settings.agents.customAdd'), options, null, { stacked: true });
        if (!preset) return;
        try { await api('agentAddCustom', preset); } catch (err) { return toast(err.message, 5000); }
        return render();
      }
      case 'agent-custom-remove': {
        const x = customOf(c, id);
        if (!x) return;
        if (!(await confirmDialog(t('settings.agents.customRemove', { name: x.name }), t('settings.agents.customRemoveConfirm', { name: x.name }), t('settings.agents.customRemoveOk'), true))) return;
        try { await api('agentRemoveCustom', id); } catch (err) { return toast(err.message, 5000); }
        toast(t('settings.agents.customRemoved', { name: x.name }), 4000);
        return render();
      }
      case 'agent-custom-remote': return toggleAgent(b, agentPatch(id, { remote: !agentConf(c, id).remote }), (config) => Boolean(agentConf(config, id).remote));
      case 'agent-custom-history':
        return toggleAgent(b, agentPatch(id, { history: agentConf(c, id).history === false }), (config) => agentConf(config, id).history !== false, false);
      case 'agent-copy-custom': {
        const x = agentConf(c, id);
        if (x.remote && noListener()) return toast(t('settings.agents.openclawNoListener'), 6000);
        return copySetup(() => api('agentCopyCustomSetup', id), (copied) => [copied && copied.remote ? t('settings.agents.copiedCustomRemote', { name: x.name, url: copied.url }) : t('settings.agents.copiedCustom', { name: x.name }), 8000]);
      }
      case 'agent-access': {
        const v = await choiceDialog(t('settings.agents.access'), ACCESS, c[id].access);
        if (v && (await updateAgents({ [id]: { access: v } }))) b.querySelector('.value').textContent = labelOf(ACCESS, v);
        return;
      }
      case 'agent-remote': return toggleAgent(b, { mcp: { remote: !(c.mcp && c.mcp.remote) } }, (config) => Boolean(config.mcp.remote));
      case 'agent-phone': return toggleAgent(b, { phone: { enabled: !(c.phone && c.phone.enabled) } }, (config) => Boolean(config.phone.enabled));
      case 'agent-phone-pair': return pairPhone();
      case 'agent-phone-manage': return managePhone(id);
      case 'agent-openclaw-remote': return toggleAgent(b, { openclaw: { remote: !c.openclaw.remote } }, (config) => Boolean(config.openclaw.remote));
      case 'agent-test': return testAgent(id);
      case 'agent-copy-setup': return copySetup(() => api('agentCopyHermesSetup'), () => [t('settings.agents.copied', { name: agentName(c, 'clark') }), 6000]);
      case 'agent-copy-openclaw':
        if (!c.openclaw.hasKey) return toast(t('settings.agents.tokenFirst'), 5000);
        if (c.openclaw.remote && noListener()) return toast(t('settings.agents.openclawNoListener'), 6000);
        return copySetup(() => api('agentCopyOpenClawSetup'), (copied) => [copied && copied.remote ? t('settings.agents.copiedOpenClawRemote', { url: copied.url }) : t('settings.agents.copiedOpenClaw'), 8000]);
      case 'agent-key-replace':
      case 'agent-key-cancel': keyEditing[id] = name === 'agent-key-replace'; showKey(id); page.querySelector(`[data-agent-key="${id}"]`)?.focus(); return;
      case 'agent-key-reveal': {
        const input = page.querySelector(`[data-agent-key="${id}"]`);
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        b.innerHTML = show ? icons.eyeOff : icons.eye;
        b.title = t(show ? keyText(id).hide : keyText(id).show);
        return;
      }
      case 'agent-key-save': {
        const input = page.querySelector(`[data-agent-key="${id}"]`);
        const value = input.value.trim();
        if (!value) return input.focus();
        try { await api('agentSetSecret', id, value); agentState.config = await api('agentConfig'); } catch (err) { return toast(err.message, 5000); }
        keyEditing[id] = false;
        showKey(id);
        showAddresses();
        toast(t(keyText(id).stored));
        return testAgent(id);
      }
    }
  }
  async function saveAgentField(input) {
    if (!agentState) return;
    const [id, key] = input.dataset.agentField.split('.');
    const value = input.value.trim();
    if (String(agentConf(agentState.config, id)[key] || '') === value) return;
    const saved = await updateAgents(agentPatch(id, { [key]: value }));
    input.value = agentConf(agentState.config, id)[key] || '';
    if (!saved) return;
    toast(t('settings.agents.saved'), 1400);
    if (isCustom(id) && key === 'name') return render();
    if (id === 'clark' && key === 'name') {
      page.querySelectorAll(`[data-agent-name="${id}"]`).forEach((el) => (el.textContent = agentName(agentState.config, id)));
      showDefaultAgent();
    }
    if (key === 'url' || key === 'exe' || (id === 'openclaw' && key === 'agent')) testAgent(id);
  }
  page.addEventListener('change', (e) => { const input = e.target.closest && e.target.closest('[data-agent-field]'); if (input) saveAgentField(input); });
  page.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (e.target.matches && e.target.matches('[data-agent-field]')) e.target.blur();
    if (e.target.matches && e.target.matches('[data-agent-key]')) page.querySelector(`[data-a="agent-key-save:${e.target.dataset.agentKey}"]`)?.click();
  });
  async function render() {
    const state = await api('state');
    ctx.S.data = state;
    const s = state.settings;
    setLanguage(s.language);
    localize();
    const view = top();
    if (view !== 'main') section = sectionOf(view) || section;
    let title = t('settings.title');
    let body = '';
    let sections = null;
    const agentsView = view === 'main' || view === 'agents' || view === 'shortcuts' || view === 'phone';
    const [agents, updatesState] = await Promise.all([
      agentsView ? loadAgents() : agentState,
      view === 'main' ? api('updatesState').catch(() => updates) : updates,
      view === 'main' ? loadLogin() : null,
      view === 'main' || ACCOUNT_VIEWS.includes(view) ? account.prepare(view) : null,
      view === 'main' || view === 'rukoo-privacy' || CATEGORY_VIEWS.includes(view) ? categoriesPage.prepare() : null,
      view === 'main' || CALENDAR_VIEWS.includes(view) ? calendarPage.prepare(view, state) : null,
      view === 'main' || view === 'account' || view === 'signatures' || BOOKING_VIEWS.includes(view) ? bookingPage.prepare(view, state) : null,
      view === 'main' ? meetingPage.prepare() : null,
      view === 'main' || VIDEO_VIEWS.includes(view) ? videoPage.prepare(view) : null,
      view === 'main' ? api('notificationState').then((n) => (notices.supported = n.supported)).catch(() => null) : null,
      view === 'main' && !appVersion ? api('appInfo').then((info) => (appVersion = info.version)).catch(() => null) : null,
      view === 'main' || view === 'tabs' ? api('chatState').then((c) => (chatOn = Boolean(c && c.available))).catch(() => (chatOn = false)) : null
    ]);
    if (top() !== view) return;
    if (agentsView) agentState = agents;
    updates = updatesState;
    const syncedAt = (a) => t('settings.account.lastSync', { date: numericDate(a.lastSync), time: hhmm(a.lastSync) });
    const accountOf = () => state.accounts.find((x) => x.id === params.id);
    const group = (key, i18n = false) => `<div class="settings-group-title"${i18n ? ` data-i18n="${key}"` : ''}>${esc(t(key))}</div>`;
    const card = (rows) => `<div class="card">${rows}</div>`;
    const block = (key, rows) => sectionCard(t(key), rows);
    const addRow = (title, action) => row({ title, action, lead: addLead, cls: 'indent' });
    const accTitle = (address, isDefault) => `<span class="acc-title"><span class="acc-email">${esc(address)}</span>${isDefault ? defaultBadge() : ''}</span>`;
    if (view === 'main') {
      const accounts = state.accounts .map((a) => {
          const status = a.syncing ? t('mailbox.sync.syncing') : a.error ? `<span class="error">${esc(a.error)}</span>` : a.lastSync ? syncedAt(a) : t('mailbox.sync.never');
          const side = a.isDefault ? '' : `<button class="btn sm secondary" data-a="acc-make-default:${esc(a.id)}" aria-describedby="acc-email-${esc(a.id)}">${esc(t('settings.accounts.makeDefault'))}</button>`;
          return `<div class="row static indent acc-row"> <button class="acc-main" data-a="account:${esc(a.id)}"> ${accountAvatar(a)}
              <div class="text"><div class="title acc-title"><span class="acc-email" id="acc-email-${esc(a.id)}">${esc(a.email)}</span>${a.isDefault ? defaultBadge() : ''}</div>
              <div class="desc">${status}</div></div> </button>${side} </div>`;
        })
        .join('');
      const mac = window.mail.platform === 'darwin';
      const mailGroup = state.accounts.length || !(s.hiddenModes || []).includes('mail');
      const tabNames = new Intl.ListFormat(getLocale(), { style: 'short', type: 'unit' }).format(visibleModes(s.hiddenModes || [], chatOn, state.accounts.length > 0).map((m) => t(MODE_LABELS[m])));
      const updatesHelp = t(updates && updates.install ? 'settings.updates.helpDownloads' : 'settings.updates.helpNotify');
      const count = (key, list) => esc(t(key, { count: (list || []).length }));
      const toggle = (title, desc, key, on) => row({ title: t(title), desc: t(desc), action: `toggle:${key}`, toggle: on });
      sections = [
        {
          id: 'general',
          html: `
            ${block('settings.groups.workspace', `
              ${row({ title: t('settings.general.tabs'), desc: t('settings.general.tabsHelp'), value: esc(tabNames), action: 'tabs' })}
              ${row({ title: esc(t('whatsNew.settingsRow')), desc: esc(t('whatsNew.settingsHelp')), action: 'categories-guide' })}`)}
            ${block('settings.groups.appearance', `
              ${row({ title: t('settings.general.language'), value: esc(languages.find((language) => language.code === s.language)?.name || 'English'), action: 'language' })}
              ${row({ title: t('settings.general.theme'), value: esc(labelOf(THEMES, s.theme)), action: 'theme' })}
              ${zoomRow(s.zoomLevel)}`)}
            ${block('settings.groups.desktop', `
              ${toggle(mac ? 'settings.general.macMenuBarIcon' : 'settings.general.closeToTray', mac ? 'settings.general.macMenuBarIconHelp' : 'settings.general.closeToTrayHelp', 'closeToTray', mac ? s.closeToTray || s.minimizeToTray : s.closeToTray)}
              ${toggle(mac ? 'settings.general.macMinimize' : 'settings.general.minimizeToTray', mac ? 'settings.general.macMinimizeHelp' : 'settings.general.minimizeToTrayHelp', 'minimizeToTray', s.minimizeToTray)}
              ${loginRow()}
              ${row({ title: t('settings.keyboard.title'), desc: t('settings.keyboard.rowHelp'), value: esc(SCHEME_NAMES[s.keymap] || SCHEME_NAMES.rukoo), action: 'keyboard' })}`)}`
        },
        {
          id: 'accounts',
          html: `
            ${block('settings.rukoo.title', `
              ${account.rowHtml()}
              ${row({ title: esc(t('settings.rukoo.privacy')), desc: esc(t('settings.rukoo.privacyHelp')), action: 'rukoo-go:rukoo-privacy' })}`)}
            ${mailGroup ? block('settings.groups.emailAccounts', `${accounts}
              ${addRow(t('settings.accounts.add'), 'add')}`) : ''}`
        },
        {
          id: 'mail',
          html: `
            ${block('settings.groups.reading', `
              ${categoriesPage.rowHtml()}
              ${row({ title: t('settings.general.folders'), desc: t('settings.general.foldersHelp'), action: 'folders' })}
              ${row({ title: t('settings.general.density'), value: esc(labelOf(DENSITY, s.density)), action: 'density' })}
              ${toggle('settings.general.stackSenders', 'settings.general.stackSendersHelp', 'stackSenders', s.stackSenders === true)}
              ${toggle('settings.general.darkEmails', 'settings.general.darkEmailsHelp', 'darkEmails', s.darkEmails)}
              ${toggle('settings.general.fit', 'settings.general.fitHelp', 'fitContent', s.fitContent)}
              ${toggle('settings.general.logos', 'settings.general.logosHelp', 'senderLogos', s.senderLogos !== false)}`)}
            ${block('settings.groups.writing', `
              ${row({ title: esc(t('settings.signatures.title')), desc: esc(t('settings.signatures.rowHelp')), action: 'signatures' })}
              ${row({ title: t('settings.general.undoSend'), desc: t('settings.general.undoSendHelp'), value: esc(labelOf(UNDO_SEND, Number(s.undoSend))), action: 'undo-send' })}
              ${mailtoRow()}`)}
            ${block('settings.groups.actions', `
              ${row({ title: t('settings.swipe.title'), desc: t('settings.swipe.rowHelp'), action: 'swipe' })}
              ${row({ title: esc(t('mailbox.folders.vip')), desc: t('settings.general.vipHelp'), value: count('settings.vip.count', s.vips), action: 'vips' })}
              ${row({ title: t('settings.general.spam'), desc: t('settings.general.spamHelp'), value: count('settings.spam.count', s.spam), action: 'spam' })}
              ${row({ title: t('settings.general.sync'), value: esc(labelOf(INTERVALS, Number(s.syncInterval))), action: 'interval' })}`)}`
        },
        { id: 'calendar', html: card(`${calendarPage.rowHtml()}${bookingPage.rowHtml()}${videoPage.rowHtml()}`) },
        { id: 'meetings', html: meetingPage.sectionHtml(s) },
        { id: 'agents', html: agentsSectionHtml() },
        {
          id: 'notifications',
          html: `
            ${card(`
              ${toggle('settings.general.notifications', 'settings.general.notificationsHelp', 'notifications', s.notifications)}
              ${toggle('settings.general.newMailSound', 'settings.general.newMailSoundHelp', 'newMailSound', s.newMailSound === true)}
              ${chatOn ? toggle('settings.general.chatNotifications', 'settings.general.chatNotificationsHelp', 'chatNotifications', s.chatNotifications !== false) : ''}
              ${row({ title: t('settings.general.badge'), value: esc(labelOf(BADGES, s.badge)), action: 'badge' })}`)} <div class="settings-group-title"></div>
            ${card(row({ title: t('settings.general.testNotification'), desc: esc(noticesDesc()), action: 'notify-test', cue: esc(t('settings.general.testNotificationCue')) }))}`
        },
        {
          id: 'about',
          html: `
            ${block('settings.groups.updates', `
              ${row({ title: t('settings.updates.title'), desc: esc(updatesHelp), action: 'toggle:checkUpdates', toggle: s.checkUpdates !== false })}
              ${row({ title: t('settings.updates.channel'), value: esc(labelOf(CHANNELS, (updates && updates.channel) || s.updateChannel)), action: 'updates-channel' })}
              ${row({ title: t('settings.updates.checkNow'), value: esc(updatesValue()), action: 'updates-check', cue: esc(t('settings.updates.checkNowCue')) })}
              ${download() && download().status === 'ready' ? row({ title: t('settings.updates.restart'), desc: t('settings.updates.restartHelp'), action: 'updates-install' }) : ''}`)}
            ${block('settings.groups.about', `
              ${row({ title: t('settings.about.title'), desc: t('settings.about.help'), action: 'about' })}
              ${row({ title: t('settings.about.releaseNotes'), desc: appVersion ? esc(t('settings.about.releaseNotesHelp', { version: appVersion })) : '', action: 'release-notes', trail: 'popOut' })}`)}`
        }
      ];
    }
    if (view === 'account') {
      const a = accountOf();
      if (!a) return back();
      title = a.email;
      const defaultRow = a.isDefault
        ? `<div class="row static" data-default-account><div class="text"><div class="title">${esc(t('settings.account.isDefault'))}</div><div class="desc">${esc(t('settings.account.makeDefaultHelp'))}</div></div></div>`
        : row({ title: t('settings.account.makeDefault'), desc: t('settings.account.makeDefaultHelp'), action: 'acc-default' });
      const google = a.auth === 'oauth2';
      body = `
        ${group('settings.groups.account', true)} <div class="card"> ${defaultRow} ${row({ title: t('settings.account.name'), value: esc(a.name || ''), action: 'acc-name' })}
          ${row({ title: t('settings.account.color'), value: labelOf(COLORS, a.color), action: 'acc-color' })}
          ${row({ title: t('settings.account.from'), value: esc(a.defaultFrom), action: 'acc-from' })}
          ${row({ title: t('settings.account.identities'), desc: a.identities.length > 1 ? t('settings.aliases.count', { count: a.identities.length - 1 }) : t('settings.account.noAliases'), action: 'acc-aliases' })}
          ${accountSignatureRow(a, s)} ${bookingPage.accountFooterRow(a, s)} ${row({ title: t('settings.account.sync'), desc: a.lastSync ? syncedAt(a) : '', action: 'acc-sync' })}
          ${a.provider === 'google' && s && state.googleAvailable ? row({ title: google ? t('settings.account.googleReauth') : t('settings.account.googleSwitch'), desc: google ? t('settings.account.googleReauthHelp') : t('settings.account.googleSwitchHelp'), action: 'acc-google' }) : ''}
          ${a.type === 'imap' ? row({ title: t('settings.account.server'), desc: [a.imap.host, a.smtp.host, a.caldav && hostOf(a.caldav.url)].filter(Boolean).map(esc).join(' / '), action: 'acc-server' }) : ''}
        </div> <div class="settings-group-title"></div> <div class="card">${row({ title: t('settings.account.remove'), action: 'acc-remove', cls: 'danger' })}</div>`;
    }
    if (view === 'server') {
      const a = accountOf();
      if (!a) return back();
      title = t('settings.account.server');
      const invites = a.caldavInvites || '';
      const options = [['', 'settings.server.invitesAuto'], ['provider', 'settings.server.invitesProvider'], ['none', 'settings.server.invitesNone']];
      const invitesHtml = a.auth !== 'oauth2' && a.caldav
        ? `<label data-i18n="settings.server.invites">${esc(t('settings.server.invites'))}<select name="caldavInvites">${options.map(([value, key]) => `<option value="${value}" data-i18n="${key}"${value === invites ? ' selected' : ''}>${esc(t(key))}</option>`).join('')}</select>
          <span class="field-help" data-i18n="settings.server.invitesHelp">${esc(t('settings.server.invitesHelp'))}</span></label>`
        : '';
      if (invitesHtml && !invites) {
        api('calendarList') .then((list) => {
            const acc = (list || []).find((x) => x.id === a.id);
            const said = acc && acc.calendars.length ? acc.calendars[0].invites : null;
            const option = page.querySelector('select[name="caldavInvites"] option[value=""]');
            if (!option || !said) return;
            const key = said === 'provider' ? 'settings.server.invitesAutoProvider' : 'settings.server.invitesAutoNone';
            option.dataset.i18n = key;
            option.textContent = t(key);
          })
          .catch(() => {});
      }
      const field = (key, input) => `<label data-i18n="${key}">${esc(t(key))}${input}</label>`;
      const server = (kind, conf, label) => `<div class="two">${field(label, `<input type="text" name="${kind}Host" value="${esc(conf.host)}"/>`)}
          ${field('setup.fields.port', `<input type="number" name="${kind}Port" value="${conf.port}"/>`)}
          <label class="inline"><input type="checkbox" name="${kind}Secure" ${conf.secure ? 'checked' : ''}/> SSL/TLS</label></div>`;
      body = `<div class="card"><form class="form" data-form="server">
        <label data-i18n="setup.fields.username">${esc(t('setup.fields.username'))}<input type="text" name="user" value="${esc(a.imap.user || a.email)}"/></label>
        ${a.auth === 'oauth2' ? '' : `<label data-i18n="setup.fields.password">${esc(t('setup.fields.password'))}<input type="password" name="password" data-i18n-placeholder="settings.server.passwordHint" placeholder="${esc(t('settings.server.passwordHint'))}"/></label>`}
        ${server('imap', a.imap, 'setup.fields.imap')} ${server('smtp', a.smtp, 'setup.fields.smtp')}
        ${a.auth === 'oauth2' ? '' : `<label data-i18n="settings.server.caldav">${esc(t('settings.server.caldav'))}<input type="text" name="caldavUrl" value="${esc(a.caldav ? a.caldav.url : '')}" spellcheck="false" data-i18n-placeholder="settings.server.caldavPlaceholder" placeholder="${esc(t('settings.server.caldavPlaceholder'))}"/>
          <span class="field-help" data-i18n="settings.server.caldavHelp">${esc(t('settings.server.caldavHelp'))}</span></label>`} ${invitesHtml} <div class="error" data-error></div>
        <div><button class="btn" type="submit" data-i18n="common.actions.save">${esc(t('common.actions.save'))}</button></div> </form></div>`;
    }
    if (view === 'aliases') {
      const a = accountOf();
      if (!a) return back();
      title = t('settings.account.identities');
      const sentFrom = a.identities.length > 1 ? t('settings.aliases.signatureAll', { count: a.identities.length }) : t('settings.aliases.signatureOne');
      const identityRow = (i) =>
        row({ title: accTitle(i.address, i.address === a.defaultFrom), desc: i.primary ? t('settings.aliases.primary') : t('settings.aliases.manageHint'), action: i.primary ? `alias-default:${encodeURIComponent(i.address)}` : `alias:${encodeURIComponent(i.address)}` });
      body = `
        ${group('settings.aliases.sendAs', true)} <div class="card"> ${a.identities.map(identityRow).join('')} ${addRow(t('settings.aliases.add'), 'alias-add')}
          ${a.auth === 'oauth2' ? row({ title: t('settings.aliases.fetch'), desc: t('settings.aliases.fetchHelp'), action: 'alias-gmail' }) : ''} </div>
        <p class="settings-text" data-i18n="settings.aliases.help">${esc(t('settings.aliases.help'))}</p> ${group('settings.general.signature', true)}
        <div class="card">${accountSignatureRow(a, s, esc(sentFrom))}</div>`;
    }
    if (view === 'signatures') {
      title = t('settings.signatures.title');
      const list = new Intl.ListFormat(getLocale(), { type: 'conjunction' });
      const accountRows = state.accounts .map((a) => {
          const aliases = a.identities.filter((i) => !i.primary && i.address !== a.email).map((i) => i.address);
          return row({
            title: accTitle(a.email, a.isDefault),
            desc: aliases.length ? esc(t('settings.signatures.aliases', { addresses: list.format(aliases) })) : '',
            ...accountSignatureFields(a, s, esc(t('settings.signatures.own'))),
            action: `acc-signature:${encodeURIComponent(a.id)}`,
            cls: 'indent sig-account',
            lead: accountAvatar(a)
          });
        })
        .join('');
      body = `
        <div class="card"> ${row({ title: esc(t('settings.signatures.general')), desc: esc(t('settings.signatures.generalHelp')), ...generalSignatureFields(s), action: 'signature' })}
          ${bookingPage.footerRow(s)} </div> ${group('settings.groups.accounts', true)} <div class="card">${accountRows}</div>`;
    }
    if (view === 'folders') {
      title = t('settings.general.folders');
      const hidden = new Set(s.hiddenViews || []);
      const folderRows = state.accounts.flatMap((a) => a.folders.filter((f) => !f.role).map((f) => [`folder:${f.path}`, `${f.name} (${a.email})`]));
      body = `${group('settings.folders.show', true)}<div class="card">${[...hideableViews(), ...folderRows].map(([id, label]) => row({ title: esc(label), action: `hide:${id}`, toggle: !hidden.has(id) })).join('')}</div>`;
    }
    if (view === 'tabs') {
      title = t('settings.general.tabs');
      const hidden = s.hiddenModes || [];
      const hasMail = state.accounts.length > 0;
      const shown = visibleModes(hidden, chatOn, hasMail);
      const rows = MODES.filter((m) => m !== 'chat' || chatOn || hidden.includes('chat')).map((m) => {
        const on = m === 'chat' && !chatOn ? !hidden.includes('chat') : shown.includes(m);
        const locked = on && !canHide(hidden, m, chatOn, hasMail);
        const lockedWhy = m === 'chat' && !hasMail ? 'settings.modes.chatNeeded' : 'settings.modes.lastOn';
        const desc = locked ? t(lockedWhy) : m === 'chat' && !chatOn ? t('settings.modes.chatAway') : '';
        return row({ title: esc(t(MODE_LABELS[m])), desc: esc(desc), action: `mode:${m}`, toggle: on, disabled: locked });
      });
      body = `${group('settings.modes.show', true)} <div class="card" data-modes>${rows.join('')}</div> <p class="settings-text" data-i18n="settings.modes.help">${esc(t('settings.modes.help'))}</p>`;
    }
    if (view === 'spam' || view === 'vips') {
      const key = view === 'spam' ? 'spam' : 'vips';
      title = view === 'spam' ? t('settings.general.spam') : t('mailbox.folders.vip');
      const list = s[key] || [];
      body = `<div class="card"> ${addRow(t('common.actions.add'), `list-add:${key}`)}
        ${list.map((addr) => row({ title: esc(addr), desc: t('settings.addresses.removeHint'), action: `list-remove:${key}:${encodeURIComponent(addr)}` })).join('')} </div>
      ${list.length ? '' : `<p class="empty">${view === 'spam' ? t('settings.spam.empty') : t('settings.vip.empty')}</p>`}`;
    }
    const unavailable = `<p class="empty">${esc(t('settings.agents.unavailable'))}</p>`;
    if (view === 'agents') { title = t('settings.agents.connected'); keyEditing = {}; body = agentState ? agentsHtml() : unavailable; }
    if (view === 'phone') {
      title = t('settings.phone.rowTitle');
      body = agentState ? `<p class="settings-intro">${esc(t('settings.phone.intro'))}</p> <div class="card agent-card" data-phone-card>${phoneRows()}</div>` : unavailable;
    }
    if (view === 'keyboard') {
      title = t('settings.keyboard.title');
      const scheme = s.keymap || 'rukoo';
      const sample = (id) => ['archive', 'reply', 'star'].map((a) => `${t(`settings.keyboard.actions.${a}`)}: ${keyLabel(a, id)}`).join(' · ');
      const keys = (a) => bindings(a, scheme).map((b) => `<kbd>${esc(display(b))}</kbd>`).join('<span class="kbd-or"></span>');
      body = `
        <p class="settings-text">${esc(t('settings.keyboard.intro'))}</p>
        <div class="card">${SCHEMES.map((id) => row({ title: esc(SCHEME_NAMES[id]), desc: esc(sample(id)), action: `keymap:${id}`, lead: `<span class="radio ${id === scheme ? 'on' : ''}" aria-hidden="true"></span>` })).join('')}</div>
        <div class="settings-group-title">${esc(t('settings.keyboard.list', { scheme: SCHEME_NAMES[scheme] }))}</div>
        <div class="card">${KEY_ACTIONS.filter((a) => bindings(a, scheme).length).map((a) => `<div class="row static"><div class="text"><div class="title">${esc(t(`settings.keyboard.actions.${a}`))}</div></div><span class="keys">${keys(a)}</span></div>`).join('')}</div>
        <p class="settings-text">${esc(t('settings.keyboard.fixed'))}</p>`;
    }
    if (view === 'swipe') {
      title = t('settings.swipe.title');
      const quick = s.quickActions || [];
      body = `
        <div class="card"> ${row({ title: t('settings.swipe.touch'), desc: t('settings.swipe.touchHelp'), action: 'toggle:swipeActions', toggle: s.swipeActions })}
          ${s.swipeActions ? row({ title: t('settings.swipe.right'), value: esc(t(`settings.actions.${s.swipeRight}`)), action: 'swipe-right' }) : ''}
          ${s.swipeActions ? row({ title: t('settings.swipe.left'), value: esc(t(`settings.actions.${s.swipeLeft}`)), action: 'swipe-left' }) : ''} </div>
        <div class="settings-group-title">${esc(t('settings.swipe.quick'))}</div>
        <div class="card">${QUICK.map((id) => row({ title: esc(t(`settings.actions.${id}`)), action: `quick:${id}`, toggle: quick.includes(id) })).join('')}</div>
        <p class="settings-text">${esc(t('settings.swipe.quickHelp'))}</p>`;
    }
    if (view === 'shortcuts') { title = t('settings.shortcuts.title'); body = agentState ? shortcutsHtml() : unavailable; }
    if (ACCOUNT_VIEWS.includes(view)) ({ title, body } = account.view(view));
    if (CATEGORY_VIEWS.includes(view)) ({ title, body } = categoriesPage.view(view));
    if (CALENDAR_VIEWS.includes(view)) ({ title, body } = calendarPage.view(view));
    if (BOOKING_VIEWS.includes(view)) ({ title, body } = bookingPage.view(view));
    if (VIDEO_VIEWS.includes(view)) ({ title, body } = videoPage.view(view));
    const active = page.contains(document.activeElement) ? document.activeElement : null;
    const focused = active ? active.dataset.a : null;
    const focusedOther = !focused && active ? (active.matches('[data-focus-fallback]') ? '[data-focus-fallback]' : active.matches('.settings-pane-title') ? '.settings-pane-title' : null) : null;
    const bar = `<div class="page-bar"><button class="icon-btn" data-a="back" data-i18n-title="common.actions.back" title="${esc(t('common.actions.back'))}">${icons.back}</button><h1>${title}</h1></div>`;
    page.classList.toggle('settings-home', Boolean(sections));
    if (sections) {
      if (!sections.some((x) => x.id === section)) section = 'general';
      const errors = state.accounts.some((a) => a.error);
      const tabs = SECTIONS.map(({ id, icon, label }) => {
        const on = id === section;
        const dot = id === 'accounts' && errors ? `<span class="settings-tab-dot" title="${esc(t('settings.sections.attention'))}"></span><span class="sr-only">${esc(t('settings.sections.attention'))}</span>` : '';
        return `<button class="settings-tab" role="tab" id="settings-tab-${id}" data-a="section:${id}" data-section="${id}" aria-controls="settings-pane-${id}" aria-selected="${on}" tabindex="${on ? 0 : -1}">${icons[icon]}<span class="settings-tab-label">${esc(t(label))}</span>${dot}</button>`;
      }).join('');
      const panes = sections
        .map(({ id, html }) => `<section class="page-inner settings-pane" role="tabpanel" id="settings-pane-${id}" data-pane="${id}" aria-labelledby="settings-tab-${id}" ${id === section ? '' : 'hidden'}>
            <h2 class="settings-pane-title" tabindex="-1">${esc(t(SECTIONS.find((x) => x.id === id).label))}</h2>${html}</section>`)
        .join('');
      const railTop = page.querySelector('.settings-rail')?.scrollTop || 0;
      page.innerHTML = `
        <div class="settings-split">
          <div class="settings-rail">${bar}<nav class="settings-tabs" role="tablist" aria-orientation="${narrow.matches ? 'horizontal' : 'vertical'}" aria-label="${esc(title)}">${tabs}</nav></div>
          <div class="page-scroll settings-panes">${panes}</div> </div>`;
      if (railTop) page.querySelector('.settings-rail').scrollTop = railTop;
    } else page.innerHTML = `${bar}<div class="page-scroll"><div class="page-inner">${body}</div></div>`;
    if (focused) {
      const sel = `[data-a="${CSS.escape(focused)}"]`;
      (page.querySelector(`.settings-pane:not([hidden]) ${sel}`) || page.querySelector(sel))?.focus({ preventScroll: true });
    } else if (focusedOther) page.querySelector(`.settings-pane:not([hidden]) ${focusedOther}`)?.focus({ preventScroll: true });
    if (view === 'agents' && agentState) allAgentIds(agentState.config).forEach((id) => showAgentStatus(id));
    if ((view === 'main' || view === 'agents') && agentState) refreshAgentStatus(view);
    if (view === 'agents' && agentState && revealing) { revealAgent(revealing.id, revealing.state); revealing = null; }
    if (view === 'main') showMailto();
    if (view === 'main' || ACCOUNT_VIEWS.includes(view)) account.fill(view);
    calendarPage.fill(view, page);
    bookingPage.fill(view, page);
    keepScroll(view);
  }
  page.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    if (String(form.dataset.form || '').startsWith('rukoo')) return account.submit(form);
    if (String(form.dataset.form || '').startsWith('booking')) return bookingPage.submit(form);
    const f = new FormData(form);
    const err = form.querySelector('[data-error]');
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span>${esc(t('settings.server.checking'))}`;
    err.textContent = '';
    try {
      const acc = ctx.S.data.accounts.find((x) => x.id === params.id);
      const user = f.get('user').trim();
      const server = (kind) => ({ host: f.get(`${kind}Host`).trim(), port: Number(f.get(`${kind}Port`)), secure: f.get(`${kind}Secure`) === 'on', user });
      const imap = server('imap');
      const smtp = server('smtp');
      const password = f.get('password') || undefined;
      const same = (next, was) => Boolean(was) && next.host === was.host && next.port === Number(was.port) && next.secure === Boolean(was.secure) && next.user === (was.user || acc.email);
      const patch = password || !acc || !same(imap, acc.imap) || !same(smtp, acc.smtp) ? { imap, smtp, password } : {};
      if (f.has('caldavUrl')) patch.caldav = { url: f.get('caldavUrl').trim() };
      if (f.has('caldavInvites')) patch.caldavInvites = f.get('caldavInvites') || null;
      await api('updateAccount', params.id, patch);
      toast(t('settings.server.saved'));
      back();
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; btn.textContent = t('common.actions.save'); }
  });
  page.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    const where = () => `${stack.length}:${top()}:${params.id || ''}:${section}`;
    const started = where();
    Promise.resolve(onClick(e, b, a)).finally(() => {
      if (!page.isConnected || document.querySelector('.scrim') || where() !== started) return;
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      const sel = `[data-a="${CSS.escape(a)}"]`;
      const pane = '.settings-pane:not([hidden])';
      const target = page.querySelector(`${pane} ${sel}`) || page.querySelector(sel) || page.querySelector(`${pane} [data-focus-fallback]`) || page.querySelector(`${pane} .settings-pane-title`);
      target?.focus({ preventScroll: true });
    });
  });
  const attempt = async (work) => { try { await work(); } catch (err) { return err; } };
  async function onClick(e, b, a) {
    const s = ctx.S.data.settings;
    const set = async (patch) => { await api('updateSettings', patch); await render(); ctx.refresh(); };
    const accById = (id) => ctx.S.data.accounts.find((x) => x.id === id);
    if (a === 'back') return back();
    if (a.startsWith('rukoo') && (await account.click(a))) return;
    if ((a === 'categories' || a.startsWith('cat-')) && (await categoriesPage.click(a))) return;
    if (a.startsWith('calset-') && (await calendarPage.click(a))) return;
    if (a.startsWith('booking-') && (await bookingPage.click(a))) return;
    if (a.startsWith('mtset-') && (await meetingPage.click(a))) return;
    if (a.startsWith('video-') && (await videoPage.click(a))) return;
    if (a === 'zoom-reset') return api('setZoom', 100);
    if (a === 'notify-test') {
      if (notices.testing) return;
      notices.testing = true;
      const desc = b.querySelector('.desc');
      if (desc) desc.textContent = noticesDesc();
      notices.test = await api('testNotification').catch((err) => ({ result: 'failed', error: err.message }));
      notices.testing = false;
      return render();
    }
    if (a === 'open-at-login') {
      const want = !(loginState && (loginState.on || loginState.approval));
      b.disabled = true;
      try {
        loginState = await api('setOpenAtLogin', want);
        if (Boolean(loginState.on || loginState.approval) !== want) toast(t('settings.general.openAtLoginFailed'), 5000); // The switch shows on while macOS waits for approval, so that counts as on.
      } catch (err) { toast(err.message, 5000); }
      return showLogin({ focus: true });
    }
    if (a === 'mailto-use') {
      b.disabled = true;
      const err = await attempt(() => api('useForMailto'));
      if (err) toast(err.message, 5000);
      return showMailto();
    }
    if (a.startsWith('section:')) return showSection(a.slice(8));
    if (a === 'agents' || a === 'phone') return go(a);
    if (a.startsWith('agent-')) return agentAction(a, b);
    if (a.startsWith('sc-')) return shortcutAction(a);
    if (a === 'add') { close(); return ctx.openSetup({ first: false }); }
    if (a.startsWith('account:')) return go('account', { id: a.slice(8) });
    if (a.startsWith('acc-signature:')) {
      const acc = accById(decodeURIComponent(a.slice(14)));
      if (!acc) return;
      const reset = { get label() { return t('settings.signature.useGeneral'); }, value: { reset: true }, left: true };
      const v = await editSignature({ html: accountSignatureHtml(acc, s), title: t('settings.signature.accountTitle', { email: acc.email }), buttons: [reset] });
      if (!v) return;
      const err = await attempt(() => api('updateAccount', acc.id, v.reset ? { signature: null } : { signatureHtml: v.html }));
      if (err) return toast(err.message, 5000);
      await render();
      return ctx.refresh();
    }
    if (a.startsWith('acc-make-default:')) {
      const id = a.slice(17);
      const err = await attempt(() => api('updateAccount', id, { makeDefault: true }));
      if (err) toast(err.message, 5000);
      await render();
      ctx.refresh();
      page.querySelector(`[data-a="account:${CSS.escape(id)}"]`)?.focus();
      return;
    }
    if (a.startsWith('toggle:')) {
      const key = a.slice(7);
      if (window.mail.platform === 'darwin' && key === 'closeToTray') return set(s.closeToTray || s.minimizeToTray ? { closeToTray: false, minimizeToTray: false } : { closeToTray: true });
      await set({ [key]: !s[key] });
      if (key === 'fitContent' || key === 'darkEmails') ctx.redrawMail();
      return;
    }
    if (a.startsWith('keymap:')) return set({ keymap: a.slice(7) });
    if (a.startsWith('quick:')) {
      const id = a.slice(6);
      const quick = s.quickActions || [];
      if (quick.includes(id)) return set({ quickActions: quick.filter((x) => x !== id) });
      if (quick.length >= 4) return toast(t('settings.swipe.quickMax'));
      return set({ quickActions: QUICK.filter((x) => x === id || quick.includes(x)) });
    }
    if (a.startsWith('mode:')) {
      const next = withMode(s.hiddenModes || [], a.slice(5), Boolean(b.querySelector('.switch.on')), chatOn, ctx.S.data.accounts.length > 0);
      return next ? set({ hiddenModes: next }) : undefined;
    }
    if (a.startsWith('hide:')) {
      const hidden = new Set(s.hiddenViews || []);
      if (!hidden.delete(a.slice(5))) hidden.add(a.slice(5));
      return set({ hiddenViews: [...hidden] });
    }
    if (a.startsWith('alias-default:') || a.startsWith('alias:')) {
      const acc = accById(params.id);
      if (!acc) return;
      const address = decodeURIComponent(a.slice(a.indexOf(':') + 1));
      const buttons = [{ get label() { return t('common.actions.delete'); }, value: 'remove', danger: true }, cancelButton(), { get label() { return t('settings.aliases.makeDefault'); }, value: 'default' }];
      const choice = a.startsWith('alias:') ? await dialog({ title: address, buttons }) : 'default';
      const err = await attempt(async () => {
        if (choice === 'default') await api('updateAccount', acc.id, { defaultFrom: address });
        if (choice === 'remove') await api('updateAccount', acc.id, { aliases: acc.identities.filter((i) => !i.primary && i.address !== address).map((i) => ({ address: i.address, name: i.name })) });
      });
      if (err) toast(err.message, 5000);
      await render();
      return ctx.refresh();
    }
    if (a.startsWith('list-add:')) {
      const key = a.slice(9);
      const v = await promptDialog(key === 'spam' ? t('settings.spam.add') : t('settings.vip.add'), '', { placeholder: t('setup.fields.emailExample') });
      const addr = String(v || '').trim().toLowerCase();
      if (!addr) return;
      if (!/^[^@\s]+@[^@\s]+$/.test(addr)) return toast(t('common.errors.invalidEmail'));
      return set({ [key]: [...new Set([...(s[key] || []), addr])] });
    }
    if (a.startsWith('list-remove:')) {
      const [, key, enc] = a.split(':');
      const addr = decodeURIComponent(enc);
      return set({ [key]: (s[key] || []).filter((x) => x !== addr) });
    }
    if (PAGES.includes(a)) return go(a);
    if (Object.hasOwn(PICKS, a)) {
      const [pickTitle, options, key, numeric] = PICKS[a];
      const v = await choiceDialog(t(pickTitle), options, numeric ? Number(s[key]) : s[key]);
      if (numeric ? v !== null && v !== undefined : v) set({ [key]: v });
      return;
    }
    switch (a) {
      case 'language': {
        const value = await choiceDialog(t('settings.general.language'), languages.map((language) => ({ value: language.code, label: language.name })), s.language);
        if (value) await set({ language: value });
        return;
      }
      case 'swipe-right':
      case 'swipe-left': {
        const key = a === 'swipe-right' ? 'swipeRight' : 'swipeLeft';
        const v = await choiceDialog(t(`settings.swipe.${a === 'swipe-right' ? 'right' : 'left'}`), SWIPE.map((id) => ({ value: id, label: t(`settings.actions.${id}`) })), s[key]);
        if (v) set({ [key]: v });
        return;
      }
      case 'categories-guide': return ctx.openWhatsNew().then(() => render());
      case 'release-notes': return api('openExternal', releaseNotesUrl(appVersion)).catch((err) => toast(err.message, 5000));
      case 'updates-check': {
        const state = await api('updatesCheck').catch(() => null);
        updates = state;
        await render();
        if (!state || state.failed) toast(t('settings.updates.failed'));
        else if (state.available) toast(updatesValue()); else toast(state.checkedAt ? t('settings.updates.upToDate') : t('settings.updates.failed'));
        return;
      }
      case 'updates-channel': {
        const channel = (updates && updates.channel) || s.updateChannel || 'stable';
        const v = await choiceDialog(t('settings.updates.channel'), CHANNELS, channel, { stacked: true });
        if (v && v !== channel) set({ updateChannel: v });
        return;
      }
      case 'updates-install': return api('updatesInstall');
      case 'signature': {
        const v = await editSignature({ html: signatureHtml(s.signature, s.signatureHtml), title: t('settings.signatures.general') });
        const err = v && (await attempt(() => set({ signatureHtml: v.html })));
        if (err) toast(err.message, 5000);
        return;
      }
      case 'about': {
        const info = await api('appInfo');
        return dialog({ body: `${brandLogo('about-logo')}<p>${esc(t('settings.about.version', { version: info.version }))}</p><p data-i18n="settings.about.description">${esc(t('settings.about.description'))}<br><code style="user-select:text">${esc(info.dataDir)}</code></p>` });
      }
    }
    const acc = accById(params.id);
    if (!acc) return;
    const update = async (patch) => {
      try { await api('updateAccount', acc.id, patch); await render(); ctx.refresh(); } catch (err) { toast(err.message, 5000); }
    };
    const busy = async (work, done, before, ms = 6000) => {
      if (before) toast(...before);
      try { toast(done(await work())); } catch (err) { toast(err.message, ms); }
      return render();
    };
    switch (a) {
      case 'acc-name': { const v = await promptDialog(t('settings.account.name'), acc.name || ''); if (v !== null) update({ name: v.trim() }); return; }
      case 'acc-color': { const v = await choiceDialog(t('settings.account.color'), COLORS, acc.color); if (v) update({ color: v }); return; }
      case 'acc-default': return update({ makeDefault: true });
      case 'acc-sync': return busy(() => api('sync', acc.id), () => t('mailbox.sync.done'), [t('mailbox.sync.syncing')], 5000);
      case 'acc-server':
      case 'acc-aliases': return go(a.slice(4), { id: acc.id });
      case 'acc-from': {
        const v = await choiceDialog(t('settings.account.from'), acc.identities.map((i) => ({ value: i.address, label: i.address })), acc.defaultFrom);
        if (v) update({ defaultFrom: v });
        return;
      }
      case 'alias-add': {
        const v = await promptDialog(t('settings.aliases.add'), '', { placeholder: t('setup.fields.emailExample') });
        if (!v || !v.trim()) return;
        update({ aliases: [...acc.identities.filter((i) => !i.primary).map((i) => ({ address: i.address, name: i.name })), { address: v.trim(), name: acc.name }] });
        return;
      }
      case 'alias-gmail': return busy(() => api('fetchGmailAliases', acc.id), (updated) => t('settings.aliases.fetched', { count: updated.identities.length - 1 }));
      case 'acc-google': return busy(() => api('googleReauth', acc.id), () => t('setup.google.signedIn'), [t('setup.google.waitToast'), 60000]);
      case 'acc-remove': {
        if (!(await confirmDialog(t('settings.account.removeTitle'), t('settings.account.removeHelp', { email: acc.email }), t('common.actions.delete'), true))) return;
        await api('removeAccount', acc.id);
        toast(t('settings.account.removed'));
        if (ctx.S.scope === acc.id) ctx.S.scope = 'all';
        ctx.closeReader();
        await ctx.refresh();
        if (!ctx.S.data.accounts.length) return close();
        return back();
      }
    }
  }
  render();
}
