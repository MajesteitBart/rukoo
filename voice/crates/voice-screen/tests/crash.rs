//! The screen process next to the real recorder: crash safety, the drop order, pause, monitor
//! switching, stopping and the frame text. Every test runs both as real processes, the screen
//! process on the synthetic screen, so nothing of the desktop is captured. Video uses the
//! platform's software encoder (`software-encoder`): Microsoft's on Windows, Apple's on macOS,
//! which is what a CI runner has. `hard_kill_with_hardware_encoder` covers NVENC or VideoToolbox's
//! hardware encoder on a machine that has one. The real-capture spike and the Windows sink
//! writer's scaling spike run on Windows only.

mod common;

#[cfg(any(windows, target_os = "macos"))]
mod tests {
    use std::fs;

    use serde_json::{json, Value};
    use voice_screen_files::mp4;

    use super::common::*;

    /// The file ends on a fragment boundary and the platform's reader finds every sample in it:
    /// Media Foundation on Windows, the shared box walker on macOS.
    fn assert_video_reads(path: &std::path::Path) -> Value {
        let index = mp4::index_path(path).unwrap();
        assert_eq!(index.complete_len, index.file_len, "{} ends mid-box", path.display());
        let report = voice_screen::inspect::inspect(path);
        assert_eq!(report["reader"]["error"], Value::Null, "{report}");
        #[cfg(windows)]
        assert_eq!(
            report["reader"]["samples"], report["samples"],
            "Media Foundation reads fewer samples than the file holds: {report}"
        );
        #[cfg(target_os = "macos")]
        assert_eq!(
            report["reader"]["samples"], report["samples"],
            "the platform's reader finds fewer samples than the file holds: {report}"
        );
        report
    }

    pub fn hard_kill_keeps_video_and_frames() {
        hard_kill(&spec(""), false);
    }

    /// The hardware encoder, where the machine has one: NVENC through the GPU path on Windows,
    /// VideoToolbox's hardware encoder on macOS. `VOICE_SCREEN_TEST_SIZE=1440x2560` runs it at the
    /// size of a portrait monitor, still on the synthetic screen.
    pub fn hard_kill_with_hardware_encoder() {
        // A Mac without VideoToolbox's hardware encoder skips; on Windows the test fails without
        // NVENC, as before.
        #[cfg(target_os = "macos")]
        if voice_screen::probe::probe().hardware_encoder.is_none() {
            println!("    skipped: this computer has no hardware H.264 encoder");
            return;
        }
        let size = std::env::var("VOICE_SCREEN_TEST_SIZE").unwrap_or_else(|_| "1920x1080".into());
        // A screen that changes every second, and one that stays still after its first slide, as
        // a slide deck mostly does: then only the re-submits make the samples, and the fragments
        // must still end within 2 s.
        for change in [1_000, 60_000] {
            println!("    a slide every {change} ms");
            hard_kill(&format!("synthetic:{size},change-every={change},text=Slide"), true);
        }
    }

