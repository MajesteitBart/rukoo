//! `rukoo-voice-screen history`: saves a time range of the screen history to a folder of its own, and makes a video of
//! the screenshots in such a folder. Settings' save button runs the same command as a person or an agent does.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use voice_screen_files::history::{self, Local, HISTORY_DIR, SAVED_DIR, VIDEO_FILE};
use voice_screen_files::policy::reserve_ok;
use windows::Graphics::Imaging::SoftwareBitmap;
use windows::Storage::Streams::{Buffer, DataReader};

use crate::capture::Texture;
use crate::clockwin::{local, unix, wall_ms};
use crate::frames::jpeg;
use crate::platform::{windows::WindowsPlatform, Platform, VideoError, VideoMaker, VideoWriter, WriterOptions};
use crate::video::{mf, writer::WinVideoMaker, FPS};
use crate::{exit, log, print_line, ExitError};

const USAGE: &str = "\
usage:
  rukoo-voice-screen history save  --last <90s|5m|2h|1d> | --from <time> [--to <time>]
                                   [--video] [--out <new folder>] [--folder <history's folder>]
  rukoo-voice-screen history video <saved folder>

A time is 10:15, 10:15:30 or \"2026-12-22 10:15\". Without a date it is the last time the clock said so.";

const DAY_MS: u64 = 86_400_000;
const SECOND: u64 = 10_000_000;
/// Between samples of a screenshot that stays: players seek to these.
const RESUBMIT: u64 = SECOND;
/// The least a screenshot shows in a video.
const MIN_SHOWN: u64 = SECOND / 2;

pub fn run(args: &[String]) -> Result<(), ExitError> {
    match args.split_first() {
        Some((command, rest)) if command == "save" => save(rest),
        Some((command, [folder])) if command == "video" => {
            let video = stitch(Path::new(folder)).map_err(ExitError::failed)?;
            print_line(&json!({ "video": video }).to_string());
            Ok(())
        }
        _ => Err(ExitError::usage(USAGE)),
    }
}

fn save(args: &[String]) -> Result<(), ExitError> {
    let (mut last, mut from, mut to, mut out, mut folder, mut video) = (None, None, None, None, None, false);
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let slot = match arg.as_str() {
            "--video" => {
                video = true;
                continue;
            }
            "--last" => &mut last,
            "--from" => &mut from,
            "--to" => &mut to,
            "--out" => &mut out,
            "--folder" => &mut folder,
            _ => return Err(ExitError::usage(format!("unknown argument {arg:?}\n{USAGE}"))),
        };
        *slot = Some(args.next().ok_or_else(|| ExitError::usage(format!("{arg} needs a value\n{USAGE}")))?);
    }
    let now = wall_ms();
    let bad = |what: &str| ExitError::usage(format!("{what:?} isn't a time I know\n{USAGE}"));
    let (from, to) = match (last, from, to) {
        (Some(span), None, None) => (now.saturating_sub(history::parse_span(span).ok_or_else(|| bad(span))?), now),
        (None, Some(from), to) => {
            let start = moment(from, now, None).ok_or_else(|| bad(from))?;
            let end = to.map_or(Some(now), |to| moment(to, now, Some(start))).ok_or_else(|| bad(to.unwrap_or(from)))?;
            (start, end.min(now))
        }
        _ => return Err(ExitError::usage(USAGE)),
    };
    if from >= to {
        return Err(ExitError::usage("the range ends before it starts"));
    }
    let folder = folder.map(PathBuf::from).or_else(configured_folder);
    let folder =
        folder.ok_or_else(|| ExitError::usage("I can't find Voice's settings; name the folder with --folder"))?;
    let failed = |e: std::io::Error| ExitError::failed(format!("can't save the screenshots: {e}"));
    let (first, end) = local(from).zip(local(to)).ok_or_else(|| ExitError::usage("that time doesn't exist"))?;
    let shots = history::range(&folder.join(HISTORY_DIR), from, to, &first.date(), &end.date()).map_err(failed)?;
    if shots.is_empty() {
        let message = format!("nothing was recorded from {} to {}", first.time(), end.time());
        return Err(ExitError { code: exit::NOTHING, message });
    }
    // Absolute, so the free space of its volume can be looked up before it exists.
    let out = out.map(|out| std::path::absolute(out).map_err(failed)).transpose()?.unwrap_or_else(|| {
        let name = format!("{}_to_{}", first.stamp(), end.stamp());
        let named = |n: u32| folder.join(SAVED_DIR).join(if n == 1 { name.clone() } else { format!("{name}_{n}") });
        (1..).map(named).find(|path| !path.exists()).unwrap_or_default()
    });
    let size = |(dir, shot): &(PathBuf, history::Shot)| fs::metadata(dir.join(&shot.file)).map_or(0, |m| m.len());
    let bytes: u64 = shots.iter().map(size).sum();
    // A video takes less than its screenshots.
    room(&out, if video { bytes * 2 } else { bytes }).map_err(ExitError::failed)?;
    let count = history::save(&shots, &out).map_err(failed)?;
    // The screenshots are safe by now: a video that fails doesn't undo them.
    let made = video.then(|| stitch(&out).inspect_err(|e| log(format_args!("no video: {e}"))).ok()).flatten();
    print_line(&json!({ "folder": out, "screenshots": count, "video": made }).to_string());
    Ok(())
}

