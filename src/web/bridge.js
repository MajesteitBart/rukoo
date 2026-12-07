'use strict';
// window.mail for Rukoo in the browser, with src/web/host.js in place of the main process: bundled into web/bridge.js, a
// classic script loaded after the i18n catalogs and before web-shell.js. It all runs as the script evaluates, so
// window.mail exists before any module asks, and the engine reads document.currentScript (set only now) to find its wasm.
(function (page) {
  // URL.parse (Chrome and Firefox 126, Safari 18), which chat-markdown.js and linkify.js call for every link.
  if (page.URL && typeof page.URL.parse !== 'function') {
    const Url = page.URL;
    Object.defineProperty(Url, 'parse', {
      value: function parse(url, base) { try { return new Url(url, base); } catch (_) { return null; } }, configurable: true, writable: true });
  }
  // Team chat needs the RegExp v flag (wire.js's emoji check) and String isWellFormed; without, the shell asks for a newer browser (browser_old).
  const current = (() => { try { return new RegExp('^\\p{RGI_Emoji}$', 'v').test('\u{1F44D}') && typeof ''.isWellFormed === 'function'; } catch (_) { return false; } })();
  let mail;
  try {
    if (!current) throw Object.assign(new Error('This browser is too old for Rukoo'), { code: 'browser_old' });
    const { createHost } = require('./host'); mail = createHost(page).mail;
  } catch (err) {
    // Without its catalogs or Web Crypto (plain http) the page can't run: every call says why.
    const old = Boolean(err && err.code === 'browser_old'); let message = (err && err.message) || String(err);
    if (old) {
      // In the page's language, which the shell then keeps; without catalogs, the English line.
      try { page.RukooI18n.setLanguage(require('./language').pageLanguage(page)); message = page.RukooI18n.t('chat.web.oldBody'); } catch (_) {}
      (page.console || console).warn('[web] Rukoo needs a newer browser');
    } else (page.console || console).error('[web] Rukoo could not start', err);
    const answer = old ? { ok: false, error: message, code: 'browser_old' } : { ok: false, error: message };
    mail = Object.freeze({ platform: 'web', async invoke() { return { ...answer }; }, async call() { throw new Error(message); },
      on() { return () => {}; }, pathForFile() { return ''; } });
  }
  Object.defineProperty(page, 'mail', { value: mail, enumerable: true, configurable: false, writable: false });
})(globalThis);
