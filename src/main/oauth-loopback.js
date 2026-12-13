'use strict';
// Native OAuth on a loopback redirect with PKCE. Token exchange stays with each provider.
const http = require('http');
const crypto = require('crypto');
const { t, getLanguage } = require('../i18n');

const SIGN_IN_TIMEOUT = 5 * 60 * 1000;
function base64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const PAGE = (title, text) => `<!doctype html><html lang="${getLanguage()}"><meta charset="utf-8"><title>${escHtml(title)}</title>
<body style="font:16px 'Segoe UI',sans-serif;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center;max-width:420px"><h1 style="font-weight:600;font-size:24px">${escHtml(title)}</h1><p style="color:#aaa">${escHtml(text)}</p></div></body></html>`;
// Listens on a free loopback port; for 'localhost' also on the IPv6 loopback, which a browser may try first.
async function listen(host, handler) {
  const servers = [];
  const open = (address, port) => new Promise((resolve, reject) => {
    const s = http.createServer(handler);
    s.once('error', reject);
    s.listen(port, address, () => { servers.push(s); resolve(s.address().port); });
  });
  const port = await open('127.0.0.1', 0);
  if (host === 'localhost') await open('::1', port).catch(() => {});
  const close = () => { for (const s of servers) { s.close(); s.closeAllConnections?.(); } };
  return { port, close };
}

class LoopbackAuth {
  constructor({ openBrowser, fetchImpl = fetch }) {
    // generation counts sign-ins and cancels, so one cancelled while it still opens its port stops there.
    Object.assign(this, { openBrowser, fetch: fetchImpl, pending: null, generation: 0 });
  }
  cancel() {
    this.generation += 1;
    if (this.pending) this.pending();
  }
  async authorize(provider, client, { error, denied, requireCode = true }, exchange) {
    this.cancel();
    const mine = this.generation;
    const verifier = base64url(crypto.randomBytes(48));
    const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64url(crypto.randomBytes(24));
    const path = provider.path || '';
    let deliver = () => {};
    let cancelMine = null; // a newer sign-in replaces it, and this one's end mustn't clear the newer one's
    let timer;
    const loop = await listen(provider.host, (req, res) => deliver(req, res));
    const redirectUri = `http://${provider.host}:${loop.port}${path}`;
    try {
      if (this.generation !== mine) throw error('cancelled');
      const code = await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(error('timeout')), SIGN_IN_TIMEOUT);
        cancelMine = () => { clearTimeout(timer); reject(error('cancelled')); };
        this.pending = cancelMine;
        deliver = (req, res) => {
          const url = new URL(req.url, `http://${provider.host}:${loop.port}`);
          if (url.pathname !== (path || '/')) { res.writeHead(404).end(); return; }
          const params = url.searchParams;
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          if (params.get('state') !== state) { res.end(PAGE(t('setup.google.failed'), t('setup.google.invalidRequest'))); return; }
          clearTimeout(timer);
          if (params.get('error') || (requireCode && !params.get('code'))) {
            res.end(PAGE(t('setup.google.cancelled'), t('setup.google.closeTab')));
            reject(denied(params.get('error')));
            return;
          }
          res.end(PAGE(t('setup.google.success'), t('setup.google.return')));
          resolve(params.get('code'));
        };
        const url = new URL(provider.auth);
        const query = { client_id: client.id, redirect_uri: redirectUri, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state, ...(provider.params || {}) };
        if (provider.scopes && provider.scopes.length) query.scope = provider.scopes.join(' ');
        for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
        Promise.resolve(this.openBrowser(url.toString())).catch(reject);
      });
      return await exchange({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }, redirectUri);
    } finally {
      clearTimeout(timer);
      if (this.pending === cancelMine) this.pending = null;
      loop.close();
    }
  }
}

module.exports = { LoopbackAuth, base64url };
