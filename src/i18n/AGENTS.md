# Translation catalog instructions

Read [the translation guide](../../docs/translations.md) before editing or adding a catalog.

- `en.js` is the English source of truth: one stable semantic key per line, mapped to its text or, for counts, to plural forms (`{ "one": …, "other": … }`). It holds no translator notes. To learn where a key shows and what fills its placeholders, search the key in `src/renderer` and `src/main`; `data-i18n` and `data-i18n-*` attributes mark labels in persistent DOM controls.
- Other catalogs use the same keys in the same flat shape, with translated strings or plural-form objects. Preserve named placeholders and include an `other` plural form. Add plural categories required by the registered locale.
- Each catalog stays a classic script (`(function (root) { … })(globalThis);`) that also works with `require`, so windows load it without a bundler.
- `nl.js` is typed `Catalog` (`src/contracts/i18n.d.ts`), so `npm run typecheck` fails on a missing or extra key, or on a string where English has plural forms. Type a new catalog the same way.
- Translate whole sentences. Avoid constructing translated sentences from separately translated fragments.
- Adding a language requires its registry entry in `index.js` and `LanguageCode` in `src/contracts/i18n.d.ts`, its catalog script in both renderer HTML entry points and a `build/mac/<code>.lproj/InfoPlist.strings` for the macOS permission texts. See the guide for the exact steps.
- Run `npm run i18n:check` after catalog changes: it runs the catalog typecheck and `test/i18n.test.js`, which also compares named placeholders. For behavior changes, run the relevant unit and Electron end-to-end tests; run both full suites when the change affects several parts of the app, as described in the root `AGENTS.md`.
