// Settings > Meetings & Voice, a section of the overview: whether Rukoo Voice is connected, and while Rukoo can't use
// it, what to do and the buttons for it, as the Meet view's empty state has them (meeting.js): get Voice, check again,
// or check for a newer Rukoo. Under it: hiding Rukoo from screen recordings during a meeting (meetingHideWindow) and
// whether agents can read meetings (meetingAgentsCanRead). Both settings live in main's settings and default to on;
// main hides the windows (main.js protectWindows) and the meeting tools ask it. A line under them says that main holds
// back mail and booking notifications while a meeting records the screen. Your other computers shares Rukoo Voice's
// bucket through the Rukoo account (main's voice/share.js).
import { t } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, toast } from './ui.js';
import { voiceDownload, voiceSteps } from './voice-links.js';

// Main finds Rukoo Voice by itself: it watches Voice's connection file and looks again every 5 s (voice/bridge.js).
// Check again has main look right away (voiceCheck), then waits up to one of those rounds for a Voice that is still
// starting, asking main twice a second. It resolves with the last state main gave, or null when main didn't answer.
const RECHECK_MS = 5500;
const RECHECK_EVERY_MS = 500;
// Whether Voice's state changed in a way the status card and the Meet view show.
export const voiceChanged = (a, b) => !a || !b || a.status !== b.status || a.older !== b.older;

export async function recheckVoice(from) {
  const until = Date.now() + RECHECK_MS;
  let state = await api('voiceCheck').catch(() => null);
  while (!(state && voiceChanged(state, from)) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, RECHECK_EVERY_MS));
    state = (await api('voiceState').catch(() => null)) || state;
  }
  return state;
}

// What Check again says when Voice is where it was: still not running, or the same reason it can't connect.
export function stillText(v) {
  if (!v || v.status === 'absent') return t('meeting.voice.stillAbsent');
  if (v.status === 'incompatible') return v.older === 'rukoo' ? t('meeting.voice.updateRukoo') : t('meeting.voice.updateVoice');
  if (v.status === 'insecure') return t('meeting.voice.insecure');
  return '';
}

// Check for updates, where Voice needs a newer Rukoo: the same check as Settings > Updates & about (main's updates.js),
// its answer in a toast. An update it finds gets the sidebar's update button. The answer can take seconds, so it waits
// behind a toast with an action, such as Undo after Send, instead of taking it away.
export async function checkForUpdates() {
  const state = await api('updatesCheck').catch(() => null);
  const failed = !state || state.failed || (!state.available && !state.checkedAt);
  const text = failed ? t('settings.updates.failed') : state.available ? t('settings.updates.available', { version: state.available.version }) : t('settings.updates.upToDate');
  toast(text, { wait: true });
}

// What the section says about Rukoo Voice (voiceState in main.js): a headline with a dot in the state's color, and a
// line of help. tab: the Meet tab's name, as the title bar shows it.
function statusOf(v, platform) {
  const tab = t('meeting.mode.label');
  if (!v || v.status === 'absent') {
    const help = platform === 'darwin' ? 'settings.meetings.statusAbsentHelpMac' : platform === 'linux' ? 'settings.meetings.statusAbsentHelpLinux' : 'settings.meetings.statusAbsentHelp';
    return { tone: 'off', title: t('settings.meetings.statusAbsent'), help: t(help, { tab }) };
  }
  if (v.status === 'connected') {
    const title = v.voiceVersion ? t('settings.meetings.headlineConnectedVersion', { version: v.voiceVersion }) : t('settings.meetings.headlineConnected');
    return { tone: 'ok', title, help: v.recording ? t('settings.meetings.statusRecording') : t('settings.meetings.statusConnectedHelp', { tab }) };
  }
  if (v.status === 'connecting') return { tone: 'busy', title: t('settings.meetings.statusConnecting'), help: t('settings.meetings.statusConnectingHelp') };
  if (v.status === 'incompatible') return { tone: 'error', title: t('settings.meetings.headlineIncompatible'), help: v.older === 'rukoo' ? t('meeting.voice.updateRukoo') : t('meeting.voice.updateVoice') };
  return { tone: 'error', title: t('settings.meetings.headlineInsecure'), help: t('meeting.voice.insecure') };
}

