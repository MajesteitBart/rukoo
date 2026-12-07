// rukoo.io (README.md, "What's where"). www.rukoo.io redirects to the apex. A GET or HEAD for one of the site's files
// (site/, with the rules in site/_redirects and site/_headers) is answered from there; every other request goes to the
// Rukoo account server (server/) through the ACCOUNT binding. The account API under /v1 has no site file, so it skips
// the lookup: a sync or chat request costs one hop less, and a WebSocket upgrade reaches the server that answers it.
// The early access form is early-access.js, /app and /join web-app.js, help.rukoo.io and the old /help addresses
// help-center.js.
import { PATH as EARLY_ACCESS, earlyAccess } from './early-access.js';
import { helpRedirect, helpResponse, isHelpHost, isHelpPath } from './help-center.js';
import { appResponse, isAppPath, joinResponse } from './web-app.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (isHelpHost(url.hostname)) return helpResponse(request, env, url);
    if (url.hostname === 'www.rukoo.io') {
      url.hostname = 'rukoo.io';
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === EARLY_ACCESS) {
      if (request.method === 'POST') return earlyAccess(request, env);
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
    }
    if (url.pathname === '/v1' || url.pathname.startsWith('/v1/')) return env.ACCOUNT.fetch(request);
    if (isAppPath(url.pathname)) return appResponse(request, env, url);
    if (isHelpPath(url.pathname)) return helpRedirect(url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return env.ACCOUNT.fetch(request);
    if (url.pathname === '/join') return joinResponse(request, env);
    const asset = await env.ASSETS.fetch(request);
    return asset.status === 404 ? env.ACCOUNT.fetch(request) : asset;
  }
};
