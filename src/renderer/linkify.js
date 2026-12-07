// Finding web addresses in text, for the links the editor makes while you paste or type (editor-links.js).
// No DOM in here, so node can test it (test/linkify.test.js).
// An address starts with https://, http:// or www., not inside a word or another address, and runs to the next space,
// angle bracket or double quote. data: and blob: tokens are consumed whole so an address inside one is skipped.
const CANDIDATE = /(?<![\p{L}\p{N}@._/+=:-])(?:(?:data|blob):|(?<web>https?:\/\/|www\.))[^\s<>"“”«»]+/giu;
const TRAILING = '.,;:!?\'"’‘”。、，．；：！？';
const CLOSERS = { ')': '(', ']': '[' };
const emphasisBefore = (text, start) => /(?:\*{1,3}|~~)$/.exec(text.slice(Math.max(0, start - 3), start))?.[0];
function trimUrl(text, emphasis) {
  const n = { '(': 0, ')': 0, '[': 0, ']': 0 };
  for (let i = 0; i < text.length; i++) if (text[i] in n) n[text[i]]++;
  let end = text.length;
  while (end > 0) {
    const last = text[end - 1];
    if (TRAILING.includes(last)) end--;
    else if (CLOSERS[last] && n[last] > n[CLOSERS[last]]) {
      n[last]--;
      end--;
    } else if (emphasis && text.endsWith(emphasis, end)) { end -= emphasis.length; emphasis = undefined; } else break;
  }
  return text.slice(0, end);
}
function hasHost(text) {
  if (/^www\./i.test(text)) return /^www\.[\p{L}\p{N}-]+\.[\p{L}\p{N}]/iu.test(text);
  const authority = /^https?:\/\/([^/\\?#]+)/i.exec(text)?.[1] || '';
  if (authority.includes('[') || authority.includes(']')) return Boolean(URL.parse(text)?.hostname.startsWith('['));
  return /^[\p{L}\p{N}]/u.test(authority);
}
const hrefFor = (text) => (/^www\./i.test(text) ? `https://${text}` : text);
export function findUrls(text) {
  const source = String(text || '');
  const found = [];
  for (const m of source.matchAll(CANDIDATE)) {
    if (!m.groups.web) continue;
    const url = trimUrl(m[0], emphasisBefore(source, m.index));
    if (hasHost(url)) found.push({ start: m.index, end: m.index + url.length, text: url, href: hrefFor(url) });
  }
  return found;
}
export function soleUrl(text) {
  const s = String(text || '').trim();
  const [url, ...more] = findUrls(s);
  return url && !more.length && url.start === 0 && url.end === s.length ? url.href : null;
}
export function typedUrl(before) {
  const s = String(before || '');
  let start = s.length;
  while (start > 0 && !/\s/.test(s[start - 1])) start--;
  if (start === s.length) return null;
  const word = s.slice(start);
  const url = findUrls(word).pop();
  if (!url || trimUrl(word.slice(url.start), emphasisBefore(word, url.start)) !== url.text) return null;
  return { ...url, start: start + url.start, end: start + url.end };
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// A line of plain text as HTML that keeps its spaces and tabs, as Chromium's paste does.
const lineText = (s) => esc(s).replace(/\t/g, '<span style="white-space:pre">\t</span>').replace(/ {2,}/g, (run) => `${'&nbsp;'.repeat(run.length - 1)} `);
function lineHtml(line) {
  let html = '';
  let at = 0;
  for (const url of findUrls(line)) { html += `${lineText(line.slice(at, url.start))}<a href="${esc(url.href)}">${esc(url.text)}</a>`; at = url.end; }
  return (html + lineText(line.slice(at))).replace(/^ | $/g, '&nbsp;');
}
export function linkedHtml(text, block = 'div') {
  const s = String(text || '').replace(/\r\n?/g, '\n');
  if (!findUrls(s).length) return null;
  const lines = s.split('\n');
  if (lines.length === 1) return lineHtml(s);
  return lines.map((line) => `<${block}>${line ? lineHtml(line) : '<br>'}</${block}>`).join('');
}
export function linkHref(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  if (/^(https?:|mailto:)/i.test(s)) return s;
  const email = /^[^\s@/]+@[^\s@/]+$/.test(s) && /.\../.test(s.slice(s.indexOf('@') + 1));
  return email ? `mailto:${s}` : `https://${s}`;
}
export function bareHref(href) {
  const s = String(href || '').replace(/[\t\n\r]/g, '');
  let start = 0;
  let end = s.length;
  while (start < end && s.charCodeAt(start) <= 0x20) start++;
  while (end > start && s.charCodeAt(end - 1) <= 0x20) end--;
  return s.slice(start, end);
}
const SITE = /^(?:(https?:[/\\]*)([^/\\?#]*)|([a-z][a-z\d+.-]*:\/\/)([^/?#]*)|(mailto:)([^?#]*))/i;
const HOST_MAX = 64;
const PATH_MIN = 16;
function middle(text, max, head) {
  if (text.length <= max) return text;
  if (max < 2) return '…';
  const h = Math.floor((max - 1) * head);
  return `${text.slice(0, h)}…${text.slice(text.length - (max - 1 - h))}`;
}
function shortHost(host) {
  if (host.length <= HOST_MAX) return host;
  const labels = host.split('.');
  let kept = labels.splice(-2).join('.');
  while (labels.length && kept.length + labels.at(-1).length + 2 <= HOST_MAX) kept = `${labels.pop()}.${kept}`;
  return `…${kept}`;
}
// A long address as [site, path] for the link bubble. The site keeps its whole host, so accounts.google.com.attacker.example never reads as accounts.google.com; the path loses its middle.
export function shortUrlParts(url, max = 44) {
  const s = bareHref(url);
  const m = SITE.exec(s);
  if (!m) return ['', middle(s, max, 0.62)];
  const scheme = m[1] ?? m[3] ?? m[5];
  const host = m[2] ?? m[4] ?? m[6];
  const rest = s.slice(m[0].length);
  if (s.length <= max) return [scheme + host, rest];
  const site = scheme + shortHost(host);
  return [site, middle(rest, Math.max(max - site.length, PATH_MIN), 0.25)];
}
export const shortenUrl = (url, max) => shortUrlParts(url, max).join('');
