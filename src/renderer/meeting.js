import { t, getLocale } from './i18n.js';
import { icons } from './icons.js';
import { api, esc, $, fileSize, hhmm, hue, initials, readerDate, groupLabel, toast, showMenu, closeMenu, menuOpen, menuCount, segmented, setSegmented, confirmDialog } from './ui.js';
import { formatButtons, mountRichEditor } from './rich-editor.js';
import { markdownToNotes, notesToMarkdown } from './notes-markdown.js';
import { foldFrames } from './meeting-frames.js';
import { editMenu } from './editmenu.js';
import { promptDialog } from './settings.js';
import { recheckVoice, stillText, checkForUpdates, voiceChanged } from './meeting-settings.js';
import { voiceDownload, voiceOpenHint, voiceSteps } from './voice-links.js';

// The meeting view: Rukoo Voice's meetings, a third mode next to Mail and Calendar (Ctrl+3). Voice records and
// transcribes; main keeps what Rukoo owns of each meeting (src/main/voice) and sends 'meeting' events. This module
// draws the meeting on screen with its controls, the transcript as it comes in with the screen's frames at their
// moments, who spoke, the linked calendar event and the user's notes. It also draws the list of meetings in the
// sidebar and the recording indicator in the title bar.
//
// Everything in a meeting was said, shown or written by other people, and attendee names come from whoever sent the
// invitation; text read on the screen and monitor names come from the screen: it reaches the DOM only through esc()
// or textContent.

const SAVED = 'rukoo.meeting';
const NOTES_WAIT = 700;
const STOP_CONFIRM_MS = 3000;
// Two passages of one voice this close together read as one stretch: the name shows once.
const SAME_STRETCH_MS = 30000;
const LIVE = new Set(['recording', 'paused']);
const VOICE_ERRORS = new Set(['offline', 'timeout', 'busy', 'not_found', 'not_recording', 'not_available', 'failed', 'bad_request', 'unknown_command']);
// What Voice records of the screen in a meeting (voice/PROTOCOL.md, meeting.started).
const SCREENS = ['off', 'frames', 'video'];
const SCREEN_MODES = { off: 'meeting.screen.modeOff', frames: 'meeting.screen.modeFrames', video: 'meeting.screen.modeVideo' };
// Frame images kept in memory for the meeting on screen; the least recently used goes first.
const FRAME_CACHE = 60;
// A frame's image starts loading when its row comes within one screen of the visible part of the transcript, so
// scrolling finds it there, also when Voice fetches it back from the bucket.
const FRAME_MARGIN = '100% 0px';
// While Voice fetches a frame image back from the bucket (pending), Rukoo asks again: after 250 ms, then up to a second
// apart, for about a minute.
const FRAME_RETRY_MS = 250;
const FRAME_RETRY_MAX_MS = 1000;
const FRAME_TRIES = 70;
// A visible frame whose image is in the bucket while Voice can't reach it is asked for again, 5 s later and then up to a
// minute apart, while the meeting stays open.
const BUCKET_RETRY_MS = 5000;
const BUCKET_RETRY_MAX_MS = 60000;
// While a kept meeting's media comes down, the header asks Voice how far it got this often.
const KEEP_POLL_MS = 1000;

const M = {
  open: false,
  // What main says about Rukoo Voice (voiceState in main.js). screenDefault: the screen a meeting records when
  // Rukoo doesn't choose, from Voice's Settings, or null when Voice didn't say. diarization: the speaker labelling
  // Voice's Settings chose, {provider, model, ready}, or null from a Voice that doesn't say. alwaysHidden: the connected
  // Mac Voice leaves Rukoo out of its recording whatever the setting says, because it is older than windows.hide.
  // inRecording: whether a Mac Voice confirmed its screen recording has Rukoo's windows in it, or null when it doesn't
  // say. meetingHidden: the screen recorder of this meeting came from an older Voice and leaves Rukoo out until it ends.
  // wantHidden: the Settings switch, so a state Voice hasn't confirmed yet shows as pending.
  voice: { status: 'absent', reason: 'none', voiceVersion: null, older: null, recording: null, dictating: false, hidden: false, canHide: false, alwaysHidden: false, inRecording: null, meetingHidden: false, wantHidden: true, recordsScreen: false, screenDefault: null, diarization: null },
  // Whether main said how Voice is yet: until then the sidebar doesn't say why Record is off.
  voiceKnown: false,
  // While Check again waits for main, and while Check for updates asks GitHub.
  checking: false,
  updating: false,
  // The empty state's button the keyboard was on when a redraw took it away (renderView).
  emptyFocus: null,
  // Summaries, newest first (meetingList).
  list: [],
  listLoaded: false,
  // The meeting on screen and everything about it (meetingGet), or null while it loads or when Rukoo lacks it.
  id: readSaved(),
  data: null,
  // The meeting the last meetingGet answered for: until then the view shows that it loads.
  fetched: null,
  loading: 0,
  // Changes to the meeting on screen arrived while another mode showed: its rows are behind M.data until redrawn.
  behind: false,
  // In a narrow window the transcript, the notes and the people share the view as tabs.
  tab: 'transcript',
  starting: false,
  confirmStop: null,
  renaming: null,
  renameBusy: false,
  deleting: new Set(),
  // Meetings whose meeting.retry Voice hasn't answered yet.
  retrying: new Set(),
  deleted: new Set(),
  // The passage whose text the user is correcting; changes to it wait until the editor closes.
  editing: null,
  // The Voice that answered screen.get with unknown_command: its meetings show no Screen button.
  noScreenSwitch: null,
  monitors: new Map(),
  // Frames the user opened: a large image and all of their text.
  frameOpen: new Set(),
  groupOpen: new Set(),
  showFrames: localStorage.getItem('rukoo.meeting.showFrames') !== '0'
};
let ctx = null;
let bound = false;

function readSaved() {
  try {
    const id = localStorage.getItem(SAVED);
    return typeof id === 'string' && /^m-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/.test(id) ? id : null;
  } catch (_) {
    return null;
  }
}
function saveId(id) {
  try {
    if (id) localStorage.setItem(SAVED, id);
    else localStorage.removeItem(SAVED);
  } catch (_) {
    // A full or blocked storage only means the view opens on the newest meeting next time.
  }
}

// ---------- formatting ----------

const pad = (n) => String(n).padStart(2, '0');
// Meeting time: "4:05", or "1:04:05" past the hour.
function clock(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
// A stretch of time in words: "12 sec", "1 min, 5 sec".
function length(ms) {
  const total = Math.max(1, Math.round((Number(ms) || 0) / 1000));
  const parts = { hours: Math.floor(total / 3600), minutes: Math.floor((total % 3600) / 60), seconds: total % 60 };
  if (parts.hours) delete parts.seconds;
  for (const k of Object.keys(parts)) if (!parts[k]) delete parts[k];
  try {
    return new Intl.DurationFormat(getLocale(), { style: 'short' }).format(parts);
  } catch (_) {
    return [parts.hours && `${parts.hours} h`, parts.minutes && `${parts.minutes} min`, parts.seconds && `${parts.seconds} s`].filter(Boolean).join(' ');
  }
}
const live = (s) => Boolean(s) && LIVE.has(s.state);
// How long the meeting has run: up to now while it records or pauses (the clock keeps running), else its length.
function elapsed(s, now = Date.now()) {
  if (!s || !Number.isFinite(s.startedAt)) return null;
  const end = live(s) ? now : s.endedAt;
  return Number.isFinite(end) ? Math.max(0, end - s.startedAt) : null;
}
const summaryOf = (id) => M.list.find((m) => m.id === id) || null;
// A linked event's time, short enough for the side column: "Mon 2 Nov, 09:30 – 09:45".
function eventWhen(e) {
  if (!Number.isFinite(e.start) || !Number.isFinite(e.end)) return '';
  const day = new Intl.DateTimeFormat(getLocale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(e.start));
  return `${day}, ${hhmm(e.start)} – ${hhmm(e.end)}`;
}
// The meeting's own title, else the linked event's, else when it started.
function titleOf(s, event = null) {
  if (s && s.title && s.title.trim()) return s.title.trim();
  if (event && !event.missing && event.title) return event.title;
  if (s && Number.isFinite(s.startedAt)) return t('meeting.untitled', { time: hhmm(s.startedAt) });
  return t('meeting.untitledNoTime');
}
// A screen mode in words, inside a sentence: "frames".
const screenMode = (mode) => t(SCREEN_MODES[mode] || SCREEN_MODES.off);
// What a meeting records of the screen, or null for nothing (also for a value this Rukoo doesn't know).
const screenOf = (s) => (s && SCREENS.includes(s.screen) && s.screen !== 'off' ? s.screen : null);

// What Voice said back when a command failed, in the user's words.
export function voiceError(err) {
  const code = err && err.voice;
  return VOICE_ERRORS.has(code) ? t(`meeting.errors.${code}`) : (err && err.message) || t('meeting.errors.failed');
}

// Why Rukoo can't record now, or null when it can.
function notReadyText(v = M.voice) {
  if (v.status === 'connected') return v.recording ? t('meeting.errors.busy') : null;
  if (v.status === 'connecting') return t('meeting.voice.connecting');
  if (v.status === 'incompatible') return v.older === 'rukoo' ? t('meeting.voice.updateRukoo') : t('meeting.voice.updateVoice');
  if (v.status === 'insecure') return t('meeting.voice.insecure');
  return t('meeting.voice.absent');
}

// Why Record is off, short enough for the line under it in the sidebar; null where that line says nothing: before
// main said how Voice is, while Rukoo connects, which passes by itself, and while a meeting records, which the list
// shows.
function recordWhy(v = M.voice) {
  if (!M.voiceKnown) return null;
  if (v.status === 'absent') return t('meeting.record.whyAbsent');
  if (v.status === 'incompatible') return t(v.older === 'rukoo' ? 'meeting.record.whyUpdateRukoo' : 'meeting.record.whyUpdateVoice');
  if (v.status === 'insecure') return t('meeting.record.whyInsecure');
  return null;
}

// Voice's reason for a failed meeting, as the notice quotes it: Voice sends an error text (voice/PROTOCOL.md,
// meeting.state), one line, ending in a full stop. A bare code from an older Voice, such as interrupted, says nothing
// to the reader and gives none.
const REASON_MAX = 240;
function failReason(reason) {
  if (typeof reason !== 'string') return '';
  let text = reason.replace(/\s+/g, ' ').trim();
  if (!text || /^[a-z_]+$/.test(text)) return '';
  if (Array.from(text).length > REASON_MAX) text = `${Array.from(text).slice(0, REASON_MAX - 1).join('').trimEnd()}…`;
  return /[.!?…]["'”’)]*$/.test(text) ? text : `${text}.`;
}

// ---------- the API app.js uses ----------

export function init(context) {
  ctx = context;
  // A press anywhere ends the empty state's wait to put the keyboard on Record (renderView).
  document.addEventListener('pointerdown', () => (M.emptyFocus = null), true);
  document.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('[data-mt-open]');
    if (!row) return;
    e.preventDefault();
    meetingMenu(row, row.dataset.mtOpen, { at: { x: e.clientX, y: e.clientY } });
  });
  document.addEventListener('keydown', (e) => {
    const row = e.target.closest('[data-mt-open]');
    if (row && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) {
      e.preventDefault();
      meetingMenu(row, row.dataset.mtOpen);
    }
  });
  Promise.all([api('voiceState').catch(() => null), api('meetingList').catch(() => null)]).then(([state, list]) => {
    if (state) {
      M.voice = state;
      M.voiceKnown = true;
    }
    if (Array.isArray(list)) M.list = list;
    M.listLoaded = true;
    afterVoice();
    redrawSide();
    if (M.open) pickAndOpen();
  });
}

export const isOpen = () => M.open;
export const voiceState = () => ({ ...M.voice });

export function show() {
  M.open = true;
  K.unsupported = null;
  bind();
  pickAndOpen();
  pullMeetings();
  // Back to the meeting the view still holds: that opens it again for its media too.
  if (M.data && M.data.meeting.id === M.id) {
    openedMedia(M.id);
    for (const [frameId, entry] of F.cache) if (entry.inBucket) retryFromBucket(F.meeting, frameId);
    for (const frameId of F.pending) loadFrame(frameId);
  }
}

// Meetings from the user's other computers come through Voice's bucket. Main asks at most once a minute.
function pullMeetings() {
  if (M.voice.status === 'connected') api('meetingPull').catch(() => {});
}

export function hide() {
  M.open = false;
  M.emptyFocus = null;
  clearTimeout(K.timer);
  K.timer = null;
  stopBucketRetries();
  stopClip();
  flushNotes();
  closeEditor(false);
}

// After a language change everything is drawn again.
export function relocalize() {
  const el = $('.meeting');
  // The notes field is built again: what was typed goes out first, and stays in the new field.
  const area = $('.meeting .mt-notes-input');
  const typed = area && (N.dirty || N.saving) ? notesToMarkdown(area) : null;
  flushNotes();
  if (el) {
    el.innerHTML = '';
    delete el.dataset.id;
  }
  renderIndicator();
  if (M.open) renderView();
  const next = $('.meeting .mt-notes-input');
  if (next && typed !== null) next.innerHTML = markdownToNotes(typed);
}

// The meeting the chat panel follows: the one on screen in meeting mode.
export function current() {
  if (!M.open || !M.id) return null;
  const s = (M.data && M.data.meeting) || summaryOf(M.id);
  if (!s || s.removed) return null;
  return { id: M.id, title: titleOf(s, M.data && M.data.event), eventId: s.eventId || null };
}

// Opens one meeting in the view (app.js has switched to meeting mode).
export function open(id) {
  if (!id) return;
  if (id === M.id && M.data) {
    renderView();
    return;
  }
  flushNotes();
  M.renaming = null;
  closeEditor(false);
  stopClip();
  P.open = null;
  M.id = id;
  M.data = null;
  M.fetched = null;
  M.tab = 'transcript';
  M.frameOpen.clear();
  M.groupOpen.clear();
  forgetFrames(id);
  saveId(id);
  renderView();
  redrawSide();
  const fetched = fetchMeeting(id);
  ctx.agentSync?.();
  return fetched;
}

// Starts a recording through Rukoo Voice: from the sidebar, the empty view or a calendar event's card. opts:
// {title, eventId, screen}; without screen Voice records with its own default. The new meeting opens once Voice
// has it.
export async function record(opts = {}) {
  const why = notReadyText();
  if (why) return toast(why, 5000);
  if (M.starting) return;
  M.starting = true;
  renderSideSoon();
  try {
    const screen = SCREENS.includes(opts.screen) ? { screen: opts.screen } : {};
    const res = await api('meetingStart', { title: opts.title || '', eventId: opts.eventId || null, ...screen });
    if (res && res.meetingId) {
      await reloadList();
      ctx.openMeeting(res.meetingId);
    }
  } catch (err) {
    toast(voiceError(err), 6000);
  } finally {
    M.starting = false;
    renderSideSoon();
  }
}

// What Voice records of the screen in the next meeting: Voice's own default, audio only, frames or video. onPick
// gets the screen to pass to record(), or undefined for Voice's default.
export function screenMenu(anchor, onPick, { align = 'right', at = null } = {}) {
  const def = SCREENS.includes(M.voice.screenDefault) ? M.voice.screenDefault : null;
  showMenu(
    anchor,
    [
      { heading: t('meeting.screen.choose') },
      { label: def ? t('meeting.screen.default', { mode: screenMode(def) }) : t('meeting.screen.defaultPlain'), checked: true, action: () => onPick(undefined) },
      { label: t('meeting.screen.off'), checked: false, action: () => onPick('off') },
      { label: t('meeting.screen.frames'), checked: false, action: () => onPick('frames') },
      { label: t('meeting.screen.video'), checked: false, action: () => onPick('video') }
    ],
    { align, at }
  );
}

// The arrow beside a Record button. opts: {title, eventId} for the recording, or onPick to start it yourself, as
// the calendar's card does after closing.
export function recordMenu(anchor, opts = {}) {
  const why = notReadyText();
  if (why) return toast(why, 5000);
  if (M.starting) return;
  const pick = typeof opts.onPick === 'function' ? opts.onPick : (screen) => record({ title: opts.title, eventId: opts.eventId, screen });
  // In the sidebar the menu hangs under the whole button, not only its arrow.
  const split = anchor.closest('.mt-record-split.is-side');
  const r = split && split.getBoundingClientRect();
  screenMenu(anchor, pick, r ? { at: { x: r.left, y: r.bottom + 4 } } : {});
}

// The meeting view takes its keys itself; app.js passes on what reaches the document.
export function onKey() {
  return false;
}

// Main's 'meeting' events (main.js voice block): the Voice state, a change to one meeting, a removed meeting, or
// "fetch the list again".
export function onEvent(p) {
  if (!p || typeof p !== 'object') return;
  if (p.kind === 'state' && p.state) return setVoice(p.state);
  if (p.kind === 'list') return reloadList().then(() => redrawSide());
  // Voice deleted a meeting. Main keeps it only for the notes the user wrote, marked removed.
  if (p.kind === 'removed') {
    if (p.purge) {
      M.deleted.add(p.id);
      N.queued.delete(p.id);
      N.blocked.delete(p.id);
      if (N.id === p.id) {
        clearTimeout(N.timer);
        N.dirty = false;
      }
    }
    M.list = M.list.filter((m) => m.id !== p.id);
    if (p.id === M.id) {
      M.data = null;
      M.fetched = null;
    }
    return reloadList().then(() => {
      if (p.id === M.id && M.open) fetchMeeting(M.id);
      redrawSide();
    });
  }
  if (p.kind === 'meeting') applyDelta(p);
}

// ---------- data ----------

async function reloadList() {
  try {
    const list = await api('meetingList');
    if (Array.isArray(list)) M.list = list;
    M.listLoaded = true;
  } catch (_) {
    // The list on screen stays.
  }
  renderIndicator();
}

function upsertSummary(s) {
  if (!s || !s.id) return false;
  const i = M.list.findIndex((m) => m.id === s.id);
  const before = i >= 0 ? M.list[i] : null;
  if (i >= 0) M.list[i] = s;
  else {
    M.list.push(s);
    M.list.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0) || (a.id < b.id ? 1 : -1));
  }
  // The sidebar shows the title, the state and the start.
  return !before || before.title !== s.title || before.state !== s.state || before.startedAt !== s.startedAt || before.removed !== s.removed || before.eventId !== s.eventId;
}

// The meeting to show when the view opens: the one recording, else the one from before, else the newest.
function pickAndOpen() {
  if (!M.listLoaded) return renderView();
  // The recording comes first, also when its first events are still on their way: they fetch it once they arrive.
  const rec = M.voice.recording;
  const known = (id) => id && summaryOf(id);
  const id = rec || (known(M.id) ? M.id : null) || (M.list.find((m) => !m.removed) || M.list[0] || {}).id || null;
  if (id && id !== M.id) return open(id);
  if (id && !M.data) {
    renderView();
    return fetchMeeting(id);
  }
  if (!id) {
    M.id = null;
    M.data = null;
  }
  renderView();
}

let pickTimer = null;
function pickSoon() {
  clearTimeout(pickTimer);
  pickTimer = setTimeout(() => M.open && !M.id && pickAndOpen(), 120);
}

