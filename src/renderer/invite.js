// The card for a calendar invitation: in the reader above an email that carries one, and in a dialog for an .ics file
// opened with Rukoo. Main finds the event in the user's calendars and sends the answer (calendar/invitations.js).
import { t } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, toast, showMenu, dialog, menuCount, closeMenuNumber } from './ui.js';
import { modeShownNow } from './mode-check.js';
import { whenText, titleOf } from './calendar-shared.js';

const RESPONSES = ['accepted', 'tentative', 'declined'];

const who = (p) => (p ? p.name || p.address : '');

// The line above the title: what kind of message this is about the event.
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

// Whether the user can answer it: an invitation that asks them, not one they sent or one that was called off. One
// sent to a mailing list names none of the user's addresses; once main knows the account it came to, that account
// answers it. An .ics file that invites none of the user's accounts has none.
const answerable = (inv, state) =>
  inv.method === 'REQUEST' && !inv.cancelled && !(inv.organizer && inv.organizer.self) && Boolean(inv.me || (state && state.account));

// The answer the card shows as chosen: the calendar's, else the one sent by email, else what the invitation says.
function chosen(inv, state) {
  if (state && state.event && state.event.canRespond) return state.event.response;
  return (state && state.answered) || inv.response;
}

// What happens to the answer, or where the event is; empty until main has looked in the calendars.
function note(inv, state) {
  if (!state) return t('invite.card.looking');
  const e = state.event;
  if (e && e.canRespond && answerable(inv, state)) return t('invite.card.viaCalendar');
  if (answerable(inv, state) && inv.organizer && inv.organizer.address) {
    return t(state.answered ? 'invite.card.answeredByEmail' : 'invite.card.byEmail', { address: inv.organizer.address });
  }
  if (e) return t('invite.card.inCalendar');
  if (state.added) return t('invite.card.addedNote');
  return t('invite.card.notInCalendar');
}

// The answers to an invitation after "Going?": Yes, Maybe and No as one segmented control with the current answer
// chosen, on this card and on the event's card in the calendar (calendar-event.js). attr names the data attribute
// each answer carries (invite-answer, rsvp). The control is a radio group, one question with three answers, where
// ui.js segmented() builds tabs. One answer holds the Tab stop. The arrow keys move between the answers (rsvpKeys)
// and Space or Enter sends one: each answer tells the organizer, so moving through them mustn't.
export function rsvpHtml(current, attr) {
  const index = RESPONSES.indexOf(current);
  const at = Math.max(index, 0);
  const question = t('calendar.rsvp.question');
  const answers = RESPONSES.map(
    (r, i) =>
      `<button type="button" role="radio" aria-checked="${i === index}" tabindex="${i === at ? 0 : -1}" data-${attr}="${r}"><span class="seg-label">${esc(t(`calendar.rsvp.${r}`))}</span></button>`
  ).join('');
  return `<div class="rsvp"><span class="rsvp-q" aria-hidden="true">${esc(question)}</span><div class="segmented rsvp-seg ${index < 0 ? 'unanswered' : ''}" role="radiogroup" aria-label="${esc(question)}" style="--n:${RESPONSES.length};--i:${at}"><span class="seg-thumb" aria-hidden="true"></span>${answers}</div></div>`;
}

// The answer once there is one, as a status pill (Going green, Maybe orange, Not going grey), and the line that says
// where it went or goes. Before an answer only the line shows. cls: classes of its own for the element.
export function rsvpStatusHtml(current, line, cls = '') {
  const pill = RESPONSES.includes(current) ? `<span class="rsvp-pill ${current}">${esc(t(`calendar.rsvp.status.${current}`))}</span>` : '';
  return `<div class="rsvp-status ${cls}">${pill}<span class="rsvp-note">${esc(line)}</span></div>`;
}

// While an answer goes: it shows as chosen, the thumb slides to it, and the answers take no click until the card is
// drawn again with the answer main has. They stay enabled, so the focus stays on the answer that was pressed.
export function rsvpSending(root, response) {
  const group = root.querySelector('.rsvp-seg');
  if (!group) return;
  const index = RESPONSES.indexOf(response);
  group.classList.remove('unanswered');
  group.style.setProperty('--i', String(Math.max(index, 0)));
  group.setAttribute('aria-busy', 'true');
  group.querySelectorAll('[role="radio"]').forEach((b, i) => {
    b.setAttribute('aria-checked', String(i === index));
    b.setAttribute('aria-disabled', 'true');
  });
}

