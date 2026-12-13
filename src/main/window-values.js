'use strict';
const plainObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const accountText = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
function safeUrl(url) { return /^(https?:|mailto:)/i.test(String(url || '')); }
function chatNoticeTarget(open) {
  const o = plainObject(open);
  const id = (v, re) => (typeof v === 'string' && re.test(v) ? v : null);
  return { kind: 'open', ws: id(o.ws, /^w_[A-Za-z0-9_-]{22}$/), conversation: id(o.conversation, /^c_[A-Za-z0-9_-]{22}$/), seq: Number.isSafeInteger(o.seq) && o.seq >= 0 ? o.seq : null };
}
function chatDetails(err) {
  const out = { code: err.code.slice(0, 40) };
  if (typeof err.field === 'string') out.field = err.field.slice(0, 200);
  if (typeof err.scope === 'string') out.scope = err.scope.slice(0, 20);
  if (Number.isSafeInteger(err.retryAfter)) out.retryAfter = Math.min(Math.max(err.retryAfter, 0), 3600);
  if (Array.isArray(err.channels)) out.channels = err.channels.filter((c) => typeof c === 'string').slice(0, 100).map((c) => c.slice(0, 40));
  if (typeof err.member === 'string') out.member = err.member.slice(0, 40);
  if (typeof err.limit === 'string') out.limit = err.limit.slice(0, 40);
  return out;
}
function accountDetails(err, code) {
  const out = { code };
  const details = err.details || {};
  for (const [field, max] of Object.entries({ attemptsLeft: 100, retryAfter: 3600, waitSeconds: 86400 })) {
    if (Number.isSafeInteger(details[field])) out[field] = Math.min(Math.max(details[field], 0), max);
  }
  return out;
}
const accountLimits = { email: 320, password: 1000, emailCode: 200, recoveryKey: 200, invite: 200, purpose: 20 };
function accountFields(input, fields) {
  const source = plainObject(input);
  return Object.fromEntries(fields.map((field) => [field, accountText(source[field], accountLimits[field])]));
}
function accountApi(get) {
  return {
    accountStatus: () => get().status(),
    accountServerInfo: () => get().serverInfo(),
    accountEmailCode: (input) => get().requestCode(accountFields(input, ['email', 'purpose'])),
    accountSignIn: (input) => get().signIn(accountFields(input, ['email', 'password', 'emailCode'])),
    accountRecover: (input) => get().recover(accountFields(input, ['email', 'recoveryKey', 'password', 'emailCode'])),
    accountSignUp: (input) => {
      const i = plainObject(input);
      const w = plainObject(i.workspaceInvite);
      return get().signUp({
        ...accountFields(i, ['email', 'password', 'invite']),
        workspaceInvite: typeof w.workspace === 'string' && typeof w.invite === 'string' ? { workspace: w.workspace, invite: w.invite } : undefined,
        emailCode: accountText(i.emailCode, 200)
      });
    },
    accountSignOut: () => get().signOut(),
    accountDetails: () => get().details(),
    accountRemoveDevice: (id) => get().removeDevice(accountText(id, 200)),
    accountDelete: (password) => get().deleteAccount(accountText(password, 1000))
  };
}
module.exports = { plainObject, accountText, chatNoticeTarget, chatDetails, accountDetails, accountApi, safeUrl };