async function fetchMeeting(id) {
  const mine = ++M.loading;
  let data = null;
  try {
    data = await api('meetingGet', id);
  } catch (_) {
    data = null;
  }
  if (mine !== M.loading || id !== M.id) return;
  // Gone from Voice and from Rukoo, notes and all: the view moves on to the next meeting.
  if (!data && M.open && !summaryOf(id) && id !== M.voice.recording) {
    M.id = null;
    M.data = null;
    saveId(null);
    return pickAndOpen();
  }
  // A main from before frames sends none.
  if (data && !Array.isArray(data.frames)) data.frames = [];
  M.data = data;
  M.fetched = id;
  if (data && data.meeting) upsertSummary(data.meeting);
  if (!M.open && data) M.behind = true;
  renderView({ fetched: true });
  ctx.agentSync?.();
  if (data && data.meeting) openedMedia(id);
}

function setVoice(state) {
  const before = M.voice;
  const known = M.voiceKnown;
  M.voice = { ...M.voice, ...state };
  M.voiceKnown = true;
  const started = M.voice.recording && M.voice.recording !== before.recording;
  // Voice records everything this computer plays: a clip stops the moment a meeting records.
  if (started && (P.playing || P.loading)) stopClip();
  if (started && !summaryOf(M.voice.recording)) reloadList().then(() => redrawSide());
  // A recording that starts while the view is open shows at once, unless the user is writing in this one.
  if (started && M.open && M.voice.recording !== M.id && !busyHere()) open(M.voice.recording);
  afterVoice();
  if (M.open && before.status !== M.voice.status) pullMeetings();
  // The sidebar's line under Record and its link follow the status and which side is older.
  if (!known || before.status !== M.voice.status || before.recording !== M.voice.recording || before.older !== M.voice.older) redrawSide();
  if (M.open) {
    if (M.data) {
      renderHead();
      renderNotice();
      renderLive();
      // Frame images come from Voice: rows that waited for it load now, and the others say why they can't.
      if (before.status !== M.voice.status) redrawFrames();
      if (before.status !== M.voice.status) openedMedia(M.id);
      // Clips and the split come from Voice too, and no clip plays while a meeting records. The call's row names the
      // model Voice's Settings chose, so a change there shows here at once.
      if (before.status !== M.voice.status || before.recording !== M.voice.recording || diarizerKey(before) !== diarizerKey(M.voice)) renderPeople();
    } else renderView();
  }
}

function busyHere() {
  const el = document.activeElement;
  return Boolean(M.renaming || M.editing) || Boolean(el && el.closest && el.closest('.mt-notes-input'));
}

// A change to one meeting, batched by main. from is the meeting's rev before it: a view that holds another rev
// missed one, and fetches the meeting again.
function applyDelta(p) {
  const listChanged = upsertSummary(p.meeting);
  if (listChanged) redrawSide();
  renderIndicator();
  if (M.open && p.id === M.id && !M.data) return fetchMeeting(M.id);
  if (p.id !== M.id || !M.data) {
    // The view had nothing to show, and now there is a meeting: once the rest of this batch is in, the newest.
    if (M.open && !M.id) pickSoon();
    return;
  }
  const d = M.data;
  const eventChanged = (p.meeting && p.meeting.eventId) !== d.meeting.eventId;
  if (p.refetch || d.rev !== p.from || eventChanged) return fetchMeeting(M.id);
  // A meeting that stops recording can play its clips and split its microphone.
  const stateChanged = Boolean(p.meeting) && p.meeting.state !== d.meeting.state;
  d.meeting = p.meeting;
  d.rev = p.rev;
  const changed = [];
  if (Array.isArray(p.passages)) {
    for (const x of p.passages) {
      const i = d.passages.findIndex((y) => y.id === x.id);
      if (i >= 0) d.passages[i] = x;
      else d.passages.push(x);
      changed.push(`p:${x.id}`);
    }
    d.passages.sort((a, b) => a.start - b.start || (a.track < b.track ? -1 : 1));
  }
  const removed = Array.isArray(p.removedPassages) ? p.removedPassages : [];
  if (removed.length) d.passages = d.passages.filter((x) => !removed.includes(x.id));
  if (Array.isArray(p.pieces)) d.pieces = p.pieces;
  if (Array.isArray(p.marks)) {
    for (const k of p.marks) {
      const i = d.marks.findIndex((y) => y.id === k.id);
      if (i >= 0) d.marks[i] = k;
      else d.marks.push(k);
      changed.push(`k:${k.id}`);
    }
  }
  if (Array.isArray(p.frames)) {
    d.frames = (d.frames || []).slice();
    for (const f of p.frames) {
      const i = d.frames.findIndex((y) => y.id === f.id);
      if (i >= 0) d.frames[i] = f;
      else d.frames.push(f);
      changed.push(`f:${f.id}`);
    }
    d.frames.sort((a, b) => a.at - b.at);
  }
  if (Array.isArray(p.speakers)) d.speakers = p.speakers;
  if (p.mic) d.mic = p.mic;
  if (p.call) d.call = p.call;
  if (p.notes) notesArrived(p.notes, p.notesOther);
  if (!M.open) {
    M.behind = true;
    return;
  }
  renderHead();
  renderNotice();
  if (Array.isArray(p.speakers)) {
    renderPeople();
    renderTranscript(true);
  } else {
    updateRows(changed);
    // A split's progress shows under the user's row, a labelling's under the call's voices; new passages can give a
    // voice its first clip, or the open player another one.
    if (p.mic || p.call || P.open || stateChanged || ((Array.isArray(p.pieces) || changed.some((k) => k.startsWith('p:'))) && hearableSig() !== P.sig)) renderPeople();
  }
  renderLive();
  if (listChanged) ctx.agentSync?.();
}

// ---------- the view ----------

function bind() {
  if (bound) return;
  const el = $('.meeting');
  if (!el) return;
  bound = true;
  el.addEventListener('click', onClick);
  el.addEventListener('dblclick', (e) => {
    const text = e.target.closest('.mt-passage .mt-text');
    if (text) editPassage(text.closest('.mt-row'));
  });
  el.addEventListener('contextmenu', onContextMenu);
  el.addEventListener('keydown', onViewKey);
  el.addEventListener('input', (e) => {
    if (e.target.matches('.mt-edit')) grow(e.target);
  });
  el.addEventListener('focusout', (e) => {
    if (e.target.matches && e.target.matches('.mt-notes-input')) saveNotes();
  });
}

// fetched: the meeting on screen came again from main (a delta it missed): its transcript and notes follow too.
function renderView({ fetched = false } = {}) {
  const el = $('.meeting');
  if (!el || !M.open) return;
  bind();
  const d = M.data;
  if (!d || !d.meeting) {
    delete el.dataset.id;
    // A recording whose first events haven't arrived yet loads until they do.
    const waiting = M.id && (M.fetched !== M.id || M.id === M.voice.recording);
    // Voice's state events draw it again: the keyboard stays on the button it was on, such as Check again. When that
    // button goes, as Voice connects, the keyboard waits (emptyFocus) and lands on Record once it is there. A click
    // elsewhere meanwhile ends the wait.
    const active = document.activeElement;
    const idle = !active || active === document.body;
    const focused = el.contains(active) ? active.dataset.mt || null : idle ? M.emptyFocus : null;
    el.innerHTML = !M.listLoaded || waiting ? loadingHtml() : emptyHtml();
    const target = focused && (el.querySelector(`[data-mt="${CSS.escape(focused)}"]`) || (focused.startsWith('voice-') ? el.querySelector('[data-mt="record"]') : null));
    target?.focus();
    M.emptyFocus = target ? null : focused;
    return;
  }
  M.emptyFocus = null;
  if (el.dataset.id !== d.meeting.id) {
    el.dataset.id = d.meeting.id;
    notesEditor?.dispose();
    notesMenu?.();
    el.innerHTML = shellHtml();
    const area = el.querySelector('.mt-notes-input');
    notesEditor = mountRichEditor(el.querySelector('.mt-notes-card'), area, { onChange: notesTyped, cssFormatting: false });
    notesMenu = editMenu(area);
    fillNotes(d);
    renderTranscript(true, { bottom: true });
    M.behind = false;
  } else if (fetched || M.behind) {
    renderTranscript(true);
    if (d.notes) notesArrived(d.notes, d.notesOther ?? null);
    M.behind = false;
  }
  el.dataset.tab = M.tab;
  renderHead();
  renderNotice();
  renderPeople();
  renderEvent();
  renderLive();
}

function loadingHtml() {
  return `<div class="mt-empty" aria-busy="true"><span class="spinner"></span></div>`;
}

// Nothing to show: the way to record a meeting, or why Rukoo can't and what to do about it (voiceSteps).
function emptyHtml() {
  const v = M.voice;
  let icon = icons.mic;
  let title = t('meeting.empty.absent');
  let body = `${t('meeting.empty.body')} ${t(voiceOpenHint(window.mail.platform))}`;
  let after = stepsHtml();
  if (v.status === 'connected') {
    title = t('meeting.empty.title');
    body = t('meeting.empty.body');
    after = `<div class="mt-record-split"><button class="btn primary" data-mt="record">${icons.record}<span>${esc(t('meeting.actions.record'))}</span></button>${recordMoreHtml('btn primary', 'data-mt="record-menu"')}</div><div class="mt-empty-hint">${esc(t('meeting.empty.calendarHint'))}</div>`;
  } else if (v.status === 'connecting') {
    title = t('meeting.voice.connecting');
    body = t('meeting.empty.body');
    after = '';
  } else if (v.status === 'incompatible') {
    icon = icons.sync;
    title = t(v.older === 'rukoo' ? 'meeting.empty.updateRukoo' : 'meeting.empty.updateVoice');
    body = notReadyText(v);
  } else if (v.status !== 'absent') {
    title = t('meeting.empty.cantConnect');
    body = notReadyText(v);
  }
  return `<div class="mt-empty">${icon}<div class="t">${esc(title)}</div><div class="mt-empty-body">${esc(body)}</div>${after}</div>`;
}

// The buttons of a state that needs the user (voiceSteps in voice-links.js): get or update Voice for this
// system, check again, or check for a newer Rukoo. A step that runs shows that it does, and keeps the keyboard: it
// says it is busy instead of turning disabled, and a second click waits for the first.
function stepsHtml() {
  const steps = voiceSteps(M.voice, window.mail.platform);
  if (!steps.length) return '';
  const button = (s) => {
    const busy = (s.action === 'check' && M.checking) || (s.action === 'updates' && M.updating);
    const cls = s.primary ? 'btn primary' : s.action === 'check' ? 'btn ghost' : 'btn secondary';
    const icon = busy ? '<span class="spinner" aria-hidden="true"></span>' : icons[s.icon];
    const label = busy && s.action === 'check' ? t('meeting.voice.checking') : t(s.key);
    return `<button class="${cls}" data-mt="voice-${s.action}" ${busy ? 'aria-busy="true" aria-disabled="true"' : ''}>${icon}<span>${esc(label)}</span></button>`;
  };
  return `<div class="mt-steps">${steps.map(button).join('')}</div>`;
}

// Draws the empty state again while it is on screen, after a step started or finished.
function redrawEmpty() {
  const el = $('.meeting');
  if (M.open && el && !M.data && el.querySelector('.mt-empty')) renderView();
}

// Get Rukoo Voice, or Update Rukoo Voice: the download for this system, in the browser.
function getVoice() {
  const href = voiceDownload(window.mail.platform);
  if (href) api('openExternal', href).catch(() => {});
}

// Check again: waits for main to look for Voice once more (recheckVoice), and says so when nothing changed.
async function checkAgain() {
  if (M.checking) return;
  M.checking = true;
  redrawEmpty();
  const from = { ...M.voice };
  try {
    const state = await recheckVoice(from);
    if (state) setVoice(state);
  } finally {
    M.checking = false;
  }
  redrawEmpty();
  // Seconds after the click: it waits behind a toast with an action, such as Undo after Send.
  if (!voiceChanged(M.voice, from)) toast(stillText(M.voice), { ms: 6000, wait: true });
}

// Check for updates, for a Voice that needs a newer Rukoo. Its button in the view and its link in the sidebar show that
// it runs.
async function updatesCheck() {
  if (M.updating) return;
  M.updating = true;
  // An update the check finds draws the sidebar again (app.js), which takes the link the keyboard was on.
  const fromSide = Boolean(document.activeElement && document.activeElement.closest && document.activeElement.closest('.sidebar [data-mt-side="voice-updates"]'));
  redrawEmpty();
  sideUpdatesBusy();
  try {
    await checkForUpdates();
  } finally {
    M.updating = false;
    redrawEmpty();
    sideUpdatesBusy();
    const active = document.activeElement;
    if (fromSide && (!active || active === document.body)) document.querySelector('.sidebar [data-mt-side="voice-updates"]')?.focus();
  }
}

// The sidebar's Check for updates link, changed in place so the keyboard stays on it.
function sideUpdatesBusy() {
  const link = document.querySelector('.sidebar [data-mt-side="voice-updates"]');
  if (!link) return;
  for (const name of ['aria-busy', 'aria-disabled']) {
    if (M.updating) link.setAttribute(name, 'true');
    else link.removeAttribute(name);
  }
  const icon = link.firstElementChild;
  if (icon) icon.outerHTML = M.updating ? '<span class="spinner" aria-hidden="true"></span>' : icons.sync;
}

// Frames in the transcript, on or off: a labelled switch, with the image icon, so it doesn't read as the header's
// Screen recording menu. Remembered on this device.
function framesSwitchHtml() {
  return `<button class="tbtn mt-frames-switch" data-mt="show-frames" role="switch" aria-checked="${M.showFrames}">${icons.image}<span>${esc(t('meeting.frame.visibility'))}</span><span class="switch${M.showFrames ? ' on' : ''}" aria-hidden="true"></span></button>`;
}

// The arrow half of a Record button, which opens the screen choice (screenMenu).
function recordMoreHtml(cls, data, extra = '') {
  const label = esc(t('meeting.screen.menu'));
  return `<button class="${cls} mt-record-more" ${data} aria-haspopup="menu" aria-label="${label}" title="${label}" ${extra}>${icons.chevronDown}</button>`;
}

function shellHtml() {
  const tabs = segmented({
    name: 'mt-tab',
    label: t('meeting.tabs.label'),
    value: M.tab,
    options: [
      { value: 'transcript', label: t('meeting.tabs.transcript') },
      { value: 'notes', label: t('meeting.tabs.notes') },
      { value: 'people', label: t('meeting.tabs.details') }
    ]
  });
  return `<header class="mt-head"></header>
    <div class="mt-notice" hidden></div>
    <div class="mt-tabs">${tabs}</div>
    <div class="mt-body">
      <section class="mt-transcript-pane" aria-label="${esc(t('meeting.tabs.transcript'))}">
        <div class="mt-transcript-head"><span>${esc(t('meeting.tabs.transcript'))}</span>${framesSwitchHtml()}</div>
        <div class="mt-scroll" tabindex="-1">
          <ol class="mt-transcript" tabindex="0" aria-label="${esc(t('meeting.transcript.label'))}"></ol>
          <div class="mt-live" aria-live="polite"></div>
        </div>
        <button class="mt-jump" data-mt="jump" hidden>${icons.down}<span>${esc(t('meeting.transcript.latest'))}</span></button>
      </section>
      <aside class="mt-side">
        <section class="mt-card mt-event-card" data-pane="people">
          <h2 class="mt-card-title">${esc(t('meeting.event.title'))}</h2>
          <div class="mt-event-box"></div>
        </section>
        <section class="mt-card mt-people-card" data-pane="people">
          <div class="mt-card-head mt-people-top"><h2 class="mt-card-title">${esc(t('meeting.speakers.title'))}</h2><span class="mt-people-head"></span></div>
          <div class="mt-people"></div>
        </section>
        <section class="mt-card mt-notes-card" data-pane="notes">
          <div class="mt-card-head"><h2 class="mt-card-title" id="mt-notes-title">${esc(t('meeting.notes.title'))}</h2><span class="mt-notes-status" aria-live="polite"></span></div>
          <div class="mt-notes-other" role="status" hidden></div>
          <div class="mt-notes-toolbar" role="toolbar" aria-label="${esc(t('composer.format.label'))}">${formatButtons()}<span class="sep"></span><button class="icon-btn sm" data-cmd="formatBlock" data-value="h2" title="${esc(t('meeting.notes.heading'))}" aria-label="${esc(t('meeting.notes.heading'))}">H2</button></div>
          <div class="mt-notes-input editor sel" contenteditable="true" role="textbox" aria-multiline="true" spellcheck="true" aria-labelledby="mt-notes-title" data-placeholder="${esc(t('meeting.notes.placeholder'))}"></div>
        </section>
      </aside>
    </div>`;
}

// ---------- header ----------

function stateHtml(s) {
  if (s.removed) return `<span class="mt-state">${esc(t('meeting.state.removed'))}</span>`;
  const cls = { recording: 'is-rec', paused: 'is-paused', processing: 'is-busy', failed: 'is-failed' }[s.state];
  if (!cls) return '';
  const title = s.state === 'failed' && s.reason ? ` title="${esc(s.reason)}"` : '';
  return `<span class="mt-state ${cls}"${title}><i aria-hidden="true"></i>${esc(t(`meeting.state.${s.state}`))}</span>`;
}

// What hiding Rukoo covers here: on a Mac, Rukoo Voice and older screen recorders, but not other apps' screen shares
// on macOS 15 and later.
function hiddenHelp() {
  return t(window.mail.platform === 'darwin' ? 'meeting.head.hiddenHelpMac' : 'meeting.head.hiddenHelp');
}

// The chip that says whether this meeting's screen recording has Rukoo in it. A Mac Voice that reports it confirms it:
// visible or hidden once its screen process applied that, and Hiding… or Showing… while the switch asks for the other.
// Elsewhere Rukoo shows in the frames when it isn't hidden from capture, where it could be, and an older Mac Voice
// leaves Rukoo out even with hiding off.
function screenChip(s, screen) {
  const v = M.voice;
  if (!live(s)) return '';
  const chip = (cls, icon, key, help) => `<span class="${cls}" title="${esc(help)}">${icon}<span>${esc(t(key))}</span></span>`;
  const hidden = (help) => chip('mt-hidden', icons.eyeOff, 'meeting.head.hidden', help);
  const visible = () => chip('mt-visible', icons.eye, 'meeting.head.visible', t('meeting.head.visibleHelp'));
  if (screen && typeof v.inRecording === 'boolean') {
    if (v.inRecording) return v.wantHidden ? chip('mt-hidden mt-pending', icons.eyeOff, 'meeting.head.hiding', t('meeting.head.hidingHelp')) : visible();
    if (v.alwaysHidden) return hidden(t('meeting.head.hiddenByVoiceHelp'));
    if (v.meetingHidden) return hidden(t('meeting.head.hiddenThisMeetingHelp'));
    return v.wantHidden ? hidden(hiddenHelp()) : chip('mt-hidden mt-pending', icons.eye, 'meeting.head.showing', t('meeting.head.hiddenPendingHelp'));
  }
  // On macOS, ScreenCaptureKit ignores Electron's content protection; while disconnected from Voice, leave the state
  // unconfirmed rather than claiming Hidden or Visible from v.hidden (another client may also enable screen capture
  // while disconnected, which v.recordsScreen already accounts for).
  if ((screen || (v.recording === s.id && v.recordsScreen)) && window.mail.platform === 'darwin' && v.status !== 'connected') return '';
  if (screen && v.canHide && !v.hidden && !v.alwaysHidden) return visible();
  if (v.hidden) return hidden(hiddenHelp());
  return screen && v.alwaysHidden ? hidden(t('meeting.head.hiddenByVoiceHelp')) : '';
}

