import { t } from './i18n.js';
import { api, toast, showMenu, closeMenu } from './ui.js';

export function frameDoc(m, { light = false, darkEmails = true } = {}) {
  const invert = !light && darkEmails && m.isHtml;
  const textColor = light || invert ? '#15171c' : '#e6e8ee';
  const link = invert ? '#1a5fd0' : light ? '#2f63c8' : '#8ab0ff';
  const invertCss = invert
    ? `html{filter:invert(1) hue-rotate(180deg);background:#e2e3e8}
       img,picture,video,svg,[style*="background-image"]:not([data-rukoo-canvas]),[background]{filter:invert(1) hue-rotate(180deg)}`
    : '';
  // The frame's colour scheme must match the app's: Chromium paints a white backdrop behind a light-scheme frame inside a dark page. Inverted mail is drawn light and filtered dark.
  const scheme = light || invert ? 'light' : 'dark';
  return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank">
<style>
html{color-scheme:${scheme};color:${textColor};background:transparent;overflow:auto hidden}
body{margin:0;padding:0 2px 8px;font:14.5px/1.6 'Segoe UI',system-ui,sans-serif;overflow-wrap:anywhere}
::-webkit-scrollbar{width:9px;height:9px}
::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}
::-webkit-scrollbar-thumb{background:rgba(128,128,128,.42) content-box;border:2px solid transparent;border-radius:9px}
::-webkit-scrollbar-thumb:hover{background-color:rgba(128,128,128,.62)}
a{color:${link}}
img{max-width:100%;height:auto}
pre{white-space:pre-wrap}
blockquote{border-left:3px solid rgba(128,128,128,.45);margin:0 0 0 2px;padding-left:12px}
${invertCss}
</style></head><body>${m.html || ''}</body></html>`;
}
function clearCanvas(doc) {
  const neutral = (el) => {
    const c = (getComputedStyle(el).backgroundColor.match(/[\d.]+/g) || []).map(Number);
    if (c.length < 3 || c[3] === 0) return false;
    return Math.min(c[0], c[1], c[2]) >= 225 && Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) <= 14;
  };
  const width = doc.body.clientWidth;
  const chain = [doc.body];
  let el = doc.body;
  for (let depth = 0; depth < 5; depth++) {
    const kids = [...el.children].filter((k) => !/^(STYLE|SCRIPT|META|LINK|TITLE)$/.test(k.tagName));
    if (kids.length !== 1 || kids[0].getBoundingClientRect().width < width * 0.95) break;
    el = kids[0];
    chain.push(el);
  }
  for (const node of chain) {
    if (!neutral(node)) continue;
    // Setting part of a "background" shorthand makes Chromium write "background-image: initial", which the dark-mode
    // image rule matches. Unless the canvas has a real image, keep it out of that rule, or its text inverts twice.
    if (!getComputedStyle(node).backgroundImage.includes('url(')) node.setAttribute('data-rukoo-canvas', '');
    node.style.setProperty('background-color', 'transparent', 'important');
    node.removeAttribute('bgcolor');
  }
}
async function pngOf(url) { // A PNG of an image, for the clipboard. The data: URL comes from main, so the canvas is never tainted.
  const img = new Image();
  img.src = url;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  return canvas.toDataURL('image/png');
}
const run = (work, done) => work.then((res) => res && done && toast(done)).catch((err) => toast(err.message, 5000));
// Right-click in an email: the items follow what the pointer is on, in the order of Chromium's own menu. The frame
// runs no script, so the menu is the app's; the clipboard, downloads and image viewer are main's.
function frameMenu(frame, e) {
  const doc = frame.contentDocument;
  const el = e.target.nodeType === 1 ? e.target : e.target.parentElement;
  if (!doc || !el) return;
  e.preventDefault();
  const link = el.closest('a[href]');
  const href = link && /^(https?:|mailto:)/i.test(link.href) ? link.href : '';
  const img = el.closest('img');
  const src = img && /^(https?:|data:image\/)/i.test(img.currentSrc || img.src) ? img.currentSrc || img.src : '';
  const selected = String(doc.getSelection() || '').trim();
  const mailto = /^mailto:/i.test(href);
  let address = mailto ? href.slice(7).split('?')[0] : '';
  try { address = decodeURIComponent(address); } catch { }
  const items = [];
  if (href) {
    items.push(
      mailto ? { icon: 'compose', label: t('composer.titles.new'), sub: address, action: () => api('openExternal', href) } : { icon: 'globe', label: t('reader.content.openLink'), action: () => api('openExternal', href) },
      { icon: 'link', label: mailto ? t('reader.address.copy') : t('reader.content.copyLink'), action: () => run(api('copyText', mailto ? address : href), mailto ? t('reader.address.copied') : t('reader.content.linkCopied')) },
      { separator: true }
    );
  }
  if (src) {
    items.push(
      { icon: 'image', label: t('reader.content.openImage'), action: () => run(api('openImage', src)) },
      { icon: 'copy', label: t('reader.content.copyImage'), action: () => run(api('imageData', src).then(pngOf).then((png) => api('copyImage', png)), t('reader.content.imageCopied')) },
      { icon: 'download', label: t('reader.content.saveImage'), action: () => run(api('saveImage', src), t('reader.content.imageSaved')) },
      { separator: true }
    );
  }
  const focused = (fn) => () => { frame.contentWindow.focus(); fn(); };
  if (selected) items.push({ icon: 'copy', label: t('reader.content.copy'), shortcut: 'Ctrl+C', action: focused(() => run(api('nativeEdit', 'copy'))) });
  items.push({ icon: 'selectAll', label: t('reader.content.selectAll'), action: focused(() => doc.getSelection().selectAllChildren(doc.body)) });
  const r = frame.getBoundingClientRect();
  showMenu(frame, items, { at: { x: r.left + frame.clientLeft + e.clientX, y: r.top + frame.clientTop + e.clientY } });
}
const MIN_ZOOM = 0.8;
export function fillFrame(frame, m, opts = {}) {
  (frame.observers || []).forEach((o) => o.disconnect());
  frame.observers = [];
  const doc = frame.contentDocument;
  if (!doc) return;
  doc.open();
  doc.write(frameDoc(m, opts));
  doc.close();
  const fit = () => {
    const body = doc.body;
    const root = doc.documentElement;
    if (!body || !frame.isConnected) return;
    root.style.overflowY = '';
    if (opts.fitContent !== false) body.style.zoom = '';
    if (m.isHtml) clearCanvas(doc);
    if (opts.fitContent !== false) {
      const avail = frame.clientWidth;
      const needed = root.scrollWidth;
      if (needed > avail + 4) body.style.zoom = String(Math.max(MIN_ZOOM, avail / needed));
    }
    root.style.overflowX = root.scrollWidth > root.clientWidth + 4 ? '' : 'hidden';
    // A document's scroll height never drops below the frame's height, so measure with the frame collapsed and keep the surrounding scroll position, which the collapse would otherwise reset.
    const scroller = frame.closest('.reader-scroll, .compose-body');
    const top = scroller ? scroller.scrollTop : 0;
    frame.style.height = '0px';
    const height = Math.ceil(root.scrollHeight);
    frame.style.height = `${height}px`;
    const bar = frame.clientHeight - root.clientHeight;
    if (bar > 0) frame.style.height = `${height + bar}px`;
    if (root.scrollHeight > root.clientHeight + 1) root.style.overflowY = 'auto';
    if (scroller && scroller.scrollTop !== top) scroller.scrollTop = top;
  };
  fit();
  frame.observers = [new ResizeObserver(fit), new ResizeObserver(fit)];
  if (doc.body) frame.observers[0].observe(doc.body);
  frame.observers[1].observe(frame);
  doc.defaultView.addEventListener('load', fit);
  doc.addEventListener('mousedown', () => closeMenu()); // A click in the frame never reaches the window's own listener that closes an open menu.
  doc.addEventListener('contextmenu', (e) => frameMenu(frame, e));
  // Chromium's copy writes the computed text colour into the clipboard HTML. The dark theme's light grey (mail that is
  // not inverted) would paste as nearly white text, so Ctrl+C and the menu's Copy take the plain text alone.
  if (!opts.light && !(opts.darkEmails !== false && m.isHtml)) {
    doc.addEventListener('copy', (e) => {
      const text = String(doc.getSelection() || '');
      if (!text || !e.clipboardData) return;
      e.clipboardData.setData('text/plain', text);
      e.preventDefault();
    });
  }
  doc.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href');
    if (href && !href.startsWith('#')) window.mail.call('openExternal', a.href);
  });
}
