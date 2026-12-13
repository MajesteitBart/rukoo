//! A live writer excludes a second writer. A hard kill releases the lock for recovery.
#![cfg(target_os = "macos")]

use voice_audio::{read_wav_i16, repair_segment, SegmentWriter};
#[path = "common/lock_child.rs"]
mod lock_child;
#[rustfmt::skip]
#[path = "../../../test-support/tempdir.rs"]
mod testdir;
use testdir::TempDir;

#[test]
#[ignore]
fn a_child_holds_a_segment_for_its_parent() {
    lock_child::hold(|path| {
        let mut writer = SegmentWriter::create(&path).unwrap();
        writer.append(&[1, 2, 3, 4]).unwrap();
        writer
    });
}

#[test]
fn a_hard_kill_frees_the_segment_for_the_next_writer() {
    let dir = TempDir::new("kill");
    let path = dir.path().join("000001.wav");
    lock_child::while_held("a_child_holds_a_segment_for_its_parent", &path, &dir.path().join("ready"), || {
        let err = repair_segment(&path).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::WouldBlock, "a second writer opened a live segment: {err}");
        assert_eq!(read_wav_i16(&path).unwrap().0, vec![1, 2, 3, 4]);
    });

    // And the next session repairs it as it would after a crash.
    assert_eq!(repair_segment(&path).unwrap(), 4);
}