function renderHead() {
  const head = $('.meeting .mt-head');
  const d = M.data;
  if (!head || !d) return;
  const s = d.meeting;
  if (M.renaming === s.id && head.querySelector('.mt-title-input')) return;
  const connected = M.voice.status === 'connected';
  const disabled = connected ? '' : `disabled title="${esc(notReadyText() || '')}"`;
  const ms = elapsed(s);
  const when = Number.isFinite(s.startedAt) ? readerDate(s.startedAt) : '';
  const screen = screenOf(s);
  const chip = screenChip(s, screen);
  const meta = [
    stateHtml(s),
    ms !== null ? `<span class="mt-elapsed" title="${esc(t('meeting.head.length'))}">${esc(live(s) ? clock(ms) : length(ms))}</span>` : '',
    when ? `<span class="mt-when">${esc(when)}</span>` : '',
    screen ? `<span class="mt-screen">${icons.monitor}<span>${esc(t('meeting.head.screen', { mode: screenMode(screen) }))}</span></span>` : '',
    keepHtml(s),
    chip
  ]
    .filter(Boolean)
    .join('');
  const confirming = M.confirmStop === s.id;
  // A Voice that can't switch monitors (Voice 0.1) answered unknown_command once; its meetings get no button.
  const canSwitch = M.voice.protocol >= 2 && M.noScreenSwitch !== voiceKey();
  const screenLabel = esc(t('meeting.actions.screen'));
  const retrying = M.retrying.has(s.id);
  const retry = canRetry(s)
    ? `<button class="tbtn" data-mt="retry" ${connected ? (retrying ? 'disabled' : '') : disabled}>${icons.sync}<span>${esc(t('meeting.actions.retry'))}</span></button>`
    : '';
  const actions = live(s)
    ? `${canSwitch ? `<button class="tbtn mt-screen-btn" data-mt="screen" aria-haspopup="menu" title="${screenLabel}" ${disabled}>${icons.monitor}<span>${screenLabel}</span>${icons.chevronDown}</button>` : ''}
       <button class="tbtn" data-mt="mark" ${disabled}>${icons.flag}<span>${esc(t('meeting.actions.mark'))}</span></button>
       <button class="tbtn" data-mt="${s.state === 'paused' ? 'resume' : 'pause'}" ${disabled}>${s.state === 'paused' ? icons.play : icons.pause}<span>${esc(t(s.state === 'paused' ? 'meeting.actions.resume' : 'meeting.actions.pause'))}</span></button>
       <button class="tbtn primary ${confirming ? 'is-confirm' : ''}" data-mt="stop" ${disabled}>${icons.stop}<span>${esc(t(confirming ? 'meeting.actions.stopConfirm' : 'meeting.actions.stop'))}</span></button>`
    : retry;
  const focused = head.contains(document.activeElement) ? document.activeElement.dataset.mt : null;
  const title = titleOf(s, d.event);
  const titleHtml = M.renaming === s.id
    ? `<input class="mt-title-input" aria-label="${esc(t('meeting.actions.rename'))}" value="${esc(title)}" />`
    : `<h1 class="mt-title sel" title="${esc(title)}">${esc(title)}</h1>${!s.removed ? `<button class="icon-btn xs" data-mt="rename" title="${esc(t('meeting.actions.rename'))}" aria-label="${esc(t('meeting.actions.rename'))}">${icons.edit}</button>` : ''}`;
  head.innerHTML = `<div class="mt-titles"><div class="mt-title-row">${titleHtml}</div><div class="mt-meta">${meta}</div></div><div class="mt-actions">${actions}<button class="icon-btn sm" data-mt="more" aria-haspopup="menu" aria-label="${esc(t('meeting.actions.more'))}" title="${esc(t('meeting.actions.more'))}">${icons.more}</button></div>`;
  // A redraw keeps the keyboard where it was; Pause becomes Resume in the same place.
  if (focused) (head.querySelector(`[data-mt="${focused}"]`) || head.querySelector(`[data-mt="${focused === 'pause' ? 'resume' : focused === 'resume' ? 'pause' : ''}"]`))?.focus();
}

// A meeting whose transcript Voice couldn't finish: Voice can transcribe it again from the audio it kept.
function canRetry(s) {
  return Boolean(s) && s.state === 'failed' && !s.removed && s.id !== M.voice.recording;
}

function canDelete(s) {
  return s && !['recording', 'paused', 'processing'].includes(s.state) && s.id !== M.voice.recording;
}

function meetingMenu(anchor, id, opts = {}) {
  const s = summaryOf(id);
  if (!s) return;
  const kept = Boolean(s.media && s.media.keep);
  showMenu(anchor, [
    !s.removed ? { label: t('meeting.actions.rename'), icon: 'edit', action: async () => { await open(id); beginRename(id); } } : null,
    canRetry(s) ? { label: t('meeting.actions.retry'), icon: 'sync', disabled: M.retrying.has(id) || M.voice.status !== 'connected', action: () => retryMeeting(id) } : null,
    canKeep(s) ? { label: t('meeting.actions.keep'), sub: t('meeting.actions.keepSub'), checked: kept, action: () => keepMeeting(id, !kept) } : null,
    canDelete(s) ? { label: t('meeting.actions.delete'), icon: 'trash', danger: true, disabled: M.deleting.has(id), action: () => deleteMeeting(id) } : null
  ], opts);
}

function beginRename(id) {
  if (!M.data || M.data.meeting.id !== id || M.data.meeting.removed) return;
  M.renaming = id;
  renderHead();
  const input = $('.meeting .mt-title-input');
  input?.focus();
  input?.select();
}

async function finishRename(save) {
  const id = M.renaming;
  const input = $('.meeting .mt-title-input');
  if (!id || !input || M.renameBusy) return;
  if (!save) {
    M.renaming = null;
    renderHead();
    $('.meeting [data-mt="rename"]')?.focus();
    return;
  }
  const title = input.value.trim();
  if (!title || Array.from(title).length > 200) {
    input.setAttribute('aria-invalid', 'true');
    return toast(t('meeting.rename.invalid'), { ms: 5000 });
  }
  M.renameBusy = true;
  input.disabled = true;
  try {
    const summary = await api('meetingRename', id, title);
    if (M.data?.meeting.id === id) M.data.meeting = summary;
    upsertSummary(summary);
    M.renaming = null;
    renderHead();
    redrawSide();
    ctx.agentSync?.();
    $('.meeting [data-mt="rename"]')?.focus();
  } catch (err) {
    input.disabled = false;
    input.focus();
    toast(voiceError(err), { ms: 5000 });
  } finally {
    M.renameBusy = false;
  }
}

// Asks Voice to transcribe a failed meeting again. Its processing state comes back as an event and redraws the view.
async function retryMeeting(id) {
  if (!canRetry(summaryOf(id)) || M.retrying.has(id)) return;
  M.retrying.add(id);
  if (M.data?.meeting.id === id) renderHead();
  try {
    await api('meetingRetry', id);
  } catch (err) {
    toast(retryError(err), { ms: 6000 });
  } finally {
    M.retrying.delete(id);
    if (M.data?.meeting.id === id) renderHead();
  }
}

function retryError(err) {
  if (err.voice === 'unknown_command') return t('meeting.retry.updateVoice');
  if (err.voice === 'busy') return t('meeting.retry.busy');
  if (err.voice === 'not_available' && err.voiceReason === 'audio') return t('meeting.retry.noAudio');
  if (err.voice === 'not_available' && err.voiceReason === 'settings') return t('meeting.retry.settings');
  return voiceError(err);
}

async function deleteMeeting(id) {
  const s = summaryOf(id);
  if (!canDelete(s) || M.deleting.has(id)) return;
  const yes = await confirmDialog(t('meeting.delete.title', { title: titleOf(s) }), t('meeting.delete.body'), t('meeting.actions.delete'), true);
  if (!yes || !canDelete(summaryOf(id))) return;
  M.deleting.add(id);
  try {
    await api('meetingDelete', id);
    N.queued.delete(id);
    N.blocked.delete(id);
    M.renaming = null;
    toast(t('meeting.delete.done'), { ms: 4000 });
  } catch (err) {
    toast(err.voice === 'unknown_command' ? t('meeting.delete.updateVoice') : voiceError(err), { ms: 6000 });
  } finally {
    M.deleting.delete(id);
  }
}

// ---------- keeping a meeting on this computer ----------

// timer: the next question while a kept meeting's media comes down. unsupported: the Voice (voiceKey) that can't keep
// media, an older one or one without bucket sync; its meetings don't offer it.
const K = { timer: null, unsupported: null };

// Sizes up to a gigabyte as the attachments show them; above, in GB.
function mediaSize(bytes) {
  if (bytes < 1024 ** 3) return fileSize(bytes);
  return `${new Intl.NumberFormat(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(bytes / 1024 ** 3)} GB`;
}

// Keep on this computer: for a finished meeting, while Voice can say how its media stands.
function canKeep(s) {
  return !s.removed && ['done', 'failed'].includes(s.state) && M.voice.status === 'connected' && K.unsupported !== voiceKey();
}

// Asks Voice how the meeting's media stands, or keeps it (keep true) or lets the cache limit apply again (false).
// Main keeps the answer in the meeting's summary. While a kept meeting's media comes down, it asks again every second.
async function refreshMedia(id, keep) {
  clearTimeout(K.timer);
  K.timer = null;
  if (!id || M.voice.status !== 'connected' || K.unsupported === voiceKey()) return;
  let r;
  try {
    r = await api('meetingKeep', id, keep);
  } catch (err) {
    if (keep !== undefined) toast(voiceError(err), { ms: 5000 });
    return;
  }
  if (r === null) {
    K.unsupported = voiceKey();
    if (keep !== undefined) toast(t('meeting.keep.unavailable'), { ms: 6000 });
    return;
  }
  const s = summaryOf(id);
  if (s) s.media = r;
  if (M.data && M.data.meeting.id === id) {
    M.data.meeting.media = r;
    renderHead();
    renderNotice();
  }
  if (M.open && M.id === id && r.keep && r.have < r.total) K.timer = setTimeout(() => refreshMedia(id), KEEP_POLL_MS);
}

function keepMeeting(id, keep) {
  return refreshMedia(id, keep);
}

// A finished meeting whose media is partly in the bucket asks Voice to fetch its frame images ahead (media.prefetch)
// each time it opens or Voice comes back. Voice finds what is missing itself, so a later open goes on with work a
// disconnect or the bucket cut short.
async function openedMedia(id) {
  await refreshMedia(id);
  const d = M.data;
  if (!M.open || !d || d.meeting.id !== id || M.voice.status !== 'connected') return;
  if (!['done', 'failed'].includes(d.meeting.state) || !inBucket(d.meeting) || !(d.frames || []).length) return;
  api('meetingPrefetch', id).catch(() => {});
}

// In the header while a kept meeting's media comes down: how much is here, or that it waits for the bucket.
function keepHtml(s) {
  const m = s.media;
  if (!m || !m.keep || m.have >= m.total || s.removed) return '';
  const waiting = m.stalled || M.voice.status !== 'connected';
  const pct = m.total > 0 ? Math.floor((m.have / m.total) * 100) : 0;
  const text = waiting ? t('meeting.keep.waiting') : t('meeting.keep.progress', { have: mediaSize(m.have), total: mediaSize(m.total) });
  const bar = `<span class="mt-keep-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="${esc(t('meeting.keep.label'))}"><i style="width:${pct}%"></i></span>`;
  return `<span class="mt-keep${waiting ? ' is-waiting' : ''}">${waiting ? icons.download : '<span class="spinner" aria-hidden="true"></span>'}<span>${esc(text)}</span>${bar}</span>`;
}

// A line under the header when something about the meeting needs saying.
function renderNotice() {
  const el = $('.meeting .mt-notice');
  const d = M.data;
  if (!el || !d) return;
  const s = d.meeting;
  let text = '';
  // A failed transcript says why, in Voice's words, beside the assurance that the audio stays.
  const failed = !s.removed && s.state === 'failed';
  if (s.removed) text = t('meeting.notice.removed');
  else if (M.voice.status !== 'connected' && (live(s) || s.state === 'processing')) text = t('meeting.notice.offline');
  else if (failed) {
    const reason = failReason(s.reason);
    text = reason ? t('meeting.notice.failedReason', { reason }) : t('meeting.notice.failed');
  }
  el.hidden = !text;
  el.classList.toggle('is-failed', Boolean(text) && failed);
  el.innerHTML = text ? `${failed ? icons.warning : icons.info}<span>${esc(text)}</span>` : '';
}

// ---------- the monitor Voice records ----------

// Which Voice is connected, as far as the Screen button cares: the same version answers the same.
const voiceKey = () => `${M.voice.status}:${M.voice.voiceVersion || ''}`;

// The header's Screen button: the monitors Voice can record, the one it records checked. The menu opens at once and
// fills in when Voice answers.
async function monitorMenu(btn) {
  const d = M.data;
  if (!d) return;
  const id = d.meeting.id;
  const heading = { heading: t('meeting.screen.liveChoose') };
  showMenu(btn, [heading, { label: t('meeting.monitor.loading'), disabled: true, action: () => {} }], { align: 'right' });
  const opened = menuCount();
  // A new line or a Voice status redraws the header while Voice answers; the menu then belongs to the new button.
  const button = () => (btn.isConnected ? btn : $('.meeting .mt-head [data-mt="screen"]'));
  // Our menu is the one open; it fills in only while its meeting is shown with a Screen button.
  const ours = () => menuOpen() && menuCount() === opened;
  const stillOpen = () => ours() && button() && M.data && M.data.meeting.id === id;
  let info = null;
  try {
    info = await api('meetingScreen', id);
  } catch (err) {
    if (ours()) closeMenu({ refocus: Boolean(stillOpen()) });
    if (err && err.voice === 'unknown_command') {
      M.noScreenSwitch = voiceKey();
      renderHead();
    }
    return toast(voiceError(err), 5000);
  }
  if (!stillOpen()) {
    // The recording ended or another meeting opened while Voice answered: the menu would stay on Loading.
    if (ours()) closeMenu();
    return;
  }
  const monitors = info && Array.isArray(info.monitors) ? info.monitors.filter((m) => m && typeof m.id === 'string') : [];
  const stopped = !info || info.state === 'stopped';
  const remembered = M.monitors.get(id);
  if (remembered && !monitors.some((m) => m.id === remembered)) M.monitors.delete(id);
  // Voice may have switched from its pill or fallen back after a display disconnected.
  const selected = info.monitor || M.monitors.get(id);
  showMenu(
    button(),
    [
      heading,
      ...SCREENS.map((mode) => ({
        label: t(`meeting.screen.control.${mode}`),
        checked: info.screen === mode,
        disabled: stopped,
        action: () => setScreenMode(id, mode, mode === 'off' ? null : selected)
      })),
      { separator: true },
      { heading: t('meeting.monitor.heading') },
      stopped ? { label: t('meeting.monitor.stopped'), disabled: true, action: () => {} } : null,
      ...monitors.map((m) => ({
        label: m.name || m.id,
        sub: Number.isInteger(m.width) && Number.isInteger(m.height) ? t('meeting.monitor.size', { width: m.width, height: m.height }) : '',
        hint: m.primary ? t('meeting.monitor.primary') : '',
        checked: m.id === selected,
        disabled: stopped,
        action: () => {
          M.monitors.set(id, m.id);
          if (m.id !== info.monitor) setScreenMode(id, info.screen, m.id);
        }
      }))
    ],
    { align: 'right' }
  );
}

async function setScreenMode(id, mode, monitor) {
  try {
    const result = await api('meetingScreenSet', id, mode, monitor);
    if (M.data?.meeting.id === id) {
      M.data.meeting.screen = result.screen;
      upsertSummary(M.data.meeting);
      renderHead();
    }
  } catch (err) {
    if (err.voice === 'unknown_command') {
      M.noScreenSwitch = voiceKey();
      renderHead();
    }
    toast(voiceError(err), { ms: 6000 });
  }
}

// The line after the transcript: listening while it records, finishing once it stopped.
function renderLive() {
  const el = $('.meeting .mt-live');
  const d = M.data;
  if (!el || !d) return;
  const s = d.meeting;
  const none = !d.passages.length;
  let html = '';
  if (s.state === 'recording') html = `<span class="mt-listening">${esc(t(none ? 'meeting.live.waiting' : 'meeting.live.listening'))}</span>`;
  else if (s.state === 'paused') html = `<span>${esc(t('meeting.live.paused'))}</span>`;
  else if (s.state === 'processing') html = `<span class="spinner"></span><span>${esc(t('meeting.live.processing'))}</span>`;
  else if (none && !s.removed) html = `<span>${esc(t('meeting.live.nothing'))}</span>`;
  el.innerHTML = html;
  el.className = `mt-live ${s.state === 'recording' ? 'is-rec' : ''}`;
}

// ---------- transcript ----------

function speakerOf(id) {
  return (M.data && M.data.speakers.find((s) => s.id === id)) || null;
}
// Whether Voice split the microphone into voices and the view shows them (main's micView).
const micSplit = () => Boolean(M.data && M.data.mic && M.data.mic.split && !M.data.mic.joined);
// A passage's voice: its speaker, or for the microphone the user, until a split says the microphone held others too.
function voiceOf(p) {
  const s = speakerOf(p.speaker);
  if (s) return s;
  if (p.track === 'mic') return micSplit() ? { id: null, track: 'mic', label: null, name: null } : { id: 'mic', track: 'mic', you: true, label: null, name: null };
  return { id: null, track: p.track, label: null, name: null };
}
// The N of a call voice Voice labelled "Speaker N" under the id call-N, else null.
function speakerNumber(s) {
  const m = s.track === 'call' && typeof s.id === 'string' ? /^call-([1-9]\d*)$/.exec(s.id) : null;
  return m && s.label === `Speaker ${m[1]}` ? m[1] : null;
}
// What Voice calls a voice, in the interface's language: Voice labels call-N "Speaker N" in English, so that label
// becomes "Spreker N" in Dutch. Any other label shows as Voice sent it.
// Someone else at the user's microphone, after a split, is Speaker A, B, … (letter from main): letters keep them apart
// from the call's numbers.
function speakerLabel(s) {
  if (s.letter) return t('meeting.speakers.lettered', { letter: s.letter });
  if (s.track === 'mic' && !s.you) return t('meeting.speakers.someoneHere');
  const n = speakerNumber(s);
  return n ? t('meeting.speakers.numbered', { n }) : s.label || t('meeting.speakers.unknown');
}
function speakerName(s) {
  if (s.you) return t('meeting.speakers.you');
  if (s.name) return s.name;
  return speakerLabel(s);
}
// The hue of a voice's monogram and of its clip's progress.
function voiceHue(s) {
  const n = s.name ? null : speakerNumber(s);
  if (n) return (Number(n) * 137 + 83) % 360;
  if (!s.name && s.letter) return (s.letter.charCodeAt(0) * 97 + 31) % 360;
  return hue(s.address || speakerName(s));
}
// An unnamed voice on the call shows its number, so Speaker 1 and Speaker 10 don't both read "S1". Its color follows
// the number around the color wheel by the golden angle (Speaker 1 blue, 2 rose, 3 green, ...): hashing the label would
// give Speaker 1 and Speaker 2 nearly the same color, and change it with the language. Someone at the microphone shows
// their letter the same way.
function avatarHtml(s) {
  if (s.you) return `<span class="mt-av is-you" aria-hidden="true">${icons.mic}</span>`;
  const name = speakerName(s);
  const mark = s.name ? initials({ name }) : speakerNumber(s) || s.letter || initials({ name });
  return `<span class="mt-av" style="--h:${voiceHue(s)}" aria-hidden="true">${esc(mark)}</span>`;
}

