// Catalog lookup for the pill and Settings. en.json is the English source with descriptions; nl.json holds the
// Dutch strings under the same keys, in the shape Rukoo's catalogs use (src/i18n).
export const LANGUAGES = ['en', 'nl'];
const catalogs = { en: {}, nl: {} };
let current = 'en';
// Both catalogs load before the first render, so a language switch never waits on the network or the disk.
export async function loadCatalogs() {
  await Promise.all(LANGUAGES.map(async (code) => {
    const response = await fetch(new URL(`../i18n/${code}.json`, import.meta.url));
    if (!response.ok) throw new Error(`Catalog ${code}: HTTP ${response.status}`);
    catalogs[code] = await response.json();
  }));
}
export function setLanguage(code) {
  current = LANGUAGES.includes(code) ? code : 'en';
  document.documentElement.lang = current;
}
export const language = () => current;
function message(key) {
  const value = (current === 'en' ? catalogs.en[key]?.message : catalogs[current][key]) ?? catalogs.en[key]?.message;
  if (value === undefined) throw new Error(`Unknown string ${key}`);
  return value;
}
function fill(text, params, key, wrap) {
  return text.replace(/\{(\w+)\}/g, (_, name) => {
    if (!params || !(name in params)) throw new Error(`Missing {${name}} for ${key}`);
    return wrap(params[name], name);
  });
}
function form(value, params, key) {
  if (typeof value === 'string') return value;
  if (typeof params?.count !== 'number') throw new Error(`Plural ${key} needs a numeric count`);
  return value[new Intl.PluralRules(current).select(params.count)] ?? value.other;
}
const number = (value) => value.toLocaleString(current);
// Plain text, for textContent and attributes.
export const t = (key, params) => fill(form(message(key), params, key), params, key, (value) => (typeof value === 'number' ? number(value) : String(value)));
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);
// Markup with the message escaped and the params inserted as given (callers escape them), such as key names as <kbd>.
export const tHtml = (key, params) => fill(esc(form(message(key), params, key)), params, key, (value) => (typeof value === 'number' ? number(value) : value));
// Sets every [data-i18n*] label under root: data-i18n for the text, data-i18n-title, -aria-label and -placeholder.
export function localize(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const [attr, data] of [['title', 'i18nTitle'], ['aria-label', 'i18nAriaLabel'], ['placeholder', 'i18nPlaceholder']]) {
    for (const el of root.querySelectorAll(`[data-i18n-${attr}]`)) el.setAttribute(attr, t(el.dataset[data]));
  }
}
export const list = (items) => new Intl.ListFormat(current, { type: 'conjunction' }).format(items);
export function bytes(value) {
  if (!Number.isFinite(value)) return '';
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'];
  let i = 0, n = value;
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i += 1; }
  const digits = i >= 3 && n < 10 ? 1 : 0;
  return new Intl.NumberFormat(current, { style: 'unit', unit: units[i], unitDisplay: 'short', maximumFractionDigits: digits }).format(n);
}
export const dateTime = (ms) => new Intl.DateTimeFormat(current, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
export function languageName(code) {
  try {
    const name = new Intl.DisplayNames([current], { type: 'language' }).of(code);
    return name ? name.charAt(0).toLocaleUpperCase(current) + name.slice(1) : code;
  } catch { return code; }
}
