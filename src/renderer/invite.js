import { t } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, toast, showMenu, dialog, menuCount, closeMenuNumber } from './ui.js';
import { modeShownNow } from './mode-check.js';
import { whenText, titleOf } from './calendar-shared.js';
import { closeButton } from './dom.js';

const RESPONSES = ['accepted', 'tentative', 'declined'];
const who = (p) => (p ? p.name || p.address : '');
function kindLine(inv) {
  const name = who(inv.organizer);
  if (inv.method === 'REPLY') {
    const guest = (inv.attendees || []).find((a) => a.response !== 'needsAction') || (inv.attendees || [])[0];
    const answer = guest && RESPONSES.includes(guest.response) ? guest.response : 'accepted';
    return t(`invite.card.replied.${answer}`, { name: who(guest) || name });
  }
  if (inv.cancelled) return name ? t('invite.card.cancelledBy', { name }) : t('invite.card.cancelled');
  if (inv.method === 'REQUEST' && name && !inv.organizer.self) return inv.sequence > 0 ? t('invite.card.updatedFrom', { name }) : t('invite.card.from', { name });
  return t('invite.card.event');
}
const answerable = (inv, state) => inv.method === 'REQUEST' && !inv.cancelled && !(inv.organizer && inv.organizer.self) && Boolean(inv.me || (state && state.account));
const chosen = (inv, state) => (state && state.event && state.event.canRespond ? state.event.response : (state && state.answered) || inv.response);
function note(inv, state) {
  if (!state) return t('invite.card.looking');
  const e = state.event;
  if (e && e.canRespond && answerable(inv, state)) return t('invite.card.viaCalendar');
  if (answerable(inv, state) && inv.organizer && inv.organizer.address) return t(state.answered ? 'invite.card.answeredByEmail' : 'invite.card.byEmail', { address: inv.organizer.address });
  if (e) return t('invite.card.inCalendar');
  if (state.added) return t('invite.card.addedNote');
  return t('invite.card.notInCalendar');
}
export function rsvpHtml(current, attr) {
  const index = RESPONSES.indexOf(current);
  const at = Math.max(index, 0);
  const question = t('calendar.rsvp.question');
  const answers = RESPONSES.map((r, i) => `<button type="button" role="radio" aria-checked="${i === index}" tabindex="${i === at ? 0 : -1}" data-${attr}="${r}"><span class="seg-label">${esc(t(`calendar.rsvp.${r}`))}</span></button>`).join('');
  return `<div class="rsvp"><span class="rsvp-q" aria-hidden="true">${esc(question)}</span><div class="segmented rsvp-seg ${index < 0 ? 'unanswered' : ''}" role="radiogroup" aria-label="${esc(question)}" style="--n:${RESPONSES.length};--i:${at}"><span class="seg-thumb" aria-hidden="true"></span>${answers}</div></div>`;
}
export function rsvpStatusHtml(current, line, cls = '') {
  const pill = RESPONSES.includes(current) ? `<span class="rsvp-pill ${current}">${esc(t(`calendar.rsvp.status.${current}`))}</span>` : '';
  return `<div class="rsvp-status ${cls}">${pill}<span class="rsvp-note">${esc(line)}</span></div>`;
}
export function rsvpSending(root, response) {
  const group = root.querySelector('.rsvp-seg');
  if (!group) return;
  const index = RESPONSES.indexOf(response);
  group.classList.remove('unanswered');
  group.style.setProperty('--i', String(Math.max(index, 0)));
  group.setAttribute('aria-busy', 'true');
  group.querySelectorAll('[role="radio"]').forEach((b, i) => { b.setAttribute('aria-checked', String(i === index)); b.setAttribute('aria-disabled', 'true'); });
}
export function rsvpTabStop(radio) {
  const group = radio.closest('.rsvp-seg');
  if (group) group.querySelectorAll('[role="radio"]').forEach((r) => (r.tabIndex = r === radio ? 0 : -1));
}
export function rsvpKeys(ev) {
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  const radio = ev.target.closest?.('.rsvp-seg [role="radio"]');
  if (!radio || !keys.includes(ev.key) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  const radios = [...radio.closest('.rsvp-seg').querySelectorAll('[role="radio"]')];
  const n = radios.length;
  const at = radios.indexOf(radio);
  const back = ev.key === 'ArrowLeft' || ev.key === 'ArrowUp';
  const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? n - 1 : (at + (back ? n - 1 : 1)) % n;
  ev.preventDefault();
  ev.stopPropagation();
  rsvpTabStop(radios[next]);
  radios[next].focus();
}
function actionOf(inv, state) {
  if (!state) return null;
  if (state.event || state.added) return 'open';
  return !inv.cancelled && inv.method !== 'REPLY' && !(inv.irregular && !Number.isFinite(inv.rid)) ? 'add' : null;
}
function actionHtml(kind, style) {
  const add = kind === 'add';
  const label = !add ? t('invite.card.open') : style === 'quiet' ? t('invite.addWithoutAnswer') : t('invite.card.add');
  const cls = { quiet: 'link-btn', button: 'btn sm', primary: 'primary invite-act' }[style];
  return `<button type="button" class="${cls}" data-invite="${kind}"${add ? ' aria-haspopup="menu"' : ''}>${add ? icons.calendarPlus : icons.calendar}<span>${esc(label)}</span></button>`;
}
const inviteRow = (icon, html) => `<div class="invite-row">${icons[icon]}${html}</div>`;
export function inviteHtml(inv, state = null, { plain = false, footer = false } = {}) {
  const guests = inv.attendees || [];
  const rows = [];
  if (inv.meeting && !inv.cancelled) rows.push(inviteRow('video', `<button class="link-btn" data-invite="join">${esc(t('calendar.event.join'))}</button>`));
  if (inv.location) rows.push(inviteRow('pin', `<span class="sel">${esc(inv.location)}</span>`));
  if (guests.length) {
    const names = guests.slice(0, 6).map((g) => (g.self ? t('invite.card.you') : who(g)) + (g.organizer ? ` (${t('invite.card.organizer')})` : '')).join(', ');
    const more = guests.length > 6 ? `, ${t('calendar.guests.more', { count: guests.length - 6 })}` : '';
    rows.push(inviteRow('people', `<span><span class="invite-count">${esc(t('calendar.guests.count', { count: guests.length }))}</span> ${esc(names + more)}</span>`));
  }
  const current = chosen(inv, state);
  const canAnswer = !plain && answerable(inv, state);
  const rsvp = canAnswer ? rsvpHtml(current, 'invite-answer') : '';
  const kind = plain ? null : actionOf(inv, state);
  const action = !kind ? '' : canAnswer ? actionHtml(kind, 'quiet') : footer ? '' : actionHtml(kind, 'button');
  const line = plain || footer ? '' : canAnswer ? rsvpStatusHtml(current, note(inv, state), 'invite-note') : `<div class="invite-note">${esc(note(inv, state))}</div>`;
  return `<section class="invite ${inv.cancelled ? 'cancelled' : ''}" aria-label="${esc(t('invite.card.label'))}"> <div class="invite-head"> <span class="invite-icon">${icons.calendar}</span>
      <div class="invite-titles"> <div class="invite-kind">${esc(kindLine(inv))}</div> <h3 class="invite-title sel">${esc(titleOf(inv))}</h3>
        <div class="invite-when">${esc(whenText(inv))}${inv.series ? ` · ${esc(t('calendar.event.series'))}` : ''}</div> </div>
      ${inv.cancelled ? `<span class="pill invite-pill">${esc(t('invite.card.cancelled'))}</span>` : ''} </div> ${rows.join('')}
    ${rsvp || action ? `<div class="invite-foot">${rsvp}<span class="spacer"></span>${action}</div>` : ''} ${line} </section>`;
}
function drawFooter(foot, inv, state, plain) {
  const close = foot.querySelector('.invite-close');
  foot.querySelectorAll('.invite-foot-note, [data-invite]').forEach((x) => x.remove());
  if (plain || !close) return;
  const canAnswer = answerable(inv, state);
  foot.insertAdjacentHTML('afterbegin', canAnswer ? rsvpStatusHtml(chosen(inv, state), note(inv, state), 'invite-foot-note') : `<div class="invite-foot-note">${esc(note(inv, state))}</div>`);
  const kind = canAnswer ? null : actionOf(inv, state);
  if (kind) close.insertAdjacentHTML('afterend', actionHtml(kind, 'primary'));
}
function focusOf(root) {
  const at = document.activeElement;
  if (!root || !at || !root.contains(at)) return null;
  if (at.closest('.rsvp-seg')) return '.rsvp-seg [tabindex="0"]';
  return at.dataset.invite ? `[data-invite="${at.dataset.invite}"]` : null;
}
export async function mountInvite(el, source, inv, { openEvent, onDone, calendarOn = () => true, signal = null, footer = null } = {}) {
  let state = null;
  let busy = false;
  let focused = false;
  let picker = 0;
  const draw = () => {
    if (!el.isConnected) return;
    const current = state ? state.invite : inv;
    const plain = !calendarOn();
    const had = focusOf(el) || focusOf(footer);
    el.innerHTML = inviteHtml(current, state, { plain, footer: Boolean(footer) });
    if (footer) drawFooter(footer, current, state, plain);
    if (had) (el.querySelector(had) || footer?.querySelector(had))?.focus();
    const act = footer && footer.querySelector('[data-invite]');
    if (act && !focused) { focused = true; if (document.activeElement === footer.querySelector('.invite-close')) act.focus(); }
    const at = document.activeElement;
    if (footer && (!at || at === document.body)) (act || footer.querySelector('.invite-close'))?.focus();
  };
  const stop = new AbortController();
  if (signal) signal.addEventListener('abort', () => stop.abort(), { once: true });
  const onModes = () => {
    if (!el.isConnected) return stop.abort();
    if (!calendarOn()) { closeMenuNumber(picker); picker = 0; }
    if (calendarOn() && !state) load().catch(() => draw()); else draw();
  };
  if (!signal || !signal.aborted) document.addEventListener('rukoo:modes-changed', onModes, { signal: stop.signal });
  const stillOn = async () => calendarOn() && (await modeShownNow('calendar')) && calendarOn();
  const load = async () => {
    try { state = await api('inviteState', source); } catch (err) { if (!inv) throw err; state = { invite: inv, event: null, answered: null, added: null }; }
    draw();
  };
  const onClick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.inviteAnswer) rsvpTabStop(b);
    if (busy) return;
    const current = state ? state.invite : inv;
    if (!calendarOn() && b.dataset.invite !== 'join') return;
    if (b.dataset.inviteAnswer) {
      const answer = b.dataset.inviteAnswer;
      if (b.getAttribute('aria-checked') === 'true') return;
      busy = true;
      rsvpSending(el, answer);
      try {
        if (!(await stillOn().catch(() => false))) return draw();
        try {
          const res = await api('inviteAnswer', source, answer);
          toast(res.via === 'email' ? t('invite.card.sent', { address: res.to }) : t(`calendar.rsvp.sent.${answer}`));
        } catch (err) { toast(err.message, 5000); }
        await load().catch(() => draw());
      } finally { busy = false; }
      return;
    }
    if (b.dataset.invite === 'join' && current.meeting) return api('openExternal', current.meeting);
    if (b.dataset.invite === 'open') { const target = state.event || state.added; onDone && onDone(); return openEvent && openEvent(target.id, target.start); }
    if (b.dataset.invite === 'add') picker = await addMenu(b, source, async () => load(), stillOn);
  };
  el.addEventListener('click', onClick);
  el.addEventListener('keydown', rsvpKeys);
  if (footer) footer.addEventListener('click', onClick, { signal: stop.signal });
  if (inv) draw();
  if (inv && !calendarOn()) return;
  await load();
}
async function addMenu(anchor, source, after, stillOn = async () => true) {
  const list = await api('calendarList').catch(() => []);
  if (!(await stillOn())) return 0;
  const items = [];
  for (const acc of list) {
    const cals = (acc.calendars || []).filter((c) => c.writable);
    if (!cals.length) continue;
    items.push({ heading: acc.email });
    for (const c of cals) {
      items.push({
        label: c.name,
        action: async () => {
          if (!(await stillOn())) return;
          try {
            await api('inviteAdd', source, { accountId: acc.id, calendarId: c.id });
            toast(t('invite.card.added', { calendar: c.name }));
          } catch (err) { toast(err.message, 5000); }
          await after();
        }
      });
    }
  }
  if (!items.length) { toast(t('invite.card.noCalendar')); return 0; }
  showMenu(anchor, items, { align: 'left' });
  return menuCount();
}
export function openInviteFile(token, { openEvent, calendarOn = () => true }) {
  let close = null;
  const gone = new AbortController();
  document.addEventListener('rukoo:modes-changed', () => { if (!calendarOn() && close) close(null); }, { signal: gone.signal });
  dialog({
    title: t('invite.dialog.title'),
    wide: true,
    buttons: [closeButton()],
    render(body, done) {
      close = done;
      const box = body.closest('.dialog');
      box.classList.add('invite-dialog');
      const footer = box.querySelector('.buttons');
      const closeBtn = footer.querySelector('button');
      closeBtn.classList.add('invite-close');
      const group = document.createElement('div');
      group.className = 'invite-foot-btns';
      closeBtn.replaceWith(group);
      group.append(closeBtn);
      body.innerHTML = `<div class="invite-slot"></div>`;
      mountInvite(body.querySelector('.invite-slot'), { file: token }, null, { openEvent, calendarOn, signal: gone.signal, footer, onDone: () => close && close(null) }).catch((err) => {
        done(null);
        toast(err.message, 5000);
      });
    }
  }).then(() => gone.abort());
}
