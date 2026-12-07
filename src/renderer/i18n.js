export const { languages, normalizeLanguage, getLanguage, getLocale, setLanguage, translate } = globalThis.RukooI18n;

// Only application shortcut labels pass through this helper, never user content.
export function shortcutLabel(label) {
  return globalThis.mail?.platform === 'darwin' ? label.replace(/\bCtrl\+Q\b/g, '⌘+Shift+U').replace(/\bCtrl\b/g, '⌘') : label;
}

export function t(key, params) {
  const label = globalThis.RukooI18n.t(key, params);
  // Parameter values can contain user text. Current shortcut labels have no parameters.
  return params && Object.keys(params).length ? label : shortcutLabel(label);
}

// A shortcut label with parameters, such as "Chat with {name} (Ctrl+J)": the catalog's words get the Mac's keys, the
// text values go in after as they are. Numbers stay in, as plural forms are picked by count.
export function tShortcut(key, params) {
  const texts = Object.entries(params).filter(([, value]) => typeof value === 'string');
  const marks = { ...params };
  texts.forEach(([name], i) => (marks[name] = `${i}`));
  let label = shortcutLabel(globalThis.RukooI18n.t(key, marks));
  texts.forEach(([, value], i) => (label = label.split(`${i}`).join(value)));
  return label;
}

// Marks labels in persistent elements (especially open composers) with their catalog key.
// Updating textContent and attributes keeps translations out of HTML parsing.
export function localize(root = document) {
  for (const element of root.querySelectorAll('[data-i18n]')) {
    // Labels can also contain inputs, icons, or shortcuts. Preserve those children.
    const text = [...element.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
    if (text) text.textContent = t(element.dataset.i18n);
  }
  for (const attribute of ['title', 'aria-label', 'placeholder', 'data-placeholder']) {
    for (const element of root.querySelectorAll(`[data-i18n-${attribute}]`)) {
      element.setAttribute(attribute, t(element.getAttribute(`data-i18n-${attribute}`)));
    }
  }
}
