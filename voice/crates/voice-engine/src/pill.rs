//! The pill's state machine (pill-settings-design.md 3.4): one complete snapshot per change, with
//! every hold, the meeting clock, the compact timer, the two-step stop, the 60 s resend and the ack
//! watchdog. [`Pill`] is pure (every call takes the time); [`PillDriver`] owns one behind a lock,
//! sends what changes to the [`UiSink`] and wakes up for the next deadline on its own thread.

use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::Map;

use crate::api::{Activity, Edge, Locale, MeetingPill, Notice, PillPhase, PillRepair, PillSnapshot, Theme, UiSink};

pub const INSERTED_HOLD: Duration = Duration::from_millis(700);
pub const NOTHING_HEARD_HOLD: Duration = Duration::from_millis(900);
pub const WARNING_HOLD: Duration = Duration::from_millis(2000);
/// Ownkey meant 2800 ms after a microphone error but used 650 ms by accident (ownkey-dictation.md
/// 17.10); Voice keeps every error up for the intended 2800 ms on purpose.
pub const ERROR_HOLD: Duration = Duration::from_millis(2800);
pub const SAVING_HOLD: Duration = Duration::from_millis(2200);
pub const FAILED_HOLD: Duration = Duration::from_millis(2800);
pub const MIC_BACK_HOLD: Duration = Duration::from_millis(2200);
/// A part of the screen recording stopped.
pub const DROP_HOLD: Duration = Duration::from_millis(4000);
/// A screen notice the user has to act on: with notifications off it is the only trace on screen.
pub const ACTION_HOLD: Duration = Duration::from_millis(15_000);
/// The screen recording moved to another monitor.
pub const MOVED_HOLD: Duration = Duration::from_millis(2200);
pub const COMPACT_AFTER: Duration = Duration::from_millis(4000);
pub const CONFIRM_STOP: Duration = Duration::from_millis(3000);
/// The page runs the meeting clock itself; a fresh snapshot this often corrects its drift.
pub const RESEND: Duration = Duration::from_secs(60);
pub const ACK_NUDGE: Duration = Duration::from_millis(500);
pub const ACK_REBUILD: Duration = Duration::from_secs(2);

pub mod notices {
    pub const NO_AUDIO: &str = "pill.noAudio";
    pub const LOADING_MODEL: &str = "pill.loadingModel";
    pub const SELECT_TEXT_BOX: &str = "pill.selectTextBox";
    pub const MIC_LOST: &str = "pill.micLost";
    pub const MIC_BACK: &str = "pill.micBack";
    pub const MEETING_FAILED: &str = "pill.meetingFailed";
    pub const VIDEO_DROPPED_DISK: &str = "pill.videoDropped.disk";
    pub const VIDEO_DROPPED_ENCODER: &str = "pill.videoDropped.encoder";
    pub const VIDEO_DROPPED_DEVICE: &str = "pill.videoDropped.device";
    pub const FRAMES_DROPPED_DISK: &str = "pill.framesDropped.disk";
    pub const SCREEN_FAILED: &str = "pill.screenFailed";
    pub const SCREEN_PERMISSION: &str = "pill.screenPermission";
    pub const SCREEN_STOPPED: &str = "pill.screenStopped";
    /// The call track holds only silence while another app plays sound (voice-recorder `silence.rs`).
    pub const CALL_SILENT: &str = "pill.callSilent";
    pub const SCREEN_CHANGE_FAILED: &str = "pill.screenChangeFailed";
    /// `{name}`: the monitor's name.
    pub const SCREEN_MOVED: &str = "pill.screenMoved";
}

pub fn notice(key: &str) -> Notice {
    Notice { key: key.to_string(), args: Map::new() }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeetingPhase {
    Recording,
    Paused,
    /// Stopped; transcription goes on. Shown as "Saving" for a moment.
    Processing,
    Failed,
}

impl MeetingPhase {
    fn as_str(self) -> &'static str {
        match self {
            MeetingPhase::Recording => "recording",
            MeetingPhase::Paused => "paused",
            MeetingPhase::Processing => "processing",
            MeetingPhase::Failed => "failed",
        }
    }

    fn live(self) -> bool {
        matches!(self, MeetingPhase::Recording | MeetingPhase::Paused)
    }
}

