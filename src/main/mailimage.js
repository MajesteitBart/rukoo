'use strict';
const { t } = require('../i18n');
const { imageType } = require('./logos');
const { safeName } = require('./files');
// The reader's Copy, Open and Save image. Only raster images pass the sniff: SVG can carry script.
const MAX_BYTES = 25 * 1024 * 1024;
const TIMEOUT = 20000;
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/x-icon': 'ico' };
const unavailable = () => new Error(t('errors.image.unavailable'));
const unsupported = () => new Error(t('errors.image.unsupported'));
function sniff(buf) { return buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d ? 'image/bmp' : imageType(buf); }
function fromDataUrl(src) {
  const m = /^data:([^,]*),(.*)$/is.exec(src);
  if (!m) return null;
  if (/;base64$/i.test(m[1])) return Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  return Buffer.from(m[2].replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), 'latin1');
}
async function readCapped(res) {
  if (Number(res.headers.get('content-length')) > MAX_BYTES) throw unavailable();
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) { reader.cancel().catch(() => {}); throw unavailable(); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
function imageName(src, type) {
  let base = '';
  if (/^https?:/i.test(src)) { try { base = decodeURIComponent(new URL(src).pathname.split('/').pop() || ''); } catch { base = ''; } }
  base = base.replace(/\.[a-z0-9]{1,5}$/i, '').slice(0, 100);
  return `${base ? safeName(base) : t('native.image.defaultName')}.${EXT[type]}`;
}
async function mailImage(src, { fetch: fetchImpl = fetch, timeout = TIMEOUT } = {}) {
  const url = typeof src === 'string' ? src : '';
  let content = null;
  if (/^data:/i.test(url)) content = fromDataUrl(url);
  else if (/^https?:\/\//i.test(url)) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeout) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      content = await readCapped(res);
    } catch { throw unavailable(); }
  }
  if (!content || !content.length) throw unsupported();
  if (content.length > MAX_BYTES) throw unavailable();
  const type = sniff(content);
  if (!type) throw unsupported();
  return { content, type, name: imageName(url, type) };
}
module.exports = { mailImage, imageName, MAX_BYTES };
