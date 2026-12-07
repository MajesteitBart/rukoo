'use strict';
// Where the Rukoo Voice discovery file is (voice/PROTOCOL.md). Pure, with the platform's separators, so voice/fixtures/protocol-vectors.json tests all.
const path = require('path');
const os = require('os');
const value = (env, name) => { const v = env(name); return typeof v === 'string' && v !== '' ? v : null; };
// Voice's default data folder on a platform, or null when the environment doesn't say where home is.
function voiceDataDir(platform, env) {
  if (platform === 'win32') {
    const local = value(env, 'LOCALAPPDATA') || (value(env, 'USERPROFILE') && path.win32.join(value(env, 'USERPROFILE'), 'AppData', 'Local'));
    return local ? path.win32.join(local, 'Rukoo Voice') : null;
  }
  const home = value(env, 'HOME');
  if (platform === 'darwin') return home ? path.posix.join(home, 'Library', 'Application Support', 'Rukoo Voice') : null;
  const state = value(env, 'XDG_STATE_HOME') || (home && path.posix.join(home, '.local', 'state'));
  return state ? path.posix.join(state, 'rukoo-voice') : null;
}
function bridgePath(side, platform, env) {
  const join = platform === 'win32' ? path.win32.join : path.posix.join; const override = value(env, 'RUKOO_VOICE_BRIDGE');
  if (override) return override;
  // A development or test profile never finds the installed Voice, so it can't start or stop a real meeting.
  const dev = side === 'voice' ? value(env, 'RUKOO_VOICE_DATA_DIR') : value(env, 'SEM_DATA_DIR');
  if (dev) return join(dev, side === 'voice' ? 'bridge.json' : 'voice-bridge.json');
  const dir = voiceDataDir(platform, env); return dir ? join(dir, 'bridge.json') : null;
}
// The path for this Rukoo. Home comes from the OS when the environment lacks it.
function bridgePathHere(env = process.env, platform = process.platform) {
  return bridgePath('rukoo', platform, (name) => {
    const v = env[name]; if (typeof v === 'string' && v !== '') return v;
    if (name === 'HOME' || name === 'USERPROFILE') return os.homedir();
    return undefined;
  });
}
module.exports = { bridgePath, bridgePathHere, voiceDataDir };
