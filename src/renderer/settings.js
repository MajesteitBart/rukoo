import { t, languages, setLanguage, localize, getLocale } from './i18n.js';
import { icons } from './icons.js';
import { api, brandLogo, esc, toast, dialog, confirmDialog, choiceDialog, numericDate, hhmm, KEEP_OPEN } from './ui.js';
import { icon as panelIcon } from './agent/bui.js';
import { setupTarget } from './agent/pick.js';
import {
  ACTIONS,
  shortcutList,
  storedShortcuts,
  SHORTCUT_ICONS,
  SHORTCUT_NAME,
  SHORTCUT_RESERVED,
  SHORTCUTS_MAX,
  SHORTCUT_LABEL_MAX,
  SHORTCUT_PROMPT_MAX
} from './agent/actions.js';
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

// The overview's sections, in the order of the rail beside them. Each page under the overview belongs to one, so Back
// from it shows that section again (sectionOf()).
const SECTIONS = [
  { id: 'general', icon: 'settings', label: 'settings.sections.general' },
  { id: 'accounts', icon: 'person', label: 'settings.sections.accounts' },
  { id: 'mail', icon: 'inbox', label: 'settings.sections.mail' },
  { id: 'calendar', icon: 'calendar', label: 'settings.sections.calendar' },
  { id: 'meetings', icon: 'mic', label: 'settings.sections.meetings' },
  { id: 'agents', icon: 'sparkle', label: 'settings.sections.agents' },
  { id: 'notifications', icon: 'bell', label: 'settings.sections.notifications' },
  { id: 'about', icon: 'info', label: 'settings.sections.about' }
];
const PAGE_SECTIONS = {
  tabs: 'general',
  keyboard: 'general',
  account: 'accounts',
  server: 'accounts',
  aliases: 'accounts',
  signatures: 'mail',
  folders: 'mail',
  swipe: 'mail',
  spam: 'mail',
  vips: 'mail',
  meetings: 'meetings',
  agents: 'agents',
  shortcuts: 'agents',
  phone: 'agents'
};
// Rows that do their work at once, or in the browser, instead of opening a page or a choice: they get no chevron
// (row()). Copying a setup, syncing, testing, checking, restarting, sorting again, exporting and links out.
const IMMEDIATE = /^(agent-copy|acc-sync|acc-google|alias-gmail|notify-test|updates-check|updates-install|release-notes|rukoo-sync|rukoo-export|rukoo-link|booking-sync|cat-again)/;
const sectionOf = (view) => {
  if (PAGE_SECTIONS[view]) return PAGE_SECTIONS[view];
  if (ACCOUNT_VIEWS.includes(view)) return 'accounts';
  if (CATEGORY_VIEWS.includes(view)) return 'mail';
  if (CALENDAR_VIEWS.includes(view) || BOOKING_VIEWS.includes(view) || VIDEO_VIEWS.includes(view)) return 'calendar';
  return SECTIONS.some((x) => x.id === view) ? view : null;
};

// Settings > General > What Rukoo shows: each mode's switch carries the name its tab has.
const MODE_LABELS = { mail: 'calendar.mode.mail', calendar: 'calendar.mode.calendar', meeting: 'meeting.mode.label', chat: 'chat.mode.label' };

// Settings > Keyboard shortcuts: the schemes by the name of their app (keymap.js).
const SCHEME_NAMES = { rukoo: 'Rukoo', gmail: 'Gmail', outlook: 'Outlook', apple: 'Apple Mail', thunderbird: 'Thunderbird' };
// Settings > Swipe and quick actions; engine.js checks the same lists.
const SWIPE = ['none', 'read', 'archive', 'delete', 'star', 'move', 'category'];
const QUICK = ['archive', 'read', 'delete', 'star', 'move', 'category'];

const THEMES = [
  { value: 'system', get label() { return t('settings.theme.system'); } },
  { value: 'light', get label() { return t('settings.theme.light'); } },
  { value: 'dark', get label() { return t('settings.theme.dark'); } }
];
const DENSITY = [
  { value: 'standard', get label() { return t('settings.density.standard'); }, get hint() { return t('settings.density.standardHint'); } },
  { value: 'compact', get label() { return t('settings.density.compact'); }, get hint() { return t('settings.density.compactHint'); } }
];
const BADGES = [
  { value: 'new', get label() { return t('settings.badge.new'); } },
  { value: 'unread', get label() { return t('settings.badge.unread'); } },
  { value: 'none', get label() { return t('common.values.none'); } }
];
const INTERVALS = [
  { value: 0, get label() { return t('settings.sync.manual'); } },
  { value: 1, get label() { return t('settings.sync.minute'); } },
  { value: 5, get label() { return t('settings.sync.fiveMinutes'); } },
  { value: 15, get label() { return t('settings.sync.fifteenMinutes'); } },
  { value: 30, get label() { return t('settings.sync.thirtyMinutes'); } },
  { value: 60, get label() { return t('settings.sync.hour'); } }
];
// Settings > Mail > Undo send: seconds an email waits after Send (main's outbox.js). Main allows the same values
// (engine.js UNDO_SEND_SECONDS).
const UNDO_SEND = [
  { value: 0, get label() { return t('settings.undoSend.off'); } },
  ...[5, 10, 20, 30].map((count) => ({ value: count, get label() { return t('settings.undoSend.seconds', { count }); } }))
];
// Settings > Updates & about > What's new: the release notes on rukoo.io, at this version's entry when it is a release
// (the changelog's anchors are v2-4-0 and the like; a nightly has none).
const releaseNotesUrl = (version) => `https://rukoo.io/changelog/${/^\d+\.\d+\.\d+$/.test(version || '') ? `#v${version.replace(/\./g, '-')}` : ''}`;
// Settings > Updates & about: which releases the update check offers (main's updates.js).
const CHANNELS = [
  { value: 'stable', get label() { return t('settings.updates.stable'); }, get hint() { return t('settings.updates.stableHint'); } },
  { value: 'nightly', get label() { return t('settings.updates.nightly'); }, get hint() { return t('settings.updates.nightlyHint'); } }
];
const COLORS = [
  { value: '#2fd6c0', get label() { return t('settings.colors.turquoise'); } },
  { value: '#4a7dff', get label() { return t('settings.colors.blue'); } },
  { value: '#ff8a3d', get label() { return t('settings.colors.orange'); } },
  { value: '#c56cf0', get label() { return t('settings.colors.purple'); } },
  { value: '#f5c542', get label() { return t('settings.colors.yellow'); } },
  { value: '#ff5d73', get label() { return t('settings.colors.red'); } },
  { value: '#5ec2ff', get label() { return t('settings.colors.lightBlue'); } }
];
const hideableViews = () => [
  ['vip', t('mailbox.folders.vip')],
  ['starred', t('mailbox.folders.starred')],
  ['saved', t('mailbox.folders.saved')],
  ['drafts', t('mailbox.folders.drafts')],
  ['sent', t('mailbox.folders.sent')],
  ['trash', t('mailbox.folders.trash')],
  ['junk', t('mailbox.folders.junk')],
  ['archive', t('mailbox.folders.archive')]
];

const labelOf = (list, value) => (list.find((x) => x.value === value) || list[0]).label;
const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch (_) {
    return url;
  }
};

const AGENT_IDS = ['clark', 'claude', 'codex', 'openclaw'];
const AGENT_PRODUCTS = { clark: 'Hermes Agent', claude: 'Claude Code', codex: 'Codex', openclaw: 'OpenClaw' };
const AGENT_STATES = ['starting', 'ready', 'offline', 'unconfigured', 'disabled', 'missing', 'unauthorized', 'unknown'];
const ACCESS = [
  { value: 'ask', get label() { return t('settings.agents.accessAsk'); }, get hint() { return t('settings.agents.accessAskHint'); } },
  { value: 'full', get label() { return t('settings.agents.accessFull'); }, get hint() { return t('settings.agents.accessFullHint'); } }
];
// The permission level a chat has unless it picked its own (main: agents/permission.js). The names are the chat panel's.
const PERMISSION = [
  { value: 'ask', get label() { return t('agent.permission.ask'); }, get hint() { return t('settings.agents.permissionAskHint'); } },
  { value: 'auto', get label() { return t('agent.permission.auto'); }, get hint() { return t('settings.agents.permissionAutoHint'); } },
  { value: 'full', get label() { return t('agent.permission.full'); }, get hint() { return t('settings.agents.permissionFullHint'); } }
];
// Custom agents (main: agents/config.js CUSTOM_PRESETS): the user's own agents on a server that speaks the Runs API,
// such as Booper, or OpenAI's Chat Completions. Their ids start with cx_.
const isCustom = (id) => /^cx_[a-z0-9]{10}$/.test(String(id || ''));
const customOf = (config, id) => (config && Array.isArray(config.custom) && config.custom.find((x) => x.id === id)) || null;
const allAgentIds = (config) => [...AGENT_IDS, ...((config && config.custom) || []).map((x) => x.id)];
// The settings of an agent: its section, or its entry in the custom list.
const agentConf = (config, id) => (isCustom(id) ? customOf(config, id) || {} : (config && config[id]) || {});
// A patch for one agent, in the shape main takes (config.update()).
const agentPatch = (id, fields) => (isCustom(id) ? { custom: { [id]: fields } } : { [id]: fields });
const CUSTOM_PRESETS = ['booper', 'runs', 'openai'];
const productOf = (config, id) => (isCustom(id) ? t(`settings.agents.preset.${(customOf(config, id) || {}).preset || 'runs'}`) : AGENT_PRODUCTS[id]);
const agentName = (config, id) => {
  if (isCustom(id)) return (customOf(config, id) || {}).name || t('settings.agents.removedAgent');
  return id === 'clark' ? (config && config.clark && config.clark.name) || 'Hermes' : id === 'claude' ? 'Claude' : id === 'openclaw' ? 'OpenClaw' : 'Codex';
};
const agentStateOf = (status, id) => {
  const s = status && status[id] ? status[id].state : 'starting';
  return AGENT_STATES.includes(s) ? s : 'unknown';
};
const agentDot = (state) => (state === 'ready' ? 'ready' : state === 'offline' || state === 'unauthorized' ? 'offline' : state === 'starting' ? 'starting' : 'unconfigured');

// When a shortcut shows in a new chat, for its row in Settings.
const shortcutWhen = (s) =>
  s.custom
    ? s.when === 'always'
      ? t('settings.shortcuts.whenAlways')
      : t('settings.shortcuts.whenEmail')
    : s.needsUnsubscribe
      ? t('settings.shortcuts.whenNewsletter')
      : s.needsEmail
        ? t('settings.shortcuts.whenEmail')
        : t('settings.shortcuts.whenNoEmail');