// Makes radio the answers' one Tab stop: after the arrow keys, and after a click, which gives it the focus. A focused
// answer without the Tab stop would let Tab leave a card that keeps Tab inside it.
export function rsvpTabStop(radio) {
  const group = radio.closest('.rsvp-seg');
  if (group) group.querySelectorAll('[role="radio"]').forEach((r) => (r.tabIndex = r === radio ? 0 : -1));
}

// The arrow keys, Home and End move the focus and the Tab stop between the answers without sending one. The keys stay
// here: the mailbox's arrow keys would open the next email.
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

// What the card offers besides the answers, once main has looked in the calendars: Open in calendar for an event in
// one of them or one the user added, Add to calendar for one that can be copied to a calendar, else nothing.
function actionOf(inv, state) {
  if (!state) return null;
  if (state.event || state.added) return 'open';
  return !inv.cancelled && inv.method !== 'REPLY' && !(inv.irregular && !Number.isFinite(inv.rid)) ? 'add' : null;
}

// The action's button. style: 'quiet', a link beside the answers, where Add reads Add without answering; 'button' on
// a card without answers; 'primary', the filled button in the footer of a file's dialog.
function actionHtml(kind, style) {
  const add = kind === 'add';
  const label = !add ? t('invite.card.open') : style === 'quiet' ? t('invite.addWithoutAnswer') : t('invite.card.add');
  const cls = { quiet: 'link-btn', button: 'btn sm', primary: 'primary invite-act' }[style];
  return `<button type="button" class="${cls}" data-invite="${kind}"${add ? ' aria-haspopup="menu"' : ''}>${add ? icons.calendarPlus : icons.calendar}<span>${esc(label)}</span></button>`;
}

// plain: Calendar is turned off (Settings > General > Tabs), so the card shows what the invitation says and leaves
// out everything that goes through the calendar: the answer, Add to calendar, Open in calendar and the note about
// them. The meeting link stays.
// footer: the card is in the dialog for a file, whose footer shows the note, and the action for an event the user
// doesn't answer (drawFooter).
export function inviteHtml(inv, state = null, { plain = false, footer = false } = {}) {
  const guests = inv.attendees || [];
  const rows = [];
  if (inv.meeting && !inv.cancelled) rows.push(`<div class="invite-row">${icons.video}<button class="link-btn" data-invite="join">${esc(t('calendar.event.join'))}</button></div>`);
  if (inv.location) rows.push(`<div class="invite-row">${icons.pin}<span class="sel">${esc(inv.location)}</span></div>`);
  if (guests.length) {
    const names = guests
      .slice(0, 6)
      .map((g) => (g.self ? t('invite.card.you') : who(g)) + (g.organizer ? ` (${t('invite.card.organizer')})` : ''))
      .join(', ');
    const more = guests.length > 6 ? `, ${t('calendar.guests.more', { count: guests.length - 6 })}` : '';
    rows.push(`<div class="invite-row">${icons.people}<span><span class="invite-count">${esc(t('calendar.guests.count', { count: guests.length }))}</span> ${esc(names + more)}</span></div>`);
  }
  const current = chosen(inv, state);
  const canAnswer = !plain && answerable(inv, state);
  const rsvp = canAnswer ? rsvpHtml(current, 'invite-answer') : '';
  const kind = plain ? null : actionOf(inv, state);
  // Beside the answers the action is a quiet link, so the question stays what the card asks. Without them it's a
  // button: on the card, or for a file in the dialog's footer.
  const action = !kind ? '' : canAnswer ? actionHtml(kind, 'quiet') : footer ? '' : actionHtml(kind, 'button');
  const line = plain || footer ? '' : canAnswer ? rsvpStatusHtml(current, note(inv, state), 'invite-note') : `<div class="invite-note">${esc(note(inv, state))}</div>`;
  return `<section class="invite ${inv.cancelled ? 'cancelled' : ''}" aria-label="${esc(t('invite.card.label'))}">
    <div class="invite-head">
      <span class="invite-icon">${icons.calendar}</span>
      <div class="invite-titles">
        <div class="invite-kind">${esc(kindLine(inv))}</div>
        <h3 class="invite-title sel">${esc(titleOf(inv))}</h3>
        <div class="invite-when">${esc(whenText(inv))}${inv.series ? ` · ${esc(t('calendar.event.series'))}` : ''}</div>
      </div>
      ${inv.cancelled ? `<span class="pill invite-pill">${esc(t('invite.card.cancelled'))}</span>` : ''}
    </div>
    ${rows.join('')}
    ${rsvp || action ? `<div class="invite-foot">${rsvp}<span class="spacer"></span>${action}</div>` : ''}
    ${line}
  </section>`;
}