// Where hiding works, and what it can't do there.
function hideHelp(platform) {
  if (platform === 'win32') return t('settings.meetings.hideHelpWindows');
  if (platform === 'darwin') return t('settings.meetings.hideHelpMac');
  return t('settings.meetings.hideHelpLinux');
}

// What the screen recording does with Rukoo now, as the meeting header says it. A Mac Voice that reports it confirms
// it, and until it has applied the switch the line says Hiding… or Showing…. Elsewhere, whether Rukoo hides its windows.
function nowLine(v, wantHidden, platform) {
  const line = (key, cls = '') => `<span class="mtset-now${cls}">${esc(t(key))}</span>`;
  if (!v) return '';
  if (v.recording && v.recordsScreen && typeof v.inRecording === 'boolean') {
    if (v.inRecording) return wantHidden ? line('settings.meetings.hiding', ' is-pending') : line('settings.meetings.visibleNow');
    if (v.alwaysHidden || v.meetingHidden) return '';
    return wantHidden ? line('settings.meetings.hiddenNow') : line('settings.meetings.showing', ' is-pending');
  }
  // On macOS, ScreenCaptureKit ignores Electron's content protection; while disconnected from Voice during a screen
  // recording, don't claim Rukoo is hidden until Voice reconnects and confirms its capture filter.
  if (platform === 'darwin' && v.recording && v.recordsScreen && v.status !== 'connected') return '';
  return v.hidden ? line('settings.meetings.hiddenNow') : '';
}

// Why using or sharing the other computer's bucket didn't work (voice/share.js error: Voice's code and reason).
function shareError(e) {
  if (!e) return '';
  if (e.reason === 'screen') return t('settings.meetings.others.errorScreen');
  if (e.reason === 'applying') return t('settings.meetings.others.errorApplying');
  if (e.reason === 'key_in_use') return t('settings.meetings.others.errorKeyInUse');
  if (e.reason === 'test') return t('settings.meetings.others.errorTest');
  if (e.reason === 'secret') return t('settings.meetings.others.errorSecret');
  if (e.code === 'unknown_command') return t('settings.meetings.others.errorOld');
  if (e.code === 'offline' || e.code === 'timeout') return t('settings.meetings.others.errorNoAnswer');
  if (e.code === 'sync_off') return t('settings.meetings.others.errorSyncOff');
  return t(e.action === 'share' ? 'settings.meetings.others.errorShare' : 'settings.meetings.others.errorUse');
}