/// How the pill looks, from Settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Looks {
    pub edge: Edge,
    pub theme: Theme,
    pub locale: Locale,
    pub dev: bool,
}

impl Looks {
    /// What the page shows with these looks, with `seq` 0, no word count and no meeting.
    fn snapshot(self, phase: PillPhase, activity: Activity, notice: Option<Notice>) -> PillSnapshot {
        let Looks { edge, theme, locale, dev } = self;
        let visible = phase != PillPhase::Hidden;
        PillSnapshot { seq: 0, visible, phase, activity, notice, words: None, meeting: None, edge, theme, locale, dev }
    }
}

#[derive(Clone, Debug)]
struct Dictation {
    recording: u64,
    phase: PillPhase,
    activity: Activity,
    notice: Option<Notice>,
    words: Option<u32>,
    /// No text field had focus at the press: the hold shows "Select a text box" (Ownkey).
    target_warning: bool,
    until: Option<Instant>,
}

impl Dictation {
    fn new(recording: u64, phase: PillPhase, activity: Activity) -> Dictation {
        Dictation { recording, phase, activity, notice: None, words: None, target_warning: false, until: None }
    }
}

#[derive(Clone, Debug)]
struct Meeting {
    /// A meeting can start while the previous one still transcribes, and that one's outcome must not touch it.
    id: String,
    state: MeetingPhase,
    at_ms: u64,
    anchor: Instant,
    notice: Option<Notice>,
    notice_until: Option<Instant>,
    mic_lost: bool,
    /// The call holds only silence (voice-recorder `silence.rs`) until it has sound.
    call_silent: bool,
    /// The notice of a screen recording that stopped for good in this meeting, until it records again.
    screen_stopped: Option<&'static str>,
    /// What the meeting records of the screen now, and whether the screen button shows.
    screen: String,
    screen_switch: bool,
    /// The last change that shows the label again; the pill compacts 4 s after it.
    changed_at: Instant,
    confirm_until: Option<Instant>,
    until: Option<Instant>,
}

impl Meeting {
    fn clock(&self, now: Instant) -> u64 {
        match self.state {
            // The meeting clock keeps running while paused (PROTOCOL.md).
            MeetingPhase::Recording | MeetingPhase::Paused => {
                self.at_ms + now.saturating_duration_since(self.anchor).as_millis() as u64
            }
            MeetingPhase::Processing | MeetingPhase::Failed => self.at_ms,
        }
    }

    fn compact_at(&self) -> Option<Instant> {
        (self.state == MeetingPhase::Recording && self.notice.is_none()).then(|| self.changed_at + COMPACT_AFTER)
    }

    fn live(&self) -> bool {
        self.state.live()
    }

    /// The notice when nothing passing shows: a silent call (audio is the meeting itself), then a
    /// stopped screen recording, which the user can't see elsewhere, then a lost microphone.
    fn standing(&self) -> Option<Notice> {
        let key = if self.call_silent { Some(notices::CALL_SILENT) } else { self.screen_stopped };
        key.or(self.mic_lost.then_some(notices::MIC_LOST)).map(notice)
    }
}

#[derive(Clone, Copy, Debug)]
struct Watch {
    seq: u64,
    shown: Instant,
    nudged: bool,
}

#[derive(Debug)]
pub struct Pill {
    seq: u64,
    looks: Looks,
    dictation: Option<Dictation>,
    meeting: Option<Meeting>,
    /// The newest recording; older ones never touch the pill (ownkey-dictation.md 4.8).
    latest: u64,
    rukoo: bool,
    sent: PillSnapshot,
    sent_at: Instant,
    watch: Option<Watch>,
}

impl Pill {
    pub fn new(looks: Looks, now: Instant) -> Pill {
        let sent = looks.snapshot(PillPhase::Hidden, Activity::Dictate, None);
        Pill { seq: 0, looks, dictation: None, meeting: None, latest: 0, rukoo: false, sent, sent_at: now, watch: None }
    }

    /// The last snapshot sent, for `pill_snapshot`.
    pub fn current(&self) -> PillSnapshot {
        self.sent.clone()
    }