/// The Unix time in ms `text` names. Without a date it is the last such time up to `now`, or the first after `after`.
fn moment(text: &str, now: u64, after: Option<u64>) -> Option<u64> {
    let (date, (hour, minute, second)) = history::parse_time(text)?;
    let on = |day: Local| unix(&Local { hour, minute, second, ..day });
    if let Some((year, month, day)) = date {
        return on(Local { year, month, day, hour, minute, second });
    }
    // From noon, as a day can have 23 or 25 hours.
    let noon = |t| unix(&Local { hour: 12, minute: 0, second: 0, ..local(t)? });
    match after {
        Some(after) => on(local(after)?).filter(|t| *t > after).or_else(|| on(local(noon(after)? + DAY_MS)?)),
        None => on(local(now)?).filter(|t| *t <= now).or_else(|| on(local(noon(now)? - DAY_MS)?)),
    }
}

/// The folder chosen in Voice's Settings.
fn configured_folder() -> Option<PathBuf> {
    let var = |name| std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    let data = var("RUKOO_VOICE_DATA_DIR").or_else(|| Some(var("LOCALAPPDATA")?.join("Rukoo Voice")))?;
    let config: Value = serde_json::from_slice(&fs::read(data.join("config.json")).ok()?).ok()?;
    let chosen = PathBuf::from(config["clip_directory"].as_str().unwrap_or_default());
    Some(if chosen.is_absolute() { chosen } else { data.join("Clips") })
}

/// Leaves the space a meeting that may be recording needs, as every other writer does.
fn room(path: &Path, bytes: u64) -> Result<(), String> {
    let folder = path.ancestors().find(|p| p.is_dir());
    let free = folder.and_then(|folder| WindowsPlatform.disk().free_bytes(folder, None));
    match free {
        Some(free) if !reserve_ok(free, bytes, true) => Err("there is too little free disk space".into()),
        _ => Ok(()),
    }
}