// Edits one shortcut, or makes a new one of the user's (s null). list: all shortcuts, to keep commands unique.
// Resolves to {label, prompt, key, icon, when}, 'restore' (back to Rukoo's own), 'delete', or null.
function shortcutDialog(s, list) {
  const fresh = !s;
  const custom = fresh || s.custom;
  let iconName = custom ? (s && s.icon) || 'sparkle' : s.icon;
  let when = custom ? (s && s.when) || 'email' : null;
  const buttons = [];
  if (s && s.custom) buttons.push({ get label() { return t('common.actions.delete'); }, value: 'delete', danger: true });
  if (s && !s.custom && (s.edited.label || s.edited.prompt)) buttons.push({ get label() { return t('settings.shortcuts.restore'); }, value: 'restore', left: true });
  buttons.push({ get label() { return t('common.actions.cancel'); }, value: null });
  buttons.push({
    get label() {
      return fresh ? t('common.actions.add') : t('common.actions.save');
    },
    value: (scrim) => {
      const form = scrim.querySelector('.shortcut-form');
      const error = form.querySelector('[data-error]');
      const field = (name) => form.querySelector(`[name="${name}"]`);
      const fail = (name, message) => {
        error.textContent = message;
        field(name).focus();
        return KEEP_OPEN;
      };
      const label = field('label').value.trim();
      const prompt = field('prompt').value.trim();
      if (!label) return fail('label', t('settings.shortcuts.needLabel'));
      if (!prompt) return fail('prompt', t('settings.shortcuts.needPrompt'));
      if (!custom) return { label, prompt };
      const key = field('key').value.trim().replace(/^\//, '').toLowerCase();
      if (!SHORTCUT_NAME.test(key) || key.length > 40) return fail('key', t('settings.shortcuts.badCommand'));
      const taken = SHORTCUT_RESERVED.has(key) || ACTIONS.some((a) => a.key === key) || list.some((x) => x.key === key && x !== s);
      if (taken) return fail('key', t('settings.shortcuts.takenCommand', { name: key }));
      return { label, prompt, key, icon: iconName, when };
    }
  });
  return dialog({
    title: fresh ? t('settings.shortcuts.newTitle') : t('settings.shortcuts.editTitle'),
    wide: true,
    buttons,
    render(body) {
      const icons = SHORTCUT_ICONS.map(
        (name) =>
          `<button type="button" class="shortcut-icon" role="radio" data-icon="${name}" aria-checked="${name === iconName}" aria-label="${esc(name)}">${panelIcon(name, 15).outerHTML}</button>`
      ).join('');
      const whenRow = (value, label) =>
        `<button type="button" class="radio-row" role="radio" data-when="${value}" aria-checked="${value === when}"><span class="radio ${value === when ? 'on' : ''}"></span><span class="rl">${esc(label)}</span></button>`;
      body.innerHTML = `<div class="form shortcut-form" style="padding:0">
        <label>${esc(t('settings.shortcuts.label'))}<input type="text" name="label" maxlength="${SHORTCUT_LABEL_MAX}" spellcheck="false" autocomplete="off" value="${esc(s ? s.label : '')}"/></label>
        <label>${esc(t('settings.shortcuts.command'))}<span class="shortcut-command"><span aria-hidden="true">/</span><input type="text" name="key" maxlength="40" spellcheck="false" autocomplete="off" value="${esc(s ? s.key : '')}" ${custom ? '' : 'disabled'} placeholder="${esc(t('settings.shortcuts.commandPlaceholder'))}"/></span>
          <span class="field-help">${esc(custom ? t('settings.shortcuts.commandHelp') : t('settings.shortcuts.commandFixed'))}</span></label>
        ${
          custom
            ? `<div class="shortcut-field"><span class="shortcut-field-label" id="shortcut-when">${esc(t('settings.shortcuts.when'))}</span>
          <div class="choices" role="radiogroup" aria-labelledby="shortcut-when">${whenRow('email', t('settings.shortcuts.whenEmailOption'))}${whenRow('always', t('settings.shortcuts.whenAlwaysOption'))}</div></div>
        <div class="shortcut-field"><span class="shortcut-field-label" id="shortcut-icon">${esc(t('settings.shortcuts.icon'))}</span>
          <div class="shortcut-icons" role="radiogroup" aria-labelledby="shortcut-icon">${icons}</div></div>`
            : ''
        }
        <label>${esc(t('settings.shortcuts.prompt'))}<textarea name="prompt" rows="7" maxlength="${SHORTCUT_PROMPT_MAX}" spellcheck="false">${esc(s ? s.prompt : '')}</textarea>
          <span class="field-help">${esc(custom ? t('settings.shortcuts.promptHelp') : t('settings.shortcuts.promptHelpBuiltin'))}</span></label>
        <div class="error" data-error></div>
      </div>`;
      // An error is about what the field held: it goes once the user changes it.
      body.querySelector('.shortcut-form').addEventListener('input', () => (body.querySelector('[data-error]').textContent = ''));
      body.querySelectorAll('[data-when]').forEach((b) =>
        b.addEventListener('click', () => {
          when = b.dataset.when;
          body.querySelectorAll('[data-when]').forEach((x) => {
            x.setAttribute('aria-checked', String(x === b));
            x.querySelector('.radio').classList.toggle('on', x === b);
          });
        })
      );
      body.querySelectorAll('[data-icon]').forEach((b) =>
        b.addEventListener('click', () => {
          iconName = b.dataset.icon;
          body.querySelectorAll('[data-icon]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
        })
      );
    }
  });
}

export function promptDialog(title, value = '', { multiline = false, placeholder = '' } = {}) {
  return dialog({
    title,
    buttons: [
      { get label() { return t('common.actions.cancel'); }, value: null },
      { get label() { return t('common.actions.save'); }, value: (scrim) => scrim.querySelector('.form-input').value }
    ],
    render(body) {
      body.innerHTML = `<div class="form" style="padding:0">${
        multiline
          ? `<textarea class="form-input" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`
          : `<input class="form-input" type="text" value="${esc(value)}" placeholder="${esc(placeholder)}"/>`
      }</div>`;
    }
  });
}

// view: open straight on one page (the chat panel opens 'agents'); Back still leads to the overview, on the section
// the page belongs to. An account's 'server' page needs the account's id, and Back from it leads to that account.
// 'meetings' opens the overview on Meetings & Voice, which took the place of its page.
// state: with view 'agents' and an agent's id, the state the chat panel showed for that agent, so Set up can put the
// keyboard in the right place before this page's own status check answers.
// section: the overview's section to show, when it opens on the overview.
export function openSettings(ctx, { view, id = null, state = null, section: startSection = null } = {}) {
  const page = document.createElement('div');
  page.className = 'page settings';
  document.getElementById('overlays').appendChild(page);
  const start = view === 'meetings' ? null : view;
  const stack = !start ? ['main'] : start === 'server' ? ['main', 'account', 'server'] : ['main', start];
  // The section the overview shows: the one asked for, else the one of the page opened, else General. A page drawn
  // later makes its own section the one Back returns to (render()).
  let section = (startSection && sectionOf(startSection)) || (view && sectionOf(view)) || 'general';
  let params = id ? { id } : {};
  // Set up {name} in the chat panel opens the agents page on that agent's card, once (revealAgent()).
  let revealing = start === 'agents' && id ? { id, state } : null;
  // What the update check found (main's updates.js), and how far its download got (installer.js; null where this
  // install can't update itself), for the Check now row.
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
  // Download progress changes only the value; a finished download also brings the Restart row.
  const showUpdates = (state) => {
    const was = download() && download().status;
    updates = state;
    if ((download() && download().status) !== was) return render();
    const value = page.querySelector('[data-a="updates-check"] .value');
    if (value) value.textContent = updatesValue();
  };
  // While the pairing code shows: what the dialog does with the phone events from main (paired, expired, burned).
  let pairWatch = null;
  // The test notification row: whether this system offers Rukoo notifications at all (main's
  // Notification.isSupported()), and what the last test came to (desktop.js testNotice), or testing while one is on its
  // way. Whether the system allows them can't be asked, so the test is how to find out.
  const notices = { supported: null, test: null, testing: false };
  // Whether the server of the Rukoo account has team chat (chatState().available, contract 3.1): its notifications
  // row shows only then.
  let chatOn = false;
  // This copy's version, for the release notes row (main's appInfo).
  let appVersion = null;
  const noticesDesc = () => {
    const r = notices.test;
    if (notices.testing) return t('settings.general.testNotificationSending');
    if ((r && r.result === 'unavailable') || notices.supported === false) return t('settings.general.notificationsUnavailable');
    if (r && r.result === 'sent') return t('settings.general.testNotificationSent');
    if (r && r.result === 'failed') return r.error ? t('settings.general.testNotificationFailedReason', { reason: r.error }) : t('settings.general.testNotificationFailed');
    return t('settings.general.testNotificationHelp');
  };

  // Live status (sync times, errors) matters on the overview pages; forms must not be reset under the user.
  const unsubscribe = window.mail.on(({ type, payload }) => {
    // A phone paired, fetched the export, was removed, or was seen: the dialog, the Rukoo for Android page and its row
    // on the overview follow.
    if (type === 'agent' && payload && payload.kind === 'phone') {
      if (pairWatch) pairWatch(payload);
      if ((stack[stack.length - 1] === 'phone' || stack[stack.length - 1] === 'main') && agentState) refreshPhone();
    }
    const view = stack[stack.length - 1];
    if (type === 'updated' && (view === 'main' || view === 'account' || view === 'tabs')) setTimeout(render, 80);
    // Team chat came or went on the server: the What Rukoo shows page and the overview follow which tabs there are.
    if (type === 'chat' && payload && payload.kind === 'state' && payload.state && (view === 'tabs' || view === 'main') && Boolean(payload.state.available) !== chatOn) {
      setTimeout(render, 0);
    }
    // Agent status changes only touch the status lines, never the fields you are typing in.
    if (type === 'agent' && payload && payload.kind === 'agents' && (view === 'agents' || view === 'main') && agentState) {
      agentState.status = payload.status || agentState.status;
      showAgentStatuses(view);
    }
    // Zoom keys and the wheel work with Settings open; only the zoom row changes.
    if (type === 'zoom') showZoom(payload);
    if (type === 'updates' && view === 'main') showUpdates(payload);
    if (type === 'account') account.onStatus(payload);
    if (type === 'categories') categoriesPage.onState(payload);
    // The booking page's state from main: the page and the overview follow it, forms keep what is typed.
    if (type === 'booking') bookingPage.onState(payload);
    if (type === 'video') videoPage.onState(payload);
    if (type === 'categories-progress') categoriesPage.onActivity(payload);
    // Rukoo Voice connected, left or started a meeting: the Meetings row and page say so.
    if (type === 'meeting' && payload && payload.kind === 'state') meetingPage.onState(payload.state);
  });

  // Below 820px the rail runs across the top (styles.css); its tab list says which way the arrow keys go.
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
    // Team chat holds the Join dialog of a sign-up with an invitation link until Settings is gone (chat.js).
    document.dispatchEvent(new Event('rukoo:settings-closed'));
  };
  // Team chat on screen: the Chat tab of the title bar's modes, once the server's info has it (after a sign-up with an
  // invitation link, contract 5.10). It may take a moment to show.
  const showChat = async () => {
    for (let i = 0; i < 50; i++) {
      const tab = document.querySelector('.titlebar-modes [data-mode="chat"]');
      if (tab) {
        if (tab.getAttribute('aria-selected') !== 'true') tab.click();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const back = () => {
    if (stack.length > 1) {
      stack.pop();
      render();
    } else close();
  };
  const go = (name, p = {}) => {
    stack.push(name);
    params = p;
    render();
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && !document.querySelector('.scrim')) {
      e.stopPropagation();
      back();
    }
  };
  document.addEventListener('keydown', onKey, true);

  // value: the setting's current value, at the row's end in quieter text.
  // preview: markup shown under the description, such as a signature as it will be sent.
  // disabled: a switch that can't change now, such as the last tab that shows.
  // toggle: the row is a switch. The button that takes the focus carries the role and its state, so a screen reader
  // hears it as a switch with the row's text for its name; the drawn switch beside it is only the picture of it.
  // chevron: a row that opens a page or a choice ends in one; switches, dangerous actions and rows that act at once
  // don't. The pages beside this file draw their rows with this helper too, so the rows that act at once are named
  // here (IMMEDIATE); chevron: true or false overrides it.
  // cue: for a row that acts at once, what it does, drawn like a small button at its end (the whole row is the button).
  // trail: an icon at the end instead of the chevron, such as popOut for a row that opens the browser.
  const row = ({ title, desc, value, preview, action, toggle, sep, cls = '', lead = '', disabled = false, chevron, cue, trail }) => {
    const arrow = chevron ?? (Boolean(action) && toggle === undefined && !cls.includes('danger') && !disabled && !IMMEDIATE.test(action));
    return `
    <button class="row ${cls}" ${action ? `data-a="${action}"` : ''}${toggle !== undefined ? ` role="switch" aria-checked="${Boolean(toggle)}"` : ''}${disabled ? ' disabled' : ''}>
      ${lead}
      <div class="text"><div class="title ${cls.includes('danger') ? 'danger' : ''}">${title}</div>
      ${desc ? `<div class="desc">${desc}</div>` : ''}${preview || ''}</div>
      ${value ? `<span class="value">${value}</span>` : ''}${cue ? `<span class="row-cue" aria-hidden="true">${cue}</span>` : ''}
      ${arrow || trail ? `<span class="row-chevron" aria-hidden="true">${icons[trail || 'chevronRight']}</span>` : ''}
      ${toggle !== undefined ? `${sep ? '<span class="switch-sep"></span>' : ''}<span class="switch ${toggle ? 'on' : ''}" aria-hidden="true"></span>` : ''}
    </button>`;
  };

  // Marks the default account in the overview and the default address on the sender addresses page.
  const defaultBadge = () => `<span class="default-badge">${esc(t('settings.account.defaultBadge'))}</span>`;
  // An account's first letter in its color, in the overview and on the Signatures page.
  const accountAvatar = (a) => `<div class="avatar small" style="--accent:${esc(a.color)}">${esc((a.name || a.email).trim()[0] || '?').toUpperCase()}</div>`;

  // The Rukoo account's pages (rukoo-account.js).
  // Inbox categories (categories-settings.js); the account's privacy page says when Jev is on.
  const categoriesPage = categoryPages({ row, go, rerender: () => render(), current: () => stack[stack.length - 1] });
  const account = accountPages({
    row,
    go,
    back,
    close: () => close(),
    showChat: () => showChat(),
    rerender: () => render(),
    current: () => stack[stack.length - 1],
    promptDialog,
    jevOn: () => categoriesPage.jevOn()
  });
  // Settings > Calendar (calendar-settings.js) and Settings > Booking page (booking-settings.js), which also draws the
  // booking link rows beside the signature rows.
  const calendarPage = calendarSettingsPages({ row, go, rerender: () => render(), current: () => stack[stack.length - 1] });
  const bookingPage = bookingPages({ row, go, back, rerender: () => render(), current: () => stack[stack.length - 1], promptDialog });
  // Settings > Meetings & Voice (meeting-settings.js): Rukoo Voice and what Rukoo does during a meeting.
  const meetingPage = meetingSettingsPages({ row, rerender: () => render(), current: () => stack[stack.length - 1] });
  // Settings > Video meetings (video-settings.js), beside the booking page.
  const videoPage = videoPages({ row, go, rerender: () => render(), current: () => stack[stack.length - 1], promptDialog });
  // A redraw of the screen already showing keeps its scroll position on the pages with calendar, booking and signature
  // rows: the booking page changes while it is open, and a switch or a saved signature near the bottom shouldn't send
  // the page back to the top.
  // Another page, another section of the overview, or the booking page's setup becoming the page, starts at the top.
  const scrollKept = { key: null, top: 0 };
  const scrollKey = (view) => {
    const kept = view === 'main' || view === 'account' || view === 'signatures' || CALENDAR_VIEWS.includes(view) || BOOKING_VIEWS.includes(view);
    if (!kept) return null;
    if (view === 'main') return `main:${section}`;
    return BOOKING_VIEWS.includes(view) ? bookingPage.screen() : `${view}:${params.id || ''}`;
  };
  function keepScroll(view) {
    const scroller = page.querySelector('.page-scroll');
    const key = scroller ? scrollKey(view) : null;
    if (key && key === scrollKept.key && scrollKept.top > 0) {
      const top = scrollKept.top;
      scroller.scrollTop = top;
      // Rows that fill in just after the redraw can still make the page long enough.
      if (scroller.scrollTop < top) requestAnimationFrame(() => scroller.isConnected && (scroller.scrollTop = top));
    } else scrollKept.top = 0;
    scrollKept.key = key;
    // The overview's key follows the section on show (showSection()).
    const current = () => (view === 'main' ? scrollKey('main') : key);
    if (key) scroller.addEventListener('scroll', () => scrollKept.key === current() && (scrollKept.top = scroller.scrollTop), { passive: true });
  }

  // Shows one section of the overview, without a redraw: every section is drawn, the others hidden. focus: put the
  // keyboard on its tab, after the arrow keys moved along the rail.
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
  // The rail's keys, as in any tab list: Up and Down, or Left and Right where the rail runs across in a narrow window,
  // move to the section before or after, Home and End to the first and the last.
  function onRailKey(e) {
    const tab = e.target.closest && e.target.closest('.settings-tab');
    if (!tab) return;
    const ids = SECTIONS.map((x) => x.id);
    const i = ids.indexOf(tab.dataset.section);
    const step = (narrow.matches ? { ArrowRight: 1, ArrowLeft: -1 } : { ArrowDown: 1, ArrowUp: -1 })[e.key];
    let next = null;
    if (step) next = ids[(i + step + ids.length) % ids.length];
    else if (e.key === 'Home') next = ids[0];
    else if (e.key === 'End') next = ids[ids.length - 1];
    if (!next) return;
    e.preventDefault();
    showSection(next, { focus: true });
  }
  page.addEventListener('keydown', onRailKey);

  // The general signature's value and preview: the signature as it will be sent, or None.
  const generalSignatureFields = (s) => {
    const html = signatureHtml(s.signature, s.signatureHtml);
    return { value: html ? '' : esc(t('common.values.none')), preview: html && signaturePreview(html) };
  };
  // What an account sends under its mail: its own signature (own: what the value says then), None, or the general
  // one, which the value names.
  const accountSignatureFields = (a, s, own = '') => {
    if (usesGeneralSignature(a)) {
      const html = signatureHtml(s.signature, s.signatureHtml);
      return {
        value: esc(html ? t('settings.signature.usesGeneral') : t('settings.signature.generalValue', { signature: t('common.values.noneLower') })),
        preview: html && signaturePreview(html)
      };
    }
    const html = accountSignatureHtml(a, s);
    return { value: html ? own : esc(t('common.values.none')), preview: html && signaturePreview(html) };
  };
  // An account's row on its own page, and on its sender addresses page with a title that says which addresses send it.
  const accountSignatureRow = (a, s, title = esc(t('settings.general.signature'))) =>
    row({ title, ...accountSignatureFields(a, s), action: `acc-signature:${encodeURIComponent(a.id)}` });

  // A static row, because the reset button can't sit inside a row button.
  const zoomRow = (level) => `
    <div class="row static" data-zoom>
      <div class="text"><div class="title">${esc(t('settings.general.zoom'))}</div>
        <div class="desc">${esc(t(window.mail.platform === 'darwin' ? 'settings.general.macZoomHelp' : 'settings.general.zoomHelp'))}</div></div>
      <span class="value" data-zoom-value>${esc(t('settings.general.zoomValue', { percent: level }))}</span>
      <button class="btn sm secondary" data-a="zoom-reset" ${level === 100 ? 'disabled' : ''}>${esc(t('settings.general.zoomReset'))}</button>
    </div>`;
  const showZoom = (level) => {
    const value = page.querySelector('[data-zoom-value]');
    if (!value || typeof level !== 'number') return;
    value.textContent = t('settings.general.zoomValue', { percent: level });
    page.querySelector('[data-a="zoom-reset"]').disabled = level === 100;
  };

  // Which app opens mailto: links: { available, app, rukoo } from main, or null until the desktop has answered.
  let mailtoState = null;
  const mailtoKey = (kind) => {
    const platform = mailtoState?.platform || (mailtoState?.linux ? 'linux' : window.mail.platform);
    const prefix = platform === 'darwin' ? 'mailtoMac' : platform === 'linux' ? 'mailtoLinux' : 'mailto';
    return `settings.general.${prefix}${kind}`;
  };
  const mailtoValue = () => {
    if (!mailtoState) return '';
    if (!mailtoState.available) return t(mailtoKey('Unavailable'));
    if (mailtoState.rukoo) return t('settings.general.mailtoRukoo');
    return mailtoState.app ? t('settings.general.mailtoHandler', { app: mailtoState.app }) : t('settings.general.mailtoNone');
  };
  const mailtoDisabled = () => !mailtoState || !mailtoState.available || mailtoState.rukoo;
  // A static row like the zoom row. The page draws with the last answer; showMailto() fills in the new one.
  const mailtoRow = () => `
    <div class="row static" data-mailto>
      <div class="text"><div class="title">${esc(t('settings.general.mailto'))}</div>
        <div class="desc" data-mailto-help>${esc(t(mailtoKey('Help')))}</div>
        <div class="value" data-mailto-value>${esc(mailtoValue())}</div></div>
      <button class="btn sm secondary" data-a="mailto-use" ${mailtoDisabled() ? 'disabled' : ''}>${esc(t('settings.general.mailtoUse'))}</button>
    </div>`;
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
  // Coming back from desktop settings shows the current default handler.
  window.addEventListener('focus', showMailto);

  // Open when you sign in: { available, on, approval, platform } from main, which reads it from the system each time,
  // so a login item someone turned off in the system's own settings shows off here. null until main has answered.
  let loginState = null;
  const loadLogin = () =>
    api('openAtLoginState')
      .then((next) => (loginState = next))
      .catch(() => null);
  // The wording follows the system main plays (loginState.platform), which a test can set.
  const loginPlatform = () => (loginState && loginState.platform) || window.mail.platform;
  const loginKey = (kind) => `settings.general.openAtLogin${loginPlatform() === 'darwin' ? 'Mac' : ''}${kind}`;
  // A switch where this copy of Rukoo may register itself; elsewhere a static row that says why it can't. Linux has
  // no switch: the desktop's own startup settings start Rukoo there.
  const loginRow = () => {
    const title = esc(t(loginKey('')));
    const help = esc(t(loginKey('Help')));
    if (loginState && !loginState.available) {
      const linux = loginPlatform() === 'linux';
      return `<div class="row static" data-login>
        <div class="text"><div class="title">${title}</div>${linux ? '' : `<div class="desc">${help}</div>`}
        <div class="value">${esc(t(linux ? 'settings.general.openAtLoginLinux' : loginKey('Unavailable')))}</div></div>
      </div>`;
    }
    // macOS keeps a login item waiting until the person allows it under Login Items, also after they turned it off
    // there. It is registered, so the switch is on and turning it off removes it. The way to allow it takes the place
    // of the help line, which wraps where a value line would be cut off.
    const waiting = Boolean(loginState && loginState.approval);
    const desc = waiting ? esc(t('settings.general.openAtLoginMacApproval')) : help;
    return row({ title, desc, action: 'open-at-login', toggle: Boolean(loginState && (loginState.on || waiting)) });
  };
  // Draws the row again with what the system has now, keeping the keyboard on it. focus: the switch was just used, and
  // was disabled meanwhile, which took the focus away.
  const showLogin = async (opts) => {
    if (!(await loadLogin())) return;
    const old = page.querySelector('[data-a="open-at-login"], [data-login]');
    if (!old) return;
    const focused = (opts && opts.focus === true) || old === document.activeElement;
    old.outerHTML = loginRow();
    if (focused) page.querySelector('[data-a="open-at-login"]')?.focus({ preventScroll: true });
  };
  window.addEventListener('focus', showLogin);

  // ----- agents -----

  // { config, status } as shown on the agents page; config never holds secrets.
  let agentState = null;
  // Per agent with a secret (clark, openclaw): whether its field is open for a new one.
  let keyEditing = {};
  // The config is local and quick. Status can wait on the network (an offline Hermes server takes seconds),
  // so pages draw with the last known status and refreshAgentStatus() fills it in afterwards.
  const loadAgents = () =>
    api('agentConfig')
      .then((config) => ({ config, status: (agentState && agentState.status) || null }))
      .catch(() => null);
  // The overview's Connected agents row: the agents that are turned on, by name, and how many of them can take a
  // message now. The count waits for the status check (refreshAgentStatus()).
  const connectedIds = () => allAgentIds(agentState.config).filter((id) => agentConf(agentState.config, id).enabled !== false);
  const connectedDesc = () => {
    const names = connectedIds().map((id) => agentName(agentState.config, id));
    return names.length ? new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(names) : t('settings.agents.connectedOff');
  };
  const connectedValue = () => {
    if (!agentState.status) return '';
    const ready = connectedIds().filter((id) => agentStateOf(agentState.status, id) === 'ready').length;
    return t('settings.agents.connectedReady', { count: ready });
  };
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
    if (value && !el) {
      el = document.createElement('span');
      el.className = 'value';
      connected.querySelector('.text').after(el);
    }
    if (el) el.textContent = value;
  };
  const refreshAgentStatus = (view) =>
    api('agentStatus')
      .then((status) => {
        if (!agentState || stack[stack.length - 1] !== view) return;
        agentState.status = status;
        showAgentStatuses(view);
      })
      .catch(() => {});
  // The agent's name appears in several labels; this span lets a rename update them in place.
  const nameSpan = (id) => `<span data-agent-name="${id}">${esc(agentName(agentState.config, id))}</span>`;

  const statusRow = (id) => `
    <div class="row static agent-status" data-agent-status="${id}">
      <span class="agent-dot" aria-hidden="true"></span>
      <div class="text"><div class="title"></div><div class="desc agent-detail"></div></div>
      ${id === 'clark' || id === 'openclaw' || isCustom(id)
        ? `<button class="btn sm secondary" data-a="agent-test:${id}" data-i18n="settings.agents.testConnection">${esc(t('settings.agents.testConnection'))}</button>`
        : `<button class="btn sm secondary" data-a="agent-test:${id}" data-i18n="settings.agents.test">${esc(t('settings.agents.test'))}</button>`}
    </div>`;
  function showAgentStatus(id, override) {
    const el = page.querySelector(`[data-agent-status="${id}"]`);
    if (!el || !agentState) return;
    const s = override || (agentState.status && agentState.status[id]) || {};
    const state = override && override.testing ? 'testing' : agentStateOf(agentState.status, id);
    el.querySelector('.agent-dot').dataset.state = state === 'testing' ? 'starting' : agentDot(state);
    el.querySelector('.title').textContent = state === 'testing' ? t('settings.agents.testing') : t(`agent.status.${state}`);
    el.querySelector('.agent-detail').textContent = state === 'testing' ? '' : String(s.detail || '');
    el.querySelector('button').disabled = state === 'testing';
    if (id === agentState.config.defaultAgent) showDefaultAgent();
  }

  // The Default agent row: the agent and its status ("Hermes · Not set up"), so a person sees why a new chat starts on
  // another agent while it can't take a message (agent/pick.js). Until the status is in, the name alone.
  const defaultAgentText = () => {
    const c = agentState.config;
    const state = agentStateOf(agentState.status, c.defaultAgent);
    if (state === 'starting') return agentName(c, c.defaultAgent);
    return t('settings.agents.defaultValue', { name: agentName(c, c.defaultAgent), status: t(`agent.status.${state}`) });
  };
  function showDefaultAgent() {
    const el = page.querySelector('[data-agent-default]');
    if (el && agentState) el.textContent = defaultAgentText();
  }

  // Scrolls the agents page to an agent's card and puts the keyboard in what its state needs (agent/pick.js
  // setupTarget()): the Use switch of an agent that is turned off, Replace for a saved key it refused, the program path
  // of one that isn't installed, else its first empty field. The state is this page's own once its status check
  // answered, else the one the panel showed (shown): the reveal runs on the first draw, before that check is back.
  function revealAgent(id, shown) {
    const status = page.querySelector(`[data-agent-status="${CSS.escape(id)}"]`);
    const card = status && status.closest('.agent-card');
    if (!card) return;
    const title = card.previousElementSibling;
    (title && title.classList.contains('settings-group-title') ? title : card).scrollIntoView({ block: 'start' });
    const known = agentStateOf(agentState.status, id);
    const state = known === 'starting' && shown ? shown : known;
    const controls = {
      url: card.querySelector(`[data-agent-field="${CSS.escape(`${id}.url`)}"]`),
      key: card.querySelector(`[data-agent-key="${CSS.escape(id)}"]`),
      exe: card.querySelector(`[data-agent-field="${CSS.escape(`${id}.exe`)}"]`),
      replace: card.querySelector(`[data-a="${CSS.escape(`agent-key-replace:${id}`)}"]`),
      enabled: card.querySelector(`[data-a="${CSS.escape(`agent-enabled:${id}`)}"]`)
    };
    const fields = { replace: Boolean(controls.replace) };
    for (const k of ['url', 'key', 'exe']) if (controls[k]) fields[k] = { empty: !controls[k].value };
    const target = controls[setupTarget({ state, enabled: agentConf(agentState.config, id).enabled !== false, fields })];
    if (target) target.focus({ preventScroll: true });
  }

  const agentField = (id, key, label, value, placeholder) =>
    `<label>${esc(label)}<input type="text" data-agent-field="${id}.${key}" value="${esc(value || '')}" placeholder="${esc(placeholder || '')}" spellcheck="false" autocomplete="off"/></label>`;
  // Where the program was found, when main says so; otherwise what it looks for.
  const exeHint = (id, exe) => {
    const detail = String((agentState.status && agentState.status[id] && agentState.status[id].detail) || '');
    const found = agentState.config[id].detectedExe || (/[\\/].+\.exe$/i.test(detail) ? detail : '');
    return found || t('settings.agents.exeHint', { exe });
  };
  // The secret's labels: Hermes has an API key, OpenClaw a gateway token (or password).
  const KEY_TEXT = {
    clark: { label: 'settings.agents.key', placeholder: 'settings.agents.keyPlaceholder', saved: 'settings.agents.keySaved', save: 'settings.agents.keySave', show: 'settings.agents.keyShow', hide: 'settings.agents.keyHide', stored: 'settings.agents.keyStored' },
    openclaw: { label: 'settings.agents.token', placeholder: 'settings.agents.tokenPlaceholder', saved: 'settings.agents.tokenSaved', save: 'settings.agents.tokenSave', show: 'settings.agents.tokenShow', hide: 'settings.agents.tokenHide', stored: 'settings.agents.tokenStored' }
  };
  const keyText = (id) => KEY_TEXT[isCustom(id) ? 'clark' : id];
  const keyHtml = (id) => {
    const k = keyText(id);
    const saved = agentConf(agentState.config, id).hasKey;
    if (saved && !keyEditing[id]) {
      return `<div class="agent-key"><span class="agent-key-label">${esc(t(k.label))}</span>
        <span class="agent-key-saved">${icons.check}<span>${esc(t(k.saved))}</span></span>
        <button class="link-btn" data-a="agent-key-replace:${id}">${esc(t('settings.agents.keyReplace'))}</button></div>`;
    }
    return `<label>${esc(t(k.label))}<span class="pw"><input type="password" data-agent-key="${id}" autocomplete="off" spellcheck="false" placeholder="${esc(t(k.placeholder))}"/><button class="icon-btn sm" data-a="agent-key-reveal:${id}" title="${esc(t(k.show))}">${icons.eye}</button></span></label>
      <div class="agent-key-actions"><button class="btn sm" data-a="agent-key-save:${id}">${esc(t(k.save))}</button>${saved ? `<button class="link-btn" data-a="agent-key-cancel:${id}">${esc(t('common.actions.cancel'))}</button>` : ''}</div>`;
  };
  // Main's note about its listeners, such as a port it couldn't get, comes as a code with its details (noteText() in
  // hub.js), worded here in the interface's language. Main's noTailscale has no wording: without a Tailscale address
  // the row itself says so (settings.agents.noAddress).
  const NOTE_KEYS = {
    mcpFailed: 'settings.agents.note.mcpFailed',
    localPortInUse: 'settings.agents.note.localPortInUse',
    listenFailed: 'settings.agents.note.listenFailed',
    listenFailedHost: 'settings.agents.note.listenFailedHost',
    remotePortInUse: 'settings.agents.note.remotePortInUse'
  };
  const remoteNote = (mcp) => {
    const key = mcp.note && NOTE_KEYS[mcp.note.code];
    return key ? t(key, mcp.note) : '';
  };
  const withNote = (url, note) => (note ? `${url}<span class="agent-note">${esc(note)}</span>` : url);
  // The address a remote agent or the phone uses, once Rukoo listens there. With an address but no listener (it
  // couldn't open, or is still opening), the row says so, and main's note under it says why.
  const listenerLine = (path) => {
    const { mcp = {} } = agentState.config;
    if (!mcp.address) return esc(t('settings.agents.noAddress'));
    if (!mcp.remotePort) return esc(t('settings.agents.notListening', { address: mcp.address }));
    return esc(`http://${mcp.address}:${mcp.remotePort}${path}`);
  };

  // The port the remote listener really got (it moves when the chosen one is taken), the same as in the
  // copied Hermes setup, with main's note about the move. Clark signs in with the API key, so without one it can't.
  const remoteDesc = () => {
    const { mcp = {}, clark = {} } = agentState.config;
    const url = mcp.address ? esc(`http://${mcp.address}:${mcp.remotePort || mcp.port || mcp.localPort}/mcp`) : esc(t('settings.agents.noAddress'));
    return withNote(url, mcp.remote && !clark.hasKey ? t('settings.agents.remoteNeedsKey', { name: agentName(agentState.config, 'clark') }) : remoteNote(mcp));
  };

  // The OpenClaw card's remote row: off, what it is for; on, the address a remote gateway uses (the Tailscale
  // listener's real port, as in the copied setup), with main's note. OpenClaw's token comes from the gateway token.
  const openclawRemoteDesc = () => {
    const { mcp = {}, openclaw = {} } = agentState.config;
    if (!openclaw.remote) return esc(t('settings.agents.openclawRemoteHelp'));
    return withNote(listenerLine('/mcp'), !openclaw.hasKey ? t('settings.agents.openclawRemoteNeedsToken') : remoteNote(mcp));
  };
  // A custom agent's remote row, as OpenClaw's: off, what it is for; on, the address the agent uses.
  const customRemoteDesc = (id) => {
    const { mcp = {} } = agentState.config;
    const x = customOf(agentState.config, id) || {};
    if (!x.remote) return esc(t('settings.agents.customRemoteHelp', { name: x.name || '' }));
    return withNote(listenerLine('/mcp'), remoteNote(mcp));
  };
  // Which setup the copy row puts on the clipboard (a token line and a command): for this computer, or for the
  // gateway's computer.
  const openclawCopyDesc = () => t(agentState.config.openclaw.remote ? 'settings.agents.copyOpenClawRemoteHelp' : 'settings.agents.copyOpenClawHelp');
  // Both cards show the Tailscale listener; a toggle on one can open or close it for the other.
  const showAddresses = () => {
    page.querySelectorAll('[data-custom-address]').forEach((el) => (el.innerHTML = customRemoteDesc(el.dataset.customAddress)));
    const hermes = page.querySelector('[data-agent-address]');
    if (hermes) hermes.innerHTML = remoteDesc();
    const openclaw = page.querySelector('[data-openclaw-address]');
    if (openclaw) openclaw.innerHTML = openclawRemoteDesc();
    const copy = page.querySelector('[data-a="agent-copy-openclaw"] .desc');
    if (copy) copy.textContent = openclawCopyDesc();
    const phone = page.querySelector('[data-phone-address]');
    if (phone) phone.innerHTML = phoneDesc();
  };

  // The Phone group. On: the address a phone pairs with (the Tailscale listener's real port), with main's note.
  const phoneDesc = () => {
    const { mcp = {}, phone = {} } = agentState.config;
    if (!phone.enabled) return esc(t('settings.phone.hostHelp'));
    return withNote(listenerLine(''), remoteNote(mcp));
  };
  const phoneSeen = (p) =>
    [p.lastSeenAt ? t('settings.phone.lastSeen', { date: numericDate(p.lastSeenAt), time: hhmm(p.lastSeenAt) }) : t('settings.phone.neverSeen'), p.exportOpen ? t('settings.phone.exportPending') : '']
      .filter(Boolean)
      .join(' · ');
  const phoneRows = () => {
    const phone = agentState.config.phone || { enabled: false, pairings: [] };
    return `${row({ title: esc(t('settings.phone.host')), desc: `<span data-phone-address>${phoneDesc()}</span>`, action: 'agent-phone', toggle: Boolean(phone.enabled) })}
      ${(phone.pairings || [])
        .map((p) => row({ title: esc(p.name), desc: esc(phoneSeen(p)), action: `agent-phone-manage:${esc(p.id)}`, lead: `<span class="phone-ic">${icons.phone}</span>`, cls: 'indent' }))
        .join('')}
      ${row({ title: esc(t('settings.phone.pair')), desc: esc(t('settings.phone.pairHelp')), action: 'agent-phone-pair', lead: `<span class="add-ic">${icons.plus}</span>`, cls: 'indent' })}`;
  };
  // The overview's Rukoo for Android row: off, on, or how many phones are paired.
  const phoneValue = () => {
    const phone = agentState.config.phone || { enabled: false, pairings: [] };
    if (!phone.enabled) return t('common.values.off');
    const count = (phone.pairings || []).length;
    return count ? t('settings.phone.rowPaired', { count }) : t('common.values.on');
  };
  async function refreshPhone() {
    try {
      agentState.config = await api('agentConfig');
    } catch (_) {
      return;
    }
    const card = page.querySelector('[data-phone-card]');
    if (card) card.innerHTML = phoneRows();
    const value = page.querySelector('[data-a="phone"] .value');
    if (value) value.textContent = phoneValue();
    showAddresses();
  }

  // The code, this computer's address and the time left. Resolves {name} once the phone paired, null otherwise.
  function pairDialog(shown) {
    let timer = null;
    return dialog({
      title: t('settings.phone.pairTitle'),
      buttons: [{ get label() { return t('common.actions.cancel'); }, value: null }],
      render(body, done) {
        body.innerHTML = `<p>${esc(t('settings.phone.pairSteps'))}</p>
          <dl class="phone-pair">
            <dt>${esc(t('settings.phone.address'))}</dt><dd class="phone-pair-address">${esc(shown.url)}</dd>
            <dt>${esc(t('settings.phone.code'))}</dt><dd class="phone-pair-code" data-phone-code>${esc(shown.code)}</dd>
          </dl>
          <p class="phone-pair-time" data-phone-time aria-live="polite"></p>
          ${shown.allowExport ? `<p class="phone-pair-note">${esc(t('settings.phone.pairExportNote'))}</p>` : ''}`;
        const time = body.querySelector('[data-phone-time]');
        // The code no longer works: say why, and Cancel becomes Close.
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
          else if (p.event === 'burned') end(t('settings.phone.pairBurned'));
          else if (p.event === 'expired') end(t('settings.phone.pairExpired'));
        };
      }
    }).finally(() => {
      clearInterval(timer);
      pairWatch = null;
    });
  }

  async function pairPhone() {
    const choice = await choiceDialog(t('settings.phone.pair'), [
      { value: 'export', label: t('settings.phone.pairWithExport'), hint: t('settings.phone.pairWithExportHint') },
      { value: 'only', label: t('settings.phone.pairOnly'), hint: t('settings.phone.pairOnlyHint') }
    ], null, { stacked: true });
    if (!choice) return;
    let shown;
    try {
      shown = await api('agentPhonePair', { allowExport: choice === 'export' });
    } catch (err) {
      await refreshPhone();
      return toast(err.message === 'not-configured' ? t('settings.phone.noListener') : err.message, 6000);
    }
    // Pairing turns the switch on.
    await refreshPhone();
    const paired = await pairDialog(shown);
    if (paired) toast(t('settings.phone.paired', { name: paired.name }), 4000);
    else api('agentPhonePairCancel').catch(() => {});
    refreshPhone();
  }

  async function managePhone(id) {
    const p = ((agentState.config.phone && agentState.config.phone.pairings) || []).find((x) => x.id === id);
    if (!p) return;
    const choice = await choiceDialog(p.name, [
      { value: 'export', label: t('settings.phone.exportAgain'), hint: t('settings.phone.pairWithExportHint') },
      { value: 'remove', label: t('settings.phone.remove') }
    ], null, { stacked: true });
    if (choice === 'export') {
      try {
        await api('agentPhoneAllowExport', id);
        toast(t('settings.phone.exportOpen'), 5000);
      } catch (err) {
        toast(err.message, 5000);
      }
      return refreshPhone();
    }
    if (choice !== 'remove') return;
    if (!(await confirmDialog(t('settings.phone.remove'), t('settings.phone.removeConfirm', { name: p.name }), t('settings.phone.removeOk'), true))) return;
    try {
      await api('agentPhoneUnpair', id);
      toast(t('settings.phone.removed', { name: p.name }), 4000);
    } catch (err) {
      toast(err.message, 5000);
    }
    return refreshPhone();
  }

  function agentsHtml() {
    const c = agentState.config;
    const accessRow = (id) => row({ title: t('settings.agents.access'), value: esc(labelOf(ACCESS, c[id].access)), action: `agent-access:${id}` });
    // The product beside the name ("Clark  Hermes Agent"), unless they are the same word.
    const head = (id) =>
      `<div class="settings-group-title agent-group">${nameSpan(id)}${productOf(c, id) !== agentName(c, id) ? `<span class="agent-product">${esc(productOf(c, id))}</span>` : ''}</div>`;
    // A custom agent's card: the server, its key and model, Rukoo's tools for it, and Remove.
    const customCard = (x) => {
      const id = x.id;
      const placeholder = x.preset === 'booper' ? 'http://100.64.0.1:8662' : x.protocol === 'openai' ? 'http://127.0.0.1:8000' : 'http://100.64.0.1:8642';
      return `${head(id)}
      <div class="card agent-card" data-custom-card="${id}">
        ${statusRow(id)}
        ${row({ title: t('settings.agents.enabled', { name: nameSpan(id) }), action: `agent-enabled:${id}`, toggle: x.enabled !== false })}
        <div class="form agent-form">
          ${agentField(id, 'name', t('settings.agents.name'), x.name, t(`settings.agents.preset.${x.preset}`))}
          ${agentField(id, 'url', t('settings.agents.url'), x.url, placeholder)}
          <div class="agent-key-box" data-agent-key-box="${id}">${keyHtml(id)}</div>
          ${agentField(id, 'model', t('settings.agents.model'), x.model, t('settings.agents.optional'))}
        </div>
        ${x.protocol === 'openai' ? row({ title: t('settings.agents.customHistory'), desc: esc(t('settings.agents.customHistoryHelp')), action: `agent-custom-history:${id}`, toggle: x.history !== false }) : ''}
        ${row({ title: t('settings.agents.customRemote', { name: nameSpan(id) }), desc: `<span data-custom-address="${id}">${customRemoteDesc(id)}</span>`, action: `agent-custom-remote:${id}`, toggle: Boolean(x.remote) })}
        ${row({ title: t('settings.agents.customCopy', { name: nameSpan(id) }), desc: esc(t(x.preset === 'booper' ? 'settings.agents.copyBooperHelp' : 'settings.agents.copyCustomHelp', { name: x.name })), action: `agent-copy-custom:${id}` })}
        ${row({ title: t('settings.agents.customRemove', { name: nameSpan(id) }), action: `agent-custom-remove:${id}`, cls: 'danger' })}
      </div>`;
    };
    return `
      <p class="settings-intro" data-i18n="settings.agents.help">${esc(t('settings.agents.help'))}</p>
      ${head('clark')}
      <div class="card agent-card">
        ${statusRow('clark')}
        ${row({ title: t('settings.agents.enabled', { name: nameSpan('clark') }), action: 'agent-enabled:clark', toggle: c.clark.enabled !== false })}
        <div class="form agent-form">
          ${agentField('clark', 'name', t('settings.agents.name'), c.clark.name, 'Hermes')}
          ${agentField('clark', 'url', t('settings.agents.url'), c.clark.url, 'http://100.64.0.1:8642')}
          <div class="agent-key-box" data-agent-key-box="clark">${keyHtml('clark')}</div>
          ${agentField('clark', 'model', t('settings.agents.model'), c.clark.model, t('settings.agents.optional'))}
        </div>
        ${row({ title: t('settings.agents.remote', { name: nameSpan('clark') }), desc: `<span data-agent-address>${remoteDesc()}</span>`, action: 'agent-remote', toggle: Boolean(c.mcp && c.mcp.remote) })}
        ${row({ title: t('settings.agents.copySetup'), desc: t('settings.agents.copySetupHelp', { name: nameSpan('clark') }), action: 'agent-copy-setup' })}
      </div>
      ${head('claude')}
      <div class="card agent-card">
        ${statusRow('claude')}
        ${row({ title: t('settings.agents.enabled', { name: 'Claude' }), action: 'agent-enabled:claude', toggle: c.claude.enabled !== false })}
        <div class="form agent-form">
          ${agentField('claude', 'exe', t('settings.agents.exe'), c.claude.exe, exeHint('claude', 'claude.exe'))}
          ${agentField('claude', 'configDir', t('settings.agents.configDir'), c.claude.configDir, t('settings.agents.configDirHint'))}
          ${agentField('claude', 'model', t('settings.agents.model'), c.claude.model, t('settings.agents.modelHint', { example: 'opus' }))}
        </div>
        ${accessRow('claude')}
      </div>
      ${head('codex')}
      <div class="card agent-card">
        ${statusRow('codex')}
        ${row({ title: t('settings.agents.enabled', { name: 'Codex' }), action: 'agent-enabled:codex', toggle: c.codex.enabled !== false })}
        <div class="form agent-form">
          ${agentField('codex', 'exe', t('settings.agents.exe'), c.codex.exe, exeHint('codex', 'codex.exe'))}
          ${agentField('codex', 'model', t('settings.agents.model'), c.codex.model, t('settings.agents.optional'))}
        </div>
        ${accessRow('codex')}
      </div>
      ${head('openclaw')}
      <div class="card agent-card">
        ${statusRow('openclaw')}
        ${row({ title: t('settings.agents.enabled', { name: 'OpenClaw' }), action: 'agent-enabled:openclaw', toggle: c.openclaw.enabled !== false })}
        <div class="form agent-form">
          ${agentField('openclaw', 'url', t('settings.agents.gatewayUrl'), c.openclaw.url, 'http://127.0.0.1:18789')}
          <div class="agent-key-box" data-agent-key-box="openclaw">${keyHtml('openclaw')}</div>
          ${agentField('openclaw', 'agent', t('settings.agents.openclawAgent'), c.openclaw.agent, t('settings.agents.openclawAgentHint'))}
          ${agentField('openclaw', 'model', t('settings.agents.model'), c.openclaw.model, t('settings.agents.modelHint', { example: 'openai/gpt-5.4' }))}
        </div>
        ${row({ title: t('settings.agents.openclawRemote'), desc: `<span data-openclaw-address>${openclawRemoteDesc()}</span>`, action: 'agent-openclaw-remote', toggle: Boolean(c.openclaw.remote) })}
        ${row({ title: t('settings.agents.copyOpenClaw'), desc: esc(openclawCopyDesc()), action: 'agent-copy-openclaw' })}
      </div>
      ${(c.custom || []).map(customCard).join('')}
      <div class="card agent-card">
        ${row({ title: esc(t('settings.agents.customAdd')), desc: esc(t('settings.agents.customAddHelp')), action: 'agent-custom-add', lead: `<span class="add-ic">${icons.plus}</span>` })}
      </div>`;
  }

  // The overview's Agents & phone section: what every chat starts with, then the agents and the phone. The agents'
  // own settings are on the Connected agents page, the phone's on Rukoo for Android.
  function agentsSectionHtml() {
    if (!agentState) return `<div class="card">${row({ title: esc(t('settings.agents.connected')), desc: esc(t('settings.agents.unavailable')), action: 'agents' })}</div>`;
    const c = agentState.config;
    const connected = connectedValue();
    return `
      <div class="settings-group-title">${esc(t('settings.groups.chats'))}</div>
      <div class="card">
        ${row({ title: t('settings.agents.default'), desc: t('settings.agents.defaultHelp'), value: `<span data-agent-default>${esc(defaultAgentText())}</span>`, action: 'agent-default' })}
        ${row({ title: t('settings.agents.permission'), desc: t('settings.agents.permissionHelp'), value: `<span data-agent-permission>${esc(labelOf(PERMISSION, c.permission))}</span>`, action: 'agent-permission' })}
        ${row({ title: t('settings.agents.shortcuts'), desc: t('settings.agents.shortcutsHelp'), action: 'agent-shortcuts' })}
      </div>
      <div class="settings-group-title">${esc(t('settings.groups.connections'))}</div>
      <div class="card">
        ${row({ title: esc(t('settings.agents.connected')), desc: esc(connectedDesc()), value: connected ? esc(connected) : '', action: 'agents' })}
        ${row({ title: esc(t('settings.phone.rowTitle')), desc: esc(t('settings.phone.rowHelp')), value: esc(phoneValue()), action: 'phone' })}
      </div>`;
  }

  // ----- shortcuts -----

  // The quick actions of the chat panel, as the user arranged them (actions.js shortcutList).
  const shortcuts = () => shortcutList(agentState && agentState.config.shortcuts);
  const shortcutRow = (s, i, list) => {
    const label = esc(s.label);
    const desc = [`/${esc(s.key)}`, esc(shortcutWhen(s)), !s.custom && (s.edited.label || s.edited.prompt) ? esc(t('settings.shortcuts.edited')) : ''].filter(Boolean).join(' · ');
    return `<div class="row static shortcut-row ${s.hidden ? 'is-hidden' : ''}" data-shortcut="${esc(s.key)}">
      <button class="shortcut-main" data-a="sc-edit:${esc(s.key)}" title="${esc(t('settings.shortcuts.editTitle'))}">
        <span class="shortcut-lead">${panelIcon(s.icon, 16).outerHTML}</span>
        <div class="text"><div class="title">${label}</div><div class="desc">${desc}</div></div>
      </button>
      <button class="icon-btn sm" data-a="sc-up:${esc(s.key)}" aria-label="${esc(t('settings.shortcuts.moveUp', { name: s.label }))}" title="${esc(t('settings.shortcuts.moveUp', { name: s.label }))}" ${i === 0 ? 'disabled' : ''}>${icons.up}</button>
      <button class="icon-btn sm" data-a="sc-down:${esc(s.key)}" aria-label="${esc(t('settings.shortcuts.moveDown', { name: s.label }))}" title="${esc(t('settings.shortcuts.moveDown', { name: s.label }))}" ${i === list.length - 1 ? 'disabled' : ''}>${icons.down}</button>
      <button class="shortcut-switch" data-a="sc-show:${esc(s.key)}" role="switch" aria-checked="${!s.hidden}" aria-label="${esc(t('settings.shortcuts.show', { name: s.label }))}" title="${esc(t('settings.shortcuts.show', { name: s.label }))}"><span class="switch ${s.hidden ? '' : 'on'}"></span></button>
    </div>`;
  };
  const shortcutRows = () => {
    const list = shortcuts();
    return `${list.map((s, i) => shortcutRow(s, i, list)).join('')}
      ${row({ title: t('settings.shortcuts.add'), action: 'sc-add', lead: `<span class="add-ic">${icons.plus}</span>`, cls: 'indent' })}`;
  };
  function shortcutsHtml() {
    return `
      <p class="settings-intro">${esc(t('settings.shortcuts.help'))}</p>
      <div class="card shortcut-card" data-shortcuts>${shortcutRows()}</div>
      <div class="settings-group-title"></div>
      <div class="card">${row({ title: t('settings.shortcuts.reset'), desc: t('settings.shortcuts.resetHelp'), action: 'sc-reset' })}</div>`;
  }
  // Saves the list and draws the rows again in place, so the page keeps its scroll; focus: the control to give the
  // focus back to, as a data-a value (a move button that is now disabled hands it to the other one).
  async function saveShortcuts(list, focus) {
    if (!(await updateAgents({ shortcuts: storedShortcuts(list) }))) return false;
    const card = page.querySelector('[data-shortcuts]');
    if (!card) return true;
    card.innerHTML = shortcutRows();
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
      case 'sc-show':
        if (!s) return;
        s.hidden = !s.hidden;
        return saveShortcuts(list, action);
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
      case 'sc-reset': {
        const ok = await confirmDialog(t('settings.shortcuts.resetTitle'), t('settings.shortcuts.resetConfirm'), t('settings.shortcuts.resetOk'));
        if (!ok) return;
        if (await updateAgents({ shortcuts: null })) {
          const card = page.querySelector('[data-shortcuts]');
          if (card) card.innerHTML = shortcutRows();
          toast(t('settings.shortcuts.resetDone'), 2400);
        }
        return;
      }
    }
  }

  // Saves a patch and reads the config back, so the page shows what main accepted.
  async function updateAgents(patch) {
    try {
      await api('agentUpdateConfig', patch);
      agentState.config = await api('agentConfig');
      return true;
    } catch (err) {
      toast(err.message, 5000);
      return false;
    }
  }
  // A switch row's state changes in place: the drawn switch, and the row's own aria-checked (row()).
  const flip = (b, on) => {
    b.querySelector('.switch').classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  };

  async function testAgent(id) {
    showAgentStatus(id, { testing: true });
    try {
      const result = await api('agentTest', id);
      agentState.status = { ...(agentState.status || {}), [id]: result };
    } catch (err) {
      agentState.status = { ...(agentState.status || {}), [id]: { state: 'unknown', detail: err.message } };
    }
    showAgentStatus(id);
  }

  async function agentAction(action, b) {
    if (!agentState) return;
    const [name, id] = action.split(':');
    const c = agentState.config;
    switch (name) {
      case 'agent-shortcuts':
        return go('shortcuts');
      case 'agent-default': {
        const v = await choiceDialog(t('settings.agents.default'), allAgentIds(c).map((x) => ({ value: x, label: agentName(c, x), hint: productOf(c, x) })), c.defaultAgent);
        if (v && (await updateAgents({ defaultAgent: v }))) showDefaultAgent();
        return;
      }
      case 'agent-permission': {
        const v = await choiceDialog(t('settings.agents.permission'), PERMISSION, c.permission, { stacked: true });
        // The overview can redraw while the choice is open (a settings change from main), so the value is looked up again.
        const el = v && (await updateAgents({ permission: v })) && page.querySelector('[data-agent-permission]');
        if (el) el.textContent = labelOf(PERMISSION, agentState.config.permission);
        return;
      }
      case 'agent-enabled':
        if (await updateAgents(agentPatch(id, { enabled: agentConf(c, id).enabled === false }))) {
          flip(b, agentConf(agentState.config, id).enabled !== false);
          if (isCustom(id)) showAddresses();
        }
        return;
      case 'agent-custom-add': {
        const preset = await choiceDialog(
          t('settings.agents.customAdd'),
          CUSTOM_PRESETS.map((x) => ({ value: x, label: t(`settings.agents.preset.${x}`), hint: t(`settings.agents.presetHint.${x}`) })),
          null,
          { stacked: true }
        );
        if (!preset) return;
        try {
          await api('agentAddCustom', preset);
        } catch (err) {
          return toast(err.message, 5000);
        }
        return render();
      }
      case 'agent-custom-remove': {
        const x = customOf(c, id);
        if (!x) return;
        if (!(await confirmDialog(t('settings.agents.customRemove', { name: x.name }), t('settings.agents.customRemoveConfirm', { name: x.name }), t('settings.agents.customRemoveOk'), true))) return;
        try {
          await api('agentRemoveCustom', id);
        } catch (err) {
          return toast(err.message, 5000);
        }
        toast(t('settings.agents.customRemoved', { name: x.name }), 4000);
        return render();
      }
      case 'agent-custom-remote':
        if (await updateAgents(agentPatch(id, { remote: !agentConf(c, id).remote }))) {
          flip(b, Boolean(agentConf(agentState.config, id).remote));
          showAddresses();
        }
        return;
      case 'agent-custom-history':
        if (await updateAgents(agentPatch(id, { history: agentConf(c, id).history === false }))) flip(b, agentConf(agentState.config, id).history !== false);
        return;
      case 'agent-copy-custom': {
        const x = agentConf(c, id);
        if (x.remote && !(c.mcp && c.mcp.address && c.mcp.remotePort)) return toast(t('settings.agents.openclawNoListener'), 6000);
        try {
          const copied = await api('agentCopyCustomSetup', id);
          toast(copied && copied.remote ? t('settings.agents.copiedCustomRemote', { name: x.name, url: copied.url }) : t('settings.agents.copiedCustom', { name: x.name }), 8000);
        } catch (err) {
          toast(err.message, 5000);
        }
        return;
      }
      case 'agent-access': {
        const v = await choiceDialog(t('settings.agents.access'), ACCESS, c[id].access);
        if (v && (await updateAgents({ [id]: { access: v } }))) b.querySelector('.value').textContent = labelOf(ACCESS, v);
        return;
      }
      case 'agent-remote':
        if (await updateAgents({ mcp: { remote: !(c.mcp && c.mcp.remote) } })) {
          flip(b, Boolean(agentState.config.mcp.remote));
          showAddresses();
        }
        return;
      case 'agent-phone':
        if (await updateAgents({ phone: { enabled: !(c.phone && c.phone.enabled) } })) {
          flip(b, Boolean(agentState.config.phone.enabled));
          showAddresses();
        }
        return;
      case 'agent-phone-pair':
        return pairPhone();
      case 'agent-phone-manage':
        return managePhone(id);
      case 'agent-openclaw-remote':
        if (await updateAgents({ openclaw: { remote: !c.openclaw.remote } })) {
          flip(b, Boolean(agentState.config.openclaw.remote));
          showAddresses();
        }
        return;
      case 'agent-test':
        return testAgent(id);
      case 'agent-copy-setup':
        try {
          await api('agentCopyHermesSetup');
          toast(t('settings.agents.copied', { name: agentName(c, 'clark') }), 6000);
        } catch (err) {
          toast(err.message, 5000);
        }
        return;
      case 'agent-copy-openclaw':
        if (!c.openclaw.hasKey) return toast(t('settings.agents.tokenFirst'), 5000);
        if (c.openclaw.remote && !(c.mcp && c.mcp.address && c.mcp.remotePort)) return toast(t('settings.agents.openclawNoListener'), 6000);
        try {
          const copied = await api('agentCopyOpenClawSetup');
          toast(copied && copied.remote ? t('settings.agents.copiedOpenClawRemote', { url: copied.url }) : t('settings.agents.copiedOpenClaw'), 8000);
        } catch (err) {
          toast(err.message, 5000);
        }
        return;
      case 'agent-key-replace':
      case 'agent-key-cancel':
        keyEditing[id] = name === 'agent-key-replace';
        page.querySelector(`[data-agent-key-box="${id}"]`).innerHTML = keyHtml(id);
        page.querySelector(`[data-agent-key="${id}"]`)?.focus();
        return;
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
        try {
          await api('agentSetSecret', id, value);
          agentState.config = await api('agentConfig');
        } catch (err) {
          return toast(err.message, 5000);
        }
        keyEditing[id] = false;
        page.querySelector(`[data-agent-key-box="${id}"]`).innerHTML = keyHtml(id);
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
    if (!(await updateAgents(agentPatch(id, { [key]: value })))) {
      input.value = agentConf(agentState.config, id)[key] || '';
      return;
    }
    input.value = agentConf(agentState.config, id)[key] || '';
    toast(t('settings.agents.saved'), 1400);
    // A custom agent's heading shows its kind beside a name of the user's own, so it is drawn again.
    if (isCustom(id) && key === 'name') return render();
    if ((id === 'clark' || isCustom(id)) && key === 'name') {
      page.querySelectorAll(`[data-agent-name="${id}"]`).forEach((el) => (el.textContent = agentName(agentState.config, id)));
      showDefaultAgent();
    }
    if (key === 'url' || key === 'exe' || (id === 'openclaw' && key === 'agent')) testAgent(id);
  }

  page.addEventListener('change', (e) => {
    const input = e.target.closest && e.target.closest('[data-agent-field]');
    if (input) saveAgentField(input);
  });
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
    const view = stack[stack.length - 1];
    // Back from this page shows its section of the overview.
    if (view !== 'main') section = sectionOf(view) || section;
    let title = t('settings.title');
    let body = '';
    // The overview's sections, each { id, html }, drawn beside the rail.
    let sections = null;
    const agentsView = view === 'main' || view === 'agents' || view === 'shortcuts' || view === 'phone';
    // What a page needs from main, asked for at once so a redraw takes one round trip, not three.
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
      view === 'main' || view === 'tabs'
        ? api('chatState')
            .then((c) => (chatOn = Boolean(c && c.available)))
            .catch(() => (chatOn = false))
        : null,
    ]);
    if (stack[stack.length - 1] !== view) return;
    if (agentsView) agentState = agents;
    updates = updatesState;

    if (view === 'main') {
      const accounts = state.accounts
        .map((a) => {
          const status = a.syncing
            ? t('mailbox.sync.syncing')
            : a.error
              ? `<span class="error">${esc(a.error)}</span>`
              : a.lastSync
                ? t('settings.account.lastSync', { date: numericDate(a.lastSync), time: hhmm(a.lastSync) })
                : t('mailbox.sync.never');
          // A button that opens the account; the default one has a badge, the others a button that makes them the
          // default. Two buttons side by side, because a button can't sit inside the row's own.
          const side = a.isDefault
            ? ''
            : `<button class="btn sm secondary" data-a="acc-make-default:${esc(a.id)}" aria-describedby="acc-email-${esc(a.id)}">${esc(t('settings.accounts.makeDefault'))}</button>`;
          return `<div class="row static indent acc-row">
            <button class="acc-main" data-a="account:${esc(a.id)}">
              ${accountAvatar(a)}
              <div class="text"><div class="title acc-title"><span class="acc-email" id="acc-email-${esc(a.id)}">${esc(a.email)}</span>${a.isDefault ? defaultBadge() : ''}</div>
              <div class="desc">${status}</div></div>
            </button>${side}
          </div>`;
        })
        .join('');
      const group = (key) => `<div class="settings-group-title">${esc(t(key))}</div>`;
      const card = (rows) => `<div class="card">${rows}</div>`;
      const mac = window.mail.platform === 'darwin';
      // Someone without a mail account who turned Mail off (team chat only) isn't asked to add one: Accounts leaves
      // its email accounts out, and the Tabs row brings Mail back, whose tab then offers to add an account.
      const mailGroup = state.accounts.length || !(s.hiddenModes || []).includes('mail');
      // What Rukoo shows: the tabs that show now, by their names (modes.js visibleModes).
      const tabNames = new Intl.ListFormat(getLocale(), { style: 'short', type: 'unit' }).format(
        visibleModes(s.hiddenModes || [], chatOn, state.accounts.length > 0).map((m) => t(MODE_LABELS[m]))
      );
      // Where the update check gets its releases: on the installs that can replace themselves, it downloads them too
      // (main's installer.js). Until main has answered, the shorter promise.
      const updatesHelp = t(updates && updates.install ? 'settings.updates.helpDownloads' : 'settings.updates.helpNotify');
      const count = (key, list) => esc(t(key, { count: (list || []).length }));
      sections = [
        {
          id: 'general',
          html: `
            ${group('settings.groups.workspace')}
            ${card(`
              ${row({ title: t('settings.general.tabs'), desc: t('settings.general.tabsHelp'), value: esc(tabNames), action: 'tabs' })}
              ${row({ title: esc(t('whatsNew.settingsRow')), desc: esc(t('whatsNew.settingsHelp')), action: 'categories-guide' })}`)}
            ${group('settings.groups.appearance')}
            ${card(`
              ${row({ title: t('settings.general.language'), value: esc(languages.find((language) => language.code === s.language)?.name || 'English'), action: 'language' })}
              ${row({ title: t('settings.general.theme'), value: esc(labelOf(THEMES, s.theme)), action: 'theme' })}
              ${zoomRow(s.zoomLevel)}`)}
            ${group('settings.groups.desktop')}
            ${card(`
              ${row({ title: t(mac ? 'settings.general.macMenuBarIcon' : 'settings.general.closeToTray'), desc: t(mac ? 'settings.general.macMenuBarIconHelp' : 'settings.general.closeToTrayHelp'), action: 'toggle:closeToTray', toggle: mac ? s.closeToTray || s.minimizeToTray : s.closeToTray })}
              ${row({ title: t(mac ? 'settings.general.macMinimize' : 'settings.general.minimizeToTray'), desc: t(mac ? 'settings.general.macMinimizeHelp' : 'settings.general.minimizeToTrayHelp'), action: 'toggle:minimizeToTray', toggle: s.minimizeToTray })}
              ${loginRow()}
              ${row({ title: t('settings.keyboard.title'), desc: t('settings.keyboard.rowHelp'), value: esc(SCHEME_NAMES[s.keymap] || SCHEME_NAMES.rukoo), action: 'keyboard' })}`)}`
        },
        {
          id: 'accounts',
          html: `
            ${group('settings.rukoo.title')}
            ${card(`
              ${account.rowHtml()}
              ${row({ title: esc(t('settings.rukoo.privacy')), desc: esc(t('settings.rukoo.privacyHelp')), action: 'rukoo-go:rukoo-privacy' })}`)}
            ${
              mailGroup
                ? `${group('settings.groups.emailAccounts')}
            ${card(`${accounts}
              ${row({ title: t('settings.accounts.add'), action: 'add', cls: 'indent', lead: `<span class="add-ic">${icons.plus}</span>` })}`)}`
                : ''
            }`
        },
        {
          id: 'mail',
          html: `
            ${group('settings.groups.reading')}
            ${card(`
              ${categoriesPage.rowHtml()}
              ${row({ title: t('settings.general.folders'), desc: t('settings.general.foldersHelp'), action: 'folders' })}
              ${row({ title: t('settings.general.density'), value: esc(labelOf(DENSITY, s.density)), action: 'density' })}
              ${row({ title: t('settings.general.stackSenders'), desc: t('settings.general.stackSendersHelp'), action: 'toggle:stackSenders', toggle: s.stackSenders === true })}
              ${row({ title: t('settings.general.darkEmails'), desc: t('settings.general.darkEmailsHelp'), action: 'toggle:darkEmails', toggle: s.darkEmails })}
              ${row({ title: t('settings.general.fit'), desc: t('settings.general.fitHelp'), action: 'toggle:fitContent', toggle: s.fitContent })}
              ${row({ title: t('settings.general.logos'), desc: t('settings.general.logosHelp'), action: 'toggle:senderLogos', toggle: s.senderLogos !== false })}`)}
            ${group('settings.groups.writing')}
            ${card(`
              ${row({ title: esc(t('settings.signatures.title')), desc: esc(t('settings.signatures.rowHelp')), action: 'signatures' })}
              ${row({ title: t('settings.general.undoSend'), desc: t('settings.general.undoSendHelp'), value: esc(labelOf(UNDO_SEND, Number(s.undoSend))), action: 'undo-send' })}
              ${mailtoRow()}`)}
            ${group('settings.groups.actions')}
            ${card(`
              ${row({ title: t('settings.swipe.title'), desc: t('settings.swipe.rowHelp'), action: 'swipe' })}
              ${row({ title: esc(t('mailbox.folders.vip')), desc: t('settings.general.vipHelp'), value: count('settings.vip.count', s.vips), action: 'vips' })}
              ${row({ title: t('settings.general.spam'), desc: t('settings.general.spamHelp'), value: count('settings.spam.count', s.spam), action: 'spam' })}
              ${row({ title: t('settings.general.sync'), value: esc(labelOf(INTERVALS, Number(s.syncInterval))), action: 'interval' })}`)}`
        },
        {
          id: 'calendar',
          html: card(`${calendarPage.rowHtml()}${bookingPage.rowHtml()}${videoPage.rowHtml()}`)
        },
        { id: 'meetings', html: meetingPage.sectionHtml(s) },
        { id: 'agents', html: agentsSectionHtml() },
        {
          id: 'notifications',
          html: `
            ${card(`
              ${row({ title: t('settings.general.notifications'), desc: t('settings.general.notificationsHelp'), action: 'toggle:notifications', toggle: s.notifications })}
              ${row({ title: t('settings.general.newMailSound'), desc: t('settings.general.newMailSoundHelp'), action: 'toggle:newMailSound', toggle: s.newMailSound === true })}
              ${chatOn ? row({ title: t('settings.general.chatNotifications'), desc: t('settings.general.chatNotificationsHelp'), action: 'toggle:chatNotifications', toggle: s.chatNotifications !== false }) : ''}
              ${row({ title: t('settings.general.badge'), value: esc(labelOf(BADGES, s.badge)), action: 'badge' })}`)}
            <div class="settings-group-title"></div>
            ${card(row({ title: t('settings.general.testNotification'), desc: esc(noticesDesc()), action: 'notify-test', cue: esc(t('settings.general.testNotificationCue')) }))}`
        },
        {
          id: 'about',
          html: `
            ${group('settings.groups.updates')}
            ${card(`
              ${row({ title: t('settings.updates.title'), desc: esc(updatesHelp), action: 'toggle:checkUpdates', toggle: s.checkUpdates !== false })}
              ${row({ title: t('settings.updates.channel'), value: esc(labelOf(CHANNELS, (updates && updates.channel) || s.updateChannel)), action: 'updates-channel' })}
              ${row({ title: t('settings.updates.checkNow'), value: esc(updatesValue()), action: 'updates-check', cue: esc(t('settings.updates.checkNowCue')) })}
              ${download() && download().status === 'ready' ? row({ title: t('settings.updates.restart'), desc: t('settings.updates.restartHelp'), action: 'updates-install' }) : ''}`)}
            ${group('settings.groups.about')}
            ${card(`
              ${row({ title: t('settings.about.title'), desc: t('settings.about.help'), action: 'about' })}
              ${row({ title: t('settings.about.releaseNotes'), desc: appVersion ? esc(t('settings.about.releaseNotesHelp', { version: appVersion })) : '', action: 'release-notes', trail: 'popOut' })}`)}`
        }
      ];
    }

    if (view === 'account') {
      const a = state.accounts.find((x) => x.id === params.id);
      if (!a) return back();
      title = a.email;
      // First on the page: whether new emails start from this account, or the way to make it so.
      const defaultRow = a.isDefault
        ? `<div class="row static" data-default-account><div class="text"><div class="title">${esc(t('settings.account.isDefault'))}</div><div class="desc">${esc(t('settings.account.makeDefaultHelp'))}</div></div></div>`
        : row({ title: t('settings.account.makeDefault'), desc: t('settings.account.makeDefaultHelp'), action: 'acc-default' });
      // The signature and the booking link under it come after the addresses that send them.
      const accountFooterRow = bookingPage.accountFooterRow(a, s);
      body = `
        <div class="settings-group-title" data-i18n="settings.groups.account">${esc(t('settings.groups.account'))}</div>
        <div class="card">
          ${defaultRow}
          ${row({ title: t('settings.account.name'), value: esc(a.name || ''), action: 'acc-name' })}
          ${row({ title: t('settings.account.color'), value: labelOf(COLORS, a.color), action: 'acc-color' })}
          ${row({ title: t('settings.account.from'), value: esc(a.defaultFrom), action: 'acc-from' })}
          ${row({ title: t('settings.account.identities'), desc: a.identities.length > 1 ? t('settings.aliases.count', { count: a.identities.length - 1 }) : t('settings.account.noAliases'), action: 'acc-aliases' })}
          ${accountSignatureRow(a, s)}
          ${accountFooterRow}
          ${row({ title: t('settings.account.sync'), desc: a.lastSync ? t('settings.account.lastSync', { date: numericDate(a.lastSync), time: hhmm(a.lastSync) }) : '', action: 'acc-sync' })}
          ${a.provider === 'google' && s && state.googleAvailable ? row({ title: a.auth === 'oauth2' ? t('settings.account.googleReauth') : t('settings.account.googleSwitch'), desc: a.auth === 'oauth2' ? t('settings.account.googleReauthHelp') : t('settings.account.googleSwitchHelp'), action: 'acc-google' }) : ''}
          ${a.type === 'imap' ? row({ title: t('settings.account.server'), desc: [a.imap.host, a.smtp.host, a.caldav && hostOf(a.caldav.url)].filter(Boolean).map(esc).join(' / '), action: 'acc-server' }) : ''}
        </div>
        <div class="settings-group-title"></div>
        <div class="card">${row({ title: t('settings.account.remove'), action: 'acc-remove', cls: 'danger' })}</div>`;
    }

    if (view === 'server') {
      const a = state.accounts.find((x) => x.id === params.id);
      if (!a) return back();
      title = t('settings.account.server');
      // Who emails the invitations when the user adds guests on this calendar server. Guests can only be added where
      // the server does; servers say so in their DAV header, and some get it wrong. Shown once a server is set.
      const invites = a.caldavInvites || '';
      const invitesHtml =
        a.auth !== 'oauth2' && a.caldav
          ? `<label data-i18n="settings.server.invites">${esc(t('settings.server.invites'))}<select name="caldavInvites">${[
              ['', 'settings.server.invitesAuto'],
              ['provider', 'settings.server.invitesProvider'],
              ['none', 'settings.server.invitesNone']
            ]
              .map(([value, key]) => `<option value="${value}" data-i18n="${key}"${value === invites ? ' selected' : ''}>${esc(t(key))}</option>`)
              .join('')}</select>
          <span class="field-help" data-i18n="settings.server.invitesHelp">${esc(t('settings.server.invitesHelp'))}</span></label>`
          : '';
      // What the server itself says, from the calendars Rukoo read last, goes with the first option.
      if (invitesHtml && !invites) {
        api('calendarList')
          .then((list) => {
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
      body = `<div class="card"><form class="form" data-form="server">
        <label data-i18n="setup.fields.username">${esc(t('setup.fields.username'))}<input type="text" name="user" value="${esc(a.imap.user || a.email)}"/></label>
        ${a.auth === 'oauth2' ? '' : `<label data-i18n="setup.fields.password">${esc(t('setup.fields.password'))}<input type="password" name="password" data-i18n-placeholder="settings.server.passwordHint" placeholder="${esc(t('settings.server.passwordHint'))}"/></label>`}
        <div class="two"><label data-i18n="setup.fields.imap">${esc(t('setup.fields.imap'))}<input type="text" name="imapHost" value="${esc(a.imap.host)}"/></label>
          <label data-i18n="setup.fields.port">${esc(t('setup.fields.port'))}<input type="number" name="imapPort" value="${a.imap.port}"/></label>
          <label class="inline"><input type="checkbox" name="imapSecure" ${a.imap.secure ? 'checked' : ''}/> SSL/TLS</label></div>
        <div class="two"><label data-i18n="setup.fields.smtp">${esc(t('setup.fields.smtp'))}<input type="text" name="smtpHost" value="${esc(a.smtp.host)}"/></label>
          <label data-i18n="setup.fields.port">${esc(t('setup.fields.port'))}<input type="number" name="smtpPort" value="${a.smtp.port}"/></label>
          <label class="inline"><input type="checkbox" name="smtpSecure" ${a.smtp.secure ? 'checked' : ''}/> SSL/TLS</label></div>
        ${
          a.auth === 'oauth2'
            ? ''
            : `<label data-i18n="settings.server.caldav">${esc(t('settings.server.caldav'))}<input type="text" name="caldavUrl" value="${esc(a.caldav ? a.caldav.url : '')}" spellcheck="false" data-i18n-placeholder="settings.server.caldavPlaceholder" placeholder="${esc(t('settings.server.caldavPlaceholder'))}"/>
          <span class="field-help" data-i18n="settings.server.caldavHelp">${esc(t('settings.server.caldavHelp'))}</span></label>`
        }
        ${invitesHtml}
        <div class="error" data-error></div>
        <div><button class="btn" type="submit" data-i18n="common.actions.save">${esc(t('common.actions.save'))}</button></div>
      </form></div>`;
    }

    if (view === 'aliases') {
      const a = state.accounts.find((x) => x.id === params.id);
      if (!a) return back();
      title = t('settings.account.identities');
      // Under the addresses: the signature all of them send, since an account has one for all its addresses.
      const sentFrom = a.identities.length > 1 ? t('settings.aliases.signatureAll', { count: a.identities.length }) : t('settings.aliases.signatureOne');
      body = `
        <div class="settings-group-title" data-i18n="settings.aliases.sendAs">${esc(t('settings.aliases.sendAs'))}</div>
        <div class="card">
          ${a.identities
            .map((i) =>
              row({
                title: `<span class="acc-title"><span class="acc-email">${esc(i.address)}</span>${i.address === a.defaultFrom ? defaultBadge() : ''}</span>`,
                desc: i.primary ? t('settings.aliases.primary') : t('settings.aliases.manageHint'),
                action: i.primary ? `alias-default:${encodeURIComponent(i.address)}` : `alias:${encodeURIComponent(i.address)}`
              })
            )
            .join('')}
          ${row({ title: t('settings.aliases.add'), action: 'alias-add', lead: `<span class="add-ic">${icons.plus}</span>`, cls: 'indent' })}
          ${a.auth === 'oauth2' ? row({ title: t('settings.aliases.fetch'), desc: t('settings.aliases.fetchHelp'), action: 'alias-gmail' }) : ''}
        </div>
        <p class="settings-text" data-i18n="settings.aliases.help">${esc(t('settings.aliases.help'))}</p>
        <div class="settings-group-title" data-i18n="settings.general.signature">${esc(t('settings.general.signature'))}</div>
        <div class="card">${accountSignatureRow(a, s, esc(sentFrom))}</div>`;
    }

    if (view === 'signatures') {
      title = t('settings.signatures.title');
      // Each account with the addresses it sends from and what goes under their mail; an account without a signature
      // of its own shows the general one.
      const list = new Intl.ListFormat(getLocale(), { type: 'conjunction' });
      const accountRows = state.accounts
        .map((a) => {
          const aliases = a.identities.filter((i) => !i.primary && i.address !== a.email).map((i) => i.address);
          return row({
            title: `<span class="acc-title"><span class="acc-email">${esc(a.email)}</span>${a.isDefault ? defaultBadge() : ''}</span>`,
            desc: aliases.length ? esc(t('settings.signatures.aliases', { addresses: list.format(aliases) })) : '',
            ...accountSignatureFields(a, s, esc(t('settings.signatures.own'))),
            action: `acc-signature:${encodeURIComponent(a.id)}`,
            cls: 'indent sig-account',
            lead: accountAvatar(a)
          });
        })
        .join('');
      body = `
        <div class="card">
          ${row({ title: esc(t('settings.signatures.general')), desc: esc(t('settings.signatures.generalHelp')), ...generalSignatureFields(s), action: 'signature' })}
          ${bookingPage.footerRow(s)}
        </div>
        <div class="settings-group-title" data-i18n="settings.groups.accounts">${esc(t('settings.groups.accounts'))}</div>
        <div class="card">${accountRows}</div>`;
    }

    if (view === 'folders') {
      title = t('settings.general.folders');
      const hidden = new Set(s.hiddenViews || []);
      const folderRows = state.accounts.flatMap((a) =>
        a.folders.filter((f) => !f.role).map((f) => [`folder:${f.path}`, `${f.name} (${a.email})`])
      );
      body = `<div class="settings-group-title" data-i18n="settings.folders.show">${esc(t('settings.folders.show'))}</div><div class="card">${[...hideableViews(), ...folderRows]
        .map(([id, label]) => row({ title: esc(label), action: `hide:${id}`, toggle: !hidden.has(id) }))
        .join('')}</div>`;
    }

    // A switch per mode, showing whether its tab shows now (modes.js visibleModes). Chat's switch is here while team
    // chat is available, or while it is turned off, so it can come back. The last tab that shows can't go.
    if (view === 'tabs') {
      title = t('settings.general.tabs');
      const hidden = s.hiddenModes || [];
      // Mail, Calendar and Meet need a mail account; without one, Chat is the tab that stays (modes.js).
      const hasMail = state.accounts.length > 0;
      const shown = visibleModes(hidden, chatOn, hasMail);
      const rows = MODES.filter((m) => m !== 'chat' || chatOn || hidden.includes('chat')).map((m) => {
        const on = m === 'chat' && !chatOn ? !hidden.includes('chat') : shown.includes(m);
        // A mode that shows although it is turned off stands in for the others (visibleModes), and canHide counts it as
        // on: its switch is locked only while it is the one mode left that can be used.
        const locked = on && !canHide(hidden, m, chatOn, hasMail);
        const lockedWhy = m === 'chat' && !hasMail ? 'settings.modes.chatNeeded' : 'settings.modes.lastOn';
        const desc = locked ? t(lockedWhy) : m === 'chat' && !chatOn ? t('settings.modes.chatAway') : '';
        return row({ title: esc(t(MODE_LABELS[m])), desc: esc(desc), action: `mode:${m}`, toggle: on, disabled: locked });
      });
      body = `<div class="settings-group-title" data-i18n="settings.modes.show">${esc(t('settings.modes.show'))}</div>
        <div class="card" data-modes>${rows.join('')}</div>
        <p class="settings-text" data-i18n="settings.modes.help">${esc(t('settings.modes.help'))}</p>`;
    }

    if (view === 'spam' || view === 'vips') {
      const key = view === 'spam' ? 'spam' : 'vips';
      title = view === 'spam' ? t('settings.general.spam') : t('mailbox.folders.vip');
      const list = s[key] || [];
      body = `<div class="card">
        ${row({ title: t('common.actions.add'), action: `list-add:${key}`, lead: `<span class="add-ic">${icons.plus}</span>`, cls: 'indent' })}
        ${list.map((addr) => row({ title: esc(addr), desc: t('settings.addresses.removeHint'), action: `list-remove:${key}:${encodeURIComponent(addr)}` })).join('')}
      </div>
      ${list.length ? '' : `<p class="empty">${view === 'spam' ? t('settings.spam.empty') : t('settings.vip.empty')}</p>`}`;
    }

    if (view === 'agents') {
      title = t('settings.agents.connected');
      keyEditing = {};
      body = agentState ? agentsHtml() : `<p class="empty">${esc(t('settings.agents.unavailable'))}</p>`;
    }

    if (view === 'phone') {
      title = t('settings.phone.rowTitle');
      body = agentState
        ? `<p class="settings-intro">${esc(t('settings.phone.intro'))}</p>
          <div class="card agent-card" data-phone-card>${phoneRows()}</div>`
        : `<p class="empty">${esc(t('settings.agents.unavailable'))}</p>`;
    }

    if (view === 'keyboard') {
      title = t('settings.keyboard.title');
      const scheme = s.keymap || 'rukoo';
      const sample = (id) => ['archive', 'reply', 'star'].map((a) => `${t(`settings.keyboard.actions.${a}`)}: ${keyLabel(a, id)}`).join(' · ');
      const keys = (a) => bindings(a, scheme).map((b) => `<kbd>${esc(display(b))}</kbd>`).join('<span class="kbd-or"></span>');
      body = `
        <p class="settings-text">${esc(t('settings.keyboard.intro'))}</p>
        <div class="card">${SCHEMES.map((id) =>
          row({ title: esc(SCHEME_NAMES[id]), desc: esc(sample(id)), action: `keymap:${id}`, lead: `<span class="radio ${id === scheme ? 'on' : ''}" aria-hidden="true"></span>` })
        ).join('')}</div>
        <div class="settings-group-title">${esc(t('settings.keyboard.list', { scheme: SCHEME_NAMES[scheme] }))}</div>
        <div class="card">${KEY_ACTIONS.filter((a) => bindings(a, scheme).length)
          .map((a) => `<div class="row static"><div class="text"><div class="title">${esc(t(`settings.keyboard.actions.${a}`))}</div></div><span class="keys">${keys(a)}</span></div>`)
          .join('')}</div>
        <p class="settings-text">${esc(t('settings.keyboard.fixed'))}</p>`;
    }

    if (view === 'swipe') {
      title = t('settings.swipe.title');
      const quick = s.quickActions || [];
      body = `
        <div class="card">
          ${row({ title: t('settings.swipe.touch'), desc: t('settings.swipe.touchHelp'), action: 'toggle:swipeActions', toggle: s.swipeActions })}
          ${s.swipeActions ? row({ title: t('settings.swipe.right'), value: esc(t(`settings.actions.${s.swipeRight}`)), action: 'swipe-right' }) : ''}
          ${s.swipeActions ? row({ title: t('settings.swipe.left'), value: esc(t(`settings.actions.${s.swipeLeft}`)), action: 'swipe-left' }) : ''}
        </div>
        <div class="settings-group-title">${esc(t('settings.swipe.quick'))}</div>
        <div class="card">${QUICK.map((id) => row({ title: esc(t(`settings.actions.${id}`)), action: `quick:${id}`, toggle: quick.includes(id) })).join('')}</div>
        <p class="settings-text">${esc(t('settings.swipe.quickHelp'))}</p>`;
    }

    if (view === 'shortcuts') {
      title = t('settings.shortcuts.title');
      body = agentState ? shortcutsHtml() : `<p class="empty">${esc(t('settings.agents.unavailable'))}</p>`;
    }

    if (ACCOUNT_VIEWS.includes(view)) ({ title, body } = account.view(view));
    if (CATEGORY_VIEWS.includes(view)) ({ title, body } = categoriesPage.view(view));
    if (CALENDAR_VIEWS.includes(view)) ({ title, body } = calendarPage.view(view));
    if (BOOKING_VIEWS.includes(view)) ({ title, body } = bookingPage.view(view));
    if (VIDEO_VIEWS.includes(view)) ({ title, body } = videoPage.view(view));

    // A redraw, such as the one after each update from main, keeps the keyboard on the control with the same action,
    // in the section on show when two sections have it.
    const active = page.contains(document.activeElement) ? document.activeElement : null;
    const focused = active ? active.dataset.a : null;
    // Focus that the click wrapper handed to a section's status or heading stays there too.
    const focusedOther = !focused && active ? (active.matches('[data-focus-fallback]') ? '[data-focus-fallback]' : active.matches('.settings-pane-title') ? '.settings-pane-title' : null) : null;
    const bar = `<div class="page-bar"><button class="icon-btn" data-a="back" data-i18n-title="common.actions.back" title="${esc(t('common.actions.back'))}">${icons.back}</button><h1>${title}</h1></div>`;
    page.classList.toggle('settings-home', Boolean(sections));
    if (sections) {
      if (!sections.some((x) => x.id === section)) section = 'general';
      // The rail is a tab list: the arrow keys move along it (onRailKey()), and the section on show takes Tab.
      const errors = state.accounts.some((a) => a.error);
      const tabs = SECTIONS.map(({ id, icon, label }) => {
        const on = id === section;
        const dot = id === 'accounts' && errors ? `<span class="settings-tab-dot" title="${esc(t('settings.sections.attention'))}"></span><span class="sr-only">${esc(t('settings.sections.attention'))}</span>` : '';
        return `<button class="settings-tab" role="tab" id="settings-tab-${id}" data-a="section:${id}" data-section="${id}" aria-controls="settings-pane-${id}" aria-selected="${on}" tabindex="${on ? 0 : -1}">${icons[icon]}<span class="settings-tab-label">${esc(t(label))}</span>${dot}</button>`;
      }).join('');
      const panes = sections
        .map(({ id, html }) => {
          const label = SECTIONS.find((x) => x.id === id).label;
          return `<section class="page-inner settings-pane" role="tabpanel" id="settings-pane-${id}" data-pane="${id}" aria-labelledby="settings-tab-${id}" ${id === section ? '' : 'hidden'}>
            <h2 class="settings-pane-title" tabindex="-1">${esc(t(label))}</h2>${html}</section>`;
        })
        .join('');
      // The rail scrolls on its own in a short window; a redraw keeps where it was.
      const railTop = page.querySelector('.settings-rail')?.scrollTop || 0;
      page.innerHTML = `
        <div class="settings-split">
          <div class="settings-rail">${bar}<nav class="settings-tabs" role="tablist" aria-orientation="${narrow.matches ? 'horizontal' : 'vertical'}" aria-label="${esc(title)}">${tabs}</nav></div>
          <div class="page-scroll settings-panes">${panes}</div>
        </div>`;
      if (railTop) page.querySelector('.settings-rail').scrollTop = railTop;
    } else {
      page.innerHTML = `${bar}<div class="page-scroll"><div class="page-inner">${body}</div></div>`;
    }
    if (focused) {
      const sel = `[data-a="${CSS.escape(focused)}"]`;
      (page.querySelector(`.settings-pane:not([hidden]) ${sel}`) || page.querySelector(sel))?.focus({ preventScroll: true });
    } else if (focusedOther) page.querySelector(`.settings-pane:not([hidden]) ${focusedOther}`)?.focus({ preventScroll: true });
    if (view === 'agents' && agentState) allAgentIds(agentState.config).forEach((id) => showAgentStatus(id));
    if ((view === 'main' || view === 'agents') && agentState) refreshAgentStatus(view);
    if (view === 'agents' && agentState && revealing) {
      revealAgent(revealing.id, revealing.state);
      revealing = null;
    }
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
      const imap = { host: f.get('imapHost').trim(), port: Number(f.get('imapPort')), secure: f.get('imapSecure') === 'on', user };
      const smtp = { host: f.get('smtpHost').trim(), port: Number(f.get('smtpPort')), secure: f.get('smtpSecure') === 'on', user };
      const password = f.get('password') || undefined;
      // The mail servers are only checked again when something about them changed, so adding a calendar server
      // doesn't need the mail server to answer too.
      const same = (next, was) => Boolean(was) && next.host === was.host && next.port === Number(was.port) && next.secure === Boolean(was.secure) && next.user === (was.user || acc.email);
      const patch = password || !acc || !same(imap, acc.imap) || !same(smtp, acc.smtp) ? { imap, smtp, password } : {};
      if (f.has('caldavUrl')) patch.caldav = { url: f.get('caldavUrl').trim() };
      if (f.has('caldavInvites')) patch.caldavInvites = f.get('caldavInvites') || null;
      await api('updateAccount', params.id, patch);
      toast(t('settings.server.saved'));
      back();
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
      btn.textContent = t('common.actions.save');
    }
  });

  // A choice or a prompt gives the keyboard back to the row that opened it. The overview redraws on main's updates,
  // also while a dialog is open, and then that row is gone: the keyboard goes to the row with the same action that
  // replaced it, in the section on show. Only while the same page, item and section still show: an action that ends
  // after the person moved on, such as a sync, leaves the keyboard alone. An overview row that went with the redraw,
  // such as Check again once Rukoo Voice connects, hands it to what the section marks for that (data-focus-fallback),
  // else to the section's heading.
  page.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    const where = () => `${stack.length}:${stack[stack.length - 1]}:${params.id || ''}:${section}`;
    const started = where();
    Promise.resolve(onClick(e, b, a)).finally(() => {
      if (!page.isConnected || document.querySelector('.scrim') || where() !== started) return;
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      const sel = `[data-a="${CSS.escape(a)}"]`;
      const pane = '.settings-pane:not([hidden])';
      const target =
        page.querySelector(`${pane} ${sel}`) ||
        page.querySelector(sel) ||
        page.querySelector(`${pane} [data-focus-fallback]`) ||
        page.querySelector(`${pane} .settings-pane-title`);
      target?.focus({ preventScroll: true });
    });
  });

  async function onClick(e, b, a) {
    const s = ctx.S.data.settings;
    const set = async (patch) => {
      await api('updateSettings', patch);
      await render();
      ctx.refresh();
    };
    if (a === 'back') return back();
    if (a.startsWith('rukoo') && (await account.click(a))) return;
    if ((a === 'categories' || a.startsWith('cat-')) && (await categoriesPage.click(a))) return;
    if (a.startsWith('calset-') && (await calendarPage.click(a))) return;
    if (a.startsWith('booking-') && (await bookingPage.click(a))) return;
    if (a.startsWith('mtset-') && (await meetingPage.click(a))) return;
    if (a.startsWith('video-') && (await videoPage.click(a))) return;
    // Main answers with a 'zoom' event, which updates the row.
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
        // The row shows the switch on while macOS waits for approval, so that counts as on: a Mac that still waits
        // after the switch turned it off kept it as it was.
        if (Boolean(loginState.on || loginState.approval) !== want) toast(t('settings.general.openAtLoginFailed'), 5000);
      } catch (err) {
        toast(err.message, 5000);
      }
      return showLogin({ focus: true });
    }
    if (a === 'mailto-use') {
      b.disabled = true;
      try {
        await api('useForMailto');
      } catch (err) {
        toast(err.message, 5000);
      }
      return showMailto();
    }
    if (a.startsWith('section:')) return showSection(a.slice(8));
    if (a === 'agents' || a === 'phone') return go(a);
    if (a.startsWith('agent-')) return agentAction(a, b);
    if (a.startsWith('sc-')) return shortcutAction(a);
    if (a === 'add') {
      close();
      return ctx.openSetup({ first: false });
    }
    if (a.startsWith('account:')) return go('account', { id: a.slice(8) });
    // An account's signature, from its page, its sender addresses or the Signatures page. Use general signature takes
    // its own away.
    if (a.startsWith('acc-signature:')) {
      const acc = ctx.S.data.accounts.find((x) => x.id === decodeURIComponent(a.slice(14)));
      if (!acc) return;
      const v = await editSignature({
        html: accountSignatureHtml(acc, s),
        title: t('settings.signature.accountTitle', { email: acc.email }),
        buttons: [{ get label() { return t('settings.signature.useGeneral'); }, value: { reset: true }, left: true }]
      });
      if (!v) return;
      try {
        await api('updateAccount', acc.id, v.reset ? { signature: null } : { signatureHtml: v.html });
      } catch (err) {
        return toast(err.message, 5000);
      }
      await render();
      return ctx.refresh();
    }
    if (a.startsWith('acc-make-default:')) {
      const id = a.slice(17);
      try {
        await api('updateAccount', id, { makeDefault: true });
      } catch (err) {
        toast(err.message, 5000);
      }
      await render();
      ctx.refresh();
      // The pressed button made way for the badge; keep the keyboard on that account's row.
      page.querySelector(`[data-a="account:${CSS.escape(id)}"]`)?.focus();
      return;
    }
    if (a.startsWith('toggle:')) {
      const key = a.slice(7);
      if (window.mail.platform === 'darwin' && key === 'closeToTray') {
        // Minimizing to the menu bar also needs the icon. Removing it turns that behavior off.
        return set(s.closeToTray || s.minimizeToTray
          ? { closeToTray: false, minimizeToTray: false }
          : { closeToTray: true });
      }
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
    // Settings > General > Tabs: the window that shows a mode turned off leaves it once main has the change (app.js
    // leaveHiddenMode).
    if (a.startsWith('mode:')) {
      const on = Boolean(b.querySelector('.switch.on'));
      const next = withMode(s.hiddenModes || [], a.slice(5), on, chatOn, ctx.S.data.accounts.length > 0);
      return next ? set({ hiddenModes: next }) : undefined;
    }
    if (a.startsWith('hide:')) {
      const id = a.slice(5);
      const hidden = new Set(s.hiddenViews || []);
      if (hidden.has(id)) hidden.delete(id);
      else hidden.add(id);
      return set({ hiddenViews: [...hidden] });
    }
    if (a.startsWith('alias-default:') || a.startsWith('alias:')) {
      const acc = ctx.S.data.accounts.find((x) => x.id === params.id);
      if (!acc) return;
      const address = decodeURIComponent(a.slice(a.indexOf(':') + 1));
      const setDefault = () => api('updateAccount', acc.id, { defaultFrom: address });
      let choice = 'default';
      if (a.startsWith('alias:')) {
        choice = await dialog({
          title: address,
          buttons: [
            { get label() { return t('common.actions.delete'); }, value: 'remove', danger: true },
            { get label() { return t('common.actions.cancel'); }, value: null },
            { get label() { return t('settings.aliases.makeDefault'); }, value: 'default' }
          ]
        });
      }
      try {
        if (choice === 'default') await setDefault();
        if (choice === 'remove') {
          const rest = acc.identities.filter((i) => !i.primary && i.address !== address).map((i) => ({ address: i.address, name: i.name }));
          await api('updateAccount', acc.id, { aliases: rest });
        }
      } catch (err) {
        toast(err.message, 5000);
      }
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
    switch (a) {
      case 'language': {
        const value = await choiceDialog(t('settings.general.language'), languages.map((language) => ({ value: language.code, label: language.name })), s.language);
        if (value) await set({ language: value });
        return;
      }
      case 'folders':
      case 'tabs':
      case 'spam':
      case 'vips':
      case 'keyboard':
      case 'swipe':
      case 'signatures':
        return go(a);
      case 'swipe-right':
      case 'swipe-left': {
        const key = a === 'swipe-right' ? 'swipeRight' : 'swipeLeft';
        const v = await choiceDialog(t(`settings.swipe.${a === 'swipe-right' ? 'right' : 'left'}`), SWIPE.map((id) => ({ value: id, label: t(`settings.actions.${id}`) })), s[key]);
        if (v) set({ [key]: v });
        return;
      }
      case 'categories-guide':
        return ctx.openWhatsNew().then(() => render());
      case 'release-notes':
        return api('openExternal', releaseNotesUrl(appVersion)).catch((err) => toast(err.message, 5000));
      case 'updates-check': {
        const state = await api('updatesCheck').catch(() => null);
        updates = state;
        await render();
        // A failed check says so, also when an earlier one found something.
        if (!state || state.failed) toast(t('settings.updates.failed'));
        else if (state.available) toast(updatesValue());
        else if (state.checkedAt) toast(t('settings.updates.upToDate'));
        else toast(t('settings.updates.failed'));
        return;
      }
      case 'updates-channel': {
        const current = (updates && updates.channel) || s.updateChannel || 'stable';
        const v = await choiceDialog(t('settings.updates.channel'), CHANNELS, current, { stacked: true });
        if (v && v !== current) set({ updateChannel: v });
        return;
      }
      case 'updates-install':
        return api('updatesInstall');
      case 'density': {
        const v = await choiceDialog(t('settings.general.density'), DENSITY, s.density);
        if (v) set({ density: v });
        return;
      }
      case 'theme': {
        const v = await choiceDialog(t('settings.general.theme'), THEMES, s.theme);
        if (v) set({ theme: v });
        return;
      }
      case 'badge': {
        const v = await choiceDialog(t('settings.general.badge'), BADGES, s.badge);
        if (v) set({ badge: v });
        return;
      }
      case 'interval': {
        const v = await choiceDialog(t('settings.general.sync'), INTERVALS, Number(s.syncInterval));
        if (v !== null && v !== undefined) set({ syncInterval: v });
        return;
      }
      case 'undo-send': {
        const v = await choiceDialog(t('settings.general.undoSend'), UNDO_SEND, Number(s.undoSend));
        if (v !== null && v !== undefined) set({ undoSend: v });
        return;
      }
      case 'signature': {
        const v = await editSignature({ html: signatureHtml(s.signature, s.signatureHtml), title: t('settings.signatures.general') });
        if (!v) return;
        try {
          await set({ signatureHtml: v.html });
        } catch (err) {
          toast(err.message, 5000);
        }
        return;
      }
      case 'about': {
        const info = await api('appInfo');
        return dialog({
          body: `${brandLogo('about-logo')}<p>${esc(t('settings.about.version', { version: info.version }))}</p><p data-i18n="settings.about.description">${esc(t('settings.about.description'))}<br><code style="user-select:text">${esc(info.dataDir)}</code></p>`
        });
      }
    }
    const acc = ctx.S.data.accounts.find((x) => x.id === params.id);
    if (!acc) return;
    const update = async (patch) => {
      try {
        await api('updateAccount', acc.id, patch);
        await render();
        ctx.refresh();
      } catch (err) {
        toast(err.message, 5000);
      }
    };
    switch (a) {
      case 'acc-name': {
        const v = await promptDialog(t('settings.account.name'), acc.name || '');
        if (v !== null) update({ name: v.trim() });
        return;
      }
      case 'acc-color': {
        const v = await choiceDialog(t('settings.account.color'), COLORS, acc.color);
        if (v) update({ color: v });
        return;
      }
      case 'acc-default':
        return update({ makeDefault: true });
      case 'acc-sync':
        toast(t('mailbox.sync.syncing'));
        try {
          await api('sync', acc.id);
          toast(t('mailbox.sync.done'));
        } catch (err) {
          toast(err.message, 5000);
        }
        return render();
      case 'acc-server':
        return go('server', { id: acc.id });
      case 'acc-aliases':
        return go('aliases', { id: acc.id });
      case 'acc-from': {
        const v = await choiceDialog(
          t('settings.account.from'),
          acc.identities.map((i) => ({ value: i.address, label: i.address })),
          acc.defaultFrom
        );
        if (v) update({ defaultFrom: v });
        return;
      }
      case 'alias-add': {
        const v = await promptDialog(t('settings.aliases.add'), '', { placeholder: t('setup.fields.emailExample') });
        if (!v || !v.trim()) return;
        const aliases = acc.identities.filter((i) => !i.primary).map((i) => ({ address: i.address, name: i.name }));
        update({ aliases: [...aliases, { address: v.trim(), name: acc.name }] });
        return;
      }
      case 'alias-gmail':
        try {
          const updated = await api('fetchGmailAliases', acc.id);
          toast(t('settings.aliases.fetched', { count: updated.identities.length - 1 }));
        } catch (err) {
          toast(err.message, 6000);
        }
        return render();
      case 'acc-google':
        toast(t('setup.google.waitToast'), 60000);
        try {
          await api('googleReauth', acc.id);
          toast(t('setup.google.signedIn'));
        } catch (err) {
          toast(err.message, 6000);
        }
        return render();
      case 'acc-remove': {
        const ok = await confirmDialog(t('settings.account.removeTitle'), t('settings.account.removeHelp', { email: acc.email }), t('common.actions.delete'), true);
        if (!ok) return;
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
