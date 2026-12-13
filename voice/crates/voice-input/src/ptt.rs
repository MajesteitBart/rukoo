//! Push-to-talk ported from Ownkey's `_on_press` and `_on_release`: one debounce flag, and a recording
//! keeps the hotkeys it started with, so its key-up still stops it after a Settings change.

use crate::{HotkeyEvent, Key};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Mode {
    Dictate,
    Rewrite,
}

/// The configured hotkeys. `rewrite: None` is Ownkey's `"off"`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HotkeyConfig {
    pub dictate: Key,
    pub rewrite: Option<Key>,
}

impl HotkeyConfig {
    /// The mode a key starts. The dictation key wins if both are the same.
    pub fn mode_for(&self, key: Key) -> Option<Mode> {
        (key == self.dictate).then_some(Mode::Dictate).or((self.rewrite == Some(key)).then_some(Mode::Rewrite))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    /// Call [`PushToTalk::recording_ended`] if the microphone doesn't open.
    Start(Mode),
    Stop,
}

/// Push-to-talk state, fed every [`HotkeyEvent`] in order; don't hold its lock while the mic opens.
#[derive(Clone, Debug)]
pub struct PushToTalk {
    live: HotkeyConfig,
    /// The hotkeys a running recording started with.
    recording: Option<HotkeyConfig>,
    /// The mode of the last press that started a recording, kept after a failed start.
    mode: Mode,
    /// A hotkey is held: the debounce flag.
    down: bool,
}

impl PushToTalk {
    pub fn new(config: HotkeyConfig) -> PushToTalk {
        PushToTalk { live: config, recording: None, mode: Mode::Dictate, down: false }
    }
    pub fn handle(&mut self, event: HotkeyEvent) -> Option<Action> {
        match event {
            HotkeyEvent::Pressed(key) => self.press(key).map(Action::Start),
            HotkeyEvent::Released(key) => self.release(key).then_some(Action::Stop),
        }
    }
    fn current(&self) -> HotkeyConfig {
        self.recording.unwrap_or(self.live)
    }
    fn press(&mut self, key: Key) -> Option<Mode> {
        if self.down {
            return None;
        }
        let mode = self.current().mode_for(key)?;
        self.down = true;
        self.mode = mode;
        self.recording = Some(self.live);
        Some(mode)
    }
    fn release(&mut self, key: Key) -> bool {
        if !self.down || self.current().mode_for(key) != Some(self.mode) {
            return false;
        }
        self.down = false;
        // A start that failed left nothing to stop.
        self.recording.take().is_some()
    }
    /// The recording ended without a release; the key stays debounced until it's released.
    pub fn recording_ended(&mut self) {
        self.recording = None;
    }
    /// Treats the held hotkey as released, for a key-up lost to a lock or sleep; true if one was recording.
    pub fn release_all(&mut self) -> bool {
        self.down = false;
        self.recording.take().is_some()
    }
    /// Settings changed the hotkeys; the poller applies them on its next sample.
    pub fn set_config(&mut self, config: HotkeyConfig) {
        self.live = config;
        // A hold that never started a recording may match no hotkey now, so it can't keep the debounce.
        if self.recording.is_none() {
            self.down = false;
        }
    }
    pub fn config(&self) -> HotkeyConfig {
        self.live
    }
    pub fn is_recording(&self) -> bool {
        self.recording.is_some()
    }
    pub fn is_down(&self) -> bool {
        self.down
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use HotkeyEvent::{Pressed, Released};

    const OWNKEY_DEFAULTS: HotkeyConfig = HotkeyConfig { dictate: Key::RightAlt, rewrite: Some(Key::RightCtrl) };

    #[test]
    fn a_failed_start_keeps_the_key_debounced_until_its_release() {
        let mut ptt = PushToTalk::new(OWNKEY_DEFAULTS);
        ptt.handle(Pressed(Key::RightCtrl));
        ptt.recording_ended(); // the microphone didn't open
        assert!(ptt.is_down());
        assert_eq!(ptt.handle(Pressed(Key::RightAlt)), None);
        assert_eq!(ptt.handle(Released(Key::RightCtrl)), None);
        assert!(!ptt.is_down());
        assert_eq!(ptt.handle(Pressed(Key::RightAlt)), Some(Action::Start(Mode::Dictate)));
    }

    #[test]
    fn a_running_recording_keeps_the_hotkeys_it_started_with() {
        let mut ptt = PushToTalk::new(OWNKEY_DEFAULTS);
        ptt.handle(Pressed(Key::RightAlt));
        ptt.set_config(HotkeyConfig { dictate: Key::F13, rewrite: Some(Key::F14) });
        assert!(ptt.is_down(), "a running recording keeps its debounce");
        assert_eq!(ptt.handle(Released(Key::RightAlt)), Some(Action::Stop));
        assert_eq!(ptt.handle(Pressed(Key::RightAlt)), None);
        assert_eq!(ptt.handle(Pressed(Key::F14)), Some(Action::Start(Mode::Rewrite)));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn release_all_stops_a_held_recording_once() {
        let mut ptt = PushToTalk::new(OWNKEY_DEFAULTS);
        assert_eq!(ptt.handle(Pressed(Key::RightAlt)), Some(Action::Start(Mode::Dictate)));
        assert!(ptt.release_all(), "the recording is stopped");
        assert!(!ptt.is_down() && !ptt.is_recording());
        assert_eq!(ptt.handle(Released(Key::RightAlt)), None);
        assert!(!ptt.release_all(), "no second stop");
        assert_eq!(ptt.handle(Pressed(Key::RightAlt)), Some(Action::Start(Mode::Dictate)), "the next hold works");
    }

    #[test]
    fn disabling_a_held_rewrite_key_after_a_failed_start_keeps_dictation_working() {
        let mut keys = PushToTalk::new(HotkeyConfig { dictate: Key::RightAlt, rewrite: Some(Key::RightShift) });
        assert_eq!(keys.handle(Pressed(Key::RightShift)), Some(Action::Start(Mode::Rewrite)));
        keys.recording_ended();
        keys.set_config(HotkeyConfig { dictate: Key::RightAlt, rewrite: None });
        assert_eq!(keys.handle(Released(Key::RightShift)), None);
        assert_eq!(keys.handle(Pressed(Key::RightAlt)), Some(Action::Start(Mode::Dictate)));
        assert_eq!(keys.handle(Released(Key::RightAlt)), Some(Action::Stop));
    }
}