const TRACK_KEYS = { mic: 'meeting.track.mic', call: 'meeting.track.call', screen: 'meeting.track.screen' };
const trackName = (track) => t(TRACK_KEYS[track] || 'meeting.track.all');

// What a mark says. Device names come from Voice's device list; the label of a user mark is what Voice was given.
function markText(k) {
  const span = Number.isFinite(k.until) ? length(k.until - k.at) : null;
  const track = trackName(k.track);
  switch (k.kind) {
    case 'screen_mode':
      return t(`meeting.mark.screen.${SCREENS.includes(k.label) ? k.label : 'off'}`);
    case 'user':
      return k.label ? t('meeting.mark.userLabel', { label: k.label }) : t('meeting.mark.user');
    case 'dictation':
      return span ? t('meeting.mark.dictation', { length: span }) : t('meeting.mark.dictationOpen');
    case 'gap': {
      const key = { crash: 'meeting.mark.gapCrash', device: 'meeting.mark.gapDevice', suspend: 'meeting.mark.gapSuspend' }[k.detail] || 'meeting.mark.gap';
      return t(key, { track, length: span || length(0) });
    }
    case 'device': {
      const device = k.label || t('meeting.mark.unnamedDevice');
      const key = { reconnected: 'meeting.mark.deviceBack', lost: 'meeting.mark.deviceLost' }[k.detail] || 'meeting.mark.deviceMoved';
      return t(key, { track, device });
    }
    // The whole screen recording stopped; the audio goes on (voice/PROTOCOL.md, marks).
    case 'dropped': {
      const key = { disk: 'meeting.mark.droppedDisk', device: 'meeting.mark.droppedDevice', capture: 'meeting.mark.droppedCapture', permission: 'meeting.mark.droppedPermission', crash: 'meeting.mark.droppedCrash' }[k.detail] || 'meeting.mark.droppedEncoder';
      return t(key);
    }
    // Only the video stopped. After a lost graphics device the frames may stop right after; their own mark says so.
    case 'video_dropped': {
      const key = { disk: 'meeting.mark.droppedVideoDisk', device: 'meeting.mark.droppedVideoDevice' }[k.detail] || 'meeting.mark.droppedVideoEncoder';
      return t(key);
    }
    // Monitor names come from Windows, through Voice.
    case 'monitor': {
      const name = k.label || t('meeting.mark.unnamedDevice');
      return k.detail === 'lost' ? t('meeting.mark.monitorLost', { name }) : t('meeting.mark.monitor', { name });
    }
    // Voice heard only exact silence on the call while another app played sound: on a Mac, System Audio Recording may be off.
    case 'silent':
      return span ? t('meeting.mark.silentUntil', { track, length: span }) : t('meeting.mark.silent', { track });
    // A stretch without frames; a gap stays about missing audio.
    case 'screen_gap': {
      const key = { locked: 'meeting.mark.gapScreenLocked', crash: 'meeting.mark.gapScreenCrash', device: 'meeting.mark.gapScreenDevice', monitor: 'meeting.mark.gapScreenMonitor' }[k.detail] || 'meeting.mark.gapScreen';
      return t(key, { length: span || length(0) });
    }
    default:
      return k.label ? t('meeting.mark.userLabel', { label: k.label }) : t('meeting.mark.user');
  }
}
const MARK_ICONS = { user: 'flag', gap: 'warning', device: 'mic', dictation: 'edit', dropped: 'warning', video_dropped: 'warning', screen_gap: 'warning', screen_mode: 'monitor', monitor: 'monitor', silent: 'warning' };

function markHtml(k) {
  const kind = Object.hasOwn(MARK_ICONS, k.kind) ? k.kind : 'user';
  return `<li class="mt-row mt-mark is-${kind}" data-key="k:${esc(k.id)}" data-at="${k.at}" tabindex="-1">
    <time class="mt-at">${esc(clock(k.at))}</time>
    <div class="mt-line">${icons[MARK_ICONS[kind]]}<span>${esc(markText(k))}</span></div>
  </li>`;
}

function passageHtml(p) {
  const s = voiceOf(p);
  const wall = M.data && Number.isFinite(M.data.meeting.startedAt) ? hhmm(M.data.meeting.startedAt + p.start) : '';
  const cls = ['mt-row', 'mt-passage', p.dictation ? 'is-dict' : '', p.corrected ? 'is-corrected' : ''].filter(Boolean).join(' ');
  return `<li class="${cls}" data-key="p:${esc(p.id)}" data-id="${esc(p.id)}" data-voice="${esc(s.id || p.track)}" data-at="${p.start}" data-end="${p.end}" tabindex="-1">
    <time class="mt-at"${wall ? ` title="${esc(wall)}"` : ''}>${esc(clock(p.start))}</time>
    <div class="mt-main">
      <div class="mt-who">${avatarHtml(s)}<span class="mt-name">${esc(speakerName(s))}</span>${p.dictation ? `<span class="mt-tag" title="${esc(t('meeting.transcript.dictatingHelp'))}">${icons.edit}<span>${esc(t('meeting.transcript.dictating'))}</span></span>` : ''}</div>
      <div class="mt-text sel">${esc(p.text)}</div>
      ${p.corrected ? `<div class="mt-corrected">${esc(t('meeting.transcript.corrected'))}</div>` : ''}
    </div>
  </li>`;
}

function groupButton(f, count) {
  return `<button class="mt-frame-count" data-mt="frame-group" aria-expanded="${M.groupOpen.has(f.id)}" aria-label="${esc(t('meeting.frame.group', { count }))}">+${count}</button>`;
}

// A moment the screen changed: a thumbnail, filled in from Voice once the row comes into view (fillFrames), and the
// first line of the text Voice read on the screen. A click on the thumbnail or the toggle, or Enter on the row,
// opens it: the image at the row's width and all of its text. The text is whatever was on the screen: esc() only.
function frameHtml(f, group = [f]) {
  const entry = F.cache.get(f.id) || null;
  const text = frameText(f, entry);
  const lines = text === null ? [] : text.split('\n').map((line) => line.trim()).filter(Boolean);
  const open = M.frameOpen.has(f.id);
  const note = frameNote(f.id, entry);
  const fetching = F.pending.has(f.id);
  const ratio = Number.isInteger(f.width) && Number.isInteger(f.height) && f.width > 0 && f.height > 0 ? `${f.width} / ${f.height}` : '16 / 9';
  const label = esc(t('meeting.frame.alt', { time: clock(f.at) }));
  const first = lines.length
    ? `<div class="mt-frame-line sel">${esc(lines[0])}</div>`
    : text === ''
      ? `<div class="mt-frame-line is-none">${esc(t('meeting.frame.noText'))}</div>`
      : '';
  const rest =
    lines.length > 1
      ? `<button class="mt-frame-toggle" data-mt="frame" aria-expanded="${open}">${icons.chevronDown}<span>${esc(t('meeting.frame.showText'))}</span></button>
        <div class="mt-frame-rest"><div class="mt-frame-full sel">${esc(lines.slice(1).join('\n'))}</div></div>`
      : '';
  return `<li class="mt-row mt-frame${open ? ' is-open' : ''}${fetching ? ' is-loading' : ''}" data-key="f:${esc(f.id)}" data-id="${esc(f.id)}" data-at="${f.at}" tabindex="-1">
    <time class="mt-at">${esc(clock(f.at))}</time>
    <div class="mt-main">
      <button class="mt-shot" data-mt="frame" aria-expanded="${open}" aria-label="${label}" style="--ar: ${ratio}"${fetching ? ' aria-busy="true"' : ''}>${fetching ? '<span class="spinner" aria-hidden="true"></span>' : icons.monitor}<img alt="${label}" loading="lazy" decoding="async" hidden></button>
      <div class="mt-frame-body">${first}${note ? `<div class="mt-frame-note">${esc(note)}</div>` : ''}${rest}${group.length > 1 ? groupButton(f, group.length - 1) : ''}</div>
      ${group.length > 1 ? `<ol class="mt-frame-strip" ${M.groupOpen.has(f.id) ? '' : 'hidden'}>${group.slice(1).map((x) => frameHtml(x)).join('')}</ol>` : ''}
    </div>
  </li>`;
}

// Deltas replace the frame array only when frames change. Passage and image updates reuse its groups.
const groupCache = new WeakMap();
function frameGroups(frames) {
  if (!groupCache.has(frames)) groupCache.set(frames, foldFrames(frames));
  return groupCache.get(frames);
}

// Marks before a passage that starts at the same moment. A dictation stretch whose words are in the transcript
// already shows as those lines, tagged; its mark only says when nothing was transcribed in it.
function items(d) {
  const out = [];
  const dictated = (k) => d.passages.some((p) => p.dictation && p.start < (Number.isFinite(k.until) ? k.until : Infinity) && p.end > k.at);
  for (const k of d.marks) if (!(k.kind === 'dictation' && dictated(k))) out.push({ key: `k:${k.id}`, at: k.at, order: 0, html: () => markHtml(k) });
  // A frame sits at the moment the screen changed, after a mark and before a passage that start then.
  if (M.showFrames) for (const group of frameGroups(d.frames)) {
    const f = group[0];
    out.push({ key: `f:${f.id}`, at: f.at, order: 0.5, group, html: () => frameHtml(f, group) });
  }
  for (const p of d.passages) out.push({ key: `p:${p.id}`, at: p.start, order: 1, html: () => passageHtml(p) });
  return out.sort((a, b) => a.at - b.at || a.order - b.order || (a.key < b.key ? -1 : 1));
}
const scroller = () => $('.meeting .mt-scroll');
const atBottom = (el) => !el || el.scrollHeight - el.scrollTop - el.clientHeight < 48;

function captureFocus(list) {
  const active = list.contains(document.activeElement) ? document.activeElement : null;
  if (!active) return null;
  let control = null;
  if (active.classList.contains('mt-frame-toggle')) control = ':scope > .mt-main > .mt-frame-body > .mt-frame-toggle';
  else if (active.classList.contains('mt-shot')) control = ':scope > .mt-main > .mt-shot';
  else if (active.classList.contains('mt-edit')) control = '.mt-edit';
  else if (active.dataset.mt === 'frame-group') control = ':scope > .mt-main > .mt-frame-body > [data-mt="frame-group"]';
  else if (active.dataset.mt) control = '[data-mt="' + CSS.escape(active.dataset.mt) + '"]';
  return {
    active,
    focusKey: active.closest('[data-key]')?.dataset.key || null,
    focusFrame: active.closest('.mt-frame')?.dataset.id || null,
    control,
    selectionStart: control === '.mt-edit' ? active.selectionStart : null,
    selectionEnd: control === '.mt-edit' ? active.selectionEnd : null
  };
}

function visibleFocusTarget(el) {
  if (!el || !el.isConnected) return null;
  const hiddenStrip = el.closest('.mt-frame-strip[hidden]');
  if (hiddenStrip) {
    const owner = hiddenStrip.closest('.mt-frame');
    return owner?.querySelector(':scope > .mt-main > .mt-frame-body > [data-mt="frame-group"]')
      || owner?.querySelector(':scope > .mt-main > .mt-shot')
      || owner;
  }
  return el.closest('[hidden]') ? null : el;
}

function restoreFocus(list, saved) {
  if (!saved) return;
  if (document.activeElement === saved.active && !saved.active.closest('[hidden]')) return;
  if (saved.active.isConnected) {
    visibleFocusTarget(saved.active)?.focus({ preventScroll: true });
    return;
  }
  const { focusFrame, focusKey, control } = saved;
  if (!focusFrame && !focusKey) return;
  const target = (focusFrame && list.querySelector('[data-id="' + CSS.escape(focusFrame) + '"]'))
    || (focusKey && list.querySelector('[data-key="' + CSS.escape(focusKey) + '"]'));
  if (!target) return;
  const candidate = control
    ? (target.querySelector(control) || (control.includes('mt-frame-toggle') ? target.querySelector(':scope > .mt-main > .mt-shot') : null))
    : target;
  const next = visibleFocusTarget(candidate || target);
  if (!next) return;
  next.focus({ preventScroll: true });
  if (control === '.mt-edit' && next.classList.contains('mt-edit') && Number.isInteger(saved.selectionStart) && Number.isInteger(saved.selectionEnd)) {
    next.setSelectionRange(saved.selectionStart, saved.selectionEnd);
  }
}

// The whole transcript, drawn again: when the meeting opens and when names change.
function renderTranscript(full, { bottom = false } = {}) {
  const list = $('.meeting .mt-transcript');
  const d = M.data;
  if (!list || !d || !full) return;
  forgetFrames(d.meeting.id);
  const sc = scroller();
  const stick = bottom || atBottom(sc);
  const top = sc ? sc.scrollTop : 0;
  const savedFocus = captureFocus(list);
  const draft = list.querySelector('.mt-edit');
  const draftText = draft ? draft.value : null;
  const entries = items(d);
  groupsByList.set(list, new Map(entries.filter((item) => item.group).map((item) => [item.key, item.group])));
  list.innerHTML = entries
    .map((x) => x.html())
    .join('');
  continuations();
  fillFrames();
  if (M.editing) {
    const row = list.querySelector(`[data-key="p:${CSS.escape(M.editing)}"]`);
    if (row) {
      const editing = M.editing;
      M.editing = null;
      editPassage(row);
      const area = row.querySelector('.mt-edit');
      if (area && draftText !== null && M.editing === editing) {
        area.value = draftText;
        grow(area);
      }
    } else M.editing = null;
  }
  restoreFocus(list, savedFocus);
  if (sc) {
    if (stick) sc.scrollTop = sc.scrollHeight;
    else sc.scrollTop = top;
  }
  P.shown = P.shown && list.querySelector(`[data-key="p:${CSS.escape(P.shown)}"]`) ? P.shown : null;
  markClip();
}

const groupsByList = new WeakMap();

// Release only detached rows. Other thumbnails keep their image and observer registration.
function removeRow(row) {
  if (row.matches('.mt-frame')) {
    F.io?.unobserve(row);
    for (const member of row.querySelectorAll('.mt-frame')) F.io?.unobserve(member);
  }
  row.remove();
}

function makeRow(html) {
  const tmp = document.createElement('template');
  tmp.innerHTML = html.trim();
  return tmp.content.firstElementChild;
}

// Only the frame count and strip change when another capture matches the slide on screen.
function updateGroup(row, group, changed, fresh) {
  const body = row.querySelector('.mt-frame-body');
  let button = body.querySelector('.mt-frame-count');
  let strip = row.querySelector('.mt-frame-strip');
  if (group.length === 1) {
    button?.remove();
    if (strip) {
      for (const member of [...strip.children]) removeRow(member);
      strip.remove();
    }
    return;
  }
  if (!button) {
    body.insertAdjacentHTML('beforeend', groupButton(group[0], group.length - 1));
    strip = document.createElement('ol');
    strip.className = 'mt-frame-strip';
    strip.hidden = !M.groupOpen.has(group[0].id);
    body.after(strip);
  } else {
    const count = group.length - 1;
    button.textContent = '+' + count;
    button.setAttribute('aria-label', t('meeting.frame.group', { count }));
  }
  const old = new Map([...strip.children].map((el) => [el.dataset.id, el]));
  const wantedIds = new Set(group.slice(1).map((f) => f.id));
  // Drop obsolete members first so retained siblings stay in place and keep keyboard focus.
  for (const [id, member] of old) {
    if (!wantedIds.has(id)) {
      removeRow(member);
      old.delete(id);
    }
  }
  let next = null;
  for (let i = group.length - 1; i > 0; i--) {
    const f = group[i];
    let member = old.get(f.id);
    old.delete(f.id);
    if (!member || changed.has('f:' + f.id)) {
      if (member) removeRow(member);
      member = makeRow(frameHtml(f));
      fresh.push(member);
    }
    if (member.parentNode !== strip || member.nextElementSibling !== next) strip.insertBefore(member, next);
    next = member;
  }
}

// Walk the sorted timeline backwards once. The next row is already in place, even for an out-of-order delta.
function updateRows(keys) {
  const list = $('.meeting .mt-transcript');
  const d = M.data;
  if (!list || !d) return;
  forgetFrames(d.meeting.id);
  const sc = scroller();
  const stick = atBottom(sc);
  const changed = new Set(keys);
  const frameChanged = keys.some((key) => key.startsWith('f:'));
  const displayedGroups = groupsByList.get(list) || new Map();
  groupsByList.set(list, displayedGroups);
  const entries = items(d);
  const old = new Map([...list.children].map((row) => [row.dataset.key, row]));
  const wanted = new Set(entries.map((x) => x.key));
  const savedFocus = captureFocus(list);
  for (const [key, row] of old) {
    if (!wanted.has(key)) {
      removeRow(row);
      old.delete(key);
      displayedGroups.delete(key);
    } else if (changed.has(key) && key !== 'p:' + M.editing) {
      // Detach a retimed row before placing its neighbours so their selection and focus survive.
      removeRow(row);
    }
  }
  const fresh = [];
  let added = false;
  let next = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i];
    const { key, group } = item;
    let row = old.get(key);
    if (!row?.parentNode) {
      if (!row) added = true;
      row = makeRow(item.html());
      if (group) fresh.push(row, ...row.querySelectorAll('.mt-frame'));
    } else if (group && frameChanged) {
      const previous = displayedGroups.get(key);
      if (previous !== group || group.length > 1) {
        const resized = previous?.length !== group.length;
        if (resized || group.some((f, j) => previous[j] !== f || changed.has('f:' + f.id))) updateGroup(row, group, changed, fresh);
      }
    }
    if (group) displayedGroups.set(key, group);
    if (row.parentNode !== list || row.nextElementSibling !== next) list.insertBefore(row, next);
    next = row;
  }
  restoreFocus(list, savedFocus);
  continuations();
  if (fresh.length) fillFrames(fresh);
  if (sc && stick) sc.scrollTop = sc.scrollHeight;
  else if (added) $('.meeting .mt-jump')?.removeAttribute('hidden');
  markClip();
}