    fn hard_kill(test: &str, hardware: bool) {
        let m = TempMeeting::new("hard-kill", "video");
        let (mut recorder, mut screen) = start(&m, "video", test, &[]);
        let lines = m.wait_journal("a video file", |l| first(l, "video").is_some());
        let capture_t = t(first(&lines, "capture").unwrap());

        // Spike 1: the file the video writer is still writing opens for reading, and clip.get can
        // cut its finished fragments.
        let growing = video_path(&m, first(&lines, "video").unwrap());
        let index = wait_until(WAIT_TIMEOUT, || mp4::index_path(&growing).ok().filter(|i| !i.fragments.is_empty()));
        assert!(index.complete_len <= index.file_len);
        let clip = m.root.join("growing-clip.mp4");
        let cut = mp4::cut(&growing, 0, 60_000, &clip).unwrap().expect("nothing to cut from the growing file");
        assert!(cut.bytes > 0 && cut.end_ms > cut.start_ms, "{cut:?}");
        assert_video_reads(&clip);

        let killed_at = m.wait_screen_t(1, capture_t + 6_500);
        screen.hard_kill();

        let lines = m.journal();
        assert!(first(&lines, "stop").is_none(), "{}", show(&lines));
        let video = first(&lines, "video").unwrap().clone();
        assert_eq!(video["hardware"], hardware, "{video}");
        if hardware {
            let probe = voice_screen::probe::probe();
            let encoder = probe.hardware_encoder.expect("no hardware encoder here");
            assert_eq!(video["encoder"], encoder.name.as_str(), "{video}");
        }
        let path = video_path(&m, &video);
        let index = mp4::index_path(&path).unwrap();
        let reached = t(&video) + media_ms(&index);
        println!(
            "    the video reaches {reached} ms, killed at {killed_at}: {} ms lost",
            killed_at.saturating_sub(reached)
        );
        assert!(reached + 2_000 >= killed_at, "the video ends at {reached} ms, killed at {killed_at}");
        // A kill between two writes of one fragment leaves a torn last box. The promise is the
        // file up to its last complete fragment, which `--resume` and `finalize` cut it back to.
        let report = if index.complete_len == index.file_len {
            assert_video_reads(&path)
        } else {
            println!("    the kill tore the last box: {} of {} bytes complete", index.complete_len, index.file_len);
            let copy = m.root.join("killed-repaired.mp4");
            fs::copy(&path, &copy).unwrap();
            mp4::repair(&copy).unwrap();
            assert_video_reads(&copy)
        };
        if hardware {
            let fragments: Vec<u64> = serde_json::from_value(report["fragmentMs"].clone()).unwrap();
            println!("    {} by {}, fragments {fragments:?} ms", video["width"], video["encoder"]);
            let (last, full) = fragments.split_last().unwrap();
            assert!(!full.is_empty() && *last > 0, "{report}");
            for ms in full {
                assert!((1_000..=2_000).contains(ms), "a {ms} ms fragment: {report}");
            }
        }
        assert_frames_open(&m, &lines);
        assert_timeline_continuous(&m);

        // The watchdog starts it again with --resume.
        let mut screen = m.screen("video", Some(test), &["--resume"]);
        let lines = m.wait_journal("frames and video after the resume", |l| {
            let Some(resumed) = l.iter().find(|x| x["kind"] == "session" && x["session"] == 2) else {
                return false;
            };
            let at = t(resumed);
            l.iter().any(|x| x["kind"] == "video" && x["seq"] == 2)
                && l.iter().any(|x| x["kind"] == "frame" && t(x) > at)
        });
        let resumed = lines.iter().find(|l| l["kind"] == "session" && l["session"] == 2).unwrap();
        assert_eq!(resumed["resumed"], true);
        let crash = first(&lines, "crash").expect("no crash line");
        assert_eq!(t(crash), t(resumed));
        let last_seen = crash["lastSeen"].as_u64().unwrap();
        assert!(last_seen <= t(resumed) && last_seen + 2_500 >= killed_at, "{crash}");
        let closed = lines
            .iter()
            .find(|l| l["kind"] == "video_end" && l["seq"] == 1)
            .expect("the dead session's video never ended");
        assert_eq!(closed["reason"], "crash");

        let lines = stop(&m, &mut recorder, &mut screen);
        let stopped = lines.last().unwrap();
        assert_eq!(stopped["kind"], "stop", "{}", show(&lines));
        assert_eq!(stopped["reason"], "meeting");
        assert!(m.screen_file().is_none(), "screen.json stays after stop");
        for video in of_kind(&lines, "video") {
            assert_video_reads(&video_path(&m, video));
        }
        assert_video_ends_cover(&m, &lines);
        assert_frames_open(&m, &lines);
        assert_timeline_continuous(&m);
    }

