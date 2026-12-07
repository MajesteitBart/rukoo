'use strict';
// The chat's permission levels for the cards Rukoo decides on (mail_action, create_event, propose_action), strictest first: strictest() relies on the order.
// ask waits for the user on every change; auto goes ahead with what only the user sees and is easy to undo; full shows no cards.
const PERMISSIONS = ['ask', 'auto', 'full']; // The agent programs' own permission requests follow the agent's own setting.
// A move only when it lands in neither Trash nor Spam: a move to Spam teaches the spam filter.
const AUTO_MAIL = new Set(['archive', 'move', 'mark_read', 'mark_unread', 'star', 'unstar']);
const permissionLevel = (value) => (PERMISSIONS.includes(value) ? value : null);
// One Rukoo does not know counts as Ask, and so does none.
function strictest(levels) { const known = (levels || []).map((l) => permissionLevel(l) || 'ask'); return PERMISSIONS.find((p) => known.includes(p)) || 'ask'; }
// request: {kind: 'mail', action, intoTrash, intoSpam} | {kind: 'calendar', guests, mine} | {kind: 'proposal'}.
function needsApproval(level, request = {}) {
  if (level === 'full') return false; if (level !== 'auto') return true;
  switch (request.kind) {
    case 'mail': return !(AUTO_MAIL.has(request.action) && request.intoTrash !== true && request.intoSpam !== true);
    case 'calendar': return !(request.mine === true && !(Number(request.guests) > 0));
    default: return true;
  }
}
module.exports = { PERMISSIONS, AUTO_MAIL, permissionLevel, strictest, needsApproval };
