//! The rolling screen history (`voice/RECORDING.md`, "Screen history"): `<folder>/history/<day>/<day>_<time>.jpg`, each
//! with a `.json` of the same name holding when it was on screen and the text read on it. A saved range is a plain
//! folder of the same files, so everything that reads one reads the other. Only files with these names are ever removed.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub const HISTORY_DIR: &str = "history";
pub const SAVED_DIR: &str = "saved";
pub const TEXT_FILE: &str = "text.md";
pub const VIDEO_FILE: &str = "video.mp4";
/// The most the history may take, whatever its age.
pub const MAX_BYTES: u64 = 10 << 30;

/// A moment on this computer's clock. The platform side converts, as only it knows the time zone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Local {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

impl Local {
    pub fn date(&self) -> String {
        format!("{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }

    /// `2026-12-22 10:15:03`, for people.
    pub fn time(&self) -> String {
        format!("{} {:02}:{:02}:{:02}", self.date(), self.hour, self.minute, self.second)
    }

    /// `2026-12-22_10-15-03`, for file and folder names.
    pub fn stamp(&self) -> String {
        format!("{}_{:02}-{:02}-{:02}", self.date(), self.hour, self.minute, self.second)
    }
}

/// The `.json` next to a screenshot.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    /// Unix time in ms when it appeared, and when it was last seen unchanged.
    pub t: u64,
    pub until: u64,
    /// `t` on this computer's clock: `2026-12-22 10:15:03`.
    pub time: String,
    /// The screenshot's file name, in the same folder.
    pub file: String,
    pub monitor: String,
    pub width: u32,
    pub height: u32,
    /// `ok`, `none`, `skipped` or `failed`, as in a meeting's journal.
    pub ocr: String,
    pub language: Option<String>,
    pub text: String,
}

impl Shot {
    /// Where its `.json` is, in the folder that holds the screenshot.
    pub fn sidecar(&self, dir: &Path) -> PathBuf {
        dir.join(&self.file).with_extension("json")
    }

    /// Replaces the `.json` in one step, so a reader never sees half of it.
    pub fn write(&self, dir: &Path) -> io::Result<()> {
        let path = self.sidecar(dir);
        let tmp = path.with_extension("json.tmp");
        let written = File::create(&tmp)
            .and_then(|mut f| f.write_all(&serde_json::to_vec(self)?))
            .and_then(|()| fs::rename(&tmp, &path));
        if written.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        written
    }

    fn overlaps(&self, from: u64, to: u64) -> bool {
        self.t <= to && self.until.max(self.t) >= from
    }
}

/// `<day>/<day>_<time>-<ms>.jpg`, relative to the history folder.
pub fn shot_file(local: &Local, ms: u64) -> String {
    format!("{}/{}-{:03}.jpg", local.date(), local.stamp(), ms % 1000)
}

/// Whether `text` is `pattern` with a digit for each `0`.
fn shaped(text: &str, pattern: &str) -> bool {
    text.len() == pattern.len()
        && text.bytes().zip(pattern.bytes()).all(|(c, p)| if p == b'0' { c.is_ascii_digit() } else { c == p })
}

fn is_day(name: &str) -> bool {
    shaped(name, "0000-00-00")
}

/// The name shared by a screenshot and its `.json`, when `name` is one of theirs or a half-written one.
fn stem(name: &str) -> Option<&str> {
    let stem = [".jpg", ".json", ".jpg.tmp", ".json.tmp"].into_iter().find_map(|end| name.strip_suffix(end))?;
    shaped(stem, "0000-00-00_00-00-00-000").then_some(stem)
}

/// Says that Voice made the history folder. Without it nothing in there is read or removed.
const MARKER: &str = ".rukoo-voice";

/// Whether `history` is a folder Voice made, and not a link to another one.
fn is_ours(history: &Path) -> bool {
    fs::symlink_metadata(history).is_ok_and(|m| m.is_dir()) && history.join(MARKER).is_file()
}

/// Makes the history folder. One that is there already must be Voice's own or empty.
pub fn claim(history: &Path) -> io::Result<()> {
    if is_ours(history) {
        return Ok(());
    }
    if let Ok(meta) = fs::symlink_metadata(history) {
        if !meta.is_dir() || fs::read_dir(history)?.next().is_some() {
            let what = format!("{} is there already and isn't Voice's", history.display());
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, what));
        }
    }
    fs::create_dir_all(history)?;
    fs::write(history.join(MARKER), b"")
}

