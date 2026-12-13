import { t } from '../i18n.js';

export const ACTIONS = [
  { key: 'reply', icon: 'mail', needsEmail: true,
    prompt: 'Draft a reply to this email in my voice, in the language of the email. First gather what you need: earlier mail with this person (search_mail), your memory, my notes and any other system you can reach. Then put the reply in the composer with write_draft. Keep it short. Afterwards tell me in one or two sentences what you assumed or left open.' },
  { key: 'brief', icon: 'search', needsEmail: true,
    prompt: 'Before I reply: who is this, what is our history and what do I need to know or decide? Search my other mail, your memory, my notes and the other systems you can reach. Show the most useful sources with show_sources, then give me a short brief. Do not change anything.' },
  { key: 'tasks', icon: 'list', needsEmail: true,
    prompt: 'Extract the follow-up actions from this email, with owner and due date where you can tell. Show them with show_plan. Then propose adding them to my task system with propose_action. Do not create anything until I approve.' },
  { key: 'team', icon: 'arrow-right', needsEmail: true,
    prompt: 'Who on my team should know about this? Instead of forwarding the email, write a short message for the right channel (Slack, Mattermost, WhatsApp, Telegram or whatever you use for them) with the key points and the Message-ID so they can find it. Propose it with propose_action and only send it after I approve.' },
  { key: 'update', icon: 'layers', needsEmail: true,
    prompt: 'Record this email where it belongs: CRM contact or deal, my notes, Linear, Todoist or anything else you manage for me. Show the planned updates with show_plan and propose each one with propose_action. After I approve, do it and update the plan with links.' },
  { key: 'unsubscribe', icon: 'x', needsEmail: true, needsUnsubscribe: true,
    prompt: 'Unsubscribe me from this sender with mail_action (action "unsubscribe"), and propose archiving their other mail in my inbox with mail_action.' },
  { key: 'summary', icon: 'sparkle', needsEmail: true, prompt: 'Summarize this email and its thread in at most three bullets, then tell me whether it needs a reply from me and by when.' },
  { key: 'triage', icon: 'clock', needsEmail: false,
    prompt: 'Look at my inbox across all accounts with search_mail and tell me what needs my attention today, most urgent first, with one line per email. Show the emails as sources with show_sources (use the message ids).' }
];
const translated = (a, base) => {
  Object.defineProperty(a, 'label', { get: () => t(`${base}.${a.key}.label`), enumerable: true });
  Object.defineProperty(a, 'description', { get: () => t(`${base}.${a.key}.description`), enumerable: true });
};
for (const a of ACTIONS) translated(a, 'agent.actions');
export const MEETING_ACTIONS = [
  { key: 'catchup', icon: 'clock',
    prompt: 'Catch me up on this meeting. Read what was said since you last read it with read_meeting_transcript, then tell me in a few short bullets what was discussed, what was decided and what is still open. Keep it brief: I am in the meeting.' },
  { key: 'asked', icon: 'person',
    prompt: 'What did the others in this meeting ask me or expect from me? Read the transcript with read_meeting_transcript (since "start") and list each question or request: who asked it, what they asked, and whether I already answered it.' },
  { key: 'notes', icon: 'pen',
    prompt: 'Write the notes of this meeting with your own meeting-notes skill, and store them where I keep notes. Read the whole transcript with read_meeting_transcript (since "start") and my own notes with read_meeting_notes. Tell me where you stored them.' },
  { key: 'followup', icon: 'mail',
    prompt: 'Draft the follow-up email for this meeting to the people who were in it: thanks, what we decided, and who does what by when. Read the transcript with read_meeting_transcript (since "start") and my notes with read_meeting_notes, find the attendees in the calendar with list_events, then put the draft in the composer with write_draft (mode "new"). Do not send anything.' }
];
for (const a of MEETING_ACTIONS) { a.action = `meeting-${a.key}`; translated(a, 'agent.meetingActions'); }
const byKey = (list, key) => list.find((a) => a.key === String(key || '').replace(/^\//, '')) || null;
export const meetingActionByKey = (key) => byKey(MEETING_ACTIONS, key);
export const SHORTCUT_ICONS = ['sparkle', 'mail', 'search', 'list', 'arrow-right', 'layers', 'clock', 'file', 'pen', 'calendar', 'person', 'globe', 'chart', 'link', 'check', 'shield', 'info', 'x'];
export const SHORTCUT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SHORTCUT_RESERVED = new Set(['approved', 'declined', 'skill', 'shortcut']);
export const SHORTCUTS_MAX = 40;
export const SHORTCUT_LABEL_MAX = 60;
export const SHORTCUT_PROMPT_MAX = 4000;
function makeShortcut(entry, base) {
  const e = entry || {};
  if (!base) {
    const when = e.when === 'always' ? 'always' : 'email';
    return { key: e.key, custom: true, hidden: Boolean(e.hidden), icon: SHORTCUT_ICONS.includes(e.icon) ? e.icon : 'sparkle', when, needsEmail: when === 'email', label: e.label, description: e.label, prompt: e.prompt, action: 'shortcut' };
  }
  const edited = { label: e.label || '', prompt: e.prompt || '' };
  const s = { key: base.key, custom: false, hidden: Boolean(e.hidden), icon: base.icon, needsEmail: base.needsEmail, needsUnsubscribe: Boolean(base.needsUnsubscribe), edited, defaultPrompt: base.prompt, action: base.key };
  Object.defineProperty(s, 'defaultLabel', { get: () => base.label, enumerable: true });
  Object.defineProperty(s, 'label', { get: () => s.edited.label || base.label, enumerable: true });
  Object.defineProperty(s, 'description', { get: () => (s.edited.label ? base.label : base.description), enumerable: true });
  Object.defineProperty(s, 'prompt', { get: () => s.edited.prompt || base.prompt, enumerable: true });
  return s;
}
export function shortcutList(stored) {
  const out = [];
  const seen = new Set();
  for (const e of Array.isArray(stored) ? stored : []) {
    if (!e || typeof e.key !== 'string' || seen.has(e.key)) continue;
    const base = ACTIONS.find((a) => a.key === e.key) || null;
    if (!base && !(e.custom && e.label && e.prompt)) continue;
    seen.add(e.key);
    out.push(makeShortcut(e, base));
  }
  ACTIONS.forEach((a, i) => {
    if (seen.has(a.key)) return;
    const before = ACTIONS.slice(0, i).reverse().find((p) => seen.has(p.key));
    out.splice(before ? out.findIndex((s) => s.key === before.key) + 1 : 0, 0, makeShortcut(null, a));
    seen.add(a.key);
  });
  return out;
}
export function storedShortcuts(list) {
  const entries = list.map((s) => {
    const hidden = s.hidden ? { hidden: true } : {};
    if (s.custom) return { key: s.key, custom: true, label: s.label, prompt: s.prompt, icon: s.icon, when: s.when, ...hidden };
    return { key: s.key, ...hidden, ...(s.edited.label ? { label: s.edited.label } : {}), ...(s.edited.prompt ? { prompt: s.edited.prompt } : {}) };
  });
  const plain = entries.length === ACTIONS.length && entries.every((e, i) => Object.keys(e).length === 1 && e.key === ACTIONS[i].key);
  return plain ? null : entries;
}
export const shortcutByKey = (list, key) => list.find((s) => s.key === String(key || '').replace(/^\//, '')) || null;
export function applies(s, message) {
  if (s.custom) return s.when === 'always' || Boolean(message);
  if (!message) return !s.needsEmail;
  if (s.needsUnsubscribe && !message.unsubscribe) return false;
  return s.needsEmail;
}
export const actionsFor = (message, list) => list.filter((s) => !s.hidden && applies(s, message));
export const commandsFor = (message, list) =>
  list.filter((s) => s.key === 'triage' || (s.custom && s.when === 'always') || applies(s, message)).map((s) => ({ name: s.key, label: s.label, description: s.description, icon: s.icon }));
export const skillCommands = (skills, list) =>
  (Array.isArray(skills) ? skills : []).filter((s) => s && typeof s.name === 'string' && !shortcutByKey(list, s.name)).map((s) => ({ name: s.name, label: s.description, description: s.description, icon: 'file', skill: true }));
