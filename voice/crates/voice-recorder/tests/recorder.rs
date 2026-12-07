//! Recorder finalization, timeline commands and durability on a slow disk.

mod common;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::time::Duration;

use common::*;
use serde_json::json;

#[test]
fn finalize_repairs_headers_and_is_idempotent() {
    let m = TempMeeting::new("finalize");
    let mut child = m.record(&["mic=synthetic:tone:440", "call=synthetic:idle"], &[]);
    m.wait_for_heartbeat(1_500);
    child.kill().unwrap();
    child.wait().unwrap();

    // What a kill between writing samples and patching the sizes leaves: samples the header
    // doesn't count yet, and half a sample.
    let lines = m.lines();
    let mic = segments(&m, &lines, "mic");
    let path = m.segment_path(&mic.last().unwrap().file);
    let counted = mic.last().unwrap().pcm.len();
    // The file the recorder created ahead for the next segment: no line names it and it holds
    // only its header.
    let ahead = m.dir.join(format!("audio/mic/{:06}.wav", mic.last().unwrap().seq + 1));
    assert_eq!(fs::read(&ahead).unwrap(), voice_audio::segment_header(0));
    let mut file = OpenOptions::new().append(true).open(&path).unwrap();
    for _ in 0..100 {
        file.write_all(&1000i16.to_le_bytes()).unwrap();
    }
    file.write_all(&[7]).unwrap();
    drop(file);
    // And a timeline line the kill cut in half.
    let mut timeline = OpenOptions::new().append(true).open(m.dir.join("timeline.jsonl")).unwrap();
    timeline.write_all(br#"{"kind":"heartbeat","t":99"#).unwrap();
    drop(timeline);
    assert!(m.recorder_file().is_some(), "a killed recorder leaves recorder.json");

    let dir = m.arg();
    let (status, out) = m.run(&["finalize", "--meeting", &dir]);
    assert!(status.success(), "{out}");
    let report: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(report["ok"], true);
    assert_eq!(report["ended"], 2, "{report}");
    assert_eq!(report["stopped"], true);

    let text = m.timeline_text();
    assert!(text.ends_with('\n'), "the partial line is gone");
    let lines = m.lines();
    let stop = lines.last().unwrap();
    assert_eq!(stop["kind"], "stop");
    assert_eq!(stop["reason"], "interrupted");
    assert_eq!(report["t"], stop["t"]);

    let mic = segments(&m, &lines, "mic");
    let repaired = mic.last().unwrap();
    assert_eq!(repaired.pcm.len(), counted + 100, "the uncounted samples are recovered");
    assert!(repaired.pcm[counted..].iter().all(|&s| s == 1000));
    assert_eq!(fs::metadata(&path).unwrap().len(), 44 + 2 * (counted as u64 + 100));
    let end =
        lines.iter().find(|l| l["kind"] == "segment_end" && l["track"] == "mic" && l["seq"] == repaired.seq).unwrap();
    assert_eq!(end["samples"], (counted + 100) as u64);
    assert_eq!(t(end), repaired.end());
    assert!(t(stop) >= repaired.end(), "stop at {} before the audio's end", t(stop));
    assert!(m.recorder_file().is_none(), "finalize removes the stale recorder.json");
    assert!(!ahead.exists(), "finalize removes the file created ahead");
    assert!(path.exists());

    // Again: nothing to do, nothing written.
    let before = m.timeline_text();
    let (status, out) = m.run(&["finalize", "--meeting", &dir]);
    assert!(status.success(), "{out}");
    let report: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(report["ended"], 0);
    assert_eq!(report["stopped"], false);
    assert_eq!(m.timeline_text(), before);
}

#[test]
fn pause_resume_mark_and_dictation_lines() {
    if host::skip_on_slow_host("pause_resume_mark_and_dictation_lines") {
        return;
    }
    let m = TempMeeting::new("pause");
    let mut child = m.record(&["mic=synthetic:tone:440", "call=synthetic:idle"], &[]);
    let (mut client, token) = m.connect(1);
    m.wait_for_heartbeat(1_000);

    let mark = command(&mut client, &token, json!({ "cmd": "mark", "label": "Decision" }));
    assert_eq!((mark["ok"].clone(), mark["id"].clone()), (json!(true), json!("k-1")));
    let start = command(&mut client, &token, json!({ "cmd": "dictation", "state": "start" }));
    let end = command(&mut client, &token, json!({ "cmd": "dictation", "state": "end" }));
    assert_eq!((start["ok"].clone(), end["ok"].clone()), (json!(true), json!(true)));
    let pause = command(&mut client, &token, json!({ "cmd": "pause" }));
    let p = t(&pause);
    let again = command(&mut client, &token, json!({ "cmd": "pause" }));
    assert_eq!(again, json!({ "ok": false, "error": "not_recording" }));
    let status = command(&mut client, &token, json!({ "cmd": "status" }));
    assert_eq!(status["state"], "paused");
    let paused_mark = command(&mut client, &token, json!({ "cmd": "mark" }));
    assert_eq!(paused_mark["id"], "k-2");
    m.wait_for_heartbeat(p + 1_000);
    let resume = command(&mut client, &token, json!({ "cmd": "resume" }));
    let r = t(&resume);
    let again = command(&mut client, &token, json!({ "cmd": "resume" }));
    assert_eq!(again, json!({ "ok": false, "error": "not_recording" }));
    m.wait_for_heartbeat(r + 1_000);
    command(&mut client, &token, json!({ "cmd": "stop" }));
    assert!(wait_exit(&mut child).success());

    let lines = m.lines();
    let marks = of_kind(&lines, "mark");
    assert_eq!(marks.len(), 2);
    assert_eq!(marks[0]["label"], "Decision");
    assert_eq!(t(marks[0]), t(&mark));
    assert_eq!(marks[1]["label"], serde_json::Value::Null);
    let dictation: Vec<_> = of_kind(&lines, "dictation").iter().map(|l| (l["state"].as_str().unwrap(), t(l))).collect();
    assert_eq!(dictation, vec![("start", t(&start)), ("end", t(&end))]);
    assert_eq!(of_kind(&lines, "pause").iter().map(|l| t(l)).collect::<Vec<_>>(), vec![p]);
    assert_eq!(of_kind(&lines, "resume").iter().map(|l| t(l)).collect::<Vec<_>>(), vec![r]);

    // Both segments end by the pause, and nothing covers the pause. By `t`: a `segment_end` line
    // comes once its segment is on disk, which can be after the pause line.
    for track in ["mic", "call"] {
        let segs = segments(&m, &lines, track);
        assert_eq!(segs.len(), 2, "{track}: {segs:?}");
        assert!(segs[0].end() <= p, "{track} records past the pause");
        assert!(segs[1].t >= r, "{track} records before the resume");
        let ended =
            of_kind(&lines, "segment_end").into_iter().find(|l| l["track"] == track && l["seq"] == segs[0].seq).map(t);
        assert!(ended.is_some_and(|end| end <= p), "{track} segment ends at {ended:?}, the pause at {p}");
    }
    // The idle loopback is padded right up to the pause and again from the resume.
    let call = segments(&m, &lines, "call");
    assert!(call[0].end() + 20 >= p, "call padded to {} of {p}", call[0].end());
    assert_eq!(call[1].t, r);
    assert!(call.iter().all(|s| s.pcm.iter().all(|&v| v == 0)));
}

#[test]
fn a_slow_disk_never_holds_up_the_heartbeats() {
    let m = TempMeeting::new("slow-disk");
    // Every sync takes 1.5 s, longer than a heartbeat period: the segments that close every 3 s,
    // the periodic sync and the timeline. None of it may hold up the recording.
    let mut child = m.record(
        &["mic=synthetic:tone:440", "call=synthetic:idle"],
        &["--segment-ms", "3000", "--test-sync-delay-ms", "1500"],
    );
    let (mut client, token) = m.connect(1);
    m.wait_for_heartbeat(7_000);
    let reply = command(&mut client, &token, json!({ "cmd": "stop" }));
    assert_eq!(reply["ok"], true, "{reply}");
    assert!(wait_exit(&mut child).success());

    let lines = m.lines();
    let heartbeats: Vec<u64> = of_kind(&lines, "heartbeat").iter().map(|l| t(l)).collect();
    assert!(heartbeats.len() >= 6, "{heartbeats:?}");
    for pair in heartbeats.windows(2) {
        assert!(pair[1] - pair[0] <= 1_300, "heartbeats {} and {}", pair[0], pair[1]);
    }
    assert_eq!(lines.last().unwrap()["kind"], "stop");
    assert!(fs::read_to_string(m.root.join("stderr-1.log")).unwrap().contains("took"));
}

#[test]
fn a_segment_end_reaches_the_timeline_only_after_its_audio_is_on_disk() {
    let m = TempMeeting::new("end-after-sync");
    // Queue several closes behind the first slow sync; a segment_end must never precede synced audio.
    let mut child = m.record(&["mic=synthetic:tone:440"], &["--segment-ms", "300", "--test-sync-delay-ms", "1500"]);
    // The syncer logs every sync this slow once it is done, before it hands the `segment_end`
    // back to the recorder thread. So when a `segment_end` shows up in the timeline, a read of
    // the log after that read of the timeline must already have its segment synced.
    let log_path = m.root.join("stderr-1.log");
    let read_log = || fs::read_to_string(&log_path).unwrap_or_default();
    let synced = |log: &str, seq: u64| log.contains(&format!("syncing mic segment {seq} took"));
    let (client, token) = m.connect(1);
    let mut client = Some(client);
    let mut stopping = None;
    let mut checked = Vec::new();
    let mut overlapped = false;
    let deadline = std::time::Instant::now() + WAIT_TIMEOUT;
    while child.try_wait().unwrap().is_none() {
        let lines = m.lines_so_far();
        let log = read_log();
        for end in of_kind(&lines, "segment_end") {
            let seq = end["seq"].as_u64().unwrap();
            if !checked.contains(&seq) {
                assert!(synced(&log, seq), "mic segment {seq} ended in the timeline before it was on disk:\n{log}");
                checked.push(seq);
            }
        }
        let started = of_kind(&lines, "segment").len();
        // Segment 2 starts where segment 1 closed.
        if !overlapped && started >= 2 {
            assert!(
                !log.contains("syncing the timeline took"),
                "segment 1 closed after the first sync of the timeline:\n{log}"
            );
            overlapped = true;
        }
        // With a few segments waiting for the disk, stop: the stop waits for them too.
        if started >= 3 {
            if let Some(mut client) = client.take() {
                let token = token.clone();
                stopping = Some(std::thread::spawn(move || command(&mut client, &token, json!({ "cmd": "stop" }))));
            }
        }
        assert!(std::time::Instant::now() < deadline, "the recorder never stopped");
        std::thread::sleep(Duration::from_millis(10));
    }
    let reply = stopping.expect("the stop was sent").join().unwrap();
    assert_eq!(reply["ok"], true, "{reply}");
    assert!(child.wait().unwrap().success());

    let log = read_log();
    // The segments waited behind that sync of the timeline.
    let first_timeline = log.find("syncing the timeline took").unwrap();
    let first_segment = log.find("syncing mic segment 1 took").unwrap();
    assert!(first_timeline < first_segment, "{log}");
    let lines = m.lines();
    let stop = lines.last().unwrap();
    assert_eq!(stop["kind"], "stop");
    assert_eq!(reply["t"], stop["t"]);
    let segs = segments(&m, &lines, "mic");
    assert!(segs.len() >= 3, "{segs:?}");
    // Every segment ended once, with its samples, and the stop came after all of them; each was
    // checked against the log when it showed up.
    for seg in &segs {
        let ends: Vec<_> = of_kind(&lines, "segment_end").into_iter().filter(|l| l["seq"] == seg.seq).collect();
        assert_eq!(ends.len(), 1, "mic segment {}: {ends:?}", seg.seq);
        assert_eq!(ends[0]["samples"], seg.pcm.len() as u64);
        assert_eq!(t(ends[0]), seg.end());
        assert!(checked.contains(&seg.seq), "mic segment {} unchecked", seg.seq);
    }
    for pair in segs.windows(2) {
        assert_eq!(pair[0].pcm.len(), 4_800, "mic {} isn't full", pair[0].seq);
        assert_eq!(pair[1].t, pair[0].end(), "mic {} moved", pair[1].seq);
    }
}

#[test]
fn resume_ends_segments_still_waiting_for_the_disk() {
    let m = TempMeeting::new("kill-waiting");
    let tracks = ["mic=synthetic:tone:440"];
    let mut child = m.record(&tracks, &["--segment-ms", "300", "--test-sync-delay-ms", "1500"]);
    wait_until(WAIT_TIMEOUT, || (of_kind(&m.lines_so_far(), "segment").len() >= 4).then_some(()));
    child.kill().unwrap();
    child.wait().unwrap();
    let lines = m.lines();
    let started = of_kind(&lines, "segment").len();
    let ended = of_kind(&lines, "segment_end").len();
    assert!(started >= ended + 2, "{started} segments, {ended} ended");

    let mut child = m.record(&tracks, &["--resume"]);
    let (mut client, token) = m.connect(2);
    let reply = command(&mut client, &token, json!({ "cmd": "stop" }));
    assert_eq!(reply["ok"], true, "{reply}");
    assert!(wait_exit(&mut child).success());

    let lines = m.lines();
    let session = lines.iter().position(|l| l["kind"] == "session" && l["session"] == 2).unwrap();
    let resumed_at = t(&lines[session]);
    let segs = segments(&m, &lines, "mic");
    let before: Vec<&Seg> = segs.iter().filter(|s| s.t < resumed_at).collect();
    assert_eq!(before.len(), started, "{segs:?}");
    // Every segment of the dead session ended once, with what its file holds. The resumed
    // session ended the ones it found without an end, before its own session line.
    for seg in &before {
        let ends: Vec<usize> = lines
            .iter()
            .enumerate()
            .filter(|(_, l)| l["kind"] == "segment_end" && l["seq"] == seg.seq)
            .map(|(i, _)| i)
            .collect();
        assert_eq!(ends.len(), 1, "mic segment {} ends {} times", seg.seq, ends.len());
        assert_eq!(lines[ends[0]]["samples"], seg.pcm.len() as u64);
        assert!(ends[0] < session, "mic segment {} ended after the resume", seg.seq);
    }
    for pair in before.windows(2) {
        assert_eq!(pair[0].pcm.len(), 4_800, "mic {} isn't full", pair[0].seq);
        assert_eq!(pair[1].t, pair[0].end(), "mic {} moved", pair[1].seq);
    }
}