/// Makes the folder of `day` in the history. A link in its place would take the screenshots out of Voice's reach.
pub fn make_day(history: &Path, day: &str) -> io::Result<()> {
    let dir = history.join(day);
    fs::create_dir_all(&dir)?;
    match fs::symlink_metadata(&dir)?.is_dir() {
        true => Ok(()),
        false => Err(io::Error::other(format!("{} is a link", dir.display()))),
    }
}

/// The day folders with their names, oldest first. A folder that isn't Voice's history has none.
fn days(history: &Path) -> io::Result<Vec<(String, PathBuf)>> {
    if !is_ours(history) {
        return Ok(Vec::new());
    }
    let mut days: Vec<_> = fs::read_dir(history)?
        .flatten()
        // `file_type` doesn't follow a link, so a linked folder is never read or emptied.
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| Some((e.file_name().into_string().ok().filter(|n| is_day(n))?, e.path())))
        .collect();
    days.sort();
    Ok(days)
}

/// What the history holds after `prune`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Kept {
    pub shots: usize,
    pub bytes: u64,
}

/// Removes what was last on screen before `cutoff` (Unix ms), then the oldest until at most `max_bytes` are left.
/// A file that can't be removed now counts as kept and is tried again next time.
pub fn prune(history: &Path, cutoff: u64, max_bytes: u64) -> io::Result<Kept> {
    struct Group {
        seen: SystemTime,
        bytes: u64,
        paths: Vec<PathBuf>,
    }
    let days = days(history)?;
    // By name, so oldest first. The write time needs no file to be opened: the `.json` is written again while its
    // screenshot stays on screen.
    let mut groups: BTreeMap<String, Group> = BTreeMap::new();
    for (_, dir) in &days {
        for entry in fs::read_dir(dir)?.flatten() {
            let name = entry.file_name();
            let Some(stem) = name.to_str().and_then(stem) else { continue };
            let Ok(meta) = entry.metadata() else { continue };
            if !meta.is_file() {
                continue;
            }
            let group = groups.entry(stem.to_string()).or_insert(Group { seen: UNIX_EPOCH, bytes: 0, paths: vec![] });
            group.seen = group.seen.max(meta.modified().unwrap_or(UNIX_EPOCH));
            group.bytes += meta.len();
            group.paths.push(entry.path());
        }
    }
    let cutoff = UNIX_EPOCH + Duration::from_millis(cutoff);
    let mut kept = Kept { shots: groups.len(), bytes: groups.values().map(|g| g.bytes).sum() };
    for group in groups.values() {
        if group.seen >= cutoff && kept.bytes <= max_bytes {
            continue;
        }
        if group.paths.iter().filter(|path| fs::remove_file(path).is_err()).count() == 0 {
            kept.shots -= 1;
            kept.bytes -= group.bytes;
        }
    }
    for (_, dir) in &days {
        // Fails while anything is left in it, such as a file of the user's.
        let _ = fs::remove_dir(dir);
    }
    Ok(kept)
}

/// Removes every screenshot and its text, or says that some are left.
pub fn clear(history: &Path) -> io::Result<Kept> {
    // The year 3000: later than any file, and still a time Windows can hold.
    match prune(history, 32_503_680_000_000, 0)? {
        Kept { shots: 0, .. } => Ok(Kept::default()),
        Kept { shots, .. } => Err(io::Error::other(format!("{shots} screenshots could not be removed"))),
    }
}

/// The shots in one folder, in time order. A screenshot without a readable `.json` isn't listed.
pub fn read_folder(dir: &Path) -> io::Result<Vec<Shot>> {
    let mut shots = Vec::new();
    for entry in fs::read_dir(dir)?.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|n| n.ends_with(".json") && stem(n).is_some()) else { continue };
        let Some(shot) = fs::read(entry.path()).ok().and_then(|b| serde_json::from_slice::<Shot>(&b).ok()) else {
            continue;
        };
        // The text comes from a file anyone can edit: it names its own neighbour or nothing.
        let own = shot.file.strip_suffix(".jpg") == name.strip_suffix(".json");
        if own && dir.join(&shot.file).is_file() {
            shots.push(shot);
        }
    }
    shots.sort_by_key(|s| s.t);
    Ok(shots)
}