/// Makes `video.mp4` of the screenshots in `folder`, each for as long as it was on screen. Time without any, such as
/// behind the lock screen, is left out. Screenshots of another shape are centered on black.
fn stitch(folder: &Path) -> Result<PathBuf, String> {
    let shots = history::read_folder(folder).map_err(|e| format!("can't read {}: {e}", folder.display()))?;
    if shots.is_empty() {
        return Err(format!("there are no screenshots in {}", folder.display()));
    }
    let side = |sides: &mut dyn Iterator<Item = u32>| sides.max().unwrap_or(2).next_multiple_of(2);
    let size = (side(&mut shots.iter().map(|s| s.width)), side(&mut shots.iter().map(|s| s.height)));
    let video = folder.join(VIDEO_FILE);
    let partial = folder.join("video.partial.mp4");
    let _ = fs::remove_file(&partial);
    WindowsPlatform.init();
    let mf = mf::shared().ok_or("Windows has no Media Foundation")?;
    let encode = |allow_software: bool| -> Result<(), VideoError> {
        let device = WindowsPlatform.create_device(true, false).map_err(|e| VideoError::Encoder(e.to_string()))?;
        let options = WriterOptions { allow_software, from_files: true, ..Default::default() };
        let mut writer = WinVideoMaker::new(mf, device.clone()).create(&partial, size.0, size.1, options)?;
        let mut at = SECOND;
        for shot in &shots {
            room(folder, 0).map_err(VideoError::Disk)?;
            let picture = fs::read(folder.join(&shot.file))
                .map_err(|e| e.to_string())
                .and_then(|file| canvas(&file, size).map_err(|e| e.to_string()))
                .and_then(|bgra| device.upload(size.0, size.1, &bgra).map_err(|e| e.to_string()));
            let picture = Texture(picture.map_err(|e| VideoError::Encoder(format!("{}: {e}", shot.file)))?);
            let end = at + (shot.until.saturating_sub(shot.t) * 10_000).max(MIN_SHOWN);
            // The last sample lasts one frame, so one goes in just before the end.
            let tail = end - SECOND / u64::from(FPS);
            for sample in (at..tail).step_by(RESUBMIT as usize).chain([tail]) {
                writer.write(&picture, sample)?;
            }
            at = end;
        }
        writer.finish().map(|_| ())
    };
    let made = encode(false).or_else(|e| {
        if matches!(e, VideoError::Disk(_)) {
            return Err(e);
        }
        log(format_args!("the graphics card made no video ({e}); trying without it"));
        let _ = fs::remove_file(&partial);
        encode(true)
    });
    made.map_err(|e| e.to_string())
        .and_then(|()| fs::rename(&partial, &video).map_err(|e| e.to_string()))
        .inspect_err(|_| drop(fs::remove_file(&partial)))?;
    Ok(video)
}

/// The image's pixels in the middle of a black picture of `size`; what sticks out is cut off.
fn canvas(file: &[u8], (width, height): (u32, u32)) -> windows::core::Result<Vec<u8>> {
    let bitmap: SoftwareBitmap = jpeg::decode(file)?;
    let (w, h) = (bitmap.PixelWidth()? as usize, bitmap.PixelHeight()? as usize);
    let buffer = Buffer::Create((w * h * 4) as u32)?;
    bitmap.CopyToBuffer(&buffer)?;
    let mut pixels = vec![0; w * h * 4];
    DataReader::FromBuffer(&buffer)?.ReadBytes(&mut pixels)?;
    let (width, height) = (width as usize, height as usize);
    if (w, h) == (width, height) {
        return Ok(pixels);
    }
    let mut out = [0, 0, 0, 255].repeat(width * height);
    let (left, top, cols) = (width.saturating_sub(w) / 2, height.saturating_sub(h) / 2, w.min(width) * 4);
    for y in 0..h.min(height) {
        let to = ((top + y) * width + left) * 4;
        out[to..to + cols].copy_from_slice(&pixels[y * w * 4..][..cols]);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_time_without_a_date_is_the_last_one_and_an_end_follows_its_start() {
        let at = |day, hour, minute| unix(&Local { year: 2026, month: 12, day, hour, minute, second: 0 }).unwrap();
        let now = at(22, 0, 10);
        assert_eq!(moment("00:05", now, None), Some(at(22, 0, 5)));
        assert_eq!(moment("23:50", now, None), Some(at(21, 23, 50)), "just after midnight");
        assert_eq!(moment("00:05", now, Some(at(21, 23, 50))), Some(at(22, 0, 5)));
        assert_eq!(moment("23:55", now, Some(at(21, 23, 50))), Some(at(21, 23, 55)));
        assert_eq!(moment("2026-12-20 10:15", now, None), Some(at(20, 10, 15)));
        assert_eq!(moment("2026-02-30 10:15", now, None), None);
        assert_eq!(local(at(20, 10, 15)).unwrap().time(), "2026-12-20 10:15:00");
    }

    /// Days of 23 and 25 hours in Europe; where the clock doesn't change these hold too.
    #[test]
    fn the_day_beside_one_with_a_clock_change_is_its_neighbour() {
        let at = |month, day, hour, minute| unix(&Local { year: 2026, month, day, hour, minute, second: 0 }).unwrap();
        assert_eq!(moment("23:50", at(3, 30, 0, 10), None), Some(at(3, 29, 23, 50)));
        assert_eq!(moment("00:10", at(10, 26, 0, 20), Some(at(10, 25, 0, 30))), Some(at(10, 26, 0, 10)));
    }
}
