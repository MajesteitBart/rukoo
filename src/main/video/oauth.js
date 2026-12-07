'use strict';
// Video sign-in: OAuth 2.0 for native apps with a loopback redirect and PKCE (RFC 8252, 7636); Zoom matches 127.0.0.1, Microsoft localhost, any port.
const { t } = require('../../i18n');
const { LoopbackAuth, base64url } = require('../oauth-loopback');
// A token request that hangs would hold up the booking behind it.
const TOKEN_TIMEOUT = 30000, FLOW_ERRORS = { cancelled: 'errors.video.cancelled', timeout: 'errors.video.timeout', denied: 'errors.video.denied' };
// code: cancelled, denied, timeout, network, renew (stored sign-in broke), off (not connected), unavailable (no client), not_found, refused, failed.
function videoError(code, message) { const err = new Error(message); err.video = true; err.code = code; return err; }
class OAuthFlow extends LoopbackAuth {
  async signIn(provider, client) {
    const service = provider.name; const error = (code) => videoError(code, t(FLOW_ERRORS[code], { service }));
    const denied = (reason) => !reason || reason === 'access_denied' ? error('denied') : videoError('failed', t('errors.video.request', { service, reason }));
    return this.authorize(provider, client, { error, denied }, async (form, redirectUri) => {
      const tokens = await this.token(provider, client, form); return { ...tokens, redirectUri };
    });
  }
  // Any refusal of a refresh means the stored sign-in no longer works ('renew').
  refresh(provider, client, refreshToken) {
    const form = { grant_type: 'refresh_token', refresh_token: refreshToken };
    if (provider.refreshScopes && provider.scopes) form.scope = provider.scopes.join(' ');
    return this.token(provider, client, form, { refreshing: true });
  }
  // Zoom takes a confidential client's id and secret as Basic authentication; a public client, and Microsoft, send the id in the form.
  async token(provider, client, form, { refreshing = false } = {}) {
    const name = provider.name; const connection = () => videoError('network', t('errors.video.connection', { service: name }));
    const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body = { ...form };
    if (client.secret && provider.basicAuth) headers.authorization = `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString('base64')}`;
    else { body.client_id = client.id; if (client.secret) body.client_secret = client.secret; }
    let res;
    try {
      res = await this.fetch(provider.token, { method: 'POST', headers, body: new URLSearchParams(body).toString(), redirect: 'error', signal: AbortSignal.timeout(TOKEN_TIMEOUT) });
    } catch (_) { throw connection(); }
    let answer = {};
    try { answer = await res.json(); } catch (_) { if (res.ok) throw connection(); } // An answer cut off halfway has no token in it.
    if (res.ok && answer && typeof answer.access_token === 'string') return answer;
    if (res.status >= 500 || res.status === 429) throw connection();
    if (refreshing || (answer && answer.error === 'invalid_grant')) throw videoError('renew', t('errors.video.expired', { service: name }));
    const reason = (answer && (answer.error_description || answer.reason || answer.error)) || res.status;
    throw videoError('failed', t('errors.video.request', { service: name, reason: String(reason).split(/\r?\n/)[0].slice(0, 200) }));
  }
}
module.exports = { OAuthFlow, videoError, base64url };