    pub fn looks(&self) -> Looks {
        self.looks
    }

    pub fn set_looks(&mut self, looks: Looks) {
        self.looks = looks;
    }

    pub fn set_rukoo(&mut self, connected: bool) {
        self.rukoo = connected;
    }

    /// A key went down. A new press always wins: it cancels pending holds.
    pub fn press(&mut self, recording: u64, activity: Activity, target_warning: bool) {
        self.latest = recording;
        self.dictation = Some(Dictation { target_warning, ..Dictation::new(recording, PillPhase::Arming, activity) });
    }

    /// Whether the focused app takes text, which macOS knows once the microphone is open: the
    /// "select a text box" warning shows while the key is held. Elsewhere the press carries it.
    #[cfg(target_os = "macos")]
    pub fn target_warning(&mut self, recording: u64, warning: bool) {
        if let Some(d) = self.current_dictation(recording) {
            d.target_warning = warning;
        }
    }

    fn current_dictation(&mut self, recording: u64) -> Option<&mut Dictation> {
        if recording != self.latest {
            return None;
        }
        self.dictation.as_mut().filter(|d| d.recording == recording)
    }

    /// The first microphone buffer arrived.
    pub fn listening(&mut self, recording: u64) {
        if let Some(d) = self.current_dictation(recording).filter(|d| d.phase == PillPhase::Arming) {
            d.phase = PillPhase::Listening;
        }
    }

    /// Five seconds without sound (or the first sound after them).
    pub fn no_audio(&mut self, recording: u64, silent: bool) {
        if let Some(d) = self.current_dictation(recording).filter(|d| d.phase == PillPhase::Listening) {
            d.notice = silent.then(|| notice(notices::NO_AUDIO));
        }
    }

    /// Transcribing or rewriting, with an optional notice such as "Loading model".
    pub fn working(&mut self, recording: u64, phase: PillPhase, activity: Activity, notice: Option<Notice>) {
        if recording == self.latest {
            self.dictation = Some(Dictation { notice, ..Dictation::new(recording, phase, activity) });
        }
    }

    /// The end of a recording: inserted, rewrote, nothing heard, a warning or an error, shown for `hold`.
    pub fn finished(
        &mut self,
        recording: u64,
        phase: PillPhase,
        notice: Option<Notice>,
        words: Option<u32>,
        hold: Duration,
        now: Instant,
    ) {
        if recording != self.latest {
            return;
        }
        let activity = self.dictation.as_ref().map_or(Activity::Dictate, |d| d.activity);
        let until = Some(now + hold);
        self.dictation = Some(Dictation { notice, words, until, ..Dictation::new(recording, phase, activity) });
    }

    /// A recording dropped without a word: the pill goes away at once.
    pub fn dropped(&mut self, recording: u64) {
        if self.current_dictation(recording).is_some() {
            self.dictation = None;
        }
    }

    /// Whether level ticks may go out for this recording now.
    pub fn listening_to(&self, recording: u64) -> bool {
        recording == self.latest && self.sent.phase == PillPhase::Listening
    }

    /// Hides everything, for quitting.
    pub fn clear(&mut self) {
        self.dictation = None;
        self.meeting = None;
    }

    fn live_meeting(&mut self) -> Option<&mut Meeting> {
        self.meeting.as_mut().filter(|m| m.live())
    }

