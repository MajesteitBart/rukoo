//! Push-to-talk dictation: Ownkey's state machine (ownkey-dictation.md 4-8) on voice-input's hotkey poller. A press
//! opens the microphone (the recorder's tap during a meeting), a release queues the recording, and one worker
//! transcribes, cleans up, optionally rewrites and inserts, strictly in order. The newest recording owns the pill.

pub mod capture;
#[cfg(target_os = "macos")]
pub mod dump;
pub mod errors;
pub mod level;

use crate::engine::lock;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Condvar, Mutex, PoisonError, Weak};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use voice_core::config::Config;
use voice_core::providers::{missing_key_message, provider_requires_key, shared_key_applies, Purpose};
use voice_core::{cleanup, prompts, RewriteRequest};
use voice_input::{HotkeyConfig, HotkeyEvent, HotkeyPoller, InputError, InsertMode, Key, Mode, PushToTalk, TextTarget};
use voice_recorder::meeting::RecorderFile;

use self::errors::Step;
use self::level::LevelMeter;
use crate::api::{Activity, PillPhase};
use crate::engine::Core;
use crate::meetings::tap::{self, TapEnd};
use crate::permissions::{Permission, PermissionState};
use crate::pill::{self, notices};
use crate::services::{AudioSink, MicLost, MicOpen, MicStream};

/// Ownkey's micro-tap gates (`ownkey.py:3189-3196`): 800 WAV bytes less the 44-byte header, or 0.10 s unheard.
const MIN_SAMPLES: usize = (800 - 44) / 2;
const MIN_SAMPLES_WITHOUT_ACTIVITY: usize = 1600;
/// Ownkey waits this long for the selection captured at the press.
const PRESS_CAPTURE_WAIT: Duration = Duration::from_millis(1500);
const CAPTURE_TIMEOUT: Duration = Duration::from_millis(500);
/// Ownkey's settle times before inserting (`ownkey.py:3235`, `3310`).
const DICTATION_SETTLE: Duration = Duration::from_millis(100);
const REWRITE_SETTLE: Duration = Duration::from_millis(50);
/// The longest an insertion waits for the user to let go of a hotkey.
const DEFER_LIMIT: Duration = Duration::from_secs(300);
const DEFER_POLL: Duration = Duration::from_millis(20);
/// How often a held dictation checks that the meeting's current recorder knows about it.
const MARK_RETRY: Duration = Duration::from_millis(100);
/// How long a session release waits to be handled; a press whose microphone is still opening goes first.
const RELEASE_WAIT: Duration = Duration::from_secs(2);
/// A key-down this soon before the release was seen may have followed it: the poll sees a release an interval late.
const TYPED_MARGIN: Duration = voice_input::POLL_INTERVAL;
/// How often one dictation opens Voice's own microphone again before it gives up.
const MIC_REOPENS: u32 = 3;

// How the log line names a recording that inserted nothing.
const NOTHING_HEARD: &str = "nothing heard";
const EMPTY_TRANSCRIPT: &str = "empty transcript";
const TOO_SHORT: &str = "dropped (too short)";
const TYPED: &str = "dropped (another key went down during the hold)";
const SESSION_GONE: &str = "dropped (the session went away)";
const CANCELLED: &str = "dropped (Voice is quitting)";

pub(crate) struct Dictation {
    ptt: Mutex<PushToTalk>,
    stop_key: Mutex<Option<Key>>,
    poller: Mutex<Option<HotkeyPoller>>,
    recording: Mutex<Option<Recording>>,
    next_id: AtomicU64,
    queue: Mutex<Option<Sender<Job>>>,
    worker: Mutex<Option<JoinHandle<()>>>,
    meter: Mutex<LevelMeter>,
    mic_error: Mutex<Option<String>>,
    /// This run already asked macOS for Accessibility, so a dismissed dialog doesn't come back at every press.
    accessibility_asked: AtomicBool,
}

struct Recording {
    id: u64,
    key: Key,
    pressed: Instant,
    /// Voice posted Cmd+C or Ctrl+C during the hold, for the selection.
    posted_keys: bool,
    mode: Mode,
    cfg: Arc<Config>,
    stream: Option<Box<dyn MicStream>>,
    captured: Arc<Mutex<Captured>>,
    selection: Arc<Selection>,
    /// The meeting recorder that was told about this dictation; `end` goes there.
    marked: Option<RecorderFile>,
}

#[derive(Default)]
struct Captured {
    pcm: Vec<i16>,
    heard: bool,
    armed_at: Option<Instant>,
    no_audio: bool,
    meter: LevelMeter,
    last_push: Option<Instant>,
    closed: bool,
    reopens: u32,
    /// Which open of this dictation's capture this is, from 1 at the press, for the capture's log line.
    mic_opens: u32,
}

struct Job {
    id: u64,
    mode: Mode,
    hold: Duration,
    cfg: Arc<Config>,
    pcm: Vec<i16>,
    heard: bool,
    selection: Arc<Selection>,
}

type Copied = Result<Option<String>, InputError>;

/// The selection copied at the press; a failed copy keeps its error, so a missing Accessibility grant shows as itself.
struct Selection {
    result: Mutex<Option<Copied>>,
    done: Condvar,
}

impl Selection {
    /// `None` while the copy at the press runs.
    fn new(result: Option<Copied>) -> Arc<Selection> {
        Arc::new(Selection { result: Mutex::new(result), done: Condvar::new() })
    }

    fn set(&self, result: Copied) {
        *lock(&self.result) = Some(result);
        self.done.notify_all();
    }

