'use strict';
// Agent events the chat panel must not miss before it listens (IPC does not replay events for a late listener):
// a reveal, a pending approval and a request for the composer wait here; everything else goes out at once.
function held(payload) {
  if (!payload) return false; const { kind, item } = payload;
  return kind === 'reveal' || kind === 'ui' || (kind === 'item' && Boolean(item) && item.type === 'approval' && item.status === 'pending');
}
// Where an earlier version of this approval waits, or -1.
function approvalAt(waiting, payload) {
  const item = payload && payload.kind === 'item' ? payload.item : null; if (!item || item.type !== 'approval') return -1;
  return waiting.findIndex((p) => p.kind === 'item' && p.conversationId === payload.conversationId && p.item && p.item.id === item.id);
}
class PanelGate {
  constructor(send, max = 500) {
    this.send = send; this.max = max;
    this.listening = false; this.waiting = [];
  }
  event(payload) {
    if (this.listening) return this.send(payload);
    const at = approvalAt(this.waiting, payload); // A later update of a waiting approval replaces it while pending, and drops it once answered or expired.
    if (at >= 0) { if (held(payload)) return void (this.waiting[at] = payload); this.waiting.splice(at, 1); }
    if (!held(payload)) return this.send(payload);
    if (this.waiting.length >= this.max) this.waiting.shift();
    this.waiting.push(payload);
  }
  open() {
    this.listening = true; const waiting = this.waiting;
    this.waiting = []; for (const payload of waiting) this.send(payload);
  }
  close() { this.listening = false; }
}
module.exports = { PanelGate, held };
