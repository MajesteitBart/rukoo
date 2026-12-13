//! A track's audio by meeting time, read from its segment files while they grow.
//!
//! A track is a row of segments, each starting at the meeting time in its `segment` line, with
//! gaps between them (a lost device, a crash, a pause) that read as silence. Neighbouring segments
//! can overlap by about 0.1 s when the recorder corrects device-clock drift; the earlier segment
//! keeps the overlap (voice/RECORDING.md, "Reading"). Positions are meeting samples: meeting ms
//! times 16.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use voice_audio::{segment_header, HEADER_LEN};
use voice_recorder::timeline::SegmentRecord;

/// Samples per meeting millisecond.
pub const PER_MS: u64 = 16;

/// The part of one segment file that the track plays: `len` samples from meeting sample `at`,
/// after the `skip` samples at the start of the file that an earlier segment already covers.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Piece {
    at: u64,
    path: PathBuf,
    skip: u64,
    len: u64,
}

impl Piece {
    fn end(&self) -> u64 {
        self.at + self.len
    }
}

/// Reads one track of a meeting folder by meeting time.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TrackReader {
    pieces: Vec<Piece>,
}

impl TrackReader {
    /// The reader for `track` from the timeline's segments, with lengths from [`segment_samples`].
    pub fn new(dir: &Path, track: &str, segments: &[SegmentRecord]) -> TrackReader {
        TrackReader::with_lengths(dir, track, segments, |s| segment_samples(&dir.join(&s.file), s.ended))
    }

    /// [`TrackReader::new`] with segment lengths from `samples`, so a caller can keep closed ones.
    pub fn with_lengths(
        dir: &Path,
        track: &str,
        segments: &[SegmentRecord],
        mut samples: impl FnMut(&SegmentRecord) -> u64,
    ) -> TrackReader {
        let mut mine: Vec<&SegmentRecord> = segments.iter().filter(|s| s.track == track).collect();
        // Segment numbers count up in recording order, across sessions too.
        mine.sort_by_key(|s| s.seq);
        let mut pieces: Vec<Piece> = Vec::new();
        let mut covered_to: u64 = 0;
        for s in mine {
            let len = samples(s);
            let start = s.t * PER_MS;
            let skip = covered_to.saturating_sub(start);
            if len <= skip {
                continue;
            }
            let piece = Piece { at: start + skip, path: dir.join(&s.file), skip, len: len - skip };
            covered_to = piece.end();
            pieces.push(piece);
        }
        TrackReader { pieces }
    }

    /// What each segment file plays, in order: `(from, to, path)` in meeting samples, after the
    /// overlap handling above. [`read`](Self::read) opens these files only.
    pub fn spans(&self) -> impl Iterator<Item = (u64, u64, &Path)> {
        self.pieces.iter().map(|p| (p.at, p.end(), p.path.as_path()))
    }

    /// The meeting sample just after the last recorded sample, or 0 without audio.
    pub fn end(&self) -> u64 {
        self.pieces.last().map_or(0, Piece::end)
    }

    /// Whether the track has audio at `at`.
    pub fn covered(&self, at: u64) -> bool {
        self.pieces.iter().any(|p| p.at <= at && at < p.end())
    }

    /// The first position at or after `at` that has audio.
    pub fn next_audio(&self, at: u64) -> Option<u64> {
        self.pieces.iter().find(|p| p.end() > at).map(|p| p.at.max(at))
    }

    /// The end of the stretch of audio that holds `at`, counting segments less than `tolerance`
    /// apart as one; `None` when there is no audio at `at`.
    pub fn span_end(&self, at: u64, tolerance: u64) -> Option<u64> {
        let first = self.pieces.iter().position(|p| p.at <= at && at < p.end())?;
        let mut end = self.pieces[first].end();
        for p in &self.pieces[first + 1..] {
            if p.at > end + tolerance {
                break;
            }
            end = end.max(p.end());
        }
        Some(end)
    }

    /// Samples `from..to`, with silence where the track has no audio.
    pub fn read(&self, from: u64, to: u64) -> io::Result<Vec<i16>> {
        let mut out = vec![0i16; to.saturating_sub(from) as usize];
        for p in &self.pieces {
            let (a, b) = (p.at.max(from), p.end().min(to));
            if a >= b {
                continue;
            }
            let mut file = File::open(&p.path)?;
            file.seek(SeekFrom::Start(HEADER_LEN + (p.skip + a - p.at) * 2))?;
            // Up to the end of the file, which may be shorter than its header said.
            let mut bytes = Vec::with_capacity(((b - a) * 2) as usize);
            file.take((b - a) * 2).read_to_end(&mut bytes)?;
            for (sample, pair) in out[(a - from) as usize..].iter_mut().zip(bytes.chunks_exact(2)) {
                *sample = i16::from_le_bytes([pair[0], pair[1]]);
            }
        }
        Ok(out)
    }
}

