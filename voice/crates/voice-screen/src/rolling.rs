//! Windows screen replay. Only a Save crosses the filesystem boundary. The owner
//! holds stdin open: losing Voice also destroys the encoder and the in-memory ring.
mod history;

use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::{self, BufRead, Cursor, Write};
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use crate::args::TestSpec;
use crate::clockwin::{boot_100ns, wall_ms};
use crate::platform::{windows::WindowsPlatform, Platform, SourceOptions, Thumbs, VideoWriter, WriterOptions};
use crate::record::{choose_monitor, Ev};
use crate::video::{mf, writer::WinVideoMaker};
use voice_screen_files::{
    gate::{Gate, VideoGate},
    mp4,
};

const WINDOW_MS: u64 = 300_000;
const LIMIT: usize = 512 * 1024 * 1024;
const SEGMENT: u64 = 10 * 10_000_000;

struct Piece {
    at: u64,
    sync: bool,
    offset: u64,
    moof: usize,
    bytes: Vec<u8>,
}

#[derive(Default)]
struct Ring {
    init: Vec<u8>,
    pieces: VecDeque<Piece>,
    bytes: usize,
}

impl Ring {
    fn append(&mut self, data: &[u8], start: u64) -> io::Result<()> {
        let index = mp4::index(&mut Cursor::new(data), data.len() as u64)?;
        if index.fragments.is_empty() || index.moov.is_empty() || index.timescale == 0 {
            return Err(io::Error::other("missing H.264 fragments"));
        }
        if self.init.is_empty() {
            for r in [&index.ftyp, &index.moov] {
                self.init.extend_from_slice(&data[r.start as usize..r.end as usize]);
            }
        }
        for f in &index.fragments {
            let bytes = data[f.offset as usize..(f.offset + f.bytes()) as usize].to_vec();
            self.bytes += bytes.len();
            self.pieces.push_back(Piece {
                at: start + index.to_ms(f.start),
                sync: f.first_sync,
                offset: f.offset,
                moof: f.moof_size as usize,
                bytes,
            });
        }
        Ok(())
    }

    fn expire(&mut self, now: u64) {
        while self.pieces.front().is_some_and(|p| !p.sync || p.at < now.saturating_sub(WINDOW_MS) || self.bytes > LIMIT)
        {
            self.bytes -= self.pieces.pop_front().unwrap().bytes.len();
        }
    }

    fn save(&mut self, dir: &Path, destination: &Path) -> io::Result<String> {
        if self.pieces.is_empty() {
            return Err(io::Error::other("waiting for a keyframe"));
        }
        fs::create_dir_all(dir)?;
        let name = format!("Rukoo-{}.mp4", wall_ms());
        let target = destination.join(&name);
        let temp = dir.join("rolling.partial");
        let mut file = File::create_new(&temp)?;
        let write = || -> io::Result<()> {
            file.write_all(&self.init)?;
            let mut written = self.init.len() as u64;
            for (n, p) in self.pieces.iter().enumerate() {
                let mut header = p.bytes[..p.moof].to_vec();
                mp4::write_windows_fragment(&mut file, &mut header, p.offset, written, n)?;
                file.write_all(&p.bytes[p.moof..])?;
                written += p.bytes.len() as u64;
            }
            file.sync_all()?;
            drop(file);
            if target.exists() {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            // Keep the only scratch file in Voice's own folder. The chosen
            // destination may be on another volume. Never replace an existing clip.
            use windows::core::HSTRING;
            use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_COPY_ALLOWED};
            unsafe {
                MoveFileExW(&HSTRING::from(temp.as_os_str()), &HSTRING::from(target.as_os_str()), MOVEFILE_COPY_ALLOWED)
            }
            .map_err(err)
        };
        write().inspect_err(|_| {
            let _ = fs::remove_file(temp);
        })?;
        Ok(name)
    }
}

fn err(e: impl std::fmt::Display) -> io::Error {
    io::Error::other(e.to_string())
}

