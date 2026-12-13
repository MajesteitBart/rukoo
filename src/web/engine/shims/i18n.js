'use strict';
// src/i18n/index.js for the browser build: the page's own RukooI18n, so the engine shares the page's language and loads no catalog twice.
const api = globalThis.RukooI18n;
if (!api || typeof api.t !== 'function') throw new Error('RukooI18n is missing: load i18n/en.js, nl.js and index.js before web/bridge.js');
module.exports = api;
