'use strict';
const { readJson, writeJson } = require('../json-file');
// Video meetings for bookings (docs/booking.md): Jitsi Meet needs no account; Zoom and Teams use OAuth, the refresh token encrypted in video.json.
// An adapter (jitsi.js, zoom.js, teams.js) has a name, a kind ('room' or 'oauth'), and create, update and remove for a meeting.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { t, translate } = require('../../i18n');
const { OAuthFlow, videoError } = require('./oauth');
const { jitsi, serverAddress, DEFAULT_SERVER } = require('./jitsi');
const { zoom } = require('./zoom');
const { teams } = require('./teams');
const API_TIMEOUT = 30000;
const MARGIN = 60000; // A token this close to its end is refreshed first.
const plain = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const text = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);
const expired = (a) => videoError('renew', t('errors.video.expired', { service: a.name }));
const unknown = () => videoError('unknown', t('errors.video.unknown'));
const grantOf = (tok, now) => ({ accessToken: tok.access_token, expiresAt: now + (Number(tok.expires_in) || 3600) * 1000 });
// A client file: { client_id, client_secret?, tenant? }. Zoom's secret is optional with PKCE; Microsoft's public clients have none.
function cleanClient(raw) {
  const c = plain(raw) ? raw.installed || raw.web || raw : null; if (!plain(c)) return null;
  const id = text(c.client_id ?? c.clientId, 500); if (!id) return null;
  return { id, secret: text(c.client_secret ?? c.clientSecret, 500), tenant: text(c.tenant, 100) };
}
class VideoServices extends EventEmitter {
  // configDir: where a user's client files are (zoom-oauth.json, teams-oauth.json), next to google-oauth.json.
  constructor({ dataDir, configDir = dataDir, secrets, openBrowser = () => {}, fetchImpl = fetch, env = process.env, adapters = null, now = Date.now }) {
    super(); Object.assign(this, { dataDir, configDir, secrets, fetch: fetchImpl, env, now });
    this.adapters = new Map((adapters || [jitsi(), zoom(), teams()]).map((a) => [a.id, a]));
    this.flow = new OAuthFlow({ openBrowser, fetchImpl });
    Object.assign(this, { tokens: new Map(), file: { v: 1, rooms: {}, accounts: {} }, pending: null }); // pending: the service whose sign-in is open
  }
  get path() { return path.join(this.dataDir, 'video.json'); }
  init() {
    const saved = readJson(this.path, null);
    if (plain(saved) && saved.v === 1) {
      for (const [id, r] of Object.entries(plain(saved.rooms) ? saved.rooms : {})) {
        if (this.adapters.has(id) && plain(r)) this.file.rooms[id] = { on: r.on === true, server: typeof r.server === 'string' ? r.server : '' };
      }
      for (const [id, a] of Object.entries(plain(saved.accounts) ? saved.accounts : {})) {
        if (this.adapters.has(id) && plain(a) && typeof a.secret === 'string') this.file.accounts[id] = { email: String(a.email || ''), name: String(a.name || ''), secret: a.secret, at: Number(a.at) || 0, renew: a.renew === true };
      }
    }
    return this;
  }
  persist() { try { writeJson(this.path, this.file, { mode: 0o600 }); } catch (_) {} }
  changed() { this.persist(); this.emit('changed', this.state()); }
  adapter(id) { const a = typeof id === 'string' ? this.adapters.get(id) : null; if (!a) throw unknown(); return a; }
  name(id) { return this.adapters.has(id) ? this.adapters.get(id).name : String(id || ''); }
  // Whether a service's meetings move and go with their bookings (Zoom, Teams); a Jitsi room has neither.
  manages(id) { const a = this.adapters.get(id); return Boolean(a && a.remove); }
  // From the environment, else the client file a user chose; the repository and its builds carry no client of their own.
  client(id) {
    const a = this.adapter(id); if (a.kind !== 'oauth') return null;
    const envId = text(this.env[a.env.id], 500);
    if (envId) return { id: envId, secret: a.env.secret ? text(this.env[a.env.secret], 500) : null, tenant: a.env.tenant ? text(this.env[a.env.tenant], 100) : null };
    return cleanClient(readJson(path.join(this.configDir, a.file), null));
  }
  // 'connected', 'renew' (signed in, but the sign-in stopped working), 'off', or 'unavailable' (no OAuth client).
  status(id) {
    const a = this.adapter(id);
    if (a.kind === 'room') return this.file.rooms[id] && this.file.rooms[id].on ? 'connected' : 'off';
    if (!this.client(id)) return 'unavailable';
    const acc = this.file.accounts[id]; if (!acc) return 'off';
    return acc.renew ? 'renew' : 'connected';
  }
  state() {
    return { pending: this.pending, services: [...this.adapters.values()].map((a) => {
      const status = this.status(a.id), acc = this.file.accounts[a.id], room = this.file.rooms[a.id], isRoom = a.kind === 'room';
      const account = a.kind === 'oauth' && acc && status !== 'unavailable' ? { email: acc.email, name: acc.name } : null;
      return { id: a.id, name: a.name, kind: a.kind, status, account, server: isRoom ? (room && room.server) || DEFAULT_SERVER : null, customServer: isRoom ? Boolean(room && room.server) : false };
    }) };
  }
  async connect(id) {
    const a = this.adapter(id); if (a.kind === 'room') return this.setRoom(id, { on: true });
    const client = this.client(id); if (!client) throw videoError('unavailable', t('errors.video.notConfigured', { service: a.name }));
    // Nothing is stored once Cancel is pressed or another Connect starts, also when the tokens are already on their way.
    const attempt = {}; this.attempt = attempt;
    const current = () => { if (this.attempt !== attempt) throw videoError('cancelled', t('errors.video.cancelled', { service: a.name })); };
    this.pending = id; this.emit('changed', this.state());
    try {
      const tokens = await this.flow.signIn(a.oauth(client), client); current();
      if (!tokens.refresh_token) throw videoError('failed', t('errors.video.noRefreshToken', { service: a.name }));
      const grant = grantOf(tokens, this.now());
      const secret = this.secrets.encrypt(tokens.refresh_token); // Encrypted before anything changes: a keyring that can't store it changes nothing.
      let profile = { email: '', name: '' };
      try { profile = await a.profile((method, p, body) => this.request(a, grant.accessToken, method, p, body)); } catch (_) {}
      current(); this.file.accounts[id] = { email: profile.email, name: profile.name, secret, at: this.now(), renew: false };
      this.tokens.set(id, grant);
    } finally { if (this.attempt === attempt) { this.attempt = null; this.pending = null; } this.changed(); }
    return this.state();
  }
  cancel() { const open = Boolean(this.attempt); this.attempt = null; this.flow.cancel(); if (open && this.pending) { this.pending = null; this.emit('changed', this.state()); } }
  // The access stays listed in the service's own account settings until the user removes it there.
  disconnect(id) {
    const a = this.adapter(id); if (a.kind === 'room') return this.setRoom(id, { on: false });
    delete this.file.accounts[id]; this.tokens.delete(id);
    this.changed(); return this.state();
  }
  // Jitsi: on or off, and the server ('' for meet.jit.si).
  setRoom(id, { on, server } = {}) {
    if (this.adapter(id).kind !== 'room') throw unknown();
    const room = { on: false, server: '', ...(this.file.rooms[id] || {}) };
    if (typeof on === 'boolean') room.on = on; if (server !== undefined) room.server = serverAddress(server === null ? '' : server);
    this.file.rooms[id] = room;
    this.changed(); return this.state();
  }
  importClient(id, file) {
    const a = this.adapter(id); if (a.kind !== 'oauth') throw unknown();
    const c = cleanClient(readJson(file, null)); if (!c) throw videoError('invalid', t('errors.video.invalidClient', { service: a.name }));
    const out = { client_id: c.id }; if (c.secret) out.client_secret = c.secret;
    if (c.tenant) out.tenant = c.tenant;
    fs.mkdirSync(this.configDir, { recursive: true });
    fs.writeFileSync(path.join(this.configDir, a.file), JSON.stringify(out), { mode: 0o600 });
    this.changed(); return this.state();
  }
  markRenew(id) { const acc = this.file.accounts[id]; this.tokens.delete(id); if (!acc || acc.renew) return; acc.renew = true; this.changed(); }
  // A valid access token. Zoom and Microsoft hand out a new refresh token with each refresh; it replaces the stored one.
  access(id) {
    const a = this.adapter(id), status = this.status(id); if (status === 'renew') return Promise.reject(expired(a));
    if (status !== 'connected') return Promise.reject(videoError('off', t('errors.video.notConnected', { service: a.name })));
    if (a.kind !== 'oauth') return Promise.resolve(null);
    const cached = this.tokens.get(id);
    if (cached && cached.accessToken && cached.expiresAt - this.now() > MARGIN) return Promise.resolve(cached.accessToken);
    if (cached && cached.refreshing) return cached.refreshing;
    const acc = this.file.accounts[id], client = this.client(id);
    let stored;
    try { stored = this.secrets.decrypt(acc.secret); } catch (_) { // Encrypted under another keyring, as after copying a profile: only a new sign-in helps.
      this.markRenew(id); return Promise.reject(expired(a));
    }
    // Only while this sign-in is still the one stored: a disconnect or a new sign-in meanwhile wins.
    const current = () => this.file.accounts[id] === acc;
    const refreshing = this.flow.refresh(a.oauth(client), client, stored).then((tok) => {
      if (!current()) return tok.access_token;
      if (typeof tok.refresh_token === 'string' && tok.refresh_token) { acc.secret = this.secrets.encrypt(tok.refresh_token); this.persist(); }
      this.tokens.set(id, grantOf(tok, this.now())); return tok.access_token;
    }).catch((err) => {
      if (this.tokens.get(id) && this.tokens.get(id).refreshing === refreshing) this.tokens.delete(id);
      if (err && err.code === 'renew' && current()) this.markRenew(id);
      throw err;
    });
    this.tokens.set(id, { refreshing }); return refreshing;
  }
  async request(a, token, method, p, body) {
    const service = a.name;
    let res;
    try {
      const headers = { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) };
      res = await this.fetch(`${a.api}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(API_TIMEOUT) });
    } catch (_) { throw videoError('network', t('errors.video.connection', { service })); }
    let answer = null; try { const raw = await res.text(); answer = raw ? JSON.parse(raw) : null; } catch (_) { answer = null; }
    if (res.ok) return answer;
    if (res.status === 401) throw videoError('unauthorized', t('errors.video.expired', { service }));
    if (res.status === 404) throw videoError('not_found', t('errors.video.gone', { service }));
    const reason = String(a.errorText(answer) || res.status).split(/\r?\n/)[0].slice(0, 200);
    if (res.status >= 500 || res.status === 429) throw videoError('failed', t('errors.video.request', { service, reason }));
    throw videoError('refused', t('errors.video.refused', { service, reason }));
  }
  // A token the service turns down is refreshed once; turned down again, the sign-in needs renewing.
  async call(id, method, p, body) {
    const a = this.adapter(id);
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.access(id);
      try { return await this.request(a, token, method, p, body); } catch (err) {
        if (err.code !== 'unauthorized') throw err;
        const cached = this.tokens.get(id); if (cached && cached.accessToken === token) this.tokens.delete(id);
      }
    }
    this.markRenew(id); throw expired(a);
  }
  // meeting: { title, start, end, timeZone }. Returns { service, id, url }, the reference a booking keeps.
  async create(id, meeting) {
    const a = this.adapter(id);
    await this.access(id); // Says 'off' or 'renew' when the service can't be used on this computer.
    if (a.kind === 'room') return { service: id, ...a.create({ server: (this.file.rooms[id] || {}).server || '' }) };
    const made = await a.create((method, p, body) => this.call(id, method, p, body), meeting);
    if (!made) throw videoError('failed', t('errors.video.noLink', { service: a.name }));
    return { service: id, id: made.id, url: made.url };
  }
  async update(ref, meeting) {
    const a = this.adapter(ref && ref.service); if (!a.update) return;
    await a.update((method, p, body) => this.call(a.id, method, p, body), ref, meeting);
  }
  // One the service no longer has is gone already.
  async remove(ref) {
    const a = this.adapter(ref && ref.service); if (!a.remove) return;
    try { await a.remove((method, p, body) => this.call(a.id, method, p, body), ref); } catch (err) { if (err.code !== 'not_found') throw err; }
  }
}
// The booking's event with its meeting: the link as the location, and a line with it atop the description.
function withMeeting(input, meeting, { locale, name }) {
  if (!meeting || typeof meeting.url !== 'string') return input;
  const line = translate(locale, 'booking.event.video', { service: name, url: meeting.url });
  return { ...input, location: meeting.url, description: [line, input.description].filter(Boolean).join('\n\n') };
}
module.exports = { VideoServices, withMeeting, cleanClient, videoError };
