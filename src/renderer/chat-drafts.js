// Team chat's draft versions (contract 3.8, 3.19), one per workspace, room and thread, shared by every composer that writes
// that draft, so a send's answer is reconciled against the draft as it is now.
// A slot: { version, parts, pending, live }; live is the composer on screen: { takeBack(parts, ticket), dropSent(parts) }.
const slots = new Map();
export const draftSlotKey = (ws, c, root) => JSON.stringify([ws, c, root || null]);
function slot(key) { if (!slots.has(key)) slots.set(key, { version: 0, parts: null, pending: 0, live: null }); return slots.get(key); }
export function attachDraft(key, composer) { slot(key).live = composer; }
export function detachDraft(key, composer) {
  const s = slots.get(key);
  if (!s || s.live !== composer) return;
  s.live = null;
  if (!s.pending) slots.delete(key);
}
export function draftWritten(key, parts) {
  const s = slot(key);
  s.version += 1;
  s.parts = parts && parts.length ? parts : null;
  const version = s.version;
  if (!s.live && !s.pending) slots.delete(key);
  return version;
}
export function sendStarted(key, extra = {}) { const s = slot(key); s.pending += 1; return { ...extra, key, version: s.version }; }
export function sendSettled(ticket, ok, sent, save) {
  const s = slot(ticket.key);
  s.pending = Math.max(0, s.pending - 1);
  const unchanged = s.version === ticket.version;
  if (ok) {
    if (unchanged) { draftWritten(ticket.key, null); save(null); if (s.live) s.live.dropSent(sent); }
  } else if (s.live) s.live.takeBack(sent, ticket);
  else { const since = unchanged ? null : s.parts; const back = since ? [...sent, '\n', ...since] : sent; draftWritten(ticket.key, back); save(back); }
  if (!s.live && !s.pending) slots.delete(ticket.key);
}
