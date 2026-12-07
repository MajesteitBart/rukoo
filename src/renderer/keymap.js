export const SCHEMES = ['rukoo', 'gmail', 'outlook', 'apple', 'thunderbird'];
export const ACTIONS = ['compose', 'reply', 'replyAll', 'forward', 'archive', 'delete', 'read', 'unread', 'toggleRead', 'readAll', 'star', 'move', 'category',
  'next', 'previous', 'toggleSelect', 'focusNext', 'focusPrevious', 'search', 'sync', 'print', 'selectAll'];
const KEYMAPS = {
  rukoo: {
    compose: ['Ctrl+N'], reply: ['Ctrl+R'], replyAll: ['Ctrl+Shift+R'], forward: ['Ctrl+F'], archive: ['E'], delete: ['Delete'],
    read: [{ mac: 'Ctrl+Shift+U', other: 'Ctrl+Q' }], unread: ['Ctrl+U'], readAll: ['Shift+Escape'], star: ['S'], move: ['Ctrl+Shift+V'], category: ['C'],
    next: ['J', 'ArrowDown'], previous: ['K', 'ArrowUp'], toggleSelect: [{ mac: 'X', other: 'Ctrl+Space' }, { mac: 'Control+Space', other: 'X' }],
    focusNext: ['Ctrl+ArrowDown'], focusPrevious: ['Ctrl+ArrowUp'], search: ['Ctrl+E', '/'], sync: ['F5'], print: ['Ctrl+P'], selectAll: ['Ctrl+A']
  },
  gmail: {
    compose: ['C'], reply: ['R'], replyAll: ['A'], forward: ['F'], archive: ['E'], delete: ['#', 'Delete'], read: ['Shift+I'], unread: ['Shift+U'],
    readAll: ['Shift+Escape'], star: ['S'], move: ['V'], category: ['L'], next: ['J', 'ArrowDown'], previous: ['K', 'ArrowUp'], toggleSelect: ['X'],
    focusNext: ['Ctrl+ArrowDown'], focusPrevious: ['Ctrl+ArrowUp'], search: ['/'], sync: ['Shift+N', 'F5'], print: ['Ctrl+P'], selectAll: ['Ctrl+A']
  },
  outlook: {
    compose: ['Ctrl+N'], reply: ['Ctrl+R'], replyAll: ['Ctrl+Shift+R'], forward: ['Ctrl+F'], archive: ['Backspace'], delete: ['Delete'], read: ['Ctrl+Q'],
    unread: ['Ctrl+U'], readAll: ['Shift+Escape'], star: ['Insert'], move: ['Ctrl+Shift+V'], category: ['Ctrl+Shift+C'], next: ['ArrowDown', 'Ctrl+.'],
    previous: ['ArrowUp', 'Ctrl+,'], toggleSelect: [{ mac: 'Control+Space', other: 'Ctrl+Space' }, { mac: 'X' }], focusNext: ['Ctrl+ArrowDown'],
    focusPrevious: ['Ctrl+ArrowUp'], search: ['Ctrl+E', 'F3'], sync: ['F9', 'F5'], print: ['Ctrl+P'], selectAll: ['Ctrl+A']
  },
  apple: {
    compose: ['Ctrl+N'], reply: ['Ctrl+R'], replyAll: ['Ctrl+Shift+R'], forward: ['Ctrl+Shift+F'], archive: [{ mac: 'Control+Ctrl+A', other: 'Ctrl+Alt+A' }],
    delete: ['Delete', 'Backspace'], toggleRead: ['Ctrl+Shift+U'], readAll: ['Shift+Escape'], star: ['Ctrl+Shift+L'], move: ['Ctrl+Shift+V'],
    category: ['Ctrl+Shift+C'], next: ['ArrowDown'], previous: ['ArrowUp'], search: ['Ctrl+Alt+F'], sync: ['Ctrl+Shift+N'], print: ['Ctrl+P'], selectAll: ['Ctrl+A']
  },
  thunderbird: {
    compose: ['Ctrl+N', 'Ctrl+M'], reply: ['Ctrl+R'], replyAll: ['Ctrl+Shift+R'], forward: ['Ctrl+L'], archive: ['A'], delete: ['Delete'], toggleRead: ['M'],
    readAll: ['Shift+C', 'Shift+Escape'], star: ['S'], move: ['Ctrl+Shift+V'], category: ['Ctrl+Shift+C'], next: ['F', 'ArrowDown'], previous: ['B', 'ArrowUp'],
    toggleSelect: [{ mac: 'Control+Space', other: 'Ctrl+Space' }, { mac: 'X' }], focusNext: ['Ctrl+ArrowDown'], focusPrevious: ['Ctrl+ArrowUp'],
    search: ['Ctrl+K'], sync: ['F5', 'Ctrl+T'], print: ['Ctrl+P'], selectAll: ['Ctrl+A']
  }
};
const mac = () => globalThis.mail?.platform === 'darwin';
let current = 'rukoo';
export function setKeymap(id) { current = SCHEMES.includes(id) ? id : 'rukoo'; }
export const keymap = () => current;
export const bindings = (action, scheme = current) => ((KEYMAPS[scheme] || KEYMAPS.rukoo)[action] || []).map((b) => (typeof b === 'string' ? b : mac() ? b.mac : b.other)).filter(Boolean);
const NAMES = { ArrowDown: '↓', ArrowUp: '↑', Delete: 'Delete', Backspace: 'Backspace', Insert: 'Insert', Escape: 'Esc', Space: 'Space' };
const MAC_PARTS = { Ctrl: '⌘', Control: '⌃', Alt: '⌥', Shift: '⇧', Backspace: '⌫', Delete: '⌦' };
export function display(binding) {
  const parts = binding.split(/\+(?!$)/);
  if (mac()) return parts.map((p) => MAC_PARTS[p] || NAMES[p] || p).join('');
  return parts.map((p) => NAMES[p] || p).join('+');
}
export function keyLabel(action, scheme = current) { const first = bindings(action, scheme)[0]; return first ? display(first) : ''; }
export function tip(label, action) { const key = keyLabel(action); return key ? `${label} (${key})` : label; }
function modifiersMatch(e, ctrl, control) {
  if (!ctrl && !control) return !e.ctrlKey && !e.metaKey;
  if (!mac()) return e.ctrlKey && !e.metaKey;
  if (ctrl && control) return e.ctrlKey && e.metaKey;
  if (control) return e.ctrlKey && !e.metaKey;
  return e.metaKey || e.ctrlKey;
}
function matches(e, binding) {
  const parts = binding.split(/\+(?!$)/);
  const key = parts.pop();
  if (!modifiersMatch(e, parts.includes('Ctrl'), parts.includes('Control'))) return false;
  if (parts.includes('Alt') !== e.altKey) return false;
  if (key.length === 1 && !/[a-z0-9]/i.test(key)) return e.key === key;
  if (parts.includes('Shift') !== e.shiftKey) return false;
  if (key === 'Space') return e.key === ' ';
  return key.length === 1 ? e.key.toLowerCase() === key.toLowerCase() : e.key === key;
}
export function actionFor(e, { typing = false } = {}) { // The action a key press means in the current scheme, or null. Single keys never act while typing.
  for (const action of ACTIONS) {
    for (const b of bindings(action)) {
      const plain = !/(^|\+)(Ctrl|Control|Alt)\+/.test(b) && !/^F\d+$/.test(b);
      if (typing && plain) continue;
      if (matches(e, b)) return action;
    }
  }
  return null;
}
