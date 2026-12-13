// The translation catalogs in src/i18n and the API index.js builds on them. English (en.js) is the source of truth:
// `npm run typecheck` holds every other catalog to its keys, and to plural forms wherever English has them.

type English = typeof import('../i18n/en.js');

/** A message with plural forms, as Intl.PluralRules names them. Every locale falls back to `other`. */
export type PluralForms = { other: string } & { [Category in Exclude<Intl.LDMLPluralRule, 'other'>]?: string };

export type Message = string | PluralForms;

/** A key of the English catalog. */
export type MessageKey = keyof English & string;

/** A translated catalog: every English key and no other, a string where English has one, plural forms where it has them. */
export type Catalog = { [Key in MessageKey]: English[Key] extends string ? string : PluralForms };

export type LanguageCode = 'en' | 'nl';

export interface Language {
  code: LanguageCode;
  /** The language's own name for itself, as the language menu shows it. */
  name: string;
  /** The locale dates, numbers and plural rules follow. */
  locale: string;
  direction: 'ltr' | 'rtl';
}

/** Named placeholders. Values are inserted with String(); `count` also picks the plural form. */
export type Params = Record<string, unknown>;

export interface I18n {
  readonly languages: readonly Language[];
  /** A registered language code, or 'en' for anything else. */
  normalizeLanguage(code: unknown): LanguageCode;
  getLanguage(): LanguageCode;
  getLocale(): string;
  /** Sets the interface language and, in a window, the document's lang and dir. True when it changed. */
  setLanguage(code: unknown): boolean;
  /** Text in the interface language. Throws for an unknown key or a missing parameter. */
  t(key: MessageKey, params?: Params): string;
  /** Text in one language whatever the interface shows; an unknown language or missing key falls back to English. */
  translate(code: unknown, key: MessageKey, params?: Params): string;
}

declare global {
  /** The catalogs a window's classic scripts register, by language code. */
  var RukooLocales: Partial<Record<LanguageCode, Catalog>> | undefined;
  /** What src/i18n/index.js registers in a window. */
  var RukooI18n: I18n;
}