    /// Meeting `id` is in `state`. A failure of another meeting shows only when the pill has no live meeting.
    pub fn meeting(&mut self, id: &str, state: MeetingPhase, at_ms: u64, now: Instant) {
        if state == MeetingPhase::Failed && self.meeting.as_ref().is_some_and(|m| m.id != id && m.live()) {
            return;
        }
        let (notice, notice_until, until) = match state {
            MeetingPhase::Recording | MeetingPhase::Paused => (None, None, None),
            MeetingPhase::Processing => (None, None, Some(now + SAVING_HOLD)),
            MeetingPhase::Failed => {
                (Some(notice(notices::MEETING_FAILED)), Some(now + FAILED_HOLD), Some(now + FAILED_HOLD))
            }
        };
        let same = self.meeting.as_ref().filter(|m| m.id == id);
        // A meeting that records on keeps its standing conditions and the notice it shows.
        let kept = same.filter(|m| state.live() && (m.mic_lost || m.call_silent || m.screen_stopped.is_some()));
        let (mic_lost, call_silent, screen_stopped, notice, notice_until) = match kept {
            Some(m) => (m.mic_lost, m.call_silent, m.screen_stopped, m.notice.clone(), m.notice_until),
            None => (false, false, None, notice, notice_until),
        };
        let (screen, screen_switch) = same.map_or(("off".to_string(), false), |m| (m.screen.clone(), m.screen_switch));
        self.meeting = Some(Meeting {
            id: id.to_string(),
            state,
            at_ms,
            anchor: now,
            notice,
            notice_until,
            mic_lost,
            call_silent,
            screen_stopped,
            screen,
            screen_switch,
            changed_at: now,
            confirm_until: None,
            until,
        });
    }

    /// What the meeting records of the screen now (`off`, `frames` or `video`), and whether the pill
    /// offers its screen button. Not a change that shows the label again.
    pub fn meeting_screen(&mut self, mode: &str, can_switch: bool) {
        if let Some(m) = self.meeting.as_mut() {
            m.screen = mode.to_string();
            m.screen_switch = can_switch;
        }
    }

    /// A notice about the meeting shown for `hold`; a standing notice shows again after it.
    pub fn meeting_notice(&mut self, key: &str, args: Map<String, serde_json::Value>, hold: Duration, now: Instant) {
        if let Some(m) = self.live_meeting() {
            m.notice = Some(Notice { key: key.to_string(), args });
            m.notice_until = Some(now + hold);
            m.changed_at = now;
        }
    }

    /// Meeting `id` ended without anything to show (`done` after the saving hold). Another meeting stays.
    pub fn meeting_gone(&mut self, id: &str) {
        self.meeting.take_if(|m| m.id == id && (m.until.is_none() || m.state == MeetingPhase::Recording));
    }

    /// The recorder's clock, which corrects the anchor without counting as a change.
    pub fn meeting_clock(&mut self, at_ms: u64, now: Instant) {
        if let Some(m) = self.live_meeting() {
            m.at_ms = at_ms;
            m.anchor = now;
        }
    }

    pub fn meeting_mic(&mut self, ok: bool, now: Instant) {
        let Some(m) = self.live_meeting().filter(|m| ok == m.mic_lost) else { return };
        m.mic_lost = !ok;
        if ok {
            (m.notice, m.notice_until) = (Some(notice(notices::MIC_BACK)), Some(now + MIC_BACK_HOLD));
        } else {
            (m.notice, m.notice_until) = (m.standing(), None);
        }
        m.changed_at = now;
    }

    /// The call holds only silence, or has sound again. Its notice stands while it is silent, ahead
    /// of a lost microphone's, since the user can still fix the permission during the meeting.
    pub fn meeting_call_silent(&mut self, silent: bool, now: Instant) {
        let Some(m) = self.live_meeting().filter(|m| silent != m.call_silent) else { return };
        m.call_silent = silent;
        if silent || m.notice.as_ref().is_some_and(|n| n.key == notices::CALL_SILENT) {
            (m.notice, m.notice_until) = (m.standing(), None);
        }
        m.changed_at = now;
    }

    /// The meeting's screen recording stopped for good, with the notice that says why, or records
    /// again (`None`). Like a silent call, the stop stands for the rest of the meeting.
    pub fn meeting_screen_stopped(&mut self, key: Option<&'static str>, now: Instant) {
        let Some(m) = self.live_meeting().filter(|m| key != m.screen_stopped) else { return };
        m.screen_stopped = key;
        let showing_screen =
            m.notice.as_ref().is_some_and(|n| n.key == notices::SCREEN_STOPPED || n.key == notices::SCREEN_PERMISSION);
        if key.is_some() {
            // The screen button shows nothing recorded, so it agrees with what the notice says.
            m.screen = "off".to_string();
            m.screen_switch = false;
        }
        // The passing screen notice becomes the standing one, which has no end.
        if key.is_some() || showing_screen {
            (m.notice, m.notice_until) = (m.standing(), None);
        }
        m.changed_at = now;
    }