    /// `finalize` closes what a killed session left: the open video and a `stop`.
    pub fn finalize_closes_a_killed_session() {
        let m = TempMeeting::new("finalize", "video");
        let (mut recorder, mut screen) = start(&m, "video", &spec(""), &[]);
        m.wait_journal("a video file", |l| first(l, "video").is_some());
        m.wait_screen_t(1, 4_000);
        screen.hard_kill();
        let before = m.journal();
        let (status, out) = m.run_screen(&["finalize", "--meeting", &m.arg(), "--reason", "failed"]);
        assert!(status.success(), "{out}");
        let report: Value = serde_json::from_str(out.trim()).unwrap();
        assert_eq!(report["stopped"], true, "{report}");
        let lines = m.journal();
        let ended = lines.iter().find(|l| l["kind"] == "video_end" && l["seq"] == 1).expect("no video_end");
        assert_eq!(ended["reason"], "crash");
        let stopped = lines.last().unwrap();
        assert_eq!((stopped["kind"].as_str(), stopped["reason"].as_str()), (Some("stop"), Some("failed")));
        let last_seen = before.iter().filter_map(|l| l["t"].as_u64()).max().unwrap();
        assert!(t(stopped) >= last_seen);
        assert_eq!(report["t"], stopped["t"]);
        // Again: nothing changes.
        let (status, out) = m.run_screen(&["finalize", "--meeting", &m.arg()]);
        assert!(status.success(), "{out}");
        assert_eq!(m.journal().len(), lines.len());
        assert_video_reads(&video_path(&m, first(&lines, "video").unwrap()));
        let _ = m.recorder_request(json!({ "cmd": "stop" }));
        recorder.wait_exit(WAIT_TIMEOUT);
    }

    pub fn low_disk_drops_video_then_frames_never_audio() {
        let m = TempMeeting::new("low-disk", "video");
        let free = m.root.join("free-bytes.txt");
        fs::write(&free, (10u64 << 30).to_string()).unwrap();
        let test = spec(&format!("free-bytes-file={}", free.display()));
        let (mut recorder, mut screen) = start(&m, "video", &test, &[]);
        let lines = m.wait_journal("a video file", |l| first(l, "video").is_some());
        m.wait_screen_t(1, t(first(&lines, "video").unwrap()) + 3_000);
        fs::write(&free, (3u64 << 30).to_string()).unwrap();
        m.wait_journal("dropped video", |l| first(l, "dropped").is_some());
        let frames_before = of_kind(&m.journal(), "frame").len();
        // Frames go on between the two thresholds.
        m.wait_journal("a frame after the video dropped", |l| of_kind(l, "frame").len() > frames_before);
        fs::write(&free, (1u64 << 30).to_string()).unwrap();
        let status = screen.wait_exit(WAIT_TIMEOUT);
        assert!(status.success());
        let lines = m.journal();
        let video_end = position(&lines, "video_end", |l| l["reason"] == "disk").expect("no video_end disk");
        let video = position(&lines, "dropped", |l| l["what"] == "video" && l["reason"] == "disk").unwrap();
        let frames = position(&lines, "dropped", |l| l["what"] == "frames" && l["reason"] == "disk")
            .expect("frames never dropped");
        let stop = lines.len() - 1;
        assert!(video_end < video && video < frames && frames < stop, "{}", show(&lines));
        assert_eq!((lines[stop]["kind"].as_str(), lines[stop]["reason"].as_str()), (Some("stop"), Some("dropped")));
        assert!(m.screen_file().is_none());
        // The audio never noticed.
        let reply = m.recorder_request(json!({ "cmd": "stop" }));
        assert_eq!(reply["ok"], true);
        recorder.wait_exit(WAIT_TIMEOUT);
        assert_timeline_continuous(&m);
        assert_eq!(m.timeline().last().unwrap()["kind"], "stop");
    }

    pub fn stops_when_the_recorder_is_gone() {
        let m = TempMeeting::new("orphan", "frames");
        let mut recorder = m.recorder(&[]);
        m.wait_recorder(1);
        let mut screen = m.screen_with("frames", Some(SLIDES), &[], &[("VOICE_SCREEN_TEST_ORPHAN_MS", "3000")]);
        m.wait_journal("the first capture", |l| first(l, "capture").is_some());
        // Killed and not restarted; nobody asks the screen process anything.
        recorder.hard_kill();
        let status = screen.wait_exit(WAIT_TIMEOUT);
        assert!(status.success());
        let lines = m.journal();
        let stopped = lines.last().unwrap();
        assert_eq!((stopped["kind"].as_str(), stopped["reason"].as_str()), (Some("stop"), Some("interrupted")));
        assert!(m.screen_file().is_none());
    }

