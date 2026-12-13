//! Maps positions in one diarizer stream to meeting time. A stream hears only what it was fed: the
//! track without its gaps, zeros at a gap so the model commits the audio before it, and after a
//! restart a reel of known voices out of meeting order. A piece table of what went in maps every
//! stream sample back to its meeting sample. A port of Ownkey's `StreamClock`
//! (`meetings/streaming.py:16-47`) with explicit padding. Both positions are 16 kHz samples.

/// A stretch of the stream: real audio from `meeting` on, or padding when `meeting` is `None`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Piece {
    stream: u64,
    meeting: Option<u64>,
    len: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StreamClock {
    pieces: Vec<Piece>,
    sent: u64,
}

impl StreamClock {
    pub fn new() -> StreamClock {
        StreamClock::default()
    }

    /// `len` samples of the track from meeting sample `meeting` went into the stream.
    pub fn append(&mut self, meeting: u64, len: u64) {
        self.push(Some(meeting), len);
    }

    /// `len` samples of zeros that belong to no meeting time went into the stream.
    pub fn pad(&mut self, len: u64) {
        self.push(None, len);
    }

    /// Audio that continues the last piece in meeting time, or padding after padding, extends it;
    /// anything else starts a new piece.
    fn push(&mut self, meeting: Option<u64>, len: u64) {
        if len == 0 {
            return;
        }
        match self.pieces.last_mut() {
            Some(last) if last.meeting.map(|m| m + last.len) == meeting => last.len += len,
            _ => self.pieces.push(Piece { stream: self.sent, meeting, len }),
        }
        self.sent += len;
    }

    /// Samples pushed into the stream so far.
    pub fn sent(&self) -> u64 {
        self.sent
    }

    /// Whether the last thing pushed was real audio, so a gap after it still needs padding.
    pub fn last_is_real(&self) -> bool {
        self.pieces.last().is_some_and(|p| p.meeting.is_some())
    }

    /// The meeting sample of stream sample `stream`. Inside padding, an end (`ending`) maps to the
    /// end of the audio before it and a start to the start of the audio after it. `None` past what
    /// was sent, or when there is no such audio.
    pub fn at(&self, stream: u64, ending: bool) -> Option<u64> {
        if stream > self.sent || self.pieces.is_empty() {
            return None;
        }
        // An end that falls on the border of two pieces belongs to the earlier one.
        let index = if ending && stream > 0 {
            self.pieces.partition_point(|p| p.stream < stream) - 1
        } else {
            self.pieces.partition_point(|p| p.stream <= stream) - 1
        };
        let piece = self.pieces[index];
        if let Some(meeting) = piece.meeting {
            return Some(meeting + (stream - piece.stream).min(piece.len));
        }
        if ending {
            self.pieces[..index].iter().rev().find_map(|p| p.meeting.map(|m| m + p.len))
        } else {
            self.pieces[index + 1..].iter().find_map(|p| p.meeting)
        }
    }

    /// The meeting ranges of the real audio in the stream range `from..to`, in stream order.
    pub fn split(&self, from: u64, to: u64) -> Vec<(u64, u64)> {
        self.pieces
            .iter()
            .filter_map(|p| {
                let meeting = p.meeting?;
                let (a, b) = (p.stream.max(from), (p.stream + p.len).min(to));
                (a < b).then(|| (meeting + a - p.stream, meeting + b - p.stream))
            })
            .collect()
    }
}
