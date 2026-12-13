'use strict';
// Team chat in the browser: src/main/workspaces's WorkspaceService with the web's stand-ins for Node, wired as src/main/main.js does.
const sqlite = require('./sqlite');
const { webSocketAdapter } = require('./websocket');
const { WorkspaceService } = require('../../main/workspaces');
const { chatApi } = require('../../main/workspaces/ipc');
// No disk: sqlite.js keeps the cache in memory and its files live in shims/vfs.js; history and files come back from the server.
const DATA_DIR = 'rukoo-web';
const SQL_WASM_FILE = 'sql-wasm.wasm';
// document.currentScript is the bridge's <script> only while the bundle evaluates this module, so the base is read now.
const scriptBase = typeof document !== 'undefined' && document.currentScript && document.currentScript.src ? document.currentScript.src : null;
const wasmUrl = () => (scriptBase ? new URL(SQL_WASM_FILE, scriptBase).href
  : typeof document !== 'undefined' && document.baseURI ? new URL(`web/${SQL_WASM_FILE}`, document.baseURI).href : `web/${SQL_WASM_FILE}`);
const noop = () => {};
const DRAFTS = `SELECT COUNT(*) AS n FROM draft WHERE text <> '' OR attachments <> '[]'`;
async function createWebEngine({
  account, settings = () => ({}), onEvent = noop, onNotify = noop, onUnnotify = noop, timing = {}, host = {}, sqlite: sqlSource = null,
  WebSocket = webSocketAdapter(), now, random, timers
} = {}) {
  if (!account || typeof account.status !== 'function' || typeof account.on !== 'function') {
    throw new TypeError('createWebEngine needs the account service');
  }
  // The store opens synchronously inside the service, so sql.js has to be there first.
  await sqlite.init(sqlSource || { locateFile: () => wasmUrl() });
  // The page's account asks GET /v1/info itself, and the page keeps its invitation through reloads itself (src/web/join.js).
  const svc = new WorkspaceService({
    account, dataDir: DATA_DIR, settings, timing, host, WebSocket, autoInfo: false, keepJoin: false,
    ...(now ? { now } : {}), ...(random ? { random } : {}), ...(timers ? { timers } : {})
  });
  // init() emits nothing synchronously, so attaching first (main.js attaches after) can't lose an event.
  const listeners = [['event', onEvent], ['notify', onNotify], ['unnotify', onUnnotify]];
  for (const [name, fn] of listeners) svc.on(name, fn);
  svc.init();
  let disposed = false;
  const live = (fn) => (...args) => { if (!disposed) fn(...args); };
  return {
    chatApi: chatApi(() => (disposed ? null : svc)),
    svc,
    setFocused: live((on) => svc.setFocused(on)),
    nudge: live((why = 'resume') => svc.nudge(why)),
    settingsChanged: live(() => svc.settingsChanged()),
    // Unsent messages and drafts, for the page's beforeunload warning: the cache is in memory, so they go with the page.
    unsent: () => (disposed ? 0 : Number(svc.outbox.unsent()) || 0),
    drafts: () => {
      if (disposed || !svc.store) return 0;
      try { return Number(svc.store.get(DRAFTS)?.n) || 0; } catch (_) { return 0; }
    },
    unsentIds: () => (disposed || !svc.store ? [] : svc.store.all('SELECT local FROM outbox').map((row) => row.local)),
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const [name, fn] of listeners) svc.removeListener(name, fn);
      svc.close();
    }
  };
}
module.exports = { createWebEngine, DATA_DIR, SQL_WASM_FILE };
