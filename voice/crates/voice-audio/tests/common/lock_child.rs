use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const PATH: &str = "RUKOO_TEST_WRITER_PATH";
const READY: &str = "RUKOO_TEST_WRITER_READY";

pub fn hold<T>(open: impl FnOnce(PathBuf) -> T) {
    let Some(path) = std::env::var_os(PATH) else { return };
    let writer = open(path.into());
    std::fs::write(std::env::var_os(READY).unwrap(), []).unwrap();
    std::thread::sleep(Duration::from_secs(60));
    drop(writer);
}

struct Holder(Child);
impl Drop for Holder {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub fn while_held(case: &str, path: &Path, ready: &Path, check: impl FnOnce()) {
    let child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", case, "--include-ignored"])
        .env(PATH, path)
        .env(READY, ready)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut holder = Holder(child);
    let deadline = Instant::now() + Duration::from_secs(20);
    while !ready.exists() {
        assert!(Instant::now() < deadline && holder.0.try_wait().unwrap().is_none(), "writer did not acquire the lock");
        std::thread::sleep(Duration::from_millis(10));
    }
    check();
    holder.0.kill().unwrap();
    holder.0.wait().unwrap();
}
