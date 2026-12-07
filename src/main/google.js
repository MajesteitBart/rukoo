'use strict';
const { t } = require('../i18n');
// OAuth 2.0 for installed apps, loopback redirect and PKCE: https://developers.google.com/identity/protocols/oauth2/native-app
const { LoopbackAuth } = require('./oauth-loopback');
const fs = require('fs');
// Google's consent screen lets a user leave the calendar scopes out, so the granted scopes are stored with the account.
const CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.calendarlist.readonly', 'https://www.googleapis.com/auth/calendar.events'];
const SCOPES = ['openid', 'email', 'profile', 'https://mail.google.com/', ...CALENDAR_SCOPES];
const ENDPOINTS = { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token' };
const TOKEN_TIMEOUT = 30000; // a hanging token request would hold up every sync of the account
const FLOW_ERRORS = { cancelled: 'errors.google.cancelled', timeout: 'errors.google.timeout' };
const oauthError = (message, code) => Object.assign(new Error(message), { oauth: true, code });
// A client file: {client_id, client_secret} (gogcli format) or Google's {installed: {...}} download.
const readClient = (file) => { const raw = JSON.parse(fs.readFileSync(file, 'utf8')); return raw.installed || raw.web || raw; };
function decodeJwtPayload(jwt) {
  const part = String(jwt || '').split('.')[1];
  return part ? JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) : {};
}

class GoogleAuth extends LoopbackAuth {
  constructor({ configPath, openBrowser, endpoints = ENDPOINTS, fetchImpl = fetch }) {
    super({ openBrowser, fetchImpl });
    Object.assign(this, { configPath, endpoints });
  }
  client() {
    if (process.env.SEM_GOOGLE_CLIENT_ID && process.env.SEM_GOOGLE_CLIENT_SECRET) return { id: process.env.SEM_GOOGLE_CLIENT_ID, secret: process.env.SEM_GOOGLE_CLIENT_SECRET };
    try {
      const c = readClient(this.configPath);
      if (c.client_id && c.client_secret) return { id: c.client_id, secret: c.client_secret };
    } catch (_) {} // no config file: Google sign-in is unavailable, app passwords still work
    return null;
  }
  available() { return Boolean(this.client()); }
  // Imports a client file the user chose (Google Cloud "OAuth client" JSON download).
  importClient(file) {
    const c = readClient(file);
    if (!c.client_id || !c.client_secret) throw new Error(t('errors.google.invalidClient'));
    fs.writeFileSync(this.configPath, JSON.stringify({ client_id: c.client_id, client_secret: c.client_secret }), { mode: 0o600 });
  }
  async signIn(loginHint) {
    const client = this.client();
    if (!client) throw oauthError(t('errors.google.notConfigured'), 'no_client');
    const provider = { host: '127.0.0.1', path: '/', auth: this.endpoints.auth, scopes: SCOPES,
      params: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', ...(loginHint ? { login_hint: loginHint } : {}) } };
    const error = (code) => oauthError(t(FLOW_ERRORS[code]), code);
    const denied = (reason) => oauthError(reason === 'access_denied' ? t('errors.google.denied') : 'Google: ' + reason, reason);
    return this.authorize(provider, client, { error, denied, requireCode: false }, async (form) => {
      const tokens = await this.tokenRequest({ ...form, client_id: client.id, client_secret: client.secret });
      const granted = String(tokens.scope || '').split(' ');
      if (!granted.includes('https://mail.google.com/')) throw oauthError(t('errors.google.scope'), 'scope');
      if (!tokens.refresh_token) throw oauthError(t('errors.google.noRefreshToken'), 'no_refresh');
      const profile = decodeJwtPayload(tokens.id_token);
      if (!profile.email) throw oauthError(t('errors.google.noEmail'), 'no_email');
      return { email: profile.email, name: profile.name || '', refreshToken: tokens.refresh_token, accessToken: tokens.access_token,
        expiresAt: Date.now() + (Number(tokens.expires_in) || 3600) * 1000, scopes: granted.filter(Boolean) };
    });
  }
  async refresh(refreshToken) {
    const client = this.client();
    if (!client) throw oauthError(t('errors.google.notConfigured'), 'no_client');
    const tokens = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: client.id, client_secret: client.secret });
    const grant = { accessToken: tokens.access_token, expiresAt: Date.now() + (Number(tokens.expires_in) || 3600) * 1000 };
    // What the refresh token still covers: access taken away in the Google account shows up here.
    if (tokens.scope) grant.scopes = String(tokens.scope).split(' ').filter(Boolean);
    return grant;
  }
  async tokenRequest(form) {
    let res;
    try {
      res = await this.fetch(this.endpoints.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString(),
        redirect: 'error', signal: AbortSignal.timeout(TOKEN_TIMEOUT) });
    } catch (_) { throw oauthError(t('errors.google.connection'), 'network'); }
    let body = {};
    // A cut-off answer has no token in it.
    try { body = await res.json(); } catch (_) { if (res.ok) throw oauthError(t('errors.google.connection'), 'network'); }
    if (res.ok) return body;
    if (body.error === 'invalid_grant') throw oauthError(t('errors.google.expired'), 'invalid_grant');
    throw oauthError(t('errors.google.request', { reason: body.error || res.status }), body.error || 'token_error');
  }
}

module.exports = { GoogleAuth, SCOPES, CALENDAR_SCOPES, decodeJwtPayload };