    pub fn ocr_reads_demo_text() {
        if voice_screen::frames::languages().is_empty() {
            #[cfg(windows)]
            println!("    skipped: this Windows has no OCR language");
            #[cfg(target_os = "macos")]
            println!("    skipped: this computer has no OCR language");
            return;
        }
        let m = TempMeeting::new("ocr", "frames");
        let (mut recorder, mut screen) = start(&m, "frames", "synthetic:1280x720,text=RUKOO DEMO 42", &[]);
        let lines = m.wait_journal("a frame with text", |l| first(l, "frame").is_some());
        let frame = first(&lines, "frame").unwrap();
        assert_eq!(frame["ocr"], "ok", "{}", show(&lines));
        assert!(frame["language"].is_string());
        let text = frame["text"].as_str().unwrap();
        assert!(text.contains("RUKOO DEMO 42"), "read {text:?}");
        stop(&m, &mut recorder, &mut screen);
        let log = fs::read_to_string(m.screen_log()).unwrap();
        assert!(!log.contains("RUKOO") && !log.contains("DEMO"), "the log holds frame text:\n{log}");
        assert!(log.contains("frame f-"), "{log}");
    }

    /// macOS' synthetic screen in `420f`, the format every real frame comes in: the thumbnails
    /// read the luma plane, the frames convert to BGRA for the JPEG and Vision, and VideoToolbox
    /// encodes the bi-planar buffers as they are.
    #[cfg(target_os = "macos")]
    pub fn biplanar_frames_record_like_bgra_ones() {
        let m = TempMeeting::new("biplanar", "video");
        let (mut recorder, mut screen) = start(&m, "video", &spec("text=RUKOO DEMO,format=420f"), &[]);
        let lines = m.wait_journal("two frames and a video file", |l| {
            of_kind(l, "frame").len() >= 2 && first(l, "video").is_some()
        });
        let video = first(&lines, "video").unwrap().clone();
        let capture = first(&lines, "capture").unwrap();
        assert_eq!(
            (capture["width"].as_u64(), capture["height"].as_u64()),
            (Some(1280), Some(720)),
            "{}",
            show(&lines)
        );
        let lines = stop(&m, &mut recorder, &mut screen);
        assert_frames_open(&m, &lines);
        if !voice_screen::frames::languages().is_empty() {
            let frame = first(&lines, "frame").unwrap();
            assert_eq!(frame["ocr"], "ok", "{}", show(&lines));
            let text = frame["text"].as_str().unwrap();
            assert!(text.contains("RUKOO DEMO"), "read {text:?}");
        }
        assert!(of_kind(&lines, "video_end").iter().any(|end| end["seq"] == video["seq"]), "{}", show(&lines));
        let report = assert_video_reads(&video_path(&m, &video));
        assert!(report["samples"].as_u64().unwrap_or(0) > 0, "{report}");
    }
    /// Spike 2 (spec 4.2), on a PC with a hardware encoder: a monitor over 4096 per side or
    /// 36,864 macroblocks is scaled by the sink writer's video processor, and one at 3840 x 2160
    /// keeps its size. The synthetic screen, so nothing real is captured.
    #[cfg(windows)]
    pub fn spike_hardware_encoder_scales_large_monitors() {
        for (size, expected) in [("5120x1440", (4096, 1152)), ("7680x2160", (4096, 1152)), ("3840x2160", (3840, 2160))]
        {
            let m = TempMeeting::new("spike-scale", "video");
            let test = format!("synthetic:{size},change-every=1000,text=Slide");
            let (mut recorder, mut screen) = start(&m, "video", &test, &[]);
            let lines = m.wait_journal("a video file", |l| first(l, "video").is_some());
            let video = first(&lines, "video").unwrap().clone();
            assert_eq!(video["hardware"], true, "{video}");
            assert_eq!(
                (video["width"].as_u64(), video["height"].as_u64()),
                (Some(expected.0), Some(expected.1)),
                "{size}"
            );
            m.wait_screen_t(1, t(&video) + 4_000);
            let lines = stop(&m, &mut recorder, &mut screen);
            // Scaling puts a video processor in front of NVENC, as on the software path.
            assert_video_ends_cover(&m, &lines);
            let report = assert_video_reads(&video_path(&m, &video));
            assert_eq!(
                (report["reader"]["width"].as_u64(), report["reader"]["height"].as_u64()),
                (Some(expected.0), Some(expected.1)),
                "{report}"
            );
            println!(
                "    {size} -> {}x{}: {} samples, fragments {} ms, {} bytes",
                expected.0, expected.1, report["samples"], report["fragmentMs"], report["bytes"]
            );
        }
    }