/// The shots on screen at some moment from `from` to `to` (Unix ms), with their folders, in time order. Their `t` and
/// `until` are cut to that range; `time` still says when one appeared. `first` and `last` are the range's local days.
pub fn range(history: &Path, from: u64, to: u64, first: &str, last: &str) -> io::Result<Vec<(PathBuf, Shot)>> {
    let days = days(history)?;
    // The shot on screen when the range starts can be from the day before.
    let start = days.partition_point(|(day, _)| day.as_str() < first).saturating_sub(1);
    let mut found = Vec::new();
    for (_, dir) in days[start..].iter().take_while(|(day, _)| day.as_str() <= last) {
        for mut shot in read_folder(dir)?.into_iter().filter(|s| s.overlaps(from, to)) {
            (shot.t, shot.until) = (shot.t.max(from), shot.until.clamp(from, to));
            found.push((dir.clone(), shot));
        }
    }
    found.sort_by_key(|(_, shot)| shot.t);
    Ok(found)
}

/// Copies `shots` into the new folder `out`, with `text.md` holding all their text by time. Returns how many it copied:
/// one that expired meanwhile is left out.
pub fn save(shots: &[(PathBuf, Shot)], out: &Path) -> io::Result<usize> {
    if let Some(parent) = out.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::create_dir(out)?;
    let mut text = String::new();
    let (mut copied, mut previous) = (0, None);
    for (dir, shot) in shots {
        match fs::copy(dir.join(&shot.file), out.join(&shot.file)) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            done => done?,
        };
        shot.write(out)?;
        copied += 1;
        if !shot.text.is_empty() && previous != Some(&shot.text) {
            text.push_str(&format!("## {}\n\n{}\n\n", shot.time, shot.text));
            previous = Some(&shot.text);
        }
    }
    fs::write(out.join(TEXT_FILE), text)?;
    Ok(copied)
}

/// `90s`, `5m`, `2h` or `1d` in ms.
pub fn parse_span(text: &str) -> Option<u64> {
    let unit = match text.chars().last()? {
        's' => 1_000,
        'm' => 60_000,
        'h' => 3_600_000,
        'd' => 86_400_000,
        _ => return None,
    };
    text[..text.len() - 1].parse::<u64>().ok().filter(|n| *n > 0)?.checked_mul(unit)
}

/// Year, month and day; hour, minute and second.
pub type Date = (u16, u8, u8);
pub type Time = (u8, u8, u8);

