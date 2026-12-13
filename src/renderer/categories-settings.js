import { t } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, toast, dialog, confirmDialog, choiceDialog, KEEP_OPEN } from './ui.js';
import { cancelButton, wireRadios } from './dom.js';

export const CATEGORY_VIEWS = ['categories'];
const COLORS = ['#ff5d73', '#4a7dff', '#2fd6c0', '#f5c542', '#c56cf0', '#ff8a3d', '#5ec2ff', '#7a808e'];
function categoryDialog(c, { canDelete, notify, allowed = true }) {
  let color = (c && c.color) || COLORS[0];
  let inbox = !c || c.inbox !== false;
  const buttons = [];
  if (c && canDelete) buttons.push({ get label() { return t('common.actions.delete'); }, value: 'delete', danger: true, left: true });
  if (c && c.preset && (c.custom.name || c.custom.description)) buttons.push({ get label() { return t('settings.categories.restore'); }, value: () => ({ restore: true, inbox, notify }), left: true });
  buttons.push(cancelButton(), {
    get label() { return c ? t('common.actions.save') : t('common.actions.add'); },
    value: (scrim) => {
      const name = scrim.querySelector('[name="name"]');
      const description = scrim.querySelector('[name="description"]');
      if (!name.value.trim() && !(c && c.preset)) { scrim.querySelector('[data-error]').textContent = t('categories.errors.needName'); name.focus(); return KEEP_OPEN; }
      return { name: name.value.trim(), description: description.value.trim(), color, inbox, notify };
    }
  });
  const toggle = (cls, on, [l, h], title, help, extra) => `<button type="button" class="${cls}" role="switch" aria-checked="${on}" aria-labelledby="${l}" aria-describedby="${h}" ${extra}>
          <span class="text"><span class="title" id="${l}">${esc(title)}</span><span class="field-help" id="${h}">${esc(help)}</span></span>
          <span class="switch ${on ? 'on' : ''}" aria-hidden="true"></span> </button>`;
  const flip = (el, on) => { el.setAttribute('aria-checked', String(on)); el.querySelector('.switch').classList.toggle('on', on); };
  return dialog({
    title: c ? t('settings.categories.editTitle') : t('settings.categories.newTitle'),
    wide: true,
    buttons,
    render(body) {
      const swatches = COLORS.map((value) => `<button type="button" class="cat-swatch" role="radio" aria-checked="${value === color}" data-color="${value}" style="--cat:${value}" aria-label="${value}"></button>`).join('');
      body.innerHTML = `<div class="form" style="padding:0">
        <label>${esc(t('settings.categories.name'))}<input type="text" name="name" maxlength="40" value="${esc(c ? c.name : '')}"/></label>
        <label>${esc(t('settings.categories.description'))}<textarea name="description" maxlength="400">${esc(c ? c.description : '')}</textarea>
          <span class="field-help">${esc(t('settings.categories.descriptionHelp'))}</span></label>
        <div class="cat-colors"><span>${esc(t('settings.categories.color'))}</span><div role="radiogroup">${swatches}</div></div>
        ${toggle('cat-inbox', inbox, ['cat-inbox-l', 'cat-inbox-h'], t('settings.categories.inbox'), t('settings.categories.inboxHelp'), 'data-inbox')}
        ${toggle('cat-notify', notify, ['cat-notify-title', 'cat-notify-help'], t('settings.categories.notify'), t(allowed ? 'settings.categories.notifyHelp' : 'settings.categories.notifyBlocked'), allowed ? '' : 'disabled')}
        <div class="error" data-error></div></div>`;
      wireRadios(body, 'color', (value) => (color = value));
      const sw = body.querySelector('[data-inbox]');
      sw.addEventListener('click', () => flip(sw, (inbox = !inbox)));
      const notifySwitch = body.querySelector('.cat-notify');
      notifySwitch.addEventListener('click', () => allowed && flip(notifySwitch, (notify = !notify)));
    }
  });
}
function keyDialog(hasKey) {
  const buttons = [];
  if (hasKey) buttons.push({ get label() { return t('settings.categories.keyRemove'); }, value: 'remove', danger: true, left: true });
  buttons.push(cancelButton(), {
    get label() { return t('common.actions.save'); },
    value: (scrim) => { const input = scrim.querySelector('input'); if (!input.value.trim()) return input.focus(), KEEP_OPEN; return input.value.trim(); }
  });
  return dialog({
    title: t('settings.categories.keyPrompt'),
    buttons,
    render(body) {
      body.innerHTML = `<div class="form" style="padding:0"><p>${esc(t('settings.categories.jevShares'))}</p> <input class="form-input" type="password" autocomplete="off" spellcheck="false"/></div>`;
    }
  });
}
export function categoryPages({ row, go, rerender, current }) {
  let state = null;
  let activity = null;
  async function prepare() { [state, activity] = await Promise.all([api('categoriesState').catch(() => state), api('categoriesActivity').catch(() => activity)]); }
  function onState(next) { state = next; if (current() === 'categories') rerender(); }
  const againDesc = () => (activity && activity.running ? t('categories.activity.progress', { done: activity.done, total: activity.total }) : t('settings.categories.againHelp'));
  function onActivity(next) {
    activity = next;
    const desc = document.querySelector('.page.settings [data-a="cat-again"] .desc');
    if (desc) desc.textContent = againDesc();
  }
  function rowHtml() {
    return row({ title: esc(t('settings.general.categories')), value: esc(state && state.enabled ? t('settings.general.categoriesOn') : t('settings.general.categoriesOff')), action: 'categories' });
  }
  const nameOf = (id) => (state.categories.find((c) => c.id === id) || {}).name || '';
  const iconLabel = (cls, label, icon) => `<span class="${cls}" role="img" aria-label="${esc(label)}" title="${esc(label)}">${icon}</span>`;
  function categoryRows() {
    const list = state.categories;
    return list.map((c, i) => `
      <div class="row static cat-row"> <button class="cat-main" data-a="cat-edit:${esc(c.id)}"> <span class="cat-dot" style="--cat:${esc(c.color)}" aria-hidden="true"></span>
          <span class="text"><span class="title">${esc(c.name)}${c.inbox === false ? iconLabel('cat-off', t('mailbox.categories.hidden'), icons.eyeOff) : ''}</span>${c.description ? `<span class="desc">${esc(c.description)}</span>` : ''}</span>
          ${state.muted.includes(c.id) ? iconLabel('cat-muted', t('settings.categories.notifyOff'), icons.bellOff) : ''} </button>
        <button class="icon-btn" data-a="cat-up:${esc(c.id)}" ${i === 0 ? 'disabled' : ''} title="${esc(t('settings.categories.up'))}" aria-label="${esc(t('settings.categories.up'))}">${icons.up}</button>
        <button class="icon-btn" data-a="cat-down:${esc(c.id)}" ${i === list.length - 1 ? 'disabled' : ''} title="${esc(t('settings.categories.down'))}" aria-label="${esc(t('settings.categories.down'))}">${icons.down}</button>
      </div>`).join('');
  }
  const group = (key) => `<div class="settings-group-title">${esc(t(key))}</div>`;
  const text = (key) => `<p class="settings-text">${esc(t(key))}</p>`;
  function view() {
    if (!state) return { title: t('settings.categories.title'), body: '' };
    const jevDesc = [esc(t('settings.categories.jevHelp')), state.jev.error ? `<span class="error">${esc(t(`settings.categories.jevError.${state.jev.error}`))}</span>` : ''].filter(Boolean).join('<br>');
    const senders = state.senders.length
      ? `${group('settings.categories.senders')}
      <div class="card">${state.senders.map((s) => row({ title: esc(s.address), desc: esc(t('settings.categories.senderHelp', { name: nameOf(s.category) })), action: `cat-sender:${encodeURIComponent(s.address)}` })).join('')}</div>`
      : '';
    const body = `
      <div class="card">${row({ title: esc(t('settings.categories.on')), desc: esc(t('settings.categories.onHelp')), action: 'cat-toggle', toggle: state.enabled })}</div>
      ${text(state.signedIn ? 'settings.categories.sync' : 'settings.categories.syncLocal')} ${state.enabled ? `${group('settings.categories.list')} <div class="card"> ${categoryRows()}
        ${state.categories.length < state.limit ? row({ title: esc(t('settings.categories.add')), action: 'cat-add', cls: 'indent', lead: `<span class="add-ic">${icons.plus}</span>` }) : ''} </div>
      ${text('settings.categories.listHelp')} <div class="card">${row({ title: esc(t('settings.categories.unsure')), value: esc(nameOf(state.unsure)), action: 'cat-unsure' })}</div>
      ${group('settings.categories.sorting')} ${text('settings.categories.rules')} <div class="card">
        ${row({ title: esc(t('settings.categories.jev')), desc: jevDesc, action: 'cat-jev', toggle: state.jev.on })}
        ${row({ title: esc(t('settings.categories.key')), value: esc(t(state.jev.hasKey ? 'settings.categories.keySet' : 'settings.categories.keyMissing')), action: 'cat-key' })} </div>
      ${text('settings.categories.jevShares')} <div class="card">${row({ title: esc(t('settings.categories.again')), desc: esc(againDesc()), action: 'cat-again' })}</div> ${senders}` : ''}`;
    return { title: t('settings.categories.title'), body };
  }
  const run = async (work, done) => {
    try {
      const res = await work();
      if (res && typeof res === 'object' && Array.isArray(res.categories)) state = res;
      if (done) toast(typeof done === 'function' ? done(res) : done);
    } catch (err) { toast(err.message, 6000); }
    await prepare();
    rerender();
  };
  const move = (id, by) => {
    const ids = state.categories.map((c) => c.id);
    const i = ids.indexOf(id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    return run(() => api('categoriesReorder', ids));
  };
  async function editCategory(id) {
    const c = id ? state.categories.find((x) => x.id === id) : null;
    const notify = !(c && state.muted.includes(c.id));
    const allowed = await api('state').then((s) => s.settings.notifications !== false).catch(() => true);
    const v = await categoryDialog(c, { canDelete: state.categories.length > 1, notify, allowed });
    if (!v) return;
    if (v === 'delete') {
      if (await confirmDialog(t('settings.categories.deleteTitle', { name: c.name }), t('settings.categories.deleteHelp'), t('common.actions.delete'), true)) await run(() => api('categoriesRemove', id));
      return;
    }
    const name = v.restore ? null : c && c.preset && v.name === c.name && !c.custom.name ? undefined : v.name || null;
    const description = v.restore ? null : c && c.preset && v.description === c.description && !c.custom.description ? undefined : v.description || null;
    return run(async () => {
      const res = await api('categoriesSave', v.restore ? { id, name, description, inbox: v.inbox } : { id: id || null, name, description, color: v.color, inbox: v.inbox });
      return v.notify === notify ? res : api('categoriesSetNotify', res.saved, v.notify);
    });
  }
  async function click(a) {
    if (a === 'categories') return go('categories'), true;
    if (a.startsWith('cat-edit:')) return editCategory(a.slice(9)), true;
    if (a.startsWith('cat-up:')) return move(a.slice(7), -1), true;
    if (a.startsWith('cat-down:')) return move(a.slice(9), 1), true;
    if (a.startsWith('cat-sender:')) {
      const address = decodeURIComponent(a.slice(11));
      if (await confirmDialog(t('settings.categories.senderRemove', { sender: address }), t('settings.categories.senderRemoveHelp'), t('common.actions.delete'), true)) await run(() => api('categoriesForgetSender', address));
      return true;
    }
    switch (a) {
      case 'cat-toggle': await run(() => api('categoriesSetEnabled', !state.enabled)); break;
      case 'cat-add': await editCategory(null); break;
      case 'cat-unsure': {
        const id = await choiceDialog(t('settings.categories.unsure'), state.categories.map((c) => ({ value: c.id, label: c.name })), state.unsure);
        if (id) await run(() => api('categoriesSetUnsure', id));
        break;
      }
      case 'cat-jev':
        if (!state.jev.on && !state.jev.hasKey) { toast(t('settings.categories.needKey')); return click('cat-key'); }
        await run(() => api('categoriesSetJev', { on: !state.jev.on }));
        break;
      case 'cat-key': {
        const v = await keyDialog(state.jev.hasKey);
        if (v === 'remove') await run(() => api('categoriesSetJev', { key: null, on: false }));
        else if (v) await run(() => api('categoriesSetJev', { key: v, on: true }));
        break;
      }
      case 'cat-again': await run(() => api('categoriesSortAgain'), (count) => t('settings.categories.againDone', { count: Number(count) || 0 })); break;
      default: return false;
    }
    return true;
  }
  return { prepare, onState, onActivity, rowHtml, view, click, enabled: () => Boolean(state && state.enabled), jevOn: () => Boolean(state && state.jev.on) };
}
