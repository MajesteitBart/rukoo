import { t } from './i18n.js';
import { api, esc, avatar, toast } from './ui.js';
import { mentionToken, rankPeople, mentionLabel, withoutAddress } from './mention-match.js';

const MENTION = 'a.mention[href^="mailto:" i]';
const NO_MENTION = 'a, blockquote, .signature, pre, code, [contenteditable="false"]';
const BLOCK = /^(DIV|P|LI|UL|OL|BLOCKQUOTE|TD|TH|TR|TABLE|H[1-6]|PRE|BR|HR)$/;
const STATUS = { to: 'composer.mentions.inTo', cc: 'composer.mentions.inCc', bcc: 'composer.mentions.inBcc' };
let contactsCache = null;
function mentionAddress(a) {
  try { return decodeURIComponent(a.getAttribute('href').replace(/^mailto:/i, '').split('?')[0]).trim().toLowerCase(); } catch (_) { return ''; }
}
export function lockMentions(root) { root.querySelectorAll(MENTION).forEach((a) => a.setAttribute('contenteditable', 'false')); }
export function outgoingHtml(editor, sendTo = null) {
  if (!editor.querySelector('a.mention')) return editor.innerHTML;
  const copy = document.implementation.createHTMLDocument('').importNode(editor, true); // A copy in its own document: exact, and its images don't load again.
  for (const a of copy.querySelectorAll('a.mention')) {
    a.removeAttribute('contenteditable');
    const prev = a.previousSibling;
    if (prev && prev.nodeType === Node.TEXT_NODE && /\S\u00a0$/.test(prev.data)) prev.data = `${prev.data.slice(0, -1)} `;
    const next = a.nextSibling;
    if (next && next.nodeType === Node.TEXT_NODE && /^\u00a0\S/.test(next.data)) next.data = ` ${next.data.slice(1)}`;
    const address = mentionAddress(a);
    if (sendTo && !sendTo.has(address)) {
      const span = copy.ownerDocument.createElement('span');
      span.className = 'mention';
      span.textContent = withoutAddress(a.textContent, address);
      a.replaceWith(span);
    }
  }
  return copy.innerHTML;
}
function charBefore(node, editor) {
  for (let n = node; n && n !== editor; n = n.parentNode) {
    for (let prev = n.previousSibling; prev; prev = prev.previousSibling) {
      if (prev.nodeType === Node.TEXT_NODE) {
        if (prev.data) return prev.data.slice(-1);
      } else if (prev.nodeType === Node.ELEMENT_NODE) { if (BLOCK.test(prev.tagName)) return ''; if (prev.textContent) return prev.textContent.slice(-1); }
    }
    const up = n.parentNode;
    if (!up || up === editor || (up.nodeType === Node.ELEMENT_NODE && BLOCK.test(up.tagName))) return '';
  }
  return '';
}
export function mountMentions({ editor, st, getData, listen, onClose, addCc, changed }) {
  const listId = `mentions-${crypto.randomUUID()}`;
  let open = null;
  let dismissed = null, thread = null, seq = 0;
  let spaceAfter = null;
  const scroller = editor.closest('.composer-scroll');
  editor.setAttribute('aria-haspopup', 'listbox');
  editor.setAttribute('aria-autocomplete', 'list');
  lockMentions(editor);
  const own = () => (getData().accounts || []).flatMap((a) => (a.identities || []).map((i) => i.address));
  const fieldOf = (address) => ['to', 'cc', 'bcc'].find((f) => st[f].some((a) => String(a.address || '').toLowerCase() === address.toLowerCase())) || null;
  const threadIds = () => {
    const o = st.original;
    const ids = [...(o ? [...(o.references || []), o.inReplyTo, o.messageId] : []), ...(st.references || []), st.inReplyTo];
    return [...new Set(ids.filter(Boolean))];
  };
  const threadPeople = () => {
    const o = st.original;
    const answered = o ? [o.from, ...(o.replyTo || []), ...(o.to || []), ...(o.cc || [])] : [];
    return [...st.to, ...st.cc, ...st.bcc, ...answered, ...(thread || [])].filter(Boolean);
  };
  const load = async () => {
    if (!contactsCache) contactsCache = await api('contacts').catch(() => []);
    if (!thread) {
      const ids = threadIds();
      const accountId = (st.original && st.original.accountId) || st.accountId;
      thread = ids.length ? await api('threadContacts', accountId, ids).catch(() => []) : [];
    }
  };
  const caretToken = () => {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return null;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE || !editor.contains(node)) return null;
    const blocked = node.parentElement && node.parentElement.closest(NO_MENTION);
    if (blocked && editor.contains(blocked)) return null;
    const tok = mentionToken(node.data.slice(0, sel.anchorOffset), charBefore(node, editor));
    return tok && { node, start: tok.start, end: sel.anchorOffset, query: tok.query };
  };
  const sameAt = (a, b) => Boolean(a && b && a.node === b.node && a.start === b.start);
  const select = (node, start, end) => {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return sel;
  };
  function close() {
    seq++;
    if (!open) return;
    open.box.remove();
    open = null;
    editor.removeAttribute('aria-controls');
    editor.removeAttribute('aria-activedescendant');
  }
  onClose(close);
  const optionId = (i) => `${listId}-${i}`;
  const setActive = (i) => {
    if (!open) return;
    open.active = i;
    const list = open.list;
    list.querySelectorAll('[role="option"]').forEach((el, j) => {
      el.classList.toggle('active', j === i);
      el.setAttribute('aria-selected', String(j === i));
      if (j !== i) return;
      if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop;
      else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight;
    });
    editor.setAttribute('aria-activedescendant', optionId(i));
  };
  const place = () => { // Never wider or taller than the window, so a low window or high zoom gets a list that scrolls.
    if (!open) return;
    const { box, token } = open;
    if (!token.node.isConnected) return close();
    const r = document.createRange();
    r.setStart(token.node, token.start);
    r.setEnd(token.node, Math.min(token.start + 1, token.node.length));
    const at = r.getBoundingClientRect();
    const view = scroller ? scroller.getBoundingClientRect() : null;
    if (view && (at.bottom < view.top || at.top > view.bottom)) return close();
    const width = Math.min(320, window.innerWidth - 16);
    box.style.width = `${width}px`;
    box.style.left = `${Math.max(8, Math.min(at.left - 10, window.innerWidth - width - 8))}px`;
    box.style.maxHeight = '';
    const full = box.offsetHeight;
    const below = at.bottom + 6;
    const roomBelow = window.innerHeight - 8 - below;
    const roomAbove = at.top - 6 - 8;
    const down = full <= roomBelow || roomBelow >= roomAbove;
    const height = Math.min(full, Math.max(48, down ? roomBelow : roomAbove));
    box.style.maxHeight = `${height}px`;
    box.style.top = `${Math.max(8, down ? Math.min(below, window.innerHeight - 8 - height) : at.top - 6 - height)}px`;
    if (open.list.children[open.active]) setActive(open.active);
  };
  const status = (field) => t(field ? STATUS[field] : 'composer.mentions.addsCc');
  function draw(token, hits) {
    const was = open && open.hits[open.active] ? open.hits[open.active].address : null;
    if (!open) {
      const box = document.createElement('div');
      box.className = 'suggest mention-suggest';
      box.innerHTML = `<div class="mention-list" role="listbox" id="${listId}"></div><div class="mention-hint" aria-hidden="true"></div>`;
      const list = box.querySelector('[role="listbox"]');
      const optionOf = (e) => (open ? e.target.closest('[role="option"]') : null);
      box.addEventListener('mousedown', (e) => e.preventDefault());
      list.addEventListener('click', (e) => { const el = optionOf(e); if (el) pick(open.hits[Number(el.dataset.i)]); });
      list.addEventListener('mousemove', (e) => { const el = optionOf(e); if (el && Number(el.dataset.i) !== open.active) setActive(Number(el.dataset.i)); });
      document.body.appendChild(box);
      open = { box, list, token, hits, active: 0 };
      editor.setAttribute('aria-controls', listId);
    }
    open.token = token;
    open.hits = hits;
    open.list.setAttribute('aria-label', t('composer.mentions.label'));
    open.list.innerHTML = hits.map((p, i) => {
      const field = fieldOf(p.address);
      const name = p.name || p.address;
      const tag = field ? `<span class="mention-tag" title="${esc(status(field))}">${esc(t(`reader.headers.${field}`))}</span>` : '';
      return `<div role="option" id="${optionId(i)}" data-i="${i}" aria-selected="false" aria-label="${esc(`${name}, ${p.address}, ${status(field)}`)}">${avatar(p, 'mention-avatar')}<span class="mention-who"><span class="mention-name">${esc(name)}</span>${p.name ? `<span class="addr">${esc(p.address)}</span>` : ''}</span>${tag}</div>`;
    }).join('');
    const hint = open.box.querySelector('.mention-hint');
    hint.textContent = t('composer.mentions.hint');
    hint.hidden = hits.every((p) => fieldOf(p.address));
    const keep = was ? hits.findIndex((p) => p.address === was) : -1;
    setActive(keep >= 0 ? keep : 0);
    place();
  }
  async function update() {
    const token = caretToken();
    if (!token) dismissed = null;
    if (!token || sameAt(token, dismissed)) return close();
    dismissed = null;
    const mine = ++seq;
    await load();
    if (mine !== seq) return;
    const now = caretToken();
    if (!now || !sameAt(now, token)) return close();
    const hits = rankPeople({ query: now.query, thread: threadPeople(), contacts: contactsCache, own: own() });
    if (!hits.length) return close();
    draw(now, hits);
  }
  function pick(person) {
    if (!open || !person) return;
    const token = caretToken();
    close();
    if (!token) return;
    select(token.node, token.start, token.end);
    const [local, ...domain] = person.address.split('@');
    const href = `mailto:${encodeURIComponent(local)}@${domain.join('@')}`;
    // Through the editing commands so Ctrl+Z works; locked only once in, as Chromium puts a locked piece on its own line.
    document.execCommand('insertHTML', false, `<a href="${esc(href)}" class="mention">${esc(mentionLabel(person))}</a>&nbsp;`);
    lockMentions(editor);
    const at = window.getSelection();
    spaceAfter = at.anchorNode && at.anchorNode.nodeType === Node.TEXT_NODE ? { node: at.anchorNode, offset: at.anchorOffset } : null;
    if (!fieldOf(person.address)) {
      addCc({ name: person.name || '', address: person.address });
      toast(t('composer.mentions.addedCc', { name: person.name || person.address }));
    }
    changed();
  }
  listen(editor, 'beforeinput', (e) => {
    const s = spaceAfter;
    spaceAfter = null;
    if (!s || e.inputType !== 'insertText' || !/^[,.:;!?)]/.test(e.data || '')) return;
    const sel = window.getSelection();
    if (!sel.isCollapsed || sel.anchorNode !== s.node || sel.anchorOffset !== s.offset || s.node.data[s.offset - 1] !== '\u00a0') return;
    e.preventDefault();
    select(s.node, s.offset - 1, s.offset);
    document.execCommand('insertText', false, e.data);
  });
  listen(editor, 'input', () => { update(); });
  listen(document, 'selectionchange', () => {
    if (!open) return;
    const token = caretToken();
    if (!token || !sameAt(token, open.token)) return close();
    if (token.query !== open.token.query) update();
  });
  listen(editor, 'keydown', (e) => {
    if (!open || e.isComposing || ['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return close();
    const n = open.hits.length;
    const nav = e.key === 'ArrowDown' || e.key === 'ArrowUp';
    const choose = e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey);
    if (!nav && !choose && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (nav) setActive((open.active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n);
    else if (choose) pick(open.hits[open.active]); else { dismissed = open.token; close(); }
  });
  listen(editor, 'blur', close);
  listen(editor, 'contextmenu', close);
  listen(window, 'resize', close);
  if (scroller) listen(scroller, 'scroll', place);
  return { close };
}