// The footer of a file's dialog (openInviteFile): the note, or the answer and where it went, on the left; Close from
// dialog(); and after Close the card's action as the dialog's one filled button, for an event the user doesn't
// answer. An invitation keeps its answers and the quiet Add without answering on the card, and Close stands alone.
function drawFooter(foot, inv, state, plain) {
  const close = foot.querySelector('.invite-close');
  foot.querySelectorAll('.invite-foot-note, [data-invite]').forEach((x) => x.remove());
  if (plain || !close) return;
  const canAnswer = answerable(inv, state);
  foot.insertAdjacentHTML(
    'afterbegin',
    canAnswer ? rsvpStatusHtml(chosen(inv, state), note(inv, state), 'invite-foot-note') : `<div class="invite-foot-note">${esc(note(inv, state))}</div>`
  );
  const kind = canAnswer ? null : actionOf(inv, state);
  if (kind) close.insertAdjacentHTML('afterend', actionHtml(kind, 'primary'));
}

// What had the focus in root before a redraw, as a selector for what stands in for it after.
function focusOf(root) {
  const at = document.activeElement;
  if (!root || !at || !root.contains(at)) return null;
  if (at.closest('.rsvp-seg')) return '.rsvp-seg [tabindex="0"]';
  return at.dataset.invite ? `[data-invite="${at.dataset.invite}"]` : null;
}

// Draws the card into el and keeps it current. source: { id } of an email or { file } of an opened file.
// inv: the invitation as the email carries it, to draw before main has looked in the calendars; null asks main first.
// opts.openEvent(id, start): shows an event in the calendar view. opts.onDone: after Open in calendar.
// opts.calendarOn(): whether Calendar shows (Settings > General > Tabs). While it doesn't, the card is plain and main
// isn't asked about the calendars; turned on again (rukoo:modes-changed), the card asks and gets its actions back.
// Turned off, the card's calendar picker closes, and an answer or Add that waited on main asks main again before it
// writes. opts.signal: aborted when the card goes, such as when the reader moves on or the dialog closes; the card
// stops listening then. opts.footer: the footer of the file's dialog, which gets the note and the action
// (drawFooter); the first time it has an action, that takes the focus from Close.
export async function mountInvite(el, source, inv, { openEvent, onDone, calendarOn = () => true, signal = null, footer = null } = {}) {
  let state = null;
  let busy = false;
  let focused = false;
  // The calendar picker this card opened (menuCount), while it may still be open.
  let picker = 0;
  // The reader may have moved on to another email meanwhile.
  const draw = () => {
    if (!el.isConnected) return;
    const current = state ? state.invite : inv;
    const plain = !calendarOn();
    const had = focusOf(el) || focusOf(footer);
    el.innerHTML = inviteHtml(current, state, { plain, footer: Boolean(footer) });
    if (footer) drawFooter(footer, current, state, plain);
    if (had) (el.querySelector(had) || footer?.querySelector(had))?.focus();
    const act = footer && footer.querySelector('[data-invite]');
    if (act && !focused) {
      focused = true;
      if (document.activeElement === footer.querySelector('.invite-close')) act.focus();
    }
    // Focus the redraw took along goes to the footer's action, else Close, so it stays in the dialog: once a calendar
    // is picked, Add to calendar is gone, and the picker closed without handing the focus back.
    const at = document.activeElement;
    if (footer && (!at || at === document.body)) (act || footer.querySelector('.invite-close'))?.focus();
  };
  const stop = new AbortController();
  if (signal) signal.addEventListener('abort', () => stop.abort(), { once: true });
  const onModes = () => {
    if (!el.isConnected) return stop.abort();
    if (!calendarOn()) {
      closeMenuNumber(picker);
      picker = 0;
    }
    if (calendarOn() && !state) load().catch(() => draw());
    else draw();
  };
  if (!signal || !signal.aborted) document.addEventListener('rukoo:modes-changed', onModes, { signal: stop.signal });
  // Calendar still shows, here and as main has it now: for a write that comes after an await.
  const stillOn = async () => calendarOn() && (await modeShownNow('calendar')) && calendarOn();
  const load = async () => {
    try {
      state = await api('inviteState', source);
    } catch (err) {
      if (!inv) throw err;
      state = { invite: inv, event: null, answered: null, added: null };
    }
    draw();
  };
  const onClick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.inviteAnswer) rsvpTabStop(b);
    if (busy) return;
    const current = state ? state.invite : inv;
    // A card drawn just before Calendar went off: only the meeting link still works.
    if (!calendarOn() && b.dataset.invite !== 'join') return;
    if (b.dataset.inviteAnswer) {
      const answer = b.dataset.inviteAnswer;
      // The answer already chosen, such as Space on the answers' Tab stop: sent again it would only email the organizer
      // the same reply.
      if (b.getAttribute('aria-checked') === 'true') return;
      // The answers wait until the card shows what main made of this one.
      busy = true;
      rsvpSending(el, answer);
      try {
        if (!(await stillOn().catch(() => false))) return draw();
        try {
          const res = await api('inviteAnswer', source, answer);
          toast(res.via === 'email' ? t('invite.card.sent', { address: res.to }) : t(`calendar.rsvp.sent.${answer}`));
        } catch (err) {
          toast(err.message, 5000);
        }
        await load().catch(() => draw());
      } finally {
        busy = false;
      }
      return;
    }
    if (b.dataset.invite === 'join' && current.meeting) return api('openExternal', current.meeting);
    if (b.dataset.invite === 'open') {
      const target = state.event || state.added;
      onDone && onDone();
      return openEvent && openEvent(target.id, target.start);
    }
    if (b.dataset.invite === 'add') picker = await addMenu(b, source, async () => load(), stillOn);
  };
  el.addEventListener('click', onClick);
  el.addEventListener('keydown', rsvpKeys);
  // The footer's Close is dialog()'s own; the action beside it is the card's.
  if (footer) footer.addEventListener('click', onClick, { signal: stop.signal });
  if (inv) draw();
  // An email's own invitation is enough while Calendar is off; a file's card needs main (and opens only while
  // Calendar shows, app.js takeInviteFiles).
  if (inv && !calendarOn()) return;
  await load();
}

