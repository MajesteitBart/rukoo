//! A live writer excludes a second writer. A hard kill releases the lock for recovery.
#![cfg(target_os = "macos")]

use voice_screen_files::journal::{self, JournalWriter, Line, OpenError};
#[path = "../../voice-audio/tests/common/lock_child.rs"]
mod lock_child;
#[rustfmt::skip]
#[path = "../../../test-support/tempdir.rs"]
mod testdir;
use testdir::TempDir;

#[test]
#[ignore]
fn a_child_holds_the_journal_for_its_parent() {
    lock_child::hold(|meeting| JournalWriter::open(&meeting).unwrap());
}

#[test]
fn a_hard_kill_frees_the_journal_for_the_next_writer() {
    let dir = TempDir::new("kill");
    lock_child::while_held("a_child_holds_the_journal_for_its_parent", dir.path(), &dir.path().join("ready"), || {
        assert!(matches!(JournalWriter::open(dir.path()), Err(OpenError::Busy)));
        assert!(journal::read_all(dir.path()).unwrap().is_empty());
    });

    let mut w = JournalWriter::open(dir.path()).unwrap();
    w.write(&Line::Lock { t: 1 }).unwrap();
    drop(w);
    assert_eq!(journal::read_all(dir.path()).unwrap(), vec![Line::Lock { t: 1 }]);
}
