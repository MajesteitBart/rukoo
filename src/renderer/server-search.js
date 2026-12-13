const MIN = 2; // Which server search of older mail a list calls for (app.js), apart from app.js so the tests can load it. From this many characters, as SEARCH.min in src/main/engine.js.
export function serverSearchKey(request, onServer) {
  const q = String((request && request.query) || '').trim().toLowerCase();
  if (q.length < MIN || !(onServer > 0) || request.view === 'saved') return null;
  return JSON.stringify([request.scope, request.view, request.folder || null, q]);
}
export function planServerSearch(current, request, onServer) {
  const key = serverSearchKey(request, onServer);
  if ((current ? current.key : null) === key) return current;
  return key ? { key, query: { ...request }, state: 'searching' } : null;
}