// A passage by the same voice soon after the one before it doesn't repeat the name.
function continuations() {
  let prev = null;
  for (const row of $('.meeting .mt-transcript')?.children || []) {
    const passage = row.classList.contains('mt-passage');
    const cont = passage && prev && prev.classList.contains('mt-passage') && prev.dataset.voice === row.dataset.voice && prev.classList.contains('is-dict') === row.classList.contains('is-dict') && Number(row.dataset.at) - Number(prev.dataset.end) < SAME_STRETCH_MS;
    row.classList.toggle('cont', Boolean(cont));
    prev = row;
  }
}

// ---------- screen frames ----------

// The images of the meeting on screen, by frame id, at most FRAME_CACHE of them; an entry is {url, text} once Voice
// answered, {gone} when Voice no longer has the image and {offline} when it couldn't be asked. loading: frames asked
// for now. io: watches the rows whose image isn't there yet.
// pending: frames whose image Voice fetches back from the bucket now; their rows show that they load.
// retries: the next question for a row whose image is in the bucket out of Voice's reach, and waits: how long it
// waited last, by frame id.
const F = { meeting: null, cache: new Map(), loading: new Set(), pending: new Set(), io: null, root: null, retries: new Map(), waits: new Map(), polls: new Map() };

function forgetFrames(id) {
  if (F.meeting === id) return;
  stopBucketRetries();
  F.meeting = id;
  F.cache = new Map();
  F.loading = new Set();
  F.pending = new Set();
}

// Leaving the view or the meeting: no more questions, and a later visit starts again at the shortest wait. An image
// Voice was still fetching stays pending, and show() asks for it again.
function stopBucketRetries() {
  for (const timer of F.retries.values()) clearTimeout(timer);
  F.retries.clear();
  F.waits.clear();
  for (const [frameId, timer] of F.polls) {
    clearTimeout(timer);
    F.loading.delete(frameId);
  }
  F.polls.clear();
}

// The image is in the bucket, but Voice couldn't reach it: Rukoo asks again later, waiting longer each time, as long
// as the meeting stays open. A row that scrolled away waits for the observer like any row without an image.
function retryFromBucket(meetingId, frameId) {
  if (F.retries.has(frameId) || F.meeting !== meetingId || !M.open) return;
  const wait = F.waits.has(frameId) ? Math.min(BUCKET_RETRY_MAX_MS, F.waits.get(frameId) * 2) : BUCKET_RETRY_MS;
  F.waits.set(frameId, wait);
  F.retries.set(
    frameId,
    setTimeout(() => {
      F.retries.delete(frameId);
      const entry = F.cache.get(frameId);
      if (!M.open || F.meeting !== meetingId || !M.data || M.data.meeting.id !== meetingId || !entry || !entry.inBucket) return;
      const row = $('.meeting .mt-transcript')?.querySelector(`[data-key="f:${CSS.escape(frameId)}"]`);
      if (!row) return;
      F.cache.delete(frameId);
      if (nearView(row)) loadFrame(frameId);
      else if (F.io && M.voice.status === 'connected') F.io.observe(row);
    }, wait)
  );
}

function remember(meetingId, frameId, entry) {
  if (F.meeting !== meetingId) return;
  F.cache.delete(frameId);
  F.cache.set(frameId, entry);
  while (F.cache.size > FRAME_CACHE) {
    const old = F.cache.keys().next().value;
    F.cache.delete(old);
    releaseImage(old);
  }
}

// An image that left the cache leaves its row too, so FRAME_CACHE bounds the images the view holds; the row is watched
// again and loads the image when it comes back into view. A row in or near view keeps its image: dropping that one
// would only load it again at once.
function releaseImage(frameId) {
  const row = $('.meeting .mt-transcript')?.querySelector(`[data-key="f:${CSS.escape(frameId)}"]`);
  if (!row || !row.classList.contains('has-image') || nearView(row)) return;
  const img = row.querySelector('.mt-shot img');
  if (img) {
    img.removeAttribute('src');
    img.hidden = true;
  }
  row.classList.remove('has-image');
  if (F.io && M.voice.status === 'connected') F.io.observe(row);
}

// Within one screen of the transcript's visible part, as the observer that loads images counts it (FRAME_MARGIN).
function nearView(row) {
  const sc = scroller();
  if (!sc) return false;
  const view = sc.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  return box.bottom > view.top - view.height && box.top < view.bottom + view.height;
}

// Whether some of the meeting's media is only in the user's bucket, as Voice last said (media.keep): a meeting from
// another computer, or one whose media the cache limit removed here.
function inBucket(s = M.data && M.data.meeting) {
  const m = s && s.media;
  return Boolean(m && m.total > m.have);
}

// A frame's text: its own, or, when the snapshot left it out to stay small, what meetingFrame brought. null while
// Rukoo doesn't know it yet.
function frameText(f, entry) {
  if (typeof f.text === 'string' && (f.text || !f.textOmitted)) return f.text;
  return entry && typeof entry.text === 'string' ? entry.text : null;
}

// Why a frame shows no image, or ''.
function frameNote(id, entry) {
  if (entry && entry.url) return '';
  if (F.pending.has(id)) return t('meeting.frame.loading');
  if (entry && entry.gone) return t('meeting.frame.gone');
  if (entry && entry.inBucket) return t('meeting.frame.inBucket');
  if (M.voice.status !== 'connected' || (entry && entry.offline)) return t(inBucket() ? 'meeting.frame.inBucket' : 'meeting.frame.offline');
  return '';
}

const plainImage = (url) => (typeof url === 'string' && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(url) ? url : null);

// meetingFrame answers with {url, text, pending, inBucket}: the image as a data: URL, or why there is none. pending:
// Voice fetches it back from the bucket; inBucket: the bucket has it but Voice can't reach it now. A url that isn't a
// plain image counts as gone.
function frameResult(res) {
  if (typeof res === 'string') return plainImage(res) ? { url: res, text: null } : { url: null, text: null, gone: true };
  if (res && typeof res === 'object') {
    const text = typeof res.text === 'string' ? res.text : res.frame && typeof res.frame.text === 'string' ? res.frame.text : null;
    const url = plainImage(res.url);
    if (url) return { url, text };
    if (res.pending === true) return { url: null, text, pending: true };
    if (res.inBucket === true) return { url: null, text, inBucket: true };
    return { url: null, text, gone: true };
  }
  return { url: null, text: null, gone: true };
}

function showImage(row, url) {
  const img = row.querySelector('.mt-shot img');
  if (!img) return;
  if (img.getAttribute('src') !== url) img.src = url;
  img.hidden = false;
  row.classList.add('has-image');
}

// After the transcript drew: rows whose image Rukoo has get it, the others are watched until they come into view.
function fillFrames(rows = null) {
  const list = $('.meeting .mt-transcript');
  if (!list || !M.data) return;
  const sc = scroller();
  if (!rows || F.root !== sc) F.io?.disconnect();
  if (F.root !== sc) F.io = null;
  if (!F.io && sc && typeof IntersectionObserver === 'function') {
    F.root = sc;
    F.io = new IntersectionObserver(framesSeen, { root: sc, rootMargin: FRAME_MARGIN });
  }
  for (const row of rows || list.querySelectorAll('.mt-frame:not(.has-image)')) {
    const entry = F.cache.get(row.dataset.id);
    if (entry && entry.url) {
      remember(F.meeting, row.dataset.id, entry);
      showImage(row, entry.url);
    } else if (!entry && M.voice.status === 'connected' && F.io) F.io.observe(row);
    else if (entry && entry.inBucket) retryFromBucket(F.meeting, row.dataset.id);
  }
}

function framesSeen(seen) {
  for (const e of seen) {
    if (!e.isIntersecting || !e.target.isConnected) continue;
    F.io?.unobserve(e.target);
    loadFrame(e.target.dataset.id);
  }
}

// tries: how often Voice answered pending for this image already. While it fetches the image back from the bucket the
// row shows that it loads, and Rukoo asks again, waiting longer each time.
async function loadFrame(frameId, tries = 0) {
  const d = M.data;
  const f = d && (d.frames || []).find((x) => x.id === frameId);
  if (!f || F.loading.has(frameId) || F.cache.has(frameId) || F.meeting !== d.meeting.id) return;
  const meetingId = d.meeting.id;
  F.loading.add(frameId);
  let entry;
  try {
    entry = frameResult(await api('meetingFrame', meetingId, f.at));
  } catch (err) {
    const code = err && err.voice;
    entry = code === 'not_available' || code === 'not_found' ? { url: null, text: null, gone: true } : { url: null, text: null, offline: true };
  }
  if (F.meeting !== meetingId) return;
  const row = () => $('.meeting .mt-transcript')?.querySelector(`[data-key="f:${CSS.escape(frameId)}"]`);
  if (entry.pending && tries < FRAME_TRIES) {
    // Stays in F.loading meanwhile, so the observer doesn't ask a second time.
    const first = !F.pending.has(frameId);
    F.pending.add(frameId);
    if (first && row()) updateRows([`f:${frameId}`]);
    // Away from the meetings nothing is asked: the image stays pending, and show() asks again.
    if (!M.open) {
      F.loading.delete(frameId);
      return;
    }
    F.polls.set(
      frameId,
      setTimeout(() => {
        F.polls.delete(frameId);
        if (F.meeting !== meetingId) return;
        F.loading.delete(frameId);
        loadFrame(frameId, tries + 1);
      }, Math.min(FRAME_RETRY_MAX_MS, FRAME_RETRY_MS * 2 ** tries))
    );
    return;
  }
  F.loading.delete(frameId);
  const was = F.pending.delete(frameId);
  // Still coming after a minute: the bucket is slow or out of reach.
  if (entry.pending) entry = { url: null, text: entry.text, inBucket: true };
  remember(meetingId, frameId, entry);
  if (entry.url) F.waits.delete(frameId);
  if (entry.inBucket) retryFromBucket(meetingId, frameId);
  const el = row();
  if (!el || !M.data || M.data.meeting.id !== meetingId) return;
  // The image goes in place; a note or text that just arrived, or the end of a fetch, draws the row again.
  if (entry.url && frameText(f, null) !== null && !was && !el.querySelector('.mt-frame-note')) showImage(el, entry.url);
  else updateRows([`f:${frameId}`]);
}

// Voice came or went: rows that couldn't ask it try again, and the notes follow.
function redrawFrames() {
  if (!M.data || !(M.data.frames || []).length) return;
  for (const [id, entry] of [...F.cache]) if (entry.offline || entry.inBucket) F.cache.delete(id);
  renderTranscript(true);
}

function toggleFrame(row) {
  if (!row) return;
  const id = row.dataset.id;
  const open = !M.frameOpen.has(id);
  if (open) M.frameOpen.add(id);
  else M.frameOpen.delete(id);
  row.classList.toggle('is-open', open);
  for (const b of row.querySelectorAll('[data-mt="frame"]')) b.setAttribute('aria-expanded', String(open));
  // A frame opened near the bottom of the view grows below it; the image comes into view, as a row does with the
  // arrow keys.
  if (open) row.scrollIntoView({ block: 'nearest' });
}

// ---------- correcting a passage ----------

function passageById(id) {
  return M.data ? M.data.passages.find((p) => p.id === id) || null : null;
}

