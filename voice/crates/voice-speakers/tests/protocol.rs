//! The worker protocol, without the runtime or the model.

mod common;

use common::{assert_failure, Worker};
use serde_json::json;

fn assert_alive(worker: &mut Worker) {
    let pong = worker.request(&json!({"op": "ping"}));
    assert_eq!(pong["ok"], json!(true), "{pong}");
}

#[test]
fn a_payload_over_ten_seconds_is_refused_and_the_next_request_works() {
    let mut worker = Worker::spawn();
    let bytes = 320_002;
    let response = worker.request_with(&json!({"op": "push", "id": 7, "rate": 16000, "bytes": bytes}), &vec![0; bytes]);
    assert_failure(&response, "bad_request");
    assert_eq!(response["id"], json!(7));
    assert!(response["error"].as_str().unwrap().contains("longer than 10 seconds"));
    assert_alive(&mut worker);

    // Exactly 10 s is a well-formed push; without a stream it is not_open.
    let response = worker.request_with(&json!({"op": "push", "id": 8, "bytes": 320_000}), &vec![0; 320_000]);
    assert_failure(&response, "not_open");
}
