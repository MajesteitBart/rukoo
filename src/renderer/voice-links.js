// Where to get Rukoo Voice from inside Rukoo, and what to do while Rukoo can't use it: the Meet view's empty state and
// sidebar (meeting.js) and Settings > Meetings & Voice (meeting-settings.js). The addresses are rukoo.io's own
// (website/site/_redirects), so they follow Voice's releases. Voice runs on Windows and on Macs with Apple silicon;
// other systems get no download.
//
// No imports, so test/voice-links.test.js can load the module on its own.

const SITE = 'https://rukoo.io';

// By process.platform, as window.mail.platform gives it.
export const VOICE_DOWNLOADS = Object.freeze({
  win32: `${SITE}/download/voice-installer`,
  darwin: `${SITE}/download/voice-mac-dmg`
});

// The installer for this system, or null where Voice has none.
export function voiceDownload(platform) {
  return Object.hasOwn(VOICE_DOWNLOADS, platform) ? VOICE_DOWNLOADS[platform] : null;
}

// The catalog key of the line that says where to open Voice on this system, or that it doesn't run there.
export function voiceOpenHint(platform) {
  if (platform === 'win32') return 'meeting.empty.openWindows';
  if (platform === 'darwin') return 'meeting.empty.openMac';
  return 'meeting.empty.openOther';
}

// The next steps while Rukoo can't use Voice (v is voiceState from main), for the Meet view and Settings: a list of
// { action, icon, key, primary } in the order to show them. action: 'get' opens the download for this system, 'check'
// asks main again, 'updates' checks for a newer Rukoo. Connected and connecting need none. A Voice newer than Rukoo
// needs only the update: checking again finds the same Voice.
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