function grow(area) {
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight + 2}px`;
}

function editPassage(row) {
  if (!row || !row.classList.contains('mt-passage') || !M.data || M.data.meeting.removed) return;
  const p = passageById(row.dataset.id);
  if (!p) return;
  if (M.editing && M.editing !== p.id) closeEditor(false);
  M.editing = p.id;
  const main = row.querySelector('.mt-main');
  if (main.querySelector('.mt-edit')) return main.querySelector('.mt-edit').focus();
  const text = main.querySelector('.mt-text');
  const box = document.createElement('div');
  box.className = 'mt-edit-box';
  box.innerHTML = `<textarea class="mt-edit sel" rows="1" aria-label="${esc(t('meeting.transcript.correctLabel'))}"></textarea>
    <div class="mt-edit-bar"><span class="mt-edit-hint">${esc(t('meeting.transcript.correctHint'))}</span><button class="btn sm secondary" data-mt="edit-cancel">${esc(t('common.actions.cancel'))}</button><button class="btn sm primary" data-mt="edit-save">${esc(t('common.actions.save'))}</button></div>`;
  const area = box.querySelector('textarea');
  area.value = p.text;
  text.replaceWith(box);
  grow(area);
  area.focus();
  area.setSelectionRange(area.value.length, area.value.length);
}

// save: send the text to main; false just closes the editor. Either way the row is drawn from the data again.
async function closeEditor(save) {
  const id = M.editing;
  if (!id) return;
  const list = $('.meeting .mt-transcript');
  const row = list && list.querySelector(`[data-key="p:${CSS.escape(id)}"]`);
  const area = row && row.querySelector('.mt-edit');
  const value = area ? area.value : null;
  M.editing = null;
  if (save && value !== null && M.data) {
    const p = passageById(id);
    const original = p ? (p.corrected ? p.original : p.text) : null;
    const next = value.trim();
    const meetingId = M.data.meeting.id;
    if (p && next !== p.text) {
      // Back to what Voice heard, the correction goes. The row shows the new text now; main's change follows.
      const value = next === original || !next ? null : next;
      Object.assign(p, value === null ? { text: original, corrected: false, original: undefined } : { text: value, corrected: true, original });
      redrawRow(id);
      try {
        await api('meetingCorrect', meetingId, id, value);
      } catch (err) {
        toast(voiceError(err), 5000);
        if (M.data && M.data.meeting.id === meetingId) fetchMeeting(meetingId);
      }
      return;
    }
  }
  if (row) redrawRow(id);
}

function redrawRow(id) {
  updateRows([`p:${id}`]);
  $('.meeting .mt-transcript')?.querySelector(`[data-key="p:${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

async function restorePassage(id) {
  if (!M.data) return;
  try {
    await api('meetingCorrect', M.data.meeting.id, id, null);
  } catch (err) {
    toast(voiceError(err), 5000);
  }
}

function onContextMenu(e) {
  const row = e.target.closest('.mt-passage');
  if (!row || row.querySelector('.mt-edit') || !M.data || M.data.meeting.removed) return;
  // Text the user selected keeps the system menu, with Copy.
  if (String(window.getSelection()).trim()) return;
  e.preventDefault();
  const p = passageById(row.dataset.id);
  if (!p) return;
  showMenu(
    row,
    [
      { label: t('meeting.transcript.correct'), icon: 'edit', action: () => editPassage(row) },
      p.corrected ? { label: t('meeting.transcript.restore'), icon: 'undo', action: () => restorePassage(p.id) } : null
    ],
    { at: { x: e.clientX, y: e.clientY } }
  );
}

// ---------- people ----------

// The People card: the voices at the user's microphone, then the voices on the call. Before a split the microphone is
// one voice, You, though anyone next to the user spoke into it too; once the meeting ended Voice can tell those people
// apart (Split into voices: voice/PROTOCOL.md speakers.split). Each voice has a player for a few seconds where only it
// speaks, so the user can hear who it is and assign a name, and the player moves on to the next voice without one.

// A clip is one passage of the voice, at most 12 s of it; passages of at least 1.5 s come first.
const CLIP_MIN_MS = 1500;
const CLIP_MAX_MS = 12000;
const CLIP_CACHE = 24;
// open: the voice whose player is open; clip: which of its clips; key: the clip in the audio element and piece: the
// stretch of it the element holds, {start, end, more} in meeting ms; urls: stretches fetched before, by meeting, start
// and end, as {url, end, more}, where more says a piece ended early and the rest of the stretch follows from end;
// token: makes an answer that comes after the user moved on harmless.
const P = { open: null, clip: 0, playing: false, loading: false, error: null, key: null, piece: null, token: 0, urls: new Map(), audio: null, raf: 0, shown: null, sig: '' };

const nameable = (s) => Boolean(s) && !s.you;
// Which voices have something to hear: the People card is drawn again when that changes.
const hearableSig = () => {
  if (!M.data) return '';
  const voices = new Set(heardIn(M.data).filter((p) => !p.dictation && p.end > p.start && p.text.trim()).map((p) => voiceOf(p).id));
  return M.data.speakers
    .filter((s) => voices.has(s.id))
    .map((s) => s.id)
    .join(' ');
};

// Everything a voice said: the transcript's passages and the pieces of a cut passage that a correction hides.
const heardIn = (d) => (d.pieces && d.pieces.length ? d.passages.concat(d.pieces) : d.passages);

// The longest part of [start, end) that none of the busy stretches covers: Voice mixes both tracks into a clip, so
// another voice talking over this one would be heard too.
function freeStretch(start, end, busy) {
  let best = null;
  let at = start;
  for (const [a, b] of busy) {
    // busy is in order of start.
    if (a >= end) break;
    if (b <= at) continue;
    if (a > at && (!best || a - at > best[1] - best[0])) best = [at, a];
    at = Math.max(at, b);
  }
  if (at < end && (!best || end - at > best[1] - best[0])) best = [at, end];
  return best;
}

// The stretches where this voice speaks, for its player: its passages with words, not dictation, each cut to where
// nobody else speaks. Clean stretches of at least 1.5 s come first, shorter ones next, and passages someone talks
// over all the way only last.
// The People card asks for a voice's clips several times per drawing: kept per meeting revision.
const clipMemo = { data: null, rev: null, byVoice: new Map() };
function clipsOf(s) {
  const d = M.data;
  if (!d || !s) return [];
  if (clipMemo.data !== d || clipMemo.rev !== d.rev) Object.assign(clipMemo, { data: d, rev: d.rev, byVoice: new Map() });
  if (!clipMemo.byVoice.has(s.id)) clipMemo.byVoice.set(s.id, findClips(d, s));
  return clipMemo.byVoice.get(s.id);
}
function findClips(d, s) {
  const heard = heardIn(d);
  const own = heard.filter((p) => !p.dictation && p.end > p.start && p.text.trim() && voiceOf(p).id === s.id);
  const others = heard
    .filter((p) => p.end > p.start && voiceOf(p).id !== s.id)
    .map((p) => [p.start, p.end])
    .sort((a, b) => a[0] - b[0]);
  const clips = own.map((p) => {
    const free = freeStretch(p.start, p.end, others);
    const [start, end] = free || [p.start, p.end];
    // A piece a correction hides plays its own words and marks the correction in the transcript.
    return { passage: p.under || p.id, start, end: Math.min(end, start + CLIP_MAX_MS), text: p.text, rank: !free ? 2 : end - start >= CLIP_MIN_MS ? 0 : 1 };
  });
  return clips.sort((a, b) => a.rank - b.rank || a.start - b.start).map(({ rank, ...c }) => c);
}
const clipKey = (c) => `${M.data.meeting.id}|${c.start}|${c.end}`;

// Why the player can't play now: while Voice records any meeting, a clip would be recorded as call audio and heard on
// the call; the audio comes from Voice, so it has to run.
function playBlock() {
  const s = M.data && M.data.meeting;
  if (!s) return 'offline';
  if (live(s)) return 'recording';
  if (M.voice.recording) return 'recordingOther';
  if (M.voice.status !== 'connected') return 'offline';
  return null;
}
const BLOCK_NOTES = { recording: 'meeting.clip.recording', recordingOther: 'meeting.clip.recordingOther', offline: 'meeting.clip.offline' };

function renderPeople() {
  const box = $('.meeting .mt-people');
  const head = $('.meeting .mt-people-head');
  const d = M.data;
  if (!box || !d) return;
  // Main sends them in order: the user, the others at the microphone, the call by number (call-2 before call-10).
  const speakers = d.speakers;
  if (P.open && !speakers.some((s) => s.id === P.open)) {
    stopClip();
    P.open = null;
  }
  if (head) head.innerHTML = hearEachHtml();
  const active = box.contains(document.activeElement) ? document.activeElement : null;
  // The call's row itself holds the keyboard while a labelling runs: its button takes it back once it is done.
  const focus = active ? (active.classList.contains('mt-callrow') ? ['diarize-call', null] : ['data-mt', 'data-speaker'].map((a) => active.getAttribute(a))) : null;
  // A finished call that Voice didn't label while it recorded can still have its voices told apart.
  const labelRow = diarizeCallHtml();
  if (!speakers.length && !labelRow) {
    box.innerHTML = d.meeting.removed ? '' : `<p class="mt-quiet">${esc(t('meeting.speakers.none'))}</p>`;
    return;
  }
  P.sig = hearableSig();
  const mic = speakers.filter((s) => s.track === 'mic');
  const call = speakers.filter((s) => s.track !== 'mic');
  const group = (key) => `<div class="mt-group">${esc(t(key))}</div>`;
  box.innerHTML = [mic.length ? group('meeting.speakers.atMic') : '', ...mic.map(personHtml), splitHtml(), call.length || labelRow ? group('meeting.speakers.onCall') : '', ...call.map(personHtml), labelRow].join('');
  if (focus && focus[0]) {
    const sel = `[data-mt="${CSS.escape(focus[0])}"]${focus[1] ? `[data-speaker="${CSS.escape(focus[1])}"]` : ''}`;
    // Identify speakers gives way to its progress: the keyboard stays on that row.
    const row = focus[0] === 'diarize-call' ? box.querySelector('.mt-callrow') : null;
    (box.querySelector(sel) || (focus[1] && box.querySelector(`[data-speaker="${CSS.escape(focus[1])}"]`)) || row)?.focus({ preventScroll: true });
  }
  clipProgress();
  markClip();
}

// "Hear each voice" in the card's header: the player on the first voice without a name.
function hearEachHtml() {
  const d = M.data;
  if (!d || d.meeting.removed || playBlock()) return '';
  if (!d.speakers.some((s) => nameable(s) && !s.name && clipsOf(s).length)) return '';
  return `<button class="mt-quiet-btn" data-mt="hear-each">${icons.play}<span>${esc(t('meeting.clip.hearEach'))}</span></button>`;
}

function personHtml(s) {
  const d = M.data;
  const name = speakerName(s);
  const removed = d.meeting.removed;
  const open = P.open === s.id;
  const clips = removed ? [] : clipsOf(s);
  let sub;
  let subClass = '';
  // The group's heading already says "At your microphone": the user's row says who else it holds, until a split.
  if (s.you) sub = micSplit() ? '' : t('meeting.speakers.everyoneAtMic');
  else {
    // A name Rukoo guessed for a 1:1 asks to be checked once a second voice is there.
    const check = Boolean(s.name && s.autoCheck);
    sub = check
      ? t('meeting.speakers.autoCheck')
      : s.name
        ? s.address || (s.from === 'agent' ? t('meeting.speakers.byAgent') : s.label || s.letter ? t('meeting.speakers.was', { label: speakerLabel({ ...s, name: null }) }) : '')
        : (s.suggestions || []).length
          ? t('meeting.speakers.pick')
          : t('meeting.speakers.nameIt');
    subClass = check ? 'is-check' : s.name ? '' : 'is-ask';
  }
  // The user's row has a menu once the microphone is split: show it as one voice again.
  const menu = s.you ? (micSplit() ? 'you-menu' : null) : 'speaker';
  const text = `${avatarHtml(s)}<span class="mt-person-text"><span class="mt-person-name">${esc(name)}</span>${sub ? `<span class="mt-person-sub ${subClass}">${esc(sub)}</span>` : ''}</span>`;
  const main = menu
    ? `<button class="mt-person" data-mt="${menu}" data-speaker="${esc(s.id)}" aria-haspopup="menu" ${removed ? 'disabled' : ''} title="${esc(s.you ? t('meeting.speakers.youMenu') : t('meeting.speakers.choose', { name }))}">${text}${icons.chevronDown}</button>`
    : `<div class="mt-person" data-speaker="${esc(s.id)}">${text}</div>`;
  const hear = t('meeting.clip.hear', { name });
  const play = clips.length
    ? `<button class="icon-btn sm mt-play ${open ? 'on' : ''}" data-mt="hear" data-speaker="${esc(s.id)}" aria-pressed="${open}" aria-expanded="${open}" aria-label="${esc(hear)}" title="${esc(hear)}">${open && (P.playing || P.loading) ? icons.pause : icons.play}</button>`
    : '';
  return `<div class="mt-prow ${play ? 'has-play' : ''} ${menu ? '' : 'no-menu'} ${open ? 'is-open' : ''}" data-row="${esc(s.id)}">${main}${play}</div>${open && clips.length ? playerHtml(s, clips) : ''}`;
}

function playerHtml(s, clips) {
  const i = Math.min(P.clip, clips.length - 1);
  const c = clips[i];
  const why = playBlock();
  const name = speakerName(s);
  const span = c.end - c.start;
  const busy = P.loading ? ' aria-busy="true"' : '';
  const toggle = P.playing || P.loading ? t('meeting.clip.pause') : t('meeting.clip.play');
  let status;
  if (why) status = `<p class="mt-pnote">${icons.info}<span>${esc(t(why === 'offline' && inBucket() ? 'meeting.clip.inBucket' : BLOCK_NOTES[why]))}</span></p>`;
  else if (P.error) status = `<p class="mt-pnote is-error" role="alert">${icons.warning}<span>${esc(P.error)}</span></p>`;
  else status = `<div class="mt-prog"><span class="mt-track"><span class="mt-fill"></span></span><span class="mt-ptime">${esc(clock(0))} / ${esc(clock(span))}</span></div>`;
  const assign = nameable(s) ? `<button class="btn sm secondary mt-assign" data-mt="assign" data-speaker="${esc(s.id)}" aria-haspopup="menu">${esc(t('meeting.clip.assign'))}${icons.chevronDown}</button>` : '';
  return `<div class="mt-player" data-player="${esc(s.id)}" role="group" aria-label="${esc(t('meeting.clip.label', { name }))}" style="--h:${s.you ? 220 : voiceHue(s)}">
    <p class="mt-clip sel"><span class="mt-clip-at">${esc(clock(c.start))}</span>${esc(c.text)}</p>
    ${status}
    <div class="mt-pbar">
      <button class="icon-btn sm" data-mt="clip-prev" aria-label="${esc(t('meeting.clip.prev'))}" title="${esc(t('meeting.clip.prev'))}" ${i <= 0 ? 'disabled' : ''}>${icons.skipBack}</button>
      <button class="mt-pp" data-mt="clip-play" aria-label="${esc(toggle)}" title="${esc(toggle)}" ${why ? 'disabled' : ''}${busy}>${P.loading ? '<span class="spinner"></span>' : P.playing ? icons.pause : icons.play}</button>
      <button class="icon-btn sm" data-mt="clip-next" aria-label="${esc(t('meeting.clip.next'))}" title="${esc(t('meeting.clip.next'))}" ${i >= clips.length - 1 ? 'disabled' : ''}>${icons.skipForward}</button>
      <span class="mt-pcount" title="${esc(t('meeting.clip.countLong', { i: i + 1, n: clips.length }))}">${esc(t('meeting.clip.count', { i: i + 1, n: clips.length }))}</span>
      ${assign}
    </div>
  </div>`;
}

// Under the user's row: Split into voices once the meeting ended, how a split goes, or why it can't.
function splitHtml() {
  const d = M.data;
  const m = d.mic || {};
  if (d.meeting.removed || !d.speakers.some((s) => s.track === 'mic')) return '';
  const row = (ic, label, hint = '', extra = '', cls = '') =>
    `<div class="mt-split ${cls}"><span class="mt-split-ic" aria-hidden="true">${ic}</span><span class="mt-split-text"><span class="mt-split-label">${label}</span>${hint ? `<span class="mt-split-hint">${hint}</span>` : ''}</span>${extra}</div>`;
  // A cloud service gets the microphone's audio when the user splits it: each action that sends it says so.
  const model = diarizerName();
  const sends = isCloudDiarizer() && model ? t('meeting.split.sends', { model }) : '';
  if (m.state === 'running') return row('<span class="spinner"></span>', `<span aria-live="polite">${esc(progressText('split', m))}</span>`, '', '', 'is-busy');
  if (m.state === 'error') {
    // The recording is gone: asking again gives the same answer, so the row says how to get it back instead.
    if (m.code === 'not_available' && m.reason === 'audio') return row(icons.warning, esc(t('meeting.split.noAudio')), esc(t('meeting.speakers.noAudioHelp')), '', 'is-error');
    // After an update of Voice, a fixed connection or a failed worker, the user can ask again.
    const again = m.code !== 'busy' ? `<button class="link-btn" data-mt="split">${esc(t('meeting.split.again'))}</button>` : '';
    return row(icons.warning, esc(splitError(m)), again ? esc(sends) : '', again, 'is-error');
  }
  if (m.split && m.joined) return `<div class="mt-split"><button class="mt-split-btn" data-mt="unjoin"><span class="mt-split-ic" aria-hidden="true">${icons.people}</span><span class="mt-split-text"><span class="mt-split-label">${esc(t('meeting.split.unjoin'))}</span></span></button></div>`;
  if (m.split) return '';
  if (m.voices === 1) return row(icons.mic, esc(t('meeting.split.one')), '', '', 'is-quiet');
  if (!['done', 'failed'].includes(d.meeting.state)) return row(icons.people, esc(t('meeting.split.action')), esc(t('meeting.split.later')), '', 'is-off');
  const off = M.voice.status !== 'connected' ? `disabled title="${esc(notReadyText() || '')}"` : '';
  const hint = sends ? t('meeting.split.hintSends', { model }) : t('meeting.split.hint');
  return `<div class="mt-split"><button class="mt-split-btn" data-mt="split" ${off}><span class="mt-split-ic" aria-hidden="true">${icons.people}</span><span class="mt-split-text"><span class="mt-split-label">${esc(t('meeting.split.action'))}</span><span class="mt-split-hint">${esc(hint)}</span></span></button></div>`;
}

// The People card's progress words, by kind (diarize: the call, split: the microphone). stage: where a cloud labelling
// stands (the running answer's stage), with the service's name or without it when Voice didn't say which.
const PROGRESS = {
  diarize: {
    starting: () => t('meeting.diarize.starting'),
    percent: (percent) => t('meeting.diarize.running', { percent }),
    uploading: (provider) => (provider ? t('meeting.diarize.stage.uploading', { provider }) : t('meeting.diarize.stage.uploadingPlain')),
    queued: (provider) => (provider ? t('meeting.diarize.stage.queued', { provider }) : t('meeting.diarize.stage.queuedPlain')),
    running: (provider) => (provider ? t('meeting.diarize.stage.running', { provider }) : t('meeting.diarize.stage.runningPlain'))
  },
  split: {
    starting: () => t('meeting.split.starting'),
    percent: (percent) => t('meeting.split.running', { percent }),
    uploading: (provider) => (provider ? t('meeting.split.stage.uploading', { provider }) : t('meeting.split.stage.uploadingPlain')),
    queued: (provider) => (provider ? t('meeting.split.stage.queued', { provider }) : t('meeting.split.stage.queuedPlain')),
    running: (provider) => (provider ? t('meeting.split.stage.running', { provider }) : t('meeting.split.stage.runningPlain'))
  }
};
const STAGES = ['uploading', 'queued', 'running'];

// A labelling's or split's progress (kind: diarize or split): a cloud service's stage without a percentage, which it
// can't measure, or Nemotron's measured percentage. An older Voice with a cloud service names no stage, and its at and
// end measure nothing: at 0 of a known end while it uploads the track (which would read as 0%), the end of the track
// as soon as its job waits in the queue (99%). A cloud service never shows a percentage: at 0 reads as uploading, the
// rest as the service working. At 0 of no end is Rukoo's own wait for Voice's first answer, as for Nemotron.
function progressText(kind, job) {
  const words = PROGRESS[kind];
  const cloud = isCloudDiarizer();
  let stage = STAGES.includes(job.stage) ? job.stage : null;
  if (!stage && cloud && job.end > 0) stage = job.at > 0 ? 'running' : 'uploading';
  else if (!stage && cloud && job.at > 0) stage = 'running';
  if (stage) return words[stage](cloud ? diarizerBrand() : null);
  if (cloud) return words.starting();
  return job.end > 0 ? words.percent(Math.min(99, Math.floor((job.at / job.end) * 100))) : words.starting();
}

// The service Voice's Settings chose for speaker labels can lack an API key, the user's consent to send it audio, or
// settings that work: Voice says which (not_available's reason), and the fix is in Voice's Settings.
const SETUP_REASONS = { key: 'meeting.diarize.needsKey', consent: 'meeting.diarize.needsConsent', config: 'meeting.diarize.needsConfig' };

function splitError(m) {
  if (m.code === 'unknown_command') return t('meeting.split.update');
  if (m.code === 'busy') return t('meeting.split.later');
  if (m.code === 'not_available' && SETUP_REASONS[m.reason]) return t(SETUP_REASONS[m.reason]);
  if (m.code === 'not_available') return m.reason === 'audio' ? t('meeting.split.noAudio') : t('meeting.split.cantRun');
  if (m.code === 'offline' || m.code === 'timeout') return t('meeting.split.offline');
  return t('meeting.split.failed');
}

// Brand names of the speaker labelling services Voice offers, as their makers write them. Voice names pyannoteAI's
// cloud service pyannote (voice/PROTOCOL.md, status.diarization).
const DIARIZERS = { pyannoteai: 'pyannoteAI', pyannote: 'pyannoteAI', nemotron: 'Nemotron', sortformer: 'Sortformer' };
// The services that label on this computer. Any other gets the meeting's audio, so a service Rukoo doesn't know yet
// counts as one that does, and the People card says what it sends.
const LOCAL_DIARIZERS = new Set(['nemotron', 'sortformer']);

const diarizerProvider = (dz) => (dz && typeof dz.provider === 'string' && dz.provider.trim() ? dz.provider.trim() : null);

// The service's name alone, for the progress: "pyannoteAI". null when Voice didn't say.
function diarizerBrand(dz = M.voice.diarization) {
  const provider = diarizerProvider(dz);
  return provider ? DIARIZERS[provider.toLowerCase()] || provider : null;
}

// Whether the speaker labelling Voice's Settings chose sends the audio to a service outside this computer.
function isCloudDiarizer(dz = M.voice.diarization) {
  const provider = diarizerProvider(dz);
  return Boolean(provider && !LOCAL_DIARIZERS.has(provider.toLowerCase()));
}

// The speaker labelling Voice's Settings chose, in a few words for the People card: "pyannoteAI · precision-3", or
// only the service when its model name just repeats it ("Nemotron" for nemotron-3-diarization). null when Voice
// didn't say.
function diarizerName(dz = M.voice.diarization) {
  const provider = diarizerProvider(dz);
  if (!provider) return null;
  const brand = diarizerBrand(dz);
  const model = typeof dz.model === 'string' ? dz.model.trim() : '';
  if (!model || model.toLowerCase().startsWith(provider.toLowerCase())) return brand;
  return `${brand} · ${model}`;
}
const diarizerKey = (v) => (v && v.diarization ? `${v.diarization.provider}|${v.diarization.model}|${v.diarization.ready}` : '');

// Under the call's voices once the meeting ended: Identify speakers, or Re-identify speakers with the model Voice's
// Settings chose now, how a labelling goes, or why it can't. Absent for a meeting that recorded no call.
function diarizeCallHtml() {
  const d = M.data;
  if (!d || d.meeting.removed || !(d.meeting.tracks || []).includes('call')) return '';
  const c = d.call || { state: 'none', voices: null };
  // Without Voice nothing can run: the buttons wait for it and say why.
  const off = M.voice.status !== 'connected' ? ` disabled title="${esc(notReadyText() || '')}"` : '';
  const row = (ic, label, hint = '', extra = '', cls = '') =>
    `<div class="mt-callrow ${cls}" tabindex="-1"><span class="mt-split-ic" aria-hidden="true">${ic}</span><span class="mt-split-text"><span class="mt-split-label">${label}</span>${hint ? `<span class="mt-split-hint">${hint}</span>` : ''}</span>${extra}</div>`;
  const button = (ic, label, hint) =>
    `<div class="mt-callrow" tabindex="-1"><button class="mt-split-btn" data-mt="diarize-call"${off}><span class="mt-split-ic" aria-hidden="true">${ic}</span><span class="mt-split-text"><span class="mt-split-label">${esc(label)}</span><span class="mt-split-hint">${esc(hint)}</span></span></button></div>`;
  const finished = ['done', 'failed'].includes(d.meeting.state);
  if (c.state === 'running') return row('<span class="spinner"></span>', `<span aria-live="polite">${esc(progressText('diarize', c))}</span>`, '', '', 'is-busy');
  // An older Voice has no speakers.diarize and its status names no labelling: nothing here can run until an update.
  if (M.voice.status === 'connected' && !M.voice.diarization && finished) return row(icons.info, esc(t('meeting.diarize.update')), '', '', 'is-quiet');
  const model = diarizerName();
  const cloud = isCloudDiarizer() && Boolean(model);
  // A cloud service gets the call's audio: every action that starts it says so, retries included.
  const sends = cloud ? t('meeting.diarize.sends', { model }) : '';
  if (c.state === 'error') {
    // The recording is gone: asking again gives the same answer, so the row says how to get it back instead.
    if (c.code === 'not_available' && c.reason === 'audio') return row(icons.warning, esc(t('meeting.diarize.noAudio')), esc(t('meeting.speakers.noAudioHelp')), '', 'is-error');
    // After an update of Voice, a change in its Settings, a fixed connection or a failed worker, the user can ask again.
    const again = c.code !== 'busy' ? `<button class="link-btn" data-mt="diarize-call"${off}>${esc(t('meeting.diarize.again'))}</button>` : '';
    return row(icons.warning, esc(diarizeError(c)), again ? esc(sends) : '', again, 'is-error');
  }
  if (!finished) return row(icons.people, esc(t('meeting.diarize.action')), esc(t('meeting.diarize.later')), '', 'is-off');
  const call = d.speakers.filter((s) => s.track !== 'mic');
  const setUp = model && M.voice.diarization.ready === false;
  const setUpHint = () => (cloud ? t('meeting.diarize.setUpSends', { model }) : t('meeting.diarize.setUp', { model }));
  if (call.length > 1 || (c.voices || 0) > 1) {
    // A new run numbers the voices anew: say what changes and what stays.
    const hint = setUp ? setUpHint() : cloud ? t('meeting.diarize.reidentifySends', { model }) : model ? t('meeting.diarize.reidentifyUses', { model }) : t('meeting.diarize.reidentifyHint');
    return button(icons.sync, t('meeting.diarize.reidentify'), hint);
  }
  if (c.voices === 1) {
    const title = model ? ` title="${esc(t('meeting.diarize.againWith', { model }))}"` : '';
    return row(icons.people, esc(t('meeting.diarize.one')), esc(sends), `<button class="link-btn" data-mt="diarize-call"${off || title}>${esc(t('meeting.diarize.runAgain'))}</button>`, 'is-quiet');
  }
  const hint = setUp ? setUpHint() : cloud ? sends : model ? t('meeting.diarize.uses', { model }) : t('meeting.diarize.hint');
  return button(icons.people, t('meeting.diarize.action'), hint);
}

function diarizeError(c) {
  if (c.code === 'unknown_command') return t('meeting.diarize.update');
  if (c.code === 'busy') return t('meeting.diarize.busy');
  if (c.code === 'not_found') return t('meeting.diarize.notFound');
  if (c.code === 'not_available' && SETUP_REASONS[c.reason]) return t(SETUP_REASONS[c.reason]);
  if (c.code === 'not_available') return c.reason === 'audio' ? t('meeting.diarize.noAudio') : t('meeting.diarize.cantRun');
  if (c.code === 'offline' || c.code === 'timeout') return t('meeting.diarize.offline');
  return t('meeting.diarize.failed');
}

// ---------- the player ----------

// The passage being heard is marked in the transcript, and comes into view when the clip changes.
function markClip() {
  const list = $('.meeting .mt-transcript');
  if (!list) return;
  const s = P.open && speakerOf(P.open);
  const c = s ? clipsOf(s)[P.clip] : null;
  for (const row of list.querySelectorAll('.mt-passage.is-clip')) if (!c || row.dataset.id !== c.passage) row.classList.remove('is-clip', 'is-playing');
  if (!c) {
    P.shown = null;
    return;
  }
  const row = list.querySelector(`[data-key="p:${CSS.escape(c.passage)}"]`);
  if (!row) return;
  row.classList.add('is-clip');
  row.classList.toggle('is-playing', P.playing);
  if (P.shown !== c.passage) {
    P.shown = c.passage;
    const sc = scroller();
    if (sc) {
      const top = row.offsetTop - sc.offsetTop;
      if (top < sc.scrollTop || top + row.offsetHeight > sc.scrollTop + sc.clientHeight) sc.scrollTop = Math.max(0, top - sc.clientHeight / 3);
    }
  }
}

// The progress bar and time of the open clip, from the audio element.
function clipProgress() {
  const el = $('.meeting .mt-player');
  const s = P.open && speakerOf(P.open);
  const c = s ? clipsOf(s)[P.clip] : null;
  if (!el || !c) return;
  const span = (c.end - c.start) / 1000;
  const a = P.audio;
  const here = a && P.key === clipKey(c) && P.piece;
  // A clip that plays in pieces counts from its own start.
  const before = here ? (P.piece.start - c.start) / 1000 : 0;
  const last = here && !P.piece.more;
  const pos = here ? (a.ended && last ? span : Math.min(span, before + (a.ended ? (P.piece.end - P.piece.start) / 1000 : a.currentTime || 0))) : 0;
  const fill = el.querySelector('.mt-fill');
  const time = el.querySelector('.mt-ptime');
  if (fill) fill.style.width = `${span ? (pos / span) * 100 : 0}%`;
  if (time) time.textContent = `${clock(pos * 1000)} / ${clock(span * 1000)}`;
}

function followClip() {
  cancelAnimationFrame(P.raf);
  const step = () => {
    clipProgress();
    if (P.playing) P.raf = requestAnimationFrame(step);
  };
  P.raf = requestAnimationFrame(step);
}

function audioElement() {
  if (P.audio) return P.audio;
  const a = new Audio();
  a.preload = 'auto';
  // In the page, hidden and without controls, so the window's audio is one element anyone can find.
  a.hidden = true;
  a.className = 'mt-clip-audio';
  document.body.append(a);
  a.addEventListener('ended', () => {
    // The clip plays on with its next piece, fetched while this one played or loading now.
    const s = P.open && speakerOf(P.open);
    const c = s ? clipsOf(s)[P.clip] : null;
    if (M.data && c && P.piece && P.key === clipKey(c) && P.piece.more && P.playing) {
      playPiece(M.data, s, c, P.piece.end, P.token);
      return;
    }
    P.playing = false;
    cancelAnimationFrame(P.raf);
    renderPeople();
  });
  P.audio = a;
  return a;
}

// Stops what plays and forgets an answer still on its way; the clip stays where it is.
function stopClip() {
  P.token += 1;
  if (P.audio) P.audio.pause();
  P.playing = false;
  P.loading = false;
  cancelAnimationFrame(P.raf);
}

function openPlayer(id, play = false) {
  stopClip();
  P.open = id;
  P.clip = 0;
  P.error = null;
  P.key = null;
  renderPeople();
  if (play) playClip();
}

function closePlayer() {
  stopClip();
  P.open = null;
  P.error = null;
  renderPeople();
}

function stepClip(delta) {
  const s = P.open && speakerOf(P.open);
  const clips = s ? clipsOf(s) : [];
  const next = Math.max(0, Math.min(clips.length - 1, P.clip + delta));
  if (next === P.clip) return;
  const going = P.playing || P.loading;
  stopClip();
  P.clip = next;
  P.error = null;
  renderPeople();
  if (going) playClip();
}

function toggleClip() {
  if (P.playing || P.loading) {
    stopClip();
    return renderPeople();
  }
  return playClip();
}

// Plays the open clip: Voice cuts a WAV of the meeting's audio for its stretch (meetingClip in main.js), which plays
// in the window. A clip played before plays from memory; a paused one goes on where it stopped.
async function playClip() {
  const d = M.data;
  const s = P.open && speakerOf(P.open);
  if (!d || !s || playBlock()) return;
  const c = clipsOf(s)[P.clip];
  if (!c) return;
  const token = (P.token += 1);
  P.error = null;
  const a = audioElement();
  const here = P.key === clipKey(c) && P.piece;
  if (here && !a.ended) return playPiece(d, s, c, null, token);
  // Paused between two pieces it goes on with the next one; once it played to the end, from the start.
  return playPiece(d, s, c, here && P.piece.more ? P.piece.end : c.start, token);
}

// Plays clip c of voice s from `from` (meeting ms) to its end, or, with from null, goes on with the piece the audio
// element holds. Audio that comes back from the bucket comes in pieces that end where a recorded segment ends: the
// first plays once its segment is here, and the next is fetched while it plays.
async function playPiece(d, s, c, from, token) {
  const a = audioElement();
  if (from !== null) {
    let got = P.urls.get(`${d.meeting.id}|${from}|${c.end}`);
    if (!got) {
      P.loading = true;
      renderPeople();
      try {
        got = await clipPiece(d, from, c.end, true);
      } catch (err) {
        if (token !== P.token) return;
        P.loading = false;
        P.playing = false;
        // Audio that only the bucket has can't come while Voice can't reach it.
        P.error = inBucket() && ['not_available', 'failed', 'timeout'].includes(err && err.voice) ? t('meeting.clip.inBucket') : voiceError(err);
        return renderPeople();
      }
      if (token !== P.token) return;
      if (!got) {
        P.loading = false;
        P.playing = false;
        P.error = t('meeting.clip.failed');
        return renderPeople();
      }
    }
    // A recording can have started while the clip loaded.
    if (playBlock()) {
      P.loading = false;
      P.playing = false;
      return renderPeople();
    }
    a.src = got.url;
    P.key = clipKey(c);
    P.piece = { start: from, end: got.end, more: got.more };
  }
  // Loading until play() settles, also from memory: a recording that starts meanwhile stops it (setVoice).
  P.loading = true;
  try {
    await a.play();
  } catch (_) {
    if (token !== P.token) return;
    P.loading = false;
    P.playing = false;
    P.error = t('meeting.clip.failed');
    return renderPeople();
  }
  if (token !== P.token || playBlock()) {
    a.pause();
    if (token === P.token) {
      P.loading = false;
      P.playing = false;
      renderPeople();
    }
    return;
  }
  P.loading = false;
  P.playing = true;
  renderPeople();
  followClip();
  // The rest of the clip comes first, then the clips that may come next.
  const rest = P.piece.more ? clipPiece(d, P.piece.end, c.end, true).catch(() => null) : Promise.resolve();
  rest.then(() => fetchAhead(s));
}

// Stretches on their way from Voice, by key and piece, so the piece fetched ahead and the same piece asked for when it
// is due are one request.
const coming = new Map();

// A stretch of the meeting's audio from start to end as {url, end, more}, from memory or from Voice: with piece, Voice
// may end it at a segment boundary while the rest still comes from the bucket, end says where and more that the rest
// follows. null when Voice sent something that isn't a WAV.
function clipPiece(d, start, end, piece) {
  const key = `${d.meeting.id}|${start}|${end}`;
  if (P.urls.has(key)) return Promise.resolve(P.urls.get(key));
  const asking = `${key}|${piece}`;
  if (coming.has(asking)) return coming.get(asking);
  const p = api('meetingClip', d.meeting.id, start, end, piece)
    .then((r) => {
      const url = r && typeof r.url === 'string' && r.url.startsWith('data:audio/wav;base64,') ? r.url : null;
      if (!url) return null;
      // more: Voice ended the piece where a segment ends and audio follows. Without it the stretch ends here, also
      // when the recording ends before end.
      const ended = Number.isInteger(r.end) && r.end > start && r.end <= end ? r.end : end;
      const got = { url, end: ended, more: r.more === true && ended < end };
      if (M.data && M.data.meeting.id === d.meeting.id) {
        P.urls.set(key, got);
        while (P.urls.size > CLIP_CACHE) P.urls.delete(P.urls.keys().next().value);
      }
      return got;
    })
    .finally(() => coming.delete(asking));
  coming.set(asking, p);
  return p;
}

// While a clip plays, the ones that may come next are fetched whole: the voice's next passage and the first passage of
// the next voice without a name, where Assign and Hear each voice go. Voice fetches audio that only the bucket has on
// the way, so the next clip starts at once. One at a time, behind what the user asked for.
async function fetchAhead(s) {
  const d = M.data;
  if (!d || !s || playBlock()) return;
  const next = clipsOf(s)[P.clip + 1];
  const other = nextUnnamed(s.id);
  const wanted = [next, other ? clipsOf(other)[0] : null].filter(Boolean);
  for (const c of wanted) {
    if (P.urls.has(clipKey(c))) continue;
    try {
      await clipPiece(d, c.start, c.end, false);
    } catch (_) {
      // The clip loads when it is played.
    }
    if (M.data !== d || playBlock()) return;
  }
}

// After Assign: the player moves to the next voice without a name that has something to hear.
function nextUnnamed(after) {
  const list = (M.data ? M.data.speakers : []).filter((s) => nameable(s) && clipsOf(s).length);
  const i = list.findIndex((s) => s.id === after);
  return [...list.slice(i + 1), ...list.slice(0, Math.max(0, i))].find((s) => !s.name && s.id !== after) || null;
}

function hearEach() {
  const first = (M.data ? M.data.speakers : []).find((s) => nameable(s) && !s.name && clipsOf(s).length);
  if (first) openPlayer(first.id, true);
}

// ---------- naming ----------

// The user's row, after a split: show the microphone as one voice again.
function youMenu(btn) {
  showMenu(btn, [{ label: t('meeting.split.join'), icon: 'mic', action: () => joinMic(true) }], { align: 'left' });
}

function speakerMenu(btn, { advance = false } = {}) {
  const d = M.data;
  const s = d && d.speakers.find((x) => x.id === btn.dataset.speaker);
  if (!s) return;
  const event = d.event && !d.event.missing ? d.event : null;
  // A guest another voice already has says so, and main lists it after the free ones. It stays a choice: one person
  // can sound like two voices.
  const taker = (c) => (Array.isArray(c.takenBy) && c.takenBy.length ? d.speakers.find((x) => x.id === c.takenBy[0]) || null : null);
  const options = (s.suggestions || []).map((c) => ({
    label: c.name || c.address,
    sub: taker(c) ? t('meeting.speakers.taken', { name: speakerName(taker(c)) }) : c.name && c.address ? c.address : '',
    checked: Boolean(s.name) && s.name === (c.name || c.address) && (s.address || '') === (c.address || ''),
    action: () => setSpeaker(s.id, { name: c.name || c.address, address: c.address || '' }, { advance })
  }));
  // Someone else at the microphone can turn out to be the user: Voice took the voice that spoke longest.
  const me = s.track === 'mic' ? [{ label: t('meeting.split.thisIsMe'), icon: 'mic', action: () => setYou(s.id) }, { separator: true }] : [];
  showMenu(
    btn,
    [
      ...me,
      options.length ? { heading: event ? t('meeting.speakers.fromEvent', { title: event.title || t('calendar.event.noTitle') }) : t('meeting.speakers.guests') } : null,
      ...options,
      options.length ? { separator: true } : null,
      { label: t('meeting.speakers.someoneElse'), icon: 'edit', action: () => nameSpeaker(s, { advance }) },
      s.name ? { label: t('meeting.speakers.clear', { label: speakerLabel({ ...s, name: null }) }), icon: 'undo', action: () => setSpeaker(s.id, null) } : null
    ],
    { align: advance ? 'right' : 'left' }
  );
}

async function nameSpeaker(s, opts = {}) {
  const value = await promptDialog(t('meeting.speakers.nameTitle', { label: speakerLabel({ ...s, name: null }) }), s.name || '', { placeholder: t('meeting.speakers.namePlaceholder') });
  if (typeof value !== 'string' || !value.trim()) return;
  setSpeaker(s.id, { name: value.trim(), address: '' }, opts);
}

// advance: the name came from the player's Assign, which then moves on to the next voice without a name.
async function setSpeaker(speakerId, value, { advance = false } = {}) {
  if (!M.data) return;
  const id = M.data.meeting.id;
  try {
    const speakers = await api('meetingSetSpeaker', id, speakerId, value);
    if (!M.data || M.data.meeting.id !== id || !Array.isArray(speakers)) return;
    M.data.speakers = speakers;
    if (advance && value && P.open === speakerId) {
      const next = nextUnnamed(speakerId);
      stopClip();
      P.open = next ? next.id : null;
      P.clip = 0;
      P.error = null;
      P.key = null;
    }
    renderPeople();
    renderTranscript(true);
    if (advance && P.open) $(`.meeting .mt-player[data-player="${CSS.escape(P.open)}"] [data-mt="clip-play"]`)?.focus({ preventScroll: true });
  } catch (err) {
    toast(voiceError(err), 5000);
  }
}

// ---------- the microphone's voices ----------

async function splitMic() {
  if (!M.data) return;
  const id = M.data.meeting.id;
  try {
    const mic = await api('meetingSplitMic', id);
    if (mic && M.data && M.data.meeting.id === id) {
      M.data.mic = mic;
      renderPeople();
    }
  } catch (err) {
    toast(voiceError(err), 6000);
  }
}

// Identify speakers, Re-identify speakers and Run again: Voice labels the call's voices with the model its Settings
// chose now, also over labels the call already has (force). Main answers with the call's state at once; the voices and
// passages Voice changes come as deltas.
async function diarizeCall() {
  if (!M.data) return;
  const id = M.data.meeting.id;
  try {
    const call = await api('meetingDiarize', id, 'call', true);
    if (call && M.data && M.data.meeting.id === id) {
      M.data.call = call;
      renderPeople();
    }
  } catch (err) {
    toast(voiceError(err), 6000);
  }
}

// Main answers with the microphone's state; the meeting comes again with its voices and passages (micView).
async function micCall(method, ...args) {
  if (!M.data) return;
  const id = M.data.meeting.id;
  try {
    await api(method, id, ...args);
    if (M.data && M.data.meeting.id === id) await fetchMeeting(id);
  } catch (err) {
    toast(voiceError(err), 5000);
  }
}
const setYou = (speakerId) => micCall('meetingSetYou', speakerId);
const joinMic = (joined) => micCall('meetingJoinMic', joined);

// ---------- the calendar event ----------

function renderEvent() {
  const box = $('.meeting .mt-event-box');
  const d = M.data;
  if (!box || !d) return;
  const ev = d.event;
  const change = d.meeting.removed ? '' : `<button class="btn sm secondary" data-mt="event" aria-haspopup="menu">${esc(t(ev ? 'meeting.event.change' : 'meeting.event.link'))}</button>`;
  let main;
  if (!ev) main = `<div class="mt-quiet">${esc(t('meeting.event.none'))}</div>`;
  else if (ev.missing) main = `<div class="mt-quiet">${esc(t('meeting.event.missing'))}</div>`;
  else main = `<button class="mt-event-title" data-mt="open-event" title="${esc(t('meeting.event.open'))}">${esc(ev.title || t('calendar.event.noTitle'))}</button><div class="mt-event-when">${esc(eventWhen(ev))}</div>`;
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.mt : null;
  box.innerHTML = `<span class="mt-event-ic">${icons.calendar}</span><div class="mt-event-text">${main}</div>${change}`;
  if (focused) box.querySelector(`[data-mt="${focused}"]`)?.focus();
}

async function eventMenu(btn) {
  const d = M.data;
  if (!d) return;
  const id = d.meeting.id;
  let found = { events: [], failed: [] };
  try {
    found = await api('meetingEvents', id);
  } catch (_) {
    // The menu says nothing fits; Unlink still works.
  }
  if (!M.data || M.data.meeting.id !== id || !btn.isConnected) return;
  const currentId = d.meeting.eventId;
  const events = (found.events || []).map((e) => ({
    label: e.title || t('calendar.event.noTitle'),
    sub: eventWhen(e),
    checked: e.id === currentId,
    action: () => setEvent(e.id)
  }));
  showMenu(
    btn,
    [
      { heading: t('meeting.event.around') },
      ...(events.length ? events : [{ label: t('meeting.event.noneFound'), disabled: true, action: () => {} }]),
      (found.failed || []).length ? { label: t('meeting.event.someFailed'), disabled: true, action: () => {} } : null,
      currentId ? { separator: true } : null,
      currentId ? { label: t('meeting.event.unlink'), icon: 'close', action: () => setEvent(null) } : null
    ],
    { align: 'right' }
  );
}

async function setEvent(eventId) {
  if (!M.data) return;
  const id = M.data.meeting.id;
  try {
    await api('meetingSetEvent', id, eventId);
    // The meeting's delta follows with the new event; fetch now so the card and the names change together.
    if (M.data && M.data.meeting.id === id) await fetchMeeting(id);
  } catch (err) {
    toast(voiceError(err), 5000);
  }
}

// ---------- notes ----------

// The notes editor saves a moment after typing stops and when it loses focus, with the revision it started from.
// queued holds texts waiting while another save runs, by meeting: captured when the save was asked for, so opening
// another meeting meanwhile can't lose what was typed in the one before.
// blocked holds oversized drafts for the current session; they leave the saved copy untouched.
let notesEditor = null;
let notesMenu = null;
const N = { id: null, rev: 0, dirty: false, saving: false, queued: new Map(), blocked: new Map(), timer: null };

function fillNotes(d) {
  const area = $('.meeting .mt-notes-input');
  if (!area) return;
  N.id = d.meeting.id;
  N.rev = d.notes ? d.notes.rev : 0;
  N.dirty = false;
  const blocked = N.blocked.get(N.id);
  area.innerHTML = markdownToNotes(blocked ?? (d.notes ? d.notes.text : ''));
  area.contentEditable = "true";
  notesStatus(blocked !== undefined ? t('meeting.notes.tooLong') : d.notes && d.notes.updatedAt ? t('meeting.notes.saved') : '', blocked !== undefined);
  renderNotesOther();
}

// Notes another computer changed at the same time as these: the newer text is the notes, and the other waits here until
// the user uses it or lets it go.
function renderNotesOther() {
  const box = $('.meeting .mt-notes-other');
  if (!box) return;
  const o = M.data && M.data.notesOther;
  box.hidden = !o;
  if (!o) {
    box.innerHTML = '';
    return;
  }
  const time = o.at ? new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(o.at)) : '';
  const text = o.replaced
    ? t('meeting.notes.otherReplaced', { time })
    : o.mine
      ? t('meeting.notes.otherMine', { time })
      : t('meeting.notes.otherTheirs', { device: o.device || t('meeting.notes.otherDevice'), time });
  const open = box.dataset.open === '1';
  // Drawn again, the bar keeps the keyboard on the button it was on.
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.mt : null;
  box.innerHTML = `<p class="mt-notes-other-text">${esc(text)}</p>
    <div class="mt-notes-other-actions">
      <button class="btn sm" data-mt="notes-other-show" aria-expanded="${open}">${esc(t(open ? 'meeting.notes.otherHide' : 'meeting.notes.otherShow'))}</button>
      <button class="btn sm" data-mt="notes-other-use">${esc(t('meeting.notes.otherUse'))}</button>
      <button class="btn sm ghost" data-mt="notes-other-dismiss">${esc(t('meeting.notes.otherDismiss'))}</button>
    </div>
    ${open ? `<div class="mt-notes-other-preview editor">${markdownToNotes(o.text)}</div>` : ''}`;
  if (focused) box.querySelector(`[data-mt="${focused}"]`)?.focus();
}

