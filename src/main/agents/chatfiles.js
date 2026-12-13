'use strict';
// Files attached to a chat message: staged in memory (the renderer holds tokens, never paths) until sent, then copied
// into the chat's folder in the agent workspace, where agents open them or read them with read_chat_file.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const iconv = require('iconv-lite');
const { RISKY, safeName, markOfTheWebAsync } = require('../files');
const { isPdf } = require('../pdftext');
const FILE_MAX = 10 * 1024 * 1024; // the same cap as read_attachment's
const MAX_FILES = 10; const MAX_EMAILS = 10;
// A staged file is never let go of to make room for another: past these a new one is refused ('full').
const STAGED_MAX = 30; const STAGED_BYTES = 120 * 1024 * 1024; const STAGED_TTL = 2 * 60 * 60 * 1000;
const FILE_TEXT_INLINE = 20000; const TURN_TEXT_MAX = 60000; const INLINE_IMAGE_MAX = Math.floor(3.75 * 1024 * 1024); // Claude's API takes 5 MB, base64
async function readCapped(file, max, signal = null) {
  if (signal) signal.throwIfAborted();
  const handle = await fs.promises.open(file, 'r');
  try {
    const parts = [];
    let total = 0;
    for (;;) {
      if (signal) signal.throwIfAborted();
      const chunk = Buffer.allocUnsafe(Math.min(1024 * 1024, max + 1 - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      parts.push(chunk.subarray(0, bytesRead));
      total += bytesRead;
      if (total > max) return null;
    }
    return Buffer.concat(parts, total);
  } finally { await handle.close(); }
}
const TEXT_TYPES = /^(text\/|application\/(json|xml|csv|x-yaml|yaml|ics)\b)/;
const TEXT_EXT = /\.(csv|md|markdown|ics|txt|json|xml|yaml|yml|log|vcf)$/i;
const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp)$/;
const OFFICE = 'application/vnd.openxmlformats-officedocument.';
const TYPES = {
  pdf: 'application/pdf', txt: 'text/plain', log: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values',
  json: 'application/json', xml: 'application/xml', yaml: 'application/yaml', yml: 'application/yaml', ics: 'text/calendar', vcf: 'text/vcard', html: 'text/html',
  htm: 'text/html', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', eml: 'message/rfc822',
  doc: 'application/msword', docx: `${OFFICE}wordprocessingml.document`, xls: 'application/vnd.ms-excel', xlsx: `${OFFICE}spreadsheetml.sheet`,
  ppt: 'application/vnd.ms-powerpoint', pptx: `${OFFICE}presentationml.presentation`, odt: 'application/vnd.oasis.opendocument.text', rtf: 'application/rtf',
  zip: 'application/zip'
};
const rand = (n) => crypto.randomBytes(n).toString('hex').slice(0, n);
// By name, or by the bytes for a PDF; never by what the renderer says.
function typeOf(name, data) { return data && isPdf(data) ? 'application/pdf' : TYPES[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream'; }
function kindOf(name, type) {
  return type === 'application/pdf' ? 'pdf' : IMAGE_TYPES.test(type) ? 'image' : TEXT_TYPES.test(type) || TEXT_EXT.test(name) ? 'text' : 'file';
}
function cleanName(name) {
  const n = safeName(name);
  if (n.length <= 150) return n;
  const ext = path.extname(n).slice(0, 20);
  return n.slice(0, 150 - ext.length) + ext;
}
function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return iconv.decode(buffer.subarray(2), 'utf16le');
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return iconv.decode(buffer.subarray(2), 'utf16be');
  const body = buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf ? buffer.subarray(3) : buffer;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(body); } catch (_) { return iconv.decode(body, 'win1252'); }
}
const shown = (f) => ({ id: f.id, name: f.name, size: f.size, type: f.type, kind: f.kind });
function removeDir(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
async function removeFiles(files) { await Promise.all(files.map((full) => fs.promises.rm(full, { force: true }).catch(() => {}))); }
// Rukoo's ids are safe as they are; anything else becomes a hash, so no id can point outside.
const folderOf = (cid) => (/^[A-Za-z0-9_-]{1,100}$/.test(String(cid)) ? String(cid) : `c_${crypto.createHash('sha256').update(String(cid)).digest('hex').slice(0, 24)}`);
const copyName = (id, name) => { const ext = path.extname(name).toLowerCase(); return `${id}${/^\.[a-z0-9]{1,10}$/.test(ext) ? ext : ''}`; };
const COPY_NAME = /^f_[0-9a-f]{10}(\.[a-z0-9]{1,10})?$/;
class ChatFiles {
  constructor(root, pdf) { Object.assign(this, { root, pdf, staged: new Map() }); }
  refuse(name, size) { return RISKY.test(cleanName(name)) ? 'blocked' : Number(size) > FILE_MAX ? 'too-big' : null; }
  // A file can grow after its size was checked, so it is read only up to FILE_MAX.
  async stagePaths(paths, room) {
    let left = Number.isInteger(room) ? Math.max(0, Math.min(room, MAX_FILES)) : MAX_FILES;
    const out = [];
    for (const file of paths) {
      const name = path.basename(file);
      if (!left) { out.push({ name, error: 'too-many' }); continue; }
      try {
        const refused = this.refuse(name, (await fs.promises.stat(file)).size);
        const data = refused ? null : await readCapped(file, FILE_MAX);
        const staged = refused ? { name, error: refused } : data ? this.stage(name, data) : { name, error: 'too-big' };
        if (!staged.error) left--;
        out.push(staged);
      } catch (_) { out.push({ name, error: 'unreadable' }); }
    }
    return out;
  }
  stage(name, data) {
    const clean = cleanName(name);
    const error = this.refuse(clean, data.length);
    if (error) return { name: clean, error };
    this.trim();
    const bytes = [...this.staged.values()].reduce((n, s) => n + s.size, 0);
    if (this.staged.size >= STAGED_MAX || bytes + data.length > STAGED_BYTES) return { name: clean, error: 'full' };
    const type = typeOf(clean, data);
    const entry = { id: `s_${rand(16)}`, name: clean, size: data.length, type, kind: kindOf(clean, type), data, at: Date.now() };
    this.staged.set(entry.id, entry);
    entry.timer = setTimeout(() => this.expire(entry.id), STAGED_TTL);
    if (entry.timer.unref) entry.timer.unref();
    return shown(entry);
  }
  unstage(id) { const s = this.staged.get(id); if (s) clearTimeout(s.timer); return this.staged.delete(id); }
  // Past STAGED_TTL a file goes, unless keep() is copying it: then it goes once the copy is over.
  expire(id) { const s = this.staged.get(id); if (s && s.copying) s.expired = true; else this.unstage(id); }
  trim() { const now = Date.now(); for (const [id, s] of this.staged) if (now - s.at > STAGED_TTL) this.expire(id); }
  dispose() { this.closed = true; for (const id of [...this.staged.keys()]) this.unstage(id); }
  missing(ids) { return [...new Set(ids)].filter((id) => !this.pending([id])); }
  pending(ids) {
    const out = [];
    for (const id of ids) {
      const s = this.staged.get(id);
      if (!s || s.copying || Date.now() - s.at > STAGED_TTL) return null;
      if (!out.includes(s)) out.push(s);
    }
    return out;
  }
  dir(cid) { return path.join(this.root, folderOf(cid)); }
  // Only the file's own name counts, so a changed conversations.json can't point anywhere else.
  path(cid, f) { return path.join(this.dir(cid), path.basename(String((f && f.file) || ''))); }
  read(cid, f) { return fs.readFileSync(this.path(cid, f)); }
  async load(cid, f, { signal = null } = {}) {
    const data = await readCapped(this.path(cid, f), FILE_MAX, signal);
    if (!data) throw new Error('larger than a chat file can be');
    return data;
  }
  // All or nothing: when a write fails, the copies made go and every file stays staged.
  async keep(cid, entries) {
    for (const s of entries) s.copying = true;
    const kept = [];
    const written = [];
    try {
      const dir = this.dir(cid);
      await fs.promises.mkdir(dir, { recursive: true });
      for (const s of entries) {
        if (this.closed) throw new Error('Rukoo is closing');
        const id = `f_${rand(10)}`;
        const file = copyName(id, s.name);
        const full = path.join(dir, file);
        written.push(full);
        await fs.promises.writeFile(full, s.data);
        await markOfTheWebAsync(full);
        kept.push({ id, name: s.name, file, size: s.size, type: s.type, kind: s.kind, at: Date.now() });
      }
    } catch (err) { await removeFiles(written); for (const s of entries) { s.copying = false; if (s.expired) this.unstage(s.id); } throw err; }
    for (const s of entries) this.unstage(s.id);
    return kept;
  }
  discard(cid, kept) { return removeFiles(kept.map((f) => this.path(cid, f))); }
  async restage(cid, kept, { keep = false } = {}) {
    const out = [];
    for (const f of kept) { try { out.push(this.stage(f.name, await this.load(cid, f))); } catch (_) { out.push({ name: f.name, error: 'unreadable' }); } }
    if (!keep) await this.discard(cid, kept);
    return out;
  }
  // PDFs are read side by side by reader processes (pdfread.js); text shares TURN_TEXT_MAX in message order.
  async forTurn(cid, files, { signal = null } = {}) {
    const found = await Promise.all(files.map(async (f) => {
      const out = { ...shown(f), path: this.path(cid, f) };
      try {
        const stat = await fs.promises.stat(out.path);
        if (!stat.isFile()) throw new Error('not a file');
        return { f, out, size: stat.size };
      } catch (_) { return { f, out: { ...out, missing: true } }; }
    }));
    for (const x of found) {
      if (!x.out.missing && x.f.kind === 'pdf') x.pdf = this.pdf.read((stop) => this.load(cid, x.f, { signal: stop }), { maxChars: FILE_TEXT_INLINE, signal });
    }
    let room = TURN_TEXT_MAX;
    const result = [];
    for (const { f, out, size, pdf } of found) {
      if (out.missing) { result.push(out); continue; }
      const max = Math.min(FILE_TEXT_INLINE, room);
      if (out.kind === 'text' && max > 0) {
        let data;
        try { data = await this.load(cid, f); } catch (_) { result.push({ ...out, missing: true }); continue; }
        const text = decodeText(data);
        out.text = text.slice(0, max);
        out.truncated = text.length > max;
      } else if (out.kind === 'text') out.omitted = size > 0;
      else if (pdf) {
        const read = await pdf;
        if (max > 0 && read.text) Object.assign(out, { text: read.text.slice(0, max), truncated: read.truncated || read.text.length > max });
        else if (read.text) out.omitted = true;
        Object.assign(out, { partial: read.partial === true, failed: read.failed || null, encrypted: read.encrypted, empty: !read.text });
      } else if (out.kind === 'image') out.inline = size <= INLINE_IMAGE_MAX;
      room -= (out.text || '').length;
      result.push(out);
    }
    return result;
  }
  remove(cid) { removeDir(this.dir(cid)); }
  // At start: folders of chats that are gone go, and in the others keep()'s own copies (known by name) no message kept.
  prune(chats) {
    const known = new Map();
    for (const [cid, files] of chats) known.set(folderOf(cid), new Set((files || []).map((f) => path.basename(String(f.file)))));
    let names = [];
    try { names = fs.readdirSync(this.root); } catch (_) { return; }
    for (const name of names) {
      const dir = path.join(this.root, name);
      const kept = known.get(name);
      if (!kept) { removeDir(dir); continue; }
      let copies = [];
      try { copies = fs.readdirSync(dir).filter((file) => COPY_NAME.test(file) && !kept.has(file)); } catch (_) { continue; }
      for (const file of copies) { try { fs.rmSync(path.join(dir, file), { force: true }); } catch (_) {} } // in use: the next start tries again
    }
  }
}
module.exports = {
  ChatFiles, decodeText, typeOf, kindOf, cleanName, shown, TEXT_TYPES, TEXT_EXT, IMAGE_TYPES, FILE_MAX, STAGED_TTL, MAX_FILES, MAX_EMAILS, FILE_TEXT_INLINE,
  TURN_TEXT_MAX, INLINE_IMAGE_MAX
};
