// The Cargo workspace, the five programs and the command-line plumbing that package-macos.mjs and dev-app-macos.mjs share.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const VOICE = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
export const ROOT = path.dirname(VOICE);
export const APP = path.join(VOICE, 'crates', 'voice-app');
export const PROGRAM = 'rukoo-voice';
export const HELPERS = ['rukoo-voice-recorder', 'rukoo-voice-local', 'rukoo-voice-speakers', 'rukoo-voice-screen'];
export const crateOf = (program) => program.replace(/^rukoo-/, '');
export const CRATES = ['voice-app', ...HELPERS.map(crateOf)];
export function targetDir() {
  return process.env.CARGO_TARGET_DIR ? path.resolve(process.env.CARGO_TARGET_DIR) : path.join(VOICE, 'target');
}
export function workspaceVersion() {
  const text = fs.readFileSync(path.join(VOICE, 'Cargo.toml'), 'utf8');
  const section = text.split(/^\[/m).find((part) => part.startsWith('workspace.package]'));
  const match = section && /^version\s*=\s*"([^"]+)"/m.exec(section);
  if (!match) throw new Error('voice/Cargo.toml has no [workspace.package] version');
  return match[1];
}
export function cargoBuild({ profile, shown, programs, sherpa, cargo }) {
  const target = targetDir();
  if (!process.env.SHERPA_ONNX_ARCHIVE_DIR) {
    console.log(`SHERPA_ONNX_ARCHIVE_DIR isn't set, so the build ${sherpa} ${path.join(target, 'sherpa-onnx-prebuilt')}; set it to share one copy between target folders`);
  }
  console.log(`building ${shown.join(', ')} (${profile}) into ${target}`);
  cargo();
  const bin = path.join(target, profile);
  for (const name of programs) {
    const file = path.join(bin, name);
    if (!fs.existsSync(file)) throw new Error(`cargo reported success but ${file} isn't there`);
  }
  return bin;
}
// `flags` maps each option (`--key`, also given as `--key=value`) to a handler; `take(message)` reads its value.
export function parseFlags(argv, flags, unknown, rest) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (rest && arg === '--') return rest(argv.slice(i + 1));
    const eq = arg.indexOf('=');
    const key = eq > 0 ? arg.slice(0, eq) : arg;
    const value = eq > 0 ? arg.slice(eq + 1) : null;
    if (!Object.hasOwn(flags, key)) throw new Error(unknown(arg));
    const take = (message = `${key} needs a value`) => {
      const taken = value ?? argv[++i];
      if (!taken) throw new Error(message);
      return taken;
    };
    flags[key]({ key, value, arg, take });
  }
}
export function cliArgs(name, usage, parse) {
  try {
    return parse(process.argv.slice(2));
  } catch (error) {
    console.error(`${name}: ${error.message}\n\n${usage}`);
    process.exit(2);
  }
}
export function runMain(name, main, clean = String) {
  main().catch((error) => {
    console.error(`${name}: ${clean(error.message)}`);
    process.exitCode = 1;
  });
}
