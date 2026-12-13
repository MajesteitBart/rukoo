'use strict';
// Turns an agent's draft body into the HTML structure Rukoo's composer uses: one <div> per line, <div><br></div> for an
// empty line. The renderer sanitizes the result again before it touches the editor.
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
const EMPTY = '<div><br></div>';
// Control characters (except tab and newline) have no place in a draft and would collide with placeholders.
const lines = (text) => String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/^\n+|\n+$/g, '').split('\n');
const line = (html) => (html ? `<div>${html}</div>` : EMPTY);
function textToHtml(text) { return lines(text).map((l) => line(esc(l))).join(''); }
// Inline markdown: code spans, links, bare URLs, bold, italic. Everything else is escaped. Link labels may carry emphasis
// but no further links.
function inline(src) {
  const slots = [];
  const keep = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  const s = src
    .replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${esc(code)}</code>`))
    .replace(/\[([^\]\n]+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (_, label, url) => (SAFE_HREF.test(url) ? keep(`<a href="${esc(url)}">${emphasis(esc(label))}</a>`) : keep(emphasis(esc(label)))))
    .replace(/\b(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"\]])/g, (url) => keep(`<a href="${esc(url)}">${esc(url)}</a>`))
    .replace(/\bmailto:[^\s<>()]+[^\s<>().,;:!?'"\]]/g, (url) => keep(`<a href="${esc(url)}">${esc(url.slice(7))}</a>`));
  return emphasis(esc(s)).replace(/\u0000(\d+)\u0000/g, (_, i) => slots[Number(i)]);
}
function emphasis(html) {
  return html
    .replace(/\*\*(?=\S)([^*]+?)(?<=\S)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^\w])__(?=\S)([^_]+?)(?<=\S)__(?!\w)/g, '$1<b>$2</b>')
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/g, '$1<i>$2</i>')
    // Underscores only count at word edges, so snake_case and file_names stay as they are.
    .replace(/(^|[^\w])_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)/g, '$1<i>$2</i>');
}
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/, ORDERED = /^\s{0,3}\d{1,3}[.)]\s+(.*)$/, QUOTE = /^\s{0,3}>\s?(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/, FENCE = /^\s{0,3}```/, RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
function markdownToHtml(text) {
  const src = lines(text);
  const out = [];
  let blank = false;
  const block = (html) => { if (blank && out.length) out.push(EMPTY); blank = false; out.push(html); };
  // The run of lines from i on that match re, mapped by fn.
  const run = (i, re, fn) => {
    const items = [];
    for (; i < src.length && re.test(src[i]); i++) items.push(fn(re.exec(src[i])[1]));
    return [i, items];
  };
  for (let i = 0; i < src.length; ) {
    const l = src[i];
    const list = BULLET.test(l) ? BULLET : ORDERED.test(l) ? ORDERED : null;
    let items;
    if (!l.trim()) { blank = true; i++; } else if (FENCE.test(l)) {
      const body = [];
      for (i++; i < src.length && !FENCE.test(src[i]); i++) body.push(src[i]);
      i++;
      block(`<pre><code>${esc(body.join('\n'))}</code></pre>`);
    } else if (RULE.test(l)) { block('<hr>'); i++; } else if (list) {
      [i, items] = run(i, list, (item) => `<li>${inline(item)}</li>`);
      const tag = list === BULLET ? 'ul' : 'ol';
      block(`<${tag}>${items.join('')}</${tag}>`);
    } else if (QUOTE.test(l)) {
      [i, items] = run(i, QUOTE, (q) => line(inline(q)));
      block(`<blockquote>${items.join('')}</blockquote>`);
    } else {
      const heading = HEADING.exec(l);
      // Headings read as shouting in an email; a bold line keeps the structure without the size.
      block(line(heading ? `<b>${inline(heading[1])}</b>` : inline(l)));
      i++;
    }
  }
  return out.join('');
}
function toHtml(text, format = 'markdown') {
  if (format === 'html') return String(text == null ? '' : text);
  if (format === 'text') return textToHtml(text);
  return markdownToHtml(text);
}

module.exports = { toHtml, textToHtml, markdownToHtml, escapeHtml: esc };
