'use strict';
// src/renderer/modes.js has the same rules for the tabs and the setting itself.
const MODES = Object.freeze(['mail', 'calendar', 'meeting', 'chat']);
function normalizeHidden(value) { const list = Array.isArray(value) ? MODES.filter((m) => value.includes(m)) : []; return list.length === MODES.length ? [] : list; }
function usable(mode, chatAvailable, hasMail = true) { return mode === 'chat' ? Boolean(chatAvailable) : hasMail !== false; }
function visibleModes(hidden, chatAvailable, hasMail = true) {
  const off = normalizeHidden(hidden);
  const shown = MODES.filter((m) => !off.includes(m) && (m !== 'chat' || chatAvailable));
  if (shown.some((m) => usable(m, chatAvailable, hasMail))) return shown;
  const keep = hasMail === false && chatAvailable ? 'chat' : 'mail';
  return MODES.filter((m) => shown.includes(m) || m === keep);
}
function modeHidden(hidden, mode, chatAvailable, hasMail = true) { return !visibleModes(hidden, chatAvailable, hasMail).includes(mode); }
function effectiveHidden(hidden, chatAvailable, hasMail = true) {
  const shown = visibleModes(hidden, chatAvailable, hasMail);
  return normalizeHidden(hidden).filter((m) => !shown.includes(m));
}
module.exports = { MODES, normalizeHidden, usable, visibleModes, modeHidden, effectiveHidden };