pub fn run(args: &[String]) -> io::Result<()> {
    let (dir, test) = match args {
        [dir] => (dir, None),
        [dir, flag, spec] if flag == "--test" && crate::dev_mode() => (dir, Some(TestSpec::parse(spec).map_err(err)?)),
        _ => return Err(err("rolling needs a clips folder")),
    };
    let (tx, commands) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send((line, boot_100ns() / 10_000)).is_err() {
                return;
            }
        }
        // Even a blocked display driver must not keep recording after Voice dies.
        std::process::exit(0);
    });
    if !matches!(commands.recv(), Ok((cmd, _)) if cmd == "start") {
        return Err(err("missing owner"));
    }
    let platform = WindowsPlatform;
    platform.init();
    let real = test.is_none();
    if real && (platform.locked() || !platform.displays().can_capture()) {
        return Err(err("screen unavailable"));
    }
    let monitors = platform.displays().list(test.as_ref());
    if monitors.is_empty() {
        return Err(err("no monitor"));
    }
    let monitor = choose_monitor(&platform, test.as_ref(), &monitors, &[]);
    let device = platform.create_device(true, test.as_ref().is_some_and(|t| t.warp)).map_err(err)?;
    let options = WriterOptions {
        allow_software: test.as_ref().is_some_and(|t| t.software_encoder),
        no_hardware: test.as_ref().is_some_and(|t| t.no_hardware),
        ..Default::default()
    };
    let mut maker =
        WinVideoMaker::new(mf::shared().ok_or_else(|| err("Media Foundation unavailable"))?, device.clone());
    let (tx, rx) = mpsc::sync_channel(6);
    let capture = SourceOptions { test, prefer_borderless: true, ..Default::default() };
    let mut source = platform.source(device.clone(), &capture, tx);
    source.start(&monitor, 1).map_err(err)?;
    let Ev::Frame(mut latest) = rx.recv_timeout(Duration::from_secs(5)).map_err(err)? else {
        return Err(err("capture failed"));
    };
    let (w, h) = (latest.width, latest.height);
    let mut thumbs = platform.thumbs(&device, w, h).map_err(err)?;
    let mut gate = VideoGate::new();
    let mut last_thumb = 0;
    let mut ring = Ring::default();
    let mut start = latest.boot;
    let mut writer = maker.make(None, w, h, options.clone()).map_err(err)?;
    writer.write(&latest.picture, start).map_err(err)?;
    crate::log(format_args!("rolling: {}", writer.encoder().0));
    let mut history = history::History::start();
    history.sample(&device, &latest, boot_100ns() / 10_000);
    crate::print_line("ready");
    let mut checked = start;
    let mut monitor_check = start;
    loop {
        let wait = history.until_sample(boot_100ns() / 10_000).min(Duration::from_millis(80));
        let event = rx.recv_timeout(wait);
        let now = boot_100ns();
        if now.saturating_sub(checked) >= 5_000_000 {
            if (real && platform.locked())
                || now - checked > 50_000_000
                || source.health().is_some()
                || platform.device_removed(&device)
            {
                return Err(err("screen interrupted"));
            }
            if real && now.saturating_sub(monitor_check) >= 20_000_000 {
                if !platform
                    .displays()
                    .list(None)
                    .iter()
                    .any(|m| m.id == monitor.id && m.width == monitor.width && m.height == monitor.height)
                {
                    return Err(err("monitor disconnected or resized"));
                }
                monitor_check = now;
            }
            checked = now;
            ring.expire(now / 10_000);
            history.expire(now / 10_000);
        }
        match event {
            Ok(Ev::Frame(frame)) if (frame.width, frame.height) == (w, h) => {
                if frame.boot < start {
                    continue;
                }
                let thumb = if gate.wants_thumb(frame.dirty) && now - last_thumb >= 2_000_000 {
                    last_thumb = now;
                    Some(thumbs.thumb(&frame.picture).map_err(err)?)
                } else {
                    None
                };
                match gate.frame(frame.dirty, thumb.as_ref()) {
                    Gate::Send => writer.write(&frame.picture, frame.boot).map_err(err)?,
                    Gate::Hold => writer.hold(&frame.picture, frame.boot),
                }
                latest = frame;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => (),
            _ => return Err(err("screen changed or disconnected")),
        }
        history.sample(&device, &latest, now / 10_000);
        let destination = match commands.try_recv() {
            Ok((cmd, _)) if cmd == "save" => Some(std::path::PathBuf::from(dir)),
            Ok((cmd, _)) if cmd.starts_with("save ") => Some(serde_json::from_str(&cmd[5..])?),
            Ok((cmd, received)) if cmd.starts_with('{') => {
                let reply = history.request(&cmd, received, boot_100ns() / 10_000);
                crate::print_line(&reply.to_string());
                None
            }
            Err(mpsc::TryRecvError::Empty) => None,
            _ => break,
        };
        if destination.is_none() && now.saturating_sub(start) < SEGMENT {
            writer.tick(now).map_err(err)?;
        } else {
            let data = writer.finish_memory(now).map_err(err)?;
            ring.append(&data, start / 10_000)?;
            ring.expire(now / 10_000);
            start = now;
            writer = maker.make(None, w, h, options.clone()).map_err(err)?;
            writer.write(&latest.picture, start).map_err(err)?;
            if let Some(destination) = destination {
                match ring.save(Path::new(dir), &destination) {
                    Ok(name) => crate::print_line(&name),
                    Err(e) => {
                        crate::log(e);
                        crate::print_line("failed");
                    }
                }
                // A cross-volume save can take longer than the capture watchdog.
                // Check the lock and monitor again on the very next iteration.
                checked = boot_100ns().saturating_sub(5_000_000);
                monitor_check = 0;
            }
        }
    }
    source.stop();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ring() -> Ring {
        let pieces = [0, 1000, 2000, 3000]
            .into_iter()
            .map(|at| Piece { at, sync: at != 1000, offset: 0, moof: 0, bytes: vec![0; 8] })
            .collect();
        Ring { init: Vec::new(), pieces, bytes: 32 }
    }

    #[test]
    fn five_minutes_then_expire_through_the_next_keyframe() {
        let mut ring = ring();
        ring.expire(300_000);
        assert_eq!(ring.pieces.len(), 4);
        ring.expire(300_001);
        assert_eq!(ring.pieces.front().unwrap().at, 2000);
        assert_eq!(ring.bytes, 16);
        ring.expire(303_001);
        assert!(ring.pieces.is_empty());
        assert_eq!(ring.bytes, 0);
    }

    #[test]
    fn high_bitrate_evicts_oldest_first() {
        let mut ring = ring();
        ring.bytes = LIMIT + 1;
        ring.expire(4000);
        assert_eq!(ring.pieces.front().unwrap().at, 2000);
        assert_eq!(ring.bytes, LIMIT - 15);
    }
}