// Settings > Meetings > Your other computers (voice/share.js): share this computer's bucket through the Rukoo
// account, or use the one another computer shares. share: voiceState's share, or null from an older main.
function othersHtml(voice, row) {
  const share = voice && voice.share;
  const text = (key, vars) => `<p class="settings-text">${esc(t(key, vars))}</p>`;
  const card = (inner) => `<div class="card">${inner}</div>`;
  // While sharing is on, the switch stays to turn it off, whatever Voice's state: turning it off needs only the account.
  const shareRow = () => row({ title: esc(t('settings.meetings.others.share')), desc: esc(t('settings.meetings.others.shareHelp')), action: 'mtset-share', toggle: share.share, disabled: share.busy === 'sharing' });
  const onlyOff = () => (share.share ? card(shareRow()) : '');
  let body;
  if (!share || !share.signedIn) body = text('settings.meetings.others.noAccount');
  else if (!share.connected) body = text('settings.meetings.others.noVoice') + onlyOff();
  else if (share.supported === false) body = text('settings.meetings.others.oldVoice') + onlyOff();
  else {
    // The offer and the switch share one card; why one failed and what Rukoo does by itself go under it.
    const rows = [];
    const notes = [];
    const error = share.error ? `<p class="settings-text mtset-share-error" role="alert">${esc(shareError(share.error))}</p>` : '';
    if (share.offer) {
      const applying = share.busy === 'applying';
      const help = share.offer.device ? t('settings.meetings.others.offerHelp', { device: share.offer.device, bucket: share.offer.bucket }) : t('settings.meetings.others.offerHelpNoName', { bucket: share.offer.bucket });
      rows.push(`<div class="row static mtset-offer" data-share-offer>
          <div class="text"><div class="title">${esc(t('settings.meetings.others.offer'))}</div>
          <div class="desc">${esc(help)}${share.syncHere ? ` ${esc(t('settings.meetings.others.offerReplaces'))}` : ''}</div></div>
          <button class="btn sm primary" data-a="mtset-share-use" ${share.busy ? 'disabled' : ''}>${esc(t(applying ? 'settings.meetings.others.using' : 'settings.meetings.others.use'))}</button>
        </div>`);
      if (share.error && share.error.action === 'use') notes.push(error);
    }
    if (share.syncHere || share.share) {
      rows.push(shareRow());
      if (share.error && share.error.action === 'share') notes.push(error);
    }
    if (!share.syncHere && !share.offer && share.syncHere === false) notes.push(text('settings.meetings.others.syncOff'));
    if (share.follow && !share.offer && share.syncHere) notes.push(text('settings.meetings.others.following'));
    body = (rows.length ? card(rows.join('')) : '') + notes.join('');
  }
  return `<div class="settings-group-title">${esc(t('settings.meetings.others'))}</div>${body}`;
}

