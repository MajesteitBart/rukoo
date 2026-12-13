//! Screen lifecycle, monitor switching, and storage failures through synthetic capture.
mod common;

#[cfg(any(windows, target_os = "macos"))]
mod tests {
    use super::common::*;
    use serde_json::json;
    use std::{fs, time::Duration};

    pub fn screen_modes_can_stop_and_restart_without_interrupting_audio() {
        let m = TempMeeting::new("modes", "off");
        let mut recorder = m.recorder(&[]);
        m.wait_recorder(1);
        let mut screen = m.screen("off", Some(&spec("monitors=2")), &[]);
        m.wait_journal("the inert screen session", |l| first(l, "session").is_some());
        assert!(first(&m.journal(), "capture").is_none());
        let set = |mode| {
            let reply = m.screen_request(1, json!({"cmd": "mode", "mode": mode, "monitor": r"\\.\SYNTHETIC2"}));
            assert_eq!(reply["ok"], true, "{reply}");
        };
        set("frames");
        m.wait_journal("a frame after enabling capture", |l| first(l, "frame").is_some());
        set("off");
        let off_at = t(of_kind(&m.journal(), "mode").last().unwrap());
        std::thread::sleep(Duration::from_secs(2));
        assert!(!of_kind(&m.journal(), "frame").iter().any(|f| t(f) > off_at));
        assert_eq!(m.recorder_request(json!({"cmd": "pause"}))["ok"], true);
        set("video");
        assert_eq!(m.recorder_request(json!({"cmd": "resume"}))["ok"], true);
        m.wait_journal("video after capture resumes", |l| first(l, "video").is_some());
        std::thread::sleep(Duration::from_secs(3));
        let lines = stop(&m, &mut recorder, &mut screen);
        assert_eq!(
            of_kind(&lines, "mode").iter().map(|l| l["mode"].as_str().unwrap()).collect::<Vec<_>>(),
            ["frames", "off", "video"]
        );
        assert!(of_kind(&lines, "capture").iter().all(|l| l["monitor"] == r"\\.\SYNTHETIC2"));
        assert_frames_open(&m, &lines);
        assert_video_ends_cover(&m, &lines);
        assert_timeline_continuous(&m);
    }

    pub fn pause_stops_capture() {
        let m = TempMeeting::new("pause", "video");
        let (mut recorder, mut screen) = start(&m, "video", &spec(""), &[]);
        let lines = m.wait_journal("a video file", |l| first(l, "video").is_some());
        m.wait_screen_t(1, t(first(&lines, "video").unwrap()) + 3_000);
        // As the app does: the recorder first, then the screen process at once.
        let paused = m.recorder_request(json!({ "cmd": "pause" }));
        assert_eq!(paused["ok"], true, "{paused}");
        assert_eq!(m.screen_request(1, json!({ "cmd": "pause" }))["ok"], true);
        std::thread::sleep(Duration::from_secs(3));
        let resumed = m.recorder_request(json!({ "cmd": "resume" }));
        assert_eq!(resumed["ok"], true, "{resumed}");
        assert_eq!(m.screen_request(1, json!({ "cmd": "resume" }))["ok"], true);
        let (pause_t, resume_t) = (t(&paused), t(&resumed));
        m.wait_journal("a frame after the resume", |l| of_kind(l, "frame").iter().any(|f| t(f) >= resume_t));
        let lines = stop(&m, &mut recorder, &mut screen);
        let between: Vec<_> =
            of_kind(&lines, "frame").into_iter().filter(|f| t(f) > pause_t && t(f) < resume_t).collect();
        assert!(between.is_empty(), "frames while paused: {between:?}");
        let ended = of_kind(&lines, "video_end");
        assert!(ended.iter().any(|l| l["reason"] == "pause"), "{}", show(&lines));
        assert!(of_kind(&lines, "video").iter().any(|v| t(v) >= resume_t), "no video after the resume");
        assert_video_ends_cover(&m, &lines);
        assert_frames_open(&m, &lines);
        assert_timeline_continuous(&m);
    }

