'use strict';
// The chat* IPC methods (contract 4.4): arguments checked first, signed_out without a cache, engine-only codes as server.
const { ChatError, chatError, isInternal, checkArgs } = require('./wire');
const { blankState } = require('./index');
const { History } = require('./history');
const { Outbox } = require('./outbox');
const { Manage } = require('./manage');
const { Files } = require('./files');
const CORE = {
  chatState: (svc) => svc.state({ take: true }),
  chatSelect: (svc, ws) => svc.select(ws),
  chatView: (svc, ws) => svc.view(ws),
  chatSync: (svc, ws) => svc.syncNow(ws),
  chatReload: (svc, ws) => svc.reload(ws),
  chatRetryInfo: (svc) => (svc.retryInfo(), true)
};
// The setup page checks a link before there is an account.
const SIGNED_OUT = new Set(['chatCheckLink', 'chatRetryInfo']);

function callError(err) {
  if (err && err.stale === true) return new ChatError('signed_out');
  const e = chatError(err);
  return isInternal(e.code) ? new ChatError('server', { cause: err }) : e;
}

function chatApi(get) {
  const table = { ...History.METHODS, ...Outbox.METHODS, ...Manage.METHODS, ...Files.METHODS, ...CORE };
  const api = {};
  for (const [name, fn] of Object.entries(table)) {
    if (typeof fn !== 'function') continue;
    api[name] = async (...args) => {
      const checked = checkArgs(name, args);
      const svc = get();
      if (name === 'chatState') return svc ? svc.state({ take: true }) : blankState();
      if (!svc || (!svc.store && !SIGNED_OUT.has(name))) throw new ChatError('signed_out');
      try { return await fn(svc, ...checked); } catch (err) { throw callError(err); }
    };
  }
  return api;
}
module.exports = { chatApi, CORE };
