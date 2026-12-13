'use strict';
// "Speaker 1" to a name from the linked event's guests. Pure. Attendee names come from the inviter: the renderer shows text only, the agent gets them tagged.
const WINDOW_MS = 15 * 60 * 1000;
const RESPONSE_ORDER = { accepted: 0, tentative: 1, needsAction: 2 };
// Timed events overlapping the start, not declined: those with a video link and guests first, then the nearest.
function candidateEvents(events, startedAt) {
  if (!Number.isFinite(startedAt)) return [];
  const list = (Array.isArray(events) ? events : []).filter((e) => e && !e.allDay && Number.isFinite(e.start) && Number.isFinite(e.end) && e.start <= startedAt + WINDOW_MS && e.end >= startedAt - WINDOW_MS && e.response !== 'declined' && e.status !== 'cancelled');
  const call = (e) => (e.meeting && Array.isArray(e.attendees) && e.attendees.length ? 0 : 1);
  return list.sort((a, b) => call(a) - call(b) || Math.abs(a.start - startedAt) - Math.abs(b.start - startedAt));
}
// The guests who can be a voice on the call: not the user, not declined; accepted first, optional guests last.
function attendeeCandidates(event) {
  const people = Array.isArray(event && event.attendees) ? event.attendees : [];
  return people
    .filter((a) => a && !a.self && a.response !== 'declined' && (a.address || a.name))
    .map((a, i) => ({ name: String(a.name || a.address || ''), address: String(a.address || ''), response: a.response || 'needsAction', optional: Boolean(a.optional), i }))
    .sort((a, b) => Number(a.optional) - Number(b.optional) || (RESPONSE_ORDER[a.response] ?? 3) - (RESPONSE_ORDER[b.response] ?? 3) || a.i - b.i)
    .map(({ i, ...a }) => a);
}
function speakerOrder(id) {
  if (id === 'mic') return 1;
  const m = /^(?:call|mic)-([1-9]\d*)$/.exec(typeof id === 'string' ? id : '');
  return m ? Number(m[1]) : Infinity;
}
// The user first, then the other voices at the microphone, then the call's voices, each by number, then by id.
function compareSpeakers(a, b) {
  const group = (s) => (s.you ? 0 : s.track === 'mic' ? 1 : 2);
  return group(a) - group(b) || speakerOrder(a.id) - speakerOrder(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
const nameable = (s) => (s.you === undefined ? s.track !== 'mic' : !s.you);
const same = (x, y) => String(x || '').trim().toLowerCase() === String(y || '').trim().toLowerCase();
function namedAs(s, candidate) {
  if (!s.name) return false;
  return s.address && candidate.address ? same(s.address, candidate.address) : same(s.name, candidate.name);
}
// A guest another voice carries comes last with takenBy (one person can sound like two). A name fills in by itself only for a 1:1 with one guest.
function suggest(speakers, event) {
  const others = (Array.isArray(speakers) ? speakers : []).filter(nameable).sort(compareSpeakers);
  const candidates = event ? attendeeCandidates(event) : []; const suggestions = {};
  for (const s of others) {
    const list = candidates.map((c) => ({ ...c, takenBy: others.filter((o) => o.id !== s.id && namedAs(o, c)).map((o) => o.id) }));
    suggestions[s.id] = [...list.filter((c) => !c.takenBy.length), ...list.filter((c) => c.takenBy.length)];
  }
  const auto = others.length === 1 && others[0].track === 'call' && candidates.length === 1 ? { [others[0].id]: candidates[0] } : {};
  return { suggestions, auto };
}
module.exports = { candidateEvents, attendeeCandidates, suggest, speakerOrder, compareSpeakers, nameable, WINDOW_MS };
