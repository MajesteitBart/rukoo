'use strict';
// Microsoft Teams: a public PKCE client and Graph's onlineMeetings, which makes a meeting without an Outlook event (no second invitation).
// Work or school accounts only (OnlineMeetings.ReadWrite), hence 'organizations'. https://learn.microsoft.com/graph/api/application-post-onlinemeetings
const LOGIN = 'https://login.microsoftonline.com', API = 'https://graph.microsoft.com/v1.0';
const SCOPES = ['offline_access', 'User.Read', 'OnlineMeetings.ReadWrite'], TENANT = /^[A-Za-z0-9.-]{1,100}$/;
const iso = (ms) => new Date(ms).toISOString();
function teams({ endpoints = {} } = {}) {
  const login = endpoints.login || LOGIN, api = endpoints.api || API;
  return {
    id: 'teams', name: 'Microsoft Teams', kind: 'oauth', env: { id: 'SEM_TEAMS_CLIENT_ID', tenant: 'SEM_TEAMS_TENANT' }, file: 'teams-oauth.json', api,
    // Microsoft ignores the port of a localhost redirect: register http://localhost under Mobile and desktop applications.
    oauth: (client) => {
      const tenant = client.tenant && TENANT.test(client.tenant) ? client.tenant : 'organizations', base = `${login}/${tenant}/oauth2/v2.0`;
      return { name: 'Microsoft Teams', auth: `${base}/authorize`, token: `${base}/token`, scopes: SCOPES, refreshScopes: true, host: 'localhost', path: '', basicAuth: false, params: { prompt: 'select_account' } };
    },
    errorText: (body) => (body && body.error && typeof body.error.message === 'string' ? body.error.message : ''),
    async profile(call) {
      const me = (await call('GET', '/me?$select=displayName,mail,userPrincipalName')) || {};
      return { email: String(me.mail || me.userPrincipalName || '').toLowerCase(), name: String(me.displayName || '') };
    },
    async create(call, m) {
      const res = await call('POST', '/me/onlineMeetings', { subject: m.title.slice(0, 255), startDateTime: iso(m.start), endDateTime: iso(m.end) });
      const url = res && (res.joinWebUrl || res.joinUrl);
      if (!res || typeof res.id !== 'string' || typeof url !== 'string' || !/^https:\/\//.test(url)) return null; return { id: res.id, url };
    },
    async update(call, ref, m) { await call('PATCH', `/me/onlineMeetings/${encodeURIComponent(ref.id)}`, { startDateTime: iso(m.start), endDateTime: iso(m.end) }); },
    async remove(call, ref) { await call('DELETE', `/me/onlineMeetings/${encodeURIComponent(ref.id)}`); }
  };
}
module.exports = { teams, SCOPES };