// The writable calendars to add the event to, by account. stillOn(): whether Calendar still shows, asked after each
// await. Returns the menu's number (menuCount), or 0 when none opened.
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
          } catch (err) {
            toast(err.message, 5000);
          }
          await after();
        }
      });
    }
  }
  if (!items.length) {
    toast(t('invite.card.noCalendar'));
    return 0;
  }
  showMenu(anchor, items, { align: 'left' });
  return menuCount();
}

// An .ics file opened with Rukoo: its card in a dialog, whose footer holds the card's note, Close and the card's action
// as the filled button (drawFooter). The action may open the calendar picker, so it isn't one of dialog()'s buttons,
// which close the dialog. calendarOn(): whether Calendar shows; the dialog closes when Calendar is turned off, and the
// card stops listening once the dialog is gone.
export function openInviteFile(token, { openEvent, calendarOn = () => true }) {
  let close = null;
  const gone = new AbortController();
  document.addEventListener(
    'rukoo:modes-changed',
    () => {
      if (!calendarOn() && close) close(null);
    },
    { signal: gone.signal }
  );
  dialog({
    title: t('invite.dialog.title'),
    wide: true,
    buttons: [{ get label() { return t('common.actions.close'); }, value: null }],
    render(body, done) {
      close = done;
      // Close and the action stay together on the right, and go under the note together when the dialog is narrow.
      const box = body.closest('.dialog');
      box.classList.add('invite-dialog');
      const footer = box.querySelector('.buttons');
      const closeButton = footer.querySelector('button');
      closeButton.classList.add('invite-close');
      const group = document.createElement('div');
      group.className = 'invite-foot-btns';
      closeButton.replaceWith(group);
      group.append(closeButton);
      body.innerHTML = `<div class="invite-slot"></div>`;
      mountInvite(body.querySelector('.invite-slot'), { file: token }, null, { openEvent, calendarOn, signal: gone.signal, footer, onDone: () => close && close(null) }).catch((err) => {
        done(null);
        toast(err.message, 5000);
      });
    }
  }).then(() => gone.abort());
}