    /// Spike 3 (spec 4.2): real Windows.Graphics.Capture on each display, NVENC video, and how
    /// many frames a second arrive while the screen changes at 60 Hz. It captures the real
    /// screen, so it runs only with `VOICE_SCREEN_TEST_REAL_SCREEN=1`, demo windows covering
    /// every display and `VOICE_SCREEN_TEST_REAL_DIR` naming a scratch folder; the captures are
    /// deleted at the end, also when it fails.
    #[cfg(windows)]
    pub fn spike_real_capture_cadence() {
        if std::env::var("VOICE_SCREEN_TEST_REAL_SCREEN").as_deref() != Ok("1") {
            println!("    skipped: needs VOICE_SCREEN_TEST_REAL_SCREEN=1 and demo windows on every display");
            return;
        }
        let base =
            std::path::PathBuf::from(std::env::var("VOICE_SCREEN_TEST_REAL_DIR").expect("VOICE_SCREEN_TEST_REAL_DIR"));
        let features = voice_screen::capture::wgc::features();
        println!("    capture features on this Windows: {features:?}");
        let probe = voice_screen::probe::probe();
        for monitor in &probe.monitors {
            let m = TempMeeting::real_screen(&base, "spike-capture", "video");
            let recorder = m.recorder(&[]);
            m.wait_recorder(1);
            let screen = m.screen("video", None, &["--monitor", &monitor.id]);
            let (mut recorder, mut screen) = (recorder, screen);
            let lines = m.wait_journal("a video file", |l| first(l, "video").is_some());
            let video = first(&lines, "video").unwrap().clone();
            let capture = first(&lines, "capture").unwrap().clone();
            m.wait_screen_t(1, t(&video) + 8_000);
            let lines = stop(&m, &mut recorder, &mut screen);
            let report = assert_video_reads(&video_path(&m, &video));
            let samples = report["samples"].as_u64().unwrap();
            let ms = report["durationMs"].as_u64().unwrap().max(1);
            let fps = samples as f64 * 1000.0 / ms as f64;
            println!(
                "    {}: capture {}x{}, video {}x{} by {} (hardware {}), {samples} samples in {ms} ms = {fps:.1} fps, fragments {} ms, {} frames saved",
                monitor.id,
                capture["width"],
                capture["height"],
                video["width"],
                video["height"],
                video["encoder"],
                video["hardware"],
                report["fragmentMs"],
                of_kind(&lines, "frame").len()
            );
            assert!(fps <= 16.5, "{fps:.1} fps: the 15 fps cap doesn't hold");
            assert_eq!(
                (capture["width"].as_u64(), capture["height"].as_u64()),
                (Some(u64::from(monitor.width & !1)), Some(u64::from(monitor.height & !1)))
            );
        }
    }
}

#[cfg(any(windows, target_os = "macos"))]
fn main() {
    common::play_role();
    #[cfg(target_os = "macos")]
    common::warm_vision();
    use common::Test;
    macro_rules! case {
        ($name:ident, $ignored:expr) => {
            Test { name: stringify!($name), ignored: $ignored, run: tests::$name }
        };
    }
    common::run_tests(&[
        case!(hard_kill_keeps_video_and_frames, false),
        case!(hard_kill_with_hardware_encoder, true),
        #[cfg(windows)]
        case!(spike_hardware_encoder_scales_large_monitors, true),
        #[cfg(windows)]
        case!(spike_real_capture_cadence, true),
        case!(finalize_closes_a_killed_session, false),
        case!(low_disk_drops_video_then_frames_never_audio, false),
        case!(stops_when_the_recorder_is_gone, false),
        case!(ocr_reads_demo_text, false),
        #[cfg(target_os = "macos")]
        case!(biplanar_frames_record_like_bgra_ones, false),
    ]);
}

#[cfg(not(any(windows, target_os = "macos")))]
fn main() {
    common::play_role();
    println!("the screen process's tests need Windows; skipped");
}
