//! Sequential runner for test executables that also run as child processes in their own scenarios.
use std::time::Instant;

macro_rules! run_cases {
    ($($(#[$attr:meta])* $case:ident),* $(,)?) => {
        $crate::runner::run(&[$($(#[$attr])* (stringify!($case), $case)),*])
    };
}
pub(crate) use run_cases;

pub(crate) fn run(tests: &[(&str, fn())]) -> bool {
    let filters: Vec<_> = std::env::args()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .collect();
    let selected: Vec<_> = tests
        .iter()
        .filter(|(name, _)| filters.is_empty() || filters.iter().any(|f| name.contains(f.as_str())))
        .collect();
    println!("running {} tests", selected.len());
    let mut failed = Vec::new();
    for &&(name, test) in &selected {
        let started = Instant::now();
        if std::panic::catch_unwind(test).is_ok() {
            println!("test {name} ... ok ({} ms)", started.elapsed().as_millis());
        } else {
            failed.push(name);
            println!("test {name} ... FAILED");
        }
    }
    let passed = selected.len() - failed.len();
    let status = if failed.is_empty() {
        "ok"
    } else {
        println!("failures: {failed:?}");
        "FAILED"
    };
    println!(
        "test result: {status}. {passed} passed; {} failed",
        failed.len()
    );
    failed.is_empty()
}