    /// A click on the stop button (or the stop key); true when it should stop now: the second click
    /// within 3 s. A meeting can't be repeated, so one stray click must not end it (design 5.5).
    pub fn stop_click(&mut self, now: Instant) -> bool {
        let Some(m) = self.live_meeting() else { return false };
        let confirmed = m.confirm_until.is_some_and(|until| now < until);
        m.confirm_until = (!confirmed).then(|| now + CONFIRM_STOP);
        confirmed
    }

    fn expire(&mut self, now: Instant) {
        let due = |at: Option<Instant>| at.is_some_and(|at| now >= at);
        self.dictation.take_if(|d| due(d.until));
        self.meeting.take_if(|m| due(m.until));
        if let Some(m) = self.meeting.as_mut() {
            if due(m.notice_until) {
                (m.notice, m.notice_until, m.changed_at) = (m.standing(), None, now);
            }
            m.confirm_until = m.confirm_until.filter(|&until| now < until);
        }
    }

    /// What the pill shows now, with `seq` 0.
    fn compute(&self, now: Instant) -> PillSnapshot {
        let meeting = self.meeting.as_ref().map(|m| MeetingPill {
            state: m.state.as_str().to_string(),
            at_ms: m.clock(now),
            screen: m.screen.clone(),
            screen_switch: m.screen_switch && m.live(),
            compact: m.compact_at().is_some_and(|at| now >= at),
            confirm_stop: m.confirm_until.is_some_and(|until| now < until),
            stop_enabled: self.dictation.is_none() && m.live(),
            rukoo_connected: self.rukoo,
        });
        let base = |phase, activity, notice, words| PillSnapshot {
            words,
            meeting: meeting.clone(),
            ..self.looks.snapshot(phase, activity, notice)
        };
        if let Some(d) = &self.dictation {
            let held = matches!(d.phase, PillPhase::Arming | PillPhase::Listening);
            if held && d.target_warning {
                return base(PillPhase::Warning, d.activity, Some(notice(notices::SELECT_TEXT_BOX)), None);
            }
            return base(d.phase, d.activity, d.notice.clone(), d.words);
        }
        match &self.meeting {
            Some(m) => base(PillPhase::Meeting, Activity::Dictate, m.notice.clone(), None),
            None => base(PillPhase::Hidden, Activity::Dictate, None, None),
        }
    }

    /// The snapshot to send now, if anything the page shows changed or the resend is due.
    pub fn take(&mut self, now: Instant) -> Option<PillSnapshot> {
        self.expire(now);
        let next = self.compute(now);
        let resend = next.visible && next.meeting.is_some() && now.saturating_duration_since(self.sent_at) >= RESEND;
        if !resend && same_view(&next, &self.sent) {
            return None;
        }
        let shown = next.visible && (!self.sent.visible || next.phase != self.sent.phase);
        self.seq += 1;
        let snapshot = PillSnapshot { seq: self.seq, ..next };
        if shown {
            self.watch = Some(Watch { seq: snapshot.seq, shown: now, nudged: false });
        } else if !snapshot.visible {
            self.watch = None;
        }
        self.sent = snapshot.clone();
        self.sent_at = now;
        Some(snapshot)
    }

    /// The page painted `seq`.
    pub fn ack(&mut self, seq: u64) {
        self.watch.take_if(|w| seq >= w.seq);
    }

    /// A repair the app should make now, when a shown snapshot wasn't acked in time.
    pub fn repair(&mut self, now: Instant) -> Option<(u64, PillRepair)> {
        let watch = self.watch.as_mut()?;
        let waited = now.saturating_duration_since(watch.shown);
        if waited >= ACK_REBUILD {
            let seq = watch.seq;
            self.watch = None;
            return Some((seq, PillRepair::Rebuild));
        }
        if waited >= ACK_NUDGE && !watch.nudged {
            watch.nudged = true;
            return Some((watch.seq, PillRepair::Nudge));
        }
        None
    }

