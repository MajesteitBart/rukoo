//! Hotkey changes read from physical key state (ownkey-windows #11): a hook that misses
//! `LowLevelHooksTimeout` loses key-ups, so one thread samples keys every 40 ms and queues changes
//! for a handler thread. A key-up the system never reports is left to dictation's watchdog.

use crate::{InputError, Key};
use std::panic::{self, AssertUnwindSafe};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::Duration;

/// How often key state is sampled: about 0.1% of one core, where 20 ms cost 0.65% (measured for Ownkey).
pub const POLL_INTERVAL: Duration = Duration::from_millis(40);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum HotkeyEvent {
    Pressed(Key),
    Released(Key),
}

impl HotkeyEvent {
    pub fn key(self) -> Key {
        match self {
            HotkeyEvent::Pressed(key) | HotkeyEvent::Released(key) => key,
        }
    }
}

enum Dispatch {
    Event(HotkeyEvent),
    Run(Box<dyn FnOnce() + Send>),
}

#[derive(Debug, Default)]
struct Shared {
    stopped: Mutex<bool>,
    pending_keys: Mutex<Option<Vec<Key>>>,
    wake: Condvar,
    /// The dispatcher's queue; stopping drops it, so the dispatcher ends once the poller's sender goes too.
    queue: Mutex<Option<Sender<Dispatch>>>,
}

