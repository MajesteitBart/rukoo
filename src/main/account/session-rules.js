'use strict';
const { checkKdf, normalizeEmail } = require('./key-format');
const { serverUrl } = require('./wire');
function errorCodes(page = false) {
  return new Set(['invalid', 'unauthorized', 'locked', 'rate_limited', 'exists', 'signups_closed', 'invite_required', 'quota', 'too_large', 'not_configured',
    'network', 'server', 'invalid_email', 'weak_password', 'recovery_key', 'weak_kdf', 'no_server', 'protocol', 'signed_in', 'signed_out', 'wrong_password',
    'code_required', 'code_wrong', 'code_expired', 'code_in_use', 'mail_unavailable', 'code_format', ...(page ? ['account_changed'] : []), 'handle_taken',
    'handle_reserved', 'handle_lost', 'handle_changes', 'has_bookings', 'other_device', 'not_found', 'slot_taken', 'stale_version', 'not_active']);
}
const MIN_PASSWORD = 12, WORKSPACE_VERSIONS = [1, 2], CODE_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const validEmail = (email) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && email.length <= 320;
const codesFor = (info, purpose) => Boolean(Array.isArray(info?.features) && info.features.includes('email-codes') &&
  Array.isArray(info.emailCodes?.purposes) && info.emailCodes.purposes.includes(purpose));
function workspaceVersion(info, server) {
  const versions = info?.server === server && info?.data?.workspace?.versions;
  return Array.isArray(versions) ? Math.max(1, ...WORKSPACE_VERSIONS.filter((v) => versions.includes(v))) : 1;
}
async function serverInfo(service, url, fail, cache) {
  const server = serverUrl(url);
  if (!server) throw fail('no_server');
  const data = await service.call('GET', '/v1/info', undefined, { server });
  if (data?.protocol !== 1) throw fail('protocol');
  if (server === service.server) {
    cache({ server, data, at: service.now() });
    service.emit('info', data);
  }
  return data;
}
function checkNew(service, email, password, fail) {
  if (service.signedIn) throw fail('signed_in');
  if (!validEmail(email)) throw fail('invalid_email');
  if (typeof password !== 'string' || [...password].length < MIN_PASSWORD) throw fail('weak_password');
}
// A late answer can't displace a newer challenge. Desktop keys include the server; browser entries remember it.
async function requestCode(service, { email, purpose }, { fail, language, keyFor, fixedServer }) {
  const address = normalizeEmail(email);
  if (service.signedIn) throw fail('signed_in');
  if (!validEmail(address)) throw fail('invalid_email');
  if (purpose !== 'signup' && purpose !== 'unlock') throw fail('invalid');
  const at = service.server;
  if (fixedServer && !at) throw fail('no_server');
  const seq = ++service.codeSeq, body = { email: address, purpose, lang: language() === 'nl' ? 'nl' : 'en' };
  const data = fixedServer ? await service.call('POST', '/v1/email-code', body) : await service.call('POST', '/v1/email-code', body, { server: at });
  const challenge = data?.challenge;
  if (typeof challenge !== 'string' || !CODE_TOKEN.test(challenge)) throw fail('server');
  const expiresIn = Number.isSafeInteger(data.expiresIn) && data.expiresIn > 0 ? Math.min(data.expiresIn, 3600) : 600;
  const key = keyFor(purpose, address, at);
  if (!(service.codes.get(key)?.seq > seq)) {
    service.codes.delete(key);
    service.codes.set(key, { ...(fixedServer ? { server: at } : {}), challenge, until: service.now() + expiresIn * 1000, seq });
    while (service.codes.size > 8) service.codes.delete(service.codes.keys().next().value);
  }
  return { email: address, expiresIn };
}
function emailCodeFor(typed, getHeld, now, fail) {
  const text = typeof typed === 'string' ? typed.replace(/\s+/g, '') : '';
  if (!text) return null;
  if (CODE_TOKEN.test(text)) return { token: text };
  const digits = text.replace(/-/g, '');
  if (!/^\d{6}$/.test(digits)) throw fail('code_format');
  const held = getHeld();
  if (!held || held.until <= now()) throw fail('code_expired');
  return { challenge: held.challenge, code: digits };
}
function settleCode(codes, getKey, emailCode, err) {
  if (!emailCode) return;
  const key = getKey();
  if (!err) { codes.delete(key); return; }
  const held = codes.get(key);
  if (!held || held.challenge !== emailCode.challenge) return;
  if (err.code === 'code_expired' || (err.code === 'code_wrong' && err.details?.attemptsLeft === 0)) codes.delete(key);
}
async function signupInvite(service, { address, at, workspaceInvite, invite, typed }, fail) {
  const linked = workspaceInvite && typeof workspaceInvite === 'object' && typeof workspaceInvite.workspace === 'string' && typeof workspaceInvite.invite === 'string'
    ? { workspace: workspaceInvite.workspace.slice(0, 100), invite: workspaceInvite.invite.slice(0, 100) } : null;
  const plain = !linked && invite ? String(invite).trim() : '';
  const info = await service.serverInfo(at);
  let emailCode = null, unusable = null;
  try { emailCode = service.emailCodeFor('signup', address, at, typed); } catch (err) {
    if (!plain) throw err;
    unusable = err;
  }
  const codes = codesFor(info, 'signup');
  if (!emailCode && !plain && codes) throw fail('code_required', 403);
  const fields = linked ? { workspaceInvite: linked } : plain ? { invite: plain } : {};
  if (emailCode) fields.emailCode = emailCode;
  return { fields, codes, plain, emailCode, unusable };
}
// Retry an exhausted operator invitation using the emailed code, preserving its error details.
async function submitSignup(body, { codes, plain, emailCode, unusable }, post, settle, fail) {
  const inviteFailed = (err) => codes && plain && (err?.code === 'invite_required' || err?.code === 'code_required');
  let result;
  try {
    try { result = await post(body); } catch (err) {
      if (!emailCode || err.code !== 'invite_required' || !inviteFailed(err)) throw err;
      const { invite, ...without } = body;
      result = await post(without);
    }
  } catch (err) {
    settle(emailCode, err);
    if (!inviteFailed(err)) throw unusable && err?.code === 'code_required' ? unusable : err;
    throw unusable || (err.code === 'code_required' ? err : fail('code_required', 403));
  }
  settle(emailCode);
  return result;
}
function prelogin(data, unb64u, fail) {
  let kdf;
  try { kdf = checkKdf(data && data.kdf); } catch { throw fail('weak_kdf'); }
  try { return { kdf, salt: unb64u(data.salt, 16) }; } catch { throw fail('server'); }
}
module.exports = { MIN_PASSWORD, WORKSPACE_VERSIONS, errorCodes, validEmail, codesFor, workspaceVersion, serverInfo, checkNew, requestCode, emailCodeFor,
  settleCode, signupInvite, submitSignup, prelogin };