    /// The copy's answer, or `None` when it hadn't finished in time.
    fn wait(&self, timeout: Duration) -> Option<Copied> {
        let guard = lock(&self.result);
        let (guard, _) =
            self.done.wait_timeout_while(guard, timeout, |r| r.is_none()).unwrap_or_else(PoisonError::into_inner);
        guard.clone()
    }
}

/// The keys from Settings. An unknown dictation key falls back to the default.
fn hotkeys(cfg: &Config, dev_mode: bool) -> (HotkeyConfig, Option<Key>) {
    let fallback = if dev_mode && !cfg!(target_os = "macos") { Key::F13 } else { Key::RightAlt };
    let dictate = Key::parse(&cfg.hotkey).unwrap_or(fallback);
    let rewrite = Key::parse(&cfg.rewrite_hotkey).filter(|k| *k != dictate);
    let stop = Key::parse(&cfg.meetings_stop_key).filter(|k| *k != dictate && Some(*k) != rewrite);
    (HotkeyConfig { dictate, rewrite }, stop)
}

fn bound_keys(keys: HotkeyConfig, stop: Option<Key>) -> Vec<Key> {
    [Some(keys.dictate), keys.rewrite, stop].into_iter().flatten().collect()
}

/// What a finished recording shows.
enum Outcome {
    Inserted {
        words: u32,
        chars: usize,
        method: InsertMode,
        no_text_box: bool,
    },
    Rewrote {
        chars: usize,
        method: InsertMode,
    },
    /// The pill says nothing was heard; the log line's words say which case it was.
    NothingHeard(&'static str),
    Failed {
        notice: &'static str,
        title: &'static str,
        body: String,
    },
    /// Voice is quitting: nothing more happens, nothing is inserted.
    Quiet,
}

/// How a dictation or a rewrite ended, for the one line the log gets for it.
enum Ending {
    Inserted(InsertMode, usize),
    /// Nothing heard, an empty transcript or a dropped recording, in the log's words.
    Plain(&'static str),
    /// The error code the pill showed, such as `pill.error.auth`.
    Failed(&'static str),
    /// Refused before the microphone opened: the permission to type into other apps is off.
    Refused(&'static str),
}

impl Dictation {
    pub fn new(cfg: &Config, dev_mode: bool) -> Dictation {
        let (keys, stop) = hotkeys(cfg, dev_mode);
        Dictation {
            ptt: Mutex::new(PushToTalk::new(keys)),
            stop_key: Mutex::new(stop),
            poller: Mutex::new(None),
            recording: Mutex::new(None),
            next_id: AtomicU64::new(1),
            queue: Mutex::new(None),
            worker: Mutex::new(None),
            meter: Mutex::new(LevelMeter::default()),
            mic_error: Mutex::new(None),
            accessibility_asked: AtomicBool::new(false),
        }
    }

    pub fn start(core: &Arc<Core>) -> Result<(), String> {
        let this = &core.dictation;
        let (tx, rx) = mpsc::channel();
        *lock(&this.queue) = Some(tx);
        let weak = Arc::downgrade(core);
        let worker =
            thread::Builder::new().name("dictation".into()).spawn(move || work(weak, rx)).map_err(|e| e.to_string())?;
        *lock(&this.worker) = Some(worker);
        let weak = Arc::downgrade(core);
        let handler = move |event: HotkeyEvent| {
            if let Some(core) = weak.upgrade() {
                on_hotkey(&core, event);
            }
        };
        let keys = bound_keys(lock(&this.ptt).config(), *lock(&this.stop_key));
        let poller = match core.svc.key_state.clone() {
            Some(state) => {
                HotkeyPoller::spawn_handler_with(keys, move |key| state(key), core.svc.hotkey_interval, handler)
            }
            None => HotkeyPoller::spawn_handler(keys, handler),
        }
        .map_err(|e| e.to_string())?;
        *lock(&this.poller) = Some(poller);
        Ok(())
    }

    /// New keys apply from the next event; a recording keeps the keys it started with.
    pub fn apply(&self, cfg: &Config, dev_mode: bool) {
        let (keys, stop) = hotkeys(cfg, dev_mode);
        lock(&self.ptt).set_config(keys);
        *lock(&self.stop_key) = stop;
        if let Some(poller) = lock(&self.poller).as_ref() {
            poller.set_keys(bound_keys(keys, stop));
        }
    }

    pub fn mic_error(&self) -> Option<String> {
        lock(&self.mic_error).clone()
    }

    /// Stops listening for keys and closes the microphone; nothing is inserted from here on (ownkey-dictation.md 4.8).
    pub fn shutdown(&self) {
        if let Some(poller) = lock(&self.poller).take() {
            poller.stop();
        }
        if let Some(mut recording) = lock(&self.recording).take() {
            recording.stream.take();
            // On macOS the held recording leaves its outcome line.
            #[cfg(target_os = "macos")]
            {
                let (pcm, _, _) = take_audio(&mut recording);
                report(recording.id, recording.mode, recording.pressed.elapsed(), &pcm, Ending::Plain(CANCELLED));
            }
        }
        // A cloud request can't be cancelled, so the worker isn't waited for; it inserts nothing once Voice quits.
        lock(&self.queue).take();
        lock(&self.worker).take();
    }
}

fn on_hotkey(core: &Arc<Core>, event: HotkeyEvent) {
    if core.shutting_down() {
        return;
    }
    let this = &core.dictation;
    if let HotkeyEvent::Pressed(key) = event {
        // Away from the console nothing is recorded, and only a hotkey is logged, never a lock-screen password's keys.
        let hotkey = lock(&this.ptt).config().mode_for(key).is_some();
        if !(core.svc.at_console)() {
            if hotkey {
                log::info!("dictation: {key} pressed away from the console; ignored");
            }
            return;
        }
        if *lock(&this.stop_key) == Some(key) {
            core.stop_clicked();
            return;
        }
    }
    // On macOS, a line per press and release of a hotkey, so a check at the keyboard sees which key Voice read.
    if cfg!(target_os = "macos") && lock(&this.ptt).config().mode_for(event.key()).is_some() {
        let what = if matches!(event, HotkeyEvent::Pressed(_)) { "pressed" } else { "released" };
        log::info!("dictation: {} {what}", event.key());
    }
    let action = lock(&this.ptt).handle(event);
    match action {
        Some(voice_input::Action::Start(mode)) => start_recording(core, mode, event.key()),
        Some(voice_input::Action::Stop) => stop_recording(core),
        None => {}
    }
}

/// The session went away and may lose the key-up: drops the held recording unsent, after the handler's queued events.
pub(crate) fn release_all(core: &Arc<Core>) {
    if core.shutting_down() {
        return;
    }
    // A held right-hand modifier's memory lets go with the key, so a key released during sleep doesn't read down.
    voice_input::forget_held_modifiers();
    let in_order = lock(&core.dictation.poller).as_ref().and_then(HotkeyPoller::in_order);
    let Some(in_order) = in_order else {
        // No poller, so no press can be in flight.
        return release_now(core);
    };
    let weak = Arc::downgrade(core);
    let queued = in_order.run(move || {
        if let Some(core) = weak.upgrade() {
            release_now(&core);
        }
    });
    if let Some(done) = queued {
        let _ = done.recv_timeout(RELEASE_WAIT);
    }
}

fn release_now(core: &Arc<Core>) {
    // Push-to-talk lets go of its key; whether a recording was running is what matters here.
    if core.shutting_down() || !lock(&core.dictation.ptt).release_all() {
        return;
    }
    let Some(mut recording) = lock(&core.dictation.recording).take() else { return };
    let (pcm, _) = close_recording(core, &mut recording);
    drop_recording(core, recording.id, recording.mode, recording.pressed.elapsed(), &pcm, SESSION_GONE);
}

fn start_recording(core: &Arc<Core>, mode: Mode, key: Key) {
    let this = &core.dictation;
    let cfg = core.config();
    let id = this.next_id.fetch_add(1, Ordering::SeqCst);
    let pressed = Instant::now();
    // Without macOS's Accessibility grant nothing could be inserted, so nothing is recorded.
    if core.svc.permissions.state(Permission::Accessibility) == Some(PermissionState::Denied) {
        return refuse_accessibility(core, id, mode, pressed);
    }
    // The local model loads while the user speaks (ownkey-dictation.md 4.2, step 3).
    if cfg.audio_provider == "orukeet" {
        core.svc.speech.local_preload();
    }
    // A key that would add a modifier to the copy (Right Alt, a Mac's Right Control) copies after the release.
    let posted_keys = mode == Mode::Rewrite && key.can_copy_while_held();
    let selection = Selection::new((!posted_keys).then_some(Ok(None)));
    if posted_keys {
        let (input, slot) = (Arc::clone(&core.svc.input), Arc::clone(&selection));
        // The rewrite key is down on purpose here; it doesn't change the copy chord.
        let copy = move || slot.set(input.capture_selection(CAPTURE_TIMEOUT, &mut || Ok(())));
        let _ = thread::Builder::new().name("selection".into()).spawn(copy);
    }
    let (_, activity) = working(mode);
    // On a Mac the text-box check follows the microphone (`read_target`): two Accessibility requests delay it.
    #[cfg(not(target_os = "macos"))]
    let no_text_box = core.svc.input.text_target() == TextTarget::NotSelected;
    #[cfg(target_os = "macos")]
    let no_text_box = false;
    core.pill.update(|p, _| p.press(id, activity, no_text_box));
    core.meetings.set_dictating(true);
    let captured =
        Arc::new(Mutex::new(Captured { meter: lock(&this.meter).restart(), mic_opens: 1, ..Captured::default() }));
    let make_sink = || audio_sink(Arc::downgrade(core), id, Arc::clone(&captured));
    let on_end = tap_ended(core, id, Arc::clone(&captured));
    let opened = match core.meetings.open_tap(make_sink(), on_end) {
        Some(Ok(stream)) => {
            if cfg!(target_os = "macos") {
                let rate = voice_audio::SAMPLE_RATE;
                log::info!("dictation {id} capture open (meeting tap): the recorder's microphone tap at {rate} Hz");
            }
            Ok(stream)
        }
        // The recorder's tap failed: dictation still works on its own capture.
        Some(Err(_)) | None => {
            core.svc.microphone.open_watched(make_sink(), mic_lost(core, id, Arc::clone(&captured)), MicOpen::first(id))
        }
    };
    let stream = match opened {
        Ok(stream) => Some(stream),
        Err(message) => {
            let first_failure = lock(&this.mic_error).replace(message.clone()).is_none();
            lock(&this.ptt).recording_ended();
            core.meetings.set_dictating(false);
            show_error(core, id, errors::MIC);
            core.notify(errors::TITLE_DICTATION, format!("Microphone error: {message}"));
            if first_failure {
                core.settings_changed();
            }
            return report(id, mode, pressed.elapsed(), &[], Ending::Failed(errors::MIC));
        }
    };
    let recovered = lock(&this.mic_error).take().is_some();
    *lock(&this.recording) =
        Some(Recording { id, key, pressed, posted_keys, mode, cfg, stream, captured, selection, marked: None });
    mark(core, id);
    // The watchdog and the later text-box check are macOS's.
    if cfg!(target_os = "macos") {
        watch(core, id, key);
    }
    #[cfg(target_os = "macos")]
    read_target(core, id);
    if recovered {
        // Settings shows "no microphone" until it hears otherwise.
        core.settings_changed();
    }
}

/// A press whose text could never be inserted; the run's first one asks macOS for the grant (its own dialog, once).
fn refuse_accessibility(core: &Arc<Core>, id: u64, mode: Mode, pressed: Instant) {
    if !core.dictation.accessibility_asked.swap(true, Ordering::SeqCst) {
        core.svc.permissions.request(Permission::Accessibility);
    }
    let (_, activity) = working(mode);
    core.pill.update(|p, now| {
        p.press(id, activity, false);
        p.finished(id, PillPhase::Error, Some(pill::notice(errors::ACCESSIBILITY)), None, pill::ERROR_HOLD, now);
    });
    // Nothing started, so the key-up has nothing to stop; the debounce still lasts until it comes.
    lock(&core.dictation.ptt).recording_ended();
    report(id, mode, pressed.elapsed(), &[], Ending::Refused(errors::ACCESSIBILITY));
}

fn show_error(core: &Core, id: u64, key: &'static str) {
    core.pill.update(|p, now| p.finished(id, PillPhase::Error, Some(pill::notice(key)), None, pill::ERROR_HOLD, now));
}

/// Tells the meeting's recorder this dictation isn't the call (decision 9), and each recorder taking over until key-up.
fn mark(core: &Arc<Core>, id: u64) {
    if !try_mark(core, id) {
        return;
    }
    let weak = Arc::downgrade(core);
    let _ = thread::Builder::new().name("dictation-mark".into()).spawn(move || loop {
        thread::sleep(MARK_RETRY);
        let Some(core) = weak.upgrade() else { return };
        if core.shutting_down() || !try_mark(&core, id) {
            return;
        }
    });
}

/// Tells the current recorder about dictation `id` once; whether to keep watching (the mic is recorded, key down).
fn try_mark(core: &Core, id: u64) -> bool {
    let this = &core.dictation;
    let marked = lock(&this.recording).as_ref().filter(|r| r.id == id).map(|r| r.marked.clone());
    let Some(marked) = marked else { return false };
    // `None` while the recorder restarts or stops, and without a meeting that records the mic.
    let Some(file) = core.meetings.controller.tap() else { return core.meetings.records_mic() };
    if marked.as_ref() == Some(&file) {
        return true;
    }
    // Not told yet, or told a recorder that has died since. One that died a moment ago is the watchdog's.
    if tap::dictation(&file, "start").is_err() {
        return core.meetings.records_mic();
    }
    let mut recording = lock(&this.recording);
    if let Some(r) = recording.as_mut().filter(|r| r.id == id) {
        r.marked = Some(file);
        return true;
    }
    // Let go while the recorder answered: the stretch ends right away.
    drop(recording);
    let _ = tap::dictation(&file, "end");
    false
}

/// The recorder ended the tap while the key may be held: the rest comes from Voice's own capture into the same buffer.
fn tap_ended(core: &Arc<Core>, id: u64, captured: Arc<Mutex<Captured>>) -> TapEnd {
    let weak = Arc::downgrade(core);
    Box::new(move || {
        let Some(core) = weak.upgrade().filter(|core| !core.shutting_down()) else { return };
        match lock(&core.dictation.recording).as_mut().filter(|r| r.id == id) {
            // The stretch ended with that recorder.
            Some(r) => r.marked = None,
            None => return,
        }
        // The tap is closed from its own reader thread. A recorder that lost its device but lives on is told at once.
        match reopen(&core, id, captured) {
            Ok(()) => {
                try_mark(&core, id);
            }
            Err(e) => audio_lost(&core, id, format!("The meeting's microphone ended and Voice's own didn't open: {e}")),
        }
    })
}

/// Nothing arrives any more: "No audio detected" until the key is up, and a notification why.
fn audio_lost(core: &Core, id: u64, body: String) {
    core.pill.update(|p, _| p.no_audio(id, true));
    core.notify(errors::TITLE_DICTATION, body);
}

/// Opens Voice's own microphone into recording `id`'s buffer in place of the stream that ended, dropped here.
fn reopen(core: &Arc<Core>, id: u64, captured: Arc<Mutex<Captured>>) -> Result<(), String> {
    // Opens number themselves over the whole dictation, so the capture's lines read in the order they happened.
    let about = {
        let mut c = lock(&captured);
        c.mic_opens += 1;
        MicOpen::reopen(id, c.mic_opens - 1)
    };
    let sink = audio_sink(Arc::downgrade(core), id, Arc::clone(&captured));
    let stream = core.svc.microphone.open_watched(sink, mic_lost(core, id, captured), about)?;
    let old = match lock(&core.dictation.recording).as_mut().filter(|r| r.id == id) {
        Some(r) => r.stream.replace(stream),
        // Let go meanwhile: the new capture closes again.
        None => Some(stream),
    };
    // Outside the recording lock: closing a capture joins its thread.
    drop(old);
    Ok(())
}

/// Voice's own microphone stopped (gone, or a Bluetooth headset's new format): it opens again, as in [`tap_ended`].
fn mic_lost(core: &Arc<Core>, id: u64, captured: Arc<Mutex<Captured>>) -> MicLost {
    let weak = Arc::downgrade(core);
    Box::new(move || {
        let Some(core) = weak.upgrade().filter(|core| !core.shutting_down() && holds(core, id)) else { return };
        let attempt = {
            let mut c = lock(&captured);
            c.reopens += 1;
            c.reopens
        };
        let result =
            if attempt > MIC_REOPENS { Err("it stopped again".to_string()) } else { reopen(&core, id, captured) };
        if let Err(e) = result {
            audio_lost(&core, id, format!("The microphone stopped during the dictation and didn't open again: {e}"));
        }
    })
}

fn audio_sink(core: Weak<Core>, id: u64, captured: Arc<Mutex<Captured>>) -> AudioSink {
    Box::new(move |block: &[i16]| {
        let Some(core) = core.upgrade() else { return };
        let now = Instant::now();
        let mut c = lock(&captured);
        if c.closed {
            return;
        }
        let first = c.armed_at.is_none();
        let armed_at = *c.armed_at.get_or_insert(now);
        c.pcm.extend_from_slice(block);
        let (level, heard) = c.meter.feed(block);
        let mut silent = None;
        if heard && !c.heard {
            c.heard = true;
            silent = c.no_audio.then_some(false);
            c.no_audio = false;
        }
        if !c.heard
            && !c.no_audio
            && level < level::ACTIVITY_LEVEL
            && now.saturating_duration_since(armed_at) >= level::NO_AUDIO_AFTER
        {
            c.no_audio = true;
            silent = Some(true);
        }
        let push = c.last_push.is_none_or(|at| now.saturating_duration_since(at) >= level::PUSH_INTERVAL);
        if push {
            c.last_push = Some(now);
        }
        drop(c);
        if first {
            core.pill.update(|p, _| p.listening(id));
            core.play_chime();
        }
        if let Some(silent) = silent {
            core.pill.update(|p, _| p.no_audio(id, silent));
        }
        if push && core.pill.read(|p| p.listening_to(id)) {
            core.sink.level(level);
        }
    })
}

/// macOS reads whether the focused app takes text on its own thread, so a slow app holds up neither press nor release.
#[cfg(target_os = "macos")]
fn read_target(core: &Arc<Core>, id: u64) {
    let weak = Arc::downgrade(core);
    let _ = thread::Builder::new().name("dictation-target".into()).spawn(move || {
        let Some(core) = weak.upgrade() else { return };
        let warning = core.svc.input.text_target() == TextTarget::NotSelected;
        core.pill.update(|p, _| p.target_warning(id, warning));
    });
}

/// Last defense for "a missed key-up must never leave recording on" (Ownkey #11): two key-up reads, or the longest.
fn watch(core: &Arc<Core>, id: u64, key: Key) {
    let weak = Arc::downgrade(core);
    let timing = core.svc.dictation_timing;
    let started = Instant::now();
    let _ = thread::Builder::new().name("dictation-watchdog".into()).spawn(move || {
        let mut up = 0;
        loop {
            thread::sleep(timing.watchdog);
            let Some(core) = weak.upgrade().filter(|core| !core.shutting_down() && holds(core, id)) else { return };
            up = if core.key_down(key) { 0 } else { up + 1 };
            if up >= 2 || started.elapsed() >= timing.longest {
                return stop_overrun(&core, id, up < 2);
            }
        }
    });
}

fn holds(core: &Core, id: u64) -> bool {
    lock(&core.dictation.recording).as_ref().is_some_and(|r| r.id == id)
}

/// Stops recording `id` from the watchdog, as a release would, never a newer one.
fn stop_overrun(core: &Arc<Core>, id: u64, too_long: bool) {
    let this = &core.dictation;
    let mut slot = lock(&this.recording);
    if slot.as_ref().map(|r| r.id) != Some(id) {
        return;
    }
    // Lock order: `recording`, then `ptt`; nothing takes them the other way round.
    lock(&this.ptt).release_all();
    let Some(recording) = slot.take() else { return };
    drop(slot);
    if too_long {
        log::warn!("dictation: stopped at the longest recording");
        let minutes = core.svc.dictation_timing.longest.as_secs().div_ceil(60);
        let body = format!("Dictation stopped after {minutes} minutes, the longest one recording can be.");
        core.notify(errors::TITLE_DICTATION, body);
    } else {
        log::warn!("dictation: the key read up but no release came; stopped");
    }
    end_recording(core, recording);
}

fn stop_recording(core: &Arc<Core>) {
    let Some(recording) = lock(&core.dictation.recording).take() else { return };
    end_recording(core, recording);
}

/// Closes a recording taken out of its slot and queues it for the worker.
fn end_recording(core: &Arc<Core>, mut recording: Recording) {
    let (pcm, heard) = close_recording(core, &mut recording);
    let held = recording.pressed.elapsed();
    // A key held to type (é, @) or for a shortcut; a Mac's key activity leaves Voice's own Cmd+C out.
    let typed = (cfg!(target_os = "macos") || !recording.posted_keys)
        && typed_during(recording.key, held, (core.svc.key_activity)());
    if typed {
        return drop_recording(core, recording.id, recording.mode, held, &pcm, TYPED);
    }
    let (phase, activity) = working(recording.mode);
    core.pill.update(|p, _| p.working(recording.id, phase, activity, None));
    let (id, mode, cfg, selection) = (recording.id, recording.mode, recording.cfg, recording.selection);
    let job = Job { id, mode, hold: held, cfg, pcm, heard, selection };
    let unsent = match lock(&core.dictation.queue).as_ref() {
        Some(queue) => queue.send(job).err().map(|unsent| unsent.0),
        None => Some(job),
    };
    if let Some(job) = unsent {
        // Voice is quitting: the worker is gone and nothing will process this recording.
        report(job.id, job.mode, job.hold, &job.pcm, Ending::Plain(CANCELLED));
    }
}

/// Closes the microphone first, so no audio arrives after the release is handled, then the meeting's stretch.
fn close_recording(core: &Core, recording: &mut Recording) -> (Vec<i16>, bool) {
    drop(recording.stream.take());
    if let Some(file) = recording.marked.take() {
        let _ = tap::dictation(&file, "end");
    }
    core.meetings.set_dictating(false);
    let (pcm, heard, meter) = take_audio(recording);
    // Keeps the meter calibrated to this microphone for the next press.
    *lock(&core.dictation.meter) = meter;
    (pcm, heard)
}

fn take_audio(recording: &mut Recording) -> (Vec<i16>, bool, LevelMeter) {
    let mut c = lock(&recording.captured);
    c.closed = true;
    (std::mem::take(&mut c.pcm), c.heard, c.meter.clone())
}

fn drop_recording(core: &Core, id: u64, mode: Mode, held: Duration, pcm: &[i16], why: &'static str) {
    core.pill.update(|p, _| p.dropped(id));
    report(id, mode, held, pcm, Ending::Plain(why));
}

/// macOS's one info line per recording: counts, durations, peak and error codes, never any text. Elsewhere nothing.
fn report(id: u64, mode: Mode, hold: Duration, pcm: &[i16], ending: Ending) {
    if !cfg!(target_os = "macos") {
        return;
    }
    let what = if mode == Mode::Dictate { "dictation" } else { "rewrite" };
    let how = match ending {
        Ending::Inserted(InsertMode::Paste, chars) => format!("inserted {chars} characters by pasting"),
        Ending::Inserted(InsertMode::Type, chars) => format!("inserted {chars} characters by typing"),
        Ending::Plain(how) => how.to_string(),
        Ending::Failed(code) => format!("failed ({code})"),
        Ending::Refused(code) => format!("not recorded ({code})"),
    };
    // Every capture delivers 16 kHz mono samples.
    let audio = Duration::from_secs_f64(pcm.len() as f64 / f64::from(voice_audio::SAMPLE_RATE));
    let (hold, audio, peak) = (hold.as_secs_f64(), audio.as_secs_f64(), level::peak_dbfs(pcm));
    log::info!("dictation: {what} {id} ended: {how} ({hold:.1} s held, {audio:.1} s of audio, peak {peak:.0} dBFS)");
}

/// Whether another key went down while modifier hotkey `key` was held (an F key repeats key-downs itself).
fn typed_during(key: Key, held: Duration, since_key_down: Option<Duration>) -> bool {
    let modifier = matches!(key, Key::RightAlt | Key::RightCommand | Key::RightCtrl | Key::RightShift);
    modifier && since_key_down.is_some_and(|since| since > TYPED_MARGIN && since < held)
}

fn work(core: Weak<Core>, jobs: Receiver<Job>) {
    for job in jobs {
        let Some(core) = core.upgrade() else { return };
        // On macOS a job queued just before Voice began quitting still gets its outcome line; elsewhere it stops here.
        let quitting = core.shutting_down();
        if quitting && !cfg!(target_os = "macos") {
            return;
        }
        let outcome = if quitting { Outcome::Quiet } else { process(&core, &job) };
        finish(&core, &job, outcome);
    }
}

fn finish(core: &Core, job: &Job, outcome: Outcome) {
    let id = job.id;
    let ending = match &outcome {
        Outcome::Inserted { chars, method, .. } | Outcome::Rewrote { chars, method } => {
            Ending::Inserted(*method, *chars)
        }
        Outcome::NothingHeard(how) => Ending::Plain(how),
        Outcome::Failed { notice, .. } => Ending::Failed(notice),
        Outcome::Quiet => Ending::Plain(CANCELLED),
    };
    #[cfg(target_os = "macos")]
    let nothing = matches!(outcome, Outcome::NothingHeard(_));
    let shown = match &outcome {
        Outcome::Inserted { no_text_box: true, .. } => {
            Some((PillPhase::Warning, Some(notices::SELECT_TEXT_BOX), None, pill::WARNING_HOLD))
        }
        Outcome::Inserted { words, .. } => Some((PillPhase::Inserted, None, Some(*words), pill::INSERTED_HOLD)),
        Outcome::Rewrote { .. } => Some((PillPhase::Rewrote, None, None, pill::INSERTED_HOLD)),
        // Differs from Ownkey on purpose: an empty capture showed the green "Done" check.
        Outcome::NothingHeard(_) => Some((PillPhase::NothingHeard, None, None, pill::NOTHING_HEARD_HOLD)),
        Outcome::Failed { notice, .. } => Some((PillPhase::Error, Some(*notice), None, pill::ERROR_HOLD)),
        Outcome::Quiet => None,
    };
    if let Some((phase, notice, words, hold)) = shown {
        core.pill.update(|p, now| p.finished(id, phase, notice.map(pill::notice), words, hold, now));
    }
    if let Outcome::Failed { notice, title, body } = outcome {
        // The pill and the tray say where to add the key, and Settings opens there.
        if notice == errors::NO_KEY {
            core.settings.open_next_at(missing_key_settings_page(&job.cfg, title));
        }
        core.notify(title, body);
    }
    // With the development switch on (never in a release build), keeps the audio of a miss; see [`dump`].
    #[cfg(target_os = "macos")]
    if nothing && core.opts.dump_empty_dictation {
        match dump::save(&core.opts.data_dir, id, &job.pcm) {
            Ok(path) => log::warn!("dictation: kept the audio of {id} in {}", path.display()),
            Err(error) => log::warn!("dictation: couldn't keep the audio of {id}: {error}"),
        }
    }
    report(id, job.mode, job.hold, &job.pcm, ending);
}

/// The Settings page a missing key sends the user to: API keys for a provider's own host, else the failed
/// step's form, where the key for its other server goes (`settings.html?page=`).
fn missing_key_settings_page(cfg: &Config, title: &str) -> &'static str {
    let (provider, page) = if title == errors::TITLE_REWRITE {
        (cfg.rewrite(), "rewriting")
    } else {
        (cfg.dictation_audio(), "transcription")
    };
    if shared_key_applies(&provider.provider, &provider.endpoint) {
        "keys"
    } else {
        page
    }
}

fn failed(notice: &'static str, title: &'static str, body: impl Into<String>) -> Outcome {
    Outcome::Failed { notice, title, body: body.into() }
}

fn provider_failed(error: &voice_core::ProviderError, step: Step) -> Outcome {
    let title = if step == Step::Transcribe { errors::TITLE_DICTATION } else { errors::TITLE_REWRITE };
    failed(errors::provider_notice(error), title, errors::provider_body(error, step))
}

/// `Err(Outcome::Quiet)` once Voice is quitting.
fn running(core: &Core) -> Result<(), Outcome> {
    (!core.shutting_down()).then_some(()).ok_or(Outcome::Quiet)
}

fn process(core: &Core, job: &Job) -> Outcome {
    let samples = job.pcm.len();
    if samples < MIN_SAMPLES {
        // No audio at all is "nothing heard"; an audible blip under the micro-tap gate is too short to send anywhere.
        return Outcome::NothingHeard(if samples == 0 { NOTHING_HEARD } else { TOO_SHORT });
    }
    if !job.heard && samples < MIN_SAMPLES_WITHOUT_ACTIVITY {
        return Outcome::NothingHeard(NOTHING_HEARD);
    }
    let audio = job.cfg.dictation_audio();
    if provider_requires_key(&audio.provider, &audio.endpoint) && audio.api_key.trim().is_empty() {
        let body = missing_key_message(&audio.provider, &audio.endpoint, Purpose::Dictation);
        return failed(errors::NO_KEY, errors::TITLE_DICTATION, body);
    }
    // Each step's `Err` is the outcome it ended with.
    let done = if job.mode == Mode::Dictate { dictate(core, job) } else { rewrite_selection(core, job) };
    done.unwrap_or_else(|outcome| outcome)
}

/// Transcribes the recording, showing "Loading model" while Orukeet still loads.
fn transcribe(core: &Core, job: &Job) -> Result<String, Outcome> {
    let audio = job.cfg.dictation_audio();
    let recognizer = core.svc.speech.recognizer(&audio).map_err(|e| provider_failed(&e, Step::Transcribe))?;
    if audio.provider == "orukeet" && core.svc.speech.local_status().state != voice_core::local::LocalState::Loaded {
        let (phase, activity) = working(job.mode);
        core.pill.update(|p, _| p.working(job.id, phase, activity, Some(pill::notice(notices::LOADING_MODEL))));
    }
    let recognized = recognizer.transcribe(&job.pcm, &job.cfg.dictation_hints());
    Ok(recognized.map_err(|e| provider_failed(&e, Step::Transcribe))?.text.trim().to_string())
}

fn dictate(core: &Core, job: &Job) -> Result<Outcome, Outcome> {
    let cfg = &job.cfg;
    let raw = transcribe(core, job)?;
    running(core)?;
    let mut text = cleanup::clean(&raw, &cfg.cleanup());
    if !text.is_empty() && cfg.auto_rewrite {
        core.pill.update(|p, _| p.working(job.id, PillPhase::Rewriting, Activity::Rewrite, None));
        let request = |text: &str| RewriteRequest {
            system: prompts::dictation_rewrite_prompt_for(cfg),
            user: text.to_string(),
            max_tokens: None,
        };
        match core.svc.speech.rewriter(&cfg.rewrite()).and_then(|rewriter| rewriter.rewrite(&request(&text))) {
            Ok(rewritten) if !rewritten.trim().is_empty() => text = rewritten.trim().to_string(),
            // An empty reply keeps the cleaned transcript (`ownkey.py:1469-1472`).
            Ok(_) => {}
            // Auto-rewrite never blocks insertion: the cleaned transcript goes in.
            Err(error) => {
                let body = match error.kind {
                    voice_core::ErrorKind::Auth | voice_core::ErrorKind::Provider => {
                        format!("{} Inserted the raw transcript.", error.message)
                    }
                    _ => "Rewrite failed. Inserted the raw transcript instead.".to_string(),
                };
                core.notify(errors::TITLE_REWRITE, body);
            }
        }
    }
    if text.is_empty() {
        return Ok(Outcome::NothingHeard(EMPTY_TRANSCRIPT));
    }
    thread::sleep(DICTATION_SETTLE);
    running(core)?;
    let no_text_box = core.svc.input.text_target() == TextTarget::NotSelected;
    if no_text_box {
        // Ownkey inserts anyway: many apps' text fields can't be detected.
        core.notify(errors::TITLE_NO_TEXT_BOX, "No text box selected. Click a text field and try again.".to_string());
    }
    let words = text.split_whitespace().count() as u32;
    let chars = text.chars().count();
    insert(core, cfg, &text)?;
    Ok(Outcome::Inserted { words, chars, method: insertion_mode(cfg), no_text_box })
}

fn rewrite_selection(core: &Core, job: &Job) -> Result<Outcome, Outcome> {
    let cfg = &job.cfg;
    // The copy taken at the press, or a second try once the key is up.
    let capture = match job.selection.wait(PRESS_CAPTURE_WAIT) {
        Some(Ok(selection)) if !selection.as_deref().is_none_or(|s| s.trim().is_empty()) => Ok(selection),
        // On macOS a copy that failed at the press is final; elsewhere the copy after the release tries again.
        Some(Err(error)) if cfg!(target_os = "macos") => Err(error),
        _ => {
            // This recording's key is up, but the next one may be down by the time Ctrl+C goes out.
            let held = hotkeys_of(core, cfg);
            core.svc.input.capture_selection(CAPTURE_TIMEOUT, &mut || wait_for_release(core, &held))
        }
    };
    running(core)?;
    let selection = match capture {
        Ok(Some(selection)) if !selection.trim().is_empty() => selection,
        // A failed copy shows as itself on macOS, and as no selection elsewhere.
        Err(error) if cfg!(target_os = "macos") => {
            return Err(failed(errors::input_notice(&error), errors::TITLE_REWRITE, error.to_string()))
        }
        _ => {
            let body = "Nothing selected. Highlight text, then hold the rewrite key and say what should change.";
            return Err(failed(errors::SELECT_TEXT, errors::TITLE_REWRITE, body));
        }
    };
    if prompts::selection_too_long(&selection) {
        let body = "The selection is too long to rewrite.";
        return Err(failed(errors::SELECTION_TOO_LONG, errors::TITLE_REWRITE, body));
    }
    let instruction = transcribe(core, job)?;
    running(core)?;
    if instruction.is_empty() {
        return Ok(Outcome::NothingHeard(EMPTY_TRANSCRIPT));
    }
    core.pill.update(|p, _| p.working(job.id, PillPhase::Rewriting, Activity::Rewrite, None));
    let rewrite = cfg.rewrite();
    if provider_requires_key(&rewrite.provider, &rewrite.endpoint) && rewrite.api_key.trim().is_empty() {
        let body = missing_key_message(&rewrite.provider, &rewrite.endpoint, Purpose::Rewrite);
        return Err(failed(errors::NO_KEY, errors::TITLE_REWRITE, body));
    }
    let result = core.svc.speech.rewriter(&rewrite).and_then(|rewriter| {
        rewriter.rewrite(&RewriteRequest {
            system: prompts::REWRITE_SELECTION_PROMPT.to_string(),
            user: prompts::selection_user_message(&instruction, &selection),
            max_tokens: None,
        })
    });
    let result = result.map_err(|e| provider_failed(&e, Step::Rewrite))?;
    if result.trim().is_empty() {
        let body = "The rewrite came back empty, so the selection is unchanged.";
        return Err(failed(errors::GENERIC, errors::TITLE_REWRITE, body));
    }
    thread::sleep(REWRITE_SETTLE);
    running(core)?;
    let written = result.trim();
    let chars = written.chars().count();
    insert(core, cfg, written)?;
    Ok(Outcome::Rewrote { chars, method: insertion_mode(cfg) })
}

/// The dictation and rewrite keys of the recording's settings and of the live ones.
fn hotkeys_of(core: &Core, cfg: &Config) -> Vec<Key> {
    let (keys, _) = hotkeys(cfg, core.opts.dev_mode);
    let (live, _) = hotkeys(&core.config(), core.opts.dev_mode);
    [Some(keys.dictate), keys.rewrite, Some(live.dictate), live.rewrite].into_iter().flatten().collect()
}

/// Waits until none of `held` is down, for at most [`DEFER_LIMIT`]. Fails once Voice quits.
fn wait_for_release(core: &Core, held: &[Key]) -> Result<(), InputError> {
    let quitting = || InputError::System("Voice is quitting.".into());
    let deadline = Instant::now() + DEFER_LIMIT;
    while held.iter().any(|&key| core.key_down(key)) && Instant::now() < deadline {
        if core.shutting_down() {
            return Err(quitting());
        }
        thread::sleep(DEFER_POLL);
    }
    // Checked again after the last read: a quit that began during it must not let the batch through.
    if core.shutting_down() {
        return Err(quitting());
    }
    Ok(())
}

/// Inserts once no hotkey is held: Ownkey pasted under a held Right Alt, so Ctrl+V became AltGr+V (ownkey 17.7).
fn insert(core: &Core, cfg: &Config, text: &str) -> Result<(), Outcome> {
    let held = hotkeys_of(core, cfg);
    let inserted = core.svc.input.insert(text, insertion_mode(cfg), &mut || wait_for_release(core, &held));
    inserted.map_err(|e| {
        if core.shutting_down() {
            return Outcome::Quiet;
        }
        failed(errors::input_notice(&e), errors::TITLE_DICTATION, e.to_string())
    })
}

/// The pill's working phase and activity for a recording's mode.
fn working(mode: Mode) -> (PillPhase, Activity) {
    match mode {
        Mode::Dictate => (PillPhase::Transcribing, Activity::Dictate),
        Mode::Rewrite => (PillPhase::Rewriting, Activity::Rewrite),
    }
}

fn insertion_mode(cfg: &Config) -> InsertMode {
    if cfg.paste_mode {
        InsertMode::Paste
    } else {
        InsertMode::Type
    }
}
