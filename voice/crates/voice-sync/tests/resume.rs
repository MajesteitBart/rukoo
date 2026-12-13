//! Hard kills mid-upload and the resume after them (spec 4.3, acceptance criterion 4).
//!
//! This binary has its own main (`harness = false`) so it can also be the uploader: run with
//! `VOICE_SYNC_TEST_ROLE=worker` it runs a `BucketSync` against the endpoint and data folder in its
//! arguments, and the parent kills it with `Child::kill`.

mod harness;
#[rustfmt::skip]
#[path = "../../../test-support/runner.rs"]
mod runner;

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitCode, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use harness::*;
use voice_s3_fake::{FakeS3, Op};
use voice_sync::keys::MasterKey;
use voice_sync::SyncState;

const ROLE: &str = "VOICE_SYNC_TEST_ROLE";
const WAIT: Duration = Duration::from_secs(120);
const MIB: usize = 1 << 20;

fn main() -> ExitCode {
    if std::env::var(ROLE).as_deref() == Ok("worker") {
        let mut args = std::env::args().skip(1);
        let endpoint = args.next().expect("endpoint");
        let data = PathBuf::from(args.next().expect("data folder"));
        worker(&endpoint, &data);
        return ExitCode::SUCCESS;
    }
    if runner::run_cases!(a_killed_multipart_upload_resumes_without_finished_parts, a_forgotten_upload_starts_again) {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

/// The child: syncs the data folder and prints its state whenever it changes.
fn worker(endpoint: &str, data: &Path) {
    let sync = start_sync(data, endpoint);
    let mut last = String::new();
    loop {
        let s = sync.status();
        let line = format!("state={:?} waiting={}", s.state, s.waiting);
        if line != last {
            println!("{line}");
            last = line;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A child uploader and the lines it printed.
struct Uploader {
    child: Child,
    lines: Arc<Mutex<Vec<String>>>,
}

impl Uploader {
    fn start(fake: &FakeS3, data: &Path) -> Uploader {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .env(ROLE, "worker")
            .arg(fake.endpoint())
            .arg(data)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let lines = Arc::new(Mutex::new(Vec::new()));
        let out = child.stdout.take().unwrap();
        let l = lines.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                l.lock().unwrap().push(line);
            }
        });
        Uploader { child, lines }
    }

    fn idle(&self) -> bool {
        self.lines.lock().unwrap().last().is_some_and(|l| l == &format!("state={:?} waiting=0", SyncState::Idle))
    }

    /// `Child::kill`: TerminateProcess on Windows, SIGKILL elsewhere.
    fn kill(mut self) {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
    }
}

impl Drop for Uploader {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn child_key(data: &Path) -> MasterKey {
    let ok = wait_for(WAIT, || data.join("sync").join(voice_sync::keys::KEY_FILE).is_file());
    assert!(ok, "the child made a key");
    std::thread::sleep(Duration::from_millis(100));
    key_of(data)
}

fn answered(fake: &FakeS3, op: Op, object: &str, part: Option<u16>, status: u16) -> usize {
    fake.log()
        .iter()
        .filter(|l| {
            l.op == op && unprefixed(&l.key) == object && (part.is_none() || l.part == part) && l.status == status
        })
        .count()
}

fn wait_settled(fake: &FakeS3, uploader: &Uploader, object: &str) {
    let ok = wait_for(WAIT, || uploader.idle() && has_object(fake, object) && index_after_last_manifest(fake));
    assert!(ok, "the child settled: {:?}\n{:?}", uploader.lines.lock().unwrap().last(), fake.log());
}

fn a_killed_multipart_upload_resumes_without_finished_parts() {
    interrupt_upload(false);
}

fn a_forgotten_upload_starts_again() {
    interrupt_upload(true);
}

fn interrupt_upload(forget: bool) {
    let dir = tempdir::TempDir::new("upload");
    let fake = fake();
    let (meeting, video) = video_meeting(dir.path(), if forget { 20 } else { 39 } * MIB);
    fake.faults().stall = Some(Duration::from_millis(300));
    let first = Uploader::start(&fake, dir.path());
    let key = child_key(dir.path());
    let object = file_object(&key, &meeting, VIDEO, &video);
    let part = if forget { 1 } else { 3 };
    assert!(wait_for(WAIT, || answered(&fake, Op::UploadPart, &object, Some(part), 200) > 0), "part {part}");
    first.kill();
    assert!(!has_object(&fake, &object));
    {
        let mut faults = fake.faults();
        faults.forget_uploads = forget;
        if !forget {
            faults.stall = None;
        }
    }

    let second = Uploader::start(&fake, dir.path());
    if forget {
        assert!(wait_for(WAIT, || answered(&fake, Op::ListParts, &object, None, 404) > 0));
        let mut faults = fake.faults();
        faults.forget_uploads = false;
        faults.stall = None;
    }
    wait_settled(&fake, &second, &object);
    second.kill();
    assert_eq!(answered(&fake, Op::Create, &object, None, 200), if forget { 2 } else { 1 });
    assert_eq!(answered(&fake, Op::Complete, &object, None, 200), 1);
    if !forget {
        assert!(answered(&fake, Op::ListParts, &object, None, 200) > 0);
        for part in 1..=3 {
            assert_eq!(answered(&fake, Op::UploadPart, &object, Some(part), 200), 1, "part {part} uploaded twice");
        }
    }
    let bytes = fake.objects().into_iter().find(|(k, _)| unprefixed(k) == object).unwrap().1;
    assert_eq!(voice_sync::format::open_object(&key, &object, &bytes).unwrap(), video);
}