// pages: what settings.js needs. row: its row helper; rerender: draws the overview again; current(): the page on top.
export function meetingSettingsPages({ row, rerender, current }) {
  let voice = null;
  // While Check again waits for main (recheckVoice), and while Check for updates asks GitHub.
  let checking = false;
  let updating = false;
  // What the section shows of Voice's state, as last drawn. Main sends the state again whenever the Rukoo account
  // syncs, mostly unchanged, and a redraw replaces the rows of every section on the overview. The hide switch's lines
  // (nowLine and the older-Voice warning) follow what a Mac Voice confirms, so its fields count too.
  const shown = (v) => JSON.stringify(v ? [v.status, v.voiceVersion || null, Boolean(v.recording), v.older || null, Boolean(v.hidden), v.share || null, Boolean(v.alwaysHidden), Boolean(v.meetingHidden), v.inRecording ?? null, Boolean(v.wantHidden), Boolean(v.recordsScreen)] : null);
  let drawn = null;

  // The status card's buttons, under its help (voiceSteps in voice-links.js): get Voice, check again, or check for a
  // newer Rukoo.
  function stepsHtml() {
    const steps = voiceSteps(voice, window.mail.platform);
    if (!steps.length) return '';
    const button = (s) => {
      const busy = (s.action === 'check' && checking) || (s.action === 'updates' && updating);
      const cls = s.primary ? 'btn sm primary' : s.action === 'check' ? 'btn sm ghost' : 'btn sm secondary';
      const icon = busy ? '<span class="spinner" aria-hidden="true"></span>' : icons[s.icon];
      return `<button class="${cls}" data-a="mtset-${s.action}" ${busy ? 'aria-busy="true" aria-disabled="true"' : ''}>${icon}<span>${esc(t(busy && s.action === 'check' ? 'meeting.voice.checking' : s.key))}</span></button>`;
    };
    return `<div class="mtset-steps">${steps.map(button).join('')}</div>`;
  }

  async function prepare() {
    try {
      voice = await api('voiceState');
    } catch (_) {
      voice = null;
    }
  }

  // The section's markup. settings: main's settings, for the two switches.
  function sectionHtml(settings) {
    drawn = shown(voice);
    const s = settings || {};
    const platform = window.mail.platform;
    const status = statusOf(voice, platform);
    const canHide = platform === 'win32' || platform === 'darwin';
    // A Mac Voice older than windows.hide leaves Rukoo out of its recordings whatever the switch says, and so does a
    // screen recorder an older Voice started for the meeting recording now: the switch's own description says so, in
    // the warning colour. Only a Mac Voice reports either.
    const note = !voice ? null : voice.alwaysHidden ? 'settings.meetings.hideOldVoice' : voice.meetingHidden ? 'settings.meetings.hideOldScreen' : null;
    const voiceHides = note ? `<span class="mtset-warn">${esc(t(note))}</span>` : '';
    const hide = canHide
      ? row({ title: esc(t('settings.meetings.hide')), desc: `${esc(hideHelp(platform))}${voiceHides}${nowLine(voice, s.meetingHideWindow !== false, platform)}`, action: 'toggle:meetingHideWindow', toggle: s.meetingHideWindow !== false })
      : `<div class="row static"><div class="text"><div class="title">${esc(t('settings.meetings.hide'))}</div><div class="desc">${esc(hideHelp(platform))}${nowLine(voice, s.meetingHideWindow !== false, platform)}</div></div></div>`;
    // The section's heading names Voice, and so does the card's headline: the card needs no heading of its own.
    return `
        <div class="card">
          <div class="row static mtset-status" data-voice-status="${esc(status.tone)}" data-focus-fallback tabindex="-1">
            <span class="mtset-dot is-${esc(status.tone)}" aria-hidden="true"></span>
            <div class="text"><div class="title">${esc(status.title)}</div><div class="desc">${esc(status.help)}</div>${stepsHtml()}</div>
          </div>
        </div>
        <p class="settings-text">${esc(t('settings.meetings.voiceHelp', { tab: t('meeting.mode.label') }))}</p>
        <div class="settings-group-title">${esc(t('settings.meetings.privacy'))}</div>
        <div class="card">
          ${hide}
          ${row({ title: esc(t('settings.meetings.agents')), desc: esc(t('settings.meetings.agentsHelp')), action: 'toggle:meetingAgentsCanRead', toggle: s.meetingAgentsCanRead !== false })}
        </div>
        <p class="settings-text">${esc(t('settings.meetings.notices'))}</p>
        ${othersHtml(voice, row)}`;
  }

  // Handles a data-a action of this section; false when it isn't one.
  async function click(a) {
    if (a === 'mtset-get') {
      const href = voiceDownload(window.mail.platform);
      if (href) api('openExternal', href).catch(() => {});
      return true;
    }
    if (a === 'mtset-updates') {
      if (updating) return true;
      updating = true;
      if (current() === 'main') rerender();
      try {
        await checkForUpdates();
      } finally {
        updating = false;
        if (current() === 'main') rerender();
      }
      return true;
    }
    // A connection that starts also arrives as main's 'meeting' state events (onState()).
    if (a === 'mtset-check') {
      if (checking) return true;
      checking = true;
      if (current() === 'main') rerender();
      const from = voice;
      const state = await recheckVoice(from);
      checking = false;
      if (state) voice = state;
      // Awaited, so the keyboard moves on only once the button is gone (settings.js gives it to the status then).
      if (current() === 'main') await rerender();
      // Seconds after the click: it waits behind a toast with an action, such as Undo after Send.
      if (!voiceChanged(voice, from)) toast(stillText(voice), { ms: 6000, wait: true });
      return true;
    }
    // The share state comes back with the answer and with main's 'meeting' state event.
    if (a === 'mtset-share' || a === 'mtset-share-use') {
      const on = !(voice && voice.share && voice.share.share);
      try {
        const share = await (a === 'mtset-share' ? api('voiceShareSet', on) : api('voiceShareUse'));
        if (share && voice) voice = { ...voice, share };
      } catch (_) {
        // main's state event says what happened.
      }
      if (current() === 'main') rerender();
      return true;
    }
    return false;
  }

  // Main's 'meeting' state event: Voice connected, left or started recording. The section follows, and the overview
  // redraws only when the section would change.
  function onState(state) {
    if (!state) return;
    voice = state;
    if (current() === 'main' && shown(state) !== drawn) rerender();
  }

  return { prepare, sectionHtml, click, onState };
}
