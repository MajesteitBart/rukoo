//! Meetings in Rukoo Voice: the library of meeting folders, `transcript.db`, live transcription
//! from the recorded files, the frames and screen marks from the screen journal, the events Rukoo
//! gets, and media retention.
//!
//! The recorder (`rukoo-voice-recorder`) writes each meeting folder; this crate only reads the
//! audio and the timeline, so it can crash or restart while the recording goes on. The folder
//! format is voice/RECORDING.md, the events are voice/PROTOCOL.md.
//!
//! ```no_run
//! # use std::sync::Arc;
//! # use voice_meetings::*;
//! # fn run(data: &std::path::Path, stt: Arc<dyn voice_core::SpeechToText>, args: CreateMeeting) -> std::io::Result<()> {
//! let library = Library::open(data)?;
//! let log = voice_bridge::EventLog::open(data).expect("bridge.db opens");
//! let meeting = library.create(&args)?;
//! // ... start rukoo-voice-recorder on meeting.path() ...
//! let pipeline = Pipeline::start(meeting, log.clone(), PipelineOptions::new(stt));
//! // ... the recorder stops; the pipeline sends processing, then done ...
//! pipeline.shutdown();
//! retention_sweep(&library, &log, |_| Retention::Days7);
//! # Ok(()) }
//! ```

mod library;
mod pipeline;
pub mod reader;
mod retention;
pub mod screen;
pub mod segmentation;
#[cfg(test)]
#[rustfmt::skip]
#[path = "../../../test-support/tempdir.rs"]
mod test_support;

mod speakers;
mod stt;
pub mod transcript;
pub mod watcher;

pub use library::{CreateMeeting, Library, MeetingDir, MeetingFile, MEETINGS, MEETING_FILE};
pub use pipeline::{
    needed_audio_missing, speaker_of, ConsentCheck, Held, Pipeline, PipelineHandle, PipelineOptions, PipelineState,
    RetryHold, Timing, AUDIO_MISSING, STREAM_REASON,
};
pub use reader::TrackReader;
pub use retention::{release_held, retention_sweep, retention_sweep_holding, MediaPart, Swept, WEEK_MS};
pub use screen::{derived_key, ScreenDerived, ScreenFollower};
pub use speakers::follower::FollowerTiming;
pub use speakers::split::{
    catch_up_diarization, catch_up_split, diarize_track, diarized_track, microphone_end, send_split,
    send_track_diarization, split_microphone, split_microphone_with, split_voices, track_end, PostDiarizer, SplitError,
    TrackDiarization,
};
pub use speakers::turns::Turn;
pub use speakers::{LabelState, LabelStatus, Labels, StreamOptions};
pub use stt::{TimedSpeechToText, TimedText};
pub use transcript::Transcript;
pub use voice_core::config::Retention;
pub use watcher::TimelineWatcher;

fn wall_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}
