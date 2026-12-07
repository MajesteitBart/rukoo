import { t } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, toast } from './ui.js';
import { voiceDownload, voiceSteps } from './voice-links.js';

const RECHECK_MS = 5500;
const RECHECK_EVERY_MS = 500;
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
export function stillText(v) {
  if (!v || v.status === 'absent') return t('meeting.voice.stillAbsent');
  if (v.status === 'incompatible') return v.older === 'rukoo' ? t('meeting.voice.updateRukoo') : t('meeting.voice.updateVoice');
  if (v.status === 'insecure') return t('meeting.voice.insecure');
  return '';
}
export async function checkForUpdates() {
  const state = await api('updatesCheck').catch(() => null);
  const failed = !state || state.failed || (!state.available && !state.checkedAt);
  toast(failed ? t('settings.updates.failed') : state.available ? t('settings.updates.available', { version: state.available.version }) : t('settings.updates.upToDate'), { wait: true });
}
export function voiceStepsHtml(v, { checking, updating }, sm, attr) {
  const button = (s) => {
    const busy = (s.action === 'check' && checking) || (s.action === 'updates' && updating);
    const cls = `btn${sm ? ' sm' : ''} ${s.primary ? 'primary' : s.action === 'check' ? 'ghost' : 'secondary'}`;
    const icon = busy ? '<span class="spinner" aria-hidden="true"></span>' : icons[s.icon];
    return `<button class="${cls}" ${attr(s.action)} ${busy ? 'aria-busy="true" aria-disabled="true"' : ''}>${icon}<span>${esc(busy && s.action === 'check' ? t('meeting.voice.checking') : t(s.key))}</span></button>`;
  };
  return voiceSteps(v, window.mail.platform).map(button).join('');
}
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
const hideHelp = (platform) => (platform === 'win32' ? t('settings.meetings.hideHelpWindows') : platform === 'darwin' ? t('settings.meetings.hideHelpMac') : t('settings.meetings.hideHelpLinux'));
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
function othersHtml(voice, row) {
  const share = voice && voice.share;
  const text = (key, vars) => `<p class="settings-text">${esc(t(key, vars))}</p>`;
  const card = (inner) => `<div class="card">${inner}</div>`;
  const shareRow = () => row({ title: esc(t('settings.meetings.others.share')), desc: esc(t('settings.meetings.others.shareHelp')), action: 'mtset-share', toggle: share.share, disabled: share.busy === 'sharing' });
  const onlyOff = () => (share.share ? card(shareRow()) : '');
  let body;
  if (!share || !share.signedIn) body = text('settings.meetings.others.noAccount');
  else if (!share.connected) body = text('settings.meetings.others.noVoice') + onlyOff();
  else if (share.supported === false) body = text('settings.meetings.others.oldVoice') + onlyOff();
  else {
    const rows = [];
    const notes = [];
    const error = share.error ? `<p class="settings-text mtset-share-error" role="alert">${esc(shareError(share.error))}</p>` : '';
    if (share.offer) {
      const applying = share.busy === 'applying';
      const help = share.offer.device ? t('settings.meetings.others.offerHelp', { device: share.offer.device, bucket: share.offer.bucket }) : t('settings.meetings.others.offerHelpNoName', { bucket: share.offer.bucket });
      rows.push(`<div class="row static mtset-offer" data-share-offer> <div class="text"><div class="title">${esc(t('settings.meetings.others.offer'))}</div>
          <div class="desc">${esc(help)}${share.syncHere ? ` ${esc(t('settings.meetings.others.offerReplaces'))}` : ''}</div></div>
          <button class="btn sm primary" data-a="mtset-share-use" ${share.busy ? 'disabled' : ''}>${esc(t(applying ? 'settings.meetings.others.using' : 'settings.meetings.others.use'))}</button>
        </div>`);
      if (share.error && share.error.action === 'use') notes.push(error);
    }
    if (share.syncHere || share.share) { rows.push(shareRow()); if (share.error && share.error.action === 'share') notes.push(error); }
    if (!share.syncHere && !share.offer && share.syncHere === false) notes.push(text('settings.meetings.others.syncOff'));
    if (share.follow && !share.offer && share.syncHere) notes.push(text('settings.meetings.others.following'));
    body = (rows.length ? card(rows.join('')) : '') + notes.join('');
  }
  return `<div class="settings-group-title">${esc(t('settings.meetings.others'))}</div>${body}`;
}
export function meetingSettingsPages({ row, rerender, current }) {
  let voice = null;
  let checking = false;
  let updating = false;
  const shown = (v) => JSON.stringify(v ? [v.status, v.voiceVersion || null, Boolean(v.recording), v.older || null, Boolean(v.hidden), v.share || null] : null);
  let drawn = null;
  const redraw = () => current() === 'main' && rerender();
  async function prepare() { try { voice = await api('voiceState'); } catch (_) { voice = null; } }
  function sectionHtml(settings) {
    drawn = shown(voice);
    const s = settings || {};
    const platform = window.mail.platform;
    const status = statusOf(voice, platform);
    const hide = platform === 'win32' || platform === 'darwin'
      ? row({ title: esc(t('settings.meetings.hide')), desc: esc(hideHelp(platform)), action: 'toggle:meetingHideWindow', toggle: s.meetingHideWindow !== false })
      : `<div class="row static"><div class="text"><div class="title">${esc(t('settings.meetings.hide'))}</div><div class="desc">${esc(hideHelp(platform))}</div></div></div>`;
    const hiddenNow = voice && voice.hidden ? `<p class="settings-text">${esc(t('settings.meetings.hiddenNow'))}</p>` : '';
    const buttons = voiceStepsHtml(voice, { checking, updating }, true, (action) => `data-a="mtset-${action}"`);
    const steps = buttons ? `<div class="mtset-steps">${buttons}</div>` : '';
    return `
        <div class="card"> <div class="row static mtset-status" data-voice-status="${esc(status.tone)}" data-focus-fallback tabindex="-1">
            <span class="mtset-dot is-${esc(status.tone)}" aria-hidden="true"></span>
            <div class="text"><div class="title">${esc(status.title)}</div><div class="desc">${esc(status.help)}</div>${steps}</div> </div> </div>
        <p class="settings-text">${esc(t('settings.meetings.voiceHelp', { tab: t('meeting.mode.label') }))}</p> <div class="settings-group-title">${esc(t('settings.meetings.privacy'))}</div>
        <div class="card"> ${hide}
          ${row({ title: esc(t('settings.meetings.agents')), desc: esc(t('settings.meetings.agentsHelp')), action: 'toggle:meetingAgentsCanRead', toggle: s.meetingAgentsCanRead !== false })} </div>
        <p class="settings-text">${esc(t('settings.meetings.notices'))}</p> ${hiddenNow} ${othersHtml(voice, row)}`;
  }
  async function click(a) {
    if (a === 'mtset-get') { const href = voiceDownload(window.mail.platform); if (href) api('openExternal', href).catch(() => {}); return true; }
    if (a === 'mtset-updates') {
      if (updating) return true;
      updating = true;
      redraw();
      try { await checkForUpdates(); } finally { updating = false; redraw(); }
      return true;
    }
    if (a === 'mtset-check') {
      if (checking) return true;
      checking = true;
      redraw();
      const from = voice;
      const state = await recheckVoice(from);
      checking = false;
      if (state) voice = state;
      if (current() === 'main') await rerender();
      if (!voiceChanged(voice, from)) toast(stillText(voice), { ms: 6000, wait: true });
      return true;
    }
    if (a === 'mtset-share' || a === 'mtset-share-use') {
      const on = !(voice && voice.share && voice.share.share);
      try { const share = await (a === 'mtset-share' ? api('voiceShareSet', on) : api('voiceShareUse')); if (share && voice) voice = { ...voice, share }; } catch (_) {}
      redraw();
      return true;
    }
    return false;
  }
  function onState(state) { if (!state) return; voice = state; if (current() === 'main' && shown(state) !== drawn) rerender(); }
  return { prepare, sectionHtml, click, onState };
}
