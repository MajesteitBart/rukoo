//! Sample key transitions independently of a handler blocked in a microphone callback.

mod common;

use common::{Keyboard, INTERVAL, PATIENCE};
use std::sync::mpsc;
use voice_input::HotkeyEvent::{Pressed, Released};
use voice_input::{HotkeyPoller, Key};

#[test]
fn a_hold_during_a_slow_release_handler_is_not_lost() {
    let key = Key::RightAlt;
    let keyboard = Keyboard::new(1, &[]);
    let (observed, events) = mpsc::channel();
    let (resume, waiter) = mpsc::channel();
    let mut wait_once = Some(waiter);
    let poller = HotkeyPoller::spawn_handler_with(vec![key], keyboard.state(), INTERVAL, move |event| {
        observed.send(event).unwrap();
        if event == Released(key) {
            if let Some(waiter) = wait_once.take() {
                waiter.recv_timeout(PATIENCE).unwrap();
            }
        }
    })
    .unwrap();
    let check_hold = || {
        assert_eq!(events.recv_timeout(PATIENCE).unwrap(), Pressed(key));
        assert_eq!(events.recv_timeout(PATIENCE).unwrap(), Released(key));
    };
    keyboard.set(key, true);
    keyboard.set(key, false);
    check_hold();
    keyboard.set(key, true);
    keyboard.set(key, false);
    resume.send(()).unwrap();
    check_hold();
    poller.join();
}

#[test]
fn rebinding_keeps_a_held_key_until_its_release() {
    let keyboard = Keyboard::new(1, &[Key::F13]);
    let (tx, rx) = mpsc::channel();
    let poller = HotkeyPoller::spawn_with(vec![Key::F13], tx, keyboard.state(), INTERVAL).unwrap();
    assert_eq!(rx.recv_timeout(PATIENCE).unwrap(), Pressed(Key::F13));
    poller.set_keys(vec![Key::F14]);
    keyboard.set(Key::F13, false);
    assert_eq!(rx.recv_timeout(PATIENCE).unwrap(), Released(Key::F13));
    keyboard.set(Key::F13, true);
    keyboard.set(Key::F14, true);
    assert_eq!(rx.recv_timeout(PATIENCE).unwrap(), Pressed(Key::F14));
    poller.join();
}
