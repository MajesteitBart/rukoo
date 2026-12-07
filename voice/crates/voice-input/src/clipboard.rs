//! Clipboard save and restore around a paste or a capture. Unlike Ownkey, Voice puts the snapshot
//! back once the target had time to read its text, unless someone copied or the target still hangs.

use crate::strokes::{self, Stroke};
use crate::InputError;
use std::sync::{Condvar, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

/// Ownkey's "small delay so clipboard is ready" before Ctrl+V.
const PASTE_SETTLE: Duration = Duration::from_millis(50);
/// Apps read the clipboard after handling Ctrl+V, a busy app or a remote desktop late; this is the floor.
const RESTORE_AFTER: Duration = Duration::from_millis(2000);
/// How long the target may take to answer before the dictation stays on the clipboard.
const TARGET_ANSWER: Duration = Duration::from_millis(1000);
/// Ownkey's pause between typed characters.
pub(crate) const TYPE_PACE: Duration = Duration::from_millis(5);
/// Ownkey lets the foreground app settle before Ctrl+C, longer on the retry.
const COPY_SETTLE: [Duration; 2] = [Duration::from_millis(50), Duration::from_millis(150)];
const COPY_POLL: Duration = Duration::from_millis(20);

pub(crate) trait Clipboard {
    type Snapshot;
    fn sequence(&self) -> u32;
    /// Whether another app's copy can be read without the system asking the user (macOS 15.4 asks).
    fn may_read(&self) -> bool {
        true
    }
    fn snapshot(&mut self) -> Result<Self::Snapshot, InputError>;
    /// Puts `text` on, hidden from history, with the sequence number read before the clipboard closed.
    fn set_text(&mut self, text: &str) -> Result<u32, InputError>;
    fn text(&mut self) -> Result<(Option<String>, u32), InputError>;
    /// Puts the snapshot back unless the sequence, read as late as possible, isn't `expected`.
    fn restore(&mut self, snapshot: &Self::Snapshot, expected: Option<u32>) -> Result<bool, InputError>;
}

pub(crate) trait Keyboard {
    fn send(&mut self, strokes: &[Stroke]) -> Result<(), InputError>;
    #[cfg(target_os = "macos")]
    fn send_text(&mut self, text: &str) -> Result<(), InputError>;
}

/// Runs before every batch of keys, waiting while a held key would change them, or returns an error.
pub type BeforeKeys<'a> = &'a mut dyn FnMut() -> Result<(), InputError>;

/// Calls [`BeforeKeys`] right before each batch, after any clipboard wait.
pub(crate) struct Guarded<'a, K> {
    pub keyboard: K,
    pub before: BeforeKeys<'a>,
}

impl<K: Keyboard> Keyboard for Guarded<'_, K> {
    fn send(&mut self, strokes: &[Stroke]) -> Result<(), InputError> {
        (self.before)()?;
        self.keyboard.send(strokes)
    }
    #[cfg(target_os = "macos")]
    fn send_text(&mut self, text: &str) -> Result<(), InputError> {
        (self.before)()?;
        self.keyboard.send_text(text)
    }
}

pub(crate) fn type_text(text: &str, keyboard: &mut impl Keyboard) -> Result<(), InputError> {
    for batch in strokes::typing(text) {
        keyboard.send(&batch)?;
        thread::sleep(TYPE_PACE);
    }
    Ok(())
}