/// `10:15`, `10:15:30`, or either after a date (`2026-12-22 10:15`, also with a `T`). Without a date the day is `None`.
pub fn parse_time(text: &str) -> Option<(Option<Date>, Time)> {
    let (date, time) = match text.split_once([' ', 'T']) {
        Some((date, time)) => (Some(date), time),
        None => (None, text),
    };
    let date = match date {
        Some(d) if is_day(d) => Some((d[..4].parse().ok()?, d[5..7].parse().ok()?, d[8..].parse().ok()?)),
        Some(_) => return None,
        None => None,
    };
    let time = if shaped(time, "00:00") { format!("{time}:00") } else { time.to_string() };
    if !shaped(&time, "00:00:00") {
        return None;
    }
    let (h, m, s): (u8, u8, u8) = (time[..2].parse().ok()?, time[3..5].parse().ok()?, time[6..].parse().ok()?);
    (h < 24 && m < 60 && s < 60).then_some((date, (h, m, s)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testdir::TempDir;

    const SECOND: u64 = 1_000;
    /// 2026-12-22 10:00:00 in a zone without an offset.
    const TEN: u64 = 1_797_933_600_000;

    fn local(t: u64) -> Local {
        let s = (t - TEN) / SECOND;
        Local {
            year: 2026,
            month: 12,
            day: 22,
            hour: 10 + (s / 3600) as u8,
            minute: (s / 60 % 60) as u8,
            second: (s % 60) as u8,
        }
    }

    /// Writes a shot as the recorder does, with file times that match.
    fn put(history: &Path, t: u64, until: u64, text: &str) -> PathBuf {
        claim(history).unwrap();
        let path = history.join(shot_file(&local(t), t));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, vec![7; 100]).unwrap();
        let file = path.file_name().unwrap().to_str().unwrap().to_string();
        let (time, monitor) = (local(t).time(), "one".to_string());
        let shot = Shot {
            t,
            until,
            time,
            file,
            monitor,
            width: 8,
            height: 8,
            ocr: "ok".into(),
            language: None,
            text: text.into(),
        };
        shot.write(path.parent().unwrap()).unwrap();
        for (p, at) in [(path.clone(), t), (path.with_extension("json"), until)] {
            let f = File::options().write(true).open(p).unwrap();
            f.set_modified(UNIX_EPOCH + Duration::from_millis(at)).unwrap();
        }
        path
    }

    fn texts(history: &Path, from: u64, to: u64) -> Vec<String> {
        range(history, from, to, "2026-12-22", "2026-12-22").unwrap().into_iter().map(|(_, s)| s.text).collect()
    }

    #[test]
    fn names_sort_by_time_and_say_when() {
        assert_eq!(shot_file(&local(TEN + 63_412), TEN + 63_412), "2026-12-22/2026-12-22_10-01-03-412.jpg");
        assert_eq!(stem("2026-12-22_10-01-03-412.json"), Some("2026-12-22_10-01-03-412"));
        for other in ["holiday.jpg", "2026-12-22_10-01-03-412.png", "2026-12-22_10-01-03-412-edit.jpg", "x.json"] {
            assert_eq!(stem(other), None, "{other}");
        }
    }

    #[test]
    fn a_range_starts_with_what_was_on_screen_and_skips_gaps() {
        let temp = TempDir::new("history-range");
        let dir = temp.path();
        put(dir, TEN, TEN + 60 * SECOND, "early");
        put(dir, TEN + 60 * SECOND, TEN + 600 * SECOND, "still there");
        put(dir, TEN + 1_200 * SECOND, TEN + 1_260 * SECOND, "after a break");
        assert_eq!(texts(dir, TEN + 300 * SECOND, TEN + 1_230 * SECOND), ["still there", "after a break"]);
        // Five minutes of something that stayed for longer are five minutes, also in a video.
        let shots = range(dir, TEN + 100 * SECOND, TEN + 400 * SECOND, "2026-12-22", "2026-12-22").unwrap();
        assert_eq!(shots.iter().map(|(_, s)| s.until - s.t).collect::<Vec<_>>(), [300 * SECOND]);
        assert_eq!(shots[0].1.time, "2026-12-22 10:01:00");
        // Nothing was recorded in the break, and the shot before it doesn't stand in for it.
        assert!(texts(dir, TEN + 700 * SECOND, TEN + 1_100 * SECOND).is_empty());
        assert!(texts(&dir.join("missing"), TEN, TEN).is_empty());
    }

    #[test]
    fn a_range_finds_the_shot_left_on_screen_since_the_day_before() {
        let temp = TempDir::new("history-midnight");
        let dir = temp.path();
        put(dir, TEN, TEN + 20 * 3_600 * SECOND, "overnight");
        let next = range(dir, TEN + 15 * 3_600 * SECOND, TEN + 16 * 3_600 * SECOND, "2026-12-23", "2026-12-23");
        assert_eq!(next.unwrap().len(), 1);
    }

    #[test]
    fn old_shots_expire_with_their_text_and_nothing_else_does() {
        let temp = TempDir::new("history-prune");
        let dir = temp.path();
        let old = put(dir, TEN, TEN + SECOND, "old");
        // Appeared before the cutoff but was still on screen after it.
        let seen = put(dir, TEN + 2 * SECOND, TEN + 90 * SECOND, "seen");
        let new = put(dir, TEN + 100 * SECOND, TEN + 101 * SECOND, "new");
        let mine = old.with_file_name("holiday.jpg");
        fs::write(&mine, b"mine").unwrap();
        fs::create_dir(dir.join("notes")).unwrap();
        let kept = prune(dir, TEN + 60 * SECOND, MAX_BYTES).unwrap();
        assert_eq!(kept.shots, 2);
        assert!(!old.exists() && !old.with_extension("json").exists());
        assert!(seen.exists() && new.exists());
        let one = kept.bytes / 2;
        assert_eq!(prune(dir, 0, one + 20).unwrap().shots, 1, "over the limit the oldest goes first");
        assert!(!seen.exists() && new.exists());
        assert_eq!(clear(dir).unwrap(), Kept::default());
        assert!(!new.exists() && mine.exists() && dir.join("notes").is_dir());
        fs::remove_file(&mine).unwrap();
        clear(dir).unwrap();
        assert!(!mine.parent().unwrap().exists());
    }

    #[test]
    fn a_history_folder_voice_did_not_make_is_left_alone() {
        let temp = TempDir::new("history-ours");
        let theirs = temp.path().join("theirs").join(HISTORY_DIR);
        let photo = theirs.join("2026-12-22/2026-12-22_10-00-00-000.jpg");
        fs::create_dir_all(photo.parent().unwrap()).unwrap();
        fs::write(&photo, b"mine").unwrap();
        assert_eq!(claim(&theirs).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(clear(&theirs).unwrap(), Kept::default());
        assert!(photo.exists());
        let empty = temp.path().join("empty").join(HISTORY_DIR);
        fs::create_dir_all(&empty).unwrap();
        claim(&empty).unwrap();
        claim(&empty).unwrap();
        #[cfg(windows)]
        {
            // A junction to a real history, and one in the place of a day.
            let real = temp.path().join("real");
            let kept = put(&real, TEN, TEN, "real");
            let link = |at: &Path, to: &Path| {
                let made = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(at).arg(to).output();
                assert!(made.unwrap().status.success());
            };
            let linked = temp.path().join("linked");
            link(&linked, &real);
            assert!(claim(&linked).is_err());
            clear(&linked).unwrap();
            make_day(&empty, "2026-12-21").unwrap();
            link(&empty.join("2026-12-22"), kept.parent().unwrap());
            assert!(make_day(&empty, "2026-12-22").is_err());
            clear(&empty).unwrap();
            assert!(kept.exists());
            for link in [linked, empty.join("2026-12-22")] {
                fs::remove_dir(link).unwrap();
            }
        }
    }

    #[test]
    fn a_saved_range_is_a_folder_of_its_own() {
        let temp = TempDir::new("history-save");
        let dir = temp.path();
        let history = dir.join(HISTORY_DIR);
        put(&history, TEN, TEN + SECOND, "Invoice 12");
        put(&history, TEN + SECOND, TEN + 2 * SECOND, "Invoice 12");
        let gone = put(&history, TEN + 2 * SECOND, TEN + 3 * SECOND, "gone");
        put(&history, TEN + 3 * SECOND, TEN + 4 * SECOND, "Budget");
        let shots = range(&history, TEN, TEN + 10 * SECOND, "2026-12-22", "2026-12-22").unwrap();
        fs::remove_file(gone).unwrap();
        let out = dir.join(SAVED_DIR).join("one");
        assert_eq!(save(&shots, &out).unwrap(), 3);
        clear(&history).unwrap();
        assert_eq!(read_folder(&out).unwrap().len(), 3);
        let text = fs::read_to_string(out.join(TEXT_FILE)).unwrap();
        assert_eq!(text.matches("Invoice 12").count(), 1, "text that stayed is written once");
        assert!(text.contains("## 2026-12-22 10:00:03\n\nBudget"));
        assert_eq!(save(&shots, &out).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
    }

    #[test]
    fn a_changed_json_cannot_name_another_file() {
        let temp = TempDir::new("history-names");
        let dir = temp.path();
        let path = put(dir, TEN, TEN, "x");
        let day = path.parent().unwrap();
        let mut shot = read_folder(day).unwrap().remove(0);
        let sidecar = shot.sidecar(day);
        shot.file = "../../secret.jpg".into();
        fs::write(sidecar, serde_json::to_vec(&shot).unwrap()).unwrap();
        assert!(read_folder(day).unwrap().is_empty());
    }

    #[test]
    fn spans_and_times() {
        assert_eq!(parse_span("90s"), Some(90_000));
        assert_eq!(parse_span("5m"), Some(300_000));
        assert_eq!(parse_span("2h"), Some(7_200_000));
        for bad in ["", "m", "0m", "-5m", "5", "5 m", "5µ"] {
            assert_eq!(parse_span(bad), None, "{bad}");
        }
        assert_eq!(parse_time("10:15"), Some((None, (10, 15, 0))));
        assert_eq!(parse_time("2026-12-22 10:15:30"), Some((Some((2026, 12, 22)), (10, 15, 30))));
        assert_eq!(parse_time("2026-12-22T09:05"), Some((Some((2026, 12, 22)), (9, 5, 0))));
        for bad in ["24:00", "10:60", "1015", "22-12-2026 10:15", "10:15:30:1", "é0:15"] {
            assert_eq!(parse_time(bad), None, "{bad}");
        }
    }
}
