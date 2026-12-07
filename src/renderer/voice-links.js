// Where to get Rukoo Voice and what to do while Rukoo can't use it, for the Meet view (meeting.js) and Settings
// (meeting-settings.js). The addresses are rukoo.io's own (website/site/_redirects). No imports: test/voice-links.test.js
// loads the module on its own.
const SITE = 'https://rukoo.io';
export const VOICE_DOWNLOADS = Object.freeze({ win32: `${SITE}/download/voice-installer`, darwin: `${SITE}/download/voice-mac-dmg` });
export const voiceDownload = (platform) => (Object.hasOwn(VOICE_DOWNLOADS, platform) ? VOICE_DOWNLOADS[platform] : null);
export const voiceOpenHint = (platform) => (platform === 'win32' ? 'meeting.empty.openWindows' : platform === 'darwin' ? 'meeting.empty.openMac' : 'meeting.empty.openOther');
export function voiceSteps(v, platform) {
  const status = v ? v.status : 'absent';
  const download = voiceDownload(platform);
  const check = { action: 'check', icon: 'sync', key: 'meeting.voice.checkAgain' };
  if (status === 'absent') return [download && { action: 'get', icon: 'download', key: 'meeting.voice.get' }, check].filter(Boolean);
  if (status === 'incompatible' && v.older === 'rukoo') return [{ action: 'updates', icon: 'sync', key: 'meeting.voice.checkUpdates', primary: true }];
  if (status === 'incompatible') return [download && { action: 'get', icon: 'download', key: 'meeting.voice.updateVoiceAction' }, check].filter(Boolean);
  if (status === 'insecure') return [check];
  return [];
}
