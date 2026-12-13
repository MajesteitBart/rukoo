// The speaker label scorer, the same function as voice/crates/voice-meetings/tests/common/score.rs; both pass
// voice/fixtures/speaker-score-vectors.json. Spans are { start, end, speaker } in ms; a passage's speaker is its id (`call-2`) or null.
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const add = (map, key, value) => map.set(key, (map.get(key) || 0) + value);
function assign(passages, reference) {
  const scored = [];
  for (const p of passages) {
    const overlap = new Map();
    for (const r of reference) {
      const shared = Math.min(p.end, r.end) - Math.max(p.start, r.start);
      if (shared > 0 && r.speaker != null) add(overlap, r.speaker, shared);
    }
    let best = null;
    for (const name of [...overlap.keys()].sort(byName)) if (best === null || overlap.get(name) > overlap.get(best)) best = name;
    if (best !== null) scored.push({ passage: p, name: best });
  }
  const matrix = new Map();
  for (const { passage, name } of scored) if (passage.speaker != null) add(matrix, JSON.stringify([passage.speaker, name]), passage.end - passage.start);
  const pairs = [...matrix].map(([key, time]) => [...JSON.parse(key), time]);
  pairs.sort((a, b) => b[2] - a[2] || byName(a[0], b[0]) || byName(a[1], b[1]));
  const mapping = new Map();
  const names = new Set();
  for (const [id, name] of pairs) {
    if (mapping.has(id) || names.has(name)) continue;
    mapping.set(id, name);
    names.add(name);
  }
  return { scored, mapping };
}
export function accuracy(passages, reference) {
  const { scored, mapping } = assign(passages, reference);
  let total = 0;
  let right = 0;
  for (const { passage, name } of scored) {
    const time = passage.end - passage.start;
    total += time;
    if (passage.speaker != null && mapping.get(passage.speaker) === name) right += time;
  }
  return total === 0 ? 1 : right / total;
}
export function mapping(passages, reference) {
  return Object.fromEntries(assign(passages, reference).mapping);
}
