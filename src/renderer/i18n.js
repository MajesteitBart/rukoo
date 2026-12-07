// @ts-check
/** @typedef {import('../contracts/i18n').MessageKey} MessageKey */
/** @typedef {import('../contracts/i18n').Params} Params */
export const { languages, normalizeLanguage, getLanguage, getLocale, setLanguage, translate } = globalThis.RukooI18n;
/** @param {string} label */ // Only application shortcut labels pass through this helper, never user content.
export function shortcutLabel(label) { return globalThis.mail?.platform === 'darwin' ? label.replace(/\bCtrl\+Q\b/g, '⌘+Shift+U').replace(/\bCtrl\b/g, '⌘') : label; }
/**
 * @param {MessageKey} key
 * @param {Params} [params]
 */
export function t(key, params) { const label = globalThis.RukooI18n.t(key, params); return params && Object.keys(params).length ? label : shortcutLabel(label); }
/**
 * @param {MessageKey} key
 * @param {Params} params
 */
export function tShortcut(key, params) {
  const texts = /** @type {[string, string][]} */ (Object.entries(params).filter(([, value]) => typeof value === 'string'));
  /** @type {Params} */
  const marks = { ...params };
  texts.forEach(([name], i) => (marks[name] = `\uE000${i}\uE000`));
  let label = shortcutLabel(globalThis.RukooI18n.t(key, marks));
  texts.forEach(([, value], i) => (label = label.split(`\uE000${i}\uE000`).join(value)));
  return label;
}
/** @param {ParentNode} [root] */
export function localize(root = document) {
  for (const element of root.querySelectorAll('[data-i18n]')) {
    const text = [...element.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && /** @type {string} */ (node.textContent).trim());
    if (text) text.textContent = t(/** @type {MessageKey} */ (/** @type {HTMLElement} */ (element).dataset.i18n));
  }
  for (const attribute of ['title', 'aria-label', 'placeholder', 'data-placeholder']) {
    for (const element of root.querySelectorAll(`[data-i18n-${attribute}]`)) {
      element.setAttribute(attribute, t(/** @type {MessageKey} */ (element.getAttribute(`data-i18n-${attribute}`))));
    }
  }
}
