'use strict';
// The team chat invitation a page was opened with: https://<server>/join#w=…&i=… reaches the app as /app/#w=…&i=… (website/cloudflare/web-app.js),
// and the fragment never reaches a server. createJoin() reads it once, keeps the link in sessionStorage under rukoo.web.join (through a reload and
// a sign-in, out of other tabs) and takes it out of the address bar, so the secret isn't left in the history, a bookmark or a shared screen.
const { parseInviteLink, inviteLink } = require('../main/workspaces/wire');
const STORAGE_KEY = 'rukoo.web.join';
// A broken one leaves the address bar too: it may hold most of a secret.
const LOOKS_LIKE_INVITE = /(^|&)(w|i)=/;
const invitation = (found) => ({ link: inviteLink(found.server, found.workspace, found.secret), server: found.server, workspace: found.workspace, secret: found.secret });
// sessionStorage that may be missing or throw: what it refuses is kept for the open page.
function tabStore(storage) {
  let memory = null; let inMemory = false;
  return {
    get() { if (inMemory) return memory; try { return storage ? storage.getItem(STORAGE_KEY) : null; } catch (_) { return null; } },
    set(value) { try { storage.setItem(STORAGE_KEY, value); inMemory = false; memory = null; } catch (_) { inMemory = true; memory = value; } },
    remove() { inMemory = false; memory = null; try { if (storage) storage.removeItem(STORAGE_KEY); } catch (_) {} }
  };
}
// { link, server, workspace, secret } for a fragment (with or without its #) inviting to server, or null.
function parseHash(hash, server) {
  const fragment = String(hash || '').replace(/^#/, ''); if (!fragment || !server) return null;
  try { return invitation(parseInviteLink(`${server}/join#${fragment}`, server)); } catch (_) { return null; }
}
function createJoin({ location, history, storage, server } = {}) {
  const at = String(server || (location && location.origin) || '').replace(/\/+$/, ''); const store = tabStore(storage);
  const hash = location ? String(location.hash || '') : ''; const found = parseHash(hash, at);
  if (found) store.set(found.link);
  if (found || LOOKS_LIKE_INVITE.test(hash.replace(/^#/, ''))) {
    // A page that refuses history keeps the address; the link is stored all the same.
    try { history.replaceState(history.state, '', `${location.pathname || '/'}${location.search || ''}`); } catch (_) {}
  }
  function peek() {
    const text = store.get(); if (!text) return null;
    try { return invitation(parseInviteLink(text)); } catch (_) { store.remove(); return null; }
  }
  return {
    found, peek, take() { const link = peek(); store.remove(); return link; },
    clear() { store.remove(); }
  };
}
module.exports = { createJoin, parseHash, STORAGE_KEY };