/// The samples of a segment that can be read now.
///
/// `ended` is the count in its `segment_end` line. Without one the segment may still be growing:
/// only what its header counts is read, because the recorder writes the samples first and the
/// header after them. A header that counts nothing yet, a missing file, or one that isn't a
/// segment the recorder wrote reads as empty.
pub fn segment_samples(path: &Path, ended: Option<u64>) -> u64 {
    let Ok(mut file) = File::open(path) else {
        return 0;
    };
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return 0;
    };
    let mut header = [0u8; HEADER_LEN as usize];
    if len < HEADER_LEN || file.read_exact(&mut header).is_err() || !is_segment_header(&header) {
        return 0;
    }
    let on_disk = (len - HEADER_LEN) / 2;
    match ended {
        Some(samples) => samples.min(on_disk),
        None => match u32::from_le_bytes([header[40], header[41], header[42], header[43]]) {
            0 | u32::MAX => 0,
            data => (u64::from(data) / 2).min(on_disk),
        },
    }
}

/// Whether a closed segment that holds audio at or after `from(track)`, in meeting samples, is missing from `dir`
/// or holds less than its `segment_end` line says. The cache limit removes the segment files of a meeting fetched
/// from the bucket one by one and leaves `audio/`; a reader reads such a segment as silence, and a transcription
/// would take it for a gap. A segment without a `segment_end` line, as one `finalize` couldn't repair, never had a
/// known length, so it doesn't count.
pub fn audio_missing(dir: &Path, segments: &[SegmentRecord], from: impl Fn(&str) -> u64) -> bool {
    segments.iter().any(|s| {
        let Some(samples) = s.ended.filter(|&n| n > 0) else { return false };
        s.t * PER_MS + samples > from(&s.track) && segment_samples(&dir.join(&s.file), Some(samples)) < samples
    })
}

/// The canonical 16 kHz mono 16-bit header, whatever its two size fields say.
fn is_segment_header(header: &[u8; 44]) -> bool {
    let canonical = segment_header(0);
    header[0..4] == canonical[0..4] && header[8..40] == canonical[8..40]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn segment(dir: &Path, track: &str, seq: u64, t: u64, pcm: &[i16]) -> SegmentRecord {
        let file = voice_recorder::meeting::segment_file(track, seq);
        let path = dir.join(&file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut w = voice_audio::SegmentWriter::create(&path).unwrap();
        w.append(pcm).unwrap();
        SegmentRecord { track: track.into(), seq, t, file, ended: Some(w.close().unwrap()) }
    }

    /// A segment the transcript still needs counts as missing once its file is gone or short, while `audio/`
    /// stays; one the transcript covers already, or one without a `segment_end`, doesn't.
    #[test]
    fn audio_missing_looks_only_at_segments_the_transcript_still_needs() {
        let tmp = TempDir::new("reader-missing");
        let dir = tmp.path();
        let mut segs = vec![
            segment(dir, "mic", 1, 0, &[1; 1600]),
            segment(dir, "mic", 2, 200, &[2; 1600]),
            segment(dir, "call", 1, 0, &[3; 1600]),
        ];
        let nowhere = |_: &str| 0;
        assert!(!audio_missing(dir, &segs, nowhere));

        std::fs::remove_file(dir.join(&segs[1].file)).unwrap();
        assert!(dir.join("audio").is_dir());
        assert!(audio_missing(dir, &segs, nowhere));
        // Transcribed past it: nothing of it is needed any more.
        let past = |track: &str| if track == "mic" { 300 * PER_MS } else { 0 };
        assert!(!audio_missing(dir, &segs, past));

        // A file shorter than its `segment_end` says is missing audio too.
        let short = dir.join(&segs[2].file);
        let bytes = std::fs::read(&short).unwrap();
        std::fs::write(&short, &bytes[..bytes.len() - 2]).unwrap();
        assert!(audio_missing(dir, &segs[2..], nowhere));

        // A segment `finalize` couldn't end has no known length.
        segs[1].ended = None;
        assert!(!audio_missing(dir, &segs[..2], nowhere));
    }
}
