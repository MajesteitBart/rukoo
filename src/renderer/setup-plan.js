// The first-run setup wizard's plan (setup.js): which steps a choice of modules brings, which tabs it hides, where
// Rukoo Voice comes from on each system and what the Voice step's card says for main's voiceState. No DOM and no
// catalogs, so test/setup-plan.test.js checks it without a window.
import { MODES, normalizeHidden } from './modes.js';

// The cards on the "What you'll use" step, in their order. Four are Rukoo's modes (modes.js), whose tabs the choice
// shows or hides through settings.hiddenModes. agent is the chat panel: it has no tab and stays in the title bar, so
// choosing it only adds the Agent step.
export const MODULES = Object.freeze(['mail', 'calendar', 'meeting', 'chat', 'agent']);

// What a new profile starts with. Meetings needs Rukoo Voice and Team chat a Rukoo account, so both wait until someone
// picks them.
export const DEFAULT_MODULES = Object.freeze({ mail: true, calendar: true, meeting: false, chat: false, agent: true });

// Mail, Calendar and Meet run on a mail account (modes.js usable), so each of them brings the Email step.
export const needsMail = (m) => Boolean(m && (m.mail || m.calendar || m.meeting));

// The steps for a choice, in order. booking: the Calendar step asked for a booking page, which runs on a Rukoo
// account. accountWanted: "I have a Rukoo account" on the Welcome step, which brings the account step whatever the
// modules are.
export function stepsOf({ modules: m = DEFAULT_MODULES, booking = false, accountWanted = false } = {}) {
  const list = ['welcome', 'modules'];
  if (needsMail(m)) list.push('mail');
  if (m.calendar) list.push('calendar');
  if (m.chat || (m.calendar && booking) || accountWanted) list.push('account');
  if (m.agent) list.push('agent');
  if (m.meeting) list.push('voice');
  list.push('ready');
  return list;
}

// settings.hiddenModes for a choice: the tabs left out, as modes.js keeps them. One mode always shows, and with no
// tab chosen (Agent chat alone) that is Mail, the one modes.js falls back on: the setting keeps it, so it says what
// shows instead of turning every tab on.
export function hiddenFor(m) {
  const off = MODES.filter((mode) => !(m && m[mode]));
  return normalizeHidden(off.length === MODES.length ? off.filter((mode) => mode !== 'mail') : off);
}

// The tabs the title bar shows for a choice, in tab order, as the wizard's preview draws them. Chat only where the
// server has team chat (chatAvailable false), as visibleModes does; unknown (null) counts as there.
export function previewModes(m, chatAvailable = null) {
  return MODES.filter((mode) => m && m[mode] && (mode !== 'chat' || chatAvailable !== false));
}

// The system the Voice step's instructions are for: 'windows', 'mac' or 'linux'.
export const osOf = (platform) => (platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : 'linux');

// Rukoo Voice's downloads on rukoo.io, which website/site/_redirects points at its newest release. main: the
// installer or disk image; alt: the zip. Linux has none yet.
export const VOICE_DOWNLOADS = Object.freeze({
  windows: Object.freeze({ main: 'https://rukoo.io/download/voice-installer', alt: 'https://rukoo.io/download/voice-portable' }),
  mac: Object.freeze({ main: 'https://rukoo.io/download/voice-mac-dmg', alt: 'https://rukoo.io/download/voice-mac-zip' })
});

// What the Voice step's connection card shows for main's voiceState (main.js voiceState, as meeting-settings.js
// reads it): 'waiting' while Voice isn't there, 'connecting', 'connected', 'update-rukoo' or 'update-voice' when the
// versions don't match, and 'insecure' when Rukoo won't trust the connection file.
export function voiceCard(v) {
  if (!v || v.status === 'absent') return 'waiting';
  if (v.status === 'connected') return 'connected';
  if (v.status === 'connecting') return 'connecting';
  if (v.status === 'incompatible') return v.older === 'rukoo' ? 'update-rukoo' : 'update-voice';
  return 'insecure';
}

// Whether "Open Rukoo" can open the window now: it runs with a mail account, or with team chat on a Rukoo account
// (app.js windowRuns). Otherwise the Ready step offers sample data and the Email step instead.
export const canOpen = ({ hasMail = false, chatOnly = false } = {}) => Boolean(hasMail || chatOnly);