async function notesOther(action) {
  const id = M.data && M.data.meeting.id;
  if (!id) return;
  const box = $('.meeting .mt-notes-other');
  if (action === 'show') {
    if (box) box.dataset.open = box.dataset.open === '1' ? '' : '1';
    renderNotesOther();
    return;
  }
  // Writing here goes out first, so the choice is made about the notes as they are.
  await saveNotes();
  try {
    await api('meetingNotesOther', id, action);
    if (box) box.dataset.open = '';
  } catch (_) {
    notesStatus(t('meeting.notes.failed'), true);
  }
}

function notesStatus(text, error = false) {
  const el = $('.meeting .mt-notes-status');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('error', error);
}

function notesTyped() {
  N.blocked.delete(N.id);
  N.dirty = true;
  notesStatus('');
  clearTimeout(N.timer);
  N.timer = setTimeout(saveNotes, NOTES_WAIT);
}

// Notes from main: another save, notes from another computer, or what main kept when the view opened. Text being
// written stays.
function notesArrived(notes, other) {
  if (!M.data) return;
  M.data.notes = notes;
  if (other !== undefined) {
    M.data.notesOther = other;
    renderNotesOther();
  }
  const area = $('.meeting .mt-notes-input');
  if (!area || N.id !== M.data.meeting.id || N.dirty || N.saving || N.blocked.has(N.id) || document.activeElement === area) return;
  if (notes.rev !== N.rev) {
    N.rev = notes.rev;
    area.innerHTML = markdownToNotes(notes.text);
  }
}