    /// When a hold ends, the pill compacts, or a resend or a watchdog step is due.
    pub fn next_deadline(&self) -> Option<Instant> {
        let mut times: Vec<Instant> = self.dictation.iter().filter_map(|d| d.until).collect();
        if let Some(m) = &self.meeting {
            times.extend([m.until, m.notice_until, m.confirm_until].into_iter().flatten());
            if !self.sent.meeting.as_ref().is_some_and(|p| p.compact) {
                times.extend(m.compact_at());
            }
            if self.sent.visible {
                times.push(self.sent_at + RESEND);
            }
        }
        times.extend(self.watch.map(|w| w.shown + if w.nudged { ACK_REBUILD } else { ACK_NUDGE }));
        times.into_iter().min()
    }
}

/// Equal for the page: the meeting time runs on the page, so it doesn't count.
fn same_view(a: &PillSnapshot, b: &PillSnapshot) -> bool {
    let strip = |s: &PillSnapshot| {
        let mut s = s.clone();
        s.seq = 0;
        if let Some(m) = s.meeting.as_mut() {
            m.at_ms = 0;
        }
        s
    };
    strip(a) == strip(b)
}

/// The pill behind a lock, its sink and the thread that wakes it for its deadlines.
pub struct PillDriver {
    shared: Arc<Shared>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

struct Shared {
    pill: Mutex<Pill>,
    wake: Condvar,
    stopped: Mutex<bool>,
    sink: Arc<dyn UiSink>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Pill> {
        self.pill.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stopped(&self) -> MutexGuard<'_, bool> {
        self.stopped.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Wakes the timer thread. Taking its lock first means the wake can't fall between the thread
    /// reading the next deadline and starting to wait for it.
    fn wake(&self) {
        let _stopped = self.stopped();
        self.wake.notify_all();
    }

    /// Sends what changed. Runs under the pill's lock, so snapshots leave in `seq` order.
    fn flush(&self, pill: &mut Pill, now: Instant) {
        if let Some(snapshot) = pill.take(now) {
            self.sink.pill(snapshot);
        }
        if let Some((seq, repair)) = pill.repair(now) {
            self.sink.pill_repair(seq, repair);
        }
    }
}

impl PillDriver {
    pub fn new(looks: Looks, sink: Arc<dyn UiSink>) -> PillDriver {
        let pill = Mutex::new(Pill::new(looks, Instant::now()));
        let shared = Arc::new(Shared { pill, wake: Condvar::new(), stopped: Mutex::new(false), sink });
        let timer = Arc::clone(&shared);
        let thread = thread::Builder::new().name("pill".into()).spawn(move || run(&timer)).ok();
        PillDriver { shared, thread: Mutex::new(thread) }
    }

    pub fn update<T>(&self, change: impl FnOnce(&mut Pill, Instant) -> T) -> T {
        let now = Instant::now();
        let mut pill = self.shared.lock();
        let deadline = pill.next_deadline();
        let result = change(&mut pill, now);
        self.shared.flush(&mut pill, now);
        let reschedule = pill.next_deadline() != deadline;
        drop(pill);
        if reschedule {
            self.shared.wake();
        }
        result
    }

    pub fn read<T>(&self, look: impl FnOnce(&Pill) -> T) -> T {
        look(&self.shared.lock())
    }

    pub fn stop(&self) {
        *self.shared.stopped() = true;
        self.shared.wake();
        let thread = self.thread.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(thread) = thread {
            let _ = thread.join();
        }
    }
}

fn run(shared: &Shared) {
    loop {
        {
            // The deadline is read under the timer's lock (see `Shared::wake`). Lock order: this
            // lock, then the pill's; `update` never holds the pill's while it takes this one.
            let stopped = shared.stopped();
            if *stopped {
                return;
            }
            let deadline = shared.lock().next_deadline();
            let wait = deadline.map_or(Duration::from_secs(3600), |at| at.saturating_duration_since(Instant::now()));
            let (stopped, _) = shared.wake.wait_timeout(stopped, wait).unwrap_or_else(PoisonError::into_inner);
            if *stopped {
                return;
            }
        }
        let now = Instant::now();
        let mut pill = shared.lock();
        shared.flush(&mut pill, now);
    }
}
