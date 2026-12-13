//! `rukoo-voice-fake-s3 --port <p> --bucket <name> --access-key <id> --dir <folder>`: the fake S3 for the live paired
//! run. Prints `listening http://127.0.0.1:<port>` once it listens and serves until it is stopped.
//!
//! The folder's layout is what `voice/scripts/live-meeting.mjs` and `check-encrypted.mjs` read:
//!
//! - `objects/<key>`: each stored object's raw bytes, the key's `/` as folders. Nothing else is in `objects/`, so every
//!   file there must start with `RKV1`.
//! - `uploads/`: the parts of multipart uploads that haven't completed.
//! - `log.jsonl`: one line per answered request, [`voice_s3_fake::Logged`] as `{ "op", "key", "part", "bytes",
//!   "status", "at" }` with `op` in lowercase snake case (`put`, `upload_part`, …). A restart on the same folder appends.

use std::path::PathBuf;
use std::process::ExitCode;

use voice_s3_fake::FakeS3;

fn main() -> ExitCode {
    let (mut port, mut bucket, mut access_key, mut dir) = (None, None, None, None);
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        match (flag.as_str(), args.next()) {
            ("--port", Some(value)) => port = value.parse::<u16>().ok(),
            ("--bucket", Some(value)) => bucket = Some(value),
            ("--access-key", Some(value)) => access_key = Some(value),
            ("--dir", Some(value)) => dir = Some(PathBuf::from(value)),
            _ => return usage(),
        }
    }
    let (Some(port), Some(bucket), Some(access_key), Some(dir)) = (port, bucket, access_key, dir) else {
        return usage();
    };
    let started = FakeS3::start_on(port, &bucket, &access_key, Some(dir));
    let Ok(fake) = started.inspect_err(|e| eprintln!("rukoo-voice-fake-s3: {e}")) else { return ExitCode::FAILURE };
    println!("listening {}", fake.endpoint());
    loop {
        std::thread::park();
    }
}

fn usage() -> ExitCode {
    eprintln!("usage: rukoo-voice-fake-s3 --port <p> --bucket <name> --access-key <id> --dir <folder>");
    ExitCode::from(2)
}