/// Pastes with Ctrl+V; a `clipboard-restore` thread holding the turn restores once the target answers.
pub(crate) fn paste<C, A>(
    text: &str,
    mut clipboard: C,
    mut keyboard: impl Keyboard,
    target: impl FnOnce() -> A,
) -> Result<(), InputError>
where
    C: Clipboard + Send + 'static,
    C::Snapshot: Send + 'static,
    A: Fn(Duration) -> bool + Send + 'static,
{
    let turn = enter();
    let snapshot = if clipboard.may_read() { Some(clipboard.snapshot()?) } else { None };
    let before = clipboard.sequence();
    let ours = match clipboard.set_text(text) {
        Ok(ours) => ours,
        Err(err) => {
            let after = clipboard.sequence();
            if let Some(snapshot) = snapshot.as_ref().filter(|_| after != before) {
                // It may have emptied the clipboard before it failed.
                let _ = clipboard.restore(snapshot, Some(after));
            }
            return Err(err);
        }
    };
    thread::sleep(PASTE_SETTLE);
    if let Err(err) = keyboard.send(&strokes::paste()) {
        // Nothing will read our text, so put the user's clipboard back now.
        restore_if_unchanged(&mut clipboard, snapshot.as_ref(), ours);
        return Err(err);
    }
    let answers = target();
    let _ = thread::Builder::new().name("clipboard-restore".into()).spawn(move || {
        if snapshot.is_some() {
            thread::sleep(RESTORE_AFTER);
            if answers(TARGET_ANSWER) {
                restore_if_unchanged(&mut clipboard, snapshot.as_ref(), ours);
            }
        }
        drop(turn);
    });
    Ok(())
}

/// Puts the snapshot back unless someone copied after our text got `ours`; `restore` checks again.
fn restore_if_unchanged<C: Clipboard>(clipboard: &mut C, snapshot: Option<&C::Snapshot>, ours: u32) {
    if let Some(snapshot) = snapshot.filter(|_| clipboard.sequence() == ours) {
        let _ = clipboard.restore(snapshot, Some(ours));
    }
}

/// Copies the selection with Ctrl+C, then restores the user's clipboard if Voice may read it.
pub(crate) fn capture<C: Clipboard>(
    mut clipboard: C,
    mut keyboard: impl Keyboard,
    timeout: Duration,
) -> Result<Option<String>, InputError> {
    let _turn = enter();
    let snapshot = if clipboard.may_read() { Some(clipboard.snapshot()?) } else { None };
    let original = clipboard.sequence();
    let copied = copy_selection(&mut clipboard, &mut keyboard, timeout);
    // The selection's copy is what goes; a copy the user makes after it stays.
    let selection = match &copied {
        Ok(Some((_, seen))) => *seen,
        _ => clipboard.sequence(),
    };
    if let Some(snapshot) = snapshot.filter(|_| selection != original) {
        // A failed restore leaves the selection on the clipboard, as Ownkey always did.
        let _ = clipboard.restore(&snapshot, Some(selection));
    }
    copied.map(|copied| copied.map(|(text, _)| text))
}

fn copy_selection(
    clipboard: &mut impl Clipboard,
    keyboard: &mut impl Keyboard,
    timeout: Duration,
) -> Result<Option<(String, u32)>, InputError> {
    for settle in COPY_SETTLE {
        thread::sleep(settle);
        let before = clipboard.sequence();
        keyboard.send(&strokes::copy())?;
        let deadline = Instant::now() + timeout;
        loop {
            if clipboard.sequence() != before {
                match clipboard.text() {
                    Ok((Some(text), seen)) if !text.is_empty() => return Ok(Some((text, seen))),
                    // Still being written, or no text (yet).
                    Ok(_) | Err(InputError::ClipboardBusy) => {}
                    Err(err) => return Err(err),
                }
            }
            if Instant::now() >= deadline {
                break;
            }
            thread::sleep(COPY_POLL);
        }
    }
    Ok(None)
}

/// Serializes clipboard work: a delayed restore must end before the next snapshot, or it holds our text.
static BUSY: Mutex<bool> = Mutex::new(false);
static FREED: Condvar = Condvar::new();

pub(crate) fn enter() -> Turn {
    let mut busy = BUSY.lock().unwrap_or_else(PoisonError::into_inner);
    while *busy {
        busy = FREED.wait(busy).unwrap_or_else(PoisonError::into_inner);
    }
    *busy = true;
    Turn(())
}

pub fn wait_for_restore() {
    drop(enter());
}

pub(crate) struct Turn(());

impl Drop for Turn {
    fn drop(&mut self) {
        *BUSY.lock().unwrap_or_else(PoisonError::into_inner) = false;
        FREED.notify_all();
    }
}
