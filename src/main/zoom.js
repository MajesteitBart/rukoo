'use strict';
const ZOOM_LEVELS = [80, 90, 100, 110, 125, 150, 175, 200];
const ZOOM_DEFAULT = 100;
function normalizeZoom(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ZOOM_DEFAULT;
  return ZOOM_LEVELS.reduce((best, level) => (Math.abs(level - value) < Math.abs(best - value) ? level : best));
}
function nextZoom(level, action) {
  if (action === 'reset') return ZOOM_DEFAULT;
  const i = ZOOM_LEVELS.indexOf(normalizeZoom(level));
  const to = action === 'in' ? i + 1 : action === 'out' ? i - 1 : i;
  return ZOOM_LEVELS[Math.min(ZOOM_LEVELS.length - 1, Math.max(0, to))];
}
// `key` follows the layout, `code` names the physical key. AltGr arrives as Ctrl+Alt and types characters, so never zooms.
function zoomKey(input, platform = process.platform) {
  if (!input || input.type !== 'keyDown' || input.alt) return null;
  const modifier = platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta;
  if (!modifier) return null;
  const { key, code } = input;
  if (key === '+' || code === 'NumpadAdd' || (key === '=' && code === 'Equal')) return 'in';
  if (key === '-' || code === 'NumpadSubtract' || (key === '_' && code === 'Minus')) return 'out';
  if (key === '0' || code === 'Digit0') return 'reset';
  return null;
}
module.exports = { ZOOM_LEVELS, ZOOM_DEFAULT, normalizeZoom, nextZoom, zoomKey };
