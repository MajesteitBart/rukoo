export const MODES = Object.freeze(['mail', 'calendar', 'meeting', 'chat']); // Which modes show (settings.hiddenModes lists those turned off); src/main/modes.js matches it (test/modes.test.js).
export function normalizeHidden(value) {
  const list = Array.isArray(value) ? MODES.filter((m) => value.includes(m)) : [];
  return list.length === MODES.length ? [] : list;
}
export const usable = (mode, chatAvailable, hasMail = true) => (mode === 'chat' ? Boolean(chatAvailable) : hasMail !== false);
export function visibleModes(hidden, chatAvailable, hasMail = true) {
  const off = normalizeHidden(hidden);
  const shown = MODES.filter((m) => !off.includes(m) && (m !== 'chat' || chatAvailable));
  if (shown.some((m) => usable(m, chatAvailable, hasMail))) return shown;
  const keep = hasMail === false && chatAvailable ? 'chat' : 'mail';
  return MODES.filter((m) => shown.includes(m) || m === keep);
}
export const modeHidden = (hidden, mode, chatAvailable, hasMail = true) => !visibleModes(hidden, chatAvailable, hasMail).includes(mode);
export function effectiveHidden(hidden, chatAvailable, hasMail = true) {
  const shown = visibleModes(hidden, chatAvailable, hasMail);
  return normalizeHidden(hidden).filter((m) => !shown.includes(m));
}
export function canHide(hidden, mode, chatAvailable, hasMail = true) { // Whether mode's switch can turn it off: another usable mode must show without visibleModes' fallback.
  const off = effectiveHidden(hidden, chatAvailable, hasMail);
  if (off.includes(mode)) return true;
  const next = [...off, mode];
  return MODES.some((m) => !next.includes(m) && usable(m, chatAvailable, hasMail));
}
export function withMode(hidden, mode, hide, chatAvailable, hasMail = true) {
  const off = effectiveHidden(hidden, chatAvailable, hasMail);
  if (!MODES.includes(mode)) return null;
  if (!hide) return off.filter((m) => m !== mode);
  if (!canHide(off, mode, chatAvailable, hasMail)) return null;
  return normalizeHidden([...off, mode]);
}
export function modeFor(current, hidden, chatAvailable, hasMail = true) {
  const shown = visibleModes(hidden, chatAvailable, hasMail);
  if (shown.includes(current)) return current;
  return shown.find((m) => usable(m, chatAvailable, hasMail)) || shown[0];
}
