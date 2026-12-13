// Runs commands for voice/scripts/package-macos.mjs without letting a secret reach the public release log: notarytool takes
// the password on its command line, so every error and echoed line has the SECRET_ENV values replaced with ***.
// APPLE_TEAM_ID and APPLE_SIGNING_IDENTITY stay readable: both are in the signature of every app they sign.
import { spawnSync } from 'node:child_process';
export const SECRET_ENV = ['APPLE_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'MAC_CSC_KEY_PASSWORD'];
export function secretValues(env = process.env) {
  return SECRET_ENV.map((name) => env[name]).filter((value) => typeof value === 'string' && value.length > 0);
}
// Longest first, so a secret that contains another is replaced whole.
export function redact(text, secrets = secretValues()) {
  let out = String(text);
  for (const secret of [...new Set(secrets)].sort((a, b) => b.length - a.length)) out = out.split(secret).join('***');
  return out;
}
export function run(file, args, options = {}) {
  const env = options.env ?? process.env;
  const secrets = secretValues(env);
  const result = spawnSync(file, args, { encoding: 'utf8', stdio: options.inherit ? 'inherit' : 'pipe', input: options.input, cwd: options.cwd, env });
  if (result.error) {
    const hint = result.error.code === 'ENOENT' && file === 'cargo' ? ' Rust is in ~/.cargo/bin, which is not always on PATH.' : '';
    throw new Error(redact(`couldn't run ${file}: ${result.error.message}.${hint}`, secrets));
  }
  if (options.echo) {
    if (result.stdout) process.stdout.write(redact(result.stdout, secrets));
    if (result.stderr) process.stderr.write(redact(result.stderr, secrets));
  }
  if (result.status !== 0 && !options.allowFailure) {
    const said = options.echo ? '' : `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    throw new Error(redact(`${file} ${args.join(' ')} failed with exit code ${result.status}${said ? `: ${said}` : ''}`, secrets));
  }
  return result;
}
export function notarize(file, env = process.env) {
  run('xcrun', ['notarytool', 'submit', file, '--apple-id', env.APPLE_ID, '--password', env.APPLE_PASSWORD, '--team-id', env.APPLE_TEAM_ID, '--wait'], { echo: true, env });
}
