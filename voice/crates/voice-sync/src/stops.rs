//! Steps of applying another computer's settings where a test makes Voice stop, on the test's own thread. Nothing
//! else sets them, so outside tests every step goes on.

use std::cell::RefCell;

use crate::SyncError;

thread_local! {
    /// Steps Voice stops after on this thread, each once.
    static STOPS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

/// Voice stops right after `step` on this thread, once.
#[doc(hidden)]
pub fn stop_after(step: &str) {
    STOPS.with(|list| list.borrow_mut().push(step.into()));
}

/// Called after each step. Panics, as a hard stop of Voice would end it there, at a step a test chose.
#[doc(hidden)]
pub fn reached(step: &str) -> Result<(), SyncError> {
    let hit = STOPS.with(|list| {
        let mut list = list.borrow_mut();
        list.iter().position(|s| s == step).map(|i| list.remove(i))
    });
    if hit.is_some() {
        panic!("Voice stops after {step}");
    }
    Ok(())
}