async function saveNotes() {
  clearTimeout(N.timer);
  if (!N.dirty || !N.id) return;
  const area = $('.meeting .mt-notes-input');
  if (!area || $('.meeting')?.dataset.id !== N.id) return;
  N.dirty = false;
  N.queued.set(N.id, { text: notesToMarkdown(area), rev: N.rev });
  if (!N.saving) await drainNotes();
}

// Saves the queued texts one at a time. A conflict is a save of this editor's own that crossed this one, because only
// this editor writes a meeting's notes: it saves over it with the revision main has now.
async function drainNotes() {
  N.saving = true;
  try {
    while (N.queued.size) {
      const [id, job] = N.queued.entries().next().value;
      N.queued.delete(id);
      if (N.id === id) notesStatus(t('meeting.notes.saving'));
      try {
        let res = await api('meetingSaveNotes', id, job.text, job.rev);
        if (res && res.conflict) res = await api('meetingSaveNotes', id, job.text, res.rev);
        if (res && res.tooLong) {
          // Keep this draft in memory for returning to the meeting. A permanent limit
          // failure must not retry forever or hold up another meeting's notes.
          if (!N.queued.has(id)) N.blocked.set(id, job.text);
          if (N.id === id && !N.dirty && !N.queued.has(id)) notesStatus(t('meeting.notes.tooLong'), true);
          continue;
        }
        if (res && !res.conflict) {
          N.blocked.delete(id);
          // A newer text queued meanwhile goes out with the revision this save made.
          const next = N.queued.get(id);
          if (next) next.rev = res.rev;
          if (N.id === id) N.rev = res.rev;
          if (M.data && M.data.meeting.id === id) M.data.notes = { text: job.text, rev: res.rev, updatedAt: Date.now() };
        }
        if (N.id === id) notesStatus(N.dirty || N.queued.has(id) ? '' : t('meeting.notes.saved'));
      } catch (_) {
        if (M.deleted.has(id)) continue;
        // Kept for the next try, unless something newer for that meeting is queued already.
        if (!N.queued.has(id)) N.queued.set(id, job);
        if (N.id === id) notesStatus(t('meeting.notes.failed'), true);
        clearTimeout(N.timer);
        N.timer = setTimeout(retryNotes, NOTES_WAIT);
        return;
      }
    }
  } finally {
    N.saving = false;
  }
  if (N.dirty && N.id) N.timer = setTimeout(saveNotes, NOTES_WAIT);
}

function retryNotes() {
  if (N.saving) return;
  if (N.dirty) saveNotes();
  else if (N.queued.size) drainNotes();
}

// Leaving the meeting or the view: what was typed goes out now.
function flushNotes() {
  if (N.dirty) saveNotes();
}

// ---------- events in the view ----------

async function onClick(e) {
  const b = e.target.closest('[data-mt], [data-mt-tab]');
  if (!b || b.disabled) return;
  if (b.dataset.mtTab) {
    M.tab = b.dataset.mtTab;
    setSegmented(b.closest('.segmented'), M.tab);
    $('.meeting').dataset.tab = M.tab;
    return;
  }
  const d = M.data;
  const id = d && d.meeting.id;
  switch (b.dataset.mt) {
    case 'notes-other-show':
      return notesOther('show');
    case 'notes-other-use':
      return notesOther('use');
    case 'notes-other-dismiss':
      return notesOther('dismiss');
    case 'rename':
      return beginRename(id);
    case 'more':
      return meetingMenu(b, id);
    case 'record':
      return record();
    case 'record-menu':
      return recordMenu(b);
    case 'voice-get':
      return getVoice();
    case 'voice-check':
      return checkAgain();
    case 'voice-updates':
      return updatesCheck();
    case 'screen':
      return monitorMenu(b);
    case 'show-frames':
      M.showFrames = !M.showFrames;
      localStorage.setItem('rukoo.meeting.showFrames', M.showFrames ? '1' : '0');
      b.setAttribute('aria-checked', String(M.showFrames));
      b.querySelector('.switch')?.classList.toggle('on', M.showFrames);
      return renderTranscript(true);
    case 'frame-group': {
      const row = b.closest('.mt-frame');
      const id = row.dataset.id;
      if (M.groupOpen.has(id)) M.groupOpen.delete(id);
      else M.groupOpen.add(id);
      row.querySelector('.mt-frame-strip').hidden = !M.groupOpen.has(id);
      b.setAttribute('aria-expanded', String(M.groupOpen.has(id)));
      return;
    }
    case 'frame':
      return toggleFrame(b.closest('.mt-frame'));
    case 'jump': {
      const sc = scroller();
      if (sc) sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' });
      b.hidden = true;
      return;
    }
    case 'speaker':
      return speakerMenu(b);
    case 'you-menu':
      return youMenu(b);
    case 'hear':
      return P.open === b.dataset.speaker ? closePlayer() : openPlayer(b.dataset.speaker, !playBlock());
    case 'hear-each':
      return hearEach();
    case 'clip-play':
      return toggleClip();
    case 'clip-prev':
      return stepClip(-1);
    case 'clip-next':
      return stepClip(1);
    case 'assign':
      return speakerMenu(b, { advance: true });
    case 'split':
      return splitMic();
    case 'diarize-call':
      return diarizeCall();
    case 'unjoin':
      return joinMic(false);
    case 'event':
      return eventMenu(b);
    case 'open-event':
      if (d && d.event && !d.event.missing) ctx.openCalendarEvent(d.event.id, d.event.start);
      return;
    case 'edit-save':
      return closeEditor(true);
    case 'edit-cancel':
      return closeEditor(false);
    case 'retry':
      return retryMeeting(id);
    case 'mark':
      return command(() => api('meetingMark', id, null), () => toast(t('meeting.actions.marked', { time: clock(elapsed(d.meeting) || 0) })));
    case 'pause':
      return command(() => api('meetingPause', id));
    case 'resume':
      return command(() => api('meetingResume', id));
    case 'stop':
      // Two steps, as on Voice's pill: a meeting can't be recorded again.
      if (M.confirmStop !== id) {
        M.confirmStop = id;
        renderHead();
        setTimeout(() => {
          if (M.confirmStop !== id) return;
          M.confirmStop = null;
          renderHead();
        }, STOP_CONFIRM_MS);
        return;
      }
      M.confirmStop = null;
      renderHead();
      return command(() => api('meetingStop', id));
  }
}

async function command(run, done = null) {
  try {
    await run();
    if (done) done();
  } catch (err) {
    toast(voiceError(err), 6000);
  }
}

// The transcript is one tab stop: arrows move between its lines, Enter corrects a passage. In the editor Enter saves
// and Escape cancels.
function onViewKey(e) {
  if (e.target.matches('.mt-title-input')) {
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finishRename(e.key === 'Enter');
    }
    return;
  }
  // In a voice's player: Space plays and pauses, Left and Right pick the clip, Escape closes it. On the play button
  // itself Space presses it, as on any button.
  if (P.open && e.target.closest && e.target.closest('.mt-player, .mt-play')) {
    const own = e.target.matches('[data-mt="clip-play"], [data-mt="hear"]');
    if (e.key === ' ' && !own) {
      e.preventDefault();
      return toggleClip();
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      return stepClip(e.key === 'ArrowLeft' ? -1 : 1);
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      const id = P.open;
      closePlayer();
      $(`.meeting [data-mt="hear"][data-speaker="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
      return;
    }
  }
  if (e.target.closest('button')) return;
  // An opened frame's text scrolls by itself once a screen full of it overflows: its keys stay with it.
  if (e.target.closest('.mt-frame-full')) return;
  if (e.target.matches && e.target.matches('.mt-edit')) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeEditor(false);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      closeEditor(true);
    }
    return;
  }
  const list = e.target.closest && e.target.closest('.mt-transcript');
  if (!list) return;
  const rows = [...list.children];
  if (!rows.length) return;
  const at = rows.indexOf(e.target.closest('.mt-row'));
  let next = null;
  if (e.key === 'ArrowDown') next = rows[Math.min(rows.length - 1, at + 1)];
  else if (e.key === 'ArrowUp') next = rows[Math.max(0, at < 0 ? rows.length - 1 : at - 1)];
  else if (e.key === 'Home') next = rows[0];
  else if (e.key === 'End') next = rows[rows.length - 1];
  else if ((e.key === 'Enter' || e.key === ' ') && at >= 0 && rows[at].classList.contains('mt-frame')) {
    // A frame opens and closes; its text can then be selected and copied.
    e.preventDefault();
    return toggleFrame(rows[at]);
  } else if ((e.key === 'Enter' || e.key === 'F2') && at >= 0) {
    e.preventDefault();
    return editPassage(rows[at]);
  }
  if (!next) return;
  e.preventDefault();
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
}

// ---------- sidebar ----------

// Only once the window has its accounts: before that app.js has no sidebar to draw.
function redrawSide() {
  if (ctx && ctx.S && ctx.S.data && ctx.S.data.accounts.length && document.querySelector('.sidebar-main')) ctx.renderSidebar();
}

let sideTimer = null;
function renderSideSoon() {
  clearTimeout(sideTimer);
  sideTimer = setTimeout(redrawSide, 0);
}

// "Record a meeting", then the meetings by day. In the rail a meeting shows as its day of the month. While Rukoo
// can't record, Record is disabled; under it a line says why and, where there is one, offers the next step
// (voiceSteps): get or update Voice, or check for a newer Rukoo.
export function sidebarHtml() {
  const why = notReadyText();
  const short = recordWhy();
  const off = why ? 'is-off' : '';
  const busy = why || M.starting ? 'disabled' : '';
  // The main part records with Voice's default; the arrow chooses what to record of the screen first.
  const record = `<div class="mt-record-split is-side"><button class="btn compose-btn mt-record-btn ${off}" data-mt-side="record" title="${esc(short || why || t('meeting.actions.record'))}" ${busy}>${icons.record}<span>${esc(t('meeting.actions.record'))}</span></button>${recordMoreHtml(`btn compose-btn ${off}`, 'data-mt-side="record-menu"', busy)}</div>`;
  const step = short ? voiceSteps(M.voice, window.mail.platform).find((s) => s.action !== 'check') : null;
  const stepBusy = step && step.action === 'updates' && M.updating;
  const next = step ? `<button class="link-btn" data-mt-side="voice-${step.action}" ${stepBusy ? 'aria-busy="true" aria-disabled="true"' : ''}>${stepBusy ? '<span class="spinner" aria-hidden="true"></span>' : icons[step.icon]}<span>${esc(t(step.key))}</span></button>` : '';  const note = short ? `<div class="mt-record-why"><span>${esc(short)}</span>${next}</div>` : '';
  let lastGroup = null;
  const rows = M.list
    .map((m) => {
      const group = Number.isFinite(m.startedAt) ? groupLabel(m.startedAt) : '';
      const head = group !== lastGroup ? `<div class="nav-section"><span>${esc(group || t('meeting.sidebar.undated'))}</span></div>` : '';
      lastGroup = group;
      const title = titleOf(m);
      const isLive = live(m) && m.id === M.voice.recording;
      const time = Number.isFinite(m.startedAt) ? hhmm(m.startedAt) : '';
      const day = Number.isFinite(m.startedAt) ? new Date(m.startedAt).getDate() : '·';
      const active = M.open && m.id === M.id;
      const label = isLive ? t('meeting.sidebar.recordingTitle', { title }) : time ? t('meeting.sidebar.itemTitle', { title, time }) : title;
      return `${head}<button class="nav-item mt-nav ${active ? 'active' : ''} ${isLive ? 'is-live' : ''} ${m.removed ? 'is-removed' : ''}" data-mt-open="${esc(m.id)}" title="${esc(label)}" aria-label="${esc(label)}"${active ? ' aria-current="true"' : ''}><span class="ic mdot">${isLive ? '<i class="mt-rec-dot"></i>' : icons.mic}<b>${esc(day)}</b></span><span class="label">${esc(title)}</span><span class="count">${esc(time)}</span></button>`;
    })
    .join('');
  const list = rows || `<p class="mt-side-empty">${esc(t('meeting.sidebar.empty'))}</p>`;
  return `${record}${note}<nav class="nav mt-list" aria-label="${esc(t('meeting.sidebar.label'))}">${list}</nav>`;
}

// Handles a click in the sidebar; false when it isn't the meeting list's.
export function sidebarClick(btn) {
  if (btn.dataset.mtSide === 'record') {
    record();
    return true;
  }
  if (btn.dataset.mtSide === 'voice-get') {
    getVoice();
    return true;
  }
  if (btn.dataset.mtSide === 'voice-updates') {
    updatesCheck();
    return true;
  }
  if (btn.dataset.mtSide === 'record-menu') {
    recordMenu(btn);
    return true;
  }
  if (btn.dataset.mtOpen) {
    open(btn.dataset.mtOpen);
    return true;
  }
  return false;
}

// The sidebar's status line in meeting mode says how Rukoo Voice is: {cls, text, title}, as syncStatus in app.js.
export function footStatus() {
  const v = M.voice;
  if (v.status === 'connected') {
    return { cls: v.recording ? 'rec' : 'ok', text: v.recording ? t('meeting.voice.recording') : t('meeting.voice.connected'), title: v.voiceVersion ? t('meeting.voice.version', { version: v.voiceVersion }) : '' };
  }
  if (v.status === 'connecting') return { cls: 'busy', text: t('meeting.voice.connectingShort'), title: '' };
  // The same state the view shows (notReadyText): an update, or a connection Rukoo refused, isn't "not running".
  if (v.status === 'incompatible') return { cls: 'warn', text: t('meeting.voice.updateShort'), title: notReadyText(v) || '' };
  if (v.status === 'insecure') return { cls: 'error', text: t('meeting.voice.notConnectedShort'), title: notReadyText(v) || '' };
  return { cls: '', text: t('meeting.voice.offShort'), title: notReadyText(v) || '' };
}

// ---------- the title bar's recording indicator ----------

let ticker = null;
function afterVoice() {
  renderIndicator();
  const on = Boolean(M.voice.recording);
  if (on && !ticker) ticker = setInterval(tick, 1000);
  if (!on && ticker) {
    clearInterval(ticker);
    ticker = null;
  }
}

// Once a second while a meeting records: the clocks.
function tick() {
  renderIndicator();
  const s = M.data && M.data.meeting;
  const el = $('.meeting .mt-elapsed');
  if (el && live(s)) el.textContent = clock(elapsed(s));
}

export function renderIndicator() {
  const b = document.querySelector('[data-meeting-indicator]');
  if (!b) return;
  const id = M.voice.recording;
  b.hidden = !id;
  if (!id) return;
  const s = summaryOf(id);
  const paused = Boolean(s && s.state === 'paused');
  const ms = elapsed(s);
  const title = s ? titleOf(s) : t('meeting.untitledNoTime');
  b.classList.toggle('is-paused', paused);
  b.classList.toggle('is-hidden', Boolean(M.voice.hidden));
  b.dataset.meetingIndicator = id;
  b.querySelector('.rec-time').textContent = ms === null ? t('meeting.indicator.short') : clock(ms);
  const label = t(paused ? 'meeting.indicator.paused' : 'meeting.indicator.recording', { title });
  // The clock goes in the tooltip as well: the smallest title bar leaves it out of the button (styles.css).
  b.title = [label, ms === null ? '' : clock(ms), M.voice.hidden ? hiddenHelp() : ''].filter(Boolean).join('\n');
  b.setAttribute('aria-label', label);
}

export const indicatorHtml = () =>
  `<button class="rec-indicator" data-meeting-indicator="" hidden><span class="rec-dot" aria-hidden="true"></span><span class="rec-time"></span>${icons.eyeOff}</button>`;
