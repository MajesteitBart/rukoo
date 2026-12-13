import { t, getLocale } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, toast, confirmDialog } from './ui.js';

export const VIDEO_VIEWS = ['video'];
const GUIDE = 'https://help.rukoo.io/booking/video/';
export function listText(list) { try { return new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(list); } catch (_) { return list.join(', '); } }
export function videoPages({ row, go, rerender, current, promptDialog }) {
  let state = null;
  let failed = null;
  const advanced = new Set();
  const services = () => (state && Array.isArray(state.services) ? state.services : []);
  const service = (id) => services().find((s) => s.id === id) || null;
  const showing = () => current() === 'video' || current() === 'main';
  async function prepare(view) {
    if (view !== 'main' && !VIDEO_VIEWS.includes(view)) return;
    try { state = await api('videoState'); failed = null; } catch (err) { failed = err.message; }
  }
  function onState(next) { if (!next || typeof next !== 'object') return; state = next; if (showing()) rerender(); }
  function rowHtml() {
    const on = services().filter((s) => s.status === 'connected').map((s) => s.name);
    return row({ title: esc(t('settings.video.title')), desc: esc(on.length ? t('settings.video.rowConnected', { services: listText(on) }) : t('settings.video.rowNone')), action: 'video-open' });
  }
  const dot = (state) => `<span class="video-dot" data-state="${esc(state)}" aria-hidden="true"></span>`;
  function roomHtml(s) {
    const on = s.status === 'connected';
    const host = String(s.server || '').replace(/^https:\/\//, '');
    return `${row({ title: esc(s.name), desc: esc(t('settings.video.jitsiHelp')), action: `video-room:${s.id}`, toggle: on, lead: dot(s.status) })}
      ${on ? row({ title: esc(t('settings.video.jitsiServer')), value: esc(host), action: `video-server:${s.id}`, lead: dot('spacer') }) : ''}`;
  }
  function accountHtml(s) {
    const id = esc(s.id);
    const pending = state.pending === s.id;
    const who = s.account && (s.account.email || s.account.name);
    const help = { zoom: 'settings.video.zoomHelp', teams: 'settings.video.teamsHelp' }[s.id];
    const button = (a, label) => `<button class="btn sm secondary" data-a="${a}">${esc(label)}</button>`;
    const disconnect = button(`video-disconnect:${id}`, t('settings.video.disconnect'));
    let desc;
    let buttons;
    if (pending) [desc, buttons] = [t('settings.video.pending', { service: s.name }), button('video-cancel', t('common.actions.cancel'))];
    else if (s.status === 'connected') [desc, buttons] = [who ? t('settings.video.connectedAs', { account: who }) : t('settings.video.connectedPlain'), disconnect];
    else if (s.status === 'renew') [desc, buttons] = [t('settings.video.renewHelp'), disconnect + button(`video-connect:${id}`, t('settings.video.renew'))];
    else if (s.status === 'unavailable') {
      desc = t('settings.video.unavailable', { service: s.name });
      buttons = `<button class="link-btn video-advanced-toggle" data-a="video-advanced:${id}" aria-expanded="${advanced.has(s.id)}">${esc(t('settings.video.advanced'))}${icons.chevronDown}</button>`;
    } else [desc, buttons] = [help ? t(help) : '', button(`video-connect:${id}`, t('settings.video.connect'))];
    const tone = pending ? 'busy' : s.status;
    const own = s.status === 'unavailable' && !pending && advanced.has(s.id)
      ? `<div class="row static video-service video-advanced" data-video-advanced="${id}"> ${dot('spacer')}
        <div class="text"><div class="desc">${esc(t('settings.video.ownSetup', { service: s.name }))}</div></div>
        <div class="booking-item-actions"><button class="link-btn" data-a="video-guide">${esc(t('settings.video.guide'))}${icons.popOut}</button><button class="btn sm secondary" data-a="video-import:${id}">${esc(t('settings.video.addClient'))}</button></div>
      </div>`
      : '';
    return `<div class="row static video-service" data-video="${id}"> ${dot(tone)}
        <div class="text"><div class="title">${esc(s.name)}</div><div class="desc${s.status === 'renew' && !pending ? ' booking-warn' : ''}">${esc(desc)}</div></div>
        <div class="booking-item-actions">${buttons}</div> </div>${own}`;
  }
  function view() {
    const title = esc(t('settings.video.title'));
    if (!state) return { title, body: failed ? `<p class="settings-text error">${esc(failed)}</p>` : '' };
    return {
      title,
      body: `<p class="settings-text">${esc(t('settings.video.intro'))}</p> <div class="settings-group-title">${esc(t('settings.video.services'))}</div>
        <div class="card video-services">${services().map((s) => (s.kind === 'room' ? roomHtml(s) : accountHtml(s))).join('')}</div>
        <p class="settings-text">${esc(t('settings.video.thisComputer'))}</p>`
    };
  }
  async function run(work, done) {
    try {
      const next = await work();
      if (next && typeof next === 'object' && Array.isArray(next.services)) state = next;
      if (done) toast(done);
    } catch (err) { if (err && err.code !== 'cancelled') toast(err.message, 6000); }
    if (showing()) await rerender();
  }
  async function click(a) {
    if (a === 'video-open') return go('video'), true;
    if (a === 'video-cancel') return await api('videoCancel').catch(() => {}), true;
    if (a === 'video-guide') return api('openExternal', GUIDE).catch(() => {}), true;
    const [name, id] = a.split(':');
    const s = id ? service(id) : null;
    if (!s) return false;
    switch (name) {
      case 'video-advanced':
        if (!advanced.delete(id)) advanced.add(id);
        await rerender();
        document.querySelector(`[data-a="video-advanced:${id}"]`)?.focus();
        break;
      case 'video-room': await run(() => api('videoRoom', id, { on: s.status !== 'connected' })); break;
      case 'video-server': {
        const v = await promptDialog(t('settings.video.jitsiServer'), s.customServer ? s.server : '', { placeholder: t('settings.video.jitsiServerHelp') });
        if (v !== null) await run(() => api('videoRoom', id, { server: v.trim() }), t('settings.video.serverSaved'));
        break;
      }
      case 'video-connect': await run(() => api('videoConnect', id), t('settings.video.connected', { service: s.name })); break;
      case 'video-disconnect':
        if (await confirmDialog(t('settings.video.disconnectTitle', { service: s.name }), t('settings.video.disconnectConfirm', { service: s.name }), t('settings.video.disconnect'), true)) {
          await run(() => api('videoDisconnect', id), t('settings.video.disconnected', { service: s.name }));
        }
        break;
      case 'video-import': {
        const before = s.status;
        await run(() => api('videoImportClient', id));
        const after = service(id);
        if (after && after.status !== before) { advanced.delete(id); toast(t('settings.video.clientAdded')); }
        break;
      }
      default: return false;
    }
    return true;
  }
  return { prepare, onState, rowHtml, view, click, state: () => state };
}
