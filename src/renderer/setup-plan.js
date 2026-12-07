// The first-run setup wizard's plan (setup.js): steps, hidden tabs, Rukoo Voice's downloads and the Voice step's card. No DOM and no catalogs, so test/setup-plan.test.js checks it without a window.
import { MODES, normalizeHidden } from './modes.js';

export const MODULES = Object.freeze(['mail', 'calendar', 'meeting', 'chat', 'agent']);
export const DEFAULT_MODULES = Object.freeze({ mail: true, calendar: true, meeting: false, chat: false, agent: true });
export const needsMail = (m) => Boolean(m && (m.mail || m.calendar || m.meeting));
export function stepsOf({ modules: m = DEFAULT_MODULES, booking = false, accountWanted = false } = {}) {
  const account = m.chat || (m.calendar && booking) || accountWanted;
  return ['welcome', 'modules', needsMail(m) && 'mail', m.calendar && 'calendar', account && 'account', m.agent && 'agent', m.meeting && 'voice', 'ready'].filter(Boolean);
}
export function hiddenFor(m) {
  const off = MODES.filter((mode) => !(m && m[mode]));
  return normalizeHidden(off.length === MODES.length ? off.filter((mode) => mode !== 'mail') : off);
}
export const previewModes = (m, chatAvailable = null) => MODES.filter((mode) => m && m[mode] && (mode !== 'chat' || chatAvailable !== false));
export const osOf = (platform) => (platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : 'linux');
export const VOICE_DOWNLOADS = Object.freeze({
  windows: Object.freeze({ main: 'https://rukoo.io/download/voice-installer', alt: 'https://rukoo.io/download/voice-portable' }),
  mac: Object.freeze({ main: 'https://rukoo.io/download/voice-mac-dmg', alt: 'https://rukoo.io/download/voice-mac-zip' })
});
export function voiceCard(v) {
  if (!v || v.status === 'absent') return 'waiting';
  if (v.status === 'connected' || v.status === 'connecting') return v.status;
  if (v.status === 'incompatible') return v.older === 'rukoo' ? 'update-rukoo' : 'update-voice';
  return 'insecure';
}
export const canOpen = ({ hasMail = false, chatOnly = false } = {}) => Boolean(hasMail || chatOnly);
