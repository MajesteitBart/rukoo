// Team chat text and mentions between the composer and the wire; no DOM, so node tests load it. Mentions are
// { actor, start, end } in UTF-8 byte offsets everywhere except the editor, which works in UTF-16.
import { findUrls } from './linkify.js';

export const TEXT_LIMIT = 16384;
export const MENTION_LIMIT = 32;
export const DRAFT_TEXT_LIMIT = 4 * TEXT_LIMIT;
export const DRAFT_MENTION_LIMIT = 100;
const DRAFT = { maxBytes: DRAFT_TEXT_LIMIT, maxMentions: DRAFT_MENTION_LIMIT };
const MEMBER_ID = /^u_[A-Za-z0-9_-]{22}$/;
const AGENT_KEY = /rka_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}/;
const AGENT_KEYS = new RegExp(AGENT_KEY.source, 'g');
export const KEY_MARK = '[agent key removed]';
export const hasAgentKey = (text) => AGENT_KEY.test(String(text ?? ''));
export function withoutAgentKeys(parts) {
  const list = Array.isArray(parts) ? parts : [];
  const textOf = (p) => (typeof p === 'string' ? p : String((p && p.label) ?? ''));
  const keys = [...list.map(textOf).join('').matchAll(AGENT_KEYS)].map((m) => [m.index, m.index + m[0].length]);
  const out = [];
  let at = 0;
  for (const p of list) {
    const s = textOf(p);
    const from = at;
    at += s.length;
    if (typeof p !== 'string' && !keys.some(([a, b]) => a < at && b > from)) out.push(p);
    else if (typeof out.at(-1) === 'string') out[out.length - 1] += s; else out.push(s);
  }
  return out.map((p) => (typeof p === 'string' ? p.replace(AGENT_KEYS, KEY_MARK) : p));
}
function unitAt(s, i) {
  const c = s.charCodeAt(i);
  if (c < 0x80) return [1, 1];
  if (c < 0x800) return [2, 1];
  if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { const d = s.charCodeAt(i + 1); if (d >= 0xdc00 && d <= 0xdfff) return [4, 2]; }
  return [3, 1];
}
function walk(s, each) {
  let bytes = 0;
  for (let i = 0; i < s.length; ) { const [n, units] = unitAt(s, i); bytes += n; i += units; each?.(bytes, i); }
  return bytes;
}
export const byteLength = (text) => walk(String(text ?? ''));
function boundaries(text) { const at = new Map([[0, 0]]); walk(text, (bytes, i) => at.set(bytes, i)); return at; }
const wellFormed = (s) => (typeof s.toWellFormed === 'function' ? s.toWellFormed() : s);
const normalize = (s) => wellFormed(String(s)).replace(/ /g, ' ').replace(/\r\n?/g, '\n');
function trimParts(parts) { // Merges strings and trims the text ends; a chip is never trimmed, as its label is the mention.
  const list = [];
  for (const p of parts) {
    if (typeof p === 'string') {
      if (!p) continue;
      if (typeof list.at(-1) === 'string') list[list.length - 1] += p; else list.push(p);
    } else if (p && typeof p.label === 'string' && p.label) list.push(p);
  }
  if (typeof list[0] === 'string') { list[0] = list[0].trimStart(); if (!list[0]) list.shift(); }
  const last = list.length - 1;
  if (typeof list[last] === 'string') { list[last] = list[last].trimEnd(); if (!list[last]) list.pop(); }
  return list;
}
export function toWire(parts) {
  const list = trimParts((parts || []).map((p) => (typeof p === 'string' ? normalize(p) : p && { member: p.member, label: wellFormed(String(p.label ?? '')) })));
  let text = '', bytes = 0;
  const mentions = [];
  for (const p of list) {
    const s = typeof p === 'string' ? p : p.label;
    const n = byteLength(s);
    if (typeof p !== 'string') mentions.push({ actor: p.member, start: bytes, end: bytes + n });
    text += s;
    bytes += n;
  }
  return { text, mentions, bytes };
}
export function sendProblem(wire) {
  if (!wire || !wire.text) return 'empty';
  if (wire.bytes > TEXT_LIMIT) return 'tooLong';
  if (wire.mentions.length > MENTION_LIMIT) return 'tooManyMentions';
  return null;
}
// Valid ranges with their UTF-16 from and to. A text over the byte limit keeps none, as the server never accepts it.
export function validMentions(text, mentions, { maxBytes = TEXT_LIMIT, maxMentions = MENTION_LIMIT } = {}) {
  const s = typeof text === 'string' ? text : '';
  if (!s || !Array.isArray(mentions) || !mentions.length || byteLength(s) > maxBytes) return [];
  const at = boundaries(s);
  const kept = [];
  let prevEnd = 0;
  for (const m of mentions) {
    if (kept.length >= maxMentions) break;
    if (!m || typeof m.actor !== 'string' || !MEMBER_ID.test(m.actor)) continue;
    const { start, end } = m;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end || start < prevEnd || !at.has(start) || !at.has(end)) continue;
    kept.push({ actor: m.actor, start, end, from: at.get(start), to: at.get(end) });
    prevEnd = end;
  }
  return kept;
}
export function toParts(text, mentions) {
  const s = typeof text === 'string' ? text : '';
  const parts = [];
  let i = 0;
  for (const m of validMentions(s, mentions, DRAFT)) {
    if (m.from > i) parts.push(s.slice(i, m.from));
    parts.push({ member: m.actor, label: s.slice(m.from, m.to) });
    i = m.to;
  }
  if (i < s.length) parts.push(s.slice(i));
  return parts;
}
export function appendToDraft(kept, text, mentions) {
  const before = kept && typeof kept.text === 'string' ? kept.text : '';
  const after = typeof text === 'string' ? text : '';
  const glue = before ? '\n' : '';
  const shift = byteLength(before + glue);
  const moved = (s, list, by) => validMentions(s, list, DRAFT).map(({ actor, start, end }) => ({ actor, start: start + by, end: end + by }));
  return { text: before + glue + after, mentions: [...moved(before, kept && kept.mentions, 0), ...moved(after, mentions, shift)] };
}
function withLinks(s, out) {
  let i = 0;
  for (const url of findUrls(s)) { if (url.start > i) out.push({ text: s.slice(i, url.start) }); out.push({ text: url.text, href: url.href }); i = url.end; }
  if (i < s.length) out.push({ text: s.slice(i) });
}
export function segments(text, mentions, { me = null, blocked = false } = {}) {
  const s = typeof text === 'string' ? text : '';
  const out = [];
  let i = 0;
  for (const m of blocked ? [] : validMentions(s, mentions)) {
    if (m.from > i) withLinks(s.slice(i, m.from), out);
    out.push({ text: s.slice(m.from, m.to), mention: m.actor, me: Boolean(me) && m.actor === me });
    i = m.to;
  }
  if (i < s.length) withLinks(s.slice(i), out);
  return out;
}
export const mentionsMember = (text, mentions, me, { blocked = false } = {}) => !(!me || blocked) && validMentions(text, mentions).some((m) => m.actor === me);