impl Shared {
    fn stop(&self) {
        *self.stopped.lock().unwrap_or_else(PoisonError::into_inner) = true;
        self.queue.lock().unwrap_or_else(PoisonError::into_inner).take();
        self.wake.notify_all();
    }
    fn is_stopped(&self) -> bool {
        *self.stopped.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Runs work on the `hotkey-callbacks` thread after its queued events, never between a press and its start.
#[derive(Clone, Debug)]
pub struct InOrder(Arc<Shared>);

impl InOrder {
    /// Yields once `work` ran, disconnects if it panicked or the poller stopped; never wait in the handler.
    pub fn run(&self, work: impl FnOnce() + Send + 'static) -> Option<Receiver<()>> {
        let (done, finished) = mpsc::channel();
        let queue = self.0.queue.lock().unwrap_or_else(PoisonError::into_inner);
        let work = Box::new(move || {
            work();
            let _ = done.send(());
        });
        queue.as_ref()?.send(Dispatch::Run(work)).ok()?;
        Some(finished)
    }
}

/// Polls on a `hotkeys` thread; dropping stops it without waiting, as a handler may drop its own poller.
#[derive(Debug)]
pub struct HotkeyPoller {
    shared: Arc<Shared>,
    poller: Option<JoinHandle<()>>,
    dispatcher: Option<JoinHandle<()>>,
}

impl HotkeyPoller {
    /// Runs `handler` for every change, in order, on a `hotkey-callbacks` thread; a held key is a press.
    pub fn spawn_handler<H>(keys: Vec<Key>, handler: H) -> Result<HotkeyPoller, InputError>
    where
        H: FnMut(HotkeyEvent) + Send + 'static,
    {
        HotkeyPoller::spawn_handler_with(keys, crate::sys::key_state()?, POLL_INTERVAL, handler)
    }
    pub fn spawn_with<S>(
        keys: Vec<Key>,
        tx: Sender<HotkeyEvent>,
        key_state: S,
        interval: Duration,
    ) -> Result<Self, InputError>
    where
        S: FnMut(Key) -> bool + Send + 'static,
    {
        let shared = Arc::new(Shared::default());
        let polling = Arc::clone(&shared);
        let poller =
            spawn("hotkeys", move || poll(keys, key_state, interval, |event| tx.send(event).is_ok(), &polling))?;
        Ok(HotkeyPoller { shared, poller: Some(poller), dispatcher: None })
    }
    pub fn spawn_handler_with<S, H>(
        keys: Vec<Key>,
        key_state: S,
        interval: Duration,
        handler: H,
    ) -> Result<Self, InputError>
    where
        S: FnMut(Key) -> bool + Send + 'static,
        H: FnMut(HotkeyEvent) + Send + 'static,
    {
        let shared = Arc::new(Shared::default());
        let (tx, rx) = mpsc::channel();
        *shared.queue.lock().unwrap_or_else(PoisonError::into_inner) = Some(tx.clone());
        let dispatching = Arc::clone(&shared);
        let dispatcher = spawn("hotkey-callbacks", move || dispatch(rx, &dispatching, handler))?;
        // If polling can't start, its sender is dropped, the queue's goes with the stop and the dispatcher ends.
        let (polling, send) = (Arc::clone(&shared), move |event| tx.send(Dispatch::Event(event)).is_ok());
        let poller = spawn("hotkeys", move || poll(keys, key_state, interval, send, &polling));
        let poller = poller.inspect_err(|_| shared.stop())?;
        Ok(HotkeyPoller { shared, poller: Some(poller), dispatcher: Some(dispatcher) })
    }
    /// Stops polling without waiting, so a handler can call it. Queued changes are dropped, as in Ownkey.
    pub fn stop(&self) {
        self.shared.stop();
    }
    pub fn in_order(&self) -> Option<InOrder> {
        self.dispatcher.as_ref().map(|_| InOrder(Arc::clone(&self.shared)))
    }
    /// New bindings from the next sample; a removed key is watched until its release, so its recording ends.
    pub fn set_keys(&self, keys: Vec<Key>) {
        *self.shared.pending_keys.lock().unwrap_or_else(PoisonError::into_inner) = Some(keys);
    }
    /// Stops and waits for both threads, except the caller's own.
    pub fn join(mut self) {
        self.stop();
        for thread in [self.poller.take(), self.dispatcher.take()].into_iter().flatten() {
            if thread.thread().id() != thread::current().id() {
                let _ = thread.join();
            }
        }
    }
}

impl Drop for HotkeyPoller {
    fn drop(&mut self) {
        self.stop();
    }
}

fn spawn(name: &str, run: impl FnOnce() + Send + 'static) -> Result<JoinHandle<()>, InputError> {
    let thread = thread::Builder::new().name(name.into()).spawn(run);
    thread.map_err(|err| InputError::System(format!("Could not start the hotkey listener: {err}")))
}

/// Reads every key each `interval` and sends each change; `send` returns `false` once nobody listens.
fn poll<S, T>(mut keys: Vec<Key>, mut key_state: S, interval: Duration, mut send: T, shared: &Shared)
where
    S: FnMut(Key) -> bool,
    T: FnMut(HotkeyEvent) -> bool,
{
    // Starts with nothing held, so a key already down counts as a press, as key repeat did for Ownkey.
    let mut sampled: Vec<(Key, bool)> = Vec::new();
    loop {
        keys = shared.pending_keys.lock().unwrap_or_else(PoisonError::into_inner).take().unwrap_or(keys);
        sampled.retain(|(key, down)| *down || keys.contains(key));
        for &key in &keys {
            if !sampled.iter().any(|(k, _)| *k == key) {
                sampled.push((key, false));
            }
        }
        for (key, was_down) in &mut sampled {
            let down = key_state(*key);
            if down != *was_down {
                *was_down = down;
                let event = if down { HotkeyEvent::Pressed(*key) } else { HotkeyEvent::Released(*key) };
                if shared.is_stopped() || !send(event) {
                    return;
                }
            }
        }
        let stopped = shared.stopped.lock().unwrap_or_else(PoisonError::into_inner);
        let wait = shared.wake.wait_timeout_while(stopped, interval, |stopped| !*stopped);
        if *wait.unwrap_or_else(PoisonError::into_inner).0 {
            return;
        }
    }
}

fn dispatch(rx: Receiver<Dispatch>, shared: &Shared, mut handler: impl FnMut(HotkeyEvent)) {
    for item in rx.iter().take_while(|_| !shared.is_stopped()) {
        // One failed recording must not end push-to-talk; the panic hook has already reported it.
        let _ = panic::catch_unwind(AssertUnwindSafe(|| match item {
            Dispatch::Event(event) => handler(event),
            Dispatch::Run(work) => work(),
        }));
    }
}
