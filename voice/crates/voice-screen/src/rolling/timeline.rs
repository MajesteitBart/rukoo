//! When each screenshot was on screen. A screenshot leaves the screen when the next one is taken or the stretch ends,
//! which can be long before its text is read, so that moment is kept here and not when the text arrives.

use voice_screen_files::history::Shot;

/// A shot to write, and whether its text is read.
pub type Change = (Shot, bool);

#[derive(Default)]
pub struct Timeline {
    /// The shots that wait for their text, and the newest while it is on screen.
    shots: Vec<Change>,
    /// The last of `shots` is still on screen.
    open: bool,
}

impl Timeline {
    /// A new screenshot replaces what was on screen. Returns the shot before it, and the new one without its text yet.
    pub fn take(&mut self, shot: Shot) -> impl Iterator<Item = Change> {
        let before = self.end(shot.t);
        self.shots.push((shot.clone(), false));
        self.open = true;
        before.into_iter().chain([(shot, false)])
    }

    /// What is on screen still was at `at`.
    pub fn seen(&mut self, at: u64) -> Option<Change> {
        let (shot, read) = self.shots.last_mut().filter(|_| self.open)?;
        shot.until = shot.until.max(at);
        Some((shot.clone(), *read))
    }

    /// What is on screen left it at `at`.
    pub fn end(&mut self, at: u64) -> Option<Change> {
        let last = self.seen(at)?;
        self.open = false;
        if last.1 {
            self.shots.pop();
        }
        Some(last)
    }

    /// The text of `file` is read.
    pub fn read(&mut self, file: &str, fill: impl FnOnce(&mut Shot)) -> Option<Shot> {
        let at = self.shots.iter().position(|(shot, _)| shot.file == file)?;
        fill(&mut self.shots[at].0);
        self.shots[at].1 = true;
        let shot = self.shots[at].0.clone();
        if !self.open || at + 1 < self.shots.len() {
            self.shots.remove(at);
        }
        Some(shot)
    }

    /// `file` couldn't be saved.
    pub fn lost(&mut self, file: &str) {
        let Some(at) = self.shots.iter().position(|(shot, _)| shot.file == file) else { return };
        self.open &= at + 1 < self.shots.len();
        self.shots.remove(at);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shot(t: u64) -> Shot {
        Shot {
            t,
            until: t,
            time: String::new(),
            file: t.to_string(),
            monitor: String::new(),
            width: 8,
            height: 8,
            ocr: "skipped".into(),
            language: None,
            text: String::new(),
        }
    }

    fn read(timeline: &mut Timeline, file: &str) -> Option<(u64, String)> {
        timeline.read(file, |s| s.text = format!("text {file}")).map(|s| (s.until, s.text))
    }

    #[test]
    fn a_shot_lasts_until_the_next_or_the_end_however_late_its_text_is() {
        let mut timeline = Timeline::default();
        assert_eq!(timeline.take(shot(10)).count(), 1);
        timeline.seen(15);
        assert_eq!(timeline.take(shot(20)).next().unwrap().0.until, 20);
        // Locked at 25; recording goes on at 100 and is locked again at 110, all before any text is there.
        assert_eq!(timeline.end(25).unwrap().0.until, 25);
        assert!(timeline.end(60).is_none() && timeline.seen(60).is_none());
        assert_eq!(timeline.take(shot(100)).count(), 1, "nothing before it was on screen");
        timeline.end(110);
        assert_eq!(read(&mut timeline, "20"), Some((25, "text 20".into())), "it went ahead of 10");
        assert_eq!(read(&mut timeline, "10"), Some((20, "text 10".into())));
        assert_eq!(read(&mut timeline, "100"), Some((110, "text 100".into())));
        assert!(timeline.shots.is_empty());
        assert_eq!(read(&mut timeline, "100"), None);
    }

    #[test]
    fn what_stays_on_screen_keeps_its_text() {
        let mut timeline = Timeline::default();
        let _ = timeline.take(shot(10)).count();
        read(&mut timeline, "10");
        let (seen, done) = timeline.seen(50).unwrap();
        assert!(done && seen.until == 50 && seen.text == "text 10");
        let _ = timeline.take(shot(60)).count();
        timeline.lost("60");
        assert!(timeline.seen(70).is_none() && timeline.shots.is_empty());
    }
}
