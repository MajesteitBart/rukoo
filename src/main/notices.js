'use strict';
const LIMIT = 20;
// On Windows only close() on the same object removes a timed-out notification from Action Center, so it stays held.
const GONE = new Set(['userCanceled', 'applicationHidden']);
class NoticeKeeper {
  constructor({ platform = process.platform, limit = LIMIT } = {}) { this.windows = platform === 'win32'; this.limit = limit; this.modes = new Map(); }
  group(mode) { let g = this.modes.get(mode); if (!g) this.modes.set(mode, (g = new Set())); return g; }
  keep(mode, n, key = null) {
    if (key !== null) this.closeKey(mode, key);
    const g = this.group(mode);
    const entry = { n, key };
    g.add(entry);
    const drop = () => g.delete(entry);
    n.on('click', drop);
    n.on('failed', drop);
    n.on('close', (details) => { const reason = details && details.reason; if (this.windows && !GONE.has(reason)) return; drop(); });
    while (g.size > this.limit) this.closeEntry(g, g.values().next().value);
    return n;
  }
  closeEntry(g, entry) {
    g.delete(entry);
    try { entry.n.close(); } catch (_) { /* Gone already. */ }
  }
  close(mode) { const g = this.modes.get(mode); if (!g) return 0; const all = [...g]; for (const entry of all) this.closeEntry(g, entry); return all.length; }
  closeKey(mode, key) {
    const g = this.modes.get(mode);
    if (!g) return false;
    let found = false;
    for (const entry of [...g]) { if (entry.key !== key) continue; this.closeEntry(g, entry); found = true; }
    return found;
  }
  keys(mode) { const g = this.modes.get(mode); return g ? [...new Set([...g].filter((e) => e.key !== null).map((e) => e.key))] : []; }
  size(mode) { const g = this.modes.get(mode); return g ? g.size : 0; }
}
module.exports = { NoticeKeeper, LIMIT };