    pub fn monitor_switch_starts_a_new_file() {
        let m = TempMeeting::new("switch", "video");
        let test = spec("monitors=2");
        let (mut recorder, mut screen) = start(&m, "video", &test, &[]);
        let lines = m.wait_journal("a video file", |l| first(l, "video").is_some());
        assert_eq!(first(&lines, "monitor").unwrap()["id"], r"\\.\SYNTHETIC1");
        let monitors = m.screen_request(1, json!({ "cmd": "monitors" }));
        let ids: Vec<&str> =
            monitors["monitors"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
        assert_eq!(ids, [r"\\.\SYNTHETIC1", r"\\.\SYNTHETIC2"]);
        let reply = m.screen_request(1, json!({ "cmd": "monitor", "id": r"\\.\SYNTHETIC2" }));
        assert_eq!(reply, json!({ "ok": true, "monitor": r"\\.\SYNTHETIC2" }));
        let unknown = m.screen_request(1, json!({ "cmd": "monitor", "id": r"\\.\SYNTHETIC7" }));
        assert_eq!(unknown, json!({ "ok": false, "error": "unknown_monitor" }));
        let lines = m.wait_journal("a new video file", |l| of_kind(l, "video").len() >= 2);
        let moved = position(&lines, "monitor", |l| l["reason"] == "user").expect("no monitor user");
        assert_eq!(lines[moved]["id"], r"\\.\SYNTHETIC2");
        let ended = position(&lines, "video_end", |l| l["reason"] == "monitor").expect("no video_end monitor");
        let second = lines.iter().enumerate().filter(|(_, l)| l["kind"] == "video").nth(1).unwrap().0;
        assert!(ended < second && moved < second, "{}", show(&lines));
        let status = m.screen_request(1, json!({ "cmd": "status" }));
        assert_eq!(status["monitor"], r"\\.\SYNTHETIC2", "{status}");
        let lines = stop(&m, &mut recorder, &mut screen);
        assert_video_ends_cover(&m, &lines);
    }

    pub fn encoder_failure_keeps_frames() {
        let m = TempMeeting::new("encoder-failure", "video");
        let (mut recorder, mut screen) = start(&m, "video", &spec("encoder-fail-at=3000"), &[]);
        let lines = m.wait_journal("dropped video", |l| first(l, "dropped").is_some());
        let dropped = first(&lines, "dropped").unwrap().clone();
        assert_eq!((dropped["what"].as_str(), dropped["reason"].as_str()), (Some("video"), Some("encoder")));
        let videos = of_kind(&lines, "video");
        assert_eq!(videos.len(), 2, "one retry with a new file:\n{}", show(&lines));
        assert_ne!(videos[0]["seq"], videos[1]["seq"]);
        let ends: Vec<_> = of_kind(&lines, "video_end").into_iter().filter(|l| l["reason"] == "error").collect();
        assert_eq!(ends.len(), 2, "{}", show(&lines));
        assert!(t(videos[1]) >= t(ends[0]) + 1_900, "the retry waits 2 s:\n{}", show(&lines));
        m.wait_journal("frames after the drop", |l| of_kind(l, "frame").iter().any(|f| t(f) > t(&dropped)));
        let lines = stop(&m, &mut recorder, &mut screen);
        assert_eq!(lines.last().unwrap()["reason"], "meeting");
        assert_frames_open(&m, &lines);
        assert_timeline_continuous(&m);
    }

    pub fn disk_full_writing_jpeg_drops_video_then_frames() {
        let m = TempMeeting::new("disk-full-jpeg", "video");
        let (mut recorder, mut screen) = start(&m, "video", &spec("write-fail=frames@3000"), &[]);
        let status = screen.wait_exit(WAIT_TIMEOUT);
        assert!(status.success());
        let lines = m.journal();
        let video = position(&lines, "dropped", |l| l["what"] == "video" && l["reason"] == "disk")
            .expect("no dropped video disk");
        let frames = position(&lines, "dropped", |l| l["what"] == "frames" && l["reason"] == "disk")
            .expect("no dropped frames disk");
        assert!(video < frames, "{}", show(&lines));
        let stop = lines.last().unwrap();
        assert_eq!((stop["kind"].as_str(), stop["reason"].as_str()), (Some("stop"), Some("dropped")));
        let leftovers: Vec<_> = fs::read_dir(m.dir.join("screen").join("frames"))
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
        let reply = m.recorder_request(json!({ "cmd": "stop" }));
        assert_eq!(reply["ok"], true);
        recorder.wait_exit(WAIT_TIMEOUT);
        assert_timeline_continuous(&m);
    }

    pub fn stops_with_the_recorder() {
        let m = TempMeeting::new("stop", "frames");
        let (mut recorder, mut screen) = start(&m, "frames", SLIDES, &[]);
        m.wait_journal("a frame", |l| first(l, "frame").is_some());
        let status = m.screen_request(1, json!({ "cmd": "status" }));
        assert_eq!(
            (status["state"].as_str(), status["mode"].as_str()),
            (Some("recording"), Some("frames")),
            "{status}"
        );
        assert_eq!(status["video"], false);
        assert_eq!(status["frames"], true);
        let lines = stop(&m, &mut recorder, &mut screen);
        let timeline_stop = m.timeline().last().cloned().unwrap();
        assert_eq!(timeline_stop["kind"], "stop");
        let stopped = lines.last().unwrap();
        assert_eq!(stopped["kind"], "stop");
        assert_eq!(stopped["reason"], "meeting");
        assert_eq!(t(stopped), t(&timeline_stop));
        assert!(m.screen_file().is_none(), "screen.json stays after stop");
        assert!(of_kind(&lines, "frame").iter().all(|f| t(f) <= t(stopped)));
        assert_frames_open(&m, &lines);
    }
}

#[cfg(any(windows, target_os = "macos"))]
fn main() {
    common::play_role();
    macro_rules! cases {
        ($($name:ident),+ $(,)?) => {
            common::run_tests(&[$(common::Test { name: stringify!($name), ignored: false, run: tests::$name }),+])
        };
    }
    cases!(
        screen_modes_can_stop_and_restart_without_interrupting_audio,
        pause_stops_capture,
        monitor_switch_starts_a_new_file,
        encoder_failure_keeps_frames,
        disk_full_writing_jpeg_drops_video_then_frames,
        stops_with_the_recorder,
    );
}

#[cfg(not(any(windows, target_os = "macos")))]
fn main() {
    println!("Synthetic screen capture requires Windows or macOS.");
}
