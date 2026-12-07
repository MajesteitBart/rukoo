// Errors for the profile's log (main's diaglog.js keeps known kinds and fields only); never mail content. Errors already written down, so one reported and then rejected unhandled shows once.
const reported = new WeakSet();
const isObject = (err) => err && typeof err === 'object';
export function report(kind, detail = {}) { try { window.mail.invoke('logRenderer', { kind, ...detail }).catch(() => {}); } catch (_) {} }
export function handled(err) { if (isObject(err)) reported.add(err); }
export function reportError(kind, err, detail = {}) {
  if (isObject(err)) { if (reported.has(err)) return; reported.add(err); }
  const message = isObject(err) ? String(err.message || err) : String(err);
  const stack = isObject(err) && typeof err.stack === 'string' ? err.stack : '';
  report(kind, { ...detail, message, stack });
}
export function watchErrors() {
  window.addEventListener('error', (e) => reportError('error', e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => reportError('unhandledrejection', e.reason));
}
