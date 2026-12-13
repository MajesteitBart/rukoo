import { t } from './i18n.js';
import { api, toast, showMenu, menuCount } from './ui.js';

const run = (work) => work.catch((err) => toast(err.message, 5000));
export function editMenu(editor, { onOpen } = {}) {
  let pending = null;
  const onContext = (e) => { pending = editor.contains(e.target) ? { x: e.clientX, y: e.clientY, menus: menuCount() } : null; };
  document.addEventListener('contextmenu', onContext, true);
  const off = window.mail.on(({ type, payload }) => {
    if (type !== 'edit-menu' || !pending || !editor.isConnected) return;
    const at = pending;
    pending = null;
    if (menuCount() !== at.menus) return;
    open(editor, payload || {}, at);
    if (onOpen) onOpen();
  });
  return () => { document.removeEventListener('contextmenu', onContext, true); off(); };
}
function open(editor, info, at) { // info: { word, suggestions, canPaste, canPastePlain } from main. The items follow Chromium's own menu.
  const sel = window.getSelection();
  const range = sel.rangeCount && editor.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
  const selected = Boolean(range && !range.collapsed);
  const back = () => {
    editor.focus();
    if (!range) return;
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(range);
  };
  const act = (method, ...args) => () => { back(); run(api(method, ...args)); };
  const items = [];
  if (info.word) {
    const suggestions = Array.isArray(info.suggestions) ? info.suggestions.filter((w) => typeof w === 'string' && w) : [];
    for (const word of suggestions) items.push({ label: word, action: act('replaceMisspelling', word) });
    if (!suggestions.length) items.push({ label: t('composer.spelling.none'), disabled: true });
    items.push({ icon: 'dictionary', label: t('composer.spelling.add'), action: act('addToDictionary') }, { separator: true });
  }
  items.push(
    { icon: 'cut', label: t('composer.edit.cut'), shortcut: 'Ctrl+X', disabled: !selected, action: act('nativeEdit', 'cut') },
    { icon: 'copy', label: t('composer.edit.copy'), shortcut: 'Ctrl+C', disabled: !selected, action: act('nativeEdit', 'copy') },
    { icon: 'paste', label: t('composer.edit.paste'), shortcut: 'Ctrl+V', disabled: !info.canPaste, action: act('nativeEdit', 'paste') },
    { icon: 'pastePlain', label: t('composer.edit.pastePlain'), shortcut: 'Ctrl+Shift+V', disabled: !info.canPastePlain, action: act('nativeEdit', 'pasteAndMatchStyle') },
    { separator: true },
    { icon: 'selectAll', label: t('composer.edit.selectAll'), shortcut: 'Ctrl+A', action: act('nativeEdit', 'selectAll') }
  );
  showMenu(editor, items, { at });
}
