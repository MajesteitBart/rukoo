// The signatures of Rukoo Voice's macOS bundles. voice/nemo-runtime/pack-macos.mjs and package-macos.mjs sign the six NeMo
// dylibs with the same flags: an ad-hoc signature with --timestamp=none is deterministic for the same bytes and file name,
// so the hashes manifest-macos.json pins survive packaging. Helpers and the app sign inside out, never --deep.
import path from 'node:path';
import { run } from './run.mjs';
import { APP, HELPERS, PROGRAM } from './workspace.mjs';
export const NEMO_DYLIBS = ['libnemo_speech_asr_c.dylib', 'libnemo_speech_asr.dylib', 'libggml.dylib', 'libggml-base.dylib', 'libggml-cpu.dylib', 'libggml-blas.dylib'];
export const AD_HOC = /^Signature=adhoc$/m;
export const HARDENED = /flags=0x[0-9a-f]+\([^)]*\bruntime\b/m;
export const ENTITLEMENTS = {
  audio: { file: path.join(APP, 'macos', 'entitlements-audio.plist'), keys: ['com.apple.security.device.audio-input'] },
  speakers: { file: path.join(APP, 'macos', 'entitlements-speakers.plist'), keys: ['com.apple.security.cs.disable-library-validation'] },
};
// The app and the recorder record audio; the speaker worker dlopens the ad-hoc signed NeMo dylibs; the others get none.
export function entitlementsFor(name) {
  if (name === PROGRAM || name === 'rukoo-voice-recorder') return ENTITLEMENTS.audio;
  return name === 'rukoo-voice-speakers' ? ENTITLEMENTS.speakers : null;
}
// A helper signs as `<bundle id>.<suffix>`, so its identifier doesn't change from build to build.
export const helperId = (bundleId, name) => `${bundleId}.${name.replace(/^rukoo-voice-/, '')}`;
export function codesignArgs(target, { signer = '-', entitlements, identifier } = {}) {
  const args = ['--force', '--sign', signer, '--options', 'runtime', signer === '-' ? '--timestamp=none' : '--timestamp'];
  if (identifier) args.push('--identifier', identifier);
  if (entitlements) args.push('--entitlements', entitlements);
  args.push(target);
  return args;
}
export function codesign(target, options = {}) {
  run('codesign', codesignArgs(target, options));
}
export function signBundle(appDir, label, bundleId, sign) {
  for (const name of HELPERS) {
    const entitlements = entitlementsFor(name)?.file ?? null;
    const identifier = helperId(bundleId, name);
    sign(path.join(appDir, 'Contents', 'MacOS', name), entitlements, identifier);
    console.log(`  signed ${name} as ${identifier}${entitlements ? ` with ${path.basename(entitlements)}` : ''}`);
  }
  sign(appDir, ENTITLEMENTS.audio.file);
  console.log(`  signed ${label} with ${path.basename(ENTITLEMENTS.audio.file)}`);
}
const described = (target) => run('codesign', ['-d', '-vv', target], { allowFailure: true });
const entitlementsXml = (target) => run('codesign', ['-d', '--entitlements', ':-', target], { allowFailure: true });
export function signatureInfo(target) {
  const out = described(target);
  const text = `${out.stdout ?? ''}${out.stderr ?? ''}`;
  if (out.status !== 0) throw new Error(`codesign could not read ${target}:\n${text.trim()}`);
  return text;
}
export function entitlementsOf(target) {
  const out = entitlementsXml(target);
  const text = `${out.stdout ?? ''}`.trim();
  if (!text) {
    if (out.status !== 0) throw new Error(`codesign could not read the entitlements of ${target}`);
    return [];
  }
  const converted = run('plutil', ['-convert', 'json', '-o', '-', '-'], { input: text });
  let parsed;
  try {
    parsed = JSON.parse(converted.stdout);
  } catch (error) {
    throw new Error(`codesign printed entitlements for ${target} that aren't a plist: ${error.message}`);
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (value !== true) throw new Error(`${target} has ${key} set to ${JSON.stringify(value)} instead of true`);
  }
  return Object.keys(parsed).sort();
}
// True when the file already carries the ad-hoc hardened-runtime signature without entitlements a NeMo dylib gets.
export function isAdHocHardened(target) {
  const out = described(target);
  const text = `${out.stdout ?? ''}${out.stderr ?? ''}`;
  return out.status === 0 && AD_HOC.test(text) && HARDENED.test(text) && `${entitlementsXml(target).stdout ?? ''}`.trim().length === 0;
}
