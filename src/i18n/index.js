// @ts-check
// Shared by the sandboxed renderer and Electron's main process. No bundler required.
/** @typedef {import('../contracts/i18n').Catalog} Catalog */
/** @typedef {import('../contracts/i18n').Language} Language */
/** @typedef {import('../contracts/i18n').LanguageCode} LanguageCode */
/** @typedef {import('../contracts/i18n').MessageKey} MessageKey */
/** @typedef {import('../contracts/i18n').Params} Params */
(function (root) {
  const catalogs = /** @type {Record<LanguageCode, Catalog>} */ (typeof module === 'object' && module.exports
    ? { en: require('./en'), nl: require('./nl') }
    : root.RukooLocales);
  /** @type {readonly Language[]} */
  const languages = Object.freeze([
    { code: 'en', name: 'English', locale: 'en-GB', direction: 'ltr' },
    { code: 'nl', name: 'Nederlands', locale: 'nl-NL', direction: 'ltr' }
  ]);
  /** @type {LanguageCode} */
  let language = 'en';
  /** @type {(code: unknown) => LanguageCode} */
  const normalizeLanguage = (code) => languages.some((item) => item.code === code) ? /** @type {LanguageCode} */ (code) : 'en';
  /** @param {LanguageCode} code */
  const registered = (code) => /** @type {Language} */ (languages.find((item) => item.code === code));
  const getLanguage = () => language;
  const getLocale = () => registered(language).locale;
  /** @param {unknown} code */
  function setLanguage(code) {
    const next = normalizeLanguage(code);
    const changed = language !== next;
    language = next;
    if (typeof document !== 'undefined') {
      document.documentElement.lang = next;
      document.documentElement.dir = registered(next).direction;
    }
    return changed;
  }
  /**
   * @param {Catalog | undefined} catalog
   * @param {MessageKey} key
   * @param {Params} params
   * @param {string} locale
   * @returns {string | undefined}
   */
  function message(catalog, key, params, locale) {
    const value = catalog?.[key];
    if (value && typeof value === 'object') {
      const category = new Intl.PluralRules(locale).select(Number(params.count));
      return value[category] ?? value.other;
    }
    return value;
  }
  // Text in one language whatever the interface shows, for what other people read in theirs, such as the events and
  // the email footer of a booking page. An unknown language and a missing key fall back to English, as in t().
  /**
   * @param {unknown} code
   * @param {MessageKey} key
   * @param {Params} [params]
   */
  function translate(code, key, params = {}) {
    const lang = normalizeLanguage(code);
    const locale = registered(lang).locale;
    const text = message(catalogs[lang], key, params, locale) ?? message(catalogs.en, key, params, locale);
    if (text === undefined) throw new Error(`Unknown translation key: ${key}`);
    // Interpolation is one pass: placeholder-like text in user input stays literal.
    return text.replace(/\{(\w+)\}/g, (placeholder, name) => {
      if (!Object.hasOwn(params, name)) throw new Error(`Missing translation parameter ${name} for ${key}`);
      return String(params[name]);
    });
  }
  /** @type {(key: MessageKey, params?: Params) => string} */
  const t = (key, params = {}) => translate(language, key, params);
  /** @type {import('../contracts/i18n').I18n} */
  const api = { languages, normalizeLanguage, getLanguage, getLocale, setLanguage, t, translate };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RukooI18n = api;
})(globalThis);
